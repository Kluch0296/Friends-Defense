import test from 'node:test';import assert from 'node:assert/strict';import {createServer,connect} from 'node:net';import {once} from 'node:events';import {join} from 'node:path';import {WebSocket} from 'ws';import {moduleAt,root} from '../helpers.mjs';
const {startHttp}=await moduleAt('src/adapters/http.ts');
const pause=ms=>new Promise(r=>setTimeout(r,ms));
let seq=1;
const engine={publicSnapshot:()=>({sessionEpoch:'epoch',seq:seq++,pad:'x'.repeat(600000)}),adminSnapshot:()=>({admin:{storageReady:true,discordStatus:'disabled'}})};
async function start(limits,stream){const probe=createServer();probe.listen(0,'127.0.0.1');await once(probe,'listening');const port=probe.address().port;await new Promise(r=>probe.close(r));const origin='http://127.0.0.1:'+port;const http=await startHttp(engine,{port,host:'127.0.0.1',publicOrigin:origin},join(root,'dist/public'),limits,stream);return {origin,wsUrl:origin.replace('http:','ws:')+'/api/stream',http};}
function open(wsUrl,origin){const ws=new WebSocket(wsUrl,origin===undefined?{}:{origin});ws.on('error',()=>{});return ws;}
async function refusedStatus(ws){const [,response]=await once(ws,'unexpected-response');response.resume();return response.statusCode;}

test('slow spectator whose socket stops draining is closed with 1013',{timeout:60000},async()=>{const {origin,wsUrl,http}=await start({maxSpectators:50});const ws=open(wsUrl,origin);
 try{await once(ws,'message');ws._socket.pause();await pause(3000);ws._socket.resume();const [code]=await Promise.race([once(ws,'close'),pause(20000).then(()=>{throw new Error('no close within 20 s');})]);assert.equal(code,1013);}
 finally{ws.terminate();await http.close();}});

// 8.4 (U2): a light-stream spectator (subprotocol) is bound by the same 1 MiB send buffer; frames without serverWallMs are key frames.
test('slow light-stream spectator whose socket stops draining is closed with 1013',{timeout:60000},async()=>{const {LIGHT_STREAM_PROTOCOL}=await moduleAt('src/shared/frame-stream.ts');const {origin,wsUrl,http}=await start({maxSpectators:50});const ws=new WebSocket(wsUrl,LIGHT_STREAM_PROTOCOL,{origin});ws.on('error',()=>{});
 try{await once(ws,'message');assert.equal(ws.protocol,LIGHT_STREAM_PROTOCOL);ws._socket.pause();await pause(3000);ws._socket.resume();const [code]=await Promise.race([once(ws,'close'),pause(20000).then(()=>{throw new Error('no close within 20 s');})]);assert.equal(code,1013);}
 finally{ws.terminate();await http.close();}});

test('spectator message is closed with 1008 (observation only)',{timeout:60000},async()=>{const {origin,wsUrl,http}=await start({maxSpectators:50});const ws=open(wsUrl,origin);
 try{await once(ws,'message');const closed=once(ws,'close');ws.send('x');const [code]=await closed;assert.equal(code,1008);}
 finally{ws.terminate();await http.close();}});

test('wrong or missing origin is refused with 403',{timeout:60000},async()=>{const {wsUrl,http}=await start({maxSpectators:50});
 try{assert.equal(await refusedStatus(open(wsUrl,'http://evil.example')),403);assert.equal(await refusedStatus(open(wsUrl)),403);}
 finally{await http.close();}});

test('spectator limit admits up to maxSpectators and frees a slot after close',{timeout:60000},async()=>{const {origin,wsUrl,http}=await start({maxSpectators:2});const sockets=[];
 try{for(let i=0;i<2;i++){const ws=open(wsUrl,origin);sockets.push(ws);await once(ws,'open');}
 const third=open(wsUrl,origin);sockets.push(third);assert.equal(await refusedStatus(third),403);
 const first=sockets[0];const closed=once(first,'close');first.close();await closed;await pause(200);
 const fourth=open(wsUrl,origin);sockets.push(fourth);await once(fourth,'open');}
 finally{for(const ws of sockets)ws.terminate();await http.close();}});


test('rejected upgrade followed by a client reset does not crash the server',{timeout:60000},async()=>{const {origin,http}=await start({maxSpectators:50});const port=new URL(origin).port;
 try{for(const [path,requestOrigin] of [['/api/stream','http://evil.example'],['/index.html',origin]]){const socket=connect(port,'127.0.0.1');await once(socket,'connect');
 socket.write(`GET ${path} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\nOrigin: ${requestOrigin}\r\n\r\n`);
 const [chunk]=await once(socket,'data');assert.match(chunk.toString('latin1'),/^HTTP\/1\.1 403/);socket.resetAndDestroy();await pause(300);}
 const health=await fetch(origin+'/api/health');assert.equal(health.status,200);}
 finally{await http.close();}});

// 8.4 S-3 (U7): a spectator that stops answering ping is closed within two ping intervals and frees its slot; a live one stays connected.
test('spectator that answers ping stays connected',{timeout:60000},async()=>{const {origin,wsUrl,http}=await start({maxSpectators:50},{keyFrameIntervalMs:5000,pingIntervalMs:200});const ws=open(wsUrl,origin);let closed=false;ws.on('close',()=>{closed=true;});
 try{await once(ws,'open');await pause(1200);assert.equal(closed,false,'no close event for a live spectator');assert.equal(ws.readyState,WebSocket.OPEN);}
 finally{ws.terminate();await http.close();}});

test('spectator that stops answering ping is closed and its slot is freed',{timeout:60000},async()=>{const {origin,wsUrl,http}=await start({maxSpectators:50},{keyFrameIntervalMs:5000,pingIntervalMs:200});const port=new URL(origin).port;const live=open(wsUrl,origin);await once(live,'open');
 const socket=connect(port,'127.0.0.1');socket.on('error',()=>{});await once(socket,'connect');
 try{socket.write(`GET /api/stream HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\nOrigin: ${origin}\r\n\r\n`);
  let head='';await waitForHead(socket,chunk=>{head+=chunk.toString('latin1');return head.includes('\r\n\r\n');});assert.match(head,/^HTTP\/1\.1 101/);
  assert.equal(http.stats().spectators,2);socket.pause();
  await waitFor(()=>http.stats().spectators===1,2000);assert.equal(http.stats().spectators,1,'the silent spectator slot is freed within 2 s');assert.equal(live.readyState,WebSocket.OPEN);
  /* a paused socket does not read the server's FIN, so the close event is observed after resume */
  socket.resume();await Promise.race([once(socket,'close'),pause(2000).then(()=>{throw new Error('silent spectator socket not closed within 2 s');})]);}
 finally{socket.destroy();live.terminate();await http.close();}});

async function waitForHead(socket,more){return new Promise((resolve,reject)=>{const onData=chunk=>{if(more(chunk)){socket.removeListener('data',onData);resolve();}};socket.on('data',onData);socket.once('error',reject);});}
async function waitFor(check,timeout){const start=Date.now();while(Date.now()-start<timeout){if(check())return;await pause(20);}}
