import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {moduleAt,fixture,commitWorld} from '../helpers.mjs';
const {SQLiteStore}=await moduleAt('src/infrastructure/sqlite-store.ts');
const {createEngine,gameplayDomains}=await moduleAt('tests/foundation-exports.ts');
const {loadGameConfig}=await moduleAt('src/domain/config.ts');
const {parseRussianCommand}=await moduleAt('src/adapters/command-parser.ts');
const config=loadGameConfig(JSON.parse(readFileSync('config/game.json','utf8')));

// Real engine over SQLite. The hero joins in preparation; level and coins are set on the saved world, then the engine reopens it.
async function session(){
 const file=join(fixture(),'world.sqlite');let wall=1000000,mono=0;const clock={wallNow:()=>wall,monotonicNow:()=>mono};
 const run=Date.now().toString(36)+Math.random().toString(36).slice(2);
 let store=new SQLiteStore(file),engine=await createEngine({store,config,clock,testMode:true,domains:gameplayDomains()});
 const open=async()=>{engine=await createEngine({store,config,clock,testMode:true,domains:gameplayDomains()});};
 const say=(text,id)=>{wall+=300;return engine.dispatch({kind:'simulator',actorId:'sim:talent-hero',commandId:'sim:'+run+':'+id,receivedWallMs:wall},parseRussianCommand(text,36,26));};
 const adminRun=(action,id)=>{const s=engine.publicSnapshot();wall+=300;return engine.dispatch({kind:'admin',actorId:'admin',commandId:'admin:'+run+':'+id,receivedWallMs:wall,expected:{mapId:s.map.id,phaseId:s.run.phaseId}},{type:'admin-run',action});};
 // Saved world edit: the hero's run level and coins. Reopens the engine so it reads the edited checkpoint.
 const setHero=async(patch)=>{const w=store.load().checkpoint.world;Object.assign(w.players[0],patch.player??{});if(patch.coins!==undefined)w.players[0].resources.coins=patch.coins;commitWorld(store,w);await engine.close();store=new SQLiteStore(file);await open();};
 return {say,adminRun,setHero,me:()=>engine.publicSnapshot().players[0],close:()=>engine.close(),get engine(){return engine;}};
}

test('talents: a level 3 hero takes a talent in preparation and the snapshot shows taken talents and free points',async()=>{
 const s=await session();
 try{
  assert.equal((await s.say('!старт','join')).ok,true);
  await s.setHero({player:{level:3}});
  const learned=await s.say('!взять Разведчик','take');
  assert.equal(learned.ok,true,JSON.stringify(learned));assert.equal(learned.code,'TALENT_LEARNED');
  const view=s.me().talents;
  assert.deepEqual(view.taken,['scout']);assert.equal(view.earned,2);assert.equal(view.points,1);assert.equal(view.respecs,0);
  assert.equal(view.cards.find(c=>c.id==='scout').taken,true);
  const again=await s.say('!взять Разведчик','take-again');assert.equal(again.code,'TALENT_ALREADY_TAKEN');
 }finally{await s.close();}
});

test('talents: !пересобрать repeated with the same command id is replayed and charges coins once',async()=>{
 const s=await session();
 try{
  assert.equal((await s.say('!старт','join')).ok,true);
  await s.setHero({player:{level:3},coins:300});
  assert.equal((await s.say('!взять Разведчик','take-1')).ok,true);
  assert.equal((await s.say('!пересобрать','free-respec')).ok,true);
  assert.equal((await s.say('!взять Разведчик','take-2')).ok,true);
  const first=await s.say('!пересобрать','paid-respec');
  assert.equal(first.ok,true,JSON.stringify(first));
  assert.equal(s.me().resources.coins,275);
  const replay=await s.say('!пересобрать','paid-respec');
  assert.equal(replay.ok,true);assert.equal(replay.code,first.code);assert.equal(replay.message,first.message);
  assert.equal(s.me().resources.coins,275);
  assert.equal(s.me().talents.respecs,2);
 }finally{await s.close();}
});

test('talents: !таланты replies with the free points line and the talent names',async()=>{
 const s=await session();
 try{
  assert.equal((await s.say('!старт','join')).ok,true);
  await s.setHero({player:{level:3}});
  const reply=await s.say('!таланты','list');
  const text=(reply.data?.textPages??[reply.message]).join('\n');
  assert.match(text,/свободно ◆ 2 из 2/u);
  assert.match(text,/Разведчик/u);
  assert.match(text,/Плечом к плечу/u);
 }finally{await s.close();}
});

test('talents: a defeat resets the run and drops talents and the respec count',async()=>{
 const s=await session();
 try{
  assert.equal((await s.say('!старт','join')).ok,true);
  await s.setHero({player:{level:3}});
  assert.equal((await s.say('!взять Разведчик','take')).ok,true);
  assert.equal((await s.say('!пересобрать','respec')).ok,true);
  assert.equal((await s.say('!взять Разведчик','take-after-respec')).ok,true);
  assert.equal(s.me().talents.taken.length,1);
  const lost=await s.adminRun('lose','lose');
  assert.equal(lost.ok,true,JSON.stringify(lost));
  const hero=s.me();
  assert.equal(hero.level,1);assert.deepEqual(hero.talents.taken,[]);assert.equal(hero.talents.respecs,0);assert.equal(hero.talents.points,0);
 }finally{await s.close();}
});
