import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import {join} from 'node:path';
import {fixture,moduleAt} from '../helpers.mjs';
const {SQLiteStore}=await moduleAt('src/infrastructure/sqlite-store.ts'),{createEngine,gameplayDomains}=await moduleAt('tests/foundation-exports.ts'),{loadGameConfig}=await moduleAt('src/domain/config.ts');
const config=loadGameConfig(JSON.parse(readFileSync('config/game.json','utf8')));
async function paused({testMode,withHero=false}){
 const file=join(fixture(),'paused.sqlite'),commits=[];
 const openStore=()=>{
  const store=new SQLiteStore(file),original=store.commit.bind(store);
  store.commit=batch=>{const r=original(batch);commits.push(structuredClone(batch.checkpoint.world));return r;};
  return store;
 };
 let store=openStore(),wall=1_000_000,mono=0,n=0;
 const openEngine=()=>createEngine({store,config,clock:{wallNow:()=>wall,monotonicNow:()=>mono},testMode,domains:gameplayDomains()});
 let engine=await openEngine();
 const frames=[];let last=engine.publicSnapshot().seq;
 const tick=async(ms=50)=>{wall+=ms;mono+=ms;await engine.advance(wall,mono);const s=engine.publicSnapshot();if(s.seq!==last){frames.push({seq:s.seq,serverWallMs:s.serverWallMs,wall});last=s.seq;}};
 const admin=async operation=>{wall+=50;const s=engine.publicSnapshot(),r=await engine.dispatch({kind:'admin',actorId:'admin',commandId:'admin:paused-'+ ++n,receivedWallMs:wall,expected:{mapId:s.map.id,phaseId:s.run.phaseId}},operation);assert.equal(r.ok,true,JSON.stringify([operation,r]));last=engine.publicSnapshot().seq;return r;};
 if(withHero)assert.equal((await engine.dispatch({kind:'simulator',actorId:'sim:paused-hero',commandId:'sim:paused-join',receivedWallMs:wall},{type:'join',displayName:'Герой'})).ok,true);
 last=engine.publicSnapshot().seq;
 const restart=async downtime=>{
  await engine.close();
  wall+=downtime;
  store=openStore();
  engine=await openEngine();
  last=engine.publicSnapshot().seq;
 };
 return {get engine(){return engine;},commits,frames,tick,admin,restart,get wall(){return wall;},durable:()=>store.load().checkpoint.world};
}
// Scheduler: an unchanged paused or idle world writes nothing and publishes at most once per wall second; wall deadlines
// checkpoint and publish on the tick that crosses them. The admin pause freezes only the inactivity countdown.
test('an empty paused camp writes nothing and publishes once per wall second with consecutive seq',async()=>{
 const f=await paused({testMode:false});
 try{
  assert.deepEqual(f.engine.publicSnapshot().pauseReasons,['no-active-players']);const before=f.commits.length,seq0=f.engine.publicSnapshot().seq;
  for(let k=0;k<200;k++)await f.tick();
  assert.equal(f.commits.length,before,'no write while paused and unchanged');
  assert.equal(f.frames.length,10,JSON.stringify(f.frames));
  f.frames.forEach((x,i)=>{assert.equal(x.seq,seq0+i+1);assert.equal(x.serverWallMs,x.wall);if(i)assert.equal(x.wall-f.frames[i-1].wall,1000);});
  assert.equal(f.engine.publicSnapshot().gameMs,f.durable().gameMs,'no game time while paused');
 }finally{await f.engine.close();}
});
test('admin pause freezes inactivity through a restart while hospital recovery keeps running',async()=>{
 const f=await paused({testMode:true,withHero:true});
 try{
  const hero=f.engine.publicSnapshot().players[0];
  const joinedAt=f.wall;
  await f.tick(420_000);
  await f.admin({type:'admin-time',paused:true});
  const remaining=config.activity.inactiveWallMs-(f.wall-joinedAt);
  await f.admin({type:'admin-phase',action:'hero'});await f.admin({type:'admin-hospital-duration',seconds:2,applyToCurrent:false});await f.admin({type:'admin-player-hospital',playerId:hero.id});
  const admitted=f.durable().players.find(p=>p.id===hero.id);assert.equal(admitted.lifeState,'hospitalized');assert.equal(admitted.recoveryReady,false);assert.ok(f.engine.publicSnapshot().pauseReasons.includes('admin'));
  const until=admitted.hospitalUntilWallMs,before=f.commits.length;let crossed=null;
  for(let k=0;k<60&&crossed===null;k++){const frames=f.frames.length;await f.tick();if(f.wall>=until)crossed={commits:f.commits.length-before,published:f.frames.length>frames};}
  assert.deepEqual(crossed,{commits:1,published:true},'the crossing tick checkpoints and publishes');
  assert.equal(f.durable().players.find(p=>p.id===hero.id).recoveryReady,true);
  const quiet=f.commits.length;for(let k=0;k<40;k++)await f.tick();assert.equal(f.commits.length,quiet,'quiet again after the deadline');
  await f.tick(config.activity.inactiveWallMs);
  assert.equal(f.engine.publicSnapshot().players[0].activity,'active');
  await f.restart(config.activity.inactiveWallMs);
  assert.deepEqual(f.engine.publicSnapshot().pauseReasons,['admin']);
  assert.equal(f.engine.publicSnapshot().players[0].activity,'active');

  await f.admin({type:'admin-time',paused:false});
  await f.tick(remaining-1);
  assert.equal(f.engine.publicSnapshot().players[0].activity,'active');
  const frames=f.frames.length;
  await f.tick(1);
  assert.equal(f.engine.publicSnapshot().players[0].activity,'auto-passive');
  assert.deepEqual(f.engine.publicSnapshot().pauseReasons,['no-active-players']);
  assert.equal(f.frames.length,frames+1,'expiration publishes immediately');
  assert.equal(f.durable().lastObservedWallMs,f.wall);
 }finally{await f.engine.close();}
});
