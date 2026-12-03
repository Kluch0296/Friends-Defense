import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import {fixture,moduleAt} from '../helpers.mjs';
import {frameWorld} from '../frame-world.mjs';

const {loadGameConfig}=await moduleAt('src/domain/config.ts');
const {generateCamp}=await moduleAt('src/domain/map.ts');
const {settleRunOutcome}=await moduleAt('src/domain/run-outcome.ts');
const {gearEvent}=await moduleAt('src/domain/gear-rescue.ts');
const {admitToHospital,dischargeReadyPatients}=await moduleAt('src/domain/medical.ts');
const {restoreWorld,validateWorld}=await moduleAt('src/domain/state.ts');
const {project}=await moduleAt('src/application/projection.ts');
const presentationFile=join(fixture(),'medical-presentation-entry.mjs');
await build({stdin:{contents:"export {builtinDecision} from './src/application/builtin-decision.ts'; export {planBuiltinPresentation,composeGeneratedResult} from './src/application/russian-presentation.ts';",resolveDir:process.cwd(),sourcefile:'medical-presentation-entry.mjs'},outfile:presentationFile,bundle:true,platform:'node',format:'esm',target:'node24'});
const {builtinDecision,planBuiltinPresentation,composeGeneratedResult}=await import(pathToFileURL(presentationFile).href);
const raw=JSON.parse(readFileSync('config/game.json','utf8'));
const config=loadGameConfig(raw);
const intents=()=>({custodyInserts:[]});
let sequence=0;
const newId=kind=>kind+'_metadata_'+(++sequence);
const player=(id,name,cell)=>({id,name,level:1,xp:0,skills:{shooting:0,endurance:0,medicine:0},hp:100,maxHp:100,role:'defense',resources:{coins:160,ore:4,medkits:1},joined:true,deployed:cell!==null,manualPassive:false,lastEngagementWallMs:1000,position:cell?{x:cell.x+.5,y:cell.y+.5}:null,anchor:cell?{...cell}:null,defenseAnchor:cell?{...cell}:null,motionEpoch:0,task:null});
function world(){
 const map=generateCamp('map_metadata_test',config),[a,b]=map.walkable;
 const w=frameWorld({stateVersion:1,gameMs:0,lastObservedWallMs:1000,speed:1,testMode:true,runId:'run_metadata',waveId:'wave_metadata',phaseId:'phase_metadata_prep',map,items:[],starterGrants:[],players:[player('p_owner','Оля',a),player('p_carrier','Ира',b)]},config);
 w.homeMap=structuredClone(map);return w;
}
function statusReply(w,p){
 const decision=builtinDecision({ok:true,code:'OK',message:'status',commandId:'synthetic',snapshotSessionEpoch:'epoch',snapshotSeq:1});
 const plan=planBuiltinPresentation(decision,w,p,{type:'status'},config,new Set(),null);
 assert.ok(plan);
 return composeGeneratedResult({ok:true,code:'OK',message:'status',commandId:'synthetic',snapshotSessionEpoch:'epoch',snapshotSeq:1},plan).result.data.textPages.join('\n');
}

// 8.4 U5: the loss wording is now the defeat case (a victory secures both items, see the next test).
test('5.5 evacuation reply scopes its amount to the patient own departing gear and aggregate wave loss includes carrier cargo',()=>{
 const w=world();w.core.hp=0;w.phase='hero-defense';w.phaseId='phase_metadata_hd';w.phaseDueGameMs=null;
 const [owner,carrier]=w.players;owner.lifeState='wounded';owner.hp=0;owner.bleedDueGameMs=45000;
 w.items=[
  {id:'own_rifle',ownerId:owner.id,catalogId:'rifle',condition:100,starter:false,location:{kind:'equipped',playerId:owner.id,slot:'weapon'}},
  {id:'rescued_cargo',ownerId:carrier.id,catalogId:'shotgun',condition:100,starter:false,location:{kind:'rescued',carrierId:owner.id,battleId:w.phaseId}},
 ];
 const outputs=intents();assert.equal(settleRunOutcome(w,config,outputs.custodyInserts,newId),true);
 const evacuation=w.events.find(e=>e.kind==='hospital'&&e.targetId===owner.id&&e.text==='evacuation');
 assert.ok(evacuation);assert.equal(evacuation.amount,1,'event amount counts the evacuee own departing item only');
 assert.equal(w.recentWaves.at(-1).stats.gearLost,2,'the final wave loss total also counts carried cargo lost with its carrier');
 const reply=statusReply(w,owner);
 assert.match(reply,/Эвакуация в конце боя: утрачено именное снаряжение — 1 предм\./);
 assert.match(reply,/Это количество только вашего снаряжения; груз спасателя отражён в общих потерях волны\./);
});

test('8.4 U5 victory evacuation reply: the patient own gear is in storage and the cargo it carried reached its owner',()=>{
 const w=world();w.phase='hero-defense';w.phaseId='phase_metadata_hd';w.phaseDueGameMs=null;
 const [owner,carrier]=w.players;owner.lifeState='wounded';owner.hp=0;owner.bleedDueGameMs=45000;
 w.items=[
  {id:'own_rifle',ownerId:owner.id,catalogId:'rifle',condition:100,starter:false,location:{kind:'equipped',playerId:owner.id,slot:'weapon'}},
  {id:'rescued_cargo',ownerId:carrier.id,catalogId:'shotgun',condition:100,starter:false,location:{kind:'rescued',carrierId:owner.id,battleId:w.phaseId}},
 ];
 const outputs=intents();assert.equal(settleRunOutcome(w,config,outputs.custodyInserts,newId),true);validateWorld(w,config);
 assert.equal(w.recentWaves.at(-1).outcome,'victory');
 assert.deepEqual(w.items.map(i=>[i.id,i.location]),[['own_rifle',{kind:'storage',playerId:owner.id}],['rescued_cargo',{kind:'inventory',playerId:carrier.id}]]);
 const evacuation=w.events.find(e=>e.kind==='hospital'&&e.targetId===owner.id&&e.text==='evacuation-stored');
 assert.ok(evacuation);assert.equal(evacuation.amount,1);assert.equal(w.events.some(e=>e.text==='evacuation'),false);
 assert.equal(w.recentWaves.at(-1).stats.gearLost,0);assert.equal(w.recentWaves.at(-1).stats.gearReturned,2);
 const reply=statusReply(w,owner);
 assert.match(reply,/Эвакуация в конце боя: именное снаряжение передано на хранение — 1 предм\.; выдача после лечения в подготовке\./);
 assert.doesNotMatch(reply,/утрачено именное снаряжение/);
});

test('5.5 public projection distinguishes cargo secured to pending owner storage from its later delivery',()=>{
 const w=world(),[owner,carrier]=w.players;owner.lifeState='wounded';owner.hp=0;owner.bleedDueGameMs=45000;
 w.phase='hero-defense';w.phaseId='phase_metadata_hd';w.phaseDueGameMs=null;
 assert.ok(admitToHospital(w,owner,config,intents(),newId,'bleed-out'));
 w.items=[{id:'stored_rifle',ownerId:owner.id,catalogId:'rifle',condition:100,starter:false,location:{kind:'rescued',carrierId:carrier.id,battleId:w.phaseId}}];
 validateWorld(w,config);
 const outputs=intents();assert.equal(settleRunOutcome(w,config,outputs.custodyInserts,newId),true);
 assert.deepEqual(w.items[0].location,{kind:'storage',playerId:owner.id});
 assert.equal(w.recentWaves.at(-1).stats.gearReturned,1,'securing recovered cargo to owner storage is counted as returned');
 validateWorld(w,config);
 const snapshot=project(w,config,'metadata',1,w.lastObservedWallMs,[],new Set());
 const view=snapshot.players.find(p=>p.id===owner.id);
 assert.deepEqual(view.storedItems.map(i=>i.id),['stored_rifle'],'stored gear remains pending and is not represented as delivered inventory');
 assert.deepEqual(view.inventory.map(i=>i.id),[]);
 w.lastObservedWallMs=owner.hospitalUntilWallMs;owner.recoveryReady=true;
 const discharge=intents();assert.equal(dischargeReadyPatients(w,config,discharge,newId),true,'a ready patient is discharged in Preparation and receives its pending storage');
 assert.deepEqual(dischargeReadyPatients(w,config,intents(),newId),false,'discharge replay does not move the item twice');
 validateWorld(w,config);
 const delivered=project(w,config,'metadata',2,w.lastObservedWallMs,[],new Set()).players.find(p=>p.id===owner.id);
 assert.deepEqual(delivered.storedItems,[]);assert.deepEqual(delivered.inventory.map(i=>i.id),['stored_rifle']);
 assert.equal(w.recentWaves.at(-1).stats.gearReturned,1,'discharge delivery does not invent a second wave return count');
});

test('5.5 status says evacuation detail is unavailable when its event has rolled out of the 200-event window',()=>{
 const w=world(),[owner]=w.players;owner.lifeState='wounded';owner.hp=0;owner.bleedDueGameMs=45000;
 const medical=intents();assert.ok(admitToHospital(w,owner,config,medical,newId,'bleed-out'));
 for(let index=0;index<201;index++)gearEvent(w,'gear-return',null,owner.id,null,1,'storage-delivery');
 assert.equal(w.events.length,200);assert.equal(w.events.some(e=>e.kind==='hospital'&&e.targetId===owner.id),false,'the real admission detail has rolled out of the bounded window');
 validateWorld(w,config);
 const reloaded=restoreWorld(JSON.parse(JSON.stringify(w)),config); // validated serialization/restore fixture, not process or SQLite restart evidence
 const reply=statusReply(reloaded,reloaded.players.find(p=>p.id===owner.id));
 assert.match(reply,/Подробности госпитализации недоступны в текущем окне событий \(последние 200\); историческое количество снаряжения неизвестно\./);
 assert.doesNotMatch(reply,/Эвакуация в конце боя: утрачено именное снаряжение — 0 предм\./,'an evicted event must not be presented as a zero-gear evacuation');
});
