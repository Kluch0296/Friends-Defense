// Longer battles: HP pools x5 at the same damage. Recovery per use is x5 in Preparation only, and a world saved under the old balance migrates once.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {moduleAt} from '../helpers.mjs';
const {frameWorld}=await moduleAt('tests/frame-world.mjs');
const {generateCamp}=await moduleAt('src/domain/map.ts');
const {fortStaticOk}=await moduleAt('src/domain/home-defense.ts');
const {loadGameConfig}=await moduleAt('src/domain/config.ts');
const {restoreWorldInfo}=await moduleAt('src/domain/state.ts');
const {startMedicalTask,completeMedicalTask}=await moduleAt('src/domain/medical.ts');
const {stepFiniteTasks}=await moduleAt('src/domain/tasks.ts');
const {actionUnavailable}=await moduleAt('src/application/commands.ts');
const {deriveThreatBudget}=await moduleAt('src/domain/difficulty.ts');
const raw=JSON.parse(readFileSync('config/game.json','utf8'));
const config=loadGameConfig(raw);

const hero=(id,hp,maxHp)=>({id,name:id,level:1,xp:0,skills:{shooting:0,endurance:0,medicine:0},hp,maxHp,role:'defense',resources:{coins:0,ore:0,medkits:0},joined:true,deployed:true,manualPassive:false,lastEngagementWallMs:0,position:{x:4.5,y:12.5},anchor:{x:4,y:12},defenseAnchor:{x:4,y:12},motionEpoch:0,task:null,cooldowns:{}});
function world(players){
 const map=generateCamp('map_hp_scale',config);
 const entry=map.entryCells[0];
 const placed=players.map(p=>({...p,position:{x:entry.x+.5,y:entry.y+.5},anchor:{...entry},defenseAnchor:{...entry}}));
 const w=frameWorld({stateVersion:1,gameMs:0,lastObservedWallMs:1000,speed:1,testMode:true,runId:'run_hp',waveId:'wave_hp',phaseId:'phase_hp',map,items:[],starterGrants:[],players:placed},config);
 w.enemies=[];w.leaks=[];w.forts=[];w.counters={};
 return w;
}

test('the shipped balance applies higher TD prices, lower TD damage and stronger HD defenses', ()=>{
 assert.deepEqual(config.combat.enemies.slice(0,4).map(e=>[e.kind,e.hp]),[['runner',100],['fighter',190],['frost-resistant',250],['brute',440]]);
 assert.equal(config.combat.wallHp,2600);assert.equal(config.combat.coreHp,3500);
 assert.deepEqual(config.catalogs.forts.map(f=>[f.kind,f.maxHp]),[['barricade',975],['sentry',300]]);
 assert.equal(config.starter.hp,500);assert.equal(config.progression.hpPerLevel,11);assert.equal(config.progression.hpPerEndurance,10);
 const dmg=kind=>config.catalogs.towers.find(t=>t.kind===kind).levels.map(l=>l.damage);
 const roundedDmg=kind=>dmg(kind).map(damage=>Number(damage.toFixed(3)));
 assert.deepEqual(roundedDmg('frost'),[2,2.7,3.4]);assert.deepEqual(roundedDmg('machinegun'),[14,18.9,23.8]);
 assert.deepEqual(roundedDmg('spikes'),[35,47.25,59.5]);assert.deepEqual(roundedDmg('trap'),[0,0,0]);
 assert.deepEqual(roundedDmg('fire'),[40,54,68]);
 assert.equal(config.catalogs.towers.find(t=>t.kind==='fire').levels[0].effects.find(e=>e.kind==='burn').magnitude,7);
 assert.equal(config.combat.maxBurnDps,35);
 assert.equal(config.catalogs.forts.find(f=>f.kind==='sentry').damage,15);
 assert.deepEqual(config.catalogs.towers.map(({kind,cost})=>[kind,cost.coins,cost.ore]),[
  ['frost',72,3],['fire',91,4],['machinegun',86,3],['spikes',39,2],['trap',52,2],['ballista',135,6],['mortar',120,5],['arc',105,5],['beacon',150,8],['watchtower',260,26]
 ]);
 assert.deepEqual(config.catalogs.towers.map(({levels})=>levels.flatMap(({upgradeCost:cost})=>cost?[[cost.coins,cost.ore]]:[])),[
  [[28,1],[54,2]],[[48,2],[96,3]],[[13,1],[26,1]],[[15,1],[30,1]],[[39,2],[78,2]],[[46,1],[91,3]],[[92,3],[180,5]],[[32,1],[63,2]],[],[]
 ]);
});

test('the threat budget does not inflate with the x5 HP: a starter hero keeps the old power factor', ()=>{
 const d=config.difficulty,player={playerId:'p_a',activity:'active',lifeState:'alive',eligible:true,contribution:1,weaponDps:12,maxHp:config.starter.hp,power:12+d.hpPowerWeight*config.starter.hp};
 const b=deriveThreatBudget({players:[player],fortDps:0,wave:1,previousBudget:null,enemyLimitBudget:1000,coefficients:d});
 assert.ok(b.powerFactor<1&&b.powerFactor>0.98,'power factor '+b.powerFactor);
});

test('a medkit heals for base plus rank bonus in every phase and ignores legacy cooldowns', ()=>{
 const price=id=>config.catalogs.shop.find(s=>s.id===id).cost;
 assert.equal(config.catalogs.shop.some(s=>s.id==='field-ration'),false);
 assert.deepEqual(price('medkit'),{coins:20,ore:0,medkits:0});
 assert.deepEqual(config.tasks.repairCost,{coins:2,ore:0,medkits:0});
 const use=config.catalogs.actions.find(a=>a.commandType==='use-consumable');
 assert.equal(use.durationGameMs,5000);
 assert.equal(use.cooldownGameMs,0);
 for(const phase of ['preparation','td-build','td-assault','hero-defense']){
  const w=world([hero('p_a',100,500)]),p=w.players[0];
  w.phase=phase;p.resources.medkits=1;p.skills.medicine=7;p.cooldowns[use.id]=20000;
  assert.equal(actionUnavailable(use,p,w,true),null,phase);
  assert.ok(startMedicalTask(w,p,'heal',p,'self-heal',config).ok);
  assert.equal(p.hp,100);
  assert.equal(p.task.dueGameMs,5000);
  w.gameMs=5000;
  stepFiniteTasks(w,{heal:(w,p,t)=>completeMedicalTask(w,p,t,config)});
  assert.equal(p.hp,235,phase);
  assert.equal(p.resources.medkits,0);
 }
});

test('a world saved under the old balance migrates once to the x5 pools and keeps every damage ratio', ()=>{
 const w=world([hero('p_a',60,100),hero('p_b',0,100)]);
 w.players[1].lifeState='wounded';w.players[1].bleedDueGameMs=45000;
 for(const s of w.walls){s.maxHp=400;s.hp=400;}w.walls[0].hp=100;
 w.core.maxHp=500;w.core.hp=250;
 const old=structuredClone(w);
 const first=restoreWorldInfo(structuredClone(old),config);
 assert.equal(first.upgraded,true);
 const m=first.world;
 assert.equal(m.walls[0].maxHp,2600);assert.equal(m.walls[0].hp,650);assert.equal(m.walls[1].hp,2600);
 assert.equal(m.core.maxHp,3500);assert.equal(m.core.hp,1750);
 assert.deepEqual(m.players.map(p=>[p.hp,p.maxHp]),[[300,500],[0,500]]);
 // Idempotent: the migrated world is recognised as current and nothing scales a second time.
 const second=restoreWorldInfo(structuredClone(m),config);
 assert.equal(second.upgraded,false);assert.deepEqual(second.world.players.map(p=>p.maxHp),[500,500]);assert.equal(second.world.core.maxHp,3500);
 // A world created under the current balance is untouched.
 const fresh=restoreWorldInfo(structuredClone(world([hero('p_a',500,500)])),config);
 assert.equal(fresh.upgraded,false);assert.equal(fresh.world.players[0].maxHp,500);
});

test('existing HD defenses adopt the new balance once and keep their damage ratios', ()=>{
 const w=world([hero('p_a',500,500)]);
 [w.walls[0].hp,w.walls[1].hp,w.walls[2].hp]=[1500,0,2000];
 for(const wall of w.walls.slice(0,3))wall.maxHp=2000;
 for(const def of config.catalogs.forts){
  const cell=w.homeMap.walkable.filter(cell=>fortStaticOk(w.homeMap,cell))[w.forts.length];
  const stats=def.kind==='barricade'?{hp:300,maxHp:750,damage:null}:{hp:200,maxHp:300,damage:10};
  w.forts.push({id:'fort_'+def.kind,mapId:w.homeMap.id,cell,ownerId:'p_a',kind:def.kind,level:1,
   rangeCells:def.rangeCells,intervalGameMs:def.intervalGameMs,...stats});
 }
 const restored=restoreWorldInfo(w,config);
 assert.equal(restored.upgraded,true);
 assert.deepEqual(restored.world.walls.slice(0,3).map(({hp,maxHp})=>[hp,maxHp]),[[1950,2600],[0,2600],[2600,2600]]);
 assert.deepEqual(restored.world.forts.map(({hp,maxHp,damage})=>[hp,maxHp,damage]),[[390,975,null],[200,300,15]]);
 assert.deepEqual(restoreWorldInfo(restored.world,config),{world:restored.world,upgraded:false});
});
