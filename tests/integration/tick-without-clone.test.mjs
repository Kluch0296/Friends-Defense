import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {fixture,moduleAt,shopTeleport} from '../helpers.mjs';
const {wallNearCore}=await moduleAt('src/domain/home-defense.ts');

// Ticket 8.3a D7 / I6 (user decision 2026-11-07: no history in process memory): a tick changes the single live world in place, with no
// whole-world copy and no world validation; validateWorld runs before every save. A command copies the world at most once (the copy a
// declined domain reducer is undone from). A fault freezes the engine at the latest save.
const {SQLiteStore}=await moduleAt('src/infrastructure/sqlite-store.ts');
const {createEngine,gameplayDomains}=await moduleAt('tests/foundation-exports.ts');
const {loadGameConfig}=await moduleAt('src/domain/config.ts');
const state=await moduleAt('src/domain/state.ts');
const raw=JSON.parse(readFileSync('config/game.json','utf8'));raw.combat.wallHp=1_000_000;raw.combat.coreHp=1_000_000;
for(const weapon of raw.catalogs.weapons)weapon.damage=0.001;
const config=loadGameConfig(raw);

// Counts structuredClone calls whose argument is a whole world (worldFormat 2) or a checkpoint holding one.
let worldClones=0,counting=false;const clone=globalThis.structuredClone;
globalThis.structuredClone=(value,options)=>{if(counting&&value&&typeof value==='object'&&(value.worldFormat===2||value.world?.worldFormat===2))worldClones++;return clone(value,options);};
const counted=async fn=>{worldClones=0;counting=true;try{await fn();}finally{counting=false;}return worldClones;};

async function game(){
 const file=join(fixture(),'world.sqlite'),store=new SQLiteStore(file),kinds=[],save=store.save.bind(store);store.save=kind=>{kinds.push(kind);return save(kind);};
 let wall=1_000_000,mono=0,n=0;const engine=await createEngine({store,config,clock:{wallNow:()=>wall,monotonicNow:()=>mono},testMode:true,domains:gameplayDomains()});
 const player=(actor,command,id='tc-'+ ++n)=>{wall+=300;return engine.dispatch({kind:'simulator',actorId:'sim:'+actor,commandId:'sim:'+id,receivedWallMs:wall},command);};
 const admin=(operation,id='tc-'+ ++n)=>{wall+=300;const s=engine.publicSnapshot();return engine.dispatch({kind:'admin',actorId:'admin',commandId:'admin:'+id,receivedWallMs:wall,expected:{mapId:s.map.id,phaseId:s.run.phaseId}},operation);};
 const ticks=async count=>{for(let i=0;i<count;i++){wall+=50;mono+=50;await engine.advance(wall,mono);}};
 return {file,store,engine,kinds,player,admin,ticks};
}
const ok=async reply=>{const r=await reply;assert.equal(r.ok,true,JSON.stringify(r));return r;};

test('200 Preparation ticks with two moving heroes copy no world and save at most at the save points',async()=>{
 const f=await game();try{
  for(const actor of ['a','b']){await ok(f.player(actor,{type:'join',displayName:'Клон '+actor}));}
  const walk=f.engine.publicSnapshot().map.walkable,near=(x,y)=>walk.reduce((b,c)=>Math.abs(c.x-x)+Math.abs(c.y-y)<Math.abs(b.x-x)+Math.abs(b.y-y)?c:b),mapNow=f.engine.publicSnapshot().map;const targets=[near(2,2),near(mapNow.width-3,mapNow.height-3)];
  for(const [i,actor] of ['a','b'].entries())await ok(f.player(actor,{type:'move',cell:targets[i]}));
  await f.ticks(2);const start=f.engine.publicSnapshot(),kinds=f.kinds.length;assert.equal(start.run.phase,'preparation');
  assert.equal(await counted(async()=>{f.store.load();}),1,'the counter sees a world copy');
  const clones=await counted(()=>f.ticks(200));
  const end=f.engine.publicSnapshot();assert.equal(end.run.phase,'preparation');assert.ok(end.gameMs-start.gameMs>=190*50,'the ticks ran fixed steps: '+(end.gameMs-start.gameMs));
  assert.ok(end.players.every(p=>{const before=start.players.find(q=>q.id===p.id);return JSON.stringify(p.position)!==JSON.stringify(before.position);}),'both heroes moved');
  assert.equal(clones,0,'no whole-world copy on a tick');assert.ok(f.kinds.length-kinds<=2,'only mid/stage saves: '+f.kinds.slice(kinds));
  // The accepted state is the live world (no copy lag): load() shows the latest tick, and it is a valid world.
  const accepted=f.store.load().checkpoint.world;assert.ok(accepted.gameMs>=end.gameMs,'load() is the live world, the frame may trail it by one publication period');assert.doesNotThrow(()=>state.validateWorld(accepted,config));
 }finally{await f.engine.close();}
});

test('200 Hero Defense ticks with 20 attacking enemies copy no world; one command copies it at most once',async()=>{
 const f=await game();try{
  for(const actor of ['a','b']){await ok(f.player(actor,{type:'join',displayName:'Оборона '+actor}));}
  await ok(f.admin({type:'admin-phase',action:'hero'}));await ok(f.admin({type:'admin-test-attack',scenario:'wall',kind:'fighter',count:20}));
  await f.ticks(2);const start=f.engine.publicSnapshot(),kinds=f.kinds.length;assert.equal(start.run.phase,'hero-defense');assert.equal(start.enemies.filter(e=>e.hp>0).length,20);
  const clones=await counted(()=>f.ticks(200));
  const end=f.engine.publicSnapshot();assert.equal(end.run.phase,'hero-defense','no outcome');assert.equal(end.run.phaseId,start.run.phaseId);assert.ok(end.gameMs-start.gameMs>=190*50,'the ticks ran fixed steps: '+(end.gameMs-start.gameMs));
  assert.ok(wallNearCore(end).hp<wallNearCore(start).hp||end.enemies.some(e=>{const before=start.enemies.find(q=>q.id===e.id);return before&&JSON.stringify(e.position)!==JSON.stringify(before.position);}),'the enemies moved or struck the wall');
  assert.equal(clones,0,'no whole-world copy on a Hero Defense tick');assert.ok(f.kinds.length-kinds<=2,'only mid/stage saves: '+f.kinds.slice(kinds));
  const command=await counted(async()=>{await ok(f.player('a',{type:'set-role',role:'medic'}));});assert.ok(command<=1,'one command copies the world at most once: '+command);
 }finally{await f.engine.close();}
});

test('a declined domain change leaves the live world exactly as before, without keys the reducer added',async()=>{
 const domains=gameplayDomains(),player={...domains.player};let added=false;
 player.mine=(w,p)=>{w.declinedProbe=true;p.resources.coins+=1000;w.players.push(structuredClone(p));added=true;return {ok:false,code:'PROBE_DECLINED',message:'Проба отказа.'};};
 const file=join(fixture(),'world.sqlite'),store=new SQLiteStore(file);let wall=1_000_000;const engine=await createEngine({store,config,clock:{wallNow:()=>wall,monotonicNow:()=>0},testMode:true,domains:{...domains,player}});
 try{
  await ok(engine.dispatch({kind:'simulator',actorId:'sim:probe',commandId:'sim:probe-join',receivedWallMs:wall},{type:'join',displayName:'Проба'}));
  const before=store.load().checkpoint.world;wall+=300;
  const reply=await engine.dispatch({kind:'simulator',actorId:'sim:probe',commandId:'sim:probe-mine',receivedWallMs:wall},{type:'mine'});
  assert.equal(added,true);assert.equal(reply.ok,false);assert.equal(reply.code,'PROBE_DECLINED');
  const after=store.load().checkpoint.world;assert.equal(Object.hasOwn(after,'declinedProbe'),false);assert.equal(after.players.length,1);assert.equal(after.players[0].resources.coins,before.players[0].resources.coins);
  // Only the engagement clock of the sender moves on a declined command, as before 8.3a.
  before.players[0].lastEngagementWallMs=after.players[0].lastEngagementWallMs;before.lastObservedWallMs=after.lastObservedWallMs;assert.deepEqual(after,before);
  assert.equal(engine.publicSnapshot().players.length,1);assert.equal(engine.adminSnapshot().admin.storageReady,true);
 }finally{await engine.close();}
});

test('a fault in the middle of a command freezes the latest save and the partly applied command is never saved or published',async()=>{
 const domains=gameplayDomains(),player={...domains.player};
 player.mine=(w,p)=>{p.resources.coins+=1000;w.players[0].name='Частично';throw new Error('mid-command-sentinel');};
 const file=join(fixture(),'world.sqlite'),store=new SQLiteStore(file);let wall=1_000_000;const engine=await createEngine({store,config,clock:{wallNow:()=>wall,monotonicNow:()=>0},testMode:true,domains:{...domains,player}});
 try{
  await ok(engine.dispatch({kind:'simulator',actorId:'sim:fault',commandId:'sim:fault-join',receivedWallMs:wall},{type:'join',displayName:'Сбой'}));
  await ok(engine.dispatch({kind:'admin',actorId:'admin',commandId:'admin:fault-passive',receivedWallMs:wall+=300},{type:'admin-player-activity',playerId:engine.publicSnapshot().players[0].id,mode:'manual-passive'}));
  const saved=store.saved();assert.equal(saved.kind,'pause');assert.equal(saved.world.players.length,1);
  const reply=await engine.dispatch({kind:'simulator',actorId:'sim:fault',commandId:'sim:fault-mine',receivedWallMs:wall+=300},{type:'mine'});
  assert.equal(reply.code,'STORAGE_UNAVAILABLE');assert.equal(JSON.stringify(reply).includes('mid-command-sentinel'),false);
  const frozen=engine.publicSnapshot();assert.ok(frozen.pauseReasons.includes('storage'));assert.equal(frozen.players[0].name,'Сбой');assert.equal(frozen.players[0].resources.coins,saved.world.players[0].resources.coins);
  assert.equal(engine.adminSnapshot().admin.storageReady,false);assert.equal((await engine.dispatch({kind:'simulator',actorId:'sim:fault',commandId:'sim:fault-status',receivedWallMs:wall+=300},{type:'status'})).code,'STORAGE_UNAVAILABLE');
  await engine.close();assert.deepEqual(store.saved(),saved,'a frozen engine saves nothing, not even on close');
  const reopened=new SQLiteStore(file);try{assert.deepEqual(reopened.load().checkpoint.world,saved.world);assert.equal(reopened.findReceipt('sim:fault-mine'),null);}finally{reopened.close();}
 }finally{await engine.close();}
});

// Review note of P3, settled in P6: after a freeze the store also drops what it accepted since the latest save, so load(), custody and
// receipt lookups show the disk state, as the frozen snapshot does.
test('after a freeze the store shows the latest save: accepted receipts, custody and world changes since it are dropped',async()=>{
 const domains=gameplayDomains(),player={...domains.player},buy=player.buy;
 player.buy=(w,p,c,id,intents,cfg)=>{if(c.catalogId==='rifle'){p.resources.coins+=1000;throw new Error('freeze-sentinel');}return buy(w,p,c,id,intents,cfg);};
 const file=join(fixture(),'world.sqlite'),store=new SQLiteStore(file);let wall=1_000_000;const engine=await createEngine({store,config,clock:{wallNow:()=>wall,monotonicNow:()=>0},testMode:true,domains:{...domains,player}});
 const send=(id,command)=>engine.dispatch({kind:'simulator',actorId:'sim:revert',commandId:'sim:revert-'+id,receivedWallMs:wall+=300},command);
 const adminActivity=(id,mode)=>engine.dispatch({kind:'admin',actorId:'admin',commandId:'admin:revert-'+id,receivedWallMs:wall+=300},{type:'admin-player-activity',playerId:engine.publicSnapshot().players[0].id,mode});
 try{
  await ok(send('join',{type:'join',displayName:'Откат'}));
  const frame=engine.publicSnapshot(),expected={mapId:frame.map.id,phaseId:frame.run.phaseId};
  await ok(engine.dispatch({kind:'admin',actorId:'admin',commandId:'admin:shop',receivedWallMs:wall,expected},shopTeleport(frame)));
  const playerId=frame.players[0].id,coins=config.catalogs.shop.find(offer=>offer.id==='pistol').cost.coins;
  await ok(engine.dispatch({kind:'admin',actorId:'admin',commandId:'admin:fund',receivedWallMs:wall,expected},{type:'admin-player-resources',playerId,delta:{coins}}));
  await ok(adminActivity('passive','manual-passive'));const saved=store.saved();assert.equal(saved.kind,'pause');
  await ok(adminActivity('active','active'));const bought=await ok(send('pistol',{type:'buy',catalogId:'pistol'})),item=bought.data.itemId;
  assert.ok(store.findReceipt('sim:revert-pistol'),'accepted receipt');assert.ok(engine.custody(item).length>=1,'accepted custody');assert.equal(store.load().checkpoint.world.items.length,saved.world.items.length+1);
  assert.equal((await send('rifle',{type:'buy',catalogId:'rifle'})).code,'STORAGE_UNAVAILABLE');
  const accepted=store.load();assert.equal(accepted.checkpoint.revision,saved.revision);assert.deepEqual(accepted.checkpoint.world,saved.world,'load() is the latest save');assert.equal(accepted.identities.length,1);
  assert.equal(store.findReceipt('sim:revert-pistol'),null);assert.equal(store.findReceipt('admin:revert-active'),null);assert.ok(store.findReceipt('admin:revert-passive'),'saved receipts stay');
  assert.deepEqual(engine.custody(item),[],'no custody of the unsaved purchase');assert.deepEqual(store.saved(),saved);
  assert.equal(engine.publicSnapshot().players[0].resources.coins,saved.world.players[0].resources.coins);
 }finally{await engine.close();}
 assert.deepEqual(store.saved().world,(()=>{const reopened=new SQLiteStore(file);try{return reopened.load().checkpoint.world;}finally{reopened.close();}})());
});
