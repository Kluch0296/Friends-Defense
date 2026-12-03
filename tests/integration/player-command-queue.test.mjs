import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {commitWorld,fixture,moduleAt} from '../helpers.mjs';

const {SQLiteStore}=await moduleAt('src/infrastructure/sqlite-store.ts');
const {createEngine,gameplayDomains}=await moduleAt('tests/foundation-exports.ts');
const {loadGameConfig}=await moduleAt('src/domain/config.ts');
const {parseRussianCommand}=await moduleAt('src/adapters/command-parser.ts');
const {formatCoordinate}=await moduleAt('src/shared/coordinates.ts');
const config=loadGameConfig(JSON.parse(readFileSync('config/game.json','utf8')));

async function start(t) {
 const filename=join(fixture(),'world.sqlite');
 let wall=1000000,mono=0,sequence=0,store,engine;
 const clock={wallNow:()=>wall,monotonicNow:()=>mono},domains=gameplayDomains();
 const open=async()=>{
  store=new SQLiteStore(filename);
  engine=await createEngine({store,config,clock,domains,testMode:true});
 };
 await open();
 t.after(()=>engine.close());
 const world=()=>store.load().checkpoint.world;
 const command=async(text,actor='hero')=>{
  const {width,height}=world().map;
  const parsed=parseRussianCommand(text,width,height);
  assert.ok('type' in parsed,JSON.stringify(parsed));
  wall+=300;
  const result=await engine.dispatch({kind:'simulator',actorId:'sim:'+actor,commandId:'sim:queue:'+ ++sequence,receivedWallMs:wall},parsed);
  assert.equal(result.ok,true,text+' '+JSON.stringify(result));
  return result;
 };
 const reopen=async edit=>{
  await engine.close();
  if(edit){
   const setup=new SQLiteStore(filename);
   try{
    const next=structuredClone(setup.load().checkpoint.world);
    edit(next);
    commitWorld(setup,next);
    setup.save('stage');
   }finally{setup.close();}
  }
  await open();
 };
 const until=async(predicate,label)=>{
  for(let i=0;i<1000;i++){
   const state=world();
   if(predicate(state))return state;
   wall+=50;
   mono+=50;
   await engine.advance(wall,mono);
   assert.equal(engine.adminSnapshot().admin.storageReady,true);
  }
  assert.fail(label);
 };
 await command('!старт');
 const result=await engine.dispatch({kind:'admin',actorId:'admin',commandId:'admin:queue-speed',receivedWallMs:wall},{type:'admin-time',speed:5});
 assert.equal(result.ok,true,result.message);
 return {command,reopen,until,world};
}

const arrived=(player,cell)=>player.position?.x===cell.x+.5&&player.position?.y===cell.y+.5;
const healEvents=(world)=>world.events.filter(event=>event.kind==='heal'&&event.sourceId===world.players[0].id);

test('queued healing waits for every repair, survives a reload mid-order, and finishes before shopping',async t=>{
 const f=await start(t);
 await f.command('!старт','ally');
 await f.command('!медик');
 const dose=config.tasks.healHp;
 await f.reopen(w=>{
  const [medic,ally]=w.players;
  medic.resources.medkits=3;
  ally.hp=ally.maxHp-dose*2-1;
  w.core.hp-=1;
  w.walls[0].hp-=config.tasks.repairHp.preparation+1;
 });
 await f.command('!ремонт');
 const repair=f.world().players[0].task.id;
 await f.command('!!лечить');
 await f.command('!!купить аптечка');
 assert.equal(f.world().players[0].task.id,repair,'enqueueing preserves the ongoing repair');
 assert.equal(healEvents(f.world()).length,0);

 let world=await f.until(w=>healEvents(w).length===1,'the first healing dose never completed');
 assert.equal(world.core.hp,world.core.maxHp);
 assert.equal(world.walls[0].hp,world.walls[0].maxHp);
 assert.equal(world.players[1].hp,world.players[1].maxHp-dose-1);
 assert.equal(world.players[0].resources.medkits+(world.players[0].task?.escrow?.medkits??0),2);
 const firstHeal=healEvents(world)[0].gameMs;
 await f.reopen();

 world=await f.until(w=>{
  const [medic,ally]=w.players;
  if(medic.task?.purchase)assert.equal(ally.hp,ally.maxHp,'shopping must wait through the final healing application');
  return medic.task?.purchase?.catalogId==='medkit';
 },'the queued shopping move never started');
 const doses=healEvents(world);
 assert.deepEqual(doses.map(event=>event.amount),[dose,dose,1]);
 assert.ok(doses[1].gameMs>=firstHeal+config.tasks.healGameMs);
 assert.ok(doses[2].gameMs>=doses[1].gameMs+config.tasks.healGameMs);
 assert.equal(world.players[0].resources.medkits,0);

 const shopCell=world.players[0].task.targetCell;
 world=await f.until(w=>w.players[0].resources.medkits===1,'the medkit was never purchased');
 assert.ok(arrived(world.players[0],shopCell));
 assert.equal(world.players[0].task,null);
 assert.equal(world.players[1].hp,world.players[1].maxHp);
});

test('finite orders take precedence over camp work and the latest queued camp order starts afterward',async t=>{
 const f=await start(t);
 await f.command('!руда');
 const mining=await f.until(w=>w.players[0].task?.kind==='mine','the hero never reached the mine');
 const entry=mining.map.entryCells[0];
 await f.command('!!тир');
 await f.command('!!медицина');
 await f.command('!!'+formatCoordinate(entry));
 assert.equal(f.world().players[0].task.kind,'mine');

 await f.until(w=>w.players[0].task?.kind==='move'&&w.players[0].task.targetCell.x===entry.x&&w.players[0].task.targetCell.y===entry.y,'the queued move never took precedence');
 await f.until(w=>{
  const hero=w.players[0];
  assert.notEqual(hero.campOrder?.skill,'shooting','the superseded camp order must never start');
  if(hero.campOrder?.skill!=='medicine')return false;
  assert.deepEqual(hero.anchor,entry,'the hero must finish moving before starting the camp order');
  return true;
 },'the latest camp order never started');

 await f.command('!!'+formatCoordinate(entry));
 await f.command('!!выносливость');
 const positionBeforeCancel=f.world().players[0].position;
 await f.command('!отмена');
 const cancelGameMs=f.world().gameMs;
 const canceled=await f.until(w=>w.gameMs>cancelGameMs+250,'the game did not advance after cancellation');
 assert.equal(canceled.players[0].campOrder,undefined);
 assert.equal(canceled.players[0].task,null);
 assert.deepEqual(canceled.players[0].position,positionBeforeCancel);
});

test('running out of medkits ends the healing order and releases the queued purchase',async t=>{
 const f=await start(t);
 await f.command('!старт','ally');
 await f.command('!медик');
 const dose=config.tasks.healHp;
 await f.reopen(w=>{
  const [medic,ally]=w.players;
  medic.resources.medkits=1;
  ally.hp=ally.maxHp-dose-1;
 });
 await f.command('!лечить');
 await f.command('!!купить аптечка');
 const world=await f.until(w=>w.players[0].task?.purchase?.catalogId==='medkit','shopping must start when the supply runs out');
 assert.deepEqual(healEvents(world).map(event=>event.amount),[dose]);
 assert.equal(world.players[0].resources.medkits,0);
 assert.equal(world.players[1].hp,world.players[1].maxHp-1);
});
