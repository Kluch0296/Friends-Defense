import type {ItemSummary,PlayerCommand,PlayerView,PublicSnapshot,TalentDef} from '../src/shared/contracts.js';
import {isMeleeWeapon} from '../src/shared/contracts.js';
import {asQueued,equipChoices,SELF_HEAL_ORDER} from './play-actions.js';
import {WEAPON_ART_COLUMNS,WEAPON_ART_ROWS,weaponTile} from './weapon-art.js';
import {createHeroTalents} from './hero-talents.js';
import {createHeroChronicle} from './hero-chronicle.js';

function element<K extends keyof HTMLElementTagNameMap>(tag:K,className:string):HTMLElementTagNameMap[K]{
 const node=document.createElement(tag);
 node.className=className;
 return node;
}

type WeaponCatalog=Readonly<PublicSnapshot['catalogs']['weapons']>;
const weaponStatNumber=new Intl.NumberFormat('ru-RU',{maximumSignificantDigits:15});
// 9.7: the hero window has three tabs; the menu on the toggle opens the window on one of them.
type Tab='inventory'|'talents'|'chronicle';
const TABS:Tab[]=['inventory','talents','chronicle'];
const TAB_NAMES:Record<Tab,string>={inventory:'Инвентарь',talents:'Таланты',chronicle:'Летопись'};

interface ItemRow {
 button:HTMLButtonElement;
 name:HTMLElement;
 detail:HTMLElement;
 stats:HTMLElement;
 status:HTMLElement;
}

export function createInventory(send:(command:PlayerCommand)=>void,onOpen:()=>void){
 const toggle=document.getElementById('inventory-toggle');
 const panel=document.getElementById('hero-inventory');
 const menu=document.getElementById('hero-menu');
 if(!toggle||!panel||!menu)return null;

 const closeButton=document.getElementById('inventory-close')!;
 const heroLabel=document.getElementById('inventory-hero')!;
 const armor=document.getElementById('inventory-armor')!;
 const armorName=document.getElementById('inventory-armor-name')!;
 const armorState=document.getElementById('inventory-armor-state')!;
 const medkit=document.getElementById('inventory-medkit')!;
 const medkitCount=document.getElementById('inventory-medkit-count')!;
 const spareArmor=document.getElementById('inventory-spare-armor')!;
 const weapons=document.getElementById('inventory-weapons')!;
 const noWeapons=document.getElementById('inventory-no-weapons')!;
 const gear=document.getElementById('inventory-gear')!;
 const gearList=document.getElementById('inventory-gear-list')!;
 const title=document.getElementById('inventory-title')!;
 const menuItems:Record<Tab,HTMLButtonElement>={
  inventory:document.getElementById('hero-menu-inventory') as HTMLButtonElement,
  talents:document.getElementById('hero-menu-talents') as HTMLButtonElement,
  chronicle:document.getElementById('hero-menu-chronicle') as HTMLButtonElement,
 };
 const tabButtons:Record<Tab,HTMLButtonElement>={
  inventory:document.getElementById('hero-tab-inventory') as HTMLButtonElement,
  talents:document.getElementById('hero-tab-talents') as HTMLButtonElement,
  chronicle:document.getElementById('hero-tab-chronicle') as HTMLButtonElement,
 };
 const tabPanels:Record<Tab,HTMLElement>={
  inventory:document.getElementById('hero-panel-inventory')!,
  talents:document.getElementById('hero-talents')!,
  chronicle:document.getElementById('hero-chronicle')!,
 };
 // The point dots: on the toggle, the menu item and the tab.
 const dots=['inventory-dot','hero-menu-dot','hero-tab-dot'].map(id=>document.getElementById(id)).filter((dot):dot is HTMLElement=>dot!==null);
 const talentsView=createHeroTalents(send),chronicleView=createHeroChronicle(send);
 const rows=new Map<string,ItemRow>();
 let me:PlayerView|null=null,signature='',armorId:string|null=null;
 let commands=new Map<string,PlayerCommand|null>();
 let weaponCatalog:WeaponCatalog=[];
 let talentDefs:readonly TalentDef[]=[],phase='',tab:Tab='inventory';
 toggle.hidden=panel.hidden=menu.hidden=true;

 function equip(id:string|null){
  const command=id===null?null:commands.get('equip:'+id);
  if(me&&!panel!.hidden&&command)send(command);
 }

 function createRow(item:ItemSummary):ItemRow{
  const button=element('button','inventory-item');
  button.type='button';
  button.dataset.itemId=item.id;
  const icon=element('span','inventory-icon');
  icon.setAttribute('aria-hidden','true');
  const iconId=item.catalogId==='stick'?'club':item.catalogId;
  const tile=item.category==='weapon'?weaponTile(iconId):null;
  if(tile){
   icon.classList.add('is-weapon');
   icon.style.backgroundPosition=`${tile.column/(WEAPON_ART_COLUMNS-1)*100}% ${tile.row/(WEAPON_ART_ROWS-1)*100}%`;
  }else icon.textContent=item.category==='armor'?'⬟':'◇';
  const labels=element('span','inventory-item-labels');
  const name=element('strong','inventory-item-name'),detail=element('small','inventory-item-detail'),status=element('span','inventory-item-status');
  const stats=element('small','inventory-item-detail inventory-item-stats');
  labels.append(name,stats,detail);
  button.append(icon,labels,status);
  button.addEventListener('click',()=>equip(item.id));
  return {button,name,detail,stats,status};
 }

 function paintList(list:HTMLElement,items:ItemSummary[]){
  const desired=items.map(item=>{
   let row=rows.get(item.id);
   if(!row){row=createRow(item);rows.set(item.id,row);}
   const condition=item.condition+'%';
   const weapon=item.category==='weapon'?weaponCatalog.find(definition=>definition.kind===item.catalogId):undefined;
   row.stats.hidden=!weapon;
   row.stats.textContent=weapon?'Базовый урон '+weaponStatNumber.format(weapon.damage)+' · раз в '+weaponStatNumber.format(weapon.intervalGameMs/1000)+' с':'';
   row.name.textContent=item.name;
   row.detail.textContent=item.category==='weapon'?(isMeleeWeapon(item.catalogId)?'Ближний бой':'Дальний бой')+' · '+condition:condition;
   row.status.textContent=item.equipped?'✓ Экипировано':'Экипировать';
   row.button.classList.toggle('is-equipped',item.equipped);
   if(item.equipped)row.button.setAttribute('aria-disabled','true');
   else row.button.removeAttribute('aria-disabled');
   return row.button;
  });
  const kept=new Set<Element>(desired);
  const focus=document.activeElement;
  for(const child of [...list.children])if(!kept.has(child))child.remove();
  desired.forEach((button,index)=>{if(list.children[index]!==button)list.insertBefore(button,list.children[index]??null);});
  if(focus&&kept.has(focus)&&document.activeElement!==focus)(focus as HTMLButtonElement).focus();
 }

 function paint(hero:PlayerView){
  const next=JSON.stringify([hero.name,hero.level,hero.resources.medkits,hero.inventory,weaponCatalog]);
  if(next===signature)return;
  signature=next;
  commands=new Map(equipChoices(hero).map(action=>[action.key,action.command]));
  medkitCount.textContent=String(hero.resources.medkits);
  medkit.setAttribute('aria-label','Лечиться. Аптечки: '+hero.resources.medkits);

  const armorItems=hero.inventory.filter(item=>item.category==='armor');
  const mainArmor=armorItems.find(item=>item.equipped)??armorItems[0];
  armorId=mainArmor?.id??null;
  armorName.textContent=mainArmor?.name??'Броня';
  armorState.textContent=mainArmor?(mainArmor.equipped?'Надета':'Экипировать')+' · '+mainArmor.condition+'%':'Нет брони';
  if(mainArmor&&!mainArmor.equipped)armor.removeAttribute('aria-disabled');
  else armor.setAttribute('aria-disabled','true');

  const spare=armorItems.filter(item=>item!==mainArmor);
  const weaponItems=hero.inventory.filter(item=>item.category==='weapon')
   .sort((a,b)=>Number(b.equipped)-Number(a.equipped));
  const gearItems=hero.inventory.filter(item=>item.category==='gear');
  const activeRow=[...rows.values()].some(row=>row.button===document.activeElement);
  paintList(spareArmor,spare);
  paintList(weapons,weaponItems);
  paintList(gearList,gearItems);
  const shown=new Set([...spare,...weaponItems,...gearItems].map(item=>item.id));
  for(const id of rows.keys())if(!shown.has(id))rows.delete(id);
  if(activeRow&&!panel!.contains(document.activeElement))closeButton.focus();
  spareArmor.hidden=spare.length===0;
  noWeapons.hidden=weaponItems.length>0;
  gear.hidden=gearItems.length===0;
 }

 // The tab panels: only the active one shows, and the title names it.
 function paintTabs(){
  for(const key of TABS){
   const selected=key===tab;
   tabButtons[key].setAttribute('aria-selected',String(selected));
   tabButtons[key].setAttribute('tabindex',selected?'0':'-1');
   tabPanels[key].hidden=!selected;
  }
  title.textContent=TAB_NAMES[tab];
 }
 // Repaints the shown tab only; a hidden window paints nothing.
 function paintActiveTab(){
  if(!me||panel!.hidden)return;
  heroLabel.textContent=me.name+' · уровень '+me.level;
  if(tab==='inventory')paint(me);
  else if(tab==='talents')talentsView?.paint(me,talentDefs,phase);
  else chronicleView?.paint(me);
 }
 function paintDots(){
  const points=me?.talents.points??0,has=points>0;
  for(const dot of dots)dot.hidden=!has;
  toggle!.setAttribute('aria-label',has?`Окно героя: свободные ◆ ${points}`:'Окно героя');
 }
 function setExpanded(){toggle!.setAttribute('aria-expanded',String(!menu!.hidden||!panel!.hidden));}

 function closeMenu():boolean{
  if(menu!.hidden)return false;
  menu!.hidden=true;setExpanded();
  return true;
 }
 function closeWindow():boolean{
  if(panel!.hidden)return false;
  panel!.hidden=true;setExpanded();
  return true;
 }
 // Closes the menu and/or the window; true when either was open (the Escape handler relies on it).
 function close(restoreFocus:boolean):boolean{
  const closedMenu=closeMenu(),closedWindow=closeWindow();
  if(!closedMenu&&!closedWindow)return false;
  if(restoreFocus&&!toggle!.hidden)toggle!.focus();
  return true;
 }
 function openMenu(){
  if(!me)return;
  menu!.hidden=false;setExpanded();
  menuItems.inventory.focus();
 }
 function openWindow(next:Tab){
  onOpen();
  if(!me)return;
  tab=next;
  panel!.hidden=false;
  paintTabs();paintActiveTab();setExpanded();
  closeButton.focus();
 }
 function setTab(next:Tab){
  tab=next;paintTabs();paintActiveTab();
 }

 toggle.addEventListener('click',()=>{
  if(!me)return;
  if(!panel.hidden){close(true);return;}
  if(!menu.hidden){closeMenu();return;}
  openMenu();
 });
 TABS.forEach((key,index)=>{
  const item=menuItems[key];
  item.addEventListener('click',()=>{closeMenu();openWindow(key);});
  item.addEventListener('keydown',event=>{
   const last=TABS.length-1;
   if(event.key==='Escape'){event.preventDefault();close(true);return;}
   const target=event.key==='ArrowDown'?(index===last?0:index+1):event.key==='ArrowUp'?(index===0?last:index-1):event.key==='Home'?0:event.key==='End'?last:-1;
   if(target<0)return;
   event.preventDefault();menuItems[TABS[target]!].focus();
  });
 });
 TABS.forEach((key,index)=>{
  const button=tabButtons[key];
  button.addEventListener('click',()=>setTab(key));
  button.addEventListener('keydown',event=>{
   const last=TABS.length-1;
   const target=event.key==='ArrowRight'?(index===last?0:index+1):event.key==='ArrowLeft'?(index===0?last:index-1):event.key==='Home'?0:event.key==='End'?last:-1;
   if(target<0)return;
   event.preventDefault();
   const next=TABS[target]!;
   setTab(next);tabButtons[next].focus();
  });
 });
 // A pointer press outside the menu and the toggle closes the menu; the focus goes where the press lands.
 document.addEventListener('pointerdown',event=>{
  if(menu.hidden)return;
  const target=event.target as Node|null;
  if(target&&(menu.contains(target)||toggle.contains(target)))return;
  closeMenu();
 });
 closeButton.addEventListener('click',()=>close(true));
 armor.addEventListener('click',()=>equip(armorId));
 medkit.addEventListener('click',event=>{
  if(me&&!panel.hidden)send(event.shiftKey?asQueued(SELF_HEAL_ORDER):SELF_HEAL_ORDER);
 });

 return {
  update(next:PlayerView|null,catalog:WeaponCatalog=[],talents:readonly TalentDef[]=[],currentPhase=''){
   weaponCatalog=catalog;talentDefs=talents;phase=currentPhase;
   if(next?.id!==me?.id){
    const hadFocus=panel.contains(document.activeElement)||menu.contains(document.activeElement);
    close(false);
    if(hadFocus)document.getElementById('map')?.focus();
    signature='';
   }
   me=next;
   toggle.hidden=!me;
   paintDots();
   paintActiveTab();
  },
  close,
 };
}
