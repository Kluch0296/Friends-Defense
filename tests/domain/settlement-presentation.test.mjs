import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {fixture,moduleAt,commitWorld} from '../helpers.mjs';

// Ticket 5.3 package D: Russian status explains owner storage and battle-end loss; inventory keeps listing storage (presentation only).
// R1 (F3): the status line names the empty-slot equip and the evacuation loss; an evacuated patient sees its own lost gear count.
const {SQLiteStore}=await moduleAt('src/infrastructure/sqlite-store.ts');
const {createEngine,gameplayDomains}=await moduleAt('tests/foundation-exports.ts');
const {loadGameConfig}=await moduleAt('src/domain/config.ts');
const {validateWorld}=await moduleAt('src/domain/state.ts');
const config=loadGameConfig(JSON.parse(readFileSync('config/game.json','utf8')));
const LINE=/Снаряжение после боя: на хранении (\d+) предм\. — выдача в лагере в подготовке, когда герой снова на поле \(в пустой слот надевается сразу\); сумки, не подобранные до конца боя, теряются; после победы спасённое снаряжение возвращается владельцам\. При поражении весь текущий отряд теряет экипировку, вещи из инвентаря и хранилища до обработки отложенных выходов\./;
const EVACUATED=/Эвакуация в конце боя: утрачено именное снаряжение — (\d+) предм\./;

test('5.3 Russian status and inventory explain owner storage and the battle-end loss rule',async()=>{
 const file=join(fixture(),'settlement-presentation.sqlite'),wall=1_000_000,clock={wallNow:()=>wall,monotonicNow:()=>0};
 let store=new SQLiteStore(file),engine=await createEngine({store,config,clock,testMode:true,domains:gameplayDomains()});
 const say=(command,id,actor='hero')=>engine.dispatch({kind:'simulator',actorId:'sim:'+actor,commandId:'sim:'+id,receivedWallMs:wall},command);
 const text=r=>[r.message,...(r.data?.textPages??[])].join('\n');
 try{
  assert.equal((await say({type:'join',displayName:'Ира'},'join')).ok,true);assert.equal((await say({type:'join',displayName:'Олег'},'join-b','other')).ok,true);
  assert.doesNotMatch(text(await say({type:'status'},'alive-status')),/Снаряжение после боя/,'an alive hero without storage gets no extra line');
  await engine.close();store.close();store=new SQLiteStore(file);
  const loaded=store.load(),w=structuredClone(loaded.checkpoint.world),p=w.players.find(q=>q.name==='Ира'),q=w.players.find(r=>r.name==='Олег');
  p.lifeState='hospitalized';p.hp=0;p.deployed=false;p.deployedMapId=null;p.position=null;p.anchor=null;p.task=null;p.hospitalAdmissionWallMs=w.lastObservedWallMs;p.hospitalUntilWallMs=w.lastObservedWallMs+600000;
  const stored={id:'stored_rifle_53',ownerId:p.id,catalogId:'rifle',condition:80,starter:false,location:{kind:'storage',playerId:p.id}};w.items.push(stored);
  const other={id:'stored_armor_53',ownerId:q.id,catalogId:'armor',condition:100,starter:false,location:{kind:'storage',playerId:q.id}};w.items.push(other);
  // R1 F3: Ира was evacuated at the battle end (its latest hospital event) with two own named items lost.
  w.events.push({id:'med_'+w.runId+'_r1_evacuation',gameMs:w.gameMs,wallMs:w.lastObservedWallMs,mapId:null,phaseId:null,kind:'hospital',sourceId:null,targetId:p.id,position:null,amount:2,text:'evacuation',style:null});validateWorld(w,config);
  const custody=[stored,other].map(i=>({id:'custody_'+i.id,itemId:i.id,ownerId:i.ownerId,from:null,to:structuredClone(i.location),actorId:i.ownerId,cause:'synthetic-fixture',gameMs:w.gameMs,wallMs:w.lastObservedWallMs}));
  commitWorld(store,w,{expectedRevision:loaded.checkpoint.revision,custodyInserts:custody});store.save('stage');store.close();
  store=new SQLiteStore(file);engine=await createEngine({store,config,clock,testMode:true,domains:gameplayDomains()});
  const status=text(await say({type:'status'},'hospital-status'));assert.match(status,/госпитализирован/);assert.equal(LINE.exec(status)?.[1],'1','the patient sees its one stored item and the loss rule');
  assert.equal(EVACUATED.exec(status)?.[1],'2','the evacuated patient sees its own lost named gear explicitly (GDD §7)');
  const otherStatus=text(await say({type:'status'},'other-status','other'));assert.equal(LINE.exec(otherStatus)?.[1],'1','an alive owner with waiting storage sees it too');
  assert.doesNotMatch(otherStatus,/Эвакуация в конце боя/,'only the evacuated hero gets the loss line');
  const inventory=text(await say({type:'inventory'},'hospital-inventory')),at=inventory.indexOf('stored_rifle_53');assert.ok(at>=0);
  {const n=inventory.split('\n').find(l=>l.startsWith('№')&&l.includes('`stored_rifle_53`')).slice(1).split(':')[0];assert.match(inventory.split('\n').find(l=>l.trimStart().startsWith(n+' | ')),/\| хранилище +\|/,'the patient still sees its stored item in the inventory list');}
  assert.equal((await say({type:'equip',selector:'stored_rifle_53'},'equip-stored')).code,'NOT_ALIVE','a patient cannot use stored gear');
 }finally{await engine.close();store.close();}
});
