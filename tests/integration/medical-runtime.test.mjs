import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {fixture,moduleAt,commitWorld} from '../helpers.mjs';
const {wallNearCore}=await moduleAt('src/domain/home-defense.ts');

// Ticket 5.1 package B: real HD damage and player commands through the production engine and gameplay domains.
const {SQLiteStore}=await moduleAt('src/infrastructure/sqlite-store.ts');
const {createEngine,gameplayDomains}=await moduleAt('tests/foundation-exports.ts');
const {loadGameConfig}=await moduleAt('src/domain/config.ts');
const {validateWorld}=await moduleAt('src/domain/state.ts');
const {isWalkable}=await moduleAt('src/domain/map.ts');
const config=loadGameConfig(JSON.parse(readFileSync('config/game.json','utf8')));
// A revive restores a ratio of the maximum; hits that wound a medic mid-channel scale with the HP pools (30 damage against the old 100 HP).
const RESTORED=config.injury.restoredHpRatio*config.starter.hp,HIT=30*config.starter.hp/100;

function writeWorld(store,w){const loaded=store.load();commitWorld(store,w,{expectedRevision:loaded.checkpoint.revision});store.save('stage');}
const center=c=>({x:c.x+.5,y:c.y+.5});
// Two walkable rows outside the live wall: L M R on row y, U UM above L/M.
function lane(map,wall){const ok=(x,y)=>isWalkable(map,{x,y});for(const {x,y} of map.walkable){if(y<1||y>=wall.y-3)continue;let all=true;for(let dx=0;dx<4;dx++)if(!ok(x+dx,y)||!ok(x+dx,y-1))all=false;if(all)return {L:{x,y},M:{x:x+1,y},R:{x:x+2,y},U:{x,y:y-1},UM:{x:x+1,y:y-1}};}throw new Error('no walkable lane');}
const enemy=(id,cell,extra={})=>({id,kind:'runner',position:center(cell),hp:100000,maxHp:100000,routeId:'hd-main',damage:1000,speedCellsPerGameSecond:.001,attackIntervalGameMs:1000,attackRangeCells:1.2,resistances:[],routeProgress:0,targetId:null,effects:[],...extra});
const put=(w,p,cell)=>{p.deployed=true;p.deployedMapId=w.map.id;p.position=center(cell);p.anchor={...cell};p.defenseAnchor={...cell};p.task=null;};
const wound=(w,p)=>{p.lifeState='wounded';p.hp=0;p.bleedDueGameMs=w.gameMs+config.injury.bleedGameMs;p.task=null;};
async function setup(names,place){
 const file=join(fixture(),'medical-runtime.sqlite');let wall=1_000_000,mono=0,store=new SQLiteStore(file);const clock={wallNow:()=>wall,monotonicNow:()=>mono};
 let engine=await createEngine({store,config,clock,testMode:true,domains:gameplayDomains()});
 const dispatch=(command,id,actor)=>engine.dispatch({kind:'simulator',actorId:'sim:'+actor,commandId:'sim:'+id,receivedWallMs:wall},command);
 for(const name of names)assert.equal((await dispatch({type:'join',displayName:name},'join-'+name,name)).ok,true);
 let cells=null;
 // Each step is one pump: monotonic +50 ms (x1 = one 50 ms game substep, x5 = five); the wall moves 250 ms so every running pump publishes.
 const step=async(n=1)=>{for(let i=0;i<n;i++){wall+=250;mono+=50;await engine.advance(wall,mono);}};
 const reopen=async(edit)=>{await engine.close();store.close();store=new SQLiteStore(file);const w=structuredClone(store.load().checkpoint.world);edit(w);validateWorld(w,config);writeWorld(store,w);store.close();store=new SQLiteStore(file);engine=await createEngine({store,config,clock,testMode:true,domains:gameplayDomains()});await step();};
 await reopen(w=>{w.map=structuredClone(w.homeMap);w.map.kind='outpost';w.phase='hero-defense';w.phaseId='phase_medical_runtime';w.phaseStartedGameMs=w.gameMs;w.phaseDueGameMs=null;cells=lane(w.map,wallNearCore(w).cell);place(w,cells);});
 const snapshot=()=>engine.publicSnapshot(),world=()=>store.load().checkpoint.world,player=name=>world().players.find(p=>p.name===name),view=name=>snapshot().players.find(p=>p.name===name);
 const until=async(check,max)=>{for(let i=0;i<max;i++){if(check())return i;await step();}if(check())return max;assert.fail('condition not reached in '+max+' pumps');};
 const admin=(operation,id)=>engine.dispatch({kind:'admin',actorId:'admin',commandId:'admin:'+id,receivedWallMs:wall},operation);
 const speed=async(value,id)=>assert.equal((await admin({type:'admin-time',speed:value},id)).ok,true);
 return {cells,dispatch,step,snapshot,world,player,view,until,admin,speed,reopen,get engine(){return engine},async close(){await engine.close();store.close();}};
}

test('5.1 real damage wounds, bleed freezes under pause and admits to hospital after exactly 45 game seconds with one gear bag',async()=>{
 const f=await setup(['Hero'],(w,c)=>{put(w,w.players[0],c.M);w.enemies=[enemy('med_enemy_a',c.R)];}),cells=f.cells;
 try{
  await f.until(()=>f.view('Hero').lifeState==='wounded',5);const T=f.snapshot().gameMs,hero=f.player('Hero');
  assert.equal(hero.bleedDueGameMs,T+45000);assert.equal(f.view('Hero').bleedRemainingGameMs,45000);assert.equal(hero.task,null);
  const gun=f.world().items.find(i=>i.ownerId===hero.id&&i.location.kind==='equipped');assert.ok(gun,'the joined hero carries its starter pistol');
  assert.equal((await f.dispatch({type:'move',cell:cells.L},'wounded-move','Hero')).code,'NOT_ALIVE');
  assert.equal((await f.dispatch({type:'revive'},'wounded-revive','Hero')).code,'NOT_ALIVE');
  assert.equal((await f.dispatch({type:'status'},'wounded-status','Hero')).ok,true);
  assert.equal((await f.admin({type:'admin-player-activity',playerId:f.player('Hero').id,mode:'manual-passive'},'wounded-passive')).ok,true);
  const frozen=f.snapshot().gameMs;await f.step(10);assert.equal(f.snapshot().gameMs,frozen,'the no-active-players pause freezes the bleed timer');assert.equal(f.view('Hero').bleedRemainingGameMs,T+45000-frozen);
  assert.equal((await f.admin({type:'admin-player-activity',playerId:f.player('Hero').id,mode:'active'},'wounded-active')).ok,true);await f.step();
  const g=f.snapshot().gameMs,fast=Math.floor((T+44950-g)/250);await f.speed(5,'x5');await f.step(fast);await f.speed(1,'x1');
  await f.step((T+44950-f.snapshot().gameMs)/50);assert.equal(f.snapshot().gameMs,T+44950);assert.equal(f.view('Hero').lifeState,'wounded');assert.equal(f.view('Hero').bleedRemainingGameMs,50);
  await f.step();const s=f.snapshot(),v=s.players[0],w=f.world();
  assert.equal(s.gameMs,T+45000);assert.equal(v.lifeState,'hospitalized');assert.equal(v.deployed,false);assert.equal(v.position,null);assert.equal(v.hospitalRemainingWallMs,600000);assert.equal(v.recoveryReady,false);assert.equal(v.bleedRemainingGameMs,null);
  assert.equal(s.bags.length,1);assert.equal(s.bags[0].ownerId,hero.id);assert.deepEqual(s.bags[0].cell,cells.M);assert.deepEqual(s.bags[0].items.map(i=>i.catalogId).sort(),['pistol','stick']);assert.equal(s.bags[0].pickupAvailable,false);
  assert.deepEqual(w.items.find(i=>i.id===gun.id).location,{kind:'bag',bagId:s.bags[0].id,battleId:'phase_medical_runtime'});assert.equal(f.engine.custody(gun.id).at(-1).cause,'bleed-out-drop');
  assert.deepEqual(w.players[0].resources,{coins:160,ore:4,medkits:0});assert.equal(v.actions.find(a=>a.commandType==='move').available,false);
  const status=await f.dispatch({type:'status'},'hospital-status','Hero');assert.equal(status.ok,true);assert.equal(status.data.remainingWallMs,600000);
  assert.equal((await f.dispatch({type:'move',cell:cells.L},'hospital-move','Hero')).code,'NOT_ALIVE');
  const until=f.player('Hero').hospitalUntilWallMs;await f.reopen(()=>{});assert.equal(f.player('Hero').hospitalUntilWallMs,until);assert.equal(f.player('Hero').lifeState,'hospitalized');assert.equal(f.snapshot().bags.length,1);
 }finally{await f.close();}
});

test('5.1 rescue survives role switches, is interrupted by movement and refunds once; revives cost medkits, add 2 s each and stop at the wave cap',async()=>{
 const f=await setup(['Hero','Ally'],(w,c)=>{put(w,w.players[0],c.M);put(w,w.players[1],c.L);w.players[1].resources.medkits=2;w.enemies=[enemy('med_enemy_a',c.R,{attackIntervalGameMs:60000})];}),cells=f.cells;
 try{
  await f.until(()=>f.view('Hero').lifeState==='wounded',5);
  const first=await f.dispatch({type:'revive'},'revive-1','Ally');assert.equal(first.code,'TASK_STARTED',JSON.stringify(first));assert.equal(f.player('Ally').resources.medkits,1);assert.equal(f.player('Ally').task.kind,'revive');
  assert.equal((await f.dispatch({type:'set-role',role:'attack'},'attack-choice','Ally')).ok,true);assert.equal(f.player('Ally').task?.kind,'revive','a role switch keeps the rescue');assert.equal(f.player('Ally').resources.medkits,1,'role switch keeps the reserve');
  assert.equal((await f.dispatch({type:'set-role',role:'defense'},'defense-choice','Ally')).ok,true);assert.equal(f.player('Ally').task?.kind,'revive');
  assert.equal((await f.dispatch({type:'revive',selector:f.player('Hero').id},'revive-2','Ally')).ok,true);assert.equal(f.player('Ally').resources.medkits,1);
  assert.equal((await f.dispatch({type:'move',cell:cells.U},'rescuer-moves','Ally')).code,'MOVING');assert.equal(f.player('Ally').resources.medkits,2,'movement refunds the reserve');
  assert.equal((await f.dispatch({type:'move',cell:cells.L},'rescuer-stays','Ally')).code,'ALREADY_THERE');assert.equal(f.player('Ally').resources.medkits,2,'the refund happens exactly once');assert.equal(f.player('Ally').task,null);
  assert.equal((await f.dispatch({type:'revive',selector:{...cells.M}},'revive-3','Ally')).code,'TASK_STARTED');let task=f.player('Ally').task;assert.equal(task.dueGameMs-task.startedGameMs,8000);
  // Restart in the middle of the rescue (review-1): the channel, its one-medkit escrow and the target reservation survive unchanged.
  const reserved=f.world().reservations;await f.reopen(()=>{});assert.deepEqual(f.player('Ally').task,task,'the rescue channel survives a restart');assert.equal(f.player('Ally').resources.medkits,1);assert.deepEqual(f.world().reservations,reserved);assert.equal(reserved.length,1);assert.equal(f.player('Hero').lifeState,'wounded');
  await f.until(()=>f.snapshot().stats.revives===1,200);assert.equal(f.player('Hero').lifeState,'alive');assert.equal(f.player('Hero').hp,RESTORED);assert.equal(f.player('Hero').reviveCountThisWave,1);assert.equal(f.player('Ally').resources.medkits,1);assert.ok(f.player('Ally').achievements.includes('first-revive'));
  // A later hit in the same wave (fixture edit: the slow enemy is locked on its route after the first detour).
  await f.reopen(w=>{const hero=w.players.find(p=>p.name==='Hero');put(w,hero,cells.M);put(w,w.players.find(p=>p.name==='Ally'),cells.L);wound(w,hero);});
  assert.equal(f.player('Hero').reviveCountThisWave,1,'the wave revive count survives a restart');
  assert.equal((await f.dispatch({type:'revive'},'revive-4','Ally')).code,'TASK_STARTED');task=f.player('Ally').task;assert.equal(task.dueGameMs-task.startedGameMs,10000,'each earlier revive in the wave adds 2 s');
  await f.until(()=>f.snapshot().stats.revives===2,250);assert.equal(f.player('Hero').reviveCountThisWave,2);assert.equal(f.player('Ally').resources.medkits,0);
  await f.reopen(w=>{const hero=w.players.find(p=>p.name==='Hero'),ally=w.players.find(p=>p.name==='Ally');put(w,hero,cells.M);put(w,ally,cells.L);wound(w,hero);ally.resources.medkits=1;});
  const capped=await f.dispatch({type:'revive'},'revive-5','Ally');assert.equal(capped.code,'REVIVE_LIMIT');assert.match(capped.message,/^Лимит помощи этому герою в этой волне исчерпан: 2 из 2\./);assert.equal(f.player('Ally').resources.medkits,1);assert.equal(f.player('Ally').task,null);
  await f.speed(5,'x5');await f.until(()=>f.view('Hero').lifeState==='hospitalized',200);assert.equal(f.snapshot().stats.revives,2);assert.equal(f.snapshot().bags.length,1);assert.equal(f.view('Ally').lifeState,'alive');assert.equal(f.player('Ally').resources.medkits,1);
 }finally{await f.close();}
});

test('5.1 rescue completing at the exact bleed deadline loses the tie: hospital first, reserve refunded once',async()=>{
 const f=await setup(['Hero','Ally'],(w,c)=>{put(w,w.players[0],c.M);put(w,w.players[1],c.L);w.enemies=[enemy('med_enemy_a',c.R)];});
 try{
  await f.until(()=>f.view('Hero').lifeState==='wounded',5);const T=f.snapshot().gameMs;
  await f.speed(5,'x5');await f.step(148);assert.equal(f.snapshot().gameMs,T+37000);
  assert.equal((await f.dispatch({type:'revive'},'tie-revive','Ally')).code,'TASK_STARTED');const task=f.player('Ally').task;assert.equal(task.dueGameMs,T+45000);assert.equal(f.player('Hero').bleedDueGameMs,T+45000);assert.equal(f.player('Ally').resources.medkits,0);
  await f.step(31);await f.speed(1,'x1');await f.step(4);assert.equal(f.snapshot().gameMs,T+44950);assert.equal(f.view('Hero').lifeState,'wounded');assert.equal(f.view('Ally').task?.kind,'revive');
  await f.step();const w=f.world(),hero=w.players.find(p=>p.name==='Hero'),ally=w.players.find(p=>p.name==='Ally');
  assert.equal(w.gameMs,T+45000);assert.equal(hero.lifeState,'hospitalized');assert.equal(ally.task,null);assert.equal(ally.resources.medkits,1);assert.equal(w.stats.revives,0);assert.equal(hero.reviveCountThisWave,0);assert.deepEqual(w.reservations,[]);
 }finally{await f.close();}
});

test('5.1 the medic role rescues through the same handler; damage to a rescuer interrupts and refunds once',async()=>{
 const m=await setup(['Hero','Medic'],(w,c)=>{put(w,w.players[0],c.M);put(w,w.players[1],c.L);w.players[1].role='medic';w.enemies=[enemy('med_enemy_a',c.R,{attackIntervalGameMs:60000})];});
 try{
  await m.until(()=>m.view('Medic').task?.kind==='revive',5);const task=m.player('Medic').task;assert.ok(task.id.startsWith('medic_'));assert.equal(task.dueGameMs-task.startedGameMs,5000);assert.equal(m.player('Medic').resources.medkits,0);
  await m.until(()=>m.snapshot().stats.revives===1,120);assert.equal(m.player('Hero').reviveCountThisWave,1);assert.equal(m.player('Hero').hp,RESTORED);assert.notEqual(m.player('Medic').task?.kind,'revive');
 }finally{await m.close();}
 const f=await setup(['Hero','Ally'],(w,c)=>{put(w,w.players[0],c.M);put(w,w.players[1],c.L);w.enemies=[enemy('med_enemy_a',c.R),enemy('med_enemy_b',c.UM,{damage:1,attackRangeCells:1.5})];});
 try{
  await f.until(()=>f.view('Hero').lifeState==='wounded',5);const hp=f.player('Ally').hp;assert.ok(hp<config.starter.hp,'the second enemy targets the living ally');
  assert.equal((await f.dispatch({type:'revive'},'hit-revive','Ally')).code,'TASK_STARTED');assert.equal(f.player('Ally').resources.medkits,0);
  await f.until(()=>f.view('Ally').task===null,40);const ally=f.player('Ally');assert.equal(ally.resources.medkits,1);assert.ok(ally.hp<hp,'the interrupting hit landed');assert.equal(ally.lifeState,'alive');
  await f.step(5);assert.equal(f.player('Ally').resources.medkits,1,'refunded once');assert.equal(f.snapshot().stats.revives,0);assert.equal(f.view('Hero').lifeState,'wounded');
 }finally{await f.close();}
});

// ==== Ticket 5.4 package M (user decision D4, review 5.1 MINOR-4): an acting medic keeps reviving under fire. A hit never cancels or
// restarts its revive channel; only its own wound ends it, refunding the unused medkit exactly once. A non-medic rescuer is still
// interrupted by damage (the 5.1 test above). Same lane: Hero at M is wounded by med_enemy_a; the medic at L is under fire from med_enemy_b
// at UM and med_enemy_c at U. Their attack intervals differ (1.0 s and 1.5 s), so each hit inside the channel lands on its own engine step.
const channelOf=p=>p.task?{id:p.task.id,kind:p.task.kind,startedGameMs:p.task.startedGameMs,dueGameMs:p.task.dueGameMs,escrow:p.task.escrow}:null;
async function medicUnderFire(damage){
 const m=await setup(['Hero','Medic'],(w,c)=>{put(w,w.players[0],c.M);put(w,w.players[1],c.L);w.players[1].role='medic';w.enemies=[enemy('med_enemy_a',c.R,{attackIntervalGameMs:60000}),enemy('med_enemy_b',c.UM,{damage,attackRangeCells:1.5}),enemy('med_enemy_c',c.U,{damage,attackRangeCells:1.5,attackIntervalGameMs:1500})];});
 await m.until(()=>m.view('Medic').task?.kind==='revive',5);
 const medic=m.player('Medic'),channel=channelOf(medic);
 assert.ok(channel.id.startsWith('medic_'),'the medic role started the revive');assert.equal(channel.dueGameMs-channel.startedGameMs,config.injury.medicReviveGameMs);
 assert.equal(medic.resources.medkits,0,'one medkit escrowed');assert.equal(m.view('Hero').lifeState,'wounded');
 return {m,channel,startHp:medic.hp,heroBleedDue:m.player('Hero').bleedDueGameMs};
}

test('5.4 D4 an acting medic keeps its revive channel under fire: hits land, progress never resets, the revive completes',async()=>{
 const {m,channel,startHp}=await medicUnderFire(1);
 try{
  let hitsDuringChannel=0,last=startHp;
  for(let pump=0;m.snapshot().stats.revives===0;pump++){
   assert.ok(pump<200,'the revive completes under fire');
   const medic=m.player('Medic');assert.equal(medic.lifeState,'alive');
   assert.deepEqual(channelOf(medic),channel,'a hit never cancels, restarts or extends the channel');
   assert.equal(medic.resources.medkits,0,'the medkit stays escrowed while channeling');
   assert.equal(m.world().reservations.filter(r=>r.playerId===medic.id).length,1,'the reservation stays');
   if(medic.hp<last)hitsDuringChannel++;last=medic.hp;
   await m.step();
  }
  const medic=m.player('Medic'),hero=m.player('Hero');
  assert.ok(hitsDuringChannel>=2,'the medic was hit while channeling: '+hitsDuringChannel);assert.ok(medic.hp<startHp);
  assert.equal(m.snapshot().stats.revives,1);assert.equal(hero.reviveCountThisWave,1);assert.equal(hero.lifeState,'alive');
  assert.ok(m.snapshot().gameMs>=channel.dueGameMs,'completed at its own due time, not earlier');
  assert.equal(medic.resources.medkits,0,'the escrowed medkit was consumed by the revive');assert.notEqual(medic.task?.id,channel.id);
  assert.equal(m.world().reservations.filter(r=>r.taskId===channel.id).length,0);
 }finally{await m.close();}
});

test('5.4 D4 a medic wounded mid-channel ends the revive and gets the medkit back exactly once; the patient keeps bleeding',async()=>{
 const {m,channel,heroBleedDue}=await medicUnderFire(HIT);
 try{
  let survivedHits=0,last=m.player('Medic').hp;
  for(let pump=0;m.player('Medic').lifeState==='alive';pump++){
   assert.ok(pump<200,'the medic falls under fire');
   const medic=m.player('Medic');assert.deepEqual(channelOf(medic),channel,'survived hits keep the channel');
   if(medic.hp<last)survivedHits++;last=medic.hp;
   await m.step();
  }
  const medic=m.player('Medic'),hero=m.player('Hero');
  assert.ok(survivedHits>=1,'at least one hit landed and the channel survived it: '+survivedHits);
  assert.ok(m.snapshot().gameMs<channel.dueGameMs,'the wound came before the channel was due');
  assert.equal(medic.lifeState,'wounded');assert.equal(medic.task,null,'the wound ends the channel');assert.equal(medic.resources.medkits,1,'the unused medkit returns');
  assert.equal(m.world().reservations.filter(r=>r.taskId===channel.id).length,0,'the reservation is released');
  assert.equal(m.snapshot().stats.revives,0);assert.equal(hero.lifeState,'wounded');assert.equal(hero.bleedDueGameMs,heroBleedDue,'the patient keeps its bleed deadline');
  await m.step(5);assert.equal(m.player('Medic').resources.medkits,1,'refunded once');assert.equal(m.snapshot().stats.revives,0);
 }finally{await m.close();}
});

// ==== Ticket 5.4 package R1 (user decision D9, review 1 MINOR-1 and NIT): an acting medic's heal survives hits too, and a D4 channel
// under fire survives an engine restart. The medic at L heals Hero (40 HP, below the medic heal threshold) at M while med_enemy_c at U
// shoots the medic, its nearest living hero.
test('5.4 D9 an acting medic keeps its heal channel under fire: the hit lands, progress never resets, the heal completes',async()=>{
 const m=await setup(['Hero','Medic'],(w,c)=>{put(w,w.players[0],c.M);w.players[0].hp=40;put(w,w.players[1],c.L);w.players[1].role='medic';w.enemies=[enemy('med_enemy_c',c.U,{damage:1,attackRangeCells:1.5})];});
 try{
  await m.until(()=>m.player('Medic').task?.kind==='heal',5);
  const medic=m.player('Medic'),channel=channelOf(medic),startHp=medic.hp;
  assert.ok(channel.id.startsWith('medic_'),'the medic role started the heal');assert.equal(channel.dueGameMs-channel.startedGameMs,config.tasks.healGameMs);
  assert.equal(medic.resources.medkits,0,'one medkit escrowed');assert.equal(m.player('Hero').hp,40);
  let hitsDuringChannel=0,last=startHp;
  for(let pump=0;m.player('Hero').hp===40;pump++){
   assert.ok(pump<200,'the heal completes under fire');
   const now=m.player('Medic');assert.equal(now.lifeState,'alive');
   assert.deepEqual(channelOf(now),channel,'a hit never cancels, restarts or extends the heal channel');
   assert.equal(m.world().reservations.filter(r=>r.taskId===channel.id).length,1,'the reservation stays');
   if(now.hp<last)hitsDuringChannel++;last=now.hp;
   await m.step();
  }
  const after=m.player('Medic');
  assert.ok(hitsDuringChannel>=1,'the medic was hit while healing: '+hitsDuringChannel);assert.ok(after.hp<startHp);
  assert.equal(m.player('Hero').hp,40+config.tasks.healHp,'healed once by the configured amount');assert.ok(m.world().gameMs>=channel.dueGameMs,'completed at its own due time');
  assert.equal(after.resources.medkits,0,'the escrowed medkit was consumed by the heal');assert.notEqual(after.task?.id,channel.id);
  assert.equal(m.world().reservations.filter(r=>r.taskId===channel.id).length,0);
 }finally{await m.close();}
});

test('5.4 D4 a medic revive channel under fire survives an engine restart mid-channel and completes at its own due time',async()=>{
 const {m,channel,startHp}=await medicUnderFire(1);
 try{
  await m.until(()=>m.player('Medic').hp<startHp,60);
  assert.deepEqual(channelOf(m.player('Medic')),channel,'a hit landed inside the channel and the channel survived it');
  assert.ok(m.world().gameMs<channel.dueGameMs,'still mid-channel before the restart');
  await m.reopen(()=>{});
  const restored=m.player('Medic');
  assert.deepEqual(channelOf(restored),channel,'the restored channel is the same task: id, start, due time and escrow');
  assert.equal(restored.resources.medkits,0);assert.equal(m.world().reservations.filter(r=>r.taskId===channel.id).length,1,'the reservation is restored');
  await m.until(()=>m.snapshot().stats.revives===1,200);
  const done=m.world().gameMs;assert.ok(done>=channel.dueGameMs&&done<=channel.dueGameMs+50,'completed on the step of its original due time: '+done);
  assert.equal(m.player('Hero').reviveCountThisWave,1);assert.equal(m.player('Medic').resources.medkits,0,'the medkit was consumed once');
 }finally{await m.close();}
});

// ==== Epic 9 ticket 4: medicine mastery through the production engine.
test('9.4 Твёрдая рука: a medicine-5 rescuer under fire keeps the revive, each hit adds 1 s, the revive completes',async()=>{
 const f=await setup(['Hero','Ally'],(w,c)=>{put(w,w.players[0],c.M);put(w,w.players[1],c.L);w.players[1].skills.medicine=5;w.enemies=[enemy('med_enemy_a',c.R,{attackIntervalGameMs:60000}),enemy('med_enemy_b',c.UM,{damage:1,attackRangeCells:1.5,attackIntervalGameMs:3000})];});
 try{
  await f.until(()=>f.view('Hero').lifeState==='wounded',5);const hp=f.player('Ally').hp;
  const started=await f.dispatch({type:'revive'},'steady-revive','Ally');assert.equal(started.code,'TASK_STARTED');assert.match(started.message,/Урон по вам продлит подъём на 1 с/);
  const due=f.player('Ally').task.dueGameMs;
  await f.until(()=>f.player('Ally').hp<hp,120);assert.equal(f.player('Ally').task?.kind,'revive','the hit did not interrupt');assert.ok(f.player('Ally').task.dueGameMs>=due+1000,'the hit extended the channel');
  await f.until(()=>f.snapshot().stats.revives===1,400);assert.equal(f.player('Hero').lifeState,'alive');assert.equal(f.player('Ally').resources.medkits,0,'the medkit was spent');
 }finally{await f.close();}
});

test('9.4 Чудо медицины: the first revive of the wave keeps the medkit, the mark survives a restart, the next revive spends one',async()=>{
 const f=await setup(['Hero','Ally'],(w,c)=>{put(w,w.players[0],c.M);put(w,w.players[1],c.L);w.players[1].skills.medicine=20;w.players[1].resources.medkits=2;w.enemies=[enemy('med_enemy_a',c.R,{attackIntervalGameMs:60000})];}),cells=f.cells;
 try{
  await f.until(()=>f.view('Hero').lifeState==='wounded',5);
  assert.equal((await f.dispatch({type:'revive'},'miracle-1','Ally')).code,'TASK_STARTED');assert.equal(f.player('Ally').resources.medkits,1);
  await f.until(()=>f.snapshot().stats.revives===1,200);assert.equal(f.player('Ally').resources.medkits,2,'the miracle returned the medkit');
  assert.equal(f.player('Hero').hp,Math.ceil(.45*f.player('Hero').maxHp),'Полевой лазарет at rank 20');
  const waveId=f.world().waveId;assert.equal(f.player('Ally').miracleWaveId,waveId);
  await f.reopen(w=>{const hero=w.players.find(p=>p.name==='Hero');put(w,hero,cells.M);put(w,w.players.find(p=>p.name==='Ally'),cells.L);wound(w,hero);});
  assert.equal(f.player('Ally').miracleWaveId,waveId,'the mark survives a restart');
  assert.equal((await f.dispatch({type:'revive'},'miracle-2','Ally')).code,'TASK_STARTED');
  await f.until(()=>f.snapshot().stats.revives===2,250);assert.equal(f.player('Ally').resources.medkits,1,'the second revive of the wave spends a medkit');
 }finally{await f.close();}
});
