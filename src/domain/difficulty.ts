import type {DifficultyView,EnemyKind,LifeState,MapView} from '../shared/contracts.js';
import {canonicalJson,exact,integer,finite,string,bool,oneOf,nullable,array} from '../shared/validation.js';
import type {GameConfig} from './config.js';
import {difficultyValid} from './config.js';
import {ENEMY_KINDS} from '../shared/enemies.js';
import {forcedKinds} from './wave-plan.js';
import {equippedWeapon} from './economy.js';
import {rawWeaponDamage} from './progression.js';
import type {PlayerRecord,TDRuntime,WorldState} from './state.js';

// Threat formula. One immutable lock per (runId,waveId), taken on entering TD_BUILD.
export type ThreatCoefficients=GameConfig['difficulty'];
export function applyDifficultyPatch(config:GameConfig,patch:Partial<ThreatCoefficients>):GameConfig {
 const difficulty={...config.difficulty,...patch};if(!Number.isSafeInteger(difficulty.baseBudget)||difficulty.baseBudget<1||!difficultyValid(difficulty)||difficulty.growthCap<1||difficulty.growthCap>10||difficulty.enemySpeedCap<1||difficulty.enemySpeedCap>10||!Number.isInteger(difficulty.minWaveIncrease)||difficulty.minWaveIncrease<0||difficulty.minWaveIncrease>1000||!Number.isInteger(difficulty.mixVarietyWave)||difficulty.mixVarietyWave<1||difficulty.mixVarietyWave>1000||difficulty.mixVarietyGrowth<0||difficulty.mixVarietyGrowth>10||Object.values(difficulty).some(value=>!Number.isFinite(value)||value<0||value>10000))throw new Error('INVALID_DIFFICULTY');return {...config,difficulty};
}
export type ThreatCapReason='base-floor'|'min-growth'|'growth-cap'|'enemy-limit'|'rounded';
export type EnemyDefinition=GameConfig['combat']['enemies'][number];
export interface ThreatPlayerInput {playerId:string;activity:'active'|'passive';lifeState:LifeState;eligible:boolean;contribution:number;weaponDps:number;maxHp:number;power:number}
export interface ThreatInputs {players:ThreatPlayerInput[];fortDps:number}
export interface ThreatBudgetInput extends ThreatInputs {wave:number;previousBudget:number|null;enemyLimitBudget:number;coefficients:ThreatCoefficients;routeFactor?:number}
/** U3 (8.4): the mean route length of the locked TD map against routeReferenceLength×width, clamped; absent for maps before generator v3 (factor 1). */
export interface RouteBalance {lengthCells:number;referenceCells:number;minFactor:number;maxFactor:number;factor:number}
export interface ThreatBudget {effectivePlayers:number;defensePower:number;baseline:number;powerFactor:number;waveFactor:number;playerFactor:number;rawBudget:number;targetBudget:number;growthCapBudget:number|null;boundedBudget:number;capReason:ThreatCapReason|null}
export interface ThreatComposition {kind:EnemyKind;count:number;threatCost:number}
export interface ThreatLock {version:1;runId:string;waveId:string;wave:number;phaseId:string;mapId:string;lockedAtGameMs:number;lockedAtWallMs:number;players:ThreatPlayerInput[];fortDps:number;previousBudget:number|null;preTestLockedBudget?:number;enemyLimitBudget:number;coefficients:ThreatCoefficients;effectivePlayers:number;defensePower:number;baseline:number;powerFactor:number;waveFactor:number;playerFactor:number;rawBudget:number;targetBudget:number;growthCapBudget:number|null;lockedBudget:number;capReason:ThreatCapReason|null;multipliers:{hp:number;damage:number;speed:number};composition:ThreatComposition[];scheduleIdentity:string|null;testOverride?:boolean;route?:RouteBalance}

export const THREAT_EPSILON=1e-9;
export const r6=(x:number):number=>Math.round(x*1e6)/1e6;
export const roundBudget=(x:number):number=>Math.floor(x+0.5+THREAT_EPSILON);
export const ceilBudget=(x:number):number=>Math.ceil(x-THREAT_EPSILON);
const byId=<T extends {playerId:string}>(a:T,b:T)=>a.playerId<b.playerId?-1:a.playerId>b.playerId?1:0;

/** The random mix of a wave: kinds that have unlocked, never bosses or summon-only kinds. */
export function unlockedEnemies(wave:number,c:GameConfig):EnemyDefinition[] {return c.combat.enemies.filter(e=>e.unlockWave<=wave&&!e.summonOnly&&!e.bossOnly);}
/** Exact test whether `remaining` threat can be made from at most `slots` monsters. Kinds with a budget share are optional extras, so only the others count. */
export function exactBudgetFeasibility(kinds:readonly EnemyDefinition[],budget:number,cap:number):(remaining:number,slots:number)=>boolean {
 const costs=[...new Set(kinds.filter(k=>k.maxBudgetShare===undefined).map(k=>k.threatCost))].sort((x,y)=>x-y),unreachable=Number.MAX_SAFE_INTEGER;
 const fewest=new Array<number>(Math.max(0,budget)+1).fill(unreachable);fewest[0]=0;
 for(let sum=1;sum<=budget;sum++)for(const cost of costs){if(cost>sum)break;const before=fewest[sum-cost]!;if(before!==unreachable&&before+1<fewest[sum]!)fewest[sum]=before+1;}
 return (remaining,slots)=>{if(remaining===0)return true;if(remaining<0||slots<=0||remaining>budget)return false;return fewest[remaining]!<=slots;};
}
export function cheapestEnemyKind(kinds:readonly EnemyDefinition[]):EnemyKind|null {
 const sorted=[...kinds].sort((a,b)=>a.threatCost-b.threatCost||(a.kind<b.kind?-1:a.kind>b.kind?1:0));return sorted[0]?.kind??null;
}
/** Seeded mix weight: cheapest kind keeps its base weight; other unlocked kinds grow from mixVarietyWave on. */
export function mixWeight(def:EnemyDefinition,wave:number,cheapest:EnemyKind|null,d:ThreatCoefficients):number {
 return def.kind!==cheapest&&wave>=d.mixVarietyWave?r6(def.mixWeight*(1+d.mixVarietyGrowth*(wave-d.mixVarietyWave+1))):def.mixWeight;
}
export function enemyMultipliers(wave:number,d:ThreatCoefficients):{hp:number;damage:number;speed:number} {
 return {hp:r6(1+d.enemyHpGrowth*(wave-1)),damage:r6(1+d.enemyDamageGrowth*(wave-1)),speed:r6(Math.min(d.enemySpeedCap,1+d.enemySpeedGrowth*(wave-1)))};
}
export function routeBalanceFactor(lengthCells:number,referenceCells:number,minFactor:number,maxFactor:number):number {return r6(Math.min(maxFactor,Math.max(minFactor,lengthCells/Math.max(1,referenceCells))));}
/** Route balance of a TD map from generator v3 on (older maps were not built under the length rule and keep factor 1). */
export function routeBalanceFor(map:MapView,c:GameConfig):RouteBalance|undefined {
 if(map.kind!=='td'||map.generatorVersion<3||map.routes.length===0)return undefined;
 const lengthCells=r6(map.routes.reduce((sum,r)=>sum+r.cells.length,0)/map.routes.length),referenceCells=r6(c.maps.routeReferenceLength*map.width),{routeFactorMin:minFactor,routeFactorMax:maxFactor}=c.maps;
 return {lengthCells,referenceCells,minFactor,maxFactor,factor:routeBalanceFactor(lengthCells,referenceCells,minFactor,maxFactor)};
}
export function enemyLimitBudget(wave:number,c:GameConfig):number {
 const kinds=unlockedEnemies(wave,c);return Math.min(c.limits.maxEnemies,250)*Math.max(0,...kinds.map(k=>k.threatCost));
}
/** GDD §6, the one activity rule: manual passive or engagement at least inactiveWallMs ago is passive. Threat inputs, effective roles,
 * the acting medic, TD kill shares, the public activity and the status text all call it. */
export function isActive(p:PlayerRecord,w:WorldState,c:GameConfig):boolean {return !p.manualPassive&&w.lastObservedWallMs-p.lastEngagementWallMs<c.activity.inactiveWallMs;}
export function passiveSinceWallMs(p:PlayerRecord,w:WorldState,c:GameConfig):number|undefined {
 const since=p.manualPassive?p.manualPassiveSinceWallMs:p.lastEngagementWallMs+c.activity.inactiveWallMs;
 return since!==undefined&&since<=w.lastObservedWallMs?since:undefined;
}
export function playerActivity(p:PlayerRecord,w:WorldState,c:GameConfig):'active'|'passive' {return isActive(p,w,c)?'active':'passive';}
/** The weapon hero.ts fires (economy.ts equippedWeapon); potential DPS across maxTargets. */
export function weaponDps(w:WorldState,p:PlayerRecord,c:GameConfig):number {
 const def=equippedWeapon(w,p,c)?.def;if(!def)return 0;
 return r6(rawWeaponDamage(def,p,c)*def.maxTargets*1000/def.intervalGameMs);
}
export function fortDps(w:WorldState):number {
 return r6(w.forts.filter(f=>f.mapId===w.homeMap.id&&f.hp>0&&f.damage!==null&&f.intervalGameMs!==null).reduce((sum,f)=>sum+f.damage!*1000/f.intervalGameMs!,0));
}
/** Call while still in Preparation (before TD deployment). Hospital/awaitingPreparation contribute zero. */
export function collectThreatInputs(w:WorldState,c:GameConfig):ThreatInputs {
 const d=c.difficulty,players=w.players.filter(p=>p.joined).map(p=>{
  const activity=playerActivity(p,w,c),eligible=p.lifeState!=='hospitalized'&&p.deployed&&p.eligibleWaveId===w.waveId&&p.excludedWaveId!==w.waveId&&p.deployedMapId===w.map.id;
  const life=!eligible?0:p.lifeState==='alive'?1:p.lifeState==='wounded'?d.woundedWeight:0,living=eligible&&p.lifeState==='alive',dps=living?weaponDps(w,p,c):0;
  return {playerId:p.id,activity,lifeState:p.lifeState,eligible,contribution:r6((activity==='active'?d.activeWeight:d.passiveWeight)*life),weaponDps:dps,maxHp:p.maxHp,power:living?r6(dps+d.hpPowerWeight*p.maxHp):0};
 }).sort(byId);
 return {players,fortDps:fortDps(w)};
}
export function deriveThreatBudget(input:ThreatBudgetInput):ThreatBudget {
 const d=input.coefficients;let sum=0,power=0;for(const p of [...input.players].sort(byId)){sum+=p.contribution;power+=p.power;}
 const effectivePlayers=r6(Math.max(1,sum)),defensePower=r6(power+input.fortDps),baseline=r6(d.baselinePower*effectivePlayers);
 // U3: a longer route gives the defence more time, so the route factor scales the defence-power term inside the powerMin..powerMax clamp.
 const powerFactor=r6(Math.min(d.powerMax,Math.max(d.powerMin,(d.powerBase+d.powerRatio*defensePower/Math.max(1,baseline))*(input.routeFactor??1))));
 const waveFactor=r6(1+d.waveGrowth*(input.wave-1)),playerFactor=r6(1+d.playerGrowth*(effectivePlayers-1));
 const rawBudget=roundBudget(d.baseBudget*waveFactor*playerFactor*powerFactor);
 let targetBudget:number,growthCapBudget:number|null=null,capReason:ThreatCapReason|null=null;
 if(input.previousBudget===null){targetBudget=Math.max(d.baseBudget,rawBudget);if(rawBudget<d.baseBudget)capReason='base-floor';}
 else{const floor=input.previousBudget+d.minWaveIncrease;growthCapBudget=ceilBudget(input.previousBudget*d.growthCap);targetBudget=Math.max(floor,rawBudget);if(rawBudget<floor)capReason='min-growth';if(targetBudget>growthCapBudget){targetBudget=growthCapBudget;capReason='growth-cap';}}
 const boundedBudget=Math.min(targetBudget,input.enemyLimitBudget);if(boundedBudget<targetBudget)capReason='enemy-limit';
 return {effectivePlayers,defensePower,baseline,powerFactor,waveFactor,playerFactor,rawBudget,targetBudget,growthCapBudget,boundedBudget,capReason};
}
export function currentThreatLock(w:WorldState):ThreatLock|undefined {
 const lock=w.threatLock;return lock&&lock.runId===w.runId&&lock.waveId===w.waveId?lock:undefined;
}
/** Locked budget of an earlier wave in the same run, otherwise null (wave 1 rule). */
export function previousLockedBudget(w:WorldState):number|null {
 const lock=w.threatLock;return lock&&lock.runId===w.runId&&lock.wave<w.wave?(lock.testOverride?lock.preTestLockedBudget??lock.previousBudget:lock.lockedBudget):null;
}
export function threatDifficultyView(lock:ThreatLock):DifficultyView {
 const life=(state:LifeState)=>lock.players.filter(p=>p.lifeState===state).length;
 const coefficients:Record<string,number>={...lock.coefficients,waveFactor:lock.waveFactor,playerFactor:lock.playerFactor,baseline:lock.baseline,fortDps:lock.fortDps,targetBudget:lock.targetBudget,enemyLimitBudget:lock.enemyLimitBudget,hpMultiplier:lock.multipliers.hp,damageMultiplier:lock.multipliers.damage,speedMultiplier:lock.multipliers.speed,awaitingPreparation:lock.players.filter(p=>p.lifeState==='alive'&&!p.eligible).length,...(lock.testOverride?{testCurrent:1}:{})};
 if(lock.growthCapBudget!==null)coefficients.growthCapBudget=lock.growthCapBudget;
 if(lock.route){coefficients.routeFactor=lock.route.factor;coefficients.routeLengthCells=lock.route.lengthCells;coefficients.routeReferenceCells=lock.route.referenceCells;}
 return {lockedWaveId:lock.waveId,rawBudget:lock.rawBudget,lockedBudget:lock.lockedBudget,previousBudget:lock.previousBudget??0,active:lock.players.filter(p=>p.activity==='active').length,passive:lock.players.filter(p=>p.activity==='passive').length,living:life('alive'),wounded:life('wounded'),hospitalized:life('hospitalized'),deployable:lock.players.filter(p=>p.lifeState==='alive'&&p.eligible).length,effectivePlayers:lock.effectivePlayers,defensePower:lock.defensePower,powerFactor:lock.powerFactor,capReason:lock.capReason,coefficients,composition:lock.composition.map(e=>({...e}))};
}
/** Locks once per wave. Call after the TD map/phase are installed, with inputs collected in Preparation. */
export function lockThreat(w:WorldState,c:GameConfig,inputs:ThreatInputs,options:{force?:boolean;previousBudget?:number|null;preTestLockedBudget?:number|null;testOverride?:boolean}={}):ThreatLock {
 const existing=currentThreatLock(w);if(existing&&!options.force)return existing;
 const coefficients=structuredClone(c.difficulty),previousBudget=Object.hasOwn(options,'previousBudget')?options.previousBudget??null:previousLockedBudget(w),limit=enemyLimitBudget(w.wave,c);
 const route=routeBalanceFor(w.map,c),b=deriveThreatBudget({players:inputs.players,fortDps:inputs.fortDps,wave:w.wave,previousBudget,enemyLimitBudget:limit,coefficients,...(route?{routeFactor:route.factor}:{})});
 const cap=Math.min(c.limits.maxEnemies,250),feasible=exactBudgetFeasibility(unlockedEnemies(w.wave,c),b.boundedBudget,cap);
 const forcedCostOf=(budget:number)=>{const forced=forcedKinds(w.wave,budget,cap,c);return {count:forced.length,cost:forced.reduce((sum,kind)=>sum+c.combat.enemies.find(e=>e.kind===kind)!.threatCost,0)};};
 let lockedBudget=b.boundedBudget;while(lockedBudget>0&&!(()=>{const forced=forcedCostOf(lockedBudget);return feasible(lockedBudget-forced.cost,cap-forced.count);})())lockedBudget--;if(lockedBudget<1)throw new Error('TD_SCHEDULE_INFEASIBLE');
 const lock:ThreatLock={version:1,runId:w.runId,waveId:w.waveId,wave:w.wave,phaseId:w.phaseId,mapId:w.map.id,lockedAtGameMs:w.gameMs,lockedAtWallMs:w.lastObservedWallMs,players:structuredClone(inputs.players).sort(byId),fortDps:inputs.fortDps,previousBudget,...(options.preTestLockedBudget!==undefined&&options.preTestLockedBudget!==null?{preTestLockedBudget:options.preTestLockedBudget}:{}),enemyLimitBudget:limit,coefficients,effectivePlayers:b.effectivePlayers,defensePower:b.defensePower,baseline:b.baseline,powerFactor:b.powerFactor,waveFactor:b.waveFactor,playerFactor:b.playerFactor,rawBudget:b.rawBudget,targetBudget:b.targetBudget,growthCapBudget:b.growthCapBudget,lockedBudget,capReason:lockedBudget<b.boundedBudget&&b.capReason===null?'rounded':b.capReason,multipliers:enemyMultipliers(w.wave,coefficients),composition:[],scheduleIdentity:null,...(options.testOverride?{testOverride:true}:{}),...(route?{route}:{})};
 w.threatLock=lock;w.difficulty=threatDifficultyView(lock);return lock;
}
/** Budget for the current TD schedule: the wave lock, or the pre-4.3 baseline for a legacy unlocked wave. */
export function threatBudgetFor(w:WorldState,c:GameConfig):number {return currentThreatLock(w)?.lockedBudget??c.difficulty.baseBudget;}
export function threatMultipliersFor(w:WorldState):{hp:number;damage:number;speed:number} {return currentThreatLock(w)?.multipliers??{hp:1,damage:1,speed:1};}
/** One deterministic authority for kind counts in both the lock projection and runtime validation. */
export function scheduleCounts(schedule:TDRuntime['schedule']):[EnemyKind,number][] {
 const counts=new Map<EnemyKind,number>();for(const e of schedule)counts.set(e.kind,(counts.get(e.kind)??0)+1);
 return [...counts.entries()].sort(([a],[b])=>a<b?-1:a>b?1:0);
}
export function scheduleComposition(schedule:TDRuntime['schedule'],c:GameConfig):ThreatComposition[] {
 return scheduleCounts(schedule).map(([kind,count])=>({kind,count,threatCost:c.combat.enemies.find(e=>e.kind===kind)!.threatCost}));
}
/** Records the composition/identity of the schedule created from the lock; never rescales it later. */
export function bindThreatSchedule(w:WorldState,runtime:TDRuntime,c:GameConfig):void {
 const lock=currentThreatLock(w);if(!lock)return;
 if(lock.runId!==runtime.runId||lock.waveId!==runtime.waveId||lock.mapId!==runtime.mapId||lock.phaseId!==runtime.buildPhaseId)throw new Error('THREAT_LOCK_MISMATCH');
 if(lock.scheduleIdentity!==null){if(lock.scheduleIdentity!==runtime.scheduleIdentity)throw new Error('THREAT_LOCK_MISMATCH');return;}
 const composition=scheduleComposition(runtime.schedule,c);if(composition.reduce((sum,e)=>sum+e.count*e.threatCost,0)!==lock.lockedBudget)throw new Error('THREAT_LOCK_MISMATCH');
 lock.composition=composition;lock.scheduleIdentity=runtime.scheduleIdentity;w.difficulty=threatDifficultyView(lock);
}
const nat=integer(),positive=integer(1),num=finite(),id=string();
const coefficientKeys=['baseBudget','waveGrowth','activeWeight','passiveWeight','woundedWeight','powerMin','powerMax','growthCap','enemyHpGrowth','enemyDamageGrowth','enemySpeedGrowth','enemySpeedCap','playerGrowth','hpPowerWeight','baselinePower','powerBase','powerRatio','minWaveIncrease','mixVarietyWave','mixVarietyGrowth'] as const;
const playerRule=(v:unknown)=>exact(v,{playerId:id,activity:oneOf('active','passive'),lifeState:oneOf('alive','wounded','hospitalized'),eligible:bool,contribution:num,weaponDps:num,maxHp:num,power:num});
const lockRule=(v:unknown)=>exact(v,{version:oneOf(1),runId:id,waveId:id,wave:positive,phaseId:id,mapId:id,lockedAtGameMs:nat,lockedAtWallMs:nat,players:array(playerRule,10),fortDps:num,previousBudget:nullable(positive),enemyLimitBudget:positive,coefficients:x=>exact(x,Object.fromEntries(coefficientKeys.map(k=>[k,num]))),effectivePlayers:num,defensePower:num,baseline:num,powerFactor:num,waveFactor:num,playerFactor:num,rawBudget:nat,targetBudget:positive,growthCapBudget:nullable(positive),lockedBudget:positive,capReason:nullable(oneOf('base-floor','min-growth','growth-cap','enemy-limit','rounded')),multipliers:x=>exact(x,{hp:num,damage:num,speed:num}),composition:array(x=>exact(x,{kind:oneOf(...ENEMY_KINDS),count:positive,threatCost:positive}),ENEMY_KINDS.length),scheduleIdentity:nullable(id)},{testOverride:bool,preTestLockedBudget:positive,route:x=>exact(x,{lengthCells:num,referenceCells:num,minFactor:num,maxFactor:num,factor:num})});
/** Fail-closed validation: shape, deterministic recomputation from the stored inputs, public mirror and schedule binding. */
export function validateThreatLock(w:WorldState,fail:()=>never):void {
 const lock=w.threatLock;if(lock===undefined)return;if(!lockRule(lock))fail();
 const ids=lock.players.map(p=>p.playerId);if(ids.some((x,i)=>i>0&&ids[i-1]!>=x)||lock.players.some(p=>!w.players.some(q=>q.id===p.playerId)))fail();
 if(lock.preTestLockedBudget!==undefined&&!lock.testOverride)fail();
 const d=lock.coefficients;if(lock.players.some(p=>{const living=p.eligible&&p.lifeState==='alive',life=!p.eligible?0:p.lifeState==='alive'?1:p.lifeState==='wounded'?d.woundedWeight:0;return p.lifeState==='hospitalized'&&p.eligible||p.contribution!==r6((p.activity==='active'?d.activeWeight:d.passiveWeight)*life)||p.power!==(living?r6(p.weaponDps+d.hpPowerWeight*p.maxHp):0)||!living&&p.weaponDps!==0;}))fail();
 // The route balance is an input stored at lock time (from the map then locked); an admin map regeneration keeps the locked budget (wave budget fixed),
 // so it is checked by recomputation from its stored values, like the player inputs, not against the current map.
 const route=lock.route;if(route&&(route.referenceCells<=0||route.minFactor>1||route.maxFactor<1||route.factor!==routeBalanceFactor(route.lengthCells,route.referenceCells,route.minFactor,route.maxFactor)))fail();
 const b=deriveThreatBudget({players:lock.players,fortDps:lock.fortDps,wave:lock.wave,previousBudget:lock.previousBudget,enemyLimitBudget:lock.enemyLimitBudget,coefficients:lock.coefficients,...(route?{routeFactor:route.factor}:{})});
 if(b.effectivePlayers!==lock.effectivePlayers||b.defensePower!==lock.defensePower||b.baseline!==lock.baseline||b.powerFactor!==lock.powerFactor||b.waveFactor!==lock.waveFactor||b.playerFactor!==lock.playerFactor||b.rawBudget!==lock.rawBudget||b.targetBudget!==lock.targetBudget||b.growthCapBudget!==lock.growthCapBudget||lock.lockedBudget>b.boundedBudget||lock.capReason!==(lock.lockedBudget<b.boundedBudget&&b.capReason===null?'rounded':b.capReason))fail();
 if(canonicalJson(lock.multipliers)!==canonicalJson(enemyMultipliers(lock.wave,lock.coefficients))||(lock.scheduleIdentity===null)!==(lock.composition.length===0)||lock.composition.length&&lock.composition.reduce((sum,e)=>sum+e.count*e.threatCost,0)!==lock.lockedBudget)fail();
 if(canonicalJson(w.difficulty)!==canonicalJson(threatDifficultyView(lock)))fail();if(lock.runId===w.runId&&lock.waveId===w.waveId){if(lock.wave!==w.wave)fail();const r=w.tdRuntime;if(r&&(lock.mapId!==r.mapId||lock.phaseId!==r.buildPhaseId||lock.scheduleIdentity!==r.scheduleIdentity||canonicalJson(lock.composition.map(e=>[e.kind,e.count]))!==canonicalJson(scheduleCounts(r.schedule))))fail();}
}
