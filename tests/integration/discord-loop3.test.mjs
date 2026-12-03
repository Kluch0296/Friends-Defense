import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync,copyFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {connect,createServer} from 'node:net';
import {spawn} from 'node:child_process';
import {once,EventEmitter} from 'node:events';
import {build} from 'esbuild';
import {Client,ClientApplication,ChatInputCommandInteraction,InteractionWebhook,ChannelType,Events} from 'discord.js';
import {moduleAt,fixture,root,secret,waitFor,environment,commitWorld as commitWorldBatch} from '../helpers.mjs';
const {shopCommandName}=await moduleAt('src/shared/contracts.ts');// the shop tables name an item by its `!купить` word
mkdirSync(join(root,'test-results','native-1-3'),{recursive:true});
const api=await moduleAt('tests/discord-exports.ts');
const {createEngine,startDiscord,loadDiscordAccess,bindPresentationLink,ownDiscordTransport,planBuiltinPresentation,composeGeneratedResult,applyPlayerCommand,presentationCursors,isCommandResult,safeReplyText}=api;
const {SQLiteStore}=await moduleAt('src/infrastructure/sqlite-store.ts');
const {loadGameConfig}=await moduleAt('src/domain/config.ts');
const {parseRuntimeConfig}=await moduleAt('src/infrastructure/runtime-config.ts');
const {startSimulator,simulatorAddress}=await moduleAt('src/adapters/simulator.ts');
const base=JSON.parse(readFileSync('config/game.json','utf8')),config=loadGameConfig(base),pause=()=>new Promise(r=>setImmediate(r));
const access={allows:id=>id==='100'};
const context=(id,wall=1000000)=>({kind:'discord',actorId:'100',commandId:'discord:'+id,receivedWallMs:wall});
function message(content='!статус',id='200'){const replies=[];return {replies,m:{guildId:null,channel:{type:ChannelType.DM},author:{id:'100',bot:false},id,webhookId:null,system:false,content,reply:async o=>replies.push(o)}};}
async function game(selected=config,options={}){const file=join(fixture(),'world.sqlite');let wall=1000000;const clock={wallNow:()=>wall,monotonicNow:()=>0},store=new SQLiteStore(file),engine=await createEngine({store,config:selected,clock,...options});bindPresentationLink(engine,'http://127.0.0.1:18084');return {file,store,engine,clock,tick:()=>wall+=300};}
function commitWorld(store,world,custodyInserts=[]){const old=store.load().checkpoint;commitWorldBatch(store,world,{expectedRevision:old.revision,custodyInserts});store.save('stage');}
function assertEnvelope(result){assert.equal(isCommandResult(result),true);assert.ok([...result.message].length<=256);assert.ok(Buffer.byteLength(JSON.stringify(result)+'\n')<=16384);assert.ok(result.data.textPages.length<=8);assert.ok(result.data.textPages.every(p=>p.length<=1900&&[...p].length<=1900&&p===p.toWellFormed()));assert.ok(Buffer.byteLength(result.data.textPages.join(''))<=11000);}
const body=result=>result.data.textPages.join('\n');
function sdkClient(fetch){const c=new Client({intents:[]});c.rest.setToken('synthetic-only');c.rest.options.offset=0;c.rest.options.makeRequest=fetch;c.login=async()=>{};c.application=new ClientApplication(c,{id:'100000000000000000',name:'synthetic',flags:0});return c;}
const response=(value,headers={})=>new Response(JSON.stringify(value),{headers:{'Content-Type':'application/json',...headers}});
function interaction(client,id='100000000000000001',name='start'){
 return {client,id,applicationId:'100000000000000000',token:'synthetic-continuation',user:{id:'100',bot:false},guildId:null,channel:{type:ChannelType.DM},commandName:name,isChatInputCommand:()=>true,options:{data:[]},deferred:false,replied:false,deferReply:ChatInputCommandInteraction.prototype.deferReply,editReply:ChatInputCommandInteraction.prototype.editReply,followUp:ChatInputCommandInteraction.prototype.followUp,webhook:new InteractionWebhook(client,'100000000000000000','synthetic-continuation')};
}

test('selected origin rejects formerly accepted 2115, exact512/513 and renderer changes without inheriting another source',()=>{
 const dir=fixture(),file=join(dir,'synthetic selected.env'),origin=n=>'http://'+ 'a'.repeat(n-7),env=o=>({ADMIN_TOKEN:secret,PUBLIC_ORIGIN:o,DISCORD_TOKEN:''});
 assert.equal(new URL(origin(2115)).origin,origin(2115));
 for(const length of [512,513,2115]){const selected=origin(length);writeFileSync(file,'ADMIN_TOKEN='+secret+'\nDISCORD_TOKEN=\nPUBLIC_ORIGIN='+selected+'\n');if(length===512){assert.equal(parseRuntimeConfig(['--config-env='+file],env('http://fallback.test'),dir).publicOrigin,selected);assert.equal(parseRuntimeConfig(['--service-env'],env(selected),dir).publicOrigin,selected);}else{for(const args of [['--config-env='+file],['--service-env']])assert.throws(()=>parseRuntimeConfig(args,env(selected),dir),e=>e.code==='INVALID_ORIGIN'&&!e.message.includes(selected));}}
 const changed='http://literal`host.test';assert.equal(new URL(changed).origin,changed);assert.throws(()=>parseRuntimeConfig(['--service-env'],env(changed),dir),e=>e.code==='INVALID_ORIGIN');
 const fake={};assert.throws(()=>bindPresentationLink(fake,origin(513)),/INVALID_ORIGIN/);assert.throws(()=>bindPresentationLink(fake,changed),/INVALID_ORIGIN/);bindPresentationLink(fake,origin(512));
});

test('selected whitelist is a regular bounded UTF8 file and one Windows BOM preserves exact text IDs',()=>{
 const dir=fixture(),file=join(dir,'synthetic access.json');assert.equal(loadDiscordAccess(dir).allows('100'),false);
 for(const prefix of ['', '\uFEFF']){writeFileSync(file,prefix+'{"allowedUserIds":["100","000200"]}');const loaded=loadDiscordAccess(file);assert.equal(loaded.allows('100'),true);assert.equal(loaded.allows('000200'),true);assert.equal(loaded.allows('200'),false);}
 for(const source of ['\uFEFF\uFEFF{"allowedUserIds":["100"]}','{"allowedUserIds":[100]}','{"allowedUserIds":["100","100"]}','{"allowedUserIds":[]}',JSON.stringify({allowedUserIds:['100']})+' '.repeat(65536)]){writeFileSync(file,source);assert.equal(loadDiscordAccess(file).allows('100'),false);}
});

test('unknown participant help states actual enrollment; selected outputs and full revive timing rules remain honest',async()=>{
 const f=await game();try{const help=await f.engine.dispatch(context('prehelp'),{type:'help'});assertEnvelope(help);const text=body(help),moveSyntax=config.catalogs.actions.find(a=>a.commandType==='move').syntax,move=text.split('\n').find(line=>line.startsWith('Сначала отправьте !старт: '));writeFileSync('test-results/native-1-3/loop4-enrollment-trace.json',JSON.stringify({moveSyntax,help:help.data.textPages,moveLine:move},null,2));const group=(source,label)=>{const line=source.split('\n').find(l=>l.startsWith(label+': '));return line?line.slice(label.length+2).replace(/\.$/u,'').split(', '):[];};assert.ok(group(text,'Сначала отправьте !старт').includes('идти'));assert.equal((await f.engine.dispatch(context('premovement'),{type:'move',cell:{x:1,y:1}})).code,'NOT_JOINED');assert.match(text,/20 XP/);assert.match(text,/прогресс навыка и 20 XP за новый ранг/);assert.match(text,/руда — монеты 15, руда 3, аптечки 0/);assert.match(text,/базовое время 8 с игры; медик 5 с; скидка за ранг медицины 0.1 с, минимум 3 с/);assert.match(text,/Неподключённые действия отказывают без расходов/);await f.engine.dispatch(context('prejoin'),{type:'join'});assert.equal((await f.engine.dispatch(context('future-mine'),{type:'mine'})).code,'CAPABILITY_UNAVAILABLE');}finally{await f.engine.close();}
});

const rowOf=(text,id)=>{const line=text.split('\n').find(l=>l.startsWith('№')&&l.includes('`'+id+'`'));const n=line?.slice(1).split(':')[0];return n?text.split('\n').find(l=>l.trimStart().startsWith(n+' | ')):undefined;};
for(const count of [401,1000])test('actual SQLite restart '+count+' Cyrillic inventory fits genuine simulator and DM, exact replay then repeat reaches every whole record',async()=>{
 const selected=structuredClone(base);selected.gear.items.push({id:'сувенир',name:'Сувенир "\\" 😀',category:'gear',weight:2,sellValue:0});selected.catalogs.shop.push({id:'сувенир',name:'Сувенир "\\" 😀',category:'gear',cost:{coins:1,ore:0,medkits:0},requiredLevel:1,requiredUnlock:null,description:'Синтетический предмет'});const chosen=loadGameConfig(selected),f=await game(chosen,{testMode:true});await f.engine.dispatch({...context('join'),kind:'simulator',actorId:'sim:fixture',commandId:'sim:join'},{type:'join'});await f.engine.close();
 let store=new SQLiteStore(f.file);const w=store.load().checkpoint.world,p=w.players[0],custody=[];
 for(let n=0,remaining=count-w.items.length;n<remaining;n++){const item={id:'предмет_'+String(n).padStart(4,'0'),ownerId:p.id,catalogId:'сувенир',condition:n===0?73:100,starter:false,location:n%2?{kind:'inventory',playerId:p.id}:{kind:'storage',playerId:p.id}};w.items.push(item);custody.push({id:'grant_'+n,itemId:item.id,ownerId:p.id,from:null,to:item.location,actorId:p.id,cause:'synthetic-grant',gameMs:w.gameMs,wallMs:w.lastObservedWallMs});}commitWorld(store,w,custody);store.close();
 store=new SQLiteStore(f.file);let wall=1000000;const clock={wallNow:()=>wall,monotonicNow:()=>0},engine=await createEngine({store,config:chosen,clock,testMode:true});bindPresentationLink(engine,'http://'+ 'a'.repeat(505));
 // Rebind actual Discord author to a separate profile only through normal join;
 // inventory proof for this owner uses the genuine private simulator identity.
 const runtime={trustedSimulator:true,dataDir:join(fixture(),'operator'),adminToken:secret},server=await startSimulator(engine,runtime);
 const send=receipt=>new Promise((resolve,reject)=>{const socket=connect(simulatorAddress(runtime.dataDir));let text='',bytes=0;socket.on('error',reject);socket.on('connect',()=>socket.write(JSON.stringify({token:secret,actor:'fixture',receipt,command:'!инвентарь'})+'\n'));socket.on('data',part=>{bytes+=part.length;text+=part});socket.on('end',()=>{try{resolve({result:JSON.parse(text),bytes})}catch(e){reject(e)}})});
 try{const first=await send('list');assert.equal(first.result.code,'INVENTORY');assertEnvelope(first.result);assert.ok(first.bytes<=16384);assert.equal(engine.adminSnapshot().admin.storageReady,true);// 8.3a (T5): inventory keeps no receipt; the repeat of the same id runs again and continues with the next page.
  assert.equal(store.findReceipt('sim:list'),null);wall+=5000;const repeated=(await send('list')).result;assertEnvelope(repeated);assert.equal(repeated.code,'INVENTORY');
  const all=[body(first.result),body(repeated)];for(let n=0;n<70&&!all.at(-1).includes('Список завершён.');n++){wall+=300;const next=(await send('next_'+n)).result;assertEnvelope(next);all.push(body(next));}
  assert.match(all.at(-1),/Список завершён/);const text=all.join('\n');for(const item of w.items)assert.equal(text.split('\n').filter(l=>l.startsWith('№')&&l.includes('`'+item.id+'`')).length,1,item.id);assert.match(rowOf(text,'предмет_0000'),/\| хранилище +\| +73%$/);assert.ok(all.every(t=>t.includes('!экипировать itemId')&&t.includes('Участники → герой → Личное / Спасённое / На хранении')));assert.equal(store.load().checkpoint.world.items.length,count);wall+=300;const again=(await send('again')).result;assert.match(body(again),/Показано 1–/);assert.equal(engine.adminSnapshot().admin.storageReady,true);
 }finally{await server.close();await engine.close();}
});

test('long accepted help/shop records continue in deterministic order with maximum real envelope metadata, no partial records',async()=>{
 const selected=structuredClone(base),long=(prefix,n)=>Array.from(prefix+' "\\😀'.repeat(n)).slice(0,n).join('');
 for(const a of selected.catalogs.actions){a.name=long(a.id+' конец_',256);a.syntax=long(a.syntax+'_',512);}
 for(let n=0;n<60;n++){const id='catalog_'+String(n).padStart(3,'0'),name=long(id+' конец_',256);selected.gear.items.push({id,name,category:'gear',weight:1,sellValue:0});selected.catalogs.shop.push({id,name,category:'gear',cost:{coins:Number.MAX_SAFE_INTEGER,ore:0,medkits:0},requiredLevel:20,requiredUnlock:'unlock_'+'X'.repeat(249),description:'fixture'});}
 const chosen=loadGameConfig(selected),f=await game(chosen);try{await f.engine.dispatch(context('join'),{type:'join'});
 for(const kind of ['help','shop']){const texts=[],receipts=[];let previous;
  for(let n=0;n<100;n++){f.tick();const ctx=context(kind+'_'+n),result=await f.engine.dispatch(ctx,{type:kind});assertEnvelope(result);receipts.push(result);texts.push(body(result));assert.equal(f.store.findReceipt(ctx.commandId),null);if(n===0){assert.notEqual((await f.engine.dispatch(ctx,{type:'status'})).code,'IDEMPOTENCY_CONFLICT','8.3a (T5): no receipt, so the same id is no conflict');let drained;for(let i=0;i<9;i++)drained=await f.engine.dispatch(context(kind+'_drain_'+i),{type:'status'});assert.equal(drained.code,'RATE_LIMITED');assert.equal((await f.engine.dispatch(context(kind+'_denied'),{type:kind})).code,'RATE_LIMITED');assert.equal(f.store.findReceipt('discord:'+kind+'_denied'),null);}if(previous)assert.notEqual(body(result),previous);previous=body(result);if(body(result).includes('Список завершён.'))break;}
  assert.ok(texts.length>1);assert.match(texts.at(-1),/Список завершён/);const complete=texts.join('\n');const names=kind==='shop'?chosen.catalogs.shop.map(i=>shopCommandName(i.id)!==i.id?shopCommandName(i.id):i.name):chosen.catalogs.actions.map(i=>i.name);for(const name of names)assert.ok(complete.includes(safeReplyText(name)),name);for(const text of texts)assert.match(text,/Показано \d+–\d+ из \d+/);
  if(kind==='shop'){const ids=[...complete.matchAll(/ · ID (catalog_\d+)/g)].map(m=>m[1]);assert.deepEqual(ids,Array.from({length:60},(_,n)=>'catalog_'+String(n).padStart(3,'0')));}
 }
 const world=f.store.load().checkpoint.world,player=world.players[0],decision=applyPlayerCommand(world,player,{type:'help'},'fixture',undefined,chosen),plan=planBuiltinPresentation(decision,world,player,{type:'help'},chosen,new Set(),'http://'+ 'a'.repeat(505));plan.records=[plan.records.at(-1)];
 const result=composeGeneratedResult({ok:true,code:'HELP',message:'fixture',commandId:'discord:'+Array.from('"\\😀'.repeat(86)).slice(0,248).join(''),snapshotSessionEpoch:Array.from('"\\😀'.repeat(86)).slice(0,256).join(''),snapshotSeq:Number.MAX_SAFE_INTEGER,data:{playerId:Array.from('"\\😀'.repeat(86)).slice(0,256).join(''),remainingWallMs:Number.MAX_SAFE_INTEGER}},plan,0,true).result;assertEnvelope(result);const theAction=chosen.catalogs.actions.find(a=>a.id===plan.records[0].id);assert.ok(body(result).includes(safeReplyText(theAction.name)));assert.ok(body(result).includes(safeReplyText(theAction.syntax)));
 }finally{await f.engine.close();}
});

test('private cursor changes only on successful commit, has bounded LRU reset, and engine receipt conflicts/rate denials do not advance',async()=>{
 const cursors=presentationCursors(),ids=['a','b'];const first=cursors.preview('actor','shop',ids);assert.equal(first.start,0);assert.equal(cursors.preview('actor','shop',ids).start,0);first.committed(1);assert.equal(cursors.preview('actor','shop',ids).start,1);assert.equal(cursors.preview('actor','shop',['b','a']).reset,true);for(let n=0;n<4096;n++)cursors.preview('other'+n,'shop',ids).committed(1);assert.equal(cursors.preview('actor','shop',ids).reset,true);
 let inject=false,seen=[];const f=await game();await f.engine.close();const store=new SQLiteStore(f.file),port=new Proxy(store,{get(target,key){if(key==='commit')return b=>{if(inject){seen.push(b);throw Error('synthetic not committed');}return target.commit(b)};const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value}}),engine=await createEngine({store:port,config,clock:f.clock});try{await engine.dispatch(context('join'),{type:'join'});inject=true;const result=await engine.dispatch(context('failure'),{type:'help'});assert.equal(result.code,'STORAGE_UNAVAILABLE');assert.equal(store.findReceipt('discord:failure'),null);assert.equal(seen.length,1);assert.equal(seen[0].receiptInserts.length,0,'8.3a (T5): help keeps no receipt');}finally{await engine.close();}
});

test('handler authored information-like/missing-page/oversized results retain exact message and data with no generated inference',async()=>{
 for(const authored of [{ok:true,code:'HELP',message:'Авторский "\\"\n😀 ответ',data:{entityId:'authored'}},{ok:true,code:'INVENTORY',message:'Я'.repeat(4096),data:{textPages:Array(10).fill('Я'.repeat(1900))}},{ok:false,code:'NOT_ALIVE',message:'Авторский отказ без страниц.'}]){
  const f=await game(config,{domains:{player:{mine:()=>structuredClone(authored)}}});try{await f.engine.dispatch(context('join'),{type:'join'});const result=await f.engine.dispatch(context('authored'),{type:'mine'});assert.equal(result.code,authored.code);assert.equal(result.message,authored.message);assert.deepEqual(result.data?.textPages,authored.data?.textPages);assert.deepEqual(result.data,{...authored.data,playerId:f.engine.publicSnapshot().players[0].id});assert.deepEqual(f.store.findReceipt('discord:authored').result,result);assert.equal(f.engine.adminSnapshot().admin.storageReady,true);}finally{await f.engine.close();}
 }
});

test('installed SDK small global allowance holds other ordinary routes while actual callback stays prompt, and global429/cancel settles',async t=>{
 const calls=[],client=sdkClient(async url=>{calls.push({url,at:Date.now()});return response({})});client.rest.options.globalRequestsPerSecond=2;const owner=ownDiscordTransport(client.rest);let allowanceTrace;
 try{await owner.run(()=>client.rest.get('/channels/100000000000000001'),1500);await owner.run(()=>client.rest.get('/channels/100000000000000002'),1500);const deadline=client.rest.globalReset,a=owner.run(()=>client.rest.get('/channels/100000000000000003'),1600),b=owner.run(()=>client.rest.get('/guilds/100000000000000004'),1600);const slash=interaction(client),ackStarted=Date.now();await owner.run(()=>slash.deferReply(),200);const ackReturned=Date.now();assert.equal(slash.deferred,true);assert.ok(ackReturned-ackStarted<500);await Promise.all([a,b]);const callback=calls.find(c=>c.url.includes('/callback'));assert.ok(callback.at-ackStarted<200,'initial callback fetch stays prompt');for(const call of calls.filter(c=>/000003|000004/.test(c.url)))assert.ok(call.at>=deadline,'ordinary fetch respects the actual shared global reset');allowanceTrace={deadline,ackStarted,ackReturned,calls};}
 finally{owner.stop();await owner.drain();owner.release();await client.destroy();}
 let rejected=false,signal429;const trace=[],rateEvents=[],globalApplied=new Promise(resolve=>signal429=resolve),limited=sdkClient(async url=>{trace.push({url,at:Date.now()});if(!url.includes('/callback')&&!rejected){rejected=true;const deadline=Date.now()+80;rateEvents.push({responseReturnedAt:Date.now(),deadline});signal429(deadline);return new Response(JSON.stringify({global:true,retry_after:0.08}),{status:429,headers:{'Content-Type':'application/json','X-RateLimit-Global':'true','Retry-After':'0.08'}})}return response({})});
 // Anchor assertions to the actual synthetic 429 response boundary and its
 // advertised retry deadline, rather than an unrelated SDK allowance meter.
 const owned=ownDiscordTransport(limited.rest);
 try{const a=owned.run(()=>limited.rest.get('/channels/200000000000000001'),500);const deadline=await globalApplied;const slash=interaction(limited),ackStarted=Date.now();await owned.run(()=>slash.deferReply(),200);const ackReturned=Date.now();assert.equal(slash.deferred,true);assert.ok(ackReturned-ackStarted<500);const callback=trace.find(c=>c.url.includes('/callback'));assert.ok(callback.at-ackStarted<200,'actual callback fetch is independent of ordinary route wait');await a;const b=owned.run(()=>limited.rest.get('/guilds/200000000000000002'),500);await b;const ordinary=trace.filter(c=>!c.url.includes('/callback'));assert.equal(ordinary.length,3);for(const fetch of ordinary.slice(1))assert.ok(fetch.at>=deadline,'no ordinary retry/cross-route fetch before actual global429 deadline');
  limited.rest.globalRemaining=0;limited.rest.globalReset=Date.now()+60000;const pending=owned.run(()=>limited.rest.get('/channels/200000000000000003'),5000).catch(e=>e);await pause();const before=Date.now();owned.stop();await Promise.all([pending,owned.drain()]);assert.ok(Date.now()-before<200);assert.equal(trace.some(c=>c.url.includes('000003')),false);const evidence={allowance:allowanceTrace,global429:{deadline,ackStarted,ackReturned,rateEvents,trace}};writeFileSync('test-results/native-1-3/loop4-global-rate-followup.json',JSON.stringify(evidence,null,2));t.diagnostic(JSON.stringify(evidence));
 }finally{owned.stop();await owned.drain();owned.release();await limited.destroy();}
});

test('real SDK HTTP400/code40060 conversion edits exact retained pages despite false ACK flags; identity/starter/resources/engagement unchanged',async()=>{
 const f=await game(),id='100000000000000001';await f.engine.dispatch(context(id),{type:'join'});const receipt=f.store.findReceipt('discord:'+id).result,before=f.store.load(),calls=[];f.tick();
 const client=sdkClient(async(url,init)=>{const request=JSON.parse(init.body);calls.push({url,request});if(url.includes('/callback'))return new Response(JSON.stringify({message:'synthetic already acknowledged',code:40060}),{status:400,headers:{'Content-Type':'application/json'}});return response({id:'200000000000000001',channel_id:'300000000000000001',author:{id:'100000000000000000',username:'fixture',discriminator:'0',avatar:null},content:request.content,attachments:[],embeds:[],mentions:[],mention_roles:[],timestamp:'2026-10-15T00:00:00.000Z',edited_timestamp:null,type:0,pinned:false,tts:false,flags:0})});const adapter=startDiscord(f.engine,{token:'synthetic.components.token',clientFactory:()=>client,access,clock:f.clock.wallNow});
 try{const slash=interaction(client,id);assert.equal(slash.deferred,false);assert.equal(slash.replied,false);await adapter.handleInteraction(slash);assert.equal(calls[0].url.includes('/callback'),true);assert.equal(calls.length,1+receipt.data.textPages.length);writeFileSync('test-results/native-1-3/loop4-sdk40060-trace.json',JSON.stringify(calls,null,2));assert.ok(decodeURIComponent(new URL(calls[1].url).pathname).endsWith('/messages/@original'));assert.deepEqual(calls.slice(1).map(c=>c.request.content),receipt.data.textPages);assert.deepEqual(f.store.findReceipt('discord:'+id).result,receipt);const after=f.store.load();assert.deepEqual(after.identities,before.identities);assert.deepEqual(after.checkpoint.world.players,before.checkpoint.world.players);assert.deepEqual(after.checkpoint.world.starterGrants,before.checkpoint.world.starterGrants);assert.equal(f.engine.adminSnapshot().admin.storageReady,true);}finally{await adapter.close();await f.engine.close();}
});


test('membership change resets continuation while current values keep order and historical replay remains exact',async()=>{
 const raw=structuredClone(base);raw.gear.items.push({id:'long-record',name:'Длинное имя '+ 'Ж'.repeat(256-[...'Длинное имя '].length),category:'gear',weight:1,sellValue:0});const selected=loadGameConfig(raw);let invocation=0;
 const f=await game(selected,{domains:{player:{mine:(w,p,c,id,intents)=>{invocation++;writeFileSync('test-results/native-1-3/loop4-membership-handler-trace.json',JSON.stringify({invocation,intentKeys:Object.keys(intents),player:p.id}));if(invocation<=2){for(let n=0;n<(invocation===1?120:1);n++){const item={id:'changed_'+invocation+'_'+String(n).padStart(3,'0'),ownerId:p.id,catalogId:'long-record',condition:100,starter:false,location:{kind:'inventory',playerId:p.id}};w.items.push(item);intents.custodyInserts.push({id:'custody_'+item.id,itemId:item.id,ownerId:p.id,from:null,to:item.location,actorId:p.id,cause:'synthetic-fixture',gameMs:w.gameMs,wallMs:w.lastObservedWallMs});}}else for(const i of w.items)i.condition=73;p.resources.coins++;return {ok:true,code:'FIXTURE',message:'Синтетическое изменение'};}}}});
 try{const commit=f.store.commit.bind(f.store);f.store.commit=b=>{try{return commit(b)}catch(error){writeFileSync('test-results/native-1-3/loop4-membership-commit-trace.json',JSON.stringify({message:error.message,stack:error.stack,batch:b},null,2));throw error}};const joined=await f.engine.dispatch(context('join'),{type:'join'});assert.equal(joined.code,'JOINED');const seeded=await f.engine.dispatch(context('seed'),{type:'mine'});assert.equal(seeded.code,'FIXTURE');f.tick();const first=await f.engine.dispatch(context('first'),{type:'inventory'});assertEnvelope(first);assert.match(body(first),/Показано 1–\d+ из 122/);assert.match(body(first),/Для продолжения/);f.tick();await f.engine.dispatch(context('membership'),{type:'mine'});f.tick();const reset=await f.engine.dispatch(context('reset'),{type:'inventory'});assert.match(body(reset),/Показано 1–\d+ из 123/);assert.match(body(reset),/Новый список/);assert.equal(f.store.findReceipt('discord:first'),null,'8.3a (T5): inventory keeps no receipt');
 const end=Number(/Показано 1–(\d+)/.exec(body(reset))[1]);f.tick();await f.engine.dispatch(context('values'),{type:'mine'});f.tick();const current=await f.engine.dispatch(context('current'),{type:'inventory'});assertEnvelope(current);assert.ok(body(current).includes('Показано '+(end+1)+'–'));assert.equal(body(current).includes('Новый список'),false);assert.match(body(current),/состояние 73%/);assert.ok(body(current).includes('монеты '+f.store.load().checkpoint.world.players[0].resources.coins));
 const w=f.store.load().checkpoint.world,p=w.players[0],empty=structuredClone(w);empty.items=[];const plan=planBuiltinPresentation(applyPlayerCommand(empty,p,{type:'inventory'},'empty',undefined,selected),empty,p,{type:'inventory'},selected,new Set(),'http://127.0.0.1:18084');const result=composeGeneratedResult({...first,data:{playerId:p.id}},plan,0,true).result;assertEnvelope(result);assert.match(body(result),/Предметов нет\./);assert.doesNotMatch(body(result),/Всего предметов/);
 }finally{await f.engine.close();}
});

test('installed SDK keeps the longest overlapping server global cooldown across registration and DM routes',async()=>{
 const arrivals=[],responses=[],trace=[];let releaseLong,releaseShort,signalArrivals;const bothArrived=new Promise(resolve=>signalArrivals=resolve);let longSeen=false,shortSeen=false;
 const client=sdkClient(async url=>{trace.push({url,at:Date.now()});if(url.includes('/applications/')&&url.endsWith('/commands')&&!longSeen){longSeen=true;arrivals.push('long');if(arrivals.length===2)signalArrivals();return new Promise(resolve=>releaseLong=()=>{const at=Date.now();responses.push({kind:'long',at});resolve(new Response(JSON.stringify({global:true,retry_after:0.35}),{status:429,headers:{'Content-Type':'application/json','X-RateLimit-Global':'true','Retry-After':'0.35'}}));});}if(url.includes('/channels/')&&url.endsWith('/messages')&&!shortSeen){shortSeen=true;arrivals.push('short');if(arrivals.length===2)signalArrivals();return new Promise(resolve=>releaseShort=()=>{const at=Date.now();responses.push({kind:'short',at});resolve(new Response(JSON.stringify({global:true,retry_after:0.05}),{status:429,headers:{'Content-Type':'application/json','X-RateLimit-Global':'true','Retry-After':'0.05'}}));});}return response({});});
 const owner=ownDiscordTransport(client.rest);try{
  const registration=owner.run(()=>client.rest.post('/applications/100000000000000000/commands',{body:{name:'fixture',description:'fixture',type:1,options:[]}}),1200);
  const dm=owner.run(()=>client.rest.post('/channels/100000000000000001/messages',{body:{content:'fixture'}}),1200);
  await bothArrived;releaseLong();await pause();releaseShort();await pause();
  const longestDeadline=Math.max(...responses.map(r=>r.at+(r.kind==='long'?350:50)));
  const ordinary=owner.run(()=>client.rest.get('/channels/100000000000000002'),1200),slash=interaction(client),ackStarted=Date.now();
  await owner.run(()=>slash.deferReply(),200);assert.equal(slash.deferred,true);assert.ok(Date.now()-ackStarted<200);
  await Promise.all([registration,dm,ordinary]);
  const nonCallback=trace.filter(r=>!r.url.includes('/callback'));assert.equal(nonCallback.length,5);
  for(const fetch of nonCallback.slice(2))assert.ok(fetch.at>=longestDeadline-5,'all retries and queued ordinary work honor the longest server deadline');
  const callback=trace.find(r=>r.url.includes('/callback'));assert.ok(callback.at<ackStarted+200,'interaction callback remains exempt and prompt');
 }finally{owner.stop();await owner.drain();owner.release();await client.destroy();}
});

test('installed SDK rechecks global 429 after a same-major wait; callback stays prompt and cancel drains cleanly',async()=>{
 const trace=[];let releasePatch,signalPatch,signalGlobal;const patchStarted=new Promise(r=>signalPatch=r),globalReturned=new Promise(r=>signalGlobal=r);let channelFirst=true,globalEventAt;
 const client=sdkClient(async(url,init)=>{
  const method=init.method??'GET',entry={url,method,at:performance.now()};trace.push(entry);
  if(method==='PATCH'&&url.endsWith('/messages/@original')){signalPatch();return new Promise(resolve=>releasePatch=()=>resolve(new Response('{}',{headers:{'Content-Type':'application/json','X-RateLimit-Bucket':'same-major-wait','X-RateLimit-Remaining':'1','X-RateLimit-Reset-After':'0'}})));}
  if(method==='POST'&&url.includes('/channels/200000000000000002/messages')&&channelFirst){channelFirst=false;globalEventAt=performance.now();signalGlobal();await new Promise(r=>setTimeout(r,20));return new Response(JSON.stringify({global:true,retry_after:0.35}),{status:429,headers:{'Content-Type':'application/json','X-RateLimit-Global':'true','Retry-After':'0.35'}});}
  return response({});
 });const owner=ownDiscordTransport(client.rest);
 try{
  const patch=owner.run(()=>client.rest.patch('/webhooks/123456789012345678/synthetic-token/messages/@original',{body:{content:'edit'}}),1800);await patchStarted;
  const follow=owner.run(()=>client.rest.post('/webhooks/123456789012345678/synthetic-token',{body:{content:'followup'}}),1800);
  const channel=owner.run(()=>client.rest.post('/channels/200000000000000002/messages',{body:{content:'rate-limit fixture'}}),1800);await globalReturned;
  const slash=interaction(client,'100000000000000002');const callbackStarted=performance.now();await owner.run(()=>slash.deferReply(),200);const callbackFetch=trace.find(r=>r.url.includes('/callback'));
  assert.ok(callbackFetch.at-callbackStarted<200,'initial callback remains exempt from the global cooldown');
  await new Promise(r=>setTimeout(r,50));releasePatch();await Promise.all([patch,channel,follow]);
  const followFetch=trace.find(r=>r.url.includes('/webhooks/123456789012345678/synthetic-token')&&r.method==='POST');
  assert.ok(followFetch.at>=globalEventAt+350,'same-major follow-up observes the channel global deadline before fetch');
  client.rest.globalRemaining=0;client.rest.globalReset=Date.now()+60000;const cancelled=owner.run(()=>client.rest.get('/channels/200000000000000003'),5000).catch(e=>e);await pause();owner.stop();await Promise.all([cancelled,owner.drain()]);
  assert.equal(trace.some(r=>r.url.includes('/channels/200000000000000003')),false,'cancelled wait starts no fetch and drain settles');
 }finally{owner.stop();await owner.drain();owner.release();await client.destroy();}
});

test('installed SDK merges late discovered webhook bucket debt before the next known route',async()=>{
 const trace=[];let releaseOld,releaseNew,signalArrivals;const bothArrived=new Promise(resolve=>signalArrivals=resolve);let oldSeen=false,newSeen=false;
 const client=sdkClient(async(url,init)=>{const method=init.method??'GET';trace.push({url,method,at:Date.now()});const headers={'Content-Type':'application/json','X-RateLimit-Bucket':'shared-webhook-bucket'};
  if(method==='PATCH'&&url.endsWith('/messages/@original')&&!oldSeen){oldSeen=true;if(newSeen)signalArrivals();return new Promise(resolve=>releaseOld=()=>{const at=Date.now();trace.at(-1).oldResponseAt=at;resolve(new Response('{}',{headers:{...headers,'X-RateLimit-Remaining':'1','X-RateLimit-Reset-After':'0.01'}}));});}
  if(method==='POST'&&url.endsWith('/webhooks/123456789012345678/synthetic-token')&&!newSeen){newSeen=true;if(oldSeen)signalArrivals();return new Promise(resolve=>releaseNew=()=>{const at=Date.now();trace.at(-1).newResponseAt=at;resolve(new Response('{}',{headers:{...headers,'X-RateLimit-Remaining':'0','X-RateLimit-Reset-After':'0.35'}}));});}
  return new Response('{}',{headers});
 });const owner=ownDiscordTransport(client.rest);try{
  const patch=owner.run(()=>client.rest.patch('/webhooks/123456789012345678/synthetic-token/messages/@original',{body:{content:'edit'}}),1200);
  const follow=owner.run(()=>client.rest.post('/webhooks/123456789012345678/synthetic-token',{body:{content:'followup'}}),1200);
  await bothArrived;releaseNew();await pause();releaseOld();await Promise.all([patch,follow]);
  const exhaustedAt=trace.find(r=>r.newResponseAt!==undefined).newResponseAt,known=owner.run(()=>client.rest.patch('/webhooks/123456789012345678/synthetic-token/messages/@original',{body:{content:'next'}}),1200);
  const slash=interaction(client),ackStarted=Date.now();await owner.run(()=>slash.deferReply(),200);assert.equal(slash.deferred,true);assert.ok(Date.now()-ackStarted<200);
  await known;const subsequent=trace.filter(r=>r.method==='PATCH'&&r.url.endsWith('/messages/@original')).at(-1);assert.ok(subsequent.at>=exhaustedAt+345,'older remaining=1 response cannot forgive newer exhausted debt');
  assert.ok(trace.find(r=>r.url.includes('/callback')).at<ackStarted+200,'unrelated callback remains usable during bucket wait');
 }finally{owner.stop();await owner.drain();owner.release();await client.destroy();}
});
