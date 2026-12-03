// Лог боя (14 дней): pure recorder and text formats over the already-published live frame. No filesystem here.
import type {PublicSnapshot,PublicEvent,WaveStats} from '../shared/contracts.js';
import {MAX_EVENTS} from '../domain/config.js';
export const BATTLE_LOG_VERSION=1;
export const BATTLE_LOG_RETENTION_MS=14*24*60*60*1000;
export const BATTLE_LOG_MAX_EVENTS=4000;      // raw events kept per battle; extra ones only counted in droppedEvents
export const BATTLE_LOG_BUCKET_GAME_MS=10000;  // hit aggregation bucket
export const BATTLE_LOG_FLUSH_WALL_MS=60000;   // in-progress battle is saved this often
const SEEN_LIMIT=2000;                         // newest event ids remembered for dedupe
const ERROR_REPORT_WALL_MS=600000;             // at most one error line per 10 minutes
const SEP='\u0001';
export type BattleOutcome='victory'|'defeat'|'interrupted';
export interface BattleState {
 core:{hp:number;maxHp:number};
 walls:{count:number;hp:number;maxHp:number};          // sums over frame.walls
 towers:{kind:string;level:number;count:number}[];     // grouped; towers still under construction excluded
 forts:{kind:string;level:number;count:number}[];
 enemies:{kind:string;count:number}[];
 players:{id:string;name:string;level:number;role:string;hp:number;maxHp:number;lifeState:string;deployed:boolean;weapon:string|null}[]; // joined players only; weapon = weapon?.name ?? null
}
export interface BattleEvent {t:number;wallMs:number;kind:string;source:string|null;target:string|null;amount:number|null;text:string}
export interface BattleDamage {t:number;source:string;target:string;amount:number;count:number}
export interface BattleLog {
 version:1; runId:string; waveId:string; wave:number; testMode:boolean;
 startedWallMs:number; startedGameMs:number; updatedWallMs:number; endedWallMs:number|null;
 outcome:BattleOutcome|null;
 complete:boolean;            // true only if recording started at the first battle frame and never resumed after a restart
 restarts:number; gaps:number; droppedEvents:number;
 players:{id:string;name:string}[];   // every player seen during the battle
 difficulty:{lockedBudget:number;composition:{kind:string;count:number}[]}|null;
 phases:{phase:string;phaseId:string;wallMs:number;t:number;state:BattleState}[];
 tdOutcome:{killed:number;leaked:number;adminResolved:number;total:number}|null;
 final:BattleState|null;      // state of the LAST battle frame seen (before the outcome reset)
 stats:WaveStats|null;        // from recentWaves at the end
 events:BattleEvent[];
 damage:BattleDamage[];       // per bucket: t = bucket start in game seconds since startedGameMs
 totals:{source:string;target:string;amount:number;count:number}[];  // whole battle, sorted by amount desc
}
// t everywhere = (gameMs - startedGameMs)/1000 rounded to 0.1 s; amounts rounded to 0.1.
const tenth=(x:number)=>Math.round(x*10)/10;
const tSec=(gameMs:number,start:number)=>Math.round((gameMs-start)/100)/10;
function tallyLevels(items:readonly {kind:string;level:number}[]):{kind:string;level:number;count:number}[] {
 const map=new Map<string,{kind:string;level:number;count:number}>();
 for(const x of items){const key=x.kind+SEP+x.level,hit=map.get(key);if(hit)hit.count++;else map.set(key,{kind:x.kind,level:x.level,count:1});}
 return [...map.values()].sort((a,b)=>a.kind<b.kind?-1:a.kind>b.kind?1:a.level-b.level);
}
function tallyKinds(items:readonly {kind:string}[]):{kind:string;count:number}[] {
 const map=new Map<string,number>();for(const x of items)map.set(x.kind,(map.get(x.kind)??0)+1);
 return [...map.entries()].map(([kind,count])=>({kind,count})).sort((a,b)=>a.kind<b.kind?-1:a.kind>b.kind?1:0);
}
const stateOf=(frame:PublicSnapshot):BattleState=>({
 core:{hp:Math.round(frame.core.hp),maxHp:frame.core.maxHp},
 walls:{count:frame.walls.length,hp:Math.round(frame.walls.reduce((s,w)=>s+w.hp,0)),maxHp:Math.round(frame.walls.reduce((s,w)=>s+w.maxHp,0))},
 towers:tallyLevels(frame.towers.filter(t=>t.constructionRemainingGameMs===null)),
 forts:tallyLevels(frame.forts),
 enemies:tallyKinds(frame.enemies),
 players:frame.players.filter(p=>p.joined).map(p=>({id:p.id,name:p.name,level:p.level,role:p.role,hp:Math.round(p.hp),maxHp:Math.round(p.maxHp),lifeState:p.lifeState,deployed:p.deployed,weapon:p.weapon?.name??null})),
});
export interface BattleRecorder {observe(frame:PublicSnapshot):BattleLog|null;current():BattleLog|null}
// Recorder: one battle at a time, identified by run.waveId. Id→label maps live across frames of one battle (enemies die before their kill event is seen).
export function createBattleRecorder(resume?:BattleLog|null):BattleRecorder {
 let log:BattleLog|null=resume??null;let resumePending=resume!=null;
 let cut:number|null=null;let lastSeq:number|null=null;
 const seen=new Set<string>();
 const players=new Map<string,string>(),enemies=new Map<string,string>(),towers=new Map<string,string>(),forts=new Map<string,string>();
 const damageIndex=new Map<string,BattleDamage>(),totalIndex=new Map<string,BattleLog['totals'][number]>();
 const label=(id:string|null):string|null=>{
  if(id===null)return null;
  const p=players.get(id);if(p!==undefined)return p;
  const e=enemies.get(id);if(e!==undefined)return 'враг:'+e;
  const t=towers.get(id);if(t!==undefined)return 'башня:'+t;
  const f=forts.get(id);if(f!==undefined)return 'укрепление:'+f;
  if(id.startsWith('core_'))return 'ядро';
  if(id.startsWith('wall_'))return 'стена';
  if(id.startsWith('td_'))return 'враг';
  return id;
 };
 const updateMaps=(frame:PublicSnapshot)=>{for(const p of frame.players)players.set(p.id,p.name);for(const e of frame.enemies)enemies.set(e.id,e.kind);for(const t of frame.towers)towers.set(t.id,t.kind);for(const f of frame.forts)forts.set(f.id,f.kind);};
 const clearBattleState=()=>{log=null;seen.clear();damageIndex.clear();totalIndex.clear();players.clear();enemies.clear();towers.clear();forts.clear();cut=null;};
 const isBattle=(frame:PublicSnapshot)=>frame.run.phase!=='preparation';
 const remember=(id:string)=>{seen.add(id);if(seen.size>SEEN_LIMIT)seen.delete(seen.values().next().value as string);};
 const hit=(cur:BattleLog,e:PublicEvent)=>{
  const source=label(e.sourceId)??'?',target=label(e.targetId)??'?',amount=e.amount??0;
  const bucket=Math.floor((e.gameMs-cur.startedGameMs)/BATTLE_LOG_BUCKET_GAME_MS);
  const key=bucket+SEP+source+SEP+target;
  let d=damageIndex.get(key);if(!d){d={t:bucket*BATTLE_LOG_BUCKET_GAME_MS/1000,source,target,amount:0,count:0};damageIndex.set(key,d);cur.damage.push(d);}
  d.amount=tenth(d.amount+amount);d.count++;
  const pair=source+SEP+target;let r=totalIndex.get(pair);if(!r){r={source,target,amount:0,count:0};totalIndex.set(pair,r);cur.totals.push(r);}
  r.amount=tenth(r.amount+amount);r.count++;
 };
 const ingest=(cur:BattleLog,frame:PublicSnapshot)=>{
  const events=frame.events,first=events.find(e=>!e.shot?.blast);
  if(events.length>=MAX_EVENTS&&first&&seen.size>0&&!seen.has(first.id))cur.gaps++;
  for(const e of events){
   if(seen.has(e.id))continue;remember(e.id);
   if(e.gameMs<cur.startedGameMs||(cut!==null&&e.wallMs<=cut))continue;
   if(e.kind==='shot')continue;
   if(e.kind==='hit'){hit(cur,e);continue;}
   if(cur.events.length>=BATTLE_LOG_MAX_EVENTS){cur.droppedEvents++;continue;}
   cur.events.push({t:tSec(e.gameMs,cur.startedGameMs),wallMs:e.wallMs,kind:e.kind,source:label(e.sourceId),target:label(e.targetId),amount:e.amount===null?null:tenth(e.amount),text:e.text});
  }
 };
 const start=(frame:PublicSnapshot):void=>{
  log={version:BATTLE_LOG_VERSION,runId:frame.run.id,waveId:frame.run.waveId,wave:frame.run.wave,testMode:frame.testMode,startedWallMs:frame.serverWallMs,startedGameMs:frame.gameMs,updatedWallMs:frame.serverWallMs,endedWallMs:null,outcome:null,complete:frame.run.phase==='td-build',restarts:0,gaps:0,droppedEvents:0,players:[],difficulty:{lockedBudget:frame.difficulty.lockedBudget,composition:frame.difficulty.composition.map(c=>({kind:c.kind,count:c.count}))},phases:[],tdOutcome:null,final:null,stats:null,events:[],damage:[],totals:[]};
 };
 const apply=(cur:BattleLog,frame:PublicSnapshot):void=>{
  cur.updatedWallMs=frame.serverWallMs;
  const last=cur.phases[cur.phases.length-1];
  const state=stateOf(frame);
  if(!last||last.phaseId!==frame.run.phaseId)cur.phases.push({phase:frame.run.phase,phaseId:frame.run.phaseId,wallMs:frame.serverWallMs,t:tSec(frame.gameMs,cur.startedGameMs),state});
  cur.final=state;
  const outcome=frame.run.tdOutcome;if(outcome)cur.tdOutcome={killed:outcome.killed,leaked:outcome.leaked,adminResolved:outcome.adminResolved,total:outcome.total};
  for(const p of frame.players)if(p.joined&&!cur.players.some(x=>x.id===p.id))cur.players.push({id:p.id,name:p.name});
  ingest(cur,frame);
 };
 // Finish: the finishing frame's new events belong to the old battle; then the battle is closed and returned.
 const finish=(frame:PublicSnapshot):BattleLog=>{
  const cur=log!;ingest(cur,frame);
  cur.updatedWallMs=frame.serverWallMs;cur.endedWallMs=frame.serverWallMs;
  const result=frame.recentWaves.find(r=>r.waveId===cur.waveId);
  cur.outcome=result?result.outcome:'interrupted';cur.stats=result?result.stats:null;
  cur.totals.sort((a,b)=>b.amount-a.amount);
  clearBattleState();return cur;
 };
 return {
  observe(frame){
   if(lastSeq===frame.seq)return null;lastSeq=frame.seq;
   updateMaps(frame);
   let finished:BattleLog|null=null;
   if(resumePending){
    resumePending=false;
    if(log&&isBattle(frame)&&frame.run.waveId===log.waveId){
     log.restarts++;log.complete=false;cut=log.updatedWallMs;seen.clear();
     for(const d of log.damage)damageIndex.set(Math.round(d.t*1000/BATTLE_LOG_BUCKET_GAME_MS)+SEP+d.source+SEP+d.target,d);
     for(const r of log.totals)totalIndex.set(r.source+SEP+r.target,r);
    }else if(log)finished=finish(frame);
   }else if(log&&frame.run.waveId!==log.waveId)finished=finish(frame);
   // finish() cleared the maps; refill them from this frame before a new battle starts from it.
   updateMaps(frame);
   if(!log&&isBattle(frame))start(frame);
   if(log&&isBattle(frame))apply(log,frame);
   return finished;
  },
  current(){return log;},
 };
}
const OUTCOME_NAMES:Record<BattleOutcome,string>={victory:'победа',defeat:'поражение',interrupted:'прерван'};
const KIND_NAMES:Record<string,string>={kill:'убийство',wound:'ранение',revive:'воскрешение',hospital:'в госпиталь',heal:'лечение',build:'постройка','bag-drop':'сумка выпала','bag-pickup':'сумка подобрана','gear-return':'возврат снаряжения',victory:'победа',defeat:'поражение',phase:'фаза',pause:'пауза'};
const outcomeName=(outcome:BattleOutcome|null)=>outcome===null?'идёт':OUTCOME_NAMES[outcome];
const kindName=(kind:string)=>KIND_NAMES[kind]??kind;
const shortRun=(runId:string)=>runId.replace(/^run_/,'').slice(0,8);
const mmss=(t:number)=>{const s=Math.max(0,Math.round(t));return Math.floor(s/60)+':'+String(s%60).padStart(2,'0');};
const utc=(ms:number)=>new Date(ms).toISOString().slice(0,19).replace('T',' ');
const duration=(ms:number)=>{const s=Math.max(0,Math.round(ms/1000));return Math.floor(s/60)+' мин '+(s%60)+' с';};
const listOrNone=(items:string[])=>items.length?items.join(', '):'нет';
const stateText=(s:BattleState)=>'ядро '+s.core.hp+'/'+s.core.maxHp+'; стены '+s.walls.count+' шт., '+s.walls.hp+'/'+s.walls.maxHp+'; башни: '+listOrNone(s.towers.map(t=>t.kind+' ур.'+t.level+'×'+t.count))+'; укрепления: '+listOrNone(s.forts.map(f=>f.kind+' ур.'+f.level+'×'+f.count))+'; враги: '+listOrNone(s.enemies.map(e=>e.kind+'×'+e.count));
const playersText=(s:BattleState)=>s.players.map(p=>p.name+' ур.'+p.level+' '+p.role+' '+p.hp+'/'+p.maxHp+' '+p.lifeState+(p.deployed?'':' (не в бою)'))
 .join(', ');
function resultText(log:BattleLog):string {
 const td=log.tdOutcome?{killed:log.tdOutcome.killed,leaked:log.tdOutcome.leaked}:log.stats?{killed:log.stats.tdKilled,leaked:log.stats.tdLeaked}:null;
 const parts=[td?'TD убито '+td.killed+', прорвалось '+td.leaked:'TD нет данных'];
 if(log.stats)parts.push('HD убито '+log.stats.hdKilled,'урон '+log.stats.damage,'лечение '+log.stats.healing,'воскрешений '+log.stats.revives,'предметов потеряно '+log.stats.gearLost);
 else parts.push('статистика недоступна (бой прерван)');
 return parts.join('; ');
}
export function formatBattleText(log:BattleLog):string {
 const out:string[]=[];const end=log.endedWallMs??log.updatedWallMs;
 out.push('Бой: волна '+log.wave+', забег '+shortRun(log.runId)+' — '+outcomeName(log.outcome)+(log.testMode?' (тестовый режим)':''));
 out.push('Время: '+utc(log.startedWallMs)+' – '+(log.endedWallMs===null?'идёт':utc(log.endedWallMs))+' ('+duration(end-log.startedWallMs)+')');
 out.push('Запись: '+(log.complete?'полная':'не с начала')+' (перезапусков: '+log.restarts+', пропусков событий: '+log.gaps+', не записано событий: '+log.droppedEvents+')');
 out.push('Итог: '+resultText(log));
 out.push('Сложность: '+(log.difficulty?'бюджет '+log.difficulty.lockedBudget+'; враги: '+listOrNone(log.difficulty.composition.map(c=>c.kind+'×'+c.count)):'нет данных'));
 out.push('Фазы:');
 for(const p of log.phases){out.push(' ['+mmss(p.t)+'] '+p.phase+': '+stateText(p.state));const who=playersText(p.state);if(who)out.push('        '+who);}
 if(log.final){out.push(' [конец]: '+stateText(log.final));const who=playersText(log.final);if(who)out.push('        '+who);}
 out.push('События:');
 for(const e of log.events){const who=e.source!==null&&e.target!==null?e.source+' → '+e.target:(e.source??e.target??'');out.push(' ['+mmss(e.t)+'] '+kindName(e.kind)+(who?': '+who:'')+(e.amount===null?'':' ('+e.amount+')')+(e.text?' — '+e.text:''));}
 if(log.events.length===0)out.push(' нет');
 if(log.droppedEvents>0)out.push(' … не записано событий: '+log.droppedEvents);
 out.push('Урон за бой (кто → кого):');
 for(const t of log.totals)out.push(' '+t.source+' → '+t.target+': '+t.amount+' ('+t.count+' попаданий)');
 if(log.totals.length===0)out.push(' нет');
 return out.join('\n')+'\n';
}
// One journal line per finished battle, at most 500 characters.
export function formatBattleSummary(log:BattleLog):string {
 const names=(list:string[])=>{const unique=[...new Set(list)],shown=unique.slice(0,8).join(', ')||'нет';return unique.length>8?shown+' и ещё '+(unique.length-8):shown;};
 const wounded=names(log.events.filter(e=>e.kind==='wound').map(e=>e.target??'?'));
 const hospital=names(log.events.filter(e=>e.kind==='hospital').map(e=>e.target??'?'));
 const coreDamage=tenth(log.totals.filter(t=>t.target==='ядро').reduce((s,t)=>s+t.amount,0));
 const td=log.tdOutcome?{killed:log.tdOutcome.killed,leaked:log.tdOutcome.leaked}:log.stats?{killed:log.stats.tdKilled,leaked:log.stats.tdLeaked}:null;
 const line='Бой: волна '+log.wave+' (забег '+shortRun(log.runId)+') — '+outcomeName(log.outcome)+', '+duration((log.endedWallMs??log.updatedWallMs)-log.startedWallMs)+'; '+(td?'TD убито '+td.killed+', прорвалось '+td.leaked:'TD нет данных')+'; HD убито '+(log.stats?log.stats.hdKilled:'нет данных')+'; урон по ядру '+coreDamage+'; ранены: '+wounded+'; в госпиталь: '+hospital+'. Лог: /api/admin/battles/'+log.waveId+'.txt';
 return line.length<=500?line:line.slice(0,497)+'...';
}
export interface BattleLogPort {save(log:BattleLog):void;latestOpen():BattleLog|null}
// Service: never throws; saves the battle on start, every BATTLE_LOG_FLUSH_WALL_MS, on finish and on close; one summary line per finished battle.
export function createBattleLogService(o:{store:BattleLogPort;log:(line:string)=>void;error:(line:string)=>void;wallNow:()=>number}):{observe(frame:PublicSnapshot|null):void;close():void} {
 let lastErrorWall:number|null=null;
 const fail=(error:unknown)=>{try{const now=o.wallNow();if(lastErrorWall!==null&&now-lastErrorWall<ERROR_REPORT_WALL_MS)return;lastErrorWall=now;const message=error instanceof Error?error.message:String(error);o.error('Лог боя: ошибка ('+message.slice(0,64)+'); игра продолжается без записи этого шага.');}catch{}};
 let resume:BattleLog|null=null;
 try{resume=o.store.latestOpen();}catch(error){fail(error);}
 const recorder=createBattleRecorder(resume);
 let lastFlush=o.wallNow();
 let closed=false;
 return {
  observe(frame){
   if(!frame||closed)return;
   try{
    const before=recorder.current();const finished=recorder.observe(frame);
    if(finished){try{o.store.save(finished);}catch(error){fail(error);}o.log(formatBattleSummary(finished));}
    const current=recorder.current(),now=o.wallNow();
    if(current&&(current!==before||now-lastFlush>=BATTLE_LOG_FLUSH_WALL_MS)){lastFlush=now;o.store.save(current);}
   }catch(error){fail(error);}
  },
  close(){try{const current=recorder.current();if(current)o.store.save(current);}catch(error){fail(error);}closed=true;},
 };
}
