import {randomUUID} from 'node:crypto';
import type {GameConfig} from './config.js';
import type {ItemInstance,PlayerRecord,WorldState} from './state.js';
import {emptyStats} from './state.js';
import {generateCamp} from './map.js';
import {createWalls,createCore} from './home-defense.js';
import {ensureStarterLoadout} from './economy.js';
import type {CustodyEntry} from '../shared/contracts.js';
import {createWaveContributions} from './wave-leaderboards.js';

/**
 * One-off full wipe (2026-11-22, the bestiary release): a saved world whose `wipeEpoch` differs from this value is started over exactly once,
 * as after a defeat but also resetting every profile. Raising the value wipes every world again at its next load; a new world carries the
 * current value from the start. Roster, names and identities stay; everything else a hero earned goes.
 */
export const WIPE_EPOCH='2026-11-22-bestiary';

const newId=(prefix:string)=>prefix+'_'+randomUUID();

/** A level-1 profile of an existing hero: same id, name, roster place and passivity, nothing earned. */
function freshProfile(old:Partial<PlayerRecord>,config:GameConfig,wallMs:number):PlayerRecord {
 const stays=old.joined===true&&old.leavePending!==true;
 return {
  id:String(old.id),name:typeof old.name==='string'?old.name:'Защитник',level:1,xp:0,skills:{shooting:0,endurance:0,medicine:0,construction:0},
  hp:config.starter.hp,maxHp:config.starter.hp,role:'defense',resources:{coins:config.starter.coins,ore:config.starter.ore,medkits:config.starter.medkits},
  joined:stays,deployed:false,manualPassive:old.manualPassive===true,lastEngagementWallMs:typeof old.lastEngagementWallMs==='number'?old.lastEngagementWallMs:wallMs,
  position:null,anchor:null,defenseAnchor:null,motionEpoch:0,task:null,lifeState:'alive',recoveryReady:false,bleedDueGameMs:null,
  hospitalAdmissionWallMs:null,hospitalUntilWallMs:null,eligibleWaveId:null,excludedWaveId:null,deployedMapId:null,unlocks:['pistol'],achievements:[],
  reviveCountThisWave:0,cooldowns:{},
  ...(old.manualPassive===true&&typeof old.manualPassiveSinceWallMs==='number'&&Number.isSafeInteger(old.manualPassiveSinceWallMs)&&old.manualPassiveSinceWallMs>=0
   ?{manualPassiveSinceWallMs:old.manualPassiveSinceWallMs}:{}),
  ...(old.synthetic===true?{synthetic:true as const,...(typeof old.syntheticActorId==='string'?{syntheticActorId:old.syntheticActorId}:{})}:{}),
 };
}

/**
 * Starts the world over in place: a new run on a new camp at wave 1 in Preparation, no towers, forts, bags, enemies or history; every hero (on the roster or
 * not) is back to level 1 with starting supplies and a starter loadout, and heroes on the roster stand at the camp entrance. Returns whether it ran.
 * Works on a raw saved world (it may be invalid under the current rules), so it reads only the few player fields it keeps.
 */
export function wipeWorld(raw:unknown,config:GameConfig,custody:CustodyEntry[]=[]):boolean {
 const w=raw as WorldState;
 if(!w||typeof w!=='object'||!Array.isArray(w.players))return false;
 const gameMs=w.gameMs,wallMs=w.lastObservedWallMs;
 const runId=newId('run'),waveId=newId('wave'),phaseId=newId('phase'),map=generateCamp(newId('map'),config);
 const old=w.players as Partial<PlayerRecord>[];
 const players=old.filter(p=>p&&typeof p.id==='string').map(p=>freshProfile(p,config,wallMs));
 const fresh={
  runId,waveId,phaseId,wave:1,phase:'preparation' as const,phaseStartedGameMs:gameMs,phaseDueGameMs:gameMs+config.phases.preparationGameMs,
  map,homeMap:structuredClone(map),players,items:[] as ItemInstance[],starterGrants:[] as WorldState['starterGrants'],
  walls:createWalls(map,runId,config),core:createCore(map,runId,config),enemies:[],towers:[],forts:[],bags:[],stats:emptyStats(),
  difficulty:{lockedWaveId:null,rawBudget:0,lockedBudget:0,previousBudget:0,active:0,passive:0,living:0,wounded:0,hospitalized:0,deployable:0,effectivePlayers:0,defensePower:0,powerFactor:1,capReason:null,coefficients:{},composition:[]},
  events:[],recentWaves:[],counters:{},remainderCursor:0,teamReserve:0,reservations:[],enemySchedule:[],leaks:[],waveContributions:createWaveContributions(),wipeEpoch:WIPE_EPOCH,
 };
 for(const key of ['wall','settledLeaderboard','lastTDSemanticFingerprint','tdRuntime','tdBaseline','tdOutcome','hdKillEventIds','threatLock','pendingDifficulty','pendingShots','hdMonsterRoutes'])delete (w as unknown as Record<string,unknown>)[key];
 Object.assign(w,fresh);
 const entry=map.entryCells[0]!;
 for(const p of w.players){
  if(p.joined){p.deployed=true;p.deployedMapId=map.id;p.position={x:entry.x+.5,y:entry.y+.5};p.anchor={...entry};p.eligibleWaveId=waveId;}
  p.defenseAnchor={...entry};
  ensureStarterLoadout(w,p,'wipe:'+WIPE_EPOCH+':'+p.id,config,{custodyInserts:custody},prefix=>prefix+'_'+randomUUID());
 }
 return true;
}
