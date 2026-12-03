import test from 'node:test';
import assert from 'node:assert/strict';
import {adminFixture} from '../admin-helpers.mjs';
test('scenarios use bounded validated simulator identities, reject incompatible rosters, and refuse revive without a live threat',async()=>{
 const f=await adminFixture({seedPlayers:false});
 try{
  const solo=await f.command({type:'admin-scenario',scenario:'solo-defense'});assert.equal(solo.ok,true,JSON.stringify(solo));
  let world=f.engine.publicSnapshot(),synthetic=world.players.filter(p=>p.synthetic);assert.equal(synthetic.length,1);assert.equal(f.store.load().checkpoint.world.players.find(p=>p.synthetic).syntheticActorId,'sim:admin-scenario:00');assert.equal(synthetic[0].joined,true);assert.equal(synthetic[0].activity,'active');
  const requestId='admin:scenario-ten-replay',ten=await f.command({type:'admin-scenario',scenario:'ten-players'},requestId);assert.equal(ten.ok,true,JSON.stringify(ten));
  world=f.engine.publicSnapshot();assert.equal(world.players.filter(p=>p.joined).length,10);assert.ok(world.players.some(p=>p.synthetic&&p.activity==='active'));assert.ok(world.players.some(p=>p.synthetic&&p.activity==='manual-passive'));assert.ok(f.store.load().checkpoint.world.players.filter(p=>p.synthetic).every(p=>p.syntheticActorId.startsWith('sim:')));
  const replay=await f.command({type:'admin-scenario',scenario:'ten-players'},requestId);assert.equal(replay.ok,true);assert.equal(f.engine.publicSnapshot().players.filter(p=>p.joined).length,10);
  await f.command({type:'admin-phase',action:'hero'});
  const beforeRefusal=f.store.load().checkpoint.world,emptyRevive=await f.command({type:'admin-scenario',scenario:'revive'});assert.equal(emptyRevive.ok,false);assert.equal(emptyRevive.code,'NO_LIVE_THREAT');assert.deepEqual(f.store.load().checkpoint.world.players,beforeRefusal.players);
  await f.command({type:'admin-test-attack',scenario:'wall',kind:'fighter',count:1});
  const revive=await f.command({type:'admin-scenario',scenario:'revive'});assert.equal(revive.ok,true,JSON.stringify(revive));world=f.engine.publicSnapshot();assert.ok(world.players.some(p=>p.synthetic&&p.task?.kind==='revive'));await f.step(100);world=f.engine.publicSnapshot();assert.ok(world.players.filter(p=>p.synthetic).some(p=>p.lifeState==='alive'));
  const rescue=await f.command({type:'admin-scenario',scenario:'gear-rescue'});assert.equal(rescue.ok,true,JSON.stringify(rescue));world=f.engine.publicSnapshot();assert.ok(world.players.some(p=>p.synthetic&&p.lifeState==='wounded')||world.players.some(p=>p.synthetic&&p.inventory.length>0));
  const defeat=await f.command({type:'admin-scenario',scenario:'defeat'});assert.equal(defeat.ok,true,JSON.stringify(defeat));assert.ok(f.engine.publicSnapshot().recentWaves.some(w=>w.outcome==='defeat'));
  await f.restart();world=f.engine.publicSnapshot();assert.equal(world.players.filter(p=>p.synthetic).length,10);const afterRestart=f.store.load().checkpoint.world,denied=await f.command({type:'admin-scenario',scenario:'revive'});assert.equal(denied.ok,false);assert.equal(f.store.load().checkpoint.world.players.length,afterRestart.players.length);assert.equal(f.store.load().checkpoint.world.items.length,afterRestart.items.length);
 }finally{await f.close();}
});

test('preparation scenario refuses joined human participants without mutating profiles',async()=>{
 const f=await adminFixture();try{await f.command({type:'admin-test-mode',enabled:true});const before=f.store.load().checkpoint.world;const result=await f.command({type:'admin-scenario',scenario:'ten-players'});assert.equal(result.ok,false);assert.equal(result.code,'INCOMPATIBLE_ROSTER');assert.deepEqual(f.store.load().checkpoint.world.players,before.players);}finally{await f.close();}
});
