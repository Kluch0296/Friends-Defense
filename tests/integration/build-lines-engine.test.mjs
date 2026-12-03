// run28: a fort line through the real engine command path (Russian text, parser, engine.dispatch), then `!отмена` stops it.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {moduleAt,fixture,commitWorld as commitWorldBatch} from '../helpers.mjs';
const {SQLiteStore}=await moduleAt('src/infrastructure/sqlite-store.ts');
const {createEngine,gameplayDomains}=await moduleAt('tests/foundation-exports.ts');
const {loadGameConfig}=await moduleAt('src/domain/config.ts');
const {parseRussianCommand}=await moduleAt('src/adapters/command-parser.ts');
const {formatCoordinate}=await moduleAt('src/shared/coordinates.ts');
const {fortPlacementError}=await moduleAt('src/domain/home-defense.ts');
const {findHeroPath}=await moduleAt('src/domain/hero-path.ts');
const config=loadGameConfig(JSON.parse(readFileSync('config/game.json','utf8')));

// Free row run of n fort cells, reachable from origin (the same rule the fort command applies).
function freeRun(w,n,origin){
 for(let y=0;y<w.map.height;y++)for(let x=0;x+n<=w.map.width;x++){
  const cells=Array.from({length:n},(_,i)=>({x:x+i,y}));
  if(cells.every(c=>!(c.x===origin.x&&c.y===origin.y)&&!fortPlacementError(w,c)&&findHeroPath(w,w.map,origin,c)!==null))return cells;
 }
 assert.fail('no free run of cells');
}

test('!укрепление баррикада A-C through the engine builds forts in order; !отмена stops the line for good', {timeout:120000}, async()=>{
 const file=join(fixture(),'world.sqlite');let wall=1000000,mono=0,store=new SQLiteStore(file);const clock={wallNow:()=>wall,monotonicNow:()=>mono};
 let engine=await createEngine({store,config,clock,testMode:true,domains:gameplayDomains()});
 const say=(text,id)=>{const {width,height}=engine.publicSnapshot().map;const c=parseRussianCommand(text,width,height);assert.equal('code' in c&&!('type' in c),false,text);wall+=300;return engine.dispatch({kind:'simulator',actorId:'sim:a',commandId:'sim:'+id,receivedWallMs:wall},c);};
 const tick=async(k=1)=>{for(let i=0;i<k;i++){mono+=50;wall+=50;await engine.advance(wall,mono);}};
 const snap=()=>engine.publicSnapshot();
 assert.equal((await say('!старт','join')).ok,true);
 // Put the one hero on the home map in a preparation phase (forts are allowed there; hero defense with no enemies would end as a victory at once) with enough resources (the same setup the unit test uses, through a durable edit).
 await engine.close();
 {const s=new SQLiteStore(file);try{const loaded=s.load(),w=structuredClone(loaded.checkpoint.world),p=w.players[0];
  w.phase='preparation';w.phaseId='phase_line_engine';w.phaseStartedGameMs=w.gameMs;w.phaseDueGameMs=w.gameMs+config.phases.preparationGameMs;w.map=structuredClone(w.homeMap);w.map.kind='outpost';
  w.enemies=[];w.leaks=[];w.forts=[];
  const origin=w.map.entryCells[0];p.deployed=true;p.joined=true;p.lifeState='alive';p.deployedMapId=w.map.id;p.position={x:origin.x+.5,y:origin.y+.5};p.anchor={...origin};p.defenseAnchor={...origin};p.task=null;p.resources={coins:2000,ore:200,medkits:0};
  commitWorldBatch(s,w,{expectedRevision:loaded.checkpoint.revision,custodyInserts:[]});s.save('stage');}finally{s.close();}}
 store=new SQLiteStore(file);engine=await createEngine({store,config,clock,testMode:true,domains:gameplayDomains()});
 const world=()=>store.load().checkpoint.world;
 const w0=world();
 const cells=freeRun(w0,3,w0.map.entryCells[0]);
 const line='!укрепление баррикада '+formatCoordinate(cells[0])+'-'+formatCoordinate(cells[2]);

 const started=await say(line,'line');
 assert.equal(started.ok,true,JSON.stringify(started));
 assert.match(started.message,/Ряд строительства: Баррикада/u);
 assert.ok(world().players[0].buildOrder,'the order is stored');
 assert.equal(world().players[0].buildOrder.cells.length,2);

 // Advance until the first fort stands; the engine keeps saving and publishing while the order is live.
 for(let i=0;i<1500&&snap().forts.length<1;i++)await tick();
 assert.ok(snap().forts.length>=1,"the first fort is built");
 const status=await say('!статус','status');
 assert.equal(status.ok,true,JSON.stringify(status));
 assert.ok(world().players[0].buildOrder||world().forts.length===3,'the order still lives or the line is done');

 // Stop the line; the fort in progress is cancelled and nothing new may start.
 const cancel=await say('!отмена','cancel');
 assert.equal(cancel.ok,true,JSON.stringify(cancel));
 assert.equal(world().players[0].buildOrder,undefined,'the cancel removes the order');
 const forts=snap().forts.length;
 assert.ok(forts<3,'fewer than three forts stand');
 await tick(Math.ceil(2*config.construction.fortGameMs/50));
 assert.equal(snap().forts.length,forts,'no further forts appear after two fort durations');
 assert.equal(world().players[0].buildOrder,undefined);
 await engine.close();
});
