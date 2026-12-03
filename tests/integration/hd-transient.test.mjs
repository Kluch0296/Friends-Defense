import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {fixture,moduleAt,commitWorld} from '../helpers.mjs';
const {wallNearCore}=await moduleAt('src/domain/home-defense.ts');

const {SQLiteStore}=await moduleAt('src/infrastructure/sqlite-store.ts');
const {createEngine,gameplayDomains}=await moduleAt('tests/foundation-exports.ts');
const {loadGameConfig}=await moduleAt('src/domain/config.ts');
const {validateWorld}=await moduleAt('src/domain/state.ts');
const config=loadGameConfig(JSON.parse(readFileSync('config/game.json','utf8')));

// The fixture world is accepted and then saved (8.3a: commit no longer writes; the save is the write).
function writeWorld(store,w){const loaded=store.load();commitWorld(store,w,{expectedRevision:loaded.checkpoint.revision});store.save('stage');}
function enemy(id,cell,extra={}){return {id,kind:'runner',position:{x:cell.x+.5,y:cell.y+.5},hp:100000,maxHp:100000,routeId:'hd-main',damage:1,speedCellsPerGameSecond:.001,attackIntervalGameMs:50000,attackRangeCells:.1,resistances:[],routeProgress:0,targetId:null,effects:[],...extra};}

async function setup(){
 const file=join(fixture(),'hd-transient.sqlite');let wall=1_000_000,mono=0,store=new SQLiteStore(file),clock={wallNow:()=>wall,monotonicNow:()=>mono},engine=await createEngine({store,config,clock,testMode:true,domains:gameplayDomains()});
 const dispatch=(command,id,actor='sim:hero')=>engine.dispatch({kind:'simulator',actorId:actor,commandId:'sim:'+id,receivedWallMs:wall},command);
 assert.equal((await dispatch({type:'join',displayName:'Hero'},'join')).ok,true);
 await engine.close();store.close();store=new SQLiteStore(file);const checkpoint=store.load().checkpoint,w=structuredClone(checkpoint.world),p=w.players[0];
 w.map=structuredClone(w.homeMap);w.map.kind='outpost';w.phase='hero-defense';w.phaseId='phase_hd_transient';w.phaseStartedGameMs=w.gameMs;w.phaseDueGameMs=null;wallNearCore(w).hp-=10;p.deployed=true;p.deployedMapId=w.map.id;p.position={x:w.map.entryCells[0].x+.5,y:w.map.entryCells[0].y+.5};p.anchor={...w.map.entryCells[0]};p.defenseAnchor={...w.map.entryCells[0]};
 validateWorld(w,config);writeWorld(store,w);store.close();store=new SQLiteStore(file);engine=await createEngine({store,config,clock,testMode:true,domains:gameplayDomains()});
 const step=async()=>{wall+=50;mono+=50;await engine.advance(wall,mono);};
 async function seed(edit){await engine.close();store.close();store=new SQLiteStore(file);const checkpoint=store.load().checkpoint,w=structuredClone(checkpoint.world);edit(w);validateWorld(w,config);writeWorld(store,w);store.close();store=new SQLiteStore(file);engine=await createEngine({store,config,clock,testMode:true,domains:gameplayDomains()});}
 return {file,get store(){return store},get engine(){return engine},step,seed,async restart(){await engine.close();store.close();store=new SQLiteStore(file);engine=await createEngine({store,config,clock,testMode:true,domains:gameplayDomains()});},async close(){await engine.close();store.close();}};
}
// Pure movement: no hero on the map (no detours, shots or wounds) and every walker starts at least five cells from the wall and
// the core, so at 1 cell/s none of them reaches an objective, changes route leg or attacks within the observed window.
function walkers(w,prefix,stride){const p=w.players[0];p.deployed=false;p.deployedMapId=null;p.position=null;p.anchor=null;const far=w.map.walkable.filter(c=>w.walls.every(s=>Math.abs(c.x-s.cell.x)+Math.abs(c.y-s.cell.y)>=5)&&Math.abs(c.x-w.core.cell.x)+Math.abs(c.y-w.core.cell.y)>=5);assert.ok(far.length>0);w.forts=[];w.enemies=Array.from({length:250},(_,i)=>enemy(prefix+i,far[(i*stride)%far.length],{speedCellsPerGameSecond:1}));for(const e of w.enemies)e.routeProgress=e.position.x<w.map.layout.wallColumn?1:0;}
// Counts durable commits issued by the engine after the fixture is in place.
function countCommits(f){let n=0;const orig=f.store.commit.bind(f.store);f.store.commit=batch=>{n++;return orig(batch);};return ()=>n;}

test('250 walking enemies without kills commit at most twice and publish at most 11 frames in 40 steps',{timeout:120000},async()=>{
 const f=await setup();try{
  await f.seed(w=>walkers(w,'walker_',7));
  const commits=countCommits(f),seq0=f.engine.publicSnapshot().seq,start=f.engine.publicSnapshot().enemies.map(e=>e.position);
  for(let i=0;i<40;i++)await f.step();
  assert.ok(f.engine.publicSnapshot().enemies.some((e,i)=>e.position.x!==start[i].x||e.position.y!==start[i].y),'the walkers actually moved');assert.equal(f.engine.publicSnapshot().enemies.length,250);
  assert.ok(commits()<=2,'transient steps commit at most twice, got '+commits());
  assert.ok(f.engine.publicSnapshot().seq-seq0<=11,'at most 11 published frames in 2 s, got '+(f.engine.publicSnapshot().seq-seq0));
 }finally{await f.close();}
});

test('an enemy kill is committed on the same tick with its reward',{timeout:120000},async()=>{
 const f=await setup();try{
  await f.seed(w=>{const cell=wallNearCore(w).cell,p=w.players[0];p.position={x:cell.x+.5,y:cell.y+.5};p.anchor={...cell};p.defenseAnchor={...cell};p.role='attack';p.cooldowns.hdAttack=0;p.resources={coins:100,ore:10,medkits:1};w.enemies=[enemy('fragile_target',cell,{hp:1,maxHp:1,damage:0})];});
  let killed=false;
  for(let i=0;i<40&&!killed;i++){const before=f.engine.publicSnapshot().enemies.length;await f.step();const after=f.engine.publicSnapshot().enemies.length;if(after<before){killed=true;assert.equal(f.store.load().checkpoint.world.enemies.length,after,'the kill is durable on its own tick');}}
  assert.ok(killed,'the hero killed the target within 40 steps');
 }finally{await f.close();}
});

test('a hero wounded by an enemy is committed on the same tick',{timeout:120000},async()=>{
 const f=await setup();try{
  await f.seed(w=>{const cell=wallNearCore(w).cell,p=w.players[0];p.position={x:cell.x+.5,y:cell.y+.5};p.anchor={...cell};p.defenseAnchor={...cell};p.hp=1;p.role='medic';w.enemies=[enemy('wounder',cell,{damage:50,attackIntervalGameMs:50,attackRangeCells:1})];});
  let wounded=false;
  for(let i=0;i<40&&!wounded;i++){await f.step();const state=f.engine.publicSnapshot().players[0].lifeState;if(state!=='alive'){wounded=true;assert.equal(f.store.load().checkpoint.world.players[0].lifeState,state,'the wound is durable on its own tick');}}
  assert.ok(wounded,'the hero was wounded within 40 steps');
 }finally{await f.close();}
});

// 8.3a (user decision 2026-11-07, T3): pure movement is published and accepted without a save; a crash restores the latest save,
// a soft stop saves the published state.
test('after transient steps a crash restores the latest save and a soft stop saves the published state',{timeout:120000},async()=>{
 const f=await setup();try{
  await f.seed(w=>walkers(w,'lag_',11));
  let lagged=false;for(let i=0;i<60;i++){await f.step();if(f.engine.publicSnapshot().gameMs>f.store.load().checkpoint.world.gameMs)lagged=true;}
  assert.ok(lagged,'pure movement is published before it is accepted');
  const saved=f.store.saved(),publicGame=f.engine.publicSnapshot().gameMs;assert.ok(publicGame>saved.gameMs,'the steps after the save are not on disk');
  const crashed=new SQLiteStore(f.file);try{assert.equal(crashed.load().checkpoint.world.gameMs,saved.gameMs,'a crash now restores the latest save');}finally{crashed.close();}
  await f.restart();
  assert.equal(f.store.load().checkpoint.world.gameMs,publicGame,'the soft stop saved the published game time');
 }finally{await f.close();}
});

test('a nonlethal enemy hit on the wall is committed on its own tick with its event',{timeout:120000},async()=>{
 const f=await setup();try{
  await f.seed(w=>{const p=w.players[0];p.deployed=false;p.deployedMapId=null;p.position=null;p.anchor=null;const wc=wallNearCore(w).cell;w.enemies=[enemy('wall_hitter',{x:wc.x+1,y:wc.y},{damage:1,attackIntervalGameMs:1000,attackRangeCells:1})];});
  const before=wallNearCore(f.store.load().checkpoint.world).hp;let hit=false;
  for(let i=0;i<20&&!hit;i++){await f.step();const live=f.engine.adminSnapshot();if(wallNearCore(live).hp<before){hit=true;const durable=f.store.load().checkpoint.world;assert.equal(wallNearCore(durable).hp,wallNearCore(live).hp,'the nonlethal hit is durable on its tick');assert.ok(wallNearCore(durable).hp>0);assert.ok(durable.events.some(e=>e.kind==='hit'&&e.sourceId==='wall_hitter'));}}
  assert.ok(hit,'the enemy hit the wall within 20 steps');
 }finally{await f.close();}
});
