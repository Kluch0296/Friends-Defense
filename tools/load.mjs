// Load and soak harness (plan E-1): starts a trusted local server, drives players, spectators and paused 250-enemy waves, and writes a receipt of measured figures only.
// Usage: node dist/tools/load.mjs --work=DIR [--profile=load|soak|smoke] [--players=N] [--enemies=N] [--spectators=N] [--spectator-stream=light|full] [--duration-ms=N] [--warmup-ms=N] [--command-interval-ms=N] [--port=N] [--host-label=L] [--out=FILE] [--samples=FILE]
import {appendFileSync,readFileSync,statSync,writeFileSync} from 'node:fs';
import {randomBytes} from 'node:crypto';
import {join} from 'node:path';
import {performance} from 'node:perf_hooks';
import {DatabaseSync} from 'node:sqlite';
import WebSocket from 'ws';
import {ToolError,adminSession,assertNoLeak,assertPortFree,bundleRoot,checkHostLabel,emitReceipt,freePort,hostInfo,outputFile,parseArgs,prepareWork,procStats,releaseInfo,simulate,startServer,waitHealth,writeSyntheticAccess,writeSyntheticEnv} from './lib.mjs';

const PROFILES={
 load:{players:10,enemies:250,spectators:50,warmupMs:60000,durationMs:600000,intervalMs:2000},
 soak:{players:10,enemies:250,spectators:10,warmupMs:60000,durationMs:28800000,intervalMs:5000},
 smoke:{players:2,enemies:20,spectators:3,warmupMs:5000,durationMs:65000,intervalMs:2000},
};
const RANGES={players:[1,10],enemies:[0,250],spectators:[0,50],'duration-ms':[65000,172800000],'warmup-ms':[0,600000],'command-interval-ms':[500,60000],port:[1024,65535]};
const SPEC={work:'value',profile:'value',players:'value',enemies:'value',spectators:'value','spectator-stream':'value','duration-ms':'value','warmup-ms':'value','command-interval-ms':'value',port:'value','host-label':'value',out:'value',samples:'value'};
const CYCLE=['!статус','!оборона','!статус','!атака'];
const KINDS=['fighter','brute'];
const BUCKET_BOUNDS_MS=[1,2,5,10,15,20,30,50,100];
const TICK_MS=250,POLL_MS=1000,HD_HOLD_MS=250,SAMPLE_MS=60000,CYCLE_GAP_MS=15000,CHECK_MS=5000,STOP_MS=30000,HOUR_MS=3600000,MIB=1048576;
const TARGET_FRACTION=0.96,HULL_LOW=0.9,WINDOW_PAUSE_LIMIT=0.05,WINDOW_ENEMY_LIMIT=0.9,FRESH_FRAME_MS=2000,FETCH_TIMEOUT_MS=5000;
// The admin actor shares the per-actor command bucket (burst 8, 4 per second); a refused attempt is retried after one refill interval.
const ADMIN_RETRY_MS=300,ADMIN_RETRIES=10,RESUME_RETRY_MS=1000,RESUME_RETRIES=30;
const HIST_MAX_MS=10000;

const sumOf=values=>values.reduce((total,value)=>total+value,0);
const finiteValues=values=>values.filter(value=>typeof value==='number'&&Number.isFinite(value));
const maxNonNull=values=>{const finite=finiteValues(values);return finite.length===0?null:finite.reduce((max,value)=>Math.max(max,value),-Infinity);};
const maxNum=(current,value)=>value===null||value===undefined?current:(current===null?value:Math.max(current,value));
const round=(value,digits=2)=>value===null||value===undefined||!Number.isFinite(value)?null:Math.round(value*10**digits)/10**digits;
const pad=number=>String(number).padStart(2,'0');
const fileSize=file=>{try{return statSync(file).size;}catch{return 0;}};
const overlapMs=(intervals,start,end)=>sumOf(intervals.map(([from,to])=>Math.max(0,Math.min(to,end)-Math.max(from,start))));

// Fixed-size latency histogram in whole milliseconds; the last bucket collects everything of 10000 ms or more. Percentiles are nearest-rank bucket lower bounds (E-1, M4).
class Histogram{
 constructor(){this.counts=new Uint32Array(HIST_MAX_MS+1);this.count=0;this.max=null;}
 add(ms){
  if(typeof ms!=='number'||!Number.isFinite(ms)||ms<0)return;
  this.counts[Math.min(Math.floor(ms),HIST_MAX_MS)]++;
  this.count++;
  this.max=this.max===null?ms:Math.max(this.max,ms);
 }
 percentile(p){
  if(this.count===0)return null;
  const rank=Math.max(1,Math.ceil(p/100*this.count));
  let seen=0;
  for(let bucket=0;bucket<=HIST_MAX_MS;bucket++){seen+=this.counts[bucket];if(seen>=rank)return bucket;}
  return HIST_MAX_MS;
 }
 reset(){this.counts.fill(0);this.count=0;this.max=null;}
}

// Index of the first sample at or after value (after=false), or after value (after=true). Samples are in time order.
function sampleIndex(samples,value,after){
 let lo=0,hi=samples.length;
 while(lo<hi){
  const mid=(lo+hi)>>1;
  const at=samples[mid].abs;
  if(after?at<=value:at<value)lo=mid+1;else hi=mid;
 }
 return lo;
}

// Timers that can be cancelled together: after cancel() pending pauses never resume, so no timer keeps the process alive.
function pausable(){
 const timers=new Set();
 return {
  pause(ms){return new Promise(resolve=>{const timer=setTimeout(()=>{timers.delete(timer);resolve();},ms);timers.add(timer);});},
  cancel(){for(const timer of timers)clearTimeout(timer);timers.clear();},
 };
}

function intOption(value,range){
 if(value===undefined)return undefined;
 if(!/^\d+$/.test(value))throw new ToolError('USAGE');
 const number=Number(value);
 if(number<range[0]||number>range[1])throw new ToolError('USAGE');
 return number;
}

// Spectators other than the first use the light stream (8.4, U2) unless --spectator-stream=full asks for the old full stream.
function streamOption(value){
 if(value===undefined)return 'light';
 if(value!=='light'&&value!=='full')throw new ToolError('USAGE');
 return value;
}

function options(argv){
 const args=parseArgs(argv,SPEC);
 if(args.work===undefined)throw new ToolError('USAGE');
 const profile=args.profile??'load';
 if(!Object.hasOwn(PROFILES,profile))throw new ToolError('USAGE');
 const base=PROFILES[profile];
 return {
  args,profile,
  players:intOption(args.players,RANGES.players)??base.players,
  enemiesTarget:intOption(args.enemies,RANGES.enemies)??base.enemies,
  spectators:intOption(args.spectators,RANGES.spectators)??base.spectators,
  spectatorStream:streamOption(args['spectator-stream']),
  durationMs:intOption(args['duration-ms'],RANGES['duration-ms'])??base.durationMs,
  warmupMs:intOption(args['warmup-ms'],RANGES['warmup-ms'])??base.warmupMs,
  intervalMs:intOption(args['command-interval-ms'],RANGES['command-interval-ms'])??base.intervalMs,
  port:intOption(args.port,RANGES.port),
  hostLabel:checkHostLabel(args['host-label'],'local'),
 };
}

// Nearest-rank merge of the pump buckets of several windows; the open bucket (>100 ms) reports the largest pumpMaxMs.
function pumpBound(windows){
 const totals=new Array(BUCKET_BOUNDS_MS.length+1).fill(0);
 for(const window of windows)window.pumpBuckets.forEach((count,index)=>{totals[index]+=count;});
 const total=sumOf(totals);
 if(total===0)return null;
 const rank=Math.ceil(0.95*total);
 let seen=0;
 for(let index=0;index<totals.length;index++){
  seen+=totals[index];
  if(seen>=rank)return index<BUCKET_BOUNDS_MS.length?BUCKET_BOUNDS_MS[index]:maxNonNull(windows.map(window=>window.pumpMaxMs));
 }
 return null;
}

// Least-squares slope of rss over measured time, in MiB per hour; null with fewer than three points.
function slopeMiBPerHour(points){
 const usable=points.filter(point=>Number.isFinite(point.rss));
 if(usable.length<3)return null;
 const meanT=sumOf(usable.map(point=>point.t))/usable.length;
 const meanR=sumOf(usable.map(point=>point.rss))/usable.length;
 let numerator=0,denominator=0;
 for(const point of usable){numerator+=(point.t-meanT)*(point.rss-meanR);denominator+=(point.t-meanT)**2;}
 if(denominator===0)return null;
 return round(numerator/denominator*HOUR_MS/MIB,3);
}

function readRevision(file){
 for(const readOnly of [true,false]){
  try{
   const db=new DatabaseSync(file,readOnly?{readOnly:true}:undefined);
   try{const row=db.prepare('SELECT revision FROM world WHERE id=1').get();return row?Number(row.revision):null;}finally{db.close();}
  }catch{}
 }
 return null;
}

async function stopServer(server){
 const linux=process.platform!=='win32';
 const started=performance.now();
 // A server that already ended gets no second signal: a late SIGTERM would reach it after its handler is gone.
 if(server.child.exitCode===null&&server.child.signalCode===null){
  if(linux)server.child.kill('SIGTERM');else server.child.kill();
 }
 let timer;
 const timeout=new Promise(resolve=>{timer=setTimeout(()=>resolve(null),STOP_MS);});
 let info=await Promise.race([server.exited,timeout]);
 clearTimeout(timer);
 if(!info){server.child.kill('SIGKILL');info=await server.exited;}
 return {signal:linux?'SIGTERM':'kill',exitCode:info.code,ms:Math.round(performance.now()-started)};
}

async function run({profile,spectatorStream,players:playerCount,enemiesTarget,spectators:spectatorCount,durationMs,warmupMs,intervalMs,hostLabel,work,bundle,port,env,accessFile,samplesFile}){
 const origin='http://127.0.0.1:'+port;
 const token=env.adminToken;
 const data=join(work,'data');
 const guard={secrets:[token],paths:[work,bundle]};
 const pausables=pausable();
 const startedAtUtc=new Date().toISOString();
 const server=startServer({bundle,envFile:env.file,accessFile,trusted:true,cwd:work});
 let exitInfo=null;
 server.exited.then(info=>{exitInfo=info;});
 process.stderr.write('Наблюдение: '+origin+'/\n');

 let interrupted=null;
 const onSigint=()=>{interrupted??='SIGINT';};
 const onSigterm=()=>{interrupted??='SIGTERM';};
 process.on('SIGINT',onSigint);process.on('SIGTERM',onSigterm);

 let stopping=false,measuring=false,measureT0=null,metricsBase=Infinity,joined=0,receiptSerial=0,adminCommits=0;
 let lastFrame=null,lastFrameAt=-Infinity,cycles=0,cycleStartedAt=-Infinity,hullRefreshes=0,holdErrors=0,unpauseRetries=0;
 const outcomes={victory:0,defeat:0,finish:0};
 const pauseIntervals=[];      // absolute [from, to] of every admin pause
 const seenWaves=new Set();
 // Latency and frame figures live in fixed-size histograms, so memory and percentile cost do not grow with a 24-hour run (M4).
 const ackHist=new Histogram(),ackMinute=new Histogram(),ackHours=new Map(),ackCodes={};
 let ackCount=0;
 const ageHist=new Histogram(),ageMinute=new Histogram(),intervalHist=new Histogram();
 const frames={count:0,seqGaps:0};
 const enemySamples=[];        // {abs, enemies, paused}, one per poll during measurement, in time order
 const samplePoints=[];        // {t, rss} for the rss slope
 const spectatorState={opened:0,refusedExtra:null,disconnects:0,closeCodes:{},entries:[]};
 // Bytes received during measurement: the first (primary) spectator on the full stream, and all others; quiet probes are not counted.
 const bytes={primary:0,others:0};
 const procPeak={rssPeakBytes:null,hwmBytes:null,threadsPeak:null,fdsPeak:null,writeBytes:null};
 let procSeen=false;
 const elapsedMeasured=()=>measureT0===null?0:performance.now()-measureT0;
 const send=(actor,command,displayName)=>simulate(data,token,{actor,receipt:actor+'-'+(++receiptSerial)+'-'+randomBytes(6).toString('hex'),command,displayName});
 const publicSnapshot=async()=>{
  const response=await fetch(origin+'/api/snapshot',{signal:AbortSignal.timeout(FETCH_TIMEOUT_MS)});
  if(response.status!==200)throw new ToolError('SNAPSHOT_FAILED');
  return response.json();
 };
 const expectedOf=view=>({mapId:view.map.id,phaseId:view.run.phaseId});
 const markWaves=view=>{for(const wave of view.recentWaves)seenWaves.add(wave.waveId);};
 // Natural wave ends seen in frames count as outcomes; waves ended by the operator are marked beforehand and not counted here.
 const processWaves=view=>{
  for(const wave of view.recentWaves){
   if(seenWaves.has(wave.waveId))continue;
   seenWaves.add(wave.waveId);
   if(measuring&&(wave.outcome==='victory'||wave.outcome==='defeat'))outcomes[wave.outcome]++;
  }
 };
 let admin=null;

 // One admin operation with a fresh expected context. Any answer other than ok:true throws its code. RATE_LIMITED is refused before
 // any receipt or state change, so the same operation is sent again with a new request id once the admin bucket has refilled: a
 // cycle or hull hold that outruns 4 operations per second waits instead of counting a hold error and leaving the world paused.
 async function op(operation){
  for(let attempt=0;;attempt++){
   const view=await publicSnapshot();
   if(attempt===0)adminCommits++;
   const response=await admin.command(operation,expectedOf(view));
   if(response.body?.ok===true)return response.body;
   const code=response.body?.code??'UNKNOWN';
   if(code!=='RATE_LIMITED'||attempt>=ADMIN_RETRIES||stopping)throw new ToolError(code);
   await pausables.pause(ADMIN_RETRY_MS);
  }
 }

 async function unpause(from){
  await op({type:'admin-time',paused:false});
  pauseIntervals.push([from,performance.now()]);
 }

 // H-2: an admin operation that timed out here may still be applied by the server later (for example a pause queued behind an
 // online backup), and a failed resume leaves the world on an admin pause with its enemies intact, which no cycle restarts. After a
 // failed admin step, and whenever a poll sees an admin pause outside a cycle or hold, the world is resumed until /api/snapshot
 // confirms it runs. Every resume sent this way counts in harness.unpauseRetries; the interval joins pauseIntervals.
 async function ensureRunning(from,known){
  let sent=false;
  for(let attempt=0;!stopping;attempt++){
   let view=null;
   try{view=await publicSnapshot();}catch{}
   if(view!==null&&!(view.pauseReasons??[]).includes('admin')){
    if(known||sent)pauseIntervals.push([from,performance.now()]);
    return true;
   }
   if(attempt>=RESUME_RETRIES)return false;
   unpauseRetries++;sent=true;
   try{await op({type:'admin-time',paused:false});}catch{}
   if(view===null||attempt>0)await pausables.pause(RESUME_RETRY_MS);
  }
  return false;
 }

 // One wave cycle (E-1 steps a-g): pause, finish a running wave, start hero defense, spawn the target in batches, refresh hulls, resume, check the count.
 async function cycle(){
  cycleStartedAt=performance.now();
  if(enemiesTarget===0)return;
  cycles++;
  let pausedFrom=null,pauseSentAt=null,resumed=false;
  try{
   pauseSentAt=performance.now();
   await op({type:'admin-time',paused:true});
   pausedFrom=performance.now();
   const before=await publicSnapshot();
   if(before.run.phase==='hero-defense'){
    await op({type:'admin-phase',action:'finish'});
    if(measuring)outcomes.finish++;
    markWaves(await publicSnapshot());
   }
   await op({type:'admin-phase',action:'hero'});
   let remaining=enemiesTarget,turn=0;
   while(remaining>0){
    const count=Math.min(100,remaining);
    await op({type:'admin-test-attack',scenario:'wall',kind:KINDS[turn%KINDS.length],count});
    turn++;remaining-=count;
   }
   const fresh=await publicSnapshot();
   for(const target of ['wall','core']){
    await op({type:'admin-hull-health',target,hp:(target==='wall'?fresh.walls:[fresh.core])[0].maxHp});
    hullRefreshes++;
   }
   await unpause(pausedFrom);
   resumed=true;
   const need=Math.ceil(TARGET_FRACTION*enemiesTarget);
   const deadline=performance.now()+CHECK_MS;
   for(;;){
    const view=await publicSnapshot();
    if(view.enemies.length>=need)break;
    if(performance.now()>=deadline)throw new ToolError('ENEMY_TARGET');
    await pausables.pause(250);
   }
  }finally{
   if(pauseSentAt!==null&&!resumed)await ensureRunning(pausedFrom??pauseSentAt,pausedFrom!==null);
  }
 }

 // E-2 hull hold (hero defense only, checked every 250 ms): a wall or core below 0.9 x maxHp is restored the same way as in the
 // E-1 cycle, under an admin pause that is recorded in pauseIntervals (pausedMs and the window pause share) and counted in
 // adminCommits and hullRefreshes. The window qualification rule is unchanged.
 async function holdHulls(given){
  const fresh=lastFrame!==null&&performance.now()-lastFrameAt<=FRESH_FRAME_MS;
  const view=given??(fresh?lastFrame:await publicSnapshot());
  if(view.run.phase!=='hero-defense'||view.paused===true)return;
  const low=['wall','core'].filter(target=>(target==='wall'?view.walls:[view.core]).some(h=>h.hp<HULL_LOW*h.maxHp));
  if(low.length===0)return;
  let pausedFrom=null,pauseSentAt=null,resumed=false;
  try{
   pauseSentAt=performance.now();
   await op({type:'admin-time',paused:true});
   pausedFrom=performance.now();
   const current=await publicSnapshot();
   if(current.run.phase==='hero-defense')for(const target of ['wall','core'])if((target==='wall'?current.walls:[current.core]).some(h=>h.hp<HULL_LOW*h.maxHp)){await op({type:'admin-hull-health',target,hp:(target==='wall'?current.walls:[current.core])[0].maxHp});hullRefreshes++;}
   await unpause(pausedFrom);
   resumed=true;
  }finally{
   if(pauseSentAt!==null&&!resumed)await ensureRunning(pausedFrom??pauseSentAt,pausedFrom!==null);
  }
 }

 // Once per second: enemy sample, natural wave outcomes, hull refresh and the cycle restart rule. Every error is counted, not fatal; after an error the world is resumed.
 async function poll(){
  try{
   const fresh=lastFrame!==null&&performance.now()-lastFrameAt<=FRESH_FRAME_MS;
   const view=fresh?lastFrame:await publicSnapshot();
   if(measuring)enemySamples.push({abs:performance.now(),enemies:view.enemies.length,paused:view.paused===true});
   if((view.pauseReasons??[]).includes('admin'))await ensureRunning(performance.now(),false);
   processWaves(view);
   await holdHulls(view);
   const need=Math.ceil(TARGET_FRACTION*enemiesTarget);
   const lost=view.run.phase!=='hero-defense'||view.enemies.length<need;
   if(enemiesTarget>0&&lost&&performance.now()-cycleStartedAt>=CYCLE_GAP_MS)await cycle();
  }catch{
   holdErrors++;
   await ensureRunning(performance.now(),false);
  }
 }

 function onFrame(entry,primary,text){
  const now=Date.now();
  const seqMatch=/"seq":(\d+)/.exec(text),wallMatch=/"serverWallMs":(\d+)/.exec(text);
  const seq=seqMatch?Number(seqMatch[1]):null;
  if(measuring&&!entry.quiet){if(primary)bytes.primary+=Buffer.byteLength(text);else bytes.others+=Buffer.byteLength(text);}
  if(measuring){
   frames.count++;
   if(wallMatch){const age=now-Number(wallMatch[1]);ageHist.add(age);ageMinute.add(age);}
   if(entry.lastAt!==null)intervalHist.add(now-entry.lastAt);
   if(seq!==null&&entry.lastSeq!==null&&seq>entry.lastSeq+1)frames.seqGaps+=seq-entry.lastSeq-1;
  }
  entry.lastAt=now;
  if(seq!==null)entry.lastSeq=seq;
  if(primary){
   try{lastFrame=JSON.parse(text).snapshot;lastFrameAt=performance.now();}catch{}
  }
 }

 function openSpectator(primary,probe=false){
  return new Promise(resolve=>{
   const url='ws://127.0.0.1:'+port+'/api/stream';
   const ws=spectatorStream==='light'&&!primary?new WebSocket(url,'friends-defense.frames.2',{origin}):new WebSocket(url,{origin});
   const entry={ws,open:false,closed:false,quiet:probe,refusedStatus:null,lastAt:null,lastSeq:null};
   const timeout=setTimeout(()=>resolve(entry),10000);
   ws.on('open',()=>{clearTimeout(timeout);entry.open=true;spectatorState.opened++;resolve(entry);});
   ws.on('unexpected-response',(request,response)=>{clearTimeout(timeout);entry.refusedStatus=response.statusCode;response.resume();resolve(entry);});
   ws.on('message',data=>onFrame(entry,primary,data.toString('utf8')));
   ws.on('close',code=>{
    entry.closed=true;
    if(entry.open&&!stopping&&!entry.quiet){
     spectatorState.disconnects++;
     spectatorState.closeCodes[String(code)]=(spectatorState.closeCodes[String(code)]??0)+1;
    }
   });
   ws.on('error',()=>{});
  });
 }

 async function playerLoop(actor,index){
  await pausables.pause(Math.random()*intervalMs);
  for(let n=index;!stopping;n++){
   const command=CYCLE[n%CYCLE.length];
   const reply=await send(actor,command);
   const code=reply.error??(reply.reply?.ok===true?'OK':String(reply.reply?.code??'UNKNOWN'));
   if(measuring&&!stopping){
    ackCount++;
    ackCodes[code]=(ackCodes[code]??0)+1;
    ackHist.add(reply.ms);ackMinute.add(reply.ms);
    const hour=Math.floor(elapsedMeasured()/HOUR_MS);
    if(!ackHours.has(hour))ackHours.set(hour,new Histogram());
    ackHours.get(hour).add(reply.ms);
   }
   if(stopping)break;
   await pausables.pause(intervalMs);
  }
 }

 function sampleProc(){
  const proc=procStats(server.pid);
  if(proc){
   procSeen=true;
   procPeak.rssPeakBytes=maxNum(procPeak.rssPeakBytes,proc.rssBytes);
   procPeak.hwmBytes=maxNum(procPeak.hwmBytes,proc.hwmBytes);
   procPeak.threadsPeak=maxNum(procPeak.threadsPeak,proc.threads);
   procPeak.fdsPeak=maxNum(procPeak.fdsPeak,proc.fds);
   if(proc.writeBytes!==null)procPeak.writeBytes=proc.writeBytes;
  }
  return proc;
 }

 function sample(loopStart){
  const records=server.metricRecords();
  const windowLast=records.length>metricsBase?records.at(-1).window:null;
  const proc=sampleProc();
  if(measuring)samplePoints.push({t:elapsedMeasured(),rss:windowLast?.rssBytes??proc?.rssBytes??null});
  const record={
   tUtc:new Date().toISOString(),elapsedMs:Math.round(performance.now()-loopStart),window:windowLast,proc,
   ackP95Ms:round(ackMinute.percentile(95)),stateAgeP95Ms:round(ageMinute.percentile(95)),
   enemies:lastFrame?lastFrame.enemies.length:null,
   spectatorsOpen:spectatorState.entries.filter(entry=>entry.open&&!entry.closed).length,
  };
  assertNoLeak(record,guard);
  if(samplesFile!==undefined)appendFileSync(samplesFile,JSON.stringify(record)+'\n');
  ackMinute.reset();ageMinute.reset();
 }

 try{
  await waitHealth(origin,60000,server);
  const actors=Array.from({length:playerCount},(_,index)=>'load_'+pad(index+1));
  for(let index=0;index<actors.length;index++){
   const start=await send(actors[index],'!старт','Нагрузка '+pad(index+1));
   if(start.reply?.ok!==true)throw new ToolError('LOAD_SETUP_FAILED:'+(start.error??start.reply?.code??'UNKNOWN'));
   joined++;
  }
  admin=await adminSession(origin,token);
  markWaves(await publicSnapshot());
  try{await cycle();}catch(error){throw new ToolError('LOAD_SETUP_FAILED:'+(error.code??'UNKNOWN'));}

  for(let index=0;index<spectatorCount;index++)spectatorState.entries.push(await openSpectator(index===0));
  if(spectatorCount===50){
   const probe=await openSpectator(false,true);
   spectatorState.refusedExtra=probe.refusedStatus===403;
   if(probe.open)probe.ws.close();
  }

  actors.forEach((actor,index)=>{playerLoop(actor,index);});
  const loopStart=performance.now();
  let lastPoll=0,lastHold=0,lastSample=0,completed=false,endReason=null;
  for(;;){
   if(interrupted){endReason=interrupted;break;}
   if(exitInfo){endReason='SERVER_EXITED';break;}
   const elapsed=performance.now()-loopStart;
   if(!measuring&&elapsed>=warmupMs){measuring=true;measureT0=performance.now();metricsBase=server.metricRecords().length;}
   if(measuring&&elapsedMeasured()>=durationMs){completed=true;break;}
   if(elapsed-lastPoll>=POLL_MS){lastPoll=elapsed;lastHold=elapsed;await poll();}
   else if(elapsed-lastHold>=HD_HOLD_MS&&lastFrame?.run?.phase==='hero-defense'){lastHold=elapsed;try{await holdHulls();}catch{holdErrors++;await ensureRunning(performance.now(),false);}}
   if(elapsed-lastSample>=SAMPLE_MS){lastSample=elapsed;sample(loopStart);}
   await pausables.pause(TICK_MS);
  }
  const measuredMs=elapsedMeasured();
  const othersOpenAtEnd=spectatorState.entries.slice(1).filter(entry=>entry.open&&!entry.closed).length;
  sample(loopStart);
  const endedAtUtc=new Date().toISOString();
  stopping=true;measuring=false;
  for(const entry of spectatorState.entries)entry.ws.close();
  const stop=exitInfo?{signal:null,exitCode:exitInfo.code,ms:0}:await stopServer(server);
  pausables.cancel();

  // Server figures come from metrics windows emitted after warm-up; a window qualifies when it lies after warm-up, its admin pause is small and the enemy count held.
  const metricsFinal=server.metricRecords();
  const measureStart=measureT0??Infinity;
  const items=metricsFinal.slice(metricsBase).map(record=>({window:record.window,arrive:record.t}));
  const qualifies=item=>{
   const start=item.arrive-item.window.windowMs,end=item.arrive;
   if(start<measureStart)return false;
   const paused=overlapMs(pauseIntervals,start,end);
   if(paused>WINDOW_PAUSE_LIMIT*item.window.windowMs)return false;
   const inside=enemySamples.slice(sampleIndex(enemySamples,start,false),sampleIndex(enemySamples,end,true));
   if(inside.length>0&&inside.filter(sample=>sample.paused).length>WINDOW_PAUSE_LIMIT*inside.length)return false;
   if(enemiesTarget===0)return paused===0;
   if(inside.length===0)return false;
   return sumOf(inside.map(sample=>sample.enemies))/inside.length>=WINDOW_ENEMY_LIMIT*enemiesTarget;
  };
  const allWindows=items.map(item=>item.window);
  const qualItems=items.filter(qualifies);
  const qualWindows=qualItems.map(item=>item.window);
  const notSustained=qualWindows.length===0||(profile!=='smoke'&&qualWindows.length<3);
  if(notSustained&&profile==='load')process.stderr.write('LOAD_TARGET_NOT_SUSTAINED\n');

  const ackP95=ackHist.percentile(95);
  const ageP95=ageHist.percentile(95),intervalP95=intervalHist.percentile(95);
  const pumpQual=pumpBound(qualWindows);
  const serverRss=maxNonNull(allWindows.map(window=>window.rssBytes));
  const dbFile=join(data,'world.sqlite');
  const dbBytes={main:fileSize(dbFile),wal:fileSize(dbFile+'-wal')};
  const revisionEnd=readRevision(dbFile);
  const cpu=process.cpuUsage();
  // The RSS verdict uses every source of peak: the sampled RSS, the kernel high-water mark and the peak inside each metrics window.
  const rssPeak=maxNonNull([serverRss,procPeak.hwmBytes,maxNonNull(allWindows.map(window=>window.maxRssBytes))]);
  const verdictOf=(value,limit)=>value===null||value===undefined?'not-measured':(value<=limit?'pass':'fail');
  const stateAgeTotal=ageP95!==null&&intervalP95!==null?ageP95+intervalP95:null;
  const need=Math.ceil(TARGET_FRACTION*enemiesTarget);
  const enemiesCount=enemySamples.map(sample=>sample.enemies);
  const commits=sumOf(allWindows.map(window=>window.commits));
  const windowMsSum=sumOf(allWindows.map(window=>window.windowMs));
  const hours=items.length?Math.floor(Math.max(...items.map(item=>item.arrive-measureT0))/HOUR_MS):0;
  // Bytes per second per spectator over the same window duration as commitsPerMinute (windowMsSum).
  const perSpectatorPerSecond=(total,count)=>windowMsSum>0&&count>0?round(total/count/(windowMsSum/1000)):null;
  const bytesPerSecondPerSpectator={primary:spectatorCount>0?perSpectatorPerSecond(bytes.primary,1):null,othersMean:perSpectatorPerSecond(bytes.others,othersOpenAtEnd)};
  const soak=profile==='soak'?{
   rssSlopeMiBPerHour:slopeMiBPerHour(samplePoints),
   hourly:Array.from({length:hours+1},(_,hour)=>{
    const inHour=items.filter(item=>Math.floor((item.arrive-measureT0)/HOUR_MS)===hour);
    return {hour,ackP95Ms:round(ackHours.get(hour)?.percentile(95)),pumpP95UpperBoundMs:pumpBound(inHour.filter(qualifies).map(item=>item.window)),rssPeakBytes:maxNonNull(inHour.map(item=>item.window.rssBytes))};
   }),
  }:null;

  return {
   format:1,tool:'load',profile,hostLabel,startedAtUtc,endedAtUtc,plannedMs:durationMs,elapsedMs:Math.round(measuredMs),
   completed,interrupted:endReason,
   host:hostInfo(hostLabel),release:releaseInfo(bundle),
   config:{players:playerCount,enemiesTarget,spectators:spectatorCount,spectatorStream,commandIntervalMs:intervalMs,warmupMs,speed:1},
   server:{
    windows:allWindows.length,qualifyingWindows:qualWindows.length,
    rssPeakBytes:serverRss,rssLastBytes:allWindows.at(-1)?.rssBytes??null,
    maxRssBytes:maxNonNull(allWindows.map(window=>window.maxRssBytes)),heapUsedPeakBytes:maxNonNull(allWindows.map(window=>window.heapUsedBytes)),
    pumpP95UpperBoundMs:pumpQual,pumpWindowP95MaxMs:maxNonNull(qualWindows.map(window=>window.pumpP95Ms)),
    pumpMaxMs:maxNonNull(qualWindows.map(window=>window.pumpMaxMs)),
    pumpP95UpperBoundAllMs:pumpBound(allWindows),pumpWindowP95MaxAllMs:maxNonNull(allWindows.map(window=>window.pumpP95Ms)),
    eventLoopP99MaxMs:maxNonNull(allWindows.map(window=>window.eventLoopP99Ms)),
    commits,commitsPerMinute:windowMsSum>0?round(commits/(windowMsSum/60000)):null,revisionEnd,dbBytes,
    proc:procSeen?{...procPeak}:null,
    stop,
   },
   ack:{count:ackCount,p50Ms:ackHist.percentile(50),p95Ms:ackP95,maxMs:round(ackHist.max),codes:ackCodes},
   stateAge:{frames:frames.count,p50Ms:ageHist.percentile(50),p95Ms:round(ageP95),maxMs:round(ageHist.max),interFrameP95Ms:round(intervalP95),seqGaps:frames.seqGaps},
   spectators:{connected:spectatorState.entries.filter(entry=>entry.open).length,refusedExtra:spectatorState.refusedExtra,disconnects:spectatorState.disconnects,closeCodes:spectatorState.closeCodes,bytesPerSecondPerSpectator},
   enemies:{
    min:enemiesCount.length?enemiesCount.reduce((low,count)=>Math.min(low,count),Infinity):null,
    max:maxNonNull(enemiesCount),
    mean:enemiesCount.length?round(sumOf(enemiesCount)/enemiesCount.length):null,
    atLeast96PctFraction:enemiesCount.length?round(enemiesCount.filter(count=>count>=need).length/enemiesCount.length,4):null,
    cycles,pausedMs:measureT0===null?0:Math.round(overlapMs(pauseIntervals,measureT0,Infinity)),hullRefreshes,outcomes,holdErrors,adminCommits,
   },
   players:{joined},
   harness:{cpuUserMs:Math.round(cpu.user/1000),cpuSystemMs:Math.round(cpu.system/1000),rssPeakBytes:process.resourceUsage().maxRSS*1024,unpauseRetries},
   targets:{rssMiB:512,p95SubstepMs:20,ackP95Ms:1000,stateAgeMs:1000},
   verdict:{
    rss:rssPeak===null?'not-measured':(rssPeak<=512*MIB?'pass':'fail'),
    substep:notSustained?'not-measured':verdictOf(pumpQual,20),
    ack:verdictOf(ackP95,1000),
    stateAge:verdictOf(stateAgeTotal,1000),
   },
   soak,
   limitations:[
    'pump duration bounds substep time at speed 1','harness runs on the measured host','FPS is measured separately in a real browser','first metrics window after warm-up may include warm-up time',
    'load cycles pause the world briefly to start a new 250-enemy wave; substep verdict uses only qualifying windows',
    'admin cycle operations are counted in enemies.adminCommits and included in server.commits',
    'latency percentiles use 1 ms histogram buckets',
    ...(notSustained?['ENEMY_LOAD_NOT_SUSTAINED']:[]),
   ],
  };
 }finally{
  process.off('SIGINT',onSigint);process.off('SIGTERM',onSigterm);
  pausables.cancel();
  stopping=true;
  for(const entry of spectatorState.entries)entry.ws.close();
  if(exitInfo===null)server.child.kill('SIGKILL');
 }
}

async function main(argv){
 const started=performance.now();
 const opts=options(argv);
 const work=prepareWork(opts.args.work);
 const bundle=bundleRoot();
 // Every output is checked before the server starts: an existing or missing target fails in seconds, not after a 24-hour run (M5).
 const outFile=outputFile(opts.args.out??join(work,'load-receipt.json'));
 const samplesFile=opts.args.samples===undefined?undefined:outputFile(opts.args.samples);
 if(samplesFile!==undefined)writeFileSync(samplesFile,'',{flag:'wx',mode:0o600});
 if(opts.port!==undefined)await assertPortFree(opts.port);
 const port=opts.port??await freePort();
 const env=writeSyntheticEnv(join(work,'synthetic.env'),{dataDir:join(work,'data'),port});
 const accessFile=join(work,'synthetic-access.json');
 writeSyntheticAccess(accessFile);
 const receipt=await run({...opts,work,bundle,port,env,accessFile,samplesFile,players:opts.players,enemiesTarget:opts.enemiesTarget,spectators:opts.spectators,durationMs:opts.durationMs,warmupMs:opts.warmupMs,intervalMs:opts.intervalMs,hostLabel:opts.hostLabel});
 emitReceipt(outFile,receipt,{guard:{secrets:[env.adminToken],paths:[work,bundle]},minimal:{format:1,tool:'load',completed:false,interrupted:'RECEIPT_LEAK',elapsedMs:Math.round(performance.now()-started)}});
 return 0;
}

main(process.argv.slice(2)).then(code=>{process.exitCode=code;},error=>{
 const code=error instanceof ToolError?error.code:'OPERATION_FAILED';
 process.stderr.write('Операция остановлена: '+code+'.\n');
 process.exitCode=1;
});
