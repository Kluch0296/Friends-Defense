import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {cpSync,mkdirSync,readFileSync,symlinkSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {fixture,environment,root,secret,moduleAt,commitWorld} from '../helpers.mjs';
import {port,send,ready,crash,adminActivity} from './production-harness.mjs';
const {wallNearCore}=await moduleAt('src/domain/home-defense.ts');

const {SQLiteStore}=await moduleAt('src/infrastructure/sqlite-store.ts');
const {createEngine,gameplayDomains}=await moduleAt('tests/foundation-exports.ts');
const {loadGameConfig}=await moduleAt('src/domain/config.ts');
const {validateWorld}=await moduleAt('src/domain/state.ts');
const {isWalkable}=await moduleAt('src/domain/map.ts');
const center=c=>({x:c.x+.5,y:c.y+.5});
function lane(map,wall){for(const {x,y} of map.walkable){if(y<1||y>=wall.y-3)continue;let ok=true;for(let dx=0;dx<4;dx++)if(!isWalkable(map,{x:x+dx,y})||!isWalkable(map,{x:x+dx,y:y-1}))ok=false;if(ok)return {L:{x,y},M:{x:x+1,y},R:{x:x+2,y}};}throw new Error('no walkable production lane');}
const snapshot=async url=>(await fetch(url+'/api/snapshot',{signal:AbortSignal.timeout(5000)})).json();
const readWorld=file=>{const db=new DatabaseSync(file,{readOnly:true});try{return JSON.parse(db.prepare('SELECT json FROM world WHERE id=1').get().json);}finally{db.close();}};
const custody=(file,itemId)=>{const db=new DatabaseSync(file,{readOnly:true});try{return db.prepare('SELECT json FROM custody_events WHERE itemId=? ORDER BY rowid').all(itemId).map(r=>JSON.parse(r.json));}finally{db.close();}};

test('compiled production server runs real wound, bleed, bag pickup, foreign denial, crash restore and public snapshot checks',{timeout:120000},async()=>{
 const dir=fixture(),dist=join(dir,'isolated','dist');mkdirSync(dist,{recursive:true});cpSync(join(root,'dist'),dist,{recursive:true});symlinkSync(join(root,'node_modules'),join(dir,'node_modules'),'junction');
 const cfg=loadGameConfig(JSON.parse(readFileSync(join(dist,'config','game.json'),'utf8'))),portNumber=await port(),env=environment(dir,portNumber),access=join(dir,'synthetic-access.json'),url='http://127.0.0.1:'+portNumber,dbFile=join(dir,'world.sqlite');writeFileSync(access,'{"allowedUserIds":[]}\n');
 let wall=Date.now(),mono=0,store=new SQLiteStore(dbFile),engine=await createEngine({store,config:cfg,clock:{wallNow:()=>wall,monotonicNow:()=>mono},testMode:true,domains:gameplayDomains()});
 const seed=(command,id,actor)=>engine.dispatch({kind:'simulator',actorId:'sim:'+actor,commandId:'sim:'+id,receivedWallMs:wall},command);
 for(const name of ['Owner','Carrier'])assert.equal((await seed({type:'join',displayName:name},'join-'+name,name)).ok,true);
 const loaded=store.load(),w=structuredClone(loaded.checkpoint.world);w.map=structuredClone(w.homeMap);w.map.kind='outpost';w.phase='hero-defense';w.phaseId='phase_medical_gear_production';w.phaseStartedGameMs=w.gameMs;w.phaseDueGameMs=null;w.speed=5;
 const cells=lane(w.map,wallNearCore(w).cell),owner=w.players.find(p=>p.name==='Owner'),carrier=w.players.find(p=>p.name==='Carrier');
 for(const [p,c] of [[owner,cells.M],[carrier,cells.L]]){p.deployed=true;p.deployedMapId=w.map.id;p.position=center(c);p.anchor={...c};p.defenseAnchor={...c};p.task=null;}
 w.enemies=[{id:'production_real_enemy',kind:'runner',position:center(cells.R),hp:1_000_000,maxHp:1_000_000,routeId:'hd-main',damage:1000,speedCellsPerGameSecond:.001,attackIntervalGameMs:1000,attackRangeCells:1.2,resistances:[],routeProgress:0,targetId:null,effects:[]}];validateWorld(w,cfg);
 commitWorld(store,w,{expectedRevision:loaded.checkpoint.revision});store.save('stage');await engine.close();store.close();
 const launch=()=>{const child=spawn(process.execPath,[join(dist,'main.js'),'--config-env='+env,'--discord-access-file='+access,'--discord-register-timeout-ms=60000','--trusted-simulator'],{cwd:root,windowsHide:true,env:{...process.env,DISCORD_TOKEN:'',ADMIN_TOKEN:''}});let log='';child.stdout.on('data',d=>log+=d);child.stderr.on('data',d=>log+=d);return {child,log:()=>log};};
 let instance=launch();const stop=async()=>{if(instance.child.exitCode===null&&instance.child.signalCode===null){await crash(instance);}};
 const awaitState=async(predicate,timeout)=>{const end=Date.now()+timeout;while(Date.now()<end){const current=await snapshot(url);if(predicate(current))return current;await new Promise(r=>setTimeout(r,100));}throw new Error('production state timeout; '+instance.log().slice(-2000));};
 try{
  await ready(instance,url);let frame=await snapshot(url);assert.equal(frame.run.phase,'hero-defense');assert.deepEqual(frame.players.map(p=>p.name).sort(),['Carrier','Owner']);
  frame=await awaitState(s=>s.players.find(p=>p.name==='Owner')?.lifeState==='wounded',15000);const ownerId=frame.players.find(p=>p.name==='Owner').id;assert.ok(frame.events.some(e=>e.kind==='wound'&&e.targetId===ownerId));
  frame=await awaitState(s=>s.players.find(p=>p.id===ownerId)?.lifeState==='hospitalized',30000);const bag=frame.bags.find(b=>b.ownerId===ownerId);assert.ok(bag,'real bleed-out creates owner bag');const itemIds=bag.items.map(i=>i.id);assert.ok(itemIds.length>0);/* 8.3a T4: the mid-stage bleed-out is observed in the public frame; the saved world is read after the pause save below */assert.ok(frame.gameMs>=frame.events.filter(e=>e.kind==='wound'&&e.targetId===ownerId).at(-1).gameMs+cfg.injury.bleedGameMs);for(const id of itemIds)assert.ok(bag.items.some(i=>i.id===id));let persisted;
  const picked=await send(dir,{actor:'Carrier',receipt:'production-pick',command:'!подобрать '+bag.id,token:secret});assert.equal(picked.code,'BAG_PICKED_UP',JSON.stringify(picked));frame=await snapshot(url);const carrierView=frame.players.find(p=>p.name==='Carrier');assert.deepEqual(carrierView.rescuedItems.map(i=>i.id),itemIds);
  const denial=await send(dir,{actor:'Carrier',receipt:'production-foreign-equip',command:'!экипировать '+itemIds[0],token:secret});assert.equal(denial.code,'FOREIGN_ITEM',JSON.stringify(denial));
  // 8.3a T3: both heroes go passive, the pause save writes the world and custody rows before they are read and before the crash.
  for(const actor of ['Owner','Carrier']){const paused=await adminActivity(url,'manual-passive',{name:actor,requestId:'production-save-pause-'+actor});assert.equal(paused.code,'ADMIN_PLAYER_ACTIVITY',JSON.stringify(paused));}
  await awaitState(s=>s.pauseReasons.includes('no-active-players'),5000);
  for(const id of itemIds)assert.equal(custody(dbFile,id).at(-1).to.kind,'rescued');
  await stop();instance=launch();await ready(instance,url);frame=await snapshot(url);assert.equal(frame.players.find(p=>p.name==='Owner').lifeState,'hospitalized');assert.deepEqual(frame.players.find(p=>p.name==='Carrier').rescuedItems.map(i=>i.id),itemIds);persisted=readWorld(dbFile);for(const id of itemIds){const item=persisted.items.find(i=>i.id===id);assert.equal(item.ownerId,ownerId);assert.equal(item.location.carrierId,carrierView.id);assert.deepEqual(custody(dbFile,id).map(c=>c.to.kind),[item.catalogId==='stick'?'inventory':'equipped','bag','rescued']);}
  assert.equal(Object.hasOwn(frame,'identities'),false);assert.equal(Object.hasOwn(frame,'audit'),false);assert.equal(Object.hasOwn(frame,'custody'),false);assert.equal(JSON.stringify(frame).includes('ADMIN_TOKEN'),false);
 }finally{await stop();}
});
