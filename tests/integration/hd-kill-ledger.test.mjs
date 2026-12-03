import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {fixture,moduleAt,commitWorld} from '../helpers.mjs';

const {SQLiteStore}=await moduleAt('src/infrastructure/sqlite-store.ts');
const {createEngine}=await moduleAt('src/application/engine.ts');
const {gameplayDomains}=await moduleAt('src/application/gameplay.ts');
const {loadGameConfig}=await moduleAt('src/domain/config.ts');
const {validateWorld}=await moduleAt('src/domain/state.ts');
const {stepHeroDefense:heroDefenseStep,spawnHDBatch}=await moduleAt('src/domain/hero.ts');
const {stepMovement}=await moduleAt('src/domain/movement.ts');
const clone=structuredClone;
async function naturalHandoff(){
 const raw=JSON.parse(readFileSync('config/game.json','utf8'));raw.phases.preparationGameMs=50;raw.phases.tdBuildGameMs=50;Object.assign(raw.difficulty,{baseBudget:1,waveGrowth:0,playerGrowth:0,powerMin:1,powerMax:1,minWaveIncrease:0,mixVarietyGrowth:0,enemyHpGrowth:0,enemyDamageGrowth:0,enemySpeedGrowth:0});raw.combat.spawnIntervalGameMs=50;
 for(const enemy of raw.combat.enemies){enemy.threatCost=1;enemy.hp=1000;enemy.speed=1000;enemy.damage=1;enemy.ballisticResistance=0;}
 const config=loadGameConfig(raw),directory=fixture(),file=join(directory,'hd-kill-ledger.sqlite');let wall=1_000_000,mono=0,store=new SQLiteStore(file),engine=await createEngine({store,config,clock:{wallNow:()=>wall,monotonicNow:()=>mono},testMode:true,domains:gameplayDomains()});
 try{const joined=await engine.dispatch({kind:'simulator',actorId:'sim:hd-ledger',commandId:'sim:hd-ledger-join',receivedWallMs:wall},{type:'join',displayName:'HD ledger'});assert.equal(joined.ok,true,JSON.stringify(joined));for(let i=0;i<1000&&engine.publicSnapshot().run.phase!=='hero-defense';i++){wall+=50;mono+=50;await engine.advance(wall,mono);}const handoffWorld=store.load().checkpoint.world;assert.equal(handoffWorld.phase,'hero-defense');assert.ok(handoffWorld.tdOutcome);assert.equal(handoffWorld.tdOutcome.transferred,1);assert.equal(handoffWorld.enemies.length,0,'survivors queue in w.leaks at the handoff, nobody is on the field yet');assert.equal(handoffWorld.leaks.length,1);await engine.close();store=new SQLiteStore(file);return {directory,file,store,engine,handoffWorld,config};}
 catch(error){try{await engine.close();}catch{}try{store.close();}catch{}throw error;}
}
function nextTick(world){world.gameMs+=50;world.lastObservedWallMs+=50;}

// Schema 5 (8.3a): the HD kill row is no longer stored; the kill lives in the saved world (T1). 8.3b V1 (TB3/TB4): the kill is the
// world's stats.hdKilled with no coin change (an HD kill pays nothing); hdKillEventIds is no longer written; commits go through commitWorld.
const coins=world=>world.players.map(p=>[p.id,p.resources.coins]);
test('first HD kill commits into the saved world and survives reopen against a natural TD handoff',async()=>{
 const f=await naturalHandoff();let store=f.store;try{const loaded=store.load(),world=clone(loaded.checkpoint.world);assert.equal(world.gameMs,world.phaseStartedGameMs,'fixture starts at exact handoff commit');nextTick(world);assert.equal(spawnHDBatch(world,f.config),true,'the first batch enters on the spawn column');assert.equal(world.enemies.length,1);world.enemies=[];world.stats.hdKilled++;
  commitWorld(store,world,{expectedRevision:loaded.checkpoint.revision});store.save('stage');const reloaded=store.load().checkpoint.world;assert.equal(reloaded.enemies.length,0);assert.equal(reloaded.stats.hdKilled,1);assert.equal(reloaded.hdKillEventIds,undefined);assert.deepEqual(coins(reloaded),coins(loaded.checkpoint.world));store.close();store=new SQLiteStore(f.file);assert.deepEqual(store.load().checkpoint.world,reloaded,'the kill (stats.hdKilled, unchanged coins, no live survivor) survives reopen');
 }finally{try{await f.engine.close();}catch{}store.close();}
});

