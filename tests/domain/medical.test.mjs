import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {moduleAt} from '../helpers.mjs';

// Pure life, rescue and hospital reducers.
const M=await moduleAt('src/domain/medical.ts');
const {loadGameConfig}=await moduleAt('src/domain/config.ts');
const {validateWorld}=await moduleAt('src/domain/state.ts');
const {generateCamp,isWalkable}=await moduleAt('src/domain/map.ts');
const {cancelExclusiveTask,stepFiniteTasks}=await moduleAt('src/domain/tasks.ts');
const {frameWorld}=await moduleAt('tests/frame-world.mjs');
const raw=JSON.parse(readFileSync('config/game.json','utf8')),config=loadGameConfig(raw);
const intents=()=>({custodyInserts:[]});
let counter=0;const newId=prefix=>prefix+'_medtest_'+(++counter);
const handlers={revive:(w,p,t)=>M.completeMedicalTask(w,p,t,config),heal:(w,p,t)=>M.completeMedicalTask(w,p,t,config)};

function block(map){const ok=(x,y)=>isWalkable(map,{x,y});for(const {x,y} of map.walkable){let all=true;for(let dy=0;dy<2;dy++)for(let dx=0;dx<3;dx++)if(!ok(x+dx,y+dy))all=false;if(all)return {TL:{x,y},TM:{x:x+1,y},TR:{x:x+2,y},ML:{x,y:y+1},MM:{x:x+1,y:y+1},MR:{x:x+2,y:y+1}};}throw new Error('no 3x2 walkable block');}
const at=cell=>({x:cell.x+.5,y:cell.y+.5});
function hero(id,name,cell){return {id,name,level:1,xp:0,skills:{shooting:0,endurance:0,medicine:0},hp:100,maxHp:100,role:'defense',resources:{coins:160,ore:4,medkits:1},joined:true,deployed:cell!==null,manualPassive:false,lastEngagementWallMs:1000,position:cell?at(cell):null,anchor:cell?{...cell}:null,defenseAnchor:null,motionEpoch:0,task:null};}
function wound(p,due){p.lifeState='wounded';p.hp=0;p.bleedDueGameMs=due;p.task=null;}
// HD world on the run home map: A rescuer (ML), B wounded (MM), E second rescuer (MR), F ally (TL), C far away.
function hdWorld(){
 const map=generateCamp('map_medical_test',config),b=block(map),farCell=map.walkable.find(c=>Math.hypot(c.x-b.MM.x,c.y-b.MM.y)>=5);assert.ok(farCell);
 const w=frameWorld({stateVersion:1,gameMs:0,lastObservedWallMs:1000,speed:1,testMode:true,runId:'run_medical_test',waveId:'wave_medical_test',phaseId:'phase_medical_prep',map,items:[],starterGrants:[],players:[hero('p_a','Alpha',b.ML),hero('p_b','Bravo',b.MM),hero('p_c','Charlie',farCell),hero('p_e','Echo',b.MR),hero('p_f','Foxtrot',b.TL)]},config);
 w.phase='hero-defense';w.phaseId='phase_medical_hd';w.phaseStartedGameMs=0;w.phaseDueGameMs=null;
 for(const p of w.players)p.defenseAnchor=p.anchor?{...p.anchor}:null;
 w.items=[{id:'item_gun_a',ownerId:'p_a',catalogId:'pistol',condition:100,starter:false,location:{kind:'equipped',playerId:'p_a',slot:'weapon'}},{id:'item_gun_b',ownerId:'p_b',catalogId:'pistol',condition:100,starter:false,location:{kind:'equipped',playerId:'p_b',slot:'weapon'}},{id:'item_armor_b',ownerId:'p_b',catalogId:'armor',condition:90,starter:false,location:{kind:'inventory',playerId:'p_b'}}];
 wound(w.players[1],45000);validateWorld(w,config);return {w,b,farCell,A:w.players[0],B:w.players[1],C:w.players[2],E:w.players[3],F:w.players[4]};
}

test('5.1 config: repeat revive penalty key, revive duration formula and restored HP',()=>{
 assert.equal(config.injury.repeatReviveGameMs,2000);
 for(const bad of [2001,-50]){const c=structuredClone(raw);c.injury.repeatReviveGameMs=bad;assert.throws(()=>loadGameConfig(c),/INVALID_CONFIG/,String(bad));}
 const missing=structuredClone(raw);delete missing.injury.repeatReviveGameMs;assert.throws(()=>loadGameConfig(missing),/INVALID_CONFIG/);
 const {w,A,B}=hdWorld();
 assert.equal(M.reviveDurationGameMs(w,A,B,config),8000);
 A.role='medic';assert.equal(M.reviveDurationGameMs(w,A,B,config),5000);
 A.manualPassive=true;assert.equal(M.reviveDurationGameMs(w,A,B,config),8000,'a passive medic is forced to defense');A.manualPassive=false;
 A.role='defense';A.skills.medicine=5;assert.equal(M.reviveDurationGameMs(w,A,B,config),7500);
 A.role='medic';A.skills.medicine=20;assert.equal(M.reviveDurationGameMs(w,A,B,config),3000,'floor 3 s');
 B.reviveCountThisWave=1;assert.equal(M.reviveDurationGameMs(w,A,B,config),5000,'+2 s per earlier revive in the wave');
 assert.equal(M.restoredHp({maxHp:100},config),30);assert.equal(M.restoredHp({maxHp:105},config),32);assert.equal(M.restoredHp({maxHp:101},config),31);
});

test('5.1 target selection: reach, id/cell selectors, ambiguity and refusals mutate nothing',()=>{
 const {w,b,farCell,A,B,F}=hdWorld(),before=structuredClone(w);
 assert.equal(M.resolveMedicalTarget(w,A,'revive',undefined,config).target.id,'p_b');
 assert.equal(M.resolveMedicalTarget(w,A,'revive','p_b',config).target.id,'p_b');
 assert.equal(M.resolveMedicalTarget(w,A,'revive',{...b.MM},config).target.id,'p_b');
 assert.equal(M.resolveMedicalTarget(w,A,'revive','p_nobody',config).code,'NO_TARGET');
 assert.equal(M.resolveMedicalTarget(w,A,'revive',{...b.TR},config).code,'NO_TARGET');
 wound(F,45000);const both=M.resolveMedicalTarget(w,A,'revive',undefined,config);assert.equal(both.code,'AMBIGUOUS_TARGET');assert.deepEqual(both.targets.map(p=>p.id),['p_b','p_f']);
 assert.equal(M.resolveMedicalTarget(w,A,'revive','p_f',config).target.id,'p_f');
 B.position=at(farCell);F.lifeState='alive';F.hp=100;F.bleedDueGameMs=null;assert.equal(M.resolveMedicalTarget(w,A,'revive',undefined,config).code,'NOT_ADJACENT');
 B.lifeState='alive';B.hp=100;B.bleedDueGameMs=null;assert.equal(M.resolveMedicalTarget(w,A,'revive',undefined,config).code,'NO_TARGET');
 F.hp=40;assert.equal(M.resolveMedicalTarget(w,A,'heal',undefined,config).target.id,'p_f');
 assert.equal(M.resolveMedicalTarget(w,A,'heal',A.id,config).code,'NO_TARGET','ally orders cannot target their own hero');
 assert.deepEqual(w.players.map(p=>p.resources),before.players.map(p=>p.resources));assert.deepEqual(w.items,before.items);assert.deepEqual(w.reservations,[]);assert.equal(w.players.every(p=>p.task===null),true);
});

test('5.1 revive start escrows one medkit, allows one rescuer per target, enforces the cap and refunds once',()=>{
 const {w,A,B,E}=hdWorld();
 const started=M.startMedicalTask(w,A,'revive',B,'task_rescue_a',config);assert.equal(started.ok,true);assert.equal(started.already,false);
 assert.equal(A.resources.medkits,0);assert.equal(A.task.kind,'revive');assert.equal(A.task.targetId,'p_b');assert.equal(A.task.dueGameMs,8000);assert.deepEqual(A.task.escrow,{coins:0,ore:0,medkits:1});
 assert.deepEqual(w.reservations,[{id:'reserve_task_rescue_a',taskId:'task_rescue_a',playerId:'p_a',mapId:w.map.id,cell:null,targetId:'p_b'}]);validateWorld(w,config);
 const again=M.startMedicalTask(w,A,'revive',B,'task_rescue_again',config);assert.equal(again.ok,true);assert.equal(again.already,true);assert.equal(A.task.id,'task_rescue_a');assert.equal(A.resources.medkits,0);
 const second=M.startMedicalTask(w,E,'revive',B,'task_rescue_e',config);assert.equal(second.code,'OCCUPIED_CELL');assert.equal(E.resources.medkits,1);assert.equal(E.task,null);
 cancelExclusiveTask(w,A);assert.equal(A.resources.medkits,1);assert.equal(A.task,null);assert.deepEqual(w.reservations,[]);
 cancelExclusiveTask(w,A);assert.equal(A.resources.medkits,1,'the unused reserve returns exactly once');
 assert.equal(M.startMedicalTask(w,E,'revive',B,'task_rescue_e2',config).ok,true);cancelExclusiveTask(w,E);
 B.reviveCountThisWave=2;assert.equal(M.startMedicalTask(w,A,'revive',B,'task_capped',config).code,'REVIVE_LIMIT');assert.equal(A.resources.medkits,1);
 B.reviveCountThisWave=0;A.resources.medkits=0;assert.equal(M.startMedicalTask(w,A,'revive',B,'task_broke',config).code,'INSUFFICIENT_RESOURCES');assert.equal(A.task,null);assert.deepEqual(w.reservations,[]);
 A.resources.medkits=1;w.phase='preparation';assert.equal(M.medicalRefusal(w,A,'revive',B,config),'WRONG_PHASE');w.phase='hero-defense';
 A.lifeState='wounded';assert.equal(M.medicalRefusal(w,A,'revive',B,config),'NOT_ALIVE');
});

test('5.1 completed revive restores 30% HP, keeps every item, counts the wave revive and returns defense',()=>{
 const {w,A,B}=hdWorld();B.role='attack';const items=structuredClone(w.items);
 assert.equal(M.startMedicalTask(w,A,'revive',B,'task_full_revive',config).ok,true);
 w.gameMs=7950;assert.equal(stepFiniteTasks(w,handlers),false);assert.equal(B.lifeState,'wounded');
 w.gameMs=8000;assert.equal(stepFiniteTasks(w,handlers),true);
 assert.equal(B.lifeState,'alive');assert.equal(B.hp,30);assert.equal(B.bleedDueGameMs,null);assert.equal(B.reviveCountThisWave,1);assert.equal(B.role,'defense');
 assert.equal(A.resources.medkits,0,'the reserve is consumed by the completed revive');assert.equal(A.task,null);assert.deepEqual(w.reservations,[]);
 assert.deepEqual(w.items,items,'gear and inventory stay with the revived hero');assert.deepEqual(w.bags,[]);
 assert.equal(w.stats.revives,1);assert.ok(A.achievements.includes('first-revive'));// 9.5: the first-revive achievement event follows the revive event.
 assert.equal(w.events.at(-2).kind,'revive');assert.equal(w.events.at(-2).sourceId,A.id);assert.equal(w.events.at(-2).targetId,B.id);assert.equal(w.events.at(-1).kind,'achievement');validateWorld(w,config);
 wound(B,w.gameMs+45000);A.resources.medkits=1;assert.equal(M.startMedicalTask(w,A,'revive',B,'task_second_revive',config).ok,true);assert.equal(A.task.dueGameMs,w.gameMs+10000);
});

test('5.1 bleed-out at exactly 45 game seconds hospitalizes once and drops one owner bag at the death cell',()=>{
 const {w,b,A,B}=hdWorld(),aItems=structuredClone(w.items.filter(i=>i.ownerId==='p_a'));B.resources={coins:160,ore:4,medkits:2};const xp=B.xp,level=B.level;
 let io=intents();w.gameMs=44950;assert.equal(M.stepBleedOuts(w,config,io,newId),false);assert.equal(B.lifeState,'wounded');
 w.gameMs=45000;w.lastObservedWallMs=5000;assert.equal(M.stepBleedOuts(w,config,io,newId),true);
 assert.equal(B.lifeState,'hospitalized');assert.equal(B.hp,0);assert.equal(B.deployed,false);assert.equal(B.position,null);assert.equal(B.bleedDueGameMs,null);
 assert.equal(B.hospitalAdmissionWallMs,5000);assert.equal(B.hospitalUntilWallMs,5000+w.hospitalDurationWallMs);assert.equal(B.recoveryReady,false);
 assert.deepEqual(B.resources,{coins:160,ore:4,medkits:0},'coins and ore stay; medkits follow the consumable policy');assert.equal(B.xp,xp);assert.equal(B.level,level);
 assert.equal(w.bags.length,1);const bag=w.bags[0];assert.equal(bag.ownerId,'p_b');assert.equal(bag.ownerName,'Bravo');assert.deepEqual(bag.cell,b.MM);assert.equal(bag.battleId,w.phaseId);
 assert.deepEqual(w.items.filter(i=>i.ownerId==='p_b').map(i=>[i.id,i.location.kind,i.location.bagId]).sort(),[['item_armor_b','bag',bag.id],['item_gun_b','bag',bag.id]]);
 assert.deepEqual(io.custodyInserts.map(r=>[r.itemId,r.from.kind,r.to.kind,r.cause]).sort(),[['item_armor_b','inventory','bag','bleed-out-drop'],['item_gun_b','equipped','bag','bleed-out-drop']]);
 assert.deepEqual(w.items.filter(i=>i.ownerId==='p_a'),aItems);assert.deepEqual(w.events.slice(-2).map(e=>e.kind),['hospital','bag-drop']);validateWorld(w,config);
 assert.equal(M.stepBleedOuts(w,config,io,newId),false,'one admission per wound');assert.equal(w.bags.length,1);
 void A;
});

test('5.1 exact tie: bleed admission runs first, interrupts the due revive and refunds its reserve once',()=>{
 const {w,A,B}=hdWorld();w.gameMs=37000;assert.equal(M.startMedicalTask(w,A,'revive',B,'task_tied',config).ok,true);assert.equal(A.task.dueGameMs,45000);assert.equal(B.bleedDueGameMs,45000);
 w.gameMs=45000;const io=intents();assert.equal(M.stepBleedOuts(w,config,io,newId),true);assert.equal(stepFiniteTasks(w,handlers),true);
 assert.equal(B.lifeState,'hospitalized');assert.equal(A.task,null);assert.equal(A.resources.medkits,1);assert.deepEqual(w.reservations,[]);assert.equal(w.stats.revives,0);assert.equal(A.achievements.includes('first-revive'),false);validateWorld(w,config);
});

test('heal uses the medic rank, chains without cooldown and refunds on interruption',()=>{
 const {w,A,F}=hdWorld();F.maxHp=500;F.hp=50;
 assert.equal(M.startMedicalTask(w,A,'heal',F,'task_heal_0',config).code,'NOT_MEDIC');
 assert.equal(A.resources.medkits,1);
 A.role='medic';A.skills.medicine=1;A.cooldowns.heal=20000;
 assert.ok(M.startMedicalTask(w,A,'heal',F,'task_heal_1',config).ok);
 assert.equal(A.task.dueGameMs,5000);assert.equal(A.resources.medkits,0);
 w.gameMs=4950;assert.equal(stepFiniteTasks(w,handlers),false);assert.equal(F.hp,50);
 w.gameMs=5000;assert.equal(stepFiniteTasks(w,handlers),true);
 assert.equal(F.hp,207.5);assert.equal(w.stats.healing,157.5);assert.equal(w.waveContributions.hdHealing[A.id],157.5,'completed HP restoration is attributed to the healer');assert.equal(w.waveContributions.hdCombat,false,'healing alone does not create HD combat pages');
 A.resources.medkits=2;F.hp=495;
 assert.ok(M.startMedicalTask(w,A,'heal',F,'task_heal_2',config).ok);
 w.gameMs=10000;stepFiniteTasks(w,handlers);
 assert.equal(F.hp,500);assert.equal(w.stats.healing,162.5);assert.equal(A.resources.medkits,1);
 assert.equal(M.startMedicalTask(w,A,'heal',F,'task_heal_3',config).code,'FULL_HEALTH');
 F.hp=50;assert.ok(M.startMedicalTask(w,A,'heal',F,'task_heal_4',config).ok);
 wound(F,w.gameMs+45000);assert.equal(stepFiniteTasks(w,handlers),true);
 assert.equal(A.task,null);assert.equal(A.resources.medkits,1);
 validateWorld(w,config);
});

test('5.1 discharge waits for Preparation, deploys at camp with full HP and grants one zero-value starter only without a usable weapon',()=>{
 const make=()=>{const {w,B}=hdWorld();w.lastObservedWallMs=700000;w.gameMs=45000;assert.equal(M.stepBleedOuts(w,config,intents(),newId),true);B.recoveryReady=true;B.hospitalUntilWallMs=B.hospitalAdmissionWallMs;validateWorld(w,config);return {w,B};};
 const hd=make();assert.equal(M.dischargeReadyPatients(hd.w,config,intents(),newId),false,'recovery in HD never returns into the excluded battle');assert.equal(hd.B.lifeState,'hospitalized');
 const {w,B}=make();w.bags=[];for(const i of w.items)if(i.location.kind==='bag')i.location={kind:'lost',eventId:'wave-end-test'};
 w.phase='preparation';w.phaseId='phase_medical_next_prep';w.waveId='wave_medical_next';w.phaseStartedGameMs=w.gameMs;w.phaseDueGameMs=w.gameMs+180000;for(const p of w.players){p.task=null;if(p.deployed)p.eligibleWaveId=w.waveId;}w.reservations=[];validateWorld(w,config);
 const io=intents();assert.equal(M.dischargeReadyPatients(w,config,io,newId),true);
 const entry=w.map.entryCells[0];assert.equal(B.lifeState,'alive');assert.equal(B.hp,B.maxHp);assert.equal(B.deployed,true);assert.deepEqual(B.position,at(entry));assert.equal(B.eligibleWaveId,w.waveId);assert.equal(B.recoveryReady,false);assert.equal(B.hospitalUntilWallMs,null);assert.equal(B.reviveCountThisWave,0);
 const starters=w.items.filter(i=>i.ownerId==='p_b'&&i.starter);assert.equal(starters.length,1);assert.deepEqual(starters[0].location,{kind:'equipped',playerId:'p_b',slot:'weapon'});assert.equal(w.starterGrants.length,1);assert.deepEqual([w.starterGrants[0].playerId,w.starterGrants[0].itemId],['p_b',starters[0].id]);validateWorld(w,config);
 assert.equal(M.dischargeReadyPatients(w,config,io,newId),false);assert.equal(w.items.filter(i=>i.starter).length,1);
 const kept=make();kept.w.bags=[];for(const i of kept.w.items)if(i.location.kind==='bag')i.location={kind:'inventory',playerId:i.ownerId};kept.w.phase='preparation';kept.w.waveId='wave_medical_kept';kept.w.phaseId='phase_medical_kept';kept.w.phaseDueGameMs=kept.w.gameMs+1000;for(const p of kept.w.players){p.task=null;if(p.deployed)p.eligibleWaveId=kept.w.waveId;}kept.w.reservations=[];
 const keptIo=intents();assert.equal(M.dischargeReadyPatients(kept.w,config,keptIo,newId),true);assert.equal(kept.w.items.filter(i=>i.starter).length,0,'an owned usable weapon prevents a duplicate starter');assert.equal(kept.w.starterGrants.length,0);
 const waiting=make();waiting.B.recoveryReady=false;waiting.B.hospitalUntilWallMs=waiting.w.lastObservedWallMs+1;waiting.w.bags=[];for(const i of waiting.w.items)if(i.location.kind==='bag')i.location={kind:'lost',eventId:'wave-end-test'};waiting.w.phase='preparation';waiting.w.waveId='wave_medical_wait';waiting.w.phaseId='phase_medical_wait';for(const p of waiting.w.players){p.task=null;if(p.deployed)p.eligibleWaveId=waiting.w.waveId;}waiting.w.reservations=[];
 assert.equal(M.dischargeReadyPatients(waiting.w,config,intents(),newId),false);assert.equal(waiting.B.lifeState,'hospitalized');
});

test('5.1 medic role selects treatable patients and automation uses the same start reducer',()=>{
 const {w,A,B,F}=hdWorld();A.role='medic';
 assert.equal(M.medicalPatient(w,A,config).id,'p_b');assert.equal(M.stepMedicAutomation(w,config),true);assert.equal(A.task.kind,'revive');assert.ok(A.task.id.startsWith('medic_p_a_'));assert.equal(A.task.dueGameMs,5000);assert.equal(A.resources.medkits,0);
 assert.equal(M.stepMedicAutomation(w,config),false,'an ongoing channel is not restarted');
 cancelExclusiveTask(w,A);A.resources.medkits=0;assert.equal(M.medicalPatient(w,A,config),null,'no medkit: the medic returns to its weapon');assert.equal(M.stepMedicAutomation(w,config),false);
 A.resources.medkits=1;B.reviveCountThisWave=2;F.hp=50;assert.equal(M.medicalPatient(w,A,config).id,'p_f','a capped wounded is skipped for a low-HP ally');assert.equal(M.stepMedicAutomation(w,config),true);assert.equal(A.task.kind,'heal');assert.equal(A.task.targetId,'p_f');
 cancelExclusiveTask(w,A);A.manualPassive=true;assert.equal(M.stepMedicAutomation(w,config),false,'a passive medic is forced to defense');validateWorld(w,config);
});

test('operator revive retains a null source while identifying the actual patient',()=>{const {w,B}=hdWorld();assert.equal(M.reviveWounded(w,B,config),true);const event=w.events.at(-1);assert.equal(event.kind,'revive');assert.equal(event.sourceId,null);assert.equal(event.targetId,B.id);});
