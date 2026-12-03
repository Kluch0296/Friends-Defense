import type {PlayerRecord} from './state.js';

// The base deadline stays fixed. Each trainer millisecond earns half a millisecond of recovery.
export function hospitalRemainingWallMs(p:PlayerRecord,now:number,trainers=0):number|null {
 if(p.hospitalUntilWallMs===null)return null;
 const remaining=(p.hospitalUntilWallMs-now)*2-(p.hospitalTrainingWallMs??0);
 return Math.max(0,Math.ceil(remaining/(2+trainers)));
}
