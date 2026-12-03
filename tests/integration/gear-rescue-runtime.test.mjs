import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {fixture,moduleAt,sqliteTriggerFault,commitWorld as commitWorldBatch} from '../helpers.mjs';
const {wallNearCore}=await moduleAt('src/domain/home-defense.ts');

const {SQLiteStore}=await moduleAt('src/infrastructure/sqlite-store.ts');
const {createEngine,gameplayDomains}=await moduleAt('tests/foundation-exports.ts');
const {loadGameConfig}=await moduleAt('src/domain/config.ts');
const {validateWorld}=await moduleAt('src/domain/state.ts');
const {isWalkable}=await moduleAt('src/domain/map.ts');
const {formatCoordinate}=await moduleAt('src/shared/coordinates.ts');
const {parseRussianCommand}=await moduleAt('src/adapters/command-parser.ts');
const config=loadGameConfig(JSON.parse(readFileSync('config/game.json','utf8')));
const center=c=>({x:c.x+.5,y:c.y+.5});
function lane(map,wall){for(const {x,y} of map.walkable){if(y<1||y>=wall.y-3)continue;let ok=true;for(let dx=0;dx<4;dx++)if(!isWalkable(map,{x:x+dx,y})||!isWalkable(map,{x:x+dx,y:y-1}))ok=false;if(ok)return {L:{x,y},M:{x:x+1,y},R:{x:x+2,y},U:{x,y:y-1},UM:{x:x+1,y:y-1}};}throw new Error('no walkable lane');}
function setup(){
 const file=join(fixture(),'gear-rescue-runtime.sqlite');let wall=1_000_000,mono=0,store=new SQLiteStore(file),clock={wallNow:()=>wall,monotonicNow:()=>mono};
 let engine;
 const start=async()=>engine=await createEngine({store,config,clock,testMode:true,domains:gameplayDomains()});
 const dispatch=(command,id,actor='A')=>engine.dispatch({kind:'simulator',actorId:'sim:'+actor,commandId:'sim:'+id,receivedWallMs:wall},command);
 const admin=(operation,id)=>engine.dispatch({kind:'admin',actorId:'admin',commandId:'admin:'+id,receivedWallMs:wall,expected:{mapId:engine.publicSnapshot().map.id,phaseId:engine.publicSnapshot().run.phaseId}},operation);
 const step=async(n=1)=>{for(let i=0;i<n;i++){wall+=250;mono+=50;await engine.advance(wall,mono);}};
 const world=()=>store.load().checkpoint.world,snapshot=()=>engine.publicSnapshot(),player=name=>world().players.find(p=>p.name===name),view=name=>snapshot().players.find(p=>p.name===name);
 const commitWorld=(edit,extraCustody=[])=>{const loaded=store.load(),w=structuredClone(loaded.checkpoint.world);edit(w);validateWorld(w,config);commitWorldBatch(store,w,{expectedRevision:loaded.checkpoint.revision,custodyInserts:extraCustody});store.save('stage');};
 const reopen=async(edit=()=>{},extraCustody=[])=>{await engine.close();store.close();store=new SQLiteStore(file);commitWorld(edit,extraCustody);store.close();store=new SQLiteStore(file);await start();await step();};
 const addBags=()=>{const w=world(),cells=lane(w.homeMap,wallNearCore(w).cell);return {w,cells,seed:(ownerName,catalogId,id,condition=100)=>{const owner=w.players.find(p=>p.name===ownerName),bag={id:'bag_'+id,ownerId:owner.id,ownerName:owner.name,cell:{...cells.M},battleId:w.phaseId},item={id,ownerId:owner.id,catalogId,condition,starter:false,location:{kind:'bag',bagId:bag.id,battleId:bag.battleId}};w.bags.push(bag);w.items.push(item);return {bag,item,custody:{id:'fixture_custody_'+id,itemId:id,ownerId:owner.id,from:null,to:structuredClone(item.location),actorId:owner.id,cause:'synthetic-fixture',gameMs:w.gameMs,wallMs:w.lastObservedWallMs}};}};};
 const commitCandidate=(w,custodyInserts=[])=>{validateWorld(w,config);const loaded=store.load();commitWorldBatch(store,w,{expectedRevision:loaded.checkpoint.revision,custodyInserts});store.save('stage');};
 return {file,start,dispatch,admin,step,world,snapshot,player,view,reopen,commitWorld,commitCandidate,addBags,get store(){return store},get engine(){return engine},async close(){await engine?.close();store.close();}};
}
async function enterHD(f,names=['A','B','C']){await f.start();for(const name of names)assert.equal((await f.dispatch({type:'join',displayName:name},'join-'+name,name)).ok,true);await f.reopen(w=>{w.map={...structuredClone(w.homeMap),kind:'outpost'};w.phase='hero-defense';w.phaseId='phase_gear_runtime';w.phaseStartedGameMs=w.gameMs;w.phaseDueGameMs=null;const cells=lane(w.map,wallNearCore(w).cell);for(const p of w.players){p.deployed=true;p.deployedMapId=w.map.id;p.position=center(cells.M);p.anchor={...cells.M};p.defenseAnchor={...cells.M};p.task=null;}w.bags=[];});}

test('serialized pickup and queued departure survive restart, then victory settles cargo for its owners',async()=>{
 const f=setup();try{
  await enterHD(f);const {w:seedWorld,seed,cells}=f.addBags(),r1=seed('B','rifle','original_rifle',73),r2=seed('C','armor','original_armor',64);f.commitCandidate(seedWorld,[r1.custody,r2.custody]);await f.reopen();
  const initial=f.snapshot(),carrier=initial.players.find(p=>p.name==='A'),bags=initial.bags;assert.equal(bags.length,2);assert.ok(bags.every(b=>b.pickupAvailable));assert.equal(initial.players.find(p=>p.name==='A').rescuedItems.length,0);
  const ambiguous=await f.dispatch({type:'pickup',selector:cells.M},'ambiguous-pick','A');assert.equal(ambiguous.code,'AMBIGUOUS_TARGET');assert.equal(f.world().bags.length,2);assert.equal(f.world().items.find(i=>i.id==='original_rifle').location.kind,'bag');
  await f.reopen();assert.equal(f.world().phaseId,'phase_gear_runtime');
  const bagA=f.world().bags.find(b=>b.id===r1.bag.id),pickedCtx={kind:'simulator',actorId:'sim:A',commandId:'sim:pick-rifle',receivedWallMs:1_000_250};const pickup=await Promise.all([f.engine.dispatch(pickedCtx,{type:'pickup',selector:bagA.id}),f.engine.dispatch(pickedCtx,{type:'pickup',selector:bagA.id})]);assert.deepEqual(pickup[0],pickup[1]);assert.equal(pickup[0].code,'BAG_PICKED_UP');
  assert.equal(f.world().bags.some(b=>b.id===bagA.id),false);assert.deepEqual(f.world().items.find(i=>i.id==='original_rifle').location,{kind:'rescued',carrierId:carrier.id,battleId:'phase_gear_runtime'});assert.deepEqual(f.engine.custody('original_rifle').map(c=>[c.from?.kind??null,c.to.kind,c.cause]),[[null,'bag','synthetic-fixture'],['bag','rescued','rescue-pickup']]);
  const replay=await f.dispatch({type:'pickup',selector:bagA.id},'pick-rifle','A');assert.deepEqual(replay,pickup[0]);assert.equal(f.view('A').rescuedItems[0].id,'original_rifle');assert.equal(f.view('A').rescuedItems[0].ownerId,f.player('B').id);assert.equal(f.view('A').rescuedItems[0].condition,73);assert.equal(f.snapshot().bags.length,1);
  const secondBag=f.snapshot().bags[0];assert.equal((await f.dispatch({type:'pickup',selector:secondBag.id},'pick-armor','A')).code,'BAG_PICKED_UP');assert.equal(f.view('A').rescuedItems.length,2);assert.equal(f.snapshot().bags.length,0);
  const forbidden=await f.dispatch({type:'equip',selector:'original_rifle'},'foreign-equip','A');assert.equal(forbidden.code,'FOREIGN_ITEM');assert.equal(f.world().items.find(i=>i.id==='original_rifle').location.kind,'rescued');
  const beforeUse={hp:f.player('A').hp,resources:structuredClone(f.player('A').resources),consumables:structuredClone(f.player('A').consumables??{}),cargo:structuredClone(f.view('A').rescuedItems),custody:f.engine.custody('original_rifle')};
  for(const [selector,receipt] of [['original_rifle','foreign-use-item-id'],['rifle','foreign-use-catalog']]){const use=await f.dispatch({type:'use-consumable',catalogId:selector},receipt,'A');assert.equal(use.code,'ITEM_UNAVAILABLE',JSON.stringify(use));assert.ok(use.message.length>0);assert.equal(f.player('A').hp,beforeUse.hp);assert.deepEqual(f.player('A').resources,beforeUse.resources);assert.deepEqual(f.player('A').consumables??{},beforeUse.consumables);assert.deepEqual(f.view('A').rescuedItems,beforeUse.cargo);assert.deepEqual(f.engine.custody('original_rifle'),beforeUse.custody);}
  await f.reopen();
  const departure=await f.dispatch({type:'leave'},'leave-A','A');
  assert.equal(departure.code,'LEAVE_SCHEDULED');
  await f.reopen();
  assert.deepEqual(await f.dispatch({type:'leave'},'leave-A','A'),departure);
  assert.equal(f.player('A').joined,true);
  assert.deepEqual(f.view('A').rescuedItems.map(i=>i.id).sort(),['original_armor','original_rifle']);
  assert.equal(f.snapshot().bags.length,0);
  assert.equal((await f.admin({type:'admin-run',action:'win'},'cargo-victory')).ok,true);
  assert.equal(f.world().phase,'preparation');
  assert.equal(f.view('A'),undefined);
  assert.equal(f.player('A').leavePending,undefined);
  assert.equal(f.player('A').victories.count,1,'the departing hero earns credit for the completed cycle');
  for(const [id,ownerName] of [['original_rifle','B'],['original_armor','C']]){
   const history=f.engine.custody(id);
   assert.deepEqual(history.map(c=>c.to.kind),['bag','rescued','inventory']);
   assert.equal(history.at(-1).to.playerId,f.player(ownerName).id);
  }
 }finally{await f.close();}
});

test('a scheduled departure keeps incoming revive channels until the cycle boundary',async()=>{
 const f=setup();try{
  await enterHD(f,['A','B']);await f.reopen(w=>{const target=w.players.find(p=>p.name==='A'),rescuer=w.players.find(p=>p.name==='B'),cells=lane(w.map,wallNearCore(w).cell);target.lifeState='wounded';target.hp=0;target.bleedDueGameMs=w.gameMs+45000;rescuer.resources.medkits=0;rescuer.task={id:'task_revive_A',kind:'revive',targetCell:{...cells.M},targetId:target.id,startedGameMs:w.gameMs,dueGameMs:w.gameMs+8000,mapId:w.map.id,phaseId:w.phaseId,escrow:{coins:0,ore:0,medkits:1},reservations:['reserve_revive_A'],output:{resources:{coins:0,ore:0,medkits:0},xp:0,skillRanks:{}}};w.reservations.push({id:'reserve_revive_A',taskId:'task_revive_A',playerId:rescuer.id,mapId:w.map.id,cell:null,targetId:target.id});});
  const left=await f.dispatch({type:'leave'},'leave-wounded-A','A');
  assert.equal(left.code,'LEAVE_SCHEDULED');
  assert.equal(f.player('B').task.kind,'revive');
  assert.equal(f.player('B').resources.medkits,0);
  assert.equal(f.world().reservations.length,1);
  assert.equal(f.player('A').lifeState,'wounded');
  assert.deepEqual(await f.dispatch({type:'leave'},'leave-wounded-A','A'),left);
  assert.equal((await f.admin({type:'admin-run',action:'win'},'wounded-leave-victory')).ok,true);
  assert.equal(f.player('B').task,null);
  assert.equal(f.player('B').resources.medkits,1);
  assert.deepEqual(f.world().reservations,[]);
  assert.equal(f.player('A').lifeState,'hospitalized');
  assert.equal(f.player('A').joined,false);
 }finally{await f.close();}
});


test('bleed-out before the cycle boundary drops the same gear with or without a queued departure',async()=>{
 for(const leave of [true,false]){
  const f=setup();try{
   await enterHD(f,['A','B']);let body;await f.reopen(w=>{const a=w.players.find(p=>p.name==='A');a.lifeState='wounded';a.hp=0;a.task=null;a.bleedDueGameMs=w.gameMs+config.injury.bleedGameMs;body={x:Math.floor(a.position.x),y:Math.floor(a.position.y)};const far=[...w.map.walkable].sort((p,q)=>Math.hypot(q.x-body.x,q.y-body.y)-Math.hypot(p.x-body.x,p.y-body.y))[0];w.enemies=[{id:'idle_far_enemy',kind:'runner',position:{x:far.x+.5,y:far.y+.5},hp:100,maxHp:100,routeId:'hd-main',damage:0,speedCellsPerGameSecond:0,attackIntervalGameMs:10000,attackRangeCells:1,resistances:[],routeProgress:0,targetId:null,effects:[]}];});
   const id=f.player('A').id,own=()=>f.world().items.filter(i=>i.ownerId===id).map(i=>i.catalogId+'@'+i.location.kind).sort();
   assert.deepEqual(own(),['pistol@equipped','stick@inventory']);
   if(leave){
    assert.equal((await f.dispatch({type:'leave'},'leave-wounded-gear','A')).code,'LEAVE_SCHEDULED');
    assert.deepEqual(own(),['pistol@equipped','stick@inventory']);
    assert.equal(f.player('A').lifeState,'wounded');
   }
   await f.step(Math.ceil(config.injury.bleedGameMs/50)+2)
   const a=f.player('A'),bags=f.snapshot().bags;assert.equal(a.lifeState,'hospitalized',leave?'left':'stayed');assert.equal(a.joined,true);assert.equal(a.leavePending,leave?true:undefined);
   assert.deepEqual(own(),['pistol@bag','stick@bag'],leave?'left':'stayed');assert.equal(bags.length,1);assert.equal(bags[0].ownerId,id);assert.deepEqual(bags[0].cell,body);assert.deepEqual(bags[0].items.map(i=>i.catalogId).sort(),['pistol','stick']);
   assert.equal(f.world().events.filter(e=>e.kind==='hospital'&&e.targetId===id).length,1);
  }finally{await f.close();}
 }
});

test('SQLite pickup commit failure publishes no custody, bag removal, or success receipt',async()=>{
 const f=setup();try{
  await enterHD(f,['A']);const {w:seedWorld,seed}=f.addBags(),entry=seed('A','rifle','fault_rifle',51);f.commitCandidate(seedWorld,[entry.custody]);await f.reopen();f.store.save('stage');const before=f.store.saved(),beforeFrame=f.snapshot();
  const fired=sqliteTriggerFault(f.store,"CREATE TRIGGER pickup_world_abort BEFORE INSERT ON world BEGIN SELECT RAISE(ABORT,'pickup-fixture'); END");assert.equal((await f.dispatch({type:'pickup',selector:entry.bag.id},'fault-pickup','A')).code,'BAG_PICKED_UP');assert.equal(fired(),0);const result=await f.admin({type:'admin-player-activity',playerId:f.player('A').id,mode:'manual-passive'},'fault-pickup-pause');assert.equal(fired(),1);assert.equal(result.code,'STORAGE_UNAVAILABLE');assert.deepEqual(f.store.saved(),before);assert.equal(f.engine.publicSnapshot().players[0].rescuedItems.length,beforeFrame.players[0].rescuedItems.length);assert.equal(f.engine.publicSnapshot().bags.length,beforeFrame.bags.length);
 }finally{await f.close();}
 const reopened=new SQLiteStore(f.file);try{assert.equal(reopened.findReceipt('sim:fault-pickup'),null);assert.equal(reopened.load().checkpoint.world.items.find(i=>i.id==='fault_rifle').location.kind,'bag');assert.equal(reopened.custody('fault_rifle').length,1);}finally{reopened.close();}
});

test('different actors racing for one bag commit one custody winner and one safe refusal',async()=>{
 const f=setup();try{
  await enterHD(f,['A','B']);const {w,seed}=f.addBags(),entry=seed('B','rifle','race_rifle',88);f.commitCandidate(w,[entry.custody]);await f.reopen();
  const [a,b]=await Promise.all([f.dispatch({type:'pickup',selector:entry.bag.id},'race-a','A'),f.dispatch({type:'pickup',selector:entry.bag.id},'race-b','B')]);const results=[a,b],successes=results.filter(r=>r.code==='BAG_PICKED_UP'),refusals=results.filter(r=>r.code!=='BAG_PICKED_UP');assert.equal(successes.length,1,JSON.stringify(results));assert.equal(refusals.length,1,JSON.stringify(results));assert.equal(refusals[0].code,'NO_TARGET');assert.equal(f.engine.custody('race_rifle').length,2);assert.equal(f.world().bags.length,0);
  const winner=results[0].code==='BAG_PICKED_UP'?'A':'B',loser=winner==='A'?'B':'A';assert.equal(f.view(winner).rescuedItems[0].id,'race_rifle');assert.equal(f.view(loser).rescuedItems.length,0);
 }finally{await f.close();}
});

test('restored Preparation cargo stays with its carrier when departure is queued',async()=>{
 const f=setup();try{
  await f.start();assert.equal((await f.dispatch({type:'join',displayName:'A'},'prep-cargo-join-A','A')).code,'JOINED');const w=f.world(),carrier=w.players.find(p=>p.name==='A'),id='preparation_rescue_cargo',location={kind:'rescued',carrierId:carrier.id,battleId:w.phaseId};w.items.push({id,ownerId:carrier.id,catalogId:'rifle',condition:100,starter:false,location});const custody={id:'fixture_custody_'+id,itemId:id,ownerId:carrier.id,from:null,to:structuredClone(location),actorId:carrier.id,cause:'synthetic-restored-preparation',gameMs:w.gameMs,wallMs:w.lastObservedWallMs};f.commitCandidate(w,[custody]);await f.reopen();const before={item:structuredClone(f.world().items.find(i=>i.id===id)),player:structuredClone(f.player('A')),task:structuredClone(f.player('A').task),resources:structuredClone(f.player('A').resources),custody:f.engine.custody(id)};assert.equal(f.world().phase,'preparation');assert.equal(f.snapshot().bags.length,0);
  const leave=await f.dispatch({type:'leave'},'prep-cargo-leave','A');assert.equal(leave.code,'LEAVE_SCHEDULED');assert.deepEqual(f.world().items.find(i=>i.id===id),before.item);assert.equal(f.player('A').joined,before.player.joined);assert.equal(f.player('A').deployed,before.player.deployed);assert.deepEqual(f.player('A').task,before.task);assert.deepEqual(f.player('A').resources,before.resources);assert.deepEqual(f.engine.custody(id),before.custody);assert.equal(f.snapshot().bags.length,0);
 }finally{await f.close();}
});

test('forced defeat removes a departing hero’s gear and rescue cargo before completing departure',async()=>{
 const f=setup();try{
  await enterHD(f,['A','B']);const {w,seed}=f.addBags(),entry=seed('B','rifle','leave_cargo_only'),carrier=w.players.find(p=>p.name==='A'),inventoryId='leave_personal_inventory',inventoryLocation={kind:'inventory',playerId:carrier.id},personalCustody={id:'fixture_custody_'+inventoryId,itemId:inventoryId,ownerId:carrier.id,from:null,to:inventoryLocation,actorId:carrier.id,cause:'synthetic-fixture',gameMs:w.gameMs,wallMs:w.lastObservedWallMs};w.items.push({id:inventoryId,ownerId:carrier.id,catalogId:'armor',condition:77,starter:false,location:inventoryLocation});f.commitCandidate(w,[entry.custody,personalCustody]);await f.reopen();assert.equal((await f.dispatch({type:'pickup',selector:entry.bag.id},'pick-for-cargo-only-leave','A')).code,'BAG_PICKED_UP');
  const personal=()=>f.world().items.filter(i=>i.ownerId===carrier.id&&['inventory','equipped','storage'].includes(i.location.kind));
  const personalIds=personal().map(i=>i.id);
  const left=await f.dispatch({type:'leave'},'cargo-only-leave','A');
  assert.equal(left.code,'LEAVE_SCHEDULED');
  assert.equal(f.player('A').deployed,true);
  assert.equal(f.world().items.find(i=>i.id===entry.item.id).location.kind,'rescued');
  const teammateItems=f.world().items.filter(i=>i.ownerId===f.player('B').id&&i.id!==entry.item.id).map(i=>i.id);
  assert.equal((await f.admin({type:'admin-run',action:'restart'},'depart-on-defeat')).ok,true);
  assert.equal(f.world().recentWaves.at(-1).outcome,'defeat');
  assert.equal(f.player('A').joined,false);
  assert.equal(f.player('A').deployed,false);
  assert.equal(f.player('A').leavePending,undefined);
  const lostIds=[...personalIds,...teammateItems,entry.item.id];
  assert.ok(f.world().items.every(i=>!lostIds.includes(i.id)));
  const starter=structuredClone(personal());
  assert.deepEqual(starter.map(i=>[i.catalogId,i.starter]),[['pistol',true],['stick',true]]);
  await f.reopen();
  assert.equal(f.player('A').joined,false);
  assert.deepEqual(personal(),starter);
  assert.equal((await f.admin({type:'admin-run',action:'restart'},'defeat-while-away')).ok,true);
  assert.deepEqual(personal(),starter);
  assert.equal((await f.dispatch({type:'join'},'return-after-defeat','A')).code,'JOINED');
  assert.equal(f.player('A').deployed,true);
  assert.deepEqual(personal(),starter);
 }finally{await f.close();}
});

test('SQLite abort while saving queued departure preserves incoming medical channels and custody',async()=>{
 const f=setup();try{
  await enterHD(f,['A','B']);const {w,seed}=f.addBags(),entry=seed('B','rifle','leave_abort_cargo');f.commitCandidate(w,[entry.custody]);await f.reopen();assert.equal((await f.dispatch({type:'pickup',selector:entry.bag.id},'pick-before-leave-abort','A')).code,'BAG_PICKED_UP');
  await f.reopen(w=>{const a=w.players.find(p=>p.name==='A');a.lifeState='wounded';a.hp=0;a.task=null;a.bleedDueGameMs=w.gameMs+config.injury.bleedGameMs;});const started=await f.dispatch({type:'revive',selector:f.player('A').id},'incoming-revive-before-abort','B');assert.equal(started.code,'TASK_STARTED',JSON.stringify(started));
  // The revive is saved before departure is requested. The next explicit pause writes the pending departure.
  // A SQLite ABORT freezes the engine at the save that still contains the active revive.
  f.store.save('stage');
  const before=f.store.load(),beforeFrame=f.snapshot(),beforeCustody=f.engine.custody(entry.item.id),beforeEvents=structuredClone(f.world().events);assert.equal(f.store.findReceipt('sim:leave-abort'),null);const reviver=before.checkpoint.world.players.find(p=>p.name==='B'),patient=before.checkpoint.world.players.find(p=>p.name==='A');assert.equal(reviver.task?.kind,'revive');assert.equal(patient.deployed,true);
  const fired=sqliteTriggerFault(f.store,"CREATE TRIGGER leave_world_abort BEFORE INSERT ON world BEGIN SELECT RAISE(ABORT,'leave-fixture'); END"),left=await f.dispatch({type:'leave'},'leave-abort','A');assert.equal(left.ok,true,JSON.stringify(left));assert.equal(fired(),0);const result=await f.admin({type:'admin-time',paused:true},'leave-abort-pause');assert.equal(fired(),1);assert.equal(result.code,'STORAGE_UNAVAILABLE');const saved=f.store.saved();assert.equal(saved.revision,before.checkpoint.revision);assert.deepEqual(saved.world,before.checkpoint.world);assert.deepEqual(saved.world.events,beforeEvents);assert.deepEqual(f.snapshot().players,beforeFrame.players);assert.deepEqual(f.snapshot().bags,beforeFrame.bags);assert.deepEqual(f.snapshot().events,beforeFrame.events);const savedA=saved.world.players.find(p=>p.name==='A'),savedB=saved.world.players.find(p=>p.name==='B');assert.equal(savedA.joined,true);assert.equal(savedA.deployed,true);assert.equal(savedA.leavePending,undefined);assert.deepEqual(savedB.task,reviver.task);assert.equal(savedB.resources.medkits,reviver.resources.medkits);assert.deepEqual(saved.world.reservations,before.checkpoint.world.reservations);
  await f.reopen();assert.equal(f.player('A').joined,true);assert.equal(f.player('A').deployed,true);assert.deepEqual(f.player('B').task,reviver.task);assert.equal(f.player('B').resources.medkits,reviver.resources.medkits);assert.deepEqual(f.world().reservations,before.checkpoint.world.reservations);assert.equal(f.world().items.find(i=>i.id===entry.item.id).location.kind,'rescued');assert.deepEqual(f.engine.custody(entry.item.id),beforeCustody);assert.deepEqual(f.world().events,beforeEvents);assert.equal(f.store.findReceipt('sim:leave-abort'),null);
 }finally{await f.close();}
});

test('stale-battle bag projects unavailable and authoritative pickup refuses without custody changes',async()=>{
 const f=setup();try{
  await enterHD(f,['A']);const {w,seed}=f.addBags(),entry=seed('A','rifle','stale_battle_bag');entry.bag.battleId='phase_stale';entry.item.location.battleId='phase_stale';entry.custody.to=structuredClone(entry.item.location);f.commitCandidate(w,[entry.custody]);await f.reopen();const bag=f.snapshot().bags.find(b=>b.id===entry.bag.id),before={item:structuredClone(f.world().items.find(i=>i.id===entry.item.id)),custody:f.engine.custody(entry.item.id)};assert.equal(bag.pickupAvailable,false);const result=await f.dispatch({type:'pickup',selector:entry.bag.id},'stale-battle-pickup','A');assert.equal(result.code,'NO_TARGET');assert.deepEqual(f.world().items.find(i=>i.id===entry.item.id),before.item);assert.deepEqual(f.engine.custody(entry.item.id),before.custody);assert.equal(f.snapshot().bags.some(b=>b.id===entry.bag.id),true);
 }finally{await f.close();}
});

test('fractional one-cell boundary separates immediate pickup and walking',async()=>{
 const f=setup();try{
  await enterHD(f,['A']);const {w,seed,cells}=f.addBags(),entries=['fraction_exact','fraction_inside','fraction_outside'].map(id=>seed('A','rifle',id));f.commitCandidate(w,entries.map(x=>x.custody));await f.reopen();const playerId=f.player('A').id;
  const setX=async(x,id)=>{await f.reopen(w=>{w.players.find(p=>p.id===playerId).position={x,y:cells.M.y+.5};});return f.snapshot().bags.find(b=>b.id===id).pickupAvailable;};
  assert.equal(await setX(cells.M.x-.5,entries[0].bag.id),true,'exactly one cell is available');assert.equal((await f.dispatch({type:'pickup',selector:entries[0].bag.id},'fraction-exact','A')).code,'BAG_PICKED_UP');
  assert.equal(await setX(cells.M.x-.5+5e-10,entries[1].bag.id),true,'just inside the existing 1e-9 tolerance is available');assert.equal((await f.dispatch({type:'pickup',selector:entries[1].bag.id},'fraction-inside','A')).code,'BAG_PICKED_UP');
  assert.equal(await setX(cells.M.x-.5-2e-9,entries[2].bag.id),false,'just outside the existing tolerance is unavailable');const before={item:structuredClone(f.world().items.find(i=>i.id===entries[2].item.id)),bag:structuredClone(f.snapshot().bags.find(b=>b.id===entries[2].bag.id)),cargo:structuredClone(f.view('A').rescuedItems),custody:f.engine.custody(entries[2].item.id)};assert.equal((await f.dispatch({type:'pickup',selector:entries[2].bag.id},'fraction-outside','A')).code,'PICKUP_WALKING');assert.deepEqual(f.world().items.find(i=>i.id===entries[2].item.id),before.item);assert.deepEqual(f.snapshot().bags.find(b=>b.id===entries[2].bag.id),before.bag);assert.deepEqual(f.view('A').rescuedItems,before.cargo);assert.deepEqual(f.engine.custody(entries[2].item.id),before.custody);
 }finally{await f.close();}
});

test('engine accepts omitted and cell selectors and preserves ambiguity for multiple bags in one cell',async()=>{
 const f=setup();try{
  await enterHD(f,['A','B','C']);let {w,seed,cells}=f.addBags(),sole=seed('B','rifle','sole_omitted');f.commitCandidate(w,[sole.custody]);await f.reopen();const omitted=await f.dispatch({type:'pickup'},'sole-omitted-pickup','A');assert.equal(omitted.code,'BAG_PICKED_UP',JSON.stringify(omitted));assert.equal(f.world().items.find(i=>i.id===sole.item.id).location.kind,'rescued');
  ({w,seed,cells}=f.addBags());const byCell=seed('B','armor','cell_selector');f.commitCandidate(w,[byCell.custody]);await f.reopen();const cellPicked=await f.dispatch({type:'pickup',selector:cells.M},'cell-selector-pickup','A');assert.equal(cellPicked.code,'BAG_PICKED_UP',JSON.stringify(cellPicked));assert.equal(f.world().items.find(i=>i.id===byCell.item.id).location.kind,'rescued');
  ({w,seed}=f.addBags());const multiA=seed('B','rifle','cell_multi_a'),multiB=seed('C','armor','cell_multi_b');f.commitCandidate(w,[multiA.custody,multiB.custody]);await f.reopen();const before={bags:structuredClone(f.snapshot().bags),items:structuredClone(f.world().items),cargo:structuredClone(f.view('A').rescuedItems),custody:[f.engine.custody(multiA.item.id),f.engine.custody(multiB.item.id)]};const ambiguous=await f.dispatch({type:'pickup',selector:cells.M},'cell-selector-ambiguous','A');assert.equal(ambiguous.code,'AMBIGUOUS_TARGET');assert.deepEqual(f.snapshot().bags,before.bags);assert.deepEqual(f.world().items,before.items);assert.deepEqual(f.view('A').rescuedItems,before.cargo);assert.deepEqual([f.engine.custody(multiA.item.id),f.engine.custody(multiB.item.id)],before.custody);
 }finally{await f.close();}
});

test('existing rescued cargo never blocks a pickup: the whole bag joins it and commits each exact custody transition once',async()=>{
 const f=setup();try{
  await enterHD(f,['A','B']);const {w,seed}=f.addBags(),entry=seed('B','rifle','combined_rifle',81),carrier=w.players.find(p=>p.name==='A'),owner=w.players.find(p=>p.name==='B'),fixtureRows=[entry.custody];
  const armorId='combined_armor',armorLocation={kind:'bag',bagId:entry.bag.id,battleId:w.phaseId};w.items.push({id:armorId,ownerId:owner.id,catalogId:'armor',condition:62,starter:false,location:armorLocation});fixtureRows.push({id:'fixture_custody_'+armorId,itemId:armorId,ownerId:owner.id,from:null,to:structuredClone(armorLocation),actorId:owner.id,cause:'synthetic-fixture',gameMs:w.gameMs,wallMs:w.lastObservedWallMs});
  for(let n=0;n<3;n++){const id='cargo_pistol_'+n,location={kind:'rescued',carrierId:carrier.id,battleId:w.phaseId};w.items.push({id,ownerId:owner.id,catalogId:'pistol',condition:100,starter:false,location});fixtureRows.push({id:'fixture_custody_'+id,itemId:id,ownerId:owner.id,from:null,to:structuredClone(location),actorId:owner.id,cause:'synthetic-fixture',gameMs:w.gameMs,wallMs:w.lastObservedWallMs});}
  const cargoRifleId='cargo_rifle',cargoRifleLocation={kind:'rescued',carrierId:carrier.id,battleId:w.phaseId};w.items.push({id:cargoRifleId,ownerId:owner.id,catalogId:'rifle',condition:90,starter:false,location:cargoRifleLocation});fixtureRows.push({id:'fixture_custody_'+cargoRifleId,itemId:cargoRifleId,ownerId:owner.id,from:null,to:structuredClone(cargoRifleLocation),actorId:owner.id,cause:'synthetic-fixture',gameMs:w.gameMs,wallMs:w.lastObservedWallMs});
  f.commitCandidate(w,fixtureRows);await f.reopen();assert.equal(f.view('A').rescuedItems.length,4);
  const admitted=await f.dispatch({type:'pickup',selector:entry.bag.id},'combined-exact-fit','A');assert.equal(admitted.code,'BAG_PICKED_UP',JSON.stringify(admitted));assert.equal(admitted.data?.entityId,entry.bag.id);assert.equal(f.snapshot().bags.some(b=>b.id===entry.bag.id),false);
  for(const id of [entry.item.id,armorId]){assert.deepEqual(f.world().items.find(i=>i.id===id).location,{kind:'rescued',carrierId:carrier.id,battleId:'phase_gear_runtime'});const rows=f.engine.custody(id);assert.equal(rows.length,2);assert.deepEqual([rows.at(-1).from.kind,rows.at(-1).to.kind],['bag','rescued']);}assert.equal(f.view('A').rescuedItems.length,6);
 }finally{await f.close();}
});

test('renamed bag owners use current names and coordinate-first bounded ambiguity targets',async()=>{
 const f=setup();try{
  const ownerA=String.fromCodePoint(0x0410).repeat(64),ownerB=String.fromCodePoint(0x0411).repeat(64);await enterHD(f,[ownerA,ownerB]);const {w,seed}=f.addBags(),a=seed(ownerA,'rifle','long_owner_rifle'),b=seed(ownerB,'armor','long_owner_armor');f.commitCandidate(w,[a.custody,b.custody]);await f.reopen();
  assert.equal((await f.dispatch({type:'leave'},'leave-long-owner',ownerB)).code,'LEAVE_SCHEDULED');const currentName='Renamed '+'R'.repeat(56);assert.equal((await f.dispatch({type:'join',displayName:currentName},'rejoin-renamed-owner',ownerB)).code,'JOINED');assert.equal(f.player(currentName).leavePending,undefined);assert.equal(f.world().bags.find(x=>x.id===b.bag.id).ownerName,ownerB);assert.equal(f.snapshot().bags.find(x=>x.id===b.bag.id).ownerName,currentName);
  const result=await f.dispatch({type:'pickup',selector:b.bag.cell},'long-name-ambiguous',ownerA);assert.equal(result.code,'AMBIGUOUS_TARGET',JSON.stringify(result));assert.ok(result.message.includes(currentName));assert.equal(result.data.targets.length,2);
  const target=result.data.targets.find(x=>x.id===b.bag.id);assert.ok(target);assert.ok([...target.name].length<=64);assert.ok(target.name.includes('Renamed'));assert.ok(target.name.indexOf(formatCoordinate(b.bag.cell))<target.name.indexOf('Renamed'));assert.deepEqual(new Set(result.data.targets.map(x=>x.id)),new Set([a.bag.id,b.bag.id]));assert.ok(result.data.targets.every(t=>[...t.name].length<=64));
 }finally{await f.close();}
});

function keepBattleRunning(w){
 const cell=w.map.spawnCells?.[0]??w.map.walkable.at(-1);
 w.enemies=[{id:'idle_pickup_fixture',kind:'runner',position:center(cell),hp:100,maxHp:100,routeId:'hd-main',damage:0,speedCellsPerGameSecond:0,attackIntervalGameMs:10000,attackRangeCells:1,resistances:[],routeProgress:0,targetId:null,effects:[]}];
}
test('coordinate pickup walks, survives SQLite restart and transfers the whole bag once',async()=>{
 const f=setup();
 try{
  await enterHD(f);
  const {w,seed,cells}=f.addBags(),target=seed('B','rifle','walk_rifle',73),nearer=seed('C','armor','walk_nearer',60);
  target.bag.cell={...cells.R};nearer.bag.cell={...cells.U};
  const carrier=w.players.find(p=>p.name==='A');carrier.position=center(cells.L);carrier.anchor={...cells.L};carrier.defenseAnchor={...cells.L};
  keepBattleRunning(w);f.commitCandidate(w,[target.custody,nearer.custody]);await f.reopen();
  const command=parseRussianCommand('!подобрать '+formatCoordinate(cells.R));
  const walk=await f.dispatch(command,'walk-pickup','A');
  assert.equal(walk.code,'PICKUP_WALKING',walk.message);
  assert.equal(f.view('A').rescuedItems.length,0);
  assert.equal(f.player('A').pickupOrder.bagId,target.bag.id);
  await f.reopen();
  const notices=[];const unsubscribe=f.engine.subscribeTaskNotices(notice=>notices.push(notice));
  await f.step(60);
  assert.deepEqual(f.view('A').rescuedItems.map(i=>[i.id,i.ownerId,i.condition]),[['walk_rifle',target.item.ownerId,73]]);
  assert.equal(f.snapshot().bags[0].id,nearer.bag.id);
  assert.equal(f.player('A').pickupOrder,undefined);
  assert.deepEqual(f.player('A').defenseAnchor,cells.L);
  assert.equal(f.engine.custody(target.item.id).filter(row=>row.cause==='rescue-pickup').length,1);
  assert.equal(notices.length,1);assert.equal(notices[0].taskId,walk.data.entityId);
  unsubscribe();
  const status=await f.dispatch({type:'status'},'walk-status','A');
  assert.match(status.data.textPages.join('\n'),/Подобрана сумка/);
 }finally{await f.close();}
});

test('automatic pickup chooses the nearer reachable bag and reports if somebody else gets there first',async()=>{
 const f=setup();
 try{
  await enterHD(f);
  const {w,seed,cells}=f.addBags(),near=seed('B','rifle','race_near'),far=seed('C','armor','race_far');
  near.bag.cell={...cells.R};far.bag.cell={x:cells.R.x+1,y:cells.R.y};
  const [a,b]=w.players;a.position=center(cells.L);a.anchor={...cells.L};a.defenseAnchor={...cells.L};b.position=center(cells.R);
  keepBattleRunning(w);f.commitCandidate(w,[near.custody,far.custody]);await f.reopen();
  const notices=[];f.engine.subscribeTaskNotices(notice=>notices.push(notice));
  const walk=await f.dispatch(parseRussianCommand('!подобрать'),'auto-pickup','A');
  assert.equal(walk.code,'PICKUP_WALKING',walk.message);assert.equal(f.player('A').pickupOrder.bagId,near.bag.id);
  assert.equal((await f.dispatch({type:'pickup',selector:near.bag.id},'pickup-first','B')).code,'BAG_PICKED_UP');
  await f.step(3);
  assert.deepEqual(notices,[{playerId:a.id,taskId:walk.data.entityId,message:'Сумку уже забрали.'}]);
  assert.equal(f.player('A').pickupOrder,undefined);assert.equal(f.view('A').rescuedItems.length,0);
  assert.equal(f.engine.custody(near.item.id).filter(row=>row.cause==='rescue-pickup').length,1);
  assert.equal(f.snapshot().bags[0].id,far.bag.id);
  const next=await f.dispatch(parseRussianCommand('!подобрать'),'auto-pickup-next','A');
  assert.equal(next.code,'PICKUP_WALKING',next.message);
  assert.equal((await f.dispatch({type:'cancel'},'cancel-pickup','A')).ok,true);
  await f.step(80);
  assert.equal(f.snapshot().bags[0].id,far.bag.id);
  assert.equal(notices.length,1);
 }finally{await f.close();}
});
