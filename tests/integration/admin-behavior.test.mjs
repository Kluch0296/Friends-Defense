import test from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {adminFixture} from '../admin-helpers.mjs';
import {fixture,moduleAt,sqliteTriggerFault,worldWithoutWallClock as gameplay} from '../helpers.mjs';
const {SQLiteStore}=await moduleAt('src/infrastructure/sqlite-store.ts');
const batch=(store,w)=>({expectedRevision:store.load().checkpoint.revision,checkpoint:{stateVersion:1,world:w,savedWallMs:w.lastObservedWallMs,gameMs:w.gameMs},identityInserts:[],receiptInserts:[],custodyInserts:[],auditInserts:[]});
// Schema 5 (8.3a, T1): no reward ledger or admin-control seals; refusals that only they gave are removed.
const success=async(f,op,id)=>{const r=await f.command(op,id);assert.equal(r.ok,true,JSON.stringify(r));return r;};
test('character controls preserve escrow, permanent consistency, medical gates, deadlines and original gear ownership',async()=>{
 const f=await adminFixture();try{
 const p0=f.engine.publicSnapshot().players[0],id=p0.id;const task=await f.engine.dispatch({kind:'simulator',actorId:'sim:admin-hero-0',commandId:'sim:paid-task',receivedWallMs:1e6},{type:'mine'});assert.equal(task.ok,true);const paid=f.store.load().checkpoint.world.players[0];assert.ok(paid.task);const escrow=paid.task.kind==='move'?paid.task.then?.escrow:paid.task.escrow;
 const beforeMotion=paid.motionEpoch,cell=f.engine.publicSnapshot().map.entryCells[0];await success(f,{type:'admin-player-teleport',playerId:id,cell});let w=f.store.load().checkpoint.world,p=w.players[0];assert.deepEqual(p.position,{x:cell.x+.5,y:cell.y+.5});assert.equal(p.motionEpoch,beforeMotion+1);assert.equal(p.task,null);for(const key of ['coins','ore','medkits'])assert.equal(p.resources[key],paid.resources[key]+(escrow?.[key]??0));assert.deepEqual(p.anchor,cell);assert.deepEqual(p.defenseAnchor,cell);
 await success(f,{type:'admin-player-stats',playerId:id,patch:{level:3,xp:9999,maxHp:222,shooting:20,endurance:18,medicine:17}});p=f.engine.publicSnapshot().players[0];assert.equal(p.maxHp,222);assert.equal(p.skills.shooting,20);assert.equal(p.skills.endurance,18);assert.equal(p.skills.medicine,17);assert.ok(p.level>=3&&p.level<=20);assert.ok(p.hp>0&&p.hp<=222);
 await success(f,{type:'admin-player-resources',playerId:id,delta:{coins:23,ore:-1,medkits:3}});const wallet=f.engine.publicSnapshot().players[0].resources;assert.equal(wallet.coins,p.resources.coins+23);assert.equal(wallet.ore,p.resources.ore-1);assert.equal(wallet.medkits,p.resources.medkits+3);
 for(const op of [{type:'admin-player-resources',playerId:id,delta:{coins:-1e9}},{type:'admin-player-teleport',playerId:id,cell:{x:63,y:63}},{type:'admin-player-wound',playerId:id},{type:'admin-player-hospital',playerId:id},{type:'admin-player-revive',playerId:id}]){const before=gameplay(f.store.load().checkpoint.world),r=await f.command(op);assert.equal(r.ok,false);assert.deepEqual(gameplay(f.store.load().checkpoint.world),before);assert.equal(f.engine.adminSnapshot().admin.storageReady,true);}
 await success(f,{type:'admin-time',paused:true});await success(f,{type:'admin-phase',action:'hero'});const original=f.store.load().checkpoint.world.items.map(i=>({id:i.id,ownerId:i.ownerId}));
 await success(f,{type:'admin-player-wound',playerId:id});p=f.engine.publicSnapshot().players[0];assert.equal(p.lifeState,'wounded');assert.equal(p.hp,0);assert.equal(p.bleedRemainingGameMs,45000);assert.equal(p.task,null);
 const revives=f.engine.publicSnapshot().stats.revives;await success(f,{type:'admin-player-revive',playerId:id});p=f.engine.publicSnapshot().players[0];assert.equal(p.lifeState,'alive');assert.equal(p.hp,Math.ceil(p.maxHp*.3));assert.equal(p.reviveCountThisWave,1);assert.equal(f.engine.publicSnapshot().stats.revives,revives+1);assert.equal(f.engine.publicSnapshot().bags.length,0);
 await success(f,{type:'admin-player-heal',playerId:id,hp:7});assert.equal(f.engine.publicSnapshot().players[0].hp,p.hp+7);await success(f,{type:'admin-player-role',playerId:id,role:'attack'});assert.equal(f.engine.publicSnapshot().players[0].role,'attack');
 for(const mode of ['manual-passive','auto-passive','active']){await success(f,{type:'admin-player-activity',playerId:id,mode});assert.equal(f.engine.publicSnapshot().players[0].activity,mode);assert.ok(f.engine.publicSnapshot().pauseReasons.includes('admin'));}
 await success(f,{type:'admin-player-hospital',playerId:id});w=f.store.load().checkpoint.world;p=w.players[0];assert.equal(p.lifeState,'hospitalized');assert.equal(p.hp,0);assert.equal(p.position,null);assert.equal(p.hospitalUntilWallMs-p.hospitalAdmissionWallMs,600000);const admission=p.hospitalAdmissionWallMs,bag=w.bags.find(b=>b.ownerId===id);assert.ok(bag);assert.ok(w.items.some(i=>i.ownerId===id&&i.location.kind==='bag'&&i.location.bagId===bag.id));assert.deepEqual(w.items.map(i=>({id:i.id,ownerId:i.ownerId})),original);
 for(const op of [{type:'admin-player-heal',playerId:id},{type:'admin-player-hospital',playerId:id},{type:'admin-player-revive',playerId:id},{type:'admin-player-teleport',playerId:id,cell}]){const before=gameplay(f.store.load().checkpoint.world);assert.equal((await f.command(op)).ok,false);assert.deepEqual(gameplay(f.store.load().checkpoint.world),before);}
 await success(f,{type:'admin-hospital-duration',seconds:1,applyToCurrent:false});assert.equal(f.store.load().checkpoint.world.players[0].hospitalUntilWallMs,admission+600000);await success(f,{type:'admin-hospital-duration',seconds:1,applyToCurrent:true});assert.equal(f.store.load().checkpoint.world.players[0].hospitalUntilWallMs,admission+1000);await success(f,{type:'admin-player-discharge',playerId:id});assert.equal(f.engine.publicSnapshot().players[0].deployed,false);assert.equal(f.engine.publicSnapshot().players[0].recoveryReady,true);await f.restart();assert.equal(f.engine.publicSnapshot().players[0].lifeState,'hospitalized');assert.equal(f.engine.publicSnapshot().players[0].deployed,false);
 await success(f,{type:'admin-run',action:'win'});await success(f,{type:'admin-time',paused:false});await f.step();assert.equal(f.engine.publicSnapshot().players[0].lifeState,'alive');assert.equal(f.engine.publicSnapshot().players[0].hp,f.engine.publicSnapshot().players[0].maxHp);assert.equal(f.engine.publicSnapshot().bags.length,0);assert.equal(new Set(f.store.load().checkpoint.world.items.map(i=>i.id)).size,f.store.load().checkpoint.world.items.length);
 }finally{await f.close();}
});
test('TD injection preserves natural schedule/lock; removal gives no reward; capacity counts terminal origins',async()=>{
 const f=await adminFixture();try{await success(f,{type:'admin-time',paused:true});await success(f,{type:'admin-phase',action:'td'});await success(f,{type:'admin-phase',action:'finish'});const before=f.store.load().checkpoint.world,runtime=structuredClone(before.tdRuntime),lock=structuredClone(before.threatLock),route=before.map.routes[0];await success(f,{type:'admin-enemy-spawn',kind:'brute',count:3,routeId:route.id,cell:route.cells[2]});let w=f.store.load().checkpoint.world;assert.deepEqual(w.tdRuntime.schedule,runtime.schedule);assert.equal(w.tdRuntime.scheduleIdentity,runtime.scheduleIdentity);assert.deepEqual(w.threatLock,lock);assert.equal(w.tdRuntime.adminSchedule.length,3);assert.equal(w.enemies.length,3);assert.equal(w.enemies[0].routeProgress,2/(route.cells.length-1));
 const wallet=w.players.map(p=>p.resources),killed=w.stats.tdKilled;await success(f,{type:'admin-enemy-remove',enemyId:w.enemies[0].id});w=f.store.load().checkpoint.world;assert.equal(w.stats.tdKilled,killed);assert.equal(w.stats.adminResolved,before.stats.adminResolved+1);assert.deepEqual(w.players.map(p=>p.resources),wallet);await f.restart();assert.equal(f.engine.publicSnapshot().enemies.length,2);
 await success(f,{type:'admin-phase',action:'hero'});const hd=f.engine.publicSnapshot();assert.equal(hd.run.tdOutcome.leaked,0);assert.equal(hd.enemies.length,0);assert.equal(hd.run.tdOutcome.adminResolved,runtime.schedule.length+3);
 for(let n=0;n<2;n++){await success(f,{type:'admin-enemy-spawn',kind:'runner',count:100});for(const e of [...f.engine.publicSnapshot().enemies])await success(f,{type:'admin-enemy-remove',enemyId:e.id});}
 await success(f,{type:'admin-enemy-spawn',kind:'runner',count:50});const unchanged=gameplay(f.store.load().checkpoint.world);assert.equal((await f.command({type:'admin-enemy-spawn',kind:'runner',count:1})).code,'CAPACITY_EXCEEDED');assert.deepEqual(gameplay(f.store.load().checkpoint.world),unchanged);assert.equal(f.store.load().checkpoint.world.counters.adminSpawns,250);await f.restart();await success(f,{type:'admin-run',action:'win'});assert.equal(f.engine.publicSnapshot().recentWaves.at(-1).stats.hdKilled,0);assert.equal(f.engine.publicSnapshot().recentWaves.at(-1).stats.adminResolved,runtime.schedule.length+253);
 }finally{await f.close();}
});
test('test attacks navigate and damage the selected non-first co-located hero, wall and core',async()=>{
 for(const scenario of ['player','wall','core']){const f=await adminFixture();try{await success(f,{type:'admin-time',paused:true});await success(f,{type:'admin-phase',action:'hero'});const before=f.engine.publicSnapshot(),selected=before.players[1];await success(f,{type:'admin-test-attack',scenario,...(scenario==='player'?{playerId:selected.id}:{}),kind:'fighter',count:1});let e=f.engine.publicSnapshot().enemies[0];assert.equal(e.targetId,scenario==='player'?selected.id:null);assert.equal(e.routeProgress,e.position.x<before.map.layout.wallColumn?1:0);const start={...e.position};await f.restart();await success(f,{type:'admin-time',paused:false});
 // The wall segment is drawn from a hash of the random waveId (hd-monster-routing chooseWall), so the walk differs per run: the first wall
 // hit lands between ~850 and ~1050 steps. The wall scenario steps until the hit, with a bound well above that spread.
 const wallHp=s=>s.walls.reduce((a,x)=>a+x.hp,0);
 if(scenario==='wall')for(let k=0;k<2400&&wallHp(f.engine.publicSnapshot())>=wallHp(before);k+=50)await f.step(50);else await f.step(scenario==='player'?40:1000);
 const after=f.engine.publicSnapshot();if(scenario==='player'){assert.ok(after.players[1].hp<before.players[1].hp);assert.equal(after.players[0].hp,before.players[0].hp);}else if(scenario==='core')assert.ok(after.enemies.length===0||after.enemies.some(x=>x.position.x!==start.x||x.position.y!==start.y),'the core-route enemy walks in, or the defenders kill it first');else assert.ok(after.walls.reduce((a,s)=>a+s.hp,0)<before.walls.reduce((a,s)=>a+s.hp,0),'a wall segment takes damage');assert.equal(f.engine.adminSnapshot().admin.storageReady,true);if(after.enemies[0])assert.ok(after.enemies[0].position.x!==start.x||after.enemies[0].position.y!==start.y||after.events.some(e=>e.kind==='hit'));}finally{await f.close();}}
});
test('a test ram can be sent to a structure but not a hero',async()=>{
 const f=await adminFixture();
 try{
  await success(f,{type:'admin-time',paused:true});
  await success(f,{type:'admin-phase',action:'hero'});
  const playerId=f.engine.publicSnapshot().players[0].id;
  const result=await f.command({type:'admin-test-attack',scenario:'player',playerId,kind:'ram',count:1});
  assert.equal(result.ok,false);
  assert.equal(result.code,'NO_TARGET');
  assert.equal(f.engine.publicSnapshot().enemies.length,0);
  await success(f,{type:'admin-test-attack',scenario:'wall',kind:'ram',count:1});
  assert.equal(f.engine.publicSnapshot().enemies[0].kind,'ram');
 }finally{await f.close();}
});

test('exact admin replay and stale queue checks preserve one effect and one audit, including restart',async()=>{
 const f=await adminFixture();try{const id=f.engine.publicSnapshot().players[0].id,before=f.engine.publicSnapshot().players[0].resources.coins,op={type:'admin-player-resources',playerId:id,delta:{coins:17}},r=await success(f,op,'admin:durable-same');assert.equal(f.engine.publicSnapshot().players[0].resources.coins,before+17);assert.deepEqual(await f.command(op,'admin:durable-same'),r);await f.restart();assert.deepEqual(await f.command(op,'admin:durable-same'),r);assert.equal(f.engine.publicSnapshot().players[0].resources.coins,before+17);assert.equal(f.store.db.prepare('SELECT count(*) n FROM admin_audit WHERE requestId=?').get('admin:durable-same').n,1);assert.equal((await f.command({...op,delta:{coins:18}},'admin:durable-same')).code,'IDEMPOTENCY_CONFLICT');
 const s=f.engine.publicSnapshot(),expected={mapId:s.map.id,phaseId:s.run.phaseId},a=f.engine.dispatch({kind:'admin',actorId:'admin',commandId:'admin:queued-phase',receivedWallMs:s.serverWallMs,expected},{type:'admin-phase',action:'td'}),b=f.engine.dispatch({kind:'admin',actorId:'admin',commandId:'admin:queued-teleport',receivedWallMs:s.serverWallMs,expected},{type:'admin-player-teleport',playerId:id,cell:s.map.entryCells[0]});assert.equal((await a).ok,true);assert.equal((await b).code,'STALE_CONTEXT');assert.equal(f.engine.publicSnapshot().map.kind,'td');
 }finally{await f.close();}
});
// 8.3a (T3/T8/T9): the admin change is accepted in memory; the abort or the uncertain acknowledgement hits the save of the next save
// point (the stage entry of admin-phase hero). The seeded roster is saved first with the test's store, so a freeze publishes it.
test('admin critical-commit abort and uncertain acknowledgement freeze safely; restart resolves exact receipt once',async()=>{
 for(const fault of ['abort','uncertain']){const f=await adminFixture();try{f.store.save('stage');const id=f.engine.publicSnapshot().players[0].id,before=f.engine.publicSnapshot(),op={type:'admin-player-resources',playerId:id,delta:{coins:17}};let fired;if(fault==='abort')fired=sqliteTriggerFault(f.store,"CREATE TRIGGER admin_abort BEFORE INSERT ON world BEGIN SELECT RAISE(ABORT,'admin-abort'); END");else{const save=f.store.save.bind(f.store);f.store.save=kind=>{save(kind);const e=new Error('STORAGE_UNAVAILABLE');e.outcome='uncertain';throw e;};}
 assert.equal((await f.command(op,'admin:fault-exact')).ok,true);if(fired)assert.equal(fired(),0);assert.equal((await f.command({type:'admin-phase',action:'hero'},'admin:fault-stage')).code,'STORAGE_UNAVAILABLE');assert.equal(f.engine.adminSnapshot().admin.storageReady,false);if(fault==='abort')assert.deepEqual(f.engine.publicSnapshot().players,before.players);if(fired)assert.equal(fired(),1);await f.restart();if(fault==='abort'){assert.equal(f.store.findReceipt('admin:fault-exact'),null);assert.equal(f.engine.publicSnapshot().players[0].resources.coins,before.players[0].resources.coins);await success(f,op,'admin:fault-exact');}else assert.equal(f.store.findReceipt('admin:fault-exact').result.ok,true);assert.equal(f.engine.publicSnapshot().players[0].resources.coins,before.players[0].resources.coins+17);const result=await success(f,op,'admin:fault-exact');assert.deepEqual(result,f.store.findReceipt('admin:fault-exact').result);f.store.save('stage');assert.equal(f.store.db.prepare('SELECT count(*) n FROM admin_audit WHERE requestId=?').get('admin:fault-exact').n,1);
 }finally{await f.close();}}
});
test('historical receipt tampering fails load and real commit after public-history eviction',async()=>{
 const f=await adminFixture();try{await success(f,{type:'admin-time',paused:true});await success(f,{type:'admin-phase',action:'hero'});await success(f,{type:'admin-enemy-spawn',kind:'runner',count:1},'admin:tamper-spawn');await success(f,{type:'admin-enemy-remove',enemyId:f.engine.publicSnapshot().enemies[0].id},'admin:tamper-remove');for(let n=0;n<21;n++)await success(f,{type:'admin-run',action:'win'});assert.equal(f.engine.publicSnapshot().recentWaves.length,20);
 for(const kind of ['receipt']){const copy=join(fixture(),kind+'.sqlite');await f.store.backup(copy);const store=new SQLiteStore(copy),w=store.load().checkpoint.world,pending=batch(store,w),db=new DatabaseSync(copy);try{db.prepare('UPDATE command_receipts SET resultJson=json_set(resultJson,\'$.ok\',0) WHERE commandId=?').run('admin:tamper-spawn');}finally{db.close();}store.commit(pending);assert.throws(()=>store.save('stage'),e=>e.outcome==='not-committed',kind+' real save (8.3a T8: the commit is accepted in memory; the save refuses)');store.close();assert.throws(()=>new SQLiteStore(copy),/STORAGE_INVALID/,kind+' load');}
 }finally{await f.close();}
});

test('injected TD foes follow actual routes, retain true leaks through handoff, and allow later natural play after restart',async()=>{
 const f=await adminFixture();try{await success(f,{type:'admin-time',paused:true});await success(f,{type:'admin-phase',action:'td'});await success(f,{type:'admin-phase',action:'finish'});const route=f.engine.publicSnapshot().map.routes[0];await success(f,{type:'admin-enemy-spawn',kind:'runner',count:2,routeId:route.id,cell:route.cells.at(-2)});const ids=f.engine.publicSnapshot().enemies.map(e=>e.id);await success(f,{type:'admin-time',paused:false});await f.step(30);assert.equal(f.engine.publicSnapshot().stats.tdLeaked,2);await success(f,{type:'admin-time',paused:true});await f.restart();await success(f,{type:'admin-phase',action:'hero'});assert.deepEqual(f.store.load().checkpoint.world.leaks.map(e=>e.id),ids);await success(f,{type:'admin-time',paused:false});await f.step(3);assert.deepEqual(f.engine.publicSnapshot().enemies.map(e=>e.id).filter(id=>ids.includes(id)),ids);await success(f,{type:'admin-time',paused:true});assert.equal(f.engine.publicSnapshot().run.tdOutcome.transferred,2);await f.restart();await success(f,{type:'admin-enemy-spawn',kind:'fighter',count:1});assert.equal(f.engine.publicSnapshot().enemies.length,3);await success(f,{type:'admin-run',action:'win'});assert.equal(f.engine.publicSnapshot().recentWaves.at(-1).stats.tdLeaked,2);assert.equal(f.engine.publicSnapshot().recentWaves.at(-1).stats.hdKilled,0);await f.restart();await success(f,{type:'admin-phase',action:'td'});await success(f,{type:'admin-phase',action:'finish'});await success(f,{type:'admin-time',paused:false});await f.step(3);assert.ok(f.engine.publicSnapshot().enemies.length>0);await f.restart();assert.equal(f.engine.adminSnapshot().admin.storageReady,true);
 }finally{await f.close();}
});
test('HD cumulative-origin counter survives restart and clears with the finished run',async()=>{
 const f=await adminFixture();try{await success(f,{type:'admin-time',paused:true});await success(f,{type:'admin-phase',action:'hero'});await success(f,{type:'admin-enemy-spawn',kind:'runner',count:2});await success(f,{type:'admin-enemy-remove',enemyId:f.engine.publicSnapshot().enemies[0].id});const before=f.store.load();assert.equal(before.checkpoint.world.counters.adminSpawns,2);
 await f.restart();assert.equal(f.store.load().checkpoint.world.counters.adminSpawns,2);await success(f,{type:'admin-run',action:'win'});assert.equal(f.store.load().checkpoint.world.counters.adminSpawns,undefined);
 }finally{await f.close();}
});

test('a player attack order survives a restart and yields to a new walk before resuming the attack role',async t=>{
 const f=await adminFixture();
 t.after(()=>f.close());
 let sequence=0;
 const playerCommand=command=>{
  f.elapseWall();
  return f.engine.dispatch({kind:'simulator',actorId:'sim:admin-hero-0',commandId:'sim:attack-order-'+ ++sequence,receivedWallMs:f.engine.publicSnapshot().serverWallMs},command);
 };
 const adminCommand=async operation=>assert.equal((await f.command(operation)).ok,true);
 const player=()=>f.store.load().checkpoint.world.players[0];
 const focus=()=>player().attackIntent;
 assert.equal((await playerCommand({type:'attack-enemy',enemyId:'missing'})).code,'WRONG_PHASE');
 await adminCommand({type:'admin-phase',action:'hero'});
 await adminCommand({type:'admin-enemy-spawn',kind:'brute',count:1,cell:{x:32,y:12}});
 const selected=f.engine.publicSnapshot().enemies[0];
 const order={type:'attack-enemy',enemyId:selected.id};
 assert.equal((await playerCommand({type:'set-role',role:'attack'})).ok,true);
 assert.equal((await playerCommand(order)).code,'ATTACK_ORDERED');
 await f.step(2);
 assert.equal(focus()?.targetId,selected.id);
 assert.equal(focus()?.ordered,true);
 const chase=player().task;
 assert.ok(chase?.id.startsWith('role_'));

 assert.equal((await playerCommand({type:'attack-enemy',enemyId:'missing'})).code,'NO_TARGET');
 assert.equal((await playerCommand({type:'status'})).ok,true);
 assert.equal(player().task.id,chase.id);
 await f.restart();
 assert.equal(focus()?.ordered,true);
 assert.equal(focus()?.targetId,selected.id);

 const at=player().position,cell={x:Math.floor(at.x),y:Math.floor(at.y)};
 const step=f.engine.publicSnapshot().map.walkable.find(c=>c.x===cell.x-1&&c.y===cell.y);
 assert.ok(step);
 assert.equal((await playerCommand({type:'move',cell:step})).code,'MOVING');
 assert.equal(focus(),undefined);
 const walk=player().task.id;
 for(let i=0;i<100&&player().task?.id===walk;i++)await f.step();
 assert.equal(player().role,'attack');
 assert.ok(player().task?.id.startsWith('role_'));
 assert.equal(focus()?.ordered,undefined);

 assert.equal((await playerCommand(order)).code,'ATTACK_ORDERED');
 await f.step();
 assert.equal((await playerCommand({type:'move',cell,queued:true})).code,'COMMAND_QUEUED');
 assert.equal(focus(),undefined);
 await f.step();
 assert.deepEqual(player().task?.targetCell,cell);
 assert.ok(!player().task.id.startsWith('role_'));
});
