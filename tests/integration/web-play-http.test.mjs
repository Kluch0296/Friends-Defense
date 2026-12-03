import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {fixture,moduleAt} from '../helpers.mjs';
import {port} from '../acceptance/production-harness.mjs';
const {startHttp}=await moduleAt('src/adapters/http.ts');
const {createPlayerAuth}=await moduleAt('src/adapters/player-auth.ts');
const {createEngine}=await moduleAt('src/application/engine.ts');
const {SQLiteStore}=await moduleAt('src/infrastructure/sqlite-store.ts');
const {loadGameConfig}=await moduleAt('src/domain/config.ts');
const config=loadGameConfig(JSON.parse(readFileSync('config/game.json','utf8')));
const DISCORD='111111111111111111';
const access={allows:id=>id===DISCORD,state:'loaded',count:1};
const oauth={exchange:async()=>({discordId:DISCORD,name:'Тестер'})};

async function world(){const file=join(fixture(),'web-play.sqlite');let wall=1000000;const clock={wallNow:()=>wall,monotonicNow:()=>0};const store=new SQLiteStore(file);const engine=await createEngine({store,config,clock});return {engine,close:()=>engine.close()};}
async function serve(g,{withPlayer=true}={}){const p=await port();const origin='http://127.0.0.1:'+p;const player=withPlayer?createPlayerAuth({clientId:'123456789',publicOrigin:origin,cookieSecure:false,access,oauth}):undefined;const http=await startHttp(g.engine,{host:'127.0.0.1',port:p,publicOrigin:origin,adminToken:'synthetic-admin-token-for-web-play',cookieSecure:false},resolve('dist/public'),config.limits,undefined,{player});return {origin,http,close:async()=>{await http.close();}};}
const cookieOf=(response,name)=>response.headers.getSetCookie().find(c=>c.startsWith(name+'=')).split(';')[0];
async function login(s){
 const first=await fetch(s.origin+'/auth/discord/login',{redirect:'manual'});
 assert.equal(first.status,302);
 const state=new URL(first.headers.get('location')).searchParams.get('state');
 const stateCookie=cookieOf(first,'fd_oauth_state');
 const cb=await fetch(s.origin+'/auth/discord/callback?code=abc&state='+state,{redirect:'manual',headers:{Cookie:stateCookie}});
 assert.equal(cb.status,302);assert.equal(cb.headers.get('location'),'/');
 return cookieOf(cb,'fd_player');
}
async function sessionOf(s,cookie){return (await fetch(s.origin+'/api/play/session',{headers:{Cookie:cookie}})).json();}
const play=(s,cookie,csrf,body,headers={})=>fetch(s.origin+'/api/play/command',{method:'POST',headers:{Origin:s.origin,Cookie:cookie,'X-CSRF-Token':csrf,'Content-Type':'application/json',...headers},body:typeof body==='string'?body:JSON.stringify(body)});
const playerNamed=(g,playerId)=>g.engine.publicSnapshot().players.find(p=>p.id===playerId);

test('structured join from the browser always takes the Discord display name',async()=>{
 const g=await world(),s=await serve(g);
 try{
  const cookie=await login(s);const session=await sessionOf(s,cookie);assert.equal(session.authenticated,true);assert.equal(session.name,'Тестер');assert.equal(session.playerId,null);
  const response=await play(s,cookie,session.csrfToken,{requestId:'req-hacker-1',command:{type:'join',displayName:'Хакер'}});
  const body=await response.json();assert.equal(response.status,200);assert.equal(body.ok,true);
  const playerId=(await sessionOf(s,cookie)).playerId;assert.ok(playerId);
  assert.equal(playerNamed(g,playerId).name,'Тестер');
  assert.equal(JSON.stringify(g.engine.publicSnapshot()).includes('Хакер'),false);
 }finally{await s.close();await g.close();}
});

test('web play: join by text, structured commands, replay, conflicts, CSRF, Origin, cookies, logout',async()=>{
 const g=await world(),s=await serve(g);
 try{
  const cookie=await login(s);const session=await sessionOf(s,cookie);const csrf=session.csrfToken;
  assert.match(csrf,/^[a-f0-9]{64}$/);assert.equal(session.playerId,null);

  const joined=await play(s,cookie,csrf,{requestId:'req-join-1',text:'!старт'});assert.equal(joined.status,200);const joinedBody=await joined.json();assert.equal(joinedBody.ok,true);
  const playerId=(await sessionOf(s,cookie)).playerId;assert.ok(playerId,'session now has a playerId');assert.equal(playerNamed(g,playerId).name,'Тестер');

  const hacker=await play(s,cookie,csrf,{requestId:'req-join-2',command:{type:'join',displayName:'Хакер'}});assert.equal(hacker.status,200);
  assert.equal(playerNamed(g,playerId).name,'Тестер');

  const status=await play(s,cookie,csrf,{requestId:'req-status-1',command:{type:'status'}});assert.equal(status.status,200);assert.equal((await status.json()).ok,true);

  const replay=await play(s,cookie,csrf,{requestId:'req-join-1',text:'!старт'});assert.equal(replay.status,200);assert.deepEqual(await replay.json(),joinedBody);
  assert.equal((await play(s,cookie,csrf,{requestId:'req-join-1',text:'!помощь'})).status,409,'same requestId with another payload is a conflict');

  const unparsed=await play(s,cookie,csrf,{requestId:'req-bad-text-1',text:'!zzzqqq'});assert.equal(unparsed.status,200);const unparsedBody=await unparsed.json();assert.equal(unparsedBody.ok,false);assert.match(unparsedBody.message,/[А-Яа-я]/);

  assert.equal((await play(s,cookie,'0'.repeat(64),{requestId:'req-csrf-1',text:'!статус'})).status,403,'wrong CSRF');
  assert.equal((await fetch(s.origin+'/api/play/command',{method:'POST',headers:{Origin:s.origin,Cookie:cookie,'Content-Type':'application/json'},body:JSON.stringify({requestId:'req-csrf-2',text:'!статус'})})).status,403,'missing CSRF');
  assert.equal((await fetch(s.origin+'/api/play/command',{method:'POST',headers:{Origin:'http://attacker.invalid',Cookie:cookie,'X-CSRF-Token':csrf,'Content-Type':'application/json'},body:JSON.stringify({requestId:'req-origin-1',text:'!статус'})})).status,403,'wrong Origin');
  assert.equal((await play(s,'',csrf,{requestId:'req-cookie-1',text:'!статус'})).status,401,'no session cookie');

  assert.equal((await play(s,cookie,csrf,{requestId:'bad id!',text:'!статус'})).status,400,'bad requestId');
  assert.equal((await play(s,cookie,csrf,{requestId:'req-both-1',command:{type:'status'},text:'!статус'})).status,400,'command and text together');
  assert.equal((await play(s,cookie,csrf,{requestId:'req-none-1'})).status,400,'neither command nor text');

  const get=await fetch(s.origin+'/api/play/command',{headers:{Cookie:cookie}});assert.equal(get.status,405);assert.equal(get.headers.get('allow'),'POST');assert.equal((await get.json()).code,'METHOD_NOT_ALLOWED');
  assert.equal((await fetch(s.origin+'/api/play/nope',{headers:{Cookie:cookie}})).status,404);
  assert.equal((await fetch(s.origin+'/auth/discord/nope')).status,404);

  const badLogout=await fetch(s.origin+'/api/play/logout',{method:'POST',headers:{Origin:s.origin,Cookie:cookie,'X-CSRF-Token':csrf,'Content-Type':'application/json'},body:'{"x":1}'});assert.equal(badLogout.status,400);
  const logout=await fetch(s.origin+'/api/play/logout',{method:'POST',headers:{Origin:s.origin,Cookie:cookie,'X-CSRF-Token':csrf,'Content-Type':'application/json'},body:'{}'});assert.equal(logout.status,200);assert.deepEqual(await logout.json(),{ok:true});assert.match(logout.headers.get('set-cookie'),/Max-Age=0/);
  assert.deepEqual(await sessionOf(s,cookie),{enabled:true,authenticated:false});
 }finally{await s.close();await g.close();}
});

test('without a player-auth port the Discord routes are 404 and the session reports disabled',async()=>{
 const g=await world(),s=await serve(g,{withPlayer:false});
 try{
  assert.equal((await fetch(s.origin+'/auth/discord/login',{redirect:'manual'})).status,404);
  assert.equal((await fetch(s.origin+'/auth/discord/callback?code=abc&state=x')).status,404);
  assert.deepEqual(await (await fetch(s.origin+'/api/play/session')).json(),{enabled:false,authenticated:false});
  assert.equal((await play(s,'fd_player='+'a'.repeat(64),'x',{requestId:'req-off-1',text:'!статус'})).status,404);
 }finally{await s.close();await g.close();}
});

// Task notices (GET /api/play/notices): the session's own player only, with the after cursor and the 401/400/404 answers.
const OTHER='222222222222222222';
const accessBoth={allows:id=>id===DISCORD||id===OTHER,state:'loaded',count:2};
const oauthByCode={exchange:async code=>code==='b'?{discordId:OTHER,name:'Второй'}:{discordId:DISCORD,name:'Тестер'}};
async function serveWithEngine(engine){const p=await port();const origin='http://127.0.0.1:'+p;const player=createPlayerAuth({clientId:'123456789',publicOrigin:origin,cookieSecure:false,access:accessBoth,oauth:oauthByCode});const http=await startHttp(engine,{host:'127.0.0.1',port:p,publicOrigin:origin,adminToken:'synthetic-admin-token-for-web-play',cookieSecure:false},resolve('dist/public'),config.limits,undefined,{player});return {origin,http,close:async()=>{await http.close();}};}
async function loginWithCode(s,code){const first=await fetch(s.origin+'/auth/discord/login',{redirect:'manual'});const state=new URL(first.headers.get('location')).searchParams.get('state');const cb=await fetch(s.origin+'/auth/discord/callback?code='+code+'&state='+state,{redirect:'manual',headers:{Cookie:cookieOf(first,'fd_oauth_state')}});assert.equal(cb.status,302);return cookieOf(cb,'fd_player');}
const notices=(s,cookie,query='')=>fetch(s.origin+'/api/play/notices'+query,{headers:cookie?{Cookie:cookie}:{}});

test('notices: 401 without a session, 400 on a bad after, and only the session player gets a task notice',async()=>{
 const g=await world();const listeners=new Set();
 const engine=Object.assign({},g.engine,{subscribeTaskNotices(listener){listeners.add(listener);return()=>{listeners.delete(listener);};}});
 const s=await serveWithEngine(engine);
 try{
  assert.equal((await notices(s,'')).status,401,'no session cookie');
  assert.equal((await notices(s,'fd_player='+'a'.repeat(64))).status,401,'unknown session cookie');
  const cookieA=await loginWithCode(s,'abc'),cookieB=await loginWithCode(s,'b');
  for(const bad of ['abc','-1','01','12345678901234567'])assert.equal((await notices(s,cookieA,'?after='+bad)).status,400,'after='+bad);
  assert.equal((await fetch(s.origin+'/api/play/notices',{method:'POST',headers:{Cookie:cookieA}})).status,405);
  const sa=await sessionOf(s,cookieA);
  assert.equal((await play(s,cookieA,sa.csrfToken,{requestId:'req-notice-join',text:'!старт'})).status,200);
  const playerId=(await sessionOf(s,cookieA)).playerId;assert.ok(playerId);
  const prime=await (await notices(s,cookieA)).json();assert.deepEqual(prime,{ok:true,cursor:0,notices:[]});
  for(const l of listeners){l({playerId,taskId:'task-1',message:'Покупка готова.'});l({playerId:'p_someone_else',taskId:'task-9',message:'Чужая задача.'});}
  const mine=await (await notices(s,cookieA,'?after=0')).json();
  assert.deepEqual(mine,{ok:true,cursor:2,notices:[{id:1,taskId:'task-1',message:'Покупка готова.'}]});
  assert.deepEqual(await (await notices(s,cookieA,'?after=2')).json(),{ok:true,cursor:2,notices:[]});
  assert.deepEqual(await (await notices(s,cookieB,'?after=0')).json(),{ok:true,cursor:2,notices:[]},'a session without a hero gets nothing');
 }finally{await s.close();await g.close();}
});

test('notices are 404 when browser play is off',async()=>{
 const g=await world(),s=await serve(g,{withPlayer:false});
 try{assert.equal((await notices(s,'fd_player='+'a'.repeat(64))).status,404);}
 finally{await s.close();await g.close();}
});
