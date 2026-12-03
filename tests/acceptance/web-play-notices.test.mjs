// Browser play notices end to end: the real engine, the real HTTP server and the real Discord session (a fake OAuth port).
// A shop purchase routes the hero on foot; its completion notice must come back on GET /api/play/notices, and only to that session.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {fixture,moduleAt} from '../helpers.mjs';
import {port} from './production-harness.mjs';
const {startHttp}=await moduleAt('src/adapters/http.ts');
const {createPlayerAuth}=await moduleAt('src/adapters/player-auth.ts');
const {createEngine}=await moduleAt('src/application/engine.ts');
const {gameplayDomains}=await moduleAt('src/application/gameplay.ts');
const {SQLiteStore}=await moduleAt('src/infrastructure/sqlite-store.ts');
const {loadGameConfig}=await moduleAt('src/domain/config.ts');
const config=loadGameConfig(JSON.parse(readFileSync('config/game.json','utf8')));
const DISCORD='111111111111111111';
const access={allows:id=>id===DISCORD,state:'loaded',count:1};
const oauth={exchange:async()=>({discordId:DISCORD,name:'Клюх'})};
const cookieOf=(response,name)=>response.headers.getSetCookie().find(c=>c.startsWith(name+'=')).split(';')[0];

test('a shop purchase notice reaches the browser over HTTP, for the signed-in hero only',async()=>{
 // The clock: wall time is the real clock plus a test offset, so the HTTP handler's Date.now() and the engine's wallNow agree.
 let offset=0,mono=0;
 const clock={wallNow:()=>Date.now()+offset,monotonicNow:()=>mono};
 const store=new SQLiteStore(join(fixture(),'play-notices.sqlite'));
 const engine=await createEngine({store,config,clock,domains:gameplayDomains()});
 const expected=[];const unsubscribe=engine.subscribeTaskNotices(notice=>expected.push(notice));
 const p=await port();const origin='http://127.0.0.1:'+p;
 const player=createPlayerAuth({clientId:'123456789',publicOrigin:origin,cookieSecure:false,access,oauth});
 const http=await startHttp(engine,{host:'127.0.0.1',port:p,publicOrigin:origin,adminToken:'synthetic-admin-token-for-dev-play-0000',cookieSecure:false},resolve('dist/public'),config.limits,undefined,{player});
 const tick=async(k=1)=>{for(let i=0;i<k;i++){mono+=50;await engine.advance(clock.wallNow(),mono);}};
 try{
  const first=await fetch(origin+'/auth/discord/login',{redirect:'manual'});
  const state=new URL(first.headers.get('location')).searchParams.get('state');
  const cb=await fetch(origin+'/auth/discord/callback?code=abc&state='+state,{redirect:'manual',headers:{Cookie:cookieOf(first,'fd_oauth_state')}});
  const cookie=cookieOf(cb,'fd_player');
  const session=await (await fetch(origin+'/api/play/session',{headers:{Cookie:cookie}})).json();
  const csrf=session.csrfToken;
  const post=(requestId,body)=>fetch(origin+'/api/play/command',{method:'POST',headers:{Origin:origin,Cookie:cookie,'X-CSRF-Token':csrf,'Content-Type':'application/json'},body:JSON.stringify({requestId,...body})}).then(async r=>({status:r.status,body:await r.json()}));
  const poll=query=>fetch(origin+'/api/play/notices'+query,{headers:{Cookie:cookie}}).then(r=>r.json());

  const joined=await post('req-notice-join-1',{text:'!старт'});assert.equal(joined.status,200);assert.equal(joined.body.ok,true);
  const playerId=(await (await fetch(origin+'/api/play/session',{headers:{Cookie:cookie}})).json()).playerId;assert.ok(playerId,'the session now has a hero');

  // Priming: the first poll names no cursor and gets the current cursor with nothing to replay.
  const primed=await poll('');assert.equal(primed.ok,true);assert.deepEqual(primed.notices,[]);
  let cursor=primed.cursor;

  const routed=await post('req-notice-buy-1',{text:'!купить броня'});
  assert.equal(routed.body.code,'PURCHASE_ROUTED',routed.body.message);
  for(let i=0;i<6000&&expected.length===0;i++)await tick();
  assert.ok(expected.length>0,'the walk to the shop finished with a notice');

  const answer=await poll('?after='+cursor);
  assert.equal(answer.ok,true);
  assert.deepEqual(answer.notices.map(n=>({taskId:n.taskId,message:n.message})),expected.filter(n=>n.playerId===playerId).map(n=>({taskId:n.taskId,message:n.message})));
  assert.ok(answer.notices.length>0,'the hero gets its own notice over HTTP');
  cursor=answer.cursor;
  assert.deepEqual((await poll('?after='+cursor)).notices,[],'a second poll after the cursor is empty');
 }finally{
  unsubscribe();await http.close();await engine.close();
 }
});
