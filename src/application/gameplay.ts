import {skillRequirementText,ORE_PURCHASE_COINS,ORE_SALE_COINS,type PlayerCommand,type Cell,type FortKind,type TowerKind} from '../shared/contracts.js';
import type {EngineDomainHandlers,PlayerDomainHandler,DomainIntents} from './domain-handlers.js';
import {planStationTask,campTiming,recoverCampOrders,stepCampWork,STATION_NAMES} from '../domain/camp.js';
import {actionUnavailable,shopEntranceCells,marketCells,type Decision} from './commands.js';
import {replaceExclusiveTask,taskEscrow,cancelExclusiveTask,repairTarget} from '../domain/tasks.js';
import {generateTDMap,semanticFingerprint,findPath,isWalkable,reachable,sameCell,cellOf,tdStartCells} from '../domain/map.js';
import {findHeroPath} from '../domain/hero-path.js';
import {formatCoordinate} from '../shared/coordinates.js';
import {costText} from './russian-presentation.js';
import {plainName} from './discord-table.js';
import {createHash,randomUUID} from 'node:crypto';
import {catalogItem,purchase,shopQuote,resolveEquip,equipItem,ownedItemCount,orePurchaseQuote,oreSaleQuote,sellOre} from '../domain/economy.js';
import type {NewId} from '../domain/economy.js';
import {finiteWorkOf,type FiniteTask,type ItemInstance,type MovementTask,type PlayerRecord,type RepairScope,type WorldState} from '../domain/state.js';
import {fortCost,stepConstructionWork,structureDuration} from '../domain/construction.js';
import {refreshUnlocks} from '../domain/progression.js';
import {itemEffectText,starterItemName,SELF_HEAL_CATALOG_ID,LEGACY_RATION_ID,medkitHealHp} from '../domain/config.js';
import type {GameConfig} from '../domain/config.js';
import {backfillTD,beginTDAssault,completeTDTowerTask,createTDRuntime,installTDBaseline,stepTDCombat,stepWatchtowers,tdPlayerCommand} from '../domain/td.js';
import {applyDifficultyPatch,bindThreatSchedule,collectThreatInputs,lockThreat} from '../domain/difficulty.js';
import {stepHeroDefense} from '../domain/hero.js';
import {fortPlacementError,coreRectCells} from '../domain/home-defense.js';
import {repairActionOf,canPay,damagedRepairTargets,repairFiniteTask,repairOrderPlan,stepRepairOrder} from '../domain/repair-order.js';
import {hdDefenseSlots,isDefaultDefenseAnchor} from '../domain/hd-approach.js';
import {adminGameplay} from './admin-gameplay.js';
import {settleRunOutcome} from '../domain/run-outcome.js';
import {hasMastery,MASTERY,reviveLimitFor,restoredRatioFor,repairCostFor,repairHpFor,fortMaxHpFor} from '../domain/mastery.js';
import {chooseMedicalTarget,medicalOrderRefusal,startMedicalOrder,stepMedicalOrder,inMedicalReach,startMedicalTask,completeMedicalTask,stepBleedOuts,dischargeReadyPatients,stepMedicAutomation,stepMedicWave,medicalCost,damageInterruptsChannel} from '../domain/medical.js';
import {pickupBag,planBagPickup} from '../domain/gear-rescue.js';
import {inStructureWorkReach,planMove,planMoveToNearest,startStructureWork} from '../domain/movement.js';
import {deliverEligibleStorage} from '../domain/gear-settlement.js';
import {markHDCombat,recordAction} from '../domain/wave-leaderboards.js';
import {startBattleCry,syncStonemason} from '../domain/talent-effects.js';
import {ECHO_BURST_GAME_MS,INTERPOLATION_DELAY_MS} from '../shared/shot-animation.js';
const kept=' Прежняя задача и ресурсы сохранены.';
const campCommand:PlayerDomainHandler=(w,p,c,taskId,_intents,config)=>{
 if(c.type!=='train'&&c.type!=='mine')return undefined;
 if(c.type==='train'&&p.skills[c.skill]>=config.progression.rankCap)return {ok:false,code:'RANK_CAP',message:'Достигнут максимальный ранг навыка.'+kept};
 const plan=planStationTask(w,p,c,taskId,config);
 if(!plan.ok)return {ok:false,code:plan.code,message:(plan.code==='UNREACHABLE'?'Нет прохода к станции.':plan.code==='WRONG_PHASE'?'На текущей карте нет нужной станции; тренировка и добыча идут в лагере во время подготовки.':'Действие не настроено.')+kept};
 const available=(()=>{const refund=p.task?taskEscrow(p.task):{coins:0,ore:0,medkits:0};return {coins:p.resources.coins+refund.coins,ore:p.resources.ore+refund.ore,medkits:p.resources.medkits+refund.medkits};})();
 const result=replaceExclusiveTask(w,p,plan.task);
 if(result!=='OK')return {ok:false,code:result,message:(result==='INSUFFICIENT_RESOURCES'?'Недостаточно ресурсов: нужно '+costText(plan.action.cost)+', доступно '+costText(available)+'.':'Задача не принята.')+kept,...(result==='INSUFFICIENT_RESOURCES'?{data:{required:{...plan.action.cost},available}}:{})};
 p.campOrder=c.type==='train'?{type:'train',skill:c.skill}:{type:'mine'};
 const station='«'+STATION_NAMES[plan.stationKind]+'» '+formatCoordinate(plan.stationCell);
 const timing=campTiming(w,p,p.campOrder,config);
 const work=timing.remainingGameMs===null?'Достигнут максимальный ранг.':c.type==='train'?'До следующего ранга около '+Math.ceil(timing.remainingGameMs/1000)+' с игры.':'До следующей добычи около '+Math.ceil(timing.remainingGameMs/1000)+' с игры.';
 const repeat=' Задание продолжится в следующих подготовках. В пассиве работа в 4 раза медленнее. `!отмена` снимает задание.';
 const route=plan.travel?'Путь к станции '+station+' — около '+Math.ceil(plan.travelGameMs/1000)+' с игры.':'Станция '+station+'.';
 return {ok:true,code:plan.travel?'TASK_ROUTED':'TASK_STARTED',message:plan.action.name+'. '+route+' '+work+repeat,data:{entityId:taskId}};
};
const newId:NewId=prefix=>prefix+'_'+randomUUID();
const short=(text:string)=>[...text].slice(0,64).join('');
const itemName=(config:GameConfig,i:ItemInstance)=>{const name=catalogItem(config,i.catalogId)?.name??i.catalogId;return i.starter?starterItemName(name,i.catalogId):name;};
const itemRefusal:Record<'NO_TARGET'|'FOREIGN_ITEM'|'ITEM_UNAVAILABLE',string>={NO_TARGET:'Такого своего предмета нет. `!инвентарь` — ваши предметы и ID.',FOREIGN_ITEM:'Это чужой предмет: экипировать, использовать, продавать или передавать его может только владелец; спасённое снаряжение можно лишь донести.',ITEM_UNAVAILABLE:'Предмет сейчас недоступен: он на хранении, в сумке, у спасателя, утрачен, сломан или это расходник.'};
function atShop(w:WorldState,p:PlayerRecord):boolean {
 const here=p.position&&cellOf(p.position);
 return !!here&&p.deployedMapId===w.map.id&&shopEntranceCells(w).some(cell=>sameCell(cell,here));
}
function atMarket(w:WorldState,p:PlayerRecord):boolean {
 const here=p.position&&cellOf(p.position);
 return !!here&&p.deployedMapId===w.map.id&&marketCells(w).some(cell=>sameCell(cell,here));
}
function routePurchase(w:WorldState,p:PlayerRecord,c:Extract<PlayerCommand,{type:'buy'}>,taskId:string,config:GameConfig,cells:Cell[],destination:string,goods:string):Decision {
 const move=planMoveToNearest(w,p,cells,taskId,config);
 if(!move)return {ok:false,code:'UNREACHABLE',message:'Нет прохода к '+destination+'.'+kept};
 const {type:_type,queued:_queued,...order}=c;
 move.purchase={...order,mapId:w.map.id,phaseId:w.phaseId};
 const admitted=replaceExclusiveTask(w,p,move);
 if(admitted!=='OK')return {ok:false,code:admitted,message:'Путь к '+destination+' не принят.'+kept};
 return {ok:true,code:'PURCHASE_ROUTED',message:'Герой идёт к '+destination+' на '+formatCoordinate(move.targetCell)+' и по прибытии купит '+goods+'.',data:{entityId:taskId}};
}
const buyCommand:PlayerDomainHandler=(w,p,c,taskId,intents,config)=>{
 if(c.type!=='buy')return undefined;
 if('resource' in c){
  const cells=marketCells(w);
  if(!cells.length)return {ok:false,code:'WRONG_PHASE',message:'На этой карте нет рынка; руду покупают в городе.'+kept};
  const quantity=c.quantity??1,quote=orePurchaseQuote(p,quantity);
  if(quote.code==='INVALID_QUANTITY')return {ok:false,code:quote.code,message:'Проверьте количество руды. Пример команды — `!купить-руду 10`.'+kept};
  if(quote.code==='INSUFFICIENT_RESOURCES')return {ok:false,code:quote.code,message:'Недостаточно монет для покупки руды: нужно '+quote.coins+', есть '+p.resources.coins+'.'+kept,data:{required:{coins:quote.coins,ore:0,medkits:0},available:{...p.resources}}};
  if(!atMarket(w,p))return routePurchase(w,p,c,taskId,config,cells,'рынку','руду ×'+quantity+' по '+ORE_PURCHASE_COINS+' монеты');
  p.resources.coins-=quote.coins;p.resources.ore+=quantity;
  return {ok:true,code:'PURCHASED',message:'Куплено руды: '+quantity+', потрачено монет: '+quote.coins+'. Осталось: '+costText(p.resources)+'.'};
 }
 const entry=config.catalogs.shop.find(s=>s.id===c.catalogId),definition=entry&&catalogItem(config,entry.id);
 if(!entry||!definition)return {ok:false,code:'ITEM_UNAVAILABLE',message:'Такого товара нет в магазине; `!магазин` — каталог и ID.'+kept};
 const quote=shopQuote(w,p,entry,config,c.quantity),refusal=quote.code;
 if(refusal==='INVALID_QUANTITY')return {ok:false,code:refusal,message:(entry.id===SELF_HEAL_CATALOG_ID?'Слишком большое количество аптечек для одной покупки.':'Количество можно указать при покупке аптечек: `!купить аптечка 15`.')+kept};
 if(refusal==='LOCKED_ITEM'){const unlock=entry.requiredUnlock===null?undefined:config.progression.unlocks.find(u=>u.id===entry.requiredUnlock);return {ok:false,code:'LOCKED_ITEM',message:'«'+entry.name+'»: покупка пока закрыта — '+(p.level<entry.requiredLevel?'нужен уровень '+entry.requiredLevel+' (сейчас '+p.level+')':entry.requiredSkill&&p.skills[entry.requiredSkill.skill]<entry.requiredSkill.rank?'требуется '+skillRequirementText(entry.requiredSkill)+' (сейчас '+p.skills[entry.requiredSkill.skill]+')':unlock?'нужно открытие «'+unlock.name+'»':'открытие не настроено')+'.'+kept};}
 if(refusal==='CAPACITY_EXCEEDED')return {ok:false,code:'CAPACITY_EXCEEDED',message:'Нет места: у вас уже '+ownedItemCount(w,p.id)+' предметов (максимум '+config.gear.maxOwnedItems+'); вещи на хранении, в сумках и у спасателей тоже считаются.'+kept};
 if(refusal==='INSUFFICIENT_RESOURCES')return {ok:false,code:'INSUFFICIENT_RESOURCES',message:'Недостаточно ресурсов для «'+entry.name+'»: нужно '+costText(quote.cost)+', доступно '+costText(p.resources)+'.'+kept,data:{required:quote.cost,available:{...p.resources}}};
 if(!atShop(w,p))return routePurchase(w,p,c,taskId,config,shopEntranceCells(w),'лавке','«'+entry.name+'»'+(c.quantity===undefined?'':' ×'+c.quantity));
 const unlocked=refreshUnlocks(p,config).map(e=>config.progression.unlocks.find(u=>u.id===e.id)?.name??e.id);
 const bought=purchase(w,p,entry,config,intents.custodyInserts,newId,c.quantity);
 // run28 B: a bought weapon or armor goes on at once; the previous occupant of its slot returns to inventory.
 const boughtItem=bought.itemId!==null&&(definition.category==='weapon'||definition.category==='armor')?w.items.find(i=>i.id===bought.itemId):undefined;
 const previous=boughtItem?equipItem(w,p,boughtItem,config,intents.custodyInserts,newId):null,effect=boughtItem?itemEffectText(config,definition.id):'';
 const next=boughtItem?' Экипировано сразу.'+(previous?' В инвентарь: '+itemName(config,previous)+' (ID `'+previous.id+'`).':'')+(effect?' '+effect:''):bought.itemId!==null?' Экипировать: `!экипировать '+bought.itemId+'`.':' Аптечек: '+p.resources.medkits+'. Себе: `!аптечка` или `!лечиться`; союзнику: `!помочь`, `!лечить` (медик).';
 return {ok:true,code:'PURCHASED',message:'Куплено: '+entry.name+(c.quantity!==undefined?' ×'+c.quantity:'')+(bought.itemId?' (ID `'+bought.itemId+'`)':'')+' за '+costText(quote.cost)+'. Осталось: '+costText(p.resources)+'.'+next+(unlocked.length?' Открыто: '+unlocked.join(', ')+'.':''),...(bought.itemId?{data:{itemId:bought.itemId}}:{})};
};
// Selling ore at the town market: the hero sells on arrival at a market cell; without a number he sells all his free ore.
const sellCommand:PlayerDomainHandler=(w,p,c,taskId,_intents,config)=>{
 if(c.type!=='sell')return undefined;
 const cells=marketCells(w);
 if(!cells.length)return {ok:false,code:'WRONG_PHASE',message:'На этой карте нет рынка; руду продают в городе.'+kept};
 const quote=oreSaleQuote(p,c.quantity);
 if(quote.code==='INVALID_QUANTITY')return {ok:false,code:'INVALID_QUANTITY',message:'Укажите количество руды целым числом: `!продать руда 10`.'+kept};
 if(quote.code==='INSUFFICIENT_RESOURCES')return {ok:false,code:'INSUFFICIENT_RESOURCES',message:(quote.available?'Недостаточно руды: нужно '+c.quantity+', есть '+quote.available+'.':'Нет руды для продажи. Добыть: `!руда`.')+kept,data:{required:{coins:0,ore:c.quantity??1,medkits:0},available:{...p.resources}}};
 if(!atMarket(w,p)){
  const move=planMoveToNearest(w,p,cells,taskId,config);
  if(!move)return {ok:false,code:'UNREACHABLE',message:'Нет прохода к рынку.'+kept};
  move.sale={...(c.quantity===undefined?{}:{quantity:c.quantity}),mapId:w.map.id,phaseId:w.phaseId};
  const admitted=replaceExclusiveTask(w,p,move);
  if(admitted!=='OK')return {ok:false,code:admitted,message:'Путь к рынку не принят.'+kept};
  return {ok:true,code:'SALE_ROUTED',message:'Герой идёт на рынок на '+formatCoordinate(move.targetCell)+' и по прибытии продаст '+(c.quantity===undefined?'всю руду':c.quantity+' руды')+' по '+ORE_SALE_COINS+' монеты.',data:{entityId:taskId}};
 }
 const sold=sellOre(p,c.quantity);
 return {ok:true,code:'SOLD',message:'Продано руды: '+sold.quantity+', получено монет: '+sold.coins+'. Осталось: '+costText(p.resources)+'.'};
};
const completePurchase:NonNullable<EngineDomainHandlers['purchaseArrival']>=(w,p,t,intents,config)=>{
 if(t.sale){
  const decision=atMarket(w,p)?sellCommand(w,p,{type:'sell',resource:'ore',...(t.sale.quantity===undefined?{}:{quantity:t.sale.quantity})},t.id,intents,config):undefined;
  intents.taskNotices?.push({playerId:p.id,taskId:t.id,message:decision?.ok?decision.message:'Продажа не состоялась. '+(decision?.message.replace(kept,'')??'Рынок сейчас недоступен.')});
  return;
 }
 const order=t.purchase,action=config.catalogs.actions.find(a=>a.commandType==='buy');
 if(!order)return;
 const {mapId:_mapId,phaseId:_phaseId,...request}=order;
 const ore='resource' in request;
 const decision=action&&(ore?atMarket(w,p):atShop(w,p))&&!actionUnavailable(action,p,w,true)
  ?buyCommand(w,p,{type:'buy',...request},t.id,intents,config)
  :undefined;
 intents.taskNotices?.push({playerId:p.id,taskId:t.id,message:decision?.ok?decision.message:'Покупка не состоялась. '+(decision?.message.replace(kept,'')??(ore?'Рынок сейчас недоступен.':'Лавка сейчас недоступна.'))});
};
// Owner-only equip in any phase for an alive deployed hero; the previous slot occupant returns to inventory.
const equipCommand:PlayerDomainHandler=(w,p,c,_taskId,intents,config)=>{
 if(c.type!=='equip')return undefined;
 const r=resolveEquip(w,p,c.selector,config);
 if(!r.ok){
  if(r.code==='LOCKED_ITEM'){
   const required=config.catalogs.shop.find(entry=>entry.id==='railgun')?.requiredSkill;
   return {ok:false,code:r.code,message:'Для экипировки рельсотрона нужен '+(required?skillRequirementText(required):'требуемый ранг стрельбы')+'.'+kept};
  }
  return r.code==='AMBIGUOUS_TARGET'?{ok:false,code:r.code,message:'Подходят несколько своих предметов; укажите ID:\n'+r.targets.slice(0,10).map(i=>'`'+i.id+'`').join('\n')+(r.targets.length>10?'\nи ещё '+(r.targets.length-10):'')+'\n'+kept.trim(),data:{targets:r.targets.slice(0,250).map(i=>({id:i.id,name:short(itemName(config,i))}))}}:{ok:false,code:r.code,message:itemRefusal[r.code]+kept};
 }
 const effect=itemEffectText(config,r.item.catalogId),tail=effect?' '+effect:'';
 if(r.already)return {ok:true,code:'ALREADY_EQUIPPED',message:'Уже экипировано: '+itemName(config,r.item)+' (ID `'+r.item.id+'`).'+tail,data:{itemId:r.item.id}};
 const previous=equipItem(w,p,r.item,config,intents.custodyInserts,newId);
 return {ok:true,code:'EQUIPPED',message:'Экипировано: '+itemName(config,r.item)+' (ID `'+r.item.id+'`).'+(previous?' В инвентарь: '+itemName(config,previous)+' (ID `'+previous.id+'`).':'')+tail,data:{itemId:r.item.id}};
};
// Self-use runs as a finite heal with its own escrow and can coexist with treatment from another hero.
const useCommand:PlayerDomainHandler=(w,p,c,taskId,_intents,config)=>{
 if(c.type!=='use-consumable')return undefined;
 if((c.catalogId!==SELF_HEAL_CATALOG_ID&&c.catalogId!==LEGACY_RATION_ID)||catalogItem(config,SELF_HEAL_CATALOG_ID)?.category!=='consumable')
  return {ok:false,code:'ITEM_UNAVAILABLE',message:'Этот предмет нельзя применить командой.'+kept};
 const started=startMedicalTask(w,p,'heal',p,taskId,config);
 if(!started.ok){
  const price=config.catalogs.shop.find(s=>s.id===SELF_HEAL_CATALOG_ID);
  const text=started.code==='INSUFFICIENT_RESOURCES'?'Нет аптечек'+(price?' · `!купить аптечка` за '+costText(price.cost):'')+'.':
   started.code==='FULL_HEALTH'?'Здоровье уже полное.':medicalRefusalText(started.code,config,'heal');
  return {ok:false,code:started.code==='INSUFFICIENT_RESOURCES'?'ITEM_UNAVAILABLE':started.code==='FULL_HEALTH'?'NO_TARGET':started.code,message:text+kept};
 }
 const seconds=Math.ceil((started.task.dueGameMs-w.gameMs)/1000);
 return {ok:true,code:started.already?'ALREADY_ACTIVE':'TASK_STARTED',message:'Самолечение · '+seconds+' с игры · до +'+medkitHealHp(config.gear.rationHp,p.skills.medicine)+' HP.',data:{entityId:started.task.id}};
};
function stepSelfHealOrder(w:WorldState,p:PlayerRecord,config:GameConfig,taskId?:string):boolean {
 if(!p.selfHealOrder||p.task?.kind==='heal'&&p.task.targetId===p.id)return false;
 const action=config.catalogs.actions.find(a=>a.commandType==='use-consumable');
 if(!action||!p.joined||p.lifeState!=='alive'||p.hp>=p.maxHp||p.resources.medkits===0){delete p.selfHealOrder;return true;}
 if(actionUnavailable(action,p,w,true))return false;
 const task=p.task,campTask=task?.kind==='move'?task.then:task;
 const workingAtCamp=!!p.campOrder&&campTask?.kind===p.campOrder.type;
 const roleMove=task?.kind==='move'&&task.id.startsWith('role_');
 if(!taskId&&(p.medicalOrder||task&&!workingAtCamp&&!roleMove))return false;
 return startMedicalTask(w,p,'heal',p,taskId??'task_'+randomUUID(),config).ok;
}
const selfHealOrderCommand:PlayerDomainHandler=(w,p,c,taskId,_intents,config)=>{
 if(c.type!=='self-heal-order')return undefined;
 if(!config.catalogs.actions.some(a=>a.commandType==='use-consumable'))return {ok:false,code:'CAPABILITY_UNAVAILABLE',message:'Лечение аптечками не настроено.'+kept};
 if(p.resources.medkits===0)return {ok:false,code:'ITEM_UNAVAILABLE',message:'Нет аптечек. Купить запас: `!купить аптечка 15`.'+kept};
 if(p.hp>=p.maxHp)return {ok:false,code:'NO_TARGET',message:'Здоровье уже полное.'+kept};
 p.selfHealOrder=true;
 stepSelfHealOrder(w,p,config,taskId);
 return {ok:true,code:'SELF_HEAL_ORDER_SET',message:'Аптечки будут применяться до полного HP или конца запаса. Остановить лечение можно командой `!отмена`.'};
};
// Refusals leave the previous order, task and resources intact.
function startRepairOrder(w:WorldState,p:PlayerRecord,scope:RepairScope,config:GameConfig):ReturnType<PlayerDomainHandler>{
 const action=repairActionOf(config);if(!action)return {ok:false,code:'CAPABILITY_UNAVAILABLE',message:'Ремонт не настроен.'+kept};
 const unavailable=actionUnavailable(action,p,w,true);
 if(unavailable)return {ok:false,code:unavailable,message:(unavailable==='NOT_ALIVE'?'Действие требует живого героя.':unavailable==='NOT_DEPLOYED'?'Герой не развёрнут.':'Ремонт сейчас недоступен.')+kept};
 if(p.deployedMapId!==w.homeMap.id||w.map.id!==w.homeMap.id)return {ok:false,code:'NOT_DEPLOYED',message:'Герой не развёрнут на домашней карте.'+kept};
 const wallsOnly=scope==='walls';
 if(!damagedRepairTargets(w,scope).length)return {ok:false,code:'FULL_HEALTH',message:(wallsOnly?'Все стены целы.':'На заставе всё цело.')+kept};
 const plan=repairOrderPlan(w,p,scope);
 if(!plan)return {ok:false,code:'UNREACHABLE',message:(wallsOnly?'До повреждённых стен нет прохода.':'До целей ремонта нет прохода.')+kept};
 const refund=p.task?taskEscrow(p.task):{coins:0,ore:0,medkits:0},available={coins:p.resources.coins+refund.coins,ore:p.resources.ore+refund.ore,medkits:p.resources.medkits+refund.medkits};
 const cycleCost=repairCostFor(p,action.cost,config);
 if(!(['coins','ore','medkits'] as const).every(k=>available[k]>=cycleCost[k]))return {ok:false,code:'INSUFFICIENT_RESOURCES',message:'Недостаточно ресурсов для ремонта: нужно '+costText(cycleCost)+', доступно '+costText(available)+'.'+kept,data:{required:{...cycleCost},available}};
 const saved={task:p.task,resources:{...p.resources},reservations:w.reservations,order:p.repairOrder,pickup:p.pickupOrder};
 cancelExclusiveTask(w,p);p.repairOrder={target:scope};
 stepRepairOrder(w,p,config,()=>'task_'+randomUUID());
 if(!p.repairOrder){
  p.task=saved.task;p.resources=saved.resources;w.reservations=saved.reservations;
  if(saved.order)p.repairOrder=saved.order;
  if(saved.pickup)p.pickupOrder=saved.pickup;
  return {ok:false,code:'UNREACHABLE',message:'Не удалось начать ремонт.'+kept};
 }
 const target=plan.target;
 return {ok:true,code:'TASK_STARTED',message:(wallsOnly?'Ремонт стен':'Ремонт заставы')+': начинаю с '+formatCoordinate(target.cell)+' (HP '+target.hp+'/'+target.maxHp+'). Дальше — следующая повреждённая цель, пока хватает ресурсов. !отмена — стоп.'};
}
const dismantleFort:PlayerDomainHandler=(w,p,c,taskId,_intents,config)=>{
 if(c.type!=='dismantle-fort')return undefined;
 if(w.phase!=='preparation')return {ok:false,code:'WRONG_PHASE',message:'Разбор укреплений доступен в лагере во время подготовки.'+kept};
 const fort=w.forts.find(f=>f.id===c.fortId&&f.mapId===w.map.id&&sameCell(f.cell,c.cell));
 if(!fort||fort.ownerId!==p.id)return {ok:false,code:'INVALID_TARGET',message:'В этой клетке нет выбранного вами укрепления.'+kept};
 const pending=finiteWorkOf(p.task);
 if(pending?.kind==='dismantle'&&pending.targetId===fort.id)return {ok:false,code:'TASK_ALREADY_STARTED',message:'Это укрепление уже разбирается.'};
 const def=config.catalogs.forts.find(f=>f.kind===fort.kind);
 if(!def)return {ok:false,code:'CAPABILITY_UNAVAILABLE',message:'Разбор этого укрепления не настроен.'+kept};
 const zero={coins:0,ore:0,medkits:0},paid=fort.buildCost??(fort.id.startsWith('fort_admin_')?zero:def.cost);
 const refund={coins:Math.floor(paid.coins/2),ore:Math.floor(paid.ore/2),medkits:Math.floor(paid.medkits/2)};
 const duration=structureDuration(def.durationGameMs,p,config),reservationId='reserve_'+taskId;
 const task:FiniteTask={id:taskId,kind:'dismantle',targetCell:{...fort.cell},targetId:fort.id,startedGameMs:w.gameMs,dueGameMs:w.gameMs+duration,mapId:w.map.id,phaseId:w.phaseId,escrow:zero,reservations:[reservationId],output:{resources:refund,xp:0,skillRanks:{}}};
 const admission=startStructureWork(w,p,task,config,[{id:reservationId,taskId,playerId:p.id,mapId:w.map.id,cell:null,targetId:fort.id}]);
 if(admission!=='OK')return {ok:false,code:admission,message:(admission==='UNREACHABLE'?'До укрепления нет прохода.':'Разбор не начат.')+kept};
 const travelling=p.task?.kind==='move';
 return {ok:true,code:travelling?'TASK_ROUTED':'TASK_STARTED',message:(travelling?'Герой идёт к месту разбора: ':'Разбор начат: ')+def.name+', '+Math.ceil(duration/1000)+' с игры. '+(Object.values(refund).some(Boolean)?'Возврат после разбора: '+costText(refund)+'.':'Возврат ресурсов: 0.'),data:{entityId:taskId}};
};
function completeDismantle(w:WorldState,p:PlayerRecord,task:FiniteTask):void {
 const fort=w.forts.find(f=>f.id===task.targetId&&f.ownerId===p.id&&f.mapId===w.map.id&&task.targetCell&&sameCell(f.cell,task.targetCell));
 if(!fort)return;
 for(const hero of w.players){
  const repair=finiteWorkOf(hero.task);
  if(repair?.kind==='repair'&&repair.targetId===fort.id)cancelExclusiveTask(w,hero);
 }
 w.forts=w.forts.filter(f=>f!==fort);
 delete w.counters['hd_sentry_'+fort.id];
 delete w.counters['hd_fort_'+fort.id];
 for(const k of ['coins','ore','medkits'] as const)p.resources[k]+=task.output.resources[k];
}

export const hdBuildCommand:PlayerDomainHandler=(w,p,c,taskId,_intents,config)=>{
 if(c.type!=='build-fort'&&c.type!=='repair')return undefined;
 if(!['preparation','hero-defense'].includes(w.phase))return {ok:false,code:'WRONG_PHASE',message:'Действие доступно в подготовке и обороне героев.'+kept};
 if(!p.position)return {ok:false,code:'NOT_DEPLOYED',message:'Герой не развёрнут.'+kept};
 if(c.type==='build-fort'){
  const def=config.catalogs.forts.find(f=>f.kind===c.kind);if(!def)return {ok:false,code:'INVALID_TARGET',message:'Неизвестное укрепление.'+kept};
  const placementError=fortPlacementError(w,c.cell);if(placementError)return {ok:false,code:placementError,message:placementError==='OCCUPIED_CELL'?'Место уже занято или зарезервировано.'+kept:'Здесь нет безопасного места для укрепления.'+kept};
  const action=config.catalogs.actions.find(a=>a.commandType==='build-fort');if(!action)return {ok:false,code:'CAPABILITY_UNAVAILABLE',message:'Строительство укреплений не настроено.'+kept};
  if(w.forts.some(f=>sameCell(f.cell,c.cell))||w.reservations.some(r=>r.cell&&sameCell(r.cell,c.cell)))return {ok:false,code:'OCCUPIED_CELL',message:'Место уже занято или зарезервировано.'+kept};
  const duration=structureDuration(def.durationGameMs,p,config),cost=fortCost(def.cost,p,w.phase);
  const reservationId='reserve_'+taskId,task:FiniteTask={id:taskId,kind:'fortify',targetCell:{...c.cell},targetId:null,startedGameMs:w.gameMs,dueGameMs:w.gameMs+duration,mapId:w.map.id,phaseId:w.phaseId,escrow:cost,reservations:[reservationId],output:{resources:{coins:0,ore:0,medkits:0},xp:0,skillRanks:{}},fort:{kind:c.kind}},admission=startStructureWork(w,p,task,config,[{id:reservationId,taskId,playerId:p.id,mapId:w.map.id,cell:{...c.cell},targetId:null}]);
  if(admission==='UNREACHABLE')return {ok:false,code:admission,message:'До места строительства нет прохода.'+kept};
  return admission==='OK'?{ok:true,code:'TASK_STARTED',message:(p.task?.kind==='move'?'Герой идёт к месту строительства: ':'Строительство начато: ')+def.name+', '+Math.ceil(duration/1000)+' с игры. Резерв: '+costText(cost)+'. Отмена возвращает резерв.',data:{entityId:taskId}}:{ok:false,code:admission,message:'Строительство не принято; прежняя задача и ресурсы сохранены.'+kept};
 }
 const selector=c.target;
 if(selector===undefined||selector==='wall')return startRepairOrder(w,p,selector==='wall'?'walls':'all',config);
 const target=selector==='core'||coreRectCells(w.homeMap).some(cell=>sameCell(cell,selector))?w.core:
  w.walls.find(wall=>sameCell(wall.cell,selector))??w.forts.find(fort=>sameCell(fort.cell,selector));
 if(!target)return {ok:false,code:'INVALID_TARGET',message:'В этой клетке нет цели для ремонта.'+kept};
 const action=config.catalogs.actions.find(a=>a.commandType==='repair');if(!action)return {ok:false,code:'CAPABILITY_UNAVAILABLE',message:'Ремонт не настроен.'+kept};
 if(target.hp>=target.maxHp)return {ok:false,code:'FULL_HEALTH',message:'Цель ремонта уже цела.'+kept};
 const task=repairFiniteTask(w,p,target,taskId,action,config);
 const admission=startStructureWork(w,p,task,config);
 if(admission==='UNREACHABLE')return {ok:false,code:admission,message:'До цели ремонта нет прохода.'+kept};
 return admission==='OK'?{ok:true,code:'TASK_STARTED',message:(p.task?.kind==='move'?'Герой идёт к цели ремонта. ':'Ремонт начат. ')+'Каждый цикл занимает '+(task.dueGameMs-task.startedGameMs)/1000+' с игры. Циклы идут до полной починки, пока хватает ресурсов. !отмена возвращает резерв текущего цикла.',data:{entityId:taskId}}:{ok:false,code:admission,message:'Ремонт не принят; прежняя задача и ресурсы сохранены.'+kept};
};
// run28 C4: `!башня огонь Р10-Р13`, `!укрепление баррикада К2-К24`: the cells of a straight line, inclusive, in order from a to b.
export function lineCells(a:Cell,b:Cell):Cell[] {const dx=Math.sign(b.x-a.x),dy=Math.sign(b.y-a.y),n=Math.max(Math.abs(b.x-a.x),Math.abs(b.y-a.y));return Array.from({length:n+1},(_,i)=>({x:a.x+dx*i,y:a.y+dy*i}));}
type LineKind={type:'build-tower';kind:TowerKind}|{type:'build-fort';kind:FortKind}|{type:'upgrade-tower'};
type LineCommand=LineKind&{cell:Cell;toCell?:Cell;cells?:Cell[]};
// A cell that cannot take the building (INVALID_TARGET: spawn column, wall, core) is skipped like an occupied one; only hero, phase and resource refusals stop the order.
const LINE_STOP=['WRONG_PHASE','NOT_ALIVE','NOT_DEPLOYED','INSUFFICIENT_RESOURCES','TOWER_LIMIT','CAPABILITY_UNAVAILABLE','INVALID_TOWER'];
const lineDef=(config:GameConfig,k:LineKind)=>{
 if(k.type==='upgrade-tower')return {name:'улучшение башен'};
 if(k.type==='build-tower'){const t=config.catalogs.towers.find(x=>x.kind===k.kind);return t?{name:t.name}:undefined;}
 const f=config.catalogs.forts.find(x=>x.kind===k.kind);return f?{name:f.name}:undefined;
};
// One cell through the single-cell handler; both refuse before they mutate, so no capability undo is wrapped around them.
const lineSingle=(w:WorldState,p:PlayerRecord,k:LineKind,cell:Cell,id:string,intents:DomainIntents,config:GameConfig):Decision=>{
 const d=k.type==='upgrade-tower'?tdPlayerCommand(w,p,{type:'upgrade-tower',cell},id,config):k.type==='build-tower'?tdPlayerCommand(w,p,{type:'build-tower',kind:k.kind,cell},id,config):hdBuildCommand(w,p,{type:'build-fort',kind:k.kind,cell},id,intents,config);
 return d??{ok:false,code:'INVALID_TARGET',message:'Строительство не принято.'+kept};
};
// Walks the cells in order: the first ok decision starts the build; a stop code is returned at once; any other refusal is skipped.
const walkLine=(w:WorldState,p:PlayerRecord,k:LineKind,cells:Cell[],idFor:(i:number)=>string,intents:DomainIntents,config:GameConfig):{index:number;decision:Decision|null;stop:Decision|null;skipped:string[]}=>{
 const skipped:string[]=[];
 for(let i=0;i<cells.length;i++){
  const d=lineSingle(w,p,k,cells[i]!,idFor(i),intents,config);
  if(d.ok)return {index:i,decision:d,stop:null,skipped};
  if(LINE_STOP.includes(d.code))return {index:i,decision:null,stop:d,skipped};
  skipped.push(formatCoordinate(cells[i]!));
 }
 return {index:-1,decision:null,stop:null,skipped};
};
const buildLineCommand:PlayerDomainHandler=(w,p,c,taskId,intents,config)=>{
 if(c.type!=='build-tower'&&c.type!=='build-fort'&&!(c.type==='upgrade-tower'&&c.cells))return undefined;
 const line=c as LineCommand;if(!line.toCell&&!line.cells)return undefined;
 const k=(line.type==='upgrade-tower'?{type:'upgrade-tower'}:{type:line.type,kind:line.kind}) as LineKind,cells=line.cells?line.cells.map(p=>({x:p.x,y:p.y})):lineCells(line.cell,line.toCell!);
 const walk=walkLine(w,p,k,cells,i=>i===0?taskId:'task_'+randomUUID(),intents,config);
 if(walk.stop)return walk.stop;
 if(!walk.decision)return line.type==='upgrade-tower'?{ok:false,code:'NO_TOWER',message:'Ни одну из выбранных башен сейчас нельзя улучшить: '+walk.skipped.join(', ')+'.'+kept}:{ok:false,code:'NO_BUILDABLE_CELL',message:'В ряду нет клетки, где можно строить: '+walk.skipped.join(', ')+'.'+kept};
 const started=walk.decision,startedCell=cells[walk.index]!,rest=cells.slice(walk.index+1),def=lineDef(config,k),work=finiteWorkOf(p.task)!;
 const cost=work.escrow,duration=work.dueGameMs-work.startedGameMs;
 const perKind=(['coins','ore','medkits'] as const).filter(key=>cost[key]>0).map(key=>Math.floor(p.resources[key]/cost[key]));
 const more=Math.min(rest.length,...perKind);
 if(rest.length)p.buildOrder=line.type==='upgrade-tower'?{command:'upgrade-tower',cells:rest,mapId:w.map.id,total:cells.length}:{command:line.type,kind:line.kind,cells:rest,mapId:w.map.id,total:cells.length};else delete p.buildOrder;
 const head=line.type==='upgrade-tower'?'Пачка улучшений: башен '+cells.length:line.cells?'Пачка строительства: '+(def?.name??'')+', клеток '+cells.length:'Ряд строительства: '+(def?.name??'')+' '+formatCoordinate(line.cell)+'–'+formatCoordinate(line.toCell!)+', клеток '+cells.length;
 const tail=line.type==='upgrade-tower'?' Остальные башни улучшаются по очереди, пока хватает ресурсов; `!отмена` — стоп.':' Остальные клетки строятся по очереди, пока хватает ресурсов; `!отмена` — стоп.';
 return {...started,message:head+'. Сейчас: '+formatCoordinate(startedCell)+' ('+Math.ceil(duration/1000)+' с игры).'+(walk.skipped.length?' Пропущено: '+walk.skipped.join(', ')+'.':'')+' Ресурсов хватит ещё примерно на '+more+'.'+tail};
};
// run28 C5: a line order walks on one cell at a time while the hero is free; a stop refusal, a lost map, life or deployment ends it.
export function stepBuildOrder(w:WorldState,p:PlayerRecord,config:GameConfig):boolean {
 const order=p.buildOrder;if(!order)return false;
 if(w.map.id!==order.mapId||!p.deployed||p.lifeState!=='alive'){delete p.buildOrder;return true;}
 if(p.task&&!(p.task.kind==='move'&&p.task.id.startsWith('role_')))return false;
 if(p.task)cancelExclusiveTask(w,p);
 const walk=walkLine(w,p,(order.command==='upgrade-tower'?{type:'upgrade-tower'}:{type:order.command,kind:order.kind}) as LineKind,order.cells,()=>'task_'+randomUUID(),{custodyInserts:[]},config);
 if(walk.stop||!walk.decision){delete p.buildOrder;return true;}
 const rest=order.cells.slice(walk.index+1);
 if(rest.length)p.buildOrder={...order,cells:rest};else delete p.buildOrder;
 return true;
}
function completeRepair(w:WorldState,p:WorldState['players'][number],task:FiniteTask,intents:DomainIntents,config:GameConfig):void {
 const target=repairTarget(w,task.targetId);
 if(!target||target.hp>=target.maxHp){
  for(const k of ['coins','ore','medkits'] as const)p.resources[k]+=task.escrow[k];
  return;
 }
 target.hp=Math.min(target.maxHp,target.hp+repairHpFor(w.phase,p,config));recordAction(w,p.id,config.progression.actionXp?.repair??0);
 if(target.hp===target.maxHp)return;
 const action=config.catalogs.actions.find(a=>a.commandType==='repair');
 if(!action||actionUnavailable(action,p,w,true))return;
 if(p.repairOrder){
  if(p.position&&inStructureWorkReach(p.position,target.cell)&&canPay(p,repairCostFor(p,action.cost,config))){
   replaceExclusiveTask(w,p,repairFiniteTask(w,p,target,'task_'+randomUUID(),action,config));
  }
  return;
 }
 const selector=target===w.core?'core':target.cell;
 hdBuildCommand(w,p,{type:'repair',target:selector},'task_'+randomUUID(),intents,config);
}
function phaseActionAllowed(config:GameConfig,actionId:string|undefined,commandType:string):boolean {
 const action=config.catalogs.actions.find(a=>a.id===actionId)??config.catalogs.actions.find(a=>a.commandType===commandType);
 return !!action&&action.phases.includes('td-build')&&action.phases.includes('td-assault');
}
const finiteTaskCommandType:Partial<Record<FiniteTask['kind'],string>>={build:'build-tower',upgrade:'upgrade-tower',fortify:'build-fort'};
function nextPhaseId():string{return 'phase_'+randomUUID();}
function initializeGameplayWorld(w:WorldState,_intents:DomainIntents,config:GameConfig):boolean {
 let changed=false;
 // Keep the charge and start time of heals saved under the previous balance.
 for(const p of w.players){
  const task=p.task;
  if(task?.kind!=='heal')continue;
  const dueGameMs=task.startedGameMs+config.tasks.healGameMs;
  if(task.dueGameMs!==dueGameMs){task.dueGameMs=dueGameMs;changed=true;}
 }
 if(w.phase==='preparation'&&w.phaseDueGameMs===null){w.phaseStartedGameMs=w.gameMs;w.phaseDueGameMs=w.gameMs+config.phases.preparationGameMs;changed=true;}
 else if(w.phase==='td-build'&&w.phaseDueGameMs===null){w.phaseStartedGameMs=w.gameMs;w.phaseDueGameMs=w.gameMs+config.phases.tdBuildGameMs;changed=true;}
 if(w.map.kind==='td'&&!w.lastTDSemanticFingerprint){w.lastTDSemanticFingerprint=semanticFingerprint(w.map);changed=true;}
 if(backfillTD(w,config))changed=true;
 if(w.map.kind==='td'&&w.tdRuntime&&!w.tdBaseline){installTDBaseline(w);changed=true;}
 return changed;
}
export function advanceGameplayPhase(w:WorldState,config:GameConfig):boolean {
 if(w.phaseDueGameMs===null||w.gameMs<w.phaseDueGameMs)return false;
 if(w.phase==='preparation'){
  const oldMap=w.map;for(const p of w.players){cancelExclusiveTask(w,p);delete p.repairOrder;delete p.buildOrder;}w.reservations=[];
  const eligible=w.players.filter(p=>p.joined&&p.deployed&&p.lifeState==='alive'&&p.eligibleWaveId===w.waveId&&p.excludedWaveId!==w.waveId&&p.deployedMapId===oldMap.id);
  const nextWaveConfig=w.pendingDifficulty?applyDifficultyPatch(config,w.pendingDifficulty):config,threatInputs=collectThreatInputs(w,nextWaveConfig);
  const counter=(w.counters.tdMap??0)+1;w.counters.tdMap=counter;const identity=createHash('sha256').update(JSON.stringify([w.runId,w.waveId,counter])).digest('hex'),seed='td-seed-'+identity,mapId=`td_${identity}`;
  const previous=w.lastTDSemanticFingerprint??(oldMap.kind==='td'?semanticFingerprint(oldMap):undefined),map=generateTDMap(seed,config,previous,mapId);
  w.map=map;w.lastTDSemanticFingerprint=semanticFingerprint(map);w.phase='td-build';w.phaseId=nextPhaseId();w.phaseStartedGameMs=w.gameMs;w.phaseDueGameMs=w.gameMs+config.phases.tdBuildGameMs;
  const ordered=[...eligible].sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0),starts=tdStartCells(map,ordered.length);
  for(const p of w.players){
   if(eligible.includes(p)){const cell=starts[ordered.indexOf(p)]!;p.deployed=true;p.deployedMapId=map.id;p.position={x:cell.x+.5,y:cell.y+.5};p.anchor={...cell};p.motionEpoch++;}
   else {p.deployed=false;p.deployedMapId=null;p.position=null;p.anchor=null;}
  }
  // 9.6 D9: Каменщик follows the squad that goes into battle (a holder may have left during Preparation).
  syncStonemason(w,config);
  lockThreat(w,nextWaveConfig,threatInputs);delete w.pendingDifficulty;w.tdRuntime=createTDRuntime(w,config);bindThreatSchedule(w,w.tdRuntime,config);installTDBaseline(w);
  return true;
 }
 if(w.phase==='td-build'){
  const previousId=w.phaseId,nextId=nextPhaseId();w.phase='td-assault';w.phaseId=nextId;w.phaseStartedGameMs=w.gameMs;w.phaseDueGameMs=null;
  const healAllowed=phaseActionAllowed(config,undefined,'heal');
  for(const p of w.players){
   delete p.towerOrder;
   if(healAllowed&&p.medicalOrder?.kind==='heal'&&p.medicalOrder.phaseId===previousId)p.medicalOrder.phaseId=nextId;
   const task=p.task;if(!task)continue;
   const work=finiteWorkOf(task);
   if(work){
    if(phaseActionAllowed(config,undefined,finiteTaskCommandType[work.kind]??work.kind))work.phaseId=nextId;
    else cancelExclusiveTask(w,p);
   }else if(task.kind==='move'&&task.then){
    if(phaseActionAllowed(config,task.then.actionId,task.then.kind))task.then.phaseId=nextId;
    else cancelExclusiveTask(w,p);
   }
  }
  beginTDAssault(w);
  return true;
 }
 return false;
}

function mortarEchoInProgress(w:WorldState):boolean {
 if(w.phase!=='td-assault'||w.enemies.length)return false;
 if(w.pendingShots?.some(shot=>shot.style==='mortar'&&shot.towerLevel===3))return true;
 // Keep the TD map available to spectators through the burst on their delayed render clock.
 const lastEcho=w.tdRuntime?.lastMortarEchoGameMs;
 const visibleFor=ECHO_BURST_GAME_MS+INTERPOLATION_DELAY_MS*w.speed;
 return lastEcho!==undefined&&w.gameMs<lastEcho+visibleFor;
}

export function completeTDAssault(w:WorldState,config:GameConfig):boolean {
 const runtime=w.tdRuntime;if(w.phase!=='td-assault'||w.map.kind!=='td'||!runtime||!w.tdBaseline||runtime.stage!=='assault'||runtime.phaseId!==w.phaseId||runtime.mapId!==w.map.id||runtime.runId!==w.runId||runtime.waveId!==w.waveId||w.tdBaseline.scheduleIdentity!==runtime.scheduleIdentity)return false;
 const combined=[...runtime.schedule,...(runtime.adminSchedule??[])];
 if(!w.enemySchedule.length||w.enemySchedule.length!==combined.length||w.enemySchedule.length>250||w.enemies.length||w.enemySchedule.some((e,i)=>!['killed','leaked','admin-resolved'].includes(e.outcome)||combined[i]?.id!==e.id||combined[i]?.kind!==e.kind||combined[i]?.routeId!==e.routeId||e.dueGameMs!==(runtime.scheduleBaseGameMs??runtime.assaultStartedGameMs!)+combined[i]!.dueOffsetGameMs))return false;
 const baseline=w.tdBaseline,sourceMapId=w.map.id,home=structuredClone(w.homeMap);home.kind='outpost';const terminalOutcomes=w.enemySchedule.map(e=>({id:e.id,status:e.outcome as 'killed'|'leaked'|'admin-resolved'})),leaks=w.enemySchedule.filter(e=>e.outcome==='leaked').flatMap(e=>{const leak=w.leaks.find(x=>x.id===e.id);return leak?[leak]:[]}),eventId='tdhand_'+createHash('sha256').update(JSON.stringify([w.runId,w.waveId,w.phaseId,sourceMapId,home.id,runtime.scheduleIdentity])).digest('hex').slice(0,32),destinationPhaseId=nextPhaseId(),entry=home.entryCells[0]!,staticCells=new Set<string>([...w.walls.map(s=>`${s.cell.x},${s.cell.y}`),...coreRectCells(w.homeMap).map(c=>`${c.x},${c.y}`),...w.forts.map(f=>`${f.cell.x},${f.cell.y}`)].map(String));
 const staticSafe=(cell:{x:number;y:number})=>isWalkable(home,cell)&&!staticCells.has(`${cell.x},${cell.y}`),reachableHome=reachable(home,entry),homeSafeEntry=reachableHome.find(c=>staticSafe(c))??entry,heroFallback=staticSafe(entry)?entry:reachableHome.find(staticSafe)??entry;if(!staticSafe(homeSafeEntry)||findPath(home,entry,homeSafeEntry)===null)throw new Error('TD_HANDOFF_NO_SAFE_CELL');
 // run25 H2: survivors take no cell at the handoff. They queue (w.leaks) in their TD leak order and enter in batches on the spawn column (spawnHDBatch).
 const reachableKeys=new Set(reachableHome.map(c=>c.x+','+c.y));
 const leakedAt=new Map((runtime.leakSettlements??[]).map(x=>[x.enemyId,x.leakedAtGameMs] as const)),arrival=new Map(leaks.map((enemy,index)=>({id:enemy.id,index,at:leakedAt.get(enemy.id)??-1})).sort((a,b)=>a.at-b.at||a.index-b.index).map((x,order)=>[x.id,order] as const));
 const queue=[...leaks].sort((a,b)=>arrival.get(a.id)!-arrival.get(b.id)!).map(enemy=>{const clone=structuredClone(enemy);clone.position={x:entry.x+.5,y:entry.y+.5};clone.routeId='hd-main';clone.routeProgress=0;clone.targetId=null;clone.effects=[];return clone;});
 // Every transferred survivor has leak provenance: its own leak settlement, or a legacy leak recorded in the TD baseline.
 for(const enemy of leaks)if(!runtime.leakSettlements?.some(x=>x.enemyId===enemy.id)&&!baseline.terminalOutcomes.some(x=>x.id===enemy.id&&x.status==='leaked'))throw new Error('TD_HANDOFF_MISSING_LEAK_PROVENANCE');
 const deployable=w.players.filter(p=>p.joined&&p.deployed&&p.lifeState==='alive'&&p.eligibleWaveId===w.waveId&&p.excludedWaveId!==w.waveId&&p.deployedMapId===sourceMapId).sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
 // 8.4 A2 (C-1): a hero whose home anchor was never chosen (still the entry cell, or unusable) holds a default defense slot behind the
 // wall, within weapon range of the attackers; slots differ per hero, in id order, and skip every chosen anchor. A chosen anchor is kept.
 const savedAnchor=(p:WorldState['players'][number])=>p.defenseAnchor&&findHeroPath(w,home,entry,p.defenseAnchor)!==null?p.defenseAnchor:null,chosen=(p:WorldState['players'][number])=>{const saved=savedAnchor(p);return saved&&!isDefaultDefenseAnchor(home,saved)?saved:null;};
 const takenAnchors=new Set(deployable.flatMap(p=>{const c=chosen(p);return c?[c.x+','+c.y]:[];})),slots=hdDefenseSlots(home,staticSafe,reachableKeys).filter(c=>!takenAnchors.has(c.x+','+c.y)),slotOf=new Map<string,typeof entry>();
 for(const p of deployable)if(!chosen(p))slotOf.set(p.id,slots[slotOf.size]??heroFallback);
 for(const p of w.players){cancelExclusiveTask(w,p);delete p.repairOrder;delete p.buildOrder;delete p.towerOrder;if(deployable.includes(p)){const kept=chosen(p),anchor=kept??slotOf.get(p.id)!;p.deployed=true;p.deployedMapId=home.id;p.position={x:anchor.x+.5,y:anchor.y+.5};p.anchor={...anchor};p.defenseAnchor=kept?{...kept}:{...entry};p.motionEpoch++;}else{p.deployed=false;p.deployedMapId=null;p.position=null;p.anchor=null;}}
 w.reservations=[];w.map=home;w.phase='hero-defense';w.phaseId=destinationPhaseId;w.phaseStartedGameMs=w.gameMs;w.phaseDueGameMs=null;w.enemies=[];w.towers=[];delete w.pendingShots;delete w.tdRuntime;w.enemySchedule=[];w.leaks=queue;delete w.tdBaseline;delete w.counters.hd_batch_next;delete w.counters.hd_batch_count;
 const killed=terminalOutcomes.filter(x=>x.status==='killed').length,leaked=terminalOutcomes.filter(x=>x.status==='leaked').length,adminResolved=terminalOutcomes.filter(x=>x.status==='admin-resolved').length,total=terminalOutcomes.length;w.tdOutcome={transitionId:eventId,sourceMapId,destinationMapId:home.id,killed,leaked,adminResolved,total,transferred:queue.length,empty:queue.length===0,pendingHDResolution:true};if(queue.length)markHDCombat(w);
 startBattleCry(w);
 return true;
}

// 5.1 !помочь/!лечить: the same medical reducer serves commands and the medic role (domain/medical.ts). Refusals mutate nothing.
function medicalRefusalText(code:string,config:GameConfig,kind:'revive'|'heal',limit=config.injury.maxRevivesPerWave):string {
 const texts:Record<string,string>={NO_TARGET:kind==='revive'?'Рядом нет раненого союзника. Укажите ID героя или клетку: `!помочь ID`.':'Рядом нет живого союзника с неполным здоровьем. Укажите ID героя или клетку: `!лечить ID`.',NOT_ADJACENT:'Цель дальше '+config.roles.interactionRange+' кл.: подойдите вплотную.',NOT_MEDIC:'Лечить может только активный медик: сначала `!медик`.',FULL_HEALTH:'У цели полное здоровье.',REVIVE_LIMIT:'Лимит помощи этому герою в этой волне исчерпан: '+limit+' из '+limit+'.',OCCUPIED_CELL:'Этому герою уже помогает другой союзник.',INSUFFICIENT_RESOURCES:'Нужно: '+costText(medicalCost(config,kind))+'. Аптечки продаются в лавке в подготовке и обороне героев.',WRONG_PHASE:'Помощь раненым доступна только в обороне героев.',UNREACHABLE:'До цели нет прохода.',NOT_ALIVE:'Действие требует живого героя.',NOT_DEPLOYED:'Герой не развёрнут.'};
 return texts[code]??'Действие не принято.';
}
const medicalCommand:PlayerDomainHandler=(w,p,c,taskId,_intents,config)=>{
 if(c.type!=='revive'&&c.type!=='heal')return undefined;
 const kind=c.type,target=chooseMedicalTarget(w,p,kind,c.selector,config);
 if(!target){const what=kind==='revive'?'раненого союзника':'живого союзника с неполным здоровьем';
  return {ok:false,code:'NO_TARGET',message:(c.selector===undefined?'На поле нет '+what+'.':typeof c.selector==='string'?'Герой `'+c.selector+'` не '+(kind==='revive'?'ранен':'нуждается в лечении')+' или не на поле.':'В клетке '+formatCoordinate(c.selector)+' нет '+what+'.')+kept};}
 const name=short(target.name),order={kind,targetId:target.id,phaseId:w.phaseId};
 const sameOrder=p.medicalOrder?.kind===kind&&p.medicalOrder.targetId===target.id&&p.medicalOrder.phaseId===w.phaseId;
 const repeat=kind==='heal'?' Продолжу до полного HP или пока не закончатся аптечки.':'';
 if(!inMedicalReach(p,target,config)){
  if(sameOrder)return {ok:true,code:'ALREADY_ACTIVE',message:(kind==='revive'?'Уже иду помогать: ':'Уже иду лечить: ')+name+'.'};
  const refusal=medicalOrderRefusal(w,p,kind,target,config);if(refusal)return {ok:false,code:refusal,message:medicalRefusalText(refusal,config,kind,reviveLimitFor(p,config))+kept};
  const walk=startMedicalOrder(w,p,kind,target,taskId,config);if(walk!=='OK')return {ok:false,code:walk,message:medicalRefusalText(walk,config,kind,reviveLimitFor(p,config))+kept};
  const move=p.task as MovementTask;
  return {ok:true,code:'MOVING',message:(kind==='revive'?'Иду помогать: ':'Иду лечить: ')+name+' · '+formatCoordinate(cellOf(target.position!))+', путь около '+Math.ceil(move.totalDistance/move.speedCellsPerGameSecond)+' с игры. На месте начну '+(kind==='revive'?'помощь':'лечение')+' (резерв: '+costText(medicalCost(config,kind))+').'+repeat+' !отмена — стоп.',data:{entityId:move.id}};
 }
 const started=startMedicalTask(w,p,kind,target,taskId,config);
 if(!started.ok)return {ok:false,code:started.code,message:medicalRefusalText(started.code,config,kind,reviveLimitFor(p,config))+kept};
 if(kind==='heal'){
  if(!sameOrder)p.medicalOrder=order;
 }else delete p.medicalOrder;
 const seconds=Math.ceil((started.task.dueGameMs-w.gameMs)/1000);
 // A revive channel due at or after the target's bleed deadline cannot finish: the bleed seam runs first and wins an exact tie, and the
 // reserve returns (ticket 5.4, review 5.1 NIT-8). The reply says so instead of promising the revive.
 const late=kind==='revive'&&target.bleedDueGameMs!==null&&started.task.dueGameMs>=target.bleedDueGameMs;
 if(started.already)return {ok:true,code:'ALREADY_ACTIVE',message:(kind==='revive'?'Вы уже помогаете: ':'Вы уже лечите: ')+name+' · осталось '+seconds+' с игры.',data:{entityId:started.task.id}};
 return {ok:true,code:'TASK_STARTED',message:(kind==='revive'?'Помощь начата: '+name+' · '+seconds+' с игры; '+(late?'не успеет: герой уйдёт в госпиталь раньше, резерв вернётся.':'герой встанет с '+Math.round(restoredRatioFor(p,config)*100)+'% HP.'):'Лечение начато: '+name+' · '+seconds+' с игры, до +'+medkitHealHp(config.tasks.healHp,p.skills.medicine)+' HP'+'.'+repeat)+' Резерв: '+costText(started.task.escrow)+'. '+(damageInterruptsChannel(w,p,config)?(kind==='revive'&&hasMastery(p,MASTERY.steadyHand,config)?'Урон по вам продлит подъём на 1 с (Твёрдая рука); движение или смена фазы прервут действие и вернут резерв.':'Урон по вам, движение или смена фазы прервут действие и вернут резерв.'):'Под огнём медик не прерывается; движение или смена фазы и ваше ранение прервут действие и вернут резерв.'),data:{entityId:started.task.id}};
};

function pickupReply(w:WorldState,result:ReturnType<typeof pickupBag>|Extract<ReturnType<typeof planBagPickup>,{ok:false}>,config:GameConfig):Decision {
 if(!result.ok){
  if(result.code==='AMBIGUOUS_TARGET'){const currentName=(b:typeof result.bags[number])=>w.players.find(owner=>owner.id===b.ownerId)?.name??b.ownerName;return {ok:false,code:result.code,message:'В этой клетке несколько сумок. Укажите ID нужной:\n'+result.bags.slice(0,10).map(b=>'`'+b.id+'` — '+plainName(currentName(b))+' · '+formatCoordinate(b.cell)).join('\n')+(result.bags.length>10?'\nи ещё '+(result.bags.length-10):'')+'\n'+kept.trim(),data:{targets:result.bags.slice(0,250).map(b=>({id:b.id,name:short('Сумка · '+formatCoordinate(b.cell)+' · '+currentName(b))}))}};}
  const message=result.code==='WRONG_PHASE'?'Сумки можно подбирать только в обороне героев.':result.code==='NOT_ALIVE'?'Подобрать сумку может только живой герой.':result.code==='NOT_DEPLOYED'?'Герой не развёрнут на текущей карте.':result.code==='UNREACHABLE'||result.code==='NOT_ADJACENT'?'До сумки нет прохода.':'На поле нет подходящей сумки.';
  return {ok:false,code:result.code,message:message+kept};
 }
 return {ok:true,code:'BAG_PICKED_UP',message:'Подобрана сумка `'+result.bagId+'`: '+result.itemIds.length+' предметов. Имущество принадлежит прежним владельцам и не экипируется спасателем.',data:{entityId:result.bagId}};
}

const pickupCommand:PlayerDomainHandler=(w,p,c,taskId,intents,config)=>{
 if(c.type!=='pickup')return undefined;
 const plan=planBagPickup(w,p,c.selector,config);
 if(!plan.ok)return pickupReply(w,plan,config);
 const coordinate=formatCoordinate(plan.bag.cell);
 if(!plan.approach){
  const decision=pickupReply(w,pickupBag(w,p,plan.bag.id,config,intents,newId),config);
  if(decision.ok){
   if(p.pickupOrder&&p.task?.id===p.pickupOrder.taskId)cancelExclusiveTask(w,p);
   delete p.pickupOrder;
   delete p.pickupNotice;
  }
  return decision;
 }
 if(p.pickupOrder?.bagId===plan.bag.id&&p.task?.id===p.pickupOrder.taskId){
  return {ok:true,code:'PICKUP_WALKING',message:'Уже иду к сумке в '+coordinate+'.',data:{entityId:p.task.id}};
 }
 const move=planMove(w,p,plan.approach,'rescue_'+taskId,config);
 if(!move)return {ok:false,code:'UNREACHABLE',message:'До сумки нет прохода.'+kept};
 const result=replaceExclusiveTask(w,p,move);
 if(result!=='OK')return {ok:false,code:result,message:'Не удалось начать движение к сумке.'+kept};
 p.pickupOrder={bagId:plan.bag.id,phaseId:w.phaseId,taskId:move.id};
 delete p.pickupNotice;
 return {ok:true,code:'PICKUP_WALKING',message:'Иду к сумке в '+coordinate+'. Подберу её, когда подойду. !отмена остановит героя.',data:{entityId:move.id}};
};

function stepPickupOrders(w:WorldState,intents:DomainIntents,config:GameConfig):boolean {
 let changed=false;
 for(const p of w.players){
  const order=p.pickupOrder;
  if(!order)continue;
  if(order.phaseId!==w.phaseId||p.task&&p.task.id!==order.taskId){
   delete p.pickupOrder;
   changed=true;
   continue;
  }
  const result=pickupBag(w,p,order.bagId,config,intents,newId);
  if(!result.ok&&result.code==='NOT_ADJACENT'&&p.task)continue;
  const message=!result.ok&&result.code==='NO_TARGET'?'Сумку уже забрали.':pickupReply(w,result,config).message;
  if(p.task)cancelExclusiveTask(w,p);
  delete p.pickupOrder;
  p.pickupNotice=message;
  intents.taskNotices?.push({playerId:p.id,taskId:order.taskId,message});
  changed=true;
 }
 return changed;
}

// Engine bleed seam, on every running step in this order: bleed-outs (an expiring bleed wins an exact revive tie), then Preparation
// discharges (each delivers its own owner storage before its starter check), then the owner-storage sweep for every other eligible
// owner (gear-settlement.ts). All three always run; the seam reports whether any of them changed the world.
const medicalDeadlines=(w:WorldState,intents:DomainIntents,config:GameConfig):boolean=>{
 const bled=stepBleedOuts(w,config,intents,newId);
 const discharged=dischargeReadyPatients(w,config,intents,newId);
 const delivered=deliverEligibleStorage(w,config,intents,newId);
 return bled||discharged||delivered;
};
// Engine combat seam: TD combat outside hero defense; in hero defense the hero/enemy step, then medic automation, then the natural
// run-outcome check (always evaluated; it settles at most once per outcome, run-outcome.ts).
// Only changes that must reach durable state at once count as critical: phase, enemy count,
// wall/core liveness, forts, loot, player life state, deployment, task or assigned-position order, every HD combat event (shot/hit/kill/wound: its HP,
// cooldown and event-ring effects are checkpointed on their own tick), enemy route target and the queue length of survivors. Pure enemy
// and hero movement between those decisions stays transient. Critical changes are published at once; persistence happens only at
// the save points of the 8.3a decision (engine.ts).
const hdCriticalSignature=(w:WorldState):string=>{
 let enemies='';for(const e of w.enemies)enemies+=e.id+':'+e.routeProgress+':'+(e.targetId??'')+',';
 return [w.phase,w.phaseId,w.counters.hdEvent??0,w.enemies.length,w.walls.map(s=>s.hp).join('/'),w.core.hp>0,w.forts.map(f=>f.id).join(),w.bags.length,w.items.length,w.players.map(p=>p.id+':'+p.lifeState+':'+p.deployed+':'+(p.task?.id??'')+':'+(p.defensePositionOrderPhaseId??'')+':'+(p.attackIntent?.ordered?p.attackIntent.targetId:'')).join(),enemies,w.leaks.length].join('|');
};
const combatStep=(w:WorldState,intents:DomainIntents,config:GameConfig):boolean=>{
 // Hotfix: medics heal in every phase (outside HD only a patient already in reach, since role movement is an HD rule).
 if(w.phase!=='hero-defense'){const wave=stepMedicWave(w,config),towers=(w.phase==='td-build'||w.phase==='td-assault')&&stepWatchtowers(w,config,intents),td=stepTDCombat(w,intents,config);return stepMedicAutomation(w,config)||td||wave||towers;}
 const pickups=stepPickupOrders(w,intents,config);
 const before=hdCriticalSignature(w);stepHeroDefense(w,config);const medics=stepMedicAutomation(w,config);
 return settleRunOutcome(w,config,intents.custodyInserts,prefix=>prefix+randomUUID())||medics||pickups||before!==hdCriticalSignature(w);
};

// Production gameplay domains own the existing engine phase seam.
export function gameplayDomains():EngineDomainHandlers {
 return {admin:adminGameplay,purchaseArrival:completePurchase,player:{train:campCommand,mine:campCommand,revive:medicalCommand,heal:medicalCommand,pickup:pickupCommand,buy:buyCommand,sell:sellCommand,equip:equipCommand,'use-consumable':useCommand,'self-heal-order':selfHealOrderCommand,'build-fort':(w,p,c,id,i,config)=>c.type==='build-fort'&&(c.toCell||c.cells)?buildLineCommand(w,p,c,id,i,config):hdBuildCommand(w,p,c,id,i,config),repair:hdBuildCommand,'dismantle-fort':dismantleFort,'build-tower':(w,p,c,id,i,config)=>c.type==='build-tower'&&(c.toCell||c.cells)?buildLineCommand(w,p,c,id,i,config):tdPlayerCommand(w,p,c,id,config),'upgrade-tower':(w,p,c,id,i,config)=>c.type==='upgrade-tower'&&c.cells?buildLineCommand(w,p,c,id,i,config):tdPlayerCommand(w,p,c,id,config)},initialize(w,intents,config){const changed=initializeGameplayWorld(w,intents,config);return recoverCampOrders(w)||changed;},campWork(w,config){let changed=stepConstructionWork(w,config);for(const p of w.players)if(p.repairOrder)changed=stepRepairOrder(w,p,config,()=>'task_'+randomUUID())||changed;for(const p of w.players)if(p.buildOrder)changed=stepBuildOrder(w,p,config)||changed;for(const p of w.players)if(p.medicalOrder)changed=stepMedicalOrder(w,p,config,()=>'task_'+randomUUID())||changed;return stepCampWork(w,config,()=> 'task_'+randomUUID())||changed;},phaseDeadline(w,_intents,config){return advanceGameplayPhase(w,config);},bleedDeadline:medicalDeadlines,task(w,p,t,intents,config){if(t.kind==='revive'||t.kind==='heal'){completeMedicalTask(w,p,t,config);return;}if(t.kind==='dismantle'){completeDismantle(w,p,t);return;}if(t.tower){completeTDTowerTask(w,p,t,config);return;}if(t.fort&&t.kind==='fortify'&&t.targetCell){const def=config.catalogs.forts.find(f=>f.kind===t.fort!.kind);if(def&&w.phase!=='td-build'&&!w.forts.some(f=>sameCell(f.cell,t.targetCell!))){recordAction(w,p.id,config.progression.actionXp?.build??0);w.forts.push({id:'fort_'+randomUUID(),mapId:w.homeMap.id,cell:{...t.targetCell},hp:fortMaxHpFor(p,def.maxHp,config),maxHp:fortMaxHpFor(p,def.maxHp,config),ownerId:p.id,kind:def.kind,level:1,buildCost:{...t.escrow},damage:def.damage,rangeCells:def.rangeCells,intervalGameMs:def.intervalGameMs});}else for(const k of ['coins','ore','medkits'] as const)p.resources[k]+=t.escrow[k];return;}if(t.kind==='repair'){completeRepair(w,p,t,intents,config);return;}for(const k of ['coins','ore','medkits'] as const)p.resources[k]+=t.escrow[k];},combat:combatStep,phaseCompletion(w,_intents,config){
  let changed=!mortarEchoInProgress(w)&&completeTDAssault(w,config);
  for(const p of w.players)if(stepSelfHealOrder(w,p,config))changed=true;
  return changed;
 }};
}
