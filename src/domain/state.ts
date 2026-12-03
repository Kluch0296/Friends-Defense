import {ENEMY_KINDS} from '../shared/enemies.js';
import {achievementTier} from '../shared/achievements.js';
import {hospitalRemainingWallMs} from './hospital-recovery.js';
import {BLAST_ECHO_DELAY_GAME_MS} from './pending-shots.js';
import type {PendingShot} from './pending-shots.js';
import type {HDMonsterRoute} from './hd-monster-routing.js';
import {MAX_SHOT_DELAY_GAME_MS,SHOT_DURATION,shotEndGameMs} from '../shared/shot-animation.js';
import type {Cell,Position,Resources,ItemLocation,MapView,Skill,TrainingSkill,Role,LifeState,Phase,HullView,EnemyView,TowerView,FortView,BagView,WaveStats,DifficultyView,PublicEvent,PublicSnapshot,WaveLeaderboard,TowerKind,FortKind,QueueablePlayerCommand,BuyRequest} from '../shared/contracts.js';
import {isCell,isPosition,isMapPoint,isItemLocation,isDifficultyPatch,safeObject,exact,withSafeScope,integer,finite,string,bool,oneOf,nullable,resources,array,record,isPublicSnapshot,isEnemyView,isPlayerCommandQueue,isWaveLeaderboard} from '../shared/validation.js';
import {isWalkable,sameCell,validateMap,campDimensions,campMapFor,isStructureWorkCell,relocateTownShop,installTownMarket} from './map.js';
import {createWalls,createCore,homeLayout,coreCellOf,fortStaticOk} from './home-defense.js';
import {WIPE_EPOCH,wipeWorld} from './wipe.js';
import {migrateRunLegacySplit,RUN_LEGACY_EPOCH} from './progression.js';
import {towerCellAllowed} from '../shared/tower-cells.js';
import {STARTER_WEAPONS,RESOURCE_CHARGES,MAX_EVENTS} from './config.js';
import type {GameConfig} from './config.js';
import type {SafeObjectArrayLimit} from '../shared/validation.js';
import {summarizeTDEffects} from './td-effects.js';
import {HD_DETOUR_COUNTER_PREFIX,HD_ARRIVAL_COUNTER_PREFIX} from './hd-detour-keys.js';
import {validateLegacyWorld} from './legacy-state.js';
import {tdScheduleIdentity} from './td-schedule.js';
import {currentThreatLock,validateThreatLock} from './difficulty.js';
import type {ThreatCoefficients,ThreatLock} from './difficulty.js';
import type {WorldState as LegacyWorld} from './legacy-state.js';
export type PendingPurchase=BuyRequest & {mapId:string;phaseId:string};
export interface PendingSale {quantity?:number;mapId:string;phaseId:string}
export interface MovementTask {id:string;kind:'move';targetCell:Cell;startedGameMs:number;dueGameMs:number;route:Cell[];segment:number;segmentStart:Position;segmentProgress:number;totalDistance:number;travelled:number;speedCellsPerGameSecond:number;then?:StationPlan;work?:FiniteTask;purchase?:PendingPurchase;sale?:PendingSale}
export interface FiniteTask {id:string;kind:'train'|'mine'|'build'|'upgrade'|'fortify'|'dismantle'|'repair'|'revive'|'heal';targetCell:Cell|null;targetId:string|null;startedGameMs:number;dueGameMs:number;mapId:string;phaseId:string;escrow:Resources;reservations:string[];output:{resources:Resources;xp:number;skillRanks:Partial<Record<TrainingSkill,number>>};tower?:{kind:TowerKind;expectedLevel:number|null;targetLevel:number};fort?:{kind:FortKind}}
export interface TDScheduleEntry {id:string;kind:EnemyView['kind'];routeId:string;dueOffsetGameMs:number}
export interface TDEnemyEffect {enemyId:string;kind:'burn'|'slow'|'bleed';effectKind:'burn'|'frost-slow'|'snare'|'bleed';sourceTowerId:string;magnitude:number;createdGameMs:number;lastIntegratedGameMs:number;expiresGameMs:number}
export type TDLeakEffect=Omit<TDEnemyEffect,'enemyId'>;
/** 9.6 D5: a talent effect on a hero-defense monster (Подавление slow, Жало poison, Пепельный залп burn); lives only in the HD phase. */
export interface HDEffect {enemyId:string;kind:'slow'|'poison'|'burn';sourceId:string;magnitude:number;createdGameMs:number;expiresGameMs:number}
export const MAX_HD_EFFECTS=2000;
export interface TDLeakSettlement {enemyId:string;leakedAtGameMs:number;effects:TDLeakEffect[]}
export interface TDBaseline {eventId:string;runId:string;waveId:string;mapId:string;scheduleIdentity:string;terminalOutcomes:{id:string;status:'killed'|'leaked'|'admin-resolved'}[];sourceStats:WaveStats;sourceReserve:number;remainderCursor:number}
export interface TDOutcomeSummary {transitionId:string;sourceMapId:string;destinationMapId:string;killed:number;leaked:number;adminResolved:number;total:number;transferred:number;empty:boolean;pendingHDResolution:boolean}
export interface TDRuntime {runId:string;waveId:string;mapId:string;buildPhaseId:string;phaseId:string;scheduleIdentity:string;stage:'build'|'assault';assaultStartedGameMs:number|null;lastCombatGameMs:number|null;lastMortarEchoGameMs?:number;scheduleBaseGameMs?:number;schedule:TDScheduleEntry[];adminSchedule?:TDScheduleEntry[];attackDue:{towerId:string;nextAttackDueGameMs:number}[];effects:TDEnemyEffect[];leakSettlements?:TDLeakSettlement[]}
// A station command travels first; its finite task escrow rides on the move until arrival converts it (same task id).
export interface StationPlan {kind:'train'|'mine';actionId:string;stationCell:Cell;durationGameMs:number;mapId:string;phaseId:string;escrow:Resources;output:FiniteTask['output']}
export type ExclusiveTask=MovementTask|FiniteTask;
export const finiteWorkOf=(task:ExclusiveTask|null):FiniteTask|undefined=>task?.kind==='move'?task.work:task??undefined;
export type CampOrder={type:'train';skill:TrainingSkill}|{type:'mine'};
export type RepairScope='walls'|'all';
export interface AttackIntent {targetId:string;phaseId:string;anchor:Cell;ordered?:true;lostSinceGameMs?:number;lastInRangeGameMs?:number;waypoint?:Cell}
export interface PlayerRecord {talents?:{taken:string[];respecs:number};miracleWaveId?:string;manualPassiveSinceWallMs?:number;hospitalTrainingWallMs?:number;commandQueue?:QueueablePlayerCommand[];leavePending?:true;attackIntent?:AttackIntent;defensePositionOrderPhaseId?:string;selfHealOrder?:true;campOrder?:CampOrder;repairOrder?:{target:RepairScope};pickupOrder?:{bagId:string;phaseId:string;taskId:string};towerOrder?:{towerId:string;phaseId:string;taskId:string};pickupNotice?:string;buildOrder?:{command:'build-tower'|'build-fort'|'upgrade-tower';kind?:TowerKind|FortKind;cells:Cell[];mapId:string;total:number};medicalOrder?:{kind:'revive'|'heal';targetId:string;phaseId:string};skillWork?:Partial<Record<Skill,number>>;miningWork?:number;speedup?:{eligible:boolean;contributed:boolean;day:number;usedMs:number};id:string;name:string;level:number;xp:number;skills:Record<TrainingSkill,number>&{construction?:number};hp:number;maxHp:number;role:Role;resources:Resources;joined:boolean;deployed:boolean;manualPassive:boolean;lastEngagementWallMs:number;position:Position|null;anchor:Cell|null;defenseAnchor:Cell|null;motionEpoch:number;task:ExclusiveTask|null;lifeState:LifeState;recoveryReady:boolean;bleedDueGameMs:number|null;hospitalAdmissionWallMs:number|null;hospitalUntilWallMs:number|null;eligibleWaveId:string|null;excludedWaveId:string|null;deployedMapId:string|null;unlocks:string[];achievements:string[];reviveCountThisWave:number;cooldowns:Record<string,number>;synthetic?:boolean;syntheticActorId?:string;victories?:{runId:string;count:number;lastWaveId:string};feats?:{victories?:number;revives?:number;revived?:number;towers?:number;bestWave?:number;species?:EnemyView['kind'][]};title?:string;consumables?:Record<string,number>}
export interface ItemInstance {id:string;ownerId:string;catalogId:string;condition:number;starter:boolean;location:ItemLocation}
export interface StarterGrant {eventId:string;playerId:string;itemId:string}
// hdKillEventIds: a key of worlds saved before 8.3b (V1). It is accepted on load and never written; run outcomes drop it on entry to Preparation.
export type WaveLeaderboardRecord=WaveLeaderboard['pages'][number]['entries'][number];
export type WaveLeaderboardPage=WaveLeaderboard['pages'][number];
export type SettledWaveLeaderboard=WaveLeaderboard;
export interface WaveContributionCounters {tdDamage:Record<string,number>;hdDamage:Record<string,number>;hdTaken:Record<string,number>;hdHealing:Record<string,number>;hdCombat:boolean;hdKills?:Record<string,number>;actions?:Record<string,number>}
export interface WorldState {stateVersion:1;worldFormat:2;gameMs:number;lastObservedWallMs:number;speed:1|2|5;testMode:boolean;adminPaused:boolean;activityBypass:boolean;runId:string;waveId:string;phaseId:string;wave:number;phase:Phase;phaseStartedGameMs:number;phaseDueGameMs:number|null;map:MapView;homeMap:MapView;players:PlayerRecord[];items:ItemInstance[];starterGrants:StarterGrant[];walls:HullView[];core:HullView;enemies:EnemyView[];towers:TowerView[];forts:FortView[];bags:Omit<BagView,'items'|'weight'|'pickupAvailable'>[];stats:WaveStats;difficulty:DifficultyView;events:PublicEvent[];recentWaves:PublicSnapshot['recentWaves'];rngState:number;counters:Record<string,number>;remainderCursor:number;teamReserve:number;reservations:{id:string;taskId:string;playerId:string;mapId:string;cell:Cell|null;targetId:string|null}[];enemySchedule:{id:string;kind:EnemyView['kind'];routeId:string;dueGameMs:number;outcome:'scheduled'|'active'|'killed'|'leaked'|'admin-resolved'}[];leaks:EnemyView[];hospitalDurationWallMs:number;waveContributions?:WaveContributionCounters;settledLeaderboard?:SettledWaveLeaderboard;lastTDSemanticFingerprint?:string;tdRuntime?:TDRuntime;tdBaseline?:TDBaseline;tdOutcome?:TDOutcomeSummary;hdKillEventIds?:string[];wipeEpoch?:string;threatLock?:ThreatLock;pendingDifficulty?:Partial<ThreatCoefficients>;pendingShots?:PendingShot[];hdMonsterRoutes?:HDMonsterRoute[];progressionEpoch?:string;hdEffects?:HDEffect[]}
const keys=(v:unknown,names:string[],optional:string[]=[] ,arrayLimitForPath?:SafeObjectArrayLimit)=>exact(v,Object.fromEntries(names.map(k=>[k,()=>true])),Object.fromEntries(optional.map(k=>[k,()=>true])),arrayLimitForPath);
const nat=integer(),positive=integer(1),id=string();
const waveCounterBucket=(v:unknown)=>record(finite(0,Number.MAX_SAFE_INTEGER),10000)(v);
const waveContributionsRule=(v:unknown)=>exact(v,{tdDamage:waveCounterBucket,hdDamage:waveCounterBucket,hdTaken:waveCounterBucket,hdHealing:waveCounterBucket,hdCombat:bool},{hdKills:waveCounterBucket,actions:waveCounterBucket});
export const MAX_PUBLIC_TOWERS=4096;
export const MAX_TD_ACTIVE_EFFECTS=MAX_PUBLIC_TOWERS*2*250;
export const MAX_TD_LEAK_EFFECTS=MAX_PUBLIC_TOWERS*2;
// At most one new shot per source per 50 ms step. HD may include both forts and heroes.
const MAX_PENDING_SHOTS=(MAX_PUBLIC_TOWERS+10)*(MAX_SHOT_DELAY_GAME_MS/50);
const onMapEdge=({x,y}:Position,{width,height}:MapView)=>x===0||x===width||y===0||y===height;
const pendingShotRule=(v:unknown)=>exact(v,{
 sourceId:id,style:oneOf(...Object.keys(SHOT_DURATION)),firedGameMs:nat,impactGameMs:nat,targetIds:array(id,250),damage:finite(),
},{penetration:finite(0,1),towerLevel:integer(1,3),practiceGameMs:positive,beam:v=>exact(v,{origin:x=>isPosition(x),end:x=>isMapPoint(x)}),primaryId:id,aimAt:x=>isMapPoint(x),blastAt:x=>isMapPoint(x),ignite:oneOf(true)});
const tdWorldArrayLimit:SafeObjectArrayLimit=path=>path.length===1&&path[0]==='pendingShots'?MAX_PENDING_SHOTS:path.length===1&&path[0]==='hdEffects'?MAX_HD_EFFECTS:path.length===2&&path[0]==='tdRuntime'&&path[1]==='effects'?MAX_TD_ACTIVE_EFFECTS:path.length===2&&path[0]==='tdBaseline'&&path[1]==='terminalOutcomes'?250:undefined;
const tdRuntimeArrayLimit:SafeObjectArrayLimit=path=>path.length===1&&path[0]==='effects'?MAX_TD_ACTIVE_EFFECTS:undefined;
const taskOutput=(v:unknown)=>exact(v,{resources,xp:nat,skillRanks:s=>exact(s,{},{shooting:integer(0,20),endurance:integer(0,20),medicine:integer(0,20)})});
export const emptyStats=(teamReserve=0):WaveStats=>({tdKilled:0,tdLeaked:0,hdKilled:0,adminResolved:0,damage:0,healing:0,revives:0,gearReturned:0,gearLost:0,rewards:{},teamReserve});
// Keep the public ring bounded and keep mortar announcements through the visible burst.
export function pushEvent(w:WorldState,event:PublicEvent):void {
 w.events.push(event);
 if(w.events.length<=MAX_EVENTS)return;
 const clip=w.events.findIndex(e=>!e.shot?.blast||e.phaseId!==w.phaseId||e.mapId!==w.map.id||shotEndGameMs(e.shot)<=w.gameMs);
 w.events.splice(clip<0?0:clip,1);
}
function mirrorMatches(sources:readonly {kind:'burn'|'slow'|'bleed';magnitude:number;createdGameMs:number;expiresGameMs:number}[],mirror:EnemyView['effects'],at:number,config:GameConfig|undefined):boolean {
 const active=sources.filter(e=>e.createdGameMs<=at&&e.expiresGameMs>at);if(mirror.length>3||new Set(mirror.map(e=>e.kind)).size!==mirror.length||mirror.some(e=>!finite(Number.MIN_VALUE)(e.magnitude)||!positive(e.remainingGameMs)))return false;
 if(config){const expected=summarizeTDEffects(active,at,config).sort((a,b)=>a.kind<b.kind?-1:a.kind>b.kind?1:0),actual=mirror.map(e=>({...e})).sort((a,b)=>a.kind<b.kind?-1:a.kind>b.kind?1:0);return JSON.stringify(expected)===JSON.stringify(actual);}
 for(const kind of ['burn','slow','bleed'] as const){const group=active.filter(e=>e.kind===kind),actual=mirror.find(e=>e.kind===kind);if(!group.length){if(actual)return false;continue;}if(!actual)continue;if(actual.remainingGameMs!==Math.max(...group.map(e=>e.expiresGameMs))-at)return false;const maximum=kind==='slow'?Math.max(...group.map(e=>e.magnitude)):group.reduce((sum,e)=>sum+e.magnitude,0);if(actual.magnitude>maximum)return false;}
 return true;
}
function validateTDRuntime(w:WorldState,config:GameConfig|undefined,fail:()=>never):void {
 const r=w.tdRuntime;if(r===undefined)return;
 const scheduleEntry=(v:unknown)=>exact(v,{id,kind:oneOf(...ENEMY_KINDS),routeId:id,dueOffsetGameMs:nat});
 const effect=(x:unknown)=>exact(x,{kind:oneOf('burn','slow','bleed'),effectKind:oneOf('burn','frost-slow','snare','bleed'),sourceTowerId:id,magnitude:finite(Number.MIN_VALUE),createdGameMs:nat,lastIntegratedGameMs:nat,expiresGameMs:positive}),leakSettlement=(x:unknown)=>exact(x,{enemyId:id,leakedAtGameMs:nat,effects:v=>array(effect,MAX_TD_LEAK_EFFECTS)(v)});
 if(!exact(r,{runId:id,waveId:id,mapId:id,buildPhaseId:id,phaseId:id,scheduleIdentity:id,stage:oneOf('build','assault'),assaultStartedGameMs:nullable(nat),lastCombatGameMs:nullable(nat),schedule:v=>array(scheduleEntry,250)(v),attackDue:v=>array(x=>exact(x,{towerId:id,nextAttackDueGameMs:nat}),MAX_PUBLIC_TOWERS)(v),effects:v=>array(x=>exact(x,{enemyId:id,kind:oneOf('burn','slow','bleed'),effectKind:oneOf('burn','frost-slow','snare','bleed'),sourceTowerId:id,magnitude:finite(Number.MIN_VALUE),createdGameMs:nat,lastIntegratedGameMs:nat,expiresGameMs:positive}),MAX_TD_ACTIVE_EFFECTS)(v)},{adminSchedule:v=>array(scheduleEntry,250)(v),scheduleBaseGameMs:nat,lastMortarEchoGameMs:nat,leakSettlements:v=>array(leakSettlement,250)(v)},tdRuntimeArrayLimit)||w.map.kind!=='td'||!['td-build','td-assault'].includes(w.phase)||r.runId!==w.runId||r.waveId!==w.waveId||r.mapId!==w.map.id||r.phaseId!==w.phaseId||r.scheduleIdentity!==tdScheduleIdentity(r.schedule)||new Set(r.schedule.map(x=>x.id)).size!==r.schedule.length||new Set(r.attackDue.map(x=>x.towerId)).size!==r.attackDue.length)fail();
 if(r.schedule.some((e,i)=>!w.map.routes.some(route=>route.id===e.routeId)||i>0&&e.dueOffsetGameMs<r.schedule[i-1]!.dueOffsetGameMs||config&&e.dueOffsetGameMs!==i*config.combat.spawnIntervalGameMs))fail();
 if(config){const budget=r.schedule.reduce((sum,e)=>sum+(config.combat.enemies.find(x=>x.kind===e.kind)?.threatCost??Infinity),0),allowed=(kind:string)=>config.combat.enemies.some(e=>e.kind===kind&&e.unlockWave<=w.wave);if(budget!==(currentThreatLock(w)?.lockedBudget??config.difficulty.baseBudget)||r.schedule.length<1||r.schedule.length>Math.min(config.limits.maxEnemies,250)||r.schedule.some(e=>!allowed(e.kind)))fail();}
 if(r.stage==='build'){
  if(w.phase!=='td-build'||r.phaseId!==r.buildPhaseId||r.assaultStartedGameMs!==null||r.lastCombatGameMs!==null||r.scheduleBaseGameMs!==undefined||w.enemySchedule.length||w.enemies.length||r.effects.length)fail();
 }else if(w.phase!=='td-assault'||r.assaultStartedGameMs!==w.phaseStartedGameMs||r.lastCombatGameMs===null||r.lastCombatGameMs>w.gameMs||r.lastCombatGameMs<r.assaultStartedGameMs||r.scheduleBaseGameMs!==undefined&&(r.scheduleBaseGameMs%50!==0||r.scheduleBaseGameMs<r.assaultStartedGameMs||r.scheduleBaseGameMs>r.lastCombatGameMs||r.scheduleBaseGameMs>w.gameMs))fail();
 if(r.lastMortarEchoGameMs!==undefined&&(r.stage!=='assault'||r.lastMortarEchoGameMs%50!==0||r.lastMortarEchoGameMs<r.assaultStartedGameMs!||r.lastMortarEchoGameMs>r.lastCombatGameMs!))fail();
 const combined=[...r.schedule,...(r.adminSchedule??[])];if(combined.length>Math.min(config?.limits.maxEnemies??250,250)||new Set(combined.map(e=>e.id)).size!==combined.length||(r.adminSchedule??[]).some(e=>!w.map.routes.some(route=>route.id===e.routeId)))fail();
 const towerIds=new Set(w.towers.map(t=>t.id)),attackDueIds=new Set(r.attackDue.map(due=>due.towerId));if(w.towers.length>MAX_PUBLIC_TOWERS||towerIds.size!==w.towers.length||new Set(w.towers.map(t=>t.cell.x+','+t.cell.y)).size!==w.towers.length||r.attackDue.length!==w.towers.length||r.attackDue.some(d=>!towerIds.has(d.towerId))||w.towers.some(t=>!attackDueIds.has(t.id)))fail();
 if(r.stage==='assault'&&(w.enemySchedule.length!==combined.length||combined.some((e,i)=>{const s=w.enemySchedule[i];return !s||s.id!==e.id||s.kind!==e.kind||s.routeId!==e.routeId||s.dueGameMs!==(r.scheduleBaseGameMs??r.assaultStartedGameMs!)+e.dueOffsetGameMs;})))fail();
 const activeEnemyIds=new Set(w.enemies.map(e=>e.id)),effectSourcesByEnemy=new Map<string,TDEnemyEffect[]>();for(const effect of r.effects){const group=effectSourcesByEnemy.get(effect.enemyId)??[];group.push(effect);effectSourcesByEnemy.set(effect.enemyId,group);}if(new Set(r.effects.map(e=>e.enemyId+'\0'+e.sourceTowerId+'\0'+e.kind)).size!==r.effects.length||r.effects.some(e=>e.createdGameMs>e.lastIntegratedGameMs||e.lastIntegratedGameMs>w.gameMs||e.createdGameMs>w.gameMs||e.expiresGameMs<=e.createdGameMs||!towerIds.has(e.sourceTowerId)||!activeEnemyIds.has(e.enemyId)||e.kind==='burn'&&e.effectKind!=='burn'||e.kind==='slow'&&e.effectKind==='burn'||(e.kind==='bleed')!==(e.effectKind==='bleed')))fail();
 if(r.effects.filter(e=>e.kind==='bleed').length!==new Set(r.effects.filter(e=>e.kind==='bleed').map(e=>e.enemyId)).size)fail();
 for(const enemy of w.enemies)if(!mirrorMatches(effectSourcesByEnemy.get(enemy.id)??[],enemy.effects,w.gameMs,config))fail();
 const settlements=r.leakSettlements??[];if(new Set(settlements.map(x=>x.enemyId)).size!==settlements.length)fail();
 for(const settlement of settlements){const schedule=w.enemySchedule.find(x=>x.id===settlement.enemyId),leak=w.leaks.find(x=>x.id===settlement.enemyId);if(!schedule||schedule.outcome!=='leaked'||!leak||w.enemies.some(x=>x.id===settlement.enemyId)||![...r.schedule,...(r.adminSchedule??[])].some(x=>x.id===settlement.enemyId)||settlement.leakedAtGameMs%50!==0||settlement.leakedAtGameMs>(w.gameMs)||settlement.leakedAtGameMs<(r.assaultStartedGameMs??Infinity))fail();
  if(new Set(settlement.effects.map(e=>e.sourceTowerId+'\0'+e.kind)).size!==settlement.effects.length||settlement.effects.some(e=>e.expiresGameMs<=settlement.leakedAtGameMs||e.expiresGameMs<=e.createdGameMs||e.createdGameMs>e.lastIntegratedGameMs||e.lastIntegratedGameMs>settlement.leakedAtGameMs||!towerIds.has(e.sourceTowerId)||e.kind==='burn'&&e.effectKind!=='burn'||e.kind==='slow'&&e.effectKind==='burn'||(e.kind==='bleed')!==(e.effectKind==='bleed')))fail();
  if(!mirrorMatches(settlement.effects,leak.effects,settlement.leakedAtGameMs,config))fail();
 }
 if(w.tdBaseline&&r.stage==='assault'){const legacyLeaked=new Set(w.tdBaseline.terminalOutcomes.filter(x=>x.status==='leaked').map(x=>x.id)),settled=new Set(settlements.map(x=>x.enemyId));if(w.leaks.some(leak=>!legacyLeaked.has(leak.id)&&!settled.has(leak.id)))fail();}
}
export function convertLegacyWorld(input:unknown,config?:GameConfig):WorldState {
 const legacy=input as LegacyWorld;validateLegacyWorld(legacy,config);
 const base={...structuredClone(legacy),worldFormat:2,wipeEpoch:WIPE_EPOCH,adminPaused:false,activityBypass:false,wave:1,phase:'preparation',phaseStartedGameMs:0,phaseDueGameMs:null,homeMap:structuredClone(legacy.map),players:legacy.players.map(p=>({...structuredClone(p),task:p.task?{...structuredClone(p.task),speedCellsPerGameSecond:1}:null,lifeState:'alive',recoveryReady:false,bleedDueGameMs:null,hospitalAdmissionWallMs:null,hospitalUntilWallMs:null,eligibleWaveId:legacy.waveId,excludedWaveId:null,deployedMapId:p.deployed?legacy.map.id:null,unlocks:['pistol'],achievements:[],reviveCountThisWave:0,cooldowns:{}})),enemies:[],towers:[],forts:[],bags:[],stats:emptyStats(),difficulty:{lockedWaveId:null,rawBudget:0,lockedBudget:0,previousBudget:0,active:0,passive:0,living:0,wounded:0,hospitalized:0,deployable:0,effectivePlayers:0,defensePower:0,powerFactor:1,capReason:null,coefficients:{},composition:[]},events:[],recentWaves:[],rngState:1,counters:{},remainderCursor:0,teamReserve:0,reservations:[],enemySchedule:[],leaks:[],hospitalDurationWallMs:config?.injury.hospitalWallMs??600000};
 // The walls and the core are created by the same upgrade that moves an old saved world onto the v2 town (run25 D6).
 return upgradeWorldShape(base,config).world;
}
/** Upgrade of saved worlds (run25 D6): a world with the single `wall` or with a v1 home becomes the v2 town. Same worldFormat and schema.
 * Returns the world and whether anything changed; the engine saves an upgraded world at start. Refunds of forts need the config. */
export function upgradeWorldShape(raw:any,config?:GameConfig):{world:WorldState;upgraded:boolean} {
 // A saved world from before the current wipe epoch is started over once (wipe.ts) before any other upgrade looks at it (it may not satisfy today's rules);
 // a new world is created with the current epoch.
 let result:{world:WorldState;upgraded:boolean};
 if(config&&raw?.worldFormat===2&&raw.wipeEpoch!==WIPE_EPOCH&&wipeWorld(raw,config))result={world:raw as WorldState,upgraded:true};else result=upgradeShape(raw,config);
 const carrier=dropCarrierUnlock(result.world);
 // Epic 9 ticket 2: the one-off run/legacy split (progression.ts migrateRunLegacySplit); new and wiped worlds get only the marker.
 const split=config?migrateRunLegacySplit(result.world,config):false;
 return {world:result.world,upgraded:result.upgraded||carrier||split};
}
/** Epic 9 ticket 1: the carrier unlock (rescue weight bonus) is gone; saved profiles lose only that id. */
function dropCarrierUnlock(w:{players?:unknown}):boolean {
 let changed=false;
 for(const p of Array.isArray(w.players)?w.players as {unlocks?:unknown}[]:[])if(Array.isArray(p.unlocks)&&p.unlocks.includes('carrier')){p.unlocks=p.unlocks.filter(u=>u!=='carrier');changed=true;}
 return changed;
}
function upgradeShape(raw:any,config?:GameConfig):{world:WorldState;upgraded:boolean} {
 const w=raw;const oldHome=w.homeMap as MapView|undefined;
 const legacy=!Array.isArray(w.walls)||w.wall!==undefined||!oldHome||oldHome.generatorVersion===1;
 if(!legacy){
  const homeChanged=relocateTownShop(oldHome),mapChanged=w.map.id===oldHome.id&&relocateTownShop(w.map);
  const marketHome=installTownMarket(oldHome),marketMap=w.map.id===oldHome.id&&installTownMarket(w.map);
  const hpChanged=config?scaleLegacyCombatHp(w,config):false;
  const homeDefenseChanged=config?applyHomeDefenseBalance(w,config):false;
  const burnChanged=config?applyTDBurnCap(w,config):false;
  const bleedChanged=config?showTDBleed(w,config):false;
  const towersChanged=config?syncTowerCatalog(w,config):false;
  return {world:w as WorldState,upgraded:homeChanged||mapChanged||marketHome||marketMap||hpChanged||homeDefenseChanged||burnChanged||bleedChanged||towersChanged};
 }
 if(!oldHome||oldHome.kind!=='camp')throw new Error('INVALID_WORLD');
 const home=campMapFor(oldHome.id,oldHome.width,oldHome.height),entry=home.entryCells[0]!;
 const oldWall=Array.isArray(w.walls)&&w.walls.length>0?w.walls[0]:w.wall;
 const hpCfg={combat:{wallHp:config?.combat.wallHp??oldWall?.maxHp??400,coreHp:config?.combat.coreHp??w.core?.maxHp??500}};
 const players=w.players as PlayerRecord[];
 // Forts of the old home are refunded at the catalog price to their owner and removed (without a config they are removed unrefunded).
 if(Array.isArray(w.forts)&&w.forts.length>0){for(const f of w.forts as FortView[]){const def=config?.catalogs.forts.find(d=>d.kind===f.kind),owner=players.find(p=>p.id===f.ownerId);if(def&&owner)for(const k of ['coins','ore','medkits'] as const)owner.resources[k]+=def.cost[k];}}
 w.forts=[];
 // Reservations on home cells go; tasks on the home map (and tasks that held such a reservation) are cancelled with their escrow refunded.
 const droppedReservations=new Set<string>((w.reservations as {id:string;mapId:string;cell:Cell|null}[]).filter(r=>r.mapId===oldHome.id&&r.cell!==null).map(r=>r.id)),cancelled=new Set<string>();
 for(const p of players){
  const onHome=p.deployedMapId===oldHome.id;
  const work=finiteWorkOf(p.task);
  if(p.task&&(onHome||work?.reservations.some(x=>droppedReservations.has(x)))){
   const escrow=work?.escrow??(p.task.kind==='move'?p.task.then?.escrow:undefined);
   if(escrow)for(const k of ['coins','ore','medkits'] as const)p.resources[k]+=escrow[k];
   cancelled.add(p.task.id);p.task=null;
  }
  if(onHome&&p.deployed){p.position={x:entry.x+.5,y:entry.y+.5};p.anchor={...entry};p.defenseAnchor={...entry};p.motionEpoch++;}
  if(p.defenseAnchor!==null&&!isWalkable(home,p.defenseAnchor))p.defenseAnchor={...entry};
 }
 w.reservations=(w.reservations as {id:string;taskId:string}[]).filter(r=>!cancelled.has(r.taskId)&&!droppedReservations.has(r.id));
 for(const b of w.bags as {cell:Cell}[])if(!isWalkable(home,b.cell))b.cell={...entry};
 // HD enemies on the home map stand on the spawn column (the survivors' arrival is reworked in run25 step H2).
 if(w.map.id===oldHome.id){const spawn=homeLayout(home).spawnColumn,cells=Array.from({length:home.height},(_,y)=>({x:spawn,y})).filter(c=>isWalkable(home,c));(w.enemies as EnemyView[]).forEach((e,i)=>{if(cells.length>0){const c=cells[i%cells.length]!;e.position={x:c.x+.5,y:c.y+.5};e.targetId=null;}});}
 for(const k of Object.keys(w.counters))if(k.startsWith(HD_DETOUR_COUNTER_PREFIX)||k.startsWith(HD_ARRIVAL_COUNTER_PREFIX))delete w.counters[k];
 if(w.map.id===oldHome.id)w.map={...structuredClone(home),kind:w.map.kind};
 w.homeMap=home;w.walls=createWalls(home,w.runId,hpCfg);w.core=createCore(home,w.runId,hpCfg,w.core?{id:w.core.id,hp:w.core.hp}:undefined);delete w.wall;
 return {world:w as WorldState,upgraded:true};
}
// Apply the new balance to saved structures with the previously shipped stats.
/** A tower keeps copies of its catalog numbers (range, interval, damage, effects, next upgrade); after a rebalance the saved towers take the new ones, so the board shows what the combat step uses. */
function syncTowerCatalog(w:WorldState,config:GameConfig):boolean {
 let changed=false;
 for(const t of (w.towers??[]) as TowerView[]){
  const def=config.catalogs.towers.find(d=>d.kind===t.kind),level=def?.levels[t.level-1];if(!def||!level)continue;
  const next=level.upgradeCost&&level.upgradeDurationGameMs!==null?{cost:{coins:level.upgradeCost.coins,ore:level.upgradeCost.ore,medkits:level.upgradeCost.medkits},durationGameMs:level.upgradeDurationGameMs}:null;
  const effects=JSON.stringify(level.effects);
  if(t.range!==level.rangeCells||t.damage!==level.damage||t.intervalGameMs!==level.intervalGameMs||JSON.stringify(t.effects)!==effects){t.range=level.rangeCells;t.damage=level.damage;t.intervalGameMs=level.intervalGameMs;t.effects=structuredClone(level.effects) as TowerView['effects'];changed=true;}
  if(t.nextUpgrade&&next&&(JSON.stringify(t.nextUpgrade.cost)!==JSON.stringify(next.cost)||t.nextUpgrade.durationGameMs!==next.durationGameMs)){t.nextUpgrade={...t.nextUpgrade,cost:next.cost,durationGameMs:next.durationGameMs};changed=true;}
 }
 return changed;
}
function applyHomeDefenseBalance(w:WorldState,config:GameConfig):boolean {
 let changed=false;
 const rescale=(structure:HullView|FortView,oldMax:number,newMax:number)=>{
  if(structure.maxHp!==oldMax||!Number.isFinite(structure.hp)||structure.hp<0||structure.hp>oldMax)return;
  structure.hp=structure.hp/oldMax*newMax;
  structure.maxHp=newMax;
  changed=true;
 };
 if(config.combat.wallHp===2600)for(const wall of w.walls)rescale(wall,2000,2600);
 const barricade=config.catalogs.forts.find(fort=>fort.kind==='barricade');
 const sentry=config.catalogs.forts.find(fort=>fort.kind==='sentry');
 for(const fort of w.forts??[]){
  if(fort.kind==='barricade'&&barricade?.maxHp===975)rescale(fort,750,975);
  if(fort.kind==='sentry'&&fort.damage===10&&sentry?.damage===15){fort.damage=sentry.damage;changed=true;}
 }
 return changed;
}
// Keep saved burn sources and their timestamps. Recalculate mirrors rendered under the old cap.
function applyTDBurnCap(w:WorldState,config:GameConfig):boolean {
 const runtime=w.tdRuntime,cap=config.combat.maxBurnDps;
 if(runtime?.stage!=='assault'||cap!==35)return false;
 const priorConfig={...config,combat:{...config.combat,maxBurnDps:50}};
 let changed=false;
 const apply=(enemy:EnemyView,sources:readonly TDLeakEffect[],at:number)=>{
  const burn=enemy.effects.find(effect=>effect.kind==='burn'&&effect.magnitude>cap);
  if(!burn||!mirrorMatches(sources,enemy.effects,at,priorConfig))return;
  burn.magnitude=cap;
  changed=true;
 };
 const sourcesByEnemy=new Map<string,TDEnemyEffect[]>();
 for(const source of runtime.effects){
  const sources=sourcesByEnemy.get(source.enemyId);
  if(sources)sources.push(source);
  else sourcesByEnemy.set(source.enemyId,[source]);
 }
 for(const enemy of w.enemies)apply(enemy,sourcesByEnemy.get(enemy.id)??[],w.gameMs);
 const leaks=new Map(w.leaks.map(enemy=>[enemy.id,enemy]));
 for(const settlement of runtime.leakSettlements??[]){
  const enemy=leaks.get(settlement.enemyId);
  if(enemy)apply(enemy,settlement.effects,settlement.leakedAtGameMs);
 }
 return changed;
}
/** A world saved before bleed joined the public effect mirror (f769d2f) has bleeding enemies whose mirror leaves it out: when the rest of the
 * mirror matches, it is rebuilt with the bleed so the world validates. Live and leaked enemies alike. */
function showTDBleed(w:WorldState,config:GameConfig):boolean {
 const runtime=w.tdRuntime;
 if(runtime?.stage!=='assault')return false;
 let changed=false;
 const apply=(enemy:EnemyView,sources:readonly TDLeakEffect[],at:number)=>{
  if(enemy.effects.some(effect=>effect.kind==='bleed')||!sources.some(source=>source.kind==='bleed'&&source.createdGameMs<=at&&source.expiresGameMs>at))return;
  if(!mirrorMatches(sources.filter(source=>source.kind!=='bleed'),enemy.effects,at,config))return;
  enemy.effects=summarizeTDEffects(sources,at,config);
  changed=true;
 };
 for(const enemy of w.enemies)apply(enemy,runtime.effects.filter(source=>source.enemyId===enemy.id),w.gameMs);
 const leaks=new Map(w.leaks.map(enemy=>[enemy.id,enemy]));
 for(const settlement of runtime.leakSettlements??[]){
  const enemy=leaks.get(settlement.enemyId);
  if(enemy)apply(enemy,settlement.effects,settlement.leakedAtGameMs);
 }
 return changed;
}
/** One-off x5 combat-HP migration (longer battles). A world saved under the old balance is recognised by its structure HP (core 500, every wall 400)
 * against a config that no longer says 500; the signature disappears once the core is rescaled, so the step is idempotent and needs no marker.
 * Structures keep their damage ratio against the configured maximum; heroes, enemies, leaks and in-flight burns scale x5; towers take their
 * damage and effects from the config level (tower damage is x5 in the same balance change). */
const OLD_CORE_HP=500,OLD_WALL_HP=400,LEGACY_HP_SCALE=5;
function scaleLegacyCombatHp(w:any,config:GameConfig):boolean {
 const walls=w.walls as HullView[]|undefined,core=w.core as HullView|undefined;
 if(!Array.isArray(walls)||!core||core.maxHp!==OLD_CORE_HP||config.combat.coreHp===OLD_CORE_HP||!walls.every(s=>s.maxHp===OLD_WALL_HP))return false;
 const sync=(h:HullView,max:number)=>{h.hp=Math.round(h.hp/h.maxHp*max);h.maxHp=max;};
 for(const s of walls)sync(s,config.combat.wallHp);
 sync(core,config.combat.coreHp);
 for(const f of (w.forts??[]) as FortView[]){const def=config.catalogs.forts.find(d=>d.kind===f.kind);if(def)sync(f,def.maxHp);}
 for(const p of (w.players??[]) as PlayerRecord[]){p.hp*=LEGACY_HP_SCALE;p.maxHp*=LEGACY_HP_SCALE;}
 const burnX=(effects:{kind:string;magnitude:number}[]|undefined)=>{for(const e of effects??[])if(e.kind==='burn')e.magnitude*=LEGACY_HP_SCALE;};
 for(const e of [...(w.enemies??[]),...(w.leaks??[])] as EnemyView[]){e.hp*=LEGACY_HP_SCALE;e.maxHp*=LEGACY_HP_SCALE;burnX(e.effects);}
 for(const t of (w.towers??[]) as TowerView[]){const level=config.catalogs.towers.find(d=>d.kind===t.kind)?.levels.find(l=>l.level===t.level);if(level){t.damage=level.damage;t.effects=structuredClone(level.effects) as TowerView['effects'];}}
 const runtime=w.tdRuntime as TDRuntime|undefined;
 if(runtime){burnX(runtime.effects);for(const s of runtime.leakSettlements??[])burnX(s.effects);}
 return true;
}
/** Restores a stored world (any saved shape) and reports whether it was upgraded on the way. */
export function restoreWorldInfo(input:unknown,config?:GameConfig):{world:WorldState;upgraded:boolean} {
 if(input&&typeof input==='object'&&Object.hasOwn(input,'worldFormat')){
  let r:{world:WorldState;upgraded:boolean};try{r=upgradeWorldShape(structuredClone(input),config);}catch{throw new Error('INVALID_WORLD');}
  validateWorld(r.world,config);return {world:structuredClone(r.world),upgraded:r.upgraded};
 }
 return {world:convertLegacyWorld(input,config),upgraded:true};
}
export function restoreWorld(input:unknown,config?:GameConfig):WorldState {return restoreWorldInfo(input,config).world;}
export function validateWorld(w:WorldState,config?:GameConfig):void {try{withSafeScope(()=>validateWorldShape(w,config));}catch(e){console.error('INVALID_WORLD_AT '+String((e as Error)?.stack).split(String.fromCharCode(10)).slice(0,7).join(' | '));throw new Error('INVALID_WORLD');}}
/** The rule for one player's task, shared by validateWorld and the task admission (tasks.ts replaceExclusiveTask, D5). */
export function checkPlayerTask(w:WorldState,p:PlayerRecord,fail:()=>never):void {
 if(p.task!==null){if(p.lifeState!=='alive')fail();const t=p.task;if(t.kind==='move'){
 const scope={mapId:(m:unknown)=>m===w.map.id,phaseId:(m:unknown)=>m===w.phaseId};
 const pendingPurchase=(v:unknown)=>exact(v,{...scope,catalogId:id},{quantity:positive})||exact(v,{...scope,resource:oneOf('ore')},{quantity:positive});
 if(!exact(t,Object.fromEntries(['id','kind','targetCell','startedGameMs','dueGameMs','route','segment','segmentStart','segmentProgress','totalDistance','travelled','speedCellsPerGameSecond'].map(k=>[k,()=>true])),{then:v=>exact(v,{kind:oneOf('train','mine'),actionId:id,stationCell:c=>isCell(c,w.map.width,w.map.height)&&isWalkable(w.map,c as Cell),durationGameMs:d=>positive(d)&&(d as number)%50===0,mapId:m=>m===w.map.id,phaseId:m=>m===w.phaseId,escrow:resources,output:taskOutput}),work:safeObject,purchase:pendingPurchase,sale:v=>exact(v,scope,{quantity:positive})})||!id(t.id)||!isCell(t.targetCell,w.map.width,w.map.height)||!isWalkable(w.map,t.targetCell)||!nat(t.startedGameMs)||!nat(t.dueGameMs)||t.startedGameMs>w.gameMs||!array(v=>isCell(v,w.map.width,w.map.height))(t.route)||t.route.length<1||t.route.some(c=>!isWalkable(w.map,c))||t.route.some((c,i)=>i>0&&Math.abs(c.x-t.route[i-1]!.x)+Math.abs(c.y-t.route[i-1]!.y)!==1)||!sameCell(t.route[t.route.length-1]!,t.targetCell)||!integer(0,t.route.length-1)(t.segment)||!finite(0,1)(t.segmentProgress)||t.segmentProgress===1||!finite(0)(t.totalDistance)||t.totalDistance<=0||!finite(0,t.totalDistance)(t.travelled)||!isPosition(t.segmentStart,w.map.width,w.map.height)||!finite(1,3)(t.speedCellsPerGameSecond))fail();
 const near=(a:number,b:number)=>Math.abs(a-b)<1e-7;const end={x:t.route[t.segment]!.x+.5,y:t.route[t.segment]!.y+.5},first=t.totalDistance-(t.route.length-1),length=t.segment===0?first:1,dx=end.x-t.segmentStart.x,dy=end.y-t.segmentStart.y,completed=t.segment===0?0:first+t.segment-1;
 if(first<=0||first>1+1e-7||!(near(dx,0)||near(dy,0))||!near(Math.abs(dx)+Math.abs(dy),length)||!isWalkable(w.map,{x:Math.floor(t.segmentStart.x),y:Math.floor(t.segmentStart.y)})||t.segment>0&&(!near(t.segmentStart.x,t.route[t.segment-1]!.x+.5)||!near(t.segmentStart.y,t.route[t.segment-1]!.y+.5))||!p.position||!near(p.position.x,t.segmentStart.x+dx*t.segmentProgress)||!near(p.position.y,t.segmentStart.y+dy*t.segmentProgress)||!near(t.travelled,completed+length*t.segmentProgress)||!near(t.travelled,(w.gameMs-t.startedGameMs)/1000*t.speedCellsPerGameSecond)||t.dueGameMs!==t.startedGameMs+Math.ceil(t.totalDistance/t.speedCellsPerGameSecond*1000/50)*50||t.startedGameMs%50!==0||t.dueGameMs%50!==0)fail();
 if((t.purchase||t.sale)&&(t.then||t.work)||t.purchase&&t.sale)fail();
 if(t.work!==undefined){
  const work=t.work;
  checkFiniteTask(w,work,fail);
  if(t.then||work.id!==t.id||work.startedGameMs!==t.startedGameMs||!oneOf('build','upgrade','fortify','dismantle','repair')(work.kind)||!work.targetCell||!isStructureWorkCell(t.targetCell,work.targetCell))fail();
 }
 }else checkFiniteTask(w,t,fail);
 }
}
function checkFiniteTask(w:WorldState,t:FiniteTask,fail:()=>never):void {
 if(!keys(t,['id','kind','targetCell','targetId','startedGameMs','dueGameMs','mapId','phaseId','escrow','reservations','output'],['tower','fort'])||!oneOf('train','mine','build','upgrade','fortify','dismantle','repair','revive','heal')(t.kind)||!id(t.id)||!nullable(v=>isCell(v,w.map.width,w.map.height))(t.targetCell)||!nullable(id)(t.targetId)||!nat(t.startedGameMs)||!nat(t.dueGameMs)||t.dueGameMs<=t.startedGameMs||t.startedGameMs>w.gameMs||t.startedGameMs%50!==0||t.dueGameMs%50!==0||t.mapId!==w.map.id||t.phaseId!==w.phaseId||!resources(t.escrow)||!array(id)(t.reservations)||new Set(t.reservations).size!==t.reservations.length||!taskOutput(t.output)||t.fort!==undefined&&(!exact(t.fort,{kind:oneOf('barricade','sentry')})||t.kind!=='fortify')||t.kind==='fortify'&&t.fort===undefined)fail();
 if(t.kind==='dismantle'&&(!t.targetCell||!t.targetId||w.phase!=='preparation'||t.reservations.length!==1||t.escrow.coins||t.escrow.ore||t.escrow.medkits))fail();
 if(t.tower!==undefined&&(!exact(t.tower,{kind:oneOf('frost','fire','machinegun','spikes','trap','watchtower','ballista','mortar','arc','beacon'),expectedLevel:v=>v===null||integer(1,3)(v),targetLevel:positive})||(t.kind!=='build'&&t.kind!=='upgrade')||t.kind==='build'&&(t.tower.expectedLevel!==null||t.tower.targetLevel!==1||w.map.kind!=='td'||!t.targetCell||t.targetId!==null)||t.kind==='upgrade'&&(t.tower.expectedLevel===null||t.tower.targetLevel!==t.tower.expectedLevel+1||w.map.kind!=='td'||!t.targetCell||!t.targetId)))fail();
}
/** Reservation invariants (owner task and player, unique ids, cells and targets, tower task reservations), shared the same way. */
export function checkReservations(w:WorldState,fail:()=>never):void {
 const tasks=new Map<string,{playerId:string;task:FiniteTask}>();
 for(const p of w.players){
  const task=finiteWorkOf(p.task);if(!task)continue;
  if(tasks.has(task.id))fail();
  tasks.set(task.id,{playerId:p.id,task});
 }
 const reservationIds=new Map<string,WorldState['reservations'][number]>();
 for(const r of w.reservations){const owner=tasks.get(r.taskId);if(!keys(r,['id','taskId','playerId','mapId','cell','targetId'])||!id(r.id)||reservationIds.has(r.id)||!owner||owner.playerId!==r.playerId||r.mapId!==w.map.id||!nullable(v=>isCell(v,w.map.width,w.map.height))(r.cell)||!nullable(id)(r.targetId)||!owner.task.reservations.includes(r.id))fail();reservationIds.set(r.id,r);}
 for(const {playerId,task} of tasks.values())if(task.reservations.some(id=>{const r=reservationIds.get(id);return !r||r.taskId!==task.id||r.playerId!==playerId;}))fail();
 if(new Set(w.reservations.filter(r=>r.cell).map(r=>r.mapId+':'+r.cell!.x+','+r.cell!.y)).size!==w.reservations.filter(r=>r.cell).length||new Set(w.reservations.filter(r=>r.targetId).map(r=>r.targetId)).size!==w.reservations.filter(r=>r.targetId).length)fail();
 for(const {task} of tasks.values())if(task.kind==='dismantle'){
  const reservation=reservationIds.get(task.reservations[0]!);
  if(!reservation||reservation.cell!==null||reservation.targetId!==task.targetId)fail();
 }
 for(const {playerId,task:t} of tasks.values()){if(!t.tower)continue;const rs=t.reservations.map(reservationId=>reservationIds.get(reservationId));if(t.kind==='build'){const r=rs[0];if(t.tower.expectedLevel!==null||t.tower.targetLevel!==1||rs.length!==1||!t.targetCell||t.targetId!==null||!towerCellAllowed(w.map,t.tower.kind,t.targetCell!)||!r?.cell||!sameCell(r.cell,t.targetCell)||r.targetId!==null||w.towers.some(x=>sameCell(x.cell,t.targetCell!)))fail();}else if(t.kind==='upgrade'){const tower=w.towers.find(x=>x.id===t.targetId),cellReservation=t.targetCell?rs.filter(r=>r?.cell&&sameCell(r.cell,t.targetCell!)):[],targetReservation=rs.filter(r=>r?.targetId===t.targetId&&r.cell===null);if(!tower||!t.targetCell||t.tower.kind!==tower.kind||t.tower.expectedLevel!==tower.level||t.tower.targetLevel!==tower.level+1||t.tower.targetLevel>3||!sameCell(tower.cell,t.targetCell)||rs.length!==2||cellReservation.length!==1||cellReservation[0]!.targetId!==null||targetReservation.length!==1||rs.some(r=>!r||r.playerId!==playerId||r.mapId!==w.map.id))fail();}else fail();}
}
function validateHDMonsterRoutes(w:WorldState,fail:()=>never):void {
 const routes=w.hdMonsterRoutes;
 if(routes===undefined)return;
 if(w.phase!=='hero-defense')fail();
 const wallColumn=homeLayout(w.map).wallColumn;
 const exteriorCell=(v:unknown)=>isCell(v,w.map.width,w.map.height)&&v.x>wallColumn&&isWalkable(w.map,v);
 const waypoint=(v:unknown)=>isCell(v,w.map.width,w.map.height)&&v.x>=wallColumn&&isWalkable(w.map,v);
 if(!array(v=>exact(v,{enemyId:id,assignments:nat,coins:nat},{
  target:v=>exact(v,{kind:oneOf('wall','breach'),wallId:id}),waypoint,detour:array(exteriorCell,w.map.height*w.map.width),
 }),250)(routes))fail();
 const enemies=new Set(w.enemies.filter(e=>e.hp>0).map(e=>e.id)),seen=new Set<string>(),walls=new Set(w.walls.map(s=>s.id));
 for(const route of routes){
  if(!enemies.has(route.enemyId)||seen.has(route.enemyId)||route.target&&!walls.has(route.target.wallId))fail();
  if(route.detour&&(route.target?.kind!=='wall'||!route.waypoint||route.detour.length===0))fail();
  if(route.detour?.some((cell,i)=>{
   const previous=i===0?route.waypoint!:route.detour![i-1]!;
   return Math.abs(cell.x-previous.x)+Math.abs(cell.y-previous.y)!==1;
  }))fail();
  seen.add(route.enemyId);
 }
}
function validateWorldShape(w:WorldState,config?:GameConfig):void {
 const fail=()=>{throw new Error('INVALID_WORLD');};
 if(w.wipeEpoch!==undefined&&(typeof w.wipeEpoch!=='string'||w.wipeEpoch.length>64))fail();
 if(w.waveContributions!==undefined&&!waveContributionsRule(w.waveContributions)||w.settledLeaderboard!==undefined&&(!isWaveLeaderboard(w.settledLeaderboard)||new Set(w.settledLeaderboard.pages.map(p=>p.key)).size!==w.settledLeaderboard.pages.length||w.settledLeaderboard.pages[0]?.key!=='td-damage'||w.settledLeaderboard.pages.length!==1&&w.settledLeaderboard.pages.length!==4))fail();
 if(!safeObject(w,0,tdWorldArrayLimit)||!keys(w,['stateVersion','worldFormat','gameMs','lastObservedWallMs','speed','testMode','adminPaused','activityBypass','runId','waveId','phaseId','wave','phase','phaseStartedGameMs','phaseDueGameMs','map','homeMap','players','items','starterGrants','walls','core','enemies','towers','forts','bags','stats','difficulty','events','recentWaves','rngState','counters','remainderCursor','teamReserve','reservations','enemySchedule','leaks','hospitalDurationWallMs'],['waveContributions','settledLeaderboard','lastTDSemanticFingerprint','tdRuntime','tdBaseline','tdOutcome','hdKillEventIds','threatLock','pendingDifficulty','pendingShots','hdMonsterRoutes','wipeEpoch','progressionEpoch','hdEffects'],tdWorldArrayLimit)||w.stateVersion!==1||w.worldFormat!==2||!nat(w.gameMs)||w.gameMs%50!==0||!nat(w.lastObservedWallMs)||!oneOf(1,2,5)(w.speed)||!bool(w.testMode)||!bool(w.adminPaused)||!bool(w.activityBypass)||w.activityBypass&&!w.testMode||![w.runId,w.phaseId,w.waveId].every(id)||!positive(w.wave)||!oneOf('preparation','td-build','td-assault','hero-defense')(w.phase)||!nat(w.phaseStartedGameMs)||w.phaseStartedGameMs>w.gameMs||!nullable(nat)(w.phaseDueGameMs)||w.phaseDueGameMs!==null&&w.phaseDueGameMs<w.phaseStartedGameMs||(['td-assault','hero-defense'].includes(w.phase)&&w.phaseDueGameMs!==null)||!integer(1,4294967295)(w.rngState)||!nat(w.remainderCursor)||!nat(w.teamReserve)||!positive(w.hospitalDurationWallMs)||w.lastTDSemanticFingerprint!==undefined&&!id(w.lastTDSemanticFingerprint)||w.hdKillEventIds!==undefined&&(!array(id,250)(w.hdKillEventIds)||new Set(w.hdKillEventIds).size!==w.hdKillEventIds.length)||w.pendingDifficulty!==undefined&&!isDifficultyPatch(w.pendingDifficulty)||w.progressionEpoch!==undefined&&w.progressionEpoch!==RUN_LEGACY_EPOCH||!exact(w.counters,{},Object.fromEntries(Object.keys(w.counters).map(k=>[k,nat]))))fail();
 validateMap(w.map);validateMap(w.homeMap);if(w.homeMap.generatorVersion!==2)fail();if(w.homeMap.kind==='td'||config&&![config.maps,campDimensions(config)].some(size=>size.width===w.homeMap.width&&size.height===w.homeMap.height))fail();
 if(w.map.kind==='td'){if(config&&(config.maps.width!==w.map.width||config.maps.height!==w.map.height))fail();}
 else if(w.homeMap.width!==w.map.width||w.homeMap.height!==w.map.height)fail();
 if((w.phase==='td-build'||w.phase==='td-assault')!==(w.map.kind==='td')||(w.map.kind!=='td'&&w.map.id!==w.homeMap.id))fail();
 if(!Array.isArray(w.players)||!Array.isArray(w.items)||!Array.isArray(w.starterGrants)||!Array.isArray(w.reservations))fail();
 const allTasks=w.players.flatMap(p=>p.task?[p.task.id]:[]);if(new Set(allTasks).size!==allTasks.length)fail();const ids=new Set(w.players.map(p=>p.id)),items=new Set(w.items.map(i=>i.id));if(ids.size!==w.players.length||items.size!==w.items.length||w.players.filter(p=>p.joined).length>(config?.limits.maxJoined??10)||Object.keys(w.stats.rewards).some(id=>!ids.has(id))||w.tdBaseline&&Object.keys(w.tdBaseline.sourceStats.rewards).some(id=>!ids.has(id)))fail();
 if(w.waveContributions){const contributorBuckets=[w.waveContributions.tdDamage,w.waveContributions.hdDamage,w.waveContributions.hdTaken,w.waveContributions.hdHealing,w.waveContributions.hdKills??{},w.waveContributions.actions??{}];if(contributorBuckets.some(bucket=>Object.keys(bucket).some(playerId=>!ids.has(playerId))))fail();}
 const validAttackCell=(v:unknown)=>isCell(v,w.map.width,w.map.height);
 const pastGameMs=(v:unknown)=>nat(v)&&(v as number)<=w.gameMs;
 for(const p of w.players){
 if(!exact(p,Object.fromEntries(['id','name','level','xp','skills','hp','maxHp','role','resources','joined','deployed','manualPassive','lastEngagementWallMs','position','anchor','defenseAnchor','motionEpoch','task','lifeState','recoveryReady','bleedDueGameMs','hospitalAdmissionWallMs','hospitalUntilWallMs','eligibleWaveId','excludedWaveId','deployedMapId','unlocks','achievements','reviveCountThisWave','cooldowns'].map(k=>[k,()=>true])),{manualPassiveSinceWallMs:nat,hospitalTrainingWallMs:nat,talents:v=>exact(v,{taken:x=>array(id,64)(x)&&new Set(x as string[]).size===(x as string[]).length,respecs:nat}),miracleWaveId:id,commandQueue:v=>isPlayerCommandQueue(v,w.map.width,w.map.height),leavePending:oneOf(true),attackIntent:v=>exact(v,{targetId:id,phaseId:id,anchor:validAttackCell},{ordered:oneOf(true),lostSinceGameMs:pastGameMs,lastInRangeGameMs:pastGameMs,waypoint:validAttackCell}),defensePositionOrderPhaseId:id,campOrder:v=>exact(v,{type:oneOf('mine')})||exact(v,{type:oneOf('train'),skill:oneOf('shooting','endurance','medicine')}),repairOrder:v=>exact(v,{target:oneOf('walls','all')}),pickupOrder:v=>exact(v,{bagId:id,phaseId:x=>x===w.phaseId,taskId:x=>p.task?.kind==='move'&&x===p.task.id&&id(x)&&p.task.id.startsWith('rescue_')&&w.phase==='hero-defense'}),towerOrder:v=>exact(v,{towerId:id,phaseId:x=>x===w.phaseId,taskId:id})&&w.towers.some(t=>t.id===(v as {towerId:string}).towerId&&t.kind==='watchtower'),pickupNotice:string(512),buildOrder:v=>exact(v,{command:oneOf('build-tower','build-fort','upgrade-tower'),cells:array(c=>isCell(c,w.map.width,w.map.height),64),mapId:id,total:integer(1,64)},{kind:oneOf('frost','fire','machinegun','spikes','trap','watchtower','barricade','sentry')})&&((v as {command:string}).command==='upgrade-tower')===!Object.hasOwn(v as object,'kind'),selfHealOrder:oneOf(true),medicalOrder:v=>exact(v,{kind:oneOf('revive','heal'),targetId:id,phaseId:id}),skillWork:v=>exact(v,{}, {shooting:nat,endurance:nat,medicine:nat,construction:nat}),miningWork:nat,speedup:v=>exact(v,{eligible:bool,contributed:bool,day:nat,usedMs:nat}),synthetic:bool,syntheticActorId:v=>string(64)(v),victories:v=>exact(v,{runId:id,count:positive,lastWaveId:id}),feats:v=>exact(v,{},{victories:nat,revives:nat,revived:nat,towers:nat,bestWave:nat,species:x=>array(oneOf(...ENEMY_KINDS),64)(x)&&new Set(x as string[]).size===(x as string[]).length}),title:v=>typeof v==='string'&&p.achievements.includes(v)&&achievementTier(v)?.tier.title!=null,consumables:v=>safeObject(v)&&exact(v,{},Object.fromEntries(Object.keys(v as object).map(k=>[k,nat])))&&Object.keys(v as object).every(k=>!Object.hasOwn(RESOURCE_CHARGES,k)&&(!config||config.gear.items.some(g=>g.id===k&&g.category==='consumable')))})||!id(p.id)||!p.id.startsWith('p_')||!string(64)(p.name)||!integer(1,20)(p.level)||!nat(p.xp)||!finite()(p.hp)||!finite(1)(p.maxHp)||p.hp>p.maxHp||!oneOf('defense','attack','medic')(p.role)||!nat(p.motionEpoch)||!nat(p.lastEngagementWallMs)||!bool(p.joined)||!bool(p.deployed)||!bool(p.manualPassive)||!oneOf('alive','wounded','hospitalized')(p.lifeState)||!bool(p.recoveryReady)||![p.bleedDueGameMs,p.hospitalAdmissionWallMs,p.hospitalUntilWallMs].every(nullable(nat))||![p.eligibleWaveId,p.excludedWaveId,p.deployedMapId].every(nullable(id))||!array(id,100)(p.unlocks)||!array(id,100)(p.achievements)||!nat(p.reviveCountThisWave)||!exact(p.skills,{shooting:integer(0,20),endurance:integer(0,20),medicine:integer(0,20)},{construction:integer(0,20)})||!resources(p.resources)||!exact(p.cooldowns,{},Object.fromEntries(Object.keys(p.cooldowns).map(k=>[k,nat]))))fail();
 if(p.deployed&&(!p.joined||p.lifeState==='hospitalized'||p.deployedMapId!==w.map.id||p.excludedWaveId===w.waveId||!p.position)||!p.deployed&&(p.position!==null||p.task!==null||p.deployedMapId!==null))fail();
 if(p.hospitalTrainingWallMs!==undefined&&p.lifeState!=='hospitalized')fail();
 if((p.leavePending||p.commandQueue)&&!p.joined)fail();
 if(p.selfHealOrder&&(!p.joined||p.lifeState!=='alive'))fail();
 if(p.lifeState==='alive'&&(p.hp<=0||p.bleedDueGameMs!==null||p.hospitalUntilWallMs!==null||p.hospitalAdmissionWallMs!==null||p.recoveryReady)||p.lifeState==='wounded'&&(p.hp!==0||p.bleedDueGameMs===null||p.hospitalUntilWallMs!==null||p.hospitalAdmissionWallMs!==null||p.task!==null||p.recoveryReady)||p.lifeState==='hospitalized'&&(p.hp!==0||p.deployed||p.bleedDueGameMs!==null||p.hospitalAdmissionWallMs===null||p.hospitalUntilWallMs===null||p.hospitalUntilWallMs<p.hospitalAdmissionWallMs||p.recoveryReady&&hospitalRemainingWallMs(p,w.lastObservedWallMs)!==0))fail();
 if(p.anchor!==null&&!isWalkable(w.map,p.anchor)||p.defenseAnchor!==null&&!isWalkable(w.homeMap,p.defenseAnchor)||p.position!==null&&(!isPosition(p.position,w.map.width,w.map.height)||!isWalkable(w.map,{x:Math.floor(p.position.x),y:Math.floor(p.position.y)})))fail();
 checkPlayerTask(w,p,fail);
 }
 const bagIds=new Set(w.bags.map(b=>b.id));for(const i of w.items){if(!keys(i,['id','ownerId','catalogId','condition','starter','location'])||!id(i.id)||!ids.has(i.ownerId)||!id(i.catalogId)||config&&!config.gear.items.some(g=>g.id===i.catalogId)||!finite(0,100)(i.condition)||!bool(i.starter)||i.starter&&!STARTER_WEAPONS.some(kind=>kind===i.catalogId)||!isItemLocation(i.location))fail();const l=i.location;if('playerId' in l&&(l.playerId!==i.ownerId||!ids.has(l.playerId))||l.kind==='rescued'&&(!ids.has(l.carrierId)||!w.players.some(p=>p.id===l.carrierId&&p.deployed&&p.lifeState!=='hospitalized'))||l.kind==='bag'&&!w.bags.some(b=>b.id===l.bagId&&b.ownerId===i.ownerId&&b.battleId===l.battleId))fail();}
 if(new Set(w.items.filter(i=>i.location.kind==='equipped').map(i=>i.ownerId+':'+(i.location as {slot:string}).slot)).size!==w.items.filter(i=>i.location.kind==='equipped').length)fail();
 // Starter grants and items are matched through maps keyed by item id (both unique by now): linear, not items × grants (8.3a D7).
 const grants=new Set(w.starterGrants.map(g=>g.eventId)),grantByItem=new Map(w.starterGrants.map(g=>[g.itemId,g])),itemById=new Map(w.items.map(i=>[i.id,i]));if(grants.size!==w.starterGrants.length||grantByItem.size!==w.starterGrants.length||w.items.some(i=>i.starter&&grantByItem.get(i.id)?.playerId!==i.ownerId))fail();for(const g of w.starterGrants){const item=itemById.get(g.itemId);if(!keys(g,['eventId','playerId','itemId'])||!id(g.eventId)||!item||item.ownerId!==g.playerId||!item.starter)fail();}
 for(const b of w.bags)if(!keys(b,['id','ownerId','ownerName','cell','battleId'])||!id(b.id)||!ids.has(b.ownerId)||!string(64)(b.ownerName)||!isWalkable(w.map,b.cell)||!id(b.battleId)||w.phase!=='hero-defense')fail();if(bagIds.size!==w.bags.length)fail();
 checkReservations(w,fail);
 if(w.pendingShots!==undefined&&(!['td-assault','hero-defense'].includes(w.phase)||!array(pendingShotRule,MAX_PENDING_SHOTS)(w.pendingShots)||w.pendingShots.some(shot=>shot.firedGameMs%50!==0||shot.firedGameMs<w.phaseStartedGameMs||shot.firedGameMs>w.gameMs||shot.impactGameMs%50!==0||shot.impactGameMs<=w.gameMs||shot.impactGameMs>shot.firedGameMs+(shot.blastAt?BLAST_ECHO_DELAY_GAME_MS:MAX_SHOT_DELAY_GAME_MS)||(shot.targetIds.length===0)!==(shot.blastAt!==undefined)||(shot.blastAt!==undefined&&(shot.impactGameMs!==shot.firedGameMs+BLAST_ECHO_DELAY_GAME_MS||shot.style!=='mortar'||(shot.towerLevel??0)<3||shot.primaryId!==undefined))||(shot.primaryId!==undefined&&!shot.targetIds.includes(shot.primaryId))||(shot.aimAt!==undefined&&(shot.style!=='mortar'||shot.towerLevel!==3||shot.primaryId===undefined))||new Set(shot.targetIds).size!==shot.targetIds.length||(w.phase==='td-assault')!==(shot.towerLevel!==undefined))))fail();
 if(w.pendingShots?.some(shot=>shot.practiceGameMs!==undefined&&(w.phase!=='hero-defense'||shot.style==='sentry')||(shot.style==='railgun')!==(shot.beam!==undefined)||shot.beam&&(!['td-assault','hero-defense'].includes(w.phase)||!isPosition(shot.beam.origin,w.map.width,w.map.height)||!isMapPoint(shot.beam.end,w.map.width,w.map.height)||!onMapEdge(shot.beam.end,w.map))))fail();
 const snapshot={schemaVersion:1,sessionEpoch:'validation',seq:1,serverWallMs:w.lastObservedWallMs,gameMs:w.gameMs,fixedStepMs:50,speed:w.speed,paused:false,pauseReasons:[],testMode:w.testMode,run:{id:w.runId,wave:w.wave,waveId:w.waveId,phase:w.phase,phaseId:w.phaseId,phaseRemainingGameMs:w.phaseDueGameMs===null?null:Math.max(0,w.phaseDueGameMs-w.gameMs),phaseElapsedGameMs:w.gameMs-w.phaseStartedGameMs,leaksPending:w.leaks.length,...(w.tdOutcome?{tdOutcome:w.tdOutcome}:{})},map:w.map,walls:w.walls,core:w.core,players:[],enemies:w.enemies,towers:w.towers,forts:w.forts,bags:[],difficulty:w.difficulty,stats:w.stats,events:w.events,recentWaves:w.recentWaves,...(w.settledLeaderboard&&w.phase==='preparation'&&w.phaseId===w.settledLeaderboard.phaseId?{leaderboard:w.settledLeaderboard}:{}),catalogs:config?.catalogs??{shop:[],towers:[],weapons:[],forts:[],actions:[],coordinateAlphabet:'АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ'}};
 if(!isPublicSnapshot(snapshot))fail();if(!Array.isArray(w.walls)||w.walls.length>64||new Set(w.walls.map(x=>x.id)).size!==w.walls.length||!w.walls.every(x=>exact(x,{id,mapId:id,cell:v=>isCell(v,w.homeMap.width,w.homeMap.height),hp:finite(),maxHp:finite(1)})&&x.hp<=x.maxHp&&x.mapId===w.homeMap.id&&isWalkable(w.homeMap,x.cell)&&x.cell.x===homeLayout(w.homeMap).wallColumn)||!isWalkable(w.homeMap,w.core.cell)||!sameCell(w.core.cell,coreCellOf(w.homeMap))||w.core.mapId!==w.homeMap.id||w.forts.some(f=>f.mapId!==w.homeMap.id||!ids.has(f.ownerId)||!fortStaticOk(w.homeMap,f.cell))||w.towers.length>MAX_PUBLIC_TOWERS||w.towers.some(t=>!ids.has(t.ownerId)||!towerCellAllowed(w.map,t.kind,t.cell))||w.enemies.length>(config?.limits.maxEnemies??250))fail();
 const occupied=w.towers.filter(t=>t.occupantId!==undefined);if(occupied.some(t=>t.kind!=='watchtower'||!w.players.some(p=>p.id===t.occupantId&&p.joined))||new Set(occupied.map(t=>t.occupantId)).size!==occupied.length)fail();
 validateHDMonsterRoutes(w,fail);
 if(w.hdEffects!==undefined&&(w.phase!=='hero-defense'||!array(x=>exact(x,{enemyId:id,kind:oneOf('slow','poison','burn'),sourceId:id,magnitude:finite(Number.MIN_VALUE),createdGameMs:nat,expiresGameMs:positive}),MAX_HD_EFFECTS)(w.hdEffects)||w.hdEffects.some(f=>f.createdGameMs>w.gameMs||f.expiresGameMs<=f.createdGameMs)))fail();
 if(!array(v=>exact(v,{id,kind:oneOf(...ENEMY_KINDS),routeId:id,dueGameMs:nat,outcome:oneOf('scheduled','active','killed','leaked','admin-resolved')}),250)(w.enemySchedule)||new Set(w.enemySchedule.map(e=>e.id)).size!==w.enemySchedule.length)fail();validateTDRuntime(w,config,fail);validateThreatLock(w,fail);
 if(w.tdBaseline!==undefined){const b=w.tdBaseline,r=w.tdRuntime;if(!exact(b,{eventId:id,runId:id,waveId:id,mapId:id,scheduleIdentity:id,terminalOutcomes:v=>array(x=>exact(x,{id,status:oneOf('killed','leaked','admin-resolved')}),250)(v),sourceStats:v=>exact(v,{tdKilled:nat,tdLeaked:nat,hdKilled:nat,adminResolved:nat,damage:finite(),healing:finite(),revives:nat,gearReturned:nat,gearLost:nat,rewards:v=>record(nat,2500)(v),teamReserve:nat}),sourceReserve:nat,remainderCursor:integer(0,2519)})||!r||b.runId!==w.runId||b.waveId!==w.waveId||b.mapId!==w.map.id||b.scheduleIdentity!==r.scheduleIdentity||new Set(b.terminalOutcomes.map(x=>x.id)).size!==b.terminalOutcomes.length||b.terminalOutcomes.some(x=>!w.enemySchedule.some(e=>e.id===x.id&&e.outcome===x.status)))fail();}
 if(w.tdOutcome!==undefined){const o=w.tdOutcome;if(!exact(o,{transitionId:id,sourceMapId:id,destinationMapId:id,killed:nat,leaked:nat,adminResolved:nat,total:nat,transferred:nat,empty:bool,pendingHDResolution:bool})||w.phase!=='hero-defense'||o.total!==o.killed+o.leaked+o.adminResolved||o.transferred!==o.leaked||o.empty!==(o.transferred===0)||!o.pendingHDResolution)fail();}
 if(!array(isEnemyView,250)(w.leaks))fail();
 if(w.tdRuntime!==undefined){if(w.enemySchedule.some(s=>s.outcome==='active'&&!w.enemies.some(e=>e.id===s.id&&e.kind===s.kind&&e.routeId===s.routeId)||s.outcome==='leaked'&&!w.leaks.some(e=>e.id===s.id&&e.kind===s.kind&&e.routeId===s.routeId)||s.outcome!=='active'&&w.enemies.some(e=>e.id===s.id))||w.enemies.some(e=>!w.enemySchedule.some(s=>s.id===e.id&&s.outcome==='active'&&s.kind===e.kind&&s.routeId===e.routeId))||w.leaks.some(e=>!w.enemySchedule.some(s=>s.id===e.id&&s.outcome==='leaked'&&s.kind===e.kind&&s.routeId===e.routeId))||new Set(w.leaks.map(e=>e.id)).size!==w.leaks.length)fail();}
 else if(w.enemySchedule.some(s=>s.outcome==='active'&&!w.enemies.some(e=>e.id===s.id)||s.outcome==='leaked'&&!w.leaks.some(e=>e.id===s.id))||w.phase!=='hero-defense'&&w.leaks.some(e=>!w.enemySchedule.some(s=>s.id===e.id&&s.outcome==='leaked'))||new Set(w.leaks.map(e=>e.id)).size!==w.leaks.length)fail();
}

