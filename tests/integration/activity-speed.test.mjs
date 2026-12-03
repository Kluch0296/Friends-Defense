import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {fixture,moduleAt} from '../helpers.mjs';

// 8.4 G-4/R-3, game.md §19.4 required scenario: speeding the game up does not change the ten-minute activity timer. The timer counts
// wall time from the last engagement; at x1, x2 and x5 the game clock runs 1/2/5 times faster, yet the player is still active at 599 s
// of wall time and turns auto-passive (and the world pauses on no-active-players) at 601 s.
const {SQLiteStore}=await moduleAt('src/infrastructure/sqlite-store.ts');
const {createEngine}=await moduleAt('tests/foundation-exports.ts');
const {loadGameConfig}=await moduleAt('src/domain/config.ts');
const config=loadGameConfig(JSON.parse(readFileSync('config/game.json','utf8')));

for(const speed of [1,2,5])test(`x${speed}: active at 599 s of wall time, auto-passive and paused at 601 s`,async()=>{
 assert.equal(config.activity.inactiveWallMs,600_000);
 const store=new SQLiteStore(join(fixture(),'activity-speed.sqlite'));let wall=1_000_000,mono=0;
 const engine=await createEngine({store,config,clock:{wallNow:()=>wall,monotonicNow:()=>mono},testMode:true});
 try{
  const joined=await engine.dispatch({kind:'simulator',actorId:'sim:activity-speed',commandId:'sim:activity-speed-join',receivedWallMs:wall},{type:'join'});assert.equal(joined.ok,true,JSON.stringify(joined));
  const set=await engine.dispatch({kind:'admin',actorId:'admin',commandId:'admin:activity-speed',receivedWallMs:wall},{type:'admin-time',speed});assert.equal(set.ok,true,JSON.stringify(set));
  const start=wall,game0=engine.publicSnapshot().gameMs,snapshot=()=>engine.publicSnapshot();
  // One pump per wall second; each pump admits one 50 ms pump interval, so the game gains 50×speed ms per pump while it runs (the first
  // pump after the speed change only takes the monotonic baseline).
  const goTo=async target=>{while(wall<target){wall=Math.min(target,wall+1000);mono+=50;await engine.advance(wall,mono);}};
  await goTo(start+599_000);const at599=snapshot();
  assert.equal(at599.speed,speed);assert.equal(at599.players[0].activity,'active');assert.equal(at599.paused,false,JSON.stringify(at599.pauseReasons));
  assert.equal(at599.gameMs-game0,598*50*speed,'the game clock runs speed times faster than at x1');
  await goTo(start+601_000);const at601=snapshot();
  assert.equal(at601.players[0].activity,'auto-passive');assert.equal(at601.paused,true);assert.ok(at601.pauseReasons.includes('no-active-players'),JSON.stringify(at601.pauseReasons));
  const frozenGame=at601.gameMs;await goTo(start+603_000);assert.equal(snapshot().gameMs,frozenGame,'the paused game clock stands still');
 }finally{await engine.close();store.close();}
});

// Hotfix: information and camp-order commands no longer keep a hero active, so resending them cannot hold the ten-minute timer open.
test('!статус and !выносливость do not refresh the activity timer', async () => {
 const store=new SQLiteStore(join(fixture(),'activity-keepalive.sqlite'));let wall=1_000_000,mono=0;
 const engine=await createEngine({store,config,clock:{wallNow:()=>wall,monotonicNow:()=>mono},testMode:true});
 try{
  const send=(id,command)=>engine.dispatch({kind:'simulator',actorId:'sim:activity-keepalive',commandId:'sim:activity-keepalive-'+id,receivedWallMs:wall},command);
  assert.equal((await send('join',{type:'join'})).ok,true);
  const start=wall,goTo=async target=>{while(wall<target){wall=Math.min(target,wall+1000);mono+=50;await engine.advance(wall,mono);}};
  await goTo(start+500_000);await send('status',{type:'status'});await send('train',{type:'train',skill:'endurance'});
  await goTo(start+601_000);
  assert.equal(engine.publicSnapshot().players[0].activity,'auto-passive');
 }finally{await engine.close();store.close();}
});
