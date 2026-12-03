import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {cpSync,existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {WebSocket} from 'ws';
import {fixture,environment,waitFor,root,moduleAt,commitWorld} from '../helpers.mjs';
import {port,adminActivity,adminTeleport,standForStructureCommand} from './production-harness.mjs';
const {wallNearCore}=await moduleAt('src/domain/home-defense.ts');
const FORT_SLOTS=[{x:20,y:12},{x:20,y:14},{x:22,y:12},{x:22,y:14},{x:24,y:13}];
/* run25 H4: the survivor breaches the wall segment on its own approach (cheapest breach), so watch the most damaged segment; fall back to the core-row segment while none is damaged. */
const damagedSegment=w=>w.walls.filter(s=>s.hp<s.maxHp).sort((a,b)=>a.hp-b.hp||a.cell.y-b.cell.y)[0]??wallNearCore(w);

const snapshot=async url=>(await fetch(url+'/api/snapshot',{signal:AbortSignal.timeout(5000)})).json();
const {formatCoordinate}=await moduleAt('src/shared/coordinates.ts');
const {SQLiteStore}=await moduleAt('src/infrastructure/sqlite-store.ts');
const {createEngine,gameplayDomains}=await moduleAt('tests/foundation-exports.ts');
const {loadGameConfig}=await moduleAt('src/domain/config.ts');
const worldAt=file=>{const db=new DatabaseSync(file,{readOnly:true});try{return JSON.parse(db.prepare('SELECT json FROM world WHERE id=1').get().json);}finally{db.close();}};
const command=(file,actor,receipt,value)=>new Promise((resolve,reject)=>{
 const child=spawn(process.execPath,['scripts/simulate.mjs','--config-env='+file,'--actor='+actor,'--receipt='+receipt,'--command='+value],{cwd:root,windowsHide:true}),chunks=[];
 child.stdout.on('data',data=>chunks.push(data));child.stderr.on('data',data=>chunks.push(data));child.once('error',reject);child.once('close',code=>{const line=Buffer.concat(chunks).toString('utf8').split(/\r?\n/u)[0];try{const result=JSON.parse(line);if(code!==0)reject(new Error('simulator exit '+code+': '+line));else resolve(result);}catch(error){reject(new Error('invalid simulator response: '+line));}});
});

async function seedPreparation(file,gamePath){
 const config=loadGameConfig(JSON.parse(readFileSync(gamePath,'utf8'))),store=new SQLiteStore(file),now=Date.now(),engine=await createEngine({store,config,clock:{wallNow:()=>now,monotonicNow:()=>0},testMode:true,domains:gameplayDomains()});
 try{const loaded=store.load(),world=structuredClone(loaded.checkpoint.world);assert.equal(world.phase,'preparation');world.teamReserve=7;world.stats.teamReserve=7;world.remainderCursor=19;world.stats.hdKilled=5;commitWorld(store,world,{expectedRevision:loaded.checkpoint.revision});store.save('stage');}finally{await engine.close();}
}

test('ticket 4.1 natural hero kill is durably covered and survives reload without changing reserve or cursor',{timeout:120000},async()=>{
 const dir=fixture(),dist=join(dir,'isolated','dist');mkdirSync(dist,{recursive:true});cpSync(join(root,'dist'),dist,{recursive:true});
 const gamePath=join(dist,'config','game.json'),raw=JSON.parse(readFileSync(gamePath,'utf8'));raw.phases.preparationGameMs=6000;raw.phases.tdBuildGameMs=10000;Object.assign(raw.difficulty,{baseBudget:1,waveGrowth:0,playerGrowth:0,powerMin:1,powerMax:1,minWaveIncrease:0,mixVarietyGrowth:0,enemyHpGrowth:0,enemyDamageGrowth:0,enemySpeedGrowth:0});raw.combat.spawnIntervalGameMs=50;
 for(const enemy of raw.combat.enemies){enemy.threatCost=1;enemy.hp=1000;enemy.speed=3;enemy.damage=1;enemy.ballisticResistance=0;}raw.catalogs.weapons.find(weapon=>weapon.kind==='pistol').damage=2000;raw.catalogs.weapons.find(weapon=>weapon.kind==='pistol').range=100;raw.roles.defensePursuit=100;raw.roles.attackPursuit=100;raw.roles.attackAcquire=100;
 writeFileSync(gamePath,JSON.stringify(raw,null,2)+'\n');const p=await port(),file=environment(dir,p),url='http://127.0.0.1:'+p,dbFile=join(dir,'world.sqlite'),access=join(dir,'synthetic-access.json');writeFileSync(access,'{"allowedUserIds":[]}\n');await seedPreparation(dbFile,gamePath);
 const observerPath=join(root,'tests','helpers','t0-commit-observer.mjs'),observerUrl=pathToFileURL(observerPath).href,observerSha256=createHash('sha256').update(readFileSync(observerPath)).digest('hex'),t0ReceiptPath=join(dir,'source-t0.json'),t0ReceiptErrorPath=join(dir,'source-t0.error');
 let instance;const launch=()=>{const child=spawn(process.execPath,['--import='+observerUrl,join(dist,'main.js'),'--config-env='+file,'--discord-access-file='+access,'--discord-register-timeout-ms=60000','--trusted-simulator'],{cwd:root,windowsHide:true,env:{...process.env,FD_T0_RECEIPT_OUT:t0ReceiptPath,FD_T0_DB_FILE:dbFile,FD_T0_RECEIPT_ERROR:t0ReceiptErrorPath,DISCORD_TOKEN:'',ADMIN_TOKEN:''}});let log='';child.stdout.on('data',data=>log+=data);child.stderr.on('data',data=>log+=data);return {child,log:()=>log};};const stop=async()=>{if(instance&&instance.child.exitCode===null&&instance.child.signalCode===null){instance.child.kill('SIGKILL');await once(instance.child,'exit');}};const ready=async()=>await waitFor(async()=>{if(instance.child.exitCode!==null||instance.child.signalCode!==null)throw new Error('production process exited: '+instance.log().slice(-2500));return (await (await fetch(url+'/api/health')).json()).ready;},45000);
 try{
  instance=launch();await ready();assert.equal((await snapshot(url)).run.phase,'preparation');const joined=await command(file,'hd41-kill-owner','hd41-kill-join','!старт');assert.equal(joined.ok,true,JSON.stringify(joined));const role=await command(file,'hd41-kill-owner','hd41-kill-role','!атака');assert.equal(role.ok,true,JSON.stringify(role));const weapon=await command(file,'hd41-kill-owner','hd41-kill-weapon','!оружие пистолет');assert.equal(weapon.ok,true,JSON.stringify(weapon));const configured=await snapshot(url);assert.equal(configured.players[0].role,'attack');assert.equal(configured.players[0].combat.damage,2000);assert.equal(configured.players[0].combat.rangeCells,100);
  await waitFor(async()=>{const s=await snapshot(url);return s.run.phase==='td-build'?s:null;},20000);await waitFor(()=>existsSync(t0ReceiptPath)||existsSync(t0ReceiptErrorPath)?true:null,65000);assert.equal(existsSync(t0ReceiptErrorPath),false,existsSync(t0ReceiptErrorPath)?readFileSync(t0ReceiptErrorPath,'utf8'):'T0 observer error receipt must be absent');
  const t0=JSON.parse(readFileSync(t0ReceiptPath,'utf8')),t0World=t0.world;assert.equal(t0.database,dbFile);assert.equal(t0.observerSha256,observerSha256);assert.ok(Number.isSafeInteger(t0.revision)&&t0.revision>0);assert.equal(t0.runId,t0World.runId);assert.equal(t0.waveId,t0World.waveId);assert.equal(t0.handoffEventId,t0World.tdOutcome.transitionId);assert.equal(t0World.phase,'hero-defense');assert.equal(t0World.gameMs,t0World.phaseStartedGameMs);assert.equal(t0World.tdOutcome.pendingHDResolution,true);assert.equal(t0World.tdOutcome.empty,false);
  // Schema 5 (8.3a, T1): the ledger rows are gone; T0 handoff, baseline, kill and outcome are read from the saved world.
  // 8.3a (T4): an open store reads the file only once, so the source closure is read from the file, where the cycle save (entry to
  // Preparation) puts it.
  const store=new SQLiteStore(dbFile);let sourceStats,sourceFinal;
  try{
   assert.equal(t0World.tdBaseline,undefined,'the T0 handoff consumed its TD baseline');assert.notEqual(t0World.tdOutcome.sourceMapId,t0World.map.id);assert.equal(t0World.tdOutcome.destinationMapId,t0World.map.id);assert.equal(t0World.tdOutcome.transferred,1);assert.equal(t0World.enemies.length+t0World.leaks.length,1);assert.equal(t0World.stats.hdKilled,5);assert.equal(t0World.teamReserve,7);assert.equal(t0World.remainderCursor,19);sourceStats=structuredClone(t0World.stats);const baseline={sourceReserve:t0World.teamReserve,remainderCursor:t0World.remainderCursor};
   let sourceHistory=null,lastEngagement=Date.now(),lastSnapshot=null;const deadline=Date.now()+35000;
   while(Date.now()<deadline&&!sourceHistory){if(instance.child.exitCode!==null||instance.child.signalCode!==null)throw new Error('production process exited after source T0: '+instance.log().slice(-2500));const health=await (await fetch(url+'/api/health')).json();if(!health.ready)throw new Error('production health unavailable after source T0: '+JSON.stringify(health));lastSnapshot=await snapshot(url);assert.deepEqual(lastSnapshot.pauseReasons,[],'natural HD kill fixture stays actively simulated through source closure');sourceHistory=worldAt(dbFile).recentWaves.find(w=>w.waveId===t0.waveId)??null;if(sourceHistory)break;if(Date.now()-lastEngagement>=10000){const active=await adminActivity(url,'active',{requestId:'hd41-kill-active-'+Date.now()});assert.equal(active.ok,true,JSON.stringify(active));assert.equal(active.code,'ADMIN_PLAYER_ACTIVITY');lastEngagement=Date.now();}await new Promise(resolve=>setTimeout(resolve,500));}
   assert.ok(sourceHistory,'natural HD kill and canonical outcome for the committed source pair complete before bound; snapshot='+JSON.stringify(lastSnapshot)+'; health='+JSON.stringify(await (await fetch(url+'/api/health')).json()));
   const closedWorld=worldAt(dbFile);assert.equal(sourceHistory.outcome,'victory');assert.equal(sourceHistory.stats.hdKilled,sourceStats.hdKilled+1,'the natural HD kill of the one survivor is counted once');assert.equal(sourceHistory.stats.teamReserve,baseline.sourceReserve);assert.equal(closedWorld.teamReserve,baseline.sourceReserve);assert.equal(closedWorld.remainderCursor,baseline.remainderCursor);assert.equal(closedWorld.hdKillEventIds,undefined);sourceFinal=structuredClone(sourceHistory.stats);
  }finally{store.close();}
  const passive=await adminActivity(url,'manual-passive',{requestId:'hd41-kill-passive-after-outcome'});assert.equal(passive.ok,true,JSON.stringify(passive));assert.equal(passive.code,'ADMIN_PLAYER_ACTIVITY');const paused=await waitFor(async()=>{const s=await snapshot(url);return s.pauseReasons.includes('no-active-players')?s:null;},10000);assert.deepEqual(paused.pauseReasons,['no-active-players']);
  const beforeStore=new SQLiteStore(dbFile);let beforeRestart;try{beforeRestart=beforeStore.load().checkpoint.world;assert.equal(paused.run.id,beforeRestart.runId);assert.equal(paused.run.waveId,beforeRestart.waveId);assert.equal(paused.run.wave,beforeRestart.wave);assert.equal(paused.run.phase,beforeRestart.phase);assert.equal(paused.map.id,beforeRestart.map.id);assert.equal(paused.gameMs,beforeRestart.gameMs);assert.equal(beforeRestart.teamReserve,7);assert.equal(beforeRestart.remainderCursor,19);assert.deepEqual(beforeRestart.recentWaves.find(w=>w.waveId===t0.waveId).stats,sourceFinal);}finally{beforeStore.close();}
  await stop();instance=launch();await ready();const reloaded=await snapshot(url),persisted=new SQLiteStore(dbFile);try{const durable=persisted.load().checkpoint.world;assert.equal(reloaded.run.id,durable.runId);assert.equal(reloaded.run.waveId,durable.waveId);assert.equal(reloaded.run.wave,durable.wave);assert.equal(reloaded.run.phase,durable.phase);assert.equal(reloaded.map.id,durable.map.id);assert.equal(reloaded.gameMs,durable.gameMs);assert.deepEqual(reloaded.pauseReasons,['no-active-players']);assert.equal(durable.gameMs,beforeRestart.gameMs);assert.equal(durable.teamReserve,beforeRestart.teamReserve);assert.equal(durable.remainderCursor,beforeRestart.remainderCursor);assert.deepEqual(durable.players.map(p=>({id:p.id,resources:p.resources})),beforeRestart.players.map(p=>({id:p.id,resources:p.resources})));assert.deepEqual(durable.starterGrants,beforeRestart.starterGrants);/* 8.3b V1 (TB3): the HD kill is the world's stats.hdKilled */assert.equal(durable.hdKillEventIds,undefined);assert.equal(durable.stats.hdKilled,beforeRestart.stats.hdKilled);const sourceHistory=durable.recentWaves.find(w=>w.waveId===t0.waveId);assert.ok(sourceHistory,'reloaded source history remains matched by waveId');assert.equal(sourceHistory.outcome,'victory');assert.deepEqual(sourceHistory.stats,sourceFinal);}finally{persisted.close();}
 }finally{await stop();}
});
test('natural core-zero outcome clears the source wave and survives production restart',{timeout:120000},async()=>{
 const dir=fixture(),dist=join(dir,'isolated','dist');mkdirSync(dist,{recursive:true});cpSync(join(root,'dist'),dist,{recursive:true});
 const gamePath=join(dist,'config','game.json'),raw=JSON.parse(readFileSync(gamePath,'utf8'));
 const tuning={preparationGameMs:1000,tdBuildGameMs:1000,baseBudget:1,spawnIntervalGameMs:1000,wallHp:300,coreHp:300,enemy:{hp:100000,speed:8,damage:100,intervalGameMs:1000,range:1}};
 raw.phases.preparationGameMs=tuning.preparationGameMs;raw.phases.tdBuildGameMs=tuning.tdBuildGameMs;Object.assign(raw.difficulty,{baseBudget:tuning.baseBudget,waveGrowth:0,playerGrowth:0,powerMin:1,powerMax:1,minWaveIncrease:0,mixVarietyGrowth:0,enemyHpGrowth:0,enemyDamageGrowth:0,enemySpeedGrowth:0});raw.combat.spawnIntervalGameMs=tuning.spawnIntervalGameMs;raw.combat.wallHp=tuning.wallHp;raw.combat.coreHp=tuning.coreHp;
 for(const enemy of raw.combat.enemies){enemy.threatCost=1;enemy.hp=tuning.enemy.hp;enemy.speed=tuning.enemy.speed;enemy.damage=tuning.enemy.damage;enemy.intervalGameMs=tuning.enemy.intervalGameMs;enemy.range=tuning.enemy.range;enemy.ballisticResistance=0;}
 writeFileSync(gamePath,JSON.stringify(raw,null,2)+'\n');const p=await port(),file=environment(dir,p),url='http://127.0.0.1:'+p,dbFile=join(dir,'world.sqlite'),access=join(dir,'synthetic-access.json');writeFileSync(access,'{"allowedUserIds":[]}\n');
 let instance;const launch=()=>{const child=spawn(process.execPath,[join(dist,'main.js'),'--config-env='+file,'--discord-access-file='+access,'--discord-register-timeout-ms=60000','--trusted-simulator'],{cwd:root,windowsHide:true,env:{...process.env,DISCORD_TOKEN:'',ADMIN_TOKEN:''}});let log='';child.stdout.on('data',data=>log+=data);child.stderr.on('data',data=>log+=data);return {child,log:()=>log};};
 const stop=async()=>{if(instance&&instance.child.exitCode===null&&instance.child.signalCode===null){instance.child.kill('SIGKILL');await once(instance.child,'exit');}};
 const ready=async()=>await waitFor(async()=>{if(instance.child.exitCode!==null||instance.child.signalCode!==null)throw new Error('production process exited: '+instance.log().slice(-2500));return (await (await fetch(url+'/api/health')).json()).ready;},45000);
 try{
  instance=launch();await ready();assert.equal((await snapshot(url)).run.phase,'preparation');const joined=await command(file,'hd41-core-owner','hd41-core-join','!старт');assert.equal(joined.ok,true,JSON.stringify(joined));
  await waitFor(async()=>{const s=await snapshot(url);return s.run.phase==='td-build'?s:null;},15000);
  const handoff=await waitFor(async()=>{const s=await snapshot(url);return s.run.phase==='hero-defense'&&s.run.tdOutcome?s:null;},45000),handoffId=handoff.run.tdOutcome.transitionId,runId=handoff.run.id,waveId=handoff.run.waveId,mapId=handoff.map.id;
  assert.equal(handoff.run.tdOutcome.pendingHDResolution,true);assert.equal(handoff.run.tdOutcome.transferred,1);assert.equal(handoff.run.leaksPending+handoff.enemies.length,1);const handoffWorld=worldAt(dbFile),survivor0=[...handoffWorld.enemies,...handoffWorld.leaks][0],survivorId=survivor0.id,initialHp=survivor0.hp;let natural=null,last=null;const deadline=Date.now()+45000;
  while(Date.now()<deadline){if(instance.child.exitCode!==null||instance.child.signalCode!==null)throw new Error('production process exited during natural core-zero scenario: '+instance.log().slice(-2500));last=await snapshot(url);assert.deepEqual(last.pauseReasons,[],'the natural wall/core scenario remains unpaused');const current=worldAt(dbFile),outcome=current.recentWaves.find(w=>w.waveId===waveId)??null;if(outcome){natural={snapshot:last,world:current,outcome};break;}await new Promise(resolve=>setTimeout(resolve,200));}
  assert.ok(natural,'prelaunch tuning '+JSON.stringify(tuning)+' should reach and settle core zero within 45 seconds; last='+JSON.stringify(last));const {world,outcome}=natural;
  assert.ok(world.events.filter(e=>e.kind==='hit'&&e.targetId===`core_${runId}`).length>=3,'the live core received repeated natural hits');assert.ok(survivorId);assert.equal(world.enemies.some(e=>e.id===survivorId),false,'the remaining survivor is cleared by the defeat');
  assert.ok(handoffId&&mapId);assert.equal(outcome.outcome,'defeat');assert.notEqual(world.runId,runId);assert.equal(world.wave,1);assert.equal(world.phase,'preparation');assert.equal(world.tdOutcome,undefined);assert.deepEqual(world.recentWaves.at(-1),outcome);
  await stop();instance=launch();await ready();const restarted=await snapshot(url),durable=new SQLiteStore(dbFile);try{const current=durable.load().checkpoint.world,reloadedOutcome=current.recentWaves.find(w=>w.waveId===waveId);assert.equal(restarted.run.id,current.runId);assert.equal(restarted.run.waveId,current.waveId);assert.equal(restarted.run.wave,1);assert.equal(restarted.run.phase,'preparation');assert.equal(current.core.hp,current.core.maxHp);assert.deepEqual(reloadedOutcome,outcome);}finally{durable.close();}
 }finally{await stop();}
});

test('ticket 4.1 compiled production session: exact survivor handoff, HD commands, repair, pending 4.2 and restart',{timeout:180000},async()=>{
 const dir=fixture(),dist=join(dir,'isolated','dist');mkdirSync(dist,{recursive:true});cpSync(join(root,'dist'),dist,{recursive:true});
 const gamePath=join(dist,'config','game.json'),raw=JSON.parse(readFileSync(gamePath,'utf8'));
 raw.phases.preparationGameMs=6000;raw.phases.tdBuildGameMs=10000;Object.assign(raw.difficulty,{baseBudget:1,waveGrowth:0,playerGrowth:0,powerMin:1,powerMax:1,minWaveIncrease:0,mixVarietyGrowth:0,enemyHpGrowth:0,enemyDamageGrowth:0,enemySpeedGrowth:0});raw.combat.spawnIntervalGameMs=50;
 for(const enemy of raw.combat.enemies){enemy.threatCost=1;enemy.hp=1000;enemy.speed=3;enemy.damage=1;enemy.ballisticResistance=1;}
 writeFileSync(gamePath,JSON.stringify(raw,null,2)+'\n');
 const p=await port(),file=environment(dir,p),url='http://127.0.0.1:'+p,dbFile=join(dir,'world.sqlite'),access=join(dir,'synthetic-access.json');writeFileSync(access,'{"allowedUserIds":[]}\n');
 let instance,ws,frame=null;const frames=[];
 const launch=()=>{const child=spawn(process.execPath,[join(dist,'main.js'),'--config-env='+file,'--discord-access-file='+access,'--discord-register-timeout-ms=60000','--trusted-simulator'],{cwd:root,windowsHide:true,env:{...process.env,DISCORD_TOKEN:'',ADMIN_TOKEN:''}});let log='';child.stdout.on('data',data=>log+=data);child.stderr.on('data',data=>log+=data);return {child,log:()=>log};};
 const stop=async()=>{if(instance&&instance.child.exitCode===null&&instance.child.signalCode===null){instance.child.kill('SIGKILL');await once(instance.child,'exit');}};
 const ready=async()=>await waitFor(async()=>{if(instance.child.exitCode!==null||instance.child.signalCode!==null)throw new Error('production process exited: '+instance.log().slice(-2500));const response=await fetch(url+'/api/health');return (await response.json()).ready;},45000);
 const rejectMutation=edit=>{const store=new SQLiteStore(dbFile);try{const loaded=store.load(),w=structuredClone(loaded.checkpoint.world);edit(w);assert.throws(()=>{commitWorld(store,w,{expectedRevision:loaded.checkpoint.revision});store.save('stage');});}finally{store.close();}};
 const cliRaw=(receipt,value)=>command(file,'hd41-owner',receipt,value).catch(error=>{throw new Error('CLI '+receipt+' '+value+': '+error.message+'; appExit='+instance?.child.exitCode+'/'+instance?.child.signalCode+'; appLog='+instance?.log().slice(-3000));});
 // cf7ba15: the hero walks to a fort before building it; this session is about the handoff, so it is stood on the target first.
 const cli=async(receipt,value)=>{await standForStructureCommand(file,{player:0},value);return cliRaw(receipt,value);};
 try{
  instance=launch();await ready();assert.equal((await snapshot(url)).run.phase,'preparation');
  const joined=await cli('hd41-join','!старт');assert.equal(joined.ok,true,JSON.stringify(joined));
  // Start away from the rampart so the enemy can strike a wall before engaging the defender.
  const anchor=await cli('hd41-anchor','!позиция '+formatCoordinate({x:4,y:22}));assert.equal(anchor.code,'ANCHOR_SET');
  await waitFor(async()=>{const s=await snapshot(url);return s.run.phase==='td-build'?s:null;},20000);
  const build=await snapshot(url),buildWorld=worldAt(dbFile);assert.equal(build.map.kind,'td');assert.equal(buildWorld.tdRuntime.schedule.length,1);
  ws=new WebSocket('ws://127.0.0.1:'+p+'/api/stream',{origin:url});ws.on('message',data=>{try{frame=JSON.parse(String(data));if(frame?.type==='snapshot')frames.push(structuredClone(frame.snapshot));}catch{}});await once(ws,'open');await waitFor(()=>frame?.type==='snapshot'?frame:null,5000);
  const handoff=await waitFor(async()=>{const s=await snapshot(url);return s.run.phase==='hero-defense'&&s.run.tdOutcome?s:null;},65000),world=worldAt(dbFile);
  assert.equal(handoff.run.tdOutcome.pendingHDResolution,true);assert.equal(handoff.run.tdOutcome.transferred,1);assert.equal(handoff.run.leaksPending+handoff.enemies.length,1);
  assert.equal(world.tdOutcome.transitionId,handoff.run.tdOutcome.transitionId);const survivor0=[...world.enemies,...world.leaks][0];assert.ok(survivor0,"handoff survivor is queued or on the field");
  for(const [suffix,role] of [['medic','!медик'],['attack','!атака'],['defense','!оборона']]){const result=await cli('hd41-role-'+suffix,role);assert.equal(result.ok,true,JSON.stringify(result));}
  const weapon=await cli('hd41-pistol','!оружие пистолет');assert.equal(weapon.ok,true,JSON.stringify(weapon));
  const survivorId=survivor0.id,survivorHp=survivor0.hp,initialWallHp=damagedSegment(world).hp;
  await waitFor(async()=>{const current=await snapshot(url);return damagedSegment(current).hp<initialWallHp?current:null;},45000).catch(async error=>{const s=await snapshot(url);throw new Error("wall not damaged: "+error.message+" leaks="+s.run.leaksPending+" enemies="+JSON.stringify(s.enemies.map(e=>({id:e.id,position:e.position,hp:e.hp,targetId:e.targetId,routeProgress:e.routeProgress})))+" walls="+JSON.stringify(s.walls.map(w=>[w.cell,w.hp]))+" forts="+JSON.stringify(s.forts.map(f=>[f.cell,f.hp]))+" events="+JSON.stringify(s.events.slice(-6)));});
  const fortCell=FORT_SLOTS[0],buildFort=await cli('hd41-fort','!укрепление баррикада '+formatCoordinate(fortCell));assert.equal(buildFort.ok,true,JSON.stringify(buildFort));
  await waitFor(async()=>{const current=await snapshot(url);return current.forts.some(f=>f.kind==='barricade'&&f.cell.x===fortCell.x&&f.cell.y===fortCell.y)?current:null;},55000);
  /* 8.3a T3: a stop is a crash; the pause save of the only player keeps the fort and the wall damage */assert.equal((await adminActivity(url,'manual-passive',{requestId:'hd41-save-pause-1'})).code,'ADMIN_PLAYER_ACTIVITY');
  await stop();/* 8.4 A2: default heroes now fire, so the survivor may be below full HP; the tamper is HP above its maximum */rejectMutation(w=>{w.enemies[0].hp=w.enemies[0].maxHp+1;});rejectMutation(w=>{w.enemies[0].kind='tank';});/* 8.3a T1: erasing the transferred enemies was refused only by the handoff ledger */rejectMutation(w=>{w.tdOutcome=null;w.phase='preparation';w.phaseId='tampered-phase';w.map=structuredClone(w.homeMap);});rejectMutation(w=>{w.tdOutcome={...w.tdOutcome,transitionId:'forged-handoff'};w.phase='td-build';w.phaseId='forged-phase';w.map.kind='td';});
  instance=launch();await ready();const beforeRepair=worldAt(dbFile),wallBefore=damagedSegment(beforeRepair).hp,playerBefore=beforeRepair.players[0],resourceBefore=structuredClone(playerBefore.resources);assert.equal((await adminActivity(url,'active',{requestId:'hd41-active-1'})).code,'ADMIN_PLAYER_ACTIVITY');
  // The survivor's wall segment is drawn from a hash of the random waveId, so the hero's walk to it took from a few to ~25 s and used up the
  // 30 s repair bound. This session is about the paid repair, so the hero is stood next to the damaged segment first (as for the fort).
  const besideWall=await adminTeleport(url,damagedSegment(beforeRepair).cell,{requestId:'hd41-repair-stand'});assert.equal(besideWall.ok,true,JSON.stringify(besideWall));
  const repair=await cli('hd41-repair','!ремонт стена');assert.equal(repair.ok,true,JSON.stringify(repair));
  await waitFor(async()=>{const current=await snapshot(url);return damagedSegment(current).hp>wallBefore?current:null;},30000);assert.equal((await adminActivity(url,'manual-passive',{requestId:'hd41-save-pause-2'})).code,'ADMIN_PLAYER_ACTIVITY');const repaired=worldAt(dbFile);
  assert.ok(damagedSegment(repaired).hp<=damagedSegment(repaired).maxHp);const repairedEnemy=repaired.enemies.find(e=>e.id===survivorId);assert.ok(repairedEnemy);assert.ok(repairedEnemy.hp<=survivorHp);assert.equal(repaired.forts.length,1);
  const repairer=repaired.players.find(p=>p.id===playerBefore.id);assert.ok(repairer.resources.coins<resourceBefore.coins||repairer.resources.ore<resourceBefore.ore||repairer.resources.medkits<resourceBefore.medkits,'repair is paid');
  await stop();instance=launch();await ready();const restarted=await snapshot(url);assert.equal(restarted.run.phase,'hero-defense');assert.equal(restarted.enemies.find(e=>e.id===survivorId)?.hp!==undefined,true);assert.equal(restarted.forts.length,1);
  assert.ok(frames.some(s=>s.run.phase==='td-build')&&frames.some(s=>s.run.phase==='hero-defense'),'fresh WebSocket snapshots include TD and natural HD handoff');
  for(const path of ['/api/admin','/api/command','/api/mutate']){const response=await fetch(url+path,{method:'POST',body:'{}'});assert.ok([404,405].includes(response.status),path+' is not a public mutation surface');}
  assert.equal(JSON.stringify(restarted).includes('DISCORD_TOKEN'),false);assert.equal(JSON.stringify(restarted).includes('ADMIN_TOKEN'),false);
 }finally{ws?.terminate();await stop();}
});
