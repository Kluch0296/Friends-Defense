import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {fixture,moduleAt,commitWorld} from '../helpers.mjs';
const {wallNearCore}=await moduleAt('src/domain/home-defense.ts');
const FORT_SLOTS=[{x:20,y:12},{x:20,y:14},{x:22,y:12},{x:22,y:14},{x:24,y:13}];

const {SQLiteStore}=await moduleAt('src/infrastructure/sqlite-store.ts');
const {createEngine,gameplayDomains}=await moduleAt('tests/foundation-exports.ts');
const {gameplayDomains:hdGameplayDomains}=await moduleAt('src/application/gameplay.ts');
const {loadGameConfig}=await moduleAt('src/domain/config.ts');
// Balance numbers the assertions depend on come from the shipped config.
const BAL=loadGameConfig(JSON.parse(readFileSync('config/game.json','utf8'))),RC=BAL.tasks.repairCost,FORT_HP=BAL.catalogs.forts.find(x=>x.kind==='barricade').maxHp;
const {validateWorld}=await moduleAt('src/domain/state.ts');
const {findPath}=await moduleAt('src/domain/map.ts');
const config=loadGameConfig(JSON.parse(readFileSync('config/game.json','utf8')));

function writeWorld(store,w){const loaded=store.load();commitWorld(store,w,{expectedRevision:loaded.checkpoint.revision});store.save('stage');}
function persistentEnemy(w,id){const cell=w.map.walkable[0];return {id,kind:'runner',position:{x:cell.x+.5,y:cell.y+.5},hp:100000,maxHp:100000,routeId:'hd-main',damage:1,speedCellsPerGameSecond:.001,attackIntervalGameMs:50000,attackRangeCells:.1,resistances:[],routeProgress:0,targetId:null,effects:[]};}
async function setup(runConfig=config){
 const file=join(fixture(),'hero-defense.sqlite');let wall=1_000_000,mono=0,store=new SQLiteStore(file),clock={wallNow:()=>wall,monotonicNow:()=>mono},engine=await createEngine({store,config:runConfig,clock,testMode:true,domains:gameplayDomains()});
 const dispatch=(command,id,actor='sim:hero')=>engine.dispatch({kind:'simulator',actorId:actor,commandId:'sim:'+id,receivedWallMs:wall},command);
 assert.equal((await dispatch({type:'join',displayName:'Hero'},'join')).ok,true);
 await engine.close();store.close();store=new SQLiteStore(file);const checkpoint=store.load().checkpoint,w=structuredClone(checkpoint.world),p=w.players[0];
 w.map=structuredClone(w.homeMap);w.map.kind='outpost';w.phase='hero-defense';w.phaseId='phase_hd_test';w.phaseStartedGameMs=w.gameMs;w.phaseDueGameMs=null;wallNearCore(w).hp-=10;p.deployed=true;p.deployedMapId=w.map.id;p.position={x:w.map.entryCells[0].x+.5,y:w.map.entryCells[0].y+.5};p.anchor={...w.map.entryCells[0]};p.defenseAnchor={...w.map.entryCells[0]};
 validateWorld(w,runConfig);writeWorld(store,w);store.close();store=new SQLiteStore(file);engine=await createEngine({store,config:runConfig,clock,testMode:true,domains:gameplayDomains()});
 const step=async()=>{wall+=50;mono+=50;await engine.advance(wall,mono);};
 const admin=(operation,id='admin-'+Math.random())=>{const s=engine.publicSnapshot();return engine.dispatch({kind:'admin',actorId:'admin',commandId:id.startsWith('admin:')?id:'admin:'+id,receivedWallMs:wall,expected:{mapId:s.map.id,phaseId:s.run.phaseId}},operation);};
 async function seed(edit){await engine.close();store.close();store=new SQLiteStore(file);const checkpoint=store.load().checkpoint,w=structuredClone(checkpoint.world);edit(w);validateWorld(w,runConfig);writeWorld(store,w);store.close();store=new SQLiteStore(file);engine=await createEngine({store,config:runConfig,clock,testMode:true,domains:gameplayDomains()});}
 return {file,get wall(){return wall},get store(){return store},get engine(){return engine},dispatch,admin,step,seed,async restart(){await engine.close();store.close();store=new SQLiteStore(file);engine=await createEngine({store,config:runConfig,clock,testMode:true,domains:gameplayDomains()});},async close(){await engine.close();store.close();}};
}


// cf7ba15: while a hero walks to the site its task is a move carrying the work; the work kind is what these tests name.
const kindOf=task=>(task?.work??task)?.kind;
test('HD fort and repair start at once within one cell of the target and after a walk from farther away (cf7ba15: no more OUT_OF_RANGE)',async()=>{
 const raw=JSON.parse(readFileSync('config/game.json','utf8'));for(const action of raw.catalogs.actions)if(action.commandType==='build-fort'||action.commandType==='repair')action.interactionRangeCells=1;const ranged=loadGameConfig(raw),f=await setup(ranged);
 try{const current=f.store.load().checkpoint.world,adjacent=(target)=>[{x:target.x+1,y:target.y},{x:target.x-1,y:target.y},{x:target.x,y:target.y+1},{x:target.x,y:target.y-1}].find(cell=>current.homeMap.walkable.some(w=>w.x===cell.x&&w.y===cell.y));await f.seed(w=>{w.core.hp-=10;const p=w.players[0],cell=adjacent(wallNearCore(w).cell);assert.ok(cell);p.position={x:cell.x+.5,y:cell.y+.5};p.anchor={...cell};p.defenseAnchor={...cell};});
  const player=()=>f.store.load().checkpoint.world.players[0],repair=await f.dispatch({type:'repair',target:'wall'},'range-repair-boundary');assert.equal(repair.ok,true,'distance exactly one cell from the target center is admitted');assert.deepEqual(player().resources,{coins:BAL.starter.coins-RC.coins,ore:BAL.starter.ore-RC.ore,medkits:1});const task=structuredClone(player().task),resources=structuredClone(player().resources),reservations=structuredClone(f.store.load().checkpoint.world.reservations);
  const farRepair=await f.dispatch({type:'repair',target:'core'},'range-repair-far');assert.equal(farRepair.ok,true,JSON.stringify(farRepair));assert.equal(player().task.kind,'move','a far repair starts as a walk');assert.equal(player().task.work.kind,'repair','the walk carries the repair');const farSlot=FORT_SLOTS.find(cell=>Math.hypot(player().position.x-(cell.x+.5),player().position.y-(cell.y+.5))>1.01&&findPath(current.homeMap,{x:Math.floor(player().position.x),y:Math.floor(player().position.y)},cell));assert.ok(farSlot,'fixture has a reachable fort slot farther than one cell');const farBuild=await f.dispatch({type:'build-fort',kind:'barricade',cell:farSlot},'range-build-far');assert.equal(farBuild.ok,true,JSON.stringify(farBuild));assert.equal(player().task.kind,'move','a far build starts as a walk');assert.equal(player().task.work.kind,'fortify','the walk carries the fort');assert.notDeepEqual(player().task,task,'the walk replaced the earlier repair');
  assert.equal((await f.dispatch({type:'cancel'},'range-cancel-repair')).ok,true);const buildSlot=FORT_SLOTS.find(cell=>adjacent(cell));assert.ok(buildSlot);await f.seed(w=>{const p=w.players[0],cell=adjacent(buildSlot);p.position={x:cell.x+.5,y:cell.y+.5};p.anchor={...cell};p.defenseAnchor={...cell};});assert.equal((await f.dispatch({type:'build-fort',kind:'barricade',cell:buildSlot},'range-build-boundary')).ok,true,'build at the exact range boundary is admitted');
 }finally{await f.close();}

 const unbounded=await setup();try{const world=unbounded.store.load().checkpoint.world,slot=FORT_SLOTS[0];assert.ok(Math.hypot(world.players[0].position.x-(slot.x+.5),world.players[0].position.y-(slot.y+.5))>1);assert.ok(findPath(world.homeMap,{x:Math.floor(world.players[0].position.x),y:Math.floor(world.players[0].position.y)},slot));assert.equal((await unbounded.dispatch({type:'build-fort',kind:'barricade',cell:slot},'null-range-build')).ok,true,'a far fort is admitted: the hero walks to it first');assert.equal((await unbounded.dispatch({type:'cancel'},'null-range-cancel')).ok,true);assert.equal((await unbounded.dispatch({type:'repair',target:'wall'},'null-range-repair')).ok,true,'a far repair is admitted: the hero walks to it first');}finally{await unbounded.close();}
});


test('paid wall repair on the tick after breach keeps the enemy on its persisted core leg',async()=>{
 const f=await setup();try{
  await f.seed(w=>{const wc=wallNearCore(w).cell;wallNearCore(w).hp=0;const inside=w.map.walkable.find(c=>c.x===wc.x-1&&c.y===wc.y);assert.ok(inside,'a core-side cell beside the breached segment');w.enemies=[{id:'paid-repair-breach',kind:'runner',position:{x:inside.x+.5,y:inside.y+.5},hp:1000,maxHp:1000,routeId:'hd-main',damage:1,speedCellsPerGameSecond:.001,attackIntervalGameMs:1000,attackRangeCells:.1,resistances:[],routeProgress:1,targetId:'wall-target',effects:[]}];});
  await f.step();await f.step();let world=f.store.load().checkpoint.world,enemyNow=world.enemies[0];assert.equal(enemyNow.routeProgress,1,'a survivor past the breach keeps its core leg');assert.equal(enemyNow.targetId,null,'a stale target is cleared on the next AI turn');
  const wall=wallNearCore(world).cell,east={x:wall.x+1,y:wall.y};
  await f.seed(w=>{const p=w.players[0];p.deployed=true;p.deployedMapId=w.map.id;p.position={x:east.x+.5,y:east.y+.5};p.anchor={...east};p.defenseAnchor={...east};p.resources={coins:200,ore:20,medkits:1};p.task=null;});
  const started=await f.dispatch({type:'repair',target:'wall'},'breach-next-tick-paid-repair');assert.equal(started.ok,true,JSON.stringify(started));assert.equal(f.store.load().checkpoint.world.players[0].task.kind,'repair');await f.step();world=f.store.load().checkpoint.world;assert.equal(world.enemies[0].routeProgress,1,'the first tick of paid repair cannot retarget the enemy behind the wall');assert.ok(world.players[0].resources.coins<200&&(RC.ore===0||world.players[0].resources.ore<20),'paid repair reserves its actual cost');
  for(let tick=0;tick<101&&f.store.load().checkpoint.world.players[0].task;tick++)await f.step();world=f.store.load().checkpoint.world;enemyNow=world.enemies[0];assert.ok(wallNearCore(world).hp>0,'finite paid repair completes');assert.equal(enemyNow.routeProgress,1,'completed repair cannot reverse the already-promoted route');assert.equal(enemyNow.targetId,null);assert.ok(enemyNow.position.x<wall.x,'enemy remains on the core side after repair');
  await f.restart();world=f.store.load().checkpoint.world;assert.equal(world.enemies[0].routeProgress,1,'reopen retains the monotonic route after the paid wall repair');assert.equal(f.engine.adminSnapshot().admin.lastErrorCode,null);
 }finally{await f.close();}
});

test('HD fort construction and cooperative repair reserve, cancel, complete and persist through SQLite',async()=>{
 const f=await setup();try{
  await f.seed(w=>{w.enemies=[persistentEnemy(w,'fort-lifecycle-enemy')];});
  const w=f.store.load().checkpoint.world,cell=FORT_SLOTS[0],player=()=>f.store.load().checkpoint.world.players[0];
  const started=await f.dispatch({type:'build-fort',kind:'barricade',cell},'fort-start');assert.equal(started.ok,true,JSON.stringify(started));assert.deepEqual(player().resources,{coins:110,ore:2,medkits:1});
  await f.restart();assert.deepEqual(await f.dispatch({type:'build-fort',kind:'barricade',cell},'fort-start'),started,'an in-flight build receipt replays after close/reopen without charging twice');assert.equal(kindOf(f.store.load().checkpoint.world.players[0].task),'fortify');assert.equal(f.store.load().checkpoint.world.reservations.length,1);
  assert.deepEqual(await f.dispatch({type:'build-fort',kind:'barricade',cell},'fort-start'),started,'same command ID replays its receipt without another reservation or charge');assert.equal(f.store.load().checkpoint.world.reservations.length,1);
  const replacement=await f.dispatch({type:'build-fort',kind:'sentry',cell:{x:w.map.layout.wallColumn,y:3}},'fort-invalid-replacement');assert.equal(replacement.ok,false);assert.equal(kindOf(player().task),'fortify');assert.deepEqual(player().resources,{coins:110,ore:2,medkits:1},'a declined replacement preserves the existing escrow and reservation');
  const duplicate=await f.dispatch({type:'build-fort',kind:'sentry',cell},'fort-duplicate');assert.equal(duplicate.ok,false);assert.equal(kindOf(player().task),'fortify');assert.deepEqual(player().resources,{coins:110,ore:2,medkits:1});
  assert.equal((await f.dispatch({type:'cancel'},'fort-cancel')).ok,true);assert.deepEqual(player().resources,{coins:160,ore:4,medkits:1});
  assert.equal((await f.dispatch({type:'build-fort',kind:'barricade',cell},'fort-complete')).ok,true);/* cf7ba15: the hero walks to the cell first, so the build takes the walk plus the build time */for(let i=0;i<4000&&f.store.load().checkpoint.world.forts.length<1;i++)await f.step();
  let world=f.store.load().checkpoint.world;assert.equal(world.forts.length,1);assert.equal(world.forts[0].hp,FORT_HP);assert.deepEqual(world.players[0].resources,{coins:110,ore:2,medkits:1});
  assert.equal((await f.dispatch({type:'repair',target:'wall'},'repair-start')).ok,true);for(let i=0;i<200&&player().task?.kind!=='repair';i++)await f.step();assert.equal(player().task?.kind,'repair','the hero walks to the wall and the first cycle starts');assert.deepEqual(player().resources,{coins:110-RC.coins,ore:2-RC.ore,medkits:1});await f.restart();assert.equal(f.store.load().checkpoint.world.players[0].task.kind,'repair','in-flight repair persists through close/reopen');assert.deepEqual(f.store.load().checkpoint.world.players[0].resources,{coins:110-RC.coins,ore:2-RC.ore,medkits:1});for(let i=0;i<200&&f.store.load().checkpoint.world.players[0].task;i++)await f.step();
  world=f.store.load().checkpoint.world;assert.equal(wallNearCore(world).hp,wallNearCore(world).maxHp);assert.deepEqual(world.players[0].resources,{coins:110-RC.coins,ore:2-RC.ore,medkits:1});
  const fortCell=world.forts[0].cell;await f.seed(next=>{next.forts[0].hp=FORT_HP-10;});assert.equal((await f.dispatch({type:'repair',target:fortCell},'repair-fort')).ok,true);for(let i=0;i<2000&&f.store.load().checkpoint.world.forts[0].hp<FORT_HP;i++)await f.step();world=f.store.load().checkpoint.world;assert.equal(world.forts[0].hp,FORT_HP,'fort repair clamps at maximum HP');assert.deepEqual(world.players[0].resources,{coins:110-2*RC.coins,ore:2-2*RC.ore,medkits:1});
  await f.restart();const snapshot=f.engine.publicSnapshot();assert.equal(snapshot.forts.length,1);assert.equal(wallNearCore(snapshot).hp,wallNearCore(snapshot).maxHp);assert.equal(f.engine.adminSnapshot().admin.lastErrorCode,null);
 }finally{await f.close();}
});

test('one repair order continues until full or unaffordable and refunds only the running period',async()=>{
 const f=await setup();
 const current=()=>f.store.load().checkpoint.world;
 const repairHp=config.tasks.repairHp.battle;
 const runPeriod=async()=>{for(let i=0;i<400&&current().players[0].task?.kind!=='repair';i++)await f.step();const task=current().players[0].task;assert.equal(task?.kind,'repair','a repair cycle is running (the hero walks in first)');for(let i=0;i<103&&current().gameMs<task.dueGameMs;i++)await f.step();assert.ok(current().gameMs>=task.dueGameMs);};
 try{
  await f.seed(w=>{w.enemies=[persistentEnemy(w,'repeat-repair-enemy')];wallNearCore(w).hp=wallNearCore(w).maxHp-(2*repairHp+5);});
  const command={type:'repair',target:'wall'},result=await f.dispatch(command,'repeat-repair-start');
  assert.equal(result.ok,true);
  await runPeriod();
  assert.equal(wallNearCore(current()).hp,wallNearCore(current()).maxHp-(repairHp+5));
  const next=current().players[0].task;
  assert.equal(next.kind,'repair');assert.equal(next.targetId,wallNearCore(current()).id);assert.notEqual(next.id,result.data.entityId);
  await f.restart();
  assert.deepEqual(await f.dispatch(command,'repeat-repair-start'),result);
  await runPeriod();await runPeriod();
  assert.equal(wallNearCore(current()).hp,wallNearCore(current()).maxHp);
  assert.equal(current().players[0].task,null);
  assert.deepEqual(current().players[0].resources,{coins:BAL.starter.coins-3*RC.coins,ore:BAL.starter.ore-3*RC.ore,medkits:1});
  await f.seed(w=>{wallNearCore(w).hp=wallNearCore(w).maxHp-500;w.players[0].resources.coins=RC.coins;w.players[0].resources.ore=RC.ore;});
  {const low=await f.dispatch(command,'repeat-repair-low-ore');assert.equal(low.ok,true,JSON.stringify(low));}await runPeriod();
  assert.equal(wallNearCore(current()).hp,wallNearCore(current()).maxHp-500+repairHp);
  assert.equal(current().players[0].task,null);
  assert.deepEqual(current().players[0].resources,{coins:0,ore:0,medkits:1});
  await f.seed(w=>{w.players[0].resources.coins=3*RC.coins;w.players[0].resources.ore=2*RC.ore;});
  assert.equal((await f.dispatch(command,'repeat-repair-before-cancel')).ok,true);await runPeriod();
  assert.equal((await f.dispatch({type:'cancel'},'repeat-repair-cancel')).ok,true);
  assert.equal(wallNearCore(current()).hp,wallNearCore(current()).maxHp-500+2*repairHp);
  assert.deepEqual(current().players[0].resources,{coins:2*RC.coins,ore:RC.ore,medkits:1});
  assert.equal(current().players[0].task,null);
  await f.seed(w=>{w.players[0].resources={coins:RC.coins,ore:2*RC.ore,medkits:1};});
  assert.equal((await f.dispatch(command,'repeat-repair-low-coins')).ok,true);await runPeriod();
  assert.equal(wallNearCore(current()).hp,wallNearCore(current()).maxHp-500+3*repairHp);
  assert.equal(current().players[0].task,null);
  assert.deepEqual(current().players[0].resources,{coins:0,ore:RC.ore,medkits:1});
 }finally{await f.close();}
});

test('queued departure preserves HD construction and refunds unfinished work at the boundary',async()=>{
 const f=await setup();try{
  const cell=FORT_SLOTS[0],player=()=>f.store.load().checkpoint.world.players[0];
  assert.equal((await f.dispatch({type:'build-fort',kind:'barricade',cell},'leave-fort-start')).ok,true);
  const task=structuredClone(player().task),spent=structuredClone(player().resources);
  assert.deepEqual(spent,{coins:110,ore:2,medkits:1});
  const leave=await f.dispatch({type:'leave'},'leave-fort-owner');
  assert.equal(leave.code,'LEAVE_SCHEDULED');
  assert.equal(player().joined,true);
  assert.deepEqual(player().task,task);
  assert.deepEqual(player().resources,spent);
  assert.equal((await f.admin({type:'admin-run',action:'win'},'leave-fort-outcome')).ok,true);
  const world=f.store.load().checkpoint.world;
  assert.equal(player().joined,false);
  assert.equal(player().task,null);
  assert.deepEqual(player().resources,{coins:160,ore:4,medkits:1});
  assert.equal(world.reservations.length,0);
  assert.equal(world.forts.length,0);
  assert.deepEqual(await f.dispatch({type:'leave'},'leave-fort-owner'),leave);
  assert.deepEqual(player().resources,{coins:160,ore:4,medkits:1});
 }finally{await f.close();}
});

test('team repair accepts wall, core, barricade, and sentry targets across owners; rejects invalid admission',async()=>{
 const f=await setup();try{await f.seed(w=>{w.enemies=[persistentEnemy(w,'repair-lifecycle-enemy')];});const owner=f.store.load().checkpoint.world.players[0],ownerId=owner.id,joined=await f.dispatch({type:'join',displayName:'Repair ally'},'repair-ally-join','sim:repair-ally');assert.equal(joined.ok,true);const allyId=f.store.load().checkpoint.world.players[1].id;
    await f.seed(w=>{wallNearCore(w).hp=wallNearCore(w).maxHp-20;w.core.hp=w.core.maxHp-20;const ally=w.players.find(p=>p.id===allyId);ally.deployed=false;ally.deployedMapId=null;ally.position=null;ally.anchor=null;ally.defenseAnchor=null;ally.resources={coins:1000,ore:20,medkits:1};});
  const undeployed=await f.dispatch({type:'repair',target:'wall'},'repair-undeployed','sim:repair-ally');assert.equal(undeployed.code,'NOT_DEPLOYED');
    await f.seed(w=>{const ally=w.players.find(p=>p.id===allyId),cell=w.map.entryCells[0];ally.deployed=true;ally.deployedMapId=w.map.id;ally.position={x:cell.x+.5,y:cell.y+.5};ally.anchor={...cell};ally.defenseAnchor={...cell};ally.lifeState='wounded';ally.hp=0;ally.bleedDueGameMs=w.gameMs+config.injury.bleedGameMs;});
  const wounded=await f.dispatch({type:'repair',target:'wall'},'repair-wounded','sim:repair-ally');assert.equal(wounded.code,'NOT_ALIVE');
    await f.seed(w=>{const ally=w.players.find(p=>p.id===allyId),cell=w.map.entryCells[0],slots=FORT_SLOTS;ally.lifeState='alive';ally.hp=ally.maxHp;ally.bleedDueGameMs=null;ally.position={x:cell.x+.5,y:cell.y+.5};ally.resources={coins:1000,ore:20,medkits:1};w.forts=[{id:'owned_barricade',mapId:w.homeMap.id,cell:{...slots[0]},hp:110,maxHp:120,ownerId:ownerId,kind:'barricade',level:1,damage:null,rangeCells:null,intervalGameMs:null},{id:'owned_sentry',mapId:w.homeMap.id,cell:{...slots[1]},hp:80,maxHp:100,ownerId:ownerId,kind:'sentry',level:1,damage:10,rangeCells:4,intervalGameMs:1200}];});
  const repair=async(target,id)=>{const result=await f.dispatch({type:'repair',target},id,'sim:repair-ally');assert.equal(result.ok,true,JSON.stringify(result));for(let i=0;i<600;i++){const a=f.store.load().checkpoint.world.players.find(p=>p.id===allyId);if(kindOf(a.task)!=='repair'&&!a.repairOrder)break;await f.step();}};
  await repair('wall','repair-ally-wall');assert.equal(wallNearCore(f.store.load().checkpoint.world).hp,wallNearCore(f.store.load().checkpoint.world).maxHp);
  await repair('core','repair-ally-core');assert.equal(f.store.load().checkpoint.world.core.hp,f.store.load().checkpoint.world.core.maxHp);
  const barricade=f.store.load().checkpoint.world.forts.find(x=>x.id==='owned_barricade');await repair(barricade.cell,'repair-ally-barricade');
  let world=f.store.load().checkpoint.world;assert.equal(world.forts.find(x=>x.id==='owned_barricade').hp,120);assert.equal(world.forts.find(x=>x.id==='owned_barricade').ownerId,ownerId,'cooperative repair does not transfer barricade ownership');
  const sentry=world.forts.find(x=>x.id==='owned_sentry');await repair(sentry.cell,'repair-ally-sentry');world=f.store.load().checkpoint.world;assert.equal(world.forts.find(x=>x.id==='owned_sentry').hp,100);assert.equal(world.forts.find(x=>x.id==='owned_sentry').ownerId,ownerId,'cooperative repair does not transfer sentry ownership');
  assert.equal((await f.dispatch({type:'repair',target:'core'},'repair-full-core','sim:repair-ally')).code,'FULL_HEALTH');assert.deepEqual(world.players.find(p=>p.id===allyId).resources,{coins:1000-4*RC.coins,ore:20-4*RC.ore,medkits:1},'repair costs one cycle for each structure');
  const outOfRange=structuredClone(world),target=wallNearCore(outOfRange).cell;wallNearCore(outOfRange).hp=wallNearCore(outOfRange).maxHp-20;for(let dx=-1;dx<=1;dx++)for(let dy=-1;dy<=1;dy++){if(!dx&&!dy)continue;outOfRange.map.terrain[(target.y+dy)*outOfRange.map.width+target.x+dx]='blocked';}/* the chain's repair range is 1.5 cells: the 3x3 ring closes it */const rangeDenied=hdGameplayDomains().player.repair(outOfRange,outOfRange.players.find(p=>p.id===allyId),{type:'repair',target:'wall'},'repair-unreachable',[],config);assert.equal(rangeDenied.code,'UNREACHABLE');
  const wrongPhase=structuredClone(outOfRange);wrongPhase.phase='td-build';assert.equal(hdGameplayDomains().player.repair(wrongPhase,wrongPhase.players.find(p=>p.id===allyId),{type:'repair',target:'wall'},'repair-wrong-phase',[],config).code,'WRONG_PHASE');
 }finally{await f.close();}
});

test('SQLite-backed weapon commands preserve cooldown across role/equip changes and apply incoming armor only to the hero',async()=>{
 const f=await setup();try{
  await f.seed(w=>{w.phase='preparation';w.phaseId='phase_shop';w.phaseStartedGameMs=w.gameMs;w.phaseDueGameMs=w.gameMs+5000;const p=w.players[0],shop=w.map.stations.find(station=>station.kind==='shop').cell;p.position={x:shop.x+.5,y:shop.y+.5};p.skills.shooting=7;p.unlocks.push('rifle');p.resources={coins:1500,ore:30,medkits:1};});
  assert.equal((await f.dispatch({type:'buy',catalogId:'rifle'},'buy-rifle')).ok,true);assert.equal((await f.dispatch({type:'buy',catalogId:'armor'},'buy-armor')).ok,true);const items=f.store.load().checkpoint.world.items,p=f.store.load().checkpoint.world.players[0],rifle=items.find(i=>i.catalogId==='rifle'),armor=items.find(i=>i.catalogId==='armor');assert.ok(rifle&&armor);
  await f.seed(w=>{w.phase='hero-defense';w.phaseId='phase_hd_test';w.phaseDueGameMs=null;const q=w.players[0],cell=wallNearCore(w).cell;q.position={x:cell.x+.5,y:cell.y+.5};q.anchor={...cell};q.defenseAnchor={...cell};q.role='attack';q.cooldowns.hdAttack=w.gameMs+1000;w.enemies=[{id:'armed_target',kind:'runner',position:{x:cell.x+.5,y:cell.y+.5},hp:100,maxHp:100,routeId:'hd-main',damage:10,speedCellsPerGameSecond:1,attackIntervalGameMs:10000,attackRangeCells:1,resistances:[{kind:'ballistic-damage',reductionRatio:.2}],routeProgress:0,targetId:null,effects:[]}];});
  assert.equal((await f.dispatch({type:'equip',selector:armor.id},'equip-armor')).ok,true);assert.equal((await f.dispatch({type:'set-role',role:'medic'},'cooldown-role')).ok,true);assert.equal((await f.dispatch({type:'equip',selector:rifle.id},'cooldown-equip')).ok,true);assert.equal(f.store.load().checkpoint.world.players[0].cooldowns.hdAttack,1000);
  await f.restart();assert.equal(f.store.load().checkpoint.world.players[0].cooldowns.hdAttack,1000);for(let i=0;i<20;i++)await f.step();let world=f.store.load().checkpoint.world,published=f.engine.publicSnapshot().gameMs;assert.ok(published>0&&published<1000,'the runtime clock advances but remains before the stored attack deadline');assert.equal(world.enemies[0].hp,100);assert.equal(world.players[0].hp,BAL.starter.hp-8.5,'15% armor reduces incoming damage from 10 to 8.5 only after an actual attack');
  await f.step();world=f.store.load().checkpoint.world;assert.ok(world.gameMs>=1000,'the due combat tick is a durable critical checkpoint '+JSON.stringify({durableGameMs:world.gameMs,publicGameMs:f.engine.publicSnapshot().gameMs,admin:f.engine.adminSnapshot().admin,pauseReasons:f.engine.publicSnapshot().pauseReasons,lastErrorCode:f.engine.adminSnapshot().admin.lastErrorCode}));const dueAfterShot=world.players[0].cooldowns.hdAttack;assert.ok(dueAfterShot>world.gameMs,'the fired attack schedules a later game-time deadline');assert.equal(world.enemies[0].hp,100);
  const shot=world.events.find(e=>e.kind==='shot'&&e.sourceId===p.id&&e.targetId==='armed_target');
  assert.ok(shot?.shot);assert.equal(world.pendingShots[0].impactGameMs,shot.shot.impactGameMs);
  const practiceMs=config.catalogs.weapons.find(weapon=>weapon.kind==='rifle').intervalGameMs;
  assert.equal(world.pendingShots[0].practiceGameMs,practiceMs);
  const legacy=JSON.parse(JSON.stringify(world));
  delete legacy.pendingShots[0].practiceGameMs;
  validateWorld(legacy,config);
  assert.equal((await f.admin({type:'admin-time',paused:true})).ok,true);
  await f.step();await f.step();
  assert.equal(f.engine.publicSnapshot().gameMs,shot.gameMs);
  assert.equal(f.engine.publicSnapshot().enemies[0].hp,100);
  await f.restart();world=f.store.load().checkpoint.world;
  assert.equal(world.players[0].cooldowns.hdAttack,dueAfterShot,'the next attack deadline survives SQLite close and reopen');
  assert.equal(world.pendingShots[0].impactGameMs,shot.shot.impactGameMs);
  assert.equal(world.pendingShots[0].practiceGameMs,practiceMs);
  assert.equal((await f.admin({type:'admin-time',paused:false})).ok,true);
  const steps=(shot.shot.impactGameMs-world.gameMs)/50;
  for(let i=0;i<=steps;i++)await f.step();
  world=f.store.load().checkpoint.world;
  const hits=world.events.filter(e=>e.kind==='hit'&&e.sourceId===p.id&&e.targetId==='armed_target');
  assert.equal(hits.length,1);assert.equal(hits[0].gameMs,shot.shot.impactGameMs);
  assert.equal(hits[0].amount,28*(1+0.02*7),'rifle penetration subtracts 20 percentage points; equipped armor does not reduce outgoing damage');
  assert.equal(world.enemies[0].hp,100-hits[0].amount);
  assert.equal(world.players[0].skillWork.shooting,4*practiceMs);
  assert.equal(world.players[0].speedup.usedMs,practiceMs);
 }finally{await f.close();}
});

test('engine path breaches a dead wall by BFS, preserves the core leg after repair, and commits stable event IDs past the ring cap',async()=>{
 const f=await setup();try{
  await f.seed(w=>{const p=w.players[0],wall=wallNearCore(w).cell;p.deployed=false;p.deployedMapId=null;p.position=null;p.anchor=null;p.defenseAnchor={...wall};w.events=Array.from({length:200},(_,i)=>({id:'old_'+i,gameMs:w.gameMs,wallMs:w.lastObservedWallMs,mapId:w.map.id,phaseId:w.phaseId,kind:'hit',sourceId:'old',targetId:'old',position:null,amount:1,text:'seed',style:null}));w.counters.hdEvent=10;w.enemies=[{id:'route_enemy',kind:'runner',position:{x:wall.x+1.5,y:wall.y+.5},hp:100,maxHp:100,routeId:'hd-main',damage:1,speedCellsPerGameSecond:20,attackIntervalGameMs:1000,attackRangeCells:1,resistances:[],routeProgress:0,targetId:null,effects:[]}];});
  const before=f.store.load().checkpoint.world;assert.equal(wallNearCore(before).hp,wallNearCore(before).maxHp-10);await f.step();await f.step();let world=f.store.load().checkpoint.world;assert.equal(wallNearCore(world).hp,wallNearCore(before).hp-1,'the survivor hits the live segment it stands in front of');assert.equal(world.enemies[0].routeProgress,0);
  await f.seed(w=>{wallNearCore(w).hp=0;});for(let i=0;i<6&&f.store.load().checkpoint.world.enemies[0].routeProgress!==1;i++)await f.step();world=f.store.load().checkpoint.world;assert.equal(world.enemies[0].routeProgress,1,'the rubble lets the survivor through to the core side');assert.notDeepEqual(world.enemies[0].position,{x:wallNearCore(world).cell.x+.5,y:wallNearCore(world).cell.y+.5});
  await f.dispatch({type:'repair',target:'wall'},'repair-after-breach');await f.step();await f.step();world=f.store.load().checkpoint.world;assert.equal(world.enemies[0].routeProgress,1,'repairing the breached wall cannot retarget a survivor backwards');assert.ok(world.enemies[0].position.y>wallNearCore(world).cell.y);
  const ids=world.events.map(e=>e.id);assert.equal(new Set(ids).size,ids.length);assert.ok(ids.includes('hd_'+world.runId+'_11'));
 }finally{await f.close();}
});


test('admin and no-active pause reasons freeze HD game time, combat, movement, tasks and cooldowns',async()=>{
 for(const reason of ['admin','no-active-players']){const f=await setup();try{
  await f.seed(w=>{const p=w.players[0],cell=wallNearCore(w).cell;p.deployed=false;p.deployedMapId=null;p.position=null;p.anchor=null;p.defenseAnchor={...cell};p.task=null;p.cooldowns.hdAttack=5000;w.enemies=[{id:'paused_enemy',kind:'runner',position:{x:cell.x+.5,y:cell.y+.5},hp:100,maxHp:100,routeId:'hd-main',damage:10,speedCellsPerGameSecond:1,attackIntervalGameMs:50,attackRangeCells:1,resistances:[],routeProgress:0,targetId:null,effects:[]}];if(reason==='no-active-players')p.manualPassive=true;});
  if(reason==='admin'){const result=await f.admin({type:'admin-time',paused:true},'admin-pause');assert.equal(result.ok,true,JSON.stringify(result));}
  assert.ok(f.engine.publicSnapshot().pauseReasons.includes(reason));const before=f.store.load().checkpoint.world;for(let i=0;i<20;i++)await f.step();const after=f.store.load().checkpoint.world;
  assert.equal(after.gameMs,before.gameMs);assert.equal(wallNearCore(after).hp,wallNearCore(before).hp);assert.equal(after.players[0].hp,before.players[0].hp);assert.deepEqual(after.players[0].position,before.players[0].position);assert.deepEqual(after.players[0].task,before.players[0].task);assert.equal(after.players[0].cooldowns.hdAttack,before.players[0].cooldowns.hdAttack);assert.deepEqual(after.enemies,before.enemies);
 }finally{await f.close();}}
});

test('HP zero enters one shared wound, refunds fort escrow once, and leaves expired bleed pending without hospital admission',async()=>{
 const f=await setup();try{
  assert.equal((await f.dispatch({type:'join',displayName:'Active ally'},'join-ally','sim:ally')).ok,true);
  const initial=f.store.load().checkpoint.world.players[0].resources,cell=FORT_SLOTS[0];assert.equal((await f.dispatch({type:'build-fort',kind:'barricade',cell},'wound-fort')).ok,true);
  await f.seed(w=>{const p=w.players[0];p.hp=1;const pistol=w.items.find(i=>i.ownerId===p.id&&i.location.kind==='equipped'&&i.location.slot==='weapon');if(pistol)pistol.condition=0;w.enemies=[{id:'wounding_enemy',kind:'runner',position:{x:p.position.x,y:p.position.y},hp:100,maxHp:100,routeId:'hd-main',damage:10,speedCellsPerGameSecond:1,attackIntervalGameMs:50000,attackRangeCells:1,resistances:[],routeProgress:0,targetId:null,effects:[]}];});
  await f.step();await f.step();let world=f.store.load().checkpoint.world,p=world.players[0];assert.equal(p.lifeState,'wounded',JSON.stringify({admin:f.engine.adminSnapshot().admin,pauseReasons:f.engine.publicSnapshot().pauseReasons,counters:world.counters,events:world.events.filter(e=>e.targetId===p.id||e.targetId===world.enemies[0]?.id)}));assert.equal(p.hp,0);assert.equal(p.bleedDueGameMs,world.gameMs+config.injury.bleedGameMs);assert.equal(p.task,null);assert.deepEqual(p.resources,initial);assert.equal(world.events.filter(e=>e.kind==='wound'&&e.targetId===p.id).length,1);
  assert.equal(p.hospitalAdmissionWallMs,null);assert.equal(p.hospitalUntilWallMs,null,'4.1 records the game-time deadline without admitting the hero');
 }finally{await f.close();}
});

test('passive projection shows defense while preserving the chosen role and still applies real defense combat',async()=>{
 const f=await setup();try{
  await f.seed(w=>{const p=w.players[0],cell=wallNearCore(w).cell;p.position={x:cell.x+.5,y:cell.y+.5};p.anchor={...cell};p.defenseAnchor={...cell};p.role='attack';p.manualPassive=true;w.activityBypass=true;w.enemies=[{id:'passive_enemy',kind:'runner',position:{x:cell.x+2.5,y:cell.y+.5},hp:100,maxHp:100,routeId:'hd-main',damage:1,speedCellsPerGameSecond:1,attackIntervalGameMs:1000,attackRangeCells:1,resistances:[],routeProgress:0,targetId:null,effects:[]}];});
  const projected=f.engine.publicSnapshot().players[0];assert.equal(projected.role,'defense');for(let i=0;i<5;i++)await f.step();const world=f.store.load().checkpoint.world;assert.equal(world.players[0].role,'attack');assert.equal(world.players[0].manualPassive,true);assert.ok(world.enemies[0].hp<100,'passive mode still fires the equipped weapon');
  assert.equal(world.players[0].skillWork?.shooting??0,0);
  assert.equal((await f.dispatch({type:'set-role',role:'medic'},'passive-role')).ok,true);assert.equal(f.engine.publicSnapshot().players[0].role,'defense');assert.equal(f.store.load().checkpoint.world.players[0].role,'medic');
 }finally{await f.close();}
});

test('medic engine movement selects wounded before a closer low-HP patient and is still approaching it after 22 steps',async()=>{
 const f=await setup();try{await f.seed(w=>{w.enemies=[persistentEnemy(w,'medic-lifecycle-enemy')];});
  assert.equal((await f.dispatch({type:'join',displayName:'Wounded ally'},'join-wounded','sim:wounded')).ok,true);assert.equal((await f.dispatch({type:'join',displayName:'Injured ally'},'join-injured','sim:injured')).ok,true);
  await f.seed(w=>{const [medic,wounded,injured]=w.players,origin=w.map.entryCells[0],one=w.map.walkable.find(c=>Math.abs(c.x-origin.x)+Math.abs(c.y-origin.y)===1&&findPath(w.map,origin,c)),four=w.map.walkable.find(c=>Math.abs(c.x-origin.x)+Math.abs(c.y-origin.y)===4&&findPath(w.map,origin,c));assert.ok(one&&four);medic.role='medic';medic.position={x:origin.x+.5,y:origin.y+.5};medic.anchor={...origin};medic.defenseAnchor={...origin};wounded.deployed=true;wounded.deployedMapId=w.map.id;wounded.lifeState='wounded';wounded.hp=0;wounded.bleedDueGameMs=w.gameMs+config.injury.bleedGameMs;wounded.position={x:four.x+.5,y:four.y+.5};wounded.anchor={...four};wounded.defenseAnchor={...four};injured.deployed=true;injured.deployedMapId=w.map.id;injured.hp=20;injured.position={x:one.x+.5,y:one.y+.5};injured.anchor={...one};injured.defenseAnchor={...one};});
  const before=f.store.load().checkpoint.world,medic=before.players[0],wounded=before.players[1],initialDistance=Math.hypot(medic.position.x-wounded.position.x,medic.position.y-wounded.position.y);for(let i=0;i<10;i++)await f.step();const projected=f.engine.publicSnapshot().players[0];assert.equal(projected.task?.kind,'move',JSON.stringify({snapshot:f.engine.publicSnapshot()}));assert.deepEqual(projected.task.targetCell,{x:Math.floor(wounded.position.x),y:Math.floor(wounded.position.y)});for(let i=0;i<12;i++)await f.step();
  // 8.3a (T4): non-critical movement is not committed (no forced transient checkpoint); the running world is observed through the snapshot.
  const view=f.engine.publicSnapshot(),movingMedic=view.players.find(p=>p.id===medic.id),patient=view.players.find(p=>p.id===wounded.id);assert.ok(view.gameMs>=1000);assert.equal(movingMedic.task?.kind,'move');assert.deepEqual(movingMedic.task.targetCell,{x:Math.floor(wounded.position.x),y:Math.floor(wounded.position.y)});assert.equal(patient.hp,0);assert.equal(patient.lifeState,'wounded');assert.equal(view.stats.healing,0);assert.equal(view.stats.revives,0);assert.ok(Math.hypot(movingMedic.position.x-patient.position.x,movingMedic.position.y-patient.position.y)<initialDistance);
 }finally{await f.close();}
});

test('attack role persists its target, chases beyond the anchor radius and yields to an explicit move',async()=>{
 const f=await setup();try{
  await f.seed(w=>{const p=w.players[0],anchor=w.map.entryCells[0];p.position={x:anchor.x+.5,y:anchor.y+.5};p.anchor={...anchor};p.defenseAnchor={...anchor};w.enemies=[{id:'pursued_enemy',kind:'runner',position:{x:anchor.x+5.5,y:anchor.y+.5},hp:100000,maxHp:100000,routeId:'hd-main',damage:1,speedCellsPerGameSecond:.01,attackIntervalGameMs:50000,attackRangeCells:0.1,resistances:[],routeProgress:0,targetId:null,effects:[]}];});
  assert.equal((await f.dispatch({type:'set-role',role:'attack'},'run-attack')).code,'ROLE_SET');
  const anchor=f.store.load().checkpoint.world.players[0].anchor;for(let i=0;i<10;i++)await f.step();let world=f.store.load().checkpoint.world;assert.equal(world.players[0].task?.kind,'move');assert.ok(world.players[0].task.id.startsWith('role_'));assert.deepEqual(world.players[0].task.targetCell,{x:anchor.x+1,y:anchor.y});
  const pursuit=world.players[0].attackIntent;
  assert.equal(pursuit?.targetId,'pursued_enemy');
  await f.restart();
  assert.deepEqual(f.store.load().checkpoint.world.players[0].attackIntent,pursuit);
  await f.seed(w=>{w.enemies[0].position={x:anchor.x+11.5,y:anchor.y+.5};});for(let i=0;i<10;i++)await f.step();const live=f.engine.publicSnapshot().players[0];assert.ok(live.task?.kind==='move'&&live.task.id.startsWith('role_'));assert.ok(live.task.targetCell.x>anchor.x+6,'the hero continues pursuing the same enemy past the former anchor radius');for(let i=0;i<18;i++)await f.step();world=f.store.load().checkpoint.world;
  const explicit=world.map.walkable.find(c=>Math.abs(c.x-anchor.x)+Math.abs(c.y-anchor.y)>=5&&findPath(world.map,anchor,c));assert.ok(explicit);
  assert.equal((await f.dispatch({type:'move',cell:explicit},'explicit-move')).ok,true);const task=f.store.load().checkpoint.world.players[0].task;assert.ok(task?.kind==='move'&&!task.id.startsWith('role_'));for(let i=0;i<22;i++)await f.step();world=f.store.load().checkpoint.world;assert.equal(world.players[0].task?.id,task.id,'the automatic role reducer leaves a non-role movement task in control');assert.deepEqual(world.players[0].task?.targetCell,explicit);
 }finally{await f.close();}
});

test('core zero settles one durable defeat, resets to wave one, and grants no victory XP',async()=>{
 const f=await setup();try{
  const future=await f.dispatch({type:'join',displayName:'Future patient'},'join-future','sim:future'),ready=await f.dispatch({type:'join',displayName:'Ready patient'},'join-ready','sim:ready'),extra=await f.dispatch({type:'join',displayName:'Extra patient'},'join-extra','sim:extra');assert.equal(future.ok,true,JSON.stringify(future));assert.equal(ready.ok,true,JSON.stringify(ready));assert.equal(extra.ok,true,JSON.stringify(extra));assert.equal(f.store.load().checkpoint.world.players.length,4);let before,sourceItems=[];await f.seed(w=>{const [survivor,newlyWounded,futurePatient,readyPatient]=w.players;w.core.hp=0;w.enemies=[];w.lastTDSemanticFingerprint='prior-td-history';survivor.hp=12;newlyWounded.lifeState='wounded';newlyWounded.hp=0;newlyWounded.bleedDueGameMs=w.gameMs+5000;newlyWounded.deployed=false;newlyWounded.deployedMapId=null;newlyWounded.position=null;newlyWounded.anchor=null;newlyWounded.task=null;futurePatient.lifeState='hospitalized';futurePatient.hp=0;futurePatient.bleedDueGameMs=null;futurePatient.deployed=false;futurePatient.deployedMapId=null;futurePatient.position=null;futurePatient.anchor=null;futurePatient.task=null;futurePatient.hospitalAdmissionWallMs=w.lastObservedWallMs-100;futurePatient.hospitalUntilWallMs=w.lastObservedWallMs+5000;futurePatient.recoveryReady=false;readyPatient.lifeState='hospitalized';readyPatient.hp=0;readyPatient.bleedDueGameMs=null;readyPatient.deployed=false;readyPatient.deployedMapId=null;readyPatient.position=null;readyPatient.anchor=null;readyPatient.task=null;readyPatient.hospitalAdmissionWallMs=w.lastObservedWallMs-10000;readyPatient.hospitalUntilWallMs=w.lastObservedWallMs-1;readyPatient.recoveryReady=true;w.counters.unrelatedFixture=777;sourceItems=w.items.filter(i=>i.location.kind!=='lost').map(i=>i.id);before=structuredClone(w);});
  await f.step();await f.step();const snapshot=f.engine.publicSnapshot(),world=f.store.load().checkpoint.world;assert.equal(snapshot.run.phase,'preparation');assert.equal(world.phase,'preparation');assert.equal(world.wave,1);assert.notEqual(world.runId,before.runId);assert.notEqual(world.waveId,before.waveId);assert.equal(world.lastTDSemanticFingerprint,before.lastTDSemanticFingerprint);assert.equal(world.enemies.length,0);assert.equal(world.core.hp,world.core.maxHp);assert.equal(wallNearCore(world).hp,wallNearCore(world).maxHp);assert.equal(world.recentWaves.at(-1).outcome,'defeat');assert.equal(world.recentWaves.at(-1).wave,before.wave);assert.equal(world.recentWaves.filter(row=>row.waveId===before.waveId).length,1,'one durable defeat row (schema 5: the outcome lives in recentWaves)');assert.equal(world.players[0].xp,0);assert.equal(world.players[0].hp,world.players[0].maxHp);assert.equal(world.players[0].deployed,true);const wounded=world.players.find(p=>p.id===future.data.playerId),futureHospital=world.players.find(p=>p.id===ready.data.playerId);assert.equal(wounded.lifeState,'hospitalized');assert.equal(wounded.hospitalAdmissionWallMs,world.lastObservedWallMs);assert.equal(wounded.hospitalUntilWallMs,world.lastObservedWallMs+world.hospitalDurationWallMs);const priorFuture=before.players.find(p=>p.id===ready.data.playerId),priorReady=before.players.find(p=>p.id===extra.data.playerId);assert.equal(futureHospital.hospitalAdmissionWallMs,priorFuture.hospitalAdmissionWallMs);assert.equal(futureHospital.hospitalUntilWallMs,priorFuture.hospitalUntilWallMs);assert.equal(futureHospital.recoveryReady,priorFuture.recoveryReady);assert.equal(world.players.find(p=>p.id===extra.data.playerId).hospitalAdmissionWallMs,priorReady.hospitalAdmissionWallMs);assert.equal(world.players.find(p=>p.id===extra.data.playerId).hospitalUntilWallMs,priorReady.hospitalUntilWallMs);assert.equal(world.players.find(p=>p.id===extra.data.playerId).recoveryReady,true);assert.equal(world.counters.unrelatedFixture,777);assert.ok(sourceItems.every(id=>!world.items.some(i=>i.id===id)),'8.3a D8 (T7): the lost source gear is folded on entry to Preparation');assert.ok(world.recentWaves.at(-1).stats.gearLost>=sourceItems.length);assert.equal(world.stats.gearLost,0);assert.ok(world.items.some(i=>i.starter&&i.location.kind!=='lost'&&!sourceItems.includes(i.id)),'new-run starter grants are excluded from lost source gear');assert.equal(f.store.db.prepare("SELECT count(*) n FROM custody_events WHERE itemId IN (SELECT value FROM json_each(?))").get(JSON.stringify(sourceItems)).n,0,'8.3a D8 (T7): the cycle save deletes the custody rows of the folded items');assert.equal(world.gameMs,before.gameMs+50);assert.equal(world.lastObservedWallMs,before.lastObservedWallMs+100);
 }finally{await f.close();}
});

test('core-zero and final HD kill in one production combat step produce defeat and record the kill without XP',async()=>{
 const f=await setup();try{const w=structuredClone(f.store.load().checkpoint.world),p=w.players[0],cell=w.core.cell;w.core.hp=1;w.forts=[{id:'tie-sentry',mapId:w.homeMap.id,cell:{...cell},hp:100,maxHp:100,ownerId:p.id,kind:'sentry',level:1,damage:100,rangeCells:5,intervalGameMs:50}];w.enemies=[{id:'tie-final-enemy',kind:'runner',position:{x:cell.x+.5,y:cell.y+.5},hp:1,maxHp:1,routeId:'hd-main',damage:1,speedCellsPerGameSecond:.01,attackIntervalGameMs:50,attackRangeCells:1,resistances:[],routeProgress:1,targetId:null,effects:[]}];w.tdOutcome={transitionId:'tie-handoff',sourceMapId:w.homeMap.id,destinationMapId:w.map.id,destinationPhaseId:w.phaseId,killed:0,leaked:0,adminResolved:0,total:1,transferred:1,empty:false,pendingHDResolution:true};
  const intents={custodyInserts:[]};
  w.counters['hd_enemy_tie-final-enemy']=w.gameMs+150;
  assert.equal(gameplayDomains().combat(w,intents,config),true);
  assert.equal(w.core.hp,1);assert.equal(w.enemies[0].hp,1);
  w.gameMs=w.events.find(e=>e.kind==='shot'&&e.sourceId==='tie-sentry').shot.impactGameMs;
  const xp=p.xp,source=structuredClone(w);
  assert.equal(gameplayDomains().combat(w,intents,config),true);/* 8.3b V1 (Q3): the outcome is the world's history row of the source wave */const outcome=w.recentWaves.find(row=>row.waveId===source.waveId);assert.ok(outcome);assert.equal(outcome.outcome,'defeat');assert.equal(outcome.stats.adminResolved,source.stats.adminResolved,'a natural core-strike defeat, not an admin resolution');assert.equal(outcome.stats.hdKilled-source.stats.hdKilled,1);assert.equal(source.enemies.length-(outcome.stats.hdKilled-source.stats.hdKilled),0);assert.deepEqual(w.enemies,[]);assert.equal(w.players[0].xp,xp);assert.equal(w.phase,'preparation');assert.equal(w.recentWaves.at(-1).stats.hdKilled,1);assert.equal(w.recentWaves.at(-1).waveId,source.waveId);}finally{await f.close();}
});

test('empty legacy Hero Defense settles a source-wave victory once and preserves its final statistics',async()=>{
 const f=await setup();try{
  let woundedItemId=null,sourceWaveId=null;await f.seed(w=>{sourceWaveId=w.waveId;const p=w.players[0];w.stats.hdKilled=3;w.enemies=[];p.lifeState='wounded';p.hp=0;p.bleedDueGameMs=w.gameMs+5000;p.deployed=false;p.deployedMapId=null;p.position=null;p.anchor=null;p.task=null;woundedItemId=w.items.find(i=>i.ownerId===p.id&&i.location.kind==='equipped')?.id??null;});await f.step();await f.step();const world=f.store.load().checkpoint.world;assert.equal(world.phase,'preparation');assert.equal(world.wave,2);assert.equal(world.recentWaves.at(-1).outcome,'victory');assert.equal(world.recentWaves.at(-1).stats.hdKilled,3);assert.equal(world.recentWaves.filter(row=>row.waveId===sourceWaveId).length,1,'the source wave settles once');assert.equal(world.stats.hdKilled,0);assert.ok(world.players[0].xp>0,'wounded source-wave eligible player still receives victory XP');assert.equal(world.players[0].lifeState,'hospitalized');assert.equal(world.players[0].hospitalAdmissionWallMs,world.lastObservedWallMs);assert.equal(world.players[0].hospitalUntilWallMs,world.lastObservedWallMs+world.hospitalDurationWallMs);assert.ok(woundedItemId);assert.deepEqual(world.items.find(i=>i.id===woundedItemId)?.location,{kind:'storage',playerId:world.players[0].id},'8.4 U5: on a victory the evacuated hero\'s personal gear waits in its own storage for the discharge');assert.equal(world.recentWaves.at(-1).stats.gearLost,0);assert.equal(world.recentWaves.at(-1).stats.gearReturned,2);const xp=world.players[0].xp;await f.restart();assert.equal(f.store.load().checkpoint.world.players[0].xp,xp);assert.equal(f.store.load().checkpoint.world.recentWaves.at(-1).wave,1);
 }finally{await f.close();}
});
