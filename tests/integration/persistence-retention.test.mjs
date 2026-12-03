import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,statSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {fixture,moduleAt,shopTeleport} from '../helpers.mjs';

// Bounded growth of the 8.3a retention model (user decision 2026-11-07, U2-U4; plan D3, D8, I4, I5): over many won and lost cycles the
// database keeps 5 start-of-cycle saves, the newest 1000 receipts and admin audit rows, at most 20 custody rows per live item and none
// for items outside the world; the saved world holds no tombstones of finished cycles, at most 20 wave results and 200 events; the
// store holds fewer than 1000 unsaved inserts; the WAL stays within journal_size_limit (4 MiB) after every save.
const {SQLiteStore,RECEIPT_WINDOW,AUDIT_WINDOW,CUSTODY_PER_ITEM,CYCLE_SAVES_KEPT,PENDING_SAVE_LIMIT}=await moduleAt('src/infrastructure/sqlite-store.ts');
const {createEngine,gameplayDomains}=await moduleAt('tests/foundation-exports.ts');
const {loadGameConfig}=await moduleAt('src/domain/config.ts');
const raw=JSON.parse(readFileSync('config/game.json','utf8')),config=loadGameConfig(raw);
// Hulls that outlast a long fight, so Hero Defense combat makes hundreds of events without an outcome.
const sturdy=loadGameConfig({...raw,combat:{...raw.combat,wallHp:1_000_000,coreHp:1_000_000}});
const JOURNAL_SIZE_LIMIT=4*1024*1024,MiB=1024*1024;
const sha256=text=>createHash('sha256').update(text).digest('hex');
const size=file=>existsSync(file)?statSync(file).size:0;

// A real store in a fixture directory; save() records its kind and the WAL size right after it (also the 'window' save inside commit).
async function game(cfg=config){
 const file=join(fixture(),'world.sqlite'),store=new SQLiteStore(file),kinds=[],wal=[],save=store.save.bind(store);let written=0;
 store.save=kind=>{const result=save(kind);kinds.push(kind);wal.push(size(file+'-wal'));written+=result.bytes;return result;};
 let wall=1_000_000,mono=0,n=0;const engine=await createEngine({store,config:cfg,clock:{wallNow:()=>wall,monotonicNow:()=>mono},testMode:true,domains:gameplayDomains()});
 const ticks=async count=>{for(let i=0;i<count;i++){wall+=50;mono+=50;await engine.advance(wall,mono);}};
 const player=(command,id='pr-'+ ++n)=>{wall+=300;return engine.dispatch({kind:'simulator',actorId:'sim:retention',commandId:'sim:'+id,receivedWallMs:wall},command);};
 // !актив/!пассив are gone: activity is set by the admin operation; other state-changing steps use a role command.
 const activity=(mode,id)=>admin({type:'admin-player-activity',playerId:engine.publicSnapshot().players[0].id,mode},id);
 const admin=(operation,id='pr-'+ ++n)=>{wall+=300;const s=engine.publicSnapshot();return engine.dispatch({kind:'admin',actorId:'admin',commandId:'admin:'+id,receivedWallMs:wall,expected:{mapId:s.map.id,phaseId:s.run.phaseId}},operation);};
 const disk=(sql,...args)=>{const db=new DatabaseSync(file,{readOnly:true});try{return db.prepare(sql).all(...args);}finally{db.close();}};
 const count=table=>Number(disk('SELECT count(*) n FROM '+table)[0].n);
 // Unsaved inserts the store holds (receipts, custody and audit rows waiting for the next save).
 const pending=()=>store.pendingReceipts.size+store.pendingCustody.size+store.pendingAudit.size;
 return {file,store,engine,kinds,wal,written:()=>written,player,admin,activity,ticks,disk,count,pending};
}
const ok=async reply=>{const r=await reply;assert.equal(r.ok,true,JSON.stringify(r));return r;};
const phase=f=>f.engine.publicSnapshot().run.phase;

// The disk holds no custody row of an item outside the saved world and at most CUSTODY_PER_ITEM rows per item.
function custodyBounded(f){
 assert.equal(Number(f.disk("SELECT count(*) n FROM custody_events WHERE itemId NOT IN (SELECT json_extract(value,'$.id') FROM json_each((SELECT json FROM world WHERE id=1),'$.items'))")[0].n),0,'no custody rows of items outside the world');
 const most=Number(f.disk('SELECT coalesce(max(n),0) m FROM (SELECT count(*) n FROM custody_events GROUP BY itemId)')[0].m);assert.ok(most<=CUSTODY_PER_ITEM,'custody rows per item '+most);
}
// The saved world (disk row) after entry to Preparation: no tombstones, grants only of live starter items, bounded results and events.
function worldBounded(world){
 assert.equal(world.items.filter(i=>i.location.kind==='lost').length,0,'no tombstones of finished cycles');
 const starters=new Set(world.items.filter(i=>i.starter).map(i=>i.id));assert.ok(world.starterGrants.every(g=>starters.has(g.itemId)),'grants only of live starter items');assert.ok(world.starterGrants.length<=starters.size);
 assert.ok(world.recentWaves.length<=20,'recentWaves '+world.recentWaves.length);assert.ok(world.events.length<=200,'events '+world.events.length);
}

// The WAL is checkpointed automatically every 768 pages (about 3 MiB; 8.3b D6, review MINOR-9) and cut back to journal_size_limit when
// it restarts, so right after a save it holds at most those pages plus the frames of that one save (here well under 1 MiB): it stays
// within journal_size_limit (4 MiB) after every save, although the saves of a test write several times that much.
function walBounded(f){
 const peak=Math.max(...f.wal);assert.ok(peak<=JOURNAL_SIZE_LIMIT,'WAL after every save '+peak);
 return peak;
}

test('won and lost cycles keep the 5 newest cycle saves and fold every tombstone; the world keeps 20 wave results',async t=>{
 const f=await game();const waves=[];let events=0;try{
  await ok(f.player({type:'join',displayName:'Хранитель'},'pr-join'));await ok(f.player({type:'set-role',role:'medic'}));
  await ok(f.admin(shopTeleport(f.engine.publicSnapshot())));
  await ok(f.player({type:'buy',catalogId:'armor'}));await ok(f.player({type:'buy',catalogId:'medkit'}));
  const cycle=async(number,full)=>{
   if(full){
    await ok(f.admin({type:'admin-phase',action:'finish'}));assert.equal(phase(f),'td-build');
    await ok(f.admin({type:'admin-phase',action:'finish'}));assert.equal(phase(f),'td-assault');
    await ok(f.admin({type:'admin-phase',action:'finish'}));assert.equal(phase(f),'hero-defense');
   }else {await ok(f.admin({type:'admin-phase',action:'hero'}));assert.equal(phase(f),'hero-defense');}
   const before=f.engine.publicSnapshot().run;await ok(f.admin({type:'admin-run',action:number%2?'win':'lose'}));assert.equal(phase(f),'preparation');assert.equal(f.kinds.at(-1),'cycle');
   const saved=f.store.saved().world;waves.push(saved.waveId);
   assert.equal(saved.recentWaves.at(-1).outcome,number%2?'victory':'defeat');assert.equal(saved.recentWaves.at(-1).waveId,before.waveId);
   // A defeat loses every held item (the starter pistol at least): the loss count stays, the tombstones are folded.
   if(number%2===0)assert.ok(saved.recentWaves.at(-1).stats.gearLost>=1,'gear lost in cycle '+number);assert.ok(saved.items.length<=3,'items '+saved.items.length);
   const rows=f.disk('SELECT seq,waveId,revision,sha256,json FROM cycle_saves ORDER BY seq');
   assert.equal(rows.length,Math.min(number,CYCLE_SAVES_KEPT),'cycle saves after cycle '+number);assert.deepEqual(rows.map(r=>r.waveId),waves.slice(-CYCLE_SAVES_KEPT),'the newest cycle saves');
   for(const r of rows){assert.equal(r.sha256,sha256(r.json));assert.equal(JSON.parse(r.json).waveId,r.waveId);}
   assert.equal(rows.at(-1).json,f.disk('SELECT json FROM world WHERE id=1')[0].json,'the newest cycle save is the saved world');
   const world=JSON.parse(rows.at(-1).json);worldBounded(world);custodyBounded(f);events=Math.max(events,world.events.length);
  };
  // 8 full cycles (Preparation, TD build, TD assault, Hero Defense) alternating victory and defeat, then 15 short ones (Hero Defense
  // straight from Preparation) to pass the 20-result window.
  for(let number=1;number<=8;number++)await cycle(number,true);
  for(let number=9;number<=23;number++)await cycle(number,false);
  const world=f.store.saved().world;assert.equal(world.recentWaves.length,20,'the 20 newest wave results');assert.deepEqual(world.recentWaves.map(w=>w.outcome),Array.from({length:20},(_,i)=>(i+4)%2?'victory':'defeat'),'results of cycles 4-23');
  assert.equal(f.count('cycle_saves'),CYCLE_SAVES_KEPT);
  t.diagnostic('saves '+f.kinds.length+', WAL peak after a save '+walBounded(f)+' B, most world events '+events);
 }finally{await f.engine.close();}
 custodyBounded(f);assert.ok(size(f.file)+size(f.file+'-wal')<8*MiB,'database and WAL '+(size(f.file)+size(f.file+'-wal')));t.diagnostic('database '+size(f.file)+' B, WAL '+size(f.file+'-wal')+' B');
});

test('1100 player and 1100 admin commands keep the newest 1000 receipts and audit rows; informational commands add none',async t=>{
 const f=await game();let peak=0;try{
  await ok(f.player({type:'join',displayName:'Окно'},'pr-join'));
  // Activity alternates (the passive one is the automatic-pause save), admin-time alternates speed; both keep receipts.
  for(let i=0;i<1100;i++){await ok(f.player({type:'set-role',role:i%2?'medic':'defense'},'pr-act-'+i));peak=Math.max(peak,f.pending());}
  for(let i=0;i<1100;i++){await ok(f.admin({type:'admin-time',speed:i%2?1:2},'pr-time-'+i));peak=Math.max(peak,f.pending());}
  assert.ok(peak<PENDING_SAVE_LIMIT,'unsaved inserts '+peak);assert.ok(f.kinds.includes('window'),'a window save once 1000 inserts waited');
  await ok(f.player({type:'set-role',role:'attack'},'pr-last'));await ok(f.activity('manual-passive','pr-last-pause'));assert.equal(f.kinds.at(-1),'pause');
  assert.equal(f.count('command_receipts'),RECEIPT_WINDOW);assert.equal(f.count('admin_audit'),AUDIT_WINDOW);
  assert.equal(f.disk("SELECT count(*) n FROM command_receipts WHERE commandId LIKE 'sim:pr-act-%'")[0].n,0,'older player receipts left the window');
  assert.equal(f.disk("SELECT count(*) n FROM command_receipts WHERE commandId LIKE 'admin:pr-time-%'")[0].n,RECEIPT_WINDOW-2,'the newest admin receipts, the last player one and the pause one');
  assert.equal(f.store.findReceipt('admin:pr-time-99'),null,'a receipt outside the window is gone');assert.ok(f.store.findReceipt('admin:pr-time-1099'));assert.ok(f.store.findReceipt('sim:pr-last'));
  assert.equal(f.disk("SELECT count(*) n FROM admin_audit WHERE requestId='admin:pr-time-101'")[0].n,1);assert.equal(f.disk("SELECT count(*) n FROM admin_audit WHERE requestId='admin:pr-time-100'")[0].n,0);
  const receipts=f.count('command_receipts'),revision=f.store.saved().revision;
  for(let i=0;i<100;i++)assert.equal((await f.player({type:'status'},'pr-status-'+i)).ok,true);
  assert.equal(f.pending(),0,'informational commands keep nothing in memory');await ok(f.player({type:'set-role',role:'medic'},'pr-after-status'));await ok(f.activity('active','pr-after-status-resume'));await ok(f.activity('manual-passive','pr-after-status-2'));
  assert.ok(f.store.saved().revision>revision);assert.equal(f.count('command_receipts'),receipts,'the window stays full, no status receipt');
  assert.equal(f.disk("SELECT count(*) n FROM command_receipts WHERE commandId LIKE 'sim:pr-status-%'")[0].n,0);
  t.diagnostic('saves '+f.kinds.length+' (window '+f.kinds.filter(k=>k==='window').length+'), most unsaved inserts '+peak+', WAL peak after a save '+walBounded(f)+' B');
 }finally{await f.engine.close();}
});

test('25 moves of one item keep its newest 20 custody rows across saves',async()=>{
 const f=await game();const custody=[],commit=f.store.commit.bind(f.store);f.store.commit=batch=>{const result=commit(batch);custody.push(...batch.custodyInserts);return result;};try{
  await ok(f.player({type:'join',displayName:'Опека'},'pr-join'));await ok(f.player({type:'set-role',role:'medic'}));
  await ok(f.admin(shopTeleport(f.engine.publicSnapshot())));
  const playerId=f.engine.publicSnapshot().players[0].id;
  await ok(f.admin({type:'admin-player-resources',playerId,delta:{coins:config.catalogs.shop.find(offer=>offer.id==='pistol').cost.coins}}));
  const bought=await ok(f.player({type:'buy',catalogId:'pistol'})),second=bought.data.itemId,first=f.store.load().checkpoint.world.items.find(i=>i.starter).id;
  // Equipping one pistol puts the other back into the inventory: each equip moves both. Every fifth equip is followed by a pause save.
  for(let i=0;i<26;i++){await ok(f.player({type:'equip',selector:i%2?first:second}));if(i%5===4){await ok(f.activity('manual-passive'));await ok(f.activity('active'));}}
  for(const item of [first,second]){
   const made=custody.filter(e=>e.itemId===item);assert.ok(made.length>=25,'location changes of '+item+': '+made.length);
   await ok(f.activity('manual-passive'));
   const rows=f.disk('SELECT eventId FROM custody_events WHERE itemId=? ORDER BY rowid',item).map(r=>r.eventId);
   assert.deepEqual(rows,made.slice(-CUSTODY_PER_ITEM).map(e=>e.id),'the newest 20 rows in order');
   await ok(f.activity('active'));
  }
  custodyBounded(f);
 }finally{await f.engine.close();}
 custodyBounded(f);
});

test('after many saves the database and WAL stay small and a checkpoint leaves the WAL within journal_size_limit',async t=>{
 const f=await game();try{
  await ok(f.player({type:'join',displayName:'Журнал'},'pr-join'));
  for(let i=0;i<20;i++){await ok(f.admin({type:'admin-phase',action:'hero'}));await ok(f.admin({type:'admin-run',action:i%2?'win':'lose'}));for(let j=0;j<20;j++)await ok(f.activity(j%2?'active':'manual-passive'));}
  assert.ok(f.kinds.length>=200,'saves '+f.kinds.length);assert.ok(f.written()>2*JOURNAL_SIZE_LIMIT,'world bytes saved '+f.written());t.diagnostic('saves '+f.kinds.length+', world bytes saved '+f.written()+', WAL peak after a save '+walBounded(f)+' B');
  assert.equal(Number(f.store.db.prepare('PRAGMA journal_size_limit').get().journal_size_limit),JOURNAL_SIZE_LIMIT,'the store connection limits the WAL');
 }finally{await f.engine.close();}
 assert.ok(size(f.file)+size(f.file+'-wal')<8*MiB,'database and WAL '+(size(f.file)+size(f.file+'-wal')));
 const db=new DatabaseSync(f.file);try{db.exec('PRAGMA journal_size_limit=4194304');db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();}finally{db.close();}
 assert.ok(size(f.file+'-wal')<=JOURNAL_SIZE_LIMIT,'WAL after checkpoint '+size(f.file+'-wal'));t.diagnostic('database '+size(f.file)+' B, WAL after checkpoint '+size(f.file+'-wal')+' B');
});

test('Hero Defense combat keeps the 200 newest world events in the live and the saved world',async t=>{
 const f=await game(sturdy);let live;try{
  for(const name of ['Стрелок','Снайпер']){await ok(f.engine.dispatch({kind:'simulator',actorId:'sim:'+name,commandId:'sim:pr-join-'+name,receivedWallMs:1_000_000},{type:'join',displayName:name}));await ok(f.engine.dispatch({kind:'simulator',actorId:'sim:'+name,commandId:'sim:pr-active-'+name,receivedWallMs:1_000_000},{type:'set-role',role:'medic'}));}
  await ok(f.admin({type:'admin-phase',action:'hero'}));
  for(let round=0;round<40;round++){
   live=f.store.load().checkpoint.world;if((live.counters.hdEvent??0)>300)break;
   if(live.phase==='hero-defense'&&!live.enemies.some(e=>e.hp>0))await ok(f.admin({type:'admin-test-attack',scenario:'wall',kind:'fighter',count:20}));
   await f.ticks(50);
  }
  live=f.store.load().checkpoint.world;assert.ok(live.counters.hdEvent>300,'combat events made '+live.counters.hdEvent);assert.ok(live.events.length<=200,'live events '+live.events.length);
 }finally{await f.engine.close();}
 const saved=JSON.parse(f.disk('SELECT json FROM world WHERE id=1')[0].json);assert.ok(saved.events.length<=200,'saved events '+saved.events.length);
 t.diagnostic('combat events made '+live.counters.hdEvent+', kept live '+live.events.length+', saved '+saved.events.length);
});
