import type {EnemyKind,EnemyView,MapView,Position} from '../shared/contracts.js';
import {enemyRadius} from '../shared/enemies.js';

export interface RailgunBeam {origin:Position;end:Position}

const hitRadius=(kind:EnemyKind):number=>enemyRadius(kind);

export function aimRailgun(origin:Position,target:Position,map:Pick<MapView,'width'|'height'>):RailgunBeam {
 const dy=target.y-origin.y;
 // Coincident actors aim east, toward the outpost's monster entry.
 const dx=target.x-origin.x||(dy===0?1:0);
 const tx=dx===0?Infinity:((dx>0?map.width:0)-origin.x)/dx;
 const ty=dy===0?Infinity:((dy>0?map.height:0)-origin.y)/dy;
 const t=Math.min(tx,ty);
 const end={
  x:tx<=ty?(dx>0?map.width:0):Math.max(0,Math.min(map.width,origin.x+t*dx)),
  y:ty<=tx?(dy>0?map.height:0):Math.max(0,Math.min(map.height,origin.y+t*dy)),
 };
 return {origin:{...origin},end};
}

export function* railgunTargets({origin,end}:RailgunBeam,enemies:Iterable<EnemyView>):IterableIterator<EnemyView> {
 const dx=end.x-origin.x,dy=end.y-origin.y,length=Math.hypot(dx,dy);
 if(length===0)return;
 const ux=dx/length,uy=dy/length;
 for(const enemy of enemies){
  if(enemy.hp<=0)continue;
  const x=enemy.position.x-origin.x,y=enemy.position.y-origin.y,forward=x*ux+y*uy;
  if(forward<0)continue;
  const lateral=x*uy-y*ux,pastEnd=Math.max(0,forward-length);
  if(lateral*lateral+pastEnd*pastEnd<=hitRadius(enemy.kind)**2+1e-9)yield enemy;
 }
}
