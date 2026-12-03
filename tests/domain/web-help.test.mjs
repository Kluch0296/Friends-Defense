// «Как играть» page (run23): the served help.ts runs unchanged on a small fake DOM built from public/help.html,
// as tests/domain/web-main.test.mjs does for the observer. Not a real browser: layout is checked by screenshots.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {build} from 'esbuild';
import {moduleAt} from '../helpers.mjs';
const source=(await build({entryPoints:['web/help.ts'],bundle:true,platform:'browser',format:'iife',write:false})).outputFiles[0].text;
const html=readFileSync('public/help.html','utf8'),manifest=JSON.parse(readFileSync('public/art/asset-manifest.json','utf8'));
const animations=JSON.parse(readFileSync('public/art/enemies/anim.json','utf8'));
const {buildHelpReference}=await moduleAt('src/application/help-reference.ts');
const {loadGameConfig}=await moduleAt('src/domain/config.ts');
const reference=buildHelpReference(loadGameConfig(JSON.parse(readFileSync('config/game.json','utf8'))));

function page({help=()=>({ok:true,status:200,json:async()=>structuredClone(reference)}),art=true,missingImage}={}){
 const all=[],byId=new Map(),draws=[],rotations=[],requests=[],images=[];
 class ClassList{constructor(){this.set=new Set();}add(...n){for(const x of n)this.set.add(x);}remove(...n){for(const x of n)this.set.delete(x);}toggle(n,f){const on=f??!this.set.has(n);if(on)this.set.add(n);else this.set.delete(n);return on;}contains(n){return this.set.has(n);}}
 class Element{
  constructor(tag){this.tagName=tag.toUpperCase();this.children=[];this.dataset={};this.attributes={};this.listeners=new Map();this.classList=new ClassList();this.hidden=false;this.ownText='';all.push(this);}
  get className(){return [...this.classList.set].join(' ');}set className(v){this.classList=new ClassList();this.classList.add(...String(v).split(/\s+/u).filter(Boolean));}
  set textContent(v){this.ownText=String(v);this.children=[];}get textContent(){return this.ownText+this.children.map(c=>c.textContent).join('');}
  append(...nodes){for(const n of nodes){n.parentElement=this;this.children.push(n);}}replaceChildren(...nodes){this.ownText='';this.children=[];this.append(...nodes);}
  setAttribute(k,v){this.attributes[k]=String(v);}getAttribute(k){return this.attributes[k]??null;}removeAttribute(k){delete this.attributes[k];}
  addEventListener(type,fn){this.listeners.set(type,[...(this.listeners.get(type)??[]),fn]);}emit(type){for(const fn of this.listeners.get(type)??[])fn({preventDefault(){}});}
  getContext(){
   if(this.tagName!=='CANVAS')return null;
   return new Proxy({}, {get:(_,key)=>(...args)=>{
    if(key==='drawImage')draws.push({canvas:this,sprite:this.dataset.sprite,args});
    if(key==='rotate')rotations.push({canvas:this,angle:args[0]});
   }});
  }
 }
 // Every element with an id or a data-field in the served HTML, with its classes, data-* attributes and hidden flag.
 for(const m of html.matchAll(/<([a-z][a-z0-9]*)\b([^>]*)>/giu)){
  const attrs=m[2];if(!/\b(id|data-field)="/u.test(attrs))continue;
  const node=new Element(m[1]);
  for(const a of attrs.matchAll(/([a-z-]+)(?:="([^"]*)")?/giu)){const [,name,value='']=a;if(name.startsWith('data-'))node.dataset[name.slice(5).replace(/-([a-z])/gu,(_,c)=>c.toUpperCase())]=value;else if(name==='class')node.className=value;else if(name==='hidden')node.hidden=true;else node.attributes[name]=value;}
  if(node.attributes.id)byId.set(node.attributes.id,node);
 }
 const body=new Element('body');body.className='is-loading';
 const document={body,getElementById:id=>byId.get(id)??null,createElement:tag=>new Element(tag),createElementNS:(_,tag)=>new Element(tag),createTextNode:data=>({textContent:String(data)}),
  querySelectorAll(selector){if(selector==='[data-field]')return all.filter(e=>e.dataset.field!==undefined);if(selector==='canvas[data-sprite]')return all.filter(e=>e.tagName==='CANVAS'&&e.dataset.sprite);return [];}};
 const fetch=async url=>{requests.push(url);if(url==='/api/help')return help();if(url==='/art/asset-manifest.json')return art?{ok:true,status:200,json:async()=>structuredClone(manifest)}:{ok:false,status:404,json:async()=>({})};if(url==='/art/enemies/anim.json')return {ok:art,json:async()=>structuredClone(animations)};throw Error('unexpected '+url);};
 class Image{
  set src(url){
   this.url=url;images.push(url);
   if(url==='/art/help-enemies.webp'){
    const {columns,tile}=animations.portraits;
    this.naturalWidth=columns*tile;
    this.naturalHeight=Math.ceil(Object.keys(animations.monsters).length/columns)*tile;
   }
   queueMicrotask(()=>art&&url!==missingImage?this.onload?.():this.onerror?.());
  }
 }
 const context=vm.createContext({document,fetch,Image,console,queueMicrotask,Promise,Error});
 vm.runInContext(source,context,{filename:'served-help.js'});
 const flush=async()=>{for(let i=0;i<60;i++)await Promise.resolve();};
 const field=path=>all.find(e=>e.dataset.field===path);
 return {byId:id=>byId.get(id),body,draws,rotations,requests,images,flush,field,setHelp:fn=>{help=fn;}};
}
const text=(p,id)=>p.byId(id).textContent;

test('help page renders the /api/help numbers: commands with the bot cells, phases, shop, towers, forts and rule fields',async()=>{
 const p=page();await p.flush();
 assert.equal(p.body.classList.contains('is-loading'),false);
 assert.equal(p.body.classList.contains('is-error'),false);
 assert.equal(p.byId('help-error').hidden,true);
 // Commands: one row per action plus a heading per group, every cell from the reference.
 const rows=p.byId('command-rows').children,cmdRows=rows.filter(r=>r.className==='cmd');
 assert.equal(cmdRows.length,reference.actions.length);
 assert.deepEqual(rows.filter(r=>r.className==='group').map(r=>r.textContent),['В любой фазе','Лагерь','Поле TD','Застава']);
 for(const a of reference.actions){
  const row=cmdRows.find(r=>r.children[0].children[0].textContent===a.command);assert.ok(row,a.command);
  assert.equal(row.children[1].textContent,a.price,a.id);assert.equal(row.children[2].textContent,a.time,a.id);
  assert.equal(row.children[3].textContent,a.phases==='любая'?'любая':a.phases.split(',').join(''),a.id);
 }
 const commands=text(p,'command-rows');
 for(const expected of ['!тир','разное','15 с','маг.','8 с*','Выход: прогресс навыка и 20 XP за новый ранг','максимум 2 за волну'])assert.ok(commands.includes(expected),expected);
 assert.match(text(p,'command-rows'),/!тир — Тренировка стрельбы/u);
 // Rule fields and the bot's own lines.
 assert.equal(p.field('starter.coins').textContent,'160');
 assert.equal(p.field('legend').textContent,reference.legend.replaceAll('`',''));
 assert.equal(p.field('reviveNote').textContent,reference.reviveNote.replaceAll('`',''));
 assert.ok(p.field('legend').children.some(c=>c.tagName==='CODE'&&c.textContent==='!магазин'),'backticks become <code>');
 assert.equal(p.field('injury.bleedSeconds').textContent,'45');
 assert.equal(p.field('rules.inputsPerSecond').textContent,'4');
 assert.equal(p.field('map.width').textContent,'36');
 assert.equal(p.byId('syntax-lines').children.length,reference.syntaxLines.length);
 assert.match(text(p,'command-notes'),/Рельсотрон.*Захват цели до 13 кл.*Выстрел раз в 4 с/u);
 const railgunRow=p.byId('weapon-rows').children.find(row=>row.children[0].textContent==='Рельсотрон');
 assert.deepEqual(railgunRow.children.map(cell=>cell.textContent),['Рельсотрон','112','все на линии','13','4 с']);
 const railgunCard=p.byId('shop-items').children.find(card=>card.textContent.startsWith('Рельсотрон'));
 assert.doesNotMatch(railgunCard.textContent,/railgun/);
 assert.match(railgunCard.textContent,/9800\/210.*стрельба 20.*до края карты/iu);
 // Wave cycle: four phases with time, sprites and the commands of that phase.
 const cycle=p.byId('cycle-list').children;assert.equal(cycle.length,4);
 assert.match(cycle[0].textContent,/П · Подготовка.*Лесной лагерь.*06:00 игрового времени/u);
 assert.match(cycle[1].textContent,/02:00 игрового времени/u);
 assert.match(cycle[3].textContent,/пока есть враги и цело ядро.*!помочь/u);
 assert.equal(p.byId('enemy-list').children.length,reference.enemies.length);
 // Shop: items with the !магазин price, weapons, towers with the upgrade cells, forts.
 const shop=text(p,'shop-items');
 for(const item of reference.shop.items)assert.ok(shop.includes(item.name)&&shop.includes(item.price),item.id);
 assert.match(text(p,'weapon-rows'),/Дробовик8до 32,51,4 с/u);
 assert.deepEqual(p.byId('tower-head').children.map(c=>c.textContent),['','Башня','ID','Цена','→2','→3','Ур. 1']);
 const frost=p.byId('tower-rows').children.find(r=>r.textContent.includes('frost'));
 assert.deepEqual(frost.children.slice(1,6).map(c=>c.textContent),['Мороз','frost','72/3','28/1','54/2']);
 assert.match(text(p,'fort-rows'),/Турельsentry80\/440 сHP 300 · урон 15 · дальность 4 кл\./u);
 assert.equal(p.field('shop.towerNote').textContent,reference.shop.towerNote);
 // Roles and skills.
 assert.match(text(p,'role-list'),/Медик !медик/u);
 assert.match(text(p,'skill-list'),/\+2% урона огнестрельного оружия за ранг/u);
 assert.match(text(p,'skill-list'),/\+1,5% урона в ближнем бою и \+1% базовой скорости за ранг/u);
 assert.match(shop,/Нож.*выносливость 2 ранга/u);
});

test('help page draws atlas sprites by the manifest sourceRect and hides them when the art is unavailable',async()=>{
 const p=page();await p.flush();
 const frost=p.draws.find(d=>d.sprite==='frost');assert.ok(frost,'tower sprite drawn');
 const rect=manifest.atlas.sprites.frost.sourceRect;
 assert.deepEqual(frost.args.slice(1,5),[rect.x,rect.y,rect.width,rect.height]);
 assert.ok(['camp','runner','wall','hero','medic','range'].every(key=>p.draws.some(d=>d.sprite===key)));
 const noArt=page({art:false});await noArt.flush();
 assert.equal(noArt.body.classList.contains('no-art'),true);
 assert.equal(noArt.draws.length,0);
 assert.equal(noArt.byId('help-error').hidden,true,'the numbers still render without art');
 assert.ok(noArt.byId('command-rows').children.length>0);
});

test('help uses game artwork in tower rows and in the TD phase, and shows a portrait per animated monster',async()=>{
 const p=page();await p.flush();
 const drawn=canvas=>p.draws.filter(d=>d.canvas===canvas).at(-1)?.args;
 const towers=p.byId('tower-rows').children;
 for(const [index,tower] of reference.shop.towers.entries()){
  const key=tower.kind==='watchtower'?'watchtower':'tower-'+tower.kind;
  const canvas=towers[index].children[0].children[0];
  assert.equal(drawn(canvas)?.[0].url,manifest.extraSprites[key]?.url??manifest.atlas.url,tower.kind);
 }
 const phase=p.byId('cycle-list').children[1];
 const trap=phase.children.find(e=>e.className==='sprites').children.at(-1);
 const trapArt=manifest.extraSprites['tower-trap'].url;
 assert.equal(drawn(trap)[0].url,trapArt);
 const enemies=p.byId('enemy-list').children,kinds=Object.keys(animations.monsters).sort(),{columns,tile}=animations.portraits;
 for(const [index,enemy] of reference.enemies.entries()){
  const crop=drawn(enemies[index].children[0]),position=kinds.indexOf(enemy.kind);
  assert.equal(crop[0].url,position<0?manifest.atlas.url:'/art/help-enemies.webp',enemy.kind);
  if(position>=0)assert.deepEqual(crop.slice(1,5),[position%columns*tile,Math.floor(position/columns)*tile,tile,tile],enemy.kind);
 }
 assert.equal(p.images.filter(url=>url==='/art/help-enemies.webp').length,1);
 assert.ok(!p.images.some(url=>url.endsWith('-walk.webp')||url.endsWith('-attack.webp')));
 const noTrap=page({missingImage:trapArt});await noTrap.flush();
 const fallback=noTrap.byId('tower-rows').children[reference.shop.towers.findIndex(tower=>tower.kind==='trap')].children[0].children[0];
 assert.equal(noTrap.draws.find(draw=>draw.canvas===fallback).args[0].url,manifest.atlas.url);
});

test('weapon cards share one atlas with a distinct 84 px tile for each item and an SVG fallback',async()=>{
 const p=page();await p.flush();
 const art='/art/help-weapons.webp',weapons=reference.shop.items.filter(item=>item.category==='weapon');
 const cards=p.byId('shop-items').children;
 assert.deepEqual(p.images.filter(url=>url===art),[art]);
 const crops=p.draws.filter(draw=>draw.args[0].url===art);
 assert.equal(crops.length,weapons.length);
 assert.equal(new Set(crops.map(draw=>draw.args.slice(1,3).join(','))).size,weapons.length);
 for(const [i,item] of reference.shop.items.entries()){
  const icon=cards[i].children[0].children[0];
  if(item.category==='weapon'){
   assert.equal(icon.className,'weapon-art',item.id);
   assert.equal(icon.width,84,item.id);
   assert.equal(icon.height,84,item.id);
   assert.equal(icon.attributes['aria-hidden'],'true',item.id);
  }else{
   assert.equal(icon.tagName,'SVG',item.id);
  }
 }
 const barricade=p.byId('fort-rows').children[reference.shop.forts.findIndex(f=>f.kind==='barricade')];
 assert.deepEqual(p.rotations,[{canvas:barricade.children[0].children[0],angle:-Math.PI/2}]);
 const offline=page({art:false});await offline.flush();
 assert.ok(offline.byId('shop-items').children.every(card=>card.children[0].children[0].tagName==='SVG'));
});

test('help page without /api/help shows the note with the bot commands and recovers on «Повторить»',async()=>{
 const p=page({help:()=>({ok:false,status:404,json:async()=>({ok:false,code:'NOT_FOUND'})})});await p.flush();
 assert.equal(p.byId('help-error').hidden,false);
 assert.equal(p.body.classList.contains('is-error'),true);
 assert.equal(p.body.classList.contains('is-loading'),false);
 assert.equal(p.byId('command-rows').children.length,0);
 assert.match(html,/id="help-error"[^>]*hidden>\s*<p><b>Справка с цифрами сейчас недоступна\.<\/b> Отправьте боту <code>!помощь<\/code> и <code>!магазин<\/code>/u);
 p.setHelp(()=>({ok:true,status:200,json:async()=>structuredClone(reference)}));
 p.byId('help-retry').emit('click');await p.flush();
 assert.equal(p.byId('help-error').hidden,true);
 assert.equal(p.body.classList.contains('is-error'),false);
 assert.ok(p.byId('command-rows').children.length>0);
 assert.equal(p.requests.filter(u=>u==='/api/help').length,2);
});

test('help page rejects a reply of the wrong shape and a network failure the same way',async()=>{
 const wrong=page({help:()=>({ok:true,status:200,json:async()=>({version:2,actions:[]})})});await wrong.flush();
 assert.equal(wrong.byId('help-error').hidden,false);
 const offline=page({help:()=>{throw new TypeError('Failed to fetch');}});await offline.flush();
 assert.equal(offline.byId('help-error').hidden,false);
 assert.equal(offline.body.classList.contains('is-loading'),false);
});
