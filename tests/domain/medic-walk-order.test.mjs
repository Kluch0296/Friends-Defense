import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import {moduleAt} from '../helpers.mjs';
// Playtest hotfix (no ticket): !помочь / !лечить walk to the patient and treat it on arrival. No selector → the nearest treatable
// teammate; an id or a cell → that teammate. The walk is a rescue_ move that keeps the anchor; the channel is the usual medical task.
const M=await moduleAt('src/domain/medical.ts');
const {loadGameConfig}=await moduleAt('src/domain/config.ts');
const {generateCamp,findPath}=await moduleAt('src/domain/map.ts');
const {stepMovement}=await moduleAt('src/domain/movement.ts');
const {stepFiniteTasks}=await moduleAt('src/domain/tasks.ts');
const {validateWorld}=await moduleAt('src/domain/state.ts');
const {gameplayDomains}=await moduleAt('src/application/gameplay.ts');
const {frameWorld}=await moduleAt('tests/frame-world.mjs');
const raw=JSON.parse(readFileSync('config/game.json','utf8')),config=loadGameConfig(raw),domains=gameplayDomains();
const at=cell=>({x:cell.x+.5,y:cell.y+.5});
let ids=0;const taskId=()=>'task_walk_'+(++ids);
function hero(id,cell){return {id,name:id,level:1,xp:0,skills:{shooting:0,endurance:0,medicine:0},hp:100,maxHp:100,role:'defense',resources:{coins:0,ore:0,medkits:2},joined:true,deployed:true,manualPassive:false,lastEngagementWallMs:1000,position:at(cell),anchor:{...cell},defenseAnchor:{...cell},motionEpoch:0,task:null};}
const wound=p=>{p.lifeState='wounded';p.hp=0;p.bleedDueGameMs=600000;};
// Rescuer R on the entry cell, patients N (near, 4-6 path steps) and F (far, 9-14 path steps), both reachable.
function world(phase){
 const map=generateCamp('map_walk_order',config),start=map.entryCells[0];
 const steps=c=>{const path=findPath(map,start,c);return path?path.length-1:-1;};
 const near=map.walkable.find(c=>{const n=steps(c);return n>=4&&n<=6;}),far=map.walkable.find(c=>{const n=steps(c);return n>=9&&n<=14&&Math.hypot(c.x-near.x,c.y-near.y)>=4;});
 assert.ok(near&&far);
 const w=frameWorld({stateVersion:1,gameMs:0,lastObservedWallMs:1000,speed:1,testMode:true,runId:'run_walk',waveId:'wave_walk',phaseId:'phase_walk',map,items:[],starterGrants:[],players:[hero('p_r',start),hero('p_n',near),hero('p_f',far)]},config);
 w.phase=phase;const [R,N,F]=w.players;return {w,R,N,F,start,near,far};
}
const command=(w,p,c)=>domains.player[c.type](w,p,c,taskId(),{custodyInserts:[]},config);
// Both fixtures use a rank-zero healer, and the result is capped at the patient's maximum.
const healed=(p,from)=>Math.min(p.maxHp,from+config.tasks.healHp);
function run(w,done,limit=3000){
 const handlers={revive:(w,p,t)=>M.completeMedicalTask(w,p,t,config),heal:(w,p,t)=>M.completeMedicalTask(w,p,t,config)};
 for(let i=0;i<limit&&!done();i++){w.gameMs+=50;domains.campWork(w,config);stepMovement(w,50);stepFiniteTasks(w,handlers,true);}
 assert.ok(done(),'not finished in '+limit+' steps');
}

test('walk: !помочь without a selector walks to the nearest wounded and revives it; the anchor stays',()=>{
 const {w,R,N,F,start}=world('hero-defense');wound(N);wound(F);
 const reply=command(w,R,{type:'revive'});
 assert.equal(reply.code,'MOVING',reply.message);assert.match(reply.message,/Иду помогать: p_n/u);
 assert.deepEqual(R.medicalOrder,{kind:'revive',targetId:'p_n',phaseId:'phase_walk'});assert.ok(R.task.id.startsWith('rescue_'));
 validateWorld(w,config);
 assert.equal(command(w,R,{type:'revive'}).code,'ALREADY_ACTIVE');
 run(w,()=>N.lifeState==='alive');
 assert.equal(F.lifeState,'wounded');assert.equal(R.medicalOrder,undefined);assert.equal(R.resources.medkits,1);
 assert.deepEqual(R.anchor,start);assert.deepEqual(R.defenseAnchor,start);
});

test('walk: !помочь with an id or a cell goes to that wounded hero, not the nearest one',()=>{
 for(const selector of ['p_f','cell']){
  const {w,R,N,F,far}=world('hero-defense');wound(N);wound(F);
  const reply=command(w,R,{type:'revive',selector:selector==='cell'?{...far}:selector});
  assert.equal(reply.code,'MOVING',reply.message);assert.equal(R.medicalOrder.targetId,'p_f');
  run(w,()=>F.lifeState==='alive');assert.equal(N.lifeState,'wounded');
 }
 const {w,R,N,near}=world('hero-defense');wound(N);
 assert.equal(command(w,R,{type:'revive',selector:{x:near.x+1,y:near.y}}).code,'NO_TARGET');
 assert.equal(command(w,R,{type:'revive',selector:'p_f'}).code,'NO_TARGET');assert.equal(R.task,null);assert.equal(R.medicalOrder,undefined);
});

test('walk: !лечить follows the same rule in preparation (medic only) and refusals start nothing',()=>{
 const {w,R,N,F}=world('preparation');N.hp=90;F.hp=30;
 assert.equal(command(w,R,{type:'heal'}).code,'NOT_MEDIC');assert.equal(R.task,null);
 R.role='medic';
 const reply=command(w,R,{type:'heal'});assert.equal(reply.code,'MOVING',reply.message);assert.equal(R.medicalOrder.targetId,'p_n');
 run(w,()=>N.hp===100);assert.equal(R.medicalOrder,undefined);
 // By id: the far, badly hurt ally.
 R.cooldowns={};assert.equal(command(w,R,{type:'heal',selector:'p_f'}).code,'MOVING');run(w,()=>F.hp===healed(F,30));
 // Revive outside hero defense still refuses.
 wound(N);assert.equal(command(w,R,{type:'revive'}).code,'WRONG_PHASE');
});

test('walk: the order ends when the patient no longer needs it, and it re-aims at a patient who moves',()=>{
 const {w,R,N,F,far}=world('preparation');R.role='medic';N.hp=50;
 assert.equal(command(w,R,{type:'heal',selector:'p_n'}).code,'MOVING');
 N.hp=100;assert.equal(M.stepMedicalOrder(w,R,config,taskId),true);assert.equal(R.medicalOrder,undefined);assert.equal(R.task,null);
 N.hp=50;assert.equal(command(w,R,{type:'heal',selector:'p_n'}).code,'MOVING');
 N.position=at(far);F.position=at({x:far.x,y:far.y});M.stepMedicalOrder(w,R,config,taskId);
 assert.deepEqual(R.task.targetCell,far,'the walk follows the patient');
 run(w,()=>N.hp===healed(N,50));
});
