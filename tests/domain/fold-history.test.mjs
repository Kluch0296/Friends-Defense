import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {moduleAt} from '../helpers.mjs';

// Ticket 8.3a D8 (user decision 2026-11-07, U4(2)): every entry to Preparation (settleRunOutcome, victory and defeat) folds finished
// cycles: lost tombstones and the starter grants of the removed items leave the world after the wave result is in recentWaves; the
// loss count stays in recentWaves stats.gearLost. Battle gear rescue and owner storage of the finished battle are untouched.
const E=await moduleAt('src/domain/economy.ts');
const M=await moduleAt('src/domain/medical.ts');
const {settleRunOutcome}=await moduleAt('src/domain/run-outcome.ts');
const {loadGameConfig}=await moduleAt('src/domain/config.ts');
const {validateWorld}=await moduleAt('src/domain/state.ts');
const {generateCamp}=await moduleAt('src/domain/map.ts');
const {frameWorld}=await moduleAt('tests/frame-world.mjs');
const config=loadGameConfig(JSON.parse(readFileSync('config/game.json','utf8')));
const intents=()=>({custodyInserts:[]});
const ids=()=>{let n=0;return prefix=>prefix+'_fold_'+(++n);};
const at=cell=>({x:cell.x+.5,y:cell.y+.5});
const item=(id,ownerId,catalogId,location,starter=false)=>({id,ownerId,catalogId,condition:100,starter,location});
function hero(id,name,cell){return {id,name,level:1,xp:0,skills:{shooting:0,endurance:0,medicine:0},hp:100,maxHp:100,role:'defense',resources:{coins:160,ore:4,medkits:1},joined:true,deployed:true,manualPassive:false,lastEngagementWallMs:1000,position:at(cell),anchor:{...cell},defenseAnchor:{...cell},motionEpoch:0,task:null};}
// An HD battle that ends now. Alpha holds a starter pistol (with its grant), a shotgun and armor, and carries Charlie's rifle as rescue
// cargo; Bravo holds a pistol, armor and a held medkit instance; Charlie holds a pistol.
function battle(){
 const map=generateCamp('map_fold_test',config),cells=map.walkable.slice(0,3);assert.equal(cells.length,3);
 const w=frameWorld({stateVersion:1,gameMs:0,lastObservedWallMs:1000,speed:1,testMode:true,runId:'run_fold_test',waveId:'wave_fold_test',phaseId:'phase_fold_prep',map,items:[],starterGrants:[],players:[hero('p_a','Alpha',cells[0]),hero('p_b','Bravo',cells[1]),hero('p_c','Charlie',cells[2])]},config);
 w.phase='hero-defense';w.phaseId='phase_fold_hd';w.phaseStartedGameMs=0;w.phaseDueGameMs=null;w.enemies=[];
 w.items=[item('starter_a','p_a','pistol',{kind:'equipped',playerId:'p_a',slot:'weapon'},true),item('shotgun_a','p_a','shotgun',{kind:'inventory',playerId:'p_a'}),item('armor_a','p_a','armor',{kind:'equipped',playerId:'p_a',slot:'armor'}),
  item('cargo_c','p_c','rifle',{kind:'rescued',carrierId:'p_a',battleId:w.phaseId}),item('gun_b','p_b','pistol',{kind:'equipped',playerId:'p_b',slot:'weapon'}),item('armor_b','p_b','armor',{kind:'inventory',playerId:'p_b'}),
  item('medkit_b','p_b','medkit',{kind:'inventory',playerId:'p_b'}),item('gun_c','p_c','pistol',{kind:'equipped',playerId:'p_c',slot:'weapon'})];
 w.starterGrants=[{eventId:'starter_join_a',playerId:'p_a',itemId:'starter_a'}];
 validateWorld(w,config);return w;
}
function settle(w){const custody=[];assert.equal(settleRunOutcome(w,config,custody,ids()),true);validateWorld(w,config);return {custody,outcome:{eventId:w.phaseId.replace(/^phase_/,'')}};}
const lostRows=custody=>custody.filter(r=>r.to?.kind==='lost').map(r=>r.itemId).sort();
const live=w=>w.items.filter(i=>i.location.kind!=='lost');

test('8.3a D8 defeat: the reset run items leave the world with their starter grant; gearLost and the new starter pistol stay',()=>{
 const w=battle();for(const p of w.players.slice(1)){p.joined=false;p.deployed=false;p.deployedMapId=null;p.position=null;p.anchor=null;p.eligibleWaveId=null;}
 w.items=w.items.filter(i=>i.ownerId==='p_a'&&i.id!=='cargo_c');w.players=[w.players[0]];w.core.hp=0;validateWorld(w,config);
 const {custody,outcome}=settle(w);
 assert.equal(w.phase,'preparation');assert.equal(w.wave,1);
 assert.deepEqual(lostRows(custody),['armor_a','shotgun_a','starter_a'],'the three run items became tombstones in this settlement');
 assert.equal(w.items.filter(i=>i.location.kind==='lost').length,0,'no tombstone remains after the Preparation entry');
 assert.equal(w.recentWaves.at(-1).stats.gearLost,3,'the loss count is the same as before the fold');assert.equal(w.recentWaves.at(-1).outcome,'defeat');
 assert.deepEqual(w.items.map(i=>[i.catalogId,i.ownerId,i.starter,i.location.kind]).sort(),[['pistol','p_a',true,'equipped'],['stick','p_a',true,'inventory']]);const pistol=w.items.find(i=>i.catalogId==='pistol');
 assert.equal(w.starterGrants.length,2);assert.deepEqual(w.starterGrants.find(g=>g.itemId===pistol.id),{eventId:E.boundedId('starter:'+outcome.eventId+':p_a'),playerId:'p_a',itemId:pistol.id});
 assert.equal(w.starterGrants.some(g=>g.itemId==='starter_a'),false);
});

test('8.3a D8 victory: a medkit lost in hospital and gear lost at the battle end leave; rescued cargo and live gear are untouched',()=>{
 const w=battle(),[A,B]=w.players;B.lifeState='wounded';B.hp=0;B.bleedDueGameMs=45000;
 assert.ok(M.admitToHospital(w,B,config,intents(),ids(),'bleed-out'),'Bravo bleeds out this cycle');
 assert.equal(w.items.find(i=>i.id==='medkit_b').location.kind,'lost','the held medkit instance is lost in hospital (hospitalLosesConsumables)');
 assert.deepEqual(w.items.filter(i=>i.location.kind==='bag').map(i=>i.id).sort(),['armor_b','gun_b'],'Bravo\'s named gear waits in a bag');
 const alpha=structuredClone(w.items.filter(i=>i.ownerId==='p_a')),charlie=structuredClone(w.items.find(i=>i.id==='gun_c')),gearLost=w.stats.gearLost;assert.equal(gearLost,1);
 const {custody}=settle(w);
 assert.equal(w.phase,'preparation');assert.equal(w.recentWaves.at(-1).outcome,'victory');
 assert.deepEqual(lostRows(custody),['armor_b','gun_b'],'the uncollected bag is lost at the battle end');
 assert.deepEqual(w.items.filter(i=>['medkit_b','armor_b','gun_b'].includes(i.id)),[],'tombstones of the finished cycle are folded');
 assert.equal(w.items.filter(i=>i.location.kind==='lost').length,0);assert.equal(w.recentWaves.at(-1).stats.gearLost,3,'hospital medkit + two bagged items');
 assert.deepEqual(w.items.find(i=>i.id==='cargo_c').location,{kind:'inventory',playerId:'p_c'},'rescued cargo returns to its alive owner, not folded');
 assert.deepEqual(w.items.filter(i=>i.ownerId==='p_a'),alpha,'Alpha\'s live gear is unchanged');assert.deepEqual(w.items.find(i=>i.id==='gun_c'),charlie);
 assert.deepEqual(w.starterGrants,[{eventId:'starter_join_a',playerId:'p_a',itemId:'starter_a'}],'the grant of a live starter item stays');
 assert.equal(A.lifeState,'alive');
});

test('8.3a D8 a repeated run reset with the same event after the fold grants no second starter pistol',()=>{
 const w=battle();w.items=w.items.filter(i=>i.ownerId==='p_a'&&i.id!=='cargo_c');w.players=[w.players[0]];w.core.hp=0;validateWorld(w,config);
 const {outcome}=settle(w),before=structuredClone(w),repeat=intents();
 assert.deepEqual(E.resetRunEconomy(w,w.players[0],outcome.eventId,config,repeat,ids()),{lostItemIds:[],starterItemId:null});
 assert.deepEqual(w,before);assert.deepEqual(repeat,intents());assert.equal(w.items.filter(i=>i.starter).length,2);
});

test('8.3a D8 a world without tombstones is not changed by the fold',()=>{
 const w=battle(),before=structuredClone(w),items=w.items,grants=w.starterGrants;
 assert.deepEqual(E.foldFinishedHistory(w),[]);assert.deepEqual(w,before);assert.equal(w.items,items);assert.equal(w.starterGrants,grants);
});
