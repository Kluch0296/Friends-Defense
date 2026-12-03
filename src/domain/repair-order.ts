import type {ActionView,Cell,HullView} from '../shared/contracts.js';
import type {GameConfig} from './config.js';
import type {FiniteTask,PlayerRecord,RepairScope,WorldState} from './state.js';
import {cellOf,isWalkable,structureWorkCells} from './map.js';
import {heroWalkingDistances} from './hero-path.js';
import {inStructureWorkReach,startStructureWork} from './movement.js';
import {structureDuration} from './construction.js';
import {cancelExclusiveTask} from './tasks.js';
import {repairCostFor} from './mastery.js';
// Repair orders use the same paid repair task as a single repair. Their walks leave the defense anchor in place.
const RESOURCES=['coins','ore','medkits'] as const;
export const repairActionOf=(config:GameConfig):ActionView|undefined=>config.catalogs.actions.find(a=>a.commandType==='repair');
export const canPay=(p:PlayerRecord,cost:ActionView['cost']):boolean=>RESOURCES.every(k=>p.resources[k]>=cost[k]);
export function repairFiniteTask(w:WorldState,p:PlayerRecord,hull:HullView,id:string,action:ActionView,config:GameConfig):FiniteTask {
 return {id,kind:'repair',targetCell:{...hull.cell},targetId:hull.id,startedGameMs:w.gameMs,dueGameMs:w.gameMs+structureDuration(action.durationGameMs??config.tasks.repairGameMs,p,config),mapId:w.map.id,phaseId:w.phaseId,escrow:repairCostFor(p,action.cost,config),reservations:[],output:{resources:{coins:0,ore:0,medkits:0},xp:0,skillRanks:{}}};
}
export function damagedRepairTargets(w:WorldState,scope:RepairScope):HullView[] {
 const targets=scope==='walls'?w.walls:[...w.walls,...(w.core.hp>0?[w.core]:[]),...w.forts.filter(f=>f.hp>0)];
 return targets.filter(target=>target.hp<target.maxHp);
}
// Find the shortest walk to a working cell. Ties use map order for both the target and the working cell.
export function repairOrderPlan(w:WorldState,p:PlayerRecord,scope:RepairScope):{target:HullView;cell:Cell}|null {
 if(!p.position)return null;
 const origin=cellOf(p.position),W=w.map.width,dist=heroWalkingDistances(w,origin);
 let best:{target:HullView;cell:Cell;d:number}|null=null;
 const targets=damagedRepairTargets(w,scope).sort((a,b)=>a.cell.y-b.cell.y||a.cell.x-b.cell.x);
 for(const target of targets){
  if(inStructureWorkReach(p.position,target.cell))return {target,cell:origin};
  for(const cell of structureWorkCells(target.cell)){
   if(!isWalkable(w.map,cell))continue;
   const d=dist[cell.y*W+cell.x]!;
   if(d>=0&&(best===null||d<best.d))best={target,cell,d};
  }
 }
 return best&&{target:best.target,cell:best.cell};
}
// Run each tick for a hero with a repair order and no task (before camp work and hero defence). A hero that cannot continue loses the order:
// no reachable damaged target, no resources for one cycle, a refused admission, or a phase, life or deployment that no longer allows repairs.
export function stepRepairOrder(w:WorldState,p:PlayerRecord,config:GameConfig,newTaskId:()=>string):boolean {
 if(!p.repairOrder)return false;
 const action=repairActionOf(config),phaseOk=w.phase==='preparation'||w.phase==='hero-defense';
 if(!action||!phaseOk||!p.deployed||p.lifeState!=='alive'||!p.position||p.deployedMapId!==w.homeMap.id||w.map.id!==w.homeMap.id){delete p.repairOrder;return true;}
 if(p.task&&!(p.task.kind==='move'&&p.task.id.startsWith('role_')))return false;
 if(p.task)cancelExclusiveTask(w,p);
 const plan=repairOrderPlan(w,p,p.repairOrder.target);
 if(!plan||!canPay(p,repairCostFor(p,action.cost,config))){delete p.repairOrder;return true;}
 const admission=startStructureWork(w,p,repairFiniteTask(w,p,plan.target,newTaskId(),action,config),config,[],plan.cell);
 if(admission!=='OK')delete p.repairOrder;
 return true;
}
