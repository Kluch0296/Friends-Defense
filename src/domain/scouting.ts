import type {ScoutingView} from '../shared/contracts.js';
import type {GameConfig} from './config.js';
import type {PlayerRecord,WorldState} from './state.js';
import {applyDifficultyPatch,cheapestEnemyKind,currentThreatLock,mixWeight,unlockedEnemies} from './difficulty.js';
import {themeBoost,waveTheme} from './wave-plan.js';
import {TALENT,hasTalent,isLeaderKind} from './talent-effects.js';
// Epic 9 ticket 6 D12: Разведчик, Следопыт and Связист. Everything here only reads the world and the config; the
// wave generator never calls it, so a forecast cannot change the wave.

export type WaveForecast=NonNullable<ScoutingView['forecast']>;
/** Preparation forecast for the wave being prepared: the same theme function and inputs the TD schedule uses, the three kinds with the
 * largest mix weight, and the leaders and bosses scheduled by the wave events. */
export function waveForecast(w:WorldState,c:GameConfig):WaveForecast {
 const coefficients=(w.pendingDifficulty?applyDifficultyPatch(c,w.pendingDifficulty):c).difficulty;
 const kinds=unlockedEnemies(w.wave,c),theme=waveTheme(w,c,kinds),cheapest=cheapestEnemyKind(kinds);
 const ranked=kinds.map(k=>({kind:k.kind,weight:mixWeight(k,w.wave,cheapest,coefficients)*themeBoost(k,theme)})).filter(x=>x.weight>0)
  .sort((a,b)=>b.weight-a.weight||(a.kind<b.kind?-1:a.kind>b.kind?1:0)).slice(0,3).map(x=>x.kind);
 const leaders=[...new Set(c.combat.waves.events.filter(e=>w.wave>=e.firstWave&&(w.wave-e.firstWave)%e.every===0).map(e=>e.kind))];
 return {wave:w.wave,theme:theme?.name??null,kinds:ranked,leaders};
}
/** The exact counts, only once the current wave is locked (TD start) and never in Preparation. */
export function lockedComposition(w:WorldState):ScoutingView['composition'] {
 const lock=currentThreatLock(w);
 if(w.phase==='preparation'||!lock||lock.waveId!==w.waveId||lock.runId!==w.runId)return null;
 return lock.composition.filter(e=>e.count>0).map(e=>({kind:e.kind,count:e.count}));
}
/** Следопыт on the TD map: the entrances with the most scheduled monsters and the game time until the first leader or boss appears. */
export function trackerReport(w:WorldState):Pick<ScoutingView,'entrances'|'leaderDueGameMs'> {
 const r=w.tdRuntime;
 if((w.phase!=='td-build'&&w.phase!=='td-assault')||w.map.kind!=='td'||!r||r.mapId!==w.map.id)return {entrances:null,leaderDueGameMs:null};
 const schedule=[...r.schedule,...(r.adminSchedule??[])],counts=new Map<string,number>();
 for(const e of schedule)counts.set(e.routeId,(counts.get(e.routeId)??0)+1);
 const most=Math.max(0,...counts.values());
 const entrances=w.map.routes.filter(route=>most>0&&counts.get(route.id)===most).map(route=>({routeId:route.id,cell:{x:route.spawn.x,y:route.spawn.y},count:most}));
 let leaderDueGameMs:number|null=null;
 if(w.phase==='td-build'){
  const offsets=schedule.filter(e=>isLeaderKind(e.kind)).map(e=>e.dueOffsetGameMs);
  if(offsets.length)leaderDueGameMs=Math.max(0,(w.phaseDueGameMs??w.gameMs)-w.gameMs)+Math.min(...offsets);
 }else{
  const due=w.enemySchedule.filter(e=>e.outcome==='scheduled'&&isLeaderKind(e.kind)).map(e=>e.dueGameMs);
  if(due.length)leaderDueGameMs=Math.max(0,Math.min(...due)-w.gameMs);
 }
 return {entrances:entrances.length?entrances:null,leaderDueGameMs};
}
/** What this hero sees: their own Разведчик / Следопыт, or, while a squad member holds Связист, what every squad scout sees. */
export function scoutingView(w:WorldState,p:PlayerRecord,c:GameConfig,forecastOf:()=>WaveForecast=()=>waveForecast(w,c)):ScoutingView|undefined {
 const squad=w.players.filter(q=>q.joined),signal=p.joined&&squad.some(q=>hasTalent(q,TALENT.signaller));
 const ownScout=hasTalent(p,TALENT.scout),ownTracker=hasTalent(p,TALENT.tracker);
 const scout=ownScout||signal&&squad.some(q=>hasTalent(q,TALENT.scout)),tracker=ownTracker||signal&&squad.some(q=>hasTalent(q,TALENT.tracker));
 if(!scout&&!tracker)return undefined;
 const track=tracker?trackerReport(w):{entrances:null,leaderDueGameMs:null};
 return {forecast:scout&&w.phase==='preparation'?forecastOf():null,composition:scout?lockedComposition(w):null,entrances:track.entrances,leaderDueGameMs:track.leaderDueGameMs,shared:scout&&!ownScout||tracker&&!ownTracker};
}
