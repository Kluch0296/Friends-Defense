import type {GameConfig} from './config.js';
import type {Cell,Position} from '../shared/contracts.js';
import type {FiniteTask,MovementTask,PlayerRecord,WorldState} from './state.js';
import {STRUCTURE_WORK_RANGE,cellOf,center,distance,isWalkable,sameCell,structureWorkCells} from './map.js';
import {findHeroPath,heroWalkingDistances,isHeroWallBlocked} from './hero-path.js';
import {cancelExclusiveTask,replaceExclusiveTask,repairInterrupted} from './tasks.js';
import {holdsMeleeWeapon} from './economy.js';
import {MELEE_SPEED_BONUS} from './progression.js';
import {battleCryFactor} from './talent-effects.js';
export const MOVE_CENTER_TOLERANCE=1e-8;
/** Hero walking speed in cells per game second: the starter speed, the endurance bonus (capped) plus MELEE_SPEED_BONUS while a usable melee weapon is equipped and, for the medic role, roles.medicSpeedFactor (run24). */
export const heroSpeed=(p:PlayerRecord,config?:GameConfig,w?:WorldState):number=>(config?.starter.speed??1)*(1+Math.min(config?.progression.maxSpeedBonus??0.5,(config?.progression.speedPerEndurance??0.01)*p.skills.endurance)+(w&&config&&holdsMeleeWeapon(w,p,config)?MELEE_SPEED_BONUS:0))*(p.role==='medic'?config?.roles.medicSpeedFactor??1:1)*battleCryFactor(w);
export type MoveOptions={bounds?:{anchor:Cell;radius:number};via?:Cell;verticalFirst?:boolean};
export function planMove(w:WorldState,p:PlayerRecord,target:Cell,taskId:string,config?:GameConfig,options?:MoveOptions):MovementTask|null {
 if(!p.position||!isWalkable(w.map,target))return null;
 const {bounds,via,verticalFirst}=options??{};
 const here=cellOf(p.position),origin=via??here,allowedCell=bounds?(cell:Cell)=>Math.hypot(cell.x-bounds.anchor.x,cell.y-bounds.anchor.y)<=bounds.radius+1e-9:undefined;
 if(bounds&&Math.hypot(p.position.x-(bounds.anchor.x+.5),p.position.y-(bounds.anchor.y+.5))>bounds.radius+1e-9)return null;
 if(via&&!sameCell(here,via)&&isHeroWallBlocked(w,w.map,via))return null;
 const path=findHeroPath(w,w.map,origin,target,allowedCell,verticalFirst);if(!path)return null;
 // A chase can finish its current edge before taking the replacement route.
 const dx=Math.abs(origin.x+.5-p.position.x),dy=Math.abs(origin.y+.5-p.position.y),offset=dx+dy;
 if(via&&(offset>1+MOVE_CENTER_TOLERANCE||Math.min(dx,dy)>MOVE_CENTER_TOLERANCE))return null;
 const route=offset>MOVE_CENTER_TOLERANCE?path:path.slice(1);if(route.length===0)return null;
 const distance=offset+path.length-1; const speed=heroSpeed(p,config,w);
 return {id:taskId,kind:'move',targetCell:{...target},startedGameMs:w.gameMs,dueGameMs:w.gameMs+Math.ceil(distance/speed*1000/50)*50,route,segment:0,segmentStart:{...p.position},segmentProgress:0,totalDistance:distance,travelled:0,speedCellsPerGameSecond:speed};
}
export function planMoveToNearest(w:WorldState,p:PlayerRecord,targets:readonly Cell[],taskId:string,config:GameConfig):MovementTask|null {
 if(!p.position)return null;
 const here=cellOf(p.position),middle=center(here);
 const dx=p.position.x-middle.x,dy=p.position.y-middle.y,origins=[here];
 // Between two cell centres, the shortest route may continue along this edge instead of turning back.
 if(Math.abs(dx)>MOVE_CENTER_TOLERANCE&&Math.abs(dy)<=MOVE_CENTER_TOLERANCE)origins.push({x:here.x+Math.sign(dx),y:here.y});
 if(Math.abs(dy)>MOVE_CENTER_TOLERANCE&&Math.abs(dx)<=MOVE_CENTER_TOLERANCE)origins.push({x:here.x,y:here.y+Math.sign(dy)});
 let best:MovementTask|null=null;
 for(const target of targets)for(const via of origins){
  const route=planMove(w,p,target,taskId,config,{via});
  if(route&&(!best||route.totalDistance<best.totalDistance))best=route;
 }
 return best;
}

export const inStructureWorkReach=(position:Position,target:Cell):boolean=>distance(position,center(target))<=STRUCTURE_WORK_RANGE+1e-9;

export function startStructureWork(w:WorldState,p:PlayerRecord,task:FiniteTask,config:GameConfig,reservations:WorldState['reservations']=[],approach?:Cell) {
 if(!p.position||!task.targetCell)return 'UNREACHABLE';
 if(inStructureWorkReach(p.position,task.targetCell))return replaceExclusiveTask(w,p,task,reservations);
 if(!approach){
  const {width}=w.map,distances=heroWalkingDistances(w,cellOf(p.position));
  let bestDistance=Infinity;
  for(const cell of structureWorkCells(task.targetCell)){
   if(!isWalkable(w.map,cell))continue;
   const steps=distances[cell.y*width+cell.x]!;
   if(steps>=0&&steps<bestDistance){approach=cell;bestDistance=steps;}
  }
 }
 if(!approach)return 'UNREACHABLE';
 const move=planMove(w,p,approach,task.id,config);
 if(!move)return 'UNREACHABLE';
 move.work=task;
 return replaceExclusiveTask(w,p,move,reservations);
}

// Arrival starts the reserved work and its timer, keeping the chosen defense anchor.
export function stepMovement(w:WorldState,stepMs:number,onPurchase?:(w:WorldState,p:PlayerRecord,t:MovementTask)=>void):boolean {
 let critical=false;for(const p of w.players){const t=p.task;if(!t||t.kind!=='move'||!p.position||!p.deployed)continue;
 const pending=t.work??t.then??t.purchase??t.sale;
 const stale=pending&&(pending.phaseId!==w.phaseId||pending.mapId!==w.map.id||p.lifeState!=='alive');
 if(stale||t.work&&repairInterrupted(w,t.work)){cancelExclusiveTask(w,p);critical=true;continue;}
 if(t.startedGameMs===w.gameMs&&(pending||t.id.startsWith('repair_')))continue;
 let budget=stepMs/1000*t.speedCellsPerGameSecond;
 while(budget>1e-10&&p.task===t){
 const cell=t.route[t.segment]!;
 // A restored segment stops new entry, but a hero already occupying it can leave.
 if(isHeroWallBlocked(w,w.map,cell)&&(t.segment===t.route.length-1||!sameCell(cell,cellOf(p.position)))){
  cancelExclusiveTask(w,p);critical=true;break;
 }
 const end={x:cell.x+0.5,y:cell.y+0.5};const dx=end.x-p.position.x,dy=end.y-p.position.y,remaining=Math.abs(dx)+Math.abs(dy);const moved=Math.min(budget,remaining);
 if(remaining>1e-10){p.position.x+=dx/remaining*moved;p.position.y+=dy/remaining*moved;}t.travelled=Math.min(t.totalDistance,t.travelled+moved);budget-=moved;
 if(remaining-moved<=1e-9){p.position={...end};t.segment++;t.segmentProgress=0;t.segmentStart={...end};if(t.segment===t.route.length){if(!t.work&&!t.purchase&&!t.sale&&!t.id.startsWith('role_')&&!t.id.startsWith('repair_')&&!t.id.startsWith('rescue_')){p.anchor={...t.targetCell};if(w.map.kind!=='td'&&!t.then&&p.defensePositionOrderPhaseId!==w.phaseId)p.defenseAnchor={...t.targetCell};}p.task=null;const plan=t.then;
 if(t.work){
  const duration=t.work.dueGameMs-t.work.startedGameMs;
  p.task={...t.work,startedGameMs:w.gameMs,dueGameMs:w.gameMs+duration};
  critical=true;
 }else if(t.purchase||t.sale){
  onPurchase?.(w,p,t);
  critical=true;
 }else if(plan){critical=true;if(plan.phaseId===w.phaseId&&plan.mapId===w.map.id&&p.lifeState==='alive')p.task={id:t.id,kind:plan.kind,targetCell:{...plan.stationCell},targetId:null,startedGameMs:w.gameMs,dueGameMs:w.gameMs+plan.durationGameMs,mapId:plan.mapId,phaseId:plan.phaseId,escrow:{...plan.escrow},reservations:[],output:structuredClone(plan.output)};else for(const k of ['coins','ore','medkits'] as const)p.resources[k]+=plan.escrow[k];}}}
 else {const length=Math.abs(end.x-t.segmentStart.x)+Math.abs(end.y-t.segmentStart.y);t.segmentProgress=length===0?0:1-(remaining-moved)/length;break;}
 }
 }return critical;
}
