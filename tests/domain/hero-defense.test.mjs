import test from 'node:test';
import assert from 'node:assert/strict';
import {moduleAt} from '../helpers.mjs';

const hero=await moduleAt('src/domain/hero.ts');
const movement=await moduleAt('src/domain/movement.ts');
const {startMedicalOrder,stepMedicalOrder,stepMedicAutomation}=await moduleAt('src/domain/medical.ts');
const {applyPlayerCommand}=await moduleAt('src/application/commands.ts');
const {campMapFor,findPath,mapFingerprint}=await moduleAt('src/domain/map.ts');
const {frameWorld}=await moduleAt('tests/frame-world.mjs');
const {loadGameConfig}=await moduleAt('src/domain/config.ts');
const enemy=(id,x,y)=>({id,kind:'runner',position:{x,y},hp:10,maxHp:10,routeId:null,damage:1,speedCellsPerGameSecond:1,attackIntervalGameMs:1000,attackRangeCells:1.5,resistances:[],routeProgress:null,targetId:null,effects:[]});
const config=loadGameConfig(JSON.parse((await import('node:fs')).readFileSync('config/game.json','utf8')));
const gun=()=>({id:'gun',ownerId:'p_test',catalogId:'pistol',condition:100,location:{kind:'equipped',playerId:'p_test',slot:'weapon'}});
// run25 H4: every fixture stands on the original home town (36×26, walls on x=10, core rect x0..2 y11..13, spawn column x=35).
// The hero stands on open grass at (14,14); the monster starts at (16.5,14.5), outside the wall.
function world(){
 const map=campMapFor('map_hd_fixture',36,26);
 const player={id:'p_test',name:'Ира',level:1,xp:0,skills:{shooting:0,endurance:0,medicine:0},hp:100,maxHp:100,role:'defense',resources:{coins:0,ore:0,medkits:1},joined:true,deployed:true,manualPassive:false,lastEngagementWallMs:1000,position:{x:14.5,y:14.5},anchor:{x:14,y:14},defenseAnchor:{x:14,y:14},motionEpoch:0,task:null};
 const w=frameWorld({stateVersion:1,gameMs:0,lastObservedWallMs:1000,speed:1,testMode:true,runId:'run_test',waveId:'wave_test',phaseId:'phase_test',map,items:[],starterGrants:[],players:[player]},config);
 w.phase='hero-defense';w.phaseId='phase_test';w.phaseStartedGameMs=0;w.phaseDueGameMs=null;w.map=structuredClone(w.homeMap);w.map.kind='outpost';
 w.items=[gun()];w.enemies=[enemy('enemy_1',16.5,14.5)];w.enemies[0].hp=100;w.leaks=[];w.forts=[];w.counters={};w.gameMs=0;w.stats={damage:0,hdKilled:0};
 return w;
}
function landHeroShot(w,c=config){
 const shot=w.events.findLast(event=>event.kind==='shot');
 assert.ok(shot?.shot);
 w.gameMs=shot.shot.impactGameMs;
 hero.stepHeroDefense(w,c);
}
// Simplify terrain for pursuit tests while retaining the town's usable gate.
function openGround(w){
 for(const map of [w.map,w.homeMap]){
  const {wallColumn}=map.layout,gate=12*map.width+wallColumn;
  map.terrain=Array(map.width*map.height).fill('grass');
  map.terrain[gate]='road';
  map.fingerprint=mapFingerprint({width:map.width,height:map.height,terrain:map.terrain,stations:map.stations,buildings:map.buildings,layout:map.layout});
 }
}
function fullWorld(){const map=campMapFor('map_move_test',36,26),cell=map.entryCells[0],p={id:'p_mover',name:'Mover',level:1,xp:0,skills:{shooting:0,endurance:0,medicine:0},hp:100,maxHp:100,role:'defense',resources:{coins:100,ore:100,medkits:10},joined:true,deployed:true,manualPassive:false,lastEngagementWallMs:1000,position:{x:cell.x+.5,y:cell.y+.5},anchor:{...cell},defenseAnchor:{...cell},motionEpoch:0,task:null};const w=frameWorld({stateVersion:1,gameMs:0,lastObservedWallMs:1000,speed:1,testMode:true,runId:'run_move_test',waveId:'wave_move_test',phaseId:'phase_test',map,items:[],starterGrants:[],players:[p]},config);w.phase='hero-defense';w.phaseId='phase_test';w.phaseStartedGameMs=0;w.enemies=[];w.leaks=[];w.forts=[];w.counters={};return w;}
const segmentAt=(w,x,y)=>{const s=w.walls.find(v=>v.cell.x===x&&v.cell.y===y);if(!s)throw new Error('NO_SEGMENT');return s;};
const barricade=(id,cell,hp=120)=>({id,mapId:'map_hd_fixture',cell,hp,maxHp:hp,ownerId:'p_test',kind:'barricade',level:1,damage:null,rangeCells:null,intervalGameMs:null});

test('shotgun uses a 90 degree total cone, distance order, stable IDs and a three target cap',()=>{
 const origin={x:0,y:0},aim={x:1,y:0},targets=[enemy('d',2,2),enemy('c',2,-2),enemy('b',3,0),enemy('a',3,0),enemy('outside',1,2)];
 assert.equal(hero.inShotgunCone(origin,aim,{x:2,y:2}),true);
 assert.equal(hero.inShotgunCone(origin,aim,{x:1,y:2}),false);
 assert.deepEqual(hero.selectWeaponTargets(origin,aim,targets,'shotgun',5,8).map(e=>e.id),['c','d','a']);
 assert.deepEqual(hero.selectWeaponTargets(origin,aim,targets,'pistol',5,8).map(e=>e.id),['outside']);
});

test('melee splash applies full damage to the targets selected by one HD attack',()=>{
 const edge=Math.sqrt(3)/2;
 const cases=[
  {kind:'battle-axe',primary:[1.55,0],damage:54,hit:[[1.8,.2],[2.3,-.2]],miss:[[1.49,.49],[1.55,-.51]]},
  {kind:'spear',primary:[.25,0],damage:61,hit:[[.5,edge],[.5,-edge],[1.4,0]],miss:[[.49,edge],[.49,-edge],[-.5,0],[1.41,0]]},
  {kind:'spear',primary:[0,0],damage:61,hit:[[0,-1]],miss:[[0,1],[1,0]]},
  {kind:'halberd',primary:[.25,0],damage:78,hit:[[-1,0],[0,-1],[0,1],[1.75,0]],miss:[[1.76,0]]},
  {kind:'war-hammer',primary:[.25,0],damage:90,hit:[],miss:[[.5,0]]},
 ];
 for(const {kind,primary,damage,hit,miss} of cases){
  const w=world(),p=w.players[0];
  p.unlocks.push(kind);
  w.items[0].catalogId=kind;
  const target=(id,[dx,dy])=>({...enemy(id,p.position.x+dx,p.position.y+dy),hp:100,maxHp:100,speedCellsPerGameSecond:0,attackRangeCells:0,damage:0});
  w.enemies=[target('primary',primary),...hit.map((point,i)=>target('hit_'+i,point)),...miss.map((point,i)=>target('miss_'+i,point))];
  hero.stepHeroDefense(w,config);
  const attacks=w.events.filter(event=>event.kind==='shot'&&event.sourceId===p.id);
  assert.equal(attacks.length,1,kind);
  assert.equal(attacks[0].targetId,'primary',kind);
  landHeroShot(w);
  const hits=w.events.filter(event=>event.kind==='hit'&&event.sourceId===p.id);
  assert.deepEqual(hits.map(event=>event.targetId).sort(),['primary',...hit.map((_,i)=>'hit_'+i)].sort(),kind);
  assert.ok(hits.every(event=>event.amount===damage),kind);
  assert.equal(w.waveContributions.hdDamage[p.id],damage*(hit.length+1),kind);
  assert.deepEqual(p.skillWork,{endurance:4*config.catalogs.weapons.find(weapon=>weapon.kind===kind).intervalGameMs},kind);
 }
});

test('rifle penetration subtracts percentage points and damage applies target armor after resistance',()=>{
 assert.equal(hero.heroDamage(100,.15,.2,.1),76);
 assert.equal(hero.heroDamage(100,.05,0,.1),100);
 assert.equal(hero.heroDamage(0,0,0),1);
});

test('hero attack cooldown stays on the player across role and equipment changes',()=>{
 const w=world(),p=w.players[0],enemyBefore=w.enemies[0].hp,shotInterval=config.catalogs.weapons.find(x=>x.kind==='pistol').intervalGameMs;
 hero.stepHeroDefense(w,config);assert.equal(p.cooldowns.hdAttack,shotInterval);assert.equal(w.enemies[0].hp,enemyBefore);
 const impact=w.events.find(event=>event.kind==='shot').shot.impactGameMs;
 p.role='attack';p.manualPassive=true;w.items[0].location={kind:'inventory',playerId:p.id};
 w.gameMs=impact-50;hero.stepHeroDefense(w,config);
 assert.equal(w.enemies[0].hp,enemyBefore,'the enemy remains unharmed through the preceding step');
 landHeroShot(w);
 assert.ok(w.enemies[0].hp<enemyBefore,'an already fired shot still lands after unequipping');assert.ok(Math.abs(w.waveContributions.hdDamage[p.id]-(enemyBefore-w.enemies[0].hp))<1e-9,'actual hero damage is credited to the resolved shooter');
 const afterShot=w.enemies[0].hp;assert.equal(p.cooldowns.hdAttack,shotInterval);
 w.items[0].location={kind:'equipped',playerId:p.id,slot:'weapon'};w.gameMs=shotInterval;hero.stepHeroDefense(w,config);assert.equal(p.cooldowns.hdAttack,shotInterval*2);assert.equal(w.enemies[0].hp,afterShot);landHeroShot(w);assert.ok(w.enemies[0].hp<afterShot);
});

test('attack-role fire during explicit movement still prefers a breach threat within weapon range',()=>{
 // run25 H4: a core threat is an enemy inside the wall (x < wallColumn); the wall threat stands outside it, nearer to the hero.
 const w=world(),p=w.players[0];p.role='attack';p.position={x:12.5,y:13.5};p.anchor={x:12,y:13};p.defenseAnchor={x:12,y:13};p.task={kind:'move',id:'explicit'};
 const wallThreat=enemy('wall_threat',13.5,13.5),coreThreat=enemy('core_threat',7.5,13.5);wallThreat.routeProgress=0;coreThreat.routeProgress=1;wallThreat.attackRangeCells=0;coreThreat.attackRangeCells=0;
 w.enemies=[wallThreat,coreThreat];p.unlocks.push('rifle');w.items[0].catalogId='rifle';
 hero.stepHeroDefense(w,config);
 landHeroShot(w);
 assert.ok(coreThreat.hp<coreThreat.maxHp,'the farther core-leg target wins the attack-role primary aim');assert.equal(wallThreat.hp,wallThreat.maxHp);
 w.gameMs=config.catalogs.weapons.find(x=>x.kind==='rifle').intervalGameMs;p.cooldowns.hdAttack=0;w.items[0].catalogId='pistol';
 hero.stepHeroDefense(w,config);
 landHeroShot(w);
 assert.ok(wallThreat.hp<wallThreat.maxHp,'the breach threat is beyond pistol range');
});

test('a hero busy with any finite task holds fire, while running to a point does not',()=>{
 for(const kind of ['build','upgrade','fortify','repair','revive','heal','mine','train']){
  const w=world(),p=w.players[0];p.task={kind,id:'busy_'+kind};
  hero.stepHeroDefense(w,config);
  assert.equal(p.cooldowns.hdAttack,undefined,kind+' consumes no offensive cooldown');assert.equal(w.events.some(event=>event.kind==='shot'),false,kind+' fires no shot');
  p.task=null;hero.stepHeroDefense(w,config);
  assert.equal(w.events.some(event=>event.kind==='shot'),true,'the same hero fires once the '+kind+' task ends');
 }
 const w=world(),p=w.players[0];p.task={kind:'move',id:'explicit'};
 hero.stepHeroDefense(w,config);
 assert.equal(w.events.some(event=>event.kind==='shot'),true,'a hero running to a point still fires');
});

test('medic holds a pending adjacent patient and suppresses automatic offensive fire',()=>{
 const w=world(),p=w.players[0],patient={...structuredClone(p),id:'patient',position:{x:15.5,y:14.5},lifeState:'wounded',hp:0,bleedDueGameMs:45000};
 p.role='medic';p.position={x:14.5,y:14.5};p.anchor={x:14,y:14};p.defenseAnchor={x:14,y:14};
 const distractor=enemy('distractor',15.5,15.5);distractor.attackRangeCells=0;w.players.push(patient);w.enemies=[distractor];
 hero.stepHeroDefense(w,config);
 assert.equal(distractor.hp,distractor.maxHp,'a nearby distractor does not override the pending medical intent');
 assert.equal(p.cooldowns.hdAttack,undefined,'no offensive cooldown is consumed while the patient is pending');
 assert.equal(w.stats.healing??0,0);assert.equal(w.stats.revives??0,0);
});

test('medic cancels only its active role chase on reaching patient range and remains non-treating',()=>{
 const w=fullWorld(),p=w.players[0],start={...p.position},patient={...structuredClone(p),id:'patient',position:{x:start.x+3,y:start.y},lifeState:'wounded',hp:0,bleedDueGameMs:45000};
 p.role='medic';w.players.push(patient);const distractor=enemy('distractor',start.x+2,start.y+1);distractor.attackRangeCells=0;w.enemies=[distractor];
 p.task=movement.planMove(w,p,{x:Math.floor(patient.position.x),y:Math.floor(patient.position.y)},'role_medic_approach',config);
 for(let tick=0;tick<60&&Math.hypot(p.position.x-patient.position.x,p.position.y-patient.position.y)>1.01;tick++){w.gameMs=tick*50;hero.stepHeroDefense(w,config);movement.stepMovement(w,50);}
 w.gameMs+=50;hero.stepHeroDefense(w,config);
 assert.ok(Math.hypot(p.position.x-patient.position.x,p.position.y-patient.position.y)<=1.01);assert.equal(p.task,null,'adjacent pending care cancels only the automatic chase');
 assert.equal(patient.hp,0);assert.equal(patient.lifeState,'wounded');assert.equal(w.stats.healing??0,0);assert.equal(w.stats.revives??0,0);assert.equal(w.enemies[0].hp,w.enemies[0].maxHp);
});

test('a sealed wall segment takes the monster hits one interval apart, and a breached segment lets it through to the core leg',()=>{
 const w=world(),e=w.enemies[0];w.players=[];w.items=[];const seg=segmentAt(w,10,12);seg.hp=3;
 e.position={x:11.5,y:12.5};e.damage=1;e.attackRangeCells=1.5;e.attackIntervalGameMs=1000;
 const hits=()=>w.events.filter(x=>x.kind==='hit'&&x.targetId===seg.id);
 for(let t=0;t<=950;t+=50){w.gameMs=t;hero.stepHeroDefense(w,config);}
 assert.equal(hits().length,1,'the first hit lands at once');assert.equal(seg.hp,2);assert.deepEqual(e.position,{x:11.5,y:12.5},'the monster holds at the wall face');
 for(let t=1000;t<=2000;t+=50){w.gameMs=t;hero.stepHeroDefense(w,config);}
 assert.equal(hits().length,3,'three interval-spaced hits break the segment');assert.equal(seg.hp,0);assert.deepEqual(e.position,{x:11.5,y:12.5});
 assert.ok(hits()[1].gameMs-hits()[0].gameMs>=1000&&hits()[2].gameMs-hits()[1].gameMs>=1000);
 for(let t=2050;t<=6000&&e.position.x>=10;t+=50){w.gameMs=t;hero.stepHeroDefense(w,config);}
 assert.ok(e.position.x<10,'the breached segment (rubble) is walked through');
 w.gameMs+=50;hero.stepHeroDefense(w,config);assert.equal(e.routeProgress,1,'the core leg starts once the monster is behind the wall column');assert.equal(e.routeId,'hd-main');assert.equal(e.targetId,null);
 assert.equal(hits().length,3,'the rubble is not attacked again');assert.equal(w.walls.filter(s=>s.hp<s.maxHp).length,1,'no other segment was damaged');
});

test('an enemy already in range attacks on its first tactical acquisition tick',()=>{
 const w=world(),e=w.enemies[0],p=w.players[0];e.position={...p.position};e.damage=10;e.attackRangeCells=1;e.attackIntervalGameMs=1000;p.hp=1;
 hero.stepHeroDefense(w,config);
 assert.equal(p.lifeState,'wounded');assert.equal(p.hp,0);assert.equal(w.events.filter(x=>x.kind==='hit'&&x.sourceId===e.id&&x.targetId===p.id).length,1);
 assert.equal(w.waveContributions.hdTaken[p.id],1,'damage taken records only the actual HP lost');
 assert.equal(w.counters['hd_enemy_'+e.id],1000,'the immediate hit stores the shared game-time attack cooldown');
});

test('a monster in range hits a hero across a live wall segment, and the segment is not attacked',()=>{
 // D5: no line of sight or wall gate for attacks on a living hero; heroes walk through walls and monsters strike within reach.
 const w=world(),e=w.enemies[0],p=w.players[0],seg=segmentAt(w,10,12);w.items=[];
 p.position={x:9.5,y:12.5};p.anchor={x:9,y:12};p.defenseAnchor={x:9,y:12};p.hp=100;
 e.position={x:11.2,y:12.5};e.attackRangeCells=2;e.damage=5;e.attackIntervalGameMs=1000;
 hero.stepHeroDefense(w,config);
 assert.equal(p.hp,95,'the monster strikes the hero in reach across the wall');assert.equal(e.targetId,p.id);
 assert.equal(seg.hp,seg.maxHp,'the wall segment is not attacked while a hero is in reach');
});

test('a monster behind the wall attacks the core from its configured range and the wall is untouched',()=>{
 for(const range of [1.5,.5,0]){
  const w=world(),e=w.enemies[0];w.players=[];w.items=[];w.core.hp=3;e.position={x:3.5,y:12.5};e.hp=1000;e.maxHp=1000;e.damage=1;e.attackRangeCells=range;e.attackIntervalGameMs=1000;
  for(let t=0;t<400&&w.core.hp>0;t++){w.gameMs=t*50;hero.stepHeroDefense(w,config);}
  const hits=w.events.filter(x=>x.kind==='hit'&&x.targetId===w.core.id);
  assert.equal(hits.length,3,`range ${range}: three hits land on the core`);
  assert.ok(hits[1].gameMs-hits[0].gameMs>=1000&&hits[2].gameMs-hits[1].gameMs>=1000,`range ${range}: hits respect the interval`);
  assert.ok(w.walls.every(s=>s.hp===s.maxHp),`range ${range}: no wall segment is touched from inside the town`);
 }
});

test('a sealed barricade line is breached before the monster passes, one interval-spaced hit at a time',()=>{
 // A full column of barricades on x=20 seals the way; the monster stops at the face and breaks the cheapest one (row 12).
 const w=world(),e=w.enemies[0];w.players=[];w.items=[];e.position={x:21.5,y:12.5};e.hp=1000;e.maxHp=1000;e.speedCellsPerGameSecond=2;e.attackRangeCells=1.01;e.attackIntervalGameMs=1000;e.damage=1;
 w.forts=Array.from({length:w.map.height},(_,y)=>barricade('fort_line_'+y,{x:20,y}));const target=w.forts[12];target.hp=3;target.maxHp=3;
 const hits=()=>w.events.filter(x=>x.kind==='hit'&&x.targetId===target.id);
 let t=0;for(;t<100&&w.forts.includes(target);t++){w.gameMs=t*50;hero.stepHeroDefense(w,config);if(w.forts.includes(target))assert.ok(e.position.x>=21,'the monster does not enter the sealed line');}
 assert.equal(hits().length,3,'the barricade takes three actual hits');assert.ok(hits()[1].gameMs-hits()[0].gameMs>=1000&&hits()[2].gameMs-hits()[1].gameMs>=1000,'hits respect the interval');
 assert.equal(w.forts.includes(target),false,'the breached barricade is removed');
 assert.ok(w.forts.filter(f=>f!==target).every(f=>f.hp===f.maxHp),'no other barricade of the line is attacked');
 assert.ok(w.walls.every(s=>s.hp===s.maxHp),'the wall column is not reached yet');
 w.gameMs=t*50;hero.stepHeroDefense(w,config);assert.ok(e.position.x<21.5,'the monster moves into the breach once it is open');
});

test('built sentry combat uses its catalog damage, range, and interval',()=>{
 const w=world(),e=w.enemies[0],def=config.catalogs.forts.find(f=>f.kind==='sentry');w.players=[];w.items=[];e.position={x:16.5,y:14.5};e.hp=100;e.maxHp=100;const fort={id:'sentry_test',mapId:w.map.id,cell:{x:13,y:14},hp:def.maxHp,maxHp:def.maxHp,ownerId:'p_test',kind:'sentry',level:1,damage:def.damage,rangeCells:def.rangeCells,intervalGameMs:def.intervalGameMs};w.forts=[fort];
 hero.stepHeroDefense(w,config);
 assert.equal(e.hp,100);
 assert.equal(w.counters['hd_sentry_'+fort.id],def.intervalGameMs);
 landHeroShot(w);assert.equal(e.hp,100-def.damage);
 w.gameMs=def.intervalGameMs-50;hero.stepHeroDefense(w,config);
 assert.equal(w.events.filter(event=>event.kind==='shot').length,1,'sentry waits for its catalog interval');
 w.gameMs=def.intervalGameMs;hero.stepHeroDefense(w,config);
 assert.equal(w.events.filter(event=>event.kind==='shot').length,2,'sentry reacquires when the catalog cooldown expires');
 assert.equal(e.hp,100-def.damage);
 landHeroShot(w);assert.equal(e.hp,100-def.damage*2);
});

test('hero ranged fire remains catalog and range based across a live wall',()=>{
 const w=world(),e=w.enemies[0],p=w.players[0],seg=segmentAt(w,10,12);e.position={x:11.5,y:12.5};e.hp=10000;e.maxHp=10000;e.attackRangeCells=0;p.position={x:9.5,y:12.5};p.anchor={x:9,y:12};p.defenseAnchor={...p.anchor};p.resources={coins:100,ore:10,medkits:1};
 hero.stepHeroDefense(w,config);landHeroShot(w);assert.ok(e.hp<e.maxHp,'the owned pistol fires at an in-range target across the wall: '+JSON.stringify({hp:e.hp,position:p.position,events:w.events,cooldowns:p.cooldowns}));assert.equal(seg.hp,seg.maxHp,'hero line of sight does not gate enemy or objective wall behavior');
});

test('assigned defense anchor drives defense, passive, medic fallback, and preserves manual tasks',()=>{
 const cases=[['defense','defense',false],['passive','attack',true],['medic','medic',false]];
 for(const [label,role,passive] of cases){
  const w=fullWorld(),p=w.players[0],c=structuredClone(config),prior={...p.anchor},target=w.map.walkable.find(cell=>Math.abs(cell.x-prior.x)+Math.abs(cell.y-prior.y)>=4&&findPath(w.homeMap,w.homeMap.entryCells[0],cell));
  assert.ok(target,'fixture has a reachable distinct defense anchor');p.role=role;p.manualPassive=passive;
  const result=applyPlayerCommand(w,p,{type:'set-anchor',cell:target},'set_'+label,undefined,c);assert.equal(result.code,'ANCHOR_SET');assert.deepEqual(p.anchor,prior,'set-anchor preserves the legacy movement anchor');assert.deepEqual(p.defenseAnchor,target);
  hero.stepHeroDefense(w,c);assert.ok(p.task?.id.startsWith('role_'),label+' automatically moves to its assigned home');assert.deepEqual(p.task.targetCell,target,label+' uses the assigned defenseAnchor');assert.deepEqual(p.anchor,prior);
  if(role==='medic')continue;
  for(let tick=0;tick<1000&&p.task;tick++)attackTick(w,c);
  assert.deepEqual(p.position,{x:target.x+.5,y:target.y+.5});
  assert.equal(p.task,null);
  hero.stepHeroDefense(w,c);
  assert.equal(p.defensePositionOrderPhaseId,undefined,'arrival consumes the explicit order');
 }
 const w=fullWorld(),p=w.players[0],c=structuredClone(config),prior={...p.anchor},target=w.map.walkable.find(cell=>Math.abs(cell.x-prior.x)+Math.abs(cell.y-prior.y)>=4&&findPath(w.homeMap,w.homeMap.entryCells[0],cell)),manual=w.map.walkable.find(cell=>Math.abs(cell.x-prior.x)+Math.abs(cell.y-prior.y)===1);
 p.role='defense';assert.ok(target&&manual);
 assert.equal(applyPlayerCommand(w,p,{type:'move',cell:manual},'manual_anchor_priority',undefined,c).code,'MOVING');
 assert.equal(applyPlayerCommand(w,p,{type:'set-anchor',cell:target},'set_manual_anchor',undefined,c).code,'ANCHOR_SET');
 hero.stepHeroDefense(w,c);assert.equal(p.task.id,'manual_anchor_priority','automatic role movement leaves a manual task intact');assert.deepEqual(p.task.targetCell,manual);
 for(let tick=0;tick<100&&p.task?.id==='manual_anchor_priority';tick++)attackTick(w,c);
 assert.deepEqual(p.position,{x:manual.x+.5,y:manual.y+.5});
 assert.deepEqual(p.defenseAnchor,target,'manual arrival preserves the newer explicit position');
 assert.deepEqual(p.task?.targetCell,target,'the newer explicit position is next');
});

test('attack crosses its former anchor radius and defense can pursue intruders beyond it',()=>{
 const w=fullWorld(),p=w.players[0],c=structuredClone(config),anchor={x:6,y:6},start={x:6,y:3},goal={x:6,y:9},radius=3.1,e=enemy('pursuit_target',goal.x+.5,goal.y+.5);w.items=[];w.enemies=[e];p.role='attack';p.position={x:start.x+.5,y:start.y+.5};p.anchor={...anchor};p.defenseAnchor={...anchor};e.attackRangeCells=0;c.roles.attackAcquire=6;c.roles.attackPursuit=radius;
 armForAttack(w,p,'pistol',c,.01);
 e.speedCellsPerGameSecond=0;
 openGround(w);const blockedIndex=7*w.map.width+6;w.map.terrain[blockedIndex]='blocked';w.homeMap.terrain[blockedIndex]='blocked';
 const ordinary=findPath(w.map,start,goal);assert.ok(ordinary.some(cell=>Math.hypot(cell.x-anchor.x,cell.y-anchor.y)>radius+1e-9),'ordinary BFS shortest path exits the pursuit disk');
 hero.stepHeroDefense(w,c);assert.ok(p.task?.id.startsWith('role_'),'eligible enemy starts an automatic chase');assert.deepEqual(p.task.targetCell,goal);assert.ok(p.task.route.some(cell=>Math.hypot(cell.x-anchor.x,cell.y-anchor.y)>radius+1e-9),'attack takes the short detour beyond the former radius');
 for(let tick=0;tick<200&&p.task;tick++)movement.stepMovement(w,50);
 assert.deepEqual(p.position,{x:goal.x+.5,y:goal.y+.5});
 p.position={x:7.5,y:7.5};p.role='defense';p.anchor={x:5,y:3};p.defenseAnchor={x:5,y:3};c.roles.defensePursuit=1;hero.stepHeroDefense(w,c);
 assert.ok(p.task?.id.startsWith('role_'));assert.deepEqual(p.task.targetCell,goal,'an intruder takes precedence over the new anchor');
 w.enemies=[];hero.stepHeroDefense(w,c);assert.equal(p.task,null,'without a threat the defender cancels its chase');
 assert.equal(config.roles.defensePursuit,1);assert.equal(config.roles.attackAcquire,10);assert.equal(config.roles.attackPursuit,6);
});

test('role chase cancels its stale route when the enemy enters the hero current cell',()=>{
 const w=fullWorld(),p=w.players[0],c=structuredClone(config),anchor={...p.anchor},e=enemy('same_cell_target',anchor.x+3.5,anchor.y+.5);w.items=[];w.enemies=[e];p.role='attack';p.position={x:anchor.x+.5,y:anchor.y+.5};p.anchor={...anchor};p.defenseAnchor={...anchor};c.roles.attackAcquire=6;c.roles.attackPursuit=6;e.routeProgress=1;e.attackRangeCells=1.1;
 armForAttack(w,p,'pistol',c,.01);
 e.speedCellsPerGameSecond=0;
 hero.stepHeroDefense(w,c);assert.ok(p.task?.id.startsWith('role_'),'eligible enemy starts an automatic chase');const held={...p.position};e.position={...p.position};
 hero.stepHeroDefense(w,c);assert.equal(p.task,null,'same-cell enemy target cancels only the stale automatic chase');movement.stepMovement(w,50);assert.deepEqual(p.position,held,'movement does not continue the old chase route');
});

function armForAttack(w,p,kind,c,range){
 w.items=[{...gun(),ownerId:p.id,catalogId:kind,location:{kind:'equipped',playerId:p.id,slot:'weapon'}}];
 if(!p.unlocks.includes(kind))p.unlocks.push(kind);
 if(range!==undefined)c.catalogs.weapons.find(weapon=>weapon.kind===kind).range=range;
}
function attackFixture(anchor,kind='knife',range){
 const w=world(),p=w.players[0],c=structuredClone(config);
 p.anchor={...anchor};p.defenseAnchor={...anchor};p.position={x:anchor.x+.5,y:anchor.y+.5};
 armForAttack(w,p,kind,c,range);
 assert.equal(applyPlayerCommand(w,p,{type:'set-role',role:'attack'},'attack_fixture',undefined,c).code,'ROLE_SET');
 return {w,p,c};
}
const heldEnemy=(id,x,y)=>({...enemy(id,x,y),hp:1000,maxHp:1000,attackRangeCells:0,speedCellsPerGameSecond:0});
function attackTick(w,c){
 w.gameMs+=c.clock.fixedStepMs;
 movement.stepMovement(w,c.clock.fixedStepMs);
 hero.stepHeroDefense(w,c);
}

test('HD defense and passive melee heroes pursue reachable threats in core, intruder, wall order',()=>{
 for(const activity of ['defense','manual-passive','auto-passive']){
  const {w,p,c}=attackFixture({x:16,y:12});
  if(activity==='defense')assert.equal(applyPlayerCommand(w,p,{type:'set-role',role:'defense'},'choose_defense',undefined,c).code,'ROLE_SET');
  if(activity==='manual-passive')p.manualPassive=true;
  if(activity==='auto-passive')w.lastObservedWallMs=p.lastEngagementWallMs+c.activity.inactiveWallMs;
  openGround(w);
  const core={...heldEnemy('core_attacker',3.5,12.5),attackRangeCells:1.5};
  const intruder=heldEnemy('intruder',8.5,20.5);
  const wall={...heldEnemy('wall_attacker',11.5,12.5),attackRangeCells:1.5};
  const reaches=(e)=>p.task?.targetCell&&Math.hypot(p.task.targetCell.x+.5-e.position.x,p.task.targetCell.y+.5-e.position.y)<=1.05;
  w.enemies=[wall,intruder,core];hero.stepHeroDefense(w,c);
  assert.equal(core.targetId,w.core.id);assert.ok(reaches(core),'core threat wins even when a wall threat is much nearer');
  for(let y=0;y<w.map.height;y++)w.map.terrain[y*w.map.width+6]='blocked';
  w.map.fingerprint+=':blocked';
  hero.stepHeroDefense(w,c);assert.ok(reaches(intruder),'reachable intruder wins when the core threat has no reachable firing position');
  openGround(w);
  w.enemies=[wall];hero.stepHeroDefense(w,c);assert.ok(reaches(wall),'wall attackers draw defenders beyond the old radius');
  for(let tick=0;tick<180&&!w.events.some(e=>e.kind==='shot'&&e.sourceId===p.id);tick++)attackTick(w,c);
  assert.equal(wall.targetId,p.id,'the enemy turns on the arriving defender');
  assert.ok(w.events.some(e=>e.kind==='shot'&&e.sourceId===p.id&&e.targetId===wall.id),'the defender closes to melee range after the retarget');
 }
});

test('defense stays where it finishes a kill until another threat appears',()=>{
 for(const passive of [false,true]){
  const anchor={x:8,y:8},{w,p,c}=attackFixture(anchor,'pistol',1.1);
  openGround(w);
  if(passive)p.manualPassive=true;
  else assert.equal(applyPlayerCommand(w,p,{type:'set-role',role:'defense'},'choose_defense',undefined,c).code,'ROLE_SET');
  const first={...heldEnemy('first_intruder',5.5,8.5),hp:1,maxHp:1};
  w.enemies=[first];
  for(let tick=0;tick<150&&!w.events.some(e=>e.kind==='shot');tick++)attackTick(w,c);
  const firingPosition={...p.position};
  assert.notDeepEqual(firingPosition,{x:anchor.x+.5,y:anchor.y+.5});
  landHeroShot(w,c);
  assert.equal(w.stats.hdKilled,1);
  for(let tick=0;tick<60;tick++)attackTick(w,c);
  assert.equal(p.task,null);
  assert.deepEqual(p.position,firingPosition);
  assert.deepEqual(p.defenseAnchor,anchor);

  w.enemies=[heldEnemy('next_intruder',5.5,12.5)];
  hero.stepHeroDefense(w,c);
  assert.ok(p.task?.id.startsWith('role_'),'the hero pursues the next threat');
 }
});

test('a defense chase through an ordered position leaves the order pending',()=>{
 const {w,p,c}=attackFixture({x:8,y:8},'pistol',.01);
 const destination={x:7,y:8};
 openGround(w);
 assert.equal(applyPlayerCommand(w,p,{type:'set-role',role:'defense'},'choose_defense',undefined,c).code,'ROLE_SET');
 assert.equal(applyPlayerCommand(w,p,{type:'set-anchor',cell:destination},'order_position',undefined,c).code,'ANCHOR_SET');
 w.enemies=[heldEnemy('chased_intruder',5.5,8.5)];
 for(let tick=0;tick<150&&p.position.x>=7;tick++)attackTick(w,c);
 assert.ok(p.position.x<7,'the chase continues through the ordered cell');
 w.enemies=[];
 hero.stepHeroDefense(w,c);
 assert.deepEqual(p.task?.targetCell,destination);
});

test('defense closes to knife range when one of two wall attackers retargets to a nearby hero',()=>{
 for(const addTeammate of [false,true]){
  const {w,p,c}=attackFixture({x:16,y:12});p.role='defense';openGround(w);
  const near={...heldEnemy('near_wall',11.05,11.25),attackRangeCells:1.5};
  const far={...heldEnemy('far_wall',11.15,14.5),attackRangeCells:1.5};
  w.enemies=[near,far];hero.stepHeroDefense(w,c);
  assert.equal(near.targetId,segmentAt(w,10,11).id);
  if(addTeammate)w.players.push({...structuredClone(p),id:'p_unarmed',task:null,position:{x:12.5,y:11.5},anchor:{x:12,y:11},defenseAnchor:{x:12,y:11}});
  for(let tick=0;tick<160&&!w.events.some(e=>e.kind==='shot'&&e.sourceId===p.id);tick++)attackTick(w,c);
  assert.equal(w.events.find(e=>e.kind==='shot'&&e.sourceId===p.id)?.targetId,near.id);
 }
});

test('HD defense fire ranks a core attacker over an intruder and a wall attacker',()=>{
 const {w,p,c}=attackFixture({x:14,y:12},'pistol',13);p.role='defense';
 const core={...heldEnemy('core_attacker',3.5,12.5),attackRangeCells:1.5};
 const intruder=heldEnemy('intruder',8.5,14.5),wall={...heldEnemy('wall_attacker',11.5,12.5),attackRangeCells:1.5};
 w.enemies=[wall,intruder,core];
 const fire=()=>{p.cooldowns.hdAttack=0;hero.stepHeroDefense(w,c);return w.events.findLast(e=>e.kind==='shot'&&e.sourceId===p.id)?.targetId;};
 assert.equal(fire(),core.id);
 w.enemies=[wall,intruder];assert.equal(fire(),intruder.id);
 w.enemies=[wall,heldEnemy('closer_but_not_a_threat',14.5,13.5)];assert.equal(fire(),wall.id);
});

test('attack keeps its target when the first step of a detour favors another enemy',()=>{
 const {w,p,c}=attackFixture({x:22,y:4},'pistol',.01);
 w.map.terrain[5*w.map.width+22]='blocked';
 w.enemies=[heldEnemy('a',22.5,9.5),heldEnemy('b',26.5,7.5)];
 hero.stepHeroDefense(w,c);
 assert.equal(p.attackIntent?.targetId,'a');
 assert.deepEqual(p.task.route[0],{x:23,y:4});
 const taskId=p.task.id;
 for(let i=0;i<6;i++){
  const x=p.position.x;attackTick(w,c);
  assert.equal(p.attackIntent?.targetId,'a');
  assert.equal(p.task.id,taskId);
  assert.ok(p.position.x>x,'the hero keeps traversing the first edge of the detour');
 }
});

test('attack starts north or south when a shortest chase can start vertically',()=>{
 for(const dy of [-1,1]){
  const {w,p,c}=attackFixture({x:14,y:14},'pistol',.01);
  openGround(w);
  w.enemies=[heldEnemy('offset_target',17.5,14.5+2*dy)];
  hero.stepHeroDefense(w,c);
  assert.deepEqual(p.task.route[0],{x:14,y:14+dy});
  assert.equal(p.task.route.length,5);
  attackTick(w,c);
  assert.equal(p.position.x,14.5);
  assert.ok((p.position.y-14.5)*dy>0);
 }
});

test('attack prefers the vertical start between equally close cells in weapon range',()=>{
 const {w,p,c}=attackFixture({x:14,y:14},'knife',1.01);
 openGround(w);
 w.enemies=[heldEnemy('offset_target',18.5,15.5)];
 hero.stepHeroDefense(w,c);
 assert.deepEqual(p.task.route[0],{x:14,y:15});
 assert.deepEqual(p.task.targetCell,{x:17,y:15});
 assert.equal(p.task.route.length,4);
});

test('replanning a chase keeps its current edge when the enemy crosses a cell boundary',()=>{
 const {w,p,c}=attackFixture({x:21,y:14},'pistol',.53);
 w.enemies=[{...heldEnemy('moving',18.15,14.5),speedCellsPerGameSecond:1}];
 hero.stepHeroDefense(w,c);
 assert.deepEqual(p.task.targetCell,{x:18,y:14});
 const originalTask=p.task.id;
 for(let i=0;i<6;i++){
  const x=p.position.x;attackTick(w,c);
  assert.ok(p.position.x<x,'a new destination must not send this hero back to the previous center');
 }
 assert.notEqual(p.task.id,originalTask);
 assert.deepEqual(p.task.targetCell,{x:17,y:14});
 assert.equal(p.attackIntent.targetId,'moving');
});

test('knife chase stops in weapon range and ignores a breach threat when selecting a route',()=>{
 const {w,p,c}=attackFixture({x:12,y:14});
 const outside=heldEnemy('outside',15.5,14.5),inside=heldEnemy('inside',8.5,14.5);
 w.enemies=[inside,outside];
 hero.stepHeroDefense(w,c);
 assert.equal(p.attackIntent?.targetId,'outside');
 assert.deepEqual(p.task.targetCell,{x:14,y:14},'the movement goal is a neighboring cell within knife range');
 for(let i=0;i<40&&p.task;i++)attackTick(w,c);
 assert.equal(p.task,null);
 assert.ok(p.position.x<outside.position.x);
 assert.equal(w.events.findLast(event=>event.kind==='shot')?.targetId,outside.id);
 landHeroShot(w,c);
 assert.ok(outside.hp<outside.maxHp);
 assert.equal(inside.hp,inside.maxHp);
});

test('attack selects another enemy when the closer enemy has no reachable approach',()=>{
 const {w,p,c}=attackFixture({x:12,y:14},'pistol',.01);
 openGround(w);
 for(const cell of [{x:13,y:14},{x:15,y:14},{x:14,y:13},{x:14,y:15}])w.map.terrain[cell.y*w.map.width+cell.x]='blocked';
 w.enemies=[heldEnemy('isolated',14.5,14.5),heldEnemy('reachable',12.5,17.5)];
 hero.stepHeroDefense(w,c);
 assert.equal(p.attackIntent?.targetId,'reachable');
 assert.deepEqual(p.task.targetCell,{x:12,y:17});
});

test('attack reacquires if a repaired wall keeps the current target unreachable',()=>{
 const {w,p,c}=attackFixture({x:13,y:13});
 openGround(w);
 const wall=segmentAt(w,10,13);
 wall.hp=0;
 const current=heldEnemy('current',10.5,13.9),reachable=heldEnemy('reachable',17.5,13.5);
 w.enemies=[current,reachable];
 hero.stepHeroDefense(w,c);
 assert.equal(p.attackIntent?.targetId,current.id);
 assert.deepEqual(p.task.targetCell,wall.cell);
 wall.hp=wall.maxHp;
 attackTick(w,c);
 assert.equal(p.attackIntent?.targetId,current.id,'the first missed route does not immediately drop the target');
 assert.equal(p.task,null,'the hero stops running toward the blocked approach cell');
 w.gameMs+=300;
 hero.stepHeroDefense(w,c);
 assert.equal(p.attackIntent?.targetId,reachable.id);
 assert.deepEqual(p.task.targetCell,{x:16,y:13});
});

test('attack starts chasing a distant enemy immediately and uses the gate',()=>{
 const {w,p,c}=attackFixture({x:7,y:12});
 openGround(w);
 w.enemies=[heldEnemy('at_spawn',35.5,12.5)];
 hero.stepHeroDefense(w,c);
 assert.equal(p.attackIntent?.targetId,'at_spawn');
 assert.ok(p.task.route.some(cell=>cell.x===w.map.layout.wallColumn&&cell.y===12));
 assert.ok(p.task.targetCell.x>p.anchor.x+6);
});

test('attack intercepts at two cells, keeps firing at that target, and reacquires after its death',()=>{
 const {w,p,c}=attackFixture({x:14,y:14},'pistol',3);
 openGround(w);
 const slow=heldEnemy('slow',18.5,14.5),fast=heldEnemy('fast',20.5,14.5);
 w.enemies=[fast,slow];
 const lastShot=()=>w.events.findLast(event=>event.kind==='shot'&&event.sourceId===p.id);
 hero.stepHeroDefense(w,c);
 assert.equal(p.attackIntent?.targetId,slow.id);
 assert.ok(p.task);

 fast.position.x=17.4;
 attackTick(w,c);
 assert.equal(p.attackIntent?.targetId,slow.id,'a nearby enemy less than two cells from the target does not take over');
 assert.equal(lastShot(),undefined,'firing uses the same target as pursuit');
 fast.position.x=16.5;
 attackTick(w,c);
 assert.equal(p.attackIntent?.targetId,fast.id,'exactly two cells qualifies for interception');
 assert.equal(p.task,null);
 assert.equal(lastShot()?.targetId,fast.id);

 const closer=heldEnemy('closer',14.5,13.5);
 w.enemies.push(closer);
 w.gameMs=p.cooldowns.hdAttack;
 hero.stepHeroDefense(w,c);
 assert.equal(p.attackIntent?.targetId,fast.id,'an engaged hero holds the same target even with a closer alternative');
 assert.equal(lastShot()?.targetId,fast.id);
 fast.hp=1;
 landHeroShot(w,c);
 assert.equal(w.enemies.includes(fast),false);
 assert.equal(p.attackIntent?.targetId,closer.id,'a kill resets the choice to the nearest remaining enemy');
});

test('attack does not switch back when the replacement briefly leaves weapon range',()=>{
 const {w,p,c}=attackFixture({x:14,y:14},'pistol',3);
 openGround(w);
 const slow=heldEnemy('slow',18.5,14.5),fast=heldEnemy('fast',20.5,14.5);
 w.enemies=[slow,fast];
 hero.stepHeroDefense(w,c);
 fast.position.x=16.5;
 attackTick(w,c);
 assert.equal(p.attackIntent?.targetId,fast.id);
 slow.position.x=16.5;
 fast.position.x=18.7;
 attackTick(w,c);
 assert.equal(p.attackIntent?.targetId,fast.id,'an immediate reversal after contact would cause unstable aim');
 assert.ok(p.task);
});

test('an engaged knife hero keeps its nearest target when a core attacker is in range',()=>{
 const {w,p,c}=attackFixture({x:4,y:12});
 const near=heldEnemy('near',4.8,12.5),core=heldEnemy('at_core',3.5,12.5);
 core.attackRangeCells=.6;
 w.enemies=[near,core];
 hero.stepHeroDefense(w,c);
 assert.equal(core.targetId,w.core.id);
 assert.equal(p.attackIntent?.targetId,'near');
 assert.equal(p.task,null);
 landHeroShot(w,c);
 assert.ok(near.hp<near.maxHp);
 assert.equal(core.hp,core.maxHp);
});

test('automatic pursuit and return preserve the saved defense anchor; explicit movement may replace it',()=>{
 const w=fullWorld(),p=w.players[0],c=structuredClone(config),anchor={...p.anchor},enemyCell={x:anchor.x+3,y:anchor.y};w.items=[];p.role='attack';c.roles.attackAcquire=6;c.roles.attackPursuit=4;const e=enemy('pursuit_target',enemyCell.x+.5,enemyCell.y+.5);e.attackRangeCells=0;w.enemies=[e];
 p.task=movement.planMove(w,p,enemyCell,'role_approach',c);for(let i=0;i<80&&p.task;i++)movement.stepMovement(w,50);
 assert.deepEqual(p.anchor,anchor);assert.deepEqual(p.defenseAnchor,anchor);w.enemies=[];hero.stepHeroDefense(w,c);assert.deepEqual(p.task?.targetCell,anchor,'without enemies the hero returns to the original anchor');for(let i=0;i<80&&p.task;i++)movement.stepMovement(w,50);
 assert.deepEqual(p.anchor,anchor);assert.deepEqual(p.defenseAnchor,anchor);const restarted=structuredClone(w);assert.deepEqual(restarted.players[0].defenseAnchor,anchor);
 const manual={x:anchor.x+1,y:anchor.y+1};p.task=movement.planMove(w,p,manual,'task_manual',c);for(let i=0;i<80&&p.task;i++)movement.stepMovement(w,50);assert.deepEqual(p.anchor,manual);assert.deepEqual(p.defenseAnchor,manual);
});

test('a breached wall segment (0 HP) lets a survivor reach the core leg, and a repair afterwards does not send it back',()=>{
 const w=world(),e=w.enemies[0];w.players=[];w.items=[];const seg=segmentAt(w,10,12);seg.hp=0;e.position={x:11.5,y:12.5};e.speedCellsPerGameSecond=20;e.routeProgress=0;e.targetId='wall-target';
 hero.stepHeroDefense(w,config);assert.ok(e.position.x<11.5,'the crossing starts into the breached cell');assert.equal(e.targetId,null,'a rubble segment is not a target');
 hero.stepHeroDefense(w,config);hero.stepHeroDefense(w,config);assert.equal(e.routeProgress,1,'once the monster is behind the wall column the core leg is published');assert.equal(e.routeId,'hd-main');
 const afterBreach=e.position.x;seg.hp=50;hero.stepHeroDefense(w,config);assert.equal(e.routeProgress,1,'a repaired segment cannot retarget the enemy backwards');assert.equal(e.targetId,null);assert.ok(e.position.x<=afterBreach,'movement continues toward the core after the repair');
});

test('an admin test enemy keeps its locked player target while that player is out of reach (run25 R1)',()=>{
 const w=fullWorld(),p=w.players[0],c=structuredClone(config),e=enemy('adminenemy_lock',16.5,14.5);
 w.items=[];w.enemies=[e];p.position={x:16.5,y:14.5};
 hero.stepHeroDefense(w,c);assert.equal(e.targetId,p.id,'the in-reach attack locks the player');assert.ok(p.hp<100,'the locked player takes the hit');
 p.position={x:2.5,y:2.5};
 hero.stepHeroDefense(w,c);assert.equal(e.targetId,p.id,'the lock is not overwritten while the player is out of reach');
});

test('railgun acquires within 13 cells and checks the fixed beam for every enemy at impact',()=>{
 const w=world(),p=w.players[0],hp=1000,y=p.position.y;
 p.skills.shooting=20;p.unlocks.push('railgun');w.items[0].catalogId='railgun';
 const far={...heldEnemy('far',31.5,y),hp:1,maxHp:1};
 w.enemies=[far];
 hero.stepHeroDefense(w,config);
 assert.equal(p.cooldowns.hdAttack,undefined,'the beam cannot fire with only a distant enemy');
 const primary=heldEnemy('primary',27.5,y);
 primary.resistances=[{kind:'ballistic-damage',reductionRatio:.7}];
 const enters=heldEnemy('enters',29.5,y+2),leaves=heldEnemy('leaves',32.5,y),behind=heldEnemy('behind',13.5,y);
 w.enemies.push(primary,enters,leaves);
 hero.stepHeroDefense(w,config);
 const shot=w.events.find(event=>event.kind==='shot');
 assert.equal(shot.targetId,primary.id);
 assert.equal(shot.shot.style,'railgun');
 assert.deepEqual(shot.shot.beamEnd,{x:w.map.width,y});
 assert.equal(p.cooldowns.hdAttack,4000);
 assert.equal(w.events.filter(event=>event.kind==='hit').length,0);
 assert.equal(far.hp,1);
 p.position={...p.position,y:y+1};
 enters.position.y=y;leaves.position.y+=2;w.enemies.push(behind);
 w.gameMs=shot.shot.impactGameMs-50;hero.stepHeroDefense(w,config);
 assert.ok(w.enemies.includes(far));
 assert.equal(primary.hp,hp);
 landHeroShot(w);
 assert.ok(!w.enemies.includes(far));
 assert.ok(Math.abs(primary.hp-(hp-112*1.4*.8))<1e-9);
 assert.ok(Math.abs(enters.hp-(hp-112*1.4))<1e-9);
 assert.equal(leaves.hp,hp);assert.equal(behind.hp,hp);
 assert.deepEqual(w.events.filter(event=>event.kind==='hit').map(event=>event.targetId).sort(),['enters','far','primary']);
 w.gameMs=3950;hero.stepHeroDefense(w,config);
 assert.equal(w.events.filter(event=>event.kind==='shot').length,1);
 w.gameMs=4000;hero.stepHeroDefense(w,config);
 assert.equal(w.events.filter(event=>event.kind==='shot').length,2);
});

test('heroes cross the standing wall at Й13 and can still walk through barricades',()=>{
 const w=fullWorld(),p=w.players[0],gate=segmentAt(w,10,12),wall=segmentAt(w,10,13);
 p.position={x:9.5,y:13.5};
 const move=(cell,id)=>applyPlayerCommand(w,p,{type:'move',cell},id,undefined,config);
 assert.equal(move(wall.cell,'wall').code,'BLOCKED_CELL');
 assert.equal(applyPlayerCommand(w,p,{type:'set-anchor',cell:wall.cell},'wall-anchor',undefined,config).code,'BLOCKED_CELL');
 assert.ok(gate.hp>0);
 const destination={x:11,y:13};
 w.forts=[{...barricade('blocking-barricade',destination),mapId:w.map.id,ownerId:p.id}];
 assert.equal(move(destination,'gate').code,'MOVING');
 assert.deepEqual(p.task.route.filter(cell=>cell.x===10),[gate.cell]);
 movement.stepMovement(w,5000);
 assert.deepEqual(p.position,{x:11.5,y:13.5});
});

test('a breach opens a short hero route and repair stops new entry while allowing an occupant to leave',()=>{
 const w=fullWorld(),p=w.players[0],wall=segmentAt(w,10,13),destination={x:11,y:13};
 p.position={x:9.5,y:13.5};
 wall.hp=0;
 const route=movement.planMove(w,p,destination,'breach',config);
 assert.deepEqual(route.route,[wall.cell,destination]);
 p.task=route;
 movement.stepMovement(w,250);
 assert.ok(p.position.x<10);
 wall.hp=1;
 assert.equal(movement.stepMovement(w,1000),true);
 assert.equal(p.task,null);
 assert.ok(p.position.x<10);

 wall.hp=0;
 p.task=movement.planMove(w,p,destination,'enter-breach',config);
 movement.stepMovement(w,1000);
 assert.equal(Math.floor(p.position.x),10);
 wall.hp=1;
 movement.stepMovement(w,2000);
 assert.deepEqual(p.position,{x:11.5,y:13.5});
});

test('manual help and the medic role can approach a wounded hero in a repaired breach',()=>{
 for(const manual of [true,false]){
  const w=fullWorld(),p=w.players[0],wall=segmentAt(w,10,13);
  p.position={x:manual?8.5:9.25,y:13.5};p.role='medic';
  const patient={...structuredClone(p),id:'wounded_in_breach',lifeState:'wounded',hp:0,
   position:{x:10.5,y:13.5},bleedDueGameMs:30000};
  w.players.push(patient);
  assert.ok(wall.hp>0);
  if(manual)assert.equal(startMedicalOrder(w,p,'revive',patient,'help',config),'OK');
  else hero.stepHeroDefense(w,config);
  assert.deepEqual(p.task?.targetCell,{x:9,y:13});
  movement.stepMovement(w,1000);
  assert.deepEqual(p.position,{x:9.5,y:13.5});
  if(manual)stepMedicalOrder(w,p,config,()=>'aid_after_repair');
  else stepMedicAutomation(w,config);
  assert.equal(p.task?.kind,'revive');
 }
});

test('heroes fire through an intact wall segment other than the gate',()=>{
 const w=world(),p=w.players[0],target=w.enemies[0];
 p.position={x:9.5,y:13.5};p.anchor={x:9,y:13};p.defenseAnchor={...p.anchor};
 target.position={x:11.5,y:13.5};target.attackRangeCells=0;
 const initialHp=target.hp;
 assert.ok(segmentAt(w,10,13).hp>0);
 hero.stepHeroDefense(w,config);
 landHeroShot(w);
 assert.ok(target.hp<initialHp);
});

test('weapon practice credits the fired weapon interval once, even after switching or hitting multiple targets',()=>{
 const w=world(),p=w.players[0];
 p.unlocks.push('shotgun');
 w.items[0].catalogId='shotgun';
 w.enemies=[enemy('one',15.5,14.5),enemy('two',16.5,14.5)];
 hero.stepHeroDefense(w,config);
 const interval=config.catalogs.weapons.find(weapon=>weapon.kind==='shotgun').intervalGameMs;
 assert.equal(w.pendingShots[0].practiceGameMs,interval);
 assert.equal(p.skillWork?.shooting,undefined);
 w.items[0].catalogId='pistol';
 landHeroShot(w);
 assert.equal(w.events.filter(event=>event.kind==='hit'&&event.sourceId===p.id).length,2);
 assert.equal(p.skillWork.shooting,4*interval);
 assert.equal(p.speedup.usedMs,interval);
});

test('melee practice uses endurance and only the remaining daily boost',()=>{
 const w=world(),p=w.players[0],remaining=250;
 p.unlocks.push('stick');
 w.items[0].catalogId='stick';
 w.enemies[0].position.x=15.5;
 p.speedup={eligible:true,contributed:false,day:0,usedMs:config.activity.speedupDailyGameMs-remaining};
 hero.stepHeroDefense(w,config);
 landHeroShot(w);
 const interval=config.catalogs.weapons.find(weapon=>weapon.kind==='stick').intervalGameMs;
 assert.deepEqual(p.skillWork,{endurance:interval+3*remaining});
 assert.equal(p.speedup.usedMs,config.activity.speedupDailyGameMs);
});

test('a passive shot, a missed shot and a capped skill spend no practice time',()=>{
 for(const scenario of ['passive at launch','passive at impact','miss','cap','older save']){
  const w=world(),p=w.players[0];
  if(scenario==='passive at launch')p.manualPassive=true;
  if(scenario==='cap')p.skills.shooting=config.progression.rankCap;
  hero.stepHeroDefense(w,config);
  p.manualPassive=scenario==='passive at impact';
  if(scenario==='miss')w.enemies=[];
  if(scenario==='older save')delete w.pendingShots[0].practiceGameMs;
  landHeroShot(w);
  assert.equal(p.skillWork?.shooting??0,0,scenario);
  assert.equal(p.speedup?.usedMs??0,0,scenario);
 }
});

test('role switch keeps the current explicit task and drops only the old role walk', () => {
 const w=world(),p=w.players[0],c=structuredClone(config);
 const task={id:'task_mine',kind:'mine',escrow:{coins:0,ore:0,medkits:0}};
 p.task=task;
 assert.equal(applyPlayerCommand(w,p,{type:'set-role',role:'medic'},'switch_keep',undefined,c).code,'ROLE_SET');
 assert.equal(p.role,'medic');assert.equal(p.task,task);
 p.task={id:'role_walk',kind:'move',escrow:{coins:0,ore:0,medkits:0}};
 assert.equal(applyPlayerCommand(w,p,{type:'set-role',role:'attack'},'switch_drop',undefined,c).code,'ROLE_SET');
 assert.equal(p.task,null);
});

test('manual focus chases the selected monster with melee and ranged weapons, then resumes the medic role',()=>{
 for(const kind of ['knife','pistol']){
  const {w,p,c}=attackFixture({x:14,y:14},kind,1.2);
  openGround(w);
  p.role='medic';
  const target=heldEnemy('selected',18.5,14.5),closer=heldEnemy('closer',15.5,14.5);
  target.hp=1;
  w.enemies=[target,closer];
  const patient={...structuredClone(p),id:'p_patient',position:{x:14.5,y:15.5},lifeState:'wounded',hp:0,bleedDueGameMs:45000};
  w.players.push(patient);
  const order=applyPlayerCommand(w,p,{type:'attack-enemy',enemyId:target.id},'ordered_attack',undefined,c);
  assert.equal(order.code,'ATTACK_ORDERED');
  hero.stepHeroDefense(w,c);
  assert.ok(p.task?.targetCell.x>p.anchor.x);
  assert.equal(stepMedicAutomation(w,c),false);
  assert.equal(w.events.some(event=>event.kind==='shot'),false,'a closer enemy does not take over before the selected one is in range');

  for(let i=0;i<200&&w.enemies.includes(target);i++)attackTick(w,c);
  assert.equal(w.enemies.includes(target),false);
  assert.equal(w.events.find(event=>event.kind==='shot'&&event.sourceId===p.id)?.targetId,target.id);
  assert.equal(p.attackIntent,undefined);
  assert.equal(p.role,'medic');
  assert.ok(p.task?.targetCell.x<p.position.x,'the medic goes back toward the patient');
 }
});
