import test from 'node:test';import assert from 'node:assert/strict';import {moduleAt} from '../helpers.mjs';
const m=await moduleAt('web/play-actions.ts');
const {mePlayer,panelActions,contextActions,moveHere,towerChoices,fortChoices,shopChoices,equipChoices,reasonText,loginNotice,newRequestId}=m;
// Minimal hand-built snapshot: only the fields the rules read.
const zero={coins:0,ore:0,medkits:0};
const same=(a,b)=>a.x===b.x&&a.y===b.y;
const WATER={x:2,y:2};
const PREP=['preparation'],TD=['td-build','td-assault'],ALL=['preparation','td-build','td-assault','hero-defense'];
const act=(type,phases,over={})=>({id:type,commandType:type,name:type,syntax:'',phases,lifeStates:['alive','wounded'],cost:zero,durationGameMs:null,cooldownGameMs:0,remainingCooldownGameMs:0,output:{resources:zero,xp:0,skillRanks:{}},interactionRangeCells:null,requiredLevel:1,requiredUnlock:null,maxLevel:null,maxPerWave:null,restoreHp:null,restoreHpRatio:null,available:true,unavailableCode:null,targets:[],...over});
const ACTIONS=[
 act('train',PREP,{id:'train-shooting',name:'Тренировка стрельбы',durationGameMs:5000,output:{resources:zero,xp:0,skillRanks:{shooting:1}}}),
 act('train',PREP,{id:'train-endurance',name:'Тренировка выносливости',durationGameMs:5000,output:{resources:zero,xp:0,skillRanks:{endurance:1}}}),
 act('train',PREP,{id:'train-medicine',name:'Тренировка медицины',durationGameMs:5000,output:{resources:zero,xp:0,skillRanks:{medicine:1}}}),
 act('mine',PREP,{name:'Добыча руды',durationGameMs:3000}),
 act('buy',PREP,{name:'Купить'}),
 act('use-consumable',ALL,{name:'Аптечка'}),
 act('build-tower',['preparation','td-build'],{name:'Башня'}),
 act('build-fort',PREP,{name:'Укрепление'}),
 act('upgrade-tower',TD,{name:'Улучшить'}),
 act('repair',ALL,{name:'Ремонт'}),
 act('revive',ALL,{name:'Помочь'}),
 act('heal',ALL,{name:'Лечить'}),
 act('pickup',ALL,{name:'Подобрать'}),
];
const hero=(over={})=>({id:'p_me',name:'Ира',level:1,xp:0,nextLevelXp:10,skills:{shooting:0,endurance:0,medicine:0,construction:0},unlocks:[],achievements:[],actions:ACTIONS,joined:true,deployed:true,activity:'active',lifeState:'alive',recoveryReady:false,hp:10,maxHp:10,position:{x:1,y:1},motionEpoch:0,anchor:null,defenseAnchor:null,role:'defense',task:null,weapon:null,inventory:[],rescuedItems:[],storedItems:[],combat:{weaponKind:null,damage:0,rangeCells:0,intervalGameMs:0,maxTargets:1,speedCellsPerGameSecond:1,incomingDamageMultiplier:1},resources:{coins:100,ore:0,medkits:0},bleedRemainingGameMs:null,hospitalRemainingWallMs:null,reviveCountThisWave:0,...over});
const map=(over={})=>({id:'m',kind:'camp',width:6,height:6,seed:null,generatorVersion:1,fingerprint:'f',terrain:Array.from({length:36},(_,i)=>i===14?'water':'grass'),walkable:Array.from({length:36},(_,i)=>({x:i%6,y:Math.floor(i/6)})).filter(c=>!same(c,WATER)),buildable:[],fortSlots:[],entryCells:[],routes:[],stations:[],...over});
const snapshot=(over={})=>({schemaVersion:1,sessionEpoch:'e',seq:1,serverWallMs:0,gameMs:0,fixedStepMs:100,speed:1,paused:false,pauseReasons:[],testMode:false,run:{id:'r',wave:1,waveId:'w',phase:'preparation',phaseId:'ph',phaseRemainingGameMs:null,phaseElapsedGameMs:0,leaksPending:0},map:map(),walls:[],core:{id:'core',mapId:'m',cell:{x:0,y:5},hp:10,maxHp:10},players:[hero()],enemies:[],towers:[],forts:[],bags:[],difficulty:{},stats:{},events:[],recentWaves:[],catalogs:{shop:[],towers:[],weapons:[],forts:[],actions:[],coordinateAlphabet:'abc'},...over});
const inPhase=(s,phase,over={})=>({...s,run:{...s.run,phase},...over});
const byKey=(rows,key)=>rows.find(r=>r.key===key);
const primaries=rows=>rows.filter(r=>r.primary);
function assertOnePrimary(rows){assert.ok(primaries(rows).length<=1,'two primaries: '+rows.map(r=>r.key).join(','));}

test('mePlayer finds the signed-in hero and returns null without an id', ()=>{
 const s=snapshot({players:[hero(),hero({id:'p_ally',name:'Вася'})]});
 assert.equal(mePlayer(s,'p_ally').name,'Вася');
 assert.equal(mePlayer(s,null),null);
 assert.equal(mePlayer(s,'p_missing'),null);
});

test('a player who has not joined sees only the join row', ()=>{
 const s=snapshot({players:[hero({joined:false})]});
 const expected=[{key:'join',label:'Вступить в отряд',detail:null,command:{type:'join'},available:true,reason:null,primary:true}];
 assert.deepEqual(panelActions(s,null),expected);
 assert.deepEqual(panelActions(s,hero({joined:false})),expected);
 assert.deepEqual(contextActions(s,hero({joined:false}),{kind:'cell',cell:{x:1,y:1}}),[]);
});

test('train and mine rows in preparation carry the cooldown reason', ()=>{
 const h=hero({actions:ACTIONS.map(a=>a.id==='train-shooting'?{...a,available:false,unavailableCode:'COOLDOWN',remainingCooldownGameMs:4500}:a)});
 const s=snapshot({players:[h]});
 const rows=panelActions(s,h);
 const shooting=byKey(rows,'train:shooting');
 assert.deepEqual(shooting,{key:'train:shooting',label:'Тренировка стрельбы',detail:'5 с',command:{type:'train',skill:'shooting'},available:false,reason:'перезарядка · 5 с'});
 assert.equal(byKey(rows,'train:endurance').available,true);
 assert.deepEqual(byKey(rows,'mine'),{key:'mine',label:'Добывать руду',detail:'3 с',command:{type:'mine'},available:true,reason:null});
 assert.equal(byKey(rows,'shop').open,'shop');
 assertOnePrimary(rows);
});

test('training and mining rows disappear outside preparation', ()=>{
 const h=hero();const s=inPhase(snapshot({players:[h]}),'td-build');
 const keys=panelActions(s,h).map(r=>r.key);
 assert.equal(keys.includes('mine'),false);assert.equal(keys.includes('train:shooting'),false);
});

test('the market row follows the town building and opens even with no ore to sell', ()=>{
 const h=hero();
 const town=snapshot({map:map({buildings:[{kind:'market',rect:{x:2,y:2,width:2,height:2},variant:0}]})});
 const expected={key:'market',label:'Рынок',detail:'›',command:null,open:'market',available:true,reason:null};
 assert.deepEqual(byKey(panelActions(town,h),'market'),expected);
 assert.deepEqual(byKey(panelActions(inPhase(town,'hero-defense'),h),'market'),expected);
 assert.equal(byKey(panelActions(snapshot(),h),'market'),undefined);
 const medkit=byKey(panelActions(town,h),'self-heal');
 assert.equal(medkit.label,'Лечиться');assert.deepEqual(medkit.command,{type:'self-heal-order'});
 assert.equal(medkit.available,false);assert.equal(medkit.reason,'нет аптечек');
});

test('a wounded hero gets muted panel rows, but cancel stays live', ()=>{
 const h=hero({lifeState:'wounded',task:{id:'task_1',kind:'move',targetCell:null,targetId:null,startedGameMs:0,dueGameMs:null,progress:0}});
 const rows=panelActions(snapshot({players:[h]}),h);
 assert.equal(byKey(rows,'cancel'),undefined);
 assert.ok(rows.length>0);
 for(const r of rows){assert.equal(r.available,false,r.key);assert.equal(r.reason,'герой ранен или в госпитале',r.key);}
 assertOnePrimary(rows);
});

test('a walkable cell offers a primary move and a defense anchor', ()=>{
 const h=hero();const s=snapshot({players:[h],map:map({buildable:[{x:1,y:1}]})});
 const rows=contextActions(s,h,{kind:'cell',cell:{x:1,y:1}});
 const move=byKey(rows,'move');
 assert.deepEqual(move,{key:'move',label:'Идти сюда',detail:null,command:{type:'move',cell:{x:1,y:1}},available:true,reason:null,primary:true});
 assert.deepEqual(byKey(rows,'anchor'),{key:'anchor',label:'Позиция обороны',detail:null,command:{type:'set-anchor',cell:{x:1,y:1}},available:true,reason:null});
 assert.equal(byKey(rows,'build-tower').open,'build-tower');
 assertOnePrimary(rows);
});

test('a click on a mine building names the mine, not a blocked cell', ()=>{
 const h=hero();
 const mineRect={x:3,y:3,width:2,height:2};
 const s=snapshot({players:[h],map:map({
  buildings:[{kind:'mine',rect:mineRect,variant:0}],
  stations:[{kind:'ore',cell:{x:4,y:4},spots:[{x:4,y:4}],area:mineRect}],
  walkable:map().walkable.filter(c=>!(c.x>=3&&c.y>=3&&c.x<5&&c.y<5)),
 })});
 const rows=contextActions(s,h,{kind:'cell',cell:{x:3,y:3}});
 assert.deepEqual(rows.map(r=>r.key),['mine']);
 assert.equal(rows[0].primary,true);assert.equal(rows[0].label,'Добывать руду');
 assert.equal(byKey(rows,'blocked'),undefined);
 // a plain non-walkable cell with no station still gets the blocked row
 assert.equal(contextActions(s,h,{kind:'cell',cell:WATER})[0].key,'blocked');
});

test('the panel has no cancel row; the own hero context keeps it', ()=>{
 const h=hero({task:{id:'task_1',kind:'mine',targetCell:null,targetId:null,startedGameMs:0,dueGameMs:null,progress:0.1}});
 const s=snapshot({players:[h]});
 assert.equal(byKey(panelActions(s,h),'cancel'),undefined);
 assert.equal(byKey(contextActions(s,h,{kind:'player',id:'p_me'}),'cancel').command.type,'cancel');
});

test('shop rows: buyable items first inside each group, catalog order kept', ()=>{
 const entry=(id,category,level=1)=>({id,name:id,category,cost:zero,requiredLevel:level,requiredUnlock:null,description:''});
 const shop=[entry('w1','weapon',5),entry('a1','armor'),entry('w2','weapon'),entry('w3','weapon',5),entry('w4','weapon')];
 const h=hero({level:1});
 const keys=shopChoices(snapshot({players:[h],catalogs:{shop,towers:[],weapons:[],forts:[],actions:[],coordinateAlphabet:'abc'}}),h).map(r=>r.key);
 assert.deepEqual(keys,['buy:w2','buy:w4','buy:w1','buy:w3','buy:a1']);
});

test('a walkable but non-buildable cell has no tower build row', ()=>{
 const h=hero();const s=snapshot({players:[h],map:map({buildable:[{x:4,y:4}]})});
 const rows=contextActions(s,h,{kind:'cell',cell:{x:1,y:1}});
 assert.equal(byKey(rows,'build-tower'),undefined);
 assert.ok(byKey(rows,'move'));
 assert.equal(byKey(contextActions(s,h,{kind:'cell',cell:{x:4,y:4}}),'build-tower').open,'build-tower');
});

test('shop groups use Russian category names; unknown categories stay raw', ()=>{
 const entry=(id,category)=>({id,name:id,category,cost:zero,requiredLevel:1,requiredUnlock:null,description:''});
 const shop=[entry('rifle','weapon'),entry('knife','weapon'),entry('b','armor'),entry('c','gear'),entry('d','consumable'),entry('e','ammo')];
 const h=hero();
 const groups=shopChoices(snapshot({players:[h],catalogs:{shop,towers:[],weapons:[],forts:[],actions:[],coordinateAlphabet:'abc'}}),h).map(r=>r.group);
 assert.deepEqual(groups,['Дальнобойное','Рукопашное','Остальное','Остальное','Снаряжение','ammo']);
});

test('move and anchor explain why a wounded or undeployed hero cannot move', ()=>{
 const wounded=hero({lifeState:'wounded'});
 const w=contextActions(snapshot({players:[wounded]}),wounded,{kind:'cell',cell:{x:1,y:1}});
 assert.equal(byKey(w,'move').available,false);assert.equal(byKey(w,'move').reason,'герой ранен или в госпитале');
 const bench=hero({deployed:false});
 const b=contextActions(snapshot({players:[bench]}),bench,{kind:'cell',cell:{x:1,y:1}});
 assert.equal(byKey(b,'move').reason,'герой ещё не на поле');
});

test('water is a single muted blocked row', ()=>{
 const h=hero();
 assert.deepEqual(contextActions(snapshot({players:[h]}),h,{kind:'cell',cell:WATER}),[{key:'blocked',label:'Сюда не пройти',detail:null,command:null,available:false,reason:'вода, стена или препятствие'}]);
});

test('an out-of-bounds cell offers nothing', ()=>{
 const h=hero();
 assert.deepEqual(contextActions(snapshot({players:[h]}),h,{kind:'cell',cell:{x:9,y:9}}),[]);
});

test('an ore station makes mining the primary action and drops the primary move', ()=>{
 const h=hero();
 const s=snapshot({players:[h],map:map({stations:[{kind:'ore',cell:{x:1,y:1}}]})});
 const rows=contextActions(s,h,{kind:'cell',cell:{x:1,y:1}});
 assert.deepEqual(byKey(rows,'mine'),{key:'mine',label:'Добывать руду',detail:'3 с',command:{type:'mine'},available:true,reason:null,primary:true});
 assert.equal(byKey(rows,'move').primary,undefined);
 assertOnePrimary(rows);
});

test('a shop station opens the shop as the primary action', ()=>{
 const h=hero();
 const s=snapshot({players:[h],map:map({stations:[{kind:'shop',cell:{x:3,y:3}}]})});
 const shop=byKey(contextActions(s,h,{kind:'cell',cell:{x:3,y:3}}),'shop');
 assert.deepEqual(shop,{key:'shop',label:'Открыть магазин',detail:null,command:null,open:'shop',available:true,reason:null,primary:true});
});

test('a tower with an upgrade offers the price; the top level says so', ()=>{
 const level=(l,upgradeCost)=>({level:l,upgradeCost,upgradeDurationGameMs:null,damage:1,rangeCells:1,intervalGameMs:1,effects:[]});
 const catalog=[{kind:'frost',name:'Мороз',cost:zero,buildDurationGameMs:0,maxLevel:2,description:'',levels:[level(1,{coins:50,ore:0,medkits:0}),level(2,null)]}];
 const tower=(lvl)=>({id:'t1',ownerId:'p_me',kind:'frost',cell:{x:3,y:3},level:lvl,range:1,damage:1,intervalGameMs:1,constructionRemainingGameMs:null,upgradeRemainingGameMs:null,effects:[],nextUpgrade:null});
 const h=hero();
 const s=inPhase(snapshot({players:[h],towers:[tower(1)],catalogs:{shop:[],towers:catalog,weapons:[],forts:[],actions:[],coordinateAlphabet:'abc'}}),'td-build',{map:map({kind:'td'})});
 const up=byKey(contextActions(s,h,{kind:'tower',id:'t1'}),'upgrade');
 assert.deepEqual(up,{key:'upgrade',label:'Улучшить',detail:'монеты 50',command:{type:'upgrade-tower',cell:{x:3,y:3}},available:true,reason:null});
 const s2=inPhase(snapshot({players:[h],towers:[tower(2)],catalogs:{shop:[],towers:catalog,weapons:[],forts:[],actions:[],coordinateAlphabet:'abc'}}),'td-build',{map:map({kind:'td'})});
 const max=byKey(contextActions(s2,h,{kind:'tower',id:'t1'}),'upgrade');
 assert.equal(max.available,false);assert.equal(max.reason,'максимальный уровень');assert.equal(max.command,null);
 assert.deepEqual(contextActions(s,h,{kind:'tower',id:'missing'}),[]);
});

test('a damaged wall offers a primary repair; an undamaged one offers nothing', ()=>{
 const h=hero();
 const wall=(hp)=>({id:'w1',mapId:'m',cell:{x:4,y:4},hp,maxHp:10});
 const damaged=snapshot({players:[h],walls:[wall(3)]});
 assert.deepEqual(contextActions(damaged,h,{kind:'wall',id:'w1'}),[{key:'repair',label:'Ремонтировать',detail:null,command:{type:'repair',target:{x:4,y:4}},available:true,reason:null,primary:true}]);
 assert.deepEqual(contextActions(snapshot({players:[h],walls:[wall(10)]}),h,{kind:'wall',id:'w1'}),[]);
});

test('a bag offers a primary pickup', ()=>{
 const h=hero();
 const bag={id:'b1',ownerId:'p_other',ownerName:'Вася',cell:{x:1,y:4},battleId:'battle',items:[],pickupAvailable:true};
 const rows=contextActions(snapshot({players:[h],bags:[bag]}),h,{kind:'bag',id:'b1'});
 assert.deepEqual(rows,[{key:'pickup',label:'Подобрать',detail:null,command:{type:'pickup',selector:'b1'},available:true,reason:null,primary:true}]);
});

test('a wounded ally offers a primary revive', ()=>{
 const h=hero();const ally=hero({id:'p_ally',name:'Вася',lifeState:'wounded',hp:0});
 const rows=contextActions(snapshot({players:[h,ally]}),h,{kind:'player',id:'p_ally'});
 assert.deepEqual(rows,[{key:'revive',label:'Помочь раненому',detail:null,command:{type:'revive',selector:'p_ally'},available:true,reason:null,primary:true}]);
 assertOnePrimary(rows);
});

test('an own hero with a task offers only cancel', ()=>{
 const h=hero({task:{id:'task_1',kind:'mine',targetCell:null,targetId:null,startedGameMs:0,dueGameMs:null,progress:0.2}});
 assert.deepEqual(contextActions(snapshot({players:[h]}),h,{kind:'player',id:'p_me'}),[{key:'cancel',label:'Отменить задачу',detail:null,command:{type:'cancel'},available:true,reason:null}]);
});

test('an enemy offers nothing', ()=>{
 const h=hero();
 assert.deepEqual(contextActions(snapshot({players:[h]}),h,{kind:'enemy',id:'e1'}),[]);
});

test('tower choices show a resource shortfall and a skill shortfall', ()=>{
 const catalog=[{kind:'frost',name:'Мороз',cost:{coins:100,ore:0,medkits:0},buildDurationGameMs:0,maxLevel:1,description:'',levels:[]},{kind:'fire',name:'Огонь',cost:{coins:10,ore:0,medkits:0},buildDurationGameMs:0,maxLevel:1,description:'',requiredSkill:{skill:'medicine',rank:2},levels:[]}];
 const h=hero({resources:{coins:50,ore:0,medkits:0}});
 const cell={x:3,y:3},s=snapshot({map:map({kind:'td',buildable:[cell]}),players:[h],catalogs:{shop:[],towers:catalog,weapons:[],forts:[],actions:[],coordinateAlphabet:'abc'}});
 const rows=towerChoices(s,h,cell);
 assert.deepEqual(rows[0],{key:'tower:frost',label:'Мороз',detail:'монеты 100',command:{type:'build-tower',kind:'frost',cell:{x:3,y:3}},available:false,reason:'не хватает ресурсов'});
 assert.equal(rows[1].available,false);assert.equal(rows[1].reason,'нужен навык «медицина» 2');
 const rich=hero({resources:{coins:500,ore:0,medkits:0},skills:{shooting:0,endurance:0,medicine:2,construction:0}});
 assert.equal(towerChoices({...s,players:[rich]},rich,cell)[1].available,true);
});

test('fort choices use the same resource rule', ()=>{
 const catalog=[{kind:'barricade',name:'Баррикада',cost:{coins:0,ore:5,medkits:0},durationGameMs:0,maxHp:10,damage:null,rangeCells:null,intervalGameMs:null,description:''}];
 const h=hero({resources:{coins:0,ore:1,medkits:0}});
 const rows=fortChoices(snapshot({players:[h],catalogs:{shop:[],towers:[],weapons:[],forts:catalog,actions:[],coordinateAlphabet:'abc'}}),h,{x:2,y:3});
 assert.deepEqual(rows,[{key:'fort:barricade',label:'Баррикада',detail:'руда 5',command:{type:'build-fort',kind:'barricade',cell:{x:2,y:3}},available:false,reason:'не хватает ресурсов'}]);
});

test('shop items above the hero level are muted with the level requirement', ()=>{
 const shop=[{id:'rifle',name:'Винтовка',category:'weapon',cost:{coins:10,ore:0,medkits:0},requiredLevel:3,requiredUnlock:null,description:''},{id:'pistol',name:'Пистолет',category:'weapon',cost:{coins:10,ore:0,medkits:0},requiredLevel:1,requiredUnlock:null,description:''}];
 const h=hero({level:1});
 const rows=shopChoices(snapshot({players:[h],catalogs:{shop,towers:[],weapons:[],forts:[],actions:[],coordinateAlphabet:'abc'}}),h);
 // buyable items first inside the group
 assert.deepEqual(rows[1],{key:'buy:rifle',label:'Винтовка',group:'Дальнобойное',detail:'монеты 10',price:[{text:'монеты 10',affordable:true},{text:'руда 0',affordable:true}],command:{type:'buy',catalogId:'rifle'},available:false,reason:'нужен уровень 3'});
 assert.equal(rows[0].key,'buy:pistol');assert.equal(rows[0].available,true);assert.equal(rows[0].reason,null);
});

test('shop items need their unlock and skill', ()=>{
 const shop=[{id:'shotgun',name:'Дробовик',category:'weapon',cost:{coins:1,ore:0,medkits:0},requiredLevel:1,requiredUnlock:'shotgun',description:''},{id:'saw',name:'Пила',category:'weapon',cost:{coins:1,ore:0,medkits:0},requiredLevel:1,requiredUnlock:null,requiredSkill:{skill:'shooting',rank:3},description:''}];
 const h=hero();
 const rows=shopChoices(snapshot({players:[h],catalogs:{shop,towers:[],weapons:[],forts:[],actions:[],coordinateAlphabet:'abc'}}),h);
 assert.equal(rows[0].reason,'нужно открытие');
 assert.equal(rows[1].reason,'нужно: стрельба 3 ранга');
});

test('equip choices offer unequipped gear by item id only', ()=>{
 const item=(id,category,equipped=false)=>({id,ownerId:'p_me',ownerName:'Ира',catalogId:'c_'+id,name:'Предмет '+id,category,condition:100,equipped,usable:true,starter:false});
 const h=hero({inventory:[item('it1','weapon'),item('it2','consumable'),item('it3','armor',true),item('it4','gear')]});
 const rows=equipChoices(h);
 assert.deepEqual(rows.map(r=>r.key),['equip:it1','equip:it4']);
 assert.deepEqual(rows[0],{key:'equip:it1',label:'Надеть: Предмет it1',detail:null,command:{type:'equip',selector:'it1'},available:true,reason:null});
});

test('reasonText maps codes, cooldowns and unknown codes', ()=>{
 assert.equal(reasonText(null),null);
 assert.equal(reasonText('COOLDOWN',4001),'перезарядка · 5 с');
 assert.equal(reasonText('COOLDOWN'),'перезарядка');
 assert.equal(reasonText('NOT_ALIVE'),'герой ранен или в госпитале');
 assert.equal(reasonText('NOT_DEPLOYED'),'герой ещё не на поле');
 assert.equal(reasonText('UNREACHABLE'),'нет прохода');
 assert.equal(reasonText('INSUFFICIENT_RESOURCES'),'не хватает ресурсов');
 assert.equal(reasonText('SOMETHING_NEW'),'сейчас недоступно');
 assert.equal(reasonText('constructor'),'сейчас недоступно');
});

test('loginNotice names every login outcome and nothing else', ()=>{
 assert.equal(loginNotice('cancelled'),'Вход отменён.');
 assert.equal(loginNotice('expired'),'Ссылка входа устарела. Нажмите «Войти» ещё раз.');
 assert.equal(loginNotice('failed'),'Discord не ответил. Попробуйте ещё раз.');
 assert.equal(loginNotice('denied'),'Вас нет в списке участников. Попросите организатора добавить вас.');
 assert.equal(loginNotice('busy'),'Слишком много входов сразу. Повторите через минуту.');
 assert.equal(loginNotice(null),null);
 assert.equal(loginNotice('ok'),null);
 assert.equal(loginNotice('constructor'),null);
});

test('newRequestId is a fresh 8 to 64 character token', ()=>{
 const a=newRequestId(),b=newRequestId();
 assert.match(a,/^[A-Za-z0-9_-]{8,64}$/);
 assert.match(b,/^[A-Za-z0-9_-]{8,64}$/);
 assert.notEqual(a,b);
});

test('no list ever holds two primary rows', ()=>{
 const h=hero({task:{id:'task_1',kind:'move',targetCell:null,targetId:null,startedGameMs:0,dueGameMs:null,progress:0}});
 const ally=hero({id:'p_ally',lifeState:'wounded',hp:0});
 const bag={id:'b1',ownerId:'p_ally',ownerName:'Вася',cell:{x:1,y:1},battleId:'battle',items:[],pickupAvailable:true};
 const s=snapshot({players:[h,ally],bags:[bag],map:map({stations:[{kind:'ore',cell:{x:1,y:1}},{kind:'range',cell:{x:1,y:1}},{kind:'shop',cell:{x:1,y:1}}]}),walls:[{id:'w1',mapId:'m',cell:{x:1,y:1},hp:1,maxHp:10}]});
 assertOnePrimary(panelActions(s,h));
 assertOnePrimary(panelActions(s,hero({lifeState:'wounded'})));
 for(const hit of [{kind:'cell',cell:{x:1,y:1}},{kind:'bag',id:'b1'},{kind:'player',id:'p_ally'},{kind:'player',id:'p_me'},{kind:'wall',id:'w1'}])assertOnePrimary(contextActions(s,h,hit));
});
test('double-click moves the hero: a walkable cell is an available move, water explains itself, off the map is nothing', ()=>{
 const h=hero();const s=snapshot({players:[h]});
 assert.equal(moveHere(s,null,{x:1,y:1}),null,'no signed-in hero, no move');
 const move=moveHere(s,h,{x:1,y:1});
 assert.equal(move.key,'move');assert.equal(move.available,true);assert.deepEqual(move.command,{type:'move',cell:{x:1,y:1}});
 const blocked=moveHere(s,h,WATER);
 assert.deepEqual(blocked,{key:'move',label:'Идти сюда',detail:null,command:null,available:false,reason:'сюда не пройти'});
 assert.equal(moveHere(s,h,{x:9,y:9}),null,'an off-map cell gives nothing');
});
// «Массовая постройка»: the kinds, the cell rules, the order and the cost of a mass build.
const {massKinds,massCellOk,rectCells,orderCells,massCommand,massAffordable,massCost,MASS_LIMIT}=m;
test('mass kinds list the towers and forts the phase allows, with the same reasons as the single builds', ()=>{
 const towers=[{kind:'frost',name:'Мороз',cost:{coins:100,ore:0,medkits:0},buildDurationGameMs:0,maxLevel:1,description:'',levels:[]},{kind:'fire',name:'Огонь',cost:{coins:10,ore:0,medkits:0},buildDurationGameMs:0,maxLevel:1,description:'',requiredSkill:{skill:'medicine',rank:2},levels:[]}];
 const forts=[{kind:'barricade',name:'Баррикада',cost:{coins:0,ore:5,medkits:0},durationGameMs:0,maxHp:10,damage:null,rangeCells:null,intervalGameMs:null,description:''}];
 const h=hero({resources:{coins:50,ore:1,medkits:0}});
 const s=snapshot({players:[h],catalogs:{shop:[],towers,weapons:[],forts,actions:[],coordinateAlphabet:'abc'}});
 const kinds=massKinds(s,h);
 assert.deepEqual(kinds.map(k=>k.key),['tower:frost','tower:fire','fort:barricade']);
 assert.deepEqual(kinds[0],{key:'tower:frost',type:'build-tower',kind:'frost',name:'Мороз',cost:{coins:100,ore:0,medkits:0},available:false,reason:'не хватает ресурсов'});
 assert.equal(kinds[1].reason,'нужен навык «медицина» 2');
 assert.equal(kinds[2].available,false);
 assert.deepEqual(massKinds(s,hero({lifeState:'wounded'})),[],'a wounded hero builds nothing');
 assert.deepEqual(massKinds(s,null),[]);
 assert.deepEqual(massKinds(inPhase(s,'hero-defense'),h),[],'no build action in hero-defense');
});
test('mass cell rules: a tower needs an empty buildable cell, a fort a walkable cell with no live fort, wall or tower', ()=>{
 const h=hero();
 const tower={id:'t1',ownerId:'p_me',kind:'frost',cell:{x:3,y:3},level:1,range:1,damage:1,intervalGameMs:1,constructionRemainingGameMs:null,upgradeRemainingGameMs:null,effects:[],nextUpgrade:null};
 const fort=(hp)=>({id:'f1',mapId:'m',cell:{x:4,y:1},hp,maxHp:10,ownerId:'p_me',kind:'barricade',level:1,damage:null,rangeCells:null,intervalGameMs:null});
 const wall={id:'w1',mapId:'m',cell:{x:5,y:5},hp:3,maxHp:10};
 const s=snapshot({players:[h],map:map({buildable:[{x:1,y:1},{x:3,y:3}]}),towers:[tower],forts:[fort(5)],walls:[wall]});
 assert.equal(massCellOk(s,'build-tower',{x:1,y:1}),true);
 assert.equal(massCellOk(s,'build-tower',{x:3,y:3}),false,'a tower already stands there');
 assert.equal(massCellOk(s,'build-tower',{x:4,y:4}),false,'not buildable');
 assert.equal(massCellOk(s,'build-fort',{x:1,y:1}),true);
 assert.equal(massCellOk(s,'build-fort',{x:3,y:3}),false,'a tower stands there');
 assert.equal(massCellOk(s,'build-fort',{x:4,y:1}),false,'a live fort');
 assert.equal(massCellOk(s,'build-fort',{x:5,y:5}),false,'a wall');
 assert.equal(massCellOk(s,'build-fort',WATER),false,'water');
 assert.equal(massCellOk(s,'build-fort',{x:9,y:9}),false,'off the map');
 assert.equal(massCellOk(snapshot({players:[h],forts:[fort(0)]}),'build-fort',{x:4,y:1}),true,'a destroyed fort does not block');
});
test('rectCells is inclusive, row by row, whatever the corner order', ()=>{
 assert.deepEqual(rectCells({x:1,y:1},{x:2,y:2}),[{x:1,y:1},{x:2,y:1},{x:1,y:2},{x:2,y:2}]);
 assert.deepEqual(rectCells({x:2,y:2},{x:1,y:1}),rectCells({x:1,y:1},{x:2,y:2}));
 assert.equal(rectCells({x:3,y:3},{x:3,y:3}).length,1);
});
test('orderCells is a greedy walk from the hero, ties keep input order, and the input is untouched', ()=>{
 const input=[{x:9,y:0},{x:1,y:0},{x:2,y:0},{x:1,y:1}],copy=structuredClone(input);
 assert.deepEqual(orderCells(input,{x:0.5,y:0.5}),[{x:1,y:0},{x:2,y:0},{x:1,y:1},{x:9,y:0}]);
 assert.deepEqual(input,copy);
 assert.deepEqual(orderCells(input,null),[{x:9,y:0},{x:2,y:0},{x:1,y:0},{x:1,y:1}],'without a hero the walk starts at the first cell');
 assert.deepEqual(orderCells([],null),[]);
});
test('massCommand: no cell is no command, one cell is the plain build, more carry the ordered list', ()=>{
 const k={key:'fort:barricade',type:'build-fort',kind:'barricade',name:'Баррикада',cost:zero,available:true,reason:null};
 assert.equal(massCommand(k,[],null),null);
 assert.deepEqual(massCommand(k,[{x:4,y:4}],null),{type:'build-fort',kind:'barricade',cell:{x:4,y:4}});
 assert.deepEqual(massCommand(k,[{x:9,y:0},{x:1,y:0}],{x:0.5,y:0.5}),{type:'build-fort',kind:'barricade',cell:{x:1,y:0},cells:[{x:1,y:0},{x:9,y:0}]});
});
test('massAffordable counts whole costs by the scarcest resource, a free build fits the limit; massCost multiplies', ()=>{
 const cost={coins:10,ore:0,medkits:2};
 assert.equal(massAffordable({coins:95,ore:0,medkits:9},cost),4);
 assert.equal(massAffordable({coins:0,ore:0,medkits:0},zero),MASS_LIMIT);
 assert.equal(MASS_LIMIT,64);
 assert.deepEqual(massCost({cost},3),{coins:30,ore:0,medkits:6});
});
test('the hero panel lists the mass row only in the TD build phases; the selected cell offers it in the camp too', ()=>{
 const h=hero();const s=snapshot({players:[h],map:map({buildable:[{x:1,y:1}]})});
 assert.equal(byKey(panelActions(s,h),'mass'),undefined,'no panel row in preparation');
 assert.equal(byKey(contextActions(s,h,{kind:'cell',cell:{x:1,y:1}}),'mass').open,'mass');
 const td=inPhase(s,'td-build',{map:map({kind:'td',buildable:[{x:1,y:1}]})});
 assert.deepEqual(byKey(panelActions(td,h),'mass'),{key:'mass',label:'Массовая постройка',detail:'›',command:null,open:'mass',available:true,reason:null});
 const off=inPhase(s,'hero-defense');
 assert.equal(byKey(panelActions(off,h),'mass'),undefined);
 assert.equal(byKey(contextActions(off,h,{kind:'cell',cell:{x:1,y:1}}),'mass'),undefined);
 const wounded=hero({lifeState:'wounded'});
 assert.equal(byKey(panelActions(inPhase(snapshot({players:[wounded]}),'td-build'),wounded),'mass').available,false);
});
test('the hero panel has a repair-all row that sends !ремонт without a target while repair is allowed', ()=>{
 const h=hero();const s=snapshot({players:[h]});
 assert.deepEqual(byKey(panelActions(s,h),'repair-all'),{key:'repair-all',label:'Ремонт',detail:'бесплатно',command:{type:'repair'},available:true,reason:null});
 const off=hero({actions:ACTIONS.map(a=>a.commandType==='repair'?{...a,phases:['preparation']}:a)});
 assert.equal(byKey(panelActions(inPhase(snapshot({players:[off]}),'td-build'),off),'repair-all'),undefined);
 const wounded=hero({lifeState:'wounded'});
 assert.equal(byKey(panelActions(snapshot({players:[wounded]}),wounded),'repair-all').available,false);
});

// Tower packs: a TD snapshot with the given towers and a frost catalog (level 1 costs 50 coins, level 2 is the top).
const packLevel=(l,upgradeCost)=>({level:l,upgradeCost,upgradeDurationGameMs:null,damage:1,rangeCells:1,intervalGameMs:1,effects:[]});
const packTower=(id,cell,level,kind='frost')=>({id,ownerId:'p_me',kind,cell,level,range:1,damage:1,intervalGameMs:1,constructionRemainingGameMs:null,upgradeRemainingGameMs:null,effects:[],nextUpgrade:null});
const packCatalog=[{kind:'frost',name:'Мороз',cost:zero,buildDurationGameMs:0,maxLevel:2,description:'',levels:[packLevel(1,{coins:50,ore:0,medkits:0}),packLevel(2,null)]}];
const packSnapshot=(towers,h)=>inPhase(snapshot({players:[h],towers,catalogs:{shop:[],towers:packCatalog,weapons:[],forts:[],actions:[],coordinateAlphabet:'abc'}}),'td-build',{map:map({kind:'td'})});
const {towerPickable,upgradeBatch,asQueued,queueable}=m;

test('a tower joins an upgrade pack only when the hero may upgrade it and it has a next level', ()=>{
 const h=hero();
 const s=packSnapshot([packTower('t1',{x:3,y:3},1),packTower('t2',{x:4,y:3},2),packTower('w1',{x:5,y:3},1,'watchtower')],h);
 assert.equal(towerPickable(s,h,'t1'),true);
 assert.equal(towerPickable(s,h,'t2'),false,'the top level has no next upgrade');
 assert.equal(towerPickable(s,h,'w1'),false,'the watchtower is never upgraded');
 assert.equal(towerPickable(s,h,'missing'),false);
 assert.equal(towerPickable(s,null,'t1'),false,'no hero, no pack');
 assert.equal(towerPickable(s,hero({lifeState:'wounded'}),'t1'),false,'a wounded hero cannot upgrade');
});

test('upgradeBatch sums the next-level prices, orders cells from the hero, and drops what cannot be upgraded', ()=>{
 const h=hero({position:{x:1.5,y:1.5}});
 // Centres from the hero: a (2.5,2.5) about 1.4, c (2.5,4.5) about 3.2, b (5.5,2.5) about 4.1.
 const s=packSnapshot([packTower('t_a',{x:2,y:2},1),packTower('t_b',{x:5,y:2},1),packTower('t_c',{x:2,y:4},1),packTower('t_top',{x:7,y:7},2),packTower('t_w',{x:8,y:1},1,'watchtower')],h);
 const three=upgradeBatch(s,h,['t_b','t_a','t_c','t_top','t_w']);
 assert.deepEqual(three,{command:{type:'upgrade-tower',cell:{x:2,y:2},cells:[{x:2,y:2},{x:2,y:4},{x:5,y:2}]},count:3,cost:{coins:150,ore:0,medkits:0}});
 assert.deepEqual(upgradeBatch(s,h,['t_a']),{command:{type:'upgrade-tower',cell:{x:2,y:2}},count:1,cost:{coins:50,ore:0,medkits:0}},'one tower is a plain upgrade');
 assert.deepEqual(upgradeBatch(s,h,['t_a','t_a']).count,1,'a repeated id counts once');
 assert.deepEqual(upgradeBatch(s,h,['t_top','t_w']),{command:null,count:0,cost:{coins:0,ore:0,medkits:0}},'nothing pickable means no command');
});

test('queueable follows the immediate-only commands; asQueued marks only the queueable ones', ()=>{
 assert.equal(queueable({type:'cancel'}),false);assert.equal(queueable({type:'join'}),false);assert.equal(queueable({type:'shop'}),false);
 assert.equal(queueable({type:'move',cell:{x:1,y:1}}),true);
 assert.deepEqual(asQueued({type:'cancel'}),{type:'cancel'},'cancel stays unqueued');
 assert.deepEqual(asQueued({type:'move',cell:{x:1,y:1}}),{type:'move',cell:{x:1,y:1},queued:true},'a move is queued');
});
// Build plan: the hero's own list of planned buildings, built by «Строить» (cell menu) and «Стройка» (hero menu).
const {planMark,planCommands,planValid,planHere,planAt,planCost,planAffordable,PLAN_LIMIT}=m;
const planWorld=(over={})=>{
 const towers=[{kind:'frost',name:'Мороз',cost:{coins:10,ore:0,medkits:0},buildDurationGameMs:0,maxLevel:1,description:'',levels:[]}];
 const forts=[{kind:'barricade',name:'Баррикада',cost:{coins:5,ore:0,medkits:0},durationGameMs:0,maxHp:10,damage:null,rangeCells:null,intervalGameMs:null,description:''}];
 const h=hero({resources:{coins:22,ore:0,medkits:0}});
 return {h,s:snapshot({players:[h],map:map({kind:'td',buildable:[{x:1,y:1},{x:2,y:1},{x:3,y:1}]}),catalogs:{shop:[],towers,weapons:[],forts,actions:[],coordinateAlphabet:'abc'},...over})};
};
const E=(type,kind,x,y,mapId='m')=>({type,kind,cell:{x,y},mapId});
test('planMark adds a cell, removes it for the same kind, replaces the kind, and stops at the limit', ()=>{
 let r=planMark([],'m','build-tower','frost',{x:1,y:1});
 assert.equal(r.result,'added');assert.deepEqual(r.plan,[E('build-tower','frost',1,1)]);
 r=planMark(r.plan,'m','build-fort','barricade',{x:1,y:1});
 assert.equal(r.result,'replaced');assert.deepEqual(r.plan,[E('build-fort','barricade',1,1)]);
 r=planMark(r.plan,'m','build-fort','barricade',{x:1,y:1});
 assert.equal(r.result,'removed');assert.deepEqual(r.plan,[]);
 const full=Array.from({length:PLAN_LIMIT},(_,i)=>E('build-tower','frost',i,9));
 assert.equal(planMark(full,'m','build-tower','frost',{x:0,y:0}).result,'full');
 assert.equal(planMark(full,'m','build-tower','frost',{x:0,y:9}).result,'removed','a full plan can still shrink');
});
test('planValid drops built cells of this map and keeps the entries of other maps', ()=>{
 const {s}=planWorld();
 const tower={id:'t1',ownerId:'p_me',kind:'frost',cell:{x:2,y:1},level:1,range:1,damage:1,intervalGameMs:1,constructionRemainingGameMs:null,upgradeRemainingGameMs:null,effects:[],nextUpgrade:null};
 const plan=[E('build-tower','frost',1,1),E('build-tower','frost',2,1),E('build-tower','frost',3,1,'other')];
 const kept=planValid({...s,towers:[tower]},plan);
 assert.deepEqual(kept,[E('build-tower','frost',1,1),E('build-tower','frost',3,1,'other')]);
 assert.deepEqual(planHere(s,plan).length,2,'only this map is shown');
});
test('planCommands: one command per kind, ordered from the hero, single cells stay plain builds', ()=>{
 const {s,h}=planWorld();const prep=inPhase(s,'preparation');
 const plan=[E('build-fort','barricade',3,1),E('build-tower','frost',2,1),E('build-tower','frost',1,1),E('build-tower','frost',9,9)];
 const cmds=planCommands(prep,h,plan);
 assert.deepEqual(cmds,[{type:'build-tower',kind:'frost',cell:{x:1,y:1},cells:[{x:1,y:1},{x:2,y:1}]},{type:'build-fort',kind:'barricade',cell:{x:3,y:1}}],'the cell (9,9) is not buildable and is left out');
 assert.deepEqual(planCommands(prep,h,[]),[]);
 assert.deepEqual(planCommands(inPhase(s,'td-assault'),h,plan),[],'no build action in the assault');
});
test('plan cost and affordability follow the plan order', ()=>{
 const {s,h}=planWorld();
 const plan=[E('build-tower','frost',1,1),E('build-fort','barricade',2,1),E('build-tower','frost',3,1)];
 assert.deepEqual(planCost(s,plan),{coins:25,ore:0,medkits:0});
 assert.equal(planAffordable(s,h,plan),2,'22 coins pay for the tower and the fort, not for the second tower');
});
test('the cell menu offers «Строить» and «Убрать из плана» on a planned cell and «Очистить план» on any cell while the plan is not empty', ()=>{
 const {s,h}=planWorld();const prep=inPhase(s,'preparation');
 const plan=[E('build-tower','frost',1,1),E('build-tower','frost',2,1)];
 const on=contextActions(prep,h,{kind:'cell',cell:{x:1,y:1}},plan);
 assert.deepEqual(byKey(on,'plan-build'),{key:'plan-build',label:'Строить',detail:'в плане: 2',command:null,plan:'build',available:true,reason:null});
 assert.equal(byKey(on,'plan-remove').plan,'remove');assert.equal(byKey(on,'plan-clear').plan,'clear');
 assertOnePrimary(on);
 const off=contextActions(prep,h,{kind:'cell',cell:{x:0,y:0}},plan);
 assert.equal(byKey(off,'plan-build'),undefined,'a plain cell has no «Строить»');assert.equal(byKey(off,'plan-remove'),undefined);assert.equal(byKey(off,'plan-clear').detail,'клеток: 2');
 const none=contextActions(prep,h,{kind:'cell',cell:{x:1,y:1}},[]);
 assert.equal(byKey(none,'plan-build')??byKey(none,'plan-remove')??byKey(none,'plan-clear'),undefined,'an empty plan adds nothing');
 const stuck=contextActions(inPhase(s,'td-assault'),h,{kind:'cell',cell:{x:1,y:1}},plan);
 assert.equal(byKey(stuck,'plan-build').available,false,'no build action in the assault: «Строить» is shown muted');assert.equal(byKey(stuck,'plan-build').reason,'сейчас строить нельзя');
});
test('the hero menu shows «Стройка» only while the plan has cells on this map', ()=>{
 const {s,h}=planWorld();const prep=inPhase(s,'preparation');
 assert.equal(byKey(panelActions(prep,h,[]),'plan-build'),undefined);
 assert.equal(byKey(panelActions(prep,h,[E('build-tower','frost',1,1,'other')]),'plan-build'),undefined,'another map does not count');
 const row=byKey(panelActions(prep,h,[E('build-tower','frost',1,1)]),'plan-build');
 assert.deepEqual(row,{key:'plan-build',label:'Стройка',detail:'в плане: 1',command:null,plan:'build',available:true,reason:null});
 const blocked=byKey(panelActions(prep,h,[E('build-tower','frost',9,9)]),'plan-build');
 assert.equal(blocked.available,false);assert.equal(blocked.reason,'в плане нет клеток, где можно строить');
 assert.equal(byKey(panelActions(prep,hero({lifeState:'wounded'}),[E('build-tower','frost',1,1)]),'plan-build').available,false,'a wounded hero cannot build');
});

test('a hero in a watchtower gets Атаковать on a monster during the TD assault, other heroes do not', ()=>{
 const armed=hero({combat:{...hero().combat,weaponKind:'pistol'}});
 const enemy={id:'enemy_a',hp:5,maxHp:5,position:{x:3.5,y:3.5}};
 const tower=occupantId=>({id:'tower_w',kind:'watchtower',cell:{x:2,y:2},...(occupantId?{occupantId}:{})});
 const hit={kind:'enemy',id:'enemy_a'};
 const inside=contextActions(inPhase(snapshot({players:[armed],enemies:[enemy],towers:[tower('p_me')]}),'td-assault'),armed,hit);
 assert.equal(inside.length,1);
 assert.deepEqual(inside[0].command,{type:'attack-enemy',enemyId:'enemy_a'});
 assert.equal(inside[0].available,true);assert.equal(inside[0].detail,'Со сторожевой башни');
 assert.deepEqual(contextActions(inPhase(snapshot({players:[armed],enemies:[enemy],towers:[tower(null)]}),'td-assault'),armed,hit),[]);
 assert.deepEqual(contextActions(inPhase(snapshot({players:[armed],enemies:[enemy],towers:[tower('p_ally')]}),'td-assault'),armed,hit),[]);
 const unarmed=contextActions(inPhase(snapshot({enemies:[enemy],towers:[tower('p_me')]}),'td-assault'),hero(),hit);
 assert.equal(unarmed[0].available,false);assert.equal(unarmed[0].reason,'сначала экипируйте оружие');
});
