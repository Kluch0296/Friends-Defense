import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,existsSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {createServer} from 'node:net';
import {once} from 'node:events';
import {execFileSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {ChannelType,ApplicationCommandOptionType,REST,Client} from 'discord.js';
import {WebSocket} from 'ws';
import {moduleAt,fixture,root,environment,commitWorld} from '../helpers.mjs';
const api=await moduleAt('tests/discord-exports.ts');
const {startDiscord,createEngine,loadDiscordAccess,bindPresentationLink,ownDiscordTransport,discordClientOptions}=api;
const {SQLiteStore}=await moduleAt('src/infrastructure/sqlite-store.ts');
const {loadGameConfig}=await moduleAt('src/domain/config.ts');
const {parseRuntimeConfig}=await moduleAt('src/infrastructure/runtime-config.ts');
const {startHttp}=await moduleAt('src/adapters/http.ts');
const {PLAYER_CAPABILITY_TYPES}=await moduleAt('src/application/commands.ts');
const {parseRussianCommand:parse}=await moduleAt('src/adapters/command-parser.ts');
const {syntaxCases}=await import('../command-syntax-fixtures.mjs');
const config=loadGameConfig(JSON.parse(readFileSync('config/game.json','utf8')));
function access(ids=['100','101']){const file=join(fixture(),'synthetic-access.json');writeFileSync(file,JSON.stringify({allowedUserIds:ids}));return loadDiscordAccess(file);}
function message(content='!старт',extra={}){const replies=[];const m={guildId:null,channel:{type:ChannelType.DM},author:{id:'100',bot:false,username:'nickname'},id:'200',system:false,webhookId:null,content,...extra,reply:async options=>{replies.push(options);return {};}};return {m,replies};}
function interaction(commandName='start',values={},extra={}){const replies=[],calls=[];const i={guildId:null,channel:{type:ChannelType.DM},user:{id:'100',bot:false},id:'300',commandName,options:{data:Object.entries(values).map(([name,value])=>({name,type:ApplicationCommandOptionType.String,value}))},isChatInputCommand:()=>true,deferred:false,replied:false,...extra,
 deferReply:async()=>{calls.push('defer');i.deferred=true;return {};},reply:async options=>{calls.push('reply');i.replied=true;replies.push(options);return {};},editReply:async options=>{calls.push('edit');replies.push(options);return {};},followUp:async options=>{calls.push('follow');replies.push(options);return {};}};return {i,replies,calls};}
const text=replies=>replies.map(r=>r.content).join('\n');
async function game(options={}){const file=join(fixture(),'world.sqlite');let wall=1000000;const clock={wallNow:()=>wall,monotonicNow:()=>0},store=new SQLiteStore(file),engine=await createEngine({store,config,clock,...options});bindPresentationLink(engine,'http://127.0.0.1:18084');return {file,clock,store,engine,time:value=>wall=value};}
async function freePort(){const server=createServer();server.listen(0,'127.0.0.1');await once(server,'listening');const port=server.address().port;await new Promise(r=>server.close(r));return port;}
function hospitalize(file,atWall,until){const direct=new SQLiteStore(file),base=direct.load().checkpoint,w=base.world,p=w.players[0];p.lifeState='hospitalized';p.hp=0;p.deployed=false;p.deployedMapId=null;p.position=null;p.task=null;p.hospitalAdmissionWallMs=atWall;p.hospitalUntilWallMs=until;p.recoveryReady=false;p.excludedWaveId=w.waveId;p.manualPassive=false;p.lastEngagementWallMs=atWall;commitWorld(direct,w,{expectedRevision:base.revision});direct.save('stage');direct.close();}

test('VG-1 informational DM commands never refresh engagement; activity turns auto-passive exactly 600000 ms after the last accepted world-changing command; denied bursts do not refresh',async()=>{
 const f=await game(),adapter=startDiscord(f.engine,{token:'',access:access(),clock:f.clock.wallNow});
 try{
  await adapter.handleMessage(message('!старт',{id:'500'}).m);
  const engaged=f.store.load().checkpoint.world.players[0].lastEngagementWallMs;
  for(const [command,id] of [['!статус','501'],['!помощь','502'],['!инвентарь','503'],['!магазин','504']]){f.time(f.clock.wallNow()+100000);const m=message(command,{id});await adapter.handleMessage(m.m);assert.equal(f.store.findReceipt('discord:'+id),null,command+' (8.3a T5: no receipt)');assert.equal(f.store.load().checkpoint.world.players[0].lastEngagementWallMs,engaged,command);}
  const last=engaged;
  f.time(last+599999);await f.engine.advance(last+599999,0);assert.equal(f.engine.publicSnapshot().players[0].activity,'active');
  f.time(last+600000);await f.engine.advance(last+600000,0);assert.equal(f.engine.publicSnapshot().players[0].activity,'auto-passive');
  const W=f.clock.wallNow();let denied=null;
  for(let n=0;n<12&&denied===null;n++){const id=String(600+n),m=message('!статус',{id});await adapter.handleMessage(m.m);if(/Слишком много команд/.test(text(m.replies)))denied=id;}
  assert.notEqual(denied,null,'burst exhaustion must produce a RATE_LIMITED refusal');
  assert.equal(f.store.load().checkpoint.world.players[0].lastEngagementWallMs,engaged);
  f.time(W+100);const late=message('!статус',{id:'699'});await adapter.handleMessage(late.m);
  assert.match(text(late.replies),/Слишком много команд/);assert.equal(f.store.findReceipt('discord:699'),null);assert.equal(f.store.findReceipt('discord:'+denied),null);
  assert.equal(f.store.load().checkpoint.world.players[0].lastEngagementWallMs,engaged);
 }finally{await adapter.close();await f.engine.close();}
});

test('VG-2 viewing never refreshes engagement; autonomous movement leaves it at E; activity flips at E+600000 on HTTP and WS',{timeout:120000},async()=>{
 const dir=fixture(),port=await freePort(),url='http://127.0.0.1:'+port,file=environment(dir,port),runtime=parseRuntimeConfig(['--config-env='+file],{},dir);
 let wall=1000000,mono=0;const clock={wallNow:()=>wall,monotonicNow:()=>mono};
 const store=new SQLiteStore(join(dir,'world.sqlite')),engine=await createEngine({store,config,clock}),http=await startHttp(engine,runtime,'dist/public',config.limits);
 const ctx=(id,actor='100')=>({kind:'discord',actorId:actor,commandId:'discord:'+id,receivedWallMs:wall});
 const snapshot=async()=>(await (await fetch(url+'/api/snapshot')).json());
 const frame=async()=>{const ws=new WebSocket(url.replace('http:','ws:')+'/api/stream',{origin:url});try{const [payload]=await once(ws,'message');return JSON.parse(payload.toString()).snapshot;}finally{ws.terminate();}};
 try{
  await engine.dispatch(ctx('join'),{type:'join'});
  const moved=await engine.dispatch(ctx('move'),{type:'move',cell:{x:34,y:22}});assert.equal(moved.ok,true);
  const E=store.load().checkpoint.world.players[0].lastEngagementWallMs;assert.equal(E,wall);assert.notEqual(engine.publicSnapshot().players[0].task,null);
  let steps=0;
  while(engine.publicSnapshot().players[0].task!==null){
   assert.ok(++steps<=3000,'movement did not complete within 3000 steps');mono+=50;wall+=50;await engine.advance(wall,mono);
   if(steps%20===0){const s=await snapshot(),fr=await frame();assert.equal(s.players[0].activity,'active');assert.equal(fr.players[0].activity,'active');assert.equal(store.load().checkpoint.world.players[0].lastEngagementWallMs,E);}
  }
  assert.ok(steps>0);
  await engine.dispatch(ctx('other-join','101'),{type:'join'});
  assert.equal(store.load().checkpoint.world.players[0].lastEngagementWallMs,E);
  wall=E+599999;await engine.advance(wall,mono);
  let s=await snapshot(),fr=await frame();assert.equal(s.players[0].activity,'active');assert.equal(fr.players[0].activity,'active');
  wall=E+600000;await engine.advance(wall,mono);
  s=await snapshot();fr=await frame();assert.equal(s.players[0].activity,'auto-passive');assert.equal(fr.players[0].activity,'auto-passive');
  assert.equal(store.load().checkpoint.world.players[0].lastEngagementWallMs,E);
 }finally{await http.close();await engine.close();}
});

test('VG-2 discharge: recovery readiness is autonomous and leaves engagement at E; activity turns auto-passive at E+600000',{timeout:60000},async()=>{
 const dir=fixture(),dbFile=join(dir,'world.sqlite');let wall=1000000,mono=0;const clock={wallNow:()=>wall,monotonicNow:()=>mono};
 let store=new SQLiteStore(dbFile),engine=await createEngine({store,config,clock});
 try{
  await engine.dispatch({kind:'discord',actorId:'100',commandId:'discord:join',receivedWallMs:wall},{type:'join'});
  const E=wall;await engine.close();
  hospitalize(dbFile,E,E+300000);
  store=new SQLiteStore(dbFile);engine=await createEngine({store,config,clock});
  wall=E+299999;await engine.advance(wall,mono);assert.equal(store.load().checkpoint.world.players[0].recoveryReady,false);
  wall=E+300000;await engine.advance(wall,mono);assert.equal(store.load().checkpoint.world.players[0].recoveryReady,true);
  assert.equal(store.load().checkpoint.world.players[0].lastEngagementWallMs,E);
  wall=E+599999;await engine.advance(wall,mono);assert.equal(engine.publicSnapshot().players[0].activity,'active');
  wall=E+600000;await engine.advance(wall,mono);assert.equal(engine.publicSnapshot().players[0].activity,'auto-passive');
  assert.equal(store.load().checkpoint.world.players[0].lastEngagementWallMs,E);
 }finally{await engine.close();}
});

test('VG-3 later-epic capability types refuse with their actual texts, leave economy/task/inventory unchanged and do not advance engagement',async()=>{
 const f=await game(),adapter=startDiscord(f.engine,{token:'',access:access(),clock:f.clock.wallNow}),seen=new Set();
 const starterItemId=()=>f.store.load().checkpoint.world.starterGrants[0].itemId;
 const state=()=>{const w=f.store.load().checkpoint.world,p=w.players[0];return {resources:structuredClone(p.resources),task:structuredClone(p.task),items:structuredClone(w.items),starterGrants:structuredClone(w.starterGrants),custody:structuredClone(f.store.custody(starterItemId()))};};
 const cases=syntaxCases.filter(([,c])=>PLAYER_CAPABILITY_TYPES.includes(c.type));
 try{
  await adapter.handleMessage(message('!старт',{id:'210'}).m);
  const engaged=f.store.load().checkpoint.world.players[0].lastEngagementWallMs;
  assert.ok(cases.length>=12);
  let id=300;
  for(const [command] of cases){
   const before=state();f.time(f.clock.wallNow()+300);const commandId=String(id++);const m=message(command,{id:commandId});await adapter.handleMessage(m.m);
   const receipt=f.store.findReceipt('discord:'+commandId);assert.ok(receipt,command);
   assert.ok(['CAPABILITY_UNAVAILABLE','WRONG_PHASE'].includes(receipt.result.code),command+' '+receipt.result.code);seen.add(receipt.result.code);
   assert.deepEqual(state(),before,command);
   assert.equal(f.store.load().checkpoint.world.players[0].lastEngagementWallMs,engaged,command+': a refused command is not engagement');
   const body=text(m.replies);assert.match(body,/Прежняя задача/,command);
   assert.ok(body.includes('Действие недоступно; проверьте фазу, уровень, открытие и время восстановления.'),command);
   if(receipt.result.code==='WRONG_PHASE')assert.ok(body.includes('Сейчас: '),command);
  }
  assert.ok(seen.has('WRONG_PHASE'),'at least one case must be WRONG_PHASE');assert.ok(seen.has('CAPABILITY_UNAVAILABLE'));
  await adapter.close();await f.engine.close();
  hospitalize(f.file,f.clock.wallNow(),f.clock.wallNow()+600000);
  const store=new SQLiteStore(f.file),engine=await createEngine({store,config,clock:f.clock}),life=startDiscord(engine,{token:'',access:access(),clock:f.clock.wallNow});
  try{
   const lifeBefore=structuredClone(store.load().checkpoint.world.players[0]);const m=message('!оборона',{id:'399'});await life.handleMessage(m.m);
   assert.equal(store.findReceipt('discord:399').result.code,'NOT_ALIVE');assert.match(text(m.replies),/Действие требует живого героя/);
   const after=store.load().checkpoint.world.players[0];assert.deepEqual(after.task,lifeBefore.task);assert.deepEqual(after.resources,lifeBefore.resources);assert.equal(after.lifeState,'hospitalized');
  }finally{await life.close();await engine.close();}
 }finally{await adapter.close();await f.engine.close();}
});

test('VG-5 pinned discord.js 14.27.0 / @discordjs/rest 2.6.3 internals used by discord-transport.ts keep the audited shape',async()=>{
 const M='discord-transport.ts / discord.ts rely on private discord.js internals; re-audit before upgrading';
 const require=createRequire(import.meta.url);
 const versionOf=specifier=>{let dir=dirname(require.resolve(specifier));for(;;){const file=join(dir,'package.json');if(existsSync(file)){const pkg=JSON.parse(readFileSync(file,'utf8'));if(pkg.name===specifier)return pkg.version;}const up=dirname(dir);if(up===dir)throw Error('package.json not found for '+specifier);dir=up;}};
 assert.equal(versionOf('discord.js'),'14.27.0',M);
 assert.equal(versionOf('@discordjs/rest'),'2.6.3',M);
 assert.equal(typeof REST.prototype.queueRequest,'function',M);
 assert.equal(typeof REST.prototype.request,'function',M);
 assert.equal(typeof REST.prototype.resolveRequest,'function',M);
 assert.equal(typeof REST.generateRouteData,'function',M);
 assert.equal(REST.generateRouteData('/interactions/1/tok/callback','POST').majorParameter,'burst',M);
 const rest=new REST();
 assert.equal(rest.hashes instanceof Map,true,M);
 assert.equal(typeof rest.globalRemaining,'number',M);
 const originalQueue=rest.queueRequest,originalRequest=rest.request,owner=ownDiscordTransport(rest);
 try{assert.notEqual(rest.queueRequest,originalQueue,M);assert.notEqual(rest.request,originalRequest,M);}
 finally{owner.stop();await owner.drain();owner.release();}
 assert.equal(rest.queueRequest,originalQueue,M);assert.equal(rest.request,originalRequest,M);
 const client=new Client(discordClientOptions());
 try{assert.equal(typeof client.ws.destroyed,'boolean',M);assert.equal(client.ws.destroyed,false,M);}
 finally{await client.destroy();}
});

// 8.3a (user decision 2026-11-07, T3): the reply goes out before the save. At reply time the receipt is accepted in memory and a
// separate SQLite connection does not see it yet; after the next save point (the soft stop) the separate connection sees both.
test('VG-7 DM and slash replies observe the accepted receipt in memory; a separate SQLite connection sees it after the next save',async()=>{
 const f=await game(),observed=[];
 const disk=id=>{const reader=new SQLiteStore(f.file);try{const receipt=reader.findReceipt('discord:'+id);return receipt?receipt.result.code:null;}finally{reader.close();}};
 const probe=id=>{const accepted=f.store.findReceipt('discord:'+id);observed.push({id,code:accepted?accepted.result.code:null,disk:disk(id)});};
 const adapter=startDiscord(f.engine,{token:'',access:access(),clock:f.clock.wallNow});
 try{
  const dm=message('!старт',{id:'200'});dm.m.reply=async options=>{probe('200');dm.replies.push(options);return {};};
  await adapter.handleMessage(dm.m);
  const slash=interaction('start');slash.i.editReply=async options=>{probe('300');slash.replies.push(options);return {};};
  await adapter.handleInteraction(slash.i);
  assert.ok(dm.replies.length>0&&slash.replies.length>0);
  assert.ok(observed.some(e=>e.id==='200')&&observed.some(e=>e.id==='300'),JSON.stringify(observed));
  assert.ok(observed.every(e=>e.code==='JOINED'&&e.disk===null),JSON.stringify(observed));
  await adapter.close();await f.engine.close();
  assert.deepEqual(['200','300'].map(disk),['JOINED','JOINED']);
 }finally{await adapter.close();await f.engine.close();}
});

test('VG-8 uppercased fixed aliases and targets parse exactly; opaque IDs keep their case; lowercase coordinates follow the case-insensitive coordinate contract',()=>{
 assert.deepEqual(parse('!КУПИТЬ ВИНТОВКА'),{type:'buy',catalogId:'rifle'});
 assert.deepEqual(parse('!ОРУЖИЕ ВИНТОВКА'),{type:'equip',selector:'rifle'});
 assert.deepEqual(parse('!башня МОРОЗ К13'),{type:'build-tower',kind:'frost',cell:{x:11,y:12}});
 assert.deepEqual(parse('!укрепление БАРРИКАДА К13'),{type:'build-fort',kind:'barricade',cell:{x:11,y:12}});
 assert.deepEqual(parse('!ремонт СТЕНА'),{type:'repair',target:'wall'});
 assert.deepEqual(parse('!ремонт ЯДРО'),{type:'repair',target:'core'});
 assert.deepEqual(parse('!использовать АПТЕЧКА'),{type:'use-consumable',catalogId:'medkit'});
 assert.deepEqual(parse('!использовать medkit'),{type:'use-consumable',catalogId:'medkit'});
 assert.deepEqual(parse('!КУПИТЬ CATALOG_AA'),{type:'buy',catalogId:'CATALOG_AA'});
 assert.deepEqual(parse('!ЭКИПИРОВАТЬ Item_Aa'),{type:'equip',selector:'Item_Aa'});
 assert.deepEqual(parse('!к13'),{type:'move',cell:{x:11,y:12}});
 assert.deepEqual(parse('!башня мороз к13'),{type:'build-tower',kind:'frost',cell:{x:11,y:12}});
 assert.ok(syntaxCases.some(([t,c])=>t==='!использовать medkit'&&c.catalogId==='medkit'));
});

test('VG-9 oversized authored slash pages keep edit/follow-up bounds, well-formed content and no mentions while the receipt stays byte-exact',async()=>{
 const file=join(fixture(),'world.sqlite'),store=new SQLiteStore(file);let wall=1000000;
 const pages=['😀'.repeat(1900),'Я'.repeat(1900),...Array.from({length:8},(_,i)=>'Авторская страница '+i)],data={entityId:'declared_entity',remainingWallMs:125,required:{ore:2},textPages:pages};
 const engine=await createEngine({store,config,clock:{wallNow:()=>wall,monotonicNow:()=>0},domains:{player:{mine:()=>({ok:true,code:'AUTHORED_PAGES',message:'Авторский ответ.',data})}}});
 bindPresentationLink(engine,'http://127.0.0.1:18084');
 const adapter=startDiscord(engine,{token:'',access:access(),clock:()=>wall});
 try{
  await adapter.handleInteraction(interaction('start',{},{id:'400'}).i);
  wall+=300;
  const command=interaction('mine',{},{id:'401'});await adapter.handleInteraction(command.i);
  const receipt=store.findReceipt('discord:401').result;
  assert.equal(receipt.code,'AUTHORED_PAGES');assert.equal(receipt.message,'Авторский ответ.');assert.equal(JSON.stringify(receipt.data.textPages),JSON.stringify(pages));assert.equal(receipt.data.entityId,data.entityId);
  const sent=command.replies.map(r=>r.content);
  assert.ok(sent.length>0&&sent.length<=8,'calls '+sent.length);
  assert.ok(sent.every(c=>c.length<=1900&&c===c.toWellFormed()));
  assert.ok(Buffer.byteLength(sent.join(''),'utf8')<=11000);
  assert.ok(command.calls.filter(c=>c!=='defer').length<=8);
  for(const reply of command.replies)assert.deepEqual(reply.allowedMentions,{parse:[],repliedUser:false});
 }finally{await adapter.close();await engine.close();}
});

test('VG-11 secret files are git-ignored by the repository',()=>{
 const lines=readFileSync(join(root,'.gitignore'),'utf8').split(/\r?\n/).map(line=>line.trim());
 for(const pattern of ['.env','.discord-access.json'])assert.ok(lines.includes(pattern),'.gitignore must list '+pattern);
 if(existsSync(join(root,'.git')))for(const path of ['.env','.discord-access.json'])assert.doesNotThrow(()=>execFileSync('git',['check-ignore','-q',path],{cwd:root,stdio:'ignore'}),path+' must be ignored by git');
});
