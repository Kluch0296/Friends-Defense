import {createServer} from 'node:http';
import {readFileSync,existsSync,readdirSync} from 'node:fs';
import {join} from 'node:path';
import {WebSocketServer,WebSocket} from 'ws';
import type {GameEngine} from '../application/engine.js';
import {engineLiveFrame} from '../application/engine.js';
import {FrameStreamEncoder,LIGHT_STREAM_PROTOCOL} from '../shared/frame-stream.js';
import type {RuntimeConfig} from '../infrastructure/runtime-config.js';
import {createAdminAuth,readAdminJson} from './admin-auth.js';
import {validateAdminEnvelope,validatePlayerCommand,exact,string} from '../shared/validation.js';
import type {AdminOperation,PlayerCommand} from '../shared/contracts.js';
import {parseRussianCommand} from './command-parser.js';
import type {createPlayerAuth} from './player-auth.js';
import {createPlayNotices} from './play-notices.js';
import type {GameConfig} from '../domain/config.js';
import {formatBattleText} from '../application/battle-log.js';
import type {BattleLog} from '../application/battle-log.js';
type FrameEngine=Omit<GameEngine,'publicFrame'>&{publicFrame?:GameEngine['publicFrame']};
export async function startHttp(engine:FrameEngine,config:RuntimeConfig,publicRoot:string,limits:GameConfig['limits'],stream:Pick<GameConfig['publication'],'keyFrameIntervalMs'>&{pingIntervalMs?:number}={keyFrameIntervalMs:5000},extras:{helpJson?:string;player?:ReturnType<typeof createPlayerAuth>;battles?:{list(limit?:number):unknown[];get(waveId:string):BattleLog|null}}={}):Promise<{close():Promise<void>;stats():{spectators:number;connections:number}}> {
 const assets=new Map<string,{type:string;data:Buffer}>([
 ['/index.html',{type:'text/html; charset=utf-8',data:readFileSync(join(publicRoot,'index.html'))}],
 ['/main.js',{type:'text/javascript; charset=utf-8',data:readFileSync(join(publicRoot,'main.js'))}],
 ['/styles.css',{type:'text/css; charset=utf-8',data:readFileSync(join(publicRoot,'styles.css'))}],
 ['/art/asset-manifest.json',{type:'application/json',data:readFileSync(join(publicRoot,'art/asset-manifest.json'))}],
 ['/art/friends-defense-atlas.png',{type:'image/png',data:readFileSync(join(publicRoot,'art/friends-defense-atlas.png'))}],
 ['/art/friends-defense-terrain.png',{type:'image/png',data:readFileSync(join(publicRoot,'art/friends-defense-terrain.png'))}],
 ['/art/watchtower.png',{type:'image/png',data:readFileSync(join(publicRoot,'art/watchtower.png'))}]
 ]);
 // «Как играть» (run23): its own page, script and styles; served when the build has them (an older dist/public has none).
 for(const [name,type] of [['help.html','text/html; charset=utf-8'],['help.js','text/javascript; charset=utf-8'],['help.css','text/css; charset=utf-8']] as const)if(existsSync(join(publicRoot,name)))assets.set('/'+name,{type,data:readFileSync(join(publicRoot,name))});
 for(const name of ['help-weapons.webp','help-enemies.webp']){
  const asset=join(publicRoot,'art',name);
  if(existsSync(asset))assets.set('/art/'+name,{type:'image/webp',data:readFileSync(asset)});
 }
 // Monster animation strips (tools/art/pack_enemy_anim.py): anim.json and <id>-walk|attack.webp; an older build has none.
 const enemyArt=join(publicRoot,'art/enemies');
 if(existsSync(enemyArt))for(const name of readdirSync(enemyArt))if(name==='anim.json'||/^[a-z-]+-(walk|attack)\.webp$/.test(name))assets.set('/art/enemies/'+name,{type:name.endsWith('.json')?'application/json':'image/webp',data:readFileSync(join(enemyArt,name))});
 const towerArt=join(publicRoot,'art/towers');
 if(existsSync(towerArt))for(const file of readdirSync(towerArt,{withFileTypes:true})){
  if(file.isFile()&&/^[a-z-]+\.webp$/.test(file.name))assets.set('/art/towers/'+file.name,{type:'image/webp',data:readFileSync(join(towerArt,file.name))});
 }
 const soundsRoot=join(publicRoot,'sounds');
 if(existsSync(soundsRoot))for(const file of readdirSync(soundsRoot,{withFileTypes:true})){
  if(!file.isFile())continue;
  const type=file.name==='credits.txt'?'text/plain; charset=utf-8':/^[a-z-]+\.mp3$/.test(file.name)?'audio/mpeg':null;
  if(type)assets.set('/sounds/'+file.name,{type,data:readFileSync(join(soundsRoot,file.name))});
 }
 const fontsRoot=join(publicRoot,'fonts');if(existsSync(fontsRoot))for(const file of readdirSync(fontsRoot,{withFileTypes:true})){if(file.isFile()&&/^[a-z0-9-]+\.woff2$/.test(file.name))assets.set('/fonts/'+file.name,{type:'font/woff2',data:readFileSync(join(fontsRoot,file.name))});}
 const helpJson=extras.helpJson===undefined?null:Buffer.from(extras.helpJson);
 const auth=createAdminAuth(config);
 const notices=extras.player?.enabled===true?createPlayNotices(engine):null;
 const frameOf=():{sessionEpoch:string;seq:number;json:string}=>engine.publicFrame?engine.publicFrame():((s)=>({sessionEpoch:s.sessionEpoch,seq:s.seq,json:JSON.stringify(s)}))(engine.publicSnapshot());
 const inFlight=new Map<string,number>();let inFlightTotal=0;
 const server=createServer(async(req,res)=>{
 res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');res.setHeader('Cache-Control','no-store');
 const route=req.url?.split('?')[0]??'';const send=(code:number,value:unknown)=>{res.writeHead(code,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(value));};
 if(route.startsWith('/api/admin/')){
  const fail=(status:number,code:string,message:string)=>send(status,{ok:false,code,message});
  try {
   const post=['/api/admin/login','/api/admin/logout','/api/admin/command'].includes(route),get=['/api/admin/session','/api/admin/snapshot'].includes(route)||route.startsWith('/api/admin/custody/')||route==='/api/admin/battles'||route.startsWith('/api/admin/battles/');
   if(!post&&!get){fail(404,'NOT_FOUND','Страница не найдена.');req.resume();return;}
   if(req.method!==(post?'POST':'GET')){res.setHeader('Allow',post?'POST':'GET');fail(405,'METHOD_NOT_ALLOWED','Этот способ запроса недоступен.');req.resume();return;}
   if(post&&!auth.origin(req)){fail(403,'UNAUTHORIZED','Источник запроса не разрешён.');req.resume();return;}
   if(route==='/api/admin/login'){
    const body=await readAdminJson(req);if(!exact(body,{token:string(4096)})){fail(400,'INVALID_COMMAND','Введите токен администратора.');return;}
    const result=auth.login(req,res,(body as {token:string}).token);if(result==='RATE_LIMITED'){res.setHeader('Retry-After','60');fail(429,result,'Слишком много попыток входа. Повторите через минуту.');}else if(result==='UNAUTHORIZED')fail(401,result,'Токен не принят.');else send(200,result);return;
   }
   const session=auth.session(req);
   if(route==='/api/admin/session'){send(200,session?{authenticated:true,...session}:{authenticated:false});return;}
   if(!session){fail(401,'UNAUTHORIZED','Доступ администратора завершён. Войдите снова.');req.resume();return;}
   if(post&&!auth.csrf(req,session)){fail(403,'UNAUTHORIZED','Защита запроса не подтверждена. Войдите снова.');req.resume();return;}
   if(route==='/api/admin/snapshot'){send(200,engine.adminSnapshot());return;}
   if(route.startsWith('/api/admin/custody/')){const id=route.slice('/api/admin/custody/'.length);if(!string()(id)){fail(400,'INVALID_COMMAND','Некорректный ID предмета.');return;}send(200,{itemId:id,entries:engine.custody(id)});return;}
   if(route==='/api/admin/battles'){send(200,{battles:extras.battles?.list()??[]});return;}
   if(route.startsWith('/api/admin/battles/')){const raw=route.slice('/api/admin/battles/'.length),text=raw.endsWith('.txt'),id=text?raw.slice(0,-4):raw;if(!string()(id)){fail(400,'INVALID_COMMAND','Некорректный ID боя.');return;}const log=extras.battles?.get(id)??null;if(!log){fail(404,'NOT_FOUND','Бой не найден.');return;}if(text){res.writeHead(200,{'Content-Type':'text/plain; charset=utf-8'});res.end(formatBattleText(log));}else send(200,log);return;}
   const body=await readAdminJson(req);
   if(route==='/api/admin/logout'){if(!exact(body,{})){fail(400,'INVALID_COMMAND','Некорректный запрос выхода.');return;}auth.logout(req,res);send(200,{ok:true});return;}
   if(!validateAdminEnvelope(body)){fail(400,'INVALID_COMMAND','Проверьте тип операции, поля и допустимые границы.');return;}
   const envelope=body as {requestId:string;operation:AdminOperation;expected?:{mapId:string;phaseId:string}};
   const result=await engine.dispatch({kind:'admin',actorId:'admin',commandId:'admin:'+envelope.requestId,receivedWallMs:Date.now(),...(envelope.expected?{expected:envelope.expected}:{})},envelope.operation);
   send(result.code==='STALE_CONTEXT'||result.code==='IDEMPOTENCY_CONFLICT'?409:result.code==='RATE_LIMITED'?429:result.code==='STORAGE_UNAVAILABLE'?503:200,result);return;
  }catch{if(!res.headersSent)fail(400,'INVALID_COMMAND','Некорректный JSON. Допустимый размер — 16 КиБ.');return;}
 }
 const playRoutes=new Map<string,string>([['/auth/discord/login','GET'],['/auth/discord/callback','GET'],['/api/play/session','GET'],['/api/play/notices','GET'],['/api/play/command','POST'],['/api/play/logout','POST']]);
 if(route.startsWith('/api/play/')||route.startsWith('/auth/discord/')){
  const playFail=(status:number,code:string,message:string)=>send(status,{ok:false,code,message});
  const live=extras.player?.enabled===true?extras.player:null;
  try {
   const need=playRoutes.get(route);
   if(!need){send(404,{ok:false,code:'NOT_FOUND'});req.resume();return;}
   if(req.method!==need){res.setHeader('Allow',need);playFail(405,'METHOD_NOT_ALLOWED','Этот способ запроса недоступен.');req.resume();return;}
   if(route==='/auth/discord/login'){if(!live){send(404,{ok:false,code:'NOT_FOUND'});req.resume();return;}live.loginRedirect(req,res);return;}
   if(route==='/auth/discord/callback'){if(!live){send(404,{ok:false,code:'NOT_FOUND'});req.resume();return;}await live.callback(req,res);return;}
   if(route==='/api/play/session'){
    if(!live){send(200,{enabled:false,authenticated:false});req.resume();return;}
    const s=live.session(req);req.resume();
    if(!s){send(200,{enabled:true,authenticated:false});return;}
    send(200,{enabled:true,authenticated:true,discordId:s.discordId,name:s.name,playerId:engine.playerIdForDiscord?.(s.discordId)??null,csrfToken:s.csrfToken,expiresAt:s.expiresAt});return;
   }
   // A GET like the session check: no Origin or CSRF check (the SameSite=Strict cookie is the guard).
   if(route==='/api/play/notices'){
    if(!live||!notices){send(404,{ok:false,code:'NOT_FOUND'});req.resume();return;}
    req.resume();
    const s=live.session(req);
    if(!s){playFail(401,'UNAUTHORIZED','Войдите через Discord.');return;}
    const raw=new URLSearchParams((req.url??'').split('?')[1]??'').get('after');
    if(raw!==null&&!/^(0|[1-9][0-9]{0,15})$/.test(raw)){playFail(400,'INVALID_COMMAND','Некорректный запрос уведомлений.');return;}
    send(200,{ok:true,...notices.list(engine.playerIdForDiscord?.(s.discordId)??null,raw===null?null:Number(raw))});return;
   }
   if(!live){send(404,{ok:false,code:'NOT_FOUND'});req.resume();return;}
   if(!live.origin(req)){playFail(403,'UNAUTHORIZED','Источник запроса не разрешён.');req.resume();return;}
   const s=live.session(req);
   if(!s){playFail(401,'UNAUTHORIZED','Войдите через Discord.');req.resume();return;}
   if(!live.csrf(req,s)){playFail(403,'UNAUTHORIZED','Защита запроса не подтверждена. Обновите страницу.');req.resume();return;}
   let body:unknown;
   try{body=await readAdminJson(req);}catch{playFail(400,'INVALID_COMMAND','Некорректный JSON. Допустимый размер — 16 КиБ.');return;}
   if(route==='/api/play/logout'){if(!exact(body,{})){playFail(400,'INVALID_COMMAND','Некорректный запрос выхода.');return;}live.logout(req,res);send(200,{ok:true});return;}
   const requestIdOk=exact(body,{requestId:v=>typeof v==='string'&&/^[A-Za-z0-9_-]{8,64}$/.test(v)},{command:()=>true,text:v=>typeof v==='string'&&[...v].length<=512});
   if(!requestIdOk||Object.hasOwn(body as object,'command')===Object.hasOwn(body as object,'text')){playFail(400,'INVALID_COMMAND','Проверьте формат команды.');return;}
   const fields=body as {requestId:string;command?:unknown;text?:string};
   const snap=engine.publicSnapshot(),width=snap.map.width,height=snap.map.height;
   let cmd:PlayerCommand;
   if(Object.hasOwn(fields,'text')){const parsed=parseRussianCommand(fields.text as string,width,height);if('code' in parsed){send(200,{ok:false,code:parsed.code,message:parsed.message});return;}cmd=parsed;}
   else{const structured=fields.command;if(!validatePlayerCommand(structured,width,height)){playFail(400,'INVALID_COMMAND','Проверьте формат команды.');return;}cmd=structured;}
   if(cmd.type==='join')cmd={...cmd,displayName:s.name};
   const count=inFlight.get(s.discordId)??0;
   if(count>=4||inFlightTotal>=64){res.setHeader('Retry-After','1');playFail(429,'RATE_LIMITED','Очередь занята. Повторите позже.');return;}
   inFlight.set(s.discordId,count+1);inFlightTotal++;
   try{const result=await engine.dispatch({kind:'web',actorId:s.discordId,commandId:'web:'+fields.requestId,receivedWallMs:Date.now()},cmd);send(result.code==='STALE_CONTEXT'||result.code==='IDEMPOTENCY_CONFLICT'?409:result.code==='RATE_LIMITED'?429:result.code==='STORAGE_UNAVAILABLE'?503:200,result);}
   catch{if(!res.headersSent)playFail(503,'STORAGE_UNAVAILABLE','Мир временно недоступен.');}
   finally{inFlightTotal--;const left=(inFlight.get(s.discordId)??1)-1;if(left>0)inFlight.set(s.discordId,left);else inFlight.delete(s.discordId);}
   return;
  }catch{if(!res.headersSent)send(503,{ok:false,code:'STORAGE_UNAVAILABLE',message:'Мир временно недоступен.'});return;}
 }
 if(req.method!=='GET'&&req.method!=='HEAD'){if(['/','/api/snapshot','/api/health','/api/stream','/api/help','/help'].includes(route)){res.setHeader('Allow','GET, HEAD');send(405,{ok:false,code:'METHOD_NOT_ALLOWED'});}else send(404,{ok:false,code:'NOT_FOUND'});req.resume();return;}
 if(route==='/api/health'){const admin=engine.adminSnapshot().admin;send(200,{ok:admin.storageReady,ready:admin.storageReady,discord:admin.discordStatus});return;}
 if(route==='/api/snapshot'){if(req.method==='HEAD'){res.writeHead(200);res.end();}else{res.writeHead(200,{'Content-Type':'application/json; charset=utf-8'});res.end(frameOf().json);}return;}
 if(route==='/api/help'){if(!helpJson){send(404,{ok:false,code:'NOT_FOUND'});return;}res.writeHead(200,{'Content-Type':'application/json; charset=utf-8','Content-Length':helpJson.length});res.end(req.method==='HEAD'?undefined:helpJson);return;}
 const asset=assets.get(route==='/'||route==='/admin'?'/index.html':route==='/help'?'/help.html':route);if(!asset){send(404,{ok:false,code:'NOT_FOUND'});return;}res.writeHead(200,{'Content-Type':asset.type,'Content-Length':asset.data.length,...((route.startsWith('/art/enemies/')&&route!=='/art/enemies/anim.json'||route.startsWith('/art/towers/')||route.startsWith('/sounds/'))?{'Cache-Control':'public, max-age=3600'}:{})});res.end(req.method==='HEAD'?undefined:asset.data);
 });
 server.on('clientError',(error,socket)=>{socket.destroy();});let open=0;server.on('connection',socket=>{open++;socket.once('close',()=>{open--;});});
 server.requestTimeout=10000;server.headersTimeout=10000;server.maxConnections=100;
 // A spectator that asks for LIGHT_STREAM_PROTOCOL gets the light stream (8.4, U2); without a subprotocol the stream stays the
// full-snapshot stream used by tools and older clients.
 const wss=new WebSocketServer({noServer:true,maxPayload:16384,perMessageDeflate:false,handleProtocols:protocols=>protocols.has(LIGHT_STREAM_PROTOCOL)?LIGHT_STREAM_PROTOCOL:false});
 server.on('upgrade',(req,socket,head)=>{socket.on('error',()=>{});if(req.url!=='/api/stream'||req.headers.origin!==config.publicOrigin||wss.clients.size>=limits.maxSpectators){socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');const timer=setTimeout(()=>socket.destroy(),5000);timer.unref();socket.once('close',()=>clearTimeout(timer));return;}wss.handleUpgrade(req,socket,head,ws=>wss.emit('connection',ws));});
 const sequences=new WeakMap<WebSocket,number>();
 let wireSeq=-1;let wireEpoch='';let wire=Buffer.alloc(0);
 const frame=()=>{const snapshot=frameOf();if(snapshot.seq!==wireSeq||snapshot.sessionEpoch!==wireEpoch){wireSeq=snapshot.seq;wireEpoch=snapshot.sessionEpoch;wire=Buffer.from('{"type":"snapshot","snapshot":'+snapshot.json+'}');}return {seq:wireSeq,wire};};
 const sendFrame=(ws:WebSocket,snapshot:{seq:number;wire:Buffer})=>{if(ws.readyState!==WebSocket.OPEN||sequences.get(ws)===snapshot.seq)return;if(ws.bufferedAmount>1048576){ws.close(1013,'Требуется обновить состояние');return;}ws.send(snapshot.wire,{binary:false});sequences.set(ws,snapshot.seq);};
 // Light stream: one encoder and one message per seq for all light spectators. Every light spectator gets every message in order
 // (pumpLight sends each new message to all of them at once), so each patch is against the frame they all hold; a new spectator
 // gets the key frame of the current seq first and joins the stream after it.
 const light=new FrameStreamEncoder(stream.keyFrameIntervalMs),lightClients=new Set<WebSocket>();
 let lightSeq=-1,lightEpoch='',lightWire=Buffer.alloc(0),lightKey=false,lightFrame:unknown=null,lightKeyWire:Buffer|null=null;
 const liveOf=():{sessionEpoch:string;seq:number;frame:unknown}=>{const live=engineLiveFrame(engine);const s=live??engine.publicSnapshot();return {sessionEpoch:s.sessionEpoch,seq:s.seq,frame:s};};
 const jsonOf=(current:{sessionEpoch:string;seq:number;frame:unknown})=>()=>{if(engine.publicFrame&&engineLiveFrame(engine)===current.frame){const f=engine.publicFrame();if(f.seq===current.seq&&f.sessionEpoch===current.sessionEpoch)return f.json;}return JSON.stringify(current.frame);};
 const pumpLight=()=>{const current=liveOf();if(current.seq!==lightSeq||current.sessionEpoch!==lightEpoch){const message=light.encode(current.frame,jsonOf(current));lightSeq=current.seq;lightEpoch=current.sessionEpoch;lightWire=Buffer.from(message.text);lightKey=message.key;lightFrame=current.frame;lightKeyWire=null;}const snapshot={seq:lightSeq,wire:lightWire};for(const ws of lightClients)sendFrame(ws,snapshot);return snapshot;};
 const keyOfLight=()=>{if(lightKey)return lightWire;lightKeyWire??=Buffer.from('{"type":"snapshot","snapshot":'+jsonOf({sessionEpoch:lightEpoch,seq:lightSeq,frame:lightFrame})()+'}');return lightKeyWire;};
 wss.on('connection',ws=>{if(ws.protocol===LIGHT_STREAM_PROTOCOL){const current=pumpLight();sendFrame(ws,{seq:current.seq,wire:keyOfLight()});lightClients.add(ws);ws.once('close',()=>lightClients.delete(ws));}else sendFrame(ws,frame());ws.on('message',()=>ws.close(1008,'Только наблюдение'));ws.on('error',()=>{});});
 const pingMs=stream.pingIntervalMs??15000,alive=new WeakSet<WebSocket>();wss.on('connection',ws=>{alive.add(ws);ws.on('pong',()=>alive.add(ws));});const pinger=setInterval(()=>{for(const ws of wss.clients){if(!alive.has(ws)){ws.terminate();continue;}alive.delete(ws);try{ws.ping();}catch{ws.terminate();}}},pingMs);pinger.unref();
 const timer=setInterval(()=>{if(!wss.clients.size)return;if(lightClients.size)pumpLight();let snapshot:{seq:number;wire:Buffer}|null=null;for(const ws of wss.clients)if(!lightClients.has(ws))sendFrame(ws,snapshot??=frame());},50);
 try{await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(config.port,config.host,()=>{server.removeListener('error',reject);resolve();});});}catch{clearInterval(timer);clearInterval(pinger);wss.close();throw new Error('HTTP_START_FAILED');}
 return {close:()=>new Promise<void>(resolve=>{clearInterval(timer);clearInterval(pinger);auth.close();notices?.close();extras.player?.close();for(const ws of wss.clients)ws.terminate();wss.close();server.close(()=>resolve());server.closeAllConnections();}),stats:()=>({spectators:wss.clients.size,connections:open})};
}
