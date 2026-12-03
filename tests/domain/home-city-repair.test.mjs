// run25 H3: the repair chain (`!ремонт стена`), station spots and the engine's cancel of a repair order.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {moduleAt} from '../helpers.mjs';
const {adminFixture}=await moduleAt('tests/admin-helpers.mjs');
const {gameplayDomains}=await moduleAt('tests/foundation-exports.ts');
const {parseRussianCommand}=await moduleAt('src/adapters/command-parser.ts');
const {campMapFor,generateCamp,isWalkable,STRUCTURE_WORK_RANGE}=await moduleAt('src/domain/map.ts');
const {loadGameConfig}=await moduleAt('src/domain/config.ts');
const {frameWorld}=await moduleAt('tests/frame-world.mjs');
const {stepMovement}=await moduleAt('src/domain/movement.ts');
const {stepFiniteTasks}=await moduleAt('src/domain/tasks.ts');
const {checkPlayerTask}=await moduleAt('src/domain/state.ts');
const {planStationTask}=await moduleAt('src/domain/camp.ts');
const config=loadGameConfig(JSON.parse(readFileSync('config/game.json','utf8')));
const domains=gameplayDomains();
const STEP=config.clock.fixedStepMs;
const WALL=config.combat.wallHp,COST=config.tasks.repairCost;
const intents={custodyInserts:[]};
const handlers={repair:(w,p,t)=>domains.task(w,p,t,intents,config)};

// Repair fixtures with exact distances use the original town.
function townWorld(players,map=campMapFor('map_home_repair',36,26)){
 const w=frameWorld({stateVersion:1,gameMs:0,lastObservedWallMs:1000,speed:1,testMode:true,runId:'run_repair',waveId:'wave_repair',phaseId:'phase_repair',map,items:[],starterGrants:[],players},config);
 w.phase='hero-defense';w.phaseId='phase_repair';w.phaseStartedGameMs=0;w.phaseDueGameMs=null;
 w.map=structuredClone(w.homeMap);w.map.kind='outpost';
 w.enemies=[];w.leaks=[];w.forts=[];w.counters={};w.gameMs=0;
 return w;
}
const hero=(id,cell,resources={coins:1000,ore:1000,medkits:1000})=>({id,name:id,level:1,xp:0,skills:{shooting:0,endurance:0,medicine:0},hp:100,maxHp:100,role:'defense',resources:{...resources},joined:true,deployed:true,manualPassive:false,lastEngagementWallMs:1000,position:{x:cell.x+.5,y:cell.y+.5},anchor:{...cell},defenseAnchor:{...cell},motionEpoch:0,task:null});
const segment=(w,y)=>w.walls.find(s=>s.cell.y===y);
// One fixed step in the engine's order: the campWork domain (repair orders, camp work), movement, finite tasks.
function tick(w){w.gameMs+=STEP;domains.campWork(w,config);stepMovement(w,STEP);stepFiniteTasks(w,handlers,true);}
// Runs until the predicate holds; returns the tick count, and fails at the limit.
function runUntil(w,done,limit=4000){for(let i=0;i<limit;i++){if(done())return i;tick(w);}assert.fail('limit reached');}

test('one !ремонт стена repairs three far segments nearest first, the hero walks between them, the anchors stay put', ()=>{
 const w=townWorld([hero('p_a',{x:4,y:12})]),me=()=>w.players[0];
 // Damaged by one repair cycle each: y=11 is nearest, then y=3 (north), then y=23 (south). Walking distances from the entry are 6, 14 and 16.
 for(const y of [11,3,23])segment(w,y).hp=segment(w,y).maxHp-1;
 const r=domains.player.repair(w,me(),{type:'repair',target:'wall'},'task_cmd',intents,config);
 assert.equal(r.ok,true,JSON.stringify(r));
 assert.ok(r.message.startsWith('Ремонт стен: начинаю с Й12 (HP '+(WALL-1)+'/'+WALL+').'),r.message);
 assert.ok(me().repairOrder,'the order is set');
 const order=[];let walked=false;
 runUntil(w,()=>{for(const s of w.walls)if([11,3,23].includes(s.cell.y)&&s.hp===s.maxHp&&!order.includes(s.cell.y)){order.push(s.cell.y);assert.ok(Math.hypot(me().position.x-(s.cell.x+.5),me().position.y-(s.cell.y+.5))<=STRUCTURE_WORK_RANGE+1e-9,'the hero stands in range of the segment it repaired');}walked=walked||me().task?.kind==='move';return order.length===3&&me().repairOrder===undefined;});
 assert.deepEqual(order,[11,3,23]);
 assert.ok(walked,'the hero walked between the segments');
 assert.deepEqual(me().anchor,{x:4,y:12},'a repair walk does not move the anchor');
 assert.deepEqual(me().defenseAnchor,{x:4,y:12},'a repair walk does not move the defense anchor');
 assert.equal(me().task,null);
 assert.ok(w.walls.every(s=>s.hp===s.maxHp));
});

for(const [phase,cycleWork] of [['preparation',40000],['hero-defense',8000]]){
 test('wall repair credits '+cycleWork+' skill work per active cycle in '+phase+' after arrival',()=>{
  const w=townWorld([hero('p_a',{x:4,y:12})]),p=w.players[0],wall=segment(w,11);
  w.phase=phase;
  if(phase==='preparation')w.map=w.homeMap;
  wall.hp=1;
  const initialWork=240000-cycleWork;
  p.skillWork={construction:initialWork};
  assert.equal(domains.player.repair(w,p,{type:'repair',target:'wall'},'task_cmd',intents,config).ok,true);
  assert.equal(p.task.kind,'move');
  runUntil(w,()=>p.task?.kind==='repair');
  assert.equal(p.skillWork.construction,initialWork);
  const firstCycleEnd=p.task.dueGameMs;
  assert.equal(firstCycleEnd-p.task.startedGameMs,5000);
  runUntil(w,()=>p.skills.construction===1);
  assert.equal(w.gameMs,firstCycleEnd);
  assert.equal(p.skillWork.construction,0);
  assert.equal(p.task.kind,'repair');
  assert.equal(p.task.dueGameMs-p.task.startedGameMs,4800);
  assert.deepEqual(p.task.escrow,COST);
 });
}

test('resources for exactly two cycles: the order repairs two segments, stops, and is cleared', ()=>{
 const w=townWorld([hero('p_a',{x:4,y:12},{coins:2*COST.coins,ore:2*COST.ore,medkits:0})]),me=()=>w.players[0];
 for(const y of [11,3,23])segment(w,y).hp=segment(w,y).maxHp-1;
 const r=domains.player.repair(w,me(),{type:'repair',target:'wall'},'task_cmd',intents,config);
 assert.equal(r.ok,true,JSON.stringify(r));
 runUntil(w,()=>me().repairOrder===undefined&&me().task===null);
 assert.equal(segment(w,11).hp,WALL);assert.equal(segment(w,3).hp,WALL);assert.equal(segment(w,23).hp,WALL-1,'the third segment is left damaged');
 assert.equal(me().resources.coins,0);assert.equal(me().resources.ore,0);
});

test('a repair order that cannot pay for one cycle is refused without changing the hero', ()=>{
 const w=townWorld([hero('p_a',{x:4,y:12},{coins:COST.coins-1,ore:COST.ore,medkits:0})]),me=()=>w.players[0];
 segment(w,11).hp=399;
 const before=structuredClone(me());
 const r=domains.player.repair(w,me(),{type:'repair',target:'wall'},'task_cmd',intents,config);
 assert.equal(r.ok,false);assert.equal(r.code,'INSUFFICIENT_RESOURCES');
 assert.deepEqual(me(),before);
});

test('a full wall column refuses the chain', ()=>{
 const w=townWorld([hero('p_a',{x:4,y:12})]);
 const r=domains.player.repair(w,w.players[0],{type:'repair',target:'wall'},'task_cmd',intents,config);
 assert.equal(r.ok,false);assert.equal(r.code,'FULL_HEALTH');assert.equal(r.message,'Все стены целы. Прежняя задача и ресурсы сохранены.');
});

test('two heroes ordered to train shooting take different range spots', ()=>{
 const map=generateCamp('map_range_wide',config),entry=map.entryCells[0];
 const w=townWorld([hero('p_a',entry),hero('p_b',entry)],map);
 w.phase='preparation';
 const [a,b]=w.players;
 const station=w.map.stations.find(s=>s.kind==='range');
 assert.ok(station.spots.length>=2,'the range station has spots');
 const first=planStationTask(w,a,{type:'train',skill:'shooting'},'task_a',config);
 assert.equal(first.ok,true,JSON.stringify(first));
 a.task=first.task;
 const second=planStationTask(w,b,{type:'train',skill:'shooting'},'task_b',config);
 assert.equal(second.ok,true,JSON.stringify(second));
 const spotOf=plan=>plan.task.targetCell;
 assert.notDeepEqual(spotOf(second),spotOf(first),'the second hero takes another spot');
 assert.ok(station.spots.some(s=>s.x===spotOf(second).x&&s.y===spotOf(second).y));
 assert.ok(station.spots.some(s=>s.x===spotOf(first).x&&s.y===spotOf(first).y));
 assert.ok(isWalkable(w.map,spotOf(second)));
});

test('!отмена ends a repair order through the engine', async()=>{
 const f=await adminFixture();
 try{
  const success=async(op,id)=>{const r=await f.command(op,id);assert.equal(r.ok,true,JSON.stringify(r));return r;};
  await success({type:'admin-time',paused:true},'admin:pause');
  await success({type:'admin-phase',action:'hero'},'admin:hero');
  await success({type:'admin-hull-health',target:'wall',hp:config.combat.wallHp-1},'admin:walls');
  f.elapseWall(300);
  const say=text=>f.engine.dispatch({kind:'simulator',actorId:'sim:admin-hero-0',commandId:'sim:'+text,receivedWallMs:f.engine.publicSnapshot().serverWallMs},parseRussianCommand(text,36,26));
  const me=()=>f.store.load().checkpoint.world.players[0];
  const repair=await say('!ремонт стена');
  assert.equal(repair.ok,true,JSON.stringify(repair));
  assert.ok(me().repairOrder,'the order is set');
  const cancel=await say('!отмена');
  assert.equal(cancel.ok,true,JSON.stringify(cancel));
  assert.equal(me().repairOrder,undefined,'the cancel clears the order');
 }finally{await f.close();}
});

test('a hero on !ремонт стена keeps repairing with the full engine step: no role move pulls it back to the anchor (run25 R1)', ()=>{
 const w=townWorld([hero('p_a',{x:4,y:12})]),me=()=>w.players[0];
 // A stray enemy off the map keeps the phase alive (no victory with no enemies) and never acts; it cannot shoot or move.
 w.enemies=[{id:'enemy_stray',kind:'runner',position:{x:-10,y:-10},hp:10,maxHp:10,routeId:null,damage:1,speedCellsPerGameSecond:1,attackIntervalGameMs:1000,attackRangeCells:0,resistances:[],routeProgress:null,targetId:null,effects:[]}];
 for(const y of [3,23])segment(w,y).hp=segment(w,y).maxHp-1;
 const coins=me().resources.coins;
 const r=domains.player.repair(w,me(),{type:'repair',target:'wall'},'task_cmd',intents,config);
 assert.equal(r.ok,true,JSON.stringify(r));
 // The engine order: campWork, movement, finite tasks, then combat, where the hero-defence step plans role moves.
 const fullTick=()=>{tick(w);domains.combat(w,intents,config);};
 for(let i=0;segment(w,3).hp<segment(w,3).maxHp||segment(w,23).hp<segment(w,23).maxHp;i++){
  assert.ok(i<4000,'the chain stalls');
  fullTick();
  assert.ok(!(me().task?.kind==='move'&&me().task.id.startsWith('role_')),'no role move pulls the hero off the repair chain');
 }
 assert.equal(segment(w,3).hp,segment(w,3).maxHp);assert.equal(segment(w,23).hp,segment(w,23).maxHp);
 assert.ok(me().resources.coins<coins,'the repairs are paid');
 assert.deepEqual(me().anchor,{x:4,y:12});
});

test('general repair walks to the core, wall rubble and a damaged surviving fort with paid cycles',()=>{
 const w=townWorld([hero('p_a',{x:4,y:12})]),me=w.players[0];
 const wall=segment(w,11),core=w.core,fortDefinition=config.catalogs.forts.find(f=>f.kind==='barricade');
 const fortCell=w.map.walkable.find(c=>c.x===4&&c.y===13)??{x:4,y:12};
 const fort={id:'fort_repair_fixture',mapId:w.map.id,cell:fortCell,hp:fortDefinition.maxHp-21,maxHp:fortDefinition.maxHp,
  ownerId:me.id,kind:'barricade',level:1,damage:null,rangeCells:null,intervalGameMs:null};
 w.forts.push(fort);wall.hp=0;core.hp-=1;
 const start=domains.player.repair(w,me,parseRussianCommand('!ремонт'),'task_whole_town',intents,config);
 assert.equal(start.ok,true,start.message);assert.equal(me.repairOrder.target,'all');
 runUntil(w,()=>{
  checkPlayerTask(w,me,()=>assert.fail('the repair task must be valid at any save point'));
  return !me.repairOrder&&me.task===null;
 },30000);
 assert.deepEqual([fort.hp,wall.hp,core.hp],[fort.maxHp,wall.maxHp,core.maxHp]);
 const cycles=Math.ceil(wall.maxHp/config.tasks.repairHp.battle)+2;
 assert.equal(me.resources.coins,1000-cycles*config.tasks.repairCost.coins);
 assert.equal(me.resources.ore,1000-cycles*config.tasks.repairCost.ore);
 assert.deepEqual(me.defenseAnchor,{x:4,y:12});
});

test('each structure restores the same fixed HP per repair cycle in preparation and battle',()=>{
 for(const [phase,unit] of [['preparation',188],['hero-defense',38]])for(const kind of ['barricade','sentry','wall','core']){
  const w=townWorld([hero('p_a',{x:4,y:12})]),p=w.players[0],label=phase+' '+kind;
  w.phase=phase;
  if(phase==='preparation')w.map.kind='camp';
  const def=config.catalogs.forts.find(f=>f.kind===kind);
  const target=def
   ?{...def,id:'fort_low_hp',mapId:w.map.id,cell:{x:4,y:13},ownerId:p.id,level:1}
   :kind==='wall'?segment(w,11):w.core;
  if(def)w.forts.push(target);
  const startHp=kind==='wall'?0:1,cycles=Math.ceil((target.maxHp-startHp)/unit);
  target.hp=startHp;
  // cf7ba15: repair starts after the hero reaches the structure; this test is about the cycle timer, so the hero stands on the target.
  p.position={x:target.cell.x+.5,y:target.cell.y+.5};
  const started=domains.player.repair(w,p,{type:'repair',target:kind==='core'?'core':target.cell},'task_repair',intents,config);
  assert.equal(started.ok,true,label+' '+started.message);
  for(let cycle=1;cycle<=cycles;cycle++){
   const due=cycle*5000;
   assert.equal(p.task.dueGameMs,due,label);
   w.gameMs=due-STEP;
   stepFiniteTasks(w,handlers,true);
   assert.equal(target.hp,startHp+(cycle-1)*unit,label);
   w.gameMs=due;
   stepFiniteTasks(w,handlers,true);
   assert.equal(target.hp,Math.min(target.maxHp,startHp+cycle*unit),label);
  }
  assert.equal(p.task,null,label);
  assert.equal(p.resources.coins,1000-cycles*COST.coins,label);
 }
});

test('repair by cell can repair only the chosen wall without starting an order',()=>{
 const w=townWorld([hero('p_a',{x:4,y:12})]),me=w.players[0],first=segment(w,11),second=segment(w,12);
 first.hp=first.maxHp-21;second.hp=second.maxHp-1;
 const start=domains.player.repair(w,me,{type:'repair',target:first.cell},'task_exact_wall',intents,config);
 assert.equal(start.ok,true,start.message);
 runUntil(w,()=>me.task===null);
 assert.equal(first.hp,first.maxHp);assert.equal(second.hp,second.maxHp-1);
 assert.equal(me.repairOrder,undefined);
});
