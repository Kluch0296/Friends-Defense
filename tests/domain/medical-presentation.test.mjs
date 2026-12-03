import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {build} from 'esbuild';
import {fixture,moduleAt,commitWorld} from '../helpers.mjs';
import {frameWorld} from '../frame-world.mjs';
import {webHarness,mockSockets} from '../acceptance/web-harness.mjs';
import {spectatorFixtures} from '../spectator-fixture.mjs';

// Ticket 5.1 package D: visible medical state (read models and presentation only; no DTO change).
const {project}=await moduleAt('src/application/projection.ts');
const {generateCamp}=await moduleAt('src/domain/map.ts');
const {formatCoordinate}=await moduleAt('src/shared/coordinates.ts');
const {loadGameConfig}=await moduleAt('src/domain/config.ts');
const {isPublicSnapshot}=await moduleAt('src/shared/validation.ts');
const {SQLiteStore}=await moduleAt('src/infrastructure/sqlite-store.ts');
const {createEngine,gameplayDomains}=await moduleAt('tests/foundation-exports.ts');
const {validateWorld}=await moduleAt('src/domain/state.ts');
const config=loadGameConfig(JSON.parse(readFileSync('config/game.json','utf8')));
const MEDICAL=new Set(['revive','heal']);

const person=(id,name,x,y,extra={})=>({id,name,level:1,xp:0,skills:{shooting:0,endurance:0,medicine:0},hp:100,maxHp:100,role:'defense',resources:{coins:160,ore:4,medkits:1},joined:true,deployed:true,manualPassive:false,lastEngagementWallMs:1000000,position:{x,y},anchor:{x:Math.floor(x),y:Math.floor(y)},defenseAnchor:{x:Math.floor(x),y:Math.floor(y)},motionEpoch:0,task:null,...extra});
// Ally at 20.5; Sasha (wounded, revived once this wave) one cell east; Lena (wounded) five cells east; Max (alive, 50 HP) one cell south;
// Tonya, an active rank-20 medic, one cell east of Sasha.
function hdWorld(edit=()=>{}){
 const w=frameWorld({stateVersion:1,gameMs:0,lastObservedWallMs:1000000,speed:1,testMode:true,runId:'run',waveId:'wave',phaseId:'phase_hd',map:generateCamp('map_medical',config),items:[],starterGrants:[],players:[
  person('p_ally','Ира',20.5,13.5),person('p_hurt','Саша',21.5,13.5),person('p_far','Лена',25.5,13.5),person('p_low','Макс',20.5,14.5,{hp:50}),person('p_medic','Тоня',22.5,13.5,{role:'medic',skills:{shooting:0,endurance:0,medicine:20}})]},config);
 w.phase='hero-defense';w.map.kind='outpost';
 for(const id of ['p_hurt','p_far']){const p=w.players.find(q=>q.id===id);p.lifeState='wounded';p.hp=0;p.bleedDueGameMs=45000;}
 w.players.find(p=>p.id==='p_hurt').reviveCountThisWave=1;
 edit(w);return w;
}
const frame=(w,supported=MEDICAL)=>{const s=project(w,config,'epoch',1,1000000,[],supported);assert.equal(isPublicSnapshot(s),true);return s;};
const rows=(s,playerId,kind)=>s.players.find(p=>p.id===playerId).actions.find(a=>a.commandType===kind).targets.map(t=>[t.id,t.available,t.unavailableCode,t.durationGameMs,t.cost.medkits]);

test('5.1 player revive/heal actions list real targets with target-specific duration, medkit cost and availability',()=>{
 let s=frame(hdWorld());
 assert.deepEqual(rows(s,'p_ally','revive'),[['p_far',false,'NOT_ADJACENT',8000,1],['p_hurt',true,null,8000+2000,1]],'8 s base, +2 s for the earlier revive of that target');
 assert.deepEqual(rows(s,'p_ally','heal'),[['p_low',false,'NOT_MEDIC',5000,1]]);
 assert.deepEqual(rows(s,'p_medic','revive'),[['p_far',false,'NOT_ADJACENT',3000,1],['p_hurt',true,null,3000+2000,1]],'active medic 5 s minus 20 ranks, floored at 3 s, plus the repeat penalty');
 assert.deepEqual(rows(s,'p_medic','heal'),[['p_low',false,'NOT_ADJACENT',5000,1]]);
 const hurt=s.players.find(p=>p.id==='p_hurt');assert.deepEqual(rows(s,'p_hurt','revive'),[['p_far',false,'NOT_ALIVE',8000,1]]);
 for(const kind of ['revive','heal','move'])assert.equal(hurt.actions.find(a=>a.commandType===kind).unavailableCode,'NOT_ALIVE',kind+' is closed for a wounded hero');
 assert.equal(hurt.bleedRemainingGameMs,45000);assert.equal(hurt.reviveCountThisWave,1);
 assert.ok(s.catalogs.actions.every(a=>a.targets.length===0),'catalog actions never guess a viewer target');
 // One rescuer per target: the ally's own channel stays available to it and occupies the target for the medic; an empty pouch refuses.
 s=frame(hdWorld(w=>{const ally=w.players.find(p=>p.id==='p_ally'),medic=w.players.find(p=>p.id==='p_medic');ally.resources.medkits=0;ally.task={id:'task_r',kind:'revive',targetCell:{x:21,y:13},targetId:'p_hurt',startedGameMs:0,dueGameMs:10000,mapId:w.map.id,phaseId:w.phaseId,escrow:{coins:0,ore:0,medkits:1},reservations:['reserve_task_r'],output:{resources:{coins:0,ore:0,medkits:0},xp:0,skillRanks:{}}};w.reservations=[{id:'reserve_task_r',taskId:'task_r',playerId:'p_ally',mapId:w.map.id,cell:null,targetId:'p_hurt'}];medic.resources.medkits=0;}));
 assert.deepEqual(rows(s,'p_ally','revive').find(r=>r[0]==='p_hurt'),['p_hurt',true,null,10000,1]);
 assert.deepEqual(rows(s,'p_medic','revive').find(r=>r[0]==='p_hurt'),['p_hurt',false,'OCCUPIED_CELL',5000,1]);
 s=frame(hdWorld(w=>{w.players.find(p=>p.id==='p_ally').resources.medkits=0;}));
 assert.deepEqual(rows(s,'p_ally','revive').find(r=>r[0]==='p_hurt'),['p_hurt',false,'INSUFFICIENT_RESOURCES',10000,1]);
 // Outside hero defense, or without a medical handler, the lists stay empty.
 // Hotfix: healing is listed in every phase; a revive only in hero defense.
 s=frame(hdWorld(w=>{w.phase='preparation';}));assert.deepEqual(rows(s,'p_ally','revive'),[]);assert.deepEqual(rows(s,'p_ally','heal'),[['p_low',false,'NOT_MEDIC',5000,1]]);
 s=frame(hdWorld(),new Set());assert.deepEqual(rows(s,'p_ally','revive'),[]);assert.equal(s.players[0].actions.find(a=>a.commandType==='revive').unavailableCode,'CAPABILITY_UNAVAILABLE');
});

function writeWorld(store,w){const loaded=store.load();commitWorld(store,w,{expectedRevision:loaded.checkpoint.revision});store.save('stage');}
test('5.1 Russian status shows the game-time bleed line for a wounded hero and help names the repeat-revive penalty',async()=>{
 const file=join(fixture(),'medical-presentation.sqlite'),wall=1_000_000,clock={wallNow:()=>wall,monotonicNow:()=>0};
 let store=new SQLiteStore(file),engine=await createEngine({store,config,clock,testMode:true,domains:gameplayDomains()});
 const say=(command,id)=>engine.dispatch({kind:'simulator',actorId:'sim:hero',commandId:'sim:'+id,receivedWallMs:wall},command);
 const text=r=>[r.message,...(r.data?.textPages??[])].join('\n');
 try{
  assert.equal((await say({type:'join',displayName:'Ира'},'join')).ok,true);
  const alive=text(await say({type:'status'},'alive-status'));assert.doesNotMatch(alive,/Ранение:/);assert.match(alive,/Госпиталь: не требуется\./);
  assert.match(text(await say({type:'help'},'help')),/минимум 3 с; \+2 с за каждую прежнюю помощь этому герою в волне/);
  await engine.close();store.close();store=new SQLiteStore(file);
  const w=structuredClone(store.load().checkpoint.world),p=w.players[0];w.map=structuredClone(w.homeMap);w.map.kind='outpost';w.phase='hero-defense';w.phaseId='phase_presentation';w.phaseStartedGameMs=w.gameMs;w.phaseDueGameMs=null;
  p.lifeState='wounded';p.hp=0;p.bleedDueGameMs=w.gameMs+44950;p.reviveCountThisWave=1;p.task=null;validateWorld(w,config);writeWorld(store,w);store.close();
  store=new SQLiteStore(file);engine=await createEngine({store,config,clock,testMode:true,domains:gameplayDomains()});
  const wounded=await say({type:'status'},'wounded-status');assert.equal(wounded.ok,true);
  assert.match(text(wounded),/ранен/);assert.match(text(wounded),/Ранение: до госпиталя 45 с игры; на паузе таймер стоит\. Союзник рядом может помочь: !помочь \(аптечка\)\. Помощь в этой волне: 1 из 2\./);
  const refused=await say({type:'move',cell:{x:1,y:1}},'wounded-move');assert.equal(refused.code,'NOT_ALIVE');assert.match(text(refused),/Ранение: до госпиталя 45 с игры/);
 }finally{await engine.close();store.close();}
});

const source=(await build({entryPoints:['web/main.ts'],bundle:true,platform:'browser',format:'iife',write:false})).outputFiles[0].text;
const {manifest,home}=await spectatorFixtures();
function frameOf(base,seq,mutate){const s=structuredClone(base);s.seq=seq;s.serverWallMs=base.serverWallMs+(seq-base.seq)*200;if(mutate)mutate(s);return s;}
test('5.1 hero inspector and roster show life state with the bleed (game) and hospital (real) timers and closed field actions',async()=>{
 const errors=[],{Socket,sockets}=mockSockets(),fetch=url=>url==='/api/snapshot'?new Promise(()=>{}):Promise.resolve({ok:true,json:async()=>manifest});
 const h=webHarness(source,{fetch,WebSocket:Socket,manifest,console:{error:(...args)=>errors.push(args),log(){},warn(){}}});for(let i=0;i<4;i++)await h.flush();sockets[0].open();
 let seq=10;const push=mutate=>sockets[0].frame(frameOf(home,++seq,mutate)),inspector=()=>h.elements.get('inspector').textContent,row=id=>h.elements.get('roster').children.find(r=>r.dataset.playerId===id);
 push();
 assert.match(row('p_wounded').textContent,/ · ранен, до госпиталя 00:30 игрового времени$/);assert.match(row('p_hosp').textContent,/ · лечение 08:20 реального времени$/);assert.doesNotMatch(row('p_hero').textContent,/ранен|госпитал/);
 row('p_wounded').emit('click');assert.match(inspector(),/Состояние: ранен · до госпиталя 00:30 игрового времени · союзники могут отправить !помочь · действия на поле закрыты/);
 const line=h.elements.get('inspector').children[3];assert.match(line.textContent,/^Состояние: ранен/);
 push(s=>{s.players.find(p=>p.id==='p_wounded').bleedRemainingGameMs=29000;});assert.equal(h.elements.get('inspector').children[3],line,'the life line updates in place');assert.match(line.textContent,/до госпиталя 00:29/);
 row('p_hosp').emit('click');assert.match(inspector(),/Состояние: в госпитале · лечение · 08:20 реального времени · таймер идёт и на паузе · действия на поле закрыты/);
 push(s=>{const p=s.players.find(q=>q.id==='p_hosp');p.recoveryReady=true;p.hospitalRemainingWallMs=0;});
 assert.match(inspector(),/Состояние: в госпитале · лечение завершено, ожидает подготовки · таймер идёт и на паузе · действия на поле закрыты/);assert.match(row('p_hosp').textContent,/ · лечение завершено · ожидает подготовки$/);
 row('p_hero').emit('click');assert.match(inspector(),/Состояние: жив/);
 push(s=>{s.players.find(p=>p.id==='p_hero').reviveCountThisWave=1;});assert.match(inspector(),/Состояние: жив · помощь в этой волне: 1/);
 const commands=h.elements.get('commands');
 const medical=frame(hdWorld());
 medical.sessionEpoch=home.sessionEpoch;
 sockets[0].frame(frameOf(medical,++seq));
 h.elements.get('roster').children.find(r=>r.dataset.playerId==='p_ally').emit('click');
 assert.match(commands.textContent,/Цель: Саша/);
 assert.match(commands.textContent,new RegExp('!помочь '+formatCoordinate({x:21,y:13})));
 assert.doesNotMatch(commands.textContent,/p_hurt|p_far|p_low/);
 assert.deepEqual(errors,[]);
});
