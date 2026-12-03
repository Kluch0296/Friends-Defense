// Epic 9 ticket 4: construction and medicine mastery.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {moduleAt} from '../helpers.mjs';
const M=await moduleAt('src/domain/mastery.ts'),T=await moduleAt('src/domain/talents.ts'),Med=await moduleAt('src/domain/medical.ts');
const {loadGameConfig}=await moduleAt('src/domain/config.ts');
const {gameplayDomains}=await moduleAt('tests/foundation-exports.ts');
const {campMapFor}=await moduleAt('src/domain/map.ts');
const {frameWorld}=await moduleAt('tests/frame-world.mjs');
const {stepFiniteTasks}=await moduleAt('src/domain/tasks.ts');
const {resetRunLevel}=await moduleAt('src/domain/progression.ts');
const base=JSON.parse(readFileSync('config/game.json','utf8')),config=loadGameConfig(base);
const domains=gameplayDomains(),intents={custodyInserts:[]},STEP=config.clock.fixedStepMs;
const handlers={repair:(w,p,t)=>domains.task(w,p,t,intents,config),fortify:(w,p,t)=>domains.task(w,p,t,intents,config)};
const skills=(construction=0,medicine=0)=>({shooting:0,endurance:0,medicine,construction});
const hero=(id,cell,extra={})=>({id,name:id,level:1,xp:0,skills:skills(),hp:100,maxHp:100,role:'defense',resources:{coins:1000,ore:1000,medkits:1000},joined:true,deployed:true,manualPassive:false,lastEngagementWallMs:1000,position:{x:cell.x+.5,y:cell.y+.5},anchor:{...cell},defenseAnchor:{...cell},motionEpoch:0,task:null,unlocks:['pistol'],achievements:[],reviveCountThisWave:0,...extra});
function townWorld(players){
 const w=frameWorld({stateVersion:1,gameMs:0,lastObservedWallMs:1000,speed:1,testMode:true,runId:'run_mastery',waveId:'wave_mastery',phaseId:'phase_mastery',map:campMapFor('map_home_mastery',36,26),items:[],starterGrants:[],players},config);
 w.phase='hero-defense';w.phaseId='phase_mastery';w.phaseStartedGameMs=0;w.phaseDueGameMs=null;
 w.map=structuredClone(w.homeMap);w.map.kind='outpost';w.enemies=[];w.leaks=[];w.forts=[];w.counters={};w.gameMs=0;
 return w;
}
const MASTERY_IDS=['repairman','sturdy-masonry','thrifty-design','master-builder','steady-hand','second-chance','field-infirmary','medical-miracle'];

test('mastery: eight catalog entries at ranks 5/10/15/20, kind mastery, cost 0; config rejects malformed mastery',()=>{
 const entries=config.talents.catalog.filter(t=>t.kind==='mastery');
 assert.deepEqual(entries.map(t=>t.id),MASTERY_IDS);
 assert.deepEqual(entries.map(t=>[t.requires[0].skill,t.requires[0].rank]),[['construction',5],['construction',10],['construction',15],['construction',20],['medicine',5],['medicine',10],['medicine',15],['medicine',20]]);
 assert.ok(entries.every(t=>t.cost===0&&t.requires.length===1&&t.squadAura===null&&t.enabled));
 const broken=edit=>{const c=structuredClone(base);edit(c.talents.catalog.find(t=>t.id==='repairman'));return ()=>loadGameConfig(c);};
 assert.throws(broken(t=>{t.cost=1;}));
 assert.throws(broken(t=>{t.requires=[{kind:'level',level:2}];}));
 assert.throws(broken(t=>{t.squadAura='banner';}));
 const zero=structuredClone(base);zero.talents.catalog.find(t=>t.id==='scout').cost=0;assert.throws(()=>loadGameConfig(zero),'cost 0 is mastery-only');
 const ref=structuredClone(base);ref.talents.catalog.push({id:'needs-mastery',name:'X',branch:'engineering',cost:1,requires:[{kind:'talent',id:'repairman'}],effect:'x',squadAura:null,enabled:false});assert.throws(()=>loadGameConfig(ref),'a talent condition cannot name a mastery');
});

test('mastery: opens by rank, cannot be taken, does not touch points or respec, and survives a run defeat',()=>{
 const p=hero('p_1',{x:1,y:1},{level:3,skills:skills(10,4)});const w={phase:'preparation',wave:1,players:[p]};
 assert.equal(M.hasMastery(p,'repairman',config),true);assert.equal(M.hasMastery(p,'sturdy-masonry',config),true);assert.equal(M.hasMastery(p,'thrifty-design',config),false);assert.equal(M.hasMastery(p,'steady-hand',config),false);
 const take=T.takeTalent(w,p,'Ремонтник',config);assert.equal(take.ok,false);assert.equal(take.code,'MASTERY_AUTOMATIC');assert.equal(take.message,'«Ремонтник» — мастерство: открывается само на ранге 5 навыка «строительство», брать не нужно.');
 assert.equal(T.takeTalent(w,p,'steady-hand',config).code,'MASTERY_AUTOMATIC','a locked mastery is refused the same way');
 assert.deepEqual(T.talentsOf(p),[]);assert.equal(T.freeTalentPoints(p,config),2);
 const cards=T.talentCards(w,p,config),card=id=>cards.find(c=>c.id===id);
 assert.deepEqual(card('repairman'),{id:'repairman',taken:true,available:false,reason:null});
 assert.deepEqual(card('steady-hand'),{id:'steady-hand',taken:false,available:false,reason:'Нужен навык «медицина» 5 (сейчас 4).'});
 assert.equal(T.takeTalent(w,p,'scout',config).ok,true);
 assert.equal(T.respecTalents(w,p,config).ok,true);assert.equal(M.hasMastery(p,'sturdy-masonry',config),true,'respec leaves mastery alone');
 assert.equal(T.squadAuras({players:[p]},config).size,0);
 resetRunLevel(p,config);assert.equal(p.level,1);assert.equal(M.hasMastery(p,'sturdy-masonry',config),true,'ranks are legacy, so mastery survives a defeat');
});

test('Ремонтник and Крепкая кладка: rank 10 pays 1 coin per cycle and restores 51 instead of 38 HP in hero defense; rank 4 keeps 2 coins and 38',()=>{
 assert.equal(config.tasks.repairCost.coins,2);assert.equal(config.tasks.repairHp.battle,38);
 for(const [rank,coins,unit] of [[4,2,38],[5,1,38],[10,1,51]]){
  const w=townWorld([hero('p_a',{x:4,y:12},{skills:skills(rank,0)})]),p=w.players[0],wall=w.walls.find(s=>s.cell.y===11);
  wall.hp=wall.maxHp-200;p.position={x:wall.cell.x+.5,y:wall.cell.y+.5};
  const r=domains.player.repair(w,p,{type:'repair',target:wall.cell},'task_repair',intents,config);assert.equal(r.ok,true,r.message);
  assert.equal(p.task.escrow.coins,coins,'rank '+rank+' escrow');assert.equal(p.resources.coins,1000-coins);
  w.gameMs=p.task.dueGameMs;stepFiniteTasks(w,handlers,true);
  assert.equal(wall.hp,wall.maxHp-200+unit,'rank '+rank+' cycle HP');
 }
 const prep=hero('p_b',{x:1,y:1},{skills:skills(20,0)});
 assert.equal(M.repairHpFor('preparation',prep,config),config.tasks.repairHp.preparation,'preparation repair is unchanged');
 const poor=townWorld([hero('p_c',{x:4,y:12},{skills:skills(5,0),resources:{coins:1,ore:0,medkits:0}})]),q=poor.players[0],seg=poor.walls.find(s=>s.cell.y===11);
 seg.hp=1;q.position={x:seg.cell.x+.5,y:seg.cell.y+.5};
 assert.equal(domains.player.repair(poor,q,{type:'repair',target:seg.cell},'task_poor',intents,config).ok,true,'one coin is enough for a Ремонтник cycle');
});

test('Экономный проект: the owner\'s first upgrade of a tower is 25% cheaper at construction 15; later levels and other owners pay full price',()=>{
 const cost={coins:100,ore:30,medkits:0};
 const owner=hero('p_o',{x:1,y:1},{skills:skills(15,0)}),other=hero('p_x',{x:1,y:1},{skills:skills(15,0)}),low=hero('p_l',{x:1,y:1},{skills:skills(14,0)});
 assert.deepEqual(M.towerUpgradeCostFor(owner,{ownerId:'p_o',level:1},cost,config),{coins:75,ore:23,medkits:0});
 assert.deepEqual(M.towerUpgradeCostFor(owner,{ownerId:'p_o',level:2},cost,config),cost);
 assert.deepEqual(M.towerUpgradeCostFor(other,{ownerId:'p_o',level:1},cost,config),cost);
 assert.deepEqual(M.towerUpgradeCostFor(low,{ownerId:'p_l',level:1},cost,config),cost);
});

test('Мастер-строитель: a fort completed by a construction-20 hero gets +25% max HP; rank 19 builds the catalog HP',()=>{
 for(const [rank,factor] of [[19,1],[20,1.25]]){
  const w=townWorld([hero('p_a',{x:4,y:12},{skills:skills(rank,0)})]),p=w.players[0],def=config.catalogs.forts.find(f=>f.kind==='barricade');
  const task={id:'task_fort',kind:'fortify',targetCell:{x:6,y:12},targetId:null,startedGameMs:0,dueGameMs:0,mapId:w.map.id,phaseId:w.phaseId,escrow:{...def.cost},reservations:[],output:{resources:{coins:0,ore:0,medkits:0},xp:0,skillRanks:{}},fort:{kind:'barricade'}};
  domains.task(w,p,task,intents,config);
  const fort=w.forts.at(-1);assert.equal(fort.maxHp,Math.round(def.maxHp*factor),'rank '+rank);assert.equal(fort.hp,fort.maxHp);
 }
});

// Medicine reducers on a minimal HD world: Ally (rescuer) next to Hero (wounded).
function medWorld(medicine){
 const w=townWorld([hero('p_hero',{x:4,y:12},{maxHp:500,hp:0}),hero('p_ally',{x:5,y:12},{skills:skills(0,medicine),resources:{coins:0,ore:0,medkits:5}})]);
 const [h,a]=w.players;h.lifeState='wounded';h.bleedDueGameMs=45000;w.reservations=[];return {w,h,a};
}
function revive(w,h,a){
 const started=Med.startMedicalTask(w,a,'revive',h,'task_rev_'+w.gameMs,config);if(!started.ok)return started;
 const t=a.task;a.task=null;w.reservations=[];Med.completeMedicalTask(w,a,t,config);return {ok:true,task:t};
}

test('Полевой лазарет: a revive by medicine 15 restores 45% max HP, by medicine 14 the configured 30%',()=>{
 for(const [rank,hp] of [[14,Math.ceil(config.injury.restoredHpRatio*500)],[15,225]]){
  const {w,h,a}=medWorld(rank);assert.equal(revive(w,h,a).ok,true);assert.equal(h.lifeState,'alive');assert.equal(h.hp,hp,'rank '+rank);
 }
});

test('Второй шанс: a medicine-10 rescuer may revive the same hero a third time in a wave; medicine 9 stops at 2',()=>{
 for(const [rank,limit] of [[9,2],[10,3]]){
  const {w,h,a}=medWorld(rank);
  for(let i=0;i<limit;i++){assert.equal(revive(w,h,a).ok,true,'revive '+(i+1)+' at rank '+rank);h.lifeState='wounded';h.hp=0;}
  const capped=revive(w,h,a);assert.equal(capped.ok,false);assert.equal(capped.code,'REVIVE_LIMIT');assert.equal(h.reviveCountThisWave,limit);
 }
 const {w,h}=medWorld(0);h.reviveCountThisWave=2;assert.equal(Med.reviveWounded(w,h,config),false,'an admin revive keeps the base limit');
});

test('Чудо медицины: once per wave a medicine-20 revive keeps the medkit; the mark is the wave id in the saved record',()=>{
 const {w,h,a}=medWorld(20);
 assert.equal(revive(w,h,a).ok,true);assert.equal(a.resources.medkits,5,'the first revive of the wave is free');assert.equal(a.miracleWaveId,'wave_mastery');
 h.lifeState='wounded';h.hp=0;assert.equal(revive(w,h,a).ok,true);assert.equal(a.resources.medkits,4,'the second one spends a medkit');
 w.waveId='wave_next';h.lifeState='wounded';h.hp=0;h.reviveCountThisWave=0;assert.equal(revive(w,h,a).ok,true);assert.equal(a.resources.medkits,4,'a new wave grants the miracle again');
 const {w:w2,h:h2,a:a2}=medWorld(19);assert.equal(revive(w2,h2,a2).ok,true);assert.equal(a2.resources.medkits,4);assert.equal(a2.miracleWaveId,undefined);
});

test('Твёрдая рука holds only a revive channel of a medicine-5 rescuer',()=>{
 const rev={kind:'revive'},heal={kind:'heal'};
 assert.equal(M.steadyHandHolds(hero('p',{x:1,y:1},{skills:skills(0,5),task:rev}),config),true);
 assert.equal(M.steadyHandHolds(hero('p',{x:1,y:1},{skills:skills(0,4),task:rev}),config),false);
 assert.equal(M.steadyHandHolds(hero('p',{x:1,y:1},{skills:skills(0,20),task:heal}),config),false);
});
