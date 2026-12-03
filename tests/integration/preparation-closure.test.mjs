import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import {join} from 'node:path';import {DatabaseSync} from 'node:sqlite';import {moduleAt,fixture,taskPayouts} from '../helpers.mjs';
const {SQLiteStore}=await moduleAt('src/infrastructure/sqlite-store.ts'),{createEngine,gameplayDomains}=await moduleAt('tests/foundation-exports.ts'),{loadGameConfig}=await moduleAt('src/domain/config.ts'),{parseRussianCommand}=await moduleAt('src/adapters/command-parser.ts');
const base=JSON.parse(readFileSync('config/game.json','utf8')),config=loadGameConfig(base);
const configWith=f=>{const c=structuredClone(base);f(c);return loadGameConfig(c);};
async function camp({config:cfg=config,domains=gameplayDomains()}={}){
 // 8.3b V1: reward rows are gone; rows() lists the finished camp tasks seen in the committed worlds (helpers.mjs taskPayouts).
 const {rows:committed,track}=taskPayouts(cfg);
 const file=join(fixture(),'world.sqlite');let wall=1000000,mono=0,store=track(new SQLiteStore(file));const clock={wallNow:()=>wall,monotonicNow:()=>mono};
 let engine=await createEngine({store,config:cfg,clock,testMode:true,domains});
 const say=(text,id,actor='a')=>{const c=parseRussianCommand(text,36,26);assert.equal('code' in c&&!('type' in c),false,text);wall+=300;return engine.dispatch({kind:'simulator',actorId:'sim:'+actor,commandId:'sim:'+id,receivedWallMs:wall},c);};
 const admin=(operation,id)=>engine.dispatch({kind:'admin',actorId:'admin',commandId:'admin:'+id,receivedWallMs:wall},operation);
 const tick=async(k=1)=>{for(let i=0;i<k;i++){mono+=50;wall+=50;await engine.advance(wall,mono);}};
 // Ten monotonic ms give one 50 ms game step at speed 5; 200 wall ms forces a publication so the cached gameMs is current.
 const fine=async()=>{mono+=10;wall+=200;await engine.advance(wall,mono);};
 const gameMs=()=>engine.publicSnapshot().gameMs;
 const me=()=>engine.publicSnapshot().players[0];
 const hero=i=>engine.publicSnapshot().players[i];
 const profile=p=>({level:p.level,xp:p.xp,skills:p.skills,unlocks:p.unlocks,achievements:p.achievements,resources:p.resources,maxHp:p.maxHp,task:p.task,position:p.position,inventory:p.inventory.map(i=>({id:i.id,catalogId:i.catalogId,equipped:i.equipped}))});
 const world=()=>store.load().checkpoint.world;
 const rows=(prefix='')=>committed.filter(r=>r.eventId.startsWith(prefix));
 const custody=()=>{const db=new DatabaseSync(file,{readOnly:true});try{return db.prepare('SELECT json FROM custody_events ORDER BY rowid').all().map(r=>JSON.parse(r.json));}finally{db.close();}};
 const reopen=async(offlineWallMs=0)=>{await engine.close();wall+=offlineWallMs;store=track(new SQLiteStore(file));engine=await createEngine({store,config:cfg,clock,testMode:true,domains});};
 const untilArrived=async()=>{for(let i=0;;i++){assert.ok(i<1000,'arrival not reached');const t=me().task;if(t&&t.dueGameMs!==null)return;await tick();}};
 // run24: a station task repeats. untilIdle waits for the current period to finish and stops its automatic repeat with !отмена,
 // which refunds the next period's escrow, so the hero is idle with the wallet of one finished period (untilRepeat keeps the repeat).
 let stops=0;
 const untilRepeat=async()=>{const first=me().task?.id;for(let i=0;;i++){assert.ok(i<2000,'task not finished');const t=me().task;if(t===null||t.id!==first)return t;await tick();}};
 const untilIdle=async()=>{const next=await untilRepeat();if(next){const r=await say('!отмена','run24-stop-'+(++stops));assert.equal(r.ok,true,'stop the repeat');assert.equal(me().task,null);}};
 return {file,say,admin,tick,fine,gameMs,me,hero,profile,world,rows,custody,reopen,untilArrived,untilIdle,untilRepeat,get engine(){return engine;},get store(){return store;}};
}
const start=async f=>{assert.equal((await f.say('!старт','join')).ok,true);assert.equal((await f.admin({type:'admin-time',speed:5},'speed')).ok,true);};
const done=async(f,text,id)=>{const r=await f.say(text,id);assert.equal(r.ok,true,text);await f.untilIdle();return r;};
const sumOf=list=>list.reduce((sum,r)=>sum+r.amount,0);
const key=t=>({id:t.id,startedGameMs:t.startedGameMs,dueGameMs:t.dueGameMs});

test('preparation: no unattended start — idle, manual-passive and finished heroes never train, mine or buy without a command',async()=>{
 // Tuned inactivity threshold; the 600 000 ms boundary itself is proven by the foundation activity tests. Hero c is kept active by the admin activity operation: !статус is no longer engagement.
 // This AFK/economy regression intentionally runs through several minutes of synthetic game time; isolate it from the production 180 s Preparation deadline.
 const f=await camp({config:configWith(c=>{c.activity.inactiveWallMs=30000;c.phases.preparationGameMs=900000;})});
 let kn=0;const keep=async k=>{for(let i=0;i<k;i+=100){await f.tick(Math.min(100,k-i));assert.equal((await f.admin({type:'admin-player-activity',playerId:f.hero(2).id,mode:'active'},'keep'+(++kn))).ok,true);}};
 try{
  assert.equal((await f.say('!старт','ja')).ok,true);assert.equal((await f.say('!старт','jb','b')).ok,true);assert.equal((await f.say('!старт','jc','c')).ok,true);assert.equal((await f.admin({type:'admin-time',speed:5},'speed')).ok,true);
  const b0=f.profile(f.hero(1)),c0=f.profile(f.hero(2));assert.deepEqual(b0.resources,{coins:160,ore:4,medkits:1});assert.equal(b0.task,null);
  await done(f,'!тир','a1');assert.equal((await f.admin({type:'admin-player-activity',playerId:f.hero(2).id,mode:'active'},'keep'+(++kn))).ok,true);await done(f,'!руда','a2');
  assert.equal(f.hero(0).xp,20);assert.equal(f.hero(0).skills.shooting,1);assert.equal(f.hero(0).resources.coins,175);assert.equal(f.hero(0).resources.ore,7);
  const ra=f.rows('task:').length;assert.equal(ra,5);
  const g=f.gameMs();await keep(800);
  assert.ok(f.gameMs()-g>=160000,'gameMs advanced '+(f.gameMs()-g));assert.equal(f.engine.publicSnapshot().pauseReasons.includes('no-active-players'),false);
  assert.equal(f.hero(1).activity,'auto-passive');assert.equal(f.hero(0).activity,'auto-passive');assert.equal(f.hero(2).activity,'active');
  assert.equal(f.hero(0).task,null);assert.equal(f.hero(0).xp,20);assert.equal(f.hero(0).resources.coins,175);assert.equal(f.hero(0).resources.ore,7);assert.equal(f.rows('task:').length,ra);
  assert.deepEqual(f.profile(f.hero(1)),b0);assert.deepEqual(f.profile(f.hero(2)),c0);
  assert.equal(f.rows().some(r=>r.shares.some(s=>s.playerId===f.hero(1).id||s.playerId===f.hero(2).id)),false,'the other heroes finish no camp task');
  assert.equal(f.custody().filter(c=>c.cause==='purchase').length,0);
  const a3=await f.say('!тир','a3');assert.equal(a3.ok,true);assert.equal(a3.code,'TASK_ROUTED');const tid=a3.data.entityId;assert.equal(f.hero(0).resources.coins,175);assert.equal(f.hero(0).activity,'auto-passive','a camp command is not engagement: the hero stays auto-passive');
  const pas=await f.admin({type:'admin-player-activity',playerId:f.hero(0).id,mode:'manual-passive'},'a4');assert.equal(pas.ok,true);assert.equal(f.hero(0).activity,'manual-passive');assert.equal(f.hero(0).task.id,tid);
  assert.equal((await f.admin({type:'admin-player-activity',playerId:f.hero(2).id,mode:'active'},'keep'+(++kn))).ok,true);await f.untilIdle();
  assert.equal(f.hero(0).level,2);assert.equal(f.hero(0).xp,0);assert.equal(f.hero(0).skills.shooting,2);assert.equal(f.hero(0).resources.coins,175);
  assert.equal(f.rows('task:').filter(r=>r.eventId==='task:'+tid+':train-shooting').length,1);
  const g2=f.gameMs();await keep(800);
  assert.ok(f.gameMs()-g2>=160000,'gameMs advanced '+(f.gameMs()-g2));
  assert.equal(f.hero(0).task,null);assert.equal(f.hero(0).level,2);assert.equal(f.hero(0).xp,0);assert.equal(f.hero(0).resources.coins,175);assert.equal(f.hero(0).activity,'manual-passive');
  assert.equal(f.rows('task:').length,ra+2);assert.deepEqual(f.profile(f.hero(1)),b0);assert.deepEqual(f.profile(f.hero(2)),c0);
  await f.reopen();assert.equal((await f.admin({type:'admin-player-activity',playerId:f.hero(2).id,mode:'active'},'keep'+(++kn))).ok,true);
  const g3=f.gameMs();await keep(400);assert.ok(f.gameMs()-g3>=80000,'gameMs advanced '+(f.gameMs()-g3));
  assert.equal(f.hero(0).task,null);assert.equal(f.hero(0).level,2);assert.equal(f.hero(0).xp,0);assert.equal(f.hero(0).resources.coins,175);assert.equal(f.hero(0).activity,'manual-passive');
  assert.deepEqual(f.profile(f.hero(1)),b0);assert.deepEqual(f.profile(f.hero(2)),c0);assert.equal(f.rows('task:').length,ra+2);assert.equal(f.custody().filter(c=>c.cause==='purchase').length,0);
 }finally{await f.engine.close();}
});

test('preparation: duplicates and replays never extend a task; a new order keeps accumulated work and replays never pay twice',async()=>{
 // The task/restart matrix may advance more than one production Preparation; retain its legacy camp-only scope with an isolated synthetic duration.
 const f=await camp({config:configWith(c=>{c.phases.preparationGameMs=900000;})});
 try{
  await start(f);
  const t1=await f.say('!тир','t1');assert.equal(t1.code,'TASK_ROUTED');assert.equal(f.me().resources.coins,160);
  await f.tick(3);assert.equal(f.me().task.dueGameMs,null);assert.deepEqual(await f.say('!тир','t1'),t1);assert.equal(f.me().task.id,t1.data.entityId);assert.equal(f.me().resources.coins,160);
  await f.untilArrived();const k1=key(f.me().task);assert.equal(k1.dueGameMs-k1.startedGameMs,40000);
  await f.tick(10);
  assert.deepEqual(await f.say('!тир','t1'),t1);assert.deepEqual(key(f.me().task),k1);assert.equal(f.me().resources.coins,160);assert.equal(f.rows('task:').length,0);
  const c=await f.say('!руда','t1');assert.equal(c.ok,false);assert.equal(c.code,'IDEMPOTENCY_CONFLICT');assert.deepEqual(key(f.me().task),k1);assert.equal(f.me().resources.coins,160);
  const t2=await f.say('!тир','t2');assert.equal(t2.ok,true);assert.equal(t2.code,'TASK_STARTED');const k2=key(f.me().task);
  assert.notEqual(k2.id,k1.id);assert.ok(k2.startedGameMs>=k1.startedGameMs);assert.equal(k2.dueGameMs,k1.dueGameMs);assert.equal(f.me().resources.coins,160);
  await f.tick(10);
  assert.deepEqual(await f.say('!тир','t2'),t2);assert.deepEqual(key(f.me().task),k2);
  for(let i=0;i<5000&&f.me().task.dueGameMs-f.gameMs()>50;i++)await f.fine();
  assert.equal(f.me().task.dueGameMs-f.gameMs(),50);assert.equal(f.me().task.id,k2.id);assert.equal(f.rows('task:').length,0);
  // run24: the period finishes exactly at dueGameMs and the automatic repeat starts its next period at that instant; !отмена stops it.
  await f.fine();assert.notEqual(f.me().task?.id??null,k2.id,'task must finish exactly at dueGameMs');assert.equal(f.me().task.startedGameMs,k2.dueGameMs);assert.equal(f.rows('task:').filter(r=>r.eventId==='task:'+k2.id+':train-shooting').length,1);
  assert.equal(f.me().resources.coins,160);assert.equal((await f.say('!отмена','t2-stop')).ok,true);assert.equal(f.me().task,null);
  assert.equal(f.me().xp,20);assert.equal(f.me().skills.shooting,1);assert.equal(f.me().resources.coins,160);
  const ledger=f.rows('task:');assert.equal(ledger.some(r=>r.eventId.includes(k1.id)),false);
  assert.equal(ledger.filter(r=>r.eventId==='task:'+k2.id+':train-shooting').length,1);
  const xpRows=ledger.filter(r=>r.eventId==='task:'+k2.id+':xp');assert.equal(xpRows.length,1);assert.equal(xpRows[0].amount,20);
  assert.equal(ledger.length,2);
  await f.tick(400);
  assert.equal(f.me().task,null);assert.equal(f.rows('task:').length,2);
  assert.deepEqual(await f.say('!тир','t1'),t1);assert.deepEqual(await f.say('!тир','t2'),t2);
  assert.equal(f.me().task,null);assert.equal(f.me().xp,20);assert.equal(f.me().resources.coins,160);assert.equal(f.rows('task:').length,2);
  await f.reopen();
  assert.deepEqual(await f.say('!тир','t1'),t1);assert.deepEqual(await f.say('!тир','t2'),t2);
  assert.equal(f.me().task,null);assert.equal(f.me().xp,20);assert.equal(f.me().resources.coins,160);assert.equal(f.rows('task:').length,2);
  const m1=await f.say('!руда','m1');assert.equal(m1.code,'TASK_ROUTED');
  await f.tick(3);assert.equal(f.me().task.dueGameMs,null);const mid=f.me().task.id;await f.fine();const g0=f.gameMs();
  await f.reopen(120000);assert.equal(f.me().task.id,mid);assert.equal(f.me().task.dueGameMs,null);assert.ok(f.gameMs()<=g0,'offline catch-up '+f.gameMs()+' > '+g0);
  assert.deepEqual(await f.say('!руда','m1'),m1);
  await f.untilArrived();const k3=key(f.me().task);assert.equal(k3.dueGameMs-k3.startedGameMs,15000);
  await f.tick(10);
  assert.deepEqual(await f.say('!руда','m1'),m1);assert.deepEqual(key(f.me().task),k3);
  await f.fine();const g1=f.gameMs();await f.reopen(120000);assert.deepEqual(key(f.me().task),k3);assert.ok(f.gameMs()<=g1,'offline catch-up '+f.gameMs()+' > '+g1);
  for(let i=0;i<5000&&f.me().task.dueGameMs-f.gameMs()>50;i++)await f.fine();
  assert.equal(f.me().task.id,k3.id);assert.equal(f.rows('task:').filter(r=>r.eventId==='task:'+k3.id+':mine').length,0);
  await f.fine();assert.notEqual(f.me().task?.id??null,k3.id,'task must finish exactly at dueGameMs');assert.equal(f.me().task.startedGameMs,k3.dueGameMs);assert.equal(f.rows('task:').filter(r=>r.eventId==='task:'+k3.id+':mine').length,1);
  assert.equal((await f.say('!отмена','m1-stop')).ok,true);assert.equal(f.me().task,null);
  assert.equal(f.me().resources.coins,175);assert.equal(f.me().resources.ore,7);
  assert.equal(f.rows('task:').filter(r=>r.eventId==='task:'+k3.id+':mine').length,1);assert.equal(f.rows('task:').length,5);
  assert.deepEqual(await f.say('!руда','m1'),m1);assert.equal(f.me().resources.coins,175);assert.equal(f.me().resources.ore,7);assert.equal(f.rows('task:').length,5);
  for(const id of new Set(f.rows('task:').map(r=>r.eventId.split(':')[1])))assert.equal(f.rows('task:').filter(r=>r.unit==='none'&&r.eventId.split(':')[1]===id).length,1,id);
 }finally{await f.engine.close();}
});
