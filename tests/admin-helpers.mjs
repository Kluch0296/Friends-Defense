import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {fixture,moduleAt} from './helpers.mjs';
const {SQLiteStore}=await moduleAt('src/infrastructure/sqlite-store.ts');
const {createEngine,gameplayDomains}=await moduleAt('tests/foundation-exports.ts');
const {loadGameConfig}=await moduleAt('src/domain/config.ts');
const config=loadGameConfig(JSON.parse(readFileSync('config/game.json','utf8')));
export async function adminFixture({seedPlayers=true}={}){const file=join(fixture(),'admin.sqlite');let wall=1_000_000,mono=0,n=0,store=new SQLiteStore(file),engine;const clock={wallNow:()=>wall,monotonicNow:()=>mono};const open=async()=>engine=await createEngine({store,config,clock,testMode:true,domains:gameplayDomains()});await open();if(seedPlayers)for(let k=0;k<2;k++){const r=await engine.dispatch({kind:'simulator',actorId:'sim:admin-hero-'+k,commandId:'sim:join-'+k,receivedWallMs:wall},{type:'join',displayName:'Тестовый герой '+k});assert.equal(r.ok,true);}return {file,get store(){return store;},get engine(){return engine;},elapseWall(ms=300){assert.ok(Number.isSafeInteger(ms)&&ms>=0);wall+=ms;},async command(operation,requestId){wall+=300;const s=engine.publicSnapshot();const result=await engine.dispatch({kind:'admin',actorId:'admin',commandId:requestId??'admin:op-'+ ++n,receivedWallMs:wall,expected:{mapId:s.map.id,phaseId:s.run.phaseId}},operation);return result;},async step(count=1){await engine.advance(wall,mono);for(let k=0;k<count;k++){wall+=50;mono+=50;await engine.advance(wall,mono);}},async restart(){await engine.close();store=new SQLiteStore(file);await open();},async close(){await engine.close();}};}

// cf7ba15: a hero walks to a structure before building or upgrading it. An admin test about the paid work itself stands the hero on the
// target or on a cell next to it (a built tower occupies its own cell) with an admin teleport, so the work starts at once.
export async function standNear(f,playerId,cell){
 for(const c of [cell,{x:cell.x,y:cell.y-1},{x:cell.x-1,y:cell.y},{x:cell.x+1,y:cell.y},{x:cell.x,y:cell.y+1}]){
  const result=await f.command({type:'admin-player-teleport',playerId,cell:c});
  if(result.ok)return result;
 }
 throw new Error('NO_CELL_NEXT_TO_STRUCTURE');
}
