import test from 'node:test';import assert from 'node:assert/strict';
import {createDrillApp,durableImage,assertDurablePrefix,assertImageEqual,quiescentView,holdWriteLock,writeDrillReceipt,walkToShop} from './fault-drill-harness.mjs';

const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const ACTOR='fd81a';
const playerOf=(world,id)=>world.players.find(p=>p.id===id);
// Schema 5 (8.3a, T1): a starter grant is the saved world's starterGrants entry, not a reward_events row.
const starterCount=image=>image.world?.starterGrants.length??0;
const receiptCount=image=>Object.keys(image.rows.command_receipts).length;

// 8.3a (user decision 2026-11-07, T3/T4): a reply goes out before the save. The save point used here is the automatic pause when
// the only active player turns passive; it is written before that reply, so the file is read right after it. A SIGKILL after
// an ACK and before a save restores the latest save and the retry applies once; after a save the effect survives and replays are exact.
test('critical: join and purchase answered before a save are lost by SIGKILL and apply once on retry; after a pause save they survive and replays are exact',{timeout:240000},async()=>{
 const ctx=await createDrillApp();
 try{
  ctx.launch();await ctx.ready();
  const img0=durableImage(ctx.dbFile);

  const lostJoin=await ctx.send(ACTOR,'fd81-join','!старт',{displayName:'Ира'});
  assert.equal(lostJoin.ok,true);
  const joinKill=await ctx.kill();
  const img1=durableImage(ctx.dbFile);
  assertImageEqual(img0,img1,'join kill before a save');
  assert.equal(starterCount(img1),starterCount(img0));

  ctx.launch();await ctx.ready();
  assert.equal((await ctx.snapshot()).players.length,0,'the answered join was lost with the crash');
  const joined=await ctx.send(ACTOR,'fd81-join','!старт',{displayName:'Ира'});
  assert.equal(joined.ok,true);
  assert.deepEqual(await ctx.send(ACTOR,'fd81-join','!старт',{displayName:'Ира'}),joined,'the retried join applies once');
  await walkToShop(ctx,ACTOR,joined.data.playerId,'fd81-join-shop');
  assert.equal((await ctx.activity('fd81-pause-1','manual-passive','Ира')).code,'ADMIN_PLAYER_ACTIVITY');
  const img2=durableImage(ctx.dbFile);
  assertDurablePrefix(img1,img2,'pause save');
  assert.equal(Object.keys(img2.rows.identities).length,Object.keys(img0.rows.identities).length+1);
  assert.equal(starterCount(img2)-starterCount(img0),2);
  assert.equal(receiptCount(img2),receiptCount(img0)+3,'join, move and pause receipts are saved');
  assert.equal(playerOf(img2.world,joined.data.playerId).resources.coins,160);

  assert.equal((await ctx.activity('fd81-active-1','active','Ира')).code,'ADMIN_PLAYER_ACTIVITY');
  assert.equal((await ctx.send(ACTOR,'fd81-armor','!купить броня')).code,'PURCHASED');
  const purchaseKill=await ctx.kill();
  const img3=durableImage(ctx.dbFile);
  assertImageEqual(img2,img3,'purchase kill before a save');
  assert.equal(img3.world.items.filter(i=>i.catalogId==='armor').length,0);

  ctx.launch();await ctx.ready();
  assert.equal((await ctx.activity('fd81-active-1','active','Ира')).code,'ADMIN_PLAYER_ACTIVITY');
  const armor=await ctx.send(ACTOR,'fd81-armor','!купить броня');
  assert.equal(armor.code,'PURCHASED');
  assert.deepEqual(await ctx.send(ACTOR,'fd81-armor','!купить броня'),armor,'the retried purchase applies once');
  const pause2=await ctx.activity('fd81-pause-2','manual-passive','Ира');assert.equal(pause2.code,'ADMIN_PLAYER_ACTIVITY');
  const img4=durableImage(ctx.dbFile);
  assertDurablePrefix(img2,img4,'second pause save');
  const itemId=armor.data.itemId;
  assert.ok(img4.itemLocations[itemId],'bought item is not saved');
  assert.equal(img4.itemLocations[itemId].ownerId,joined.data.playerId);
  assert.equal(playerOf(img4.world,joined.data.playerId).resources.coins,85);

  const saveKill=await ctx.kill();
  const img5=durableImage(ctx.dbFile);
  assertImageEqual(img4,img5,'kill after the save');
  ctx.launch();await ctx.ready();
  assert.deepEqual(await ctx.send(ACTOR,'fd81-armor','!купить броня'),armor);
  assert.deepEqual(await ctx.activity('fd81-pause-2','manual-passive','Ира'),pause2);
  await sleep(1500);
  const img6=durableImage(ctx.dbFile);
  assert.deepEqual(quiescentView(img6.world),quiescentView(img4.world));
  assert.equal(img6.world.items.filter(i=>i.catalogId==='armor').length,1);
  await ctx.halt();

  writeDrillReceipt(ctx,'critical-after-ack',{
   joinKill:{signal:joinKill.signal,selfFroze:joinKill.selfFroze},
   purchaseKill:{signal:purchaseKill.signal,selfFroze:purchaseKill.selfFroze},
   saveKill:{signal:saveKill.signal,selfFroze:saveKill.selfFroze},
   identities:[Object.keys(img0.rows.identities).length,Object.keys(img1.rows.identities).length,Object.keys(img2.rows.identities).length],
   starterRewards:[starterCount(img0),starterCount(img1),starterCount(img2)],
   receipts:[receiptCount(img0),receiptCount(img1),receiptCount(img2),receiptCount(img3),receiptCount(img4)],
   coins:[playerOf(img2.world,joined.data.playerId).resources.coins,playerOf(img4.world,joined.data.playerId).resources.coins],
   armorItems:img6.world.items.filter(i=>i.catalogId==='armor').length,
   lostBeforeSave:true,quiescentEqual:true,
   revisions:[img0.revision,img1.revision,img2.revision,img3.revision,img4.revision,img6.revision],
  });
 }finally{await ctx.halt();}
});

// 8.3a (T3/T8): a purchase is accepted in memory; the write happens at the next save point. A held write lock blocks that save,
// the save-point command does not succeed and SIGKILL leaves no trace; after restart the retry applies once and the next save keeps it.
test('critical: a save point blocked by a held write lock and SIGKILL leave no trace; the purchase retry applies once and is saved',{timeout:240000},async()=>{
 const ctx=await createDrillApp();
 try{
  ctx.launch();await ctx.ready();
  const joined=await ctx.send(ACTOR,'fd81-join','!старт',{displayName:'Ира'});
  assert.equal(joined.ok,true);
  await walkToShop(ctx,ACTOR,joined.data.playerId,'fd81-lock-shop');
  assert.equal((await ctx.activity('fd81-pause-1','manual-passive','Ира')).code,'ADMIN_PLAYER_ACTIVITY');
  assert.equal((await ctx.activity('fd81-active-1','active','Ира')).code,'ADMIN_PLAYER_ACTIVITY');
  await sleep(1000);

  const lock=holdWriteLock(ctx.dbFile);
  const pre=durableImage(ctx.dbFile);
  const accepted=await ctx.send(ACTOR,'fd81-ration','!купить аптечка');
  assert.equal(accepted.code,'PURCHASED','the purchase is accepted in memory without a write');
  const pending=ctx.activity('fd81-pause-2','manual-passive','Ира').catch(e=>({transportError:String(e.code||e.message)}));
  await sleep(300);
  const kill=await ctx.kill();
  const killed=durableImage(ctx.dbFile);
  lock.release();
  const pendingOutcome=await pending;
  assert.ok(pendingOutcome.ok!==true&&(pendingOutcome.transportError||pendingOutcome.code==='STORAGE_UNAVAILABLE'),'the save point must not succeed while the write lock is held: '+JSON.stringify(pendingOutcome));
  assertImageEqual(pre,killed,'kill at a blocked save');
  assert.equal(playerOf(pre.world,joined.data.playerId).resources.coins,160);

  ctx.launch();await ctx.ready();
  const ration=await ctx.send(ACTOR,'fd81-ration','!купить аптечка');
  assert.equal(ration.code,'PURCHASED');
  assert.deepEqual(await ctx.send(ACTOR,'fd81-ration','!купить аптечка'),ration,'the retried purchase applies once');
  assert.equal((await ctx.activity('fd81-active-2','active','Ира')).code,'ADMIN_PLAYER_ACTIVITY');
  assert.equal((await ctx.activity('fd81-pause-3','manual-passive','Ира')).code,'ADMIN_PLAYER_ACTIVITY');
  const img=durableImage(ctx.dbFile);
  assert.equal(receiptCount(img),receiptCount(pre)+3,'ration, activity and pause receipts are saved once');
  assert.equal(playerOf(img.world,joined.data.playerId).resources.coins,140);
  assert.deepEqual(await ctx.send(ACTOR,'fd81-ration','!купить аптечка'),ration);
  const again=durableImage(ctx.dbFile);
  assert.equal(playerOf(again.world,joined.data.playerId).resources.coins,140);
  assert.equal(receiptCount(again),receiptCount(img));
  assertDurablePrefix(pre,img,'retry after a blocked save');
  await ctx.halt();

  writeDrillReceipt(ctx,'critical-before-commit',{
   selfFroze:kill.selfFroze,
   signal:kill.signal,
   pendingTransportError:pendingOutcome.transportError??null,
   revisions:[pre.revision,killed.revision,img.revision],
   coins:[160,145],
   receipts:[receiptCount(pre),receiptCount(img)],
  });
 }finally{await ctx.halt();}
});
