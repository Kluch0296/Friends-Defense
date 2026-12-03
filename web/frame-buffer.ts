import type {PublicSnapshot,Position} from '../src/shared/contracts.js';
import {isPublicSnapshot} from '../src/shared/validation.js';
import {INTERPOLATION_DELAY_MS,shotEndGameMs} from '../src/shared/shot-animation.js';
export {INTERPOLATION_DELAY_MS};
const sameBattle=(a:PublicSnapshot,b:PublicSnapshot)=>a.sessionEpoch===b.sessionEpoch&&a.map.id===b.map.id&&a.run.phaseId===b.run.phaseId;
const sameScene=(a:PublicSnapshot,b:PublicSnapshot)=>sameBattle(a,b)&&a.paused===b.paused;
function interpolatePositions(snapshot:PublicSnapshot,neighbour:PublicSnapshot|null,t:number):Map<string,Position> {
 const positions=new Map<string,Position>();
 const players=new Map(neighbour?.players.map(p=>[p.id,p]));
 const enemies=new Map(neighbour?.enemies.map(e=>[e.id,e]));
 const blend=(p:Position,q:Position):Position=>({x:p.x+(q.x-p.x)*t,y:p.y+(q.y-p.y)*t});
 for(const p of snapshot.players){
  if(!p.position)continue;
  const q=players.get(p.id);
  const smooth=!snapshot.paused&&q?.position&&q.motionEpoch===p.motionEpoch&&q.lifeState===p.lifeState&&q.deployed===p.deployed;
  positions.set(p.id,smooth?blend(p.position,q.position!):{...p.position});
 }
 for(const e of snapshot.enemies){
  const q=enemies.get(e.id);
  positions.set(e.id,!snapshot.paused&&q?blend(e.position,q.position):{...e.position});
 }
 return positions;
}

export class FrameBuffer {
 private sceneFrames:PublicSnapshot[]=[];private sceneWall=-Infinity;
 private lastShotEndGameMs=0;private shotEndFrameWallMs=-Infinity;
 latest:PublicSnapshot|null=null;previous:PublicSnapshot|null=null;received=0;private retired=new Set<string>();private offset=0;private frozen=new Map<string,Position>();
 accept(input:unknown,now:number,reset=false):boolean {
 if(!isPublicSnapshot(input))return false;const snapshot=structuredClone(input);
 if(this.retired.has(snapshot.sessionEpoch)||this.latest&&snapshot.sessionEpoch!==this.latest.sessionEpoch&&!reset)return false;
 if(this.latest&&snapshot.sessionEpoch===this.latest.sessionEpoch&&snapshot.seq<=this.latest.seq)return false;
 const incompatible=reset||!this.latest||!sameScene(snapshot,this.latest);
 if(this.latest&&snapshot.sessionEpoch!==this.latest.sessionEpoch){this.retired.add(this.latest.sessionEpoch);if(this.retired.size>32)this.retired.delete(this.retired.values().next().value!);}
 if(reset){this.sceneFrames=[];this.sceneWall=-Infinity;this.lastShotEndGameMs=0;this.shotEndFrameWallMs=-Infinity;}
 if(this.lastShotEndGameMs&&(snapshot.gameMs>=this.lastShotEndGameMs||this.latest&&!sameBattle(snapshot,this.latest))){
  this.shotEndFrameWallMs=snapshot.serverWallMs;
  this.lastShotEndGameMs=0;
 }
 for(const event of snapshot.events){
  if(!event.shot||event.mapId!==snapshot.map.id||event.phaseId!==snapshot.run.phaseId)continue;
  const end=shotEndGameMs(event.shot);
  if(end>snapshot.gameMs)this.lastShotEndGameMs=Math.max(this.lastShotEndGameMs,end);
 }
 if(this.sceneFrames.at(-1)?.serverWallMs===snapshot.serverWallMs)this.sceneFrames.pop();
 this.sceneFrames.push(snapshot);
 if(this.sceneFrames.length>32)this.sceneFrames.shift();
 this.previous=incompatible?null:this.latest;this.latest=snapshot;this.received=now;this.offset=now-snapshot.serverWallMs;this.frozen.clear();return true;
 }
 positions(now:number):Map<string,Position> {
 const latest=this.latest;const positions=new Map<string,Position>();if(!latest)return positions;
 if(now-this.received>250&&this.frozen.size)return new Map(this.frozen);
 const renderWall=now-this.offset-INTERPOLATION_DELAY_MS;const previous=this.previous;
 const alpha=previous?Math.max(0,Math.min(1,(renderWall-previous.serverWallMs)/(latest.serverWallMs-previous.serverWallMs||1))):1;
 const interpolated=interpolatePositions(latest,previous,1-alpha);
 if(now-this.received>250)this.frozen=new Map(interpolated);return interpolated;
 }
 // HP, actor removal and phase changes follow the same timeline as the shot effects.
 scene(now:number):{snapshot:PublicSnapshot;positions:Map<string,Position>;wallMs:number;gameMs:number}|null {
  if(!this.latest)return null;
  const wallMs=Math.max(this.sceneWall,this.renderWall(now));this.sceneWall=wallMs;
  if(!this.lastShotEndGameMs&&wallMs>=this.shotEndFrameWallMs){
   this.sceneFrames=[this.latest];
   return {snapshot:this.latest,positions:this.positions(now),wallMs,gameMs:this.latest.gameMs};
  }
  let snapshot=this.sceneFrames[0]!,next:PublicSnapshot|undefined;
  for(const frame of this.sceneFrames){
   if(frame.serverWallMs>wallMs){if(frame!==snapshot)next=frame;break;}
   snapshot=frame;
  }
  const consumed=this.sceneFrames.indexOf(snapshot);
  if(consumed>0)this.sceneFrames.splice(0,consumed);
  const t=next?Math.max(0,(wallMs-snapshot.serverWallMs)/(next.serverWallMs-snapshot.serverWallMs)):0;
  const gameMs=next?snapshot.gameMs+(next.gameMs-snapshot.gameMs)*t:snapshot.gameMs;
  const positions=interpolatePositions(snapshot,next&&sameScene(snapshot,next)?next:null,t);
  return {snapshot,positions,wallMs,gameMs};
 }
 /** Server wall time being drawn: the positions' interpolation clock, frozen with them after 250 ms without a fresh frame. */
 renderWall(now:number):number{return this.latest?this.latest.serverWallMs+Math.max(0,Math.min(250,now-this.received))-INTERPOLATION_DELAY_MS:now;}
}
