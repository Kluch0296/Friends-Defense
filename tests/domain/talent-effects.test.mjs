// Epic 9 ticket 6: effects of every purchasable talent and boss trophy.
// Each talent is checked with the talent and without it.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {moduleAt} from '../helpers.mjs';
import {frameWorld} from '../frame-world.mjs';

const [
 {loadGameConfig},{generateCamp},{ensureStarterLoadout,shopQuote,sellValue},{stepHeroDefense},E,S,{validateWorld},{heroSpeed},
 {applyHit},{waveTheme},{unlockedEnemies},{advanceGameplayPhase},{project},{isPublicSnapshot},{enterWound},
]=await Promise.all([
 'src/domain/config.ts','src/domain/map.ts','src/domain/economy.ts','src/domain/hero.ts','src/domain/talent-effects.ts','src/domain/scouting.ts',
 'src/domain/state.ts','src/domain/movement.ts','src/domain/enemy-abilities.ts','src/domain/wave-plan.ts','src/domain/difficulty.ts',
 'src/application/gameplay.ts','src/application/projection.ts','src/shared/validation.ts','src/domain/injury.ts',
].map(moduleAt));
const config=loadGameConfig(JSON.parse(readFileSync('config/game.json','utf8')));
const STEP=config.clock.fixedStepMs;
const ids=()=>{let serial=0;return prefix=>prefix+'_te_'+ ++serial;};
const enemy=(id,x,y,extra={})=>({id,kind:'brute',position:{x,y},hp:1_000_000,maxHp:1_000_000,routeId:null,damage:1,speedCellsPerGameSecond:0,
 attackIntervalGameMs:1000,attackRangeCells:0,resistances:[{kind:'ballistic-damage',reductionRatio:0},{kind:'frost-slow',reductionRatio:0}],
 routeProgress:null,targetId:null,effects:[],...extra});
const take=(p,...talents)=>{p.talents={taken:talents,respecs:0};return p;};

// Heroes with the starter loadout (pistol) on an outpost HD map. `spots` are hero positions; talents are added by the tests.
function hdWorld(spots=[{x:14.5,y:14.5}]){
 const map=generateCamp('map_te',config),cell=map.entryCells[0];
 const players=spots.map((_,i)=>({id:'p_'+(i+1),name:'Герой'+(i+1),level:10,xp:0,skills:{shooting:0,endurance:0,medicine:0},hp:100,maxHp:100,role:'defense',
  resources:{coins:2000,ore:100,medkits:1},joined:true,deployed:true,manualPassive:false,lastEngagementWallMs:1000,position:{x:cell.x+.5,y:cell.y+.5},
  anchor:{...cell},defenseAnchor:{...cell},motionEpoch:1,task:null}));
 const w=frameWorld({stateVersion:1,gameMs:0,lastObservedWallMs:1000,speed:1,testMode:true,runId:'run_te',waveId:'wave_te',phaseId:'phase_te',map,players,items:[],starterGrants:[]},config);
 const newId=ids();
 w.players.forEach((p,i)=>{ensureStarterLoadout(w,p,'starter_te_'+i,config,{custodyInserts:[]},newId);p.position={...spots[i]};p.defenseAnchor={x:Math.floor(spots[i].x),y:Math.floor(spots[i].y)};p.hp=p.maxHp=100;});
 w.phase='hero-defense';w.phaseDueGameMs=null;w.map.kind='outpost';w.enemies=[];w.leaks=[];w.counters={};
 return w;
}
const stepTo=(w,until)=>{while(w.gameMs<until){w.gameMs+=STEP;stepHeroDefense(w,config);}};
const firstShotDamage=w=>{stepHeroDefense(w,config);return w.pendingShots[0].damage;};

test('catalog: every purchasable talent and trophy is open and every effect id names a catalog entry',()=>{
 const bought=config.talents.catalog.filter(t=>t.kind!=='mastery');
 assert.equal(bought.length,25);
 assert.ok(bought.every(t=>t.enabled===true));
 assert.deepEqual(Object.values(E.TALENT).sort(),bought.map(t=>t.id).sort());
 assert.deepEqual(config.talents.catalog.filter(t=>t.squadAura).map(t=>t.squadAura).sort(),Object.values(E.AURA).sort());
});

test('Меткость: a ranged shot is 5% stronger at launch, and the watchtower factor sees the same bonus; melee is unchanged',()=>{
 const plain=hdWorld();plain.enemies=[enemy('e1',16.5,14.5)];
 const sharp=hdWorld();take(sharp.players[0],'marksman');sharp.enemies=[enemy('e1',16.5,14.5)];
 const base=firstShotDamage(plain);
 assert.ok(Math.abs(firstShotDamage(sharp)-base*1.05)<1e-9);
 assert.equal(E.weaponTalentFactor(sharp.players[0],true),1);
 assert.equal(E.weaponTalentFactor(sharp.players[0],false),1.05);
 assert.equal(E.weaponTalentFactor(plain.players[0],false),1);
});

test('Знамя: heroes within 3 cells of the aura holder (the holder too) deal +8%; farther heroes and a second banner do not add',()=>{
 const w=hdWorld([{x:14.5,y:14.5},{x:14.5,y:16.5},{x:14.5,y:20.5}]);
 take(w.players[0],'banner');
 assert.equal(E.launchDamageFactor(w,w.players[0],false,config),1.08);
 assert.equal(E.launchDamageFactor(w,w.players[1],false,config),1.08);
 assert.equal(E.launchDamageFactor(w,w.players[2],false,config),1);
 take(w.players[1],'banner');
 assert.equal(E.launchDamageFactor(w,w.players[1],false,config),1.08,'equal auras never stack');
 const none=hdWorld();assert.equal(E.launchDamageFactor(none,none.players[0],false,config),1);
});

test('Последний рубеж: below 25% core HP the squad deals +15% and attacks 1.15 times faster; not above it, not without the aura',()=>{
 const w=hdWorld();take(w.players[0],'last-stand');
 w.core.hp=Math.floor(w.core.maxHp*.24);
 assert.equal(E.lastStandActive(w,config),true);
 assert.equal(E.launchDamageFactor(w,w.players[0],false,config),1.15);
 assert.equal(E.lastStandInterval(w,1000,config),870);
 w.core.hp=Math.ceil(w.core.maxHp*.25);assert.equal(E.lastStandActive(w,config),false);
 const none=hdWorld();none.core.hp=1;assert.equal(E.lastStandActive(none,config),false);
});

test('Добивание, Охотник на вожаков, Знаток: per-target bonuses only with the talent and only on matching targets',()=>{
 const p=take({id:'p',feats:{species:['brute']}},'finisher','chief-hunter','connoisseur'),plain={id:'q',feats:{species:['brute']}};
 const low=enemy('e',0,0,{hp:29,maxHp:100}),high=enemy('e',0,0,{hp:30,maxHp:100,kind:'runner'});
 assert.equal(E.impactDamageFactor(p,low),1+.15+.1);
 assert.equal(E.impactDamageFactor(p,high),1,'30% HP is not below the threshold; runner is not in the bestiary');
 assert.equal(E.impactDamageFactor(p,enemy('c',0,0,{kind:'captain'})),1.3);
 assert.equal(E.impactDamageFactor(p,enemy('b',0,0,{kind:'boss-warlord'})),1.3);
 assert.equal(E.impactDamageFactor(plain,low),1);
 assert.equal(E.impactDamageFactor(undefined,low),1);
});

test('Добивание lands at impact: the same shot takes 15% more HP from a wounded target',()=>{
 const run=(talent)=>{const w=hdWorld();if(talent)take(w.players[0],talent);w.enemies=[enemy('e1',16.5,14.5,{hp:200,maxHp:1000})];stepTo(w,2000);return 200-w.enemies[0].hp;};
 const base=run(null),boosted=run('finisher');
 assert.ok(base>0);assert.ok(Math.abs(boosted-base*1.15)<1e-6,`${boosted} vs ${base}`);
});

test('Бронелом: a melee hit of the holder meets 15 points less aura armour; ranged and other heroes do not',()=>{
 const holder=take({id:'p'},'armor-breaker');
 assert.equal(E.armorPierceFor(holder,true),.15);assert.equal(E.armorPierceFor(holder,false),0);assert.equal(E.armorPierceFor({id:'q'},true),0);
 const armoured=()=>enemy('e',0,0,{buff:{speed:1,damage:1,armor:.3}});
 assert.ok(Math.abs(applyHit(config,armoured(),100,null,false,.15).hpDamage-85)<1e-9);
 assert.ok(Math.abs(applyHit(config,armoured(),100,null,false,0).hpDamage-70)<1e-9);
});

test('Подавление: a ranged hit slows the target by 15% for 1.5 s, refreshed by the next hit; melee does not slow',()=>{
 const w=hdWorld();const p=take(w.players[0],'suppression'),e=enemy('e1',16.5,14.5);w.enemies=[e];
 E.applyHitTalents(w,config,p,e,{melee:true,dealt:10,ignite:false});assert.equal(w.hdEffects,undefined);
 E.applyHitTalents(w,config,p,e,{melee:false,dealt:10,ignite:false});
 assert.equal(E.hdSpeedFactor(w,config,e),.85);
 w.gameMs=1000;E.applyHitTalents(w,config,p,e,{melee:false,dealt:10,ignite:false});
 assert.equal(w.hdEffects.length,1);assert.equal(w.hdEffects[0].expiresGameMs,2500);
 w.gameMs=2500;assert.equal(E.hdSpeedFactor(w,config,e),1);
 const plain=hdWorld();E.applyHitTalents(plain,config,plain.players[0],e,{melee:false,dealt:10,ignite:false});assert.equal(plain.hdEffects,undefined);
});

test('Подавление in battle: a slowed monster walks 15% shorter per step',()=>{
 const travel=(slowed)=>{const w=hdWorld();const e=enemy('e1',40.5,14.5,{speedCellsPerGameSecond:1,kind:'runner'});w.enemies=[e];
  if(slowed)w.hdEffects=[{enemyId:'e1',kind:'slow',sourceId:'p_1',magnitude:.15,createdGameMs:0,expiresGameMs:10000}];
  const x=e.position.x,y=e.position.y;w.gameMs+=STEP;stepHeroDefense(w,config);return Math.hypot(e.position.x-x,e.position.y-y);};
 const plain=travel(false),slow=travel(true);
 assert.ok(plain>0);assert.ok(Math.abs(slow-plain*.85)<1e-9,`${slow} vs ${plain}`);
});

test('Жало: a melee hit adds a 3/s poison stack for 4 s, at most three; the fourth refreshes the oldest; the ticks deal the damage',()=>{
 const w=hdWorld();const p=take(w.players[0],'stinger'),e=enemy('e1',40.5,14.5,{hp:1000,maxHp:1000});w.enemies=[e];
 for(let i=0;i<4;i++){w.gameMs=i*STEP;E.applyHitTalents(w,config,p,e,{melee:true,dealt:10,ignite:false});}
 assert.equal(w.hdEffects.length,3);assert.deepEqual(w.hdEffects.map(f=>f.createdGameMs).sort((a,b)=>a-b),[50,100,150]);
 const one=hdWorld();const q=take(one.players[0],'stinger'),f=enemy('e1',40.5,14.5,{hp:1000,maxHp:1000});one.enemies=[f];
 E.applyHitTalents(one,config,q,f,{melee:true,dealt:10,ignite:false});
 stepTo(one,5000);
 assert.ok(Math.abs(1000-f.hp-12)<1e-6,'3 per second for 4 seconds');
 assert.equal(one.hdEffects,undefined,'expired poison is dropped');
 const plain=hdWorld();E.applyHitTalents(plain,config,plain.players[0],f,{melee:true,dealt:10,ignite:false});assert.equal(plain.hdEffects,undefined);
});

test('Пепельный залп: every fifth ranged shot ignites for 20% of the damage dealt per second, 3 s, capped by maxBurnDps',()=>{
 const w=hdWorld();const p=take(w.players[0],'ash-volley');
 const flags=Array.from({length:10},()=>E.nextShotIgnites(w,p,false));
 assert.deepEqual(flags,[false,false,false,false,true,false,false,false,false,true]);
 assert.equal(E.nextShotIgnites(w,p,true),false,'melee swings are not shots');
 const e=enemy('e1',40.5,14.5,{hp:1000,maxHp:1000});w.enemies=[e];
 E.applyHitTalents(w,config,p,e,{melee:false,dealt:50,ignite:true});
 assert.equal(w.hdEffects[0].kind,'burn');assert.equal(w.hdEffects[0].magnitude,10);assert.equal(w.hdEffects[0].expiresGameMs-w.hdEffects[0].createdGameMs,3000);
 E.applyHitTalents(w,config,p,e,{melee:false,dealt:10000,ignite:true});
 assert.equal(w.hdEffects.reduce((s,f)=>s+f.magnitude,0),config.combat.maxBurnDps);
 stepTo(w,4000);assert.ok(Math.abs(1000-e.hp-config.combat.maxBurnDps*3)<1e-6);
 const plain=hdWorld();assert.equal(E.nextShotIgnites(plain,plain.players[0],false),false);
 // In battle: the fifth pistol shot carries the ignite flag.
 const b=hdWorld();take(b.players[0],'ash-volley');b.enemies=[enemy('e1',16.5,14.5)];
 stepTo(b,b.players[0].cooldowns?.hdAttack??0);let flagged=0;for(let i=0;i<200&&flagged===0;i++){b.gameMs+=STEP;stepHeroDefense(b,config);flagged=(b.pendingShots??[]).filter(s=>s.ignite).length;}
 assert.equal(flagged,1);
});

test('Холодная кровь: bleed lasts 60 s instead of 45 and monsters within 1.5 cells walk 30% slower (less with frost-slow resistance)',()=>{
 const w=hdWorld();const p=take(w.players[0],'cold-blood');
 assert.equal(E.bleedGameMsFor(p,config),60000);assert.equal(E.bleedGameMsFor(hdWorld().players[0],config),config.injury.bleedGameMs);
 const near=enemy('n',15.5,14.5),far=enemy('f',16.5,14.5),resist=enemy('r',14.5,15.5,{resistances:[{kind:'frost-slow',reductionRatio:.5}]});
 assert.ok(Math.abs(E.hdSpeedFactor(w,config,near)-.7)<1e-9);
 assert.equal(E.hdSpeedFactor(w,config,far),1);
 assert.ok(Math.abs(E.hdSpeedFactor(w,config,resist)-.85)<1e-9);
 p.hp=0;enterWound(w,p,config);assert.equal(p.bleedDueGameMs-w.gameMs,60000);
});

test('Плечом к плечу: +10% absorption only while another living deployed hero is within 1.5 cells',()=>{
 const w=hdWorld([{x:14.5,y:14.5},{x:15.5,y:15.5}]);take(w.players[0],'shoulder-to-shoulder');
 assert.equal(E.shoulderAbsorption(w,w.players[0]),.1);
 assert.equal(E.shoulderAbsorption(w,w.players[1]),0,'no talent');
 w.players[1].position={x:16.5,y:14.5};assert.equal(E.shoulderAbsorption(w,w.players[0]),0);
});

// A monster in melee reach of hero 1 only; it hits every second for `damage`.
const attacker=(damage)=>enemy('foe',15.3,14.5,{kind:'fighter',damage,attackRangeCells:1,attackIntervalGameMs:1000});

test('Второе дыхание: once per battle a wounding hit leaves 1 HP and 2 s of guard; the next lethal hit wounds',()=>{
 const w=hdWorld();const p=take(w.players[0],'second-wind');p.hp=5;w.enemies=[attacker(500)];
 w.gameMs+=STEP;stepHeroDefense(w,config);
 assert.equal(p.lifeState,'alive');assert.equal(p.hp,1);
 assert.equal(E.heroGuarded(w,p),true);
 stepTo(w,1500);assert.equal(p.hp,1,'the guard ignores the next hit');
 stepTo(w,3100);assert.equal(p.lifeState,'wounded','the second wounding hit lands');
 const plain=hdWorld();plain.players[0].hp=5;plain.enemies=[attacker(500)];plain.gameMs+=STEP;stepHeroDefense(plain,config);
 assert.equal(plain.players[0].lifeState,'wounded');
});

test('Ангел-хранитель: a holder within 3 cells lifts the fallen hero at once without a medkit, once per battle; not farther',()=>{
 const w=hdWorld([{x:14.5,y:14.5},{x:14.5,y:16.5}]);const fallen=w.players[0],angel=take(w.players[1],'guardian-angel');
 const medkits=angel.resources.medkits;fallen.hp=5;w.enemies=[attacker(500)];
 w.gameMs+=STEP;stepHeroDefense(w,config);
 assert.equal(fallen.lifeState,'alive');assert.equal(fallen.reviveCountThisWave,1);assert.equal(angel.resources.medkits,medkits);
 assert.equal(angel.feats?.revives,1);assert.ok(w.events.some(e=>e.kind==='revive'&&e.sourceId===angel.id&&e.targetId===fallen.id));
 fallen.hp=5;stepTo(w,1100);assert.equal(fallen.lifeState,'wounded','used once per battle');
 const far=hdWorld([{x:14.5,y:14.5},{x:14.5,y:18.5}]);take(far.players[1],'guardian-angel');far.players[0].hp=5;far.enemies=[attacker(500)];
 far.gameMs+=STEP;stepHeroDefense(far,config);assert.equal(far.players[0].lifeState,'wounded');
 const plain=hdWorld([{x:14.5,y:14.5},{x:14.5,y:16.5}]);plain.players[0].hp=5;plain.enemies=[attacker(500)];
 plain.gameMs+=STEP;stepHeroDefense(plain,config);assert.equal(plain.players[0].lifeState,'wounded');
});

test('Боевой клич: a deployed holder gives the squad +20% movement speed for the first 10 s of hero defense',()=>{
 const w=hdWorld([{x:14.5,y:14.5},{x:14.5,y:16.5}]);
 const before=heroSpeed(w.players[1],config,w);
 E.startBattleCry(w);assert.equal(heroSpeed(w.players[1],config,w),before,'no holder');
 take(w.players[0],'battle-cry');E.startBattleCry(w);
 assert.ok(Math.abs(heroSpeed(w.players[1],config,w)-before*1.2)<1e-9);
 w.gameMs=10000;assert.equal(heroSpeed(w.players[1],config,w),before);
});

test('Каменщик: walls and core gain 10% maximum HP, lose it with the aura, and a destroyed segment stays down',()=>{
 const w=hdWorld();const wall=w.walls[0],broken=w.walls[1],base=config.combat.wallHp;
 wall.hp=base-100;broken.hp=0;
 assert.equal(E.syncStonemason(w,config),false,'no aura, nothing changes');
 take(w.players[0],'stonemason');assert.equal(E.syncStonemason(w,config),true);
 assert.equal(wall.maxHp,Math.round(base*1.1));assert.equal(wall.hp,Math.round(base*1.1)-100);
 assert.equal(broken.hp,0);assert.equal(w.core.maxHp,Math.round(config.combat.coreHp*1.1));
 w.players[0].talents={taken:[],respecs:1};E.syncStonemason(w,config);
 assert.equal(wall.maxHp,base);assert.equal(wall.hp,base-100);assert.equal(w.core.maxHp,config.combat.coreHp);
});

test('Старатель, Интендант, Полевая аптечка: +1 ore per payout and supplies at the next Preparation only with the talent',()=>{
 assert.equal(E.prospectorOre(take({id:'p'},'prospector')),1);assert.equal(E.prospectorOre({id:'q'}),0);
 const w=hdWorld([{x:14.5,y:14.5},{x:14.5,y:16.5}]);take(w.players[0],'quartermaster','field-kit');
 const [a,b]=w.players,coins=[a.resources.coins,b.resources.coins],kits=[a.resources.medkits,b.resources.medkits];
 E.grantPreparationSupplies(w);
 assert.deepEqual([a.resources.coins,b.resources.coins],[coins[0]+20,coins[1]]);
 assert.deepEqual([a.resources.medkits,b.resources.medkits],[kits[0]+1,kits[1]]);
});

test('Торговец: shop prices drop 10% (rounded up), no item sells for more than its discounted price',()=>{
 const w=hdWorld();w.phase='preparation';const p=w.players[0];p.resources={coins:1e6,ore:1e6,medkits:0};p.level=20;
 const armor=config.catalogs.shop.find(e=>e.id==='armor');
 assert.deepEqual(shopQuote(w,p,armor,config).cost,armor.cost);
 take(p,'trader');
 assert.deepEqual(shopQuote(w,p,armor,config).cost,{coins:Math.ceil(armor.cost.coins*.9),ore:Math.ceil(armor.cost.ore*.9),medkits:0});
 for(const entry of config.catalogs.shop){
  const sell=sellValue({starter:false,catalogId:entry.id},config);
  assert.ok(sell<E.traderPrice(p,entry.cost).coins||entry.cost.coins===0,entry.id);
 }
});

test('Сапёр and Запасные чертежи: owner spikes hit 25% harder; the first tower on a TD map costs 80%',()=>{
 const w=hdWorld();take(w.players[0],'sapper','spare-blueprints');
 assert.equal(E.sapperFactor(w,{kind:'spikes',ownerId:'p_1'}),1.25);
 assert.equal(E.sapperFactor(w,{kind:'trap',ownerId:'p_1'}),1);
 assert.equal(E.sapperFactor(w,{kind:'spikes',ownerId:'p_other'}),1);
 const cost={coins:100,ore:7,medkits:0};
 assert.deepEqual(E.blueprintPrice(w,w.players[0],cost),{coins:80,ore:6,medkits:0});
 w.towers=[{id:'t',ownerId:'p_1'}];assert.deepEqual(E.blueprintPrice(w,w.players[0],cost),cost);
 w.towers=[];w.players[0].talents={taken:[],respecs:0};assert.deepEqual(E.blueprintPrice(w,w.players[0],cost),cost);
});

// ── Разведка ────────────────────────────────────────────────────────────────────────────────────────────────────────
function prepWorld(){
 const w=hdWorld([{x:14.5,y:14.5},{x:14.5,y:16.5}]);
 w.phase='preparation';w.phaseDueGameMs=w.gameMs;w.map.kind='camp';w.enemies=[];delete w.hdEffects;
 w.wave=12;w.players.forEach(p=>{p.eligibleWaveId=w.waveId;});
 return w;
}
test('Разведчик: Preparation forecast (theme, three kinds, scheduled leaders) without counts; exact counts from the TD start',()=>{
 const w=prepWorld();const scout=take(w.players[0],'scout'),other=w.players[1];
 assert.equal(S.scoutingView(w,other,config),undefined,'no scout, no Связист');
 const view=S.scoutingView(w,scout,config);
 const theme=waveTheme(w,config,unlockedEnemies(w.wave,config));
 assert.equal(view.forecast.wave,12);assert.equal(view.forecast.theme,theme?.name??null);
 assert.equal(view.forecast.kinds.length,3);assert.equal(view.composition,null);assert.equal(view.shared,false);
 assert.deepEqual(S.waveForecast({...w,wave:15},config).leaders,['captain']);
 assert.deepEqual(S.waveForecast({...w,wave:11},config).leaders,[]);
 // Lock the wave: the forecast theme is the theme the TD schedule used, and the exact counts appear.
 assert.equal(advanceGameplayPhase(w,config),true);assert.equal(w.phase,'td-build');
 const locked=S.scoutingView(w,scout,config);
 assert.equal(locked.forecast,null);
 const counts=new Map();for(const e of w.tdRuntime.schedule)counts.set(e.kind,(counts.get(e.kind)??0)+1);
 assert.deepEqual(new Map(locked.composition.map(e=>[e.kind,e.count])),counts);
 assert.equal(waveTheme(w,config,unlockedEnemies(w.wave,config))?.name??null,view.forecast.theme);
});

test('Разведчик does not change the wave: the same world locks the same schedule with and without scouts',()=>{
 const run=(talents)=>{const w=prepWorld();if(talents)take(w.players[0],...talents);S.scoutingView(w,w.players[0],config);advanceGameplayPhase(w,config);return w.tdRuntime.schedule;};
 assert.deepEqual(run(['scout','tracker','signaller']),run(null));
});

test('Следопыт and Связист: the busiest entrances and the leader time on the TD map; Связист shares everything with the squad',()=>{
 const w=prepWorld();w.wave=15;const scout=take(w.players[0],'scout','tracker'),other=w.players[1];
 advanceGameplayPhase(w,config);
 const view=S.scoutingView(w,scout,config),counts=new Map();
 for(const e of w.tdRuntime.schedule)counts.set(e.routeId,(counts.get(e.routeId)??0)+1);
 const most=Math.max(...counts.values());
 assert.ok(view.entrances.length>=1);assert.ok(view.entrances.every(e=>e.count===most&&counts.get(e.routeId)===most));
 const route=w.map.routes.find(r=>r.id===view.entrances[0].routeId);assert.deepEqual(view.entrances[0].cell,route.spawn);
 const leader=w.tdRuntime.schedule.find(e=>e.kind==='captain');assert.ok(leader,'wave 15 brings a captain');
 assert.equal(view.leaderDueGameMs,w.phaseDueGameMs-w.gameMs+Math.min(...w.tdRuntime.schedule.filter(e=>E.isLeaderKind(e.kind)).map(e=>e.dueOffsetGameMs)));
 assert.equal(S.scoutingView(w,other,config),undefined);
 scout.talents.taken.push('signaller');
 const shared=S.scoutingView(w,other,config);
 assert.equal(shared.shared,true);assert.deepEqual(shared.entrances,view.entrances);assert.deepEqual(shared.composition,view.composition);
 assert.equal(S.scoutingView(w,scout,config).shared,false);
});

test('snapshot: the scouting view and the HD effects pass validation; HD effects outside hero defense are refused',()=>{
 const w=prepWorld();take(w.players[0],'scout');
 const snap=project(w,config,'epoch',1,w.lastObservedWallMs,[]);
 assert.equal(isPublicSnapshot(snap),true);
 assert.equal(snap.players.find(p=>p.id==='p_1').scouting.forecast.wave,12);
 assert.equal('scouting' in snap.players.find(p=>p.id==='p_2'),false);
 const hd=hdWorld();hd.enemies=[enemy('e1',40.5,14.5)];
 hd.hdEffects=[{enemyId:'e1',kind:'burn',sourceId:'p_1',magnitude:5,createdGameMs:0,expiresGameMs:3000}];
 assert.doesNotThrow(()=>validateWorld(hd,config));
 hd.gameMs+=STEP;stepHeroDefense(hd,config);
 assert.deepEqual(hd.enemies[0].effects.map(e=>e.kind),['burn']);
 assert.doesNotThrow(()=>validateWorld(hd,config));
 const wrong=prepWorld();wrong.hdEffects=[{enemyId:'e1',kind:'burn',sourceId:'p_1',magnitude:5,createdGameMs:0,expiresGameMs:3000}];
 assert.throws(()=>validateWorld(wrong,config));
});

test('reply: !разведка names the forecast in Preparation, refuses politely without scouts, and lists counts and entrances in TD',async()=>{
 const {planBuiltinPresentation,builtinDecision}=await moduleAt('tests/discord-exports.ts');
 const reply=(w,p)=>planBuiltinPresentation(builtinDecision({ok:true,code:'SCOUTING',message:'Разведка.'}),w,p,{type:'scouting'},config,new Set(['scouting']),null);
 const w=prepWorld();w.wave=15;const scout=take(w.players[0],'scout','tracker');
 const none=reply(w,w.players[1]);assert.equal(none.summary,'Разведки нет: нужен талант «Разведчик» (`!взять Разведчик`) или Связист в отряде.');
 const prep=reply(w,scout);assert.equal(prep.summary,'Разведка · волна 15.');
 assert.ok(prep.header.some(line=>line.startsWith('Прогноз: тема ')&&line.includes('военачальники и боссы: Сотник')&&line.endsWith('Точный состав — с начала TD.')));
 assert.ok(!prep.header.some(line=>line.startsWith('Точный состав:')));
 advanceGameplayPhase(w,config);
 const td=reply(w,scout);
 assert.ok(td.header.some(line=>line.startsWith('Точный состав: ')));
 assert.ok(td.header.some(line=>line.startsWith('Больше всего врагов (')));
 assert.ok(td.header.some(line=>line.startsWith('Первый военачальник или босс появится через ')));
});
