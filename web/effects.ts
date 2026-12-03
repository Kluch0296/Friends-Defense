import {isMeleeWeapon,WEAPON_COMMAND_NAMES,type PublicEvent,type PublicSnapshot,type Position,type ShotStyle,type TowerKind,type WeaponKind} from '../src/shared/contracts.js';
import {ECHO_BURST_GAME_MS,INTERPOLATION_DELAY_MS,SHOT_DURATION,shotEndGameMs,weaponShotStyle} from '../src/shared/shot-animation.js';
export {ECHO_BURST_GAME_MS};

/**
 * 8.4 (A7, V-6/R-1/R-2): the look of one shot. Heroes by weapon (pistol/shotgun/rifle, from the event text,
 * else the shooter's published weapon), towers by kind, the HD sentry turret like the machine gun.
 */
export interface TransientEffect {id:string;kind:PublicEvent['kind'];position:Position;source:Position|null;target:Position|null;sourceId:string|null;targetId:string|null;sourceKind:TowerKind|null;style:ShotStyle|null;pellets:{id:string;position:Position|null}[];wallMs:number;durationMs:number;amount:number|null;gameMs?:number;mutedFlash?:boolean;beamEnd?:Position;wave?:true;weaponKind?:WeaponKind;blast?:{at:Position;radiusCells:number;impactGameMs:number}}
const DURATION:Partial<Record<PublicEvent['kind'],number>>={shot:160,hit:110,kill:210,heal:220,revive:220,'bag-pickup':160,'bag-drop':180,'gear-return':220,build:180};
const MEDIC_WAVE_MS=1800;
const actorPosition=(s:PublicSnapshot,id:string|null):Position|null=>{
 if(id===null)return null;const player=s.players?.find(p=>p.id===id);if(player?.position)return player.position;
 const enemy=s.enemies?.find(e=>e.id===id);if(enemy)return enemy.position;const tower=s.towers?.find(t=>t.id===id);if(tower)return{x:tower.cell.x+.5,y:tower.cell.y+.5};const fort=s.forts?.find(f=>f.id===id&&f.mapId===s.map.id);if(fort)return{x:fort.cell.x+.5,y:fort.cell.y+.5};const wall=s.walls?.find(x=>x.id===id&&x.mapId===s.map.id);if(wall)return{x:wall.cell.x+.5,y:wall.cell.y+.5};if(s.core?.id===id&&s.core.mapId===s.map.id)return{x:s.core.cell.x+.5,y:s.core.cell.y+.5};return null;
};
export function shotStyle(s:PublicSnapshot,event:Pick<PublicEvent,'sourceId'|'text'>):ShotStyle{
 const tower=s.towers?.find(t=>t.id===event.sourceId);if(tower)return tower.kind in SHOT_DURATION?tower.kind as ShotStyle:'plain';
 const fort=s.forts?.find(f=>f.id===event.sourceId);if(fort)return fort.kind==='sentry'?'sentry':'plain';
 const player=s.players?.find(p=>p.id===event.sourceId);if(player){
  const token=event.text?.trim().toLowerCase();
  if(token&&isMeleeWeapon(token))return 'melee';
  if(token&&Object.hasOwn(WEAPON_COMMAND_NAMES,token))return weaponShotStyle(token as WeaponKind);
  const kind=player.combat?.weaponKind;
  return kind?weaponShotStyle(kind):'pistol';
 }
 return 'plain';
}

/**
 * Bounded, presentation-only effects from newly observed, current-lineage events.
 * 8.4 (A7, V-7): effect time is the renderer's interpolation clock (FrameBuffer.renderWall, ~200 ms behind the newest
 * frame, the same clock as positions), so an event is admitted while it is younger than its duration plus that delay
 * and is then visible for its whole duration instead of the part left after publication.
 */
export class EffectBuffer {
 private epoch='';private mapId='';private phaseId='';private paused=false;
 private players=new Map<string,{motionEpoch:number;lifeState:string;deployed:boolean}>();private seen=new Set<string>();private lastVisualAt=new Map<string,number>();private effects:TransientEffect[]=[];
 reset(snapshot:PublicSnapshot){this.epoch=snapshot.sessionEpoch;this.mapId=snapshot.map.id;this.phaseId=snapshot.run.phaseId;this.paused=snapshot.paused;this.players=new Map(snapshot.players.map(p=>[p.id,{motionEpoch:p.motionEpoch,lifeState:p.lifeState,deployed:p.deployed}]));this.seen.clear();this.lastVisualAt.clear();this.effects=[];for(const event of snapshot.events)if(!event.shot||shotEndGameMs(event.shot)<=snapshot.gameMs)this.seen.add(event.id);}
 accept(snapshot:PublicSnapshot,reconnect=false,reducedMotion=false):void{
  const presentActors=new Set(snapshot.players.map(p=>p.id));
  const changedActors=new Set([
   ...snapshot.players.filter(p=>{const old=this.players.get(p.id);return old&&(old.lifeState!==p.lifeState||old.deployed!==p.deployed);}).map(p=>p.id),
   ...[...this.players.keys()].filter(id=>!presentActors.has(id)),
  ]);
  const motionDiscontinuity=snapshot.players.some(p=>{const old=this.players.get(p.id);return old&&old.motionEpoch!==p.motionEpoch;});
  const discontinuity=reconnect||!this.epoch||snapshot.sessionEpoch!==this.epoch||snapshot.map.id!==this.mapId||snapshot.run.phaseId!==this.phaseId;
  if(discontinuity)this.reset(snapshot);
  const resetLegacy=discontinuity||motionDiscontinuity||snapshot.paused!==this.paused;
  this.paused=snapshot.paused;
  if(resetLegacy||changedActors.size)this.effects=this.effects.filter(effect=>effect.gameMs!==undefined||!resetLegacy&&!changedActors.has(effect.sourceId??'')&&!changedActors.has(effect.targetId??''));
  const events=snapshot.events;
  for(const event of events){
   if(this.seen.has(event.id))continue;
   this.remember(event.id);
   if(reducedMotion||!event.position||event.mapId!==snapshot.map.id||event.phaseId!==snapshot.run.phaseId)continue;
   const token=event.kind==='shot'?event.text.trim().toLowerCase():'';
   const weapon=Object.hasOwn(WEAPON_COMMAND_NAMES,token)?{weaponKind:token as WeaponKind}:{};
   if(event.shot?.blast){
    // A mortar echo: no shooter and no target, a fixed point; it is drawn from now until ECHO_BURST_GAME_MS after it lands, never muted.
    const blast=event.shot.blast,end=shotEndGameMs(event.shot);if(end<=snapshot.gameMs)continue;
    const startGameMs=Math.max(event.gameMs,snapshot.gameMs);
    this.effects.push({id:event.id,kind:'shot',position:{...blast.at},source:{...blast.at},target:{...blast.at},sourceId:event.sourceId,targetId:null,sourceKind:null,style:'mortar',pellets:[],wallMs:event.wallMs,
     gameMs:startGameMs,durationMs:end-startGameMs,amount:event.amount,blast:{at:{...blast.at},radiusCells:blast.radiusCells,impactGameMs:event.shot.impactGameMs}});
    continue;
   }
   if(event.shot){
    if(event.shot.impactGameMs<=snapshot.gameMs)continue;
    const [primary,...pellets]=event.shot.aims;
    // Several simulation steps may precede the same publication at increased speed.
    const startGameMs=Math.max(event.gameMs,snapshot.gameMs);
    this.effects.push({id:event.id,kind:'shot',position:event.position,source:event.position,target:primary!.position,
     sourceId:event.sourceId,targetId:event.targetId,sourceKind:null,style:event.shot.style,pellets,wallMs:event.wallMs,
     gameMs:startGameMs,durationMs:event.shot.impactGameMs-startGameMs,amount:event.amount,...weapon,mutedFlash:!this.admitFlash(event),...(event.shot.beamEnd?{beamEnd:event.shot.beamEnd}:{})});
    continue;
   }
   if(resetLegacy)continue;
   const wave=event.kind==='heal'&&event.text==='medic-wave',style=event.kind==='shot'?shotStyle(snapshot,event):null,durationMs=wave?MEDIC_WAVE_MS:style?SHOT_DURATION[style]:DURATION[event.kind];
   if(durationMs===undefined)continue;
   const shooter=event.kind==='shot'?snapshot.players.find(p=>p.id===event.sourceId):undefined;
   const sourceTower=event.kind==='shot'?snapshot.towers?.find(t=>t.id===event.sourceId):undefined,sourceFort=event.kind==='shot'?snapshot.forts?.find(f=>f.id===event.sourceId&&f.mapId===snapshot.map.id):undefined,sourceEnemy=event.kind==='shot'?snapshot.enemies?.find(e=>e.id===event.sourceId):undefined;
   if(event.kind==='shot'&&!(shooter?.lifeState==='alive'&&shooter.deployed||sourceTower||!!sourceFort&&sourceFort.hp>0||!!sourceEnemy&&sourceEnemy.hp>0))continue;
   if(shooter&&changedActors.has(shooter.id))continue;const age=snapshot.serverWallMs-event.wallMs;if(age<0||age>durationMs+INTERPOLATION_DELAY_MS)continue;if(!wave&&!this.admitFlash(event))continue;
   // A melee target killed in this frame has already left the actor list. Its paired hit gives the contact point.
   const contact=style==='melee'?events.find(e=>e.kind==='hit'&&e.sourceId===event.sourceId&&e.targetId===event.targetId&&e.gameMs===event.gameMs&&e.phaseId===event.phaseId)?.position:null;
   const source=event.kind==='shot'?event.position:null,target=event.kind==='shot'?actorPosition(snapshot,event.targetId)??contact??null:null,sourceKind=event.kind==='shot'?sourceTower?.kind??null:null;
   // A shotgun publishes one shot (the primary target) and one hit per pellet target at the same instant; the other hit targets become side pellets.
   const pellets=style==='shotgun'?events.filter(e=>e.kind==='hit'&&e.sourceId===event.sourceId&&e.wallMs===event.wallMs&&e.targetId!==null&&e.targetId!==event.targetId).slice(0,2).map(e=>({id:e.targetId!,position:actorPosition(snapshot,e.targetId)??(e.position?{...e.position}:null)})):[];
   this.effects.push({id:event.id,kind:event.kind,position:{...event.position},source:source?{...source}:null,target:target?{...target}:null,sourceId:event.sourceId,targetId:event.targetId,sourceKind,style,pellets,wallMs:event.wallMs,durationMs,amount:event.amount,...weapon,...(wave?{wave:true as const}:{})});
  }
  this.players=new Map(snapshot.players.map(p=>[p.id,{motionEpoch:p.motionEpoch,lifeState:p.lifeState,deployed:p.deployed}]));this.effects=this.effects.filter(effect=>effect.gameMs===undefined?snapshot.serverWallMs-effect.wallMs<=effect.durationMs+INTERPOLATION_DELAY_MS:snapshot.gameMs<effect.gameMs+effect.durationMs).slice(-48);
 }
 private admitFlash(event:PublicEvent):boolean {
  const cell=event.position!;
  const keys=[event.sourceId&&'source:'+event.sourceId,event.targetId&&'target:'+event.targetId,'cell:'+Math.floor(cell.x)+':'+Math.floor(cell.y)].filter((x):x is string=>!!x);
  if(keys.some(key=>event.wallMs-(this.lastVisualAt.get(key)??-Infinity)<334))return false;
  for(const key of keys)this.lastVisualAt.set(key,event.wallMs);
  while(this.lastVisualAt.size>512)this.lastVisualAt.delete(this.lastVisualAt.keys().next().value!);
  return true;
 }
 private remember(id:string){this.seen.add(id);if(this.seen.size>512)this.seen.delete(this.seen.values().next().value!);}
 active(serverWallMs:number,reducedMotion=false,gameMs=0):TransientEffect[]{
  if(reducedMotion)return [];
  return this.effects.filter(effect=>{
   const age=effect.gameMs===undefined?serverWallMs-effect.wallMs:gameMs-effect.gameMs;
   return age>=0&&age<effect.durationMs;
  });
 }
}
