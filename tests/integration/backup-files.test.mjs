import test from 'node:test';import assert from 'node:assert/strict';import {copyFileSync,existsSync,mkdirSync,readdirSync,readFileSync,statSync,unlinkSync,utimesSync,writeFileSync} from 'node:fs';import {join} from 'node:path';import {createHash} from 'node:crypto';import {DatabaseSync} from 'node:sqlite';import {moduleAt,fixture,root} from '../helpers.mjs';
const files=await moduleAt('src/infrastructure/backup-files.ts');
const {backupDatabaseFile,verifyBackup,readBackupMetadata,restoreBackup,OpsError}=files;
const {probeSchemaVersion,SCHEMA_VERSION}=await moduleAt('src/infrastructure/migrations.ts');
const {acquireProcessLock}=await moduleAt('src/infrastructure/process-lock.ts');
const v1Fixture=join(root,'tests/fixtures/original-v1/accepted-moving.sqlite');
const identity={appVersion:'0.0.0-test',buildChecksum:'b'.repeat(64),configChecksum:'c'.repeat(64)};
const sha=file=>createHash('sha256').update(readFileSync(file)).digest('hex');
const codeOf=e=>e instanceof OpsError?e.code:e.message;
const snapshot=db=>({master:db.prepare('SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY name').all(),version:db.prepare('PRAGMA user_version').get(),migrations:db.prepare('SELECT * FROM schema_migrations').all(),world:db.prepare('SELECT * FROM world').all()});
function rewriteMetadata(file,patch){const meta=JSON.parse(readFileSync(file+'.metadata.json','utf8'));writeFileSync(file+'.metadata.json',JSON.stringify({...meta,...patch})+'\n');}

async function durable(){
 const {SQLiteStore}=await moduleAt('src/infrastructure/sqlite-store.ts');const {createEngine}=await moduleAt('src/application/engine.ts');const {loadGameConfig}=await moduleAt('src/domain/config.ts');
 const config=loadGameConfig(JSON.parse(readFileSync('config/game.json','utf8')));const dir=fixture(),file=join(dir,'world.sqlite');const wall=1000000;const clock={wallNow:()=>wall,monotonicNow:()=>0};
 const store=new SQLiteStore(file);const engine=await createEngine({store,config,clock,testMode:true});
 const ctx={kind:'simulator',actorId:'sim:backup-files',commandId:'sim:backup-join',receivedWallMs:wall};
 return {dir,file,store,engine,ctx,SQLiteStore};
}
// 8.3a (T4): the join is accepted in memory; the test copies the file, so it saves with its own store first.
async function joinPlayer(f){const reply=await f.engine.dispatch(f.ctx,{type:'join',displayName:'Ира'});assert.equal(reply.ok,true);f.store.save('stage');}
async function makeBackup(){const f=await durable();await joinPlayer(f);await f.engine.close();const dest=join(fixture(),'backup.sqlite');await backupDatabaseFile(f.file,dest,identity,'offline');return dest;}

test('offline backup of a v1 fixture keeps the source untouched and verifies without sidecars',async()=>{
 const manifest=JSON.parse(readFileSync(join(root,'tests/fixtures/original-v1/manifest.json'),'utf8'));const expected=manifest.fixtures.find(f=>f.file==='accepted-moving.sqlite').sha256;
 assert.equal(sha(v1Fixture),expected);
 const source=join(fixture(),'accepted-moving.sqlite');copyFileSync(v1Fixture,source);
 const dest=join(fixture(),'backup-v1.sqlite');const metadata=await backupDatabaseFile(source,dest,identity,'offline');
 assert.equal(metadata.schemaVersion,1);assert.equal(metadata.kind,'offline');
 assert.equal(sha(source),expected);
 const db=new DatabaseSync(source);try{assert.equal(db.prepare('PRAGMA user_version').get().user_version,1);assert.equal(db.prepare('SELECT count(*) n FROM schema_migrations').get().n,1);}finally{db.close();}
 const summary=verifyBackup(dest);assert.equal(summary.metadata.schemaVersion,1);
 assert.equal(sha(dest),metadata.databaseChecksum);
 assert.equal(existsSync(dest+'-wal'),false);assert.equal(existsSync(dest+'-shm'),false);
});

test('raw main-file copy misses a WAL-only commit; node:sqlite backup includes it',async()=>{
 const f=await durable();
 try{
  f.store.db.exec('PRAGMA wal_autocheckpoint=0');
  await joinPlayer(f);
  assert.ok(statSync(f.file+'-wal').size>0);
  const live=f.store.load().checkpoint.revision;
  const raw=join(fixture(),'world.sqlite');copyFileSync(f.file,raw);
  let rawRevision=null;
  try{const s=new f.SQLiteStore(raw);try{rawRevision=s.load().checkpoint?.revision??0;}finally{s.close();}}catch{rawRevision=null;}
  assert.ok(rawRevision===null||rawRevision!==live);
  const offline=await backupDatabaseFile(f.file,join(fixture(),'backup-wal.sqlite'),identity,'offline');
  assert.equal(offline.revision,live);
  const online=await f.store.backup(join(fixture(),'backup-online.sqlite'));
  assert.equal(online.revision,live);
 }finally{await f.engine.close();}
});

test('backup refuses a missing source, a newer schema and an existing destination without changing data',async()=>{
 await assert.rejects(backupDatabaseFile(join(fixture(),'missing.sqlite'),join(fixture(),'x.sqlite'),identity,'offline'),e=>codeOf(e)==='NO_WORLD');
 const newer=join(fixture(),'newer.sqlite');copyFileSync(v1Fixture,newer);
 const db=new DatabaseSync(newer);db.exec(`PRAGMA user_version=${SCHEMA_VERSION+1}`);const before=snapshot(db);db.close();
 const hashBefore=sha(newer);
 await assert.rejects(backupDatabaseFile(newer,join(fixture(),'newer-backup.sqlite'),identity,'offline'),e=>codeOf(e)==='SCHEMA_NEWER');
 const check=new DatabaseSync(newer);try{assert.deepEqual(snapshot(check),before);}finally{check.close();}
 assert.equal(sha(newer),hashBefore);
 const source=join(fixture(),'source.sqlite');copyFileSync(v1Fixture,source);
 const destination=join(fixture(),'taken.sqlite');writeFileSync(destination,'existing-sentinel',{flag:'wx'});
 await assert.rejects(backupDatabaseFile(source,destination,identity,'offline'),e=>codeOf(e)==='BACKUP_EXISTS');
 assert.equal(readFileSync(destination,'utf8'),'existing-sentinel');
});

test('verify refuses missing or garbled metadata',async()=>{
 const missing=await makeBackup();unlinkSync(missing+'.metadata.json');
 assert.throws(()=>verifyBackup(missing),e=>codeOf(e)==='BACKUP_METADATA_INVALID');
 const garbled=await makeBackup();writeFileSync(garbled+'.metadata.json','{not json');
 assert.throws(()=>verifyBackup(garbled),e=>codeOf(e)==='BACKUP_METADATA_INVALID');
});

test('verify refuses a flipped byte before any restore',async()=>{
 const dest=await makeBackup();const bytes=readFileSync(dest);bytes[bytes.length-100]^=0xff;writeFileSync(dest,bytes);
 assert.throws(()=>verifyBackup(dest),e=>codeOf(e)==='BACKUP_CHECKSUM_MISMATCH');
});

test('verify refuses a newer metadata schema and a logically corrupt backup',async()=>{
 const newer=await makeBackup();rewriteMetadata(newer,{schemaVersion:SCHEMA_VERSION+1});
 assert.throws(()=>verifyBackup(newer),e=>codeOf(e)==='BACKUP_SCHEMA_NEWER');
 const corrupt=await makeBackup();const db=new DatabaseSync(corrupt);db.exec(`UPDATE world SET json='{"stateVersion":1,"gameMs":-1}'`);db.close();
 rewriteMetadata(corrupt,{databaseChecksum:sha(corrupt)});
 assert.throws(()=>verifyBackup(corrupt),e=>codeOf(e)==='BACKUP_INVALID');
});

test('restore moves the world, WAL and SHM aside by hash and places the verified copy',async()=>{
 const backup=await makeBackup();const dataDir=fixture();const world=join(dataDir,'world.sqlite');
 copyFileSync(v1Fixture,world);writeFileSync(world+'-wal','synthetic-wal-sentinel');writeFileSync(world+'-shm','synthetic-shm-sentinel');
 const before={world:sha(world),wal:sha(world+'-wal'),shm:sha(world+'-shm')};
 const result=restoreBackup({dataDir,backupFile:backup,identity,allowBuildMismatch:false});
 assert.notEqual(result.replacedDirectory,null);
 assert.equal(sha(join(result.replacedDirectory,'world.sqlite')),before.world);
 assert.equal(sha(join(result.replacedDirectory,'world.sqlite-wal')),before.wal);
 assert.equal(sha(join(result.replacedDirectory,'world.sqlite-shm')),before.shm);
 assert.equal(sha(world),readBackupMetadata(backup).databaseChecksum);
});

test('restore refuses a live owner, build, config and newer-schema mismatches without moving files',async()=>{
 const backup=await makeBackup();const dataDir=fixture();const world=join(dataDir,'world.sqlite');copyFileSync(v1Fixture,world);const before=sha(world);
 const release=acquireProcessLock(dataDir);
 try{assert.throws(()=>restoreBackup({dataDir,backupFile:backup,identity,allowBuildMismatch:false}),e=>e.message==='OWNER_LIVE');}finally{release();}
 assert.equal(sha(world),before);
 assert.throws(()=>restoreBackup({dataDir,backupFile:backup,identity:{...identity,buildChecksum:'d'.repeat(64)},allowBuildMismatch:false}),e=>codeOf(e)==='BACKUP_BUILD_MISMATCH');
 assert.equal(sha(world),before);
 assert.throws(()=>restoreBackup({dataDir,backupFile:backup,identity:{...identity,configChecksum:'e'.repeat(64)},allowBuildMismatch:false}),e=>codeOf(e)==='BACKUP_CONFIG_MISMATCH');
 assert.equal(sha(world),before);
 const newer=await makeBackup();rewriteMetadata(newer,{schemaVersion:SCHEMA_VERSION+1});
 assert.throws(()=>restoreBackup({dataDir,backupFile:newer,identity,allowBuildMismatch:false}),e=>codeOf(e)==='BACKUP_SCHEMA_NEWER');
 assert.equal(sha(world),before);
 const allowed=restoreBackup({dataDir,backupFile:backup,identity:{...identity,buildChecksum:'d'.repeat(64)},allowBuildMismatch:true});
 assert.notEqual(allowed.replacedDirectory,null);
 assert.equal(sha(world),readBackupMetadata(backup).databaseChecksum);
});

test('restore into an empty data directory reports no replaced directory',async()=>{
 const backup=await makeBackup();const dataDir=fixture();
 const result=restoreBackup({dataDir,backupFile:backup,identity,allowBuildMismatch:false});
 assert.equal(result.replacedDirectory,null);
 assert.equal(sha(join(dataDir,'world.sqlite')),readBackupMetadata(backup).databaseChecksum);
});

test('online store backup writes format-1 metadata that verifies',async()=>{
 const f=await durable();
 try{
  await joinPlayer(f);
  const dest=join(fixture(),'online.sqlite');const result=await f.store.backup(dest);
  const meta=readBackupMetadata(dest);
  assert.equal(meta.kind,'online');assert.equal(meta.format,1);assert.equal(meta.revision,result.revision);
  const summary=verifyBackup(dest);assert.equal(summary.players,1);
 }finally{await f.engine.close();}
});

test('probeSchemaVersion is null for a missing file, current for a v4 world and 1 for a v1 copy',async()=>{
 const missing=join(fixture(),'missing.sqlite');
 assert.equal(probeSchemaVersion(missing),null);assert.equal(existsSync(missing),false);
 const f=await durable();await joinPlayer(f);await f.engine.close();
 assert.equal(probeSchemaVersion(f.file),SCHEMA_VERSION);
 const v1=join(fixture(),'v1.sqlite');copyFileSync(v1Fixture,v1);
 assert.equal(probeSchemaVersion(v1),1);
});

test('restore of a verified backup placed as DATA_DIR/world.sqlite itself keeps a world with the metadata checksum',async()=>{
 const backup=await makeBackup();const dataDir=fixture();const world=join(dataDir,'world.sqlite');
 copyFileSync(backup,world);copyFileSync(backup+'.metadata.json',world+'.metadata.json');
 const expected=readBackupMetadata(world).databaseChecksum;
 const result=restoreBackup({dataDir,backupFile:world,identity,allowBuildMismatch:false});
 assert.equal(existsSync(world),true);
 assert.equal(sha(world),expected);
 assert.notEqual(result.replacedDirectory,null);
});

test('a checksum failure during restore leaves the original world.sqlite in place with no replaced directory',async()=>{
 const backup=await makeBackup();const dataDir=fixture();const world=join(dataDir,'world.sqlite');
 copyFileSync(v1Fixture,world);const before=sha(world);
 const bytes=readFileSync(backup);bytes[bytes.length-100]^=0xff;writeFileSync(backup,bytes);
 assert.throws(()=>restoreBackup({dataDir,backupFile:backup,identity,allowBuildMismatch:false}),e=>codeOf(e)==='BACKUP_CHECKSUM_MISMATCH');
 assert.equal(sha(world),before);
 assert.deepEqual(readdirSync(dataDir).filter(name=>name.startsWith('replaced-')),[]);
 assert.deepEqual(readdirSync(dataDir).filter(name=>name.startsWith('.restore-')),[]);
});

test('offline backup of a WAL database with a missing -shm keeps every WAL-committed row',async()=>{
 const f=await durable();
 try{
  f.store.db.exec('PRAGMA wal_autocheckpoint=0');
  await joinPlayer(f);
  assert.ok(statSync(f.file+'-wal').size>0);
  const live=f.store.load().checkpoint.revision;
  const crashed=fixture();
  copyFileSync(f.file,join(crashed,'world.sqlite'));
  copyFileSync(f.file+'-wal',join(crashed,'world.sqlite-wal'));
  assert.equal(existsSync(join(crashed,'world.sqlite-shm')),false);
  const dest=join(fixture(),'backup-no-shm.sqlite');
  const metadata=await backupDatabaseFile(join(crashed,'world.sqlite'),dest,identity,'offline');
  assert.equal(metadata.revision,live);
  const summary=verifyBackup(dest);
  assert.equal(summary.players,1);assert.equal(summary.metadata.revision,live);
 }finally{await f.engine.close();}
});

// 8.3a P5 (D9, D3, U2): online copies rotate, temporaries of interrupted operations go, and ops restore --save (custody cleared, D18 option a).
const {pruneOnlineBackups,removeStaleTemporaries,listCycleSaves,restoreCycleSave}=files;
const {acquireProcessLock:lockDir}=await moduleAt('src/infrastructure/process-lock.ts');
test('online copies keep the newest three with their metadata; offline copies are never removed',()=>{
 const dir=fixture();const names=[1,2,3,4,5].map(n=>'world-2026110'+n+'T000000Z-online.sqlite');
 for(const n of names){writeFileSync(join(dir,n),'x');writeFileSync(join(dir,n+'.metadata.json'),'{}');}
 const offline='world-20261101T000000Z-offline.sqlite';writeFileSync(join(dir,offline),'x');writeFileSync(join(dir,offline+'.metadata.json'),'{}');
 assert.deepEqual(pruneOnlineBackups(dir),names.slice(0,2));
 const kept=[...names.slice(2),offline].flatMap(n=>[n,n+'.metadata.json']);
 assert.deepEqual(readdirSync(dir).sort(),kept.sort());
});

test('stale temporaries of interrupted operations are removed; fresh and foreign entries stay',()=>{
 const dir=fixture(),backups=join(dir,'backups');mkdirSync(backups);const now=Date.now(),old=new Date(now-3_600_000);
 const staleDir=join(backups,'.friends-defense-backup-aaaaaa');mkdirSync(staleDir);utimesSync(staleDir,old,old);
 const freshDir=join(backups,'.friends-defense-verify-bbbbbb');mkdirSync(freshDir);
 const staleRestore=join(dir,'.restore-a1b2c3.sqlite');writeFileSync(staleRestore,'x');utimesSync(staleRestore,old,old);
 const foreign=join(dir,'.friends-defense-other');writeFileSync(foreign,'x');utimesSync(foreign,old,old);
 assert.equal(removeStaleTemporaries(dir,now),2);
 assert.equal(existsSync(staleDir),false);assert.equal(existsSync(freshDir),true);assert.equal(existsSync(staleRestore),false);assert.equal(existsSync(foreign),true);
});

const tickWorld=w=>{w.gameMs+=50;w.lastObservedWallMs+=50;};
const batchOf=(store,world,inserts={})=>({expectedRevision:store.load().checkpoint.revision,checkpoint:{stateVersion:1,world,savedWallMs:world.lastObservedWallMs,gameMs:world.gameMs},identityInserts:[],receiptInserts:[],custodyInserts:[],auditInserts:[],...inserts});
const rowsOf=(file,sql)=>{const db=new DatabaseSync(file,{readOnly:true});try{return db.prepare(sql).all();}finally{db.close();}};

test('cycle saves list newest first; restore replaces the world, clears receipts and custody; refusals keep the world',async()=>{
 const f=await durable();await joinPlayer(f);await f.engine.close();const dir=f.dir;
 const template=JSON.parse(rowsOf(f.file,'SELECT json FROM custody_events ORDER BY rowid LIMIT 1')[0].json);
 const itemId=template.itemId;
 const store=new f.SQLiteStore(f.file);
 // Save 1 (start of cycle): the item is alive.
 let world=structuredClone(store.load().checkpoint.world);assert.ok(world.items.some(i=>i.id===itemId),'the custody template item exists in the world');
 tickWorld(world);store.commit(batchOf(store,world));store.save('cycle');
 const aliveLocation=structuredClone(world.items.find(i=>i.id===itemId).location);
 // After save 1 the item is tombstoned; its lost custody row is saved (the case that blocked the restored item).
 world=structuredClone(store.load().checkpoint.world);tickWorld(world);
 const from=structuredClone(world.items.find(i=>i.id===itemId).location);
 world.items.find(i=>i.id===itemId).location={kind:'lost',eventId:'backup-restore-lost'};
 store.commit(batchOf(store,world,{custodyInserts:[{...structuredClone(template),id:'custody-backup-lost',from,to:{kind:'lost',eventId:'backup-restore-lost'},actorId:'system',cause:'run-reset'}]}));
 store.save('stage');
 world=structuredClone(store.load().checkpoint.world);tickWorld(world);store.commit(batchOf(store,world));store.save('cycle');
 const seqs=rowsOf(f.file,'SELECT seq FROM cycle_saves ORDER BY seq').map(r=>Number(r.seq));
 assert.equal(seqs.length,2);
 const listed=listCycleSaves(dir);assert.deepEqual(listed.map(s=>s.seq),[seqs[1],seqs[0]]);assert.equal(listed[0].wave,1);assert.ok(listed.every(s=>s.bytes>0&&/T/.test(s.createdAtUtc)));
 // Refusals: missing number, corrupted row, live owner.
 assert.throws(()=>restoreCycleSave({dataDir:dir,seq:99}),e=>codeOf(e)==='SAVE_NOT_FOUND');
 const db=new DatabaseSync(f.file);try{db.prepare("UPDATE cycle_saves SET json=json||' ' WHERE seq=?").run(seqs[0]);}finally{db.close();}
 assert.throws(()=>restoreCycleSave({dataDir:dir,seq:seqs[0]}),e=>codeOf(e)==='SAVE_INVALID');
 const fix=new DatabaseSync(f.file);try{fix.prepare("UPDATE cycle_saves SET json=substr(json,1,length(json)-1) WHERE seq=?").run(seqs[0]);}finally{fix.close();}
 const release=lockDir(dir);try{assert.throws(()=>restoreCycleSave({dataDir:dir,seq:seqs[0]}),e=>codeOf(e)==='OWNER_LIVE'||e.message==='OWNER_LIVE');}finally{release();}
 // Restore to save 1: the item is alive again, custody and receipts are cleared.
 const restored=restoreCycleSave({dataDir:dir,seq:seqs[0]});
 assert.equal(restored.seq,seqs[0]);assert.equal(existsSync(join(restored.replacedDirectory,'world.sqlite')),true);
 assert.equal(rowsOf(f.file,'SELECT count(*) n FROM custody_events')[0].n,0,'custody rows are cleared');
 assert.equal(rowsOf(f.file,'SELECT count(*) n FROM command_receipts')[0].n,0);
 assert.equal(rowsOf(f.file,'SELECT kind FROM world')[0].kind,'restore');
 assert.equal(rowsOf(f.file,'SELECT count(*) n FROM cycle_saves')[0].n,2,'the saves themselves stay');
 // The engine opens the restored world and the item moves again without a frozen store.
 const reopened=new f.SQLiteStore(f.file);
 let w2=structuredClone(reopened.load().checkpoint.world);const it=w2.items.find(i=>i.id===itemId);
 assert.deepEqual(it.location,aliveLocation);
 reopened.commit(batchOf(reopened,w2,{custodyInserts:[{...structuredClone(template),id:'custody-after-restore',from:structuredClone(it.location),to:structuredClone(it.location)}]}));
 assert.doesNotThrow(()=>reopened.save('stage'));
});

// 8.3a P5-2: audit rows written after the restored save fail the load check; restore trims them, older rows stay, and the store opens.
test('restore --save trims admin audit rows newer than the save; older rows stay and the restored store opens',async()=>{
 const {SQLiteStore}=await moduleAt('src/infrastructure/sqlite-store.ts');const {createEngine}=await moduleAt('src/application/engine.ts');const {gameplayDomains}=await moduleAt('src/application/gameplay.ts');const {loadGameConfig}=await moduleAt('src/domain/config.ts');
 const config=loadGameConfig(JSON.parse(readFileSync(join(root,'config/game.json'),'utf8')));
 const dir=fixture(),file=join(dir,'world.sqlite');let wall=1_000_000,mono=0;
 const store=new SQLiteStore(file);const engine=await createEngine({store,config,clock:{wallNow:()=>wall,monotonicNow:()=>mono},testMode:true,domains:gameplayDomains()});
 const step=async n=>{for(let i=0;i<n;i++){wall+=50;mono+=50;await engine.advance(wall,mono);}};
 const audit=()=>rowsOf(file,'SELECT requestId FROM admin_audit ORDER BY rowid').map(r=>r.requestId);
 let seq;
 try{
  const joined=await engine.dispatch({kind:'simulator',actorId:'sim:p5-audit',commandId:'sim:p5-audit-join',receivedWallMs:wall},{type:'join',displayName:'Аудит'});assert.equal(joined.ok,true);
  const before=await engine.dispatch({kind:'admin',actorId:'admin',commandId:'admin:p5-before-save',receivedWallMs:wall},{type:'admin-time',speed:2});assert.equal(before.ok,true,JSON.stringify(before));
  await step(20);store.save('cycle');
  seq=Number(rowsOf(file,'SELECT max(seq) s FROM cycle_saves')[0].s);
  // Activity after the save: an admin operation at a later game time, then ordinary play.
  await step(20);
  const after=await engine.dispatch({kind:'admin',actorId:'admin',commandId:'admin:p5-after-save',receivedWallMs:wall},{type:'admin-time',speed:1});assert.equal(after.ok,true,JSON.stringify(after));
  await step(20);store.save('stage');
  assert.deepEqual(audit(),['admin:p5-before-save','admin:p5-after-save']);
 }finally{await engine.close();}
 const restored=restoreCycleSave({dataDir:dir,seq});
 assert.deepEqual(audit(),['admin:p5-before-save'],'only the rows written after the save are trimmed');
 assert.equal(existsSync(join(restored.replacedDirectory,'world.sqlite')),true,'the full previous database stays in replaced-*');
 assert.doesNotThrow(()=>{const reopened=new SQLiteStore(file);reopened.load();reopened.close?.();});
});

// 8.3a R1 (review M1): restoring an older save unlinks the players who joined later; restoring a newer save afterwards takes their links
// back from replaced-* and the service opens the world. With no copy holding the links, the restore is refused before any change.
test('two restore --save in a row (older, then newer) leave a world the service opens; without the links the newer one is refused unchanged',{timeout:120000},async()=>{
 const {rmSync}=await import('node:fs');
 const {SQLiteStore}=await moduleAt('src/infrastructure/sqlite-store.ts');const {createEngine}=await moduleAt('src/application/engine.ts');const {gameplayDomains}=await moduleAt('src/application/gameplay.ts');const {loadGameConfig}=await moduleAt('src/domain/config.ts');
 const config=loadGameConfig(JSON.parse(readFileSync(join(root,'config/game.json'),'utf8')));
 const dir=fixture(),file=join(dir,'world.sqlite');let wall=1_000_000,mono=0;
 const store=new SQLiteStore(file);const engine=await createEngine({store,config,clock:{wallNow:()=>wall,monotonicNow:()=>mono},testMode:true,domains:gameplayDomains()});
 const step=async n=>{for(let i=0;i<n;i++){wall+=50;mono+=50;await engine.advance(wall,mono);}};
 const links=()=>rowsOf(file,'SELECT provider,providerUserId,playerId FROM identities ORDER BY playerId').map(r=>({...r}));
 const replaced=()=>readdirSync(dir).filter(n=>n.startsWith('replaced-'));
 const opens=async()=>{const s=new SQLiteStore(file);const e=await createEngine({store:s,config,clock:{wallNow:()=>wall,monotonicNow:()=>mono},testMode:true,domains:gameplayDomains()});const players=e.publicSnapshot().players.length;await e.close();return players;};
 let older,newer,both;
 try{
  assert.equal((await engine.dispatch({kind:'simulator',actorId:'sim:r1-first',commandId:'sim:r1-first-join',receivedWallMs:wall},{type:'join',displayName:'Первый'})).ok,true);
  await step(10);store.save('cycle');older=Number(rowsOf(file,'SELECT max(seq) s FROM cycle_saves')[0].s);
  assert.equal((await engine.dispatch({kind:'simulator',actorId:'sim:r1-second',commandId:'sim:r1-second-join',receivedWallMs:wall},{type:'join',displayName:'Второй'})).ok,true);
  await step(10);store.save('cycle');newer=Number(rowsOf(file,'SELECT max(seq) s FROM cycle_saves')[0].s);
  both=links();assert.equal(both.length,2);
 }finally{await engine.close();}
 assert.deepEqual(listCycleSaves(dir).map(s=>[s.seq,s.restorable]),[[newer,true],[older,true]]);
 // Older first: the second player is unlinked; the previous database, with both links, stays in replaced-*.
 restoreCycleSave({dataDir:dir,seq:older,config});
 assert.equal(links().length,1);assert.equal(await opens(),1);
 assert.deepEqual(listCycleSaves(dir).map(s=>[s.seq,s.restorable]),[[newer,true],[older,true]],'the newer save stays restorable through replaced-*');
 // Then newer: the missing link comes back from replaced-*, and the service opens the world with both players.
 restoreCycleSave({dataDir:dir,seq:newer,config});
 assert.deepEqual(links(),both,'the same account links as before the first restore');
 assert.equal(await opens(),2);
 // Without any copy holding the link (the operator removed replaced-*), the newer save is listed as not restorable and refused unchanged.
 restoreCycleSave({dataDir:dir,seq:older,config});
 for(const name of replaced())rmSync(join(dir,name),{recursive:true,force:true});
 assert.deepEqual(listCycleSaves(dir).map(s=>[s.seq,s.restorable]),[[newer,false],[older,true]]);
 const image=()=>Object.fromEntries(['world','identities','command_receipts','custody_events','admin_audit','cycle_saves'].map(t=>[t,rowsOf(file,'SELECT * FROM '+t+' ORDER BY rowid')]));
 const before=image();
 assert.throws(()=>restoreCycleSave({dataDir:dir,seq:newer,config}),e=>codeOf(e)==='SAVE_UNLOADABLE');
 assert.deepEqual(image(),before,'the refused restore changes nothing');assert.deepEqual(replaced(),[],'and copies nothing');
 assert.equal(await opens(),1);
});

// 8.3a R1 (review M1): a restore whose result fails the service's open check is refused by the dry run, before any copy or change.
test('restore --save refuses a save the open check would reject and leaves the database and replaced-* untouched',{timeout:120000},async()=>{
 const f=await durable();await joinPlayer(f);f.store.save('cycle');await f.engine.close();const dir=f.dir;
 const seq=Number(rowsOf(f.file,'SELECT max(seq) s FROM cycle_saves')[0].s);
 // A trigger that adds a link of a player outside the save whenever receipts are cleared: the restored database would fail the open
 // check (an unknown schema object and a link without a player), so the dry run refuses it.
 const db=new DatabaseSync(f.file);try{db.exec("CREATE TRIGGER r1_extra AFTER DELETE ON command_receipts BEGIN INSERT OR IGNORE INTO identities VALUES('simulator','sim:r1-ghost','ghost-player'); END;");}finally{db.close();}
 const image=()=>Object.fromEntries(['world','identities','command_receipts','custody_events','admin_audit','cycle_saves'].map(t=>[t,rowsOf(f.file,'SELECT * FROM '+t+' ORDER BY rowid')]));
 const before=image();
 assert.throws(()=>restoreCycleSave({dataDir:dir,seq}),e=>codeOf(e)==='SAVE_UNLOADABLE');
 assert.deepEqual(image(),before);assert.deepEqual(readdirSync(dir).filter(n=>n.startsWith('replaced-')),[]);
});
