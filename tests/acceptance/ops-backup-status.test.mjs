import test from 'node:test';import assert from 'node:assert/strict';import {spawnSync} from 'node:child_process';import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';import {join} from 'node:path';import {fixture,environment,secret,root,moduleAt} from '../helpers.mjs';import {port,launch,halt,ready} from './production-harness.mjs';

const sentinels=['inherited-private-discord-sentinel','inherited-private-admin-sentinel'.repeat(2)];
const inherited={...process.env,DISCORD_TOKEN:sentinels[0],ADMIN_TOKEN:sentinels[1]};
const ops=(args,env=inherited)=>spawnSync(process.execPath,['dist/ops.js',...args],{cwd:root,env,encoding:'utf8',windowsHide:true,timeout:60000});
const noSecrets=result=>{const text=result.stdout+result.stderr;return !text.includes(secret)&&!text.includes(sentinels[0])&&!text.includes(sentinels[1]);};
const identity={appVersion:'0.1.0-test',buildChecksum:null,configChecksum:null};

// Creates a closed copy of the world in DATA_DIR/backups through the production backup function.
async function copyWorld(dir,{kind='offline',now}={}){
 const {backupDatabaseFile,backupFileName}=await moduleAt('src/infrastructure/backup-files.ts');
 const wall=now===undefined?Date.now():now();
 mkdirSync(join(dir,'backups'),{recursive:true});
 const file=join(dir,'backups',backupFileName(wall,kind));
 await backupDatabaseFile(join(dir,'world.sqlite'),file,identity,kind,()=>wall);
 return file;
}

// Brief service run that creates world.sqlite in the fixture directory.
async function createWorld(dir,p,file){
 const instance=launch(file);
 try{await ready(instance,'http://127.0.0.1:'+p);}finally{await halt(instance);}
}

test('backup-status without a backups directory or valid copy fails with BACKUP_NONE',{timeout:60000},()=>{
 const dir=fixture(),file=environment(dir,4321);
 const missing=ops(['backup-status','--config-env='+file]);assert.equal(missing.status,1);assert.match(missing.stderr,/Операция остановлена: BACKUP_NONE\./);assert.equal(noSecrets(missing),true);
 mkdirSync(join(dir,'backups'),{recursive:true});writeFileSync(join(dir,'backups','world-20260101T000000Z-offline.sqlite'),'not a backup');
 const invalidOnly=ops(['backup-status','--config-env='+file]);assert.equal(invalidOnly.status,1);assert.match(invalidOnly.stderr,/Операция остановлена: BACKUP_NONE\./);
});

test('backup-status reports a fresh offline copy as ok',{timeout:120000},async()=>{
 const dir=fixture(),p=await port(),file=environment(dir,p);
 await createWorld(dir,p,file);
 await copyWorld(dir);
 const result=ops(['backup-status','--config-env='+file]);assert.equal(result.status,0,result.stderr);
 const status=JSON.parse(result.stdout);assert.equal(status.ok,true);assert.equal(status.count,1);assert.equal(status.invalid,0);assert.equal(status.newest.kind,'offline');assert.equal(noSecrets(result),true);
});

test('backup-status flags a stale newest copy and honours --max-age-hours',{timeout:120000},async()=>{
 const dir=fixture(),p=await port(),file=environment(dir,p);
 await createWorld(dir,p,file);
 await copyWorld(dir,{now:()=>Date.now()-30*3600e3});
 const stale=ops(['backup-status','--config-env='+file]);assert.equal(stale.status,1);assert.match(stale.stderr,/Операция остановлена: BACKUP_STALE\./);
 const allowed=ops(['backup-status','--config-env='+file,'--max-age-hours=48']);assert.equal(allowed.status,0,allowed.stderr);assert.equal(JSON.parse(allowed.stdout).newest.ageHours>=30,true);
});

test('backup-status detects a single changed byte in the newest copy',{timeout:120000},async()=>{
 const dir=fixture(),p=await port(),file=environment(dir,p);
 await createWorld(dir,p,file);
 const copy=await copyWorld(dir);
 const bytes=readFileSync(copy);bytes[bytes.length-1]^=1;writeFileSync(copy,bytes);
 const result=ops(['backup-status','--config-env='+file]);assert.equal(result.status,1);assert.match(result.stderr,/Операция остановлена: BACKUP_CHECKSUM_MISMATCH\./);assert.equal(noSecrets(result),true);
});

test('backup-status succeeds while a service owns the data directory lock',{timeout:120000},async()=>{
 const dir=fixture(),p=await port(),file=environment(dir,p);
 await createWorld(dir,p,file);
 await copyWorld(dir);
 const instance=launch(file);
 try{
  await ready(instance,'http://127.0.0.1:'+p);
  const result=ops(['backup-status','--config-env='+file]);assert.equal(result.status,0,result.stderr);assert.equal(JSON.parse(result.stdout).count,1);assert.doesNotMatch(result.stderr,/OWNER_LIVE/);
 }finally{await halt(instance);}
});

test('backup-status rejects bad --max-age-hours values and a missing source',{timeout:60000},()=>{
 const dir=fixture(),file=environment(dir,4321);
 for(const option of ['--max-age-hours=0','--max-age-hours=x','--max-age-hours=721']){
  const result=ops(['backup-status','--config-env='+file,option]);assert.equal(result.status,1,option);assert.match(result.stderr,/Операция остановлена: USAGE\./);assert.equal(noSecrets(result),true);
 }
 const bare=ops(['backup-status']);assert.equal(bare.status,1);assert.match(bare.stderr,/Операция остановлена: CONFIG_SOURCE_REQUIRED\./);
});
