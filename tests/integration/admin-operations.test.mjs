import test from 'node:test';
import assert from 'node:assert/strict';
import {adminFixture} from '../admin-helpers.mjs';
test('every 7.1 operation commits and restores, including multiple paused same-game-time outcomes',async()=>{
 const f=await adminFixture();try{
 const command=async op=>{const r=await f.command(op);assert.equal(r.ok,true,JSON.stringify(op)+': '+JSON.stringify(r));assert.equal(f.engine.adminSnapshot().admin.storageReady,true);await f.restart();return r;};
 await command({type:'admin-time',paused:true,speed:5});const id=f.engine.publicSnapshot().players[0].id;
 await command({type:'admin-player-stats',playerId:id,patch:{level:3,xp:999,shooting:5,endurance:4,medicine:2,maxHp:200}});
 await command({type:'admin-player-resources',playerId:id,delta:{coins:500,ore:200,medkits:10}});
 await command({type:'admin-player-role',playerId:id,role:'medic'});
 for(const mode of ['manual-passive','auto-passive','active'])await command({type:'admin-player-activity',playerId:id,mode});
 await command({type:'admin-player-teleport',playerId:id,cell:f.engine.publicSnapshot().map.entryCells[0]});
 await command({type:'admin-phase',action:'td'});await command({type:'admin-phase',action:'finish'});
 const route=f.engine.publicSnapshot().map.routes[0];await command({type:'admin-enemy-spawn',kind:'runner',count:2,routeId:route.id});
 await command({type:'admin-enemy-remove',enemyId:f.engine.publicSnapshot().enemies[0].id});
 await command({type:'admin-phase',action:'hero'});
 await command({type:'admin-enemy-spawn',kind:'fighter',count:2});
 await command({type:'admin-enemy-remove',enemyId:f.engine.publicSnapshot().enemies[0].id});
 await command({type:'admin-player-wound',playerId:id});await command({type:'admin-player-revive',playerId:id});
 await command({type:'admin-player-heal',playerId:id,hp:20});await command({type:'admin-player-hospital',playerId:id});
 await command({type:'admin-player-discharge',playerId:id});
 await command({type:'admin-run',action:'win'});
 await command({type:'admin-run',action:'win'});await command({type:'admin-run',action:'restart'});await command({type:'admin-run',action:'lose'});
 await command({type:'admin-phase',action:'hero'});await command({type:'admin-phase',action:'next-wave'});
 await command({type:'admin-phase',action:'td'});await command({type:'admin-phase',action:'preparation'});
 await command({type:'admin-test-mode',enabled:false});
 }finally{await f.close();}
});
