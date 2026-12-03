import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {moduleAt} from '../helpers.mjs';

const {loadGameConfig}=await moduleAt('src/domain/config.ts');
const {generateCamp,generateCampV1,validateMap,reachable,isWalkable,mapFingerprint,marketEntranceCells,rectCells}=await moduleAt('src/domain/map.ts');
const {findHeroPath}=await moduleAt('src/domain/hero-path.ts');
const {isWallGate}=await moduleAt('src/shared/home-walls.ts');
const {createWalls,createCore,coreCellOf,wallNearCore,fortPlacementError}=await moduleAt('src/domain/home-defense.ts');
const {restoreWorld,restoreWorldInfo,validateWorld,convertLegacyWorld}=await moduleAt('src/domain/state.ts');

const raw=JSON.parse(readFileSync('config/game.json','utf8'));
const config=loadGameConfig(raw);
const sized=(width,height)=>loadGameConfig({...raw,maps:{...raw.maps,width,height,home:{width,height}}});
const legacyConfig=sized(36,26);

test('the original 36×26 town preserves its v2 geometry: 26 wall segments on x=10, core on (1,12), every station spot reachable', ()=>{
 const home=generateCamp('map_home',legacyConfig);
 assert.equal(home.generatorVersion,2);
 assert.equal(home.seed,'home-v2');
 assert.deepEqual(home.fortSlots,[]);
 assert.deepEqual(home.entryCells,[{x:4,y:12}]);
 assert.deepEqual(home.stations.find(s=>s.kind==='shop').spots,[{x:5,y:18},{x:6,y:18},{x:7,y:18}]);
 assert.deepEqual(home.layout,{wallColumn:10,core:{x:0,y:11,width:3,height:3},spawnColumn:35});
 const walls=createWalls(home,'r1',config);
 assert.equal(walls.length,26);
 assert.ok(walls.every(s=>s.cell.x===10&&s.mapId===home.id&&s.hp===config.combat.wallHp&&s.maxHp===config.combat.wallHp));
 assert.deepEqual(walls.map(s=>s.cell.y),Array.from({length:26},(_,y)=>y));
 const core=createCore(home,'r1',config);
 assert.deepEqual(core.cell,{x:1,y:12});
 assert.deepEqual(coreCellOf(home),{x:1,y:12});
 assert.equal(core.id,'core_r1');
 const reached=new Set(reachable(home,home.entryCells[0]).map(c=>c.x+','+c.y));
 for(const station of home.stations){
  assert.ok(station.spots&&station.spots.length>=1,station.kind+' has spots');
  assert.ok(station.area,station.kind+' has an area');
  assert.ok(station.spots.some(c=>c.x===station.cell.x&&c.y===station.cell.y),station.kind+' spots include the cell');
  for(const c of station.spots)assert.ok(reached.has(c.x+','+c.y),station.kind+' spot '+c.x+','+c.y+' is reachable');
 }
 for(const s of walls)assert.ok(reached.has(s.cell.x+','+s.cell.y),'wall segment '+s.cell.y+' is reachable');
 assert.equal(wallNearCore({walls,core}).cell.y,12);
 // A fort goes on any open cell except the wall column, the core rect and the spawn column.
 assert.equal(fortPlacementError({homeMap:home,forts:[],reservations:[]},{x:5,y:12}),null);
 assert.equal(fortPlacementError({homeMap:home,forts:[],reservations:[]},{x:10,y:3}),'INVALID_TARGET');
 assert.equal(fortPlacementError({homeMap:home,forts:[],reservations:[]},{x:1,y:12}),'INVALID_TARGET');
 assert.equal(fortPlacementError({homeMap:home,forts:[],reservations:[]},{x:35,y:3}),'INVALID_TARGET');
 assert.equal(fortPlacementError({homeMap:home,forts:[{cell:{x:5,y:12},hp:10}],reservations:[]},{x:5,y:12}),'OCCUPIED_CELL');
 validateMap(home);
});

test('a generic 20×16 home validates and keeps the core, the wall column and the stations reachable', ()=>{
 const home=generateCamp('map_generic',sized(20,16));
 assert.equal(home.generatorVersion,2);
 assert.equal(home.width,20);
 assert.equal(home.height,16);
 assert.equal(home.layout.wallColumn,5);
 assert.equal(home.stations.length,5);
 assert.doesNotThrow(()=>validateMap(home));
 const walls=createWalls(home,'g1',sized(20,16));
 assert.equal(walls.length,16);
 assert.deepEqual(createCore(home,'g1',sized(20,16)).cell,{x:0,y:8});
});

test('restoring a town with the former shop entrance updates both maps in place',()=>{
 const old=convertLegacyWorld({stateVersion:1,gameMs:0,lastObservedWallMs:0,speed:1,testMode:false,runId:'run_old',waveId:'wave_old',phaseId:'phase_old',map:generateCamp('map_old',legacyConfig),players:[],items:[],starterGrants:[]},legacyConfig);
 const expected=structuredClone(old);
 for(const map of [old.homeMap,old.map]){
  const shop=map.stations.find(s=>s.kind==='shop');
  shop.cell.y=14;for(const spot of shop.spots)spot.y=14;shop.area.y=14;
  const {width,height,terrain,stations,buildings,layout}=map;
  map.fingerprint=mapFingerprint({width,height,terrain,stations,buildings,layout});
 }
 assert.deepEqual(restoreWorldInfo(old,config),{world:expected,upgraded:true});
 assert.equal(restoreWorldInfo(expected,config).upgraded,false);
});

test('restoreWorld upgrades an old-shape world (single wall, v1 home) and the result validates', ()=>{
 const fresh=convertLegacyWorld({stateVersion:1,gameMs:0,lastObservedWallMs:0,speed:1,testMode:false,runId:'run_old',waveId:'wave_old',phaseId:'phase_old',map:generateCamp('map_old',legacyConfig),players:[],items:[],starterGrants:[]},legacyConfig);
 validateWorld(fresh,config);
 const old=structuredClone(fresh);
 const v1=generateCampV1('map_old',config);
 old.homeMap=v1;old.map=structuredClone(v1);
 old.wall={id:'wall_run_old',mapId:v1.id,cell:{x:Math.floor(v1.width/2),y:v1.height-7},hp:config.combat.wallHp,maxHp:config.combat.wallHp};
 delete old.walls;
 const upgraded=restoreWorld(old,config);
 assert.doesNotThrow(()=>validateWorld(upgraded,config));
 assert.equal(upgraded.homeMap.generatorVersion,2);
 assert.equal(upgraded.map.generatorVersion,2);
 assert.equal(upgraded.walls.length,26);
 assert.equal(upgraded.wall,undefined);
 assert.deepEqual(upgraded.core.cell,{x:1,y:12});
 assert.equal(upgraded.core.id,'core_run_old');
 assert.ok(isWalkable(upgraded.homeMap,upgraded.core.cell));
});
test('the original town has one market on the old house cell, with its walkable entrance cells',()=>{
 const home=generateCamp('map_home',legacyConfig);
 assert.deepEqual((home.buildings??[]).filter(b=>b.kind==='market'),[{kind:'market',rect:{x:5,y:7,width:2,height:2},variant:0}]);
 assert.equal((home.buildings??[]).filter(b=>b.kind==='house').length,13);
 assert.deepEqual(marketEntranceCells(home),[{x:5,y:6},{x:6,y:6},{x:4,y:7},{x:4,y:8},{x:5,y:9},{x:6,y:9}]);
 for(const c of marketEntranceCells(home))assert.equal(isWalkable(home,c),true);
});

test('restoring a town whose market cell was an old house puts the market back in place',()=>{
 const converted=convertLegacyWorld({stateVersion:1,gameMs:0,lastObservedWallMs:0,speed:1,testMode:false,runId:'run_old',waveId:'wave_old',phaseId:'phase_old',map:generateCamp('map_old',legacyConfig),players:[],items:[],starterGrants:[]},legacyConfig);
 const expected=structuredClone(converted);
 const old=structuredClone(converted);
 for(const map of [old.homeMap,old.map]){
  map.buildings=map.buildings.map(b=>b.kind==='market'?{kind:'house',rect:{x:5,y:7,width:2,height:2},variant:8%4}:b);
  const {width,height,terrain,stations,buildings,layout}=map;
  map.fingerprint=mapFingerprint({width,height,terrain,stations,buildings,layout});
 }
 assert.deepEqual(restoreWorldInfo(old,config),{world:expected,upgraded:true});
 assert.equal(restoreWorldInfo(expected,config).upgraded,false);
});

test('the current town keeps all new station spots and market entrances reachable through the gate',()=>{
 const home=generateCamp('map_wide',config),{width,height,layout,entryCells}=home;
 assert.deepEqual([width,height],[50,34]);
 assert.deepEqual(layout,{wallColumn:14,core:{x:0,y:15,width:3,height:3},spawnColumn:49});
 const walls=createWalls(home,'wide',config);
 assert.equal(walls.length,34);
 const gate=walls.find(w=>isWallGate(home,w.cell)).cell;
 assert.deepEqual(gate,{x:14,y:16});

 const spots={
  range:rectCells({x:2,y:1,width:2,height:5}),
  endurance:[28,31].flatMap(y=>[3,5,7,9].map(x=>({x,y}))),
  medicine:rectCells({x:8,y:11,width:4,height:1}),
  shop:rectCells({x:9,y:22,width:3,height:1}),
  ore:rectCells({x:29,y:2,width:4,height:1}),
 };
 assert.deepEqual(Object.fromEntries(home.stations.map(s=>[s.kind,s.spots])),spots);
 assert.deepEqual(home.buildings.find(b=>b.kind==='mine').rect,{x:30,y:0,width:2,height:2});
 assert.deepEqual(home.buildings.find(b=>b.kind==='market').rect,{x:10,y:13,width:2,height:2});
 const market=marketEntranceCells(home);
 assert.deepEqual(market,[{x:10,y:12},{x:11,y:12},{x:12,y:13},{x:9,y:14},{x:12,y:14},{x:10,y:15},{x:11,y:15}]);
 assert.equal(home.buildings.filter(b=>b.kind==='house').length,13);
 for(const [kind,cells] of Object.entries({...spots,market}))for(const cell of cells){
  const route=findHeroPath({walls},home,entryCells[0],cell);
  assert.ok(route,kind+' '+JSON.stringify(cell));
  if(kind==='ore')assert.ok(route.some(c=>c.x===gate.x&&c.y===gate.y));
 }
 for(const y of [0,height-1])for(let x=39;x<width;x++){
  assert.ok(isWalkable(home,{x,y}));
  assert.equal(fortPlacementError({homeMap:home,forts:[],reservations:[]},{x,y}),'INVALID_TARGET');
 }
 const occupied=new Set();
 for(const b of home.buildings)for(const {x,y} of rectCells(b.rect)){
  const index=y*width+x;
  assert.ok(!occupied.has(index),b.kind+' overlaps another building');
  occupied.add(index);
 }
});
