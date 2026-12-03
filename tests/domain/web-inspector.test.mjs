import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync,readdirSync} from 'node:fs';import {build} from 'esbuild';import {moduleAt} from '../helpers.mjs';import {webHarness,mockSockets} from '../acceptance/web-harness.mjs';import {spectatorFixtures,cellCentre} from '../spectator-fixture.mjs';
const source=(await build({entryPoints:['web/main.ts'],bundle:true,platform:'browser',format:'iife',write:false})).outputFiles[0].text;
const {manifest,home,td}=await spectatorFixtures();
const {formatCoordinate}=await moduleAt('src/shared/coordinates.ts');
const {FOOTPRINT}=await moduleAt('web/scene.ts');
function setup({storage,console:sink,manifestOk=()=>true}={}){const {Socket,sockets}=mockSockets(),pending=[];let manifests=0;const fetch=url=>{if(url==='/api/snapshot')return new Promise(resolve=>pending.push(resolve));if(url==='/art/asset-manifest.json'){manifests++;return Promise.resolve(manifestOk(manifests)?{ok:true,json:async()=>manifest}:{ok:false});}return Promise.resolve({ok:true,json:async()=>manifest});};const h=webHarness(source,{fetch,WebSocket:Socket,manifest,storage,console:sink});return {h,sockets,pending};}
async function live(options={}){const r=setup(options);for(let i=0;i<4;i++)await r.h.flush();r.sockets[0].open();return r;}
function frameOf(base,seq,mutate){const s=structuredClone(base);s.seq=seq;s.serverWallMs=base.serverWallMs+(seq-base.seq)*200;if(mutate)mutate(s);return s;}
const inspectorText=h=>h.elements.get('inspector').textContent;
const objectButtons=h=>h.elements.get('objects').children;
function clickObject(h,text){const button=objectButtons(h).find(b=>b.textContent.includes(text));assert.ok(button,'object button '+text);button.emit('click');return button;}
const hasDraw=(h,key)=>{const r=manifest.atlas.sprites[key].sourceRect;return h.draws.some(d=>d[0].kind==='atlas'&&d[1]===r.x&&d[2]===r.y&&d[3]===r.width&&d[4]===r.height);};
// Screen projection from the hero draw; hero size is max(.8*scale,18), valid when the fitted scale exceeds 22.5.
function geometry(h,position){const hero=h.playerDraw();const scale=hero[7]/FOOTPRINT.hero.cells;const hx=hero[5]+hero[7]/2,hy=hero[6]+hero[8]/2;return {scale,x0:hx-position.x*scale,y0:hy-position.y*scale};}
// Home has a medic two cells east of the hero, so scale can be read from two objects without a size rule.
function homeGeometry(h){const hero=h.playerDraw(),medic=h.draws.find(d=>d[0].kind==='atlas'&&d[1]===manifest.atlas.sprites.medic.sourceRect.x&&d[2]===manifest.atlas.sprites.medic.sourceRect.y);const hx=hero[5]+hero[7]/2,hy=hero[6]+hero[8]/2,mx=medic[5]+medic[7]/2;const scale=(mx-hx)/2;return {scale,x0:hx-12.5*scale,y0:hy-13.5*scale};}
function pickCell(h,g,cell){const x=g.x0+(cell.x+.5)*g.scale,y=g.y0+(cell.y+.5)*g.scale;h.pointer('pointerdown',x,y);h.pointer('pointerup',x,y);h.render(0);}
const stackSection=h=>h.elements.get('inspector').children.find(c=>c.className==='stack');
const stackButtons=h=>stackSection(h)?.children.filter(c=>c.tagName==='BUTTON')??[];

test('roster rows are keyed and survive 5 Hz frames, keep focus and clicks',async()=>{
 const {h,sockets}=await live();let seq=10;const push=mutate=>sockets[0].frame(frameOf(home,++seq,mutate));
 push();const roster=h.elements.get('roster');const rows=[...roster.children];assert.equal(rows.length,5);
 rows[1].focus();for(let i=0;i<5;i++)push();
 assert.deepEqual([...roster.children],rows);assert.equal(h.document.activeElement,rows[1]);
 roster.children[0].emit('click');assert.match(inspectorText(h),/Ира/);
 push(s=>{s.players.reverse();});
 assert.deepEqual(roster.children.map(r=>r.dataset.playerId),home.players.map(p=>p.id).reverse());
 assert.ok(roster.children.every((r,i)=>r===rows[4-i]));
 push(s=>{s.players=s.players.filter(p=>p.id!=='p_off');});
 assert.equal(roster.children.length,4);assert.equal(roster.children.some(r=>r.dataset.playerId==='p_off'),false);
 push(s=>{s.players=[];});
 assert.match(roster.textContent,/Пока нет участников/);assert.equal(roster.children.length,1);
 push();
 assert.doesNotMatch(roster.textContent,/Пока нет участников/);assert.equal(roster.children.filter(r=>r.dataset.playerId).length,5);
});

test('tasks without a target cell never throw',async()=>{
 const errors=[];const {h,sockets}=await live({console:{error:(...args)=>errors.push(args),log(){},warn(){}}});let seq=10;
 sockets[0].frame(frameOf(home,++seq,s=>{s.players.find(p=>p.id==='p_hero').task={id:'task_t',kind:'train',targetCell:null,targetId:null,startedGameMs:0,dueGameMs:10000,progress:.4};}));
 const roster=h.elements.get('roster'),row=roster.children.find(r=>r.dataset.playerId==='p_hero');assert.ok(row);
 const status=row.children.at(-1).textContent;assert.doesNotMatch(status,/без задачи/);assert.doesNotMatch(status,/идёт к/);
 row.emit('click');assert.match(inspectorText(h),/Ира/);assert.deepEqual(errors,[]);
 sockets[0].frame(frameOf(home,++seq,s=>{s.players.find(p=>p.id==='p_hero').task={id:'task_m',kind:'move',targetCell:{x:20,y:10},targetId:null,startedGameMs:0,dueGameMs:10000,progress:.4};}));
 assert.match(roster.children.find(r=>r.dataset.playerId==='p_hero').textContent,new RegExp('идёт к '+formatCoordinate({x:20,y:10})));
 assert.match(inspectorText(h),/Движение к/);assert.deepEqual(errors,[]);
});

test('phase label and page title derive from the snapshot, not constants',async()=>{
 const {h,sockets}=await live();let seq=10;const push=(base,mutate)=>sockets[0].frame(frameOf(base,++seq,mutate));
 push(home);assert.equal(h.elements.get('phase').textContent,'Лесной лагерь · Подготовка');assert.equal(h.document.title,'Friends Defense · Лесной лагерь');
 push(td,s=>{s.run.phase='td-build';s.run.phaseRemainingGameMs=60000;});assert.equal(h.elements.get('phase').textContent,'Поле обороны · Строительство TD · до атаки 01:00 игрового времени');assert.equal(h.document.title,'Friends Defense · Поле обороны');
 push(td,s=>{s.run.phase='td-assault';});assert.match(h.elements.get('phase').textContent,/^Поле обороны · Штурм TD · враги на поле \d+ · прошло \d+ · строительство и улучшения доступны через Discord$/);
 push(home,s=>{s.run.phase='hero-defense';});assert.match(h.elements.get('phase').textContent,/^Застава · Оборона героев · враги у заставы \d+ · ядро [0-9 \u00a0\u202f]+\/[0-9 \u00a0\u202f]+$/);assert.equal(h.document.title,'Friends Defense · Застава');
 const main=readFileSync('web/main.ts','utf8'),html=readFileSync('public/index.html','utf8');
 assert.equal(main.includes('Лесной лагерь · подготовка'),false,'phase labels must come from published snapshots');assert.equal(html.includes('Лесной лагерь · подготовка'),false,'phase labels must not be hard-coded in page markup');
});

test('a bleeding enemy reads «Кровотечение · 5 урона/с» without the far remaining time, next to its burn',async()=>{
 const {h,sockets}=await live();sockets[0].frame(frameOf(td,11,s=>{s.enemies.find(e=>e.kind==='brute').effects.push({kind:'bleed',magnitude:5,remainingGameMs:3599000});}));h.render(0);
 clickObject(h,'Громила');const text=inspectorText(h);
 assert.match(text,/Кровотечение · 5 урона\/с/);assert.match(text,/Горит · ещё 0,9 с/);assert.doesNotMatch(text,/3[   ]?599/,'the hour-long expiry is not shown');assert.doesNotMatch(text,/Без эффектов/);
});

test('the inspector says a monster flies over spikes or does not bleed, and says nothing for a plain one',async()=>{
 const {h,sockets}=await live();
 sockets[0].frame(frameOf(td,11,s=>{s.enemies.find(e=>e.kind==='brute').kind='wraith';s.enemies.find(e=>e.kind==='fighter').kind='bone-knight';}));h.render(0);
 clickObject(h,'Призрак');assert.match(inspectorText(h),/Летает: шипы его не задевают/);assert.doesNotMatch(inspectorText(h),/кровоточит/);
 clickObject(h,'Костяной рыцарь');assert.match(inspectorText(h),/Не кровоточит от шипов/);assert.doesNotMatch(inspectorText(h),/Летает/);
 clickObject(h,'Бегун');assert.doesNotMatch(inspectorText(h),/Летает|кровоточит/);
});

test('every object kind has a Russian semantic inspector',async()=>{
 const {h,sockets}=await live();let seq=10;sockets[0].frame(frameOf(td,++seq));h.render(0);
 clickObject(h,'Башня «Мороз»');assert.match(inspectorText(h),/Башня «Мороз»/);assert.match(inspectorText(h),/Владелец: Ира/);assert.match(inspectorText(h),/Уровень 1/);assert.equal(h.elements.get('inspector').children[0].textContent,formatCoordinate(td.towers[0].cell));
 clickObject(h,'Башня «Ловушка»');assert.match(inspectorText(h),/Строится · осталось 00:05/);
 clickObject(h,'Боец');assert.match(inspectorText(h),/Боец/);assert.match(inspectorText(h),/HP 30 \/ 40/);
 clickObject(h,'Бегун');assert.match(inspectorText(h),/Замедлен/);
 clickObject(h,'Морозостойкий');assert.match(inspectorText(h),/Сопротивление: замедление 50%/);
 clickObject(h,'Громила');assert.match(inspectorText(h),/Горит/);
 clickObject(h,'Сумка: Максим');assert.match(inspectorText(h),/Сумка: Максим/);assert.match(inspectorText(h),/Походный набор/);assert.match(inspectorText(h),/Подбор: при подходе/);
 const hh=await live();let homeSeq=10;hh.sockets[0].frame(frameOf(home,++homeSeq));hh.h.render(0);
 clickObject(hh.h,'Турель');assert.match(inspectorText(hh.h),/Турель/);assert.match(inspectorText(hh.h),/HP 50 \/ 200/);assert.match(inspectorText(hh.h),/Урон 8/);
 // run25: the wall is a column of segments; the summary row selects the most damaged one (the first when all are intact).
 clickObject(hh.h,'Стены: целы '+home.walls.length+' из '+home.walls.length);assert.match(inspectorText(hh.h),/HP 2.600 \/ 2.600/);assert.match(inspectorText(hh.h),new RegExp('Стена '+formatCoordinate(home.walls[0].cell)+' · HP 2.600/2.600'));assert.equal(hh.h.elements.get('inspector').children[0].textContent,formatCoordinate(home.walls[0].cell));
 const damaged=frameOf(home,++homeSeq,s=>{s.walls[7].hp=0;s.walls[3].hp=100;});hh.sockets[0].frame(damaged);hh.h.render(0);
 assert.deepEqual(objectButtons(hh.h).filter(b=>b.textContent.startsWith('Стен')).map(b=>b.textContent),['Стены: целы '+(home.walls.length-2)+' из '+home.walls.length+' · '+formatCoordinate(home.walls[7].cell)+' разрушена','Стена '+formatCoordinate(home.walls[3].cell)+' · 100/'+home.walls[3].maxHp.toLocaleString('ru-RU')]);
 clickObject(hh.h,'Стены: целы');assert.match(inspectorText(hh.h),new RegExp('Стена '+formatCoordinate(home.walls[7].cell)+' · разрушена'));assert.ok(inspectorText(hh.h).includes('!ремонт '+formatCoordinate(home.walls[7].cell)));
 clickObject(hh.h,'Ядро');assert.equal(hh.h.elements.get('inspector').children[0].textContent,formatCoordinate(home.core.cell));
 clickObject(hh.h,'Тир');assert.match(inspectorText(hh.h),/Тир/);const copy=hh.h.elements.get('inspector').children.at(-1);assert.equal(copy.tagName,'BUTTON');assert.equal(copy.textContent,'Скопировать координату');
});

test('cell inspectors describe route, buildable and fort slot cells with stacked objects',async()=>{
 const {h,sockets}=await live();sockets[0].frame(frameOf(td,11));h.render(0);let g=geometry(h,tdHeroPosition());
 pickCell(h,g,td.map.routes[0].cells[2]);assert.match(inspectorText(h),/Маршрут врагов 1/);
 const buildable=td.map.buildable.find(c=>!td.towers.some(t=>t.cell.x===c.x&&t.cell.y===c.y)&&!td.bags.some(b=>b.cell.x===c.x&&b.cell.y===c.y)&&!td.enemies.some(e=>Math.floor(e.position.x)===c.x&&Math.floor(e.position.y)===c.y));
 pickCell(h,g,buildable);assert.match(inspectorText(h),/Место для башни/);
 const frostCell=td.towers.find(t=>t.kind==='frost').cell,frostX=g.x0+(frostCell.x+.5)*g.scale,frostY=g.y0+(frostCell.y+.5)*g.scale;h.pointer('pointerdown',frostX,frostY);h.pointer('pointerup',frostX,frostY);h.render(0);
 const cellChoice=stackButtons(h).find(b=>b.textContent.startsWith('Клетка'));assert.ok(cellChoice);cellChoice.emit('click');
 assert.match(inspectorText(h),/Место для башни · занято: Башня «Мороз»/);
 const hh=await live();hh.sockets[0].frame(frameOf(home,11));hh.h.render(0);const hg=homeGeometry(hh.h);
 pickCell(hh.h,hg,{x:16,y:19});assert.match(inspectorText(hh.h),/Баррикада/);
 const cellButton=stackButtons(hh.h).find(b=>b.textContent.startsWith('Клетка'));assert.ok(cellButton);cellButton.emit('click');
 assert.doesNotMatch(inspectorText(hh.h),/Место для укрепления/,'run25: the town has no fort slots; forts go on any walkable cell');assert.match(inspectorText(hh.h),/Здесь: Баррикада/);
 pickCell(hh.h,hg,home.map.layout.core);assert.match(inspectorText(hh.h),/Ядро/,'the core is picked on any cell of its citadel');
});
function tdHeroPosition(){return td.players.find(p=>p.id==='p_hero').position;}

test('off-map hulls are inspectable from the summary but never draw or focus',async()=>{
 const {h,sockets}=await live();sockets[0].frame(frameOf(td,11));h.render(0);
 h.elements.get('defense').children[0].emit('click');h.render(0);
 assert.match(inspectorText(h),/Стена/);assert.match(inspectorText(h),/Не на текущей карте/);assert.equal(h.elements.get('inspector').children[0].hidden,true);
 assert.equal(hasDraw(h,'wall'),false);
 const before=h.playerDraw();h.canvas.emit('dblclick');h.elements.get('follow').emit('click');h.render(0);
 const after=h.playerDraw();assert.equal(after[5],before[5]);assert.equal(after[6],before[6]);
});

test('stacked targets offer a short choice list',async()=>{
 const tower=td.towers[0],centre=cellCentre(tower.cell);
 const moved=frameOf(td,11,s=>{s.players.find(p=>p.id==='p_hero').position=centre;});
 const {h,sockets}=await live();sockets[0].frame(moved);h.render(0);
 const g=geometry(h,centre);h.pointer('pointerdown',g.x0+centre.x*g.scale,g.y0+centre.y*g.scale);h.pointer('pointerup',g.x0+centre.x*g.scale,g.y0+centre.y*g.scale);h.render(0);
 assert.match(inspectorText(h),/Башня «Мороз»/,'the tower on the cell is the selected object, ahead of the hero');assert.match(stackSection(h)?.textContent??'',/Здесь же/);
 const heroButton=stackButtons(h).find(b=>b.textContent.startsWith('Ира · '));assert.ok(heroButton);assert.ok(stackButtons(h).some(b=>b.textContent.startsWith('Клетка ')));
 heroButton.emit('click');h.render(0);
 assert.match(inspectorText(h),/Ира/);assert.ok(stackButtons(h).some(b=>b.textContent.startsWith('Башня «Мороз»')));
});

test('selected object that disappears is explained, Escape clears',async()=>{
 const {h,sockets}=await live();let seq=10;const push=(base,mutate)=>sockets[0].frame(frameOf(base,++seq,mutate));
 push(td);h.render(0);clickObject(h,'Бегун');assert.match(inspectorText(h),/Бегун/);
 push(td,s=>{s.enemies=s.enemies.filter(e=>e.id!=='enemy_runner');});assert.match(inspectorText(h),/Выберите объект/,'removed target selection is cleared rather than retaining a ghost inspector');
 h.key('Escape');assert.match(inspectorText(h),/Выберите объект/);
 h.elements.get('roster').children[0].emit('click');assert.match(inspectorText(h),/Ира/);
 push(td,s=>{s.players=s.players.filter(p=>p.id!=='p_hero');});assert.match(inspectorText(h),/Выберите объект/);
});

test('generic inspector updates in place across frames',async()=>{
 const {h,sockets}=await live();let seq=10;const push=(base,mutate)=>sockets[0].frame(frameOf(base,++seq,mutate));
 push(td);h.render(0);clickObject(h,'Башня «Огонь»');
 const box=h.elements.get('inspector'),title=box.children[1],lines=box.children[2],copy=box.children.at(-1),firstLine=lines.children[0];
 assert.equal(title.textContent,'Башня «Огонь»');
 for(const damage of [7,9]){push(td,s=>{s.towers.find(t=>t.id==='tower_fire').damage=damage;});const current=h.elements.get('inspector');assert.equal(current.children[1],title);assert.equal(current.children[2],lines);assert.equal(current.children.at(-1),copy);assert.equal(lines.children[0],firstLine);assert.match(lines.textContent,new RegExp('Урон '+damage+' '));}
});

test('view interactions never send game commands',async()=>{
 const {h,sockets}=await live();let seq=10;const push=(base,mutate)=>sockets[0].frame(frameOf(base,++seq,mutate));
 const storm=()=>{
  for(const b of [...h.elements.get('roster').children])b.emit('click');
  for(const b of [...objectButtons(h)])b.emit('click');
  for(const b of [...h.elements.get('defense').children].filter(c=>c.tagName==='BUTTON'))b.emit('click');
  const copy=h.elements.get('inspector').children.at(-1);if(copy.tagName==='BUTTON')copy.emit('click');
  for(const b of stackButtons(h))b.emit('click');
  for(const id of ['grid','routes','build-cells','range']){const box=h.elements.get(id);box.checked=!box.checked;box.emit('change');box.checked=!box.checked;box.emit('change');}
  for(const id of ['zoom-in','zoom-out','fit','follow'])h.elements.get(id).emit('click');
  h.wheel(400,300,-1);h.wheel(400,300,1);
  h.pointer('pointerdown',400,300);h.pointer('pointermove',430,320);h.pointer('pointerup',430,320);
  h.pointer('pointerdown',300,300,1);h.pointer('pointerdown',500,300,2);h.pointer('pointermove',560,300,2);h.pointer('pointerup',560,300,2);h.pointer('pointerup',300,300,1);
  for(const key of ['ArrowUp','ArrowDown','ArrowLeft','ArrowRight','+','-','=','Home','Escape'])h.canvasKey(key);
  h.canvas.emit('dblclick');h.key('Escape');h.render(0);
 };
 push(td);h.render(0);
 const bag=td.bags[0];const movedHero=frameOf(td,++seq,s=>{s.players.find(p=>p.id==='p_hero').position=cellCentre(bag.cell);});sockets[0].frame(movedHero);h.render(0);
 const g=geometry(h,cellCentre(bag.cell));pickCell(h,g,bag.cell);assert.ok(stackButtons(h).length>0);
 storm();
 push(home);h.render(0);storm();
 assert.ok(h.requests.length>0);
 // Anonymous viewer: the page never signs in, so the only play request is the read-only session check (no POST at all).
 assert.ok(h.requests.every(r=>r.method==='GET'&&(r.url==='/api/snapshot'||r.url==='/api/play/session'||r.url.startsWith('/art/'))),JSON.stringify(h.requests));
 assert.ok(sockets.every(s=>s.sent.length===0));
 const source=readdirSync('web').filter(f=>f.endsWith('.ts')&&f!=='admin.ts'&&f!=='play.ts').map(f=>readFileSync('web/'+f,'utf8')).join('\n');
 for(const text of ['.send(','method:','\'POST\'','/api/admin','/api/player'])assert.equal(source.includes(text),false,text);
 // web/play.ts is the only observer-side module that POSTs: it may call only the play session, notices, command and logout endpoints, and only command and logout with POST (notices is a GET).
 const playSource=readFileSync('web/play.ts','utf8');
 const playCalls=[...playSource.matchAll(/fetch\('([^']+)'(,\{[^}]*)?/g)].map(m=>({url:m[1],options:m[2]??''}));
 assert.ok(playCalls.length>=3,'play.ts fetch calls are found');
 for(const c of playCalls)assert.ok(['/api/play/session','/api/play/notices','/api/play/command','/api/play/logout'].includes(c.url),c.url);
 assert.ok(playCalls.some(c=>c.url==='/api/play/notices'),'the notice poll is found');
 assert.deepEqual(playCalls.filter(c=>c.options.includes("method:'POST'")).map(c=>c.url).sort(),['/api/play/command','/api/play/logout']);
});

test('art failure keeps a usable fallback view and retry recovers',async()=>{
 const {h,sockets}=await live({manifestOk:n=>n>1});sockets[0].frame(frameOf(home,11));
 assert.match(h.elements.get('art-status').textContent,/Не удалось загрузить рисунки/);assert.equal(h.elements.get('art-retry').hidden,false);
 h.render(0);assert.equal(h.draws.length,0);assert.ok(h.ops.some(o=>o[0]==='fillRect'));
 h.elements.get('roster').children[0].emit('click');assert.match(inspectorText(h),/Ира/);
 h.elements.get('art-retry').emit('click');for(let i=0;i<4;i++)await h.flush();
 assert.match(h.elements.get('art-status').textContent,/Рисунки загружены/);assert.equal(h.elements.get('art-retry').hidden,true);
 h.render(0);assert.ok(h.draws.length>0);assert.ok(h.draws.some(d=>d[0].kind==='terrain'));
});

test('layer preferences are local and persist',async()=>{
 const store=new Map();const first=await live({storage:store});
 first.h.elements.get('routes').checked=false;first.h.elements.get('routes').emit('change');
 assert.equal(JSON.parse(store.get('friends-defense.layers')).routes,false);
 const second=await live({storage:store});second.sockets[0].frame(frameOf(td,11));second.h.render(0);
 assert.equal(second.h.elements.get('routes').checked,false);
 const scale=geometry(second.h,tdHeroPosition()).scale;const dash=Math.max(3,scale*.3);
 assert.equal(second.h.ops.some(o=>o[0]==='setLineDash'&&o[1].length>0&&Math.abs(o[1][0]-dash)<1e-9),false);
 assert.equal(second.h.elements.get('grid').checked,true);
});

const {describe,itemsWord,hitLabel}=await moduleAt('web/inspector.ts');
const centreAt=(h,key)=>{const r=manifest.atlas.sprites[key].sourceRect;const d=h.draws.find(d=>d[0].kind==='atlas'&&d[1]===r.x&&d[2]===r.y&&d[3]===r.width&&d[4]===r.height);return {x:d[5]+d[7]/2,y:d[6]+d[8]/2};};

test('roster keeps a focused row through a frame that drops another player, without detaching it',async()=>{
 const {h,sockets}=await live();let seq=10;const push=mutate=>sockets[0].frame(frameOf(home,++seq,mutate));
 push(s=>{s.players=s.players.slice(0,3);});
 const roster=h.elements.get('roster');assert.deepEqual(roster.children.map(r=>r.dataset.playerId),['p_hero','p_medic','p_wounded']);
 const row=roster.children[2];row.focus();
 push(s=>{s.players=s.players.filter(p=>p.id!=='p_medic').slice(0,2);});
 assert.equal(h.document.activeElement,row);assert.equal(row.parentElement,roster);assert.equal(roster.children.length,2);
});

test('roster marks only the selected person with aria-pressed and rounds fractional HP to a whole number',async()=>{
 const {h,sockets}=await live();let seq=10;const push=mutate=>sockets[0].frame(frameOf(home,++seq,mutate));
 push();const roster=h.elements.get('roster');
 roster.children.find(r=>r.dataset.playerId==='p_medic').emit('click');push();
 for(const row of roster.children)assert.equal(row.attributes['aria-pressed'],row.dataset.playerId==='p_medic'?'true':'false');
 push(s=>{s.players.find(p=>p.id==='p_hero').hp=37.5;});
 assert.match(roster.children.find(r=>r.dataset.playerId==='p_hero').textContent,/HP 38\//);
});

test('roster aria-pressed updates immediately for roster selection, map selection and Escape',async()=>{
 const {h,sockets}=await live();sockets[0].frame(frameOf(td,11));h.render(0);const roster=h.elements.get('roster');
 const hero=roster.children.find(r=>r.dataset.playerId==='p_hero');assert.ok(hero);hero.emit('click');assert.equal(hero.attributes['aria-pressed'],'true');
 const g=geometry(h,tdHeroPosition()),frostCell=td.towers.find(t=>t.kind==='frost').cell,frostX=g.x0+(frostCell.x+.5)*g.scale,frostY=g.y0+(frostCell.y+.5)*g.scale;h.pointer('pointerdown',frostX,frostY);h.pointer('pointerup',frostX,frostY);h.render(0);
 assert.match(inspectorText(h),/Башня «Мороз»/);assert.equal(hero.attributes['aria-pressed'],'false');
 h.emitDocument('keydown',{key:'Escape'});assert.equal(hero.attributes['aria-pressed'],'false');
 const medic=roster.children.find(r=>r.dataset.playerId==='p_medic');medic.emit('click');assert.equal(medic.attributes['aria-pressed'],'true');
 h.emitDocument('keydown',{key:'Escape'});assert.equal(medic.attributes['aria-pressed'],'false');
});

test('coordinate copy confirmation resets on movement and ignores a late clipboard result',async()=>{
 const {h,sockets}=await live();let seq=10;const push=mutate=>sockets[0].frame(frameOf(td,++seq,mutate));push();h.render(0);clickObject(h,'Бегун');
 const copy=h.elements.get('inspector').children.at(-1);let copied='';h.navigator.clipboard={writeText:text=>{copied=text;return Promise.resolve();}};
 copy.emit('click');await h.flush();assert.equal(copy.textContent,'Скопировано');const first=copy.parentElement.children[0].textContent;
 push(s=>{s.enemies.find(e=>e.kind==='runner').position=cellCentre(td.map.routes[0].cells[8]);});
 assert.notEqual(copy.parentElement.children[0].textContent,first);assert.equal(copy.textContent,'Скопировать координату');
 let complete;h.navigator.clipboard={writeText:()=>new Promise(resolve=>{complete=resolve;})};copy.emit('click');
 push(s=>{s.enemies.find(e=>e.kind==='runner').position=cellCentre(td.map.routes[0].cells[12]);});
 assert.equal(copy.textContent,'Скопировать координату');complete();await h.flush();assert.equal(copy.textContent,'Скопировать координату');
});

test('stacked choices refresh their text as the enemy moves and disappear when it is removed',async()=>{
 const {h,sockets}=await live();let seq=10;const push=mutate=>sockets[0].frame(frameOf(td,++seq,mutate));
 const frostCell=td.towers.find(t=>t.kind==='frost').cell,heroPosition={x:frostCell.x+.5,y:frostCell.y+.5},enemyPosition={x:frostCell.x+.6,y:frostCell.y+.5};
 push(s=>{s.players.find(p=>p.id==='p_hero').position=heroPosition;s.enemies.find(e=>e.id==='enemy_runner').position=enemyPosition;});
 h.render(0);
 const frost=centreAt(h,'frost'),fire=centreAt(h,'fire'),S=fire.x-frost.x,x0=frost.x-heroPosition.x*S,y0=frost.y-heroPosition.y*S;
 h.pointer('pointerdown',x0+heroPosition.x*S,y0+heroPosition.y*S);h.pointer('pointerup',x0+heroPosition.x*S,y0+heroPosition.y*S);h.render(0);
 assert.match(inspectorText(h),/Башня «Мороз»/);
 const runnerButton=()=>stackButtons(h).find(b=>b.textContent.startsWith('Бегун'));
 assert.ok(stackButtons(h).some(b=>b.textContent.startsWith('Ира · ')));
 assert.equal(runnerButton().textContent,'Бегун · '+formatCoordinate({x:frostCell.x,y:frostCell.y}));
 push(s=>{s.enemies.find(e=>e.id==='enemy_runner').position={x:frostCell.x+1.6,y:frostCell.y+.5};});h.render(0);
 assert.equal(runnerButton().textContent,'Бегун · '+formatCoordinate({x:frostCell.x+1,y:frostCell.y}));
 push(s=>{s.enemies=s.enemies.filter(e=>e.id!=='enemy_runner');});h.render(0);
 assert.equal(runnerButton(),undefined);
 assert.ok(stackButtons(h).some(b=>b.textContent.startsWith('Ира · ')));
});

test('bag wording pluralises by Russian rules, off-map hulls explain the home map, and cells show the move command',async()=>{
 assert.deepEqual([1,2,3,4,5,11,12,21,22,25,101,111].map(itemsWord),['предмет','предмета','предмета','предмета','предметов','предметов','предметов','предмет','предмета','предметов','предмет','предметов']);
 assert.equal(hitLabel(td,{kind:'fort',id:'fort_off'}).includes('вне карты'),true);
 assert.doesNotMatch(hitLabel(td,{kind:'fort',id:'fort_off'}),/[А-ЯЁ]+\d/);
 assert.equal(hitLabel(home,{kind:'player',id:'p_hero'}),'Ира · '+formatCoordinate({x:12,y:13}));
 const {h,sockets}=await live();let seq=10;const push=mutate=>sockets[0].frame(frameOf(td,++seq,mutate));
 const item=td.bags[0].items[0];
 push();h.render(0);clickObject(h,'Сумка: Максим');assert.match(inspectorText(h),/Владелец: Максим\. 1 предмет(?! · вес)/);
 for(const n of [3,5]){push(s=>{s.bags[0].items=Array.from({length:n},(_,i)=>({...item,id:'item_'+n+'_'+i}));});assert.match(inspectorText(h),new RegExp('Владелец: Максим\\. '+n+' '+(n===3?'предмета':'предметов')+'Походный'));}
 assert.ok(!objectButtons(h).some(b=>/^(Стена|Ядро)/.test(b.textContent)));
 h.elements.get('defense').children[0].emit('click');assert.match(inspectorText(h),/находится на домашней карте/);
 const cell=td.map.routes[0].cells[2];let g=geometry(h,tdHeroPosition());pickCell(h,g,cell);
 assert.match(inspectorText(h),new RegExp('Команда движения: !'+formatCoordinate(cell).replace(/[.*+?^${}()|[\]\\]/g,'\\$&')));
});

test('the cell inspector offers movement through the gate and an open breach',()=>{
 const s=structuredClone(home);
 const gate=s.walls.find(w=>s.map.terrain[w.cell.y*s.map.width+w.cell.x]==='road').cell;
 const wall=s.walls.find(w=>w.cell.y===gate.y+1);
 const inspect=cell=>describe(s,{kind:'cell',cell});
 assert.match(inspect(wall.cell).title,/непроходимая клетка/);
 assert.equal(inspect(wall.cell).command,null);
 assert.equal(inspect(gate).command,'Команда движения: !'+formatCoordinate(gate));
 wall.hp=0;
 assert.equal(inspect(wall.cell).command,'Команда движения: !'+formatCoordinate(wall.cell));
});

test('fractional enemy HP renders with a Russian decimal comma and whole HP stays whole',async()=>{
 const {h,sockets}=await live();let seq=10;const push=mutate=>sockets[0].frame(frameOf(td,++seq,mutate));
 push(s=>{s.enemies.find(e=>e.id==='enemy_fighter').hp=37.5;});h.render(0);
 clickObject(h,'Боец');assert.match(inspectorText(h),/HP 37,5 \/ 40/);
 push(s=>{s.enemies.find(e=>e.id==='enemy_fighter').hp=30;});h.render(0);
 assert.match(inspectorText(h),/HP 30 \/ 40/);
});

test('ticket 2.1 task wording is rendered from the DTO',async()=>{
 const errors=[];const {h,sockets}=await live({console:{error:(...args)=>errors.push(args),log(){},warn(){}}});let seq=10;
 const withTask=task=>frameOf(home,++seq,s=>{s.players.find(p=>p.id==='p_hero').task=task;});
 const ira=()=>h.elements.get('roster').children.find(r=>r.dataset.playerId==='p_hero');
 sockets[0].frame(withTask({id:'task_st',kind:'train',targetCell:{x:5,y:5},targetId:null,startedGameMs:0,dueGameMs:null,progress:0}));
 assert.match(ira().textContent,/тренировка · путь к станции/);
 ira().emit('click');assert.match(inspectorText(h),/Тренировка/);assert.match(inspectorText(h),/путь к станции/);
 sockets[0].frame(withTask({id:'task_st',kind:'train',targetCell:{x:5,y:5},targetId:null,startedGameMs:0,dueGameMs:10000,progress:.4}));
 assert.match(inspectorText(h),/40%/);assert.doesNotMatch(ira().textContent,/путь к станции/);
 sockets[0].frame(withTask({id:'task_mv',kind:'move',targetCell:null,targetId:null,startedGameMs:0,dueGameMs:10000,progress:.4}));
 assert.match(ira().textContent,/движение/);assert.match(inspectorText(h),/Движение/);assert.deepEqual(errors,[]);
});
test('watchtower card: owner, the no-shooting rule and the occupant or the way in; no upgrade line',async()=>{
 const {playerName,number}=await moduleAt('web/inspector.ts');
 const cell=td.map.buildable.find(c=>!td.towers.some(t=>t.cell.x===c.x&&t.cell.y===c.y));
 const tower={...td.towers[0],id:'tower_watch',kind:'watchtower',cell,level:1,range:0,damage:0,intervalGameMs:1000,constructionRemainingGameMs:null,upgradeRemainingGameMs:null,effects:[],nextUpgrade:null,occupantId:'p_hero'};
 const s=structuredClone(td);s.towers=[...s.towers,tower];
 const card=describe(s,{kind:'tower',id:'tower_watch'}),coordinate=formatCoordinate(cell);
 assert.equal(card.title,'Башня «Сторожевая»');
 const heroRange=number(s.players.find(p=>p.id==='p_hero').combat.rangeCells*1.5);
 assert.deepEqual(card.lines,['Владелец: '+playerName(s,'p_hero'),'Сама не стреляет · герой внутри бьёт своим оружием: дальность ×1,5, урон ×2,1','Дальность '+heroRange+' кл.','Внутри: '+playerName(s,'p_hero')]);
 assert.equal(card.command,'Залезть в Discord: !залезть '+coordinate);
 const empty=structuredClone(s);delete empty.towers.at(-1).occupantId;empty.towers.at(-1).ownerId='p_hero';
 const free=describe(empty,{kind:'tower',id:'tower_watch'});
 assert.equal(free.lines[2],'Дальность с оружием владельца: '+heroRange+' кл.');assert.equal(free.lines[3],'Свободна — !залезть '+coordinate);assert.equal(free.lines.length,4);
 const orphan=structuredClone(empty);orphan.towers.at(-1).ownerId='p_nobody';
 const nobody=describe(orphan,{kind:'tower',id:'tower_watch'});assert.equal(nobody.lines.length,3);assert.equal(nobody.lines[2],'Свободна — !залезть '+coordinate);
 assert.ok(!free.lines.some(line=>/Улучш|Уровень|Следующий/.test(line)));
});
