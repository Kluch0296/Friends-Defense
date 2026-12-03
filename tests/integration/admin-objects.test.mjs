import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {adminFixture} from '../admin-helpers.mjs';
import {moduleAt} from '../helpers.mjs';
const {wallNearCore}=await moduleAt('src/domain/home-defense.ts');
const FORT_SLOTS=[{x:20,y:12},{x:20,y:14},{x:22,y:12},{x:22,y:14},{x:24,y:13}];
const tdBuildGameMs=JSON.parse(readFileSync('config/game.json','utf8')).phases.tdBuildGameMs;

test('protected tower, fort, and test gear operations preserve item custody through restart',async()=>{
 const f=await adminFixture();
 try{
  const command=async operation=>{const result=await f.command(operation);assert.equal(result.ok,true,JSON.stringify({operation,result}));assert.equal(f.engine.adminSnapshot().admin.storageReady,true);await f.restart();return result;};
  const owner=f.engine.publicSnapshot().players[0].id;
  await command({type:'admin-test-mode',enabled:true});
  await command({type:'admin-phase',action:'td'});
  let world=f.engine.publicSnapshot(),cell=world.map.buildable.find(at=>!world.map.routes.some(route=>route.cells.some(point=>point.x===at.x&&point.y===at.y)));
  assert.ok(cell);
  await command({type:'admin-tower-create',kind:'fire',cell,ownerId:owner,level:2,bypassCost:true});
  let tower=f.engine.publicSnapshot().towers.find(value=>value.cell.x===cell.x&&value.cell.y===cell.y);assert.ok(tower);assert.equal(tower.level,2);
  await command({type:'admin-tower-level',towerId:tower.id,level:3,bypassCost:true});assert.equal(f.engine.publicSnapshot().towers.find(value=>value.id===tower.id).level,3);
  await command({type:'admin-tower-remove',towerId:tower.id});assert.equal(f.engine.publicSnapshot().towers.some(value=>value.id===tower.id),false);
  const beforeReset=f.engine.publicSnapshot(),frozenRoster=structuredClone(f.store.load().checkpoint.world.threatLock.players),previousBudget=f.store.load().checkpoint.world.threatLock.previousBudget,unresolved=f.store.load().checkpoint.world.tdRuntime.schedule.length;
  await command({type:'admin-map-regenerate',seed:'ticket-7-2-replay'});let first=f.engine.publicSnapshot();assert.equal(first.map.seed,'ticket-7-2-replay');assert.equal(first.run.phase,'td-build');assert.notEqual(first.map.id,beforeReset.map.id);assert.notEqual(first.run.phaseId,beforeReset.run.phaseId);assert.deepEqual(f.store.load().checkpoint.world.threatLock.players,frozenRoster);assert.equal(f.store.load().checkpoint.world.threatLock.previousBudget,previousBudget);assert.equal(first.stats.adminResolved,beforeReset.stats.adminResolved+unresolved);
  const firstFingerprint=first.map.fingerprint,firstMapId=first.map.id;await command({type:'admin-map-regenerate',seed:'ticket-7-2-replay'});first=f.engine.publicSnapshot();assert.equal(first.map.fingerprint,firstFingerprint);assert.notEqual(first.map.id,firstMapId);assert.equal(first.run.phase,'td-build');assert.ok(first.run.phaseRemainingGameMs>=59000);
  await command({type:'admin-phase',action:'finish'});let assault=f.engine.publicSnapshot();const route=assault.map.routes[0];await command({type:'admin-enemy-spawn',kind:'fighter',count:2,routeId:route.id});assault=f.engine.publicSnapshot();const pending=new Set([...assault.enemies.map(enemy=>enemy.id),...f.store.load().checkpoint.world.enemySchedule.filter(enemy=>enemy.outcome==='scheduled'||enemy.outcome==='active').map(enemy=>enemy.id)]),priorResolved=assault.stats.adminResolved;
  await command({type:'admin-map-regenerate',seed:'ticket-7-2-assault-reset'});const assaultReset=f.engine.publicSnapshot();assert.equal(assaultReset.run.phase,'td-build');assert.equal(assaultReset.enemies.length,0);assert.equal(assaultReset.stats.adminResolved,priorResolved+pending.size);
  await command({type:'admin-phase',action:'hero'});
  world=f.engine.publicSnapshot();const fortCell=FORT_SLOTS.find(at=>!world.forts.some(fort=>fort.cell.x===at.x&&fort.cell.y===at.y));assert.ok(fortCell);
  await command({type:'admin-fort-create',kind:'sentry',cell:fortCell,ownerId:owner,bypassCost:true});
  const fort=f.engine.publicSnapshot().forts.find(value=>value.cell.x===fortCell.x&&value.cell.y===fortCell.y);assert.ok(fort);
  await command({type:'admin-fort-remove',fortId:fort.id});
  const bagCell=f.engine.publicSnapshot().map.entryCells[0];
  const created=await command({type:'admin-bag-create',ownerId:owner,cell:bagCell,catalogIds:['shotgun']});
  const item=f.engine.publicSnapshot().bags.flatMap(bag=>bag.items).find(value=>value.ownerId===owner&&value.catalogId==='shotgun');assert.ok(item);
  const bag=f.engine.publicSnapshot().bags.find(value=>value.items.some(entry=>entry.id===item.id));assert.ok(bag);
  await command({type:'admin-bag-move',bagId:bag.id,cell:f.engine.publicSnapshot().map.walkable.find(at=>at.x!==bagCell.x||at.y!==bagCell.y)});
  await command({type:'admin-item-return',itemId:item.id});
  const after=f.engine.publicSnapshot();assert.equal(after.bags.some(value=>value.items.some(entry=>entry.id===item.id)),false);assert.ok(after.players.find(value=>value.id===owner).storedItems.some(value=>value.id===item.id));
  assert.ok(f.engine.custody(item.id).some(entry=>entry.cause==='admin-test-bag'));
  assert.ok(f.engine.custody(item.id).some(entry=>entry.cause==='admin-return'));
  await command({type:'admin-test-redrop',playerId:owner});
  const hospitalized=f.engine.publicSnapshot().players.find(value=>value.id===owner);assert.equal(hospitalized.lifeState,'hospitalized');assert.ok(f.engine.publicSnapshot().bags.some(value=>value.ownerId===owner));
  await command({type:'admin-test-attack',scenario:'wall',kind:'fighter',count:1});const liveFoeCount=f.engine.publicSnapshot().enemies.length;assert.ok(liveFoeCount>0);
  const runBefore=f.engine.publicSnapshot().run.id,shotgun=f.store.load().checkpoint.world.items.find(value=>value.catalogId==='shotgun'&&value.ownerId===owner);assert.ok(shotgun);await command({type:'admin-hull-health',target:'core',hp:0});
  const afterDefeat=f.engine.publicSnapshot();assert.notEqual(afterDefeat.run.id,runBefore);assert.ok(afterDefeat.recentWaves.some(value=>value.outcome==='defeat'));assert.equal(afterDefeat.enemies.length,0);assert.equal(JSON.parse(f.store.db.prepare('SELECT json FROM admin_audit ORDER BY rowid DESC LIMIT 1').get().json).operation.type,'admin-hull-health');assert.ok(f.engine.publicSnapshot().run.outcome==='defeat'||afterDefeat.recentWaves.some(value=>value.outcome==='defeat'));
  // 8.3a D8 (T7): the defeat makes the shotgun a tombstone and the Preparation entry folds it, so the admin return finds no item (was
  // ITEM_UNAVAILABLE on the kept tombstone); the lost item still never comes back.
  assert.equal(f.store.load().checkpoint.world.items.some(value=>value.id===shotgun.id),false,'the lost shotgun is folded on entry to Preparation');const refused=await f.command({type:'admin-item-return',itemId:shotgun.id});assert.equal(refused.ok,false);assert.equal(refused.code,'NO_TARGET');assert.equal(f.store.load().checkpoint.world.items.some(value=>value.id===shotgun.id),false);
  await command({type:'admin-test-mode',enabled:false});await command({type:'admin-phase',action:'td'});const current=f.engine.publicSnapshot(),buildCell=current.map.buildable[0],before=f.store.load().checkpoint.world.towers.length;const denied=await f.command({type:'admin-tower-create',kind:'fire',cell:buildCell,ownerId:owner,level:1,bypassCost:true});assert.equal(denied.ok,false);assert.ok(['TEST_MODE_REQUIRED','NOT_ALIVE','NOT_DEPLOYED'].includes(denied.code));assert.equal(f.store.load().checkpoint.world.towers.length,before);
 }finally{await f.close();}
});

test('TD reset preserves an earned kill reward and leak history after restart and exact replay',async()=>{
 const f=await adminFixture();
 const ok=async (operation, id)=>{const result=await f.command(operation,id);assert.equal(result.ok,true,JSON.stringify(result));return result;};
 // Schema 5 (8.3a, T1): the earned kill reward is the world's wallets and stats.rewards, not a ledger row.
 try{
  await ok({type:'admin-phase',action:'td'});
  await ok({type:'admin-map-regenerate',seed:'reset-historical-probe'});
  const before=f.engine.publicSnapshot(),route=before.map.routes[0];
  const cell=before.map.buildable.find(c=>Math.hypot(c.x-route.spawn.x,c.y-route.spawn.y)<=2);
  assert.ok(cell,'valid tower cell near spawn');
  await ok({type:'admin-tower-create',kind:'machinegun',cell,ownerId:before.players[0].id,level:3,bypassCost:true});
  await ok({type:'admin-phase',action:'finish'});
  await ok({type:'admin-enemy-spawn',kind:'runner',count:1,routeId:route.id,cell:route.cells.at(-2)});
  for(let i=0;i<30;i++){await f.step(10);const s=f.engine.publicSnapshot();if(s.stats.tdKilled>0&&s.stats.tdLeaked>0)break;}
  const s=f.engine.publicSnapshot();assert.ok(s.stats.tdKilled>0,'real kill');assert.ok(s.stats.tdLeaked>0,'real leak');assert.ok(Object.values(s.stats.rewards).some(n=>n>0),'the kill earned a reward');
  const cash=s.players.map(p=>p.resources.coins),rewards=s.stats.rewards;
  const request='admin:reset-historical-probe';
  const operation={type:'admin-map-regenerate',seed:'reset-after-history'};
  const reset=await ok(operation,request);await f.restart();
  const restored=f.engine.publicSnapshot();assert.equal(restored.run.phase,'td-build');assert.equal(restored.run.phaseRemainingGameMs,tdBuildGameMs);assert.notEqual(restored.map.id,s.map.id);
  assert.deepEqual(restored.players.map(p=>p.resources.coins),cash);assert.deepEqual(restored.stats.rewards,rewards);assert.equal(restored.stats.tdKilled,s.stats.tdKilled);assert.equal(restored.stats.tdLeaked,s.stats.tdLeaked);assert.equal(restored.run.leaksPending,0);
  assert.deepEqual(await f.command(operation,request),reset);assert.deepEqual(f.engine.publicSnapshot().players.map(p=>p.resources.coins),cash);assert.deepEqual(f.engine.publicSnapshot().stats.rewards,rewards);
 }finally{await f.close();}
});
