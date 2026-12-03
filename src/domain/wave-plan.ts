import {createHash} from 'node:crypto';
import type {EnemyKind} from '../shared/enemies.js';
import type {GameConfig,WaveTheme} from './config.js';
import type {WorldState} from './state.js';

type EnemyDefinition=GameConfig['combat']['enemies'][number];

/** A boss or other forced event may take at most this share of the wave budget; the rest is escort. */
export const FORCED_BUDGET_SHARE=0.8;

const hash01=(seed:string):number=>parseInt(createHash('sha256').update(seed).digest('hex').slice(0,13),16)/2**52;

/** The monsters the wave must contain (bosses, scheduled commanders), largest-first dropped when the budget cannot carry them with an escort. */
export function forcedKinds(wave:number,budget:number,cap:number,c:GameConfig):EnemyKind[] {
 const forced:EnemyKind[]=[];
 for(const event of c.combat.waves.events){
  if(wave<event.firstWave||(wave-event.firstWave)%event.every!==0)continue;
  const count=event.count+Math.floor((wave-event.firstWave)/event.scaleEvery);
  for(let i=0;i<count;i++)forced.push(event.kind);
 }
 const cost=(kind:EnemyKind)=>c.combat.enemies.find(e=>e.kind===kind)!.threatCost;
 forced.sort((a,b)=>cost(b)-cost(a)||(a<b?-1:a>b?1:0));
 let total=forced.reduce((sum,kind)=>sum+cost(kind),0);
 while(forced.length&&(total>budget*FORCED_BUDGET_SHARE||forced.length>cap-1)){total-=cost(forced.shift()!);}
 return forced;
}

/** Seeded theme of one wave: a weighted pick among the themes already open that have at least one unlocked kind with their tags. */
export function waveTheme(w:Pick<WorldState,'runId'|'waveId'|'wave'>,c:GameConfig,kinds:readonly EnemyDefinition[]):WaveTheme|undefined {
 const open=c.combat.waves.themes.filter(t=>t.fromWave<=w.wave&&(t.tags.length===0||kinds.some(k=>k.tags?.some(tag=>t.tags.includes(tag)))));
 if(!open.length)return undefined;
 const total=open.reduce((sum,t)=>sum+t.weight,0);let pick=hash01(JSON.stringify([w.runId,w.waveId,w.wave,'theme']))*total;
 for(const t of open){pick-=t.weight;if(pick<0)return t;}
 return open[open.length-1];
}
export const themeBoost=(def:EnemyDefinition,theme:WaveTheme|undefined):number=>theme&&def.tags?.some(tag=>theme.tags.includes(tag))?theme.boost:1;

/** A kind with a budget share can appear until its summed cost would pass that share of the wave budget (one is always allowed). */
export const shareCapped=(def:EnemyDefinition,count:number,budget:number):boolean=>def.maxBudgetShare!==undefined&&(count+1)*def.threatCost>Math.max(def.threatCost,def.maxBudgetShare*budget);

/** Places forced monsters into the shuffled order at evenly spread positions starting 30% into the wave. */
export function insertForced<T>(order:T[],forced:readonly T[]):T[] {
 const out=[...order];
 forced.forEach((kind,i)=>{const at=Math.min(out.length,Math.floor((order.length+forced.length)*(0.3+0.4*i/Math.max(1,forced.length))));out.splice(at,0,kind);});
 return out;
}
