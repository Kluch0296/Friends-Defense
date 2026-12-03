import type {EnemyView,ShotAnimation,ShotStyle} from '../shared/contracts.js';
import {SHOT_DURATION} from '../shared/shot-animation.js';
export {BLAST_ECHO_DELAY_GAME_MS} from '../shared/shot-animation.js';
import type {RailgunBeam} from './railgun.js';
import type {WorldState} from './state.js';

export interface PendingShot {
 sourceId:string;
 style:ShotStyle;
 firedGameMs:number;
 impactGameMs:number;
 targetIds:string[];
 damage:number;
 penetration?:number;
 /** Weapon interval captured when an active hero fired this shot. */
 practiceGameMs?:number;
 towerLevel?:number;
 beam?:RailgunBeam;
 /** The target the tower aimed at; a mortar's blast point is taken from it at impact. */
 primaryId?:string;
 /** A level-3 mortar's launch aim, used if its primary target is gone at impact. */
 aimAt?:{x:number;y:number};
 /** A mortar's second blast: the point fixed at the first impact; its targets are chosen when it lands. */
 blastAt?:{x:number;y:number};
 /** 9.6 Пепельный залп: this hero shot sets each target it hits on fire. */
 ignite?:true;
}

export function launchShot(w:WorldState,shot:Omit<PendingShot,'firedGameMs'|'impactGameMs'|'targetIds'>,primary:EnemyView,targets:readonly EnemyView[],options?:{visualOnly:true}):ShotAnimation {
 const step=50;
 // Leave a visible animation window after the pump that publishes an accelerated shot.
 const delay=Math.max(Math.ceil(SHOT_DURATION[shot.style]/step),2*w.speed)*step;
 const impactGameMs=w.gameMs+delay;
 if(!options?.visualOnly)(w.pendingShots??=[]).push({...shot,firedGameMs:w.gameMs,impactGameMs,targetIds:targets.map(enemy=>enemy.id)});
 // A shotgun's side pellets and a tesla's chain hops (in hop order) ride along after the primary aim.
 const aims=shot.style==='shotgun'||shot.style==='arc'?[primary,...targets.filter(enemy=>enemy.id!==primary.id)]:[primary];
 return {style:shot.style,impactGameMs,aims:aims.slice(0,3).map(enemy=>({id:enemy.id,position:{...enemy.position}})),...(shot.beam?{beamEnd:{...shot.beam.end}}:{})};
}

export function resolveShots(w:WorldState,impact:(shot:PendingShot,enemies:Map<string,EnemyView>)=>boolean):boolean {
 const shots=w.pendingShots;
 if(!shots?.length)return false;
 const remaining:PendingShot[]=[];
 let enemies:Map<string,EnemyView>|undefined,changed=false;
 for(const shot of shots){
  if(shot.impactGameMs>w.gameMs){remaining.push(shot);continue;}
  enemies??=new Map(w.enemies.map(enemy=>[enemy.id,enemy]));
  changed=impact(shot,enemies)||changed;
 }
 if(remaining.length)w.pendingShots=remaining;
 else delete w.pendingShots;
 return changed;
}
