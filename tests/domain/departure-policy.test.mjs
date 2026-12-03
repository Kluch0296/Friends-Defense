import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {moduleAt} from '../helpers.mjs';

// Ticket 5.1 R2 (user decision on review-1 Q2): ONE departure gear policy, src/domain/economy.ts DEPARTURE_POLICY / leavesWithHero,
// decides which of a hero's own held items leave with a hero that leaves the battle wounded. Current balance: all named gear,
// equipped and unequipped. Both departures read it (bleed-out bag in medical.ts, wave-end evacuation loss in gear-settlement.ts),
// so a balance change is one edit there. These tests pin the current rule and prove that each departure goes through the policy.
// Ticket 5.3: both departures share one rule (GDD §7 "same loss/rescue bookkeeping"); a held consumable instance stays for the
// configured hospital consumable policy in both.
const E=await moduleAt('src/domain/economy.ts');
const M=await moduleAt('src/domain/medical.ts');
const {settleRunOutcome}=await moduleAt('src/domain/run-outcome.ts');
const {loadGameConfig}=await moduleAt('src/domain/config.ts');
const {validateWorld}=await moduleAt('src/domain/state.ts');
const {generateCamp}=await moduleAt('src/domain/map.ts');
const {frameWorld}=await moduleAt('tests/frame-world.mjs');
const config=loadGameConfig(JSON.parse(readFileSync('config/game.json','utf8')));

// Alternative balances a future change could pick; the tests pass them explicitly instead of editing the shipped policy.
const EQUIPPED_ONLY={'bleed-out':{slots:['equipped'],categories:['weapon','armor','gear']},'wave-end-evacuation':{slots:['equipped'],categories:'any'}};
const KEEP_ALL={'bleed-out':{slots:[],categories:'any'},'wave-end-evacuation':{slots:[],categories:'any'}};

const item=(id,ownerId,catalogId,location)=>({id,ownerId,catalogId,condition:100,starter:false,location});
function hero(id,name,cell){return {id,name,level:1,xp:0,skills:{shooting:0,endurance:0,medicine:0},hp:100,maxHp:100,role:'defense',resources:{coins:160,ore:4,medkits:1},joined:true,deployed:true,manualPassive:false,lastEngagementWallMs:1000,position:{x:cell.x+.5,y:cell.y+.5},anchor:{...cell},defenseAnchor:{...cell},motionEpoch:0,task:null};}
// HD world, no enemies, core alive: Alpha (alive, own pistol) and Bravo (wounded: equipped pistol, spare armor in inventory, and
// Alpha's rifle as carried rescue cargo).
function world(){
 const map=generateCamp('map_departure_test',config),[a,b]=map.walkable;assert.ok(a&&b);
 const w=frameWorld({stateVersion:1,gameMs:0,lastObservedWallMs:1000,speed:1,testMode:true,runId:'run_departure_test',waveId:'wave_departure_test',phaseId:'phase_departure_prep',map,items:[],starterGrants:[],players:[hero('p_a','Alpha',a),hero('p_b','Bravo',b)]},config);
 w.phase='hero-defense';w.phaseId='phase_departure_hd';w.phaseStartedGameMs=0;w.phaseDueGameMs=null;
 w.items=[item('item_gun_a','p_a','pistol',{kind:'equipped',playerId:'p_a',slot:'weapon'}),item('item_gun_b','p_b','pistol',{kind:'equipped',playerId:'p_b',slot:'weapon'}),item('item_armor_b','p_b','armor',{kind:'inventory',playerId:'p_b'}),item('item_rifle_a','p_a','rifle',{kind:'rescued',carrierId:'p_b',battleId:w.phaseId})];
 const B=w.players[1];B.lifeState='wounded';B.hp=0;B.bleedDueGameMs=45000;validateWorld(w,config);return {w,B};
}
const ids=()=>{let n=0;return prefix=>prefix+'_r2_'+(++n);};
function bleedOut(...policy){const {w,B}=world(),io={custodyInserts:[]},result=M.admitToHospital(w,B,config,io,ids(),'bleed-out',...policy);validateWorld(w,config);return {w,io,result};}
function evacuate(...policy){const {w}=world(),custody=[];assert.equal(settleRunOutcome(w,config,custody,ids(),...policy),true);validateWorld(w,config);return {w,custody,stats:w.recentWaves.at(-1).stats};}
// 8.4 U5: the same battle lost (core destroyed): the evacuee's departing own gear is lost before the run reset.
function evacuateDefeat(...policy){const {w}=world(),custody=[];w.core.hp=0;assert.equal(settleRunOutcome(w,config,custody,ids(),...policy),true);validateWorld(w,config);return {w,custody};}
const where=w=>Object.fromEntries(w.items.map(i=>[i.id,i.location.kind]));
const bravoMoved=(custody,to)=>custody.filter(r=>r.ownerId==='p_b'&&r.to.kind===to).map(r=>r.itemId).sort();

test('5.1 R2 departure policy pins the current balance: all named gear, equipped and unequipped',()=>{
 assert.deepEqual(E.DEPARTURE_POLICY,{'bleed-out':{slots:['equipped','inventory'],categories:['weapon','armor','gear']},'wave-end-evacuation':{slots:['equipped','inventory'],categories:['weapon','armor','gear']}});
 assert.equal(E.DEPARTURE_POLICY['wave-end-evacuation'],E.DEPARTURE_POLICY['bleed-out'],'5.3: one shared departure rule');
 for(const value of [E.DEPARTURE_POLICY,E.DEPARTURE_POLICY['bleed-out'],E.DEPARTURE_POLICY['bleed-out'].slots,E.DEPARTURE_POLICY['bleed-out'].categories,E.DEPARTURE_POLICY['wave-end-evacuation'],E.DEPARTURE_POLICY['wave-end-evacuation'].slots])assert.ok(Object.isFrozen(value),'the shipped policy cannot be mutated at runtime');
 // [item, leaves at bleed-out, leaves at wave-end evacuation] for hero p_b.
 const cases=[
  [item('i_gun','p_b','pistol',{kind:'equipped',playerId:'p_b',slot:'weapon'}),true,true],
  [item('i_armor','p_b','armor',{kind:'inventory',playerId:'p_b'}),true,true],
  [item('i_rifle','p_b','rifle',{kind:'inventory',playerId:'p_b'}),true,true],
  [item('i_medkit','p_b','medkit',{kind:'inventory',playerId:'p_b'}),false,false],
  [item('i_foreign','p_a','pistol',{kind:'equipped',playerId:'p_a',slot:'weapon'}),false,false],
  [item('i_cargo','p_a','rifle',{kind:'rescued',carrierId:'p_b',battleId:'phase_x'}),false,false],
  [item('i_stored','p_b','armor',{kind:'storage',playerId:'p_b'}),false,false],
  [item('i_bagged','p_b','pistol',{kind:'bag',bagId:'bag_x',battleId:'phase_x'}),false,false],
  [item('i_lost','p_b','pistol',{kind:'lost',eventId:'event_x'}),false,false]];
 for(const [i,bleed,evac] of cases){
  assert.equal(E.leavesWithHero(i,'p_b','bleed-out',config),bleed,i.id+' at bleed-out');
  assert.equal(E.leavesWithHero(i,'p_b','wave-end-evacuation',config),evac,i.id+' at wave-end evacuation');
  for(const kind of ['bleed-out','wave-end-evacuation'])assert.equal(E.leavesWithHero(i,'p_b',kind,config,E.DEPARTURE_POLICY),E.leavesWithHero(i,'p_b',kind,config),'the default argument is the shipped policy');
 }
 assert.deepEqual(cases.map(([i])=>E.leavesWithHero(i,'p_b','bleed-out',config,EQUIPPED_ONLY)),[true,false,false,false,false,false,false,false,false],'equipped only keeps spares');
 assert.deepEqual(cases.map(([i])=>E.leavesWithHero(i,'p_b','wave-end-evacuation',config,KEEP_ALL)),cases.map(()=>false));
});

test('5.1 R2 bleed-out bags exactly what the departure policy selects; carried cargo always leaves the patient',()=>{
 const shipped=bleedOut();
 assert.deepEqual(where(shipped.w),{item_gun_a:'equipped',item_gun_b:'bag',item_armor_b:'bag',item_rifle_a:'bag'});
 assert.deepEqual(shipped.w.bags.map(b=>b.ownerId),['p_a','p_b'],'one bag per original owner');assert.deepEqual(shipped.result.bagIds,shipped.w.bags.map(b=>b.id));
 assert.deepEqual(shipped.io.custodyInserts.map(r=>[r.itemId,r.from.kind,r.to.kind,r.cause]),[['item_rifle_a','rescued','bag','bleed-out-drop'],['item_armor_b','inventory','bag','bleed-out-drop'],['item_gun_b','equipped','bag','bleed-out-drop']]);
 const explicit=bleedOut(E.DEPARTURE_POLICY);
 assert.deepEqual(explicit.w,shipped.w,'passing the shipped policy changes nothing');assert.deepEqual(explicit.io,shipped.io);assert.deepEqual(explicit.result,shipped.result);
 const equipped=bleedOut(EQUIPPED_ONLY);
 assert.deepEqual(where(equipped.w),{item_gun_a:'equipped',item_gun_b:'bag',item_armor_b:'inventory',item_rifle_a:'bag'},'the spare armor stays with the patient');
 assert.equal(equipped.w.players[1].lifeState,'hospitalized');assert.deepEqual(equipped.w.bags.map(b=>b.ownerId),['p_a','p_b']);
 const kept=bleedOut(KEEP_ALL);
 assert.deepEqual(where(kept.w),{item_gun_a:'equipped',item_gun_b:'equipped',item_armor_b:'inventory',item_rifle_a:'bag'},'cargo is a world invariant, not balance');
 assert.deepEqual(kept.w.bags.map(b=>b.ownerId),['p_a']);
});

test('5.1 R2 wave-end evacuation secures (victory, 8.4 U5) exactly what the departure policy selects',()=>{
 const shipped=evacuate();
 assert.equal(shipped.w.phase,'preparation');assert.equal(shipped.w.players[1].lifeState,'hospitalized');
 // 8.4 U5 (game.md v0.4 §4): on a victory the evacuee's departing own gear waits in its storage and the cargo it carried returns to Alpha.
 assert.deepEqual(where(shipped.w),{item_gun_a:'equipped',item_gun_b:'storage',item_armor_b:'storage',item_rifle_a:'inventory'});
 assert.deepEqual(shipped.custody.map(r=>[r.itemId,r.to.kind,r.cause]),[['item_gun_b','storage','wave-end-wounded-stored'],['item_armor_b','storage','wave-end-wounded-stored'],['item_rifle_a','inventory','wave-end-return']]);
 assert.equal(shipped.stats.gearLost,0);assert.equal(shipped.stats.gearReturned,3);
 const explicit=evacuate(E.DEPARTURE_POLICY);
 assert.deepEqual(explicit.w,shipped.w,'passing the shipped policy changes nothing');assert.deepEqual(explicit.custody,shipped.custody);
 const equipped=evacuate(EQUIPPED_ONLY);
 assert.deepEqual(where(equipped.w),{item_gun_a:'equipped',item_gun_b:'storage',item_armor_b:'inventory',item_rifle_a:'inventory'});assert.deepEqual(equipped.custody.filter(r=>r.to.kind==='storage').map(r=>r.itemId).sort(),['item_gun_b']);assert.equal(equipped.stats.gearLost,0);
 const kept=evacuate(KEEP_ALL);
 assert.deepEqual(where(kept.w),{item_gun_a:'equipped',item_gun_b:'equipped',item_armor_b:'inventory',item_rifle_a:'inventory'});assert.deepEqual(kept.custody.filter(r=>r.to.kind==='storage'),[]);assert.equal(kept.stats.gearLost,0);
 // Defeat (unchanged): the same selection is lost before the run reset, and so is the carried cargo.
 assert.deepEqual(evacuateDefeat().custody.filter(r=>r.cause!=='run-reset'&&r.from!==null).map(r=>[r.itemId,r.to.kind,r.cause]),[['item_gun_b','lost','wave-end-wounded-loss'],['item_armor_b','lost','wave-end-wounded-loss'],['item_rifle_a','lost','defeat-carried-loss']]);
});

test('5.1 R2 both departures take the same own gear from the hero under every policy',()=>{
 for(const [name,policy] of [['shipped',[]],['explicit',[E.DEPARTURE_POLICY]],['equipped only',[EQUIPPED_ONLY]],['keep all',[KEEP_ALL]]]){
  // 8.4 U5: a victory evacuation secures the selection in storage, a defeat evacuation loses it; both equal the bleed-out bag.
  const bagged=bravoMoved(bleedOut(...policy).io.custodyInserts,'bag'),stored=bravoMoved(evacuate(...policy).custody,'storage'),lost=bravoMoved(evacuateDefeat(...policy).custody.filter(r=>r.cause==='wave-end-wounded-loss'),'lost');
  assert.deepEqual(bagged,stored,name);assert.deepEqual(bagged,lost,name+' (defeat)');
 }
 assert.deepEqual(bravoMoved(bleedOut().io.custodyInserts,'bag'),['item_armor_b','item_gun_b']);
});
