import type {GameConfig} from './config.js';
import {emptyStats,type WorldState} from './state.js';
import type {CustodyEntry,WaveStats} from '../shared/contracts.js';
import {cancelExclusiveTask} from './tasks.js';
import {resetRunEconomy,foldFinishedHistory,DEPARTURE_POLICY} from './economy.js';
import type {DeparturePolicy} from './economy.js';
import {awardWaveVictory,resetRunLevel} from './progression.js';
import {isActive} from './difficulty.js';
import {rotateContribution} from './speedup.js';
import {runOutcomeEventId,runOutcomePreparationPhaseId} from './td-event-identity.js';
import {generateCamp} from './map.js';
import {findHeroPath} from './hero-path.js';
import {createWalls,createCore} from './home-defense.js';
import {HD_DETOUR_COUNTER_PREFIX,HD_ARRIVAL_COUNTER_PREFIX} from './hd-detour-keys.js';
import {evacuateAtBattleEnd} from './medical.js';
import {settleBattleGear} from './gear-settlement.js';
import {removeFromRoster} from './departure.js';
import {createWaveContributions,settleWaveLeaderboard} from './wave-leaderboards.js';
import {TALENT_COUNTER_PREFIX,grantPreparationSupplies} from './talent-effects.js';

const HD_COUNTER_PREFIXES=[HD_DETOUR_COUNTER_PREFIX,HD_ARRIVAL_COUNTER_PREFIX,'hd_enemy_','hd_sentry_','hd_batch',TALENT_COUNTER_PREFIX];
/** Drops the battle-scoped HD counters: old detour and arrival counters, batch spawn counters, enemy attack timers and sentry timers. */
function clearHDCounters(w:WorldState):void {w.counters=Object.fromEntries(Object.entries(w.counters).filter(([key])=>!HD_COUNTER_PREFIXES.some(prefix=>key.startsWith(prefix))));}
/** Commits one natural terminal result after a complete HD fixed step. Empty HD
 * handoffs are intentionally observed here, after their T0 commit. */
export function settleRunOutcome(w:WorldState,config:GameConfig,custody:CustodyEntry[],newId:(prefix:string)=>string,policy:DeparturePolicy=DEPARTURE_POLICY,admin?:{requestId:string;defeat:boolean}):boolean {
 if(w.phase!=='hero-defense'||w.phaseDueGameMs!==null)return false;
 const defeat=admin?.defeat??w.core.hp<=0,victory=admin!==undefined||w.enemies.length===0&&w.leaks.length===0;
 if(!defeat&&!victory)return false;
 if(admin)w.stats.adminResolved+=w.enemies.length+w.leaks.length;
 const eligible=w.players.filter(p=>p.joined&&p.eligibleWaveId===w.waveId&&p.excludedWaveId!==w.waveId).map(p=>p.id).sort();
 const oldRun=w.runId,oldWave=w.wave,oldWaveId=w.waveId;
 rotateContribution(w);
 let outcomeStats:WaveStats;
 const nextRun=defeat?newId('run_'):oldRun,nextWave=defeat?1:oldWave+1,nextWaveId=newId('wave_');
 let nextMapId:string;
 if(defeat){nextMapId=newId('map_');}
 else nextMapId=w.homeMap.id;
 const eventId=runOutcomeEventId(oldRun,oldWaveId),nextPhaseId=runOutcomePreparationPhaseId(eventId);
 if((w.tdOutcome?.transferred??0)>0||w.stats.hdKilled>0||w.enemies.length>0||w.leaks.length>0||(w.counters.adminSpawns??0)>0){if(!w.waveContributions)w.waveContributions=createWaveContributions();w.waveContributions.hdCombat=true;}
 const settledLeaderboard=settleWaveLeaderboard(w,oldWaveId,oldWave,nextPhaseId);
 // Refund every task through its existing escrow authority before relocating.
 for(const p of w.players){cancelExclusiveTask(w,p);delete p.attackIntent;delete p.defensePositionOrderPhaseId;delete p.repairOrder;delete p.buildOrder;if(defeat)delete p.selfHealOrder;}
 // Still-wounded heroes are evacuated to hospital (medical.ts), then every battle-bound item settles once (gear-settlement.ts) while the
 // source battle, bags and carriers still exist; a defeat's run reset below only handles what remains.
 const evacuated=new Set<string>();for(const p of w.players)if(evacuateAtBattleEnd(w,p,config,eventId,custody,kind=>newId(kind+'_'),!defeat,policy))evacuated.add(p.id);
 w.reservations=[];
 delete w.pendingShots;
 delete w.hdMonsterRoutes;
 delete w.hdEffects;
 settleBattleGear(w,defeat?'defeat':'victory',evacuated,eventId,config,custody,kind=>newId(kind+'_'),policy);
 if(defeat){
  // Apply the defeat to the roster that finished the battle before processing departures: the run economy and the run level, XP and level HP reset together.
  for(const p of w.players){
   const result=resetRunEconomy(w,p,eventId,config,{custodyInserts:custody},kind=>newId(kind+'_'));
   w.stats.gearLost+=result.lostItemIds.length;
   resetRunLevel(p,config);
  }
 }else awardWaveVictory(w,eligible,config,p=>isActive(p,w,config));
 for(const p of w.players)if(p.leavePending)removeFromRoster(w,p);
 if(defeat){
  const map=generateCamp(nextMapId,config);w.map=map;w.homeMap=structuredClone(map);
  w.runId=nextRun;w.wave=1;w.waveId=nextWaveId;w.phaseId=nextPhaseId;w.phase='preparation';w.phaseStartedGameMs=w.gameMs;w.phaseDueGameMs=w.gameMs+config.phases.preparationGameMs;
  w.walls=createWalls(map,nextRun,config);w.core=createCore(map,nextRun,config);
  w.enemies=[];w.towers=[];w.forts=[];w.bags=[];w.enemySchedule=[];w.leaks=[];delete w.tdRuntime;delete w.tdBaseline;delete w.tdOutcome;delete w.hdKillEventIds;
  const entry=map.entryCells[0]!;for(const p of w.players){if(p.lifeState==='alive')p.hp=p.maxHp;const deploy=p.joined&&p.lifeState==='alive';p.deployed=deploy;p.deployedMapId=deploy?map.id:null;p.position=deploy?{x:entry.x+.5,y:entry.y+.5}:null;p.anchor=deploy?{...entry}:null;p.defenseAnchor=deploy?{...entry}:null;p.motionEpoch++;p.eligibleWaveId=deploy?nextWaveId:null;p.excludedWaveId=null;p.reviveCountThisWave=0;p.cooldowns={};}
  outcomeStats=structuredClone(w.stats);w.teamReserve=0;w.remainderCursor=0;clearHDCounters(w);delete w.counters.adminSpawns;w.stats=emptyStats();
 } else {
  w.runId=oldRun;w.wave=nextWave;w.waveId=nextWaveId;w.phaseId=nextPhaseId;w.phase='preparation';w.phaseStartedGameMs=w.gameMs;w.phaseDueGameMs=w.gameMs+config.phases.preparationGameMs;
  w.map=structuredClone(w.homeMap);w.enemies=[];w.towers=[];w.enemySchedule=[];w.leaks=[];delete w.tdRuntime;delete w.tdBaseline;delete w.tdOutcome;delete w.hdKillEventIds;
  w.bags=[];clearHDCounters(w);outcomeStats=structuredClone(w.stats);
  for(const p of w.players){delete p.cooldowns.hdAttack;const allowed=p.joined&&p.lifeState==='alive';if(allowed){const entry=w.homeMap.entryCells[0]!,preferred=p.defenseAnchor,cell=preferred&&findHeroPath(w,w.homeMap,entry,preferred)?preferred:entry;p.eligibleWaveId=nextWaveId;p.excludedWaveId=null;p.deployed=true;p.deployedMapId=w.homeMap.id;p.position={x:cell.x+.5,y:cell.y+.5};p.anchor={...cell};p.defenseAnchor={...cell};p.motionEpoch++;p.reviveCountThisWave=0;}else{p.eligibleWaveId=null;p.deployed=false;p.deployedMapId=null;p.position=null;p.anchor=null;}}
  delete w.counters.adminSpawns;w.stats=emptyStats(w.teamReserve);
  // 9.6 D10: Интендант and Полевая аптечка at the start of the next Preparation (after a defeat the talents are gone).
  grantPreparationSupplies(w);
 }
 w.settledLeaderboard=settledLeaderboard;w.waveContributions=createWaveContributions();
 w.recentWaves=[...w.recentWaves,{waveId:oldWaveId,wave:oldWave,outcome:defeat?'defeat' as const:'victory' as const,stats:outcomeStats}].slice(-20);
 foldFinishedHistory(w);
 return true;
}
