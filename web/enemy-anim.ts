// Frame-by-frame monster animation: packed WebP strips from tools/art/pack_enemy_anim.py (public/art/enemies/<id>-walk|attack.webp + anim.json).
import {ENEMY_KINDS,type EnemyKind} from '../src/shared/enemies.js';

export interface EnemyClip{image:HTMLImageElement;frames:number}
export interface EnemyAnim{frame:number;walk:EnemyClip;attack:EnemyClip;hitFrame:number}
interface Meta{frame:number;walk:{frames:number};attack:{frames:number;hitFrame:number}}

/** One attack clip is played this fast once the hit lands (the clip is entered a little before its hit frame). */
export const ATTACK_FRAME_MS=60,ATTACK_LEAD_FRAMES=2;

const int=(v:unknown,min:number,max:number):number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=min&&v<=max?v:(()=>{throw new Error('ANIM_INVALID');})();
const isKind=(k:string):k is EnemyKind=>(ENEMY_KINDS as readonly string[]).includes(k);

/** Reads anim.json; entries of unknown kinds or with out-of-range numbers are rejected, never trusted. */
export function parseAnimMeta(value:unknown):Map<EnemyKind,Meta>{
 const out=new Map<EnemyKind,Meta>();
 const root=value as {monsters?:Record<string,Meta>}|null;
 if(typeof root!=='object'||root===null||typeof root.monsters!=='object'||root.monsters===null)throw new Error('ANIM_INVALID');
 for(const [kind,m] of Object.entries(root.monsters)){
  if(!isKind(kind))continue;
  const walk=int(m?.walk?.frames,1,64),attack=int(m?.attack?.frames,1,64);
  out.set(kind,{frame:int(m.frame,16,512),walk:{frames:walk},attack:{frames:attack,hitFrame:int(m.attack.hitFrame,0,attack-1)}});
 }
 return out;
}

/** Walk frame from the gait phase (0…4π = two steps = one cycle); a standing monster shows frame 0. */
export function walkFrame(phase:number,amplitude:number,frames:number):number{
 if(!(amplitude>0)||!Number.isFinite(phase))return 0;
 return Math.min(frames-1,Math.floor(((phase%(Math.PI*4))+Math.PI*4)%(Math.PI*4)/(Math.PI*4)*frames));
}

/** Attack frame for `sinceMs` after the hit (the shot effect), or null once the clip is over. */
export function attackFrame(sinceMs:number,frames:number,hitFrame:number):number|null{
 if(!Number.isFinite(sinceMs)||sinceMs<0)return null;
 const start=Math.max(0,hitFrame-ATTACK_LEAD_FRAMES),frame=start+Math.floor(sinceMs/ATTACK_FRAME_MS);
 return frame<frames?frame:null;
}

/** Which frame to draw: the attack clip right after a hit, else the walk cycle. */
export function pickFrame(anim:EnemyAnim,sinceMs:number|null,phase:number,amplitude:number):{clip:EnemyClip;index:number}{
 const hit=sinceMs===null?null:attackFrame(sinceMs,anim.attack.frames,anim.hitFrame);
 return hit!==null?{clip:anim.attack,index:hit}:{clip:anim.walk,index:walkFrame(phase,amplitude,anim.walk.frames)};
}

/** Best-effort: monsters whose strips fail to load simply keep their still sprite. */
export async function loadEnemyAnims(load:(url:string)=>Promise<HTMLImageElement>,fetchJson:(url:string)=>Promise<unknown>):Promise<Map<EnemyKind,EnemyAnim>>{
 const out=new Map<EnemyKind,EnemyAnim>();
 let meta:Map<EnemyKind,Meta>;
 try{meta=parseAnimMeta(await fetchJson('/art/enemies/anim.json'));}catch{return out;}
 await Promise.all([...meta].map(async([kind,m])=>{
  try{
   const [walk,attack]=await Promise.all([load(`/art/enemies/${kind}-walk.webp`),load(`/art/enemies/${kind}-attack.webp`)]);
   if(walk.naturalWidth!==m.frame*m.walk.frames||attack.naturalWidth!==m.frame*m.attack.frames||walk.naturalHeight!==m.frame||attack.naturalHeight!==m.frame)return;
   out.set(kind,{frame:m.frame,walk:{image:walk,frames:m.walk.frames},attack:{image:attack,frames:m.attack.frames},hitFrame:m.attack.hitFrame});
  }catch{/* keep the still sprite */}
 }));
 return out;
}
