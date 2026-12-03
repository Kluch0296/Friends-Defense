import test from 'node:test';
import assert from 'node:assert/strict';
import {copyFileSync,readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {fixture,moduleAt,sqliteTriggerFault,commitWorld} from '../helpers.mjs';
import {frameWorld} from '../frame-world.mjs';
import {config,createChain,enemy,put} from './medical-gear-chain-helper.mjs';

const {loadGameConfig}=await moduleAt('src/domain/config.ts');
const {generateCamp}=await moduleAt('src/domain/map.ts');
const {settleRunOutcome}=await moduleAt('src/domain/run-outcome.ts');
const {admitToHospital,dischargeReadyPatients}=await moduleAt('src/domain/medical.ts');
const {sellValue,moveItem}=await moduleAt('src/domain/economy.ts');
const {restoreWorld,validateWorld}=await moduleAt('src/domain/state.ts');
const {SQLiteStore}=await moduleAt('src/infrastructure/sqlite-store.ts');
const {canonicalJson}=await moduleAt('src/shared/validation.ts');
const raw=JSON.parse(readFileSync('config/game.json','utf8'));
const domainConfig=loadGameConfig(raw);
const intents=()=>({custodyInserts:[]});
let generated=0;const newId=prefix=>prefix+'_boundary_'+(++generated);
const player=(id,name,cell)=>({id,name,level:1,xp:0,skills:{shooting:0,endurance:0,medicine:0},hp:100,maxHp:100,role:'defense',resources:{coins:160,ore:4,medkits:1},joined:true,deployed:cell!==null,manualPassive:false,lastEngagementWallMs:1000,position:cell?{x:cell.x+.5,y:cell.y+.5}:null,anchor:cell?{...cell}:null,defenseAnchor:cell?{...cell}:null,motionEpoch:0,task:null});
function reducerWorld(){
 const map=generateCamp('medical_boundary_'+(++generated),domainConfig),[a,b]=map.walkable;
 const w=frameWorld({stateVersion:1,gameMs:0,lastObservedWallMs:1_000_000,speed:1,testMode:true,runId:'run_boundary_'+generated,waveId:'wave_boundary_'+generated,phaseId:'phase_boundary_prep',map,items:[],starterGrants:[],players:[player('p_owner','Оля',a),player('p_carrier','Ира',b)]},domainConfig);
 w.homeMap=structuredClone(map);w.map.kind='outpost';w.phase='hero-defense';w.phaseId='phase_boundary_hd_'+generated;w.phaseStartedGameMs=0;w.phaseDueGameMs=null;return w;
}
function makeAdmittedCargo(catalogId,condition=100){
 const w=reducerWorld(),[owner,carrier]=w.players;owner.lifeState='wounded';owner.hp=0;owner.bleedDueGameMs=45_000;
 assert.ok(admitToHospital(w,owner,domainConfig,intents(),newId,'bleed-out'));
 const cargo={id:'rescued_'+catalogId+'_'+condition,ownerId:owner.id,catalogId,condition,starter:false,location:{kind:'rescued',carrierId:carrier.id,battleId:w.phaseId}};w.items.push(cargo);
 validateWorld(w,domainConfig);const result=intents();assert.equal(settleRunOutcome(w,domainConfig,result.custodyInserts,newId),true);
 validateWorld(w,domainConfig);assert.deepEqual(cargo.location,{kind:'storage',playerId:owner.id});
 w.lastObservedWallMs=owner.hospitalUntilWallMs;owner.recoveryReady=true;
 const beforeGrants=w.starterGrants.filter(g=>g.playerId===owner.id).length;
 const discharge=intents();assert.equal(dischargeReadyPatients(w,domainConfig,discharge,newId),true);
 validateWorld(w,domainConfig);return {w,owner,cargo,beforeGrants,discharge};
}

for(const scenario of [
 {name:'broken stored weapon',catalogId:'rifle',condition:0,starterDelta:1},
 {name:'armor-only storage',catalogId:'armor',condition:100,starterDelta:1},
 {name:'consumable-only storage',catalogId:'medkit',condition:100,starterDelta:1},
 {name:'usable weapon storage',catalogId:'rifle',condition:100,starterDelta:0},
])test('5.5 supplemental reducer: '+scenario.name+' grants exactly the needed zero-value starter after discharge',()=>{
 const {w,owner,cargo,beforeGrants,discharge}=makeAdmittedCargo(scenario.catalogId,scenario.condition);
 const newGrants=w.starterGrants.filter(g=>g.playerId===owner.id).slice(beforeGrants);
 assert.equal(newGrants.length,scenario.starterDelta,'starter is granted iff the delivered storage leaves no usable owned weapon');
 if(scenario.starterDelta){const grant=newGrants[0],starter=w.items.find(i=>i.id===grant.itemId);assert.ok(starter?.starter);assert.equal(sellValue(starter,domainConfig),0);}
 else assert.ok(w.items.some(i=>i.id===cargo.id&&i.condition>0&&i.location.kind==='equipped'&&i.location.slot==='weapon'));
 const delivered=w.items.find(i=>i.id===cargo.id);assert.equal(delivered.ownerId,owner.id);assert.equal(delivered.condition,scenario.condition);
 const expectedLocation=scenario.name==='armor-only storage'?{kind:'equipped',playerId:owner.id,slot:'armor'}:scenario.name==='usable weapon storage'?{kind:'equipped',playerId:owner.id,slot:'weapon'}:{kind:'inventory',playerId:owner.id};
 assert.deepEqual(delivered.location,expectedLocation,'the storage item is delivered to the owner inventory and equips only into its matching empty usable slot');
 assert.equal(discharge.custodyInserts.filter(row=>row.itemId===cargo.id&&row.cause==='storage-delivery').length,1,'storage delivery has exactly one custody transition');
 assert.deepEqual(discharge.custodyInserts.find(row=>row.itemId===cargo.id&&row.cause==='storage-delivery').from,{kind:'storage',playerId:owner.id});
 const grantCount=w.starterGrants.length,replay=intents();
 assert.equal(dischargeReadyPatients(w,domainConfig,replay,newId),false,'a completed discharge cannot grant again');
 assert.equal(w.starterGrants.length,grantCount);assert.equal(w.items.filter(i=>i.ownerId===owner.id&&i.starter).length,grantCount);
 assert.equal(replay.custodyInserts.length,0,'replay creates no duplicate delivery/equip custody');
 validateWorld(w,domainConfig);
});

const fileHash=path=>createHash('sha256').update(readFileSync(path)).digest('hex');
test('5.5 independent damaged SQLite copies fail closed and clean source remains readable',async()=>{
 const f=await createChain(['OwnerM','CarrierL'],()=>{});let originalHash;
 try{
  const loaded=f.store.load(),lostWorld=structuredClone(loaded.checkpoint.world),lostItem=lostWorld.items.find(i=>i.starter),lostCustody=[];assert.ok(lostItem);
  moveItem(lostWorld,lostItem,{kind:'lost',eventId:'supplemental_lost_boundary'},'system','supplemental-lost-fixture',lostCustody,newId);
  validateWorld(lostWorld,config);
  commitWorld(f.store,lostWorld,{expectedRevision:loaded.checkpoint.revision,custodyInserts:lostCustody});f.store.save('stage');
  const before=f.store.load(),item=before.checkpoint.world.items.find(i=>i.id===lostItem.id),owner=before.checkpoint.world.players.find(p=>p.id===item.ownerId),other=before.checkpoint.world.players.find(p=>p.id!==owner.id);
  assert.equal(item.location.kind,'lost');assert.ok(other);await f.close();originalHash=fileHash(f.file);
  // Schema 5 (8.3a, T1/T2): item projections and the custody chain are no longer load authorities; world edits keep the sha256 seal.
  const reseal=(db,value)=>{const json=canonicalJson(value);db.prepare('UPDATE world SET json=?,sha256=? WHERE id=1').run(json,createHash('sha256').update(json).digest('hex'));};
  const cases=[
   ['world-bag-reference',(db)=>{const row=db.prepare('SELECT json FROM world WHERE id=1').get(),value=JSON.parse(row.json);value.items.find(i=>i.id===item.id).location={kind:'bag',bagId:'missing_bag',battleId:value.phaseId};reseal(db,value);}],
   ['world-carrier-reference',(db)=>{const row=db.prepare('SELECT json FROM world WHERE id=1').get(),value=JSON.parse(row.json);value.items.find(i=>i.id===item.id).location={kind:'rescued',carrierId:'missing_carrier',battleId:value.phaseId};reseal(db,value);}],
   ['malformed-medical-state',(db)=>{const row=db.prepare('SELECT json FROM world WHERE id=1').get(),value=JSON.parse(row.json);const p=value.players.find(player=>player.id===owner.id);p.lifeState='wounded';p.hp=0;p.bleedDueGameMs=null;reseal(db,value);}],
  ];
  for(const [name,mutate] of cases){const copy=join(fixture(),'corrupt-'+name+'.sqlite');copyFileSync(f.file,copy);const db=new DatabaseSync(copy);try{mutate(db);}finally{db.close();}assert.throws(()=>new SQLiteStore(copy),/STORAGE_INVALID/,name+' corruption is rejected before serving');}
  assert.equal(fileHash(f.file),originalHash,'tamper attempts only touched independent copies');
  const clean=new SQLiteStore(f.file);try{assert.deepEqual(clean.load(),before);}finally{clean.close();}
  assert.equal(fileHash(f.file),originalHash,'the original remains unchanged after successful reopen');
 }finally{await f.close().catch(()=>{});}
});

test('5.5 real pickup transaction abort preserves bag, ownership, custody and receipt through restart, then retry commits once',async()=>{
 const f=await createChain(['OwnerM','CarrierL'],(w,cells)=>{
  put(w,w.players.find(p=>p.name==='OwnerM'),cells.M);put(w,w.players.find(p=>p.name==='CarrierL'),cells.L);
 },{enemyList:(_w,cells)=>[enemy('enemyR',cells.R,{damage:1000,attackIntervalGameMs:250})]});
 try{
  await f.setSpeed(5,'boundary-speed-five');await f.until(()=>f.player('OwnerM').lifeState==='wounded',200);
  await f.until(()=>f.player('OwnerM').lifeState==='hospitalized',300);
  const bag=f.snapshot().bags.find(b=>b.ownerId===f.player('OwnerM').id);assert.ok(bag,'real 45-second bleed produces an owner bag');
  const item=f.world().items.find(i=>i.location.kind==='bag'&&i.location.bagId===bag.id);assert.ok(item);
  const parsedCommand='!подобрать '+bag.id,receiptId='boundary-pickup-retry';
  // 8.3a (T3/T8/T9): the boundary is saved with the test's store; the pickup is accepted in memory and the custody ABORT fires in
  // the save of the next save point (the automatic pause once OwnerM and CarrierL are passive). The engine freezes on that save.
  f.store.save('stage');const before=f.store.load(),beforeCustody=f.engine.custody(item.id),beforeBags=structuredClone(f.snapshot().bags);
  assert.equal((await f.admin({type:'admin-player-activity',playerId:f.player('OwnerM').id,mode:'manual-passive'})).code,'ADMIN_PLAYER_ACTIVITY');
  const fired=sqliteTriggerFault(f.store,"CREATE TRIGGER metadata_pickup_abort BEFORE INSERT ON custody_events BEGIN SELECT RAISE(ABORT,'metadata-pickup-abort'); END");
  assert.equal((await f.dispatch(parsedCommand,receiptId,'CarrierL')).code,'BAG_PICKED_UP');assert.equal(fired(),0);
  const failed=await f.admin({type:'admin-player-activity',playerId:f.player('CarrierL').id,mode:'manual-passive'});assert.equal(fired(),1);assert.equal(failed.code,'STORAGE_UNAVAILABLE');
  assert.equal(f.store.saved().revision,before.checkpoint.revision);assert.deepEqual(f.store.saved().world,before.checkpoint.world);assert.deepEqual(f.snapshot().bags,beforeBags);
  await f.restart();assert.deepEqual(f.engine.custody(item.id),beforeCustody);assert.deepEqual(f.store.load(),before);assert.equal(f.store.findReceipt('sim:'+receiptId),null);
  const succeeded=await f.dispatch(parsedCommand,receiptId,'CarrierL');assert.equal(succeeded.code,'BAG_PICKED_UP',JSON.stringify(succeeded));
  const committed=f.engine.custody(item.id);assert.equal(committed.length,beforeCustody.length+1);assert.equal(committed.at(-1).cause,'rescue-pickup');
  const duplicate=await f.dispatch(parsedCommand,receiptId,'CarrierL');assert.deepEqual(duplicate,succeeded);assert.deepEqual(f.engine.custody(item.id),committed);
  assert.deepEqual(f.world().items.find(i=>i.id===item.id).location,{kind:'rescued',carrierId:f.player('CarrierL').id,battleId:f.world().phaseId});assert.equal(f.snapshot().bags.some(b=>b.id===bag.id),false);
 }finally{await f.close();}
});
