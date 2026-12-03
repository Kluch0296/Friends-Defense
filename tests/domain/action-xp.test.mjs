// Epic 9 ticket 8 (part A): action XP for kills, revives, builds and repairs.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {moduleAt} from '../helpers.mjs';
const P=await moduleAt('src/domain/progression.ts'),{loadGameConfig}=await moduleAt('src/domain/config.ts');
const W=await moduleAt('src/domain/wave-leaderboards.ts'),{frameWorld}=await moduleAt('tests/frame-world.mjs'),{validateWorld}=await moduleAt('src/domain/state.ts');
const {campMapFor}=await moduleAt('src/domain/map.ts');
const base=JSON.parse(readFileSync('config/game.json','utf8')),config=loadGameConfig(base);
const hero=(id,extra={})=>({id,name:id,level:1,xp:0,skills:{shooting:0,endurance:0,medicine:0,construction:0},hp:100,maxHp:100,role:'defense',resources:{coins:0,ore:0,medkits:0},joined:true,deployed:true,manualPassive:false,lastEngagementWallMs:1000,position:{x:3.5,y:3.5},anchor:{x:3,y:3},defenseAnchor:{x:3,y:3},motionEpoch:0,task:null,unlocks:['pistol'],achievements:[],reviveCountThisWave:0,...extra});
function world(players,waveId='wave_action'){
 const w=frameWorld({stateVersion:1,gameMs:0,lastObservedWallMs:1000,speed:1,testMode:true,runId:'run_action',waveId,phaseId:'phase_action',map:campMapFor('map_action',36,26),items:[],starterGrants:[],players},config);
 w.phase='hero-defense';w.phaseId='phase_action';w.phaseStartedGameMs=0;w.phaseDueGameMs=null;w.enemies=[];w.leaks=[];w.forts=[];w.counters={};
 return w;
}
const active=p=>!p.manualPassive;
const byIdOf=(w,id)=>w.players.find(p=>p.id===id);
const K=config.progression.actionXp;

test('action XP: 30 kill points at wave 1 give wave XP 15 (10 + 5·1) plus the per-wave cap 20 to an active hero (A1)',()=>{
 assert.equal(K.kill,1);assert.equal(K.capPerWave,20);
 const w=world([hero('p_1')]);
 for(let i=0;i<30;i++)W.recordAction(w,'p_1',K.kill);
 P.awardWaveVictory(w,['p_1'],config,active);
 assert.equal(byIdOf(w,'p_1').xp,35);
});

test('action XP: 3 points give 15 + 3 = 18 XP to an active hero',()=>{
 const w=world([hero('p_1')]);
 W.recordAction(w,'p_1',3);
 P.awardWaveVictory(w,['p_1'],config,active);
 assert.equal(byIdOf(w,'p_1').xp,18);
});

test('action XP: a passive hero with the same points gets floor(15/4) = 3 XP and no action XP',()=>{
 const w=world([hero('p_1',{manualPassive:true})]);
 for(let i=0;i<30;i++)W.recordAction(w,'p_1',K.kill);
 P.awardWaveVictory(w,['p_1'],config,active);
 assert.equal(byIdOf(w,'p_1').xp,Math.floor(15/P.PASSIVE_XP_DIVISOR));
 assert.equal(byIdOf(w,'p_1').xp,3);
});

test('action XP: a second award for the same waveId grants nothing again',()=>{
 const w=world([hero('p_1')]);
 for(let i=0;i<30;i++)W.recordAction(w,'p_1',K.kill);
 P.awardWaveVictory(w,['p_1'],config,active);
 P.awardWaveVictory(w,['p_1'],config,active);
 assert.equal(byIdOf(w,'p_1').xp,35);
});

test('action XP: recordAction ignores zero points and never sets hdCombat',()=>{
 const w=world([hero('p_1')]);
 W.recordAction(w,'p_1',0);
 assert.equal(w.waveContributions?.actions?.p_1??0,0);
 W.recordAction(w,'p_1',2);
 assert.equal(w.waveContributions.actions.p_1,2);
 assert.equal(w.waveContributions.hdCombat,false);
});

test('action XP: a world with waveContributions.actions validates, a negative action count fails',()=>{
 const w=world([hero('p_1')]);
 w.waveContributions={tdDamage:{},hdDamage:{},hdTaken:{},hdHealing:{},hdCombat:false,actions:{p_1:3}};
 assert.doesNotThrow(()=>validateWorld(w,config));
 const bad=structuredClone(w);bad.waveContributions.actions.p_1=-1;
 assert.throws(()=>validateWorld(bad,config),/INVALID_WORLD/);
});

test('action XP: without the actionXp block there is no action XP; capPerWave -1 is refused',()=>{
 const noAction=structuredClone(base);delete noAction.progression.actionXp;
 const cfg=loadGameConfig(noAction);
 const w=world([hero('p_1')]);
 for(let i=0;i<30;i++)W.recordAction(w,'p_1',1);
 P.awardWaveVictory(w,['p_1'],cfg,active);
 assert.equal(byIdOf(w,'p_1').xp,15);
 const bad=structuredClone(base);bad.progression.actionXp.capPerWave=-1;
 assert.throws(()=>loadGameConfig(bad),/INVALID_CONFIG/);
});

test('hpPerLevel 11: a hero that reaches level 10 (1800 XP) has maxHp 500 + 9·11 = 599',()=>{
 assert.equal(config.progression.hpPerLevel,11);
 const h=hero('p_1',{hp:500,maxHp:500,lifeState:'alive'});
 P.grantXp(h,1800,config);
 assert.equal(h.level,10);assert.equal(h.maxHp,599);assert.equal(h.hp,599);
});
