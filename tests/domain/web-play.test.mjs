// Browser play (run26 W3): session states, joining, the hero card, selection actions, unavailable rows, the login notice and an expired session.
import {frameWorld} from '../frame-world.mjs';
import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import {build} from 'esbuild';import {moduleAt} from '../helpers.mjs';import {webHarness,mockSockets} from '../acceptance/web-harness.mjs';
const source=(await build({entryPoints:['web/main.ts'],bundle:true,platform:'browser',format:'iife',write:false})).outputFiles[0].text;
const manifest=JSON.parse(readFileSync('public/art/asset-manifest.json','utf8')),html=readFileSync('public/index.html','utf8');
const {project}=await moduleAt('src/application/projection.ts'),{generateCamp}=await moduleAt('src/domain/map.ts'),{loadGameConfig}=await moduleAt('src/domain/config.ts');const config=loadGameConfig(JSON.parse(readFileSync('config/game.json','utf8')));
// One signed-in hero p_a on the fixture camp; `wounded` projects the same hero after a bleed-out.
const frame=(seq,{wounded=false,shooting=0,endurance=0,coins=160,ore=4,stored=0,armed=false}={})=>{
 const player={id:'p_a',name:'Ира',level:1,xp:0,skills:{shooting,endurance,medicine:0},hp:100,maxHp:100,role:'defense',resources:{coins,ore,medkits:1},joined:true,deployed:true,manualPassive:false,lastEngagementWallMs:1000000,position:{x:20.5,y:13.5},anchor:{x:20,y:13},defenseAnchor:{x:20,y:13},motionEpoch:0,task:null};
 const w=frameWorld({stateVersion:1,gameMs:0,lastObservedWallMs:1000000,speed:1,testMode:true,runId:'run',waveId:'wave',phaseId:'phase',map:generateCamp('map_fixture',config),items:[],starterGrants:[],players:[player]},config);
 w.items=Array.from({length:stored},(_,i)=>({id:'stored_'+i,ownerId:player.id,catalogId:'armor',condition:100,starter:false,location:{kind:'storage',playerId:player.id}}));
 if(armed)w.items.push({id:'fixture_pistol',ownerId:player.id,catalogId:'pistol',condition:100,starter:true,location:{kind:'equipped',playerId:player.id,slot:'weapon'}});
 const s=project(w,config,'epoch',seq,1000000+seq*200,[],new Set(['buy']));
 if(wounded){s.players[0].lifeState='wounded';s.players[0].hp=0;s.players[0].bleedRemainingGameMs=30000;}
 return s;
};
const json=(value,status=200)=>({ok:status>=200&&status<300,status,json:async()=>structuredClone(value)});
// Session answers are taken in order; the last one repeats. Command answers come from `command` with `commandStatus`.
// The fitted map on the 900x650 canvas with the ruler band off: the same numbers as fit() in web/renderer.ts with gutter 0.
function mapGeometry(s){const W=s.map.width,H=s.map.height,scale=Math.min((900-20)/W,(650-20)/H);return {scale,x0:(900-W*scale)/2,y0:(650-H*scale)/2};}
function playSetup({sessions,command,commandStatus=200,search='',notices=[],initialSize,sessionDate}){
 const {Socket,sockets}=mockSockets();const queue=[...sessions],noticeQueue=[...notices];
 const fetch=async url=>{
  if(url==='/api/play/session'){const next=queue.length>1?queue.shift():queue[0];return {...json(next),...(sessionDate?{headers:new Headers({date:sessionDate})}:{})};}
  if(url==='/api/play/command')return json(command??{ok:true,code:'OK',message:'Готово.'},commandStatus);
  if(url==='/api/play/logout')return json({ok:true});
  if(url.startsWith('/api/play/notices'))return json(noticeQueue.length>0?noticeQueue.shift():{ok:true,cursor:0,notices:[]});
  if(url==='/api/snapshot')return new Promise(()=>{});
  return json(manifest);
 };
 const h=webHarness(source,{fetch,WebSocket:Socket,manifest,html,search,...(initialSize?{initialSize}:{})});
 return {h,sockets};
}
const all=(root,predicate)=>{const out=[];const walk=n=>{if(predicate(n))out.push(n);for(const c of n.children??[])walk(c);};walk(root);return out;};
const openHeroMenuItem=(h,tab='inventory')=>{h.elements.get('inventory-toggle').emit('click');h.elements.get('hero-menu-'+tab).emit('click');};
const sentCommands=h=>h.requests.filter(r=>r.url==='/api/play/command').map(r=>JSON.parse(r.body).command);
const talentCardOf=(h,id)=>all(h.elements.get('hero-talents'),n=>n.classList.contains('talent-card')&&n.dataset.talentId===id)[0];
const rowWith=(h,text)=>all(h.elements.get('play-panel'),n=>n.tagName==='BUTTON'&&n.classList.contains('play-row')&&n.textContent.includes(text))[0];
const signedIn=(playerId,extra={})=>({enabled:true,authenticated:true,discordId:'1',name:'Ира',playerId,csrfToken:'csrf-x',expiresAt:9e12,...extra});
test('a disabled play session leaves the observer page exactly as it was',async()=>{
 const {h,sockets}=playSetup({sessions:[{enabled:false,authenticated:false}]});await h.flush();sockets[0].open();sockets[0].frame(frame(1));await h.flush();
 assert.equal(h.elements.get('play-login').hidden,true);assert.equal(h.elements.get('play-panel').hidden,true);assert.equal(h.document.body.classList.contains('play-mode'),false);
 assert.equal(h.requests.filter(r=>r.method==='POST').length,0);
});
test('an enabled but signed-out session shows the Discord sign-in link only',async()=>{
 const {h,sockets}=playSetup({sessions:[{enabled:true,authenticated:false}]});await h.flush();sockets[0].open();sockets[0].frame(frame(1));await h.flush();
 assert.equal(h.elements.get('play-login').hidden,false);assert.equal(h.elements.get('play-panel').hidden,true);assert.equal(h.document.body.classList.contains('play-mode'),false);
});
test('a signed-in player without a hero sees the join action, joins with the CSRF header and learns the hero id from the next session',async()=>{
 const joined=signedIn('p_a');
 const {h,sockets}=playSetup({sessions:[signedIn(null),joined],command:{ok:true,code:'JOINED',message:'Вы в отряде.',data:{textPages:['Вы вступили в отряд.']}}});
 await h.flush();sockets[0].open();sockets[0].frame(frame(1));await h.flush();
 assert.equal(h.document.body.classList.contains('play-mode'),true);assert.equal(h.elements.get('play-user').textContent,'Ира');
 assert.equal(h.elements.get('inventory-toggle').hidden,true);
 const join=rowWith(h,'Вступить в отряд');assert.ok(join,'the join row is shown without a hero');
 join.emit('click');await h.flush();
 const post=h.requests.find(r=>r.url==='/api/play/command');assert.ok(post,'the join is sent');assert.equal(post.method,'POST');assert.equal(post.headers['X-CSRF-Token'],'csrf-x');assert.equal(JSON.parse(post.body).command.type,'join');
 assert.equal(h.requests.filter(r=>r.url==='/api/play/session').length,2,'the session is fetched again after the join');
 assert.match(h.elements.get('play-toast').textContent,/Вы вступили в отряд/);
 assert.match(h.elements.get('play-panel').textContent,/HP /,'the hero card appears once the session names the hero');
});
test('the hero card shows the signed-in hero; a left click selects a plain cell without Сведения, and a right-clicked cell offers a move that is sent as a move command',async()=>{
 const {h,sockets}=playSetup({sessions:[signedIn('p_a')]});await h.flush();sockets[0].open();const s=frame(1);sockets[0].frame(s);await h.flush();h.render(0);
 assert.match(h.elements.get('play-panel').textContent,/HP /);
 assert.equal(all(h.elements.get('play-panel'),n=>n.tagName==='BUTTON'&&n.classList.contains('play-name')&&n.textContent==='Ира').length,1,'the hero name is a button');
 const station=s.map.walkable.find(c=>Math.abs(c.x-20)+Math.abs(c.y-13)>4);
 clickAt(h,s,station);await h.flush();
 assert.equal(h.elements.get('inspection-panel').classList.contains('is-empty'),true,'a left click on a plain cell opens no inspector');assert.match(h.elements.get('announcement').textContent,/^Выбрано: /,'a left click selects the plain cell');
 rightClickAt(h,s,station);await h.flush();
 const bar=h.elements.get('quick-bar'),move=tilesIn(bar).find(n=>n.textContent.includes('Идти сюда'));assert.equal(bar.hidden,false,'the right click opens the cell menu');assert.ok(move,'the cell menu offers Идти сюда');
 move.emit('click');await h.flush();
 const post=h.requests.find(r=>r.url==='/api/play/command');assert.ok(post,'the move is sent');const body=JSON.parse(post.body);assert.equal(body.command.type,'move');assert.deepEqual(body.command.cell,station);
});
test('right-clicking the exact camp cell exposes dismantling even under a hero sprite, only for the owner',async()=>{
 const {h,sockets}=playSetup({sessions:[signedIn('p_a')]});await h.flush();sockets[0].open();
 const s=frame(1),cell={x:20,y:13},otherCell={x:21,y:13};
 const fort={id:'fort_own',ownerId:'p_a',mapId:s.map.id,cell,hp:975,maxHp:975,kind:'barricade',level:1,damage:null,rangeCells:null,intervalGameMs:null};
 s.forts=[fort,{...fort,id:'fort_other',ownerId:'p_b',cell:otherCell}];
 sockets[0].frame(s);await h.flush();h.render(0);
 const bar=h.elements.get('quick-bar'),dismantle=()=>tilesIn(bar).find(row=>row.textContent.includes('Разобрать укрепление'));
 rightClickAt(h,s,otherCell);await h.flush();assert.equal(dismantle(),undefined);
 rightClickAt(h,s,cell);await h.flush();
 assert.match(h.elements.get('announcement').textContent,/Ира/,'hero is picked above the fort');
 const row=dismantle();assert.ok(row);
 assert.match(row.textContent,/Возврат 50%/);
 row.emit('click');await h.flush();
 const post=h.requests.find(r=>r.url==='/api/play/command');
 assert.deepEqual(JSON.parse(post.body).command,{type:'dismantle-fort',cell,fortId:fort.id});
 const routing={...s,seq:2,players:[{...s.players[0],task:{id:'task_dismantle',kind:'move',targetCell:cell,targetId:fort.id,startedGameMs:0,dueGameMs:1000,progress:0}}]};
 sockets[0].frame(routing);await h.flush();h.render(0);
 rightClickAt(h,routing,cell);await h.flush();assert.equal(dismantle()?.getAttribute('aria-disabled'),'true');
 const battle={...s,seq:3,run:{...s.run,phase:'hero-defense',phaseId:'battle',phaseRemainingGameMs:null},map:{...s.map,kind:'outpost'}};
 sockets[0].frame(battle);await h.flush();h.render(0);
 rightClickAt(h,battle,cell);await h.flush();assert.equal(dismantle(),undefined);
});

test('the market keeps the chosen quantity across frames and submits it for either trade',async()=>{
 const {h,sockets}=playSetup({sessions:[signedIn('p_a')]});await h.flush();sockets[0].open();sockets[0].frame(frame(1));await h.flush();
 rowWith(h,'Рынок').emit('click');
 const box=all(h.elements.get('play-panel'),n=>n.classList.contains('play-market'))[0];
 const field=all(box,n=>n.tagName==='INPUT')[0];
 const [buy,sell]=all(box,n=>n.tagName==='BUTTON');
 const setCount=value=>{field.value=value;field.emit('input');};
 const orders=()=>h.requests.filter(r=>r.url==='/api/play/command').map(r=>JSON.parse(r.body).command);
 assert.equal(box.hidden,false);assert.equal(field.value,'1');assert.equal(h.document.activeElement,field);
 setCount('0');assert.equal(buy.disabled,true);assert.equal(sell.disabled,true);
 setCount('5');assert.equal(buy.disabled,false);assert.equal(sell.disabled,true);
 setCount('41');assert.equal(buy.disabled,true);
 setCount('2');sockets[0].frame(frame(2));await h.flush();
 assert.equal(field.value,'2');assert.match(buy.textContent,/8/);
 buy.emit('click');await h.flush();
 setCount('3');assert.match(sell.textContent,/9/);sell.emit('click');await h.flush();
 assert.deepEqual(orders(),[{type:'buy',resource:'ore',quantity:2},{type:'sell',resource:'ore',quantity:3}]);
});
test('the hero shop groups equipment and buys the highest affordable unlocked weapon of either kind',async()=>{
 const {h,sockets}=playSetup({sessions:[signedIn('p_a')]});
 const orders=()=>h.requests.filter(r=>r.url==='/api/play/command').map(r=>JSON.parse(r.body).command);
 const stock={shooting:20,endurance:10,coins:3150,ore:56};
 await h.flush();sockets[0].open();sockets[0].frame(frame(1,stock));await h.flush();
 rowWith(h,'Магазин').emit('click');
 const ranged=rowWith(h,'Дальнобойное'),melee=rowWith(h,'Рукопашное'),other=rowWith(h,'Остальное');
 const rangedBuy=ranged.parentElement.children[1],meleeBuy=melee.parentElement.children[1];
 assert.equal(ranged.getAttribute('aria-expanded'),'false');
 assert.equal(melee.getAttribute('aria-expanded'),'false');
 assert.equal(rowWith(h,'Рельсотрон'),undefined);
 assert.equal(rowWith(h,'Алебарда'),undefined);
 assert.match(rangedBuy.textContent,/Купить: Ручной пулемёт.*2520.*56/);
 assert.match(meleeBuy.textContent,/Купить: Топорик.*1295.*28/);
 const priceParts=row=>all(row,n=>n.classList.contains('play-price-part'));
 for(const [row,expected] of [[rangedBuy,['монеты 2520','руда 56']],[meleeBuy,['монеты 1295','руда 28']]]){
  const parts=priceParts(row);
  assert.deepEqual(parts.map(part=>part.textContent),expected);
  assert.ok(parts.every(part=>!part.classList.contains('is-short')));
 }
 ranged.emit('click');
 assert.equal(ranged.getAttribute('aria-expanded'),'true');
 assert.ok(rowWith(h,'Рельсотрон'));
 assert.equal(rowWith(h,'Алебарда'),undefined);
 melee.emit('click');
 assert.ok(rowWith(h,'Алебарда'));
 ranged.emit('click');
 assert.equal(rowWith(h,'Рельсотрон'),undefined);
 other.emit('click');
 assert.ok(rowWith(h,'Броня'));assert.ok(rowWith(h,'Аптечка'));
 assert.deepEqual(orders(),[],'expanding sections never buys an item');
 rangedBuy.emit('click');await h.flush();
 meleeBuy.emit('click');await h.flush();
 assert.deepEqual(orders(),[{type:'buy',catalogId:'light-machinegun'},{type:'buy',catalogId:'hatchet'}]);
 sockets[0].frame(frame(2,{...stock,ore:7}));await h.flush();
 assert.match(rangedBuy.textContent,/Купить: Пистолет/);
 assert.match(meleeBuy.textContent,/Купить: Нож/);
 assert.equal(melee.getAttribute('aria-expanded'),'true','snapshots preserve the open section');
 sockets[0].frame(frame(3,{...stock,stored:config.gear.maxOwnedItems}));await h.flush();
 assert.equal(rangedBuy.getAttribute('aria-disabled'),'true');
 assert.equal(meleeBuy.getAttribute('aria-disabled'),'true');
 assert.deepEqual(priceParts(rangedBuy),[]);
 assert.deepEqual(priceParts(meleeBuy),[]);
 assert.match(rangedBuy.textContent,/Нет доступного оружия/);
 assert.equal(rowWith(h,'Аптечка').getAttribute('aria-disabled'),null);
 rangedBuy.emit('click');await h.flush();
 assert.equal(orders().length,2);
});
test('weapon prices show each resource and update independently while the shop stays open',async()=>{
 const {h,sockets}=playSetup({sessions:[signedIn('p_a')]});
 await h.flush();sockets[0].open();sockets[0].frame(frame(1,{shooting:3,coins:700,ore:13}));await h.flush();
 rowWith(h,'Магазин').emit('click');
 rowWith(h,'Дальнобойное').emit('click');
 const shotgun=rowWith(h,'Дробовик');
 const parts=()=>all(shotgun,n=>n.classList.contains('play-price-part')).map(n=>[n.textContent,n.classList.contains('is-short')]);
 assert.deepEqual(parts(),[['монеты 700',false],['руда 14',true]]);
 assert.doesNotMatch(shotgun.textContent,/не хватает ресурсов/);
 assert.equal(shotgun.getAttribute('aria-disabled'),'true');
 shotgun.emit('click');
 assert.equal(h.requests.some(r=>r.url==='/api/play/command'),false);
 const locked=rowWith(h,'Крупнокалиберная винтовка');
 assert.match(locked.textContent,/монеты.*руда.*стрельба/);
 sockets[0].frame(frame(2,{shooting:3,coins:699,ore:14}));await h.flush();
 assert.equal(rowWith(h,'Дробовик'),shotgun);
 assert.deepEqual(parts(),[['монеты 700',true],['руда 14',false]]);
 sockets[0].frame(frame(3,{shooting:3,coins:700,ore:14}));await h.flush();
 assert.deepEqual(parts(),[['монеты 700',false],['руда 14',false]]);
 assert.equal(shotgun.getAttribute('aria-disabled'),null);
});
test('the inventory heals, equips the exact duplicate by ID, and updates from the next frame',async()=>{
 const {h,sockets}=playSetup({sessions:[signedIn('p_a')]});
 const get=id=>h.elements.get(id);
 const item=(id,catalogId,name,category,condition,equipped=false)=>({
  id,catalogId,name,category,condition,equipped,ownerId:'p_a',ownerName:'Ира',usable:true,starter:false,
 });
 const snapshot=frame(1,{armed:true,shooting:10}),hero=snapshot.players[0];
 const stick=snapshot.catalogs.weapons.find(weapon=>weapon.kind==='stick');
 hero.hp=20;
 hero.resources.medkits=3;
 hero.inventory.push(
  item('stick-a','stick','Стартовая палка','weapon',100),
  item('saber-a','saber','Сабля','weapon',63),
  item('saber-b','saber','Сабля','weapon',95),
  item('armor-a','armor','Броня','armor',82,true),
 );
 await h.flush();sockets[0].open();sockets[0].frame(snapshot);await h.flush();
 const toggle=get('inventory-toggle'),panel=get('hero-inventory'),list=get('inventory-weapons');
 panel.append(list,get('inventory-close'));
 assert.equal(toggle.hidden,false);assert.equal(panel.hidden,true);
 openHeroMenuItem(h);
 assert.equal(panel.hidden,false);assert.equal(toggle.getAttribute('aria-expanded'),'true');
 assert.equal(h.document.activeElement,get('inventory-close'));
 assert.equal(get('inventory-medkit-count').textContent,'3');
 assert.equal(get('inventory-armor-state').textContent,'Надета · 82%');
 assert.match(list.children[0].textContent,/Экипировано/);
 assert.match(list.children[0].textContent,/Базовый урон 12 · раз в 1 с/);
 const stickRow=list.children.find(row=>row.dataset.itemId==='stick-a');
 assert.match(stickRow.textContent,/Базовый урон 10 · раз в 0,95 с/);
 stick.damage=0.001;stick.intervalGameMs=1251;
 sockets[0].frame({...snapshot,seq:2,serverWallMs:snapshot.serverWallMs+200});await h.flush();
 assert.match(stickRow.textContent,/Базовый урон 0,001 · раз в 1,251 с/);
 const send=()=>h.requests.filter(r=>r.url==='/api/play/command').map(r=>JSON.parse(r.body).command);
 get('inventory-medkit').emit('click');await h.flush();
 get('inventory-medkit').emit('click',{shiftKey:true});await h.flush();
 const button=list.children.find(row=>row.dataset.itemId==='saber-b');
 assert.ok(button);button.focus();button.emit('click');await h.flush();
 assert.deepEqual(send(),[
  {type:'self-heal-order'},
  {type:'self-heal-order',queued:true},
  {type:'equip',selector:'saber-b'},
 ]);
 const next=structuredClone(snapshot);
 next.seq+=2;next.serverWallMs+=400;
 const updated=next.players[0];
 updated.resources.medkits=2;
 updated.inventory.find(i=>i.id==='fixture_pistol').equipped=false;
 updated.weapon=updated.inventory.find(i=>i.id==='saber-b');
 updated.weapon.equipped=true;
 sockets[0].frame(next);await h.flush();
 assert.equal(get('inventory-medkit-count').textContent,'2');
 assert.equal(list.children[0],button);
 assert.equal(button.getAttribute('aria-disabled'),'true');
 assert.equal(h.document.activeElement,button);
 h.key('Escape');
 assert.equal(panel.hidden,true);assert.equal(toggle.getAttribute('aria-expanded'),'false');
 assert.equal(h.document.activeElement,toggle);
});

test('a map click on your own hero closes the inventory and opens its details',async()=>{
 const {h,sockets}=playSetup({sessions:[signedIn('p_a')]});
 const snapshot=frame(1);
 await h.flush();sockets[0].open();sockets[0].frame(snapshot);await h.flush();h.render(0);
 const toggle=h.elements.get('inventory-toggle'),panel=h.elements.get('hero-inventory');
 openHeroMenuItem(h);
 assert.equal(panel.hidden,false);
 const {scale,x0,y0}=mapGeometry(snapshot);
 const {x,y}=snapshot.players[0].anchor;
 const target={clientX:x0+(x+.5)*scale,clientY:y0+(y+.5)*scale,pointerId:1};
 h.canvas.emit('pointerdown',target);h.canvas.emit('pointerup',target);
 assert.equal(panel.hidden,true);assert.equal(toggle.getAttribute('aria-expanded'),'false');
 assert.equal(h.elements.get('inspection-panel').classList.contains('is-empty'),true,'own hero: no Сведения');
 assert.equal(all(h.elements.get('play-panel'),n=>n.classList.contains('play-hero'))[0].classList.contains('is-open'),true,'own hero: Подробнее opens');
});

test('the inventory forwards the server explanation for empty supplies and full health',async()=>{
 for(const [medkits,hp,code,message] of [
  [0,20,'ITEM_UNAVAILABLE','Нет аптечек.'],
  [2,100,'NO_TARGET','Здоровье уже полное.'],
 ]){
  const {h,sockets}=playSetup({sessions:[signedIn('p_a')],command:{ok:false,code,message}});
  const snapshot=frame(1);
  snapshot.players[0].resources.medkits=medkits;
  snapshot.players[0].hp=hp;
  await h.flush();sockets[0].open();sockets[0].frame(snapshot);await h.flush();
  openHeroMenuItem(h);
  assert.equal(h.elements.get('inventory-medkit-count').textContent,String(medkits));
  assert.equal(h.elements.get('inventory-armor-state').textContent,'Нет брони');
  assert.equal(h.elements.get('inventory-no-weapons').hidden,false);
  h.elements.get('inventory-medkit').emit('click');await h.flush();
  const post=h.requests.find(r=>r.url==='/api/play/command');
  assert.deepEqual(JSON.parse(post.body).command,{type:'self-heal-order'});
  assert.equal(h.elements.get('play-toast').textContent,message);
 }
});

test('both shop entrances offer purchases without the owned equipment section',async()=>{
 const {h,sockets}=playSetup({sessions:[signedIn('p_a')]});
 const snapshot=frame(1,{armed:true});
 snapshot.players[0].inventory.push({
  id:'fixture_bag_saber',ownerId:'p_a',ownerName:'Ира',catalogId:'saber',name:'Сабля',
  category:'weapon',condition:100,equipped:false,usable:true,starter:false,
 });
 await h.flush();sockets[0].open();sockets[0].frame(snapshot);await h.flush();
 const verifyShop=root=>{
  assert.match(root.textContent,/Дальнобойное/);
  assert.doesNotMatch(root.textContent,/Экипировка|Надеть: Сабля/);
 };
 rowWith(h,'Магазин').emit('click');
 verifyShop(h.elements.get('play-panel'));
 h.render(0);
 rightClickAt(h,snapshot,snapshot.map.stations.find(station=>station.kind==='shop').cell);await h.flush();
 const shop=all(h.elements.get('quick-bar'),el=>el.tagName==='BUTTON'&&el.textContent.includes('Открыть магазин'))[0];
 assert.ok(shop,'the shop station cell menu offers Открыть магазин');
 shop.emit('click');await h.flush();
 verifyShop(h.elements.get('play-panel'));
});
test('the hero menu opens with focus on Инвентарь, the arrow keys move and wrap, and Escape closes it to the toggle',async()=>{
 const {h,sockets}=playSetup({sessions:[signedIn('p_a')]});await h.flush();sockets[0].open();sockets[0].frame(frame(1));await h.flush();
 const toggle=h.elements.get('inventory-toggle'),menu=h.elements.get('hero-menu'),inventory=h.elements.get('hero-menu-inventory'),talents=h.elements.get('hero-menu-talents'),chronicle=h.elements.get('hero-menu-chronicle');
  toggle.emit('click');
 assert.equal(menu.hidden,false);assert.equal(toggle.getAttribute('aria-expanded'),'true');
 assert.equal(h.document.activeElement,inventory);
 inventory.emit('keydown',{key:'ArrowDown'});assert.equal(h.document.activeElement,talents);
 talents.emit('keydown',{key:'End'});assert.equal(h.document.activeElement,chronicle);
 chronicle.emit('keydown',{key:'ArrowDown'});assert.equal(h.document.activeElement,inventory,'the arrow keys wrap');
 inventory.emit('keydown',{key:'ArrowUp'});assert.equal(h.document.activeElement,chronicle);
 h.key('Escape');
 assert.equal(menu.hidden,true);assert.equal(h.elements.get('hero-inventory').hidden,true);
 assert.equal(toggle.getAttribute('aria-expanded'),'false');assert.equal(h.document.activeElement,toggle);
});

test('the menu item Таланты opens the window on the talents tab; ArrowRight shows Летопись; Escape closes the window to the toggle',async()=>{
 const {h,sockets}=playSetup({sessions:[signedIn('p_a')]});await h.flush();sockets[0].open();sockets[0].frame(frame(1));await h.flush();
 const toggle=h.elements.get('inventory-toggle'),win=h.elements.get('hero-inventory');
 openHeroMenuItem(h,'talents');
 assert.equal(win.hidden,false);assert.equal(h.elements.get('hero-menu').hidden,true);
 assert.equal(h.elements.get('hero-talents').hidden,false);assert.equal(h.elements.get('hero-panel-inventory').hidden,true);
 assert.equal(h.elements.get('hero-tab-talents').getAttribute('aria-selected'),'true');
 assert.equal(h.elements.get('hero-tab-talents').getAttribute('tabindex'),'0');
 assert.equal(h.elements.get('inventory-title').textContent,'Таланты');
 assert.equal(h.document.activeElement,h.elements.get('inventory-close'));
 h.elements.get('hero-tab-talents').emit('keydown',{key:'ArrowRight'});
 assert.equal(h.elements.get('hero-chronicle').hidden,false);assert.equal(h.elements.get('hero-talents').hidden,true);
 assert.equal(h.elements.get('hero-tab-chronicle').getAttribute('aria-selected'),'true');
 assert.equal(h.document.activeElement,h.elements.get('hero-tab-chronicle'));
 assert.equal(h.elements.get('inventory-title').textContent,'Летопись');
 h.key('Escape');
 assert.equal(win.hidden,true);assert.equal(toggle.getAttribute('aria-expanded'),'false');assert.equal(h.document.activeElement,toggle);
});

test('in Preparation an available talent sends take-talent, and a locked card shows exactly its refusal',async()=>{
 const {h,sockets}=playSetup({sessions:[signedIn('p_a')]});await h.flush();sockets[0].open();
 const snapshot=frame(1),hero=snapshot.players[0];snapshot.run.phase='preparation';
 const free=snapshot.catalogs.talents.find(t=>!t.kind&&t.enabled&&t.requires.length===0);
 assert.ok(free,'the catalog has a talent without requirements');
 const freeCard=hero.talents.cards.find(c=>c.id===free.id);freeCard.available=true;freeCard.reason=null;
 const locked=hero.talents.cards.find(c=>!c.taken&&!c.available&&c.reason);
 assert.ok(locked,'a card is locked with a reason');
 sockets[0].frame(snapshot);await h.flush();
 openHeroMenuItem(h,'talents');
 const take=all(talentCardOf(h,free.id),n=>n.tagName==='BUTTON')[0];
 assert.ok(take,'the available card has a take button');
 assert.match(take.textContent,/^Взять · \d+ ◆$/u);
 take.emit('click');await h.flush();
 assert.deepEqual(sentCommands(h),[{type:'take-talent',talent:free.id}]);
 const lockedCard=talentCardOf(h,locked.id);
 assert.equal(all(lockedCard,n=>n.tagName==='BUTTON').length,0);
 assert.equal(all(lockedCard,n=>n.classList.contains('talent-reason'))[0].textContent,locked.reason);
});

test('outside Preparation the talents tab only views: no take or respec buttons, and the phase line',async()=>{
 const {h,sockets}=playSetup({sessions:[signedIn('p_a')]});await h.flush();sockets[0].open();
 const snapshot=frame(1);snapshot.run.phase='td-build';
 sockets[0].frame(snapshot);await h.flush();
 openHeroMenuItem(h,'talents');
 const root=h.elements.get('hero-talents');
 const phaseLine=all(root,n=>n.classList.contains('talent-phase'))[0];
 assert.equal(phaseLine.hidden,false);
 assert.equal(phaseLine.textContent,'Таланты берут и пересобирают только в Подготовке.');
 assert.equal(all(root,n=>n.tagName==='BUTTON'&&n.textContent.startsWith('Взять')).length,0);
 assert.equal(all(root,n=>n.tagName==='BUTTON'&&n.textContent.includes('Пересобрать'))[0].hidden,true);
 assert.deepEqual(sentCommands(h),[]);
});

test('the respec needs two presses: the first arms the button and sends nothing, the second sends respec-talents',async()=>{
 const {h,sockets}=playSetup({sessions:[signedIn('p_a')]});await h.flush();sockets[0].open();
 const snapshot=frame(1),hero=snapshot.players[0];snapshot.run.phase='preparation';
 hero.talents.taken=[snapshot.catalogs.talents.find(t=>!t.kind&&t.enabled&&t.requires.length===0).id];hero.talents.respecCost=0;
 sockets[0].frame(snapshot);await h.flush();
 openHeroMenuItem(h,'talents');
 const respec=all(h.elements.get('hero-talents'),n=>n.tagName==='BUTTON'&&n.textContent.includes('Пересобрать'))[0];
 assert.equal(respec.textContent,'Пересобрать · бесплатно');
 respec.emit('click');await h.flush();
 assert.equal(respec.textContent,'Подтвердить · бесплатно');assert.deepEqual(sentCommands(h),[]);
 respec.emit('click');await h.flush();
 assert.deepEqual(sentCommands(h),[{type:'respec-talents'}]);
});

test('the title select sends set-title with the chosen name, and Без титула sends нет',async()=>{
 const {h,sockets}=playSetup({sessions:[signedIn('p_a')]});await h.flush();sockets[0].open();
 const snapshot=frame(1),hero=snapshot.players[0];
 hero.chronicle.titles=[{id:'rookie',name:'Новобранец'}];hero.title='Новобранец';
 sockets[0].frame(snapshot);await h.flush();
 openHeroMenuItem(h,'chronicle');
 const select=all(h.elements.get('hero-chronicle'),n=>n.tagName==='SELECT')[0];
 assert.ok(select);
 assert.equal(all(select,n=>n.tagName==='OPTION')[0].textContent,'Без титула');
 assert.equal(select.value,'Новобранец');
 select.value='Новобранец';select.emit('change');await h.flush();
 assert.deepEqual(sentCommands(h),[{type:'set-title',title:'Новобранец'}]);
 select.value='';select.emit('change');await h.flush();
 assert.deepEqual(sentCommands(h).at(-1),{type:'set-title',title:'нет'});
});

test('the point dot shows on the toggle, the menu item and the tab only while free points are left',async()=>{
 const {h,sockets}=playSetup({sessions:[signedIn('p_a')]});await h.flush();sockets[0].open();
 const snapshot=frame(1);snapshot.players[0].talents.points=2;
 sockets[0].frame(snapshot);await h.flush();
 const toggle=h.elements.get('inventory-toggle');
 for(const id of ['inventory-dot','hero-menu-dot','hero-tab-dot'])assert.equal(h.elements.get(id).hidden,false,id);
 assert.equal(toggle.getAttribute('aria-label'),'Окно героя: свободные ◆ 2');
 const spent=structuredClone(snapshot);spent.seq=2;spent.serverWallMs+=200;spent.players[0].talents.points=0;
 sockets[0].frame(spent);await h.flush();
 for(const id of ['inventory-dot','hero-menu-dot','hero-tab-dot'])assert.equal(h.elements.get(id).hidden,true,id);
 assert.equal(toggle.getAttribute('aria-label'),'Окно героя');
});

test('without a hero the toggle, the menu and the window stay hidden',async()=>{
 const {h,sockets}=playSetup({sessions:[{enabled:true,authenticated:false}]});await h.flush();sockets[0].open();sockets[0].frame(frame(1));await h.flush();
 assert.equal(h.elements.get('inventory-toggle').hidden,true);
 assert.equal(h.elements.get('hero-menu').hidden,true);
 assert.equal(h.elements.get('hero-inventory').hidden,true);
});

test('an unavailable action explains its reason in the toast and sends nothing',async()=>{
 const {h,sockets}=playSetup({sessions:[signedIn('p_a')]});await h.flush();sockets[0].open();sockets[0].frame(frame(1,{wounded:true}));await h.flush();
 const off=all(h.elements.get('play-panel'),n=>n.tagName==='BUTTON'&&n.classList.contains('play-row')&&n.classList.contains('is-off'))[0];
 assert.ok(off,'a wounded hero has at least one unavailable action');
 const reason=off.children[1].textContent;off.emit('click');
 const toast=h.elements.get('play-toast');assert.equal(toast.hidden,false);assert.equal(toast.classList.contains('is-warn'),true);assert.ok(toast.textContent.trim().length>0);
 if(reason)assert.equal(toast.textContent,reason);
 assert.equal(h.requests.filter(r=>r.url==='/api/play/command').length,0,'an unavailable row does not send a command');
});
test('a denied Discord login is named once and the flag is cleared from the address',async()=>{
 const {h}=playSetup({sessions:[{enabled:true,authenticated:false}],search:'?login=denied'});await h.flush();
 const toast=h.elements.get('play-toast');assert.equal(toast.hidden,false);assert.match(toast.textContent,/нет в списке/);
 assert.equal(h.historyCalls.length,1);assert.deepEqual(h.historyCalls[0],[null,'','/']);
});
test('an expired session answer ends play mode and shows the sign-in link again',async()=>{
 const {h,sockets}=playSetup({sessions:[signedIn('p_a')],commandStatus:401,command:{ok:false,code:'SESSION_EXPIRED',message:'Сессия истекла.'}});await h.flush();sockets[0].open();sockets[0].frame(frame(1));await h.flush();
 const inventoryButton=h.elements.get('inventory-toggle'),inventoryPanel=h.elements.get('hero-inventory');
 openHeroMenuItem(h);assert.equal(inventoryPanel.hidden,false);
 const input=all(h.elements.get('user-menu-play'),n=>n.tagName==='INPUT'&&n.type==='text')[0];assert.ok(input,'the text command input is in the More section');
 input.value='!статус';
 const send=all(h.elements.get('user-menu-play'),n=>n.tagName==='BUTTON'&&n.textContent==='Отправить')[0];assert.ok(send);send.emit('click');await h.flush();
 assert.equal(h.document.body.classList.contains('play-mode'),false);assert.equal(h.elements.get('play-login').hidden,false);assert.equal(h.elements.get('play-panel').hidden,true);
 assert.match(h.elements.get('play-toast').textContent,/Сессия завершилась. Войдите снова\./);
 assert.equal(inventoryButton.hidden,true);assert.equal(inventoryPanel.hidden,true);
 assert.equal(JSON.parse(h.requests.find(r=>r.url==='/api/play/command').body).text,'!статус');
});
test('the inventory closes on idle session expiry using the server clock',async()=>{
 const serverNow=Date.UTC(2025,0,1),expiresAt=serverNow+10_000;
 const {h,sockets}=playSetup({sessions:[signedIn('p_a',{expiresAt})],sessionDate:new Date(serverNow).toUTCString()});
 await h.flush();sockets[0].open();sockets[0].frame(frame(1));await h.flush();
 const inventoryButton=h.elements.get('inventory-toggle'),inventoryPanel=h.elements.get('hero-inventory');
 assert.equal(inventoryButton.hidden,false,'the local clock is ahead of the server clock');
 openHeroMenuItem(h);assert.equal(inventoryPanel.hidden,false);
 h.reconnect(); // Fires the scheduled session expiry, with no command or task transition.
 assert.equal(inventoryButton.hidden,true);assert.equal(inventoryPanel.hidden,true);
 assert.equal(h.elements.get('play-login').hidden,false);
});
test('command feedback keeps the result text and hides the item ID',async()=>{
 const {h,sockets}=playSetup({sessions:[signedIn('p_a')],command:{ok:true,code:'EQUIPPED',message:'Экипировано: Винтовка (ID `item_equipped_fixture`). В инвентарь: Пистолет (ID `item_previous_fixture`).'}});await h.flush();sockets[0].open();sockets[0].frame(frame(1));await h.flush();
 const input=all(h.elements.get('user-menu-play'),n=>n.tagName==='INPUT'&&n.type==='text')[0];input.value='!отмена';
 const send=all(h.elements.get('user-menu-play'),n=>n.tagName==='BUTTON'&&n.textContent==='Отправить')[0];send.emit('click');await h.flush();
 const toast=h.elements.get('play-toast');assert.equal(toast.textContent,'Экипировано: Винтовка. В инвентарь: Пистолет.');
 const close=toast.children.find(n=>n.tagName==='BUTTON');assert.ok(close);assert.equal(close.getAttribute('aria-label'),'Скрыть сообщение');
 close.emit('click');assert.equal(toast.hidden,true);
});
test('a finished task asks for notices after the cursor and shows them in the toast; the footer names the sign-in',async()=>{
 const {h,sockets}=playSetup({sessions:[signedIn('p_a')],notices:[{ok:true,cursor:3,notices:[]},{ok:true,cursor:4,notices:[{id:4,taskId:'x',message:'Куплено: Винтовка (ID `item_8cee4bd0-cad6-496e-8cf2-3811b929dab8`) за 10 монет. Экипировано сразу.'}]}]});await h.flush();
 assert.equal(h.elements.get('footer-mode').textContent,'Играть можно здесь после входа через Discord или в личных сообщениях боту','the footer switches when play is enabled');
 sockets[0].open();const busy=frame(1);busy.players[0].task={id:'x',kind:'mine',targetCell:null,targetId:null,startedGameMs:0,dueGameMs:null,progress:0.5};sockets[0].frame(busy);await h.flush();
 assert.equal(h.requests.filter(r=>r.url.startsWith('/api/play/notices')).length,1,'the first answer primes the cursor, nothing is polled while the task runs');
 assert.equal(h.requests.filter(r=>r.url.startsWith('/api/play/notices'))[0].url,'/api/play/notices','priming asks without a cursor');
 sockets[0].frame(frame(2));await h.flush();
 const polls=h.requests.filter(r=>r.url.startsWith('/api/play/notices'));
 assert.equal(polls.length,2);assert.equal(polls[1].url,'/api/play/notices?after=3');assert.equal(polls[1].method,'GET');
 assert.equal(h.elements.get('play-toast').textContent,'Куплено: Винтовка за 10 монет. Экипировано сразу.');assert.equal(h.elements.get('play-toast').hidden,false);
});
test('double-click on a map cell sends the signed-in hero there; without a session it sends nothing',async()=>{
 const {h,sockets}=playSetup({sessions:[signedIn('p_a')]});await h.flush();sockets[0].open();const s=frame(1);sockets[0].frame(s);await h.flush();h.render(0);
 const {scale,x0,y0}=mapGeometry(s);
 h.canvas.emit('dblclick',{clientX:x0+20.5*scale,clientY:y0+13.5*scale});await h.flush();
 const post=h.requests.find(r=>r.url==='/api/play/command');assert.ok(post,'the double-click sends a command');assert.equal(post.method,'POST');
 assert.deepEqual(JSON.parse(post.body).command,{type:'move',cell:{x:20,y:13}});
});
test('a double-click without a signed-in session sends nothing',async()=>{
 const {h,sockets}=playSetup({sessions:[{enabled:true,authenticated:false}]});await h.flush();sockets[0].open();const s=frame(1);sockets[0].frame(s);await h.flush();h.render(0);
 const {scale,x0,y0}=mapGeometry(s);
 h.canvas.emit('dblclick',{clientX:x0+20.5*scale,clientY:y0+13.5*scale});await h.flush();
 assert.equal(h.requests.filter(r=>r.method==='POST').length,0);
});
test('mass mode: the panel entry opens the box, clicks mark cells, a Shift click fills to the anchor, and the build sends one command with the cells',async()=>{
 const {h,sockets}=playSetup({sessions:[signedIn('p_a')]});await h.flush();sockets[0].open();const s=tdBuild(frame(1));sockets[0].frame(s);await h.flush();h.render(0);
 const {scale,x0,y0}=mapGeometry(s);
 const click=(c,shiftKey=false)=>{const at={clientX:x0+(c.x+.5)*scale,clientY:y0+(c.y+.5)*scale,pointerId:1,shiftKey};h.canvas.emit('pointerdown',at);h.canvas.emit('pointerup',at);};
 const massBox=()=>all(h.elements.get('play-panel'),n=>n.classList.contains('play-mass'))[0];
 rowWith(h,'Массовая постройка').emit('click');await h.flush();
 assert.equal(massBox().hidden,false,'the mass box opens');
 // Mass mode picks the first available kind; the test takes two neighbouring cells that kind accepts.
 const {massKinds,massCellOk}=await moduleAt('web/play-actions.ts');
 const me=s.players.find(p=>p.id==='p_a'),kinds=massKinds(s,me),kind=kinds.find(k=>k.available)??kinds[0];
 assert.ok(kind,'a build kind is offered');
 const pool=kind.type==='build-tower'?s.map.buildable:s.map.walkable,ok=c=>massCellOk(s,kind.type,c);
 const a=pool.find(c=>ok(c)&&ok({x:c.x+1,y:c.y})),b=a&&{x:a.x+1,y:a.y};
 assert.ok(a&&b,'the fixture has two neighbouring cells for the kind');
 click(a);click(b,true);
 const summary=all(massBox(),n=>n.tagName==='P'&&n.textContent.startsWith('Выбрано: '))[0];
 assert.ok(summary,'the summary line is shown');assert.match(summary.textContent,/^Выбрано: [2-9]/u,'the summary counts the marked cells');
 const build=all(massBox(),n=>n.tagName==='BUTTON'&&n.textContent.startsWith('Построить'))[0];
 assert.ok(build);
 build.emit('click');await h.flush();
 const post=h.requests.find(r=>r.url==='/api/play/command');assert.ok(post,'the mass build is sent');
 const {command}=JSON.parse(post.body);
 assert.ok(command.type==='build-tower'||command.type==='build-fort');
 assert.ok(command.cells.length>=2);assert.deepEqual(command.cell,command.cells[0],'the first cell of the order is the command cell');
 assert.ok(command.cells.some(c=>c.x===a.x&&c.y===a.y)&&command.cells.some(c=>c.x===b.x&&c.y===b.y),'both marked cells are in the order');
 assert.equal(massBox().hidden,true,'a successful build leaves mass mode');
});
test('mass mode from the cell menu draws its rows and box in the hero panel, and the build sends one command with the marked cells',async()=>{
 const {h,sockets}=playSetup({sessions:[signedIn('p_a')]});await h.flush();sockets[0].open();const s=frame(1);sockets[0].frame(s);await h.flush();h.render(0);
 const {scale,x0,y0}=mapGeometry(s);
 const click=(c,shiftKey=false)=>{const at={clientX:x0+(c.x+.5)*scale,clientY:y0+(c.y+.5)*scale,pointerId:1,shiftKey};h.canvas.emit('pointerdown',at);h.canvas.emit('pointerup',at);};
 const panel=()=>h.elements.get('play-panel'),bar=h.elements.get('quick-bar');
 const massIn=root=>all(root,n=>n.classList.contains('play-mass'))[0];
 const rowIn=(root,text)=>all(root,n=>n.tagName==='BUTTON'&&n.classList.contains('play-row')&&n.textContent.includes(text))[0];
 const {massKinds,massCellOk}=await moduleAt('web/play-actions.ts');
 const me=s.players.find(p=>p.id==='p_a'),kinds=massKinds(s,me),kind=kinds.find(k=>k.available)??kinds[0];
 assert.ok(kind,'a build kind is offered');
 const pool=kind.type==='build-tower'?s.map.buildable:s.map.walkable,ok=c=>massCellOk(s,kind.type,c);
 const a=pool.find(c=>ok(c)&&ok({x:c.x+1,y:c.y})),b=a&&{x:a.x+1,y:a.y};
 assert.ok(a&&b,'the fixture has two neighbouring cells for the kind');
 rightClickAt(h,s,a);await h.flush();
 const open=rowIn(bar,'Массовая постройка');assert.ok(open,'the cell menu offers the mass build');
 open.emit('click');await h.flush();
 assert.equal(bar.hidden,true,'choosing the mass build closes the cell menu');
 assert.ok(rowIn(panel(),kind.name),'the kind rows are drawn in the hero panel');
 assert.equal(massIn(panel()).hidden,false,'the mass box is shown in the hero panel');
 assert.equal(massIn(h.elements.get('play-actions')),undefined,'no mass box is drawn in the selection actions');
 click(b);await h.flush();
 const summary=all(massIn(panel()),n=>n.tagName==='P'&&n.textContent.startsWith('Выбрано: '))[0];
 assert.match(summary.textContent,/^Выбрано: [2-9]/u,'the two marked cells are counted');
 const build=all(massIn(panel()),n=>n.tagName==='BUTTON'&&n.textContent.startsWith('Построить'))[0];
 assert.ok(build,'the build button is in the hero panel mass box');
 build.emit('click');await h.flush();
 const post=h.requests.find(r=>r.url==='/api/play/command');assert.ok(post,'the mass build is sent');
 const {command}=JSON.parse(post.body);assert.ok(command.cells.length>=2,'the order carries the marked cells');
 assert.equal(massIn(panel()).hidden,true,'a successful build leaves mass mode');
});
test('Shift+click on a cell menu row queues the command; a plain click sends it at once',async()=>{
 const {h,sockets}=playSetup({sessions:[signedIn('p_a')]});await h.flush();sockets[0].open();const s=frame(1);sockets[0].frame(s);await h.flush();h.render(0);
 const rowIn=(root,text)=>all(root,n=>n.tagName==='BUTTON'&&n.classList.contains('play-row')&&n.textContent.includes(text))[0];
 const orders=()=>h.requests.filter(r=>r.url==='/api/play/command').map(r=>JSON.parse(r.body).command);
 const cell=s.map.walkable.find(c=>Math.abs(c.x-20)+Math.abs(c.y-13)>4);assert.ok(cell,'the fixture has a walkable cell away from the hero');
 rightClickAt(h,s,cell);await h.flush();
 rowIn(h.elements.get('quick-bar'),'Идти сюда').emit('click');await h.flush();
 assert.equal(orders().length,1);assert.equal(orders()[0].type,'move');assert.equal('queued' in orders()[0],false,'a plain click is not queued');
 rightClickAt(h,s,cell);await h.flush();
 rowIn(h.elements.get('quick-bar'),'Идти сюда').emit('click',{shiftKey:true});await h.flush();
 assert.equal(orders().length,2);assert.deepEqual(orders()[1],{type:'move',cell,queued:true},'a Shift click queues the move');
});
test('the cell menu has no queue sub-buttons: Shift+click on its move row queues the command once; unavailable and immediate panel rows have none',async()=>{
 const {h,sockets}=playSetup({sessions:[signedIn('p_a')]});await h.flush();sockets[0].open();const s=frame(1);sockets[0].frame(s);await h.flush();h.render(0);
 const rowIn=(root,text)=>all(root,n=>n.tagName==='BUTTON'&&n.classList.contains('play-row')&&n.textContent.includes(text))[0];
 const subOf=row=>row.parentElement.children.find(n=>n.tagName==='BUTTON'&&n.classList.contains('play-queue'));
 const orders=()=>h.requests.filter(r=>r.url==='/api/play/command').map(r=>JSON.parse(r.body).command);
 const cell=s.map.walkable.find(c=>Math.abs(c.x-20)+Math.abs(c.y-13)>4);assert.ok(cell,'the fixture has a walkable cell away from the hero');
 rightClickAt(h,s,cell);await h.flush();
 const move=rowIn(h.elements.get('quick-bar'),'Идти сюда');assert.ok(move,'the move row is offered in the cell menu');
 assert.equal(subOf(move),undefined,'the quick bar rows have no queue sub-button');
 move.emit('click',{shiftKey:true});await h.flush();
 assert.equal(orders().length,1,'Shift+click sends exactly one command');assert.deepEqual(orders()[0],{type:'move',cell,queued:true},'the command is queued');
 const panel=h.elements.get('play-panel');
 for(const row of all(panel,n=>n.tagName==='BUTTON'&&n.classList.contains('play-row')&&(n.classList.contains('is-off')||n.textContent.includes('Отменить задачу')||n.textContent.includes('Вступить')))){const none=subOf(row);assert.ok(!none||none.hidden===true,'an unavailable or immediate row has no visible sub-button');}
});
test('Shift+click picks two towers for one pack, and the pack button sends them as one upgrade order',async()=>{
 const {h,sockets}=playSetup({sessions:[signedIn('p_a')]});await h.flush();sockets[0].open();const s=frame(1);
 const [a,b]=s.map.walkable.filter(c=>Math.abs(c.x-20)+Math.abs(c.y-13)>4).slice(0,2),kind=s.catalogs.towers[0].kind;
 const tower=(id,cell)=>({id,ownerId:'p_a',kind,cell,level:1,range:3,damage:1,intervalGameMs:1000,constructionRemainingGameMs:null,upgradeRemainingGameMs:null,effects:[],nextUpgrade:null});
 // A TD turn: the hero may upgrade in td-build, and the two towers stand on walkable cells away from the hero.
 s.run.phase='td-build';s.map.kind='td';s.towers=[tower('tower_a',a),tower('tower_b',b)];
 s.players[0].actions=s.players[0].actions.map(act=>act.commandType==='upgrade-tower'?{...act,phases:['td-build','td-assault'],available:true,unavailableCode:null}:act);
 sockets[0].frame(s);await h.flush();h.render(0);
 const {scale,x0,y0}=mapGeometry(s);
 const click=(c,shiftKey=false)=>{const at={clientX:x0+(c.x+.5)*scale,clientY:y0+(c.y+.5)*scale,pointerId:1,shiftKey};h.canvas.emit('pointerdown',at);h.canvas.emit('pointerup',at);};
 const rowIn=(root,text)=>all(root,n=>n.tagName==='BUTTON'&&n.classList.contains('play-row')&&n.textContent.includes(text))[0];
 const orders=()=>h.requests.filter(r=>r.url==='/api/play/command').map(r=>JSON.parse(r.body).command);
 click(a);await h.flush();
 assert.equal(h.requests.filter(r=>r.url==='/api/play/command').length,0,'a tower click sends nothing');
 click(b,true);await h.flush();
 const pack=rowIn(h.elements.get('play-actions'),'Улучшить выбранные (2)');
 assert.ok(pack,'the pack row counts the two towers');
 pack.emit('click');await h.flush();
 assert.equal(orders().length,1);
 const sent=orders()[0];assert.equal(sent.type,'upgrade-tower');assert.equal(sent.cells.length,2,'both towers go in one order');
 assert.deepEqual(sent.cells.map(c=>c.x+','+c.y).sort(),[a,b].map(c=>c.x+','+c.y).sort());
 assert.deepEqual(sent.cell,sent.cells[0],'the first cell of the order is the command cell');
});
// Layout B: the quick bar beside a buildable cell, hotkeys 1-9, the hero details toggle and the tower ghost on hover.
const clickAt=(h,s,c,shiftKey=false)=>{const {scale,x0,y0}=mapGeometry(s);const at={clientX:x0+(c.x+.5)*scale,clientY:y0+(c.y+.5)*scale,pointerId:1,shiftKey};h.canvas.emit('pointerdown',at);h.canvas.emit('pointerup',at);};
const rightClickAt=(h,s,c)=>{const {scale,x0,y0}=mapGeometry(s);h.canvas.emit('contextmenu',{clientX:x0+(c.x+.5)*scale,clientY:y0+(c.y+.5)*scale,preventDefault(){}});};
const tilesIn=root=>all(root,n=>n.tagName==='BUTTON'&&n.classList.contains('play-row'));
// The cell menu lists Построить башню as a row; its tower tiles are in that submenu.
const openTowerTiles=async h=>{const row=tilesIn(h.elements.get('quick-bar')).find(t=>t.textContent.includes('Построить башню'));assert.ok(row,'the cell menu offers Построить башню');row.emit('click');await h.flush();};
// A TD build turn on the fixture camp: the tower build is allowed and six walkable cells away from the hero are buildable.
const tdBuild=s=>{s.run.phase='td-build';s.map.kind='td';s.players[0].actions=s.players[0].actions.map(a=>a.commandType==='build-tower'?{...a,phases:['td-build','td-assault'],available:true,unavailableCode:null}:a);s.map.buildable=s.map.walkable.filter(c=>Math.abs(c.x-20)+Math.abs(c.y-13)>4).slice(0,6);return s;};

test('both attack buttons send the exact selected monster ID, including a right click on a stacked sprite',async()=>{
 const {h,sockets}=playSetup({sessions:[signedIn('p_a')]});await h.flush();sockets[0].open();
 const s=frame(1,{armed:true}),cell={x:24,y:14};
 s.run.phase='hero-defense';s.map.kind='outpost';
 const enemy={kind:'runner',position:{x:cell.x+.5,y:cell.y+.5},hp:10,maxHp:10,routeId:null,damage:1,speedCellsPerGameSecond:1,attackIntervalGameMs:1000,attackRangeCells:1,resistances:[],routeProgress:null,targetId:null,effects:[]};
 s.enemies=[{...enemy,id:'enemy_a'},{...enemy,id:'enemy_b'}];
 sockets[0].frame(s);await h.flush();h.render(0);
 const bar=h.elements.get('quick-bar'),actions=h.elements.get('play-actions');
 const attack=root=>tilesIn(root).find(button=>button.children[0]?.textContent==='Атаковать');
 clickAt(h,s,{...cell,y:cell.y-.22});await h.flush();
 assert.equal(bar.hidden,true);
 assert.ok(attack(actions));
 attack(actions).emit('click');await h.flush();
 rightClickAt(h,s,{...cell,y:cell.y+.22});await h.flush();
 assert.equal(bar.hidden,false);
 assert.ok(attack(bar));
 attack(bar).emit('click');await h.flush();
 assert.equal(bar.hidden,true);
 const orders=h.requests.filter(r=>r.url==='/api/play/command').map(r=>JSON.parse(r.body).command);
 assert.deepEqual(orders,[{type:'attack-enemy',enemyId:'enemy_a'},{type:'attack-enemy',enemyId:'enemy_b'}]);

 sockets[0].frame({...s,seq:2,enemies:[s.enemies[0]]});await h.flush();h.render(200);
 assert.equal(attack(actions),undefined);

 const unarmed=frame(3);
 sockets[0].frame({...s,seq:3,players:unarmed.players,enemies:[s.enemies[0]]});await h.flush();h.render(400);
 rightClickAt(h,s,cell);await h.flush();
 assert.equal(attack(bar)?.getAttribute('aria-disabled'),'true');
 assert.equal(attack(actions)?.getAttribute('aria-disabled'),'true');
});

test('a buildable cell offers Построить башню, whose tower tiles send the build-tower command',async()=>{
 const {h,sockets}=playSetup({sessions:[signedIn('p_a')]});await h.flush();sockets[0].open();const s=tdBuild(frame(1));sockets[0].frame(s);await h.flush();h.render(0);
 const {towerChoices,mePlayer}=await moduleAt('web/play-actions.ts');const me=mePlayer(s,'p_a');
 const cell=s.map.buildable[0],choice=towerChoices(s,me,cell).find(a=>a.available);assert.ok(choice,'the hero can afford one tower');
 const orders=()=>h.requests.filter(r=>r.url==='/api/play/command').map(r=>JSON.parse(r.body).command);
 clickAt(h,s,cell);await h.flush();
 const bar=h.elements.get('quick-bar');assert.equal(bar.hidden,true,'a left click only selects: no quick bar');rightClickAt(h,s,cell);await h.flush();assert.equal(bar.hidden,false,'a right click opens the quick bar beside the selected cell');
 await openTowerTiles(h);const tile=tilesIn(bar).find(t=>t.textContent.includes(choice.label));assert.ok(tile,'the affordable tower is a quick tile');assert.equal(tile.classList.contains('is-tile'),true);
 tile.emit('click');await h.flush();
 assert.equal(orders().length,1,'a tile sends exactly one command');
 assert.deepEqual(orders()[0],{type:'build-tower',kind:choice.command.kind,cell});
 h.elements.get('close-inspector').emit('click');await h.flush();assert.equal(bar.hidden,true,'clearing the selection hides the quick bar');
});
test('a tower the hero cannot afford is muted in the quick bar and a click sends nothing',async()=>{
 const {h,sockets}=playSetup({sessions:[signedIn('p_a')]});await h.flush();sockets[0].open();const s=tdBuild(frame(1,{coins:0,ore:0}));sockets[0].frame(s);await h.flush();h.render(0);
 clickAt(h,s,s.map.buildable[0]);rightClickAt(h,s,s.map.buildable[0]);await h.flush();await openTowerTiles(h);
 const tile=tilesIn(h.elements.get('quick-bar')).find(t=>t.classList.contains('is-tile'));assert.ok(tile,'the quick bar lists the tower choices');
 assert.equal(tile.getAttribute('aria-disabled'),'true');assert.equal(tile.classList.contains('is-off'),true);
 tile.emit('click');await h.flush();
 assert.equal(h.requests.filter(r=>r.url==='/api/play/command').length,0,'an unaffordable tile sends nothing');
 assert.ok(tile.children[1].textContent&&tile.title.includes(tile.children[1].textContent),'the muted tile title carries its reason');
 const rich=tdBuild(frame(2));sockets[0].frame(rich);await h.flush();h.render(0);rightClickAt(h,rich,rich.map.buildable[0]);await h.flush();await openTowerTiles(h);
 const open=tilesIn(h.elements.get('quick-bar')).find(t=>t.classList.contains('is-tile')&&!t.classList.contains('is-off'));assert.ok(open,'an affordable tile is listed');assert.ok(open.title.includes(open.children[0].textContent),'an available tile title carries its label');
});
test('a buildable cell lists Построить башню; its submenu starts with ‹ Назад, and Назад returns the menu rows without tiles',async()=>{
 const {h,sockets}=playSetup({sessions:[signedIn('p_a')]});await h.flush();sockets[0].open();const s=tdBuild(frame(1));sockets[0].frame(s);await h.flush();h.render(0);
 const bar=h.elements.get('quick-bar'),isTile=t=>t.classList.contains('is-tile');
 rightClickAt(h,s,s.map.buildable[0]);await h.flush();
 assert.equal(bar.hidden,false,'the right click opens the cell menu');
 assert.equal(tilesIn(bar).some(isTile),false,'the menu lists no tiles before the submenu opens');
 const build=tilesIn(bar).find(t=>t.textContent.includes('Построить башню'));assert.ok(build,'the menu offers Построить башню');
 build.emit('click');await h.flush();
 assert.equal(bar.hidden,false,'the submenu keeps the quick bar open');
 assert.equal(tilesIn(bar)[0].textContent.includes('‹ Назад'),true,'the submenu starts with ‹ Назад');
 assert.ok(tilesIn(bar).some(isTile),'the submenu lists the tower tiles');
 tilesIn(bar).find(t=>t.textContent.includes('‹ Назад')).emit('click');await h.flush();
 assert.equal(bar.hidden,false,'Назад keeps the quick bar open');
 assert.equal(tilesIn(bar).some(isTile),false,'Назад returns the menu rows without tiles');
 assert.ok(tilesIn(bar).find(t=>t.textContent.includes('Построить башню')),'the menu rows are back');
 assert.equal(h.requests.filter(r=>r.url==='/api/play/command').length,0,'no command is sent');
});
test('digit keys press the numbered hero rows like a click; a digit typed in the command field is left alone',async()=>{
 const {h,sockets}=playSetup({sessions:[signedIn('p_a')]});await h.flush();sockets[0].open();const s=frame(1);sockets[0].frame(s);await h.flush();h.render(0);
 const panel=h.elements.get('play-panel'),rows=tilesIn(panel),market=all(panel,n=>n.classList.contains('play-market'))[0];
 assert.equal(rows[0].dataset.hotkey,'1','the first row is numbered 1');assert.equal(rows[1].dataset.hotkey,'2');
 const at=rows.findIndex(r=>r.textContent.includes('Рынок'));assert.ok(at>=0&&at<9,'the market row is one of the nine numbered rows');
 const digit=String(at+1),toast=h.elements.get('play-toast');
 const input=all(h.elements.get('user-menu-play'),n=>n.tagName==='INPUT'&&n.type==='text')[0];
 h.key('1');await h.flush();assert.equal(toast.classList.contains('is-warn'),true,'the first row is unavailable and says why, as a click does');
 h.key(digit,input);await h.flush();assert.equal(market.hidden,true,'a digit typed in the command field is not a hotkey');
 h.key(digit);await h.flush();assert.equal(market.hidden,false,'the digit opens the market row, as a click does');
 assert.equal(tilesIn(panel).some(b=>b.dataset.hotkey!==undefined),false,'the market sub-list is not numbered');
 assert.equal(h.requests.filter(r=>r.url==='/api/play/command').length,0,'no command is sent by the rows that were pressed');
});
test('the hero details button opens the XP and weapon lines and keeps aria-expanded in step',async()=>{
 const {h,sockets}=playSetup({sessions:[signedIn('p_a')]});await h.flush();sockets[0].open();sockets[0].frame(frame(1));await h.flush();
 const panel=h.elements.get('play-panel'),hero=all(panel,n=>n.classList.contains('play-hero'))[0],more=all(panel,n=>n.tagName==='BUTTON'&&n.classList.contains('play-hero-more'))[0],details=all(panel,n=>n.classList.contains('play-hero-details'))[0];
 assert.ok(hero&&more&&details,'the compact hero has its toggle and details');
 assert.equal(more.textContent,'Подробнее');assert.equal(more.getAttribute('aria-expanded'),'false');assert.equal(hero.classList.contains('is-open'),false);assert.equal(more.getAttribute('aria-controls'),details.id);
 more.emit('click');assert.equal(hero.classList.contains('is-open'),true);assert.equal(more.getAttribute('aria-expanded'),'true');
 assert.ok(all(details,n=>n.tagName==='P'&&n.textContent.startsWith('Опыт'))[0],'the XP line is in the details');
 more.emit('click');assert.equal(hero.classList.contains('is-open'),false);assert.equal(more.getAttribute('aria-expanded'),'false');
});
test('the own hero details list the skills with the frame values',async()=>{
 const {h,sockets}=playSetup({sessions:[signedIn('p_a')]});await h.flush();sockets[0].open();sockets[0].frame(frame(1,{shooting:2,endurance:3}));await h.flush();
 const panel=h.elements.get('play-panel'),details=all(panel,n=>n.classList.contains('play-hero-details'))[0];
 assert.ok(all(details,n=>n.tagName==='P'&&n.textContent.startsWith('Навыки: стрельба 2 · выносливость 3 · медицина 0 · строительство 0'))[0],'the skills line carries the frame values');
});
test('the hero name button opens the hero details on desktop instead of Сведения',async()=>{
 const {h,sockets}=playSetup({sessions:[signedIn('p_a')]});await h.flush();sockets[0].open();sockets[0].frame(frame(1));await h.flush();h.render(0);
 const panel=h.elements.get('play-panel'),name=all(panel,n=>n.classList.contains('play-name'))[0],hero=all(panel,n=>n.classList.contains('play-hero'))[0];
 name.emit('click');await h.flush();
 assert.equal(h.elements.get('inspection-panel').classList.contains('is-empty'),true,'no Сведения for the own hero');
 assert.equal(hero.classList.contains('is-open'),true,'the hero card details open');
});
test('a busy own hero shows no Сведения actions list: the name opens the hero card only',async()=>{
 const {h,sockets}=playSetup({sessions:[signedIn('p_a')]});await h.flush();sockets[0].open();const busy=frame(1);busy.players[0].task={id:'x',kind:'mine',targetCell:null,targetId:null,startedGameMs:0,dueGameMs:null,progress:0.5};sockets[0].frame(busy);await h.flush();h.render(0);
 const panel=h.elements.get('play-panel'),name=all(panel,n=>n.classList.contains('play-name'))[0],hero=all(panel,n=>n.classList.contains('play-hero'))[0];
 name.emit('click');await h.flush();
 assert.equal(h.elements.get('play-actions').hidden,true,'the own hero list of actions is not shown');
 assert.equal(h.elements.get('inspection-panel').classList.contains('is-empty'),true,'no Сведения for the own hero');
 assert.equal(hero.classList.contains('is-open'),true,'the hero card is open');
});
test('a left click on a plain cell closes the open inventory and selects the cell without Сведения',async()=>{
 const {h,sockets}=playSetup({sessions:[signedIn('p_a')]});const s=frame(1);await h.flush();sockets[0].open();sockets[0].frame(s);await h.flush();h.render(0);
 const toggle=h.elements.get('inventory-toggle'),panel=h.elements.get('hero-inventory');
 openHeroMenuItem(h);assert.equal(panel.hidden,false);
 const station=s.map.walkable.find(c=>Math.abs(c.x-20)+Math.abs(c.y-13)>4);
 clickAt(h,s,station);await h.flush();
 assert.equal(panel.hidden,true,'the plain-cell click closes the inventory');assert.equal(toggle.getAttribute('aria-expanded'),'false');
 assert.match(h.elements.get('announcement').textContent,/^Выбрано: /,'the plain cell is selected');assert.equal(h.elements.get('inspection-panel').classList.contains('is-empty'),true,'the hero panel stays, no Сведения');
});
test('hovering a tower tile draws its range ring on the map and leaving it removes the ring',async()=>{
 const {h,sockets}=playSetup({sessions:[signedIn('p_a')]});await h.flush();sockets[0].open();const s=tdBuild(frame(1));sockets[0].frame(s);await h.flush();h.render(0);
 const {towerChoices,mePlayer}=await moduleAt('web/play-actions.ts');const me=mePlayer(s,'p_a');
 const cell=s.map.buildable[0],choice=towerChoices(s,me,cell).find(a=>a.available);
 const level=s.catalogs.towers.find(t=>t.kind===choice.command.kind).levels.find(l=>l.level===1);
 clickAt(h,s,cell);rightClickAt(h,s,cell);await h.flush();await openTowerTiles(h);
 const tile=tilesIn(h.elements.get('quick-bar')).find(t=>t.textContent.includes(choice.label));assert.ok(tile);
 const {scale}=mapGeometry(s);const ringAt=()=>h.ops.some(o=>o[0]==='arc'&&Math.abs(o[3]-level.rangeCells*scale)<1e-6);
 tile.emit('pointerover');await h.flush();h.render(16);assert.equal(ringAt(),true,'the hovered tower shows its level-1 range');
 tile.emit('pointerout');await h.flush();h.render(32);assert.equal(ringAt(),false,'leaving the tile removes the ring');
});
test('on a phone a second tap on the Герой tab closes the sheet and the third reopens it',async()=>{
 const {h,sockets}=playSetup({sessions:[signedIn('p_a')],initialSize:{width:390,height:800}});await h.flush();sockets[0].open();sockets[0].frame(frame(1));await h.flush();h.render(0);
 const tab=[...h.elements.get('mobile-tabs').children].find(b=>b.dataset.mobilePanel==='play');
 tab.emit('click');assert.equal(h.document.body.classList.contains('sheet-open'),true);
 tab.emit('click');assert.equal(h.document.body.classList.contains('sheet-open'),false);
 tab.emit('click');assert.equal(h.document.body.classList.contains('sheet-open'),true);
});
test('on a phone a signed-in player starts with the sheet closed, and a panel pick is what opens it',async()=>{
 const {h,sockets}=playSetup({sessions:[signedIn('p_a')],initialSize:{width:390,height:800}});await h.flush();sockets[0].open();const s=frame(1);sockets[0].frame(s);await h.flush();h.render(0);
 assert.equal(h.document.body.classList.contains('play-mode'),true);
 assert.equal(h.document.body.classList.contains('sheet-open'),false);
});
test('a left click on an empty buildable cell leaves the quick bar shut; the right click opens it with the tower tiles',async()=>{
 const {h,sockets}=playSetup({sessions:[signedIn('p_a')]});await h.flush();sockets[0].open();const s=tdBuild(frame(1));sockets[0].frame(s);await h.flush();h.render(0);
 const cell=s.map.buildable[0],bar=h.elements.get('quick-bar');
 clickAt(h,s,cell);await h.flush();
 assert.equal(bar.hidden,true,'selecting by a left click shows no floating panel');assert.equal(tilesIn(bar).length,0,'and no tiles');
 rightClickAt(h,s,cell);await h.flush();
 assert.equal(bar.hidden,false,'the right click opens the menu');assert.ok(tilesIn(bar).length>0,'the menu lists the tower tiles');
});
test('the context menu closes on another selection, on Escape, on a phase change and after a picked row',async()=>{
 const {h,sockets}=playSetup({sessions:[signedIn('p_a')]});await h.flush();sockets[0].open();const s=tdBuild(frame(1));sockets[0].frame(s);await h.flush();h.render(0);
 const bar=h.elements.get('quick-bar'),[first,second]=s.map.buildable;
 clickAt(h,s,first);rightClickAt(h,s,first);await h.flush();assert.equal(bar.hidden,false,'the menu is open');
 clickAt(h,s,second);await h.flush();assert.equal(bar.hidden,true,'another selection closes the menu');
 rightClickAt(h,s,second);await h.flush();assert.equal(bar.hidden,false,'the menu opens again');
 h.emitDocument('keydown',{key:'Escape',target:h.document.activeElement});await h.flush();assert.equal(bar.hidden,true,'Escape closes the menu');
 rightClickAt(h,s,second);await h.flush();assert.equal(bar.hidden,false,'the menu opens again');
 const next=tdBuild(frame(2));next.run.phaseId='phase-2';sockets[0].frame(next);await h.flush();h.render(16);
 assert.equal(bar.hidden,true,'a phase change closes the menu');
 rightClickAt(h,s,second);await h.flush();assert.equal(bar.hidden,false,'the menu opens again');
 await openTowerTiles(h);
 const {towerChoices,mePlayer}=await moduleAt('web/play-actions.ts');const choice=towerChoices(next,mePlayer(next,'p_a'),second).find(a=>a.available);assert.ok(choice,'the hero can afford a tower');
 const orders=()=>h.requests.filter(r=>r.url==='/api/play/command').length;const before=orders();
 tilesIn(bar).find(t=>t.textContent.includes(choice.label)).emit('click');await h.flush();
 assert.equal(orders(),before+1,'the picked row sends its command');assert.equal(bar.hidden,true,'a picked row closes the menu');
});
test('on a camp frame a right-click on a plain cell offers Идти сюда and Массовая постройка; the mass build opens in the hero panel and closes the menu',async()=>{
 const {h,sockets}=playSetup({sessions:[signedIn('p_a')]});await h.flush();sockets[0].open();const s=frame(1);sockets[0].frame(s);await h.flush();h.render(0);
 const bar=h.elements.get('quick-bar');
 const cell=s.map.walkable.find(c=>Math.abs(c.x-20)+Math.abs(c.y-13)>4&&!s.map.buildable.some(b=>b.x===c.x&&b.y===c.y));assert.ok(cell,'the fixture has a walkable non-buildable cell away from the hero');
 rightClickAt(h,s,cell);await h.flush();
 assert.equal(bar.hidden,false,'the right click opens the cell menu');
 assert.ok(tilesIn(bar).some(r=>r.textContent.includes('Идти сюда')),'the menu offers Идти сюда');
 const mass=tilesIn(bar).find(r=>r.textContent.includes('Массовая постройка'));assert.ok(mass,'the menu offers Массовая постройка');
 mass.emit('click');await h.flush();
 const massBox=all(h.elements.get('play-panel'),n=>n.classList.contains('play-mass'))[0];
 assert.ok(massBox,'the mass box is in the hero panel');assert.equal(massBox.hidden,false,'the mass box is shown');
 assert.equal(bar.hidden,true,'choosing the mass build closes the menu');
 assert.equal(h.requests.filter(r=>r.url==='/api/play/command').length,0,'opening the mass build sends nothing');
});
test('build plan: mass-mode clicks fill the plan, it survives leaving the mode, the cell menu builds, removes and clears it, and a new run (defeat) drops it',async()=>{
 const {h,sockets}=playSetup({sessions:[signedIn('p_a')]});await h.flush();sockets[0].open();const s=tdBuild(frame(1));sockets[0].frame(s);await h.flush();h.render(0);
 const {massKinds,massCellOk}=await moduleAt('web/play-actions.ts');
 const me=s.players.find(p=>p.id==='p_a'),kind=massKinds(s,me).find(k=>k.available)??massKinds(s,me)[0];
 const pool=kind.type==='build-tower'?s.map.buildable:s.map.walkable,ok=c=>massCellOk(s,kind.type,c);
 const a=pool.find(c=>ok(c)&&ok({x:c.x+1,y:c.y})),b={x:a.x+1,y:a.y};
 rowWith(h,'Массовая постройка').emit('click');await h.flush();
 clickAt(h,s,a);clickAt(h,s,b,true);await h.flush();
 const back=all(h.elements.get('play-panel'),n=>n.tagName==='BUTTON'&&n.classList.contains('play-back'))[0];assert.ok(back,'the kind list has a back button');
 back.emit('click');await h.flush();
 assert.equal(h.requests.filter(r=>r.url==='/api/play/command').length,0,'marking and leaving the mode sends nothing');
 assert.ok(rowWith(h,'Стройка'),'the hero menu offers «Стройка» while the plan has cells');
 const bar=h.elements.get('quick-bar'),rows=()=>tilesIn(bar),row=text=>rows().find(r=>r.textContent.startsWith(text));
 // The plan outlives the mode: the planned cell's menu builds, removes and clears.
 rightClickAt(h,s,a);await h.flush();
 assert.ok(row('Строить'),'a planned cell offers «Строить»');assert.ok(row('Убрать из плана'));assert.ok(row('Очистить план'));
 row('Убрать из плана').emit('click');await h.flush();
 assert.equal(bar.hidden,true,'removing closes the menu');
 rightClickAt(h,s,a);await h.flush();
 assert.equal(row('Строить'),undefined,'the removed cell is no longer planned');assert.ok(row('Очистить план'),'the rest of the plan is still there');
 h.emitDocument('keydown',{key:'Escape',target:h.document.activeElement});await h.flush();
 rightClickAt(h,s,b);await h.flush();
 row('Строить').emit('click');await h.flush();
 const posts=h.requests.filter(r=>r.url==='/api/play/command');assert.equal(posts.length,1,'«Строить» builds the plan');
 const sent=JSON.parse(posts[0].body).command;assert.deepEqual(sent.cell,b);assert.equal(sent.type,kind.type);
 // A cancelled task leaves the plan: it is still drawn and still buildable.
 assert.ok(rowWith(h,'Стройка'),'the plan survives the order');
 // A defeat starts a new run: the plan is gone.
 const next=tdBuild(frame(2));next.run.id='run-after-defeat';sockets[0].frame(next);await h.flush();
 assert.equal(rowWith(h,'Стройка'),undefined,'a new run has an empty plan');
 rightClickAt(h,next,b);await h.flush();
 assert.equal(row('Очистить план'),undefined);
});
