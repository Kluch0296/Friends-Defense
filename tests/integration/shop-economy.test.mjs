import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {moduleAt,fixture,commitWorld as commitWorldBatch} from '../helpers.mjs';
const {SQLiteStore}=await moduleAt('src/infrastructure/sqlite-store.ts'),{createEngine,gameplayDomains}=await moduleAt('tests/foundation-exports.ts'),{loadGameConfig}=await moduleAt('src/domain/config.ts'),{parseRussianCommand}=await moduleAt('src/adapters/command-parser.ts'),{parseDiscordSlash}=await moduleAt('src/adapters/discord-slash.ts');
const {formatCoordinate}=await moduleAt('src/shared/coordinates.ts');
const {marketEntranceCells}=await moduleAt('src/domain/map.ts');
const marketCells=f=>marketEntranceCells(f.world().map);
const arrive=async(f,id)=>{for(let i=0;i<200&&f.me().task;i++)await f.tick();assert.equal(f.me().task,null,id);};
const base=JSON.parse(readFileSync('config/game.json','utf8')),config=loadGameConfig(base);
const PRICE=id=>config.catalogs.shop.find(s=>s.id===id).cost.coins,RATION_HEAL=config.gear.rationHp;
const tickTo=async(f,gameMs)=>{for(let i=0;i<150&&f.engine.publicSnapshot().gameMs<gameMs;i++)await f.tick();assert.equal(f.engine.publicSnapshot().gameMs,gameMs);};
// Same durable commit path as the Discord loop tests: one checkpoint with item locations and the given custody rows.
function commitWorld(store,world,custodyInserts=[]){const old=store.load().checkpoint;commitWorldBatch(store,world,{expectedRevision:old.revision,custodyInserts});store.save('stage');}
async function shop({config:cfg=config,domains=gameplayDomains()}={}){
 const file=join(fixture(),'world.sqlite');let wall=1000000,mono=0,store=new SQLiteStore(file),custodyN=0;const clock={wallNow:()=>wall,monotonicNow:()=>mono};
 let engine=await createEngine({store,config:cfg,clock,testMode:true,domains});
 const say=(text,id,actor='a')=>{const {width,height}=engine.publicSnapshot().map;const c=parseRussianCommand(text,width,height);assert.equal('code' in c&&!('type' in c),false,text);wall+=300;return engine.dispatch({kind:'simulator',actorId:'sim:'+actor,commandId:'sim:'+id,receivedWallMs:wall},c);};
 const dispatchCommand=(command,id,actor='a')=>{wall+=300;return engine.dispatch({kind:'simulator',actorId:'sim:'+actor,commandId:'sim:'+id,receivedWallMs:wall},command);};
 const admin=(operation,id)=>{
  const frame=engine.publicSnapshot(),expected={mapId:frame.map.id,phaseId:frame.run.phaseId};
  return engine.dispatch({kind:'admin',actorId:'admin',commandId:'admin:'+id,receivedWallMs:wall,expected},operation);
 };
 const tick=async(k=1)=>{for(let i=0;i<k;i++){mono+=50;wall+=50;await engine.advance(wall,mono);}};
 const me=()=>engine.publicSnapshot().players[0];
 const world=()=>store.load().checkpoint.world;
 const reopen=async()=>{await engine.close();store=new SQLiteStore(file);engine=await createEngine({store,config:cfg,clock,testMode:true,domains});};
 // Fixture edit: the admin-side world change plus crafted custody rows, committed durably, then the engine is rebuilt as in reopen.
 const edit=async fn=>{await engine.close();const s=new SQLiteStore(file);try{const w=s.load().checkpoint.world;const custody=fn(w)??[];commitWorld(s,w,custody);}finally{s.close();}store=new SQLiteStore(file);engine=await createEngine({store,config:cfg,clock,testMode:true,domains});};
 const crafted=(w,item,to,cause,custody)=>{custody.push({id:'custody_fx_'+(++custodyN),itemId:item.id,ownerId:item.ownerId,from:structuredClone(item.location),to:structuredClone(to),actorId:'admin-fixture',cause,gameMs:w.gameMs,wallMs:w.lastObservedWallMs});item.location=structuredClone(to);};
 // 8.3a (T4): custody moves are accepted in memory; the file is read right after a save with the test's own store.
 const readOnly=()=>{store.save('stage');return new DatabaseSync(file,{readOnly:true});};
 const custodyRows=itemId=>{const db=readOnly();try{return db.prepare('SELECT json FROM custody_events WHERE itemId=? ORDER BY rowid').all(itemId).map(r=>JSON.parse(r.json));}finally{db.close();}};
 const custodyCount=()=>{const db=readOnly();try{return Number(db.prepare('SELECT count(*) n FROM custody_events').get().n);}finally{db.close();}};
 const snapshotOf=()=>({resources:engine.publicSnapshot().players.map(p=>p.resources),items:world().items});
 return {file,say,dispatchCommand,admin,tick,me,world,reopen,edit,crafted,custodyRows,custodyCount,snapshotOf,get engine(){return engine;},get store(){return store;}};
}
async function walkTo(f,cell,id){
 const result=await f.say('!'+formatCoordinate(cell),id);
 assert.ok(['MOVING','ALREADY_THERE'].includes(result.code),result.message);
 const {gameMs}=f.engine.publicSnapshot();
 const due=f.me().task?.dueGameMs??gameMs;
 for(let i=0;i<=Math.ceil((due-gameMs+250)/50)&&f.me().task;i++)await f.tick();
 assert.equal(f.me().task,null);
 assert.deepEqual(f.me().position,{x:cell.x+.5,y:cell.y+.5});
}
const shopStation=f=>f.engine.publicSnapshot().map.stations.find(s=>s.kind==='shop');
const walkToShop=(f,id='walk-to-shop')=>walkTo(f,shopStation(f).cell,id);
async function start(f,{atShop=true}={}){
 assert.equal((await f.say('!старт','join')).ok,true);
 assert.equal((await f.admin({type:'admin-time',speed:5},'speed')).ok,true);
 if(atShop)await walkToShop(f);
}
const byId=(a,b)=>a[0].localeCompare(b[0]);
const textOf=r=>[r.message,...(r.data?.textPages??[])].join('\n');

const statusRow=(text,key,value)=>text.split("\n").some(l=>{const cells=l.split("|");return cells.length===2&&cells[0].trim()===key&&cells[1].trim()===value;});
test('buying fifteen medkits is atomic, safe, location-gated, and idempotent',async()=>{
 const f=await shop();
 try{
  await start(f,{atShop:false});

  for(const qty of ['0','-1','1.5','1e3','9007199254740992'])assert.equal(parseRussianCommand('!купить аптечка '+qty).code,'INVALID_COMMAND');
  await walkToShop(f);
  const total=PRICE('medkit')*15;
  await f.edit(w=>{w.players[0].resources.coins=total-1;});
  const before=f.snapshotOf(),custody=f.custodyCount();
  const lack=await f.say('!купить аптечка 15','lack');
  assert.equal(lack.code,'INSUFFICIENT_RESOURCES');assert.equal(lack.data.required.coins,total);
  assert.equal((await f.say('!купить пистолет 2','bulk-weapon')).code,'INVALID_QUANTITY');
  assert.equal((await f.say('!купить аптечка '+Number.MAX_SAFE_INTEGER,'overflow-price')).code,'INVALID_QUANTITY');
  assert.deepEqual(f.snapshotOf(),before);assert.equal(f.custodyCount(),custody);
  assert.equal((await f.admin({type:'admin-player-resources',playerId:f.me().id,delta:{coins:1}},'fund')).ok,true);
  const pack=await f.say('!купить аптечка 15','pack');
  assert.equal(pack.code,'PURCHASED');assert.match(pack.message,/×15/);
  assert.deepEqual(await f.say('!купить аптечка 15','pack'),pack);
  assert.deepEqual(f.me().resources,{...before.resources[0],coins:0,medkits:before.resources[0].medkits+15});
  assert.deepEqual(f.world().items,before.items);assert.equal(f.custodyCount(),custody);
  await f.edit(w=>{w.players[0].resources={coins:total,ore:0,medkits:Number.MAX_SAFE_INTEGER-14};});
  const nearCap=f.snapshotOf();
  assert.equal((await f.say('!купить аптечка 15','overflow-pouch')).code,'INVALID_QUANTITY');
  assert.deepEqual(f.snapshotOf(),nearCap);
 }finally{await f.engine.close();}
});

test('repeat self-heal survives restart and pause, then chains to full HP',async()=>{
 const f=await shop(),player=()=>f.world().players[0];
 try{
  await start(f,{atShop:false});
  assert.equal(player().selfHealOrder,undefined,'an older profile needs no order field');
  await f.edit(w=>{const p=w.players[0];p.hp=p.maxHp-2*RATION_HEAL-1;p.resources.medkits=4;});
  assert.equal((await f.say('!аптечка','manual')).code,'TASK_STARTED');
  const task=structuredClone(player().task);
  assert.equal((await f.say('!лечиться','order')).code,'SELF_HEAL_ORDER_SET');
  assert.equal((await f.say('!аптечка','still-applying')).code,'ALREADY_ACTIVE');
  assert.equal(player().resources.medkits,3);
  await f.reopen();
  assert.equal(player().selfHealOrder,true);assert.deepEqual(player().task,task);
  await f.admin({type:'admin-time',paused:true},'pause-order');
  await f.tick(30);
  assert.equal(player().resources.medkits,3);assert.equal(player().hp,player().maxHp-2*RATION_HEAL-1);
  await f.admin({type:'admin-time',paused:false},'resume-order');
  const activity=player().lastEngagementWallMs;
  await tickTo(f,task.dueGameMs);
  assert.equal(player().task.startedGameMs,task.dueGameMs);
  assert.equal(player().resources.medkits,2);assert.equal(player().hp,player().maxHp-RATION_HEAL-1);
  await tickTo(f,task.dueGameMs+2*config.tasks.healGameMs);
  assert.equal(player().resources.medkits,1);assert.equal(player().hp,player().maxHp);
  assert.equal(player().selfHealOrder,undefined);assert.equal(player().task,null);
  assert.equal(player().lastEngagementWallMs,activity,'background uses did not refresh activity');
 }finally{await f.engine.close();}
});

test('repeat self-heal works in TD and stops on empty, cancel, leave, wound or defeat',async()=>{
 const f=await shop();
 const player=()=>f.world().players[0];
 try{
  await start(f,{atShop:false});
  const injure=async(medkits=2)=>f.edit(w=>{const p=w.players[0];p.hp=1;p.resources.medkits=medkits;p.cooldowns={};});
  await injure();
  assert.equal((await f.say('!лечиться','start-order')).code,'SELF_HEAL_ORDER_SET');
  assert.equal(player().hp,1);assert.equal(player().resources.medkits,1);
  assert.equal((await f.admin({type:'admin-phase',action:'td'},'to-td')).ok,true);
  assert.equal((await f.say('!лечиться','td-order')).code,'SELF_HEAL_ORDER_SET');
  let task=player().task;
  assert.equal(task.targetId,player().id);
  await tickTo(f,task.dueGameMs);
  task=player().task;
  assert.equal(player().selfHealOrder,true,'last charge is reserved for the second application');
  assert.equal(player().resources.medkits,0);assert.equal(player().hp,1+RATION_HEAL);
  await tickTo(f,task.dueGameMs);
  assert.equal(player().hp,1+2*RATION_HEAL);
  assert.equal(player().resources.medkits,0);assert.equal(player().selfHealOrder,undefined);
  assert.equal((await f.admin({type:'admin-phase',action:'hero'},'to-hd')).ok,true);
  assert.equal((await f.admin({type:'admin-enemy-spawn',kind:'runner',count:1},'keep-hd')).ok,true);
  await injure();
  assert.equal((await f.say('!лечиться','before-cancel')).ok,true);
  assert.equal((await f.say('!отмена','cancel-order')).code,'CANCELED');
  assert.equal(player().selfHealOrder,undefined);assert.equal(player().task,null);assert.equal(player().resources.medkits,2);
  await injure();
  assert.equal((await f.say('!лечиться','before-leave')).ok,true);
  assert.equal((await f.say('!выйти','leave-order')).code,'LEAVE_SCHEDULED');
  assert.equal(player().selfHealOrder,true);
  assert.equal((await f.admin({type:'admin-run',action:'win'},'prep-after-leave')).ok,true);
  assert.equal(player().joined,false);
  assert.equal(player().selfHealOrder,undefined);
  assert.equal((await f.say('!старт','rejoin')).ok,true);
  assert.equal((await f.admin({type:'admin-phase',action:'hero'},'reenter-hd')).ok,true);
  await injure();
  assert.equal((await f.say('!лечиться','before-wound')).ok,true);
  assert.equal((await f.admin({type:'admin-player-wound',playerId:player().id},'wound')).ok,true);
  assert.equal(player().selfHealOrder,undefined);assert.equal(player().lifeState,'wounded');
  assert.equal((await f.admin({type:'admin-player-revive',playerId:player().id},'revive')).ok,true);
  await injure();
  assert.equal((await f.say('!лечиться','before-defeat')).ok,true);
  assert.equal((await f.admin({type:'admin-hull-health',target:'core',hp:0},'defeat')).ok,true);
  assert.equal(player().selfHealOrder,undefined);assert.equal(f.engine.publicSnapshot().run.phase,'preparation');
 }finally{await f.engine.close();}
});

test('repeat self-heal starts before the first tick on reactivation and respects an admin pause',async()=>{
 const f=await shop();
 const player=()=>f.world().players[0];
 try{
  await start(f,{atShop:false});
  await f.edit(w=>{w.players[0].hp=1;w.players[0].resources.medkits=3;});
  await f.admin({type:'admin-player-activity',playerId:player().id,mode:'auto-passive'},'inactive');
  const before=f.engine.publicSnapshot();assert.deepEqual(before.pauseReasons,['no-active-players']);
  assert.equal((await f.say('!лечиться','wake-with-heal')).ok,true);
  assert.equal(f.engine.publicSnapshot().gameMs,before.gameMs);
  assert.equal(player().hp,1);assert.equal(player().resources.medkits,2);
  assert.equal(player().task.startedGameMs,before.gameMs);
  assert.equal((await f.say('!отмена','stop-awakened-heal')).code,'CANCELED');
  await f.admin({type:'admin-time',paused:true},'paused');
  assert.equal((await f.say('!лечиться','admin-paused-order')).ok,true);
  assert.equal(player().hp,1);assert.equal(player().resources.medkits,2);
  const pausedHeal=structuredClone(player().task);
  await f.tick(30);
  assert.equal(player().hp,1);assert.deepEqual(player().task,pausedHeal);
  await f.admin({type:'admin-player-heal',playerId:player().id},'fill-hp');
  assert.equal(player().hp,player().maxHp);assert.equal(player().selfHealOrder,undefined);
  assert.equal(player().task,null);assert.equal(player().resources.medkits,3);
 }finally{await f.engine.close();}
});

test('repeat self-heal can start during a repeating camp order',async()=>{
 const f=await shop();
 try{
  await start(f,{atShop:false});
  await f.edit(w=>{const p=w.players[0];p.hp=p.maxHp-60;});
  assert.equal((await f.say('!руда','start-mine')).ok,true);
  assert.equal(f.world().players[0].campOrder.type,'mine');
  assert.ok(f.me().task);
  assert.equal((await f.say('!лечиться','heal-during-mine')).code,'SELF_HEAL_ORDER_SET');
  const task=f.me().task;
  assert.equal(task.kind,'heal');
  assert.equal(task.targetId,f.me().id);
  await tickTo(f,task.dueGameMs);
  assert.equal(f.me().hp,f.me().maxHp);
  assert.equal(f.world().players[0].selfHealOrder,undefined);
 }finally{await f.engine.close();}
});

test('a self-heal order replaces an allied heal even while paused',async()=>{
 const f=await shop();
 try{
  await start(f,{atShop:false});
  assert.equal((await f.say('!старт','join-patient','b')).ok,true);
  assert.equal((await f.say('!медик','role')).ok,true);
  await f.edit(w=>{
   const [medic,patient]=w.players;
   patient.position={...medic.position};patient.hp=320;
   medic.hp=450;medic.resources.medkits=2;
  });
  assert.equal((await f.say('!лечить','start-ally')).code,'TASK_STARTED');
  assert.equal(f.me().task.targetId,f.world().players[1].id);
  await f.admin({type:'admin-time',paused:true},'pause-ally');
  assert.equal((await f.say('!лечиться','switch-to-self')).code,'SELF_HEAL_ORDER_SET');
  assert.equal(f.me().task.targetId,f.me().id);
  assert.equal(f.world().players[0].medicalOrder,undefined);
  assert.equal(f.me().resources.medkits,1);
  await f.tick(30);
  assert.equal(f.me().hp,450);
  await f.admin({type:'admin-time',paused:false},'resume-self');
  await tickTo(f,f.me().task.dueGameMs);
  assert.equal(f.me().hp,500);assert.equal(f.me().resources.medkits,1);
  assert.equal(f.world().players[1].hp,320);
 }finally{await f.engine.close();}
});

test('repeat self-heal refuses when a custom config omits single-use medkits',async()=>{
 const raw=structuredClone(base);raw.catalogs.actions=raw.catalogs.actions.filter(a=>a.commandType!=='use-consumable');
 const f=await shop({config:loadGameConfig(raw)});
 try{
  await start(f,{atShop:false});await f.edit(w=>{w.players[0].hp=1;});
  const before=f.snapshotOf();
  assert.equal((await f.say('!лечиться','missing-action')).code,'CAPABILITY_UNAVAILABLE');
  assert.deepEqual(f.snapshotOf(),before);assert.equal(f.world().players[0].selfHealOrder,undefined);
 }finally{await f.engine.close();}
});

test('shop: lock, funds, unknown and replay refusals leave wallet and items unchanged; armor, medkit and rations buy once',async()=>{
 const f=await shop();
 try{
  await start(f);
  const before=f.snapshotOf(),c0=f.custodyCount();
  const shotgunRefusal=await f.say('!купить дробовик','lock1');assert.equal(shotgunRefusal.ok,false);assert.equal(shotgunRefusal.code,'LOCKED_ITEM');assert.ok(shotgunRefusal.message.includes('стрельба 3 ранга'));
  assert.deepEqual(f.snapshotOf(),before);assert.equal(f.custodyCount(),c0);
  for(const [text,id,code] of [['!купить винтовка','lock2','LOCKED_ITEM'],['!купить сувенир','lock3','ITEM_UNAVAILABLE']]){const r=await f.say(text,id);assert.equal(r.ok,false,text);assert.equal(r.code,code,text);assert.deepEqual(f.snapshotOf(),before,text);assert.equal(f.custodyCount(),c0,text);}
  const armor=await f.say('!купить броня','buy-armor');assert.equal(armor.ok,true);assert.equal(armor.code,'PURCHASED');assert.ok(armor.data.itemId);
  const armorId=armor.data.itemId;
  assert.equal(f.me().resources.coins,85);assert.equal(f.me().resources.ore,2);assert.equal(f.me().resources.medkits,1);
  const armorItem=f.world().items.find(i=>i.id===armorId);assert.equal(armorItem.catalogId,'armor');assert.equal(armorItem.ownerId,f.me().id);assert.deepEqual(armorItem.location,{kind:'equipped',playerId:f.me().id,slot:'armor'});// run28: bought armor is equipped at once
  const armorRows=f.custodyRows(armorId);assert.equal(armorRows.length,2);assert.equal(armorRows[0].from,null);assert.equal(armorRows[0].cause,'purchase');assert.equal(armorRows.at(-1).cause,'equip');
  const replay=await f.say('!купить броня','buy-armor');assert.deepEqual(replay,armor);
  assert.equal(f.me().resources.coins,85);assert.equal(f.me().resources.ore,2);assert.equal(f.world().items.filter(i=>i.catalogId==='armor').length,1);
  const medkit=await f.say('!купить аптечка','buy-medkit');assert.equal(medkit.code,'PURCHASED');assert.equal(medkit.data.itemId,undefined);
  assert.equal(f.me().resources.medkits,2);assert.equal(f.me().resources.coins,85-PRICE('medkit'));assert.equal(f.world().items.length,before.items.length+1);
  const cMedkits=f.custodyCount();assert.equal((await f.say('!купить аптечка','medkit2')).code,'PURCHASED');
  assert.equal(f.me().resources.medkits,3);assert.equal(f.world().items.some(i=>i.catalogId==='medkit'),false);assert.equal(f.custodyCount(),cMedkits);assert.ok(statusRow(textOf(await f.say('!статус','medkit-status')),'Аптечки','3'));
  const retired=await f.say('!купить рацион','ration-retired');assert.equal(retired.ok,false,'the ration is merged into the medkit and is no longer sold');assert.equal(f.me().resources.medkits,3);
  assert.equal(f.me().resources.coins,85-2*PRICE('medkit'));
  await f.edit(w=>{w.players[0].resources.coins=30;return [];}); // below the cheapest affordable weapon, so the next purchase lacks funds
  const beforeLack=f.snapshotOf(),cLack=f.custodyCount();
  const lack=await f.say('!купить пистолет','lack1');assert.equal(lack.ok,false);assert.equal(lack.code,'INSUFFICIENT_RESOURCES');assert.equal(lack.data.required.coins,280);assert.equal(lack.data.available.coins,30);
  assert.deepEqual(f.snapshotOf(),beforeLack);assert.equal(f.custodyCount(),cLack);
  await f.reopen();
  assert.deepEqual({coins:f.me().resources.coins,ore:f.me().resources.ore,medkits:f.me().resources.medkits},{coins:30,ore:2,medkits:3});
  assert.equal(f.world().items.find(i=>i.id===armorId).location.kind,'equipped');
  assert.equal(f.world().players[0].resources.medkits,3);
  // Schema 5 (8.3a, T2): item locations live only in world.items[].location; there is no projection to compare.
  assert.deepEqual(await f.say('!купить броня','buy-armor'),armor);
  assert.equal(f.world().items.filter(i=>i.catalogId==='armor').length,1);
 }finally{await f.engine.close();}
});

test('shop: equip every family through Russian and slash syntax; buy shotgun and rifle after a converted-profile unlock re-check',async()=>{
 const f=await shop();
 try{
  await start(f);
  const wallet={coins:4000,ore:80,medkits:1};
  await f.edit(w=>{const p=w.players[0];p.skills.shooting=7;p.unlocks=['pistol'];p.resources={...wallet};return [];});
  assert.deepEqual(f.me().actions.find(a=>a.commandType==='buy').targets.map(t=>t.id),['rifle']);
  const shotgun=await f.say('!купить дробовик','s1');assert.equal(shotgun.code,'PURCHASED');
  assert.ok(f.me().unlocks.includes('shotgun')&&f.me().unlocks.includes('rifle'));
  const rifle=await f.say('!купить винтовка','s2');assert.equal(rifle.code,'PURCHASED');
  assert.equal((await f.say('!купить автомат','s-auto')).code,'PURCHASED');
  assert.equal((await f.say('!оружие автомат','s-equip-auto')).code,'ALREADY_EQUIPPED');
  assert.equal(f.me().combat.weaponKind,'automatic');assert.equal(f.me().combat.intervalGameMs,450);
  const armor=await f.say('!купить броня','s3');assert.equal(armor.code,'PURCHASED');
  const remaining={...wallet};
  for(const id of ['shotgun','rifle','automatic','armor']){
   const {cost}=config.catalogs.shop.find(offer=>offer.id===id);
   remaining.coins-=cost.coins;
   remaining.ore-=cost.ore;
  }
  assert.deepEqual(f.me().resources,remaining);
  const starterId=f.world().items.find(i=>i.starter).id;
  const eqShotgun=await f.say('!оружие дробовик','e1');assert.equal(eqShotgun.code,'EQUIPPED');
  assert.equal(f.me().weapon.catalogId,'shotgun');
  assert.equal(f.me().combat.weaponKind,'shotgun');assert.equal(f.me().combat.damage,8*(1+0.02*7));assert.equal(f.me().combat.rangeCells,2.5);assert.equal(f.me().combat.intervalGameMs,1400);assert.equal(f.me().combat.maxTargets,3);
  assert.equal(f.world().items.find(i=>i.id===starterId).location.kind,'inventory');
  const starterRows=f.custodyRows(starterId),lastStarter=starterRows.at(-1);assert.equal(lastStarter.cause,'unequip');assert.equal(lastStarter.from.kind,'equipped');assert.equal(lastStarter.to.kind,'inventory');
  const slashRifle=parseDiscordSlash('weapon',[{name:'selector',type:3,value:'винтовка'}]);assert.equal(slashRifle.type,'equip');
  const eqRifle=await f.dispatchCommand(slashRifle,'slash-rifle');assert.equal(eqRifle.code,'EQUIPPED');
  assert.equal(f.me().weapon.catalogId,'rifle');assert.equal(f.me().combat.damage,28*(1+0.02*7));assert.equal(f.me().combat.rangeCells,6.5);assert.equal(f.me().combat.maxTargets,1);
  assert.equal(f.world().items.find(i=>i.id===shotgun.data.itemId).location.kind,'inventory');
  const eqArmor=await f.say('!экипировать броня','ea1');assert.equal(eqArmor.code,'ALREADY_EQUIPPED');assert.equal(f.me().combat.incomingDamageMultiplier,0.85);
  const beforeAgain=f.snapshotOf();
  const again=await f.say('!экипировать броня','ea2');assert.equal(again.code,'ALREADY_EQUIPPED');assert.deepEqual(f.snapshotOf(),beforeAgain);
  const slashArmor=parseDiscordSlash('equip',[{name:'selector',type:3,value:armor.data.itemId}]);
  const slashAgain=await f.dispatchCommand(slashArmor,'slash-armor');assert.equal(slashAgain.code,'ALREADY_EQUIPPED');assert.deepEqual(f.snapshotOf(),beforeAgain);
  const pistol0=await f.say('!купить пистолет','bp0');assert.equal(pistol0.code,'PURCHASED');const pistol=await f.say('!купить пистолет','bp1');assert.equal(pistol.code,'PURCHASED');assert.equal(f.world().items.find(i=>i.id===pistol0.data.itemId).location.kind,'inventory');
  const beforeAmbiguous=f.snapshotOf();
  const ambiguous=await f.say('!оружие пистолет','amb1');assert.equal(ambiguous.ok,false);assert.equal(ambiguous.code,'AMBIGUOUS_TARGET');
  assert.deepEqual(ambiguous.data.targets.map(t=>t.id).sort(),[starterId,pistol0.data.itemId].sort());
  assert.deepEqual(f.snapshotOf(),beforeAmbiguous);
  assert.equal((await f.say('!экипировать '+pistol0.data.itemId,'ep1')).code,'EQUIPPED');
  assert.equal((await f.say('!экипировать '+starterId,'ep2')).code,'EQUIPPED');
  assert.equal(f.world().items.find(i=>i.id===pistol.data.itemId).location.kind,'inventory');
  assert.equal(f.world().items.find(i=>i.id===starterId).location.kind,'equipped');
  assert.equal((await f.say('!купить аптечка','br1')).code,'PURCHASED');
  assert.equal((await f.say('!экипировать аптечка','er1')).code,'ITEM_UNAVAILABLE');
  const slots=f.world().items.filter(i=>i.location.kind==='equipped').map(i=>i.location.slot);
  assert.equal(new Set(slots).size,slots.length);
  const pre={weapon:f.me().weapon,combat:f.me().combat};
  await f.reopen();
  assert.deepEqual({weapon:f.me().weapon,combat:f.me().combat},pre);
  assert.equal(f.world().items.filter(i=>i.location.kind==='equipped').length,slots.length);
 }finally{await f.engine.close();}
});

test('items: foreign rescue, own storage, lost and carried-by-another refusals are server-side and change nothing',async()=>{
 const f=await shop();
 try{
  assert.equal((await f.say('!старт','join-a','a')).ok,true);assert.equal((await f.say('!старт','join-b','b')).ok,true);
  assert.equal((await f.admin({type:'admin-time',speed:5},'speed')).ok,true);
  await walkToShop(f);
  await f.edit(w=>{const a=w.players[0];a.skills.shooting=7;a.resources.coins=3000;a.resources.ore=50;return [];});
  const rifle=await f.say('!купить винтовка','ra','a');assert.equal(rifle.code,'PURCHASED');
  const shotgun=await f.say('!купить дробовик','sa','a');assert.equal(shotgun.code,'PURCHASED');
  const pistol=await f.say('!купить пистолет','pa','a');assert.equal(pistol.code,'PURCHASED');
  const A=f.world().players[0].id,B=f.world().players[1].id;
  const starterA=f.world().items.find(i=>i.starter&&i.ownerId===A).id;
  assert.equal((await f.say('!купить аптечка','ra1','a')).code,'PURCHASED');
  await f.edit(w=>{w.players[1].hp=50;w.players[1].resources.medkits=0;const out=[];const item=id=>w.items.find(i=>i.id===id);
   f.crafted(w,item(rifle.data.itemId),{kind:'storage',playerId:A},'storage-fixture',out);
   f.crafted(w,item(shotgun.data.itemId),{kind:'rescued',carrierId:B,battleId:'battle_fixture'},'rescue-fixture',out);
   f.crafted(w,item(pistol.data.itemId),{kind:'lost',eventId:'lost_fixture'},'lost-fixture',out);
   return out;});
  const snap=f.snapshotOf(),c0=f.custodyCount();
  const refuse=async(text,id,actor,code)=>{const r=await f.say(text,id,actor);assert.equal(r.ok,false,text);assert.equal(r.code,code,text);assert.deepEqual(f.snapshotOf(),snap,text);assert.equal(f.custodyCount(),c0,text);return r;};
  await refuse('!экипировать '+rifle.data.itemId,'x1','a','ITEM_UNAVAILABLE');
  await refuse('!оружие винтовка','x2','a','ITEM_UNAVAILABLE');
  await refuse('!экипировать '+shotgun.data.itemId,'x3','a','ITEM_UNAVAILABLE');
  await refuse('!экипировать '+pistol.data.itemId,'x4','a','ITEM_UNAVAILABLE');
  await refuse('!экипировать '+shotgun.data.itemId,'x5','b','FOREIGN_ITEM');
  await refuse('!оружие дробовик','x6','b','FOREIGN_ITEM');
  await refuse('!экипировать '+starterA,'x7','b','FOREIGN_ITEM');
  await refuse('!использовать аптечка','x8','b','ITEM_UNAVAILABLE');
  assert.equal(f.world().players[1].hp,50);assert.equal(f.world().players[0].resources.medkits,2);
  for(const [k,command] of [{type:'sell',itemId:rifle.data.itemId},{type:'transfer',itemId:shotgun.data.itemId,to:B},{type:'equip',selector:shotgun.data.itemId,ownerId:B}].entries()){
   const r=await f.dispatchCommand(command,'forge'+k,'a');assert.equal(r.ok,false);assert.equal(r.code,'INVALID_COMMAND');
  }
  assert.deepEqual(f.snapshotOf(),snap);assert.equal(f.custodyCount(),c0);
  await f.reopen();
  const items=f.world().items;
  for(const it of items)assert.deepEqual(f.custodyRows(it.id).at(-1).to,it.location,it.id);
  assert.equal(items.find(i=>i.id===rifle.data.itemId).ownerId,A);assert.equal(items.find(i=>i.id===shotgun.data.itemId).ownerId,A);
  const invB=await f.say('!инвентарь','inv-b','b');const textB=textOf(invB);
  const shotgunAt=textB.indexOf(shotgun.data.itemId);assert.ok(shotgunAt>=0,'B inventory lists the carried shotgun');assert.ok(textB.slice(shotgunAt,shotgunAt+400).includes('(чужой груз)'));
  const invA=await f.say('!инвентарь','inv-a','a');const textA=textOf(invA);
  const rifleAt=textA.indexOf(rifle.data.itemId);assert.ok(rifleAt>=0);{const n=textA.split('\n').find(l=>l.includes('`'+rifle.data.itemId+'`')).slice(1).split(':')[0];assert.match(textA.split('\n').find(l=>l.trimStart().startsWith(n+' | ')),/\| хранилище +\|/);}
 }finally{await f.engine.close();}
});

test('medkit on oneself reserves one charge for five seconds with no cooldown or item',async()=>{
 const f=await shop();
 try{
  await start(f);
  assert.equal((await f.say('!купить аптечка','r1')).code,'PURCHASED');
  assert.equal((await f.say('!купить аптечка','r2')).code,'PURCHASED');
  const charges=()=>f.world().players[0].resources.medkits;
  const action=()=>f.me().actions.find(a=>a.commandType==='use-consumable');
  assert.equal(charges(),3);const c0=f.custodyCount(),items0=f.world().items.length;
  const full=await f.say('!использовать аптечка','u0');assert.equal(full.code,'NO_TARGET');assert.equal(charges(),3);
  await f.edit(w=>{const p=w.players[0];p.hp=70;p.cooldowns['use-consumable']=w.gameMs+20000;});
  const used=await f.say('!аптечка','u1');assert.equal(used.code,'TASK_STARTED');assert.equal(f.me().hp,70);assert.equal(charges(),2);
  const task=f.me().task;
  assert.equal(task.dueGameMs-task.startedGameMs,5000);
  assert.equal(action().remainingCooldownGameMs,0);
  const duplicate=await f.say('!использовать аптечка','u2');assert.equal(duplicate.code,'ALREADY_ACTIVE');
  assert.equal(f.me().task.id,task.id);assert.equal(charges(),2);
  await tickTo(f,task.dueGameMs-250);
  assert.equal(f.me().hp,70);
  await tickTo(f,task.dueGameMs);
  assert.equal(f.me().hp,70+RATION_HEAL);
  assert.equal((await f.say('!использовать аптечка','u3')).code,'TASK_STARTED');
  await tickTo(f,f.me().task.dueGameMs);
  assert.equal(f.me().hp,70+2*RATION_HEAL);assert.equal(charges(),1);
  assert.equal(f.custodyCount(),c0);assert.equal(f.world().items.length,items0);
  await f.edit(w=>{const p=w.players[0];p.hp=p.maxHp-1;});
  assert.equal((await f.say('!использовать аптечка','u4')).code,'TASK_STARTED');
  await tickTo(f,f.me().task.dueGameMs);
  assert.equal(f.me().hp,f.me().maxHp);
  assert.equal((await f.say('!использовать аптечка','u5')).code,'NO_TARGET');
  assert.deepEqual(parseRussianCommand('!использовать field-ration'),parseRussianCommand('!использовать аптечка'));
  assert.ok(statusRow(textOf(await f.say('!статус','st1')),'Аптечки','0'));
 }finally{await f.engine.close();}
});

test('a save from before the medkit/ration merge folds its field-ration charges into medkits once, durably',async()=>{
 const f=await shop();
 try{
  await start(f);
  const before=f.me().resources.medkits;
  await f.edit(w=>{w.players[0].consumables={'field-ration':2};return [];}); // the engine rebuild folds the legacy charges on load
  assert.equal(f.me().resources.medkits,before+2);assert.equal(f.world().players[0].resources.medkits,before+2);assert.equal(f.world().players[0].consumables?.['field-ration'],undefined);
  await f.reopen();assert.equal(f.world().players[0].resources.medkits,before+2,'a second load folds nothing again');
  await f.edit(w=>{w.players[0].hp=50;return [];});
  assert.equal((await f.say('!аптечка','legacy-use')).code,'TASK_STARTED');assert.equal(f.me().resources.medkits,before+1);
  await tickTo(f,f.me().task.dueGameMs);
  assert.equal(f.me().hp,50+RATION_HEAL);
 }finally{await f.engine.close();}
});

test('shop: purchase keeps the current task; capacity and unlock-refresh refusals roll back',async()=>{
 const f=await shop();
 try{
  await start(f);
  assert.equal((await f.say('!тир','tk1')).ok,true);assert.equal(f.me().resources.coins,160);
  const taskId=f.me().task.id;
  const armor=await f.say('!купить броня','tk2');assert.equal(armor.code,'PURCHASED');
  assert.equal(f.me().resources.coins,85);assert.equal(f.me().task.id,taskId);
  assert.equal((await f.say('!отмена','tk3')).ok,true);assert.equal(f.me().resources.coins,85);
  await f.edit(w=>{const p=w.players[0];p.skills.shooting=3;p.unlocks=['pistol'];p.resources.coins=0;return [];});
  const short=await f.say('!купить дробовик','tk4');assert.equal(short.ok,false);assert.equal(short.code,'INSUFFICIENT_RESOURCES');
  assert.deepEqual(f.world().players[0].unlocks,['pistol']);
  await f.edit(w=>{w.players[0].resources.coins=10000;w.players[0].resources.ore=20;return [];});
  const shotgun=await f.say('!купить дробовик','tk5');assert.equal(shotgun.code,'PURCHASED');
  assert.ok((textOf(shotgun).split('Открыто:')[1]??'').includes('Дробовик'));
  const myId=f.me().id,owned=()=>f.world().items.filter(i=>i.ownerId===myId&&i.location.kind!=='lost').length;
  for(let k=0;owned()<20;k++)assert.equal((await f.say('!купить пистолет','tp'+k)).code,'PURCHASED');
  assert.equal(owned(),20);
  const full=f.snapshotOf(),cFull=f.custodyCount();
  const capacity=await f.say('!купить пистолет','tcap');assert.equal(capacity.ok,false);assert.equal(capacity.code,'CAPACITY_EXCEEDED');
  assert.deepEqual(f.snapshotOf(),full);assert.equal(f.custodyCount(),cFull);
  assert.equal((await f.say('!купить аптечка','trat')).code,'PURCHASED');
 }finally{await f.engine.close();}
});

test('shop: one buy command walks to the nearest entrance and buys in Preparation and Hero Defense',async()=>{
 const f=await shop();
 const finishTrip=async()=>{
  for(let i=0;i<200&&f.world().players[0].task?.purchase;i++)await f.tick();
  assert.equal(f.world().players[0].task?.purchase,undefined);
 };
 try{
  await start(f,{atShop:false});
  const catalog=await f.say('!магазин','remote-catalog');
  assert.match(textOf(catalog),/И23, Й23, К23/);
  assert.equal(f.me().actions.find(a=>a.commandType==='buy').available,true);
  await walkTo(f,{x:12,y:22},'east-of-shop');
  const before=f.snapshotOf(),anchor=f.world().players[0].defenseAnchor;
  const routed=await f.say('!купить броня','walk-buy-armor');
  assert.equal(routed.code,'PURCHASE_ROUTED');assert.match(routed.message,/К23/);
  await f.tick(2);
  assert.deepEqual(f.snapshotOf(),before);
  await f.reopen();
  const notices=[];
  f.engine.subscribeTaskNotices(notice=>notices.push(notice));
  assert.deepEqual(await f.say('!купить броня','walk-buy-armor'),routed);
  await finishTrip();
  assert.deepEqual(f.me().position,{x:11.5,y:22.5});
  assert.deepEqual(f.world().players[0].defenseAnchor,anchor);
  const armor=f.me().inventory.find(i=>i.catalogId==='armor');
  assert.equal(armor.equipped,true);
  assert.equal(f.me().resources.coins,before.resources[0].coins-PRICE('armor'));
  assert.deepEqual(f.custodyRows(armor.id).map(r=>r.cause),['purchase','equip']);
  assert.equal(notices.length,1);assert.equal(notices[0].taskId,routed.data.entityId);assert.match(notices[0].message,/Куплено:/);

  const entry=f.engine.publicSnapshot().map.entryCells[0];
  await walkTo(f,entry,'leave-shop');
  assert.equal((await f.admin({type:'admin-phase',action:'hero'},'enter-hd')).ok,true);
  const kind=config.combat.enemies[0].kind;
  assert.equal((await f.admin({type:'admin-enemy-spawn',kind,count:1},'hold-hd-open')).ok,true);
  const slash=parseDiscordSlash('buy',[{name:'id',type:3,value:'аптечка'}]);
  assert.equal((await f.dispatchCommand(slash,'buy-hd')).code,'PURCHASE_ROUTED');
  await finishTrip();
  assert.equal(f.engine.publicSnapshot().run.phase,'hero-defense');
  assert.equal(f.me().resources.medkits,2);

  assert.equal((await f.admin({type:'admin-phase',action:'td'},'enter-td')).ok,true);
  for(const phase of ['td-build','td-assault']){
   assert.equal(f.engine.publicSnapshot().run.phase,phase);
   assert.equal((await f.say('!купить аптечка','buy-'+phase)).code,'WRONG_PHASE');
   if(phase==='td-build')assert.equal((await f.admin({type:'admin-phase',action:'finish'},'enter-assault')).ok,true);
  }
 }finally{await f.engine.close();}
});

test('shop: a hero between two cell centres can continue along the shorter route',async()=>{
 const f=await shop();
 try{
  await start(f,{atShop:false});
  await f.edit(w=>{w.players[0].position={x:7.8,y:22.5};});
  const order=await f.say('!купить аптечка','shorter-forward-route');
  assert.equal(order.code,'PURCHASE_ROUTED');assert.match(order.message,/И23/);
  const task=f.world().players[0].task;
  assert.deepEqual(task.route[0],{x:8,y:22});
  assert.ok(Math.abs(task.totalDistance-1.7)<1e-9);
 }finally{await f.engine.close();}
});

test('shop: an old entrance routes the order, and cancellation or a lost balance prevents purchase',async()=>{
 const f=await shop();
 try{
  await start(f,{atShop:false});
  await walkTo(f,{x:6,y:18},'old-entrance');
  await f.edit(w=>{w.players[0].resources.coins=15*PRICE('medkit');});
  const before=f.snapshotOf(),notices=[];
  f.engine.subscribeTaskNotices(notice=>notices.push(notice));
  assert.equal((await f.say('!купить аптечка 15','cancel-order')).code,'PURCHASE_ROUTED');
  assert.equal((await f.say('!отмена','cancel-trip')).code,'CANCELED');
  await f.tick(100);
  assert.deepEqual(f.snapshotOf(),before);
  assert.deepEqual(notices,[]);
  assert.equal((await f.say('!купить аптечка 15','recheck-order')).code,'PURCHASE_ROUTED');
  assert.equal((await f.admin({type:'admin-player-resources',playerId:f.me().id,delta:{coins:-before.resources[0].coins}},'spend-coins')).ok,true);
  await f.tick(100);
  assert.equal(f.me().task,null);
  assert.deepEqual(f.me().resources,{...before.resources[0],coins:0});
  assert.equal(notices.length,1);
  assert.match(notices[0].message,/Недостаточно ресурсов/);
 }finally{await f.engine.close();}
});

// 8.3a (T8): the commit accepts the forged world in memory; the next save point (the soft stop) refuses it and freezes, so the disk keeps
// the last save. The bought armor is saved first with the test's store, so the save boundary knows its owner.
test('owner immutability: a domain handler that rewrites ownerId cannot commit it',async()=>{
 const normal=gameplayDomains();
 const forged={...normal,player:{...normal.player,'use-consumable'(w,p){const i=w.items.find(x=>x.ownerId===p.id&&!x.starter);const other=w.players.find(q=>q.id!==p.id);i.ownerId=other.id;if('playerId' in i.location)i.location.playerId=other.id;return {ok:true,code:'FORGED',message:'x'};}}};
 const f=await shop({domains:forged});
 const owners=items=>items.map(i=>[i.id,i.ownerId]).sort(byId);
 let before,file;
 try{
  assert.equal((await f.say('!старт','ja','a')).ok,true);assert.equal((await f.say('!старт','jb','b')).ok,true);
  await walkToShop(f);
  assert.equal((await f.say('!купить броня','fa','a')).code,'PURCHASED');f.store.save('stage');
  before=owners(f.world().items);file=f.file;
  const r=await f.say('!использовать аптечка','forge','a');
  assert.equal(r.code,'FORGED');
  await assert.rejects(f.engine.close(),/STORAGE_UNAVAILABLE/);assert.equal(f.engine.adminSnapshot().admin.storageReady,false);
 }finally{await f.engine.close().catch(()=>{});}
 // Fresh store and engine with the normal domains: no ownerId was committed by the forged handler.
 let wall=2000000;const store=new SQLiteStore(file);
 const clock={wallNow:()=>wall,monotonicNow:()=>0};
 const engine=await createEngine({store,config,clock,testMode:true,domains:normal});
 try{
  assert.deepEqual(owners(store.load().checkpoint.world.items),before);
  assert.equal(engine.publicSnapshot().players.length,2);
 }finally{await engine.close();}
});
test('market: ore buying waits until arrival, survives restart, and costs four coins per ore',async()=>{
 const f=await shop();
 try{
  await start(f,{atShop:false});
  const before=f.snapshotOf(),quantity=3;
  const routed=await f.say('!купить-руду 3','buy-ore');
  assert.equal(routed.code,'PURCHASE_ROUTED');
  const target=f.me().task.targetCell;
  assert.ok(marketCells(f).some(c=>c.x===target.x&&c.y===target.y));
  assert.deepEqual(f.snapshotOf(),before);
  await f.reopen();
  const notices=[];f.engine.subscribeTaskNotices(notice=>notices.push(notice));
  await arrive(f,'buy-arrival');
  const initial=before.resources[0];
  assert.deepEqual(f.me().resources,{...initial,coins:initial.coins-12,ore:initial.ore+quantity});
  assert.deepEqual(f.world().items,before.items);
  assert.deepEqual(await f.say('!купить-руду 3','buy-ore'),routed);
  assert.equal(notices.length,1);assert.match(notices[0].message,/Куплено руды: 3, потрачено монет: 12/);
  assert.equal((await f.say('!купить-руду','buy-one')).code,'PURCHASED');
  assert.deepEqual(f.me().resources,{...initial,coins:initial.coins-16,ore:initial.ore+4});
 }finally{await f.engine.close();}
});

test('market: cancellation and insufficient coins on arrival leave the ore purchase unapplied',async()=>{
 const f=await shop();
 try{
  await start(f,{atShop:false});
  const before=f.snapshotOf(),notices=[];
  f.engine.subscribeTaskNotices(notice=>notices.push(notice));
  assert.equal((await f.say('!купить-руду 3','walk-buy')).code,'PURCHASE_ROUTED');
  assert.equal((await f.say('!отмена','cancel-buy')).code,'CANCELED');
  assert.deepEqual(f.snapshotOf(),before);
  const quantity=Math.floor(f.me().resources.coins/4);
  const refused=await f.dispatchCommand({type:'buy',resource:'ore',quantity:quantity+1},'unaffordable-buy');
  assert.equal(refused.code,'INSUFFICIENT_RESOURCES');
  assert.equal(f.me().task,null);
  assert.equal((await f.dispatchCommand({type:'buy',resource:'ore',quantity},'affordable-buy')).code,'PURCHASE_ROUTED');
  assert.equal((await f.admin({type:'admin-player-resources',playerId:f.me().id,delta:{coins:-f.me().resources.coins}},'spend-coins')).ok,true);
  const afterSpending=f.snapshotOf();
  await arrive(f,'refused-buy-arrival');
  assert.deepEqual(f.snapshotOf(),afterSpending);
  assert.equal(notices.length,1);assert.match(notices[0].message,/Покупка не состоялась.*Недостаточно монет/);
 }finally{await f.engine.close();}
});

test('market: an existing shop item named ore remains a separate purchase after restart',async()=>{
 const raw=structuredClone(base),item={id:'ore',name:'Амулет',category:'gear'};
 raw.gear.items.push({...item,weight:1,sellValue:0});
 raw.catalogs.shop.push({...item,cost:{coins:1,ore:0,medkits:0},requiredLevel:1,requiredUnlock:null,description:'Тестовый предмет'});
 const f=await shop({config:loadGameConfig(raw)});
 try{
  await start(f,{atShop:false});
  const before=f.me().resources;
  assert.equal((await f.say('!купить ore','buy-item')).code,'PURCHASE_ROUTED');
  await f.reopen();
  await arrive(f,'item-arrival');
  assert.ok(f.me().inventory.some(i=>i.catalogId==='ore'));
  assert.deepEqual(f.me().resources,{...before,coins:before.coins-1});
 }finally{await f.engine.close();}
});

test('market: a far hero routes to the town market and sells the asked ore on arrival',async()=>{
 const f=await shop();
 try{
  await start(f,{atShop:false});
  assert.equal((await f.admin({type:'admin-player-resources',playerId:f.me().id,delta:{ore:4}},'give-ore')).ok,true);
  const before=f.me().resources,notices=[];
  f.engine.subscribeTaskNotices(notice=>notices.push(notice));
  const routed=await f.say('!продать руда 4','sell-4');
  assert.equal(routed.code,'SALE_ROUTED');
  const target=f.me().task.targetCell;
  assert.ok(marketCells(f).some(c=>c.x===target.x&&c.y===target.y));
  await arrive(f,'sale-arrival');
  assert.equal(f.me().resources.ore,before.ore-4);
  assert.equal(f.me().resources.coins,before.coins+12);
  assert.equal(notices.length,1);assert.equal(notices[0].taskId,routed.data.entityId);assert.match(notices[0].message,/Продано руды: 4, получено монет: 12/);
 }finally{await f.engine.close();}
});

test('market: at a market cell !продать руда sells all ore at once and a number above the stock is refused unchanged',async()=>{
 const f=await shop();
 try{
  await start(f,{atShop:false});
  assert.equal((await f.admin({type:'admin-player-resources',playerId:f.me().id,delta:{ore:3}},'give-ore')).ok,true);
  await walkTo(f,marketCells(f)[0],'at-market');
  const before=f.snapshotOf();
  const refused=await f.say('!продать руда 8','too-many');
  assert.equal(refused.code,'INSUFFICIENT_RESOURCES');
  assert.deepEqual(f.snapshotOf(),before);
  const sold=await f.say('!продать руда','sell-all');
  assert.equal(sold.code,'SOLD');assert.match(sold.message,/Продано руды: 7, получено монет: 21/);
  assert.equal(f.me().resources.ore,0);
  assert.equal(f.me().resources.coins,before.resources[0].coins+21);
 }finally{await f.engine.close();}
});

test('market: ore spent on the way leaves the arrival sale refused with nothing changed',async()=>{
 const f=await shop();
 try{
  await start(f,{atShop:false});
  const notices=[];
  f.engine.subscribeTaskNotices(notice=>notices.push(notice));
  assert.equal((await f.say('!продать руда 4','walk-sell')).code,'SALE_ROUTED');
  assert.equal((await f.admin({type:'admin-player-resources',playerId:f.me().id,delta:{ore:-1}},'spend-ore')).ok,true);
  const before=f.snapshotOf();
  await arrive(f,'refused-arrival');
  assert.deepEqual(f.snapshotOf(),before);
  assert.equal(notices.length,1);assert.match(notices[0].message,/Продажа не состоялась/);
 }finally{await f.engine.close();}
});
