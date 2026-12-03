import test from 'node:test';
import assert from 'node:assert/strict';
import {createDrillApp,durableImage,assertDurablePrefix,assertImageEqual,holdWriteLock,writeDrillReceipt,runGearScenario,runRewardScenario,readRows,outcomesIn,OPEN_STAGE_SAVE_GAME_MS} from './fault-drill-harness.mjs';
import {tuneConfig} from './cycle-driver.mjs';

const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const itemOf=(world,id)=>world.items.find(i=>i.id===id);
const playerOf=(world,id)=>world.players.find(p=>p.id===id);
const custodyKinds=(dbFile,itemId)=>readRows(dbFile,'SELECT json FROM custody_events WHERE itemId=? ORDER BY rowid',itemId).map(r=>JSON.parse(r.json)).map(c=>c.to.kind);
const xpOf=world=>Object.fromEntries(world.players.map(p=>[p.id,p.xp]));

// 8.3a (user decision 2026-11-07, T3/T4): replies go out before the save. The bag boundary starts after the Hero Defense save at
// 60 game seconds; the save point after a pickup is the automatic pause once Owner and Carrier are both passive (written before
// that reply). A SIGKILL restores the latest save; an answered pickup lost with the crash applies once on retry.
const bothPassive=async(ctx,tag)=>{for(const actor of ['Owner','Carrier'])assert.equal((await ctx.activity('gear-'+tag+'-'+actor,'manual-passive',actor)).code,'ADMIN_PLAYER_ACTIVITY');};
test('gear: SIGKILL with a bag on the ground, at a save blocked by a held write lock and right after pickup ACK conserve one owner and one location per item',{timeout:300000},async()=>{
 const ctx=await createDrillApp();
 const measured={};
 try{
  const result=await runGearScenario(ctx,{onBoundary:async(label,data)=>{
   if(label==='bag-on-ground'){
    const s1=await ctx.snapshot();
    await sleep(250);
    const live=await ctx.snapshot();
    assert.ok(live.gameMs>s1.gameMs,'game time did not advance across 250 ms before the kill');
    const liveAdvanceGameMs=live.gameMs-s1.gameMs;
    const img=durableImage(ctx.dbFile);
    const kill=await ctx.kill();
    const killed=durableImage(ctx.dbFile);
    assertDurablePrefix(img,killed,'bag kill');
    const rollbackMs=live.gameMs-killed.gameMs;
    assert.ok(rollbackMs>=0,'the saved world is not newer than the live one');
    assert.equal(killed.world.phaseId,live.run.phaseId,'the latest save is the Hero Defense mid save');
    assert.ok(killed.world.gameMs-killed.world.phaseStartedGameMs>=OPEN_STAGE_SAVE_GAME_MS,'the latest save is the Hero Defense mid save');
    for(const id of data.itemIds)assert.equal(itemOf(killed.world,id).location.kind,'bag');

    ctx.launch();await ctx.ready();
    const relaunched=durableImage(ctx.dbFile);
    const view=await ctx.snapshot();
    const bag=view.bags.find(b=>b.id===data.bagId);
    assert.ok(bag,'bag survives the restart');
    assert.deepEqual([...bag.items.map(i=>i.id)].sort(),[...data.itemIds].sort());
    assert.equal(playerOf(relaunched.world,data.ownerId).lifeState,'hospitalized');
    assert.equal(playerOf(relaunched.world,data.ownerId).hospitalUntilWallMs,playerOf(killed.world,data.ownerId).hospitalUntilWallMs);

    assert.equal((await ctx.activity('gear-held-Owner','manual-passive','Owner')).code,'ADMIN_PLAYER_ACTIVITY');
    const lock=holdWriteLock(ctx.dbFile);
    const pre=durableImage(ctx.dbFile);
    assert.equal((await ctx.send('Carrier','gear-pick-held','!подобрать '+data.bagId)).code,'BAG_PICKED_UP','the pickup is accepted in memory without a write');
    const pending=ctx.activity('gear-held-Carrier','manual-passive','Carrier').catch(e=>({transportError:String(e.code||e.message)}));
    await sleep(300);
    const heldKill=await ctx.kill();
    const heldKilled=durableImage(ctx.dbFile);
    lock.release();
    const heldOutcome=await pending;
    assert.ok(heldOutcome.ok!==true&&(heldOutcome.transportError||heldOutcome.code==='STORAGE_UNAVAILABLE'),'the save point must not succeed while the write lock is held: '+JSON.stringify(heldOutcome));
    assertImageEqual(pre,heldKilled,'kill at a blocked save');
    for(const id of data.itemIds)assert.equal(itemOf(heldKilled.world,id).location.kind,'bag');
    ctx.launch();await ctx.ready();

    measured.bag={rollbackMs,liveAdvanceGameMs,signal:kill.signal,selfFroze:kill.selfFroze,heldSignal:heldKill.signal,heldSelfFroze:heldKill.selfFroze,heldTransportError:heldOutcome.transportError??null,heldImageEqual:true,itemsOnGround:data.itemIds.length};
   }else if(label==='after-pickup-ack'){
    const lostKill=await ctx.kill();
    const lost=durableImage(ctx.dbFile);
    for(const id of data.itemIds){assert.equal(itemOf(lost.world,id).location.kind,'bag','the answered pickup was lost with the crash');assert.deepEqual(custodyKinds(ctx.dbFile,id),[itemOf(lost.world,id).catalogId==='stick'?'inventory':'equipped','bag']);}
    ctx.launch();await ctx.ready();
    const retried=await ctx.send('Carrier','gear-pick','!подобрать '+data.bagId);
    assert.equal(retried.code,'BAG_PICKED_UP',JSON.stringify(retried));
    assert.deepEqual(await ctx.send('Carrier','gear-pick','!подобрать '+data.bagId),retried,'the retried pickup applies once');
    await bothPassive(ctx,'saved');
    const kill=await ctx.kill();
    const img=durableImage(ctx.dbFile);
    assertDurablePrefix(lost,img,'pickup pause save');
    const custodyBefore=Object.keys(img.rows.custody_events).length;
    for(const id of data.itemIds){
     const item=itemOf(img.world,id);
     assert.equal(item.location.kind,'rescued');
     assert.equal(item.location.carrierId,data.carrierId);
     assert.equal(item.ownerId,data.ownerId);
     assert.equal(img.itemLocations[id].ownerId,data.ownerId);
     assert.deepEqual(custodyKinds(ctx.dbFile,id),[item.catalogId==='stick'?'inventory':'equipped','bag','rescued']);
    }

    ctx.launch();await ctx.ready();
    assert.deepEqual(await ctx.send('Carrier','gear-pick','!подобрать '+data.bagId),retried);
    const replay=durableImage(ctx.dbFile);
    const custodyAfter=Object.keys(replay.rows.custody_events).length;
    assert.equal(custodyAfter,custodyBefore);
    measured.pickup={lostSignal:lostKill.signal,lostSelfFroze:lostKill.selfFroze,signal:kill.signal,selfFroze:kill.selfFroze,custodyRows:custodyBefore,custodyRowsAfterReplay:custodyAfter,replayEqual:true};
   }
  }});
  await ctx.halt();
  writeDrillReceipt(ctx,'gear',{pickCode:result.pick.code,ownerHospitalized:true,...measured});
 }finally{if(ctx.instance)await ctx.halt();}
});

test('reward: SIGKILL during TD kill rewards (held commit) and right after the wave outcome keeps every reward and outcome exactly once',{timeout:300000},async()=>{
 const ctx=await createDrillApp({tune:raw=>tuneConfig(raw,'victory').config});
 const measured={};
 try{
  const result=await runRewardScenario(ctx,{onBoundary:async(label,data)=>{
   if(label==='td-kill-committed'){
    const s1=await ctx.snapshot();
    await sleep(250);
    const live=await ctx.snapshot();
    assert.ok(live.gameMs>s1.gameMs,'game time did not advance across 250 ms before the kill');
    const liveAdvanceGameMs=live.gameMs-s1.gameMs;
    const lock=holdWriteLock(ctx.dbFile);
    const pre=durableImage(ctx.dbFile);
    await sleep(300);
    const kill=await ctx.kill();
    const killed=durableImage(ctx.dbFile);
    lock.release();
    assertImageEqual(pre,killed,'td kill held commit');
    // 8.3a (T3): after the crash the world is the latest save (the one that made the TD kill reward visible on disk).
    const rollbackMs=live.gameMs-killed.gameMs;
    assert.ok(rollbackMs>=0,'the saved world is not newer than the live one');
    ctx.launch();await ctx.ready();
    const restarted=await ctx.snapshot();
    assert.equal(restarted.run.waveId,killed.world.waveId);assert.ok(restarted.gameMs>=killed.gameMs);
    measured.tdKill={rollbackMs,liveAdvanceGameMs,signal:kill.signal,selfFroze:kill.selfFroze,imageEqual:true};
    return;
   }
   // Outcome boundary: a real kill right after the wave outcome commit.
   const img=durableImage(ctx.dbFile);
   const kill=await ctx.kill();
   const killed=durableImage(ctx.dbFile);
   assertDurablePrefix(img,killed,'outcome kill');
   ctx.launch();await ctx.ready();
   await sleep(1500);
   const after=durableImage(ctx.dbFile);
   const {runId,waveId}=data;

   // Schema 5 (8.3a, T1): the settled wave is its recentWaves row; kill, wave-XP, baseline and handoff ledger rows are gone.
   const outcomes=outcomesIn(after,waveId);
   assert.equal(outcomes.length,1,'exactly one recentWaves row for the wave');
   assert.deepEqual(outcomesIn(killed,waveId),outcomes,'the settled wave row changed after restart');
   assert.ok(outcomes[0].stats.tdKilled>0,'the settled wave keeps its TD kill');
   assert.deepEqual(after.world.stats.rewards,killed.world.stats.rewards,'kill rewards changed after restart');
   assert.deepEqual(xpOf(after.world),xpOf(killed.world),'player XP changed after restart');
   assert.equal(after.world.wave,killed.world.wave,'world wave changed after restart');
   measured.outcome={signal:kill.signal,selfFroze:kill.selfFroze,recentWaveRows:outcomes.length,tdKilled:outcomes[0].stats.tdKilled,rewardsUnchanged:true,playerXpUnchanged:true,worldWaveUnchanged:true};
  }});
  await ctx.halt();
  writeDrillReceipt(ctx,'reward',{joinOk:result.join.ok,towerCode:result.tower.code,...measured});
 }finally{if(ctx.instance)await ctx.halt();}
});
