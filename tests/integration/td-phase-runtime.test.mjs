import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {fixture,moduleAt,commitWorld} from '../helpers.mjs';
const {wallNearCore}=await moduleAt('src/domain/home-defense.ts');
const {SQLiteStore}=await moduleAt('src/infrastructure/sqlite-store.ts');
const {createEngine,gameplayDomains}=await moduleAt('tests/foundation-exports.ts');
const {loadGameConfig}=await moduleAt('src/domain/config.ts');
const {parseRussianCommand}=await moduleAt('src/adapters/command-parser.ts');
const {generateTDMap,semanticFingerprint}=await moduleAt('src/domain/map.ts');
const {planMove}=await moduleAt('src/domain/movement.ts');
const {planStationTask}=await moduleAt('src/domain/camp.ts');
const raw=JSON.parse(readFileSync('config/game.json','utf8')),config=loadGameConfig(raw);
function writeWorld(store,w){const loaded=store.load();commitWorld(store,w,{expectedRevision:loaded.checkpoint.revision});store.save('stage');}
async function start(){const file=join(fixture(),'runtime.sqlite');let wall=1000000,mono=0,store=new SQLiteStore(file),clock={wallNow:()=>wall,monotonicNow:()=>mono},engine=await createEngine({store,config,clock,testMode:true,domains:gameplayDomains()});
 const command=async(text,id,actor='a')=>{const c=parseRussianCommand(text,config.maps.width,config.maps.height);assert.ok(c&&'type'in c,text);return engine.dispatch({kind:'simulator',actorId:'sim:'+actor,commandId:'sim:'+id,receivedWallMs:wall},c);};
 const tick=async()=>{wall+=50;mono+=50;await engine.advance(wall,mono);};
 const restart=async()=>{await engine.close();store=new SQLiteStore(file);engine=await createEngine({store,config,clock,testMode:true,domains:gameplayDomains()});};
 return {file,get wall(){return wall},get mono(){return mono},setClock(w,m){wall=w;mono=m;},get store(){return store},get engine(){return engine},command,tick,restart,async close(){await engine.close();store.close();}};}
test('production startup assigns a missing Preparation timer once and preserves timed values across SQLite restart',async()=>{
 const f=await start();try{
  assert.equal(f.engine.publicSnapshot().run.phase,'preparation');assert.equal(f.engine.publicSnapshot().run.phaseRemainingGameMs,config.phases.preparationGameMs);
  let w=f.store.load().checkpoint.world;w.gameMs=50000;w.phaseDueGameMs=null;w.phaseStartedGameMs=0;writeWorld(f.store,w);await f.restart();
  let loaded=f.store.load().checkpoint.world;assert.equal(loaded.phaseStartedGameMs,50000);assert.equal(loaded.phaseDueGameMs,50000+config.phases.preparationGameMs);assert.equal(f.engine.publicSnapshot().run.phaseRemainingGameMs,config.phases.preparationGameMs);
  const due=loaded.phaseDueGameMs;f.setClock(f.wall+3600000,f.mono);await f.restart();loaded=f.store.load().checkpoint.world;assert.equal(loaded.gameMs,50000);assert.equal(loaded.phaseDueGameMs,due);assert.equal(loaded.phaseStartedGameMs,50000);
  w=f.store.load().checkpoint.world;const map=generateTDMap('legacy-build-init',config,undefined,'td_legacy_build');w.gameMs=230000;w.phase='td-build';w.phaseStartedGameMs=200000;w.phaseDueGameMs=null;w.phaseId='phase-legacy-build';w.map=map;delete w.lastTDSemanticFingerprint;writeWorld(f.store,w);await f.restart();
  loaded=f.store.load().checkpoint.world;assert.equal(loaded.phaseDueGameMs,230000+config.phases.tdBuildGameMs);assert.equal(loaded.phaseStartedGameMs,230000);assert.equal(loaded.map.id,map.id);assert.equal(loaded.map.fingerprint,map.fingerprint);assert.equal(loaded.lastTDSemanticFingerprint,semanticFingerprint(map));
  const timed=loaded.phaseDueGameMs;await f.restart();loaded=f.store.load().checkpoint.world;assert.equal(loaded.phaseDueGameMs,timed);assert.equal(loaded.map.id,map.id);
 }finally{await f.close();}
});
test('Preparation deadline is exact at x1, x2 and x5 while residual substeps belong to TD_BUILD',async()=>{
 for(const speed of [1,2,5]){const f=await start();try{
  await f.command('!старт','join-speed-'+speed);const changed=await f.engine.dispatch({kind:'admin',actorId:'admin',commandId:'admin:speed-'+speed,receivedWallMs:f.wall},{type:'admin-time',speed});assert.equal(changed.ok,true,JSON.stringify(changed));
  const w=f.store.load().checkpoint.world;w.gameMs=179950;w.phaseStartedGameMs=0;w.phaseDueGameMs=180000;writeWorld(f.store,w);await f.restart();await f.tick();await f.tick();
  const saved=f.store.load().checkpoint.world;assert.equal(saved.phase,'td-build');assert.equal(saved.phaseStartedGameMs,180000);assert.equal(saved.phaseDueGameMs,180000+config.phases.tdBuildGameMs);assert.equal(saved.phaseDueGameMs-saved.phaseStartedGameMs,config.phases.tdBuildGameMs);assert.equal(saved.gameMs,180000+(speed-1)*50);
 }finally{await f.close();}}
});
test('Preparation deadline transition commits before publication and refunds tied work exactly once',async()=>{
 const f=await start();try{
  assert.equal((await f.command('!старт','join')).ok,true);await f.command('!старт','join-b','b');await f.command('!старт','join-c','c');await f.command('!старт','join-d','d');let w=f.store.load().checkpoint.world,p=w.players[0];
  const hospitalized=w.players[1],excluded=w.players[2],queued=w.players[3];hospitalized.lifeState='hospitalized';hospitalized.hp=0;hospitalized.hospitalAdmissionWallMs=f.wall;hospitalized.hospitalUntilWallMs=f.wall+60000;hospitalized.bleedDueGameMs=null;hospitalized.recoveryReady=false;hospitalized.deployed=false;hospitalized.deployedMapId=null;hospitalized.position=null;hospitalized.anchor=null;hospitalized.task=null;
  excluded.excludedWaveId=w.waveId;excluded.deployed=false;excluded.deployedMapId=null;excluded.position=null;excluded.anchor=null;excluded.task=null;
  queued.joined=false;queued.deployed=false;queued.deployedMapId=null;queued.position=null;queued.anchor=null;queued.task=null;
  w.gameMs=179950;w.phaseStartedGameMs=0;w.phaseDueGameMs=180000;p.resources.coins-=10;p.task={id:'tied-train',kind:'train',targetCell:null,targetId:null,startedGameMs:179950,dueGameMs:180000,mapId:w.map.id,phaseId:w.phaseId,escrow:{coins:10,ore:0,medkits:0},reservations:[],output:{resources:{coins:0,ore:0,medkits:0},xp:50,skillRanks:{shooting:1}}};writeWorld(f.store,w);
  await f.restart();const oldHome=structuredClone(f.store.load().checkpoint.world.homeMap),oldEpoch=f.store.load().checkpoint.world.players[0].motionEpoch;assert.equal(f.store.load().checkpoint.world.tdBaseline,undefined);
  await f.tick();assert.equal(f.engine.publicSnapshot().gameMs,179950);await f.tick();
  const snapshot=f.engine.publicSnapshot(),saved=f.store.load().checkpoint.world,hero=snapshot.players[0];assert.equal(snapshot.gameMs,180000);assert.equal(snapshot.run.phase,'td-build');assert.equal(snapshot.run.phaseElapsedGameMs,0);assert.equal(snapshot.run.phaseRemainingGameMs,config.phases.tdBuildGameMs);
  assert.equal(saved.phaseStartedGameMs,180000);assert.equal(saved.phaseDueGameMs,180000+config.phases.tdBuildGameMs);assert.equal(saved.phaseDueGameMs-saved.phaseStartedGameMs,config.phases.tdBuildGameMs);assert.equal(saved.map.kind,'td');assert.equal(saved.map.generatorVersion,3);assert.ok(saved.map.generation);assert.deepEqual(saved.homeMap,oldHome);assert.deepEqual(saved.players[0].defenseAnchor,oldHome.entryCells[0]);
  assert.equal(hero.task,null);assert.deepEqual(hero.resources,{coins:160,ore:4,medkits:1});assert.equal(saved.players[0].motionEpoch,oldEpoch+1);assert.equal(saved.reservations.length,0);
  for(const index of [1,2,3]){assert.equal(saved.players[index].deployed,false);assert.equal(saved.players[index].position,null);assert.deepEqual(saved.players[index].defenseAnchor,oldHome.entryCells[0]);}assert.deepEqual(snapshot.players.filter(player=>player.deployed).map(player=>player.id),[saved.players[0].id]);assert.equal(saved.players[1].lifeState,'hospitalized');assert.equal(saved.players[2].excludedWaveId,saved.waveId);assert.equal(saved.players[3].joined,false);
  // Schema 5 (8.3a, T1): the TD entry baseline is the world's tdBaseline marker, not a reward row.
  assert.ok(saved.tdBaseline);assert.equal(saved.tdBaseline.waveId,saved.waveId);
 }finally{await f.close();}
});
test('Preparation cancels train, mine, paid move.then and ordinary movement before completion, refunds once and persists once',async()=>{
 const f=await start();try{
  for(const actor of ['a','b','c','d'])assert.equal((await f.command('!старт','join-mixed-'+actor,actor)).ok,true);
  const w=f.store.load().checkpoint.world;w.gameMs=179950;w.phaseStartedGameMs=0;w.phaseDueGameMs=180000;const [train,mine,paid,ordinary]=w.players;
  const station=(kind)=>w.map.stations.find(s=>s.kind===kind).cell;
  for(const [p,kind]of [[train,'range'],[mine,'ore']]){const c=station(kind);p.position={x:c.x+.5,y:c.y+.5};}
  const trainPlan=planStationTask(w,train,{type:'train',skill:'shooting'},'mixed-train',config),minePlan=planStationTask(w,mine,{type:'mine'},'mixed-mine',config);assert.equal(trainPlan.ok,true);assert.equal(minePlan.ok,true);
  train.task=trainPlan.task;mine.task=minePlan.task;train.resources.coins-=train.task.escrow.coins;train.resources.ore-=train.task.escrow.ore;mine.resources.coins-=mine.task.escrow.coins;mine.resources.ore-=mine.task.escrow.ore;
  train.task.startedGameMs=180000-config.tasks.trainingGameMs;train.task.dueGameMs=180000;
  const paidPlan=planStationTask(w,paid,{type:'train',skill:'medicine'},'mixed-paid-move',config);assert.equal(paidPlan.ok,true);assert.equal(paidPlan.travel,true);paid.task=paidPlan.task;paid.resources.coins-=paid.task.then.escrow.coins;paid.resources.ore-=paid.task.then.escrow.ore;
  ordinary.task=planMove(w,ordinary,{x:Math.floor(ordinary.position.x)+1,y:Math.floor(ordinary.position.y)},'mixed-ordinary-move',config);assert.ok(ordinary.task);assert.equal(ordinary.task.then,undefined);
  assert.equal(train.task.dueGameMs,180000);assert.ok(mine.task.dueGameMs>180000);assert.ok(paid.task.dueGameMs>180000);assert.ok(ordinary.task.dueGameMs>180000);const trainEpoch=train.motionEpoch;writeWorld(f.store,w);
  await f.restart();assert.equal(f.store.load().checkpoint.world.tdBaseline,undefined);
  await f.tick();assert.deepEqual(f.store.load().checkpoint.world.players.map(p=>p.task?.id),['mixed-train','mixed-mine','mixed-paid-move','mixed-ordinary-move']);await f.tick();
  const first=f.store.load().checkpoint.world;assert.equal(first.phase,'td-build');assert.equal(first.gameMs,180000);assert.equal(first.phaseStartedGameMs,180000);assert.equal(first.phaseDueGameMs,180000+config.phases.tdBuildGameMs);assert.equal(first.counters.tdMap,1);assert.deepEqual(first.players.map(p=>p.task),[null,null,null,null]);assert.deepEqual(first.players.map(p=>p.resources),Array.from({length:4},()=>({coins:160,ore:4,medkits:1})));assert.equal(first.reservations.length,0);assert.equal(first.players[0].motionEpoch,trainEpoch+1);
  assert.ok(first.tdBaseline);assert.equal(first.tdBaseline.waveId,first.waveId);
  const mapId=first.map.id;await f.restart();await f.tick();const second=f.store.load().checkpoint.world;assert.equal(second.phase,'td-build');assert.equal(second.map.id,mapId);assert.equal(second.counters.tdMap,1);assert.deepEqual(second.players.map(p=>p.resources),first.players.map(p=>p.resources));assert.deepEqual(second.tdBaseline,first.tdBaseline,'restart issues no second baseline');
 }finally{await f.close();}
});
test('Preparation transition derives bounded deterministic map identity from maximum-length run and wave IDs',async()=>{
 const f=await start();try{
  await f.command('!старт','join-long');let w=f.store.load().checkpoint.world;w.runId='r'.repeat(256);w.waveId='w'.repeat(256);w.phaseDueGameMs=50;w.phaseStartedGameMs=0;writeWorld(f.store,w);await f.restart();
  await f.tick();await f.tick();const saved=f.store.load().checkpoint.world;assert.equal(saved.phase,'td-build');assert.ok(saved.map.id.length<=256);assert.match(saved.map.id,/^td_[0-9a-f]{64}$/);assert.doesNotThrow(()=>JSON.stringify(saved));assert.equal(f.engine.adminSnapshot().admin.lastErrorCode,null);
 }finally{await f.close();}
});
test('critical Preparation transition commit failure freezes the prior checkpoint and retry refunds once',async()=>{
 const f=await start();try{
  await f.command('!старт','join-fault');let w=f.store.load().checkpoint.world,p=w.players[0];w.gameMs=179950;w.phaseStartedGameMs=0;w.phaseDueGameMs=180000;p.resources.coins-=10;p.task={id:'fault-train',kind:'train',targetCell:null,targetId:null,startedGameMs:179950,dueGameMs:180000,mapId:w.map.id,phaseId:w.phaseId,escrow:{coins:10,ore:0,medkits:0},reservations:[],output:{resources:{coins:0,ore:0,medkits:0},xp:25,skillRanks:{shooting:1}}};writeWorld(f.store,w);await f.restart();
  const store=f.store,commit=store.commit.bind(store);let fail=true;store.commit=batch=>{if(fail&&batch.checkpoint.world.phase==='td-build'){fail=false;throw new Error('injected critical commit failure');}return commit(batch);};
  await f.tick();await f.tick();assert.equal(f.engine.publicSnapshot().run.phase,'preparation');assert.equal(f.engine.adminSnapshot().admin.lastErrorCode,'STORAGE_UNAVAILABLE');let saved=f.store.load().checkpoint.world;assert.equal(saved.phase,'preparation');assert.equal(saved.counters.tdMap??0,0);assert.equal(saved.players[0].task.kind,'train');
  await f.restart();await f.tick();await f.tick();saved=f.store.load().checkpoint.world;assert.equal(saved.phase,'td-build');assert.equal(saved.counters.tdMap,1);assert.equal(saved.players[0].task,null);assert.equal(saved.players[0].resources.coins,160);
 }finally{await f.close();}
});
test('TD_BUILD expiry keeps the map and lets compatible movement and finite actions continue while paid move.then escrow is refunded',async()=>{
 const f=await start();try{
  await f.command('!старт','join-a','a');await f.command('!старт','join-b','b');await f.command('!старт','join-c','c');let w=f.store.load().checkpoint.world,td=generateTDMap('build-assault',config,undefined,'td_build_assault');
  w.gameMs=59950;w.phase='td-build';w.phaseId='phase-build';w.phaseStartedGameMs=0;w.phaseDueGameMs=60000;w.map=td;w.lastTDSemanticFingerprint=semanticFingerprint(td);
  for(const p of w.players){const c=td.entryCells[0];p.deployed=true;p.deployedMapId=td.id;p.position={x:c.x+.5,y:c.y+.5};p.anchor={...c};}
  const a=w.players[0],b=w.players[1],c=w.players[2],start={...a.position},epoch=a.motionEpoch;a.task=planMove(w,a,{x:td.entryCells[0].x+1,y:td.entryCells[0].y},'ordinary-move',config);
  const then=planMove(w,b,{x:td.entryCells[0].x+1,y:td.entryCells[0].y},'paid-move',config);assert.ok(then);const train=config.catalogs.actions.find(x=>x.commandType==='train');b.resources.coins-=7;then.then={kind:'train',actionId:train.id,stationCell:{...td.entryCells[0]},durationGameMs:config.tasks.trainingGameMs,mapId:td.id,phaseId:w.phaseId,escrow:{coins:7,ore:0,medkits:0},output:{resources:{coins:0,ore:0,medkits:0},xp:1,skillRanks:{shooting:1}}};b.task=then;
  c.task={id:'future-build',kind:'build',targetCell:{...td.entryCells[0]},targetId:null,startedGameMs:59950,dueGameMs:120000,mapId:td.id,phaseId:w.phaseId,escrow:{coins:0,ore:0,medkits:0},reservations:[],output:{resources:{coins:0,ore:0,medkits:0},xp:0,skillRanks:{}}};
  writeWorld(f.store,w);
  await f.restart();await f.tick();assert.equal(f.engine.publicSnapshot().gameMs,59950);await f.tick();
  const after=f.store.load().checkpoint.world,hero=after.players[0],paid=after.players[1],builder=after.players[2];assert.equal(after.gameMs,60000);assert.equal(after.phase,'td-assault');assert.equal(after.phaseStartedGameMs,60000);assert.equal(after.phaseDueGameMs,null);assert.equal(after.map.id,td.id);assert.equal(after.map.fingerprint,td.fingerprint);assert.equal(hero.motionEpoch,epoch);assert.equal(hero.task.kind,'move');assert.equal(hero.position.x,start.x+.05);assert.equal(paid.task,null);assert.equal(paid.resources.coins,160);assert.equal(builder.task.kind,'build');assert.equal(builder.task.phaseId,after.phaseId);
 }finally{await f.close();}
});
