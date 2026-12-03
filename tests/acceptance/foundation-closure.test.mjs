import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync,writeFileSync,existsSync} from 'node:fs';import {join} from 'node:path';import {DatabaseSync} from 'node:sqlite';import {once,EventEmitter} from 'node:events';import {WebSocket} from 'ws';import {ChannelType,ApplicationCommandOptionType} from 'discord.js';import {moduleAt,fixture,environment,waitFor,secret,root,commitWorld} from '../helpers.mjs';import {port,launch,halt,send,ready,crash,adminActivity} from './production-harness.mjs';
class FakeClient extends EventEmitter {application={commands:{create:async()=>{},fetch:async()=>new Map()}};async login(){}destroy(){this.destroyed=true;}}
const config=(await moduleAt('src/domain/config.ts')).loadGameConfig(JSON.parse(readFileSync('config/game.json','utf8')));
const {createEngine,gameplayDomains}=await moduleAt('tests/foundation-exports.ts'),{SQLiteStore}=await moduleAt('src/infrastructure/sqlite-store.ts');
const {startDiscord,loadDiscordAccess,createEngine:createDiscordEngine}=await moduleAt('tests/discord-exports.ts');
const {startHttp}=await moduleAt('src/adapters/http.ts'),{parseRuntimeConfig}=await moduleAt('src/infrastructure/runtime-config.ts');
// !актив/!пассив are gone: the in-process tests use the admin domain, the production tests the admin HTTP operation.
const ADMIN_DOMAIN={admin:gameplayDomains().admin};
const snap=async url=>(await fetch(url+'/api/snapshot',{signal:AbortSignal.timeout(5000)})).json();const sleep=ms=>new Promise(r=>setTimeout(r,ms));const differs=(a,b)=>JSON.stringify(a)!==JSON.stringify(b);const leaks=dir=>[dir,JSON.stringify(dir).slice(1,-1),dir.replaceAll('\\','/')];
function saved(dir){const db=new DatabaseSync(join(dir,'world.sqlite'),{readOnly:true});try{return {gameMs:db.prepare('SELECT gameMs FROM world WHERE id=1').get().gameMs,identities:db.prepare('SELECT count(*) n FROM identities').get().n,starters:JSON.parse(db.prepare('SELECT json FROM world WHERE id=1').get().json).starterGrants.length};}finally{db.close();}}
async function game(){const file=join(fixture(),'world.sqlite'),store=new SQLiteStore(file);let wall=1000000,mono=0,n=0;const clock={wallNow:()=>wall,monotonicNow:()=>mono},engine=await createEngine({store,config,clock,testMode:true,domains:ADMIN_DOMAIN});const ctx=(id=''+(++n),actor='a')=>({kind:'simulator',actorId:'sim:'+actor,commandId:'sim:'+id,receivedWallMs:wall});const admin=id=>({kind:'admin',actorId:'admin',commandId:'admin:'+id,receivedWallMs:wall});const dispatch=async(c,id,actor)=>{wall+=300;return engine.dispatch(ctx(id,actor),c);};const tick=async(delta=50,wallDelta=delta)=>{mono+=delta;wall+=wallDelta;await engine.advance(wall,mono);};return {file,store,engine,clock,ctx,admin,dispatch,tick};}

// An admin save point over HTTP (8.3a: the world is saved on entry to every stage): finish the current stage, then the new stage.
async function finishStage(url){const login=await fetch(url+'/api/admin/login',{method:'POST',headers:{Origin:url,'Content-Type':'application/json'},body:JSON.stringify({token:secret}),signal:AbortSignal.timeout(5000)});assert.equal(login.status,200);const {csrfToken}=await login.json(),cookie=login.headers.get('set-cookie').split(';')[0],view=await snap(url);const response=await fetch(url+'/api/admin/command',{method:'POST',headers:{Origin:url,Cookie:cookie,'X-CSRF-Token':csrfToken,'Content-Type':'application/json'},body:JSON.stringify({requestId:'closure-stage-save',operation:{type:'admin-phase',action:'finish'},expected:{mapId:view.map.id,phaseId:view.run.phaseId}}),signal:AbortSignal.timeout(5000)});const body=await response.json();assert.equal(body.ok,true,JSON.stringify(body));const after=await snap(url);assert.notEqual(after.run.phaseId,view.run.phaseId);return after;}

// 8.3a (user decision 2026-11-07, T3/T4): replies go out before the save. A SIGKILL after replies and before any save restores the
// latest save (the start) and every replay runs once; after a stage save the receipts, identity and starter grant survive exactly.
test('closure: abnormal SIGKILL restart of the production entry restores the latest save, reclaims the lock and replays receipts once or exactly',{timeout:120000},async()=>{
 const dir=fixture(),p=await port(),file=environment(dir,p),url='http://127.0.0.1:'+p;let instance=launch(file);
 try{
  await ready(instance,url);
  const lost=await send(dir,{receipt:'crash_join',displayName:'Ира'});assert.equal(lost.ok,true);
  assert.equal((await send(dir,{receipt:'crash_move',command:'!АБ23'})).ok,true);
  const before=await snap(url);
  await waitFor(async()=>differs((await snap(url)).players[0].position,before.players[0].position),45000);
  const K0=await snap(url),firstLog=instance.log();await crash(instance);
  assert.equal(instance.child.signalCode,'SIGKILL');assert.equal(existsSync(join(dir,'owner.lock')),true);
  const s0=saved(dir);assert.equal(s0.gameMs,0,'nothing was saved after the start');assert.equal(s0.identities,0);assert.equal(s0.starters,0);
  instance=launch(file);await ready(instance,url);const R0=await snap(url);
  assert.equal(R0.players.length,0,'the answered join was lost with the crash');assert.notEqual(R0.sessionEpoch,K0.sessionEpoch);
  const joined=await send(dir,{receipt:'crash_join',displayName:'Ира'});assert.equal(joined.ok,true);assert.deepEqual(await send(dir,{receipt:'crash_join',displayName:'Ира'}),joined,'the replay runs once');assert.equal((await snap(url)).players.length,1);
  const moved=await send(dir,{receipt:'crash_move',command:'!АБ23'});assert.equal(moved.ok,true);
  await waitFor(async()=>(await snap(url)).gameMs>0,45000);const K=await finishStage(url);const s=saved(dir);assert.equal(s.identities,1);assert.equal(s.starters,2);assert.ok(s.gameMs>0);assert.ok(s.gameMs<=K.gameMs);
  await crash(instance);assert.equal(instance.child.signalCode,'SIGKILL');assert.equal(instance.child.exitCode,null);assert.equal(existsSync(join(dir,'owner.lock')),true);
  await sleep(2000);
  const relaunched=Date.now();instance=launch(file);await ready(instance,url);const R=await snap(url);const elapsed=Date.now()-relaunched;
  assert.equal(R.players.length,1);assert.equal(R.players[0].id,joined.data.playerId);assert.notEqual(R.sessionEpoch,K.sessionEpoch);assert.equal(R.run.phaseId,K.run.phaseId,'the restarted world is the stage save');
  assert.ok(R.gameMs>=s.gameMs);assert.ok(R.gameMs-s.gameMs<=elapsed);
  assert.deepEqual(await send(dir,{receipt:'crash_join',displayName:'Ира'}),joined);
  assert.deepEqual(await send(dir,{receipt:'crash_move',command:'!АБ23'}),moved);
  assert.equal((await send(dir,{receipt:'crash_move',command:'!отмена'})).code,'IDEMPOTENCY_CONFLICT');
  assert.equal((await send(dir,{actor:'different_actor',receipt:'crash_move',command:'!АБ23'})).code,'IDEMPOTENCY_CONFLICT');
  assert.equal((await send(dir,{receipt:'crash_status',command:'!статус'})).code,'STATUS');
  await halt(instance);const s2=saved(dir);assert.equal(s2.identities,1);assert.equal(s2.starters,2);
  const scan=JSON.stringify(R)+firstLog+instance.log();for(const text of [secret,'inherited-private','private_actor',...leaks(dir),'crash_join','crash_move'])assert.equal(scan.includes(text),false);
 }finally{await halt(instance);}
});

test('closure: zero-active production world stays frozen across SIGKILL restarts until an explicit active command',{timeout:90000},async()=>{
 const dir=fixture(),p=await port(),file=environment(dir,p),url='http://127.0.0.1:'+p;let instance=launch(file);
 try{
  await ready(instance,url);
  const s0=await snap(url);assert.equal(s0.players.length,0);assert.equal(s0.paused,true);assert.deepEqual(s0.pauseReasons,['no-active-players']);
  await sleep(1200);assert.equal((await snap(url)).gameMs,s0.gameMs);
  await crash(instance);await sleep(1000);instance=launch(file);await ready(instance,url);
  const z=await snap(url);assert.equal(z.players.length,0);assert.deepEqual(z.pauseReasons,['no-active-players']);assert.equal(z.gameMs,s0.gameMs);assert.notEqual(z.sessionEpoch,s0.sessionEpoch);
  const joined=await send(dir,{receipt:'zero_join',displayName:'Ира'});assert.equal(joined.ok,true);
  assert.equal((await send(dir,{receipt:'zero_move',command:'!АБ23'})).ok,true);
  const start=await snap(url);assert.deepEqual(start.pauseReasons,[]);
  await waitFor(async()=>differs((await snap(url)).players[0].position,start.players[0].position),45000);
  const passive=await adminActivity(url,'manual-passive',{requestId:'zero_passive'});assert.equal(passive.ok,true);
  const P=await snap(url);assert.equal(P.paused,true);assert.deepEqual(P.pauseReasons,['no-active-players']);assert.equal(P.players[0].activity,'manual-passive');
  await sleep(1200);const P2=await snap(url);assert.equal(P2.gameMs,P.gameMs);assert.deepEqual(P2.players[0].position,P.players[0].position);
  await crash(instance);assert.equal(saved(dir).gameMs,P.gameMs);await sleep(1500);
  instance=launch(file);await ready(instance,url);
  const Rz=await snap(url);assert.equal(Rz.paused,true);assert.deepEqual(Rz.pauseReasons,['no-active-players']);assert.equal(Rz.gameMs,P.gameMs);assert.deepEqual(Rz.players[0].position,P.players[0].position);assert.deepEqual(Rz.players[0].task,P.players[0].task);assert.equal(Rz.players[0].activity,'manual-passive');assert.equal(Rz.players[0].id,joined.data.playerId);assert.notEqual(Rz.sessionEpoch,P.sessionEpoch);
  await sleep(1200);assert.equal((await snap(url)).gameMs,P.gameMs);
  assert.equal((await send(dir,{receipt:'zero_info',command:'!статус'})).code,'STATUS');
  const info=await snap(url);assert.equal(info.players[0].activity,'manual-passive');assert.deepEqual(info.pauseReasons,['no-active-players']);
  assert.equal((await adminActivity(url,'active',{requestId:'zero_active'})).ok,true);
  const A=await snap(url);assert.deepEqual(A.pauseReasons,[]);
  await waitFor(async()=>{const s=await snap(url);return s.gameMs>P.gameMs&&differs(s.players[0].position,P.players[0].position);},45000);
  assert.deepEqual(await adminActivity(url,'manual-passive',{requestId:'zero_passive'}),passive);
  const after=await snap(url);assert.equal(after.players[0].activity,'active');assert.deepEqual(after.pauseReasons,[]);
 }finally{await halt(instance);}
});

test('closure: zero-active restore recomputes no-active, keeps admin pause and settles a hospital wall deadline with zero game progress',{timeout:90000},async()=>{
 const f=await game();let engine,store;
 try{
  await f.dispatch({type:'join'},'join');await f.dispatch({type:'status'},'status');await f.tick(0);await f.engine.dispatch(f.admin('pause'),{type:'admin-time',paused:true});await f.engine.dispatch(f.admin('passive'),{type:'admin-player-activity',playerId:f.engine.publicSnapshot().players[0].id,mode:'manual-passive'});assert.deepEqual(f.engine.publicSnapshot().pauseReasons,['no-active-players','admin']);await f.engine.close();
  const direct=new SQLiteStore(f.file);let w,p;
  try{const base=direct.load().checkpoint;w=base.world;p=w.players[0];
   p.lifeState='hospitalized';p.hp=0;p.deployed=false;p.deployedMapId=null;p.position=null;p.task=null;p.hospitalAdmissionWallMs=w.lastObservedWallMs;p.hospitalUntilWallMs=w.lastObservedWallMs+600000;p.recoveryReady=false;p.excludedWaveId=w.waveId;
   commitWorld(direct,w,{expectedRevision:base.revision});direct.save('stage');
  }finally{direct.close();}
  const savedGameMs=w.gameMs,until=p.hospitalUntilWallMs;
  let wall=until+3600000,mono=0;const clock={wallNow:()=>wall,monotonicNow:()=>mono};
  store=new SQLiteStore(f.file);engine=await createEngine({store,config,clock,testMode:true,domains:ADMIN_DOMAIN});
  const s=engine.publicSnapshot();assert.deepEqual(s.pauseReasons,['no-active-players','admin']);assert.equal(s.paused,true);assert.equal(s.gameMs,savedGameMs);assert.equal(s.players[0].recoveryReady,true);assert.equal(s.players[0].lifeState,'hospitalized');assert.equal(s.players[0].deployed,false);assert.equal(s.players[0].activity,'manual-passive');
  const tickOnce=async()=>{mono+=50;wall+=50;await engine.advance(wall,mono);};
  let n=0;const status=async()=>{const r=await engine.dispatch({kind:'simulator',actorId:'sim:a',commandId:'sim:closure-status-'+(++n),receivedWallMs:wall},{type:'status'});assert.equal(r.ok,true);return engine.publicSnapshot();};
  for(let i=0;i<5;i++)await tickOnce();const rev=store.load().checkpoint.revision;for(let i=0;i<5;i++)await tickOnce();assert.equal(store.load().checkpoint.revision,rev);
  let v=await status();assert.equal(v.gameMs,savedGameMs);assert.equal(store.load().checkpoint.gameMs,savedGameMs);assert.equal(v.players[0].activity,'manual-passive');assert.deepEqual(v.pauseReasons,['no-active-players','admin']);
  assert.equal((await engine.dispatch({kind:'admin',actorId:'admin',commandId:'admin:closure-active',receivedWallMs:wall},{type:'admin-player-activity',playerId:engine.publicSnapshot().players[0].id,mode:'active'})).ok,true);
  assert.deepEqual(engine.publicSnapshot().pauseReasons,['admin']);for(let i=0;i<5;i++)await tickOnce();v=await status();assert.equal(v.gameMs,savedGameMs);assert.equal(store.load().checkpoint.gameMs,savedGameMs);
  await engine.dispatch({kind:'admin',actorId:'admin',commandId:'admin:closure-unpause',receivedWallMs:wall},{type:'admin-time',paused:false});
  assert.deepEqual(engine.publicSnapshot().pauseReasons,[]);await engine.advance(wall,mono);v=await status();assert.equal(v.gameMs,savedGameMs);mono+=50;wall+=50;await engine.advance(wall,mono);v=await status();assert.equal(v.gameMs,savedGameMs+50);
 }finally{if(!engine)store?.close();await engine?.close();await f.engine.close();}
});

test('closure: guild and group Discord input and every public HTTP/WS mutation are denied; public frames carry no Discord identity or secrets',{timeout:90000},async()=>{
 const USER='100000000000000777',TOKEN='synthetic.closure.token';
 const dir=fixture(),p=await port(),envFile=environment(dir,p),runtime=parseRuntimeConfig(['--config-env='+envFile]),url='http://127.0.0.1:'+p;
 const accessFile=join(fixture(),'synthetic-list.json');writeFileSync(accessFile,JSON.stringify({allowedUserIds:[USER]}));const access=loadDiscordAccess(accessFile);
 const store=new SQLiteStore(join(dir,'world.sqlite'));let wall=1000000;const clock={wallNow:()=>wall,monotonicNow:()=>0};
 let engine,adapter,http,ws,rejected;const bodies=[];let frameText='';
 const message=(id,content='!старт',extra={})=>{const replies=[];const m={guildId:null,channel:{type:ChannelType.DM},author:{id:USER,bot:false,username:'nickname',globalName:'Ира'},id,system:false,webhookId:null,content,...extra,reply:async options=>{replies.push(options);return {};}};return {m,replies};};
 const interaction=(commandName='start',values={},extra={})=>{const replies=[],calls=[];const i={guildId:null,channel:{type:ChannelType.DM},user:{id:USER,bot:false,globalName:'Ира'},id:'300',commandName,options:{data:Object.entries(values).map(([name,value])=>({name,type:ApplicationCommandOptionType.String,value}))},isChatInputCommand:()=>true,deferred:false,replied:false,...extra,
  deferReply:async()=>{calls.push('defer');i.deferred=true;return {};},reply:async options=>{calls.push('reply');i.replied=true;replies.push(options);return {};},editReply:async options=>{calls.push('edit');replies.push(options);return {};},followUp:async options=>{calls.push('follow');replies.push(options);return {};}};return {i,replies,calls};};
 try{
  engine=await createDiscordEngine({store,config,clock});
  adapter=startDiscord(engine,{token:TOKEN,access,clock:()=>wall,clientFactory:()=>new FakeClient()});
  http=await startHttp(engine,runtime,join(root,'dist','public'),config.limits);
  const rev0=store.load().checkpoint.revision;
  for(const extra of [{guildId:'100000000000000900'},{channel:{type:ChannelType.GroupDM}}])for(const id of ['100000000000000801','100000000000000802']){const {m,replies}=message(id,'!старт',extra);await adapter.handleMessage(m);assert.deepEqual(replies,[]);assert.equal(store.findReceipt('discord:'+id),null);}
  {const {i,replies,calls}=interaction('start',{},{guildId:'100000000000000900',id:'100000000000000803'});await adapter.handleInteraction(i);assert.deepEqual(replies,[]);assert.deepEqual(calls,[]);assert.equal(store.findReceipt('discord:100000000000000803'),null);}
  assert.equal(engine.publicSnapshot().players.length,0);assert.equal(store.load().checkpoint.revision,rev0);
  {const {m,replies}=message('100000000000000810');await adapter.handleMessage(m);await waitFor(()=>replies.length>0,5000);assert.equal(store.findReceipt('discord:100000000000000810').result.code,'JOINED');assert.equal(engine.publicSnapshot().players[0].name,'Ира');}
  {const {m,replies}=message('100000000000000811','!оборона',{guildId:'100000000000000900'});await adapter.handleMessage(m);assert.deepEqual(replies,[]);assert.equal(store.findReceipt('discord:100000000000000811'),null);assert.equal(engine.publicSnapshot().players[0].activity,'active');}
  const rev=store.load().checkpoint.revision;
  for(const route of ['/','/api/snapshot','/api/health','/api/stream','/api/player/command','/api/admin/command','/api/test/command','/api/discord'])for(const method of ['POST','PUT','PATCH','DELETE']){const response=await fetch(url+route,{method,headers:{'content-type':'application/json'},body:JSON.stringify({type:'move',cell:{x:1,y:1},actorId:USER}),signal:AbortSignal.timeout(5000)});assert.equal(route==='/api/admin/command'&&method==='POST'?response.status===403:[404,405].includes(response.status),true);bodies.push(await response.text());}
  ws=new WebSocket(url.replace('http:','ws:')+'/api/stream',{origin:runtime.publicOrigin});const [frame]=await once(ws,'message');frameText=frame.toString();
  const closed=once(ws,'close');ws.send(JSON.stringify({type:'join',actorId:USER}));const [code]=await closed;assert.equal(code,1008);ws=null;
  rejected=new WebSocket(url.replace('http:','ws:')+'/api/stream',{origin:'http://evil.example'});const [error]=await once(rejected,'error');assert.match(error.message,/403/);
  assert.equal(store.load().checkpoint.revision,rev);assert.equal(engine.publicSnapshot().players.length,1);
  const text=JSON.stringify(engine.publicSnapshot())+frameText+bodies.join('')+(await (await fetch(url+'/api/health',{signal:AbortSignal.timeout(5000)})).text())+(await (await fetch(url+'/api/snapshot',{signal:AbortSignal.timeout(5000)})).text());
  for(const x of [USER,'100000000000000810','discord:',TOKEN,secret,...leaks(dir),'nickname'])assert.equal(text.includes(x),false,'public surface contains '+x);
 }finally{ws?.terminate();rejected?.terminate();await adapter?.close();await http?.close();if(!engine)store.close();await engine?.close();}
});

// 8.3a (T3): no forced checkpoint per game second; the checkpoint figure of the admin snapshot is the latest save.
test('closure: running ticks commit nothing before a save point and a paused world adds nothing after progress',{timeout:90000},async()=>{
 const f=await game();
 try{
  await f.dispatch({type:'join'},'join');await f.tick(0);const rev0=f.store.load().checkpoint.revision,g0=f.store.load().checkpoint.gameMs;for(let i=0;i<40;i++)await f.tick(50);
  assert.equal(f.store.load().checkpoint.revision,rev0);assert.equal(f.store.load().checkpoint.gameMs,g0);assert.equal(f.engine.publicSnapshot().gameMs,g0+2000);assert.equal(f.engine.adminSnapshot().admin.lastCheckpointGameMs,f.store.saved().gameMs);
  for(let i=0;i<19;i++)await f.tick(50);assert.equal(f.store.load().checkpoint.revision,rev0);
  await f.engine.dispatch(f.admin('pause-after-progress'),{type:'admin-time',paused:true});const pausedRev=f.store.load().checkpoint.revision,pausedGame=f.store.load().checkpoint.gameMs;assert.equal(pausedGame,g0+2950);assert.deepEqual(f.engine.publicSnapshot().pauseReasons,['admin']);
  for(let i=0;i<40;i++)await f.tick(50);assert.equal(f.store.load().checkpoint.revision,pausedRev);assert.equal(f.store.load().checkpoint.gameMs,pausedGame);assert.equal(f.engine.adminSnapshot().admin.lastCheckpointGameMs,f.store.saved().gameMs);
 }finally{await f.engine.close();}
});

test('closure: a hospital wall deadline crossed live through advance while paused flips recovery without game progress',{timeout:90000},async()=>{
 const f=await game();let engine,store;
 try{
  await f.dispatch({type:'join'},'join');await f.dispatch({type:'status'},'status');await f.tick(0);await f.engine.dispatch(f.admin('pause'),{type:'admin-time',paused:true});await f.engine.dispatch(f.admin('passive'),{type:'admin-player-activity',playerId:f.engine.publicSnapshot().players[0].id,mode:'manual-passive'});assert.deepEqual(f.engine.publicSnapshot().pauseReasons,['no-active-players','admin']);await f.engine.close();
  const direct=new SQLiteStore(f.file);let w,p;
  try{const base=direct.load().checkpoint;w=base.world;p=w.players[0];
   p.lifeState='hospitalized';p.hp=0;p.deployed=false;p.deployedMapId=null;p.position=null;p.task=null;p.hospitalAdmissionWallMs=w.lastObservedWallMs;p.hospitalUntilWallMs=w.lastObservedWallMs+600000;p.recoveryReady=false;p.excludedWaveId=w.waveId;
   commitWorld(direct,w,{expectedRevision:base.revision});direct.save('stage');
  }finally{direct.close();}
  const savedGameMs=w.gameMs,until=p.hospitalUntilWallMs;
  let wall=until-100,mono=0;const clock={wallNow:()=>wall,monotonicNow:()=>mono};
  store=new SQLiteStore(f.file);engine=await createEngine({store,config,clock,testMode:true,domains:ADMIN_DOMAIN});
  const s=engine.publicSnapshot();assert.deepEqual(s.pauseReasons,['no-active-players','admin']);assert.equal(s.players[0].recoveryReady,false);assert.equal(s.players[0].hospitalRemainingWallMs,100);assert.equal(s.gameMs,savedGameMs);
  mono+=50;wall+=50;await engine.advance(wall,mono);assert.equal(engine.publicSnapshot().players[0].recoveryReady,false);const rev=store.load().checkpoint.revision;
  mono+=50;wall+=50;await engine.advance(wall,mono);
  const v=engine.publicSnapshot();assert.equal(v.players[0].recoveryReady,true);assert.equal(v.players[0].hospitalRemainingWallMs,0);assert.equal(v.players[0].lifeState,'hospitalized');assert.equal(v.gameMs,savedGameMs);assert.deepEqual(v.pauseReasons,['no-active-players','admin']);
  assert.equal(store.load().checkpoint.revision,rev+1);assert.equal(store.load().checkpoint.world.players[0].recoveryReady,true);assert.equal(store.load().checkpoint.gameMs,savedGameMs);
  for(let i=0;i<10;i++){mono+=50;wall+=50;await engine.advance(wall,mono);}assert.equal(store.load().checkpoint.revision,rev+1);
 }finally{if(!engine)store?.close();await engine?.close();await f.engine.close();}
});
