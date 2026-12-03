// «Как играть» (/help): renders GET /api/help — the same rules reference the bot's !помощь / !магазин tables are built from.
// No framework: static text lives in help.html, numbers and lists are filled here with textContent only (no innerHTML).
import type {HelpReference,HelpAction,HelpGroup,Phase,TowerKind} from '../src/shared/contracts.js';
import {ORIGINAL_ENEMY_SPRITE} from '../src/shared/enemies.js';
import {loadExtraSprites,towerArtKey,validateManifest,TOWER_SPRITE,FORT_SPRITE} from './art.js';
import type {Manifest,Rect} from './art.js';
import {paintBarricade} from './town.js';
import {WEAPON_ART_TILE,WEAPON_ART_URL,weaponTile} from './weapon-art.js';

const PHASE_CLASS:Record<Phase,string>={'preparation':'camp','td-build':'td','td-assault':'assault','hero-defense':'hd'};
const PHASE_SPRITES:Record<Phase,string[]>={'preparation':['camp','range','mine','hospital'],'td-build':['frost','fire','spikes'],'td-assault':['runner','brute','armored'],'hero-defense':['wall','core','hero','medic']};
const GROUPS:[HelpGroup,string][]=[['any','В любой фазе'],['camp','Лагерь'],['field','Поле TD'],['outpost','Застава']];
const ROLE_SPRITE:Record<string,string>={defense:'hero',attack:'hero',medic:'medic'};
const SKILL_SPRITE:Record<string,string>={shooting:'range',endurance:'camp',medicine:'hospital',construction:'camp'};
const ICONS:Record<string,string>={pistol:'pistol',shotgun:'shotgun',rifle:'rifle',armor:'armor',medkit:'medkit'};
const SVG='http://www.w3.org/2000/svg';

const byId=(id:string)=>document.getElementById(id);
function el<K extends keyof HTMLElementTagNameMap>(tag:K,cls='',text?:string):HTMLElementTagNameMap[K]{
 const node=document.createElement(tag);if(cls)node.className=cls;if(text!==undefined)node.textContent=text;return node;
}
// Text with `code` spans (the bot's wording) as text nodes and <code> elements.
function rich<T extends HTMLElement>(node:T,text:string):T{
 text.split('`').forEach((part,i)=>{if(part)node.append(i%2?el('code','',part):document.createTextNode(part));});return node;
}
// Russian decimal comma for numbers shown on the page; the bot's own cell strings stay as they are.
const num=(value:number|string)=>String(value).replace(/(\d)\.(\d)/gu,'$1,$2');
const clock=(s:number)=>String(Math.floor(s/60)).padStart(2,'0')+':'+String(s%60).padStart(2,'0');
const fill=(id:string,...nodes:Node[])=>{byId(id)?.replaceChildren(...nodes);};

// Use the game's individual artwork when available, with the main atlas as a fallback.
let atlas:{image:HTMLImageElement;sprites:Manifest['atlas']['sprites']}|null=null;
const illustrations=new Map<string,{image:HTMLImageElement;rect:Rect|null}>();
function paint(canvas:HTMLCanvasElement):void {
 const art=illustrations.get(canvas.dataset.illustration??'');
 const image=art?.image??atlas?.image;
 const rect=art?art.rect:atlas?.sprites[canvas.dataset.sprite??'']?.sourceRect;
 if(!image||rect===undefined)return;
 const ctx=canvas.getContext('2d');if(!ctx)return;
 ctx.clearRect(0,0,canvas.width,canvas.height);
 if(rect)ctx.drawImage(image,rect.x,rect.y,rect.width,rect.height,0,0,canvas.width,canvas.height);
 else ctx.drawImage(image,0,0,canvas.width,canvas.height);
}
function sprite(key:string,cls='sprite',illustration?:string):HTMLCanvasElement {
 const canvas=el('canvas',cls);canvas.dataset.sprite=key;if(illustration)canvas.dataset.illustration=illustration;
 canvas.width=canvas.height=96;canvas.setAttribute('aria-hidden','true');paint(canvas);return canvas;
}
function towerSprite(kind:TowerKind,cls='sprite'):HTMLCanvasElement {
 return kind==='watchtower'?sprite('frost',cls,kind):sprite(TOWER_SPRITE[kind]??'frost',cls,towerArtKey(kind));
}
function repaintSprites():void {
 for(const canvas of document.querySelectorAll<HTMLCanvasElement>('canvas[data-sprite]'))paint(canvas);
}
function loadImage(url:string):Promise<HTMLImageElement> {
 return new Promise((resolve,reject)=>{
  const image=new Image();
  image.onload=()=>resolve(image);
  image.onerror=()=>reject(new Error('ART_UNAVAILABLE'));
  image.src=url;
 });
}
async function loadArt():Promise<void> {
 try{
  const response=await fetch('/art/asset-manifest.json');if(!response.ok)throw new Error('ART_UNAVAILABLE');
  const manifest=validateManifest(await response.json());if(!manifest.atlas.url.startsWith('/art/'))throw new Error('ART_INVALID');
  const image=await loadImage(manifest.atlas.url);
  atlas={image,sprites:manifest.atlas.sprites};
  repaintSprites();
  const extras=await loadExtraSprites(manifest,loadImage);
  for(const [key,image] of extras)illustrations.set(key,{image,rect:null});
  repaintSprites();
 }catch{document.body.classList.add('no-art');}
}
async function loadEnemyPortraits():Promise<void> {
 try{
  const response=await fetch('/art/enemies/anim.json');if(!response.ok)return;
  const {monsters,portraits}=await response.json();
  if(!monsters||!portraits)return;
  const {columns,tile}=portraits;
  if(!Number.isSafeInteger(columns)||columns<1||!Number.isSafeInteger(tile)||tile<1)return;
  const kinds=Object.keys(monsters).sort();
  if(!kinds.length)return;
  const image=await loadImage('/art/help-enemies.webp');
  if(image.naturalWidth!==columns*tile||image.naturalHeight!==Math.ceil(kinds.length/columns)*tile)return;
  kinds.forEach((kind,index)=>illustrations.set('enemy-'+kind,{image,rect:{x:index%columns*tile,y:Math.floor(index/columns)*tile,width:tile,height:tile}}));
  repaintSprites();
 }catch{/* keep the atlas illustrations */}
}
function icon(id:string):SVGSVGElement {
 const svg=document.createElementNS(SVG,'svg'),use=document.createElementNS(SVG,'use');
 svg.setAttribute('width','28');svg.setAttribute('height','28');svg.setAttribute('aria-hidden','true');use.setAttribute('href','#i-'+id);svg.append(use);return svg;
}

let weaponArt:Promise<HTMLImageElement|null>|undefined;
function shopIcon(item:HelpReference['shop']['items'][number]):HTMLElement {
 const slot=el('span','ic');
 slot.append(icon(ICONS[item.id]??(item.category==='weapon'?'pistol':item.category==='armor'?'armor':'item')));
 const tile=item.category==='weapon'?weaponTile(item.id):null;
 if(!tile)return slot;

 weaponArt??=loadImage(WEAPON_ART_URL).catch(()=>null);
 void weaponArt.then(image=>{
  if(!image)return;
  const canvas=el('canvas','weapon-art');
  canvas.width=canvas.height=WEAPON_ART_TILE;
  const ctx=canvas.getContext('2d');
  if(!ctx)return;
  ctx.drawImage(image,tile.column*WEAPON_ART_TILE,tile.row*WEAPON_ART_TILE,WEAPON_ART_TILE,WEAPON_ART_TILE,0,0,WEAPON_ART_TILE,WEAPON_ART_TILE);
  canvas.setAttribute('aria-hidden','true');
  slot.replaceChildren(canvas);
 });
 return slot;
}
function fortSprite(kind:HelpReference['shop']['forts'][number]['kind']):HTMLCanvasElement {
 if(kind!=='barricade')return sprite(FORT_SPRITE[kind]??'wall','sprite sm');
 const canvas=el('canvas','sprite sm barricade-art');
 canvas.width=canvas.height=96;
 canvas.setAttribute('aria-hidden','true');
 const ctx=canvas.getContext('2d');
 if(ctx)paintBarricade(ctx,48,48,80,1);
 return canvas;
}

// ---- Sections ----
function phaseBadges(a:HelpAction):HTMLElement {
 const cell=el('span','phases');
 if(a.phases==='любая'){cell.textContent='любая';return cell;}
 a.phases.split(',').forEach((letter,i)=>{const id=a.phaseIds[i];const badge=el('span','ph'+(id?' ph-'+PHASE_CLASS[id]:''),letter);cell.append(badge);});
 return cell;
}
function commandRow(a:HelpAction):HTMLTableRowElement {
 const row=el('tr','cmd'),main=el('td','c-name'),details=[
  ...(a.output?['Выход: '+a.output]:[]),...(a.rangeCells!==null?['рядом с целью: ≤ '+num(a.rangeCells)+' кл.']:[]),
  ...(a.cooldown?['восстановление '+a.cooldown]:[]),...a.health,...a.limits,...(a.special?[a.special]:[]),
 ];
 main.append(el('code','',a.command),document.createTextNode(' — '+a.name));
 if(details.length)main.append(el('span','det',details.join(' · ')));
 const cell=(cls:string,text:string,label:string)=>{const td=el('td',cls,text);td.dataset.label=label;return td;};
 const phases=el('td','c-ph');phases.dataset.label='Фазы';phases.append(phaseBadges(a));
 row.append(main,cell('num c-price',a.price,'Цена'),cell('num c-time',a.time,'Время'),phases);
 return row;
}
function renderCommands(r:HelpReference):void {
 const rows:HTMLTableRowElement[]=[];
 for(const [group,title] of GROUPS){
  const actions=r.actions.filter(a=>a.group===group);if(!actions.length)continue;
  const head=el('tr','group'),td=el('td','',title);td.colSpan=4;head.append(td);rows.push(head,...actions.map(commandRow));
 }
 fill('command-rows',...rows);
 fill('syntax-lines',...r.syntaxLines.map(line=>rich(el('li'),line)));
 fill('command-notes',...r.notes.flatMap(n=>[el('dt','',n.title),rich(el('dd'),n.entries.join('; '))]));
}
function renderCycle(r:HelpReference):void {
 fill('cycle-list',...r.phases.map(p=>{
  const card=el('article','phase c-'+PHASE_CLASS[p.id]),sprites=el('div','sprites'),cmds=el('div','cmds');
  for(const key of PHASE_SPRITES[p.id])sprites.append(sprite(key));
  if(p.id==='td-build')sprites.append(towerSprite('trap'));
  for(const command of p.commands)cmds.append(el('code','',command));
  card.append(el('div','tag',p.letter+' · '+p.title),el('h3','',p.place),el('div','time',p.gameSeconds!==null?clock(p.gameSeconds)+' игрового времени':p.until??''),sprites,el('p','',p.summary),cmds);
  return card;
 }));
 fill('enemy-list',...r.enemies.map(e=>{
  const card=el('div','enemy');const text=el('div');
  text.append(el('b','',e.name));if(e.boss)text.append(el('span','badge boss','босс'));
  text.append(el('span','meta','HP '+e.hp+' · урон '+e.damage+' · скорость '+num(e.speed)+' кл./с'),el('span','meta','с волны '+e.fromWave));
  if(e.abilities?.length){const list=el('ul','abilities');for(const ability of e.abilities)list.append(el('li','',ability));text.append(list);}
  const fallback=e.atlasSprite??ORIGINAL_ENEMY_SPRITE[e.kind]??'runner';
  card.append(sprite(fallback,'sprite','enemy-'+e.kind),text);return card;
 }));
}
const tableCell=(text:string|Node,label:string,cls='')=>{const td=el('td',cls);if(typeof text==='string')td.textContent=text;else td.append(text);td.dataset.label=label;return td;};
function renderShop(r:HelpReference):void {
 const s=r.shop;
 fill('shop-items',...s.items.map(item=>{
  const card=el('div','item'),body=el('div');
  const title=el('b','',item.name);
  body.append(title,el('span','price',item.price),el('span','level',' · '+(item.requirement??'ур. '+item.level)));
  for(const note of item.notes)body.append(rich(el('p'),note));
  card.append(shopIcon(item),body);return card;
 }));
 fill('shop-unlocks',...s.unlockNotes.map(line=>el('li','',line)));
 fill('weapon-rows',...s.items.filter(i=>i.weapon).map(i=>{const w=i.weapon!;const row=el('tr');
  row.append(tableCell(i.name,'Оружие','strong'),tableCell(String(w.damage),'Урон','num'),tableCell(w.targets,'Цели','num'),tableCell(num(w.range),'Дальность, кл.','num'),tableCell(num(w.interval),'Интервал','num'));return row;}));
 fill('tower-head',...['','Башня','ID','Цена',...s.towerLevels,'Ур. 1'].map((t,i)=>{const th=el('th',i>=3?'num':'',t);th.scope='col';return th;}));
 fill('tower-rows',...s.towers.map(t=>{const row=el('tr');
  row.append(tableCell(towerSprite(t.kind,'sprite sm'),'','pic'),tableCell(t.name,'Башня','strong'),tableCell(el('code','',t.kind),'ID','id'),tableCell(t.price,'Цена','num'),
   ...t.upgrades.map((u,i)=>tableCell(u,s.towerLevels[i]??'','num')),tableCell('урон '+num(t.damage)+' · '+(t.kind==='trap'?'замедляет на своей клетке':t.kind==='spikes'?'своя клетка':num(t.rangeCells)+' кл.'),'Ур. 1','num wide'));return row;}));
 fill('fort-rows',...s.forts.map(f=>{const row=el('tr');
  row.append(tableCell(fortSprite(f.kind),'','pic'),tableCell(f.name,'Укрепление','strong'),tableCell(el('code','',f.kind),'ID','id'),tableCell(f.price,'Цена','num'),tableCell(f.build,'Стройка','num'),
   tableCell(['HP '+f.hp,...(f.damage!==null?['урон '+num(f.damage)]:[]),...(f.rangeCells!==null?['дальность '+num(f.rangeCells)+' кл.']:[])].join(' · '),'Свойства','wide'));return row;}));
}
function renderPeople(r:HelpReference):void {
 const card=(key:string,title:string,command:string|null,text:string)=>{const node=el('div','item'),body=el('div'),b=el('b','',title+' ');if(command)b.append(el('code','',command));body.append(b,rich(el('p'),text));node.append(sprite(key),body);return node;};
 fill('role-list',...r.roles.map(role=>card(ROLE_SPRITE[role.id]??'hero',role.title,role.command,role.text)));
 fill('skill-list',...r.skills.map(skill=>card(SKILL_SPRITE[skill.id]??'range',skill.name,skill.command,num(skill.effect))));
 fill('unlock-list',...r.unlocks.map(u=>el('li','chip',u.name+' — '+u.requirement)));
}
// Elements with data-field="a.b" get that value; null hides the element. data-rich keeps the bot's `code` spans.
function renderFields(r:HelpReference):void {
 for(const node of document.querySelectorAll<HTMLElement>('[data-field]')){
  const value=(node.dataset.field??'').split('.').reduce<unknown>((v,k)=>v!==null&&typeof v==='object'?(v as Record<string,unknown>)[k]:undefined,r);
  node.hidden=value===null||value===undefined;
  const text=typeof value==='number'?num(value):typeof value==='string'?value:'';
  if(node.dataset.rich!==undefined){node.replaceChildren();rich(node,text);}else node.textContent=text;
 }
}
const valid=(d:unknown):d is HelpReference=>{const r=d as HelpReference|null;return typeof r==='object'&&r!==null&&r.version===1&&Array.isArray(r.actions)&&Array.isArray(r.phases)&&typeof r.shop==='object'&&r.shop!==null&&Array.isArray(r.shop.items)&&Array.isArray(r.shop.towers)&&Array.isArray(r.shop.forts)&&Array.isArray(r.roles)&&Array.isArray(r.skills)&&Array.isArray(r.enemies);};

async function load():Promise<void> {
 const body=document.body,error=byId('help-error');
 body.classList.add('is-loading');
 try{
  const response=await fetch('/api/help');if(!response.ok)throw new Error('HELP_UNAVAILABLE');
  const data:unknown=await response.json();if(!valid(data))throw new Error('HELP_INVALID');
  renderFields(data);renderCycle(data);renderCommands(data);renderShop(data);renderPeople(data);
  body.classList.remove('is-error');if(error)error.hidden=true;
 }catch{body.classList.add('is-error');if(error)error.hidden=false;}
 finally{body.classList.remove('is-loading');}
}

// Section chips: the one for the section in view is marked (no effect where IntersectionObserver is missing).
function watchSections():void {
 if(typeof IntersectionObserver!=='function')return;
 const links=[...document.querySelectorAll<HTMLAnchorElement>('#toc a')];
 const toc=byId('toc');
 // The marked chip is also scrolled into the chip row on narrow screens (horizontal only, the page does not move).
 const mark=(id:string)=>{for(const a of links){const on=a.getAttribute('href')==='#'+id;a.classList.toggle('on',on);if(on){a.setAttribute('aria-current','true');if(toc&&(a.offsetLeft<toc.scrollLeft||a.offsetLeft+a.offsetWidth>toc.scrollLeft+toc.clientWidth))toc.scrollTo({left:a.offsetLeft-16});}else a.removeAttribute('aria-current');}};
 const observer=new IntersectionObserver(entries=>{for(const entry of entries)if(entry.isIntersecting)mark(entry.target.id);},{rootMargin:'-130px 0px -55% 0px'});
 for(const a of links){const section=byId((a.getAttribute('href')??'').slice(1));if(section)observer.observe(section);}
}

byId('help-retry')?.addEventListener('click',()=>{void load();});
watchSections();
void loadArt();
void loadEnemyPortraits();
void load();
