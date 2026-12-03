import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {tdHarness,td,state,domains,schedule,makeEnemy,makeTower,enterDirectAssault,awardPoolOracle} from '../td-settlement-helpers.mjs';
const {string}=await import('../helpers.mjs').then(async h=>h.moduleAt('src/shared/validation.ts'));

function addIdleTower(w,config,index,owner){
 const tower=makeTower(w,config,index);
 tower.ownerId=owner.id;
 w.tdRuntime.attackDue.at(-1).nextAttackDueGameMs=w.gameMs+10_000;
}

function prepareFight(source,config,{cursor=0,reserve=0,active=1,enemyReward=100,reverse=false,owners=active}={}){
 const w=structuredClone(source);enterDirectAssault(w);w.remainderCursor=cursor;w.teamReserve=reserve;w.stats.teamReserve=reserve;
 const chosenKind=w.tdRuntime.schedule[0].kind;config.combat.enemies.find(e=>e.kind===chosenKind).reward=enemyReward;
 for(let i=0;i<w.players.length;i++){const p=w.players[i];p.joined=i<active;p.manualPassive=false;p.lastEngagementWallMs=w.lastObservedWallMs;if(!p.joined){p.deployed=false;p.deployedMapId=null;p.position=null;p.anchor=null;p.task=null;}}
 if(reverse)w.players.reverse();
 const enemy=makeEnemy(w,config,0,{hp:1}),level=config.catalogs.towers.find(e=>e.kind==='machinegun').levels[0];level.damage=10_000;level.rangeCells=100;
 const [firstOwner,...otherOwners]=w.players.filter(p=>p.joined).slice(0,owners);
 const gun=makeTower(w,config,0,{damage:10_000});gun.ownerId=firstOwner.id;
 otherOwners.forEach((owner,index)=>addIdleTower(w,config,index+1,owner));
 return {w,enemy,config};
}
// 8.3b V1 (TB2): a TD kill is observed in the world, not in a ledger row — every player's coin and reward-statistic gain, the team
// reserve and the remainder cursor before and after, the kill count and the step's kill events (in settlement order).
function observe(w,step){const before=structuredClone(w),old=new Map(before.players.map(p=>[p.id,p]));step();
 const gain=value=>Object.fromEntries(w.players.map(p=>[p.id,value(p,w)-value(old.get(p.id),before)]));
 return {coins:gain(p=>p.resources.coins),rewards:gain((p,x)=>x.stats.rewards[p.id]??0),reserveBefore:before.teamReserve,reserveAfter:w.teamReserve,cursorBefore:before.remainderCursor,cursorAfter:w.remainderCursor,killed:w.stats.tdKilled-before.stats.tdKilled,kills:w.events.filter(e=>e.kind==='kill'&&!before.events.some(x=>x.id===e.id))};}
function fireAndLand(w,config){
 td.stepTDCombat(w,{},config);
 const shot=w.events.findLast(event=>event.kind==='shot');
 assert.ok(shot?.shot);
 w.gameMs=shot.shot.impactGameMs;
 td.stepTDCombat(w,{},config);
}
function kill(w,enemy,config){w.enemies.push(enemy);return observe(w,()=>fireAndLand(w,config));}
// The gains every player must show for these shares: the share amount, and zero for every other player (a zero share is a zero gain).
const gains=(w,shares)=>Object.fromEntries(w.players.map(p=>[p.id,shares.find(s=>s.playerId===p.id)?.amount??0]));
const assertShares=(o,w,shares,message)=>{assert.deepEqual(o.coins,gains(w,shares),message);assert.deepEqual(o.rewards,gains(w,shares),message);};
const total=gain=>Object.values(gain).reduce((sum,value)=>sum+value,0);

test('kill pools conserve 100 and 101 coins for 1, 2, 4, and 10 active owners, one share per owner',async()=>{
 const f=await tdHarness({players:10});try{
  for(const count of [1,2,4,10])for(const pool of [100,101]){
   const config=structuredClone(f.config),{w,enemy}=prepareFight(f.baseline,config,{active:count,enemyReward:pool,cursor:7,reverse:pool===101});
   const eligible=w.players.filter(p=>p.joined).map(p=>p.id);
   const spectator=w.players.find(p=>!p.joined);
   if(spectator)spectator.joined=true;
   addIdleTower(w,config,count,w.players.find(p=>p.id===w.towers[0].ownerId));
   const expected=awardPoolOracle(pool,eligible,7),o=kill(w,enemy,config);
   assert.equal(o.killed,1);assert.equal(o.kills.length,1);assert.equal(total(o.coins)+o.reserveAfter-o.reserveBefore,pool);assertShares(o,w,expected.shares);assert.equal(o.cursorBefore,7);assert.equal(o.cursorAfter,expected.cursor);
   assert.equal(o.reserveAfter,0);assert.equal(w.stats.tdKilled,1);assert.equal(w.stats.teamReserve,0);
   for(const share of expected.shares){const player=w.players.find(p=>p.id===share.playerId);assert.equal(player.resources.coins,160+share.amount);assert.equal(w.stats.rewards[share.playerId],share.amount);}
  }
 }finally{await f.close();}
});

test('small and zero pools record zero shares, while a no-recipient kill reserves and the next active kill drains it',async()=>{
 const f=await tdHarness({players:2,enemies:2});try{
  const config=structuredClone(f.config),w=structuredClone(f.baseline);enterDirectAssault(w);const kind=w.tdRuntime.schedule[0].kind;config.combat.enemies.find(e=>e.kind===kind).reward=3;
  for(const p of w.players)p.joined=false;w.remainderCursor=29;w.teamReserve=0;w.stats.teamReserve=0;
  const first=makeEnemy(w,config,0,{hp:1}),level=config.catalogs.towers.find(e=>e.kind==='machinegun').levels[0];level.damage=10_000;level.rangeCells=100;makeTower(w,config,0,{damage:10_000});
  let o=kill(w,first,config);assert.equal(o.killed,1);assertShares(o,w,[]);assert.equal(o.reserveAfter,3);assert.equal(o.cursorBefore,29);assert.equal(o.cursorAfter,29);assert.equal(w.teamReserve,3);
  w.towers=[];w.tdRuntime.attackDue=[];w.players[0].joined=true;const second=makeEnemy(w,config,1,{hp:1});config.combat.enemies.find(e=>e.kind===second.kind).reward=0;makeTower(w,config,1,{damage:10_000});
  o=kill(w,second,config);assert.equal(o.killed,1);assertShares(o,w,[{playerId:w.players[0].id,amount:3}]);assert.equal(o.reserveBefore,3);assert.equal(o.reserveAfter,0);assert.equal(w.stats.teamReserve,0);
  w.towers=[];w.tdRuntime.attackDue=[];const zeroConfig=structuredClone(config);zeroConfig.combat.enemies.find(e=>e.kind===w.tdRuntime.schedule[0].kind).reward=0;const thirdWorld=structuredClone(f.baseline);enterDirectAssault(thirdWorld);for(const p of thirdWorld.players)p.joined=false;thirdWorld.players[0].joined=true;const third=makeEnemy(thirdWorld,zeroConfig,0,{hp:1});const zeroLevel=zeroConfig.catalogs.towers.find(e=>e.kind==='machinegun').levels[0];zeroLevel.damage=10_000;zeroLevel.rangeCells=100;makeTower(thirdWorld,zeroConfig,0,{damage:10_000});o=kill(thirdWorld,third,zeroConfig);assert.equal(o.killed,1);assertShares(o,thirdWorld,[{playerId:thirdWorld.players[0].id,amount:0}]);assert.deepEqual(thirdWorld.stats.rewards,{});
 }finally{await f.close();}
});

test('eligibility uses the observed wall-time boundary, counts hospital players, and excludes unjoined and passive players',async()=>{
 const f=await tdHarness({players:4,enemies:2});try{
  const config=structuredClone(f.config),{w,enemy}=prepareFight(f.baseline,config,{active:4,enemyReward:1});
  const [fresh,hospital,unjoined,passive]=w.players;hospital.lifeState='hospitalized';hospital.hp=0;hospital.hospitalAdmissionWallMs=w.lastObservedWallMs;hospital.hospitalUntilWallMs=w.lastObservedWallMs+60_000;hospital.bleedDueGameMs=null;hospital.recoveryReady=false;hospital.deployed=false;hospital.deployedMapId=null;hospital.position=null;hospital.anchor=null;
  unjoined.joined=false;unjoined.deployed=false;unjoined.deployedMapId=null;unjoined.position=null;unjoined.anchor=null;unjoined.task=null;passive.manualPassive=true;fresh.lastEngagementWallMs=w.lastObservedWallMs-599_999;hospital.lastEngagementWallMs=w.lastObservedWallMs-599_999;unjoined.lastEngagementWallMs=w.lastObservedWallMs;passive.lastEngagementWallMs=w.lastObservedWallMs;
  // TB6: a 1-coin pool pays one of two recipients, so a second 1-coin kill shows both — exactly the fresh and the hospital player gain.
  const o=kill(w,enemy,config);assert.equal(o.killed,1);w.towers=[];w.tdRuntime.attackDue=[];const second=makeEnemy(w,config,1,{hp:1});config.combat.enemies.find(e=>e.kind===second.kind).reward=1;makeTower(w,config,1,{damage:10_000});addIdleTower(w,config,2,hospital);const again=kill(w,second,config);assert.equal(again.killed,1);
  assert.deepEqual(Object.fromEntries(w.players.map(p=>[p.id,o.coins[p.id]+again.coins[p.id]])),{[fresh.id]:1,[hospital.id]:1,[unjoined.id]:0,[passive.id]:0});assert.deepEqual(o.rewards,o.coins);assert.deepEqual(again.rewards,again.coins);assert.equal(total(o.coins),1);
  const boundary=prepareFight(f.baseline,structuredClone(f.config),{active:1,enemyReward:1});boundary.w.players[0].lastEngagementWallMs=boundary.w.lastObservedWallMs-600_000;const excluded=kill(boundary.w,boundary.enemy,boundary.config);assert.equal(excluded.killed,1);assertShares(excluded,boundary.w,[]);assert.equal(excluded.reserveAfter,1);
  const justActive=prepareFight(f.baseline,structuredClone(f.config),{active:1,enemyReward:1});justActive.w.players[0].lastEngagementWallMs=justActive.w.lastObservedWallMs-599_999;assertShares(kill(justActive.w,justActive.enemy,justActive.config),justActive.w,[{playerId:justActive.w.players[0].id,amount:1}]);
 }finally{await f.close();}
});

test('legacy cursors reduce modulo 2520, settlement indices continue across same-substep kills, and the passive owner still attacks',async()=>{
 const f=await tdHarness({players:2,enemies:2});try{
  const config=structuredClone(f.config),w=structuredClone(f.baseline);enterDirectAssault(w);w.remainderCursor=Number.MAX_SAFE_INTEGER;for(const p of w.players){p.joined=true;p.manualPassive=false;}
  const first=makeEnemy(w,config,0,{hp:1}),second=makeEnemy(w,config,1,{hp:1});w.enemies=[first,second];w.players[0].manualPassive=true;
  const level=config.catalogs.towers.find(e=>e.kind==='fire').levels[0];level.damage=10_000;level.rangeCells=100;level.effects.find(effect=>effect.kind==='splash').radiusCells=100;makeTower(w,config,0,{kind:'fire',damage:10_000});addIdleTower(w,config,1,w.players[1]);
  const eligible=w.players.filter(p=>!p.manualPassive).map(p=>p.id),reward=enemy=>config.combat.enemies.find(x=>x.kind===enemy.kind).reward,o=observe(w,()=>fireAndLand(w,config));
  assert.equal(o.killed,2);assert.deepEqual(o.kills.map(e=>e.targetId).sort(),[first.id,second.id].sort());assert.equal(new Set(o.kills.map(e=>e.id)).size,2);
  const firstSettled=o.kills[0].targetId===first.id?first:second,secondSettled=firstSettled===first?second:first;assert.equal(o.cursorBefore,Number.MAX_SAFE_INTEGER);assert.equal(o.cursorAfter,awardPoolOracle(reward(secondSettled),eligible,awardPoolOracle(reward(firstSettled),eligible,Number.MAX_SAFE_INTEGER%2520).cursor).cursor);
  assert.ok(w.events.some(e=>e.kind==='kill'&&e.sourceId===w.towers[0].id));assert.equal(o.coins[w.players[0].id],0);assert.equal(o.rewards[w.players[0].id],0);
  const players=Array.from({length:10},(_,i)=>'p_'+String(i).padStart(2,'0')),pool=101,expected=awardPoolOracle(pool,players,Number.MAX_SAFE_INTEGER%2520);assert.equal(expected.shares.reduce((sum,s)=>sum+s.amount,0),pool);
 }finally{await f.close();}
});

test('direct, splash, and burn deaths each emit conserved tagged kill accounting',async()=>{
 const f=await tdHarness({players:2,enemies:2});try{
  const check=(o,world,enemy,amount)=>{const event=o.kills.find(e=>e.targetId===enemy.id);assert.ok(event);assert.equal(event.kind,'kill');assert.equal(world.enemySchedule.find(e=>e.id===enemy.id).outcome,'killed');assert.equal(total(o.coins)+o.reserveAfter-o.reserveBefore,amount);assert.equal(o.reserveAfter,0);assert.equal(total(o.rewards),amount);assert.deepEqual(Object.keys(o.coins).filter(id=>o.coins[id]>0).sort(),[...new Set(world.towers.map(tower=>tower.ownerId))].sort());assert.equal(world.stats.tdKilled,1);return event;};
  {
   const config=structuredClone(f.config),{w,enemy}=prepareFight(f.baseline,config,{active:2,enemyReward:37});check(kill(w,enemy,config),w,enemy,37);
  }
  {
   const config=structuredClone(f.config),w=structuredClone(f.baseline);enterDirectAssault(w);for(const p of w.players)p.joined=true;const first=makeEnemy(w,config,0,{hp:1}),second=makeEnemy(w,config,1,{hp:1});w.enemies=[first,second];const primary=[first,second].sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0)[0],splash=primary===first?second:first;primary.hp=1000;primary.maxHp=1000;splash.hp=1;splash.maxHp=1000;for(const enemy of [primary,splash])config.combat.enemies.find(x=>x.kind===enemy.kind).reward=43;const fire=config.catalogs.towers.find(x=>x.kind==='fire').levels[0];fire.damage=100;fire.rangeCells=100;const splashSpec=fire.effects.find(x=>x.kind==='splash');if(splashSpec)splashSpec.radiusCells=100;const tower=makeTower(w,config,0,{kind:'fire',damage:100});tower.effects=structuredClone(fire.effects);tower.intervalGameMs=50;w.tdRuntime.attackDue[0].nextAttackDueGameMs=w.gameMs;const o=observe(w,()=>fireAndLand(w,config));check(o,w,splash,config.combat.enemies.find(x=>x.kind===splash.kind).reward);assert.ok(w.enemies.some(x=>x.id===primary.id),'splash victim dies while primary remains alive');
  }
  {
   const config=structuredClone(f.config),w=structuredClone(f.baseline);enterDirectAssault(w);const enemy=makeEnemy(w,config,0,{hp:.05}),def=config.combat.enemies.find(x=>x.kind===enemy.kind);def.reward=53;w.gameMs+=50;w.lastObservedWallMs+=50;enemy.speedCellsPerGameSecond=0;enemy.effects=[{kind:'burn',magnitude:.5,remainingGameMs:50}];w.enemies=[enemy];const fire=config.catalogs.towers.find(x=>x.kind==='fire').levels[0],tower=makeTower(w,config,0,{kind:'fire',damage:1});tower.intervalGameMs=50;w.tdRuntime.attackDue[0].nextAttackDueGameMs=w.gameMs+1000;w.tdRuntime.effects.push({enemyId:enemy.id,kind:'burn',effectKind:'burn',sourceTowerId:tower.id,magnitude:1,createdGameMs:w.gameMs-50,lastIntegratedGameMs:w.gameMs-50,expiresGameMs:w.gameMs+50});const o=observe(w,()=>td.stepTDCombat(w,{},config));assert.equal(check(o,w,enemy,53).gameMs,w.gameMs);
  }
 }finally{await f.close();}
});

test('MAX_SAFE legacy cursor matches the independent rotation oracle for each roster size 1 through 10',async()=>{
 const f=await tdHarness({players:10});try{
  for(let n=1;n<=10;n++){const config=structuredClone(f.config),{w,enemy}=prepareFight(f.baseline,config,{active:n,enemyReward:101,cursor:Number.MAX_SAFE_INTEGER});const expected=awardPoolOracle(101,w.players.filter(p=>p.joined).map(p=>p.id),Number.MAX_SAFE_INTEGER%2520),o=kill(w,enemy,config);assert.equal(o.cursorBefore,Number.MAX_SAFE_INTEGER);assert.equal(o.cursorAfter,expected.cursor);assertShares(o,w,expected.shares);assert.equal(total(o.coins),101);}
 }finally{await f.close();}
});

test('zero-recipient zero-pool kills preserve the cursor and unresolved frozen IDs prevent completion without visible enemies',async()=>{
 const f=await tdHarness({players:2,enemies:2});try{
  const zero=structuredClone(f.config),z=structuredClone(f.baseline);enterDirectAssault(z);for(const p of z.players){p.joined=false;p.deployed=false;p.deployedMapId=null;p.position=null;p.anchor=null;p.task=null;}zero.combat.enemies.find(x=>x.kind===z.tdRuntime.schedule[0].kind).reward=0;zero.catalogs.towers.find(x=>x.kind==='machinegun').levels[0].rangeCells=100;z.remainderCursor=Number.MAX_SAFE_INTEGER;z.teamReserve=0;z.stats.teamReserve=0;const ze=makeEnemy(z,zero,0,{hp:1});makeTower(z,zero,0);const zrow=kill(z,ze,zero);assert.equal(zrow.killed,1,'out-of-range fixture was repaired to make the real configured attack lethal');assertShares(zrow,z,[]);assert.equal(zrow.reserveBefore,0);assert.equal(zrow.reserveAfter,0);assert.equal(zrow.cursorBefore,Number.MAX_SAFE_INTEGER);assert.equal(zrow.cursorAfter,Number.MAX_SAFE_INTEGER%2520);
  const future=structuredClone(f.baseline);enterDirectAssault(future);future.enemies=[];const pending={custodyInserts:[]};assert.equal(domains().phaseCompletion(future,pending,f.config),false);assert.deepEqual(pending,{custodyInserts:[]});assert.equal(future.phase,'td-assault');assert.ok(future.enemySchedule.some(e=>e.outcome==='scheduled'));
  const active=structuredClone(f.baseline);enterDirectAssault(active);const enemy=makeEnemy(active,f.config,0,{hp:10});active.enemies=[enemy];const activePending={custodyInserts:[]};assert.equal(domains().phaseCompletion(active,activePending,f.config),false);assert.deepEqual(activePending,{custodyInserts:[]});assert.equal(active.phase,'td-assault');
 }finally{await f.close();}
});

test('full-length accounting identifiers hash to bounded deterministic ledger IDs',async()=>{
 const f=await tdHarness({players:1,enemies:1});try{
  const run=last=>{const config=structuredClone(f.config),w=structuredClone(f.baseline),long=char=>char.repeat(256);config.catalogs.towers.find(x=>x.kind==='machinegun').levels[0].damage=10_000;config.catalogs.towers.find(x=>x.kind==='machinegun').levels[0].rangeCells=100;w.runId=long('r');w.waveId=long('w');w.map.id=long('m');w.tdRuntime.runId=w.runId;w.tdRuntime.waveId=w.waveId;w.tdRuntime.mapId=w.map.id;w.tdRuntime.schedule[0].id='e'.repeat(255)+last;w.tdRuntime.scheduleIdentity=schedule.tdScheduleIdentity(w.tdRuntime.schedule);delete w.tdBaseline;assert.ok([w.runId,w.waveId,w.map.id,w.tdRuntime.schedule[0].id].every(value=>string(256)(value)),'every full source identifier satisfies the application ID length/shape rule');enterDirectAssault(w);w.enemySchedule[0].id=w.tdRuntime.schedule[0].id;const initialization={custodyInserts:[]};assert.equal(domains().initialize(w,initialization,config),true);const baseline=w.tdBaseline;assert.ok(baseline);assert.equal(baseline.eventId,'tdbase_'+createHash('sha256').update(JSON.stringify([w.runId,w.waveId,w.map.id,w.tdRuntime.scheduleIdentity])).digest('hex').slice(0,32));const enemy=makeEnemy(w,config,0,{hp:1});w.enemies.push(enemy);makeTower(w,config,0,{damage:10_000});const step=observe(w,()=>fireAndLand(w,config));assert.equal(step.killed,1);assert.equal(step.kills.length,1);const prior=structuredClone(w),completion={custodyInserts:[]};assert.equal(domains().phaseCompletion(w,completion,config),true);const handoff=w.tdOutcome;assert.ok(handoff);const expectedHandoff='tdhand_'+createHash('sha256').update(JSON.stringify([w.runId,w.waveId,prior.phaseId,handoff.sourceMapId,handoff.destinationMapId,prior.tdRuntime.scheduleIdentity])).digest('hex').slice(0,32);assert.equal(handoff.transitionId,expectedHandoff);assert.equal(handoff.transitionId.length,39);assert.equal(prior.tdRuntime.schedule[0].id.length,256);assert.equal(handoff.killed,1);return {kill:step.kills[0],world:w,enemy};};
  // 8.3b V1 (Q4): the kill's identity is its TD event id in the world (td.ts addEvent: 'td_' + 24 hex of [waveId, gameMs, ['kill', tower, enemy]]).
  const first=run('a'),second=run('b'),expected='td_'+createHash('sha256').update(JSON.stringify([first.world.waveId,first.kill.gameMs,['kill',first.kill.sourceId,first.enemy.id]])).digest('hex').slice(0,24);assert.equal(first.kill.id,expected);assert.equal(first.kill.id.length,27);assert.equal(first.enemy.id.length,256);assert.notEqual(first.kill.id,second.kill.id,'changing only the final codepoint of a maximum-length source ID changes the deterministic event ID');
 }finally{await f.close();}
});

test('wallet, reserve, and statistic overflow reject the settlement candidate; a 250-kill wave supports 2500 distinct payees',async()=>{
 const f=await tdHarness({players:1,enemies:250});try{
  const config=structuredClone(f.config),world=structuredClone(f.baseline);enterDirectAssault(world);const all=world.players[0];all.joined=false;all.deployed=false;all.deployedMapId=null;all.position=null;all.anchor=null;all.task=null;const payees=Array.from({length:2500},(_,i)=>{const p=structuredClone(all);p.id='p_payee_'+String(i).padStart(4,'0');p.name='Payee '+i;p.joined=false;p.manualPassive=false;p.deployed=false;p.deployedMapId=null;p.position=null;p.anchor=null;p.task=null;return p;});world.players.push(...payees);for(const e of config.combat.enemies)e.reward=10;const level=config.catalogs.towers.find(e=>e.kind==='machinegun').levels[0];level.damage=10_000;level.rangeCells=100;
  for(let index=0;index<250;index++){
   const batch=payees.slice(index*10,index*10+10);for(const p of world.players)p.joined=false;for(const p of batch){p.joined=true;p.lastEngagementWallMs=world.lastObservedWallMs;}
   world.enemies=[];world.towers=[];world.tdRuntime.attackDue=[];const enemy=makeEnemy(world,config,index,{hp:1});makeTower(world,config,index,{damage:10_000}).ownerId=batch[0].id;batch.slice(1).forEach((owner,offset)=>addIdleTower(world,config,index+offset+1,owner));const o=kill(world,enemy,config);assert.equal(o.killed,1);assert.equal(Object.values(o.coins).filter(value=>value>0).length,10);assert.equal(batch.reduce((sum,p)=>sum+o.coins[p.id],0),total(o.coins));
  }
  assert.equal(world.stats.tdKilled,250);assert.equal(Object.keys(world.stats.rewards).length,2500);assert.doesNotThrow(()=>state.validateWorld(world,config));
  const tooMany=structuredClone(world),extra=structuredClone(payees[0]);extra.id='p_payee_over_limit';tooMany.players.push(extra);tooMany.stats.rewards[extra.id]=0;assert.throws(()=>state.validateWorld(tooMany,config),/INVALID_WORLD/);
  const unknown=structuredClone(f.baseline);unknown.stats.rewards.p_not_in_world=0;assert.throws(()=>state.validateWorld(unknown,config),/INVALID_WORLD/);
  const baselineUnknown=structuredClone(f.baseline);baselineUnknown.tdBaseline.sourceStats.rewards.p_not_in_world=0;assert.throws(()=>state.validateWorld(baselineUnknown,config),/INVALID_WORLD/);
  for(const fault of ['wallet','reserve','stats']){
   const broken=structuredClone(f.baseline),brokenConfig=structuredClone(f.config);enterDirectAssault(broken);const e=makeEnemy(broken,brokenConfig,0,{hp:1}),def=brokenConfig.combat.enemies.find(x=>x.kind===e.kind);def.reward=1;
   if(fault==='reserve'){broken.teamReserve=Number.MAX_SAFE_INTEGER;broken.stats.teamReserve=Number.MAX_SAFE_INTEGER;}
   if(fault==='wallet')broken.players[0].resources.coins=Number.MAX_SAFE_INTEGER;
   if(fault==='stats')broken.stats.rewards[broken.players[0].id]=Number.MAX_SAFE_INTEGER;
   const attack=brokenConfig.catalogs.towers.find(x=>x.kind==='machinegun').levels[0];attack.damage=10_000;attack.rangeCells=100;makeTower(broken,brokenConfig,0,{damage:10_000});broken.enemies.push(e);const candidate=structuredClone(broken);assert.throws(()=>fireAndLand(candidate,brokenConfig),/TD_REWARD_OVERFLOW/);
  }
 }finally{await f.close();}
});

test('final completion preserves exact leaked survivors, provenance, home geometry, shared fort anchors, and an explicit pending seam',async()=>{
 const f=await tdHarness({players:2,enemies:250});try{
  const config=structuredClone(f.config),w=structuredClone(f.baseline);enterDirectAssault(w);const sources=[],lastDue=Math.max(...w.enemySchedule.map(e=>e.dueGameMs));const shift=Math.max(0,lastDue+100-w.gameMs);w.gameMs+=shift;w.lastObservedWallMs+=shift;
  for(let i=0;i<w.tdRuntime.schedule.length;i++){
   const e=makeEnemy(w,config,i,{hp:47.375,routeProgress:.75});e.hp=47.375;e.maxHp=123.5;e.damage=4.25;e.speedCellsPerGameSecond=1.75;e.attackRangeCells=2.5;e.resistances=[{kind:'ballistic-damage',reductionRatio:.125},{kind:'frost-damage',reductionRatio:.375},{kind:'frost-slow',reductionRatio:.25}];e.effects=[{kind:'burn',magnitude:1.5,remainingGameMs:50}];w.enemySchedule[i].outcome='leaked';w.leaks.push(e);sources.push(e);
   w.tdRuntime.leakSettlements.push({enemyId:e.id,leakedAtGameMs:w.gameMs,effects:[{kind:'burn',effectKind:'burn',sourceTowerId:'tower_settle_0',magnitude:1.5,createdGameMs:0,lastIntegratedGameMs:w.gameMs,expiresGameMs:w.gameMs+50}]});
  }
  makeTower(w,config,0);w.stats.tdLeaked=sources.length;w.stats.tdKilled=0;w.stats.adminResolved=0;w.enemies=[];
  const home=structuredClone(w.homeMap),walls=structuredClone(w.walls),core=structuredClone(w.core),fortCell={x:20,y:12},fort={id:'fort_preserved_fixture',mapId:home.id,cell:fortCell,hp:93,maxHp:120,ownerId:w.players[0].id,kind:'barricade',level:1,damage:null,rangeCells:null,intervalGameMs:null};w.forts.push(fort);const forts=structuredClone(w.forts);w.players[0].defenseAnchor={...fortCell};w.players[1].defenseAnchor={...fortCell};
  state.validateWorld(w,config);const prior=structuredClone(w),intents={custodyInserts:[]};assert.equal(domains().phaseCompletion(w,intents,config),true);
  // 8.3b V1 (Q2): the handoff is read from the last world before it (prior) and from tdOutcome and enemies after it.
  assert.ok(w.tdOutcome);assert.equal(w.enemies.length,0);assert.equal(w.leaks.length,250,'run25 H2: survivors queue for batch spawns and are not put on the field');assert.deepEqual(prior.enemySchedule.map(e=>({id:e.id,status:e.outcome})),sources.map(e=>({id:e.id,status:'leaked'})));
  assert.equal(w.phase,'hero-defense');assert.equal(w.map.kind,'outpost');assert.equal(w.map.id,home.id);assert.deepEqual(w.map.routes,home.routes);assert.deepEqual(w.walls,walls);assert.deepEqual(w.core,core);assert.deepEqual(w.forts,forts);assert.equal(w.towers.length,0);assert.equal(w.reservations.length,0);assert.equal(w.enemySchedule.length,0);assert.equal(w.tdRuntime,undefined);assert.equal(w.tdBaseline,undefined);
  assert.equal(w.tdOutcome.total,250);assert.equal(w.tdOutcome.leaked,250);assert.equal(w.tdOutcome.transferred,250);assert.equal(w.tdOutcome.empty,false);assert.equal(w.tdOutcome.pendingHDResolution,true);
  assert.ok(w.players[0].deployed);assert.deepEqual(w.players[0].defenseAnchor,fortCell);assert.ok(w.players[1].deployed);assert.deepEqual(w.players[1].defenseAnchor,fortCell,'multiple heroes may share a valid saved defense anchor');
  assert.deepEqual(w.leaks.map(e=>e.id),sources.map(e=>e.id));assert.ok(w.leaks.every(e=>e.hp===47.375&&e.maxHp===123.5&&e.damage===4.25&&e.speedCellsPerGameSecond===1.75&&e.attackRangeCells===2.5&&e.routeId==='hd-main'&&e.routeProgress===0&&e.targetId===null&&e.effects.length===0));
  assert.deepEqual(prior.leaks[0],sources[0]);assert.equal(w.leaks[0].id,prior.leaks[0].id);assert.equal(prior.leaks[0].routeId,sources[0].routeId);assert.equal(prior.enemySchedule.find(e=>e.id===w.leaks[0].id).outcome,'leaked');assert.equal(prior.tdRuntime.leakSettlements.find(x=>x.enemyId===w.leaks[0].id).effects[0].expiresGameMs,w.gameMs+50);const entry=w.map.entryCells[0];assert.ok(w.leaks.every(e=>e.position.x===entry.x+.5&&e.position.y===entry.y+.5),'run25 H2: queued survivors wait at the entry cell');
  assert.doesNotThrow(()=>state.validateWorld(w,config));
 }finally{await f.close();}
});

test('empty final completion keeps an explicit pending handoff and does not invent victory state',async()=>{
 const f=await tdHarness({players:1,enemies:1});try{
  const config=structuredClone(f.config),w=structuredClone(f.baseline);enterDirectAssault(w);w.enemySchedule.forEach(e=>{e.outcome='admin-resolved';});w.stats.adminResolved=w.enemySchedule.length;w.enemies=[];w.leaks=[];
  const intents={custodyInserts:[]};assert.equal(domains().phaseCompletion(w,intents,config),true);assert.ok(w.tdOutcome);assert.equal(w.enemies.length,0);assert.equal(w.tdOutcome.empty,true);assert.equal(w.tdOutcome.pendingHDResolution,true);assert.equal(w.tdOutcome.transferred,0);assert.equal(w.phase,'hero-defense');assert.equal(w.enemies.length,0);assert.equal('victory'in w,false);assert.equal(w.players[0].victories,undefined);assert.equal(w.recentWaves.length,0);
 }finally{await f.close();}
});
// 8.3b D4: with no ledger row to deduplicate, a kill pays once because killEnemy settles only an enemy still in the world whose frozen
// schedule entry is active. Two lethal towers on one enemy in one step pay one pool; a killed enemy put back into the world is refused.
test('a second lethal hit on the same enemy in one step pays no second reward; a killed identity cannot be settled again',async()=>{
 const f=await tdHarness({players:2,enemies:2});try{
  const config=structuredClone(f.config),{w,enemy}=prepareFight(f.baseline,config,{active:2,enemyReward:100,owners:1});makeTower(w,config,1,{damage:10_000});assert.equal(w.towers.length,2);
  const o=kill(w,enemy,config);assert.equal(o.killed,1);assert.equal(o.kills.length,1);assert.equal(total(o.coins),100);assert.equal(total(o.rewards),100);assert.equal(w.stats.tdKilled,1);assert.equal(w.enemySchedule.find(e=>e.id===enemy.id).outcome,'killed');
  const replay=structuredClone(w);replay.enemies.push({...structuredClone(enemy),hp:1});replay.tdRuntime.attackDue[0].nextAttackDueGameMs=replay.gameMs;assert.throws(()=>fireAndLand(replay,config),/INVALID_TD_OUTCOME/);
 }finally{await f.close();}
});
