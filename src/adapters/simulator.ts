import {StringDecoder} from 'node:string_decoder';
import {createServer} from 'node:net';
import type {Server} from 'node:net';
import {createHash,timingSafeEqual} from 'node:crypto';
import {join} from 'node:path';
import {chmodSync,unlinkSync,existsSync} from 'node:fs';
import type {RuntimeConfig} from '../infrastructure/runtime-config.js';
import type {GameEngine} from '../application/engine.js';
import {parseRussianCommand} from './command-parser.js';
import {safeObject} from '../shared/validation.js';
export function simulatorAddress(dataDir:string):string {return process.platform==='win32'?'\\\\.\\pipe\\friends-defense-'+createHash('sha256').update(dataDir).digest('hex').slice(0,24):join(dataDir,'simulator.sock');}
const secretEqual=(a:string,b:string)=>timingSafeEqual(createHash('sha256').update(a).digest(),createHash('sha256').update(b).digest());
export async function startSimulator(engine:GameEngine,config:RuntimeConfig):Promise<{server:Server;close():Promise<void>}> {
 if(!config.trustedSimulator)throw new Error('TEST_MODE_REQUIRED');
 const address=simulatorAddress(config.dataDir);if(process.platform!=='win32'&&existsSync(address))unlinkSync(address);
 let clients=0;const sockets=new Set<import('node:net').Socket>();
 const server=createServer(socket=>{
 if(clients>=16){socket.destroy();return;}clients++;sockets.add(socket);let buffer='',bytes=0,handled=false;const decoder=new StringDecoder('utf8');
 socket.setTimeout(5000,()=>socket.destroy());socket.on('error',()=>{});socket.on('close',()=>{clients--;sockets.delete(socket);});
 const refuse=(code:string,message:string)=>{handled=true;socket.end(JSON.stringify({ok:false,code,message})+'\n');};
 socket.on('data',data=>{if(handled)return;bytes+=data.length;if(bytes>16384){refuse('INVALID_COMMAND','Слишком большой запрос.');return;}buffer+=decoder.write(data);const end=buffer.indexOf('\n');if(end<0)return;handled=true;
 void (async()=>{try{const request=JSON.parse(buffer.slice(0,end)) as Record<string,unknown>;
 if(!safeObject(request)||Object.keys(request).some(k=>!['token','actor','receipt','command','displayName'].includes(k))||typeof request.token!=='string'||!secretEqual(request.token,config.adminToken)){refuse('UNAUTHORIZED','Доступ оператора не подтверждён.');return;}
 if(typeof request.actor!=='string'||!/^[-a-zA-Z0-9_]{1,64}$/.test(request.actor)||typeof request.receipt!=='string'||!/^[-a-zA-Z0-9_]{1,128}$/.test(request.receipt)||typeof request.command!=='string'||[...request.command].length>512||(request.displayName!==undefined&&(typeof request.displayName!=='string'||[...request.displayName].length>64))){refuse('INVALID_COMMAND','Некорректный запрос оператора.');return;}
 const snapshot=engine.publicSnapshot();const parsed=parseRussianCommand(request.command,snapshot.map.width,snapshot.map.height);if('code' in parsed){refuse(parsed.code,parsed.message);return;}
 if(parsed.type==='join'&&typeof request.displayName==='string')parsed.displayName=request.displayName;
 const result=await engine.dispatch({kind:'simulator',actorId:'sim:'+request.actor,commandId:'sim:'+request.receipt,receivedWallMs:Date.now()},parsed);const response=JSON.stringify(result)+'\n';if(Buffer.byteLength(response,'utf8')>16384){refuse('REPLY_TOO_LARGE','Команда сохранена; ответ слишком велик для локального канала. Повторите получение информации через сайт.');return;}socket.end(response);
 }catch{refuse('INVALID_COMMAND','Запрос не принят.');}})();
 });
 });
 const close=()=>new Promise<void>(resolve=>{for(const s of sockets)s.destroy();if(!server.listening){resolve();return;}server.close(()=>{if(process.platform!=='win32'&&existsSync(address))unlinkSync(address);resolve();});});
 try{await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(address,()=>{server.removeListener('error',reject);resolve();});});if(process.platform!=='win32')chmodSync(address,0o600);}
 catch(error){await close();throw error;}
 return {server,close};
}
