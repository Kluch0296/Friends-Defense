import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import {moduleAt} from '../helpers.mjs';
// Playtest hotfix (no ticket): a medic can heal in every phase, not only in hero defense; a revive stays HD-only (wounds exist only there).
const M=await moduleAt('src/domain/medical.ts');
const {loadGameConfig}=await moduleAt('src/domain/config.ts');
const {generateCamp,isWalkable}=await moduleAt('src/domain/map.ts');
const {stepFiniteTasks}=await moduleAt('src/domain/tasks.ts');
const {advanceGameplayPhase,gameplayDomains}=await moduleAt('src/application/gameplay.ts');
const {frameWorld}=await moduleAt('tests/frame-world.mjs');
const raw=JSON.parse(readFileSync('config/game.json','utf8')),config=loadGameConfig(raw);
const ALL=['preparation','td-build','td-assault','hero-defense'];
const at=cell=>({x:cell.x+.5,y:cell.y+.5});
function hero(id,cell){return {id,name:id,level:1,xp:0,skills:{shooting:0,endurance:0,medicine:0},hp:100,maxHp:100,role:'defense',resources:{coins:0,ore:0,medkits:2},joined:true,deployed:true,manualPassive:false,lastEngagementWallMs:1000,position:at(cell),anchor:{...cell},defenseAnchor:{...cell},motionEpoch:0,task:null};}
function campWorld(){
 const map=generateCamp('map_heal_hotfix',config),a=map.walkable.find(c=>isWalkable(map,{x:c.x+1,y:c.y}));assert.ok(a);
 const w=frameWorld({stateVersion:1,gameMs:0,lastObservedWallMs:1000,speed:1,testMode:true,runId:'run_heal_hotfix',waveId:'wave_heal_hotfix',phaseId:'phase_heal_prep',map,items:[],starterGrants:[],players:[hero('p_m',a),hero('p_x',{x:a.x+1,y:a.y})]},config);
 const [medic,ally]=w.players;medic.role='medic';ally.hp=40;return {w,medic,ally};
}

test('hotfix: the heal action is declared for every phase, even from a config that still says hero-defense only; revive stays HD-only',()=>{
 const heal=config.catalogs.actions.find(a=>a.commandType==='heal'),revive=config.catalogs.actions.find(a=>a.commandType==='revive');
 assert.deepEqual(heal.phases,ALL);assert.deepEqual(revive.phases,['hero-defense']);
 const old=structuredClone(raw);old.catalogs.actions.find(a=>a.commandType==='heal').phases=['hero-defense'];
 assert.deepEqual(loadGameConfig(old).catalogs.actions.find(a=>a.commandType==='heal').phases,ALL);
});

test('hotfix: a medic heals an adjacent ally in preparation, both by command and by automation',()=>{
 for(const phase of ['preparation','hero-defense']){
  const {w,medic,ally}=campWorld();w.phase=phase;ally.maxHp=500;
  assert.equal(M.medicalRefusal(w,medic,'heal',ally,config),null,phase);
  assert.equal(M.stepMedicAutomation(w,config),true,phase);assert.equal(medic.task?.kind,'heal');assert.equal(medic.resources.medkits,1);
  w.gameMs=medic.task.dueGameMs;stepFiniteTasks(w,{heal:(w,p,t)=>M.completeMedicalTask(w,p,t,config)});
  assert.equal(ally.hp,40+config.tasks.healHp,phase);assert.equal(medic.task,null);
 }
});

test('hotfix: outside hero defense a revive is still refused with WRONG_PHASE and a non-medic still cannot heal',()=>{
 const {w,medic,ally}=campWorld();
 ally.lifeState='wounded';ally.hp=0;ally.bleedDueGameMs=45000;
 assert.equal(M.medicalRefusal(w,medic,'revive',ally,config),'WRONG_PHASE');
 ally.lifeState='alive';ally.hp=40;ally.bleedDueGameMs=null;medic.role='defense';
 assert.equal(M.medicalRefusal(w,medic,'heal',ally,config),'NOT_MEDIC');
});

test('an ally healing the patient to full HP immediately stops and refunds an ongoing repeat self-heal',()=>{
 for(const hp of [10,490]){
  const {w,medic,ally}=campWorld();
  w.phase='hero-defense';ally.selfHealOrder=true;ally.maxHp=500;ally.hp=hp;
  const external=M.startMedicalTask(w,medic,'heal',ally,'ally-heal',config);
  assert.ok(external.ok);
  w.gameMs=50;
  assert.ok(M.startMedicalTask(w,ally,'heal',ally,'self-heal',config).ok);
  w.gameMs=external.task.dueGameMs;
  stepFiniteTasks(w,{heal:(w,p,t)=>M.completeMedicalTask(w,p,t,config)});
  const full=hp===490;
  assert.equal(ally.selfHealOrder,full?undefined:true);
  assert.equal(ally.task?.id,full?undefined:'self-heal');
  assert.equal(ally.resources.medkits,full?2:1);
 }
});

test('medkits credit double application work at ×1 and ×4, and no work when a heal is wasted',()=>{
 for(const boosted of [false,true]){
  const {w,medic,ally}=campWorld();
  w.phase='hero-defense';
  medic.speedup={eligible:boosted,contributed:false,day:0,usedMs:0};
  const before=M.startMedicalTask(w,medic,'heal',medic,'full-self',config);
  assert.equal(before.code,'FULL_HEALTH');
  assert.equal(medic.skillWork,undefined);
  medic.hp=40;
  const finish=()=>{
   w.gameMs=medic.task.dueGameMs;
   stepFiniteTasks(w,{heal:(w,p,t)=>M.completeMedicalTask(w,p,t,config),revive:(w,p,t)=>M.completeMedicalTask(w,p,t,config)});
  };
  const work=boosted?40000:10000;
  assert.ok(M.startMedicalTask(w,medic,'heal',medic,'self',config).ok);
  assert.equal(medic.skillWork,undefined);
  finish();
  assert.equal(medic.skillWork.medicine,work);
  assert.ok(M.startMedicalTask(w,medic,'heal',ally,'ally',config).ok);
  finish();
  assert.equal(medic.skillWork.medicine,2*work);
  assert.equal(medic.skills.medicine,0);
  assert.equal(medic.speedup.usedMs,boosted?10000:0);
  assert.equal(ally.skillWork,undefined);
  medic.resources.medkits=1;ally.hp=40;
  assert.ok(M.startMedicalTask(w,medic,'heal',ally,'ineffective',config).ok);
  ally.hp=ally.maxHp;
  finish();
  assert.equal(medic.skillWork.medicine,2*work);
  assert.equal(medic.resources.medkits,1);
 }
});

test('a saved three-second heal adopts the five-second duration and earns the new work',()=>{
 const {w,medic,ally}=campWorld();
 const started=M.startMedicalTask(w,medic,'heal',ally,'legacy-heal',config);
 assert.ok(started.ok);
 medic.task.dueGameMs=3000;
 w.gameMs=2500;
 assert.equal(gameplayDomains().initialize(w,{custodyInserts:[]},config),true);
 assert.equal(medic.task.id,'legacy-heal');assert.equal(medic.task.dueGameMs,5000);
 assert.equal(medic.resources.medkits,1);
 const handlers={heal:(w,p,t)=>M.completeMedicalTask(w,p,t,config)};
 w.gameMs=3000;assert.equal(stepFiniteTasks(w,handlers),false);
 w.gameMs=5000;assert.equal(stepFiniteTasks(w,handlers),true);
 assert.equal(medic.skillWork.medicine,40000);
 assert.equal(medic.speedup.usedMs,5000);
});

test('a healing order continues from TD build into assault on the same map',()=>{
 const {w,medic,ally}=campWorld();
 w.phaseDueGameMs=w.gameMs;
 assert.ok(advanceGameplayPhase(w,config));
 assert.equal(w.phase,'td-build');
 medic.position={...ally.position};medic.anchor={...ally.anchor};
 ally.hp=ally.maxHp-2*config.tasks.healHp;
 const domains=gameplayDomains(),intents={custodyInserts:[]};
 assert.equal(domains.player.heal(w,medic,{type:'heal',selector:ally.id},'task_heal_td',intents,config).code,'TASK_STARTED');

 w.gameMs+=config.clock.fixedStepMs;
 w.phaseDueGameMs=w.gameMs;
 assert.ok(advanceGameplayPhase(w,config));
 assert.equal(w.phase,'td-assault');
 domains.campWork(w,config);
 assert.equal(medic.task.id,'task_heal_td');
 assert.equal(medic.medicalOrder.phaseId,w.phaseId);

 const finish=()=>{w.gameMs=medic.task.dueGameMs;stepFiniteTasks(w,{heal:(w,p,t)=>M.completeMedicalTask(w,p,t,config)});};
 finish();
 assert.equal(ally.hp,ally.maxHp-config.tasks.healHp);
 domains.campWork(w,config);
 assert.equal(medic.task?.kind,'heal');
 finish();
 assert.equal(ally.hp,ally.maxHp);
 assert.equal(medic.medicalOrder,undefined);
});
