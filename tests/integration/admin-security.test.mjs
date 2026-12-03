import test from 'node:test';
import assert from 'node:assert/strict';
import {request as httpRequest} from 'node:http';
import {resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {adminFixture} from '../admin-helpers.mjs';
import {moduleAt} from '../helpers.mjs';
import {port} from '../acceptance/production-harness.mjs';
const {startHttp}=await moduleAt('src/adapters/http.ts');
const {createAdminAuth}=await moduleAt('src/adapters/admin-auth.ts');
const {loadGameConfig}=await moduleAt('src/domain/config.ts');
const {readFileSync}=await import('node:fs');const config=loadGameConfig(JSON.parse(readFileSync('config/game.json','utf8')));
function raw(url,{headers={},chunks=['{}'],abort=false}={}){return new Promise((resolve,reject)=>{const req=httpRequest(url,{method:'POST',headers},res=>{const parts=[];res.on('data',c=>parts.push(c));res.on('end',()=>resolve({status:res.statusCode,body:Buffer.concat(parts).toString()}));});req.on('error',abort?()=>resolve({aborted:true}):reject);for(const chunk of chunks)req.write(chunk);if(abort)req.destroy();else req.end();});}
test('real HTTP sessions protect all routes before replay; bounds, cookies, Origin and CSRF return safe Russian errors',async()=>{
 const f=await adminFixture(),p=await port(),origin='http://127.0.0.1:'+p,secret='fixture-secret-'+randomUUID(),http=await startHttp(f.engine,{host:'127.0.0.1',port:p,publicOrigin:origin,adminToken:secret,cookieSecure:false},resolve('dist/public'),config.limits);
 const post=(path,body,headers={})=>fetch(origin+path,{method:'POST',headers:{Origin:origin,'Content-Type':'application/json',...headers},body:typeof body==='string'?body:JSON.stringify(body)});
 try{
  for(const path of ['/api/admin/snapshot','/api/admin/custody/test'])assert.equal((await fetch(origin+path)).status,401);
  assert.deepEqual(await (await fetch(origin+'/api/admin/session')).json(),{authenticated:false});
  for(const path of ['/api/admin/command','/api/admin/logout'])assert.equal((await post(path,{})).status,401);
  assert.equal((await post('/api/admin/login',{token:secret},{Origin:'http://attacker.invalid'})).status,403);
  assert.equal((await post('/api/admin/login',{token:secret},{Origin:'' ,'X-Forwarded-Proto':'https','X-Forwarded-For':'127.0.0.1','Forwarded':'for=127.0.0.1;proto=https'})).status,403);
  for(const path of ['/api/admin/login','/api/admin/command'])assert.equal((await fetch(origin+path)).status,405);
  let response=await post('/api/admin/login',{token:secret});assert.equal(response.status,200);const session=await response.json(),cookie=response.headers.get('set-cookie');assert.match(cookie,/HttpOnly/);assert.match(cookie,/SameSite=Strict/);assert.match(cookie,/Max-Age=28800/);assert.equal(cookie.includes(secret),false);assert.equal(session.expiresAt<=Date.now()+8*3600e3,true);assert.match(session.csrfToken,/^[a-f0-9]{64}$/);const cookieHeader=cookie.split(';')[0],headers={Cookie:cookieHeader,'X-CSRF-Token':session.csrfToken};
  assert.equal((await fetch(origin+'/admin')).status,200);assert.equal((await fetch(origin+'/api/admin/snapshot',{headers:{Cookie:cookieHeader}})).status,200);assert.equal((await fetch(origin+'/api/snapshot')).status,200);
  for(const [key,value] of [['Cookie','fd_admin='+'0'.repeat(64)],['X-CSRF-Token','forged']])assert.equal((await post('/api/admin/command',{}, {...headers,[key]:value})).status,key==='Cookie'?401:403);
  for(const body of ['{','[]','{"requestId":"x","operation":{"type":"admin-time","speed":3}}','{"requestId":"x","operation":{"type":"admin-time","speed":2},"actorId":"admin"}']){response=await post('/api/admin/command',body,headers);assert.equal(response.status,400);assert.match((await response.json()).message,/[А-Яа-я]/);}
  assert.equal((await post('/api/admin/command',{}, {...headers,'Content-Type':'text/plain'})).status,400);
  const invalid=await raw(origin+'/api/admin/command',{headers:{Origin:origin,...headers,'Content-Type':'application/json'},chunks:[' '.repeat(8192),' '.repeat(8192),'{}']});assert.equal(invalid.status,400,'chunked oversized input returns HTTP400 rather than socket reset');
  assert.equal((await raw(origin+'/api/admin/command',{headers:{Origin:origin,...headers,'Content-Type':'application/json'},chunks:[Buffer.from([123,34,120,34,58,34,0xff,34,125])]})).status,400);
  await raw(origin+'/api/admin/command',{headers:{Origin:origin,...headers,'Content-Type':'application/json'},chunks:['{'],abort:true});assert.equal((await fetch(origin+'/api/health')).status,200);
  const before=f.engine.publicSnapshot(),requestId='http-once',envelope={requestId,operation:{type:'admin-player-resources',playerId:before.players[0].id,delta:{coins:17}}};response=await post('/api/admin/command',envelope,headers);assert.equal(response.status,200);const result=await response.json();assert.equal(result.ok,true);assert.equal(f.engine.publicSnapshot().players[0].resources.coins,before.players[0].resources.coins+17);
  assert.deepEqual(await (await post('/api/admin/command',envelope,headers)).json(),result);assert.equal((await post('/api/admin/command',{...envelope,operation:{...envelope.operation,delta:{coins:18}}},headers)).status,409);
  const stale={requestId:'stale',operation:{type:'admin-player-teleport',playerId:before.players[0].id,cell:before.map.entryCells[0]},expected:{mapId:'wrong',phaseId:before.run.phaseId}};assert.equal((await post('/api/admin/command',stale,headers)).status,409);
  response=await post('/api/admin/logout',{},headers);assert.equal(response.status,200);assert.match(response.headers.get('set-cookie'),/Max-Age=0/);assert.equal((await post('/api/admin/command',envelope,headers)).status,401,'authorization still precedes receipt replay');
  assert.deepEqual(await (await fetch(origin+'/api/admin/session',{headers:{Cookie:cookieHeader}})).json(),{authenticated:false});
  let last;for(let n=0;n<5;n++)last=await post('/api/admin/login',{token:'wrong'});assert.equal(last.status,429);assert.equal((await last.text()).includes(secret),false);
  const publicWire=await (await fetch(origin+'/api/snapshot')).text();assert.equal(publicWire.includes(secret),false);assert.equal(publicWire.includes(session.csrfToken),false);assert.equal(publicWire.includes('adminctl_'),false);
 }finally{await http.close();await f.close();}
});
test('auth enforces maximum lifetime, Secure HTTPS cookies and bounded maps without trusting forwarded headers',()=>{
 let now=1000;const auth=createAdminAuth({adminToken:'strong-fixture',publicOrigin:'https://fixture.invalid',cookieSecure:false,now:()=>now}),headers={},req={headers:{origin:'https://fixture.invalid'},socket:{remoteAddress:'192.0.2.1'}},res={setHeader:(key,value)=>headers[key]=value};
 assert.equal(auth.origin(req),true);const session=auth.login(req,res,'strong-fixture');assert.equal(typeof session,'object');assert.match(headers['Set-Cookie'],/; Secure/);req.headers.cookie=headers['Set-Cookie'].split(';')[0];assert.ok(auth.session(req));now=session.expiresAt;assert.equal(auth.session(req),null);assert.equal(auth.csrf({...req,headers:{'x-csrf-token':'forged'}},session),false);
 const clear=createAdminAuth({adminToken:'strong-fixture',publicOrigin:'http://remote.invalid',cookieSecure:false});assert.equal(clear.origin({headers:{origin:'http://remote.invalid','x-forwarded-proto':'https','x-forwarded-for':'127.0.0.1'},socket:{remoteAddress:'192.0.2.1'}}),false);
 const secureClear=createAdminAuth({adminToken:'strong-fixture',publicOrigin:'http://remote.invalid',cookieSecure:true});assert.equal(secureClear.origin({headers:{origin:'http://remote.invalid'},socket:{remoteAddress:'192.0.2.1'}}),false);
 const bounded=createAdminAuth({adminToken:'strong-fixture',publicOrigin:'https://fixture.invalid',cookieSecure:true,now:()=>now});for(let i=0;i<1024;i++)bounded.login({headers:{},socket:{remoteAddress:'192.0.2.'+i}},res,'bad');assert.equal(bounded.login({headers:{},socket:{remoteAddress:'new-ip'}},res,'bad'),'RATE_LIMITED');auth.close();bounded.close();
});
