// One-off full wipe: a saved world without the current epoch is started over once; heroes keep identity only.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {moduleAt} from '../helpers.mjs';
const {frameWorld}=await moduleAt('tests/frame-world.mjs');
const {generateCamp}=await moduleAt('src/domain/map.ts');
const {loadGameConfig}=await moduleAt('src/domain/config.ts');
const {restoreWorldInfo,validateWorld}=await moduleAt('src/domain/state.ts');
const {WIPE_EPOCH}=await moduleAt('src/domain/wipe.ts');
const {createItem}=await moduleAt('src/domain/economy.ts');
const config=loadGameConfig(JSON.parse(readFileSync('config/game.json','utf8')));
const id=prefix=>prefix+'_'+Math.random().toString(36).slice(2);

const hero=(pid,joined)=>({id:pid,name:'Герой '+pid,level:9,xp:480,skills:{shooting:12,endurance:7,medicine:3,construction:5},hp:900,maxHp:1300,role:'attack',resources:{coins:777,ore:55,medkits:4},joined,deployed:joined,manualPassive:false,lastEngagementWallMs:0,position:joined?{x:4.5,y:4.5}:null,anchor:null,defenseAnchor:null,motionEpoch:3,task:null});
function oldWorld(){
 const map=generateCamp('map_wipe',config);
 const w=frameWorld({stateVersion:1,gameMs:5000,lastObservedWallMs:1000,speed:1,testMode:false,runId:'run_old',waveId:'wave_old',phaseId:'phase_old',map,items:[],starterGrants:[],players:[hero('p_active',true),hero('p_passive',true),hero('p_left',false)]},config);
 w.players[1].manualPassive=true;w.players[0].unlocks.push('shotgun');w.players[0].achievements.push('first-blood');w.players[0].consumables={bandage:2};
 w.players[0].victories={runId:'run_old',count:3,lastWaveId:'wave_old'};w.players[2].lifeState='hospitalized';
 for(const p of w.players)createItem(w,{ownerId:p.id,catalogId:'pistol',starter:false,location:{kind:'inventory',playerId:p.id}},p.id,'test',[],id);
 w.wave=12;w.recentWaves=[{waveId:'old',wave:11,outcome:'victory',stats:w.stats}];w.teamReserve=40;
 delete w.wipeEpoch;
 return w;
}

test('a world from before the epoch is wiped once: new run, wave 1, every profile at level 1 with starter gear',()=>{
 const first=restoreWorldInfo(structuredClone(oldWorld()),config);
 assert.equal(first.upgraded,true);const w=first.world;
 assert.equal(w.wipeEpoch,WIPE_EPOCH);assert.notEqual(w.runId,'run_old');assert.notEqual(w.map.id,'map_wipe');
 assert.equal(w.wave,1);assert.equal(w.phase,'preparation');assert.equal(w.recentWaves.length,0);assert.equal(w.teamReserve,0);
 assert.deepEqual([...w.players.map(p=>p.id)].sort(),['p_active','p_left','p_passive'],'every hero keeps the id');
 for(const p of w.players){
  assert.equal(p.level,1);assert.equal(p.xp,0);assert.deepEqual(p.skills,{shooting:0,endurance:0,medicine:0,construction:0});
  assert.equal(p.hp,config.starter.hp);assert.equal(p.maxHp,config.starter.hp);assert.equal(p.lifeState,'alive');
  assert.deepEqual(p.resources,{coins:config.starter.coins,ore:config.starter.ore,medkits:config.starter.medkits});
  assert.equal(p.achievements.length,0);assert.equal(p.victories,undefined);assert.equal(p.consumables,undefined);assert.equal(p.task,null);
  assert.ok(!p.unlocks.includes('shotgun'));assert.equal(p.name,'Герой '+p.id);
  const items=w.items.filter(i=>i.ownerId===p.id);
  assert.ok(items.length>=1&&items.every(i=>i.starter),p.id+' holds only starter items');
  assert.ok(items.some(i=>i.location.kind==='equipped'&&i.location.slot==='weapon'),p.id+' has a starter weapon in hand');
 }
 const active=w.players.find(p=>p.id==='p_active'),passive=w.players.find(p=>p.id==='p_passive'),left=w.players.find(p=>p.id==='p_left');
 assert.equal(active.joined,true);assert.equal(active.deployed,true);assert.equal(active.deployedMapId,w.map.id);
 assert.equal(passive.joined,true);assert.equal(passive.manualPassive,true,'a passive hero stays passive');
 assert.equal(left.joined,false);assert.equal(left.deployed,false);assert.equal(left.position,null);
 assert.equal(w.items.length,w.starterGrants.length*1+w.items.filter(i=>!w.starterGrants.some(g=>g.itemId===i.id)).length);
 validateWorld(w,config);
 // A second load of the saved result changes nothing: the epoch marks it done.
 const again=restoreWorldInfo(structuredClone(w),config);
 assert.equal(again.upgraded,false);assert.deepEqual(again.world,w);
});

test('a world saved in the middle of a TD assault under old rules is wiped instead of rejected',()=>{
 const w=oldWorld();w.phase='td-assault';w.threatLock={wave:12,lockedBudget:1};w.tdRuntime={stage:'assault'};w.enemySchedule=[{id:'e1',kind:'runner',routeId:'r',dueGameMs:1,outcome:'scheduled'}];
 const r=restoreWorldInfo(structuredClone(w),config);
 assert.equal(r.world.phase,'preparation');assert.equal(r.world.tdRuntime,undefined);assert.equal(r.world.threatLock,undefined);assert.equal(r.world.enemySchedule.length,0);
});

test('a brand-new world is born with the current epoch and is not wiped',()=>{
 const map=generateCamp('map_new',config);
 const w=frameWorld({stateVersion:1,gameMs:0,lastObservedWallMs:1,speed:1,testMode:false,runId:'run_new',waveId:'wave_new',phaseId:'phase_new',map,items:[],starterGrants:[],players:[hero('p_x',true)]},config);
 assert.equal(w.wipeEpoch,WIPE_EPOCH);
 const r=restoreWorldInfo(structuredClone(w),config);
 assert.equal(r.upgraded,false);assert.equal(r.world.runId,'run_new');assert.equal(r.world.players[0].level,9);
});
