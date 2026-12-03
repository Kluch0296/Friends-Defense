import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {moduleAt} from '../helpers.mjs';
import {frameWorld} from '../frame-world.mjs';

const [
 {loadGameConfig}, {generateCamp}, {ensureStarterLoadout}, {stepHeroDefense},
 {hdRoleRange,hdRoleInterval,hdRoleAbsorption},
]=await Promise.all([
 'src/domain/config.ts','src/domain/map.ts','src/domain/economy.ts','src/domain/hero.ts','src/domain/progression.ts',
].map(moduleAt));

const config=loadGameConfig(JSON.parse(readFileSync('config/game.json','utf8')));
const pistol=config.catalogs.weapons.find(weapon=>weapon.kind==='pistol');
const enemy=(id,x,y,hp=1_000_000)=>({id,kind:'brute',position:{x,y},hp,maxHp:hp,routeId:null,
 damage:1,speedCellsPerGameSecond:0,attackIntervalGameMs:1000,attackRangeCells:0,
 resistances:[{kind:'ballistic-damage',reductionRatio:.25}],routeProgress:null,targetId:null,effects:[]});
const ids=()=>{let serial=0;return prefix=>prefix+'_hd_'+ ++serial;};

// A hero holding the starter pistol on an outpost HD map, standing at (14.5,14.5) like the melee progression test.
function hdWorld(role,enemyX){
 const map=generateCamp('map_hd_roles',config),cell=map.entryCells[0];
 const player={id:'p_hd',name:'Тест',level:1,xp:0,skills:{shooting:0,endurance:0,medicine:0},
  hp:config.starter.hp,maxHp:config.starter.hp,role,resources:{coins:2000,ore:100,medkits:1},
  joined:true,deployed:true,manualPassive:false,lastEngagementWallMs:1000,position:{x:cell.x+.5,y:cell.y+.5},
  anchor:{...cell},defenseAnchor:{...cell},motionEpoch:1,task:null};
 const w=frameWorld({stateVersion:1,gameMs:0,lastObservedWallMs:1000,speed:1,testMode:true,
  runId:'run_hd_roles',waveId:'wave_hd_roles',phaseId:'phase_hd_roles',map,players:[player],items:[],starterGrants:[]},config);
 ensureStarterLoadout(w,w.players[0],'starter_hd',config,{custodyInserts:[]},ids());
 const hero=w.players[0];
 hero.position={x:14.5,y:14.5};hero.defenseAnchor={x:14,y:14};hero.hp=hero.maxHp=100;
 w.phase='hero-defense';w.phaseDueGameMs=null;w.map.kind='outpost';
 w.enemies=[enemy('hd_target',enemyX,14.5)];
 return {w,hero};
}

test('HD role helpers: defense ranged range +20%, melee range unchanged, attack speed +20% (rounded), absorption only for defense with melee',()=>{
 assert.equal(hdRoleRange('defense','pistol',5),6);
 assert.equal(hdRoleRange('defense','stick',1.5),1.5);
 assert.equal(hdRoleRange('attack','pistol',5),5);
 assert.equal(hdRoleRange('medic','pistol',5),5);
 assert.equal(hdRoleInterval('attack',1000),833);
 assert.equal(hdRoleInterval('defense',1000),1000);
 assert.equal(hdRoleInterval('medic',1000),1000);
 assert.equal(hdRoleAbsorption('defense',true),0.1);
 assert.equal(hdRoleAbsorption('defense',false),0);
 assert.equal(hdRoleAbsorption('attack',true),0);
});

test('HD defense hero with a pistol fires at an enemy only reachable with the +20% range bonus',()=>{
 const reach=pistol.range;
 assert.ok(reach*1.2>reach+0.1,'test geometry needs the bonus range to exceed base range');
 // Just beyond base range, inside base*1.2.
 const inside=hdWorld('defense',14.5+reach+0.1);
 stepHeroDefense(inside.w,config);
 assert.ok(inside.hero.cooldowns.hdAttack>inside.w.gameMs,'defense hero shoots at the extended range');
 // Beyond base*1.2: no shot.
 const outside=hdWorld('defense',14.5+reach*1.2+0.3);
 stepHeroDefense(outside.w,config);
 assert.equal(outside.hero.cooldowns.hdAttack??0,0,'no shot beyond the extended range');
});

test('HD attack hero with a pistol gets the 20% faster cooldown in base range',()=>{
 const {w,hero}=hdWorld('attack',14.5+pistol.range-0.5);
 const at=w.gameMs;
 stepHeroDefense(w,config);
 assert.ok(hero.cooldowns.hdAttack!==undefined,'attack hero fired');
 assert.equal(hero.cooldowns.hdAttack-at,Math.round(pistol.intervalGameMs/1.2));
});
