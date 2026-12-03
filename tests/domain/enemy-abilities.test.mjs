import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {moduleAt,fixture} from '../helpers.mjs';

// The bestiary, wave plan (themes, bosses, budget shares) and the ability engine in both the TD and the Hero Defense step.
const {loadGameConfig}=await moduleAt('src/domain/config.ts');
const {generateTDMap,campMapFor,distance,sameCell}=await moduleAt('src/domain/map.ts')
const {validateWorld}=await moduleAt('src/domain/state.ts');
const {createEngine}=await moduleAt('src/application/engine.ts');
const {SQLiteStore}=await moduleAt('src/infrastructure/sqlite-store.ts');
const {createTDRuntime,beginTDAssault,stepTDCombat,towerFrom}=await moduleAt('src/domain/td.ts');
const {lockThreat,bindThreatSchedule,collectThreatInputs}=await moduleAt('src/domain/difficulty.ts');
const {forcedKinds,waveTheme}=await moduleAt('src/domain/wave-plan.ts');
const abilities=await moduleAt('src/domain/enemy-abilities.ts');
const hero=await moduleAt('src/domain/hero.ts');
const {frameWorld}=await moduleAt('tests/frame-world.mjs');
const {ENEMY_KINDS}=await moduleAt('src/shared/enemies.ts');
const raw=JSON.parse(readFileSync('config/game.json','utf8')),config=loadGameConfig(raw);
const def=kind=>config.combat.enemies.find(e=>e.kind===kind);
const centreOf=cell=>({x:cell.x+.5,y:cell.y+.5});

function fixtureBaseline(w){const r=w.tdRuntime,eventId='tdbase_'+createHash('sha256').update(JSON.stringify([w.runId,w.waveId,w.map.id,r.scheduleIdentity])).digest('hex').slice(0,32),terminalOutcomes=w.enemySchedule.filter(e=>['killed','leaked','admin-resolved'].includes(e.outcome)).map(e=>({id:e.id,status:e.outcome})),sourceStats=structuredClone(w.stats),sourceReserve=w.teamReserve;w.stats.teamReserve=sourceReserve;w.tdBaseline={eventId,runId:w.runId,waveId:w.waveId,mapId:w.map.id,scheduleIdentity:r.scheduleIdentity,terminalOutcomes,sourceStats,sourceReserve,remainderCursor:w.remainderCursor%2520};}
async function tdWorld(wave=1){
 const file=join(fixture(),'world.sqlite'),store=new SQLiteStore(file),engine=await createEngine({store,config,clock:{wallNow:()=>1000000,monotonicNow:()=>0},testMode:true});
 let w;try{await engine.dispatch({kind:'simulator',actorId:'sim:ab-0',commandId:'sim:ab-join-0',receivedWallMs:1000000},{type:'join',displayName:'AB'});w=structuredClone(store.load().checkpoint.world);}
 finally{await engine.close();}
 store.close();w.wave=wave;w.map=generateTDMap('ability-test-'+wave,config);w.phase='td-build';w.phaseId='phase_ab_build_'+wave;w.phaseStartedGameMs=w.gameMs;w.phaseDueGameMs=w.gameMs+config.phases.tdBuildGameMs;
 for(const p of w.players){p.deployed=true;p.deployedMapId=w.map.id;p.position=centreOf(w.map.entryCells[0]);p.anchor={...w.map.entryCells[0]};}
 return w;
}
function planned(w){lockThreat(w,config,collectThreatInputs(w,config),{previousBudget:null});w.tdRuntime=createTDRuntime(w,config);bindThreatSchedule(w,w.tdRuntime,config);fixtureBaseline(w);validateWorld(w,config);return w;}
function startAssault(w){w.phase='td-assault';w.phaseId='phase_ab_assault';w.phaseStartedGameMs=w.gameMs;w.phaseDueGameMs=null;beginTDAssault(w);w.speed=1;}
function pushOutSchedule(w){for(const e of w.enemySchedule)if(e.outcome==='scheduled')e.dueGameMs=w.gameMs+1e9;}
function stepFor(w,steps){for(let i=0;i<steps;i++){w.gameMs+=50;stepTDCombat(w,{},config);}}
// An admin-style spawn: the enemy is a registered active schedule entry, so the whole world still validates.
function adminEnemy(w,kind,id,cell,overrides={}){
 const route=w.map.routes[0],e=abilities.createEnemy(w,config,def(kind),{id,position:centreOf(cell??route.cells[0]),routeId:route.id,routeProgress:0});Object.assign(e,overrides);
 const r=w.tdRuntime,offset=w.gameMs-(r.scheduleBaseGameMs??r.assaultStartedGameMs);(r.adminSchedule??=[]).push({id,kind,routeId:route.id,dueOffsetGameMs:offset});w.enemySchedule.push({id,kind,routeId:route.id,dueGameMs:w.gameMs,outcome:'active'});w.enemies.push(e);return e;
}
const free=(w,kind,id,x,y,overrides)=>({...abilities.createEnemy(w,config,def(kind),{id,position:{x,y},routeId:null,routeProgress:null}),...overrides});

test('every monster kind is configured once and ability rows are checked by the config loader',()=>{
 assert.equal(config.combat.enemies.length,ENEMY_KINDS.length);
 assert.deepEqual(config.combat.enemies.map(e=>e.kind).sort(),[...ENEMY_KINDS].sort());
 const clone=()=>structuredClone(raw),index=raw.combat.enemies.findIndex(e=>e.kind==='shaman');
 let bad=clone();bad.combat.enemies[index].abilities=[{kind:'aura-heal',radius:3}];assert.throws(()=>loadGameConfig(bad),/INVALID_CONFIG/);
 bad=clone();bad.combat.enemies[index].abilities=[{kind:'aura-heal',radius:3,hpPerSec:10,extra:1}];assert.throws(()=>loadGameConfig(bad),/INVALID_CONFIG/);
 bad=clone();bad.combat.enemies[index].abilities=[{kind:'summon',spawn:'shaman',count:1,everyGameMs:1000,maxAlive:1}];assert.throws(()=>loadGameConfig(bad),/INVALID_CONFIG/);
 bad=clone();bad.combat.waves.events.push({kind:'slimeling',firstWave:5,every:5,count:1,scaleEvery:5});assert.throws(()=>loadGameConfig(bad),/INVALID_CONFIG/);
 for(const e of config.combat.enemies)if(e.bossOnly)assert.ok(config.combat.waves.events.some(ev=>ev.kind===e.kind),e.kind+' has an event');
});

test('bosses and commanders are forced into the wave on schedule and dropped when the budget cannot carry them',()=>{
 assert.deepEqual(forcedKinds(10,200,250,config),['boss-warlord']);
 assert.deepEqual(forcedKinds(10,50,250,config),[]);
 assert.deepEqual(forcedKinds(9,500,250,config),[]);
 assert.deepEqual(forcedKinds(15,300,250,config),['captain']);
 assert.deepEqual(forcedKinds(20,400,250,config),['boss-hive-queen']);
 assert.deepEqual(forcedKinds(50,900,250,config),['boss-dragon']);
 assert.deepEqual(forcedKinds(60,2000,250,config),['boss-warlord','boss-warlord']);
});

test('a boss wave locks, schedules the boss inside the budget and the whole world validates',async()=>{
 const w=await tdWorld(10);planned(w);
 const kinds=w.tdRuntime.schedule.map(e=>e.kind),cost=kind=>def(kind).threatCost;
 assert.equal(kinds.filter(k=>k==='boss-warlord').length,1);
 assert.equal(kinds.reduce((sum,k)=>sum+cost(k),0),w.threatLock.lockedBudget);
 assert.ok(kinds.every(k=>!def(k).summonOnly&&!(def(k).bossOnly&&k!=='boss-warlord')));
 assert.ok(w.threatLock.composition.some(c=>c.kind==='boss-warlord'&&c.count===1));
 const again=createTDRuntime(w,config);assert.equal(again.scheduleIdentity,w.tdRuntime.scheduleIdentity,'the plan is reproducible');
});

test('budget shares keep support kinds rare and the wave theme is seeded and reproducible',async()=>{
 const w=await tdWorld(20);planned(w);
 const budget=w.threatLock.lockedBudget,count=new Map();for(const e of w.tdRuntime.schedule)count.set(e.kind,(count.get(e.kind)??0)+1);
 for(const [kind,n] of count){const d=def(kind);if(d.maxBudgetShare)assert.ok(n*d.threatCost<=Math.max(d.threatCost,d.maxBudgetShare*budget)+1e-9,kind+' stays within its share');}
 const kinds=config.combat.enemies.filter(e=>e.unlockWave<=20&&!e.summonOnly&&!e.bossOnly);
 assert.equal(waveTheme(w,config,kinds)?.id,waveTheme(w,config,kinds)?.id);
 const themes=new Set();for(let i=0;i<60;i++)themes.add(waveTheme({runId:'r'+i,waveId:'w'+i,wave:20},config,kinds)?.id);
 assert.ok(themes.size>=5,'several themes occur: '+[...themes]);
});

test('auras speed up, shield and rage allies in range only; the source is not buffed by itself',async()=>{
 const w=await tdWorld();
 w.enemies=[free(w,'drummer','d',5.5,5.5),free(w,'runner','near',6.5,5.5),free(w,'runner','far',20.5,5.5),free(w,'banner-bearer','b',5.5,6.5)];
 abilities.stepEnemyAbilities(w,config,()=>false);
 const by=id=>w.enemies.find(e=>e.id===id);
 assert.deepEqual(by('near').buff,{speed:1.3,damage:1.25,armor:0.2},'haste 30%, rage 25%, armor 20% (strongest of each)');
 assert.equal(by('far').buff,undefined);
 assert.equal(by('d').buff.speed,1,'the drummer is not hasted by itself');
 assert.equal(by('d').buff.damage,1.25);
});

test('enrage, regeneration (paused by burning) and healing auras work per 50 ms step',async()=>{
 const w=await tdWorld();
 const troll=free(w,'moss-troll','t',5.5,5.5,{hp:100});const fighter=free(w,'fighter','f',8.5,5.5,{hp:100}),shaman=free(w,'shaman','s',9.5,5.5),berserker=free(w,'berserker','b',20.5,5.5,{hp:100});
 w.enemies=[troll,fighter,shaman,berserker];
 for(let i=0;i<20;i++)abilities.stepEnemyAbilities(w,config,()=>false);
 assert.ok(Math.abs(troll.hp-108)<1e-6,'8 hp/s over one second');assert.ok(Math.abs(fighter.hp-110)<1e-6,'shaman heals 10 hp/s');
 assert.equal(berserker.buff?.speed,1.5);assert.equal(berserker.buff?.damage,1.5,'enrage below 50% hp');
 troll.effects=[{kind:'burn',magnitude:7,remainingGameMs:1000}];const before=troll.hp;abilities.stepEnemyAbilities(w,config,()=>false);assert.equal(troll.hp,before,'burning stops the regeneration');
});

test('shield absorbs first, armor aura reduces, evasion skips hits but not burn, rebirth happens once',()=>{
 const w={threatLock:undefined,gameMs:0};
 const knight=abilities.createEnemy(w,config,def('shieldbearer'),{id:'sb',position:{x:1,y:1},routeId:null,routeProgress:null});
 assert.equal(knight.shield,220);
 let hit=abilities.applyHit(config,knight,100,0.99);assert.deepEqual([hit.hpDamage,hit.dealt,knight.shield],[0,100,120]);
 hit=abilities.applyHit(config,knight,150,0.99);assert.deepEqual([hit.hpDamage,knight.shield],[30,0]);
 knight.buff={speed:1,damage:1,armor:0.2};hit=abilities.applyHit(config,knight,100,null);assert.equal(hit.hpDamage,80);
 const ghost=abilities.createEnemy(w,config,def('wraith'),{id:'wr',position:{x:1,y:1},routeId:null,routeProgress:null});
 assert.equal(abilities.applyHit(config,ghost,50,0.1).evaded,true);assert.equal(abilities.applyHit(config,ghost,50,0.9).evaded,false);assert.equal(abilities.applyHit(config,ghost,50,null).evaded,false,'burn cannot be evaded');
 const bone=abilities.createEnemy(w,config,def('bone-knight'),{id:'bk',position:{x:1,y:1},routeId:null,routeProgress:null});bone.hp=0;
 assert.equal(abilities.tryRebirth(config,bone),true);assert.equal(bone.hp,Math.ceil(bone.maxHp*0.35));assert.equal(bone.reborn,true);
 bone.hp=0;assert.equal(abilities.tryRebirth(config,bone),false);
 const roll=abilities.hitRoll('x','k');assert.ok(roll>=0&&roll<1);assert.equal(roll,abilities.hitRoll('x','k'));
});

test('boss hit points scale with the team and a boss carries its shield',async()=>{
 const w=await tdWorld(10);planned(w);
 const solo=abilities.createEnemy(w,config,def('boss-hive-queen'),{id:'q1',position:{x:1,y:1},routeId:null,routeProgress:null});
 w.threatLock.effectivePlayers=4;
 const team=abilities.createEnemy(w,config,def('boss-hive-queen'),{id:'q4',position:{x:1,y:1},routeId:null,routeProgress:null});
 assert.ok(Math.abs(team.maxHp/solo.maxHp-(1+config.combat.waves.bossHpPerPlayer*3))<0.01);
 assert.equal(team.maxShield>solo.maxShield,true);
});

test('tower suppression: corrosion, lull and the periodic jam follow the monsters nearby',async()=>{
 const w=await tdWorld();
 const cell={x:10,y:10};
 w.enemies=[free(w,'rust-mite','m',10.5,12.5),free(w,'lull-moth','l',10.5,8.5),free(w,'fog-wisp','f',12.5,10.5)];
 let jammed=0;const steps=8000/50;
 for(let i=0;i<steps;i++){w.gameMs=i*50;if(abilities.towerSuppression(w,config,cell).jammed)jammed++;}
 assert.ok(Math.abs(jammed/steps-2500/8000)<0.02,'jam covers 2.5 s of every 8 s, got '+jammed/steps);
 const s=abilities.towerSuppression(w,config,cell);assert.equal(s.damage,0.7);assert.equal(s.rate,0.6);
 assert.equal(abilities.towerSuppression(w,config,{x:30,y:20}).damage,1);
});

test('a summoner in a TD assault adds registered monsters up to its limit and the world still validates',async()=>{
 const w=await tdWorld(12);planned(w);startAssault(w);
 const mother=adminEnemy(w,'brood-mother','adminenemy_mother',null,{speedCellsPerGameSecond:0});
 stepFor(w,Math.ceil(6000/50)+2);
 const kids=w.enemies.filter(e=>e.summonerId===mother.id);
 assert.equal(kids.length,2);assert.ok(kids.every(k=>k.kind==='gnat-swarm'&&k.routeId===mother.routeId));
 assert.ok(kids.every(k=>w.enemySchedule.some(s=>s.id===k.id&&s.outcome==='active')&&w.tdRuntime.adminSchedule.some(s=>s.id===k.id)));
 stepFor(w,Math.ceil(6000/50)*5);
 assert.ok(w.enemies.filter(e=>e.summonerId===mother.id).length<=def('brood-mother').abilities.find(a=>a.kind==='summon').maxAlive);
 validateWorld(w,config);
});

test('a split monster dies into registered children that pay no reward',async()=>{
 const w=await tdWorld(4);planned(w);startAssault(w);pushOutSchedule(w);
 const p=w.players[0],route=w.map.routes[0],start=centreOf(route.cells[0]);
 const slime=adminEnemy(w,'bog-slime','adminenemy_slime',null,{speedCellsPerGameSecond:0,hp:1,maxHp:def('bog-slime').hp});
 const cell=w.map.buildable.filter(c=>!w.map.routes.some(r=>r.cells.some(x=>sameCell(x,c)))).find(c=>distance(centreOf(c),start)<=3);assert.ok(cell);
 const tower=towerFrom('machinegun',1,'tower_mg_split',p.id,cell,config);w.towers.push(tower);w.tdRuntime.attackDue.push({towerId:tower.id,nextAttackDueGameMs:w.gameMs});
 for(let i=0;i<100&&w.enemies.some(e=>e.id===slime.id);i++)stepFor(w,1);
 assert.ok(!w.enemies.some(e=>e.id===slime.id),'the slime is dead');
 const kids=w.enemies.filter(e=>e.summonerId===slime.id);assert.equal(kids.length,2);assert.ok(kids.every(k=>k.kind==='slimeling'));
 assert.ok(kids.every(k=>w.enemySchedule.some(s=>s.id===k.id&&s.outcome==='active')&&w.tdRuntime.adminSchedule.some(s=>s.id===k.id)));
 const before=p.resources.coins,killed=w.stats.tdKilled;
 for(let i=0;i<200&&w.enemies.some(e=>e.summonerId===slime.id);i++)stepFor(w,1);
 assert.ok(w.enemies.every(e=>e.summonerId!==slime.id),'the children were killed too');
 assert.equal(w.stats.tdKilled,killed+2);assert.equal(p.resources.coins,before,'summoned and split-off monsters give no reward');
});

// ── Hero Defense ───────────────────────────────────────────────────────────────────────────────────────────────────
function hdWorld(){
 const map=campMapFor('map_hd_ability',36,26);
 const player={id:'p_test',name:'Ира',level:1,xp:0,skills:{shooting:0,endurance:0,medicine:0},hp:500,maxHp:500,role:'defense',resources:{coins:0,ore:0,medkits:1},joined:true,deployed:true,manualPassive:false,lastEngagementWallMs:1000,position:{x:3.5,y:3.5},anchor:{x:3,y:3},defenseAnchor:{x:3,y:3},motionEpoch:0,task:null};
 const w=frameWorld({stateVersion:1,gameMs:0,lastObservedWallMs:1000,speed:1,testMode:true,runId:'run_test',waveId:'wave_test',phaseId:'phase_test',map,items:[],starterGrants:[],players:[player]},config);
 w.phase='hero-defense';w.phaseId='phase_test';w.phaseStartedGameMs=0;w.phaseDueGameMs=null;w.map=structuredClone(w.homeMap);w.map.kind='outpost';
 w.enemies=[];w.leaks=[];w.forts=[];w.counters={};w.gameMs=0;w.stats={damage:0,hdKilled:0};
 return w;
}
const wallAt=(w,x,y)=>w.walls.find(s=>s.cell.x===x&&s.cell.y===y);

test('HD: a sapper blows up at the wall, hurting the segments around it, and counts as killed',()=>{
 const w=hdWorld(),wall=wallAt(w,10,14),hp=wall.hp;
 w.enemies=[free(w,'sapper','sap',11.5,14.5,{routeId:'hd-main',routeProgress:0})];
 hero.stepHeroDefense(w,config);
 assert.equal(wall.hp,hp-260);assert.equal(wallAt(w,10,12).hp,hp-260,'inside the radius');assert.equal(wallAt(w,10,18).hp,hp,'outside the radius');
 assert.equal(w.enemies.length,0,'the sapper is gone at once');assert.equal(w.stats.hdKilled,1);
});

test('HD: a ram walks past a hero and applies siege damage to its assigned wall',()=>{
 const w=hdWorld(),wall=wallAt(w,10,14),hp=wall.hp,p=w.players[0];
 p.position={x:12.5,y:14.5};p.anchor={x:12,y:14};p.defenseAnchor=p.anchor;
 const ram=free(w,'ram','ram',12.5,14.5,{routeId:'hd-main',routeProgress:0});
 w.enemies=[ram];
 w.hdMonsterRoutes=[{enemyId:ram.id,assignments:1,coins:0,target:{kind:'wall',wallId:wall.id},waypoint:{x:11,y:14}}];
 hero.stepHeroDefense(w,config);
 assert.ok(ram.position.x<12.5,'the ram keeps moving even with a hero within reach');
 for(let i=0;i<60&&wall.hp===hp;i++){
  w.gameMs+=config.clock.fixedStepMs;
  hero.stepHeroDefense(w,config);
 }
 assert.equal(p.hp,p.maxHp);
 assert.equal(ram.targetId,wall.id);
 assert.equal(wall.hp,hp-def('ram').damage*4);
});

test('HD: a ram attacks a barricade blocking its route and the core beyond the wall',()=>{
 const siegeDamage=def('ram').damage*4;
 const w=hdWorld(),p=w.players[0];
 p.position={x:21.5,y:14.5};
 w.forts=Array.from({length:w.map.height},(_,y)=>({
  id:'fort_'+y,mapId:w.map.id,cell:{x:20,y},hp:200,maxHp:200,ownerId:p.id,
  kind:'barricade',level:1,damage:null,rangeCells:null,intervalGameMs:null,
 }));
 const ram=free(w,'ram','ram',p.position.x,p.position.y,{routeId:'hd-main',routeProgress:0});
 w.enemies=[ram];
 hero.stepHeroDefense(w,config);
 const fort=w.forts.find(f=>f.id===ram.targetId);
 assert.equal(fort?.hp,200-siegeDamage);
 assert.equal(p.hp,p.maxHp);

 const inside=hdWorld(),defender=inside.players[0],core=inside.map.layout.core;
 defender.position={x:core.x+core.width+.5,y:inside.core.cell.y+.5};
 const coreHp=inside.core.hp;
 const nextRam=free(inside,'ram','adminenemy_ram',defender.position.x,defender.position.y,{
  routeId:'hd-main',routeProgress:1,targetId:defender.id,
 });
 inside.enemies=[nextRam];
 hero.stepHeroDefense(inside,config);
 assert.equal(nextRam.targetId,inside.core.id);
 assert.equal(inside.core.hp,coreHp-siegeDamage);
 assert.equal(defender.hp,defender.maxHp);
});

test('HD: a banner raises the damage of allies against the wall',()=>{
 const w2=hdWorld(),wall2=wallAt(w2,10,14);
 w2.enemies=[free(w2,'fighter','fi',11.5,14.5,{routeId:'hd-main',routeProgress:0}),free(w2,'banner-bearer','bb',12.5,14.5,{routeId:'hd-main',routeProgress:0})];
 hero.stepHeroDefense(w2,config);
 assert.equal(wall2.maxHp-wall2.hp,def('fighter').damage*1.25,'rage raises the blow');
});

test('HD: a summoner adds monsters on the field',()=>{
 const w=hdWorld();
 const mother=free(w,'brood-mother','mom',30.5,14.5,{routeId:'hd-main',routeProgress:0,speedCellsPerGameSecond:0});w.enemies=[mother];
 for(let i=0;i<130;i++){w.gameMs=i*50;hero.stepHeroDefense(w,config);}
 assert.ok(w.enemies.filter(e=>e.summonerId==='mom').length>=2);
});

test('the admin can spawn every monster kind and rejects unknown ones',async()=>{
 const {validateAdminOperation}=await moduleAt('src/shared/validation.ts');
 for(const kind of ENEMY_KINDS)assert.equal(validateAdminOperation({type:'admin-enemy-spawn',kind,count:1}),true,kind);
 assert.equal(validateAdminOperation({type:'admin-enemy-spawn',kind:'dragon',count:1}),false);
});

test('a whole boss wave runs TD to Hero Defense with summons, leaks and handoff, and the world validates throughout',async()=>{
 const {gameplayDomains}=await moduleAt('tests/foundation-exports.ts'),{isEnemyView}=await moduleAt('src/shared/validation.ts');
 const domains=gameplayDomains(),intents=()=>({custodyInserts:[],taskNotices:[]});
 const w=await tdWorld(10);planned(w);
 w.phaseDueGameMs=w.gameMs;assert.equal(domains.phaseDeadline(w,intents(),config),true);assert.equal(w.phase,'td-assault');
 let summoned=0,sawBossLeak=false,hd=0,reachedHD=false;
 for(let i=0;i<30000&&hd<3000;i++){
  w.gameMs+=50;domains.combat(w,intents(),config);domains.phaseCompletion(w,intents(),config);
  summoned=Math.max(summoned,w.enemies.filter(e=>e.summonerId!==undefined).length+w.leaks.filter(e=>e.summonerId!==undefined).length);
  if(w.leaks.some(e=>e.kind==='boss-warlord')||w.enemies.some(e=>e.kind==='boss-warlord'&&w.phase==='hero-defense'))sawBossLeak=true;
  if(w.phase==='hero-defense'){hd++;reachedHD=true;}
  if(i%150===0&&w.phase!=='hero-defense')validateWorld(w,config);
  if(w.phase==='hero-defense'&&i%50===0)for(const e of w.enemies)assert.equal(isEnemyView(e),true,'enemy '+e.kind+' keeps a valid public shape');
 }
 assert.equal(reachedHD,true,'the assault handed the survivors to Hero Defense (the defense may then end on its own)');
 assert.ok(summoned>=1,'the warlord summoned wolf riders');assert.ok(sawBossLeak,'the boss walked through the unopposed assault');
});
