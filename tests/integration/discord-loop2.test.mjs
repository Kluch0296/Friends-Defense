import test,{before} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {connect} from 'node:net';
import {spawn} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import {Client,ClientApplication,ChatInputCommandInteraction,ChannelType,Events} from 'discord.js';
import {moduleAt,fixture,waitFor,root,secret,commitWorld as commitWorldBatch} from '../helpers.mjs';
const {startDiscord,createEngine,loadDiscordAccess,bindPresentationLink,discordSlashCatalog,ownDiscordTransport,safeReplyText}=await moduleAt('tests/discord-exports.ts');
const {SQLiteStore}=await moduleAt('src/infrastructure/sqlite-store.ts'),{loadGameConfig}=await moduleAt('src/domain/config.ts');
const {startSimulator,simulatorAddress}=await moduleAt('src/adapters/simulator.ts');
const config=loadGameConfig(JSON.parse(readFileSync('config/game.json','utf8'))),pause=()=>new Promise(r=>setImmediate(r));
function access(ids=['100','101']){const file=join(fixture(),'synthetic-access.json');writeFileSync(file,JSON.stringify({allowedUserIds:ids}));return loadDiscordAccess(file);}
const result={ok:true,code:'STATUS',message:'Сохранённый ответ',commandId:'discord:200',snapshotSessionEpoch:'epoch',snapshotSeq:1};
function message(content='!статус',author='100',id='200'){const replies=[];return {replies,m:{guildId:null,channel:{type:ChannelType.DM},author:{id:author,bot:false},id,webhookId:null,system:false,content,reply:async o=>{replies.push(o);}}};}
function interaction(client,author='101',id='100000000000000001'){const replies=[];const i={client,guildId:null,channel:{type:ChannelType.DM},user:{id:author,bot:false},id,token:'synthetic-continuation',commandName:'status',options:{data:[]},isChatInputCommand:()=>true,deferred:false,replied:false,deferReply:ChatInputCommandInteraction.prototype.deferReply,editReply:ChatInputCommandInteraction.prototype.editReply,followUp:ChatInputCommandInteraction.prototype.followUp,webhook:{editMessage:async(_,o)=>{replies.push(o);},send:async o=>replies.push(o)}};return {i,replies};}
function sdkClient(fetch){const c=new Client({intents:[]});c.rest.setToken('synthetic-only');c.rest.options.makeRequest=fetch;c.application=new ClientApplication(c,{id:'100000000000000000',name:'synthetic',flags:0});c.login=async()=>{};return c;}
function response(body,headers={}){return new Response(JSON.stringify(body),{status:200,headers:{'Content-Type':'application/json',...headers}});}
async function game(selected=config,options={}){const file=join(fixture(),'world.sqlite'),clock={wallNow:()=>1000000,monotonicNow:()=>0},store=new SQLiteStore(file),engine=await createEngine({store,config:selected,clock,...options});bindPresentationLink(engine,'http://127.0.0.1:18084');return {file,clock,store,engine};}
function commitWorld(store,world,custodyInserts=[]){const loaded=store.load().checkpoint;commitWorldBatch(store,world,{expectedRevision:loaded.revision,custodyInserts});store.save('stage');}

test('one approved flood holds only its bounded deliveries while another approved DM and actual SDK slash ACK/control proceed',async()=>{
 let release;const gate=new Promise(r=>release=r),calls=[];let callbacks=0,held=0;
 const client=sdkClient(async url=>{assert.ok(url.includes('/callback'));callbacks++;return response({});});
 const engine={publicSnapshot:()=>({map:{width:36,height:26}}),dispatch:async(ctx)=>{calls.push(ctx.actorId);return result;}};
 const adapter=startDiscord(engine,{token:'synthetic.components.token',clientFactory:()=>client,access:access()});const pending=[];
 try{
  for(let n=0;n<1000;n++){const m=message('!статус','100',String(1000+n));m.m.reply=async()=>{held++;await gate;};pending.push(adapter.handleMessage(m.m));}
  await pause();assert.equal(calls.filter(id=>id==='100').length,32);assert.equal(held,34);
  const other=message('  !статус  ','101','5000');await adapter.handleMessage(other.m);assert.equal(other.replies[0].content,result.message);
  const slash=interaction(client);await adapter.handleInteraction(slash.i);assert.equal(callbacks,1);assert.equal(slash.i.deferred,true);assert.equal(slash.replies[0].content,result.message);assert.equal(calls.filter(id=>id==='101').length,2);
  release();await Promise.all(pending);
  const reclaimed=message('!статус','100','7000');await adapter.handleMessage(reclaimed.m);assert.equal(reclaimed.replies.length,1);
 }finally{release();await Promise.all(pending);await adapter.close();}
});

test('actual SDK owned-name upserts honor changing short bucket windows and 429 retry headers, preserving unrelated commands',async()=>{
 const writes=[],times=[];let rejected=false;
 const client=sdkClient(async(url,init)=>{
  assert.ok(url.endsWith('/commands'));if(init.method==='GET')return response([]);const command=JSON.parse(init.body);
  if(command.name==='mine'&&!rejected){rejected=true;return new Response(JSON.stringify({retry_after:0.015}),{status:429,headers:{'Content-Type':'application/json','Retry-After':'0.015','X-RateLimit-Bucket':'owned-catalog','X-RateLimit-Remaining':'0','X-RateLimit-Reset-After':'0.015'}});}
  writes.push(command.name);times.push(Date.now());return response({id:String(200000000000000000n+BigInt(writes.length)),application_id:'100000000000000000',version:'100000000000000000',...command},{'X-RateLimit-Bucket':'owned-catalog','X-RateLimit-Limit':'2','X-RateLimit-Remaining':writes.length%2?'1':'0','X-RateLimit-Reset-After':writes.length%2?'0.010':'0.020'});
 });client.rest.options.offset=0;const unrelated={name:'unrelated-command'};client.application.commands.cache.set('999999999999999999',unrelated);
 const adapter=startDiscord({publicSnapshot:()=>({map:{width:36,height:26}}),dispatch:async()=>result},{token:'synthetic.components.token',clientFactory:()=>client,access:access(),registerSlash:true,replyTimeoutMs:1000});
 try{client.emit(Events.ClientReady);await waitFor(()=>adapter.slashRegistrationStatus()==='ready');assert.deepEqual(writes,discordSlashCatalog().map(c=>c.name));assert.equal(client.application.commands.cache.get('999999999999999999'),unrelated);for(let n=2;n<times.length;n+=2)assert.ok(times[n]-times[n-1]>=12,'primary bucket window observed');}
 finally{await adapter.close();const count=writes.length;await pause();assert.equal(writes.length,count);}
});

test('queued long REST window aborts on deadline or close, initial interaction callback stays independent, destroy errors still drain started fetch',async()=>{
 const trace=[];let count=0;
 const client=sdkClient(async(url,init)=>{
  if(url.includes('/callback')){trace.push('callback');return response({});}
  count++;if(count===1)return response({id:'200000000000000001',application_id:'100000000000000000',version:'100000000000000000',...JSON.parse(init.body)},{'X-RateLimit-Bucket':'long','X-RateLimit-Remaining':'0','X-RateLimit-Reset-After':'1'});
  trace.push('started');await new Promise((_,reject)=>init.signal.addEventListener('abort',()=>{trace.push('abort');setTimeout(()=>{trace.push('settled');reject(new DOMException('Aborted','AbortError'));},25);},{once:true}));throw Error('unreachable');
 });client.rest.options.offset=0;const owner=ownDiscordTransport(client.rest);
 try{
  await owner.run(()=>client.application.commands.create(discordSlashCatalog()[0]),1000);
  const pending=owner.run(()=>client.application.commands.create(discordSlashCatalog()[1]),1000).catch(e=>e);await pause();
  const callback=interaction(client);await owner.run(()=>callback.i.deferReply(),200);assert.equal(callback.i.deferred,true);assert.deepEqual(trace,['callback']);
  const before=Date.now();owner.stop();await Promise.all([pending,owner.drain()]);assert.ok(Date.now()-before<200);assert.equal(count,1);
 }finally{owner.stop();await owner.drain();owner.release();await client.destroy();}
 const delayed=sdkClient(async(_,init)=>{trace.push('destroy-started');await new Promise((_,reject)=>init.signal.addEventListener('abort',()=>{trace.push('destroy-abort');setTimeout(()=>{trace.push('destroy-settled');reject(new DOMException('Aborted','AbortError'));},25);},{once:true}));throw Error('unreachable');});
 const destroy=delayed.destroy.bind(delayed);delayed.destroy=async()=>{await destroy();throw Error('SYNTHETIC_DESTROY');};
 const baseline=delayed.eventNames(),adapter=startDiscord({publicSnapshot:()=>({map:{width:36,height:26}}),dispatch:async()=>result},{token:'synthetic.components.token',clientFactory:()=>delayed,access:access(),registerSlash:true});
 delayed.emit(Events.ClientReady);await waitFor(()=>trace.includes('destroy-started'));let finished=false;const closing=adapter.close().catch(e=>{assert.equal(e.message,'SYNTHETIC_DESTROY');finished=true;});await pause();assert.equal(finished,false);await closing;assert.equal(trace.at(-1),'destroy-settled');assert.equal(adapter.slashRegistrationStatus(),'failed');assert.deepEqual(delayed.eventNames(),baseline);
});

// The bundle is built once in before(), outside the timed body of the owned-lifecycle test.
let ownedDir,ownedModule;before(async()=>{ownedDir=fixture();ownedModule=join(ownedDir,'owned-sdk.mjs');await build({entryPoints:[join(root,'tests/discord-exports.ts')],outfile:ownedModule,bundle:true,platform:'node',format:'esm',target:'node24',packages:'external'});});
test('owned long SDK wait leaves no referenced timer keeping a closed child process alive',{timeout:60000},async t=>{
 const dir=ownedDir,module=ownedModule;
 const code=`const event=(kind,data={})=>console.log(JSON.stringify({kind,wall:Date.now(),mono:performance.now(),...data}));event('bootstrap');
 const {Client,ClientApplication}=await import('discord.js');event('sdk-imported');const {ownDiscordTransport,discordSlashCatalog}=await import(${JSON.stringify(pathToFileURL(module).href)});event('transport-imported');
 const c=new Client({intents:[]});c.rest.setToken('synthetic');c.rest.options.offset=0;c.application=new ClientApplication(c,{id:'100000000000000000',name:'synthetic',flags:0});let n=0;
 c.rest.options.makeRequest=async(_,init)=>{n++;event('fetch',{n});return new Response(JSON.stringify({id:'200000000000000001',application_id:'100000000000000000',version:'100000000000000000',...JSON.parse(init.body)}),{headers:{'Content-Type':'application/json','X-RateLimit-Bucket':'window','X-RateLimit-Remaining':'0','X-RateLimit-Reset-After':'60'}});};
 const o=ownDiscordTransport(c.rest);event('ready');await o.run(()=>c.application.commands.create(discordSlashCatalog()[0]),1000);const p=o.run(()=>c.application.commands.create(discordSlashCatalog()[1]),20).catch(()=>{});await p;event('close-start');o.stop();await o.drain();o.release();await c.destroy();event('drained',{n});process.once('beforeExit',()=>event('beforeExit'));process.once('exit',()=>event('exit'));`;
 const spawned=Date.now(),child=spawn(process.execPath,['--input-type=module','--eval',code],{cwd:root,stdio:['ignore','pipe','pipe'],windowsHide:true});const events=[];let output='',buffer='',errors='',timer,exitedAt=null;
 const completed=new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',()=>{exitedAt=Date.now();});child.once('close',code=>resolve(code));});
 const deadline=new Promise((_,reject)=>{
  // Import/setup uses a 45 s allowance (the bundle is built in before()). The unchanged
  // 2500ms ownership/exit bound begins only once the real transport is ready.
  timer=setTimeout(()=>reject(Error('child import/setup did not become ready')),45000);
  child.stdout.on('data',data=>{output+=data;buffer+=data;let newline;while((newline=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,newline);buffer=buffer.slice(newline+1);const event=JSON.parse(line);events.push(event);if(event.kind==='ready'){clearTimeout(timer);timer=setTimeout(()=>reject(Error('owned rate timer survived ready/close')),2500);}}});
 });child.stderr.on('data',d=>errors+=d);
 try{const exit=await Promise.race([completed,deadline]);assert.equal(exit,0,errors);const ready=events.find(e=>e.kind==='ready'),close=events.find(e=>e.kind==='close-start'),drained=events.find(e=>e.kind==='drained'),ended=events.find(e=>e.kind==='exit');assert.ok(ready&&close&&drained&&ended,output);assert.equal(drained.n,1);assert.equal(events.filter(e=>e.kind==='fetch').length,1);assert.ok(close.mono>=ready.mono&&drained.mono>=close.mono);assert.ok(ended.mono-ready.mono<2500,'owned ready-to-exit interval remains bounded');t.diagnostic(JSON.stringify({spawnToReadyMs:ready.wall-spawned,readyToDrainedMs:drained.mono-ready.mono,drainedToExitMs:ended.mono-drained.mono,events}));}
 finally{clearTimeout(timer);if(child.exitCode===null&&child.signalCode===null)child.kill();await completed;writeFileSync(join(dir,'owned-sdk-lifecycle.json'),JSON.stringify({spawned,exitedAt,events,errors},null,2));}
});

test('blank authored pages cannot hide useful retained content; comparison meaning and mention safety survive delivery without altering receipt',async()=>{
 const pages=[...Array(6).fill(' '.repeat(1900)),'HP < 30; cost > 5; <@100> @everyone'];const retained={...result,data:{textPages:pages}};
 const adapter=startDiscord({publicSnapshot:()=>({map:{width:36,height:26}}),dispatch:async()=>retained},{token:'',access:access()});try{const m=message();await adapter.handleMessage(m.m);assert.equal(m.replies.length,1);assert.match(m.replies[0].content,/HP < 30; cost > 5; <@100> @everyone/);assert.equal(m.replies[0].content.includes('@everyone'),true);assert.deepEqual(m.replies[0].allowedMentions,{parse:[],repliedUser:false});assert.deepEqual(retained.data.textPages,pages);assert.equal(safeReplyText('HP < 30; cost > 5'),'HP < 30; cost > 5');}finally{await adapter.close();}
});

const rowOf=(text,id)=>{const line=text.split('\n').find(l=>l.startsWith('№')&&l.includes('`'+id+'`'));const n=line?.slice(1).split(':')[0];return n?text.split('\n').find(l=>l.trimStart().startsWith(n+' | ')):undefined;};
test('long restarted SQLite inventory delivers known stored ID/location/condition, total/truncation/equip/site guidance and exact replay',async()=>{
 const f=await game();let wall=1000000;f.clock.wallNow=()=>wall+=300;const context=id=>({kind:'discord',actorId:'100',commandId:'discord:'+id,receivedWallMs:f.clock.wallNow()});await f.engine.dispatch(context('join'),{type:'join'});
 const w=f.store.load().checkpoint.world,p=w.players[0],custody=[];for(let n=0,remaining=1000-w.items.length;n<remaining;n++){const item={id:'known_custody_'+n,ownerId:p.id,catalogId:'pistol',condition:n===0?73:100,starter:false,location:n===0?{kind:'storage',playerId:p.id}:{kind:'inventory',playerId:p.id}};w.items.push(item);custody.push({id:'known_grant_'+n,itemId:item.id,ownerId:p.id,from:null,to:item.location,actorId:p.id,cause:'synthetic-grant',gameMs:w.gameMs,wallMs:w.lastObservedWallMs});}commitWorld(f.store,w,custody);await f.engine.close();
 let store=new SQLiteStore(f.file),engine=await createEngine({store,config,clock:f.clock});bindPresentationLink(engine,'http://127.0.0.1:18084');let adapter=startDiscord(engine,{token:'',access:access(),clock:f.clock.wallNow}),receipt,replies;
 try{const m=message('!инвентарь','100','9000');await adapter.handleMessage(m.m);assert.equal(store.findReceipt('discord:9000'),null,'8.3a (T5): inventory keeps no receipt');receipt={data:{textPages:m.replies.map(r=>r.content)}};replies=m.replies;const delivered=replies.map(r=>r.content).join('\n');assert.match(delivered,/Всего предметов: 1000/);assert.match(delivered,/Показано 1–\d+ из 1000/);assert.match(delivered,/Для продолжения повторите !инвентарь/);let known=delivered;for(let batch=0;batch<40&&!known.includes('`known_custody_0`');batch++){const next=message('!инвентарь','100',String(9001+batch));await adapter.handleMessage(next.m);known+=next.replies.map(r=>r.content).join('\n');}assert.match(rowOf(known,'known_custody_0'),/\| хранилище +\| +73%$/);assert.match(delivered,/!экипировать itemId/);assert.match(delivered,/Полный список опубликованных вещей/);assert.match(delivered,/http:\/\/127.0.0.1:18084/);assert.ok(replies.length<=8&&replies.every(r=>r.content.length<=1900));assert.ok(Buffer.byteLength(replies.map(r=>r.content).join(''))<=11000);assert.deepEqual(replies.map(r=>r.content),receipt.data.textPages);assert.equal(store.load().checkpoint.world.items.length,1000);assert.equal(engine.adminSnapshot().admin.storageReady,true);const listed=[...delivered.matchAll(/`(known_custody_\d+)`/g)].map(m=>m[1]);assert.ok(listed.length>50&&listed.length<999);for(const page of receipt.data.textPages)for(const line of page.split('\n'))if(/^ *\d+ \| /u.test(line))assert.match(line,/ \| +(?:73|100)%$/);assert.equal(store.custody('known_custody_0')[0].to.kind,'storage');}
 finally{await adapter.close();await engine.close();}
 store=new SQLiteStore(f.file);engine=await createEngine({store,config,clock:f.clock});adapter=startDiscord(engine,{token:'',access:access(),clock:f.clock.wallNow});try{const m=message('!инвентарь','100','9000');await adapter.handleMessage(m.m);const again=m.replies.map(r=>r.content).join('\n');assert.match(again,/Всего предметов: 1000/);assert.match(again,/Показано 1–\d+ из 1000/);assert.equal(store.findReceipt('discord:9000'),null,'8.3a (T5): the repeat runs again');assert.equal(store.load().checkpoint.world.items.length,1000);}finally{await adapter.close();await engine.close();}
});

test('selected roster limit and help match successful join outside preparation and hospitalized cancel',async()=>{
 const selected=structuredClone(config);selected.limits.maxJoined=1;const f=await game(loadGameConfig(selected));const ctx=(id,actor='100')=>({kind:'discord',actorId:actor,commandId:'discord:'+id,receivedWallMs:f.clock.wallNow()});
 await f.engine.dispatch(ctx('join'),{type:'join'});const full=await f.engine.dispatch(ctx('full','101'),{type:'join'});assert.match(full.data.textPages.join('\n'),/Лимит отряда: 1 героев/);
 const w=f.store.load().checkpoint.world,p=w.players[0];w.phase='hero-defense';w.phaseDueGameMs=null;p.joined=false;p.deployed=false;p.deployedMapId=null;p.position=null;p.task=null;commitWorld(f.store,w);await f.engine.close();
 let store=new SQLiteStore(f.file),engine=await createEngine({store,config:loadGameConfig(selected),clock:f.clock});try{const joined=await engine.dispatch(ctx('join-battle'),{type:'join'});assert.equal(joined.code,'JOINED');assert.equal(engine.publicSnapshot().players[0].deployed,false);const group=(text,label)=>{const line=text.split('\n').find(l=>l.startsWith(label+': '));return line?line.slice(label.length+2).replace(/\.$/u,'').split(', '):[];};const help=await engine.dispatch(ctx('help-battle'),{type:'help'}),t=help.data.textPages.join('\n');assert.match(t,/Особо: .*старт — вступление в любой фазе/);assert.ok(group(t,'Доступно по правилам').includes('старт'));const hosp=store.load().checkpoint.world,h=hosp.players[0];h.lifeState='hospitalized';h.hp=0;h.hospitalAdmissionWallMs=hosp.lastObservedWallMs;h.hospitalUntilWallMs=hosp.lastObservedWallMs+600000;commitWorld(store,hosp);}finally{await engine.close();}
 store=new SQLiteStore(f.file);engine=await createEngine({store,config:loadGameConfig(selected),clock:f.clock});try{const canceled=await engine.dispatch(ctx('cancel-hospital'),{type:'cancel'});assert.equal(canceled.code,'CANCELED');const group=(text,label)=>{const line=text.split('\n').find(l=>l.startsWith(label+': '));return line?line.slice(label.length+2).replace(/\.$/u,'').split(', '):[];};const help=await engine.dispatch(ctx('help-hospital'),{type:'help'}),t=help.data.textPages.join('\n');assert.match(t,/отмена — доступна также в госпитале/);assert.ok(group(t,'Доступно по правилам').includes('отмена'));assert.equal(group(t,'Действие требует живого героя').includes('отмена'),false);}finally{await engine.close();}
});

test('genuine simulator bounds oversized authored committed reply and exact replay without repeating engine effect',async()=>{
 let effects=0;const f=await game(config,{testMode:true,domains:{player:{mine:(w,p)=>{effects++;p.resources.ore++;return {ok:true,code:'AUTHORED_OVERSIZED',message:'Авторский сохранённый ответ',data:{textPages:Array(10).fill('Я'.repeat(1900))}};}}}});
 const runtime={trustedSimulator:true,dataDir:join(fixture(),'private-simulator'),adminToken:secret};const server=await startSimulator(f.engine,runtime);
 const send=receipt=>new Promise((resolve,reject)=>{const socket=connect(simulatorAddress(runtime.dataDir));let bytes=0,body='';socket.on('error',reject);socket.on('connect',()=>socket.write(JSON.stringify({token:secret,actor:'fixture',receipt,command:receipt==='join'?'!старт':'!руда'})+'\n'));socket.on('data',d=>{bytes+=d.length;body+=d.toString('utf8');});socket.on('end',()=>{try{resolve({bytes,result:JSON.parse(body)});}catch(e){reject(e);}});});
 try{assert.equal((await send('join')).result.code,'JOINED');const first=await send('oversized');assert.equal(first.result.code,'REPLY_TOO_LARGE');assert.ok(first.bytes<16384);const receipt=f.store.findReceipt('sim:oversized').result;assert.equal(receipt.code,'AUTHORED_OVERSIZED');assert.ok(Buffer.byteLength(JSON.stringify(receipt))>16384);const resources=f.store.load().checkpoint.world.players[0].resources;const replay=await send('oversized');assert.deepEqual(replay,first);assert.equal(effects,1);assert.deepEqual(f.store.load().checkpoint.world.players[0].resources,resources);assert.deepEqual(f.store.findReceipt('sim:oversized').result,receipt);assert.equal(f.engine.adminSnapshot().admin.storageReady,true);}
 finally{await server.close();await f.engine.close();}
});

test('selected larger registration deadline reaches the underlying SDK wait beyond five seconds while slash ACK remains prompt',async()=>{
 const {parseRuntimeConfig}=await moduleAt('src/infrastructure/runtime-config.ts');const dir=fixture(),file=join(dir,'synthetic selected.env');writeFileSync(file,'ADMIN_TOKEN='+secret+'\nDISCORD_TOKEN=synthetic.components.token\n');
 const selected=parseRuntimeConfig(['--config-env='+file,'--discord-register-timeout-ms=6500'],{DISCORD_TOKEN:'inherited-sentinel'},dir);assert.equal(selected.discordRegisterTimeoutMs,6500);assert.equal(selected.discordToken,'synthetic.components.token');assert.equal(parseRuntimeConfig(['--config-env='+file],{},dir).discordRegisterTimeoutMs,5000);
 for(const timeout of ['','0','-1','300001','1.5','Infinity'])assert.throws(()=>parseRuntimeConfig(['--config-env='+file,'--discord-register-timeout-ms='+timeout],{},dir),e=>e.code==='INVALID_DISCORD_REGISTRATION_TIMEOUT');
 assert.throws(()=>parseRuntimeConfig(['--config-env='+file,'--discord-register-timeout-ms=10','--discord-register-timeout-ms=20'],{},dir),e=>e.code==='INVALID_DISCORD_REGISTRATION_TIMEOUT');
 const writes=[];let callbacks=0;const client=sdkClient(async(url,init)=>{
  if(url.includes('/callback')){callbacks++;return response({});}
  if(init.method==='GET')return response([]);const command=JSON.parse(init.body);writes.push(command.name);return response({id:String(300000000000000000n+BigInt(writes.length)),application_id:'100000000000000000',version:'100000000000000000',...command},writes.length===1?{'X-RateLimit-Bucket':'slow-but-allowed','X-RateLimit-Remaining':'0','X-RateLimit-Reset-After':'5.1'}:{});
 });client.rest.options.offset=0;const adapter=startDiscord({publicSnapshot:()=>({map:{width:36,height:26}}),dispatch:async()=>result},{token:selected.discordToken,clientFactory:()=>client,access:access(),registerSlash:true,replyTimeoutMs:100,registrationTimeoutMs:selected.discordRegisterTimeoutMs});
 try{client.emit(Events.ClientReady);await waitFor(()=>writes.length===1);const before=Date.now(),slash=interaction(client);await adapter.handleInteraction(slash.i);assert.equal(callbacks,1);assert.ok(Date.now()-before<500);assert.equal(adapter.slashRegistrationStatus(),'registering');await waitFor(()=>adapter.slashRegistrationStatus()==='ready',8000);assert.deepEqual(writes,discordSlashCatalog().map(c=>c.name));}
 finally{await adapter.close();}
});

test('allowed Discord admission and web re-entry replace the oldest known passive heroes',async()=>{
 const selected=structuredClone(config);selected.limits.maxJoined=3;
 const allowed=access(['100','101','102','103']);
 const {gameplayDomains}=await moduleAt('src/application/gameplay.ts');
 let wall=1000000;
 const clock={wallNow:()=>wall,monotonicNow:()=>0};
 const options={clock,domains:gameplayDomains(),allowsRosterReplacement:allowed.allows};
 const f=await game(loadGameConfig(selected),options);
 const adapter=startDiscord(f.engine,{token:'',access:allowed,clock:clock.wallNow});
 const enter=(actorId,suffix,kind='discord')=>f.engine.dispatch({kind,actorId,commandId:kind+':replacement-'+suffix,receivedWallMs:wall},{type:'join'});
 const roster=()=>f.engine.publicSnapshot().players.map(p=>p.id);
 try{
  const first=await enter('100','1');wall+=1000;
  const second=await enter('101','2');wall+=1000;
  const third=await enter('102','3');
  assert.deepEqual([first.code,second.code,third.code],['JOINED','JOINED','JOINED']);
  const oldest=second.data.playerId;
  const passive=await f.engine.dispatch({kind:'admin',actorId:'admin',commandId:'admin:replacement-passive',receivedWallMs:wall},{type:'admin-player-activity',playerId:oldest,mode:'manual-passive'});
  assert.equal(passive.code,'ADMIN_PLAYER_ACTIVITY');
  const original=f.store.load().checkpoint.world.players.find(p=>p.id===oldest);
  wall+=config.activity.inactiveWallMs-1000;
  assert.equal((await enter('109','unauthorized','web')).code,'ROSTER_FULL');

  const newcomer=message('!старт','103','6301');
  await adapter.handleMessage(newcomer.m);
  const admission=f.store.findReceipt('discord:6301').result;
  assert.equal(admission.code,'JOINED');
  assert.match(newcomer.replies[0].content,/Вы заняли место героя/);
  assert.deepEqual(roster(),[first.data.playerId,third.data.playerId,admission.data.playerId]);
  const removed=f.store.load().checkpoint.world.players.find(p=>p.id===oldest);
  assert.equal(removed.deployed,false);
  assert.deepEqual(removed.resources,original.resources);
  assert.equal(f.store.lookupIdentity('discord','101').playerId,oldest);

  const replay=message('!старт','103','6301');
  await adapter.handleMessage(replay.m);
  assert.deepEqual(replay.replies,newcomer.replies);
  assert.deepEqual(f.store.findReceipt('discord:6301').result,admission);
  assert.deepEqual(roster(),[first.data.playerId,third.data.playerId,admission.data.playerId]);

  const returned=await enter('101','return','web');
  assert.equal(returned.code,'JOINED');
  assert.equal(returned.data.playerId,oldest);
  assert.deepEqual(roster(),[oldest,third.data.playerId,admission.data.playerId]);
 }finally{await adapter.close();await f.engine.close();}

 const reopened=await createEngine({store:new SQLiteStore(f.file),config:loadGameConfig(selected),...options});
 try{
  assert.equal(reopened.publicSnapshot().players.length,3);
  assert.ok(reopened.publicSnapshot().players.some(p=>p.id===reopened.playerIdForDiscord('101')));
  assert.ok(!reopened.publicSnapshot().players.some(p=>p.id===reopened.playerIdForDiscord('100')));
 }finally{await reopened.close();}
});

test('full roster protects active heroes and legacy manual passives with unknown age',async()=>{
 const selected=structuredClone(config);selected.limits.maxJoined=1;
 const limited=loadGameConfig(selected),allowed=access(),options={allowsRosterReplacement:allowed.allows};
 const f=await game(limited,options);
 const enter=(engine,actorId,id)=>engine.dispatch({kind:'discord',actorId,commandId:'discord:replacement-unknown-'+id,receivedWallMs:f.clock.wallNow()},{type:'join'});
 try{
  assert.equal((await enter(f.engine,'100','incumbent')).code,'JOINED');
  assert.equal((await enter(f.engine,'101','active')).code,'ROSTER_FULL');
 }finally{await f.engine.close();}
 const store=new SQLiteStore(f.file);
 const saved=store.load().checkpoint.world;
 saved.players[0].manualPassive=true;
 saved.players[0].lastEngagementWallMs=0;
 commitWorld(store,saved);
 const reopened=await createEngine({store,config:limited,clock:f.clock,...options});
 try{
  assert.equal(reopened.publicSnapshot().players[0].activity,'manual-passive');
  assert.equal((await enter(reopened,'101','unknown')).code,'ROSTER_FULL');
  assert.equal(reopened.publicSnapshot().players[0].id,saved.players[0].id);
  assert.equal(reopened.playerIdForDiscord('101'),null);
 }finally{await reopened.close();}
});
