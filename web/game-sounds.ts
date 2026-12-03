import {WEAPON_COMMAND_NAMES,SPEAR_KIND,BATTLE_AXE_KIND,type Cell,type EnemyKind,type PlayerView,type PublicEvent,type PublicSnapshot,type Position,type TaskView,type TowerKind,type WeaponKind} from '../src/shared/contracts.js';
import {ENEMY_INFO,ENEMY_KINDS} from '../src/shared/enemies.js';
import {soundBus,type SoundCue,type SoundName} from './sound-types.js';

/** A cue without the placement fields: the sound and its tone. */
export interface Tone {name:SoundName;intensity?:number;pitch?:number}

const WEAPON_TONES:Record<WeaponKind,Tone>={
 pistol:{name:'shot-pistol'},shotgun:{name:'shot-shotgun'},automatic:{name:'shot-automatic'},'light-machinegun':{name:'shot-machinegun'},
 rifle:{name:'shot-rifle'},carbine:{name:'shot-rifle',pitch:1.1},marksman:{name:'shot-rifle',pitch:0.95},
 sniper:{name:'shot-heavy'},'heavy-rifle':{name:'shot-heavy',pitch:0.85,intensity:1.15},railgun:{name:'shot-railgun'},
 knife:{name:'melee-blade',pitch:1.25,intensity:0.8},machete:{name:'melee-blade'},saber:{name:'melee-blade',pitch:1.1},
 hatchet:{name:'melee-heavy-blade',pitch:1.2},[BATTLE_AXE_KIND]:{name:'melee-heavy-blade'},halberd:{name:'melee-heavy-blade',pitch:0.9},
 stick:{name:'melee-blunt',pitch:1.2,intensity:0.8},club:{name:'melee-blunt'},crowbar:{name:'melee-blunt',pitch:1.3},
 'war-hammer':{name:'melee-heavy-blunt'},[SPEAR_KIND]:{name:'melee-spear'},
};
/** The sound of one weapon kind; the table is typed so every weapon has an entry. */
export const WEAPON_SOUNDS:Record<WeaponKind,Tone>=WEAPON_TONES;
export const weaponSound=(kind:WeaponKind):Tone=>({...WEAPON_SOUNDS[kind]});

const FISTS:Tone={name:'melee-blunt',intensity:0.6};
const TOWER_SOUNDS:Partial<Record<TowerKind,SoundName>>={frost:'tower-frost',fire:'tower-fire',spikes:'tower-spikes',trap:'tower-trap',machinegun:'shot-machinegun',ballista:'tower-ballista',mortar:'tower-mortar',arc:'shot-railgun'};

const PLAIN:Partial<Record<PublicEvent['kind'],SoundName>>={kill:'enemy-kill',wound:'hero-wound',revive:'revive','bag-drop':'bag-drop','bag-pickup':'bag-pickup','gear-return':'gear-return',victory:'victory',defeat:'defeat'};
const WORK_SOUNDS:Partial<Record<TaskView['kind'],'work-hammer'|'work-repair'>>={build:'work-hammer',upgrade:'work-hammer',fortify:'work-hammer',repair:'work-repair',dismantle:'work-repair'};
const COMPLETE:Partial<Record<TaskView['kind'],SoundName>>={build:'build-complete',fortify:'build-complete',upgrade:'upgrade-complete',repair:'repair-complete'};
/** Another hero's construction is quieter than one's own, and its completion quieter still. */
const OTHER_WORK_INTENSITY=0.6,OTHER_COMPLETE_INTENSITY=0.5;
const SEEN_LIMIT=1024;
/** The mortar echo lands with the mortar's own sound, a little deeper and louder than a shell; at most this many wait at once, and one heard this late is skipped. */
const ECHO_TONE:Tone={name:'tower-mortar',intensity:1.25,pitch:0.85},ECHO_LIMIT=32,ECHO_LATE_GAME_MS=1500;
const clamp=(v:number,lo:number,hi:number):number=>Math.min(hi,Math.max(lo,v));
const ORIGINAL_ENEMY_TONES:Partial<Record<EnemyKind,{intensity:number;pitch:number}>>={runner:{intensity:0.75,pitch:1.2},fighter:{intensity:1,pitch:1},brute:{intensity:1.3,pitch:0.75},'frost-resistant':{intensity:1,pitch:0.9}};
/** The four original monsters keep their tones; the rest follow their size (bigger is louder and deeper; bosses at least 1.8). */
function enemyTone(kind:EnemyKind):{intensity:number;pitch:number}{const original=ORIGINAL_ENEMY_TONES[kind];if(original)return original;const {size,klass}=ENEMY_INFO[kind],intensity=clamp(0.7+size*0.5,0.7,2.2);return {intensity:klass==='boss'?Math.max(1.8,intensity):intensity,pitch:clamp(1.5-size*0.45,0.45,1.4)};}
export const ENEMY_TONES:Record<EnemyKind,{intensity:number;pitch:number}>=Object.fromEntries(ENEMY_KINDS.map(k=>[k,enemyTone(k)])) as Record<EnemyKind,{intensity:number;pitch:number}>;

/** The weapon a hero shot sounds like: the event's weapon token, else the shooter's published weapon, else fists. */
function heroTone(player:PlayerView|undefined,event:Pick<PublicEvent,'text'>):Tone{
 const token=event.text?.trim().toLowerCase();
 const kind=token&&Object.hasOwn(WEAPON_COMMAND_NAMES,token)?token as WeaponKind:player?.combat?.weaponKind??null;
 return kind?weaponSound(kind):{...FISTS};
}

function shotTone(s:PublicSnapshot,e:PublicEvent):Tone|null{
 const tower=s.towers?.find(t=>t.id===e.sourceId);
 if(tower){
  if(tower.kind==='watchtower'){
   const occupant=tower.occupantId?s.players?.find(p=>p.id===tower.occupantId):undefined;
   return occupant?heroTone(occupant,e):{name:'shot-rifle'};
  }
  const name=TOWER_SOUNDS[tower.kind];
  return {name:name??'shot-rifle'};
 }
 const fort=s.forts?.find(f=>f.id===e.sourceId);
 if(fort)return fort.kind==='sentry'?{name:'shot-sentry'}:null;
 const player=s.players?.find(p=>p.id===e.sourceId);
 if(player)return heroTone(player,e);
 return null;
}

/** What a hit on the target sounds like; null when the target is an enemy or cannot be resolved. */
function hitName(s:PublicSnapshot,e:PublicEvent):SoundName|null{
 if(s.players?.some(p=>p.id===e.targetId))return 'enemy-hit-hero';
 if(s.walls?.some(w=>w.id===e.targetId))return 'enemy-hit-wall';
 const fort=s.forts?.find(f=>f.id===e.targetId);
 if(fort)return fort.kind==='sentry'?'enemy-hit-sentry':'enemy-hit-barricade';
 if(s.core?.id===e.targetId)return 'enemy-hit-core';
 if(s.enemies?.some(x=>x.id===e.targetId))return null;
 // The target may have been destroyed by this blow and left the snapshot: the event text still names its kind.
 switch(e.text){
  case 'wall':return 'enemy-hit-wall';
  case 'barricade':return 'enemy-hit-barricade';
  case 'core':return 'enemy-hit-core';
  case 'enemy':return 'enemy-hit-hero';
  case 'sentry':return s.enemies?.some(x=>x.id===e.sourceId)?'enemy-hit-sentry':null;
  default:return null;
 }
}

/** Classifies one published event into a sound; null when it makes no sound. Pure: no placement, no timing. */
export function eventCue(s:PublicSnapshot,e:PublicEvent):Tone|null{
 switch(e.kind){
  case 'shot':return shotTone(s,e);
  case 'hit':{
   if(s.players?.some(p=>p.id===e.sourceId)||s.towers?.some(t=>t.id===e.sourceId)||s.forts?.some(f=>f.id===e.sourceId))return null;
   const name=hitName(s,e);
   if(!name)return null;
   const enemy=s.enemies?.find(x=>x.id===e.sourceId);
   return enemy?{name,...ENEMY_TONES[enemy.kind]}:{name};
  }
  case 'heal':return e.text==='medic-wave'?{name:'heal',intensity:1.3}:{name:'heal'};
  default:{const name=PLAIN[e.kind];return name?{name}:null;}
 }
}

/** The visible map area in cells. */
export interface SoundView {x:number;y:number;width:number;height:number}

/** Pan and distance of a point against the visible area: pan −0.7..0.7 by side, distance 0 on screen .. 1 far off. */
function placement(view:SoundView,at:Position):{pan:number;distance:number}{
 const cx=view.x+view.width/2,halfWidth=Math.max(view.width/2,1e-6);
 const dx=Math.max(view.x-at.x,0,at.x-(view.x+view.width));
 const dy=Math.max(view.y-at.y,0,at.y-(view.y+view.height));
 return {pan:clamp((at.x-cx)/halfWidth,-1,1)*0.7,distance:clamp(Math.hypot(dx,dy)/Math.max(view.width,view.height,1e-6),0,1)};
}

/** One player's construction state at the last accept, plus the cadence timers that belong to them. */
interface Tracker {
 taskId:string|null;kind:TaskView['kind']|null;progress:number;dueGameMs:number|null;targetCell:Cell|null;
 lastIncrease:number;lastWorkCue:number;
}

export class GameSounds {
 private epoch:string|null=null;private mapId:string|null=null;
 private seen=new Set<string>();
 private trackers=new Map<string,Tracker>();
 /** Mortar echoes heard of but not landed yet: each plays the mortar sound once a snapshot reaches its impact game time. */
 private echoes:{dueGameMs:number;at:Position}[]=[];
 constructor(private sink:(cue:SoundCue)=>void,private now:()=>number=()=>performance.now()){}

 accept(s:PublicSnapshot,opts:{meId:string|null;view:SoundView|null}):void{
  const t=this.now();
  const fresh=this.epoch===null||s.sessionEpoch!==this.epoch||s.map.id!==this.mapId;
  this.epoch=s.sessionEpoch;this.mapId=s.map.id;
  if(fresh){this.echoes=[];for(const e of s.events)this.remember(e.id);}
  else for(const e of s.events){
   if(this.seen.has(e.id))continue;
   this.remember(e.id);
   if(!s.paused)this.play(s,e,opts.view);
  }
  if(!s.paused)this.landEchoes(s,opts.view);
  // A fresh accept starts every tracker over; a player missing from the snapshot is simply not carried into the next map.
  const previous=fresh?new Map<string,Tracker>():this.trackers;
  const next=new Map<string,Tracker>();
  for(const p of s.players??[]){
   const prev=previous.get(p.id);
   const task=p.task??null;
   const sameTask=prev&&task&&prev.taskId===task.id&&prev.kind===task.kind;
   const cur:Tracker={taskId:task?.id??null,kind:task?.kind??null,progress:task?.progress??0,dueGameMs:task?.dueGameMs??null,targetCell:task?.targetCell??null,lastIncrease:sameTask?prev.lastIncrease:-Infinity,lastWorkCue:prev?.lastWorkCue??-Infinity};
   next.set(p.id,cur);
   if(fresh||s.paused)continue;
   const mine=opts.meId!==null&&p.id===opts.meId;
   // A task that vanishes near its due time finished; one cancelled well before it stays silent. Without a due time the last seen progress decides.
   if(prev&&prev.taskId!==null&&prev.kind&&(!task||task.id!==prev.taskId)&&(prev.dueGameMs!==null?s.gameMs>=prev.dueGameMs-100:prev.progress>=0.85)){
    const done=COMPLETE[prev.kind];
    if(done)this.heroCue(done,mine,OTHER_COMPLETE_INTENSITY,p,prev.targetCell,opts.view);
   }
   if(!task)continue;
   const workSound=WORK_SOUNDS[task.kind];
   if(!workSound)continue;
   // Travel can share the work's task ID. Only progress in the same task kind counts as previous work.
   const before=sameTask?prev.progress:0;
   if(task.progress>before)cur.lastIncrease=t;
   if(t-cur.lastIncrease>1200)continue;
   const gap=workSound==='work-repair'?700:550;
   if(t-cur.lastWorkCue<gap)continue;
   cur.lastWorkCue=t;
   this.heroCue(workSound,mine,OTHER_WORK_INTENSITY,p,task.targetCell,opts.view);
  }
  this.trackers=next;
 }

 commandResult(type:string|null,ok:boolean):void{
  if(!ok){this.sink({name:'command-fail'});return;}
  const name=type==='buy'?'purchase':type==='sell'?'sell':type==='equip'?'equip':null;
  if(name)this.sink({name});
 }

 /** A construction cue: the local hero's plays plain; another hero's is quieter and placed where that hero stands (else on their target cell). */
 private heroCue(name:SoundName,mine:boolean,intensity:number,p:PlayerView,cell:Cell|null,view:SoundView|null):void{
  if(mine){this.sink({name});return;}
  const at:Position|null=p.position??(cell?{x:cell.x+0.5,y:cell.y+0.5}:null);
  this.sink({name,intensity,...(at&&view?placement(view,at):{})});
 }

 private play(s:PublicSnapshot,e:PublicEvent,view:SoundView|null):void{
  if(e.kind!=='victory'&&e.kind!=='defeat'&&e.mapId!==s.map.id)return;
  const age=s.serverWallMs-e.wallMs;
  if(age<-250||age>1500)return;
  // A mortar echo is published when it is queued; its sound waits for the blast itself.
  if(e.kind==='shot'&&e.shot?.blast){if(e.shot.impactGameMs>s.gameMs-ECHO_LATE_GAME_MS&&this.echoes.length<ECHO_LIMIT)this.echoes.push({dueGameMs:e.shot.impactGameMs,at:{...e.shot.blast.at}});return;}
  const tone=eventCue(s,e);
  if(!tone)return;
  const cue:SoundCue={...tone};
  if(tone.name==='shot-machinegun'&&e.sourceId)cue.sourceId=e.sourceId;
  if(e.position&&view&&soundBus(tone.name)==='combat')Object.assign(cue,placement(view,e.position));
  this.sink(cue);
 }

 /** Plays every echo whose impact this snapshot has reached (a deeper, louder mortar shot at the blast point); one that is long overdue is dropped silently. */
 private landEchoes(s:PublicSnapshot,view:SoundView|null):void{
  if(!this.echoes.length)return;
  const waiting:{dueGameMs:number;at:Position}[]=[];
  for(const echo of this.echoes){
   if(echo.dueGameMs>s.gameMs){waiting.push(echo);continue;}
   if(s.gameMs-echo.dueGameMs>ECHO_LATE_GAME_MS)continue;
   const cue:SoundCue={...ECHO_TONE};
   if(view)Object.assign(cue,placement(view,echo.at));
   this.sink(cue);
  }
  this.echoes=waiting;
 }

 private remember(id:string):void{
  this.seen.add(id);
  if(this.seen.size>SEEN_LIMIT)this.seen.delete(this.seen.values().next().value!);
 }
}
