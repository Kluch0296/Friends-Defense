import type {Phase,Resources} from '../shared/contracts.js';
import type {GameConfig} from './config.js';
import type {PlayerRecord,WorldState} from './state.js';
import {awardSkillWork} from './progression.js';
import {consumeWork,markContribution} from './speedup.js';
import {repairInterrupted} from './tasks.js';

export const CONSTRUCTION_WORK_FACTOR=2;
export const HD_REPAIR_WORK_DIVISOR=5;

// Each construction rank removes 4% of the base time; rank 20 leaves 20%.
export function structureDuration(baseGameMs:number,p:PlayerRecord,config:GameConfig):number {
 const step=config.clock.fixedStepMs;
 const timePercent=Math.max(20,100-4*(p.skills.construction??0));
 return Math.max(step,Math.ceil(baseGameMs*timePercent/(step*100))*step);
}

export function fortCost(base:Resources,p:PlayerRecord,phase:Phase):Resources {
 const discount=phase==='preparation'||phase==='hero-defense'?5*Math.floor((p.skills.construction??0)/5):0;
 const price=(amount:number)=>Math.ceil(amount*(100-discount)/100);
 return {coins:price(base.coins),ore:price(base.ore),medkits:price(base.medkits)};
}

// Credit the interval just worked before any phase change. A routed task starts on arrival.
export function stepConstructionWork(w:WorldState,config:GameConfig):boolean {
 let gained=false;
 for(const p of w.players){
  const task=p.task;
  if(!task||task.kind==='move'||!p.joined||!p.deployed||p.lifeState!=='alive')continue;
  const rankCapped=(p.skills.construction??0)>=config.progression.rankCap;
  if(rankCapped&&!task.tower)continue;
  if(task.mapId!==w.map.id||task.phaseId!==w.phaseId)continue;
  const repair=task.kind==='repair'&&task.targetId!==w.core.id&&!repairInterrupted(w,task);
  if(!task.tower&&!task.fort&&task.kind!=='dismantle'&&!repair)continue;
  const elapsed=Math.min(w.gameMs,task.dueGameMs)-Math.max(task.startedGameMs,w.gameMs-config.clock.fixedStepMs);
  if(elapsed<=0)continue;
  markContribution(w,p,config);
  if(rankCapped)continue;
  const divisor=repair&&w.phase==='hero-defense'?HD_REPAIR_WORK_DIVISOR:1;
  gained=awardSkillWork(p,'construction',Math.floor(CONSTRUCTION_WORK_FACTOR*consumeWork(p,w,config,elapsed)/divisor),config)||gained;
 }
 return gained;
}
