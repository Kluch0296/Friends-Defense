import {createHash,randomBytes,timingSafeEqual} from 'node:crypto';
import type {IncomingMessage,ServerResponse} from 'node:http';

const COOKIE='fd_admin';
const MAX_AGE_MS=8*60*60*1000;
const digest=(value:string)=>createHash('sha256').update(value).digest();
const equal=(a:string,b:string)=>timingSafeEqual(digest(a),digest(b));
export interface AdminSession {csrfToken:string;expiresAt:number}
/** Ephemeral server sessions: no browser token persistence, forwarded-IP trust or sliding expiry. */
export function createAdminAuth(options:{adminToken:string;publicOrigin:string;cookieSecure:boolean;now?:()=>number}) {
 const now=options.now??Date.now,sessions=new Map<string,AdminSession>(),attempts=new Map<string,{start:number;count:number}>();
 const sweep=()=>{const t=now();for(const [id,s] of sessions)if(s.expiresAt<=t)sessions.delete(id);for(const [ip,a] of attempts)if(t-a.start>=60000)attempts.delete(ip);};
 const originUrl=new URL(options.publicOrigin),secure=options.cookieSecure||originUrl.protocol==='https:',localHttp=originUrl.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(originUrl.hostname);
 const cookie=(value:string,maxAge:number)=>COOKIE+'='+value+'; Path=/api/admin; HttpOnly; SameSite=Strict; Max-Age='+maxAge+(secure?'; Secure':'');
 const key=(req:IncomingMessage)=>{const matches=(req.headers.cookie??'').split(';').map(x=>x.trim()).filter(x=>x.startsWith(COOKIE+'='));if(matches.length!==1)return null;const value=matches[0]!.slice(COOKIE.length+1);return /^[a-f0-9]{64}$/.test(value)?value:null;};
 const session=(req:IncomingMessage)=>{sweep();const id=key(req);return id?sessions.get(id)??null:null;};
 return {
  session,
  origin(req:IncomingMessage){return req.headers.origin===options.publicOrigin&&(originUrl.protocol==='https:'||localHttp&&['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress??''));},
  csrf(req:IncomingMessage,s:AdminSession){const value=req.headers['x-csrf-token'];return typeof value==='string'&&value.length<=256&&equal(value,s.csrfToken);},
  login(req:IncomingMessage,res:ServerResponse,token:string):AdminSession|'RATE_LIMITED'|'UNAUTHORIZED'{
   sweep();const ip=req.socket.remoteAddress??'unknown',t=now();let bucket=attempts.get(ip);
   if(!bucket){if(attempts.size>=1024)return 'RATE_LIMITED';bucket={start:t,count:0};attempts.set(ip,bucket);}
   if(bucket.count>=5)return 'RATE_LIMITED';bucket.count++;
   if(!equal(token,options.adminToken))return 'UNAUTHORIZED';
   if(sessions.size>=512)return 'RATE_LIMITED';
   const id=randomBytes(32).toString('hex'),s={csrfToken:randomBytes(32).toString('hex'),expiresAt:t+MAX_AGE_MS};sessions.set(id,s);res.setHeader('Set-Cookie',cookie(id,MAX_AGE_MS/1000));return s;
  },
  logout(req:IncomingMessage,res:ServerResponse){const id=key(req);if(id)sessions.delete(id);res.setHeader('Set-Cookie',cookie('',0));},
  close(){sessions.clear();attempts.clear();}
 };
}

export async function readAdminJson(req:IncomingMessage):Promise<unknown> {
 if(req.headers['content-type']?.split(';')[0]?.trim().toLowerCase()!=='application/json'){req.resume();throw new Error('INVALID_COMMAND');}
 const length=req.headers['content-length'];if(length!==undefined&&(!/^\d+$/.test(length)||Number(length)>16384)){req.resume();throw new Error('INVALID_COMMAND');}
 return new Promise((resolve,reject)=>{
  const parts:Buffer[]=[];let bytes=0,oversized=false;
  req.on('data',(chunk:Buffer)=>{bytes+=chunk.length;if(bytes>16384){oversized=true;parts.length=0;}else if(!oversized)parts.push(Buffer.from(chunk));});
  req.once('aborted',()=>reject(new Error('INVALID_COMMAND')));req.once('error',()=>reject(new Error('INVALID_COMMAND')));
  req.once('end',()=>{try{if(oversized)throw new Error('INVALID_COMMAND');const text=new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(parts));resolve(JSON.parse(text));}catch{reject(new Error('INVALID_COMMAND'));}});
 });
}
