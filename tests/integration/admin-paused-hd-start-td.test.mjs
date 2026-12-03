import test from 'node:test';
import assert from 'node:assert/strict';
import {adminFixture} from '../admin-helpers.mjs';

test('paused HD admin TD transition settles the prior handoff, restores and replays exactly',async()=>{
 const f=await adminFixture();
 try{
  const command=async(operation,requestId)=>{const result=await f.command(operation,requestId);assert.equal(result.ok,true,JSON.stringify({operation,result}));assert.equal(f.engine.adminSnapshot().admin.storageReady,true);return result;};
  await command({type:'admin-time',paused:true});
  await command({type:'admin-phase',action:'td'});
  await command({type:'admin-phase',action:'finish'});
  await command({type:'admin-phase',action:'hero'});
  let world=f.store.load().checkpoint.world;
  assert.equal(world.phase,'hero-defense');assert.ok(world.tdOutcome?.transitionId);
  const priorHandoff=world.tdOutcome.transitionId;
  const requestId='admin:paused-hd-next-td',operation={type:'admin-phase',action:'td'};
  const started=await command(operation,requestId);
  world=f.store.load().checkpoint.world;
  assert.equal(world.phase,'td-build');assert.equal(world.map.kind,'td');assert.equal(world.tdBaseline.mapId,world.map.id);assert.notEqual(world.tdOutcome?.transitionId,priorHandoff);
  assert.ok(world.recentWaves.some(wave=>wave.outcome==='victory'));
  const revision=f.store.load().checkpoint.revision;
  await f.restart();assert.equal(f.engine.adminSnapshot().admin.storageReady,true);
  const replay=await command(operation,requestId);assert.deepEqual(replay,started);assert.equal(f.store.load().checkpoint.revision,revision);
  world=f.store.load().checkpoint.world;assert.equal(world.phase,'td-build');assert.equal(world.tdBaseline.mapId,world.map.id);
 }finally{await f.close();}
});
