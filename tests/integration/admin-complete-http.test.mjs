import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {resolve} from 'node:path';
import {execFileSync} from 'node:child_process';
import {WebSocket} from 'ws';
import {once} from 'node:events';
import {createHash} from 'node:crypto';
import {adminFixture} from '../admin-helpers.mjs';
import {adminHttp,authoritative,gameplay,durable} from '../admin-http-helpers.mjs';
import {operationManifest,assertOperationCompleteness,readManifest,sourceOperationRequests} from '../admin-operation-manifest.mjs';
import {moduleAt} from '../helpers.mjs';
const {wallNearCore}=await moduleAt('src/domain/home-defense.ts');
const FORT_SLOTS=[{x:20,y:12},{x:20,y:14},{x:22,y:12},{x:22,y:14},{x:24,y:13}];
const {adminNeedsExpected}=await moduleAt('src/application/engine.ts');
const {validateAdminOperation,isPublicSnapshot,isAdminSnapshot}=await moduleAt('src/shared/validation.ts');
const evidence=[];
const globalProofs=[];
const sameCell=(a,b)=>a.x===b.x&&a.y===b.y;

// No checkpoint mutation or substitute reducer: all preparation uses authenticated
// HTTP commands, with synthetic engine clocks advancing admission independently.
async function prepare(f,h,row){
 const type=row.type,v=row.variant,ok=op=>h.ok(op),snap=()=>f.engine.publicSnapshot();
 await ok({type:'admin-time',paused:true});
 if(type==='admin-scenario'){
  if(!['solo-defense','ten-players'].includes(v.scenario)){
   await ok({type:'admin-scenario',scenario:'ten-players'});await ok({type:'admin-phase',action:'hero'});
   if(v.scenario==='revive')await ok({type:'admin-test-attack',scenario:'wall',kind:'brute',count:1});
  }
  return {type,...v};
 }
 const id=snap().players[0].id;
 const hero=()=>ok({type:'admin-phase',action:'hero'}),td=()=>ok({type:'admin-phase',action:'td'});
 const funded=()=>ok({type:'admin-player-resources',playerId:id,delta:{coins:1000,ore:1000,medkits:10}});
 const towerCell=()=>snap().map.buildable.find(cell=>!snap().map.routes.some(route=>route.cells.some(at=>sameCell(at,cell)))&&!snap().towers.some(t=>sameCell(t.cell,cell)));
 const defaults={
  'admin-time':{},'admin-test-mode':{},'admin-phase':{},'admin-run':{},
  'admin-player-teleport':{playerId:id,cell:snap().map.entryCells[0]},
  'admin-player-stats':{playerId:id,patch:{level:3,xp:0,maxHp:222,shooting:5,endurance:4,medicine:2}},
  'admin-player-resources':{playerId:id,delta:{coins:17,ore:3,medkits:2}},
  'admin-player-heal':{playerId:id,hp:7},'admin-player-revive':{playerId:id},
  'admin-player-role':{playerId:id},'admin-player-activity':{playerId:id},
  'admin-player-wound':{playerId:id},'admin-player-hospital':{playerId:id},'admin-player-discharge':{playerId:id},
  'admin-hospital-duration':{seconds:120},
  'admin-enemy-spawn':{count:2},'admin-enemy-remove':{},'admin-test-attack':{count:1,playerId:id},
  'admin-map-regenerate':{seed:'http-complete-reproducible'},
  'admin-tower-create':{ownerId:id,level:1},'admin-tower-level':{level:2},'admin-tower-remove':{},
  'admin-hull-health':{hp:30},'admin-fort-create':{ownerId:id},'admin-fort-remove':{},
  'admin-difficulty':{patch:{baseBudget:240}},'admin-bag-create':{ownerId:id,catalogIds:['shotgun']},
  'admin-bag-move':{},'admin-item-return':{},'admin-test-redrop':{playerId:id},
 };
 const operation={type,...defaults[type],...v};
 if(type==='admin-test-mode'&&v.enabled)await ok({type:'admin-test-mode',enabled:false});
 if(type==='admin-time'&&v.paused===true)await ok({type:'admin-time',paused:false});
 if(type==='admin-phase'&&['preparation','next-wave'].includes(v.action))await hero();
 if(type==='admin-phase'&&v.action==='finish')await td();
 if(['admin-player-wound','admin-player-hospital','admin-player-revive','admin-player-heal','admin-player-discharge','admin-hospital-duration','admin-hull-health','admin-test-attack','admin-enemy-spawn','admin-enemy-remove','admin-bag-create','admin-bag-move','admin-item-return','admin-test-redrop'].includes(type))await hero();
 if(['admin-player-revive','admin-player-heal'].includes(type))await ok({type:'admin-player-wound',playerId:id});
 if(type==='admin-player-heal')await ok({type:'admin-player-revive',playerId:id});
 if(['admin-player-discharge','admin-hospital-duration'].includes(type))await ok({type:'admin-player-hospital',playerId:id});
 if(type==='admin-enemy-remove'){
  await ok({type:'admin-enemy-spawn',kind:'runner',count:1});operation.enemyId=snap().enemies[0].id;
 }
 if(type.startsWith('admin-tower-')||type==='admin-map-regenerate'||type==='admin-difficulty'&&v.scope==='test-current')await td();
 // cf7ba15: a hero walks to the structure before building or upgrading; a paid row stands the hero on or next to the tower cell first.
 const stand=async cell=>{for(const c of [cell,{x:cell.x,y:cell.y-1},{x:cell.x-1,y:cell.y},{x:cell.x+1,y:cell.y},{x:cell.x,y:cell.y+1}]){const r=await h.send(h.envelope({type:'admin-player-teleport',playerId:id,cell:c}));if(r.body?.ok)return;}assert.fail('no cell next to the tower accepts the hero');};
 if(type==='admin-tower-create'){await funded();operation.cell=['spikes','trap'].includes(operation.kind)?snap().map.routes[0].cells[2]:towerCell();if(!operation.bypassCost)await stand(operation.cell);}
 if(['admin-tower-level','admin-tower-remove'].includes(type)){
  const cell=towerCell();await funded();await ok({type:'admin-tower-create',kind:'fire',cell,ownerId:id,level:1,bypassCost:true});operation.towerId=snap().towers[0].id;
  if(type==='admin-tower-level'&&!operation.bypassCost)await stand(cell);
 }
 if(type==='admin-fort-create'){await funded();operation.cell=FORT_SLOTS[0];}
 if(type==='admin-fort-remove'){
  const cell=FORT_SLOTS[0];await ok({type:'admin-fort-create',kind:'sentry',cell,ownerId:id,bypassCost:true});operation.fortId=snap().forts[0].id;
 }
 if(['admin-bag-create','admin-bag-move'].includes(type))operation.cell=snap().map.entryCells[0];
 if(['admin-bag-move','admin-item-return'].includes(type)){
  const cell=snap().map.entryCells[0];await ok({type:'admin-bag-create',ownerId:id,cell,catalogIds:['shotgun']});const bag=snap().bags.at(-1);
  if(type==='admin-bag-move'){operation.bagId=bag.id;operation.cell=snap().map.walkable.find(at=>!sameCell(at,cell)&&at.x===cell.x);}
  else operation.itemId=bag.items[0].id;
 }
 return operation;
}

function witness(op,before,after){
 const player=id=>after.players.find(p=>p.id===id),old=id=>before.players.find(p=>p.id===id);
 switch(op.type){
 case 'admin-time':if(op.paused!==undefined)assert.equal(after.adminPaused,op.paused);if(op.speed!==undefined)assert.equal(after.speed,op.speed);return 'time pause/speed';
 case 'admin-test-mode':assert.equal(after.testMode,op.enabled);return 'test-mode authority';
 case 'admin-phase':assert.notEqual(after.phaseId,before.phaseId);assert.equal(after.phase,({preparation:'preparation',td:'td-build',hero:'hero-defense',finish:'td-assault','next-wave':'preparation'})[op.action]);return 'phase ID and legal destination';
 case 'admin-run':assert.notEqual(after.waveId,before.waveId);assert.equal(after.phase,'preparation');assert.equal(after.recentWaves.at(-1).outcome,op.action==='win'?'victory':'defeat');if(op.action!=='win')assert.notEqual(after.runId,before.runId);return 'settled outcome and next run/wave';
 case 'admin-player-teleport':assert.deepEqual(player(op.playerId).position,{x:op.cell.x+.5,y:op.cell.y+.5});assert.equal(player(op.playerId).motionEpoch,old(op.playerId).motionEpoch+1);return 'position and discontinuity epoch';
 case 'admin-player-stats':assert.equal(player(op.playerId).maxHp,222);assert.equal(player(op.playerId).level,3);assert.equal(player(op.playerId).xp,0);assert.deepEqual(player(op.playerId).skills,{shooting:5,endurance:4,medicine:2,construction:0});return 'normalized profile and skills';
 case 'admin-player-resources':for(const [key,value] of Object.entries(op.delta))assert.equal(player(op.playerId).resources[key],old(op.playerId).resources[key]+value);return 'exact resource deltas';
 case 'admin-player-heal':assert.equal(player(op.playerId).hp,old(op.playerId).hp+op.hp);return 'HP increment';
 case 'admin-player-role':assert.equal(player(op.playerId).role,op.role);return 'role';
 case 'admin-player-activity':assert.equal(player(op.playerId).manualPassive,op.mode==='manual-passive');if(op.mode==='auto-passive')assert.ok(player(op.playerId).lastEngagementWallMs<after.lastObservedWallMs);return 'activity flags and engagement deadline';
 case 'admin-player-wound':assert.equal(player(op.playerId).lifeState,'wounded');assert.equal(player(op.playerId).hp,0);assert.ok(player(op.playerId).bleedDueGameMs>after.gameMs);return 'wound deadline';
 case 'admin-player-revive':assert.equal(player(op.playerId).lifeState,'alive');assert.equal(player(op.playerId).hp,Math.ceil(player(op.playerId).maxHp*.3));assert.equal(after.stats.revives,before.stats.revives+1);return 'revival HP and count';
 case 'admin-player-hospital':case 'admin-test-redrop':assert.equal(player(op.playerId).lifeState,'hospitalized');assert.equal(player(op.playerId).position,null);assert.ok(after.bags.some(b=>b.ownerId===op.playerId));assert.ok(player(op.playerId).hospitalUntilWallMs>after.lastObservedWallMs);return 'hospital admission, deadline and bag';
 case 'admin-player-discharge':assert.equal(player(op.playerId).recoveryReady,true);assert.equal(player(op.playerId).lifeState,'hospitalized');assert.equal(player(op.playerId).deployed,false);return 'ready without tactical return';
 case 'admin-hospital-duration':assert.equal(after.hospitalDurationWallMs,op.seconds*1000);for(const p of before.players.filter(p=>p.lifeState==='hospitalized'))assert.equal(player(p.id).hospitalUntilWallMs,op.applyToCurrent?p.hospitalAdmissionWallMs+op.seconds*1000:p.hospitalUntilWallMs);return 'global duration and current-patient policy';
 case 'admin-enemy-spawn':case 'admin-test-attack':{const added=after.enemies.filter(e=>!before.enemies.some(old=>old.id===e.id));assert.equal(added.length,op.count);assert.ok(added.every(e=>e.kind===op.kind&&e.hp>0));if(op.type==='admin-test-attack'&&op.scenario==='player')assert.ok(added.every(e=>e.targetId===op.playerId));return 'spawn count/kind and selected target';}
 case 'admin-enemy-remove':assert.equal(after.enemies.some(e=>e.id===op.enemyId),false);assert.equal(after.stats.adminResolved,before.stats.adminResolved+1);assert.equal(after.stats.hdKilled,before.stats.hdKilled);return 'removal without kill reward';
 case 'admin-map-regenerate':assert.notEqual(after.map.id,before.map.id);assert.notEqual(after.phaseId,before.phaseId);assert.equal(after.map.seed,op.seed);assert.equal(after.phase,'td-build');return 'new seeded TD and phase lineage';
 case 'admin-tower-create':if(op.bypassCost){assert.ok(after.towers.some(t=>t.ownerId===op.ownerId&&t.kind===op.kind&&sameCell(t.cell,op.cell)&&t.level===op.level));return 'tower kind, owner, cell and level';}assert.equal(player(op.ownerId).task.kind,'build');assert.ok(player(op.ownerId).resources.coins<old(op.ownerId).resources.coins);return 'paid ordinary build task and escrow';
 case 'admin-tower-level':if(op.bypassCost){assert.equal(after.towers.find(t=>t.id===op.towerId).level,op.level);return 'tower level';}assert.ok(after.players.some(p=>p.task?.kind==='upgrade'&&p.task.targetId===op.towerId));return 'paid ordinary upgrade task';
 case 'admin-tower-remove':assert.equal(after.towers.some(t=>t.id===op.towerId),false);return 'tower absence';
 case 'admin-hull-health':if(op.target==='wall')assert.ok(after.walls.length>0&&after.walls.every(s=>s.hp===Math.min(op.hp,s.maxHp)));else assert.equal(after.core.hp,op.hp);return 'selected hull HP (wall: every segment)';
 case 'admin-fort-create':assert.ok(after.forts.some(f=>f.ownerId===op.ownerId&&f.kind===op.kind&&sameCell(f.cell,op.cell)));assert.deepEqual(player(op.ownerId).resources,old(op.ownerId).resources);return 'run24: free fort owner/kind/cell, wallet untouched';
 case 'admin-fort-remove':assert.equal(after.forts.some(f=>f.id===op.fortId),false);return 'fort absence';
 case 'admin-difficulty':if(op.scope==='next-wave'){assert.equal(after.pendingDifficulty.baseBudget,240);assert.deepEqual(after.threatLock,before.threatLock);return 'staged coefficients, current lock preserved';}assert.notEqual(after.map.id,before.map.id);assert.equal(after.threatLock.coefficients.baseBudget,240);assert.equal(after.difficulty.coefficients.testCurrent,1);return 'replaced test threat lock';
 case 'admin-bag-create':{const bag=after.bags.find(b=>!before.bags.some(old=>old.id===b.id));assert.ok(bag);assert.equal(bag.ownerId,op.ownerId);assert.ok(after.items.some(i=>i.catalogId==='shotgun'&&i.ownerId===op.ownerId&&i.location.bagId===bag.id));return 'bag and unique owned item';}
 case 'admin-bag-move':assert.deepEqual(after.bags.find(b=>b.id===op.bagId).cell,op.cell);assert.notDeepEqual(before.bags.find(b=>b.id===op.bagId).cell,op.cell);assert.deepEqual(after.items,before.items);return 'bag position, item custody unchanged';
 case 'admin-item-return':{const item=after.items.find(i=>i.id===op.itemId);assert.deepEqual(item.location,{kind:'storage',playerId:item.ownerId});assert.equal(item.ownerId,before.items.find(i=>i.id===op.itemId).ownerId);return 'original-owner storage';}
 case 'admin-scenario':{
  if(['solo-defense','ten-players'].includes(op.scenario)){const count=op.scenario==='solo-defense'?1:10,joined=after.players.filter(p=>p.joined);assert.equal(joined.length,count);assert.ok(joined.every(p=>p.synthetic&&p.syntheticActorId.startsWith('sim:admin-scenario:')));assert.equal(joined.filter(p=>p.manualPassive).length,count===1?0:5);}
  else if(op.scenario==='revive'){assert.ok(after.players.some(p=>p.synthetic&&p.task?.kind==='revive'));assert.ok(after.players.some(p=>p.lifeState==='wounded'));}
  else if(op.scenario==='gear-rescue'){const carried=after.items.filter(i=>i.location.kind==='rescued');assert.ok(carried.length);assert.ok(carried.every(i=>i.ownerId!==i.location.carrierId));}
  else {assert.equal(after.recentWaves.at(-1).outcome,'defeat');assert.notEqual(after.runId,before.runId);}
  return 'production parser scenario '+op.scenario;
 }
 default:assert.fail('Missing independent witness '+op.type);
 }
}

test('manifest independently detects new discriminants and finite action values',()=>{
 assertOperationCompleteness();const source=readFileSync('src/shared/contracts.ts','utf8');
 assert.throws(()=>assertOperationCompleteness(source.replace("export type AdminOperation =","export type AdminOperation =\n | {type:'admin-new'}")),/TS2322/);
 assert.throws(()=>assertOperationCompleteness(source.replace("action:'restart'|'win'|'lose'","action:'restart'|'win'|'lose'|'new-action'")),/TS2322/);
 for(const types of Object.values(sourceOperationRequests))for(const type of types)assert.ok(operationManifest.some(row=>row.type===type));
});

test('complete production HTTP operation matrix: effects, protection, exact durable replay and expiry',async t=>{
 for(const row of operationManifest)await t.test(row.id,async()=>{
  const f=await adminFixture({seedPlayers:row.type!=='admin-scenario'}),h=await adminHttp(f);
  try{
   const op=await prepare(f,h,row);assert.equal(validateAdminOperation(op),true,row.id);
   const envelope=h.envelope(op,'matrix-'+row.id);
   const protect=[['missing-session',{Cookie:undefined},401],['forged-session',{Cookie:'fd_admin='+'0'.repeat(64)},401],['missing-csrf',{'X-CSRF-Token':undefined},403],['forged-csrf',{'X-CSRF-Token':'forged'},403],['missing-origin',{Origin:undefined},403],['foreign-origin',{Origin:'http://foreign.invalid'},403]];
   for(const [label,headers,status] of protect){const before=durable(f),response=await h.post('/api/admin/command',envelope,headers);assert.equal(response.status,status,label);assert.match(response.body.message,/[А-Яа-я]/);assert.deepEqual(durable(f),before,label+' changes no durable state');}
   const invalid=durable(f),bad=await h.post('/api/admin/command',{...envelope,operation:{...op,forgedAuthority:'admin'}});assert.equal(bad.status,400);assert.match(bad.body.message,/[А-Яа-я]/);assert.deepEqual(durable(f),invalid);
   const contextual=adminNeedsExpected(op);
   if(contextual)for(const expected of [undefined,{mapId:'stale-map',phaseId:envelope.expected.phaseId},{mapId:envelope.expected.mapId,phaseId:'stale-phase'}]){const before=gameplay(f),response=await h.send({...envelope,requestId:'stale-'+Math.random(),expected});assert.equal(response.status,409);assert.equal(response.body.code,'STALE_CONTEXT');assert.match(response.body.message,/[А-Яа-я]/);assert.deepEqual(gameplay(f),before);}
   const before=authoritative(f),result=await h.send(envelope);assert.equal(result.status,200);assert.equal(result.body.ok,true,JSON.stringify(result.body));
   const outcome=witness(op,before,authoritative(f));
   assert.equal((await h.get('/api/admin/snapshot')).body.admin.storageReady,true);
   let committed=durable(f);assert.deepEqual((await h.send(envelope)).body,result.body);assert.deepEqual(durable(f),committed,'same-process replay has no effect/write');
   await h.restart();committed=durable(f);assert.deepEqual((await h.send(envelope)).body,result.body);assert.deepEqual(durable(f),committed,'restart replay has no effect/write');
   assert.equal(f.store.db.prepare('SELECT count(*) n FROM admin_audit WHERE requestId=?').get('admin:'+envelope.requestId).n,1);
   // Authorization is required even for an already committed receipt.
   assert.equal((await h.post('/api/admin/command',envelope,{Cookie:undefined})).status,401);
   h.expire();const expired=durable(f),response=await h.post('/api/admin/command',envelope);assert.equal(response.status,401);assert.match(response.body.message,/[А-Яа-я]/);assert.deepEqual(durable(f),expired);assert.deepEqual((await h.get('/api/admin/session')).body,{authenticated:false});
   evidence.push({id:row.id,operation:op.type,selectors:row.variant,http:{status:'passed',witness:outcome,replay:'exact after restart; one audit',protection:protect.map(([id])=>id).concat('invalid-field','expired-session','authorization-before-replay'),context:contextual?'missing/map/phase stale refused inside FIFO':'inapplicable: engine explicitly treats this operation/scope as context-free'},browser:{status:'pending',observations:[],screenshots:[]}});
  }finally{await h.close();await f.close();}
 });
});

test('test-only HTTP operations cannot create artificial state or free construction with test mode off',async()=>{
 for(const row of operationManifest.filter(row=>['admin-enemy-spawn','admin-test-attack','admin-bag-create','admin-test-redrop','admin-scenario'].includes(row.type)||row.type==='admin-difficulty'&&row.variant.scope==='test-current'||['admin-tower-create','admin-tower-level'].includes(row.type)&&row.variant.bypassCost===true)){
  // run24: an admin fort is free in any mode (admin-paid-structures), so admin-fort-create is no longer a test-only row.
  const f=await adminFixture({seedPlayers:row.type!=='admin-scenario'}),h=await adminHttp(f);
  try{const op=await prepare(f,h,row);
   // Existing artificial enemies cannot be hidden by disabling test mode.
   for(const enemy of [...f.engine.publicSnapshot().enemies])await h.ok({type:'admin-enemy-remove',enemyId:enemy.id});
   await h.ok({type:'admin-test-mode',enabled:false});const before=gameplay(f),r=await h.send(h.envelope(op));assert.equal(r.body.ok,false,row.id);assert.ok(['TEST_MODE_REQUIRED','NOT_ALIVE','NOT_DEPLOYED'].includes(r.body.code),JSON.stringify(r.body));assert.deepEqual(gameplay(f),before,row.id);
   evidence.find(value=>value.id===row.id).http.testModeOff=r.body.code;
  }finally{await h.close();await f.close();}
 }
 globalProofs.push('test-mode-off refusals preserve gameplay for every test-only selector row');
});

test('HTTP stale phase transition race and run replacement leave the current world untouched',async()=>{
 const f=await adminFixture(),h=await adminHttp(f);try{
  await h.ok({type:'admin-time',paused:true});const s=f.engine.publicSnapshot(),expected={mapId:s.map.id,phaseId:s.run.phaseId};
  const phase=h.envelope({type:'admin-phase',action:'td'},'race-phase'),teleport={requestId:'race-teleport',expected,operation:{type:'admin-player-teleport',playerId:s.players[0].id,cell:s.map.entryCells[0]}};
  // Arrival order across two HTTP connections is unspecified. Hold only delivery
  // after real middleware has constructed both trusted contexts; then enqueue the
  // real engine dispatches synchronously, phase first, before either FIFO turn runs.
  // No rule, result, adapter validation or persistence behavior is substituted.
  const dispatch=f.engine.dispatch.bind(f.engine),arrivals=new Map();
  const deliveryTimeout=setTimeout(()=>{f.engine.dispatch=dispatch;for(const queued of arrivals.values())queued.reject(new Error('Both authenticated race requests must reach dispatch'));},5000);
  f.engine.dispatch=(context,operation)=>{
   if(!['admin:race-phase','admin:race-teleport'].includes(context.commandId))return dispatch(context,operation);
   return new Promise((resolve,reject)=>{
    arrivals.set(context.commandId,{context,operation,resolve,reject});
    if(arrivals.size===2){clearTimeout(deliveryTimeout);f.engine.dispatch=dispatch;for(const id of ['admin:race-phase','admin:race-teleport']){const queued=arrivals.get(id);dispatch(queued.context,queued.operation).then(queued.resolve,queued.reject);}}
   });
  };
  const [a,b]=await Promise.all([h.send(phase),h.send(teleport)]);assert.equal(arrivals.size,2);assert.equal(a.body.ok,true);assert.equal(b.body.code,'STALE_CONTEXT');assert.equal(f.engine.publicSnapshot().map.kind,'td');assert.equal(f.engine.publicSnapshot().players[0].motionEpoch,s.players[0].motionEpoch+1,'phase deployment only; queued stale teleport cannot add an epoch');
  const old=h.envelope({type:'admin-map-regenerate',seed:'obsolete-run'});await h.ok({type:'admin-run',action:'restart'});const before=gameplay(f),r=await h.send(old);assert.equal(r.body.code,'STALE_CONTEXT');assert.deepEqual(gameplay(f),before);
  globalProofs.push('HTTP phase race and stale run replacement refused; current world preserved');
 }finally{await h.close();await f.close();}
});

test('public/static/admin diagnostics expose safe projections; read-only HTTP and stream cannot mutate',async()=>{
 const f=await adminFixture(),h=await adminHttp(f);try{
  await h.ok({type:'admin-phase',action:'hero'});const p=f.engine.publicSnapshot().players[0];await h.ok({type:'admin-bag-create',ownerId:p.id,cell:f.engine.publicSnapshot().map.entryCells[0],catalogIds:['shotgun']});
  await h.ok({type:'admin-enemy-spawn',kind:'fighter',count:1});await h.ok({type:'admin-player-hospital',playerId:f.engine.publicSnapshot().players[1].id});
  const item=f.engine.publicSnapshot().bags[0].items[0],priv=f.store.load().identities.map(i=>i.providerUserId),sentinels=[h.token,h.session.csrfToken,h.cookie.split('=')[1],...priv,f.file,'inherited-private-discord-sentinel','inherited-private-admin-sentinel'];
  const publicSnapshot=await h.get('/api/snapshot',false),adminSnapshot=await h.get('/api/admin/snapshot');assert.equal(isPublicSnapshot(publicSnapshot.body),true);assert.equal(isAdminSnapshot(adminSnapshot.body),true);
  assert.equal(publicSnapshot.body.players[0].id,p.id);assert.ok(publicSnapshot.body.players[0].hp>0);assert.ok(publicSnapshot.body.enemies[0].damage>0);assert.ok(publicSnapshot.body.bags.some(bag=>bag.items.some(entry=>entry.id===item.id&&entry.ownerId===p.id)));assert.ok(publicSnapshot.body.players.some(player=>player.lifeState==='hospitalized'&&player.hospitalRemainingWallMs>0));
  for(const path of ['/api/snapshot','/api/health','/api/admin/snapshot','/main.js','/art/asset-manifest.json','/','/admin']){
   const response=await fetch(h.origin+path,{headers:{Cookie:h.cookie}});assert.equal(response.status,200);const text=await response.text();for(const secret of sentinels)if(secret)assert.equal(text.includes(secret),false,path+' leaked a private sentinel');
  }
  assert.equal(await(await fetch(h.origin+'/')).text(),await(await fetch(h.origin+'/admin')).text());
  const custody=await h.get('/api/admin/custody/'+item.id);assert.equal(custody.status,200);assert.ok(custody.body.entries.some(entry=>entry.cause==='admin-test-bag'&&entry.ownerId===p.id));assert.equal((await h.get('/api/admin/custody/'+item.id,false)).status,401);
  await h.ok({type:'admin-phase',action:'td'});const td=(await h.get('/api/snapshot',false)).body;assert.equal(td.map.kind,'td');assert.ok(td.map.seed);assert.ok(td.map.routes.length>0&&td.map.routes.every(route=>route.cells.length>0));assert.ok(td.map.buildable.length>0);assert.ok(td.run.wave>0);for(const key of ['active','passive','lockedBudget'])assert.ok(Number.isFinite(td.difficulty[key]));assert.ok(Object.keys(td.difficulty.coefficients).length>0);assert.ok(td.difficulty.composition.length>0);
  const invalidBefore=durable(f),invalid=await h.post('/api/admin/command',h.envelope({type:'admin-forged-operation'}));assert.equal(invalid.status,400);assert.match(invalid.body.message,/[А-Яа-я]/);assert.deepEqual(durable(f),invalidBefore);
  const before=durable(f);for(const path of ['/api/snapshot','/api/health','/api/stream','/'])assert.equal((await h.post(path,{operation:{type:'admin-run',action:'lose'}})).status,405);
  const socket=new WebSocket(h.origin.replace('http:','ws:')+'/api/stream',{origin:h.origin});const frame=once(socket,'message');await once(socket,'open');const [wire]=await frame;const projected=JSON.parse(wire.toString());assert.equal(isPublicSnapshot(projected.snapshot),true);for(const secret of sentinels)if(secret)assert.equal(wire.toString().includes(secret),false);const closed=once(socket,'close');socket.send(JSON.stringify({type:'admin-run',action:'lose'}));assert.equal((await closed)[0],1008);assert.deepEqual(durable(f),before);
  const logout=await h.post('/api/admin/logout',{});assert.equal(logout.status,200);assert.equal((await h.get('/api/admin/snapshot')).status,401);assert.deepEqual(durable(f),before);
  for(const row of readManifest)row.http={status:'passed',evidence:'admin-complete-http: validated snapshot/custody/shared static reads; browser semantics pending'};
  globalProofs.push('real public/static/admin reads, private sentinels, spectator HTTP/stream refusal and logout');
 }finally{await h.close();await f.close();}
});

test('write only secret-free operation/source evidence after every matrix row succeeded',()=>{
 assert.equal(evidence.length,operationManifest.length);assert.ok(evidence.every(row=>row.http.status==='passed'));
 assert.equal(globalProofs.length,3);assert.ok(readManifest.every(row=>row.http?.status==='passed'));
 const directory=process.env.ADMIN_VERIFICATION_EVIDENCE_DIR;if(!directory)return;
 const revision=execFileSync('git',['-c','safe.directory='+resolve('.'),'rev-parse','HEAD'],{encoding:'utf8'}).trim();
 const files=['tests/admin-operation-manifest.mjs','tests/admin-http-helpers.mjs','tests/admin-helpers.mjs','tests/integration/admin-complete-http.test.mjs','tests/domain/web-admin.test.mjs','tests/acceptance/admin-verification-server.mjs','src/shared/contracts.ts','src/shared/validation.ts','src/application/engine.ts','src/application/admin-gameplay.ts','src/adapters/http.ts','src/adapters/admin-auth.ts','web/admin.ts','web/styles.css'];
 const sourceHashes=Object.fromEntries(files.map(file=>[file,createHash('sha256').update(readFileSync(file)).digest('hex')]));
 const report={schemaVersion:1,revision,sourceHashes,generatedAt:new Date().toISOString(),scope:'isolated real HTTP/engine/SQLite; no live credentials, Discord, deployment or external acceptance',completeness:assertOperationCompleteness(),operationRows:evidence,sourceOperationRequests,readRows:readManifest,globalProofs,engineEvidence:['tests/integration/admin-{operations,objects,behavior,difficulty,scenarios,security}.test.mjs','tests/acceptance/production.test.mjs: ten stable CLI actors move/activity/leave/restart','tests/domain/web-admin.test.mjs: VM regression only'],browserAcceptance:'pending supervisor; no screenshot claims'};
 const text=JSON.stringify(report,null,2)+'\n';assert.equal(/csrfToken|fd_admin=|disposable-http-|sim:admin-hero-/i.test(text),false);mkdirSync(directory,{recursive:true});writeFileSync(resolve(directory,'manifest.json'),text);
});
