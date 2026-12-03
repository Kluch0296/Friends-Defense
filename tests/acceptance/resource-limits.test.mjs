import test,{after} from 'node:test';import assert from 'node:assert/strict';import {once} from 'node:events';import {connect} from 'node:net';import {request} from 'node:http';import {WebSocket} from 'ws';import {moduleAt,fixture,environment} from '../helpers.mjs';import {port,launch as start,halt,send,ready} from './production-harness.mjs';
const {simulatorAddress}=await moduleAt('src/adapters/simulator.ts');
const pause=ms=>new Promise(r=>setTimeout(r,ms));
// A test that times out never reaches its finally: every server it launched is stopped after the file, so none outlives the run.
const launched=[];const launch=(...args)=>{const instance=start(...args);launched.push(instance);return instance;};
after(async()=>{for(const instance of launched)await halt(instance);});
function open(wsUrl,origin){const ws=new WebSocket(wsUrl,{origin});ws.on('error',()=>{});return ws;}
async function refusedStatus(ws){const [,response]=await once(ws,'unexpected-response');response.resume();return response.statusCode;}

test('dist serves 50 spectators, refuses the 51st with 403 and admits again after a slot frees',{timeout:120000},async()=>{const dir=fixture(),p=await port(),file=environment(dir,p);const url='http://127.0.0.1:'+p,wsUrl=url.replace('http:','ws:')+'/api/stream';const instance=launch(file,true);const sockets=[];
 try{assert.deepEqual(await ready(instance,url),{ok:true,ready:true,discord:'disabled'});
 for(let i=0;i<50;i++){const ws=open(wsUrl,url);sockets.push(ws);await once(ws,'message');}
 assert.equal(await refusedStatus(open(wsUrl,url)),403);
 const first=sockets.shift();const closed=once(first,'close');first.close();await closed;await pause(300);
 const replacement=open(wsUrl,url);sockets.push(replacement);await once(replacement,'message');
 assert.deepEqual(await (await fetch(url+'/api/health')).json(),{ok:true,ready:true,discord:'disabled'});}
 finally{for(const ws of sockets)ws.terminate();await halt(instance);}});

test('fair admission: a burst from one actor does not starve another actor',{timeout:120000},async()=>{const dir=fixture(),p=await port(),file=environment(dir,p);const url='http://127.0.0.1:'+p;const instance=launch(file,true);
 try{await ready(instance,url);
 assert.equal((await send(dir,{actor:'fair_a',receipt:'fair_a_start',displayName:'Аня'})).ok,true);
 assert.equal((await send(dir,{actor:'fair_b',receipt:'fair_b_start',displayName:'Боря'})).ok,true);
 const burst=Array.from({length:14},(_,i)=>send(dir,{actor:'fair_a',receipt:'fair_a_'+i,command:'!статус'}));
 const t0=Date.now();const [a,b]=await Promise.all([Promise.all(burst),send(dir,{actor:'fair_b',receipt:'fair_b_status',command:'!статус'})]);const delta=(Date.now()-t0)/1000;
 assert.notEqual(b.code,'RATE_LIMITED');
 const admitted=a.filter(r=>r.code!=='RATE_LIMITED').length,limited=a.filter(r=>r.code==='RATE_LIMITED').length;const refill=Math.ceil(4*delta);
 assert.ok(admitted>=1&&admitted<=8+refill,'fair_a admitted '+admitted+' limited '+limited+' delta '+delta.toFixed(3)+' s');
 assert.ok(limited>=Math.max(1,14-(8+refill)),'fair_a admitted '+admitted+' limited '+limited+' delta '+delta.toFixed(3)+' s');}
 finally{await halt(instance);}});

test('simulator refuses the 17th open connection and recovers after the 16 close',{timeout:120000},async()=>{const dir=fixture(),p=await port(),file=environment(dir,p);const url='http://127.0.0.1:'+p;const instance=launch(file,true);const address=simulatorAddress(dir);const held=[];
 try{await ready(instance,url);
 for(let i=0;i<16;i++){const socket=connect(address);socket.on('error',()=>{});held.push(socket);await once(socket,'connect');}
 const extra=connect(address),received=[];extra.on('error',()=>{});extra.on('data',d=>received.push(d));
 await Promise.race([once(extra,'close'),pause(2000).then(()=>{throw new Error('17th connection stayed open');})]);
 assert.equal(received.length,0);
 const closed=held.map(socket=>once(socket,'close'));for(const socket of held)socket.destroy();await Promise.all(closed);await pause(300);
 assert.equal((await send(dir,{actor:'sim_cap',receipt:'after_cap',displayName:'Вера'})).ok,true);}
 finally{for(const socket of held)socket.destroy();await halt(instance);}});

test('admin login body above 16 KiB is rejected with 400 INVALID_COMMAND',{timeout:60000},async()=>{const dir=fixture(),p=await port(),file=environment(dir,p);const url='http://127.0.0.1:'+p;const instance=launch(file,true);
 try{await ready(instance,url);const body=JSON.stringify({token:'x'.repeat(20*1024)});
 const {status,text}=await new Promise((resolve,reject)=>{const req=request(url+'/api/admin/login',{method:'POST',headers:{'Content-Type':'application/json','Content-Length':Buffer.byteLength(body),Origin:url}},res=>{let data='';res.setEncoding('utf8');res.on('data',c=>data+=c);res.on('end',()=>resolve({status:res.statusCode,text:data}));});req.on('error',reject);req.end(body);});
 assert.equal(status,400);assert.equal(JSON.parse(text).code,'INVALID_COMMAND');}
 finally{await halt(instance);}});
