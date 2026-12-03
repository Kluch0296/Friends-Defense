import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {fixture,moduleAt,commitWorld} from '../helpers.mjs';
const {wallNearCore}=await moduleAt('src/domain/home-defense.ts');

const {SQLiteStore}=await moduleAt('src/infrastructure/sqlite-store.ts');
const {createEngine,gameplayDomains}=await moduleAt('tests/foundation-exports.ts');
const {loadGameConfig}=await moduleAt('src/domain/config.ts');
const {validateWorld}=await moduleAt('src/domain/state.ts');
const {isWalkable}=await moduleAt('src/domain/map.ts');
const {formatCoordinate}=await moduleAt('src/shared/coordinates.ts');
const {parseRussianCommand}=await moduleAt('src/adapters/command-parser.ts');
export const config=loadGameConfig(JSON.parse(readFileSync('config/game.json','utf8')));
const center=c=>({x:c.x+.5,y:c.y+.5});
export function lane(map,wall){for(const {x,y} of map.walkable){if(y<1||y>=wall.y-3)continue;let ok=true;for(let dx=0;dx<4;dx++)if(!isWalkable(map,{x:x+dx,y})||!isWalkable(map,{x:x+dx,y:y-1}))ok=false;if(ok)return {L:{x,y},M:{x:x+1,y},R:{x:x+2,y},U:{x,y:y-1},UM:{x:x+1,y:y-1}};}throw new Error('no walkable lane');}
export const enemy=(id,cell,extra={})=>({id,kind:'runner',position:center(cell),hp:100000,maxHp:100000,routeId:'hd-main',damage:1000,speedCellsPerGameSecond:.001,attackIntervalGameMs:1000,attackRangeCells:1.2,resistances:[],routeProgress:0,targetId:null,effects:[],...extra});
export const put=(w,p,cell)=>{p.deployed=true;p.deployedMapId=w.map.id;p.position=center(cell);p.anchor={...cell};p.defenseAnchor={...cell};p.task=null;};
export const coordinate=cell=>formatCoordinate(cell);
export function writeWorld(store,w){const loaded=store.load();commitWorld(store,w,{expectedRevision:loaded.checkpoint.revision});store.save('stage');}

export async function createChain(names,place,{enemyList=null}={}){
 // 8.3a D8 (T7): tombstones fold on entry to Preparation and the save deletes their custody rows; causes() lists the custody intents of
 // the saved batches, so the loss cause of a folded item stays observable.
 const savedCustody=[],track=s=>{let pending=[];const commit=s.commit.bind(s),save=s.save.bind(s);s.commit=b=>{const r=commit(b);pending.push(...structuredClone(b.custodyInserts??[]));return r;};s.save=kind=>{const r=save(kind);savedCustody.push(...pending);pending=[];return r;};return s;};
 const file=join(fixture(),'medical-gear-chain.sqlite');let wall=1_000_000,mono=0,store=track(new SQLiteStore(file)),clock={wallNow:()=>wall,monotonicNow:()=>mono};
 let engine=await createEngine({store,config,clock,testMode:true,domains:gameplayDomains()});
 const raw=(command,id,actor)=>engine.dispatch({kind:'simulator',actorId:'sim:'+actor,commandId:'sim:'+id,receivedWallMs:wall},command);
 const dispatch=async(text,id,actor)=>{const parsed=parseRussianCommand(text);assert.equal(parsed.code,undefined,'valid Russian command '+text);return raw(parsed,id,actor);};
 for(const name of names)assert.equal((await raw({type:'join',displayName:name},'join-'+name,name)).ok,true);
 let cells;
 const step=async(n=1)=>{for(let i=0;i<n;i++){wall+=250;mono+=50;await engine.advance(wall,mono);}};
 const restart=async()=>{await engine.close();store.close();store=track(new SQLiteStore(file));engine=await createEngine({store,config,clock,testMode:true,domains:gameplayDomains()});};
 const restartAt=async(at)=>{wall=at;await restart();};
 // Initial living-only bootstrap is the sole state edit in source-acceptance fixtures.
 await engine.close();store.close();store=track(new SQLiteStore(file));{
  const w=structuredClone(store.load().checkpoint.world);w.map=structuredClone(w.homeMap);w.map.kind='outpost';w.phase='hero-defense';w.phaseId='phase_medical_gear_chain';w.phaseStartedGameMs=w.gameMs;w.phaseDueGameMs=null;cells=lane(w.map,wallNearCore(w).cell);
  place(w,cells);if(enemyList)w.enemies=enemyList(w,cells);validateWorld(w,config);writeWorld(store,w);
 }store.close();store=track(new SQLiteStore(file));engine=await createEngine({store,config,clock,testMode:true,domains:gameplayDomains()});await step();
 const world=()=>store.load().checkpoint.world,snapshot=()=>engine.publicSnapshot(),player=name=>world().players.find(p=>p.name===name),view=name=>snapshot().players.find(p=>p.name===name);
 const until=async(check,max=500)=>{for(let i=0;i<max;i++){if(check())return i;await step();}assert.ok(check(),'condition reached within '+max+' pumps');};
 const admin=operation=>engine.dispatch({kind:'admin',actorId:'admin',commandId:'admin:'+Math.random(),receivedWallMs:wall},operation);
 const setSpeed=async(value,id)=>{const result=await engine.dispatch({kind:'admin',actorId:'admin',commandId:'admin:'+id,receivedWallMs:wall},{type:'admin-time',speed:value});assert.equal(result.ok,true,JSON.stringify(result));};
 const custody=id=>engine.custody(id),causes=id=>savedCustody.filter(r=>r.itemId===id).map(r=>r.cause);
 const conserved=()=>{const w=world(),frame=snapshot();assert.equal(new Set(w.items.map(i=>i.id)).size,w.items.length,'each ID has one world row');for(const item of w.items){assert.equal(typeof item.ownerId,'string');const history=custody(item.id);assert.ok(history.length,'every actual item has a durable custody history: '+item.id);assert.deepEqual(history.at(-1).to,item.location,'last custody matches '+item.id);const visible=[];for(const p of frame.players){for(const summary of p.inventory.filter(i=>i.id===item.id))visible.push({kind:'inventory',playerId:p.id,summary});for(const summary of p.storedItems.filter(i=>i.id===item.id))visible.push({kind:'storage',playerId:p.id,summary});for(const summary of p.rescuedItems.filter(i=>i.id===item.id))visible.push({kind:'rescued',playerId:p.id,summary});}for(const b of frame.bags)for(const summary of b.items.filter(i=>i.id===item.id))visible.push({kind:'bag',bagId:b.id,ownerId:b.ownerId,summary});for(const entry of visible)assert.equal(entry.summary.ownerId,item.ownerId,'every public summary retains immutable item owner: '+item.id);const location=item.location,expectedVisible=location.kind==='lost'?0:1;assert.equal(visible.length,expectedVisible,'public projections expose exactly one occurrence for '+item.id+' at '+location.kind);if(location.kind==='inventory'||location.kind==='equipped'){assert.deepEqual(visible[0],{kind:'inventory',playerId:item.ownerId,summary:visible[0].summary});assert.equal(visible[0].summary.equipped,location.kind==='equipped');}else if(location.kind==='storage')assert.deepEqual(visible[0],{kind:'storage',playerId:item.ownerId,summary:visible[0].summary});else if(location.kind==='rescued')assert.deepEqual(visible[0],{kind:'rescued',playerId:location.carrierId,summary:visible[0].summary});else if(location.kind==='bag')assert.deepEqual({kind:visible[0].kind,bagId:visible[0].bagId,ownerId:visible[0].ownerId},{kind:'bag',bagId:location.bagId,ownerId:item.ownerId});}}
 return {file,get wall(){return wall},cells,raw,dispatch,step,restart,restartAt,world,snapshot,player,view,until,setSpeed,admin,custody,causes,conserved,get engine(){return engine},get store(){return store},async close(){await engine.close();store.close();}};
}
