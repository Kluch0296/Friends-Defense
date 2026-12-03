import test from 'node:test';import assert from 'node:assert/strict';import {join} from 'node:path';import {DatabaseSync} from 'node:sqlite';import {fixture,environment,waitFor} from '../helpers.mjs';import {port,launch,halt,send,ready,crash,adminActivity} from './production-harness.mjs';
const snap=async url=>(await fetch(url+'/api/snapshot',{signal:AbortSignal.timeout(5000)})).json();const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const textOf=r=>[r.message,...(r.data?.textPages??[])].join('\n');
const statusRow=(text,key,value)=>text.split("\n").some(l=>{const cells=l.split("|");return cells.length===2&&cells[0].trim()===key&&cells[1].trim()===value;});
test('shop production: Russian shop, armor equip, ration purchase and receipt replay survive a SIGKILL and the armor custody is durable',{timeout:240000},async()=>{
 const dir=fixture(),p=await port(),file=environment(dir,p),url='http://127.0.0.1:'+p;let instance=launch(file);
 try{
  await ready(instance,url);
  const joined=await send(dir,{receipt:'shop_join',displayName:'Ира'});assert.equal(joined.ok,true);
  const locked=await send(dir,{receipt:'shop_shotgun',command:'!купить дробовик'});assert.equal(locked.ok,false);assert.equal(locked.code,'LOCKED_ITEM');
  let s=await snap(url);assert.deepEqual(s.players[0].resources,{coins:160,ore:4,medkits:1});
  const armor=await send(dir,{receipt:'shop_armor',command:'!купить броня'});assert.equal(armor.code,'PURCHASE_ROUTED');
  await waitFor(async()=>(await snap(url)).players[0].inventory.some(i=>i.catalogId==='armor'&&i.equipped));
  const equip=await send(dir,{receipt:'shop_equip',command:'!экипировать броня'});assert.equal(equip.ok,true);assert.equal(equip.code,'ALREADY_EQUIPPED');// run28: the purchase equips the armor at once
  s=await snap(url);
  const armorView=s.players[0].inventory.find(i=>i.catalogId==='armor');assert.ok(armorView);assert.equal(armorView.equipped,true);
  assert.equal(s.players[0].combat.incomingDamageMultiplier,0.85);assert.equal(s.players[0].resources.coins,85);assert.equal(s.players[0].resources.ore,2);
  const ration=await send(dir,{receipt:'shop_ration',command:'!купить аптечка'});assert.equal(ration.code,'PURCHASED');
  const list=await send(dir,{receipt:'shop_list',command:'!магазин'});const listText=textOf(list);
  assert.ok(listText.includes('входящий урон −15%'));assert.ok(listText.includes('Можно купить сейчас: '));assert.ok(listText.includes('дробовик'));
  // 8.3a T3: a SIGKILL restores the latest save; the only player's pause save keeps the purchases and the equip.
  assert.equal((await adminActivity(url,'manual-passive',{requestId:'shop_save_pause'})).code,'ADMIN_PLAYER_ACTIVITY');
  await crash(instance);instance=launch(file);await ready(instance,url);
  s=await snap(url);
  assert.equal(s.players[0].inventory.find(i=>i.catalogId==='armor').equipped,true);assert.equal(s.players[0].combat.incomingDamageMultiplier,0.85);
  assert.equal(s.players[0].resources.coins,65);assert.equal(s.players[0].resources.ore,2);
  const statusAfter=await send(dir,{receipt:'shop_status',command:'!статус'});assert.ok(statusRow(textOf(statusAfter),'Аптечки','2'));
  assert.deepEqual(await send(dir,{receipt:'shop_armor',command:'!купить броня'}),armor);
  s=await snap(url);assert.equal(s.players[0].resources.coins,65);
  await sleep(1000);
  await halt(instance);
  const db=new DatabaseSync(join(dir,'world.sqlite'),{readOnly:true});let location,custody;
  try{location={locationKind:JSON.parse(db.prepare('SELECT json FROM world WHERE id=1').get().json).items.find(i=>i.id===armorView.id).location.kind};custody=db.prepare('SELECT json FROM custody_events WHERE itemId=? ORDER BY rowid').all(armorView.id).map(r=>JSON.parse(r.json));}finally{db.close();}
  assert.equal(location.locationKind,'equipped');
  assert.equal(custody.length,2);assert.deepEqual(custody.map(c=>c.cause),['purchase','equip']);
  assert.equal(custody[0].from,null);assert.deepEqual(custody[1].to,{kind:'equipped',playerId:custody[0].to.playerId,slot:'armor'});
 }finally{await halt(instance);}
});
