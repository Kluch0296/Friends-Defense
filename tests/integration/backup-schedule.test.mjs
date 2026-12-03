import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync,readdirSync,existsSync,writeFileSync} from 'node:fs';import {join} from 'node:path';import {pathToFileURL} from 'node:url';import {build} from 'esbuild';import {fixture,waitFor,root} from '../helpers.mjs';
// One esbuild bundle for the engine, coordinator and schedule: the private backup coordinator is a per-bundle WeakMap, so separate moduleAt bundles would not share it.
const bundleDir=fixture(),entry=join(bundleDir,'schedule-entry.mjs'),out=join(bundleDir,'schedule-bundle.mjs');
const source=path=>JSON.stringify(join(root,path));
writeFileSync(entry,['export {createEngine} from '+source('src/application/engine.ts')+';','export {startBackupSchedule,ONLINE_BACKUP_FIRST_DELAY_MS,ONLINE_BACKUP_INTERVAL_MS} from '+source('src/application/backup-schedule.ts')+';','export {SQLiteStore} from '+source('src/infrastructure/sqlite-store.ts')+';','export {readBackupMetadata,verifyBackup} from '+source('src/infrastructure/backup-files.ts')+';','export {loadGameConfig} from '+source('src/domain/config.ts')+';'].join('\n'));
await build({entryPoints:[entry],outfile:out,bundle:true,platform:'node',format:'esm',target:'node24',packages:'external'});
const {SQLiteStore,createEngine,loadGameConfig,startBackupSchedule,ONLINE_BACKUP_FIRST_DELAY_MS,ONLINE_BACKUP_INTERVAL_MS,readBackupMetadata,verifyBackup}=await import(pathToFileURL(out).href);
const config=loadGameConfig(JSON.parse(readFileSync(join(root,'config/game.json'),'utf8')));
const wallStart=Date.parse('2026-11-05T10:00:00Z');

async function game(wrap=x=>x){const directory=fixture(),file=join(directory,'world.sqlite'),store=new SQLiteStore(file);let wall=wallStart,mono=0;const clock={wallNow:()=>wall,monotonicNow:()=>mono};const engine=await createEngine({store:wrap(store),config,clock,testMode:true});await engine.dispatch({kind:'simulator',actorId:'sim:schedule',commandId:'sim:schedule-join',receivedWallMs:wall},{type:'join'});return {directory,file,store,engine,backups:join(directory,'backups')};}
function timers(){const calls=[];return {calls,port:{set(fn,ms){const call={fn,ms,cleared:false};calls.push(call);return call;},clear(call){call.cleared=true;}}};}
const onlineFiles=dir=>existsSync(dir)?readdirSync(dir).filter(name=>/^world-.*-online\.sqlite$/.test(name)):[];

test('first online arm waits one hour, fires a verified online backup and re-arms daily',async()=>{
 const f=await game();const t=timers(),results=[];
 try{
  const schedule=startBackupSchedule({engine:f.engine,directory:f.backups,wallNow:()=>wallStart,timers:t.port,onResult:r=>results.push(r)});
  assert.equal(t.calls.length,1);assert.equal(t.calls[0].ms,3600000);assert.equal(ONLINE_BACKUP_FIRST_DELAY_MS,3600000);assert.equal(ONLINE_BACKUP_INTERVAL_MS,86400000);
  t.calls[0].fn();
  await waitFor(()=>results.length===1,15000);
  assert.equal(results[0].ok,true,JSON.stringify(results[0]));
  assert.equal(results[0].file,'world-20261105T100000Z-online.sqlite');
  assert.equal(results[0].revision,f.store.load().checkpoint.revision);
  const file=join(f.backups,results[0].file);
  assert.equal(existsSync(file),true);assert.equal(existsSync(file+'.metadata.json'),true);
  assert.equal(readBackupMetadata(file).kind,'online');
  assert.doesNotThrow(()=>verifyBackup(file));
  assert.equal(t.calls.length,2);assert.equal(t.calls[1].ms,86400000);
  schedule.stop();
 }finally{await f.engine.close();}
});

test('stop before the timer fires makes the callback a no-op and creates no file',async()=>{
 const f=await game();const t=timers(),results=[];
 try{
  const schedule=startBackupSchedule({engine:f.engine,directory:f.backups,wallNow:()=>wallStart,timers:t.port,onResult:r=>results.push(r)});
  schedule.stop();schedule.stop();
  assert.equal(t.calls[0].cleared,true);
  t.calls[0].fn();
  await new Promise(r=>setTimeout(r,200));
  assert.deepEqual(results,[]);assert.equal(t.calls.length,1);assert.equal(existsSync(f.backups),false);
 }finally{await f.engine.close();}
});

test('a closed engine reports a failure code without creating a backup file',async()=>{
 const f=await game();const t=timers(),results=[];
 try{
  const schedule=startBackupSchedule({engine:f.engine,directory:f.backups,wallNow:()=>wallStart,timers:t.port,onResult:r=>results.push(r)});
  await f.engine.close();
  t.calls[0].fn();
  await waitFor(()=>results.length===1,15000);
  assert.equal(results[0].ok,false);assert.match(results[0].code,/^[A-Z_]{3,40}$/);assert.equal(results[0].code,'STORAGE_UNAVAILABLE');
  assert.deepEqual(onlineFiles(f.backups),[]);
  assert.equal(t.calls.length,2);assert.equal(t.calls[1].ms,86400000);
  schedule.stop();
 }finally{await f.engine.close().catch(()=>{});}
});

test('a held backup blocks the next arm until it completes',async()=>{
 let enteredResolve,releaseResolve;const entered=new Promise(r=>enteredResolve=r),hold=new Promise(r=>releaseResolve=r);
 const f=await game(store=>new Proxy(store,{get(target,key){if(key==='backup')return async destination=>{const result=await target.backup(destination);enteredResolve();await hold;return result;};const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;}}));
 const t=timers(),results=[];
 try{
  const schedule=startBackupSchedule({engine:f.engine,directory:f.backups,wallNow:()=>wallStart,timers:t.port,onResult:r=>results.push(r)});
  t.calls[0].fn();
  await entered;
  assert.equal(t.calls.length,1,'no second timer is armed while the backup is held');
  releaseResolve();
  await waitFor(()=>results.length===1,15000);
  assert.equal(results[0].ok,true);
  assert.equal(t.calls.length,2);assert.equal(t.calls[1].ms,86400000);
  schedule.stop();
 }finally{releaseResolve();await f.engine.close();}
});

test('an observer that throws does not reject the timer callback and the schedule keeps working',async()=>{
 const f=await game();const t=timers();let calls=0;
 const unhandled=[];const onUnhandled=reason=>unhandled.push(reason);process.on('unhandledRejection',onUnhandled);
 try{
  const schedule=startBackupSchedule({engine:f.engine,directory:f.backups,wallNow:()=>wallStart,timers:t.port,onResult:()=>{calls++;throw new Error('observer failure');}});
  t.calls[0].fn();
  await waitFor(()=>t.calls.length===2,15000);
  await new Promise(r=>setTimeout(r,50));
  assert.equal(calls,1);
  assert.equal(t.calls[1].ms,86400000);
  assert.deepEqual(unhandled,[]);
  schedule.stop();
 }finally{process.off('unhandledRejection',onUnhandled);await f.engine.close();}
});

// 8.3a P5 (U2, T10): after the fourth run only the newest three online copies remain; offline copies are never pruned.
test('the fourth online run prunes the oldest online copy; the newest three and an offline copy stay',async()=>{
 const f=await game();const t=timers(),results=[];let runs=0;
 try{
  const schedule=startBackupSchedule({engine:f.engine,directory:f.backups,wallNow:()=>wallStart+(runs++)*86_400_000,timers:t.port,onResult:r=>results.push(r)});
  for(let n=0;n<4;n++){
   t.calls[n].fn();
   await waitFor(()=>results.length===n+1,15000);
   if(n===0)writeFileSync(join(f.backups,'world-20261101T000000Z-offline.sqlite'),'manual');
  }
  assert.deepEqual(results.map(r=>r.ok),[true,true,true,true]);
  assert.deepEqual(results.map(r=>r.pruned),[0,0,0,1]);
  const remaining=onlineFiles(f.backups).sort();
  assert.deepEqual(remaining,results.slice(1).map(r=>r.file).sort());
  assert.equal(existsSync(join(f.backups,'world-20261101T000000Z-offline.sqlite')),true);
  schedule.stop();
 }finally{await f.engine.close();}
});
