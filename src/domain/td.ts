import { createHash } from 'node:crypto';
import type { Cell, EnemyKind, EnemyView, PlayerCommand, PublicEvent, Resources, ShotAnimation, TowerKind, TowerView } from '../shared/contracts.js';
import { WATCHTOWER_DAMAGE_FACTOR, isMeleeWeapon } from '../shared/contracts.js';
import { formatCoordinate } from '../shared/coordinates.js';
import { costText } from '../application/russian-presentation.js';
import { builtinDecision } from '../application/builtin-decision.js';
import type { Decision } from '../application/commands.js';
import {TRAP_SNARE,weaponPenetration,type GameConfig} from './config.js';
import { MAX_PUBLIC_TOWERS, finiteWorkOf, pushEvent } from './state.js';
import { isRoadTowerKind, towerBuildCellAllowed, towerCellCapacity } from '../shared/tower-cells.js';
import {BLAST_ECHO_DELAY_GAME_MS,launchShot,resolveShots,type PendingShot} from './pending-shots.js';
import {summarizeTDEffects} from './td-effects.js';
import type { FiniteTask, PlayerRecord, TDEnemyEffect, TDRuntime, WorldState } from './state.js';
import { distance, isWalkable, sameCell, structureWorkCells } from './map.js';
import { cancelExclusiveTask, replaceExclusiveTask, taskEscrow } from './tasks.js';
import { inStructureWorkReach, planMoveToNearest, startStructureWork } from './movement.js';
import { equippedWeapon } from './economy.js';
import { rawWeaponDamage } from './progression.js';
import {awardEnemyDown,awardTowerBuilt} from './achievements.js';
import { heroDamage, selectWeaponTargets } from './hero.js';
import { aimRailgun, railgunTargets } from './railgun.js';
import { weaponShotStyle } from '../shared/shot-animation.js';
import { structureDuration } from './construction.js';
import { tdScheduleIdentity } from './td-schedule.js';
import {recordAction,recordTDDamage} from './wave-leaderboards.js';
import { cheapestEnemyKind, currentThreatLock, isActive, exactBudgetFeasibility, mixWeight, threatBudgetFor, unlockedEnemies } from './difficulty.js';
import { applyHit, createEnemy, deathEffects, hitRoll, invalidateTowerSuppression, isBleedImmune, isFlying, stepEnemyAbilities, towerAura, towerSuppression, tryRebirth } from './enemy-abilities.js';
import { forcedKinds, insertForced, shareCapped, themeBoost, waveTheme } from './wave-plan.js';
import { blueprintPrice, sapperFactor, weaponTalentFactor } from './talent-effects.js';
import { towerUpgradeCostFor } from './mastery.js';

const kept=' Прежняя задача и ресурсы сохранены.';
const idHash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0,24);
const resource=(r:Resources)=>({coins:r.coins,ore:r.ore,medkits:r.medkits});
const towerDef=(kind:TowerKind,c:GameConfig)=>c.catalogs.towers.find(t=>t.kind===kind);
const levelDef=(kind:TowerKind,level:number,c:GameConfig)=>towerDef(kind,c)?.levels[level-1];
function nextUpgrade(kind:TowerKind,level:number,c:GameConfig):TowerView['nextUpgrade'] {
 const next=levelDef(kind,level,c);return next?.upgradeCost&&next.upgradeDurationGameMs!==null?{level:level+1,cost:resource(next.upgradeCost),durationGameMs:next.upgradeDurationGameMs,available:true,unavailableCode:null}:null;
}
export function towerFrom(kind:TowerKind,level:number,id:string,ownerId:string,cell:Cell,c:GameConfig):TowerView {
 const def=levelDef(kind,level,c);if(!def)throw new Error('INVALID_TOWER_CATALOG');
 return {id,ownerId,kind,cell:{...cell},level,range:def.rangeCells,damage:def.damage,intervalGameMs:def.intervalGameMs,constructionRemainingGameMs:null,upgradeRemainingGameMs:null,effects:structuredClone(def.effects),nextUpgrade:nextUpgrade(kind,level,c)};
}
function seededOrder<T extends string>(values:T[],seed:string):T[] {
 const rank=(value:T)=>createHash('sha256').update(seed+':'+value).digest('hex');return [...values].sort((a,b)=>rank(a)<rank(b)?-1:rank(a)>rank(b)?1:0);
}
// Equal weights keep the exact pre-4.3 hash order; otherwise exponential keys -ln(1-u)/weight rank the same hashes.
function weightedSeededOrder<T extends string>(values:T[],weights:ReadonlyMap<string,number>,seed:string):T[] {
 const weight=(value:T)=>weights.get(value)??1;if(values.every(value=>weight(value)===weight(values[0]!)))return seededOrder(values,seed);
 const ranked=values.map(value=>{const hex=createHash('sha256').update(seed+':'+value).digest('hex'),u=parseInt(hex.slice(0,13),16)/2**52;return {value,hex,key:-Math.log(1-u)/weight(value)};});
 return ranked.sort((a,b)=>a.key-b.key||(a.hex<b.hex?-1:a.hex>b.hex?1:0)||(a.value<b.value?-1:a.value>b.value?1:0)).map(x=>x.value);
}
export function createTDRuntime(w:WorldState,c:GameConfig):TDRuntime {
 if(w.map.kind!=='td'||!w.map.routes.length)throw new Error('INVALID_TD_MAP');
 const kinds=unlockedEnemies(w.wave,c),cap=Math.min(c.limits.maxEnemies,250),budget=threatBudgetFor(w,c),cheapest=cheapestEnemyKind(kinds),coefficients=currentThreatLock(w)?.coefficients??c.difficulty;
 const theme=waveTheme(w,c,kinds),weights=new Map(kinds.map(k=>[k.kind,mixWeight(k,w.wave,cheapest,coefficients)*themeBoost(k,theme)]));
 const feasible=exactBudgetFeasibility(kinds,budget,cap),forced=forcedKinds(w.wave,budget,cap,c),byKind=new Map(c.combat.enemies.map(e=>[e.kind,e]));
 const forcedCost=forced.reduce((sum,kind)=>sum+byKind.get(kind)!.threatCost,0);
 if(!Number.isSafeInteger(budget)||budget<1||cap<1||!feasible(budget-forcedCost,cap-forced.length))throw new Error('TD_SCHEDULE_INFEASIBLE');
 const seed=JSON.stringify([w.runId,w.waveId,w.map.id,w.map.seed,w.wave,budget,c.combat.spawnIntervalGameMs]);
 let remaining=budget-forcedCost;const chosen:EnemyKind[]=[],counts=new Map<EnemyKind,number>();
 while(remaining>0){
  const open=kinds.filter(k=>k.threatCost<=remaining&&!shareCapped(k,counts.get(k.kind)??0,budget)).map(k=>k.kind),order=weightedSeededOrder(open,weights,seed+':'+chosen.length+':'+remaining);
  const next=order.find(kind=>{const cost=byKind.get(kind)!.threatCost;return feasible(remaining-cost,cap-forced.length-chosen.length-1);});
  if(!next)throw new Error('TD_SCHEDULE_INFEASIBLE');
  chosen.push(next);counts.set(next,(counts.get(next)??0)+1);remaining-=byKind.get(next)!.threatCost;
  if(chosen.length+forced.length>cap)throw new Error('TD_SCHEDULE_INFEASIBLE');
 }
 const order=insertForced(seededOrder(chosen,seed+':sequence'),forced),routeOffset=parseInt(idHash(seed).slice(0,8),16)%w.map.routes.length;
 const entries=order.map((kind,index)=>({id:'td_'+idHash([seed,index,kind]),kind,routeId:w.map.routes[(index+routeOffset)%w.map.routes.length]!.id,dueOffsetGameMs:index*c.combat.spawnIntervalGameMs}));
 const scheduleIdentity=tdScheduleIdentity(entries);
 const runtime:TDRuntime={runId:w.runId,waveId:w.waveId,mapId:w.map.id,buildPhaseId:w.phaseId,phaseId:w.phaseId,scheduleIdentity,stage:'build',assaultStartedGameMs:null,lastCombatGameMs:null,schedule:entries,attackDue:[],effects:[],leakSettlements:[]};
 return runtime;
}
/** Capture the current TD schedule and economy once; callers persist the returned immutable baseline with their checkpoint. */
export function installTDBaseline(w:WorldState):void {
 const runtime=w.tdRuntime;if(!runtime||runtime.mapId!==w.map.id)throw new Error('INVALID_TD_RUNTIME');w.remainderCursor%=2520;const sourceReserve=w.teamReserve,terminalOutcomes=w.enemySchedule.filter(e=>['killed','leaked','admin-resolved'].includes(e.outcome)).map(e=>({id:e.id,status:e.outcome as 'killed'|'leaked'|'admin-resolved'})),eventId='tdbase_'+createHash('sha256').update(JSON.stringify([w.runId,w.waveId,w.map.id,runtime.scheduleIdentity])).digest('hex').slice(0,32),sourceStats=structuredClone(w.stats);w.stats.teamReserve=sourceReserve;
 w.tdBaseline={eventId,runId:w.runId,waveId:w.waveId,mapId:w.map.id,scheduleIdentity:runtime.scheduleIdentity,terminalOutcomes,sourceStats,sourceReserve,remainderCursor:w.remainderCursor%2520};
}
export function beginTDAssault(w:WorldState):void {
 const r=w.tdRuntime;if(!r||r.stage!=='build'||r.mapId!==w.map.id||r.runId!==w.runId||r.waveId!==w.waveId)throw new Error('INVALID_TD_RUNTIME');
 r.stage='assault';r.phaseId=w.phaseId;r.assaultStartedGameMs=w.gameMs;r.lastCombatGameMs=w.gameMs;
 w.enemySchedule=r.schedule.map(e=>({id:e.id,kind:e.kind,routeId:e.routeId,dueGameMs:w.gameMs+e.dueOffsetGameMs,outcome:'scheduled'}));
}
export function backfillTD(w:WorldState,c:GameConfig):boolean {
 if(w.phase!=='td-build'&&w.phase!=='td-assault')return false;
 if(w.tdRuntime)return false;
 const r=createTDRuntime(w,c);w.tdRuntime=r;
 for(const tower of w.towers)r.attackDue.push({towerId:tower.id,nextAttackDueGameMs:w.gameMs});
 if(w.phase==='td-assault'){
  r.stage='assault';r.phaseId=w.phaseId;r.assaultStartedGameMs=w.phaseStartedGameMs;r.scheduleBaseGameMs=w.enemySchedule.length?w.phaseStartedGameMs:w.gameMs;r.lastCombatGameMs=w.gameMs;
  if(w.enemySchedule.length){r.schedule=w.enemySchedule.map(e=>{const dueOffsetGameMs=e.dueGameMs-w.phaseStartedGameMs;if(!Number.isSafeInteger(dueOffsetGameMs)||dueOffsetGameMs<0)throw new Error('INVALID_TD_SCHEDULE');return {id:e.id,kind:e.kind,routeId:e.routeId,dueOffsetGameMs};});r.scheduleIdentity=tdScheduleIdentity(r.schedule);}
  else w.enemySchedule=r.schedule.map(e=>({id:e.id,kind:e.kind,routeId:e.routeId,dueGameMs:r.scheduleBaseGameMs!+e.dueOffsetGameMs,outcome:'scheduled'}));
 }
 return true;
}
function addEvent(w:WorldState,c:GameConfig,event:Omit<PublicEvent,'id'|'gameMs'|'wallMs'|'mapId'|'phaseId'>,key:unknown):void {
 const e:PublicEvent={id:'td_'+idHash([w.waveId,w.gameMs,key]),gameMs:w.gameMs,wallMs:w.lastObservedWallMs,mapId:w.map.id,phaseId:w.phaseId,...event};
 pushEvent(w,e);
}
function towerEvent(w:WorldState,c:GameConfig,t:TowerView,kind:PublicEvent['kind'],text:string,targetId:string|null,position:{x:number;y:number}|null,amount:number|null,shot?:ShotAnimation,firedGameMs?:number):void {
 addEvent(w,c,{kind,sourceId:t.id,targetId,position,amount,text,style:kind==='build'?'tower':kind==='shot'?'tower-shot':kind==='kill'?'enemy-kill':'enemy-hit',...(shot?{shot}:{})},firedGameMs===undefined?[kind,t.id,targetId]:[kind,t.id,targetId,firedGameMs]);
}
function cellIndex(width:number,cell:Cell):number{return cell.y*width+cell.x;}
const resistance=(enemy:EnemyView,kind:'ballistic-damage'|'frost-damage'|'frost-slow'|'fire-damage')=>enemy.resistances.find(r=>r.kind===kind)?.reductionRatio??0;
const slowMagnitude=(enemy:EnemyView,magnitude:number)=>magnitude*(1-resistance(enemy,'frost-slow'));
const centers=(c:Cell)=>({x:c.x+.5,y:c.y+.5});
function groupEffects(effects:readonly TDEnemyEffect[]):Map<string,TDEnemyEffect[]> { const grouped=new Map<string,TDEnemyEffect[]>();for(const effect of effects){const list=grouped.get(effect.enemyId)??[];list.push(effect);grouped.set(effect.enemyId,list);}return grouped; }
function setEnemyEffects(w:WorldState,c:GameConfig,e:EnemyView,grouped:Map<string,TDEnemyEffect[]>):void {
 e.effects=summarizeTDEffects(grouped.get(e.id)??[],w.gameMs,c);
}
// A second kill of the same enemy settles nothing: a removed enemy returns early and a non-active schedule entry is a fault.
// A summoned or split-off monster pays no reward, so an enemy that makes monsters cannot be farmed.
function killEnemy(w:WorldState,c:GameConfig,e:EnemyView,source:TowerView|null,amount:number):void {
 const ix=w.enemies.findIndex(q=>q.id===e.id);if(ix<0)return;
 if(tryRebirth(c,e))return;
 const schedule=w.enemySchedule.find(s=>s.id===e.id),runtime=w.tdRuntime,baseline=w.tdBaseline;if(!schedule||schedule.outcome!=='active'||!runtime||!baseline||baseline.runId!==w.runId||baseline.waveId!==w.waveId||baseline.mapId!==w.map.id||baseline.scheduleIdentity!==runtime.scheduleIdentity)throw new Error('INVALID_TD_OUTCOME');
 const enemyReward=e.summonerId!==undefined?0:c.combat.enemies.find(x=>x.kind===e.kind)?.reward;if(!Number.isSafeInteger(enemyReward)||enemyReward!<0)throw new Error('INVALID_TD_REWARD');
 const reserveBefore=w.teamReserve,pool=BigInt(enemyReward!)+BigInt(reserveBefore);if(pool>BigInt(Number.MAX_SAFE_INTEGER))throw new Error('TD_REWARD_OVERFLOW');
 const towerOwners=new Set(w.towers.map(tower=>tower.ownerId));
 const eligible=w.players.filter(p=>p.joined&&towerOwners.has(p.id)&&isActive(p,w,c)).sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0),before=w.remainderCursor%2520;let after=before,reserveAfter=Number(pool);
 if(eligible.length){const count=BigInt(eligible.length),base=pool/count,rem=Number(pool%count);after=(before+rem)%2520;reserveAfter=0;const shares=eligible.map((p,index)=>({playerId:p.id,amount:Number(base+((index-before%eligible.length+eligible.length)%eligible.length<rem?1n:0n))}));for(const share of shares){if(!Number.isSafeInteger(share.amount))throw new Error('TD_REWARD_OVERFLOW');const player=w.players.find(p=>p.id===share.playerId)!;const wallet=BigInt(player.resources.coins)+BigInt(share.amount);if(wallet>BigInt(Number.MAX_SAFE_INTEGER))throw new Error('TD_REWARD_OVERFLOW');if(share.amount){player.resources.coins=Number(wallet);const stat=BigInt(w.stats.rewards[player.id]??0)+BigInt(share.amount);if(stat>BigInt(Number.MAX_SAFE_INTEGER))throw new Error('TD_REWARD_OVERFLOW');w.stats.rewards[player.id]=Number(stat);}}}
 w.teamReserve=reserveAfter;w.stats.teamReserve=reserveAfter;w.remainderCursor=after;w.enemies.splice(ix,1);schedule.outcome='killed';w.stats.tdKilled++;awardEnemyDown(w,e.kind,c,p=>isActive(p,w,c));
 w.tdRuntime!.effects=w.tdRuntime!.effects.filter(f=>f.enemyId!==e.id);
 if(source)towerEvent(w,c,source,'kill','Враг уничтожен.',e.id,e.position,amount);
 deathEffects(w,c,e,child=>registerSpawn(w,c,child));
}
/** A monster made during the assault (summon, split) joins the wave as an active schedule entry, like an admin spawn; refused at the enemy limit. */
function registerSpawn(w:WorldState,c:GameConfig,child:EnemyView):boolean {
 const r=w.tdRuntime;if(!r||r.stage!=='assault'||child.routeId===null)return false;
 if(r.schedule.length+(r.adminSchedule?.length??0)>=Math.min(c.limits.maxEnemies,250))return false;
 const offset=w.gameMs-(r.scheduleBaseGameMs??r.assaultStartedGameMs!);
 (r.adminSchedule??=[]).push({id:child.id,kind:child.kind,routeId:child.routeId,dueOffsetGameMs:offset});
 w.enemySchedule.push({id:child.id,kind:child.kind,routeId:child.routeId,dueGameMs:w.gameMs,outcome:'active'});
 w.enemies.push(child);return true;
}
function applyDamage(w:WorldState,c:GameConfig,e:EnemyView,raw:number,channel:'ballistic-damage'|'frost-damage'|'fire-damage'|null,source:TowerView|null,text:string,firedGameMs:number,pierce=false):number {
 if(!w.enemies.some(q=>q.id===e.id))return 0;
 const ratio=channel?resistance(e,channel):0,amount=Math.max(1,raw*(1-ratio)),hit=applyHit(c,e,amount,hitRoll(e.id,[source?.id??null,firedGameMs]),pierce);
 if(hit.evaded)return 0;
 const actual=hit.dealt;e.hp=Math.max(0,e.hp-hit.hpDamage);w.stats.damage+=actual;if(source)recordTDDamage(w,source.ownerId,actual);
 if(source)towerEvent(w,c,source,'hit',text,e.id,e.position,actual,undefined,firedGameMs);
 if(e.hp<=0)killEnemy(w,c,e,source,actual);return actual;
}
// Balance constants of the level-3 fire, mortar, spikes and trap rules and the level-2 trap aura.
const MORTAR_ECHO_RADIUS_CELLS=2.75,BLEED_PER_SECOND=5,BLEED_GAME_MS=3600000,TRAP_EXTENSION_GAME_MS=2000;
function refreshEffect(w:WorldState,c:GameConfig,e:EnemyView,t:TowerView,spec:{kind:string;magnitude:number;durationGameMs:number},effectKind:TDEnemyEffect['kind'],grouped:Map<string,TDEnemyEffect[]>):void {
 if(spec.durationGameMs<=0)return;
 const now=w.gameMs,slow=effectKind==='slow';
 const runtime=w.tdRuntime!,group=grouped.get(e.id)??[],existing=group.find(x=>x.sourceTowerId===t.id&&x.kind===effectKind);
 // A level-3 fire tower stacks its burn on the record it already has on the enemy, up to three shots' worth.
 const stacks=effectKind==='burn'&&t.kind==='fire'&&t.level>=3,carried=stacks&&existing&&existing.expiresGameMs>now?existing.magnitude:0;
 const magnitude=slow?slowMagnitude(e,spec.magnitude):stacks?Math.min(carried+spec.magnitude,3*spec.magnitude):spec.magnitude;
 if(magnitude<=0)return;
 const rec:TDEnemyEffect={enemyId:e.id,kind:effectKind,effectKind:spec.kind==='snare'?'snare':spec.kind==='frost-slow'?'frost-slow':'burn',sourceTowerId:t.id,magnitude,createdGameMs:now,lastIntegratedGameMs:now,expiresGameMs:now+spec.durationGameMs};
 if(existing)Object.assign(existing,rec);else {runtime.effects.push(rec);group.push(rec);grouped.set(e.id,group);}setEnemyEffects(w,c,e,grouped);
}
function targetCompare(a:EnemyView,b:EnemyView):number {
 const pa=a.routeProgress??0,pb=b.routeProgress??0;return pa>pb?-1:pa<pb?1:a.id<b.id?-1:a.id>b.id?1:0;
}
function spawnDue(w:WorldState,c:GameConfig):Set<string> {
 const created=new Set<string>();
 for(const s of w.enemySchedule){if(s.outcome!=='scheduled'||s.dueGameMs>w.gameMs)continue;
  const route=w.map.routes.find(x=>x.id===s.routeId),def=c.combat.enemies.find(x=>x.kind===s.kind);if(!route||!def)throw new Error('INVALID_TD_SCHEDULE');
   const e=createEnemy(w,c,def,{id:s.id,position:centers(route.spawn),routeId:route.id,routeProgress:0});
  w.enemies.push(e);s.outcome='active';created.add(e.id);
 }
 if(w.enemies.length>Math.min(c.limits.maxEnemies,250))throw new Error('TD_ENEMY_LIMIT');return created;
}
function integrateBurn(w:WorldState,c:GameConfig,grouped:Map<string,TDEnemyEffect[]>):void {
 const runtime=w.tdRuntime!,now=w.gameMs,enemyIds=[...grouped.keys()].sort(),ownerByTower=new Map(w.towers.map(tower=>[tower.id,tower.ownerId]));
 for(const enemyId of enemyIds){
  const enemy=w.enemies.find(e=>e.id===enemyId);if(!enemy)continue;
  const sources=(grouped.get(enemyId)??[]).filter(effect=>effect.kind==='burn'),spans=sources.map(effect=>({effect,start:Math.max(effect.createdGameMs,effect.lastIntegratedGameMs),end:Math.min(now,effect.expiresGameMs)})).filter(span=>span.end>span.start),boundaries=[...new Set(spans.flatMap(span=>[span.start,span.end]))].sort((a,b)=>a-b);
  for(let i=0;i+1<boundaries.length&&w.enemies.some(e=>e.id===enemyId);i++){
   const start=boundaries[i]!,end=boundaries[i+1]!,active=spans.filter(span=>span.start<=start&&span.end>=end).map(span=>span.effect).sort((a,b)=>a.sourceTowerId<b.sourceTowerId?-1:a.sourceTowerId>b.sourceTowerId?1:0);
   if(!active.length)continue;const rawDps=active.reduce((sum,effect)=>sum+effect.magnitude,0),dps=Math.min(c.combat.maxBurnDps,rawDps),amount=dps*(end-start)/1000*(1-resistance(enemy,'fire-damage')),hit=applyHit(c,enemy,amount,null),actual=hit.dealt;enemy.hp=Math.max(0,enemy.hp-hit.hpDamage);w.stats.damage+=actual;for(const effect of active){const owner=ownerByTower.get(effect.sourceTowerId);if(owner)recordTDDamage(w,owner,actual*effect.magnitude/rawDps);}
   if(enemy.hp<=0)killEnemy(w,c,enemy,w.towers.find(t=>t.id===active[0]!.sourceTowerId)??null,actual);
  }
 }
 for(const effect of runtime.effects)if(effect.kind==='burn'){const end=Math.min(now,effect.expiresGameMs);effect.lastIntegratedGameMs=Math.max(effect.lastIntegratedGameMs,end);}
 const activeEnemyIds=new Set(w.enemies.map(enemy=>enemy.id));runtime.effects=runtime.effects.filter(e=>e.expiresGameMs>now&&activeEnemyIds.has(e.enemyId));
 grouped.clear();for(const effect of runtime.effects){const group=grouped.get(effect.enemyId)??[];group.push(effect);grouped.set(effect.enemyId,group);}
 for(const enemy of w.enemies)setEnemyEffects(w,c,enemy,grouped);
}
// Route progress follows cell centres, so the boundary between cells is halfway along each segment.
function travelAcrossTraps(cells:readonly Cell[],traps:ReadonlyMap<string,TowerView>,along:number,budget:number,ratio:number,trapRatio:number):number {
 const end=cells.length-1;
 while(budget>0&&along<end){
  const index=Math.floor(along+.5),boundary=Math.min(end,index+.5);
  const multiplier=traps.has(cellKey(cells[index]!))?trapRatio:ratio;
  const distance=boundary-along;
  if(budget*multiplier<distance)return along+budget*multiplier;
  budget-=distance/multiplier;
  along=boundary;
 }
 return along;
}
function moveEnemies(w:WorldState,c:GameConfig,grouped:Map<string,TDEnemyEffect[]>,traps:ReadonlyMap<string,TowerView>):Set<string> {
 const finishing=new Set<string>();
 for(const e of w.enemies){const route=w.map.routes.find(r=>r.id===e.routeId);if(!route||route.cells.length<2)throw new Error('INVALID_TD_ROUTE');
  const slow=Math.min(c.combat.maxSlow,(grouped.get(e.id)??[]).filter(f=>f.kind==='slow'&&f.expiresGameMs>w.gameMs).reduce((max,f)=>Math.max(max,f.magnitude),0)),ratio=Math.max(c.combat.minimumSpeedRatio,1-slow);
  const segments=route.cells.length-1,from=(e.routeProgress??0)*segments,speed=e.speedCellsPerGameSecond*(e.buff?.speed??1);
  const trapRatio=traps.size?Math.max(c.combat.minimumSpeedRatio,1-Math.min(c.combat.maxSlow,slowMagnitude(e,TRAP_SNARE.magnitude))):1;
  const travel=trapRatio<ratio?travelAcrossTraps(route.cells,traps,from,speed*50/1000,ratio,trapRatio):from+speed*ratio*50/1000;
  const progress=Math.min(1,travel/segments),along=progress*segments,index=Math.min(segments-1,Math.floor(along)),fraction=Math.min(1,along-index),a=centers(route.cells[index]!),b=centers(route.cells[index+1]!);
  e.routeProgress=progress;e.position={x:a.x+(b.x-a.x)*fraction,y:a.y+(b.y-a.y)*fraction};if(progress>=1)finishing.add(e.id);
 }
 return finishing;
}
// 8.4 C-4: combat steps are 50 ms, so a deadline counted from the shot step rounds every interval up to 50 ms. A shot on the first step at or
// after its deadline counts the next deadline from that deadline (the remainder carries over and the mean rate equals the catalog interval);
// a tower that waited a whole step or more for a target counts from the shot, so it never fires a catch-up burst. Returns whether it fired.
const TD_STEP_GAME_MS=50;
export { WATCHTOWER_DAMAGE_FACTOR };
export const WATCHTOWER_RANGE_FACTOR=1.5,WATCHTOWER_MIN_CONSTRUCTION=15;
function attack(w:WorldState,c:GameConfig,t:TowerView,dueByTower:Map<string,TDRuntime['attackDue'][number]>,grouped:Map<string,TDEnemyEffect[]>):boolean {
 const runtime=w.tdRuntime!,def=levelDef(t.kind,t.level,c);if(!def)throw new Error('INVALID_TOWER_CATALOG');
 let due=dueByTower.get(t.id);if(!due){due={towerId:t.id,nextAttackDueGameMs:w.gameMs};runtime.attackDue.push(due);dueByTower.set(t.id,due);}
 if(w.gameMs<due.nextAttackDueGameMs)return false;
 if(t.kind==='beacon'||t.kind==='trap'&&t.level<3)return false;
 const sup=towerSuppression(w,c,t.cell);if(sup.jammed)return false;
 const aura=towerAura(w,c,t.cell);
 const center=centers(t.cell),here=cellKey(t.cell);
 const inRange=w.enemies.filter(e=>e.hp>0&&(isRoadTowerKind(t.kind)?cellKey(e.position)===here&&!(t.kind==='spikes'&&isFlying(c,e.kind)):distance(center,e.position)<=def.rangeCells));
 // A piercing tower (the ballista) goes for the toughest enemy in reach, every other tower for the one furthest along the route.
 const pierce=def.effects.some(x=>x.kind==='pierce'),primary=pierce?[...inRange].sort((a,b)=>b.hp-a.hp||targetCompare(a,b))[0]:[...inRange].sort(targetCompare)[0];if(!primary)return false;
 due.nextAttackDueGameMs=(w.gameMs-due.nextAttackDueGameMs<TD_STEP_GAME_MS?due.nextAttackDueGameMs:w.gameMs)+Math.round(def.intervalGameMs/(sup.rate*(1+aura.rate)));
 if(t.kind==='trap'){
  for(const target of inRange)extendOtherEffects(w,c,target,t,grouped);
  return true;
 }
 const damage=def.damage*sup.damage*(1+aura.damage);
 // 9.6 D11 Сапёр: the owner's spikes hit 25% harder.
 if(t.kind==='spikes'){fireSpikes(w,c,t,damage*sapperFactor(w,t),primary,inRange.sort(targetCompare),grouped);return true;}
 const splash=def.effects.find(x=>x.kind==='splash'),chain=def.effects.find(x=>x.kind==='chain');
 let targets:EnemyView[]=[primary];
 if(splash)targets=w.enemies.filter(e=>e.hp>0&&distance(primary.position,e.position)<=splash.radiusCells!).sort(targetCompare);
 else if(chain){
  // Lightning jumps on to the nearest enemy not yet hit, up to `magnitude` more times, each hop at most `radiusCells` long.
  for(let hop=0;hop<chain.magnitude;hop++){const last=targets[targets.length-1]!,next=w.enemies.filter(e=>e.hp>0&&!targets.includes(e)&&distance(last.position,e.position)<=chain.radiusCells!).sort((a,b)=>distance(last.position,a.position)-distance(last.position,b.position)||targetCompare(a,b))[0];if(!next)break;targets.push(next);}
 }
 const aim=t.kind==='mortar'&&t.level===3?{aimAt:{...primary.position}}:{};
 const shot=launchShot(w,{sourceId:t.id,style:t.kind as Exclude<TowerKind,'watchtower'|'beacon'|'trap'>,towerLevel:t.level,damage,primaryId:primary.id,...aim},primary,targets);
 towerEvent(w,c,t,'shot','Башня выстрелила.',primary.id,center,null,shot);
 return true;
}
/** The enemy a watchtower occupant ordered to attack in this phase (undefined without an order). */
function towerTargetId(w:WorldState,p:PlayerRecord):string|undefined {return p.attackIntent?.ordered&&p.attackIntent.phaseId===w.phaseId?p.attackIntent.targetId:undefined;}
// A watchtower has no catalog shot: its occupant's equipped weapon fires from the tower cell centre (same interval rules).
function watchtowerAttack(w:WorldState,c:GameConfig,t:TowerView,dueByTower:Map<string,TDRuntime['attackDue'][number]>):boolean {
 const runtime=w.tdRuntime!;
 let due=dueByTower.get(t.id);if(!due){due={towerId:t.id,nextAttackDueGameMs:w.gameMs};runtime.attackDue.push(due);dueByTower.set(t.id,due);}
 if(w.gameMs<due.nextAttackDueGameMs)return false;
 const sup=towerSuppression(w,c,t.cell);if(sup.jammed)return false;
 const occupant=w.players.find(p=>p.id===t.occupantId);if(!occupant||!occupant.joined||!occupant.deployed||occupant.deployedMapId!==w.map.id||occupant.lifeState!=='alive')return false;
 const weapon=equippedWeapon(w,occupant,c);if(!weapon)return false;
 const def=weapon.def,range=def.range*WATCHTOWER_RANGE_FACTOR,origin=centers(t.cell);
 // The occupant's chosen target (the attack order from the map menu) goes first while it is in reach; otherwise the usual pick.
 const inRange=w.enemies.filter(e=>e.hp>0&&distance(origin,e.position)<=range+1e-9).sort(targetCompare),primary=inRange.find(e=>e.id===towerTargetId(w,occupant))??inRange[0];if(!primary)return false;
 const targets=def.kind==='shotgun'?selectWeaponTargets(origin,primary.position,inRange,def.kind,range,def.maxTargets):[primary];
 if(!targets.includes(primary))targets[targets.length-1]=primary;
 due.nextAttackDueGameMs=(w.gameMs-due.nextAttackDueGameMs<TD_STEP_GAME_MS?due.nextAttackDueGameMs:w.gameMs)+Math.round(def.intervalGameMs/sup.rate);
 const beam=def.kind==='railgun'?aimRailgun(origin,primary.position,w.map):undefined;
 const shot=launchShot(w,{sourceId:t.id,style:weaponShotStyle(def.kind),towerLevel:1,damage:rawWeaponDamage(def,occupant,c)*weaponTalentFactor(occupant,isMeleeWeapon(def.kind))*WATCHTOWER_DAMAGE_FACTOR*sup.damage,penetration:weaponPenetration(c,def.kind),...(beam?{beam}:{})},primary,targets);
 towerEvent(w,c,t,'shot','Герой стреляет со сторожевой башни.',primary.id,origin,null,shot);
 return true;
}
function watchtowerImpact(w:WorldState,c:GameConfig,shot:PendingShot,enemies:Map<string,EnemyView>,tower:TowerView):boolean {
 let changed=false;
 const targets=shot.beam?railgunTargets(shot.beam,enemies.values()):shot.targetIds.map(id=>enemies.get(id));
 for(const target of targets){
  if(!target||target.hp<=0)continue;
  const resistance=shot.style==='melee'?0:target.resistances.find(r=>r.kind==='ballistic-damage')?.reductionRatio??0;
  applyDamage(w,c,target,heroDamage(shot.damage,resistance,0,shot.penetration),null,tower,'Враг получил урон.',shot.firedGameMs);
  changed=true;
 }
 return changed;
}

function cellKey(p:{x:number;y:number}):string {return Math.floor(p.x)+','+Math.floor(p.y);}
/** A mortar's echo lands on the blast point fixed at the first impact: every living enemy inside MORTAR_ECHO_RADIUS_CELLS of it takes the shell damage. */
function blastImpact(w:WorldState,c:GameConfig,shot:PendingShot,enemies:Map<string,EnemyView>):boolean {
 const at=shot.blastAt!,tower=w.towers.find(t=>t.id===shot.sourceId)??null;
 w.tdRuntime!.lastMortarEchoGameMs=w.gameMs;
 for(const target of [...enemies.values()].filter(e=>e.hp>0&&distance(at,e.position)<=MORTAR_ECHO_RADIUS_CELLS).sort(targetCompare))applyDamage(w,c,target,shot.damage,'ballistic-damage',tower,'Враг получил урон.',shot.firedGameMs);
 return true;
}
/** A level-3 mortar shell queues one echo at the shell's impact point.
 * The echo is published at once as a 'shot' event standing on the blast point, with no aims or target and `blast` (point and radius), so the
 * browser can mark the spot during the wait and draw the second explosion (and play the mortar sound) when impactGameMs comes. */
function echoBlast(w:WorldState,c:GameConfig,tower:TowerView,shot:PendingShot,impactAt:PendingShot['blastAt'],enemies:Map<string,EnemyView>):void {
 let blastAt=impactAt;
 if(!blastAt){
  // Legacy shots can lack both the target and the launch aim.
  const survivors=shot.targetIds.map(id=>enemies.get(id)).filter((e):e is EnemyView=>e!==undefined&&e.hp>0);
  blastAt=survivors.length?{x:survivors.reduce((sum,e)=>sum+e.position.x,0)/survivors.length,y:survivors.reduce((sum,e)=>sum+e.position.y,0)/survivors.length}:centers(tower.cell);
 }
 const impactGameMs=w.gameMs+BLAST_ECHO_DELAY_GAME_MS;
 (w.pendingShots??=[]).push({sourceId:shot.sourceId,style:shot.style,firedGameMs:w.gameMs,impactGameMs,targetIds:[],damage:shot.damage,towerLevel:shot.towerLevel!,blastAt});
 // The key carries the shell's fire time, so the event id differs from a regular shot the tower may fire at the same step.
 towerEvent(w,c,tower,'shot','Мортира: второй взрыв через секунду.',null,{...blastAt},null,{style:'mortar',impactGameMs,aims:[],blast:{at:{...blastAt},radiusCells:MORTAR_ECHO_RADIUS_CELLS}},shot.firedGameMs);
}
/** A level-3 spikes hit that leaves the enemy alive starts its bleed; only one bleed per enemy, from any spikes tower. */
function addBleed(w:WorldState,c:GameConfig,e:EnemyView,t:TowerView,grouped:Map<string,TDEnemyEffect[]>):void {
 const now=w.gameMs,rec:TDEnemyEffect={enemyId:e.id,kind:'bleed',effectKind:'bleed',sourceTowerId:t.id,magnitude:BLEED_PER_SECOND,createdGameMs:now,lastIntegratedGameMs:now,expiresGameMs:now+BLEED_GAME_MS},group=grouped.get(e.id)??[];
 w.tdRuntime!.effects.push(rec);group.push(rec);grouped.set(e.id,group);setEnemyEffects(w,c,e,grouped);
}
/** Bleed damage, integrated each step like burn but outside the burn cap and the fire resistance. The public mirror shows it as 'bleed';
 * regeneration pauses on 'burn' only, so a bleed never stops it. */
function integrateBleed(w:WorldState,c:GameConfig):void {
 const now=w.gameMs;
 for(const effect of w.tdRuntime!.effects.filter(f=>f.kind==='bleed').sort((a,b)=>a.enemyId<b.enemyId?-1:a.enemyId>b.enemyId?1:0)){
  const enemy=w.enemies.find(x=>x.id===effect.enemyId);if(!enemy)continue;
  // A bleed saved before the immunity existed ends now; integrateBurn drops expired effects right after this.
  if(isBleedImmune(c,enemy.kind)){effect.expiresGameMs=now;continue;}
  const start=Math.max(effect.createdGameMs,effect.lastIntegratedGameMs),end=Math.min(now,effect.expiresGameMs);if(end<=start)continue;
  const hit=applyHit(c,enemy,effect.magnitude*(end-start)/1000,null),actual=hit.dealt,source=w.towers.find(t=>t.id===effect.sourceTowerId)??null;
  enemy.hp=Math.max(0,enemy.hp-hit.hpDamage);w.stats.damage+=actual;effect.lastIntegratedGameMs=end;
  if(source)recordTDDamage(w,source.ownerId,actual);
  if(enemy.hp<=0)killEnemy(w,c,enemy,source,actual);
 }
}
/** The level-3 trap extends the other towers' burn and slow by two seconds. */
function extendOtherEffects(w:WorldState,c:GameConfig,e:EnemyView,t:TowerView,grouped:Map<string,TDEnemyEffect[]>):void {
 for(const f of grouped.get(e.id)??[])if(f.sourceTowerId!==t.id&&(f.kind==='burn'||f.kind==='slow'))f.expiresGameMs+=TRAP_EXTENSION_GAME_MS;
 setEnemyEffects(w,c,e,grouped);
}
function activeTrapCells(w:WorldState,c:GameConfig,traps:readonly TowerView[]):Map<string,TowerView> {
 return new Map(traps.filter(t=>!towerSuppression(w,c,t.cell).jammed).map(t=>[cellKey(t.cell),t]));
}
function applyTrapAuras(w:WorldState,c:GameConfig,grouped:Map<string,TDEnemyEffect[]>,traps:ReadonlyMap<string,TowerView>):void {
 if(!traps.size)return;
 for(const enemy of w.enemies){
  const trap=traps.get(cellKey(enemy.position));
  if(trap&&enemy.hp>0)refreshEffect(w,c,enemy,trap,TRAP_SNARE,'slow',grouped);
 }
}
// Spikes deal contact damage in the step they fire. Their animation stays on the tower cell.
function fireSpikes(w:WorldState,c:GameConfig,t:TowerView,damage:number,primary:EnemyView,targets:readonly EnemyView[],grouped:Map<string,TDEnemyEffect[]>):void {
 const shot=launchShot(w,{sourceId:t.id,style:'spikes',towerLevel:t.level,damage,primaryId:primary.id},primary,targets,{visualOnly:true});
 towerEvent(w,c,t,'shot','Сработали шипы.',primary.id,centers(t.cell),null,shot);
 applyTowerHits(w,c,t,{damage,towerLevel:t.level,firedGameMs:w.gameMs},targets,grouped);
}
/** A level-2+ spikes tower fires one extra shot for each enemy that has just stepped onto its cell; attackDue is untouched. */
function spikeEntries(w:WorldState,c:GameConfig,cellsBefore:Map<string,string>,grouped:Map<string,TDEnemyEffect[]>):boolean {
 let fired=false;
 for(const t of [...w.towers].sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0)){
  if(t.kind!=='spikes'||t.level<2)continue;
  const def=levelDef(t.kind,t.level,c);if(!def)throw new Error('INVALID_TOWER_CATALOG');
  const sup=towerSuppression(w,c,t.cell);if(sup.jammed)continue;
  const aura=towerAura(w,c,t.cell),here=cellKey(t.cell);
  // Flying monsters neither trigger the extra hit nor take it.
  const targets=w.enemies.filter(e=>e.hp>0&&cellKey(e.position)===here&&!isFlying(c,e.kind)).sort(targetCompare);
  for(const enemy of targets){
   if(cellsBefore.get(enemy.id)===here)continue;
   fireSpikes(w,c,t,def.damage*sup.damage*(1+aura.damage)*sapperFactor(w,t),enemy,targets,grouped);fired=true;
  }
 }
 return fired;
}
function towerImpact(w:WorldState,c:GameConfig,shot:PendingShot,enemies:Map<string,EnemyView>,grouped:Map<string,TDEnemyEffect[]>):boolean {
 if(shot.blastAt)return blastImpact(w,c,shot,enemies);
 const tower=w.towers.find(t=>t.id===shot.sourceId);
 if(!tower||tower.kind==='trap')return false;
 if(tower.kind==='watchtower')return watchtowerImpact(w,c,shot,enemies,tower);
 const echoes=tower.kind==='mortar'&&shot.towerLevel===3;
 let impactAt:PendingShot['blastAt'];
 if(echoes){
  const primary=shot.primaryId===undefined?undefined:enemies.get(shot.primaryId);
  // Older checkpoints only have the fallback aim in the published launch event.
  const impact=(primary&&primary.hp>0?primary.position:undefined)??shot.aimAt??w.events.findLast(e=>
   e.kind==='shot'&&e.sourceId===shot.sourceId&&e.gameMs===shot.firedGameMs&&e.shot?.impactGameMs===shot.impactGameMs
  )?.shot?.aims[0]?.position;
  if(impact)impactAt={...impact};
 }
 const changed=applyTowerHits(w,c,tower,shot,shot.targetIds.map(id=>enemies.get(id)),grouped);
 if(echoes)echoBlast(w,c,tower,shot,impactAt,enemies);
 return changed||echoes;
}
function applyTowerHits(w:WorldState,c:GameConfig,tower:TowerView,shot:Pick<PendingShot,'towerLevel'|'damage'|'firedGameMs'>,targets:readonly (EnemyView|undefined)[],grouped:Map<string,TDEnemyEffect[]>):boolean {
 const def=levelDef(tower.kind,shot.towerLevel!,c);
 if(!def)throw new Error('INVALID_TOWER_CATALOG');
 const channel=tower.kind==='frost'?'frost-damage':tower.kind==='machinegun'||tower.kind==='ballista'||tower.kind==='mortar'?'ballistic-damage':tower.kind==='fire'?'fire-damage':null,pierce=def.effects.some(x=>x.kind==='pierce'),level=shot.towerLevel??0;
 let changed=false;
 for(const target of targets){
  // Older checkpoints can hold pending spikes shots with targets outside this cell; flying monsters are never hit by spikes.
  if(!target||target.hp<=0||tower.kind==='spikes'&&(cellKey(target.position)!==cellKey(tower.cell)||isFlying(c,target.kind)))continue;
  applyDamage(w,c,target,shot.damage,channel,tower,'Враг получил урон.',shot.firedGameMs,pierce);
  changed=true;
  if(target.hp<=0)continue;
  for(const effect of def.effects){
   if(effect.kind==='frost-slow'||effect.kind==='snare')refreshEffect(w,c,target,tower,effect,'slow',grouped);
   else if(effect.kind==='burn')refreshEffect(w,c,target,tower,effect,'burn',grouped);
  }
  if(tower.kind==='spikes'&&level>=3&&!isBleedImmune(c,target.kind)&&!(grouped.get(target.id)??[]).some(f=>f.kind==='bleed'))addBleed(w,c,target,tower,grouped);
 }
 return changed;
}
function leakFinishing(w:WorldState,e:EnemyView,grouped:Map<string,TDEnemyEffect[]>):void {
 const schedule=w.enemySchedule.find(s=>s.id===e.id),runtime=w.tdRuntime;if(!schedule||schedule.outcome!=='active'||!runtime)throw new Error('INVALID_TD_OUTCOME');const effects=(grouped.get(e.id)??[]).map(({enemyId,...effect})=>({...effect}));runtime.leakSettlements??=[];if(runtime.leakSettlements.some(x=>x.enemyId===e.id))throw new Error('INVALID_TD_OUTCOME');runtime.leakSettlements.push({enemyId:e.id,leakedAtGameMs:w.gameMs,effects});schedule.outcome='leaked';w.stats.tdLeaked++;w.leaks.push(structuredClone(e));w.enemies=w.enemies.filter(x=>x.id!==e.id);runtime.effects=runtime.effects.filter(f=>f.enemyId!==e.id);
}
export function stepTDCombat(w:WorldState,_intents:unknown,c:GameConfig):boolean {
 if(w.phase!=='td-assault'||w.map.kind!=='td')return false;
 const runtime=w.tdRuntime;if(!runtime||runtime.stage!=='assault'||runtime.phaseId!==w.phaseId||runtime.mapId!==w.map.id||runtime.runId!==w.runId||runtime.waveId!==w.waveId)throw new Error('INVALID_TD_RUNTIME');
 const killedBefore=w.stats.tdKilled,leakedBefore=w.stats.tdLeaked,spawned=spawnDue(w,c);
 const traps=w.towers.filter(t=>t.kind==='trap'),trapIds=new Set(traps.map(t=>t.id));
 // Movement uses trap occupancy directly. Prior aura records and old shot effects must not linger.
 if(trapIds.size)runtime.effects=runtime.effects.filter(effect=>!trapIds.has(effect.sourceTowerId));
 const grouped=groupEffects(runtime.effects);
 const dueByTower=new Map(runtime.attackDue.map(due=>[due.towerId,due]));
 integrateBleed(w,c);integrateBurn(w,c,grouped);
 const abilityChanged=stepEnemyAbilities(w,c,child=>registerSpawn(w,c,child));
 const activeTraps=activeTrapCells(w,c,traps);
 const cellsBefore=new Map(w.enemies.map(e=>[e.id,cellKey(e.position)])),finishing=moveEnemies(w,c,grouped,activeTraps);
 if(traps.length)invalidateTowerSuppression(w);
 const entered=spikeEntries(w,c,cellsBefore,grouped);
 const impacted=resolveShots(w,(shot,enemies)=>towerImpact(w,c,shot,enemies,grouped));
 for(const id of finishing){const e=w.enemies.find(x=>x.id===id);if(e&&e.hp>0)leakFinishing(w,e,grouped);}
 let fired=false;for(const t of [...w.towers].sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0))fired=(t.kind==='watchtower'?watchtowerAttack(w,c,t,dueByTower):attack(w,c,t,dueByTower,grouped))||fired;
 if(traps.length){
  invalidateTowerSuppression(w);
  applyTrapAuras(w,c,grouped,activeTrapCells(w,c,traps));
 }
 runtime.lastCombatGameMs=w.gameMs;
 return spawned.size>0||abilityChanged||w.stats.tdKilled!==killedBefore||w.stats.tdLeaked!==leakedBefore||fired||entered||impacted||finishing.size>0;
}
export function completeTDTowerTask(w:WorldState,p:PlayerRecord,task:FiniteTask,c:GameConfig):void {
 const payload=task.tower;if(!payload||!w.tdRuntime||task.mapId!==w.map.id||task.phaseId!==w.phaseId||task.dueGameMs>w.gameMs)throw new Error('INVALID_TD_TASK');
 const reservations=w.reservations.filter(r=>r.taskId===task.id),hasCell=reservations.some(r=>r.cell&&sameCell(r.cell,task.targetCell!));
 if(!hasCell||reservations.some(r=>r.mapId!==w.map.id||r.playerId!==p.id)||reservations.length!==task.reservations.length||reservations.some(r=>!task.reservations.includes(r.id)))throw new Error('INVALID_TD_RESERVATION');
 if(task.kind==='build'){
  const cellReservation=reservations[0];if(payload.expectedLevel!==null||payload.targetLevel!==1||!task.targetCell||task.targetId!==null||reservations.length!==1||!cellReservation?.cell||!sameCell(cellReservation.cell,task.targetCell)||cellReservation.targetId!==null||w.towers.some(t=>sameCell(t.cell,task.targetCell!)))throw new Error('INVALID_TD_BUILD');
  const t=towerFrom(payload.kind,1,'tower_'+task.id,p.id,task.targetCell,c);w.towers.push(t);awardTowerBuilt(w,p);recordAction(w,p.id,c.progression.actionXp?.build??0);w.tdRuntime.attackDue.push({towerId:t.id,nextAttackDueGameMs:w.gameMs});towerEvent(w,c,t,'build','Башня построена.',null,centers(t.cell),null);return;
 }
 if(task.kind==='upgrade'){
  const t=w.towers.find(x=>x.id===task.targetId),due=task.reservations.map(id=>reservations.find(r=>r.id===id));
  const cellReservations=reservations.filter(r=>r.cell&&task.targetCell&&sameCell(r.cell,task.targetCell)),targetReservations=reservations.filter(r=>r.targetId===task.targetId&&r.cell===null);
  if(!t||t.kind!==payload.kind||t.level!==payload.expectedLevel||payload.targetLevel!==t.level+1||payload.targetLevel>3||!task.targetCell||!sameCell(t.cell,task.targetCell)||reservations.length!==2||cellReservations.length!==1||cellReservations[0]!.targetId!==null||targetReservations.length!==1||!due.every(Boolean))throw new Error('INVALID_TD_UPGRADE');
  const next=towerFrom(t.kind,payload.targetLevel,t.id,t.ownerId,t.cell,c),previousDue=w.tdRuntime.attackDue.find(x=>x.towerId===t.id)?.nextAttackDueGameMs??w.gameMs;Object.assign(t,next);const attack=w.tdRuntime.attackDue.find(x=>x.towerId===t.id);if(attack)attack.nextAttackDueGameMs=previousDue;else w.tdRuntime.attackDue.push({towerId:t.id,nextAttackDueGameMs:previousDue});
  towerEvent(w,c,t,'build','Улучшение башни завершено.',null,centers(t.cell),null);return;
 }
 throw new Error('INVALID_TD_TASK');
}
function refusal(code:string,message:string):Decision{return builtinDecision({ok:false,code,message:message+kept});}
function clearOccupancy(w:WorldState,p:PlayerRecord):boolean {let inside=false;for(const t of w.towers)if(t.occupantId===p.id){delete t.occupantId;inside=true;}return inside;}
/** Leaves the watchtower the hero sits in (or walks to); returns whether the hero was inside. Any new task clears the occupancy the same way. */
export function leaveWatchtower(w:WorldState,p:PlayerRecord):boolean {const inside=clearOccupancy(w,p);delete p.towerOrder;return inside;}
/** The move command onto a watchtower cell: the hero climbs in at once within structure reach, otherwise walks to the nearest neighbour and climbs in on arrival. */
export function enterWatchtower(w:WorldState,p:PlayerRecord,tower:TowerView,taskId:string,c:GameConfig):Decision {
 const at=formatCoordinate(tower.cell);
 if(tower.occupantId===p.id)return builtinDecision({ok:true,code:'ALREADY_IN_TOWER',message:'Вы уже в сторожевой башне.'});
 if(tower.occupantId!==undefined)return refusal('TOWER_OCCUPIED','Сторожевая башня занята: '+(w.players.find(q=>q.id===tower.occupantId)?.name??'')+'.');
 if(p.position&&inStructureWorkReach(p.position,tower.cell)){
  cancelExclusiveTask(w,p);delete p.towerOrder;clearOccupancy(w,p);tower.occupantId=p.id;
  return builtinDecision({ok:true,code:'TOWER_ENTERED',message:'Герой залез в сторожевую башню '+at+': дальность оружия ×1,5, урон ×'+WATCHTOWER_DAMAGE_FACTOR.toLocaleString('ru-RU')+'. `!слезть` — спуститься.'});
 }
 const move=p.position?planMoveToNearest(w,p,structureWorkCells(tower.cell).filter(cell=>isWalkable(w.map,cell)),taskId,c):null;
 if(!move)return refusal('UNREACHABLE','До сторожевой башни нет прохода.');
 const admitted=replaceExclusiveTask(w,p,move);if(admitted!=='OK')return refusal(admitted,'Не удалось двинуться к сторожевой башне.');
 clearOccupancy(w,p);p.towerOrder={towerId:tower.id,phaseId:w.phaseId,taskId:move.id};
 return builtinDecision({ok:true,code:'TOWER_WALKING',message:'Герой идёт к сторожевой башне '+at+' и залезет в неё.'});
}
/** Every running step in td-build and td-assault: resolves walking orders into occupancy and drops occupancy that no longer holds. */
export function stepWatchtowers(w:WorldState,c:GameConfig,intents:{taskNotices?:{playerId:string;taskId:string;message:string}[]}):boolean {
 let changed=false;const notice=(p:PlayerRecord,taskId:string,message:string)=>intents.taskNotices?.push({playerId:p.id,taskId,message});
 for(const p of w.players){
  const order=p.towerOrder;if(!order)continue;
  const tower=w.towers.find(t=>t.id===order.towerId&&t.kind==='watchtower');
  if(order.phaseId!==w.phaseId||!tower||p.task&&p.task.id!==order.taskId){delete p.towerOrder;changed=true;continue;}
  if(p.position&&inStructureWorkReach(p.position,tower.cell)){
   if(p.task)cancelExclusiveTask(w,p);delete p.towerOrder;changed=true;
   if(tower.occupantId===undefined){clearOccupancy(w,p);tower.occupantId=p.id;notice(p,order.taskId,'Герой залез в сторожевую башню '+formatCoordinate(tower.cell)+'.');}
   else notice(p,order.taskId,'Сторожевая башня занята.');
   continue;
  }
  if(!p.task){delete p.towerOrder;changed=true;notice(p,order.taskId,'Не удалось подойти к сторожевой башне.');}
 }
 for(const t of w.towers){
  if(t.occupantId===undefined)continue;
  const p=w.players.find(q=>q.id===t.occupantId);
  if(!p||!p.joined||!p.deployed||p.deployedMapId!==w.map.id||p.lifeState!=='alive'||p.task!==null||!p.position||!inStructureWorkReach(p.position,t.cell)){delete t.occupantId;changed=true;}
 }
 // A tower attack order lasts while its hero sits in a watchtower and the chosen enemy is alive.
 for(const p of w.players){
  const target=towerTargetId(w,p);if(target===undefined)continue;
  if(!w.towers.some(t=>t.kind==='watchtower'&&t.occupantId===p.id)||!w.enemies.some(e=>e.id===target&&e.hp>0)){delete p.attackIntent;changed=true;}
 }
 return changed;
}
export function tdPlayerCommand(w:WorldState,p:PlayerRecord,command:PlayerCommand,taskId:string,c:GameConfig):Decision|undefined {
 if(command.type!=='build-tower'&&command.type!=='upgrade-tower')return undefined;
 if((w.phase!=='td-build'&&w.phase!=='td-assault')||w.map.kind!=='td')return refusal('WRONG_PHASE','Башни строятся и улучшаются только на карте TD.');
 if(p.lifeState!=='alive')return refusal('NOT_ALIVE','Строить и улучшать может только живой игрок.');
 if(!p.joined||!p.deployed||p.deployedMapId!==w.map.id||!p.position)return refusal('NOT_DEPLOYED','Игрок не развёрнут на текущей карте TD.');
 const reservations=w.reservations.filter(r=>r.taskId!==p.task?.id&&r.mapId===w.map.id);
 let cell=command.cell;
 if(!cell){
  const own=w.towers.filter(t=>t.ownerId===p.id);
  if(!own.length)return refusal('NO_TOWER','На карте нет ваших башен для улучшения.');
  const upgradeable=own.filter(t=>{const levels=towerDef(t.kind,c)?.levels,current=levels?.[t.level-1];return levels?.[t.level]&&current?.upgradeCost&&current.upgradeDurationGameMs;});
  if(!upgradeable.length)return refusal('MAX_LEVEL','Все ваши башни уже достигли максимального уровня.');
  const first=upgradeable.filter(t=>!reservations.some(r=>r.targetId===t.id||r.cell&&sameCell(r.cell,t.cell)))
   .sort((a,b)=>a.level-b.level||a.cell.y-b.cell.y||a.cell.x-b.cell.x)[0];
  if(!first)return refusal('TARGET_RESERVED','Все ваши башни, которые можно улучшить, уже зарезервированы.');
  cell=first.cell;
 }
 if(cell.x<0||cell.y<0||cell.x>=w.map.width||cell.y>=w.map.height)return refusal('OUT_OF_BOUNDS','Клетка вне карты TD.');
 if(command.type==='build-tower'){
  const kind=command.kind,def=towerDef(kind,c);if(!def)return refusal('INVALID_TOWER','Такой защиты нет в каталоге.');
  if(def.requiredSkill&&(p.skills[def.requiredSkill.skill]??0)<def.requiredSkill.rank){const have=p.skills[def.requiredSkill.skill]??0;return refusal('SKILL_REQUIRED',kind==='watchtower'?'Сторожевую башню строит герой со строительством '+def.requiredSkill.rank+' ранга и выше (у вас '+have+').':def.name+' строит герой с навыком ранга '+def.requiredSkill.rank+' и выше (у вас '+have+').');}
  const towerCapacity=Math.min(MAX_PUBLIC_TOWERS,towerCellCapacity(w.map)),pendingBuilds=w.players.filter(owner=>{const work=finiteWorkOf(owner.task);return work?.kind==='build'&&work.tower&&work.id!==p.task?.id;}).length;
  if(w.towers.length+pendingBuilds>=towerCapacity)return refusal('TOWER_LIMIT','Свободных клеток под башни на карте больше нет.');
  if(w.map.routes.some(route=>sameCell(route.spawn,cell)))return refusal('SPAWN_CELL','На входе маршрута строить нельзя.');
  if(w.map.routes.some(route=>sameCell(route.finish,cell)))return refusal('FINISH_CELL','На выходе маршрута строить нельзя.');
  if(!isRoadTowerKind(kind)&&(w.map.terrain[cellIndex(w.map.width,cell)]==='road'||w.map.routes.some(route=>route.cells.some(x=>sameCell(x,cell)))))return refusal('ROAD_CELL','На дороге маршрута ставят только шипы и ловушки.');
  if(w.map.terrain[cellIndex(w.map.width,cell)]==='blocked'||w.map.terrain[cellIndex(w.map.width,cell)]==='water')return refusal('BLOCKED_CELL','Клетка заблокирована.');
  if(!towerBuildCellAllowed(w.map,kind,cell))return refusal('NOT_BUILDABLE',isRoadTowerKind(kind)?'Шипы и ловушки ставятся только на дороге маршрута.':'Клетка не предназначена для строительства.');
  if(w.towers.some(t=>sameCell(t.cell,cell))||w.enemies.some(e=>Math.floor(e.position.x)===cell.x&&Math.floor(e.position.y)===cell.y))return refusal('OCCUPIED_CELL','Клетка занята башней или врагом.');
  if(reservations.some(r=>r.cell&&sameCell(r.cell,cell)))return refusal('RESERVED_CELL','Клетка зарезервирована другой задачей.');
  // 9.6 D11 Запасные чертежи: the first tower of the hero on this TD map costs 80%.
  const duration=structureDuration(def.buildDurationGameMs,p,c),cost=blueprintPrice(w,p,resource(def.cost)),task:FiniteTask={id:taskId,kind:'build',targetCell:{...cell},targetId:null,startedGameMs:w.gameMs,dueGameMs:w.gameMs+duration,mapId:w.map.id,phaseId:w.phaseId,escrow:cost,reservations:[taskId+'_cell'],output:{resources:{coins:0,ore:0,medkits:0},xp:0,skillRanks:{}},tower:{kind,expectedLevel:null,targetLevel:1}};
  const reserve={id:task.reservations[0]!,taskId,playerId:p.id,mapId:w.map.id,cell:{...cell},targetId:null},result=startStructureWork(w,p,task,c,[reserve]);
  if(result==='UNREACHABLE')return refusal(result,'До места строительства нет прохода.');
  if(result==='INSUFFICIENT_RESOURCES'){const old=p.task?taskEscrow(p.task):{coins:0,ore:0,medkits:0},available={coins:p.resources.coins+old.coins,ore:p.resources.ore+old.ore,medkits:p.resources.medkits+old.medkits};return refusal(result,'Недостаточно ресурсов: нужно '+costText(cost)+', доступно '+costText(available)+'.');}
  if(result!=='OK')return refusal(result,'Не удалось зарезервировать клетку строительства.');
  return builtinDecision({ok:true,code:'TOWER_BUILDING',message:(p.task?.kind==='move'?'Герой идёт строить: ':'Начато строительство: ')+def.name+' '+formatCoordinate(cell)+' ('+Math.ceil(duration/1000)+' с игры). Резерв: '+costText(cost)+'. `!отмена` вернёт его.',data:{entityId:taskId}});
 }
 const tower=w.towers.find(t=>sameCell(t.cell,cell));if(!tower)return refusal('NO_TOWER','На клетке нет башни для улучшения.');
 const def=towerDef(tower.kind,c),current=def?.levels[tower.level-1],next=def?.levels[tower.level];if(!def||!current)return refusal('INVALID_TOWER','Башня отсутствует в каталоге.');
 if(!next||!current.upgradeCost||!current.upgradeDurationGameMs)return refusal('MAX_LEVEL','Башня уже максимального уровня.');
 if(reservations.some(r=>r.targetId===tower.id))return refusal('TARGET_RESERVED','Башня зарезервирована другой задачей.');
 if(reservations.some(r=>r.cell&&sameCell(r.cell,cell)))return refusal('RESERVED_CELL','Клетка башни зарезервирована другой задачей.');
 const targetCost=towerUpgradeCostFor(p,tower,resource(current.upgradeCost),c),duration=structureDuration(current.upgradeDurationGameMs,p,c),task:FiniteTask={id:taskId,kind:'upgrade',targetCell:{...cell},targetId:tower.id,startedGameMs:w.gameMs,dueGameMs:w.gameMs+duration,mapId:w.map.id,phaseId:w.phaseId,escrow:targetCost,reservations:[taskId+'_cell',taskId+'_tower'],output:{resources:{coins:0,ore:0,medkits:0},xp:0,skillRanks:{}},tower:{kind:tower.kind,expectedLevel:tower.level,targetLevel:tower.level+1}};
 const reserve=[{id:task.reservations[0]!,taskId,playerId:p.id,mapId:w.map.id,cell:{...cell},targetId:null},{id:task.reservations[1]!,taskId,playerId:p.id,mapId:w.map.id,cell:null,targetId:tower.id}],result=startStructureWork(w,p,task,c,reserve);
 if(result==='UNREACHABLE')return refusal(result,'До башни нет прохода.');
 if(result==='INSUFFICIENT_RESOURCES'){const old=p.task?taskEscrow(p.task):{coins:0,ore:0,medkits:0},available={coins:p.resources.coins+old.coins,ore:p.resources.ore+old.ore,medkits:p.resources.medkits+old.medkits};return refusal(result,'Недостаточно ресурсов: нужно '+costText(targetCost)+', доступно '+costText(available)+'.');}
 if(result!=='OK')return refusal(result,'Не удалось зарезервировать башню для улучшения.');
 return builtinDecision({ok:true,code:'TOWER_UPGRADING',message:(p.task?.kind==='move'?'Герой идёт улучшать: ':'Начато улучшение ')+def.name+' '+formatCoordinate(cell)+' до уровня '+task.tower!.targetLevel+' ('+Math.ceil(duration/1000)+' с игры). Резерв: '+costText(targetCost)+'. `!отмена` вернёт его.',data:{entityId:taskId}});
}
