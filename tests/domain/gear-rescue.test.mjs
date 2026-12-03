import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {moduleAt} from '../helpers.mjs';

const {loadGameConfig}=await moduleAt('src/domain/config.ts');
const {generateCamp,isWalkable}=await moduleAt('src/domain/map.ts');
const {convertLegacyWorld,validateWorld,upgradeWorldShape,restoreWorldInfo}=await moduleAt('src/domain/state.ts');
const {ensureStarterWeapon,createItem,moveItem,itemAuthority}=await moduleAt('src/domain/economy.ts');
const {resolveBagPickup,pickupBag,redropItemsAtCell,carriedRescueItems}=await moduleAt('src/domain/gear-rescue.ts');
const {startMedicalTask,completeMedicalTask,admitToHospital}=await moduleAt('src/domain/medical.ts');
const config=loadGameConfig(JSON.parse(readFileSync('config/game.json','utf8')));
const fresh=()=>{
 let n=0;const newId=prefix=>prefix+'_'+(++n),custodyInserts=[];
 const w=convertLegacyWorld({stateVersion:1,gameMs:0,lastObservedWallMs:1000,speed:1,testMode:true,runId:'run_rescue',waveId:'wave_rescue',phaseId:'phase_rescue',map:generateCamp('map_rescue',config),players:[],items:[],starterGrants:[]},config);
 w.phase='hero-defense';w.phaseId='phase_rescue_hd';w.phaseStartedGameMs=0;w.phaseDueGameMs=null;w.map={...structuredClone(w.homeMap),kind:'outpost'};
 const at=w.map.entryCells.find(c=>isWalkable(w.map,c));
 for(const id of ['p_owner','p_carrier'])w.players.push({id,name:id,level:1,xp:0,skills:{shooting:0,endurance:0,medicine:0},hp:config.starter.hp,maxHp:config.starter.hp,role:'defense',resources:{coins:config.starter.coins,ore:config.starter.ore,medkits:config.starter.medkits},joined:true,deployed:true,manualPassive:false,lastEngagementWallMs:1000,position:{x:at.x+.5,y:at.y+.5},anchor:{...at},defenseAnchor:{...at},motionEpoch:1,task:null,lifeState:'alive',recoveryReady:false,bleedDueGameMs:null,hospitalAdmissionWallMs:null,hospitalUntilWallMs:null,eligibleWaveId:'wave_rescue',excludedWaveId:null,deployedMapId:w.map.id,unlocks:['pistol'],achievements:[],reviveCountThisWave:0,cooldowns:{}});
 for(const p of w.players)ensureStarterWeapon(w,p,'starter_'+p.id,config,{custodyInserts},newId);
 const p=id=>w.players.find(q=>q.id===id),makeBag=(id,ownerId,cell=at)=>{const bag={id,ownerId,ownerName:p(ownerId).name,cell:{...cell},battleId:w.phaseId};w.bags.push(bag);return bag;},makeItem=(id,ownerId,catalogId,bag)=>{const item=createItem(w,{ownerId,catalogId,starter:false,location:{kind:'bag',bagId:bag.id,battleId:bag.battleId}},ownerId,'synthetic-bag',custodyInserts,newId);item.id=id;custodyInserts[custodyInserts.length-1].itemId=id;return item;};
 return {w,p,newId,custodyInserts,at,makeBag,makeItem};
};

test('pickup selector is current-battle, exact-cell/range aware, ambiguity safe, and refusal is mutation-free',()=>{
 const f=fresh(),{w,p,at,makeBag,makeItem}=f,bag=makeBag('bag_a','p_owner'),item=makeItem('gear_a','p_owner','rifle',bag),before=structuredClone(w);
 assert.equal(resolveBagPickup(w,p('p_carrier'),undefined,config).ok,true);
 assert.equal(resolveBagPickup(w,p('p_carrier'),{x:0,y:0},config).code,'NO_TARGET');
 assert.equal(resolveBagPickup(w,p('p_carrier'),{x:w.map.width,y:0},config).code,'OUT_OF_BOUNDS');
 p('p_carrier').position={x:Math.min(w.map.width-.5,at.x+3),y:at.y+.5};
 assert.equal(resolveBagPickup(w,p('p_carrier'),bag.id,config).code,'NOT_ADJACENT');
 p('p_carrier').position={x:at.x+.5,y:at.y+.5};
 const second=makeBag('bag_b','p_carrier');makeItem('gear_b','p_carrier','armor',second);
 const ambiguous=resolveBagPickup(w,p('p_carrier'),undefined,config);assert.equal(ambiguous.code,'AMBIGUOUS_TARGET');assert.deepEqual(ambiguous.bags.map(b=>b.id),['bag_a','bag_b']);
 const selected=resolveBagPickup(w,p('p_carrier'),bag.id,config);assert.equal(selected.ok,true);assert.deepEqual(selected.items.map(i=>i.id),[item.id]);
 const notJoined=structuredClone(p('p_carrier'));notJoined.joined=false;assert.equal(resolveBagPickup(w,notJoined,bag.id,config).code,'NOT_ALIVE');
 // The resolver is pure even when other independent source state changes between checks.
 assert.equal(w.bags.length,2);assert.deepEqual(item.location,{kind:'bag',bagId:bag.id,battleId:w.phaseId});assert.deepEqual(before.items.map(i=>i.id),w.items.slice(0,before.items.length).map(i=>i.id));
});

test('pickup refuses wrong phase, wounded, undeployed, and stale battle bags before mutation',()=>{
 const f=fresh(),{w,p,makeBag,makeItem}=f,bag=makeBag('bag_admission','p_owner'),item=makeItem('admission_item','p_owner','rifle',bag),carrier=p('p_carrier'),before=structuredClone(w);
 w.phase='preparation';assert.equal(resolveBagPickup(w,carrier,bag.id,config).code,'WRONG_PHASE');w.phase='hero-defense';
 carrier.lifeState='wounded';carrier.hp=0;carrier.bleedDueGameMs=w.gameMs+config.injury.bleedGameMs;assert.equal(resolveBagPickup(w,carrier,bag.id,config).code,'NOT_ALIVE');carrier.lifeState='alive';carrier.hp=carrier.maxHp;carrier.bleedDueGameMs=null;
 carrier.deployed=false;carrier.deployedMapId=null;carrier.position=null;carrier.anchor=null;assert.equal(resolveBagPickup(w,carrier,bag.id,config).code,'NOT_DEPLOYED');carrier.deployed=true;carrier.deployedMapId=w.map.id;carrier.position={x:bag.cell.x+.5,y:bag.cell.y+.5};carrier.anchor={...bag.cell};
 bag.battleId='phase_old';item.location={kind:'bag',bagId:bag.id,battleId:'phase_old'};assert.equal(resolveBagPickup(w,carrier,bag.id,config).code,'NO_TARGET');assert.equal(item.location.battleId,'phase_old');assert.deepEqual(w.reservations,before.reservations);
});

test('weight never limits a pickup: heavy existing cargo still takes the whole bag and preserves ids, owners, and condition',()=>{
 const f=fresh(),{w,p,at,makeBag,makeItem,newId,custodyInserts}=f,carrier=p('p_carrier'),bag=makeBag('bag_armor','p_owner');
 for(let n=0;n<6;n++)createItem(w,{ownerId:'p_owner',catalogId:'pistol',starter:false,location:{kind:'rescued',carrierId:carrier.id,battleId:w.phaseId}},'p_owner','existing-cargo',custodyInserts,newId);
 const armor=makeItem('armor_original','p_owner','armor',bag);armor.condition=63;
 assert.equal(carrier.level,1);assert.ok(!carrier.unlocks.includes('carrier'));
 const picked=pickupBag(w,carrier,bag.id,config,{custodyInserts},newId);assert.equal(picked.ok,true);assert.deepEqual(picked.itemIds,[armor.id]);assert.equal('weight' in picked,false);assert.equal(w.bags.some(b=>b.id===bag.id),false);
 assert.deepEqual(armor.location,{kind:'rescued',carrierId:carrier.id,battleId:w.phaseId});assert.equal(armor.id,'armor_original');assert.equal(armor.ownerId,'p_owner');assert.equal(armor.condition,63);
 const transition=custodyInserts.filter(c=>c.itemId===armor.id).at(-1);assert.deepEqual(transition.from,{kind:'bag',bagId:bag.id,battleId:w.phaseId});assert.deepEqual(transition.to,armor.location);assert.equal(transition.actorId,carrier.id);assert.equal(w.events.at(-1).kind,'bag-pickup');
 assert.equal(itemAuthority(w,carrier.id,armor.id,'equip').code,'FOREIGN_ITEM');
 validateWorld(w,config);void at;
});

test('shared re-drop groups by original owner and an expected source location is key-order independent',()=>{
 const f=fresh(),{w,p,at,newId,custodyInserts,makeBag,makeItem}=f,carrier=p('p_carrier'),bag=makeBag('bag_source','p_owner'),item=makeItem('original_rifle','p_owner','rifle',bag);item.condition=37;
 pickupBag(w,carrier,bag.id,config,{custodyInserts},newId);
 // SQLite canonical JSON reorders the discriminant after its fields. Structural expected-location checks accept it.
 item.location={carrierId:carrier.id,battleId:w.phaseId,kind:'rescued'};
 assert.doesNotThrow(()=>moveItem(w,item,{kind:'inventory',playerId:item.ownerId},item.ownerId,'owner-return',custodyInserts,newId,{battleId:w.phaseId,kind:'rescued',carrierId:carrier.id}));
 moveItem(w,item,{kind:'rescued',carrierId:carrier.id,battleId:w.phaseId},item.ownerId,'rescue-again',custodyInserts,newId);
 const cargo=carriedRescueItems(w,carrier.id),drops=redropItemsAtCell(w,cargo,at,w.phaseId,carrier.id,'leave-redrop',{custodyInserts},newId);
 assert.equal(drops.length,1);const dropped=w.bags.find(b=>b.id===drops[0]);assert.equal(dropped.ownerId,'p_owner');assert.deepEqual(dropped.cell,at);assert.deepEqual(item.location,{kind:'bag',bagId:dropped.id,battleId:w.phaseId});assert.equal(item.id,'original_rifle');assert.equal(item.condition,37);assert.equal(carriedRescueItems(w,carrier.id).length,0);
 assert.throws(()=>moveItem(w,item,{kind:'rescued',carrierId:carrier.id,battleId:w.phaseId},item.ownerId,'stale',custodyInserts,newId,{kind:'bag',bagId:'old-bag',battleId:w.phaseId}),{message:'STALE_ITEM_LOCATION'});
 validateWorld(w,config);
});

test('every item verb denies foreign rescued ownership independently of cargo location',()=>{
 const f=fresh(),{w,p,makeBag,makeItem}=f,bag=makeBag('bag_authority','p_owner'),item=makeItem('foreign_rescue','p_owner','rifle',bag);item.location={kind:'rescued',carrierId:p('p_carrier').id,battleId:w.phaseId};
 for(const verb of ['equip','use','sell','dismantle','upgrade','transfer']){const result=itemAuthority(w,p('p_carrier').id,item.id,verb);assert.equal(result.ok,false,verb);assert.equal(result.code,'FOREIGN_ITEM',verb);}
 assert.equal(itemAuthority(w,p('p_owner').id,item.id,'equip').code,'ITEM_UNAVAILABLE');
});

test('wound and successful revive retain cargo; hospitalization re-drops it for a second carrier to retrieve',()=>{
 const f=fresh(),{w,p,newId,makeBag,makeItem,custodyInserts}=f,carrier=p('p_carrier'),rescuer=p('p_owner'),bag=makeBag('bag_lifecycle','p_owner'),cargo=makeItem('lifecycle_item','p_owner','rifle',bag),intents={custodyInserts};
 pickupBag(w,carrier,bag.id,config,intents,newId);carrier.lifeState='wounded';carrier.hp=0;carrier.bleedDueGameMs=w.gameMs+config.injury.bleedGameMs;carrier.task=null;
 const afterWound=structuredClone(cargo.location);assert.deepEqual(afterWound,{kind:'rescued',carrierId:carrier.id,battleId:w.phaseId});
 const started=startMedicalTask(w,rescuer,'revive',carrier,'task_lifecycle_revive',config);assert.equal(started.ok,true);const task=structuredClone(started.task);rescuer.task=null;w.reservations=[];assert.equal(completeMedicalTask(w,rescuer,task,config),true);assert.equal(carrier.lifeState,'alive');assert.deepEqual(cargo.location,afterWound);
 carrier.lifeState='wounded';carrier.hp=0;carrier.bleedDueGameMs=w.gameMs+config.injury.bleedGameMs;carrier.task=null;
 const admitted=admitToHospital(w,carrier,config,intents,newId,'bleed-out');assert.equal(admitted.bagIds.length,2);const ownerBag=w.bags.find(b=>admitted.bagIds.includes(b.id)&&b.ownerId===rescuer.id);assert.ok(ownerBag);assert.deepEqual(ownerBag.cell,bag.cell);assert.deepEqual(cargo.location,{kind:'bag',bagId:ownerBag.id,battleId:w.phaseId});assert.equal(cargo.id,'lifecycle_item');assert.equal(cargo.condition,100);
 const retrieved=pickupBag(w,rescuer,ownerBag.id,config,intents,newId);assert.equal(retrieved.ok,true);assert.deepEqual(cargo.location,{kind:'rescued',carrierId:rescuer.id,battleId:w.phaseId});assert.equal(cargo.ownerId,rescuer.id);assert.equal(cargo.id,'lifecycle_item');
 assert.deepEqual(custodyInserts.filter(row=>row.itemId===cargo.id).map(row=>[row.from?.kind??null,row.to.kind]),[[null,'bag'],['bag','rescued'],['rescued','bag'],['bag','rescued']]);validateWorld(w,config);
});

// Epic 9 ticket 1: weight no longer limits a pickup, so the capacity config and the carrier unlock are gone.
test('game config has no rescue weight; a legacy config with capacity fields, item weights and carrier loads with them dropped',()=>{
 const raw=JSON.parse(readFileSync('config/game.json','utf8'));
 for(const key of ['baseRescueCapacity','carrierBonus','carrierLevel'])assert.equal(key in raw.gear,false,key);
 assert.ok(raw.gear.items.every(i=>!('weight' in i)));assert.ok(!raw.progression.unlocks.some(u=>u.id==='carrier'));
 const legacy=structuredClone(raw);Object.assign(legacy.gear,{baseRescueCapacity:12,carrierBonus:4,carrierLevel:5});
 legacy.gear.items.forEach((item,n)=>{item.weight=n%4+1;});legacy.progression.unlocks.push({id:'carrier',name:'Носильщик',level:5,skill:null,rank:0});
 assert.deepEqual(loadGameConfig(legacy),config);
});

// Epic 9 ticket 2: a saved world from before the run/legacy split (no progressionEpoch) gets old-guard at level 15+ and every hero starts at level 1, once.
test('a pre-split saved world gives level 16 heroes old-guard and starts every hero at level 1, once',()=>{
 const raw=structuredClone(fresh().w);delete raw.progressionEpoch;const owner=raw.players.find(p=>p.id==='p_owner');owner.level=16;owner.xp=5;
 const first=restoreWorldInfo(raw,config);assert.equal(first.upgraded,true);
 const hero=first.world.players.find(p=>p.id==='p_owner');assert.equal(hero.level,1);assert.equal(hero.xp,0);assert.ok(hero.achievements.includes('old-guard'));assert.equal(first.world.progressionEpoch,'run-legacy-v1');
 const again=restoreWorldInfo(structuredClone(first.world),config);assert.equal(again.upgraded,false);assert.deepEqual(again.world,first.world);
});

test('a saved world loses only the carrier unlock from each profile, once',()=>{
 const {w}=fresh(),owner=w.players.find(p=>p.id==='p_owner');
 owner.level=7;owner.xp=123;owner.unlocks=['pistol','carrier','shotgun'];owner.achievements=['first-wave'];
 const expected=structuredClone(w.players);expected.find(p=>p.id==='p_owner').unlocks=['pistol','shotgun'];
 const first=upgradeWorldShape(structuredClone(w),config);assert.equal(first.upgraded,true);assert.deepEqual(first.world.players,expected);
 const again=upgradeWorldShape(structuredClone(first.world),config);assert.equal(again.upgraded,false);assert.deepEqual(again.world.players,expected);
});
