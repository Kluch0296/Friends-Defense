// 8.4 (U2, F-2): the light spectator stream codec and the spectator client on it.
import {frameWorld} from '../frame-world.mjs';
import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import {build} from 'esbuild';import {moduleAt} from '../helpers.mjs';import {webHarness,mockSockets} from '../acceptance/web-harness.mjs';
const {FrameStreamEncoder,FrameStreamDecoder,LIGHT_STREAM_PROTOCOL}=await moduleAt('src/shared/frame-stream.ts');
const source=(await build({entryPoints:['web/main.ts'],bundle:true,platform:'browser',format:'iife',write:false})).outputFiles[0].text;
const manifest=JSON.parse(readFileSync('public/art/asset-manifest.json','utf8')),html=readFileSync('public/index.html','utf8');
const {project}=await moduleAt('src/application/projection.ts'),{generateCamp}=await moduleAt('src/domain/map.ts'),{loadGameConfig}=await moduleAt('src/domain/config.ts');const config=loadGameConfig(JSON.parse(readFileSync('config/game.json','utf8')));
const frame=(epoch,seq,name='Ира',mapId='map_fixture')=>project(frameWorld({stateVersion:1,gameMs:0,lastObservedWallMs:1000000,speed:1,testMode:true,runId:'run',waveId:'wave',phaseId:'phase',map:generateCamp(mapId,config),items:[],starterGrants:[],players:[{id:'p_a',name,level:1,xp:0,skills:{shooting:0,endurance:0,medicine:0},hp:100,maxHp:100,role:'defense',resources:{coins:160,ore:4,medkits:1},joined:true,deployed:true,manualPassive:false,lastEngagementWallMs:1000000,position:{x:20.5,y:13.5},anchor:{x:20,y:13},defenseAnchor:{x:20,y:13},motionEpoch:0,task:null}]},config),config,epoch,seq,1000000+seq*200,[]);
// Every frame goes through the wire (JSON text) and must come back byte-identical to the server frame of that seq.
function chain(frames,interval=5000){const encoder=new FrameStreamEncoder(interval),decoder=new FrameStreamDecoder();return frames.map(f=>{const full=JSON.stringify(f),message=encoder.encode(f,()=>full),decoded=decoder.decode(JSON.parse(message.text));assert.notEqual(decoded,'gap');assert.equal(JSON.stringify(decoded.snapshot),full,'rebuilt frame '+f.seq+' is byte-identical');return {message,type:JSON.parse(message.text).type,bytes:Buffer.byteLength(message.text),full:Buffer.byteLength(full)};});}
const synthetic=(seq,patch={})=>({sessionEpoch:'e',seq,serverWallMs:1000*seq,gameMs:seq,run:{phaseId:'ph',phase:'hero-defense'},map:{id:'m'},catalogs:{actions:[]},enemies:[],events:[],...patch});

test('first frame is a key frame equal to the legacy message; later changes are light frames that rebuild the same JSON',()=>{
 const frames=[frame('e',1),frame('e',2,'Лена'),frame('e',3,'Лена'),frame('e',4,'Ира')];const out=chain(frames);
 assert.equal(out[0].type,'snapshot');assert.equal(out[0].message.text,JSON.stringify({type:'snapshot',snapshot:frames[0]}));
 assert.deepEqual(out.slice(1).map(o=>o.type),['frame','heartbeat','frame']);
 for(const o of out.slice(1))assert.ok(o.bytes*50<o.full,'light frame '+o.bytes+' B is far below the full '+o.full+' B');
 const patch=JSON.parse(out[1].message.text).patch;assert.deepEqual(Object.keys(patch).sort(),['players','seq','serverWallMs']);assert.equal('map' in patch||'catalogs' in patch,false);
 const action=JSON.stringify(patch.players);assert.equal(action.includes('commandType'),false,'player actions travel only by their changed dynamic fields');
});
test('key frame on a new epoch, map, catalogs, phase and every keyFrameIntervalMs while the state changes; never on an unchanged pause',()=>{
 const types=list=>chain(list,3000).map(o=>o.type);
 assert.deepEqual(types([synthetic(1),synthetic(2),synthetic(3,{sessionEpoch:'f'})]),['snapshot','frame','snapshot']);
 assert.deepEqual(types([synthetic(1),synthetic(2,{map:{id:'n'}})]),['snapshot','snapshot']);
 assert.deepEqual(types([synthetic(1),synthetic(2,{catalogs:{actions:[{id:'a'}]}})]),['snapshot','snapshot']);
 assert.deepEqual(types([synthetic(1),synthetic(2,{run:{phaseId:'next',phase:'hero-defense'}})]),['snapshot','snapshot']);
 assert.deepEqual(types([1,2,3,4,5,6].map(s=>synthetic(s))),['snapshot','frame','frame','snapshot','frame','frame'],'K = 3 s of server wall time');
 assert.deepEqual(types([1,2,3,4,5,6,7,8].map(s=>synthetic(s,{gameMs:0}))),['snapshot','heartbeat','heartbeat','heartbeat','heartbeat','heartbeat','heartbeat','heartbeat'],'an unchanged pause never resends the state');
 const beat=chain([synthetic(1,{gameMs:0}),synthetic(2,{gameMs:0})])[1];assert.ok(beat.bytes<120,'heartbeat is '+beat.bytes+' B');
});
test('id arrays rebuild through insert, removal and reordering; markers, undefined keys and __proto__ keys survive the wire',()=>{
 const e=(id,hp)=>({id,kind:'fighter',position:{x:hp,y:1},hp,maxHp:10,effects:[]});
 const steps=[[e('a',1),e('b',2),e('c',3)],[e('b',2),e('c',4),e('d',5)],[e('d',5),e('b',2)],[],[e('x',1)]];
 const out=chain(steps.map((enemies,i)=>synthetic(i+1,{enemies,events:enemies.map(x=>({id:'ev-'+x.id,text:x.kind}))})));assert.deepEqual(out.map(o=>o.type),['snapshot','frame','frame','frame','frame']);
 const tricky=[synthetic(1,{stats:{rewards:{a:1}},odd:{$p:1}}),synthetic(2,{stats:{rewards:{$a:2}},odd:{$v:{x:1}}}),synthetic(3,{stats:{rewards:JSON.parse('{"__proto__":3,"b":1,"c":2,"d":4}')},odd:{$p:1},hidden:undefined}),synthetic(4,{stats:{rewards:JSON.parse('{"__proto__":3,"b":5,"c":2,"d":4}')},odd:{$p:1}})];
 chain(tricky);const hidden=chain([synthetic(1,{hp:{a:1,b:undefined,c:3,d:4,e:5}}),synthetic(2,{hp:{a:2,b:7,c:3,d:4,e:5}})]);assert.equal(hidden[1].type,'frame');
});
test('a light frame against another base, epoch or a broken patch is a gap that drops the state until the next key frame',()=>{
 const encoder=new FrameStreamEncoder(5000),decoder=new FrameStreamDecoder();const one=synthetic(1),two=synthetic(2),three=synthetic(3);
 const m1=JSON.parse(encoder.encode(one,()=>JSON.stringify(one)).text),m2=JSON.parse(encoder.encode(two,()=>JSON.stringify(two)).text),m3=JSON.parse(encoder.encode(three,()=>JSON.stringify(three)).text);
 assert.equal(decoder.decode(m2),'gap','no state yet');assert.equal(decoder.decode(m1).snapshot.seq,1);assert.equal(decoder.decode(m3),'gap','skipped seq 2');assert.equal(decoder.decode(m2),'gap','state was dropped');
 assert.equal(decoder.decode(m1).snapshot.seq,1);assert.equal(decoder.decode({...m2,sessionEpoch:'other'}),'gap');
 decoder.decode(m1);assert.equal(decoder.decode({...m2,patch:{unknownField:1}}),'gap');decoder.decode(m1);assert.equal(decoder.decode({...m2,patch:{enemies:{$a:{o:[[0,5]],u:[]}}}}),'gap');
 decoder.decode(m1);assert.equal(decoder.decode({type:'other'}),null);assert.equal(decoder.decode(m2).snapshot.seq,2,'an unknown message leaves the state');
});
test('spectator client asks for the light stream, applies light frames and resynchronizes on a gap',async()=>{
 const {Socket,sockets}=mockSockets(),pending=[];class LightSocket extends Socket{constructor(url,protocol){super();this.url=url;this.protocol=protocol;}}
 const h=webHarness(source,{fetch:url=>url==='/api/snapshot'?new Promise(resolve=>pending.push(resolve)):Promise.resolve({ok:true,json:async()=>manifest}),WebSocket:LightSocket,manifest,html});await h.flush();
 assert.equal(sockets[0].protocol,LIGHT_STREAM_PROTOCOL);assert.match(sockets[0].url,/\/api\/stream$/);
 const encoder=new FrameStreamEncoder(5000),send=(socket,f)=>{const text=encoder.encode(f,()=>JSON.stringify(f)).text;socket.emit('message',{data:text});return JSON.parse(text).type;};
 sockets[0].open();assert.equal(send(sockets[0],frame('epoch',1,'Ира')),'snapshot');assert.match(h.elements.get('roster').textContent,/Ира/);
 assert.equal(send(sockets[0],frame('epoch',2,'Лена')),'frame');assert.match(h.elements.get('roster').textContent,/Лена/);assert.doesNotMatch(h.elements.get('roster').textContent,/Ира/);
 assert.equal(sockets[0].closed,0);const skipped=frame('epoch',3,'Ира');encoder.encode(skipped,()=>JSON.stringify(skipped));
 assert.equal(send(sockets[0],frame('epoch',4,'Вера')),'frame');assert.equal(sockets[0].closed,1,'a gap closes the socket');assert.doesNotMatch(h.elements.get('roster').textContent,/Вера/,'a frame without its base is not shown');
 h.reconnect();assert.equal(sockets.length,2,'a new socket starts with a key frame');sockets[1].open();encoder.reset();assert.equal(send(sockets[1],frame('epoch',5,'Вера')),'snapshot');assert.match(h.elements.get('roster').textContent,/Вера/);
});
