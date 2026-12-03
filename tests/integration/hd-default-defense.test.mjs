import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {fixture,moduleAt} from '../helpers.mjs';
const {wallNearCore}=await moduleAt('src/domain/home-defense.ts');

// 8.4 A2 (C-1, C-2) as rewritten by run25 H4: the real Preparation -> TD -> Hero Defense cycle with the shipped config/game.json and
// heroes left at their defaults (no !позиция, role defense). Survivors queue at the handoff and enter the town in batches from the
// spawn column (x=35); the default !оборона holds a slot on the rampart (x=9) from which it fires at the attackers.
const {SQLiteStore}=await moduleAt('src/infrastructure/sqlite-store.ts');
const {createEngine}=await moduleAt('src/application/engine.ts');
const {gameplayDomains}=await moduleAt('src/application/gameplay.ts');
const {loadGameConfig}=await moduleAt('src/domain/config.ts');
const {generateCamp,reachable}=await moduleAt('src/domain/map.ts');
const {hdDefenseSlots}=await moduleAt('src/domain/hd-approach.ts');
const {homeLayout,coreCellOf}=await moduleAt('src/domain/home-defense.ts');
const raw=JSON.parse(readFileSync('config/game.json','utf8')),config=loadGameConfig(raw);
const center=c=>({x:c.x+.5,y:c.y+.5}),dist=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);

/** Plays one default cycle. `keep` TD enemies are allowed to leak (the rest are removed by the admin while they walk the TD route, so
 * the handoff stays a moderate wave-1 leak); `anchors` are explicit !позиция cells per player index, sent in Preparation. */
async function cycle({players,keep,anchors={}}){
 const file=join(fixture(),'hd-default.sqlite');let wall=1_000_000,mono=0,n=0;const store=new SQLiteStore(file);
 const engine=await createEngine({store,config,clock:{wallNow:()=>wall,monotonicNow:()=>mono},testMode:true,domains:gameplayDomains()});
 const sim=(i,command)=>engine.dispatch({kind:'simulator',actorId:'sim:hd-default-'+i,commandId:'sim:hd-default-'+i+'-'+ ++n,receivedWallMs:wall},command);
 const admin=operation=>{const s=engine.publicSnapshot();return engine.dispatch({kind:'admin',actorId:'admin',commandId:'admin:hd-default-'+ ++n,receivedWallMs:wall,expected:{mapId:s.map.id,phaseId:s.run.phaseId}},operation);};
 const tick=async()=>{wall+=50;mono+=50;await engine.advance(wall,mono);if(wall%300000===0)for(let i=0;i<players;i++)await admin({type:'admin-player-activity',playerId:engine.publicSnapshot().players[i].id,mode:'active'});/* !статус no longer keeps a hero active */};
 try{
  for(let i=0;i<players;i++)assert.equal((await sim(i,{type:'join',displayName:'Герой '+i})).ok,true);
  for(const [i,cell] of Object.entries(anchors))assert.equal((await sim(Number(i),{type:'set-anchor',cell})).code,'ANCHOR_SET');
  await engine.advance(wall,mono);let s=engine.publicSnapshot();const kept=new Set();
  for(let k=0;k<20000&&s.run.phase!=='hero-defense';k++){await tick();s=engine.publicSnapshot();if(s.run.phase==='td-assault')for(const e of s.enemies){if(kept.has(e.id))continue;if(kept.size<keep)kept.add(e.id);else assert.equal((await admin({type:'admin-enemy-remove',enemyId:e.id})).ok,true);}}
  assert.equal(s.run.phase,'hero-defense');const entry=s,entryWorld=structuredClone(store.load().checkpoint.world),heroIds=new Set(entry.players.map(p=>p.id)),events=new Map();
  let lastHD=entry;for(let k=0;k<20000&&s.run.phase==='hero-defense';k++){await tick();s=engine.publicSnapshot();if(s.run.phase==='hero-defense')lastHD=s;for(const e of s.events)if(e.gameMs>=entry.gameMs)events.set(e.id,e);}
  const row=s.recentWaves.find(r=>r.waveId===entry.run.waveId),all=[...events.values()];
  const firstWallHit=all.filter(e=>e.kind==='hit'&&e.targetId===wallNearCore(entry).id).reduce((m,e)=>Math.min(m,e.gameMs),Infinity);
  return {entry,entryWorld,row,heroShots:all.filter(e=>e.kind==='shot'&&heroIds.has(e.sourceId)).length,heroDamage:all.filter(e=>e.kind==='hit'&&heroIds.has(e.sourceId)).reduce((sum,e)=>sum+e.amount,0),firstWallHitMs:firstWallHit-entry.gameMs,lastHD,final:s};
 }finally{await engine.close();store.close();}
}
// run25 H4: the handoff queues every survivor (no survivor on the field yet); the queue is in leak order and enters on the spawn column.
function assertQueue(r){
 const {entry,entryWorld}=r,queued=entry.run.leaksPending+entry.enemies.length;
 assert.equal(entry.run.tdOutcome.transferred,queued,'every transferred survivor is queued or already in the town');assert.ok(queued>0);
 assert.ok(entry.enemies.every(e=>Math.floor(e.position.x)===homeLayout(entryWorld.map).spawnColumn),'batches appear on the spawn column');
}
function assertDefaultSlots(r,pistolRange){
 const {entry}=r,wallX=homeLayout(entry.map).wallColumn,rampart=wallX-1,front={x:wallX+1.5,y:center(wallNearCore(entry).cell).y},heroes=entry.players.filter(p=>p.deployed);
 assert.equal(new Set(heroes.map(p=>p.anchor.x+','+p.anchor.y)).size,heroes.length,'every hero holds its own cell');
 for(const p of heroes){
  assert.deepEqual(p.defenseAnchor,entry.map.entryCells[0],'the unchosen home anchor itself is not rewritten');
  assert.deepEqual(p.position,center(p.anchor));assert.equal(p.anchor.x,rampart,'default slot is on the rampart, behind the wall');
  assert.ok(dist(p.position,{x:front.x,y:p.position.y})<=pistolRange,'the starter pistol reaches the wall front from the slot');
 }
}

test('8.4 A2: default heroes (1 and 4) hold rampart slots at a moderate wave-1 leak that arrives in batches; the 4-hero squad fires and kills',{timeout:600000},async()=>{
 const pistol=config.catalogs.weapons.find(w=>w.kind==='pistol');
 for(const players of [1,4]){
  const r=await cycle({players,keep:7});
  assert.equal(r.entry.run.tdOutcome.transferred,7,'moderate wave-1 leak of about seven survivors');
  assertQueue(r);assertDefaultSlots(r,pistol.range);
  assert.ok(r.row,'the wave settles');
  // The spawn rows are seeded by the wave id and the slot order by the player ids, and the engine draws both from randomUUID, so each
  // run meets another layout. Measured over five runs: one hero killed 0-4 of 7 (once it never fired: every survivor took rows out of
  // its pistol range) and four heroes killed 3-7. Only what holds for every layout is asserted: the 4-hero squad covers the rampart,
  // shoots and kills; how many it kills is balance, not a contract.
  if(players===4){
   assert.ok(r.heroShots>0&&r.heroDamage>0,'4 heroes shoot: shots '+r.heroShots+', damage '+r.heroDamage);
   assert.ok(r.row.stats.hdKilled>0,'4 heroes kill survivors: '+JSON.stringify(r.row.stats));
  }
 }
});

test('8.4 A2: an explicit !позиция is kept at HD entry and during active defense',{timeout:600000},async()=>{
 const first={x:9,y:11},far={x:9,y:22};
 const r=await cycle({players:3,keep:3,anchors:{0:first,1:far}});
 const [a,b,c]=['Герой 0','Герой 1','Герой 2'].map(name=>r.entry.players.find(p=>p.name===name));
 assert.deepEqual([a.anchor,a.defenseAnchor,a.position],[first,first,center(first)],'explicit anchor on the rampart is kept');
 assert.deepEqual([b.anchor,b.defenseAnchor,b.position],[far,far,center(far)],'explicit far anchor is kept even if it is out of the fight');
 assert.notDeepEqual(c.anchor,first);assert.notDeepEqual(c.anchor,far);assert.equal(c.anchor.x,homeLayout(r.entry.map).wallColumn-1,'the default hero gets a rampart slot');
 assert.deepEqual(c.defenseAnchor,r.entry.map.entryCells[0]);
 assert.ok(r.lastHD.gameMs-r.entry.gameMs>=5000,'the battle ran for several game seconds');
 assert.deepEqual(r.lastHD.players.find(p=>p.name==='Герой 1').defenseAnchor,far,'automatic pursuit preserves the chosen anchor');
});

test('run25 H4 / run26: default defense slots are the rampart column, spread 3 rows apart from the core centre row, on the shipped town and a small map',()=>{
 for(const size of [{width:raw.maps.width,height:raw.maps.height},{width:12,height:12}]){
  const local=loadGameConfig({...raw,maps:{...raw.maps,...size}}),home=generateCamp('geometry',local);
  const keys=new Set(reachable(home,home.entryCells[0]).map(c=>c.x+','+c.y));
  const slots=hdDefenseSlots(home,()=>true,keys),rampart=homeLayout(home).wallColumn-1,coreY=coreCellOf(home).y;
  assert.ok(slots.length>=1,'the rampart has walkable slots');assert.ok(slots.every(c=>c.x===rampart),'every slot is on the rampart column');
  const ys=slots.map(c=>c.y),spreadRows=[coreY];for(let k=1;coreY-3*k>=0||coreY+3*k<home.height;k++)spreadRows.push(coreY-3*k,coreY+3*k);
  const expectedHead=spreadRows.filter(y=>ys.includes(y));assert.deepEqual(ys.slice(0,expectedHead.length),expectedHead,'the leading slots spread 3 rows apart around the core row');
  assert.equal(new Set(ys).size,ys.length,'no row holds two slots');
 }
});
