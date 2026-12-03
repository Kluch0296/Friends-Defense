import type {Resources} from '../shared/contracts.js';
import type {WorldState,PlayerRecord,ExclusiveTask,FiniteTask} from './state.js';
import {checkPlayerTask,checkReservations,finiteWorkOf} from './state.js';
import {resources,safeObject} from '../shared/validation.js';
export type TaskAdmission='OK'|'INSUFFICIENT_RESOURCES'|'OCCUPIED_CELL'|'NOT_ALIVE'|'NOT_DEPLOYED'|'INVALID_TASK';
// Travel carries the work escrow until arrival, so cancellation returns the same reserve before or after work begins.
export function taskEscrow(t:ExclusiveTask):Resources {
 const escrow=t.kind==='move'?t.work?.escrow??t.then?.escrow:t.escrow;
 return escrow?{...escrow}:{coins:0,ore:0,medkits:0};
}
export function cancelExclusiveTask(w:WorldState,p:PlayerRecord):Resources {
 const task=p.task;if(!task)return {coins:0,ore:0,medkits:0};const refund=taskEscrow(task);
 for(const k of ['coins','ore','medkits'] as const)p.resources[k]+=refund[k];
 if(finiteWorkOf(task)?.reservations.length)w.reservations=w.reservations.filter(r=>r.taskId!==task.id);
 if(p.pickupOrder?.taskId===task.id)delete p.pickupOrder;
 if(p.towerOrder?.taskId===task.id)delete p.towerOrder;
 p.task=null;return refund;
}
// The admission is tried in place: only the references a refusal can touch are saved, and they are restored on every refusal,
// so the world is unchanged when the result is not 'OK'. A player object that is not the world's own (by identity) is refused.
export function replaceExclusiveTask(w:WorldState,p:PlayerRecord,task:ExclusiveTask,reservations:WorldState['reservations']=[]):TaskAdmission {
 if(p.lifeState!=='alive')return 'NOT_ALIVE';if(!p.deployed)return 'NOT_DEPLOYED';
 if(w.players.find(q=>q.id===p.id)!==p)return 'INVALID_TASK';
 const savedResources=p.resources,savedTask=p.task,savedReservations=w.reservations,savedPickup=p.pickupOrder,savedTower=p.towerOrder;
 const restore=()=>{p.resources=savedResources;p.task=savedTask;w.reservations=savedReservations;if(savedPickup)p.pickupOrder=savedPickup;if(savedTower)p.towerOrder=savedTower;};
 p.resources={...savedResources};w.reservations=[...savedReservations];
 cancelExclusiveTask(w,p);const escrow=taskEscrow(task);
 if((['coins','ore','medkits'] as const).some(k=>p.resources[k]<escrow[k])){restore();return 'INSUFFICIENT_RESOURCES';}
 if(reservations.some(r=>w.reservations.some(old=>r.cell&&old.cell&&r.mapId===old.mapId&&r.cell.x===old.cell.x&&r.cell.y===old.cell.y||r.targetId&&r.targetId===old.targetId))){restore();return 'OCCUPIED_CELL';}
 for(const k of ['coins','ore','medkits'] as const)p.resources[k]-=escrow[k];
 w.reservations.push(...structuredClone(reservations));
 p.task=structuredClone(task);if(!admissible(w,p)){restore();return 'INVALID_TASK';}
 return 'OK';
}
// D5 (Decision 2026-11-07: the whole world is checked at load, migration, verify/restore and before each save): the admission checks what it
// changed by the rules validateWorld applies to it — the player's resources and new task, task id uniqueness and the reservation invariants.
function admissible(w:WorldState,p:PlayerRecord):boolean {
 const fail=():never=>{throw new Error('INVALID_TASK');},task=p.task!;
 try{if(!resources(p.resources)||!safeObject(task)||!safeObject(w.reservations)||w.players.some(q=>q!==p&&q.task?.id===task.id))return false;checkPlayerTask(w,p,fail);checkReservations(w,fail);return true;}catch{return false;}
}
export function repairTarget(w:WorldState,id:string|null) {
 return w.walls.find(s=>s.id===id)??(id===w.core.id?w.core:w.forts.find(f=>f.id===id));
}

// Later gameplay domains supply a reducer at these named seams; foundation never awards a guessed completion.
export type TaskCompletionHandler=(world:WorldState,player:PlayerRecord,task:FiniteTask)=>void;
export type TaskCompletionHandlers=Partial<Record<FiniteTask['kind'],TaskCompletionHandler>>;
export function repairInterrupted(w:WorldState,t:FiniteTask):boolean {
 if(t.kind!=='repair')return false;
 const target=repairTarget(w,t.targetId);
 return !target||target.hp>=target.maxHp;
}

export function stepFiniteTasks(w:WorldState,handlers:TaskCompletionHandlers={},campHandled=false):boolean {
 let critical=false;for(const p of w.players){const t=p.task;if(!t)continue;if(t.kind==='move'){
  const plan=t.work??t.then??t.purchase??t.sale;
  if(plan&&(plan.phaseId!==w.phaseId||plan.mapId!==w.map.id||p.lifeState!=='alive'||!p.deployed)){cancelExclusiveTask(w,p);critical=true;}
  continue;
 }
 const target=t.targetId===null?undefined:w.players.find(q=>q.id===t.targetId);
 const medicalInterrupted=(t.kind==='revive'||t.kind==='heal')&&(!target||!target.deployed||target.deployedMapId!==w.map.id||target.lifeState!==(t.kind==='revive'?'wounded':'alive'));
 if(t.phaseId!==w.phaseId||t.mapId!==w.map.id||p.lifeState!=='alive'||!p.deployed||medicalInterrupted||repairInterrupted(w,t)){cancelExclusiveTask(w,p);critical=true;continue;}
 if(campHandled&&(t.kind==='train'||t.kind==='mine'))continue;
 if(w.gameMs>=t.dueGameMs){const handler=handlers[t.kind];if(handler){if(t.tower){handler(w,p,t);p.task=null;w.reservations=w.reservations.filter(r=>r.taskId!==t.id);}else{w.reservations=w.reservations.filter(r=>r.taskId!==t.id);p.task=null;handler(w,p,t);}}else cancelExclusiveTask(w,p);critical=true;}
 }return critical;
}
