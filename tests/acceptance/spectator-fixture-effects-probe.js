// One-off local WS/HTTP probe for the opt-in synthetic fixture mode.
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import {moduleAt} from '../helpers.mjs';

const base=(process.argv[2]??'http://127.0.0.1:18161').replace(/\/$/,'');
const streamUrl=`${base.replace(/^http/,'ws')}/api/stream`;
const [{EffectBuffer},{isPublicSnapshot}]=await Promise.all([
 moduleAt('web/effects.ts'),moduleAt('src/shared/validation.ts'),
]);
const frameFrom=message=>{
 const body=JSON.parse(message.toString());
 assert.equal(body.type,'snapshot');
 return body.snapshot;
};
const connectFirstFrame=()=>new Promise((resolve,reject)=>{
 const ws=new WebSocket(streamUrl);let settled=false;
 const timeout=setTimeout(()=>{ws.terminate();if(!settled)reject(new Error('fixture_first_frame_timeout'));},3000);
 ws.on('error',error=>{if(!settled){settled=true;clearTimeout(timeout);reject(error);}});
 ws.once('message',raw=>{settled=true;clearTimeout(timeout);ws.on('error',()=>{});resolve({ws,snapshot:frameFrom(raw)});});
});

const homeResponse=await fetch(`${base}/fixture/home`);
assert.equal(homeResponse.status,200);
assert.equal(homeResponse.headers.get('x-spectator-fixture-mode'),'synthetic-effects');
const home=await (await fetch(`${base}/api/snapshot`)).json();
assert.equal(isPublicSnapshot(home),true,'opt-in home frame passes the production public validator');
const ira=home.players.find(player=>player.id==='p_hero');
assert.equal(ira.inventory[0]?.id,'fixture_personal_ira');
assert.equal(ira.rescuedItems[0]?.id,'fixture_rescued_maxim');
assert.equal(ira.rescuedItems[0]?.ownerId,'p_off');
assert.equal(ira.rescuedItems[0]?.ownerName,'Максим');
assert.equal(ira.storedItems[0]?.id,'fixture_stored_ira');
const hospitalized=home.players.find(player=>player.lifeState==='hospitalized');
assert.equal(hospitalized.hp,0);
assert.equal(hospitalized.deployed,false);
assert.equal(hospitalized.position,null);
assert.equal(home.paused,true,'home life/inventory illustration stays on a static paused clock');
const locations=[...home.players.flatMap(player=>[...player.inventory,...player.rescuedItems,...player.storedItems]),...home.bags.flatMap(bag=>bag.items)].map(item=>item.id);
assert.equal(new Set(locations).size,locations.length,'item IDs are unique across inventory, rescued, storage, and bags');

// A route reset is a real transport boundary: the old socket closes with1001 and
// the replacement stream starts a fresh epoch with empty event history.
const firstHome=await connectFirstFrame();
assert.equal(isPublicSnapshot(firstHome.snapshot),true);
const homeEpoch=firstHome.snapshot.sessionEpoch;
const homeClosed=new Promise((resolve,reject)=>{
 const timer=setTimeout(()=>reject(new Error('route_reset_close_timeout')),3000);
 firstHome.ws.once('close',(code,reason)=>{clearTimeout(timer);resolve({code,reason:reason.toString()});});
});
assert.equal((await fetch(`${base}/fixture/td`)).status,200);
const homeClose=await homeClosed;
assert.equal(homeClose.code,1001,'route change closes the old fixture stream with a normal reset code');
const firstTd=await connectFirstFrame();
assert.equal(isPublicSnapshot(firstTd.snapshot),true);
assert.notEqual(firstTd.snapshot.sessionEpoch,homeEpoch);
assert.equal(firstTd.snapshot.events.length,0,'new TD epoch starts without historic FX');

const buffer=new EffectBuffer();
buffer.accept(firstTd.snapshot);
const uniqueEvents=new Map();
const arrivalOrder=[];
const construction={started:false,start:null,decreased:false,completed:false,starts:0};
const upgrade={started:false,start:null,level:null,decreased:false,completed:false,starts:0};
let previousSeq=firstTd.snapshot.seq,previousWall=firstTd.snapshot.serverWallMs;
let latestSnapshot=firstTd.snapshot;
const initialIds=new Set(firstTd.snapshot.events.map(event=>event.id));
assert.equal(firstTd.snapshot.events.length,0);
let resetClose=null;
await new Promise((resolve,reject)=>{
 const timeout=setTimeout(()=>firstTd.ws.close(4000,'probe timeout'),18000);
 firstTd.ws.on('close',(code,reason)=>{
  clearTimeout(timeout);
  if(code!==1001)reject(new Error(`unexpected fixture reset close ${code} ${reason.toString()}`));
  else{resetClose={code,reason:reason.toString()};resolve();}
 });
 firstTd.ws.on('message',raw=>{
  try{
   const snapshot=frameFrom(raw);
   assert.equal(isPublicSnapshot(snapshot),true,'every observed frame passes the production public validator');
   assert.equal(snapshot.sessionEpoch,firstTd.snapshot.sessionEpoch,'epoch remains stable until its published reset');
   assert.ok(snapshot.seq>previousSeq,'sequence increases on every publication within an epoch');
   assert.ok(snapshot.serverWallMs>previousWall,'server wall time increases on every publication');
   previousSeq=snapshot.seq;previousWall=snapshot.serverWallMs;latestSnapshot=snapshot;
   const trap=snapshot.towers.find(tower=>tower.id==='tower_trap');
   const frost=snapshot.towers.find(tower=>tower.id==='tower_frost');
   if(construction.started){if(trap.constructionRemainingGameMs===null)construction.completed=true;else if(trap.constructionRemainingGameMs<construction.start)construction.decreased=true;}
   if(upgrade.started){if(frost.upgradeRemainingGameMs===null&&frost.level>upgrade.level)upgrade.completed=true;else if(frost.upgradeRemainingGameMs!==null&&frost.upgradeRemainingGameMs<upgrade.start)upgrade.decreased=true;}
   assert.ok(snapshot.events.length<=32,'event ring stays bounded');
   assert.equal(new Set(snapshot.events.map(event=>event.id)).size,snapshot.events.length,'event ring contains unique IDs');
   for(const id of initialIds)assert.ok(snapshot.events.some(event=>event.id===id),'no existing event is dropped before bounded capacity');
   buffer.accept(snapshot);
   const active=new Map(buffer.active(snapshot.serverWallMs).map(effect=>[effect.id,effect]));
   for(const event of snapshot.events){
    if(uniqueEvents.has(event.id))continue;
    uniqueEvents.set(event.id,event);arrivalOrder.push(event);
    const shown=active.get(event.id);
    assert.ok(shown,`new effect ${event.kind} is admitted without changing renderer timing; id=${event.id} source=${event.sourceId} target=${event.targetId} ageMs=${snapshot.serverWallMs-event.wallMs} seq=${snapshot.seq} activeIds=${[...active.keys()].join(',')}`);
    const durationByKind={shot:160,hit:110,heal:220,build:180};
    assert.equal(shown.durationMs,durationByKind[event.kind],'effect uses its renderer-declared duration');
    assert.match(event.text,/^ДЕМО:/,'synthetic intent is visible in event text');
    if(event.sourceId==='tower_fire')assert.equal(shown.sourceKind,'fire');
    if(event.sourceId==='tower_frost')assert.equal(shown.sourceKind,'frost');
    if(event.targetId==='tower_trap'){
     assert.ok(trap.constructionRemainingGameMs!==null,'build event publishes active construction state');
     construction.started=true;construction.start=trap.constructionRemainingGameMs;construction.starts++;
    }
    if(event.targetId==='tower_frost'&&event.kind==='build'){
     assert.ok(frost.upgradeRemainingGameMs!==null,'upgrade event publishes active upgrade state');
     upgrade.started=true;upgrade.start=frost.upgradeRemainingGameMs;upgrade.level=frost.level;upgrade.starts++;
    }
   }
  }catch(error){clearTimeout(timeout);firstTd.ws.close();reject(error);}
 });
});
assert.equal(resetClose.code,1001,'level3 completion resets the fixture epoch through a normal stream close');
assert.ok(arrivalOrder.length>=14,'at least two complete seven-event FX cycles were observed before reset');
const expected=[
 ['shot','tower_fire','enemy_runner'],['shot','tower_frost','enemy_fighter'],['shot','p_hero','enemy_brute'],
 ['hit','p_hero','enemy_frost-resistant'],['heal','p_hero','p_hero'],['build','p_hero','tower_trap'],['build','p_hero','tower_frost'],
];
assert.deepEqual(arrivalOrder.slice(0,14).map(({kind,sourceId,targetId})=>[kind,sourceId,targetId]),[...expected,...expected],'two complete effect cycles use the declared source and target actors');
assert.equal(new Set(arrivalOrder.map(event=>event.id)).size,arrivalOrder.length,'every observed event has a fresh ID');
assert.ok(construction.decreased,'construction countdown decreases across successive published frames');
assert.ok(construction.completed,'construction countdown reaches completion');
assert.ok(construction.starts>=2,'a later build cycle starts after the previous one completes');
assert.ok(upgrade.decreased,'upgrade countdown decreases across successive published frames');
assert.ok(upgrade.completed,'upgrade completes and advances the tower level');
assert.ok(upgrade.starts>=2,'a later upgrade cycle starts with the newly advanced level');
const lastEvent=arrivalOrder[13];
const durationByKind={shot:160,hit:110,heal:220,build:180};
assert.equal(buffer.active(lastEvent.wallMs+durationByKind[lastEvent.kind]+1).some(effect=>effect.id===lastEvent.id),false,'effect expires after its existing presentation duration');

// Reconnect through the existing EffectBuffer after the server closes the level3 epoch.
const reconnected=await connectFirstFrame();
assert.equal(isPublicSnapshot(reconnected.snapshot),true);
assert.notEqual(reconnected.snapshot.sessionEpoch,latestSnapshot.sessionEpoch,'reset starts a fresh session epoch');
assert.equal(reconnected.snapshot.events.length,0,'reconnected epoch seeds empty history instead of replaying FX');
buffer.accept(reconnected.snapshot);
assert.equal(buffer.active(reconnected.snapshot.serverWallMs).length,0,'no old effect is replayed across epoch reset');
reconnected.ws.close(1000,'probe complete');
console.log(JSON.stringify({mode:'synthetic-effects',preResetFrames:previousSeq-firstTd.snapshot.seq,uniqueEvents:arrivalOrder.length,cycles:2,ringMax:32,routeResetClose:homeClose.code,level3ResetClose:resetClose.code,reconnectedEpoch:true,publicValidation:true,monotonicSeqAndWall:true,inventorySections:true,constructionCompletion:true,upgradeCompletion:true,effectBufferAdmission:true,noReplay:true}));
