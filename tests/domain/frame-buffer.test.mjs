import {frameWorld} from '../frame-world.mjs';
import test from 'node:test';import assert from 'node:assert/strict';import {moduleAt} from '../helpers.mjs';import {readFileSync} from 'node:fs';
const {FrameBuffer}=await moduleAt('web/frame-buffer.ts');
const {project}=await moduleAt('src/application/projection.ts');const {generateCamp}=await moduleAt('src/domain/map.ts');const {loadGameConfig}=await moduleAt('src/domain/config.ts');const config=loadGameConfig(JSON.parse(readFileSync('config/game.json','utf8')));
const frame=(epoch,seq,wall,x=2,motionEpoch=0)=>project(frameWorld({stateVersion:1,gameMs:0,lastObservedWallMs:wall,speed:1,testMode:true,runId:'run',waveId:'wave',phaseId:'phase',map:generateCamp('map_fixture',config),items:[],starterGrants:[],players:[{id:'p_a',name:'Ира',level:1,xp:0,skills:{shooting:0,endurance:0,medicine:0},hp:100,maxHp:100,role:'defense',resources:{coins:160,ore:4,medkits:1},joined:true,deployed:true,manualPassive:false,lastEngagementWallMs:wall,position:{x,y:2},anchor:{x:2,y:2},defenseAnchor:{x:2,y:2},motionEpoch,task:null}]},config),config,epoch,seq,wall,[]);
test('interpolate 200ms behind, freeze at stale, ignore old epoch and snap teleport',()=>{const b=new FrameBuffer();assert.equal(b.accept(frame('old',1,1000),0),true);assert.equal(b.accept(frame('old',2,1200,4),200),true);assert.equal(b.positions(300).get('p_a').x,3);assert.equal(b.positions(400).get('p_a').x,4);assert.equal(b.positions(10000).get('p_a').x,4);assert.equal(b.accept(frame('new',1,2000,8),1000,true),true);assert.equal(b.accept(frame('old',99,3000,99),1100),false);assert.equal(b.accept(frame('new',1,2000,9),1100),false);assert.equal(b.accept(frame('new',2,2200,10,1),1200),true);assert.equal(b.positions(1200).get('p_a').x,10);});

test('unseen foreign epoch requires explicit reset and cannot retire the live epoch',()=>{const b=new FrameBuffer();assert.equal(b.accept(frame('current',4,1000),0),true);assert.equal(b.accept(frame('unseen-old',999,1100),100),false);assert.equal(b.accept(frame('current',5,1200),200),true);assert.equal(b.accept(frame('new',1,1300),300,true),true);assert.equal(b.accept(frame('current',99,1400),400,true),false);assert.equal(b.accept(frame('new',2,1500),500),true);});

const enemy=(x)=>({id:'e_runner',kind:'runner',position:{x,y:4},hp:10,maxHp:10,routeId:'route_a',damage:1,speedCellsPerGameSecond:1,attackIntervalGameMs:1000,attackRangeCells:1,resistances:[],routeProgress:.2,targetId:null,effects:[]});
test('enemy positions interpolate on wall time, freeze stale and snap across map, phase and pause boundaries',()=>{
 const b=new FrameBuffer(),first=frame('epoch',1,1000);first.enemies=[enemy(2)];
 const second=frame('epoch',2,1200,4);second.enemies=[enemy(4)];
 assert.equal(b.accept(first,0),true);assert.equal(b.accept(second,200),true);
 assert.equal(b.positions(300).get('e_runner').x,3,'render 200ms behind interpolates enemy');
 assert.equal(b.positions(450).get('e_runner').x,4,'newest bound prevents extrapolation');
 assert.equal(b.positions(1000).get('e_runner').x,4,'stale enemy position freezes');
 const map=frame('epoch',3,1400,8);map.map.id='map_other';map.enemies=[enemy(8)];assert.equal(b.accept(map,400),true);assert.equal(b.positions(400).get('e_runner').x,8,'new map snaps');
 const phase=frame('epoch',4,1600,10);phase.map.id='map_other';phase.run.phaseId='phase_other';phase.enemies=[enemy(10)];assert.equal(b.accept(phase,600),true);assert.equal(b.positions(600).get('e_runner').x,10,'new phase snaps');
 const paused=frame('epoch',5,1800);paused.map.id='map_other';paused.run.phaseId='phase_other';paused.paused=true;paused.pauseReasons=['admin'];paused.enemies=[enemy(12)];assert.equal(b.accept(paused,800),true);assert.equal(b.positions(800).get('e_runner').x,12,'pause snaps');
});

test('wound, deployment and motion-epoch transitions snap instead of blending an old actor state',()=>{
 const b=new FrameBuffer(),a=frame('epoch',1,1000,2),w=frame('epoch',2,1200,8);w.players[0].lifeState='wounded';w.players[0].hp=0;
 assert.equal(b.accept(a,0),true);assert.equal(b.accept(w,200),true);assert.equal(b.positions(300).get('p_a').x,8,'wounded state immediately uses its authoritative location');
 const undeployed=frame('epoch',3,1400,10);undeployed.players[0].deployed=false;assert.equal(b.accept(undeployed,400),true);assert.equal(b.positions(400).get('p_a').x,10,'deployment change snaps');
 const teleported=frame('epoch',4,1600,12,1);assert.equal(b.accept(teleported,600),true);assert.equal(b.positions(600).get('p_a').x,12,'motionEpoch snaps');
});

const {EffectBuffer}=await moduleAt('web/effects.ts');
test('the accelerated scene draws the shot before changing phase and removing its lethal target',()=>{
 const frames=new FrameBuffer(),effects=new EffectBuffer(),before=frame('epoch',1,1000);
 const launch=frame('epoch',2,1050),impact=frame('epoch',3,1150);
 launch.run.phaseId='assault';launch.speed=5;launch.gameMs=250;launch.enemies=[enemy(4)];
 launch.events=[{id:'shot',kind:'shot',gameMs:50,wallMs:1050,mapId:launch.map.id,phaseId:'assault',sourceId:'p_a',targetId:'e_runner',position:{x:2,y:2},amount:0,text:'automatic',style:null,
  shot:{style:'machinegun',impactGameMs:550,aims:[{id:'e_runner',position:{x:4,y:4}}]}}];
 impact.run.phaseId='after-assault';impact.gameMs=750;
 for(const [snapshot,received] of [[before,0],[launch,50],[impact,150]])assert.equal(frames.accept(snapshot,received),true);
 effects.accept(frames.scene(249).snapshot);
 const shotScene=frames.scene(250);
 effects.accept(shotScene.snapshot);
 assert.equal(shotScene.snapshot.enemies[0].hp,10);
 assert.equal(effects.active(shotScene.wallMs,false,shotScene.gameMs)[0].gameMs,250);
 const approach=frames.scene(299);
 assert.equal(approach.snapshot.enemies[0].hp,10);
 assert.equal(effects.active(approach.wallMs,false,approach.gameMs).length,1);
 const next=frames.scene(350);
 effects.accept(next.snapshot);
 assert.deepEqual(next.snapshot.enemies,[]);
 assert.equal(effects.active(next.wallMs,false,next.gameMs).length,0);
});

test('an accelerated final mortar echo stays visible before the battlefield changes',()=>{
 const frames=new FrameBuffer(),effects=new EffectBuffer();
 const at={x:4,y:4},queued=frame('epoch',1,1100);
 queued.speed=5;queued.gameMs=500;
 queued.events=[{id:'echo',kind:'shot',gameMs:500,wallMs:1100,mapId:queued.map.id,phaseId:queued.run.phaseId,sourceId:'tower_m',targetId:null,position:at,amount:null,text:'Мортира',style:'tower-shot',
  shot:{style:'mortar',impactGameMs:1500,aims:[],blast:{at,radiusCells:2.75}}}];
 const impact={...queued,seq:2,serverWallMs:1300,gameMs:1500};
 const aftermath={...queued,seq:3,serverWallMs:1500,gameMs:2500};
 const handoff=frame('epoch',4,1600);handoff.run.phaseId='after-assault';handoff.gameMs=3000;
 assert.ok(frames.accept(queued,100));
 assert.ok(frames.accept(impact,300));
 effects.accept(frames.scene(300).snapshot);
 assert.ok(frames.accept(aftermath,500));
 const scene=frames.scene(500);
 effects.accept(scene.snapshot);
 assert.equal(scene.gameMs,1500);
 assert.deepEqual(effects.active(scene.wallMs,false,scene.gameMs)[0].blast.at,at);
 const burst=frames.scene(550);
 assert.equal(burst.gameMs,1750);
 assert.equal(effects.active(burst.wallMs,false,burst.gameMs).length,1);
 assert.ok(frames.accept(handoff,600));
 assert.equal(frames.scene(800).snapshot.run.phaseId,'after-assault');
});
