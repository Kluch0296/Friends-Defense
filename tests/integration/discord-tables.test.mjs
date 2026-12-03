import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,mkdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {moduleAt,fixture,shopTeleport} from '../helpers.mjs';
const {table,layoutBlocks,TABLE_MAX_WIDTH,cell,planBuiltinPresentation,composeGeneratedResult,builtinDecision,bindPresentationLink,createEngine:createEngineForLink}=await moduleAt('tests/discord-exports.ts');
const {presentationCursors}=await moduleAt('src/application/presentation-cursor.ts');
const {SQLiteStore}=await moduleAt('src/infrastructure/sqlite-store.ts');
const {createEngine,gameplayDomains}=await moduleAt('tests/foundation-exports.ts');
const {loadGameConfig}=await moduleAt('src/domain/config.ts');
const {parseRussianCommand}=await moduleAt('src/adapters/command-parser.ts');
const base=JSON.parse(readFileSync('config/game.json','utf8')),config=loadGameConfig(base);
const supported=new Set(['join','leave','help','status','inventory','shop','move','set-anchor','cancel','set-role','buy']);
const len=text=>[...text].length;

// Returns the number of fence lines and the text lines that sit inside code blocks.
function fences(page){
 const blocks=[];let open=false,count=0;
 for(const line of page.split('\n')){if(line==='```'){count++;open=!open;continue;}if(open)blocks.push(line);}
 return {count,blocks};
}

// Renders the shop reply through the real planner and composer. The decision carries builtin provenance, so the planner accepts it.
function shopPages(world,player,cfg=config){
 const decision=builtinDecision({ok:true,code:'OK',message:'',data:{}});
 const plan=planBuiltinPresentation(decision,world,player,{type:'shop'},cfg,supported,null);
 assert.ok(plan);
 const {result}=composeGeneratedResult({ok:true,code:'OK',message:'',data:{}},plan,0,false);
 return result.data.textPages;
}

// A real engine gives a joined player; the phase and deployment are then edited on copies, which the planner reads without committing.
async function joinedWorld(){
 const file=join(fixture(),'world.sqlite');let wall=1000000;const clock={wallNow:()=>wall,monotonicNow:()=>0};
 const store=new SQLiteStore(file),engine=await createEngine({store,config,clock,testMode:true,domains:gameplayDomains()});
 const before=store.load().checkpoint.world;
 wall+=300;
 const command=parseRussianCommand('!старт',36,26);
 await engine.dispatch({kind:'simulator',actorId:'sim:a',commandId:'sim:join',receivedWallMs:wall},command);
 const joined=store.load().checkpoint.world;
 await engine.close();
 return {before,joined};
}

test('table: columns are padded to the widest cell, numbers right-aligned, separator matches the head width',()=>{
 const t=table({head:['A','B'],right:[1]},[['x','1'],['yy','22']]);
 assert.equal(t.head,'A  |  B');
 assert.equal(t.sep,'---+---');
 assert.deepEqual(t.rows,['x  |  1','yy | 22']);
});

test('table: cell replaces a backtick, collapses whitespace and keeps NFC text',()=>{
 assert.equal(cell('a`b'),'aˋb');
 assert.equal(cell('  a \n\t b  '),'a b');
 assert.equal(cell('ё'),'ё');
});

test('table: returns null when any line would be wider than the phone limit',()=>{
 assert.equal(TABLE_MAX_WIDTH,43);
 assert.equal(table({head:['Название'],right:[]},[['x'.repeat(50)]]),null);
 assert.notEqual(table({head:['Название'],right:[]},[['x'.repeat(20)]]),null);
});

test('layoutBlocks: a long table split over small pages keeps balanced fences, repeats the header, loses and duplicates no row',()=>{
 const rows=Array.from({length:40},(_,i)=>['item'+String(i).padStart(2,'0'),String(i*7)]);
 const t=table({head:['Имя','Число'],right:[1]},rows);
 assert.ok(t);
 const max=160;
 const pages=layoutBlocks(['Заголовок',t,'Хвост'],max);
 assert.ok(pages.length>1);
 for(const page of pages)assert.ok(page.length<=max,page);
 const seen=[];
 for(const page of pages){
  const lines=page.split('\n');
  assert.equal(lines.filter(line=>line==='```').length%2,0,page);
  // Every fence that opens a block is followed by the header and the separator row.
  for(let i=0;i<lines.length;i++)if(lines[i]==='```'&&lines[i+1]!=='```'&&lines[i+1]===t.head)assert.equal(lines[i+2],t.sep,page);
  seen.push(...lines.filter(line=>line.startsWith('item')));
 }
 assert.deepEqual(seen,t.rows);
 assert.equal(pages[0].split('\n')[0],'Заголовок');
 assert.equal(pages.at(-1).split('\n').at(-1),'Хвост');
});

test('layoutBlocks: a table row that cannot fit even alone on an empty page throws',()=>{
 const t=table({head:['A'],right:[]},[['x'.repeat(30)]]);
 assert.ok(t);
 assert.throws(()=>layoutBlocks([t],20),/GENERATED_FIELD_TOO_LARGE/u);
});

test('shop wrong phase: all offers across pages, every code line within 43 characters',async()=>{
 const {joined}=await joinedWorld();
 const world=structuredClone(joined);world.phase='td-build';
 const pages=shopPages(world,world.players[0]);
 const page=pages.join('\n');
 for(const part of pages){const {count,blocks}=fences(part);assert.equal(count%2,0);assert.ok(part.length<=1900);for(const line of blocks)assert.ok(len(line)<=43,line);}
 for(const line of page.split('\n'))if(line!=='```')assert.ok(len(line)<=1900,line);
 const lines=page.split('\n');
 assert.equal(lines[0].startsWith('**Магазин** · монеты '),true,lines[0]);
 assert.ok(lines.some(line=>line.includes('в подготовке и обороне героев. Герой сам подойдёт к лавке')&&line.includes('`!купить аптечка 15`')));
 assert.ok(lines.includes('Сейчас покупка недоступна: не та фаза (сейчас Строительство TD).'));
 assert.ok(lines.includes('Цена: монеты/руда.'));
 for(const text of ['броня','аптечка','75/2','1260/28','→2','96/3','рельсотрон','входящий урон −15%','Башни: максимум 3 уровня','Строятся в подготовке и обороне героев.'])assert.ok(page.includes(text),text);
 assert.match(page,/рельсотрон +\| +20 +\| +9800\/210/u);
 assert.match(page,/рельсотрон +\| +13 +\| +4 с/u);
 assert.ok(page.includes('Луч проходит до края карты и после анимации поражает всех врагов на линии.'));
});

test('shop towers: a tower whose upgrade durations differ lists every duration on its line',async()=>{
 const {joined}=await joinedWorld();
 const world=structuredClone(joined);world.phase='td-build';
 // resolveCatalogs gives every level the same duration, so the case is built on a copy of the resolved catalog.
 const raw=structuredClone(config);
 raw.catalogs.towers[0].levels[1].upgradeDurationGameMs=4000;
 const page=shopPages(world,world.players[0],raw).join('\n');
 const line=page.split('\n').find(l=>l.startsWith('Башни: '));
 assert.ok(line&&line.includes(raw.catalogs.towers[0].name+' — максимум 3 ур., стройка 8 с, улучшения 2/4 с'),page);
});

test('shop with a game link: the link line comes first, then the shop title',async()=>{
 const {joined}=await joinedWorld();
 const world=structuredClone(joined);
 const lines=replyPages(world,world.players[0],{type:'shop'})[0].split('\n');
 assert.equal(lines[0],'Игра: http://127.0.0.1:18084');
 assert.ok(lines[1].startsWith('**Магазин** · монеты '),lines[1]);
});

test('shop preparation with a live deployed player: status lines for buyable and skill-locked items, no unavailable header',async()=>{
 const {joined}=await joinedWorld();
 const world=structuredClone(joined);world.phase='preparation';
 const player=world.players[0];player.deployed=true;player.lifeState='alive';
 const {cell}=world.map.stations.find(station=>station.kind==='shop');
 player.position={x:cell.x+.5,y:cell.y+.5};
 const pages=shopPages(world,player);
 const page=pages.join('\n');
 assert.ok(page.includes('Можно купить сейчас: '),page);
 assert.ok(!page.includes('Требуется стрельба'),page);assert.ok(page.includes('Ваши ранги: стрельба '),page);
 assert.ok(!page.includes('Сейчас покупка недоступна'),page);
 for(const page of pages){const {blocks}=fences(page);for(const line of blocks)assert.ok(len(line)<=43,line);}
});

test('shop with a medkit cost: legend names medkits and the row shows the third number',async()=>{
 const {joined}=await joinedWorld();
 const raw=structuredClone(base);
 raw.catalogs.shop.find(entry=>entry.id==='armor').cost.medkits=1;
 const cfg=loadGameConfig(raw);
 const world=structuredClone(joined);world.phase='td-build';
 const page=shopPages(world,world.players[0],cfg).join('\n');
 assert.ok(page.includes('Цена: монеты/руда/аптечки.'),page);
 assert.ok(page.includes('75/2/1'),page);
});

test('shop not joined: the hint to send !старт and the title without resources',async()=>{
 const {before}=await joinedWorld();
 const pages=shopPages(structuredClone(before),undefined);
 const lines=pages.join('\n').split('\n');
 assert.equal(lines[0],'**Магазин**');
 assert.ok(lines.includes('Купить можно после `!старт`.'),pages.join('\n'));
});

// Real engine with the game link bound; generated replies come back as data.textPages.
async function engineSession(){
 const file=join(fixture(),'world.sqlite');let wall=1000000;const clock={wallNow:()=>wall,monotonicNow:()=>0};
 // The link is bound per engine object, so the engine comes from the same export module that binds it.
 const store=new SQLiteStore(file),engine=await createEngineForLink({store,config,clock,testMode:true,domains:gameplayDomains()});
 bindPresentationLink(engine,'http://127.0.0.1:18084');
 // Fixture worlds persist between runs, so every command id carries a per-run token; a replayed receipt would return an old reply.
 const run=Date.now().toString(36)+Math.random().toString(36).slice(2);
 const say=(text,id)=>{wall+=300;return engine.dispatch({kind:'simulator',actorId:'sim:a',commandId:'sim:'+run+':'+id,receivedWallMs:wall},parseRussianCommand(text,36,26));};
 return {store,engine,say};
}

test('game link only on help, status, inventory and shop replies; a short builtin reply has none',async()=>{
 const s=await engineSession();
 try{
  await s.say('!старт','link-join');
  const role=await s.say('!оборона','link-role');
  assert.equal((role.data?.textPages??[role.message]).join('\n'),'Роль изменена: оборона.');
  const status=await s.say('!статус','link-status');
  assert.ok(status.data.textPages[0].startsWith('Игра: http://127.0.0.1:18084\n'),status.data.textPages[0]);
 }finally{await s.engine.close();}
});

test('help for config/game.json fits in one reply: no paging lines',async()=>{
 const s=await engineSession();
 try{
  await s.say('!старт','help-join');
  const help=await s.say('!помощь','help-cmd');
  const text=(help.data?.textPages??[help.message]).join('\n');
  assert.ok(text.startsWith('Игра: http://127.0.0.1:18084\n'),text);
  assert.doesNotMatch(text,/Всего записей/u);
  assert.doesNotMatch(text,/Список завершён/u);
  assert.match(text,/Рельсотрон.*до 13 кл.*раз в 4 с/u);
  assert.match(text,/9800\/210.*стрельба 20/iu);
 }finally{await s.engine.close();}
});

test('inventory of 1000 items: the first reply has paging lines and no new-list note; a membership change adds it',async()=>{
 const {joined}=await joinedWorld();
 const world=structuredClone(joined),p=world.players[0];
 const template=world.items.find(i=>i.ownerId===p.id);
 assert.ok(template);
 for(let n=0;n<1000;n++)world.items.push({...structuredClone(template),id:'bulk_'+String(n).padStart(4,'0'),starter:false,location:{kind:'inventory'}});
 const decision=builtinDecision({ok:true,code:'OK',message:'',data:{}});
 const plan=planBuiltinPresentation(decision,world,p,{type:'inventory'},config,supported,'http://127.0.0.1:18084');
 assert.ok(plan);
 const total=plan.records.length;
 const base={ok:true,code:'OK',message:'',data:{}};
 const cursors=presentationCursors();
 const ids=plan.records.map(r=>r.category+'\0'+r.id);
 const first=cursors.preview('actor','inventory',ids);
 assert.equal(first.changed,false);
 const composed=composeGeneratedResult(base,plan,first.start,first.changed);
 const shown=composed.result.data.textPages.join('\n');
 assert.match(shown,new RegExp('Всего предметов: '+total+'\\. Показано 1–\\d+ из '+total+'\\.'));
 assert.match(shown,/Для продолжения повторите !инвентарь\./u);
 assert.doesNotMatch(shown,/Новый список/u);
 first.committed(composed.next);
 const changed=cursors.preview('actor','inventory',[...ids,'inventory\0extra']);
 assert.equal(changed.changed,true);
 assert.equal(changed.start,0);
 const reset=composeGeneratedResult(base,plan,changed.start,changed.changed).result.data.textPages.join('\n');
 assert.match(reset,/Новый список: начало после запуска, изменения или сброса\./u);
});

test('help as rules: rows in the rules order, every code line within 43, notes as the reply shows them for a joined deployed player',async()=>{
 const s=await engineSession();
 try{
  await s.say('!старт','rules-join');
  const help=await s.say('!помощь','rules-help');
  const pages=help.data.textPages;
  assert.ok(pages.length<=8);
  for(const page of pages){assert.ok(len(page)<=1900,page);const {count,blocks}=fences(page);assert.equal(count%2,0);for(const line of blocks)assert.ok(len(line)<=43,line);}
  const lines=pages.join('\n').split('\n');
  const keys=lines.filter(line=>/^\S+ +\| +(—|маг\.|\d+\/\d+(?:\/\d+)?|[^ ]+) +\| /u.test(line)&&!line.startsWith('Команда')).map(line=>line.split(' ')[0]);
  assert.deepEqual(keys,['старт','отмена','тир','выносливость','медицина','руда','купить','идти','аптечка','лечиться','мороз','улучшить','баррикада','ремонт','помочь','лечить','подобрать'],pages.join('\n'));
  for(const expected of [
   'Цена: монеты/руда/аптечки; «—» — бесплатно; «маг.» — по предмету, типу или уровню, см. `!магазин`. Время — с игры. Фазы: П — подготовка, С — строительство TD, Ш — штурм TD, О — оборона героев.',
   'Названия: старт — Войти; тир — Тренировка стрельбы; выносливость — Тренировка выносливости; медицина — Тренировка медицины; руда — Добыча руды; мороз — Башня; баррикада — Укрепление.',
   'Выход: тир — прогресс навыка и 20 XP за новый ранг; выносливость — прогресс навыка и 20 XP за новый ранг; медицина — прогресс навыка и 20 XP за новый ранг; руда — монеты 15, руда 3, аптечки 0.',
   'Дальность в момент действия (расстояние до цели ≤ 1 кл.): тир, выносливость, медицина, руда, мороз, улучшить, баррикада, ремонт, помочь, лечить, подобрать.',
   'Здоровье: аптечка — восстанавливает 100 HP базово и ещё 5% от базы за ранг медицины; помочь — восстанавливает 30% HP; лечить — восстанавливает 150 HP базово и ещё 5% от базы за ранг медицины.',
   'Скорость ремонта: За цикл восстанавливается до 188 HP в подготовке и до 38 HP в обороне героев.',
   'Ограничения: помочь — максимум 2 за волну.',
   '* помочь: базовое время 8 с игры; медик 5 с; скидка за ранг медицины 0.1 с, минимум 3 с; +2 с за каждую прежнюю помощь этому герою в волне.',
   'Доступно по правилам: старт, отмена, тир, выносливость, медицина, руда, купить, идти, аптечка, лечиться, баррикада, ремонт, лечить.',
   'Действие недоступно в текущей фазе: мороз, улучшить, помочь, подобрать.',
  ])assert.ok(lines.includes(expected),expected+'\n'+lines.join('\n'));
  const reference=lines.join('\n');
  for(const expected of ['!аптечка','!лечиться','Остановка по !отмена','!купить аптечка 15','!ремонт','!огонь Р10-Р13','!баррикада К13','!улучшить К13','ближайшую достижимую сумку','без прерывания текущего задания','купить — герой подойдёт к лавке и купит товар']){
   assert.ok(reference.includes(expected),expected+'\n'+reference);
  }
  assert.doesNotMatch(reference,/!использовать аптечка|!укрепление баррикада|!башня мороз/u);
 }finally{await s.engine.close();}
});

test('help before !старт: the unjoined group lists the rules that do not need a joined hero',async()=>{
 const s=await engineSession();
 try{
  const help=await s.say('!помощь','rules-unjoined');
  const lines=help.data.textPages.join('\n').split('\n');
  const line=lines.find(l=>l.startsWith('Сначала отправьте !старт: '))??'';
  assert.ok(line.slice('Сначала отправьте !старт: '.length).replace(/\.$/u,'').split(', ').includes('тир'),line);
 }finally{await s.engine.close();}
});

test('sample pages are written only when DISCORD_TABLES_SAMPLE_DIR is set',async()=>{
 const dir=process.env.DISCORD_TABLES_SAMPLE_DIR;
 if(!dir)return;
 mkdirSync(dir,{recursive:true});
 const {joined}=await joinedWorld();
 const wrong=structuredClone(joined);wrong.phase='td-build';
 writeFileSync(join(dir,'shop-wrong-phase.md'),shopPages(wrong,wrong.players[0]).join('\n')+'\n');
 const prep=structuredClone(joined);prep.phase='preparation';prep.players[0].deployed=true;prep.players[0].lifeState='alive';
 writeFileSync(join(dir,'shop-preparation.md'),shopPages(prep,prep.players[0]).join('\n')+'\n');
});

// Renders the inventory reply through the real planner and composer, page by page, as the adapter sends it.
function inventoryPages(world,player,cfg=config,link='http://127.0.0.1:18084'){
 const decision=builtinDecision({ok:true,code:'OK',message:'',data:{}});
 const plan=planBuiltinPresentation(decision,world,player,{type:'inventory'},cfg,supported,link);
 assert.ok(plan);
 const replies=[];let start=0;
 for(let guard=0;guard<50;guard++){const c=composeGeneratedResult({ok:true,code:'OK',message:'',data:{}},plan,start,false);replies.push(...c.result.data.textPages);if(!c.next)break;start=c.next;}
 return replies;
}

test('inventory as a table: every code line within 43, a numbered id line per item, legend, starter and owner lines',async()=>{
 const {joined}=await joinedWorld();
 const world=structuredClone(joined),p=world.players[0];
 const mine=world.items.filter(i=>i.ownerId===p.id);
 assert.ok(mine.length>0);
 const pages=inventoryPages(world,p);
 assert.equal(pages.length,1);
 const page=pages[0],lines=page.split('\n');
 for(const line of fences(page).blocks)assert.ok(len(line)<=43,line);
 assert.equal(lines[0],'Игра: http://127.0.0.1:18084');
 assert.ok(lines[1].startsWith('**Инвентарь** · монеты '),lines[1]);
 for(const item of mine)assert.equal(lines.filter(l=>l.startsWith('№')&&l.includes('`'+item.id+'`')).length,1,item.id);
 assert.ok(lines.includes('Владелец — вы, если не указано иное.'));
 if(mine.some(i=>i.starter))assert.ok(lines.includes('* стартовый, цена продажи 0.'));
});

test('inventory as a table: a rescued item of another owner names that owner on its id line and the carried group in the legend',async()=>{
 const {joined}=await joinedWorld();
 const world=structuredClone(joined),p=world.players[0];
 world.items.push({id:'foreign_item_1',ownerId:'p_other',catalogId:'pistol',condition:50,starter:false,location:{kind:'rescued',carrierId:p.id}});
 const lines=inventoryPages(world,p).join('\n').split('\n');
 assert.ok(lines.some(l=>l.startsWith('№')&&l.includes('`foreign_item_1`')&&l.endsWith(' — владелец ID `p_other` · p_other (чужой груз)')),lines.join('\n'));
 assert.ok(lines.some(l=>l.startsWith('Место: ')&&l.includes('груз — переносимый груз')),lines.join('\n'));
});

test('inventory: a backtick in the owner name does not change the code spans of the id line',async()=>{
 const {joined}=await joinedWorld();
 const world=structuredClone(joined),p=world.players[0];
 world.players.push({...structuredClone(p),id:'p_other',name:'Ко`ля'});
 world.items.push({id:'foreign_item_2',ownerId:'p_other',catalogId:'pistol',condition:50,starter:false,location:{kind:'rescued',carrierId:p.id}});
 const lines=inventoryPages(world,p).join('\n').split('\n');
 const line=lines.find(l=>l.startsWith('№')&&l.includes('`foreign_item_2`'));
 assert.ok(line,lines.join('\n'));
 assert.ok(line.endsWith(' — владелец ID `p_other` · Коˋля (чужой груз)'),line);
 assert.equal(line.split('`').length-1,4,line);
});

test('inventory as a table: a name too wide for the table falls back to the text lines of its items, with no table row for them',async()=>{
 const {joined}=await joinedWorld();
 const world=structuredClone(joined),p=world.players[0];
 const item=world.items.find(i=>i.ownerId===p.id);
 const raw=structuredClone(base);
 raw.gear.items.find(g=>g.id===item.catalogId).name='Я'.repeat(40);
 const page=inventoryPages(world,p,loadGameConfig(raw)).join('\n');
 assert.ok(page.includes('· ID '+item.id+' ·'),page);
 assert.ok(!page.split('\n').some(l=>l.startsWith('№')&&l.includes('`'+item.id+'`')),page);
});

test('inventory as a table: 120 items over several replies; every item id appears once in a numbered line, pages fit and fences balance',async()=>{
 const {joined}=await joinedWorld();
 const world=structuredClone(joined),p=world.players[0];
 const template=world.items.find(i=>i.ownerId===p.id);
 for(let n=0;n<120;n++)world.items.push({...structuredClone(template),id:'bulk_'+String(n).padStart(3,'0'),starter:false,location:{kind:'inventory'}});
 const replies=inventoryPages(world,p);
 assert.ok(replies.length>1);
 for(const page of replies){assert.ok(len(page)<=1900,page);assert.equal(page.split('\n').filter(l=>l==='```').length%2,0,page);}
 const lines=replies.join('\n').split('\n');
 for(const item of world.items.filter(i=>i.ownerId===p.id))assert.equal(lines.filter(l=>l.startsWith('№')&&l.includes('`'+item.id+'`')).length,1,item.id);
});

// Renders a reply of the given command through the real planner and composer, page by page, as the adapter sends it.
function replyPages(world,player,command,decision=builtinDecision({ok:true,code:'OK',message:'',data:{}}),cfg=config,link='http://127.0.0.1:18084'){
 const plan=planBuiltinPresentation(decision,world,player,command,cfg,supported,link);
 assert.ok(plan);
 const replies=[];let start=0;
 for(let guard=0;guard<50;guard++){const c=composeGeneratedResult({ok:decision.ok,code:decision.code,message:'',data:{}},plan,start,false);replies.push(...c.result.data.textPages);if(!c.next)break;start=c.next;}
 return replies;
}
// A key|value status row: "Опыт         |    0/100" has exactly two cells and the trimmed key and value.
const statusRow=(text,key,value)=>text.split('\n').some(l=>{const cells=l.split('|');return cells.length===2&&cells[0].trim()===key&&cells[1].trim()===value;});

test('status as a key|value table: rows as the reply shows them, every code line within 43, text lines after the table in order',async()=>{
 const {joined}=await joinedWorld();
 const world=structuredClone(joined);world.phase='preparation';
 const p=world.players[0];p.deployed=true;p.lifeState='alive';
 const pages=replyPages(world,p,{type:'status'});
 assert.equal(pages.length,1);
 const page=pages[0],lines=page.split('\n');
 for(const line of fences(page).blocks)assert.ok(len(line)<=43,line);
 assert.equal(lines[0],'Игра: http://127.0.0.1:18084');
 assert.equal(lines[1],'**Статус** · '+p.name);
 assert.ok(statusRow(page,'Уровень','1'),page);
 assert.ok(statusRow(page,'Опыт',p.xp+'/'+config.progression.nextLevelXpFactor*p.level),page);
 assert.ok(statusRow(page,'HP',p.hp+'/'+p.maxHp),page);
 assert.ok(statusRow(page,'Состояние','жив'),page);
 assert.ok(statusRow(page,'Монеты',String(p.resources.coins)),page);
 assert.ok(!page.includes('Рационы'),page);
 assert.ok(!page.includes('Ресурсы:'),page);
 const order=['Открытия: ','Фаза: Подготовка. Роль: ','Активность: ','События: подробности хранятся только для последних 200 событий.','Развёртывание: на поле.'].map(s=>lines.findIndex(l=>l.startsWith(s)));
 for(const at of order)assert.ok(at>0,order.join(','));
 assert.deepEqual([...order].sort((a,b)=>a-b),order);
});

test('status: a name with a backtick stays readable in the title and does not change the fence count',async()=>{
 const {joined}=await joinedWorld();
 const world=structuredClone(joined);const p=world.players[0];
 p.name='Ира`';
 const page=replyPages(world,p,{type:'status'})[0];
 assert.ok(page.split('\n').includes('**Статус** · Ираˋ'),page);
 assert.equal(page.split('\n').filter(l=>l==='```').length%2,0,page);
});

test('status refusal (hero not alive): the refusal once, the status table, and the rule line',async()=>{
 const {joined}=await joinedWorld();
 const world=structuredClone(joined);const p=world.players[0];
 p.lifeState='hospitalized';p.hp=0;
 const decision=builtinDecision({ok:false,code:'NOT_ALIVE',message:'Действие требует живого героя.',data:{}});
 const page=replyPages(world,p,{type:'set-role',role:'defense'},decision)[0];
 assert.equal(page.split('Прежняя задача и ресурсы сохранены.').length-1,1,page);
 assert.ok(statusRow(page,'Состояние','госпитализирован'),page);
 for(const line of fences(page).blocks)assert.ok(len(line)<=43,line);
 assert.ok(page.includes('**Статус** · '),page);
});

test('refusal: the specific reason, the retained-task sentence, the selection and one short rule line; no availability repetition',async()=>{
 const {joined}=await joinedWorld();
 const world=structuredClone(joined);world.phase='preparation';
 const p=world.players[0];p.deployed=true;p.lifeState='alive';
 const decision=builtinDecision({ok:false,code:'WRONG_PHASE',message:'Действие недоступно; проверьте фазу, уровень, открытие и время восстановления. Сейчас: Подготовка; доступно: Строительство TD, Штурм TD. Прежняя задача сохранена.',data:{}});
 const page=replyPages(world,p,{type:'build-tower',kind:'frost',cell:{x:12,y:13}},decision)[0];
 const lines=page.split('\n');
 assert.equal(lines[0],'Действие недоступно; проверьте фазу, уровень, открытие и время восстановления. Сейчас: Подготовка; доступно: Строительство TD, Штурм TD.',page);
 assert.equal(lines[1],'Прежняя задача и ресурсы сохранены.',page);
 assert.ok(lines[2].startsWith('Выбрано: Мороз · цена монеты '),page);
 assert.ok(lines[3].startsWith('Правило «'+config.catalogs.actions.find(a=>a.commandType==='build-tower').name+'» `!мороз'),page);
 assert.ok(lines[3].endsWith('· 8 с игры · фазы: Строительство TD, Штурм TD · расстояние до цели ≤ 1 кл.'),page);
 assert.equal(lines.length,4,page);
 assert.equal(page.split('\n').some(l=>l.endsWith('Действие недоступно в текущей фазе.')),false,page);
 assert.equal(page.split('Прежняя задача и ресурсы сохранены.').length-1,1,page);
});

async function moveFixtureToShop(engine,wall,id){
 const frame=engine.publicSnapshot();
 const result=await engine.dispatch({kind:'admin',actorId:'admin',commandId:'admin:'+id,receivedWallMs:wall,expected:{mapId:frame.map.id,phaseId:frame.run.phaseId}},shopTeleport(frame));
 assert.equal(result.ok,true,result.message);
}

// Runs a short command sequence through the real engine (test mode) and returns each result as the engine gives it.
async function engineResults(texts,cfg=config){
 const file=join(fixture(),'world.sqlite');let wall=1000000;const clock={wallNow:()=>wall,monotonicNow:()=>0};
 const store=new SQLiteStore(file),engine=await createEngine({store,config:cfg,clock,testMode:true,domains:gameplayDomains()});
 const out=[];
 try{for(const [i,text] of texts.entries()){wall+=300;out.push(await engine.dispatch({kind:'simulator',actorId:'sim:a',commandId:'sim:'+i,receivedWallMs:wall},parseRussianCommand(text,36,26)));if(text==='!старт')await moveFixtureToShop(engine,wall,'shop');}}
 finally{await engine.close();}
 return out;
}

test('refusal: a not-deployed hero hears the deployment reason once; the rule line does not repeat it',async()=>{
 const {joined}=await joinedWorld();
 const world=structuredClone(joined);world.phase='td-build';
 const p=world.players[0];p.deployed=false;p.lifeState='alive';
 const decision=builtinDecision({ok:false,code:'NOT_DEPLOYED',message:'Герой ждёт развёртывания. Прежняя задача сохранена.',data:{}});
 const page=replyPages(world,p,{type:'build-tower',kind:'frost',cell:{x:12,y:13}},decision)[0];
 const lines=page.split('\n');
 assert.ok(lines.includes('Герой ждёт развёртывания.'),page);
 const rule=lines.find(l=>l.startsWith('Правило «'));
 assert.ok(rule,page);
 assert.ok(!rule.includes('Герой пока не развёрнут на поле.'),rule);
});

test('refusal: a generic refusal keeps the capability sentence on the rule line',async()=>{
 const {joined}=await joinedWorld();
 const world=structuredClone(joined);world.phase='td-build';
 const p=world.players[0];p.deployed=true;p.lifeState='alive';
 const decision=builtinDecision({ok:false,code:'CAPABILITY_UNAVAILABLE',message:'Действие недоступно; проверьте фазу, уровень, открытие и время восстановления. Прежняя задача сохранена.',data:{}});
 const page=replyPages(world,p,{type:'build-tower',kind:'frost',cell:{x:12,y:13}},decision)[0];
 const rule=page.split('\n').find(l=>l.startsWith('Правило «'));
 assert.ok(rule&&rule.endsWith(' Команда распознана; игровой обработчик ещё не подключён.'),page);
});

// Help pages through the real planner and composer, as replyPages does for the other replies.
function helpPages(world,player,cfg=config){
 const decision=builtinDecision({ok:true,code:'OK',message:'',data:{}});
 const plan=planBuiltinPresentation(decision,world,player,{type:'help'},cfg,supported,null);
 assert.ok(plan);
 const replies=[];let start=0;
 for(let guard=0;guard<50;guard++){const c=composeGeneratedResult({ok:true,code:'OK',message:'',data:{}},plan,start,false);replies.push(...c.result.data.textPages);if(!c.next)break;start=c.next;}
 return replies;
}

test('help: a configured action syntax that the fixed syntax lines do not print gets a note; the default config gets none',async()=>{
 const {joined}=await joinedWorld();
 const world=structuredClone(joined);const p=world.players[0];
 assert.ok(!helpPages(world,p).join('\n').includes('Синтаксис: '));
 const raw=structuredClone(config);
 raw.catalogs.actions.find(a=>a.commandType==='mine').syntax='!добыча';
 const text=helpPages(world,p,raw).join('\n');
 assert.ok(text.split('\n').some(l=>l.startsWith('Синтаксис: ')&&l.includes('`!добыча`')),text);
});

const pistolPrice=config.catalogs.shop.find(offer=>offer.id==='pistol').cost.coins;
const duplicatePistolConfig=loadGameConfig({...base,starter:{...base.starter,coins:2*pistolPrice}});

test('equip ambiguity: one copyable id per line under the heading, the retained-task sentence last',async()=>{
 const [,,,,ambiguous]=await engineResults(['!старт','!купить пистолет','!оружие пистолет','!купить пистолет','!оружие пистолет'],duplicatePistolConfig);
 assert.equal(ambiguous.code,'AMBIGUOUS_TARGET');
 const lines=ambiguous.message.split('\n'),ids=ambiguous.data.targets.map(t=>t.id);
 assert.equal(ids.length,2);
 assert.equal(lines[0],'Подходят несколько своих предметов; укажите ID:');
 assert.deepEqual(lines.slice(1,-1),ids.map(id=>'`'+id+'`'));
 assert.equal(lines.at(-1),'Прежняя задача и ресурсы сохранены.');
 assert.equal(ambiguous.message.includes('```'),false);
});

test('buy of armor: the id in backticks and equipped at once',async()=>{
 const [,armor]=await engineResults(['!старт','!купить броня']);
 assert.equal(armor.code,'PURCHASED');
 const id=armor.data.itemId;
 assert.ok(id,armor.message);
 assert.ok(armor.message.includes('(ID `'+id+'`)'),armor.message);
 assert.ok(armor.message.includes('Экипировано сразу.'),armor.message);assert.equal(armor.message.includes('!экипировать '),false,armor.message);
 assert.equal(armor.message.includes('```'),false);
});

test('paging: an unexpected error after the first record is rethrown; a GENERATED_ error only ends the page',()=>{
 const records=[{category:'a',id:'1',fields:['первая']},{category:'a',id:'2',fields:['вторая']}];
 const planWith=error=>({summary:'s',header:[],footer:[],records,kind:'shop',repeat:'!магазин',render:shown=>{if(shown.length>1)throw error;return shown.map(r=>r.fields[0]);}});
 assert.throws(()=>composeGeneratedResult({ok:true,code:'OK',message:'',data:{}},planWith(new TypeError('boom')),0,false),TypeError);
 const {result,next}=composeGeneratedResult({ok:true,code:'OK',message:'',data:{}},planWith(new Error('GENERATED_FIELD_TOO_LARGE')),0,false);
 assert.equal(next,1);
 assert.ok(result.data.textPages.join('\n').includes('первая'));
 assert.ok(!result.data.textPages.join('\n').includes('вторая'));
});

// Sample replies for the review: each run is a fresh engine (test mode, presentation link bound) fed with command texts; the hero is named Ира.
async function sampleRun(texts,cfg=config){
 const file=join(fixture(),'world.sqlite');let wall=1000000;const clock={wallNow:()=>wall,monotonicNow:()=>0};
 // The link is bound per engine object, so the engine comes from the export module that binds it.
 const store=new SQLiteStore(file),engine=await createEngineForLink({store,config:cfg,clock,testMode:true,domains:gameplayDomains()});
 bindPresentationLink(engine,'http://127.0.0.1:18084');
 const run=Date.now().toString(36)+Math.random().toString(36).slice(2),out=[];
 try{for(const [i,text] of texts.entries()){wall+=300;const command=parseRussianCommand(text,36,26);out.push(await engine.dispatch({kind:'simulator',actorId:'sim:a',commandId:'sim:'+run+':'+i,receivedWallMs:wall},text==='!старт'?{...command,displayName:'Ира'}:command));if(text==='!старт')await moveFixtureToShop(engine,wall,'shop');}}
 finally{await engine.close();}
 return out;
}
const samplePage=result=>(result.data?.textPages??[result.message]).join('\n')+'\n';

test('sample replies are written only when DISCORD_TABLES_SAMPLE_DIR is set',async()=>{
 const dir=process.env.DISCORD_TABLES_SAMPLE_DIR;
 if(!dir)return;
 mkdirSync(dir,{recursive:true});
 const main=await sampleRun(['!старт','!купить броня','!экипировать броня','!помощь','!инвентарь','!статус','!башня мороз К13']);
 const [,,,help,inventory,status,refusal]=main;
 assert.equal(refusal.code,'WRONG_PHASE',refusal.message);
 writeFileSync(join(dir,'help.md'),samplePage(help));
 writeFileSync(join(dir,'inventory.md'),samplePage(inventory));
 writeFileSync(join(dir,'status.md'),samplePage(status));
 writeFileSync(join(dir,'refusal-wrong-phase.md'),samplePage(refusal));
 // The ambiguity needs the starter pistol out of the equipped slot first; see the report.
 const ambiguity=await sampleRun(['!старт','!купить пистолет','!оружие пистолет','!купить пистолет','!оружие пистолет'],duplicatePistolConfig);
 assert.equal(ambiguity.at(-1).code,'AMBIGUOUS_TARGET',ambiguity.at(-1).message);
 writeFileSync(join(dir,'equip-ambiguous.md'),samplePage(ambiguity.at(-1)));
});
