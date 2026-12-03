// The one-off wipe through the real store and engine: an old save is wiped at start, saved, and not wiped again on the next start.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {performance} from 'node:perf_hooks';
import {fixture,moduleAt,commitWorld} from '../helpers.mjs';
const {frameWorld}=await moduleAt('tests/frame-world.mjs');
const {generateCamp}=await moduleAt('src/domain/map.ts');
const {loadGameConfig}=await moduleAt('src/domain/config.ts');
const {SQLiteStore}=await moduleAt('src/infrastructure/sqlite-store.ts');
const {createEngine,gameplayDomains}=await moduleAt('tests/foundation-exports.ts');
const {WIPE_EPOCH}=await moduleAt('src/domain/wipe.ts');
const config=loadGameConfig(JSON.parse(readFileSync('config/game.json','utf8')));
const clock={wallNow:()=>Date.now(),monotonicNow:()=>performance.now()};
const meta={configChecksum:null,buildChecksum:null};
const hero=(pid,joined)=>({id:pid,name:'Герой '+pid,level:9,xp:480,skills:{shooting:12,endurance:7,medicine:3,construction:5},hp:900,maxHp:1300,role:'defense',resources:{coins:777,ore:55,medkits:4},joined,deployed:joined,manualPassive:false,lastEngagementWallMs:0,position:joined?{x:4.5,y:4.5}:null,anchor:null,defenseAnchor:null,motionEpoch:3,task:null});

test('an old save is wiped at engine start, saved once, and kept on the next start',async()=>{
 const file=join(fixture(),'wipe.sqlite');
 const map=generateCamp('map_old',config),old=frameWorld({stateVersion:1,gameMs:5000,lastObservedWallMs:Date.now(),speed:1,testMode:false,runId:'run_old',waveId:'wave_old',phaseId:'phase_old',map,items:[],starterGrants:[],players:[hero('p_a',true),hero('p_b',false)]},config);
 old.wave=12;delete old.wipeEpoch;
 const seed=new SQLiteStore(file,meta,config);try{commitWorld(seed,old,{identityInserts:[{provider:'discord',providerUserId:'u_a',playerId:'p_a'},{provider:'discord',providerUserId:'u_b',playerId:'p_b'}]});seed.save('initial');}finally{seed.close();}
 let runId;
 const first=new SQLiteStore(file,meta,config);
 try{
  const engine=await createEngine({store:first,config,clock,domains:gameplayDomains()});
  const s=engine.publicSnapshot();
  assert.equal(s.run.wave,1);assert.equal(s.run.phase,'preparation');assert.notEqual(s.run.id,'run_old');runId=s.run.id;
  assert.ok(s.players.every(p=>p.level===1&&p.skills.shooting===0),'every profile is level 1');
  assert.equal(s.players.find(p=>p.id==='p_a').joined,true);assert.ok(!s.players.some(p=>p.id==='p_b'&&p.joined),'the hero who had left stays out of the squad');
  await engine.close?.();
 }finally{first.close();}
 const second=new SQLiteStore(file,meta,config);
 try{
  const world=second.load().checkpoint.world;
  assert.equal(world.wipeEpoch,WIPE_EPOCH,'the saved world carries the epoch');assert.equal(world.runId,runId,'the wipe is saved, so the next start does not repeat it');
  assert.equal(second.upgraded,false);
 }finally{second.close();}
});
