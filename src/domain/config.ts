import type {ActionView,Phase,PublicCatalogs,WeaponKind,TalentBranch,TalentCondition,TalentDef} from '../shared/contracts.js';
export type {TalentBranch,TalentCondition,TalentDef} from '../shared/contracts.js';
import {exact,integer,finite,oneOf,resources,array,string,bool,catalogsRule,nullable,talentRule} from '../shared/validation.js';
import {WEAPON_COMMAND_NAMES,isMeleeWeapon,RAILGUN_BEAM_RULE,MELEE_SPLASH_TARGETS} from '../shared/contracts.js';
import {MELEE_DAMAGE_ABSORPTION,MELEE_SPEED_BONUS} from './progression.js';
import {ABILITY_KINDS,ENEMY_KINDS} from '../shared/enemies.js';
import {ACHIEVEMENT_IDS,achievementName} from '../shared/achievements.js';
import type {EnemyAbility,EnemyKind} from '../shared/enemies.js';
import {generateTDMap,STRUCTURE_WORK_RANGE} from './map.js';
/** Wave themes (seeded per wave, boost the mix weight of tagged kinds) and forced events such as bosses. */
export interface WaveTheme {id:string;name:string;fromWave:number;tags:string[];boost:number;weight:number}
export interface WaveEvent {kind:EnemyKind;firstWave:number;every:number;count:number;scaleEvery:number}
export interface WaveConfig {bossHpPerPlayer:number;themes:WaveTheme[];events:WaveEvent[]}
export interface GameConfig {
 schemaVersion:1;clock:{fixedStepMs:50;pumpIntervalMs:50;stallResetWallMs:1000;adminPauseSaveWallMs:number};
 phases:{preparationGameMs:number;tdBuildGameMs:number};activity:{inactiveWallMs:number;speedupDailyGameMs:number};
 maps:{width:number;height:number;home?:{width:number;height:number};min:12;max:64;maxGenerationAttempts:number;routeLengthMin:number;routeLengthMax:number;routeReferenceLength:number;routeFactorMin:number;routeFactorMax:number};
 publication:{runningHz:5;pausedHz:1;maxEvents:200;maxSocketBytes:1048576;keyFrameIntervalMs:number};
 limits:{maxJoined:number;maxEnemies:number;maxSpectators:number;commandLength:512;inputsPerSecond:4;burst:8;bodyBytes:16384};
 starter:{coins:number;ore:number;medkits:number;hp:number;speed:number};
 injury:{bleedGameMs:number;hospitalWallMs:number;reviveBaseGameMs:number;medicReviveGameMs:number;restoredHpRatio:number;maxRevivesPerWave:number;repeatReviveGameMs:number};
 tasks:{trainingGameMs:number;trainingCost:{coins:number;ore:number;medkits:number};enduranceTrainingCost?:{coins:number;ore:number;medkits:number};trainingXp:number;trainingRanks:number;miningGameMs:number;miningOutput:{coins:number;ore:number;medkits:number};healGameMs:number;healHp:number;repairGameMs:number;repairCost:{coins:number;ore:number;medkits:number};repairHp:{preparation:number;battle:number};stationRangeCells:number;wallRepairRangeCells?:number};
 construction:{buildGameMs:number;upgradeGameMs:number;fortGameMs:number;upgradeCoinsFactor:number;upgradeOreFactor:number;useCatalogUpgradeCosts?:boolean;damagePerLevel:number;rangePerLevel:number;intervalPerLevel:number};
 progression:{levelCap:number;rankCap:number;nextLevelXpFactor:number;hpPerLevel:number;hpPerEndurance:number;damagePerShooting:number;maxDamageBonus:number;speedPerEndurance:number;maxSpeedBonus:number;reviveDiscountGameMs:number;minReviveGameMs:number;waveXpBase:number;waveXpFactor:number;survivalAchievementWaves:number;actionXp?:{kill:number;revive:number;build:number;repair:number;capPerWave:number};unlocks:{id:string;name:string;level:number;skill:'shooting'|'endurance'|'medicine'|null;rank:number}[]};
 talents:{respecCoinsPerWave:number;catalog:TalentDef[]};
 gear:{armorReduction:number;rationHp:number;hospitalLosesConsumables:boolean;maxOwnedItems:number;items:{id:string;name:string;category:'weapon'|'armor'|'gear'|'consumable';sellValue:number}[]};
 combat:{wallHp:number;coreHp:number;spawnIntervalGameMs:number;hdBatchSize:number;hdBatchIntervalGameMs:number;maxSlow:number;minimumSpeedRatio:number;maxBurnDps:number;riflePenetration:number;weaponPenetration?:Partial<Record<WeaponKind,number>>;enemies:{kind:EnemyKind;fireResistance?:number;maxBudgetShare?:number;summonOnly?:boolean;bossOnly?:boolean;flying?:boolean;bleedImmune?:boolean;tags?:string[];abilities?:EnemyAbility[];threatCost:number;hp:number;speed:number;damage:number;intervalGameMs:number;range:number;reward:number;ballisticResistance:number;frostResistance:number;slowResistance:number;unlockWave:number;mixWeight:number}[];waves:WaveConfig};
 roles:{defensePursuit:number;attackAcquire:number;attackPursuit:number;medicAcquire:number;medicHealThreshold:number;interactionRange:number;medicSpeedFactor?:number};
 difficulty:{baseBudget:number;waveGrowth:number;activeWeight:number;passiveWeight:number;woundedWeight:number;powerMin:number;powerMax:number;growthCap:number;enemyHpGrowth:number;enemyDamageGrowth:number;enemySpeedGrowth:number;enemySpeedCap:number;playerGrowth:number;hpPowerWeight:number;baselinePower:number;powerBase:number;powerRatio:number;minWaveIncrease:number;mixVarietyWave:number;mixVarietyGrowth:number};
 catalogs:PublicCatalogs;
}
// The world keeps this many public events (pushEvent in state.ts); the config rule publication.maxEvents is this one value.
export const MAX_EVENTS=200;
export const weaponPenetration=(config:GameConfig,kind:WeaponKind):number=>isMeleeWeapon(kind)?0:config.combat.weaponPenetration?.[kind]??(kind==='rifle'?config.combat.riflePenetration:0);
/** U3 (2026-11-14): route length band as multiples of the map width, reference length of the balance factor and its bounds. */
export const ROUTE_DEFAULTS={routeLengthMin:1.8,routeLengthMax:2.6,routeReferenceLength:2.13,routeFactorMin:.8,routeFactorMax:1.2} as const;
export const STARTER_CATALOG_ID='pistol',STARTER_MELEE_CATALOG_ID='stick',SELF_HEAL_CATALOG_ID='medkit',LEGACY_RATION_ID='field-ration';
export const MEDKIT_HP_PER_MEDICINE_RANK=5;
export const isMedkitAction=(type:ActionView['commandType']):boolean=>type==='heal'||type==='use-consumable'||type==='self-heal-order';
export const medkitHealHp=(base:number,rank:number):number=>base*(100+MEDKIT_HP_PER_MEDICINE_RANK*rank)/100;
export function repairHpPerCycle(phase:Phase,c:GameConfig):number {
 return phase==='preparation'?c.tasks.repairHp.preparation:c.tasks.repairHp.battle;
}
export const STARTER_WEAPONS=[STARTER_CATALOG_ID,STARTER_MELEE_CATALOG_ID] as const;
export const RESOURCE_CHARGES:Readonly<Record<string,'medkits'>>={medkit:'medkits'};
export const starterItemName=(name:string,catalogId:string)=>
 (catalogId===STARTER_MELEE_CATALOG_ID?'Стартовая ':'Стартовый ')+name.toLocaleLowerCase('ru');
export const starterLoadoutText=(config:GameConfig)=>config.catalogs.weapons.some(w=>w.kind===STARTER_MELEE_CATALOG_ID)
 ?'При первом вступлении и после поражения выдаются стартовый пистолет в слот оружия и стартовая палка в инвентарь. Цена продажи обоих предметов 0.'
 :'При первом вступлении и после поражения выдаётся стартовый пистолет. Цена продажи 0.';
const positive=integer(1,86400000),nat=integer(),num=finite(),ratio=finite(0,1);
// Ability rows: every kind names its own required numeric fields; nothing else is allowed.
const abilityFields:Record<EnemyAbility['kind'],readonly string[]>={regen:['hpPerSec'],'aura-heal':['radius','hpPerSec'],'aura-haste':['radius','bonus'],'aura-armor':['radius','reduction'],'aura-rage':['radius','bonus'],'tower-corrode':['radius','reduction'],'tower-jam':['radius','periodGameMs','durationGameMs'],'tower-lull':['radius','slowdown'],shield:['amount'],summon:['spawn','count','everyGameMs','maxAlive'],split:['spawn','count'],explode:['radius','structureDamage','heroDamage'],'death-heal':['radius','amount'],siege:['multiplier'],evasion:['chance'],enrage:['belowHpRatio','speedBonus','damageBonus'],rebirth:['hpRatio']};
const abilityNumbers:Record<string,ReturnType<typeof finite>>={hpPerSec:finite(0,1000),radius:finite(0.5,12),bonus:finite(0,5),reduction:finite(0,0.9),periodGameMs:integer(1,600000),durationGameMs:integer(1,600000),slowdown:finite(0,0.9),amount:finite(0,1e6),count:integer(1,10),everyGameMs:integer(1,600000),maxAlive:integer(1,50),structureDamage:finite(0,1e6),heroDamage:finite(0,1e6),multiplier:finite(1,20),chance:ratio,belowHpRatio:finite(0.01,0.99),speedBonus:finite(0,5),damageBonus:finite(0,5),hpRatio:finite(0.05,1)};
const abilityRule=(v:unknown):boolean=>{
 if(typeof v!=='object'||v===null)return false;const a=v as Record<string,unknown>;if(!ABILITY_KINDS.includes(a.kind as never))return false;
 const required=abilityFields[a.kind as EnemyAbility['kind']],allowed=new Set<string>(['kind',...required,...(a.kind==='regen'?['pausedByBurn']:[])]);
 return Object.keys(a).every(k=>allowed.has(k))&&required.every(k=>Object.hasOwn(a,k)&&(k==='spawn'?oneOf(...ENEMY_KINDS)(a[k]):abilityNumbers[k]!(a[k])))&&(a.pausedByBurn===undefined||typeof a.pausedByBurn==='boolean');
};
const wavesRule=(v:unknown)=>exact(v,{bossHpPerPlayer:finite(0,5),themes:array(object({id:string(32),name:string(64),fromWave:integer(1,1000),tags:array(string(32),8),boost:finite(1,20),weight:finite(0.01,100)}),16),events:array(object({kind:oneOf(...ENEMY_KINDS),firstWave:integer(1,1000),every:integer(1,1000),count:integer(1,20),scaleEvery:integer(1,1000)}),32)});
/** Every enemy kind is configured once; ability and event references resolve; a monster has at most one summon; bosses are never in the random mix. */
function enemiesValid(c:GameConfig):boolean {
 const kinds=new Set(c.combat.enemies.map(e=>e.kind));if(kinds.size!==ENEMY_KINDS.length||!ENEMY_KINDS.every(k=>kinds.has(k)))return false;
 for(const e of c.combat.enemies){
  const abilities=e.abilities??[];if(abilities.filter(a=>a.kind==='summon').length>1||abilities.some(a=>(a.kind==='summon'||a.kind==='split')&&(!kinds.has(a.spawn)||a.spawn===e.kind)))return false;
  if(e.bossOnly&&e.summonOnly)return false;
 }
 if(!c.combat.enemies.some(e=>!e.summonOnly&&!e.bossOnly&&e.unlockWave===1))return false;
 return c.combat.waves.events.every(ev=>{const def=c.combat.enemies.find(e=>e.kind===ev.kind);return def!==undefined&&!def.summonOnly&&def.unlockWave<=ev.firstWave;});
}
const object=(fields:Parameters<typeof exact>[1])=>(v:unknown)=>exact(v,fields);
// 9.8: optional action XP (points per kill, revive, build, repair; cap per wave). Absent means no action XP.
const actionXpRule=(v:unknown)=>exact(v,{kill:nat,revive:nat,build:nat,repair:nat,capPerWave:integer(0,1000)});
// Epic 9 ticket 3: talent conditions are checked for order in loadGameConfig (a talent may require only talents listed above it).
// Cross-field difficulty rules, shared by the config load and the admin difficulty patch (difficulty.ts applyDifficultyPatch).
export const difficultyValid=(d:GameConfig['difficulty']):boolean=>d.powerMin<=d.powerMax&&d.passiveWeight<=d.activeWeight&&d.woundedWeight<=1;
// Epic 9 ticket 1 (2026-11-28): weight no longer limits a bag pickup. A config written before that may still carry the rescue
// capacity fields, item weights and the carrier unlock; they are accepted and dropped here, nothing reads them.
const LEGACY_RESCUE_WEIGHT_RULES={baseRescueCapacity:positive,carrierBonus:nat,carrierLevel:integer(1,20)};
function dropRescueWeight(c:GameConfig):void {
 const gear=c.gear as GameConfig['gear']&Partial<Record<keyof typeof LEGACY_RESCUE_WEIGHT_RULES,number>>;
 for(const key of Object.keys(LEGACY_RESCUE_WEIGHT_RULES) as (keyof typeof LEGACY_RESCUE_WEIGHT_RULES)[])delete gear[key];
 for(const item of c.gear.items)delete (item as {weight?:number}).weight;
 c.progression.unlocks=c.progression.unlocks.filter(u=>u.id!=='carrier');
}
export function loadGameConfig(input:unknown):GameConfig {
 const valid=exact(input,{
 schemaVersion:oneOf(1),clock:object({fixedStepMs:oneOf(50),pumpIntervalMs:oneOf(50),stallResetWallMs:oneOf(1000),adminPauseSaveWallMs:integer(60000,3600000)}),
 phases:object({preparationGameMs:positive,tdBuildGameMs:positive}),activity:object({inactiveWallMs:positive,speedupDailyGameMs:positive}),maps:v=>exact(v,{width:integer(12,64),height:integer(12,64),min:oneOf(12),max:oneOf(64),maxGenerationAttempts:integer(1,32)},{home:value=>exact(value,{width:integer(12,64),height:integer(12,64)}),routeLengthMin:finite(1,4),routeLengthMax:finite(1,4),routeReferenceLength:finite(1,4),routeFactorMin:finite(.5,1),routeFactorMax:finite(1,2)}),
 publication:object({runningHz:oneOf(5),pausedHz:oneOf(1),maxEvents:oneOf(MAX_EVENTS),maxSocketBytes:oneOf(1048576),keyFrameIntervalMs:integer(1000,10000)}),limits:object({maxJoined:integer(1,10),maxEnemies:integer(1,250),maxSpectators:integer(1,50),commandLength:oneOf(512),inputsPerSecond:oneOf(4),burst:oneOf(8),bodyBytes:oneOf(16384)}),
 starter:object({coins:nat,ore:nat,medkits:nat,hp:positive,speed:oneOf(1)}),injury:object({bleedGameMs:positive,hospitalWallMs:positive,reviveBaseGameMs:positive,medicReviveGameMs:positive,restoredHpRatio:v=>ratio(v)&&(v as number)>0,maxRevivesPerWave:positive,repeatReviveGameMs:integer(0,600000)}),
 tasks:v=>exact(v,{trainingGameMs:positive,trainingCost:resources,trainingXp:nat,trainingRanks:positive,miningGameMs:positive,miningOutput:resources,healGameMs:positive,healHp:positive,repairGameMs:positive,repairCost:resources,repairHp:object({preparation:positive,battle:positive}),stationRangeCells:integer(0,8)},{wallRepairRangeCells:finite(0.5,8),enduranceTrainingCost:resources,preparationRecoveryFactor:finite(1,100),healCooldownGameMs:nat}),
 construction:v=>exact(v,{buildGameMs:positive,upgradeGameMs:positive,fortGameMs:positive,upgradeCoinsFactor:ratio,upgradeOreFactor:ratio,damagePerLevel:num,rangePerLevel:num,intervalPerLevel:ratio},{useCatalogUpgradeCosts:bool}),
 progression:v=>exact(v,{levelCap:oneOf(20),rankCap:oneOf(20),nextLevelXpFactor:positive,hpPerLevel:nat,hpPerEndurance:nat,damagePerShooting:ratio,maxDamageBonus:ratio,speedPerEndurance:ratio,maxSpeedBonus:ratio,reviveDiscountGameMs:nat,minReviveGameMs:positive,waveXpBase:nat,waveXpFactor:nat,survivalAchievementWaves:integer(1,1000),unlocks:array(object({id:string(64),name:string(64),level:integer(1,20),skill:nullable(oneOf('shooting','endurance','medicine')),rank:integer(0,20)}),32)},{actionXp:actionXpRule}),
 talents:v=>exact(v,{respecCoinsPerWave:nat,catalog:array(talentRule,64)}),
 gear:v=>exact(v,{armorReduction:ratio,rationHp:positive,hospitalLosesConsumables:bool,maxOwnedItems:integer(1,500),items:array(v=>exact(v,{id:string(),name:string(256),category:oneOf('weapon','armor','gear','consumable'),sellValue:nat},{weight:num}),1000)},{rationCooldownGameMs:nat,...LEGACY_RESCUE_WEIGHT_RULES}),
 combat:v=>exact(v,{wallHp:positive,coreHp:positive,spawnIntervalGameMs:positive,hdBatchSize:integer(1,64),hdBatchIntervalGameMs:positive,maxSlow:ratio,minimumSpeedRatio:ratio,maxBurnDps:num,riflePenetration:ratio,enemies:array(v=>exact(v,{kind:oneOf(...ENEMY_KINDS),threatCost:positive,hp:positive,speed:num,damage:num,intervalGameMs:positive,range:num,reward:nat,ballisticResistance:ratio,frostResistance:ratio,slowResistance:ratio,unlockWave:integer(1,1000),mixWeight:finite(0.001,1000)},{fireResistance:ratio,maxBudgetShare:finite(0.01,1),summonOnly:bool,bossOnly:bool,flying:bool,bleedImmune:bool,tags:array(string(32),8),abilities:array(abilityRule,8)}),ENEMY_KINDS.length),waves:wavesRule},{weaponPenetration:x=>exact(x,{},Object.fromEntries(Object.keys(WEAPON_COMMAND_NAMES).filter(kind=>!isMeleeWeapon(kind)).map(kind=>[kind,ratio])))}),
 // Hotfix run24: roles.medicSpeedFactor (optional, 1…2, default 1) — a medic walks this many times faster than the defense and attack roles.
 roles:v=>exact(v,{defensePursuit:num,attackAcquire:num,attackPursuit:num,medicAcquire:num,medicHealThreshold:ratio,interactionRange:num},{medicSpeedFactor:finite(1,2)}),
 difficulty:object({baseBudget:positive,waveGrowth:num,activeWeight:num,passiveWeight:num,woundedWeight:num,powerMin:num,powerMax:num,growthCap:finite(1,10),enemyHpGrowth:num,enemyDamageGrowth:num,enemySpeedGrowth:num,enemySpeedCap:finite(1,10),playerGrowth:num,hpPowerWeight:num,baselinePower:num,powerBase:num,powerRatio:num,minWaveIncrease:integer(0,1000),mixVarietyWave:integer(1,1000),mixVarietyGrowth:finite(0,10)}),catalogs:catalogsRule});
 if(!valid)throw new Error('INVALID_CONFIG');const c=structuredClone(input) as GameConfig;
 dropRescueWeight(c);
 // U3 route rule (8.4): a config file written before 8.4 gets the default route length band and balance factor bounds.
 c.maps={...ROUTE_DEFAULTS,...c.maps};if(c.maps.routeLengthMin>c.maps.routeReferenceLength||c.maps.routeReferenceLength>c.maps.routeLengthMax)throw new Error('INVALID_CONFIG');
 if(c.progression.maxSpeedBonus>.5||c.progression.maxDamageBonus>.4||!difficultyValid(c.difficulty)||!c.combat.enemies.some(e=>e.unlockWave===1)||c.injury.medicReviveGameMs>c.injury.reviveBaseGameMs||c.progression.minReviveGameMs>c.injury.medicReviveGameMs||c.construction.intervalPerLevel<=0)throw new Error('INVALID_CONFIG');
 for(const list of [c.gear.items.map(i=>i.id),c.catalogs.shop.map(i=>i.id),c.catalogs.actions.map(a=>a.id),c.catalogs.weapons.map(w=>w.kind),c.catalogs.towers.map(t=>t.kind),c.catalogs.forts.map(f=>f.kind),c.combat.enemies.map(e=>e.kind),c.progression.unlocks.map(u=>u.id),c.talents.catalog.map(t=>t.id)])if(new Set(list).size!==list.length)throw new Error('INVALID_CONFIG');
 // Epic 9 ticket 3: a talent condition may name only a talent listed earlier in the catalog (no self reference, no cycle).
 for(const [i,t] of c.talents.catalog.entries())if(t.requires.some(r=>r.kind==='talent'&&!c.talents.catalog.slice(0,i).some(e=>e.id===r.id&&e.kind!=='mastery')))throw new Error('INVALID_CONFIG');
 // 9.5: an achievement condition names a catalog achievement and its exact display name.
 if(c.talents.catalog.some(t=>t.requires.some(r=>r.kind==='achievement'&&(!ACHIEVEMENT_IDS.includes(r.id)||r.name!==achievementName(r.id)))))throw new Error('INVALID_CONFIG');
 if(c.catalogs.towers.length!==10||c.catalogs.forts.length!==2||!enemiesValid(c))throw new Error('INVALID_CONFIG');
 const legacyWeapons=!c.catalogs.weapons.some(w=>isMeleeWeapon(w.kind));
 for(const id of legacyWeapons?[STARTER_CATALOG_ID]:STARTER_WEAPONS){
  if(!c.progression.unlocks.some(u=>u.id===id&&u.level===1&&u.skill===null)||!c.catalogs.weapons.some(w=>w.kind===id))throw new Error('INVALID_CONFIG');
  if(!c.gear.items.some(i=>i.id===id&&i.category==='weapon'&&string(256)(starterItemName(i.name,id))&&(id!==STARTER_MELEE_CATALOG_ID||i.sellValue===0)))throw new Error('INVALID_CONFIG');
 }
 for(const item of c.gear.items)if(item.category==='weapon'&&!c.catalogs.weapons.some(w=>w.kind===item.id))throw new Error('INVALID_CONFIG');
 for(const weapon of c.catalogs.weapons)if(weapon.maxTargets>(weapon.kind==='shotgun'?3:1)||isMeleeWeapon(weapon.kind)&&(weapon.damage<=0||weapon.range<=0||weapon.range>2)||!c.gear.items.some(i=>i.id===weapon.kind&&i.category==='weapon'))throw new Error('INVALID_CONFIG');
 for(const t of c.catalogs.towers)if(t.levels.length!==t.maxLevel||t.levels.some((l,i)=>l.level!==i+1||(i===t.maxLevel-1)!==(l.upgradeCost===null)||(l.upgradeCost===null)!==(l.upgradeDurationGameMs===null)))throw new Error('INVALID_CONFIG');
 for(const entry of c.catalogs.shop){
  if(!c.gear.items.some(i=>i.id===entry.id&&i.category===entry.category)||[...entry.description].length>512)throw new Error('INVALID_CONFIG');
  const unlock=c.progression.unlocks.find(u=>u.id===entry.requiredUnlock);
  if(!legacyWeapons&&entry.category==='weapon'&&entry.id!==STARTER_CATALOG_ID){
   const melee=isMeleeWeapon(entry.id),skill=melee?'endurance':'shooting';
   if(entry.id===STARTER_MELEE_CATALOG_ID||entry.requiredUnlock!==entry.id||entry.requiredLevel!==1)throw new Error('INVALID_CONFIG');
   if(unlock?unlock.skill!==skill||unlock.level!==1||unlock.rank<1:melee)throw new Error('INVALID_CONFIG');
  }
  if(entry.requiredSkill&&(entry.requiredSkill.skill!==unlock?.skill||entry.requiredSkill.rank!==unlock.rank))throw new Error('INVALID_CONFIG');
 }
 for(const duration of [c.phases.preparationGameMs,c.phases.tdBuildGameMs,c.tasks.trainingGameMs,c.tasks.miningGameMs,c.tasks.healGameMs,c.tasks.repairGameMs,c.injury.reviveBaseGameMs,c.injury.medicReviveGameMs,c.injury.repeatReviveGameMs,c.progression.reviveDiscountGameMs,c.progression.minReviveGameMs,c.construction.buildGameMs,c.construction.upgradeGameMs,c.construction.fortGameMs])if(duration%50!==0)throw new Error('INVALID_CONFIG');
 c.catalogs=resolveCatalogs(c);if(!catalogsRule(c.catalogs))throw new Error('INVALID_CONFIG');
 // RR4-1 (8.4): a route band the TD generator cannot satisfy is refused here, not at the first TD entry.
 try{generateTDMap('config-check',c);}catch{throw new Error('INVALID_CONFIG');}return c;
}
// Refresh this slow every combat step while a monster occupies a trap cell.
export const TRAP_SNARE={kind:'snare',magnitude:0.5,durationGameMs:100,radiusCells:null} as const;

// Resolve shared inspector numbers once from the same validated balance used by domain handlers.
function resolveCatalogs(c:GameConfig):PublicCatalogs {
 const catalogs=structuredClone(c.catalogs);
 const construction=c.construction;
 for(const tower of catalogs.towers){
  const base=tower.levels[0]!;
  tower.buildDurationGameMs=construction.buildGameMs;
  tower.levels=tower.levels.map(level=>({
   ...level,
   upgradeCost:construction.useCatalogUpgradeCosts||level.upgradeCost===null?level.upgradeCost:{
    coins:Math.ceil(tower.cost.coins*construction.upgradeCoinsFactor*level.level),
    ore:Math.ceil(tower.cost.ore*construction.upgradeOreFactor*level.level),
    medkits:0
   },
   upgradeDurationGameMs:level.level===tower.maxLevel?null:construction.upgradeGameMs,
   damage:tower.kind==='trap'?0:base.damage*(1+construction.damagePerLevel*(level.level-1)),
   rangeCells:tower.kind==='spikes'||tower.kind==='trap'?0.5:base.rangeCells+construction.rangePerLevel*(level.level-1),
   intervalGameMs:Math.max(1,Math.round(base.intervalGameMs*construction.intervalPerLevel**(level.level-1))),
   effects:tower.kind==='trap'?[{...TRAP_SNARE}]:structuredClone(level.effects.filter(effect=>tower.kind!=='spikes'||effect.kind!=='splash'))
  }));
 }
 for(const fort of catalogs.forts)fort.durationGameMs=c.construction.fortGameMs;
 for(const entry of catalogs.shop){
  const unlock=c.progression.unlocks.find(u=>u.id===entry.requiredUnlock);
  if(unlock?.skill)entry.requiredSkill={skill:unlock.skill,rank:unlock.rank};
  const effect=itemEffectText(c,entry.id);if(effect)entry.description=effect;
 }
 for(const action of catalogs.actions){switch(action.commandType){
 // Legacy training price and grant-size fields are still accepted in saved configs.
 case 'train':{const skills=Object.keys(action.output.skillRanks);if(skills.length!==1||!['shooting','endurance','medicine'].includes(skills[0]!))throw new Error('INVALID_CONFIG');action.cost={coins:0,ore:0,medkits:0};action.durationGameMs=null;action.output.xp=c.tasks.trainingXp;action.output.skillRanks={[skills[0]!]:1};action.interactionRangeCells=c.tasks.stationRangeCells;break;}
 case 'mine':action.durationGameMs=c.tasks.miningGameMs;action.output.resources=structuredClone(c.tasks.miningOutput);action.interactionRangeCells=c.tasks.stationRangeCells;break;
 case 'repair':action.interactionRangeCells=STRUCTURE_WORK_RANGE;action.cost=structuredClone(c.tasks.repairCost);action.durationGameMs=c.tasks.repairGameMs;action.restoreHp=null;break;
 case 'revive':action.durationGameMs=c.injury.reviveBaseGameMs;action.restoreHpRatio=c.injury.restoredHpRatio;action.maxPerWave=c.injury.maxRevivesPerWave;action.interactionRangeCells=c.roles.interactionRange;break;
 case 'heal':action.phases=['preparation','td-build','td-assault','hero-defense'];action.durationGameMs=c.tasks.healGameMs;action.cooldownGameMs=0;action.restoreHp=c.tasks.healHp;action.interactionRangeCells=c.roles.interactionRange;break;
 case 'pickup':action.interactionRangeCells=c.roles.interactionRange;break;
 case 'use-consumable':action.phases=['preparation','td-build','td-assault','hero-defense'];action.durationGameMs=c.tasks.healGameMs;action.cooldownGameMs=0;action.restoreHp=c.gear.rationHp;break;
 case 'build-tower':action.interactionRangeCells=STRUCTURE_WORK_RANGE;action.durationGameMs=c.construction.buildGameMs;break;
 case 'upgrade-tower':action.interactionRangeCells=STRUCTURE_WORK_RANGE;action.durationGameMs=c.construction.upgradeGameMs;break;
 case 'build-fort':action.interactionRangeCells=STRUCTURE_WORK_RANGE;action.durationGameMs=c.construction.fortGameMs;break;
 }}
 // Repeated self-healing inherits the single-use action's gates, cost and per-use effects.
 catalogs.actions=catalogs.actions.filter(action=>action.commandType!=='self-heal-order');
 const selfHeal=catalogs.actions.find(action=>action.commandType==='use-consumable');
 if(selfHeal)catalogs.actions.push({...structuredClone(selfHeal),id:'self-heal-order',commandType:'self-heal-order',name:'Лечиться',syntax:'!лечиться'});
 catalogs.talents=structuredClone(c.talents.catalog);
 return catalogs;
}
// Catalog effects shown by the shop and equip replies, computed from the same validated balance as the domain rules.
export function itemEffectText(c:GameConfig,catalogId:string):string|null {
 const item=c.gear.items.find(i=>i.id===catalogId),pct=(v:number)=>Math.round(v*100)+'%';if(!item)return null;
 if(item.category==='weapon'){
  const w=c.catalogs.weapons.find(x=>x.kind===catalogId);if(!w)return null;
  const melee=isMeleeWeapon(w.kind),railgun=w.kind==='railgun',splash=MELEE_SPLASH_TARGETS[w.kind];
  const targets=railgun?' каждой цели на линии':splash?', '+splash:w.maxTargets>1?' каждой цели, конус до '+w.maxTargets+' целей':', одна цель';
  const range=railgun?', захват цели до ':', дальность ',penetration=weaponPenetration(c,w.kind);
  const note=railgun?'. '+RAILGUN_BEAM_RULE:catalogId===STARTER_CATALOG_ID?'. '+starterLoadoutText(c):melee?
   ', баллистическая защита не снижает урон. В руке: +'+pct(MELEE_SPEED_BONUS)+' скорости, входящий урон −'+pct(MELEE_DAMAGE_ABSORPTION)+' (с бронёй −'+pct(MELEE_DAMAGE_ABSORPTION+c.gear.armorReduction)+').':'.';
  return (melee?'Ближний бой':'Оружие')+': урон '+w.damage+targets+range+w.range+' кл., интервал '+w.intervalGameMs/1000+' с'+
   (penetration>0?', пробитие брони '+pct(penetration):'')+note;
 }
 if(item.category==='armor')return 'Броня: входящий урон −'+pct(c.gear.armorReduction)+'.';
 if(item.category==='consumable'&&Object.hasOwn(RESOURCE_CHARGES,catalogId))return '+1 аптечка. Применяется за '+c.tasks.healGameMs/1000+' с игры. Базовое лечение даёт +'+c.gear.rationHp+' HP себе и +'+c.tasks.healHp+' HP союзнику. Каждый ранг медицины добавляет '+MEDKIT_HP_PER_MEDICINE_RANK+'% от базы.';
 return null;
}
