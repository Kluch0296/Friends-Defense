import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {fixture,environment,waitFor,root,moduleAt,commitWorld} from '../helpers.mjs';
import {port,adminActivity} from './production-harness.mjs';
const {wallNearCore}=await moduleAt('src/domain/home-defense.ts');

const {SQLiteStore}=await moduleAt('src/infrastructure/sqlite-store.ts');
const {createEngine,gameplayDomains}=await moduleAt('tests/foundation-exports.ts');
const {loadGameConfig}=await moduleAt('src/domain/config.ts');
const {validateWorld}=await moduleAt('src/domain/state.ts');
const {isWalkable}=await moduleAt('src/domain/map.ts');
const {formatCoordinate}=await moduleAt('src/shared/coordinates.ts');
const snapshot=async url=>(await fetch(url+'/api/snapshot',{signal:AbortSignal.timeout(5000)})).json();
const worldAt=file=>{const db=new DatabaseSync(file,{readOnly:true});try{return JSON.parse(db.prepare('SELECT json FROM world WHERE id=1').get().json);}finally{db.close();}};
const custodyAt=(file,itemId)=>{const db=new DatabaseSync(file,{readOnly:true});try{return db.prepare('SELECT json FROM custody_events WHERE itemId=? ORDER BY rowid').all(itemId).map(x=>JSON.parse(x.json));}finally{db.close();}};
const command=(file,actor,receipt,value)=>new Promise((resolve,reject)=>{const child=spawn(process.execPath,['scripts/simulate.mjs','--config-env='+file,'--actor='+actor,'--receipt='+receipt,'--command='+value],{cwd:root,windowsHide:true}),chunks=[];child.stdout.on('data',data=>chunks.push(data));child.stderr.on('data',data=>chunks.push(data));child.once('error',reject);child.once('close',code=>{const line=Buffer.concat(chunks).toString('utf8').split(/\r?\n/u)[0];try{const result=JSON.parse(line);if(code!==0)reject(new Error('simulator exit '+code+': '+line));else resolve(result);}catch{reject(new Error('invalid simulator response: '+line));}});});
function lane(map,wall){for(const {x,y}of map.walkable){if(y<1||y>=wall.y-3)continue;let ok=true;for(let dx=0;dx<4;dx++)if(!isWalkable(map,{x:x+dx,y})||!isWalkable(map,{x:x+dx,y:y-1}))ok=false;if(ok)return{L:{x,y},M:{x:x+1,y},R:{x:x+2,y},UM:{x:x+1,y:y-1}};}throw new Error('no walkable HD lane');}
const center=c=>({x:c.x+.5,y:c.y+.5});

test('production simulator pickup, revive preservation, hospitalization, second pickup, deferred leave and restart conserve named gear',{timeout:180000},async()=>{
 const dir=fixture(),dist=join(dir,'isolated','dist');mkdirSync(dist,{recursive:true});
 const {cpSync}=await import('node:fs');cpSync(join(root,'dist'),dist,{recursive:true});
 const gamePath=join(dist,'config','game.json'),config=loadGameConfig(JSON.parse(readFileSync(gamePath,'utf8'))),p=await port(),env=environment(dir,p),url='http://127.0.0.1:'+p,dbFile=join(dir,'world.sqlite'),access=join(dir,'synthetic-access.json');writeFileSync(access,'{"allowedUserIds":[]}\n');
 let wall=Date.now(),mono=0,store=new SQLiteStore(dbFile),engine=await createEngine({store,config,clock:{wallNow:()=>wall,monotonicNow:()=>mono},testMode:true,domains:gameplayDomains()});
 const seedDispatch=(command,id,actor)=>engine.dispatch({kind:'simulator',actorId:'sim:'+actor,commandId:'sim:'+id,receivedWallMs:wall},command);
 for(const name of ['A','B','C'])assert.equal((await seedDispatch({type:'join',displayName:name},'seed-join-'+name,name)).ok,true);
 const loaded=store.load(),w=structuredClone(loaded.checkpoint.world);w.map={...structuredClone(w.homeMap),kind:'outpost'};w.phase='hero-defense';w.phaseId='phase_production_gear';w.phaseStartedGameMs=w.gameMs;w.phaseDueGameMs=null;w.speed=5;w.bags=[];
 const cells=lane(w.map,wallNearCore(w).cell),A=w.players.find(x=>x.name==='A'),B=w.players.find(x=>x.name==='B'),C=w.players.find(x=>x.name==='C'),owners=[B,C];for(const hero of w.players){const cell=hero===A?cells.M:hero===B?cells.UM:w.map.walkable.find(c=>Math.hypot(c.x-cells.M.x,c.y-cells.M.y)>12);hero.deployed=true;hero.deployedMapId=w.map.id;hero.position=center(cell);hero.anchor={...cell};hero.defenseAnchor={...cell};hero.task=null;}
 // One hit must wound at any run level: with the 9.3 level step of 40, shooting ranks earned while firing can lift the hero to level 2 before the hit.
 const hold={id:'enemy_synthetic_hold',kind:'runner',position:center(cells.R),hp:1_000_000,maxHp:1_000_000,routeId:'hd-main',damage:config.starter.hp+config.progression.hpPerLevel*config.progression.levelCap,speedCellsPerGameSecond:0.001,attackIntervalGameMs:90000,attackRangeCells:1.01,resistances:[],routeProgress:0,targetId:null,effects:[]};w.enemies=[hold];w.counters['hd_enemy_'+hold.id]=w.gameMs+90000;
 const sourceItems=[{id:'named_rifle_B',owner:owners[0].id,catalogId:'rifle',condition:73},{id:'named_armor_C',owner:owners[1].id,catalogId:'armor',condition:64}],seedCustody=[];
 for(const spec of sourceItems){const bag={id:'bag_'+spec.id,ownerId:spec.owner,ownerName:owners.find(x=>x.id===spec.owner).name,cell:{...cells.M},battleId:w.phaseId},item={id:spec.id,ownerId:spec.owner,catalogId:spec.catalogId,condition:spec.condition,starter:false,location:{kind:'bag',bagId:bag.id,battleId:w.phaseId}};w.bags.push(bag);w.items.push(item);seedCustody.push({id:'fixture_'+spec.id,itemId:item.id,ownerId:item.ownerId,from:null,to:structuredClone(item.location),actorId:item.ownerId,cause:'synthetic-production-fixture',gameMs:w.gameMs,wallMs:w.lastObservedWallMs});}
 validateWorld(w,config);commitWorld(store,w,{expectedRevision:loaded.checkpoint.revision,custodyInserts:seedCustody});store.save('stage');await engine.close();store.close();
 let instance;const launch=()=>{const child=spawn(process.execPath,[join(dist,'main.js'),'--config-env='+env,'--discord-access-file='+access,'--discord-register-timeout-ms=60000','--trusted-simulator'],{cwd:root,windowsHide:true,env:{...process.env,DISCORD_TOKEN:'',ADMIN_TOKEN:''}});let log='';child.stdout.on('data',d=>log+=d);child.stderr.on('data',d=>log+=d);return{child,log:()=>log};};
 const stop=async()=>{if(instance&&instance.child.exitCode===null&&instance.child.signalCode===null){instance.child.kill('SIGKILL');await once(instance.child,'exit');}};
 const ready=async()=>await waitFor(async()=>{if(instance.child.exitCode!==null||instance.child.signalCode!==null)throw new Error('production exited: '+instance.log().slice(-2500));return(await(await fetch(url+'/api/health')).json()).ready;},45000);
 const cli=(actor,receipt,value)=>command(env,actor,receipt,value).catch(error=>{throw new Error(receipt+' '+value+': '+error.message+'; process='+instance?.child.exitCode+'/'+instance?.child.signalCode+'; log='+instance?.log().slice(-2500));});
 const restart=async()=>{await stop();instance=launch();await ready();};
 try{
  instance=launch();await ready();const initial=await snapshot(url);assert.equal(initial.run.phase,'hero-defense');assert.equal(initial.bags.length,2);
  for(const item of sourceItems){const bag=initial.bags.find(b=>b.items.some(i=>i.id===item.id));assert.ok(bag);const result=await cli('A','pickup-'+item.id,'!подобрать '+bag.id);assert.equal(result.code,'BAG_PICKED_UP',JSON.stringify(result));}
  let frame=await snapshot(url),A=frame.players.find(x=>x.name==='A'),B=frame.players.find(x=>x.name==='B');assert.deepEqual(A.rescuedItems.map(i=>i.id).sort(),sourceItems.map(i=>i.id).sort());assert.ok(frame.players.find(x=>x.id===A.id).rescuedItems.every(i=>!i.usable));
  await waitFor(async()=>{const s=await snapshot(url);return s.players.find(x=>x.id===A.id)?.lifeState==='wounded'&&s.events.some(e=>e.kind==='wound'&&e.targetId===A.id)?s:null;},30000);
  const move=await cli('B','move-to-revive','!'+formatCoordinate(cells.M));assert.ok(['MOVING','ALREADY_THERE'].includes(move.code),JSON.stringify(move));
  await waitFor(async()=>{const s=await snapshot(url),b=s.players.find(x=>x.id===B.id);return b?.position&&Math.floor(b.position.x)===cells.M.x&&Math.floor(b.position.y)===cells.M.y?s:null;},5000);
  const active=await adminActivity(url,'active',{playerId:B.id,requestId:'reviver-active'});assert.equal(active.code,'ADMIN_PLAYER_ACTIVITY',JSON.stringify(active));const preRevive=await snapshot(url),pA=preRevive.players.find(x=>x.id===A.id),pB=preRevive.players.find(x=>x.id===B.id);assert.ok(Math.hypot(pA.position.x-pB.position.x,pA.position.y-pB.position.y)<=1,JSON.stringify({pA:{position:pA.position,lifeState:pA.lifeState},pB:{position:pB.position,lifeState:pB.lifeState},cells}));
  const revived=await cli('B','revive-A','!помочь '+A.id);assert.equal(revived.code,'TASK_STARTED',JSON.stringify({revived,players:(await snapshot(url)).players.map(p=>({id:p.id,name:p.name,position:p.position,lifeState:p.lifeState}))}));
  await waitFor(async()=>{const s=await snapshot(url);return s.stats.revives>=1&&s.events.some(e=>e.kind==='revive'&&e.targetId===A.id)?s:null;},10000);
  frame=await snapshot(url);A=frame.players.find(x=>x.id===A.id);assert.deepEqual(A.rescuedItems.map(i=>i.id).sort(),sourceItems.map(i=>i.id).sort());/* 8.3a T4: mid-stage state is observed in the public cargo; the saved custody rows below keep each rescued location and battle */for(const item of sourceItems)assert.ok(A.rescuedItems.some(i=>i.id===item.id),item.id+' is rescued by A after the revive');
  const retreat=await cli('B','reviver-return-to-UM','!'+formatCoordinate(cells.UM));assert.ok(['MOVING','ALREADY_THERE'].includes(retreat.code),JSON.stringify(retreat));await waitFor(async()=>{const s=await snapshot(url),b=s.players.find(x=>x.id===B.id);return b?.position&&Math.floor(b.position.x)===cells.UM.x&&Math.floor(b.position.y)===cells.UM.y?s:null;},5000);
  const firstWoundGameMs=frame.events.find(e=>e.kind==='wound'&&e.targetId===A.id)?.gameMs;
  await waitFor(async()=>{const s=await snapshot(url);return s.players.find(x=>x.id===A.id)?.lifeState==='wounded'&&s.events.some(e=>e.kind==='wound'&&e.targetId===A.id&&e.gameMs>firstWoundGameMs)?s:null;},40000);
  const secondWound=await snapshot(url),secondWoundEvent=secondWound.events.filter(e=>e.kind==='wound'&&e.targetId===A.id).at(-1);assert.ok(secondWoundEvent.gameMs>firstWoundGameMs);
  await waitFor(async()=>{const s=await snapshot(url);return s.players.find(x=>x.id===A.id)?.lifeState==='hospitalized'?s:null;},30000);
  frame=await snapshot(url);const hospitalPlayer=frame.players.find(x=>x.id===A.id);assert.ok(hospitalPlayer?.hospitalRemainingWallMs!==null);assert.ok(frame.gameMs>=secondWoundEvent.gameMs+config.injury.bleedGameMs,'hospital admission follows the full configured 45-game-second bleed after the second real damage event');assert.equal(frame.players.find(x=>x.id===A.id).rescuedItems.length,0);assert.equal(frame.bags.filter(b=>b.items.some(i=>sourceItems.some(x=>x.id===i.id))).length,2);
  /* run25 fix: the hold enemy stands on R and hits any living hero in range as soon as its cooldown is due, so its cooldown is 90 game s: the second wound lands at +90 s, hospitalization at +45 s more, and B picks the bags from M (one cell from R, where A drifts and dies) before the next attack at +180 s */
  const approachBag=await cli('B','approach-redropped-bags','!'+formatCoordinate(cells.M));assert.ok(['MOVING','ALREADY_THERE'].includes(approachBag.code),JSON.stringify(approachBag));await waitFor(async()=>{const s=await snapshot(url),b=s.players.find(x=>x.id===B.id);return b?.position&&Math.floor(b.position.x)===cells.M.x&&Math.floor(b.position.y)===cells.M.y&&Math.hypot(b.position.x-(cells.R.x+.5),b.position.y-(cells.R.y+.5))<=1+1e-9?s:null;},10000);
  console.error('DBG',JSON.stringify({bags:frame.bags.map(b=>b.cell),B:frame.players.find(x=>x.name==='B').position,A:frame.players.find(x=>x.name==='A').position,cells}));
  for(const item of sourceItems){const bag=frame.bags.find(b=>b.items.some(i=>i.id===item.id));const result=await cli('B','second-pick-'+item.id,'!подобрать '+bag.id);assert.equal(result.code,'BAG_PICKED_UP',JSON.stringify(result));}
  frame=await snapshot(url);B=frame.players.find(x=>x.name==='B');assert.deepEqual(B.rescuedItems.map(i=>i.id).sort(),sourceItems.map(i=>i.id).sort());
  // Keep the public pre-leave witness in memory until every production and restart assertion succeeds.
  const publicWitness=JSON.stringify(frame,null,2)+'\n';
  const left=await cli('B','leave-B','!выйти');
  assert.equal(left.code,'LEAVE_SCHEDULED',JSON.stringify(left));
  frame=await snapshot(url);
  assert.deepEqual(frame.players.find(x=>x.id===B.id).rescuedItems.map(i=>i.id).sort(),sourceItems.map(i=>i.id).sort());
  assert.ok(frame.bags.every(b=>b.items.every(i=>!sourceItems.some(x=>x.id===i.id))));
  // The pause save writes the queued departure and custody before the simulated crash.
  for(const hero of frame.players)await adminActivity(url,'manual-passive',{playerId:hero.id,requestId:'save-pause-'+hero.name});await waitFor(async()=>{const s=await snapshot(url);return s.pauseReasons.includes('no-active-players')?s:null;},5000);
  const beforeRestart=worldAt(dbFile);
  assert.equal(beforeRestart.players.find(x=>x.id===B.id).leavePending,true);
  for(const item of sourceItems){
   const rows=custodyAt(dbFile,item.id);
   assert.deepEqual(rows.map(r=>r.to.kind),['bag','rescued','bag','rescued']);
   assert.equal(rows.at(-1).to.battleId,'phase_production_gear');
   assert.equal(rows.at(-1).to.carrierId,B.id);
   assert.equal(rows.at(-1).ownerId,item.owner);
  }
  await restart();
  frame=await snapshot(url);
  assert.deepEqual(frame.players.find(x=>x.id===B.id).rescuedItems.map(i=>i.id).sort(),sourceItems.map(i=>i.id).sort());
  assert.ok(frame.bags.every(b=>b.items.every(i=>!sourceItems.some(x=>x.id===i.id))));
  const restored=worldAt(dbFile).players.find(x=>x.id===B.id);
  assert.equal(restored.deployed,true);
  assert.equal(restored.leavePending,true);
  writeFileSync(join(dir,'synthetic-public-carrier-bag-snapshot.json'),publicWitness);
 }finally{await stop();}
});
