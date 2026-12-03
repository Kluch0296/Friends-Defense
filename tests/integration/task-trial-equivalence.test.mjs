import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {moduleAt} from '../helpers.mjs';
import {frameWorld} from '../frame-world.mjs';

// Perf-R R3: replaceExclusiveTask trials the admission in place and rolls back on refusal. The reference is the pre-R3
// clone-based function copied verbatim. For every code and in lockstep sequences, the result and the whole world must match.
const {replaceExclusiveTask,cancelExclusiveTask,taskEscrow}=await moduleAt('src/domain/tasks.ts');
const {validateWorld}=await moduleAt('src/domain/state.ts');
const {planMove}=await moduleAt('src/domain/movement.ts');
const {generateCamp}=await moduleAt('src/domain/map.ts');
const {loadGameConfig}=await moduleAt('src/domain/config.ts');
const config=loadGameConfig(JSON.parse(readFileSync('config/game.json','utf8')));

function refReplace(w,p,task,reservations=[]){
 if(p.lifeState!=='alive')return 'NOT_ALIVE';if(!p.deployed)return 'NOT_DEPLOYED';
 const copy=structuredClone(w),player=copy.players.find(q=>q.id===p.id);if(!player)return 'INVALID_TASK';
 cancelExclusiveTask(copy,player);const escrow=taskEscrow(task);
 if((['coins','ore','medkits']).some(k=>player.resources[k]<escrow[k]))return 'INSUFFICIENT_RESOURCES';
 if(task.kind!=='move'&&reservations.some(r=>copy.reservations.some(old=>r.cell&&old.cell&&r.mapId===old.mapId&&r.cell.x===old.cell.x&&r.cell.y===old.cell.y||r.targetId&&r.targetId===old.targetId)))return 'OCCUPIED_CELL';
 for(const k of ['coins','ore','medkits'])player.resources[k]-=escrow[k];if(task.kind!=='move')copy.reservations.push(...structuredClone(reservations));
 player.task=structuredClone(task);try{validateWorld(copy);}catch{return 'INVALID_TASK';}
 p.resources=player.resources;p.task=player.task;w.reservations=copy.reservations;return 'OK';
}

const hero=(id,name,cell)=>({id,name,level:1,xp:0,skills:{shooting:0,endurance:0,medicine:0},hp:100,maxHp:100,role:'defense',resources:{coins:160,ore:4,medkits:1},joined:true,deployed:true,manualPassive:false,lastEngagementWallMs:1000,position:{x:cell.x+.5,y:cell.y+.5},anchor:{...cell},defenseAnchor:{...cell},motionEpoch:0,task:null});
function baseWorld(){
 const map=generateCamp('map_task_trial',config),cells=map.walkable;
 const w=frameWorld({stateVersion:1,gameMs:0,lastObservedWallMs:1000,speed:1,testMode:true,runId:'run_task_trial',waveId:'wave_task_trial',phaseId:'phase_task_prep',map,items:[],starterGrants:[],players:[hero('p_a','Alpha',cells[0]),hero('p_b','Bravo',cells[1]),hero('p_c','Charlie',cells[2])]},config);
 w.phase='hero-defense';w.phaseId='phase_task_hd';w.phaseStartedGameMs=0;w.phaseDueGameMs=null;validateWorld(w,config);return w;
}
// A finite fortify task on a cell, with a matching reservation; the same shape gameplay.ts admits.
function fortify(w,p,cell,coins,id){
 const reservationId='reserve_'+id;
 return {task:{id,kind:'fortify',targetCell:{...cell},targetId:null,startedGameMs:w.gameMs,dueGameMs:w.gameMs+5000,mapId:w.map.id,phaseId:w.phaseId,escrow:{coins,ore:0,medkits:0},reservations:[reservationId],output:{resources:{coins:0,ore:0,medkits:0},xp:0,skillRanks:{}},fort:{kind:'barricade'}},reservations:[{id:reservationId,taskId:id,playerId:p.id,mapId:w.map.id,cell:{...cell},targetId:null}]};
}
const snapshot=w=>structuredClone(w);

test('each admission code and the world are identical to the reference, and refusals leave the world untouched',()=>{
 const w0=baseWorld();const cells=w0.map.walkable;
 const run=(label,mutate,action)=>{
  const wNew=structuredClone(w0),wRef=structuredClone(w0);mutate(wNew);mutate(wRef);
  const pNew=wNew.players[0],pRef=wRef.players[0];
  const {task,reservations}=action(wNew,pNew);
  const got=replaceExclusiveTask(wNew,pNew,structuredClone(task),structuredClone(reservations));
  const want=refReplace(wRef,pRef,structuredClone(task),structuredClone(reservations));
  assert.equal(got,want,label);
  assert.deepEqual(wNew,wRef,label);
  return got;
 };
 const codes=new Set();
 codes.add(run('OK move',()=>{},(w,p)=>({task:planMove(w,p,cells[5],'task_move_ok',config),reservations:[]})));
 codes.add(run('OK fortify',()=>{},(w,p)=>fortify(w,p,cells[6],10,'task_fort_ok')));
 codes.add(run('INSUFFICIENT_RESOURCES',()=>{},(w,p)=>fortify(w,p,cells[6],999,'task_fort_rich')));
 codes.add(run('NOT_ALIVE',m=>{m.players[0].lifeState='wounded';},(w,p)=>fortify(w,p,cells[6],10,'task_fort_dead')));
 codes.add(run('NOT_DEPLOYED',m=>{m.players[0].deployed=false;},(w,p)=>fortify(w,p,cells[6],10,'task_fort_out')));
 codes.add(run('INVALID_TASK',()=>{},(w,p)=>{const f=fortify(w,p,cells[6],10,'task_fort_bad');delete f.task.output;return f;}));
 codes.add(run('OCCUPIED_CELL',m=>{const f=fortify(m,m.players[1],cells[7],0,'task_fort_held');m.players[1].task=f.task;m.reservations.push(...f.reservations);},(w,p)=>fortify(w,p,cells[7],10,'task_fort_blocked')));
 assert.deepEqual([...codes].sort(),['INSUFFICIENT_RESOURCES','INVALID_TASK','NOT_ALIVE','NOT_DEPLOYED','OCCUPIED_CELL','OK']);
});

test('a player outside the world is refused as before, with the world unchanged',()=>{
 const w=baseWorld();const before=snapshot(w);
 const stranger={...w.players[0],id:'p_ghost'};
 const f=fortify(w,stranger,w.map.walkable[8],10,'task_fort_ghost');
 assert.equal(replaceExclusiveTask(w,stranger,f.task,f.reservations),'INVALID_TASK');
 assert.deepEqual(w,before);
});

// 8.3b D5: the admission checks what it changed, the whole world is checked at load and before saving. The random life and deployment
// changes below therefore keep the world valid (a wound cancels the task and bleeds at 0 HP, an undeployed hero leaves the field), so the
// verbatim whole-world reference must agree with the admission on every step.
const setLife=(w,p,state)=>{if(p.lifeState===state)return;if(state==='wounded'){cancelExclusiveTask(w,p);p.lifeState='wounded';p.hp=0;p.bleedDueGameMs=w.gameMs+45000;}else{p.lifeState='alive';p.hp=p.maxHp;p.bleedDueGameMs=null;}};
const setDeployed=(w,p,deployed)=>{if(p.deployed===deployed)return;if(!deployed){cancelExclusiveTask(w,p);p.deployed=false;p.position=null;p.deployedMapId=null;}else{p.deployed=true;p.deployedMapId=w.map.id;p.position={x:p.anchor.x+.5,y:p.anchor.y+.5};}};
test('lockstep sequences of admissions match the reference step by step',()=>{
 const wNew=baseWorld(),wRef=structuredClone(wNew);
 let seed=77001;const rnd=n=>{seed=(seed+0x6D2B79F5)|0;let t=Math.imul(seed^(seed>>>15),1|seed);t=(t+Math.imul(t^(t>>>7),61|t))^t;return ((t^(t>>>14))>>>0)%n;};
 const cells=wNew.map.walkable;const counts={};
 for(let step=0;step<120;step++){
  const i=rnd(wNew.players.length);const pNew=wNew.players[i],pRef=wRef.players[i];
  if(rnd(12)===0){const life=rnd(2)?'alive':'wounded';setLife(wNew,pNew,life);setLife(wRef,pRef,life);}
  if(rnd(40)===0){const deployed=!pNew.deployed;setDeployed(wNew,pNew,deployed);setDeployed(wRef,pRef,deployed);}
  if(rnd(40)===0){setLife(wNew,pNew,'alive');setLife(wRef,pRef,'alive');}
  const cell=cells[rnd(cells.length)];const coins=rnd(4)===0?400:rnd(60);
  const tid='task_seq_'+step;
  const task=rnd(3)===0?planMove(wNew,pNew,cell,tid,config):fortify(wNew,pNew,cell,coins,tid).task;
  const reservations=task&&task.kind!=='move'?[{id:'reserve_'+tid,taskId:tid,playerId:pNew.id,mapId:wNew.map.id,cell:{...cell},targetId:null}]:[];
  if(!task)continue;
  const got=replaceExclusiveTask(wNew,pNew,structuredClone(task),structuredClone(reservations));
  const want=refReplace(wRef,pRef,structuredClone(task),structuredClone(reservations));
  counts[got]=(counts[got]??0)+1;
  assert.equal(got,want,`step ${step}`);
  assert.deepEqual(wNew,wRef,`step ${step}`);
 }
 assert.ok((counts.OK??0)>=3&&Object.keys(counts).length>=3,JSON.stringify(counts));
 validateWorld(wNew,config);
});
