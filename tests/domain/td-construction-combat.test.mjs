import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {moduleAt,fixture,sqliteTriggerFault,commitWorld} from '../helpers.mjs';

const {loadGameConfig}=await moduleAt('src/domain/config.ts');
const {generateTDMap}=await moduleAt('src/domain/map.ts');
const {restoreWorldInfo,validateWorld}=await moduleAt('src/domain/state.ts');
const {createTDRuntime,beginTDAssault,stepTDCombat,tdPlayerCommand:walkingTdPlayerCommand,completeTDTowerTask}=await moduleAt('src/domain/td.ts');
import {arriving} from '../structure-work-helpers.mjs';
// cf7ba15: builds and upgrades start after the hero walks to the tower cell; these tests are about the work, so the hero arrives first.
const tdPlayerCommand=arriving(walkingTdPlayerCommand);
function landTowerShot(w,c){
 const shot=w.events.findLast(event=>event.kind==='shot');
 assert.ok(shot?.shot);
 w.gameMs=shot.shot.impactGameMs;
 stepTDCombat(w,{},c);
}
const {stepFiniteTasks,cancelExclusiveTask,taskEscrow}=await moduleAt('src/domain/tasks.ts');
const {planMove,stepMovement}=await moduleAt('src/domain/movement.ts');
const {SQLiteStore}=await moduleAt('src/infrastructure/sqlite-store.ts');
const {createEngine}=await moduleAt('src/application/engine.ts');
const {gameplayDomains}=await moduleAt('src/application/gameplay.ts');
const {project}=await moduleAt('src/application/projection.ts');
const {tdScheduleIdentity}=await moduleAt('src/domain/td-schedule.ts');
const {summarizeTDEffects}=await moduleAt('src/domain/td-effects.ts');
const config=loadGameConfig(JSON.parse(readFileSync('config/game.json','utf8')));
const tdFiles=new WeakMap();

function fixtureBaseline(w){const r=w.tdRuntime,eventId='tdbase_'+createHash('sha256').update(JSON.stringify([w.runId,w.waveId,w.map.id,r.scheduleIdentity])).digest('hex').slice(0,32),terminalOutcomes=w.enemySchedule.filter(e=>['killed','leaked','admin-resolved'].includes(e.outcome)).map(e=>({id:e.id,status:e.outcome})),sourceReserve=w.teamReserve;w.remainderCursor%=2520;const sourceStats=structuredClone(w.stats);w.stats.teamReserve=sourceReserve;w.tdBaseline={eventId,runId:w.runId,waveId:w.waveId,mapId:w.map.id,scheduleIdentity:r.scheduleIdentity,terminalOutcomes,sourceStats,sourceReserve,remainderCursor:w.remainderCursor};return {eventId,terminalOutcomes,sourceStats,scheduleIdentity:r.scheduleIdentity};}
async function tdWorld(actorCount=1,wave=1){
 const file=join(fixture(),'world.sqlite'),store=new SQLiteStore(file),engine=await createEngine({store,config,clock:{wallNow:()=>1000000,monotonicNow:()=>0},testMode:true});
 let w;try{for(let i=0;i<actorCount;i++)await engine.dispatch({kind:'simulator',actorId:'sim:td-'+i,commandId:'sim:td-join-'+i,receivedWallMs:1000000},{type:'join',displayName:'TD '+i});w=structuredClone(store.load().checkpoint.world);}
 finally{await engine.close();}
 store.close();w.wave=wave;w.map=generateTDMap('ticket-3-2-test-'+wave,config);w.phase='td-build';w.phaseId='phase_td_build_'+wave;w.phaseStartedGameMs=w.gameMs;w.phaseDueGameMs=w.gameMs+config.phases.tdBuildGameMs;
 for(const p of w.players){p.deployed=true;p.deployedMapId=w.map.id;p.position={x:w.map.entryCells[0].x+.5,y:w.map.entryCells[0].y+.5};p.anchor={...w.map.entryCells[0]};}
 for(const p of w.players){p.resources.coins=500;p.resources.ore=20;}
 w.tdRuntime=createTDRuntime(w,config);fixtureBaseline(w);validateWorld(w,config);tdFiles.set(w,file);return w;
}
function persistTDWorld(w){const file=tdFiles.get(w);assert.ok(file,'TD fixture database path');const store=new SQLiteStore(file),loaded=store.load();try{commitWorld(store,w,{expectedRevision:loaded.checkpoint.revision});store.save('stage');}finally{store.close();}return file;}
function shiftAssaultTime(w,target){const delta=target-w.gameMs;if(delta===0)return;w.gameMs+=delta;w.phaseStartedGameMs+=delta;if(w.tdRuntime?.stage==='assault'){w.tdRuntime.assaultStartedGameMs+=delta;w.tdRuntime.lastCombatGameMs+=delta;}for(const scheduled of w.enemySchedule)scheduled.dueGameMs+=delta;}

test('construction speeds up TD builds and upgrades at full catalog prices and awards work for both',async()=>{
 const w=await tdWorld(),p=w.players[0],cell=w.map.buildable[0];
 const def=config.catalogs.towers.find(t=>t.kind==='machinegun'),level=def.levels[0];
 const domains=gameplayDomains();
 p.skills.construction=10;
 p.position={x:cell.x+.5,y:cell.y+.5};p.anchor={...cell};
 const step=()=>{w.gameMs+=50;domains.campWork(w,config);};
 assert.equal(tdPlayerCommand(w,p,{type:'build-tower',kind:def.kind,cell},'task_build',config).ok,true);
 assert.deepEqual(p.task.escrow,def.cost);
 assert.equal(p.task.dueGameMs-w.gameMs,4800);
 step();
 assert.equal(p.skillWork.construction,400);
 w.gameMs=p.task.dueGameMs;
 stepFiniteTasks(w,{build:(world,player,task)=>completeTDTowerTask(world,player,task,config)});
 assert.equal(tdPlayerCommand(w,p,{type:'upgrade-tower',cell},'task_upgrade',config).ok,true);
 assert.deepEqual(p.task.escrow,level.upgradeCost);
 assert.equal(p.task.dueGameMs-w.gameMs,1200);
 step();
 assert.equal(p.skillWork.construction,800);
 validateWorld(w,config);
});

test('TD construction and upgrades count toward the wave at the construction rank cap',async()=>{
 const w=await tdWorld(),p=w.players[0],cell=w.map.buildable[0];
 const domains=gameplayDomains(),xp=p.xp;
 p.skills.construction=config.progression.rankCap;
 p.position={x:cell.x+.5,y:cell.y+.5};
 p.anchor={...cell};
 p.speedup={eligible:true,contributed:false,day:0,usedMs:1000};
 const step=()=>{w.gameMs+=config.clock.fixedStepMs;domains.campWork(w,config);};

 assert.equal(tdPlayerCommand(w,p,{type:'build-tower',kind:'machinegun',cell},'task_capped_build',config).ok,true);
 domains.campWork(w,config);
 assert.equal(p.speedup.contributed,false,'credit requires time spent working');
 step();
 assert.equal(p.speedup.contributed,true,'capped construction contributes');
 w.gameMs=p.task.dueGameMs;
 stepFiniteTasks(w,{build:(world,player,task)=>completeTDTowerTask(world,player,task,config)});

 p.speedup.contributed=false;
 assert.equal(tdPlayerCommand(w,p,{type:'upgrade-tower',cell},'task_capped_upgrade',config).ok,true);
 step();
 assert.equal(p.speedup.contributed,true,'capped upgrade contributes independently');
 assert.equal(p.skills.construction,config.progression.rankCap);
 assert.equal(p.skillWork?.construction??0,0);
 assert.equal(p.xp,xp);
 assert.equal(p.speedup.usedMs,1000);
 validateWorld(w,config);
});

test('TD schedule is stable, exact-budget, wave-bounded, and rejects impossible construction before publish',async()=>{
 const w=await tdWorld(),first=structuredClone(w.tdRuntime.schedule),identity=w.tdRuntime.scheduleIdentity;assert.equal(w.tdRuntime.schedule.reduce((n,e)=>n+config.combat.enemies.find(x=>x.kind===e.kind).threatCost,0),config.difficulty.baseBudget);assert.ok(w.tdRuntime.schedule.every(e=>['runner','fighter'].includes(e.kind)));
 w.tdRuntime=undefined;assert.equal(createTDRuntime(w,config).scheduleIdentity,identity);assert.deepEqual(createTDRuntime(w,config).schedule,first);
 const second=await tdWorld(1,2),third=await tdWorld(1,3);const allowedAt=wave=>config.combat.enemies.filter(e=>e.unlockWave<=wave&&!e.summonOnly&&!e.bossOnly).map(e=>e.kind);assert.ok(second.tdRuntime.schedule.every(e=>allowedAt(2).includes(e.kind)));assert.ok(third.tdRuntime.schedule.every(e=>allowedAt(3).includes(e.kind)));assert.ok(!second.tdRuntime.schedule.some(e=>e.kind==='brute'));
 const minimum=structuredClone(config);minimum.difficulty.baseBudget=2;const one=createTDRuntime(w,minimum);assert.equal(one.schedule.length,1);assert.equal(one.schedule[0].kind,'runner');
 const awkward=structuredClone(config);awkward.difficulty.baseBudget=3;awkward.combat.enemies.find(e=>e.kind==='runner').threatCost=2;awkward.combat.enemies.find(e=>e.kind==='fighter').threatCost=3;const exact=createTDRuntime(w,awkward);assert.equal(exact.schedule.length,1);assert.equal(exact.schedule[0].kind,'fighter');
 const capped=structuredClone(config);capped.difficulty.baseBudget=4;capped.limits.maxEnemies=1;capped.combat.enemies.find(e=>e.kind==='runner').threatCost=1;capped.combat.enemies.find(e=>e.kind==='fighter').threatCost=4;const single=createTDRuntime(w,capped);assert.equal(single.schedule.length,1);assert.equal(single.schedule[0].kind,'fighter');
 const impossible=structuredClone(config);impossible.difficulty.baseBudget=3;impossible.combat.enemies.find(e=>e.kind==='runner').threatCost=2;impossible.combat.enemies.find(e=>e.kind==='fighter').threatCost=4;assert.throws(()=>createTDRuntime(w,impossible),/TD_SCHEDULE_INFEASIBLE/);
 const overCap=structuredClone(config);overCap.difficulty.baseBudget=5;overCap.limits.maxEnemies=2;overCap.combat.enemies.find(e=>e.kind==='runner').threatCost=1;overCap.combat.enemies.find(e=>e.kind==='fighter').threatCost=2;assert.throws(()=>createTDRuntime(w,overCap),/TD_SCHEDULE_INFEASIBLE/);
 const huge=structuredClone(config);huge.difficulty.baseBudget=86400000;huge.combat.enemies.find(e=>e.kind==='runner').threatCost=86399999;huge.combat.enemies.find(e=>e.kind==='fighter').threatCost=86400000;const large=createTDRuntime(w,huge);assert.equal(large.schedule.length,1);assert.equal(large.schedule[0].kind,'fighter');
});

test('TD_BUILD schedule identity survives canonical SQLite write/readback and a second validated commit',async()=>{
 const file=join(fixture(),'world.sqlite');let store=new SQLiteStore(file);const engine=await createEngine({store,config,clock:{wallNow:()=>1000000,monotonicNow:()=>0},testMode:true});
 try{await engine.dispatch({kind:'simulator',actorId:'sim:roundtrip',commandId:'sim:roundtrip-join',receivedWallMs:1000000},{type:'join',displayName:'Roundtrip'});}finally{await engine.close();}
 store=new SQLiteStore(file);
 try{
  const loaded=store.load(),w=structuredClone(loaded.checkpoint.world);w.wave=1;w.map=generateTDMap('td-sqlite-schedule-roundtrip',config);w.phase='td-build';w.phaseId='phase_td_sqlite_roundtrip';w.phaseStartedGameMs=w.gameMs;w.phaseDueGameMs=w.gameMs+config.phases.tdBuildGameMs;for(const p of w.players){p.deployed=true;p.deployedMapId=w.map.id;p.position={x:w.map.entryCells[0].x+.5,y:w.map.entryCells[0].y+.5};p.anchor={...w.map.entryCells[0]};}w.tdRuntime=createTDRuntime(w,config);validateWorld(w,config);
  const identity=w.tdRuntime.scheduleIdentity,schedule=structuredClone(w.tdRuntime.schedule);
  commitWorld(store,w,{expectedRevision:loaded.checkpoint.revision});store.save('stage');
  let roundtrip=store.saved().world;assert.deepEqual(roundtrip.tdRuntime.schedule,schedule);assert.equal(roundtrip.tdRuntime.scheduleIdentity,identity);assert.deepEqual(Object.keys(roundtrip.tdRuntime.schedule[0]),['dueOffsetGameMs','id','kind','routeId']);store.close();
  store=new SQLiteStore(file);const resumed=await createEngine({store,config,clock:{wallNow:()=>1000000,monotonicNow:()=>0},testMode:true});assert.equal(resumed.adminSnapshot().admin.lastErrorCode,null);await resumed.close();store=new SQLiteStore(file);roundtrip=store.load().checkpoint.world;assert.deepEqual(roundtrip.tdRuntime.schedule,schedule);assert.equal(roundtrip.tdRuntime.scheduleIdentity,identity);
  roundtrip.lastObservedWallMs+=1;commitWorld(store,roundtrip,{expectedRevision:store.load().checkpoint.revision});store.save('stage');
  assert.equal(store.load().checkpoint.world.tdRuntime.scheduleIdentity,identity);
 }finally{store.close();}
});

test('live assault source effects survive SQLite engine restart, integrate elapsed burn once, and expose no private metadata',async()=>{
 const w=await burningWorld({hp:100,created:0,expires:3000});w.speed=1;w.activityBypass=true;const file=persistTDWorld(w),clock={wallNow:()=>w.lastObservedWallMs,monotonicNow:()=>0};let store=new SQLiteStore(file),engine=await createEngine({store,config,clock,testMode:true,domains:gameplayDomains()});
 try{assert.equal(engine.adminSnapshot().admin.lastErrorCode,null);const saved=store.load().checkpoint.world;assert.equal(saved.tdRuntime.effects[0].sourceTowerId,'tower_fire_source');await engine.close();}
 finally{await engine.close();}
 store=new SQLiteStore(file);engine=await createEngine({store,config,clock,testMode:true,domains:gameplayDomains()});
 try{const restored=store.load().checkpoint.world;assert.deepEqual(restored.tdRuntime.effects,w.tdRuntime.effects);const pub=engine.publicSnapshot().enemies.find(e=>e.id===restored.enemies[0].id);assert.equal(pub.effects[0].remainingGameMs,3000);assert.equal(Object.hasOwn(pub.effects[0],'sourceTowerId'),false);let wall=w.lastObservedWallMs,mono=0;for(let i=1;i<=30;i++){wall+=50;mono+=50;await engine.advance(wall,mono);}const live=engine.publicSnapshot(),checkpoint=store.load().checkpoint.world;assert.ok(live.gameMs>=1000);assert.ok(live.gameMs>=checkpoint.gameMs-1000/config.publication.runningHz,'the published frame may trail a critical commit by at most one publish period');assert.equal(checkpoint.tdRuntime.effects[0].lastIntegratedGameMs,checkpoint.gameMs);assert.equal(checkpoint.tdRuntime.effects[0].sourceTowerId,'tower_fire_source');await engine.close();const finalGameMs=engine.publicSnapshot().gameMs;store=new SQLiteStore(file);const saved=store.load().checkpoint.world;assert.equal(saved.gameMs,finalGameMs);assert.ok(Math.abs(saved.enemies[0].hp-(100-finalGameMs*.002))<1e-9);assert.equal(saved.tdRuntime.effects[0].lastIntegratedGameMs,finalGameMs);}
 finally{await engine.close();}
 store=new SQLiteStore(file);try{const saved=store.load().checkpoint.world;assert.equal(saved.tdRuntime.effects[0].sourceTowerId,'tower_fire_source');assert.equal(saved.tdRuntime.effects[0].lastIntegratedGameMs,saved.gameMs);}finally{store.close();}
});

test('a saved legacy assault backfills once at saved game time and never regenerates its frozen schedule',async()=>{
 const w=await tdWorld(1,3);w.phase='td-assault';w.phaseId='phase_legacy_assault';w.gameMs=125000;w.phaseStartedGameMs=120000;w.phaseDueGameMs=null;delete w.tdRuntime;delete w.tdBaseline;w.enemySchedule=[];const savedGameMs=w.gameMs,file=persistTDWorld(w);let wall=w.lastObservedWallMs+5000,mono=0,store=new SQLiteStore(file),engine=await createEngine({store,config,clock:{wallNow:()=>wall,monotonicNow:()=>mono},testMode:true,domains:gameplayDomains()});
 try{assert.equal(engine.adminSnapshot().admin.lastErrorCode,null);const backfilled=store.load().checkpoint.world,schedule=structuredClone(backfilled.tdRuntime.schedule),identity=backfilled.tdRuntime.scheduleIdentity;assert.equal(backfilled.gameMs,savedGameMs);assert.equal(backfilled.phaseStartedGameMs,120000);assert.equal(backfilled.phaseId,'phase_legacy_assault');assert.equal(backfilled.tdRuntime.stage,'assault');assert.equal(backfilled.tdRuntime.assaultStartedGameMs,w.phaseStartedGameMs);assert.equal(backfilled.tdRuntime.scheduleBaseGameMs,savedGameMs);assert.equal(backfilled.tdRuntime.lastCombatGameMs,savedGameMs);assert.equal(backfilled.enemySchedule.length,schedule.length);assert.ok(backfilled.enemySchedule.every((entry,index)=>entry.id===schedule[index].id&&entry.dueGameMs===savedGameMs+schedule[index].dueOffsetGameMs));for(const bad of [savedGameMs-50,savedGameMs+50,savedGameMs+25]){const malformed=structuredClone(backfilled);malformed.tdRuntime.scheduleBaseGameMs=bad;assert.throws(()=>validateWorld(malformed,config),/INVALID_WORLD/);}await engine.close();store.close();store=new SQLiteStore(file);engine=await createEngine({store,config,clock:{wallNow:()=>wall,monotonicNow:()=>mono},testMode:true,domains:gameplayDomains()});assert.equal(store.load().checkpoint.world.tdRuntime.scheduleIdentity,identity);assert.deepEqual(store.load().checkpoint.world.tdRuntime.schedule,schedule);assert.equal(store.load().checkpoint.world.tdRuntime.scheduleBaseGameMs,savedGameMs);assert.equal(store.load().checkpoint.world.gameMs,savedGameMs);await engine.advance(wall,mono);wall+=50;mono+=50;await engine.advance(wall,mono);const advanced=store.load().checkpoint.world;assert.equal(advanced.tdRuntime.scheduleIdentity,identity);assert.deepEqual(advanced.tdRuntime.schedule,schedule);assert.equal(advanced.tdRuntime.scheduleBaseGameMs,savedGameMs);assert.equal(advanced.gameMs,savedGameMs+50);assert.ok(advanced.enemySchedule.filter(e=>e.outcome!=='scheduled').length<=1);}finally{await engine.close();store.close();}
});

test('live TD combat respects passive-owner activity, admin and no-active pauses, and speed 1/2/5 game-time scaling',async()=>{
 for(const speed of [1,2,5]){const w=await tdWorld(2),c=structuredClone(config);c.catalogs.towers.find(t=>t.kind==='machinegun').levels[0].intervalGameMs=50;w.phase='td-assault';w.phaseId='phase_live_activity_'+speed;w.phaseStartedGameMs=w.gameMs;w.phaseDueGameMs=null;w.activityBypass=false;w.speed=speed;beginTDAssault(w);const owner=w.players[0],active=w.players[1],schedule=w.enemySchedule[0],definition=c.combat.enemies.find(e=>e.kind===schedule.kind),route=w.map.routes.find(r=>r.id===schedule.routeId),fire=c.catalogs.towers.find(t=>t.kind==='machinegun').levels[0],cell=[...w.map.buildable].sort((a,b)=>Math.hypot(a.x+.5-route.spawn.x-.5,a.y+.5-route.spawn.y-.5)-Math.hypot(b.x+.5-route.spawn.x-.5,b.y+.5-route.spawn.y-.5))[0];owner.manualPassive=true;schedule.outcome='active';w.enemies=[{id:schedule.id,kind:schedule.kind,position:{x:route.spawn.x+.5,y:route.spawn.y+.5},hp:1000,maxHp:1000,routeId:route.id,damage:definition.damage,speedCellsPerGameSecond:definition.speed,attackIntervalGameMs:definition.intervalGameMs,attackRangeCells:definition.range,resistances:[{kind:'ballistic-damage',reductionRatio:definition.ballisticResistance},{kind:'frost-damage',reductionRatio:definition.frostResistance},{kind:'frost-slow',reductionRatio:definition.slowResistance}],routeProgress:0,targetId:null,effects:[]}];w.towers=[{id:'tower_passive_owner_'+speed,ownerId:owner.id,kind:'machinegun',cell:{...cell},level:1,range:fire.rangeCells,damage:fire.damage,intervalGameMs:fire.intervalGameMs,constructionRemainingGameMs:null,upgradeRemainingGameMs:null,effects:structuredClone(fire.effects),nextUpgrade:null}];w.tdRuntime.attackDue=[{towerId:w.towers[0].id,nextAttackDueGameMs:w.gameMs+50}];validateWorld(w,c);const file=persistTDWorld(w);let wall=w.lastObservedWallMs,mono=0,store=new SQLiteStore(file),engine=await createEngine({store,config:c,clock:{wallNow:()=>wall,monotonicNow:()=>mono},testMode:true,domains:gameplayDomains()});const ctx=(commandId,actor='sim:td-1')=>({kind:'simulator',actorId:actor,commandId:'sim:'+commandId,receivedWallMs:wall}),admin=commandId=>({kind:'admin',actorId:'admin',commandId:'admin:'+commandId,receivedWallMs:wall}),tick=async()=>{wall+=50;mono+=50;await engine.advance(wall,mono);};
  try{await engine.advance(wall,mono);assert.equal(engine.publicSnapshot().paused,false);await tick();assert.equal(engine.publicSnapshot().gameMs,w.gameMs+speed*50);assert.ok(engine.publicSnapshot().events.some(e=>e.kind==='shot'&&e.sourceId===w.towers[0].id),'passive-owned tower fires while the other player is active');const afterShot=engine.publicSnapshot().gameMs;assert.equal((await engine.dispatch(admin('pause_'+speed),{type:'admin-time',paused:true})).ok,true);assert.equal((await engine.dispatch(admin('passive_'+speed),{type:'admin-player-activity',playerId:active.id,mode:'manual-passive'})).ok,true);assert.deepEqual(engine.publicSnapshot().pauseReasons,['no-active-players','admin']);await tick();assert.equal(engine.publicSnapshot().gameMs,afterShot);assert.equal((await engine.dispatch(admin('unpause_'+speed),{type:'admin-time',paused:false})).ok,true);assert.deepEqual(engine.publicSnapshot().pauseReasons,['no-active-players']);await tick();assert.equal(engine.publicSnapshot().gameMs,afterShot);assert.equal((await engine.dispatch(admin('active_'+speed),{type:'admin-player-activity',playerId:active.id,mode:'active'})).ok,true);assert.deepEqual(engine.publicSnapshot().pauseReasons,[]);await engine.advance(wall,mono);await tick();assert.equal(engine.publicSnapshot().gameMs,afterShot+speed*50,JSON.stringify({speed,afterShot,gameMs:engine.publicSnapshot().gameMs,wall,mono,pauseReasons:engine.publicSnapshot().pauseReasons,lastError:engine.adminSnapshot().admin.lastErrorCode,activity:engine.publicSnapshot().players.map(p=>p.activity)}));assert.ok(engine.adminSnapshot().admin.lastErrorCode===null);}finally{await engine.close();store.close();}
 }
});

test('failed critical TD spawn commit freezes prior public and SQLite worlds; restart replays the same frozen schedule identity',async()=>{
 const w=await tdWorld();w.phase='td-assault';w.phaseId='phase_td_fault_assault';w.phaseStartedGameMs=w.gameMs;w.phaseDueGameMs=null;beginTDAssault(w);w.speed=1;w.activityBypass=true;const file=persistTDWorld(w),clock={wallNow:()=>w.lastObservedWallMs,monotonicNow:()=>0};let store=new SQLiteStore(file),engine=await createEngine({store,config,clock,testMode:true,domains:gameplayDomains()});
 const scheduleId=w.tdRuntime.scheduleIdentity,before=engine.publicSnapshot();try{const fired=sqliteTriggerFault(store,"CREATE TRIGGER td_spawn_abort BEFORE INSERT ON world BEGIN SELECT RAISE(ABORT,'td-spawn-fault'); END");await engine.advance(w.lastObservedWallMs+50,50);await engine.advance(w.lastObservedWallMs+100,100);assert.equal(fired(),0,'the spawn is accepted in memory without a write');await assert.rejects(engine.close(),/STORAGE_UNAVAILABLE/);assert.equal(fired(),1);assert.equal(engine.adminSnapshot().admin.lastErrorCode,'STORAGE_UNAVAILABLE');assert.ok(engine.publicSnapshot().pauseReasons.includes('storage'));assert.equal(engine.publicSnapshot().gameMs,before.gameMs);assert.deepEqual(engine.publicSnapshot().enemies,before.enemies);}
 finally{await engine.close().catch(()=>{});}
 store=new SQLiteStore(file);const failed=store.load().checkpoint.world;assert.equal(failed.phase,'td-assault');assert.equal(failed.gameMs,w.gameMs);assert.equal(failed.tdRuntime.scheduleIdentity,scheduleId);assert.ok(failed.enemySchedule.every(e=>e.outcome==='scheduled'));assert.equal(failed.enemies.length,0);store.close();
 store=new SQLiteStore(file);engine=await createEngine({store,config,clock,testMode:true,domains:gameplayDomains()});try{await engine.advance(w.lastObservedWallMs+50,50);await engine.advance(w.lastObservedWallMs+100,100);const committed=store.load().checkpoint.world;assert.equal(committed.tdRuntime.scheduleIdentity,scheduleId);assert.ok(committed.enemySchedule.some(e=>e.outcome==='active'));assert.equal(committed.enemies[0].id,w.enemySchedule[0].id);assert.equal(engine.adminSnapshot().admin.lastErrorCode,null);}finally{await engine.close();}
});

test('critical killed and leaked settlements freeze on SQLite abort and commit exactly once after restart',async()=>{
 for(const outcome of ['killed','leaked']){
  const w=await tdWorld();w.phase='td-assault';w.phaseId='phase_td_fault_'+outcome;w.phaseStartedGameMs=w.gameMs;w.phaseDueGameMs=null;beginTDAssault(w);const first=w.enemySchedule[0],def=config.combat.enemies.find(e=>e.kind===first.kind),route=w.map.routes.find(r=>r.id===first.routeId);w.speed=1;w.activityBypass=true;first.outcome='active';
  const enemy={id:first.id,kind:first.kind,position:{x:route.spawn.x+.5,y:route.spawn.y+.5},hp:outcome==='killed'?.05:1000,maxHp:1000,routeId:route.id,damage:def.damage,speedCellsPerGameSecond:outcome==='leaked'?def.speed:0,attackIntervalGameMs:def.intervalGameMs,attackRangeCells:def.range,resistances:[{kind:'ballistic-damage',reductionRatio:def.ballisticResistance},{kind:'frost-damage',reductionRatio:def.frostResistance},{kind:'frost-slow',reductionRatio:def.slowResistance}],routeProgress:outcome==='leaked'?1-.01/(route.cells.length-1):0,targetId:null,effects:outcome==='killed'?[{kind:'burn',magnitude:2,remainingGameMs:1000}]:[]};w.enemies=[enemy];
  if(outcome==='killed'||outcome==='leaked'){const fire=config.catalogs.towers.find(t=>t.kind==='fire').levels[0],towerId=outcome==='killed'?'tower_fault_burn':'tower_fault_leak_source';w.tdRuntime.effects=[{enemyId:enemy.id,kind:'burn',effectKind:'burn',sourceTowerId:towerId,magnitude:2,createdGameMs:w.gameMs,lastIntegratedGameMs:w.gameMs,expiresGameMs:w.gameMs+1000}];w.towers=[{id:towerId,ownerId:w.players[0].id,kind:'fire',cell:{...w.map.buildable[0]},level:1,range:fire.rangeCells,damage:fire.damage,intervalGameMs:fire.intervalGameMs,constructionRemainingGameMs:null,upgradeRemainingGameMs:null,effects:structuredClone(fire.effects),nextUpgrade:{level:2,cost:structuredClone(fire.upgradeCost),durationGameMs:fire.upgradeDurationGameMs,available:true,unavailableCode:null}}];w.tdRuntime.attackDue=[{towerId, nextAttackDueGameMs:100000}];if(outcome==='leaked')enemy.effects=[{kind:'burn',magnitude:2,remainingGameMs:1000}];}
  validateWorld(w,config);const file=persistTDWorld(w),clock={wallNow:()=>w.lastObservedWallMs,monotonicNow:()=>0};let store=new SQLiteStore(file),engine=await createEngine({store,config,clock,testMode:true,domains:gameplayDomains()}),before=engine.publicSnapshot();
  try{const fired=sqliteTriggerFault(store,`CREATE TRIGGER td_${outcome}_abort BEFORE INSERT ON world BEGIN SELECT RAISE(ABORT,'td-${outcome}-fault'); END`);await engine.advance(w.lastObservedWallMs+50,50);await engine.advance(w.lastObservedWallMs+100,100);assert.equal(fired(),0,'the settlement is accepted in memory without a write');await assert.rejects(engine.close(),/STORAGE_UNAVAILABLE/);assert.equal(fired(),1);assert.equal(engine.adminSnapshot().admin.lastErrorCode,'STORAGE_UNAVAILABLE');assert.equal(engine.publicSnapshot().gameMs,before.gameMs);assert.deepEqual(engine.publicSnapshot().enemies,before.enemies);}finally{await engine.close().catch(()=>{});}
  store=new SQLiteStore(file);const durable=store.load().checkpoint.world;assert.equal(durable.gameMs,w.gameMs);assert.equal(durable.tdRuntime.scheduleIdentity,w.tdRuntime.scheduleIdentity);assert.equal(durable.enemySchedule.find(s=>s.id===first.id).outcome,'active');assert.equal(durable.stats.tdKilled,0);assert.equal(durable.stats.tdLeaked,0);assert.equal(durable.leaks.length,0);assert.deepEqual(durable.tdRuntime.leakSettlements,[]);store.close();
  store=new SQLiteStore(file);engine=await createEngine({store,config,clock,testMode:true,domains:gameplayDomains()});try{await engine.advance(w.lastObservedWallMs+50,50);await engine.advance(w.lastObservedWallMs+100,100);const committed=store.load().checkpoint.world;assert.equal(committed.enemySchedule.find(s=>s.id===first.id).outcome,outcome);assert.equal(committed.stats.tdKilled,outcome==='killed'?1:0);assert.equal(committed.stats.tdLeaked,outcome==='leaked'?1:0);assert.equal(committed.leaks.length,outcome==='leaked'?1:0);assert.equal(committed.enemies.some(e=>e.id===first.id),false);assert.equal(committed.enemySchedule.filter(s=>s.outcome==='active').length+committed.enemySchedule.filter(s=>s.outcome==='killed').length+committed.enemySchedule.filter(s=>s.outcome==='leaked').length+committed.enemySchedule.filter(s=>s.outcome==='scheduled').length,committed.enemySchedule.length);if(outcome==='leaked'){assert.equal(committed.tdRuntime.leakSettlements.length,1);const leak=committed.leaks[0],settlement=committed.tdRuntime.leakSettlements[0];assert.equal(leak.hp,999.9);assert.deepEqual(leak.resistances,enemy.resistances);assert.equal(leak.effects[0].remainingGameMs,950);assert.deepEqual(settlement,{enemyId:first.id,leakedAtGameMs:committed.gameMs,effects:[{kind:'burn',effectKind:'burn',sourceTowerId:'tower_fault_leak_source',magnitude:2,createdGameMs:w.gameMs,lastIntegratedGameMs:committed.gameMs,expiresGameMs:w.gameMs+1000}]});const frame=engine.publicSnapshot();assert.equal(JSON.stringify(frame).includes('leakSettlements'),false);const frozen={leak:structuredClone(leak),settlement:structuredClone(settlement)};await engine.advance(w.lastObservedWallMs+150,150);const afterTick=store.load().checkpoint.world;assert.deepEqual(afterTick.leaks[0],frozen.leak);assert.deepEqual(afterTick.tdRuntime.leakSettlements[0],frozen.settlement);}assert.equal(engine.adminSnapshot().admin.lastErrorCode,null);}finally{await engine.close();}
 }
});

test('build replacement and two-player upgrade race preserve exact escrow, payer and tower owner',async()=>{
 const w=await tdWorld(2),[builder,upgrader]=w.players,cell=w.map.routes[0].cells[2],command={type:'build-tower',kind:'spikes',cell:{...cell}};
 assert.equal(tdPlayerCommand(w,builder,command,'td-build-1',config).ok,true);validateWorld(w,config);const preserved=structuredClone({task:builder.task,resources:builder.resources,reservations:w.reservations});
 const road=w.map.routes[0].cells[1],rejected=tdPlayerCommand(w,builder,{...command,kind:'machinegun',cell:{...road}},'td-invalid-replace',config);assert.equal(rejected.ok,false);assert.deepEqual({task:builder.task,resources:builder.resources,reservations:w.reservations},preserved);
 const contest=tdPlayerCommand(w,upgrader,command,'td-race',config);assert.equal(contest.ok,false);assert.deepEqual(w.reservations,preserved.reservations);
 const due=builder.task.dueGameMs;w.gameMs=due;const handler=(world,player,task)=>completeTDTowerTask(world,player,task,config);assert.equal(stepFiniteTasks(w,{build:handler}),true);assert.equal(w.towers.length,1);const tower=w.towers[0];assert.equal(tower.ownerId,builder.id);validateWorld(w,config);
 const savedDue=due+550;w.tdRuntime.attackDue[0].nextAttackDueGameMs=savedDue;w.gameMs=w.phaseDueGameMs-100;const beforeCoins=upgrader.resources.coins,upgrade=tdPlayerCommand(w,upgrader,{type:'upgrade-tower',cell:{...cell}},'td-upgrade-foreign',config);assert.equal(upgrade.ok,true);assert.equal(upgrader.resources.coins,beforeCoins-upgrader.task.escrow.coins);assert.equal(tower.ownerId,builder.id);assert.equal(tower.level,1);const taskDue=upgrader.task.dueGameMs,taskStarted=upgrader.task.startedGameMs,reserved=structuredClone(w.reservations);validateWorld(w,config);
  const moveTarget=w.map.buildable.find(c=>c.x!==builder.anchor.x||c.y!==builder.anchor.y);assert.ok(moveTarget);w.gameMs=w.phaseDueGameMs-100;builder.task=planMove(w,builder,{...moveTarget},'td-phase-movement');assert.ok(builder.task);const beforeMove={...builder.position};w.gameMs+=50;stepMovement(w,50);validateWorld(w,config);w.gameMs=w.phaseDueGameMs;assert.equal(gameplayDomains().phaseDeadline(w,{custodyInserts:[]},config),true);assert.equal(w.phase,'td-assault');assert.equal(upgrader.task.dueGameMs,taskDue);assert.equal(upgrader.task.startedGameMs,taskStarted);assert.deepEqual(w.reservations,reserved);assert.equal(w.enemySchedule[0].dueGameMs,w.phaseStartedGameMs+w.tdRuntime.schedule[0].dueOffsetGameMs);stepMovement(w,50);assert.ok(Math.hypot(builder.position.x-beforeMove.x,builder.position.y-beforeMove.y)>0);assert.equal(builder.task?.id,'td-phase-movement');validateWorld(w,config);cancelExclusiveTask(w,builder);
 w.gameMs=taskDue;assert.equal(stepFiniteTasks(w,{upgrade:handler}),true);assert.equal(tower.ownerId,builder.id);assert.equal(tower.level,2);assert.equal(w.tdRuntime.attackDue[0].nextAttackDueGameMs,savedDue);validateWorld(w,config);
 const beforeReplace=structuredClone(builder.resources),cells=w.map.buildable.filter(c=>c.x!==cell.x||c.y!==cell.y);assert.equal(tdPlayerCommand(w,builder,{type:'build-tower',kind:'trap',cell:{...w.map.routes[0].cells[3]}},'td-second-build',config).ok,true);const firstEscrow=taskEscrow(builder.task);assert.equal(tdPlayerCommand(w,builder,{type:'build-tower',kind:'machinegun',cell:{...cells[1]}},'td-replacement-build',config).ok,true);assert.notEqual(builder.task.id,'td-second-build');assert.deepEqual(w.reservations.map(r=>r.taskId),['td-replacement-build']);for(const k of ['coins','ore','medkits'])assert.equal(builder.resources[k]+taskEscrow(builder.task)[k],beforeReplace[k]);const expectedRefund=taskEscrow(builder.task),refund=cancelExclusiveTask(w,builder);assert.deepEqual(refund,expectedRefund);assert.deepEqual(builder.resources,beforeReplace);assert.equal(w.towers.length,1);assert.ok(firstEscrow.coins>0);assert.equal(cancelExclusiveTask(w,builder).coins,0);validateWorld(w,config);
 const level2=config.catalogs.towers.find(t=>t.kind==='spikes').levels[1],raceWallets=new Map(w.players.map(p=>[p.id,structuredClone(p.resources)])),raceResults=w.players.map((p,i)=>tdPlayerCommand(w,p,{type:'upgrade-tower',cell:{...cell}},'td-upgrade-race-'+i,config));assert.equal(raceResults.filter(r=>r.ok).length,1);assert.equal(raceResults.filter(r=>!r.ok&&r.code==='TARGET_RESERVED').length,1);const raceWinner=w.players.find(p=>p.task?.kind==='upgrade'),raceLoser=w.players.find(p=>p!==raceWinner);assert.ok(raceWinner);assert.deepEqual(raceLoser.resources,raceWallets.get(raceLoser.id));assert.equal(raceWinner.resources.coins,raceWallets.get(raceWinner.id).coins-level2.upgradeCost.coins);const raceEscrow=structuredClone(raceWinner.task.escrow),raceBeforeTower=structuredClone(tower),raceRefund=cancelExclusiveTask(w,raceWinner);assert.deepEqual(raceRefund,raceEscrow);assert.deepEqual(raceWinner.resources,raceWallets.get(raceWinner.id));assert.deepEqual(tower,raceBeforeTower);assert.equal(w.reservations.length,0);validateWorld(w,config);
 const originalBudget=structuredClone(builder.resources);assert.equal(tdPlayerCommand(w,builder,{type:'build-tower',kind:'trap',cell:{...w.map.routes[0].cells[3]}},'td-insufficient-old',config).ok,true);builder.resources.coins=0;builder.resources.ore=0;const emptyWallet=structuredClone(builder.resources),old=structuredClone({task:builder.task,resources:builder.resources,reservations:w.reservations});const denied=tdPlayerCommand(w,builder,{type:'build-tower',kind:'machinegun',cell:{...cells[1]}},'td-insufficient-replacement',config);assert.equal(denied.ok,false);assert.equal(denied.code,'INSUFFICIENT_RESOURCES');assert.deepEqual({task:builder.task,resources:builder.resources,reservations:w.reservations},old);const exactTaskEscrow=structuredClone(builder.task.escrow);cancelExclusiveTask(w,builder);for(const key of ['coins','ore','medkits'])assert.equal(builder.resources[key],emptyWallet[key]+exactTaskEscrow[key]);builder.resources=originalBudget;validateWorld(w,config);
});

test('TD upgrade and departure receipts replay across restart, with the upgrade still reserved',async()=>{
 const w=await tdWorld(2),[owner,payer]=w.players,cell=w.map.buildable[0],build=tdPlayerCommand(w,owner,{type:'build-tower',kind:'frost',cell:{...cell}},'td-receipt-build',config);assert.equal(build.ok,true);w.gameMs=owner.task.dueGameMs;assert.equal(stepFiniteTasks(w,{build:(world,player,task)=>completeTDTowerTask(world,player,task,config)}),true);const tower=w.towers[0],ownerBefore=structuredClone(owner.resources),payerBefore=structuredClone(payer.resources),upgradeCost=config.catalogs.towers.find(t=>t.kind==='frost').levels[0].upgradeCost,file=persistTDWorld(w);let store=new SQLiteStore(file),wall=w.lastObservedWallMs,mono=0,engine=await createEngine({store,config,clock:{wallNow:()=>wall,monotonicNow:()=>mono},testMode:true,domains:gameplayDomains()}),context={kind:'simulator',actorId:'sim:td-1',commandId:'sim:td-upgrade-receipt',receivedWallMs:wall},command={type:'upgrade-tower',cell:{...cell}};
 try{
  const first=await engine.dispatch(context,command);
  assert.equal(first.ok,true);
  const world=()=>store.load().checkpoint.world;
  const player=id=>world().players.find(p=>p.id===id);
  const paid=structuredClone(player(payer.id));
  assert.equal(paid.resources.coins,payerBefore.coins-upgradeCost.coins);
  assert.equal(paid.resources.ore,payerBefore.ore-upgradeCost.ore);
  assert.deepEqual(player(owner.id).resources,ownerBefore);
  assert.deepEqual(await engine.dispatch(context,command),first);
  assert.deepEqual(player(payer.id).resources,paid.resources);
  const conflict=await engine.dispatch(context,{type:'upgrade-tower',cell:{...w.map.buildable[1]}});
  assert.equal(conflict.code,'IDEMPOTENCY_CONFLICT');
  assert.deepEqual(player(payer.id).resources,paid.resources);
  const leaveContext={kind:'simulator',actorId:'sim:td-1',commandId:'sim:td-leave-refund',receivedWallMs:wall};
  const leave=await engine.dispatch(leaveContext,{type:'leave'});
  assert.equal(leave.code,'LEAVE_SCHEDULED');
  assert.equal(player(payer.id).joined,true);
  assert.deepEqual(player(payer.id).task,paid.task);
  await engine.close();store.close();store=new SQLiteStore(file);
  engine=await createEngine({store,config,clock:{wallNow:()=>wall,monotonicNow:()=>mono},testMode:true,domains:gameplayDomains()});
  assert.deepEqual(await engine.dispatch(context,command),first);
  assert.deepEqual(await engine.dispatch(leaveContext,{type:'leave'}),leave);
  assert.deepEqual(player(payer.id).resources,paid.resources);
  assert.deepEqual(player(owner.id).resources,ownerBefore);
  assert.equal(player(payer.id).joined,true);
  assert.equal(player(payer.id).leavePending,true);
  assert.deepEqual(player(payer.id).task,paid.task);
  assert.deepEqual(world().towers.find(t=>t.id===tower.id),tower);
  assert.ok(store.findReceipt(context.commandId));
 }finally{await engine.close();store.close();}
});

async function burningWorld({hp=100,created=0,expires=3000}={}){
 const w=await tdWorld(),towerCatalog=config.catalogs.towers.find(t=>t.kind==='fire'),level=towerCatalog.levels[0];w.phase='td-assault';w.phaseId='phase_td_assault';w.phaseStartedGameMs=w.gameMs;w.phaseDueGameMs=null;beginTDAssault(w);
 const tower={id:'tower_fire_source',ownerId:w.players[0].id,kind:'fire',cell:{...w.map.buildable[0]},level:1,range:level.rangeCells,damage:level.damage,intervalGameMs:level.intervalGameMs,constructionRemainingGameMs:null,upgradeRemainingGameMs:null,effects:structuredClone(level.effects),nextUpgrade:{level:2,cost:structuredClone(level.upgradeCost),durationGameMs:level.upgradeDurationGameMs,available:true,unavailableCode:null}};w.towers.push(tower);w.tdRuntime.attackDue.push({towerId:tower.id,nextAttackDueGameMs:100000});
 const scheduled=w.enemySchedule[0],definition=config.combat.enemies.find(e=>e.kind===scheduled.kind),route=w.map.routes.find(r=>r.id===scheduled.routeId),effect={enemyId:scheduled.id,kind:'burn',effectKind:'burn',sourceTowerId:tower.id,magnitude:2,createdGameMs:created,lastIntegratedGameMs:created,expiresGameMs:expires};w.gameMs=created;scheduled.outcome='active';w.enemies.push({id:scheduled.id,kind:scheduled.kind,position:{x:route.spawn.x+.5,y:route.spawn.y+.5},hp,maxHp:Math.max(hp,100),routeId:route.id,damage:definition.damage,speedCellsPerGameSecond:definition.speed,attackIntervalGameMs:definition.intervalGameMs,attackRangeCells:definition.range,resistances:[{kind:'ballistic-damage',reductionRatio:definition.ballisticResistance},{kind:'frost-damage',reductionRatio:definition.frostResistance},{kind:'frost-slow',reductionRatio:definition.slowResistance}],routeProgress:0,targetId:null,effects:[{kind:'burn',magnitude:2,remainingGameMs:expires-w.gameMs}]});w.tdRuntime.effects.push(effect);validateWorld(w,config);return w;
}

async function combatBase(actorCount=1){const w=await tdWorld(actorCount);w.phase='td-assault';w.phaseId='phase_matrix';w.phaseStartedGameMs=w.gameMs;w.phaseDueGameMs=null;beginTDAssault(w);w.map.routes=[{id:'route_matrix',cells:Array.from({length:7},(_,x)=>({x,y:0})),spawn:{x:0,y:0},finish:{x:6,y:0}}];return w;}
function bareCombatWorld(base,kind,levelNumber,enemyKind){
 const w=structuredClone(base),route=w.map.routes[0];
 const towerCatalog=config.catalogs.towers.find(t=>t.kind===kind),level=towerCatalog.levels[levelNumber-1],next=level.upgradeCost&&level.upgradeDurationGameMs!==null?{level:levelNumber+1,cost:structuredClone(level.upgradeCost),durationGameMs:level.upgradeDurationGameMs,available:true,unavailableCode:null}:null,tower={id:'tower_matrix',ownerId:w.players[0].id,kind,cell:{x:3,y:0},level:levelNumber,range:level.rangeCells,damage:level.damage,intervalGameMs:level.intervalGameMs,constructionRemainingGameMs:null,upgradeRemainingGameMs:null,effects:structuredClone(level.effects),nextUpgrade:next};w.towers=[tower];w.tdRuntime.attackDue=[{towerId:tower.id,nextAttackDueGameMs:0}];w.tdRuntime.effects=[];
 const enemyConfig=config.combat.enemies.find(e=>e.kind===enemyKind),enemy={id:'enemy_matrix',kind:enemyKind,position:{x:3.5,y:.5},hp:1000,maxHp:1000,routeId:route.id,damage:enemyConfig.damage,speedCellsPerGameSecond:0,attackIntervalGameMs:enemyConfig.intervalGameMs,attackRangeCells:enemyConfig.range,resistances:[{kind:'ballistic-damage',reductionRatio:enemyConfig.ballisticResistance},{kind:'frost-damage',reductionRatio:enemyConfig.frostResistance},{kind:'frost-slow',reductionRatio:enemyConfig.slowResistance}],routeProgress:.5,targetId:null,effects:[]};w.enemySchedule=[{id:enemy.id,kind:enemy.kind,routeId:route.id,dueGameMs:0,outcome:'active'}];w.enemies=[enemy];w.gameMs=50;return {w,tower,enemy};
}

test('independent direct damage math covers every shooting tower kind, levels 1-3, and 4 enemy resist profiles',async()=>{
 const profiles=['runner','fighter','brute','frost-resistant'].map(kind=>config.combat.enemies.find(e=>e.kind===kind));assert.deepEqual(profiles.map(p=>[p.kind,p.ballisticResistance,p.frostResistance,p.slowResistance,p.fireResistance??0]),[['runner',0,0,0,0],['fighter',0,0,0,0],['brute',.2,0,0,0],['frost-resistant',0,.5,.5,0]]);const base=await combatBase();for(const definition of config.catalogs.towers.filter(t=>t.kind!=='watchtower'&&t.kind!=='beacon'&&t.kind!=='trap'))for(const level of definition.levels)for(const foe of profiles){const {w,tower,enemy}=bareCombatWorld(base,definition.kind,level.level,foe.kind),c=structuredClone(config);c.catalogs.towers.find(t=>t.kind===definition.kind).levels[level.level-1].rangeCells=100;const channel=definition.kind==='frost'?'frostResistance':definition.kind==='machinegun'||definition.kind==='ballista'||definition.kind==='mortar'?'ballisticResistance':definition.kind==='fire'?'fireResistance':null,expected=Math.max(1,level.damage*(1-(channel?(foe[channel]??0):0)));stepTDCombat(w,{},c);if(definition.kind!=='spikes'){assert.equal(enemy.hp,1000);assert.equal(w.stats.damage,0);landTowerShot(w,c);}assert.ok(Math.abs(enemy.hp-(1000-expected))<1e-9,definition.kind+' L'+level.level+' vs '+foe.kind);assert.ok(Math.abs(w.stats.damage-expected)<1e-9);assert.ok(Math.abs(w.waveContributions.tdDamage[tower.ownerId]-expected)<1e-9,'the actual tower owner receives damage attribution');assert.equal(w.events.find(e=>e.kind==='shot').targetId,enemy.id);assert.equal(tower.level,level.level);}
});

// The intended shot interval is base interval ×0.90^(level−1): the engine steps in 50 ms, so a cooldown counted from the shot step rounded every
// interval up to 50 ms and machine-gun levels 2/3 fired as level 1. The remainder now carries from the previous deadline: over 60 game
// seconds every tower level fires 60000/interval times (±1). A tower that waited for a target fires once and then counts from that shot.
test('tower fire rate over 60 game seconds matches the catalog interval at every level, without a catch-up burst',async()=>{
 const base=await combatBase(),T=60_000;
 for(const kind of ['machinegun','fire','frost','spikes']){
  const counts=[];
  for(const level of [1,2,3]){
   const {w,enemy}=bareCombatWorld(base,kind,level,'runner'),interval=config.catalogs.towers.find(t=>t.kind===kind).levels[level-1].intervalGameMs;enemy.hp=1e9;enemy.maxHp=1e9;
   let shots=0;const start=w.gameMs;for(;w.gameMs<start+T;w.gameMs+=50){const before=w.tdRuntime.attackDue[0].nextAttackDueGameMs;stepTDCombat(w,{},config);if(w.tdRuntime.attackDue[0].nextAttackDueGameMs!==before)shots++;}
   assert.ok(Math.abs(shots-T/interval)<=1,kind+' L'+level+': '+shots+' shots, expected '+(T/interval).toFixed(1));counts.push(shots);
   const idle=w.gameMs;w.tdRuntime.attackDue[0].nextAttackDueGameMs=idle-5000;stepTDCombat(w,{},config);assert.equal(w.tdRuntime.attackDue[0].nextAttackDueGameMs,idle+interval,kind+' L'+level+' a late target gets no catch-up burst');
  }
  assert.ok(counts[0]<counts[1]&&counts[1]<counts[2],kind+' upgrades fire faster: '+counts.join('/'));
 }
});

test('continuous trap slow respects frost-slow resistance and is independent of the attack clock',async()=>{
 const base=await combatBase(),{w,tower,enemy}=bareCombatWorld(base,'trap',1,'frost-resistant');
 w.tdRuntime.attackDue[0].nextAttackDueGameMs=100000;
 stepTDCombat(w,{},config);
 assert.equal(enemy.hp,enemy.maxHp);
 const applied=w.tdRuntime.effects.find(e=>e.enemyId===enemy.id&&e.kind==='slow');assert.ok(applied);
 assert.equal(applied.magnitude,.25);
 assert.equal(applied.sourceTowerId,tower.id);
 assert.equal(w.tdRuntime.attackDue[0].nextAttackDueGameMs,100000);
});

test('upgrade keeps old attack stats until due, then completion precedes a tied shot using new stats',async()=>{
 const base=await combatBase(),{w,tower,enemy}=bareCombatWorld(base,'machinegun',1,'runner'),player=w.players[0],c=structuredClone(config),cell=w.map.buildable[0],levels=c.catalogs.towers.find(t=>t.kind==='machinegun').levels;levels[0].intervalGameMs=50;levels[1].intervalGameMs=75;
 tower.cell={...cell};tower.range=100;tower.intervalGameMs=50;enemy.position={x:cell.x+.5,y:cell.y+.5};enemy.hp=1000;enemy.maxHp=1000;w.gameMs=50;
 const due=w.gameMs+2000,task={id:'upgrade-shot-boundary',kind:'upgrade',targetCell:{...cell},targetId:tower.id,startedGameMs:w.gameMs,dueGameMs:due,mapId:w.map.id,phaseId:w.phaseId,escrow:{coins:45,ore:1,medkits:0},reservations:['upgrade-shot-boundary_cell','upgrade-shot-boundary_tower'],output:{resources:{coins:0,ore:0,medkits:0},xp:0,skillRanks:{}},tower:{kind:'machinegun',expectedLevel:1,targetLevel:2}};
 player.task=task;w.reservations=[{id:task.reservations[0],taskId:task.id,playerId:player.id,mapId:w.map.id,cell:{...cell},targetId:null},{id:task.reservations[1],taskId:task.id,playerId:player.id,mapId:w.map.id,cell:null,targetId:tower.id}];assert.equal(tower.level,1);assert.equal(tower.damage,c.catalogs.towers.find(t=>t.kind==='machinegun').levels[0].damage);
 w.gameMs=due-50;w.tdRuntime.attackDue[0].nextAttackDueGameMs=w.gameMs;stepTDCombat(w,{},c);
 const oldDamage=c.catalogs.towers.find(t=>t.kind==='machinegun').levels[0].damage;assert.equal(tower.level,1);assert.equal(enemy.hp,1000);assert.equal(w.tdRuntime.attackDue[0].nextAttackDueGameMs,due);
 w.gameMs=due;const handler=(world,owner,task)=>completeTDTowerTask(world,owner,task,c);assert.equal(stepFiniteTasks(w,{upgrade:handler}),true);
 assert.equal(tower.level,2);const newDamage=c.catalogs.towers.find(t=>t.kind==='machinegun').levels[1].damage;assert.equal(tower.damage,newDamage);stepTDCombat(w,{},c);
 assert.equal(enemy.hp,1000);
 assert.equal(w.tdRuntime.attackDue[0].nextAttackDueGameMs,due+75);
 const [firstShot,secondShot]=w.events.filter(e=>e.kind==='shot');
 assert.deepEqual([firstShot.gameMs,secondShot.gameMs],[due-50,due]);
 w.tdRuntime.attackDue[0].nextAttackDueGameMs=due+1000;
 w.gameMs=firstShot.shot.impactGameMs;stepTDCombat(w,{},c);
 assert.ok(Math.abs(enemy.hp-(1000-oldDamage))<1e-9);
 w.gameMs=secondShot.shot.impactGameMs;stepTDCombat(w,{},c);
 assert.ok(Math.abs(enemy.hp-(1000-oldDamage-newDamage))<1e-9);
});

test('burn uses elapsed overlap, includes final partial expiry, kills before movement, and projects no private source metadata',async()=>{
 for(const [fixture,expected,killed]of [[{hp:100,created:0,expires:3000},6,false],[{hp:100,created:0,expires:2750},5.5,false],[{hp:100,created:1000,expires:2750},3.5,false],[{hp:6,created:0,expires:3000},6,true]]){
  const w=await burningWorld(fixture),badSource=structuredClone(w);badSource.tdRuntime.effects[0].sourceTowerId='tower_missing';assert.throws(()=>validateWorld(badSource,config),/INVALID_WORLD/);const badRoot=structuredClone(w);badRoot.tdRuntime.privateSentinel='not-allowed';assert.throws(()=>validateWorld(badRoot,config),/INVALID_WORLD/);w.gameMs=3000;stepTDCombat(w,{},config);assert.equal(w.stats.damage,expected);assert.equal(w.stats.tdKilled,killed?1:0);assert.equal(w.stats.tdLeaked,0);assert.equal(w.enemySchedule[0].outcome,killed?'killed':'active');validateWorld(w,config);const frame=project(w,config,'td-private-test',1,w.lastObservedWallMs,[]),json=JSON.stringify(frame);assert.equal(json.includes('sourceTowerId'),false);assert.equal(json.includes('createdGameMs'),false);assert.equal(json.includes('lastIntegratedGameMs'),false);
 }
});

// The configured burn DPS of one fire source and the five-source expectation of the staggered-expiry test (the cap is five sources' worth).
const BURN=config.catalogs.towers.find(t=>t.kind==='fire').levels[0].effects.find(e=>e.kind==='burn').magnitude;
test('burn cap integrates raw source DPS over staggered expiry boundaries without dropping sources at admission',async()=>{
 const w=await burningWorld({hp:100,created:0,expires:50}),enemy=w.enemies[0],original=w.towers[0],extraCells=w.map.buildable.filter(cell=>cell.x!==original.cell.x||cell.y!==original.cell.y);
 const sources=Array.from({length:6},(_,i)=>{const id='tower_burn_'+i,cell=extraCells[i];assert.ok(cell);if(i>0)w.towers.push({...structuredClone(original),id,cell:{...cell}});return {id,cell};});
 w.tdRuntime.effects=sources.map((source,i)=>({enemyId:enemy.id,kind:'burn',effectKind:'burn',sourceTowerId:source.id,magnitude:BURN,createdGameMs:0,lastIntegratedGameMs:0,expiresGameMs:i===5?50:25}));
 enemy.effects=sources.map((_,i)=>({kind:'burn',magnitude:BURN,remainingGameMs:i===5?50:25}));w.tdRuntime.attackDue=sources.map(source=>({towerId:source.id,nextAttackDueGameMs:100000}));
 assert.equal(w.tdRuntime.effects.length,6);w.gameMs=50;stepTDCombat(w,{},config);
 assert.ok(Math.abs(w.stats.damage-(Math.min(config.combat.maxBurnDps,5*BURN)+BURN)*.025)<1e-12,'six sources hit the cap for 25ms, then the last source ticks alone');
 assert.ok(Math.abs(enemy.hp-(100-(Math.min(config.combat.maxBurnDps,5*BURN)+BURN)*.025))<1e-12);assert.equal(w.tdRuntime.effects.length,0);assert.equal(w.stats.tdKilled,0);
});


test('old capped burn mirrors restore once for active enemies and archived leaks',async()=>{
 const w=await burningWorld(),enemy=w.enemies[0],baseSource=w.tdRuntime.effects[0],baseTower=w.towers[0];
 const added=w.map.buildable.slice(1,4).map((cell,index)=>({...structuredClone(baseTower),id:'tower_old_fire_'+index,cell}));
 w.towers.push(...added);
 w.tdRuntime.attackDue.push(...added.map(({id:towerId})=>({towerId,nextAttackDueGameMs:100000})));
 w.tdRuntime.effects=w.towers.map(({id:sourceTowerId})=>({...baseSource,sourceTowerId,magnitude:10}));
 enemy.effects[0].magnitude=40;
 const leaked=structuredClone(w),leakedEnemy=leaked.enemies.pop();
 leaked.enemySchedule[0].outcome='leaked';
 leaked.stats.tdLeaked=1;
 leaked.leaks.push(leakedEnemy);
 leaked.tdRuntime.leakSettlements=[{enemyId:enemy.id,leakedAtGameMs:w.gameMs,
  effects:leaked.tdRuntime.effects.map(({enemyId,...source})=>source)}];
 leaked.tdRuntime.effects=[];
 const priorConfig={...config,combat:{...config.combat,maxBurnDps:50}};
 for(const [saved,group] of [[w,'enemies'],[leaked,'leaks']]){
  validateWorld(saved,priorConfig);
  const restored=restoreWorldInfo(saved,config);
  assert.equal(restored.upgraded,true);
  assert.equal(restored.world[group][0].effects[0].magnitude,35);
  assert.deepEqual(restored.world.tdRuntime,saved.tdRuntime);
  assert.deepEqual(restoreWorldInfo(restored.world,config),{world:restored.world,upgraded:false});
 }
});

test('effect expiry reapply uses retained runtime sources for burn and slow at the exact SQLite tick',async()=>{
 for(const [kind,towerKind,effectKind] of [['burn','fire','burn'],['slow','frost','frost-slow']]){
  const w=await tdWorld();w.phase='td-assault';w.phaseId='phase_expiry_reapply_'+kind;w.phaseStartedGameMs=w.gameMs;w.phaseDueGameMs=null;w.activityBypass=true;w.speed=1;beginTDAssault(w);shiftAssaultTime(w,1000);
  const towerConfig=config.catalogs.towers.find(x=>x.kind===towerKind),level=towerConfig.levels[0],scheduled=w.enemySchedule[0],route=w.map.routes.find(x=>x.id===scheduled.routeId),cell=[...w.map.buildable].sort((a,b)=>Math.hypot(a.x+.5-route.spawn.x-.5,a.y+.5-route.spawn.y-.5)-Math.hypot(b.x+.5-route.spawn.x-.5,b.y+.5-route.spawn.y-.5))[0],rangeDistance=Math.hypot(cell.x+.5-route.spawn.x-.5,cell.y+.5-route.spawn.y-.5);assert.ok(rangeDistance<=level.rangeCells,kind+' fixture tower must reach the route spawn after canonical movement');const next=level.upgradeCost&&level.upgradeDurationGameMs!==null?{level:2,cost:structuredClone(level.upgradeCost),durationGameMs:level.upgradeDurationGameMs,available:true,unavailableCode:null}:null,tower={id:'tower_expiry_reapply_'+kind,ownerId:w.players[0].id,kind:towerKind,cell:{...cell},level:1,range:level.rangeCells,damage:level.damage,intervalGameMs:level.intervalGameMs,constructionRemainingGameMs:null,upgradeRemainingGameMs:null,effects:structuredClone(level.effects),nextUpgrade:next};w.towers=[tower];
  const enemyDef=config.combat.enemies.find(x=>x.kind===scheduled.kind),base=w.gameMs,due=base+50,spec=level.effects.find(x=>x.kind===effectKind),oldMagnitude=kind==='burn'?2:spec.magnitude*(1-enemyDef.slowResistance);
  scheduled.outcome='active';w.enemies=[{id:scheduled.id,kind:scheduled.kind,position:{x:route.spawn.x+.5,y:route.spawn.y+.5},hp:10000,maxHp:10000,routeId:scheduled.routeId,damage:enemyDef.damage,speedCellsPerGameSecond:0,attackIntervalGameMs:enemyDef.intervalGameMs,attackRangeCells:enemyDef.range,resistances:[{kind:'ballistic-damage',reductionRatio:enemyDef.ballisticResistance},{kind:'frost-damage',reductionRatio:enemyDef.frostResistance},{kind:'frost-slow',reductionRatio:enemyDef.slowResistance}],routeProgress:0,targetId:null,effects:[{kind,magnitude:oldMagnitude,remainingGameMs:50}]}];
  w.tdRuntime.effects=[{enemyId:scheduled.id,kind,effectKind,sourceTowerId:tower.id,magnitude:oldMagnitude,createdGameMs:base-50,lastIntegratedGameMs:base,expiresGameMs:due}];w.tdRuntime.attackDue=[{towerId:tower.id,nextAttackDueGameMs:due+1000}];
  w.phaseStartedGameMs-=300;w.tdRuntime.assaultStartedGameMs=w.phaseStartedGameMs;w.tdRuntime.scheduleBaseGameMs=base;
  w.pendingShots=[{sourceId:tower.id,style:towerKind,towerLevel:1,damage:level.damage,firedGameMs:due-250,impactGameMs:due,targetIds:[scheduled.id]}];
  validateWorld(w,config);
  const refreshSpec=level.effects.find(x=>x.kind===effectKind),file=persistTDWorld(w);let wall=w.lastObservedWallMs,mono=0,store=new SQLiteStore(file),clock={wallNow:()=>wall,monotonicNow:()=>mono},engine=await createEngine({store,config,clock,testMode:true,domains:gameplayDomains()});
  try{await engine.advance(wall,mono);wall+=50;mono+=50;await engine.advance(wall,mono);assert.equal(engine.adminSnapshot().admin.lastErrorCode,null,kind);await engine.close();store.close();store=new SQLiteStore(file);const checkpoint=store.load().checkpoint.world;assert.equal(checkpoint.gameMs,due,kind+' close flush retains the exact expiry tick');const retained=checkpoint.tdRuntime.effects.filter(x=>x.enemyId===scheduled.id&&x.sourceTowerId===tower.id&&x.kind===kind);assert.equal(retained.length,1,kind+' has one canonical private source after exact-expiry refresh');assert.equal(retained[0].createdGameMs,due);assert.equal(retained[0].lastIntegratedGameMs,due);assert.equal(retained[0].expiresGameMs,due+refreshSpec.durationGameMs);assert.equal(checkpoint.enemies.find(x=>x.id===scheduled.id).effects.length,1);assert.equal(checkpoint.enemies.find(x=>x.id===scheduled.id).effects[0].kind,kind);assert.ok(checkpoint.events.some(x=>x.kind==='hit'&&x.sourceId===tower.id&&x.gameMs===due));if(kind==='burn')assert.ok(Math.abs(checkpoint.stats.damage-(level.damage+.1))<1e-9,'the old source contributes its final 50 ms (.1 HP) before the direct shot');store.close();store=new SQLiteStore(file);engine=await createEngine({store,config,clock,testMode:true,domains:gameplayDomains()});assert.equal(engine.adminSnapshot().admin.lastErrorCode,null,kind+' restore');const reopened=store.load().checkpoint.world;assert.deepEqual(reopened.tdRuntime.effects.filter(x=>x.enemyId===scheduled.id&&x.sourceTowerId===tower.id&&x.kind===kind),retained);assert.equal(reopened.enemies.find(x=>x.id===scheduled.id).effects.length,1);}finally{await engine.close();store.close();}
 }
});

test('exact-expiry source is pruned before finish leak while other live effects remain archived across restart',async()=>{
 const w=await tdWorld();w.phase='td-assault';w.phaseId='phase_expiry_leak';w.phaseStartedGameMs=w.gameMs;w.phaseDueGameMs=null;w.activityBypass=true;w.speed=1;beginTDAssault(w);shiftAssaultTime(w,1000);
 const scheduled=w.enemySchedule[0],route=w.map.routes.find(x=>x.id===scheduled.routeId),enemyDef=config.combat.enemies.find(x=>x.kind===scheduled.kind),fireDef=config.catalogs.towers.find(x=>x.kind==='fire').levels[0],slowDef=config.catalogs.towers.find(x=>x.kind==='frost').levels[0],cells=w.map.buildable.slice(0,2),upgrade=(definition)=>definition.upgradeCost&&definition.upgradeDurationGameMs!==null?{level:2,cost:structuredClone(definition.upgradeCost),durationGameMs:definition.upgradeDurationGameMs,available:true,unavailableCode:null}:null,fire={id:'tower_leak_expired_burn',ownerId:w.players[0].id,kind:'fire',cell:{...cells[0]},level:1,range:fireDef.rangeCells,damage:fireDef.damage,intervalGameMs:fireDef.intervalGameMs,constructionRemainingGameMs:null,upgradeRemainingGameMs:null,effects:structuredClone(fireDef.effects),nextUpgrade:upgrade(fireDef)},frost={id:'tower_leak_live_slow',ownerId:w.players[0].id,kind:'frost',cell:{...cells[1]},level:1,range:slowDef.rangeCells,damage:slowDef.damage,intervalGameMs:slowDef.intervalGameMs,constructionRemainingGameMs:null,upgradeRemainingGameMs:null,effects:structuredClone(slowDef.effects),nextUpgrade:upgrade(slowDef)};w.towers=[fire,frost];
 const base=w.gameMs,due=base+50;scheduled.outcome='active';const slowSpec=slowDef.effects.find(x=>x.kind==='frost-slow'),slowMagnitude=slowSpec.magnitude*(1-enemyDef.slowResistance);w.enemies=[{id:scheduled.id,kind:scheduled.kind,position:{x:route.spawn.x+.5,y:route.spawn.y+.5},hp:100,maxHp:100,routeId:route.id,damage:enemyDef.damage,speedCellsPerGameSecond:enemyDef.speed,attackIntervalGameMs:enemyDef.intervalGameMs,attackRangeCells:enemyDef.range,resistances:[{kind:'ballistic-damage',reductionRatio:enemyDef.ballisticResistance},{kind:'frost-damage',reductionRatio:enemyDef.frostResistance},{kind:'frost-slow',reductionRatio:enemyDef.slowResistance}],routeProgress:1,targetId:null,effects:[{kind:'burn',magnitude:2,remainingGameMs:50},{kind:'slow',magnitude:slowMagnitude,remainingGameMs:500}]}];w.tdRuntime.effects=[{enemyId:scheduled.id,kind:'burn',effectKind:'burn',sourceTowerId:fire.id,magnitude:2,createdGameMs:base-50,lastIntegratedGameMs:base,expiresGameMs:due},{enemyId:scheduled.id,kind:'slow',effectKind:'frost-slow',sourceTowerId:frost.id,magnitude:slowMagnitude,createdGameMs:base,lastIntegratedGameMs:base,expiresGameMs:base+500}];w.tdRuntime.attackDue=[{towerId:fire.id,nextAttackDueGameMs:due+5000},{towerId:frost.id,nextAttackDueGameMs:due+5000}];validateWorld(w,config);
 const file=persistTDWorld(w);let wall=w.lastObservedWallMs,mono=0,store=new SQLiteStore(file),clock={wallNow:()=>wall,monotonicNow:()=>mono},engine=await createEngine({store,config,clock,testMode:true,domains:gameplayDomains()});
 try{await engine.advance(wall,mono);wall+=50;mono+=50;await engine.advance(wall,mono);const live=engine.publicSnapshot(),admin=engine.adminSnapshot();assert.equal(admin.admin.lastErrorCode,null);assert.equal(live.gameMs,due);assert.equal(live.stats.tdLeaked,1);let checkpoint=store.load().checkpoint.world;assert.equal(checkpoint.enemySchedule.find(x=>x.id===scheduled.id).outcome,'leaked');assert.ok(Math.abs(checkpoint.leaks.find(x=>x.id===scheduled.id).hp-99.9)<1e-9);const archived=checkpoint.tdRuntime.leakSettlements.find(x=>x.enemyId===scheduled.id);assert.ok(archived);assert.equal(archived.leakedAtGameMs,due);assert.deepEqual(archived.effects.map(x=>({kind:x.kind,sourceTowerId:x.sourceTowerId})),[{kind:'slow',sourceTowerId:frost.id}]);assert.deepEqual(checkpoint.leaks.find(x=>x.id===scheduled.id).effects,[{kind:'slow',magnitude:slowMagnitude,remainingGameMs:450}]);assert.equal(checkpoint.tdRuntime.effects.some(x=>x.enemyId===scheduled.id),false);await engine.close();store.close();store=new SQLiteStore(file);engine=await createEngine({store,config,clock,testMode:true,domains:gameplayDomains()});assert.equal(engine.adminSnapshot().admin.lastErrorCode,null);checkpoint=store.load().checkpoint.world;const snapshot=structuredClone(checkpoint.tdRuntime.leakSettlements.find(x=>x.enemyId===scheduled.id));assert.deepEqual(snapshot.effects.map(x=>x.sourceTowerId),[frost.id]);await engine.close();store.close();store=new SQLiteStore(file);engine=await createEngine({store,config,clock,testMode:true,domains:gameplayDomains()});assert.deepEqual(store.load().checkpoint.world.tdRuntime.leakSettlements.find(x=>x.enemyId===scheduled.id),snapshot);assert.equal(engine.adminSnapshot().admin.lastErrorCode,null);}finally{await engine.close();store.close();}
});

test('actual fire shots refresh one source and aggregate independent sources before applying the configured burn cap',async()=>{
 const w=await combatBase(2),fire=config.catalogs.towers.find(t=>t.kind==='fire').levels[0],enemyConfig=config.combat.enemies[0],route=w.map.routes[0];route.cells=Array.from({length:7},(_,x)=>({x,y:0}));route.spawn={x:0,y:0};route.finish={x:6,y:0};
 const enemy={id:'enemy_burn_shot',kind:enemyConfig.kind,position:{x:3.5,y:.5},hp:1000,maxHp:1000,routeId:route.id,damage:enemyConfig.damage,speedCellsPerGameSecond:0,attackIntervalGameMs:enemyConfig.intervalGameMs,attackRangeCells:enemyConfig.range,resistances:[{kind:'ballistic-damage',reductionRatio:0},{kind:'frost-damage',reductionRatio:0},{kind:'frost-slow',reductionRatio:0}],routeProgress:.5,targetId:null,effects:[]};w.enemySchedule=[{id:enemy.id,kind:enemy.kind,routeId:route.id,dueGameMs:0,outcome:'active'}];w.enemies=[enemy];
 const towers=Array.from({length:6},(_,i)=>({id:'tower_actual_burn_'+i,ownerId:w.players[i%2].id,kind:'fire',cell:{x:3,y:i%2},level:1,range:10,damage:fire.damage,intervalGameMs:fire.intervalGameMs,constructionRemainingGameMs:null,upgradeRemainingGameMs:null,effects:structuredClone(fire.effects),nextUpgrade:null}));w.towers=towers;w.tdRuntime.attackDue=towers.map(t=>({towerId:t.id,nextAttackDueGameMs:50}));w.map.routes=[route];w.gameMs=50;stepTDCombat(w,{},config);
 assert.equal(w.tdRuntime.effects.length,0);assert.equal(w.events.filter(e=>e.kind==='shot').length,6);
 landTowerShot(w,config);const impact=w.gameMs;
 assert.equal(w.tdRuntime.effects.filter(e=>e.kind==='burn').length,6);
 assert.ok(w.tdRuntime.effects.every(e=>e.magnitude===BURN&&e.createdGameMs===impact&&e.expiresGameMs===impact+3000));
 w.gameMs=impact+50;stepTDCombat(w,{},config);assert.ok(Math.abs(w.stats.damage-(fire.damage*6+config.combat.maxBurnDps*.05))<1e-9,'actual six-source shots integrate at the configured aggregate cap');for(const owner of w.players)assert.ok(Math.abs(w.waveContributions.tdDamage[owner.id]-(fire.damage*3+config.combat.maxBurnDps*.025))<1e-9,'capped burn is split by active tower source weight and owner');
 const single=structuredClone(w);single.towers=[single.towers[0]];single.tdRuntime.attackDue=[{towerId:single.towers[0].id,nextAttackDueGameMs:1450}];single.tdRuntime.effects=single.tdRuntime.effects.filter(e=>e.sourceTowerId===single.towers[0].id);single.enemies[0].hp=1000;single.stats.damage=0;single.gameMs=1450;stepTDCombat(single,{},config);landTowerShot(single,config);const refreshed=single.tdRuntime.effects.find(e=>e.kind==='burn');assert.equal(single.tdRuntime.effects.filter(e=>e.kind==='burn').length,1);assert.equal(refreshed.createdGameMs,single.gameMs);assert.equal(refreshed.lastIntegratedGameMs,single.gameMs);assert.equal(refreshed.expiresGameMs,single.gameMs+3000);
});

test('a projectile landing at the exact finish boundary kills before leak settlement',async()=>{
 const w=await combatBase(),route=w.map.routes[0],kind=config.combat.enemies[0],towerDef=config.catalogs.towers.find(t=>t.kind==='machinegun').levels[0];route.cells=Array.from({length:7},(_,x)=>({x,y:0}));route.spawn={x:0,y:0};route.finish={x:6,y:0};
 const enemy={id:'enemy-finish-tie',kind:kind.kind,position:{x:6.5,y:.5},hp:1,maxHp:100,routeId:route.id,damage:kind.damage,speedCellsPerGameSecond:0,attackIntervalGameMs:kind.intervalGameMs,attackRangeCells:kind.range,resistances:[{kind:'ballistic-damage',reductionRatio:0},{kind:'frost-damage',reductionRatio:0},{kind:'frost-slow',reductionRatio:0}],routeProgress:.99,targetId:null,effects:[]};w.enemySchedule=[{id:enemy.id,kind:enemy.kind,routeId:route.id,dueGameMs:0,outcome:'active'}];w.enemies=[enemy];const tower={id:'tower-finish-tie',ownerId:w.players[0].id,kind:'machinegun',cell:{x:5,y:0},level:1,range:towerDef.rangeCells,damage:towerDef.damage,intervalGameMs:towerDef.intervalGameMs,constructionRemainingGameMs:null,upgradeRemainingGameMs:null,effects:structuredClone(towerDef.effects),nextUpgrade:null};w.towers=[tower];w.tdRuntime.attackDue=[{towerId:tower.id,nextAttackDueGameMs:0}];w.gameMs=50;stepTDCombat(w,{},config);
 assert.equal(enemy.hp,1);enemy.routeProgress=1;landTowerShot(w,config);
 assert.equal(w.stats.tdKilled,1);assert.equal(w.stats.tdLeaked,0);assert.equal(w.enemySchedule[0].outcome,'killed');assert.equal(w.enemies.length,0);assert.equal(w.leaks.length,0);assert.ok(w.events.some(event=>event.kind==='kill'&&event.targetId===enemy.id));
});

test('fire targets highest normalized progress with code-unit ties and hits the splash boundary once',async()=>{
 const w=await tdWorld();w.phase='td-assault';w.phaseId='phase_targeting';w.phaseStartedGameMs=w.gameMs;w.phaseDueGameMs=null;beginTDAssault(w);
 const c=structuredClone(config),fire=c.catalogs.towers.find(t=>t.kind==='fire'),level=fire.levels[0];level.rangeCells=1;const route={id:'route_test',cells:Array.from({length:7},(_,x)=>({x,y:0})),spawn:{x:0,y:0},finish:{x:6,y:0}};w.map.routes=[route];const tower={id:'tower_test',ownerId:w.players[0].id,kind:'fire',cell:{x:3,y:0},level:1,range:1,damage:level.damage,intervalGameMs:level.intervalGameMs,constructionRemainingGameMs:null,upgradeRemainingGameMs:null,effects:structuredClone(level.effects),nextUpgrade:null};w.towers=[tower];w.tdRuntime.attackDue=[{towerId:tower.id,nextAttackDueGameMs:0}];w.tdRuntime.effects=[];
 const specs=[['enemy-low',1/6,100],['enemy-b',3/6,100],['enemy-a',3/6,100],['enemy-edge',4.25/6,100],['enemy-outside',4.251/6,100]],definition=c.combat.enemies.find(e=>e.kind==='runner');w.enemySchedule=specs.map(([id,_progress],i)=>({id,kind:'runner',routeId:route.id,dueGameMs:0,outcome:'active'}));w.enemies=specs.map(([id,routeProgress,hp])=>({id,kind:'runner',position:{x:0.5,y:0.5},hp,maxHp:hp,routeId:route.id,damage:definition.damage,speedCellsPerGameSecond:0,attackIntervalGameMs:definition.intervalGameMs,attackRangeCells:definition.range,resistances:[{kind:'ballistic-damage',reductionRatio:0},{kind:'frost-damage',reductionRatio:0},{kind:'frost-slow',reductionRatio:0}],routeProgress,targetId:null,effects:[]}));w.gameMs=50;
 stepTDCombat(w,{},c);landTowerShot(w,c);const hp=Object.fromEntries(w.enemies.map(e=>[e.id,e.hp]));assert.equal(hp['enemy-a'],100-level.damage);assert.equal(hp['enemy-b'],100-level.damage);assert.equal(hp['enemy-edge'],100-level.damage);assert.equal(hp['enemy-outside'],100);assert.equal(hp['enemy-low'],100);assert.equal(w.events.find(e=>e.kind==='shot').targetId,'enemy-a');assert.equal(w.tdRuntime.attackDue[0].nextAttackDueGameMs,1450);
});

test('target selection uses normalized progress across unequal route lengths',async()=>{
 const w=await combatBase(),c=structuredClone(config),fire=c.catalogs.towers.find(t=>t.kind==='fire').levels[0];fire.rangeCells=20;const long={id:'route_long',cells:Array.from({length:21},(_,x)=>({x,y:0})),spawn:{x:0,y:0},finish:{x:20,y:0}},short={id:'route_short',cells:Array.from({length:7},(_,x)=>({x,y:2})),spawn:{x:0,y:2},finish:{x:6,y:2}};w.map.routes=[long,short];const tower={id:'tower_unequal_routes',ownerId:w.players[0].id,kind:'fire',cell:{x:3,y:1},level:1,range:20,damage:fire.damage,intervalGameMs:fire.intervalGameMs,constructionRemainingGameMs:null,upgradeRemainingGameMs:null,effects:structuredClone(fire.effects),nextUpgrade:null};w.towers=[tower];w.tdRuntime.attackDue=[{towerId:tower.id,nextAttackDueGameMs:0}];w.tdRuntime.effects=[];const definition=c.combat.enemies.find(e=>e.kind==='runner'),makeEnemy=(id,route,progress)=>({id,kind:'runner',position:{x:3.5,y:id==='enemy-long'?1.5:1.6},hp:1000,maxHp:1000,routeId:route.id,damage:definition.damage,speedCellsPerGameSecond:0,attackIntervalGameMs:definition.intervalGameMs,attackRangeCells:definition.range,resistances:[{kind:'ballistic-damage',reductionRatio:0},{kind:'frost-damage',reductionRatio:0},{kind:'frost-slow',reductionRatio:0}],routeProgress:progress,targetId:null,effects:[]});w.enemies=[makeEnemy('enemy-long',long,.5),makeEnemy('enemy-short',short,.9)];w.enemySchedule=w.enemies.map(e=>({id:e.id,kind:e.kind,routeId:e.routeId,dueGameMs:0,outcome:'active'}));w.gameMs=50;stepTDCombat(w,{},c);assert.equal(w.events.find(e=>e.kind==='shot').targetId,'enemy-short');assert.ok(.5*(long.cells.length-1)>.9*(short.cells.length-1),'the absolute-distance ordering would pick the long route enemy instead');
});

test('slow resistance, strongest-effect selection, configured cap, and exact expiry drive movement',async()=>{
 const w=await tdWorld(1,2),player=w.players[0],route=w.map.routes[0];w.phase='td-assault';w.phaseId='phase_td_slow_assault';w.phaseStartedGameMs=w.gameMs;w.phaseDueGameMs=null;beginTDAssault(w);
 const frost=config.catalogs.towers.find(t=>t.kind==='frost').levels[0],trap=config.catalogs.towers.find(t=>t.kind==='trap').levels[0],def=config.combat.enemies.find(e=>e.kind==='frost-resistant'),spawn={x:route.spawn.x+.5,y:route.spawn.y+.5};
 const eligible=w.map.buildable.filter(c=>Math.hypot(c.x+.5-spawn.x,c.y+.5-spawn.y)<=frost.rangeCells-.25);assert.ok(eligible.length>=3);const cells=eligible.slice(0,3),makeTower=(kind,level,id,cell)=>{const cfg=config.catalogs.towers.find(t=>t.kind===kind),lv=cfg.levels[level-1];return {id,ownerId:player.id,kind,cell:{...cell},level,range:lv.rangeCells,damage:lv.damage,intervalGameMs:lv.intervalGameMs,constructionRemainingGameMs:null,upgradeRemainingGameMs:null,effects:structuredClone(lv.effects),nextUpgrade:null};};
 const towers=[makeTower('frost',1,'tower_frost_slow',cells[0]),makeTower('frost',1,'tower_slow_strong',cells[1]),makeTower('frost',1,'tower_slow_weak',cells[2])];w.towers=towers;w.tdRuntime.attackDue=towers.map(t=>({towerId:t.id,nextAttackDueGameMs:t.id==='tower_frost_slow'?50:100000}));
 const id='enemy_frost_slow',entry={id,kind:'frost-resistant',routeId:route.id,dueOffsetGameMs:0};w.tdRuntime.schedule=[entry];w.tdRuntime.scheduleIdentity=tdScheduleIdentity(w.tdRuntime.schedule);w.enemySchedule=[{id,kind:'frost-resistant',routeId:route.id,dueGameMs:w.tdRuntime.assaultStartedGameMs,outcome:'active'}];w.enemies=[{id,kind:'frost-resistant',position:spawn,hp:def.hp,maxHp:def.hp,routeId:route.id,damage:def.damage,speedCellsPerGameSecond:def.speed,attackIntervalGameMs:def.intervalGameMs,attackRangeCells:def.range,resistances:[{kind:'ballistic-damage',reductionRatio:def.ballisticResistance},{kind:'frost-damage',reductionRatio:def.frostResistance},{kind:'frost-slow',reductionRatio:def.slowResistance}],routeProgress:0,targetId:null,effects:[]}];
 w.tdRuntime.effects=[{enemyId:id,kind:'slow',effectKind:'snare',sourceTowerId:towers[1].id,magnitude:.9,createdGameMs:0,lastIntegratedGameMs:0,expiresGameMs:100},{enemyId:id,kind:'slow',effectKind:'snare',sourceTowerId:towers[2].id,magnitude:.1,createdGameMs:0,lastIntegratedGameMs:0,expiresGameMs:500}];w.enemies[0].effects=[{kind:'slow',magnitude:.9,remainingGameMs:100},{kind:'slow',magnitude:.1,remainingGameMs:500}];
 const segments=route.cells.length-1;w.gameMs=50;stepTDCombat(w,{},config);assert.ok(Math.abs(w.enemies[0].routeProgress*segments-def.speed*.4*.05)<1e-12);assert.equal(w.tdRuntime.effects.some(e=>e.sourceTowerId===towers[0].id),false);
 const before=w.enemies[0].routeProgress;w.gameMs=100;stepTDCombat(w,{},config);assert.ok(Math.abs((w.enemies[0].routeProgress-before)*segments-def.speed*.9*.05)<1e-12);assert.equal(w.tdRuntime.effects.some(e=>e.sourceTowerId===towers[1].id),false);assert.ok(w.tdRuntime.effects.some(e=>e.sourceTowerId===towers[2].id));
 landTowerShot(w,config);
 const frostEffect=w.tdRuntime.effects.find(e=>e.sourceTowerId===towers[0].id);assert.equal(frostEffect.magnitude,.15);assert.equal(frostEffect.expiresGameMs,w.gameMs+2000);
 const afterImpact=w.enemies[0].routeProgress;w.gameMs+=50;stepTDCombat(w,{},config);assert.ok(Math.abs((w.enemies[0].routeProgress-afterImpact)*segments-def.speed*.85*.05)<1e-12);
});

test('raw catalog cooldown deadlines survive validated SQLite restore and fire only on the first 50ms ceiling tick',async()=>{
 const cases=[['machinegun',2,225],['fire',2,1260],['fire',3,1134],['frost',3,162]];
 for(const [kind,levelNumber,interval]of cases){
  const w=await tdWorld();w.phase='td-assault';w.phaseId='phase_raw_due_'+kind+'_'+levelNumber;w.phaseStartedGameMs=w.gameMs;w.phaseDueGameMs=null;w.speed=1;w.activityBypass=true;beginTDAssault(w);const baseGameMs=w.gameMs,due=baseGameMs+interval,firstShotGameMs=baseGameMs+Math.ceil(interval/50)*50;
  const scheduled=w.enemySchedule[0],enemyDef=config.combat.enemies.find(e=>e.kind===scheduled.kind),route=w.map.routes.find(r=>r.id===scheduled.routeId),catalog=config.catalogs.towers.find(t=>t.kind===kind),level=catalog.levels[levelNumber-1],cell=[...w.map.buildable].filter(cell=>Math.hypot(cell.x+.5-route.spawn.x-.5,cell.y+.5-route.spawn.y-.5)<=level.rangeCells).sort((a,b)=>Math.hypot(a.x+.5-route.spawn.x-.5,a.y+.5-route.spawn.y-.5)-Math.hypot(b.x+.5-route.spawn.x-.5,b.y+.5-route.spawn.y-.5))[0],tower={id:'tower_raw_due_'+kind+'_'+levelNumber,ownerId:w.players[0].id,kind,cell:{...cell},level:levelNumber,range:level.rangeCells,damage:level.damage,intervalGameMs:interval,constructionRemainingGameMs:null,upgradeRemainingGameMs:null,effects:structuredClone(level.effects),nextUpgrade:null};scheduled.outcome='active';w.enemies=[{id:scheduled.id,kind:scheduled.kind,position:{x:route.spawn.x+.5,y:route.spawn.y+.5},hp:1e9,maxHp:1e9,routeId:route.id,damage:enemyDef.damage,speedCellsPerGameSecond:0,attackIntervalGameMs:enemyDef.intervalGameMs,attackRangeCells:enemyDef.range,resistances:[{kind:'ballistic-damage',reductionRatio:enemyDef.ballisticResistance},{kind:'frost-damage',reductionRatio:enemyDef.frostResistance},{kind:'frost-slow',reductionRatio:enemyDef.slowResistance}],routeProgress:0,targetId:null,effects:[]}];w.towers=[tower];w.tdRuntime.attackDue=[{towerId:tower.id,nextAttackDueGameMs:due}];validateWorld(w,config);
  const file=persistTDWorld(w);let wall=w.lastObservedWallMs,mono=0,store=new SQLiteStore(file),engine=await createEngine({store,config,clock:{wallNow:()=>wall,monotonicNow:()=>mono},testMode:true,domains:gameplayDomains()}),targetElapsed=firstShotGameMs-baseGameMs;
  try{await engine.advance(wall,mono);assert.equal(engine.publicSnapshot().speed,1);for(let elapsed=50;elapsed<targetElapsed;elapsed+=50){wall+=50;mono+=50;await engine.advance(wall,mono);assert.equal(engine.publicSnapshot().events.filter(e=>e.kind==='shot'&&e.sourceId===tower.id).length,0,kind+' L'+levelNumber+' must not fire before raw deadline');}await engine.close();store.close();store=new SQLiteStore(file);const preDue=store.load().checkpoint.world;assert.equal(preDue.gameMs,firstShotGameMs-50);assert.equal(preDue.tdRuntime.attackDue[0].nextAttackDueGameMs,due);assert.equal(preDue.events.filter(e=>e.kind==='shot'&&e.sourceId===tower.id).length,0,kind+' L'+levelNumber+' durable pre-due checkpoint must contain no shot');engine=await createEngine({store,config,clock:{wallNow:()=>wall,monotonicNow:()=>mono},testMode:true,domains:gameplayDomains()});await engine.advance(wall,mono);assert.equal(store.load().checkpoint.world.tdRuntime.attackDue[0].nextAttackDueGameMs,due);assert.equal(engine.publicSnapshot().events.filter(e=>e.kind==='shot'&&e.sourceId===tower.id).length,0);wall+=50;mono+=50;await engine.advance(wall,mono);const resumedAdmin=engine.adminSnapshot();await engine.close();store=new SQLiteStore(file);const after=store.load().checkpoint.world;assert.equal(after.gameMs,firstShotGameMs,JSON.stringify({kind,levelNumber,baseGameMs,due,firstShotGameMs,wall,mono,liveGameMs:resumedAdmin.gameMs,livePaused:resumedAdmin.paused,livePauseReasons:resumedAdmin.pauseReasons,storageReady:resumedAdmin.admin.storageReady,lastErrorCode:resumedAdmin.admin.lastErrorCode,durableBefore:preDue.gameMs,liveShotEvents:resumedAdmin.events.filter(e=>e.kind==='shot'&&e.sourceId===tower.id).map(e=>e.gameMs),cell,range:level.rangeCells}));assert.deepEqual(after.events.filter(e=>e.kind==='shot'&&e.sourceId===tower.id).map(e=>e.gameMs),[firstShotGameMs]);assert.equal(after.tdRuntime.attackDue[0].nextAttackDueGameMs,due+interval,'8.4 C-4: the next deadline carries the step remainder');assert.equal(engine.adminSnapshot().admin.lastErrorCode,null);}finally{await engine.close();store.close();}
 }
});
test('TD schedule and typed tower task references reject forged identities and reservations',async()=>{
 const valid=await burningWorld(),enemy=valid.enemies[0];validateWorld(valid,config);
 const ghost=structuredClone(valid);ghost.enemies=[];assert.throws(()=>validateWorld(ghost,config),/INVALID_WORLD/);
 const terminal=structuredClone(valid);terminal.enemySchedule.find(s=>s.id===enemy.id).outcome='killed';assert.throws(()=>validateWorld(terminal,config),/INVALID_WORLD/);
 const unknown=structuredClone(valid);unknown.enemies[0].id='enemy_unknown';unknown.tdRuntime.effects=[];unknown.enemies[0].effects=[];assert.throws(()=>validateWorld(unknown,config),/INVALID_WORLD/);
 const wrongKind=structuredClone(valid);wrongKind.enemies[0].kind=wrongKind.enemies[0].kind==='runner'?'fighter':'runner';wrongKind.tdRuntime.effects=[];wrongKind.enemies[0].effects=[];assert.throws(()=>validateWorld(wrongKind,config),/INVALID_WORLD/);
 const build=await tdWorld(2),[builder,upgrader]=build.players,cell=build.map.routes[0].cells[2];assert.equal(tdPlayerCommand(build,builder,{type:'build-tower',kind:'spikes',cell:{...cell}},'typed-build',config).ok,true);validateWorld(build,config);
 const wrongLevel=structuredClone(build);wrongLevel.players[0].task.tower.targetLevel=2;assert.throws(()=>validateWorld(wrongLevel,config),/INVALID_WORLD/);
 const missingCell=structuredClone(build);missingCell.reservations=[];assert.throws(()=>validateWorld(missingCell,config),/INVALID_WORLD/);
 build.gameMs=builder.task.dueGameMs;assert.equal(stepFiniteTasks(build,{build:(w,p,t)=>completeTDTowerTask(w,p,t,config)}),true);assert.equal(tdPlayerCommand(build,upgrader,{type:'upgrade-tower',cell:{...cell}},'typed-upgrade',config).ok,true);validateWorld(build,config);
 const wrongExpected=structuredClone(build);wrongExpected.players.find(p=>p.id===upgrader.id).task.tower.expectedLevel=2;assert.throws(()=>validateWorld(wrongExpected,config),/INVALID_WORLD/);
 const missingTarget=structuredClone(build);missingTarget.reservations=missingTarget.reservations.filter(r=>r.targetId===null);assert.throws(()=>validateWorld(missingTarget,config),/INVALID_WORLD/);
});

test('effect source tuples are unique while independent sources and projected summaries remain valid',async()=>{
 const base=await burningWorld(),duplicate=structuredClone(base),effect=duplicate.tdRuntime.effects[0];duplicate.tdRuntime.effects.push({...effect});duplicate.enemies[0].effects=summarizeTDEffects(duplicate.tdRuntime.effects,duplicate.gameMs,config);assert.deepEqual(duplicate.enemies[0].effects,[{kind:'burn',magnitude:4,remainingGameMs:3000}]);assert.throws(()=>validateWorld(duplicate,config),/INVALID_WORLD/);
 const slow=structuredClone(base);slow.tdRuntime.effects[0].kind='slow';slow.tdRuntime.effects[0].effectKind='snare';slow.tdRuntime.effects[0].magnitude=.3;slow.enemies[0].effects=summarizeTDEffects(slow.tdRuntime.effects,slow.gameMs,config);const duplicateSlow=structuredClone(slow);duplicateSlow.tdRuntime.effects.push({...duplicateSlow.tdRuntime.effects[0]});duplicateSlow.enemies[0].effects=summarizeTDEffects(duplicateSlow.tdRuntime.effects,duplicateSlow.gameMs,config);assert.deepEqual(duplicateSlow.enemies[0].effects,[{kind:'slow',magnitude:.3,remainingGameMs:3000}]);assert.throws(()=>validateWorld(duplicateSlow,config),/INVALID_WORLD/);
 const second=structuredClone(base),tower=second.towers[0],other={...structuredClone(tower),id:'tower_second_source',cell:{...second.map.buildable.find(c=>c.x!==tower.cell.x||c.y!==tower.cell.y)}};second.towers.push(other);second.tdRuntime.attackDue.push({towerId:other.id,nextAttackDueGameMs:100000});second.tdRuntime.effects.push({...second.tdRuntime.effects[0],sourceTowerId:other.id});second.enemies[0].effects=[{kind:'burn',magnitude:4,remainingGameMs:3000}];validateWorld(second,config);
});

test('slow effect summary keeps exact decimal magnitudes valid for configured and SQLite validation',async()=>{
 const w=await burningWorld(),source=w.tdRuntime.effects[0];source.kind='slow';source.effectKind='snare';source.magnitude=.3;w.enemies[0].effects=[{kind:'slow',magnitude:.3,remainingGameMs:3000}];
 assert.deepEqual(summarizeTDEffects([source],w.gameMs,config),[{kind:'slow',magnitude:.3,remainingGameMs:3000}]);validateWorld(w,config);validateWorld(w);const file=persistTDWorld(w),store=new SQLiteStore(file);try{assert.equal(store.load().checkpoint.world.tdRuntime.effects[0].magnitude,.3);}finally{store.close();}
});

test('zero-cap effect summaries commit and reopen without weakening configured positive-source validation',async()=>{
 const cases=[['burn',c=>{c.combat.maxBurnDps=0}],['slow',c=>{c.combat.maxSlow=0}],['slow',c=>{c.combat.minimumSpeedRatio=1}]];
 for(const [kind,configure]of cases){const w=await burningWorld(),source=w.tdRuntime.effects[0],c=structuredClone(config);configure(c);source.kind=kind;source.effectKind=kind==='burn'?'burn':'snare';w.enemies[0].effects=[];assert.deepEqual(summarizeTDEffects([source],w.gameMs,c),[]);validateWorld(w,c);validateWorld(w);const file=persistTDWorld(w);let store=new SQLiteStore(file),engine=await createEngine({store,config:c,clock:{wallNow:()=>w.lastObservedWallMs,monotonicNow:()=>0},testMode:true,domains:gameplayDomains()});try{assert.equal(engine.adminSnapshot().admin.lastErrorCode,null);await engine.close();store=new SQLiteStore(file);engine=await createEngine({store,config:c,clock:{wallNow:()=>w.lastObservedWallMs,monotonicNow:()=>0},testMode:true,domains:gameplayDomains()});assert.equal(engine.adminSnapshot().admin.lastErrorCode,null);assert.deepEqual(store.load().checkpoint.world.enemies[0].effects,[]);}finally{await engine.close();store.close();}}
 const positive=await burningWorld();positive.enemies[0].effects=[];assert.throws(()=>validateWorld(positive,config),/INVALID_WORLD/);
});

test('no-runtime hero-defense enemy with nullable route id retains baseline validation',async()=>{
 const w=await tdWorld();w.phase='hero-defense';w.map=structuredClone(w.homeMap);w.phaseStartedGameMs=w.gameMs;w.phaseDueGameMs=null;delete w.tdRuntime;delete w.tdBaseline;w.enemySchedule=[];w.towers=[];for(const player of w.players){player.deployedMapId=w.map.id;player.position={x:w.map.entryCells[0].x+.5,y:w.map.entryCells[0].y+.5};player.anchor={...w.map.entryCells[0]};}
 const definition=config.combat.enemies.find(enemy=>enemy.kind==='runner');w.enemies=[{id:'enemy_legacy_hd_route_null',kind:'runner',position:{x:1.5,y:1.5},hp:definition.hp,maxHp:definition.hp,routeId:null,damage:definition.damage,speedCellsPerGameSecond:definition.speed,attackIntervalGameMs:definition.intervalGameMs,attackRangeCells:definition.range,resistances:[{kind:'ballistic-damage',reductionRatio:definition.ballisticResistance},{kind:'frost-damage',reductionRatio:definition.frostResistance},{kind:'frost-slow',reductionRatio:definition.slowResistance}],routeProgress:null,targetId:null,effects:[]}];validateWorld(w,config);
});

test('large active and leaked effect-source sets persist while public summaries stay bounded',async()=>{
 const c=structuredClone(config);c.difficulty.baseBudget=12;c.limits.maxEnemies=12;for(const enemy of c.combat.enemies)enemy.threatCost=1;
 const activeWorld=await tdWorld(1,3);activeWorld.phase='td-assault';activeWorld.phaseId='phase_large_active';activeWorld.phaseStartedGameMs=activeWorld.gameMs;activeWorld.phaseDueGameMs=null;activeWorld.tdRuntime=createTDRuntime(activeWorld,c);beginTDAssault(activeWorld);fixtureBaseline(activeWorld);const activeCells=activeWorld.map.buildable;assert.ok(activeCells.length>=600);const towerCatalog=c.catalogs.towers.find(t=>t.kind==='machinegun'),level=towerCatalog.levels[0];activeWorld.towers=activeCells.slice(0,600).map((cell,index)=>({id:'tower_effect_active_'+index,ownerId:activeWorld.players[0].id,kind:'machinegun',cell:{...cell},level:1,range:level.rangeCells,damage:level.damage,intervalGameMs:level.intervalGameMs,constructionRemainingGameMs:null,upgradeRemainingGameMs:null,effects:structuredClone(level.effects),nextUpgrade:{level:2,cost:structuredClone(level.upgradeCost),durationGameMs:level.upgradeDurationGameMs,available:true,unavailableCode:null}}));activeWorld.tdRuntime.attackDue=activeWorld.towers.map(t=>({towerId:t.id,nextAttackDueGameMs:100000}));
 const activeSources=enemyId=>activeWorld.towers.flatMap(tower=>[{enemyId,kind:'burn',effectKind:'burn',sourceTowerId:tower.id,magnitude:2,createdGameMs:activeWorld.gameMs,lastIntegratedGameMs:activeWorld.gameMs,expiresGameMs:activeWorld.gameMs+3000},{enemyId,kind:'slow',effectKind:'snare',sourceTowerId:tower.id,magnitude:.1,createdGameMs:activeWorld.gameMs,lastIntegratedGameMs:activeWorld.gameMs,expiresGameMs:activeWorld.gameMs+3000}]);
 for(const entry of activeWorld.tdRuntime.schedule){const definition=c.combat.enemies.find(e=>e.kind===entry.kind),route=activeWorld.map.routes.find(r=>r.id===entry.routeId),enemy={id:entry.id,kind:entry.kind,position:{x:route.spawn.x+.5,y:route.spawn.y+.5},hp:definition.hp,maxHp:definition.hp,routeId:route.id,damage:definition.damage,speedCellsPerGameSecond:0,attackIntervalGameMs:definition.intervalGameMs,attackRangeCells:definition.range,resistances:[{kind:'ballistic-damage',reductionRatio:definition.ballisticResistance},{kind:'frost-damage',reductionRatio:definition.frostResistance},{kind:'frost-slow',reductionRatio:definition.slowResistance}],routeProgress:0,targetId:null,effects:[{kind:'burn',magnitude:Math.min(600*2,c.combat.maxBurnDps),remainingGameMs:3000},{kind:'slow',magnitude:Math.min(.1,c.combat.maxSlow,1-c.combat.minimumSpeedRatio),remainingGameMs:3000}]};activeWorld.enemySchedule.find(s=>s.id===entry.id).outcome='active';activeWorld.enemies.push(enemy);activeWorld.tdRuntime.effects.push(...activeSources(entry.id));}
 assert.equal(activeWorld.enemies.length,12);assert.equal(activeWorld.tdRuntime.effects.length,14400);validateWorld(activeWorld,c);validateWorld(activeWorld);const activeFile=persistTDWorld(activeWorld);let store=new SQLiteStore(activeFile),engine=await createEngine({store,config:c,clock:{wallNow:()=>activeWorld.lastObservedWallMs,monotonicNow:()=>0},testMode:true,domains:gameplayDomains()});
 try{assert.ok(engine.publicSnapshot().enemies.every(enemy=>enemy.effects.length===2));assert.equal(store.load().checkpoint.world.tdRuntime.effects.length,14400);await engine.close();store=new SQLiteStore(activeFile);engine=await createEngine({store,config:c,clock:{wallNow:()=>activeWorld.lastObservedWallMs,monotonicNow:()=>0},testMode:true,domains:gameplayDomains()});assert.equal(engine.adminSnapshot().admin.lastErrorCode,null);assert.equal(store.load().checkpoint.world.tdRuntime.effects.length,14400);assert.ok(engine.publicSnapshot().enemies.every(enemy=>enemy.effects.length===2));assert.equal(JSON.stringify(engine.publicSnapshot()).includes('sourceTowerId'),false);}finally{await engine.close();store.close();}
 const leakWorld=await tdWorld(1,3);leakWorld.phase='td-assault';leakWorld.phaseId='phase_large_leak_archive';leakWorld.phaseStartedGameMs=leakWorld.gameMs;leakWorld.phaseDueGameMs=null;beginTDAssault(leakWorld);const leakCells=leakWorld.map.buildable,leakTowerCatalog=config.catalogs.towers.find(t=>t.kind==='machinegun'),leakLevel=leakTowerCatalog.levels[0];assert.ok(leakCells.length>=600);leakWorld.towers=leakCells.slice(0,600).map((cell,index)=>({id:'tower_effect_leak_'+index,ownerId:leakWorld.players[0].id,kind:'machinegun',cell:{...cell},level:1,range:leakLevel.rangeCells,damage:leakLevel.damage,intervalGameMs:leakLevel.intervalGameMs,constructionRemainingGameMs:null,upgradeRemainingGameMs:null,effects:structuredClone(leakLevel.effects),nextUpgrade:{level:2,cost:structuredClone(leakLevel.upgradeCost),durationGameMs:leakLevel.upgradeDurationGameMs,available:true,unavailableCode:null}}));leakWorld.tdRuntime.attackDue=leakWorld.towers.map(t=>({towerId:t.id,nextAttackDueGameMs:100000}));const entry=leakWorld.tdRuntime.schedule[0],definition=config.combat.enemies.find(e=>e.kind===entry.kind),route=leakWorld.map.routes.find(r=>r.id===entry.routeId),leaked={id:entry.id,kind:entry.kind,position:{x:route.spawn.x+.5,y:route.spawn.y+.5},hp:definition.hp,maxHp:definition.hp,routeId:route.id,damage:definition.damage,speedCellsPerGameSecond:definition.speed,attackIntervalGameMs:definition.intervalGameMs,attackRangeCells:definition.range,resistances:[{kind:'ballistic-damage',reductionRatio:definition.ballisticResistance},{kind:'frost-damage',reductionRatio:definition.frostResistance},{kind:'frost-slow',reductionRatio:definition.slowResistance}],routeProgress:0,targetId:null,effects:[{kind:'burn',magnitude:Math.min(600*2,config.combat.maxBurnDps),remainingGameMs:3000},{kind:'slow',magnitude:Math.min(.1,config.combat.maxSlow,1-config.combat.minimumSpeedRatio),remainingGameMs:3000}]};leakWorld.enemySchedule[0].outcome='leaked';leakWorld.leaks=[leaked];leakWorld.stats.tdLeaked=1;const archivedSources=leakWorld.towers.flatMap(tower=>[{kind:'burn',effectKind:'burn',sourceTowerId:tower.id,magnitude:2,createdGameMs:leakWorld.gameMs,lastIntegratedGameMs:leakWorld.gameMs,expiresGameMs:leakWorld.gameMs+3000},{kind:'slow',effectKind:'snare',sourceTowerId:tower.id,magnitude:.1,createdGameMs:leakWorld.gameMs,lastIntegratedGameMs:leakWorld.gameMs,expiresGameMs:leakWorld.gameMs+3000}]);leakWorld.tdRuntime.effects=[];leakWorld.tdRuntime.leakSettlements=[{enemyId:leaked.id,leakedAtGameMs:leakWorld.gameMs,effects:archivedSources}];assert.equal(archivedSources.length,1200);validateWorld(leakWorld,config);const leakFile=persistTDWorld(leakWorld);store=new SQLiteStore(leakFile);engine=await createEngine({store,config,clock:{wallNow:()=>leakWorld.lastObservedWallMs,monotonicNow:()=>0},testMode:true,domains:gameplayDomains()});try{assert.equal(store.load().checkpoint.world.tdRuntime.leakSettlements[0].effects.length,1200);await engine.close();store=new SQLiteStore(leakFile);engine=await createEngine({store,config,clock:{wallNow:()=>leakWorld.lastObservedWallMs,monotonicNow:()=>0},testMode:true,domains:gameplayDomains()});assert.equal(engine.adminSnapshot().admin.lastErrorCode,null);assert.equal(store.load().checkpoint.world.tdRuntime.leakSettlements[0].effects.length,1200);}finally{await engine.close();store.close();}
});
test('upgrade refusal reports available funds using only an existing task escrow',async()=>{
 const w=await tdWorld(2),[owner,payer]=w.players,cell=w.map.buildable[0];owner.skills.construction=3;owner.resources={coins:5000,ore:100,medkits:0};assert.equal(tdPlayerCommand(w,owner,{type:'build-tower',kind:'mortar',cell:{...cell}},'message-build',config).ok,true);w.gameMs=owner.task.dueGameMs;assert.equal(stepFiniteTasks(w,{build:(world,p,t)=>completeTDTowerTask(world,p,t,config)}),true);payer.resources.coins=0;payer.resources.ore=0;
 const denied=tdPlayerCommand(w,payer,{type:'upgrade-tower',cell:{...cell}},'message-upgrade-no-old',config);assert.equal(denied.code,'INSUFFICIENT_RESOURCES');assert.match(denied.message,/доступно монеты 0, руда 0/);
 payer.resources={coins:5000,ore:100,medkits:0};assert.equal(tdPlayerCommand(w,payer,{type:'build-tower',kind:'trap',cell:{...w.map.routes[0].cells[2]}},'message-old-task',config).ok,true);const escrow=structuredClone(payer.task.escrow);payer.resources.coins=0;payer.resources.ore=0;const withOld=tdPlayerCommand(w,payer,{type:'upgrade-tower',cell:{...cell}},'message-upgrade-old-task',config);assert.equal(withOld.code,'INSUFFICIENT_RESOURCES');assert.match(withOld.message,new RegExp('доступно монеты '+escrow.coins+', руда '+escrow.ore));
});

test('tower runtime cap follows legal map geometry above 250 and survives SQLite reopen',async()=>{
 const w=await tdWorld(),catalog=config.catalogs.towers.find(t=>t.kind==='machinegun'),level=catalog.levels[0],cells=w.map.buildable;assert.ok(cells.length>251);const make=(index,cell)=>({id:'tower-cap-'+index,ownerId:w.players[0].id,kind:'machinegun',cell:{...cell},level:1,range:level.rangeCells,damage:level.damage,intervalGameMs:level.intervalGameMs,constructionRemainingGameMs:null,upgradeRemainingGameMs:null,effects:structuredClone(level.effects),nextUpgrade:{level:2,cost:structuredClone(level.upgradeCost),durationGameMs:level.upgradeDurationGameMs,available:true,unavailableCode:null}});
 w.towers=cells.slice(0,251).map((cell,index)=>make(index,cell));w.tdRuntime.attackDue=w.towers.map(t=>({towerId:t.id,nextAttackDueGameMs:w.gameMs+225}));validateWorld(w,config);const file=persistTDWorld(w);let store=new SQLiteStore(file),engine=await createEngine({store,config,clock:{wallNow:()=>w.lastObservedWallMs,monotonicNow:()=>0},testMode:true,domains:gameplayDomains()});try{assert.equal(engine.publicSnapshot().towers.length,251);assert.equal(store.load().checkpoint.world.towers.length,251);const before=structuredClone(w.players[0].resources),occupied=tdPlayerCommand(w,w.players[0],{type:'build-tower',kind:'fire',cell:{...cells[0]}},'tower-occupied-refusal',config);assert.equal(occupied.code,'OCCUPIED_CELL');assert.deepEqual(w.players[0].resources,before);assert.equal(w.players[0].task,null);assert.equal(w.reservations.length,0);const free=cells[251],placed=tdPlayerCommand(w,w.players[0],{type:'build-tower',kind:'fire',cell:{...free}},'tower-252',config);assert.equal(placed.ok,true);assert.ok(w.players[0].resources.coins<before.coins);}finally{await engine.close();store.close();}
});

test('public projection preserves the bounded historical event feed across map transitions',async()=>{
 const w=await tdWorld();w.events=[
  {id:'event-old-map',gameMs:w.gameMs,wallMs:w.lastObservedWallMs,mapId:'td_previous_map',phaseId:'phase_previous',kind:'kill',sourceId:'tower_old',targetId:'enemy_old',position:null,amount:1,text:'Событие прошлой карты',style:null},
  {id:'event-current-map',gameMs:w.gameMs,wallMs:w.lastObservedWallMs,mapId:w.map.id,phaseId:w.phaseId,kind:'build',sourceId:'tower_current',targetId:null,position:null,amount:null,text:'Событие текущей карты',style:null},
  {id:'event-run',gameMs:w.gameMs,wallMs:w.lastObservedWallMs,mapId:null,phaseId:null,kind:'phase',sourceId:null,targetId:null,position:null,amount:null,text:'Событие цикла',style:null}
 ];const frame=project(w,config,'td-history',1,w.lastObservedWallMs,[]);assert.deepEqual(frame.events.map(e=>e.id),['event-old-map','event-current-map','event-run']);
});

test('automatic tower upgrades use the lowest owned level and stable map order, while explicit allies still work',async()=>{
 const w=await tdWorld(2),[owner,ally]=w.players;
 const [allyCell,first,second,high]=[...w.map.buildable].sort((a,b)=>a.y-b.y||a.x-b.x);
 for(const p of [owner,ally])p.resources={coins:5000,ore:100,medkits:0};
 const finish=()=>{
  stepFiniteTasks(w,{build:(world,p,t)=>completeTDTowerTask(world,p,t,config),upgrade:(world,p,t)=>completeTDTowerTask(world,p,t,config)});
 };
 function execute(player,command,id) {
  const result=tdPlayerCommand(w,player,command,id,config);
  assert.equal(result.ok,true,result.message);
  w.gameMs=player.task.dueGameMs;finish();
 }
 for(const [id,player,cell] of [['ally-build',ally,allyCell],['second-build',owner,second],['high-build',owner,high],['first-build',owner,first]]){
  execute(player,{type:'build-tower',kind:'machinegun',cell},id);
 }
 execute(owner,{type:'upgrade-tower',cell:high},'explicit-high');
 const at=cell=>w.towers.find(t=>t.cell.x===cell.x&&t.cell.y===cell.y);
 execute(owner,{type:'upgrade-tower'},'automatic-first');
 assert.deepEqual([at(allyCell).level,at(first).level,at(second).level,at(high).level],[1,2,1,2]);
 execute(owner,{type:'upgrade-tower'},'automatic-second');
 assert.equal(at(second).level,2);
 execute(owner,{type:'upgrade-tower',cell:allyCell},'explicit-ally');
 assert.equal(at(allyCell).level,2);
});

// Epic 9 ticket 4 D6: Экономный проект — the owner's first upgrade of each tower costs 75% (rounded up); the second upgrade pays full price.
test('construction 15 makes the owner\'s first TD tower upgrade 25% cheaper; the next level and a rank-14 owner pay full price',async()=>{
 for(const rank of [14,15]){
  const w=await tdWorld(),p=w.players[0],cell=w.map.buildable[0],def=config.catalogs.towers.find(t=>t.kind==='machinegun');
  p.skills.construction=rank;p.resources.coins=5000;p.resources.ore=500;p.position={x:cell.x+.5,y:cell.y+.5};p.anchor={...cell};
  const finish=()=>{w.gameMs=p.task.dueGameMs;stepFiniteTasks(w,{build:(world,player,task)=>completeTDTowerTask(world,player,task,config),upgrade:(world,player,task)=>completeTDTowerTask(world,player,task,config)});};
  assert.equal(tdPlayerCommand(w,p,{type:'build-tower',kind:def.kind,cell},'task_build_'+rank,config).ok,true);finish();
  const first=def.levels[0].upgradeCost,cheap=k=>rank>=15?Math.ceil(first[k]*75/100):first[k];
  assert.equal(tdPlayerCommand(w,p,{type:'upgrade-tower',cell},'task_up1_'+rank,config).ok,true);
  assert.deepEqual(p.task.escrow,{coins:cheap('coins'),ore:cheap('ore'),medkits:cheap('medkits')},'rank '+rank+' first upgrade');finish();
  assert.equal(w.towers[0].level,2);
  assert.equal(tdPlayerCommand(w,p,{type:'upgrade-tower',cell},'task_up2_'+rank,config).ok,true);
  assert.deepEqual(p.task.escrow,def.levels[1].upgradeCost,'rank '+rank+' second upgrade');
 }
});
