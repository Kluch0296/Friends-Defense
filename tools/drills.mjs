// Operator drills (package F): config sources, crash and stop, backup restore, release upgrade with rollback, and the systemd supervisor.
// Usage: node dist/tools/drills.mjs <synthetic-env|modes|kill|term|restore|upgrade|supervisor|all> [--work=DIR] [--host-label=L] [--out=FILE] [--from=DIR --to=DIR] [--unit=NAME --scope=user|system --port=N --env-file=FILE --idle-ms=N] [--data-dir=DIR --port=N --host=H --origin=URL]
import {spawn,spawnSync} from 'node:child_process';
import {copyFileSync,existsSync,mkdirSync,readFileSync,readdirSync,statSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {join,resolve} from 'node:path';
import {performance} from 'node:perf_hooks';
import {parseEnv} from 'node:util';
import {ToolError,adminSession,bundleRoot,checkHostLabel,emitReceipt,freePort,hostInfo,outputFile,parseArgs,prepareWork,releaseInfo,resolveGuarded,startServer,waitHealth,writeSyntheticAccess,writeSyntheticEnv,simulate} from './lib.mjs';

const DRILLS=['synthetic-env','modes','kill','term','restore','upgrade','supervisor','all'];
const LINUX=process.platform==='linux';
const sleep=ms=>new Promise(resolveSleep=>setTimeout(resolveSleep,ms));
// Resolves true when the promise settles before the timeout; the timer is cleared either way.
const within=(promise,ms)=>{let timer;const timeout=new Promise(resolveTimeout=>{timer=setTimeout(()=>resolveTimeout(false),ms);});return Promise.race([promise.then(()=>true),timeout]).finally(()=>clearTimeout(timer));};
// Canonical JSON: keys sorted recursively, so values, types and key sets must match; key order is not semantic (F-1).
const canonicalJson=value=>{if(Array.isArray(value))return '['+value.map(canonicalJson).join(',')+']';if(value!==null&&typeof value==='object')return '{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonicalJson(value[key])).join(',')+'}';return JSON.stringify(value)??'null';};
const sha256File=file=>createHash('sha256').update(readFileSync(file)).digest('hex');
const intArg=(value,min,max)=>{if(value===undefined)return undefined;if(!/^\d+$/.test(value))throw new ToolError('USAGE');const number=Number(value);if(number<min||number>max)throw new ToolError('USAGE');return number;};
const UNIT_NAME=/^(friends-defense|fd-[a-z0-9-]{1,40})(\.service)?$/;
const SPEC={work:'value','host-label':'value',out:'value',from:'value',to:'value',unit:'value',scope:'value',port:'value','env-file':'value','idle-ms':'value','data-dir':'value',host:'value',origin:'value'};

// Runs the operator CLI of a bundle. Success gives its JSON line; failure gives the error code from stderr.
function opsCli(bundle,args,cwd){
 const result=spawnSync(process.execPath,[join(bundle,'dist','ops.js'),...args],{cwd,encoding:'utf8',windowsHide:true,timeout:120000});
 let json=null;
 if(result.status===0){try{json=JSON.parse(result.stdout);}catch{}}
 const match=/Операция остановлена: ([A-Z_]+)\./.exec(result.stderr??'');
 return {ok:result.status===0,json,code:match?match[1]:null};
}

async function health(origin){
 try{const response=await fetch(origin+'/api/health',{signal:AbortSignal.timeout(5000)});return await response.json();}catch{return null;}
}

async function snapshot(origin){
 const response=await fetch(origin+'/api/snapshot',{signal:AbortSignal.timeout(5000)});
 if(response.status!==200)throw new ToolError('SNAPSHOT_FAILED');
 return response.json();
}

const rolesOf=snap=>snap.players.map(player=>[player.id,player.name,player.role]).sort((a,b)=>String(a[0]).localeCompare(String(b[0])));

async function stopServer(server){
 if(server.child.exitCode!==null||server.child.signalCode!==null)return {exitCode:server.child.exitCode,signal:server.child.signalCode,ms:0};
 const started=performance.now();
 if(LINUX)server.child.kill('SIGTERM');else server.child.kill();
 let timer;
 const timeout=new Promise(resolveTimeout=>{timer=setTimeout(()=>resolveTimeout(null),10000);});
 let info=await Promise.race([server.exited,timeout]);
 clearTimeout(timer);
 if(!info){server.child.kill('SIGKILL');info=await server.exited;}
 return {exitCode:info.code,signal:info.signal,ms:Math.round(performance.now()-started)};
}

// A synthetic environment file with its own port and data directory, recorded for the leak guard.
async function makeEnv(ctx,name,dataDir){
 const port=await freePort();
 const env=writeSyntheticEnv(join(ctx.work,name+'.env'),{dataDir,port});
 ctx.secrets.push(env.adminToken);
 return {file:env.file,adminToken:env.adminToken,port,origin:'http://127.0.0.1:'+port,dataDir};
}

// Every server started by a drill is registered before it is waited for, so a failed drill never leaves a child behind (M3).
async function bootServer(ctx,env,bundle=ctx.bundle){
 const server=startServer({bundle,envFile:env.file,accessFile:ctx.access,trusted:true,cwd:ctx.work});
 ctx.servers.add(server);
 await waitHealth(env.origin,60000,server);
 return server;
}

// Kills whatever a drill left running, then waits for it to exit.
async function reapServers(ctx){
 for(const server of ctx.servers){
  if(server.child.exitCode===null&&server.child.signalCode===null){
   server.child.kill('SIGKILL');
   await within(server.exited,10000);
  }
 }
 ctx.servers.clear();
}

function simulateAs(env,actor,command,receipt,displayName){
 return simulate(env.dataDir,env.adminToken,{actor,receipt,command,displayName});
}

// A save point the drill can call (8.3a: the world is saved on entry to each stage): the admin finishes the current stage, so the
// server saves the entry to the next one before it answers. Returns the snapshot of that save: the world runs on while the snapshot
// is fetched, so its gameMs is the save point the server reports (admin lastCheckpointGameMs), not the later published clock.
async function saveViaStage(env){
 const admin=await adminSession(env.origin,env.adminToken);
 const view=await snapshot(env.origin);
 const response=await admin.command({type:'admin-phase',action:'finish'},{mapId:view.map.id,phaseId:view.run.phaseId});
 if(response.body?.ok!==true)throw new ToolError('DRILL_SAVE_FAILED');
 const current=await admin.snapshot();
 const {admin:status,...saved}=current.body??{};
 const savedGameMs=status?.lastCheckpointGameMs;
 if(current.status!==200||saved.run?.phaseId===view.run.phaseId||!Number.isSafeInteger(savedGameMs)||savedGameMs<view.gameMs||savedGameMs>saved.gameMs)throw new ToolError('DRILL_SAVE_UNCONFIRMED');
 return {...saved,gameMs:savedGameMs};
}

async function mustOk(promise,label){
 const result=await promise;
 if(result.reply?.ok!==true)throw new ToolError('DRILL_SETUP_FAILED:'+label+':'+(result.error??result.reply?.code??'UNKNOWN'));
 return result;
}

// Drill 1: how each configuration source behaves (refusals, empty and omitted Discord token, service environment, ops check).
async function drillModes(ctx){
 const dir=join(ctx.work,'modes');mkdirSync(dir,{recursive:true});
 const env=await makeEnv(ctx,'modes-main',join(ctx.work,'modes-main-data'));
 const checks={};
 checks.noSourceRefused=opsCli(ctx.bundle,['check'],dir).code==='CONFIG_SOURCE_REQUIRED';
 checks.bothRefused=opsCli(ctx.bundle,['check','--config-env='+env.file,'--service-env'],dir).code==='CONFIG_SOURCE_REQUIRED';
 checks.missingFileRefused=opsCli(ctx.bundle,['check','--config-env='+join(dir,'missing.env')],dir).code==='CONFIG_FILE_UNREADABLE';

 const emptyEnv=join(dir,'empty-token.env');
 writeFileSync(emptyEnv,readFileSync(env.file,'utf8').replace(/^DISCORD_TOKEN=.*$/m,'DISCORD_TOKEN='));
 const emptyPort=await freePort();
 const emptyCfg=readFileSync(emptyEnv,'utf8').replace(/^PORT=.*$/m,'PORT='+emptyPort).replace(/^PUBLIC_ORIGIN=.*$/m,'PUBLIC_ORIGIN=http://127.0.0.1:'+emptyPort).replace(/^DATA_DIR=.*$/m,'DATA_DIR='+JSON.stringify(join(dir,'empty-data')));
 writeFileSync(emptyEnv,emptyCfg);
 const emptyServer=await bootServer(ctx,{file:emptyEnv,origin:'http://127.0.0.1:'+emptyPort},ctx.bundle);
 checks.emptyTokenDisables=(await health('http://127.0.0.1:'+emptyPort))?.discord==='disabled';
 await stopServer(emptyServer);

 const omittedEnv=join(dir,'omitted-token.env');
 const omittedPort=await freePort();
 writeFileSync(omittedEnv,readFileSync(emptyEnv,'utf8').replace(/^DISCORD_TOKEN=.*\n/m,'').replace(/^PORT=.*$/m,'PORT='+omittedPort).replace(/^PUBLIC_ORIGIN=.*$/m,'PUBLIC_ORIGIN=http://127.0.0.1:'+omittedPort).replace(/^DATA_DIR=.*$/m,'DATA_DIR='+JSON.stringify(join(dir,'omitted-data'))));
 const omittedServer=await bootServer(ctx,{file:omittedEnv,origin:'http://127.0.0.1:'+omittedPort},ctx.bundle);
 checks.omittedTokenDisables=(await health('http://127.0.0.1:'+omittedPort))?.discord==='disabled';
 await stopServer(omittedServer);

 // Service mode: the environment comes from the process, filled from the synthetic file with an empty Discord token.
 const serviceEnvValues={...process.env,...parseEnv(readFileSync(env.file,'utf8')),DISCORD_TOKEN:''};
 const servicePort=await freePort();
 serviceEnvValues.PORT=String(servicePort);serviceEnvValues.PUBLIC_ORIGIN='http://127.0.0.1:'+servicePort;serviceEnvValues.DATA_DIR=join(dir,'service-data');
 const service=spawn(process.execPath,[join(ctx.bundle,'dist','main.js'),'--service-env','--trusted-simulator','--discord-access-file='+ctx.access],{cwd:dir,env:serviceEnvValues,windowsHide:true});
 const serviceExit=new Promise(resolveExit=>service.once('exit',resolveExit));
 ctx.servers.add({child:service,exited:serviceExit});
 const serviceLines=[];service.stdout.on('data',chunk=>serviceLines.push(String(chunk)));service.stderr.on('data',chunk=>serviceLines.push(String(chunk)));
 let serviceReady=false,serviceDisabled=false;
 try{
  const ready=await waitHealth('http://127.0.0.1:'+servicePort,60000,{child:service});
  serviceReady=ready.ready===true;
  serviceDisabled=ready.discord==='disabled';
 }catch{}
 checks.serviceEnvReady=serviceReady&&serviceDisabled;
 service.kill(LINUX?'SIGTERM':undefined);
 if(!await within(serviceExit,10000)){service.kill('SIGKILL');await serviceExit;}

 const check=opsCli(ctx.bundle,['check','--config-env='+env.file],dir);
 checks.opsCheckDisabled=check.json?.discord==='disabled'&&check.json?.adminToken==='present';
 return {checks,measures:{}};
}

// Drill 2: a crash (SIGKILL) during play. The restarted world is the latest save (8.3a: saved on entry to each stage): roles and
// receipts up to the save survive, and a command answered after the save is lost and runs exactly once when repeated. afterSaveLost: the role change applied after the save is gone after the restart.
async function drillKill(ctx){
 const env=await makeEnv(ctx,'kill',join(ctx.work,'kill-data'));
 let server=await bootServer(ctx,env);
 const actors=['drill_01','drill_02','drill_03'];
 for(const actor of actors)await mustOk(simulateAs(env,actor,'!старт',actor+'-join','Дрилл '+actor.slice(-2)),'join');
 const medic=await mustOk(simulateAs(env,'drill_01','!медик','kill-medic-1'),'medic');
 await mustOk(simulateAs(env,'drill_02','!оборона','kill-defense-1'),'defense');
 const saved=await saveViaStage(env);
 await mustOk(simulateAs(env,'drill_03','!атака','kill-after-save-1'),'after-save');
 await sleep(3000);
 const before=await snapshot(env.origin);
 server.child.kill(LINUX?'SIGKILL':undefined);
 await server.exited;
 const restarted=performance.now();
 let restartReady=true;
 try{server=await bootServer(ctx,env);}catch{restartReady=false;}
 const restartMs=Math.round(performance.now()-restarted);
 const checks={restartReady,lockReclaimed:restartReady&&!server.lines().some(line=>line.includes('OWNER_'))};
 if(restartReady){
  const after=await snapshot(env.origin);
  checks.rolesPreserved=JSON.stringify(rolesOf(after))===JSON.stringify(rolesOf(saved));
  const replay=await simulateAs(env,'drill_01','!медик','kill-medic-1');
  checks.receiptReplayExact=canonicalJson(replay.reply)===canonicalJson(medic.reply);
  checks.restoredToLastSave=after.run.phaseId===saved.run.phaseId&&after.gameMs>=saved.gameMs&&after.gameMs<=before.gameMs;
  const role03=snap=>snap.players.find(p=>p.name==='Дрилл 03')?.role??null;checks.afterSaveLost=role03(before)==='attack'&&role03(saved)!==null&&role03(saved)!=='attack'&&role03(after)!==null&&role03(after)!=='attack';
  const first=await simulateAs(env,'drill_03','!атака','kill-after-save-1');
  const second=await simulateAs(env,'drill_03','!атака','kill-after-save-1');
  checks.afterSaveReplayOnce=first.reply?.ok===true&&canonicalJson(second.reply)===canonicalJson(first.reply);
  await stopServer(server);
  return {checks,measures:{restartMs,rollbackGameMs:before.gameMs-after.gameMs,saveGameMs:saved.gameMs}};
 }
 checks.rolesPreserved=false;checks.receiptReplayExact=false;checks.restoredToLastSave=false;checks.afterSaveReplayOnce=false;checks.afterSaveLost=false;
 return {checks,measures:{restartMs,rollbackGameMs:null,saveGameMs:saved.gameMs}};
}

// Drill 3: a graceful stop (SIGTERM, Linux only). Exit is clean, the lock is released, and the world is saved. A stop that takes over 30 s is killed.
async function drillTerm(ctx){
 if(!LINUX)throw new ToolError('UNSUPPORTED_PLATFORM');
 const env=await makeEnv(ctx,'term',join(ctx.work,'term-data'));
 let server=await bootServer(ctx,env);
 await mustOk(simulateAs(env,'drill_01','!старт','term-join','Дрилл term'),'join');

 await sleep(3000);
 const gameBefore=(await snapshot(env.origin)).gameMs;
 const started=performance.now();
 server.child.kill('SIGTERM');
 const exitedInTime=await within(server.exited,30000);
 const stopMs=Math.round(performance.now()-started);
 if(!exitedInTime){server.child.kill('SIGKILL');}
 const info=await server.exited;
 const checks={
  exitCodeZero:exitedInTime&&info.code===0&&info.signal===null,
  stoppedWithin10s:exitedInTime&&stopMs<=10000,
  stopLineLogged:server.lines().some(line=>line.includes('Остановка по сигналу SIGTERM')),
  lockFileRemoved:!existsSync(join(env.dataDir,'owner.lock')),
 };
 server=await bootServer(ctx,env);
 checks.restartReady=true;
 const gameAfter=(await snapshot(env.origin)).gameMs;
 checks.flushBound=gameAfter>=gameBefore-100;
 await stopServer(server);
 return {checks,measures:{stopMs}};
}

// Drill 4: backup, verify and restore into an isolated directory with another port; the source must be byte-identical.
async function drillRestore(ctx){
 const srcEnv=await makeEnv(ctx,'restore-src',join(ctx.work,'restore-src-data'));
 let server=await bootServer(ctx,srcEnv);
 await mustOk(simulateAs(srcEnv,'drill_01','!старт','restore-join-1','Дрилл один'),'join');
 await mustOk(simulateAs(srcEnv,'drill_02','!старт','restore-join-2','Дрилл два'),'join');
 const medic=await mustOk(simulateAs(srcEnv,'drill_02','!медик','restore-medic-2'),'medic');
 // On Windows the stop below is a crash: the drill saves first (entry to TD build); on Linux SIGTERM saves as well.
 await saveViaStage(srcEnv);
 await sleep(500);
 const sourcePlayers=rolesOf(await snapshot(srcEnv.origin));
 await stopServer(server);
 const sourceDb=join(srcEnv.dataDir,'world.sqlite');
 const shaBefore=sha256File(sourceDb);

 const backupsDir=join(ctx.work,'restore-backups');
 const backup=opsCli(ctx.bundle,['backup','--config-env='+srcEnv.file,'--out='+backupsDir],ctx.work);
 const file=backup.json?.file;
 const verify=file?opsCli(ctx.bundle,['verify','--backup='+file],ctx.work):{ok:false};

 const isoEnv=await makeEnv(ctx,'restore-iso',join(ctx.work,'restore-iso','data'));
 const restore=file?opsCli(ctx.bundle,['restore','--backup='+file,'--config-env='+isoEnv.file],ctx.work):{ok:false};
 const checks={backupVerified:verify.ok===true,restoreRan:restore.ok===true};
 let isolated=null;
 if(restore.ok){
  try{isolated=await bootServer(ctx,isoEnv);}catch{isolated=null;}
 }
 checks.isolatedReady=isolated!==null;
 if(isolated){
  const isoPlayers=rolesOf(await snapshot(isoEnv.origin));
  checks.playersEqual=JSON.stringify(isoPlayers)===JSON.stringify(sourcePlayers);
  const replay=await simulateAs(isoEnv,'drill_02','!медик','restore-medic-2');
  checks.receiptReplayExact=canonicalJson(replay.reply)===canonicalJson(medic.reply);
  await stopServer(isolated);
 }else{checks.playersEqual=false;checks.receiptReplayExact=false;}
 checks.sourceUnchanged=sha256File(sourceDb)===shaBefore;
 const isoEntries=existsSync(isoEnv.dataDir)?readdirSync(isoEnv.dataDir):[];
 checks.replacedNotNeeded=!isoEntries.some(name=>name.startsWith('replaced-'));
 return {checks,measures:{}};
}

// Drill 5: upgrade from one release bundle to another and roll back with the old bundle's restore.
async function drillUpgrade(ctx,from,to){
 const env=await makeEnv(ctx,'upgrade',join(ctx.work,'upgrade-data'));
 let server=await bootServer(ctx,env,from);
 await mustOk(simulateAs(env,'drill_01','!старт','up-join-1','Дрилл один'),'join');
 await mustOk(simulateAs(env,'drill_02','!старт','up-join-2','Дрилл два'),'join');
 await mustOk(simulateAs(env,'drill_02','!медик','up-medic-2'),'medic');
 await saveViaStage(env);
 await sleep(500);
 const preRoles=rolesOf(await snapshot(env.origin));
 await stopServer(server);

 const backupDir=join(ctx.work,'upgrade-backups');
 const oldBackup=opsCli(from,['backup','--config-env='+env.file,'--out='+backupDir],ctx.work);
 const preCopy=join(ctx.work,'pre-update.backup');
 let oldBackupVerified=false;
 if(oldBackup.json?.file){
  copyFileSync(oldBackup.json.file,preCopy);copyFileSync(oldBackup.json.file+'.metadata.json',preCopy+'.metadata.json');
  oldBackupVerified=opsCli(from,['verify','--backup='+preCopy],ctx.work).ok;
 }
 const oldVersion=opsCli(from,['version'],ctx.work).json??{};
 const newCheck=opsCli(to,['check','--config-env='+env.file],ctx.work);
 const newVersion=opsCli(to,['version'],ctx.work).json??{};

 const checks={oldBackupVerified};
 let newServer=null;
 checks.newStartedOnOldWorld=false;
 try{newServer=await bootServer(ctx,env,to);checks.newStartedOnOldWorld=true;}catch{}
 if(newServer){
  checks.rolesPreservedAfterUpgrade=JSON.stringify(rolesOf(await snapshot(env.origin)))===JSON.stringify(preRoles);
  await stopServer(newServer);
 }else checks.rolesPreservedAfterUpgrade=false;
 let rerun=null;
 try{rerun=await bootServer(ctx,env,to);await stopServer(rerun);checks.rerunReady=true;}catch{checks.rerunReady=false;}

 const rollback=()=>opsCli(from,['restore','--backup='+preCopy,'--config-env='+env.file],ctx.work);
 const restored=rollback();
 checks.rollbackRestored=restored.ok===true;
 let restoredServer=null;
 if(restored.ok){try{restoredServer=await bootServer(ctx,env,from);}catch{}}
 checks.rolesEqualPreUpdate=false;
 if(restoredServer){checks.rolesEqualPreUpdate=JSON.stringify(rolesOf(await snapshot(env.origin)))===JSON.stringify(preRoles);await stopServer(restoredServer);}
 checks.replacedKept=readdirSync(env.dataDir).some(name=>name.startsWith('replaced-'));
 return {checks,measures:{fromSchema:oldVersion.schemaVersion??null,toSchema:newVersion.schemaVersion??null,sameBuild:oldVersion.buildChecksum!==undefined&&oldVersion.buildChecksum===newVersion.buildChecksum,worldAfterCheck:newCheck.json?.world?.state??null}};
}

// Drill 6: the systemd unit (Linux only). Checks preconditions first, then kills, stops, restarts, observes the idle window, and compares service and CLI configuration.
// Stop and start are always paired: the unit is started again even when the drill is interrupted with SIGINT or SIGTERM.
async function drillSupervisor(args){
 if(!LINUX)throw new ToolError('UNSUPPORTED_PLATFORM');
 const {unit,scope,port,idleMs}=args;
 const sc=(command)=>spawnSync('systemctl',scope==='user'?['--user',...command]:command,{encoding:'utf8',windowsHide:true});
 const show=property=>String(sc(['show','-p',property,'--value',unit]).stdout??'').trim();
 const healthNow=()=>health('http://127.0.0.1:'+port);
 const waitReady=async(seconds)=>{for(let i=0;i<seconds;i++){const h=await healthNow();if(h?.ready===true)return true;await sleep(1000);}return false;};

 // Preconditions (M6): the unit is active, healthy and runs this bundle's main.js with --service-env. Otherwise nothing is touched.
 const execStart=show('ExecStart');
 if(show('ActiveState')!=='active'||(await healthNow())?.ready!==true||!execStart.includes('dist/main.js')||!execStart.includes('--service-env'))throw new ToolError('SUPERVISOR_PRECONDITION');

 let interrupted=null;
 const onInterrupt=signal=>{interrupted??=signal;};
 const onSigint=()=>onInterrupt('SIGINT'),onSigterm=()=>onInterrupt('SIGTERM');
 process.on('SIGINT',onSigint);process.on('SIGTERM',onSigterm);
 try{
  const checks={};
  const measures={idleMs};
  checks.activeAtStart=true;
  checks.healthReady=true;
  const nBefore=Number(show('NRestarts')||0);
  measures.nRestartsStart=nBefore;
  const killStarted=performance.now();
  sc(['kill','-s','SIGKILL',unit]);
  let restarted=false;
  for(let i=0;i<60&&!restarted;i++){await sleep(1000);restarted=Number(show('NRestarts')||0)>nBefore&&(await healthNow())?.ready===true;}
  checks.sigkillRestarted=restarted;
  measures.restartMs=Math.round(performance.now()-killStarted);
  const since=Math.floor(Date.now()/1000)-1;
  const stopStarted=performance.now();
  try{
   sc(['stop',unit]);
   measures.stopMs=Math.round(performance.now()-stopStarted);
   checks.stopClean=show('Result')==='success'&&show('ExecMainStatus')==='0';
   const logs=spawnSync('journalctl',[...(scope==='user'?['--user']:[]),'-u',unit,'--since=@'+since,'-o','cat'],{encoding:'utf8',windowsHide:true});
   checks.stopClean=checks.stopClean&&String(logs.stdout).includes('Остановка по сигналу SIGTERM');
  }finally{
   sc(['start',unit]);
  }
  checks.startAgain=await waitReady(60);
  const nAfterStart=Number(show('NRestarts')||0);
  const initialDiscord=(await healthNow())?.discord;
  let idleOk=true;
  for(let elapsed=0;elapsed<idleMs&&interrupted===null;elapsed+=10000){
   await sleep(10000);
   const h=await healthNow();
   if(Number(show('NRestarts')||0)!==nAfterStart||h?.ready!==true||h?.discord!==initialDiscord){idleOk=false;break;}
  }
  if(interrupted!==null)idleOk=false;
  checks.idleNoRestart=idleOk;
  checks.notInterrupted=interrupted===null;
  measures.nRestartsEnd=Number(show('NRestarts')||0);
  if(scope==='user'&&args.envFile){
   const service=spawnSync('systemd-run',['--user','--wait','--pipe','-p','EnvironmentFile='+resolve(args.envFile),process.execPath,join(bundleRoot(),'dist','ops.js'),'check','--service-env'],{encoding:'utf8',windowsHide:true,timeout:120000});
   const cli=opsCli(bundleRoot(),['check','--config-env='+resolve(args.envFile)],process.cwd());
   const parse=text=>{try{const value=JSON.parse(String(text).trim().split('\n').pop());delete value.source;return JSON.stringify(value);}catch{return null;}};
   const serviceJson=parse(service.stdout);
   checks.envParity=serviceJson!==null&&serviceJson===(cli.json?JSON.stringify(Object.fromEntries(Object.entries(cli.json).filter(([key])=>key!=='source'))):null);
  }else checks.envParity=null;
  return {checks,measures};
 }finally{
  process.off('SIGINT',onSigint);process.off('SIGTERM',onSigterm);
 }
}

// Aggregates one drill into a receipt. ok is true only when every recorded check is true (null entries are not checks).
function receiptFor(drill,args,startedAtUtc,started,result){
 const checks=result.checks;
 const ok=Object.values(checks).every(value=>value===true||value===null);
 return {format:1,tool:'drills',drill,hostLabel:args.hostLabel,host:hostInfo(args.hostLabel),release:releaseInfo(bundleRoot()),startedAtUtc,elapsedMs:Math.round(performance.now()-started),checks,measures:result.measures,ok};
}

async function runDrill(drill,args,ctx){
 if(drill==='modes')return drillModes(ctx);
 if(drill==='kill')return drillKill(ctx);
 if(drill==='term')return drillTerm(ctx);
 if(drill==='restore')return drillRestore(ctx);
 if(drill==='upgrade'){
  if(!args.from)throw new ToolError('USAGE');
  return drillUpgrade(ctx,resolve(args.from),resolve(args.to??ctx.bundle));
 }
 throw new ToolError('USAGE');
}

async function main(argv){
 const args=parseArgs(argv.filter(arg=>arg.startsWith('--')),SPEC);
 const drill=argv.find(arg=>!arg.startsWith('--'));
 if(!drill||!DRILLS.includes(drill))throw new ToolError('USAGE');
 args.hostLabel=checkHostLabel(args['host-label'],'unlabeled');

 if(drill==='synthetic-env'){
  if(!args['data-dir']||!args.port||!args.out)throw new ToolError('USAGE');
  const dataDir=resolveGuarded(args['data-dir']);
  const file=outputFile(args.out);
  writeSyntheticEnv(file,{dataDir,port:Number(args.port),host:args.host??'127.0.0.1',origin:args.origin});
  process.stdout.write(JSON.stringify({ok:true})+'\n');
  return 0;
 }
 if(drill==='supervisor'){
  // Arguments are checked before the platform, so a bad unit, scope, port or idle window is USAGE on every host.
  if(!args.unit||!args.port)throw new ToolError('USAGE');
  if(!UNIT_NAME.test(args.unit))throw new ToolError('USAGE');
  const scope=args.scope??'user';
  if(scope!=='user'&&scope!=='system')throw new ToolError('USAGE');
  const port=intArg(args.port,1024,65535);
  const idleMs=intArg(args['idle-ms'],60000,3600000)??600000;
  const outFile=args.out?outputFile(args.out):null;
  const startedAtUtc=new Date().toISOString();const started=performance.now();
  const result=await drillSupervisor({unit:args.unit,scope,port,idleMs,envFile:args['env-file']});
  const receipt=receiptFor('supervisor',args,startedAtUtc,started,result);
  emitReceipt(outFile,receipt,{guard:{paths:[bundleRoot()]},minimal:{format:1,tool:'drills',drill:'supervisor',completed:false,interrupted:'RECEIPT_LEAK',ok:false},stdout:true});
  return receipt.ok?0:1;
 }
 if(!args.work)throw new ToolError('USAGE');
 const drills=drill==='all'?['modes','kill',...(LINUX?['term']:[]),'restore',...(args.from?['upgrade']:[])]:[drill];
 // Every output is checked before the first drill starts (M1, M5): all receipts of "all" go to one directory, which is created here.
 let outDir=null,outFile=null;
 if(drill==='all'&&args.out){
  outDir=resolveGuarded(args.out);
  if(entryIsFile(outDir))throw new ToolError('OUT_EXISTS');
  for(const name of drills)if(existsSync(join(outDir,'drills-'+name+'.json')))throw new ToolError('OUT_EXISTS');
  mkdirSync(outDir,{recursive:true,mode:0o700});
 }else if(drill!=='all'&&args.out)outFile=outputFile(args.out);
 let allOk=true;
 for(const name of drills){
  const work=drill==='all'?join(args.work,name):args.work;
  const ctx={bundle:bundleRoot(),work:prepareWork(work),secrets:[],access:null,servers:new Set()};
  ctx.access=join(ctx.work,'access.json');
  writeSyntheticAccess(ctx.access);
  const startedAtUtc=new Date().toISOString();const started=performance.now();
  let result;
  try{result=await runDrill(name,args,ctx);}
  catch(error){
   if(drill!=='all')throw error;
   result={checks:{error:false},measures:{code:error.code??'OPERATION_FAILED'}};
  }
  finally{await reapServers(ctx);}
  const receipt=receiptFor(name,args,startedAtUtc,started,result);
  const file=drill==='all'?join(outDir??ctx.work,'drills-'+name+'.json'):outFile;
  emitReceipt(file,receipt,{guard:{secrets:ctx.secrets,paths:[ctx.work,ctx.bundle]},minimal:{format:1,tool:'drills',drill:name,completed:false,interrupted:'RECEIPT_LEAK',ok:false},stdout:true});
  if(!receipt.ok)allOk=false;
 }
 return allOk?0:1;
}

// True when the path exists and is not a directory.
function entryIsFile(path){return existsSync(path)&&!statSync(path).isDirectory();}

main(process.argv.slice(2)).then(code=>{process.exitCode=code;},error=>{
 const code=error instanceof ToolError?error.code:'OPERATION_FAILED';
 process.stderr.write('Операция остановлена: '+code+'.\n');
 process.exitCode=1;
});
