import {createHash,randomUUID} from 'node:crypto';
import type {AdminOperation,Cell,EnemyView} from '../shared/contracts.js';
import {towerBuildCellAllowed,towerCellCapacity} from '../shared/tower-cells.js';
import type {EngineDomainHandlers,DomainIntents} from './domain-handlers.js';
import type {WorldState} from '../domain/state.js';
import type {GameConfig} from '../domain/config.js';
import type {Decision} from './commands.js';
import {advanceGameplayPhase,completeTDAssault} from './gameplay.js';
import {settleRunOutcome} from '../domain/run-outcome.js';
import {forgetHDMonsterRoute} from '../domain/hd-monster-routing.js';
import {cancelExclusiveTask} from '../domain/tasks.js';
import {finiteWorkOf} from '../domain/state.js';
import {fortPlacementError,homeLayout,inCoreRect} from '../domain/home-defense.js';
import {findPath,isWalkable,sameCell} from '../domain/map.js';
import {enterWound} from '../domain/injury.js';
import {admitToHospital,reviveWounded,stopFullSelfHealOrder} from '../domain/medical.js';
import {grantXp,refreshUnlocks} from '../domain/progression.js';
import {createEnemy} from '../domain/enemy-abilities.js';
import {passiveSinceWallMs,r6} from '../domain/difficulty.js';
import {towerFrom,createTDRuntime,installTDBaseline} from '../domain/td.js';
import {createItem,moveItem,catalogItem} from '../domain/economy.js';
import {gearEvent} from '../domain/gear-rescue.js';
import {summarizeTDEffects} from '../domain/td-effects.js';
import {markHDCombat} from '../domain/wave-leaderboards.js';
import {generateTDMap,semanticFingerprint,tdStartCells} from '../domain/map.js';
import {applyDifficultyPatch,bindThreatSchedule,currentThreatLock,collectThreatInputs,lockThreat,threatDifficultyView} from '../domain/difficulty.js';
const newId=(prefix:string)=>prefix+'_'+randomUUID();
const ok=(message:string,code='ADMIN_CHANGED'):Decision=>({ok:true,code,message});
const no=(code:string,message:string):Decision=>({ok:false,code,message});
function stopPatientChannels(w:WorldState,id:string){for(const q of w.players)if((q.task?.kind==='heal'||q.task?.kind==='revive')&&q.task.targetId===id)cancelExclusiveTask(w,q);}
function resolveTD(w:WorldState,i:DomainIntents,c:GameConfig):void {
 if(w.phase==='td-build'){w.phaseDueGameMs=w.gameMs;advanceGameplayPhase(w,c);}
 if(w.phase!=='td-assault')return;
 for(const e of w.enemySchedule)if(e.outcome==='scheduled'||e.outcome==='active'){e.outcome='admin-resolved';w.stats.adminResolved++;}
 w.enemies=[];if(w.tdRuntime)w.tdRuntime.effects=[];
 if(!completeTDAssault(w,c))throw new Error('INVALID_ADMIN_TRANSITION');
}
function enterHero(w:WorldState,i:DomainIntents,c:GameConfig):void {
 if(w.phase==='td-build'||w.phase==='td-assault'){resolveTD(w,i,c);return;}
 if(w.phase==='hero-defense')return;
 for(const p of w.players)cancelExclusiveTask(w,p);w.reservations=[];
 w.map=structuredClone(w.homeMap);w.map.kind='outpost';w.phase='hero-defense';w.phaseId=newId('phase');w.phaseStartedGameMs=w.gameMs;w.phaseDueGameMs=null;w.enemies=[];
}
function settle(w:WorldState,i:DomainIntents,c:GameConfig,requestId:string,defeat=false){enterHero(w,i,c);if(!settleRunOutcome(w,c,i.custodyInserts,newId,undefined,{requestId,defeat}))throw new Error('INVALID_ADMIN_OUTCOME');}
function spawn(w:WorldState,o:Extract<AdminOperation,{type:'admin-enemy-spawn'|'admin-test-attack'}>,c:GameConfig,requestId:string):Decision {
 if(w.phase!=='td-assault'&&w.phase!=='hero-defense')return no('WRONG_PHASE','Создание врагов доступно во время атаки TD или обороны героев.');
 const def=c.combat.enemies.find(e=>e.kind===o.kind);if(!def)return no('NO_TARGET','Тип врага не настроен.');
 const total=w.tdRuntime?w.tdRuntime.schedule.length+(w.tdRuntime.adminSchedule?.length??0):(w.tdOutcome?.transferred??0)+(w.counters.adminSpawns??0);
 if(total+o.count>Math.min(250,c.limits.maxEnemies))return no('CAPACITY_EXCEEDED','Превышен лимит врагов текущей волны.');
 let cell:Cell,routeId:string,progress:number,spots:Cell[]=[];
 if(w.phase==='td-assault'){
  if(o.type==='admin-test-attack')return no('WRONG_PHASE','Тестовая атака выполняется только в обороне героев.');
  const route=o.routeId?w.map.routes.find(r=>r.id===o.routeId):o.cell?w.map.routes.find(r=>r.cells.some(x=>sameCell(x,o.cell!))):w.map.routes[0];
  if(!route)return no('NO_TARGET','Маршрут TD не найден.');cell=o.cell??route.spawn;const index=route.cells.findIndex(x=>sameCell(x,cell));if(index<0||index===route.cells.length-1)return no('INVALID_COORDINATE','Выберите клетку маршрута до его выхода.');routeId=route.id;progress=index/(route.cells.length-1);spots=[cell];
 }else{
  if(o.type==='admin-enemy-spawn'&&o.routeId)return no('NO_TARGET','Маршрут TD недоступен на карте героев.');
  const L=homeLayout(w.map),scenario=o.type==='admin-test-attack'?o.scenario:'spawn',target=o.type==='admin-test-attack'&&scenario==='player'?w.players.find(p=>p.id===o.playerId):undefined;
  if(scenario==='player'&&o.kind==='ram')return no('NO_TARGET','Таран атакует укрепления. Для тестовой атаки на героя выберите другого врага.');
  if(scenario==='player'&&(!target||target.lifeState!=='alive'))return no('NOT_ALIVE','Для теста нужен живой герой.');
  if(scenario==='player'&&(!target?.deployed||target.deployedMapId!==w.map.id||!target.position))return no('NOT_DEPLOYED','Герой не развёрнут на текущей карте.');
  if(scenario==='wall'&&!w.walls.some(s=>s.hp>0))return no('NO_TARGET','Стена уже разрушена.');if(scenario==='core'&&w.core.hp<=0)return no('NO_TARGET','Ядро уже разрушено.');
  // run25 H2: a monster cell is walkable and holds no live wall segment, live fort or core rect cell. The n-th enemy takes spots[n % spots.length].
  const free=(at:Cell)=>isWalkable(w.map,at)&&!inCoreRect(w.map,at)&&!w.walls.some(s=>s.hp>0&&sameCell(s.cell,at))&&!w.forts.some(f=>f.hp>0&&sameCell(f.cell,at));
  const column=(x:number):Cell[]=>Array.from({length:w.map.height},(_,y)=>({x,y})).filter(free);
  if(o.type==='admin-enemy-spawn'&&o.cell)spots=[o.cell].filter(free);
  else if(scenario==='core')spots=column(L.wallColumn-1);
  else if(scenario==='player'){const g={x:Math.floor(target!.position!.x),y:Math.floor(target!.position!.y)};spots=[{x:g.x,y:g.y-1},{x:g.x-1,y:g.y},{x:g.x+1,y:g.y},{x:g.x,y:g.y+1},...w.map.entryCells].filter(free);}
  else spots=column(L.spawnColumn);
  if(!spots.length)return no('UNREACHABLE','Нет свободной клетки для врага: выберите другое место.');
  routeId='hd-main';progress=0;
 }
 if(w.phase==='hero-defense'){w.counters.adminSpawns=(w.counters.adminSpawns??0)+o.count;markHDCombat(w);}
 for(let n=0;n<o.count;n++){
  const at=spots[n%spots.length]!,id='adminenemy_'+createHash('sha256').update(JSON.stringify([requestId,n])).digest('hex').slice(0,32),e:EnemyView=createEnemy(w,c,def,{id,position:{x:at.x+.5,y:at.y+.5},routeId,routeProgress:w.phase==='td-assault'?progress:at.x<homeLayout(w.map).wallColumn?1:0,targetId:o.type==='admin-test-attack'&&o.scenario==='player'?o.playerId!:null});w.enemies.push(e);
  if(w.tdRuntime){const r=w.tdRuntime,offset=w.gameMs-(r.scheduleBaseGameMs??r.assaultStartedGameMs!);r.adminSchedule??=[];r.adminSchedule.push({id,kind:o.kind,routeId,dueOffsetGameMs:offset});w.enemySchedule.push({id,kind:o.kind,routeId,dueGameMs:w.gameMs,outcome:'active'});}
 }
 return ok('Создано врагов: '+o.count+'. Используется обычное движение и бой.','ADMIN_ENEMIES_SPAWNED');
}
function replaceTDMap(w:WorldState,i:DomainIntents,c:GameConfig,requestId:string,seed:string|undefined,override?:{config:GameConfig;testOverride:boolean}):Decision {
 if((w.phase!=='td-build'&&w.phase!=='td-assault')||w.map.kind!=='td'||!w.tdRuntime)return no('WRONG_PHASE','Заменить карту можно только во время расстановки или атаки TD.');
 const sourceLock=currentThreatLock(w),installConfig=override?.config??c,priorBudget=sourceLock?.previousBudget??null,preTestLockedBudget=override?sourceLock?.preTestLockedBudget??sourceLock?.lockedBudget??null:sourceLock?.preTestLockedBudget??null,lockedBudget=sourceLock?.lockedBudget;let priorInputs=sourceLock?{players:structuredClone(sourceLock.players),fortDps:sourceLock.fortDps}:collectThreatInputs(w,c);
 if(override&&sourceLock)priorInputs={players:sourceLock.players.map(p=>{const life=!p.eligible?0:p.lifeState==='alive'?1:p.lifeState==='wounded'?installConfig.difficulty.woundedWeight:0,weight=p.activity==='active'?installConfig.difficulty.activeWeight:installConfig.difficulty.passiveWeight;return {...p,contribution:r6(weight*life)};}),fortDps:sourceLock.fortDps};
 for(const p of w.players)cancelExclusiveTask(w,p);w.reservations=[];
 const unresolved=new Set([...w.enemies.map(e=>e.id),...w.enemySchedule.filter(e=>e.outcome==='scheduled'||e.outcome==='active').map(e=>e.id),...(w.tdRuntime.stage==='build'?w.tdRuntime.schedule.map(e=>e.id):[])]);w.stats.adminResolved+=unresolved.size;
 const mapSeed=seed??('td-seed-'+createHash('sha256').update(JSON.stringify([requestId,w.runId,w.waveId])).digest('hex')),mapId='td_'+createHash('sha256').update(JSON.stringify([requestId,mapSeed])).digest('hex').slice(0,40),replay=seed!==undefined&&seed===w.map.seed,map=replay?{...structuredClone(w.map),id:mapId}:generateTDMap(mapSeed,c,semanticFingerprint(w.map),mapId),phaseId=newId('phase');
 w.map=map;w.lastTDSemanticFingerprint=semanticFingerprint(map);w.phase='td-build';w.phaseId=phaseId;w.phaseStartedGameMs=w.gameMs;w.phaseDueGameMs=w.gameMs+c.phases.tdBuildGameMs;
 const deployedNow=w.players.filter(p=>p.deployed&&p.joined&&p.lifeState==='alive').sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0),starts=tdStartCells(map,deployedNow.length);
 deployedNow.forEach((p,i)=>{const cell=starts[i]!;p.deployedMapId=map.id;p.position={x:cell.x+.5,y:cell.y+.5};p.anchor={...cell};p.motionEpoch++;});
 w.enemies=[];w.leaks=[];w.enemySchedule=[];w.towers=[];delete w.pendingShots;delete w.tdRuntime;delete w.tdBaseline;delete w.tdOutcome;
 if(sourceLock&&override){lockThreat(w,installConfig,priorInputs,{force:true,previousBudget:priorBudget,preTestLockedBudget,testOverride:override.testOverride});}
 else if(sourceLock){const lock=structuredClone(sourceLock);lock.mapId=map.id;lock.phaseId=phaseId;lock.scheduleIdentity=null;lock.composition=[];w.threatLock=lock;w.difficulty=threatDifficultyView(lock);}
 else{delete w.threatLock;lockThreat(w,installConfig,priorInputs,override?{testOverride:override.testOverride}:{});}
 w.tdRuntime=createTDRuntime(w,installConfig);bindThreatSchedule(w,w.tdRuntime,installConfig);installTDBaseline(w);
 if(sourceLock&&(w.threatLock!.previousBudget!==priorBudget||override&&w.threatLock!.preTestLockedBudget!==preTestLockedBudget||!override&&w.threatLock!.lockedBudget!==lockedBudget||w.threatLock!.players.length!==priorInputs.players.length))throw new Error('INVALID_THREAT_REPLACEMENT');
 return ok((override?.testOverride?'Тестовый состав сложности сохранён на одну расстановку. ':'')+'Карта TD заменена. Старые активные и запланированные враги разрешены без новой награды; началась новая расстановка на 60 секунд.','ADMIN_MAP_REGENERATED');
}
export const adminGameplay:NonNullable<EngineDomainHandlers['admin']>=(w,o,i,c,requestId,playerCommand,scenarioCommand)=>{
 if(o.type==='admin-scenario')return scenarioCommand?.(o.scenario)??no('SCENARIO_UNAVAILABLE','Обработчик синтетического сценария недоступен.');
 if(o.type==='admin-map-regenerate'){
  return replaceTDMap(w,i,c,requestId,o.seed);
 }
 if(o.type==='admin-difficulty'){
  if(o.scope==='next-wave'){
   try{const patch=applyDifficultyPatch(c,{...w.pendingDifficulty,...o.patch}).difficulty,changed=Object.fromEntries(Object.keys(patch).filter(key=>w.pendingDifficulty?.[key as keyof typeof patch]!==undefined||Object.hasOwn(o.patch,key)).map(key=>[key,patch[key as keyof typeof patch]]));w.pendingDifficulty=changed;return ok('Изменения сложности подготовлены для следующей блокировки TD; текущая волна не меняется.','ADMIN_DIFFICULTY_STAGED');}catch{return no('INVALID_DIFFICULTY','Коэффициенты сложности противоречат допустимым границам; прежние значения сохранены.');}
  }
  if(!w.testMode)return no('TEST_MODE_REQUIRED','Текущую сложность можно переопределить только в тестовом режиме.');if((w.phase!=='td-build'&&w.phase!=='td-assault')||!currentThreatLock(w))return no('WRONG_PHASE','Текущую сложность можно заменить только в активной волне TD.');
  try{const config=applyDifficultyPatch(c,{...w.threatLock!.coefficients,...o.patch});return replaceTDMap(w,i,c,requestId,w.map.seed??undefined,{config,testOverride:true});}catch{return no('INVALID_DIFFICULTY','Коэффициенты сложности противоречат допустимым границам; текущая волна не менялась.');}
 }
 if(o.type==='admin-phase'){
  if(o.action==='td'){
   if(w.phase==='td-build'||w.phase==='td-assault')return ok('Текущая фаза TD уже открыта.');
   if(w.phase==='hero-defense')settle(w,i,c,requestId);w.phaseDueGameMs=w.gameMs;advanceGameplayPhase(w,c);return ok('Начата расстановка TD; незавершённые задачи возвращены.','ADMIN_PHASE_CHANGED');
  }
  if(o.action==='hero'){if(w.phase==='hero-defense')return ok('Оборона героев уже открыта.');enterHero(w,i,c);return ok('Оборона героев начата; перенесены только реальные прорывы TD.','ADMIN_PHASE_CHANGED');}
  if(o.action==='finish'&&w.phase==='preparation'){w.phaseDueGameMs=w.gameMs;advanceGameplayPhase(w,c);return ok('Подготовка завершена, начата расстановка TD.','ADMIN_PHASE_CHANGED');}
  if(o.action==='finish'&&w.phase==='td-build'){w.phaseDueGameMs=w.gameMs;advanceGameplayPhase(w,c);return ok('Расстановка завершена, начата атака TD.','ADMIN_PHASE_CHANGED');}
  if(o.action==='finish'&&w.phase==='td-assault'){resolveTD(w,i,c);return ok('TD завершён: оставшиеся враги сняты без награды; реальные прорывы переданы героям.','ADMIN_PHASE_CHANGED');}
  if(o.action==='preparation'&&w.phase==='preparation')return ok('Подготовка уже открыта; таймер сохранён.');
  settle(w,i,c,requestId,w.core.hp<=0);return ok('Волна завершена административно; применены обычные правила вещей, начата следующая подготовка.','ADMIN_PHASE_CHANGED');
 }
 if(o.type==='admin-run'){settle(w,i,c,requestId,o.action!=='win');return ok(o.action==='win'?'Победа записана; вещи распределены, начата следующая волна.':'Забег сброшен; постоянный профиль и сроки госпиталя сохранены.','ADMIN_RUN_CHANGED');}
 if(o.type==='admin-enemy-spawn'||o.type==='admin-test-attack')return spawn(w,o,c,requestId);
 if(o.type==='admin-enemy-remove'){
  const e=[...w.enemies,...(w.phase==='hero-defense'?w.leaks:[])].find(x=>x.id===o.enemyId);if(!e)return no('NO_TARGET','Враг уже отсутствует на текущей карте.');
  if(w.phase!=='td-assault'&&w.phase!=='hero-defense')return no('WRONG_PHASE','Удаление доступно только в бою.');
  w.enemies=w.enemies.filter(x=>x.id!==e.id);w.leaks=w.leaks.filter(x=>x.id!==e.id);forgetHDMonsterRoute(w,e.id);const schedule=w.enemySchedule.find(s=>s.id===e.id);if(schedule)schedule.outcome='admin-resolved';if(w.tdRuntime)w.tdRuntime.effects=w.tdRuntime.effects.filter(f=>f.enemyId!==e.id);delete w.counters['hd_enemy_'+e.id];w.stats.adminResolved++;return ok('Враг снят административно. Убийство и награда не начислены.','ADMIN_ENEMY_REMOVED');
 }
 if(o.type==='admin-tower-create'||o.type==='admin-tower-level'||o.type==='admin-tower-remove'){
  if(w.phase!=='td-build'&&w.phase!=='td-assault'||!w.tdRuntime)return no('WRONG_PHASE','Башни TD доступны только на текущей карте расстановки или атаки.');
  if(o.type==='admin-tower-create'){
   if(o.bypassCost){if(!w.testMode)return no('TEST_MODE_REQUIRED','Обход стоимости башни доступен только в тестовом режиме.');}else {if(o.level!==1)return no('INVALID_VALUE','Обычное строительство начинает с 1-го уровня.');return playerCommand?.(o.ownerId,{type:'build-tower',kind:o.kind,cell:o.cell})??no('CAPABILITY_UNAVAILABLE','Платный reducer строительства недоступен.');}
   if(!w.players.some(p=>p.id===o.ownerId))return no('NO_TARGET','Владелец башни не найден.');
   if(w.towers.length>=Math.min(4096,towerCellCapacity(w.map))||!towerBuildCellAllowed(w.map,o.kind,o.cell)||w.towers.some(t=>sameCell(t.cell,o.cell))||w.reservations.some(r=>r.cell&&sameCell(r.cell,o.cell))||w.enemies.some(e=>Math.floor(e.position.x)===o.cell.x&&Math.floor(e.position.y)===o.cell.y))return no('INVALID_TARGET','Клетка не является свободной клеткой строительства TD.');
   const id='tower_admin_'+createHash('sha256').update(JSON.stringify([requestId,o.cell])).digest('hex').slice(0,32),tower=towerFrom(o.kind,o.level,id,o.ownerId,o.cell,c);w.towers.push(tower);w.tdRuntime.attackDue.push({towerId:id,nextAttackDueGameMs:w.gameMs});return ok('Тестовая башня создана на свободной клетке TD.','ADMIN_TOWER_CREATED');
  }
  const tower=w.towers.find(t=>t.id===o.towerId);if(!tower)return no('NO_TARGET','Башня не найдена на текущей карте.');
  if(o.type==='admin-tower-level'){
   if(o.bypassCost){if(!w.testMode)return no('TEST_MODE_REQUIRED','Обход стоимости улучшения доступен только в тестовом режиме.');}else {if(o.level!==tower.level+1)return no('INVALID_VALUE','Обычное улучшение повышает уровень ровно на один.');return playerCommand?.(tower.ownerId,{type:'upgrade-tower',cell:tower.cell})??no('CAPABILITY_UNAVAILABLE','Платный reducer улучшения недоступен.');}
   if(w.players.some(p=>p.task?.kind==='upgrade'&&p.task.targetId===tower.id)||w.reservations.some(r=>r.targetId===tower.id))return no('TARGET_RESERVED','Башня зарезервирована для текущего улучшения.');
   const next= towerFrom(tower.kind,o.level,tower.id,tower.ownerId,tower.cell,c);Object.assign(tower,next);return ok('Уровень тестовой башни изменён.','ADMIN_TOWER_LEVEL');
  }
  if(w.tdRuntime.leakSettlements?.some(x=>x.effects.some(e=>e.sourceTowerId===tower.id)))return no('PROVENANCE_IN_USE','Башня указана в истории эффектов прорыва и не может быть удалена до завершения этого TD.');
  for(const p of w.players){const work=finiteWorkOf(p.task);if(work?.kind==='upgrade'&&work.targetId===tower.id)cancelExclusiveTask(w,p);}
  w.towers=w.towers.filter(t=>t.id!==tower.id);w.tdRuntime.attackDue=w.tdRuntime.attackDue.filter(d=>d.towerId!==tower.id);w.tdRuntime.effects=w.tdRuntime.effects.filter(e=>e.sourceTowerId!==tower.id);
  for(const enemy of w.enemies){const effects=w.tdRuntime.effects.filter(e=>e.enemyId===enemy.id);enemy.effects=summarizeTDEffects(effects,w.gameMs,c);}
  return ok('Тестовая башня удалена; её цели и эффекты очищены.','ADMIN_TOWER_REMOVED');
 }
 if(o.type==='admin-hull-health'){
  if(w.phase!=='hero-defense')return no('WRONG_PHASE','Прочность стены и ядра можно менять только в обороне героев.');
  if(o.target==='wall'){for(const s of w.walls)s.hp=Math.min(o.hp,s.maxHp);return ok('Прочность стен изменена.','ADMIN_HULL_HEALTH');}
  const hull=w.core;if(o.hp>hull.maxHp)return no('INVALID_VALUE','Здоровье не может превышать максимум.');hull.hp=o.hp;
  if(o.target==='core'&&hull.hp===0&&w.phase==='hero-defense')settle(w,i,c,requestId,true);
  return ok(o.target==='core'&&hull.hp===0?'Ядро разрушено; применён обычный расчёт поражения.':'Прочность изменена.','ADMIN_HULL_HEALTH');
 }
 if(o.type==='admin-fort-create'||o.type==='admin-fort-remove'){
  if(w.phase!=='preparation'&&w.phase!=='hero-defense')return no('WRONG_PHASE','Укрепления доступны в подготовке и обороне героев.');
  if(o.type==='admin-fort-create'){
   // Hotfix run24: an admin installs a fort directly and for free in any mode; bypassCost is still accepted and no longer matters.
   // The player's !укрепление stays the paid finite task.
   if(!w.players.some(p=>p.id===o.ownerId))return no('NO_TARGET','Владелец укрепления не найден.');const def=c.catalogs.forts.find(f=>f.kind===o.kind);
   if(!def||fortPlacementError(w,o.cell)!==null)return no('INVALID_TARGET','Выберите свободное место из клеток укреплений.');
   w.forts.push({id:'fort_admin_'+createHash('sha256').update(JSON.stringify([requestId,o.cell])).digest('hex').slice(0,32),mapId:w.homeMap.id,cell:{...o.cell},hp:def.maxHp,maxHp:def.maxHp,ownerId:o.ownerId,kind:o.kind,level:1,damage:def.damage,rangeCells:def.rangeCells,intervalGameMs:def.intervalGameMs});return ok('Укрепление установлено без оплаты.','ADMIN_FORT_CREATED');
  }
  const fort=w.forts.find(f=>f.id===o.fortId);if(!fort)return no('NO_TARGET','Укрепление не найдено.');for(const p of w.players){const task=finiteWorkOf(p.task)??p.task;if(task&&(task.kind!=='move'&&task.targetId===fort.id||task.targetCell&&sameCell(task.targetCell,fort.cell)))cancelExclusiveTask(w,p);}w.reservations=w.reservations.filter(r=>r.targetId!==fort.id&&!(r.cell&&sameCell(r.cell,fort.cell)));w.forts=w.forts.filter(f=>f.id!==fort.id);for(const enemy of [...w.enemies,...w.leaks])if(enemy.targetId===fort.id||enemy.targetId==='hd_sentry_'+fort.id||enemy.targetId==='hd_fort_'+fort.id)enemy.targetId=null;delete w.counters['hd_sentry_'+fort.id];delete w.counters['hd_fort_'+fort.id];return ok('Укрепление удалено; связанные задачи, цели, резервы и таймер очищены.','ADMIN_FORT_REMOVED');
 }
 if(o.type==='admin-bag-create'){
  if(!w.testMode)return no('TEST_MODE_REQUIRED','Создание тестовой сумки требует тестового режима.');if(w.phase!=='hero-defense'||!isWalkable(w.map,o.cell))return no('WRONG_PHASE','Сумки можно создавать только на проходимой клетке обороны героев.');const owner=w.players.find(p=>p.id===o.ownerId);if(!owner)return no('NO_TARGET','Владелец предметов не найден.');if(!owner.joined||!owner.deployed||owner.deployedMapId!==w.map.id||!owner.position||!findPath(w.map,{x:Math.floor(owner.position.x),y:Math.floor(owner.position.y)},o.cell))return no('UNREACHABLE','Для сумки нужен развёрнутый владелец и достижимая клетка.');if(w.bags.length>=4096||o.catalogIds.length>c.gear.maxOwnedItems||o.catalogIds.length+ w.items.filter(x=>x.ownerId===owner.id&&x.location.kind!=='lost').length>c.gear.maxOwnedItems)return no('CAPACITY_EXCEEDED','Превышен лимит сумок или предметов владельца.');
  const definitions=o.catalogIds.map(id=>catalogItem(c,id));if(definitions.some(x=>!x||x.category==='consumable'))return no('ITEM_UNAVAILABLE','В каталоге есть неизвестный или недоступный предмет.');const bagId=newId('bag'),battleId=w.phaseId;w.bags.push({id:bagId,ownerId:owner.id,ownerName:owner.name,cell:{...o.cell},battleId});for(const id of o.catalogIds)createItem(w,{ownerId:owner.id,catalogId:id,starter:false,location:{kind:'bag',bagId,battleId}},'admin','admin-test-bag',i.custodyInserts,newId);gearEvent(w,'bag-drop','admin',bagId,{x:o.cell.x+.5,y:o.cell.y+.5},o.catalogIds.length,'test');return ok('Тестовая сумка создана с сохранением владельца каждого предмета.','ADMIN_BAG_CREATED');
 }
 if(o.type==='admin-bag-move'){
  if(w.phase!=='hero-defense'||!isWalkable(w.map,o.cell))return no('INVALID_COORDINATE','Переместить сумку можно только на проходимую клетку текущей обороны.');const bag=w.bags.find(b=>b.id===o.bagId&&b.battleId===w.phaseId);if(!bag)return no('NO_TARGET','Сумка отсутствует в текущем бою.');if(!findPath(w.map,bag.cell,o.cell))return no('UNREACHABLE','До клетки сумки нет прохода.');bag.cell={...o.cell};gearEvent(w,'bag-drop','admin',bag.id,{x:o.cell.x+.5,y:o.cell.y+.5},null,'admin-move');return ok('Сумка перемещена; владельцы предметов сохранены.','ADMIN_BAG_MOVED');
 }
 if(o.type==='admin-item-return'){
  const item=w.items.find(x=>x.id===o.itemId);if(!item)return no('NO_TARGET','Предмет не найден.');if(item.location.kind==='lost')return no('ITEM_UNAVAILABLE','Утраченный предмет нельзя вернуть.');const from=structuredClone(item.location);moveItem(w,item,{kind:'storage',playerId:item.ownerId},'admin','admin-return',i.custodyInserts,newId,from);w.bags=w.bags.filter(b=>b.id!==('bagId'in from?from.bagId:'' )||w.items.some(x=>x.location.kind==='bag'&&x.location.bagId===b.id));return ok('Предмет помещён на хранение исходного владельца; вернуть его в игру можно только обычным способом.','ADMIN_ITEM_RETURNED');
 }
 if(o.type==='admin-test-redrop'){
  if(!w.testMode)return no('TEST_MODE_REQUIRED','Повторное выпадение предметов требует тестового режима.');if(w.phase!=='hero-defense')return no('WRONG_PHASE','Повторный сброс тестируется только в обороне героев.');const p=w.players.find(x=>x.id===o.playerId);if(!p)return no('NO_TARGET','Герой не найден.');if(p.lifeState!=='alive'&&p.lifeState!=='wounded'||!p.deployed||p.deployedMapId!==w.map.id||!p.position)return no('NOT_DEPLOYED','Для сброса нужен живой или раненый герой на текущей карте.');if(p.lifeState==='alive'){stopPatientChannels(w,p.id);cancelExclusiveTask(w,p);p.hp=0;enterWound(w,p,c);}const admitted=admitToHospital(w,p,c,i,newId,'admin-test-redrop');if(!admitted)return no('NOT_ALIVE','Не удалось применить обычное поступление в госпиталь.');return ok('Тестовое выпадение завершено через обычное поступление в госпиталь; реальный срок лечения начат.','ADMIN_GEAR_REDROPPED');
 }
 if(!('playerId'in o))return undefined;
 const p=w.players.find(p=>p.id===o.playerId);if(!p)return no('NO_TARGET','Герой не найден.');
 const onField=()=>p.deployed&&p.deployedMapId===w.map.id&&p.position!==null;
 if(['admin-player-wound','admin-player-hospital','admin-player-revive'].includes(o.type)){
  if(w.phase!=='hero-defense')return no('WRONG_PHASE','Ранение, госпиталь и помощь доступны только в обороне героев.');
  const valid=o.type==='admin-player-revive'?p.lifeState==='wounded':o.type==='admin-player-wound'?p.lifeState==='alive':p.lifeState==='alive'||p.lifeState==='wounded';
  if(!valid)return no('NOT_ALIVE','Состояние героя не допускает это медицинское действие.');if(!onField())return no('NOT_DEPLOYED','Герой не развёрнут на текущей карте.');
  if(o.type==='admin-player-revive'){if(p.reviveCountThisWave>=c.injury.maxRevivesPerWave)return no('REVIVE_LIMIT','Лимит помощи в этой волне исчерпан.');stopPatientChannels(w,p.id);reviveWounded(w,p,c);return ok('Герой поднят с обычным здоровьем после помощи; вещи сохранены.','ADMIN_PLAYER_REVIVED');}
  stopPatientChannels(w,p.id);if(p.lifeState==='alive'){p.hp=0;enterWound(w,p,c);}if(o.type==='admin-player-hospital')admitToHospital(w,p,c,i,newId,'admin-hospital');return ok(o.type==='admin-player-wound'?'Герой ранен; отсчёт помощи начат.':'Герой отправлен в госпиталь, снаряжение оставлено по обычным правилам.','ADMIN_PLAYER_MEDICAL');
 }
 switch(o.type){
 case 'admin-player-teleport':{
  if(p.lifeState!=='alive')return no('NOT_ALIVE','Перенос доступен живому герою.');if(!onField())return no('NOT_DEPLOYED','Герой не развёрнут на текущей карте.');
  if(!isWalkable(w.map,o.cell))return no('BLOCKED_CELL','Клетка закрыта для движения.');
  if(w.forts.some(f=>f.hp>0&&sameCell(f.cell,o.cell))||w.towers.some(t=>sameCell(t.cell,o.cell))||w.reservations.some(r=>r.cell&&sameCell(r.cell,o.cell))||w.map.id===w.homeMap.id&&[...w.walls.map(s=>s.cell),w.core.cell].some(x=>sameCell(x,o.cell)))return no('OCCUPIED_CELL','Клетка занята сооружением или задачей.');
  if(!findPath(w.map,{x:Math.floor(p.position!.x),y:Math.floor(p.position!.y)},o.cell,w.forts.filter(f=>f.hp>0).map(f=>f.cell)))return no('UNREACHABLE','До клетки нет прохода.');
  cancelExclusiveTask(w,p);if(w.phase==='preparation')delete p.campOrder;delete p.repairOrder;delete p.buildOrder;delete p.medicalOrder;stopPatientChannels(w,p.id);p.position={x:o.cell.x+.5,y:o.cell.y+.5};p.anchor={...o.cell};if(w.map.id===w.homeMap.id)p.defenseAnchor={...o.cell};p.motionEpoch++;return ok('Герой перенесён, текущая задача отменена с возвратом резерва.','ADMIN_PLAYER_TELEPORTED');
 }
 case 'admin-player-stats':{
  const patch=o.patch;if(patch.level!==undefined)p.level=Math.min(c.progression.levelCap,patch.level);if(patch.xp!==undefined)p.xp=patch.xp;for(const skill of ['shooting','endurance','medicine','construction'] as const)if(patch[skill]!==undefined){const rank=Math.min(c.progression.rankCap,patch[skill]!);if(rank!==p.skills[skill]&&p.skillWork)delete p.skillWork[skill];p.skills[skill]=rank;}
  // Normalize carried XP through the same progression authority, without adding an invented grant.
  const xp=p.xp;p.xp=0;if(xp)grantXp(p,xp,c);if(patch.maxHp!==undefined)p.maxHp=patch.maxHp;p.hp=p.lifeState==='alive'?Math.max(1,Math.min(p.hp,p.maxHp)):0;refreshUnlocks(p,c);return ok('Показатели сохранены; уровень, опыт и здоровье согласованы.','ADMIN_PLAYER_STATS');
 }
 case 'admin-player-resources':{const next={...p.resources};for(const key of ['coins','ore','medkits'] as const){next[key]+=o.delta[key]??0;if(!Number.isSafeInteger(next[key])||next[key]<0)return no('INSUFFICIENT_RESOURCES','Изменение сделало бы запас отрицательным или слишком большим.');}p.resources=next;return ok('Запасы изменены.','ADMIN_PLAYER_RESOURCES');}
 case 'admin-player-role':cancelExclusiveTask(w,p);if(w.phase==='preparation')delete p.campOrder;delete p.repairOrder;delete p.buildOrder;delete p.medicalOrder;p.role=o.role;return ok('Роль изменена; прежняя задача отменена.','ADMIN_PLAYER_ROLE');
 case 'admin-player-activity': {
  const since=passiveSinceWallMs(p,w,c);
  if(o.mode==='manual-passive'&&!p.manualPassive)p.manualPassiveSinceWallMs=since??w.lastObservedWallMs;
  if(o.mode!=='manual-passive')delete p.manualPassiveSinceWallMs;
  p.manualPassive=o.mode==='manual-passive';
  p.lastEngagementWallMs=o.mode==='auto-passive'?Math.max(0,(since??w.lastObservedWallMs)-c.activity.inactiveWallMs):w.lastObservedWallMs;
  return ok('Активность изменена. Пауза администратора сохраняется.','ADMIN_PLAYER_ACTIVITY');
 }
 case 'admin-player-heal':if(p.lifeState!=='alive')return no('NOT_ALIVE','Лечение доступно живому герою; раненому нужна помощь, пациенту — выписка.');p.hp=Math.min(p.maxHp,p.hp+(o.hp??p.maxHp));stopFullSelfHealOrder(w,p);return ok('Здоровье живого героя восстановлено.','ADMIN_PLAYER_HEALED');
 case 'admin-player-discharge':if(p.lifeState!=='hospitalized')return no('NOT_ALIVE','Герой не находится в госпитале.');p.hospitalUntilWallMs=w.lastObservedWallMs;p.recoveryReady=true;return ok('Лечение завершено. Герой вернётся только в доступную подготовку.','ADMIN_PLAYER_DISCHARGED');
 default:return undefined;
 }
};
