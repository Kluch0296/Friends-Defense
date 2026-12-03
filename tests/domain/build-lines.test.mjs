// run28: line builds (`!башня огонь Р10-Р13`, `!укрепление баррикада К2-К24`), the order's stepping and stop rules, auto-equip on buy, and the x4 build durations.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {moduleAt} from '../helpers.mjs';
import {tdHarness,td} from '../td-settlement-helpers.mjs';
import {arriving} from '../structure-work-helpers.mjs';
const {gameplayDomains,lineCells}=await moduleAt('src/application/gameplay.ts');
const {parseRussianCommand}=await moduleAt('src/adapters/command-parser.ts');
const {parseCoordinate}=await moduleAt('src/shared/coordinates.ts');
const {campMapFor,findPath}=await moduleAt('src/domain/map.ts');
const {fortPlacementError}=await moduleAt('src/domain/home-defense.ts');
const {loadGameConfig}=await moduleAt('src/domain/config.ts');
const {frameWorld}=await moduleAt('tests/frame-world.mjs');
const {stepFiniteTasks}=await moduleAt('src/domain/tasks.ts');
const {stepMovement}=await moduleAt('src/domain/movement.ts');
const config=loadGameConfig(JSON.parse(readFileSync('config/game.json','utf8')));
const domains=gameplayDomains();
const STEP=config.clock.fixedStepMs;
const intents={custodyInserts:[]};
const handlers={fortify:(w,p,t)=>domains.task(w,p,t,intents,config),build:(w,p,t)=>domains.task(w,p,t,intents,config),repair:(w,p,t)=>domains.task(w,p,t,intents,config)};

// The same hero-defense town as home-city-repair.test.mjs: the original 36×26 home layout, the heroes given, no enemies.
function townWorld(players){
 const map=campMapFor('map_home_lines',36,26);
 const w=frameWorld({stateVersion:1,gameMs:0,lastObservedWallMs:1000,speed:1,testMode:true,runId:'run_lines',waveId:'wave_lines',phaseId:'phase_lines',map,items:[],starterGrants:[],players},config);
 w.phase='hero-defense';w.phaseId='phase_lines';w.phaseStartedGameMs=0;w.phaseDueGameMs=null;
 w.map=structuredClone(w.homeMap);w.map.kind='outpost';
 w.enemies=[];w.leaks=[];w.forts=[];w.counters={};w.gameMs=0;
 return w;
}
const hero=(id,cell,resources={coins:1000,ore:1000,medkits:1000})=>({id,name:id,level:1,xp:0,skills:{shooting:0,endurance:0,medicine:0},hp:100,maxHp:100,role:'defense',resources:{...resources},joined:true,deployed:true,manualPassive:false,lastEngagementWallMs:1000,position:{x:cell.x+.5,y:cell.y+.5},anchor:{...cell},defenseAnchor:{...cell},motionEpoch:0,task:null});
// One fixed step in the engine's order: the campWork domain (build orders, camp work), movement, finite tasks.
function tick(w){w.gameMs+=STEP;domains.campWork(w,config);stepMovement(w,STEP);stepFiniteTasks(w,handlers,true);}
// cf7ba15: a hero walks to the structure first. A test about the build timer itself stands the hero on the target cell, where the work starts at once.
const standOn=(p,cell)=>{p.position={x:cell.x+.5,y:cell.y+.5};};
// Runs until the predicate holds; returns the tick count, and fails at the limit.
function runUntil(w,done,limit=6000){for(let i=0;i<limit;i++){if(done())return i;tick(w);}assert.fail('limit reached');}
// The first row run of n free fort cells that the hero at origin can reach.
function freeRun(w,n,origin){
 for(let y=0;y<w.map.height;y++)for(let x=0;x+n<=w.map.width;x++){
  const cells=Array.from({length:n},(_,i)=>({x:x+i,y}));
  if(cells.every(c=>!(c.x===origin.x&&c.y===origin.y)&&!fortPlacementError(w,c)&&findPath(w.map,origin,c)!==null))return cells;
 }
 assert.fail('no free run of cells');
}
const hasFortAt=(w,c)=>w.forts.some(f=>f.cell.x===c.x&&f.cell.y===c.y);

test('the parser reads a line for башня and укрепление, and keeps a single cell as before', ()=>{
 const tower=parseRussianCommand('!башня огонь р10-р13',36,26);
 assert.equal(tower.type,'build-tower');assert.equal(tower.kind,'fire');
 assert.deepEqual(tower.cell,parseCoordinate('Р10',36,26));assert.deepEqual(tower.toCell,parseCoordinate('Р13',36,26));
 const fort=parseRussianCommand('!укрепление баррикада к24-к2',36,26);
 assert.equal(fort.type,'build-fort');assert.equal(fort.kind,'barricade');
 assert.deepEqual(fort.cell,parseCoordinate('К24',36,26));assert.deepEqual(fort.toCell,parseCoordinate('К2',36,26));
 assert.equal(fort.toCell.y,fort.cell.y-22,'к24-к2 runs one row lower');
 const diagonal=parseRussianCommand('!башня огонь р10-с13',36,26);
 assert.equal(diagonal.code,'INVALID_COMMAND');assert.match(diagonal.message,/по прямой/u);
 const same=parseRussianCommand('!башня огонь р10-р10',36,26);
 assert.equal(same.type,'build-tower');assert.equal('toCell' in same,false,'a line of one cell is the ordinary command');
 const single=parseRussianCommand('!укрепление турель К13',36,26);
 assert.equal('toCell' in single,false);
});

test('lineCells runs inclusive from a to b in both directions', ()=>{
 assert.deepEqual(lineCells({x:2,y:5},{x:4,y:5}),[{x:2,y:5},{x:3,y:5},{x:4,y:5}]);
 assert.deepEqual(lineCells({x:2,y:5},{x:2,y:3}),[{x:2,y:5},{x:2,y:4},{x:2,y:3}]);
 const down=lineCells({x:10,y:23},{x:10,y:1});
 assert.equal(down.length,23);assert.deepEqual(down[0],{x:10,y:23});assert.deepEqual(down[22],{x:10,y:1});
 assert.deepEqual(lineCells({x:7,y:7},{x:7,y:7}),[{x:7,y:7}]);
});

test('a fort line of three cells builds them one after another, then the order is gone and the cost is paid three times', ()=>{
 const w=townWorld([hero('p_a',{x:4,y:12})]),me=()=>w.players[0];
 const cells=freeRun(w,3,{x:4,y:12});
 const cost=config.catalogs.forts.find(f=>f.kind==='barricade').cost;
 const coinsBefore=me().resources.coins,oreBefore=me().resources.ore;
 const r=domains.player['build-fort'](w,me(),{type:'build-fort',kind:'barricade',cell:cells[0],toCell:cells[2]},'task_cmd',intents,config);
 assert.equal(r.ok,true,JSON.stringify(r));assert.equal(r.code,'TASK_STARTED');
 assert.equal((me().task.work??me().task).kind,'fortify','the hero walks to the first cell, then builds');
 assert.equal(me().buildOrder.cells.length,2,'the started cell is not in the order');
 assert.equal(me().buildOrder.total,3);
 assert.match(r.message,/Ряд строительства: Баррикада/u);
 runUntil(w,()=>me().buildOrder===undefined&&me().task===null&&w.forts.length===3);
 assert.ok(cells.every(c=>hasFortAt(w,c)),'a fort stands on every cell of the line');
 assert.equal(coinsBefore-me().resources.coins,3*cost.coins);
 assert.equal(oreBefore-me().resources.ore,3*cost.ore);
});

test('a far fort starts as a walk that carries the work; the build timer starts on arrival (cf7ba15)', ()=>{
 const origin={x:4,y:12},w=townWorld([hero('p_a',origin)]),p=w.players[0],[cell]=freeRun(w,1,origin);
 const r=domains.player['build-fort'](w,p,{type:'build-fort',kind:'barricade',cell},'task_walk',intents,config);
 assert.equal(r.ok,true,r.message);
 assert.equal(p.task.kind,'move','the hero walks first');assert.equal(p.task.work.kind,'fortify','the walk carries the fort');
 const duration=p.task.work.dueGameMs-p.task.work.startedGameMs;
 runUntil(w,()=>p.task?.kind==='fortify');
 assert.equal(p.task.dueGameMs-p.task.startedGameMs,duration,'the build timer is the full build time, counted from arrival');
 assert.ok(w.gameMs>0,'the walk took game time');
 assert.equal(w.forts.length,0,'nothing is built before the timer ends');
});

test('the fort order stops when coins run out: two barricades stand, the order is deleted', ()=>{
 const w=townWorld([hero('p_a',{x:4,y:12},{coins:2*50,ore:1000,medkits:0})]),me=()=>w.players[0];
 const cells=freeRun(w,3,{x:4,y:12});
 const r=domains.player['build-fort'](w,me(),{type:'build-fort',kind:'barricade',cell:cells[0],toCell:cells[2]},'task_cmd',intents,config);
 assert.equal(r.ok,true,JSON.stringify(r));
 runUntil(w,()=>me().buildOrder===undefined&&me().task===null);
 assert.equal(w.forts.length,2);
 assert.ok(hasFortAt(w,cells[0])&&hasFortAt(w,cells[1]));assert.equal(hasFortAt(w,cells[2]),false);
 assert.equal(me().resources.coins,0);
});

test('buying a weapon equips it and returns the old one to the inventory; buying armor equips armor', ()=>{
 const w=townWorld([hero('p_a',{x:4,y:12},{coins:2000,ore:30,medkits:0})]),me=()=>w.players[0];
 standOn(me(),w.map.stations.find(station=>station.kind==='shop').cell);
 me().skills.shooting=7;
 const first=domains.player.buy(w,me(),{type:'buy',catalogId:'pistol'},'task_b1',intents,config);
 assert.equal(first.ok,true,JSON.stringify(first));
 const pistol=w.items.find(i=>i.id===first.data.itemId);
 assert.deepEqual(pistol.location,{kind:'equipped',playerId:'p_a',slot:'weapon'});
 assert.match(first.message,/Экипировано сразу\./u);
 const second=domains.player.buy(w,me(),{type:'buy',catalogId:'rifle'},'task_b2',intents,config);
 assert.equal(second.ok,true,JSON.stringify(second));
 const rifle=w.items.find(i=>i.id===second.data.itemId);
 assert.deepEqual(rifle.location,{kind:'equipped',playerId:'p_a',slot:'weapon'});
 assert.equal(w.items.find(i=>i.id===pistol.id).location.kind,'inventory','the old weapon goes back to the inventory');
 assert.match(second.message,/Экипировано сразу\. В инвентарь: Пистолет \(ID `/u);
 const armor=domains.player.buy(w,me(),{type:'buy',catalogId:'armor'},'task_b3',intents,config);
 assert.equal(armor.ok,true,JSON.stringify(armor));
 assert.deepEqual(w.items.find(i=>i.id===armor.data.itemId).location,{kind:'equipped',playerId:'p_a',slot:'armor'});
});

test('forts use the builder discount and speed bonus in both home phases',()=>{
 const origin={x:4,y:12},nominal=config.catalogs.forts.find(f=>f.kind==='sentry');
 for(const [rank,price] of [[4,80],[5,76],[10,72],[15,68],[20,64]]){
  const w=townWorld([hero('p_a',origin)]),p=w.players[0],cell=freeRun(w,1,origin)[0];
  p.skills.construction=rank;
  const command={type:'build-fort',kind:'sentry',cell};
  assert.equal(domains.player['build-fort'](w,p,command,'task_fort',intents,config).ok,true);
  const task=p.task.work??p.task;
  assert.equal(task.escrow.coins,price);
  assert.equal(task.dueGameMs-task.startedGameMs,Math.max(STEP,Math.ceil(nominal.durationGameMs*Math.max(20,100-4*rank)/(STEP*100))*STEP));
 }
 const w=townWorld([hero('p_a',origin)]),p=w.players[0],cell=freeRun(w,1,origin)[0];
 w.phase='preparation';w.map.kind='camp';
 p.skills.construction=20;
 assert.equal(domains.player['build-fort'](w,p,{type:'build-fort',kind:'sentry',cell},'task_fort',intents,config).ok,true);
 const task=p.task.work??p.task;
 assert.deepEqual(task.escrow,{coins:64,ore:4,medkits:0});
 assert.equal(task.dueGameMs-task.startedGameMs,8000);
});

test('the shipped config builds take 8 s of game time for towers and 40 s for forts', ()=>{
 assert.ok(config.catalogs.towers.length>0);
 for(const t of config.catalogs.towers)assert.equal(t.buildDurationGameMs,8000,t.kind);
 for(const f of config.catalogs.forts)assert.equal(f.durationGameMs,40000,f.kind);
 assert.equal(config.catalogs.actions.find(a=>a.commandType==='build-tower').durationGameMs,8000);
 assert.equal(config.catalogs.actions.find(a=>a.commandType==='build-fort').durationGameMs,40000);
 assert.equal(config.catalogs.actions.find(a=>a.commandType==='upgrade-tower').durationGameMs,2000);
 for(const phase of ['preparation','hero-defense'])for(const {kind} of config.catalogs.forts){
  const origin={x:4,y:12},w=townWorld([hero('p_a',origin)]),p=w.players[0];
  w.phase=phase;
  if(phase==='preparation')w.map.kind='camp';
  const [cell]=freeRun(w,1,origin);standOn(p,cell);
  const started=domains.player['build-fort'](w,p,{type:'build-fort',kind,cell},'task_build',intents,config);
  assert.equal(started.ok,true,started.message);
  assert.equal(p.task.dueGameMs-w.gameMs,40000,phase+' '+kind);
  w.gameMs=40000-STEP;
  stepFiniteTasks(w,handlers,true);
  assert.equal(w.forts.length,0);
  w.gameMs=40000;
  stepFiniteTasks(w,handlers,true);
  assert.equal(w.forts[0].kind,kind);
 }
});

// Mass build («Массовая постройка»): an arbitrary cells list, walked in the given order, not a straight line.
const {validatePlayerCommand}=await moduleAt('src/shared/validation.ts');
const {validateWorld}=await moduleAt('src/domain/state.ts');
// The first free cell outside one row that the hero at origin can reach.
function freeCellOutside(w,origin,row){
 for(let y=0;y<w.map.height;y++){if(y===row)continue;for(let x=0;x<w.map.width;x++){const c={x,y};if(!(c.x===origin.x&&c.y===origin.y)&&!fortPlacementError(w,c)&&findPath(w.map,origin,c)!==null)return c;}}
 assert.fail('no free cell outside the row');
}
test('a mass list of arbitrary cells builds them in the given order, the first one now and the rest queued', ()=>{
 const origin={x:4,y:12},w=townWorld([hero('p_a',origin)]),me=()=>w.players[0];
 const run=freeRun(w,3,origin),b=freeCellOutside(w,origin,run[0].y);
 const cells=[run[0],run[2],b];
 const r=domains.player['build-fort'](w,me(),{type:'build-fort',kind:'barricade',cell:run[0],cells},'task_mass',intents,config);
 assert.equal(r.ok,true,JSON.stringify(r));assert.equal(r.code,'TASK_STARTED');
 assert.match(r.message,/Пачка строительства: Баррикада, клеток 3\. Сейчас: /u);
 assert.deepEqual(me().buildOrder.cells,[run[2],b],'the started cell is not in the order; the rest keep the given order');
 assert.equal(me().buildOrder.total,3);
 runUntil(w,()=>me().buildOrder===undefined&&me().task===null&&w.forts.length===3);
 assert.ok(cells.every(c=>hasFortAt(w,c)),'a fort stands on every cell of the list');
});
test('a cell in the middle of a mass list that already holds a fort is skipped and the rest still build', ()=>{
 const origin={x:4,y:12},w=townWorld([hero('p_a',origin)]),me=()=>w.players[0];
 const run=freeRun(w,3,origin),bad=freeCellOutside(w,origin,run[0].y);
 w.forts.push({id:'fort_existing',mapId:w.map.id,cell:{...bad},hp:10,maxHp:10,ownerId:'p_a',kind:'barricade',level:1,damage:0,rangeCells:0,intervalGameMs:1000});
 const r=domains.player['build-fort'](w,me(),{type:'build-fort',kind:'barricade',cell:run[0],cells:[run[0],bad,run[2]]},'task_mass2',intents,config);
 assert.equal(r.ok,true,JSON.stringify(r));
 runUntil(w,()=>me().buildOrder===undefined&&me().task===null);
 assert.ok(hasFortAt(w,run[0])&&hasFortAt(w,run[2]),'the two free cells get forts');
 assert.equal(w.forts.length,3,'the occupied cell keeps only its old fort');
});
test('a cell where no fort may stand (INVALID_TARGET) is skipped, not the end of the order', ()=>{
 const origin={x:4,y:12},w=townWorld([hero('p_a',origin)]),me=()=>w.players[0];
 const run=freeRun(w,3,origin);
 let invalid=null;for(let y=0;y<w.map.height&&!invalid;y++)for(let x=0;x<w.map.width&&!invalid;x++)if(fortPlacementError(w,{x,y})==='INVALID_TARGET')invalid={x,y};
 assert.ok(invalid,'the town has a cell that cannot take a fort');
 const r=domains.player['build-fort'](w,me(),{type:'build-fort',kind:'barricade',cell:run[0],cells:[run[0],invalid,run[2]]},'task_mass3',intents,config);
 assert.equal(r.ok,true,JSON.stringify(r));
 runUntil(w,()=>me().buildOrder===undefined&&me().task===null);
 assert.ok(hasFortAt(w,run[0])&&hasFortAt(w,run[2]),'the cell after the invalid one still gets its fort');
 assert.equal(hasFortAt(w,invalid),false);
});
test('a mass list is valid only with 2 to 64 distinct cells, the first equal to cell, and no toCell', ()=>{
 const c=(x,y)=>({x,y});
 const ok={type:'build-fort',kind:'barricade',cell:c(1,2),cells:[c(1,2),c(3,4)]};
 assert.equal(validatePlayerCommand(ok),true);
 assert.equal(validatePlayerCommand({type:'build-tower',kind:'frost',cell:c(1,2),cells:[c(1,2),c(3,4),c(5,6)]}),true);
 assert.equal(validatePlayerCommand({...ok,cells:[c(1,2),c(1,2)]}),false,'duplicate cells');
 assert.equal(validatePlayerCommand({...ok,cells:Array.from({length:65},(_,i)=>c(i,0))}),false,'65 cells');
 assert.equal(validatePlayerCommand({...ok,cells:Array.from({length:64},(_,i)=>c(i,0))}),false,'first cell is not cell');
 assert.equal(validatePlayerCommand({...ok,cell:c(0,0),cells:Array.from({length:64},(_,i)=>c(i,0))}),true,'64 cells are the limit');
 assert.equal(validatePlayerCommand({...ok,cells:[c(1,2)]}),false,'one cell in the list');
 assert.equal(validatePlayerCommand({...ok,toCell:c(1,4)}),false,'cells with toCell');
 assert.equal(validatePlayerCommand({...ok,cells:[c(3,4),c(1,2)]}),false,'cells[0] differs from cell');
 assert.equal(validatePlayerCommand({...ok,cells:[c(1,2),c(70,2)]}),false,'a cell off the map');
});

// Tower packs (upgrade-tower with cells): a TD baseline with one hero on the entry cell and `count` finished machine-gun towers.
async function towerTown(count){
 const f=await tdHarness({players:1,enemies:1}),w=structuredClone(f.baseline),p=w.players[0];
 const entry=w.map.entryCells[0];
 p.deployed=true;p.deployedMapId=w.map.id;p.position={x:entry.x+.5,y:entry.y+.5};p.anchor={...entry};
 p.resources={coins:100000,ore:10000,medkits:10000};
 const onRoute=c=>w.map.routes.some(r=>r.cells.some(x=>x.x===c.x&&x.y===c.y));
 const cells=w.map.buildable.filter(c=>!onRoute(c)).slice(0,count);
 assert.equal(cells.length,count,'the TD map has room for the towers');
 const handlers={build:(world,player,task)=>td.completeTDTowerTask(world,player,task,f.config),upgrade:(world,player,task)=>td.completeTDTowerTask(world,player,task,f.config)};
 cells.forEach((cell,i)=>{
  const r=arriving(td.tdPlayerCommand)(w,p,{type:'build-tower',kind:'machinegun',cell},'setup_build_'+i,f.config);
  assert.equal(r.ok,true,r.message);
  w.gameMs=p.task.dueGameMs;stepFiniteTasks(w,handlers);
  assert.equal(p.task,null);
 });
 return {f,w,p,cells,handlers};
}
// One fixed step of the TD town: the build orders, the hero's walk, the finite tasks (towers finish through completeTDTowerTask).
function towerTick(t){t.w.gameMs+=t.f.config.clock.fixedStepMs;domains.campWork(t.w,t.f.config);stepMovement(t.w,t.f.config.clock.fixedStepMs);stepFiniteTasks(t.w,t.handlers,true);}
function runPack(t,limit=6000){for(let i=0;t.p.buildOrder||t.p.task;i++){assert.ok(i<limit,'the pack did not finish');towerTick(t);}}
const levelAt=(w,c)=>w.towers.find(t=>t.cell.x===c.x&&t.cell.y===c.y).level;

test('a tower pack starts the first upgrade, walks the rest in order, and every listed tower reaches level 2',async()=>{
 const t=await towerTown(3);
 try{
  const {w,p,cells,f}=t;
  const r=domains.player['upgrade-tower'](w,p,{type:'upgrade-tower',cell:cells[0],cells},'task_pack',intents,f.config);
  assert.equal(r.ok,true,r.message);
  assert.equal(p.buildOrder.command,'upgrade-tower');assert.equal('kind' in p.buildOrder,false,'a pack order has no kind');
  assert.equal(p.buildOrder.cells.length,2,'the started tower is not in the order');assert.equal(p.buildOrder.total,3);
  validateWorld(w,f.config);
  runPack(t);
  assert.deepEqual(cells.map(c=>levelAt(w,c)),[2,2,2]);
  assert.equal(p.buildOrder,undefined,'the order is gone when the list is done');
 }finally{await t.f.close();}
});

test('a max-level tower at the head of a pack is skipped, and the pack upgrades the rest',async()=>{
 const t=await towerTown(3);
 try{
  const {w,p,cells,f}=t,top=f.config.catalogs.towers.find(x=>x.kind==='machinegun').maxLevel;
  const [a,b,c]=cells;
  w.towers.find(x=>x.cell.x===a.x&&x.cell.y===a.y).level=top;
  const list=[a,b,c];
  const r=domains.player['upgrade-tower'](w,p,{type:'upgrade-tower',cell:a,cells:list},'task_pack_max',intents,f.config);
  assert.equal(r.ok,true,r.message);
  assert.match(r.message,/Пропущено: /u);
  runPack(t);
  assert.deepEqual([levelAt(w,a),levelAt(w,b),levelAt(w,c)],[top,2,2]);
 }finally{await t.f.close();}
});

test('a pack ends when the next upgrade cannot be paid: the first tower is up, the second stays, and the order is deleted',async()=>{
 const t=await towerTown(3);
 try{
  const {w,p,cells,f}=t,cost=f.config.catalogs.towers.find(x=>x.kind==='machinegun').levels[0].upgradeCost;
  p.resources={coins:cost.coins,ore:cost.ore,medkits:cost.medkits};
  const r=domains.player['upgrade-tower'](w,p,{type:'upgrade-tower',cell:cells[0],cells},'task_pack_poor',intents,f.config);
  assert.equal(r.ok,true,r.message);
  runPack(t);
  assert.deepEqual(cells.map(c=>levelAt(w,c)),[2,1,1]);
  assert.equal(p.buildOrder,undefined);
 }finally{await t.f.close();}
});

test('a pack whose towers cannot take an upgrade is refused with NO_TOWER and leaves no order',async()=>{
 const t=await towerTown(2);
 try{
  const {w,p,cells,f}=t,top=f.config.catalogs.towers.find(x=>x.kind==='machinegun').maxLevel;
  for(const c of cells)w.towers.find(x=>x.cell.x===c.x&&x.cell.y===c.y).level=top;
  const r=domains.player['upgrade-tower'](w,p,{type:'upgrade-tower',cell:cells[0],cells},'task_pack_none',intents,f.config);
  assert.equal(r.ok,false);assert.equal(r.code,'NO_TOWER');
  assert.equal(p.buildOrder,undefined);assert.equal(p.task,null);
 }finally{await t.f.close();}
});

test('upgrade-tower takes a cells list that starts at cell, and refuses a list without cell, duplicates or a queued immediate command',()=>{
 const c=(x,y)=>({x,y});
 assert.equal(validatePlayerCommand({type:'upgrade-tower',cell:c(3,3),cells:[c(3,3),c(4,3)]},36,26),true);
 assert.equal(validatePlayerCommand({type:'upgrade-tower',cell:c(3,3),cells:[c(3,3),c(4,3)],queued:true},36,26),true);
 assert.equal(validatePlayerCommand({type:'upgrade-tower',cells:[c(3,3),c(4,3)]},36,26),false,'cells without cell');
 assert.equal(validatePlayerCommand({type:'upgrade-tower',cell:c(3,3),cells:[c(3,3),c(3,3)]},36,26),false,'duplicate cells');
 assert.equal(validatePlayerCommand({type:'cancel',queued:true},36,26),false,'cancel is never queued');
});
