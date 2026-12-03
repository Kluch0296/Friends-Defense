import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {fixture,moduleAt} from '../helpers.mjs';

const {SQLiteStore}=await moduleAt('src/infrastructure/sqlite-store.ts');
const {createEngine,gameplayDomains}=await moduleAt('tests/foundation-exports.ts');
const {loadGameConfig}=await moduleAt('src/domain/config.ts');
const {validateWorld}=await moduleAt('src/domain/state.ts');
const {restoreWorld}=await moduleAt('src/domain/state.ts');
const {isPublicSnapshot}=await moduleAt('src/shared/validation.ts');
const {settleRunOutcome}=await moduleAt('src/domain/run-outcome.ts');
const {recordTDDamage,recordHDDamage,recordHDTaken,recordHDHealing}=await moduleAt('src/domain/wave-leaderboards.ts');
const {project}=await moduleAt('src/application/projection.ts');
const config=loadGameConfig(JSON.parse(readFileSync('config/game.json','utf8')));

async function sourceWorld(){
 const file=join(fixture(),'run-outcome-domain.sqlite');let wall=1_000_000,mono=0,store=new SQLiteStore(file),engine=await createEngine({store,config,clock:{wallNow:()=>wall,monotonicNow:()=>mono},testMode:true,domains:gameplayDomains()});
 try{const joined=await engine.dispatch({kind:'simulator',actorId:'sim:domain-source',commandId:'sim:domain-join',receivedWallMs:wall},{type:'join',displayName:'Domain source'});assert.equal(joined.ok,true);await engine.close();store.close();store=new SQLiteStore(file);const w=structuredClone(store.load().checkpoint.world);w.map=structuredClone(w.homeMap);w.map.kind='outpost';w.phase='hero-defense';w.phaseId='phase_domain_source';w.phaseStartedGameMs=w.gameMs;w.phaseDueGameMs=null;const p=w.players[0],cell=w.map.entryCells[0];p.deployed=true;p.deployedMapId=w.map.id;p.position={x:cell.x+.5,y:cell.y+.5};p.anchor={...cell};p.defenseAnchor={...cell};validateWorld(w,config);return w;}finally{await engine.close().catch(()=>{});store.close();}
}
const foe=(w)=>{const cell=w.map.walkable[0];return{id:'domain-live-foe',kind:'runner',position:{x:cell.x+.5,y:cell.y+.5},hp:100,maxHp:100,routeId:'hd-main',damage:1,speedCellsPerGameSecond:.001,attackIntervalGameMs:50000,attackRangeCells:.1,resistances:[],routeProgress:0,targetId:null,effects:[]};};

test('same source pair produces canonical victory or defeat identity and settles only once',async()=>{
 const source=await sourceWorld(),victory=structuredClone(source),defeat=structuredClone(source);defeat.core.hp=0;let allocated=0;const makeId=prefix=>prefix+'domain_'+(++allocated),victoryCustody=[],defeatCustody=[];
 assert.equal(settleRunOutcome(victory,config,victoryCustody,makeId),true);assert.equal(settleRunOutcome(defeat,config,defeatCustody,makeId),true);
 // 8.3b V1 (TB2): the outcome is read from the world — the history row of the source wave and the Preparation phase derived from the outcome event id.
 const win=victory.recentWaves.find(x=>x.waveId===source.waveId),loss=defeat.recentWaves.find(x=>x.waveId===source.waveId);assert.ok(win&&loss);assert.equal(victory.phaseId,defeat.phaseId);assert.equal(win.outcome,'victory');assert.equal(loss.outcome,'defeat');assert.equal(victory.phase,'preparation');assert.equal(defeat.phase,'preparation');assert.equal(victory.wave,source.wave+1);assert.equal(defeat.wave,1);assert.notEqual(defeat.runId,source.runId);validateWorld(victory,config);validateWorld(defeat,config);
 const before=allocated,settled=structuredClone(victory),repeatCustody=[];assert.equal(settleRunOutcome(victory,config,repeatCustody,makeId),false);assert.equal(allocated,before);assert.deepEqual(victory,settled);assert.deepEqual(repeatCustody,[]);
});

// Epic 9 ticket 2: a defeat resets run level, XP and level HP with the run economy; a passive hero earns a quarter of victory XP.
test('defeat resets run level and HP to base plus endurance, keeps ranks, unlocks and achievements; passive victory XP is a quarter',async()=>{
 const source=await sourceWorld(),defeat=structuredClone(source),hero=defeat.players[0];let allocated=0;const makeId=prefix=>prefix+'lvl_'+(++allocated);
 Object.assign(hero,{level:6,xp:40,skills:{...hero.skills,endurance:2},achievements:['first-wave']});
 assert.equal(hero.lifeState,'alive');const before=structuredClone(hero);defeat.core.hp=0;
 assert.equal(settleRunOutcome(defeat,config,[],makeId),true);
 const after=defeat.players.find(p=>p.id===before.id),maxHp=config.starter.hp+2*config.progression.hpPerEndurance;
 assert.equal(after.level,1);assert.equal(after.xp,0);assert.equal(after.maxHp,maxHp);assert.equal(after.hp,maxHp);
 assert.deepEqual(after.skills,before.skills);assert.deepEqual(after.unlocks,before.unlocks);assert.deepEqual(after.achievements,before.achievements);
 const victory=structuredClone(source),passive=victory.players[0],waveXp=config.progression.waveXpBase+config.progression.waveXpFactor*victory.wave;
 Object.assign(passive,{joined:true,eligibleWaveId:victory.waveId,excludedWaveId:null,manualPassive:true,level:1,xp:0});
 assert.equal(settleRunOutcome(victory,config,[],makeId),true);
 assert.equal(victory.players.find(p=>p.id===passive.id).xp,Math.floor(waveXp/4));
});

test('settled board is latest-cycle only, scopes pages by actual HD combat, and resets counters',async()=>{
 const w=await sourceWorld(),player=w.players[0];recordTDDamage(w,player.id,20);recordHDHealing(w,player.id,8);
 const restored=restoreWorld(JSON.parse(JSON.stringify(w)),config);assert.equal(restored.waveContributions.tdDamage[player.id],20,'an in-flight checkpoint preserves collected counters');
 for(const forgedId of ['', 'p_unknown']){const forged=structuredClone(w);forged.waveContributions.tdDamage[forgedId]=1;assert.throws(()=>restoreWorld(forged,config),/INVALID_WORLD/,'reject forged contribution owner '+JSON.stringify(forgedId));}
 let serial=0;const makeId=prefix=>prefix+'board_'+(++serial),custody=[];
 assert.equal(settleRunOutcome(w,config,custody,makeId),true);
 assert.deepEqual(w.settledLeaderboard.pages.map(p=>p.key),['td-damage'],'an empty HD handoff adds only TD even when a heal occurred');
 assert.equal(w.settledLeaderboard.pages[0].entries[0].value,20);
 assert.deepEqual(Object.values(w.waveContributions.tdDamage),[],'the settled wave begins with fresh contribution counters');
 const previousWave=w.recentWaves.at(-1),nextWaveId=w.waveId;w.phase='hero-defense';w.phaseDueGameMs=null;w.map={...structuredClone(w.homeMap),kind:'outpost'};w.enemies=[];w.leaks=[];
 recordHDTaken(w,player.id,4); // Actual HD damage marks combat; categories without positive totals remain empty.
 assert.equal(settleRunOutcome(w,config,[],makeId),true);
 assert.deepEqual(w.settledLeaderboard.pages.map(p=>p.key),['td-damage','hd-damage','hd-taken','hd-healing']);
 assert.deepEqual(w.settledLeaderboard.pages[1].entries,[]);
 assert.equal(w.settledLeaderboard.pages[2].entries[0].value,4);
 assert.deepEqual(w.settledLeaderboard.pages[3].entries,[]);
 assert.equal(w.settledLeaderboard.waveId,nextWaveId);
 assert.notEqual(w.settledLeaderboard.waveId,previousWave.waveId);
 const snapshot=project(w,config,'leaderboard-cycle',1,w.lastObservedWallMs,[]);
 assert.equal(snapshot.leaderboard.waveId,nextWaveId);assert.equal(snapshot.leaderboard.wave,previousWave.wave+1);assert.equal(isPublicSnapshot(snapshot),true);
 const legacy=structuredClone(snapshot);delete legacy.leaderboard;assert.equal(isPublicSnapshot(legacy),true,'pre-leaderboard snapshots remain accepted');
 w.phase='hero-defense';w.phaseId='phase_after_prep';w.phaseDueGameMs=null;assert.equal(project(w,config,'leaderboard-cycle',2,w.lastObservedWallMs,[]).leaderboard,undefined,'the prior result is withheld after leaving its Preparation');
});

test('living HD enemy or wrong phase is a pure no-op',async()=>{
 const source=await sourceWorld(),withFoe=structuredClone(source);withFoe.enemies=[foe(withFoe)];const wrongPhase=structuredClone(source);wrongPhase.phase='preparation';wrongPhase.phaseDueGameMs=wrongPhase.gameMs+config.phases.preparationGameMs;validateWorld(withFoe,config);validateWorld(wrongPhase,config);
 for(const candidate of [withFoe,wrongPhase]){const before=structuredClone(candidate),custody=[];let allocated=0;assert.equal(settleRunOutcome(candidate,config,custody,prefix=>{allocated++;return prefix+'unexpected';}),false);assert.deepEqual(candidate,before);assert.deepEqual(custody,[]);assert.equal(allocated,0);}
});
