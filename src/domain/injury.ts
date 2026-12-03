import type {GameConfig} from './config.js';
import type {PlayerRecord,WorldState} from './state.js';
import {cancelExclusiveTask} from './tasks.js';
import {bleedGameMsFor} from './talent-effects.js';

/** Shared single-entry transition for HP reaching zero. */
export function enterWound(w:WorldState,p:PlayerRecord,c:GameConfig):boolean {
 if(p.lifeState!=='alive'||p.hp>0)return false;
 p.hp=0;p.lifeState='wounded';p.bleedDueGameMs=w.gameMs+bleedGameMsFor(p,c);
 cancelExclusiveTask(w,p);delete p.attackIntent;delete p.repairOrder;delete p.buildOrder;delete p.medicalOrder;delete p.selfHealOrder;p.motionEpoch++;return true;
}

/** Moves an unsettled wound into hospital custody at the exact settlement
 * wall clock. Existing admissions and deadlines remain immutable. */
export function evacuateWounded(w:WorldState,p:PlayerRecord,c:GameConfig):boolean {
 if(p.lifeState!=='wounded')return false;
 p.lifeState='hospitalized';p.bleedDueGameMs=null;p.hospitalAdmissionWallMs=w.lastObservedWallMs;p.hospitalUntilWallMs=w.lastObservedWallMs+w.hospitalDurationWallMs;p.recoveryReady=w.lastObservedWallMs>=p.hospitalUntilWallMs;p.hp=0;p.deployed=false;p.deployedMapId=null;p.position=null;p.anchor=null;p.motionEpoch++;cancelExclusiveTask(w,p);void c;return true;
}
