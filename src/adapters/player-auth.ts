import {createHash,randomBytes,timingSafeEqual} from 'node:crypto';
import {readFileSync,writeFileSync,renameSync} from 'node:fs';
import type {IncomingMessage,ServerResponse} from 'node:http';
import type {DiscordAccess} from './discord-access.js';
import {heroName} from './hero-name.js';

const API='https://discord.com/api/v10';
const COOKIE='fd_player',STATE_COOKIE='fd_oauth_state';
const STATE_TTL_MS=600000,SESSION_TTL_MS=7*24*60*60*1000,CALLBACK_WINDOW_MS=60000,CALLBACK_LIMIT=30,MAX_PENDING=256,MAX_SESSIONS=1024;
const digest=(value:string)=>createHash('sha256').update(value).digest();
const equal=(a:string,b:string)=>timingSafeEqual(digest(a),digest(b));
export interface PlayerIdentity {discordId:string;name:string}
export interface PlayerSession extends PlayerIdentity {csrfToken:string;expiresAt:number}
export interface DiscordOAuthPort {exchange(code:string,redirectUri:string):Promise<PlayerIdentity>}

/** Discord OAuth2 (scope identify). The Discord token is used once, never stored, logged or returned; revoke is best effort. */
export function discordOAuthPort(options:{clientId:string;clientSecret:string;fetchImpl?:typeof fetch;timeoutMs?:number}):DiscordOAuthPort {
 const {clientId,clientSecret}=options,fetchImpl=options.fetchImpl??fetch,timeoutMs=options.timeoutMs??5000;
 const json=async(response:Response)=>{try{return await response.json() as unknown;}catch{throw new Error('OAUTH_FAILED');}};
 return {
  async exchange(code:string,redirectUri:string){
   const token=await fetchImpl(API+'/oauth2/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'authorization_code',code,redirect_uri:redirectUri,client_id:clientId,client_secret:clientSecret}),signal:AbortSignal.timeout(timeoutMs)});
   if(!token.ok)throw new Error('OAUTH_FAILED');
   const tokenBody=await json(token) as {access_token?:unknown}|null;const accessToken=typeof tokenBody?.access_token==='string'&&tokenBody.access_token!==''?tokenBody.access_token:null;if(!accessToken)throw new Error('OAUTH_FAILED');
   const me=await fetchImpl(API+'/users/@me',{headers:{Authorization:'Bearer '+accessToken},signal:AbortSignal.timeout(timeoutMs)});
   if(!me.ok)throw new Error('OAUTH_FAILED');
   const user=await json(me) as {id?:unknown;global_name?:unknown;username?:unknown}|null;
   if(typeof user?.id!=='string'||!/^[0-9]{1,32}$/.test(user.id))throw new Error('OAUTH_FAILED');
   const name=heroName({globalName:typeof user.global_name==='string'?user.global_name:null,username:typeof user.username==='string'?user.username:''})??'Защитник';
   void fetchImpl(API+'/oauth2/token/revoke',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({token:accessToken,token_type_hint:'access_token',client_id:clientId,client_secret:clientSecret}),signal:AbortSignal.timeout(timeoutMs)}).catch(()=>{});
   return {discordId:user.id,name};
  }
 };
}

/** Browser player sessions. With sessionFile they survive restarts (stored as sha256 of the cookie id); no X-Forwarded-* trust; no sliding expiry. */
export function createPlayerAuth(options:{clientId:string;publicOrigin:string;cookieSecure:boolean;access:DiscordAccess;oauth:DiscordOAuthPort|null;now?:()=>number;random?:(bytes:number)=>Buffer;sessionFile?:string}) {
 const now=options.now??Date.now,random=options.random??((bytes:number)=>randomBytes(bytes));
 const hashId=(id:string)=>createHash('sha256').update(id).digest('hex');
 const sessions=new Map<string,PlayerSession>(),pending=new Map<string,{expiresAt:number}>();let callbacks:number[]=[];
 const sessionFile=options.sessionFile;
 type Stored={key:string;discordId:string;name:string;csrfToken:string;expiresAt:number};
 const storedOk=(e:unknown,t:number):e is Stored=>{if(typeof e!=='object'||e===null)return false;const x=e as Record<string,unknown>;return typeof x.key==='string'&&/^[a-f0-9]{64}$/.test(x.key)&&typeof x.discordId==='string'&&/^[0-9]{1,32}$/.test(x.discordId)&&typeof x.name==='string'&&x.name.length>=1&&[...x.name].length<=64&&typeof x.csrfToken==='string'&&/^[a-f0-9]{64}$/.test(x.csrfToken)&&typeof x.expiresAt==='number'&&Number.isFinite(x.expiresAt)&&x.expiresAt>t;};
 const load=(file:string)=>{
  let parsed:unknown;
  try{parsed=JSON.parse(readFileSync(file,'utf8'));}
  catch(error){if((error as NodeJS.ErrnoException)?.code!=='ENOENT')console.error('Сессии игроков: файл не прочитан, игроки войдут заново.');return;}
  const list:unknown[]=Array.isArray((parsed as {sessions?:unknown})?.sessions)?(parsed as {sessions:unknown[]}).sessions:[];
  const t=now();
  for(const s of list.filter((e):e is Stored=>storedOk(e,t)).sort((a,b)=>b.expiresAt-a.expiresAt).slice(0,MAX_SESSIONS))sessions.set(s.key,{discordId:s.discordId,name:s.name,csrfToken:s.csrfToken,expiresAt:s.expiresAt});
 };
 const persist=()=>{
  if(!sessionFile)return;
  try{
   const t=now();for(const [k,s] of sessions)if(s.expiresAt<=t)sessions.delete(k);
   const body=JSON.stringify({version:1,sessions:[...sessions].map(([key,s])=>({key,discordId:s.discordId,name:s.name,csrfToken:s.csrfToken,expiresAt:s.expiresAt}))});
   const tmp=sessionFile+'.tmp';writeFileSync(tmp,body,{mode:0o600});renameSync(tmp,sessionFile);
  }catch(error){console.error('Сессии игроков: не сохранены ('+((error as NodeJS.ErrnoException)?.code??'ERROR')+').');}
 };
 if(sessionFile)load(sessionFile);
 const originUrl=new URL(options.publicOrigin),secure=options.cookieSecure||originUrl.protocol==='https:',localHttp=originUrl.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(originUrl.hostname);
 const oauth=options.oauth,enabled=options.clientId!==''&&oauth!==null&&options.access.state==='loaded'&&(originUrl.protocol==='https:'||localHttp);
 const redirectUri=new URL('/auth/discord/callback',options.publicOrigin).href;
 const sweep=()=>{const t=now();for(const [k,v] of pending)if(v.expiresAt<=t)pending.delete(k);for(const [id,s] of sessions)if(s.expiresAt<=t)sessions.delete(id);callbacks=callbacks.filter(x=>t-x<CALLBACK_WINDOW_MS);};
 const secureSuffix=()=>secure?'; Secure':'';
 const stateCookie=(value:string,maxAge:number)=>STATE_COOKIE+'='+value+'; Path=/auth/discord; HttpOnly; SameSite=Lax; Max-Age='+maxAge+secureSuffix();
 const playerCookie=(value:string,maxAge:number)=>COOKIE+'='+value+'; Path=/; HttpOnly; SameSite=Strict; Max-Age='+maxAge+secureSuffix();
 const cookieValues=(req:IncomingMessage,name:string)=>(req.headers.cookie??'').split(';').map(x=>x.trim()).filter(x=>x.startsWith(name+'=')).map(x=>x.slice(name.length+1));
 const cookieKey=(req:IncomingMessage)=>{const matches=cookieValues(req,COOKIE);if(matches.length!==1)return null;const value=matches[0]!;return /^[a-f0-9]{64}$/.test(value)?value:null;};
 const json=(res:ServerResponse,status:number,body:unknown)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(body));};
 const redirect=(res:ServerResponse,location:string,cookies:string[])=>{res.writeHead(302,{Location:location,'Cache-Control':'no-store','Set-Cookie':cookies});res.end();};
 return {
  enabled,
  redirectUri,
  loginRedirect(_req:IncomingMessage,res:ServerResponse):void{
   if(!enabled)return json(res,404,{ok:false,code:'NOT_FOUND'});
   sweep();
   if(pending.size>=MAX_PENDING)return json(res,429,{ok:false,code:'RATE_LIMITED',message:'Слишком много попыток входа. Повторите через минуту.'});
   const state=random(32).toString('hex');pending.set(state,{expiresAt:now()+STATE_TTL_MS});
   const location='https://discord.com/oauth2/authorize?'+new URLSearchParams({response_type:'code',client_id:options.clientId,scope:'identify',state,redirect_uri:redirectUri,prompt:'none'}).toString();
   redirect(res,location,[stateCookie(state,STATE_TTL_MS/1000)]);
  },
  async callback(req:IncomingMessage,res:ServerResponse):Promise<void>{
   if(!enabled||!oauth)return json(res,404,{ok:false,code:'NOT_FOUND'});
   const t=now(),clear=stateCookie('',0),query=new URL(req.url??'/',options.publicOrigin).searchParams;
   const finish=(flag:string|null,cookies:string[]=[])=>redirect(res,flag===null?'/':'/?login='+flag,[clear,...cookies]);
   sweep();
   const state=query.get('state')??'';
   if(query.has('error')){pending.delete(state);return finish('cancelled');}
   const entry=pending.get(state);if(state!=='')pending.delete(state);
   const stored=cookieValues(req,STATE_COOKIE);
   if(!entry||entry.expiresAt<=t||stored.length!==1||!equal(stored[0]!,state))return finish('expired');
   const code=query.get('code')??'';if(!/^[A-Za-z0-9_-]{1,512}$/.test(code))return finish('expired');
   if(callbacks.length>=CALLBACK_LIMIT)return finish('busy');
   callbacks.push(t);
   let identity:PlayerIdentity;
   try{identity=await oauth.exchange(code,redirectUri);}catch{return finish('failed');}
   if(!options.access.allows(identity.discordId))return finish('denied');
   if(sessions.size>=MAX_SESSIONS){const oldest=[...sessions].reduce((a,b)=>b[1].expiresAt<a[1].expiresAt?b:a);sessions.delete(oldest[0]);}
   const id=random(32).toString('hex');
   sessions.set(hashId(id),{discordId:identity.discordId,name:identity.name,csrfToken:random(32).toString('hex'),expiresAt:t+SESSION_TTL_MS});
   persist();
   finish(null,[playerCookie(id,SESSION_TTL_MS/1000)]);
  },
  session(req:IncomingMessage):PlayerSession|null{
   sweep();const id=cookieKey(req);if(!id)return null;const key=hashId(id);const s=sessions.get(key);if(!s||s.expiresAt<=now())return null;
   if(!options.access.allows(s.discordId)){sessions.delete(key);persist();return null;}
   return {...s};
  },
  origin(req:IncomingMessage){return req.headers.origin===options.publicOrigin;},
  csrf(req:IncomingMessage,s:PlayerSession){const value=req.headers['x-csrf-token'];return typeof value==='string'&&value.length<=256&&equal(value,s.csrfToken);},
  logout(req:IncomingMessage,res:ServerResponse):void{const id=cookieKey(req);if(id&&sessions.delete(hashId(id)))persist();res.setHeader('Set-Cookie',playerCookie('',0));},
  close():void{sessions.clear();pending.clear();callbacks=[];}
 };
}
