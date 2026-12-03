import type {ActionView,Resources,PublicCatalogs,Phase,EnemyKind,Role,Skill,TrainingSkill,HelpAction,HelpGroup,HelpReference} from '../shared/contracts.js';
import type {GameConfig} from '../domain/config.js';
import {ENEMY_INFO,ENEMY_TRAITS,abilityText,enemyAtlasSprite,traitTexts} from '../shared/enemies.js';
import {STARTER_CATALOG_ID,STARTER_MELEE_CATALOG_ID,starterLoadoutText,RESOURCE_CHARGES,weaponPenetration,isMedkitAction,MEDKIT_HP_PER_MEDICINE_RANK,itemEffectText,repairHpPerCycle} from '../domain/config.js';
import {SKILL_NAMES,isMeleeWeapon,shopRequirementText,RAILGUN_BEAM_RULE,MELEE_SPLASH_TARGETS,WATCHTOWER_DAMAGE_FACTOR,ORE_PURCHASE_COINS,ORE_SALE_COINS} from '../shared/contracts.js';
import {HD_ATTACK_SPEED_BONUS,HD_DEFENSE_MELEE_ABSORPTION,HD_DEFENSE_RANGE_BONUS,MELEE_DAMAGE_ABSORPTION,MELEE_DAMAGE_FACTOR,MELEE_SPEED_BONUS,weaponDamageBonus} from '../domain/progression.js';
import {safeReplyText} from './safe-reply-text.js';
import {plainName} from './discord-table.js';
import {HD_REPAIR_WORK_DIVISOR} from '../domain/construction.js';

// One source for the numbers and wording of the rules: the bot's `!помощь` / `!магазин` tables (help-presentation.ts,
// shop-presentation.ts) and the site's «Как играть» page (GET /api/help) both use these functions.
// This module must not import russian-presentation.ts: that module imports it (no import cycle).

import {PHASE_TITLES} from '../shared/phase-names.js';
export {PHASE_TITLES};
export const PHASE_LETTERS:Record<string,string>={preparation:'П','td-build':'С','td-assault':'Ш','hero-defense':'О'};
export {SKILL_NAMES};
// Order of the help rows: camp, field, TD, HD. Ids not listed sort last (rank 99, then by id).
export const HELP_ORDER=['join','cancel','train-shooting','train-endurance','train-medicine','mine','buy','move','use-consumable','self-heal-order','build-tower','upgrade-tower','build-fort','repair','revive','heal','pickup'];
// Actions whose price depends on the item, type or level: the table shows «маг.» and the shop lists the prices.
export const HELP_VARIABLE_PRICE:ReadonlySet<string>=new Set(['buy','build-tower','upgrade-tower','build-fort']);
const prose=(text:string)=>safeReplyText(text.normalize('NFC'));

export const costText=(value:Partial<Resources>):string=>'монеты '+(value.coins??0)+', руда '+(value.ore??0)+', аптечки '+(value.medkits??0);
export const helpRank=(id:string):number=>{const index=HELP_ORDER.indexOf(id);return index<0?99:index;};
// The medkit column is shown when any fixed price among the listed actions spends medkits.
export const helpWithMedkits=(actions:readonly ActionView[]):boolean=>actions.some(a=>!HELP_VARIABLE_PRICE.has(a.commandType)&&a.cost.medkits>0);
// The table key is the first word of the syntax; a cell placeholder (!АБ23) is replaced by the action name.
export const helpKey=(a:ActionView):string=>{const word=a.syntax.replace(/^!/u,'').split(/\s+/u)[0]??'';return prose(/^[а-яё]+[0-9]+$/iu.test(word)?a.name.toLocaleLowerCase('ru'):word);};
export const helpPrice=(a:ActionView,withMedkits:boolean):string=>HELP_VARIABLE_PRICE.has(a.commandType)?'маг.':a.cost.coins===0&&a.cost.ore===0&&a.cost.medkits===0?'—':a.cost.coins+'/'+a.cost.ore+(withMedkits?'/'+a.cost.medkits:'');
export const helpTime=(a:ActionView,config:GameConfig):string=>a.commandType==='train'?'разное':a.commandType==='revive'?Math.ceil(config.injury.reviveBaseGameMs/1000)+' с*':a.durationGameMs!==null?Math.ceil(a.durationGameMs/1000)+' с':'—';
export const helpAnyPhase=(a:ActionView):boolean=>a.commandType==='join'||a.commandType==='cancel';
export const helpPhases=(a:ActionView):string=>helpAnyPhase(a)?'любая':a.phases.map(phase=>PHASE_LETTERS[phase]??phase).join(',');
export const helpLegend=(withMedkits:boolean):string=>'Цена: монеты/руда'+(withMedkits?'/аптечки':'')+'; «—» — бесплатно; «маг.» — по предмету, типу или уровню, см. `!магазин`. Время — с игры. Фазы: П — подготовка, С — строительство TD, Ш — штурм TD, О — оборона героев.';

// Per-action facts; the bot joins them as "key — fact" into the note lines below its table.
export const helpOutput=(a:ActionView):string|null=>{
 const o=a.output;
 if(a.commandType==='train')return 'прогресс навыка'+(o.xp?' и '+o.xp+' XP за новый ранг':'');
 const parts=[
  ...(o.xp?[o.xp+' XP']:[]),
  ...(['shooting','endurance','medicine'] as const).flatMap(skill=>o.skillRanks[skill]?[o.skillRanks[skill]+' ранг ('+SKILL_NAMES[skill]+')']:[]),
  ...(Object.values(o.resources).some(v=>v!==0)?[costText(o.resources)]:[]),
 ];
 return parts.length?parts.join(' и '):null;
};
export const helpCooldown=(a:ActionView):string|null=>a.cooldownGameMs>0?Math.ceil(a.cooldownGameMs/1000)+' с игры':null;
export const helpHealth=(a:ActionView):string[]=>[
 ...(a.restoreHp!==null?['восстанавливает '+a.restoreHp+' HP'+(isMedkitAction(a.commandType)?' базово и ещё '+MEDKIT_HP_PER_MEDICINE_RANK+'% от базы за ранг медицины':'')]:[]),
 ...(a.restoreHpRatio!==null?['восстанавливает '+Math.round(a.restoreHpRatio*100)+'% HP']:[]),
];
export const helpLimits=(a:ActionView):string[]=>[
 ...(a.maxPerWave!==null?['максимум '+a.maxPerWave+' за волну']:[]),
 ...(a.maxLevel!==null?['максимум '+a.maxLevel+' ур.']:[]),
 ...(a.requiredLevel>1?['уровень '+a.requiredLevel]:[]),
 ...(a.requiredUnlock?['нужно открытие '+prose(a.requiredUnlock)]:[]),
];
export const helpSpecial=(a:ActionView):string|null=>a.commandType==='join'?'вступление в любой фазе; развёртывание живого героя — в подходящей подготовке':a.commandType==='cancel'?'доступна также в госпитале':a.commandType==='buy'?'герой подойдёт к лавке и купит товар':a.commandType==='self-heal-order'?'до полного HP или конца запаса. Остановка по !отмена':a.commandType==='revive'?'герой подходит сам: без цели к ближайшему раненому, с ID или клеткой к указанному':a.commandType==='heal'?'герой подходит сам: без цели к ближайшему союзнику с неполным HP, с ID или клеткой к указанному':a.commandType==='pickup'?'герой подходит сам; без цели выбирает ближайшую достижимую сумку и уносит её целиком':a.commandType==='upgrade-tower'?'без клетки улучшает свою башню самого низкого уровня; при равном уровне выбирает первую по карте сверху вниз, слева направо':null;
export const helpReviveNote=(key:string,config:GameConfig):string=>'* '+key+': базовое время '+config.injury.reviveBaseGameMs/1000+' с игры; медик '+config.injury.medicReviveGameMs/1000+' с; скидка за ранг медицины '+config.progression.reviveDiscountGameMs/1000+' с, минимум '+config.progression.minReviveGameMs/1000+' с; +'+config.injury.repeatReviveGameMs/1000+' с за каждую прежнюю помощь этому герою в волне.';

// The notes under the help table, in the bot's order. A group is packed by the bot into lines "prefix entry; entry."; a line stays as it is.
export type HelpNote={prefix:string;entries:string[];sep:string}|{line:string};
export function helpNotes(actions:readonly ActionView[],syntaxLines:readonly string[],config:GameConfig):HelpNote[] {
 const key=helpKey,notes:HelpNote[]=[];
 const group=(prefix:string,entries:string[],sep:string)=>notes.push({prefix,entries,sep});
 group('Названия: ',actions.filter(a=>prose(a.name).toLocaleLowerCase('ru')!==key(a)).map(a=>key(a)+' — '+prose(a.name)),'; ');
 // The fixed syntax lines show placeholders (К13, АБ23) and alternatives, so a word is shown when it appears in them; a syntax with a word they do not print gets a packed note.
 const hardSyntax=syntaxLines.join('\n');
 const shown=(syntax:string)=>syntax.replace(/^!/u,'').split(/\s+/u).every(word=>/^[А-ЯЁа-яё]{1,2}\d+$/u.test(word)||hardSyntax.includes(word));
 group('Синтаксис: ',actions.filter(a=>!shown(a.syntax)).map(a=>'`'+plainName(prose(a.syntax))+'`'),'; ');
 group('Выход: ',actions.flatMap(a=>{const o=helpOutput(a);return o?[key(a)+' — '+o]:[];}),'; ');
 const ranges=new Map<number,string[]>();
 for(const a of actions)if(a.interactionRangeCells!==null)ranges.set(a.interactionRangeCells,[...(ranges.get(a.interactionRangeCells)??[]),key(a)]);
 for(const [cells,keys] of ranges)group('Дальность в момент действия (расстояние до цели ≤ '+cells+' кл.): ',keys,', ');
 // The repeat action uses the same cooldown and HP per medkit as the single-use action.
 const effects=actions.some(a=>a.commandType==='use-consumable')?actions.filter(a=>a.commandType!=='self-heal-order'):actions;
 group('Восстановление: ',effects.flatMap(a=>{const c=helpCooldown(a);return c?[key(a)+' — '+c]:[];}),'; ');
 group('Здоровье: ',effects.flatMap(a=>helpHealth(a).map(h=>key(a)+' — '+h)),'; ');
 group('Ограничения: ',actions.flatMap(a=>helpLimits(a).map(l=>key(a)+' — '+l)),'; ');
 for(const a of actions)if(a.commandType==='revive')notes.push({line:helpReviveNote(key(a),config)});
 group('Особо: ',actions.flatMap(a=>{const s=helpSpecial(a);return s?[key(a)+' — '+s]:[];}),'; ');
 group('Стартовое снаряжение: ',[starterLoadoutText(config).slice(0,-1)],'; ');
 if(actions.some(a=>a.commandType==='buy')&&config.catalogs.shop.some(item=>item.category==='weapon'&&item.requiredSkill))group('Оружие в магазине: ',['Новое огнестрельное оружие открывается за ранги стрельбы, оружие ближнего боя — за ранги выносливости. См. !магазин'],'; ');
 const railgun=config.catalogs.weapons.find(weapon=>weapon.kind==='railgun'),railgunOffer=config.catalogs.shop.find(item=>item.id==='railgun');
 if(railgun&&railgunOffer)group('Рельсотрон: ',[
  'Захват цели до '+railgun.range+' кл. Выстрел раз в '+seconds(railgun.intervalGameMs)+' с. '+RAILGUN_BEAM_RULE,
  'Цена '+shopPrice(railgunOffer.cost,railgunOffer.cost.medkits>0)+' (монеты/руда'+(railgunOffer.cost.medkits>0?'/аптечки':'')+')'+(railgunOffer.requiredSkill?', '+shopRequirementText(railgunOffer):'')+'.',
 ],' ');
 const combatSkills=(['shooting','endurance'] as const).filter(skill=>actions.some(a=>a.commandType==='train'&&a.output.skillRanks[skill]));
 if(combatSkills.length)group('Навыки: ',combatSkills.map(skill=>SKILL_NAMES[skill]+' — '+skillEffect(skill,config).slice(0,-1)),'. ');
 if(actions.some(a=>a.commandType==='build-fort'||a.commandType==='build-tower'))group('Строительство: ',[skillEffect('construction',config)],' ');
 const camp=actions.filter(a=>a.commandType==='train'||a.commandType==='mine');
 if(actions.some(a=>a.commandType==='repair'))group('Ремонт: ',['Без цели герой обходит стены, ядро и повреждённые укрепления. Разрушенные баррикады и турели строятся заново. Цена за один цикл. !отмена возвращает резерв текущего цикла.'],', ');
 if(actions.some(a=>a.commandType==='repair'))group('Скорость ремонта: ',[
  'За цикл восстанавливается до '+repairHpPerCycle('preparation',config)+' HP в подготовке и до '+repairHpPerCycle('hero-defense',config)+' HP в обороне героев',
 ],', ');
 if(camp.length)group('Задания лагеря: ',[
  'Задания сохраняются между подготовками. Ускорение ×4 требует активности, вклада в прошлую волну и остатка дневного лимита ('+config.activity.speedupDailyGameMs/3600000+' ч игры).',
  'Ранг 2 требует '+config.tasks.trainingGameMs/1000+' с активной тренировки с нуля. Каждый следующий порог общего времени в 1,5 раза выше.',
 ],'; ');
 return notes;
}

// The fixed syntax lines of `!помощь`, also listed on the site.
export const helpSyntaxLines=(limits:GameConfig['limits']):string[]=>[
 '`!старт`; `!помощь`; `!статус`; `!инвентарь`; `!магазин`; `!таланты`; `!летопись`; `!разведка`. `!выйти` — выход в начале следующего цикла. При поражении герой теряет снаряжение до выхода. `!старт` отменяет выход.',
 '`!К23` — идти сразу и запомнить точку обороны. `!позиция К23` — задать точку обороны без прерывания текущего задания. `!отмена` — остановить задачу и очистить очередь.',
 '`!!` ставит действие в очередь. Добыча и тренировка идут последними, новая заменяет предыдущую.',
 '`!тир`; `!выносливость`; `!медицина`; `!руда`. `!купить id [количество]`, например `!купить аптечка 15`. На рынке `!купить-руду 10` — '+ORE_PURCHASE_COINS+' монеты за руду, `!продать руда 10` — '+ORE_SALE_COINS+'. `!экипировать автомат`, `!экипировать броня`. Для одинаковых предметов укажите ID.',
 '`!мороз К13`, `!огонь К13`, `!пулемёт К13`, `!баллиста`, `!мортира`, `!тесла`, `!маяк`. `!шипы К13` и `!ловушка К13` на маршруте. `!огонь Р10-Р13` — ряд. `!улучшить` или `!улучшить К13`.', '`!оборона`; `!атака`; `!медик`. `!баррикада К13` и `!турель К13` — в проходимой клетке вне стены, ядра и правого края. `!баррикада К2-К24` — ряд по прямой.',
 '`!ремонт` — чинить всё на заставе, пока хватает ресурсов. `!ремонт стена` — только стены. `!ремонт ядро` или `!ремонт К13` — одна цель.',
 '`!помочь [ID/клетка]`; `!лечить [ID/клетка]` — медик лечит до полного HP или конца аптечек. `!подобрать [ID/клетка]`; `!аптечка` — одна аптечка на себя. Лечиться повторно — `!лечиться`.',
 'Slash-команды: `/start`; `/leave`; `/help`; `/status`; `/inventory`; `/shop`; `/cancel`; `/mine`.',
 '`/move cell`; `/anchor cell`; `/train skill` (shooting/endurance/medicine); `/buy id [quantity]`; `/buy-ore [quantity]`; `/sell [quantity]`; `/equip selector`.',
 '`/tower kind cell` (frost/fire/machinegun/spikes/trap); `/upgrade [cell]`; `/role role` (defense/attack/medic); `/fort kind cell` (barricade/sentry); `/repair [target]` (wall/core/клетка).',
 '`/revive [selector]`; `/heal [selector]`; `/pickup [selector]`; `/use`; `/heal-self`. cell — клетка; id — ID каталога; selector — ID либо клетка цели.',
 'На поле действует живой развёрнутый герой. Действия в мире поддерживают активность. Справка доступна в госпитале. Лимит '+limits.inputsPerSecond+' команды/с, всплеск '+limits.burst+'; длина до '+limits.commandLength+' символов.'
];

// ---- Shop (`!магазин`) ----
type Cost={coins:number;ore:number;medkits:number};
type ShopItem=PublicCatalogs['shop'][number];
type Tower=PublicCatalogs['towers'][number];
const phaseWords:Partial<Record<string,string>>={preparation:'подготовке','td-build':'строительстве TD','td-assault':'штурме TD','hero-defense':'обороне героев'};
const plural=(n:number,one:string,few:string,many:string)=>{const tens=n%10,rest=n%100;return tens===1&&rest!==11?one:tens>=2&&tens<=4&&(rest<12||rest>14)?few:many;};
export const shopPhaseText=(list:readonly string[]):string=>{const words=list.map(phase=>phaseWords[phase]??phase);return 'в '+(words.length<=1?words.join(''):words.slice(0,-1).join(', ')+' и '+words[words.length-1]);};
// The medkit column of the shop is shown when any shop, tower, upgrade or fort price spends medkits.
export const shopWithMedkits=(config:GameConfig):boolean=>{const towers=config.catalogs.towers;return [...config.catalogs.shop.map(e=>e.cost),...towers.map(t=>t.cost),...towers.flatMap(t=>t.levels.flatMap(l=>l.upgradeCost?[l.upgradeCost]:[])),...config.catalogs.forts.map(f=>f.cost)].some(cost=>cost.medkits>0);};
export const shopPrice=(cost:Cost,withMedkits:boolean):string=>cost.coins+'/'+cost.ore+(withMedkits?'/'+cost.medkits:'');
export const shopLegend=(withMedkits:boolean):string=>'Цена: монеты/руда'+(withMedkits?'/аптечки':'')+'.';
export const shopBuyLine=(config:GameConfig):string=>{const buyAction=config.catalogs.actions.find(a=>a.commandType==='buy');return 'Команда `!купить название` доступна '+(buyAction?shopPhaseText(buyAction.phases):'в подготовке')+'. Герой сам подойдёт к лавке и купит товар. Подходит и ID. Для набора аптечек используйте `!купить аптечка 15`.';};
export const shopFortLine=(config:GameConfig):string|null=>{const fortAction=config.catalogs.actions.find(a=>a.commandType==='build-fort');return fortAction?'Строятся '+shopPhaseText(fortAction.phases)+'.':null;};
// Upgrade price to level `to` (2, 3, …) or null when the tower has none.
export const towerUpgradeCost=(t:Tower,to:number):Cost|null=>t.levels.find(l=>l.level===to-1)?.upgradeCost??null;
export function shopItemNotes(e:ShopItem,config:GameConfig):string[] {
 const name=prose(e.name),pct=(v:number)=>Math.round(v*100)+'%',wp=config.catalogs.weapons.find(x=>x.kind===e.id);
 if(e.category==='weapon'&&wp)return [...(e.id===STARTER_CATALOG_ID?[starterLoadoutText(config)+' При выписке из госпиталя стартовый пистолет выдаётся, если нет пригодного оружия.']:[]),...(weaponPenetration(config,wp.kind)>0?[name+': пробитие брони '+pct(weaponPenetration(config,wp.kind))+'.']:[]),...(wp.maxTargets>1?[name+': конус, урон каждой цели.']:[]),...(wp.kind==='railgun'?['Захват цели до '+wp.range+' кл. '+RAILGUN_BEAM_RULE]:[]),...(isMeleeWeapon(wp.kind)?[name+': в руке +'+pct(MELEE_SPEED_BONUS)+' скорости и входящий урон −'+pct(MELEE_DAMAGE_ABSORPTION)+' (с бронёй −'+pct(MELEE_DAMAGE_ABSORPTION+config.gear.armorReduction)+').']:[])];
 if(e.category==='armor')return [name+': входящий урон −'+pct(config.gear.armorReduction)+'.'];
 if(e.category==='consumable'&&Object.hasOwn(RESOURCE_CHARGES,e.id)){
  const effect=itemEffectText(config,e.id);
  return effect?[effect]:[];
 }
 const d=prose(e.description).trim();
 return d&&d!==name?[name+': '+d+(/[.!?]$/u.test(d)?'':'.')]:[];
}
const percentText=(v:number):string=>Math.round(v*100)+'%';
// Short effect of a shop item for the `!магазин` gear table.
export function shopGearEffect(e:ShopItem,config:GameConfig):string {
 if(e.category==='armor')return 'входящий урон −'+percentText(config.gear.armorReduction);
 if(e.category==='consumable'&&Object.hasOwn(RESOURCE_CHARGES,e.id))return '+1 заряд; себе +'+config.gear.rationHp+' HP';
 return prose(e.description).trim().replace(/[.!?]$/u,'');
}
// The held melee bonus line of the shop; the armor figure includes the armor reduction.
export function shopMeleeNote(config:GameConfig):string {
 return 'В руке: +'+percentText(MELEE_SPEED_BONUS)+' скорости, входящий урон −'+percentText(MELEE_DAMAGE_ABSORPTION)+' (с бронёй −'+percentText(MELEE_DAMAGE_ABSORPTION+config.gear.armorReduction)+').';
}
// The tower timing line under the tower table; every upgrade duration of a non-uniform tower is listed.
export function towerTimingNote(towers:readonly Tower[]):string|null {
 if(!towers.length)return null;
 // A one-level tower (the watchtower) next to upgradeable ones keeps the common line and is named once as having no upgrades.
 const fixed=towers.filter(t=>t.maxLevel===1),upgradeable=towers.filter(t=>t.maxLevel>1);
 if(fixed.length&&upgradeable.length)return towerTimingNote(upgradeable)+' '+fixed.map(t=>prose(t.name)).join(', ')+' — без улучшений, стройка '+Math.ceil(fixed[0]!.buildDurationGameMs/1000)+' с игры.'+(fixed.some(t=>t.kind==='watchtower')?' Сторожевая: `!вышка К13` (строительство 15+), `!залезть К13` / `!слезть` — герой стреляет из неё своим оружием, дальность ×1,5, урон ×'+WATCHTOWER_DAMAGE_FACTOR.toLocaleString('ru-RU')+', цель — ПКМ по монстру → «Атаковать».':'');
 const maxLevel=Math.max(...towers.map(t=>t.maxLevel));
 const maxLevels=new Set(towers.map(t=>t.maxLevel));
 const builds=new Set(towers.map(t=>t.buildDurationGameMs));
 const upgrades=new Set(towers.flatMap(t=>t.levels.flatMap(l=>l.upgradeDurationGameMs===null?[]:[l.upgradeDurationGameMs])));
 const M=maxLevel;
 if(maxLevels.size===1&&builds.size===1&&upgrades.size<=1){
  const B=Math.ceil([...builds][0]!/1000);
  if(upgrades.size===0)return 'Башни: максимум '+M+' '+plural(M,'уровень','уровня','уровней')+', стройка '+B+' с игры.';
  const U=Math.ceil([...upgrades][0]!/1000);
  return 'Башни: максимум '+M+' '+plural(M,'уровень','уровня','уровней')+', '+(B===U?'стройка и каждое улучшение — '+B+' с игры.':'стройка '+B+' с игры, каждое улучшение — '+U+' с игры.');
 }
 const parts=towers.map(t=>{const ups=t.levels.flatMap(l=>l.upgradeDurationGameMs===null?[]:[Math.ceil(l.upgradeDurationGameMs/1000)]);return prose(t.name)+' — максимум '+t.maxLevel+' ур., стройка '+Math.ceil(t.buildDurationGameMs/1000)+' с'+(ups.length?', '+(ups.length===1?'улучшение ':'улучшения ')+ups.join('/')+' с':'');});
 return 'Башни: '+parts.join('; ')+'.';
}
// "Нужно открытие «name»: ids." lines: an unlock that only repeats the item's level requirement is not listed.
export function shopUnlockNotes(entries:readonly ShopItem[],config:GameConfig):string[] {
 const unlockGroups=new Map<string,string[]>();
 for(const e of entries){
  if(e.requiredUnlock===null)continue;
  const unlock=config.progression.unlocks.find(u=>u.id===e.requiredUnlock);
  if(unlock&&unlock.level<=e.requiredLevel&&(unlock.skill===null||e.requiredSkill))continue;
  const name=prose(unlock?.name??e.requiredUnlock);
  unlockGroups.set(name,[...(unlockGroups.get(name)??[]),e.id]);
 }
 return [...unlockGroups].map(([name,ids])=>'Нужно открытие «'+name+'»: '+ids.join(', ')+'.');
}

// ---- «Как играть» page (GET /api/help) ----
const PHASE_ORDER:Phase[]=['preparation','td-build','td-assault','hero-defense'];
const PHASE_PLACES:Record<Phase,string>={'preparation':'Лесной лагерь','td-build':'Поле обороны','td-assault':'Поле обороны','hero-defense':'Застава'};
const PHASE_SUMMARIES:Record<Phase,string>={
 'preparation':'Тренировки, добыча руды, покупки, укрепления и ремонт.',
 'td-build':'Башни ставятся на строительные клетки. Шипы и ловушки ставятся только на маршруте.',
 'td-assault':'Враги идут по дороге, башни стреляют сами. Строить и улучшать можно и сейчас.',
 'hero-defense':'Враги приходят волнами с правого края и ломают стены и укрепления, только если путь закрыт. Герои проходят сквозь стены и укрепления и атакуют сами; помогайте раненым, лечите, чините, подбирайте сумки.',
};
const PHASE_UNTIL:Record<Phase,string|null>={'preparation':null,'td-build':null,'td-assault':'пока враги на поле','hero-defense':'пока есть враги и цело ядро'};
const ROLE_TITLES:Record<Role,[string,string]>={defense:['Оборона','!оборона'],attack:['Атака','!атака'],medic:['Медик','!медик']};
const pct=(v:number)=>Math.round(v*100);
const seconds=(ms:number)=>ms/1000;
function skillEffect(skill:Skill,config:GameConfig):string {
 const pr=config.progression;
 const percent=(value:number)=>(value*100).toLocaleString('ru',{maximumFractionDigits:2})+'%';
 if(skill==='shooting')return '+'+percent(pr.damagePerShooting)+' урона огнестрельного оружия за ранг, до +'+percent(weaponDamageBonus(pr.rankCap,STARTER_CATALOG_ID,config))+'.';
 if(skill==='endurance')return '+'+pr.hpPerEndurance+' HP, +'+percent(pr.damagePerShooting*MELEE_DAMAGE_FACTOR)+' урона в ближнем бою и +'+percent(pr.speedPerEndurance)+' базовой скорости за ранг. На '+pr.rankCap+' ранге до +'+percent(weaponDamageBonus(pr.rankCap,STARTER_MELEE_CATALOG_ID,config))+' урона и +'+percent(Math.min(pr.maxSpeedBonus,pr.speedPerEndurance*pr.rankCap))+' скорости.';
 if(skill==='construction')return '−4% времени ремонта, строительства и улучшения башен за ранг, до −80%.Опыт за работу над башнями, стенами и укреплениями. В обороне героев ремонт даёт в '+HD_REPAIR_WORK_DIVISOR+' раз меньше опыта строительства. Первый ранг за '+seconds(config.tasks.trainingGameMs/2)+' с активной работы при обычной скорости. На рангах 5, 10, 15 и 20 укрепления в обороне героев дешевле на 5, 10, 15 и 20% соответственно. Цена округляется вверх до целых ресурсов. На карте TD действуют базовые цены.';
 return 'Помощь раненому быстрее на '+seconds(pr.reviveDiscountGameMs)+' с за ранг, минимум '+seconds(pr.minReviveGameMs)+' с.'+' Каждый тренирующий медицину в госпитале добавляет 50% к базовой скорости восстановления пациентов. На 10 ранге через 2 с после начала каждой подготовки герой запускает целебную волну: все живые герои на карте восстанавливают 25% максимального HP, на 20 ранге — до полного HP.';
}
// Command chip: the syntax without its cell placeholders (`!мороз К13` → `!мороз`).
const chipOf=(syntax:string)=>prose(syntax).split(/\s+/u).filter((word,i)=>i===0||!/^[А-ЯЁ]{1,2}\d+$/u.test(word)).join(' ');
const groupOf=(a:ActionView):HelpGroup=>helpAnyPhase(a)||PHASE_ORDER.every(phase=>a.phases.includes(phase))?'any':a.phases.every(phase=>phase==='td-build'||phase==='td-assault')?'field':a.phases.length===1&&a.phases[0]==='preparation'?'camp':'outpost';

// The whole reference; it depends on config only (no player or world), so the server builds it once at start.
export function buildHelpReference(config:GameConfig):HelpReference {
 const actions=[...config.catalogs.actions].sort((a,b)=>helpRank(a.id)-helpRank(b.id)||(a.id<b.id?-1:a.id>b.id?1:0));
 const withMedkits=helpWithMedkits(actions),syntaxLines=helpSyntaxLines(config.limits);
 const views:HelpAction[]=actions.map(a=>({id:a.id,key:helpKey(a),command:prose(a.syntax),name:prose(a.name),group:groupOf(a),
  price:helpPrice(a,withMedkits),time:helpTime(a,config),phases:helpPhases(a),phaseIds:[...a.phases],
  output:helpOutput(a),cooldown:helpCooldown(a),rangeCells:a.interactionRangeCells,health:helpHealth(a),limits:helpLimits(a),special:helpSpecial(a)}));
 const notes:{title:string;entries:string[]}[]=[];let reviveNote:string|null=null;
 for(const note of helpNotes(actions,syntaxLines,config)){if('line' in note)reviveNote=note.line;else if(note.entries.length)notes.push({title:note.prefix.replace(/: $/u,''),entries:note.entries});}
 const shopMedkits=shopWithMedkits(config),price=(cost:Cost)=>shopPrice(cost,shopMedkits);
 const towers=config.catalogs.towers,maxLevel=Math.max(1,...towers.map(t=>t.maxLevel));
 const levels=Array.from({length:maxLevel-1},(_,i)=>i+2);
 const train=(skill:TrainingSkill)=>actions.find(a=>a.commandType==='train'&&a.output.skillRanks[skill]);
 const pr=config.progression,inj=config.injury,ro=config.roles;
 const skillName=(skill:Skill)=>SKILL_NAMES[skill]!;
 const capital=(text:string)=>text.charAt(0).toLocaleUpperCase('ru')+text.slice(1);
 return {
  version:1,
  map:{width:config.maps.width,height:config.maps.height,alphabet:config.catalogs.coordinateAlphabet},
  starter:{coins:config.starter.coins,ore:config.starter.ore,medkits:config.starter.medkits,hp:config.starter.hp},
  phases:PHASE_ORDER.map(id=>({id,letter:PHASE_LETTERS[id]!,title:PHASE_TITLES[id],place:PHASE_PLACES[id],
   gameSeconds:id==='preparation'?seconds(config.phases.preparationGameMs):id==='td-build'?seconds(config.phases.tdBuildGameMs):null,until:PHASE_UNTIL[id],summary:PHASE_SUMMARIES[id],
   commands:views.filter(v=>v.group!=='any'&&v.phaseIds.includes(id)).map(v=>'!'+v.key)})),
  outcomes:{victory:'Застава удержана. Снаряжение распределено по правилам победы, опыт волны начислен.',defeat:'Ядро уничтожено. Снаряжение потеряли все, кто состоял в отряде к концу боя. Ресурсы, уровень и опыт забега сброшены; ранги навыков, открытия и достижения сохранены. Участники проигранного забега получают стартовый комплект.'},
  legend:helpLegend(withMedkits),actions:views,notes,reviveNote,syntaxLines,
  shop:{
   legend:shopLegend(shopMedkits),buyLine:shopBuyLine(config),
   items:config.catalogs.shop.map(e=>{const wp=e.category==='weapon'?config.catalogs.weapons.find(x=>x.kind===e.id):undefined;
    return {id:e.id,name:prose(e.name),category:e.category,price:price(e.cost),level:e.requiredLevel,requirement:shopRequirementText(e),notes:shopItemNotes(e,config),
     weapon:wp?{damage:wp.damage,targets:MELEE_SPLASH_TARGETS[wp.kind]??(wp.kind==='railgun'?'все на линии':wp.maxTargets>1?'до '+wp.maxTargets:'1'),range:wp.range,interval:wp.intervalGameMs/1000+' с'}:null};}),
   unlockNotes:shopUnlockNotes(config.catalogs.shop,config),
   towerLevels:levels.map(k=>'→'+k),
   towers:towers.map(t=>({kind:t.kind,name:prose(t.name),price:price(t.cost),upgrades:levels.map(k=>{const up=towerUpgradeCost(t,k);return up?price(up):'—';}),damage:t.levels[0]?.damage??0,rangeCells:t.levels[0]?.rangeCells??0})),
   towerNote:towerTimingNote(towers),
   forts:config.catalogs.forts.map(f=>({kind:f.kind,name:prose(f.name),price:price(f.cost),build:Math.ceil(f.durationGameMs/1000)+' с',hp:f.maxHp,damage:f.damage,rangeCells:f.rangeCells})),
   fortNote:shopFortLine(config),
  },
  injury:{bleedSeconds:seconds(inj.bleedGameMs),hospitalMinutes:inj.hospitalWallMs/60000,restoredHpPercent:pct(inj.restoredHpRatio),maxRevivesPerWave:inj.maxRevivesPerWave,
   reviveSeconds:seconds(inj.reviveBaseGameMs),medicReviveSeconds:seconds(inj.medicReviveGameMs),minReviveSeconds:seconds(pr.minReviveGameMs),repeatReviveSeconds:seconds(inj.repeatReviveGameMs),
   medkits:actions.find(a=>a.commandType==='revive')?.cost.medkits??0},
  roles:(['defense','attack','medic'] as const).map(id=>({id,title:ROLE_TITLES[id][0],command:ROLE_TITLES[id][1],
   text:id==='defense'?'Ищет достижимые позиции для атаки. Сначала защищает ядро, затем перехватывает врагов внутри стены и атакующих стену. Когда целей больше нет, остаётся на месте. Командой `!позиция К23` можно назначить точку, которую герой займёт, когда освободится. Пассивные герои действуют так же.'+' В обороне героев: дальность оружия дальнего боя +'+pct(HD_DEFENSE_RANGE_BONUS)+'%, с оружием ближнего боя входящий урон ещё −'+pct(HD_DEFENSE_MELEE_ABSORPTION)+'%.'
    :id==='attack'?'На HD сразу бежит к ближайшему достижимому врагу. По пути может перехватить врага в дальности оружия, если между ним и текущей целью не меньше двух клеток. После гибели цели снова выбирает ближайшего врага.'+' В обороне героев скорость атаки +'+pct(HD_ATTACK_SPEED_BONUS)+'%.'
    :'Ищет в радиусе '+ro.medicAcquire+' кл. раненых и союзников ниже '+pct(ro.medicHealThreshold)+'% HP; поднимает раненых за '+seconds(inj.medicReviveGameMs)+' с.'+((ro.medicSpeedFactor??1)!==1?' Ходит в '+String(ro.medicSpeedFactor).replace('.',',')+' раза быстрее защитника и атакующего.':'')})),
  skills:(['shooting','endurance','medicine','construction'] as const).map(id=>{const t=id==='construction'?undefined:train(id);return {id,name:capital(skillName(id)),command:t?chipOf(t.syntax):null,
   effect:skillEffect(id,config)+(id==='construction'?' В лагере можно разобрать своё укрепление через меню по ПКМ. Разбор занимает столько же времени, сколько строительство, даёт опыт навыка и возвращает половину цены с округлением вниз.':'')};}),
  unlocks:pr.unlocks.map(u=>({name:prose(u.name),requirement:u.skill?skillName(u.skill)+' '+u.rank+(u.level>1?', ур. '+u.level:''):'ур. '+u.level})),
  enemies:config.combat.enemies.filter(e=>!e.summonOnly).map(e=>({kind:e.kind,name:ENEMY_INFO[e.kind].name,atlasSprite:enemyAtlasSprite(e.kind),hp:e.hp,speed:e.speed,damage:e.damage,fromWave:e.unlockWave,...(e.bossOnly?{boss:true}:{}),...((e.abilities?.length||ENEMY_TRAITS[e.kind])?{abilities:[...(e.abilities??[]).map(abilityText),...traitTexts(e.kind)]}:{})})),
  rules:{maxJoined:config.limits.maxJoined,inactiveMinutes:config.activity.inactiveWallMs/60000,inputsPerSecond:config.limits.inputsPerSecond,burst:config.limits.burst,commandLength:config.limits.commandLength,levelCap:pr.levelCap,rankCap:pr.rankCap,xpPerLevel:pr.nextLevelXpFactor},
 };
}
// The help page is auxiliary: a reference that fails to build must not stop the site. undefined → /api/help answers 404
// and /help shows its own «unavailable» note.
export function helpReferenceJson(config:GameConfig):string|undefined {
 try{return JSON.stringify(buildHelpReference(config));}catch{return undefined;}
}
