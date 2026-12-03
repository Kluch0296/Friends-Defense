import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {moduleAt} from '../helpers.mjs';

const {generateCamp}=await moduleAt('src/domain/map.ts');
const {loadGameConfig,itemEffectText}=await moduleAt('src/domain/config.ts');
const {convertLegacyWorld,validateWorld}=await moduleAt('src/domain/state.ts');
const {refreshUnlocks}=await moduleAt('src/domain/progression.ts');
const E=await moduleAt('src/domain/economy.ts');
const {CATEGORY_POLICY,itemAuthority,moveItem,createItem,shopRefusal,purchase,ensureStarterWeapon,applyHospitalConsumablePolicy,resetRunEconomy,sellValue,consumableCount,ownedItemCount,boundedId}=E;

const base=JSON.parse(readFileSync('config/game.json','utf8'));
const clone=mutate=>{const c=structuredClone(base);mutate(c);return c;};
const config=loadGameConfig(base);
const entry=(cfg,id)=>cfg.catalogs.shop.find(s=>s.id===id);
const invalid=fn=>assert.throws(fn,{message:'INVALID_CONFIG'});

// Shipped prices and unlocks for representative weapons, armor and consumables.
const SHOP_BALANCE={
 pistol:{cost:{coins:280,ore:0,medkits:0},requiredLevel:1,requiredUnlock:null},
 railgun:{cost:{coins:9800,ore:210,medkits:0},requiredLevel:1,requiredUnlock:'railgun'},
 shotgun:{cost:{coins:700,ore:14,medkits:0},requiredLevel:1,requiredUnlock:'shotgun'},
 rifle:{cost:{coins:1260,ore:28,medkits:0},requiredLevel:1,requiredUnlock:'rifle'},
 knife:{cost:{coins:385,ore:7,medkits:0},requiredLevel:1,requiredUnlock:'knife'},
 armor:{cost:{coins:75,ore:2,medkits:0},requiredLevel:1,requiredUnlock:null},
 medkit:{cost:{coins:20,ore:0,medkits:0},requiredLevel:1,requiredUnlock:null},
};
const WEAPONS={pistol:{damage:12,range:4,intervalGameMs:1000,maxTargets:1},shotgun:{damage:8,range:2.5,intervalGameMs:1400,maxTargets:3},rifle:{damage:28,range:6.5,intervalGameMs:1200,maxTargets:1},railgun:{damage:112,range:13,intervalGameMs:4000,maxTargets:1}};

// Shared fixture world: converted camp, two joined deployed players built like the engine join record, one starter each.
function fixture(){
 let n=0;const newId=prefix=>prefix+'_'+(++n);const custody=[];
 const w=convertLegacyWorld({stateVersion:1,gameMs:0,lastObservedWallMs:1000,speed:1,testMode:true,runId:'run_t',waveId:'wave_t',phaseId:'phase_t',map:generateCamp('map_t',config),players:[],items:[],starterGrants:[]},config);
 const entryCell=w.map.entryCells[0];
 for(const id of ['p_a','p_b'])w.players.push({id,name:id,level:1,xp:0,skills:{shooting:0,endurance:0,medicine:0},hp:config.starter.hp,maxHp:config.starter.hp,role:'defense',resources:{coins:config.starter.coins,ore:config.starter.ore,medkits:config.starter.medkits},joined:true,deployed:true,manualPassive:false,lastEngagementWallMs:1000,position:{x:entryCell.x+.5,y:entryCell.y+.5},anchor:{...entryCell},defenseAnchor:{...w.homeMap.entryCells[0]},motionEpoch:1,task:null,lifeState:'alive',recoveryReady:false,bleedDueGameMs:null,hospitalAdmissionWallMs:null,hospitalUntilWallMs:null,eligibleWaveId:'wave_t',excludedWaveId:null,deployedMapId:w.map.id,unlocks:['pistol'],achievements:[],reviveCountThisWave:0,cooldowns:{}});
 for(const p of w.players)ensureStarterWeapon(w,p,'starter_x_'+p.id,config,{custodyInserts:[]},newId);
 validateWorld(w,config);
 return {w,newId,custody,p:id=>w.players.find(q=>q.id===id)};
}

test('config: shop, weapons and consumable balance match the shipped balance; every shipped shop lock names a configured unlock at the same level',()=>{
 for(const [id,row] of Object.entries(SHOP_BALANCE)){const s=entry(config,id);assert.ok(s,id);assert.deepEqual(s.cost,row.cost,id+' cost');assert.equal(s.requiredLevel,row.requiredLevel,id+' level');assert.equal(s.requiredUnlock,row.requiredUnlock,id+' unlock');}
 for(const s of config.catalogs.shop)if(s.requiredUnlock!==null){const u=config.progression.unlocks.find(x=>x.id===s.requiredUnlock);assert.ok(u,s.id);assert.equal(u.level,s.requiredLevel,s.id);assert.deepEqual(s.requiredSkill,{skill:u.skill,rank:u.rank},s.id);}
 for(const [kind,v] of Object.entries(WEAPONS)){const w=config.catalogs.weapons.find(x=>x.kind===kind);assert.ok(w,kind);assert.equal(w.damage,v.damage,kind+' damage');assert.equal(w.range,v.range,kind+' range');assert.equal(w.intervalGameMs,v.intervalGameMs,kind+' interval');assert.equal(w.maxTargets,v.maxTargets,kind+' targets');}
 assert.equal(config.gear.armorReduction,0.15);assert.equal(config.gear.rationHp,100);assert.equal(config.tasks.healHp,150);assert.equal(config.tasks.healGameMs,5000);
 assert.ok(entry(config,'armor').description.includes('−15%'));
 assert.ok(entry(config,'medkit').description.includes('+100 HP')&&entry(config,'medkit').description.includes('5 с'));assert.ok(config.gear.rationHp<config.tasks.healHp,'a medkit heals less on oneself than on an ally');assert.equal(entry(config,'field-ration'),undefined,'the ration is merged into the medkit');assert.equal(config.gear.items.some(i=>i.id==='field-ration'),false);
 assert.ok(entry(config,'shotgun').description.includes('урон 8')&&entry(config,'shotgun').description.includes('до 3 целей'));
 assert.ok(entry(config,'rifle').description.includes('пробитие брони 20%'));
 assert.match(entry(config,'pistol').description,/стартовый пистолет в слот оружия и стартовая палка в инвентарь/u);
 assert.ok(entry(config,'medkit').description.includes('+1 аптечка'));
 assert.ok(itemEffectText(config,'armor').includes('−15%'));
 // Mismatched category and an over-long description are refused at load time.
 invalid(()=>loadGameConfig(clone(c=>{entry(c,'armor').category='weapon';})));
 invalid(()=>loadGameConfig(clone(c=>{entry(c,'armor').description='x'.repeat(513);})));
 // A gear-category synthetic shop item without an effect keeps its configured description.
 const synthetic=loadGameConfig(clone(c=>{c.gear.items.push({id:'test-gear',name:'Тестовое снаряжение',category:'gear',weight:1,sellValue:0});c.catalogs.shop.push({id:'test-gear',name:'Тестовое снаряжение',category:'gear',cost:{coins:1,ore:0,medkits:0},requiredLevel:1,requiredUnlock:null,description:'Описание без эффекта.'});}));
 assert.equal(entry(synthetic,'test-gear').description,'Описание без эффекта.');
});

test('itemAuthority: owner-only verbs over every location; transfer never allowed',()=>{
 const f=fixture(),{w,newId,custody,p}=f,verbs=['equip','use','sell','dismantle','upgrade','transfer'];
 const inv=createItem(w,{ownerId:'p_a',catalogId:'shotgun',starter:false,location:{kind:'inventory',playerId:'p_a'}},'p_a','test',custody,newId);
 const eq=createItem(w,{ownerId:'p_a',catalogId:'armor',starter:false,location:{kind:'equipped',playerId:'p_a',slot:'armor'}},'p_a','test',custody,newId);
 const sto=createItem(w,{ownerId:'p_a',catalogId:'rifle',starter:false,location:{kind:'storage',playerId:'p_a'}},'p_a','test',custody,newId);
 const lost=createItem(w,{ownerId:'p_a',catalogId:'rifle',starter:false,location:{kind:'lost',eventId:'lost_t'}},'p_a','test',custody,newId);
 const resc=createItem(w,{ownerId:'p_a',catalogId:'rifle',starter:false,location:{kind:'rescued',carrierId:'p_b',battleId:'battle_t'}},'p_a','test',custody,newId);
 const broken=createItem(w,{ownerId:'p_a',catalogId:'shotgun',starter:false,location:{kind:'inventory',playerId:'p_a'}},'p_a','test',custody,newId);
 broken.condition=0;
 validateWorld(w,config);
 for(const v of verbs){
  for(const it of [inv,eq]){const r=itemAuthority(w,'p_a',it.id,v);if(v==='transfer')assert.equal(r.code,'ITEM_UNAVAILABLE',v);else assert.equal(r.ok,true,v);}
  for(const it of [sto,lost,resc,broken]){const r=itemAuthority(w,'p_a',it.id,v);assert.equal(r.ok,false,v);assert.equal(r.code,'ITEM_UNAVAILABLE',v+' '+it.id);}
  for(const it of [inv,eq,sto,lost,resc,broken]){const r=itemAuthority(w,'p_b',it.id,v);assert.equal(r.ok,false,v);assert.equal(r.code,'FOREIGN_ITEM',v+' b on '+it.id);}
  assert.equal(itemAuthority(w,'p_a','item_unknown',v).code,'NO_TARGET',v);
 }
 // The carrier can never move or act on the rescued item it carries, and the owner cannot move a foreign or lost item.
 const before=structuredClone(inv.location);
 assert.throws(()=>moveItem(w,inv,{kind:'inventory',playerId:'p_b'},'p_a','test',custody,newId),{message:'FOREIGN_ITEM'});
 assert.deepEqual(inv.location,before);
 assert.throws(()=>createItem(w,{ownerId:'p_a',catalogId:'rifle',starter:false,location:{kind:'storage',playerId:'p_b'}},'p_a','test',custody,newId),{message:'FOREIGN_ITEM'});
 assert.throws(()=>moveItem(w,lost,{kind:'inventory',playerId:'p_a'},'p_a','test',custody,newId),{message:'ITEM_UNAVAILABLE'});
 assert.deepEqual(lost.location,{kind:'lost',eventId:'lost_t'});
 assert.equal(p('p_a').resources.coins,160);
 validateWorld(w,config);
});

test('starter grant seam: one zero-value pistol per event and only without a usable weapon',()=>{
 const f=fixture(),{w,newId,p}=f,pa=p('p_a');
 const starter=w.items.find(i=>i.starter&&i.ownerId==='p_a');
 assert.equal(starter.catalogId,'pistol');assert.deepEqual(starter.location,{kind:'equipped',playerId:'p_a',slot:'weapon'});assert.equal(sellValue(starter,config),0);
 const intentsBuy={custodyInserts:[]};
 const pistol=entry(config,'pistol');
 pa.resources.coins+=pistol.cost.coins;
 const bought=purchase(w,pa,pistol,config,intentsBuy.custodyInserts,newId);
 const boughtItem=w.items.find(i=>i.id===bought.itemId);
 assert.equal(sellValue(boughtItem,config),20);assert.equal(boughtItem.starter,false);
 assert.equal(pa.resources.coins,config.starter.coins);
 const again=ensureStarterWeapon(w,pa,'starter_new_1',config,{custodyInserts:[]},newId);
 assert.equal(again,null);
 for(const i of w.items.filter(i=>i.ownerId==='p_a'&&i.catalogId==='pistol'))moveItem(w,i,{kind:'storage',playerId:'p_a'},'p_a','test',intentsBuy.custodyInserts,newId);
 const intents={custodyInserts:[]};const items=w.items.length,grants=w.starterGrants.length;
 const granted=ensureStarterWeapon(w,pa,'starter_new_2',config,intents,newId);
 assert.ok(granted);const item=w.items.find(i=>i.id===granted.itemId);
 assert.deepEqual(item.location,{kind:'equipped',playerId:'p_a',slot:'weapon'});assert.equal(w.items.length,items+1);assert.equal(w.starterGrants.length,grants+1);
 // 8.3b V1: the grant itself is the reward record — one starter item, owned by p_a.
 assert.deepEqual(w.starterGrants.at(-1),{eventId:'starter_new_2',playerId:'p_a',itemId:item.id});assert.equal(item.ownerId,'p_a');assert.equal(item.starter,true);
 const custodyRows=intents.custodyInserts.filter(c=>c.cause==='starter');assert.equal(custodyRows.length,1);assert.equal(custodyRows[0].from,null);assert.deepEqual(custodyRows[0].to,{kind:'equipped',playerId:'p_a',slot:'weapon'});
 // Repeating the same event adds no item, grant, reward or custody row.
 const snapshot=structuredClone(w),repeat={custodyInserts:[]};
 assert.equal(ensureStarterWeapon(w,pa,'starter_new_2',config,repeat,newId),null);
 assert.deepEqual(w,snapshot);assert.equal(repeat.custodyInserts.length,0);
 // The granted starter moved to storage: no usable weapon is left, yet the per-event guard still refuses the repeat with no item, grant, reward or custody change.
 const moved=w.items.find(i=>i.id===granted.itemId);moveItem(w,moved,{kind:'storage',playerId:'p_a'},'p_a','test',intents.custodyInserts,newId);const stored=structuredClone(w);
 assert.equal(ensureStarterWeapon(w,pa,'starter_new_2',config,{custodyInserts:[]},newId),null);assert.deepEqual(w,stored);
 validateWorld(w,config);
});

test('category policy: hospital consumables and run reset seams',()=>{
 const f=fixture(),{w,newId,custody,p}=f,pa=p('p_a');
 assert.deepEqual(Object.keys(CATEGORY_POLICY).sort(),['consumable','permanent','resource','run']);
 assert.equal(CATEGORY_POLICY.permanent.defeat,'keep');assert.equal(CATEGORY_POLICY.run.defeat,'lost');
 Object.assign(pa,{level:4,xp:50,skills:{shooting:2,endurance:0,medicine:0},unlocks:['pistol','shotgun','rifle'],achievements:['first-wave']});
 pa.resources={coins:300,ore:9,medkits:3};
 for(let k=0;k<2;k++)purchase(w,pa,entry(config,'medkit'),config,custody,newId);
 const armor=purchase(w,pa,entry(config,'armor'),config,custody,newId);
 validateWorld(w,config);
 assert.equal(pa.resources.medkits,5);assert.equal(w.items.some(i=>i.catalogId==='medkit'),false);
 assert.equal(pa.resources.coins,300-2*entry(config,'medkit').cost.coins-entry(config,'armor').cost.coins);assert.equal(pa.resources.ore,9-2);
 const keepPerm=()=>({level:pa.level,xp:pa.xp,skills:{...pa.skills},unlocks:[...pa.unlocks],achievements:[...pa.achievements],coins:pa.resources.coins,ore:pa.resources.ore});
 const beforePerm=keepPerm(),beforeArmor=structuredClone(w.items.find(i=>i.id===armor.itemId).location),beforeWeapons=w.items.filter(i=>i.catalogId==='pistol').map(i=>i.location);
 // Config clone where hospital admission keeps consumables: nothing changes.
 const keepCfg=loadGameConfig(clone(c=>{c.gear.hospitalLosesConsumables=false;}));
 const snapKeep=structuredClone(w);
 assert.deepEqual(applyHospitalConsumablePolicy(w,pa,'hosp_0',keepCfg,custody,newId),{medkitsLost:0,itemIds:[]});
 assert.deepEqual(w,snapKeep);
 const hospital=applyHospitalConsumablePolicy(w,pa,'hosp_1',config,custody,newId);
 assert.equal(hospital.medkitsLost,5);assert.equal(hospital.itemIds.length,0);assert.deepEqual(hospital.consumablesLost,{});assert.equal(pa.resources.medkits,0);
 assert.deepEqual(keepPerm(),beforePerm);
 assert.deepEqual(w.items.find(i=>i.id===armor.itemId).location,beforeArmor);
 assert.deepEqual(w.items.filter(i=>i.catalogId==='pistol').map(i=>i.location),beforeWeapons);
 validateWorld(w,config);
 // Run defeat: one armor placed in storage first, then the reset loses every owned non-lost item and grants one starter.
 purchase(w,pa,entry(config,'medkit'),config,custody,newId);assert.equal(pa.resources.medkits,1);
 moveItem(w,w.items.find(i=>i.id===armor.itemId),{kind:'storage',playerId:'p_a'},'p_a','test',custody,newId);
 const ownedBefore=w.items.filter(i=>i.ownerId==='p_a'&&i.location.kind!=='lost').map(i=>i.id).sort();
 assert.ok(ownedBefore.includes(armor.itemId));
 const intents={custodyInserts:[]};
 const reset=resetRunEconomy(w,pa,'defeat_1',config,intents,newId);
 assert.deepEqual(reset.lostItemIds.slice().sort(),ownedBefore);
 for(const id of ownedBefore)assert.deepEqual(w.items.find(i=>i.id===id).location,{kind:'lost',eventId:'defeat_1'},id);
 assert.deepEqual({coins:pa.resources.coins,ore:pa.resources.ore,medkits:pa.resources.medkits},{coins:160,ore:4,medkits:1});assert.deepEqual(pa.consumables??{},{});
 const fresh=w.items.filter(i=>i.id===reset.starterItemId);assert.equal(fresh.length,1);assert.equal(fresh[0].starter,true);assert.deepEqual(fresh[0].location,{kind:'equipped',playerId:'p_a',slot:'weapon'});
 assert.deepEqual({level:pa.level,xp:pa.xp,skills:pa.skills,unlocks:pa.unlocks,achievements:pa.achievements},{level:beforePerm.level,xp:beforePerm.xp,skills:beforePerm.skills,unlocks:[...beforePerm.unlocks,'stick'],achievements:beforePerm.achievements});
 validateWorld(w,config);
 // Second reset with the same event is a no-op.
 const settled=structuredClone(w);
 assert.deepEqual(resetRunEconomy(w,pa,'defeat_1',config,{custodyInserts:[]},newId),{lostItemIds:[],starterItemId:null});
 assert.deepEqual(w,settled);
});

test('owned-item cap: weapon, armor and gear purchases stop at 20 owned items with no charge; charges are not capped',()=>{
 const f=fixture(),{w,newId,custody,p}=f,pa=p('p_a');pa.resources.coins=10000;const pistol=entry(config,'pistol'),ration=entry(config,'medkit');
 while(ownedItemCount(w,'p_a')<20)purchase(w,pa,pistol,config,custody,newId);
 assert.equal(ownedItemCount(w,'p_a'),20);assert.equal(shopRefusal(w,pa,pistol,config),'CAPACITY_EXCEEDED');
 const snapshot=structuredClone(w),coins=pa.resources.coins,custodyBefore=custody.length;
 assert.throws(()=>purchase(w,pa,pistol,config,custody,newId),{message:'CAPACITY_EXCEEDED'});
 assert.equal(pa.resources.coins,coins);assert.equal(custody.length,custodyBefore);assert.deepEqual(w,snapshot);
 assert.equal(shopRefusal(w,pa,ration,config),null);const medkitsBefore=pa.resources.medkits;assert.equal(purchase(w,pa,ration,config,custody,newId).charge,'medkits');assert.equal(pa.resources.medkits,medkitsBefore+1);assert.equal(ownedItemCount(w,'p_a'),20);
 validateWorld(w,config);
});

test('bounded ids: long composite ids stay within 256 characters, deterministic and distinct; a long reset event stays valid',()=>{
 const a='x'.repeat(300),b='x'.repeat(299)+'y';const ba=boundedId(a);
 assert.ok(ba.length<=256);assert.equal(boundedId(a),ba);assert.notEqual(boundedId(b),ba);assert.equal(boundedId('short'),'short');
 const f=fixture(),{w,newId,p}=f,pa=p('p_a');
 const reset=resetRunEconomy(w,pa,'e'.repeat(250),config,{custodyInserts:[]},newId);
 assert.ok(reset.starterItemId);const grant=w.starterGrants.at(-1);assert.ok(grant.eventId.length<=256);
 validateWorld(w,config);
});

test('weapon purchases require the matching skill even with old recorded unlocks',()=>{
 const {w,p}=fixture(),hero=p('p_a');
 const ladders={
  shooting:['shotgun','automatic','rifle','carbine','marksman','light-machinegun','sniper','heavy-rifle','railgun'],
  endurance:['knife','club','machete','crowbar','hatchet','saber','battle-axe','spear','war-hammer','halberd'],
 };
 for(const [skill,ids] of Object.entries(ladders)){
  const shop=config.catalogs.shop.filter(e=>e.requiredSkill?.skill===skill);
  assert.deepEqual(shop.map(e=>[e.id,e.requiredSkill.rank]),ids.map((id,index)=>[id,id==='railgun'?20:2*index+(skill==='shooting'?3:2)]));
  for(const item of shop){
   hero.resources={...item.cost};
   const rank=item.requiredSkill.rank;
   hero.level=20;hero.skills[skill]=rank-1;hero.unlocks=['pistol',item.id];
   assert.equal(shopRefusal(w,hero,item,config),'LOCKED_ITEM',item.id);
   hero.level=1;hero.skills[skill]=rank;hero.unlocks=['pistol'];
   assert.equal(shopRefusal(w,hero,item,config),null,item.id);
  }
 }
});

test('weapon config refuses a target count combat cannot honor',()=>{
 for(const [kind,count] of [['automatic',2],['shotgun',4]]){
  assert.throws(()=>loadGameConfig(clone(c=>{c.catalogs.weapons.find(w=>w.kind===kind).maxTargets=count;})),/INVALID_CONFIG/);
 }
});

test('unlock re-check for converted profiles',()=>{
 const f=fixture(),{w,p}=f,pa=p('p_a');
 // Converted profile: shooting rank 3 and only the old starter unlock recorded.
 pa.skills.shooting=3;pa.unlocks=['pistol'];pa.resources={coins:1000,ore:20,medkits:1};
 const shotgun=entry(config,'shotgun');
 assert.equal(shopRefusal(w,pa,shotgun,config),null);assert.deepEqual(pa.unlocks,['pistol']);
 const events=refreshUnlocks(pa,config).filter(e=>e.kind==='unlock').map(e=>e.id);
 assert.deepEqual(events,['shotgun','stick']);
 assert.ok(pa.unlocks.includes('shotgun')&&!pa.unlocks.includes('rifle'));assert.ok(!pa.unlocks.includes('carrier'));
 // An unconfigured requiredUnlock never opens.
 assert.equal(shopRefusal(w,pa,{...shotgun,requiredUnlock:'missing-unlock',requiredLevel:1},config),'LOCKED_ITEM');
 validateWorld(w,config);
});

test('legacy railguns require shooting rank 20 to equip and use',()=>{
 const {w,p,newId,custody}=fixture(),hero=p('p_a'),offer=entry(config,'railgun');
 hero.skills.shooting=19;hero.unlocks.push('railgun');
 hero.resources={...offer.cost};
 const oldRailgun=createItem(w,{ownerId:hero.id,catalogId:'railgun',starter:false,location:{kind:'inventory',playerId:hero.id}},hero.id,'purchase',custody,newId);
 assert.equal(E.resolveEquip(w,hero,oldRailgun.id,config).code,'LOCKED_ITEM');
 assert.equal(shopRefusal(w,hero,offer,config),'LOCKED_ITEM');
 E.equipItem(w,hero,oldRailgun,config,custody,newId);
 assert.equal(E.equippedWeapon(w,hero,config),null);
 hero.skills.shooting=20;
 assert.equal(E.resolveEquip(w,hero,oldRailgun.id,config).ok,true);
 assert.equal(E.equippedWeapon(w,hero,config).def.kind,'railgun');
 assert.ok(purchase(w,hero,offer,config,custody,newId).itemId);
 assert.deepEqual(hero.resources,{coins:0,ore:0,medkits:0});
});
