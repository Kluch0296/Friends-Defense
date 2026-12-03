import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {fixture,moduleAt,commitWorld as commitWorldBatch} from '../helpers.mjs';

const {SQLiteStore}=await moduleAt('src/infrastructure/sqlite-store.ts');
const {createEngine}=await moduleAt('tests/foundation-exports.ts');
const {loadGameConfig}=await moduleAt('src/domain/config.ts');
const {validateWorld}=await moduleAt('src/domain/state.ts');
const {stepMovement,planMove}=await moduleAt('src/domain/movement.ts');
const {stepHeroDefense}=await moduleAt('src/domain/hero.ts');
const {wallNearCore}=await moduleAt('src/domain/home-defense.ts');
const config=loadGameConfig(JSON.parse(readFileSync('config/game.json','utf8')));
function commitWorld(store,loaded,world){commitWorldBatch(store,world,{expectedRevision:loaded.revision});store.save('stage');}


test('role anchor and active HD detour route survive SQLite commit and reopen',{timeout:30000},async()=>{
 const file=join(fixture(),'hero-defense.sqlite');let wall=1000000,store=new SQLiteStore(file),engine=await createEngine({store,config,testMode:true,clock:{wallNow:()=>wall,monotonicNow:()=>0}}),engineClosed=false;
 try{
  const joined=await engine.dispatch({kind:'simulator',actorId:'sim:anchor-owner',commandId:'sim:anchor-join',receivedWallMs:wall},{type:'join',displayName:'Anchor'});assert.equal(joined.ok,true);
  let loaded=store.load().checkpoint,w=structuredClone(loaded.world),p=w.players[0],start=w.map.walkable.find(c=>w.map.walkable.some(n=>n.x===c.x+1&&n.y===c.y))??w.map.entryCells[0];
  p.deployed=true;p.deployedMapId=w.map.id;p.position={x:start.x+.5,y:start.y+.5};p.anchor={...start};p.defenseAnchor={...start};p.manualPassive=true;
  const anchor=structuredClone(p.anchor),next={x:start.x+1,y:start.y};p.task=planMove(w,p,next,'role_anchor_probe',config);assert.ok(p.task);
  for(let i=0;i<200&&p.task;i++){w.gameMs+=50;stepMovement(w,50);}
  assert.equal(p.task,null);assert.deepEqual(p.anchor,anchor);assert.deepEqual(p.defenseAnchor,anchor);
  w.phase='hero-defense';w.enemies=[{id:'enemy_persist',kind:'runner',position:{x:p.position.x+1,y:p.position.y},hp:100,maxHp:100,routeId:null,damage:1,speedCellsPerGameSecond:1,attackIntervalGameMs:1000,attackRangeCells:.1,resistances:[],routeProgress:null,targetId:null,effects:[]}];
  w.gameMs=Math.ceil(w.gameMs/50)*50;stepHeroDefense(w,config);const cooldownKey='hd_enemy_enemy_persist',cooldown=w.counters[cooldownKey];
  await engine.close();engineClosed=true;store.close();store=new SQLiteStore(file);loaded=store.load().checkpoint;commitWorld(store,loaded,w);store.close();store=new SQLiteStore(file);let restored=store.load().checkpoint.world;assert.deepEqual(restored.players[0].anchor,anchor);assert.deepEqual(restored.players[0].defenseAnchor,anchor);assert.equal(restored.counters[cooldownKey],cooldown,'the monster attack cooldown is durable');
  assert.deepEqual(restored.enemies[0].position,w.enemies[0].position);
 }finally{if(!engineClosed)await engine.close();store.close();}
});

test('fractional-range enemy stand-off outside a live wall survives SQLite close and reopen',{timeout:30000},async()=>{
 const file=join(fixture(),'fractional-wall-stand-off.sqlite');let wall=1_500_000,store=new SQLiteStore(file),engine=await createEngine({store,config,testMode:true,clock:{wallNow:()=>wall,monotonicNow:()=>0}}),engineClosed=false;
 try{
  assert.equal((await engine.dispatch({kind:'simulator',actorId:'sim:fractional-wall',commandId:'sim:fractional-wall-join',receivedWallMs:wall},{type:'join',displayName:'Fractional'})).ok,true);
  let loaded=store.load().checkpoint,w=structuredClone(loaded.world);w.map=structuredClone(w.homeMap);w.map.kind='outpost';w.phase='hero-defense';w.phaseId='phase_fractional_wall';w.phaseDueGameMs=null;w.phaseStartedGameMs=w.gameMs;
  const p=w.players[0];p.deployed=false;p.deployedMapId=null;p.position=null;p.anchor=null;p.defenseAnchor=null;
  const seg=wallNearCore(w),exterior={x:seg.cell.x+1.2,y:seg.cell.y+.5};
  w.enemies=[{id:'fractional_standoff',kind:'runner',position:{...exterior},hp:1000,maxHp:1000,routeId:'hd-main',damage:1,speedCellsPerGameSecond:4,attackIntervalGameMs:1000,attackRangeCells:.25,resistances:[],routeProgress:0,targetId:null,effects:[]}];seg.hp=3;
  for(let tick=0;tick<12&&seg.hp===3;tick++){stepHeroDefense(w,config);w.gameMs+=50;w.lastObservedWallMs+=50;}
  const enemy=w.enemies[0];assert.ok(seg.hp<3,'the fractional-range enemy reaches and hits the wall segment');assert.deepEqual(enemy.position,exterior,'the stand-off stays on the exterior face');
  await engine.close();engineClosed=true;store.close();store=new SQLiteStore(file);loaded=store.load().checkpoint;validateWorld(w,config);commitWorld(store,loaded,w);store.close();store=new SQLiteStore(file);loaded=store.load().checkpoint;const restored=loaded.world;assert.deepEqual(restored.enemies[0].position,enemy.position,'SQLite close/reopen preserves the fractional exterior coordinates');assert.equal(wallNearCore(restored).hp,seg.hp,'the damaged segment is durable');
 }finally{if(!engineClosed)await engine.close();store.close();}
});

test('wall-entry route promotion commits before a repaired wall can retarget the enemy',{timeout:30000},async()=>{
 const file=join(fixture(),'wall-entry-route-progress.sqlite');let wall=1_800_000,store=new SQLiteStore(file),engine=await createEngine({store,config,testMode:true,clock:{wallNow:()=>wall,monotonicNow:()=>0}}),engineClosed=false;
 try{
  assert.equal((await engine.dispatch({kind:'simulator',actorId:'sim:wall-entry',commandId:'sim:wall-entry-join',receivedWallMs:wall},{type:'join',displayName:'Wall entry'})).ok,true);await engine.close();engineClosed=true;store.close();store=new SQLiteStore(file);
  let loaded=store.load().checkpoint,w=structuredClone(loaded.world);w.map=structuredClone(w.homeMap);w.map.kind='outpost';w.phase='hero-defense';w.phaseId='phase_wall_entry';w.phaseDueGameMs=null;w.phaseStartedGameMs=w.gameMs;
  const seg=wallNearCore(w);seg.hp=0;const p=w.players[0];p.deployed=false;p.deployedMapId=null;p.position=null;p.anchor=null;p.defenseAnchor=null;
  const e={id:'crossing_enemy',kind:'runner',position:{x:seg.cell.x+1.5,y:seg.cell.y+.5},hp:1000,maxHp:1000,routeId:'hd-main',damage:1,speedCellsPerGameSecond:20,attackIntervalGameMs:1000,attackRangeCells:.1,resistances:[],routeProgress:0,targetId:'old-wall-target',effects:[]};w.enemies=[e];validateWorld(w,config);commitWorld(store,loaded,w);
  loaded=store.load().checkpoint;for(let i=0;i<3;i++){w.gameMs+=50;stepHeroDefense(w,config);}validateWorld(w,config);commitWorld(store,loaded,w);store.close();store=new SQLiteStore(file);loaded=store.load().checkpoint;w=structuredClone(loaded.world);
  assert.ok(w.enemies[0].position.x<w.map.layout.wallColumn,'the monster is past the breached segment');assert.equal(w.enemies[0].routeProgress,1,'the core leg is durable after reopen');assert.equal(w.enemies[0].targetId,null);
  wallNearCore(w).hp=50;const afterEntry={...w.enemies[0].position};w.gameMs+=50;stepHeroDefense(w,config);assert.equal(w.enemies[0].routeProgress,1,'a repaired segment cannot undo the core leg');assert.ok(w.enemies[0].position.x<=afterEntry.x,'the monster keeps moving toward the core');
  validateWorld(w,config);loaded=store.load().checkpoint;commitWorld(store,loaded,w);store.close();store=new SQLiteStore(file);assert.equal(store.load().checkpoint.world.enemies[0].routeProgress,1,'the repaired wall and the forward route remain durable after another reopen');
 }finally{if(!engineClosed)await engine.close();store.close();}
});

test('an unfinished monster detour continues identically after SQLite reopen',{timeout:30000},async()=>{
 const file=join(fixture(),'monster-detour.sqlite'),wall=1_900_000;
 let store=new SQLiteStore(file);
 // Keep the original obstruction for the detour that is about to be saved.
 const detourConfig={...config,maps:{...config.maps,home:{width:36,height:26}}};
 const engine=await createEngine({store,config:detourConfig,testMode:true,clock:{wallNow:()=>wall,monotonicNow:()=>0}});
 await engine.close();store=new SQLiteStore(file);
 try{
  const loaded=store.load().checkpoint,w=structuredClone(loaded.world);
  w.map=structuredClone(w.homeMap);w.map.kind='outpost';w.phase='hero-defense';w.phaseDueGameMs=null;
  const enemy={id:'detour_persist',kind:'runner',position:{x:27.5,y:10.5},hp:1000,maxHp:1000,routeId:'hd-main',damage:1,speedCellsPerGameSecond:2,attackIntervalGameMs:1000,attackRangeCells:.1,resistances:[],routeProgress:0,targetId:null,effects:[]};
  w.enemies=[enemy];
  w.hdMonsterRoutes=[{enemyId:enemy.id,assignments:1,coins:0,target:{kind:'wall',wallId:wallNearCore(w).id}}];
  const tick=world=>{world.gameMs+=50;stepHeroDefense(world,config);};
  tick(w);
  assert.equal(w.hdMonsterRoutes[0].coins,1);
  assert.equal(w.hdMonsterRoutes[0].detour.length,1);
  validateWorld(w,config);
  commitWorld(store,loaded,w);
  store.close();store=new SQLiteStore(file);

  const restored=store.load().checkpoint.world;
  assert.deepEqual(restored.hdMonsterRoutes,w.hdMonsterRoutes);
  for(let i=0;i<25;i++){
   tick(w);tick(restored);
   assert.deepEqual(restored.hdMonsterRoutes,w.hdMonsterRoutes);
   assert.deepEqual(restored.enemies,w.enemies);
  }
  validateWorld(restored,config);
 }finally{store.close();}
});
