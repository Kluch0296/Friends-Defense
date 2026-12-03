import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {moduleAt} from '../helpers.mjs';

// Ticket 5.4 refactor sweep (epic-medical-gear): guards for the cleaned-up life/custody rules. Each sweep package appends its section;
// none of them changes a game rule except the NIT-8 reply text, which stops promising a revive that the bleed deadline wins, and packages M
// and R1 (user decisions D4 and D9), which let an acting medic keep reviving and healing under fire.
const E=await moduleAt('src/domain/economy.ts');
const C=await moduleAt('src/domain/config.ts');
const P=await moduleAt('src/domain/progression.ts');
const config=C.loadGameConfig(JSON.parse(readFileSync('config/game.json','utf8')));
const intents=()=>({custodyInserts:[]});
const ids=()=>{let n=0;return prefix=>prefix+'_s54_'+(++n);};
const byId=(a,b)=>a.id<b.id?-1:a.id>b.id?1:0;
const at=cell=>({x:cell.x+.5,y:cell.y+.5});
const item=(id,ownerId,catalogId,location)=>({id,ownerId,catalogId,condition:100,starter:false,location});
function hero(id,name,cell){return {id,name,level:1,xp:0,skills:{shooting:0,endurance:0,medicine:0},hp:100,maxHp:100,role:'defense',resources:{coins:160,ore:4,medkits:1},joined:true,deployed:cell!==null,manualPassive:false,lastEngagementWallMs:1000,position:cell?at(cell):null,anchor:cell?{...cell}:null,defenseAnchor:cell?{...cell}:null,motionEpoch:0,task:null};}

// ==== Package A: economy.ts policy comments (review 5.1 NIT-9/NIT-10, review 5.3 R2-5)

test('5.4 NIT-9/NIT-10 the category summary agrees with the one departure policy: all named gear, never consumables',()=>{
 assert.equal(E.CATEGORY_POLICY.run.hospital,'named-rescue');assert.equal(E.CATEGORY_POLICY.consumable.hospital,'configured-loss');
 assert.equal(E.CATEGORY_POLICY.resource.hospital,'keep');assert.equal(E.CATEGORY_POLICY.permanent.hospital,'keep');
 for(const kind of ['bleed-out','wave-end-evacuation']){
  const rule=E.DEPARTURE_POLICY[kind];assert.ok(Object.isFrozen(rule),kind);
  assert.deepEqual([...rule.slots],['equipped','inventory'],kind+': D15 all named gear, equipped and unequipped');
  assert.notEqual(rule.categories,'any',kind+': consumables are decided by the hospital consumable policy, not by departure balance');
  assert.deepEqual([...rule.categories],['weapon','armor','gear'],kind);
 }
 // 'named-rescue' is exactly the run category: every weapon/armor/gear catalog item leaves with a departing hero, no consumable does.
 for(const def of config.gear.items){
  const held=item('i_'+def.id,'p_x',def.id,{kind:'inventory',playerId:'p_x'});
  for(const kind of ['bleed-out','wave-end-evacuation'])assert.equal(E.leavesWithHero(held,'p_x',kind,config),E.itemCategory(config,def.id)==='run',kind+' '+def.id);
 }
});

test('5.4 R2-5 every weapon a hero can own is unlocked for it (shipped config), so the usable-weapon rule needs no unlock check',()=>{
 const unlocks=new Map(config.progression.unlocks.map(u=>[u.id,u])),weapons=config.gear.items.filter(i=>i.category==='weapon').map(i=>i.id).sort();
 assert.deepEqual(weapons,config.catalogs.weapons.map(w=>w.kind).sort(),'every weapon item is a combat weapon kind');
 for(const id of weapons)assert.ok(unlocks.has(id),id+' has an unlock with its own id (hero.ts weaponFor fires only unlocked weapons)');
 assert.equal(C.STARTER_CATALOG_ID,'pistol');const starter=unlocks.get(C.STARTER_CATALOG_ID);assert.equal(starter.level,1);assert.equal(starter.skill,null);
 const sold=config.catalogs.shop.filter(s=>s.category==='weapon');assert.ok(sold.length>0);
 for(const entry of sold){
  if(entry.requiredUnlock===null)assert.equal(entry.id,C.STARTER_CATALOG_ID,entry.id+': only the starter weapon is sold without its own unlock');
  else assert.equal(entry.requiredUnlock,entry.id,entry.id+': a sold weapon requires its own unlock');
 }
 // The buy command records due unlocks before the shop check, so a purchase always leaves the bought weapon in the buyer's unlocks.
 const profile={level:1,skills:{shooting:3,endurance:2,medicine:0},unlocks:['pistol']};P.refreshUnlocks(profile,config);
 for(const entry of sold)if(P.unlockDue(profile,unlocks.get(entry.id)))assert.ok(profile.unlocks.includes(entry.id),entry.id+' is recorded once its requirement is met');
});

// ==== Package B: one home-Preparation gate (review 5.3 F8) and the owner-grouped storage sweep (review 5.3 F6)

const G=await moduleAt('src/domain/gear-settlement.ts');
const M=await moduleAt('src/domain/medical.ts');
const {validateWorld}=await moduleAt('src/domain/state.ts');
const {generateCamp}=await moduleAt('src/domain/map.ts');
const {frameWorld}=await moduleAt('tests/frame-world.mjs');
// Home-camp Preparation. Alpha, Charlie and Delta are deployed; Bravo is in hospital (recovery ready only when asked). Alpha has a stored
// pistol and armor and empty slots; Bravo has a stored rifle; Charlie has nothing stored; Delta wears its pistol and has a stored rifle.
function prepWorld({bravoReady=false}={}){
 const map=generateCamp('map_sweep_test',config),cells=map.walkable.slice(0,3);assert.equal(cells.length,3);
 const w=frameWorld({stateVersion:1,gameMs:0,lastObservedWallMs:1000,speed:1,testMode:true,runId:'run_sweep_test',waveId:'wave_sweep_test',phaseId:'phase_sweep_prep',map,items:[],starterGrants:[],players:[hero('p_a','Alpha',cells[0]),hero('p_b','Bravo',null),hero('p_c','Charlie',cells[1]),hero('p_d','Delta',cells[2])]},config);
 Object.assign(w.players[1],{lifeState:'hospitalized',hp:0,hospitalAdmissionWallMs:bravoReady?0:1000,hospitalUntilWallMs:bravoReady?1000:601000,recoveryReady:bravoReady});
 w.items=[item('sa_1_pistol','p_a','pistol',{kind:'storage',playerId:'p_a'}),item('sa_2_armor','p_a','armor',{kind:'storage',playerId:'p_a'}),item('sb_1_rifle','p_b','rifle',{kind:'storage',playerId:'p_b'}),item('gd_pistol','p_d','pistol',{kind:'equipped',playerId:'p_d',slot:'weapon'}),item('sd_1_rifle','p_d','rifle',{kind:'storage',playerId:'p_d'})];
 validateWorld(w,config);return w;
}

test('5.4 F6 the owner-grouped Preparation storage sweep equals visiting every player in id order',()=>{
 const w=prepWorld(),ref=structuredClone(w);
 const io=intents();assert.equal(G.deliverEligibleStorage(w,config,io,ids()),true);
 const rio=intents(),rid=ids();for(const p of [...ref.players].sort(byId))G.deliverOwnerStorage(ref,p,config,rio.custodyInserts,rid);
 assert.deepEqual(w,ref,'the same world as the per-player loop');assert.deepEqual(io,rio,'the same custody rows, ids and order');
 assert.deepEqual(io.custodyInserts.map(r=>[r.itemId,r.from.kind,r.to.kind,r.actorId,r.cause]),[
  ['sa_1_pistol','storage','inventory','system','storage-delivery'],['sa_2_armor','storage','inventory','system','storage-delivery'],
  ['sa_1_pistol','inventory','equipped','system','equip'],['sa_2_armor','inventory','equipped','system','equip'],
  ['sd_1_rifle','storage','inventory','system','storage-delivery']]);
 assert.deepEqual(w.events.filter(e=>e.kind==='gear-return').map(e=>[e.targetId,e.amount,e.text]),[['p_a',2,'storage-delivery'],['p_d',1,'storage-delivery']]);
 assert.deepEqual(w.items.find(i=>i.id==='sb_1_rifle').location,{kind:'storage',playerId:'p_b'},'a hospitalized owner keeps waiting');
 assert.deepEqual(w.items.find(i=>i.id==='gd_pistol').location,{kind:'equipped',playerId:'p_d',slot:'weapon'},'an occupied slot is never displaced');
 assert.deepEqual(w.items.find(i=>i.id==='sd_1_rifle').location,{kind:'inventory',playerId:'p_d'});
 validateWorld(w,config);
 const again=intents();assert.equal(G.deliverEligibleStorage(w,config,again,ids()),false);assert.deepEqual(again,intents(),'delivery happens once');
 // Only waiting owners hold storage: nothing changes and nothing is written.
 const waiting=prepWorld();waiting.items=waiting.items.filter(i=>i.ownerId==='p_b');validateWorld(waiting,config);
 const before=structuredClone(waiting),idle=intents();
 assert.equal(G.deliverEligibleStorage(waiting,config,idle,ids()),false);assert.deepEqual(waiting,before);assert.deepEqual(idle,intents());
 const empty=prepWorld();empty.items=[];const untouched=structuredClone(empty);assert.equal(G.deliverEligibleStorage(empty,config,idle,ids()),false);assert.deepEqual(empty,untouched);
});

test('5.4 F8 one home-Preparation predicate gates both the hospital discharge and the owner-storage delivery',()=>{
 const base=prepWorld({bravoReady:true});assert.equal(G.homePreparation(base),true);
 for(const [label,edit] of [['TD build',x=>{x.phase='td-build';}],['hero defense',x=>{x.phase='hero-defense';}],['TD map',x=>{x.map.kind='td';}],['another map',x=>{x.map.id='map_elsewhere';}]]){
  const x=structuredClone(base);edit(x);assert.equal(G.homePreparation(x),false,label);
  for(const p of x.players)assert.equal(G.storageDeliveryEligible(x,p),false,label+' '+p.id);
  const before=structuredClone(x),io=intents();
  assert.equal(M.dischargeReadyPatients(x,config,io,ids()),false,label+': no discharge');assert.equal(G.deliverEligibleStorage(x,config,io,ids()),false,label+': no delivery');
  assert.deepEqual(x,before,label+': nothing moves');assert.deepEqual(io,intents(),label);
 }
 // In the home Preparation the same gate admits both: Bravo is discharged and receives its own stored rifle (worn, so no starter), then
 // the sweep serves Alpha and Delta.
 const w=structuredClone(base),io=intents(),nid=ids();
 assert.equal(M.dischargeReadyPatients(w,config,io,nid),true);const B=w.players.find(p=>p.id==='p_b');
 assert.equal(B.lifeState,'alive');assert.equal(G.storageDeliveryEligible(w,B),true,'a discharged hero is an eligible Preparation deployment');
 assert.deepEqual(w.items.find(i=>i.id==='sb_1_rifle').location,{kind:'equipped',playerId:'p_b',slot:'weapon'});
 assert.equal(w.items.some(i=>i.ownerId==='p_b'&&i.starter),false,'the delivered rifle prevents a starter');assert.deepEqual(w.starterGrants,base.starterGrants);
 assert.equal(G.deliverEligibleStorage(w,config,io,nid),true);assert.equal(w.items.filter(i=>i.location.kind==='storage').length,0);validateWorld(w,config);
});

// ==== Package C: named engine seams in gameplay.ts (review 5.3 F8) and the truthful !помочь reply (review 5.1 NIT-8)

const {gameplayDomains}=await moduleAt('src/application/gameplay.ts');
// Hero defense: Ira (alive, one medkit) stands one cell from Sasha, who is wounded and bleeds out bleedInGameMs from now.
function hdWorld(bleedInGameMs){
 const map=generateCamp('map_sweep_hd',config),origin=map.walkable[0],next=map.walkable.find(c=>Math.abs(c.x-origin.x)+Math.abs(c.y-origin.y)===1);assert.ok(next);
 const w=frameWorld({stateVersion:1,gameMs:0,lastObservedWallMs:1000,speed:1,testMode:true,runId:'run_sweep_hd',waveId:'wave_sweep_hd',phaseId:'phase_sweep_hd',map,items:[],starterGrants:[],players:[hero('p_ally','Ира',origin),hero('p_hurt','Саша',next)]},config);
 w.phase='hero-defense';w.phaseStartedGameMs=0;w.phaseDueGameMs=null;w.enemies=[];
 Object.assign(w.players[1],{lifeState:'wounded',hp:0,bleedDueGameMs:w.gameMs+bleedInGameMs});
 validateWorld(w,config);return w;
}

test('5.4 NIT-8 a !помочь reply never promises a revive that the bleed deadline wins (an exact tie included)',()=>{
 const revive=gameplayDomains().player.revive,base=config.injury.reviveBaseGameMs;assert.equal(base,8000);
 for(const [bleedIn,late] of [[base-1000,true],[base,true],[base+50,false]]){
  const w=hdWorld(bleedIn),ally=w.players[0];
  const r=revive(w,ally,{type:'revive',selector:'p_hurt'},'task_nit8_'+bleedIn,intents(),config);
  assert.equal(r.ok,true,JSON.stringify(r));assert.equal(r.code,'TASK_STARTED');
  assert.equal(/не успеет: герой уйдёт в госпиталь раньше, резерв вернётся\./.test(r.message),late,bleedIn+': '+r.message);
  assert.equal(/герой встанет с 30% HP\./.test(r.message),!late,bleedIn+': '+r.message);
  assert.ok(r.message.startsWith('Помощь начата: Саша · 8 с игры; '),r.message);assert.match(r.message,/ Резерв: монеты 0, руда 0, аптечки 1\./);
  assert.equal(ally.task.kind,'revive');assert.equal(ally.task.dueGameMs,base,'the channel itself is unchanged');assert.equal(ally.resources.medkits,0,'one medkit escrowed as before');
  const again=revive(w,ally,{type:'revive',selector:'p_hurt'},'task_nit8_again',intents(),config);assert.equal(again.code,'ALREADY_ACTIVE');assert.equal(ally.resources.medkits,0);
 }
});

// ==== Package M: an acting medic keeps reviving under fire (user decision D4, review 5.1 MINOR-4); R1 extends it to heals (user decision D9)

test('5.4 D4/D9 a hit interrupts every revive or heal channel except one of an acting medic',()=>{
 const w=hdWorld(45000),ally=w.players[0],hurt=w.players[1],awake=ally.lastEngagementWallMs;
 assert.equal(M.damageInterruptsChannel(w,ally,config),false,'no channel: nothing to interrupt');
 assert.equal(M.startMedicalTask(w,ally,'revive',hurt,'task_d4_ally',config).ok,true);const revive=ally.task;
 for(const kind of ['revive','heal']){
  ally.task={...revive,kind};ally.role='defense';ally.manualPassive=false;w.lastObservedWallMs=awake;
  assert.equal(M.damageInterruptsChannel(w,ally,config),true,kind+': a non-medic rescuer is interrupted by damage');
  ally.role='medic';assert.equal(M.actingMedic(w,ally,config),true);
  assert.equal(M.damageInterruptsChannel(w,ally,config),false,kind+': D4/D9: an acting medic keeps its channel under fire');
  ally.manualPassive=true;assert.equal(M.damageInterruptsChannel(w,ally,config),true,kind+': a manually passive medic is not an acting medic');
  ally.manualPassive=false;w.lastObservedWallMs=awake+config.activity.inactiveWallMs;
  assert.equal(M.damageInterruptsChannel(w,ally,config),true,kind+': an inactive medic is not an acting medic');
 }
 w.lastObservedWallMs=awake;ally.task={...revive,kind:'move'};assert.equal(M.damageInterruptsChannel(w,ally,config),false,'not a channel');
});

test('5.4 D4/D9 the !помочь and !лечить replies name the interruptions that apply: an acting medic is told that fire does not stop it',()=>{
 const revive=gameplayDomains().player.revive,tail=' Резерв: монеты 0, руда 0, аптечки 1. ';
 const mw=hdWorld(45000),medic=mw.players[0];medic.role='medic';
 const r=revive(mw,medic,{type:'revive',selector:'p_hurt'},'task_d4_medic',intents(),config);
 assert.equal(r.code,'TASK_STARTED',JSON.stringify(r));assert.ok(r.message.startsWith('Помощь начата: Саша · 5 с игры; герой встанет с 30% HP.'),r.message);
 assert.ok(r.message.endsWith(tail+'Под огнём медик не прерывается; движение или смена фазы и ваше ранение прервут действие и вернут резерв.'),r.message);
 assert.equal(medic.task.dueGameMs,config.injury.medicReviveGameMs,'the medic channel itself is unchanged');
 const aw=hdWorld(45000),ally=aw.players[0];
 const s=revive(aw,ally,{type:'revive',selector:'p_hurt'},'task_d4_ally',intents(),config);
 assert.equal(s.code,'TASK_STARTED');assert.ok(s.message.endsWith(tail+'Урон по вам, движение или смена фазы прервут действие и вернут резерв.'),s.message);
 // D9: an acting medic's !лечить on a living, injured ally gets the same under-fire clause.
 const hw=hdWorld(45000),healer=hw.players[0],patient=hw.players[1];healer.role='medic';Object.assign(patient,{lifeState:'alive',hp:40,bleedDueGameMs:null});
 const h=gameplayDomains().player.heal(hw,healer,{type:'heal',selector:'p_hurt'},'task_d9_heal',intents(),config);
 assert.equal(h.code,'TASK_STARTED',JSON.stringify(h));assert.ok(h.message.startsWith('Лечение начато: Саша · 5 с игры, до +150 HP.'),h.message);
 assert.ok(h.message.endsWith(tail+'Под огнём медик не прерывается; движение или смена фазы и ваше ранение прервут действие и вернут резерв.'),h.message);
 assert.equal(healer.task.kind,'heal');assert.equal(healer.task.dueGameMs,config.tasks.healGameMs,'the heal uses the current application duration');
});
