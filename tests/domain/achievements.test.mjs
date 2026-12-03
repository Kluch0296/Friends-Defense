// Epic 9 ticket 5: second-generation achievements.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {moduleAt} from '../helpers.mjs';
const A=await moduleAt('src/domain/achievements.ts'),P=await moduleAt('src/domain/progression.ts'),T=await moduleAt('src/domain/talents.ts');
const S=await moduleAt('src/shared/achievements.ts'),{loadGameConfig}=await moduleAt('src/domain/config.ts'),{campMapFor}=await moduleAt('src/domain/map.ts');
const {frameWorld}=await moduleAt('tests/frame-world.mjs'),{validateWorld}=await moduleAt('src/domain/state.ts'),{resetRunLevel}=P;
const base=JSON.parse(readFileSync('config/game.json','utf8')),config=loadGameConfig(base);
const hero=(id,extra={})=>({id,name:id,level:1,xp:0,skills:{shooting:0,endurance:0,medicine:0,construction:0},hp:100,maxHp:100,role:'defense',resources:{coins:0,ore:0,medkits:0},joined:true,deployed:true,manualPassive:false,lastEngagementWallMs:1000,position:{x:3.5,y:3.5},anchor:{x:3,y:3},defenseAnchor:{x:3,y:3},motionEpoch:0,task:null,unlocks:['pistol'],achievements:[],reviveCountThisWave:0,...extra});
function world(players,waveId='wave_ach'){
 const w=frameWorld({stateVersion:1,gameMs:0,lastObservedWallMs:1000,speed:1,testMode:true,runId:'run_ach',waveId,phaseId:'phase_ach',map:campMapFor('map_ach',36,26),items:[],starterGrants:[],players},config);
 w.phase='hero-defense';w.phaseId='phase_ach';w.phaseStartedGameMs=0;w.phaseDueGameMs=null;w.enemies=[];w.leaks=[];w.forts=[];w.counters={};
 return w;
}
const active=p=>!p.manualPassive;
const achievementEvents=w=>w.events.filter(e=>e.kind==='achievement').map(e=>e.id);
const byIdOf=(w,id)=>w.players.find(p=>p.id===id);

test('achievements: catalog ids in group order; every talent achievement condition names a catalog entry with its exact name',()=>{
 // 9.5: the catalog is the shared list (D1); talents of ticket 3 and the new trophy talents refer to it.
 assert.deepEqual(S.ACHIEVEMENT_IDS,['first-wave','five-waves','first-revive','first-gear-rescue','veteran-1','veteran-2','veteran-3','long-run-1','long-run-2','long-run-3','savior-1','savior-2','savior-3','survivor','naturalist-1','naturalist-2','builder-1','builder-2','kingslayer','trophy-warlord','trophy-hive-queen','trophy-lich','trophy-colossus','trophy-dragon','last-stand','clean-work','loner','flawless','old-guard']);
 assert.equal(S.ACHIEVEMENT_GROUPS.length,17);
 assert.deepEqual(S.ACHIEVEMENT_GROUPS.filter(g=>g.hidden).map(g=>g.id),['loner','flawless']);
 assert.equal(S.achievementName('veteran-2'),'Ветеран II');assert.equal(S.achievementName('nope'),'nope');
 assert.equal(S.achievementTier('builder-2').index,1);
 const conditions=config.talents.catalog.flatMap(t=>t.requires.filter(r=>r.kind==='achievement'));
 assert.ok(conditions.length>=5);
 for(const r of conditions)assert.equal(r.name,S.achievementName(r.id),r.id);
 // Five trophy talents sit after last-stand, before the masteries; ticket 9.6 opened them with every other talent.
 const ids=config.talents.catalog.map(t=>t.id),at=ids.indexOf('last-stand');
 assert.deepEqual(ids.slice(at+1,at+6),['battle-cry','stinger','cold-blood','stonemason','ash-volley']);
 assert.ok(config.talents.catalog.slice(at+1,at+6).every(t=>t.enabled===true));
 assert.equal(config.talents.catalog.find(t=>t.id==='stonemason').squadAura,'stonemason');
});

test('achievements: config rejects an unknown achievement id and a display name that differs from the catalog',()=>{
 const unknown=structuredClone(base);unknown.talents.catalog.find(t=>t.id==='connoisseur').requires=[{kind:'achievement',id:'no-such',name:'Нет'}];
 assert.throws(()=>loadGameConfig(unknown),/INVALID_CONFIG/);
 const wrongName=structuredClone(base);wrongName.talents.catalog.find(t=>t.id==='connoisseur').requires=[{kind:'achievement',id:'naturalist-1',name:'Натуралист'}];
 assert.throws(()=>loadGameConfig(wrongName),/INVALID_CONFIG/);
});

test('achievements: earnTiers grants levels in order on a jump, once only, and each grant writes one achievement event',()=>{
 const p=hero('p_1'),w=world([p]);
 A.earnTiers(w,p,'veteran',60);
 assert.deepEqual(p.achievements,['veteran-1','veteran-2']);
 assert.equal(A.earn(w,p,'veteran-1'),false);
 A.earnTiers(w,p,'veteran',60);
 assert.deepEqual(p.achievements,['veteran-1','veteran-2']);
 assert.deepEqual(achievementEvents(w),['ach_p_1_veteran-1','ach_p_1_veteran-2']);
 const event=w.events.find(e=>e.id==='ach_p_1_veteran-1');
 assert.equal(event.kind,'achievement');assert.equal(event.sourceId,'p_1');assert.equal(event.text,'veteran-1');
 A.earnTiers(w,p,'veteran',150);assert.deepEqual(p.achievements,['veteran-1','veteran-2','veteran-3']);
});

test('achievements: victory of two active heroes and one passive: first-wave and last-stand only on the active ones; passive keeps reduced XP and the run count',()=>{
 const w=world([hero('p_1'),hero('p_2'),hero('p_3',{manualPassive:true})]);
 w.core.hp=1;
 const xp=config.progression.waveXpBase+config.progression.waveXpFactor*w.wave;
 P.awardWaveVictory(w,['p_1','p_2','p_3'],config,active);
 for(const id of ['p_1','p_2']){const p=byIdOf(w,id);assert.ok(p.achievements.includes('first-wave'));assert.ok(p.achievements.includes('last-stand'));assert.equal(p.feats.victories,1);assert.equal(p.xp,xp);}
 const passive=byIdOf(w,'p_3');
 assert.deepEqual(passive.achievements,[]);assert.equal(passive.feats,undefined);assert.equal(passive.xp,Math.floor(xp/P.PASSIVE_XP_DIVISOR));
 assert.deepEqual(passive.victories,{runId:'run_ach',count:1,lastWaveId:'wave_ach'});
});

test('achievements: a repeated award for the same wave changes nothing (restart safety)',()=>{
 const w=world([hero('p_1'),hero('p_2')]);
 P.awardWaveVictory(w,['p_1','p_2'],config,active);
 const before=structuredClone(w.players),events=achievementEvents(w);
 P.awardWaveVictory(w,['p_1','p_2'],config,active);
 assert.deepEqual(w.players,before);assert.deepEqual(achievementEvents(w),events);
});

test('achievements: five-waves comes from the run count; long-run from the best wave (victory in 9 gives long-run-1)',()=>{
 const w=world([hero('p_1')]);
 for(let n=1;n<=5;n++){w.wave=n;w.waveId='wave_'+n;P.awardWaveVictory(w,['p_1'],config,active);}
 const p=byIdOf(w,'p_1');
 assert.ok(p.achievements.includes('five-waves'));assert.equal(p.feats.victories,5);assert.equal(p.feats.bestWave,6);
 assert.equal(p.achievements.includes('long-run-1'),false);
 w.wave=9;w.waveId='wave_9';P.awardWaveVictory(w,['p_1'],config,active);
 assert.equal(p.feats.bestWave,10);assert.ok(p.achievements.includes('long-run-1'));assert.equal(p.achievements.includes('long-run-2'),false);
});

test('achievements: clean-work needs wave 8 or later with no leaks and no admin resolution',()=>{
 const clean={transitionId:'t',sourceMapId:'m',destinationMapId:'m',killed:3,leaked:0,adminResolved:0,total:3,transferred:0,empty:false,pendingHDResolution:false};
 const early=world([hero('p_1')],'wave_7');early.wave=7;early.tdOutcome=clean;P.awardWaveVictory(early,['p_1'],config,active);
 assert.equal(byIdOf(early,'p_1').achievements.includes('clean-work'),false);
 const late=world([hero('p_1')],'wave_8');late.wave=8;late.tdOutcome=clean;P.awardWaveVictory(late,['p_1'],config,active);
 assert.ok(byIdOf(late,'p_1').achievements.includes('clean-work'));
 const leaky=world([hero('p_1')],'wave_8b');leaky.wave=8;leaky.tdOutcome={...clean,leaked:1};P.awardWaveVictory(leaky,['p_1'],config,active);
 assert.equal(byIdOf(leaky,'p_1').achievements.includes('clean-work'),false);
});

test('achievements: loner needs two squad heroes and the other one wounded; flawless needs 15 kills, no damage taken and combat',()=>{
 const pair=world([hero('p_1'),hero('p_2')],'wave_pair');byIdOf(pair,'p_2').lifeState='wounded';// frameWorld resets lifeState, so the wound is set after the world exists
 P.awardWaveVictory(pair,['p_1','p_2'],config,active);
 assert.ok(byIdOf(pair,'p_1').achievements.includes('loner'));assert.equal(byIdOf(pair,'p_2').achievements.includes('loner'),false);
 const solo=world([hero('p_1')],'wave_solo');P.awardWaveVictory(solo,['p_1'],config,active);
 assert.equal(byIdOf(solo,'p_1').achievements.includes('loner'),false);
 const contributions=(taken)=>({tdDamage:{},hdDamage:{},hdTaken:taken,hdHealing:{},hdCombat:true,hdKills:{p_1:15}});
 const clean=world([hero('p_1')],'wave_flawless');clean.waveContributions=contributions({});P.awardWaveVictory(clean,['p_1'],config,active);
 assert.ok(byIdOf(clean,'p_1').achievements.includes('flawless'));
 const hurt=world([hero('p_1')],'wave_hurt');hurt.waveContributions=contributions({p_1:5});P.awardWaveVictory(hurt,['p_1'],config,active);
 assert.equal(byIdOf(hurt,'p_1').achievements.includes('flawless'),false);
 const few=world([hero('p_1')],'wave_few');few.waveContributions={...contributions({}),hdKills:{p_1:14}};P.awardWaveVictory(few,['p_1'],config,active);
 assert.equal(byIdOf(few,'p_1').achievements.includes('flawless'),false);
});

test('achievements: enemy deaths record species only for active squad heroes; 15 kinds give naturalist-1; a boss gives kingslayer and its trophy',()=>{
 const w=world([hero('p_1'),hero('p_2',{manualPassive:true}),hero('p_3')]);byIdOf(w,'p_3').eligibleWaveId=null;// frameWorld sets eligibleWaveId for every player
 for(let n=1;n<=15;n++)A.awardEnemyDown(w,'kind-'+n,config,active);
 const p1=byIdOf(w,'p_1');
 assert.equal(p1.feats.species.length,15);assert.ok(p1.achievements.includes('naturalist-1'));assert.equal(p1.achievements.includes('naturalist-2'),false);
 assert.equal(byIdOf(w,'p_2').feats,undefined);assert.equal(byIdOf(w,'p_3').feats,undefined);
 A.awardEnemyDown(w,'boss-lich',config,active);
 assert.ok(p1.achievements.includes('kingslayer'));assert.ok(p1.achievements.includes('trophy-lich'));
 assert.equal(byIdOf(w,'p_2').achievements.length,0);
});

test('achievements: a revive counts for the medic (savior tiers) and for the revived hero (survivor after 10)',()=>{
 const w=world([hero('p_1'),hero('p_2')]);
 const medic=byIdOf(w,'p_1'),target=byIdOf(w,'p_2');
 for(let n=1;n<=4;n++)A.awardRevive(w,medic,target);
 assert.equal(medic.achievements.includes('savior-1'),false);
 A.awardRevive(w,medic,target);
 assert.ok(medic.achievements.includes('savior-1'));assert.ok(medic.achievements.includes('first-revive'));
 assert.equal(target.achievements.includes('first-revive'),false);
 assert.equal(target.achievements.includes('survivor'),false);
 for(let n=6;n<=10;n++)A.awardRevive(w,medic,target);
 assert.ok(target.achievements.includes('survivor'));assert.equal(target.feats.revived,10);assert.equal(medic.feats.revives,10);
});

test('achievements: 50 finished hero towers give builder-1 with its title; admin towers are not counted here',()=>{
 const p=hero('p_1'),w=world([p]);
 for(let n=1;n<=49;n++)A.awardTowerBuilt(w,p);
 assert.equal(p.achievements.includes('builder-1'),false);
 A.awardTowerBuilt(w,p);
 assert.ok(p.achievements.includes('builder-1'));assert.equal(p.feats.towers,50);
 assert.equal(S.achievementTier('builder-1').tier.title,'Строитель');
});

test('achievements: feats, title and achievements survive resetRunLevel; long-run-2 adds one talent point',()=>{
 const p=hero('p_1',{level:3,achievements:['first-wave','long-run-2'],feats:{victories:12,species:['kind-1']},title:'first-wave'});
 assert.equal(T.earnedTalentPoints(p),3);
 const before=structuredClone(p);
 resetRunLevel(p,config);
 assert.deepEqual(p.feats,before.feats);assert.equal(p.title,'first-wave');assert.deepEqual(p.achievements,before.achievements);
 assert.equal(T.earnedTalentPoints(p),1);
 const plain=hero('p_2',{level:3});assert.equal(T.earnedTalentPoints(plain),2);
});

test('achievements: world validation accepts feats and a title the hero has, and rejects a title without one or bad counters',()=>{
 const w=world([hero('p_1',{title:'first-wave',feats:{victories:3,revives:0,species:['runner']}})]);
 byIdOf(w,'p_1').achievements=['first-wave'];// frameWorld resets achievements, so the list is set after the world exists
 assert.doesNotThrow(()=>validateWorld(w,config));
 const noTitle=structuredClone(w);noTitle.players[0].achievements=[];assert.throws(()=>validateWorld(noTitle,config),/INVALID_WORLD/);
 const noTitleTier=structuredClone(w);noTitleTier.players[0].title='veteran-1';noTitleTier.players[0].achievements.push('veteran-1');assert.throws(()=>validateWorld(noTitleTier,config),/INVALID_WORLD/);
 const negative=structuredClone(w);negative.players[0].feats.victories=-1;assert.throws(()=>validateWorld(negative,config),/INVALID_WORLD/);
 const dup=structuredClone(w);dup.players[0].feats.species=['runner','runner'];assert.throws(()=>validateWorld(dup,config),/INVALID_WORLD/);
});
