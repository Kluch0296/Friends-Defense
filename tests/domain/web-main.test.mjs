import {frameWorld} from '../frame-world.mjs';
import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import {build} from 'esbuild';import {moduleAt} from '../helpers.mjs';import {webHarness,mockSockets} from '../acceptance/web-harness.mjs';
const source=(await build({entryPoints:['web/main.ts'],bundle:true,platform:'browser',format:'iife',write:false})).outputFiles[0].text;
const manifest=JSON.parse(readFileSync('public/art/asset-manifest.json','utf8')),html=readFileSync('public/index.html','utf8');
const {project}=await moduleAt('src/application/projection.ts'),{generateCamp}=await moduleAt('src/domain/map.ts'),{loadGameConfig}=await moduleAt('src/domain/config.ts');const config=loadGameConfig(JSON.parse(readFileSync('config/game.json','utf8')));
const frame=(epoch,seq,name='Ира',paused=false,mapId='map_fixture')=>project(frameWorld({stateVersion:1,gameMs:0,lastObservedWallMs:1000000,speed:1,testMode:true,runId:'run',waveId:'wave',phaseId:'phase',map:generateCamp(mapId,config),items:[],starterGrants:[],players:[{id:'p_a',name,level:1,xp:0,skills:{shooting:0,endurance:0,medicine:0},hp:100,maxHp:100,role:'defense',resources:{coins:160,ore:4,medkits:1},joined:true,deployed:true,manualPassive:paused,lastEngagementWallMs:1000000,position:{x:20.5,y:13.5},anchor:{x:20,y:13},defenseAnchor:{x:20,y:13},motionEpoch:0,task:null}]},config),config,epoch,seq,1000000+seq*200,[]);
function setup(options={}){const {fetch:fetchOverride,...harnessOptions}=options;const {Socket,sockets}=mockSockets(),pending=[];const fetch=fetchOverride??(url=>url==='/api/snapshot'?new Promise(resolve=>pending.push(resolve)):Promise.resolve({ok:true,json:async()=>manifest}));const h=webHarness(source,{fetch,WebSocket:Socket,manifest,html,...harnessOptions});return {h,sockets,pending,reply:(index,snapshot)=>pending[index]({ok:true,json:async()=>snapshot})};}
test('phase alerts follow live phase changes and skip an empty HD handoff',()=>{
 const notes=[],volumeChanges=[];
 class AudioContext{
  state='suspended';currentTime=0;destination={};
  resume(){this.state='running';return Promise.resolve();}
  createGain(){
   const ramps=[];
   return {ramps,gain:{setValueAtTime(){},linearRampToValueAtTime(value){ramps.push(value);},exponentialRampToValueAtTime(){},setTargetAtTime(value){volumeChanges.push(value);}},connect(){},disconnect(){volumeChanges.push('disconnected');}};
  }
  createPeriodicWave(real,imag){return Array.from(imag);}
  createOscillator(){
   const frequency={value:0,setValueAtTime(value){this.value=value;},linearRampToValueAtTime(){}};
   let harmonics, envelope, start;
   return {
    frequency,setPeriodicWave(wave){harmonics=wave;},connect(output){envelope=output;},disconnect(){},
    start(at){start=at;},
    stop(at){notes.push({frequency:frequency.value,durationMs:Math.round((at-start)*1000),peak:Math.max(...envelope.ramps),harmonics});}
   };
  }
 }
 const storage=new Map();
 const {h,sockets}=setup({AudioContext,storage});
 // The control is built into #sound-control; its children are created with createElement, so walk down from the host.
 const findById=(node,id)=>{if(node.id===id)return node;for(const child of node.children??[]){const found=findById(child,id);if(found)return found;}return null;};
 const send=(seq,phase,empty,epoch='epoch',socket=sockets[0],phaseId='phase_'+seq,enemies=[])=>{
  const snapshot=frame(epoch,seq);
  Object.assign(snapshot.run,{phase,phaseId,phaseRemainingGameMs:null});
  snapshot.enemies=enemies;
  if(empty!==undefined){
   snapshot.map.kind='outpost';
   snapshot.run.tdOutcome={transitionId:'tdhand_fixture',sourceMapId:'td_fixture',destinationMapId:snapshot.map.id,killed:Number(empty),leaked:Number(!empty),adminResolved:0,total:1,transferred:Number(!empty),empty,pendingHDResolution:true};
  }
  socket.frame(snapshot);
  assert.equal(h.elements.get('phase-steps').dataset.phase,phase);
  return notes.splice(0);
 };
 const first=sockets[0];first.open();
 assert.deepEqual(send(1,'preparation'),[]);
 assert.deepEqual(send(2,'td-build'),[],'before the first gesture');
 h.emitDocument('click');
 assert.deepEqual(send(3,'td-build',undefined,'epoch',first,'phase_2'),[],'same phase instance');
 assert.equal(send(4,'td-build').length,2,'regenerating the TD map starts a new build timer');
 const td=send(5,'td-assault');
 assert.equal(td.length,2);
 assert.ok(td.every(note=>note.peak===0.32&&note.durationMs===240&&!note.harmonics));
 assert.deepEqual(send(6,'hero-defense',true),[]);
 assert.equal(send(7,'preparation').length,2);
 const construction=send(8,'td-build');
 assert.equal(construction.length,2);
 assert.notDeepEqual(construction,td);
 assert.deepEqual(send(9,'td-assault'),td);
 const hd=send(10,'hero-defense',false);
 assert.equal(hd.length,1);
 assert.equal(hd[0].durationMs,1550);
 assert.equal(hd[0].peak,0.36);
 assert.ok(hd[0].frequency<td[0].frequency);
 assert.ok(hd[0].harmonics.filter(coefficient=>coefficient>0).length>=4);
 first.close();h.reconnect();const reconnected=sockets[1];reconnected.open();
 assert.deepEqual(send(11,'hero-defense',false,'epoch',reconnected,'phase_10'),[],'same phase after reconnect');
 assert.equal(send(12,'preparation',undefined,'epoch',reconnected).length,2);
 assert.deepEqual(send(13,'hero-defense',undefined,'epoch',reconnected),[],'admin opened HD without enemies');
 const enemy={id:'enemy_admin',kind:'runner',position:{x:2,y:4},hp:30,maxHp:30,routeId:null,damage:1,speedCellsPerGameSecond:0.5,attackIntervalGameMs:1000,attackRangeCells:1,resistances:[],routeProgress:null,targetId:null,effects:[]};
 assert.deepEqual(send(14,'hero-defense',undefined,'epoch',reconnected,'phase_13',[enemy]),hd,'the first spawned enemy starts the battle');
 assert.deepEqual(send(15,'hero-defense',undefined,'epoch',reconnected,'phase_13',[enemy]),[]);
 sockets[1].close();h.reconnect();const restarted=sockets[2];restarted.open();
 assert.deepEqual(send(1,'preparation',undefined,'new',restarted),[],'first frame after server restart');
 const soundControl=h.elements.get('sound-control'),muteBox=findById(soundControl,'sound-muted');
 assert.ok(muteBox,'the mute checkbox is part of the volume control');
 muteBox.checked=true;muteBox.emit('change');
 assert.equal(JSON.parse(storage.get('friends-defense.sound-settings')).muted,true);
 assert.deepEqual(send(2,'td-build',undefined,'new',restarted),[],'muted: the next phase change is silent');
 muteBox.checked=false;muteBox.emit('change');
 assert.equal(JSON.parse(storage.get('friends-defense.sound-settings')).muted,false);
 assert.deepEqual(volumeChanges,[0,'disconnected'],'unmuting replaces the output without reviving muted tones');
 assert.deepEqual(send(3,'td-assault',undefined,'new',restarted),td);
});
test('camera resize retains zoom/center; shared map/removal selection clears and missing clipboard falls back',async()=>{const {h,sockets}=setup();await h.flush();sockets[0].open();sockets[0].frame(frame('epoch',1));h.render();const draw=h.playerDraw();assert.ok(draw);h.elements.get('zoom-in').emit('click');h.render();const before=h.playerDraw();const scale=before[7];h.resize(1000,750);h.render();const after=h.playerDraw();assert.equal(after[7],scale);assert.ok(Math.abs(after[5]-before[5]-50)<1e-6);assert.ok(Math.abs(after[6]-before[6]-50)<1e-6);
 h.elements.get('roster').children[0].emit('click');assert.match(h.elements.get('inspector').textContent,/Ира/);sockets[0].frame(frame('epoch',2,'Ира',false,'new_map'));h.render();assert.match(h.elements.get('inspector').textContent,/Выберите объект/);const fitZoom=h.elements.get('zoom').textContent;assert.notEqual(fitZoom,'');
 h.elements.get('roster').children[0].emit('click');const removed=frame('epoch',3);removed.map.id='new_map';removed.players=[];sockets[0].frame(removed);h.render();assert.match(h.elements.get('inspector').textContent,/Выберите объект/);
 h.elements.get('objects').children[0].emit('click');const copy=h.elements.get('inspector').children.at(-1);assert.doesNotThrow(()=>copy.emit('click'));assert.equal(copy.textContent,'Выделите координату и скопируйте');
});
test('inspector keeps empty-state visible after the last item record disappears',async()=>{const {h,sockets}=setup();await h.flush();sockets[0].open();const present=frame('epoch',1);present.players[0].inventory=[{id:'item_literal',ownerId:'p_a',ownerName:'Ира',catalogId:'test',name:'Тестовый предмет',category:'gear',condition:100,equipped:false,usable:true,starter:false}];sockets[0].frame(present);h.elements.get('roster').children[0].emit('click');const section=h.elements.get('inspector').children.find(node=>node.children.some(child=>child.tagName==='H3'&&child.textContent==='Личное'));assert.ok(section);assert.equal(section.children[1].hidden,true);assert.match(section.textContent,/Тестовый предмет/);assert.doesNotMatch(section.textContent,/item_literal|p_a/);const removed=frame('epoch',2,'Ира');sockets[0].frame(removed);assert.equal(section.children[1].hidden,false,'empty state reappears when the last published record is removed');assert.doesNotMatch(section.textContent,/Тестовый предмет/);});test('pending old HTTP before first new WS and obsolete socket callbacks are fenced on reconnect',async()=>{const {h,sockets,pending,reply}=setup();sockets[0].open();sockets[0].frame(frame('current',1,'Текущий'));sockets[0].close();assert.equal(pending.length,2);h.reconnect();const current=sockets[1];reply(1,frame('unseen-old',99,'Устаревший'));await h.flush();assert.match(h.elements.get('roster').textContent,/Текущий/);
 // A request begun in the new connection generation must not consume its pending WS reset.
 h.interval(1000);assert.equal(pending.length,3);reply(2,frame('another-old',99,'Другой старый'));await h.flush();assert.match(h.elements.get('roster').textContent,/Текущий/);current.open();current.frame(frame('new',1,'Новый'));assert.match(h.elements.get('roster').textContent,/Новый/);sockets[0].frame(frame('late-old',999,'Просроченный'));sockets[0].emit('error');reply(0,frame('initial-old',999,'Старый HTTP'));await h.flush();assert.match(h.elements.get('roster').textContent,/Новый/);assert.equal(current.closed,0);current.frame(frame('new',2,'Новый 2'));assert.match(h.elements.get('roster').textContent,/Новый 2/);
});
test('silent open socket recovers while paused one-second stream has no reconnect storm',async()=>{const {h,sockets}=setup();await h.flush();sockets[0].open();sockets[0].frame(frame('epoch',1));h.render(0);h.render(300);const frozen=h.playerDraw();h.render(1500);assert.deepEqual(h.playerDraw().slice(5),frozen.slice(5));h.interval(3000);assert.equal(sockets[0].closed,1);h.reconnect();const current=sockets[1];current.open();current.frame(frame('epoch',2,'Ира',true));for(let i=1;i<=8;i++){h.setTime(3000+i*1000);current.frame(frame('epoch',2+i,'Ира',true));h.interval(3000+i*1000);}assert.equal(current.closed,0);
});

test('silent socket close handshake cannot hold reconnect or fallback; late close is obsolete',async()=>{const {h,sockets,pending}=setup();await h.flush();const old=sockets[0];old.open();old.frame(frame('epoch',1));old.close=()=>{old.closed++;old.readyState=2;};h.interval(3000);assert.equal(old.closed,1);assert.equal(pending.length,2);h.reconnect();assert.equal(sockets.length,2);const current=sockets[1];current.open();current.frame(frame('new',1,'Восстановлен'));old.emit('close');old.emit('message',{data:JSON.stringify({type:'snapshot',snapshot:frame('late',100,'Старый')})});assert.equal(current.closed,0);assert.match(h.elements.get('roster').textContent,/Восстановлен/);});
test('inspector role line shows the selected role label and projected speed with a Russian decimal comma',async()=>{const {h,sockets}=setup();await h.flush();sockets[0].open();const attack=frame('epoch',1);attack.players[0].role='attack';attack.players[0].combat.speedCellsPerGameSecond=1.25;sockets[0].frame(attack);h.elements.get('roster').children[0].emit('click');assert.match(h.elements.get('inspector').textContent,/Роль: атака · скорость 1,25 кл\.\/с/);const medic=frame('epoch',2);medic.players[0].role='medic';sockets[0].frame(medic);assert.ok(h.elements.get('inspector').children.some(node=>node.textContent.startsWith('Роль: медик')));});
test('defense footer keeps live current-wave counters distinct from preserved completed victory and defeat rows across later snapshots',async()=>{
 const {h,sockets}=setup();await h.flush();sockets[0].open();
 const zero={tdKilled:0,tdLeaked:0,hdKilled:0,adminResolved:0,damage:0,healing:0,revives:0,gearReturned:0,gearLost:0,rewards:{},teamReserve:0};
 const victory={...zero,tdKilled:7,tdLeaked:2,hdKilled:2,damage:140,healing:15,revives:1,gearReturned:3,gearLost:1,rewards:{p_a:21,p_departed:2},teamReserve:4};
 const defeat={...zero,tdKilled:5,tdLeaked:6,hdKilled:1,adminResolved:1,damage:90,gearLost:2,rewards:{p_a:9}};
 const history=[{waveId:'wave_won',wave:1,outcome:'victory',stats:victory},{waveId:'wave_lost',wave:2,outcome:'defeat',stats:defeat}];
 const summary=()=>h.elements.get('defense').children.at(-1);
 const first=frame('epoch',1);first.run.wave=3;first.stats={...zero,tdKilled:1,damage:12,teamReserve:4};first.recentWaves=structuredClone(history);sockets[0].frame(first);h.render();const statDetail=h.elements.get('stats-detail'),statNodes=[...statDetail.children];assert.doesNotMatch(statDetail.textContent,/Статистика загружается/,'the HTML loading placeholder clears on the first complete snapshot');assert.match(summary().textContent,/Ира: 21, неизвестный участник: 2/);assert.doesNotMatch(summary().textContent,/p_departed/);
 let rows=summary().children;assert.equal(rows.length,3);
 assert.equal(rows[0].textContent,'Текущая волна 3: TD убито 1 · утечки 0 · HD убито 0 · админ. 0 · урон 12 · лечение 0 · воскрешения 0 · снаряжение возвращено 0 / потеряно 0 · награды нет · резерв 4');
 assert.equal(rows[1].dataset.waveId,'wave_won');assert.equal(rows[1].textContent,' · Завершённая волна 1: победа · TD убито 7 · утечки 2 · HD убито 2 · админ. 0 · урон 140 · лечение 15 · воскрешения 1 · снаряжение возвращено 3 / потеряно 1 · награды Ира: 21, неизвестный участник: 2 · резерв 4');
 assert.equal(rows[2].dataset.waveId,'wave_lost');assert.equal(rows[2].textContent,' · Завершённая волна 2: поражение · TD убито 5 · утечки 6 · HD убито 1 · админ. 1 · урон 90 · лечение 0 · воскрешения 0 · снаряжение возвращено 0 / потеряно 2 · награды Ира: 9 · резерв 0');
 const completed=[rows[1].textContent,rows[2].textContent];
 // Later snapshot after a defeat reset: current counters are zero, completed rows must not change.
 const second=frame('epoch',2);second.run.wave=1;second.stats={...zero};second.recentWaves=structuredClone(history);sockets[0].frame(second);h.render();
 rows=summary().children;assert.equal(rows.length,3);assert.match(rows[0].textContent,/^Текущая волна 1: TD убито 0 · утечки 0 · HD убито 0 /);assert.deepEqual([rows[1].textContent,rows[2].textContent],completed);assert.deepEqual([...statDetail.children],statNodes,'stats rows retain their nodes across snapshots and completed outcomes');
 assert.doesNotMatch(rows[0].textContent,/TD убито 7|TD убито 5|победа|поражение/);
 // A third snapshot appends a newer victory; earlier rows keep their order and text.
 const third=frame('epoch',3);third.run.wave=2;third.stats={...zero,hdKilled:1};third.recentWaves=[...structuredClone(history),{waveId:'wave_won_again',wave:1,outcome:'victory',stats:{...zero,hdKilled:4}}];sockets[0].frame(third);h.render();
 rows=summary().children;assert.equal(rows.length,4);assert.deepEqual([rows[1].textContent,rows[2].textContent],completed);assert.equal(rows[3].dataset.waveId,'wave_won_again');assert.match(rows[3].textContent,/^ · Завершённая волна 1: победа · TD убито 0 · утечки 0 · HD убито 4 /);assert.match(rows[0].textContent,/^Текущая волна 2: TD убито 0 · утечки 0 · HD убито 1 /);
});
test('Hero-defense world status distinguishes the live enemy count from the TD transfer total across frames',async()=>{
 const {h,sockets}=setup();await h.flush();sockets[0].open();
 const make=(seq,currentEnemies,hdKilled)=>{
  const s=frame('epoch',seq);s.map.kind='outpost';s.run.phase='hero-defense';s.run.phaseId='phase_hd';s.run.phaseRemainingGameMs=null;
  s.run.tdOutcome={transitionId:'tdhand_fixture',sourceMapId:'td_fixture',destinationMapId:s.map.id,killed:0,leaked:19,adminResolved:0,total:19,transferred:19,empty:false,pendingHDResolution:true};
  s.stats.hdKilled=hdKilled;
  s.enemies=Array.from({length:currentEnemies},(_,i)=>({id:'enemy_'+i,kind:'runner',position:{x:2+i,y:4},hp:30,maxHp:30,routeId:null,damage:1,speedCellsPerGameSecond:0.5,attackIntervalGameMs:1000,attackRangeCells:1,resistances:[],routeProgress:null,targetId:null,effects:[]}));
  return s;
 };
 const first=make(1,13,6);sockets[0].frame(first);h.render();
 assert.match(h.elements.get('phase').textContent,/враги у заставы 13/,'phase strip uses the live enemy array');
 assert.match(h.elements.get('world-status').textContent,/передано к заставе 19/,'world status labels the immutable TD transfer total');
 assert.doesNotMatch(h.elements.get('world-status').textContent,/враги у заставы\s+19/,'transferred total is not presented as the live count');
 assert.match(h.elements.get('defense').textContent,/HD убито 6/,'current wave footer uses live HD kills');
 const second=structuredClone(first);second.seq=2;second.serverWallMs+=200;second.gameMs+=200;second.enemies=second.enemies.slice(0,12);second.stats.hdKilled=7;sockets[0].frame(second);h.render();
 assert.match(h.elements.get('phase').textContent,/враги у заставы 12/,'later phase label reflects the surviving live enemies');
 assert.match(h.elements.get('world-status').textContent,/передано к заставе 19/,'the original transfer total remains available');
 assert.doesNotMatch(h.elements.get('world-status').textContent,/враги у заставы\s+19/);
 assert.match(h.elements.get('defense').textContent,/HD убито 7/,'later footer reflects the next live kill');
});
test('4.3 defense footer shows live active/deployable counts and the locked threat line only for the current wave',async()=>{
 const {h,sockets}=setup();await h.flush();sockets[0].open();const rest=()=>h.elements.get('defense').children[3];
 sockets[0].frame(frame('epoch',1));h.render();assert.equal(rest().textContent,' · Активные 1 · Пассивные 0 · Защитники 1');
 const locked=frame('epoch',2);locked.difficulty={...locked.difficulty,lockedWaveId:locked.run.waveId,rawBudget:96,lockedBudget:16,previousBudget:12,capReason:'growth-cap'};locked.players[0].activity='manual-passive';sockets[0].frame(locked);h.render();
 assert.equal(rest().textContent,' · Активные 0 · Пассивные 1 · Защитники 1 · Угроза 16 (расчёт 96, предел роста)');
 const stale=frame('epoch',3);stale.difficulty={...stale.difficulty,lockedWaveId:'wave_old',rawBudget:16,lockedBudget:16};sockets[0].frame(stale);h.render();
 assert.equal(rest().textContent,' · Активные 1 · Пассивные 0 · Защитники 1');
});

test('a wound during Hero Defense shows the notice over the map and announces it; the notice hides after 9 s',async()=>{
 const {h,sockets}=setup();await h.flush();sockets[0].open();h.elements.get('hd-notice').hidden=true;const seed=frame('epoch',1);seed.run.phase='hero-defense';sockets[0].frame(seed);h.render(100);
 assert.equal(h.elements.get('hd-notice').hidden,true,'nothing shown before the first wound');
 const wound={id:'event_wound_hd',gameMs:200,wallMs:1000200,mapId:null,phaseId:null,kind:'wound',sourceId:null,targetId:'p_a',position:null,amount:null,text:'weapon',style:null};
 const hd=frame('epoch',2);hd.run.phase='hero-defense';hd.events=[wound];sockets[0].frame(hd);h.render(200);
 assert.equal(h.elements.get('hd-notice').hidden,false);assert.equal(h.elements.get('hd-notice').textContent,'Ира ранен.');assert.equal(h.elements.get('announcement').textContent,'Ира ранен.');
 h.reconnect();assert.equal(h.elements.get('hd-notice').hidden,true,'the notice hides after 9 s');
});
test('a stored evacuation during Hero Defense shows the Hero Defense notice',async()=>{
 const {h,sockets}=setup();await h.flush();sockets[0].open();h.elements.get('hd-notice').hidden=true;const seed=frame('epoch',1);seed.run.phase='hero-defense';sockets[0].frame(seed);h.render(100);
 const evac={id:'event_evac_stored_hd',gameMs:200,wallMs:1000200,mapId:null,phaseId:null,kind:'hospital',sourceId:null,targetId:'p_a',position:null,amount:null,text:'evacuation-stored',style:null};
 const hd=frame('epoch',2);hd.run.phase='hero-defense';hd.events=[evac];sockets[0].frame(hd);h.render(200);
 assert.equal(h.elements.get('hd-notice').hidden,false);assert.equal(h.elements.get('hd-notice').textContent,'Ира эвакуирован в госпиталь после боя.');assert.equal(h.elements.get('announcement').textContent,'Ира эвакуирован в госпиталь после боя.');
});
test('an achievement shows its notice in any phase, names the title, and the roster shows the title',async()=>{
 // 9.5 (D12): the notice copy comes from the achievement id and its tier title; the roster shows the title after the name.
 const {h,sockets}=setup();await h.flush();sockets[0].open();h.elements.get('hd-notice').hidden=true;const seed=frame('epoch',1);seed.run.phase='td-assault';sockets[0].frame(seed);h.render(100);
 const ach={id:'ach_p_a_first-wave',gameMs:200,wallMs:1000200,mapId:null,phaseId:null,kind:'achievement',sourceId:'p_a',targetId:null,position:null,amount:null,text:'first-wave',style:null};
 const next=frame('epoch',2);next.run.phase='td-assault';next.players[0].title='Новобранец';next.events=[ach];sockets[0].frame(next);h.render(200);
 const copy='Ира получает ачивку «Первая волна» · титул «Новобранец».';
 assert.equal(h.elements.get('hd-notice').hidden,false);assert.equal(h.elements.get('hd-notice').textContent,copy);assert.equal(h.elements.get('announcement').textContent,copy);
 assert.match(h.elements.get('roster').textContent,/Ира · «Новобранец»/);
});
test('a wound in another phase is announced but does not show the Hero Defense notice',async()=>{
 const {h,sockets}=setup();await h.flush();sockets[0].open();h.elements.get('hd-notice').hidden=true;const seed=frame('epoch',1);seed.run.phase='td-assault';sockets[0].frame(seed);h.render(100);
 const wound={id:'event_wound_td',gameMs:200,wallMs:1000200,mapId:null,phaseId:null,kind:'wound',sourceId:null,targetId:'p_a',position:null,amount:null,text:'weapon',style:null};
 const next=frame('epoch',2);next.run.phase='td-assault';next.events=[wound];sockets[0].frame(next);h.render(200);
 assert.equal(h.elements.get('hd-notice').hidden,true);assert.equal(h.elements.get('announcement').textContent,'Ира ранен.');
});
test('an event that was already in the first frame never shows the Hero Defense notice',async()=>{
 const {h,sockets}=setup();await h.flush();sockets[0].open();h.elements.get('hd-notice').hidden=true;const wound={id:'event_wound_old_hd',gameMs:100,wallMs:1000100,mapId:null,phaseId:null,kind:'wound',sourceId:null,targetId:'p_a',position:null,amount:null,text:'weapon',style:null};
 const seed=frame('epoch',1);seed.run.phase='hero-defense';seed.events=[wound];sockets[0].frame(seed);h.render(100);
 assert.equal(h.elements.get('hd-notice').hidden,true,'the seeded ring is history');assert.equal(h.elements.get('announcement').textContent,'');
 const again=frame('epoch',2);again.run.phase='hero-defense';again.events=structuredClone([wound]);sockets[0].frame(again);h.render(200);
 assert.equal(h.elements.get('hd-notice').hidden,true,'a repeated frame does not replay it');assert.equal(h.elements.get('announcement').textContent,'');
});


test('catalog rows keep exact selectable syntax, copy fallback/success, and focused copy controls across snapshots',async()=>{
 const {h,sockets}=setup();await h.flush();sockets[0].open();const first=frame('epoch',1);sockets[0].frame(first);const action=first.catalogs.actions.find(a=>a.syntax);assert.ok(action);const find=(node,key)=>{if(node.dataset?.commandKey===key)return node;for(const child of node.children??[]){const found=find(child,key);if(found)return found;}return null;};const row=find(h.elements.get('commands'),'action:'+action.id);assert.ok(row);const code=row.children[0].children.find(child=>child.tagName==='CODE');assert.equal(code.textContent,action.syntax,'failed copy retains exact selectable command text');const copy=row.children[1];copy.emit('click');assert.equal(copy.textContent,'Текст можно выделить');let copied='';h.navigator.clipboard={writeText:async text=>{copied=text;}};copy.emit('click');await h.flush();assert.equal(copied,action.syntax);assert.equal(copy.textContent,'Скопировано');
 const second=frame('epoch',2);second.catalogs.actions[0].name+=' · обновлено';sockets[0].frame(second);assert.equal(find(h.elements.get('commands'),'action:'+action.id),row,'keyed catalog rows are updated in place');assert.equal(row.children[1],copy,'focused copy control is retained across state frames');assert.match(row.textContent,/обновлено/);
 const commands=h.elements.get('commands').textContent;for(const syntax of ['!выйти','!помощь','!статус','!инвентарь','!магазин','!позиция <координата>','!оборона','!атака','!медик','!подобрать [ID сумки / координата]','!экипировать <название>'])assert.ok(commands.includes(syntax),'reference includes parser-supported syntax '+syntax);assert.match(commands,/!мороз <координата>/);assert.match(commands,/!огонь <координата>/);assert.match(commands,/!пулемёт <координата>/);assert.match(commands,/!шипы <координата>/);assert.match(commands,/!ловушка <координата>/);assert.match(commands,/!экипировать пистолет/);assert.match(commands,/!купить пистолет/);assert.doesNotMatch(commands,/ID pistol|!купить pistol/);assert.doesNotMatch(commands,/!экипировать (?:pistol|shotgun|rifle)\b|CAPABILITY_UNAVAILABLE/);
 for(const tower of first.catalogs.towers){const catalog=find(h.elements.get('commands'),'tower:'+tower.kind);assert.ok(catalog);assert.match(catalog.textContent,/Уровень 1: урон/);if(tower.kind==='trap'){assert.match(catalog.textContent,/постоянно замедляет на своей клетке/);assert.doesNotMatch(catalog.textContent,/интервал|дальность/);}for(const level of tower.levels)if(level.upgradeCost)assert.ok(catalog.textContent.includes(String(level.upgradeCost.coins))||catalog.textContent.includes(String(level.upgradeCost.ore)),'published level and upgrade costs remain visible');const syntax=catalog.children[0].children.find(child=>child.tagName==='CODE');assert.equal(syntax.textContent.match(/^!/)?.[0],'!');}
 assert.match(commands,/обработчик команды не подключён|условие доступности уточняется сервером|недоступно/);assert.ok(h.elements.get('commands').children.flatMap(section=>section.children.flatMap(group=>group.children)).filter(entry=>entry.className==='catalog-entry').every(entry=>entry.children[1].hidden===!entry.children[0].children.find(child=>child.tagName==='CODE').textContent),'rows without command syntax do not expose dead copy buttons');
});
test('action reference treats dynamic costs, null duration and zero resource yield as omitted rather than free',async()=>{
 const {h,sockets}=setup();await h.flush();sockets[0].open();const s=frame('epoch',1),action=s.catalogs.actions[0];action.commandType='build-tower';action.cost={coins:0,ore:0,medkits:0};action.durationGameMs=null;action.output.resources={coins:0,ore:0,medkits:0};action.output.xp=0;const template=structuredClone(action);s.catalogs.actions.push({...template,id:'join-reference-test',commandType:'join',syntax:'!старт',phases:['preparation'],lifeStates:['alive']},{...template,id:'cancel-reference-test',commandType:'cancel',syntax:'!отмена',phases:['preparation'],lifeStates:['alive']},{...template,id:'subsecond-reference-test',cooldownGameMs:1400},{...template,id:'millisecond-reference-test',cooldownGameMs:1});sockets[0].frame(s);const find=(node,key)=>node.dataset?.commandKey===key?node:(node.children??[]).map(child=>find(child,key)).find(Boolean);const row=find(h.elements.get('commands'),'action:'+action.id);assert.ok(row);assert.match(row.textContent,/точная цена указана в соответствующем каталоге/);assert.doesNotMatch(row.textContent,/бесплатно|без срока|результат: монеты 0|опыт 0/);assert.match(find(h.elements.get('commands'),'action:join-reference-test').textContent,/этапы: любая фаза · состояние: любое состояние/);assert.match(find(h.elements.get('commands'),'action:cancel-reference-test').textContent,/этапы: любая фаза · состояние: включая госпиталь/);assert.match(find(h.elements.get('commands'),'action:cancel-reference-test').textContent,/неиспользованный резерв возвращается/);assert.match(find(h.elements.get('commands'),'action:subsecond-reference-test').textContent,/перезарядка: 1,4 с игрового времени/);assert.match(find(h.elements.get('commands'),'action:millisecond-reference-test').textContent,/перезарядка: 1 мс игрового времени/);
});

test('retained wound event is not announced again while the live wound timer counts down, revives and resets',async()=>{
 const {h,sockets}=setup();await h.flush();sockets[0].open();const wound={id:'event_wound_old',gameMs:100,wallMs:1000100,mapId:'map_fixture',phaseId:'phase',kind:'wound',sourceId:'enemy_old',targetId:'p_a',position:{x:20.5,y:13.5},amount:null,text:'weapon',style:null};
 const push=(seq,lifeState,timer,events=[wound])=>{const s=frame('epoch',seq);s.players[0].lifeState=lifeState;s.players[0].hp=lifeState==='alive'?30:0;s.players[0].bleedRemainingGameMs=timer;s.events=structuredClone(events);sockets[0].frame(s);};
 push(1,'wounded',30000);assert.equal(h.elements.get('announcement').textContent,'','the seeded wound is history, not news');assert.match(h.elements.get('roster').textContent,/00:30/);
 push(2,'wounded',25000);assert.equal(h.elements.get('announcement').textContent,'','the retained wound is not announced again');assert.match(h.elements.get('roster').textContent,/00:25/,'the current roster timer updates');
 const revive={...wound,id:'event_revive',kind:'revive',sourceId:'p_a',amount:30,text:'revive'};push(3,'alive',null,[wound,revive]);assert.equal(h.elements.get('announcement').textContent,'');
 const nextWound={...wound,id:'event_wound_new',gameMs:400,wallMs:1000400};push(4,'wounded',45000,[wound,revive,nextWound]);assert.equal(h.elements.get('announcement').textContent,'Ира ранен.','the new wound is announced once');assert.match(h.elements.get('roster').textContent,/00:45/,'the newly wounded current hero uses the new live timer');
});
test('short gaps in a running world show no stale note, reconnect status or retry until 5 s without data',async()=>{
 const {h,sockets}=setup();await h.flush();sockets[0].open();sockets[0].frame(frame('epoch',1));const note=h.elements.get('inspection-stale'),retry=h.elements.get('retry-connection');
 for(const t of [300,1200,2500,4900]){h.render(t);assert.equal(note.hidden,true,'no note at '+t+' ms');assert.equal(h.elements.get('connection').textContent,'Связь установлена','no reconnect status at '+t+' ms');assert.equal(retry.hidden,true);}
 h.render(5000);assert.equal(note.hidden,false);assert.match(note.textContent,/движение и эффекты остановлены/);assert.match(h.elements.get('connection').textContent,/Связь восстанавливается/);assert.equal(retry.hidden,false);
});
test('a healthy pause keeps one steady stale note between 1 Hz frames and shows the age only when data is overdue',async()=>{
 const {h,sockets}=setup();await h.flush();sockets[0].open();const paused=frame('epoch',1,'Ира',true);paused.paused=true;paused.pauseReasons=['admin'];sockets[0].frame(paused);const note=h.elements.get('inspection-stale'),texts=[];for(const t of [10,100,400,900]){h.render(t);assert.equal(note.hidden,false,'note stays visible at '+t+' ms');texts.push(note.textContent);}
 assert.equal(new Set(texts).size,1,'the note text does not tick between paused frames');assert.match(texts[0],/мир на паузе/);assert.doesNotMatch(texts[0],/мс назад|с назад|Время лечения/);
 h.render(5000);assert.equal(note.hidden,false);assert.match(note.textContent,/с назад/,'overdue data shows its age');assert.match(note.textContent,/Время лечения уточнится/);
});
test('the squad default: nothing stored leaves an observer squad open, a stored collapse is kept, a stored open wins',()=>{
 const open=setup({storage:new Map()}).h.elements.get('roster-toggle');assert.equal(open.getAttribute('aria-expanded'),'true');
 const collapsed=setup({storage:new Map([['fd.roster.collapsed','1']])}).h.elements.get('roster-toggle');assert.equal(collapsed.getAttribute('aria-expanded'),'false');
 const expanded=setup({storage:new Map([['fd.roster.collapsed','0']])}).h.elements.get('roster-toggle');assert.equal(expanded.getAttribute('aria-expanded'),'true');
});
test('the phase plate opens the wave sheet and the sheet close button closes it',()=>{
 const {h}=setup();h.elements.get('phase-open').emit('click');
 assert.equal(h.document.body.classList.contains('sheet-open'),true);assert.equal(h.document.body.dataset.sheet,'stats');assert.equal(h.elements.get('sheet-title').textContent,'Волна');
 h.elements.get('sheet-close').emit('click');assert.equal(h.document.body.classList.contains('sheet-open'),false);
});
test('the dock more button toggles the one user menu',()=>{
 const {h}=setup();const menu=h.elements.get('user-menu');
 h.elements.get('dock-more').emit('click');assert.equal(menu.open,true);
 h.elements.get('dock-more').emit('click');assert.equal(menu.open,false);
});
test('layout B markup: no header row, the phase plate, the camera column and the unchecked rulers layer',()=>{
 assert.doesNotMatch(html,/<header class="phase-strip"/);
 assert.match(html,/<div id="phase-plate" class="phase-plate">/);assert.match(html,/<div class="cam" role="group"/);
 assert.match(html,/<input id="rulers" type="checkbox">/,'rulers is unchecked in the markup');
});
test('mobile inspection is dismissible, traps keyboard focus, returns focus, and cached paused state is not labeled disconnected',async()=>{
 const {h,sockets}=setup();await h.flush();h.resize(360,780);sockets[0].open();const paused=frame('epoch',1,'Ира',true);paused.paused=true;paused.pauseReasons=['admin'];sockets[0].frame(paused);h.render(300);assert.equal(h.elements.get('inspection-stale').hidden,false);assert.match(h.elements.get('inspection-stale').textContent,/Последние известные данные/);assert.match(h.elements.get('inspection-stale').textContent,/мир на паузе/);assert.doesNotMatch(h.elements.get('inspection-stale').textContent,/Время лечения/,'healthy 1 Hz paused snapshots must not imply a network failure');assert.equal(h.elements.get('connection').textContent,'Связь установлена · мир на паузе');
 const tabs=h.elements.get('mobile-tabs').children;assert.equal(tabs.length,3,'objects remain grouped under the existing roster tab');assert.equal(h.elements.get('roster-panel').dataset.mobileActive,'true');assert.equal(h.elements.get('objects-panel').dataset.mobileActive,'true');assert.equal(h.elements.get('stats-panel').dataset.mobileActive,'false');
 const row=h.elements.get('roster').children[0];row.focus();row.emit('click');const panel=h.elements.get('inspection-panel'),close=h.elements.get('close-inspector');assert.equal(panel.classList.contains('mobile-open'),true);assert.equal(close.hidden,false);assert.equal(h.document.activeElement,close);panel.emit('keydown',{key:'Tab',shiftKey:false});assert.equal(h.document.activeElement,close,'focus remains within the single-control detail sheet');close.emit('click');assert.equal(panel.classList.contains('mobile-open'),false);assert.equal(h.document.activeElement,row,'closing returns focus to the roster trigger');
 const objectRow=h.elements.get('objects').children[0];assert.ok(objectRow);objectRow.focus();objectRow.emit('click');assert.equal(panel.classList.contains('mobile-open'),true);assert.doesNotMatch(h.elements.get('inspector').textContent,/Выберите объект/);close.emit('click');assert.equal(panel.classList.contains('mobile-open'),false);assert.equal(h.document.activeElement,objectRow,'closing an object inspection returns focus to the selected object');assert.equal(h.elements.get('objects-panel').dataset.mobileActive,'true');
 const statsTab=tabs.find(button=>button.dataset.mobilePanel==='stats');statsTab.emit('click');assert.equal(statsTab.getAttribute('aria-pressed'),'true');assert.equal(h.elements.get('stats-panel').dataset.mobileActive,'true');assert.equal(h.elements.get('objects-panel').dataset.mobileActive,'false');const rosterTab=tabs.find(button=>button.dataset.mobilePanel==='roster');rosterTab.emit('click');assert.equal(h.elements.get('objects-panel').dataset.mobileActive,'true','roster tab restores object list visibility without adding a fifth tab');
});
test('open inspection reconciles mobile dialog semantics and focus when the viewport crosses the breakpoint',async()=>{
 const {h,sockets}=setup();await h.flush();sockets[0].open();sockets[0].frame(frame('epoch',1));const row=h.elements.get('roster').children[0],panel=h.elements.get('inspection-panel'),close=h.elements.get('close-inspector');row.focus();row.emit('click');assert.equal(panel.getAttribute('role'),null);assert.equal(h.document.activeElement,row);
 h.resize(360,780);assert.equal(panel.getAttribute('role'),'dialog');assert.equal(panel.getAttribute('aria-modal'),'true');assert.equal(h.document.activeElement,close,'opening the mobile drawer on resize moves focus into it');
 h.resize(900,650);assert.equal(panel.getAttribute('role'),null);assert.equal(panel.getAttribute('aria-modal'),null);assert.equal(h.document.activeElement,row,'returning to desktop restores focus to the selection trigger');assert.match(h.elements.get('inspector').textContent,/Ира/);
});
test('cold connection failure presents retry and a later authoritative snapshot recovers the page',async()=>{
 let fail=true;const {h,sockets}=setup({fetch:url=>url==='/api/snapshot'?(fail?Promise.reject(new Error('offline')):Promise.resolve({ok:true,json:async()=>frame('epoch',1)})):Promise.resolve({ok:true,json:async()=>manifest})});await h.flush();h.render(3501);assert.match(h.elements.get('connection').textContent,/Нет связи с сервером/);const retry=h.elements.get('retry-connection');assert.equal(retry.hidden,false);
 fail=false;retry.emit('click');await h.flush();const current=sockets[1];current.open();current.frame(frame('epoch',2));h.render(3600);assert.match(h.elements.get('roster').textContent,/Ира/,'a complete authoritative WebSocket snapshot restores the initial view');assert.equal(h.elements.get('connection').textContent,'Связь установлена');assert.equal(retry.hidden,true);
});
test('wounded deployed roster row remains distinct from an undeployed hero',async()=>{
 const {h,sockets}=setup();await h.flush();sockets[0].open();const wounded=frame('epoch',1);wounded.players[0].lifeState='wounded';wounded.players[0].hp=0;wounded.players[0].bleedRemainingGameMs=30000;sockets[0].frame(wounded);const row=h.elements.get('roster').children[0];assert.match(row.textContent,/ранен · не может сражаться/);assert.doesNotMatch(row.textContent,/не развёрнут/);
});
test('empty events and completed-wave history markers survive zero to history to zero',async()=>{
 const {h,sockets}=setup();await h.flush();sockets[0].open();const zero={tdKilled:0,tdLeaked:0,hdKilled:0,adminResolved:0,damage:0,healing:0,revives:0,gearReturned:0,gearLost:0,rewards:{},teamReserve:0};
 const first=frame('epoch',1);first.events=[];first.recentWaves=[];sockets[0].frame(first);const stats=h.elements.get('stats-detail'),empty=stats.children.find(node=>node.textContent==='Нет завершённых волн');assert.ok(empty);assert.equal(empty.hidden,false);
 const second=frame('epoch',2);second.stats={...zero,tdKilled:1};second.recentWaves=[{waveId:'wave_done',wave:1,outcome:'victory',stats:{...zero,tdKilled:4}}];sockets[0].frame(second);assert.equal(empty.hidden,true);assert.equal(stats.children.find(node=>node.dataset.waveId==='wave_done').textContent.includes('Завершённая волна 1'),true);
 const third=frame('epoch',3);third.stats={...zero};third.recentWaves=[];third.events=[];sockets[0].frame(third);assert.ok(stats.children.includes(empty),'the stable empty-history marker is retained');assert.equal(empty.hidden,false);
});

test('wave leaderboard cycles, skips empty pages, pauses while minimized, stays open after final restore, and remembers dismissal by wave',async()=>{
 const {h,sockets}=setup();await h.flush();sockets[0].open();
 const stats={tdKilled:0,tdLeaked:0,hdKilled:0,adminResolved:0,damage:0,healing:0,revives:0,gearReturned:0,gearLost:0,rewards:{},teamReserve:0};
 const snapshot=frame('epoch',1);snapshot.run.wave=2;snapshot.run.phaseId='prep_result';
 snapshot.recentWaves=[{waveId:'wave_complete_1',wave:1,outcome:'victory',stats}];
 snapshot.leaderboard={waveId:'wave_complete_1',wave:1,phaseId:'prep_result',pages:[
  {key:'td-damage',title:'Урон башен',entries:[{playerId:'p_a',playerName:'Ира',value:50},{playerId:'p_b',playerName:'Борис',value:25}]},
  {key:'hd-damage',title:'Нанесённый урон',entries:[{playerId:'p_a',playerName:'Ира',value:40}]},
  {key:'hd-taken',title:'Полученный урон',entries:[]},
  {key:'hd-healing',title:'Вылечено здоровья',entries:[{playerId:'p_a',playerName:'Ира',value:10}]}
 ]};
 sockets[0].frame(snapshot);h.render(0);
 const panel=h.elements.get('wave-leaderboard'),chip=h.elements.get('wave-leaderboard-chip');
 assert.equal(panel.hidden,false);assert.match(h.elements.get('wave-leaderboard-wave').textContent,/1/);
 assert.match(h.elements.get('wave-leaderboard-body').textContent,/Владелец/);
 assert.match(h.elements.get('wave-leaderboard-body').textContent,/Ира/);
 h.elements.get('wave-leaderboard-minimize').emit('click');assert.equal(panel.hidden,true);assert.equal(chip.hidden,false);
 h.render(4000);chip.emit('click');assert.equal(panel.hidden,false,'restore resumes the current page');
 h.render(6999);assert.equal(h.elements.get('wave-leaderboard-progress').textContent,'1 / 3','the empty «Полученный урон» page is skipped');
 h.render(11000);assert.equal(h.elements.get('wave-leaderboard-title').textContent,'Нанесённый урон');
 h.render(18000);assert.equal(h.elements.get('wave-leaderboard-title').textContent,'Вылечено здоровья');assert.equal(h.elements.get('wave-leaderboard-progress').textContent,'3 / 3');
 h.render(25000);assert.equal(panel.hidden,true);assert.equal(chip.hidden,false,'last-page timeout minimizes the result');
 chip.emit('click');assert.equal(panel.hidden,false);h.render(33000);assert.equal(panel.hidden,false,'restoring after the timed tour keeps the final page open');
 const repeated=structuredClone(snapshot);repeated.seq=2;repeated.serverWallMs+=200;sockets[0].frame(repeated);h.render(33100);assert.equal(panel.hidden,false,'repeated matching snapshots do not reset the page');
 h.elements.get('wave-leaderboard-close').emit('click');assert.equal(panel.hidden,true);assert.equal(chip.hidden,true);
 sockets[0].close();h.reconnect();sockets[1].open();const resumed=structuredClone(repeated);resumed.seq=1;resumed.sessionEpoch='reconnected';sockets[1].frame(resumed);h.render(33200);assert.equal(panel.hidden,true);assert.equal(chip.hidden,true,'dismissal survives reconnect for the same wave');
 const nextCycle=frame('reconnected',2);nextCycle.run.wave=3;nextCycle.run.phaseId='prep_result_2';nextCycle.recentWaves=[...snapshot.recentWaves,{waveId:'wave_complete_2',wave:2,outcome:'victory',stats}];nextCycle.leaderboard={waveId:'wave_complete_2',wave:2,phaseId:'prep_result_2',pages:[{key:'td-damage',title:'Урон башен',entries:[]}]};sockets[1].frame(nextCycle);h.render(33300);assert.equal(panel.hidden,true,'a result with no scores at all does not open');assert.equal(chip.hidden,true,'nor offers an empty chip');
 const scored=structuredClone(nextCycle);scored.seq=3;scored.run.wave=4;scored.run.phaseId='prep_result_3';scored.recentWaves=[...nextCycle.recentWaves,{waveId:'wave_complete_3',wave:3,outcome:'victory',stats}];scored.leaderboard={waveId:'wave_complete_3',wave:3,phaseId:'prep_result_3',pages:[{key:'td-damage',title:'Урон башен',entries:[{playerId:'p_a',playerName:'Ира',value:7}]}]};sockets[1].frame(scored);h.render(33400);assert.equal(panel.hidden,false,'the next cycle opens its own one-page result');assert.equal(h.elements.get('wave-leaderboard-back').hidden,true);assert.equal(h.elements.get('wave-leaderboard-next').textContent,'Готово');
});
test('the squad is open for an observer by default and the one menu opens the reference panel',async()=>{
 const {h,sockets}=setup();await h.flush();sockets[0].open();sockets[0].frame(frame('epoch',1));
 const toggle=h.elements.get('roster-toggle'),squad=h.elements.get('roster-panel');assert.equal(toggle.getAttribute('aria-expanded'),'true','an observer with nothing stored sees the squad open');assert.equal(squad.classList.contains('is-collapsed'),false);
 toggle.emit('click');assert.equal(toggle.getAttribute('aria-expanded'),'false');assert.equal(squad.classList.contains('is-collapsed'),true);
 toggle.emit('click');assert.equal(toggle.getAttribute('aria-expanded'),'true');assert.equal(squad.classList.contains('is-collapsed'),false);
 const menu=h.elements.get('user-menu');menu.open=true;h.elements.get('menu-commands').emit('click');assert.equal(menu.open,false,'picking an item closes the menu');assert.equal(h.elements.get('commands-panel').open,true);assert.equal(h.elements.get('commands-panel').dataset.mobileActive,'true');
});
