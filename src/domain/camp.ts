import type {Cell,TrainingSkill,ActionView,MapView} from '../shared/contracts.js';
import type {GameConfig} from './config.js';
import type {WorldState,PlayerRecord,CampOrder,FiniteTask,ExclusiveTask} from './state.js';
import {sameCell} from './map.js';
import {findHeroPath} from './hero-path.js';
import {cancelExclusiveTask,replaceExclusiveTask} from './tasks.js';
import {planMove} from './movement.js';
import {awardSkillWork,rankWork,skillWork,WORK_SCALE} from './progression.js';
import {prospectorOre} from './talent-effects.js';
import {consumeWork,speedupActive} from './speedup.js';
export type StationKind=MapView['stations'][number]['kind'];
export const STATION_FOR:Record<TrainingSkill,StationKind>={shooting:'range',endurance:'endurance',medicine:'medicine'};
export const STATION_NAMES:Record<StationKind,string>={range:'Тир',endurance:'Тренировочный лагерь',medicine:'Госпиталь',ore:'Рудник',shop:'Лавка'};
export type StationPlanResult={ok:true;task:ExclusiveTask;action:ActionView;stationKind:StationKind;stationCell:Cell;travel:boolean;travelGameMs:number}|{ok:false;code:'WRONG_PHASE'|'UNREACHABLE'|'INVALID_COMMAND'};
const campAction=(command:CampOrder,config:GameConfig)=>config.catalogs.actions.find(a=>a.commandType===command.type&&(command.type!=='train'||Object.hasOwn(a.output.skillRanks,command.skill)));
const stationKindFor=(order:CampOrder):StationKind=>order.type==='train'?STATION_FOR[order.skill]:'ore';
// run25 H3: the spots of a station (a station without spots has its cell as its only spot).
export const stationSpots=(s:{cell:Cell;spots?:Cell[]}):Cell[]=>s.spots??[s.cell];
// A spot is claimed by another hero that stands on it, or whose task targets it (or whose move targets it as the station).
const claimedCells=(t:ExclusiveTask|null):Cell[]=>!t?[]:[...(t.targetCell?[t.targetCell]:[]),...(t.kind==='move'&&t.then?[t.then.stationCell]:[])];
const spotTaken=(w:WorldState,p:PlayerRecord,cell:Cell):boolean=>w.players.some(q=>q!==p&&(q.deployed&&q.position!==null&&sameCell({x:Math.floor(q.position.x),y:Math.floor(q.position.y)},cell)||claimedCells(q.task).some(c=>sameCell(c,cell))));
// run25 H3: the hero walks into a spot of the station (no range-1 shortcut): the free spot with the shortest path, else the nearest spot.
// A hero already on its chosen spot at a cell centre starts at once; otherwise one move carries the plan to the spot.
export function planStationTask(w:WorldState,p:PlayerRecord,command:CampOrder,taskId:string,config:GameConfig):StationPlanResult {
 const action=campAction(command,config);
 const duration=command.type==='train'?config.tasks.trainingGameMs:action?.durationGameMs;
 if(!action||!duration||duration<=0)return {ok:false,code:'INVALID_COMMAND'};
 if(!action.phases.includes(w.phase))return {ok:false,code:'WRONG_PHASE'};
 const stationKind=stationKindFor(command),station=w.map.stations.find(s=>s.kind===stationKind);if(!station)return {ok:false,code:'WRONG_PHASE'};if(!p.position)return {ok:false,code:'UNREACHABLE'};
 const here={x:Math.floor(p.position.x),y:Math.floor(p.position.y)},centred=Math.abs(here.x+.5-p.position.x)+Math.abs(here.y+.5-p.position.y)<=1e-8;
 const kind=command.type==='train'?'train' as const:'mine' as const,escrow={coins:action.cost.coins,ore:action.cost.ore,medkits:action.cost.medkits},output=structuredClone(action.output);
 const options=stationSpots(station).flatMap(cell=>{const path=findHeroPath(w,w.map,here,cell);return path?[{cell,steps:path.length-1,taken:spotTaken(w,p,cell)}]:[];});
 const best=[...options].sort((a,b)=>Number(a.taken)-Number(b.taken)||a.steps-b.steps)[0];
 if(!best)return {ok:false,code:'UNREACHABLE'};
 const spot={...best.cell},base={action,stationKind,stationCell:spot};
 if(sameCell(here,spot)&&centred)return {ok:true,...base,travel:false,travelGameMs:0,task:{id:taskId,kind,targetCell:{...spot},targetId:null,startedGameMs:w.gameMs,dueGameMs:w.gameMs+duration,mapId:w.map.id,phaseId:w.phaseId,escrow,reservations:[],output}};
 const move=planMove(w,p,spot,taskId,config);if(!move)return {ok:false,code:'UNREACHABLE'};
 move.then={kind,actionId:action.id,stationCell:{...spot},durationGameMs:duration,mapId:w.map.id,phaseId:w.phaseId,escrow,output};
 return {ok:true,...base,travel:true,travelGameMs:move.dueGameMs-move.startedGameMs,task:move};
}
export function campTiming(w:WorldState,p:PlayerRecord,order:CampOrder,config:GameConfig):{progress:number;remainingGameMs:number|null} {
 if(order.type==='train'&&p.skills[order.skill]>=config.progression.rankCap)return {progress:1,remainingGameMs:null};
 const needed=order.type==='mine'?config.tasks.miningGameMs*WORK_SCALE:rankWork(order.skill,p.skills[order.skill],config);
 const worked=order.type==='mine'?p.miningWork??0:skillWork(p,order.skill);
 return {progress:Math.min(1,worked/needed),remainingGameMs:Math.max(0,Math.ceil((needed-worked)/(speedupActive(p,w,config)?WORK_SCALE:1)))};
}

const isCampTask=(t:ExclusiveTask|null):t is FiniteTask=>t?.kind==='train'||t?.kind==='mine';
function worksAtStation(p:PlayerRecord,task:FiniteTask,station:MapView['stations'][number]|undefined):boolean {
 const {position}=p,{targetCell}=task;
 if(!station||!targetCell||!position)return false;
 const here={x:Math.floor(position.x),y:Math.floor(position.y)},spots=stationSpots(station);
 return spots.some(s=>sameCell(s,targetCell))&&spots.some(s=>sameCell(s,here));
}

export function hospitalTrainingCount(w:WorldState,config:GameConfig):number {
 const action=campAction({type:'train',skill:'medicine'},config);
 const station=w.map.stations.find(s=>s.kind==='medicine');
 if(!station||!action?.phases.includes(w.phase))return 0;
 return w.players.filter(p=>{
  const {campOrder,task}=p;
  return p.joined&&p.deployed&&p.lifeState==='alive'&&p.skills.medicine<config.progression.rankCap
   &&campOrder?.type==='train'&&campOrder.skill==='medicine'&&task?.kind==='train'
   &&task.mapId===w.map.id&&task.phaseId===w.phaseId&&worksAtStation(p,task,station);
 }).length;
}
const nextCampPeriod=(task:FiniteTask,w:WorldState,config:GameConfig,newTaskId:()=>string)=>{
 task.id=newTaskId();
 task.startedGameMs=w.gameMs;
 task.dueGameMs=w.gameMs+config.tasks.trainingGameMs;
};

// Run before stage changes to credit the interval just completed, including the last tick of preparation.
export function stepCampWork(w:WorldState,config:GameConfig,newTaskId:()=>string):boolean {
 let changed=false;
 for(const p of w.players){
  const order=p.campOrder;
  if(!order||!p.joined||!p.deployed||p.lifeState!=='alive')continue;
  const task=p.task;
  if(order.type==='train'&&p.skills[order.skill]>=config.progression.rankCap){
   const training=task?.kind==='move'?task.then:task;
   if(training?.kind==='train'&&Object.hasOwn(training.output.skillRanks,order.skill))cancelExclusiveTask(w,p);
   delete p.campOrder;
   changed=true;
   continue;
  }
  const action=campAction(order,config);
  if(!task){
   if(!action||!action.phases.includes(w.phase)||w.phaseDueGameMs!==null&&w.gameMs>=w.phaseDueGameMs)continue;
   if(p.level<action.requiredLevel||action.requiredUnlock!==null&&!p.unlocks.includes(action.requiredUnlock)||(p.cooldowns[action.id]??0)>w.gameMs)continue;
   const plan=planStationTask(w,p,order,newTaskId(),config);
   if(plan.ok&&replaceExclusiveTask(w,p,plan.task)==='OK')changed=true;
   continue;
  }
  if(!isCampTask(task)||task.kind!==order.type||task.mapId!==w.map.id||task.phaseId!==w.phaseId||task.startedGameMs===w.gameMs)continue;
  const station=w.map.stations.find(s=>s.kind===stationKindFor(order));
  if(!action?.phases.includes(w.phase)||!worksAtStation(p,task,station)){
   cancelExclusiveTask(w,p);changed=true;continue;
  }
  const work=consumeWork(p,w,config,config.clock.fixedStepMs);
  if(order.type==='train'){
   if(awardSkillWork(p,order.skill,work,config)){
    changed=true;
    if(p.skills[order.skill]>=config.progression.rankCap){p.task=null;delete p.campOrder;}
    else nextCampPeriod(task,w,config,newTaskId);
   }
   continue;
  }
  const needed=config.tasks.miningGameMs*WORK_SCALE;
  p.miningWork=(p.miningWork??0)+work;
  const payouts=Math.floor(p.miningWork/needed);
  if(payouts>0){
   p.miningWork%=needed;
   // 9.6 D10 Старатель: +1 ore on every payout.
   for(const unit of ['coins','ore','medkits'] as const)p.resources[unit]+=payouts*(config.tasks.miningOutput[unit]+(unit==='ore'?prospectorOre(p):0));
   p.task=null;
   if(task.reservations.length)w.reservations=w.reservations.filter(r=>r.taskId!==task.id);
   const plan=planStationTask(w,p,order,newTaskId(),config);
   if(plan.ok)replaceExclusiveTask(w,p,plan.task);
   changed=true;
  }
 }
 return changed;
}

// Run24 saves can contain a camp task without a remembered order. Keep its route and earned work, and refund the old training price.
export function recoverCampOrders(w:WorldState):boolean {
 let changed=false;
 for(const p of w.players){
  const task=p.task,camp=task?.kind==='move'?task.then:isCampTask(task)?task:undefined;
  if(p.campOrder||!task||!camp)continue;
  const skill=(['shooting','endurance','medicine'] as const).find(s=>Object.hasOwn(camp.output.skillRanks,s));
  if(camp.kind==='train'&&!skill)continue;
  p.campOrder=camp.kind==='mine'?{type:'mine'}:{type:'train',skill:skill!};
  if(camp.kind==='train')for(const unit of ['coins','ore','medkits'] as const){
   p.resources[unit]+=camp.escrow[unit];
   camp.escrow[unit]=0;
  }
  if(isCampTask(task)){
   const work=WORK_SCALE*Math.min(w.gameMs-task.startedGameMs,task.dueGameMs-task.startedGameMs);
   if(p.campOrder.type==='mine')p.miningWork=work;
   else (p.skillWork??={})[p.campOrder.skill]=work;
  }
  changed=true;
 }
 return changed;
}
