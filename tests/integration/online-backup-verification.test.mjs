import test from 'node:test';import assert from 'node:assert/strict';import {createHash} from 'node:crypto';import {readFileSync} from 'node:fs';import {join} from 'node:path';
import {fixture,moduleAt} from '../helpers.mjs';
const {SQLiteStore}=await moduleAt('src/infrastructure/sqlite-store.ts'),{createEngine,gameplayDomains}=await moduleAt('tests/foundation-exports.ts'),{loadGameConfig}=await moduleAt('src/domain/config.ts'),{readBackupMetadata,verifyBackup}=await moduleAt('src/infrastructure/backup-files.ts');
const config=loadGameConfig(JSON.parse(readFileSync('config/game.json','utf8')));

// A long play history: ten heroes, nine defeats (each grants new starters; 8.3a D8 folds the lost tombstones on entry to Preparation) and receipts.
let built;
async function history(){
 if(built)return built;
 const directory=fixture(),file=join(directory,'world.sqlite');let wall=1_000_000,mono=0,n=0;const store=new SQLiteStore(file);
 const engine=await createEngine({store,config,clock:{wallNow:()=>wall,monotonicNow:()=>mono},testMode:true,domains:gameplayDomains()});
 const admin=async operation=>{wall+=300;const s=engine.publicSnapshot(),r=await engine.dispatch({kind:'admin',actorId:'admin',commandId:'admin:online-backup-'+ ++n,receivedWallMs:wall,expected:{mapId:s.map.id,phaseId:s.run.phaseId}},operation);assert.equal(r.ok,true,JSON.stringify([operation,r]));};
 for(let k=0;k<10;k++){const r=await engine.dispatch({kind:'simulator',actorId:'sim:backup-hero-'+k,commandId:'sim:backup-join-'+k,receivedWallMs:wall},{type:'join',displayName:'Герой '+k});assert.equal(r.ok,true,JSON.stringify(r));}
 for(let d=0;d<9;d++)await admin({type:'admin-run',action:'lose'});
 for(let k=0;k<40;k++){wall+=300;const r=await engine.dispatch({kind:'simulator',actorId:'sim:backup-hero-'+(k%10),commandId:'sim:backup-status-'+k,receivedWallMs:wall},{type:'status'});assert.equal(r.ok,true,JSON.stringify(r));}
 // 8.3a (T4/T5): status keeps no receipt and the history is accepted in memory; the backups below read the file, so it is saved first.
 store.save('stage');built={directory,store,engine};return built;
}
const sha=file=>createHash('sha256').update(readFileSync(file)).digest('hex');

test('online backup of a long history checks the copy without opening a SQLiteStore on it',{timeout:600000},async()=>{
 const {directory,store}=await history(),live=store.load().checkpoint;
 // 8.3a D8 (T7): nine defeats leave one live starter per hero (tombstones and their grants are folded) and nine defeat results.
 assert.deepEqual([live.world.starterGrants.length,live.world.items.length,live.world.recentWaves.filter(r=>r.outcome==='defeat').length],[20,20,9]);
 // Every SQLiteStore construction proves its history through load(); none may run while the online backup is taken.
 const original=SQLiteStore.prototype.load;let loads=0;
 SQLiteStore.prototype.load=function(...args){loads++;return original.apply(this,args);};
 const destination=join(directory,'world-online-long.sqlite');let result;
 try{result=await store.backup(destination);}finally{SQLiteStore.prototype.load=original;}
 assert.equal(loads,0);
 assert.equal(result.integrity,'ok');assert.equal(result.revision,live.revision);assert.equal(result.destination,destination);
 const metadata=readBackupMetadata(destination);
 assert.equal(metadata.kind,'online');assert.equal(metadata.revision,live.revision);assert.equal(metadata.schemaVersion,result.schemaVersion);assert.equal(metadata.createdWallMs,result.createdWallMs);
 // The streamed checksum equals the digest of the whole file.
 assert.equal(metadata.databaseChecksum,sha(destination));
});

test('online backup of a long history passes ops verify and restores the same world',{timeout:600000},async()=>{
 const {directory,store,engine}=await history();
 try{
  const destination=join(directory,'world-online-verify.sqlite'),result=await store.backup(destination),live=store.load();
  // ops verify (verifyBackup) still proves world, ledger and locations on a throwaway copy.
  const summary=verifyBackup(destination);
  assert.equal(summary.metadata.revision,result.revision);assert.equal(summary.metadata.kind,'online');
  assert.equal(summary.players,live.checkpoint.world.players.length);assert.equal(summary.items,live.checkpoint.world.items.length);
  const copy=new SQLiteStore(destination);try{assert.deepEqual(copy.load(),live);}finally{copy.close();}
 }finally{await engine.close();}
});
