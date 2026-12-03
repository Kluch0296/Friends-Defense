import type {GameConfig} from './config.js';
import type {EconomyIntents,NewId} from './economy.js';
import {carrierCell,carriedRescueItems,redropItemsAtCell} from './gear-rescue.js';
import {admitToHospital} from './medical.js';
import type {PlayerRecord,WorldState} from './state.js';
import {cancelExclusiveTask} from './tasks.js';
import {leaveWatchtower} from './td.js';

export function removeFromRoster(w:WorldState,p:PlayerRecord):void {
 cancelExclusiveTask(w,p);
 leaveWatchtower(w,p);
 delete p.leavePending;
 delete p.commandQueue;
 delete p.attackIntent;
 delete p.defensePositionOrderPhaseId;
 delete p.selfHealOrder;
 delete p.campOrder;
 delete p.repairOrder;
 delete p.buildOrder;
 delete p.medicalOrder;
 p.joined=false;
 p.deployed=false;
 p.deployedMapId=null;
 p.eligibleWaveId=null;
 p.position=null;
 p.anchor=null;
 p.motionEpoch++;
}

// Test-mode teardown and roster replacement use the same immediate departure.
export function leaveRosterImmediately(w:WorldState,p:PlayerRecord,config:GameConfig,intents:EconomyIntents,newId:NewId):boolean {
 const cargo=carriedRescueItems(w,p.id);
 if(cargo.length){
  const cell=carrierCell(w,p);
  if(!cell)return false;
  redropItemsAtCell(w,cargo,cell,w.phaseId,p.id,'leave-redrop',intents,newId);
 }
 for(const rescuer of w.players){
  if((rescuer.task?.kind==='revive'||rescuer.task?.kind==='heal')&&rescuer.task.targetId===p.id)cancelExclusiveTask(w,rescuer);
 }
 if(p.lifeState==='wounded')admitToHospital(w,p,config,intents,newId,'leave');
 removeFromRoster(w,p);
 return true;
}
