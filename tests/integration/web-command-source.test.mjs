import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import {join} from 'node:path';import {moduleAt,fixture} from '../helpers.mjs';
const {createEngine}=await moduleAt('src/application/engine.ts');const {SQLiteStore}=await moduleAt('src/infrastructure/sqlite-store.ts');const {loadGameConfig}=await moduleAt('src/domain/config.ts');const config=loadGameConfig(JSON.parse(readFileSync('config/game.json','utf8')));
const ID='123456789012345678';
async function game(){const file=join(fixture(),'web-source.sqlite');let wall=1000000;const clock={wallNow:()=>wall,monotonicNow:()=>0};const store=new SQLiteStore(file);const engine=await createEngine({store,config,clock});return {store,engine,clock,tick:ms=>wall+=ms};}
const web=(g,commandId,actorId=ID)=>({kind:'web',actorId,commandId,receivedWallMs:g.clock.wallNow()});
const discord=(g,commandId,actorId=ID)=>({kind:'discord',actorId,commandId,receivedWallMs:g.clock.wallNow()});

test('a web join creates the player that the Discord DM actor with the same id controls',async()=>{const g=await game();try{
 const joined=await g.engine.dispatch(web(g,'web:join-1'),{type:'join'});
 assert.equal(joined.ok,true);assert.equal(joined.code,'JOINED');
 assert.equal(g.store.load().identities.length,1);assert.equal(g.store.load().identities[0].providerUserId,ID);
 const playerId=joined.data.playerId;assert.ok(playerId);
 g.tick(300);
 const status=await g.engine.dispatch(discord(g,'discord:status-1'),{type:'status'});
 assert.equal(status.data.playerId,playerId);assert.equal(g.engine.publicSnapshot().players.length,1);
}finally{await g.engine.close();}});

test('web contexts with a non-web commandId or a non-snowflake actorId are refused as UNAUTHORIZED',async()=>{const g=await game();try{
 const wall=g.clock.wallNow();
 for(const ctx of [
  {kind:'web',actorId:ID,commandId:'discord:join-1',receivedWallMs:wall},
  {kind:'web',actorId:ID,commandId:'sim:join-1',receivedWallMs:wall},
  {kind:'web',actorId:'abc',commandId:'web:join-2',receivedWallMs:wall},
  {kind:'web',actorId:'12a',commandId:'web:join-3',receivedWallMs:wall},
  {kind:'web',actorId:'',commandId:'web:join-4',receivedWallMs:wall},
  {kind:'web',actorId:'1'.repeat(33),commandId:'web:join-5',receivedWallMs:wall},
 ]){const result=await g.engine.dispatch(ctx,{type:'join'});assert.equal(result.ok,false);assert.equal(result.code,'UNAUTHORIZED',JSON.stringify(ctx));}
 assert.equal(g.engine.publicSnapshot().players.length,0);assert.equal(g.store.load().identities.length,0);
}finally{await g.engine.close();}});

test('a replayed web commandId returns the same result for the same payload and IDEMPOTENCY_CONFLICT for another payload',async()=>{const g=await game();try{
 const first=await g.engine.dispatch(web(g,'web:same-1'),{type:'join'});
 g.tick(300);
 const again=await g.engine.dispatch(web(g,'web:same-1'),{type:'join'});
 assert.deepEqual(again,first);
 assert.equal(g.engine.publicSnapshot().players.length,1);
 const conflict=await g.engine.dispatch(web(g,'web:same-1'),{type:'set-role',role:'medic'});
 assert.equal(conflict.code,'IDEMPOTENCY_CONFLICT');
}finally{await g.engine.close();}});

test('playerIdForDiscord returns the joined player id and null for an unknown or malformed Discord id',async()=>{const g=await game();try{
 assert.equal(g.engine.playerIdForDiscord(ID),null);
 const joined=await g.engine.dispatch(web(g,'web:join-6'),{type:'join'});
 assert.equal(g.engine.playerIdForDiscord(ID),joined.data.playerId);
 assert.equal(g.engine.playerIdForDiscord('999999999999999999'),null);
 assert.equal(g.engine.playerIdForDiscord('not-a-snowflake'),null);
}finally{await g.engine.close();}});

test('a saved web receipt survives a restart: the replay returns the stored result and the Discord DM actor keeps the player',async()=>{const file=join(fixture(),'web-restart.sqlite');let wall=1000000;const clock={wallNow:()=>wall,monotonicNow:()=>0};
 const store=new SQLiteStore(file),engine=await createEngine({store,config,clock});
 const first=await engine.dispatch({kind:'web',actorId:ID,commandId:'web:restart-1',receivedWallMs:wall},{type:'join'});
 assert.equal(first.ok,true);await engine.close();
 const reopened=new SQLiteStore(file),restored=await createEngine({store:reopened,config,clock});
 try{
  assert.deepEqual(reopened.findReceipt('web:restart-1').result,first);
  wall+=300;
  assert.deepEqual(await restored.dispatch({kind:'web',actorId:ID,commandId:'web:restart-1',receivedWallMs:wall},{type:'join'}),first);
  assert.equal(restored.playerIdForDiscord(ID),first.data.playerId);
  assert.equal(restored.publicSnapshot().players.length,1);
 }finally{await restored.close();}});
