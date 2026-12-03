import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {fixture,moduleAt} from '../helpers.mjs';

// 8.4 user decision U3: the wave budget accounts for the mob route length. routeFactor = clamp(routeFactorMin, routeFactorMax,
// mean route cells / (routeReferenceLength × width)) multiplies the defence-power term inside the powerMin..powerMax clamp (D-5).
const {SQLiteStore}=await moduleAt('src/infrastructure/sqlite-store.ts');
const {createEngine,gameplayDomains}=await moduleAt('tests/foundation-exports.ts');
const {loadGameConfig}=await moduleAt('src/domain/config.ts');
const {validateWorld}=await moduleAt('src/domain/state.ts');
const {generateTDMap}=await moduleAt('src/domain/map.ts');
const {routeBalanceFactor,routeBalanceFor,deriveThreatBudget,threatDifficultyView}=await moduleAt('src/domain/difficulty.ts');
const raw=()=>JSON.parse(readFileSync('config/game.json','utf8'));
const config=loadGameConfig(raw()),domains=gameplayDomains(),intents=()=>({custodyInserts:[]});
const costOf=kind=>config.combat.enemies.find(e=>e.kind===kind).threatCost;

async function preparation(n){
 const file=join(fixture(),'route-balance.sqlite');const store=new SQLiteStore(file),engine=await createEngine({store,config,clock:{wallNow:()=>1_000_000,monotonicNow:()=>0},testMode:true,domains});
 try{for(let i=0;i<n;i++){const r=await engine.dispatch({kind:'simulator',actorId:'sim:route-'+i,commandId:'sim:route-join-'+i,receivedWallMs:1_000_000},{type:'join',displayName:'Маршрут '+i});assert.equal(r.ok,true,JSON.stringify(r));}}finally{await engine.close();}
 const reader=new SQLiteStore(file),w=structuredClone(reader.load().checkpoint.world);reader.close();for(const p of w.players)p.lastEngagementWallMs=w.lastObservedWallMs;
 w.runId='run_route_balance';const old=w.waveId;w.waveId='wave_route_balance';for(const p of w.players)if(p.eligibleWaveId===old)p.eligibleWaveId=w.waveId;validateWorld(w,config);return w;
}
function enterTD(w,c=config){w.phaseDueGameMs=w.gameMs;assert.equal(domains.phaseDeadline(w,intents(),c),true);assert.equal(w.phase,'td-build');validateWorld(w,c);return w;}
const withMaps=patch=>{const r=raw();Object.assign(r.maps,patch);return loadGameConfig(r);};

test('U3 route factor is deterministic, monotone in route length, 1 at the reference length and bounded',()=>{
 const ref=2.13*36;let last=-Infinity;
 for(let length=20;length<=200;length++){const f=routeBalanceFactor(length,ref,.8,1.2);assert.ok(f>=last,'monotone');assert.ok(f>=.8&&f<=1.2,'bounded');assert.equal(f,routeBalanceFactor(length,ref,.8,1.2));last=f;}
 assert.equal(routeBalanceFactor(ref,ref,.8,1.2),1);assert.equal(routeBalanceFactor(65,ref,.8,1.2),0.847679);assert.equal(routeBalanceFactor(93,ref,.8,1.2),1.2);
 // Within the generator band 1.8X..2.6X the factor is the plain ratio, clamped to routeFactorMax 1.2 (only maps above 1.2 x 2.13X are clamped; U6 recalibration).
 for(let i=0;i<200;i++){const map=generateTDMap('route-factor-'+i,config),b=routeBalanceFor(map,config),mean=map.routes.reduce((s,r)=>s+r.cells.length,0)/map.routes.length;
  assert.equal(b.referenceCells,76.68);assert.equal(b.lengthCells,Math.round(mean*1e6)/1e6);assert.equal(b.factor,Math.min(1.2,Math.max(.8,Math.round(mean/76.68*1e6)/1e6)));assert.ok(b.factor>=.8&&b.factor<=1.2);}
 // Maps from generator v1/v2 (saved worlds) were not built under the length rule: no route balance, factor 1.
 const legacy={...generateTDMap('route-legacy',config),generatorVersion:2};assert.equal(routeBalanceFor(legacy,config),undefined);
});

test('U3 route factor raises the budget monotonically inside the powerMin..powerMax clamp and is neutral when that clamp is pinned',()=>{
 const players=[{playerId:'a',activity:'active',lifeState:'alive',eligible:true,contribution:1,weaponDps:20,maxHp:100,power:35},{playerId:'b',activity:'active',lifeState:'alive',eligible:true,contribution:1,weaponDps:20,maxHp:100,power:35}];
 const at=(routeFactor,coefficients=config.difficulty)=>deriveThreatBudget({players,fortDps:0,wave:4,previousBudget:null,enemyLimitBudget:10000,coefficients,...(routeFactor===undefined?{}:{routeFactor})});
 assert.deepEqual(at(1),at(undefined),'factor 1 is the GDD §5 formula');let last=at(.8);
 for(const f of [.85,.9,.95,1,1.05,1.1,1.15,1.2]){const b=at(f);assert.ok(b.powerFactor>=last.powerFactor&&b.rawBudget>=last.rawBudget,'monotone at '+f);assert.ok(b.powerFactor>=config.difficulty.powerMin&&b.powerFactor<=config.difficulty.powerMax,'clamped');last=b;}
 assert.ok(at(1.2).rawBudget>at(.8).rawBudget,'a longer route gives a larger wave');
 const pinned={...config.difficulty,powerMin:1,powerMax:1};assert.equal(at(.8,pinned).rawBudget,at(1.2,pinned).rawBudget);
});

test('U3 the TD lock records the route balance, shows it with the difficulty coefficients and still spends exactly the locked budget',async()=>{
 const w=enterTD(await preparation(2)),lock=w.threatLock,b=routeBalanceFor(w.map,config);
 assert.ok(lock.route&&b);assert.deepEqual(lock.route,b);
 assert.deepEqual([w.difficulty.coefficients.routeFactor,w.difficulty.coefficients.routeLengthCells,w.difficulty.coefficients.routeReferenceCells],[b.factor,b.lengthCells,b.referenceCells]);
 const expected=deriveThreatBudget({players:lock.players,fortDps:lock.fortDps,wave:lock.wave,previousBudget:lock.previousBudget,enemyLimitBudget:lock.enemyLimitBudget,coefficients:lock.coefficients,routeFactor:b.factor});
 assert.deepEqual([lock.powerFactor,lock.rawBudget],[expected.powerFactor,expected.rawBudget]);
 assert.equal(w.tdRuntime.schedule.reduce((s,e)=>s+costOf(e.kind),0),lock.lockedBudget,'spent threat equals the locked budget');
 // Tampering with the stored route balance is refused like any other lock input.
 const forged=structuredClone(w);forged.threatLock.route.factor=1.2;assert.throws(()=>validateWorld(forged,config),/INVALID_WORLD/);
 const stretched=structuredClone(w);stretched.threatLock.route.lengthCells+=10;assert.throws(()=>validateWorld(stretched,config),/INVALID_WORLD/);
});

test('U3 the same team gets a larger wave on a relatively longer route; reward per kill is unchanged; a pre-8.4 lock without a route loads',async()=>{
 const source=await preparation(4),long=enterTD(structuredClone(source),withMaps({routeReferenceLength:1.8})),short=enterTD(structuredClone(source),withMaps({routeReferenceLength:2.6}));
 assert.equal(long.map.fingerprint,short.map.fingerprint,'same map, only the reference changes');assert.ok(long.threatLock.route.factor>short.threatLock.route.factor);
 assert.ok(long.threatLock.lockedBudget>short.threatLock.lockedBudget,`budget ${long.threatLock.lockedBudget} > ${short.threatLock.lockedBudget}`);
 for(const w of [long,short])assert.equal(w.tdRuntime.schedule.reduce((s,e)=>s+costOf(e.kind),0),w.threatLock.lockedBudget);
 assert.deepEqual(withMaps({routeReferenceLength:1.8}).combat.enemies.map(e=>e.reward),config.combat.enemies.map(e=>e.reward));
 // A world saved before 8.4 carries a lock without route; with factor 1 it recomputes exactly as before.
 const neutral=withMaps({routeFactorMin:1,routeFactorMax:1}),old=enterTD(structuredClone(source),neutral);assert.equal(old.threatLock.route.factor,1);
 delete old.threatLock.route;old.difficulty=threatDifficultyView(old.threatLock);validateWorld(old,neutral);assert.equal(old.difficulty.coefficients.routeFactor,undefined);
});

// 8.4 U6 (2026-11-15): the reference length is calibrated to the generated mean, so the average wave factor is neutral (1000 seeds).
test('U6 the route reference length is calibrated: the mean route factor over 1000 generated maps is within 0.98..1.02',()=>{
 let sum=0;for(let i=0;i<1000;i++){sum+=routeBalanceFor(generateTDMap('calib-'+i,config),config).factor;}
 const mean=sum/1000;assert.ok(mean>=0.98&&mean<=1.02,'mean route factor '+mean);
});
