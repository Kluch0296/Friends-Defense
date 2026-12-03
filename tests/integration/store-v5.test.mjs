import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {fixture,moduleAt} from '../helpers.mjs';

// Schema 5 (8.3a, user decision 2026-11-07): no reward ledger, seals or item projections; bounded windows; 5 cycle saves; v4 -> v5.
const {SQLiteStore,RECEIPT_WINDOW,AUDIT_WINDOW,CUSTODY_PER_ITEM,CYCLE_SAVES_KEPT}=await moduleAt('src/infrastructure/sqlite-store.ts');
const {MIGRATION_SQL}=await moduleAt('src/infrastructure/migrations.ts');
const {createEngine}=await moduleAt('src/application/engine.ts');
const {gameplayDomains}=await moduleAt('src/application/gameplay.ts');
const {loadGameConfig}=await moduleAt('src/domain/config.ts');
const {canonicalJson}=await moduleAt('src/shared/validation.ts');
const sha=text=>createHash('sha256').update(text).digest('hex');
const V5_TABLES=['admin_audit','command_receipts','custody_events','cycle_saves','identities','schema_migrations','world'];
const count=(db,table,where='',...args)=>Number(db.prepare('SELECT count(*) n FROM '+table+(where?' WHERE '+where:'')).get(...args).n);
const tables=db=>db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT GLOB 'sqlite_*' ORDER BY name").all().map(t=>t.name);
// Since P2 of 8.3a commit accepts in memory at the accepted revision; save() writes.
const batch=(store,world,inserts={})=>({expectedRevision:store.load().checkpoint.revision,checkpoint:{stateVersion:1,world,savedWallMs:world.lastObservedWallMs,gameMs:world.gameMs},identityInserts:[],receiptInserts:[],custodyInserts:[],auditInserts:[],...inserts});
const tick=world=>{world.gameMs+=50;world.lastObservedWallMs+=50;};

// A short real world: one joined simulator hero and one admin operation, then a soft close.
async function freshWorld(config=loadGameConfig(JSON.parse(readFileSync('config/game.json','utf8'))),until){
 const dir=fixture(),file=join(dir,'world.sqlite');let wall=1_000_000,mono=0;const store=new SQLiteStore(file),engine=await createEngine({store,config,clock:{wallNow:()=>wall,monotonicNow:()=>mono},testMode:true,domains:gameplayDomains()});
 try{
  const joined=await engine.dispatch({kind:'simulator',actorId:'sim:store-v5',commandId:'sim:store-v5-join',receivedWallMs:wall},{type:'join',displayName:'Схема пять'});assert.equal(joined.ok,true,JSON.stringify(joined));
  const admin=await engine.dispatch({kind:'admin',actorId:'admin',commandId:'admin:store-v5-time',receivedWallMs:wall},{type:'admin-time',speed:2});assert.equal(admin.ok,true,JSON.stringify(admin));
  for(let i=0;until&&i<2000&&!until(engine.publicSnapshot());i++){wall+=50;mono+=50;await engine.advance(wall,mono);}
 }finally{await engine.close();}
 return {dir,file};
}
// Receipt, audit and custody rows of the fresh world, used as templates for synthetic inserts.
function templates(file){
 const db=new DatabaseSync(file,{readOnly:true});try{
  const r=db.prepare("SELECT * FROM command_receipts WHERE commandId='sim:store-v5-join'").get(),receipt={commandId:r.commandId,actorKey:r.actorKey,payloadHash:r.payloadHash,result:JSON.parse(r.resultJson)};
  const audit=JSON.parse(db.prepare("SELECT json FROM admin_audit WHERE requestId='admin:store-v5-time'").get().json),custody=JSON.parse(db.prepare('SELECT json FROM custody_events ORDER BY rowid LIMIT 1').get().json);
  return {receipt,audit,custody};
 }finally{db.close();}
}
const receiptAs=(t,n)=>{const id='sim:store-v5-'+n;return {...structuredClone(t.receipt),commandId:id,result:{...structuredClone(t.receipt.result),commandId:id}};};
const custodyAs=(t,n)=>({...structuredClone(t.custody),id:'custody-v5-'+String(n).padStart(3,'0'),from:structuredClone(t.custody.to),to:structuredClone(t.custody.to)});

test('fresh schema 5: seven tables, five migration records, WAL size limit and a sha256-sealed world row',async()=>{
 const {file}=await freshWorld(),store=new SQLiteStore(file);
 try{
  const db=store.db;assert.equal(db.prepare('PRAGMA user_version').get().user_version,5);assert.deepEqual(tables(db),V5_TABLES);
  const records=db.prepare('SELECT version,migrationId,checksum FROM schema_migrations ORDER BY version').all();assert.deepEqual(records.map(r=>r.version),[1,2,3,4,5]);assert.equal(records.at(-1).migrationId,'lighten-v5');assert.equal(records.at(-1).checksum,sha(MIGRATION_SQL.lightenCreate+'\n'+MIGRATION_SQL.lightenFinish));
  assert.equal(Number(db.prepare('PRAGMA journal_size_limit').get().journal_size_limit),4194304);
  const columns=db.prepare('PRAGMA table_info(world)').all().map(c=>c.name);assert.ok(columns.includes('kind')&&columns.includes('sha256'));
  const row=db.prepare('SELECT kind,sha256,json FROM world').get();assert.equal(row.sha256,sha(row.json));assert.ok(['initial','stage','shutdown'].includes(row.kind),row.kind);
  assert.equal(store.saved().revision,store.load().checkpoint.revision);assert.equal(canonicalJson(store.saved().world),row.json);
 }finally{store.close();}
});

test('a world row whose json no longer matches its sha256 refuses to open',async()=>{
 const {file}=await freshWorld(),db=new DatabaseSync(file);
 try{const world=JSON.parse(db.prepare('SELECT json FROM world').get().json);world.players[0].displayName='Подмена';db.prepare('UPDATE world SET json=? WHERE id=1').run(JSON.stringify(world));}finally{db.close();}
 assert.throws(()=>new SQLiteStore(file),/STORAGE_INVALID/);
});

test(`receipts keep the ${RECEIPT_WINDOW} newest rows; older ids are no longer found`,async()=>{
 const {file}=await freshWorld(),t=templates(file),store=new SQLiteStore(file);
 try{
  const world=structuredClone(store.load().checkpoint.world);
  for(let n=0;n<RECEIPT_WINDOW+5;n++){tick(world);store.commit(batch(store,world,{receiptInserts:[receiptAs(t,n)]}));}
  assert.equal(store.saved().kind,'window','the 1000th pending insert saved on its own');assert.equal(store.findReceipt('sim:store-v5-'+(RECEIPT_WINDOW+4)).commandId,'sim:store-v5-'+(RECEIPT_WINDOW+4),'pending receipts are found');
  store.save('stage');assert.equal(count(store.db,'command_receipts'),RECEIPT_WINDOW);
  for(let n=0;n<5;n++)assert.equal(store.findReceipt('sim:store-v5-'+n),null);
  assert.equal(store.findReceipt('sim:store-v5-'+(RECEIPT_WINDOW+4)).commandId,'sim:store-v5-'+(RECEIPT_WINDOW+4));assert.equal(store.findReceipt('sim:store-v5-join'),null,'the oldest real receipt left the window too');
 }finally{store.close();}
});

test(`admin audit keeps the ${AUDIT_WINDOW} newest rows`,async()=>{
 const {file}=await freshWorld(),t=templates(file),store=new SQLiteStore(file);
 try{
  const world=structuredClone(store.load().checkpoint.world);
  for(let n=0;n<AUDIT_WINDOW+5;n++){tick(world);store.commit(batch(store,world,{auditInserts:[{...structuredClone(t.audit),eventId:'audit-v5-'+n,requestId:'admin:store-v5-'+n}]}));}
  store.save('stage');
  assert.equal(count(store.db,'admin_audit'),AUDIT_WINDOW);assert.equal(count(store.db,'admin_audit','eventId=?','audit-v5-0'),0);assert.equal(count(store.db,'admin_audit','eventId=?','audit-v5-'+(AUDIT_WINDOW+4)),1);
 }finally{store.close();}
});

test(`custody keeps the ${CUSTODY_PER_ITEM} newest rows of a live item and drops the rows of an item that left the world`,async()=>{
 const {file}=await freshWorld(),t=templates(file),store=new SQLiteStore(file);
 try{
  const world=structuredClone(store.load().checkpoint.world),itemId=t.custody.itemId;assert.ok(world.items.some(i=>i.id===itemId));
  for(let n=0;n<25;n++){tick(world);store.commit(batch(store,world,{custodyInserts:[custodyAs(t,n)]}));}
  assert.equal(store.custody(itemId).at(-1).id,custodyAs(t,24).id,'pending custody is visible before the save');store.save('stage');
  assert.equal(count(store.db,'custody_events','itemId=?',itemId),CUSTODY_PER_ITEM);
  assert.deepEqual(store.custody(itemId).map(e=>e.id),Array.from({length:CUSTODY_PER_ITEM},(_,k)=>custodyAs(t,25-CUSTODY_PER_ITEM+k).id),'the newest rows, in ascending order');
  // The item is lost, then leaves the world the way 8.3a folds tombstones: the item and its starter grant go together.
  // A save refuses an item that vanishes without being lost, or that changes owner, catalog entry or starter flag.
  const unlost=structuredClone(world);unlost.items=unlost.items.filter(i=>i.id!==itemId);unlost.starterGrants=unlost.starterGrants.filter(g=>g.itemId!==itemId);for(const p of unlost.players)for(const key of Object.keys(p))if(p[key]===itemId)p[key]=null;tick(unlost);
  // T8: commit accepts the world; the save refuses it and writes nothing.
  const before=store.saved();store.commit(batch(store,unlost));assert.throws(()=>store.save('stage'),error=>error.outcome==='not-committed','an item that was not lost cannot leave the world');assert.deepEqual(store.saved(),before);
  for(const p of world.players)for(const key of Object.keys(p))if(p[key]===itemId)p[key]=null;world.items.find(i=>i.id===itemId).location={kind:'lost',eventId:'store-v5-lost'};tick(world);store.commit(batch(store,world));store.save('stage');
  world.items=world.items.filter(i=>i.id!==itemId);world.starterGrants=world.starterGrants.filter(g=>g.itemId!==itemId);tick(world);
  store.commit(batch(store,world));store.save('stage');assert.equal(count(store.db,'custody_events','itemId=?',itemId),0);assert.deepEqual(store.custody(itemId),[]);
 }finally{store.close();}
});

// 8.3a D8: the Preparation entry loses battle gear and folds it in the same step, so an item tombstoned by a pending custody row since
// the last save may leave the world in the next save; an item that vanishes without any tombstone is still refused.
test('an item tombstoned since the last save leaves the world in the same save; its custody rows go with it',async()=>{
 const fold=(w,itemId)=>{w.items=w.items.filter(i=>i.id!==itemId);w.starterGrants=w.starterGrants.filter(g=>g.itemId!==itemId);tick(w);};
 for(const tombstoned of [false,true]){
  const {file}=await freshWorld(),t=templates(file),store=new SQLiteStore(file);
  try{
   const world=structuredClone(store.load().checkpoint.world),itemId=t.custody.itemId,before=store.saved();assert.notEqual(world.items.find(i=>i.id===itemId).location.kind,'lost');assert.ok(count(store.db,'custody_events','itemId=?',itemId)>0);
   const tombstone={...structuredClone(t.custody),id:'custody-v5-fold',from:structuredClone(world.items.find(i=>i.id===itemId).location),to:{kind:'lost',eventId:'store-v5-fold'},actorId:'system',cause:'run-reset'};
   fold(world,itemId);store.commit(batch(store,world,tombstoned?{custodyInserts:[tombstone]}:{}));
   if(!tombstoned){assert.throws(()=>store.save('cycle'),error=>error.outcome==='not-committed','an item without a tombstone cannot leave');assert.deepEqual(store.saved(),before);continue;}
   assert.ok(store.save('cycle').revision>before.revision);assert.equal(store.saved().world.items.some(i=>i.id===itemId),false);
   assert.equal(count(store.db,'custody_events','itemId=?',itemId),0,'custody rows of the folded item are deleted by the save');assert.equal(count(store.db,'cycle_saves'),1);
  }finally{store.close();}
 }
});
test(`cycle saves keep the ${CYCLE_SAVES_KEPT} newest, each sealed and equal to the world of its save`,async()=>{
 const {file}=await freshWorld(),store=new SQLiteStore(file);
 try{
  const world=structuredClone(store.load().checkpoint.world),written=[];
  for(let n=0;n<7;n++){tick(world);const {revision}=store.commit(batch(store,world));store.save('cycle');written.push({revision,json:canonicalJson(world)});assert.equal(store.saved().kind,'cycle');}
  const rows=store.db.prepare('SELECT seq,revision,runId,waveId,wave,gameMs,sha256,json FROM cycle_saves ORDER BY seq').all();assert.equal(rows.length,CYCLE_SAVES_KEPT);
  const maxSeq=Number(store.db.prepare('SELECT max(seq) m FROM cycle_saves').get().m);assert.deepEqual(rows.map(r=>Number(r.seq)),Array.from({length:CYCLE_SAVES_KEPT},(_,k)=>maxSeq-CYCLE_SAVES_KEPT+1+k));
  rows.forEach((row,k)=>{const expected=written[7-CYCLE_SAVES_KEPT+k];assert.equal(row.revision,expected.revision);assert.equal(row.json,expected.json);assert.equal(row.sha256,sha(row.json));assert.equal(row.runId,world.runId);assert.equal(row.waveId,world.waveId);assert.equal(row.wave,world.wave);assert.equal(row.gameMs,JSON.parse(row.json).gameMs);});
  assert.equal(store.db.prepare('SELECT kind FROM world').get().kind,'cycle');
 }finally{store.close();}
});

// 8.3b V1 (TB4): the reward ledger and item projections are gone from the port; a batch that still carries either key is refused whole.
test('rewardInserts and itemLocations are no longer batch keys: such a batch is refused and changes nothing',async()=>{
 const {file}=await freshWorld(),store=new SQLiteStore(file);
 try{
  const before=store.load(),world=structuredClone(before.checkpoint.world);tick(world);assert.equal('itemLocations' in before,false,'StoreLoad has no item projection');
  const reward={eventId:'refused-reward',kind:'task',runId:world.runId,waveId:null,enemyId:null,unit:'coins',amount:999,shares:[],reserveBefore:0,reserveAfter:0,itemIds:[]};
  for(const extra of [{rewardInserts:[reward]},{rewardInserts:[]},{itemLocations:[]}]){assert.throws(()=>store.commit({...batch(store,world),...extra}),error=>error.outcome==='not-committed',Object.keys(extra)[0]);assert.deepEqual(store.load(),before);}
  assert.deepEqual(tables(store.db),V5_TABLES);
  assert.equal(store.commit(batch(store,world)).revision,before.checkpoint.revision+1,'the same batch without the removed keys is accepted');
 }finally{store.close();}
});

// Rebuild a schema-4 database from the migration DDL with the world (and identities) of a fresh schema-5 database.
function schema4(sourceFile,{rewards=[],receipts=[],custody=[],world:edit}={}){
 const src=new DatabaseSync(sourceFile,{readOnly:true}),dir=fixture(),file=join(dir,'world.sqlite'),db=new DatabaseSync(file);
 try{
  const row=src.prepare('SELECT * FROM world').get(),world=JSON.parse(row.json);edit?.(world);const json=canonicalJson(world);
  db.exec('PRAGMA journal_mode=WAL');db.exec(MIGRATION_SQL.schema);db.exec(MIGRATION_SQL.generalizedSchema);db.exec(MIGRATION_SQL.runOutcomeSchema);db.exec(MIGRATION_SQL.adminControlSchema);
  const ids=[['foundation-v1',MIGRATION_SQL.schema],['foundation-v2',MIGRATION_SQL.generalizedSchema],['run-outcome-integrity-v3',MIGRATION_SQL.runOutcomeSchema],['admin-control-integrity-v4',MIGRATION_SQL.adminControlSchema]];
  ids.forEach(([id,sql],k)=>db.prepare('INSERT INTO schema_migrations VALUES(?,?,?,?)').run(k+1,1,id,sha(sql)));db.exec('PRAGMA user_version=4');
  db.prepare('INSERT INTO world VALUES(1,1,?,?,?,?)').run(row.revision,row.savedWallMs,world.gameMs,json);
  for(const i of src.prepare('SELECT * FROM identities').all())db.prepare('INSERT INTO identities VALUES(?,?,?)').run(i.provider,i.providerUserId,i.playerId);
  for(const i of world.items)db.prepare('INSERT INTO item_locations VALUES(?,?,?,?,?,?)').run(i.id,i.ownerId,i.location.kind,'container',row.revision,canonicalJson(i.location));
  for(const r of src.prepare('SELECT * FROM command_receipts ORDER BY rowid').all())db.prepare('INSERT INTO command_receipts VALUES(?,?,?,?)').run(r.commandId,r.actorKey,r.payloadHash,r.resultJson);
  for(const r of receipts)db.prepare('INSERT INTO command_receipts VALUES(?,?,?,?)').run(r.commandId,r.actorKey,r.payloadHash,canonicalJson(r.result));
  for(const e of src.prepare('SELECT * FROM custody_events ORDER BY rowid').all())db.prepare('INSERT INTO custody_events VALUES(?,?,?,?)').run(e.eventId,e.itemId,e.ownerId,e.json);
  for(const e of custody)db.prepare('INSERT INTO custody_events VALUES(?,?,?,?)').run(e.id,e.itemId,e.ownerId,canonicalJson(e));
  for(const a of src.prepare('SELECT * FROM admin_audit ORDER BY rowid').all())db.prepare('INSERT INTO admin_audit VALUES(?,?,?)').run(a.eventId,a.requestId,a.json);
  for(const r of rewards)db.prepare('INSERT INTO reward_events VALUES(?,?,?,?)').run(r.eventId,r.enemyId,r.waveId,canonicalJson(r));
  return {dir,file,world};
 }finally{src.close();db.close();}
}
const reward=(world,eventId,patch={})=>({eventId,kind:'task',runId:world.runId,waveId:world.waveId,enemyId:null,unit:'none',amount:0,shares:[],reserveBefore:0,reserveAfter:0,itemIds:[],...patch});

// Epic 9 ticket 2: a schema-5 world saved before the run/legacy split is copied once when opened with config, and never without config.
test('a schema-5 world without progressionEpoch gets one run-legacy-split copy when opened with config',async()=>{
 const fresh=await freshWorld(),db=new DatabaseSync(fresh.file);
 const raw=JSON.parse(db.prepare('SELECT json FROM world WHERE id=1').get().json);delete raw.progressionEpoch;const json=canonicalJson(raw);
 db.prepare('UPDATE world SET json=?,sha256=? WHERE id=1').run(json,sha(json));db.close();
 const copies=()=>readdirSync(fresh.dir).filter(n=>/^world.sqlite.before-run-legacy-split-[0-9a-f-]{36}.sqlite$/.test(n));
 const plain=new SQLiteStore(fresh.file);plain.close();assert.equal(copies().length,0,'opened without config makes no copy');
 const configured=new SQLiteStore(fresh.file,undefined,loadGameConfig(JSON.parse(readFileSync('config/game.json','utf8'))));configured.close();
 assert.equal(copies().length,1);
 const copy=new DatabaseSync(join(fresh.dir,copies()[0]),{readOnly:true});try{assert.equal(copy.prepare('PRAGMA user_version').get().user_version,5);assert.equal(JSON.parse(copy.prepare('SELECT json FROM world').get().json).progressionEpoch,undefined);}finally{copy.close();}
});

test('schema 4 migrates to 5 behind a VACUUM INTO copy: ledger dropped, windows trimmed, file smaller',async()=>{
 const fresh=await freshWorld(),t=templates(fresh.file),world=JSON.parse(new DatabaseSync(fresh.file,{readOnly:true}).prepare('SELECT json FROM world').get().json);
 const big='x'.repeat(400),v4=schema4(fresh.file,{rewards:Array.from({length:3000},(_,n)=>reward(world,'reward-v4-'+n,{note:big})),receipts:Array.from({length:1500},(_,n)=>receiptAs(t,n)),custody:Array.from({length:30},(_,n)=>custodyAs(t,n))});
 const sizeBefore=statSync(v4.file).size,store=new SQLiteStore(v4.file);let migrated;
 try{
  const db=store.db;assert.equal(db.prepare('PRAGMA user_version').get().user_version,5);assert.deepEqual(tables(db),V5_TABLES);
  assert.equal(count(db,'command_receipts'),1000);assert.equal(store.findReceipt('sim:store-v5-1499').commandId,'sim:store-v5-1499');assert.equal(store.findReceipt('sim:store-v5-0'),null);
  assert.equal(count(db,'custody_events','itemId=?',t.custody.itemId),20);assert.deepEqual(store.custody(t.custody.itemId).map(e=>e.id),Array.from({length:20},(_,k)=>custodyAs(t,10+k).id));
  const row=db.prepare('SELECT kind,sha256,json FROM world').get();assert.equal(row.kind,'migration');assert.equal(row.sha256,sha(row.json));assert.equal(store.saved().kind,'migration');
  migrated=store.load().checkpoint.world;assert.equal(canonicalJson(migrated),canonicalJson(v4.world));
 }finally{store.close();}
 const copies=readdirSync(v4.dir).filter(n=>/^world\.sqlite\.before-lighten-v5-[0-9a-f-]{36}\.sqlite$/.test(n));assert.equal(copies.length,1);
 const copy=new DatabaseSync(join(v4.dir,copies[0]),{readOnly:true});try{assert.equal(copy.prepare('PRAGMA user_version').get().user_version,4);assert.equal(count(copy,'reward_events'),3000);assert.equal(count(copy,'command_receipts'),1500+count(new DatabaseSync(fresh.file,{readOnly:true}),'command_receipts'));}finally{copy.close();}
 assert.ok(statSync(v4.file).size<sizeBefore,`${statSync(v4.file).size} < ${sizeBefore}`);
 const reopened=new SQLiteStore(v4.file);try{assert.equal(canonicalJson(reopened.load().checkpoint.world),canonicalJson(migrated));assert.equal(readdirSync(v4.dir).filter(n=>n.includes('.before-lighten-v5-')).length,1,'a schema-5 open makes no second copy');}finally{reopened.close();}
});

test('migration backfills hdKillEventIds of a Hero Defense world from its TD handoff and HD kill rows; without the handoff it refuses',async()=>{
 const raw=JSON.parse(readFileSync('config/game.json','utf8'));raw.phases.preparationGameMs=50;raw.phases.tdBuildGameMs=50;Object.assign(raw.difficulty,{baseBudget:1,waveGrowth:0,playerGrowth:0,powerMin:1,powerMax:1,minWaveIncrease:0,mixVarietyGrowth:0,enemyHpGrowth:0,enemyDamageGrowth:0,enemySpeedGrowth:0});raw.combat.spawnIntervalGameMs=50;
 for(const enemy of raw.combat.enemies){enemy.threatCost=1;enemy.hp=1000;enemy.speed=1000;enemy.damage=1;enemy.ballisticResistance=0;}
 const fresh=await freshWorld(loadGameConfig(raw),s=>s.run.phase==='hero-defense');
 const hd=JSON.parse(new DatabaseSync(fresh.file,{readOnly:true}).prepare('SELECT json FROM world').get().json);assert.equal(hd.phase,'hero-defense');assert.ok(hd.tdOutcome,'natural TD handoff');
 const strip=w=>{delete w.hdKillEventIds;},handoff=reward(hd,hd.tdOutcome.transitionId,{kind:'td-handoff'}),kills=['hdkill_b','hdkill_a'].map(id=>reward(hd,id,{kind:'kill',enemyId:'e-'+id})),other=reward(hd,'hdkill_c',{kind:'kill',waveId:'other-wave'});
 const v4=schema4(fresh.file,{world:strip,rewards:[handoff,...kills,other]}),store=new SQLiteStore(v4.file);
 try{assert.deepEqual(store.load().checkpoint.world.hdKillEventIds,['hdkill_a','hdkill_b']);assert.equal(store.db.prepare('PRAGMA user_version').get().user_version,5);}finally{store.close();}
 const missing=schema4(fresh.file,{world:strip,rewards:kills});assert.throws(()=>new SQLiteStore(missing.file),/STORAGE_INVALID/);
 const untouched=new DatabaseSync(missing.file,{readOnly:true});try{assert.equal(untouched.prepare('PRAGMA user_version').get().user_version,4,'a refused migration leaves schema 4');assert.equal(count(untouched,'reward_events'),2);}finally{untouched.close();}
});
