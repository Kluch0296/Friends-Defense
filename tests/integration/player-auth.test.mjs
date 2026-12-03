import {createHash} from 'node:crypto';
import {mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import {moduleAt} from '../helpers.mjs';
const {createPlayerAuth,discordOAuthPort}=await moduleAt('src/adapters/player-auth.ts');
const {parseRuntimeConfig}=await moduleAt('src/infrastructure/runtime-config.ts');

const DAY=24*60*60*1000;
const access=(state='loaded')=>({allows:id=>id==='111',state,count:1});
const oauth={exchange:async code=>{if(code==='boom')throw new Error('upstream');if(code==='denied')return {discordId:'222',name:'Bob'};return {discordId:'111',name:'Alice'};}};
function req({url='/auth/discord/callback',cookie='',origin}={}){return {url,headers:{cookie,...(origin===undefined?{}:{origin})}};}
function res(){const r={status:0,headers:{},body:'',ended:false,writeHead(status,headers={}){r.status=status;Object.assign(r.headers,headers);return r;},setHeader(k,v){r.headers[k]=v;},end(b=''){r.body=b;r.ended=true;}};return r;}
const setCookies=r=>[r.headers['Set-Cookie']].flat().filter(Boolean);
const cookieNamed=(r,name)=>setCookies(r).find(c=>c.startsWith(name+'='));
function make(extra={}){let clock=1000000;const auth=createPlayerAuth({clientId:'123456789',publicOrigin:'https://game.example.com',cookieSecure:false,access:access(),oauth,now:()=>clock,...extra});return {auth,advance:ms=>{clock+=ms;},get clock(){return clock;}};}
function login(auth){const r=res();auth.loginRedirect(req(),r);const state=new URL(r.headers.Location).searchParams.get('state');return {state,r};}
function callback(auth,state,{query,cookie}={}){const q=query??('code=good-code&state='+state);const r=res();return auth.callback(req({url:'/auth/discord/callback?'+q,cookie:cookie??('fd_oauth_state='+state)}),r).then(()=>r);}
function playerReq(r){const id=cookieNamed(r,'fd_player').split(';')[0].slice('fd_player='.length);return req({cookie:'fd_player='+id});}

test('disabled without client id, with unloaded access, or on plain http outside localhost',()=>{
 for(const opts of [{clientId:''},{access:access('empty')},{publicOrigin:'http://example.test:8082'}]){
  const {auth}=make(opts);assert.equal(auth.enabled,false);const r=res();auth.loginRedirect(req(),r);assert.equal(r.status,404);assert.deepEqual(JSON.parse(r.body),{ok:false,code:'NOT_FOUND'});
 }
 assert.equal(make({publicOrigin:'http://localhost:8082'}).auth.enabled,true);
 assert.equal(make({publicOrigin:'http://127.0.0.1:8082'}).auth.enabled,true);
 assert.equal(make({publicOrigin:'http://[::1]:8082'}).auth.enabled,true);
 assert.equal(make().auth.enabled,true);
});

test('loginRedirect sets a Lax state cookie and redirects to Discord with identify and prompt none',()=>{
 const {auth}=make();const {state,r}=login(auth);
 assert.equal(r.status,302);assert.match(state,/^[a-f0-9]{64}$/);
 const cookie=cookieNamed(r,'fd_oauth_state');assert.match(cookie,/^fd_oauth_state=[a-f0-9]{64}; Path=\/auth\/discord; HttpOnly; SameSite=Lax; Max-Age=600; Secure$/);
 const location=new URL(r.headers.Location);assert.equal(location.origin+location.pathname,'https://discord.com/oauth2/authorize');
 assert.equal(location.searchParams.get('client_id'),'123456789');assert.equal(location.searchParams.get('scope'),'identify');assert.equal(location.searchParams.get('state'),state);assert.equal(location.searchParams.get('prompt'),'none');assert.equal(location.searchParams.get('response_type'),'code');
 assert.equal(location.searchParams.get('redirect_uri'),'https://game.example.com/auth/discord/callback');assert.equal(auth.redirectUri,'https://game.example.com/auth/discord/callback');
 assert.match(r.headers.Location,/redirect_uri=https%3A%2F%2Fgame\.example\.com%2Fauth%2Fdiscord%2Fcallback/);
});

test('successful callback sets a Strict session cookie that resolves to the player',async()=>{
 const {auth}=make();const {state}=login(auth);const r=await callback(auth,state);
 assert.equal(r.status,302);assert.equal(r.headers.Location,'/');
 assert.match(cookieNamed(r,'fd_oauth_state'),/Max-Age=0/);
 const cookie=cookieNamed(r,'fd_player');assert.match(cookie,/^fd_player=[a-f0-9]{64}; Path=\/; HttpOnly; SameSite=Strict; Max-Age=604800; Secure$/);
 const s=auth.session(playerReq(r));assert.equal(s.discordId,'111');assert.equal(s.name,'Alice');assert.match(s.csrfToken,/^[a-f0-9]{64}$/);assert.equal(s.expiresAt,1000000+7*DAY);
 assert.equal(auth.session(req({cookie:'fd_player='+'0'.repeat(64)})),null);assert.equal(auth.session(req()),null);
});

test('wrong, missing, reused or expired state yields login=expired',async()=>{
 const {auth,advance}=make();
 let {state}=login(auth);assert.equal(new URL('http://x'+(await callback(auth,state,{cookie:'fd_oauth_state='+'a'.repeat(64)})).headers.Location).search,'?login=expired');
 ({state}=login(auth));assert.equal((await callback(auth,'')).headers.Location,'/?login=expired');
 ({state}=login(auth));const first=await callback(auth,state);assert.equal(first.headers.Location,'/');assert.equal((await callback(auth,state)).headers.Location,'/?login=expired');
 ({state}=login(auth));assert.equal((await callback(auth,state,{cookie:''})).headers.Location,'/?login=expired');
 ({state}=login(auth));advance(600001);assert.equal((await callback(auth,state)).headers.Location,'/?login=expired');
 ({state}=login(auth));assert.equal((await callback(auth,state,{query:'code=bad code&state='+state})).headers.Location,'/?login=expired');
});

test('error parameter from Discord cancel yields login=cancelled',async()=>{
 const {auth}=make();const {state}=login(auth);const r=await callback(auth,state,{query:'error=access_denied&state='+state});
 assert.equal(r.headers.Location,'/?login=cancelled');assert.match(cookieNamed(r,'fd_oauth_state'),/Max-Age=0/);assert.equal(cookieNamed(r,'fd_player'),undefined);
});

test('exchange failure yields login=failed and denied account yields login=denied',async()=>{
 const {auth}=make();let {state}=login(auth);assert.equal((await callback(auth,state,{query:'code=boom&state='+state})).headers.Location,'/?login=failed');
 ({state}=login(auth));const r=await callback(auth,state,{query:'code=denied&state='+state});assert.equal(r.headers.Location,'/?login=denied');assert.equal(cookieNamed(r,'fd_player'),undefined);
});

test('31st callback within 60 seconds is busy, and the budget frees after the window',async()=>{
 const {auth,advance}=make();
 for(let i=0;i<30;i++){const {state}=login(auth);assert.equal((await callback(auth,state)).headers.Location,'/');}
 const last=login(auth);assert.equal((await callback(auth,last.state)).headers.Location,'/?login=busy');
 advance(60000);const again=login(auth);assert.equal((await callback(auth,again.state)).headers.Location,'/');
});

test('pending login states are capped at 256 and then rate limited',()=>{
 const {auth}=make();for(let i=0;i<256;i++)login(auth);const r=res();auth.loginRedirect(req(),r);
 assert.equal(r.status,429);assert.deepEqual(JSON.parse(r.body),{ok:false,code:'RATE_LIMITED',message:'Слишком много попыток входа. Повторите через минуту.'});
});

test('csrf accepts only the session token header and origin must match exactly',async()=>{
 const {auth}=make();const {state}=login(auth);const r=await callback(auth,state);const s=auth.session(playerReq(r));
 assert.equal(auth.csrf(req({}),s),false);
 assert.equal(auth.csrf({headers:{'x-csrf-token':s.csrfToken}},s),true);
 assert.equal(auth.csrf({headers:{'x-csrf-token':'forged'}},s),false);
 assert.equal(auth.csrf({headers:{'x-csrf-token':'a'.repeat(257)}},s),false);
 assert.equal(auth.origin({headers:{origin:'https://game.example.com'}}),true);
 assert.equal(auth.origin({headers:{origin:'https://evil.example'}}),false);
 assert.equal(auth.origin({headers:{}}),false);
});

test('logout ends the session and clears the cookie',async()=>{
 const {auth}=make();const {state}=login(auth);const r=await callback(auth,state);const pr=playerReq(r);assert.notEqual(auth.session(pr),null);
 const out=res();auth.logout(pr,out);assert.match(cookieNamed(out,'fd_player'),/^fd_player=; Path=\/; HttpOnly; SameSite=Strict; Max-Age=0; Secure$/);
 assert.equal(auth.session(pr),null);
});

test('session expires after seven days and access revocation ends it immediately',async()=>{
 const {auth,advance}=make();const {state}=login(auth);const r=await callback(auth,state);const pr=playerReq(r);
 advance(7*DAY-1);assert.notEqual(auth.session(pr),null);advance(1);assert.equal(auth.session(pr),null);
 let allowed=true;const other=make({access:{allows:id=>allowed&&id==='111',state:'loaded',count:1}});const second=login(other.auth);const r2=await callback(other.auth,second.state);
 assert.notEqual(other.auth.session(playerReq(r2)),null);allowed=false;assert.equal(other.auth.session(playerReq(r2)),null);
});

test('discordOAuthPort returns identity from global_name, falls back to username and never exposes the token',async()=>{
 const calls=[];const fetchImpl=async(url,init={})=>{calls.push({url,init});if(url.endsWith('/oauth2/token'))return new Response(JSON.stringify({access_token:'SECRET-TOKEN-123',token_type:'Bearer'}),{status:200});if(url.endsWith('/users/@me'))return new Response(JSON.stringify({id:'111',global_name:'Ира',username:'ira'}),{status:200});return new Response('{}',{status:200});};
 const port=discordOAuthPort({clientId:'123456789',clientSecret:'client-secret-xyz',fetchImpl});
 const result=await port.exchange('good-code','https://game.example.com/auth/discord/callback');
 assert.deepEqual(result,{discordId:'111',name:'Ира'});assert.equal(JSON.stringify(result).includes('SECRET-TOKEN'),false);
 assert.equal(calls[0].url,'https://discord.com/api/v10/oauth2/token');assert.equal(calls[0].init.headers['Content-Type'],'application/x-www-form-urlencoded');
 const body=new URLSearchParams(calls[0].init.body);assert.equal(body.get('grant_type'),'authorization_code');assert.equal(body.get('code'),'good-code');assert.equal(body.get('client_secret'),'client-secret-xyz');assert.equal(body.get('redirect_uri'),'https://game.example.com/auth/discord/callback');
 assert.equal(calls[1].url,'https://discord.com/api/v10/users/@me');assert.equal(calls[1].init.headers.Authorization,'Bearer SECRET-TOKEN-123');
 assert.match(calls[2].url,/\/oauth2\/token\/revoke$/);assert.equal(new URLSearchParams(calls[2].init.body).get('token'),'SECRET-TOKEN-123');
 const byUsername=discordOAuthPort({clientId:'1',clientSecret:'s',fetchImpl:async(url)=>url.endsWith('/oauth2/token')?new Response('{"access_token":"t"}',{status:200}):new Response(JSON.stringify({id:'112',global_name:null,username:'boris'}),{status:200})});
 assert.deepEqual(await byUsername.exchange('c','https://x.test/cb'),{discordId:'112',name:'boris'});
 const fallback=discordOAuthPort({clientId:'1',clientSecret:'s',fetchImpl:async(url)=>url.endsWith('/oauth2/token')?new Response('{"access_token":"t"}',{status:200}):new Response(JSON.stringify({id:'113',global_name:null,username:'\u0000'}),{status:200})});
 assert.deepEqual(await fallback.exchange('c','https://x.test/cb'),{discordId:'113',name:'Защитник'});
});

test('discordOAuthPort rejects non-numeric ids, non-2xx responses and bad JSON with OAUTH_FAILED',async()=>{
 const tokenOk=(url)=>url.endsWith('/oauth2/token')?new Response('{"access_token":"t"}',{status:200}):null;
 const badId=discordOAuthPort({clientId:'1',clientSecret:'s',fetchImpl:async url=>tokenOk(url)??new Response(JSON.stringify({id:'abc'}),{status:200})});
 await assert.rejects(badId.exchange('c','https://x.test/cb'),e=>e.message==='OAUTH_FAILED');
 const badToken=discordOAuthPort({clientId:'1',clientSecret:'s',fetchImpl:async()=>new Response('{"error":"invalid_grant"}',{status:400})});
 await assert.rejects(badToken.exchange('c','https://x.test/cb'),e=>e.message==='OAUTH_FAILED');
 const badJson=discordOAuthPort({clientId:'1',clientSecret:'s',fetchImpl:async url=>tokenOk(url)??new Response('not json',{status:200})});
 await assert.rejects(badJson.exchange('c','https://x.test/cb'),e=>e.message==='OAUTH_FAILED');
 const userDown=discordOAuthPort({clientId:'1',clientSecret:'s',fetchImpl:async url=>tokenOk(url)??new Response('{}',{status:503})});
 await assert.rejects(userDown.exchange('c','https://x.test/cb'),e=>e.message==='OAUTH_FAILED');
});

test('runtime config: OAuth client settings default to disabled and reject partial or malformed values',()=>{
 const base={ADMIN_TOKEN:'x'.repeat(40)};
 const off=parseRuntimeConfig(['--service-env'],base,'.');assert.equal(off.discordClientId,'');assert.equal(off.discordClientSecret,'');
 const on=parseRuntimeConfig(['--service-env'],{...base,DISCORD_CLIENT_ID:'123456789012345678',DISCORD_CLIENT_SECRET:'secret-value'},'.');assert.equal(on.discordClientId,'123456789012345678');assert.equal(on.discordClientSecret,'secret-value');
 for(const env of [{DISCORD_CLIENT_ID:'123'},{DISCORD_CLIENT_SECRET:'secret'}])assert.throws(()=>parseRuntimeConfig(['--service-env'],{...base,...env},'.'),e=>e.code==='INVALID_DISCORD_OAUTH');
 for(const env of [{DISCORD_CLIENT_ID:'12a',DISCORD_CLIENT_SECRET:'secret'},{DISCORD_CLIENT_ID:'1'.repeat(33),DISCORD_CLIENT_SECRET:'secret'},{DISCORD_CLIENT_ID:'123',DISCORD_CLIENT_SECRET:'bad secret'},{DISCORD_CLIENT_ID:'123',DISCORD_CLIENT_SECRET:'s'.repeat(257)}])
  assert.throws(()=>parseRuntimeConfig(['--service-env'],{...base,...env},'.'),e=>e.code==='INVALID_DISCORD_OAUTH');
});

test('player sessions survive a restart when a session file is set',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'fd-sessions-'));
 try{
  const file=join(dir,'player-sessions.json');
  const a=make({sessionFile:file});const {state}=login(a.auth);const r=await callback(a.auth,state);const before=a.auth.session(playerReq(r));
  const b=make({sessionFile:file});const after=b.auth.session(playerReq(r));
  assert.notEqual(after,null);assert.equal(after.discordId,before.discordId);assert.equal(after.name,before.name);assert.equal(after.csrfToken,before.csrfToken);
 }finally{rmSync(dir,{recursive:true,force:true});}
});

test('the session file stores only the sha256 of the cookie id, never the raw id',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'fd-sessions-'));
 try{
  const file=join(dir,'player-sessions.json');
  const a=make({sessionFile:file});const {state}=login(a.auth);const r=await callback(a.auth,state);
  const id=cookieNamed(r,'fd_player').split(';')[0].slice('fd_player='.length);
  const text=readFileSync(file,'utf8');
  assert.equal(text.includes(id),false);assert.equal(text.includes(createHash('sha256').update(id).digest('hex')),true);
 }finally{rmSync(dir,{recursive:true,force:true});}
});

test('logout removes the session from the file so a restart does not restore it',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'fd-sessions-'));
 try{
  const file=join(dir,'player-sessions.json');
  const a=make({sessionFile:file});const {state}=login(a.auth);const r=await callback(a.auth,state);const pr=playerReq(r);
  a.auth.logout(pr,res());
  const c=make({sessionFile:file});assert.equal(c.auth.session(pr),null);
  assert.deepEqual(JSON.parse(readFileSync(file,'utf8')).sessions,[]);
 }finally{rmSync(dir,{recursive:true,force:true});}
});

test('expired sessions are not loaded from the session file',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'fd-sessions-'));
 try{
  const file=join(dir,'player-sessions.json');
  const a=make({sessionFile:file});const {state}=login(a.auth);const r=await callback(a.auth,state);const pr=playerReq(r);
  const b=make({sessionFile:file,now:()=>1000000+7*DAY});assert.equal(b.auth.session(pr),null);
 }finally{rmSync(dir,{recursive:true,force:true});}
});

test('a corrupt session file starts empty without throwing, and the next login rewrites it as valid JSON',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'fd-sessions-'));
 try{
  const file=join(dir,'player-sessions.json');writeFileSync(file,'not json');
  const a=make({sessionFile:file});assert.equal(a.auth.session(req({cookie:'fd_player='+'a'.repeat(64)})),null);
  const {state}=login(a.auth);const r=await callback(a.auth,state);assert.equal(r.headers.Location,'/');
  const parsed=JSON.parse(readFileSync(file,'utf8'));assert.equal(parsed.version,1);assert.equal(parsed.sessions.length,1);
  assert.notEqual(a.auth.session(playerReq(r)),null);
 }finally{rmSync(dir,{recursive:true,force:true});}
});

test('without a session file no file is written after a login',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'fd-sessions-'));
 try{
  const {auth}=make();const {state}=login(auth);await callback(auth,state);
  assert.deepEqual(readdirSync(dir),[]);
 }finally{rmSync(dir,{recursive:true,force:true});}
});
