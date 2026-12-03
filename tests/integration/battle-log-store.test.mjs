import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {moduleAt} from '../helpers.mjs';
const {BattleLogStore}=await moduleAt('src/infrastructure/battle-log-store.ts');
const {BATTLE_LOG_RETENTION_MS}=await moduleAt('src/application/battle-log.ts');

const STATE={core:{hp:1,maxHp:1},walls:{count:0,hp:0,maxHp:0},towers:[],forts:[],enemies:[],players:[]};
function log(over={}){return {version:1,runId:'run_x',waveId:'wave_1',wave:1,testMode:false,startedWallMs:1000,startedGameMs:0,updatedWallMs:2000,endedWallMs:null,outcome:null,complete:true,restarts:0,gaps:0,droppedEvents:0,players:[],difficulty:null,phases:[],tdOutcome:null,final:null,stats:null,events:[],damage:[],totals:[],...over};}
async function withFile(run){const dir=mkdtempSync(join(tmpdir(),'battle-log-store-'));try{await run(join(dir,'battle-logs.sqlite'));}finally{rmSync(dir,{recursive:true,force:true});}}

test('saves, replaces and lists battles newest first',()=>withFile(async file=>{
 const store=new BattleLogStore(file,()=>1_000_000_000);
 try{
  store.save(log({waveId:'wave_1',startedWallMs:1000}));
  store.save(log({waveId:'wave_2',runId:'run_y',startedWallMs:3000,testMode:true,complete:false}));
  store.save(log({waveId:'wave_1',startedWallMs:1000,endedWallMs:5000,updatedWallMs:5000,outcome:'victory'}));
  assert.equal(store.get('wave_1').outcome,'victory');
  assert.equal(store.get('missing'),null);
  assert.deepEqual(store.list().map(r=>r.waveId),['wave_2','wave_1']);
  const newest=store.list()[0];
  assert.equal(newest.testMode,true);assert.equal(newest.complete,false);assert.equal(newest.endedWallMs,null);
  assert.deepEqual(store.list(1).map(r=>r.waveId),['wave_2']);
 }finally{store.close();}
}));

test('latestOpen returns the newest battle without an end',()=>withFile(async file=>{
 const store=new BattleLogStore(file,()=>1_000_000_000);
 try{
  store.save(log({waveId:'wave_1',startedWallMs:1000,endedWallMs:5000,updatedWallMs:5000,outcome:'victory'}));
  store.save(log({waveId:'wave_3',runId:'run_z',startedWallMs:4000}));
  assert.equal(store.latestOpen().waveId,'wave_3');
  store.save(log({waveId:'wave_3',runId:'run_z',startedWallMs:4000,endedWallMs:6000,updatedWallMs:6000,outcome:'interrupted'}));
  assert.equal(store.latestOpen(),null);
 }finally{store.close();}
}));

test('prunes battles older than 14 days by their last activity',()=>withFile(async file=>{
 let clock=1_000_000_000_000;
 const store=new BattleLogStore(file,()=>clock);
 try{
  store.save(log({waveId:'wave_old',startedWallMs:clock-1000,endedWallMs:clock,updatedWallMs:clock,outcome:'defeat'}));
  store.save(log({waveId:'wave_new',startedWallMs:clock+500,endedWallMs:clock+1000,updatedWallMs:clock+1000,outcome:'victory'}));
  assert.equal(store.get('wave_old').outcome,'defeat');
  clock+=BATTLE_LOG_RETENTION_MS+500;
  assert.equal(store.prune(),1);
  assert.equal(store.get('wave_old'),null);
  assert.equal(store.get('wave_new').outcome,'victory');
  store.save(log({waveId:'wave_open',runId:'run_o',startedWallMs:clock,updatedWallMs:clock}));
  assert.equal(store.latestOpen().waveId,'wave_open');
 }finally{store.close();}
}));

test('a corrupt or foreign-version row reads as absent',()=>withFile(async file=>{
 const store=new BattleLogStore(file,()=>1_000_000_000);
 store.save(log({waveId:'wave_bad'}));store.save(log({waveId:'wave_v2'}));
 store.close();
 const db=new DatabaseSync(file);
 db.prepare("UPDATE battles SET json='{not json' WHERE waveId='wave_bad'").run();
 db.prepare('UPDATE battles SET json=? WHERE waveId=?').run(JSON.stringify({...log({waveId:'wave_v2'}),version:2}),'wave_v2');
 db.close();
 const again=new BattleLogStore(file,()=>1_000_000_000);
 try{
  assert.equal(again.get('wave_bad'),null);
  assert.equal(again.get('wave_v2'),null);
  assert.equal(again.list().length,2);
 }finally{again.close();}
}));
