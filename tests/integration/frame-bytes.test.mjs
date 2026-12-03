import test from 'node:test';import assert from 'node:assert/strict';import {createServer} from 'node:net';import {once} from 'node:events';import {join} from 'node:path';import {WebSocket} from 'ws';import {moduleAt,root} from '../helpers.mjs';
import {adminFixture} from '../admin-helpers.mjs';
const {startHttp}=await moduleAt('src/adapters/http.ts');
async function start(engine){const probe=createServer();probe.listen(0,'127.0.0.1');await once(probe,'listening');const port=probe.address().port;await new Promise(r=>probe.close(r));const origin='http://127.0.0.1:'+port;const http=await startHttp(engine,{port,host:'127.0.0.1',publicOrigin:origin},join(root,'dist/public'),{maxSpectators:50});return {origin,wsUrl:origin.replace('http:','ws:')+'/api/stream',http};}
// Every wait is bounded below the test timeout, so a missing frame fails the assertion and the finally teardown still closes
// the server, its 50 ms frame timer and the socket instead of leaving the node --test process alive.
async function within(promise,ms,label){let timer;try{return await Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error(label+' within '+ms+' ms')),ms);})]);}finally{clearTimeout(timer);}}
function open(wsUrl,origin){const ws=new WebSocket(wsUrl,{origin});ws.on('error',()=>{});return ws;}
const nextMessage=(ws,label)=>within(once(ws,'message'),20000,label);

test('/api/snapshot body is byte-identical to JSON.stringify of the public snapshot',{timeout:60000},async()=>{const f=await adminFixture();let http;
 try{const started=await start(f.engine);http=started.http;const response=await within(fetch(started.origin+'/api/snapshot'),20000,'snapshot response');const body=await response.text();assert.equal(response.status,200);assert.equal(response.headers.get('content-type'),'application/json; charset=utf-8');assert.equal(body,JSON.stringify(f.engine.publicSnapshot()));}
 finally{await http?.close();await f.engine.close();}});

test('websocket snapshot text frame is byte-identical to JSON.stringify({type:"snapshot",snapshot})',{timeout:60000},async()=>{const f=await adminFixture();let http,ws;
 try{const started=await start(f.engine);http=started.http;ws=open(started.wsUrl,started.origin);const [data,isBinary]=await nextMessage(ws,'first frame');assert.equal(isBinary,false);assert.equal(data.toString('utf8'),JSON.stringify({type:'snapshot',snapshot:f.engine.publicSnapshot()}));}
 finally{ws?.terminate();await http?.close();await f.engine.close();}});

test('engine without publicFrame falls back to JSON.stringify of publicSnapshot on both paths and re-encodes each new publication',{timeout:60000},async()=>{let seq=1,epoch='stub-epoch';const stub={publicSnapshot:()=>({sessionEpoch:epoch,seq,pad:'синтетика '+epoch+' '+seq}),adminSnapshot:()=>({admin:{storageReady:true,discordStatus:'disabled'}})};let http,ws;
 try{const started=await start(stub);http=started.http;ws=open(started.wsUrl,started.origin);const firstMessage=nextMessage(ws,'first fallback frame');
  const response=await within(fetch(started.origin+'/api/snapshot'),20000,'fallback snapshot response');const body=await response.text();assert.equal(body,JSON.stringify(stub.publicSnapshot()));
  const [data,isBinary]=await firstMessage;assert.equal(isBinary,false);assert.equal(data.toString('utf8'),JSON.stringify({type:'snapshot',snapshot:stub.publicSnapshot()}));
  seq=2;const [second]=await nextMessage(ws,'frame for a new seq');assert.equal(second.toString('utf8'),JSON.stringify({type:'snapshot',snapshot:stub.publicSnapshot()}));
  epoch='stub-epoch-2';seq=3;const [third]=await nextMessage(ws,'frame for a new epoch');assert.equal(third.toString('utf8'),JSON.stringify({type:'snapshot',snapshot:stub.publicSnapshot()}));}
 finally{ws?.terminate();await http?.close();}});

test('publicFrame json is reused for the same seq and recomputed after a new publication',{timeout:60000},async()=>{const f=await adminFixture();
 try{const first=f.engine.publicFrame();assert.equal(first.json,JSON.stringify(f.engine.publicSnapshot()));assert.equal(f.engine.publicFrame().json,first.json);assert.equal(first.seq,f.engine.publicSnapshot().seq);assert.equal(first.sessionEpoch,f.engine.publicSnapshot().sessionEpoch);
  await f.step(40);const second=f.engine.publicFrame();assert.notEqual(second.seq,first.seq);assert.equal(second.seq,f.engine.publicSnapshot().seq);assert.equal(second.json,JSON.stringify(f.engine.publicSnapshot()));}
 finally{await f.engine.close();}});

// 8.4 (U2, F-2): the light stream. A spectator with LIGHT_STREAM_PROTOCOL gets the key frame first and then light frames and
// heartbeats; a socket without a subprotocol keeps the full-snapshot stream above. Both sockets watch the same engine, so every
// seq seen by both must rebuild to the very JSON text the full stream sent for it.
const {LIGHT_STREAM_PROTOCOL,FrameStreamDecoder}=await moduleAt('src/shared/frame-stream.ts');const {isPublicSnapshot}=await moduleAt('src/shared/validation.ts');
const pauseReal=ms=>new Promise(r=>setTimeout(r,ms));
function watch(wsUrl,origin,light){const ws=light?new WebSocket(wsUrl,LIGHT_STREAM_PROTOCOL,{origin}):new WebSocket(wsUrl,{origin});ws.on('error',()=>{});const messages=[];ws.on('message',data=>messages.push(data.toString('utf8')));return {ws,messages};}
function rebuild(messages){const decoder=new FrameStreamDecoder();return messages.map(text=>{const message=JSON.parse(text),decoded=decoder.decode(message);assert.notEqual(decoded,'gap','the light stream has no gaps');return {type:message.type,bytes:Buffer.byteLength(text),frame:decoded.snapshot,json:JSON.stringify(decoded.snapshot)};});}
const median=list=>{const s=[...list].sort((a,b)=>a-b);return s[Math.floor(s.length/2)];};

test('light stream: the first message is the key frame, identical to the full-stream message of that seq',{timeout:60000},async()=>{const f=await adminFixture();let http,light;
 try{const started=await start(f.engine);http=started.http;light=watch(started.wsUrl,started.origin,true);await within(once(light.ws,'open'),20000,'light open');assert.equal(light.ws.protocol,LIGHT_STREAM_PROTOCOL);
  await within((async()=>{while(!light.messages.length)await pauseReal(20);})(),20000,'key frame');assert.equal(light.messages[0],JSON.stringify({type:'snapshot',snapshot:f.engine.publicSnapshot()}));}
 finally{light?.ws.terminate();await http?.close();await f.engine.close();}});

test('light stream in a Hero Defense battle with 250 enemies rebuilds every frame byte-identically and is many times lighter',{timeout:120000},async()=>{const f=await adminFixture();let http,light,full;
 try{assert.equal((await f.command({type:'admin-phase',action:'hero'})).ok,true);const {wallColumn}=f.engine.publicSnapshot().map.layout;for(let b=0;b<10;b++)assert.equal((await f.command({type:'admin-enemy-spawn',kind:b%2?'brute':'fighter',count:25,cell:{x:wallColumn+2+b*2,y:11}})).ok,true);
  assert.equal(f.engine.publicSnapshot().enemies.length,250);const started=await start(f.engine);http=started.http;light=watch(started.wsUrl,started.origin,true);full=watch(started.wsUrl,started.origin,false);
  await within(Promise.all([once(light.ws,'open'),once(full.ws,'open')]),20000,'sockets open');
  // 40 publications of 200 ms of game wall time each: 8 s of server wall time, so the 5 s key interval repeats a key frame.
  for(let k=0;k<40;k++){await f.step(4);await pauseReal(70);}await pauseReal(200);
  const rebuilt=rebuild(light.messages),fullBySeq=new Map(full.messages.map(text=>{const snapshot=JSON.parse(text).snapshot;return [snapshot.seq,JSON.stringify(snapshot)];}));
  let matched=0;for(const r of rebuilt){assert.equal(isPublicSnapshot(r.frame),true,'a rebuilt frame is a public snapshot: no private field enters');const expected=fullBySeq.get(r.frame.seq);if(expected!==undefined){assert.equal(r.json,expected,'seq '+r.frame.seq+' rebuilds the full-stream JSON');matched++;}}
  assert.ok(matched>=20,'compared '+matched+' frames');assert.equal(rebuilt[0].type,'snapshot');
  const lights=rebuilt.filter(r=>r.type==='frame'),keys=rebuilt.filter(r=>r.type==='snapshot'),fullBytes=full.messages.map(t=>Buffer.byteLength(t));
  assert.ok(keys.length>=2,'a periodic key frame: '+keys.length);assert.ok(lights.length>=20);
  assert.ok(median(lights.map(r=>r.bytes))*5<median(fullBytes),'light '+median(lights.map(r=>r.bytes))+' B vs full '+median(fullBytes)+' B');
  const lightTotal=rebuilt.reduce((s,r)=>s+r.bytes,0),fullTotal=fullBytes.reduce((s,b)=>s+b,0);assert.ok(lightTotal*3<fullTotal,'light stream '+lightTotal+' B vs full stream '+fullTotal+' B');
  for(const text of light.messages.slice(1)){const message=JSON.parse(text);if(message.type==='frame'){assert.equal('map' in message.patch||'catalogs' in message.patch,false);for(const key of Object.keys(message.patch))assert.ok(key in rebuilt[0].frame,'patch key '+key+' is a public frame field');}}}
 finally{light?.ws.terminate();full?.ws.terminate();await http?.close();await f.engine.close();}});

test('light stream on a pause without changes sends only heartbeats, never the state again',{timeout:60000},async()=>{const f=await adminFixture();let http,light,full;
 try{assert.equal((await f.command({type:'admin-time',paused:true})).ok,true);await f.step(1);const started=await start(f.engine);http=started.http;light=watch(started.wsUrl,started.origin,true);full=watch(started.wsUrl,started.origin,false);
  await within(Promise.all([once(light.ws,'open'),once(full.ws,'open')]),20000,'sockets open');
  // Six paused publications of one second of game wall time each, past the 5 s key interval.
  for(let k=0;k<6;k++){await f.step(20);await pauseReal(80);}await pauseReal(200);
  const rebuilt=rebuild(light.messages);assert.equal(rebuilt[0].type,'snapshot');const later=rebuilt.slice(1);
  assert.ok(later.length>=5,'heartbeats: '+later.length);assert.deepEqual([...new Set(later.map(r=>r.type))],['heartbeat']);assert.ok(later.every(r=>r.bytes<200),'heartbeat bytes '+later.map(r=>r.bytes));
  assert.equal(rebuilt.at(-1).frame.seq,f.engine.publicSnapshot().seq);assert.equal(rebuilt.at(-1).json,JSON.stringify(f.engine.publicSnapshot()),'the client still holds the current paused frame');
  assert.ok(full.messages.length>=6&&full.messages.every(t=>JSON.parse(t).type==='snapshot'),'the full stream is unchanged');}
 finally{light?.ws.terminate();full?.ws.terminate();await http?.close();await f.engine.close();}});
