import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {moduleAt,worldWithoutWallClock} from './helpers.mjs';
import {port} from './acceptance/production-harness.mjs';
const {startHttp}=await moduleAt('src/adapters/http.ts');
const {loadGameConfig}=await moduleAt('src/domain/config.ts');
const config=loadGameConfig(JSON.parse(readFileSync('config/game.json','utf8')));

export async function adminHttp(f){
 const p=await port(),origin='http://127.0.0.1:'+p,token='disposable-http-'+randomUUID();
 let server,cookie,session,authNow=1_000_000,serial=0;
 const post=async(path,body,overrides={})=>{
  const headers={Origin:origin,'Content-Type':'application/json',Connection:'close',Cookie:cookie??'','X-CSRF-Token':session?.csrfToken??'',...overrides};
  for(const key of Object.keys(headers))if(headers[key]===undefined)delete headers[key];
  const response=await fetch(origin+path,{method:'POST',headers,body:JSON.stringify(body)});
  return {status:response.status,body:await response.json(),response};
 };
 async function open(){
  server=await startHttp(f.engine,{host:'127.0.0.1',port:p,publicOrigin:origin,adminToken:token,cookieSecure:false,now:()=>authNow},resolve('dist/public'),config.limits,undefined,f.extras);
  const login=await post('/api/admin/login',{token});assert.equal(login.status,200);
  session=login.body;cookie=login.response.headers.get('set-cookie').split(';')[0];
 }
 await open();
 return {
  origin,post,get cookie(){return cookie;},get session(){return session;},get token(){return token;},
  envelope(operation,requestId='verify-'+ ++serial){const s=f.engine.publicSnapshot();return {requestId,operation,expected:{mapId:s.map.id,phaseId:s.run.phaseId}};},
  async send(envelope,headers){f.elapseWall(1000);return post('/api/admin/command',envelope,headers);},
  async ok(operation){const response=await this.send(this.envelope(operation));assert.equal(response.status,200);assert.equal(response.body.ok,true,JSON.stringify({operation,result:response.body}));return response.body;},
  async get(path,authenticated=true){const response=await fetch(origin+path,{headers:{Connection:'close',...(authenticated?{Cookie:cookie}:{})}});return {status:response.status,body:await response.json()};},
  expire(){authNow=session.expiresAt;},
  async restart(){await server.close();await f.restart();await open();},
  close:()=>server.close(),
 };
}

// Rejecting in the adapter must not dispatch or write anything. Engine refusals
// intentionally retain audit/receipt evidence, but cannot alter gameplay.
export function authoritative(f){return structuredClone(f.store.load().checkpoint.world);}
export function gameplay(f){return worldWithoutWallClock(f.store.load().checkpoint.world);}
// Schema 5 (8.3a, T1): the reward ledger is gone; durable state is the world plus receipts, audit and custody.
// 8.3a (T4): load() is the live accepted world, whose wall clock the sweep of every command and tick moves without a commit; the
// revision and gameplay fields still show any effect or write.
const accepted=f=>{const checkpoint=f.store.load().checkpoint;return checkpoint&&{...checkpoint,world:worldWithoutWallClock(checkpoint.world)};};
export function durable(f){return {checkpoint:accepted(f),receipts:f.store.db.prepare('SELECT * FROM command_receipts ORDER BY commandId').all(),audit:f.store.db.prepare('SELECT * FROM admin_audit ORDER BY eventId').all(),custody:f.store.db.prepare('SELECT * FROM custody_events ORDER BY eventId').all()};}
