import type {PlayerCommand,ActionView,CommandResult,Skill} from '../shared/contracts.js';
import type {GameConfig} from '../domain/config.js';
import type {WorldState,PlayerRecord,FiniteTask} from '../domain/state.js';
import {skillProgress} from '../domain/progression.js';
import type {Decision} from './commands.js';
import {actionUnavailable} from './commands.js';
import {isBuiltinDecision} from './builtin-decision.js';
import {formatCoordinate} from '../shared/coordinates.js';
import {isActive} from '../domain/difficulty.js';
import {speedupActive,speedupEligible,speedupLeftMs} from '../domain/speedup.js';
import {campTiming,hospitalTrainingCount} from '../domain/camp.js';
import {hospitalRemainingWallMs} from '../domain/hospital-recovery.js';
import {reasons as pauseReasons} from './projection.js';
import {starterItemName,isMedkitAction,medkitHealHp,MEDKIT_HP_PER_MEDICINE_RANK} from '../domain/config.js';
import {safeReplyText} from './safe-reply-text.js';
import type {ListKind} from './presentation-cursor.js';
import {layoutBlocks,table,plainName} from './discord-table.js';
import {planShop} from './shop-presentation.js';
import {planHelp} from './help-presentation.js';
import {PHASE_TITLES,costText,helpSyntaxLines} from './help-reference.js';
import {planInventory} from './inventory-presentation.js';
import {isMastery,masteryRank} from '../domain/mastery.js';
import {TALENT_BRANCH_NAMES,earnedTalentPoints,freeTalentPoints,respecCost,talentCards} from '../domain/talents.js';
import {availableTitles,chronicleEntries,titleName} from '../domain/achievements.js';
import {achievementName} from '../shared/achievements.js';
import {scoutingView} from '../domain/scouting.js';
import {ENEMY_NAME} from '../shared/enemies.js';
import type {Block} from './discord-table.js';
export {safeReplyText} from './safe-reply-text.js';
export {costText} from './help-reference.js';
export const REPLY_MAX_UNITS=1900,REPLY_MAX_PAGES=8,REPLY_MAX_BYTES=11000;
export const phases:Record<WorldState['phase'],string>=PHASE_TITLES;
const tasks:Record<string,string>={move:'движение',train:'тренировка',mine:'добыча',build:'строительство',upgrade:'улучшение',fortify:'укрепление',dismantle:'разбор укрепления',repair:'ремонт',revive:'помощь',heal:'лечение'};
const roles={defense:'оборона',attack:'атака',medic:'медик'};
const skills={shooting:'стрельба',endurance:'выносливость',medicine:'медицина'};
const locations={inventory:'инвентарь',equipped:'экипировано',bag:'сумка на поле (недоступно в личном списке сайта)',rescued:'переносимый груз',storage:'хранилище',lost:'утрачено (недоступно на сайте)'};
const categories:Record<string,string>={weapon:'оружие',armor:'броня',gear:'снаряжение',consumable:'расходник'};
const slots={weapon:'оружие',armor:'броня',gear:'снаряжение'};
export function wornLines(w:WorldState,p:PlayerRecord,config:GameConfig):string[] {const worn=(slot:'weapon'|'armor'|'gear')=>{const i=w.items.find(i=>i.location.kind==='equipped'&&i.location.playerId===p.id&&i.location.slot===slot);const name=i?config.gear.items.find(g=>g.id===i.catalogId)?.name??i.catalogId:null;return i&&name?prose(i.starter?starterItemName(name,i.catalogId):name)+' (ID `'+i.id+'`)':'нет';};return ['Оружие: '+worn('weapon')+'.','Броня: '+worn('armor')+'.','Снаряжение: '+worn('gear')+'.'];}
export const reasons:Record<string,string>={
 WRONG_PHASE:'Действие недоступно в текущей фазе.',NOT_JOINED:'Сначала отправьте !старт.',NOT_ALIVE:'Действие требует живого героя.',NOT_DEPLOYED:'Герой пока не развёрнут на поле.',MANUAL_PASSIVE:'Герой переведён в пассив администратором.',
 INSUFFICIENT_RESOURCES:'Недостаточно ресурсов.',LOCKED_ITEM:'Не достигнут нужный уровень или предмет ещё не открыт.',FOREIGN_ITEM:'Предмет принадлежит другому герою.',ITEM_UNAVAILABLE:'Предмет недоступен.',CAPACITY_EXCEEDED:'Нет места.',
 OCCUPIED_CELL:'Клетка уже занята.',ROUTE_CELL:'Это клетка маршрута врагов.',BLOCKED_CELL:'В клетке вода или препятствие.',NOT_ADJACENT:'Подойдите ближе к цели.',NO_TARGET:'Подходящих целей нет. Укажите ID или клетку.',AMBIGUOUS_TARGET:'Найдено несколько целей. Укажите ID или клетку.',
 REVIVE_LIMIT:'Лимит помощи в этой волне исчерпан.',COOLDOWN:'Дождитесь восстановления действия.',CAPABILITY_UNAVAILABLE:'Команда распознана; игровой обработчик ещё не подключён.'
};
// Only the transport/error seam uses deterministic prefix delivery. The generated
// composer below never truncates a record, message or field to fit.
export function boundedTextPages(value:string):string[] {
 const pages:string[]=[];let page='',bytes=0;
 for(const point of safeReplyText(value)){const size=Buffer.byteLength(point,'utf8');if(bytes+size>REPLY_MAX_BYTES)break;if(page.length+point.length>REPLY_MAX_UNITS){pages.push(page);page='';if(pages.length>=REPLY_MAX_PAGES)break;}page+=point;bytes+=size;}
 if(page)pages.push(page);return pages.length?pages:[''];
}
const supportedBase=new Set<PlayerCommand['type']>(['join','leave','help','status','inventory','shop','move','set-anchor','cancel','set-role']);
export type RecordEntry={category:string;id:string;fields:string[]};
export interface PresentationPlan {summary:string;header:string[];footer:string[];records:RecordEntry[];kind?:ListKind;repeat?:string;render?:(records:readonly RecordEntry[])=>Block[];compactRange?:boolean}
const prose=(text:string)=>safeReplyText(text.normalize('NFC'));const refusalSentence=/(^| )Прежняя задача (?:и ресурсы )?сохранен[аы]\.$/u;const strip=(text:string)=>prose(text).trim().replace(refusalSentence,'').trim();const specificRefusal=(decision:Decision)=>{const specific=strip(decision.message),generic=reasons[decision.code]?strip(reasons[decision.code]!):'';return specific&&specific!==generic?specific:undefined;};
export function actionAvailability(action:ActionView,w:WorldState,p:PlayerRecord|undefined,supported:ReadonlySet<PlayerCommand['type']>):string|null {
 const base=action.commandType;
 return base==='join'||base==='help'?null:!p?.joined?'NOT_JOINED':['leave','status','inventory','shop','cancel'].includes(base)?null:actionUnavailable(action,p,w,supportedBase.has(base)||supported.has(base));
}
export function actionFields(action:ActionView,w:WorldState,p:PlayerRecord|undefined,supported:ReadonlySet<PlayerCommand['type']>,config:GameConfig):string[] {
 const base=action.commandType;
 const available=actionAvailability(action,w,p,supported);
 const name=action.name+(base==='train'?' (тренировка: '+Object.keys(action.output.skillRanks).map(s=>skills[s as keyof typeof skills]).join(', ')+')':'');
 const price=['buy','build-tower','upgrade-tower','build-fort'].includes(base)?'цена зависит от предмета, типа или уровня; !магазин':costText(action.cost);
 const fields=[prose(name)+': '+prose(action.syntax),price];
 if(base==='revive')fields.push('базовое время '+config.injury.reviveBaseGameMs/1000+' с игры; медик '+config.injury.medicReviveGameMs/1000+' с; скидка за ранг медицины '+config.progression.reviveDiscountGameMs/1000+' с, минимум '+config.progression.minReviveGameMs/1000+' с; +'+config.injury.repeatReviveGameMs/1000+' с за каждую прежнюю помощь этому герою в волне');
 else if(base==='train')fields.push('время зависит от ранга');
 else if(action.durationGameMs!==null)fields.push(Math.ceil(action.durationGameMs/1000)+' с игры');
 fields.push('фазы: '+(base==='join'||base==='cancel'?'любая':action.phases.map(phase=>phases[phase]).join(', ')));
 if(action.requiredLevel>1)fields.push('уровень '+action.requiredLevel);if(action.requiredUnlock)fields.push('нужно открытие '+prose(action.requiredUnlock));
 if(action.cooldownGameMs)fields.push('восстановление '+Math.ceil(action.cooldownGameMs/1000)+' с игры');
 if(action.interactionRangeCells!==null)fields.push('расстояние до цели ≤ '+action.interactionRangeCells+' кл.');
 if(action.maxPerWave!==null)fields.push('максимум '+action.maxPerWave+' за волну');if(action.maxLevel!==null)fields.push('максимум '+action.maxLevel+' ур.');
 if(action.restoreHp!==null){
  const medkit=isMedkitAction(base);
  const hp=medkit&&p?medkitHealHp(action.restoreHp,p.skills.medicine):action.restoreHp;
  fields.push('восстанавливает '+hp+' HP'+(medkit&&!p?' базово и ещё '+MEDKIT_HP_PER_MEDICINE_RANK+'% от базы за ранг медицины':''));
 }if(action.restoreHpRatio!==null)fields.push('восстанавливает '+Math.round(action.restoreHpRatio*100)+'% HP');
 const output=action.output;if(Object.values(output.resources).some(v=>v!==0))fields.push('выход: '+costText(output.resources));if(output.xp)fields.push('выход: '+output.xp+' XP'+(base==='train'?' за новый ранг':''));
 for(const skill of ['shooting','endurance','medicine'] as const)if(base!=='train'&&output.skillRanks[skill])fields.push('выход: '+output.skillRanks[skill]+' ранг, '+skills[skill]);
 if(base==='join')fields.push('вступление в любой фазе; развёртывание живого героя — в подходящей подготовке');if(base==='cancel')fields.push('отмена доступна также в госпитале');
 fields.push(available?(reasons[available]??'Недоступно.'):'доступно по правилам');return fields;
}
const campName=(kind:'train'|'mine',output:FiniteTask['output'])=>kind==='mine'?'добыча руды':'тренировка ('+(['shooting','endurance','medicine'] as const).filter(s=>output.skillRanks[s]).map(s=>skills[s]).join(', ')+')';
function taskText(w:WorldState,p:PlayerRecord,config:GameConfig):string {if(p.medicalOrder){const q=w.players.find(x=>x.id===p.medicalOrder!.targetId);return (p.medicalOrder.kind==='revive'?'идёт помогать':p.task?.kind==='move'?'идёт лечить':p.task?.kind==='heal'?'лечит':'ждёт следующего применения аптечки')+(q?' · '+q.name:'')+(p.task?' · '+taskTextOf(w,p,config):'');}if(p.buildOrder)return (p.buildOrder.command==='upgrade-tower'?'Пачка улучшений':'Ряд строительства')+' · осталось '+p.buildOrder.cells.length+' из '+p.buildOrder.total+(p.task?' · '+taskTextOf(w,p,config):'');if(p.pickupOrder){const bag=w.bags.find(b=>b.id===p.pickupOrder!.bagId);return bag?'идёт к сумке в '+formatCoordinate(bag.cell):'идёт за сумкой';}if(p.towerOrder){const tower=w.towers.find(t=>t.id===p.towerOrder!.towerId);return 'идёт к сторожевой башне'+(tower?' '+formatCoordinate(tower.cell):'');}if(!p.task&&w.towers.some(t=>t.occupantId===p.id)){const tower=w.towers.find(t=>t.occupantId===p.id)!;return 'в сторожевой башне '+formatCoordinate(tower.cell);}return p.repairOrder?(p.repairOrder.target==='walls'?'Ремонт стен':'Ремонт заставы')+' · '+(p.task?taskTextOf(w,p,config):'выбирает следующую цель'):taskTextOf(w,p,config);}
function taskTextOf(w:WorldState,p:PlayerRecord,config:GameConfig):string {
 const t=p.task,order=p.campOrder;
 if(!t)return order?'ожидает подходящей подготовки · '+(order.type==='mine'?'добыча руды':'тренировка ('+skills[order.skill]+')'):'отсутствует';
 if(t.kind==='move'&&t.purchase)return 'resource' in t.purchase?'идёт на рынок на '+formatCoordinate(t.targetCell)+' купить руду':'идёт в лавку на '+formatCoordinate(t.targetCell)+' за покупкой';
 if(t.kind==='move'&&t.sale)return 'идёт на рынок на '+formatCoordinate(t.targetCell)+' продать руду';
 if(t.kind==='move'&&t.work?.targetCell)return 'идёт к '+formatCoordinate(t.work.targetCell)+' · '+tasks[t.work.kind];
 if(t.kind==='move')return t.then?campName(t.then.kind,t.then.output)+' · путь к станции '+formatCoordinate(t.then.stationCell)+', идёт к '+formatCoordinate(t.targetCell):'движение к '+formatCoordinate(t.targetCell);
 const camp=order&&order.type===t.kind?campTiming(w,p,order,config):null;
 const place=t.targetCell?' у '+formatCoordinate(t.targetCell):'';
 if(camp&&order)return campName(order.type,t.output)+place+' · '+Math.floor(camp.progress*100)+'%'+(camp.remainingGameMs===null?' · максимальный ранг':' · осталось около '+Math.ceil(camp.remainingGameMs/1000)+' с игры');
 return (tasks[t.kind]??'задача')+place+' · осталось '+Math.ceil(Math.max(0,t.dueGameMs-w.gameMs)/1000)+' с игры';
}
const unlocksAndAchievements=(p:PlayerRecord,config:GameConfig):string=>'Открытия: '+(p.unlocks.flatMap(id=>{const u=config.progression.unlocks.find(x=>x.id===id);return u?[prose(u.name)]:[];}).join(', ')||'нет')+'. Достижения: '+(p.achievements.map(id=>prose(achievementName(id))).join(', ')||'нет')+'.'+(titleName(p)?' Титул: «'+prose(titleName(p)!)+'».':'');
// Status as a key|value table; the old headline and skills sentence are kept only as the fallback when the table cannot fit.
function statusBlocks(w:WorldState,p:PlayerRecord,config:GameConfig):Block[] {
 const activity=p.manualPassive?'пассивный вручную':isActive(p,w,config)?'активный':'автоматически пассивный';
 const speedup=speedupActive(p,w,config)?'x4 включено, сегодня осталось '+Math.ceil(speedupLeftMs(p,w,config)/60000)+' мин игры':'x4 выключено — '+(!isActive(p,w,config)?'нет действий в мире':!speedupEligible(p)?'нужен вклад в прошлую волну':'дневной лимит исчерпан');
 // 5.3: rescued gear waits in owner storage until an eligible Preparation deployment; bags left on the field are lost at the battle end.
 const stored=w.items.filter(i=>i.ownerId===p.id&&i.location.kind==='storage').length;
 const settlement=stored>0||p.lifeState!=='alive'?['Снаряжение после боя: на хранении '+stored+' предм. — выдача в лагере в подготовке, когда герой снова на поле (в пустой слот надевается сразу); сумки, не подобранные до конца боя, теряются; после победы спасённое снаряжение возвращается владельцам. При поражении весь текущий отряд теряет экипировку, вещи из инвентаря и хранилища до обработки отложенных выходов.']:[];
 // 5.3 R1 (GDD §7 "UI/summary explicitly reports this consequence"): while in hospital after a battle-end evacuation, the hero sees its own
 // departing gear and whether it was secured in storage at the battle end.
 const admission=p.lifeState==='hospitalized'?w.events.filter(e=>e.kind==='hospital'&&e.targetId===p.id).at(-1):undefined;
 if(admission?.text==='evacuation-stored')settlement.push('Эвакуация в конце боя: именное снаряжение передано на хранение — '+(admission.amount??0)+' предм.; выдача после лечения в подготовке.');
 else if(admission?.text==='evacuation')settlement.push('Эвакуация в конце боя: утрачено именное снаряжение — '+(admission.amount??0)+' предм.','Это количество только вашего снаряжения; груз спасателя отражён в общих потерях волны.');
 else if(p.lifeState==='hospitalized'&&!admission)settlement.push('Подробности госпитализации недоступны в текущем окне событий (последние 200); историческое количество снаряжения неизвестно.');
 const trainers=p.lifeState==='hospitalized'&&!p.recoveryReady&&pauseReasons(w,config).length===0?hospitalTrainingCount(w,config):0;
 const hospital=p.lifeState==='hospitalized'?'Госпиталь: '+(p.recoveryReady?'восстановление завершено':Math.ceil((hospitalRemainingWallMs(p,w.lastObservedWallMs,trainers)??0)/1000)+' с реального времени')+'.':'Госпиталь: не требуется.';
 const state=p.lifeState==='alive'?'жив':p.lifeState==='wounded'?'ранен':'госпитализирован';
 const cap=p.level>=config.progression.levelCap;
 const skillText=(skill:Skill)=>{const progress=skillProgress(p,skill,config);return String(p.skills[skill]??0)+(progress===null?' (макс.)':' · '+Math.floor(progress*100)+'% до следующего');};
 const rows:string[][]=[
  ['Уровень',String(p.level)+(cap?' (максимальный)':'')],
  ['Опыт',cap?String(p.xp):p.xp+'/'+config.progression.nextLevelXpFactor*p.level],
  ['HP',p.hp+'/'+p.maxHp],
  ['Состояние',state],
  ...(p.leavePending?[['Выход','в начале следующего цикла']]:[]),
  ...(p.position?[['Клетка',formatCoordinate({x:Math.floor(p.position.x),y:Math.floor(p.position.y)})]]:[]),
  ['Стрельба',skillText('shooting')],['Выносливость',skillText('endurance')],['Медицина',skillText('medicine')],['Строительство',skillText('construction')],
  ['Монеты',String(p.resources.coins)],['Руда',String(p.resources.ore)],['Аптечки',String(p.resources.medkits)],
 ];
 // Values mix text and numbers ("жив", "С14", "0/100"), so the value column is left-aligned.
 const keyValue=table({head:['Показатель','Значение'],right:[]},rows);
 const summary:Block[]=keyValue?[keyValue,unlocksAndAchievements(p,config)]:[prose(p.name)+' · уровень '+p.level+' · опыт '+p.xp+(cap?' (максимальный уровень)':'/'+config.progression.nextLevelXpFactor*p.level)+' · HP '+p.hp+'/'+p.maxHp+' · '+state+(p.position?' · '+formatCoordinate({x:Math.floor(p.position.x),y:Math.floor(p.position.y)}):''),'Навыки: стрельба '+skillText('shooting')+', выносливость '+skillText('endurance')+', медицина '+skillText('medicine')+', строительство '+skillText('construction')+'. '+unlocksAndAchievements(p,config)];
 return ['**Статус** · '+plainName(prose(p.name)),...summary,
 'Фаза: '+phases[w.phase]+'. Роль: '+roles[p.role]+'.','Активность: '+activity+'. Ускорение: '+speedup+'.',
 // 5.1: the bleed timer is game time (it stops under either pause); a hospital timer is real time.
 ...(p.lifeState==='wounded'?['Ранение: до госпиталя '+Math.ceil(Math.max(0,(p.bleedDueGameMs??w.gameMs)-w.gameMs)/1000)+' с игры; на паузе таймер стоит. Союзник рядом может помочь: !помочь (аптечка). Помощь в этой волне: '+p.reviveCountThisWave+' из '+config.injury.maxRevivesPerWave+'.']:[]),hospital,...settlement,
 'События: подробности хранятся только для последних 200 событий.',
 'Развёртывание: '+(p.deployed?'на поле':p.lifeState==='hospitalized'&&!p.recoveryReady?'после лечения и подходящей подготовки':p.excludedWaveId===w.waveId?'после текущей волны и подходящей подготовки':'ожидает подходящей подготовки')+'.',
 'Задача: '+taskText(w,p,config)+'.',...(p.commandQueue?['В очереди команд — '+p.commandQueue.length+'.']:[]),...(p.pickupNotice?[p.pickupNotice]:[]),...wornLines(w,p,config)];
}
export function planBuiltinPresentation(decision:Decision,w:WorldState,p:PlayerRecord|undefined,c:PlayerCommand,config:GameConfig,supported:ReadonlySet<PlayerCommand['type']>,link:string|null):PresentationPlan|null {
 if(!isBuiltinDecision(decision))return null;
 const plan:PresentationPlan={summary:decision.ok?'Команда выполнена.':specificRefusal(decision)??reasons[decision.code]??'Команда отклонена. Прежняя задача и ресурсы сохранены.',header:decision.ok&&['help','status','inventory','shop','talents','chronicle'].includes(c.type)&&link?['Игра: '+link]:[],footer:[],records:[]};
 const add=(category:string,id:string,fields:string[])=>plan.records.push({category,id,fields});
 if(decision.ok&&c.type==='help'){
  plan.summary='Справка: команды, цены, выход и ограничения текущих действий.';plan.kind='help';plan.repeat='!помощь';plan.compactRange=true;plan.header.push('Команды в личных сообщениях. Координаты: кириллица с Ё, Я, АА, АБ; карта '+w.map.width+'×'+w.map.height+'.');
  helpSyntaxLines(config.limits).forEach((text,i)=>add('0-синтаксис',String(i).padStart(2,'0'),[text]));
  planHelp(plan,w,p,config,supported,{recordLines,actionFields,actionAvailability,reasons,costText});
  plan.footer.push('Цены башен и укреплений: !магазин. Неподключённые действия отказывают без расходов.');
 }else if(decision.ok&&c.type==='inventory'&&p){
  plan.summary='Имущество и переносимый груз: ID, место и состояние; ресурсы '+costText(p.resources)+'.';plan.kind='inventory';plan.repeat='!инвентарь';plan.compactRange=true;
  for(const i of w.items.filter(i=>i.ownerId===p.id||i.location.kind==='rescued'&&i.location.carrierId===p.id)){
   const owner=w.players.find(owner=>owner.id===i.ownerId);const carrierId=i.location.kind==='rescued'?i.location.carrierId:null,carrier=carrierId?w.players.find(c=>c.id===carrierId):undefined;add(i.location.kind,i.id,[prose(config.gear.items.find(s=>s.id===i.catalogId)?.name??i.catalogId),'ID '+i.id,i.location.kind==='equipped'?locations.equipped+': '+slots[i.location.slot]:locations[i.location.kind],'состояние '+i.condition+'%','владелец ID '+i.ownerId+' · '+prose(owner?.name??i.ownerId)+(i.ownerId!==p.id?' (чужой груз)':''),...(carrierId&&carrierId!==p.id?['несёт ID '+carrierId+' · '+prose(carrier?.name??carrierId)+' (см. «Спасённое» у этого героя)']:[]),...(categories[config.gear.items.find(s=>s.id===i.catalogId)?.category??'']?[categories[config.gear.items.find(s=>s.id===i.catalogId)!.category]!]:[]),...(i.starter?['стартовый, цена продажи 0']:[])]);
  }
  planInventory(plan,w,p,config,link,{recordLines,wornLines});
 }else if(decision.ok&&c.type==='shop'){planShop(plan,w,p,config,supported,{recordLines,reasons,phases});
 }else if(decision.ok&&c.type==='status'&&p){plan.summary='Состояние героя: опыт, навыки, задача, здоровье, активность, госпиталь и развёртывание.';plan.render=()=>statusBlocks(w,p,config);}
 else if(decision.ok&&c.type==='talents'&&p){
  const free=freeTalentPoints(p,config),earned=earnedTalentPoints(p),cost=respecCost(w,p,config),cards=talentCards(w,p,config);
  const line='Таланты: свободно ◆ '+free+' из '+earned+' · пересборка: '+(cost?cost+' монет':'бесплатно')+'.';plan.summary=line;plan.header.push(line);
  plan.header.push('Брать и пересобирать таланты можно только в Подготовке: `!взять название`, `!пересобрать`. Мастерство открывается само по рангу навыка.');
  config.talents.catalog.forEach((t,i)=>{const card=cards.find(x=>x.id===t.id);
   if(isMastery(t)){add('9-Мастерство',String(i).padStart(2,'0'),['Мастерство',prose(t.name),'ранг '+masteryRank(t),prose(t.effect),card?.taken?'действует':prose(card?.reason??'')]);return;}
   const status=card?.taken?'взят':card?.available?'можно взять':prose(card?.reason??'');add(String(Object.keys(TALENT_BRANCH_NAMES).indexOf(t.branch))+'-'+TALENT_BRANCH_NAMES[t.branch],String(i).padStart(2,'0'),[TALENT_BRANCH_NAMES[t.branch],prose(t.name),'◆ '+t.cost,prose(t.effect),status]);});
 }
 else if(decision.ok&&c.type==='chronicle'&&p){
  // 9.5 (D10): one record per chronicle group; a hidden unearned group is named '???' by chronicleEntries and shows no progress.
  const titles=availableTitles(p),current=titleName(p);
  const line='Летопись: ачивок '+p.achievements.length+' · титул: '+(current?'«'+prose(current)+'»':'нет')+'.';plan.summary=line;plan.header.push(line);
  plan.header.push('Выбрать титул: `!титул название`, снять: `!титул нет`. Доступны: '+(titles.length?titles.map(t=>prose(t.name)).join(', '):'пока нет')+'.');
  chronicleEntries(p,config).forEach((e,i)=>{const status=e.hidden&&e.tier===0?'скрытая ачивка':e.tier===e.tiers?'получена':e.tiers>1?'уровень '+e.tier+' из '+e.tiers:'не получена';
   add(String(i).padStart(2,'0')+'-Летопись',e.id,[prose(e.name),status,...(e.progress!==null&&e.target!==null?[e.progress+'/'+e.target]:[]),...(e.rewards.length?[e.rewards.map(r=>prose(r)).join(', ')]:[])]);});
}
else if(decision.ok&&c.type==='scouting'&&p){
  // 9.6 D12: Разведчик, Следопыт and what Связист shares; the exact counts appear only after the wave is locked at the TD start.
  const view=scoutingView(w,p,config),names=(kinds:readonly Parameters<typeof ENEMY_NAME>[0][])=>kinds.map(k=>prose(ENEMY_NAME(k))).join(', ');
  if(!view){const line='Разведки нет: нужен талант «Разведчик» (`!взять Разведчик`) или Связист в отряде.';plan.summary=line;plan.header.push(line);}
  else{
   const line='Разведка'+(view.shared?' (сведения отряда через Связиста)':'')+' · волна '+w.wave+'.';plan.summary=line;plan.header.push(line);
   if(view.forecast)plan.header.push('Прогноз: тема '+(view.forecast.theme?'«'+prose(view.forecast.theme)+'»':'не определена')+'; чаще всего: '+(view.forecast.kinds.length?names(view.forecast.kinds):'нет данных')+'; военачальники и боссы: '+(view.forecast.leaders.length?names(view.forecast.leaders):'по расписанию не ожидаются')+'. Точный состав — с начала TD.');
   if(view.composition)plan.header.push('Точный состав: '+(view.composition.length?view.composition.map(e=>prose(ENEMY_NAME(e.kind))+' ×'+e.count).join(', '):'нет врагов')+'.');
   if(view.entrances)plan.header.push('Больше всего врагов ('+view.entrances[0]!.count+') пойдёт через '+(view.entrances.length>1?'входы ':'вход ')+view.entrances.map(e=>formatCoordinate(e.cell)).join(', ')+'.');
   if(view.leaderDueGameMs!==null)plan.header.push('Первый военачальник или босс появится через '+Math.ceil(view.leaderDueGameMs/1000)+' с игры.');
   if(!view.forecast&&!view.composition&&!view.entrances&&view.leaderDueGameMs===null)plan.header.push('Сейчас разведке нечего сообщить: прогноз — в Подготовке, состав и входы — с начала TD.');
  }
}
else if(!decision.ok){
  plan.header.push(decision.code==='ROSTER_FULL'?'Лимит отряда: '+config.limits.maxJoined+' героев. Профиль сохранён.':specificRefusal(decision)??reasons[decision.code]??prose(decision.message));plan.header.push('Прежняя задача и ресурсы сохранены.');
  if(decision.data?.required)plan.header.push('Требуется: '+costText(decision.data.required)+'.');if(decision.data?.available)plan.header.push('Есть: '+costText(decision.data.available)+'.');
  if(decision.data?.remainingWallMs!==undefined)plan.header.push('Осталось '+Math.ceil(decision.data.remainingWallMs/1000)+' с реального времени.');
  if(decision.data?.targets)for(const t of decision.data.targets)add('цель',t.id,['ID '+t.id,prose(t.name)]);
  const action=config.catalogs.actions.find(a=>a.commandType===c.type&&(c.type!=='train'||Object.hasOwn(a.output.skillRanks,c.skill)));
  const selected=c.type==='buy'&&'catalogId' in c?config.catalogs.shop.find(i=>i.id===c.catalogId):c.type==='build-tower'?config.catalogs.towers.find(t=>t.kind===c.kind):c.type==='build-fort'?config.catalogs.forts.find(f=>f.kind===c.kind):undefined;
  if(selected)plan.header.push('Выбрано: '+prose(selected.name)+' · цена '+costText(selected.cost)+'.');
  if(action){
   // The availability sentence repeats a specific refusal above, so it is dropped there. The generic refusal text does not name the reason, so the rule line keeps it;
   // WRONG_PHASE is dropped because the header already gives the phase, unless the refusal code is something else.
   const fields=actionFields(action,w,p,supported,config),availability=actionAvailability(action,w,p,supported);
   const generic=decision.message.startsWith('Действие недоступно; проверьте');
   const sentence=availability&&(availability!==decision.code||(generic&&availability!=='WRONG_PHASE'))?reasons[availability]:undefined;
   const shownAbove=!!sentence&&plan.header.some(line=>line.includes(sentence.replace(/\.$/u,'')));
   plan.header.push('Правило «'+prose(action.name)+'» `'+prose(action.syntax)+'`: '+fields.slice(1,-1).join(' · ').replace(/\.$/u,'')+'.'+(sentence&&!shownAbove?' '+sentence:''));
  }
  if(p&&(decision.code==='NOT_ALIVE'||decision.code==='NOT_DEPLOYED'))plan.render=records=>[...statusBlocks(w,p,config),...records.flatMap(recordLines)];
 }else{plan.summary=c.type==='set-role'?'Роль изменена: '+roles[c.role]+'.':prose(decision.message);plan.header.push(plan.summary);}
 plan.records.sort((a,b)=>a.category<b.category?-1:a.category>b.category?1:a.id<b.id?-1:a.id>b.id?1:0);return plan;
}
export function recordLines(record:RecordEntry):string[]{
 const lines:string[]=[];let line='';for(const field of record.fields){if(field.length>REPLY_MAX_UNITS)throw new Error('GENERATED_FIELD_TOO_LARGE');if(line&&line.length+3+field.length>REPLY_MAX_UNITS){lines.push(line);line='';}line+=(line?' · ':'')+field;}if(line)lines.push(line);return lines;
}
function layout(lines:readonly Block[]):string[]{return layoutBlocks(lines,REPLY_MAX_UNITS);}
// Called by engine only after ALL actual metadata/data fields exist. Each trial
// measures the complete final result, including escaping and trailing newline.
export function composeGeneratedResult(base:CommandResult,plan:PresentationPlan,start=0,reset=false):{result:CommandResult;next:number}{
 const count=plan.records.length;
 const candidate=(end:number)=>{
  const range=plan.kind&&(!plan.compactRange||start>0||end<count)?['Всего '+(plan.kind==='inventory'?'предметов':'записей')+': '+count+'. Показано '+(count?start+1:0)+'–'+end+' из '+count+'.'+(reset?' Новый список: начало после запуска, изменения или сброса.':''),end<count?'Для продолжения повторите '+plan.repeat+'.':'Список завершён. Новый повтор '+plan.repeat+' начнёт его снова.']:[];
  const shown=plan.records.slice(start,end),body=plan.render?plan.render(shown):shown.flatMap(recordLines);
  const pages=layout([...plan.header,...range,...body,...plan.footer]);
  return {...base,message:plan.summary,data:{...base.data,textPages:pages}};
 };
 const fits=(result:CommandResult)=>[...result.message].length<=256&&(result.data?.textPages?.length??0)<=REPLY_MAX_PAGES&&result.data!.textPages!.every(p=>p.length<=REPLY_MAX_UNITS&&[...p].length<=1900)&&Buffer.byteLength(result.data!.textPages!.join(''),'utf8')<=REPLY_MAX_BYTES&&Buffer.byteLength(JSON.stringify(result)+'\n','utf8')<=16384;
 let end=start,result=candidate(end);if(!fits(result))throw new Error('GENERATED_HEADER_TOO_LARGE');
 // Only a candidate that does not fit (GENERATED_*) ends the page; any other error is a bug and is rethrown.
 while(end<count){let next;try{next=candidate(end+1);}catch(error){if(end===start||!(error instanceof Error&&error.message.startsWith('GENERATED_')))throw error;break;}if(!fits(next))break;result=next;end++;}
 if(count&&end===start)throw new Error('GENERATED_RECORD_TOO_LARGE');
 return {result,next:end===count?0:end};
}
