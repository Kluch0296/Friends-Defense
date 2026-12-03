import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createHash} from 'node:crypto';
import {performance} from 'node:perf_hooks';
import {cpSync,existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {WebSocket} from 'ws';
import {fixture,environment,waitFor,root,moduleAt,secret,resultsDir} from '../helpers.mjs';
import {port,adminActivity,standForStructureCommand} from './production-harness.mjs';
const wallHpSum=world=>world.walls.reduce((total,wall)=>total+wall.hp,0);

const sha256=bytes=>createHash('sha256').update(bytes).digest('hex');
const snapshot=async url=>(await fetch(url+'/api/snapshot',{signal:AbortSignal.timeout(5000)})).json();
const worldAt=file=>{const db=new DatabaseSync(file,{readOnly:true});try{return JSON.parse(db.prepare('SELECT json FROM world WHERE id=1').get().json);}finally{db.close();}};
// Schema 5 (8.3a, T1): no reward ledger. A coherent read is the saved world row and its revision.
const worldRevisionAt=file=>{const db=new DatabaseSync(file,{readOnly:true});try{const row=db.prepare('SELECT revision,json FROM world WHERE id=1').get();return {revision:row.revision,world:JSON.parse(row.json)};}finally{db.close();}};
const resourcesOf=world=>Object.fromEntries(world.players.map(player=>[player.id,structuredClone(player.resources)]));
const shortFrame=s=>({sessionEpoch:s.sessionEpoch,seq:s.seq,gameMs:s.gameMs,mapId:s.map?.id,phase:s.run?.phase,phaseId:s.run?.phaseId});
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));

test('ticket 3.5 production session: concurrent trusted CLI, natural TD, exact accounting, crash replay and home handoff',{timeout:610000},async()=>{
 const startedAt=Date.now(),dir=fixture(),out=process.env.TD_SESSION_OUT??join(resultsDir,'td-session-'+startedAt),sessionOut=join(out,'session');
 mkdirSync(sessionOut,{recursive:true});
 const transcriptJsonl=join(sessionOut,'session-transcript.jsonl'),transcriptMd=join(sessionOut,'session-transcript.md'),reportPath=join(sessionOut,'session-report.json');
  const rows=[],milestones=[],commands=[],frameMilestones=[],httpMilestones=[],economyActions=[];
  const observerPath=join(root,'tests','helpers','t0-commit-observer.mjs'),t0ReceiptPath=join(sessionOut,'td-session-source-t0.json'),t0ErrorPath=t0ReceiptPath+'.error';
 const safeText=value=>String(value??'').replaceAll(secret,'[redacted]').replaceAll(dir,'[fixture]').replaceAll(dir.replaceAll('\\','/'),'[fixture]');
 const elapsed=()=>Date.now()-startedAt;
 const append=(event,data={})=>{
  const row={event,elapsedWallMs:elapsed(),...data};
  rows.push(row);
  writeFileSync(transcriptJsonl,rows.map(item=>JSON.stringify(item)).join('\n')+'\n');
  writeFileSync(transcriptMd,['# Реальная синтетическая TD-сессия 3.5','',...rows.map(item=>'- '+item.elapsedWallMs+' мс — **'+item.event+'**'+(item.actor?' ('+item.actor+')':'')+(item.command?' · '+item.command:'')+(item.result?' · '+item.result.code+': '+safeText(item.result.message):'')), ''].join('\n'));
  return row;
 };
 const hardDeadline=()=>{const remaining=600000-elapsed();assert.ok(remaining>0,'bounded TD session exceeded 600 seconds');return remaining;};
 const isolated=join(dir,'isolated'),dist=join(isolated,'dist');
  let instance=null,ws=null,wsFrame=null,stage='setup',url=null,file=null,dbFile=null,config=null,configPath=null,sourceMap=null,sourceHandoffWsFirst=null,sourceHandoffWsLast=null,sourceHandoffWsCount=0;
  const sourceHandoffHitEvents=new Map();
 const outputs={};
 const mark=name=>{stage=name;milestones.push({name,elapsedWallMs:elapsed()});append('milestone',{name});};
 const spawnCLI=(actor,receipt,command)=>new Promise((resolve,reject)=>{
  const child=spawn(process.execPath,['scripts/simulate.mjs','--config-env='+file,'--actor='+actor,'--receipt='+receipt,'--command='+command],{cwd:root,windowsHide:true});
  let stdout='',stderr='',spawnedAtMonotonicMs=null,exitedAtMonotonicMs=null,closedAtMonotonicMs=null,settled=false,processError=null;
  child.stdout.setEncoding('utf8');child.stderr.setEncoding('utf8');
  child.stdout.on('data',chunk=>stdout+=chunk);child.stderr.on('data',chunk=>stderr+=chunk);
  child.once('spawn',()=>{spawnedAtMonotonicMs=performance.now();});
  child.once('exit',()=>{exitedAtMonotonicMs=performance.now();});
  child.once('error',error=>{processError=error;if(!settled){settled=true;reject(error);}});
  child.once('close',code=>{
   if(settled)return;closedAtMonotonicMs=performance.now();
   if(processError){settled=true;reject(processError);return;}
   if(typeof child.pid!=='number'||spawnedAtMonotonicMs===null||exitedAtMonotonicMs===null){settled=true;reject(new Error('trusted CLI process timing unavailable'));return;}
   const line=stdout.split(/\r?\n/u).find(item=>item.trim().startsWith('{'));
   let result;
   try{result=JSON.parse(line??'');}catch(error){settled=true;reject(new Error('trusted CLI returned no JSON: '+safeText(stderr.slice(-1500))));return;}
   const item={actor,receipt,command,pid:child.pid,spawnedAtMonotonicMs,exitedAtMonotonicMs,closedAtMonotonicMs,result,exitCode:code};
   commands.push(item);append('trusted-cli',{actor,receipt,command,pid:child.pid,spawnedAtMonotonicMs,exitedAtMonotonicMs,closedAtMonotonicMs,result,exitCode:code});
   settled=true;resolve(item);
  });
 });
 // cf7ba15: heroes walk to a tower before building or upgrading it; this session is about natural TD accounting, so the hero is stood on the target first.
 const players={};
 const standDone=new Set();/* a replayed receipt must not move the hero again: the teleport would cancel and refund its running task */
 const cli=async(actor,receipt,command)=>{if(players[actor]&&!standDone.has(actor+'|'+receipt)){standDone.add(actor+'|'+receipt);await standForStructureCommand(file,{playerId:players[actor]},command);}return spawnCLI(actor,receipt,command);};
 const observeFrame=frame=>{
  if(!frame?.snapshot)return;
  const s=frame.snapshot;
  const f={type:frame.type,...shortFrame(s)};
  const prior=frameMilestones.at(-1);
  if(!prior||prior.seq!==f.seq||prior.phase!==f.phase||prior.mapId!==f.mapId){frameMilestones.push(f);append('websocket-frame',f);}
   if(sourceMap&&s.run?.phase==='hero-defense'&&s.run.tdOutcome?.sourceMapId===sourceMap.id){
    const captured=structuredClone(s);sourceHandoffWsFirst??=captured;sourceHandoffWsLast=captured;sourceHandoffWsCount++;
    for(const event of s.events??[])if(event.kind==='hit'&&event.phaseId===s.run.phaseId&&event.mapId===s.map.id)sourceHandoffHitEvents.set(event.id,event);
   }
 };
 const launch=()=>{
   const child=spawn(process.execPath,['--import='+pathToFileURL(observerPath).href,join(dist,'main.js'),'--config-env='+file,'--discord-access-file='+join(dir,'synthetic-access.json'),'--discord-register-timeout-ms=60000','--trusted-simulator'],{cwd:root,windowsHide:true,env:{...process.env,DISCORD_TOKEN:'inherited-private-discord-sentinel',ADMIN_TOKEN:'inherited-private-admin-sentinel'.repeat(2),FD_T0_RECEIPT_OUT:t0ReceiptPath,FD_T0_RECEIPT_ERROR:t0ErrorPath,FD_T0_DB_FILE:dbFile}});
  let log='';child.stdout.setEncoding('utf8');child.stderr.setEncoding('utf8');child.stdout.on('data',chunk=>log+=chunk);child.stderr.on('data',chunk=>log+=chunk);
  return {child,log:()=>safeText(log.slice(-5000))};
 };
 const stop=async()=>{
  if(!instance||instance.child.exitCode!==null||instance.child.signalCode!==null)return;
  instance.child.kill('SIGKILL');await once(instance.child,'exit');
 };
 const ready=async()=>{
  const health=await waitFor(async()=>{
   hardDeadline();
   if(instance.child.exitCode!==null||instance.child.signalCode!==null)throw new Error('production process exited: '+instance.log());
   const response=await fetch(url+'/api/health',{signal:AbortSignal.timeout(3000)});
   const body=await response.json();return body.ready?body:null;
  },Math.min(45000,hardDeadline()));
  return health;
 };
 const cliOk=entry=>{assert.equal(entry.result.ok,true,JSON.stringify(entry));return entry.result;};
 const recordAction=(playerId,type,kind,level,cost,receipt)=>{
  economyActions.push({playerId,type,kind,level,cost:structuredClone(cost),receipt});
 };
 const waitForWorld=async(predicate,timeout=15000,label='world condition')=>{
  const limit=Math.min(timeout,hardDeadline()),start=Date.now();
  while(Date.now()-start<limit){
   const snap=await snapshot(url),world=worldAt(dbFile);
   httpMilestones.push(shortFrame(snap));
   // 8.3a T4: between save points the live shots are observed in the public event window; the saved file adds its own.
   for(const event of [...(snap.events??[]),...(world.events??[])])if(event.kind==='shot'&&event.sourceId)outputs.shots.add(event.sourceId);
   const value=predicate(snap,world);if(value)return {snapshot:snap,world,value};
   await sleep(200);
  }
  throw new Error('timed out waiting for '+label);
 };
 try{
  cpSync(join(root,'dist'),dist,{recursive:true});
  const canonicalConfig=JSON.parse(readFileSync(join(root,'config','game.json'),'utf8'));
  config=structuredClone(canonicalConfig);config.phases.preparationGameMs=5000;config.starter.coins=5000;config.starter.ore=250;
  const omitPermitted=value=>{const copy=structuredClone(value);delete copy.phases.preparationGameMs;delete copy.starter;return copy;};
  assert.deepEqual(omitPermitted(config),omitPermitted(canonicalConfig),'only Preparation duration and starter coins/ore may differ in the isolated game config');
  configPath=join(dist,'config','game.json');writeFileSync(configPath,JSON.stringify(config,null,2)+'\n');
  const p=await port();file=environment(dir,p);dbFile=join(dir,'world.sqlite');url='http://127.0.0.1:'+p;
  writeFileSync(join(dir,'synthetic-access.json'),'{"allowedUserIds":[]}\n');
  outputs.shots=new Set();
  const configBytes=readFileSync(configPath),backendSha256=sha256(readFileSync(join(dist,'main.js')));
  const permittedDiff={preparationGameMs:{canonical:canonicalConfig.phases.preparationGameMs,session:config.phases.preparationGameMs},starter:{canonical:canonicalConfig.starter,session:config.starter}};
  instance=launch();const health=await ready();mark('compiled-production-entry-ready');
  const initial=await snapshot(url);assert.equal(initial.run.phase,'preparation');assert.equal(initial.map.kind,'camp');
  httpMilestones.push(shortFrame(initial));append('http-health-and-initial-snapshot',{health:health.ready,frame:shortFrame(initial)});
  ws=new WebSocket('ws://127.0.0.1:'+p+'/api/stream',{origin:url});
  ws.on('message',raw=>{try{wsFrame=JSON.parse(String(raw));observeFrame(wsFrame);}catch{}});
  await once(ws,'open');await waitFor(()=>wsFrame?.type==='snapshot',5000);mark('websocket-open-and-initial-frame');
  const actors=['td35-a','td35-b','td35-c'];
  for(let i=0;i<actors.length;i++){const joined=cliOk(await cli(actors[i],'td35-join-'+i,'!старт'));players[actors[i]]=joined.data.playerId;}
  // 8.3a T3/T4: the disk holds the last save. A private mid-stage read first makes every active actor passive (the pause save is
  // written before the last reply, with the game clock stopped), reads the file and then resumes those actors.
  const activeActors=new Set(actors);let durableReads=0;
  // 8.3b P3 (TB1): all actors at once, so the game spends no time between their activity commands (as 3.2 does since 8.3a P2).
  const setActivity=async(list,mode,tag)=>{await Promise.all(list.map(async actor=>{const entry=await adminActivity(url,mode==='passive'?'manual-passive':'active',{playerId:players[actor],requestId:'td35-save-'+tag+'-'+mode+'-'+actor});assert.equal(entry.code,'ADMIN_PLAYER_ACTIVITY',JSON.stringify(entry));}));};
  const durable=async(tag,{resume=true}={})=>{const list=[...activeActors],id=tag+'-'+(++durableReads);await setActivity(list,'passive',id);assert.ok((await snapshot(url)).pauseReasons.includes('no-active-players'));const world=worldAt(dbFile);if(resume)await setActivity(list,'active',id);return world;};
  await waitForWorld((s)=>s.players.filter(player=>players[actors.find(actor=>players[actor]===player.id)]).length===3,10000,'three joined actors');
  await waitForWorld(s=>s.run.phase==='td-build',15000,'automatic Preparation to TD_BUILD');
  let buildSnapshot=await snapshot(url),buildWorld=worldAt(dbFile);
  assert.equal(buildSnapshot.map.kind,'td');assert.equal(buildSnapshot.enemies.length,0);assert.equal(buildWorld.phase,'td-build');
  assert.equal(buildWorld.phaseDueGameMs-buildWorld.phaseStartedGameMs,canonicalConfig.phases.tdBuildGameMs);
  assert.equal(buildWorld.tdRuntime.stage,'build');assert.ok(buildWorld.tdRuntime.schedule.length>0);
   sourceMap=structuredClone(buildWorld.map);const sourceSchedule=structuredClone(buildWorld.tdRuntime.schedule),scheduleIdentity=buildWorld.tdRuntime.scheduleIdentity;
  const homeMap=structuredClone(buildWorld.homeMap),homeId=homeMap.id;
  const startingWorld=structuredClone(buildWorld),startingResources=resourcesOf(buildWorld);
  const configSha256=sha256(configBytes);
  mark('TD_BUILD-published-exact-60s-map-and-schedule-frozen');
  const {formatCoordinate}=await moduleAt('src/shared/coordinates.ts');
  const cliCell=(cell)=>formatCoordinate(cell);
  const nearestCells=(routeId,exclude=[])=>{
   const route=sourceMap.routes.find(route=>route.id===routeId);assert.ok(route);
   const used=new Set(exclude.map(cell=>cell.x+','+cell.y));
   return [...sourceMap.buildable].filter(cell=>!used.has(cell.x+','+cell.y)).sort((a,b)=>{
    const score=cell=>Math.min(...route.cells.map(path=>Math.hypot(path.x+.5-cell.x-.5,path.y+.5-cell.y-.5)));
    // 8.4 C-5: on a bent route the nearest cells are ordered by route progress (the index of their nearest road cell), so defences sit where the enemies arrive first.
    const progress=cell=>{const d=route.cells.map(path=>Math.hypot(path.x+.5-cell.x-.5,path.y+.5-cell.y-.5));return d.indexOf(Math.min(...d));};
    return score(a)-score(b)||progress(a)-progress(b)||a.y-b.y||a.x-b.x;
   });
  };
  const routeId=sourceSchedule[0].routeId,plannedCells=nearestCells(routeId);
  assert.ok(plannedCells.length>=6);
  const firstCell=plannedCells[0];
  // Two independent trusted CLI processes race for one live cell reservation.
  const raceCell=plannedCells[plannedCells.length-1];
  const raceWallets=resourcesOf(worldAt(dbFile));
  const race=[await Promise.all([
   cli(actors[0],'td35-build-race-a','!башня пулемёт '+cliCell(raceCell)),
   cli(actors[1],'td35-build-race-b','!башня пулемёт '+cliCell(raceCell))
  ])];
  const raceEntries=race[0],winners=raceEntries.filter(entry=>entry.result.ok),losers=raceEntries.filter(entry=>!entry.result.ok);
  assert.equal(winners.length,1,JSON.stringify(raceEntries));assert.equal(losers.length,1,JSON.stringify(raceEntries));
  assert.notEqual(raceEntries[0].pid,raceEntries[1].pid,'overlapping command actors are independent operating-system CLI processes');
  const overlapStart=Math.max(...raceEntries.map(entry=>entry.spawnedAtMonotonicMs)),overlapEnd=Math.min(...raceEntries.map(entry=>entry.exitedAtMonotonicMs));
  assert.ok(overlapStart<overlapEnd,JSON.stringify(raceEntries.map(({pid,spawnedAtMonotonicMs,exitedAtMonotonicMs})=>({pid,spawnedAtMonotonicMs,exitedAtMonotonicMs}))));
  const concurrencyOverlap={independentProcesses:true,engineDispatch:'FIFO serialized',intervals:raceEntries.map(entry=>({actor:entry.actor,receipt:entry.receipt,pid:entry.pid,spawnedAtMonotonicMs:entry.spawnedAtMonotonicMs,exitedAtMonotonicMs:entry.exitedAtMonotonicMs,closedAtMonotonicMs:entry.closedAtMonotonicMs})),overlapMs:overlapEnd-overlapStart};
  append('independent-trusted-cli-process-overlap',{...concurrencyOverlap});
  assert.ok(['RESERVED_CELL','OCCUPIED_CELL'].includes(losers[0].result.code),JSON.stringify(losers[0].result));
  assert.ok(losers[0].result.message&&/[А-Яа-яЁё]/u.test(losers[0].result.message),'race loser has a specific Russian refusal');
  const raceWinner=winners[0],raceLoser=losers[0],winnerPlayer=players[raceWinner.actor];
  const winnerCost=structuredClone(config.catalogs.towers.find(tower=>tower.kind==='machinegun').cost);
  recordAction(winnerPlayer,'build-tower','machinegun',1,winnerCost,raceWinner.receipt);
  const beforeCancel=await snapshot(url),winnerBeforeCancel=beforeCancel.players.find(player=>player.id===winnerPlayer);
  assert.equal(winnerBeforeCancel.resources.coins,raceWallets[winnerPlayer].coins-winnerCost.coins);
  assert.equal(winnerBeforeCancel.resources.ore,raceWallets[winnerPlayer].ore-winnerCost.ore);
  const raceReplay=await cli(raceWinner.actor,raceWinner.receipt,raceWinner.command);
  assert.deepEqual(raceReplay.result,raceWinner.result,'exact receipt replay returns the first committed reply');
  const conflict=await cli(raceWinner.actor,raceWinner.receipt,'!башня пулемёт '+cliCell(plannedCells[0]));
  assert.equal(conflict.result.code,'IDEMPOTENCY_CONFLICT');
  const beforeCancelReplay=worldAt(dbFile);
  const cancel=await cli(raceWinner.actor,'td35-build-race-cancel','!отмена');assert.equal(cancel.result.ok,true,JSON.stringify(cancel));
  const afterCancel=await snapshot(url),cancelledPlayer=afterCancel.players.find(player=>player.id===winnerPlayer);
  assert.deepEqual(cancelledPlayer.resources,raceWallets[winnerPlayer],'cancellation refunds the escrow exactly once');
  assert.equal(cancelledPlayer.task,null);
  const cancelReplay=await cli(raceWinner.actor,cancel.receipt,cancel.command);assert.deepEqual(cancelReplay.result,cancel.result);
  assert.deepEqual(resourcesOf(await snapshot(url))[winnerPlayer],raceWallets[winnerPlayer],'cancellation replay does not refund twice');
  append('concurrent-build-race-replay-conflict-and-refund',{winner:{actor:raceWinner.actor,receipt:raceWinner.receipt,code:raceWinner.result.code},loser:{actor:raceLoser.actor,receipt:raceLoser.receipt,code:raceLoser.result.code,message:raceLoser.result.message},winnerCost,cancelCode:cancel.result.code});
  // Crash a distinct paid build task immediately after its critical receipt commit.
  const crashCell=plannedCells[1],crashActor=actors[1],crashReceipt='td35-crash-build';
  const crashBuild=await cli(crashActor,crashReceipt,'!башня огонь '+cliCell(crashCell));
  assert.equal(crashBuild.result.ok,true,JSON.stringify(crashBuild));
  // 8.3a T3: the kill restores the latest save, so the actors' pause save right after the paid reply writes the receipt and the escrow first.
  const crashWorld=await durable('crash',{resume:false}),crashGameMs=crashWorld.gameMs,crashPlayer=crashWorld.players.find(player=>player.id===players[crashActor]),crashCost=structuredClone(config.catalogs.towers.find(tower=>tower.kind==='fire').cost);
  assert.deepEqual((crashPlayer.task.work??crashPlayer.task).escrow,crashCost);recordAction(crashPlayer.id,'build-tower','fire',1,crashCost,crashReceipt);
  mark('SIGKILL-after-paid-build-receipt-before-task-completion');
  await stop();await sleep(1100);instance=launch();await ready();ws?.terminate();ws=new WebSocket('ws://127.0.0.1:'+p+'/api/stream',{origin:url});ws.on('message',raw=>{try{wsFrame=JSON.parse(String(raw));observeFrame(wsFrame);}catch{}});await once(ws,'open');await waitFor(()=>wsFrame?.type==='snapshot'&&wsFrame.snapshot?.run?.phase==='td-build',5000);
  const restoredWorld=worldAt(dbFile);
  assert.equal(restoredWorld.phase,'td-build');assert.equal(restoredWorld.map.id,sourceMap.id);
  assert.equal(restoredWorld.tdRuntime.scheduleIdentity,scheduleIdentity);assert.deepEqual(restoredWorld.tdRuntime.schedule,sourceSchedule);
  assert.ok(restoredWorld.gameMs<=crashGameMs+1000,'restart never catches up offline game time');
  const restoredResources=resourcesOf(restoredWorld);
  const crashReplay=await cli(crashActor,crashReceipt,crashBuild.command);assert.deepEqual(crashReplay.result,crashBuild.result);
  assert.deepEqual(resourcesOf(await snapshot(url)),restoredResources,'replayed committed build receipt has no duplicate economics after SIGKILL');
  const crashConflict=await cli(crashActor,crashReceipt,'!шипы '+cliCell(plannedCells[2]));assert.equal(crashConflict.result.code,'IDEMPOTENCY_CONFLICT');
  assert.deepEqual(resourcesOf(await snapshot(url)),restoredResources);
  await setActivity([...activeActors],'active','crash-resume');
  mark('restart-and-cost-free-exact-replay-conflict-verified');
  const crashTower=await waitForWorld((s)=>!s.players.find(player=>player.id===players[crashActor]).task&&s.towers.find(tower=>tower.cell.x===crashCell.x&&tower.cell.y===crashCell.y&&tower.kind==='fire'&&tower.constructionRemainingGameMs===null),12000,'replayed crash-paid fire tower completes naturally');
  assert.deepEqual(resourcesOf(crashTower.snapshot)[players[crashActor]],restoredResources[players[crashActor]],'crash-paid construction retains its one committed debit after natural completion');
  assert.equal(crashTower.value.cell.x,crashCell.x);assert.equal(crashTower.value.cell.y,crashCell.y);
  mark('SIGKILL-paid-fire-tower-completed-without-duplicate-debit');
  await waitForWorld(s=>s.run.phase==='td-build',5000,'restored build phase');
  buildSnapshot=await snapshot(url);buildWorld=worldAt(dbFile);
  const buildHero=buildSnapshot.players.find(player=>player.id===players[actors[1]]);
  const origin={x:Math.floor(buildHero.position.x),y:Math.floor(buildHero.position.y)};
  const adjacent=buildSnapshot.map.walkable.find(cell=>Math.abs(cell.x-origin.x)+Math.abs(cell.y-origin.y)===1);
  assert.ok(adjacent,'reachable adjacent TD cell exists');
  const moveBuild=await cli(actors[1],'td35-move-build','!'+cliCell(adjacent));assert.equal(moveBuild.result.ok,true,JSON.stringify(moveBuild));
  await waitForWorld((s,w)=>{const hero=s.players.find(player=>player.id===players[actors[1]]);return hero&&Math.floor(hero.position.x)===adjacent.x&&Math.floor(hero.position.y)===adjacent.y&&!s.players.find(player=>player.id===players[actors[1]]).task;},10000,'TD_BUILD movement completion');
  mark('TD_BUILD-movement-completed');
  const actionCosts=new Map(actors.map(actor=>[players[actor],{coins:0,ore:0,medkits:0}]));
  const actionRefunds=new Map(actors.map(actor=>[players[actor],{coins:0,ore:0,medkits:0}]));
  const addResource=(table,playerId,cost)=>{const current=table.get(playerId);for(const key of ['coins','ore','medkits'])current[key]+=cost[key]??0;};
  // The race debit is paired with the one observed cancellation refund.
  addResource(actionCosts,winnerPlayer,winnerCost);addResource(actionRefunds,winnerPlayer,winnerCost);addResource(actionCosts,players[crashActor],crashCost);
  const buildCellUsed=[firstCell,crashCell,plannedCells[2],plannedCells[3],raceCell];
  const completeBuild=async(actor,kind,cell,receipt)=>{
   const entry=await cli(actor,receipt,kind==='spikes'?'!шипы '+cliCell(cell):kind==='trap'?'!ловушка '+cliCell(cell):'!башня '+(kind==='machinegun'?'пулемёт':kind==='fire'?'огонь':'мороз')+' '+cliCell(cell));
   assert.equal(entry.result.ok,true,JSON.stringify(entry));
   const cost=structuredClone(config.catalogs.towers.find(tower=>tower.kind===kind).cost);
   const world=await durable(receipt),player=world.players.find(row=>row.id===players[actor]);
   assert.ok(player.task&&player.task.tower?.kind===kind,'real command created the requested paid task');
   assert.deepEqual((player.task.work??player.task).escrow,cost,'the command escrow matches the configured tower price');
   recordAction(player.id,'build-tower',kind,1,cost,receipt);addResource(actionCosts,player.id,cost);
   await waitForWorld((s)=>s.towers.some(tower=>tower.cell.x===cell.x&&tower.cell.y===cell.y&&tower.kind===kind&&tower.constructionRemainingGameMs===null),12000,'tower construction '+kind);
   return (await snapshot(url)).towers.find(tower=>tower.cell.x===cell.x&&tower.cell.y===cell.y);
  };
  const upgrade=async(actor,cell,receipt)=>{
   const before=await snapshot(url),tower=before.towers.find(item=>item.cell.x===cell.x&&item.cell.y===cell.y);assert.ok(tower);
   const kind=tower.kind,level=tower.level,cost=structuredClone(config.catalogs.towers.find(item=>item.kind===kind).levels[level-1].upgradeCost);
   const entry=await cli(actor,receipt,'!улучшить '+cliCell(cell));assert.equal(entry.result.ok,true,JSON.stringify(entry));
   const after=await durable(receipt),payer=after.players.find(player=>player.id===players[actor]);
   assert.ok(payer.task&&payer.task.tower?.kind===kind&&payer.task.tower.expectedLevel===level);
   assert.deepEqual((payer.task.work??payer.task).escrow,cost,'upgrade escrow matches configured next-level price');
   recordAction(payer.id,'upgrade-tower',kind,level+1,cost,receipt);addResource(actionCosts,payer.id,cost);
   await waitForWorld((s)=>s.towers.some(item=>item.cell.x===cell.x&&item.cell.y===cell.y&&item.level===level+1&&item.upgradeRemainingGameMs===null),12000,'tower upgrade '+kind);
   return (await snapshot(url)).towers.find(item=>item.cell.x===cell.x&&item.cell.y===cell.y);
  };
  const passiveTower=await completeBuild(actors[0],'machinegun',firstCell,'td35-build-passive-owner');
  const passiveTowerId=passiveTower.id;
  await upgrade(actors[1],firstCell,'td35-upgrade-build-phase');
  const secondCell=plannedCells[2],thirdCell=plannedCells[3];
  await completeBuild(actors[1],'machinegun',secondCell,'td35-build-active-owner-b');
  await completeBuild(actors[2],'machinegun',thirdCell,'td35-build-active-owner-c');
  const passive=await adminActivity(url,'manual-passive',{playerId:players[actors[0]],requestId:'td35-passive-owner'});assert.equal(passive.ok,true,JSON.stringify(passive));activeActors.delete(actors[0]);
  const stillBuild=await snapshot(url);assert.equal(stillBuild.run.phase,'td-build');assert.equal(stillBuild.enemies.length,0);
  const tdStart=worldAt(dbFile);assert.deepEqual(tdStart.map.routes,sourceMap.routes);assert.deepEqual(tdStart.tdRuntime.schedule,sourceSchedule);
  mark('TD_BUILD-towers-complete-passive-owner-set-and-no-spawns');
  // Natural assault starts at the canonical build deadline (config tdBuildGameMs).
  await waitForWorld((s)=>s.run.phase==='td-assault',canonicalConfig.phases.tdBuildGameMs+5000,'natural TD_BUILD to TD_ASSAULT deadline');
  let assault=await snapshot(url),assaultWorld=worldAt(dbFile);
  assert.equal(assault.map.id,sourceMap.id);assert.equal(assault.map.fingerprint,sourceMap.fingerprint);
  assert.equal(assaultWorld.phaseStartedGameMs,buildWorld.phaseDueGameMs);
  assert.deepEqual(assaultWorld.tdRuntime.schedule,sourceSchedule);assert.equal(assaultWorld.tdRuntime.scheduleIdentity,scheduleIdentity);
  assert.ok(assaultWorld.enemySchedule.length===sourceSchedule.length);
  mark('TD_ASSAULT-started-naturally-with-stable-layout-and-schedule');
  const assaultHero=assault.players.find(player=>player.id===players[actors[2]]),assaultOrigin={x:Math.floor(assaultHero.position.x),y:Math.floor(assaultHero.position.y)};
  const assaultAdjacent=assault.map.walkable.find(cell=>Math.abs(cell.x-assaultOrigin.x)+Math.abs(cell.y-assaultOrigin.y)===1);
  assert.ok(assaultAdjacent);
  const assaultMove=await cli(actors[2],'td35-move-assault','!'+cliCell(assaultAdjacent));assert.equal(assaultMove.result.ok,true,JSON.stringify(assaultMove));
  await waitForWorld((s,w)=>{const hero=s.players.find(player=>player.id===players[actors[2]]);return hero&&Math.floor(hero.position.x)===assaultAdjacent.x&&Math.floor(hero.position.y)===assaultAdjacent.y&&!s.players.find(player=>player.id===players[actors[2]]).task;},10000,'TD_ASSAULT movement completion');
  mark('TD_ASSAULT-movement-completed');
  const liveBeforeAssaultBuild=await durable('assault-cells');
  const liveEnemyCells=liveBeforeAssaultBuild.enemies.map(enemy=>({x:Math.floor(enemy.position.x),y:Math.floor(enemy.position.y)}));
  const liveTowerCells=liveBeforeAssaultBuild.towers.map(tower=>tower.cell);
  const reservedCells=liveBeforeAssaultBuild.reservations.map(reservation=>reservation.cell).filter(Boolean);
  const occupiedNow=[...buildCellUsed,...liveEnemyCells,...liveTowerCells,...reservedCells];
  const assaultCandidates=nearestCells(routeId,occupiedNow);
  const assaultCell=assaultCandidates[0];assert.ok(assaultCell,'a route-near unoccupied TD build cell remains available');
  const assaultCellKey=assaultCell.x+','+assaultCell.y;
  assert.ok(!liveBeforeAssaultBuild.towers.some(tower=>tower.cell.x===assaultCell.x&&tower.cell.y===assaultCell.y),'assault build candidate is free of towers in the authoritative read');
  assert.ok(!liveEnemyCells.some(cell=>cell.x===assaultCell.x&&cell.y===assaultCell.y),'assault build candidate is free of enemies in the authoritative read');
  assert.ok(!reservedCells.some(cell=>cell.x===assaultCell.x&&cell.y===assaultCell.y),'assault build candidate is free of reservations in the authoritative read');
  assert.ok(!buildCellUsed.some(cell=>cell.x+','+cell.y===assaultCellKey),'assault build candidate differs from every earlier construction cell');
  const assaultTower=await completeBuild(actors[1],'fire',assaultCell,'td35-build-assault-phase');
  buildCellUsed.push(assaultCell);
  await upgrade(actors[2],assaultCell,'td35-upgrade-assault-phase');
  mark('TD_ASSAULT-build-and-upgrade-completed');
  // Capture the original source handoff at its successful commit before polling any later public world.
  const t0Deadline=Date.now()+360000;while(!existsSync(t0ReceiptPath)){hardDeadline();assert.ok(Date.now()<t0Deadline,'timed out waiting for the original production source T0 commit receipt');assert.equal(existsSync(t0ErrorPath),false,'the original source T0 observer reported a capture error');await sleep(100);}
  assert.equal(existsSync(t0ErrorPath),false,'the original source T0 observer reported no capture error');
  const t0Receipt=JSON.parse(readFileSync(t0ReceiptPath,'utf8')),sourceT0=t0Receipt.world,activeAtHandoff=sourceT0.difficulty.active;
  for(const actor of actors.slice(1)){const passiveCommand=await adminActivity(url,'manual-passive',{playerId:players[actor],requestId:'td35-final-passive-'+actor});assert.equal(passiveCommand.ok,true,JSON.stringify(passiveCommand));}
  const observedState=await waitFor(async()=>{
   const http=await snapshot(url),coherent=worldRevisionAt(dbFile),world=coherent.world;
   if(http.run.id!==world.runId||http.run.waveId!==world.waveId||http.run.phase!==world.phase||http.run.phaseId!==world.phaseId||http.map.id!==world.map.id)return null;
   const sourceRows=world.recentWaves.filter(row=>row.waveId===t0Receipt.waveId);
   if(sourceRows.length>1)return null;
   const pausedNoActive=http.paused&&http.pauseReasons.includes('no-active-players')&&http.players.every(player=>player.activity==='manual-passive')&&world.players.every(player=>player.manualPassive);
   if(sourceRows.length===1&&pausedNoActive)return {kind:'closed',http,coherent};
   if(sourceRows.length===0&&http.run.phase==='hero-defense'&&http.run.id===t0Receipt.runId&&http.run.waveId===t0Receipt.waveId&&http.run.phaseId===sourceT0.phaseId&&http.run.tdOutcome?.transitionId===t0Receipt.handoffEventId&&pausedNoActive)return {kind:'live',http,coherent};
   return null;
  },60000);
  // Schema 5 (8.3a, T1): no reward ledger. The source outcome is its recentWaves row; the handoff is the committed T0 world's
  // tdOutcome with its transferred HD enemies; TD shares are the wave's stats.rewards and the wallets.
  const laterHttpSnapshot=observedState.http,{revision:laterDbRevision,world:finalWorld}=observedState.coherent;
  const sourceOutcomeRows=finalWorld.recentWaves.filter(row=>row.waveId===t0Receipt.waveId);
  assert.equal(sourceOutcomeRows.length,observedState.kind==='closed'?1:0,'the actual source pair is either still pending HD or has one saved recentWaves row');
  const sourceRunOutcome=sourceOutcomeRows[0]??null;
  const laterLiveWebSocketSnapshot=laterHttpSnapshot.run.tdOutcome&&wsFrame?.snapshot?.run?.tdOutcome?.transitionId===laterHttpSnapshot.run.tdOutcome.transitionId?structuredClone(wsFrame.snapshot):null;
  assert.equal(t0Receipt.database,dbFile);assert.ok(Number.isSafeInteger(t0Receipt.revision)&&t0Receipt.revision>0);assert.equal(t0Receipt.observerSha256,sha256(readFileSync(observerPath)),'the T0 receipt records the exact preloaded observer source');
  assert.ok(laterDbRevision>=t0Receipt.revision,'the later coherent SQLite read is at or after the observed source T0 commit');assert.equal(t0Receipt.runId,startingWorld.runId);assert.equal(t0Receipt.waveId,startingWorld.waveId);assert.equal(t0Receipt.handoffEventId,sourceT0.tdOutcome.transitionId);assert.equal(sourceT0.tdOutcome.pendingHDResolution,true);assert.equal(sourceT0.map.kind,'outpost');assert.equal(sourceT0.map.id,homeId);assert.equal(sourceT0.map.id,sourceT0.tdOutcome.destinationMapId);assert.equal(sourceT0.tdOutcome.sourceMapId,sourceMap.id);assert.equal(sourceT0.gameMs,sourceT0.phaseStartedGameMs);
  assert.equal(sourceT0.tdRuntime,undefined);assert.equal(sourceT0.tdBaseline,undefined);assert.deepEqual(sourceT0.towers,[]);assert.deepEqual(sourceT0.reservations,[]);assert.deepEqual(sourceT0.enemySchedule,[]);assert.equal(sourceT0.enemies.length+sourceT0.leaks.length,sourceT0.tdOutcome.transferred,'the HD arrival queue holds exactly the leaked enemies');assert.ok(sourceT0.players.every(player=>player.task===null),'the committed original T0 handoff clears TD tasks and reservations');
  const handoff=sourceT0.tdOutcome,survivors=[...sourceT0.enemies,...sourceT0.leaks],transitionId=t0Receipt.handoffEventId;
  assert.equal(handoff.transitionId,transitionId);assert.equal(handoff.sourceMapId,sourceMap.id);assert.equal(handoff.destinationMapId,homeId);assert.equal(handoff.total,sourceSchedule.length);assert.equal(handoff.killed+handoff.leaked+handoff.adminResolved,sourceSchedule.length,'every original scheduled identity ended');
  if(sourceRunOutcome){
   assert.ok(['victory','defeat'].includes(sourceRunOutcome.outcome));assert.equal(sourceRunOutcome.wave,sourceT0.wave);assert.notEqual(finalWorld.waveId,t0Receipt.waveId,'the closed source moved the world to its destination wave');
   assert.ok(['preparation','td-build','td-assault','hero-defense'].includes(finalWorld.phase));if(finalWorld.phase==='preparation')assert.equal(finalWorld.map.id,homeId);else if(finalWorld.phase==='td-build'||finalWorld.phase==='td-assault')assert.equal(finalWorld.map.kind,'td');
  }else assert.equal(observedState.kind,'live','without a saved closure the coherent actual world remains on the original live source handoff');
  assert.equal(sourceT0.tdOutcome.adminResolved,0);
  const immutableEnemy=enemy=>({id:enemy.id,kind:enemy.kind,maxHp:enemy.maxHp,damage:enemy.damage,speedCellsPerGameSecond:enemy.speedCellsPerGameSecond,attackIntervalGameMs:enemy.attackIntervalGameMs,attackRangeCells:enemy.attackRangeCells,resistances:enemy.resistances});
  const survivorIds=new Set(survivors.map(enemy=>enemy.id)),sourceHdKilled=sourceRunOutcome?sourceRunOutcome.stats.hdKilled:finalWorld.stats.hdKilled;
  const actualSourceHits=new Map([...sourceHandoffHitEvents.values(),...finalWorld.events].filter(event=>event.kind==='hit'&&event.mapId===sourceT0.map.id&&event.phaseId===sourceT0.phaseId&&event.gameMs>sourceT0.gameMs&&survivorIds.has(event.sourceId)).map(event=>[event.id,event]));
  const sourceHits=[...actualSourceHits.values()],wallHits=sourceHits.filter(event=>sourceT0.walls.some(wall=>wall.id===event.targetId)),coreHits=sourceHits.filter(event=>event.targetId===sourceT0.core.id),sourceEventWindowComplete=finalWorld.events.length<200||finalWorld.events[0]?.gameMs<=sourceT0.gameMs;
  assert.equal(finalWorld.hdKillEventIds,undefined,'8.3b V1: HD kills are counted in the world statistics only');
  if(sourceRunOutcome){
   assert.ok(sourceHdKilled<=survivors.length,'the closed source counts no more HD kills than transferred enemies');if(sourceRunOutcome.outcome==='victory')assert.equal(sourceHdKilled,survivors.length,'natural victory kills every transferred enemy');
  }else{
   const liveIds=[...finalWorld.enemies,...finalWorld.leaks].map(enemy=>enemy.id);assert.ok(liveIds.every(id=>survivorIds.has(id)));assert.equal(liveIds.length+sourceHdKilled,survivorIds.size,'the live source HD world (field and batch queue) and its HD kills cover every original transferred enemy');assert.equal(finalWorld.stats.hdKilled,sourceHdKilled);
   assert.equal(laterHttpSnapshot.run.id,t0Receipt.runId);assert.equal(laterHttpSnapshot.run.waveId,t0Receipt.waveId);assert.equal(laterHttpSnapshot.run.phase,'hero-defense');assert.equal(laterHttpSnapshot.run.phaseId,sourceT0.phaseId);assert.equal(laterHttpSnapshot.run.tdOutcome.transitionId,t0Receipt.handoffEventId);assert.equal(laterHttpSnapshot.paused,true);assert.ok(laterHttpSnapshot.pauseReasons.includes('no-active-players'));assert.ok(laterHttpSnapshot.players.every(player=>player.activity==='manual-passive'));assert.ok(finalWorld.players.every(player=>player.manualPassive));
   assert.ok(sourceHandoffWsFirst&&sourceHandoffWsLast,'the pending source handoff produced actual same-source WebSocket observations');assert.equal(sourceHandoffWsLast.run.tdOutcome.transitionId,t0Receipt.handoffEventId);
   assert.ok(sourceEventWindowComplete,'the live original source event window retains the T0 boundary or has not reached capacity');
   for(const survivor of survivors){const live=finalWorld.enemies.find(enemy=>enemy.id===survivor.id);if(live){assert.ok(live.hp>0&&live.hp<=survivor.hp,'live original transferred enemy HP stays positive and below its exact T0 ceiling');assert.deepEqual(immutableEnemy(live),immutableEnemy(survivor),'live original transferred enemy keeps its exact T0 immutable combat attributes');}}
   assert.equal(wallHpSum(finalWorld),wallHpSum(sourceT0)-wallHits.reduce((total,event)=>total+event.amount,0),'live source wall HP equals its exact T0 HP minus every retained post-handoff hit from a transferred survivor');assert.equal(finalWorld.core.hp,sourceT0.core.hp-coreHits.reduce((total,event)=>total+event.amount,0),'live source core HP equals its exact T0 HP minus every retained post-handoff hit from a transferred survivor');assert.ok(wallHpSum(finalWorld)>0&&wallHpSum(finalWorld)<=wallHpSum(sourceT0));assert.ok(finalWorld.core.hp>0&&finalWorld.core.hp<=sourceT0.core.hp);
  }
  assert.equal(sourceT0.tdOutcome.transferred,survivors.length);assert.equal(sourceT0.tdOutcome.empty,survivors.length===0);
  if(sourceRunOutcome&&survivors.length===0){assert.equal(sourceRunOutcome.outcome,'victory');assert.equal(sourceRunOutcome.stats.hdKilled,0);}
  if(sourceRunOutcome){assert.equal(sourceRunOutcome.stats.tdKilled,sourceT0.stats.tdKilled);assert.equal(sourceRunOutcome.stats.tdLeaked,sourceT0.stats.tdLeaked);assert.equal(sourceRunOutcome.stats.adminResolved,sourceT0.stats.adminResolved);assert.equal(sourceRunOutcome.stats.teamReserve,sourceT0.teamReserve);assert.equal(sourceRunOutcome.stats.tdKilled+sourceRunOutcome.stats.tdLeaked+sourceRunOutcome.stats.adminResolved,sourceSchedule.length);}
  else {assert.equal(finalWorld.runId,t0Receipt.runId);assert.equal(finalWorld.waveId,t0Receipt.waveId);assert.equal(finalWorld.phase,'hero-defense');assert.equal(finalWorld.tdOutcome.transitionId,t0Receipt.handoffEventId);assert.equal(finalWorld.stats.tdKilled,sourceT0.stats.tdKilled);assert.equal(finalWorld.stats.tdLeaked,sourceT0.stats.tdLeaked);assert.equal(finalWorld.stats.adminResolved,sourceT0.stats.adminResolved);}
  assert.deepEqual(sourceT0.map,{...homeMap,kind:'outpost'});const hullShape=wall=>({id:wall.id,mapId:wall.mapId,cell:wall.cell,maxHp:wall.maxHp});assert.deepEqual(sourceT0.walls.map(hullShape),startingWorld.walls.map(hullShape));assert.equal(sourceT0.core.id,startingWorld.core.id);assert.equal(sourceT0.core.mapId,startingWorld.core.mapId);assert.deepEqual(sourceT0.core.cell,startingWorld.core.cell);assert.equal(sourceT0.core.maxHp,startingWorld.core.maxHp);assert.deepEqual(sourceT0.forts,startingWorld.forts);
  assert.equal(sourceT0.map.id,homeId);assert.ok(wallHpSum(sourceT0)>0&&sourceT0.walls.every(wall=>wall.hp>=0&&wall.hp<=wall.maxHp));assert.ok(sourceT0.core.hp>0&&sourceT0.core.hp<=sourceT0.core.maxHp);assert.equal(sourceT0.tdRuntime,undefined);assert.equal(sourceT0.tdBaseline,undefined);assert.deepEqual(sourceT0.towers,[]);assert.deepEqual(sourceT0.reservations,[]);assert.deepEqual(sourceT0.enemySchedule,[]);assert.equal(sourceT0.enemies.length+sourceT0.leaks.length,sourceT0.tdOutcome.transferred,'the HD arrival queue holds exactly the leaked enemies');assert.ok(sourceT0.players.every(player=>player.task===null));
  const laterLiveWebSocketMatchesState=!!laterLiveWebSocketSnapshot&&laterLiveWebSocketSnapshot.run.id===laterHttpSnapshot.run.id&&laterLiveWebSocketSnapshot.run.waveId===laterHttpSnapshot.run.waveId&&laterLiveWebSocketSnapshot.run.phaseId===laterHttpSnapshot.run.phaseId&&laterLiveWebSocketSnapshot.run.phase===laterHttpSnapshot.run.phase&&laterLiveWebSocketSnapshot.map.id===laterHttpSnapshot.map.id;
  if(laterLiveWebSocketSnapshot)assert.ok(laterLiveWebSocketMatchesState,'the separately recorded actual WebSocket frame matches the HTTP run/wave/phase/map tuple');
  if(observedState.kind==='live')assert.ok(laterLiveWebSocketSnapshot&&laterLiveWebSocketMatchesState&&laterHttpSnapshot.run.tdOutcome?.transitionId===t0Receipt.handoffEventId,'the actual pending-source WebSocket frame matches the same HTTP/SQLite T0 tuple');
  const rewardOf=(stats,playerId)=>stats.rewards[playerId]??0,shares=new Map(actors.map(actor=>[players[actor],rewardOf(sourceT0.stats,players[actor])-rewardOf(startingWorld.stats,players[actor])]));
  assert.ok(Object.keys(sourceT0.stats.rewards).every(playerId=>shares.has(playerId)),'every TD share belongs to one of this clean fixture session actors');
  assert.equal(shares.get(players[actors[0]]),0,'passive player never receives original source-wave event-time TD reward');
  assert.ok(sourceT0.stats.tdKilled>0,'the original production session records at least one real kill');
  const costs=actionCosts,refunds=actionRefunds,startingById=new Map(Object.entries(startingResources));
  for(const player of sourceT0.players){const old=startingById.get(player.id),paid=costs.get(player.id),refunded=refunds.get(player.id),share=shares.get(player.id)??0;assert.ok(old&&paid&&refunded,'the original T0 contains every fixture actor and its exact action accounting');assert.equal(player.resources.coins,old.coins-paid.coins+refunded.coins+share,'pre-reset original T0 coins reconcile from exact CLI costs/refunds and only its source-wave TD shares');assert.equal(player.resources.ore,old.ore-paid.ore+refunded.ore,'pre-reset original T0 ore reconciles from exact CLI costs/refunds');assert.equal(player.resources.medkits,old.medkits-paid.medkits+refunded.medkits,'pre-reset original T0 medkits reconcile from exact CLI costs/refunds');}
  assert.ok([...outputs.shots].includes(passiveTowerId),'the completed passive owner tower fired in real assault');
  assert.ok([...shares.values()].some(value=>value>0),'event-time active players receive a real kill share');
  const reset=sourceRunOutcome?.outcome==='defeat',walletShares=reset?new Map(actors.map(actor=>[players[actor],rewardOf(finalWorld.stats,players[actor])])):shares;
  for(const player of finalWorld.players){
   const old=startingById.get(player.id),paid=costs.get(player.id),refunded=refunds.get(player.id),share=walletShares.get(player.id)??0,base=reset?config.starter:old;
   assert.equal(player.resources.coins,base.coins-(reset?0:paid.coins)+(reset?0:refunded.coins)+share,reset?'post-defeat starter coins plus only subsequent eligible TD shares equal the actual wallet':'coins reconcile from all fixture TD shares and exact retained CLI costs/refunds');
   assert.equal(player.resources.ore,base.ore-(reset?0:paid.ore)+(reset?0:refunded.ore),reset?'post-defeat starter ore equals the actual wallet':'ore reconciles from CLI construction/upgrade costs and exact refunds');
   assert.equal(player.resources.medkits,base.medkits-(reset?0:paid.medkits)+(reset?0:refunded.medkits),reset?'post-defeat starter medkits equal the actual wallet':'medkits reconcile from exact CLI costs/refunds');
  }
  const tdShareTotal=[...shares.values()].reduce((sum,value)=>sum+value,0);
  // MINOR-3 (8.3b V1): the kill pool is conserved in the world — every source-wave TD share plus the team reserve change equals the
  // configured reward of every killed scheduled enemy (each identity that did not transfer as a leak).
  const killedEntries=sourceSchedule.filter(entry=>!survivorIds.has(entry.id));assert.equal(handoff.leaked,survivors.length,'every leaked identity transferred');assert.equal(killedEntries.length,handoff.killed);
  assert.equal(tdShareTotal+sourceT0.teamReserve-startingWorld.teamReserve,killedEntries.reduce((sum,entry)=>sum+config.combat.enemies.find(x=>x.kind===entry.kind).reward,0),'MINOR-3: the shares plus the reserve change equal the rewards of the killed enemies');
  const sourceWaveStats=sourceRunOutcome?.stats??finalWorld.stats;
  for(const [playerId,amount] of shares)assert.equal(rewardOf(sourceWaveStats,playerId)-rewardOf(startingWorld.stats,playerId),amount,'original source-wave reward statistics equal its T0 TD shares');
  if(sourceRunOutcome)assert.equal(sourceRunOutcome.stats.tdKilled+sourceRunOutcome.stats.tdLeaked+sourceRunOutcome.stats.adminResolved,sourceSchedule.length);
  else assert.equal(finalWorld.stats.tdKilled+finalWorld.stats.tdLeaked+finalWorld.stats.adminResolved,sourceSchedule.length);
  assert.ok(finalWorld.players.every(player=>player.manualPassive),'all actors remain manually passive in the actual post-T0 world');
  await stop();mark('original-source-terminal-world-wallet-stat-and-cleanup-reconciled');
  const walletsBeforeRestart=resourcesOf(finalWorld),gameMsBeforeRestart=finalWorld.gameMs,t0ReceiptSha256=sha256(readFileSync(t0ReceiptPath));
  await sleep(1100);instance=launch();await ready();
  const restarted=await snapshot(url),restartedWorld=worldAt(dbFile);
  assert.equal(restarted.run.id,finalWorld.runId);assert.equal(restarted.run.waveId,finalWorld.waveId);assert.equal(restarted.run.phase,finalWorld.phase);assert.equal(restarted.run.phaseId,finalWorld.phaseId);assert.equal(restarted.map.id,finalWorld.map.id);
  if(observedState.kind==='live')assert.equal(restarted.run.tdOutcome.transitionId,transitionId,'restart preserves the pending original source handoff');
  assert.deepEqual(resourcesOf(restartedWorld),walletsBeforeRestart);
  assert.ok(restartedWorld.gameMs<=gameMsBeforeRestart+1000,'restart does not catch up offline game time');
  const sourceOutcomeAfterRestart=restartedWorld.recentWaves.filter(row=>row.waveId===t0Receipt.waveId);
  assert.equal(sourceOutcomeAfterRestart.length,sourceOutcomeRows.length,'restart preserves the original source pair pending/closed state');
  if(sourceRunOutcome)assert.deepEqual(sourceOutcomeAfterRestart[0],sourceRunOutcome,'the saved original source-pair recentWaves row is unchanged after restart');
  else assert.equal(restarted.run.tdOutcome.transitionId,transitionId,'the original source-pair outcome remains pending after restart');
  assert.equal(sha256(readFileSync(t0ReceiptPath)),t0ReceiptSha256,'the one-shot original T0 observer receipt was not overwritten by process restart');assert.equal(existsSync(t0ErrorPath),false);
  const replayAfterRestart=await cli(raceWinner.actor,raceWinner.receipt,raceWinner.command);assert.deepEqual(replayAfterRestart.result,raceWinner.result);
  const cancelAfterRestart=await cli(raceWinner.actor,cancel.receipt,cancel.command);assert.deepEqual(cancelAfterRestart.result,cancel.result);
  assert.deepEqual(resourcesOf(worldAt(dbFile)),walletsBeforeRestart);
  const renderer=await fetch(url+'/main.js',{signal:AbortSignal.timeout(5000)}),rendererBytes=Buffer.from(await renderer.arrayBuffer()),rendererSha256=sha256(rendererBytes);
  assert.equal(renderer.status,200);assert.equal(rendererSha256,sha256(readFileSync(join(dist,'public','main.js'))),'served renderer matches the isolated compiled asset');
  assert.equal(sha256(readFileSync(join(dist,'main.js'))),backendSha256);
  const finalReport={
   result:'passed',test:'ticket 3.5 production session',elapsedWallMs:elapsed(),startedAt:new Date(startedAt).toISOString(),
   configuration:{canonicalSha256:sha256(readFileSync(join(root,'config','game.json')),),sessionSha256:configSha256,permittedDiff,tdBuildGameMs:config.phases.tdBuildGameMs,starter:{coins:config.starter.coins,ore:config.starter.ore}},
   limits:{sessionWallMs:600000,actualElapsedWallMs:elapsed(),readOnlySQLite:true,syntheticDiscordAccess:true,realDiscord:false,visualBrowserWitness:'pending; this session provides HTTP and WebSocket only'},
   actors:Object.fromEntries(actors.map(actor=>[actor,{playerId:players[actor],displayName:finalWorld.players.find(player=>player.id===players[actor]).name,activity:'manual-passive'}])),activityPolicy:{activeAtHandoff,sourceHandoffState:observedState.kind==='live'?'original source handoff paused for no-active-players':'original source handoff closed naturally before later-state observation',finalState:'all three actors manually passive'},concurrency:concurrencyOverlap,
   commands,milestones,httpMilestones,websocketMilestones:frameMilestones,
   map:{id:sourceMap.id,seed:sourceMap.seed,generatorVersion:sourceMap.generatorVersion,fingerprint:sourceMap.fingerprint,routes:sourceMap.routes.map(route=>({id:route.id,spawn:route.spawn,finish:route.finish,cells:route.cells})),buildable:sourceMap.buildable.length},
    schedule:{identity:scheduleIdentity,entries:sourceSchedule},
    originalSourceLifecycle:{t0:{database:t0Receipt.database,revision:t0Receipt.revision,gameMs:t0Receipt.gameMs,runId:t0Receipt.runId,waveId:t0Receipt.waveId,mapId:sourceT0.map.id,phaseId:sourceT0.phaseId,handoffEventId:t0Receipt.handoffEventId,observerSha256:t0Receipt.observerSha256,observerSourceSha256:sha256(readFileSync(observerPath)),receiptPath:t0ReceiptPath,websocket:{snapshotsReceived:sourceHandoffWsCount,first:sourceHandoffWsFirst,last:sourceHandoffWsLast}},outcome:sourceRunOutcome},
    postT0Observation:{source:'separate actual HTTP snapshot and coherent read-only SQLite sample after the source T0; no synthetic or cross-wave tuple',kind:observedState.kind,http:{snapshot:laterHttpSnapshot,paused:laterHttpSnapshot.paused,pauseReasons:laterHttpSnapshot.pauseReasons},websocket:{sameTupleObserved:!!laterLiveWebSocketMatchesState,snapshot:laterLiveWebSocketSnapshot},sqlite:{revision:laterDbRevision,runId:finalWorld.runId,waveId:finalWorld.waveId,phase:finalWorld.phase,phaseId:finalWorld.phaseId,mapId:finalWorld.map.id,tdOutcomeTransitionId:finalWorld.tdOutcome?.transitionId}},
   configurationSha256:configSha256,backendSha256,servedRendererSha256:rendererSha256,
    economy:{startingResources,paidActions:economyActions,costs:Object.fromEntries(costs),refunds:Object.fromEntries(refunds),sourceWaveTdShares:Object.fromEntries(shares),sourceT0TeamReserve:sourceT0.teamReserve,finalTeamReserve:finalWorld.teamReserve,finalResources:resourcesOf(finalWorld),sourceWaveTdShareTotal:tdShareTotal},
   passiveTower:{id:passiveTowerId,kind:passiveTower.kind,ownerId:passiveTower.ownerId,fired:outputs.shots.has(passiveTowerId),ownerShare:shares.get(passiveTower.ownerId)??0},
    handoff:{transitionId,sourceMapId:handoff.sourceMapId,destinationMapId:handoff.destinationMapId,total:handoff.total,killed:sourceT0.tdOutcome.killed,leaked:sourceT0.tdOutcome.leaked,adminResolved:sourceT0.tdOutcome.adminResolved,survivors:survivors.map(enemy=>({id:enemy.id,hp:enemy.hp})),empty:survivors.length===0,closedOutcomeResult:sourceRunOutcome?.outcome??null,postT0RunId:laterHttpSnapshot.run.id,postT0WaveId:laterHttpSnapshot.run.waveId,cleanup:{towers:sourceT0.towers.length,tasks:sourceT0.players.filter(player=>player.task).length,reservations:sourceT0.reservations.length,liveRuntime:!!sourceT0.tdRuntime}},
   crashRecovery:{gameMsBefore:crashGameMs,gameMsAfter:restoredWorld.gameMs,receipt:crashReceipt,replayExact:true,conflictRejected:crashConflict.result.code==='IDEMPOTENCY_CONFLICT'},
    restart:{postT0RunId:restarted.run.id,postT0WaveId:restarted.run.waveId,postT0Phase:restarted.run.phase,pendingSourceHandoffTransitionId:observedState.kind==='live'?restarted.run.tdOutcome.transitionId:null,originalSourceOutcomeUnchanged:!!sourceRunOutcome,gameMsBefore:gameMsBeforeRestart,gameMsAfter:restartedWorld.gameMs,resourcesUnchanged:true,replayedSettlement:false},
   claims:{productionEntry:true,trustedCLI:true,http:true,websocket:true,sqliteReadOnly:true,syntheticOnly:true,realDiscord:false,linuxService:false,fullProductAcceptance:false,visualAppearance:'pending'}
  };
  outputs.report=finalReport;append('PASS-natural-TD-session-complete',{transitionId,total:sourceSchedule.length,killed:finalReport.handoff.killed,leaked:finalReport.handoff.leaked,tdShareTotal,rendererSha256});
  writeFileSync(reportPath,JSON.stringify(finalReport,null,2)+'\n');
  append('report-written',{path:'session/session-report.json',result:'passed'});
  console.log('TD_SESSION_EVIDENCE='+reportPath);
 }catch(error){
  const failure={result:'failed',stage,elapsedWallMs:elapsed(),startedAt:new Date(startedAt).toISOString(),milestones,commands,httpMilestones,websocketMilestones:frameMilestones,fixturePreserved:true,backendSha256:existsSafe(()=>sha256(readFileSync(join(dist,'main.js')))),configurationSha256:existsSafe(()=>sha256(readFileSync(configPath))),boundedProcessLog:instance?.log()??null,error:{name:error?.name,message:safeText(error?.message??error),stack:safeText(error?.stack??'').slice(0,5000)}};
  writeFileSync(reportPath,JSON.stringify(failure,null,2)+'\n');
  append('FAIL-fixture-preserved',{stage,message:safeText(error?.message??error)});
  console.log('TD_SESSION_EVIDENCE='+reportPath);
  throw error;
 }finally{ws?.close();await stop();}
});
function existsSafe(fn){try{return fn();}catch{return null;}}
