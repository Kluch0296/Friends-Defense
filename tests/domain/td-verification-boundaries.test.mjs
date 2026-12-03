import test from 'node:test';
import assert from 'node:assert/strict';
import {tdHarness,td,domains,map as mapDomain,enterDirectAssault,makeEnemy} from '../td-settlement-helpers.mjs';
import {moduleAt} from '../helpers.mjs';
import {arriving} from '../structure-work-helpers.mjs';
const {stepFiniteTasks}=await moduleAt('src/domain/tasks.ts');
const {validateWorld}=await moduleAt('src/domain/state.ts');
const tdPlayerCommand=arriving(td.tdPlayerCommand);

test('TD boundary refusals preserve an existing task, wallet and reservations for unsafe cells, insufficient funds and capped upgrades',async()=>{
 const f=await tdHarness({players:2,enemies:2});
 try{
  const w=structuredClone(f.baseline),[builder,payer]=w.players;
  const generatedMap=structuredClone(w.map),free=generatedMap.buildable[0],road=generatedMap.routes[0].cells[1];
  // The map is random: flooding a build cell can cut other cells off the entry, so take the first non-route build cell whose flooded variant stays valid.
  const flood=cell=>{const m=structuredClone(generatedMap);m.terrain[cell.y*m.width+cell.x]='water';m.walkable=m.walkable.filter(c=>c.x!==cell.x||c.y!==cell.y);m.buildable=m.buildable.filter(c=>c.x!==cell.x||c.y!==cell.y);m.fingerprint=mapDomain.semanticFingerprint(m);return m;};
  const validFlood=cell=>{try{mapDomain.validateMap(flood(cell));return true;}catch{return false;}};
  const waterCell=generatedMap.buildable.find(cell=>(cell.x!==free.x||cell.y!==free.y)&&validFlood(cell));assert.ok(waterCell,'generated map provides a non-route build cell for a validated terrain boundary variant');
  const waterMap=flood(waterCell);
  assert.doesNotThrow(()=>mapDomain.validateMap(waterMap),'water refusal fixture remains a valid TD map');w.map=waterMap;
  const started=tdPlayerCommand(w,builder,{type:'build-tower',kind:'frost',cell:{...free}},'boundary-pending-build',f.config);
  assert.equal(started.ok,true);
  const before=()=>structuredClone({task:builder.task,resources:builder.resources,reservations:w.reservations});
  const preserved=before();
  const unsafe=tdPlayerCommand(w,builder,{type:'build-tower',kind:'machinegun',cell:{...road}},'boundary-unsafe-road',f.config);
  assert.equal(unsafe.ok,false);
  assert.equal(unsafe.code,'ROAD_CELL');
  assert.deepEqual(before(),preserved,'unsafe route attempt does not replace or refund the valid pending build');
  for(const [label,cell,code] of [['spawn',generatedMap.routes[0].spawn,'SPAWN_CELL'],['finish',generatedMap.routes[0].finish,'FINISH_CELL'],['blocked water',waterCell,'BLOCKED_CELL']]){
   const refusal=tdPlayerCommand(w,builder,{type:'build-tower',kind:'machinegun',cell:{...cell}},'boundary-'+label.replaceAll(' ','-'),f.config);
   assert.equal(refusal.ok,false,label+' is prohibited');assert.equal(refusal.code,code,label+' has a specific refusal');
   assert.deepEqual(before(),preserved,label+' refusal preserves the pending task, wallet and reservation');
  }

  builder.resources.coins=0;
  builder.resources.ore=0;
  const emptyWallet=before();
  const insufficient=tdPlayerCommand(w,builder,{type:'build-tower',kind:'machinegun',cell:{...w.map.buildable[1]}},'boundary-insufficient-replace',f.config);
  assert.equal(insufficient.ok,false);
  assert.equal(insufficient.code,'INSUFFICIENT_RESOURCES');
  assert.deepEqual(before(),emptyWallet,'insufficient replacement preserves the pending task and its reservation');

  builder.resources={coins:5000,ore:100,medkits:0};
  const due=builder.task.dueGameMs;
  w.gameMs=due;
  assert.equal(stepFiniteTasks(w,{build:(world,player,task)=>td.completeTDTowerTask(world,player,task,f.config)}),true);
  const tower=w.towers[0];
  const maxLevel=f.config.catalogs.towers.find(entry=>entry.kind===tower.kind).levels.at(-1);
  tower.level=maxLevel.level;
  tower.damage=maxLevel.damage;
  tower.range=maxLevel.rangeCells;
  tower.intervalGameMs=maxLevel.intervalGameMs;
  tower.effects=structuredClone(maxLevel.effects);
  tower.nextUpgrade=null;

  const payerCell=w.map.buildable.find(cell=>!w.towers.some(existing=>existing.cell.x===cell.x&&existing.cell.y===cell.y)&&!w.map.routes.some(route=>route.cells.some(path=>path.x===cell.x&&path.y===cell.y)));
  assert.ok(payerCell);
  const payerBuild=tdPlayerCommand(w,payer,{type:'build-tower',kind:'fire',cell:{...payerCell}},'boundary-payer-pending',f.config);
  assert.equal(payerBuild.ok,true);
  const payerBefore=structuredClone({task:payer.task,resources:payer.resources,reservations:w.reservations,tower:structuredClone(tower)});
  const occupied=tdPlayerCommand(w,payer,{type:'build-tower',kind:'machinegun',cell:{...tower.cell}},'boundary-occupied-tower',f.config);
  assert.equal(occupied.ok,false);assert.equal(occupied.code,'OCCUPIED_CELL');
  assert.deepEqual({task:payer.task,resources:payer.resources,reservations:w.reservations,tower:structuredClone(tower)},payerBefore,'occupied tower refusal preserves the unrelated task, escrow and reservation');
  const capped=tdPlayerCommand(w,payer,{type:'upgrade-tower',cell:{...tower.cell}},'boundary-upgrade-cap',f.config);
  assert.equal(capped.ok,false);
  assert.equal(capped.code,'MAX_LEVEL');
  assert.deepEqual({task:payer.task,resources:payer.resources,reservations:w.reservations,tower:structuredClone(tower)},payerBefore,'max-level refusal leaves the unrelated valid task, escrow and reservations untouched');
 }finally{await f.close();}
});

test('far-future TD completion cannot discard unresolved scheduled or active schedule identities',async()=>{
 const f=await tdHarness({players:1,enemies:3});
 try{
  const w=structuredClone(f.baseline);
  enterDirectAssault(w);
  const first=makeEnemy(w,f.config,0,{hp:25});
  w.enemies=[first];
  const frozenIds=w.tdRuntime.schedule.map(entry=>entry.id);
  const dueCeiling=Math.max(...w.enemySchedule.map(entry=>entry.dueGameMs));
  w.gameMs=dueCeiling+10*60*1000;
  w.lastObservedWallMs+=10*60*1000;
  const beforeSchedule=structuredClone(w.enemySchedule);
  const intents={custodyInserts:[]};
  assert.equal(domains().phaseCompletion(w,intents,f.config),false,'elapsed time alone cannot complete an assault with an active enemy and future frozen identities unresolved');
  assert.deepEqual(w.tdRuntime.schedule.map(entry=>entry.id),frozenIds);
  assert.deepEqual(w.enemySchedule,beforeSchedule);
  assert.deepEqual(intents,{custodyInserts:[]});
  assert.equal(w.phase,'td-assault');
  assert.equal(w.tdOutcome,undefined);
 }finally{await f.close();}
});

test('TD leak persistence requires schedule entry kind to match the leaked enemy kind',async()=>{
 const f=await tdHarness({players:1,enemies:1});try{const w=structuredClone(f.baseline);enterDirectAssault(w);const enemy=makeEnemy(w,f.config,0,{routeProgress:.99});enemy.speedCellsPerGameSecond=100000;w.enemies=[enemy];w.gameMs+=50;w.lastObservedWallMs+=50;td.stepTDCombat(w,{},f.config);assert.equal(w.enemySchedule[0].outcome,'leaked');assert.equal(w.leaks.length,1);assert.doesNotThrow(()=>validateWorld(w,f.config),'production leak fixture matches its frozen schedule');w.leaks[0].kind=w.leaks[0].kind==='runner'?'fighter':'runner';assert.throws(()=>validateWorld(w,f.config),/INVALID_WORLD/,'a kind-mismatched leaked view fails persisted-world validation');}finally{await f.close();}
});
