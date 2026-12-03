import type {Cell,Position,CustodyEntry,PublicEvent,Resources} from '../shared/contracts.js';
import type {GameConfig} from './config.js';
import {medkitHealHp} from './config.js';
import {pushEvent,type WorldState,type PlayerRecord,type FiniteTask} from './state.js';
import {replaceExclusiveTask,cancelExclusiveTask,taskEscrow} from './tasks.js';
import {planMove} from './movement.js';
import {evacuateWounded} from './injury.js';
import {applyHospitalConsumablePolicy,ensureStarterWeapon,boundedId,leavesWithHero,DEPARTURE_POLICY} from './economy.js';
import type {DeparturePolicy,NewId,EconomyIntents} from './economy.js';
import {awardRevive} from './achievements.js';
import {awardActionWork,markContribution} from './speedup.js';
import {isWalkable,byId,cellOf,center,distance,sameCell} from './map.js';
import {recordAction,recordHDHealing} from './wave-leaderboards.js';
import {reviveLimitFor,restoredRatioFor,useMedicalMiracle} from './mastery.js';
import {heroWalkingDistances,isHeroWallBlocked} from './hero-path.js';
import {isActive} from './difficulty.js';
import {redropItemsAtCell} from './gear-rescue.js';
import {deliverOwnerStorage,homePreparation} from './gear-settlement.js';

// Life, rescue and hospital reducers. The command handlers, the medic role and the
// engine deadline seams all call these functions; there is no second medical rule set.
export type MedicalKind='revive'|'heal';
// The custody id source and the intents are the economy's own NewId and EconomyIntents (ticket 5.4).
export type MedicalTargetRefusal='NO_TARGET'|'AMBIGUOUS_TARGET'|'NOT_ADJACENT';
export type MedicalStartRefusal='WRONG_PHASE'|'NOT_ALIVE'|'NOT_DEPLOYED'|'NO_TARGET'|'NOT_ADJACENT'|'NOT_MEDIC'|'FULL_HEALTH'|'REVIVE_LIMIT'|'OCCUPIED_CELL'|'INSUFFICIENT_RESOURCES'|'INVALID_TASK';
// The medic role stops its approach at 1.01 cells (4.1); the same tolerance keeps that stop inside reach.
export const MEDICAL_REACH_TOLERANCE=0.01;
const EPS=1e-9;
const NO_OUTPUT:FiniteTask['output']={resources:{coins:0,ore:0,medkits:0},xp:0,skillRanks:{}};
const actionFor=(c:GameConfig,kind:MedicalKind)=>c.catalogs.actions.find(a=>a.commandType===kind);
export const medicalCost=(c:GameConfig,kind:MedicalKind):Resources=>{const cost=actionFor(c,kind)?.cost;return cost?{coins:cost.coins,ore:cost.ore,medkits:cost.medkits}:{coins:0,ore:0,medkits:1};};
export const medicalReach=(c:GameConfig)=>c.roles.interactionRange+MEDICAL_REACH_TOLERANCE+EPS;
// A passive medic is forced to defense (GDD §6), so only an active medic gets the medic duration and !лечить.
export function actingMedic(w:WorldState,p:PlayerRecord,c:GameConfig):boolean {return p.role==='medic'&&isActive(p,w,c);}
// Damage to a rescuer that survives the hit interrupts its revive or heal channel, unless the rescuer is an active medic or is applying a medkit to themselves.
// Only its own wound ends that channel (enterWound refunds the unused medkit once); movement, role, phase and target checks are unchanged.
export function damageInterruptsChannel(w:WorldState,p:PlayerRecord,c:GameConfig):boolean {const t=p.task;return t!==null&&(t.kind==='revive'||t.kind==='heal'&&t.targetId!==p.id)&&!actingMedic(w,p,c);}
/** Revive channel: role base minus the rescuer's own medicine discount (floored), plus the repeat penalty for each earlier revive of this target in the wave. */
export function reviveDurationGameMs(w:WorldState,rescuer:PlayerRecord,target:PlayerRecord,c:GameConfig):number {
 const base=actingMedic(w,rescuer,c)?c.injury.medicReviveGameMs:c.injury.reviveBaseGameMs;
 return Math.max(c.progression.minReviveGameMs,base-c.progression.reviveDiscountGameMs*rescuer.skills.medicine)+c.injury.repeatReviveGameMs*target.reviveCountThisWave;
}
// Epic 9 ticket 4: the rescuer's medicine mastery sets the restored share (Полевой лазарет) and the per-target limit (Второй шанс); null = admin.
export const restoredHp=(target:PlayerRecord,c:GameConfig,rescuer:PlayerRecord|null=null)=>Math.min(target.maxHp,Math.max(1,Math.ceil(restoredRatioFor(rescuer,c)*target.maxHp-EPS)));
const onField=(w:WorldState,q:PlayerRecord)=>q.joined&&q.deployed&&q.deployedMapId===w.map.id&&q.position!==null;
const eligible=(q:PlayerRecord,kind:MedicalKind)=>kind==='revive'?q.lifeState==='wounded':q.lifeState==='alive'&&q.hp<q.maxHp;
/** Teammates a rescuer could treat with this kind, regardless of distance, in stable id order. */
export function medicalCandidates(w:WorldState,p:PlayerRecord,kind:MedicalKind):PlayerRecord[] {return w.players.filter(q=>q.id!==p.id&&onField(w,q)&&eligible(q,kind)).sort(byId);}
/** !помочь/!лечить selector: an id or a cell narrows the candidates; no selector means every candidate in reach. Zero → NO_TARGET (or NOT_ADJACENT when one exists out of reach), several in reach → AMBIGUOUS_TARGET. */
export function resolveMedicalTarget(w:WorldState,p:PlayerRecord,kind:MedicalKind,selector:string|Cell|undefined,c:GameConfig):{ok:true;target:PlayerRecord}|{ok:false;code:MedicalTargetRefusal;targets:PlayerRecord[]} {
 const all=medicalCandidates(w,p,kind);let matched:PlayerRecord[];
 if(selector===undefined)matched=all;else if(typeof selector==='string'){const id=selector;matched=all.filter(q=>q.id===id);}else {const at=selector;matched=all.filter(q=>{const cell=cellOf(q.position!);return cell.x===at.x&&cell.y===at.y;});}
 if(!p.position)return {ok:false,code:'NO_TARGET',targets:[]};
 const near=matched.filter(q=>distance(p.position!,q.position!)<=medicalReach(c));
 if(near.length===1)return {ok:true,target:near[0]!};
 if(near.length>1)return {ok:false,code:'AMBIGUOUS_TARGET',targets:near};
 return {ok:false,code:matched.length?'NOT_ADJACENT':'NO_TARGET',targets:[]};
}
export const reservedByOther=(w:WorldState,p:PlayerRecord,q:PlayerRecord)=>w.reservations.some(r=>r.targetId===q.id&&r.playerId!==p.id);
/** Admission checks shared by commands and the medic role. Mutates nothing. ignoreReach: the checks a walking !помочь/!лечить order makes before it sets off. */
export function medicalRefusal(w:WorldState,p:PlayerRecord,kind:MedicalKind,target:PlayerRecord,c:GameConfig,ignoreReach=false):MedicalStartRefusal|null {
 // Hotfix: healing works in every phase; a revive stays in hero defense, the only phase with wounded heroes.
 if(kind==='revive'&&w.phase!=='hero-defense')return 'WRONG_PHASE';if(p.lifeState!=='alive')return 'NOT_ALIVE';if(!onField(w,p))return 'NOT_DEPLOYED';
 const self=target.id===p.id;
 if((self&&kind==='revive')||!onField(w,target))return 'NO_TARGET';
 if(!eligible(target,kind))return kind==='heal'&&target.lifeState==='alive'?'FULL_HEALTH':'NO_TARGET';
 if(!ignoreReach&&distance(p.position!,target.position!)>medicalReach(c))return 'NOT_ADJACENT';
 if(kind==='heal'&&!self&&!actingMedic(w,p,c))return 'NOT_MEDIC';
 if(kind==='revive'&&target.reviveCountThisWave>=reviveLimitFor(p,c))return 'REVIVE_LIMIT';
 return null;
}
/** Starts one finite channel with a one-medkit escrow and a target reservation (one rescuer per target). The same command or a repeated medic tick is idempotent. */
export function startMedicalTask(w:WorldState,p:PlayerRecord,kind:MedicalKind,target:PlayerRecord,taskId:string,c:GameConfig):{ok:true;task:FiniteTask;already:boolean}|{ok:false;code:MedicalStartRefusal} {
 const refusal=medicalRefusal(w,p,kind,target,c);if(refusal)return {ok:false,code:refusal};
 if(p.task&&p.task.kind===kind&&p.task.targetId===target.id)return {ok:true,task:p.task,already:true};
 const self=target.id===p.id;
 if(!self&&reservedByOther(w,p,target))return {ok:false,code:'OCCUPIED_CELL'};
 const duration=kind==='revive'?reviveDurationGameMs(w,p,target,c):c.tasks.healGameMs,reservationId='reserve_'+taskId;
 const task:FiniteTask={id:taskId,kind,targetCell:cellOf(target.position!),targetId:target.id,startedGameMs:w.gameMs,dueGameMs:w.gameMs+duration,mapId:w.map.id,phaseId:w.phaseId,escrow:medicalCost(c,kind),reservations:self?[]:[reservationId],output:structuredClone(NO_OUTPUT)};
 const admission=replaceExclusiveTask(w,p,task,self?[]:[{id:reservationId,taskId,playerId:p.id,mapId:w.map.id,cell:null,targetId:target.id}]);
 if(admission!=='OK')return {ok:false,code:admission};
 return {ok:true,task:p.task as FiniteTask,already:false};
}
function medicalEvent(w:WorldState,kind:PublicEvent['kind'],sourceId:string|null,targetId:string|null,position:Position|null,amount:number|null,text:string):void {
 const sequence=(w.counters.medEvent??0)+1;w.counters.medEvent=sequence;
 pushEvent(w,{id:'med_'+w.runId+'_'+sequence,gameMs:w.gameMs,wallMs:w.lastObservedWallMs,mapId:position?w.map.id:null,phaseId:position?w.phaseId:null,kind,sourceId,targetId,position:position?{x:position.x,y:position.y}:null,amount,text,style:null});
}
const refund=(p:PlayerRecord,escrow:Resources)=>{for(const k of ['coins','ore','medkits'] as const)p.resources[k]+=escrow[k];};
export function stopFullSelfHealOrder(w:WorldState,p:PlayerRecord):void {
 if(!p.selfHealOrder||p.hp<p.maxHp)return;
 delete p.selfHealOrder;
 if(p.task?.kind==='heal'&&p.task.targetId===p.id)cancelExclusiveTask(w,p);
}
/** Completion seam for finite revive/heal tasks (called after the engine removed the task and its reservation). The escrowed medkit is consumed only by an effective completion; otherwise it returns once. */
export function reviveWounded(w:WorldState,target:PlayerRecord,c:GameConfig,sourceId:string|null=null,rescuer:PlayerRecord|null=null):boolean {if(target.lifeState!=='wounded'||target.reviveCountThisWave>=reviveLimitFor(rescuer,c))return false;target.lifeState='alive';target.hp=restoredHp(target,c,rescuer);target.bleedDueGameMs=null;target.reviveCountThisWave++;target.role='defense';w.stats.revives++;medicalEvent(w,'revive',sourceId,target.id,target.position,target.hp,'revive');return true;}
export function completeMedicalTask(w:WorldState,p:PlayerRecord,t:FiniteTask,c:GameConfig):boolean {
 const target=t.targetId===null?undefined:w.players.find(q=>q.id===t.targetId);
 if(t.kind==='revive'){
  if(!target||target.lifeState!=='wounded'||target.reviveCountThisWave>=reviveLimitFor(p,c)){refund(p,t.escrow);return false;}
  reviveWounded(w,target,c,p.id,p);awardRevive(w,p,target);recordAction(w,p.id,c.progression.actionXp?.revive??0);markContribution(w,p,c);
  // Чудо медицины (ticket 4 D11): once per wave the escrowed medkit returns.
  if(t.escrow.medkits>0&&useMedicalMiracle(p,w.waveId,c))p.resources.medkits+=t.escrow.medkits;
  awardActionWork(w,p,'medicine',t.dueGameMs-t.startedGameMs,c);
  return true;
 }
 if(t.kind==='heal'){
  const self=target?.id===p.id;
  const base=self?c.gear.rationHp:c.tasks.healHp;
  const healed=target&&target.lifeState==='alive'?Math.min(medkitHealHp(base,p.skills.medicine),target.maxHp-target.hp):0;
  if(!target||healed<=0){refund(p,t.escrow);return false;}
  target.hp+=healed;
  stopFullSelfHealOrder(w,target);
  if(p.medicalOrder?.kind==='heal'&&p.medicalOrder.targetId===target.id){
   const outOfSupplies=(['coins','ore','medkits'] as const).some(k=>p.resources[k]<t.escrow[k]);
   if(target.hp>=target.maxHp||outOfSupplies)delete p.medicalOrder;
  }
  w.stats.healing+=healed;
  if(w.phase==='hero-defense')recordHDHealing(w,p.id,healed);
  medicalEvent(w,'heal',p.id,target.id,target.position,healed,'heal');
  if(!self)markContribution(w,p,c);
  awardActionWork(w,p,'medicine',t.dueGameMs-t.startedGameMs,c,2);
  return true;
 }
 refund(p,t.escrow);return false;
}
/** Bleed-out admission (GDD §7/§8). Consumables follow the configured hospital policy; the patient's own gear chosen by the departure
 * policy (economy.ts DEPARTURE_POLICY, today all named gear: equipped and inventory) and any carried rescue cargo leave in bags at the
 * death cell grouped by original owner; then the real hospital deadline starts. Coins, ore and the permanent profile stay. Without a
 * current HD cell nothing is dropped. */
export function admitToHospital(w:WorldState,p:PlayerRecord,c:GameConfig,intents:EconomyIntents,newId:NewId,cause:string,policy:DeparturePolicy=DEPARTURE_POLICY):{bagIds:string[];lostItemIds:string[]}|null {
 if(p.lifeState!=='wounded')return null;
 const position=p.position?{x:p.position.x,y:p.position.y}:null,cell=w.phase==='hero-defense'&&p.deployed&&p.deployedMapId===w.map.id&&position&&isWalkable(w.map,cellOf(position))?cellOf(position):null;
 const eventId=boundedId('hospital:'+w.runId+':'+w.phaseId+':'+p.id+':'+w.gameMs);
 const lost=applyHospitalConsumablePolicy(w,p,eventId,c,intents.custodyInserts,newId);w.stats.gearLost+=lost.itemIds.length;
 const held=w.items.filter(i=>leavesWithHero(i,p.id,'bleed-out',c,policy)||i.location.kind==='rescued'&&i.location.carrierId===p.id).sort(byId);
 const bagIds=cell?redropItemsAtCell(w,held,cell,w.phaseId,'system',cause+'-drop',intents,newId,false):[];
 evacuateWounded(w,p,c);
 medicalEvent(w,'hospital',null,p.id,position,null,cause);
 for(const bagId of bagIds)medicalEvent(w,'bag-drop',p.id,bagId,cell?{x:cell.x+.5,y:cell.y+.5}:null,null,cause);
 return {bagIds,lostItemIds:lost.itemIds};
}
/** Engine bleed seam: runs before movement/tasks in each fixed step, so an expiring bleed wins an exact tie with revive completion. */
export function stepBleedOuts(w:WorldState,c:GameConfig,intents:EconomyIntents,newId:NewId):boolean {
 let changed=false;for(const p of [...w.players].sort(byId))if(p.lifeState==='wounded'&&p.bleedDueGameMs!==null&&w.gameMs>=p.bleedDueGameMs&&admitToHospital(w,p,c,intents,newId,'bleed-out'))changed=true;return changed;
}
/** Battle-end evacuation (GDD §7 "the same loss/rescue bookkeeping", ticket 5.3): a hero still wounded when HD ends is admitted with the
 * configured consumable policy and the real hospital deadline. Its own gear chosen by the departure policy is settled afterwards by
 * gear-settlement.ts settleBattleGear. A public 'hospital' event records the gear count and whether it was secured in storage.
 * The event has no position, so
 * nothing points at the battle map that is about to be replaced. */
export function evacuateAtBattleEnd(w:WorldState,p:PlayerRecord,c:GameConfig,eventId:string,custody:CustodyEntry[],newId:NewId,secured:boolean,policy:DeparturePolicy=DEPARTURE_POLICY):boolean {
 if(p.lifeState!=='wounded')return false;
 const lost=applyHospitalConsumablePolicy(w,p,eventId,c,custody,newId);w.stats.gearLost+=lost.itemIds.length;
 const departing=w.items.filter(i=>leavesWithHero(i,p.id,'wave-end-evacuation',c,policy)).length;
 evacuateWounded(w,p,c);medicalEvent(w,'hospital',null,p.id,null,departing,secured?'evacuation-stored':'evacuation');return true;
}
/** A recovery-ready joined patient returns only in Preparation (never into TD/HD it missed): camp entry, full HP, fresh wave eligibility, its
 * waiting owner storage (ticket 5.3, gear-settlement.ts deliverOwnerStorage; delivered gear fills empty slots) and then one zero-value starter weapon per discharge when no
 * usable owned weapon is left, so delivered gear is counted before the starter check. */
export function dischargeReadyPatients(w:WorldState,c:GameConfig,intents:EconomyIntents,newId:NewId):boolean {
 if(!homePreparation(w))return false;let changed=false;
 for(const p of [...w.players].sort(byId)){
  if(p.lifeState!=='hospitalized'||!p.recoveryReady||!p.joined||p.excludedWaveId===w.waveId)continue;
  const entry=w.map.entryCells[0]!,eventId=boundedId('discharge:'+p.id+':'+p.hospitalAdmissionWallMs+':'+p.hospitalUntilWallMs);
  p.lifeState='alive';p.hp=p.maxHp;p.recoveryReady=false;p.hospitalAdmissionWallMs=null;p.hospitalUntilWallMs=null;delete p.hospitalTrainingWallMs;p.bleedDueGameMs=null;p.reviveCountThisWave=0;p.task=null;
  p.deployed=true;p.deployedMapId=w.map.id;p.position={x:entry.x+.5,y:entry.y+.5};p.anchor={x:entry.x,y:entry.y};p.eligibleWaveId=w.waveId;p.excludedWaveId=null;p.motionEpoch++;
  deliverOwnerStorage(w,p,c,intents.custodyInserts,newId);ensureStarterWeapon(w,p,eventId,c,intents,newId);
  medicalEvent(w,'hospital',null,p.id,{x:entry.x+.5,y:entry.y+.5},null,'discharge');changed=true;
 }
 return changed;
}
/** Medic role selection (GDD §6): nearby wounded first, then living teammates below the heal threshold, stable id order; only patients this medic can treat now, so an empty medkit pouch returns the medic to its weapon. */
export function medicalPatient(w:WorldState,p:PlayerRecord,c:GameConfig):PlayerRecord|null {
 if(!p.position)return null;
 const treatable=(q:PlayerRecord)=>q.lifeState==='wounded'?p.resources.medkits>=medicalCost(c,'revive').medkits&&q.reviveCountThisWave<reviveLimitFor(p,c):p.resources.medkits>=medicalCost(c,'heal').medkits;
 return w.players.filter(q=>q.id!==p.id&&q.deployed&&q.position&&distance(p.position!,q.position)<=c.roles.medicAcquire&&(q.lifeState==='wounded'||q.lifeState==='alive'&&q.hp/q.maxHp<c.roles.medicHealThreshold)&&treatable(q)&&!reservedByOther(w,p,q)&&(inMedicalReach(p,q,c)||medicalApproachCell(w,p,q,c)!==null))
  .sort((a,b)=>Number(a.lifeState!=='wounded')-Number(b.lifeState!=='wounded')||byId(a,b))[0]??null;
}
/** Medic automation uses the same start reducer as !помочь/!лечить once the role movement has brought the medic into reach. An explicit player move keeps control. */
export function stepMedicAutomation(w:WorldState,c:GameConfig):boolean {
 let changed=false;
 for(const p of [...w.players].sort(byId)){
  if(p.medicalOrder||p.selfHealOrder||p.attackIntent?.ordered&&p.attackIntent.phaseId===w.phaseId||p.lifeState!=='alive'||!onField(w,p)||!actingMedic(w,p,c))continue;
  if(p.task&&(p.task.kind!=='move'||!p.task.id.startsWith('role_')))continue;
  const q=medicalPatient(w,p,c);if(!q||!q.position||distance(p.position!,q.position)>medicalReach(c))continue;
  const started=startMedicalTask(w,p,q.lifeState==='wounded'?'revive':'heal',q,'medic_'+p.id+'_'+w.gameMs,c);if(started.ok&&!started.already)changed=true;
 }
 return changed;
}
// Explicit medical orders follow the selected patient without changing the hero's anchor.
// A revive ends after starting its channel. A heal order also covers the interval between casts on that patient.
export const RESCUE_MOVE_PREFIX='rescue_';
const rescueMove=(p:PlayerRecord)=>p.task?.kind==='move'&&p.task.id.startsWith(RESCUE_MOVE_PREFIX);
export const inMedicalReach=(p:PlayerRecord,q:PlayerRecord,c:GameConfig)=>!!p.position&&!!q.position&&distance(p.position,q.position)<=medicalReach(c);
// A patient can still occupy a breach when another hero restores the wall.
export function medicalApproachCell(w:WorldState,p:PlayerRecord,q:PlayerRecord,c:GameConfig):Cell|null {
 if(!p.position||!q.position)return null;
 const target=cellOf(q.position);
 if(!isHeroWallBlocked(w,w.map,target))return target;
 const distances=heroWalkingDistances(w,cellOf(p.position)),reach=medicalReach(c);
 let best:Cell|null=null,bestSteps=Infinity;
 for(const cell of w.map.walkable){
  const steps=distances[cell.y*w.map.width+cell.x]!;
  if(steps>=0&&steps<bestSteps&&distance(center(cell),q.position)<=reach){best=cell;bestSteps=steps;}
 }
 return best;
}
/** Order admission allows travel and waiting for the next cast. Replacing a task returns its escrow. */
export function medicalOrderRefusal(w:WorldState,p:PlayerRecord,kind:MedicalKind,target:PlayerRecord,c:GameConfig):MedicalStartRefusal|null {
 const refusal=medicalRefusal(w,p,kind,target,c,true);
 if(refusal)return refusal;
 const cost=medicalCost(c,kind),refund=p.task?taskEscrow(p.task):{coins:0,ore:0,medkits:0};
 if((['coins','ore','medkits'] as const).some(k=>p.resources[k]+refund[k]<cost[k]))return 'INSUFFICIENT_RESOURCES';
 return reservedByOther(w,p,target)?'OCCUPIED_CELL':null;
}
export function chooseMedicalTarget(w:WorldState,p:PlayerRecord,kind:MedicalKind,selector:string|Cell|undefined,c:GameConfig):PlayerRecord|null {
 if(!p.position)return null;
 let all=medicalCandidates(w,p,kind);
 if(typeof selector==='string')all=all.filter(q=>q.id===selector);
 else if(selector!==undefined)all=all.filter(q=>sameCell(cellOf(q.position!),selector));
 const near=(a:PlayerRecord,b:PlayerRecord)=>distance(p.position!,a.position!)-distance(p.position!,b.position!)||byId(a,b);
 const treatable=all.filter(q=>medicalOrderRefusal(w,p,kind,q,c)===null);
 const approachable=treatable.filter(q=>inMedicalReach(p,q,c)||medicalApproachCell(w,p,q,c)!==null);
 return (approachable.length?approachable:treatable.length?treatable:all).sort(near)[0]??null;
}
/** Starts the walk of a medical order (the patient is out of reach and passes medicalOrderRefusal). */
export function startMedicalOrder(w:WorldState,p:PlayerRecord,kind:MedicalKind,target:PlayerRecord,taskId:string,c:GameConfig):'OK'|'UNREACHABLE'|'INVALID_TASK' {
 const cell=medicalApproachCell(w,p,target,c);
 const move=cell&&planMove(w,p,cell,RESCUE_MOVE_PREFIX+taskId,c);if(!move)return 'UNREACHABLE';
 const admission=replaceExclusiveTask(w,p,move);if(admission!=='OK')return 'INVALID_TASK';
 p.medicalOrder={kind,targetId:target.id,phaseId:w.phaseId};return 'OK';
}
export function stepMedicalOrder(w:WorldState,p:PlayerRecord,c:GameConfig,newTaskId:()=>string):boolean {
 const order=p.medicalOrder;if(!order)return false;
 const moving=rescueMove(p)===true;
 const casting=order.kind==='heal'&&p.task?.kind==='heal'&&p.task.targetId===order.targetId;
 const drop=()=>{delete p.medicalOrder;if(moving||casting)cancelExclusiveTask(w,p);return true;};
 const target=w.players.find(q=>q.id===order.targetId);
 if(order.phaseId!==w.phaseId||!target||target.id===p.id||p.lifeState!=='alive'||!onField(w,p)||!onField(w,target)||!eligible(target,order.kind))return drop();
 if(casting)return false;
 if(p.task&&!moving)return drop();
 const refusal=order.kind==='heal'?medicalOrderRefusal(w,p,'heal',target,c):null;
 if(refusal&&refusal!=='OCCUPIED_CELL')return drop();
 if(inMedicalReach(p,target,c)){
  if(moving)cancelExclusiveTask(w,p);
  if(refusal==='OCCUPIED_CELL')return moving;
  const started=startMedicalTask(w,p,order.kind,target,newTaskId(),c);
  if(order.kind==='revive'||!started.ok)delete p.medicalOrder;
  return true;
 }
 const cell=medicalApproachCell(w,p,target,c);
 if(!cell)return drop();
 if(p.task?.kind==='move'&&sameCell(p.task.targetCell,cell))return false;
 const move=planMove(w,p,cell,RESCUE_MOVE_PREFIX+newTaskId(),c);
 if(!move||replaceExclusiveTask(w,p,move)!=='OK')return drop();
 return true;
}
// Medic wave (playtest feature): on the second game second of every Preparation, each living hero on the field with medicine rank 10+
// sends one healing wave over the whole map. Rank 20 restores every living hero on the field to full HP; rank 10 restores 25% of max HP.
// The step fires once: on the fixed step that crosses the delay. Stronger waves go first, then stable id order. One public 'heal' event per wave.
export const MEDIC_WAVE_DELAY_GAME_MS=2000,MEDIC_WAVE_TEXT='medic-wave';
export const MEDIC_WAVE_TIERS=[{rank:20,ratio:1},{rank:10,ratio:.25}] as const;
export const medicWaveRatio=(p:PlayerRecord):number=>MEDIC_WAVE_TIERS.find(t=>p.skills.medicine>=t.rank)?.ratio??0;
export function stepMedicWave(w:WorldState,c:GameConfig):boolean {
 if(w.phase!=='preparation')return false;
 const elapsed=w.gameMs-w.phaseStartedGameMs;if(elapsed<MEDIC_WAVE_DELAY_GAME_MS||elapsed-c.clock.fixedStepMs>=MEDIC_WAVE_DELAY_GAME_MS)return false;
 const living=w.players.filter(q=>q.lifeState==='alive'&&onField(w,q)).sort(byId);
 const medics=living.filter(q=>medicWaveRatio(q)>0).sort((a,b)=>medicWaveRatio(b)-medicWaveRatio(a)||byId(a,b));
 for(const m of medics){
  const ratio=medicWaveRatio(m);let healed=0;
  for(const q of living){const gain=Math.min(q.maxHp-q.hp,ratio>=1?q.maxHp:Math.ceil(ratio*q.maxHp-EPS));if(gain<=0)continue;q.hp+=gain;healed+=gain;stopFullSelfHealOrder(w,q);}
  w.stats.healing+=healed;medicalEvent(w,'heal',m.id,null,m.position,healed,MEDIC_WAVE_TEXT);
 }
 return medics.length>0;
}
