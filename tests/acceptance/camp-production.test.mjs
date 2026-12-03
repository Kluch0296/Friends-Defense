import test from 'node:test';import assert from 'node:assert/strict';import {join} from 'node:path';import {DatabaseSync} from 'node:sqlite';import {fixture,environment,waitFor} from '../helpers.mjs';import {port,launch,halt,send,ready,crash,adminActivity} from './production-harness.mjs';
const snap=async url=>(await fetch(url+'/api/snapshot',{signal:AbortSignal.timeout(5000)})).json();const sleep=ms=>new Promise(r=>setTimeout(r,ms));
test('camp production: Russian !руда through the production entry travels, survives a SIGKILL mid-travel, mines once and replays receipts without repeating',{timeout:240000},async()=>{
 const dir=fixture(),p=await port(),file=environment(dir,p),url='http://127.0.0.1:'+p;let instance=launch(file);
 try{
  await ready(instance,url);
  const joined=await send(dir,{receipt:'camp_join',displayName:'Ира'});assert.equal(joined.ok,true);
  const mine=await send(dir,{receipt:'camp_mine',command:'!руда'});assert.equal(mine.ok,true);assert.equal(mine.code,'TASK_ROUTED');
  let s=await snap(url);assert.equal(s.players[0].task.kind,'mine');assert.equal(s.players[0].task.dueGameMs,null);assert.equal(s.players[0].resources.coins,160);
  const train=await send(dir,{receipt:'camp_train',command:'!тир'});assert.equal(train.ok,true);assert.equal(train.code,'TASK_ROUTED');
  s=await snap(url);assert.equal(s.players[0].resources.coins,160);
  const cancel=await send(dir,{receipt:'camp_cancel',command:'!отмена'});assert.equal(cancel.ok,true);
  s=await snap(url);assert.equal(s.players[0].resources.coins,160);assert.equal(s.players[0].task,null);
  const mine2=await send(dir,{receipt:'camp_mine2',command:'!руда'});assert.equal(mine2.ok,true);assert.equal(mine2.code,'TASK_ROUTED');
  const taskId=mine2.data.entityId;
  s=await snap(url);const start=s.players[0].position;
  await waitFor(async()=>{const q=(await snap(url)).players[0].position;return Math.abs(q.x-start.x)+Math.abs(q.y-start.y)>0.3;},60000);
  await sleep(1500);
  // 8.3a T3: a SIGKILL restores the latest save; the only player's pause save mid-travel keeps the task, the admin resume restores it after restart.
  assert.equal((await adminActivity(url,'manual-passive',{requestId:'camp_save_pause'})).code,'ADMIN_PLAYER_ACTIVITY');
  await crash(instance);
  instance=launch(file);await ready(instance,url);
  s=await snap(url);assert.equal(s.players[0].task.kind,'mine');assert.equal(s.players[0].task.id,taskId);assert.equal(s.players[0].resources.coins,160);
  assert.equal((await adminActivity(url,'active',{requestId:'camp_resume'})).code,'ADMIN_PLAYER_ACTIVITY');
  // run24: mining repeats; the first period paid once (+15/+3) and the next one started under a new task id. !отмена stops it.
  await waitFor(async()=>{const q=(await snap(url)).players[0];return q.resources.ore===7&&q.resources.coins===175&&q.task?.kind==='mine'&&q.task.id!==taskId;},120000);
  assert.equal((await send(dir,{receipt:'camp_stop_repeat',command:'!отмена'})).ok,true);
  assert.deepEqual(await send(dir,{receipt:'camp_mine',command:'!руда'}),mine);
  assert.deepEqual(await send(dir,{receipt:'camp_mine2',command:'!руда'}),mine2);
  await sleep(3000);
  s=await snap(url);assert.equal(s.players[0].resources.ore,7);assert.equal(s.players[0].resources.coins,175);assert.equal(s.players[0].task,null);
  assert.equal((await adminActivity(url,'manual-passive',{requestId:'camp_save_pause_2'})).code,'ADMIN_PLAYER_ACTIVITY');
  await halt(instance);
  // Schema 5 (8.3a, T1): no task reward rows; the paid mining result (+15 coins, +3 ore) is the saved world's wallet.
  const db=new DatabaseSync(join(dir,'world.sqlite'),{readOnly:true});let saved;
  try{saved=JSON.parse(db.prepare('SELECT json FROM world WHERE id=1').get().json);}finally{db.close();}
  assert.ok(taskId);const hero=saved.players[0];assert.equal(hero.resources.coins,175);assert.equal(hero.resources.ore,7);assert.equal(hero.task,null);
 }finally{await halt(instance);}
});
