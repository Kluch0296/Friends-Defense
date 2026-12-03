
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {fixture,moduleAt} from '../helpers.mjs';
import {frameWorld} from '../frame-world.mjs';

const [
 {loadGameConfig}, {MELEE_COMMAND_NAMES}, {shopRefusal,purchase,equipItem,ensureStarterWeapon,ensureStarterLoadout,resetRunEconomy,sellValue},
 {grantRanks}, {generateCamp,findPath}, {heroSpeed,planMove}, {stepHeroDefense}, {weaponDps},
 {project}, {validateWorld}, {isPublicSnapshot}, {EffectBuffer}, {buildHelpReference},
 {createEngine,gameplayDomains}, {SQLiteStore}, {parseRussianCommand},
]=await Promise.all([
 'src/domain/config.ts','src/shared/contracts.ts','src/domain/economy.ts','src/domain/progression.ts',
 'src/domain/map.ts','src/domain/movement.ts','src/domain/hero.ts','src/domain/difficulty.ts',
 'src/application/projection.ts','src/domain/state.ts','src/shared/validation.ts','web/effects.ts',
 'src/application/help-reference.ts','tests/foundation-exports.ts','src/infrastructure/sqlite-store.ts','src/adapters/command-parser.ts',
].map(moduleAt));

const rawConfig=JSON.parse(readFileSync('config/game.json','utf8'));
const config=loadGameConfig(rawConfig);
const shopItem=(id,c=config)=>c.catalogs.shop.find(item=>item.id===id);
const viewWorld=w=>project(w,config,'epoch_test',1,w.lastObservedWallMs,[]);
const near=(actual,expected)=>assert.ok(Math.abs(actual-expected)<1e-6,actual+' ≠ '+expected);
const held=w=>w.items.filter(item=>item.location.kind!=='lost');
const loadout=w=>held(w).map(item=>[item.catalogId,item.location.kind,item.starter]).sort();
const starter=[['pistol','equipped',true],['stick','inventory',true]];

function world(){
 const map=generateCamp('map_melee',config),cell=map.entryCells[0];
 const player={id:'p_melee',name:'Ира',level:1,xp:0,skills:{shooting:0,endurance:0,medicine:0},
  hp:config.starter.hp,maxHp:config.starter.hp,role:'defense',resources:{coins:10000,ore:250,medkits:1},
  joined:true,deployed:true,manualPassive:false,lastEngagementWallMs:1000,position:{x:cell.x+.5,y:cell.y+.5},
  anchor:{...cell},defenseAnchor:{...cell},motionEpoch:1,task:null};
 return frameWorld({stateVersion:1,gameMs:0,lastObservedWallMs:1000,speed:1,testMode:true,
  runId:'run_melee',waveId:'wave_melee',phaseId:'phase_melee',map,players:[player],items:[],starterGrants:[]},config);
}
function ids(){let serial=0;return prefix=>prefix+'_melee_'+ ++serial;}

test('all shop tiers enforce their configured rank even when a legacy unlock is already recorded',()=>{
 const w=world(),hero=w.players[0],custody=[],newId=ids();
 const meleeKinds=Object.keys(MELEE_COMMAND_NAMES);
 assert.equal(meleeKinds.length,11);
 assert.equal(shopItem('stick'),undefined);
 const ranged=config.catalogs.shop.filter(item=>item.category==='weapon'&&!meleeKinds.includes(item.id)&&item.id!=='pistol');
 assert.deepEqual(ranged.map(item=>item.requiredSkill.rank),[3,5,7,9,11,13,15,17,20]);
 assert.deepEqual(meleeKinds.slice(1).map(id=>shopItem(id).requiredSkill.rank),[2,4,6,8,10,12,14,16,18,20]);
 for(const {id,requiredSkill:{skill,rank}} of [...ranged,...meleeKinds.slice(1).map(id=>shopItem(id))]){
  const entry=shopItem(id),melee=meleeKinds.includes(id);
  assert.equal(skill,melee?'endurance':'shooting');
  assert.deepEqual(parseRussianCommand('!оружие '+(melee?MELEE_COMMAND_NAMES[id]:id)),{type:'equip',selector:id});
  hero.level=20;hero.skills={shooting:0,endurance:0,medicine:0};hero.unlocks=['pistol',id];
  hero.skills[melee?'shooting':'endurance']=20;
  const before=structuredClone(hero.resources);
  assert.equal(shopRefusal(w,hero,entry,config),'LOCKED_ITEM',id);
  assert.throws(()=>purchase(w,hero,entry,config,custody,newId),{message:'LOCKED_ITEM'});
  assert.deepEqual(hero.resources,before,id);
  hero.level=1;hero.skills[skill]=rank;hero.unlocks=['pistol'];
  assert.equal(shopRefusal(w,hero,entry,config),null,id);
 }
 const knife=shopItem('knife');
 hero.skills.endurance=2;hero.unlocks=['pistol'];
 const bought=purchase(w,hero,knife,config,custody,newId);
 equipItem(w,hero,w.items.find(item=>item.id===bought.itemId),config,custody,newId);
 assert.equal(viewWorld(w).players[0].combat.weaponKind,'knife');

 const shotgun=shopItem('shotgun');
 hero.skills.shooting=3;
 const existing=purchase(w,hero,shotgun,config,custody,newId);
 hero.skills.shooting=0;
 equipItem(w,hero,w.items.find(item=>item.id===existing.itemId),config,custody,newId);
 assert.equal(viewWorld(w).players[0].combat.weaponKind,'shotgun','a previously owned firearm still works at rank 0');
 assert.equal(shopRefusal(w,hero,shotgun,config),'LOCKED_ITEM','the existing firearm does not grant purchase access');

 const mismatched=structuredClone(rawConfig);
 mismatched.progression.unlocks.find(u=>u.id==='knife').skill='shooting';
 assert.throws(()=>loadGameConfig(mismatched),/INVALID_CONFIG/);
 const missingUnlock=structuredClone(rawConfig);
 missingUnlock.progression.unlocks=missingUnlock.progression.unlocks.filter(u=>u.id!=='knife');
 assert.throws(()=>loadGameConfig(missingUnlock),/INVALID_CONFIG/);
 const forged=structuredClone(rawConfig);
 shopItem('knife',forged).requiredSkill={skill:'endurance',rank:1};
 assert.throws(()=>loadGameConfig(forged),/INVALID_CONFIG/);
 const noRankMetadata=viewWorld(w);
 for(const item of noRankMetadata.catalogs.shop)delete item.requiredSkill;
 assert.equal(isPublicSnapshot(noRankMetadata),true,'older snapshot shape still validates');
});

test('spear and axe names, commands and prices follow their swapped equipment tiers',()=>{
 for(const [kind,name,coins,ore,rank] of [['battle-axe','Копьё',1995,42,14],['spear','Секира',2450,56,16]]){
  const {cost,requiredSkill}=shopItem(kind);
  assert.equal(shopItem(kind).name,name);
  assert.equal(config.gear.items.find(item=>item.id===kind).name,name);
  assert.equal(config.progression.unlocks.find(unlock=>unlock.id===kind).name,name);
  assert.deepEqual(cost,{coins,ore,medkits:0});
  assert.deepEqual(requiredSkill,{skill:'endurance',rank});
  assert.deepEqual(parseRussianCommand('!купить '+name.toLowerCase()),{type:'buy',catalogId:kind});
  assert.deepEqual(parseRussianCommand('!экипировать '+name.toLowerCase()),{type:'equip',selector:kind});
 }
});

test('pre-feature custom catalogs still load with their original pistol and shop level gates',()=>{
 const legacy=structuredClone(rawConfig),melee=id=>Object.hasOwn(MELEE_COMMAND_NAMES,id);
 legacy.catalogs.weapons=legacy.catalogs.weapons.filter(w=>!melee(w.kind));
 legacy.catalogs.shop=legacy.catalogs.shop.filter(item=>!melee(item.id));
 legacy.gear.items=legacy.gear.items.filter(item=>!melee(item.id));
 legacy.progression.unlocks=legacy.progression.unlocks.filter(unlock=>!melee(unlock.id));
 for(const unlock of legacy.progression.unlocks.filter(u=>u.skill==='shooting')){
  shopItem(unlock.id,legacy).requiredLevel=unlock.level=unlock.rank;
  unlock.skill=null;unlock.rank=0;
 }
 legacy.gear.items.push({id:'stick',name:'Палочка',category:'gear',weight:1,sellValue:5});
 legacy.progression.unlocks.push({id:'club',name:'Клуб',level:2,skill:null,rank:0});
 const cfg=loadGameConfig(legacy),w=world(),hero=w.players[0];
 ensureStarterLoadout(w,hero,'starter_legacy',cfg,{custodyInserts:[]},ids());
 assert.deepEqual(loadout(w),[starter[0]]);
 assert.equal(shopRefusal(w,hero,shopItem('shotgun',cfg),cfg),'LOCKED_ITEM');
 hero.level=3;
 assert.equal(shopRefusal(w,hero,shopItem('shotgun',cfg),cfg),null);
});

test('reset grants both starter weapons once, preserving the pistol grant ID and old-format saves',()=>{
 const w=world(),hero=w.players[0],intents={custodyInserts:[]},newId=ids();
 const joinGrant=ensureStarterLoadout(w,hero,'starter_join',config,intents,newId);
 assert.deepEqual(loadout(w),starter);
 assert.strictEqual(ensureStarterLoadout(w,hero,'starter_join',config,intents,newId),null);
 assert.deepEqual(w.starterGrants.map(grant=>grant.eventId),['starter_join','starter-stick:starter_join']);
 assert.equal(w.items.every(item=>sellValue(item,config)===0),true);
 assert.deepEqual(intents.custodyInserts.map(row=>[row.cause,row.from,row.to.kind]),[
  ['starter',null,'equipped'],['starter',null,'inventory'],
 ]);
 const oldWorld=structuredClone(w);
 oldWorld.items=oldWorld.items.filter(item=>item.catalogId==='pistol');
 oldWorld.starterGrants=oldWorld.starterGrants.filter(grant=>grant.itemId===joinGrant.itemId);
 oldWorld.players[0].unlocks=['pistol'];
 const second={...structuredClone(oldWorld.players[0]),id:'p_melee:stick'};
 oldWorld.players.push(second);
 const legacyIntents={custodyInserts:[]};
 ensureStarterWeapon(oldWorld,second,'starter_second_join',config,legacyIntents,newId);
 validateWorld(oldWorld,config);
 for(const player of oldWorld.players)resetRunEconomy(oldWorld,player,'defeat',config,legacyIntents,newId);
 for(const player of oldWorld.players){
  assert.deepEqual(loadout({items:oldWorld.items.filter(item=>item.ownerId===player.id)}),starter);
  assert.ok(oldWorld.starterGrants.some(grant=>grant.playerId===player.id&&grant.eventId==='starter:defeat:'+player.id));
 }
 validateWorld(oldWorld,config);

 hero.skills.endurance=6;hero.resources.coins=500;
 resetRunEconomy(w,hero,'defeat',config,intents,newId);
 assert.deepEqual(loadout(w),starter);
 assert.equal(hero.skills.endurance,6);
 assert.equal(hero.resources.coins,config.starter.coins);
 assert.deepEqual(w.starterGrants.slice(-2).map(grant=>grant.eventId),['starter:defeat:p_melee','starter-stick:starter:defeat:p_melee']);
 assert.equal(w.items.filter(item=>item.location.kind==='lost').length,2);
 const after=structuredClone({w,intents});
 resetRunEconomy(w,hero,'defeat',config,intents,newId);
 assert.deepEqual({w,intents},after);
 validateWorld(w,config);
});

const enemy=(id,x,y,hp=100)=>({id,kind:'brute',position:{x,y},hp,maxHp:hp,routeId:null,
 damage:1,speedCellsPerGameSecond:0,attackIntervalGameMs:1000,attackRangeCells:0,
 resistances:[{kind:'ballistic-damage',reductionRatio:.25}],routeProgress:null,targetId:null,effects:[]});

test('combat, threat and public stats agree on raw damage and the browser targets the melee impact',()=>{
 const w=world(),hero=w.players[0],intents={custodyInserts:[]},newId=ids();
 ensureStarterLoadout(w,hero,'starter_combat',config,intents,newId);
 w.phase='hero-defense';w.phaseDueGameMs=null;w.map.kind='outpost';
 hero.position={x:14.5,y:14.5};hero.defenseAnchor={x:14,y:14};
 const stick=w.items.find(item=>item.catalogId==='stick');
 const originalWeapon=equipItem(w,hero,stick,config,intents.custodyInserts,newId);
 grantRanks(hero,'shooting',20,config);
 assert.equal(viewWorld(w).players[0].combat.damage,10,'shooting rank does not increase melee damage');
 grantRanks(hero,'endurance',20,config);
 const meleeDamage=13;
 let combat=viewWorld(w).players[0].combat;
 assert.equal(combat.maxTargets,1);assert.equal(combat.damage,meleeDamage);
 near(weaponDps(w,hero,config),meleeDamage*1000/combat.intervalGameMs);
 w.enemies=[enemy('out-of-reach',16.5,14.5)];
 stepHeroDefense(w,config);
 assert.equal(w.enemies[0].hp,100);
 assert.equal(w.events.filter(event=>event.sourceId===hero.id).length,0);

 const impact={x:15.5,y:14.5};
 w.enemies.push(enemy('first',impact.x,impact.y,13),enemy('second',14.5,15.5));
 const buffer=new EffectBuffer();
 buffer.accept(viewWorld(w));
 w.gameMs=50;w.lastObservedWallMs=1050;
 stepHeroDefense(w,config);
 assert.equal(w.enemies.find(e=>e.id==='first').hp,13);
 const attack=w.events.find(event=>event.kind==='shot'&&event.sourceId===hero.id);
 buffer.accept(viewWorld(w));
 const strike=buffer.active(w.lastObservedWallMs,false,w.gameMs).find(effect=>effect.style==='melee');
 assert.deepEqual(strike?.target,impact);
 assert.equal(strike?.pellets.length,0);
 w.gameMs=attack.shot.impactGameMs;w.lastObservedWallMs=1000+w.gameMs;
 stepHeroDefense(w,config);
 assert.deepEqual(w.enemies.map(e=>[e.id,e.hp]),[['out-of-reach',100],['second',100]]);
 assert.equal(w.events.find(event=>event.kind==='hit'&&event.sourceId===hero.id).amount,meleeDamage);

 equipItem(w,hero,originalWeapon,config,intents.custodyInserts,newId);
 combat=viewWorld(w).players[0].combat;
 near(combat.damage,16.8);
 near(weaponDps(w,hero,config),16.8);
 w.gameMs=1000;w.lastObservedWallMs=2000;
 stepHeroDefense(w,config);
 w.gameMs=w.events.findLast(event=>event.kind==='shot').shot.impactGameMs;w.lastObservedWallMs=1000+w.gameMs;
 stepHeroDefense(w,config);
 near(w.events.filter(event=>event.kind==='hit'&&event.sourceId===hero.id).at(-1).amount,12.6);
});

test('endurance adds HP and new routes gain 20% base speed at every hero level',()=>{
 for(const level of [1,20]){
  const w=world(),hero=w.players[0],origin=w.map.entryCells[0];hero.level=level;
  const target=w.map.walkable.find(cell=>findPath(w.map,origin,cell)?.length===4);
  const before=planMove(w,hero,target,'route_before',config);
  assert.equal(before.speedCellsPerGameSecond,1);
  assert.equal(before.dueGameMs-w.gameMs,3000);
  grantRanks(hero,'endurance',20,config);
  assert.equal(hero.maxHp,config.starter.hp+20*config.progression.hpPerEndurance);
  assert.equal(hero.hp,hero.maxHp);
  const after=planMove(w,hero,target,'route_after',config);
  assert.equal(after.speedCellsPerGameSecond,1.2);
  assert.equal(after.dueGameMs-w.gameMs,2500);
  assert.equal(before.speedCellsPerGameSecond,1,'the previously planned route retains its speed');
  hero.role='medic';
  near(heroSpeed(hero,config),1.2*(config.roles.medicSpeedFactor??1));
 }
});

test('a held melee weapon adds 20% speed and absorbs 30% of enemy hits, 45% together with armor; the HD defense role adds 10% more',()=>{
 const hits=[];
 for(const [weapon,armor,speed,taken] of [['pistol',false,1,20],['stick',false,1.2,12],['stick',true,1.2,9],['pistol',true,1,17]]){
  const w=world(),hero=w.players[0],intents={custodyInserts:[]},newId=ids(),origin=w.map.entryCells[0];
  ensureStarterLoadout(w,hero,'starter_buff',config,intents,newId);
  if(weapon==='stick')equipItem(w,hero,w.items.find(item=>item.catalogId==='stick'),config,intents.custodyInserts,newId);
  if(armor){const bought=purchase(w,hero,shopItem('armor'),config,intents.custodyInserts,newId);equipItem(w,hero,w.items.find(item=>item.id===bought.itemId),config,intents.custodyInserts,newId);}
  const target=w.map.walkable.find(cell=>findPath(w.map,origin,cell)?.length===4);
  near(planMove(w,hero,target,'route_buff',config).speedCellsPerGameSecond,speed);
  near(viewWorld(w).players[0].combat.speedCellsPerGameSecond,speed);
  near(viewWorld(w).players[0].combat.incomingDamageMultiplier,1-(weapon==='stick'?.3:0)-(armor?.15:0));
  w.phase='hero-defense';w.phaseDueGameMs=null;w.map.kind='outpost';
  hero.position={x:14.5,y:14.5};hero.defenseAnchor={x:14,y:14};hero.hp=hero.maxHp=100;
  w.enemies=[{...enemy('biter',15.5,14.5,1_000_000),damage:20,attackRangeCells:1.5}];
  stepHeroDefense(w,config);
  near(100-hero.hp,taken);hits.push(taken);
 }
 assert.deepEqual(hits,[20,12,9,17]);
});

test('Discord commands grant and persist the loadout, finish training, buy and equip both weapon branches',async t=>{
 const tuned=structuredClone(rawConfig);
 tuned.tasks.trainingGameMs=150;
 tuned.tasks.trainingXp=10;
 for(const id of ['knife','shotgun']){
  const {cost}=shopItem(id);
  tuned.starter.coins+=cost.coins;
  tuned.starter.ore+=cost.ore;
 }
 const cfg=loadGameConfig(tuned),file=join(fixture(),'melee-commands.sqlite');
 let wall=100000,mono=0,store=new SQLiteStore(file);
 const clock={wallNow:()=>wall,monotonicNow:()=>mono};
 const open=()=>createEngine({store,config:cfg,clock,testMode:true,domains:gameplayDomains()});
 let engine=await open();
 t.after(async()=>{await engine.close();store.close();});
 const say=(input,id)=>{
  const command=parseRussianCommand(input);assert.ok(command.type,input);wall+=300;
  return engine.dispatch({kind:'discord',actorId:'100',commandId:'discord:'+id,receivedWallMs:wall},command);
 };
 const current=()=>store.load().checkpoint.world;
 const admin=async (operation,id)=>{
  const {map,phaseId}=current();
  const result=await engine.dispatch({kind:'admin',actorId:'admin',commandId:'admin:'+id,receivedWallMs:wall,
   expected:{mapId:map.id,phaseId}},operation);
  assert.equal(result.ok,true,result.code+': '+result.message);
  return result;
 };
 const tick=async()=>{wall+=50;mono+=50;await engine.advance(wall,mono);};
 const joined=await say('!старт','start');
 assert.equal(joined.ok,true);
 assert.deepEqual(loadout(current()),starter);
 assert.deepEqual(await say('!старт','start'),joined);
 const initial=current().items.map(item=>item.id).sort();
 await engine.close();store.close();store=new SQLiteStore(file);engine=await open();
 assert.deepEqual(current().items.map(item=>item.id).sort(),initial);
 for(const id of initial)assert.deepEqual(store.custody(id).map(row=>row.cause),['starter']);
 const rejoined=await say('!старт','start-again');
 assert.ok(rejoined.ok||rejoined.code==='ALREADY_JOINED',rejoined.code);
 assert.deepEqual(loadout(current()),starter);
 const text=result=>[result.message,...(result.data?.textPages??[])].join('\n');
 const catalog=text(await say('!магазин','shop'));
 assert.match(catalog,/нож +\| +2 /u);
 assert.match(catalog,/дробовик +\| +3 /u);
 const shopCell=current().map.stations.find(station=>station.kind==='shop').cell;
 const enterShop=id=>admin({type:'admin-player-teleport',playerId:current().players[0].id,cell:shopCell},id);
 await enterShop('shop-before-training');
 const refused=await say('!купить нож','early-knife');
 assert.equal(refused.code,'LOCKED_ITEM');
 assert.match(refused.message,/выносливость 2 ранга/);

 async function train(command,skill,rank,stationKind){
  const stage=current(),playerId=stage.players[0].id,cell=stage.map.stations.find(station=>station.kind===stationKind).cell;
  await admin({type:'admin-player-teleport',playerId,cell},'station-'+skill);
  const training=await say(command,'train-'+skill);
  assert.equal(training.ok,true,training.message);
  for(let ticks=0;current().players[0].skills[skill]<rank&&ticks<10;ticks++)await tick();
  assert.equal(current().players[0].skills[skill],rank);
  // Factor 40: 10 XP per rank; 2 endurance ranks stay at level 1, the 3rd shooting rank (50 XP in total) reaches level 2.
  assert.equal(current().players[0].level,skill==='shooting'?2:1);
  assert.equal((await say('!отмена','cancel-'+skill)).ok,true);
 }
 await train('!выносливость','endurance',2,'endurance');
 await enterShop('shop-for-knife');
 assert.equal((await say('!купить нож','knife')).code,'PURCHASED');
 assert.equal((await say('!оружие нож','equip-knife')).code,'ALREADY_EQUIPPED');// run28: bought weapons are equipped at once
 assert.equal(engine.publicSnapshot().players[0].weapon.catalogId,'knife');
 await train('!тир','shooting',3,'range');
 await enterShop('shop-for-shotgun');
 assert.equal((await say('!купить дробовик','shotgun')).code,'PURCHASED');
 assert.equal((await say('!оружие дробовик','equip-shotgun')).code,'ALREADY_EQUIPPED');
 assert.equal(engine.publicSnapshot().players[0].weapon.catalogId,'shotgun');
 const help=buildHelpReference(cfg);
 assert.match(help.skills.find(skill=>skill.id==='endurance').effect,/\+1,5%.*\+30%.*\+20%/);
 assert.equal(help.shop.items.find(item=>item.id==='knife').requirement,'выносливость 2 ранга');

 await admin({type:'admin-phase',action:'td'},'td');
 await admin({type:'admin-phase',action:'hero'},'defense');
 assert.equal((await say('!оружие нож','defense-knife')).code,'EQUIPPED');
 const wallX=current().map.layout.wallColumn;
 const heroCell={x:wallX+4,y:14},playerId=current().players[0].id;
 await admin({type:'admin-player-teleport',playerId,cell:heroCell},'defense-teleport');
 await admin({type:'admin-enemy-spawn',kind:'brute',count:1,cell:{x:heroCell.x+1,y:heroCell.y}},'enemy');
 await tick();await tick();
 const strike=current().events.find(event=>event.sourceId===playerId&&event.kind==='shot'&&event.text==='knife');
 assert.ok(strike,'equipped melee weapon attacks in the normal battle loop');
 for(let n=strike.gameMs;n<strike.shot.impactGameMs;n+=50)await tick();
 near(current().events.find(event=>event.kind==='hit'&&event.sourceId===playerId&&event.targetId===strike.targetId).amount,14*1.03);

 const previousRun=current().runId;
 await admin({type:'admin-hull-health',target:'core',hp:0},'force-defeat');
 assert.notEqual(current().runId,previousRun);
 assert.deepEqual(loadout(current()),starter);
 await engine.close();store.close();store=new SQLiteStore(file);engine=await open();
 assert.deepEqual(loadout(current()),starter);
 for(const item of current().items)assert.deepEqual(store.custody(item.id).map(row=>row.cause),['starter']);
});
