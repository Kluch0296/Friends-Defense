// Browser play (W3): pure rules that turn a snapshot + the signed-in hero into buttons. No DOM here, so it is unit-testable.
// A button never decides game rules: the server checks every command again and its answer is what the player sees.
import type {ActionView,Cell,FortKind,PlayerCommand,PlayerView,Position,PublicSnapshot,Rect,Resources,Skill,TowerKind,TrainingSkill} from '../src/shared/contracts.js';
import {isRoadTowerCell,towerBuildCellAllowed} from '../src/shared/tower-cells.js';
import {isMeleeWeapon,SKILL_NAMES,skillRequirementText} from '../src/shared/contracts.js';
import {wallBlocksHero} from '../src/shared/home-walls.js';
import {isQueueableCommand,MAX_QUEUED_FINITE_COMMANDS} from '../src/shared/validation.js';
import type {Hit} from './scene.js';
export interface PlayAction {
 key:string;                       // stable id for DOM reuse, e.g. 'move', 'train:shooting', 'tower:frost'
 label:string;                     // short Russian verb phrase: «Идти сюда»
 detail:string|null;               // right-hand hint: duration, price, «через 12 с»
 command:PlayerCommand|null;       // null for info rows and for sub-menus (see open)
 open?:'shop'|'market'|'build-tower'|'build-fort'|'mass';
 group?:string;                    // shop category heading
 price?:{text:string;affordable:boolean}[]; // independently colored weapon costs
 expanded?:boolean;                // present on shop section toggles
 available:boolean;                // false → shown muted; a click explains `reason` instead of sending
 reason:string|null;               // Russian why-not, null when available
 primary?:boolean;                 // at most one per list: the most likely action
 plan?:'build'|'remove'|'clear';   // build-plan row: handled by the client (the plan lives in the browser), never sent as one command
}
type StationView=PublicSnapshot['map']['stations'][number];
const same=(a:Cell,b:Cell):boolean=>a.x===b.x&&a.y===b.y;
const inRect=(r:Rect,c:Cell):boolean=>c.x>=r.x&&c.y>=r.y&&c.x<r.x+r.width&&c.y<r.y+r.height;
const enough=(have:Resources,cost:Resources):boolean=>have.coins>=cost.coins&&have.ore>=cost.ore&&have.medkits>=cost.medkits;
const durationText=(ms:number|null):string|null=>ms===null?null:Math.round(ms/1000)+' с';
// Same text as resources() in web/inspector.ts; copied so this module imports nothing from the DOM side.
export function resources(r:Resources):string{const parts:string[]=[];if(r.coins)parts.push('монеты '+r.coins);if(r.ore)parts.push('руда '+r.ore);if(r.medkits)parts.push('аптечки '+r.medkits);return parts.length?parts.join(', '):'бесплатно';}
export function weaponPrice(cost:Resources,have:Resources=cost):NonNullable<PlayAction['price']>{
 const parts=[
  {text:'монеты '+cost.coins,affordable:have.coins>=cost.coins},
  {text:'руда '+cost.ore,affordable:have.ore>=cost.ore},
 ];
 if(cost.medkits>0)parts.push({text:'аптечки '+cost.medkits,affordable:have.medkits>=cost.medkits});
 return parts;
}
export const WEAPON_SHOP_GROUPS=['Дальнобойное','Рукопашное'] as const;
export const SELF_HEAL_ORDER={type:'self-heal-order'} as const;
const CATEGORY_NAME:Record<string,string>={armor:'Остальное',gear:'Снаряжение',consumable:'Остальное'};
// Own-object lookup: a plain object would answer 'constructor' or 'toString' from its prototype.
function lookup(map:Record<string,string>,key:string):string|undefined{return Object.hasOwn(map,key)?map[key]:undefined;}
const UNAVAILABLE_LABEL:Record<string,string>={WRONG_PHASE:'другой этап',NOT_JOINED:'не вступил в отряд',ROSTER_FULL:'отряд заполнен',NOT_ALIVE:'герой ранен или в госпитале',NOT_DEPLOYED:'герой ещё не на поле',MANUAL_PASSIVE:'пассивный вручную',INSUFFICIENT_RESOURCES:'не хватает ресурсов',LOCKED_ITEM:'предмет закрыт',FOREIGN_ITEM:'чужое снаряжение',ITEM_UNAVAILABLE:'предмет недоступен',OCCUPIED_CELL:'клетка занята',ROUTE_CELL:'клетка маршрута',BLOCKED_CELL:'клетка закрыта',UNREACHABLE:'нет прохода',NOT_ADJACENT:'цель далеко',NO_TARGET:'нет подходящей цели',AMBIGUOUS_TARGET:'нужно выбрать цель',REVIVE_LIMIT:'лимит помощи достигнут',COOLDOWN:'перезарядка',REQUIRED_LEVEL:'нужен уровень',REQUIRED_UNLOCK:'нужно открытие',CAPABILITY_UNAVAILABLE:'обработчик команды не подключён'};
const LOGIN_NOTICE:Record<string,string>={cancelled:'Вход отменён.',expired:'Ссылка входа устарела. Нажмите «Войти» ещё раз.',failed:'Discord не ответил. Попробуйте ещё раз.',denied:'Вас нет в списке участников. Попросите организатора добавить вас.',busy:'Слишком много входов сразу. Повторите через минуту.'};
const TRAINING_SKILLS:readonly TrainingSkill[]=['shooting','endurance','medicine'];
export function mePlayer(s:PublicSnapshot,playerId:string|null):PlayerView|null {return playerId===null?null:s.players.find(p=>p.id===playerId)??null;}
export function reasonText(code:string|null,remainingCooldownGameMs?:number):string|null{
 if(code===null)return null;
 if(code==='COOLDOWN')return remainingCooldownGameMs===undefined?'перезарядка':'перезарядка · '+Math.ceil(remainingCooldownGameMs/1000)+' с';
 return lookup(UNAVAILABLE_LABEL,code)??'сейчас недоступно';
}
export function loginNotice(flag:string|null):string|null{return flag===null?null:lookup(LOGIN_NOTICE,flag)??null;}
export function newRequestId():string{return globalThis.crypto.randomUUID();}
// The ActionView for a command that the current phase allows; skill picks the train action that trains it.
function actIn(s:PublicSnapshot,me:PlayerView,type:PlayerCommand['type'],skill?:TrainingSkill):ActionView|undefined{
 return me.actions.find(a=>a.commandType===type&&(skill===undefined||a.output.skillRanks[skill]!==undefined)&&a.phases.includes(s.run.phase));
}
// A row whose availability is the server's own answer for that action.
function fromAct(a:ActionView,key:string,label:string,command:PlayerCommand|null,detail:string|null,primary=false):PlayAction{
 return {key,label,detail,command,available:a.available,reason:a.available?null:reasonText(a.unavailableCode,a.remainingCooldownGameMs),...(primary?{primary:true}:{})};
}
// Movement needs a living, deployed hero; the reason says which of the two is missing.
function moveGate(me:PlayerView):string|null{return me.lifeState!=='alive'?reasonText('NOT_ALIVE'):me.deployed?null:reasonText('NOT_DEPLOYED');}
const cancelRow=():PlayAction=>({key:'cancel',label:'Отменить задачу',detail:null,command:{type:'cancel'},available:true,reason:null});
function onePrimary(rows:PlayAction[]):PlayAction[]{let seen=false;return rows.map(r=>{if(!r.primary)return r;if(!seen){seen=true;return r;}return {...r,primary:false};});}
function walkable(s:PublicSnapshot,cell:Cell):boolean{return s.map.walkable.some(p=>same(p,cell))&&!s.walls.some(w=>same(w.cell,cell)&&wallBlocksHero(s.map,w));}
function stationCovers(st:StationView,cell:Cell):boolean{return same(st.cell,cell)||(st.spots??[]).some(p=>same(p,cell))||(st.area!==undefined&&inRect(st.area,cell));}
// Building kind (map.ts places these next to the stations) → station kind. Other building kinds have no station.
const BUILDING_STATION:Record<string,string>={hospital:'medicine',shop:'shop',mine:'ore',range:'range',camp:'endurance'};
function buildingStations(s:PublicSnapshot,cell:Cell):StationView[]{
 return (s.map.buildings??[]).flatMap(b=>{const kind=lookup(BUILDING_STATION,b.kind);return kind!==undefined&&inRect(b.rect,cell)?s.map.stations.filter(st=>st.kind===kind):[];});
}
function trainAt(s:PublicSnapshot,me:PlayerView,skill:TrainingSkill):PlayAction[]{const a=actIn(s,me,'train',skill);return a?[fromAct(a,'train:'+skill,a.name,{type:'train',skill},durationText(a.durationGameMs),true)]:[];}
function stationRows(s:PublicSnapshot,me:PlayerView,st:StationView):PlayAction[]{
 switch(st.kind){
  case 'ore':{const a=actIn(s,me,'mine');return a?[fromAct(a,'mine','Добывать руду',{type:'mine'},durationText(a.durationGameMs),true)]:[];}
  case 'range':return trainAt(s,me,'shooting');
  case 'endurance':return trainAt(s,me,'endurance');
  case 'medicine':return trainAt(s,me,'medicine');
  case 'shop':return [{key:'shop',label:'Открыть магазин',detail:null,command:null,open:'shop',available:true,reason:null,primary:true}];
  default:return [];
 }
}
export function panelActions(s:PublicSnapshot,me:PlayerView|null,plan:readonly PlanEntry[]=[]):PlayAction[]{
 if(!me||!me.joined)return [{key:'join',label:'Вступить в отряд',detail:null,command:{type:'join'},available:true,reason:null,primary:true}];
 const rows:PlayAction[]=[];
 for(const skill of TRAINING_SKILLS){const a=actIn(s,me,'train',skill);if(a)rows.push(fromAct(a,'train:'+skill,a.name,{type:'train',skill},durationText(a.durationGameMs)));}
 const mine=actIn(s,me,'mine');
 if(mine)rows.push(fromAct(mine,'mine','Добывать руду',{type:'mine'},durationText(mine.durationGameMs)));
 if(s.map.buildings?.some(b=>b.kind==='market')){const reason=moveGate(me);rows.push({key:'market',label:'Рынок',detail:'›',command:null,open:'market',available:reason===null,reason});}
 // «Лечиться» is the !лечиться order: the server eats medkits one after another until the hero is at full HP. It is allowed whenever one medkit may be used.
 const medkit=actIn(s,me,'use-consumable');
 if(medkit){const row=fromAct(medkit,'self-heal','Лечиться',SELF_HEAL_ORDER,'есть '+me.resources.medkits);rows.push(me.resources.medkits>0?row:{...row,available:false,reason:'нет аптечек'});}
 const repair=actIn(s,me,'repair');if(repair)rows.push(fromAct(repair,'repair-all','Ремонт',{type:'repair'},resources(repair.cost)));
 if(actIn(s,me,'buy'))rows.push({key:'shop',label:'Магазин',detail:'›',command:null,open:'shop',available:true,reason:null});
 // The hero menu offers «Массовая постройка» only in the TD phases; in the camp (preparation, hero-defense) it stays in the selected cell's actions.
 if((s.run.phase==='td-build'||s.run.phase==='td-assault')&&(actIn(s,me,'build-tower')||actIn(s,me,'build-fort')))rows.push({key:'mass',label:'Массовая постройка',detail:'›',command:null,open:'mass',available:true,reason:null});
 // «Стройка» sends the hero to build the whole of their plan (the same order as «Строить» in the cell menu).
 if(planHere(s,plan).length>0&&(actIn(s,me,'build-tower')||actIn(s,me,'build-fort')))rows.push(planBuildRow(s,me,plan,'Стройка'));
 return me.lifeState==='alive'?rows:rows.map((r):PlayAction=>({...r,available:false,reason:reasonText('NOT_ALIVE')}));
}
function cellActions(s:PublicSnapshot,me:PlayerView,cell:Cell,plan:readonly PlanEntry[]):PlayAction[]{
 if(cell.x<0||cell.y<0||cell.x>=s.map.width||cell.y>=s.map.height)return [];
 // A station's own cells (a mine, a shop counter) are not walkable, so a click on them names the station instead of «Сюда не пройти».
 const stations=[...new Set([...s.map.stations.filter(st=>stationCovers(st,cell)),...buildingStations(s,cell)])];
 if(!walkable(s,cell)){
  if(stations.length)return onePrimary(stations.flatMap(st=>stationRows(s,me,st)));
  return [{key:'blocked',label:'Сюда не пройти',detail:null,command:null,available:false,reason:'вода, стена или препятствие'}];
 }
 const rows=stations.flatMap(st=>stationRows(s,me,st));
 const hasStation=rows.length>0,gate=moveGate(me);
 rows.push({key:'move',label:'Идти сюда',detail:null,command:{type:'move',cell},available:gate===null,reason:gate,...(hasStation?{}:{primary:true})});
 if(s.map.kind!=='td'&&(s.run.phase==='preparation'||s.run.phase==='hero-defense'))rows.push({key:'anchor',label:'Позиция обороны',detail:null,command:{type:'set-anchor',cell},available:gate===null,reason:gate});
 // A planned cell offers the plan's build; «Убрать из плана» and «Очистить план» close the menu (see the end of this function).
 const planned=planAt(s,plan,cell);
 if(planned)rows.push(planBuildRow(s,me,plan,'Строить'));
 if((s.map.buildable.some(p=>same(p,cell))||isRoadTowerCell(s.map,cell))&&actIn(s,me,'build-tower'))rows.push({key:'build-tower',label:'Построить башню',detail:'›',command:null,open:'build-tower',available:true,reason:null});
 if(actIn(s,me,'build-fort'))rows.push({key:'build-fort',label:'Построить укрепление',detail:'›',command:null,open:'build-fort',available:true,reason:null});
 if(actIn(s,me,'build-tower')||actIn(s,me,'build-fort'))rows.push({key:'mass',label:'Массовая постройка',detail:'›',command:null,open:'mass',available:true,reason:null});
 if(planned)rows.push({key:'plan-remove',label:'Убрать из плана',detail:null,command:null,plan:'remove',available:true,reason:null});
 const count=planHere(s,plan).length;
 if(count>0)rows.push({key:'plan-clear',label:'Очистить план',detail:'клеток: '+count,command:null,plan:'clear',available:true,reason:null});
 return onePrimary(rows);
}
// Double-click on the map: the move (or watchtower climb) for that cell; null when there is no joined hero or the cell is off the map.
export function moveHere(s:PublicSnapshot,me:PlayerView|null,cell:Cell):PlayAction|null{
 if(!me||!me.joined)return null;
 if(cell.x<0||cell.y<0||cell.x>=s.map.width||cell.y>=s.map.height)return null;
 const tower=s.towers.find(t=>t.kind==='watchtower'&&same(t.cell,cell));
 if((s.run.phase==='td-build'||s.run.phase==='td-assault')&&tower){const climb=towerActions(s,me,tower.id).find(r=>r.key==='climb');if(climb)return climb;}
 const move=cellActions(s,me,cell,[]).find(r=>r.key==='move');if(move)return move;
 return {key:'move',label:'Идти сюда',detail:null,command:null,available:false,reason:'сюда не пройти'};
}
function towerActions(s:PublicSnapshot,me:PlayerView,id:string):PlayAction[]{
 const t=s.towers.find(x=>x.id===id);if(!t)return [];
 const rows:PlayAction[]=[],td=s.run.phase==='td-build'||s.run.phase==='td-assault';
 if(t.kind==='watchtower'&&td){const gate=moveGate(me);rows.push({key:'climb',label:'Залезть на башню',detail:null,command:{type:'move',cell:t.cell},available:gate===null,reason:gate,primary:true});}
 const up=actIn(s,me,'upgrade-tower');
 // The watchtower has no level and no upgrade (see describe in inspector.ts).
 if(up&&t.kind!=='watchtower'){
  const cost=s.catalogs.towers.find(c=>c.kind===t.kind)?.levels.find(l=>l.level===t.level)?.upgradeCost??null;
  rows.push(cost?fromAct(up,'upgrade','Улучшить',{type:'upgrade-tower',cell:t.cell},resources(cost)):{key:'upgrade',label:'Улучшить',detail:null,command:null,available:false,reason:'максимальный уровень'});
 }
 return rows;
}
function damagedActions(s:PublicSnapshot,me:PlayerView,kind:'wall'|'fort'|'core',id:string):PlayAction[]{
 const h=kind==='wall'?s.walls.find(x=>x.id===id):kind==='fort'?s.forts.find(x=>x.id===id):s.core.id===id?s.core:undefined;
 if(!h||h.mapId!==s.map.id||h.hp>=h.maxHp)return [];
 const target:'core'|Cell=kind==='core'?'core':h.cell;
 const r=actIn(s,me,'repair');
 return r?[fromAct(r,'repair','Ремонтировать',{type:'repair',target},null,true)]:[];
}
function playerActions(s:PublicSnapshot,me:PlayerView,id:string):PlayAction[]{
 const p=s.players.find(x=>x.id===id);if(!p)return [];
 if(p.id===me.id)return me.task?[cancelRow()]:[];
 const rows:PlayAction[]=[];
 if(p.lifeState==='wounded'){const r=actIn(s,me,'revive');if(r)rows.push(fromAct(r,'revive','Помочь раненому',{type:'revive',selector:p.id},null,true));}
 if(p.lifeState==='alive'&&p.hp<p.maxHp){const h=actIn(s,me,'heal');if(h)rows.push(fromAct(h,'heal','Лечить',{type:'heal',selector:p.id},null));}
 return rows;
}
export function dismantleAt(s:PublicSnapshot,me:PlayerView,hit:Hit):PlayAction|null{
 if(!me.joined||s.run.phase!=='preparation')return null;
 const fort=s.forts.find(f=>f.ownerId===me.id&&f.mapId===s.map.id&&(hit.kind==='cell'?same(f.cell,hit.cell):hit.kind==='fort'&&f.id===hit.id));
 if(!fort)return null;
 const pending=me.task?.targetId===fort.id&&(me.task.kind==='move'||me.task.kind==='dismantle');
 const reason=moveGate(me)??(pending?'разбор уже назначен':null);
 return {key:'dismantle-fort',label:'Разобрать укрепление',detail:'Возврат 50%',command:{type:'dismantle-fort',cell:fort.cell,fortId:fort.id},available:reason===null,reason};
}
export function contextActions(s:PublicSnapshot,me:PlayerView|null,hit:Hit,plan:readonly PlanEntry[]=[]):PlayAction[]{
 if(!me||!me.joined)return [];
 if(hit.kind==='cell')return cellActions(s,me,hit.cell,plan);
 if(hit.kind==='tower')return towerActions(s,me,hit.id);
 if(hit.kind==='wall'||hit.kind==='fort'||hit.kind==='core')return damagedActions(s,me,hit.kind,hit.id);
 if(hit.kind==='bag'){const b=s.bags.find(x=>x.id===hit.id);if(!b)return [];const p=actIn(s,me,'pickup');return p?[fromAct(p,'pickup','Подобрать',{type:'pickup',selector:b.id},null,true)]:[];}
 // A hero in a watchtower picks its target during the TD assault the same way as on hero defense.
 const inTower=s.run.phase==='td-assault'&&s.towers.some(t=>t.kind==='watchtower'&&t.occupantId===me.id);
 if(hit.kind==='enemy'&&(s.run.phase==='hero-defense'||inTower)&&s.enemies.some(e=>e.id===hit.id&&e.hp>0)){
  const reason=moveGate(me)??(me.combat.weaponKind?null:'сначала экипируйте оружие');
  return [{key:'attack-enemy',label:'Атаковать',detail:inTower?'Со сторожевой башни':null,command:{type:'attack-enemy',enemyId:hit.id},available:reason===null,reason,primary:true}];
 }
 if(hit.kind==='player')return playerActions(s,me,hit.id);
 return [];
}
function buildReason(me:PlayerView,cost:Resources,req:{skill:Skill;rank:number}|undefined):string|null{
 return !enough(me.resources,cost)?'не хватает ресурсов':req&&me.skills[req.skill]<req.rank?'нужен навык «'+SKILL_NAMES[req.skill]+'» '+req.rank:null;
}
function buildChoice(me:PlayerView,key:string,name:string,cost:Resources,req:{skill:Skill;rank:number}|undefined,command:PlayerCommand):PlayAction{
 const reason=buildReason(me,cost,req);
 return {key,label:name,detail:resources(cost),command,available:reason===null,reason};
}
export function towerChoices(s:PublicSnapshot,me:PlayerView,cell:Cell):PlayAction[]{
 return s.catalogs.towers.filter(t=>towerBuildCellAllowed(s.map,t.kind,cell)).map((t):PlayAction=>buildChoice(me,'tower:'+t.kind,t.name,t.cost,t.requiredSkill,{type:'build-tower',kind:t.kind,cell}));
}
export function fortChoices(s:PublicSnapshot,me:PlayerView,cell:Cell):PlayAction[]{
 return s.catalogs.forts.map((f):PlayAction=>buildChoice(me,'fort:'+f.kind,f.name,f.cost,undefined,{type:'build-fort',kind:f.kind,cell}));
}
export function shopChoices(s:PublicSnapshot,me:PlayerView):PlayAction[]{
 const buy=me.actions.find(a=>a.commandType==='buy');
 const gate=!me.joined?reasonText('NOT_JOINED'):!buy?reasonText('CAPABILITY_UNAVAILABLE')
  :!buy.phases.includes(s.run.phase)?reasonText('WRONG_PHASE'):buy.available?null:reasonText(buy.unavailableCode,buy.remainingCooldownGameMs)??'сейчас недоступно';
 const rows=s.catalogs.shop.map((e):PlayAction=>{
  const weapon=e.category==='weapon';
  const group=weapon?WEAPON_SHOP_GROUPS[isMeleeWeapon(e.id)?1:0]:lookup(CATEGORY_NAME,e.category)??e.category;
  const affordable=enough(me.resources,e.cost);
  const price=weapon?weaponPrice(e.cost,me.resources):undefined;
  // The server can recommend a due unlock before its marker has been stored on a legacy profile.
  const recommended=buy?.targets.some(target=>target.id===e.id&&target.available);
  const reason=gate??(recommended?null:e.requiredLevel>me.level?'нужен уровень '+e.requiredLevel
   :e.requiredSkill&&me.skills[e.requiredSkill.skill]<e.requiredSkill.rank?'нужно: '+skillRequirementText(e.requiredSkill)
   :!e.requiredSkill&&e.requiredUnlock!==null&&!me.unlocks.includes(e.requiredUnlock)?'нужно открытие'
   :!weapon&&!affordable?'не хватает ресурсов':null);
  return {key:'buy:'+e.id,label:e.name,group,detail:resources(e.cost),...(price?{price}:{}),command:{type:'buy',catalogId:e.id},available:reason===null&&(recommended===true||affordable),reason};
 });
 // Each group keeps its place; inside it, buyable items come first, both parts in catalog order.
 const groups=[...new Set(rows.map(r=>r.group??''))];
 return groups.flatMap(g=>{const part=rows.filter(r=>(r.group??'')===g);return [...part.filter(r=>r.available),...part.filter(r=>!r.available)];});
}
// The equip command takes an item ID (resolveEquip in src/domain/economy.ts checks item IDs first).
export function equipChoices(me:PlayerView):PlayAction[]{
 return me.inventory.filter(i=>!i.equipped&&(i.category==='weapon'||i.category==='armor'||i.category==='gear')).map((i):PlayAction=>({key:'equip:'+i.id,label:'Надеть: '+i.name,detail:null,command:{type:'equip',selector:i.id},available:true,reason:null}));
}
// Mass build («Массовая постройка»): many cells of one building kind in one order. The server checks each cell again; these rules only pick cells and the kind.
export const MASS_LIMIT=64;
export interface MassKind{key:string;type:'build-tower'|'build-fort';kind:TowerKind|FortKind;name:string;cost:Resources;available:boolean;reason:string|null}
export function massKinds(s:PublicSnapshot,me:PlayerView|null):MassKind[]{
 if(!me||!me.joined||me.lifeState!=='alive')return [];
 const towers=actIn(s,me,'build-tower')?s.catalogs.towers.map((t):MassKind=>({key:'tower:'+t.kind,type:'build-tower',kind:t.kind,name:t.name,cost:t.cost,available:buildReason(me,t.cost,t.requiredSkill)===null,reason:buildReason(me,t.cost,t.requiredSkill)})):[];
 const forts=actIn(s,me,'build-fort')?s.catalogs.forts.map((f):MassKind=>({key:'fort:'+f.kind,type:'build-fort',kind:f.kind,name:f.name,cost:f.cost,available:buildReason(me,f.cost,undefined)===null,reason:buildReason(me,f.cost,undefined)})):[];
 return [...towers,...forts];
}
// Tower: a buildable cell with no tower. Fort: a walkable cell with no live fort, wall or tower, outside the core.
export function massCellOk(s:PublicSnapshot,type:MassKind['type'],cell:Cell,kind?:TowerKind|FortKind):boolean{
 if(cell.x<0||cell.y<0||cell.x>=s.map.width||cell.y>=s.map.height)return false;
 if(s.towers.some(t=>same(t.cell,cell)))return false;
 if(type==='build-tower')return kind===undefined?s.map.buildable.some(p=>same(p,cell)):towerBuildCellAllowed(s.map,kind as TowerKind,cell);
 if(!walkable(s,cell))return false;
 if(s.forts.some(f=>f.hp>0&&f.mapId===s.map.id&&same(f.cell,cell)))return false;
 if(s.walls.some(w=>w.hp>0&&w.mapId===s.map.id&&same(w.cell,cell)))return false;
 const core=s.map.layout?.core??s.map.buildings?.find(b=>b.kind==='core')?.rect;
 return !(core&&inRect(core,cell));
}
// The inclusive rectangle between two corners, row by row.
export function rectCells(a:Cell,b:Cell):Cell[]{
 const x0=Math.min(a.x,b.x),x1=Math.max(a.x,b.x),y0=Math.min(a.y,b.y),y1=Math.max(a.y,b.y),out:Cell[]=[];
 for(let y=y0;y<=y1;y++)for(let x=x0;x<=x1;x++)out.push({x,y});
 return out;
}
// Greedy nearest neighbour on cell centres, starting at the hero (or at the first cell when there is no hero). Ties keep input order.
export function orderCells(cells:Cell[],from:Position|null):Cell[]{
 const left=cells.map(c=>({x:c.x,y:c.y})),out:Cell[]=[];
 let cur:Position;
 if(from)cur=from;else{const first=left.shift();if(!first)return out;out.push(first);cur={x:first.x+.5,y:first.y+.5};}
 while(left.length){
  let best=0,bestD=Infinity;
  left.forEach((c,i)=>{const d=Math.hypot(c.x+.5-cur.x,c.y+.5-cur.y);if(d<bestD){bestD=d;best=i;}});
  const [next]=left.splice(best,1);out.push(next!);cur={x:next!.x+.5,y:next!.y+.5};
 }
 return out;
}
// One cell is a plain build command; two or more form a mass command whose cell is the first one in the order.
export function massCommand(k:MassKind,cells:Cell[],from:Position|null):PlayerCommand|null{
 if(cells.length===0)return null;
 const ordered=orderCells(cells,from);
 if(ordered.length===1)return {type:k.type,kind:k.kind,cell:ordered[0]!} as PlayerCommand;
 return {type:k.type,kind:k.kind,cell:ordered[0]!,cells:ordered} as PlayerCommand;
}
export function massCost(k:MassKind,n:number):Resources{return {coins:k.cost.coins*n,ore:k.cost.ore*n,medkits:k.cost.medkits*n};}
// How many of the cost fit in have; a free build fits MASS_LIMIT.
export function massAffordable(have:Resources,cost:Resources):number{
 const per=(key:keyof Resources):number=>cost[key]>0?Math.floor(have[key]/cost[key]):Infinity;
 const n=Math.min(per('coins'),per('ore'),per('medkits'));
 return n===Infinity?MASS_LIMIT:n;
}
// Build plan: the hero's own list of planned buildings. It lives in the browser (play.ts keeps it per hero and run), survives task cancels and waves,
// and is dropped with the run on a defeat. Each entry belongs to the map it was drawn on; entries of another map stay stored but are not drawn or built.
export const PLAN_LIMIT=256;
export interface PlanEntry{type:'build-tower'|'build-fort';kind:TowerKind|FortKind;cell:Cell;mapId:string}
export const planHere=(s:PublicSnapshot,plan:readonly PlanEntry[]):PlanEntry[]=>plan.filter(e=>e.mapId===s.map.id);
export const planAt=(s:PublicSnapshot,plan:readonly PlanEntry[],cell:Cell):PlanEntry|undefined=>plan.find(e=>e.mapId===s.map.id&&same(e.cell,cell));
// Drops the entries of this map that are built now or can no longer take their building.
export function planValid(s:PublicSnapshot,plan:readonly PlanEntry[]):PlanEntry[]{return plan.filter(e=>e.mapId!==s.map.id||massCellOk(s,e.type,e.cell,e.kind));}
const NO_COST:Resources={coins:0,ore:0,medkits:0};
function entryCost(s:PublicSnapshot,e:PlanEntry):Resources{return (e.type==='build-tower'?s.catalogs.towers.find(t=>t.kind===e.kind):s.catalogs.forts.find(f=>f.kind===e.kind))?.cost??NO_COST;}
export function planCost(s:PublicSnapshot,plan:readonly PlanEntry[]):Resources{
 return planHere(s,plan).reduce((sum,e)=>{const c=entryCost(s,e);return {coins:sum.coins+c.coins,ore:sum.ore+c.ore,medkits:sum.medkits+c.medkits};},{...NO_COST});
}
// How many entries, in plan order, the hero can pay for before a resource runs out.
export function planAffordable(s:PublicSnapshot,me:PlayerView,plan:readonly PlanEntry[]):number{
 const have={...me.resources};let n=0;
 for(const e of planHere(s,plan)){const c=entryCost(s,e);if(!enough(have,c))break;have.coins-=c.coins;have.ore-=c.ore;have.medkits-=c.medkits;n++;}
 return n;
}
// Marks or unmarks one cell for a kind: a new cell is added, the same kind removes it, another kind replaces it. «full» when the plan has no room.
export function planMark(plan:readonly PlanEntry[],mapId:string,type:PlanEntry['type'],kind:PlanEntry['kind'],cell:Cell):{plan:PlanEntry[];result:'added'|'removed'|'replaced'|'full'}{
 const at=plan.findIndex(e=>e.mapId===mapId&&same(e.cell,cell));
 if(at>=0){
  if(plan[at]!.type===type&&plan[at]!.kind===kind)return {plan:plan.filter((_,i)=>i!==at),result:'removed'};
  return {plan:plan.map((e,i)=>i===at?{type,kind,cell:{x:cell.x,y:cell.y},mapId}:e),result:'replaced'};
 }
 if(plan.length>=PLAN_LIMIT)return {plan:[...plan],result:'full'};
 return {plan:[...plan,{type,kind,cell:{x:cell.x,y:cell.y},mapId}],result:'added'};
}
// The commands that build the whole plan: all entries ordered from the hero, grouped by building kind (the first kind first), at most MASS_LIMIT cells each.
// The first command starts at once; the rest are queued by the caller.
export function planCommands(s:PublicSnapshot,me:PlayerView,plan:readonly PlanEntry[]):PlayerCommand[]{
 const live=planHere(s,plan).filter(e=>massCellOk(s,e.type,e.cell,e.kind)&&actIn(s,me,e.type)!==undefined);
 if(!live.length)return [];
 const byCell=new Map(live.map(e=>[e.cell.x+','+e.cell.y,e])),ordered=orderCells(live.map(e=>e.cell),me.position??null).map(c=>byCell.get(c.x+','+c.y)!);
 const groups=new Map<string,PlanEntry[]>();
 for(const e of ordered){const key=e.type+':'+e.kind,list=groups.get(key);if(list)list.push(e);else groups.set(key,[e]);}
 const out:PlayerCommand[]=[];
 for(const list of groups.values())for(let i=0;i<list.length;i+=MASS_LIMIT){
  const chunk=list.slice(i,i+MASS_LIMIT),cells=chunk.map(e=>({x:e.cell.x,y:e.cell.y})),{type,kind}=chunk[0]!;
  out.push((cells.length===1?{type,kind,cell:cells[0]!}:{type,kind,cell:cells[0]!,cells}) as PlayerCommand);
 }
 return out.slice(0,1+MAX_QUEUED_FINITE_COMMANDS);
}
// «Строить» / «Стройка»: available when the phase allows a build and some planned cell can take its building now.
function planBuildRow(s:PublicSnapshot,me:PlayerView,plan:readonly PlanEntry[],label:string):PlayAction{
 const acts=(['build-tower','build-fort'] as const).map(t=>actIn(s,me,t)).filter((a):a is ActionView=>a!==undefined);
 const reason=acts.length===0?'сейчас строить нельзя':acts.some(a=>a.available)?(planCommands(s,me,plan).length===0?'в плане нет клеток, где можно строить':null):reasonText(acts[0]!.unavailableCode,acts[0]!.remainingCooldownGameMs)??'сейчас недоступно';
 return {key:'plan-build',label,detail:'в плане: '+planHere(s,plan).length,command:null,plan:'build',available:reason===null,reason};
}
// Batch upgrade («Улучшить выбранные»): the price of the next level of a tower; null at max level or for the watchtower.
function upgradeCostOf(s:PublicSnapshot,t:PublicSnapshot['towers'][number]):Resources|null{return s.catalogs.towers.find(c=>c.kind===t.kind)?.levels.find(l=>l.level===t.level)?.upgradeCost??null;}
// A tower can join an upgrade pack when the hero may upgrade now and the tower has a next level.
export function towerPickable(s:PublicSnapshot,me:PlayerView|null,id:string):boolean{
 if(!me||!me.joined||me.lifeState!=='alive'||!actIn(s,me,'upgrade-tower'))return false;
 const t=s.towers.find(x=>x.id===id);
 return t!==undefined&&t.kind!=='watchtower'&&upgradeCostOf(s,t)!==null;
}
// The pickable towers of the pack (duplicates dropped, at most MASS_LIMIT), their summed price and one command: a single cell, or a list ordered from the hero.
export function upgradeBatch(s:PublicSnapshot,me:PlayerView,ids:string[]):{command:PlayerCommand|null;count:number;cost:Resources}{
 const towers=[...new Set(ids)].filter(id=>towerPickable(s,me,id)).slice(0,MASS_LIMIT).map(id=>s.towers.find(t=>t.id===id)!);
 const cost=towers.reduce((sum,t)=>{const c=upgradeCostOf(s,t)!;return {coins:sum.coins+c.coins,ore:sum.ore+c.ore,medkits:sum.medkits+c.medkits};},{coins:0,ore:0,medkits:0} as Resources);
 const ordered=orderCells(towers.map(t=>t.cell),me.position);
 const command:PlayerCommand|null=ordered.length===0?null:ordered.length===1?{type:'upgrade-tower',cell:ordered[0]!}:{type:'upgrade-tower',cell:ordered[0]!,cells:ordered};
 return {command,count:towers.length,cost};
}
// Immediate commands (join, leave, help, status, inventory, shop, cancel) are never queued.
export function queueable(c:PlayerCommand):boolean{return isQueueableCommand(c);}
export function asQueued(c:PlayerCommand):PlayerCommand{return queueable(c)?{...c,queued:true}:c;}
