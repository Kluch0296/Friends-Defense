import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {fixture,moduleAt,shopTeleport} from '../helpers.mjs';

// Save points of the 8.3a user decision (2026-11-07, U1): entry to every stage, once mid-stage, the automatic pause when the last
// active player leaves, before an online backup, on a soft stop, and a 'window' save once 1000 inserts wait. Nothing else writes.
const {SQLiteStore,PENDING_SAVE_LIMIT}=await moduleAt('src/infrastructure/sqlite-store.ts');
const {OPEN_STAGE_SAVE_GAME_MS}=await moduleAt('src/application/engine.ts');
const {createEngine,gameplayDomains,backupEngine}=await moduleAt('tests/foundation-exports.ts');
const {loadGameConfig}=await moduleAt('src/domain/config.ts');
const raw=JSON.parse(readFileSync('config/game.json','utf8'));raw.phases.preparationGameMs=4000;raw.phases.tdBuildGameMs=2000;
const config=loadGameConfig(raw);
// 8.3a R1: a long Hero Defense without an outcome (sturdy wall and core, harmless hero weapons), for the repeated open-stage mid save.
const sturdyRaw=structuredClone(raw);sturdyRaw.combat.wallHp=1_000_000;sturdyRaw.combat.coreHp=1_000_000;for(const weapon of sturdyRaw.catalogs.weapons)weapon.damage=0.001;
const sturdy=loadGameConfig(sturdyRaw);

// A real store whose save() records its kind (also the 'window' save the store makes inside commit), and a short real game.
async function game(file=join(fixture(),'world.sqlite'),gameConfig=config){
 const store=new SQLiteStore(file),kinds=[],at=[],save=store.save.bind(store);store.save=kind=>{kinds.push(kind);const result=save(kind);at.push(store.saved().gameMs);return result;};
 let wall=1_000_000,mono=0,n=0;const engine=await createEngine({store,config:gameConfig,clock:{wallNow:()=>wall,monotonicNow:()=>mono},testMode:true,domains:gameplayDomains()});
 const player=(command,id='sp-'+ ++n)=>{wall+=300;return engine.dispatch({kind:'simulator',actorId:'sim:save-policy',commandId:'sim:'+id,receivedWallMs:wall},command);};
 const admin=(operation,id='sp-'+ ++n)=>{wall+=300;const s=engine.publicSnapshot();return engine.dispatch({kind:'admin',actorId:'admin',commandId:'admin:'+id,receivedWallMs:wall,expected:{mapId:s.map.id,phaseId:s.run.phaseId}},operation);};
 // !актив/!пассив are gone: activity is set by the admin operation; other state-changing steps use a role command.
 const activity=(mode,id)=>admin({type:'admin-player-activity',playerId:engine.publicSnapshot().players[0].id,mode},id);
 const tick=async()=>{wall+=50;mono+=50;await engine.advance(wall,mono);};
 // 8.4 P-1: a jump of wall time (a pump after a long admin pause); the game clock stays put while a pause reason holds.
 const waitWall=async ms=>{wall+=ms;mono+=ms;await engine.advance(wall,mono);};
 const until=async(check,limit=600)=>{for(let i=0;i<limit&&!check();i++)await tick();assert.ok(check(),'condition reached within '+limit+' ticks');};
 const disk=sql=>{const db=new DatabaseSync(file,{readOnly:true});try{return db.prepare(sql).get();}finally{db.close();}};
 const join=async()=>{const r=await player({type:'join',displayName:'Сохранение'},'sp-join');assert.equal(r.ok,true,JSON.stringify(r));return r;};
 return {file,store,engine,kinds,at,player,admin,activity,tick,until,disk,join,waitWall};
}
const ok=async reply=>{const r=await reply;assert.equal(r.ok,true,JSON.stringify(r));return r;};

test('the first start saves initial; commands and ticks before the mid point stay in memory',async()=>{
 const f=await game();try{
  assert.deepEqual(f.kinds,['initial']);const revision=f.disk('SELECT revision FROM world').revision;
  await f.join();for(let i=0;i<20;i++)await ok(f.player({type:'set-role',role:'medic'},'sp-act-'+i));
  for(let i=0;i<30;i++)await f.tick();
  const live=f.engine.publicSnapshot();assert.equal(live.run.phase,'preparation');assert.ok(live.gameMs>0&&live.gameMs<2000,String(live.gameMs));
  assert.deepEqual(f.kinds,['initial'],'no save before the mid point');assert.equal(f.disk('SELECT revision FROM world').revision,revision,'the disk keeps the initial save');
  const accepted=f.store.load();assert.equal(accepted.checkpoint.world.players.length,1,'load() shows the accepted state');assert.ok(accepted.checkpoint.revision>revision);assert.ok(f.store.findReceipt('sim:sp-act-19'),'pending receipts are found');
 }finally{await f.engine.close();}
});

test('preparation and TD build save once mid-stage and once on entry to the next stage',async()=>{
 const f=await game();try{
  await f.join();
  await f.until(()=>f.kinds.length>1);assert.deepEqual(f.kinds,['initial','mid']);let saved=f.store.saved().world;assert.equal(saved.phase,'preparation');assert.equal(saved.gameMs-saved.phaseStartedGameMs,2000);
  await f.until(()=>f.engine.publicSnapshot().run.phase!=='preparation');assert.deepEqual(f.kinds,['initial','mid','stage'],'one entry save');saved=f.store.saved().world;assert.equal(saved.phase,'td-build');assert.equal(saved.gameMs,saved.phaseStartedGameMs);
  await f.until(()=>f.kinds.length>3);assert.equal(f.kinds[3],'mid');saved=f.store.saved().world;assert.equal(saved.phase,'td-build');assert.equal(saved.gameMs-saved.phaseStartedGameMs,1000);
  await f.until(()=>f.engine.publicSnapshot().run.phase!=='td-build');assert.deepEqual(f.kinds,['initial','mid','stage','mid','stage']);assert.equal(f.store.saved().world.phase,f.engine.publicSnapshot().run.phase);
  for(let i=0;i<20;i++)await f.tick();assert.equal(f.kinds.length,5,'no save after entry before the open-stage mid point');
 }finally{await f.engine.close();}
});

test('admin stage changes save the entry; a finished run saves a cycle save at the next preparation',async()=>{
 const f=await game();try{
  await f.join();const cycles=()=>Number(f.disk('SELECT count(*) n FROM cycle_saves').n),start=cycles();
  await ok(f.admin({type:'admin-phase',action:'hero'}));assert.equal(f.engine.publicSnapshot().run.phase,'hero-defense');assert.deepEqual(f.kinds,['initial','stage']);
  await ok(f.admin({type:'admin-run',action:'win'}));assert.equal(f.engine.publicSnapshot().run.phase,'preparation');assert.deepEqual(f.kinds,['initial','stage','cycle']);assert.equal(cycles(),start+1);
  const row=f.disk('SELECT runId,waveId,revision FROM cycle_saves ORDER BY seq DESC LIMIT 1'),world=f.store.saved().world;assert.equal(row.waveId,world.waveId);assert.equal(row.runId,world.runId);assert.equal(row.revision,f.store.saved().revision);
  await ok(f.admin({type:'admin-phase',action:'hero'}));await ok(f.admin({type:'admin-run',action:'lose'}));assert.deepEqual(f.kinds,['initial','stage','cycle','stage','cycle']);assert.equal(cycles(),start+2);assert.equal(f.engine.publicSnapshot().run.phase,'preparation');
 }finally{await f.engine.close();}
});

test('the last active player leaving saves once per pause',async()=>{
 const f=await game();try{
  await f.join();const before=f.kinds.length;
  await ok(f.activity('manual-passive'));assert.ok(f.engine.publicSnapshot().pauseReasons.includes('no-active-players'));assert.deepEqual(f.kinds.slice(before),['pause']);
  await ok(f.activity('manual-passive'));assert.deepEqual(f.kinds.slice(before),['pause'],'a repeated pause does not save');
  for(let i=0;i<20;i++)await f.tick();assert.deepEqual(f.kinds.slice(before),['pause'],'a paused world does not save');
  await ok(f.activity('active'));assert.deepEqual(f.kinds.slice(before),['pause']);
  await ok(f.activity('manual-passive'));assert.deepEqual(f.kinds.slice(before),['pause','pause']);
  assert.equal(f.store.saved().world.players[0].manualPassive,true);
 }finally{await f.engine.close();}
});

// 8.4 P-1 (decision 2026-11-14): the admin pause stops the game clock, so no game-time save point comes while it lasts. Turning it on and
// off saves, and changes accepted on the pause are saved after clock.adminPauseSaveWallMs of wall time; a pause without changes writes nothing.
test('the admin pause saves on and off and saves accepted changes every M wall minutes, never when nothing changed',async()=>{
 const shortRaw=structuredClone(raw);shortRaw.clock.adminPauseSaveWallMs=60_000;const short=loadGameConfig(shortRaw),M=short.clock.adminPauseSaveWallMs;
 assert.equal(config.clock.adminPauseSaveWallMs,300_000,'the shipped bound is 5 wall minutes');
 const f=await game(join(fixture(),'world.sqlite'),short);try{
  await f.join();await ok(f.admin(shopTeleport(f.engine.publicSnapshot())));
  for(let i=0;i<5;i++)await f.tick();const before=f.kinds.length,onDisk=()=>JSON.parse(f.disk('SELECT json FROM world').json);
  await ok(f.admin({type:'admin-time',paused:true}));assert.deepEqual(f.kinds.slice(before),['pause'],'turning the admin pause on saves');assert.equal(onDisk().adminPaused,true);
  const coins=onDisk().players[0].resources.coins;await ok(f.player({type:'buy',catalogId:'medkit'}));const bought=f.engine.publicSnapshot().players[0].resources.coins;assert.ok(bought<coins,'the purchase is accepted');
  await f.waitWall(M-1000);assert.deepEqual(f.kinds.slice(before),['pause'],'no save before M');assert.equal(onDisk().players[0].resources.coins,coins);
  await f.waitWall(2000);assert.deepEqual(f.kinds.slice(before),['pause','pause'],'the purchase is saved after M of wall time');
  const saved=onDisk();assert.equal(saved.adminPaused,true);assert.equal(saved.players[0].resources.coins,bought);assert.equal(saved.gameMs,f.engine.publicSnapshot().gameMs);
  for(let i=0;i<3;i++)await f.waitWall(M+1000);assert.deepEqual(f.kinds.slice(before),['pause','pause'],'a pause without changes writes nothing');
  await ok(f.admin({type:'admin-time',paused:false}));assert.deepEqual(f.kinds.slice(before),['pause','pause','pause'],'turning the admin pause off saves');assert.equal(onDisk().adminPaused,false);
  await ok(f.admin({type:'admin-time',paused:false}));assert.equal(f.kinds.length,before+3,'an unchanged pause setting writes nothing');
 }finally{await f.engine.close();}
});

test('an online backup saves first and the copy holds the latest change',async()=>{
 const f=await game();try{
  await f.join();await ok(f.player({type:'set-role',role:'medic'},'sp-before-backup'));const before=f.kinds.length;
  const destination=join(dirname(f.file),'online-copy.sqlite');await backupEngine(f.engine,destination);assert.deepEqual(f.kinds.slice(before),['backup']);
  const copy=new DatabaseSync(destination,{readOnly:true});try{assert.equal(JSON.parse(copy.prepare('SELECT json FROM world').get().json).players.length,1);assert.equal(copy.prepare("SELECT count(*) n FROM command_receipts WHERE commandId='sim:sp-before-backup'").get().n,1);}finally{copy.close();}
  await backupEngine(f.engine,join(dirname(f.file),'online-copy-2.sqlite'));assert.deepEqual(f.kinds.slice(before),['backup'],'nothing changed since the last save');
 }finally{await f.engine.close();}
});

test('a soft stop saves changes; a stop without changes writes nothing',async()=>{
 const f=await game();await f.join();await f.engine.close();assert.equal(f.kinds.at(-1),'shutdown');assert.equal(f.disk('SELECT kind FROM world').kind,'shutdown');
 const g=await game(f.file);await g.engine.close();assert.deepEqual(g.kinds,[],'an unchanged reopened world neither saves on start nor on stop');
});

test('informational commands keep no receipt; a state-changing command keeps one and replays it',async()=>{
 const f=await game();let recorded;try{
  await f.join();assert.equal((await f.player({type:'status'},'sp-status')).ok,true);assert.equal(f.store.findReceipt('sim:sp-status'),null,'no receipt in memory');
  recorded=await ok(f.player({type:'set-role',role:'medic'},'sp-activity'));assert.deepEqual(f.store.findReceipt('sim:sp-activity').result,recorded);
  assert.deepEqual(await f.player({type:'set-role',role:'medic'},'sp-activity'),recorded,'a replay returns the recorded result');
 }finally{await f.engine.close();}
 const store=new SQLiteStore(f.file);try{assert.equal(store.findReceipt('sim:sp-status'),null,'no receipt after the save');assert.deepEqual(store.findReceipt('sim:sp-activity').result,recorded);}finally{store.close();}
});

test(`${PENDING_SAVE_LIMIT} unsaved receipts and audit rows save a window`,async()=>{
 const f=await game();try{
  for(let i=0;i<PENDING_SAVE_LIMIT/2-1;i++)await ok(f.admin({type:'admin-time',speed:i%2?1:2}));assert.deepEqual(f.kinds,['initial'],'998 pending inserts');
  await ok(f.admin({type:'admin-time',speed:5},'sp-window'));assert.deepEqual(f.kinds,['initial','window']);
  assert.equal(Number(f.disk('SELECT count(*) n FROM command_receipts').n),PENDING_SAVE_LIMIT/2);assert.equal(Number(f.disk('SELECT count(*) n FROM admin_audit').n),PENDING_SAVE_LIMIT/2);assert.equal(f.disk("SELECT kind FROM world").kind,'window');
  assert.equal(JSON.parse(f.disk('SELECT json FROM world').json).speed,5,'the window save holds the accepted world');
 }finally{await f.engine.close();}
});

// 8.3b D10: the store reports the 'window' save it makes inside commit, and the engine takes it as a save of that world: the admin
// checkpoint time follows it, a stop with nothing changed since writes nothing, and the save metric counts it.
test('a window save moves the checkpoint time of the engine; a stop without changes after it writes nothing',async()=>{
 const {countingStore}=await moduleAt('src/application/runtime-metrics.ts');
 const f=await game(),results=[],commit=f.store.commit.bind(f.store);f.store.commit=b=>{const r=commit(b);results.push(r);return r;};let closed=false;try{
  await f.join();await ok(f.player({type:'set-role',role:'medic'}));for(let i=0;i<20;i++)await f.tick();assert.deepEqual(f.kinds,['initial'],'no save before the mid point');
  for(let i=0;!f.kinds.includes('window');i++){assert.ok(i<PENDING_SAVE_LIMIT,'a window save within '+PENDING_SAVE_LIMIT+' admin commands');await ok(f.admin({type:'admin-time',speed:i%2?1:2}));}
  const saved=f.store.saved();assert.deepEqual(f.kinds,['initial','window']);assert.equal(saved.kind,'window');assert.ok(saved.gameMs>0,String(saved.gameMs));
  assert.equal(results.at(-1).saved,'window','commit reports the window save');assert.equal(results.filter(r=>r.saved).length,1,'only that commit saved');
  assert.equal(f.engine.adminSnapshot().admin.lastCheckpointGameMs,saved.gameMs,'the admin checkpoint time is the window save');
  await f.engine.close();closed=true;assert.deepEqual(f.kinds,['initial','window'],'nothing changed since the window save: the stop writes nothing');
 }finally{if(!closed)await f.engine.close();}
 let counted=0;const wrapped=countingStore({commit:()=>({revision:3,saved:'window'})},()=>counted++);assert.deepEqual(wrapped.commit({}),{revision:3,saved:'window'});assert.equal(counted,1,'the save metric counts a window save');
 let passed=null;const hook=()=>{};countingStore({commit:(_b,h)=>{passed=h;return {revision:1};}},()=>{}).commit({},hook);assert.equal(passed,hook,'the metric store passes the window hook on (8.3b R1)');
});

test('a window save on the step that reaches the mid point leaves nothing for the mid save to write',async()=>{
 // Two active players, the second engaged later. A run ticks Preparation to its mid point. In the armed run the tick that reaches it
 // also moves the wall clock past the first player's engagement (a critical change, so the step is committed at once) and the store
 // saves a 'window' with that commit, as a real store does once the pending inserts reach the limit.
 const run=async midTick=>{
  const store=new SQLiteStore(join(fixture(),'world.sqlite')),kinds=[],save=store.save.bind(store),commit=store.commit.bind(store);let wall=1_000_000,mono=0,armed=false;
  store.save=kind=>{kinds.push(kind);return save(kind);};store.commit=b=>{const result=commit(b);if(!armed)return result;armed=false;store.save('window');return {...result,saved:'window'};};
  const engine=await createEngine({store,config,clock:{wallNow:()=>wall,monotonicNow:()=>mono},testMode:true,domains:gameplayDomains()});
  const player=(actor,command,id)=>{wall+=300;return ok(engine.dispatch({kind:'simulator',actorId:'sim:'+actor,commandId:'sim:'+id,receivedWallMs:wall},command));};
  try{
   await player('d10-a',{type:'join',displayName:'Первый'},'d10-join-a');await player('d10-a',{type:'set-role',role:'medic'},'d10-act-a');
   await player('d10-b',{type:'join',displayName:'Второй'},'d10-join-b');await player('d10-b',{type:'set-role',role:'medic'},'d10-act-b');
   const [first,second]=store.load().checkpoint.world.players.map(p=>p.lastEngagementWallMs).sort((x,y)=>x-y);assert.ok(second>first,'the second player engaged later');
   let ticks=0;
   for(;ticks<400&&(midTick===undefined?!kinds.includes('mid'):ticks<midTick);){
    ticks++;mono+=50;if(ticks===midTick){wall=first+config.activity.inactiveWallMs;armed=true;}else wall+=50;
    await engine.advance(wall,mono);
   }
   const result={ticks,kinds:[...kinds],saved:store.saved(),checkpoint:engine.adminSnapshot().admin.lastCheckpointGameMs,live:engine.publicSnapshot()};
   if(midTick!==undefined){for(let i=0;i<10;i++){mono+=50;wall+=50;await engine.advance(wall,mono);}result.after=[...kinds];}
   return result;
  }finally{await engine.close();}
 };
 const dry=await run();assert.equal(dry.kinds.at(-1),'mid','the dry run reaches the mid save');assert.equal(dry.saved.world.gameMs-dry.saved.world.phaseStartedGameMs,config.phases.preparationGameMs/2);
 const armed=await run(dry.ticks);
 assert.deepEqual(armed.kinds,[...dry.kinds.slice(0,-1),'window'],'the window save replaces the mid save: no second write of the same world');
 assert.equal(armed.saved.kind,'window');assert.equal(armed.saved.world.phase,'preparation');assert.equal(armed.saved.world.gameMs-armed.saved.world.phaseStartedGameMs,config.phases.preparationGameMs/2,'saved at the mid point');
 assert.equal(armed.saved.world.players.filter(p=>armed.saved.world.lastObservedWallMs-p.lastEngagementWallMs>=config.activity.inactiveWallMs).length,1,'the first player turned passive on that step');
 assert.equal(armed.checkpoint,armed.saved.gameMs,'the admin checkpoint time is the window save');
 assert.deepEqual(armed.after,armed.kinds,'no mid save later in the same Preparation');
});

// 8.3a R1 (user decision 2026-11-13, U5; review M2, MINOR-5): TD assault and Hero Defense have no deadline, so the mid save repeats every
// 60 game seconds after entry or the previous mid save while the world changes; a paused open stage writes nothing.
test('an open stage repeats the mid save every 60 game seconds while it changes and writes nothing while paused',{timeout:120000},async()=>{
 const f=await game(undefined,sturdy);try{
  await f.join();await ok(f.player({type:'set-role',role:'medic'}));
  await ok(f.admin({type:'admin-phase',action:'hero'}));await ok(f.admin({type:'admin-test-attack',scenario:'wall',kind:'fighter',count:5}));await ok(f.admin({type:'admin-time',speed:5}));
  assert.equal(f.kinds.at(-1),'stage');const entry=f.store.saved().world,before=f.kinds.length;assert.equal(entry.phase,'hero-defense');
  const elapsed=()=>f.engine.publicSnapshot().gameMs-entry.phaseStartedGameMs;
  await f.until(()=>elapsed()>=200_000,2000);
  const live=f.engine.publicSnapshot();assert.equal(live.run.phase,'hero-defense','no outcome');assert.equal(live.run.phaseId,entry.phaseId);
  assert.deepEqual(f.kinds.slice(before),['mid','mid','mid'],'three mid saves in about 200 game seconds');
  const points=f.at.slice(before).map(ms=>ms-entry.phaseStartedGameMs);
  points.forEach((offset,i)=>assert.ok(offset>=OPEN_STAGE_SAVE_GAME_MS*(i+1)&&offset<OPEN_STAGE_SAVE_GAME_MS*(i+1)+1000,'mid save '+(i+1)+' at '+offset+' game ms'));
  // Paused (the last active player left): one pause save, then no game time passes and nothing is written.
  await ok(f.activity('manual-passive'));const paused=f.kinds.length;assert.equal(f.kinds.at(-1),'pause');
  const frozenGameMs=f.engine.publicSnapshot().gameMs;
  for(let i=0;i<800;i++)await f.tick();
  assert.equal(f.engine.publicSnapshot().gameMs,frozenGameMs,'a paused world keeps its game time');
  assert.equal(f.kinds.length,paused,'no save while the open stage is paused: '+f.kinds.slice(paused));
 }finally{await f.engine.close();}
});

// 8.3b D8 (user decision V3): the public frame is no longer checked on every publication or command, only before each save. A frame
// with a private field (here from a catalog action of the live config) is published between saves, but the next save is refused before
// anything reaches the store, and the engine freezes at the latest save.
test('a frame with a private field refuses the next save and freezes the engine at the latest save',async()=>{
 const leaky=loadGameConfig(structuredClone(raw)),sentinel='synthetic-frame-private-sentinel';const f=await game(undefined,leaky);try{
  const saved=f.store.saved(),revision=f.disk('SELECT revision FROM world').revision;assert.deepEqual(f.kinds,['initial']);assert.equal(saved.world.players.length,0);
  await f.join();await f.tick();assert.equal(f.engine.publicFrame().json.includes(sentinel),false);
  leaky.catalogs.actions[0].internalIdentity=sentinel;
  for(let i=0;i<5;i++)await f.tick();
  assert.equal(f.engine.adminSnapshot().admin.storageReady,true,'publication between saves does not check the frame');assert.equal(f.engine.publicFrame().json.includes(sentinel),true);
  await f.until(()=>!f.engine.adminSnapshot().admin.storageReady,100);
  assert.deepEqual(f.kinds,['initial'],'the refused mid save never reached the store');
  assert.equal(f.disk('SELECT revision FROM world').revision,revision,'the disk keeps the latest save');assert.equal(JSON.parse(f.disk('SELECT json FROM world').json).players.length,0);
  const admin=f.engine.adminSnapshot();assert.equal(admin.admin.lastErrorCode,'STORAGE_UNAVAILABLE');assert.equal(admin.admin.lastCheckpointGameMs,saved.gameMs);
  const frozen=f.engine.publicSnapshot();assert.ok(frozen.pauseReasons.includes('storage'));assert.equal(frozen.gameMs,saved.gameMs,'the engine shows the latest save');assert.equal(frozen.players.length,0,'the unsaved join is dropped');
  // 8.3b R1 (review P17 MAJOR-1): the refused frame is not published after the freeze; the spectators get the checked frame of the save.
  assert.equal(f.engine.publicFrame().json.includes(sentinel),false,'no private field in the frozen frame');assert.equal(JSON.stringify(frozen).includes(sentinel),false,'no private field in the frozen snapshot');
  assert.deepEqual(f.store.load().checkpoint.world,saved.world,'the store is back at the latest save');
  assert.equal((await f.player({type:'set-role',role:'medic'})).code,'STORAGE_UNAVAILABLE');
  await f.engine.close();assert.deepEqual(f.kinds,['initial'],'a frozen engine saves nothing, not even on close');
  // 8.3b R1b: the close of a frozen engine does not build a new frame of the saved world; the checked frame only gains the shutdown pause.
  const closed=f.engine.publicSnapshot();assert.ok(closed.pauseReasons.includes('storage')&&closed.pauseReasons.includes('shutdown'),String(closed.pauseReasons));
  assert.equal(f.engine.publicFrame().json.includes(sentinel),false,'no private field in the frame published at close');assert.equal(JSON.stringify(closed).includes(sentinel),false);
 }finally{await f.engine.close();}
});

// 8.3b R1 (review P17 MAJOR-1; replaces the P11 Q1 check after the window): the store makes the 'window' save inside commit, and it
// calls the engine's frame check before it writes the window. A refused frame refuses the commit: nothing is written, the command keeps
// no receipt, and the engine freezes at the previous save without publishing the refused frame.
test('a frame with a private field refuses the window save before it is written and freezes the engine at the previous save',async()=>{
 const leaky=loadGameConfig(structuredClone(raw)),sentinel='synthetic-window-private-sentinel';const f=await game(undefined,leaky),commit=f.store.commit.bind(f.store);let armed=false;
 // As a real store: the hook runs before the window is written, and a throwing hook leaves nothing committed.
 f.store.commit=(b,beforeWindowSave)=>{if(!armed)return commit(b,beforeWindowSave);armed=false;beforeWindowSave?.();const result=commit(b);f.store.save('window');return {...result,saved:'window'};};
 try{
  const initial=f.store.saved(),revision=f.disk('SELECT revision FROM world').revision;
  await f.join();await f.tick();assert.equal(f.engine.adminSnapshot().admin.storageReady,true);assert.deepEqual(f.kinds,['initial']);
  leaky.catalogs.actions[0].internalIdentity=sentinel;armed=true;
  const reply=await f.player({type:'set-role',role:'medic'},'sp-window-leak');
  assert.equal(reply.code,'STORAGE_UNAVAILABLE','the frame check before the window save refuses the command');
  assert.deepEqual(f.kinds,['initial'],'the window was never written');assert.equal(f.store.saved().kind,'initial');assert.equal(f.disk('SELECT revision FROM world').revision,revision,'the disk keeps the previous save');
  assert.equal(f.store.findReceipt('sim:sp-window-leak'),null,'the command keeps no receipt');assert.equal(Number(f.disk("SELECT count(*) n FROM command_receipts WHERE commandId='sim:sp-window-leak'").n),0);
  const admin=f.engine.adminSnapshot();assert.equal(admin.admin.storageReady,false);assert.equal(admin.admin.lastErrorCode,'STORAGE_UNAVAILABLE');assert.equal(admin.admin.lastCheckpointGameMs,initial.gameMs);
  const frozen=f.engine.publicSnapshot();assert.ok(frozen.pauseReasons.includes('storage'));assert.equal(frozen.gameMs,initial.gameMs,'the engine stays at the previous save');assert.equal(frozen.players.length,0,'the unsaved join is dropped');
  assert.equal(f.engine.publicFrame().json.includes(sentinel),false,'no private field in the frozen frame');assert.equal(JSON.stringify(frozen).includes(sentinel),false,'no private field in the frozen snapshot');
  for(let i=0;i<5;i++)await f.tick();assert.equal(f.engine.publicSnapshot().gameMs,initial.gameMs,'a frozen engine does not tick');
  await f.engine.close();assert.deepEqual(f.kinds,['initial'],'a frozen engine saves nothing, not even on close');
  // 8.3b R1b: the close of a frozen engine does not build a new frame of the saved world; the checked frame only gains the shutdown pause.
  const closed=f.engine.publicSnapshot();assert.ok(closed.pauseReasons.includes('storage')&&closed.pauseReasons.includes('shutdown'),String(closed.pauseReasons));
  assert.equal(f.engine.publicFrame().json.includes(sentinel),false,'no private field in the frame published at close');assert.equal(JSON.stringify(closed).includes(sentinel),false);
 }finally{await f.engine.close();}
});

// 8.3b R1: the real store calls the hook before it writes the window; a throwing hook leaves the batch uncommitted and the disk as it was.
test('the store calls the window hook before it writes the window; a refusal commits and writes nothing',async()=>{
 const f=await game();await f.join();await f.engine.close();
 const db=new DatabaseSync(f.file,{readOnly:true}),r=db.prepare("SELECT * FROM command_receipts WHERE commandId='sim:sp-join'").get();db.close();
 const template={commandId:r.commandId,actorKey:r.actorKey,payloadHash:r.payloadHash,result:JSON.parse(r.resultJson)},receipt=n=>{const id='sim:sp-hook-'+n;return {...structuredClone(template),commandId:id,result:{...structuredClone(template.result),commandId:id}};};
 const store=new SQLiteStore(f.file);try{
  const saved=store.saved(),world=structuredClone(store.load().checkpoint.world),batch=n=>{world.gameMs+=50;world.lastObservedWallMs+=50;return {expectedRevision:store.load().checkpoint.revision,checkpoint:{stateVersion:1,world:structuredClone(world),savedWallMs:world.lastObservedWallMs,gameMs:world.gameMs},identityInserts:[],receiptInserts:[receipt(n)],custodyInserts:[],auditInserts:[]};};
  let calls=0;const counted=()=>{calls++;};
  for(let n=0;n<PENDING_SAVE_LIMIT-1;n++)assert.equal(store.commit(batch(n),counted).saved,undefined);assert.equal(calls,0,'no hook call before the window');
  const accepted=store.load(),last=batch(PENDING_SAVE_LIMIT-1);
  assert.throws(()=>store.commit(last,()=>{calls++;throw new Error('INVALID_PROJECTION');}),e=>e.outcome==='not-committed');assert.equal(calls,1);
  assert.deepEqual(store.saved(),saved,'nothing written');assert.equal(store.findReceipt('sim:sp-hook-'+(PENDING_SAVE_LIMIT-1)),null,'the refused batch is not committed');assert.deepEqual(store.load(),accepted,'the accepted state is as before');
  assert.equal(Number(f.disk("SELECT count(*) n FROM command_receipts WHERE commandId LIKE 'sim:sp-hook-%'").n),0);
  assert.equal(store.commit(last,counted).saved,'window');assert.equal(calls,2,'the hook runs before the window save');assert.equal(store.saved().kind,'window');
  assert.equal(Number(f.disk("SELECT count(*) n FROM command_receipts WHERE commandId LIKE 'sim:sp-hook-%'").n),PENDING_SAVE_LIMIT);
 }finally{store.close();}
});

// 8.3b R1 (review P17 MAJOR-1 c): the frame of the started world is checked before it is published. A world whose frame does not pass
// refuses the start, as a world that does not pass validateWorld does; nothing is written. The defect is in a player view, which
// validateWorld does not build (a private field in a catalog action is already refused there as INVALID_WORLD).
test('a world whose frame does not pass the check refuses to start',async()=>{
 const f=await game();await f.join();await f.engine.close();const revision=f.disk('SELECT revision FROM world').revision,kind=f.disk('SELECT kind FROM world').kind;
 const leaky=loadGameConfig(structuredClone(raw));leaky.progression.nextLevelXpFactor=0.5;
 const store=new SQLiteStore(f.file),kinds=[],save=store.save.bind(store);store.save=k=>{kinds.push(k);return save(k);};
 try{await assert.rejects(createEngine({store,config:leaky,clock:{wallNow:()=>1_000_000,monotonicNow:()=>0},testMode:true,domains:gameplayDomains()}),/INVALID_PROJECTION/);}finally{store.close();}
 assert.deepEqual(kinds,[],'the refused start writes nothing');assert.equal(f.disk('SELECT revision FROM world').revision,revision);assert.equal(f.disk('SELECT kind FROM world').kind,kind);
 const g=await game(f.file);try{assert.equal(g.engine.adminSnapshot().admin.storageReady,true,'the same world starts with a clean config');assert.deepEqual(g.kinds,[]);}finally{await g.engine.close();}
});
