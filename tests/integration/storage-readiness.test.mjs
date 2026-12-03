import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import {join} from 'node:path';
import {fixture,moduleAt} from '../helpers.mjs';
// createEngine and engineStorageReady from one bundle: the readiness seam is keyed by the engine object of that module instance.
const {SQLiteStore}=await moduleAt('src/infrastructure/sqlite-store.ts'),{createEngine,engineStorageReady}=await moduleAt('src/application/engine.ts'),{gameplayDomains}=await moduleAt('src/application/gameplay.ts'),{loadGameConfig}=await moduleAt('src/domain/config.ts');
const config=loadGameConfig(JSON.parse(readFileSync('config/game.json','utf8')));
// The process loop (src/main.ts) reads readiness after every tick through engineStorageReady instead of cloning an admin snapshot.
test('engineStorageReady matches adminSnapshot storageReady when healthy, after a storage fault freeze and after close',async()=>{
 const store=new SQLiteStore(join(fixture(),'ready.sqlite'));let wall=1_000_000,mono=0,fail=false;const original=store.commit.bind(store);store.commit=batch=>{if(fail)throw Object.assign(new Error('STORAGE_UNAVAILABLE'),{outcome:'not-committed'});return original(batch);};
 const engine=await createEngine({store,config,clock:{wallNow:()=>wall,monotonicNow:()=>mono},testMode:true,domains:gameplayDomains()});
 const same=label=>{const expected=engine.adminSnapshot().admin.storageReady;assert.equal(engineStorageReady(engine),expected,label);return expected;};
 try{
  assert.equal(same('healthy'),true);await engine.advance(wall+=50,mono+=50);assert.equal(same('after a tick'),true);
  fail=true;const r=await engine.dispatch({kind:'simulator',actorId:'sim:ready',commandId:'sim:ready-join',receivedWallMs:wall},{type:'join',displayName:'Герой'});assert.equal(r.code,'STORAGE_UNAVAILABLE');
  assert.equal(same('frozen'),false);
  // An engine object this module did not create falls back to its own admin snapshot.
  assert.equal(engineStorageReady({adminSnapshot:()=>({admin:{storageReady:true}})}),true);
 }finally{fail=false;await engine.close().catch(()=>{});}
 assert.equal(same('closed'),false);
});
