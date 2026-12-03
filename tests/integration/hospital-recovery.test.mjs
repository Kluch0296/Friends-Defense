import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {fixture,moduleAt,commitWorld} from '../helpers.mjs';
const {wallNearCore}=await moduleAt('src/domain/home-defense.ts');

// Ticket 5.1 package C: persistent real-time hospital recovery and Preparation-only discharge, through the production engine and
// gameplay domains. Every admission comes from real HD damage and the 45-game-second bleed seam; readiness comes only from the wall
// clock (the engine sweep on dispatch/pump/boot). Fixture edits are limited to the initial HD placement (as in medical-runtime).
const {SQLiteStore}=await moduleAt('src/infrastructure/sqlite-store.ts');
const {createEngine,gameplayDomains}=await moduleAt('tests/foundation-exports.ts');
const {loadGameConfig}=await moduleAt('src/domain/config.ts');
const {validateWorld}=await moduleAt('src/domain/state.ts');
const {isWalkable}=await moduleAt('src/domain/map.ts');
const raw=JSON.parse(readFileSync('config/game.json','utf8'));
const config=loadGameConfig(raw);
// The discharge test shortens only Preparation so the next threat lock is reached quickly; every medical value stays default.
const quick=loadGameConfig({...structuredClone(raw),phases:{...raw.phases,preparationGameMs:10000}});
const HOSPITAL=config.injury.hospitalWallMs;

function writeWorld(store,w){const loaded=store.load();commitWorld(store,w,{expectedRevision:loaded.checkpoint.revision});store.save('stage');}
const center=c=>({x:c.x+.5,y:c.y+.5});
// A walkable row L M R outside the live wall.
function lane(map,wall){const ok=(x,y)=>isWalkable(map,{x,y});for(const {x,y} of map.walkable){if(y<1||y>=wall.y-3)continue;let all=true;for(let dx=0;dx<4;dx++)if(!ok(x+dx,y)||!ok(x+dx,y-1))all=false;if(all)return {L:{x,y},M:{x:x+1,y},R:{x:x+2,y}};}throw new Error('no walkable lane');}
const enemy=(id,cell,extra={})=>({id,kind:'runner',position:center(cell),hp:100000,maxHp:100000,routeId:'hd-main',damage:1000,speedCellsPerGameSecond:.001,attackIntervalGameMs:1000,attackRangeCells:1.2,resistances:[],routeProgress:0,targetId:null,effects:[],...extra});
const put=(w,p,cell)=>{p.deployed=true;p.deployedMapId=w.map.id;p.position=center(cell);p.anchor={...cell};p.defenseAnchor={...cell};p.task=null;};
async function setup(names,place,cfg=config){
 // 8.3b V1: reward rows are gone; rewards('starter') lists every starter grant seen in a committed world, once per grant event (a grant
 // folds with its lost starter on entry to Preparation, the list keeps it).
 const committed=new Map(),track=s=>{const commit=s.commit.bind(s);s.commit=b=>{const r=commit(b);for(const g of b.checkpoint.world.starterGrants)if(!committed.has(g.eventId))committed.set(g.eventId,{kind:'starter',eventId:g.eventId,shares:[{playerId:g.playerId,amount:1}],itemIds:[g.itemId]});return r;};return s;};
 const file=join(fixture(),'hospital-recovery.sqlite');let wall=1_000_000,mono=0,store=track(new SQLiteStore(file));const clock={wallNow:()=>wall,monotonicNow:()=>mono};
 let engine=await createEngine({store,config:cfg,clock,testMode:true,domains:gameplayDomains()});
 const dispatch=(command,id,actor)=>engine.dispatch({kind:'simulator',actorId:'sim:'+actor,commandId:'sim:'+id,receivedWallMs:wall},command);
 for(const name of names)assert.equal((await dispatch({type:'join',displayName:name},'join-'+name,name)).ok,true);
 let cells=null;
 // One pump: monotonic +50 ms (x1 = one 50 ms game substep, x5 = five); the wall moves 250 ms so every running pump publishes.
 const step=async(n=1)=>{for(let i=0;i<n;i++){wall+=250;mono+=50;await engine.advance(wall,mono);}};
 // A pump at an exact wall time (a wall jump with a normal 50 ms monotonic tick: game time never catches up with the wall).
 const pumpAt=async at=>{wall=at;mono+=50;await engine.advance(wall,mono);};
 const open=async()=>{store=track(new SQLiteStore(file));engine=await createEngine({store,config:cfg,clock,testMode:true,domains:gameplayDomains()});};
 await engine.close();store.close();store=track(new SQLiteStore(file));{const w=structuredClone(store.load().checkpoint.world);w.map=structuredClone(w.homeMap);w.map.kind='outpost';w.phase='hero-defense';w.phaseId='phase_hospital_recovery';w.phaseStartedGameMs=w.gameMs;w.phaseDueGameMs=null;cells=lane(w.map,wallNearCore(w).cell);place(w,cells);validateWorld(w,cfg);writeWorld(store,w);}store.close();await open();if(engine.publicSnapshot().run.phase==='hero-defense')await step();
 // Offline restart: close, move the wall clock while no process runs, boot (boot sweep), no pump.
 const restart=async (atWall,shutdownWall=wall)=>{wall=shutdownWall;await engine.close();store.close();wall=atWall;await open();};
 const snapshot=()=>engine.publicSnapshot(),world=()=>store.load().checkpoint.world,player=name=>world().players.find(p=>p.name===name),view=name=>snapshot().players.find(p=>p.name===name);
 const until=async(check,max)=>{for(let i=0;i<max;i++){if(check())return i;await step();}if(check())return max;assert.fail('condition not reached in '+max+' pumps');};
 const admin=(operation,id)=>engine.dispatch({kind:'admin',actorId:'admin',commandId:'admin:'+id,receivedWallMs:wall},operation);
 const speed=async(value,id)=>assert.equal((await admin({type:'admin-time',speed:value},id)).ok,true);
 const rewards=kind=>[...committed.values()].filter(r=>r.kind===kind);
 return {cells,dispatch,step,pumpAt,restart,snapshot,world,player,view,until,admin,speed,rewards,get wall(){return wall},get engine(){return engine},async close(){await engine.close();store.close();}};
}
// Real damage, then the bleed seam at x5: returns the admission wall time and the real deadline.
async function bleedOut(f,name){
 await f.until(()=>f.view(name).lifeState==='wounded',5);await f.speed(5,'x5-bleed');
 await f.until(()=>f.view(name).lifeState==='hospitalized',200);const p=f.player(name);
 assert.equal(p.hospitalUntilWallMs,p.hospitalAdmissionWallMs+HOSPITAL);assert.equal(p.recoveryReady,false);assert.equal(p.deployed,false);assert.equal(p.position,null);
 return {admission:p.hospitalAdmissionWallMs,until:p.hospitalUntilWallMs};
}
const defenders=s=>s.players.filter(p=>p.lifeState==='alive'&&p.deployed).length;

test('5.1 hospital readiness follows the real deadline under both pauses; a hospitalized hero keeps the world running with zero defenders',async()=>{
 const f=await setup(['Hero'],(w,c)=>{put(w,w.players[0],c.M);w.enemies=[enemy('hr_enemy_a',c.R)];});
 try{
  const {until}=await bleedOut(f,'Hero');let s=f.snapshot();
  assert.equal(s.paused,false);assert.equal(defenders(s),0);assert.equal(s.players[0].activity,'active');
  // After the inactivity window the world pauses; an activity command (the admin one: !статус no longer counts) resumes it with no defender.
  await f.pumpAt(f.player('Hero').lastEngagementWallMs+config.activity.inactiveWallMs);s=f.snapshot();
  assert.ok(f.wall<until);assert.equal(s.paused,true);assert.deepEqual(s.pauseReasons,['no-active-players']);assert.equal(s.players[0].recoveryReady,false);
  assert.equal((await f.admin({type:'admin-player-activity',playerId:f.player('Hero').id,mode:'active'},'keep-active')).ok,true);const status=await f.dispatch({type:'status'},'status-after-resume','Hero');assert.equal(status.ok,true);assert.equal(status.data.remainingWallMs,until-f.wall);
  // The pause cleared the monotonic baseline, so the first running pump only re-arms it; the next two run five substeps each.
  const g=f.snapshot().gameMs;await f.step(3);s=f.snapshot();assert.equal(s.paused,false);assert.equal(s.gameMs,g+500,'x5 game time runs with zero deployable defenders');assert.equal(defenders(s),0);assert.equal(s.players[0].lifeState,'hospitalized');
  assert.equal((await f.dispatch({type:'move',cell:f.cells.L},'hospital-move','Hero')).code,'NOT_ALIVE');
  // Both pauses: admin pause and the hero's own manual passive mode. The wall clock alone decides readiness; game time stays frozen.
  assert.equal((await f.admin({type:'admin-time',paused:true},'admin-pause')).ok,true);assert.equal((await f.admin({type:'admin-player-activity',playerId:f.player('Hero').id,mode:'manual-passive'},'passive')).ok,true);
  const frozen=f.snapshot().gameMs;
  await f.pumpAt(until-50);s=f.snapshot();assert.deepEqual(s.pauseReasons,['no-active-players','admin']);assert.equal(s.gameMs,frozen);assert.equal(s.players[0].recoveryReady,false);assert.equal(s.players[0].hospitalRemainingWallMs,50);assert.equal(f.player('Hero').recoveryReady,false);
  await f.pumpAt(until);s=f.snapshot();assert.equal(s.gameMs,frozen);assert.equal(s.players[0].recoveryReady,true);assert.equal(s.players[0].hospitalRemainingWallMs,0);assert.equal(f.player('Hero').recoveryReady,true,'readiness is durable');
  assert.equal(s.players[0].lifeState,'hospitalized');assert.equal(s.players[0].deployed,false);assert.equal(f.player('Hero').hospitalUntilWallMs,until);
 }finally{await f.close();}
});

test('5.1 at x5 the hospital deadline stays the same real deadline while game time runs five substeps per pump',async()=>{
 const f=await setup(['Hero'],(w,c)=>{put(w,w.players[0],c.M);w.enemies=[enemy('hr_enemy_b',c.R)];});
 try{
  const {admission,until}=await bleedOut(f,'Hero');assert.equal(f.snapshot().speed,5);
  await f.pumpAt(admission+HOSPITAL/2);assert.equal((await f.admin({type:'admin-player-activity',playerId:f.player('Hero').id,mode:'active'},'mid-active')).ok,true);
  const g=f.snapshot().gameMs;
  await f.pumpAt(until-50);let s=f.snapshot();assert.equal(s.paused,false);assert.equal(s.gameMs,g+250,'one x5 pump is five 50 ms substeps, whatever the wall jump');assert.equal(s.players[0].recoveryReady,false);assert.equal(s.players[0].hospitalRemainingWallMs,50);
  await f.pumpAt(until);s=f.snapshot();assert.equal(s.gameMs,g+500);assert.equal(s.players[0].recoveryReady,true);assert.equal(s.players[0].hospitalRemainingWallMs,0);
  assert.equal(f.player('Hero').hospitalUntilWallMs,admission+HOSPITAL,'x5 never shortens the real deadline');
  await f.step(4);s=f.snapshot();assert.equal(s.run.phase,'hero-defense');assert.equal(s.players[0].lifeState,'hospitalized');assert.equal(s.players[0].deployed,false,'a ready patient never returns into the running HD');
 }finally{await f.close();}
});

test('5.1 offline restart past the deadline is ready at boot without game catch-up; discharge waits for the next running Preparation and grants one starter',async()=>{
 // Hero takes the hits; Ally stands two cells from the enemy (outside its 1.2-cell reach, inside the 4-cell pistol range) and wins the HD naturally.
 const f=await setup(['Hero','Ally'],(w,c)=>{put(w,w.players[0],c.M);put(w,w.players[1],c.L);w.enemies=[enemy('hr_enemy_c',c.R,{hp:720,maxHp:720})];},quick);
 try{
  const {until}=await bleedOut(f,'Hero');let s=f.snapshot();const hero=f.player('Hero');
  assert.equal(s.run.phase,'hero-defense');assert.equal(s.enemies.length,1,'the enemy outlives the bleed-out');assert.equal(s.bags.length,1);assert.equal(f.view('Ally').lifeState,'alive');
  const starters=f.rewards('starter').filter(r=>r.shares[0].playerId===hero.id).length;
  // Offline restart: before the deadline the process stops; the wall passes the deadline while nothing runs.
  await f.pumpAt(until-1000);const before=f.world();assert.equal(before.players.find(p=>p.name==='Hero').recoveryReady,false);
  await f.restart(until+1000);let w=f.world();const booted=w.players.find(p=>p.name==='Hero');
  assert.equal(booted.recoveryReady,true,'the boot sweep marks readiness durably');assert.equal(booted.hospitalUntilWallMs,until);assert.equal(w.gameMs,before.gameMs,'no game catch-up for the offline wall time');
  assert.equal(f.snapshot().players.find(p=>p.name==='Hero').hospitalRemainingWallMs,0);
  await f.step();assert.equal(f.snapshot().gameMs,before.gameMs,'the first pump after boot has no monotonic delta');
  // Both heroes are made active again (the offline hour made them auto-passive); the ready patient stays out of the running HD.
  for(const name of ['Hero','Ally'])assert.equal((await f.admin({type:'admin-player-activity',playerId:f.player(name).id,mode:'active'},'wake-'+name)).ok,true);
  await f.step(4);s=f.snapshot();assert.ok(s.gameMs>before.gameMs);assert.equal(s.run.phase,'hero-defense');assert.equal(f.view('Hero').lifeState,'hospitalized');assert.equal(f.view('Hero').deployed,false);
  // Natural HD victory by the ally's pistol, then Preparation. Discharge happens on the first running Preparation step, not in the victory step.
  await f.until(()=>f.snapshot().enemies[0]?.hp<=24,200);await f.speed(1,'x1');
  await f.until(()=>f.snapshot().run.phase==='preparation',80);s=f.snapshot();const prep=f.world();
  assert.equal(prep.recentWaves.at(-1).outcome,'victory');assert.equal(prep.bags.length,0);assert.equal(prep.items.find(i=>i.ownerId===hero.id&&i.catalogId==='pistol'&&!i.starter)?.location.kind??'lost','lost');
  assert.equal(f.view('Hero').lifeState,'hospitalized','the victory step itself never deploys the patient');
  await f.step();w=f.world();const back=w.players.find(p=>p.name==='Hero'),entry=w.map.entryCells[0];
  assert.equal(back.lifeState,'alive');assert.equal(back.hp,back.maxHp);assert.equal(back.deployed,true);assert.deepEqual(back.position,center(entry));assert.deepEqual(back.anchor,entry);
  assert.equal(back.recoveryReady,false);assert.equal(back.hospitalAdmissionWallMs,null);assert.equal(back.hospitalUntilWallMs,null);assert.equal(back.eligibleWaveId,w.waveId);assert.equal(back.reviveCountThisWave,0);
  assert.deepEqual(back.resources,hero.resources,'coins, ore and medkit count are kept through hospital and discharge');assert.equal(back.xp>hero.xp,true,'the wave it fought in still paid victory XP');
  const gun=w.items.find(i=>i.ownerId===back.id&&i.location.kind==='equipped'&&i.location.slot==='weapon');assert.ok(gun&&gun.starter,'one zero-value starter pistol is equipped');
  assert.equal(f.rewards('starter').filter(r=>r.shares[0].playerId===hero.id).length,starters+1);
  // The discharge never repeats: a restart and more Preparation steps add no second grant.
  await f.restart(f.wall+250);for(const name of ['Hero','Ally'])assert.equal((await f.dispatch({type:'status'},'again-'+name,name)).ok,true);await f.step(3);
  assert.equal(f.rewards('starter').filter(r=>r.shares[0].playerId===hero.id).length,starters+1);assert.deepEqual(f.world().starterGrants.filter(g=>g.playerId===hero.id).map(g=>g.itemId),[gun.id],'8.3a D8 (T7): the join starter lost in its bag folded with its grant; only the discharge grant remains');
  // The returned hero is a full contributor to the next threat lock.
  await f.speed(5,'x5-lock');await f.until(()=>f.snapshot().run.phase==='td-build',80);const lock=f.world().threatLock,mine=lock.players.find(p=>p.playerId===hero.id);
  assert.equal(mine.lifeState,'alive');assert.equal(mine.eligible,true);assert.equal(mine.contribution,1);assert.ok(lock.players.every(p=>p.contribution===1));
 }finally{await f.close();}
});


async function setupHospitalTraining(trainerCount,traveler=false){
 const names=Array.from({length:trainerCount},(_,i)=>'Medic'+(i+1));
 return setup(['Patient',...names],w=>{
  w.phase='preparation';w.map=structuredClone(w.homeMap);w.phaseDueGameMs=w.gameMs+config.phases.preparationGameMs;
  const [patient,...medics]=w.players,station=w.map.stations.find(s=>s.kind==='medicine');
  patient.lifeState='hospitalized';patient.hp=0;patient.deployed=false;patient.deployedMapId=null;patient.position=null;patient.anchor=null;
  patient.hospitalAdmissionWallMs=w.lastObservedWallMs;patient.hospitalUntilWallMs=w.lastObservedWallMs+HOSPITAL;
  medics.forEach((p,i)=>put(w,p,traveler&&i===medics.length-1?w.map.entryCells[0]:station.spots[i%station.spots.length]));
 });
}
const medicine={type:'train',skill:'medicine'};

test('six hospital trainers give a ten-minute patient a 150-second recovery and discharge in Preparation',async()=>{
 const f=await setupHospitalTraining(6);
 try{
  const start=f.wall;
  await f.pumpAt(start);
  for(let i=1;i<=6;i++)assert.equal((await f.dispatch(medicine,'train-'+i,'Medic'+i)).code,'TASK_STARTED');
  assert.equal(f.view('Patient').hospitalRemainingWallMs,150000);
  const status=await f.dispatch({type:'status'},'accelerated-status','Patient');
  assert.equal(status.data.remainingWallMs,150000);
  assert.match(status.data.textPages.join(' '),/Госпиталь: 150 с реального времени/);

  await f.pumpAt(start+149999);
  assert.equal(f.view('Patient').hospitalRemainingWallMs,1);
  assert.equal(f.view('Patient').recoveryReady,false);
  await f.pumpAt(start+150000);
  assert.equal(f.view('Patient').lifeState,'alive');
  assert.equal(f.player('Patient').hospitalTrainingWallMs,undefined);
 }finally{await f.close();}
});

test('hospital bonus follows the active training interval and survives a pause and an offline restart',async()=>{
 const f=await setupHospitalTraining(2,true);
 try{
  const start=f.wall;
  await f.pumpAt(start);
  assert.equal((await f.dispatch(medicine,'train','Medic1')).code,'TASK_STARTED');
  assert.equal((await f.dispatch(medicine,'travel','Medic2')).code,'TASK_ROUTED');
  assert.equal(f.view('Patient').hospitalRemainingWallMs,400000,'a hero walking to the station gives no bonus');
  await f.pumpAt(start+1001);
  assert.equal((await f.dispatch({type:'cancel'},'cancel-training','Medic1')).ok,true);
  assert.equal(f.view('Patient').hospitalRemainingWallMs,598499,'one trainer adds half a millisecond for each of 1001 ms');
  assert.equal((await f.dispatch(medicine,'resume-training','Medic1')).code,'TASK_STARTED');
  assert.equal((await f.admin({type:'admin-time',paused:true},'pause-training')).ok,true);
  await f.pumpAt(start+2001);
  assert.equal(f.view('Patient').hospitalRemainingWallMs,597499);
  await f.restart(start+3601);
  assert.equal(f.view('Patient').hospitalRemainingWallMs,595899);
  assert.equal(f.player('Patient').hospitalTrainingWallMs,1001);
  assert.equal((await f.admin({type:'admin-hospital-duration',seconds:4,applyToCurrent:true},'change-duration')).ok,true);
  assert.equal(f.view('Patient').recoveryReady,true);
  assert.equal(f.view('Patient').lifeState,'hospitalized');
  assert.equal((await f.admin({type:'admin-time',paused:false},'resume-world')).ok,true);
  await f.step(2);
  assert.equal(f.view('Patient').lifeState,'alive');
 }finally{await f.close();}
});


test('hospital training earns a bonus until shutdown and resumes at boot',async()=>{
 const f=await setupHospitalTraining(1);
 try{
  const start=f.wall;
  assert.equal((await f.dispatch(medicine,'train','Medic1')).code,'TASK_STARTED');
  await f.pumpAt(start+1000);
  await f.restart(start+4000,start+2000);
  assert.equal(f.player('Patient').hospitalTrainingWallMs,2000);
  assert.equal(f.view('Patient').hospitalRemainingWallMs,396667);
  assert.equal((await f.dispatch({type:'cancel'},'cancel-after-restart','Medic1')).ok,true);
  assert.equal(f.view('Patient').hospitalRemainingWallMs,595000);
 }finally{await f.close();}
});
