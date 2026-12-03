import {StringDecoder} from 'node:string_decoder';
import {connect} from 'node:net';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {parseEnv} from 'node:util';
import {resolve,join} from 'node:path';
const args=process.argv.slice(2);
try {
 const allowed=new Set(['config-env','actor','roster','receipt','command','name']);const flags=new Map();let service=false;
 for(const arg of args){if(arg==='--service-env'){if(service)throw 0;service=true;continue;}const match=/^--([^=]+)=(.*)$/u.exec(arg);if(!match||!allowed.has(match[1])||flags.has(match[1])||!match[2])throw 0;flags.set(match[1],match[2]);}
 if(Number(service)+Number(flags.has('config-env'))!==1||flags.has('actor')===flags.has('roster'))throw 0;
 const env=flags.has('config-env')?parseEnv(readFileSync(resolve(flags.get('config-env')),'utf8')):process.env;
 const get=key=>flags.get(key),receipt=get('receipt'),command=get('command');if(!receipt||!command||!env.ADMIN_TOKEN||!/^[-a-zA-Z0-9_]{1,128}$/.test(receipt)||[...command].length>512)throw 0;
 const count=get('roster');if(count&&!/^(?:[1-9]|10)$/.test(count))throw 0;if(get('actor')&&!/^[-a-zA-Z0-9_]{1,64}$/.test(get('actor')))throw 0;
 const dataDir=resolve(env.DATA_DIR??'./data');const address=process.platform==='win32'?'\\\\.\\pipe\\friends-defense-'+createHash('sha256').update(dataDir).digest('hex').slice(0,24):join(dataDir,'simulator.sock');
 if(count&&receipt.length+3>128)throw 0;
 const actors=count?Array.from({length:Number(count)},(_,i)=>'roster_'+String(i+1).padStart(2,'0')):[get('actor')];
 async function send(request){return new Promise((resolveResult,reject)=>{
 const socket=connect(address);socket.setTimeout(5000);let buffer='',bytes=0,handled=false;const decoder=new StringDecoder('utf8');
 socket.on('connect',()=>socket.write(JSON.stringify(request)+'\n'));socket.on('data',chunk=>{if(handled)return;bytes+=chunk.length;if(bytes>16384){socket.destroy(new Error('REPLY_TOO_LARGE'));return;}buffer+=decoder.write(chunk);if(buffer.includes('\n')){handled=true;try{resolveResult(JSON.parse(buffer.split('\n')[0]));}catch{reject(new Error('INVALID_REPLY'));}socket.end();}});
 socket.on('error',reject);socket.on('timeout',()=>socket.destroy(new Error('TIMEOUT')));socket.on('close',()=>{if(!handled)reject(new Error('INCOMPLETE_REPLY'));});
 });}
 for(const actor of actors){const name=get('name')??(count?'Тестовый герой '+actor.slice(-2):undefined);const request={token:env.ADMIN_TOKEN,actor,receipt:count?receipt+'_'+actor.slice(-2):receipt,command,...(name?{displayName:name}:{})};if(Buffer.byteLength(JSON.stringify(request)+'\n')>16384)throw 0;
 const result=await send(request);console.log(JSON.stringify(result));if(result.ok!==true)process.exitCode=1;}
} catch {console.error('Локальный оператор недоступен или запрос некорректен. Укажите один источник среды, --actor=ID либо --roster=1..10, --receipt=ID, --command=КОМАНДА.');process.exitCode=1;}
