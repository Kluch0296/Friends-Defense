import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {fixture,moduleAt} from '../helpers.mjs';

// Ticket 4.3 — the threat lock taken by the real Preparation→TD_BUILD reducer on real engine-created worlds.
const {SQLiteStore}=await moduleAt('src/infrastructure/sqlite-store.ts');
const {createEngine,gameplayDomains}=await moduleAt('tests/foundation-exports.ts');
// GDD §5 oracle budgets here are route-neutral: routeFactorMin=routeFactorMax=1 turns the U3 route factor off (it is tested in route-balance.test.mjs).
const {loadGameConfig:loadConfig}=await moduleAt('src/domain/config.ts'),loadGameConfig=raw=>{const c=loadConfig(raw);Object.assign(c.maps,{routeFactorMin:1,routeFactorMax:1});return c;};
const {validateWorld}=await moduleAt('src/domain/state.ts');
const {canonicalJson}=await moduleAt('src/shared/validation.ts');
const {threatDifficultyView,scheduleCounts,bindThreatSchedule}=await moduleAt('src/domain/difficulty.ts');
const config=loadGameConfig(JSON.parse(readFileSync('config/game.json','utf8')));
const domains=gameplayDomains(),intents=()=>({custodyInserts:[]});
const costOf=kind=>config.combat.enemies.find(e=>e.kind===kind).threatCost;

// An engine-made Preparation world with n joined, deployed, active starter heroes (sorted by id).
async function preparation(n){
 const file=join(fixture(),'threat-lock.sqlite');let wall=1_000_000,mono=0;const store=new SQLiteStore(file),engine=await createEngine({store,config,clock:{wallNow:()=>wall,monotonicNow:()=>mono},testMode:true,domains});
 try{for(let i=0;i<n;i++){const r=await engine.dispatch({kind:'simulator',actorId:'sim:threat-'+i,commandId:'sim:threat-join-'+i,receivedWallMs:wall},{type:'join',displayName:'Угроза '+i});assert.equal(r.ok,true,JSON.stringify(r));}}finally{await engine.close();}
 const reader=new SQLiteStore(file),w=structuredClone(reader.load().checkpoint.world);reader.close();assert.equal(w.phase,'preparation');w.players.sort((a,b)=>a.id<b.id?-1:1);for(const p of w.players)p.lastEngagementWallMs=w.lastObservedWallMs;validateWorld(w,config);return w;
}
const passive=p=>{p.manualPassive=true;};
const autoPassive=(w,p)=>{p.lastEngagementWallMs=w.lastObservedWallMs-config.activity.inactiveWallMs;};
const hospitalize=(w,p)=>{Object.assign(p,{lifeState:'hospitalized',hp:0,deployed:false,deployedMapId:null,position:null,anchor:null,task:null,bleedDueGameMs:null,hospitalAdmissionWallMs:w.lastObservedWallMs,hospitalUntilWallMs:w.lastObservedWallMs+600000,recoveryReady:false});};
const wound=(w,p)=>{Object.assign(p,{lifeState:'wounded',hp:0,task:null,bleedDueGameMs:w.gameMs+config.injury.bleedGameMs});};
const awaiting=p=>{Object.assign(p,{deployed:false,deployedMapId:null,position:null,anchor:null,task:null,eligibleWaveId:null});};
function enterTD(w,c=config){w.phaseDueGameMs=w.gameMs;assert.equal(domains.phaseDeadline(w,intents(),c),true);assert.equal(w.phase,'td-build');validateWorld(w,c);return w;}
function assertReconciled(w){
 const lock=w.threatLock,r=w.tdRuntime;assert.ok(lock&&r);assert.equal(lock.runId,w.runId);assert.equal(lock.waveId,w.waveId);assert.equal(lock.phaseId,w.phaseId);assert.equal(lock.mapId,w.map.id);
 assert.equal(r.schedule.reduce((sum,e)=>sum+costOf(e.kind),0),lock.lockedBudget,'spent threat equals the locked budget');
 assert.ok(r.schedule.length>=1);assert.equal(new Set(r.schedule.map(e=>e.id)).size,r.schedule.length,'every scheduled enemy has its own identity');
 assert.equal(lock.scheduleIdentity,r.scheduleIdentity);assert.equal(lock.composition.reduce((sum,e)=>sum+e.count*e.threatCost,0),lock.lockedBudget);
 for(const e of r.schedule)assert.ok(config.combat.enemies.find(x=>x.kind===e.kind).unlockWave<=w.wave,e.kind+' is unlocked at wave '+w.wave);
 assert.equal(w.difficulty.lockedWaveId,w.waveId);assert.equal(w.difficulty.lockedBudget,lock.lockedBudget);assert.equal(w.difficulty.rawBudget,lock.rawBudget);assert.equal(w.difficulty.capReason,lock.capReason);assert.deepEqual(w.difficulty.composition,lock.composition);
 for(const key of ['baseBudget','waveGrowth','playerGrowth','activeWeight','passiveWeight','woundedWeight','growthCap','minWaveIncrease','hpMultiplier','damageMultiplier','speedMultiplier','waveFactor','playerFactor','targetBudget','enemyLimitBudget'])assert.equal(typeof w.difficulty.coefficients[key],'number',key+' is exposed');
}

test('4.3 Preparation→TD_BUILD locks the GDD budget for 1, 2, 10 active and 2 active + 8 passive teams',async()=>{
 // Recomputed from the balanced config (baseBudget 44, hpPowerWeight 0.03, starter hp 500, so a starter hero has power 27 and DPS 12).
 const expected={1:44,2:72,10:298};
 for(const n of [1,2,10]){const w=enterTD(await preparation(n));assertReconciled(w);assert.equal(w.threatLock.lockedBudget,expected[n]);assert.equal(w.threatLock.effectivePlayers,n);assert.deepEqual([w.difficulty.active,w.difficulty.passive,w.difficulty.deployable,w.difficulty.hospitalized],[n,0,n,0]);for(const k of w.tdRuntime.schedule)assert.ok(['runner','fighter'].includes(k.kind),'wave 1 is runners/fighters only');}
 const mixedWorld=await preparation(10);for(const p of mixedWorld.players.slice(2,6))passive(p);for(const p of mixedWorld.players.slice(6))autoPassive(mixedWorld,p);
 const mixed=enterTD(mixedWorld);assertReconciled(mixed);// raw 145 is odd and wave 1 has only costs 2 and 4, so the lock takes the nearest spendable budget (144).
assert.deepEqual([mixed.threatLock.effectivePlayers,mixed.threatLock.powerFactor,mixed.threatLock.lockedBudget],[4,1.117742,144]);assert.deepEqual([mixed.difficulty.active,mixed.difficulty.passive,mixed.difficulty.deployable],[2,8,10]);
 assert.deepEqual(mixed.threatLock.players.map(p=>p.contribution),[1,1,0.25,0.25,0.25,0.25,0.25,0.25,0.25,0.25],'manual and automatic passivity both weigh 0.25');
});

test('4.3 hospital and awaitingPreparation contribute zero even when command-active; wounded contribute 0.10/0.025',async()=>{
 const soloLock=enterTD(await preparation(1)).threatLock;
 const h=await preparation(2);hospitalize(h,h.players[1]);const hosp=enterTD(h);assertReconciled(hosp);
 assert.equal(hosp.threatLock.players[1].activity,'active','the hospitalized teammate is still command-active');assert.equal(hosp.threatLock.players[1].contribution,0);assert.equal(hosp.threatLock.players[1].power,0);
 assert.deepEqual([hosp.threatLock.effectivePlayers,hosp.threatLock.defensePower,hosp.threatLock.lockedBudget],[soloLock.effectivePlayers,soloLock.defensePower,soloLock.lockedBudget]);assert.deepEqual([hosp.difficulty.active,hosp.difficulty.hospitalized,hosp.difficulty.deployable,hosp.difficulty.living],[2,1,1,1]);
 const a=await preparation(2);awaiting(a.players[1]);const wait=enterTD(a);assert.equal(wait.threatLock.players[1].eligible,false);assert.equal(wait.threatLock.players[1].contribution,0);assert.equal(wait.threatLock.lockedBudget,44);assert.equal(wait.difficulty.coefficients.awaitingPreparation,1);
 const wa=await preparation(2);wound(wa,wa.players[1]);const woundedActive=enterTD(wa);assertReconciled(woundedActive);assert.deepEqual([woundedActive.threatLock.players[1].contribution,woundedActive.threatLock.effectivePlayers,woundedActive.threatLock.defensePower,woundedActive.threatLock.lockedBudget,woundedActive.difficulty.wounded],[0.1,1.1,27,46,1]);
 const wp=await preparation(2);wound(wp,wp.players[1]);passive(wp.players[1]);const woundedPassive=enterTD(wp);assert.deepEqual([woundedPassive.threatLock.players[1].contribution,woundedPassive.threatLock.effectivePlayers],[0.025,1.025]);
 const all=await preparation(2);for(const p of all.players)hospitalize(all,p);const empty=enterTD(all);assertReconciled(empty);assert.deepEqual([empty.threatLock.effectivePlayers,empty.threatLock.defensePower,empty.threatLock.powerFactor,empty.threatLock.rawBudget,empty.threatLock.lockedBudget,empty.threatLock.capReason],[1,0,0.9,40,44,'base-floor']);assert.equal(empty.difficulty.deployable,0);assert.equal(empty.difficulty.active,2);
});

test('4.3 the lock and schedule are deterministic for the same world and seed',async()=>{
 const source=await preparation(3);passive(source.players[2]);const a=enterTD(structuredClone(source)),b=enterTD(structuredClone(source));
 const strip=lock=>canonicalJson({...lock,phaseId:'random-phase-uuid'});assert.notEqual(a.threatLock.phaseId,b.threatLock.phaseId,'only the random TD_BUILD phase id differs');
 assert.equal(strip(a.threatLock),strip(b.threatLock));assert.equal(a.threatLock.scheduleIdentity,b.threatLock.scheduleIdentity);assert.deepEqual(a.tdRuntime.schedule,b.tdRuntime.schedule);assert.deepEqual(a.difficulty,b.difficulty);
});

test('4.3 activity, life and config changes after the lock never rescale the current wave',async()=>{
 const w=await preparation(3);w.wave=3;const td=enterTD(w);assertReconciled(td);
 const m=td.threatLock.multipliers;assert.deepEqual(m,{hp:1.08,damage:1.06,speed:1.02});assert.equal(td.threatLock.waveFactor,1.36);assert.equal(td.threatLock.previousBudget,null);
 const frozenLock=canonicalJson(td.threatLock),frozenView=canonicalJson(td.difficulty),frozenSchedule=structuredClone(td.tdRuntime.schedule);
 for(const p of td.players)p.manualPassive=true;const changed=structuredClone(config);changed.difficulty.baseBudget=99;changed.difficulty.playerGrowth=5;
 td.phaseDueGameMs=td.gameMs;assert.equal(domains.phaseDeadline(td,intents(),changed),true);assert.equal(td.phase,'td-assault');validateWorld(td,changed);
 let spawned=new Map();for(let i=0;i<400&&spawned.size<td.enemySchedule.length;i++){td.gameMs+=50;domains.combat(td,intents(),changed);for(const e of [...td.enemies,...td.leaks])if(!spawned.has(e.id))spawned.set(e.id,structuredClone(e));}
 validateWorld(td,changed);assert.equal(canonicalJson(td.threatLock),frozenLock,'lock unchanged');assert.equal(canonicalJson(td.difficulty),frozenView,'public difficulty unchanged');assert.deepEqual(td.enemySchedule.map(e=>[e.id,e.kind,e.routeId]),frozenSchedule.map(e=>[e.id,e.kind,e.routeId]));
 assert.ok(spawned.size>=1,'at least one scheduled enemy spawned');
 for(const e of spawned.values()){const def=config.combat.enemies.find(x=>x.kind===e.kind);assert.equal(e.maxHp,Math.round(def.hp*m.hp),e.kind+' HP uses the locked wave multiplier');assert.equal(e.damage,Math.round(def.damage*m.damage*100)/100);assert.equal(e.speedCellsPerGameSecond,Math.round(def.speed*m.speed*1e6)/1e6);}
});

test('4.3 world validation fails closed on a tampered or missing threat lock',async()=>{
 const base=enterTD(await preparation(2));validateWorld(base,config);
 const edits=[['locked budget',w=>{w.threatLock.lockedBudget+=1;}],['contribution',w=>{w.threatLock.players[0].contribution=0.5;}],['coefficient',w=>{w.threatLock.coefficients.growthCap=2;}],['public mirror',w=>{w.difficulty.active=0;}],['cap reason',w=>{w.threatLock.capReason='growth-cap';}],['multiplier',w=>{w.threatLock.multipliers.hp=2;}],['schedule identity',w=>{w.threatLock.scheduleIdentity='tds_forged';}],['current runtime map identity',w=>{w.threatLock.mapId='map_forged';}],['current runtime build-phase identity',w=>{w.threatLock.phaseId='phase_forged';}],['unknown field',w=>{w.threatLock.extra=1;}],['hospitalized counted as eligible (coherent mirror)',w=>{w.threatLock.players[1].lifeState='hospitalized';w.difficulty=threatDifficultyView(w.threatLock);}],['passive keeping the active weight (coherent mirror)',w=>{w.threatLock.players[1].activity='passive';w.difficulty=threatDifficultyView(w.threatLock);}],['removed lock',w=>{delete w.threatLock;}]];
 for(const [label,edit] of edits){const copy=structuredClone(base);edit(copy);assert.throws(()=>validateWorld(copy,config),/INVALID_WORLD/,label);}
});

test('4.4 schedule kind counts share one sorted authority and unsupported runtime rebind preserves the lock',async()=>{
 const w=enterTD(await preparation(2)),runtime=w.tdRuntime,original=canonicalJson(w.threatLock);
 assert.deepEqual(scheduleCounts(runtime.schedule),w.threatLock.composition.map(e=>[e.kind,e.count]));
 for(const patch of [{mapId:'map_forged'},{buildPhaseId:'phase_forged'}]){const changed=structuredClone(runtime);Object.assign(changed,patch);assert.throws(()=>bindThreatSchedule(w,changed,config),/THREAT_LOCK_MISMATCH/);assert.equal(canonicalJson(w.threatLock),original,'failed same-wave rebind cannot replace the immutable lock');}
});

// Review R1: the weighted mix from mixVarietyWave, the reducer enemy limit, pre-4.3 worlds and the stale-lock mirror.
const pinSeed=w=>{const old=w.waveId;w.runId='run_threat_mix_fixed';w.waveId='wave_threat_mix_fixed';for(const p of w.players)if(p.eligibleWaveId===old)p.eligibleWaveId=w.waveId;validateWorld(w,config);return w;};
const kindCounts=w=>w.threatLock.composition.map(e=>[e.kind,e.count]);
test('4.3 from mixVarietyWave the weighted mix spends the locked budget deterministically and favours non-cheapest kinds',async()=>{
 const raw=JSON.parse(readFileSync('config/game.json','utf8'));raw.difficulty.mixVarietyGrowth=0;const equal=loadGameConfig(raw);
 const source=pinSeed(await preparation(3));source.wave=10;
 const a=enterTD(structuredClone(source)),b=enterTD(structuredClone(source)),e=enterTD(structuredClone(source),equal);
 assertReconciled(a);assert.deepEqual(a.tdRuntime.schedule,b.tdRuntime.schedule,'same world and seed give the same weighted schedule');assert.equal(a.threatLock.scheduleIdentity,b.threatLock.scheduleIdentity);
 // Wave 10 locks 262 (raw 262: 44 x waveFactor 2.62 x playerFactor 2.3 x powerFactor 0.987097); the mix never changes it.
 assert.equal(a.threatLock.lockedBudget,262);assert.equal(e.threatLock.lockedBudget,262,'mix weights never change the locked budget');
 // The cheapest kind is now gnat-swarm (cost 1). Exact counts depend on the seeded mix, so assert properties instead: the forced wave-10 boss is present and the cheapest kind's share is lower with variety growth.
 const cheapShare=w=>{const c=kindCounts(w),total=c.reduce((s,[,n])=>s+n,0);return c.find(([k])=>k==='gnat-swarm')[1]/total;};
 assert.ok(kindCounts(a).some(([k,n])=>k==='boss-warlord'&&n===1),'wave 10 forces the boss-warlord');
 assert.ok(cheapShare(a)<cheapShare(e),'variety growth lowers the cheapest-kind share');
});
test('4.3 the reducer lowers the lock to the enemy limit and the schedule respects maxEnemies',async()=>{
 const raw=JSON.parse(readFileSync('config/game.json','utf8'));raw.limits.maxEnemies=5;const limited=loadGameConfig(raw);
 const w=enterTD(await preparation(10),limited);
 // maxEnemies 5 x the most expensive wave-1 kind (fighter, cost 4) = 20.
 assert.deepEqual([w.threatLock.targetBudget,w.threatLock.enemyLimitBudget,w.threatLock.lockedBudget,w.threatLock.capReason],[298,20,20,'enemy-limit']);
 assert.equal(w.tdRuntime.schedule.length,5);assert.equal(w.tdRuntime.schedule.reduce((s,e)=>s+costOf(e.kind),0),20);assert.equal(w.difficulty.capReason,'enemy-limit');
});
test('4.3 a pre-4.3 world without a lock keeps the baseline mid-TD and its next lock uses the wave-1 rule',async()=>{
 const raw=JSON.parse(readFileSync('config/game.json','utf8'));Object.assign(raw.difficulty,{waveGrowth:0,playerGrowth:0,powerMin:1,powerMax:1});const flat=loadGameConfig(raw);
 const w=enterTD(await preparation(2),flat);assert.equal(w.threatLock.lockedBudget,config.difficulty.baseBudget);
 delete w.threatLock;w.difficulty={lockedWaveId:null,rawBudget:0,lockedBudget:0,previousBudget:0,active:0,passive:0,living:0,wounded:0,hospitalized:0,deployable:0,effectivePlayers:0,defensePower:0,powerFactor:0,capReason:null,coefficients:{},composition:[]};
 validateWorld(w,config);assert.equal(w.threatLock,undefined,'loading never invents a lock for the running legacy wave');
 const later=await preparation(2);later.wave=3;const td=enterTD(later);assertReconciled(td);
 assert.deepEqual([td.threatLock.previousBudget,td.threatLock.rawBudget,td.threatLock.lockedBudget,td.threatLock.capReason,td.threatLock.waveFactor],[null,97,97,null,1.36]);
});
test('4.3 a lock from an earlier wave or run still mirrors the stored public view',async()=>{
 const solo=enterTD(await preparation(1)),stale=structuredClone(solo);stale.threatLock.runId='run_previous';validateWorld(stale,config);
 stale.difficulty.active=5;assert.throws(()=>validateWorld(stale,config),/INVALID_WORLD/);
});
