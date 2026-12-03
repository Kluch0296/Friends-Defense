// run23 stage B: observer screen states — connection pill data-state, map overlay note, phase steps, KPI strip, outcome card, fixed header boxes.
import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import {build} from 'esbuild';import {webHarness,mockSockets} from '../acceptance/web-harness.mjs';import {spectatorFixtures} from '../spectator-fixture.mjs';
const source=(await build({entryPoints:['web/main.ts'],bundle:true,platform:'browser',format:'iife',write:false})).outputFiles[0].text,html=readFileSync('public/index.html','utf8'),css=readFileSync('web/styles.css','utf8');
const {manifest,home,td}=await spectatorFixtures();
const frameOf=(base,seq,mutate)=>{const s=structuredClone(base);s.seq=seq;s.serverWallMs=base.serverWallMs+(seq-base.seq)*200;mutate?.(s);return s;};
function setup(options={}){const {Socket,sockets}=mockSockets();const fetch=url=>url==='/api/snapshot'?new Promise(()=>{}):Promise.resolve({ok:true,json:async()=>manifest});const h=webHarness(source,{fetch,WebSocket:Socket,manifest,html,...options});return {h,sockets};}
async function live(options={}){const r=setup(options);for(let i=0;i<4;i++)await r.h.flush();r.sockets[0].open();return r;}
const el=(h,id)=>h.elements.get(id);
const state=h=>el(h,'connection').dataset.state;
const transferred=(s,killed=0)=>{s.map.kind='outpost';s.run.phase='hero-defense';s.run.phaseId='phase_hd';s.run.phaseRemainingGameMs=null;s.run.tdOutcome={transitionId:'tdhand_fixture',sourceMapId:'td_fixture',destinationMapId:s.map.id,killed,leaked:19,adminResolved:0,total:19+killed,transferred:19,empty:false,pendingHDResolution:true};};

test('run23: the connection pill data-state is connecting, offline, live, then stale only after 5 s without data',async()=>{
 const {h,sockets}=setup();for(let i=0;i<4;i++)await h.flush();
 h.render(100);assert.equal(state(h),'connecting');assert.equal(el(h,'map-state').hidden,true);
 h.render(3500);assert.equal(state(h),'offline');assert.match(el(h,'connection').textContent,/Нет связи с сервером/);assert.equal(el(h,'retry-connection').hidden,false);
 sockets[0].open();sockets[0].frame(frameOf(home,11,s=>{s.paused=false;s.pauseReasons=[];}));
 const canvas=el(h,'map'),mapState=el(h,'map-state');
 for(const t of [3600,5000,8400]){h.render(t);assert.equal(state(h),'live','live at '+t);assert.equal(mapState.hidden,true,'no overlay note at '+t);assert.equal(canvas.classList.contains('is-stale'),false,'not desaturated at '+t);assert.equal(el(h,'retry-connection').hidden,true);}
 h.render(8500);assert.equal(state(h),'stale','5 s after the last frame');assert.equal(mapState.hidden,false);assert.match(mapState.textContent,/^Нет данных 5 с$/);assert.equal(canvas.classList.contains('is-stale'),true);
 assert.equal(el(h,'inspection-stale').classList.contains('is-notice'),true);assert.match(el(h,'connection').textContent,/Связь восстанавливается/);assert.equal(el(h,'retry-connection').hidden,false);
 sockets[0].frame(frameOf(home,12,s=>{s.paused=false;s.pauseReasons=[];}));h.render(8600);
 assert.equal(state(h),'live');assert.equal(mapState.hidden,true);assert.equal(canvas.classList.contains('is-stale'),false);assert.equal(el(h,'inspection-stale').classList.contains('is-notice'),false);
});
test('run23 review F2: with the socket down but fresh /api/snapshot frames the map note is not «Нет данных»; the 5 s rule is unchanged',async()=>{
 const {Socket}=mockSockets();let seq=10,serving=true;const fetch=url=>url==='/api/snapshot'?(serving?Promise.resolve({ok:true,json:async()=>frameOf(home,++seq,s=>{s.paused=false;s.pauseReasons=[];})}):new Promise(()=>{})):Promise.resolve({ok:true,json:async()=>manifest});
 const h=webHarness(source,{fetch,WebSocket:Socket,manifest,html});for(let i=0;i<4;i++)await h.flush();const mapState=el(h,'map-state');
 h.render(100);assert.notEqual(state(h),'stale');
 for(const t of [1000,2000,3000,4000]){h.interval(t);for(let i=0;i<4;i++)await h.flush();h.render(t+50);assert.notEqual(state(h),'stale','no notice before 5 s at '+t);assert.equal(el(h,'retry-connection').hidden,true,'no retry before 5 s at '+t);}
 for(const t of [5200,6000,7000]){h.interval(t);for(let i=0;i<4;i++)await h.flush();h.render(t+50);assert.equal(state(h),'stale','socket down for 5 s at '+t);assert.equal(mapState.hidden,false);assert.doesNotMatch(mapState.textContent,/^Нет данных/,'fresh HTTP data at '+t);assert.equal(mapState.textContent,'Нет живой связи · обновление раз в секунду');assert.equal(el(h,'connection').title,el(h,'connection').textContent,'review F3: the pill keeps its full text in title');assert.equal(el(h,'retry-connection').hidden,false);}
 serving=false;h.interval(8000);await h.flush();h.render(12050);assert.match(mapState.textContent,/^Нет данных 5 с$/,'5 s without any data');
});
test('run23: a healthy pause is a calm state: paused pill and a map note with the reasons, no desaturation',async()=>{
 const {h,sockets}=await live();sockets[0].frame(frameOf(home,11,s=>{s.paused=true;s.pauseReasons=['admin'];}));
 for(const t of [0,400,900]){h.render(t);assert.equal(state(h),'paused');assert.equal(el(h,'map-state').hidden,false);assert.equal(el(h,'map-state').textContent,'Мир на паузе · пауза администратора');assert.equal(el(h,'map').classList.contains('is-stale'),false);assert.equal(el(h,'inspection-stale').classList.contains('is-notice'),false);}
 assert.equal(el(h,'connection').textContent,'Связь установлена · мир на паузе');
});
test('run23: the cycle steps follow the run phase and mark the current step; the phase line carries its full text in title',async()=>{
 const {h,sockets}=await live();const steps=el(h,'phase-steps');let seq=10;
 for(const [base,phase] of [[home,'preparation'],[td,'td-build'],[td,'td-assault'],[home,'hero-defense']]){sockets[0].frame(frameOf(base,++seq,s=>{s.run.phase=phase;}));h.render(0);
  assert.equal(steps.dataset.phase,phase);const phaseLine=el(h,'phase');assert.equal(phaseLine.title,phaseLine.textContent);assert.notEqual(phaseLine.textContent,'');}
 assert.match(html,/<ol id="phase-steps" class="steps" aria-label="Цикл волны">/);
 for(const step of ['preparation','td-build','td-assault','hero-defense'])assert.match(html,new RegExp('<li data-step="'+step+'">'),'step '+step+' in markup');
});
test('run23: header boxes never toggle visibility between frames and the KPI strip shows wall and core as bars',async()=>{
 const {h,sockets}=await live();const header=['phase','kpis','connection','world-status','kpi-wave','kpi-wall','kpi-core','kpi-people','kpi-speed'];
 const frames=[frameOf(home,11),frameOf(home,12,s=>{s.paused=true;s.pauseReasons=['admin','no-active-players'];}),frameOf(home,13,transferred),frameOf(home,14,s=>{s.run.wave=3;s.recentWaves=[{waveId:'w2',wave:2,outcome:'victory',stats:structuredClone(home.stats)}];}),frameOf(td,15,s=>{s.run.phase='td-assault';})];
 for(const [i,f] of frames.entries()){sockets[0].frame(f);h.render(i*100);for(const id of header)assert.equal(el(h,id).hidden,false,id+' stays visible on frame '+i);}
 // run25: the wall KPI counts intact segments (hp at max) of the wall column; clicking it selects the most damaged segment.
 const n=home.walls.length;sockets[0].frame(frameOf(home,20,s=>{s.walls.forEach((w,i)=>{w.maxHp=400;w.hp=i<n-6?100:400;});s.walls[4].hp=0;s.core.hp=500;s.core.maxHp=500;s.speed=2;}));h.render(0);
 assert.equal(el(h,'kpi-wall-value').textContent,'6/'+n);assert.equal(el(h,'kpi-wall-bar').style.width,Math.round(6/n*100)+'%');assert.equal(el(h,'kpi-wall-bar').className,'bad');
 assert.equal(el(h,'kpi-core-value').textContent,'500/500');assert.equal(el(h,'kpi-core-bar').style.width,'100%');assert.equal(el(h,'kpi-core-bar').className,'');assert.equal(el(h,'kpi-speed').textContent,'×2');
 assert.match(el(h,'world-status').textContent,new RegExp('Стены: целы 6 из '+n+' · Ядро 500/500'),'the full status line stays available to screen readers');
 el(h,'kpi-wall').emit('click');assert.match(el(h,'inspector').textContent,/Стена Н5 · разрушена/,'the wall KPI selects the most damaged segment');
 el(h,'kpi-core').emit('click');assert.match(el(h,'inspector').textContent,/Ядро/,'the core KPI selects the core');
 const row=el(h,'roster').children[0],status=row.children[1];assert.equal(status.title,status.textContent,'one-line roster status keeps its full text in title');assert.ok(['active','manual-passive','auto-passive','wounded','hospitalized'].includes(row.dataset.life));
});
test('the wave number toggles the phase details while snapshots keep them up to date',async()=>{
 const {h,sockets}=await live();
 const toggle=el(h,'phase-toggle'),details=el(h,'phase-details'),wave=el(h,'kpi-wave');
 assert.match(html,/<button[^>]+id="phase-toggle"[^>]+aria-expanded="true"[^>]+aria-controls="phase-details"[^>]+aria-describedby="phase map-state"/);
 assert.equal(details.hidden,false);
 toggle.emit('click');
 assert.equal(details.hidden,true);
 assert.equal(toggle.getAttribute('aria-expanded'),'false');
 assert.equal(h.document.body.classList.contains('sheet-open'),false);
 sockets[0].frame(frameOf(home,11,s=>{s.run.wave=14;s.paused=true;s.pauseReasons=['no-active-players'];}));
 h.render(0);
 assert.equal(wave.textContent,'14');
 assert.equal(details.hidden,true,'a new snapshot does not reopen the panel');
 toggle.emit('click');
 assert.equal(details.hidden,false);
 assert.equal(toggle.getAttribute('aria-expanded'),'true');
 assert.equal(el(h,'map-state').textContent,'Мир на паузе · нет активных игроков');
});
test('the wave ring tracks both preparation countdowns while collapsed and freezes on pause',async()=>{
 const {h,sockets}=await live();
 const toggle=el(h,'phase-toggle'),plate=el(h,'phase-plate'),details=el(h,'phase-details');
 const progress=new Map();
 toggle.style.setProperty=(name,value)=>progress.set(name,value);
 let seq=10;
 function check(base,phase,elapsed,remaining,expected,paused=false){
  sockets[0].frame(frameOf(base,++seq,s=>{
   Object.assign(s.run,{phase,phaseElapsedGameMs:elapsed,phaseRemainingGameMs:remaining});
   s.paused=paused;s.pauseReasons=paused?['admin']:[];
  }));
  h.render(0);
  assert.equal(progress.get('--phase-ring-progress'),expected);
  assert.equal(plate.dataset.paused,String(paused));
 }
 check(home,'preparation',0,360000,'0%');
 check(home,'preparation',90000,270000,'25%');
 toggle.emit('click');
 assert.equal(details.hidden,true);
 check(home,'preparation',180000,180000,'50%');
 check(home,'preparation',180000,180000,'50%',true);
 h.render(1000);
 assert.equal(progress.get('--phase-ring-progress'),'50%');
 check(home,'preparation',270000,90000,'75%');
 check(td,'td-build',0,120000,'0%');
 check(td,'td-build',90000,30000,'75%');
 check(td,'td-build',120000,0,'100%');
 check(td,'td-assault',0,null,'100%');
 toggle.emit('click');
 assert.equal(details.hidden,false);
});
test('run23: the outcome card shows the TD transfer and wave outcome, hides on close and returns for a new outcome',async()=>{
 const {h,sockets}=await live();const card=el(h,'outcome'),text=el(h,'outcome-text');
 sockets[0].frame(frameOf(home,11));h.render(0);assert.equal(card.hidden,true,'no outcome, no card');
 sockets[0].frame(frameOf(home,12,transferred));h.render(0);assert.equal(card.hidden,false);assert.match(text.textContent,/^TD: уничтожено 0, прорвалось 19, решено администратором 0; передано к заставе 19; ожидается исход боя$/);
 el(h,'outcome-close').emit('click');assert.equal(card.hidden,true);sockets[0].frame(frameOf(home,13,transferred));h.render(0);assert.equal(card.hidden,true,'a dismissed outcome stays hidden while it does not change');
 sockets[0].frame(frameOf(home,14,s=>transferred(s,3)));h.render(0);assert.equal(card.hidden,false,'a changed outcome is shown again');assert.match(text.textContent,/^TD: уничтожено 3,/);
 sockets[0].frame(frameOf(home,15,s=>{s.run.wave=3;s.recentWaves=[{waveId:'w2',wave:2,outcome:'victory',stats:structuredClone(home.stats)}];}));h.render(0);assert.equal(card.hidden,false);assert.match(text.textContent,/^Итог волны 2: победа\. Застава удержана/);
});
test('run23: the empty inspector is a compact card; selecting fills it and the reference tab opens its list',async()=>{
 const {h,sockets}=await live();sockets[0].frame(frameOf(home,11));h.render(0);const panel=el(h,'inspection-panel');
 assert.match(html,/<section id="inspection-panel" class="is-empty"/,'the page starts with the compact empty card');el(h,'roster').children[0].emit('click');assert.equal(panel.classList.contains('is-empty'),false);
 el(h,'close-inspector').emit('click');assert.equal(panel.classList.contains('is-empty'),true);
 const tabs=el(h,'mobile-tabs').children;tabs.find(b=>b.dataset.mobilePanel==='commands').emit('click');assert.equal(el(h,'commands-panel').dataset.mobileActive,'true');assert.equal(el(h,'commands-panel').open,true);assert.equal(el(h,'roster-panel').dataset.mobileActive,'false');
});
test('run23: page markup — help link in the header, panels under tabs on every width, phone breakpoint string unchanged',()=>{
 assert.match(html,/<a id="help-link" href="\/help" target="_blank" rel="noopener">/);
 assert.match(css,/\.panels>\[data-mobile-active=false\]\{display:none\}/,'tabs switch panels on every width');
 assert.match(css,/@media\(max-width:699px\)\{/);assert.match(readFileSync('web/main.ts','utf8'),/matchMedia\?\.\('\(max-width: 699px\)'\)/);
 for(const id of ['map-state','outcome','outcome-text','outcome-close','kpi-wall-bar','kpi-core-bar','layers-menu'])assert.match(html,new RegExp('id="'+id+'"'),id);
 assert.doesNotMatch(html,/style=/,'no inline style attributes (CSP style-src self)');assert.doesNotMatch(html,/<script>/,'no inline scripts');
});
test('run23: the art status is visible while loading and hidden once the drawings are ready',async()=>{
 const {h,sockets}=await live();sockets[0].frame(frameOf(home,11));h.render(0);for(let i=0;i<4;i++)await h.flush();
 assert.equal(el(h,'art-status').classList.contains('is-ready'),true);assert.match(el(h,'art-status').textContent,/Рисунки загружены/);
});
test('run23 polish: the phase line keeps its exact text but splits the map name and the game-time words into spans for the phone',async()=>{
 const {h,sockets}=await live();sockets[0].frame(frameOf(td,11,s=>{s.run.phase='td-build';s.run.phaseRemainingGameMs=60000;}));h.render(0);const phase=el(h,'phase');
 assert.equal(phase.textContent,'Поле обороны · Строительство TD · до атаки 01:00 игрового времени');assert.equal(phase.title,phase.textContent);
 assert.deepEqual(phase.children.map(c=>[c.className,c.textContent]),[['map-name','Поле обороны'],['sep lead',' · '],['ph-name','Строительство TD'],['sep lead',' · '],['','до атаки 01:00'],['game-time',' игрового времени']]);
 assert.match(css,/#phase \.map-name,#phase \.game-time\{display:none\}/,'the phone hides only the map name and the game-time words');
 sockets[0].frame(frameOf(home,12));h.render(0);assert.equal(phase.textContent,'Лесной лагерь · Подготовка');assert.equal(phase.children.length,3);
});
test('run23 polish: synthetic participants get a CSS «бот» badge instead of a name suffix; the status may take two lines',async()=>{
 const {h,sockets}=await live();sockets[0].frame(frameOf(home,11,s=>{s.players[0].synthetic=true;s.players[1].synthetic=false;}));h.render(0);
 const [bot,person]=el(h,'roster').children;assert.equal(bot.dataset.bot,'true');assert.equal(person.dataset.bot,'false');
 assert.equal(bot.children[0].textContent,home.players[0].name,'the name has no « · синтетический» suffix');assert.match(css,/#roster button\[data-bot=true\]>span::after\{content:"бот"/);
 assert.match(css,/#roster small\{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;/);
 const plate=html.slice(html.indexOf('<div class="hud-top">'),html.indexOf('<div class="cam"')),cam=html.slice(html.indexOf('<div class="cam"'),html.indexOf('<div id="quick-bar"'));assert.match(plate,/id="map-state"/,'the map state sits in the phase plate over the map');for(const id of ['zoom-in','layers-menu'])assert.match(cam,new RegExp('id="'+id+'"'),id+' sits in the camera column over the map');
});
test('run23 review F7: the header steps, the phase line and /help use one set of phase names (the bot\'s)',async()=>{
 const {moduleAt}=await import('../helpers.mjs');const {PHASE_TITLES,PHASE_STEP_NAMES}=await moduleAt('src/shared/phase-names.ts');const {buildHelpReference}=await moduleAt('src/application/help-reference.ts');const {loadGameConfig}=await moduleAt('src/domain/config.ts');
 for(const [id,title] of Object.entries(PHASE_TITLES)){assert.equal(title.split(' ')[0],PHASE_STEP_NAMES[id],'the step is the first word of the title: '+id);assert.match(html,new RegExp('<li data-step="'+id+'"><span class="pip"></span><span class="step-name">'+PHASE_STEP_NAMES[id]+'</span></li>'),'header step '+id);}
 const reference=buildHelpReference(loadGameConfig(JSON.parse(readFileSync('config/game.json','utf8'))));assert.deepEqual(Object.fromEntries(reference.phases.map(p=>[p.id,p.title])),PHASE_TITLES);for(const p of reference.phases)assert.equal(p.letter,p.title.charAt(0),'letter '+p.id);
 const {h,sockets}=await live();let seq=10;for(const [base,phase] of [[home,'preparation'],[td,'td-build'],[td,'td-assault'],[home,'hero-defense']]){sockets[0].frame(frameOf(base,++seq,s=>{s.run.phase=phase;}));h.render(0);assert.ok(el(h,'phase').textContent.includes(' · '+PHASE_TITLES[phase]),'phase line '+phase+': '+el(h,'phase').textContent);}
});
test('run23 review F8: on the phone a backdrop under the open sheet takes the taps and closes the sheet; the desktop has none',async()=>{
 const phone=await live();phone.h.resize(375,812);phone.sockets[0].frame(frameOf(home,11));phone.h.render(0);const backdrop=el(phone.h,'sheet-backdrop'),panel=el(phone.h,'inspection-panel'),row=el(phone.h,'roster').children[0];
 assert.match(html,/<div id="sheet-backdrop" class="sheet-backdrop" hidden><\/div>/);assert.equal(backdrop.hidden,true);
 row.focus();row.emit('click');assert.equal(panel.classList.contains('mobile-open'),true);assert.equal(backdrop.hidden,false,'the open sheet has its backdrop');
 backdrop.emit('click');assert.equal(panel.classList.contains('mobile-open'),false);assert.equal(panel.classList.contains('is-empty'),true,'a tap on the backdrop clears the selection');assert.equal(backdrop.hidden,true);assert.equal(phone.h.document.activeElement,row,'focus returns to the trigger');
 assert.doesNotMatch(css,/100vmax/,'the sheet no longer fakes the dimming with a huge shadow');
 const desk=await live();desk.sockets[0].frame(frameOf(home,11));desk.h.render(0);el(desk.h,'roster').children[0].emit('click');assert.equal(el(desk.h,'sheet-backdrop').hidden,true,'no backdrop on the desktop');
});
