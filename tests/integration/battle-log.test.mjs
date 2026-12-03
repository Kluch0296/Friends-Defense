import test from 'node:test';
import assert from 'node:assert/strict';
import {moduleAt} from '../helpers.mjs';
const {createBattleRecorder,createBattleLogService,formatBattleText,formatBattleSummary,BATTLE_LOG_MAX_EVENTS,BATTLE_LOG_FLUSH_WALL_MS}=await moduleAt('src/application/battle-log.ts');

// Hand-built minimal frames: only the fields the recorder reads (cast-free plain objects with the same shape).
const DIFFICULTY={lockedBudget:120,composition:[{kind:'runner',count:10},{kind:'brute',count:4}]};
const STATS={tdKilled:0,tdLeaked:30,hdKilled:14,adminResolved:0,damage:17141,healing:2317,revives:2,gearReturned:0,gearLost:13,rewards:{},teamReserve:0};
let counter=0;
function frame(o={}){
 counter++;
 return {
  schemaVersion:1,sessionEpoch:'epoch',seq:o.seq??counter,serverWallMs:o.wall??1_000_000+counter*200,gameMs:o.game??0,fixedStepMs:50,speed:1,paused:false,pauseReasons:[],testMode:true,
  run:{id:'run_ff8ac49c0000',wave:12,waveId:o.waveId??'wave_A',phase:o.phase??'td-build',phaseId:o.phaseId??'ph_1',phaseRemainingGameMs:null,phaseElapsedGameMs:0,leaksPending:0,...(o.tdOutcome?{tdOutcome:o.tdOutcome}:{})},
  map:{id:'m'},core:{id:'core_1',mapId:'m',cell:{x:0,y:0},hp:o.coreHp??3500,maxHp:3500},
  walls:o.walls??[],players:o.players??[],enemies:o.enemies??[],towers:o.towers??[],forts:o.forts??[],
  difficulty:DIFFICULTY,stats:STATS,events:o.events??[],recentWaves:o.recentWaves??[],
 };
}
const player=(id,name,extra={})=>({id,name,level:16,role:'medic',hp:413,maxHp:975,lifeState:'alive',deployed:true,joined:true,weapon:{name:'Дробовик'},...extra});
const ev=(id,gameMs,kind,extra={})=>({id,gameMs,wallMs:gameMs+1_000_000,mapId:'m',phaseId:'ph_1',kind,sourceId:null,targetId:null,position:null,amount:null,text:kind,style:null,...extra});

test('starts at td-build as a complete battle and ignores preparation frames',()=>{
 const r=createBattleRecorder(null);
 assert.equal(r.observe(frame({phase:'preparation',waveId:'wave_0'})),null);
 assert.equal(r.current(),null);
 assert.equal(r.observe(frame({game:5000,wall:2_000_000})),null);
 const log=r.current();
 assert.equal(log.complete,true);assert.equal(log.startedGameMs,5000);assert.equal(log.startedWallMs,2_000_000);
 assert.equal(log.waveId,'wave_A');assert.equal(log.phases.length,1);assert.equal(log.phases[0].phase,'td-build');
 assert.deepEqual(log.difficulty,{lockedBudget:120,composition:[{kind:'runner',count:10},{kind:'brute',count:4}]});
});

test('adds a phase entry when phaseId changes',()=>{
 const r=createBattleRecorder(null);
 r.observe(frame({game:0}));
 r.observe(frame({game:30000,phase:'td-assault',phaseId:'ph_2'}));
 r.observe(frame({game:31000,phase:'td-assault',phaseId:'ph_2'}));
 const log=r.current();
 assert.deepEqual(log.phases.map(p=>[p.phase,p.phaseId,p.t]),[['td-build','ph_1',0],['td-assault','ph_2',30]]);
 assert.equal(log.final.core.hp,3500);
});

test('aggregates hits into 10 s buckets and totals, and ignores shots',()=>{
 const r=createBattleRecorder(null);
 r.observe(frame({game:0,enemies:[{id:'td_1',kind:'runner'}],events:[
  ev('h1',3000,'hit',{sourceId:'td_1',targetId:'core_1',amount:100}),
  ev('h2',4000,'hit',{sourceId:'td_1',targetId:'core_1',amount:50}),
  ev('s1',4500,'shot',{sourceId:'td_1'}),
  ev('h3',12000,'hit',{sourceId:'td_1',targetId:'core_1',amount:25.5}),
 ]}));
 const log=r.current();
 assert.deepEqual(log.damage,[{t:0,source:'враг:runner',target:'ядро',amount:150,count:2},{t:10,source:'враг:runner',target:'ядро',amount:25.5,count:1}]);
 assert.deepEqual(log.totals,[{source:'враг:runner',target:'ядро',amount:175.5,count:3}]);
 assert.equal(log.events.length,0);
});

test('remembers an enemy label after the enemy left frame.enemies',()=>{
 const r=createBattleRecorder(null);
 r.observe(frame({game:0,enemies:[{id:'td_7',kind:'brute'}],towers:[{id:'tw_1',kind:'sentry',level:2,constructionRemainingGameMs:null}]}));
 r.observe(frame({game:5000,enemies:[],events:[ev('k1',5000,'kill',{sourceId:'tw_1',targetId:'td_7'})]}));
 const kill=r.current().events[0];
 assert.equal(kill.kind,'kill');assert.equal(kill.source,'башня:sentry');assert.equal(kill.target,'враг:brute');
});

test('does not record an event twice when frames overlap',()=>{
 const r=createBattleRecorder(null);
 r.observe(frame({game:0,events:[ev('a',1000,'wound',{targetId:'core_1'}),ev('b',2000,'wound')]}));
 r.observe(frame({game:3000,events:[ev('b',2000,'wound'),ev('c',3000,'heal')]}));
 const log=r.current();
 assert.deepEqual(log.events.map(e=>e.kind),['wound','wound','heal']);
 assert.deepEqual(log.events.map(e=>e.t),[1,2,3]);
});

test('finishes on a new waveId, ingests the finishing frame events and takes outcome and stats',()=>{
 const r=createBattleRecorder(null);
 r.observe(frame({game:0,events:[ev('a',1000,'wound',{targetId:'core_1'})]}));
 const finished=r.observe(frame({phase:'preparation',waveId:'wave_B',wall:9_000_000,game:0,events:[ev('h',2000,'hospital',{phaseId:null,targetId:'core_1'})],recentWaves:[{waveId:'wave_A',wave:12,outcome:'defeat',stats:STATS}]}));
 assert.equal(finished.waveId,'wave_A');assert.equal(finished.endedWallMs,9_000_000);assert.equal(finished.outcome,'defeat');assert.deepEqual(finished.stats,STATS);
 assert.deepEqual(finished.events.map(e=>e.kind),['wound','hospital']);
 assert.equal(r.current(),null);
 r.observe(frame({phase:'td-build',waveId:'wave_B',game:0}));
 assert.equal(r.current().waveId,'wave_B');
});

test('marks a battle interrupted when its waveId is missing from recentWaves',()=>{
 const r=createBattleRecorder(null);
 r.observe(frame({game:0}));
 const finished=r.observe(frame({phase:'preparation',waveId:'wave_C',recentWaves:[{waveId:'wave_Z',wave:11,outcome:'victory',stats:STATS}]}));
 assert.equal(finished.outcome,'interrupted');assert.equal(finished.stats,null);
});

test('keeps at most BATTLE_LOG_MAX_EVENTS events and counts the rest in droppedEvents',()=>{
 const r=createBattleRecorder(null);
 let n=0;
 for(let batch=0;batch<21;batch++){const events=[];for(let k=0;k<200;k++){n++;events.push(ev('e'+n,n,'build'));}r.observe(frame({game:0,events}));}
 const log=r.current();
 assert.equal(log.events.length,BATTLE_LOG_MAX_EVENTS);assert.equal(log.droppedEvents,200);
});

test('counts a gap when a full frame has an unseen oldest event',()=>{
 const r=createBattleRecorder(null);
 r.observe(frame({game:0,events:[ev('a',1000,'build')]}));
 const full=[];for(let k=0;k<200;k++)full.push(ev('z'+k,2000+k,'build'));
 r.observe(frame({game:0,events:full}));
 assert.equal(r.current().gaps,1);assert.equal(r.current().events.length,201);
});

test('a retained mortar announcement does not mask a gap in regular events',async()=>{
 const {pushEvent}=await moduleAt('src/domain/state.ts');
 const r=createBattleRecorder(null),at={x:1,y:1};
 const echo=ev('echo',1000,'shot',{shot:{style:'mortar',impactGameMs:2000,aims:[],blast:{at,radiusCells:2.75}}});
 r.observe(frame({game:1000,events:[echo]}));
 const w={gameMs:1050,phaseId:echo.phaseId,map:{id:echo.mapId},events:[echo]};
 for(let i=0;i<200;i++)pushEvent(w,ev('new'+i,w.gameMs,'build'));
 assert.equal(w.events[0],echo);
 assert.equal(w.events.some(e=>e.id==='new0'),false,'an unseen regular event was displaced');
 r.observe(frame({game:w.gameMs,events:w.events}));
 assert.equal(r.current().gaps,1);
 w.gameMs=2000;
 pushEvent(w,ev('impact_hit',w.gameMs,'hit'));
 assert.equal(w.events[0],echo,'a new spectator can still see the burst');
 w.gameMs=2450;
 pushEvent(w,ev('after_burst',w.gameMs,'build'));
 assert.equal(w.events.some(e=>e.id===echo.id),false);
});

test('resumes the same wave after a restart without duplicating old events',()=>{
 const first=createBattleRecorder(null);
 first.observe(frame({game:0,wall:1_000_500,events:[ev('a',1000,'wound',{wallMs:1_000_100}),ev('b',2000,'heal',{wallMs:1_000_200})]}));
 const saved=structuredClone(first.current());
 const second=createBattleRecorder(saved);
 assert.equal(second.observe(frame({game:0,wall:1_001_000,events:[ev('a',1000,'wound',{wallMs:1_000_100}),ev('b',2000,'heal',{wallMs:1_000_200}),ev('c',3000,'kill',{wallMs:1_001_100})]})),null);
 const log=second.current();
 assert.equal(log.restarts,1);assert.equal(log.complete,false);
 assert.deepEqual(log.events.map(e=>e.kind),['wound','heal','kill']);
 assert.equal(log.endedWallMs,null);assert.equal(log.updatedWallMs,1_001_000);
});

test('finishes a resumed battle of another wave and returns it',()=>{
 const first=createBattleRecorder(null);
 first.observe(frame({game:0,events:[ev('a',1000,'wound')]}));
 const saved=structuredClone(first.current());
 const second=createBattleRecorder(saved);
 const finished=second.observe(frame({phase:'preparation',waveId:'wave_D',wall:5_000_000}));
 assert.equal(finished.waveId,'wave_A');assert.equal(finished.outcome,'interrupted');assert.equal(finished.endedWallMs,5_000_000);assert.equal(finished.restarts,0);
 assert.equal(second.current(),null);
});

test('formats the text log and the one-line summary',()=>{
 const r=createBattleRecorder(null);
 r.observe(frame({game:0,wall:1_000_000,players:[player('p1','TestHero')],
  walls:[{id:'wall_1',mapId:'m',cell:{x:1,y:1},hp:200,maxHp:200},{id:'wall_2',mapId:'m',cell:{x:1,y:2},hp:100,maxHp:200}],
  towers:[{id:'tw_1',kind:'sentry',level:2,constructionRemainingGameMs:null},{id:'tw_2',kind:'trap',level:1,constructionRemainingGameMs:5000}],
  enemies:[{id:'td_1',kind:'runner'}],
  events:[ev('hit1',4000,'hit',{sourceId:'td_1',targetId:'core_1',amount:250}),ev('w',65000,'wound',{sourceId:'td_1',targetId:'p1',text:'bleed'})]}));
 const finished=r.observe(frame({phase:'preparation',waveId:'wave_B',wall:2_000_000,recentWaves:[{waveId:'wave_A',wave:12,outcome:'defeat',stats:STATS}]}));
 const text=formatBattleText(finished);
 assert.equal(text.split('\n')[0],'Бой: волна 12, забег ff8ac49c — поражение (тестовый режим)');
 assert.ok(text.includes('Запись: полная (перезапусков: 0, пропусков событий: 0, не записано событий: 0)'));
 assert.ok(text.includes('Итог: TD убито 0, прорвалось 30; HD убито 14; урон 17141; лечение 2317; воскрешений 2; предметов потеряно 13'));
 assert.ok(text.includes('Сложность: бюджет 120; враги: runner×10, brute×4'));
 assert.ok(text.includes(' [0:00] td-build: ядро 3500/3500; стены 2 шт., 300/400; башни: sentry ур.2×1; укрепления: нет; враги: runner×1'));
 assert.ok(text.includes('        TestHero ур.16 medic 413/975 alive'));
 assert.ok(text.includes(' [1:05] ранение: враг:runner → TestHero — bleed'));
 assert.ok(text.includes('Урон за бой (кто → кого):\n враг:runner → ядро: 250 (1 попаданий)'));
 const line=formatBattleSummary(finished);
 assert.ok(line.length<=500);
 assert.equal(line,'Бой: волна 12 (забег ff8ac49c) — поражение, 16 мин 40 с; TD убито 0, прорвалось 30; HD убито 14; урон по ядру 250; ранены: TestHero; в госпиталь: нет. Лог: /api/admin/battles/wave_A.txt');
});

function fakeStore(){
 const store={saved:[],failing:false,open:null,save(log){if(store.failing)throw new Error('disk full');store.saved.push(structuredClone(log));},latestOpen(){return store.open;}};
 return store;
}

test('service saves on start, flushes after 60 s, saves and logs the summary on finish, and saves on close',()=>{
 let now=1_000_000;const logs=[],errors=[],store=fakeStore();
 const service=createBattleLogService({store,log:l=>logs.push(l),error:e=>errors.push(e),wallNow:()=>now});
 service.observe(frame({game:0,wall:now}));
 assert.equal(store.saved.length,1);
 now+=1000;service.observe(frame({game:1000,wall:now}));
 assert.equal(store.saved.length,1);
 now+=BATTLE_LOG_FLUSH_WALL_MS;service.observe(frame({game:2000,wall:now}));
 assert.equal(store.saved.length,2);
 now+=500;service.observe(frame({phase:'preparation',waveId:'wave_B',wall:now,recentWaves:[{waveId:'wave_A',wave:12,outcome:'victory',stats:STATS}]}));
 assert.equal(store.saved.length,3);assert.equal(store.saved[2].outcome,'victory');
 assert.equal(logs.length,1);assert.ok(logs[0].startsWith('Бой: волна 12'));
 now+=500;service.observe(frame({phase:'td-build',waveId:'wave_C',wall:now}));
 assert.equal(store.saved.length,4);assert.equal(store.saved[3].waveId,'wave_C');
 service.close();
 assert.equal(store.saved.length,5);assert.equal(store.saved[4].waveId,'wave_C');
 assert.deepEqual(errors,[]);
 service.observe(null);
});

test('a throwing store never throws out of observe and the error line is rate-limited',()=>{
 let now=1_000_000;const errors=[],store=fakeStore();store.failing=true;
 const service=createBattleLogService({store,log:()=>{},error:e=>errors.push(e),wallNow:()=>now});
 assert.doesNotThrow(()=>service.observe(frame({game:0,wall:now})));
 now+=1000;assert.doesNotThrow(()=>service.observe(frame({game:1000,wall:now})));
 now+=BATTLE_LOG_FLUSH_WALL_MS;assert.doesNotThrow(()=>service.observe(frame({game:2000,wall:now})));
 assert.equal(errors.length,1);
 assert.ok(errors[0].includes('disk full'));
 now+=600_000;assert.doesNotThrow(()=>service.observe(frame({game:3000,wall:now})));
 assert.equal(errors.length,2);
 assert.doesNotThrow(()=>service.close());
});

test('a failing latestOpen reports one line and the service starts fresh',()=>{
 const errors=[];
 const store={save(){},latestOpen(){throw new Error('corrupt')}};
 const service=createBattleLogService({store,log:()=>{},error:e=>errors.push(e),wallNow:()=>1});
 assert.equal(errors.length,1);
 assert.doesNotThrow(()=>service.observe(frame({game:0,wall:1})));
 assert.doesNotThrow(()=>service.close());
});

test('final is the state of the very last battle frame, even when frames are 200 ms apart',()=>{
 const r=createBattleRecorder(null);
 r.observe(frame({game:0,wall:1_000_000,coreHp:3500}));
 r.observe(frame({game:200,wall:1_000_200,coreHp:3100}));
 r.observe(frame({game:400,wall:1_000_400,coreHp:2800}));
 assert.equal(r.current().final.core.hp,2800);
});

test('a frame that finishes wave A and starts wave B labels the next B events by name',()=>{
 const r=createBattleRecorder(null);
 r.observe(frame({game:0,players:[player('p1','TestHero')]}));
 r.observe(frame({phase:'td-build',waveId:'wave_B',game:0,wall:3_000_000,players:[player('p1','TestHero')],recentWaves:[{waveId:'wave_A',wave:12,outcome:'defeat',stats:STATS}]}));
 r.observe(frame({phase:'td-build',waveId:'wave_B',game:500,players:[player('p1','TestHero')],events:[ev('w',600,'wound',{targetId:'p1'})]}));
 assert.equal(r.current().waveId,'wave_B');
 assert.equal(r.current().events[0].target,'TestHero');
});

test('stateOf rounds player hp to whole numbers',()=>{
 const r=createBattleRecorder(null);
 r.observe(frame({game:0,players:[player('p1','TestHero',{hp:413.27})]}));
 assert.equal(r.current().phases[0].state.players[0].hp,413);
});

test('observe after close does not write to the store',()=>{
 let now=1_000_000;const store=fakeStore();
 const service=createBattleLogService({store,log:()=>{},error:()=>{},wallNow:()=>now});
 service.observe(frame({game:0,wall:now}));
 assert.equal(store.saved.length,1);
 service.close();
 assert.equal(store.saved.length,2);
 now+=BATTLE_LOG_FLUSH_WALL_MS+1000;
 service.observe(frame({game:1000,wall:now}));
 service.observe(frame({phase:'preparation',waveId:'wave_Q',wall:now,recentWaves:[{waveId:'wave_A',wave:12,outcome:'victory',stats:STATS}]}));
 assert.equal(store.saved.length,2);
});
