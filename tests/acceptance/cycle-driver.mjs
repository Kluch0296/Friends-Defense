// Ticket 4.5 production-entry cycle driver (test infrastructure only; no product code).
// It copies the already-built dist into an isolated work directory, starts dist/main.js with the trusted simulator and
// Discord disabled, drives the game only through scripts/simulate.mjs player commands, reads the public snapshot and the
// durable SQLite store read-only, and returns a compact report. Every hard check throws on failure.
// Scenarios (roster 1..10):
//  'victory': wave 1 perfect TD (machine-gun towers) -> empty-HD victory; wave 2 no towers -> leaks -> HD victory by owned
//             weapons; wave 3 Preparation paid wall repair; wave 3 lock, paused hold, restart comparison.
//  'defeat' : wave 1 perfect TD victory; wave 2 no towers, heroes cannot fire -> natural core defeat -> new run;
//             new-run wave 1 core defeat again -> third run; the evacuated hero recovers on its real-time deadline and
//             is discharged in the third-run Preparation (5.1); third-run lock, paused hold, restart comparison.
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {cpSync,existsSync,mkdirSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {createServer} from 'node:net';
import {createHash,randomBytes} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {moduleAt} from '../helpers.mjs';
import {adminActivity,standForStructureCommand} from './production-harness.mjs';
const {wallNearCore}=await moduleAt('src/domain/home-defense.ts');
// run25: the town wall is a column of segments; wall HP checks use the total over all segments.
const wallHp=s=>s.walls.reduce((a,x)=>a+x.hp,0),wallMaxHp=s=>s.walls.reduce((a,x)=>a+x.maxHp,0);
const FORT_SLOTS=[{x:20,y:12},{x:20,y:14},{x:22,y:12},{x:22,y:14},{x:24,y:13}];

const ALPHABET='АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ';
export const coord=c=>{let n=c.x+1,t='';while(n>0){n--;t=ALPHABET[n%33]+t;n=Math.floor(n/33);}return t+(c.y+1);};
const sha=b=>createHash('sha256').update(b).digest('hex'),sleep=ms=>new Promise(r=>setTimeout(r,ms));
function sortKeys(v){return Array.isArray(v)?v.map(sortKeys):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,sortKeys(v[k])])):v;}
const canon=v=>JSON.stringify(sortKeys(v));
const ROLES=[['!оборона','defense'],['!атака','attack'],['!медик','medic']];
// Epic 9.2: level and XP belong to the run and reset on defeat; skills and achievements are the permanent profile.
const permanent=p=>({id:p.id,skills:p.skills,achievements:[...p.achievements].sort()});
// XP a hero earned from waves between two snapshots: total XP (levels spent included) minus the trainingXp every new skill rank
// pays (progression.ts awardSkillWork). Since the 34-monster bestiary (3c1fd12) waves are big enough that a pistol hero can rank up
// shooting in the HD by practice, and whether one does depends on which hero lands the kills.
const totalXp=(p,c)=>p.xp+c.progression.nextLevelXpFactor*p.level*(p.level-1)/2;
const waveXp=(before,after,c)=>totalXp(after,c)-(before?totalXp(before,c):0)-c.tasks.trainingXp*Object.keys(after.skills).reduce((sum,k)=>sum+Math.max(0,after.skills[k]-(before?.skills[k]??after.skills[k])),0);
// Wave-n victory XP of an active hero: waveXpBase + waveXpFactor·n (9.8: 10 + 5·n, so 15 and 20 for waves 1 and 2).
const victoryXp=(n,c)=>c.progression.waveXpBase+c.progression.waveXpFactor*n;
const indexOf=p=>Number(/(\d+)$/.exec(p.name)[1])-1;
const EMPTY_STATS={tdKilled:0,tdLeaked:0,hdKilled:0,adminResolved:0,damage:0,healing:0,revives:0,gearReturned:0,gearLost:0,rewards:{},teamReserve:0};
// Defeat-scenario real hospital duration. 5.1 discharges a ready patient in the next running Preparation, so the deadline must fall after
// the new-run wave-1 lock (one Preparation after the first defeat; the wall can only be later) and before the third-run lock (about two
// Preparations after it; the wall can only be later). cf7ba15: heroes walk to a fort before building it, so the driver's Preparation is 60 s
// (forts take 20 s plus the walk); 90 s keeps both margins wide.
export const DEFEAT_HOSPITAL_WALL_MS=90000;
// Defeat-scenario training period: rank 1 needs 4*T/1.5 work, well above the at most 4 * 3 600 000 credited for one 'cannot fire' stick hit.
const DEFEAT_TRAINING_GAME_MS=36000000;
// One hit from any enemy wounds the 100 HP front hero, including the stick's damage absorption.
const DEFEAT_DAMAGE_FACTOR=24;

/** Enumerated scenario tuning. Enemy threat costs, unlocks, HP and mix stay at their defaults. */
// observableHD (8.3b, TB1): only runCycleScenario's victory passes it. A slower pistol and a stronger wall keep the leaking Hero Defense alive for 2.5–3 game s, so the hold pause sent by three CLI processes lands inside it; the shared tuneConfig(raw,scenario) of the frozen 8.1 drills is unchanged.
// preparationGameMs: the frozen 8.1 drills keep 30 s; the cycle driver passes a longer one because cf7ba15 makes a hero walk to a fort before it builds.
export function tuneConfig(raw,scenario,{observableHD=false,fastForts=false,preparationGameMs=30000}={}){
 const c=structuredClone(raw);
 // 9.8: action XP differs per hero (forts, towers, kills); the driver pins the wave XP alone, so it is off here (tests/domain/action-xp.test.mjs covers it).
 delete c.progression.actionXp;
 // The production budgets these scenarios pin are the GDD §5 oracle values: routeFactorMin=routeFactorMax=1 keeps them route-neutral (U3 route factor: route-balance.test.mjs).
 c.maps.routeFactorMin=1;c.maps.routeFactorMax=1;
 c.phases.preparationGameMs=preparationGameMs;c.phases.tdBuildGameMs=12000;c.combat.spawnIntervalGameMs=50;for(const e of c.combat.enemies)e.speed=10;
 // These cycle scenarios use a 30-second Preparation and assert that its first forts complete.
 if(fastForts)c.construction.fortGameMs=20000;
 const mg=c.catalogs.towers.find(t=>t.kind==='machinegun').levels[0];mg.damage=100000;mg.rangeCells=64;mg.intervalGameMs=50;
 const pistol=c.catalogs.weapons.find(w=>w.kind==='pistol');
 if(scenario==='victory'){pistol.damage=1000;pistol.range=100;pistol.intervalGameMs=observableHD?2000:50;if(observableHD){c.combat.wallHp=1000;c.combat.hdBatchSize=64;}}
 else {pistol.intervalGameMs=3600000;c.catalogs.weapons.find(w=>w.kind==='stick').intervalGameMs=3600000;c.injury.hospitalWallMs=DEFEAT_HOSPITAL_WALL_MS;
  for(const enemy of c.combat.enemies)enemy.damage*=DEFEAT_DAMAGE_FACTOR;
  // Scale the hulls with enemy damage so the natural core defeat still takes several attacks.
  c.combat.wallHp=60*DEFEAT_DAMAGE_FACTOR;c.combat.coreHp=400*DEFEAT_DAMAGE_FACTOR;
  // The pinned oracle budgets use the pre-x5 hero's health and power weight.
  c.starter.hp=100;c.progression.hpPerLevel=5;c.progression.hpPerEndurance=2;c.difficulty.hpPowerWeight=0.15;
  // e3abd73: a hit credits one weapon interval of skill practice, and the 'cannot fire' stick interval above is one game hour, so Hero 01's
  // single stick hit would grant about a dozen endurance ranks and their XP. The scenario never trains; a long training period keeps the
  // rank thresholds above that credit, so the permanent profile, the XP checks and the pinned budgets stay as designed.
  c.tasks.trainingGameMs=DEFEAT_TRAINING_GAME_MS;}
 const overrides={'progression.actionXp':null,'maps.routeFactorMin':1,'maps.routeFactorMax':1,'phases.preparationGameMs':preparationGameMs,'phases.tdBuildGameMs':12000,'combat.spawnIntervalGameMs':50,'combat.enemies[*].speed':10,'towers.machinegun.levels[0]':{damage:100000,rangeCells:64,intervalGameMs:50},
  ...(fastForts?{'construction.fortGameMs':c.construction.fortGameMs}:{}),
  ...(scenario==='victory'?{'weapons.pistol':{damage:1000,range:100,intervalGameMs:observableHD?2000:50},...(observableHD?{'combat.wallHp':1000,'combat.hdBatchSize':64}:{})}:{'weapons.pistol':{intervalGameMs:3600000},'weapons.stick':{intervalGameMs:3600000},'combat.enemies[*].damageFactor':DEFEAT_DAMAGE_FACTOR,'combat.wallHp':c.combat.wallHp,'combat.coreHp':c.combat.coreHp,'starter.hp':100,'progression.hpPerLevel':5,'progression.hpPerEndurance':2,'difficulty.hpPowerWeight':0.15,'injury.hospitalWallMs':DEFEAT_HOSPITAL_WALL_MS,'tasks.trainingGameMs':DEFEAT_TRAINING_GAME_MS})};
 return {config:c,overrides};
}

export async function runCycleScenario({repo,workDir,scenario,players,restart=true,onHold=null,onStage=null,retainOnFailure=false,scenarioTimeoutMs=120000,log=()=>{}}){
 if(!['victory','defeat'].includes(scenario)||!Number.isInteger(players)||players<1||players>10)throw new Error('BAD_SCENARIO');
 repo=resolve(repo);workDir=resolve(workDir);if(existsSync(workDir))throw new Error('WORKDIR_EXISTS '+workDir);
 const APP=join(workDir,'app'),DIST=join(APP,'dist'),DATA=join(workDir,'data'),DB=join(DATA,'world.sqlite'),ENV=join(workDir,'runtime.env'),ACCESS=join(workDir,'synthetic-access.json');
 const checks=[],commands=[],phases=[],waves=[],launches=[],observations={};let child=null,childLog=[],url='',adminToken='',counter=0,identity=null,didPass=false;
 const check=(ok,name,detail)=>{checks.push({name,ok:!!ok,detail});if(!ok)throw new Error('CHECK_FAILED '+name+' '+JSON.stringify(detail).slice(0,2000));};
 const alive=()=>child&&child.exitCode===null&&child.signalCode===null;
 const get=async path=>{const r=await fetch(url+path,{signal:AbortSignal.timeout(5000),cache:'no-store'});if(!r.ok)throw new Error('HTTP '+r.status);return r.json();};
 const snapshot=()=>get('/api/snapshot');
 const observe=s=>{const key=[s.run.id,s.run.wave,s.run.phase,s.run.phaseId].join('|');if(phases.at(-1)?.key!==key)phases.push({key,gameMs:s.gameMs,runId:s.run.id,wave:s.run.wave,waveId:s.run.waveId,phase:s.run.phase,lockedBudget:s.difficulty.lockedBudget,paused:s.paused});};
 const waitUntil=async(pred,label,ms=120000,each=null)=>{let end=Date.now()+ms,last=null;while(Date.now()<end){if(!alive())throw new Error('SERVER_EXIT '+label+' '+Buffer.concat(childLog).toString('utf8').slice(-1500));try{last=await snapshot();}catch{await sleep(100);continue;}observe(last);if(pred(last))return last;if(each){const completedStageTime=observerHeldWallMs;await each(last);end+=observerHeldWallMs-completedStageTime;}await sleep(100);}throw new Error('TIMEOUT '+label+' last='+JSON.stringify(last&&{seq:last.seq,serverWallMs:last.serverWallMs,gameMs:last.gameMs,run:last.run,paused:last.paused,pauseReasons:last.pauseReasons,players:last.players.map(p=>({id:p.id,lifeState:p.lifeState,activity:p.activity,deployed:p.deployed})),enemies:last.enemies.length,wall:wallNearCore(last),core:last.core}));};
 const db=()=>new DatabaseSync(DB,{readOnly:true});
 const readWorld=()=>{const d=db();try{const row=d.prepare('SELECT revision,gameMs,json FROM world WHERE id=1').get();return {revision:Number(row.revision),gameMs:Number(row.gameMs),world:JSON.parse(row.json)};}finally{d.close();}};
 // Schema 5 (8.3a, T1): no reward ledger. A settled wave is its saved recentWaves row; its TD kill shares are that row's stats.rewards.
 const historyOf=waveId=>readWorld().world.recentWaves.filter(r=>r.waveId===waveId);
 const tdShares=waveId=>({...(historyOf(waveId)[0]?.stats.rewards??{})});
 const launch=()=>{child=spawn(process.execPath,[join(DIST,'main.js'),'--config-env='+ENV,'--discord-access-file='+ACCESS,'--discord-register-timeout-ms=60000','--trusted-simulator'],{cwd:workDir,windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,DISCORD_TOKEN:'',ADMIN_TOKEN:''}});childLog=[];child.stdout.on('data',d=>childLog.push(d));child.stderr.on('data',d=>childLog.push(d));launches.push({n:launches.length+1});log('launch '+launches.length);};
 const stop=async()=>{if(!child)return;const c=child;if(c.exitCode===null&&c.signalCode===null){c.kill('SIGTERM');const t=setTimeout(()=>{try{c.kill('SIGKILL');}catch{}},10000);await once(c,'exit');clearTimeout(t);}launches.at(-1).exitCode=c.exitCode;launches.at(-1).signal=c.signalCode;child=null;};
 const ready=async()=>{const end=Date.now()+60000;while(Date.now()<end){if(!alive())throw new Error('SERVER_EXIT_BEFORE_READY '+Buffer.concat(childLog).toString('utf8').slice(-1500));try{const h=await get('/api/health');if(h.ready)return h;}catch{}await sleep(150);}throw new Error('HEALTH_TIMEOUT');};
 const cmd=async(i,text,expect)=>{
  // cf7ba15: a hero walks to a tower before building or upgrading it; the driver measures waves and accounting, so the hero is stood on the target first.
  await standForStructureCommand(ENV,{player:i,token:adminToken},text);
  const actor='fd45-p'+String(i+1).padStart(2,'0'),receipt='fd45-'+scenario+'-'+(++counter),args=[join(repo,'scripts','simulate.mjs'),'--config-env='+ENV,'--actor='+actor,'--receipt='+receipt,'--command='+text,...(text==='!старт'?['--name=Герой '+String(i+1).padStart(2,'0')]:[])];
  const proc=spawn(process.execPath,args,{cwd:workDir,windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,DISCORD_TOKEN:'',ADMIN_TOKEN:''}}),parts=[];proc.stdout.on('data',d=>parts.push(d));proc.stderr.on('data',d=>parts.push(d));
  const [code]=await once(proc,'close'),out=Buffer.concat(parts).toString('utf8').trim();let result=null;try{result=JSON.parse(out.split(/\r?\n/u)[0]);}catch{}
  const rec={receipt,actor,command:text,exit:code,ok:result?.ok??null,code:result?.code??null};commands.push(rec);log(JSON.stringify(rec));
  if(expect!==undefined){const allowed=Array.isArray(expect)?expect:[expect];check(result&&allowed.includes(result.code),'command '+text+' by '+actor+' returns '+allowed.join('|'),{...rec,message:result?.message});}
  return result;};
 const lockCheck=(label,s,expectPrevious)=>{
  const {world:w}=readWorld(),l=w.threatLock,r=w.tdRuntime;
  check(l&&r&&l.runId===w.runId&&l.waveId===w.waveId&&l.mapId===r.mapId&&l.phaseId===r.buildPhaseId&&l.scheduleIdentity===r.scheduleIdentity,label+': lock binds current run/wave/map/build phase/schedule',{lock:l&&{runId:l.runId,waveId:l.waveId,mapId:l.mapId,phaseId:l.phaseId},runtime:r&&{mapId:r.mapId,buildPhaseId:r.buildPhaseId}});
  const counts={};for(const e of r.schedule)counts[e.kind]=(counts[e.kind]??0)+1;const spent=l.composition.reduce((a,c)=>a+c.count*c.threatCost,0);
  check(canon(counts)===canon(Object.fromEntries(l.composition.map(c=>[c.kind,c.count])))&&spent===l.lockedBudget,label+': schedule counts reconcile with the locked composition and spend exactly the locked budget',{counts,composition:l.composition,spent,budget:l.lockedBudget});
  check(s.difficulty.lockedWaveId===l.waveId&&s.difficulty.lockedBudget===l.lockedBudget&&canon(s.difficulty.composition)===canon(l.composition),label+': public difficulty view mirrors the lock',{lockedWaveId:s.difficulty.lockedWaveId,lockedBudget:s.difficulty.lockedBudget});
  if(expectPrevious===null)check(l.previousBudget===null&&w.wave===1,label+': first lock of a run is wave 1 without a previous budget',{wave:w.wave,previousBudget:l.previousBudget});
  else check(l.previousBudget===expectPrevious&&l.lockedBudget>=expectPrevious+l.coefficients.minWaveIncrease&&l.lockedBudget<=Math.ceil(expectPrevious*l.coefficients.growthCap-1e-9),label+': budget grows by at least minWaveIncrease and at most the growth cap',{previous:expectPrevious,locked:l.lockedBudget,capReason:l.capReason});
  return {wave:w.wave,runId:w.runId,waveId:w.waveId,lockedBudget:l.lockedBudget,rawBudget:l.rawBudget,previousBudget:l.previousBudget,capReason:l.capReason,effectivePlayers:l.effectivePlayers,fortDps:l.fortDps,
   players:l.players.map(p=>({playerId:p.playerId,activity:p.activity,lifeState:p.lifeState,eligible:p.eligible,contribution:p.contribution})),composition:l.composition,scheduled:r.schedule.length,scheduleIdentity:r.scheduleIdentity};};
 // One natural outcome for the locked source wave, read from its saved recentWaves row (schema 5).
 const settleCheck=(label,lock,expected)=>{
  const {world:w}=readWorld(),outs=w.recentWaves.filter(r=>r.waveId===lock.waveId);check(outs.length===1,label+': exactly one saved outcome row for the source wave',{count:outs.length});
  const h=outs[0],st=h.stats,leaked=st.tdLeaked;
  check(h.outcome===expected&&h.wave===lock.wave,label+': natural '+expected+' recorded for the source wave',{outcome:h.outcome,wave:h.wave});
  check(st.tdKilled+st.tdLeaked+st.adminResolved===lock.scheduled&&st.adminResolved===0,label+': every scheduled enemy is exactly TD-killed or leaked',{scheduled:lock.scheduled,tdKilled:st.tdKilled,tdLeaked:st.tdLeaked});
  if(expected==='victory')check(st.hdKilled===leaked,label+': every transferred survivor is HD-killed and none remain',{transferred:leaked,hdKilled:st.hdKilled});
  else check(st.hdKilled<=leaked&&w.wave===1,label+': the core defeat resets to wave 1 and HD kills never exceed the transferred survivors',{transferred:leaked,hdKilled:st.hdKilled,wave:w.wave});
  // T1 equivalents of the typed closure: HD kill rows are stats.hdKilled; the remainder is what the HD kills did not cover;
  // a natural defeat is the core reaching zero (the settled world already carries the reset hulls).
  return {result:h.outcome,finalStats:st,wall:wallHp(w),core:h.outcome==='defeat'?0:w.core.hp,forts:w.forts.map(f=>({kind:f.kind,hp:f.hp})),transferred:leaked,hdKillRows:st.hdKilled,remaining:leaked-st.hdKilled,destination:{runId:w.runId,waveId:w.waveId},eventGameMs:w.phaseStartedGameMs};};
 // !актив/!пассив are gone: holds and resumes use the admin activity operation (the player commands still drive everything else).
 const setActivity=async(i,mode)=>{const receipt='fd45-'+scenario+'-activity-'+(++counter),result=await adminActivity(url,mode,{player:i,token:adminToken,requestId:receipt});commands.push({receipt,actor:'admin',command:'admin-player-activity '+mode+' #'+(i+1),exit:0,ok:result?.ok??null,code:result?.code??null});check(result?.code==='ADMIN_PLAYER_ACTIVITY','activity '+mode+' of player '+(i+1)+' returns ADMIN_PLAYER_ACTIVITY',{result});return result;};
 const hold=async label=>{for(let i=0;i<players;i++)await setActivity(i,'manual-passive');const s=await waitUntil(x=>x.paused&&x.pauseReasons.includes('no-active-players'),label+' paused',20000);if(onHold)await onHold({label,url,snapshot:s});return s;};
 // Optional native-observer holds use only ordinary player activity commands. They are absent from the default audit path.
 let observerHeldWallMs=0;const observeStage=async(label,initial)=>{if(!onStage)return;const active=initial.players.filter(p=>p.activity==='active').map(indexOf);await Promise.all(active.map(i=>setActivity(i,'manual-passive')));const held=await waitUntil(x=>x.paused&&x.pauseReasons.includes('no-active-players'),label+' observer pause',20000);try{const stageStart=Date.now();await onStage({label,url,snapshot:held});observerHeldWallMs+=Date.now()-stageStart;}finally{await Promise.all(active.map(i=>setActivity(i,'active')));if(active.length)await waitUntil(x=>!x.paused,label+' observer resume',20000);}};
 const restartCompare=async label=>{
  const before=readWorld(),s0=await snapshot();await stop();launch();await ready();const s=await snapshot();observe(s);await sleep(1000);const after=readWorld(),s1=await snapshot();
  // Whole durable world, minus the two wall-clock-derived fields the boot sweep may legitimately advance.
  const durable=w=>{const c=structuredClone(w);delete c.lastObservedWallMs;for(const p of c.players)delete p.recoveryReady;return c;},a=durable(before.world),b=durable(after.world),diff=[...new Set([...Object.keys(a),...Object.keys(b)])].filter(k=>canon(a[k])!==canon(b[k]));
  // 8.3a T3 (D1 initial): a start whose sweep changes nothing but the observed wall clock writes no save, so the revision may stay.
  check(diff.length===0&&after.revision>=before.revision,label+': the restarted process keeps the durable world byte-equal to the pre-restart world (run, lock, schedule, structures, items and every hero), except the observed wall clock and wall-clock recovery readiness',{diff,revision:[before.revision,after.revision]});
  check(before.gameMs===after.gameMs&&s1.paused&&s0.sessionEpoch!==s.sessionEpoch,label+': restart keeps the paused game clock and starts a new session epoch',{gameMs:[before.gameMs,after.gameMs],paused:s1.paused});
  return {gameMs:after.gameMs,revisionBefore:before.revision,revisionAfter:after.revision,sessionEpochChanged:true};};
 const towerWave=async label=>{
  const s=await waitUntil(x=>x.run.phase==='td-build'&&x.difficulty.lockedWaveId===x.run.waveId,label+' TD_BUILD');const cells=s.map.buildable,builders=[...Array(players).keys()].filter(i=>i===0||i>=3);
  for(const [k,i] of builders.entries())await cmd(i,'!башня пулемёт '+coord(cells[k]),'TOWER_BUILDING');
  const built=await waitUntil(x=>x.towers.length===builders.length&&x.towers.every(t=>t.constructionRemainingGameMs===null),label+' towers built',30000);
  check(built.run.phase==='td-build'&&new Set(built.towers.map(t=>t.ownerId)).size===builders.length,label+': every builder owns one finished machine-gun tower before the assault',{phase:built.run.phase,towers:built.towers.length});
  await observeStage(label==='wave 1'?'built-td':'built-td-wave-'+built.run.wave,built);
  return {snapshot:s,built,towers:builders.length};};
 const resetCheck=(label,beforePlayers,s,o)=>{
  const {world:w}=readWorld(),was=beforePlayers.map(permanent),now=s.players.map(permanent);
  check(canon(was)===canon(now),label+': permanent profile (skills, achievements) survives the defeat',{before:was,after:now});
  const living=s.players.filter(p=>p.lifeState==='alive');
  check(s.players.length===players&&s.players.every(p=>p.resources.coins===160&&p.resources.ore===4&&p.resources.medkits===1&&p.weapon!==null&&p.weapon.usable)&&living.every(p=>p.deployed),label+': every hero, hospitalized ones included, restarts with the new-run economy (160/4/1) and a usable weapon, and living heroes are redeployed',s.players.map(p=>({name:p.name,lifeState:p.lifeState,resources:p.resources,weapon:p.weapon?.catalogId??null,usable:p.weapon?.usable??null,deployed:p.deployed})));
  check(s.forts.length===0&&s.towers.length===0&&s.enemies.length===0&&wallNearCore(s).hp===wallNearCore(s).maxHp&&s.core.hp===s.core.maxHp&&w.wave===1&&w.runId===o.destination.runId&&w.waveId===o.destination.waveId&&canon(s.stats)===canon(EMPTY_STATS)&&w.teamReserve===0&&w.remainderCursor===0,label+': run structures, the whole wave statistics block and the team reserve reset into the new wave-1 destination',{forts:s.forts.length,wall:wallNearCore(s),core:s.core,runId:w.runId,stats:s.stats,teamReserve:w.teamReserve,remainderCursor:w.remainderCursor});
  check(s.players.filter(p=>p.lifeState==='hospitalized').every(p=>!p.deployed&&p.position===null),label+': evacuated heroes stay hospitalized and undeployed',s.players.map(p=>({lifeState:p.lifeState,deployed:p.deployed})));
  return w;};
 // HD watcher for the defeat scenario: records the first wound and probes the 5.1 medical commands once. The helper's
 // !помочь/!лечить start a channel in reach or a walk to the patient out of reach (80fd2c4: MOVING replaced NOT_ADJACENT); either is
 // cancelled with !отмена, which refunds the reserve, or the command is refused without any cost, so the
 // helper's medkits end unchanged; the wounded hero's own tactical command is refused NOT_ALIVE.
 const MEDICAL_CODES=['TASK_STARTED','MOVING','NO_TARGET','NOT_MEDIC','NOT_ALIVE'];
 const medicalProbe=async s=>{
  if(observations.probed)return;const wounded=s.players.find(p=>p.lifeState==='wounded'),helper=s.players.find(p=>p.lifeState==='alive'&&p.deployed);if(!wounded)return;
  observations.probed=true;observations.firstWound={gameMs:s.gameMs,player:wounded.name,bleedRemainingGameMs:wounded.bleedRemainingGameMs};
  if(helper){const before=helper.resources.medkits,probe=async(text,key)=>{const r=await cmd(indexOf(helper),text,MEDICAL_CODES);observations[key]=r?.code??null;if(r?.code==='TASK_STARTED'||r?.code==='MOVING'){const cancel=await cmd(indexOf(helper),'!отмена','CANCELED');observations[key+'Cancel']=cancel?.code??null;}};
   await probe('!помочь','reviveCommand');await probe('!лечить','healCommand');observations.helperMedkits=[before,(await snapshot()).players.find(p=>p.id===helper.id)?.resources.medkits??null];}
  const own=await cmd(indexOf(wounded),'!оборона');observations.woundedRoleCommand=own?.code??null;await observeStage('wounded-before-hospital',s);};
 try{
  mkdirSync(workDir,{recursive:true});mkdirSync(APP);mkdirSync(DATA);cpSync(join(repo,'dist'),DIST,{recursive:true});
  const cfgPath=join(DIST,'config','game.json'),sourceText=readFileSync(cfgPath,'utf8'),{config,overrides}=tuneConfig(JSON.parse(sourceText),scenario,{observableHD:scenario==='victory',fastForts:true,preparationGameMs:60000});
  // The hospital scenario needs a particular hero to be wounded and the other to stay clear of the route.
  if(scenario==='defeat'){
   config.maps.home={width:36,height:26};
   overrides['maps.home']=config.maps.home;
  }
  writeFileSync(cfgPath,JSON.stringify(config,null,2)+'\n');
  const srv=createServer();await new Promise(ok=>srv.listen(0,'127.0.0.1',ok));const port=srv.address().port;await new Promise(ok=>srv.close(ok));url='http://127.0.0.1:'+port;
  adminToken=randomBytes(24).toString('hex');writeFileSync(ENV,'ADMIN_TOKEN='+adminToken+'\nDISCORD_TOKEN=\nHOST=127.0.0.1\nPORT='+port+'\nDATA_DIR='+JSON.stringify(DATA)+'\nPUBLIC_ORIGIN='+url+'\nCOOKIE_SECURE=false\n');writeFileSync(ACCESS,'{"allowedUserIds":[]}\n');
  identity={compiledMainSha256:sha(readFileSync(join(repo,'dist','main.js'))),copiedMainSha256:sha(readFileSync(join(DIST,'main.js'))),sourceConfigSha256:sha(sourceText),tunedConfigSha256:sha(readFileSync(cfgPath)),simulatorSha256:sha(readFileSync(join(repo,'scripts','simulate.mjs'))),overrides};
  check(identity.compiledMainSha256===identity.copiedMainSha256,'compiled dist copied byte-identically',{sha256:identity.compiledMainSha256});
  launch();await ready();const s0=await snapshot();observe(s0);
  check(s0.testMode===true&&s0.run.phase==='preparation'&&s0.run.wave===1&&s0.players.length===0,'trusted simulator starts a fresh wave-1 Preparation in test mode',{testMode:s0.testMode,phase:s0.run.phase,wave:s0.run.wave});
  // Wave 1 Preparation: join, roles, weapon, forts and a wrong-phase tower refusal.
  for(let i=0;i<players;i++)await cmd(i,'!старт','JOINED');
  for(let i=0;i<players;i++)await cmd(i,ROLES[i%3][0],'ROLE_SET');
  await cmd(0,'!оружие пистолет',['EQUIPPED','ALREADY_EQUIPPED']);await cmd(0,'!башня пулемёт А1','WRONG_PHASE');
  const home=await snapshot(),slots=FORT_SLOTS,fortCount=(players>=2?1:0)+(players>=3?1:0);check(slots.length>=2,'home map exposes fort slots',{fortSlots:slots.length});
  if(players>=2)await cmd(1,'!укрепление баррикада '+coord(slots[0]),'TASK_STARTED');if(players>=3)await cmd(2,'!укрепление турель '+coord(slots[1]),'TASK_STARTED');
  const forted=await waitUntil(x=>x.forts.length===fortCount&&x.players.every(p=>!p.task),'forts built in Preparation',150000);
  check(forted.run.phase==='preparation'&&forted.run.wave===1,'paid forts complete during wave-1 Preparation',{phase:forted.run.phase,forts:forted.forts.map(f=>f.kind)});
  check(forted.players.every(p=>p.role===ROLES[indexOf(p)%3][1]&&p.lifeState==='alive'&&p.deployed),'every chosen role is visible in the public roster',forted.players.map(p=>p.role));
  // Wave 1: perfect TD -> empty HD -> victory.
  const w1=await towerWave('wave 1'),lock1=lockCheck('wave 1',w1.snapshot,null);
  check(lock1.players.length===players&&lock1.players.every(p=>p.eligible&&p.activity==='active'&&p.lifeState==='alive'&&p.contribution===1),'wave 1: every joined hero is an eligible active contributor',lock1.players);
  const prep2=await waitUntil(x=>x.run.wave===2&&x.run.phase==='preparation','wave 1 victory'),o1=settleCheck('wave 1',lock1,'victory');await observeStage('perfect-outcome',prep2);
  check(o1.transferred===0&&o1.finalStats.tdLeaked===0&&o1.finalStats.tdKilled===lock1.scheduled&&o1.finalStats.hdKilled===0,'wave 1 is a perfect TD: zero leaks and an empty-HD victory',o1.finalStats);
  check(prep2.run.id===lock1.runId&&prep2.towers.length===0&&prep2.forts.length===fortCount&&wallNearCore(prep2).hp===wallNearCore(prep2).maxHp&&prep2.core.hp===prep2.core.maxHp&&prep2.map.id===home.map.id,'victory keeps the run, home map, forts and wall/core while TD towers reset',{towers:prep2.towers.length,forts:prep2.forts.length,wall:wallNearCore(prep2),core:prep2.core});
  check(prep2.players.every(p=>waveXp(forted.players.find(q=>q.id===p.id),p,config)===victoryXp(1,config)&&p.achievements.includes('first-wave')&&p.deployed&&p.lifeState==='alive'),'wave-1 victory grants '+victoryXp(1,config)+' XP and the first-wave achievement to every hero',prep2.players.map(p=>({xp:p.xp,level:p.level,skills:p.skills,achievements:p.achievements})));
  const paid1=tdShares(lock1.waveId),carry1=prep2.players.map(p=>{const b=w1.built.players.find(q=>q.id===p.id);return {name:p.name,before:b?.resources??null,after:p.resources,shares:paid1[p.id]??0};});
  check(carry1.every(c=>c.before&&c.after.coins===c.before.coins+c.shares&&c.after.ore===c.before.ore&&c.after.medkits===c.before.medkits)&&canon(o1.finalStats.rewards)===canon(paid1),'wave 1: every hero carries its resources through the victory plus exactly its TD kill shares, and the wave reward statistics equal those shares',{carry:carry1,rewards:o1.finalStats.rewards});
  waves.push({label:'wave 1',lock:lock1,outcome:o1,towers:w1.towers,forts:fortCount,players:prep2.players.map(p=>({name:p.name,role:p.role,xp:p.xp,resources:p.resources}))});
  if(scenario==='victory'){
   // Anchor south of the main defense slots so the monsters reach the wall before engaging the heroes.
   const rampart={x:prep2.map.layout.wallColumn-1,y:prep2.core.cell.y+8};
   for(let i=0;i<players;i++)await cmd(i,'!позиция '+coord(rampart),'ANCHOR_SET');
   // Wave 2: no towers -> every enemy leaks -> HD victory by owned weapons; a road-cell tower is refused.
   const td2=await waitUntil(x=>x.run.wave===2&&x.run.phase==='td-build'&&x.difficulty.lockedWaveId===x.run.waveId,'wave 2 TD_BUILD'),lock2=lockCheck('wave 2',td2,lock1.lockedBudget);
   const road=td2.map.routes[0].cells[Math.floor(td2.map.routes[0].cells.length/2)];await cmd(0,'!башня пулемёт '+coord(road),'ROAD_CELL');
   const hd=await waitUntil(x=>x.run.phase==='hero-defense'&&x.run.wave===2&&x.enemies.length>0,'wave 2 HD with published enemies');
   check(hd.run.tdOutcome&&hd.run.tdOutcome.transferred===lock2.scheduled&&hd.run.tdOutcome.empty===false&&hd.towers.length===0,'wave 2 leaks every scheduled enemy into a non-empty HD on the home map',hd.run.tdOutcome);
   await observeStage('leaking-hd',hd);
   const prep3=await waitUntil(x=>x.run.wave===3&&x.run.phase==='preparation','wave 2 HD victory'),o2=settleCheck('wave 2',lock2,'victory');
   check(o2.transferred===lock2.scheduled&&o2.finalStats.hdKilled===o2.transferred,'wave 2 HD kills every transferred survivor',o2.finalStats);
   check(prep3.run.id===lock1.runId&&wallHp(prep3)===o2.wall&&prep3.core.hp===o2.core&&prep3.forts.length===o2.forts.length&&canon(prep3.forts.map(f=>f.hp))===canon(o2.forts.map(f=>f.hp)),'HD victory carries the surviving wall/core HP and forts into the next wave',{wall:[o2.wall,wallHp(prep3)],core:[o2.core,prep3.core.hp],forts:o2.forts});
   check(prep3.players.every(p=>waveXp(prep2.players.find(q=>q.id===p.id),p,config)===victoryXp(2,config)),'wave-2 victory adds '+victoryXp(2,config)+' XP to every hero (skill-rank practice XP aside)',prep3.players.map(p=>({xp:p.xp,level:p.level,skills:p.skills})));
   check(prep3.players.length===players&&prep3.players.every(p=>{const b=prep2.players.find(q=>q.id===p.id);return b&&canon(p.resources)===canon(b.resources);}),'wave 2: every hero carries its resources unchanged through the leaking HD victory (no TD kills, HD kills pay no coins, no command spent)',prep3.players.map(p=>({name:p.name,before:prep2.players.find(q=>q.id===p.id)?.resources??null,after:p.resources})));
   const repairer=players===1?0:1,before=prep3.players.find(p=>indexOf(p)===repairer);check(wallHp(prep3)<wallMaxHp(prep3),'wave 2 HD damaged the wall before victory',{damaged:prep3.walls.filter(x=>x.hp<x.maxHp)});
   // run25 H3: the repair chain walks over the damaged segments and repairs them while resources last, so the step waits for the chain to end.
   const RC=config.tasks,UNIT=RC.repairHp.preparation,COINS=RC.repairCost.coins,ORE=RC.repairCost.ore;
   const hpSum=wallHp,sum0=hpSum(prep3),needed=prep3.walls.reduce((a,x)=>a+Math.ceil((x.maxHp-x.hp)/UNIT),0);
   await cmd(repairer,'!ремонт стена','TASK_STARTED');
   // The chain ends when the walls are whole or the hero cannot pay; TD_BUILD cuts a longer chain short (the order is Preparation/HD only).
   const finished=x=>{const r=x.players.find(p=>indexOf(p)===repairer);return !r.task&&(hpSum(x)===wallMaxHp(x)||r.resources.coins<COINS||r.resources.ore<ORE);},chainDone=x=>hpSum(x)>sum0&&(finished(x)||x.run.phase!=='preparation');
   const repaired=await waitUntil(chainDone,'paid wall repair chain',120000),after=repaired.players.find(p=>indexOf(p)===repairer);
   const sum1=hpSum(repaired),cycles=(before.resources.coins-after.resources.coins)/COINS,affordable=Math.min(Math.floor(before.resources.coins/COINS),ORE>0?Math.floor(before.resources.ore/ORE):Infinity,needed);
   check(Number.isInteger(cycles)&&cycles>=1&&(finished(repaired)?cycles===affordable:cycles>=1&&cycles<=affordable)&&sum1>sum0&&sum1-sum0<=UNIT*cycles&&after.resources.coins===before.resources.coins-COINS*cycles&&after.resources.ore===before.resources.ore-ORE*cycles,'paid wall repair chain restores the configured HP per paid cycle in Preparation until the walls are whole or the resources run out',{hp:[sum0,sum1],cycles,affordable,needed,coins:[before.resources.coins,after.resources.coins],ore:[before.resources.ore,after.resources.ore]});
   waves.push({label:'wave 2',lock:lock2,outcome:o2,repair:{hpBefore:sum0,hpAfter:sum1,cycles},players:prep3.players.map(p=>({name:p.name,xp:p.xp,resources:p.resources}))});
   const td3=await waitUntil(x=>x.run.wave===3&&x.run.phase==='td-build'&&x.difficulty.lockedWaveId===x.run.waveId,'wave 3 TD_BUILD'),lock3=lockCheck('wave 3',td3,lock2.lockedBudget);
   check(wallHp(td3)===wallHp(repaired),'the repaired wall HP persists into wave 3',{wall:wallHp(td3)});
   await hold('wave 3 lock');const rs=restart?await restartCompare('wave 3'):null;waves.push({label:'wave 3',lock:lock3,restart:rs});
  } else {
   // Wave 2: buy a medkit, let every TD enemy leak, and reach a natural core defeat.
   // Hero 01 needs to stay near the core so the converging enemies wound them before the defeat.
   // A defender intercepts the core attackers while the medics wait away from the approach.
   // The purchase can route to the shop, so wait for arrival before changing the hero's position and role.
   const shop=prep2.map.stations.find(station=>station.kind==='shop'),shopSpots=shop.spots?.length?shop.spots:[shop.cell];
   const atShop=x=>{const p=x.players.find(q=>indexOf(q)===0);return !!p.position&&!p.task&&shopSpots.some(c=>c.x===Math.floor(p.position.x)&&c.y===Math.floor(p.position.y));};
   await cmd(0,'!'+coord(shop.cell),['MOVING','ALREADY_THERE']);
   await waitUntil(atShop,'hero 1 at the shop');
   const order=await cmd(0,'!купить аптечка',['PURCHASED','PURCHASE_ROUTED']);
   const bought=order.code==='PURCHASED'?await snapshot():await waitUntil(x=>x.players.find(p=>indexOf(p)===0).resources.medkits===2,'routed medkit purchase completes on arrival');
   check(bought.players.find(p=>indexOf(p)===0).resources.medkits===2,'run medkit purchase is visible before the defeat',bought.players.find(p=>indexOf(p)===0).resources);
   const coreEast={x:prep2.map.layout.core.x+prep2.map.layout.core.width,y:prep2.core.cell.y};
   await cmd(0,'!позиция '+coord(coreEast),'ANCHOR_SET');
   await cmd(0,'!экипировать палка','EQUIPPED');
   await cmd(0,'!оборона','ROLE_SET');
   for(let i=1;i<players;i++)await cmd(i,'!медик','ROLE_SET');
   // 8.4 A2 (C-1): a hero left at its default anchor now defends a slot behind the wall and is wounded with the rest; the other
   // heroes therefore choose a cell well away from the approach and the breach, so Hero 01 stays the only wounded hero.
   const aside={x:4,y:22};
   for(let i=1;i<players;i++)await cmd(i,'!позиция '+coord(aside),'ANCHOR_SET');
   const td2=await waitUntil(x=>x.run.wave===2&&x.run.phase==='td-build'&&x.difficulty.lockedWaveId===x.run.waveId,'wave 2 TD_BUILD'),lock2=lockCheck('wave 2',td2,lock1.lockedBudget);
   const hd=await waitUntil(x=>x.run.phase==='hero-defense'&&x.run.wave===2&&x.enemies.length>0,'wave 2 HD with published enemies');check(hd.run.tdOutcome.transferred===lock2.scheduled,'wave 2 leaks every scheduled enemy into HD',hd.run.tdOutcome);await observeStage('leaking-hd',hd);
   const defeated=await waitUntil(x=>x.run.id!==lock1.runId&&x.run.wave===1&&x.run.phase==='preparation','wave 2 core defeat',scenarioTimeoutMs,medicalProbe),o2=settleCheck('wave 2 defeat',lock2,'defeat');
   const w2=resetCheck('first defeat',prep2.players,defeated,o2),hospital1=w2.players.filter(p=>p.lifeState==='hospitalized').map(p=>({id:p.id,until:p.hospitalUntilWallMs}));await observeStage('hospital-after-defeat',defeated);await observeStage('natural-defeat',defeated);
   const hero1=w2.players.find(p=>p.name==='Герой 01');
   check(observations.probed&&observations.firstWound.player==='Герой 01'&&observations.woundedRoleCommand==='NOT_ALIVE'&&(players===1||observations.reviveCommand!==null&&observations.healCommand!==null&&observations.helperMedkits[0]===observations.helperMedkits[1]),'HD wounds the anchored hero; a wounded hero is refused, and the 5.1 revive/heal commands either start and are cancelled with a refund or are refused, so the helper spends no medkit',observations);
   check(hospital1.some(h=>h.id===hero1.id)&&hero1.hospitalAdmissionWallMs!==null&&hero1.hospitalUntilWallMs===hero1.hospitalAdmissionWallMs+DEFEAT_HOSPITAL_WALL_MS,'the defeat evacuates the wounded hero to hospital on a real-time deadline',{lifeState:hero1.lifeState,admission:hero1.hospitalAdmissionWallMs,until:hero1.hospitalUntilWallMs});
   waves.push({label:'wave 2 defeat',lock:lock2,outcome:o2,hospitalized:hospital1.length,players:defeated.players.map(p=>({name:p.name,xp:p.xp,lifeState:p.lifeState,resources:p.resources}))});
   // New run wave 1: hospitalized heroes contribute zero; no towers -> core defeat again.
   for(const p of defeated.players)if(p.lifeState==='alive'&&p.deployed)await cmd(indexOf(p),'!позиция '+coord(aside),'ANCHOR_SET');
   const td1b=await waitUntil(x=>x.run.id===defeated.run.id&&x.run.phase==='td-build'&&x.difficulty.lockedWaveId===x.run.waveId,'new run wave 1 TD_BUILD'),lock1b=lockCheck('new run wave 1',td1b,null);
   observations.hospitalWindow={untilWallMs:hero1.hospitalUntilWallMs,newRunLockWallMs:td1b.serverWallMs};
   const ids=new Set(hospital1.map(h=>h.id));check(lock1b.players.filter(p=>ids.has(p.playerId)).every(p=>p.lifeState==='hospitalized'&&!p.eligible&&p.contribution===0)&&lock1b.players.filter(p=>!ids.has(p.playerId)).every(p=>p.eligible&&p.contribution===1),'new-run lock: hospitalized heroes contribute zero, living heroes one',lock1b.players);
   const defeated2=await waitUntil(x=>x.run.id!==defeated.run.id&&x.run.id!==lock1.runId&&x.run.wave===1&&x.run.phase==='preparation','second core defeat',scenarioTimeoutMs,medicalProbe),o3=settleCheck('second defeat',lock1b,'defeat');
   const w3=resetCheck('second defeat',defeated.players,defeated2,o3);
   // 5.1: a patient whose real deadline passed during the new run is discharged on the first running third-run Preparation step, which can
   // precede this read; that discharge event must come after the defeat and after the unchanged deadline.
   observations.hospitalWindow.secondDefeatWallMs=defeated2.serverWallMs;const defeatGameMs=o3.eventGameMs;
   const discharged=h=>w3.events.find(e=>e.kind==='hospital'&&e.text==='discharge'&&e.targetId===h.id&&e.gameMs>defeatGameMs&&e.wallMs>=h.until);
   check(hospital1.every(h=>{const p=w3.players.find(q=>q.id===h.id);return p.lifeState==='hospitalized'&&p.hospitalUntilWallMs===h.until||p.lifeState==='alive'&&p.deployed&&p.hospitalUntilWallMs===null&&!!discharged(h);}),'a later defeat keeps every real hospital deadline unchanged: the patient is still hospitalized on it, or (5.1) was discharged in the following Preparation only after it',{hospital1,defeatGameMs,after:w3.players.map(p=>({id:p.id,lifeState:p.lifeState,until:p.hospitalUntilWallMs})),discharges:w3.events.filter(e=>e.kind==='hospital').map(e=>({targetId:e.targetId,text:e.text,gameMs:e.gameMs,wallMs:e.wallMs}))});
   check(canon(w3.recentWaves.map(r=>r.outcome))===canon(['victory','defeat','defeat']),'recent waves hold exactly one victory and two defeats',w3.recentWaves.map(r=>({wave:r.wave,outcome:r.outcome})));
   waves.push({label:'new run wave 1 defeat',lock:lock1b,outcome:o3,players:defeated2.players.map(p=>({name:p.name,xp:p.xp,lifeState:p.lifeState,recoveryReady:p.recoveryReady,resources:p.resources}))});
   const td1c=await waitUntil(x=>x.run.id===defeated2.run.id&&x.run.phase==='td-build'&&x.difficulty.lockedWaveId===x.run.waveId,'third run wave 1 TD_BUILD'),lock1c=lockCheck('third run wave 1',td1c,null);
   observations.hospitalAtThirdLock=td1c.players.filter(p=>p.lifeState==='hospitalized').map(p=>({name:p.name,recoveryReady:p.recoveryReady,deployed:p.deployed,hospitalRemainingWallMs:p.hospitalRemainingWallMs}));
   // 5.1: the patient became recovery-ready on its real deadline during the new run's TD/HD and was discharged in the third-run
   // Preparation (camp entry, full HP, fresh eligibility). The second defeat already gave it a usable starter, so the discharge grants none.
   const {world:w4}=readWorld(),back=td1c.players.find(p=>p.id===hero1.id),h4=w4.players.find(p=>p.id===hero1.id),grants=w=>w.starterGrants.filter(g=>g.playerId===hero1.id).length;
   observations.dischargedAtThirdLock={name:back.name,lifeState:back.lifeState,deployed:back.deployed,hp:back.hp,maxHp:back.maxHp,recoveryReady:back.recoveryReady,hospitalRemainingWallMs:back.hospitalRemainingWallMs,weaponUsable:back.weapon?.usable??null,starterGrants:[grants(w3),grants(w4)]};
   observations.hospitalWindow.thirdLockWallMs=td1c.serverWallMs;
   check(observations.hospitalAtThirdLock.length===0&&back.lifeState==='alive'&&back.deployed&&back.hp===back.maxHp&&!back.recoveryReady&&back.hospitalRemainingWallMs===null&&back.weapon?.usable===true&&h4.hospitalAdmissionWallMs===null&&h4.eligibleWaveId===w4.waveId&&h4.reviveCountThisWave===0&&grants(w4)===grants(w3)&&lock1c.players.every(p=>p.lifeState==='alive'&&p.eligible&&p.contribution===1),'after its real deadline the patient is discharged in the next Preparation (5.1): alive with full HP, deployed, eligible for the third-run wave with its usable defeat starter (no extra grant), and contributes one to the lock',{hospital:observations.hospitalAtThirdLock,back:observations.dischargedAtThirdLock,lock:lock1c.players});
   await hold('third run lock');const rs=restart?await restartCompare('third run wave 1'):null;waves.push({label:'third run wave 1',lock:lock1c,restart:rs});
  }
  // The heroes play only through player commands. The two admin operations left are test support: activity holds for the observer and a
  // teleport onto a tower or fort target (cf7ba15: a hero otherwise walks first). Anything else in the audit log, or a receipt of another actor, fails.
  {const d=db();try{const requestIds=d.prepare('SELECT requestId FROM admin_audit').all().map(r=>r.requestId),unexpected=requestIds.filter(id=>!/^admin:(fd45-[a-z]+-activity-\d+|teleport-\d+-[0-9a-f]+-\d+)$/u.test(id)),actors=d.prepare('SELECT DISTINCT actorKey FROM command_receipts ORDER BY actorKey').all().map(r=>r.actorKey).filter(a=>a!=='admin:admin');
   check(unexpected.length===0&&actors.length===players&&actors.every(a=>/^simulator:sim:fd45-p\d{2}$/u.test(a)),'no other admin operation: the audit log holds only activity holds and structure-target teleports, and every player command receipt belongs to one of the simulated heroes',{audits:requestIds.length,unexpected,actors});}finally{d.close();}}
  await stop();
  didPass=true;return {scenario,players,hardChecksPass:true,identity,checks:checks.map(c=>({name:c.name,ok:c.ok})),checkCount:checks.length,commands,phases:phases.map(({key,...p})=>p),waves,observations,launches};
 } catch(error){try{await stop();}catch{}error.report={scenario,players,hardChecksPass:false,identity,checks,commands,phases,waves,observations,launches,serverLogTail:Buffer.concat(childLog).toString('utf8').slice(-3000),...(retainOnFailure?{retainedWorkDir:workDir,retainedDatabase:DB,retainedRuntimeEnv:ENV}: {})};throw error;}
 finally{if(!retainOnFailure||didPass){try{rmSync(workDir,{recursive:true,force:true,maxRetries:10,retryDelay:300});}catch{}}}
}
