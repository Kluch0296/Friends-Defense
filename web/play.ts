// Browser play (W3): the signed-in Discord player's hero card, action rows and command sender.
// Shows only the signed-in hero; the server checks every command again and its answer is what the player sees.
import type {Cell,PlayerCommand,PlayerView,PublicSnapshot,Role} from '../src/shared/contracts.js';
import {isMeleeWeapon,ORE_PURCHASE_COINS,ORE_SALE_COINS} from '../src/shared/contracts.js';
import {formatCoordinate} from '../src/shared/coordinates.js';
import {gameClock} from './inspector.js';
import {createInventory} from './inventory.js';
import {MASS_LIMIT,PLAN_LIMIT,WEAPON_SHOP_GROUPS,asQueued,contextActions,dismantleAt,fortChoices,loginNotice,massCellOk,massKinds,mePlayer,moveHere,newRequestId,panelActions,planAffordable,planAt,planCommands,planCost,planHere,planMark,planValid,queueable,rectCells,resources,shopChoices,towerChoices,towerPickable,upgradeBatch,weaponPrice} from './play-actions.js';
import type {MassKind,PlanEntry,PlayAction} from './play-actions.js';
import type {Hit,Selection} from './scene.js';
export interface PlayClient{update(s:PublicSnapshot):void;selectionChanged(sel:Selection):void;showDetails():void;moveTo(cell:Cell,shift?:boolean):boolean;pickCell(cell:Cell,shift:boolean):boolean;towerClick(id:string,shift:boolean):void;escape():boolean;playerId():string|null;openMenu(x:number|null,y:number|null,cell?:Cell):boolean;closeMenu(restoreFocus?:boolean):void;menuPoint():{x:number|null;y:number|null}|null}
// Mass build state: the chosen kind, the Shift/rectangle anchor and the «Рамкой» toggle. The marked cells are the hero's build plan (see planOf below).
interface MassState{on:boolean;origin:'panel'|'actions';kind:string|null;anchor:Cell|null;rect:boolean}
const same=(a:Cell,b:Cell):boolean=>a.x===b.x&&a.y===b.y;
const NO_MASS:MassState={on:false,origin:'panel',kind:null,anchor:null,rect:false};
// The plan is kept per hero in this browser and tagged with the run: a defeat starts a new run, so a stored plan of an old run is dropped.
const PLAN_STORE='friends-defense:build-plan:';
function loadStoredPlan(heroId:string,runId:string):PlanEntry[]{
 try{
  const raw=globalThis.localStorage?.getItem(PLAN_STORE+heroId);if(!raw)return [];
  const data=JSON.parse(raw) as {runId?:unknown;plan?:unknown};
  if(data.runId!==runId||!Array.isArray(data.plan))return [];
  return data.plan.filter((e):e is PlanEntry=>!!e&&typeof e==='object'&&(e.type==='build-tower'||e.type==='build-fort')&&typeof e.kind==='string'&&typeof e.mapId==='string'&&Number.isInteger(e.cell?.x)&&Number.isInteger(e.cell?.y)).slice(0,PLAN_LIMIT);
 }catch{return [];}
}
function storePlan(heroId:string,runId:string,plan:readonly PlanEntry[]):void{
 try{if(plan.length)globalThis.localStorage?.setItem(PLAN_STORE+heroId,JSON.stringify({runId,plan}));else globalThis.localStorage?.removeItem(PLAN_STORE+heroId);}catch{}
}
interface Session{enabled?:boolean;authenticated?:boolean;name?:string;playerId?:string|null;csrfToken?:string;expiresAt?:number}
interface Answer{ok?:boolean;code?:string;message?:string;data?:{textPages?:string[]}}
const GENERATED_ENTITY_ID=/^(?:item|p)_[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;

function playerMessage(text:string,snapshot:PublicSnapshot|null):string{
 const heroes=new Map(snapshot?.players.map(p=>[p.id,p.name]));
 const items=new Set<string>();
 for(const player of snapshot?.players??[]){
  for(const item of [...player.inventory,...player.rescuedItems,...player.storedItems])items.add(item.id);
 }
 for(const bag of snapshot?.bags??[])for(const item of bag.items)items.add(item.id);
 const isEntityId=(id:string)=>GENERATED_ENTITY_ID.test(id)||heroes.has(id)||items.has(id);
 // Replies and delayed notices share their wording with Discord. Keep names and outcomes in the browser.
 return text
  .replace(/ \(ID `[^`\n]+`\)/g,'')
  .replace(/ Экипировать: `!экипировать ([^`\n]+)`\./g,(_line,id:string)=>isEntityId(id)?' Выберите предмет в инвентаре на карте.':_line)
  .replace(/ ID `([^`\n]+)` · /g,(label,id:string)=>isEntityId(id)?' ':label)
  .replace(/^№\d+: `([^`\n]+)`(?: — )?[ \t]*$/gm,(line,id:string)=>isEntityId(id)?'':line)
  .replace(/(?<![\w-])(?:[\w-]+)(?![\w-])/g,word=>isEntityId(word)?heroes.get(word)??'…':word);
}
type Open=NonNullable<PlayAction['open']>;
type Send={command:PlayerCommand}|{text:string};
// The purchase, sale or equip kind of a sent command, for the sound cue; text commands are matched by their leading word.
const textCommandType=(text:string):string|null=>{const word=/^\s*!{1,2}(купить|продать|экипировать)(?:\s|$)/iu.exec(text)?.[1]?.toLowerCase();return word==='купить'?'buy':word==='продать'?'sell':word==='экипировать'?'equip':null;};
const commandType=(payload:Send):string|null=>'command' in payload?payload.command.type:textCommandType(payload.text);
interface Row{key:string;action:PlayAction;aside?:PlayAction;tile?:boolean}
interface Hero{id:string;name:string;initials:string;meta:string;hp:string;hpPct:number;xp:string;xpPct:number;res:string;weapon:string;life:string|null;task:string|null;roles:boolean;role:Role;queue:number;skills:string}
const TASK_NAME:Record<string,string>={move:'Движение',train:'Тренировка',mine:'Добыча руды',build:'Строительство',upgrade:'Улучшение',fortify:'Укрепление',dismantle:'Разбор укрепления',repair:'Ремонт',revive:'Помощь',heal:'Лечение'};
const ROLE_LABEL:Record<Role,string>={defense:'оборона',attack:'атака',medic:'медик'};
const ROLES:[Role,string][]=[['defense','Оборона'],['attack','Атака'],['medic','Медик']];
const element=<T extends HTMLElement>(id:string)=>document.getElementById(id) as T;
const node=<K extends keyof HTMLElementTagNameMap>(tag:K,text?:string,className?:string)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(className)n.className=className;return n;};
const put=(el:{textContent:string|null},text:string)=>{if(el.textContent!==text)el.textContent=text;};
const initialsOf=(name:string)=>{const parts=name.trim().split(/\s+/).filter(Boolean);return (parts.length>1?parts[0]!.charAt(0)+parts[1]!.charAt(0):(parts[0]??'?').slice(0,2)).toUpperCase();};
// The hero's move speed (cells per game second) for «Подробнее»; empty when the snapshot has none.
function speedText(me:PlayerView):string{const v=me.combat?.speedCellsPerGameSecond;return typeof v==='number'&&Number.isFinite(v)?' · скорость '+v.toLocaleString('ru-RU',{maximumFractionDigits:2})+' кл./с':'';}
function heroOf(me:PlayerView):Hero{
 const pct=(value:number,max:number)=>max>0?Math.round(Math.max(0,Math.min(1,value/max))*100):0;
 const queue=me.queuedCommands??0,base=me.task?(TASK_NAME[me.task.kind]??'Задача')+(me.task.targetCell?' · '+formatCoordinate(me.task.targetCell):'')+' · '+Math.floor(me.task.progress*100)+'%':null;
 const task=base===null?(queue>0?'В очереди: '+queue:null):base+(queue>0?' · в очереди: '+queue:'');
 const life=me.lifeState==='wounded'?'Ранен · до госпиталя '+gameClock(me.bleedRemainingGameMs??0)+' игрового времени':me.lifeState==='hospitalized'?(me.recoveryReady?'В госпитале · лечение завершено, ждёт подготовки':'В госпитале · '+gameClock(me.hospitalRemainingWallMs??0)+' реального времени'):null;
 return {id:me.id,name:me.name,initials:initialsOf(me.name),meta:'Уровень '+me.level+' · '+ROLE_LABEL[me.role],hp:'HP '+Math.round(me.hp)+'/'+me.maxHp,hpPct:pct(me.hp,me.maxHp),xp:'Опыт '+me.xp+'/'+me.nextLevelXp,xpPct:pct(me.xp,me.nextLevelXp),res:'Монеты '+me.resources.coins+' · руда '+me.resources.ore+' · аптечки '+me.resources.medkits,weapon:'Оружие: '+(me.weapon?.name??'без оружия'),life,task,roles:me.lifeState==='alive'&&me.deployed,role:me.role,queue,skills:'Навыки: стрельба '+me.skills.shooting+' · выносливость '+me.skills.endurance+' · медицина '+me.skills.medicine+' · строительство '+me.skills.construction+speedText(me)};
}
function subRows(open:Open,s:PublicSnapshot,me:PlayerView|null,cell:Cell|null,expanded:ReadonlySet<string>):Row[]{
 if(!me)return [];
 if(open==='shop'){
  const choices=shopChoices(s,me),groupOf=(a:PlayAction)=>a.group??'Лавка';
  const groups=new Set<string>([...WEAPON_SHOP_GROUPS,...choices.map(groupOf)]);
  const targets=me.actions.find(a=>a.commandType==='buy'&&a.available)?.targets??[];
  const rows:Row[]=[];
  for(const label of groups){
   const items=choices.filter(a=>groupOf(a)===label),key='shop-group:'+label;
   const toggle:PlayAction={key,label,detail:null,command:null,available:true,reason:null,expanded:expanded.has(key)};
   const row:Row={key,action:toggle};
   const branch=WEAPON_SHOP_GROUPS.findIndex(group=>group===label);
   if(branch>=0){
    const best=targets.find(target=>target.available&&isMeleeWeapon(target.id)===(branch===1)),quickKey=key+':buy';
    row.aside=best?{key:quickKey,label:'Купить: '+best.name,detail:resources(best.cost),price:weaponPrice(best.cost),command:{type:'buy',catalogId:best.id},available:true,reason:null}
     :{key:quickKey,label:'Купить',detail:null,command:null,available:false,reason:'Нет доступного оружия'};
   }
   rows.push(row);
   if(toggle.expanded)rows.push(...items.map(action=>({key:'s:'+action.key,action})));
  }
  return rows;
 }
 if(open==='mass'||open==='market'||!cell)return [];
 const list=open==='build-tower'?towerChoices(s,me,cell):fortChoices(s,me,cell);
 return list.map(action=>({key:'b:'+action.key,action}));
}
// A plain row is a div.play-cell holding the row button and the «В очередь» sub-button beside it (a button cannot nest in a button).
// Shop pair rows stay bare buttons: the pair layout and its tests take them as direct children, so they get no sub-button.
function paintRow(el:HTMLElement,a:PlayAction,queueSub:boolean,tile=false){
 const cell=el.classList.contains('play-cell'),button=cell?el.children[0] as HTMLElement:el;
 button.className='play-row'+(a.primary?' is-primary':'')+(a.available?'':' is-off')+(tile?' is-tile':'');
 if(a.available)button.removeAttribute('aria-disabled');else button.setAttribute('aria-disabled','true');
 if(a.expanded!==undefined)button.setAttribute('aria-expanded',String(a.expanded));
 const label=button.children[0] as HTMLElement,detail=button.children[1] as HTMLElement;
 put(label,a.label);
 detail.classList.toggle('play-price',a.price!==undefined);
 if(a.price){
  if(detail.children.length!==a.price.length+1){
   detail.replaceChildren(...a.price.map(()=>node('span',undefined,'play-price-part')),node('span',undefined,'play-price-reason'));
  }
  for(const [i,part] of a.price.entries()){
   const amount=detail.children[i] as HTMLElement;
   put(amount,part.text);
   amount.classList.toggle('is-short',!part.affordable);
  }
  const reason=detail.children[a.price.length] as HTMLElement;
  put(reason,a.reason??'');
  reason.hidden=a.reason===null;
  detail.hidden=false;
  const accessiblePrice=a.price.map(part=>part.text+(part.affordable?' — хватает':' — не хватает'));
  const accessibleLabel=[a.label,...accessiblePrice,...(a.reason?[a.reason]:[])].join(', ');
  if(button.getAttribute('aria-label')!==accessibleLabel)button.setAttribute('aria-label',accessibleLabel);
 }else{
  button.removeAttribute('aria-label');
  const text=(a.available?a.detail:(a.reason??a.detail))??'';
  put(detail,text);detail.hidden=text==='';
 }
 if(tile)button.title=a.available?a.label+(a.detail?' · '+a.detail:''):a.label+': '+(a.reason??'недоступно');else button.removeAttribute('title');
 if(cell){const queue=el.children[1] as HTMLElement;queue.hidden=!queueSub;queue.title='В очередь';queue.setAttribute('aria-label','В очередь: '+a.label);}
}
// Only an available command row that is not a sub-menu, a toggle, a mass or pack row can be queued from its sub-button.
const queueSubOk=(key:string,a:PlayAction):boolean=>!key.startsWith('m:')&&!key.startsWith('k:')&&a.available&&a.open===undefined&&a.expanded===undefined&&!!a.command&&queueable(a.command);
// The keyed rows and back button are reused between frames, so a focused row keeps its focus.
// options: queues=false drops the queue sub-button (quick bar); hover reports the row under the pointer or focus (null when it leaves).
function makeList(box:HTMLElement,pick:(a:PlayAction,shift:boolean)=>void,back:()=>void,options:{queues?:boolean;hover?:(a:PlayAction|null)=>void}={}){
 const queues=options.queues!==false,hover=options.hover;
 const els=new Map<string,HTMLElement>(),actions=new Map<string,PlayAction>(),keys=new Map<HTMLElement,string>(),backButton=node('button','Назад','play-back');
 backButton.type='button';backButton.addEventListener('click',back);backButton.addEventListener('mousedown',event=>{if(event.shiftKey)event.preventDefault();});els.set('back',backButton);
 const make=(key:string,wrap=true):HTMLElement=>{const cached=els.get(key);if(cached)return cached;let el:HTMLElement;
  if(key.startsWith('pair:'))el=node('div',undefined,'play-shop-pair');
  else{const button=node('button');button.type='button';button.append(node('span','','play-label'),node('small','','play-detail'));keys.set(button,key);button.addEventListener('click',event=>{const action=actions.get(key);if(action)pick(action,event.shiftKey);});button.addEventListener('mousedown',event=>{if(event.shiftKey)event.preventDefault();});
   for(const type of ['pointerover','focusin'])button.addEventListener(type,()=>hover?.(actions.get(key)??null));for(const type of ['pointerout','focusout'])button.addEventListener(type,()=>hover?.(null));
   el=button;
   if(wrap){const queue=node('button',undefined,'play-queue');queue.type='button';queue.append(node('span',undefined,'play-queue-icon'));queue.addEventListener('click',()=>{const action=actions.get(key);if(action)pick(action,true);});queue.addEventListener('mousedown',event=>{if(event.shiftKey)event.preventDefault();});
    const cell=node('div',undefined,'play-cell');cell.append(button,queue);el=cell;}}
  els.set(key,el);return el;};
 return {paint(rows:Row[],withBack:boolean):number{
  const desired:HTMLElement[]=[];if(withBack)desired.push(backButton);
  for(const row of rows){
   const el=make(row.key,!row.aside&&queues);actions.set(row.key,row.action);paintRow(el,row.action,queues&&queueSubOk(row.key,row.action),!!row.tile);
   if(row.aside){
    const aside=make(row.aside.key,false);actions.set(row.aside.key,row.aside);paintRow(aside,row.aside,false);
    const pair=make('pair:'+row.key);if(!pair.children.length)pair.append(el,aside);
    desired.push(pair);
   }else desired.push(el);
  }
  for(const child of [...box.children])if(!desired.includes(child as HTMLElement))child.remove();
  desired.forEach((el,i)=>{if(box.children[i]!==el)box.insertBefore(el,box.children[i]??null);});
  return desired.length;
 },
 // A keyboard press on a row of this list: the same pick as a click, Shift included.
 activate(el:HTMLElement,shift:boolean){const key=keys.get(el);const action=key===undefined?undefined:actions.get(key);if(action)pick(action,shift);}};
}
export function createPlay(env:{fetch:typeof fetch;location:{pathname:string;search:string};history:{replaceState(data:unknown,unused:string,url:string):void};selectHit:(hit:Hit)=>void;showPanel:(name:string,open?:boolean|'toggle')=>void;clearSelection:()=>void;setMarks:(m:{cells:Cell[];anchor:Cell|null}|null)=>void;commandResult?:(type:string|null,ok:boolean)=>void;setGhost?:(g:{cell:Cell;kind:string;rangeCells:number|null}|null)=>void;setPlan?:(p:{type:'build-tower'|'build-fort';kind:string;cell:Cell}[]|null)=>void}):PlayClient{
 const body=document.body,login=element<HTMLElement>('play-login'),panel=element<HTMLElement>('play-panel'),user=element<HTMLElement>('play-user'),actionsBox=element<HTMLElement>('play-actions'),toastBox=element<HTMLElement>('play-toast'),tabs=document.getElementById('mobile-tabs'),menuSlot=document.getElementById('user-menu-play');
 let active=false,csrf='',playerId:string|null=null,latest:PublicSnapshot|null=null,selection:Selection=null,panelSub:Open|null=null,actionSub:Open|null=null,lastSig='',inFlight=0,toastTimer:number|undefined,tab:HTMLButtonElement|null=null,heroId:string|null=null;
 let sessionExpiryTimer:number|undefined;
 let mass:MassState={...NO_MASS};
 // The hero's build plan (all maps) and the hero+run it belongs to; planShown is the last drawn signature.
 let plan:PlanEntry[]=[],planOwner:string|null=null,planShown='';
 // The row under the pointer or focus (build rows drive the tower ghost); the quick bar is the box beside the selection.
 let hovered:PlayAction|null=null;let menu:{x:number|null;y:number|null;cell?:Cell;sel:string;phase:string;sub:'build-tower'|'build-fort'|null}|null=null;const quickBox=document.getElementById('quick-bar');
 // Tower pack («пачка улучшений»): the picked tower ids, in pick order.
 let pick:string[]=[];
 const shopExpanded={panel:new Set<string>(),actions:new Set<string>()};
 const inventory=createInventory(command=>void send({command}),()=>closeMenu());
 for(const el of [login,panel,user,actionsBox,toastBox])el.hidden=true;
 let noticeCursor:number|null=null,noticeBusy=false,noticeAgain=false,lastTask:string|null=null;
 const isPhone=()=>window.matchMedia('(max-width: 699px)').matches;
 // The toast: a text span and a close button (its «×» is drawn by CSS, so the button text stays empty).
 const toastText=node('span','','play-toast-text'),toastClose=node('button','','play-toast-close');
 toastClose.type='button';toastClose.setAttribute('aria-label','Скрыть сообщение');
 toastClose.addEventListener('click',()=>{toastBox.hidden=true;if(toastTimer!==undefined){window.clearTimeout(toastTimer);toastTimer=undefined;}});
 toastBox.append(toastText,toastClose);
 function toast(text:string,tone:'ok'|'warn'|'pending'){
  if(toastTimer!==undefined){window.clearTimeout(toastTimer);toastTimer=undefined;}
  toastBox.className='play-toast is-'+tone;put(toastText,text.replace(/`/g,''));toastBox.hidden=false;
  if(tone!=='pending')toastTimer=window.setTimeout(()=>{toastBox.hidden=true;toastTimer=undefined;},6000);
 }
 // Hero card (built once, filled by render).
 const hero=node('div',undefined,'play-hero'),head=node('div',undefined,'play-hero-head'),badge=node('span','','play-badge'),titleBox=node('div',undefined,'play-hero-title'),nameButton=node('button','','play-name'),meta=node('p','','play-meta');
 badge.setAttribute('aria-hidden','true');nameButton.type='button';nameButton.addEventListener('click',()=>{if(heroId)env.selectHit({kind:'player',id:heroId});});titleBox.append(nameButton,meta);head.append(badge,titleBox);
 // «Подробнее» shows the XP, HP text, weapon and roles; the wrapper is hidden by CSS (not `hidden`), so its text stays in the DOM.
 const heroDetails=node('div',undefined,'play-hero-details'),heroMore=node('button','Подробнее','play-hero-more');heroDetails.id='play-hero-details';heroMore.type='button';heroMore.setAttribute('aria-expanded','false');heroMore.setAttribute('aria-controls','play-hero-details');
 heroMore.addEventListener('click',()=>{const open=!hero.classList.contains('is-open');hero.classList.toggle('is-open',open);heroMore.setAttribute('aria-expanded',String(open));});head.append(heroMore);
 // Opens «Подробнее» (never closes it): a click on your own hero shows the details here instead of «Сведения».
 function showDetails(){if(!active||hero.hidden)return;hero.classList.add('is-open');heroMore.setAttribute('aria-expanded','true');}
 const hpText=node('p'),hpTrack=node('div',undefined,'play-track'),hpFill=node('i',undefined,'play-fill hp'),xpText=node('p'),xpTrack=node('div',undefined,'play-track'),xpFill=node('i',undefined,'play-fill xp');hpTrack.append(hpFill);xpTrack.append(xpFill);
 const res=node('p'),weapon=node('p'),lifeLine=node('p','','play-life'),taskLine=node('div',undefined,'play-task'),taskText=node('p'),cancel=node('button','Отмена');
 cancel.type='button';cancel.addEventListener('click',()=>void send({command:{type:'cancel'}}));taskLine.append(taskText,cancel);
 const skillsLine=node('p','','play-skills');const roles=node('div',undefined,'play-roles'),roleButtons=new Map<Role,HTMLButtonElement>();roles.setAttribute('role','group');roles.setAttribute('aria-label','Роль');
 for(const [role,label] of ROLES){const button=node('button',label);button.type='button';button.setAttribute('aria-pressed','false');button.addEventListener('click',()=>void send({command:{type:'set-role',role}}));roles.append(button);roleButtons.set(role,button);}
 heroDetails.append(xpText,xpTrack,hpText,weapon,skillsLine,roles);hero.append(head,hpTrack,res,lifeLine,taskLine,heroDetails);hero.hidden=true;
 const noMe=node('p','Вы ещё не в отряде.','muted'),sectionHead=node('h3','Сейчас можно'),panelBox=node('div',undefined,'play-list play-rows');noMe.hidden=true;sectionHead.hidden=true;panelBox.hidden=true;
 // «Массовая постройка»: the kind rows replace the panel list while on; the box holds the hint, the count and the three buttons.
 const massBox=node('div',undefined,'play-mass'),massHint=node('p','Нажимайте клетки на карте — они попадают в ваш план постройки. Shift+клик или «Рамкой» — прямоугольник. Повторный клик снимает клетку. План не пропадает при отмене задачи и между волнами.','muted'),massSummary=node('p'),massRow=node('div',undefined,'play-mass-row'),massBuild=node('button','','play-mass-build'),massRect=node('button','Рамкой'),massClear=node('button','Очистить план');
 massBuild.type=massRect.type=massClear.type='button';massRect.setAttribute('aria-pressed','false');
 massBuild.addEventListener('click',event=>void buildMass(event.shiftKey));massBuild.addEventListener('mousedown',event=>{if(event.shiftKey)event.preventDefault();});
 massRect.addEventListener('click',()=>{mass.rect=!mass.rect;mass.anchor=null;publishMarks();render();});
 massClear.addEventListener('click',()=>{clearPlan();mass.anchor=null;publishMarks();render();});
 massRow.append(massBuild,massRect,massClear);massBox.append(massHint,massSummary,massRow);massBox.hidden=true;
 const marketBox=node('div',undefined,'play-market play-list'),oreLabel=node('label','Количество руды'),oreQuantity=node('input');
 oreQuantity.type='number';oreQuantity.min='1';oreQuantity.step='1';oreQuantity.value='1';oreLabel.append(oreQuantity);
 const buyOre=node('button'),sellOre=node('button');
 const rates=node('p','За единицу руды — покупка '+ORE_PURCHASE_COINS+' монеты, продажа '+ORE_SALE_COINS+' монеты.','muted');
 buyOre.type=sellOre.type='button';marketBox.append(rates,oreLabel,buyOre,sellOre);marketBox.hidden=true;
 let tradePending=false;
 function paintMarket(){
  const me=latest?mePlayer(latest,playerId):null,count=Number(oreQuantity.value);
  const valid=Number.isSafeInteger(count)&&count>0;
  const buyCost=count*ORE_PURCHASE_COINS,saleValue=count*ORE_SALE_COINS;
  put(buyOre,valid&&Number.isSafeInteger(buyCost)?'Купить руду · монеты '+buyCost:'Купить руду');
  put(sellOre,valid&&Number.isSafeInteger(saleValue)?'Продать руду · монеты '+saleValue:'Продать руду');
  buyOre.disabled=tradePending||!valid||!me||!me.actions.some(a=>a.commandType==='buy'&&a.available)||buyCost>me.resources.coins||!Number.isSafeInteger(me.resources.ore+count);
  sellOre.disabled=tradePending||!valid||!me||count>me.resources.ore||!Number.isSafeInteger(me.resources.coins+saleValue);
 }
 async function tradeOre(side:'buy'|'sell'){
  if(marketBox.hidden||(side==='buy'?buyOre:sellOre).disabled)return;
  const quantity=Number(oreQuantity.value);
  tradePending=true;paintMarket();
  try{await send({command:side==='buy'?{type:'buy',resource:'ore',quantity}:{type:'sell',resource:'ore',quantity}});}
  finally{tradePending=false;paintMarket();}
 }
 oreQuantity.addEventListener('input',paintMarket);
 buyOre.addEventListener('click',()=>void tradeOre('buy'));sellOre.addEventListener('click',()=>void tradeOre('sell'));
 const panelList=makeList(panelBox,(a,shift)=>a.key.startsWith('m:')?pickMass(a):pickRow(a,o=>{panelSub=o;if(o==='market')oreQuantity.value='1';render();if(o==='market')oreQuantity.focus();},'panel',shift),()=>{if(mass.on&&mass.origin==='panel')exitMass();panelSub=null;render();});
 // «Ещё»: free text, leave the squad, sign out.
 const more=node('details',undefined,'play-more'),summary=node('summary','Команда текстом и выход'),say=node('div',undefined,'play-say'),input=node('input');
 input.type='text';input.maxLength=512;input.placeholder='!АБ23';input.autocomplete='off';input.setAttribute('aria-label','Команда текстом');
 const sendText=node('button','Отправить'),sayError=node('p','','play-error');sayError.hidden=true;sendText.type='button';
 const submitText=()=>{const text=input.value.trim();if(!text){put(sayError,'Введите команду');sayError.hidden=false;return;}sayError.hidden=true;void send({text});};
 sendText.addEventListener('click',submitText);input.addEventListener('keydown',event=>{if(event.key==='Enter')submitText();});say.append(input,sendText);
 const leaveButton=node('button','Выйти из отряда'),logoutButton=node('button','Выйти из аккаунта');leaveButton.type=logoutButton.type='button';
 leaveButton.addEventListener('click',()=>void send({command:{type:'leave'}}));logoutButton.addEventListener('click',()=>void logout());
 more.append(summary,say,sayError,leaveButton,logoutButton);
 const queueHint=node('p','Shift+клик или значок справа — в очередь.','muted');queueHint.hidden=true;
 panel.append(hero,noMe,sectionHead,queueHint,panelBox,marketBox,massBox);(menuSlot??panel).append(more);
 // Selection actions: a heading and a keyed list inside the inspection column.
 const actionsHead=node('h3','Действия'),actionsList=node('div',undefined,'play-list');
 // The selection rows and the quick bar pick the same way: mass kinds, pack rows, then the ordinary row rules.
 const pickAction=(a:PlayAction,shift:boolean)=>a.key.startsWith('m:')?pickMass(a):a.key.startsWith('k:')?pickPack(a,shift):pickRow(a,o=>{actionSub=o;render();},'actions',shift);
 const actionsView=makeList(actionsList,pickAction,()=>{if(mass.on){exitMass();render();return;}actionSub=null;render();},{hover:setHover});
 actionsBox.append(actionsHead,actionsList);
 const quickView=quickBox?makeList(quickBox,(a,shift)=>{if(selection?.kind==='cell'){
 if(a.key==='menu-back'&&menu){menu={...menu,sub:null};render();focusQuick();return;}
 if((a.open==='build-tower'||a.open==='build-fort')&&a.available&&menu){menu={...menu,sub:a.open};render();focusQuick();return;}
 pickRow(a,o=>{panelSub=o;if(o==='market')oreQuantity.value='1';render();},'panel',shift);closeMenu(true);return;
}pickAction(a,shift);if(!a.open||a.open==='mass')closeMenu(true);},()=>{},{queues:false,hover:setHover}):null;
 // The quick bar is the selection menu: its rows are menu items, it takes no browser context menu, and the arrow, Home, End and Escape keys move and close it.
 const paintQuick=(rows:Row[])=>{quickView?.paint(rows,false);if(quickBox)for(const b of [...quickBox.children])if(b.tagName==='BUTTON')b.setAttribute('role','menuitem');};
 // After the menu switches between the list and a build submenu, the focus goes to its first enabled item.
 const focusQuick=()=>{if(!quickBox||quickBox.hidden)return;const first=[...quickBox.children].find(b=>b.tagName==='BUTTON'&&b.getAttribute('aria-disabled')!=='true') as HTMLElement|undefined;first?.focus();};
 if(quickBox){quickBox.setAttribute('role','menu');quickBox.addEventListener('contextmenu',event=>event.preventDefault());quickBox.addEventListener('keydown',event=>{if(event.key==='Escape'){event.preventDefault();event.stopPropagation();closeMenu(true);return;}const keys=['ArrowRight','ArrowDown','ArrowLeft','ArrowUp','Home','End'];if(!keys.includes(event.key))return;event.preventDefault();const items=[...quickBox.children].filter(b=>b.tagName==='BUTTON'&&b.getAttribute('aria-disabled')!=='true') as HTMLElement[],at=items.indexOf(document.activeElement as HTMLElement);if(!items.length)return;const next=event.key==='Home'?0:event.key==='End'?items.length-1:event.key==='ArrowRight'||event.key==='ArrowDown'?(at+1)%items.length:(Math.max(at,0)-1+items.length)%items.length;items[next]!.focus();});}
 // Hover or focus on a build row puts the tower ghost on the map; the range is the level-1 range of that kind (cells, as the built tower's range).
 function ghostOf(a:PlayAction|null):{cell:Cell;kind:string;rangeCells:number|null}|null{const c=a?.command;if(!c||c.type!=='build-tower'||!latest)return null;const rangeCells=latest.catalogs.towers.find(t=>t.kind===c.kind)?.levels.find(l=>l.level===1)?.rangeCells??null;return {cell:{...c.cell},kind:c.kind,rangeCells};}
 function setHover(a:PlayAction|null){hovered=a;env.setGhost?.(ghostOf(a));}
 // The quick bar beside the selection: a cell lists all its actions (builds open a tile submenu); another selection offers up to two commands and the pack toggle.
 function quickRowsOf(s:PublicSnapshot,me:PlayerView|null,sel:Selection):Row[]{
  if(!active||!me||!sel||mass.on)return [];
  const acts=contextActions(s,me,sel,plan);
  const dismantle=dismantleAt(s,me,menu?.cell?{kind:'cell',cell:menu.cell}:sel);
  const dismantleRows:Row[]=dismantle?[{key:'q:'+dismantle.key,action:dismantle}]:[];
  if(sel.kind==='cell'){
   // Right-click menu of a cell: every action as a row; «Построить башню ›» and «Построить укрепление ›» open a submenu of tiles with «‹ Назад» first.
   const sub=menu?.sub??null;
   if(sub){const back:PlayAction={key:'menu-back',label:'‹ Назад',detail:null,command:null,available:true,reason:null};return [{key:'q:menu-back',action:back},...(sub==='build-tower'?towerChoices(s,me,sel.cell):fortChoices(s,me,sel.cell)).map(action=>({key:'q:'+action.key,action,tile:true}))];}
   return [...acts.map(action=>({key:'q:'+action.key,action})),...dismantleRows];
  }
  const rows:Row[]=acts.filter(a=>a.command&&(a.available||sel.kind==='enemy')).slice(0,2).map(action=>({key:'q:'+action.key,action}));
  const toggle=packRows(s,me,sel).find(r=>r.key==='k:pack-toggle');
  if(toggle)rows.push({key:'q:'+toggle.key,action:toggle.action});
  return [...rows,...dismantleRows];
 }
 function pickRow(a:PlayAction,openSub:(o:Open)=>void,origin:'panel'|'actions',shift=false){
  if(!a.available){if(a.reason||!a.price)toast(a.reason??'Сейчас недоступно.','warn');return;}
  if(a.plan){planAction(a.plan,shift);return;}
  if(a.open==='mass'){enterMass(origin);return;}
  if(a.open){if(a.open==='shop')shopExpanded[origin].clear();openSub(a.open);return;}
  if(a.expanded!==undefined){
   const expanded=shopExpanded[origin];
   if(a.expanded)expanded.delete(a.key);else expanded.add(a.key);
   render();return;
  }
  if(a.command)void send({command:shift?asQueued(a.command):a.command});
 }
 // Mass mode: the marks go to the renderer; exitMass resets state without a render, callers render.
 // One marks publisher: the mass cells while mass is on, else the cells of the picked towers.
 function publishMarks(){env.setMarks(mass.on?{cells:latest?planHere(latest,plan).map(e=>({...e.cell})):[],anchor:mass.anchor}:pick.length?{cells:pickedCells(),anchor:null}:null);}
 // The build plan: reloaded when the hero or the run changes (a defeat is a new run), pruned of built cells, saved and drawn on the map.
 function syncPlan(s:PublicSnapshot){
  const owner=playerId===null?null:playerId+'|'+s.run.id;
  if(owner!==planOwner){planOwner=owner;plan=owner===null?[]:loadStoredPlan(playerId!,s.run.id);if(owner!==null&&plan.length===0)storePlan(playerId!,s.run.id,plan);}
  if(owner!==null&&plan.length){const kept=planValid(s,plan);if(kept.length!==plan.length){plan=kept;storePlan(playerId!,s.run.id,plan);}}
  const shown=owner===null?[]:planHere(s,plan),sig=JSON.stringify(shown);
  if(sig!==planShown){planShown=sig;env.setPlan?.(shown.length?shown.map(e=>({type:e.type,kind:e.kind,cell:{...e.cell}})):null);if(mass.on)publishMarks();}
 }
 function setPlan(next:PlanEntry[]){plan=next;if(playerId!==null&&latest)storePlan(playerId,latest.run.id,plan);if(latest)syncPlan(latest);publishMarks();}
 function clearPlan(){if(!latest)return;setPlan(plan.filter(e=>e.mapId!==latest!.map.id));}
 // Builds the whole plan: the nearest group starts now, the other kinds are queued behind it (Shift queues them all).
 async function buildPlan(shift:boolean):Promise<boolean>{
  const me=latest?mePlayer(latest,playerId):null;
  if(!latest||!me)return false;
  const commands=planCommands(latest,me,plan);
  if(!commands.length){toast('В плане нет клеток, где можно строить.','warn');return false;}
  for(let i=0;i<commands.length;i++)if(!await send({command:shift||i>0?asQueued(commands[i]!):commands[i]!}))return i>0;
  return true;
 }
 // The plan rows of the menus: «Строить» / «Стройка», «Убрать из плана» (the selected cell) and «Очистить план».
 function planAction(kind:'build'|'remove'|'clear',shift:boolean){
  if(!latest)return;
  if(kind==='build'){void buildPlan(shift);return;}
  if(kind==='clear'){clearPlan();render();return;}
  const cell=selection?.kind==='cell'?selection.cell:null,at=cell&&planAt(latest,plan,cell);
  if(at)setPlan(plan.filter(e=>e!==at));
  render();
 }
 function pickedCells():Cell[]{return latest?pick.flatMap(id=>{const t=latest!.towers.find(x=>x.id===id);return t?[{...t.cell}]:[];}):[];}
 // Adds or removes one tower from the pack; false when the pack is full.
 function togglePick(id:string):boolean{
  if(pick.includes(id)){pick=pick.filter(x=>x!==id);return true;}
  if(pick.length>=MASS_LIMIT){toast('Не больше 64 башен за раз.','warn');return false;}
  pick=[...pick,id];return true;
 }
 // A tower click: plain click starts over, Shift toggles the tower in the pack (seeded with the selected tower when the pack is empty).
 function towerClick(id:string,shift:boolean){
  if(!active||!latest||mass.on)return;
  const me=mePlayer(latest,playerId);
  if(!towerPickable(latest,me,id)){if(!shift){pick=[];publishMarks();render();}return;}
  if(!shift)pick=[];
  else{
   if(pick.length===0&&selection?.kind==='tower'&&selection.id!==id&&towerPickable(latest,me,selection.id))pick=[selection.id];
   if(!togglePick(id))return;
  }
  publishMarks();render();
 }
 // Drops picked towers that vanished or can no longer be upgraded.
 function prunePick(s:PublicSnapshot){const me=mePlayer(s,playerId),kept=pick.filter(id=>towerPickable(s,me,id));if(kept.length!==pick.length){pick=kept;publishMarks();}}
 // Pack rows in the selection actions: toggle the selected tower, then upgrade the pack and clear it.
 function packRows(s:PublicSnapshot,me:PlayerView|null,sel:Selection):Row[]{
  if(!me||sel?.kind!=='tower'||!towerPickable(s,me,sel.id))return [];
  const id=sel.id,rows:Row[]=[{key:'k:pack-toggle',action:{key:'k:pack-toggle',label:pick.includes(id)?'Убрать из пачки':'В пачку улучшений',detail:null,command:null,available:true,reason:null}}];
  if(pick.length>=1){
   const batch=upgradeBatch(s,me,pick);
   rows.push({key:'k:pack-upgrade',action:{key:'k:pack-upgrade',label:'Улучшить выбранные ('+batch.count+')',detail:resources(batch.cost),command:batch.command,available:batch.command!==null,reason:batch.command===null?'Нет башен, которые можно улучшить':null}});
   rows.push({key:'k:pack-clear',action:{key:'k:pack-clear',label:'Сбросить выбор',detail:null,command:null,available:true,reason:null}});
  }
  return rows;
 }
 function pickPack(a:PlayAction,shift:boolean){
  if(a.key==='k:pack-clear'){pick=[];publishMarks();render();return;}
  if(a.key==='k:pack-toggle'){const id=selection?.kind==='tower'?selection.id:null;if(id!==null&&togglePick(id)){publishMarks();render();}return;}
  if(!a.available||!a.command){toast(a.reason??'Сейчас недоступно.','warn');return;}
  void send({command:shift?asQueued(a.command):a.command}).then(ok=>{if(ok){pick=[];publishMarks();render();}});
 }
 function exitMass(){mass={...NO_MASS};publishMarks();}
 // The plain row buttons of a list in DOM order; a queueable row keeps its button inside a cell div.
 function rowButtons(root:HTMLElement):HTMLElement[]{const out:HTMLElement[]=[];const walk=(parent:HTMLElement)=>{for(const child of [...parent.children] as HTMLElement[]){if(child.tagName==='BUTTON'&&child.classList.contains('play-row'))out.push(child);else walk(child);}};walk(root);return out;}
 function currentKind():MassKind|undefined{return latest?massKinds(latest,mePlayer(latest,playerId)).find(k=>k.key===mass.kind):undefined;}
 // Entering from the panel or the selection; a selected cell that can take the kind is marked at once. On a phone the inspection is a sheet over the map, so the build moves to the hero tab.
 function enterMass(origin:'panel'|'actions'){
  if(!latest)return;
  const list=massKinds(latest,mePlayer(latest,playerId));
  if(list.length===0){toast('Сейчас строить нельзя.','warn');return;}
  const first=list.find(k=>k.available)??list[0]!,pre=selection?.kind==='cell'?selection.cell:null;
  const marked=pre!==null&&massCellOk(latest,first.type,pre,first.kind)&&!planAt(latest,plan,pre),phone=origin==='actions'&&isPhone();
  mass={on:true,origin:phone?'panel':origin,kind:first.key,anchor:marked?{...pre!}:null,rect:false};
  if(marked)setPlan(planMark(plan,latest.map.id,first.type,first.kind,pre!).plan);
  panelSub=null;publishMarks();
  if(phone){env.showPanel('play');env.clearSelection();}
  render();
 }
 // A kind row picks the kind and drops marked cells that the new kind cannot use.
 function pickMass(a:PlayAction){
  if(!a.available){toast(a.reason??'Сейчас недоступно.','warn');return;}
  const key=a.key.slice(2),k=latest?massKinds(latest,mePlayer(latest,playerId)).find(x=>x.key===key):undefined;
  if(!k)return;
  // The plan keeps its cells of the other kinds; the new kind only decides what the next clicks mark.
  mass={...mass,kind:key,anchor:null};
  publishMarks();render();
 }
 // «Построить»: the hero builds the whole plan, not only the cells of the chosen kind.
 function buildMass(shift=false){
  if(!latest)return;
  if(planHere(latest,plan).length===0){toast('Выберите клетки на карте.','warn');return;}
  void buildPlan(shift).then(ok=>{if(ok){exitMass();render();}});
 }
 // A map click in mass mode: Shift or «Рамкой» with an anchor fills a rectangle; otherwise the cell toggles.
 function pickCell(cell:Cell,shift:boolean):boolean{
  if(!active||!latest||!mass.on)return false;
  const k=currentKind();
  if(!k)return true;
  if(!massCellOk(latest,k.type,cell,k.kind)){toast('Здесь нельзя строить: '+formatCoordinate(cell),'warn');return true;}
  const full=()=>{toast('В плане не больше '+PLAN_LIMIT+' клеток.','warn');};
  const mapId=latest.map.id;let next=plan;
  if((shift||mass.rect)&&mass.anchor){
   // A rectangle only adds cells (or changes their kind); it never removes one.
   for(const c of rectCells(mass.anchor,cell)){
    if(!massCellOk(latest,k.type,c,k.kind)||next.some(e=>e.mapId===mapId&&same(e.cell,c)&&e.type===k.type&&e.kind===k.kind))continue;
    const marked=planMark(next,mapId,k.type,k.kind,c);if(marked.result==='full'){full();break;}
    next=marked.plan;
   }
   mass.anchor=null;
  }else if(mass.rect){mass.anchor={...cell};}
  else{
   const marked=planMark(next,mapId,k.type,k.kind,cell);
   if(marked.result==='full')full();
   else{next=marked.plan;mass.anchor=marked.result==='removed'?null:{...cell};}
  }
  setPlan(next);render();
  return true;
 }
 function headers(){return {'Content-Type':'application/json','X-CSRF-Token':csrf};}
 function failureText(status:number){return status===429?'Сервер занят. Повторите через секунду.':status===403?'Запрос отклонён. Обновите страницу.':'Нет связи с игрой. Повторите.';}
 function addTab(){if(tab||!tabs)return;tab=node('button','Герой');tab.type='button';tab.dataset.mobilePanel='play';tab.setAttribute('aria-pressed','false');tab.setAttribute('aria-controls','play-panel');tab.addEventListener('click',()=>env.showPanel('play','toggle'));tabs.insertBefore(tab,[...tabs.children].find(b=>(b as HTMLElement).dataset.mobilePanel)??null);}
 function sessionExpired(){
  leave();
  toast('Сессия завершилась. Войдите снова.','warn');
 }
 // The Date header and expiresAt come from the server, so the player's system clock cannot end a valid session.
 function watchSessionExpiry(session:Session,response:Response){
  window.clearTimeout(sessionExpiryTimer);sessionExpiryTimer=undefined;
  if(typeof session.expiresAt!=='number')return;
  const delay=session.expiresAt-Date.parse(response.headers?.get('date')??'');
  if(Number.isFinite(delay))sessionExpiryTimer=window.setTimeout(sessionExpired,Math.max(0,delay));
 }
 function enter(session:Session,token:string){
  csrf=token;playerId=typeof session.playerId==='string'?session.playerId:null;active=true;lastSig='';
  login.hidden=true;body.classList.add('play-mode');user.textContent=session.name??'';user.hidden=false;panel.hidden=false;if(menuSlot)menuSlot.hidden=false;
  addTab();env.showPanel(isPhone()?'play':'roster',false);render();
 }
 function leave(){
  active=false;csrf='';playerId=null;panelSub=null;actionSub=null;lastSig='';menu=null;exitMass();plan=[];planOwner=null;planShown='';env.setPlan?.(null);if(hovered)setHover(null);if(quickBox)quickBox.hidden=true;
  window.clearTimeout(sessionExpiryTimer);sessionExpiryTimer=undefined;
  inventory?.update(null);
  body.classList.remove('play-mode');
  for(const el of [panel,user,actionsBox])el.hidden=true;if(menuSlot)menuSlot.hidden=true;
  tab?.remove();tab=null;login.hidden=false;env.showPanel('roster',false);
 }
 async function logout(){
  if(!active)return;
  try{await env.fetch('/api/play/logout',{method:'POST',headers:headers(),body:JSON.stringify({}),cache:'no-store',credentials:'same-origin'});}catch{}
  leave();
 }
 async function refreshSession(){
  try{
   const res=await env.fetch('/api/play/session',{cache:'no-store',credentials:'same-origin'});if(!res.ok)return;
   const session:Session=await res.json();if(session?.enabled!==true)return;
   if(session.authenticated!==true){leave();return;}
   if(typeof session.csrfToken==='string'&&session.csrfToken)csrf=session.csrfToken;
   watchSessionExpiry(session,res);
   playerId=typeof session.playerId==='string'?session.playerId:null;lastSig='';render();
  }catch{}
 }
 // Task notices (the messages the Discord DM would carry): one poll at a time; a poll asked for meanwhile runs right after it (null when deferred). Shows the notices in the toast.
 async function pollNotices():Promise<number|null>{
  if(!active)return null;
  if(noticeBusy){noticeAgain=true;return null;}
  noticeBusy=true;
  try{
   const res=await env.fetch('/api/play/notices'+(noticeCursor===null?'':'?after='+noticeCursor),{cache:'no-store',credentials:'same-origin'});
   if(res.status===401){sessionExpired();return 0;}
   if(!res.ok)return 0;
   const answer:{ok?:boolean;cursor?:unknown;notices?:{message?:unknown}[]}|null=await res.json().catch(()=>null);
   if(answer?.ok!==true)return 0;
   if(typeof answer.cursor==='number')noticeCursor=answer.cursor;
   const messages=(Array.isArray(answer.notices)?answer.notices:[]).map(n=>typeof n?.message==='string'?n.message:'').filter(m=>m!=='');
   if(messages.length>0)toast(playerMessage(messages.join('\n'),latest),'ok');
   return messages.length;
  }catch{return 0;}
  finally{noticeBusy=false;if(noticeAgain){noticeAgain=false;void pollNotices();}}
 }
 async function send(payload:Send):Promise<boolean>{
  if(!active)return false;
  if(inFlight>=2){toast('Подождите ответа на прошлую команду.','warn');return false;}
  inFlight++;toast('Отправляем…','pending');
  try{
   const res=await env.fetch('/api/play/command',{method:'POST',headers:headers(),body:JSON.stringify({requestId:newRequestId(),...payload}),cache:'no-store',credentials:'same-origin'});
   if(res.status===401){sessionExpired();return false;}
   const answer:Answer|null=await res.json().catch(()=>null);
   env.commandResult?.(commandType(payload),answer?.ok===true);
   if(answer?.ok===true){
    toast(playerMessage(answer.data?.textPages?.[0]??answer.message??'Готово.',latest),'ok');
    if(('command' in payload&&payload.command.type==='join')||playerId===null)void refreshSession();
   }else{
    const equip='command' in payload?payload.command.type==='equip':/^\s*!{1,2}экипировать(?:\s|$)/iu.test(payload.text);
    const message=equip&&answer?.code==='AMBIGUOUS_TARGET'
     ?'Подходят несколько предметов. Выберите нужный в инвентаре на карте.'
     :answer?.message??failureText(res.status);
    toast(playerMessage(message,latest),'warn');
   }
   return answer?.ok===true;
  }catch{toast('Нет связи с игрой. Повторите.','warn');return false;}
  finally{inFlight--;}
 }
 function openMenu(x:number|null,y:number|null,cell?:Cell):boolean{if(!active||!selection)return false;menu={x,y,...(cell?{cell}:{}),sel:JSON.stringify(selection),phase:latest?.run.phaseId??'',sub:null};render();if(quickBox&&!quickBox.hidden&&x===null){const first=[...quickBox.children].find(b=>b.tagName==='BUTTON'&&b.getAttribute('aria-disabled')!=='true') as HTMLElement|undefined;first?.focus();}return !!quickBox&&!quickBox.hidden;}
 // Closing drops the menu state and the hover (the tower ghost); restoreFocus puts the focus back on the map.
 function closeMenu(restoreFocus=false):void{if(!menu)return;menu=null;if(hovered)setHover(null);if(quickBox)quickBox.hidden=true;if(restoreFocus)document.getElementById('map')?.focus();render();}
 function menuPoint():{x:number|null;y:number|null}|null{return menu?{x:menu.x,y:menu.y}:null;}
 function render(){
  if(!active||!latest)return;
  try{
   const s=latest,me=mePlayer(s,playerId);
   inventory?.update(me,s.catalogs.weapons,s.catalogs.talents,s.run.phase);
   syncPlan(s);
   const availablePanelActions=panelActions(s,me,plan);
   if(!me||panelSub==='market'&&!availablePanelActions.some(a=>a.key==='market'&&a.available))panelSub=null;
   marketBox.hidden=panelSub!=='market';
   if(!marketBox.hidden)paintMarket();
   // Leaving mass mode is automatic when the phase no longer allows a build or the hero is down.
   if(mass.on&&(!me||massKinds(s,me).length===0))exitMass();
   const massList=mass.on&&me?massKinds(s,me):[],chosen=massList.find(k=>k.key===mass.kind)??massList[0];
   heroId=me?me.id:null;
   const heroModel=me?heroOf(me):null;
   // The kind rows are built once; they fill the hero panel or the selection actions, whichever opened the mass build.
   const massRows:Row[]=massList.map(k=>({key:'m:'+k.key,action:{key:'m:'+k.key,label:k.name,detail:resources(k.cost),command:null,available:k.available,reason:k.reason,...(k===chosen?{primary:true}:{})}}));
   const panelMass=mass.on&&mass.origin==='panel',actionsMass=mass.on&&mass.origin==='actions';
   const panelRows:Row[]=panelMass?massRows:panelSub?subRows(panelSub,s,me,null,shopExpanded.panel):availablePanelActions.map(action=>({key:'a:'+action.key,action}));
   const sel=selection,cell=sel?.kind==='cell'?sel.cell:null;
   const actionRows:Row[]=actionsMass?massRows:sel&&!((sel.kind==='cell'||(sel.kind==='player'&&sel.id===playerId))&&!isPhone())?(actionSub?subRows(actionSub,s,me,cell,shopExpanded.actions):[...contextActions(s,me,sel,plan).map(action=>({key:'a:'+action.key,action})),...packRows(s,me,sel)]):[];
   const quickRows=quickRowsOf(s,me,sel);if(menu&&(quickRows.length===0||JSON.stringify(sel)!==menu.sel||s.run.phaseId!==menu.phase))menu=null;
   // A hovered build row that the new rows no longer offer releases the ghost.
   const hoverGhost=JSON.stringify(ghostOf(hovered));if(hovered&&![...quickRows,...actionRows].some(r=>JSON.stringify(ghostOf(r.action))===hoverGhost))setHover(null);
   const sig=JSON.stringify([heroModel,panelRows,actionRows,quickRows,panelSub,actionSub,!!me,mass,pick,!!menu,planShown]);
   if(sig===lastSig)return;lastSig=sig;
   paintHero(heroModel);
   noMe.hidden=!!me;
   const panelCount=panelList.paint(panelRows,panelSub!==null||panelMass);
   panelBox.classList.toggle('is-sub',panelSub!==null||panelMass);
   // Digits 1-9 number the first nine plain rows of the hero list; sub-lists and mass rows are not numbered.
   const numbered=panelSub===null&&!panelMass;rowButtons(panelBox).forEach((button,i)=>{if(numbered&&i<9)button.dataset.hotkey=String(i+1);else delete button.dataset.hotkey;});
   panelBox.hidden=panelCount===0;sectionHead.hidden=panelBox.hidden;
   // The Shift hint is for pointer desktops only, while the plain action list is on screen.
   queueHint.hidden=!(panelCount>0&&panelSub===null&&!panelMass&&window.matchMedia('(hover: hover) and (pointer: fine)').matches);
   put(sectionHead,panelMass?'Массовая постройка':panelSub==='market'?'Рынок':panelSub==='shop'?'Магазин':'Сейчас можно');
   // The mass box moves to the column where the build was opened (the hero panel or the inspection actions).
   if(actionsMass){if(massBox.parentElement!==actionsBox)actionsBox.append(massBox);}
   else if(massBox.parentElement!==panel)panel.insertBefore(massBox,more.parentElement===panel?more:null);
   massBox.hidden=!mass.on||!me||!chosen;
   if(!massBox.hidden&&me&&chosen){
    const n=planHere(s,plan).length;
    put(massSummary,'Выбрано: '+n+(n?' · всего: '+resources(planCost(s,plan))+' · хватит на '+planAffordable(s,me,plan):''));
    put(massBuild,'Построить ('+n+')');
    if(n===0)massBuild.setAttribute('aria-disabled','true');else massBuild.removeAttribute('aria-disabled');
    massRect.setAttribute('aria-pressed',String(mass.rect));
   }
   const actionCount=actionsView.paint(actionRows,actionSub!==null||actionsMass);
   if(quickBox){const open=!!menu&&quickRows.length>0;paintQuick(open?quickRows:[]);quickBox.hidden=!open;quickBox.classList.toggle('has-tiles',open&&quickRows.some(row=>row.tile===true));quickBox.style.setProperty?.('--quick-cols',String(Math.max(1,Math.min(5,quickRows.filter(row=>row.tile===true).length))));}
   put(actionsHead,actionsMass?'Массовая постройка':'Действия');
   actionsBox.hidden=actionsMass?false:(!sel||actionCount===0);
  }catch(error){console.error('PLAY_RENDER_FAILED',error);}
 }
 function paintHero(h:Hero|null){
  hero.hidden=!h;if(!h)return;
  put(badge,h.initials);put(nameButton,h.name);put(meta,h.meta);put(hpText,h.hp);hpFill.style.width=h.hpPct+'%';
  put(xpText,h.xp);xpFill.style.width=h.xpPct+'%';put(res,h.res);put(weapon,h.weapon);put(skillsLine,h.skills);
  lifeLine.hidden=!h.life;put(lifeLine,h.life??'');taskLine.hidden=!h.task;put(taskText,h.task??'');
  roles.hidden=!h.roles;for(const [role,button] of roleButtons)button.setAttribute('aria-pressed',String(h.role===role));
 }
 // A notice from the Discord login comes back as ?login=<flag>; the flag is cleared from the address bar.
 const flag=/[?&]login=([^&#]*)/.exec(env.location.search)?.[1];
 const notice=flag===undefined?null:loginNotice(flag);
 if(notice){toast(notice,'warn');env.history.replaceState(null,'',env.location.pathname);}
 // Any failure, a disabled or invalid session, leaves the page as it was.
 void (async()=>{
  try{
   const res=await env.fetch('/api/play/session',{cache:'no-store',credentials:'same-origin'});
   if(!res.ok)return;
   const session:Session=await res.json();
   if(!session||session.enabled!==true)return;
   const mode=document.getElementById('footer-mode');if(mode)mode.textContent='Играть можно здесь после входа через Discord или в личных сообщениях боту';
   if(session.authenticated!==true){login.hidden=false;return;}
   if(typeof session.csrfToken!=='string'||!session.csrfToken)return;
   enter(session,session.csrfToken);
   watchSessionExpiry(session,res);
   void pollNotices();
  }catch{}
 })();
 document.addEventListener('keydown',event=>{
  if(event.key!=='Escape'||document.getElementById('inspection-panel')?.getAttribute('aria-modal')==='true')return;
  if(!inventory?.close(true))return;
  event.preventDefault();
  event.stopImmediatePropagation();
 },true);
 // Digits 1-9 press the numbered rows of the hero list like a click (Shift queues). Text fields and Ctrl/Alt/Meta chords keep their keys.
 document.addEventListener('keydown',event=>{
  if(!active||event.ctrlKey||event.altKey||event.metaKey||!/^[1-9]$/.test(event.key))return;
  const target=event.target as HTMLElement|null,tag=target?.tagName?.toUpperCase?.()??'';
  if(['INPUT','TEXTAREA','SELECT'].includes(tag)||target?.isContentEditable===true||target?.getAttribute?.('contenteditable')!=null)return;
  const button=rowButtons(panelBox).find(b=>b.dataset.hotkey===event.key);
  if(!button)return;
  event.preventDefault();panelList.activate(button,event.shiftKey===true);
 });
 return {
  playerId(){return playerId;},
  update(s){latest=s;prunePick(s);const task=mePlayer(s,playerId)?.task?.id??null,finished=lastTask!==null&&task!==lastTask;lastTask=task;if(finished)void pollNotices().then(shown=>{if(shown===0)window.setTimeout(()=>void pollNotices(),2000);});if(!active)return;render();},
  selectionChanged(sel){if(sel)inventory?.close(false);if(menu&&JSON.stringify(sel)!==menu.sel)menu=null;if(hovered)setHover(null);if(mass.on&&mass.origin==='actions'&&sel===null)exitMass();if(sel?.kind!=='tower'&&pick.length){pick=[];publishMarks();}selection=sel;actionSub=null;if(!active)return;render();},
  // In mass mode a double-click marks nothing and moves nothing: the map keeps its centre. Shift queues the move.
  moveTo(cell,shift=false){if(!active||!latest)return false;if(mass.on)return true;const a=moveHere(latest,mePlayer(latest,playerId),cell);if(!a)return false;pickRow(a,()=>{},'panel',shift);return true;},
  pickCell,
  towerClick,
  showDetails,
  openMenu,
  closeMenu,
  menuPoint,
  escape(){if(inventory?.close(true))return true;if(mass.on){exitMass();render();return true;}if(pick.length){pick=[];publishMarks();render();return true;}return false;},
 };
}
