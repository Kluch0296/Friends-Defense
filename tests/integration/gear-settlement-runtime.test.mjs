import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {fixture,moduleAt,sqliteTriggerFault,commitWorld as commitWorldBatch} from '../helpers.mjs';
const {wallNearCore}=await moduleAt('src/domain/home-defense.ts');

// Ticket 5.3 package B: battle-end gear settlement, owner storage and discharge through the production gameplay domains, the engine
// fixed step and real SQLite commits/restarts. A fixture edit only places the battle (HD map, cargo, bags, a hospital record); every
// outcome, return, loss, delivery, discharge and starter decision below comes from the engine itself.
// R1 (user decision F1): a delivered item is worn only when its matching slot is empty; an occupied slot keeps its item.
const {SQLiteStore}=await moduleAt('src/infrastructure/sqlite-store.ts');
const {createEngine,gameplayDomains}=await moduleAt('tests/foundation-exports.ts');
const {loadGameConfig}=await moduleAt('src/domain/config.ts');
const {validateWorld}=await moduleAt('src/domain/state.ts');
const config=loadGameConfig(JSON.parse(readFileSync('config/game.json','utf8')));
const center=c=>({x:c.x+.5,y:c.y+.5});

function setup(){
 // 8.3b V1: reward rows are gone; rows() lists what the worlds of the accepted batches that reached a successful save show (a batch lost
 // with a failed save or a crash is not listed): each new wave-history row as a run outcome and each new starter grant, once.
 // 8.3a D8 (T7): a tombstone folds on entry to Preparation and the save deletes its custody rows; causesOf() lists the custody intents of
 // the saved batches, so the loss cause of a folded item stays observable.
 const committed=[],committedCustody=[],seen=new Set(),observe=(w,record)=>{for(const r of w.recentWaves){const key='wave:'+r.waveId+':'+r.outcome;if(!seen.has(key)){seen.add(key);if(record)committed.push({kind:'run-outcome',runOutcome:{result:r.outcome,finalStats:structuredClone(r.stats)}});}}for(const g of w.starterGrants)if(!seen.has('starter:'+g.eventId)){seen.add('starter:'+g.eventId);if(record)committed.push({kind:'starter',shares:[{playerId:g.playerId,amount:1}]});}};
 const track=s=>{let pending=[],custodyPending=[];const loaded=s.load().checkpoint?.world;if(loaded)observe(loaded,false);const commit=s.commit.bind(s),save=s.save.bind(s);s.commit=b=>{const r=commit(b);pending.push(structuredClone(b.checkpoint.world));custodyPending.push(...structuredClone(b.custodyInserts??[]));return r;};s.save=kind=>{const r=save(kind);for(const w of pending)observe(w,true);committedCustody.push(...custodyPending);pending=[];custodyPending=[];return r;};return s;};
 const file=join(fixture(),'gear-settlement-runtime.sqlite');let wall=1_000_000,mono=0,store=track(new SQLiteStore(file)),engine,custodyN=0;const clock={wallNow:()=>wall,monotonicNow:()=>mono};
 const start=async()=>{engine=await createEngine({store,config,clock,testMode:true,domains:gameplayDomains()});};
 const dispatch=(command,id,actor)=>engine.dispatch({kind:'simulator',actorId:'sim:'+actor,commandId:'sim:'+id,receivedWallMs:wall},command);
 const admin=(operation,id)=>engine.dispatch({kind:'admin',actorId:'admin',commandId:'admin:'+id,receivedWallMs:wall},operation);
 // One pump = 250 real ms and one 50 ms game step (the first pump after a start only primes the monotonic clock).
 const step=async(n=1)=>{for(let i=0;i<n;i++){wall+=250;mono+=50;await engine.advance(wall,mono);}};
 const world=()=>store.load().checkpoint.world,player=name=>world().players.find(p=>p.name===name),item=id=>world().items.find(i=>i.id===id);
 const commitWorld=(edit,custody)=>{const loaded=store.load(),w=structuredClone(loaded.checkpoint.world);edit(w,custody);validateWorld(w,config);commitWorldBatch(store,w,{expectedRevision:loaded.checkpoint.revision,custodyInserts:custody});store.save('stage');};
 const reopen=async edit=>{await engine.close();store.close();store=track(new SQLiteStore(file));if(edit)commitWorld(edit,[]);store.close();store=track(new SQLiteStore(file));await start();await step();};
 const close=async()=>{await engine?.close().catch(()=>{});try{store.close();}catch{}};
 // Fixture custody rows continue each item's real chain (from = its current location).
 const place=(w,custody,itemValue,to)=>{custody.push({id:'custody_fixture_53_'+(++custodyN),itemId:itemValue.id,ownerId:itemValue.ownerId,from:structuredClone(itemValue.location),to:structuredClone(to),actorId:'fixture',cause:'synthetic-fixture',gameMs:w.gameMs,wallMs:w.lastObservedWallMs});itemValue.location=structuredClone(to);};
 const create=(w,custody,id,owner,catalogId,location)=>{const value={id,ownerId:owner.id,catalogId,condition:100,starter:false,location:structuredClone(location)};w.items.push(value);custody.push({id:'custody_fixture_53_'+(++custodyN),itemId:id,ownerId:owner.id,from:null,to:structuredClone(location),actorId:'fixture',cause:'synthetic-fixture',gameMs:w.gameMs,wallMs:w.lastObservedWallMs});return value;};
 const custodyOf=id=>store.custody(id,500).map(r=>r.cause),causesOf=id=>committedCustody.filter(r=>r.itemId===id).map(r=>r.cause);
 const rows=kind=>committed.filter(r=>r.kind===kind);
 return {file,start,dispatch,admin,step,world,player,item,commitWorld,reopen,close,place,create,custodyOf,causesOf,rows,get store(){return store;},get engine(){return engine;},get wall(){return wall;}};
}
// Joins the named heroes (each receives the normal join starter pistol), then places an empty current HD battle on the home layout.
async function battle(f,names,edit){
 await f.start();for(const name of names)assert.equal((await f.dispatch({type:'join',displayName:name},'join-'+name,name)).ok,true,name);
 await f.reopen((w,rows)=>{w.map={...structuredClone(w.homeMap),kind:'outpost'};w.phase='hero-defense';w.phaseId='phase_settlement_runtime';w.phaseStartedGameMs=w.gameMs;w.phaseDueGameMs=null;w.enemies=[];
  const entry=w.map.entryCells[0];for(const p of w.players){p.deployed=true;p.deployedMapId=w.map.id;p.position=center(entry);p.anchor={...entry};p.defenseAnchor={...entry};p.task=null;}
  const P=name=>w.players.find(p=>p.name===name),starter=name=>w.items.find(i=>i.starter&&i.ownerId===P(name).id),bagCell=w.map.walkable.find(c=>c.x!==entry.x||c.y!==entry.y);
  const hospitalize=(name,untilOffset)=>{const p=P(name);p.lifeState='hospitalized';p.hp=0;p.deployed=false;p.deployedMapId=null;p.position=null;p.anchor=null;p.task=null;p.hospitalAdmissionWallMs=w.lastObservedWallMs;p.hospitalUntilWallMs=w.lastObservedWallMs+untilOffset;p.recoveryReady=untilOffset<=0;};
  const bag=(name,itemValue)=>{const owner=P(name),value={id:'bag_'+itemValue.id,ownerId:owner.id,ownerName:owner.name,cell:{...bagCell},battleId:w.phaseId};w.bags.push(value);f.place(w,rows,itemValue,{kind:'bag',bagId:value.id,battleId:w.phaseId});};
  const cargo=carrier=>({kind:'rescued',carrierId:P(carrier).id,battleId:w.phaseId});
  edit({w,rows,P,starter,hospitalize,bag,cargo});
 });
}
const starterGrantsOf=(w,id)=>w.starterGrants.filter(g=>g.playerId===id).length;

test('5.3 victory stores a patient\'s rescued gear, loses its unpicked bag, and the Preparation discharge delivers it once across restarts without a starter',async()=>{
 const f=setup();try{
  await battle(f,['A','B','C'],({w,rows,P,starter,hospitalize,bag,cargo})=>{
   hospitalize('C',3000);bag('C',starter('C'));
   f.create(w,rows,'rifle_c',P('C'),'rifle',cargo('A'));f.create(w,rows,'shotgun_b',P('B'),'shotgun',cargo('A'));
  });
  const C0=f.player('C'),starterC=f.world().items.find(i=>i.starter&&i.ownerId===C0.id).id,deadline=C0.hospitalUntilWallMs;
  assert.equal(f.world().phase,'hero-defense');assert.equal(f.item('rifle_c').location.kind,'rescued');
  const wallets=()=>Object.fromEntries(f.world().players.map(p=>[p.name,p.resources])),wallets0=wallets();
  await f.step();
  const w1=f.world();assert.equal(w1.phase,'preparation','the empty battle settles a natural victory');assert.equal(f.rows('run-outcome').length,1);
  assert.deepEqual(f.item('rifle_c').location,{kind:'storage',playerId:C0.id},'a hospitalized owner\'s rescued gear waits in storage');
  assert.deepEqual(f.item('shotgun_b').location,{kind:'inventory',playerId:f.player('B').id},'a living eligible owner receives it immediately');
  assert.equal(f.item(starterC),undefined,'an unpicked bag is lost at the battle end; its tombstone folds on entry to Preparation (8.3a D8)');assert.deepEqual(f.causesOf(starterC).slice(-1),['wave-end-uncollected']);assert.deepEqual(f.custodyOf(starterC),[],'the cycle save deletes the custody rows of the folded item');
  const finalStats=f.rows('run-outcome')[0].runOutcome.finalStats;assert.equal(finalStats.gearReturned,2);assert.equal(finalStats.gearLost,1);
  assert.equal(f.player('C').lifeState,'hospitalized');assert.equal(f.player('C').hospitalUntilWallMs,deadline,'the real deadline is unchanged');assert.deepEqual(wallets(),wallets0,'a victory settles gear, never wallets');
  await f.reopen();assert.equal(f.rows('run-outcome').length,1);assert.deepEqual(f.custodyOf('rifle_c'),['synthetic-fixture','wave-end-return'],'restart after the outcome replays nothing');
  for(let i=0;i<40&&f.player('C').lifeState!=='alive';i++)await f.step();
  const C=f.player('C');assert.equal(C.lifeState,'alive');assert.equal(C.deployed,true);assert.ok(f.wall>=deadline);assert.equal(f.world().phase,'preparation');
  assert.deepEqual(f.item('rifle_c').location,{kind:'equipped',playerId:C.id,slot:'weapon'},'storage is delivered at the discharge and the rifle fills the empty weapon slot (R1, F1)');
  assert.deepEqual(f.custodyOf('rifle_c'),['synthetic-fixture','wave-end-return','storage-delivery','equip']);
  assert.equal(starterGrantsOf(f.world(),C.id),1,'only the inventory stick and its join grant remain');assert.equal(f.item(starterC),undefined,'the lost bag never comes back');
  assert.deepEqual(wallets(),wallets0,'the discharge and its delivery change no wallet');
  assert.equal((await f.dispatch({type:'equip',selector:'rifle_c'},'equip-rifle','C')).code,'ALREADY_EQUIPPED','the owner already wears its returned rifle');
  await f.reopen();await f.step(3);
  assert.deepEqual(f.custodyOf('rifle_c'),['synthetic-fixture','wave-end-return','storage-delivery','equip']);assert.equal(starterGrantsOf(f.world(),C.id),1);assert.equal(f.rows('starter').filter(r=>r.shares[0].playerId===C.id).length,2);
  const events=f.world().events.filter(e=>e.kind==='hospital'&&e.text==='discharge'&&e.targetId===C.id);assert.equal(events.length,1,'one discharge');
  // Schema 5 (8.3a): custody is a bounded history window, no longer a load authority, so deleting a row is not a refusal.
 }finally{await f.close();}
});

test('5.3 an owner recovered during the battle stays out of it, cannot reclaim its bag, and gets only its stored gear; a rejoined owner receives storage in Preparation',async()=>{
 const f=setup();try{
  await battle(f,['A','C','D'],({w,rows,P,starter,hospitalize,bag,cargo})=>{
   hospitalize('C',0);f.create(w,rows,'armor_c',P('C'),'armor',{kind:'inventory',playerId:P('C').id});bag('C',w.items.find(i=>i.id==='armor_c'));f.place(w,rows,starter('C'),cargo('A'));
   const d=P('D');f.create(w,rows,'shotgun_d',d,'shotgun',cargo('A'));d.joined=false;d.deployed=false;d.deployedMapId=null;d.position=null;d.anchor=null;d.eligibleWaveId=null;
  });
  const C0=f.player('C'),pistolC=f.world().items.find(i=>i.starter&&i.ownerId===C0.id).id,D0=f.player('D');
  assert.equal(C0.recoveryReady,true);assert.equal(C0.lifeState,'hospitalized','recovery during HD never returns into the battle');assert.equal(f.item('armor_c').location.kind,'bag');
  await f.step();
  assert.equal(f.world().phase,'preparation');assert.equal(f.player('C').lifeState,'hospitalized','the victory step itself discharges nobody');
  assert.equal(f.item('armor_c'),undefined,'the recovered owner\'s bag still on the field is lost, never reclaimed; its tombstone folds (8.3a D8)');assert.equal(f.causesOf('armor_c').at(-1),'wave-end-uncollected');
  assert.deepEqual(f.item(pistolC).location,{kind:'storage',playerId:C0.id});assert.deepEqual(f.item('shotgun_d').location,{kind:'storage',playerId:D0.id},'a departed owner\'s rescued gear waits in storage');
  await f.step();
  assert.equal(f.player('C').lifeState,'alive','discharged on the next running Preparation step');assert.deepEqual(f.item(pistolC).location,{kind:'equipped',playerId:C0.id,slot:'weapon'},'its stored pistol fills the empty weapon slot');
  assert.equal(starterGrantsOf(f.world(),C0.id),2,'its stored pistol counts before the starter check');assert.equal(f.item('armor_c'),undefined);
  await f.step(2);assert.deepEqual(f.item('shotgun_d').location,{kind:'storage',playerId:D0.id},'not delivered while the owner is away');
  assert.equal((await f.dispatch({type:'join',displayName:'D'},'rejoin-D','D')).code,'JOINED');assert.equal(f.player('D').deployed,true);
  await f.step();
  assert.deepEqual(f.item('shotgun_d').location,{kind:'inventory',playerId:D0.id},'delivered at the rejoined owner\'s Preparation deployment; its weapon slot is taken, so it stays in inventory');
  const worn=f.world().items.find(i=>i.location.kind==='equipped'&&i.location.playerId===D0.id&&i.location.slot==='weapon');assert.ok(worn?.starter,'the occupied slot keeps its join starter');assert.deepEqual(f.custodyOf('shotgun_d'),['synthetic-fixture','wave-end-return','storage-delivery']);
  assert.equal(f.world().events.filter(e=>e.kind==='gear-return'&&e.targetId===D0.id).length,1);
  await f.reopen();await f.step(3);assert.deepEqual(f.custodyOf('shotgun_d'),['synthetic-fixture','wave-end-return','storage-delivery']);assert.deepEqual(f.custodyOf(pistolC).filter(c=>c==='storage-delivery'),['storage-delivery']);
 }finally{await f.close();}
});

test('5.3 core defeat loses every unreturned battle item and stored gear, keeps permanent profiles and hospital deadlines, and starts each profile once per run',async()=>{
 const f=setup();try{
  await battle(f,['A','B','C'],({w,rows,P,starter,hospitalize,bag,cargo})=>{
   const a=P('A');a.level=4;a.xp=77;a.skills={shooting:3,endurance:2,medicine:1};a.unlocks=['pistol','shotgun','rifle'];a.achievements=['first-wave'];
   const b=P('B');b.lifeState='wounded';b.hp=0;b.bleedDueGameMs=w.gameMs+config.injury.bleedGameMs;
   hospitalize('C',0);bag('C',starter('C'));f.create(w,rows,'rifle_c_stored',P('C'),'rifle',{kind:'storage',playerId:P('C').id});
   f.create(w,rows,'rifle_b',b,'rifle',cargo('A'));w.core.hp=0;
  });
  const before=f.world(),A0=before.players.find(p=>p.name==='A'),C0=before.players.find(p=>p.name==='C'),oldItems=before.items.map(i=>i.id),oldMap=before.map.id;
  await f.step();
  const w=f.world(),outcome=f.rows('run-outcome')[0].runOutcome;assert.equal(outcome.result,'defeat');assert.notEqual(w.runId,before.runId);assert.equal(w.wave,1);assert.notEqual(w.map.id,oldMap);
  // 8.3a D8 (T7): every old item became a tombstone in this settlement and folded on entry to Preparation; the causes are the saved intents.
  for(const id of oldItems){assert.equal(f.item(id),undefined,id+' is lost and folded');assert.deepEqual(f.custodyOf(id),[],id+': custody rows deleted by the cycle save');}
  const cause=id=>f.causesOf(id).at(-1);
  assert.equal(cause('rifle_b'),'defeat-carried-loss');assert.equal(cause('rifle_c_stored'),'run-reset');assert.equal(cause(before.items.find(i=>i.starter&&i.ownerId===C0.id).id),'wave-end-uncollected');
  assert.equal(cause(before.items.find(i=>i.starter&&i.ownerId===before.players.find(p=>p.name==='B').id).id),'wave-end-wounded-loss');assert.equal(cause(before.items.find(i=>i.starter&&i.ownerId===A0.id).id),'run-reset');
  assert.equal(outcome.finalStats.gearLost,oldItems.length);
  const a=w.players.find(p=>p.id===A0.id);assert.deepEqual([a.level,a.xp,a.skills,a.unlocks,a.achievements],[1,0,{shooting:3,endurance:2,medicine:1},['pistol','shotgun','rifle','stick'],['first-wave']],'the run level resets, the legacy profile survives the defeat');
  const B=w.players.find(p=>p.name==='B');assert.equal(B.lifeState,'hospitalized','the wounded hero is evacuated before the run reset');assert.equal(w.events.filter(e=>e.kind==='hospital'&&e.text==='evacuation'&&e.targetId===B.id).length,1);
  for(const p of w.players){assert.equal(starterGrantsOf(w,p.id),2,p.name+': one run-reset starter pair');assert.ok(p.deployedMapId===null||p.deployedMapId===w.map.id);}
  assert.equal(w.bags.length,0);assert.equal(w.items.some(i=>i.location.kind==='rescued'||i.location.kind==='bag'),false);
  for(const p of w.players){assert.deepEqual(p.resources,{coins:config.starter.coins,ore:config.starter.ore,medkits:config.starter.medkits},p.name+': the run reset restores the starting wallet');assert.deepEqual(p.consumables??{},{});}
  await f.step();const C=f.player('C');assert.equal(C.lifeState,'alive','the ready patient is discharged in the new run\'s Preparation');assert.equal(starterGrantsOf(f.world(),C.id),2,'its run-reset starter is usable: no discharge starter');
  await f.reopen();await f.step(2);assert.equal(f.rows('run-outcome').length,1);for(const p of f.world().players)assert.equal(starterGrantsOf(f.world(),p.id),2);assert.equal(f.world().players.length,3,'no profile is deleted');
 }finally{await f.close();}
});

// 8.3a (T3/T8/T9): the outcome is written by the cycle save on entry to Preparation, where the first ABORT fires. The discharge is
// accepted in memory; the second ABORT fires in the save of the next save point (the automatic pause once A and C are passive).
// Each time the file keeps the previous save and the engine freezes on it.
test('5.3 SQLite abort at the outcome and at the discharge keeps the previous boundary; the replay settles and discharges exactly once',async()=>{
 const f=setup();try{
  await battle(f,['A','C'],({w,rows,P,starter,hospitalize,cargo})=>{hospitalize('C',0);f.place(w,rows,starter('C'),cargo('A'));});
  const C0=f.player('C'),pistolC=f.world().items.find(i=>i.starter&&i.ownerId===C0.id).id,boundary=f.store.saved();
  const outcomeFault=sqliteTriggerFault(f.store,"CREATE TRIGGER settlement_world_abort BEFORE INSERT ON world BEGIN SELECT RAISE(ABORT,'settlement-fixture'); END");
  await f.step();assert.equal(outcomeFault(),1);assert.equal(f.engine.adminSnapshot().admin.lastErrorCode,'STORAGE_UNAVAILABLE');assert.deepEqual(f.store.saved(),boundary,'the aborted outcome leaves the HD boundary');
  await f.reopen();assert.equal(f.world().phase,'hero-defense');assert.equal(f.item(pistolC).location.kind,'rescued');assert.equal(f.rows('run-outcome').length,0);
  await f.step();assert.equal(f.world().phase,'preparation');assert.equal(f.rows('run-outcome').length,1);assert.deepEqual(f.item(pistolC).location,{kind:'storage',playerId:C0.id});
  const stored=f.store.saved(),dischargeFault=sqliteTriggerFault(f.store,"CREATE TRIGGER discharge_world_abort BEFORE INSERT ON world BEGIN SELECT RAISE(ABORT,'discharge-fixture'); END");
  await f.step();assert.equal(dischargeFault(),0);assert.equal(f.player('C').lifeState,'alive','the discharge is accepted in memory');
  for(const name of ['A','C'])await f.admin({type:'admin-player-activity',playerId:f.player(name).id,mode:'manual-passive'},'discharge-pause-'+name);
  assert.equal(dischargeFault(),1);assert.equal(f.engine.adminSnapshot().admin.lastErrorCode,'STORAGE_UNAVAILABLE');assert.deepEqual(f.store.saved(),stored,'the aborted discharge leaves the patient, its storage and its grants unchanged');
  await f.reopen();assert.equal(f.player('C').lifeState,'hospitalized');assert.equal(f.item(pistolC).location.kind,'storage');
  await f.step();assert.equal(f.player('C').lifeState,'alive');assert.deepEqual(f.item(pistolC).location,{kind:'equipped',playerId:C0.id,slot:'weapon'});
  assert.deepEqual(f.custodyOf(pistolC).filter(c=>c==='wave-end-return'||c==='storage-delivery'),['wave-end-return','storage-delivery']);assert.equal(starterGrantsOf(f.world(),C0.id),2);assert.equal(f.rows('run-outcome').length,1);
 }finally{await f.close();}
});
