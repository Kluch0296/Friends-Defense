import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import {join} from 'node:path';import {moduleAt,fixture,commitWorld as commitWorldBatch} from '../helpers.mjs';
const {SQLiteStore}=await moduleAt('src/infrastructure/sqlite-store.ts'),{createEngine,gameplayDomains}=await moduleAt('tests/foundation-exports.ts'),{loadGameConfig}=await moduleAt('src/domain/config.ts'),{parseRussianCommand}=await moduleAt('src/adapters/command-parser.ts');
const config=loadGameConfig(JSON.parse(readFileSync('config/game.json','utf8')));
async function camp({config:cfg=config,domains=gameplayDomains()}={}){
 const file=join(fixture(),'world.sqlite');let wall=1000000,mono=0,store=new SQLiteStore(file);const clock={wallNow:()=>wall,monotonicNow:()=>mono};
 let engine=await createEngine({store,config:cfg,clock,testMode:true,domains});
 const send=(c,id,actor='a')=>{wall+=300;return engine.dispatch({kind:'simulator',actorId:'sim:'+actor,commandId:'sim:'+id,receivedWallMs:wall},c);};
 const say=(text,id,actor='a')=>{const {width,height}=engine.publicSnapshot().map;const c=parseRussianCommand(text,width,height);assert.equal('code' in c&&!('type' in c),false,text);return send(c,id,actor);};
 const admin=(operation,id)=>{
  const {map,phaseId}=world();
  return engine.dispatch({kind:'admin',actorId:'admin',commandId:'admin:'+id,receivedWallMs:wall,expected:{mapId:map.id,phaseId}},operation);
 };
 const tick=async(k=1)=>{for(let i=0;i<k;i++){mono+=50;wall+=50;await engine.advance(wall,mono);}};
 const me=()=>engine.publicSnapshot().players[0];
 const world=()=>store.load().checkpoint.world;
 const reopen=async()=>{await engine.close();store=new SQLiteStore(file);engine=await createEngine({store,config:cfg,clock,testMode:true,domains});};
 const untilArrived=async()=>{for(let i=0;;i++){assert.ok(i<1000,'arrival not reached');const t=me().task;if(t&&t.dueGameMs!==null)return;await tick();}};
 return {file,send,say,admin,tick,me,world,reopen,untilArrived,get engine(){return engine;},get store(){return store;}};
}
const start=async f=>{assert.equal((await f.say('!старт','join')).ok,true);assert.equal((await f.admin({type:'admin-time',speed:5},'speed')).ok,true);};
test('camp dismantling routes, survives restart and refunds half the paid price only after construction work',async t=>{
 const raw=JSON.parse(readFileSync('config/game.json','utf8'));raw.construction.fortGameMs=1000;
 const cfg=loadGameConfig(raw),f=await camp({config:cfg});t.after(()=>f.engine.close());
 const {fortPlacementError}=await moduleAt('src/domain/home-defense.ts');
 const {findHeroPath}=await moduleAt('src/domain/hero-path.ts');
 await start(f);
 assert.equal((await f.send({type:'join'},'join-guest','b')).ok,true);
 const playerId=f.me().id;
 assert.equal((await f.admin({type:'admin-player-stats',playerId,patch:{construction:10}},'rank')).ok,true);
 assert.equal((await f.admin({type:'admin-player-resources',playerId,delta:{coins:200,ore:20}},'materials')).ok,true);
 const w=f.world(),entry=w.map.entryCells[0],before=f.me().resources;
 const cell=w.map.walkable.find(c=>Math.abs(c.x-entry.x)+Math.abs(c.y-entry.y)>5&&!fortPlacementError(w,c)&&findHeroPath(w,w.map,entry,c));
 assert.ok(cell);
 const runTask=async()=>{
  for(let i=0;f.me().task;i++){assert.ok(i<300,'work should finish');await f.tick();}
 };
 assert.equal((await f.send({type:'build-fort',kind:'barricade',cell},'build')).ok,true);
 await runTask();
 const fort=f.world().forts[0],paid={coins:45,ore:2,medkits:0};
 assert.deepEqual(fort.buildCost,paid);
 const spent=f.me().resources,buildWork=f.world().players[0].skillWork.construction;
 assert.equal(spent.coins,before.coins-paid.coins);
 assert.ok(buildWork>0);
 const command={type:'dismantle-fort',cell,fortId:fort.id};
 const legacy=structuredClone(f.world()),legacyHero=legacy.players[0];
 delete legacy.forts[0].buildCost;
 const legacyDecision=gameplayDomains().player['dismantle-fort'](legacy,legacyHero,command,'task_legacy',{},cfg);
 assert.equal(legacyDecision.ok,true);
 assert.deepEqual(legacyHero.task.output.resources,{coins:25,ore:1,medkits:0});
 assert.equal((await f.send(command,'foreign','b')).code,'INVALID_TARGET');
 assert.equal((await f.send({...command,cell:entry},'wrong-cell')).code,'INVALID_TARGET');
 assert.equal((await f.send({type:'move',cell:entry},'walk-away')).ok,true);
 await runTask();
 const routed=await f.send(command,'dismantle-cancel');
 assert.equal(routed.code,'TASK_ROUTED');
 await f.reopen();
 assert.equal(f.world().players[0].task.work.targetId,fort.id);
 assert.equal(f.me().task.targetId,fort.id);
 assert.equal((await f.send(command,'double-click')).code,'TASK_ALREADY_STARTED');
 assert.equal((await f.send({type:'cancel'},'cancel-dismantle')).ok,true);
 assert.deepEqual(f.me().resources,spent);
 assert.equal(f.world().forts[0].id,fort.id);
 assert.equal(f.world().players[0].skillWork.construction,buildWork);
 assert.equal((await f.send(command,'dismantle-work')).ok,true);
 for(let i=0;f.me().task?.kind!=='dismantle';i++){assert.ok(i<300,'dismantling should begin');await f.tick();}
 assert.equal((await f.send({type:'cancel'},'cancel-work')).ok,true);
 assert.deepEqual(f.me().resources,spent);
 assert.equal(f.world().forts[0].id,fort.id);
 const workAfterCancel=f.world().players[0].skillWork.construction;
 assert.equal((await f.send(command,'dismantle-finish')).ok,true);
 await runTask();
 assert.equal(f.world().forts.length,0);
 assert.equal(f.world().players[0].skillWork.construction,workAfterCancel+buildWork);
 assert.deepEqual(f.me().resources,{coins:spent.coins+22,ore:spent.ore+1,medkits:spent.medkits});
 assert.equal((await f.send(command,'stale-fort')).code,'INVALID_TARGET');
 assert.equal((await f.admin({type:'admin-fort-create',kind:'sentry',cell,ownerId:playerId},'free-fort')).ok,true);
 const free={...command,fortId:f.world().forts[0].id},beforeFree=f.me().resources;
 assert.equal((await f.send(free,'dismantle-free')).ok,true);
 await runTask();
 assert.equal(f.world().forts.length,0);
 assert.deepEqual(f.me().resources,beforeFree);
 assert.equal((await f.admin({type:'admin-phase',action:'td'},'to-td')).ok,true);
 assert.equal((await f.send(command,'wrong-phase')).code,'WRONG_PHASE');
});

const {planStationTask,recoverCampOrders,stepCampWork,STATION_FOR}=await moduleAt('src/domain/camp.ts');
const {settleRunOutcome}=await moduleAt('src/domain/run-outcome.ts');
const {validateWorld}=await moduleAt('src/domain/state.ts');
let taskSequence=0;
const newId=(prefix='task_')=>prefix+(++taskSequence);
function work(w,ms){
 for(let t=0;t<ms;t+=50){w.gameMs+=50;stepCampWork(w,config,newId);}
}
function atStation(w,order){
 const p=w.players[0],kind=order.type==='mine'?'ore':STATION_FOR[order.skill];
 const cell=w.map.stations.find(station=>station.kind===kind).cell;
 p.position={x:cell.x+.5,y:cell.y+.5};
 const plan=planStationTask(w,p,order,newId(),config);
 assert.ok(plan.ok&&!plan.travel);
 p.campOrder=order;p.task=plan.task;
 return p;
}

test('free training uses cumulative thresholds and awards skill effects on completed ranks',async()=>{
 const f=await camp();
 try{
  await start(f);
  const w=structuredClone(f.world()),p=atStation(w,{type:'train',skill:'endurance'});
  w.phaseDueGameMs=1000000;
  const wallet=structuredClone(p.resources),hp=p.maxHp;
  assert.deepEqual(p.task.escrow,{coins:0,ore:0,medkits:0});
  work(w,39950);assert.equal(p.skills.endurance,0);assert.equal(p.xp,0);assert.equal(p.maxHp,hp);
  work(w,50);assert.equal(p.skills.endurance,1);assert.equal(p.xp,20);assert.equal(p.maxHp,hp+config.progression.hpPerEndurance);
  work(w,20000);assert.equal(p.skills.endurance,2);
  work(w,30000);assert.equal(p.skills.endurance,3);
  work(w,45000);assert.equal(p.skills.endurance,4);
  work(w,548400);assert.equal(p.skills.endurance,7);work(w,50);assert.equal(p.skills.endurance,8);
  assert.deepEqual(p.resources,wallet);validateWorld(w,config);
 }finally{await f.engine.close();}
});

test('a medkit reaching the rank cap clears training without spending another boosted tick',async()=>{
 const {rankWork}=await moduleAt('src/domain/progression.ts');
 const {completeMedicalTask}=await moduleAt('src/domain/medical.ts');
 const f=await camp();
 try{
  await start(f);
  for(const scenario of ['training','walking to training','unrelated move','remembered order']){
   const w=structuredClone(f.world()),order={type:'train',skill:'medicine'};
   const p=scenario==='training'?atStation(w,order):w.players[0];
   p.campOrder=order;
   if(scenario==='walking to training'||scenario==='unrelated move'){
    const plan=planStationTask(w,p,order,newId(),config);
    assert.ok(plan.ok&&plan.travel);
    p.task=plan.task;
    if(scenario==='unrelated move')delete p.task.then;
   }
   const cap=config.progression.rankCap;
   p.skills.medicine=cap-1;
   p.skillWork={medicine:rankWork('medicine',cap-1,config)-1};
   p.hp-=20;
   const selfHeal={kind:'heal',targetId:p.id,startedGameMs:w.gameMs,dueGameMs:w.gameMs+config.tasks.healGameMs,escrow:{coins:0,ore:0,medkits:1}};
   assert.equal(completeMedicalTask(w,p,selfHeal,config),true);
   assert.equal(p.skills.medicine,cap);
   const used=p.speedup.usedMs,task=p.task;
   work(w,50);
   assert.equal(p.speedup.usedMs,used,scenario);
   assert.equal(p.campOrder,undefined,scenario);
   assert.equal(p.task,scenario==='unrelated move'?task:null,scenario);
  }
 }finally{await f.engine.close();}
});

test('passive training reaches rank 3 in six minutes and mining carries mixed-speed work',async()=>{
 const f=await camp();
 try{
  await start(f);
  const w=structuredClone(f.world()),p=atStation(w,{type:'train',skill:'shooting'});
  p.manualPassive=true;work(w,359950);assert.equal(p.skills.shooting,2);
  work(w,50);assert.equal(p.skills.shooting,3);
  atStation(w,{type:'mine'});
  const coins=p.resources.coins,ore=p.resources.ore;
  work(w,30000);assert.equal(p.resources.coins,coins);
  p.manualPassive=false;work(w,7450);assert.equal(p.resources.coins,coins);
  work(w,50);assert.equal(p.resources.coins,coins+15);assert.equal(p.resources.ore,ore+3);
  p.manualPassive=true;work(w,60000);assert.equal(p.resources.coins,coins+30);
 }finally{await f.engine.close();}
});

test('camp orders and progress survive victory and defeat and route to the next camp',async()=>{
 const f=await camp();
 try{
  await start(f);
  for(const defeat of [false,true]){
   const w=structuredClone(f.world()),p=atStation(w,{type:'train',skill:'shooting'});
   p.manualPassive=true;work(w,40000);assert.equal(p.skillWork.shooting,40000);
   w.phase='hero-defense';w.phaseDueGameMs=null;if(defeat)w.core.hp=0;
   assert.equal(settleRunOutcome(w,config,[],newId),true);
   assert.equal(w.recentWaves.at(-1).outcome,defeat?'defeat':'victory');
   assert.equal(p.task,null);assert.equal(p.campOrder.skill,'shooting');
   w.gameMs+=50;assert.equal(stepCampWork(w,config,newId),true);assert.equal(p.task.kind,'move');
   assert.equal(p.task.then.kind,'train');assert.equal(p.skillWork.shooting,40000);validateWorld(w,config);
  }
 }finally{await f.engine.close();}
});

for(const [command,order,progress] of [
 ['!тир',{type:'train',skill:'shooting'},p=>p.skillWork.shooting],
 ['!руда',{type:'mine'},p=>p.miningWork],
]){
 test(`${order.type} order resumes after TD, hero defense and a checkpoint reload`,async()=>{
  const f=await camp();
  const player=()=>f.world().players[0];
  const phase=async(action,id)=>assert.equal((await f.admin({type:'admin-phase',action},id)).ok,true);
  try{
   await start(f);
   assert.equal((await f.say(command,'cycle-order')).ok,true);
   await f.untilArrived();await f.tick(20);
   await phase('td','cycle-td');
   const work=progress(player());
   assert.ok(work>0);
   assert.equal(f.world().phase,'td-build');assert.equal(f.me().task,null);
   assert.deepEqual(player().campOrder,order);

   assert.equal((await f.say('!атака','cycle-attack')).ok,true);
   assert.deepEqual(player().campOrder,order);
   const playerId=player().id,cell=f.world().map.entryCells[0];
   assert.equal((await f.admin({type:'admin-player-teleport',playerId,cell},'cycle-teleport')).ok,true);
   assert.deepEqual(player().campOrder,order);
   assert.equal((await f.admin({type:'admin-player-role',playerId,role:'medic'},'cycle-role')).ok,true);
   assert.deepEqual(player().campOrder,order);
   await f.reopen();
   assert.equal(f.world().phase,'td-build');assert.equal(f.me().task,null);
   assert.deepEqual(player().campOrder,order);

   await phase('hero','cycle-hero');
   assert.equal(f.world().phase,'hero-defense');
   assert.equal((await f.say('!оборона','cycle-defense')).ok,true);
   assert.deepEqual(player().campOrder,order);
   assert.equal(progress(player()),work);

   await phase('preparation','cycle-prep');
   assert.equal(f.world().phase,'preparation');
   await f.tick(2);
   const route=player().task;
   assert.equal(route.kind,'move');assert.equal(route.then.kind,order.type);
   assert.equal(route.then.phaseId,f.world().phaseId);
   assert.equal(progress(player()),work);
   await f.untilArrived();await f.tick(5);
   assert.ok(progress(player())>work);
  }finally{await f.engine.close();}
 });
}

test('an old camp order keeps its elapsed work and refunds the legacy price once',async()=>{
 const f=await camp();
 try{
  await start(f);
  const w=structuredClone(f.world()),p=atStation(w,{type:'train',skill:'shooting'});
  delete p.campOrder;p.task.escrow.coins=10;p.resources.coins-=10;w.gameMs+=5000;
  assert.equal(recoverCampOrders(w),true);assert.equal(recoverCampOrders(w),false);
  assert.equal(p.resources.coins,160);assert.equal(p.skillWork.shooting,20000);
  assert.equal(p.campOrder.skill,'shooting');validateWorld(w,config);
 }finally{await f.engine.close();}
});

test('saving restores partial training and cancel clears its order while keeping progress',async()=>{
 const f=await camp();
 try{
  await start(f);await f.say('!тир','progress-start');await f.untilArrived();await f.tick(20);
  const skill=f.me().task.progress;assert.ok(skill>0&&skill<1);
  const id=f.me().task.id;
  await f.admin({type:'admin-player-activity',playerId:f.me().id,mode:'manual-passive'},'progress-passive');await f.tick(20);
  assert.ok(f.engine.publicSnapshot().pauseReasons.includes('no-active-players'));
  assert.equal(f.me().task.progress,skill);
  const mine=f.engine.publicSnapshot().map.buildings.find(b=>b.kind==='mine');
  const {formatCoordinate}=await moduleAt('src/shared/coordinates.ts');
  assert.equal((await f.say('!'+formatCoordinate(mine.rect),'progress-invalid')).ok,false);
  assert.equal(f.me().task.id,id);
  await f.reopen();
  assert.equal(f.me().task.id,id);assert.ok(f.me().task.progress>=skill);
  await f.admin({type:'admin-player-activity',playerId:f.me().id,mode:'active'},'progress-active');
  assert.equal((await f.say('!отмена','progress-cancel')).ok,true);
  await f.tick(20);
  assert.equal(f.me().task,null);assert.equal(f.world().players[0].campOrder,undefined);
  assert.equal((await f.say('!тир','progress-resume')).ok,true);
  assert.ok(f.me().task.progress>=skill);
  assert.equal(f.me().resources.coins,160);
 }finally{await f.engine.close();}
});

test('camp: wave victory and achievement seams persist through SQLite and restore once',async()=>{
 const f=await camp();
 try{
  await start(f);
  await f.engine.close();
  const P=await moduleAt('src/domain/progression.ts');const AC=await moduleAt('src/domain/achievements.ts');
  // Ticket 4.2: schema-3 SQLite accepts wave-XP rows only under a sealed victory run outcome (an orphan XP row is indistinguishable from a deleted outcome),
  // so the victory seam runs through the production legacy empty-HD settlement instead of a bare awardWaveVictory commit.
  const commitWorld=(store,world,custodyInserts=[])=>{commitWorldBatch(store,world,{custodyInserts});store.save('stage');}
  const direct=new SQLiteStore(f.file),source=structuredClone(direct.load().checkpoint.world);
  source.map={...structuredClone(source.homeMap),kind:'outpost'};source.phase='hero-defense';source.phaseId='phase_camp_victory_source';source.phaseStartedGameMs=source.gameMs;source.phaseDueGameMs=null;source.enemies=[];
  const hero=source.players[0],entry=source.map.entryCells[0];hero.deployed=true;hero.deployedMapId=source.map.id;hero.position={x:entry.x+.5,y:entry.y+.5};hero.anchor={...entry};hero.defenseAnchor={...entry};
  assert.equal(source.wave,1);assert.equal(hero.xp,0);assert.deepEqual(hero.achievements,[]);commitWorld(direct,source);
  const w=structuredClone(source),intents={custodyInserts:[]};assert.equal(gameplayDomains().combat(w,intents,config),true);
  // 8.3b V1: the outcome is read from the world — the victory history row of the source wave and the hero's victory record.
  assert.equal(w.phase,'preparation');assert.deepEqual([w.recentWaves.at(-1).waveId,w.recentWaves.at(-1).outcome],[source.waveId,'victory']);
  assert.deepEqual(w.players[0].victories,{runId:source.runId,count:1,lastWaveId:source.waveId});
  assert.equal(w.players[0].xp,15);assert.deepEqual(w.players[0].achievements,['first-wave']);AC.earn(w,w.players[0],'first-revive');// 9.5: first-revive now goes through the achievement seam (with its event)
  commitWorld(direct,w,intents.custodyInserts);direct.close();
  await f.reopen();
  assert.equal(f.me().xp,15);assert.deepEqual(f.me().achievements,['first-wave','first-revive']);
  assert.deepEqual(f.store.load().checkpoint.world.recentWaves.map(r=>[r.waveId,r.outcome]),[[source.waveId,'victory']]);
  await f.engine.close();
  const again=new SQLiteStore(f.file),restored=again.load().checkpoint.world;
  assert.equal(restored.players[0].xp,15);assert.equal(restored.wave,2);assert.notEqual(restored.waveId,source.waveId);assert.equal(restored.players[0].victories.lastWaveId,source.waveId);
  // Replaying the same source-wave victory on the restored hero must grant nothing.
  const replay=structuredClone(restored);replay.runId=source.runId;replay.waveId=source.waveId;replay.wave=source.wave;
  const before=structuredClone(replay.players[0]);P.awardWaveVictory(replay,[replay.players[0].id],config,()=>true);assert.deepEqual(replay.players[0],before);assert.equal(replay.players[0].xp,15);again.close();
 }finally{await f.engine.close();}
});
test('camp: Russian status, help and the public projection show XP, skills, unlocks and the station task',async()=>{
 const f=await camp();
 try{
  await start(f);
  assert.equal((await f.say('!тир','pr1')).ok,true);
  const status=await f.say('!статус','pr2');const statusText=[status.message,...(status.data?.textPages??[])].join('\n');
  assert.ok(statusText.includes('тренировка (стрельба)'));assert.ok(statusText.includes('путь к станции'));
  assert.equal(f.me().task.kind,'train');assert.equal(f.me().task.dueGameMs,null);
  await f.untilArrived();
  const arrived=await f.say('!статус','pr3');const arrivedText=[arrived.message,...(arrived.data?.textPages??[])].join('\n');
  assert.ok(arrivedText.includes('осталось'));assert.ok(arrivedText.includes('с игры'));
  const help=await f.say('!помощь','pr4');const helpText=[help.message,...(help.data?.textPages??[])].join('\n');
  assert.ok(helpText.includes('расстояние до цели ≤ 1 кл.'));
  const group=label=>{const line=helpText.split('\n').find(l=>l.startsWith(label+': '));return line?line.slice(label.length+2).replace(/\.$/u,'').split(', '):[];};
  assert.ok(helpText.includes('тир — Тренировка стрельбы'));assert.ok(group('Доступно по правилам').includes('тир'));
  const unwired=group('Команда распознана; игровой обработчик ещё не подключён');assert.equal(unwired.includes('тир'),false);assert.equal(unwired.includes('руда'),false);
  assert.ok(helpText.includes('руда — Добыча руды'));
  const view=f.me();const action=id=>view.actions.find(a=>a.id===id);
  assert.equal(action('train-shooting').available,true);assert.equal(action('mine').available,true);
 }finally{await f.engine.close();}
 const g=await camp({domains:{}});
 try{
  await start(g);
  const refused=await g.say('!тир','pr5');assert.equal(refused.code,'CAPABILITY_UNAVAILABLE');assert.equal(g.me().resources.coins,160);
 }finally{await g.engine.close();}
});
