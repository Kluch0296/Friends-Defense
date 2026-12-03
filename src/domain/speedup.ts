import type {GameConfig} from './config.js';
import type {PlayerRecord,WorldState} from './state.js';
import {isActive} from './difficulty.js';
import {awardSkillWork,WORK_SCALE} from './progression.js';
import type {TrainingSkill} from '../shared/contracts.js';

// Anti-AFK rule: x4 progress needs (1) recent world-changing commands (isActive), (2) a real contribution in the
// previous wave, and (3) unspent daily x4 time. Without any of them the work runs at x1. A profile without a record counts as eligible
// until its first wave settles, which gives every new hero one grace wave.
const DAY_WALL_MS=86_400_000;
const dayOf=(w:WorldState)=>Math.floor(w.lastObservedWallMs/DAY_WALL_MS);
const record=(p:PlayerRecord,w:WorldState)=>{
 const day=dayOf(w),s=p.speedup??={eligible:true,contributed:false,day,usedMs:0};
 if(s.day!==day){s.day=day;s.usedMs=0;}
 return s;
};

/** Game milliseconds of x4 time this hero still has today (read-only). */
export function speedupLeftMs(p:PlayerRecord,w:WorldState,config:GameConfig):number {
 const s=p.speedup,used=s&&s.day===dayOf(w)?s.usedMs:0;
 return Math.max(0,config.activity.speedupDailyGameMs-used);
}
export const speedupEligible=(p:PlayerRecord):boolean=>p.speedup?.eligible??true;
/** True while the hero would currently work at x4 (read-only; used for estimates and the status line). */
export const speedupActive=(p:PlayerRecord,w:WorldState,config:GameConfig):boolean=>isActive(p,w,config)&&speedupEligible(p)&&speedupLeftMs(p,w,config)>0;

/** Work gained for elapsedMs of game time, in work units (x1 = elapsedMs, x4 = WORK_SCALE*elapsedMs). Spends daily x4 time. */
export function consumeWork(p:PlayerRecord,w:WorldState,config:GameConfig,elapsedMs:number):number {
 if(elapsedMs<=0||!isActive(p,w,config)||!speedupEligible(p))return elapsedMs;
 const s=record(p,w),boosted=Math.min(elapsedMs,Math.max(0,config.activity.speedupDailyGameMs-s.usedMs));
 s.usedMs+=boosted;
 return boosted*WORK_SCALE+(elapsedMs-boosted);
}

/** Credits a successful action and applies its work multiplier after charging elapsed time to the daily budget. */
export function awardActionWork(w:WorldState,p:PlayerRecord,skill:TrainingSkill,elapsedMs:number,config:GameConfig,workMultiplier=1):void {
 if(elapsedMs<=0||p.skills[skill]>=config.progression.rankCap)return;
 awardSkillWork(p,skill,workMultiplier*consumeWork(p,w,config,elapsedMs),config);
}

/** Marks a real contribution to the current wave. Only an active hero in a wave phase counts; preparation never does. */
export function markContribution(w:WorldState,p:PlayerRecord,config:GameConfig):void {
 if(w.phase==='preparation'||!p.joined||!isActive(p,w,config))return;
 record(p,w).contributed=true;
}

/** Wave settlement: last wave's contribution decides the next period's eligibility; the flag starts over. */
export function rotateContribution(w:WorldState):void {
 for(const p of w.players){
  if(!p.joined)continue;
  const s=record(p,w);
  s.eligible=s.contributed;s.contributed=false;
 }
}
