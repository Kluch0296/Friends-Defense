import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {fixture,moduleAt} from '../helpers.mjs';

// Ticket 4.3 — automated reference strategies through the real engine, gameplay domains and SQLite.
// These are deterministic BASELINES for the configured threat formula, not evidence of enjoyment:
// human tuning sessions remain the final balance acceptance.
const {SQLiteStore}=await moduleAt('src/infrastructure/sqlite-store.ts');
const {createEngine,gameplayDomains}=await moduleAt('tests/foundation-exports.ts');
const {loadGameConfig}=await moduleAt('src/domain/config.ts');
const {canonicalJson}=await moduleAt('src/shared/validation.ts');
const rawConfig=JSON.parse(readFileSync('config/game.json','utf8'));
// Strategy fixtures change only phase timing, enemy travel speed and hero/hull strength; the difficulty
// block, threat costs, enemy HP/damage and unlock waves stay at the production defaults. The GDD §5 oracle budgets are route-neutral:
// routeFactorMin=routeFactorMax=1 turns the U3 route factor off (it is tested in route-balance.test.mjs).
function strategyConfig(strategy){
 const raw=structuredClone(rawConfig);raw.maps.routeFactorMin=1;raw.maps.routeFactorMax=1;raw.phases.preparationGameMs=50;raw.phases.tdBuildGameMs=50;raw.combat.spawnIntervalGameMs=50;
 for(const enemy of raw.combat.enemies)enemy.speed=50;
 const pistol=raw.catalogs.weapons.find(x=>x.kind==='pistol');
 if(strategy==='win'){pistol.damage=1000;pistol.range=100;pistol.intervalGameMs=50;}
 else{pistol.intervalGameMs=3_600_000;raw.combat.wallHp=1;raw.combat.coreHp=1;}
 return loadGameConfig(raw);
}
async function harness(strategy){
 const config=strategyConfig(strategy),file=join(fixture(),'threat-'+strategy+'.sqlite');let wall=1_000_000,mono=0;
 const clock={wallNow:()=>wall,monotonicNow:()=>mono},open=async()=>{const store=new SQLiteStore(file);return {store,engine:await createEngine({store,config,clock,testMode:true,domains:gameplayDomains()})};};
 let current=await open();
 return {config,
  get store(){return current.store;},get engine(){return current.engine;},
  world:()=>current.store.load().checkpoint.world,
  step:async()=>{wall+=50;mono+=50;await current.engine.advance(wall,mono);},
  send:async(actor,command,id)=>{const r=await current.engine.dispatch({kind:'simulator',actorId:'sim:'+actor,commandId:'sim:'+id,receivedWallMs:wall},command);assert.equal(r.ok,true,JSON.stringify(r));return r;},
  admin:async(operation,id)=>{const r=await current.engine.dispatch({kind:'admin',actorId:'admin',commandId:'admin:'+id,receivedWallMs:wall},operation);assert.equal(r.ok,true,JSON.stringify(r));return r;},
  restart:async()=>{await current.engine.close();current=await open();},
  close:async()=>{await current.engine.close().catch(()=>{});try{current.store.close();}catch{}}};
}
const costs=config=>Object.fromEntries(config.combat.enemies.map(e=>[e.kind,e.threatCost]));
function assertLockReconciles(w,config){
 const lock=w.threatLock,cost=costs(config);assert.ok(lock,'TD_BUILD has a threat lock');assert.equal(lock.waveId,w.waveId);assert.equal(lock.runId,w.runId);
 const schedule=w.tdRuntime?w.tdRuntime.schedule:w.enemySchedule;assert.equal(schedule.reduce((s,e)=>s+cost[e.kind],0),lock.lockedBudget,'spent threat equals locked budget');
 assert.equal(lock.composition.reduce((s,e)=>s+e.count*e.threatCost,0),lock.lockedBudget);assert.deepEqual(w.difficulty.composition,lock.composition);assert.equal(w.difficulty.lockedBudget,lock.lockedBudget);
}

test('4.3 winning reference strategy: three natural waves lock 82→107→140, activity/roster changes apply only at the next lock and survive restart',async()=>{
 const h=await harness('win');
 try{
  await h.send('cycle-a',{type:'join',displayName:'Альфа'},'join-a');await h.send('cycle-b',{type:'join',displayName:'Бета'},'join-b');
  const locks=new Map(),seen=new Set();let world=h.world(),restarted=false,joinedLate=false,passiveSent=false,activeSent=false;
  // 8000 steps (50 game ms each): the recomputed waves need about 3600 steps for three victories, so the old 4000 cap was too close.
  for(let i=0;i<8000&&!(world.wave===4&&world.phase==='preparation');i++){
   await h.step();world=h.world();
   if(world.phase==='td-build'||world.phase==='td-assault'){
    const lock=world.threatLock;assertLockReconciles(world,h.config);
    if(!locks.has(world.wave))locks.set(world.wave,canonicalJson(lock));else assert.equal(canonicalJson(lock),locks.get(world.wave),'wave '+world.wave+' lock never changes midwave');
    const m=lock.multipliers;for(const e of world.enemies)if(!seen.has(e.id)){seen.add(e.id);const def=h.config.combat.enemies.find(x=>x.kind===e.kind);assert.equal(e.maxHp,m.hp===1?def.hp:Math.round(def.hp*m.hp),'wave '+world.wave+' '+e.kind+' HP');}
    const snapshot=h.engine.publicSnapshot();if(snapshot.run.waveId===world.waveId&&snapshot.run.phase===world.phase)assert.deepEqual(snapshot.difficulty,world.difficulty,'public projection exposes the locked difficulty view');
    if(world.wave===1&&!passiveSent){passiveSent=true;await h.admin({type:'admin-player-activity',playerId:h.world().players[1].id,mode:'manual-passive'},'b-passive');}
    if(world.wave===1&&world.phase==='td-assault'&&!joinedLate){joinedLate=true;await h.send('cycle-c',{type:'join',displayName:'Гамма'},'join-c');}
    if(world.wave===2&&world.phase==='td-assault'&&!restarted){restarted=true;const before=canonicalJson(h.world().threatLock);await h.restart();assert.equal(canonicalJson(h.world().threatLock),before,'lock survives SQLite reopen');}
    if(world.wave===2&&!activeSent){activeSent=true;await h.admin({type:'admin-player-activity',playerId:h.world().players[1].id,mode:'active'},'b-active');}
   }
  }
  assert.equal(world.wave,4,'three natural victories');assert.equal(world.phase,'preparation');assert.deepEqual(world.recentWaves.map(r=>r.outcome),['victory','victory','victory']);
  const [w1,w2,w3]=[1,2,3].map(n=>JSON.parse(locks.get(n)));
  // Wave 1 raw 83 (44 x playerFactor 1.65 x powerFactor 1.15, clamped by the strategy's huge pistol) is odd, but wave 1 only has costs 2 and 4, so the lock steps down to 82.
  // An odd raw budget cannot be spent on cost-2 and cost-4 enemies: the lock rounds it down and says so as capReason 'rounded'.
  assert.deepEqual([w1.lockedBudget,w1.rawBudget,w1.effectivePlayers,w1.powerFactor,w1.previousBudget,w1.capReason],[82,83,2,1.15,null,'rounded']);
  assert.deepEqual(w1.players.map(p=>p.activity),['active','active'],'wave 1 was locked before the passive command and the late join');
  assert.deepEqual([w2.lockedBudget,w2.rawBudget,w2.effectivePlayers,w2.previousBudget,w2.growthCapBudget,w2.capReason],[107,108,2.25,82,107,'growth-cap']);
  assert.deepEqual(w2.players.map(p=>p.activity).sort(),['active','active','passive'],'the late joiner and the passive teammate count from wave 2');
  assert.deepEqual([w3.lockedBudget,w3.rawBudget,w3.effectivePlayers,w3.previousBudget,w3.growthCapBudget,w3.capReason],[140,158,3,107,140,'growth-cap']);
  // Growth claim: each next lock is at least previous+minWaveIncrease and at most ceil(previous*growthCap).
  for(const [prev,next] of [[w1,w2],[w2,w3]])assert.ok(next.lockedBudget>=prev.lockedBudget+h.config.difficulty.minWaveIncrease&&next.lockedBudget<=Math.ceil(prev.lockedBudget*h.config.difficulty.growthCap-1e-9),prev.lockedBudget+' -> '+next.lockedBudget);
  assert.deepEqual([w1.multipliers,w2.multipliers,w3.multipliers],[{hp:1,damage:1,speed:1},{hp:1.04,damage:1.03,speed:1.01},{hp:1.08,damage:1.06,speed:1.02}]);
  assert.ok(seen.size>0,'enemies were observed');assert.ok(restarted&&joinedLate&&passiveSent&&activeSent);
 }finally{await h.close();}
});

test('4.3 losing reference strategy: core defeat starts a new run whose first lock uses the wave-1 floor again (44)',async()=>{
 const h=await harness('lose');
 try{
  await h.send('lose-a',{type:'join',displayName:'Дельта'},'join-lose');let world=h.world();const firstRun=world.runId;let firstLock=null,secondLock=null;
  for(let i=0;i<4000&&!secondLock;i++){await h.step();world=h.world();if(world.threatLock&&world.phase.startsWith('td-')){assertLockReconciles(world,h.config);if(world.runId===firstRun)firstLock??=structuredClone(world.threatLock);else secondLock=structuredClone(world.threatLock);}}
  assert.ok(firstLock&&secondLock,'both runs locked a TD wave');assert.notEqual(secondLock.runId,firstRun,'defeat created a new run');assert.equal(world.recentWaves.at(-1).outcome,'defeat');
  assert.deepEqual([firstLock.wave,firstLock.lockedBudget,firstLock.rawBudget,firstLock.capReason],[1,44,42,'base-floor']);
  assert.deepEqual([secondLock.wave,secondLock.previousBudget,secondLock.lockedBudget,secondLock.capReason],[1,null,44,'base-floor'],'no growth carries across a defeat');
 }finally{await h.close();}
});
