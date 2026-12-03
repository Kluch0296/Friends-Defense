import {isMeleeWeapon,type Role,type Skill,type WeaponKind} from '../shared/contracts.js';
import type {GameConfig} from './config.js';
import type {WorldState,PlayerRecord} from './state.js';
import {ACHIEVEMENT_IDS,achievementName} from '../shared/achievements.js';
import {awardVictoryAchievements} from './achievements.js';
// Permanent progression reducers. Later outcome/medical/gear epics call the award* seams; every grant is once-only by set membership, consumed task or per-wave marker.
// Epic 9 ticket 5: the catalog lives in shared/achievements.ts; the names here stay for existing importers.
export type AchievementId=string;export const ACHIEVEMENT_NAMES:Record<string,string>=Object.fromEntries(ACHIEVEMENT_IDS.map(id=>[id,achievementName(id)]));
// Only unlocks are reported (the shop names a fresh unlock); XP, level, rank and achievement grants change the profile and return nothing.
export type ProgressionEvent={kind:'unlock';playerId:string;id:string};
// Additive growth keeps any separately set maximum; a living hero gains the same HP, wounded/hospitalized HP stays 0.
const grow=(p:PlayerRecord,hp:number)=>{if(hp<=0)return;p.maxHp+=hp;if(p.lifeState==='alive')p.hp+=hp;};
export const MELEE_DAMAGE_FACTOR=0.75;
// A hero holding a usable melee weapon moves faster and absorbs part of each enemy hit; the absorption adds to armor (0.15 + 0.3 = 0.45).
export const MELEE_SPEED_BONUS=0.2,MELEE_DAMAGE_ABSORPTION=0.3;
// Hero-defense role bonuses (HD phase only): attack fires 20% faster; defense gets +20% range with a ranged weapon and +10 points of absorption with a melee weapon.
export const HD_ATTACK_SPEED_BONUS=0.2,HD_DEFENSE_RANGE_BONUS=0.2,HD_DEFENSE_MELEE_ABSORPTION=0.1;
export const hdRoleRange=(role:Role,kind:WeaponKind,range:number)=>role==='defense'&&!isMeleeWeapon(kind)?range*(1+HD_DEFENSE_RANGE_BONUS):range;
export const hdRoleInterval=(role:Role,intervalGameMs:number)=>role==='attack'?Math.round(intervalGameMs/(1+HD_ATTACK_SPEED_BONUS)):intervalGameMs;
export const hdRoleAbsorption=(role:Role,melee:boolean)=>role==='defense'&&melee?HD_DEFENSE_MELEE_ABSORPTION:0;
export function weaponDamageBonus(rank:number,kind:WeaponKind,config:GameConfig):number {
 const pr=config.progression;
 return Math.min(pr.maxDamageBonus,pr.damagePerShooting*rank)*(isMeleeWeapon(kind)?MELEE_DAMAGE_FACTOR:1);
}
export function rawWeaponDamage(weapon:GameConfig['catalogs']['weapons'][number],p:PlayerRecord,config:GameConfig):number {
 const skill=isMeleeWeapon(weapon.kind)?'endurance':'shooting';
 return weapon.damage*(1+weaponDamageBonus(p.skills[skill],weapon.kind,config));
}
export const unlockDue=(p:PlayerRecord,u:GameConfig['progression']['unlocks'][number])=>p.level>=u.level&&(u.skill===null||p.skills[u.skill]>=u.rank);
function unlock(p:PlayerRecord,config:GameConfig,events:ProgressionEvent[]=[]):void {for(const u of config.progression.unlocks)if(!p.unlocks.includes(u.id)&&unlockDue(p,u)){p.unlocks.push(u.id);events.push({kind:'unlock',playerId:p.id,id:u.id});}}
// Re-derive due unlocks for profiles whose list predates their level/skills (converted legacy worlds, admin-set levels) before purchases are gated on them.
export function refreshUnlocks(p:PlayerRecord,config:GameConfig):ProgressionEvent[] {const events:ProgressionEvent[]=[];unlock(p,config,events);return events;}
export function grantXp(p:PlayerRecord,amount:number,config:GameConfig):void {
 if(!Number.isSafeInteger(amount)||amount<=0)return;p.xp+=amount;let gained=0;
 while(p.level<config.progression.levelCap&&p.xp>=config.progression.nextLevelXpFactor*p.level){p.xp-=config.progression.nextLevelXpFactor*p.level;p.level++;gained++;}
 grow(p,gained*config.progression.hpPerLevel);unlock(p,config);
}
export function grantRanks(p:PlayerRecord,skill:Skill,ranks:number,config:GameConfig):void {
 const rank=p.skills[skill]??0,next=Math.min(config.progression.rankCap,rank+Math.max(0,Math.floor(ranks))),gained=next-rank;if(gained<=0)return;
 p.skills[skill]=next;if(skill==='endurance')grow(p,gained*config.progression.hpPerEndurance);unlock(p,config);
}
// Store work in quarter milliseconds to preserve passive progress and rank thresholds.
export const WORK_SCALE=4;
const RANK_GROWTH=1.5;
const threshold=(rank:number,config:GameConfig)=>rank===0?0:Math.round(WORK_SCALE*config.tasks.trainingGameMs*RANK_GROWTH**(rank-2));
export const skillWork=(p:PlayerRecord,skill:Skill)=>p.skillWork?.[skill]??0;

export function rankWork(skill:Skill,rank:number,config:GameConfig):number {
 // Construction earns double work. Its first rank takes half the configured 60-second period.
 if(skill==='construction'&&rank===0)return WORK_SCALE*config.tasks.trainingGameMs;
 return threshold(rank+1,config)-threshold(rank,config);
}

export function skillProgress(p:PlayerRecord,skill:Skill,config:GameConfig):number|null {
 const rank=p.skills[skill]??0;
 return rank>=config.progression.rankCap?null:Math.min(1,skillWork(p,skill)/rankWork(skill,rank,config));
}

export function awardSkillWork(p:PlayerRecord,skill:Skill,amount:number,config:GameConfig):boolean {
 let work=skillWork(p,skill)+amount,rank=p.skills[skill]??0;
 const initialRank=rank;
 while(rank<config.progression.rankCap){
  const needed=rankWork(skill,rank,config);
  if(work<needed)break;
  work-=needed;
  grantRanks(p,skill,1,config);
  grantXp(p,config.tasks.trainingXp,config);
  rank++;
 }
 (p.skillWork??={})[skill]=rank>=config.progression.rankCap?0:work;
 return rank!==initialRank;
}

export function grantAchievement(p:PlayerRecord,id:AchievementId):void {if(!p.achievements.includes(id))p.achievements.push(id);}
/** Epic 9: level, XP, level HP, talents and the respec count belong to the run. Base HP plus permanent endurance HP; a living hero is capped at the new maximum. */
export const legacyMaxHp=(p:PlayerRecord,config:GameConfig)=>config.starter.hp+(p.skills.endurance??0)*config.progression.hpPerEndurance;
export function resetRunLevel(p:PlayerRecord,config:GameConfig):void {p.level=1;p.xp=0;delete p.talents;p.maxHp=legacyMaxHp(p,config);p.hp=Math.min(p.hp,p.maxHp);}
/** Saved worlds from before epic 9 carry permanent levels; this marker says the one-off split ran (§8). */
export const RUN_LEGACY_EPOCH='run-legacy-v1';export const OLD_GUARD_LEVEL=15;
export const needsRunLegacySplit=(raw:unknown)=>!!raw&&typeof raw==='object'&&(raw as {progressionEpoch?:unknown}).progressionEpoch!==RUN_LEGACY_EPOCH;
/** One-off migration: heroes at level 15+ get old-guard, then every hero starts the run at level 1. Returns whether it ran. */
export function migrateRunLegacySplit(w:WorldState,config:GameConfig):boolean {if(!needsRunLegacySplit(w))return false;for(const p of w.players){if(p.level>=OLD_GUARD_LEVEL)grantAchievement(p,'old-guard');resetRunLevel(p,config);}w.progressionEpoch=RUN_LEGACY_EPOCH;return true;}
// Passive heroes earn a quarter of wave XP, like skill work (active x4, passive x1); activity is the threat budget's isActive at the moment of victory (run-outcome.ts).
// 9.8 (D1): an active hero also gets min(capPerWave, its action points of this wave) at victory; a passive hero gets no action XP.
export const PASSIVE_XP_DIVISOR=4;
// Victory of the CURRENT wave. The outcome caller passes only characters deployable for that wave (GDD §3); this reducer enforces joined membership, XP once per player and waveId, and the run victory count for five-waves.
export function awardWaveVictory(w:WorldState,playerIds:readonly string[],config:GameConfig,active:(p:PlayerRecord)=>boolean):void {
 const xp=config.progression.waveXpBase+config.progression.waveXpFactor*w.wave,eligibleIds=[...new Set(playerIds)].sort();
 for(const id of eligibleIds){const p=w.players.find(q=>q.id===id);if(!p||!p.joined||p.victories?.lastWaveId===w.waveId)continue;
 const count=p.victories?.runId===w.runId?p.victories.count+1:1;p.victories={runId:w.runId,count,lastWaveId:w.waveId};
 // Achievements and the veteran counter belong to active heroes only; a passive hero keeps the reduced XP and the run count.
 const act=active(p),actionXp=act?Math.min(config.progression.actionXp?.capPerWave??0,Math.floor(w.waveContributions?.actions?.[p.id]??0)):0;grantXp(p,(act?xp:Math.floor(xp/PASSIVE_XP_DIVISOR))+actionXp,config);if(act)awardVictoryAchievements(w,p,count,eligibleIds,config);}
}
