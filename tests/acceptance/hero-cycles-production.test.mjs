import test from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {fixture,root} from '../helpers.mjs';
import {readFileSync} from 'node:fs';
import {runCycleScenario} from './cycle-driver.mjs';
const {tasks}=JSON.parse(readFileSync(join(root,'config','game.json'),'utf8'));

// Ticket 4.5: the compiled production entry played only through trusted-simulator Russian commands.
const play=async(scenario,players,onStage=null)=>{
 try{return await runCycleScenario({repo:root,workDir:join(fixture(),'cycle'),scenario,players,onStage});}
 catch(error){throw new Error(error.message+'\nreport='+JSON.stringify(error.report??null).slice(0,6000));}
};
const budgets=report=>report.waves.map(w=>w.lock.lockedBudget);

test('4.5 production victory cycle: three heroes win a perfect-TD wave and a leaking HD wave by command, repair the wall, lock rising threat and restore exactly after restart',{timeout:600000},async()=>{
 const stages=[];const report=await play('victory',3,async stage=>{stages.push(stage);assert.equal(stage.snapshot.paused,true,'observer stage is held in a genuine no-active-heroes pause');if(stage.label==='built-td')assert.ok(stage.snapshot.run.phase==='td-build'&&stage.snapshot.towers.length>0&&stage.snapshot.towers.every(t=>t.constructionRemainingGameMs===null));if(stage.label==='perfect-outcome')assert.ok(stage.snapshot.run.phase==='preparation'&&stage.snapshot.recentWaves.some(w=>w.outcome==='victory'));if(stage.label==='leaking-hd')assert.ok(stage.snapshot.run.phase==='hero-defense'&&stage.snapshot.run.tdOutcome.transferred>0&&stage.snapshot.enemies.length>0);});
 assert.equal(report.hardChecksPass,true);assert.ok(report.checks.every(c=>c.ok));
 // Budgets follow the bestiary difficulty (3c1fd12: baseBudget 44, threat costs doubled); the formula is difficulty.ts deriveThreatBudget.
 assert.deepEqual(budgets(report),[116,137,158]);
 const [w1,w2,w3]=report.waves;
 assert.equal(w1.outcome.result,'victory');assert.equal(w1.outcome.transferred,0);assert.equal(w1.outcome.finalStats.tdLeaked,0);assert.equal(w1.outcome.finalStats.tdKilled,w1.lock.scheduled);assert.equal(w1.towers,1);assert.equal(w1.forts,2);
 assert.equal(w2.outcome.result,'victory');assert.equal(w2.outcome.transferred,w2.lock.scheduled);assert.equal(w2.outcome.hdKillRows,w2.outcome.transferred);assert.equal(w2.outcome.remaining,0);assert.equal(w2.outcome.forts.length,2);
 const repairUnit=tasks.repairHp.preparation;
 assert.ok(w2.repair.cycles>=1);assert.ok(w2.repair.hpAfter>w2.repair.hpBefore&&w2.repair.hpAfter<=w2.repair.hpBefore+repairUnit*w2.repair.cycles);
 assert.equal(w3.lock.previousBudget,137);assert.equal(w3.restart.sessionEpochChanged,true);assert.equal(report.launches.length,2);
 for(const code of ['JOINED','ROLE_SET','TASK_STARTED','TOWER_BUILDING','WRONG_PHASE','ROAD_CELL','ADMIN_PLAYER_ACTIVITY'])assert.ok(report.commands.some(c=>c.code===code),code);
 assert.deepEqual(stages.map(s=>s.label).filter(x=>['built-td','perfect-outcome','leaking-hd'].includes(x)),['built-td','perfect-outcome','leaking-hd']);
});

test('4.5 production repeated defeat: two heroes keep permanent growth through two core defeats while run state resets, and a wounded hero waits in hospital until its real deadline and returns in the next Preparation (5.1)',{timeout:600000},async()=>{
 const report=await play('defeat',2);
 assert.equal(report.hardChecksPass,true);assert.ok(report.checks.every(c=>c.ok));
 // 5.1: the hospitalized hero is discharged before the third-run lock and contributes again, so that lock equals the first two-hero wave-1 lock.
 assert.deepEqual(budgets(report),[68,81,44,68]);
 const [w1,w2,w1b,w1c]=report.waves;
 assert.equal(w1.outcome.result,'victory');assert.equal(w1.outcome.transferred,0);
 assert.equal(w2.outcome.result,'defeat');assert.equal(w2.outcome.core,0);assert.equal(w2.hospitalized,1);
 assert.equal(w1b.lock.previousBudget,null);assert.equal(w1b.lock.capReason,'base-floor');assert.deepEqual(w1b.lock.players.map(p=>p.contribution).sort(),[0,1]);
 assert.equal(w1b.outcome.result,'defeat');assert.notEqual(w1b.lock.runId,w2.lock.runId);assert.notEqual(w1c.lock.runId,w1b.lock.runId);
 // 5.1 replaces the 4.5 CAPABILITY_UNAVAILABLE probe: revive/heal are handled (a channel or, out of reach, a walk to the patient,
 // then cancelled with a refund, or refused at no cost).
 const medical=['TASK_STARTED','MOVING','NO_TARGET','NOT_MEDIC','NOT_ALIVE'];
 assert.equal(report.observations.woundedRoleCommand,'NOT_ALIVE');assert.ok(medical.includes(report.observations.reviveCommand),report.observations.reviveCommand);assert.ok(medical.includes(report.observations.healCommand),report.observations.healCommand);
 assert.equal(report.observations.helperMedkits[0],report.observations.helperMedkits[1]);
 // 5.1 replaces "recovery-ready but stays hospitalized": the patient is discharged in the third-run Preparation and contributes to the lock.
 assert.deepEqual(report.observations.hospitalAtThirdLock,[]);
 const back=report.observations.dischargedAtThirdLock;assert.deepEqual([back.name,back.lifeState,back.deployed,back.hp===back.maxHp,back.weaponUsable,back.starterGrants[0]===back.starterGrants[1]],['Герой 01','alive',true,true,true,true]);
 assert.deepEqual(w1c.lock.players.map(p=>p.contribution),[1,1]);
 // Epic 9.2: the second defeat resets run XP; before the split it kept the 30 XP of the first-run victory.
 assert.ok(w1b.players.every(p=>p.xp===0),JSON.stringify(w1b.players));assert.equal(w1c.restart.sessionEpochChanged,true);
});
