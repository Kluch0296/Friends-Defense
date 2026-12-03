import type {Phase,Resources} from '../shared/contracts.js';
import {repairHpPerCycle,type GameConfig,type TalentDef} from './config.js';
import type {PlayerRecord} from './state.js';
// Epic 9 ticket 4: construction and medicine mastery. An ability is active while its catalog entry exists and the
// hero's skill rank meets its condition; nothing is stored, so mastery follows the (legacy) rank and survives a run defeat.
export const MASTERY={repairman:'repairman',sturdyMasonry:'sturdy-masonry',thriftyDesign:'thrifty-design',masterBuilder:'master-builder',steadyHand:'steady-hand',secondChance:'second-chance',fieldInfirmary:'field-infirmary',medicalMiracle:'medical-miracle'} as const;
// Mastery effect values.
export const STURDY_MASONRY_FACTOR=20/15,THRIFTY_DESIGN_PERCENT=75,MASTER_BUILDER_HP_FACTOR=1.25,STEADY_HAND_EXTENSION_MS=1000,SECOND_CHANCE_EXTRA_REVIVES=1,FIELD_INFIRMARY_RATIO=.45;
export const isMastery=(t:TalentDef):boolean=>t.kind==='mastery';
export function hasMastery(p:PlayerRecord|null|undefined,id:string,config:GameConfig):boolean {
 if(!p)return false;
 const t=config.talents.catalog.find(e=>e.id===id&&isMastery(e));
 return !!t&&t.requires.every(r=>r.kind==='skill'&&(p.skills[r.skill]??0)>=r.rank);
}
export const masteryRank=(t:TalentDef):number=>{const r=t.requires[0];return r?.kind==='skill'?r.rank:0;};
/** D4 Ремонтник: one repair cycle costs half the coins, rounded up (2 → 1). */
export function repairCostFor(p:PlayerRecord,cost:Resources,config:GameConfig):Resources {
 return hasMastery(p,MASTERY.repairman,config)?{coins:Math.ceil(cost.coins/2),ore:cost.ore,medkits:cost.medkits}:{coins:cost.coins,ore:cost.ore,medkits:cost.medkits};
}
/** D5 Крепкая кладка: a hero-defense repair cycle restores 4/3 of the configured amount (1/20 → 1/15); Preparation is unchanged. */
export function repairHpFor(phase:Phase,p:PlayerRecord|null|undefined,config:GameConfig):number {
 const base=repairHpPerCycle(phase,config);
 return phase==='hero-defense'&&hasMastery(p,MASTERY.sturdyMasonry,config)?Math.ceil(base*STURDY_MASONRY_FACTOR-1e-9):base;
}
/** D6 Экономный проект: the owner's first upgrade (level 1 → 2) of a TD tower costs 75% of each resource, rounded up. */
export function towerUpgradeCostFor(upgrader:PlayerRecord|null|undefined,tower:{ownerId:string;level:number},cost:Resources,config:GameConfig):Resources {
 const thrifty=!!upgrader&&tower.ownerId===upgrader.id&&tower.level===1&&hasMastery(upgrader,MASTERY.thriftyDesign,config);
 const price=(x:number)=>thrifty?Math.ceil(x*THRIFTY_DESIGN_PERCENT/100):x;
 return {coins:price(cost.coins),ore:price(cost.ore),medkits:price(cost.medkits)};
}
/** D7 Мастер-строитель: a fort the hero completes gets +25% max HP. */
export const fortMaxHpFor=(builder:PlayerRecord,maxHp:number,config:GameConfig):number=>hasMastery(builder,MASTERY.masterBuilder,config)?Math.round(maxHp*MASTER_BUILDER_HP_FACTOR):maxHp;
/** D8 Твёрдая рука: a hit that would cancel this rescuer's revive channel extends it instead. */
export const steadyHandHolds=(p:PlayerRecord,config:GameConfig):boolean=>p.task?.kind==='revive'&&hasMastery(p,MASTERY.steadyHand,config);
/** D9 Второй шанс: the per-target revive limit for this rescuer (null = an admin revive, base limit). */
export const reviveLimitFor=(rescuer:PlayerRecord|null|undefined,config:GameConfig):number=>config.injury.maxRevivesPerWave+(hasMastery(rescuer,MASTERY.secondChance,config)?SECOND_CHANCE_EXTRA_REVIVES:0);
/** D10 Полевой лазарет: the share of max HP a revive by this rescuer restores. */
export const restoredRatioFor=(rescuer:PlayerRecord|null|undefined,config:GameConfig):number=>hasMastery(rescuer,MASTERY.fieldInfirmary,config)?Math.max(config.injury.restoredHpRatio,FIELD_INFIRMARY_RATIO):config.injury.restoredHpRatio;
/** D11 Чудо медицины: true once per wave for a rank-20 rescuer; marks the wave in the saved player record. */
export function useMedicalMiracle(p:PlayerRecord,waveId:string,config:GameConfig):boolean {
 if(!hasMastery(p,MASTERY.medicalMiracle,config)||p.miracleWaveId===waveId)return false;
 p.miracleWaveId=waveId;return true;
}
