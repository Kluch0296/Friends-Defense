import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {moduleAt} from '../helpers.mjs';

// Ticket 4.3 — pure Threat formula. Expected numbers are the frozen design matrix (01-design.md §4).
const {loadGameConfig}=await moduleAt('src/domain/config.ts');
const t=await moduleAt('src/domain/difficulty.ts');
const raw=JSON.parse(readFileSync('config/game.json','utf8'));
const config=loadGameConfig(structuredClone(raw));
const d=config.difficulty;
// A starter hero: pistol 12 dmg / 1000 ms, maxTargets 1, shooting 0 => DPS 12; power = 12 + 0.03*100 = 15 (hpPowerWeight 0.03 after the balance change).
const kinds={A:['active','alive',true,1,15],P:['passive','alive',true,0.25,15],WA:['active','wounded',true,0.1,0],WP:['passive','wounded',true,0.025,0],H:['active','hospitalized',false,0,0],AW:['active','alive',false,0,0]};
const team=spec=>spec.flatMap(([k,n],j)=>Array.from({length:n},(_,i)=>{const [activity,lifeState,eligible,contribution,power]=kinds[k];return {playerId:'p'+j+'_'+String(i).padStart(2,'0'),activity,lifeState,eligible,contribution,weaponDps:power?12:0,maxHp:100,power};}));
const derive=(spec,wave=1,previousBudget=null,extra={})=>t.deriveThreatBudget({players:team(spec),fortDps:0,wave,previousBudget,enemyLimitBudget:1000,coefficients:d,...extra});
const sequence=(specs,coefficients=d)=>{let previous=null;return specs.map((spec,i)=>{const b=t.deriveThreatBudget({players:team(spec),fortDps:0,wave:i+1,previousBudget:previous,enemyLimitBudget:1000,coefficients});previous=b.boundedBudget;return b;});};

test('4.3 config: default threat keys load and invalid threat keys fail closed',()=>{
 assert.equal(config.combat.enemies.length,34);
 assert.deepEqual(config.combat.enemies.filter(e=>['runner','fighter','brute','frost-resistant'].includes(e.kind)).map(e=>[e.kind,e.unlockWave,e.threatCost,e.mixWeight]),[['runner',1,2,1],['fighter',1,4,1],['frost-resistant',2,6,1],['brute',3,8,1]],'original four kinds: doubled threat costs, same unlocks and mix weights');
 assert.equal(d.minWaveIncrease,2);assert.equal(d.mixVarietyWave,5);assert.equal(d.mixVarietyGrowth,0.06);assert.equal(d.baseBudget,44);assert.equal(d.growthCap,1.3);
 const bad=[c=>{c.difficulty.minWaveIncrease=-1;},c=>{c.difficulty.minWaveIncrease=0.5;},c=>{c.difficulty.mixVarietyWave=0;},c=>{c.difficulty.mixVarietyGrowth=11;},c=>{delete c.difficulty.mixVarietyGrowth;},c=>{c.difficulty.unknownThreat=1;},c=>{for(const e of c.combat.enemies)e.unlockWave=2;},c=>{c.combat.enemies[0].mixWeight=0;},c=>{delete c.combat.enemies[1].unlockWave;},c=>{c.combat.enemies[2].unlockWave=1001;}];
 for(const [i,edit] of bad.entries()){const copy=structuredClone(raw);edit(copy);assert.throws(()=>loadGameConfig(copy),/INVALID_CONFIG/,'edit '+i);}
 for(const edit of [c=>{c.difficulty.passiveWeight=c.difficulty.activeWeight+0.001;},c=>{c.difficulty.woundedWeight=1.001;}]){const copy=structuredClone(raw);edit(copy);assert.throws(()=>loadGameConfig(copy),/INVALID_CONFIG/);}
 const equality=structuredClone(raw);equality.difficulty.passiveWeight=equality.difficulty.activeWeight;equality.difficulty.woundedWeight=1;assert.doesNotThrow(()=>loadGameConfig(equality),'both specified upper boundaries are inclusive');
 assert.deepEqual([config.difficulty.activeWeight,config.difficulty.passiveWeight,config.difficulty.woundedWeight],[1,0.25,0.1],'defaults remain unchanged');
});

test('4.3 unlocks, enemy limit, mix weights and per-wave enemy multipliers follow config',()=>{
 assert.deepEqual(t.unlockedEnemies(1,config).map(e=>e.kind),['runner','fighter']);
 assert.deepEqual(t.unlockedEnemies(2,config).map(e=>e.kind),['runner','fighter','frost-resistant','gnat-swarm']);
 assert.deepEqual(t.unlockedEnemies(3,config).map(e=>e.kind),['runner','fighter','frost-resistant','brute','gnat-swarm']);
 assert.deepEqual([1,2,3,9].map(w=>t.enemyLimitBudget(w,config)),[1000,1500,2000,4000],'maxEnemies 250 x the most expensive unlocked non-boss kind (fighter 4, frost 6, brute 8, moss-troll 16)');
 assert.equal(t.cheapestEnemyKind(t.unlockedEnemies(3,config)),'gnat-swarm','gnat-swarm (cost 1, unlock wave 2) is now the cheapest kind');
 const weights=wave=>t.unlockedEnemies(wave,config).map(e=>[e.kind,t.mixWeight(e,wave,t.cheapestEnemyKind(t.unlockedEnemies(wave,config)),d)]);
 assert.deepEqual(weights(4),t.unlockedEnemies(4,config).map(e=>[e.kind,e.mixWeight]),'no variety growth before mixVarietyWave');
 const w5=new Map(weights(5));assert.equal(w5.get('gnat-swarm'),2.5,'cheapest kind keeps its base weight');assert.equal(w5.get('runner'),1.06);assert.equal(w5.get('brute'),1.06);
 const w10=new Map(weights(10));assert.equal(w10.get('gnat-swarm'),2.5);assert.equal(w10.get('runner'),1.36);assert.equal(w10.get('frost-resistant'),1.36);
 assert.deepEqual(t.enemyMultipliers(1,d),{hp:1,damage:1,speed:1});
 assert.deepEqual(t.enemyMultipliers(3,d),{hp:1.08,damage:1.06,speed:1.02});
 assert.deepEqual(t.enemyMultipliers(31,d),{hp:2.2,damage:1.9,speed:1.3});
 assert.deepEqual(t.enemyMultipliers(40,d),{hp:2.56,damage:2.17,speed:1.3},'speed stays capped by enemySpeedCap');
});

test('4.3 wave-1 matrix: 1–10 active, 2 active + 8 passive, wounded and hospital contributions',()=>{
 const active=[1,2,3,4,5,6,7,8,9,10].map(n=>derive([['A',n]]));
 assert.deepEqual(active.map(b=>b.boundedBudget),[44,69,96,123,150,177,204,232,259,286]);
 assert.deepEqual(active.map(b=>b.effectivePlayers),[1,2,3,4,5,6,7,8,9,10]);
 for(const b of active){assert.equal(b.powerFactor,0.948387);assert.equal(b.capReason,b.effectivePlayers===1?'base-floor':null,'solo wave 1 (raw 42) is lifted to the baseBudget floor 44');}
 const mixed=derive([['A',2],['P',8]]),passive=derive([['P',10]]),ten=active[9];
 assert.deepEqual([mixed.effectivePlayers,mixed.defensePower,mixed.baseline,mixed.powerFactor,mixed.playerFactor,mixed.rawBudget,mixed.boundedBudget],[4,150,124,1.020968,2.95,133,133]);
 assert.deepEqual([passive.effectivePlayers,passive.powerFactor,passive.boundedBudget],[2.5,1.093548,95]);
 assert.ok(ten.boundedBudget>mixed.boundedBudget&&mixed.boundedBudget>passive.boundedBudget&&passive.boundedBudget>active[0].boundedBudget,'10 active > 2a+8p > 10 passive > solo');
 const onePassive=derive([['A',1],['P',1]]);assert.deepEqual([onePassive.effectivePlayers,onePassive.boundedBudget],[1.25,50],'a living passive teammate contributes 0.25 (nonzero)');
 // A 4-player team keeps the wounded teammate above the base floor (44), so the 0.1 / 0.025 contributions stay visible in the budget.
 const woundedActive=derive([['A',4],['WA',1]]),woundedPassive=derive([['A',4],['WP',1]]),fourActive=derive([['A',4]]);
 assert.deepEqual([woundedActive.effectivePlayers,woundedActive.defensePower,woundedActive.boundedBudget],[4.1,60,126]);assert.ok(woundedActive.boundedBudget>fourActive.boundedBudget,'a wounded active teammate adds 0.1');
 assert.deepEqual([woundedPassive.effectivePlayers,woundedPassive.boundedBudget],[4.025,124]);
 const hospital=derive([['A',1],['H',1]]),awaiting=derive([['A',1],['AW',1]]),solo=active[0];
 assert.deepEqual(hospital,solo,'a command-active hospitalized teammate contributes exactly zero');
 assert.deepEqual(awaiting,solo,'an alive teammate awaiting Preparation deployment contributes exactly zero');
 const allHospital=derive([['H',2]]);assert.deepEqual([allHospital.effectivePlayers,allHospital.defensePower,allHospital.powerFactor,allHospital.rawBudget,allHospital.boundedBudget,allHospital.capReason],[1,0,0.9,40,44,'base-floor'],'solo floor keeps wave mechanics defined');
 const sentry=derive([['A',2]],1,null,{fortDps:8.333333});assert.deepEqual([sentry.defensePower,sentry.powerFactor,sentry.boundedBudget],[38.333333,0.961828,70],'HD fortification DPS raises defense power');
});

test('4.3 multi-wave growth is deterministic, at least +minWaveIncrease and capped at ceil(previous*growthCap)',()=>{
 const solo=sequence(Array(10).fill([['A',1]]));
 assert.deepEqual(solo.map(b=>b.boundedBudget),[44,49,57,64,72,79,87,94,102,109]);
 assert.deepEqual(solo.map(b=>b.growthCapBudget),[null,58,64,75,84,94,103,114,123,133]);
 assert.deepEqual(sequence(Array(10).fill([['A',10]])).map(b=>b.boundedBudget),[286,337,389,440,492,543,595,646,697,749]);
 assert.deepEqual(sequence(Array(10).fill([['A',2],['P',8]])).map(b=>b.boundedBudget),[133,156,180,204,228,252,276,299,323,347]);
 const jump=sequence([[['A',1]],[['A',10]],[['A',10]],[['A',1]],[['A',1]]]);
 assert.deepEqual(jump.map(b=>[b.rawBudget,b.boundedBudget,b.capReason]),[[42,44,'base-floor'],[337,58,'growth-cap'],[389,76,'growth-cap'],[64,78,'min-growth'],[72,80,'min-growth']]);
 for(const run of [solo,jump])for(let i=1;i<run.length;i++){const prev=run[i-1].boundedBudget,next=run[i].boundedBudget;assert.ok(next>=prev+d.minWaveIncrease&&next<=Math.ceil(prev*1.3-1e-9),'wave '+(i+1)+': '+prev+' -> '+next);}
 assert.deepEqual(sequence(Array(5).fill([['A',3]])),sequence(Array(5).fill([['A',3]])),'same inputs give the same schedule budgets');
 const gentle={...d,growthCap:1.1};assert.deepEqual(sequence([[['A',1]],[['A',10]]],gentle).map(b=>[b.boundedBudget,b.capReason]),[[44,'base-floor'],[49,'growth-cap']],'growthCap is configurable');
 const flat={...d,waveGrowth:0,playerGrowth:0,powerMin:1,powerMax:1,minWaveIncrease:0};assert.deepEqual(sequence(Array(6).fill([['A',4],['P',3]]),flat).map(b=>b.boundedBudget),[44,44,44,44,44,44],'flat fixture coefficients reproduce the baseBudget floor');
 const limited=derive([['A',10]],1,null,{enemyLimitBudget:10});assert.deepEqual([limited.targetBudget,limited.boundedBudget,limited.capReason],[286,10,'enemy-limit']);
});
