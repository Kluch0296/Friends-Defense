import {randomUUID,createHash} from 'node:crypto';
import type {AdminOperation,CommandResult,PlayerCommand,PublicSnapshot,AdminSnapshot,PauseReason,CustodyEntry} from '../shared/contracts.js';
import {SPEECH_MAX_CHARS} from '../shared/contracts.js';
import {validatePlayerCommand,validateAdminOperation,validateCommandContext,canonicalJson,isPublicSnapshot,isCommandResult,isQueueableCommand,isCampCommand,MAX_QUEUED_FINITE_COMMANDS} from '../shared/validation.js';
import type {GameConfig} from '../domain/config.js';
import {ensureStarterLoadout,foldLegacyRations} from '../domain/economy.js';
import {generateCamp} from '../domain/map.js';
import {validateWorld,convertLegacyWorld} from '../domain/state.js';
import type {WorldState,PlayerRecord,ExclusiveTask} from '../domain/state.js';
import {stepMovement} from '../domain/movement.js';
import {cancelExclusiveTask,stepFiniteTasks} from '../domain/tasks.js';
import {hospitalTrainingCount} from '../domain/camp.js';
import {hospitalRemainingWallMs} from '../domain/hospital-recovery.js';
import {leaveRosterImmediately} from '../domain/departure.js';
import {passiveSinceWallMs} from '../domain/difficulty.js';
import type {StorePort,CommitBatch,SaveKind} from './store-port.js';
// Save points (8.3a, user decision 2026-11-07): the world is written on entry to every stage and once mid-stage; a half stage is rounded
// down to whole 50 ms steps. The open stages (TD assault, Hero Defense) have no deadline: there the mid save repeats every
// OPEN_STAGE_SAVE_GAME_MS of game time after entry or the previous mid save, while the world changes (user decision 2026-11-13, U5).
export const OPEN_STAGE_SAVE_GAME_MS=60000;
const half=(ms:number)=>Math.floor(ms/100)*50;
import {applyPlayerCommand} from './commands.js';
import type {Decision} from './commands.js';
import {project,reasons,activity} from './projection.js';
import {emptyDomainIntents} from './domain-handlers.js';
import {parseRussianCommand} from '../adapters/command-parser.js';
import type {EngineDomainHandlers,DomainIntents,AdminScenarioCommand,TaskNotice} from './domain-handlers.js';
import {bindBackupCoordinator} from './backup-coordinator.js';
import {bindDiscordLifecycle} from './discord-lifecycle.js';
import {planBuiltinPresentation,composeGeneratedResult,boundedTextPages} from './russian-presentation.js';
import {builtinDecision,isBuiltinDecision} from './builtin-decision.js';
import {presentationLink} from './presentation-link.js';
import {presentationCursors} from './presentation-cursor.js';
/** How long a chat bubble stays over the character, in wall ms. */
const SPEECH_LIFETIME_MS=6000;
export interface Clock {wallNow():number;monotonicNow():number}
export type CommandContext = {kind:'discord';actorId:string;commandId:string;receivedWallMs:number}|{kind:'admin';actorId:'admin';commandId:string;receivedWallMs:number;expected?:{mapId:string;phaseId:string}}|{kind:'simulator';actorId:string;commandId:string;receivedWallMs:number}|{kind:'web';actorId:string;commandId:string;receivedWallMs:number};
export interface GameEngine {dispatch(context:CommandContext,command:PlayerCommand|AdminOperation):Promise<CommandResult>;advance(wallNowMs:number,monotonicNowMs?:number):Promise<void>;publicSnapshot():PublicSnapshot;publicFrame():{sessionEpoch:string;seq:number;json:string};adminSnapshot():AdminSnapshot;custody(itemId:string):readonly CustodyEntry[];subscribeTaskNotices?(listener:(notice:TaskNotice)=>void):()=>void;playerIdForDiscord?(discordId:string):string|null;speak?(discordId:string,text:string):boolean;close():Promise<void>}
// Private application seam (like backup-coordinator/discord-lifecycle), absent from the ratified GameEngine: the process loop reads
// storage readiness after every tick without materializing an admin snapshot. Same value as adminSnapshot().admin.storageReady.
const readiness=new WeakMap<GameEngine,()=>boolean>();
export function engineStorageReady(engine:GameEngine):boolean {const ready=readiness.get(engine);return ready?ready():engine.adminSnapshot().admin.storageReady;}
// Private seam for the light spectator stream (8.4, U2): the WS adapter reads the cached published frame itself, without the deep
// copy of publicSnapshot, to build patches. It must not change the frame (a published frame is never changed in place).
const liveFrames=new WeakMap<object,()=>PublicSnapshot>();
export function engineLiveFrame(engine:object):PublicSnapshot|null {return liveFrames.get(engine)?.()??null;}
const INFORMATIONAL=new Set(['status','help','inventory','shop','talents','chronicle','scouting']);
export const ADMIN_CONTEXT_FREE=new Set(['admin-time','admin-test-mode','admin-hospital-duration','admin-difficulty','admin-player-stats','admin-player-resources','admin-player-activity']);
// Only an accepted command that acts in the world keeps a hero active. Information, economy, camp-order and !отмена commands never do,
// so a hero resending !статус or !выносливость stays passive after inactiveWallMs.
export const ENGAGING_COMMANDS=new Set<PlayerCommand['type']>(['join','move','attack-enemy','set-anchor','set-role','build-tower','upgrade-tower','build-fort','dismantle-fort','repair','revive','heal','use-consumable','self-heal-order','pickup']);
// A web (browser, Discord OAuth) actor is the same player as the Discord DM actor with the same user id: pending limits, rate buckets and receipts share one key.
export const actorKeyOf=(ctx:CommandContext):string=>(ctx.kind==='web'?'discord':ctx.kind)+':'+ctx.actorId;
const isCampTask=(task:ExclusiveTask|null):boolean=>task?.kind==='train'||task?.kind==='mine'||task?.kind==='move'&&task.then!==undefined;
function clearAttackOrder(w:WorldState,p:PlayerRecord,previousTask=p.task):void {
 delete p.attackIntent;
 if(p.task===previousTask&&previousTask?.kind==='move'&&previousTask.id.startsWith('role_'))cancelExclusiveTask(w,p);
}
export function adminNeedsExpected(operation:AdminOperation):boolean{return operation.type==='admin-difficulty'?operation.scope==='test-current':!ADMIN_CONTEXT_FREE.has(operation.type);}
export async function createEngine({store,config,clock,testMode=false,discordStatus='disabled',domains={},allowsRosterReplacement}:{store:StorePort;config:GameConfig;clock:Clock;testMode?:boolean;discordStatus?:AdminSnapshot['admin']['discordStatus'];domains?:EngineDomainHandlers;allowsRosterReplacement?:(discordId:string)=>boolean}):Promise<GameEngine> {
 const playerHandlers={...domains.player};const supportedPlayerCommands=new Set(Object.entries(playerHandlers).filter(([,handler])=>typeof handler==='function').map(([type])=>type as PlayerCommand['type']));
 const sessionEpoch=randomUUID(),boot=clock.wallNow();if(!Number.isSafeInteger(boot)||boot<0)throw new Error('INVALID_CLOCK');
 const loaded=store.load();let revision=loaded.checkpoint?.revision??0;
 let world:WorldState=loaded.checkpoint?.world??convertLegacyWorld({stateVersion:1,gameMs:0,lastObservedWallMs:boot,speed:1,testMode,runId:'run_'+randomUUID(),waveId:'wave_'+randomUUID(),phaseId:'phase_'+randomUUID(),map:generateCamp('map_'+randomUUID(),config),players:[],items:[],starterGrants:[]},config);
 // Saves from before the medkit/ration merge fold their field-ration charges into medkits before the first validation; the folded world is saved below.
 const rationsFolded=loaded.checkpoint?foldLegacyRations(world):false;validateWorld(world,config);world=structuredClone(world);const initializationIntents=emptyDomainIntents(),initialized=domains.initialize?.(world,initializationIntents,config)??false;if(initialized)validateWorld(world,config);let closing=false,frozen=false,seq=0,lastPublication=0,lastMono:number|null=null,accumulator=0,pending=0;let tail:Promise<unknown>=Promise.resolve();
 const operational=():PauseReason[]=>[...(frozen?['storage' as const]:[]),...(closing?['shutdown' as const]:[])];
 const batch=(candidate:WorldState):CommitBatch=>({expectedRevision:revision,checkpoint:{stateVersion:1,world:candidate,savedWallMs:candidate.lastObservedWallMs,gameMs:candidate.gameMs},identityInserts:[],receiptInserts:[],custodyInserts:[],auditInserts:[]});
 // The engine changes the live world in place (8.3a D7), so a declined change is undone exactly: keys the declined reducer added are
 // removed and every other key gets its value from the copy taken before it.
 const revert=(target:WorldState,before:WorldState)=>{for(const key of Object.keys(target))if(!Object.hasOwn(before,key))delete (target as unknown as Record<string,unknown>)[key];Object.assign(target,before);};
 // mark() copies the world and the lengths of the given staged insert lists; the returned undo restores both exactly.
 const mark=(candidate:WorldState,...lists:unknown[][])=>{const before=structuredClone(candidate),lengths=lists.map(list=>list.length);return ()=>{revert(candidate,before);lists.forEach((list,i)=>{list.length=lengths[i]!;});};};
 // A declined extension cannot leave speculative costs, reservations or custody moves behind.
 const capability=(candidate:WorldState,intents:DomainIntents,reduce:()=>Decision|undefined):Decision|undefined=>{const undo=mark(candidate,intents.custodyInserts),decision=reduce();if(!decision?.ok)undo();return decision;};
 // Task handlers are built once; they read the intents of the running step (stepIntents), which the pump sets before its steps.
 let stepIntents:DomainIntents=emptyDomainIntents();const taskHandlers=domains.task?Object.fromEntries(['train','mine','build','upgrade','fortify','dismantle','repair','revive','heal'].map(kind=>[kind,(w:WorldState,p:PlayerRecord,t:import('../domain/state.js').FiniteTask)=>domains.task!(w,p,t,stepIntents,config)])):{};
 // The store holds the accepted world in memory (held, the live world itself since 8.3a D7); only save() writes it. heldGameMs and
 // heldWallMs are the clocks of the last commit: ticks move the live world on without a commit. saved* describe the latest save.
 let held:WorldState|null=null,heldGameMs=-1,heldWallMs=-1,savedRevision=revision,savedGameMs=world.gameMs,savedPhaseId=world.phaseId,savedWallMs=world.lastObservedWallMs,savedAdminPaused=world.adminPaused,midSaved=false,idleSaved=false,lastMidGameMs:number|null=null;
 // The public frame of a world the engine saves must pass isPublicSnapshot (8.3b D8, user decision V3); it is checked before every save
 // (the store's 'window' save included) and at start, not on every publication or command. A refused frame throws INVALID_PROJECTION,
 // and the caller freezes the engine. lastChecked is the checked frame of the latest save: a freeze falls back to it (8.3b R1).
 let lastChecked:PublicSnapshot|null=null;
 const checkFrame=(w:WorldState):PublicSnapshot=>{const frame=project(w,config,sessionEpoch,seq+1,Math.max(0,Math.floor(w.lastObservedWallMs)),operational(),supportedPlayerCommands);if(!isPublicSnapshot(frame))throw new Error('INVALID_PROJECTION');return frame;};
 // A 'window' save the store makes inside commit is a save of this world: the save clocks move (stage and mid points stay as they are).
 // The store checks the frame through the hook before it writes the window (8.3b R1, review P17 MAJOR-1): a refused frame is a refused
 // commit, nothing is written and the caller freezes the engine at the previous save.
 const commit=(b:CommitBatch)=>{const checked:{frame?:PublicSnapshot}={};const result=store.commit(b,()=>{checked.frame=checkFrame(b.checkpoint.world);});revision=result.revision;held=b.checkpoint.world;heldGameMs=held.gameMs;heldWallMs=held.lastObservedWallMs;if(result.saved){savedRevision=revision;savedGameMs=heldGameMs;savedWallMs=heldWallMs;savedAdminPaused=held.adminPaused;if(checked.frame)lastChecked=checked.frame;}};
 const openStage=(w:WorldState)=>w.phase!=='preparation'&&w.phase!=='td-build';
 const midOffset=(w:WorldState)=>w.phase==='preparation'?half(config.phases.preparationGameMs):w.phase==='td-build'?half(config.phases.tdBuildGameMs):OPEN_STAGE_SAVE_GAME_MS;
 // A failed save freezes the engine at the latest save; the error goes on to the caller. Ticks moved since the last commit are
 // committed first, so every save is a commit of its own world and clocks; a frozen engine never saves.
 // The frame is checked before anything is committed: a refused frame is a refused save (a freeze).
 const save=(kind:SaveKind)=>{if(frozen)throw new Error('STORAGE_UNAVAILABLE');try{const frame=checkFrame(world);if(held!==world||world.gameMs!==heldGameMs||world.lastObservedWallMs!==heldWallMs)commit(batch(world));store.save(kind);lastChecked=frame;}catch(error){freeze(error,'save:'+kind);throw error;}savedRevision=revision;savedGameMs=world.gameMs;savedWallMs=world.lastObservedWallMs;savedAdminPaused=world.adminPaused;savedPhaseId=world.phaseId;if(kind==='mid')midSaved=true;else if(kind==='stage'||kind==='cycle'){midSaved=false;lastMidGameMs=null;}};
 let lastHospitalBonusWallMs=-1;
 const changedSinceSave=()=>revision!==savedRevision||world.gameMs!==savedGameMs||lastHospitalBonusWallMs>savedWallMs;
 // Entry to a stage (the exit save of the previous one); entry to Preparation is the start of a cycle.
 const phaseSave=()=>{if(world.phaseId!==savedPhaseId)save(world.phase==='preparation'?'cycle':'stage');};
 // Preparation and TD build: one mid save at half the stage. Open stages: every OPEN_STAGE_SAVE_GAME_MS after entry or the previous mid
 // point; a point with nothing changed since the latest save writes nothing, and the next one is counted from it.
 const maybeMid=()=>{
  if(openStage(world)){if(world.gameMs-(lastMidGameMs??world.phaseStartedGameMs)>=OPEN_STAGE_SAVE_GAME_MS){lastMidGameMs=world.gameMs;if(changedSinceSave())save('mid');}return;}
  if(!midSaved&&world.gameMs-world.phaseStartedGameMs>=midOffset(world)){if(changedSinceSave())save('mid');else midSaved=true;}
 };
 // The last active player left (automatic pause): one save when the reason appears, only if the world changed since the latest save
 // (8.3a R1, review MINOR-1); the next pause only after the reason cleared. No wall-time rate limit: the pause is a save point the frozen
 // 8.1 drills rely on (fault-drills-critical), see run18 R1 report.
 const maybeIdle=()=>{const idle=reasons(world,config).includes('no-active-players');if(!idle){idleSaved=false;return;}if(idleSaved)return;idleSaved=true;if(changedSinceSave())save('pause');};
 // 8.4 P-1: the admin pause stops the game clock, so the game-time save points above never come while it lasts. Turning the admin
 // pause on or off is a save point, and on the pause accepted changes are saved at least every clock.adminPauseSaveWallMs of wall time;
 // a pause with nothing changed since the latest save writes nothing.
 const maybeAdminPause=()=>{if(world.adminPaused!==savedAdminPaused){if(changedSinceSave())save('pause');else savedAdminPaused=world.adminPaused;return;}if(world.adminPaused&&world.lastObservedWallMs-savedWallMs>=config.clock.adminPauseSaveWallMs&&changedSinceSave())save('pause');};
 const sweep=(candidate:WorldState,now:number,online=true):boolean=>{
 const before=candidate.players.map(p=>activity(p,candidate,config)).join(',');
 const previousWallMs=candidate.lastObservedWallMs;
 const observedWallMs=Math.max(previousWallMs,Math.floor(now));
 const elapsedWallMs=observedWallMs-previousWallMs;
 const trainers=online&&elapsedWallMs>0&&!candidate.adminPaused&&candidate.players.some(p=>p.lifeState==='hospitalized'&&!p.recoveryReady)
  ?hospitalTrainingCount(candidate,config):0;
 // If inactivity pauses the game during this interval, only the time before the pause earns a bonus.
 const activeUntil=trainers===0||candidate.testMode&&candidate.activityBypass?observedWallMs:candidate.players.reduce(
  (until,p)=>p.joined&&!p.manualPassive?Math.max(until,p.lastEngagementWallMs+config.activity.inactiveWallMs):until,previousWallMs);
 const trainingWallMs=trainers>0?Math.min(observedWallMs,activeUntil)-previousWallMs:0;
 candidate.lastObservedWallMs=observedWallMs;
 // Advance the stored engagement times with the wall clock during an admin pause to preserve each player's inactivity age.
 if(candidate.adminPaused&&elapsedWallMs>0)for(const p of candidate.players){
  p.lastEngagementWallMs+=elapsedWallMs;
  if(p.manualPassiveSinceWallMs!==undefined)p.manualPassiveSinceWallMs+=elapsedWallMs;
 }
 let critical=false;
 for(const p of candidate.players){
  if(p.lifeState!=='hospitalized'||p.recoveryReady)continue;
  if(trainingWallMs>0){
   const bonus=Math.min(trainingWallMs,hospitalRemainingWallMs(p,previousWallMs,trainers)??0)*trainers;
   if(bonus>0){p.hospitalTrainingWallMs=(p.hospitalTrainingWallMs??0)+bonus;lastHospitalBonusWallMs=observedWallMs;}
  }
  if(hospitalRemainingWallMs(p,observedWallMs)===0){p.recoveryReady=true;critical=true;}
 }
 return critical||before!==candidate.players.map(p=>activity(p,candidate,config)).join(',');
 };
 let cached:PublicSnapshot;let frameJson:{frame:PublicSnapshot;json:string}|null=null;
 // Chat bubbles: in memory only (never saved or sent to the store). A line is shown while its player stands on the field, for SPEECH_LIFETIME_MS of wall time.
 const speech=new Map<string,{id:string;text:string;wallMs:number}>();let speechSeq=0;
 const overlaySpeech=(frame:PublicSnapshot,wall:number):PublicSnapshot=>{if(speech.size===0)return frame;const shown=new Map<string,{id:string;text:string}>();for(const [playerId,line] of speech){if(wall-line.wallMs>=SPEECH_LIFETIME_MS){speech.delete(playerId);continue;}const p=frame.players.find(q=>q.id===playerId);if(p&&p.deployed&&p.position!==null)shown.set(playerId,{id:line.id,text:line.text});}if(shown.size===0)return frame;return {...frame,players:frame.players.map(p=>shown.has(p.id)?{...p,speech:shown.get(p.id)!}:p)};};
 const materialize=(candidate:WorldState,wall:number,number=++seq)=>overlaySpeech(project(candidate,config,sessionEpoch,number,Math.max(0,Math.floor(wall)),operational(),supportedPlayerCommands),wall);
 const publish=(candidate=world,wall=world.lastObservedWallMs)=>{cached=materialize(candidate,wall);lastPublication=wall;};
 // A storage or step fault freezes the latest save: nothing accepted after it is saved or revealed (8.3a D7). The live world may hold
 // a partly applied step or command, so the engine drops it for the latest save (the admin snapshot reads it too), and so does the store.
 // The frozen frame is published only if it passes the check; otherwise the checked frame of the latest save with the storage pause,
 // and without one the frame stays as it is (8.3b R1, review P17 MAJOR-1): a refused frame never reaches the spectators.
 const faultText=(cause:unknown)=>{const e=cause as {code?:unknown;errcode?:unknown;message?:unknown;stack?:unknown}|null|undefined;return String(e?.code??e?.errcode??'-')+' '+String(e?.message??cause??'no error object').slice(0,300)+' | '+String(e?.stack??'').split('\n').slice(1,5).join(' <- ').slice(0,500);};
 const freeze=(cause?:unknown,where='unknown')=>{if(!frozen)console.error('STORAGE_FAULT at '+where+': '+faultText(cause));frozen=true;accumulator=0;lastMono=null;const last=store.saved()?.world??world;world=last;try{store.revertToSaved();}catch{}
  let frame:PublicSnapshot|null=null;try{frame=checkFrame(last);}catch{}
  if(!frame&&lastChecked){const pauseReasons=[...lastChecked.pauseReasons.filter(r=>r!=='storage'&&r!=='shutdown'),...operational()];const kept:PublicSnapshot={...lastChecked,seq:seq+1,paused:pauseReasons.length>0,pauseReasons};frame=isPublicSnapshot(kept)?kept:null;}
  if(frame){seq++;cached=frame;lastPublication=last.lastObservedWallMs;}
 };
 // Start: a new world is saved at once; a loaded one only when initialization or the wall sweep changed it.
 if(!loaded.checkpoint){const initialBatch=batch(world);initialBatch.custodyInserts=initializationIntents.custodyInserts;commit(initialBatch);save('initial');}else {const changed=sweep(world,boot,false);if(initialized||changed||rationsFolded||loaded.upgraded===true){validateWorld(world,config);const initialBatch=batch(world);initialBatch.custodyInserts=initializationIntents.custodyInserts;commit(initialBatch);save('initial');}}
 savedPhaseId=world.phaseId;midSaved=world.gameMs-world.phaseStartedGameMs>=midOffset(world);lastMidGameMs=openStage(world)?world.gameMs:null;idleSaved=reasons(world,config).includes('no-active-players');
 // The frame of the started world is checked before it is published; a refused frame refuses the start, as validateWorld does (8.3b R1).
 lastChecked=checkFrame(world);publish();
 const queue=<T>(fn:()=>T|Promise<T>):Promise<T>=>{pending++;const p=tail.then(fn);tail=p.catch(()=>{}).finally(()=>{pending--;});return p;};
 const error=(ctx:CommandContext,code:string,message:string):CommandResult=>({ok:false,code,message,commandId:typeof ctx?.commandId==='string'&&ctx.commandId.length?ctx.commandId:'invalid',snapshotSessionEpoch:cached.sessionEpoch,snapshotSeq:cached.seq,data:{textPages:boundedTextPages(message)}});
 const cursors=presentationCursors();
 const buckets=new Map<string,{tokens:number;wall:number}>(),actorPending=new Map<string,number>();
 let pumpPromise:Promise<void>|null=null,pumpInput:{wall:number;mono:number}|null=null,closePromise:Promise<void>|null=null;
 const enqueuePlayerCommand=(candidate:WorldState,p:PlayerRecord|undefined,input:PlayerCommand):Decision=>{
  if(!p?.joined)return {ok:false,code:'NOT_JOINED',message:'Сначала отправьте !старт.'};
  const {queued,...command}=input;
  if(!isQueueableCommand(command))return {ok:false,code:'INVALID_COMMAND',message:'Эта команда выполняется сразу с одним знаком !.'};
  const queue=p.commandQueue??[],tail=queue.at(-1),hasCampTail=tail!==undefined&&isCampCommand(tail);
  const finiteCount=queue.length-Number(hasCampTail);
  const camp=isCampCommand(command);
  if(!camp&&finiteCount>=MAX_QUEUED_FINITE_COMMANDS)return {ok:false,code:'QUEUE_FULL',message:'Очередь заполнена.'};
  if(camp&&hasCampTail)queue.pop();
  queue.splice(camp?queue.length:finiteCount,0,command);
  p.commandQueue=queue;
  if(p.attackIntent?.ordered)clearAttackOrder(candidate,p);
  if(ENGAGING_COMMANDS.has(command.type)||(command.type==='buy'||command.type==='sell'))p.lastEngagementWallMs=candidate.lastObservedWallMs;
  return {ok:true,code:'COMMAND_QUEUED',message:'Команда добавлена в очередь. Ожидает команд: '+queue.length+'.'};
 };
 const executePlayerCommand=(candidate:WorldState,player:PlayerRecord|undefined,command:PlayerCommand,intents:DomainIntents):Decision=>{
  const previousTask=player?.task,buildOrderBefore=player?.buildOrder,medicalOrderBefore=player?.medicalOrder;
  const hadAttackOrder=player?.attackIntent?.ordered===true;
  let decision:Decision;{const handler=playerHandlers[command.type];decision=applyPlayerCommand(candidate,player,command,'task_'+randomUUID(),handler?(w,p,c,id)=>capability(w,intents,()=>handler(w,p,c,id,intents,config)):undefined,config);}
  if(player&&decision.ok&&(ENGAGING_COMMANDS.has(command.type)||decision.code==='PURCHASE_ROUTED'))player.lastEngagementWallMs=candidate.lastObservedWallMs;
  if(player&&decision.ok){
   const stopsOrders=command.type==='cancel';
   if(hadAttackOrder&&command.type!=='attack-enemy'&&command.type!=='join'&&!INFORMATIONAL.has(command.type)){
    clearAttackOrder(candidate,player,previousTask);
   }
   const replacesTask=player.task!==previousTask||player.medicalOrder!==medicalOrderBefore||command.type==='move'||command.type==='attack-enemy';
   if(stopsOrders||(candidate.phase==='preparation'&&replacesTask&&command.type!=='train'&&command.type!=='mine'))delete player.campOrder;
   if((stopsOrders||replacesTask)&&!(command.type==='repair'&&(command.target===undefined||command.target==='wall')))delete player.repairOrder;
   if((stopsOrders||replacesTask)&&command.type!=='revive'&&command.type!=='heal')delete player.medicalOrder;
   // run28 C6: a line build sets a new order object and keeps it; any other stopping or task-replacing command ends the order.
   if((stopsOrders||replacesTask)&&player.buildOrder===buildOrderBefore)delete player.buildOrder;
  }
  return decision;
 };
 const stepPlayerQueues=(candidate:WorldState,intents:DomainIntents):boolean=>{
  let changed=false;
  for(let index=0;index<candidate.players.length;index++){
   const p=candidate.players[index]!,command=p.commandQueue?.[0];
   if(!command||!p.joined||!p.deployed||p.lifeState!=='alive'||p.repairOrder||p.buildOrder||p.medicalOrder||p.pickupOrder||p.towerOrder||p.selfHealOrder||p.attackIntent?.ordered&&p.attackIntent.phaseId===candidate.phaseId)continue;
   const previousTask=p.task,campTask=isCampTask(previousTask);
   // Camp work yields to queued commands. Autonomous role movement is also free to yield.
   if(previousTask&&!campTask&&!(previousTask.kind==='move'&&previousTask.id.startsWith('role_')))continue;
   const campOrder=p.campOrder;
   const decision=executePlayerCommand(candidate,p,command,intents);
   if(decision.code==='COOLDOWN'||isCampCommand(command)&&decision.code==='WRONG_PHASE')continue;
   // A declined capability restores the world from its snapshot, including the player objects.
   const current=candidate.players[index]!,queue=current.commandQueue!;
   queue.shift();
   if(decision.ok&&!isCampCommand(command)&&campOrder){
    if(campTask&&current.task===previousTask)cancelExclusiveTask(candidate,current);
    delete current.campOrder;
    const tail=queue.at(-1);
    if(!tail||!isCampCommand(tail))queue.push(campOrder);
   }
   if(!queue.length)delete current.commandQueue;
   changed=true;
  }
  return changed;
 };
 const applyPlayerInput=(candidate:WorldState,b:CommitBatch,ctx:CommandContext,command:PlayerCommand,adminPlayer?:PlayerRecord):{player:PlayerRecord|undefined;decision:Decision}=>{
  if(!validateCommandContext(ctx)||!validatePlayerCommand(command,candidate.map.width,candidate.map.height))return {player:undefined,decision:{ok:false,code:'INVALID_COMMAND',message:'Команда игрока не прошла проверку контекста и формата.'}};
  if(ctx.kind==='admin'&&!adminPlayer)return {player:undefined,decision:{ok:false,code:'UNAUTHORIZED',message:'Команда требует доверенного отправителя.'}};
  const provider=ctx.kind==='discord'||ctx.kind==='web'?'discord':'simulator',staged=ctx.kind==='admin'?undefined:b.identityInserts.find(link=>link.provider===provider&&link.providerUserId===ctx.actorId),identity=ctx.kind==='admin'?{playerId:adminPlayer!.id}:staged?{playerId:staged.playerId}:store.lookupIdentity(provider,ctx.actorId);let player=identity?candidate.players.find(p=>p.id===identity.playerId):undefined;
  let replaced:PlayerRecord|undefined;
  if(command.type==='join'&&(!player||!player.joined)&&candidate.players.filter(p=>p.joined).length>=config.limits.maxJoined){
   if((ctx.kind==='discord'||ctx.kind==='web')&&allowsRosterReplacement?.(ctx.actorId)){
    let oldest=Infinity;
    for(const member of candidate.players){
     if(!member.joined)continue;
     const since=passiveSinceWallMs(member,candidate,config);
     if(since!==undefined&&since<oldest){oldest=since;replaced=member;}
    }
   }
   if(!replaced||!leaveRosterImmediately(candidate,replaced,config,b,prefix=>prefix+'_'+randomUUID()))return {player,decision:builtinDecision({ok:false,code:'ROSTER_FULL',message:'Отряд заполнен; профиль сохранён.'})};
  }
  if(command.type==='join'&&!player){const id='p_'+randomUUID();player={id,name:command.displayName?.trim()??'Защитник '+(candidate.players.length+1),level:1,xp:0,skills:{shooting:0,endurance:0,medicine:0,construction:0},hp:config.starter.hp,maxHp:config.starter.hp,role:'defense',resources:{coins:config.starter.coins,ore:config.starter.ore,medkits:config.starter.medkits},joined:false,deployed:false,manualPassive:false,lastEngagementWallMs:candidate.lastObservedWallMs,position:null,anchor:null,defenseAnchor:{...candidate.homeMap.entryCells[0]!},motionEpoch:0,task:null,lifeState:'alive',recoveryReady:false,bleedDueGameMs:null,hospitalAdmissionWallMs:null,hospitalUntilWallMs:null,eligibleWaveId:null,excludedWaveId:null,deployedMapId:null,unlocks:['pistol'],achievements:[],reviveCountThisWave:0,cooldowns:{}};candidate.players.push(player);b.identityInserts.push({provider,providerUserId:ctx.actorId,playerId:id});ensureStarterLoadout(candidate,player,'starter_'+randomUUID(),config,b,prefix=>prefix+'_'+randomUUID());}
  const intents:DomainIntents={custodyInserts:b.custodyInserts};
  const decision=command.queued===true?enqueuePlayerCommand(candidate,player,command):executePlayerCommand(candidate,player,command,intents);
  if(replaced&&decision.ok)decision.message+=' Вы заняли место героя, который дольше всех был в пассивном режиме.';
  return {player,decision};
 };
 // Scenario fixtures are set directly: there is no player command for activity any more.
 const setSyntheticActivity=(candidate:WorldState,p:PlayerRecord,active:boolean)=>{
  if(active)delete p.manualPassiveSinceWallMs;
  else p.manualPassiveSinceWallMs??=passiveSinceWallMs(p,candidate,config)??candidate.lastObservedWallMs;
  p.manualPassive=!active;p.lastEngagementWallMs=candidate.lastObservedWallMs;
 };
 const runScenario=(candidate:WorldState,b:CommitBatch,ctx:CommandContext,scenario:Extract<AdminOperation,{type:'admin-scenario'}>['scenario']):Decision=>{
  if(ctx.kind!=='admin'||!candidate.testMode)return {ok:false,code:'TEST_MODE_REQUIRED',message:'Сценарий требует тестовый режим.'};
  const fail=(code:string,message:string):Decision=>({ok:false,code,message});
  if(scenario==='defeat'){
   if(candidate.phase!=='hero-defense')return fail('WRONG_PHASE','Сценарий поражения доступен только в обороне героев.');
   const intents:DomainIntents={custodyInserts:b.custodyInserts},decision=capability(candidate,intents,()=>domains.admin?.(candidate,{type:'admin-hull-health',target:'core',hp:0},intents,config,ctx.commandId));
   if(decision?.ok)return {ok:true,code:'ADMIN_SCENARIO_COMPLETE',message:'Сценарий завершён через обычное поражение ядра.'};return fail('SCENARIO_REFUSED',decision?.message??'Поражение сценария недоступно.');
  }
  if(scenario==='revive'||scenario==='gear-rescue'){
   if(candidate.phase!=='hero-defense')return fail('WRONG_PHASE','Сценарии помощи доступны только в обороне героев.');
   if(candidate.players.some(p=>p.joined&&p.synthetic!==true))return fail('INCOMPATIBLE_ROSTER','Сценарий помощи требует состав только из синтетических участников.');
   const fixtures=candidate.players.filter(p=>p.synthetic===true&&p.joined&&p.deployed&&p.deployedMapId===candidate.map.id&&p.lifeState==='alive'&&p.syntheticActorId);
   if(fixtures.length<2)return fail('INCOMPATIBLE_ROSTER','Нужны два уже развёрнутых синтетических героя в текущей обороне.');
   if(scenario==='revive'&&!candidate.enemies.some(e=>e.hp>0))return fail('NO_LIVE_THREAT','Для сценария помощи нужен живой враг в обороне героев.');
   const rollback=mark(candidate,b.identityInserts,b.custodyInserts),intents:DomainIntents={custodyInserts:b.custodyInserts};
   const adminReduce=(op:AdminOperation)=>capability(candidate,intents,()=>domains.admin?.(candidate,op,intents,config,ctx.commandId));
   const parsed=(p:PlayerRecord,text:string,suffix:string):Decision=>{const command=parseRussianCommand(text,candidate.map.width,candidate.map.height);if('code'in command)return fail('INVALID_COMMAND','Синтетическая команда не прошла разбор.');const actorId=p.syntheticActorId!,result=applyPlayerInput(candidate,b,{kind:'simulator',actorId,commandId:`sim:admin-scenario:${createHash('sha256').update(ctx.commandId).digest('hex').slice(0,16)}:${suffix}`,receivedWallMs:candidate.lastObservedWallMs},command);return result.decision;};
   const [first,second]=fixtures as [PlayerRecord,PlayerRecord],cell=candidate.map.entryCells[0]!;
   for(const p of [first,second]){const moved=adminReduce({type:'admin-player-teleport',playerId:p.id,cell});if(!moved?.ok){rollback();return fail('SCENARIO_REFUSED',moved?.message??'Героя нельзя переместить в безопасную точку.');}}
   setSyntheticActivity(candidate,second,true);
   if(scenario==='revive'){
    const role=parsed(second,'!медик','medic');if(!role.ok){rollback();return fail('SCENARIO_REFUSED',role.message);}
    const wound=adminReduce({type:'admin-player-wound',playerId:first.id});if(!wound?.ok){rollback();return fail('SCENARIO_REFUSED',wound?.message??'Героя нельзя ранить по обычным правилам.');}
    const help=parsed(second,'!помочь','revive');if(!help.ok){rollback();return fail('SCENARIO_REFUSED',help.message);}
   }else{
    const bag=adminReduce({type:'admin-bag-create',ownerId:first.id,cell,catalogIds:['shotgun']});if(!bag?.ok){rollback();return fail('SCENARIO_REFUSED',bag?.message??'Тестовую сумку нельзя создать в текущем мире.');}
    const pickup=parsed(second,'!подобрать','pickup');if(!pickup.ok){rollback();return fail('SCENARIO_REFUSED',pickup.message);}
   }
   return {ok:true,code:'ADMIN_SCENARIO_COMPLETE',message:scenario==='revive'?'Канал помощи запущен синтетическим медиком через обычную команду !помочь; завершение требует игрового времени.':'Синтетический герой поднял чужое снаряжение через обычную команду !подобрать.'};
  }
  if(scenario!=='solo-defense'&&scenario!=='ten-players')return fail('SCENARIO_UNAVAILABLE','Сценарий требует уже развёрнутых тестовых участников в совместимой обороне.');
  if(candidate.phase!=='preparation')return fail('WRONG_PHASE','Сценарии подготовки доступны только в фазе подготовки.');
  const joined=candidate.players.filter(p=>p.joined),humans=joined.filter(p=>p.synthetic!==true);if(humans.length)return fail('INCOMPATIBLE_ROSTER','Сценарии подготовки требуют состав только из синтетических участников.');if(joined.some((p,n)=>p.syntheticActorId!==`sim:admin-scenario:${String(n).padStart(2,'0')}`))return fail('INCOMPATIBLE_ROSTER','Синтетический состав не подходит этому сценарию.');const targetCount=scenario==='solo-defense'?1:10,currentCount=joined.length;if(currentCount>targetCount)return fail('INCOMPATIBLE_ROSTER','В составе больше участников, чем допускает этот сценарий.');const count=targetCount-currentCount;if(targetCount>config.limits.maxJoined)return fail('ROSTER_FULL','Для сценария нет места в составе.');
  const rollback=mark(candidate,b.identityInserts,b.custodyInserts);
  const actorHash=createHash('sha256').update(ctx.commandId).digest('hex').slice(0,20);
  for(let n=0;n<count;n++){
   const slot=currentCount+n,actorId=`sim:admin-scenario:${String(slot).padStart(2,'0')}`,sim={kind:'simulator' as const,actorId,commandId:`sim:admin-scenario:${actorHash}:${String(slot).padStart(2,'0')}:join`,receivedWallMs:candidate.lastObservedWallMs},join=parseRussianCommand('!старт',candidate.map.width,candidate.map.height);
   if('code'in join){rollback();return fail('INVALID_COMMAND','Не удалось разобрать команду участника.');}
   const applied=applyPlayerInput(candidate,b,sim,join);if(!applied.decision.ok||!applied.player){const message=applied.decision.message;rollback();return fail('SCENARIO_REFUSED',message);}
   applied.player.synthetic=true;applied.player.syntheticActorId=actorId;setSyntheticActivity(candidate,applied.player,scenario==='solo-defense'||n%2===0);
  }
  if(count===0)for(let n=0;n<currentCount;n++)setSyntheticActivity(candidate,joined[n]!,scenario==='solo-defense'||n%2===0);
  return {ok:true,code:'ADMIN_SCENARIO_COMPLETE',message:`Подготовлены или обновлены ${targetCount} синтетических участников через команды игрока; изменения сохранены атомарно.`};
 };
 const taskNoticeListeners=new Set<(notice:TaskNotice)=>void>();
 const engine:GameEngine={
 dispatch(context,command){
 if(!validateCommandContext(context))return Promise.resolve(error(context,'UNAUTHORIZED','Команда требует доверенного отправителя.'));if(!(context.kind==='admin'?validateAdminOperation(command):validatePlayerCommand(command)))return Promise.resolve(error(context,'INVALID_COMMAND','Некорректная команда. Прежняя задача сохранена.'));const ctx=structuredClone(context),c=structuredClone(command);
 if(closing||frozen)return Promise.resolve(error(ctx,'STORAGE_UNAVAILABLE','Мир временно недоступен.'));
 if(ctx.kind==='simulator'&&!testMode)return Promise.resolve(error(ctx,'UNAUTHORIZED','Команда требует доверенного отправителя.'));
 const key=actorKeyOf(ctx),count=actorPending.get(key)??0,control=ctx.kind==='admin'||['status','help','inventory','shop','cancel','leave','talents','chronicle','scouting'].includes(c.type);
 if(pending>=(control?256:224)||count>=(control?8:6))return Promise.resolve(error(ctx,'RATE_LIMITED','Очередь занята. Повторите позже.'));actorPending.set(key,count+1);
 return queue(()=>{
 if(closing||frozen)return error(ctx,'STORAGE_UNAVAILABLE','Мир временно недоступен.');
 if(ctx.kind==='simulator'&&!world.testMode)return error(ctx,'TEST_MODE_REQUIRED','Тестовый режим выключен. Сначала явно включите его у доверенного оператора.');
 const actorKey=actorKeyOf(ctx),payloadHash=createHash('sha256').update(canonicalJson((ctx.kind==='discord'||ctx.kind==='web')&&c.type==='join'?{type:'join'}:c)).digest('hex');
 try{
 const now=clock.wallNow();if(!Number.isSafeInteger(now)||now<0)return error(ctx,'INVALID_COMMAND','Недоступны часы сервера.');
 if(sweep(world,now)){commit(batch(world));publish();}
 const previous=store.findReceipt(ctx.commandId);if(previous)return previous.actorKey===actorKey&&previous.payloadHash===payloadHash?structuredClone(previous.result):error(ctx,'IDEMPOTENCY_CONFLICT','Этот идентификатор уже использован для другой команды.');
 let bucket=buckets.get(actorKey);if(!bucket){if(buckets.size>=4096){for(const [key,entry] of buckets)if(!actorPending.has(key)&&entry.tokens+Math.max(0,now-entry.wall)*config.limits.inputsPerSecond/1000>=config.limits.burst)buckets.delete(key);}if(buckets.size>=4096)return error(ctx,'RATE_LIMITED','Слишком много отправителей.');bucket={tokens:config.limits.burst,wall:now};buckets.set(actorKey,bucket);}
 bucket.tokens=Math.min(config.limits.burst,bucket.tokens+Math.max(0,now-bucket.wall)*config.limits.inputsPerSecond/1000);bucket.wall=Math.max(bucket.wall,now);if(bucket.tokens<1)return error(ctx,'RATE_LIMITED','Слишком много команд.');bucket.tokens--;
 // The command changes the live world in place (8.3a D7): no copy and no world validation here; validateWorld runs before every save.
 // An exception freezes the engine at the latest save, so a partly applied command is never committed, saved or published.
 const candidate=world,pauseBefore=reasons(world,config).join(','),speedBefore=world.speed,b=batch(candidate);let player:PlayerRecord|undefined;let decision:Decision;
 if(ctx.kind==='admin'){
 const operation=c as AdminOperation;
 if(adminNeedsExpected(operation)&&(!ctx.expected||ctx.expected.mapId!==candidate.map.id||ctx.expected.phaseId!==candidate.phaseId))decision={ok:false,code:'STALE_CONTEXT',message:'Карта или фаза изменились. Обновите выбор.'};
 else if(operation.type==='admin-time'){if(operation.paused!==undefined)candidate.adminPaused=operation.paused;if(operation.speed!==undefined)candidate.speed=operation.speed;decision={ok:true,code:'TIME_CHANGED',message:'Настройки времени сохранены.'};}
 else if(operation.type==='admin-test-mode'){
  if(!operation.enabled&&[...candidate.enemies,...candidate.leaks].some(enemy=>enemy.id.startsWith('adminenemy_')))decision={ok:false,code:'TEST_ENEMIES_PRESENT',message:'Сначала удалите искусственных врагов или завершите волну: пока они на поле или среди прорывов, тестовый режим должен оставаться включённым.'};
  else if(!operation.enabled){const rollback=mark(candidate,b.identityInserts,b.custodyInserts);let refusal:Decision|undefined;
   for(const synthetic of candidate.players.filter(p=>p.synthetic&&p.joined)){
    if(!leaveRosterImmediately(candidate,synthetic,config,b,prefix=>prefix+'_'+randomUUID())){
     refusal={ok:false,code:'SCENARIO_CLEANUP_REQUIRED',message:'Сценарий не удалён: у тестового героя есть груз, который нельзя оставить на текущей карте.'};
     break;
    }
   }
   if(refusal){rollback();decision=refusal;}else{candidate.testMode=false;candidate.activityBypass=false;decision={ok:true,code:'TEST_MODE_CHANGED',message:'Тестовый режим выключен; синтетические участники вышли из отряда.'};}
  }else{candidate.testMode=true;candidate.activityBypass=true;decision={ok:true,code:'TEST_MODE_CHANGED',message:'Тестовый режим включён.'};}
 }
 else if(operation.type==='admin-hospital-duration'){candidate.hospitalDurationWallMs=operation.seconds*1000;if(operation.applyToCurrent)for(const p of candidate.players)if(p.lifeState==='hospitalized'&&p.hospitalAdmissionWallMs!==null){p.hospitalUntilWallMs=p.hospitalAdmissionWallMs+candidate.hospitalDurationWallMs;p.recoveryReady=hospitalRemainingWallMs(p,candidate.lastObservedWallMs)===0;}decision={ok:true,code:'HOSPITAL_DURATION_CHANGED',message:'Срок госпитализации сохранён; тактическое возвращение не выполняется.'};}
 else if((operation.type==='admin-scenario'||operation.type==='admin-test-attack'||operation.type==='admin-enemy-spawn'||operation.type==='admin-bag-create'||operation.type==='admin-test-redrop'||operation.type==='admin-difficulty'&&operation.scope==='test-current')&&!candidate.testMode)decision={ok:false,code:'TEST_MODE_REQUIRED',message:'Операция требует явно включённого тестового режима.'};
 else {const commandIntents:DomainIntents={custodyInserts:b.custodyInserts},adminPlayerCommand=(playerId:string,command:PlayerCommand)=>{const owner=candidate.players.find(p=>p.id===playerId);if(!owner)return {ok:false,code:'NO_TARGET',message:'Герой не найден.'};return capability(candidate,commandIntents,()=>applyPlayerInput(candidate,b,ctx,command,owner).decision)??{ok:false,code:'CAPABILITY_UNAVAILABLE',message:'Команда игрока недоступна.'};},adminScenarioCommand:AdminScenarioCommand=scenario=>runScenario(candidate,b,ctx,scenario);decision=capability(candidate,commandIntents,()=>domains.admin?.(candidate,operation,commandIntents,config,ctx.commandId,adminPlayerCommand,adminScenarioCommand))??{ok:false,code:'CAPABILITY_UNAVAILABLE',message:'Операция распознана; игровой обработчик ещё не подключён.'};}
 b.auditInserts.push({eventId:'audit_'+randomUUID(),requestId:ctx.commandId,actorId:'admin',operation,resultCode:decision.code,gameMs:candidate.gameMs,wallMs:candidate.lastObservedWallMs});
 }else {const resolved=applyPlayerInput(candidate,b,ctx,c as PlayerCommand);player=resolved.player;decision=resolved.decision;}
 if(player)player=candidate.players.find(p=>p.id===player!.id);
 const frame=materialize(candidate,now);let result:CommandResult={...decision,commandId:ctx.commandId,snapshotSessionEpoch:sessionEpoch,snapshotSeq:frame.seq};
 if(player)result.data={...result.data,playerId:player.id};
 if(isBuiltinDecision(decision)&&c.type==='status'&&player?.lifeState==='hospitalized')result.data={...result.data,remainingWallMs:frame.players.find(p=>p.id===player.id)?.hospitalRemainingWallMs??0};
 const plan=ctx.kind==='admin'?null:planBuiltinPresentation(decision,candidate,player,c as PlayerCommand,config,supportedPlayerCommands,presentationLink(engine));
 const cursor=plan?.kind?cursors.preview(actorKey,plan.kind,plan.records.map(r=>r.category+'\0'+r.id)):null;
 const composed=plan?composeGeneratedResult(result,plan,cursor?.start??0,cursor?.changed??false):null;if(composed)result=composed.result;
 if(!isCommandResult(result))throw new Error('INVALID_RESULT');
 // Informational player commands keep no receipt (8.3a U3(2)); a repeat runs again. The reply goes out before the next save.
 if(ctx.kind==='admin'||!INFORMATIONAL.has(c.type))b.receiptInserts.push({commandId:ctx.commandId,actorKey,payloadHash,result});commit(b);
 const pauseChanged=reasons(world,config).join(',')!==pauseBefore;if(pauseChanged||world.speed!==speedBefore){accumulator=pauseChanged?0:accumulator%50;if(lastMono!==null)lastMono=Number.isFinite(clock.monotonicNow())?clock.monotonicNow():null;}
 cached=frame;lastPublication=now;phaseSave();maybeIdle();maybeAdminPause();
 if(composed)cursor?.committed(composed.next);
 return structuredClone(result);
 }catch(fault){freeze(fault,'dispatch-commit');return error(ctx,'STORAGE_UNAVAILABLE','Не удалось подтвердить сохранение. Мир приостановлен; требуется перезапуск.');}
 }).finally(()=>{const left=(actorPending.get(key)??1)-1;if(left)actorPending.set(key,left);else actorPending.delete(key);});
 },
 advance(wall,mono=clock.monotonicNow()){
 if(closing||frozen)return Promise.resolve();pumpInput={wall,mono};if(pumpPromise)return pumpPromise;if(pending>=256){lastMono=null;accumulator=0;return Promise.resolve();}
 pumpPromise=queue(()=>{
 if(closing||frozen)return;const sample=pumpInput!;pumpInput=null;if(!Number.isFinite(sample.wall)||sample.wall<0||!Number.isSafeInteger(Math.floor(sample.wall))){lastMono=null;accumulator=0;return;}
  try{
  // The tick changes the live world in place (8.3a D7): no per-tick copy and no world validation; validateWorld runs before every save.
  // An exception freezes the engine at the latest save, so a partly applied step is never committed, saved or published.
  const changed=sweep(world,sample.wall),taskNotices:TaskNotice[]=[];
  let intents={...emptyDomainIntents(),taskNotices};stepIntents=intents;const delta=lastMono===null?0:sample.mono-lastMono;lastMono=Number.isFinite(sample.mono)?sample.mono:null;let critical=changed,entered=false,residual=false;
  if(!Number.isFinite(delta)||delta<0||delta>=config.clock.stallResetWallMs||reasons(world,config).length)accumulator=0;
  else {accumulator+=Math.min(delta,config.clock.pumpIntervalMs)*world.speed;const totalSteps=world.speed;let steps=0;while(accumulator>=config.clock.fixedStepMs&&steps<totalSteps&&!reasons(world,config).length){world.gameMs+=config.clock.fixedStepMs;residual=entered;critical=domains.campWork?.(world,config)||critical;critical=domains.phaseDeadline?.(world,intents,config)||critical;critical=domains.bleedDeadline?.(world,intents,config)||critical;critical=stepMovement(world,config.clock.fixedStepMs,(w,p,t)=>domains.purchaseArrival?.(w,p,t,intents,config))||critical;critical=stepFiniteTasks(world,taskHandlers,!!domains.campWork)||critical;critical=stepPlayerQueues(world,intents)||critical;critical=domains.combat?.(world,intents,config)||critical;critical=domains.phaseCompletion?.(world,intents,config)||critical;accumulator-=config.clock.fixedStepMs;steps++;
   // A step that entered another stage is saved at once (entry save); the remaining steps go on with fresh intents, and only their own
   // steps are committed again (no empty duplicate commit after an entry on the last admitted step).
   if(world.phaseId!==savedPhaseId){const entry=batch(world);entry.custodyInserts=intents.custodyInserts;commit(entry);phaseSave();intents={...emptyDomainIntents(),taskNotices};stepIntents=intents;critical=false;entered=true;residual=false;}
  }}
  if(reasons(world,config).length){accumulator=0;lastMono=null;}
  // Critical changes and custody moves are accepted in memory at once; the disk is written only at the save points. Every step that
  // pays a reward is critical on its own (TD kill count, HD signature, run outcome, task completion), so rewards need no extra trigger.
  if(critical||residual||intents.custodyInserts.length){const b=batch(world);b.custodyInserts=intents.custodyInserts;commit(b);}maybeMid();maybeIdle();maybeAdminPause();const period=reasons(world,config).length?1000/config.publication.pausedHz:(1000 / config.publication.runningHz);if(critical||entered||sample.wall-lastPublication>=period)publish(world,sample.wall);
  if(!frozen)for(const notice of taskNotices)for(const listener of taskNoticeListeners){try{listener(notice);}catch{}}
  }catch(fault){freeze(fault,'advance');}
 }).finally(()=>{pumpPromise=null;});return pumpPromise;
 },
 publicSnapshot(){return structuredClone(cached);},
 publicFrame(){if(frameJson===null||frameJson.frame!==cached)frameJson={frame:cached,json:JSON.stringify(cached)};return {sessionEpoch:cached.sessionEpoch,seq:cached.seq,json:frameJson.json};},
 adminSnapshot(){return {...structuredClone(cached),admin:{storageReady:!frozen&&!closing,discordStatus,uptimeWallMs:Math.max(0,Math.floor(clock.wallNow()-boot)),lastCheckpointGameMs:savedGameMs,schemaVersion:5,runtimeVersion:process.versions.node,lastErrorCode:frozen?'STORAGE_UNAVAILABLE':null,editableConfig:structuredClone({phases:config.phases,activity:config.activity,injury:config.injury,difficulty:config.difficulty,pendingDifficulty:world.pendingDifficulty?structuredClone(world.pendingDifficulty):null,hospitalDurationWallMs:world.hospitalDurationWallMs})}};},
 custody(itemId){return structuredClone(store.custody(itemId));},
 subscribeTaskNotices(listener){taskNoticeListeners.add(listener);return ()=>{taskNoticeListeners.delete(listener);};},
 speak(discordId,text){if(closing||frozen||!/^[0-9]{1,32}$/.test(discordId)||text.length===0||[...text].length>SPEECH_MAX_CHARS)return false;const id=store.lookupIdentity('discord',discordId)?.playerId??null;const p=id===null?undefined:world.players.find(q=>q.id===id);if(!p||!p.deployed||p.position===null||p.lifeState!=='alive')return false;speech.set(p.id,{id:'sp_'+(++speechSeq),text,wallMs:clock.wallNow()});return true;},
 playerIdForDiscord(discordId){if(!/^[0-9]{1,32}$/.test(discordId))return null;const id=store.lookupIdentity('discord',discordId)?.playerId??null;return id!==null&&world.players.some(p=>p.id===id)?id:null;},
 // A frozen engine never builds a new frame at close: its world is the latest save, whose frame may have failed the check (8.3b R1b).
 // The published frame (already checked) only gains the shutdown pause; if that copy does not pass, the frame stays as it is.
 close(){if(closePromise)return closePromise;closing=true;accumulator=0;lastMono=null;
  let recoveryChanged=false;
  if(!frozen){
   // Settle the last online recovery interval before the next boot starts counting offline time.
   if(world.players.some(p=>p.lifeState==='hospitalized'&&!p.recoveryReady)){
    const now=clock.wallNow();
    if(Number.isSafeInteger(now)&&now>=0)recoveryChanged=sweep(world,now);
   }
   publish();
  }else if(!cached.pauseReasons.includes('shutdown')){const pauseReasons=[...cached.pauseReasons,'shutdown' as const],next:PublicSnapshot={...cached,seq:seq+1,paused:true,pauseReasons};if(isPublicSnapshot(next)){seq++;cached=next;}}
  closePromise=tail.then(()=>{try{if(!frozen&&(recoveryChanged||changedSinceSave()))save('shutdown');}finally{store.close();}});return closePromise;}
 };
 readiness.set(engine,()=>!frozen&&!closing);liveFrames.set(engine,()=>cached);
 bindDiscordLifecycle(engine,status=>{discordStatus=status;});
 bindBackupCoordinator(engine,destination=>{
 if(closing||frozen)return Promise.reject(new Error('STORAGE_UNAVAILABLE'));if(pending>=256)return Promise.reject(new Error('QUEUE_FULL'));
 return queue(async()=>{if(closing||frozen)throw new Error('STORAGE_UNAVAILABLE');try{if(changedSinceSave())save('backup');accumulator=0;lastMono=null;return await store.backup(destination);}catch(error){if(error instanceof Error&&error.message==='STORAGE_UNAVAILABLE')freeze(error,'backup');throw error;}finally{accumulator=0;lastMono=Number.isFinite(clock.monotonicNow())?clock.monotonicNow():null;}});
 });return engine;
}

