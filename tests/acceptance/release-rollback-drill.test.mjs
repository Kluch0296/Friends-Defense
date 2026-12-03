import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readdirSync,readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join,basename,isAbsolute} from 'node:path';
import {spawn} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
import {root,fixture,waitFor} from '../helpers.mjs';
import {createDrillApp,durableImage,assertDurablePrefix,assertImageEqual,writeDrillReceipt,IMMUTABLE_TABLES,walkToShop} from './fault-drill-harness.mjs';
import {buildPreviousRelease} from './previous-release.mjs';

const previousCommit=process.env.FD_PREVIOUS_RELEASE_COMMIT;

// Package H: real previous-release (schema 3) update and rollback drill on dist (test code only).
const SENTINEL_DISCORD='inherited-private-discord-sentinel',SENTINEL_ADMIN='inherited-private-admin-sentinel'.repeat(2);
const preUpdateCopies=dir=>readdirSync(dir).filter(n=>n.startsWith('world.sqlite.before-')).sort();
const waitExit=instance=>waitFor(()=>instance.child.exitCode!==null||instance.child.signalCode!==null,45000);

// Attaches a server process (previous or current binary) to the same synthetic DATA_DIR, env and access fixtures.
function attach(ctx,mainJs,cwd){
 const child=spawn(process.execPath,[mainJs,'--config-env='+ctx.envFile,'--discord-access-file='+ctx.access,'--discord-register-timeout-ms=60000','--trusted-simulator'],{cwd,windowsHide:true,env:{...process.env,DISCORD_TOKEN:SENTINEL_DISCORD,ADMIN_TOKEN:SENTINEL_ADMIN}});
 let log='';child.stdout.on('data',d=>{log+=d;});child.stderr.on('data',d=>{log+=d;});
 ctx.instance={child,log:()=>log};
 return ctx.instance;
}

// Read-only schema fingerprint (sqlite_schema text) so a refused startup is proven not to alter the schema.
function schemaFingerprint(dbFile){
 let db;try{db=new DatabaseSync(dbFile,{readOnly:true});}catch{db=new DatabaseSync(dbFile);}
 try{return db.prepare('SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY type,name').all();}finally{db.close();}
}

test('update and rollback with the real schema-3 previous release: backup before update, migrate, old binary refuses, restore, old binary serves the earlier world',{timeout:420000,skip:previousCommit?false:'Set FD_PREVIOUS_RELEASE_COMMIT to a local schema-3 commit to run this drill'},async()=>{
 const P=buildPreviousRelease(fixture(),previousCommit);
 const measured={previousCommit,previousFileCount:P.fileCount};
 const ctx=await createDrillApp();
 const shortOut=()=>mkdtempSync(join(tmpdir(),'fd-h-'));
 try{
  // 1. Previous release (schema 3): join two players, buy armour for A, then SIGKILL.
  attach(ctx,P.mainJs,P.root);await ctx.ready();
  const joinA=await ctx.send('p-a','p-join-a','!старт',{displayName:'Ира'});
  assert.equal(joinA.ok,true,JSON.stringify(joinA));
  const joinB=await ctx.send('p-b','p-join-b','!старт',{displayName:'Оля'});
  assert.equal(joinB.ok,true,JSON.stringify(joinB));
  const armorA=await ctx.send('p-a','p-armor-a','!купить броня');
  assert.equal(armorA.code,'PURCHASED',JSON.stringify(armorA));
  assert.ok(armorA.data?.itemId,'armour purchase returned no item id');
  await ctx.kill();
  const I0=durableImage(ctx.dbFile);
  assert.equal(I0.userVersion,3,'previous release did not write schema 3');
  assert.equal(I0.itemLocations[armorA.data.itemId]?.ownerId,joinA.data.playerId,'armour is not owned by player A in the previous-release world');
  measured.oldWorldWritten={userVersion:I0.userVersion,armorPurchaseCode:armorA.code??null};

  // 2. Pre-update backup with the current ops (offline, under the process lock). Short --out keeps the Windows path limit.
  const preOut=shortOut();
  const preBackup=ctx.ops(['backup','--config-env='+ctx.envFile,'--out='+preOut]);
  assert.equal(preBackup.exitCode,0,preBackup.stderr);
  assert.equal(preBackup.json.schemaVersion,3);
  assertImageEqual(I0,durableImage(ctx.dbFile),'pre-update backup changed the source');
  const verify=ctx.ops(['verify','--backup='+preBackup.json.file]);
  assert.equal(verify.exitCode,0,verify.stderr);
  measured.preUpdateBackup={schemaVersion:preBackup.json.schemaVersion,verifyOk:verify.json.ok===true};

  // 3. Update: migrate to schema 5 and apply the one-off bestiary reset. Old receipts still replay.
  ctx.instance=null;attach(ctx,join(root,'dist','main.js'),root);await ctx.ready();
  const I1=durableImage(ctx.dbFile);
  assert.equal(I1.userVersion,5,'current binary did not migrate to schema 5');
  assert.ok(readdirSync(ctx.dataDir).some(n=>n.startsWith('world.sqlite.before-admin-control-v4-')),'no pre-migration copy for v4');
  assert.ok(readdirSync(ctx.dataDir).some(n=>n.startsWith('world.sqlite.before-lighten-v5-')),'no pre-migration copy for v5');
  assert.ok(I1.revision>I0.revision,'the reset is saved as a new revision');
 for(const table of ['identities','command_receipts','admin_audit'])assert.deepEqual(I1.rows[table],I0.rows[table],'update: '+table+' changed');
 for(const [version,row] of Object.entries(I0.rows.schema_migrations))assert.equal(I1.rows.schema_migrations[version],row,'update: the original migration row changed');
 assert.notEqual(I1.world.runId,I0.world.runId,'the bestiary reset starts a new run');
 assert.equal(I1.world.wave,1);
 const {coins,ore,medkits}=JSON.parse(readFileSync(join(root,'dist','config','game.json'),'utf8')).starter;
 const starterResources={coins,ore,medkits};
 assert.notDeepEqual(I0.world.players.find(player=>player.id===joinA.data.playerId).resources,starterResources,'the prior armour purchase gives player A a different wallet');
 for(const player of I1.world.players)assert.deepEqual(player.resources,starterResources,'the bestiary reset replenishes starting resources');
 assert.equal(I1.itemLocations[armorA.data.itemId],undefined,'the bestiary reset removes purchased armour');
 assert.ok(I1.world.items.every(item=>item.starter),'the reset world has only starter gear');
 assert.ok(I1.world.players.every(player=>I1.world.items.some(item=>item.ownerId===player.id&&item.starter)),'each hero receives starter gear');
  assert.deepEqual(await ctx.send('p-a','p-armor-a','!купить броня'),armorA,'armour replay after update differs');
  await walkToShop(ctx,'p-b',joinB.data.playerId,'c-shop-b');
  const ration=await ctx.send('p-b','c-ration-b','!купить аптечка');
  assert.equal(ration.code,'PURCHASED',JSON.stringify(ration));
  // 8.3a T3: the current binary writes at save points; the pause of both players saves the ration before the SIGKILL.
  for(const actor of ['p-a','p-b'])assert.equal((await ctx.activity('c-save-pause-'+actor,'manual-passive',{'p-a':'Ира','p-b':'Оля'}[actor])).code,'ADMIN_PLAYER_ACTIVITY');
  await ctx.kill();
  const I2=durableImage(ctx.dbFile);
  assert.equal(I2.userVersion,5);
  assertDurablePrefix(I1,I2,'post-update purchase');
  const copiesAfterUpdate=preUpdateCopies(ctx.dataDir);
  measured.update={schemaFrom:3,schemaTo:5,migrationIds:Object.values(I1.rows.schema_migrations).map(t=>JSON.parse(t).migrationId),preMigrationCopies:copiesAfterUpdate.length,armorReplayEqual:true,rationCode:ration.code};

  // 4. Rerun of the current binary: no new migration row and no new pre-migration copy.
  attach(ctx,join(root,'dist','main.js'),root);await ctx.ready();
  await ctx.kill();
  const I3=durableImage(ctx.dbFile);
  assert.deepEqual(I3.rows.schema_migrations,I2.rows.schema_migrations,'rerun changed schema_migrations');
  assert.deepEqual(preUpdateCopies(ctx.dataDir),copiesAfterUpdate,'rerun added a pre-migration copy');
  // The rerun's startup may commit a revision; no committed row may change, and the revision never goes back.
  assertDurablePrefix(I2,I3,'rerun');
  measured.rerun={migrationRowsEqual:true,copiesAdded:0,revisionBefore:I2.revision,revisionAfter:I3.revision};

  // 5. Old binary on the migrated database: refused at startup, data and schema unchanged.
  const fpSchema5=schemaFingerprint(ctx.dbFile);
  const oldRefusal=attach(ctx,P.mainJs,P.root);
  await waitExit(oldRefusal);
  assert.equal(oldRefusal.child.exitCode,1,'old binary did not exit 1 on schema 5');
  assert.equal(oldRefusal.child.signalCode,null);
  assert.match(oldRefusal.log(),/STORAGE_INVALID/,'old binary refusal code is not STORAGE_INVALID');
  assertImageEqual(I3,durableImage(ctx.dbFile),'old binary refusal changed the migrated database');
  assert.equal(durableImage(ctx.dbFile).userVersion,5);
  assert.deepEqual(schemaFingerprint(ctx.dbFile),fpSchema5,'old binary refusal changed sqlite_schema');
  measured.oldBinaryRefusal={exitCode:1,code:'STORAGE_INVALID',dataUnchanged:true,userVersion:5};

  // 6. Rollback: restore the pre-update backup through the current ops, which moves the migrated world aside.
  const restore=ctx.ops(['restore','--config-env='+ctx.envFile,'--backup='+preBackup.json.file]);
  assert.equal(restore.exitCode,0,restore.stderr);
  assert.equal(restore.json.schemaVersion,3);
  assert.ok(restore.json.replacedDirectory,'restore did not move the migrated world aside');
  const replaced=isAbsolute(restore.json.replacedDirectory)?restore.json.replacedDirectory:join(ctx.dataDir,restore.json.replacedDirectory);
  assert.match(basename(replaced),/^replaced-/);
  const replacedImage=durableImage(join(replaced,'world.sqlite'));
  assert.equal(replacedImage.userVersion,5,'replaced world is not schema 5');
  // The post-update ration receipt exists only in the moved-aside world, never in the restored one.
  const postUpdateReceipts=Object.keys(replacedImage.rows.command_receipts).filter(k=>!(k in I0.rows.command_receipts));
  assert.ok(postUpdateReceipts.length>0,'replaced world lost the post-update receipt');
  assert.equal(createHash('sha256').update(readFileSync(ctx.dbFile)).digest('hex'),preBackup.json.databaseChecksum,'restored SQLite bytes match the offline backup');
 const restoredRaw=durableImage(ctx.dbFile);
  assert.deepEqual(restoredRaw,I0,'restoring the backup recovers the exact pre-update schema-3 world');
  measured.rollbackRestore={replacedDirectoryMoved:true,replacedUserVersion:5,replacedPostUpdateReceipts:postUpdateReceipts.length,restoredUserVersion:3};

  // 7. Old binary serves the earlier world again: same players, A keeps armour, B keeps pre-update coins, armour replay is exact.
  attach(ctx,P.mainJs,P.root);await ctx.ready();
  const snapshot=await ctx.snapshot();
  assert.deepEqual(snapshot.players.map(p=>p.id).sort(),I0.world.players.map(p=>p.id).sort(),'players differ after rollback');
  assert.deepEqual(await ctx.send('p-a','p-armor-a','!купить броня'),armorA,'armour replay after rollback differs');
  await ctx.kill();
  const R=durableImage(ctx.dbFile);
  assertDurablePrefix(I0,R,'rollback');
  for(const table of IMMUTABLE_TABLES)assert.deepEqual(R.rows[table],I0.rows[table],'rollback: '+table+' rows differ from the pre-update backup');
  assert.deepEqual(R.itemLocations,I0.itemLocations,'rollback: item custody differs from the pre-update backup');
  const coinsOf=image=>Object.fromEntries((image.world?.players??[]).map(p=>[p.id,p.resources]));
  assert.deepEqual(coinsOf(R),coinsOf(I0),'rollback: player resources differ from the pre-update backup');
  measured.rollbackServe={playersEqual:true,armorReplayEqual:true,immutableRowsEqual:true,custodyEqual:true,resourcesEqual:true,userVersion:R.userVersion};

  // 8. Receipt: codes, counts and versions only.
  writeDrillReceipt(ctx,'rollback',{previousCommit,schemaBefore:3,schemaAfterUpdate:5,oldBinaryRefusal:'STORAGE_INVALID',restoredSchema:3,detail:measured});
 }finally{if(ctx.instance)await ctx.halt();}
});
