import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import {moduleAt} from '../helpers.mjs';
const P=await moduleAt('src/domain/progression.ts'),{loadGameConfig}=await moduleAt('src/domain/config.ts');const base=JSON.parse(readFileSync('config/game.json','utf8')),config=loadGameConfig(base);
const hero=(extra={})=>({id:'p_1',name:'A',level:1,xp:0,skills:{shooting:0,endurance:0,medicine:0},hp:100,maxHp:100,joined:true,lifeState:'alive',unlocks:['pistol'],achievements:[],...extra});
const {CONSTRUCTION_WORK_FACTOR}=await moduleAt('src/domain/construction.ts');

test('construction starts at 30 seconds and costs exactly half of shooting and endurance from rank 19 to 20',()=>{
 const builder=hero(),rate=P.WORK_SCALE*CONSTRUCTION_WORK_FACTOR;
 assert.equal(P.rankWork('construction',0,config)/rate,30000);
 assert.equal(P.awardSkillWork(builder,'construction',29950*rate,config),false);
 assert.equal(P.awardSkillWork(builder,'construction',50*rate,config),true);
 assert.equal(builder.skills.construction,1);

 for(const skill of ['shooting','endurance']){
  const trainingMs=P.rankWork(skill,19,config)/P.WORK_SCALE;
  const constructionMs=P.rankWork('construction',19,config)/rate;
  assert.equal(constructionMs*2,trainingMs);
  const candidate=hero();
  candidate.skills.construction=19;
  assert.equal(P.awardSkillWork(candidate,'construction',constructionMs*rate-1,config),false);
  assert.equal(candidate.skills.construction,19);
  assert.equal(P.awardSkillWork(candidate,'construction',1,config),true);
  assert.equal(candidate.skills.construction,20);
  assert.equal(P.skillProgress(candidate,'construction',config),null);
 }
});

const PL=config.progression.hpPerLevel,PE=config.progression.hpPerEndurance;
// 9.5: a victory now writes achievement events and reads the core, so the fixture carries events, a map id, a phase and a core.
const world=players=>({runId:'run_1',waveId:'wave_1',wave:1,players,events:[],map:{id:'map_1'},phaseId:'phase_1',gameMs:0,lastObservedWallMs:0,core:{hp:100,maxHp:100}});

test('progression: XP levels carry over at 40×level (nextLevelXpFactor), cap at 20, grow maxHp and grant level unlocks once',()=>{
 const h=hero({unlocks:['pistol','stick']});
 P.grantXp(h,39,config);assert.equal(h.level,1);assert.equal(h.xp,39);
 P.grantXp(h,1,config);assert.equal(h.level,2);assert.equal(h.xp,0);assert.equal(h.maxHp,100+PL);assert.equal(h.hp,100+PL);assert.deepEqual(h.unlocks,['pistol','stick']);
 assert.deepEqual({level:h.level,unlocks:h.unlocks},{level:2,unlocks:['pistol','stick']});
 P.grantXp(h,250,config);assert.equal(h.level,4);assert.equal(h.xp,50);assert.equal(h.unlocks.filter(u=>u==='shotgun').length,0);assert.ok(!h.unlocks.includes('rifle'));
 P.grantXp(h,10_000_000,config);let spent=0;for(let L=4;L<20;L++)spent+=40*L;
 assert.equal(h.level,20);assert.equal(h.xp,10_000_000+50-spent);assert.equal(h.maxHp,100+PL*19);assert.equal(h.hp,100+PL*19);assert.equal(h.unlocks.filter(u=>u==='carrier').length,0);assert.equal(h.unlocks.filter(u=>u==='railgun').length,0);
 P.grantXp(h,10_000_000,config);assert.equal(h.level,20);assert.equal(new Set(h.unlocks).size,h.unlocks.length);assert.equal(h.maxHp,100+PL*19);const before=h.xp;P.grantXp(h,7,config);assert.equal(h.xp,before+7);assert.equal(h.level,20);
 const wounded=hero({lifeState:'wounded',hp:0});P.grantXp(wounded,100,config);assert.equal(wounded.level,2);assert.equal(wounded.maxHp,100+PL);assert.equal(wounded.hp,0);
 const zero=hero();P.grantXp(zero,0,config);assert.deepEqual(zero,hero());
 const untouched=hero();P.grantXp(untouched,-5,config);assert.deepEqual(untouched,hero());
});

test('progression: skill ranks cap at 20, endurance raises maxHp and medicine ranks unlock nothing',()=>{
 const h=hero();
 P.grantRanks(h,'medicine',1,config);assert.equal(h.skills.medicine,1);assert.deepEqual(h.skills,{shooting:0,endurance:0,medicine:1});const before=[...h.unlocks];assert.equal(config.progression.unlocks.some(u=>u.skill==='medicine'),false);
 P.grantRanks(h,'medicine',1,config);assert.equal(h.skills.medicine,2);assert.deepEqual(h.unlocks,before);
 P.grantRanks(h,'medicine',1,config);assert.equal(h.skills.medicine,3);assert.deepEqual(h.unlocks,before);
 const e=hero();P.grantRanks(e,'endurance',25,config);assert.deepEqual(e.skills,{shooting:0,endurance:20,medicine:0});
 assert.equal(e.skills.endurance,20);assert.equal(e.maxHp,100+PE*20);assert.equal(e.hp,100+PE*20);
 const capped=structuredClone(e);P.grantRanks(e,'endurance',25,config);assert.deepEqual(e,capped);assert.equal(e.skills.endurance,20);assert.equal(e.maxHp,100+PE*20);
});

// 8.3b V1 (TB2/TB5): wave XP is observed in the world — each player's total XP gain (level-ups folded back) and its victories record
// replace the wave-xp ledger rows; an absent key means no gain.
const totalXp=(p,cfg=config)=>{let t=p.xp;for(let l=1;l<p.level;l++)t+=cfg.progression.nextLevelXpFactor*l;return t;};
const award=(w,ids,cfg=config,active=()=>true)=>{const before=new Map(w.players.map(p=>[p.id,totalXp(p,cfg)]));P.awardWaveVictory(w,ids,cfg,active);return Object.fromEntries(w.players.filter(p=>totalXp(p,cfg)!==before.get(p.id)).map(p=>[p.id,totalXp(p,cfg)-before.get(p.id)]));};

test('progression: wave victory XP 10+5×wave is granted once per wave and player; first-wave and five-waves achievements are once-only; a new run restarts the count',()=>{
 const w=world([hero(),hero({id:'p_2'}),hero({id:'p_3',joined:false})]);
 assert.deepEqual(award(w,['p_2','p_1','p_1','p_3','p_missing']),{p_1:15,p_2:15});
 for(const id of ['p_1','p_2'])assert.deepEqual(w.players.find(q=>q.id===id).victories,{runId:'run_1',count:1,lastWaveId:'wave_1'});
 assert.ok(w.players.find(q=>q.id==='p_1').achievements.includes('first-wave'));
 for(const id of ['p_1','p_2']){const p=w.players.find(q=>q.id===id);assert.equal(p.xp,15);assert.deepEqual(p.achievements,['first-wave']);}
 const p3=w.players.find(q=>q.id==='p_3');assert.equal(p3.xp,0);assert.deepEqual(p3.achievements,[]);assert.equal(p3.joined,false);
 const repeated=structuredClone(w.players);assert.deepEqual(award(w,['p_2','p_1','p_1','p_3','p_missing']),{});assert.deepEqual(w.players,repeated);assert.equal(w.players[0].xp,15);assert.equal(w.players[1].xp,15);
 w.players.push(hero({id:'p_4'}));assert.deepEqual(award(w,['p_1','p_2','p_4']),{p_4:15});assert.equal(w.players[0].xp,15);assert.equal(w.players[1].xp,15);assert.equal(w.players.find(q=>q.id==='p_4').xp,15);
 const p1=w.players[0],p2=w.players[1];
 const gains={};for(let n=2;n<=5;n++){w.wave=n;w.waveId='wave_'+n;gains[w.waveId]=award(w,['p_1']);}
 assert.deepEqual(p1.achievements,['first-wave','five-waves']);assert.deepEqual(p1.victories,{runId:'run_1',count:5,lastWaveId:'wave_5'});
 assert.equal(p2.achievements.includes('five-waves'),false);
 w.wave=6;w.waveId='wave_6';award(w,['p_1']);assert.equal(p1.achievements.filter(a=>a==='five-waves').length,1);
 assert.deepEqual(gains.wave_4,{p_1:30});
 w.runId='run_2';w.wave=1;w.waveId='wave_r2';award(w,['p_1']);assert.deepEqual(p1.victories,{runId:'run_2',count:1,lastWaveId:'wave_r2'});
});

// 9.5: the battle seams moved to achievements.ts (awardRevive, awardGearRescue) and are covered in tests/domain/achievements.test.mjs.


test('progression: passive heroes earn a quarter of wave XP (active 15, passive 3)',()=>{
 const w=world([hero(),hero({id:'p_2'})]);
 assert.deepEqual(award(w,['p_1','p_2'],config,p=>p.id==='p_1'),{p_1:15,p_2:Math.floor(15/P.PASSIVE_XP_DIVISOR)});
 assert.equal(P.PASSIVE_XP_DIVISOR,4);
});

test('progression: run level reset gives base plus endurance HP, keeps ranks, unlocks and achievements, and caps a living hero',()=>{
 const alive=hero({level:6,xp:40,skills:{shooting:2,endurance:3,medicine:0},hp:9999,maxHp:9999,unlocks:['pistol'],achievements:['first-wave']});
 const wounded=hero({id:'p_2',level:6,xp:40,skills:{shooting:0,endurance:3,medicine:0},hp:0,maxHp:9999});
 const aliveBefore=structuredClone(alive);const maxHp=config.starter.hp+3*config.progression.hpPerEndurance;
 P.resetRunLevel(alive,config);
 assert.equal(alive.level,1);assert.equal(alive.xp,0);assert.equal(alive.maxHp,maxHp);assert.equal(alive.hp,maxHp);
 assert.deepEqual(alive.skills,aliveBefore.skills);assert.deepEqual(alive.unlocks,aliveBefore.unlocks);assert.deepEqual(alive.achievements,aliveBefore.achievements);
 P.resetRunLevel(wounded,config);
 assert.equal(wounded.level,1);assert.equal(wounded.xp,0);assert.equal(wounded.maxHp,maxHp);assert.equal(wounded.hp,0);
 assert.equal(P.legacyMaxHp(alive,config),maxHp);
});

test('progression: run/legacy split gives old-guard to heroes at level 15+, resets every level once and is not repeated',()=>{
 const w=world([hero({level:14,xp:5}),hero({id:'p_2',level:15,xp:50}),hero({id:'p_3',level:20,xp:0})]);
 assert.equal(P.needsRunLegacySplit(w),true);
 assert.equal(P.migrateRunLegacySplit(w,config),true);
 assert.deepEqual(w.players.map(p=>p.achievements),[[],['old-guard'],['old-guard']]);
 assert.deepEqual(w.players.map(p=>[p.level,p.xp]),[[1,0],[1,0],[1,0]]);
 assert.equal(w.progressionEpoch,'run-legacy-v1');assert.equal(P.needsRunLegacySplit(w),false);
 const after=structuredClone(w);assert.equal(P.migrateRunLegacySplit(w,config),false);assert.deepEqual(w,after);
});

test('progression: tuned survival waves, XP factors and HP growth come from config',()=>{
 const edit=f=>{const c=structuredClone(base);f(c);return c;};
 const tuned=loadGameConfig(edit(c=>{c.progression.survivalAchievementWaves=3;c.progression.waveXpBase=10;c.progression.waveXpFactor=1;c.progression.hpPerLevel=7;c.progression.hpPerEndurance=4;c.progression.nextLevelXpFactor=50;}));
 const w=world([hero()]);const gained=[];
 for(const n of [1,2,3]){w.wave=n;w.waveId='wave_'+n;gained.push(award(w,['p_1'],tuned).p_1);if(n<3)assert.equal(w.players[0].achievements.includes('five-waves'),false);}
 assert.deepEqual(gained,[11,12,13]);assert.ok(w.players[0].achievements.includes('five-waves'));
 const h=hero();P.grantXp(h,50,tuned);assert.equal(h.level,2);assert.equal(h.maxHp,107);
 const e=hero();P.grantRanks(e,'endurance',2,tuned);assert.equal(e.maxHp,108);
});
test('config: station range, survival waves, task durations and free training',()=>{
 const edit=f=>{const c=structuredClone(base);f(c);return c;};
 const tuned=loadGameConfig(edit(c=>{c.tasks.stationRangeCells=2;c.tasks.trainingGameMs=20000;c.tasks.trainingCost={coins:12,ore:1,medkits:0};c.tasks.miningOutput={coins:5,ore:9,medkits:0};c.progression.survivalAchievementWaves=3;}));
 const actionOf=(cfg,id)=>cfg.catalogs.actions.find(a=>a.id===id);
 const shooting=actionOf(tuned,'train-shooting'),mine=actionOf(tuned,'mine');
 assert.equal(shooting.interactionRangeCells,2);assert.equal(shooting.durationGameMs,null);assert.deepEqual(shooting.cost,{coins:0,ore:0,medkits:0});
 assert.equal(mine.interactionRangeCells,2);assert.deepEqual(mine.output.resources,{coins:5,ore:9,medkits:0});
 assert.equal(tuned.progression.survivalAchievementWaves,3);
 for(const id of ['train-shooting','train-endurance','train-medicine','mine'])assert.equal(actionOf(config,id).interactionRangeCells,1);
 assert.doesNotThrow(()=>loadGameConfig(edit(c=>{c.progression.unlocks=c.progression.unlocks.filter(u=>u.id!=='shotgun');})));
 const rejects=[
  c=>{c.tasks.stationRangeCells=-1;},
  c=>{c.tasks.stationRangeCells=1.5;},
  c=>{c.progression.unlocks.push({...c.progression.unlocks.find(u=>u.id==='rifle')});},
  c=>{c.progression.unlocks=c.progression.unlocks.filter(u=>u.id!=='pistol');},
  c=>{c.progression.unlocks.find(u=>u.id==='knife').skill='magic';},
  c=>{c.progression.survivalAchievementWaves=0;},
  c=>{c.tasks.trainingGameMs=15010;}
 ];
 for(const mutate of rejects)assert.throws(()=>loadGameConfig(edit(mutate)),/INVALID_CONFIG/);
});
