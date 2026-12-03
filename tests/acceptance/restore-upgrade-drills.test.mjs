import test from 'node:test';
import assert from 'node:assert/strict';
import {copyFileSync,mkdtempSync,readFileSync,readdirSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {root,waitFor} from '../helpers.mjs';
import {createDrillApp,durableImage,assertDurablePrefix,assertImageEqual,quiescentView,writeDrillReceipt,runGearScenario,runRewardScenario,IMMUTABLE_TABLES} from './fault-drill-harness.mjs';
import {tuneConfig,coord} from './cycle-driver.mjs';

// Package G: legacy upgrade, rerun, newer-schema and isolated restore drills on dist (test code only).
const sha256=file=>createHash('sha256').update(readFileSync(file)).digest('hex');
const LEGACY_DIR=join(root,'tests','fixtures','original-v1');
const LEGACY_ENTRY=JSON.parse(readFileSync(join(LEGACY_DIR,'manifest.json'),'utf8')).fixtures.find(f=>f.name==='accepted-moving');
const migrationIds=image=>Object.values(image.rows.schema_migrations).map(t=>JSON.parse(t).migrationId);
const preMigrationCopies=dir=>readdirSync(dir).filter(n=>n.startsWith('world.sqlite.before-')).sort();
const waitExit=instance=>waitFor(()=>instance.child.exitCode!==null||instance.child.signalCode!==null,45000);
const tuneRewards=raw=>tuneConfig(raw,'victory').config;

// Pre-update style backup of the source, verification, then an isolated DATA_DIR restored from that backup (not launched yet).
async function isolatedRestore(source,tune){
 const backup=source.ops(['backup','--config-env='+source.envFile]);
 assert.equal(backup.exitCode,0,backup.stderr);
 const verify=source.ops(['verify','--backup='+backup.json.file]);
 assert.equal(verify.exitCode,0,verify.stderr);
 const ctx2=await createDrillApp({tune});
 const restore=ctx2.ops(['restore','--config-env='+ctx2.envFile,'--backup='+backup.json.file]);
 assert.equal(restore.exitCode,0,restore.stderr);
 return {ctx2,backup:backup.json,verify:verify.json,restore:restore.json};
}

test('legacy original-v1 save: offline pre-update backup keeps schema 1, dist start migrates once to 5, rerun is idempotent',{timeout:300000},async()=>{
 const ctx=await createDrillApp();
 try{
  copyFileSync(join(LEGACY_DIR,LEGACY_ENTRY.file),ctx.dbFile);
  assert.equal(sha256(ctx.dbFile),LEGACY_ENTRY.sha256,'legacy fixture checksum differs from manifest');
  const img0=durableImage(ctx.dbFile);
  assert.equal(img0.userVersion,1);

  // The legacy verify migrates a throwaway copy inside the backup directory; a short --out keeps that path under the Windows path limit.
  const out=mkdtempSync(join(tmpdir(),'fd-g-legacy-'));
  const backup=ctx.ops(['backup','--config-env='+ctx.envFile,'--out='+out]);
  assert.equal(backup.exitCode,0,backup.stderr);
  assert.equal(backup.json.schemaVersion,1);
  const img0b=durableImage(ctx.dbFile);
  assertImageEqual(img0,img0b,'offline pre-update backup changed the source');
  assert.equal(img0b.userVersion,1);
  const verify=ctx.ops(['verify','--backup='+backup.json.file]);
  assert.equal(verify.exitCode,0,verify.stderr);
  assert.equal(verify.json.metadata.schemaVersion,1);

  ctx.launch();await ctx.ready();await ctx.halt();
  const img1=durableImage(ctx.dbFile);
  assert.equal(img1.userVersion,5);
  assert.deepEqual(migrationIds(img1),['foundation-v1','foundation-v2','run-outcome-integrity-v3','admin-control-integrity-v4','lighten-v5']);
  // Schema 5 (8.3a, T6): the reward ledger is dropped by the upgrade; the retained tables are unchanged (the fixture is under every window).
  for(const table of ['identities','command_receipts','custody_events'])assert.deepEqual(img1.rows[table],img0.rows[table],table+' changed by the upgrade');
  const copiesAfterUpgrade=preMigrationCopies(ctx.dataDir);
  assert.ok(copiesAfterUpgrade.length>=1,'no pre-migration copy was made');

  ctx.launch();await ctx.ready();await ctx.halt();
  const img2=durableImage(ctx.dbFile);
  assert.equal(img2.userVersion,5);
  assert.deepEqual(img2.rows.schema_migrations,img1.rows.schema_migrations,'rerun changed schema_migrations');
  assert.deepEqual(preMigrationCopies(ctx.dataDir),copiesAfterUpgrade,'rerun added a pre-migration copy');

  writeDrillReceipt(ctx,'legacy-v1',{fixture:LEGACY_ENTRY.name,schemaBackedUp:backup.json.schemaVersion,verifyOk:verify.json.ok===true,schemaFrom:1,schemaTo:5,migrationRows:migrationIds(img1).length,preMigrationCopies:copiesAfterUpgrade.length,immutableRowsPreservedOnUpgrade:true,rerunMigrationRowsEqual:true,rerunCopiesAdded:0});
 }finally{if(ctx.instance)await ctx.halt();}
});

test('isolated complete-game restore: TD rewards, outcome and named gear restore into a separate directory with exact replays',{timeout:300000},async()=>{
 const measured={};
 // Reward flow: source to the wave outcome, backup, isolated restore, exact replays.
 const src=await createDrillApp({tune:tuneRewards});
 try{
  // The tower command text is not stored in receipts, so the scenario reports the TD build cell it used (the live map is the town again by the kill-reward boundary).
  const result=await runRewardScenario(src,{onBoundary:async()=>{}}),buildCell=result.buildCell;
  assert.ok(buildCell,'no buildable cell captured for the tower replay');
  await src.halt();
  const srcImg=durableImage(src.dbFile);
  const towerCommand='!башня пулемёт '+coord(buildCell);
  const iso=await isolatedRestore(src,tuneRewards);
  iso.ctx2.launch();await iso.ctx2.ready();
  try{
   const isoImg=durableImage(iso.ctx2.dbFile);
   assertDurablePrefix(srcImg,isoImg,'reward isolated restore');
   for(const table of IMMUTABLE_TABLES)assert.deepEqual(isoImg.rows[table],srcImg.rows[table],'reward restore: '+table+' rows differ');
   assert.deepEqual(quiescentView(isoImg.world),quiescentView(srcImg.world),'reward restore: quiescent view differs');
   assert.deepEqual(await iso.ctx2.send('fd81r','fd81-r-join','!старт',{displayName:'Герой 01'}),result.join,'join replay differs');
   assert.deepEqual(await iso.ctx2.send('fd81r','fd81-r-tower',towerCommand),result.tower,'tower replay differs');
   assertImageEqual(srcImg,durableImage(src.dbFile),'source changed after restore drill');
   measured.reward={restoreOk:true,backupSchemaVersion:iso.backup.schemaVersion,verifyOk:iso.verify.ok===true,restoreSchemaVersion:iso.restore.schemaVersion,immutableRowsEqual:true,quiescentViewEqual:true,joinReplayEqual:true,towerReplayEqual:true,sourceUntouched:true,runOutcomeRows:outcomeCount(srcImg)};
  }finally{await iso.ctx2.halt();}
 }finally{if(src.instance)await src.halt();}

 // Gear flow: bag on the ground, pickup ACK, backup, isolated restore, exact pickup replay and unchanged custody rows.
 const gsrc=await createDrillApp();
 try{
  const gear=await runGearScenario(gsrc,{onBoundary:async()=>{}});
  // T3: the pickup is saved by the pause of both players before the stop (on Windows a stop is a crash).
  for(const actor of ['Owner','Carrier'])assert.equal((await gsrc.activity('gear-save-'+actor,'manual-passive',actor)).code,'ADMIN_PLAYER_ACTIVITY');
  await gsrc.halt();
  const gImg=durableImage(gsrc.dbFile);
  const giso=await isolatedRestore(gsrc,null);
  giso.ctx2.launch();await giso.ctx2.ready();
  try{
   const gIsoImg=durableImage(giso.ctx2.dbFile);
   assertDurablePrefix(gImg,gIsoImg,'gear isolated restore');
   for(const table of IMMUTABLE_TABLES)assert.deepEqual(gIsoImg.rows[table],gImg.rows[table],'gear restore: '+table+' rows differ');
   assert.deepEqual(quiescentView(gIsoImg.world),quiescentView(gImg.world),'gear restore: quiescent view differs');
   const custodyBefore=Object.keys(gIsoImg.rows.custody_events).length;
   assert.deepEqual(await giso.ctx2.send('Carrier','gear-pick','!подобрать '+gear.bagId),gear.pick,'pickup replay differs');
   const custodyAfter=Object.keys(durableImage(giso.ctx2.dbFile).rows.custody_events).length;
   assert.equal(custodyAfter,custodyBefore,'pickup replay added custody rows');
   assertImageEqual(gImg,durableImage(gsrc.dbFile),'gear source changed after restore drill');
   measured.gear={restoreOk:true,backupSchemaVersion:giso.backup.schemaVersion,verifyOk:giso.verify.ok===true,restoreSchemaVersion:giso.restore.schemaVersion,immutableRowsEqual:true,quiescentViewEqual:true,pickupReplayEqual:true,custodyRows:custodyBefore,custodyRowsAfterReplay:custodyAfter,sourceUntouched:true};
  }finally{await giso.ctx2.halt();}
 }finally{if(gsrc.instance)await gsrc.halt();}

 writeDrillReceipt(src,'isolated-restore',measured);
});

test('newer schema: dist and ops refuse a schema-6 database without changing it',{timeout:300000},async()=>{
 const ctx=await createDrillApp();
 try{
  ctx.launch();await ctx.ready();
  const join=await ctx.send('newer-actor','newer-join','!старт',{displayName:'Герой 01'});
  assert.equal(join.ok,true,JSON.stringify(join));
  await ctx.kill();

  // A genuine schema-5 backup made by the ops library, then relabelled to schema 6 with its database checksum left intact.
  const backup=ctx.ops(['backup','--config-env='+ctx.envFile]);
  assert.equal(backup.exitCode,0,backup.stderr);
  const metaFile=backup.json.file+'.metadata.json';
  const meta=JSON.parse(readFileSync(metaFile,'utf8'));
  meta.schemaVersion=6;
  writeFileSync(metaFile,JSON.stringify(meta)+'\n');

  const db=new DatabaseSync(ctx.dbFile);
  try{db.exec('PRAGMA user_version=6');}finally{db.close();}
  const img=durableImage(ctx.dbFile);
  assert.equal(img.userVersion,6);

  ctx.launch();
  await waitExit(ctx.instance);
  assert.equal(ctx.instance.child.exitCode,1);
  assert.equal(ctx.instance.child.signalCode,null);
  assert.match(ctx.instance.log(),/Запуск остановлен: SCHEMA_NEWER\./);

  const check=ctx.ops(['check','--config-env='+ctx.envFile]);
  assert.equal(check.exitCode,1);
  assert.match(check.stderr,/Операция остановлена: SCHEMA_NEWER\./);
  const newerBackup=ctx.ops(['backup','--config-env='+ctx.envFile]);
  assert.equal(newerBackup.exitCode,1);
  assert.match(newerBackup.stderr,/Операция остановлена: SCHEMA_NEWER\./);
  const restore=ctx.ops(['restore','--config-env='+ctx.envFile,'--backup='+backup.json.file]);
  assert.equal(restore.exitCode,1);
  assert.match(restore.stderr,/Операция остановлена: BACKUP_SCHEMA_NEWER\./);

  assertImageEqual(img,durableImage(ctx.dbFile),'schema-6 database changed');
  assert.equal(durableImage(ctx.dbFile).userVersion,6,'refused newer schema changed user_version');
  assert.equal(readdirSync(ctx.dataDir).some(n=>n.startsWith('replaced-')),false,'a replaced-* directory was created');

  writeDrillReceipt(ctx,'newer-schema',{schemaVersion:6,launchExitCode:1,launchCode:'SCHEMA_NEWER',opsBackupCode:'SCHEMA_NEWER',opsCheckCode:'SCHEMA_NEWER',opsRestoreCode:'BACKUP_SCHEMA_NEWER',dataUnchanged:true,replacedDirectories:0});
 }finally{if(ctx.instance)await ctx.halt();}
});

// Settled-wave row count for the reward source, reported in the receipt (schema 5, T1: recentWaves replaces run-outcome rows).
function outcomeCount(image){return image.world?.recentWaves.length??0;}
