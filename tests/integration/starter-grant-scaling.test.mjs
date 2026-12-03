import test from 'node:test';import assert from 'node:assert/strict';import {performance} from 'node:perf_hooks';import {readFileSync} from 'node:fs';import {join} from 'node:path';
import {fixture,moduleAt} from '../helpers.mjs';
const {SQLiteStore}=await moduleAt('src/infrastructure/sqlite-store.ts'),{createEngine,gameplayDomains}=await moduleAt('tests/foundation-exports.ts'),{loadGameConfig}=await moduleAt('src/domain/config.ts'),{canonicalJson}=await moduleAt('src/shared/validation.ts');
const config=loadGameConfig(JSON.parse(readFileSync('config/game.json','utf8')));
const median=a=>{const s=[...a].sort((x,y)=>x-y);return s[Math.floor(s.length/2)];};
// Every defeat turns the old run items into lost tombstones and grants each joined hero a fresh starter pair. The world checks must stay
// linear in the world (host profile §4.3). 8.3a (T8): the commit accepts in memory without checks; the checks run in save(), so the cost
// and the verdicts are measured there. 8.3a D8 (T7): the Preparation entry folds the tombstones with their grants, so grants and items
// stay at two live starters per hero instead of growing by twenty per defeat; the points below are counted in defeats.
test('save cost per world byte stays flat over defeats; folded tombstones keep starter grants and items bounded',{timeout:600000},async()=>{
 const file=join(fixture(),'grants.sqlite');let wall=1_000_000,mono=0,n=0;const store=new SQLiteStore(file),times=[];
 const engine=await createEngine({store,config,clock:{wallNow:()=>wall,monotonicNow:()=>mono},testMode:true,domains:gameplayDomains()});
 const admin=async operation=>{wall+=300;const s=engine.publicSnapshot(),r=await engine.dispatch({kind:'admin',actorId:'admin',commandId:'admin:grants-'+ ++n,receivedWallMs:wall,expected:{mapId:s.map.id,phaseId:s.run.phaseId}},operation);assert.equal(r.ok,true,JSON.stringify([operation,r]));};
 try{
  for(let k=0;k<10;k++){const r=await engine.dispatch({kind:'simulator',actorId:'sim:grant-hero-'+k,commandId:'sim:grant-join-'+k,receivedWallMs:wall},{type:'join',displayName:'Герой '+k});assert.equal(r.ok,true,JSON.stringify(r));}
  // Save cost is the median of nine saves, each after a no-op admin-time command; dividing by the world's canonical byte size cancels
  // the legitimate linear growth of the world, so only super-linear checks move the ratio.
  const measure=async()=>{const world=store.load().checkpoint.world,from=times.length;for(let k=0;k<9;k++){await admin({type:'admin-time',paused:k%2===0});const t=performance.now();store.save('stage');times.push(performance.now()-t);}return {grants:world.starterGrants.length,items:world.items.length,bytes:canonicalJson(world).length,commit:median(times.slice(from))};};
  const points=[];
  let defeats=0;for(const target of [0,8,25]){while(defeats<target){await admin({type:'admin-run',action:'lose'});defeats++;}points.push({...await measure(),defeats});}
  assert.deepEqual(points.map(p=>[p.grants,p.items]),[[20,20],[20,20],[20,20]],JSON.stringify(points));assert.equal(store.load().checkpoint.world.items.some(i=>i.location.kind==='lost'),false);
  assert.equal(store.load().checkpoint.world.recentWaves.filter(r=>r.outcome==='defeat').length,20,'the defeats are counted in the 20 kept wave results');
  // Save cost per world byte after 25 defeats against none (was G=260 against G=10 while tombstones accumulated).
  const growth=(points[2].commit/points[2].bytes)/(points[0].commit/points[0].bytes);
  console.log('starter-grant scaling '+JSON.stringify({points:points.map(p=>({...p,commit:+p.commit.toFixed(2)})),growth:+growth.toFixed(2)}));
  // Same verdict as before on a world that drops a grant, rewrites an item or drops an item without a tombstone: each forged world is accepted in memory by a
  // separate store on the saved file and refused by its save; the saved revision does not move.
  const savedRevision=store.saved().revision;
  const refused=e=>e.message==='STORAGE_UNAVAILABLE'&&e.outcome==='not-committed';
  const forgedSave=mutate=>{const s=new SQLiteStore(file);try{const loaded=s.load(),world=structuredClone(loaded.checkpoint.world);mutate(world);s.commit({expectedRevision:loaded.checkpoint.revision,checkpoint:{stateVersion:1,world,savedWallMs:loaded.checkpoint.savedWallMs,gameMs:loaded.checkpoint.gameMs},identityInserts:[],receiptInserts:[],custodyInserts:[],auditInserts:[]});assert.throws(()=>s.save('stage'),refused);assert.equal(s.saved().revision,savedRevision);}finally{s.close();}};
  forgedSave(w=>{w.starterGrants.shift();});
  forgedSave(w=>{const old=w.items[0];old.catalogId=old.catalogId==='shotgun'?'pistol':'shotgun';});
  forgedSave(w=>{const gone=w.items.splice(w.items.findIndex(i=>i.location.kind!=='lost'),1)[0];w.starterGrants=w.starterGrants.filter(g=>g.itemId!==gone.id);});
  assert.equal(store.saved().revision,savedRevision);
  assert.ok(growth<1.6,'save ms per world byte, 25 defeats vs none: '+growth.toFixed(2)+' '+JSON.stringify(points));
 }finally{await engine.close();}
});
