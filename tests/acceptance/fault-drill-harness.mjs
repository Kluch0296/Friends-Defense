// Package E fault-drill harness (test infrastructure only; no product code).
// Launches the built dist with synthetic env, access and database fixtures inside test-results/, kills it with SIGKILL and
// compares durable SQLite images read without writes. Every assertion throws on failure.
import {spawn,spawnSync} from 'node:child_process';import {cpSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';import {join,dirname} from 'node:path';import {DatabaseSync} from 'node:sqlite';import assert from 'node:assert/strict';
import {fixture,environment,secret,root,moduleAt,commitWorld,waitFor} from '../helpers.mjs';import {port,ready,crash,halt,send,adminActivity,adminTeleport} from './production-harness.mjs';import {coord} from './cycle-driver.mjs';
const {wallNearCore}=await moduleAt('src/domain/home-defense.ts');

const SENTINEL_DISCORD='inherited-private-discord-sentinel',SENTINEL_ADMIN='inherited-private-admin-sentinel'.repeat(2);
const inheritedEnv=()=>({...process.env,DISCORD_TOKEN:SENTINEL_DISCORD,ADMIN_TOKEN:SENTINEL_ADMIN});
// Schema 5 (8.3a, T1/T2): the reward ledger, its seals and item_locations are gone. Receipts (1000), audit (1000) and custody
// (20 per live item) are bounded windows; the drills stay far below them, so their committed rows still never change or vanish.
export const IMMUTABLE_TABLES=['identities','command_receipts','custody_events','admin_audit','schema_migrations'];
const PRIMARY_KEY={identities:r=>r.provider+'\u0000'+r.providerUserId,command_receipts:r=>r.commandId,custody_events:r=>r.eventId,admin_audit:r=>r.eventId,schema_migrations:r=>String(r.version)};

function sortKeys(v){return Array.isArray(v)?v.map(sortKeys):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,sortKeys(v[k])])):v;}
export function canon(value){return JSON.stringify(sortKeys(value));}

// Read-only first; if the read-only open fails (for example a crashed WAL database with no -shm), a normal connection is used
// for reads only. No writes are issued on either connection.
function openForRead(dbFile){try{return new DatabaseSync(dbFile,{readOnly:true});}catch{return new DatabaseSync(dbFile);}}
export function durableImage(dbFile){
 const db=openForRead(dbFile);
 try{
  const tables=new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r=>r.name));
  const rows={};
  for(const table of IMMUTABLE_TABLES){
   rows[table]={};
   if(!tables.has(table))continue;
   for(const row of db.prepare('SELECT * FROM '+table).all())rows[table][PRIMARY_KEY[table](row)]=canon(row);
  }
  const worldRow=tables.has('world')?db.prepare('SELECT revision,gameMs,json FROM world WHERE id=1').get():undefined;
  const world=worldRow?JSON.parse(worldRow.json):null;
  // Item owner and location come from the saved world (T2: world.items[].location replaces item_locations).
  const itemLocations={};
  for(const item of world?.items??[])itemLocations[item.id]={ownerId:item.ownerId,locationJson:canon(item.location)};
  const userVersion=Number(db.prepare('PRAGMA user_version').get().user_version);
  return {userVersion,revision:worldRow?Number(worldRow.revision):0,gameMs:worldRow?Number(worldRow.gameMs):null,world,rows,itemLocations};
 }finally{db.close();}
}

// Every committed immutable row survives, every item keeps its owner, every player keeps its legacy (ranks, achievements) and, within the
// same run, its run progress, and the revision never goes back.
// Epic 9.2/9.9: level and XP belong to the run. XP alone drops at every level-up (it is the remainder) and a defeat resets both, so the
// run progress is compared as (level, XP) inside one run only.
export function assertDurablePrefix(before,after,label){
 for(const table of IMMUTABLE_TABLES)for(const [key,value] of Object.entries(before.rows[table]))assert.equal(after.rows[table][key],value,label+': committed '+table+' row changed or vanished');
 for(const [itemId,location] of Object.entries(before.itemLocations)){const now=after.itemLocations[itemId];assert.ok(now,label+': item vanished');assert.equal(now.ownerId,location.ownerId,label+': item owner changed');}
 const afterPlayers=new Map((after.world?.players??[]).map(p=>[p.id,p])),sameRun=before.world?.runId!==undefined&&before.world.runId===after.world?.runId;
 for(const p of before.world?.players??[]){const now=afterPlayers.get(p.id);assert.ok(now,label+': player vanished');
  if(sameRun)assert.ok(now.level>p.level||now.level===p.level&&now.xp>=p.xp,label+': run progress (level, XP) went back within one run');
  for(const [skill,rank] of Object.entries(p.skills??{}))assert.ok((now.skills?.[skill]??0)>=rank,label+': rank '+skill+' decreased');
  for(const a of p.achievements)assert.ok(now.achievements.includes(a),label+': achievement lost');}
 assert.ok(after.revision>=before.revision,label+': revision went back');
}

export function assertImageEqual(a,b,label){
 assert.deepStrictEqual(a.rows,b.rows,label+': durable rows differ');
 assert.deepStrictEqual(a.itemLocations,b.itemLocations,label+': item locations differ');
 assert.equal(a.revision,b.revision,label+': revision differs');
}

const byId=list=>[...list].sort((x,y)=>x.id<y.id?-1:x.id>y.id?1:0);
export function quiescentView(world){
 if(!world)return null;
 return {
  run:{runId:world.runId,waveId:world.waveId,wave:world.wave,phase:world.phase,phaseId:world.phaseId,phaseDueGameMs:world.phaseDueGameMs},
  map:{id:world.map.id},wall:wallNearCore(world).hp,core:world.core.hp,
  players:byId(world.players).map(p=>({id:p.id,name:p.name,level:p.level,xp:p.xp,skills:p.skills,achievements:[...p.achievements].sort(),resources:p.resources,lifeState:p.lifeState,bleedDueGameMs:p.bleedDueGameMs,hospitalAdmissionWallMs:p.hospitalAdmissionWallMs,hospitalUntilWallMs:p.hospitalUntilWallMs})),
  items:byId(world.items).map(i=>({id:i.id,ownerId:i.ownerId,catalogId:i.catalogId,location:i.location})),
  towers:world.towers.map(t=>t.id).sort(),forts:world.forts.map(f=>f.id).sort(),bags:world.bags.map(b=>b.id).sort(),
 };
}

// Holds BEGIN IMMEDIATE on the live database so the server cannot commit until release().
export function holdWriteLock(dbFile){
 const db=new DatabaseSync(dbFile);
 db.exec('PRAGMA busy_timeout=5000; BEGIN IMMEDIATE');
 return {release(){try{db.exec('ROLLBACK');}finally{db.close();}}};
}

// Creates an isolated app copy (optionally with a tuned config) and a synthetic env, access file and data directory under test-results/.
export async function createDrillApp({tune=null}={}){
 const dataDir=fixture(),p=await port(),envFile=environment(dataDir,p),url='http://127.0.0.1:'+p,dbFile=join(dataDir,'world.sqlite'),access=join(dataDir,'synthetic-access.json');
 writeFileSync(access,'{"allowedUserIds":[]}');
 let main=join(root,'dist','main.js');
 if(tune){
  const appDist=join(dataDir,'app','dist');
  cpSync(join(root,'dist'),appDist,{recursive:true});
  const raw=JSON.parse(readFileSync(join(root,'dist','config','game.json'),'utf8'));
  writeFileSync(join(appDist,'config','game.json'),JSON.stringify(tune(raw),null,2));
  main=join(appDist,'main.js');
 }
 const ctx={dataDir,dbFile,envFile,url,access,main,instance:null};
 ctx.launch=()=>{
  const child=spawn(process.execPath,[main,'--config-env='+envFile,'--discord-access-file='+access,'--discord-register-timeout-ms=60000','--trusted-simulator'],{cwd:root,windowsHide:true,env:inheritedEnv()});
  let log='';child.stdout.on('data',d=>{log+=d;});child.stderr.on('data',d=>{log+=d;});
  ctx.instance={child,log:()=>log};return ctx.instance;
 };
 ctx.ready=async()=>{const health=await ready(ctx.instance,url);assert.equal(health.discord,'disabled');return health;};
 ctx.kill=async()=>{
  const instance=ctx.instance;await crash(instance);
  const signal=instance.child.signalCode,exitCode=instance.child.exitCode;
  const selfFroze=exitCode===1&&instance.log().includes('STORAGE_UNAVAILABLE');
  assert.ok(signal==='SIGKILL'||selfFroze,'process neither SIGKILLed nor self-froze');
  return {signal,exitCode,selfFroze};
 };
 ctx.halt=()=>halt(ctx.instance);
 ctx.snapshot=async()=>(await fetch(url+'/api/snapshot',{signal:AbortSignal.timeout(5000)})).json();
 // A socket closed without a reply (for example by SIGKILL) never fires the harness timeout, so every send is bounded here.
 ctx.send=(actor,receipt,command,extra={})=>{let timer;const bound=new Promise((_,reject)=>{timer=setTimeout(()=>reject(Object.assign(new Error('SEND_NO_REPLY'),{code:'SEND_NO_REPLY'})),10000);});return Promise.race([send(dataDir,{actor,receipt,command,token:secret,...extra}),bound]).finally(()=>clearTimeout(timer));};
 // !актив/!пассив are gone: the pause/resume steps of the drills use the admin operation; a kill or a lost reply still surfaces as the bounded error.
 ctx.activity=(receipt,mode,name)=>{let timer;const bound=new Promise((_,reject)=>{timer=setTimeout(()=>reject(Object.assign(new Error('SEND_NO_REPLY'),{code:'SEND_NO_REPLY'})),10000);});return Promise.race([adminActivity(url,mode,{name,requestId:receipt}),bound]).finally(()=>clearTimeout(timer));};
 ctx.ops=args=>{
  const result=spawnSync(process.execPath,[join(dirname(main),'ops.js'),...args],{cwd:root,env:inheritedEnv(),encoding:'utf8',windowsHide:true,timeout:120000});
  let json=null;try{json=JSON.parse(result.stdout);}catch{}
  return {exitCode:result.status,json,stderr:result.stderr};
 };
 return ctx;
}

export async function walkToShop(ctx,actor,playerId,receipt){
 const {cell}= (await ctx.snapshot()).map.stations.find(station=>station.kind==='shop');
 const result=await ctx.send(actor,receipt,'!'+coord(cell));
 assert.ok(['MOVING','ALREADY_THERE'].includes(result.code),result.message);
 const moving=await ctx.snapshot(),due=moving.players.find(p=>p.id===playerId)?.task?.dueGameMs??moving.gameMs;
 const travelWallMs=Math.max(0,due-moving.gameMs)/moving.speed;
 await waitFor(async()=>{
  const player=(await ctx.snapshot()).players.find(p=>p.id===playerId);
  return player?.position?.x===cell.x+.5&&player.position.y===cell.y+.5&&!player.task;
 },Math.ceil(travelWallMs)+15000);
}

// Receipts carry codes, counts and revisions only; secrets, sentinels and fixture paths are refused.
export function writeDrillReceipt(ctx,name,data){
 const text=JSON.stringify(data);
 for(const forbidden of [secret,SENTINEL_DISCORD,SENTINEL_ADMIN,ctx.dataDir,JSON.stringify(ctx.dataDir).slice(1,-1),ctx.dataDir.replaceAll('\\','/')])assert.equal(text.includes(forbidden),false,'receipt '+name+' contains a forbidden value');
 const body=JSON.stringify(data,null,2)+'\n';
 const file=join(ctx.dataDir,'drill-'+name+'.json');writeFileSync(file,body);
 if(process.env.FD_DRILL_RECEIPTS_DIR){const dir=process.env.FD_DRILL_RECEIPTS_DIR;mkdirSync(dir,{recursive:true});writeFileSync(join(dir,name+'.json'),body);}
 return file;
}

// Package F: gear and reward boundary scenarios (test infrastructure only). Each scenario is linear; onBoundary(label,data) may
// kill and relaunch through ctx, and the scenario continues afterwards.
const sleepMs=ms=>new Promise(r=>setTimeout(r,ms));
export function readRows(dbFile,sql,...params){const db=openForRead(dbFile);try{return db.prepare(sql).all(...params);}finally{db.close();}}
// Schema 5 (T1): a TD kill reward is the saved wave's stats (tdKilled, rewards); a run outcome is its recentWaves row.
export const savedWorld=dbFile=>{const [row]=readRows(dbFile,'SELECT json FROM world WHERE id=1');return row?JSON.parse(row.json):null;};
// A wave whose TD phase kills every enemy ends within a pump or two (a projectile lands after its flight, so the stage-entry save no longer
// already holds the first kill), so its kill reward is first durable either in the live wave's stats or, once the wave settled, in its recentWaves row.
const rewarded=stats=>Boolean(stats&&stats.tdKilled>0&&Object.values(stats.rewards).some(n=>n>0));
export const tdKillRewardSaved=(dbFile,waveId)=>{const w=savedWorld(dbFile);if(!w)return false;return w.waveId===waveId?rewarded(w.stats):rewarded((w.recentWaves??[]).find(row=>row.waveId===waveId)?.stats);};
export const outcomesOf=(dbFile,waveId)=>(savedWorld(dbFile)?.recentWaves??[]).filter(row=>row.waveId===waveId);
export const outcomesIn=(image,waveId)=>(image.world?.recentWaves??[]).filter(row=>row.waveId===waveId);
async function pollUntil(label,ms,check){const end=Date.now()+ms;for(;;){const value=await check().catch(()=>null);if(value)return value;if(Date.now()>=end)throw new Error('DRILL_TIMEOUT '+label);await sleepMs(200);}}

// Same seeding block as medical-gear-chain-production.test.mjs: a living-only HD world with Owner and Carrier and one production enemy.
// 8.3a (T4): the seeded world is saved before the store closes.
async function seedGearWorld(dbFile){
 const {SQLiteStore}=await moduleAt('src/infrastructure/sqlite-store.ts');
 const {createEngine,gameplayDomains}=await moduleAt('tests/foundation-exports.ts');
 const {loadGameConfig}=await moduleAt('src/domain/config.ts');
 const {validateWorld}=await moduleAt('src/domain/state.ts');
 const {isWalkable}=await moduleAt('src/domain/map.ts');
 const center=c=>({x:c.x+.5,y:c.y+.5});
 const lane=(map,wallCell)=>{for(const {x,y} of map.walkable){if(y<1||y>=wallCell.y-3)continue;let ok=true;for(let dx=0;dx<4;dx++)if(!isWalkable(map,{x:x+dx,y})||!isWalkable(map,{x:x+dx,y:y-1}))ok=false;if(ok)return {L:{x,y},M:{x:x+1,y},R:{x:x+2,y}};}throw new Error('no walkable production lane');};
 const cfg=loadGameConfig(JSON.parse(readFileSync(join(root,'config','game.json'),'utf8')));
 const wall=Date.now(),mono=0;const store=new SQLiteStore(dbFile);const engine=await createEngine({store,config:cfg,clock:{wallNow:()=>wall,monotonicNow:()=>mono},testMode:true,domains:gameplayDomains()});
 const seed=(command,id,actor)=>engine.dispatch({kind:'simulator',actorId:'sim:'+actor,commandId:'sim:'+id,receivedWallMs:wall},command);
 for(const name of ['Owner','Carrier'])assert.equal((await seed({type:'join',displayName:name},'join-'+name,name)).ok,true);
 const loaded=store.load(),w=structuredClone(loaded.checkpoint.world);w.map=structuredClone(w.homeMap);w.map.kind='outpost';w.phase='hero-defense';w.phaseId='phase_medical_gear_production';w.phaseStartedGameMs=w.gameMs;w.phaseDueGameMs=null;w.speed=5;
 const cells=lane(w.map,wallNearCore(w).cell),owner=w.players.find(p=>p.name==='Owner'),carrier=w.players.find(p=>p.name==='Carrier');
 for(const [p,c] of [[owner,cells.M],[carrier,cells.L]]){p.deployed=true;p.deployedMapId=w.map.id;p.position=center(c);p.anchor={...c};p.defenseAnchor={...c};p.task=null;}
 w.enemies=[{id:'production_real_enemy',kind:'runner',position:center(cells.R),hp:1_000_000,maxHp:1_000_000,routeId:'hd-main',damage:1000,speedCellsPerGameSecond:.001,attackIntervalGameMs:1000,attackRangeCells:1.2,resistances:[],routeProgress:0,targetId:null,effects:[]}];validateWorld(w,cfg);
 commitWorld(store,w,{expectedRevision:loaded.checkpoint.revision});store.save('stage');await engine.close();store.close();
}

// 8.3a (T4): Hero Defense saves once at 60 game seconds; the bag boundary starts one speed-5 tick after that save point.
export const OPEN_STAGE_SAVE_GAME_MS=60000;
export async function runGearScenario(ctx,{onBoundary}){
 await seedGearWorld(ctx.dbFile);
 ctx.launch();await ctx.ready();
 const found=await pollUntil('Owner hospitalized with a bag',45000,async()=>{const s=await ctx.snapshot();const owner=s.players.find(p=>p.name==='Owner');const bag=owner&&s.bags.find(b=>b.ownerId===owner.id);return owner&&owner.lifeState==='hospitalized'&&bag&&bag.items.length>0&&s.run.phaseElapsedGameMs>=OPEN_STAGE_SAVE_GAME_MS+250?{s,owner,bag}:null;});
 const carrier=found.s.players.find(p=>p.name==='Carrier');assert.ok(carrier,'Carrier is in the snapshot');
 const data={ownerId:found.owner.id,carrierId:carrier.id,bagId:found.bag.id,itemIds:found.bag.items.map(i=>i.id)};
 await onBoundary('bag-on-ground',data);
 const pick=await ctx.send('Carrier','gear-pick','!подобрать '+data.bagId);
 assert.equal(pick.code,'BAG_PICKED_UP',JSON.stringify(pick));
 await onBoundary('after-pickup-ack',{...data,pick});
 return {...data,pick};
}

export async function runRewardScenario(ctx,{onBoundary}){
 ctx.launch();await ctx.ready();
 const join=await ctx.send('fd81r','fd81-r-join','!старт',{displayName:'Герой 01'});
 assert.equal(join.ok,true,JSON.stringify(join));
 const s=await pollUntil('td-build with locked wave',60000,async()=>{const x=await ctx.snapshot();return x.run.phase==='td-build'&&x.difficulty.lockedWaveId===x.run.waveId?x:null;});
 const tp=await adminTeleport(ctx.url,s.map.buildable[0],{name:'Герой 01',requestId:'fd81-r-teleport'});assert.equal(tp.ok,true,JSON.stringify(tp));/* cf7ba15: the hero walks to the tower first; this drill is about the reward, so it starts there */
 const tower=await ctx.send('fd81r','fd81-r-tower','!башня пулемёт '+coord(s.map.buildable[0]));
 assert.equal(tower.code,'TOWER_BUILDING',JSON.stringify(tower));
 const runId=s.run.id,waveId=s.run.waveId;
 await pollUntil('TD kill reward',60000,async()=>tdKillRewardSaved(ctx.dbFile,waveId));
 await onBoundary('td-kill-committed',{runId,waveId});
 await pollUntil('run-outcome row',90000,async()=>outcomesOf(ctx.dbFile,waveId).length>0);
 await onBoundary('outcome-committed',{runId,waveId});
 return {runId,waveId,join,tower,buildCell:s.map.buildable[0]};
}
