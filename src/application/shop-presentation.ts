import {itemEffectText} from '../domain/config.js';
import {shopRequirementText,shopCommandName,isMeleeWeapon,RAILGUN_BEAM_RULE,MELEE_SPLASH_TARGETS,type PlayerCommand} from '../shared/contracts.js';
import {STARTER_CATALOG_ID,RESOURCE_CHARGES,starterLoadoutText,weaponPenetration} from '../domain/config.js';
import type {GameConfig} from '../domain/config.js';
import type {WorldState,PlayerRecord} from '../domain/state.js';
import type {PresentationPlan,RecordEntry} from './russian-presentation.js';
import {actionUnavailable,shopEntranceText} from './commands.js';
import {shopRefusal} from '../domain/economy.js';
import {safeReplyText} from './safe-reply-text.js';
import {table} from './discord-table.js';
import {shopWithMedkits,shopPrice,shopLegend,shopBuyLine,shopFortLine,shopGearEffect,shopMeleeNote,shopUnlockNotes,towerUpgradeCost,towerTimingNote} from './help-reference.js';
import {traderPrice} from '../domain/talent-effects.js';
import type {Block} from './discord-table.js';

type Cost={coins:number;ore:number;medkits:number};
type ShopEntry=GameConfig['catalogs']['shop'][number];
type WeaponEntry=GameConfig['catalogs']['weapons'][number];
const prose=(text:string)=>safeReplyText(text.normalize('NFC'));
const pctText=(v:number):string=>Math.round(v*100)+'%';

// Builds the shop reply as monospace tables. Everything comes from config; prices, notes and the shared wording come from
// help-reference.ts, which the site's «Как играть» page uses too.
export function planShop(plan:PresentationPlan,w:WorldState,p:PlayerRecord|undefined,config:GameConfig,supported:ReadonlySet<PlayerCommand['type']>,helpers:{recordLines:(r:RecordEntry)=>string[];reasons:Record<string,string>;phases:Record<WorldState['phase'],string>}):void {
 const withMedkits=shopWithMedkits(config);
 const price=(cost:Cost)=>shopPrice(cost,withMedkits);
 // 9.6 D10 Торговец: shop goods show the holder's discounted price; towers and forts keep theirs.
 const itemPrice=(cost:Cost)=>price(p?traderPrice(p,cost):cost);
 const towersAll=config.catalogs.towers;
 const buyAction=config.catalogs.actions.find(a=>a.commandType==='buy');
 const shortReason=(gate:string)=>gate==='WRONG_PHASE'?'не та фаза (сейчас '+helpers.phases[w.phase]+')':gate==='NOT_ALIVE'?'нужен живой герой':gate==='NOT_DEPLOYED'?'герой пока не развёрнут на поле':gate==='LOCKED_ITEM'?'не достигнут нужный уровень или открытие':gate==='COOLDOWN'?'дождитесь восстановления действия':(helpers.reasons[gate]??'недоступно').replace(/\.$/u,'');
 let availability:string|null=null;
 if(!supported.has('buy'))availability='Покупка ещё не подключена.';
 else if(!p?.joined)availability='Купить можно после `!старт`.';
 else{const gate=buyAction?actionUnavailable(buyAction,p,w,true):null;if(gate)availability='Сейчас покупка недоступна: '+shortReason(gate)+'.';}
 const statusOn=availability===null&&!!p?.joined;
 const title='**Магазин**'+(p?.joined?' · монеты '+p.resources.coins+' · руда '+p.resources.ore+' · аптечки '+p.resources.medkits:'');
 const buyLine=shopBuyLine(config);
 const entrance=shopEntranceText(w);
 const legend=shopLegend(withMedkits);
 plan.header=[...plan.header,title,...(p?.joined?['Ваши ранги: стрельба '+p.skills.shooting+' · выносливость '+p.skills.endurance+'.']:[]),buyLine,...(entrance?[entrance]:[]),...(availability?[availability]:[]),legend];
 plan.summary='Каталог магазина, башен и укреплений: цены и требования.';plan.kind='shop';plan.repeat='!магазин';plan.compactRange=true;plan.records=[];

 plan.render=(records)=>{
  const blocks:Block[]=[];
  // A. Items
  const itemRecords=records.filter(r=>r.category==='0-магазин');
  const entries=itemRecords.flatMap(r=>{const e=config.catalogs.shop.find(x=>x.id===r.id);return e?[e]:[];});
  if(itemRecords.length){
   const name=(e:ShopEntry)=>shopCommandName(e.id);
   const rank=(e:ShopEntry)=>e.requiredSkill?String(e.requiredSkill.rank):'—';
   const recordsOf=(list:readonly ShopEntry[])=>itemRecords.filter(r=>list.some(e=>e.id===r.id));
   const weaponOf=(e:ShopEntry)=>e.category==='weapon'?config.catalogs.weapons.find(x=>x.kind===e.id):undefined;
   const byRank=(a:{e:ShopEntry},b:{e:ShopEntry})=>(a.e.requiredSkill?.rank??0)-(b.e.requiredSkill?.rank??0)||a.e.cost.coins-b.e.cost.coins;
   // Tables show only items `!купить` knows by a Russian word: a table cell is NFC-normalized, so an item known only by its
   // catalog ID is listed as a text line that keeps the ID byte-exact.
   const tabled=entries.filter(e=>shopCommandName(e.id)!==e.id),untabled=entries.filter(e=>shopCommandName(e.id)===e.id);
   const firearms=tabled.flatMap(e=>{const wp=weaponOf(e);return wp&&!isMeleeWeapon(wp.kind)?[{e,wp}]:[];}).sort(byRank);
   const melee=tabled.flatMap(e=>{const wp=weaponOf(e);return wp&&isMeleeWeapon(wp.kind)?[{e,wp}]:[];}).sort(byRank);
   const gear=tabled.filter(e=>!weaponOf(e));
   const damageText=(wp:WeaponEntry)=>wp.maxTargets>1?wp.damage+'×'+wp.maxTargets:String(wp.damage);
   const damageTable=(items:{e:ShopEntry;wp:WeaponEntry}[])=>table({head:['Купить','Ранг','Цена','Урон'],right:[1,2,3]},items.map(({e,wp})=>[name(e),rank(e),itemPrice(e.cost),damageText(wp)]));
   const statTable=(items:{e:ShopEntry;wp:WeaponEntry}[],pierce:boolean)=>{
    const head=['Оружие','Дальн','Раз в',...(pierce?['Пробой']:[])];
    return table({head,right:head.slice(1).map((_,i)=>i+1)},items.map(({e,wp})=>{const pen=weaponPenetration(config,wp.kind);return [name(e),String(wp.range),wp.intervalGameMs/1000+' с',...(pierce?[pen>0?pctText(pen):'—']:[])];}));
   };
   if(gear.length){
    const needsColumn=gear.some(e=>e.requiredLevel>1||!!e.requiredSkill||e.requiredUnlock!==null);
    const gearRows=gear.map(e=>[name(e),itemPrice(e.cost),shopGearEffect(e,config),...(needsColumn?[shopRequirementText(e)]:[])]);
    blocks.push('**Снаряжение**');
    const gearTable=table({head:needsColumn?['Купить','Цена','Эффект','Нужно']:['Купить','Цена','Эффект'],right:[1]},gearRows);
    if(gearTable)blocks.push(gearTable);else blocks.push(...recordsOf(gear).flatMap(helpers.recordLines));
    const charges=gear.some(e=>Object.hasOwn(RESOURCE_CHARGES,e.id));
    const medkitEffect=charges?itemEffectText(config,'medkit'):null;
    const gearNotes=medkitEffect?[medkitEffect,'!лечиться повторяет применение до полного HP или исчерпания запаса.']:[];
    if(gearNotes.length)blocks.push(gearNotes.join(' '));
   }
   if(firearms.length){
    blocks.push('**Огнестрельное оружие** · ранг стрельбы — `!тир`');
    const damage=damageTable(firearms),stats=statTable(firearms,true);
    if(damage&&stats)blocks.push(damage,stats);else blocks.push(...recordsOf(firearms.map(x=>x.e)).flatMap(helpers.recordLines));
    const cone=firearms.find(({wp})=>wp.maxTargets>1);
    blocks.push('Пробой — пробитие брони врага.'+(cone?' '+cone.wp.damage+'×'+cone.wp.maxTargets+' — конус: урон каждой из '+cone.wp.maxTargets+' целей.':''));
    const railgun=firearms.find(({wp})=>wp.kind==='railgun');
    if(railgun)blocks.push('Рельсотрон захватывает цель до '+railgun.wp.range+' кл. '+RAILGUN_BEAM_RULE);
   }
   if(melee.length){
    const pierce=melee.some(({wp})=>weaponPenetration(config,wp.kind)>0);
    blocks.push('**Ближний бой** · ранг выносливости — `!выносливость`');
    const damage=damageTable(melee),stats=statTable(melee,pierce);
    if(damage&&stats)blocks.push(damage,stats);else blocks.push(...recordsOf(melee.map(x=>x.e)).flatMap(helpers.recordLines));
    const splash=melee.flatMap(({e,wp})=>MELEE_SPLASH_TARGETS[wp.kind]?[e.name+' — '+MELEE_SPLASH_TARGETS[wp.kind]]:[]);
    if(splash.length)blocks.push(splash.join('. ')+'.');
    blocks.push(shopMeleeNote(config));
   }
   if(untabled.length)blocks.push('**Другие товары**',...recordsOf(untabled).flatMap(helpers.recordLines));
   if(entries.some(e=>e.id===STARTER_CATALOG_ID))blocks.push(starterLoadoutText(config)+' При выписке из госпиталя стартовый пистолет выдаётся, если нет пригодного оружия.');
   if(statusOn&&p){
    const groups=new Map<string,string[]>();
    for(const e of entries){
     const refusal=shopRefusal(w,p,e,config);
     // A skill rank that is not reached yet is shown by the Ранг column, so it is not a status line.
     if(refusal==='LOCKED_ITEM'&&p.level>=e.requiredLevel&&e.requiredSkill&&p.skills[e.requiredSkill.skill]<e.requiredSkill.rank)continue;
     const label=refusal===null?'Можно купить сейчас':refusal==='LOCKED_ITEM'?(p.level<e.requiredLevel?'Нужен уровень '+e.requiredLevel:'Нужно открытие'):refusal==='CAPACITY_EXCEEDED'?'Нет места':refusal==='INVALID_QUANTITY'?'Достигнут предел запаса':'Не хватает ресурсов';
     groups.set(label,[...(groups.get(label)??[]),name(e)]);
    }
    for(const [label,names] of groups)blocks.push(label+': '+names.join(', ')+'.');
   }
   blocks.push(...shopUnlockNotes(entries,config));
  }
  // B. Towers
  const towerRecords=records.filter(r=>r.category==='1-башня');
  const towers=towerRecords.flatMap(r=>{const t=towersAll.find(x=>x.kind===r.id);return t?[t]:[];});
  if(towerRecords.length){
   // One-level towers (the watchtower) get their own line, so the upgrade table keeps its phone width.
   const fixed=towers.some(t=>t.maxLevel>1)?towers.filter(t=>t.maxLevel===1):[],tableTowers=towers.filter(t=>!fixed.includes(t));
   const maxLevel=Math.max(...tableTowers.map(t=>t.maxLevel));
   const levelsShown=Array.from({length:Math.max(0,maxLevel-1)},(_,i)=>i+2);
   const head=['Башня TD','ID','Цена',...levelsShown.map(k=>'→'+k)];
   const towerTable=table({head,right:head.map((_,i)=>i).filter(i=>i>=2)},tableTowers.map(t=>[prose(t.name),t.kind,price(t.cost),...levelsShown.map(k=>{const up=towerUpgradeCost(t,k);return up?price(up):'—';})]));
   if(towerTable){blocks.push(towerTable);for(const t of fixed)blocks.push([prose(t.name),'ID '+t.kind,'цена '+price(t.cost),'без улучшений'].join(' · '));}else blocks.push(...towerRecords.flatMap(helpers.recordLines));
   const timing=towerTimingNote(towers);if(timing)blocks.push(timing);
  }
  // C. Forts
  const fortRecords=records.filter(r=>r.category==='2-укрепление');
  const forts=fortRecords.flatMap(r=>{const f=config.catalogs.forts.find(x=>x.kind===r.id);return f?[f]:[];});
  if(fortRecords.length){
   const fortTable=table({head:['Для героев','ID','Цена','Стройка'],right:[2]},forts.map(f=>[prose(f.name),f.kind,price(f.cost),Math.ceil(f.durationGameMs/1000)+' с']));
   if(fortTable)blocks.push(fortTable);else blocks.push(...fortRecords.flatMap(helpers.recordLines));
   const fortLine=shopFortLine(config);if(fortLine)blocks.push(fortLine);
  }
  return blocks;
 };

 // Records keep the list categories and ids; their fields are the text fallback used only when a table is too wide.
 for(const e of config.catalogs.shop)plan.records.push({category:'0-магазин',id:e.id,fields:[prose(e.name),'ID '+e.id,'цена '+itemPrice(e.cost),shopRequirementText(e)]});
 for(const t of towersAll)plan.records.push({category:'1-башня',id:t.kind,fields:[prose(t.name),'ID '+t.kind,'цена '+price(t.cost),...t.levels.flatMap(l=>l.upgradeCost?['→'+(l.level+1)+' '+price(l.upgradeCost)]:[]),...(t.maxLevel===1?['без улучшений']:[])]});
 for(const f of config.catalogs.forts)plan.records.push({category:'2-укрепление',id:f.kind,fields:[prose(f.name),'ID '+f.kind,'цена '+price(f.cost),'стройка '+Math.ceil(f.durationGameMs/1000)+' с']});
}
