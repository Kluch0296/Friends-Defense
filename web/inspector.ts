import type {PublicSnapshot,Cell,PlayerView,Resources,TowerKind,FortKind} from '../src/shared/contracts.js';
import {WATCHTOWER_DAMAGE_FACTOR} from '../src/shared/contracts.js';
import {formatCoordinate} from '../src/shared/coordinates.js';
import {isRoadTowerCell} from '../src/shared/tower-cells.js';
import {ENEMY_ABILITIES,ENEMY_INFO,ENEMY_KINDS,abilityText,traitTexts,type EnemyKind} from '../src/shared/enemies.js';
import {wallBlocksHero} from '../src/shared/home-walls.js';
import {PHASE_TITLES} from '../src/shared/phase-names.js';
import type {Selection,Hit} from './scene.js';
import {wallsLabel} from './walls.js';
import {coreRect} from './town.js';
// the phase line uses the bot's phase names (one source with `!помощь` and /help)
export const PHASE_LABEL:Record<PublicSnapshot['run']['phase'],string>=PHASE_TITLES;
export const PAUSE_LABEL:Record<PublicSnapshot['pauseReasons'][number],string>={'no-active-players':'нет активных игроков',admin:'пауза администратора',storage:'сохранение недоступно',shutdown:'сервер останавливается'};
export const ENEMY_NAME=Object.fromEntries(ENEMY_KINDS.map(k=>[k,ENEMY_INFO[k].name])) as Record<EnemyKind,string>;
export const TERRAIN_NAME={grass:'Трава',dirt:'Земля',stone:'Камни',water:'Вода',road:'Дорога',blocked:'Препятствие'} as const;
export const STATION_NAME={range:'Тир',endurance:'Тренировочный лагерь',medicine:'Госпиталь',ore:'Рудник',shop:'Лавка'} as const;
const TOWER_FALLBACK={frost:'Мороз',fire:'Огонь',machinegun:'Пулемёт',spikes:'Шипы',trap:'Ловушка',watchtower:'Сторожевая башня',ballista:'Баллиста',mortar:'Мортира',arc:'Тесла',beacon:'Маяк'},FORT_FALLBACK={barricade:'Баррикада',sentry:'Турель'};
const RESISTANCE_NAME={'ballistic-damage':'пули','frost-damage':'урон морозом','frost-slow':'замедление','fire-damage':'огонь'} as const;
const EFFECT_NAME={'frost-slow':'Замедление',burn:'Поджог',splash:'Урон по площади',snare:'Ловушка',pierce:'Не уворачивается, броня не помогает',chain:'Перескоков молнии',cleanse:'Башни рядом не заглушить','aura-damage':'Урон башен рядом +','aura-rate':'Скорость башен рядом +'} as const;
export const MISSING_LABEL='Объект больше не существует';
export interface Description{title:string;coordinate:string|null;lines:string[];command:string|null}
const same=(a:Cell,b:Cell)=>a.x===b.x&&a.y===b.y;
export function mapName(s:PublicSnapshot):string{return s.run.phase==='hero-defense'||s.map.kind==='outpost'?'Застава':s.map.kind==='td'?'Поле обороны':'Лесной лагерь';}
export function gameClock(ms:number):string{const t=Math.ceil(Math.max(0,ms)/1000),m=Math.floor(t/60),sec=t%60;return String(m).padStart(2,'0')+':'+String(sec).padStart(2,'0');}
export function phaseText(s:PublicSnapshot):string{const timed=s.run.phaseRemainingGameMs===null?'':(s.run.phase==='td-build'?' · до атаки ':' · осталось ')+gameClock(s.run.phaseRemainingGameMs)+' игрового времени';const outcome=s.run.phaseRemainingGameMs!==null?'':s.run.phase==='td-assault'?' · враги на поле '+s.enemies.length+' · прошло '+s.run.leaksPending:s.run.phase==='hero-defense'?' · враги у заставы '+s.enemies.length+' · ядро '+number(s.core.hp)+'/'+number(s.core.maxHp):'';return mapName(s)+' · '+PHASE_LABEL[s.run.phase]+timed+outcome+(s.run.phase==='td-assault'?TD_ATTACK_HINT:'');}
/** V-15 (EXPERIENCE Voice, TD attack). */
export const TD_ATTACK_HINT=' · строительство и улучшения доступны через Discord';
/**
 * 8.4: a hero who never chose !позиция keeps the home entry cell as defenseAnchor, while hero defense places him on a default slot
 * behind the wall (his anchor). The viewer shows that slot, or says the slot is assigned when the defense starts.
 */
export function defenseAnchorText(s:PublicSnapshot,p:Pick<PlayerView,'anchor'|'defenseAnchor'>):string{
 const anchor=p.defenseAnchor;if(!anchor)return '';const entry=s.map.kind==='td'?undefined:s.map.entryCells[0];
 if(!entry||!same(anchor,entry))return 'Позиция обороны: '+formatCoordinate(anchor);
 if(s.run.phase==='hero-defense'&&p.anchor)return 'Позиция обороны: '+formatCoordinate(p.anchor)+' (по умолчанию)';
 return 'Позиция обороны: по умолчанию · место за стеной назначается в начале обороны заставы';
}
export function number(n:number):string{return n.toLocaleString('ru-RU',{maximumFractionDigits:2});}
export function seconds(ms:number):string{return number(ms/1000);}
export function itemsWord(n:number):string{return n%10===1&&n%100!==11?'предмет':n%10>=2&&n%10<=4&&!(n%100>=12&&n%100<=14)?'предмета':'предметов';}
export function coordinateOf(p:{x:number;y:number}):string{return formatCoordinate({x:Math.floor(p.x),y:Math.floor(p.y)});}
export function towerName(s:PublicSnapshot,kind:TowerKind):string{return s.catalogs.towers.find(t=>t.kind===kind)?.name??TOWER_FALLBACK[kind];}
export function fortName(s:PublicSnapshot,kind:FortKind):string{return s.catalogs.forts.find(f=>f.kind===kind)?.name??FORT_FALLBACK[kind];}
export function playerName(s:PublicSnapshot,id:string):string{const player=s.players.find(p=>p.id===id);return player?player.name+(player.synthetic?' · синтетический':''):'неизвестный участник';}
export function resources(r:Resources):string{const parts:string[]=[];if(r.coins)parts.push('монеты '+r.coins);if(r.ore)parts.push('руда '+r.ore);if(r.medkits)parts.push('аптечки '+r.medkits);return parts.length?parts.join(', '):'бесплатно';}
function objectsOnCell(s:PublicSnapshot,cell:Cell):Hit[]{const hits:Hit[]=[];for(const w of s.walls)if(w.mapId===s.map.id&&same(w.cell,cell))hits.push({kind:'wall',id:w.id});const core=coreRect(s.map);if(s.core.mapId===s.map.id&&(core?cell.x>=core.x&&cell.y>=core.y&&cell.x<core.x+core.width&&cell.y<core.y+core.height:same(s.core.cell,cell)))hits.push({kind:'core',id:s.core.id});for(const f of s.forts)if(f.mapId===s.map.id&&same(f.cell,cell))hits.push({kind:'fort',id:f.id});for(const t of s.towers)if(same(t.cell,cell))hits.push({kind:'tower',id:t.id});for(const b of s.bags)if(same(b.cell,cell))hits.push({kind:'bag',id:b.id});return hits;}
/** Shield, live buffs, rebirth and one line per ability of a monster; appended after the older enemy lines. */
function enemyExtraLines(e:PublicSnapshot['enemies'][number]):string[]{
 const out:string[]=[],buff=e.buff,parts=buff?[buff.speed>1?'скорость ×'+number(buff.speed):'',buff.damage>1?'урон ×'+number(buff.damage):'',buff.armor>0?'броня '+Math.round(buff.armor*100)+'%':''].filter(Boolean):[];
 if(e.maxShield&&e.maxShield>0)out.push('Щит '+number(e.shield??0)+' / '+number(e.maxShield));
 if(parts.length)out.push('Усилено: '+parts.join(', '));
 if(e.reborn)out.push('Воскрес');
 for(const ability of ENEMY_ABILITIES[e.kind]??[])out.push(abilityText(ability));
 out.push(...traitTexts(e.kind));
 return out;
}
export function describe(s:PublicSnapshot,sel:Exclude<Selection,null>):Description|null{
 if(sel.kind==='player')return null;
 if(sel.kind==='cell'){const cell=sel.cell;if(cell.x<0||cell.y<0||cell.x>=s.map.width||cell.y>=s.map.height)return null;const t=s.map.terrain[cell.y*s.map.width+cell.x]!,walkable=s.map.walkable.some(p=>same(p,cell))&&!s.walls.some(w=>same(w.cell,cell)&&wallBlocksHero(s.map,w)),coordinate=formatCoordinate(cell),lines:string[]=[];
  const station=s.map.stations.find(st=>same(st.cell,cell));if(station)lines.push(STATION_NAME[station.kind]);
  s.map.routes.forEach((r,index)=>{if(r.cells.some(c=>same(c,cell)))lines.push('Маршрут врагов '+(index+1)+(same(r.spawn,cell)?' · начало':'')+(same(r.finish,cell)?' · конец':''));});
  if(isRoadTowerCell(s.map,cell)){const tower=s.towers.find(x=>same(x.cell,cell));lines.push(tower?'Дорога · занята: Башня «'+towerName(s,tower.kind)+'»':'Дорога · можно поставить шипы или ловушку');}
  if(s.map.buildable.some(p=>same(p,cell))){const tower=s.towers.find(x=>same(x.cell,cell));lines.push(tower?'Место для башни · занято: Башня «'+towerName(s,tower.kind)+'»':'Место для башни');}
  if(s.map.fortSlots.some(p=>same(p,cell)))lines.push('Место для укрепления');
  if(s.map.entryCells.some(p=>same(p,cell)))lines.push('Точка входа');
  for(const hit of objectsOnCell(s,cell))lines.push('Здесь: '+hitLabel(s,hit));
  return {title:TERRAIN_NAME[t]+(walkable?' · проходимая клетка':' · непроходимая клетка'),coordinate,lines,command:walkable?'Команда движения: !'+coordinate:null};}
 const id=sel.id;
 if(sel.kind==='enemy'){const e=s.enemies.find(x=>x.id===id);if(!e)return null;const route=s.map.routes.findIndex(r=>r.id===e.routeId);
  // A bleed lasts until the enemy dies, so its far expiry is not shown; slow and burn keep their remaining time.
  const effects=e.effects.map(f=>f.kind==='bleed'?'Кровотечение · '+number(f.magnitude)+' урона/с':(f.kind==='slow'?'Замедлен':'Горит')+' · ещё '+seconds(f.remainingGameMs)+' с');
  return {title:ENEMY_NAME[e.kind],coordinate:coordinateOf(e.position),lines:['HP '+number(e.hp)+' / '+number(e.maxHp),'Урон '+number(e.damage)+' · раз в '+seconds(e.attackIntervalGameMs)+' с · дальность '+number(e.attackRangeCells)+' кл.','Скорость '+number(e.speedCellsPerGameSecond)+' кл./с',...e.resistances.map(r=>'Сопротивление: '+RESISTANCE_NAME[r.kind]+' '+Math.round(r.reductionRatio*100)+'%'),...(effects.length?effects:['Без эффектов']),...(route>=0?['Маршрут '+(route+1)]:[]),...enemyExtraLines(e)],command:null};}
 if(sel.kind==='tower'){const t=s.towers.find(x=>x.id===id);if(!t)return null;const coordinate=formatCoordinate(t.cell);
  // watchtower: no level, no upgrade; one hero inside fights with his own weapon, so the card names the occupant or the way in.
  if(t.kind==='watchtower'){const occupant=t.occupantId===undefined?undefined:s.players.find(p=>p.id===t.occupantId),owner=s.players.find(p=>p.id===t.ownerId),wt=['Владелец: '+playerName(s,t.ownerId),'Сама не стреляет · герой внутри бьёт своим оружием: дальность ×1,5, урон ×'+number(WATCHTOWER_DAMAGE_FACTOR),...(occupant?['Дальность '+number(occupant.combat.rangeCells*1.5)+' кл.']:owner?['Дальность с оружием владельца: '+number(owner.combat.rangeCells*1.5)+' кл.']:[]),occupant?'Внутри: '+playerName(s,occupant.id):'Свободна — !залезть '+coordinate];
   if(t.constructionRemainingGameMs!==null)wt.push('Строится · осталось '+gameClock(t.constructionRemainingGameMs)+' игрового времени');
   return {title:'Башня «'+towerName(s,t.kind)+'»',coordinate,lines:wt,command:'Залезть в Discord: !залезть '+coordinate};}
  const next=t.nextUpgrade,lines=t.kind==='beacon'?['Владелец: '+playerName(s,t.ownerId),'Сам не стреляет · усиливает башни в радиусе '+number(t.range)+' кл.']:['Владелец: '+playerName(s,t.ownerId),'Уровень '+t.level,t.kind==='trap'?'Урон 0 · постоянно замедляет на своей клетке':'Урон '+number(t.damage)+' · раз в '+seconds(t.intervalGameMs)+' с · '+(t.kind==='spikes'?'своя клетка':'дальность '+number(t.range)+' кл.')];
  if(t.constructionRemainingGameMs!==null)lines.push('Строится · осталось '+gameClock(t.constructionRemainingGameMs)+' игрового времени');
  if(t.upgradeRemainingGameMs!==null)lines.push('Улучшается · осталось '+gameClock(t.upgradeRemainingGameMs)+' игрового времени');
  for(const e of t.effects)lines.push(EFFECT_NAME[e.kind]+' · '+number(e.magnitude));
  if(t.kind==='trap'&&t.level>=3)lines.push('Продлевает поджог и замедление от других башен на 2 с.');
  lines.push(next?'Следующий уровень '+next.level+': '+resources(next.cost)+(next.available?'':' · пока недоступно'):'Максимальный уровень');
  return {title:'Башня «'+towerName(s,t.kind)+'»',coordinate,lines,command:'Улучшение в Discord: !улучшить '+coordinate};}
 if(sel.kind==='fort'){const f=s.forts.find(x=>x.id===id);if(!f)return null;const onMap=f.mapId===s.map.id,lines=['Владелец: '+playerName(s,f.ownerId),'HP '+number(f.hp)+' / '+number(f.maxHp),'Уровень '+f.level];
  if(f.damage!==null)lines.push('Урон '+number(f.damage)+(f.intervalGameMs!==null?' · раз в '+seconds(f.intervalGameMs)+' с':'')+(f.rangeCells!==null?' · дальность '+number(f.rangeCells)+' кл.':''));
  if(!onMap)lines.push('Не на текущей карте');
  return {title:fortName(s,f.kind),coordinate:onMap?formatCoordinate(f.cell):null,lines,command:onMap&&f.hp<f.maxHp?'Ремонт в Discord: !ремонт '+formatCoordinate(f.cell):null};}
 if(sel.kind==='bag'){const b=s.bags.find(x=>x.id===id);if(!b)return null;const coordinate=formatCoordinate(b.cell);
  return {title:'Сумка: '+b.ownerName,coordinate,lines:['Владелец: '+b.ownerName+'. '+b.items.length+' '+itemsWord(b.items.length),...b.items.map(i=>i.name+' · состояние '+i.condition+'%'),'Подбор: '+(b.pickupAvailable?'возможен сразу':'при подходе')],command:'Подбор в Discord: !подобрать '+(s.bags.some(other=>other.id!==b.id&&same(other.cell,b.cell))?b.id:coordinate)};}
 if(sel.kind==='wall'||sel.kind==='core'){const h=sel.kind==='wall'?s.walls.find(x=>x.id===id):s.core;if(!h||h.id!==id)return null;const onMap=h.mapId===s.map.id,where=onMap?'На текущей карте':'Не на текущей карте · находится на домашней карте';
  // run25: one wall segment per cell of the wall column; a segment at 0 HP is rubble that monsters walk through until it is repaired.
  if(sel.kind==='wall'){const index=s.walls.findIndex(x=>x.id===id),title='Стена '+formatCoordinate(h.cell)+(h.hp<=0?' · разрушена':' · HP '+number(h.hp)+'/'+number(h.maxHp));
   return {title,coordinate:onMap?formatCoordinate(h.cell):null,lines:['HP '+number(h.hp)+' / '+number(h.maxHp)+(h.hp<=0?' · разрушена, герои и враги проходят':h.hp<h.maxHp?' · повреждена':' · цела'),'Сегмент '+(index+1)+' из '+s.walls.length+' · '+wallsLabel(s),where],command:onMap&&h.hp<h.maxHp?'Ремонт в Discord: !ремонт '+formatCoordinate(h.cell):null};}
  return {title:'Ядро',coordinate:onMap?formatCoordinate(h.cell):null,lines:['HP '+number(h.hp)+' / '+number(h.maxHp),where],command:onMap&&h.hp<h.maxHp?'Ремонт в Discord: !ремонт ядро':null};}
 return null;
}
export function hitLabel(s:PublicSnapshot,hit:Hit):string{
 if(hit.kind==='cell')return 'Клетка '+formatCoordinate(hit.cell);
 const id=hit.id;
 if(hit.kind==='player'){const p=s.players.find(x=>x.id===id);return p?p.name+(p.position?' · '+coordinateOf(p.position):''):MISSING_LABEL;}
 if(hit.kind==='enemy'){const e=s.enemies.find(x=>x.id===id);return e?ENEMY_NAME[e.kind]+' · '+coordinateOf(e.position):MISSING_LABEL;}
 if(hit.kind==='tower'){const t=s.towers.find(x=>x.id===id);return t?'Башня «'+towerName(s,t.kind)+'» · '+formatCoordinate(t.cell):MISSING_LABEL;}
 if(hit.kind==='fort'){const f=s.forts.find(x=>x.id===id);return f?fortName(s,f.kind)+' · '+(f.mapId===s.map.id?formatCoordinate(f.cell):'вне карты'):MISSING_LABEL;}
 if(hit.kind==='bag'){const b=s.bags.find(x=>x.id===id);return b?'Сумка: '+b.ownerName+' · '+formatCoordinate(b.cell):MISSING_LABEL;}
 const h=hit.kind==='wall'?s.walls.find(x=>x.id===id):s.core;
 if(!h||h.id!==id)return MISSING_LABEL;
 return hit.kind==='wall'?'Стена'+(h.mapId===s.map.id?' '+formatCoordinate(h.cell):''):'Ядро'+(h.mapId===s.map.id?' · '+formatCoordinate(h.cell):'');
}
export function selectionKey(sel:Selection):string|null{if(!sel)return null;if(sel.kind==='cell')return 'cell:'+sel.cell.x+','+sel.cell.y;return sel.kind+':'+sel.id;}
