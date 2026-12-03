import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {moduleAt} from '../helpers.mjs';

const hero=await moduleAt('src/domain/hero.ts');
const {planMove}=await moduleAt('src/domain/movement.ts');
const {campMapFor,generateCamp,cellOf}=await moduleAt('src/domain/map.ts');
const {loadGameConfig}=await moduleAt('src/domain/config.ts');
const {frameWorld}=await moduleAt('tests/frame-world.mjs');
const {settleRunOutcome}=await moduleAt('src/domain/run-outcome.ts');

const config=loadGameConfig(JSON.parse(readFileSync('config/game.json','utf8')));
const STEP=config.clock.fixedStepMs;

// The original 36×26 layout provides fixed terrain for the routing scenarios: 26 wall segments on x=10, core rect x0..2 y11..13, spawn column x=35.
function townWorld(players=[],map=campMapFor('map_home_hd',36,26)) {
 const w=frameWorld({stateVersion:1,gameMs:0,lastObservedWallMs:1000,speed:1,testMode:true,runId:'run_hd',waveId:'wave_hd',phaseId:'phase_hd',map,items:[],starterGrants:[],players},config);
 w.phase='hero-defense';w.phaseId='phase_hd';w.phaseStartedGameMs=0;w.phaseDueGameMs=null;
 w.map=structuredClone(w.homeMap);w.map.kind='outpost';
 w.enemies=[];w.leaks=[];w.forts=[];w.counters={};w.gameMs=0;
 return w;
}
function monster(id,x,y,damage=100) {
 return {id,kind:'runner',position:{x,y},hp:1000,maxHp:1000,routeId:null,damage,speedCellsPerGameSecond:1,attackIntervalGameMs:1000,attackRangeCells:1,resistances:[],routeProgress:null,targetId:null,effects:[]};
}
function barricade(id,cell,hp=100) {
 return {id,mapId:'map_home_hd',cell,hp,maxHp:hp,ownerId:'p_builder',kind:'barricade',level:1,damage:0,rangeCells:0,intervalGameMs:1000};
}
const tick=w=>{w.gameMs+=STEP;return hero.stepHeroDefense(w,config);};
const segment=(w,row)=>w.walls.find(wall=>wall.cell.y===row);
const routeOf=(w,e)=>w.hdMonsterRoutes.find(route=>route.enemyId===e.id);

test('wall choices stay within four BFS steps of the nearest and use the less loaded of two distinct draws',()=>{
 const w=townWorld(),first=monster('route_00',13.5,12.5),second=monster('route_03',13.5,12.5);
 w.enemies=[second,first];
 const replay=structuredClone(w);
 tick(w);tick(replay);
 // The eligible rows are 8 through 16. Both first draws pick 8, and the second enemy's other draw is 16.
 assert.deepEqual(routeOf(w,first).target,{kind:'wall',wallId:segment(w,8).id});
 assert.deepEqual(routeOf(w,second).target,{kind:'wall',wallId:segment(w,16).id});
 assert.deepEqual(w.hdMonsterRoutes,replay.hdMonsterRoutes);
 assert.deepEqual(w.enemies,replay.enemies);
});

test('a breach is acquired at ten steps including the wall cell and remembered when a closer gap opens',()=>{
 const w=townWorld(),outside=monster('route_04',21.5,12.5),inside=monster('route_06',20.5,12.5);
 w.enemies=[outside,inside];tick(w);
 const breach=segment(w,12);
 assert.deepEqual(routeOf(w,outside).target,{kind:'wall',wallId:breach.id});
 breach.hp=0;
 tick(w);
 assert.deepEqual(routeOf(w,inside).target,{kind:'breach',wallId:breach.id});
 assert.deepEqual(routeOf(w,outside).target,{kind:'wall',wallId:breach.id},'at eleven steps the old assault assignment survives');
 segment(w,11).hp=0;
 inside.position={x:20.5,y:11.5};
 delete routeOf(w,inside).waypoint;
 tick(w);
 assert.deepEqual(routeOf(w,inside).target,{kind:'breach',wallId:breach.id});
});

test('the detour coin commits to the northern side until it gets past a westward obstruction',()=>{
 const w=townWorld(),e=monster('route_03',27.5,10.5);
 w.enemies=[e];
 w.hdMonsterRoutes=[{enemyId:e.id,assignments:1,coins:0,target:{kind:'wall',wallId:segment(w,12).id}}];
 e.speedCellsPerGameSecond=2;
 tick(w);
 const route=routeOf(w,e);
 assert.equal(route.coins,1,'both sides are within the detour budget');
 assert.deepEqual(route.waypoint,{x:27,y:9},'coin:0 selects north despite the shorter southern continuation');
 assert.deepEqual(route.detour,[{x:26,y:9}]);
 for(let i=0;i<9;i++)tick(w);
 assert.ok(Math.abs(e.position.y-9.5)<1e-9);
 assert.equal(e.position.x,27.5,'complete the northbound edge before turning west');
 for(let i=0;i<10;i++)tick(w);
 assert.ok(Math.abs(e.position.x-26.5)<1e-9);
 assert.ok(Math.abs(e.position.y-9.5)<1e-9);
 assert.equal(route.coins,1);
});

test('blocking the active detour waypoint discards its remaining path',()=>{
 const w=townWorld(),e=monster('route_03',27.5,10.5);
 w.enemies=[e];
 w.hdMonsterRoutes=[{enemyId:e.id,assignments:1,coins:0,target:{kind:'wall',wallId:segment(w,12).id}}];
 e.speedCellsPerGameSecond=2;
 tick(w);
 const route=routeOf(w,e);
 assert.deepEqual(route.waypoint,{x:27,y:9});
 assert.deepEqual(route.detour,[{x:26,y:9}]);

 w.forts.push(barricade('blocked_waypoint',{x:27,y:9}));
 tick(w);
 assert.equal(route.detour,undefined);
 assert.deepEqual(route.waypoint,{x:27,y:11});
 assert.equal(e.position.x,27.5,'the new step stays east of the tree at (26,10)');
});

test('a northward detour remains eligible when it can continue west past a fort within four extra steps',()=>{
 const w=townWorld(),e=monster('route_03',27.5,10.5);
 const fort=barricade('detour_fort',{x:25,y:9});
 w.enemies=[e];w.forts=[fort];
 w.hdMonsterRoutes=[{enemyId:e.id,assignments:1,coins:0,target:{kind:'wall',wallId:segment(w,12).id}}];
 e.speedCellsPerGameSecond=2;
 tick(w);
 const route=routeOf(w,e);
 assert.equal(route.coins,1);
 assert.deepEqual(route.waypoint,{x:27,y:9},'coin:0 still picks the northern side');
 assert.deepEqual(route.detour.slice(0,3),[{x:26,y:9},{x:26,y:8},{x:25,y:8}]);
 for(let i=0;i<100&&e.position.x>=25;i++)tick(w);
 assert.ok(e.position.x<25);
 assert.equal(fort.hp,fort.maxHp);
});

test('repairs redirect a monster outside the breach and let an occupant exit inward',()=>{
 for(const entered of [false,true]){
  const w=townWorld(),e=monster('repair_route',11.4,12.5,1),breach=segment(w,12);
  e.attackRangeCells=.1;
  e.speedCellsPerGameSecond=4;
  breach.hp=0;
  w.enemies=[e];
  for(let i=0;i<(entered?3:1);i++)tick(w);
  assert.equal(e.position.x<11,entered);
  breach.hp=50;
  for(let i=0;i<15;i++)tick(w);
  if(entered){
   assert.ok(e.position.x<10);
   assert.equal(breach.hp,50);
  }else{
   assert.ok(e.position.x>=11);
   assert.deepEqual(routeOf(w,e).target,{kind:'wall',wallId:breach.id});
   assert.equal(breach.hp,49);
  }
 }
});

test('a monster in the breach attacks the fort on the inner face before entering town',()=>{
 const w=townWorld(),e=monster('inner_fort',11.5,12.5,1),fort=barricade('inner_barricade',{x:9,y:12},2);
 e.speedCellsPerGameSecond=20;
 e.attackRangeCells=.1;
 segment(w,12).hp=0;
 w.enemies=[e];w.forts=[fort];
 for(let i=0;i<30&&w.forts.length;i++){
  tick(w);
  assert.ok(e.position.x>=10,'the monster stays outside the fort');
 }
 const hits=w.events.filter(event=>event.kind==='hit'&&event.targetId===fort.id);
 assert.equal(hits.length,2);
 assert.equal(hits[1].gameMs-hits[0].gameMs,e.attackIntervalGameMs);
 tick(w);
 assert.ok(e.position.x<10);
});

test('a visible breach that bypasses a blocking inner fort takes priority',()=>{
 const w=townWorld(),e=monster('bypass_inner_fort',11.5,12.5,1),fort=barricade('inner_barricade',{x:9,y:12});
 e.attackRangeCells=.1;
 segment(w,12).hp=0;
 const clearBreach=segment(w,15);
 clearBreach.hp=0;
 w.enemies=[e];w.forts=[fort];
 tick(w);
 assert.deepEqual(routeOf(w,e).target,{kind:'breach',wallId:clearBreach.id});
 for(let i=0;i<2400&&e.position.x>=10;i++)tick(w);
 assert.ok(e.position.x<10);
 assert.equal(fort.hp,fort.maxHp);
});

test('an enclosure just inside a breach cannot send monsters into a loop',()=>{
 for(const startInside of [false,true]){
  const w=townWorld(),e=monster('enclosed_monster',startInside?9.5:11.5,12.5,10);
  e.attackRangeCells=.1;
  segment(w,12).hp=0;
  segment(w,16).hp=0;
  w.enemies=[e];
  w.forts=[barricade('west_fort',{x:8,y:12}),barricade('north_fort',{x:9,y:11}),barricade('south_fort',{x:9,y:13})];
  let entered=startInside;
  for(let i=0;i<2400&&w.core.hp===w.core.maxHp;i++){
   tick(w);
   if(entered)assert.ok(e.position.x<10,'the monster stays on the core side after crossing');
   entered||=e.position.x<10;
  }
  assert.ok(w.core.hp<w.core.maxHp);
  assert.equal(w.events.some(event=>event.kind==='hit'&&event.targetId==='west_fort'),startInside);
 }
});

test('a sealed wall column stops a monster at one segment, and the breached segment lets it reach the core', ()=>{
 const w=townWorld(),m=monster('m_seal',35.5,12.5);w.enemies=[m];
 assert.equal(w.walls.length,26);
 let hurt=[];for(let i=0;i<4000&&hurt.length===0;i++){tick(w);hurt=w.walls.filter(s=>s.hp<s.maxHp);}
 assert.equal(hurt.length,1,'exactly one wall segment is damaged while the wall stands');
 const segment=hurt[0];assert.equal(segment.cell.x,10);
 assert.ok(m.position.x>10,'the monster stays on the spawn side until the segment breaks');
 let coreHit=false;for(let i=0;i<8000&&!coreHit;i++){tick(w);coreHit=w.core.hp<w.core.maxHp;}
 assert.equal(segment.hp,0,'the attacked segment is broken into rubble');
 assert.ok(coreHit,'after the breach the monster walks through and damages the core');
 assert.ok(m.position.x<10,'the monster passed the wall column');
 assert.equal(w.walls.filter(s=>s.hp<s.maxHp).length,1,'no other segment was damaged');
});

test('a barricade line with a gap is walked around, never attacked', ()=>{
 const w=townWorld(),m=monster('m_gap',35.5,12.5);w.enemies=[m];
 for(const s of w.walls)s.hp=0;
 for(let y=0;y<25;y++)w.forts.push(barricade('fort_line_'+y,{x:20,y}));
 let passedGap=false;for(let i=0;i<8000&&m.position.x>=12;i++){tick(w);if(Math.floor(m.position.x)===20&&Math.floor(m.position.y)===25)passedGap=true;}
 assert.ok(m.position.x<12,'the monster gets past the barricade line');
 assert.ok(passedGap,'it went through the gap on row 26');
 assert.ok(w.forts.every(f=>f.hp===f.maxHp),'no barricade segment was attacked');
});

test('batch spawn: 2*hdBatchSize+1 queued survivors enter hdBatchSize, then hdBatchSize more, then the last one, on the configured interval, on the spawn column', ()=>{
 const interval=config.combat.hdBatchIntervalGameMs,size=config.combat.hdBatchSize,total=2*size+1;
 assert.ok(Number.isInteger(size)&&size>1);
 const w=townWorld();w.leaks=Array.from({length:total},(_,i)=>monster('l'+i,0,0));
 const seen=[];for(let i=0,steps=Math.ceil(2*interval/STEP)+20;i<steps;i++){tick(w);seen.push({t:w.gameMs,enemies:w.enemies.length,leaks:w.leaks.length,xs:w.enemies.map(e=>Math.floor(e.position.x)),ys:w.enemies.map(e=>Math.floor(e.position.y))});}
 const at=n=>seen.find(s=>s.enemies===n);
 assert.equal(at(size).t,STEP,'the first batch enters on the first step of the battle');
 assert.equal(at(size).leaks,total-size);
 assert.equal(at(2*size).t,STEP+interval,'the second batch enters one interval later');
 assert.equal(at(2*size).leaks,1);
 assert.equal(at(total).t,STEP+2*interval,'the last survivor enters with the third batch');
 assert.equal(at(total).leaks,0);
 assert.ok(at(size).xs.every(x=>x===35)&&at(2*size).xs.slice(size).every(x=>x===35)&&at(total).xs.slice(2*size).every(x=>x===35),'every batch appears on x=35');
 assert.equal(new Set(at(size).ys).size,size,'the enemies of a batch stand on distinct cells');
 assert.equal(new Set(at(2*size).ys.slice(size)).size,size,'the second batch stands on distinct cells');
 assert.deepEqual(w.enemies.map(e=>e.id),Array.from({length:total},(_,i)=>'l'+i));
});

test('the expanded town uses all three spawn approaches in each full batch',()=>{
 const w=townWorld([],generateCamp('map_home_hd_wide',config));
 const size=config.combat.hdBatchSize,interval=config.combat.hdBatchIntervalGameMs;
 assert.ok(size>=3);
 w.leaks=Array.from({length:2*size},(_,i)=>monster('wide_'+i,0,0));
 const cellsAt=batch=>w.enemies.slice(batch*size,(batch+1)*size).map(e=>cellOf(e.position));
 const verify=cells=>{
  assert.equal(cells.length,size);
  assert.equal(new Set(cells.map(c=>c.x+','+c.y)).size,size);
  const sectors=new Set(cells.map(c=>{
   if(c.x>=39&&c.y===0)return 'north';
   if(c.x>=39&&c.y===w.map.height-1)return 'south';
   if(c.x===w.map.layout.spawnColumn&&c.y>=11&&c.y<23)return 'east';
   assert.fail('unexpected spawn cell '+JSON.stringify(c));
  }));
  assert.deepEqual(sectors,new Set(['north','south','east']));
 };
 assert.equal(hero.spawnHDBatch(w,config),true);
 verify(cellsAt(0));
 assert.equal(w.leaks.length,size);
 w.gameMs=interval-STEP;
 assert.equal(hero.spawnHDBatch(w,config),false);
 w.gameMs=interval;
 assert.equal(hero.spawnHDBatch(w,config),true);
 verify(cellsAt(1));
 assert.equal(w.leaks.length,0);
});

test('victory needs both the field and the survivor queue to be empty', ()=>{
 const newId=prefix=>prefix+'test';
 const w=townWorld();w.enemies=[];w.leaks=[monster('queued',35.5,1.5)];
 assert.equal(settleRunOutcome(w,config,[],newId),false,'a queued survivor keeps the battle running');
 assert.equal(w.phase,'hero-defense');
 w.leaks=[];
 assert.equal(settleRunOutcome(w,config,[],newId),true,'an empty field and an empty queue is a victory');
 assert.equal(w.phase,'preparation');
});

test('heroes walk through barricades and walls: the planned route crosses both', ()=>{
 const p={id:'p_walk',name:'Walker',level:1,xp:0,skills:{shooting:0,endurance:0,medicine:0},hp:100,maxHp:100,role:'defense',resources:{coins:0,ore:0,medkits:0},joined:true,deployed:true,manualPassive:false,lastEngagementWallMs:1000,position:{x:18.5,y:12.5},anchor:{x:18,y:12},defenseAnchor:{x:18,y:12},motionEpoch:0,task:null,cooldowns:{}};
 const w=townWorld([p]);w.forts.push(barricade('fort_hero',{x:20,y:12}));
 const east=planMove(w,w.players[0],{x:24,y:12},'move_east',config);
 assert.ok(east&&east.route.some(c=>c.x===20&&c.y===12),'the route passes the barricade cell');
 w.players[0].position={x:12.5,y:12.5};w.players[0].anchor={x:12,y:12};w.players[0].defenseAnchor={x:12,y:12};
 const west=planMove(w,w.players[0],{x:8,y:12},'move_west',config);
 assert.ok(west&&west.route.some(c=>c.x===10&&c.y===12),'the route passes the wall segment cell');
});
