import test from 'node:test';import assert from 'node:assert/strict';import {existsSync} from 'node:fs';import {moduleAt} from '../helpers.mjs';
const {eventCue,GameSounds,weaponSound}=await moduleAt('web/game-sounds.ts');
const soundEngineModule=await moduleAt('web/sound-engine.ts');
const {COMBAT_SOUNDS,UI_SOUNDS}=await moduleAt('web/sound-types.ts');
const {createPhaseAlerts}=await moduleAt('web/phase-alerts.ts');
const {WEAPON_COMMAND_NAMES}=await moduleAt('src/shared/contracts.ts');
const base=(patch={})=>({sessionEpoch:'epoch_a',serverWallMs:10000,gameMs:0,paused:false,map:{id:'map_a',width:20,height:20},
 players:[{id:'p1',name:'Hero',combat:{weaponKind:'rifle'},task:null,lifeState:'alive'}],enemies:[],towers:[],forts:[],walls:[],core:{id:'core',mapId:'map_a',cell:{x:10,y:10},hp:10,maxHp:10},events:[],...patch});
const ev=(id,patch={})=>({id,kind:'hit',gameMs:0,wallMs:10000,mapId:'map_a',phaseId:'ph',sourceId:null,targetId:null,position:null,amount:null,text:'',style:null,...patch});
const rig=()=>{const clock={t:0},made=[];const g=new GameSounds(c=>made.push({...c,at:clock.t}),()=>clock.t);return {clock,made,g};};
const names=made=>made.map(c=>c.name);
const task=(progress,id='b1',kind='build')=>({id,kind,targetCell:null,targetId:null,startedGameMs:0,dueGameMs:null,progress});
const withTask=t=>base({players:[{id:'p1',combat:{weaponKind:'rifle'},task:t,lifeState:'alive'}]});

test('every weapon kind has a sound entry',()=>{
 const kinds=Object.keys(WEAPON_COMMAND_NAMES);
 assert.equal(kinds.length,21);
 for(const kind of kinds)assert.ok(weaponSound(kind).name,kind+' has no weapon sound');
});

test('hero weapon mapping: the event text token wins over the published weapon; fists when there is none',()=>{
 const s=base();
 assert.deepEqual(eventCue(s,ev('a',{kind:'shot',sourceId:'p1',text:'sniper'})),{name:'shot-heavy'});
 assert.deepEqual(eventCue(s,ev('b',{kind:'shot',sourceId:'p1',text:'Выстрел'})),{name:'shot-rifle'},'no token: the published rifle');
 assert.deepEqual(eventCue(s,ev('c',{kind:'shot',sourceId:'p1',text:'knife'})),{name:'melee-blade',pitch:1.25,intensity:0.8});
 assert.deepEqual(eventCue(s,ev('d',{kind:'shot',sourceId:'p1',text:'carbine'})),{name:'shot-rifle',pitch:1.1});
 assert.deepEqual(eventCue(s,ev('e',{kind:'shot',sourceId:'p1',text:'heavy-rifle'})),{name:'shot-heavy',pitch:0.85,intensity:1.15});
 const fists=base({players:[{id:'p1',combat:{weaponKind:null},task:null,lifeState:'alive'}]});
 assert.deepEqual(eventCue(fists,ev('f',{kind:'shot',sourceId:'p1',text:''})),{name:'melee-blunt',intensity:0.6});
 assert.equal(eventCue(s,ev('g',{kind:'shot',sourceId:'enemy_x',text:'pistol'})),null,'an enemy shot is silent');
});

test('tower shots by kind; a watchtower sounds like its occupant',()=>{
 const s=base({towers:[{id:'t_frost',kind:'frost'},{id:'t_fire',kind:'fire'},{id:'t_spk',kind:'spikes'},{id:'t_trap',kind:'trap'},{id:'t_gun',kind:'machinegun'},{id:'t_ballista',kind:'ballista'},{id:'t_mortar',kind:'mortar'},{id:'t_watch',kind:'watchtower',occupantId:'p1'},{id:'t_empty',kind:'watchtower'}],
  players:[{id:'p1',combat:{weaponKind:'pistol'},task:null,lifeState:'alive'}]});
 const shot=id=>eventCue(s,ev('x'+id,{kind:'shot',sourceId:id,text:'tower'}));
 assert.equal(shot('t_frost').name,'tower-frost');assert.equal(shot('t_fire').name,'tower-fire');assert.equal(shot('t_spk').name,'tower-spikes');
 assert.equal(shot('t_trap').name,'tower-trap');assert.equal(shot('t_gun').name,'shot-machinegun');
 assert.equal(shot('t_ballista').name,'tower-ballista');assert.equal(shot('t_mortar').name,'tower-mortar');
 assert.deepEqual(shot('t_watch'),{name:'shot-pistol'});
 assert.deepEqual(shot('t_empty'),{name:'shot-rifle'});
});

test('machinegun shots pass the firing entity to the sound engine',()=>{
 const {made,g}=rig();
 const towers=[{id:'t_gun',kind:'machinegun'}];
 g.accept(base({towers}),{meId:null,view:null});
 const towerShot=ev('tower',{kind:'shot',sourceId:'t_gun',text:'tower'});
 const heroShot=ev('hero',{kind:'shot',sourceId:'p1',text:'light-machinegun'});
 g.accept(base({towers,events:[towerShot,heroShot]}),{meId:null,view:null});
 assert.deepEqual(made.map(({name,sourceId})=>({name,sourceId})),[
  {name:'shot-machinegun',sourceId:'t_gun'},{name:'shot-machinegun',sourceId:'p1'},
 ]);
});

test('sentry turret fort shots sound as the sentry',()=>{
 const s=base({forts:[{id:'f_s',kind:'sentry',mapId:'map_a',hp:5}]});
 assert.deepEqual(eventCue(s,ev('a',{kind:'shot',sourceId:'f_s',text:'sentry'})),{name:'shot-sentry'});
});

test('enemy hits on hero, wall, barricade, sentry and core; brute modulation; hero hits on enemies are silent',()=>{
 const s=base({walls:[{id:'w1',mapId:'map_a',cell:{x:1,y:1},hp:5,maxHp:5}],forts:[{id:'f_b',kind:'barricade',mapId:'map_a',hp:5},{id:'f_s',kind:'sentry',mapId:'map_a',hp:5}],
  enemies:[{id:'e_run',kind:'runner'},{id:'e_fight',kind:'fighter'},{id:'e_brute',kind:'brute'},{id:'e_frost',kind:'frost-resistant'},{id:'e_hit',kind:'fighter'}]});
 assert.deepEqual(eventCue(s,ev('a',{kind:'hit',sourceId:'e_fight',targetId:'p1',text:'enemy'})),{name:'enemy-hit-hero',intensity:1,pitch:1});
 assert.deepEqual(eventCue(s,ev('b',{kind:'hit',sourceId:'e_run',targetId:'w1',text:'wall'})),{name:'enemy-hit-wall',intensity:0.75,pitch:1.2});
 assert.deepEqual(eventCue(s,ev('c',{kind:'hit',sourceId:'e_brute',targetId:'f_b',text:'barricade'})),{name:'enemy-hit-barricade',intensity:1.3,pitch:0.75});
 assert.deepEqual(eventCue(s,ev('d',{kind:'hit',sourceId:'e_frost',targetId:'f_s',text:'sentry'})),{name:'enemy-hit-sentry',intensity:1,pitch:0.9});
 assert.deepEqual(eventCue(s,ev('e',{kind:'hit',sourceId:'e_fight',targetId:'core',text:'core'})),{name:'enemy-hit-core',intensity:1,pitch:1});
 assert.deepEqual(eventCue(s,ev('f',{kind:'hit',sourceId:'p1',targetId:'e_hit',text:'Удар'})),null,'a hero hit on an enemy stays silent');
 assert.deepEqual(eventCue(s,ev('g',{kind:'hit',sourceId:'f_b',targetId:'e_hit',text:'Удар'})),null,'a barricade hit on an enemy stays silent');
 assert.deepEqual(eventCue(s,ev('h',{kind:'hit',sourceId:'e_fight',targetId:'e_hit',text:'Удар'})),null,'an enemy hit on an enemy stays silent');
});

test('a fort destroyed by the blow falls back on the event text',()=>{
 const s=base({enemies:[{id:'e_fight',kind:'fighter'}]});
 assert.deepEqual(eventCue(s,ev('a',{kind:'hit',sourceId:'e_fight',targetId:'gone',text:'barricade'})),{name:'enemy-hit-barricade',intensity:1,pitch:1});
 assert.equal(eventCue(s,ev('b',{kind:'hit',sourceId:'e_fight',targetId:'gone',text:'wall'})).name,'enemy-hit-wall');
 assert.equal(eventCue(s,ev('c',{kind:'hit',sourceId:'e_fight',targetId:'gone',text:'core'})).name,'enemy-hit-core');
 assert.equal(eventCue(s,ev('d',{kind:'hit',sourceId:'e_fight',targetId:'gone',text:'enemy'})).name,'enemy-hit-hero');
 assert.equal(eventCue(s,ev('e',{kind:'hit',sourceId:'e_fight',targetId:'gone',text:'sentry'})).name,'enemy-hit-sentry','the source is an enemy');
 assert.equal(eventCue(s,ev('f',{kind:'hit',sourceId:'nobody',targetId:'gone',text:'sentry'})),null,'a sentry text from a non-enemy source is silent');
 assert.equal(eventCue(s,ev('g',{kind:'hit',sourceId:'e_fight',targetId:'gone',text:'Удар'})),null);
});

test('kill, wound, heal, revive, bag and end-of-run events map to their sounds',()=>{
 const s=base();
 assert.deepEqual(eventCue(s,ev('a',{kind:'kill'})),{name:'enemy-kill'});
 assert.deepEqual(eventCue(s,ev('b',{kind:'wound'})),{name:'hero-wound'});
 assert.deepEqual(eventCue(s,ev('c',{kind:'heal',text:'medic-wave'})),{name:'heal',intensity:1.3});
 assert.deepEqual(eventCue(s,ev('d',{kind:'heal',text:'Лечение'})),{name:'heal'});
 assert.deepEqual(eventCue(s,ev('e',{kind:'revive'})),{name:'revive'});
 assert.deepEqual(eventCue(s,ev('f',{kind:'bag-drop'})),{name:'bag-drop'});
 assert.deepEqual(eventCue(s,ev('g',{kind:'bag-pickup'})),{name:'bag-pickup'});
 assert.deepEqual(eventCue(s,ev('h',{kind:'gear-return'})),{name:'gear-return'});
 assert.deepEqual(eventCue(s,ev('i',{kind:'victory'})),{name:'victory'});
 assert.deepEqual(eventCue(s,ev('j',{kind:'defeat'})),{name:'defeat'});
 assert.equal(eventCue(s,ev('k',{kind:'phase'})),null);
});

test('the first snapshot is silent, and replaying a snapshot does not repeat its events',()=>{
 const {made,g}=rig();
 const shot=ev('old',{kind:'shot',sourceId:'p1',text:'pistol',position:{x:2,y:2}});
 g.accept(base({events:[shot]}),{meId:null,view:null});
 assert.deepEqual(made,[],'history is not replayed on connect');
 const next=base({events:[shot,ev('new',{kind:'kill'})]});
 g.accept(next,{meId:null,view:null});g.accept(next,{meId:null,view:null});
 assert.deepEqual(names(made),['enemy-kill'],'the new event plays once');
});

test('stale, wrong-map and paused events are silent; victory plays on any map',()=>{
 const {made,g}=rig();
 g.accept(base(),{meId:null,view:null});
 g.accept(base({serverWallMs:10000,events:[ev('stale',{kind:'kill',wallMs:8400}),ev('future',{kind:'kill',wallMs:10300}),ev('wrong',{kind:'kill',mapId:'map_b'})]}),{meId:null,view:null});
 assert.deepEqual(made,[]);
 g.accept(base({serverWallMs:10100,paused:true,events:[ev('paused',{kind:'kill',wallMs:10100})]}),{meId:null,view:null});
 assert.deepEqual(made,[],'paused plays nothing');
 g.accept(base({serverWallMs:10200,events:[ev('paused',{kind:'kill',wallMs:10100})]}),{meId:null,view:null});
 assert.deepEqual(made,[],'an event seen while paused is not played after the resume');
 g.accept(base({serverWallMs:10300,events:[ev('victory',{kind:'victory',mapId:'map_b',wallMs:10300})]}),{meId:null,view:null});
 assert.deepEqual(names(made),['victory']);
});

test('pan follows the position against the visible area; a point off screen gets distance',()=>{
 const view={x:0,y:0,width:20,height:10};
 const {made,g}=rig();
 g.accept(base(),{meId:null,view});
 g.accept(base({events:[ev('left',{kind:'shot',sourceId:'p1',text:'pistol',position:{x:2,y:5}}),ev('off',{kind:'kill',position:{x:30,y:5}}),ev('win',{kind:'victory',position:{x:2,y:5}})]}),{meId:null,view});
 const [left,off,win]=made;
 assert.ok(left.pan<0,'left of centre pans left');assert.equal(left.distance,0,'inside the view');
 assert.ok(Math.abs(left.pan-(-0.56))<1e-9);
 assert.equal(off.distance,0.5,'10 cells outside a 20-cell view');assert.ok(off.distance>0);assert.equal(off.pan,0.7);
 assert.equal(win.pan,undefined,'victory has no placement');assert.equal(win.distance,undefined);
});

test('hammer cues: first at the first advance, then every 550 ms while progress keeps moving',()=>{
 const {clock,made,g}=rig();
 const at=(t,progress)=>{clock.t=t;g.accept(withTask(task(progress)),{meId:'p1',view:null});};
 g.accept(withTask(task(0)),{meId:'p1',view:null});
 at(0,0.1);at(200,0.2);at(400,0.3);at(600,0.4);
 assert.deepEqual(made.map(c=>c.name),['work-hammer','work-hammer']);
 assert.deepEqual(made.map(c=>c.at),[0,600]);
});

test('hammer stops when progress stalls for more than 1200 ms',()=>{
 const {clock,made,g}=rig();
 g.accept(withTask(task(0.1)),{meId:'p1',view:null});
 // Progress moves only at 0 and 200 ms, then stalls.
 for(let t=0;t<=3000;t+=200){clock.t=t;g.accept(withTask(task(t<200?0.1:0.3)),{meId:'p1',view:null});}
 assert.deepEqual(made.map(c=>c.at),[200,800,1400],'cues while the last increase is within 1200 ms, every 550 ms');
 assert.ok(made.every(c=>c.name==='work-hammer'));
});

test('repair cues use the repair sound', ()=>{
 const {clock,made,g}=rig();
 clock.t=0;g.accept(withTask(task(0,'r1','repair')),{meId:'p1',view:null});
 clock.t=100;g.accept(withTask(task(0.2,'r1','repair')),{meId:'p1',view:null});
 assert.deepEqual(names(made),['work-repair']);
});

test('dismantling starts the ratchet once work advances, even after travel with the same task ID',()=>{
 const {clock,made,g}=rig();
 const at=(t,kind,progress)=>{
  clock.t=t;
  g.accept(withTask(kind?task(progress,'d1',kind):null),{meId:'p1',view:null});
 };
 at(0,'move',0);
 at(500,'move',0.9);
 assert.deepEqual(made,[]);
 at(650,'dismantle',0.05);
 at(1050,'dismantle',0.15);
 at(1350,'dismantle',0.2);
 at(1400,null);
 at(2300,null);
 assert.deepEqual(made,[{name:'work-repair',at:650},{name:'work-repair',at:1350}]);
});

test('a completed build plays build-complete; a task that ends early does not',()=>{
 const done=rig();
 done.clock.t=0;done.g.accept(withTask(task(0.5)),{meId:'p1',view:null});
 done.clock.t=100;done.g.accept(withTask(task(0.9)),{meId:'p1',view:null});
 done.clock.t=200;done.g.accept(base(),{meId:'p1',view:null});
 assert.equal(names(done.made).filter(n=>n==='build-complete').length,1);

 const early=rig();
 early.clock.t=0;early.g.accept(withTask(task(0.3)),{meId:'p1',view:null});
 early.clock.t=100;early.g.accept(base(),{meId:'p1',view:null});
 assert.equal(names(early.made).includes('build-complete'),false);
});

test('completion by due time: a task gone at or after its due time completes even if last seen at 0.6',()=>{
 const {made,g}=rig();
 const timed=(progress,gameMs)=>base({gameMs,players:[{id:'p1',combat:{weaponKind:'rifle'},task:{...task(progress),dueGameMs:1000},lifeState:'alive'}]});
 g.accept(timed(0.2,0),{meId:'p1',view:null});
 g.accept(timed(0.6,500),{meId:'p1',view:null});
 g.accept(base({gameMs:1000}),{meId:'p1',view:null});
 assert.equal(names(made).filter(n=>n==='build-complete').length,1);
});

test('no completion when a task disappears well before its due time',()=>{
 const {made,g}=rig();
 const timed=(progress,gameMs)=>base({gameMs,players:[{id:'p1',combat:{weaponKind:'rifle'},task:{...task(progress),dueGameMs:1000},lifeState:'alive'}]});
 g.accept(timed(0.6,0),{meId:'p1',view:null});
 g.accept(timed(0.6,300),{meId:'p1',view:null});
 g.accept(base({gameMs:300}),{meId:'p1',view:null});
 assert.equal(names(made).includes('build-complete'),false,'a cancelled build is silent');
});

test('command results: purchases, sales, equips and failures',()=>{
 const {made,g}=rig();
 g.commandResult('buy',true);g.commandResult('sell',true);g.commandResult('equip',true);
 g.commandResult('move',true);g.commandResult(null,true);
 g.commandResult('buy',false);g.commandResult(null,false);
 assert.deepEqual(names(made),['purchase','sell','equip','command-fail','command-fail']);
});

test('recorded cues preload the packaged MP3s and share the existing sound graph',async t=>{
 const requested=[],started=[];
 const node=()=>({connect(){},disconnect(){}});
 const param=()=>({value:0,setValueAtTime(){},setTargetAtTime(){},linearRampToValueAtTime(){},exponentialRampToValueAtTime(){}});
 class AudioContext{
  state='running';currentTime=0;sampleRate=1;destination=node();
  createBuffer(){return {getChannelData:()=>new Float32Array(1)};}
  createGain(){return {...node(),gain:param()};}
  createDynamicsCompressor(){return {...node(),threshold:param(),knee:param(),ratio:param(),attack:param(),release:param()};}
  createBufferSource(){
   return {...node(),playbackRate:param(),start(){if(!this.loop)started.push(this);},stop(){}};
  }
  createOscillator(){return {...node(),frequency:param(),start(){started.push(this);},stop(){}};}
  createBiquadFilter(){return {...node(),frequency:param(),Q:param()};}
  async decodeAudioData(data){return new TextDecoder().decode(data);}
 }
 const originalWindow=globalThis.window;
 globalThis.window={AudioContext};
 t.after(()=>{if(originalWindow===undefined)delete globalThis.window;else globalThis.window=originalWindow;});
 let online=false;
 t.mock.method(globalThis,'fetch',async url=>{
  if(!online)throw new Error('offline');
  requested.push(url);
  return {ok:true,arrayBuffer:async()=>new TextEncoder().encode(url).buffer};
 });
 const offline=soundEngineModule.createSoundEngine();
 offline.unlock();
 await new Promise(setImmediate);
 offline.play({name:'victory'});
 assert.ok(started.length>0&&started.every(source=>source.frequency),'the synthesizer stands in for a recording that did not load');
 started.length=0;online=true;

 const engine=soundEngineModule.createSoundEngine();
 engine.unlock();
 engine.play({name:'tower-ballista'});
 assert.equal(started.length,0,'an undecoded sample is not synthesized or replayed later');
 await new Promise(setImmediate);
 engine.unlock();
 assert.equal(new Set(requested).size,requested.length,'samples are fetched once per context');
 for(const url of requested)assert.ok(existsSync('public'+url.split('?')[0]),url+' is packaged');
 const aliases=['shot-sentry','shot-plain','enemy-hit-hero'];
 for(const name of [...COMBAT_SOUNDS,...UI_SOUNDS])assert.equal(requested.includes(`/sounds/${name}.mp3?v=3`),!aliases.includes(name),name);

 engine.play({name:'tower-ballista',pitch:1.25});
 engine.play({name:'shot-sentry'});
 assert.deepEqual(started.map(source=>source.buffer),['/sounds/tower-ballista.mp3?v=3','/sounds/shot-pistol.mp3?v=3']);
 assert.ok(started[0].playbackRate.value>1.1,'events still adjust playback pitch');
 engine.setSettings({muted:true});
 engine.play({name:'tower-mortar'});
 assert.equal(started.length,2);
 engine.setSettings({muted:false});
 engine.play({name:'tower-spikes'});
 engine.play({name:'victory'});
 assert.deepEqual(started.slice(2).map(source=>source.buffer),['/sounds/tower-spikes.mp3?v=3','/sounds/victory.mp3?v=3']);

 const beforeBursts=started.length;
 const machinegun={name:'shot-machinegun',sourceId:'t_gun'};
 engine.play(machinegun);
 engine.play(machinegun);
 engine.play({...machinegun,sourceId:'p1'});
 assert.deepEqual(started.slice(beforeBursts).map(source=>source.buffer),[
  '/sounds/shot-machinegun.mp3?v=3','/sounds/shot-machinegun.mp3?v=3',
 ],'a weapon cannot layer its playing burst, but other weapons can fire');
 started[beforeBursts].onended();
 engine.play(machinegun);
 assert.equal(started.length,beforeBursts+3,'the weapon can fire again after the recording ends');
});

test('phase alerts play the packaged recording of the phase at the alert volume',async t=>{
 const started=[],listeners={},gains=[];
 class AudioContext{
  state='running';currentTime=0;destination={};
  createGain(){const gain={value:1,setTargetAtTime(){}};gains.push(gain);return {gain,connect(){},disconnect(){}};}
  createBufferSource(){return {connect(){},disconnect(){},start(){started.push(this.buffer);}};}
  async decodeAudioData(data){return new TextDecoder().decode(data);}
 }
 const original={window:globalThis.window,document:globalThis.document};
 globalThis.window={AudioContext};globalThis.document={addEventListener(type,listener){listeners[type]=listener;}};
 t.after(()=>{for(const key of ['window','document'])if(original[key]===undefined)delete globalThis[key];else globalThis[key]=original[key];});
 t.mock.method(globalThis,'fetch',async url=>({ok:existsSync('public'+url.split('?')[0]),arrayBuffer:async()=>new TextEncoder().encode(url).buffer}));
 const alerts=createPhaseAlerts(()=>0.5);
 listeners.click();
 await new Promise(setImmediate);
 const phases=['preparation','td-build','td-assault','hero-defense'];
 const at=(phase,phaseId)=>alerts.update({sessionEpoch:'epoch_a',enemies:[{}],run:{phase,phaseId}});
 at('preparation','first');
 phases.forEach((phase,index)=>at(phase,'p'+index));
 assert.deepEqual(started,phases.map(phase=>`/sounds/phase-${phase}.mp3?v=3`),'every phase has a packaged recording; the first frame is silent');
 assert.equal(gains[0].value,0.5);
});

test('sound settings: alerts default to 1, the legacy phase-sound off choice maps to 0, stored values win and clamp',()=>{
 const {loadSettings}=soundEngineModule;
 const store=(entries)=>({getItem:key=>entries[key]??null,setItem(){}});
 assert.equal(loadSettings(store({})).alerts,1,'nothing stored');
 assert.equal(loadSettings(store({'friends-defense.phase-sound':'off'})).alerts,0,'legacy off');
 assert.equal(loadSettings(store({'friends-defense.phase-sound':'on'})).alerts,1,'legacy on');
 assert.equal(loadSettings(store({'friends-defense.phase-sound':'off','friends-defense.sound-settings':JSON.stringify({alerts:0.4})})).alerts,0.4,'stored alerts win over legacy off');
 assert.equal(loadSettings(store({'friends-defense.sound-settings':JSON.stringify({alerts:5})})).alerts,1,'clamped high');
 assert.equal(loadSettings(store({'friends-defense.sound-settings':JSON.stringify({alerts:-1})})).alerts,0,'clamped low');
 assert.equal(loadSettings(store({'friends-defense.sound-settings':JSON.stringify({alerts:'loud'})})).alerts,1,'non-number falls back');
 assert.equal(loadSettings(store({'friends-defense.sound-settings':'{broken'})).master,0.6,'broken JSON falls back to defaults');
});

const hero=(id,patch={})=>({id,name:id,combat:{weaponKind:'rifle'},task:null,lifeState:'alive',...patch});
const withoutAt=({at,...cue})=>cue;
const viewWide={x:0,y:0,width:20,height:10};

test('another hero\'s advancing build sounds as a hammer at 0.6, placed where the hero stands',()=>{
 const {clock,made,g}=rig();
 const at=(t,progress,position)=>{clock.t=t;g.accept(base({players:[hero('p2',{position,task:task(progress)})]}),{meId:'p1',view:viewWide});};
 at(0,0,{x:18,y:5});
 at(0,0.1,{x:18,y:5});
 assert.equal(made.length,1);
 assert.equal(made[0].name,'work-hammer');assert.equal(made[0].intensity,0.6);
 assert.ok(made[0].pan>0,'a hero right of the view centre pans right');assert.equal(made[0].distance,0,'inside the view');
 const {clock:c2,made:m2,g:g2}=rig();
 const far=(t,progress)=>{c2.t=t;g2.accept(base({players:[hero('p2',{position:{x:30,y:5},task:task(progress)})]}),{meId:'p1',view:viewWide});};
 g2.accept(base({players:[hero('p2',{position:{x:30,y:5},task:task(0)})]}),{meId:'p1',view:viewWide});
 far(0,0.1);
 assert.equal(m2.length,1);assert.equal(m2[0].distance,0.5,'10 cells outside a 20-cell view');assert.equal(m2[0].pan,0.7);
});

test('two other heroes working at once each keep their own cadence',()=>{
 const {clock,made,g}=rig();
 const both=(t,p2,p3)=>{clock.t=t;g.accept(base({players:[hero('p2',{task:task(p2,'b2')}),hero('p3',{task:task(p3,'b3')})]}),{meId:'p1',view:null});};
 both(0,0,0);
 both(0,0.1,0.1);
 assert.deepEqual(made.map(c=>c.at),[0,0],'both emit on the first advancing accept');
 both(100,0.2,0.2);
 assert.equal(made.length,2,'inside the 550 ms gap neither emits again');
 both(600,0.3,0.3);
 assert.deepEqual(made.map(c=>c.at),[0,0,600,600]);
 assert.ok(made.every(c=>c.name==='work-hammer'&&c.intensity===0.6));
});

test('another hero\'s completion plays build-complete at 0.5, placed',()=>{
 const {clock,made,g}=rig();
 const pos={x:2,y:5};
 clock.t=0;g.accept(base({players:[hero('p2',{position:pos,task:task(0.5)})]}),{meId:'p1',view:viewWide});
 clock.t=100;g.accept(base({players:[hero('p2',{position:pos,task:task(0.9)})]}),{meId:'p1',view:viewWide});
 clock.t=200;g.accept(base({players:[hero('p2',{position:pos})]}),{meId:'p1',view:viewWide});
 const done=made.filter(c=>c.name==='build-complete');
 assert.equal(done.length,1);
 assert.equal(done[0].intensity,0.5);
 assert.ok(done[0].pan<0,'a hero left of the view centre pans left');assert.equal(done[0].distance,0);
});

test('the local hero\'s cues carry no pan, distance or intensity',()=>{
 const {clock,made,g}=rig();
 const me=(t,progress)=>{clock.t=t;g.accept(base({players:[hero('p1',{position:{x:30,y:5},task:progress===null?null:task(progress)})]}),{meId:'p1',view:viewWide});};
 me(0,0);
 me(0,0.1);
 me(100,0.9);
 me(200,null);
 assert.deepEqual(made.map(withoutAt),[{name:'work-hammer'},{name:'build-complete'}]);
 assert.ok(made.every(c=>c.pan===undefined&&c.distance===undefined&&c.intensity===undefined));
});

test('a hero who leaves the snapshot is forgotten: no completion cue for them',()=>{
 const {clock,made,g}=rig();
 clock.t=0;g.accept(base({players:[hero('p2',{position:{x:2,y:5},task:task(0.5)})]}),{meId:'p1',view:viewWide});
 clock.t=100;g.accept(base({players:[hero('p2',{position:{x:2,y:5},task:task(0.9)})]}),{meId:'p1',view:viewWide});
 clock.t=200;g.accept(base({players:[]}),{meId:'p1',view:viewWide});
 clock.t=300;g.accept(base({players:[hero('p2',{position:{x:2,y:5}})]}),{meId:'p1',view:viewWide});
 assert.equal(names(made).filter(n=>n==='build-complete').length,0);
});

test('a mortar echo is silent when it is queued and plays the mortar sound, deeper and placed, when a snapshot reaches its impact',()=>{
 const view={x:0,y:0,width:20,height:10};
 const {made,g}=rig();
 const towers=[{id:'t_mortar',kind:'mortar'}];
 g.accept(base({towers}),{meId:null,view});
 const echo=ev('echo',{kind:'shot',sourceId:'t_mortar',targetId:null,position:{x:4,y:5},text:'Мортира: второй взрыв через секунду.',gameMs:1000,shot:{style:'mortar',impactGameMs:2000,aims:[],blast:{at:{x:4,y:5},radiusCells:2.75}}});
 g.accept(base({towers,gameMs:1000,events:[echo]}),{meId:null,view});
 assert.deepEqual(made,[],'nothing plays while the echo waits');
 g.accept(base({towers,gameMs:1950,serverWallMs:10950,events:[echo]}),{meId:null,view});
 assert.deepEqual(made,[],'not before the impact');
 g.accept(base({towers,gameMs:2000,serverWallMs:11000,paused:true,events:[echo]}),{meId:null,view});
 assert.deepEqual(made,[],'a paused world waits');
 g.accept(base({towers,gameMs:2000,serverWallMs:11000,events:[echo]}),{meId:null,view});
 assert.equal(made.length,1,'one cue at the impact');
 const [cue]=made;assert.equal(cue.name,'tower-mortar');assert.ok(cue.intensity>1&&cue.pitch<1,'deeper and louder than a shell');assert.ok(cue.pan<0,'placed at the blast point');
 g.accept(base({towers,gameMs:2050,serverWallMs:11050,events:[echo]}),{meId:null,view});
 assert.equal(made.length,1,'it plays once');
 // A new map drops an echo that has not landed.
 const {made:made2,g:g2}=rig();g2.accept(base({towers}),{meId:null,view:null});g2.accept(base({towers,gameMs:1000,events:[echo]}),{meId:null,view:null});
 g2.accept(base({towers,gameMs:2000,map:{id:'map_b',width:20,height:20}}),{meId:null,view:null});
 assert.deepEqual(made2,[]);
});
