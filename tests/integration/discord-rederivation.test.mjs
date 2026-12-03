import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {REST,Client,ClientApplication,ApplicationCommandManager,ChatInputCommandInteraction,ChannelType,Events,ApplicationCommandOptionType} from 'discord.js';
import {moduleAt,fixture,waitFor,commitWorld} from '../helpers.mjs';
const {startDiscord,createEngine,loadDiscordAccess,bindPresentationLink,discordSlashCatalog,parseDiscordSlash,ownDiscordTransport}=await moduleAt('tests/discord-exports.ts');
const {SQLiteStore}=await moduleAt('src/infrastructure/sqlite-store.ts'),{loadGameConfig}=await moduleAt('src/domain/config.ts');
const config=loadGameConfig(JSON.parse(readFileSync('config/game.json','utf8'))),pause=()=>new Promise(r=>setImmediate(r));
function access(ids=['100']){const file=join(fixture(),'synthetic-list.json');writeFileSync(file,JSON.stringify({allowedUserIds:ids}));return loadDiscordAccess(file);}
const result={ok:true,code:'STATUS',message:'Сохранённый ответ',commandId:'discord:200',snapshotSessionEpoch:'epoch',snapshotSeq:1};
function stub(dispatch=async()=>result){return {dispatch,publicSnapshot:()=>({map:{width:36,height:26}})};}
function message(content='!статус',extra={}){const replies=[];return {replies,m:{guildId:null,channel:{type:ChannelType.DM},author:{id:'100',bot:false},id:'200',webhookId:null,system:false,content,...extra,reply:async o=>{replies.push(o);return {};}}};}
function interaction(name='start',extra={}){const replies=[],calls=[];const i={guildId:null,channel:{type:ChannelType.DM},user:{id:'100',bot:false},id:'300',commandName:name,isChatInputCommand:()=>true,options:{data:[]},deferred:false,replied:false,...extra};Object.assign(i,{deferReply:async()=>{calls.push('defer');i.deferred=true;},reply:async o=>{calls.push('reply');i.replied=true;replies.push(o);},editReply:async o=>{calls.push('edit');replies.push(o);},followUp:async o=>{calls.push('follow');replies.push(o);}});return {i,replies,calls};}
class FakeClient extends EventEmitter {application={commands:{create:async()=>{},fetch:async()=>new Map()}};async login(){}destroy(){this.destroyed=true;}}
async function game(){const file=join(fixture(),'world.sqlite'),clock={wallNow:()=>1000000,monotonicNow:()=>0},store=new SQLiteStore(file),engine=await createEngine({store,config,clock});bindPresentationLink(engine,'http://127.0.0.1:18084');return {file,clock,store,engine};}

test('structured /move is coordinate-only and help includes the primary slash forms and action restoration limits',async()=>{
 for(const cell of ['старт','руда','статус','пассив'])assert.equal(parseDiscordSlash('move',[{name:'cell',type:3,value:cell}]).code,'INVALID_COORDINATE');
 const f=await game();try{const h=await f.engine.dispatch({kind:'discord',actorId:'100',commandId:'discord:help',receivedWallMs:1000000},{type:'help'}),text=h.data.textPages.join('\n');
 for(const command of discordSlashCatalog()){
  if(command.name==='weapon')continue;
  assert.ok(text.includes('/'+command.name),command.name);
  if(command.name!=='use')for(const option of command.options??[])assert.ok(text.includes(option.name),option.name);
 }
 assert.ok(text.includes('`/use`'));assert.ok(text.includes('`/upgrade [cell]`'));assert.ok(text.includes('`/repair [target]`'));
 assert.doesNotMatch(text,/\/weapon\b|\/use item/u);
 assert.deepEqual(parseDiscordSlash('weapon',[{name:'selector',type:3,value:'винтовка'}]),{type:'equip',selector:'rifle'});
 for(const action of config.catalogs.actions){if(action.interactionRangeCells!==null)assert.ok(text.includes('≤ '+action.interactionRangeCells+' кл.'));if(action.maxPerWave!==null)assert.ok(text.includes('максимум '+action.maxPerWave+' за волну'));if(action.maxLevel!==null)assert.ok(text.includes('максимум '+action.maxLevel+' ур.'));if(action.restoreHp!==null)assert.ok(text.includes('восстанавливает '+action.restoreHp+' HP'));if(action.restoreHpRatio!==null)assert.ok(text.includes('восстанавливает '+Math.round(action.restoreHpRatio*100)+'% HP'));}
 }finally{await f.engine.close();}
});

test('separate denied capacity cannot starve allowed control; parsed padded controls retain reserved slots and slash overload gets a prompt refusal',async()=>{
 let releaseDenied,releaseGame;const deniedGate=new Promise(r=>releaseDenied=r),gameGate=new Promise(r=>releaseGame=r);let dispatches=0;
 const ids=Array.from({length:40},(_,n)=>String(100+n));const adapter=startDiscord(stub(async()=>{dispatches++;return gameGate;}),{token:'',access:access(ids)});const pending=[];
 try{
 for(let n=0;n<256;n++){const f=message('!статус',{id:String(1000+n),author:{id:'999',bot:false}});f.m.reply=async()=>deniedGate;pending.push(adapter.handleMessage(f.m));}
 const allowed=message('  !статус  ');pending.push(adapter.handleMessage(allowed.m));assert.equal(dispatches,1);
 for(let n=0;n<223;n++)pending.push(adapter.handleMessage(message('!А1',{id:String(2000+n),author:{id:String(101+n%20),bot:false}}).m));assert.equal(dispatches,224);
 const busy=interaction('start');await adapter.handleInteraction(busy.i);assert.deepEqual(busy.calls,['reply']);assert.match(busy.replies[0].content,/Очередь занята/);assert.equal(dispatches,224);
 const control=message('  !отмена  ',{id:'4000'});pending.push(adapter.handleMessage(control.m));assert.equal(dispatches,225);
 const unknown=interaction('not-owned');await adapter.handleInteraction(unknown.i);assert.deepEqual(unknown.calls,[]);
 }finally{releaseDenied();releaseGame(result);await Promise.all(pending);await adapter.close();}
});

test('finite overload refusal reserve replies until exhausted, then records best-effort drop without dispatch',async()=>{
 let releaseGame;const gameGate=new Promise(r=>releaseGame=r);let dispatches=0;
 const allowed=[...Array.from({length:8},(_,n)=>String(100+n)),...Array.from({length:17},(_,n)=>String(200+n))];
 const adapter=startDiscord(stub(async()=>{dispatches++;return gameGate;}),{token:'',access:access(allowed)}),pending=[];
 try{
  for(let n=0;n<256;n++){const user=String(100+Math.floor(n/32)),f=interaction('status',{id:String(1000+n),user:{id:user,bot:false}});pending.push(adapter.handleInteraction(f.i));}
  await waitFor(()=>dispatches===256);
  const heldReplies=[];
  for(let n=0;n<32;n++){const f=interaction('status',{id:String(2000+n),user:{id:String(200+Math.floor(n/2)),bot:false}});let release;const gate=new Promise(r=>release=r);f.i.reply=async o=>{f.calls.push('reply');f.replies.push(o);await gate;};const work=adapter.handleInteraction(f.i);pending.push(work);await waitFor(()=>f.calls.length===1);assert.match(f.replies[0].content,/Очередь занята/);heldReplies.push(release);}
  const excess=interaction('status',{id:'3000',user:{id:'216',bot:false}});await adapter.handleInteraction(excess.i);assert.deepEqual(excess.calls,[]);assert.equal(dispatches,256);
  heldReplies.forEach(release=>release());
 }finally{releaseGame(result);await Promise.all(pending);await adapter.close();}
});

test('retained multi-page UTF8 budget keeps a useful remaining prefix and printable pages stay exact without changing receipt',async()=>{
 const pages=['界'.repeat(1900),'界'.repeat(1900),'tail'];const retained={...result,data:{textPages:pages}};
 let current=retained;const adapter=startDiscord(stub(async()=>current),{token:'',access:access()});try{
 const first=message();await adapter.handleMessage(first.m);const text=first.replies.map(r=>r.content).join('');assert.equal(Buffer.byteLength(text),10998);assert.equal(text,'界'.repeat(3666));assert.deepEqual(retained.data.textPages,pages);
 const replay=message();await adapter.handleMessage(replay.m);assert.deepEqual(replay.replies,first.replies);
 for(const empty of [[],[''],['  ']]){current={...result,data:{textPages:empty}};const m=message();await adapter.handleMessage(m.m);assert.equal(m.replies[0].content,result.message);const i=interaction();await adapter.handleInteraction(i.i);assert.deepEqual(i.calls,['defer','edit']);assert.equal(i.replies[0].content,result.message);assert.deepEqual(current.data.textPages,empty);}
 current={...result,data:{textPages:['``']}};const literal=message();await adapter.handleMessage(literal.m);assert.equal(literal.replies[0].content,'``');const literalSlash=interaction();await adapter.handleInteraction(literalSlash.i);assert.deepEqual(literalSlash.calls,['defer','edit']);assert.equal(literalSlash.replies[0].content,'``');assert.deepEqual(current.data.textPages,['``']);
 current={...result,message:'``',data:{textPages:[]}};const empty=message();await adapter.handleMessage(empty.m);assert.equal(empty.replies[0].content,'``');
 }finally{await adapter.close();}
});

test('actual SDK ACK40060 leaves flags false but adapter edits the retained result and does not repeat effects',async()=>{
 const f=await game(),adapter=startDiscord(f.engine,{token:'',access:access(),clock:f.clock.wallNow});try{
 await adapter.handleInteraction(interaction().i);const receipt=f.store.findReceipt('discord:300').result,before=f.store.load().checkpoint.world.players[0].lastEngagementWallMs;
 const dup=interaction();dup.i.client={rest:{post:async()=>{assert.equal(dup.i.deferred,false);assert.equal(dup.i.replied,false);throw {code:40060};}}};dup.i.token='synthetic-continuation';dup.i.deferReply=ChatInputCommandInteraction.prototype.deferReply;dup.i.editReply=ChatInputCommandInteraction.prototype.editReply;dup.i.followUp=ChatInputCommandInteraction.prototype.followUp;
 dup.i.webhook={editMessage:async(id,o)=>{dup.calls.push('actual-edit');assert.equal(id,'@original');dup.replies.push(o);return {};},send:async o=>{dup.calls.push('actual-follow');dup.replies.push(o);return {};}};
 await adapter.handleInteraction(dup.i);assert.equal(dup.calls[0],'actual-edit');assert.deepEqual(dup.replies.map(r=>r.content),receipt.data.textPages);assert.deepEqual(f.store.findReceipt('discord:300').result,receipt);assert.equal(f.store.load().checkpoint.world.players[0].lastEngagementWallMs,before);assert.equal(f.store.load().checkpoint.world.starterGrants.length,2);
 }finally{await adapter.close();await f.engine.close();}
});

test('installed client MessageCreate/InteractionCreate listeners produce SQLite receipts/replies and reject real metadata before dispatch',async()=>{
 const f=await game(),client=new FakeClient(),adapter=startDiscord(f.engine,{token:'synthetic.components.token',access:access(),clientFactory:()=>client,clock:f.clock.wallNow,registerSlash:true});try{
 const text=message('!старт');client.emit(Events.MessageCreate,text.m);await waitFor(()=>text.replies.length>0);assert.equal(f.store.findReceipt('discord:200').result.code,'JOINED');
 const slash=interaction('status',{id:'301'});client.emit(Events.InteractionCreate,slash.i);await waitFor(()=>slash.replies.length>0);assert.equal(f.store.findReceipt('discord:301'),null,'8.3a (T5): status keeps no receipt');assert.deepEqual(slash.calls,['defer','edit']);
 const denied=interaction('cancel',{id:'302',user:{id:'999',bot:false}});client.emit(Events.InteractionCreate,denied.i);await waitFor(()=>denied.replies.length>0);assert.equal(f.store.findReceipt('discord:302'),null);
 const guild=message('!оборона',{id:'303',guildId:'guild'});client.emit(Events.MessageCreate,guild.m);await pause();assert.deepEqual(guild.replies,[]);assert.equal(f.store.findReceipt('discord:303'),null);assert.equal(f.engine.publicSnapshot().players[0].activity,'active');
 client.emit(Events.ClientReady);await waitFor(()=>adapter.slashRegistrationStatus()==='ready');client.emit(Events.ShardReconnecting);assert.equal(f.engine.adminSnapshot().admin.discordStatus,'connecting');client.emit(Events.ShardReady);assert.equal(f.engine.adminSnapshot().admin.discordStatus,'ready');
 }finally{await adapter.close();assert.equal(client.eventNames().length,0);await f.engine.close();}
});

function sdkClient(makeRequest){const client=new Client({intents:[]});client.rest.options.makeRequest=makeRequest;client.rest.setToken('synthetic-only');client.application=new ClientApplication(client,{id:'100000000000000000',name:'synthetic',flags:0});client.login=async()=>{};return client;}
function abortableFetch(trace){return async(url,init)=>{trace.push('started');await new Promise((resolve,reject)=>{if(init.signal.aborted){trace.push('aborted');reject(new DOMException('Aborted','AbortError'));return;}init.signal.addEventListener('abort',()=>{trace.push('aborted');reject(new DOMException('Aborted','AbortError'));},{once:true});});throw Error('unreachable');};}

test('actual pinned SDK command upsert times out by aborting its fetch; close waits for settlement and no later name starts',async()=>{
 const trace=[],f=await game(),client=sdkClient(async(url,init)=>(init.method??'GET')==='GET'?new Response('[]',{headers:{'Content-Type':'application/json'}}):abortableFetch(trace)(url,init)),manager=client.application.commands,create=manager.create.bind(manager);let names=[];
 manager.create=command=>{names.push(command.name);return create(command);};const baseline=client.eventNames();const adapter=startDiscord(f.engine,{token:'synthetic.components.token',access:access(),clientFactory:()=>client,registerSlash:true,replyTimeoutMs:20});
 try{client.emit(Events.ClientReady);await waitFor(()=>adapter.slashRegistrationStatus()==='failed');assert.deepEqual(trace,['started','aborted']);assert.deepEqual(names,['start']);await adapter.close();assert.deepEqual(client.eventNames(),baseline);await new Promise(r=>setTimeout(r,40));assert.deepEqual(trace,['started','aborted']);assert.equal(names.length,1);}
 finally{await adapter.close();await f.engine.close();}
});

test('actual pinned SDK queued upsert is cancelled before fake fetch; shutdown also cancels the already-started request',async()=>{
 const trace=[],client=sdkClient(abortableFetch(trace)),owner=ownDiscordTransport(client.rest),command=discordSlashCatalog()[0];
 const first=owner.run(()=>client.application.commands.create(command),1000);const caughtFirst=first.catch(e=>e);await waitFor(()=>trace.length===1);
 const queued=owner.run(()=>client.application.commands.create(discordSlashCatalog()[1]),20);const caughtQueued=queued.catch(e=>e);await caughtQueued;assert.deepEqual(trace,['started']);
 owner.stop();await Promise.all([caughtFirst,owner.drain()]);assert.deepEqual(trace,['started','aborted']);owner.release();await client.destroy();
});

test('construction/malformed/login failures have terminal registration state',async()=>{
 for(const scenario of [{token:'malformed'}, {token:'valid.shaped.token',clientFactory:()=>{throw Error('private');}}, {token:'valid.shaped.token',clientFactory:()=>{const c=new FakeClient();c.login=async()=>{throw Error('private');};return c;}}]){
 const f=await game(),adapter=startDiscord(f.engine,{...scenario,access:access(),registerSlash:true});try{await pause();assert.equal(adapter.slashRegistrationStatus(),'failed');assert.equal(f.engine.adminSnapshot().admin.discordStatus,'disconnected');}finally{await adapter.close();await f.engine.close();}
 }
});

test('dotted token containing whitespace is rejected before client construction or login',async()=>{
 const f=await game();let constructions=0,logins=0;
 const adapter=startDiscord(f.engine,{token:'synthetic. invalid.token',access:access(),registerSlash:true,clientFactory:()=>{constructions++;const client=new FakeClient();client.login=async()=>{logins++;};return client;}});
 try{await pause();assert.equal(adapter.slashRegistrationStatus(),'failed');assert.equal(constructions,0);assert.equal(logins,0);}
 finally{await adapter.close();await f.engine.close();}
});

test('complete 1000-item SQLite custody world inventory executes after restart and retains exact receipt instead of freezing storage',async()=>{
 const f=await game();const ctx=id=>({kind:'discord',actorId:'100',commandId:'discord:'+id,receivedWallMs:f.clock.wallNow()});await f.engine.dispatch(ctx('join'),{type:'join'});
 const loaded=f.store.load().checkpoint,w=loaded.world,p=w.players[0],custody=[];
 for(let n=0,remaining=1000-w.items.length;n<remaining;n++){const item={id:'inventory_fixture_'+n,ownerId:p.id,catalogId:'pistol',condition:100,starter:false,location:{kind:'inventory',playerId:p.id}};w.items.push(item);custody.push({id:'custody_inventory_fixture_'+n,itemId:item.id,ownerId:p.id,from:null,to:item.location,actorId:p.id,cause:'fixture-grant',gameMs:w.gameMs,wallMs:w.lastObservedWallMs});}
 commitWorld(f.store,w,{expectedRevision:loaded.revision,custodyInserts:custody});f.store.save('stage');await f.engine.close();
 let store=new SQLiteStore(f.file),engine=await createEngine({store,config,clock:f.clock});bindPresentationLink(engine,'http://127.0.0.1:18084');let receipt;
 try{receipt=await engine.dispatch(ctx('inventory'),{type:'inventory'});assert.equal(receipt.code,'INVENTORY');assert.equal(engine.adminSnapshot().admin.storageReady,true);assert.equal(store.load().checkpoint.world.items.length,1000);assert.equal(store.findReceipt('discord:inventory'),null,'8.3a (T5): inventory keeps no receipt');assert.ok([...receipt.message].length<=4096);assert.equal(receipt.data.textPages[0].startsWith('Игра: http://127.0.0.1:18084\n'),true);assert.ok(Buffer.byteLength(JSON.stringify(receipt))<16384);assert.ok(receipt.data.textPages.every(page=>page.length<=1900));}
 finally{await engine.close();}
 store=new SQLiteStore(f.file);engine=await createEngine({store,config,clock:f.clock});try{const oldEpoch=receipt.snapshotSessionEpoch;assert.notEqual(engine.publicSnapshot().sessionEpoch,oldEpoch);const again=await engine.dispatch(ctx('inventory'),{type:'inventory'});assert.equal(again.code,'INVENTORY');assert.equal(again.snapshotSessionEpoch,engine.publicSnapshot().sessionEpoch,'8.3a (T5): the repeat runs again in the new session');assert.equal(engine.adminSnapshot().admin.storageReady,true);}finally{await engine.close();}
});

test('adapter close during actual SDK fetch waits for abort settlement and starts no later registration requests',async()=>{
 const trace=[],f=await game(),client=sdkClient(async(url,init)=>{if((init.method??'GET')==='GET')return new Response('[]',{headers:{'Content-Type':'application/json'}});trace.push('started');await new Promise((resolve,reject)=>init.signal.addEventListener('abort',()=>{trace.push('abort');setTimeout(()=>{trace.push('settled');reject(new DOMException('Aborted','AbortError'));},25);},{once:true}));throw Error('unreachable');});
 const baseline=client.eventNames(),adapter=startDiscord(f.engine,{token:'synthetic.components.token',access:access(),clientFactory:()=>client,registerSlash:true,replyTimeoutMs:5000});
 try{client.emit(Events.ClientReady);await waitFor(()=>trace.length===1);let finished=false;const closing=adapter.close().then(()=>{finished=true;});await pause();assert.equal(finished,false);assert.deepEqual(trace,['started','abort']);await closing;assert.deepEqual(trace,['started','abort','settled']);assert.equal(adapter.slashRegistrationStatus(),'failed');assert.deepEqual(client.eventNames(),baseline);client.emit(Events.ClientReady);await pause();assert.deepEqual(trace,['started','abort','settled']);}
 finally{await adapter.close();await f.engine.close();}
});
