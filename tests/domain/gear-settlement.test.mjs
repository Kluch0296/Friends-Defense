import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {moduleAt} from '../helpers.mjs';

// Ticket 5.3 package A: one battle-end gear settlement (src/domain/gear-settlement.ts) for victory and defeat, the battle-end evacuation
// report, and owner-storage delivery at an eligible Preparation deployment (discharge first, then the starter check).
// R1 (user decision F1): a delivered weapon/armor/gear item is equipped only into an empty matching slot, in item id order.
const G=await moduleAt('src/domain/gear-settlement.ts');
const GR=await moduleAt('src/domain/gear-rescue.ts');
const M=await moduleAt('src/domain/medical.ts');
const E=await moduleAt('src/domain/economy.ts');
const {settleRunOutcome}=await moduleAt('src/domain/run-outcome.ts');
const {loadGameConfig}=await moduleAt('src/domain/config.ts');
const {validateWorld}=await moduleAt('src/domain/state.ts');
const {generateCamp}=await moduleAt('src/domain/map.ts');
const {frameWorld}=await moduleAt('tests/frame-world.mjs');
const raw=JSON.parse(readFileSync('config/game.json','utf8')),config=loadGameConfig(raw);
const intents=()=>({custodyInserts:[]});
const ids=()=>{let n=0;return prefix=>prefix+'_g53_'+(++n);};
const at=cell=>({x:cell.x+.5,y:cell.y+.5});
const item=(id,ownerId,catalogId,location)=>({id,ownerId,catalogId,condition:100,starter:false,location});
function hero(id,name,cell){return {id,name,level:1,xp:0,skills:{shooting:0,endurance:0,medicine:0},hp:100,maxHp:100,role:'defense',resources:{coins:160,ore:4,medkits:1},joined:true,deployed:cell!==null,manualPassive:false,lastEngagementWallMs:1000,position:cell?at(cell):null,anchor:cell?{...cell}:null,defenseAnchor:cell?{...cell}:null,motionEpoch:0,task:null};}
const wound=p=>{p.lifeState='wounded';p.hp=0;p.bleedDueGameMs=45000;p.task=null;};
const offField=p=>{p.deployed=false;p.deployedMapId=null;p.position=null;p.anchor=null;p.task=null;};
// HD battle that ends now. Alpha (alive) carries Bravo's rifle, Charlie's shotgun and Echo's armor; Foxtrot (wounded) carries Bravo's
// armor and holds its own pistol; Delta (wounded) holds its own pistol and spare armor; Charlie bled out earlier (hospitalized, its own
// rifle still in an uncollected bag); Echo left the battle earlier (not joined).
function battle(cfg=config){
 const map=generateCamp('map_settlement_test',cfg),cells=map.walkable.slice(0,6);assert.equal(cells.length,6);
 const w=frameWorld({stateVersion:1,gameMs:0,lastObservedWallMs:1000,speed:1,testMode:true,runId:'run_settlement_test',waveId:'wave_settlement_test',phaseId:'phase_settlement_prep',map,items:[],starterGrants:[],players:[hero('p_a','Alpha',cells[0]),hero('p_b','Bravo',cells[1]),hero('p_c','Charlie',null),hero('p_d','Delta',cells[2]),hero('p_e','Echo',null),hero('p_f','Foxtrot',cells[3])]},cfg);
 w.phase='hero-defense';w.phaseId='phase_settlement_hd';w.phaseStartedGameMs=0;w.phaseDueGameMs=null;w.enemies=[];
 const [A,B,C,D,Echo,F]=w.players;
 C.lifeState='hospitalized';C.hp=0;C.hospitalAdmissionWallMs=500;C.hospitalUntilWallMs=600500;offField(C);
 Echo.joined=false;Echo.eligibleWaveId=null;offField(Echo);
 wound(D);wound(F);
 w.bags=[{id:'bag_c',ownerId:'p_c',ownerName:'Charlie',cell:{...cells[4]},battleId:w.phaseId}];
 const cargo=carrierId=>({kind:'rescued',carrierId,battleId:w.phaseId});
 w.items=[item('gun_a','p_a','pistol',{kind:'equipped',playerId:'p_a',slot:'weapon'}),item('cargo_b','p_b','rifle',cargo('p_a')),item('cargo_c','p_c','shotgun',cargo('p_a')),item('cargo_e','p_e','armor',cargo('p_a')),
  item('cargo_fb','p_b','armor',cargo('p_f')),item('gun_f','p_f','pistol',{kind:'equipped',playerId:'p_f',slot:'weapon'}),item('gun_d','p_d','pistol',{kind:'equipped',playerId:'p_d',slot:'weapon'}),item('armor_d','p_d','armor',{kind:'inventory',playerId:'p_d'}),
  item('bagged_c','p_c','rifle',{kind:'bag',bagId:'bag_c',battleId:w.phaseId})];
 validateWorld(w,cfg);return {w,A,B,C,D,Echo,F};
}
function settle(w,cfg=config){const custody=[];assert.equal(settleRunOutcome(w,cfg,custody,ids()),true);validateWorld(w,cfg);const row=w.recentWaves.at(-1);return {custody,outcome:{result:row.outcome,finalStats:row.stats}};}
const where=w=>Object.fromEntries(w.items.filter(i=>!i.starter).map(i=>[i.id,i.location.kind==='inventory'||i.location.kind==='storage'?i.location.kind+':'+i.location.playerId:i.location.kind]));
const causes=custody=>Object.fromEntries(custody.filter(r=>r.from!==null).map(r=>[r.itemId,r.cause]));

test('5.3 victory secures carried gear for original owners once and loses uncollected bags; 8.4 U5: a wounded carrier\'s cargo and departing evacuee gear are secured too',()=>{
 const {w,A,C,D,F}=battle();D.leavePending=true;const {custody,outcome}=settle(w);
 assert.equal(D.joined,false,'a wounded departing hero leaves after victory settlement');
 assert.equal(outcome.result,'victory');assert.equal(w.phase,'preparation');
 // 8.3a D8 (T7): the tombstone folds on entry to Preparation; its loss stays in the custody rows and in finalStats.gearLost.
 // 8.4 U5 (game.md v0.4 §4): Foxtrot was wounded at the victory, so its cargo returns to Bravo and the evacuees' own gear waits in their storage.
 assert.deepEqual(where(w),{gun_a:'equipped',cargo_b:'inventory:p_b',cargo_c:'storage:p_c',cargo_e:'storage:p_e',cargo_fb:'inventory:p_b',gun_f:'storage:p_f',gun_d:'storage:p_d',armor_d:'storage:p_d'});
 assert.deepEqual(custody.filter(r=>r.to.kind==='lost').map(r=>r.itemId).sort(),['bagged_c'],'only the uncollected bag has a tombstone row');
 assert.deepEqual(causes(custody),{cargo_b:'wave-end-return',cargo_c:'wave-end-return',cargo_e:'wave-end-return',cargo_fb:'wave-end-return',gun_f:'wave-end-wounded-stored',gun_d:'wave-end-wounded-stored',armor_d:'wave-end-wounded-stored',bagged_c:'wave-end-uncollected'});
 assert.deepEqual(custody.filter(r=>r.cause==='wave-end-return').map(r=>[r.itemId,r.actorId]),[['cargo_b',A.id],['cargo_c',A.id],['cargo_e',A.id],['cargo_fb',F.id]],'the carrier is the custody actor of a return');
 assert.ok(custody.filter(r=>r.cause==='wave-end-wounded-stored').every(r=>r.actorId==='system'),'the system secures an evacuee\'s own gear');
 assert.equal(custody.length,8,'exactly one custody row per settled item');assert.equal(outcome.finalStats.gearReturned,7);assert.equal(outcome.finalStats.gearLost,1);
 assert.equal(w.bags.length,0);assert.equal(w.items.some(i=>i.location.kind==='bag'||i.location.kind==='rescued'),false,'nothing remains on the battlefield or in cargo');
 for(const p of [D,F]){assert.equal(p.lifeState,'hospitalized');assert.equal(p.position,null);assert.equal(p.deployedMapId,null);assert.equal(p.hospitalUntilWallMs,1000+w.hospitalDurationWallMs);}
 assert.equal(C.hospitalUntilWallMs,600500,'an earlier admission keeps its exact deadline');
 // R1 F2 wallets: an evacuee keeps coins, ore and its permanent profile; its medkit and ration charges follow the hospital consumable
 // policy (default: lost) and are not gear items, so finalStats.gearLost above counts only the five item tombstones.
 assert.equal(config.gear.hospitalLosesConsumables,true);assert.deepEqual(D.consumables??{},{},'consumable charges are lost with the default policy');
 for(const p of [D,F]){assert.deepEqual(p.resources,{coins:160,ore:4,medkits:0},p.id+': coins and ore stay, medkit charges are lost');assert.deepEqual([p.level,p.xp,p.skills,p.unlocks],[1,15,{shooting:0,endurance:0,medicine:0},['pistol','stick']],p.id+': the permanent profile stays and still earns the victory XP');}
 assert.deepEqual(A.resources,{coins:160,ore:4,medkits:1},'a hero who was not evacuated keeps its charges');
 const evacuations=w.events.filter(e=>e.kind==='hospital'&&e.text==='evacuation-stored');
 assert.deepEqual(evacuations.map(e=>[e.targetId,e.amount,e.mapId,e.position]),[['p_d',2,null,null],['p_f',1,null,null]],'each evacuation is reported with its departing gear and points at no map');
 const again=intents();assert.equal(settleRunOutcome(w,config,again.custodyInserts,ids()),false);assert.deepEqual(again,intents(),'a settled outcome never settles twice');
 assert.throws(()=>G.settleBattleGear(w,'victory',new Set(),'run_settlement_again',config,[],ids()),/INVALID_GEAR_SETTLEMENT/,'settlement only runs on the source battle');
});

test('5.3 defeat loses every unreturned battle item first, then the configured run reset; the run level resets, legacy profiles and hospital deadlines stay',()=>{
 const {w,A,C}=battle();w.core.hp=0;A.level=3;A.xp=40;A.skills={shooting:2,endurance:1,medicine:4};A.unlocks=['pistol','shotgun'];A.achievements=['first-wave'];
 const stored=item('stored_a','p_a','rifle',{kind:'storage',playerId:'p_a'});w.items.push(stored);validateWorld(w,config);
 const before=structuredClone(w),oldMap=w.map.id,{custody,outcome}=settle(w);
 assert.equal(outcome.result,'defeat');assert.equal(w.wave,1);assert.notEqual(w.map.id,oldMap);
 assert.deepEqual(where(w),{},'every run item, stored gear included, became a lost tombstone and folded on entry to Preparation (8.3a D8, T7)');
 assert.equal(custody.filter(r=>r.to.kind==='lost').length,10,'one tombstone row per lost item');
 assert.deepEqual(causes(custody),{gun_a:'run-reset',cargo_b:'defeat-carried-loss',cargo_c:'defeat-carried-loss',cargo_e:'defeat-carried-loss',cargo_fb:'defeat-carried-loss',gun_f:'wave-end-wounded-loss',gun_d:'wave-end-wounded-loss',armor_d:'wave-end-wounded-loss',bagged_c:'wave-end-uncollected',stored_a:'run-reset'});
 const order=custody.filter(r=>r.from!==null).map(r=>r.cause),firstReset=order.indexOf('run-reset');assert.ok(firstReset>0&&order.slice(firstReset).every(c=>c==='run-reset'),'battle loss is recorded before the run reset');
 assert.equal(outcome.finalStats.gearLost,10);assert.equal(outcome.finalStats.gearReturned,0);
 assert.equal(w.starterGrants.length,2*w.players.filter(p=>p.joined).length,'starter pairs for the joined roster');assert.ok(w.items.filter(i=>i.starter).every(i=>i.location.kind!=='lost'&&E.sellValue(i,config)===0));
 const a=w.players.find(p=>p.id==='p_a');assert.deepEqual([a.level,a.xp,a.skills,a.unlocks,a.achievements],[1,0,{shooting:2,endurance:1,medicine:4},['pistol','shotgun','stick'],['first-wave']]);
 assert.equal(w.players.length,before.players.length,'no profile is deleted');assert.equal(C.hospitalUntilWallMs,600500);
 for(const p of w.players)assert.ok(p.deployedMapId===null||p.deployedMapId===w.map.id,'no actor on the deleted battle map');
 assert.equal(w.bags.length,0);assert.equal(w.items.some(i=>i.location.kind==='bag'||i.location.kind==='rescued'),false);
});

test('natural defeat takes wounded and hospitalized heroes’ gear before pending departures',()=>{
 const {w,C,D,Echo,F}=battle();
 w.core.hp=0;
 C.leavePending=true;
 D.leavePending=true;
 w.items.push(
  item('stored_c',C.id,'rifle',{kind:'storage',playerId:C.id}),
  item('stored_e',Echo.id,'armor',{kind:'storage',playerId:Echo.id}),
  item('medkit_e',Echo.id,'medkit',{kind:'inventory',playerId:Echo.id})
 );
 const {custody,outcome}=settle(w);
 for(const p of [C,D]){
  assert.equal(p.joined,false);
  assert.equal(p.lifeState,'hospitalized');
  assert.equal(p.leavePending,undefined);
 }
 assert.equal(C.hospitalUntilWallMs,600500);
 assert.equal(F.joined,true);
 assert.deepEqual(where(w),{stored_e:'storage:p_e'});
 const losses=causes(custody);
 assert.equal(losses.stored_c,'run-reset');
 assert.equal(losses.medkit_e,'run-reset');
 for(const id of ['gun_d','armor_d','gun_f'])assert.equal(losses[id],'wave-end-wounded-loss');
 assert.equal(outcome.finalStats.gearLost,11);
 assert.equal(outcome.finalStats.gearReturned,0);
 assert.equal(w.events.find(e=>e.kind==='hospital'&&e.targetId===D.id).text,'evacuation');
});

test('5.3 battle-end evacuation uses the bleed-out bookkeeping: a held consumable instance follows the hospital consumable policy (5.1 D16)',()=>{
 for(const loses of [true,false]){
  const cfgRaw=structuredClone(raw);cfgRaw.gear.hospitalLosesConsumables=loses;const cfg=loadGameConfig(cfgRaw);
  const bled=battle(cfg),evac=battle(cfg);
  for(const {w} of [bled,evac])w.items.push(item('medkit_d','p_d','medkit',{kind:'inventory',playerId:'p_d'}));
  const io=intents();assert.ok(M.admitToHospital(bled.w,bled.D,cfg,io,ids(),'bleed-out'));const {custody:evacCustody}=settle(evac.w,cfg);
  // 8.3a D8 (T7): the battle-end tombstones of the evacuation fold on entry to Preparation; their custody rows record the loss.
  const folded=id=>evacCustody.some(r=>r.itemId===id&&r.to.kind==='lost')&&!evac.w.items.some(i=>i.id===id);
  const medkit=w=>w===evac.w&&folded('medkit_d')?'lost':w.items.find(i=>i.id==='medkit_d').location.kind;
  assert.deepEqual(medkit(evac.w),medkit(bled.w),'hospitalLosesConsumables='+loses+': same consumable outcome for both departures');
  assert.equal(medkit(evac.w),loses?'lost':'inventory');
  // 8.4 U5: on this victory the departing own gear goes into the evacuee's storage instead of a tombstone.
  const bledGear=bled.w.items.filter(i=>i.ownerId==='p_d'&&i.location.kind==='bag').map(i=>i.id).sort(),evacGear=evacCustody.filter(r=>r.ownerId==='p_d'&&r.to.kind==='storage'&&r.cause==='wave-end-wounded-stored').map(r=>r.itemId).sort();
  assert.deepEqual(evacGear,bledGear,'the same own named gear leaves with the hero');assert.deepEqual(evacGear,['armor_d','gun_d']);
 }
});

test('5.3 owner storage is delivered once, only at an eligible Preparation deployment, and never from bags or tombstones',()=>{
 const {w}=battle();settle(w);const Echo=w.players.find(p=>p.id==='p_e'),C=w.players.find(p=>p.id==='p_c');
 assert.equal(G.storageDeliveryEligible(w,C),false,'hospitalized');assert.equal(G.storageDeliveryEligible(w,Echo),false,'not joined');
 const idle=intents();assert.equal(G.deliverEligibleStorage(w,config,idle,ids()),false);assert.deepEqual(idle.custodyInserts,[]);
 const entry=w.map.entryCells[0];Echo.joined=true;Echo.deployed=true;Echo.deployedMapId=w.map.id;Echo.position=at(entry);Echo.anchor={...entry};Echo.eligibleWaveId=w.waveId;validateWorld(w,config);
 const hd=structuredClone(w);hd.phase='hero-defense';assert.equal(G.storageDeliveryEligible(hd,hd.players.find(p=>p.id==='p_e')),false,'never during a battle');
 const excluded=structuredClone(w);excluded.players.find(p=>p.id==='p_e').excludedWaveId=excluded.waveId;assert.equal(G.storageDeliveryEligible(excluded,excluded.players.find(p=>p.id==='p_e')),false,'never into an excluded wave');
 const io=intents();assert.equal(G.deliverEligibleStorage(w,config,io,ids()),true);
 assert.deepEqual(w.items.find(i=>i.id==='cargo_e').location,{kind:'equipped',playerId:'p_e',slot:'armor'},'delivered, then worn in the empty armor slot');
 assert.deepEqual(io.custodyInserts.map(r=>[r.itemId,r.from.kind,r.to.kind,r.actorId,r.cause]),[['cargo_e','storage','inventory','system','storage-delivery'],['cargo_e','inventory','equipped','system','equip']]);
 assert.deepEqual(w.events.filter(e=>e.kind==='gear-return').map(e=>[e.targetId,e.amount,e.text]),[['p_e',1,'storage-delivery']]);
 assert.deepEqual(w.items.find(i=>i.id==='cargo_c').location,{kind:'storage',playerId:'p_c'},'a hospitalized owner keeps waiting');
 assert.equal(w.items.some(i=>i.id==='bagged_c'),false,'an uncollected bag is never reclaimed; its tombstone folded on entry to Preparation (8.3a D8, T7)');
 const repeat=intents();assert.equal(G.deliverEligibleStorage(w,config,repeat,ids()),false);assert.deepEqual(repeat.custodyInserts,[],'delivery happens once');validateWorld(w,config);
});

test('5.3 discharge delivers owner storage before the starter check: one zero-value starter only without a usable owned weapon',()=>{
 for(const [storedCatalog,expectStarter] of [['shotgun',false],['armor',true]]){
  const {w,C}=battle();w.items.find(i=>i.id==='cargo_c').catalogId=storedCatalog;
  C.recoveryReady=true;C.hospitalUntilWallMs=w.lastObservedWallMs;validateWorld(w,config);
  const inBattle=intents();assert.equal(M.dischargeReadyPatients(w,config,inBattle,ids()),false,'a recovered owner never returns into the battle');
  assert.equal(G.deliverOwnerStorage(w,C,config,inBattle.custodyInserts,ids()).length,0);assert.equal(w.items.find(i=>i.id==='bagged_c').location.kind,'bag','its bag stays on the field');
  const settled=settle(w);assert.equal(settled.custody.find(r=>r.itemId==='bagged_c')?.to.kind,'lost','the bag still on the field is lost at the battle end');assert.equal(w.items.some(i=>i.id==='bagged_c'),false,'and its tombstone folds on entry to Preparation (8.3a D8, T7)');
  const io=intents(),grantsBefore=w.starterGrants.length;assert.equal(M.dischargeReadyPatients(w,config,io,ids()),true);const P=w.players.find(p=>p.id==='p_c');
  assert.equal(P.lifeState,'alive');assert.equal(P.deployed,true);assert.equal(P.eligibleWaveId,w.waveId);
  assert.deepEqual(w.items.find(i=>i.id==='cargo_c').location,{kind:'equipped',playerId:'p_c',slot:storedCatalog==='armor'?'armor':'weapon'},storedCatalog+' delivered into its empty slot');
  const deliveredAt=io.custodyInserts.findIndex(r=>r.cause==='storage-delivery'),starterAt=io.custodyInserts.findIndex(r=>r.cause==='starter');
  const starters=w.items.filter(i=>i.ownerId==='p_c'&&i.starter);assert.equal(starters.length,expectStarter?1:0,storedCatalog);
  assert.deepEqual(w.starterGrants.slice(grantsBefore).map(g=>[g.playerId,g.itemId]),expectStarter?[['p_c',starters[0].id]]:[]);
  if(expectStarter){assert.ok(deliveredAt>=0&&starterAt>deliveredAt,'storage is delivered before the starter grant');assert.deepEqual(starters[0].location,{kind:'equipped',playerId:'p_c',slot:'weapon'});assert.equal(E.sellValue(starters[0],config),0);}
  else assert.equal(starterAt,-1,'a delivered weapon prevents a duplicate starter');
  validateWorld(w,config);const again=intents();assert.equal(M.dischargeReadyPatients(w,config,again,ids()),false);assert.equal(G.deliverEligibleStorage(w,config,again,ids()),false);assert.deepEqual(again,intents(),'no second discharge, delivery or starter');
 }
});

test('5.3 R1 rescued rifle: bleed-out, ally pickup, victory storage, then the discharge equips it into the empty slot without a starter; an occupied slot keeps its item',()=>{
 const map=generateCamp('map_rescued_rifle',config),cell=map.walkable[0],nid=ids();
 const w=frameWorld({stateVersion:1,gameMs:0,lastObservedWallMs:1000,speed:1,testMode:true,runId:'run_rescued_rifle',waveId:'wave_rescued_rifle',phaseId:'phase_rescued_prep',map,items:[],starterGrants:[],players:[hero('p_o','Oscar',cell),hero('p_r','Romeo',cell)]},config);
 w.phase='hero-defense';w.phaseId='phase_rescued_hd';w.phaseStartedGameMs=0;w.phaseDueGameMs=null;w.enemies=[];
 const [O,R]=w.players;
 // Oscar wears a rifle and holds a spare shotgun and armor (ids sort rifle < shotgun < armor); Romeo wears a pistol.
 w.items=[item('gear_o1_rifle','p_o','rifle',{kind:'equipped',playerId:'p_o',slot:'weapon'}),item('gear_o2_shotgun','p_o','shotgun',{kind:'inventory',playerId:'p_o'}),item('gear_o3_armor','p_o','armor',{kind:'inventory',playerId:'p_o'}),item('gun_r','p_r','pistol',{kind:'equipped',playerId:'p_r',slot:'weapon'})];
 wound(O);validateWorld(w,config);
 const io=intents();assert.ok(M.admitToHospital(w,O,config,io,nid,'bleed-out'),'Oscar bleeds out');assert.equal(O.lifeState,'hospitalized');
 assert.deepEqual(w.items.filter(i=>i.ownerId==='p_o').map(i=>i.location.kind),['bag','bag','bag'],'all its named gear drops in its bag; its weapon slot is empty');
 const picked=GR.pickupBag(w,R,undefined,config,io,nid);assert.equal(picked.ok,true,'Romeo rescues the bag');validateWorld(w,config);
 settle(w);
 assert.deepEqual(where(w),{gear_o1_rifle:'storage:p_o',gear_o2_shotgun:'storage:p_o',gear_o3_armor:'storage:p_o',gun_r:'equipped'},'the victory secures the rescued gear in its owner storage');
 O.recoveryReady=true;O.hospitalUntilWallMs=w.lastObservedWallMs;validateWorld(w,config);
 const out=intents();assert.equal(M.dischargeReadyPatients(w,config,out,nid),true);assert.equal(O.lifeState,'alive');assert.equal(O.deployed,true);
 const loc=id=>w.items.find(i=>i.id===id).location;
 assert.deepEqual(loc('gear_o1_rifle'),{kind:'equipped',playerId:'p_o',slot:'weapon'},'the rescued rifle is worn again: the hero is armed');
 assert.deepEqual(loc('gear_o2_shotgun'),{kind:'inventory',playerId:'p_o'},'the second weapon finds the slot taken (item id order) and stays in inventory');
 assert.deepEqual(loc('gear_o3_armor'),{kind:'equipped',playerId:'p_o',slot:'armor'});
 assert.deepEqual(out.custodyInserts.map(r=>[r.itemId,r.from.kind,r.to.kind,r.actorId,r.cause]),[
  ['gear_o1_rifle','storage','inventory','system','storage-delivery'],['gear_o2_shotgun','storage','inventory','system','storage-delivery'],['gear_o3_armor','storage','inventory','system','storage-delivery'],
  ['gear_o1_rifle','inventory','equipped','system','equip'],['gear_o3_armor','inventory','equipped','system','equip']]);
 assert.equal(w.items.some(i=>i.starter),false,'no discharge starter');assert.equal(w.starterGrants.length,0);
 validateWorld(w,config);
 const again=intents();assert.equal(M.dischargeReadyPatients(w,config,again,nid),false);assert.equal(G.deliverEligibleStorage(w,config,again,nid),false);assert.deepEqual(again,intents(),'replaying the step changes nothing');
 // Occupied slot: Romeo's pistol stays worn and a stored rifle delivered by the Preparation sweep stays in inventory.
 w.items.push(item('stored_r','p_r','rifle',{kind:'storage',playerId:'p_r'}));validateWorld(w,config);
 const sweep=intents();assert.equal(G.deliverEligibleStorage(w,config,sweep,nid),true);
 assert.deepEqual(loc('stored_r'),{kind:'inventory',playerId:'p_r'});assert.deepEqual(loc('gun_r'),{kind:'equipped',playerId:'p_r',slot:'weapon'},'an occupied slot is never displaced');
 assert.deepEqual(sweep.custodyInserts.map(r=>[r.itemId,r.cause]),[['stored_r','storage-delivery']]);validateWorld(w,config);
});

test('V7 (8.3b): a carrier who returns another hero\'s gear at a victory earns first-gear-rescue once; a defeat awards nothing',()=>{
 const won=battle();assert.equal(won.A.achievements.includes('first-gear-rescue'),false);settle(won.w);
 assert.equal(won.A.achievements.filter(a=>a==='first-gear-rescue').length,1,'Alpha returned three foreign items and earns the achievement once');
 assert.equal(won.F.achievements.filter(a=>a==='first-gear-rescue').length,1,'8.4 U5: Foxtrot was wounded at the victory, its cargo still returned to Bravo, so it earns the achievement too');
 const lost=battle();lost.w.core.hp=0;settle(lost.w);
 assert.equal(lost.w.players.some(p=>p.achievements.includes('first-gear-rescue')),false,'a defeat returns nothing and awards nothing');
});

// 8.4 U5 (user decision 2026-11-15, game.md v0.4 §4): at a victory a wounded rescuer's cargo and a wounded hero's own gear go to their
// owners; nothing is lost but the uncollected bag. The owner gets it no later than its next valid Preparation deployment; a defeat is unchanged.
const conserved=(w,custody)=>{const seen=new Set();for(const i of w.items){assert.equal(seen.has(i.id),false,'one row per item id '+i.id);seen.add(i.id);const last=custody.filter(r=>r.itemId===i.id).at(-1);if(last)assert.deepEqual(last.to,i.location,'last custody row is the location of '+i.id);}};
test('8.4 U5 victory: a wounded rescuer\'s cargo reaches its owner and an evacuee\'s pistol waits in its storage until the discharge',()=>{
 for(const ownerInHospital of [false,true]){
  const {w,B,F}=battle();if(ownerInHospital){B.lifeState='hospitalized';B.hp=0;B.hospitalAdmissionWallMs=900;B.hospitalUntilWallMs=600900;offField(B);validateWorld(w,config);}
  const {custody,outcome}=settle(w);assert.equal(outcome.result,'victory');conserved(w,custody);
  const loc=id=>w.items.find(i=>i.id===id)?.location;
  assert.deepEqual(loc('cargo_fb'),ownerInHospital?{kind:'storage',playerId:'p_b'}:{kind:'inventory',playerId:'p_b'},'the wounded rescuer\'s cargo is with its owner (hospitalized owner: storage)');
  assert.deepEqual(custody.filter(r=>r.itemId==='cargo_fb').map(r=>[r.from.kind,r.to.kind,r.actorId,r.cause]),[['rescued',ownerInHospital?'storage':'inventory','p_f','wave-end-return']]);
  assert.deepEqual(loc('gun_f'),{kind:'storage',playerId:'p_f'},'the evacuee\'s own pistol is not lost');
  assert.deepEqual(custody.filter(r=>r.itemId==='gun_f').map(r=>[r.from.kind,r.to.kind,r.actorId,r.cause]),[['equipped','storage','system','wave-end-wounded-stored']]);
  assert.equal(custody.some(r=>r.to.kind==='lost'&&['cargo_fb','gun_f','gun_d','armor_d'].includes(r.itemId)),false);
  assert.equal(F.lifeState,'hospitalized');assert.equal(w.events.filter(e=>e.kind==='hospital'&&e.targetId==='p_f'&&e.text==='evacuation-stored').length,1);
  // Storage waits for the discharge: never during the hospital stay, then once, worn into the empty slot, with no extra starter.
  assert.equal(G.deliverEligibleStorage(w,config,intents(),ids()),false,'every storage owner is in hospital or away: the sweep delivers nothing');
  assert.deepEqual(loc('gun_f'),{kind:'storage',playerId:'p_f'},'a hospitalized evacuee keeps waiting');
  F.recoveryReady=true;F.hospitalUntilWallMs=w.lastObservedWallMs;validateWorld(w,config);
  const out=intents(),starters=w.starterGrants.length;assert.equal(M.dischargeReadyPatients(w,config,out,ids()),true);
  assert.deepEqual(loc('gun_f'),{kind:'equipped',playerId:'p_f',slot:'weapon'},'the pistol is worn again after the discharge');
  assert.equal(w.starterGrants.length,starters,'its own pistol prevents a discharge starter');validateWorld(w,config);
 }
});
test('8.4 U5 defeat is unchanged: a wounded rescuer\'s cargo and an evacuee\'s own gear are lost before the run reset',()=>{
 const {w}=battle();w.core.hp=0;const {custody,outcome}=settle(w);assert.equal(outcome.result,'defeat');
 assert.deepEqual(['cargo_fb','gun_f','gun_d','armor_d'].map(id=>causes(custody)[id]),['defeat-carried-loss','wave-end-wounded-loss','wave-end-wounded-loss','wave-end-wounded-loss']);
 assert.equal(custody.some(r=>r.cause==='wave-end-wounded-stored'),false);assert.equal(w.events.some(e=>e.text==='evacuation-stored'),false,'a defeat evacuation reports a loss');
});
