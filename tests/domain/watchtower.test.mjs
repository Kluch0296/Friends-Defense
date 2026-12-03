import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {moduleAt,fixture} from '../helpers.mjs';

const {loadGameConfig}=await moduleAt('src/domain/config.ts');
const {generateTDMap,isWalkable,structureWorkCells,STRUCTURE_WORK_RANGE,distance,sameCell}=await moduleAt('src/domain/map.ts');
const {validateWorld}=await moduleAt('src/domain/state.ts');
const {createEngine}=await moduleAt('src/application/engine.ts');
const {SQLiteStore}=await moduleAt('src/infrastructure/sqlite-store.ts');
const {createTDRuntime,beginTDAssault,stepTDCombat,tdPlayerCommand,towerFrom,stepWatchtowers,WATCHTOWER_RANGE_FACTOR,WATCHTOWER_DAMAGE_FACTOR}=await moduleAt('src/domain/td.ts');
const {applyPlayerCommand}=await moduleAt('src/application/commands.ts');
const {leaveRosterImmediately}=await moduleAt('src/domain/departure.ts');
const {stepMovement}=await moduleAt('src/domain/movement.ts');
const {equippedWeapon}=await moduleAt('src/domain/economy.ts');
const {rawWeaponDamage}=await moduleAt('src/domain/progression.ts');
const {taskEscrow}=await moduleAt('src/domain/tasks.ts');
const {parseRussianCommand}=await moduleAt('src/adapters/command-parser.ts');
const {parseCoordinate}=await moduleAt('src/shared/coordinates.ts');
const {project}=await moduleAt('src/application/projection.ts');
const config=loadGameConfig(JSON.parse(readFileSync('config/game.json','utf8')));

function fixtureBaseline(w){const r=w.tdRuntime,eventId='tdbase_'+createHash('sha256').update(JSON.stringify([w.runId,w.waveId,w.map.id,r.scheduleIdentity])).digest('hex').slice(0,32),terminalOutcomes=w.enemySchedule.filter(e=>['killed','leaked','admin-resolved'].includes(e.outcome)).map(e=>({id:e.id,status:e.outcome})),sourceReserve=w.teamReserve;w.remainderCursor%=2520;const sourceStats=structuredClone(w.stats);w.stats.teamReserve=sourceReserve;w.tdBaseline={eventId,runId:w.runId,waveId:w.waveId,mapId:w.map.id,scheduleIdentity:r.scheduleIdentity,terminalOutcomes,sourceStats,sourceReserve,remainderCursor:w.remainderCursor};}
// Same TD world as td-construction-combat.test.mjs: joined heroes deployed on a fresh TD map in the build phase.
async function tdWorld(actorCount=1,wave=1){
 const file=join(fixture(),'world.sqlite'),store=new SQLiteStore(file),engine=await createEngine({store,config,clock:{wallNow:()=>1000000,monotonicNow:()=>0},testMode:true});
 let w;try{for(let i=0;i<actorCount;i++)await engine.dispatch({kind:'simulator',actorId:'sim:wt-'+i,commandId:'sim:wt-join-'+i,receivedWallMs:1000000},{type:'join',displayName:'WT '+i});w=structuredClone(store.load().checkpoint.world);}
 finally{await engine.close();}
 store.close();w.wave=wave;w.map=generateTDMap('watchtower-test-'+wave,config);w.phase='td-build';w.phaseId='phase_wt_build_'+wave;w.phaseStartedGameMs=w.gameMs;w.phaseDueGameMs=w.gameMs+config.phases.tdBuildGameMs;
 for(const p of w.players){p.deployed=true;p.deployedMapId=w.map.id;p.position={x:w.map.entryCells[0].x+.5,y:w.map.entryCells[0].y+.5};p.anchor={...w.map.entryCells[0]};}
 w.tdRuntime=createTDRuntime(w,config);fixtureBaseline(w);validateWorld(w,config);return w;
}
function startAssault(w){w.phase='td-assault';w.phaseId='phase_wt_assault';w.phaseStartedGameMs=w.gameMs;w.phaseDueGameMs=null;beginTDAssault(w);w.speed=1;}
function addWatchtower(w,owner,cell,id='tower_watch_test'){const t=towerFrom('watchtower',1,id,owner.id,cell,config);w.towers.push(t);w.tdRuntime.attackDue.push({towerId:t.id,nextAttackDueGameMs:w.gameMs});return t;}
const centreOf=cell=>({x:cell.x+.5,y:cell.y+.5});
// An enemy that stays on the first cell of its route (speed 0) with no resistances, so shot damage lands unchanged.
function enemyOn(w,id,kind,route,hp){const def=config.combat.enemies.find(e=>e.kind===kind);return {id,kind,position:centreOf(route.cells[0]),hp,maxHp:hp,routeId:route.id,damage:def.damage,speedCellsPerGameSecond:0,attackIntervalGameMs:def.intervalGameMs,attackRangeCells:def.range,resistances:[{kind:'ballistic-damage',reductionRatio:0},{kind:'frost-damage',reductionRatio:0},{kind:'frost-slow',reductionRatio:0}],routeProgress:0,targetId:null,effects:[]};}
// Only the first scheduled enemy spawns inside these tests; the others are pushed out of the window.
function isolateFirstEnemy(w,hp){const route=w.map.routes.find(r=>r.id===w.enemySchedule[0].routeId),first=w.enemySchedule[0];first.outcome='active';w.enemySchedule.slice(1).forEach(e=>{e.dueGameMs=w.gameMs+1e9;});w.enemies=[enemyOn(w,first.id,first.kind,route,hp)];return {route,enemy:w.enemies[0]};}
// A buildable cell whose centre is at the given distance band from the enemy's start, with the pistol's reach doubled out of normal range.
function cellNearStart(w,route,low,high){const start=centreOf(route.cells[0]);const candidates=w.map.buildable.filter(c=>!w.map.routes.some(r=>r.cells.some(x=>sameCell(x,c))));const found=candidates.filter(c=>{const d=distance(centreOf(c),start);return d>low&&d<=high;});assert.ok(found.length,'a buildable cell in the watchtower reach band');return found[0];}
function stepFor(w,steps){for(let i=0;i<steps;i++){w.gameMs+=50;stepTDCombat(w,{},config);}}

test('build is refused below construction rank 15 and accepted at 15 with 260 coins and 26 ore escrow',async()=>{
 const w=await tdWorld(),p=w.players[0],cell=w.map.buildable[0];
 p.position=centreOf(cell);p.resources={coins:500,ore:50,medkits:0};
 p.skills.construction=14;
 const refused=tdPlayerCommand(w,p,{type:'build-tower',kind:'watchtower',cell},'task_wt_low',config);
 assert.equal(refused.ok,false);assert.equal(refused.code,'SKILL_REQUIRED');
 assert.match(refused.message,/Сторожевую башню строит герой со строительством 15 ранга и выше \(у вас 14\)\./);
 assert.equal(p.task,null);assert.deepEqual(p.resources,{coins:500,ore:50,medkits:0});
 p.skills.construction=15;
 const accepted=tdPlayerCommand(w,p,{type:'build-tower',kind:'watchtower',cell},'task_wt_ok',config);
 assert.equal(accepted.ok,true);
 assert.deepEqual(taskEscrow(p.task),{coins:260,ore:26,medkits:0});
 assert.equal(p.resources.coins,240);assert.equal(p.resources.ore,24);
 validateWorld(w,config);
});

test('an empty watchtower never fires',async()=>{
 const w=await tdWorld(),p=w.players[0];startAssault(w);
 const {route,enemy}=isolateFirstEnemy(w,1000);
 const cell=cellNearStart(w,route,4,5.6);addWatchtower(w,p,cell);
 stepFor(w,20);
 assert.equal(enemy.hp,1000);
 assert.equal(w.events.some(e=>e.kind==='shot'&&e.sourceId==='tower_watch_test'),false);
 assert.equal(w.pendingShots,undefined);
});

test('a hero climbs into an adjacent watchtower and a second hero is refused as occupied',async()=>{
 const w=await tdWorld(2),[first,second]=w.players;
 const cell=w.map.buildable[0],tower=addWatchtower(w,first,cell);
 const neighbour=structureWorkCells(cell).find(c=>isWalkable(w.map,c));assert.ok(neighbour);
 first.position=centreOf(neighbour);second.position=centreOf(neighbour);
 const entered=applyPlayerCommand(w,first,{type:'move',cell},'task_wt_enter',undefined,config);
 assert.equal(entered.ok,true);assert.equal(entered.code,'TOWER_ENTERED');
 assert.equal(tower.occupantId,first.id);
 const again=applyPlayerCommand(w,first,{type:'move',cell},'task_wt_again',undefined,config);
 assert.equal(again.code,'ALREADY_IN_TOWER');
 const taken=applyPlayerCommand(w,second,{type:'move',cell},'task_wt_taken',undefined,config);
 assert.equal(taken.ok,false);assert.equal(taken.code,'TOWER_OCCUPIED');
 assert.match(taken.message,/Сторожевая башня занята: WT 0\./);
 assert.equal(tower.occupantId,first.id);
 validateWorld(w,config);
 // the browser draws the hero inside and the tower range from this field of the public snapshot
 assert.equal(project(w,config,'epoch',1,1000000,[]).towers.find(t=>t.id===tower.id).occupantId,first.id);
 delete tower.occupantId;
 assert.ok(!('occupantId' in project(w,config,'epoch',2,1000000,[]).towers.find(t=>t.id===tower.id)),'an empty watchtower publishes no occupant');
});

test('a walking hero reaches the watchtower and climbs in on arrival',async()=>{
 const w=await tdWorld(),p=w.players[0];
 let tower=null,decision=null;
 for(const cell of w.map.buildable){
  if(distance(centreOf(cell),p.position)<=STRUCTURE_WORK_RANGE+1)continue;
  const candidate=addWatchtower(w,p,cell);
  decision=applyPlayerCommand(w,p,{type:'move',cell},'task_wt_walk',undefined,config);
  if(decision.ok){tower=candidate;break;}
  w.towers=w.towers.filter(t=>t!==candidate);w.tdRuntime.attackDue=w.tdRuntime.attackDue.filter(d=>d.towerId!==candidate.id);
 }
 assert.ok(tower,'a reachable buildable cell for the walk');
 assert.equal(decision.code,'TOWER_WALKING');
 assert.equal(p.towerOrder.towerId,tower.id);
 for(let i=0;i<3000&&p.towerOrder;i++){w.gameMs+=50;stepMovement(w,50);stepWatchtowers(w,config,{});}
 assert.equal(p.towerOrder,undefined);
 assert.equal(tower.occupantId,p.id);
 validateWorld(w,config);
});

test('an occupant with a pistol hits beyond normal range at x1.5 reach for exactly 2.1x raw damage',async()=>{
 const w=await tdWorld(),p=w.players[0];startAssault(w);
 const {route,enemy}=isolateFirstEnemy(w,1000);
 const cell=cellNearStart(w,route,4,5.6),tower=addWatchtower(w,p,cell);tower.occupantId=p.id;
 const weapon=equippedWeapon(w,p,config);assert.ok(weapon,'occupant has an equipped weapon');assert.equal(weapon.def.kind,'pistol');
 const pistolRange=weapon.def.range,d=distance(centreOf(cell),centreOf(route.cells[0]));
 assert.ok(d>pistolRange,'target is outside normal pistol range');assert.ok(d<=pistolRange*WATCHTOWER_RANGE_FACTOR,'target is inside the watchtower range');
 const raw=rawWeaponDamage(weapon.def,p,config);
 stepFor(w,20);
 assert.equal(WATCHTOWER_DAMAGE_FACTOR,2.1);
 assert.equal(enemy.hp,1000-raw*WATCHTOWER_DAMAGE_FACTOR);
 assert.equal(w.events.filter(e=>e.kind==='shot'&&e.sourceId===tower.id).length,1);
});

test('a watchtower kill pays the normal tower reward split',async()=>{
 const w=await tdWorld(),p=w.players[0];startAssault(w);
 const {route,enemy}=isolateFirstEnemy(w,1);
 const cell=cellNearStart(w,route,4,5.6),tower=addWatchtower(w,p,cell);tower.occupantId=p.id;
 const reward=config.combat.enemies.find(e=>e.kind===enemy.kind).reward,reserveBefore=w.teamReserve,coinsBefore=p.resources.coins;
 stepFor(w,20);
 assert.equal(w.stats.tdKilled,1);
 assert.equal(w.stats.rewards[p.id],reward+reserveBefore);
 assert.equal(p.resources.coins,coinsBefore+reward+reserveBefore);
 assert.equal(w.enemies.length,0);
});

test('cancel removes the occupant and says so',async()=>{
 const w=await tdWorld(),p=w.players[0];
 const cell=w.map.buildable[0],tower=addWatchtower(w,p,cell);
 p.position=centreOf(structureWorkCells(cell).find(c=>isWalkable(w.map,c)));
 assert.equal(applyPlayerCommand(w,p,{type:'move',cell},'task_wt_in',undefined,config).code,'TOWER_ENTERED');
 const left=applyPlayerCommand(w,p,{type:'cancel'},'task_wt_out',undefined,config);
 assert.equal(left.code,'CANCELED');
 assert.match(left.message,/ Герой спустился со сторожевой башни\.$/);
 assert.equal(tower.occupantId,undefined);
 validateWorld(w,config);
});

test('a move elsewhere removes the occupant',async()=>{
 const w=await tdWorld(),p=w.players[0];
 const cell=w.map.buildable[0],tower=addWatchtower(w,p,cell);
 p.position=centreOf(structureWorkCells(cell).find(c=>isWalkable(w.map,c)));
 assert.equal(applyPlayerCommand(w,p,{type:'move',cell},'task_wt_in2',undefined,config).code,'TOWER_ENTERED');
 let moved=null;const here={x:Math.floor(p.position.x),y:Math.floor(p.position.y)};
 for(const target of w.map.walkable){
  if(sameCell(target,cell)||sameCell(target,here)||distance(centreOf(target),centreOf(cell))<=STRUCTURE_WORK_RANGE+1)continue;
  const attempt=applyPlayerCommand(w,p,{type:'move',cell:target},'task_wt_away_'+target.x+'_'+target.y,undefined,config);
  if(attempt.ok){moved=attempt;break;}
 }
 assert.ok(moved,'a walkable target away from the tower');
 assert.equal(tower.occupantId,undefined);
 validateWorld(w,config);
});

test('parser: !вышка, !башня вышка, !залезть and !слезть',async()=>{
 const cell=parseCoordinate('К13',36,26);
 assert.deepEqual(parseRussianCommand('!вышка К13',36,26),{type:'build-tower',kind:'watchtower',cell});
 assert.deepEqual(parseRussianCommand('!башня вышка К13',36,26),{type:'build-tower',kind:'watchtower',cell});
 assert.deepEqual(parseRussianCommand('!залезть К13',36,26),{type:'move',cell});
 assert.deepEqual(parseRussianCommand('!слезть',36,26),{type:'cancel'});
 assert.equal(parseRussianCommand('!залезть',36,26).code,'INVALID_COMMAND');
 assert.equal(parseRussianCommand('!слезть К13',36,26).code,'INVALID_COMMAND');
});

test('immediate roster departure frees a watchtower while preserving its owner',async()=>{
 const w=await tdWorld(),p=w.players[0],cell=w.map.buildable[0],tower=addWatchtower(w,p,cell);
 const neighbour=structureWorkCells(cell).find(c=>isWalkable(w.map,c));assert.ok(neighbour);
 p.position=centreOf(neighbour);
 assert.equal(applyPlayerCommand(w,p,{type:'move',cell},'task_wt_leave',undefined,config).code,'TOWER_ENTERED');
 assert.equal(leaveRosterImmediately(w,p,config,{custodyInserts:[]},kind=>kind+'_leave'),true);
 assert.equal(p.joined,false);
 assert.equal(tower.occupantId,undefined);
 assert.equal(tower.ownerId,p.id);
 validateWorld(w,config);
});

// Two still enemies inside the watchtower reach: the first on the route start, the second one cell further along the same route.
function twoEnemies(w){
 const {route,enemy:first}=isolateFirstEnemy(w,1000),second=enemyOn(w,'enemy_wt_second',first.kind,route,1000);
 second.position=centreOf(route.cells[1]);second.routeProgress=1/(route.cells.length-1);w.enemies.push(second);
 return {route,first,second};
}
function sitIn(w,p,tower){const neighbour=structureWorkCells(tower.cell).find(c=>isWalkable(w.map,c));p.position=centreOf(neighbour);tower.occupantId=p.id;}

test('an occupant ordered to attack shoots the chosen enemy instead of the one furthest along',async()=>{
 const w=await tdWorld(),p=w.players[0];startAssault(w);
 const {route,first,second}=twoEnemies(w);
 const cell=cellNearStart(w,route,1,3),tower=addWatchtower(w,p,cell);sitIn(w,p,tower);
 const ordered=applyPlayerCommand(w,p,{type:'attack-enemy',enemyId:first.id},'task_wt_target',undefined,config);
 assert.equal(ordered.ok,true);assert.equal(ordered.code,'ATTACK_ORDERED');
 assert.equal(tower.occupantId,p.id,'the hero stays in the tower');assert.equal(p.task,null);
 assert.equal(p.attackIntent.targetId,first.id);
 stepFor(w,20);
 assert.ok(first.hp<1000,'the chosen enemy is hit');
 assert.equal(second.hp,1000,'the enemy further along is left alone');
 assert.equal(w.events.find(e=>e.kind==='shot'&&e.sourceId===tower.id).targetId,first.id);
});

test('without an order the occupant shoots the enemy furthest along; the order ends when its target dies or the hero leaves',async()=>{
 const w=await tdWorld(),p=w.players[0];startAssault(w);
 const {route,first,second}=twoEnemies(w);
 const cell=cellNearStart(w,route,1,3),tower=addWatchtower(w,p,cell);sitIn(w,p,tower);
 stepFor(w,20);
 assert.equal(first.hp,1000);assert.ok(second.hp<1000);
 assert.equal(applyPlayerCommand(w,p,{type:'attack-enemy',enemyId:first.id},'task_wt_t1',undefined,config).ok,true);
 first.hp=0;w.enemies=w.enemies.filter(e=>e!==first);
 assert.equal(stepWatchtowers(w,config,{}),true);
 assert.equal(p.attackIntent,undefined,'a dead target clears the order');
 assert.equal(applyPlayerCommand(w,p,{type:'attack-enemy',enemyId:second.id},'task_wt_t2',undefined,config).ok,true);
 delete tower.occupantId;
 stepWatchtowers(w,config,{});
 assert.equal(p.attackIntent,undefined,'leaving the tower clears the order');
});

test('attack orders in the TD assault need a hero inside a watchtower',async()=>{
 const w=await tdWorld(),p=w.players[0];startAssault(w);
 const {route,first}=twoEnemies(w);
 const refused=applyPlayerCommand(w,p,{type:'attack-enemy',enemyId:first.id},'task_wt_out',undefined,config);
 assert.equal(refused.ok,false);assert.equal(refused.code,'WRONG_PHASE');
 const tower=addWatchtower(w,p,cellNearStart(w,route,1,3));sitIn(w,p,tower);
 assert.equal(applyPlayerCommand(w,p,{type:'attack-enemy',enemyId:'enemy_missing'},'task_wt_none',undefined,config).code,'NO_TARGET');
 assert.equal(p.attackIntent,undefined);
});
