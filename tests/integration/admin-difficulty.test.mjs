import test from 'node:test';
import assert from 'node:assert/strict';
import {adminFixture} from '../admin-helpers.mjs';

test('difficulty staging survives restart, applies on next lock, and current override resets one test schedule',async()=>{
 const f=await adminFixture();
 try{
  const command=async operation=>{const result=await f.command(operation);assert.equal(result.ok,true,JSON.stringify({operation,result}));await f.restart();return result;};
  await command({type:'admin-difficulty',scope:'next-wave',patch:{baseBudget:240}});
  assert.equal((f.engine.adminSnapshot().admin.editableConfig.pendingDifficulty).baseBudget,240);
  await command({type:'admin-phase',action:'hero'});await command({type:'admin-phase',action:'next-wave'});await command({type:'admin-phase',action:'td'});
  let world=f.engine.publicSnapshot();assert.equal(world.difficulty.coefficients.baseBudget,240);assert.equal(f.engine.adminSnapshot().admin.editableConfig.pendingDifficulty,null);assert.ok(world.difficulty.lockedBudget>=240);
  const oldMap=world.map.id,oldPhase=world.run.phaseId,priorBudget=f.store.load().checkpoint.world.threatLock.previousBudget,preTestLockedBudget=f.store.load().checkpoint.world.threatLock.lockedBudget;
  await command({type:'admin-difficulty',scope:'test-current',patch:{enemyHpGrowth:1.5,activeWeight:2.5}});world=f.engine.publicSnapshot();assert.notEqual(world.map.id,oldMap);assert.notEqual(world.run.phaseId,oldPhase);assert.equal(world.difficulty.coefficients.enemyHpGrowth,1.5);assert.equal(world.difficulty.coefficients.activeWeight,2.5);assert.equal(world.difficulty.coefficients.testCurrent,1);const reweighted=f.store.load().checkpoint.world.threatLock;assert.ok(reweighted.players.every(p=>p.contribution===Math.round((p.activity==='active'?2.5:reweighted.coefficients.passiveWeight)*(p.eligible?(p.lifeState==='alive'?1:p.lifeState==='wounded'?reweighted.coefficients.woundedWeight:0):0)*1e6)/1e6));assert.equal(f.store.load().checkpoint.world.threatLock.previousBudget,priorBudget);assert.equal(f.store.load().checkpoint.world.threatLock.preTestLockedBudget,preTestLockedBudget);
  await command({type:'admin-map-regenerate',seed:'current-test-replay'});world=f.engine.publicSnapshot();assert.equal(world.difficulty.coefficients.testCurrent,1);assert.equal(world.difficulty.coefficients.enemyHpGrowth,1.5);await command({type:'admin-phase',action:'hero'});await command({type:'admin-phase',action:'next-wave'});await command({type:'admin-phase',action:'td'});assert.equal(f.store.load().checkpoint.world.threatLock.previousBudget,preTestLockedBudget);
 }finally{await f.close();}
});
