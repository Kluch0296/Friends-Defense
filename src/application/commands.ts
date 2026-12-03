import {builtinDecision} from './builtin-decision.js';
import {isMedkitAction,type GameConfig} from '../domain/config.js';
import type {PlayerCommand,CommandResult,ActionView} from '../shared/contracts.js';
import type {PlayerRecord,WorldState} from '../domain/state.js';
import {cellOf,isWalkable,sameCell,marketEntranceCells} from '../domain/map.js';
import {findHeroPath,isHeroWallBlocked} from '../domain/hero-path.js';
import {stationSpots} from '../domain/camp.js';
import {equippedWeapon} from '../domain/economy.js';
import {planMove} from '../domain/movement.js';
import {cancelExclusiveTask,replaceExclusiveTask} from '../domain/tasks.js';
import {enterWatchtower,leaveWatchtower} from '../domain/td.js';
import {formatCoordinate} from '../shared/coordinates.js';
import {respecTalents,takeTalent} from '../domain/talents.js';
import {setTitle} from '../domain/achievements.js';
import {syncStonemason} from '../domain/talent-effects.js';
const PHASE_NAMES:Record<WorldState['phase'],string>={'preparation':'подготовка','td-build':'строительство TD','td-assault':'штурм TD','hero-defense':'оборона героев'};
export type Decision=Pick<CommandResult,'ok'|'code'|'message'|'data'>;
export const shopEntranceCells=(w:WorldState)=>{
 const shop=w.map.stations.find(s=>s.kind==='shop');
 return shop?stationSpots(shop):[];
};
export function shopEntranceText(w:WorldState):string {
 const cells=shopEntranceCells(w);
 return cells.length?'Вход в лавку — '+cells.map(formatCoordinate).join(', ')+'.':'';
}
export function remainingActionCooldownMs(action:ActionView,player:PlayerRecord,gameMs:number):number {
 // An older save can still contain the removed medkit cooldowns.
 return isMedkitAction(action.commandType)?0:Math.max(0,(player.cooldowns[action.id]??0)-gameMs);
}
export function actionUnavailable(action:ActionView,player:PlayerRecord|undefined,world:WorldState,supported:boolean):string|null {
 if(!action.phases.includes(world.phase))return 'WRONG_PHASE';if(!supported)return 'CAPABILITY_UNAVAILABLE';if(!player)return null;
 if(!action.lifeStates.includes(player.lifeState))return 'NOT_ALIVE';if(!player.deployed)return 'NOT_DEPLOYED';
 if(player.level<action.requiredLevel||action.requiredUnlock!==null&&!player.unlocks.includes(action.requiredUnlock))return 'LOCKED_ITEM';
 if(remainingActionCooldownMs(action,player,world.gameMs)>0)return 'COOLDOWN';
 return null;
}
export type PlayerCapabilityHandler=(world:WorldState,player:PlayerRecord,command:PlayerCommand,taskId:string)=>Decision|undefined;
export const PLAYER_CAPABILITY_TYPES=['train','mine','buy','equip','build-tower','upgrade-tower','build-fort','dismantle-fort','repair','revive','heal','use-consumable','self-heal-order','pickup','sell'] as const;
export const marketCells=(w:WorldState)=>marketEntranceCells(w.map);
export function applyPlayerCommand(w:WorldState,p:PlayerRecord|undefined,c:PlayerCommand,taskId:string,extension?:PlayerCapabilityHandler,config?:GameConfig):Decision {
 if(c.type==='help')return builtinDecision({ok:true,code:'HELP',message:'!старт — войти; !АБ23 — идти; !позиция АБ23; !отмена; !статус; !инвентарь; !магазин; !выйти. Каталоги содержат правила будущих игровых обработчиков; недоступная функция возвращает явный отказ.'});
 if(!p||(!p.joined&&c.type!=='join'))return builtinDecision({ok:false,code:'NOT_JOINED',message:'Сначала отправьте !старт.'});
 if(c.type==='join'){
  const canceledDeparture=p.leavePending;
  delete p.leavePending;
  if(c.displayName!==undefined)p.name=c.displayName.trim();
  p.joined=true;
  if(w.phase==='preparation'&&p.lifeState==='alive'&&!p.deployed){
   const entry=w.map.entryCells[0]!;
   p.deployed=true;
   p.deployedMapId=w.map.id;
   p.eligibleWaveId=w.waveId;
   p.position={x:entry.x+.5,y:entry.y+.5};
   p.anchor={...entry};
   p.motionEpoch++;
  }
  const message=canceledDeparture?'Выход отменён. Вы остаётесь в отряде.':
   p.deployed?'Вы в лагере. !помощь — команды.':'Вы в отряде; развёртывание ждёт подходящей подготовки.';
  return builtinDecision({ok:true,code:'JOINED',message});
 }
 if(c.type==='status')return builtinDecision({ok:true,code:'STATUS',message:p.name+' · уровень '+p.level+' · HP '+p.hp+'/'+p.maxHp+(p.position?' · '+formatCoordinate({x:Math.floor(p.position.x),y:Math.floor(p.position.y)}):'')+(p.task?' · задача '+p.task.kind:' · задача отсутствует')});
 if(c.type==='inventory')return builtinDecision({ok:true,code:'INVENTORY',message:'Личное имущество и переносимый груз.'});
 if(c.type==='shop')return builtinDecision({ok:true,code:'SHOP',message:'Каталог магазина: цены, требования и эффекты.'});
 if(c.type==='cancel'){const hadQueue=Boolean(p.commandQueue);delete p.commandQueue;cancelExclusiveTask(w,p);const wasInTower=leaveWatchtower(w,p);delete p.attackIntent;delete p.defensePositionOrderPhaseId;delete p.selfHealOrder;return builtinDecision({ok:true,code:'CANCELED',message:'Задача отменена; неиспользованный резерв возвращён.'+(hadQueue?' Очередь очищена.':'')+(wasInTower?' Герой спустился со сторожевой башни.':'')});}
 if(c.type==='leave'){
  p.leavePending=true;
  return builtinDecision({ok:true,code:'LEAVE_SCHEDULED',message:'Герой выйдет из отряда в начале следующего цикла. При поражении он потеряет снаряжение до выхода. Чтобы остаться, отправьте !старт.'});
 }
 // Epic 9 ticket 3: talents are taken and respecced only in Preparation; they work at any life state (profile choice, not a field action).
 if(c.type==='talents'||c.type==='take-talent'||c.type==='respec-talents'){
  if(!config)return builtinDecision({ok:false,code:'CAPABILITY_UNAVAILABLE',message:'Таланты недоступны: каталог не подключён.'});
  if(c.type==='talents')return builtinDecision({ok:true,code:'TALENTS',message:'Таланты героя.'});
  const outcome=c.type==='take-talent'?takeTalent(w,p,c.talent,config):respecTalents(w,p,config);
  // 9.6 D9: Каменщик raises or returns the walls and the core as soon as the squad's talents change.
  if(outcome.ok)syncStonemason(w,config);
  return builtinDecision(outcome);
 }
 // 9.6 D12: the scouting report (Разведчик, Следопыт, Связист) works in any phase and life state.
 if(c.type==='scouting')return builtinDecision({ok:true,code:'SCOUTING',message:'Разведка.'});
 // 9.5 (D10): the chronicle and the title work in any phase and life state, like talents.
 if(c.type==='chronicle')return builtinDecision({ok:true,code:'CHRONICLE',message:'Летопись героя.'});
 if(c.type==='set-title')return builtinDecision(setTitle(p,c.title));
 if(p.lifeState!=='alive')return builtinDecision({ok:false,code:'NOT_ALIVE',message:'Действие требует живого героя. Прежняя задача сохранена.'});
 if(!p.deployed)return builtinDecision({ok:false,code:'NOT_DEPLOYED',message:'Герой ждёт развёртывания. Прежняя задача сохранена.'});
 if(c.type==='attack-enemy'){
  // A hero sitting in a watchtower during the TD assault picks the tower's target; the hero stays inside and keeps no task.
  if(w.phase==='td-assault'&&w.map.kind==='td'&&w.towers.some(t=>t.kind==='watchtower'&&t.occupantId===p.id)){
   if(!p.position||p.deployedMapId!==w.map.id)return builtinDecision({ok:false,code:'NOT_DEPLOYED',message:'Герой ещё не на поле.'});
   if(!w.enemies.some(enemy=>enemy.id===c.enemyId&&enemy.hp>0))return builtinDecision({ok:false,code:'NO_TARGET',message:'Этот враг уже недоступен.'});
   if(!config||!equippedWeapon(w,p,config))return builtinDecision({ok:false,code:'NO_WEAPON',message:'Сначала экипируйте оружие.'});
   delete p.selfHealOrder;
   p.attackIntent={targetId:c.enemyId,phaseId:w.phaseId,anchor:cellOf(p.position),ordered:true};
   return builtinDecision({ok:true,code:'ATTACK_ORDERED',message:'Цель выбрана: герой стреляет по ней со сторожевой башни, когда она в досягаемости.'});
  }
  if(w.phase!=='hero-defense')return builtinDecision({ok:false,code:'WRONG_PHASE',message:'Приказ атаки доступен во время обороны героев или из сторожевой башни на штурме TD.'});
  if(!p.position||p.deployedMapId!==w.map.id)return builtinDecision({ok:false,code:'NOT_DEPLOYED',message:'Герой ещё не на поле.'});
  if(!w.enemies.some(enemy=>enemy.id===c.enemyId&&enemy.hp>0))return builtinDecision({ok:false,code:'NO_TARGET',message:'Этот враг уже недоступен.'});
  if(!config||!equippedWeapon(w,p,config))return builtinDecision({ok:false,code:'NO_WEAPON',message:'Сначала экипируйте оружие.'});
  cancelExclusiveTask(w,p);
  delete p.defensePositionOrderPhaseId;
  delete p.selfHealOrder;
  p.attackIntent={targetId:c.enemyId,phaseId:w.phaseId,anchor:cellOf(p.position),ordered:true};
  return builtinDecision({ok:true,code:'ATTACK_ORDERED',message:'Приказ атаковать принят.'});
 }
 // A role switch keeps the current explicit task (camp work, medical channel, build/repair order, walk); only the old role's autonomous walk (role_*) is dropped.
 if(c.type==='set-role'){if(p.task?.kind==='move'&&p.task.id.startsWith('role_'))cancelExclusiveTask(w,p);delete p.attackIntent;p.role=c.role;return builtinDecision({ok:true,code:'ROLE_SET',message:'Роль изменена: '+c.role+'.'});}
 if(c.type==='move'||c.type==='set-anchor'){
 if(c.type==='set-anchor'&&w.map.kind==='td')return builtinDecision({ok:false,code:'WRONG_PHASE',message:'Позиция обороны изменяется только в подготовке или HD. Прежняя задача сохранена.'});
 const tower=c.type==='move'&&config&&w.map.kind==='td'&&(w.phase==='td-build'||w.phase==='td-assault')?w.towers.find(t=>t.kind==='watchtower'&&sameCell(t.cell,c.cell)):undefined;
 if(tower&&config)return enterWatchtower(w,p,tower,taskId,config);
 const map=c.type==='set-anchor'?w.homeMap:w.map;
 if(!isWalkable(map,c.cell))return builtinDecision({ok:false,code:'BLOCKED_CELL',message:'В этой клетке вода или препятствие. Прежняя задача сохранена.'});
 if(isHeroWallBlocked(w,map,c.cell))return builtinDecision({ok:false,code:'BLOCKED_CELL',message:'Эта клетка закрыта стеной. Прежняя задача сохранена.'});
 if(c.type==='set-anchor'){
  if(!findHeroPath(w,map,map.entryCells[0]!,c.cell))return builtinDecision({ok:false,code:'UNREACHABLE',message:'Нет прохода к позиции.'});
  if(!p.defenseAnchor||!sameCell(p.defenseAnchor,c.cell))delete p.attackIntent;
  p.defenseAnchor={...c.cell};
  if(w.phase==='hero-defense')p.defensePositionOrderPhaseId=w.phaseId;
  return builtinDecision({ok:true,code:'ANCHOR_SET',message:'Позиция обороны: '+formatCoordinate(c.cell)});
 }
 const task=planMove(w,p,c.cell,taskId,config);
 if(!task){if(p.position&&sameCell({x:Math.floor(p.position.x),y:Math.floor(p.position.y)},c.cell)){cancelExclusiveTask(w,p);delete p.attackIntent;delete p.defensePositionOrderPhaseId;return builtinDecision({ok:true,code:'ALREADY_THERE',message:'Вы уже в этой клетке.'});}return builtinDecision({ok:false,code:'UNREACHABLE',message:'Нет прохода к цели. Прежняя задача сохранена.'});}
 const result=replaceExclusiveTask(w,p,task);if(result!=='OK')return builtinDecision({ok:false,code:result,message:'Движение не принято; прежняя задача сохранена.'});
 leaveWatchtower(w,p);delete p.attackIntent;delete p.defensePositionOrderPhaseId;if(w.map.kind!=='td')p.defenseAnchor={...c.cell};return builtinDecision({ok:true,code:'MOVING',message:'Движение к '+formatCoordinate(c.cell)+' · '+Math.ceil(task.totalDistance/task.speedCellsPerGameSecond)+' с игрового времени.'});
 }
 const declared=config?.catalogs.actions.find(a=>a.commandType===c.type&&(c.type!=='train'||Object.hasOwn(a.output.skillRanks,c.skill)));
 const unavailable=declared?actionUnavailable(declared,p,w,!!extension):!extension?'CAPABILITY_UNAVAILABLE':null;
 if(unavailable){const detail=unavailable==='COOLDOWN'&&declared?' Осталось '+Math.ceil(((p.cooldowns[declared.id]??0)-w.gameMs)/1000)+' с игры.':unavailable==='WRONG_PHASE'&&declared?' Сейчас: '+PHASE_NAMES[w.phase]+'; доступно: '+declared.phases.map(x=>PHASE_NAMES[x]).join(', ')+'.':'';return builtinDecision({ok:false,code:unavailable,message:'Действие недоступно; проверьте фазу, уровень, открытие и время восстановления.'+detail+' Прежняя задача сохранена.'});}
 return extension?.(w,p,c,taskId)??builtinDecision({ok:false,code:'CAPABILITY_UNAVAILABLE',message:'Команда распознана; игровой обработчик ещё не подключён. Прежняя задача и ресурсы сохранены.'});
}
