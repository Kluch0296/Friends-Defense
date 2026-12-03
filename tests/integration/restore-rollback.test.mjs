import test from 'node:test';import assert from 'node:assert/strict';import {copyFileSync,existsSync,readdirSync,readFileSync,renameSync,writeFileSync} from 'node:fs';import fs from 'node:fs';import {syncBuiltinESMExports} from 'node:module';import {join} from 'node:path';import {createHash} from 'node:crypto';import {moduleAt,fixture,root} from '../helpers.mjs';
// 8.3b R2-4 (plan D7): restore failures are told apart. A staged copy whose checksum differs is BACKUP_CHECKSUM_MISMATCH (nothing moved);
// a failed replacement whose moves all went back is RESTORE_FAILED; a failed move back is RESTORE_ROLLBACK_INCOMPLETE with the replaced-*
// path as detail. The CLI keeps the first stderr line 'Операция остановлена: CODE.'.
const {backupDatabaseFile,restoreBackup,OpsError,opsFailureText}=await moduleAt('src/infrastructure/backup-files.ts');
const {SQLiteStore}=await moduleAt('src/infrastructure/sqlite-store.ts');const {createEngine}=await moduleAt('src/application/engine.ts');const {loadGameConfig}=await moduleAt('src/domain/config.ts');
const v1Fixture=join(root,'tests/fixtures/original-v1/accepted-moving.sqlite');
const identity={appVersion:'0.0.0-test',buildChecksum:'b'.repeat(64),configChecksum:'c'.repeat(64)};
const sha=file=>createHash('sha256').update(readFileSync(file)).digest('hex');
const codeOf=e=>e instanceof OpsError?e.code:e.message;
const entries=(dir,prefix)=>readdirSync(dir).filter(name=>name.startsWith(prefix));

// A verified offline backup of a synthetic schema-5 world with one player.
async function makeBackup(){
 const config=loadGameConfig(JSON.parse(readFileSync('config/game.json','utf8'))),file=join(fixture(),'world.sqlite'),wall=1_000_000;
 const store=new SQLiteStore(file),engine=await createEngine({store,config,clock:{wallNow:()=>wall,monotonicNow:()=>0},testMode:true});
 assert.equal((await engine.dispatch({kind:'simulator',actorId:'sim:restore-rollback',commandId:'sim:rr-join',receivedWallMs:wall},{type:'join',displayName:'Ира'})).ok,true);await engine.close();
 const dest=join(fixture(),'backup.sqlite');await backupDatabaseFile(file,dest,identity,'offline');return dest;
}
// A data directory with the current world: the v1 fixture as world.sqlite and a synthetic -wal sidecar (restore only moves them).
function dataDirectory(){const dataDir=fixture();copyFileSync(v1Fixture,join(dataDir,'world.sqlite'));writeFileSync(join(dataDir,'world.sqlite-wal'),'synthetic wal sidecar');return {dataDir,world:sha(join(dataDir,'world.sqlite')),wal:readFileSync(join(dataDir,'world.sqlite-wal'),'utf8')};}
const unchanged=d=>{assert.equal(sha(join(d.dataDir,'world.sqlite')),d.world,'world.sqlite is the previous one');assert.equal(readFileSync(join(d.dataDir,'world.sqlite-wal'),'utf8'),d.wal,'the sidecar is back');assert.deepEqual(entries(d.dataDir,'.restore-'),[],'no staged copy is left');};

test('a staged copy whose checksum differs is BACKUP_CHECKSUM_MISMATCH and moves nothing',async()=>{
 const backup=await makeBackup(),d=dataDirectory(),original=fs.copyFileSync;
 // The staged copy (.restore-*.sqlite) gets one changed byte after the backup itself verified.
 fs.copyFileSync=(from,to,...rest)=>{original(from,to,...rest);if(/\.restore-[0-9a-f]{6}\.sqlite$/.test(String(to))){const bytes=readFileSync(to);bytes[bytes.length-100]^=0xff;writeFileSync(to,bytes);}};syncBuiltinESMExports();
 try{assert.throws(()=>restoreBackup({dataDir:d.dataDir,backupFile:backup,identity,allowBuildMismatch:false}),e=>codeOf(e)==='BACKUP_CHECKSUM_MISMATCH');}
 finally{fs.copyFileSync=original;syncBuiltinESMExports();}
 unchanged(d);assert.deepEqual(entries(d.dataDir,'replaced-'),[],'nothing was moved aside');
});

test('a failed replacement whose moves all go back is RESTORE_FAILED and keeps the previous world',async()=>{
 const backup=await makeBackup(),d=dataDirectory();
 // Installing the staged copy as world.sqlite fails; moving the previous files back works.
 const rename=(from,to)=>{if(/\.restore-[0-9a-f]{6}\.sqlite$/.test(String(from)))throw Object.assign(new Error('EIO: synthetic install failure'),{code:'EIO'});renameSync(from,to);};
 assert.throws(()=>restoreBackup({dataDir:d.dataDir,backupFile:backup,identity,allowBuildMismatch:false,rename}),e=>codeOf(e)==='RESTORE_FAILED'&&e.detail===undefined);
 unchanged(d);const replaced=entries(d.dataDir,'replaced-');assert.equal(replaced.length,1);assert.deepEqual(readdirSync(join(d.dataDir,replaced[0])),[],'every moved file went back');
});

test('a failed move back is RESTORE_ROLLBACK_INCOMPLETE with the replaced-* path as detail; nothing is deleted',async()=>{
 const backup=await makeBackup(),d=dataDirectory();
 // Installing fails, and so does moving world.sqlite back; the sidecar goes back.
 const rename=(from,to)=>{if(/\.restore-[0-9a-f]{6}\.sqlite$/.test(String(from)))throw Object.assign(new Error('EIO: synthetic install failure'),{code:'EIO'});if(/replaced-[^\\/]+[\\/]world\.sqlite$/.test(String(from)))throw Object.assign(new Error('EIO: synthetic rollback failure'),{code:'EIO'});renameSync(from,to);};
 let error;assert.throws(()=>{try{restoreBackup({dataDir:d.dataDir,backupFile:backup,identity,allowBuildMismatch:false,rename});}catch(e){error=e;throw e;}},e=>codeOf(e)==='RESTORE_ROLLBACK_INCOMPLETE');
 const replaced=entries(d.dataDir,'replaced-');assert.equal(replaced.length,1);const directory=join(d.dataDir,replaced[0]);
 assert.equal(error.detail,directory,'detail names the replaced-* directory');assert.match(error.detail,/replaced-\d{8}T\d{6}Z-[0-9a-f]{6}$/);
 assert.equal(sha(join(directory,'world.sqlite')),d.world,'the previous world.sqlite is kept in replaced-*');assert.equal(existsSync(join(d.dataDir,'world.sqlite')),false,'no world.sqlite was installed');
 assert.equal(readFileSync(join(d.dataDir,'world.sqlite-wal'),'utf8'),d.wal,'the sidecar went back');assert.deepEqual(entries(d.dataDir,'.restore-'),[],'no staged copy is left');
});

test('the CLI failure text keeps its first line; hint and detail follow on lines of their own',()=>{
 assert.equal(opsFailureText('RESTORE_FAILED'),'Операция остановлена: RESTORE_FAILED.\n');
 assert.equal(opsFailureText('RESTORE_FAILED','Подсказка.'),'Операция остановлена: RESTORE_FAILED.\nПодсказка.\n');
 const text=opsFailureText('RESTORE_ROLLBACK_INCOMPLETE','Подсказка.','/data/replaced-20261113T120000Z-abcdef').split('\n');
 assert.deepEqual(text,['Операция остановлена: RESTORE_ROLLBACK_INCOMPLETE.','Подсказка.','/data/replaced-20261113T120000Z-abcdef','']);
 assert.equal(new OpsError('RESTORE_ROLLBACK_INCOMPLETE','/x').detail,'/x');assert.equal(new OpsError('RESTORE_FAILED').message,'RESTORE_FAILED');
});
