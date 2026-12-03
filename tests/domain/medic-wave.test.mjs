import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import {moduleAt} from '../helpers.mjs';
// Playtest feature (no ticket): on the second game second of every Preparation, each living on-field hero with medicine rank 10+ sends one healing wave over the whole map.
const M=await moduleAt('src/domain/medical.ts');
const {loadGameConfig}=await moduleAt('src/domain/config.ts');
const {generateCamp,isWalkable}=await moduleAt('src/domain/map.ts');
const {gameplayDomains}=await moduleAt('src/application/gameplay.ts');
const {frameWorld}=await moduleAt('tests/frame-world.mjs');
const {EffectBuffer}=await moduleAt('web/effects.ts');
const {emptyDomainIntents}=await moduleAt('src/application/domain-handlers.ts');
const raw=JSON.parse(readFileSync('config/game.json','utf8')),config=loadGameConfig(raw);
const at=cell=>({x:cell.x+.5,y:cell.y+.5});
function hero(id,cell,patch={}){return {id,name:id,level:1,xp:0,skills:{shooting:0,endurance:0,medicine:0},hp:100,maxHp:100,role:'defense',resources:{coins:0,ore:0,medkits:2},joined:true,deployed:true,manualPassive:false,lifeState:'alive',lastEngagementWallMs:1000,position:at(cell),anchor:{...cell},defenseAnchor:{...cell},motionEpoch:0,task:null,...patch};}
function campWorld(players){
 const map=generateCamp('map_medic_wave',config),a=map.walkable.find(c=>isWalkable(map,{x:c.x+1,y:c.y}));assert.ok(a);
 const cells=[a,{x:a.x+1,y:a.y},{x:a.x,y:a.y+1},{x:a.x+1,y:a.y+1}];
 const w=frameWorld({stateVersion:1,gameMs:0,lastObservedWallMs:1000,speed:1,testMode:true,runId:'run_medic_wave',waveId:'wave_medic_wave',phaseId:'phase_medic_wave',map,items:[],starterGrants:[],players:players.map((p,i)=>hero(p.id,cells[i],p))},config);
 w.phase='preparation';w.phaseStartedGameMs=0;
 for(const p of players)if(p.lifeState)w.players.find(q=>q.id===p.id).lifeState=p.lifeState;// frameWorld resets every life state to alive
 return w;
}
const byIdOf=(w,id)=>w.players.find(p=>p.id===id);
const waves=w=>w.events.filter(e=>e.kind==='heal'&&e.text==='medic-wave');

test('rank 20 medic restores every living on-field hero, role does not matter, and fires once at the second second',()=>{
 const w=campWorld([{id:'p_m',skills:{shooting:0,endurance:0,medicine:20},role:'defense',hp:60},{id:'p_x',maxHp:120,hp:30},{id:'p_y',maxHp:80,hp:79}]);
 const medic=byIdOf(w,'p_m'),ally=byIdOf(w,'p_x'),other=byIdOf(w,'p_y');
 w.gameMs=1950;
 assert.equal(M.stepMedicWave(w,config),false);
 assert.equal(medic.hp,60);assert.equal(ally.hp,30);assert.equal(other.hp,79);assert.equal(waves(w).length,0);
 const healingBefore=w.stats.healing,eventsBefore=w.events.length;
 w.gameMs=2000;
 assert.equal(M.stepMedicWave(w,config),true);
 assert.equal(medic.hp,100);assert.equal(ally.hp,120);assert.equal(other.hp,80);
 const sum=40+90+1;
 assert.equal(w.events.length,eventsBefore+1);
 assert.equal(waves(w).length,1);const [ev]=waves(w);
 assert.equal(ev.kind,'heal');assert.equal(ev.text,'medic-wave');assert.equal(ev.sourceId,medic.id);assert.equal(ev.targetId,null);assert.equal(ev.amount,sum);
 assert.equal(w.stats.healing-healingBefore,sum);
 ally.hp=50;w.gameMs=2050;
 assert.equal(M.stepMedicWave(w,config),false);
 assert.equal(ally.hp,50);
});

test('rank 10 medic restores 25% of max HP rounded up and never exceeds full HP',()=>{
 const w=campWorld([{id:'p_m',skills:{shooting:0,endurance:0,medicine:10}},{id:'p_x',maxHp:110,hp:10},{id:'p_y',maxHp:100,hp:90}]);
 const medic=byIdOf(w,'p_m'),ally=byIdOf(w,'p_x'),other=byIdOf(w,'p_y');
 w.gameMs=2000;
 assert.equal(M.stepMedicWave(w,config),true);
 assert.equal(ally.hp,38);
 assert.equal(other.hp,100);
 assert.equal(medic.hp,100);
 assert.equal(waves(w).length,1);assert.equal(waves(w)[0].amount,28+10);
});

test('rank 9 medic sends no wave and no event',()=>{
 const w=campWorld([{id:'p_m',skills:{shooting:0,endurance:0,medicine:9}},{id:'p_x',maxHp:100,hp:10}]);
 w.gameMs=2000;
 assert.equal(M.stepMedicWave(w,config),false);
 assert.equal(byIdOf(w,'p_x').hp,10);assert.equal(waves(w).length,0);
});

test('the wave runs only in preparation',()=>{
 for(const phase of ['td-build','hero-defense']){
  const w=campWorld([{id:'p_m',skills:{shooting:0,endurance:0,medicine:20}},{id:'p_x',maxHp:100,hp:10}]);
  w.phase=phase;w.gameMs=2000;
  assert.equal(M.stepMedicWave(w,config),false,phase);
  assert.equal(byIdOf(w,'p_x').hp,10,phase);assert.equal(waves(w).length,0,phase);
 }
});

test('wounded, undeployed and wounded-medic cases are not healed',()=>{
 const w=campWorld([{id:'p_m',skills:{shooting:0,endurance:0,medicine:20}},{id:'p_w',hp:0,lifeState:'wounded',maxHp:100},{id:'p_u',deployed:false,maxHp:100,hp:10}]);
 w.gameMs=2000;
 assert.equal(M.stepMedicWave(w,config),true);
 assert.equal(byIdOf(w,'p_w').hp,0);assert.equal(byIdOf(w,'p_w').lifeState,'wounded');assert.equal(byIdOf(w,'p_u').hp,10);
 assert.equal(byIdOf(w,'p_m').hp,100);
 const v=campWorld([{id:'p_m',skills:{shooting:0,endurance:0,medicine:20},lifeState:'wounded',hp:0},{id:'p_x',maxHp:100,hp:10}]);
 v.gameMs=2000;
 assert.equal(M.stepMedicWave(v,config),false);
 assert.equal(byIdOf(v,'p_x').hp,10);assert.equal(waves(v).length,0);
});

test('two medics: the stronger wave goes first, then stable id order, one event each',()=>{
 const w=campWorld([{id:'p_a',skills:{shooting:0,endurance:0,medicine:10}},{id:'p_b',skills:{shooting:0,endurance:0,medicine:20}},{id:'p_x',maxHp:100,hp:10}]);
 w.gameMs=2000;
 assert.equal(M.stepMedicWave(w,config),true);
 const list=waves(w);assert.equal(list.length,2);
 assert.equal(list[0].sourceId,'p_b');assert.equal(list[1].sourceId,'p_a');
 assert.equal(byIdOf(w,'p_x').hp,100);
});

test('integration: the combat seam fires the wave in preparation at the second second',()=>{
 const w=campWorld([{id:'p_m',skills:{shooting:0,endurance:0,medicine:20}},{id:'p_x',maxHp:100,hp:10}]);
 const intents=emptyDomainIntents();
 w.gameMs=1950;assert.equal(gameplayDomains().combat(w,intents,config),false);
 w.gameMs=2000;assert.equal(gameplayDomains().combat(w,intents,config),true);
 assert.equal(byIdOf(w,'p_x').hp,100);assert.equal(waves(w).length,1);
});

test('web: a medic-wave heal event lasts 1800 ms and is never throttled',()=>{
 const base=()=>({sessionEpoch:'epoch_a',map:{id:'map_a'},run:{phaseId:'phase_a'},paused:false,players:[{id:'p_a',position:{x:2,y:3},motionEpoch:0,lifeState:'alive',deployed:true}],enemies:[],events:[]});
 const wave=(id,wallMs)=>({id,kind:'heal',gameMs:100,wallMs,mapId:'map_a',phaseId:'phase_a',sourceId:'p_a',targetId:null,position:{x:2.5,y:3.5},amount:12,text:'medic-wave',style:null});
 const s=base(),buffer=new EffectBuffer();buffer.accept(s);
 const next=structuredClone(s);next.serverWallMs=1010;next.events=[wave('wave_1',1000)];buffer.accept(next);
 const one=buffer.active(1010).find(x=>x.id==='wave_1');
 assert.ok(one);assert.equal(one.wave,true);assert.equal(one.durationMs,1800);
 const burst=structuredClone(next);burst.serverWallMs=1110;burst.events=[wave('wave_1',1000),wave('wave_2',1100)];buffer.accept(burst);
 const ids=buffer.active(1110).map(x=>x.id);
 assert.ok(ids.includes('wave_1'));assert.ok(ids.includes('wave_2'),'two waves 100 ms apart are both shown');
});
