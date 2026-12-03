import test,{before} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync,copyFileSync,cpSync} from 'node:fs';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
import {once,EventEmitter} from 'node:events';
import {createServer} from 'node:net';
import {build} from 'esbuild';
import {Client,ClientApplication,ChatInputCommandInteraction,InteractionWebhook,ChannelType,Events} from 'discord.js';
import {moduleAt,fixture,root,secret,waitFor,environment,commitWorld} from '../helpers.mjs';
mkdirSync(join(root,'test-results','native-1-3'),{recursive:true});
const {startDiscord,createEngine,bindPresentationLink}=await moduleAt('tests/discord-exports.ts');
const {SQLiteStore}=await moduleAt('src/infrastructure/sqlite-store.ts'),{loadGameConfig}=await moduleAt('src/domain/config.ts'),{startSimulator}=await moduleAt('src/adapters/simulator.ts');
const config=loadGameConfig(JSON.parse(readFileSync('config/game.json','utf8'))),pause=()=>new Promise(r=>setImmediate(r)),access={allows:id=>id==='100'};
const ctx=id=>({kind:'discord',actorId:'100',commandId:'discord:'+id,receivedWallMs:1000000});
function message(content='!старт',id='200'){const replies=[];return {replies,m:{guildId:null,channel:{type:ChannelType.DM},author:{id:'100',bot:false},id,webhookId:null,system:false,content,reply:async o=>replies.push(o)}};}
async function game(options={}){const file=join(fixture(),'world.sqlite'),clock={wallNow:()=>1000000,monotonicNow:()=>0},store=new SQLiteStore(file),engine=await createEngine({store,config,clock,...options});bindPresentationLink(engine,'http://127.0.0.1:18084');return {file,store,engine,clock};}
class FakeClient extends EventEmitter {async login(){}destroy(){this.destroyed=true;}}
function sdk(fetch){const client=new Client({intents:[]});client.login=async()=>{};client.rest.setToken('synthetic');client.rest.options.makeRequest=fetch;client.application=new ClientApplication(client,{id:'100000000000000000',name:'synthetic',flags:0});return client;}
function assertSafe(rows){assert.ok(rows.length<=32);for(const row of rows){assert.deepEqual(Object.keys(row).sort(),['surface','stage','outcome','dispatchReturned','count','completedPages','plannedPages'].sort());assert.ok(['dm','slash'].includes(row.surface));assert.ok(['ack','reply'].includes(row.stage));assert.ok(['failed','timeout','cancelled','limited'].includes(row.outcome));for(const key of ['count','completedPages','plannedPages'])assert.ok(Number.isSafeInteger(row[key])&&row[key]>=0);}}

test('delivery failure aggregates are immediate/throttled/final, actorless and independent of exact receipt/Gateway/storage',async()=>{
 const f=await game();await f.engine.dispatch(ctx('200'),{type:'join'});const before=f.store.load(),receipt=f.store.findReceipt('discord:200').result,logs=[],client=new FakeClient();let mono=0;
 const adapter=startDiscord(f.engine,{token:'synthetic.components.token',access,clientFactory:()=>client,clock:f.clock.wallNow,monotonicNow:()=>mono,onDelivery:rows=>logs.push(rows)});client.emit(Events.ClientReady);
 try{for(let n=0;n<20;n++){const m=message();m.m.reply=async()=>{throw Error('private-author-message-token-path-sentinel')};await adapter.handleMessage(m.m);}assert.equal(logs.length,1);assert.equal(logs[0][0].count,1);mono=59999;const fail=message();fail.m.reply=async()=>{throw Error('secret')};await adapter.handleMessage(fail.m);assert.equal(logs.length,1);mono=60000;await adapter.handleMessage(fail.m);assert.equal(logs.length,2);assert.equal(logs[1][0].count,22);assert.equal(logs[1][0].dispatchReturned,true);assert.equal(f.engine.adminSnapshot().admin.discordStatus,'ready');assert.equal(f.engine.adminSnapshot().admin.storageReady,true);assert.deepEqual(f.store.load().checkpoint.world.players,before.checkpoint.world.players);assert.deepEqual(f.store.findReceipt('discord:200').result,receipt);assert.equal(JSON.stringify(logs).includes('sentinel'),false);}
 finally{await adapter.close();assert.equal(logs.length,3);for(const rows of logs)assertSafe(rows);await f.engine.close();}
});

test('partial/limited authored replies stop at failure, retain exact pages, and throwing/rejecting logger cannot affect saving or close',async()=>{
 const pages=['первая','вторая','третья'];const f=await game({domains:{player:{mine:()=>({ok:true,code:'AUTHORED',message:'Авторский ответ',data:{textPages:pages}})}}});await f.engine.dispatch(ctx('join'),{type:'join'});const logs=[];const adapter=startDiscord(f.engine,{token:'',access,clock:f.clock.wallNow,onDelivery:rows=>logs.push(rows)});
 try{let attempts=0;const m=message('!руда','300');m.m.reply=async()=>{if(++attempts===2)throw Error('private');};await adapter.handleMessage(m.m);assert.equal(attempts,2);assert.deepEqual(f.store.findReceipt('discord:300').result.data.textPages,pages);assert.deepEqual(logs[0][0],{surface:'dm',stage:'reply',outcome:'failed',dispatchReturned:true,count:1,completedPages:1,plannedPages:3});assert.equal(f.engine.adminSnapshot().admin.storageReady,true);}finally{await adapter.close();await f.engine.close();}
 const g=await game({domains:{player:{mine:()=>({ok:true,code:'AUTHORED',message:'Авторский ответ',data:{textPages:Array(100).fill('界'.repeat(1900))}})}}});await g.engine.dispatch(ctx('join'),{type:'join'});const records=[];const limited=startDiscord(g.engine,{token:'',access,clock:g.clock.wallNow,onDelivery:rows=>{records.push(rows);throw Error('logger private')}});
 try{const m=message('!руда','400');await limited.handleMessage(m.m);assert.equal(records[0][0].outcome,'limited');assert.equal(records[0][0].dispatchReturned,true);assert.ok(records[0][0].completedPages>0);assert.equal(g.store.findReceipt('discord:400').result.data.textPages.length,100);assert.equal(g.engine.adminSnapshot().admin.storageReady,true);}finally{await limited.close();await g.engine.close();}
 const rejected=[];const quiet=startDiscord({publicSnapshot:()=>({map:{width:36,height:26}}),dispatch:async()=>({ok:true,code:'X',message:'fixture'})},{token:'',access,onDelivery:()=>Promise.reject(Error('logger rejects'))});const unhandled=e=>rejected.push(e);process.on('unhandledRejection',unhandled);try{const m=message();m.m.reply=async()=>{throw Error('private')};await quiet.handleMessage(m.m);await quiet.close();await pause();assert.deepEqual(rejected,[]);}finally{process.off('unhandledRejection',unhandled);await quiet.close();}
});

test('actual SDK failed ACK precedes dispatch; reply timeout and cancellation are classified with owned close/drain settlement',async()=>{
 const f=await game(),logs=[],client=sdk(async()=>new Response(JSON.stringify({code:10062,message:'synthetic expired'}),{status:400,headers:{'Content-Type':'application/json'}}));let calls=0;const original=f.engine.dispatch.bind(f.engine);f.engine.dispatch=(...args)=>{calls++;return original(...args)};
 let adapter=startDiscord(f.engine,{token:'synthetic.components.token',access,clientFactory:()=>client,onDelivery:rows=>logs.push(rows)});
 const slash={client,user:{id:'100',bot:false},id:'100000000000000001',token:'synthetic',guildId:null,channel:{type:ChannelType.DM},commandName:'start',options:{data:[]},isChatInputCommand:()=>true,deferred:false,replied:false,deferReply:ChatInputCommandInteraction.prototype.deferReply};
 try{await adapter.handleInteraction(slash);assert.equal(calls,0);assert.equal(f.store.findReceipt('discord:'+slash.id),null);assert.deepEqual(logs[0][0],{surface:'slash',stage:'ack',outcome:'failed',dispatchReturned:false,count:1,completedPages:0,plannedPages:1});}finally{await adapter.close();await f.engine.close();}
 for(const cancelled of [false,true]){const g=await game();await g.engine.dispatch(ctx('200'),{type:'join'});const trace=[],observed=[],c=sdk(async(_,init)=>{trace.push('started');await new Promise((_,reject)=>init.signal.addEventListener('abort',()=>{trace.push('abort');setTimeout(()=>{trace.push('settled');reject(new DOMException('abort','AbortError'))},25)},{once:true}));throw Error('unreachable')});adapter=startDiscord(g.engine,{token:'synthetic.components.token',access,clientFactory:()=>c,replyTimeoutMs:cancelled?5000:20,onDelivery:rows=>observed.push(rows)});
  try{const m=message();m.m.reply=options=>c.rest.post('/channels/100000000000000002/messages',{body:options});const handling=adapter.handleMessage(m.m);await waitFor(()=>trace.length>0);if(cancelled){let finished=false;const closing=adapter.close().then(()=>finished=true);await pause();assert.equal(finished,false);await Promise.all([handling,closing]);}else await handling;assert.equal(observed[0][0].outcome,cancelled?'cancelled':'timeout');assert.equal(observed[0][0].dispatchReturned,true);assert.equal(trace.at(-1),'settled');assert.equal(g.engine.adminSnapshot().admin.storageReady,true);assert.ok(g.store.findReceipt('discord:200'));}finally{await adapter.close();await g.engine.close();}
 }
});

test('aggregate counters saturate in fixed cells and callback failures remain contained',async()=>{
 const {observeDelivery}=await moduleAt('src/adapters/discord-delivery.ts'),logs=[],observer=observeDelivery(rows=>logs.push(rows),()=>0),value={surface:'dm',stage:'reply',outcome:'limited',dispatchReturned:true,completedPages:Number.MAX_SAFE_INTEGER,plannedPages:Number.MAX_SAFE_INTEGER};observer.record(value);observer.record(value);observer.close();observer.close();assert.equal(logs.length,2);assert.equal(logs[1].length,1);assert.equal(logs[1][0].completedPages,Number.MAX_SAFE_INTEGER);assert.equal(logs[1][0].plannedPages,Number.MAX_SAFE_INTEGER);assert.equal(logs[1][0].count,2);assertSafe(logs[1]);
});

async function freePort(){const server=createServer();server.listen(0,'127.0.0.1');await once(server,'listening');const port=server.address().port;await new Promise(r=>server.close(r));return port;}
let startupDir,startupBundle,startupBuiltMs;
// The bundle is built once, before any timed test body. The plugin fails the build if the client seam did not match.
before(async()=>{startupDir=fixture();startupBundle=join(startupDir,'main-fixture.mjs');
 // Actual main/adapter/engine/SQLite/logger. Only the constructed network client
 // is replaced by a local emitter; no source/wire/API injection in the product.
 const clientSource=`import {EventEmitter as SyntheticEvents} from 'node:events';class SyntheticClient extends SyntheticEvents {application={commands:{create:async()=>{}}};async login(){queueMicrotask(()=>{this.emit(Events.ClientReady);this.emit(Events.MessageCreate,{guildId:null,channel:{type:ChannelType.DM},author:{id:'100',bot:false},id:'9000',webhookId:null,system:false,content:'!старт',reply:async()=>{throw Error('RAW_PRIVATE_FAILURE_SENTINEL')}})})}destroy(){}}`;
 await build({entryPoints:[join(root,'src/main.ts')],outfile:startupBundle,bundle:true,platform:'node',format:'esm',target:'node24',packages:'external',plugins:[{name:'synthetic-network-client',setup(b){b.onLoad({filter:/src[\\/]adapters[\\/]discord\.ts$/},args=>{const source=readFileSync(args.path,'utf8'),contents=source.replace('new Client(discordClientOptions())','new SyntheticClient()');if(!contents.includes('new SyntheticClient()'))throw Error('client seam not replaced');return {contents:clientSource+contents,loader:'ts'};});}}]});
 startupBuiltMs=Date.now();});
test('actual production startup wires bounded safe delivery logger for a committed synthetic rejected reply',{timeout:60000},async t=>{
 const phases={bundled:startupBuiltMs,start:Date.now()};const dir=startupDir,port=await freePort(),file=environment(dir,port,'DISCORD_TOKEN=synthetic.components.token\n'),list=join(dir,'synthetic-access.json');writeFileSync(list,'{"allowedUserIds":["100"]}');mkdirSync(join(dir,'config'));copyFileSync('config/game.json',join(dir,'config/game.json'));cpSync('dist/public',join(dir,'public'),{recursive:true});
 const child=spawn(process.execPath,[startupBundle,'--config-env='+file,'--discord-access-file='+list],{cwd:root,windowsHide:true,stdio:['ignore','pipe','pipe']});phases.spawn=Date.now();let logs='';child.stdout.on('data',d=>{phases.firstStdout??=Date.now();logs+=d;});child.stderr.on('data',d=>{phases.firstStderr??=Date.now();logs+=d;});
 try{await waitFor(()=>logs.includes('Discord-доставка:'),45000);phases.deliveryLog=Date.now();const health=await waitFor(async()=>{const h=await (await fetch('http://127.0.0.1:'+port+'/api/health')).json();return h.ready?h:null;},45000);phases.ready=Date.now();assert.deepEqual(health,{ok:true,ready:true,discord:'ready'});const summaries=logs.split('\n').filter(line=>line.startsWith('Discord-доставка:')).map(line=>JSON.parse(line.slice('Discord-доставка:'.length)));assert.equal(summaries.length,1);assertSafe(summaries[0]);assert.equal(summaries[0][0].dispatchReturned,true);for(const privateText of ['RAW_PRIVATE_FAILURE_SENTINEL','9000',secret,list,'synthetic.components.token'])assert.equal(logs.includes(privateText),false);// 8.3a (T4): the running process saves the join only at its next save point, so the applied join is observed through /api/snapshot.
const view=await (await fetch('http://127.0.0.1:'+port+'/api/snapshot')).json();assert.equal(view.players.length,1,'the committed join is applied');}
 catch(error){t.diagnostic(JSON.stringify({phases,log:logs.split(secret).join('[secret]').split(list).join('[list]').split(dir).join('[dir]')}));throw error;}
 finally{if(child.exitCode===null&&child.signalCode===null){child.kill();await once(child,'exit');}writeFileSync('test-results/native-1-3/loop4-main-startup-fixture.log',logs);}
});
async function cli(file,mode,receipt){const child=spawn(process.execPath,['scripts/simulate.mjs','--config-env='+file,mode,'--receipt='+receipt,'--command=!старт'],{cwd:root,windowsHide:true,stdio:['ignore','pipe','pipe']});let text='',errors='';child.stdout.on('data',d=>text+=d);child.stderr.on('data',d=>errors+=d);await once(child,'exit');return {code:child.exitCode,results:text.trim()?text.trim().split('\n').map(line=>JSON.parse(line)):[],errors};}
test('genuine simulator CLI single120/121/128 accepts129 denies; roster uses only actual three-character suffix',{timeout:60000},async()=>{
 const f=await game({testMode:true}),dir=fixture(),file=environment(dir,18084),server=await startSimulator(f.engine,{trustedSimulator:true,dataDir:dir,adminToken:secret});
 try{for(const length of [120,121,128,129]){const receipt='R'.repeat(length),sent=await cli(file,'--actor=single',receipt);assert.equal(sent.code,length<=128?0:1,sent.errors);assert.equal(f.store.findReceipt('sim:'+receipt)!==null,length<=128);}for(const length of [125,126]){const receipt='Z'.repeat(length),sent=await cli(file,'--roster=1',receipt);assert.equal(sent.code,length===125?0:1,sent.errors);assert.equal(f.store.findReceipt('sim:'+receipt+'_01')!==null,length===125);}const again=await cli(file,'--roster=1','Z'.repeat(125));assert.equal(again.results[0].data.playerId,f.store.findReceipt('sim:'+'Z'.repeat(125)+'_01').result.data.playerId);}finally{await server.close();await f.engine.close();}
});

test('hero inspector shows all published items and exposes IDs only to signed-in admins',async()=>{
 const {webHarness,mockSockets}=await import('../acceptance/web-harness.mjs'),{project}=await moduleAt('src/application/projection.ts');const f=await game();try{
 await f.engine.dispatch(ctx('join'),{type:'join',displayName:'Одинаковое имя'});await f.engine.dispatch({...ctx('other'),actorId:'101'},{type:'join',displayName:'Одинаковое имя'});const w=f.store.load().checkpoint.world,p=w.players[0],owner=w.players[1];
 for(let n=0;n<150;n++)w.items.push({id:'published_'+n,ownerId:n%3===1?owner.id:p.id,catalogId:'pistol',condition:73,starter:false,location:n%3===0?{kind:'inventory',playerId:p.id}:n%3===1?{kind:'rescued',carrierId:p.id,battleId:'fixture-battle'}:{kind:'storage',playerId:p.id}});
 const inspectorConfig=structuredClone(config);inspectorConfig.gear.items.find(i=>i.id==='pistol').name='<img src=x onerror=synthetic>';const s=project(w,loadGameConfig(inspectorConfig),'observer-fixture',1,1000000,[]);const manifest=JSON.parse(readFileSync('public/art/asset-manifest.json','utf8')),html=readFileSync('public/index.html','utf8');
 const visibleText=node=>{if(node.hidden)return '';return node.children?.length?node.children.map(visibleText).join(' '):node.textContent;};
 async function selectHero(pathname){
  const {Socket,sockets}=mockSockets();
  const h=webHarness(readFileSync('dist/public/main.js','utf8'),{html,manifest,pathname,WebSocket:Socket,fetch:async path=>{
   if(path==='/api/admin/session')return {ok:true,json:async()=>({authenticated:true,csrfToken:'fixture',expiresAt:Date.now()+60000})};
   if(path==='/api/admin/snapshot')return {ok:true,json:async()=>({...s,admin:f.engine.adminSnapshot().admin})};
   return {ok:true,json:async()=>path==='/api/snapshot'?s:manifest};
  }});
  await h.flush();sockets[0].open();sockets[0].frame(s);await h.flush();
  h.elements.get('roster').children[0].emit('click');
  return h;
 }
 const h=await selectHero('/admin'),inspector=h.elements.get('inspector'),text=visibleText(inspector);
 assert.ok(text.includes('ID героя: '+p.id));const groups=[['Личное',s.players[0].inventory,item=>item.equipped?'экипировано':'инвентарь'],['Спасённое',s.players[0].rescuedItems,()=>'переносимый груз'],['На хранении',s.players[0].storedItems,()=>'хранилище']],all=groups.flatMap(([,items])=>items);assert.equal(all.length,152);
 for(const item of all){assert.ok(text.includes(item.id),item.id);assert.ok(text.includes('владелец '+item.ownerName+' ('+item.ownerId+')'));assert.ok(!text.includes(' вес '));assert.ok(text.includes('состояние '+item.condition+'%'));}
 for(const [group,items] of groups){const section=inspector.children.find(node=>node.tagName==='SECTION'&&node.children.some(child=>child.tagName==='H3'&&child.textContent===group));assert.ok(section,'section exists: '+group);assert.equal(section.hidden,false,'section is visible: '+group);assert.equal(section.children[1].textContent,'Пусто');assert.equal(section.children[1].hidden,true,'empty prompt hidden for populated section: '+group);assert.ok(section.children.length>2,'populated rows exist: '+group);assert.ok(text.includes(group));}assert.equal(text.includes('Пусто'),false);assert.match(text,/экипировано/);assert.match(text,/инвентарь/);assert.match(text,/переносимый груз/);assert.match(text,/хранилище/);
 const observer=await selectHero('/'),publicInspector=observer.elements.get('inspector'),publicText=visibleText(publicInspector);
 for(const id of [p.id,owner.id,...all.map(item=>item.id)])assert.equal(publicText.includes(id),false,id);
 for(const [group,items,status] of groups){
  const section=publicInspector.children.find(node=>node.children[0]?.textContent===group);
  const rows=section.children.slice(2);
  assert.equal(rows.length,items.length);
  const rowStrings=rows.map(visibleText).sort();
  const expected=items.map(item=>item.name+' · владелец '+item.ownerName+' · состояние '+item.condition+'% · '+status(item)).sort();
  assert.deepEqual(rowStrings,expected);
 }
 const descendants=node=>[node,...(node.children??[]).flatMap(descendants)],nodes=descendants(inspector);
 assert.equal(descendants(publicInspector).some(node=>node.tagName==='CODE'||node.tagName==='IMG'),false);
 const ids=nodes.filter(node=>node.tagName==='CODE');assert.equal(ids.length,152);assert.ok(ids.every(node=>node.listeners.size===0&&node.style.userSelect==='text'&&node.style.overflowWrap==='anywhere'));for(const code of ids){const row=code.parentElement,section=row?.parentElement;assert.ok(row,'ID row exists');assert.equal(row.hidden,false,'ID row visible');assert.equal(section?.tagName,'SECTION');assert.equal(section.hidden,false,'ID section visible');const item=all.find(candidate=>candidate.id===code.textContent),entry=groups.find(candidate=>candidate[1].includes(item));assert.ok(item,'published item matches code' );const rowText=visibleText(row);for(const field of [item.id,item.name,'владелец '+item.ownerName+' ('+item.ownerId+')','состояние '+item.condition+'%',entry[2](item)])assert.ok(rowText.includes(field),item.id+' visible field: '+field);}assert.ok(text.includes('<img src=x onerror=synthetic>'));assert.equal(nodes.some(node=>node.tagName==='IMG'),false);h.render(5000);assert.equal(h.elements.get('inspection-stale').hidden,false);
 }finally{await f.engine.close();}
});


test('actual SDK slash continuation failure is observed after durable dispatch while Gateway/storage stay ready',async()=>{
 // Variant edit500: the first edit fails, so no follow-up is attempted. Variant followup500: the edit succeeds and the first follow-up fails.
 const pages=['Первая авторская страница ответа.','Вторая авторская страница ответа.'];
 for(const variant of ['edit500','followup500']){
  const f=await game({domains:{player:{mine:()=>({ok:true,code:'AUTHORED_PAGES',message:'Авторский ответ.',data:{textPages:pages}})}}}),logs=[],requests=[];
  await f.engine.dispatch(ctx('join'),{type:'join'});const before=f.store.load().checkpoint.world.players[0];
  const client=sdk(async(url,init)=>{const decoded=decodeURIComponent(url);requests.push({url:decoded,method:init.method});if(url.includes('/callback'))return new Response('{}',{headers:{'Content-Type':'application/json'}});const fail=variant==='edit500'?decoded.endsWith('/messages/@original'):init.method==='POST'&&url.includes('/webhooks/100000000000000000/synthetic');return new Response('{}',{status:fail?500:200,headers:{'Content-Type':'application/json'}});});
  const adapter=startDiscord(f.engine,{token:'synthetic.components.token',access,clientFactory:()=>client,clock:f.clock.wallNow,onDelivery:rows=>logs.push(rows)});client.emit(Events.ClientReady);
  const slash={client,user:{id:'100',bot:false},id:'100000000000000002',token:'synthetic',guildId:null,channel:{type:ChannelType.DM},commandName:'mine',options:{data:[]},isChatInputCommand:()=>true,deferred:false,replied:false,deferReply:ChatInputCommandInteraction.prototype.deferReply,editReply:ChatInputCommandInteraction.prototype.editReply,followUp:ChatInputCommandInteraction.prototype.followUp,webhook:new InteractionWebhook(client,'100000000000000000','synthetic')};
  const isCallback=r=>r.method==='POST'&&r.url.includes('/interactions/')&&r.url.includes('/callback'),isEdit=r=>r.method==='PATCH'&&r.url.endsWith('/messages/@original'),isFollow=r=>r.method==='POST'&&r.url.includes('/webhooks/100000000000000000/synthetic');
  try{await adapter.handleInteraction(slash);assert.equal(slash.deferred,true);
   assert.equal(requests.filter(isCallback).length,1,variant);
   if(variant==='edit500'){assert.equal(requests.filter(isEdit).length,1,variant);assert.equal(requests.filter(isFollow).length,0,variant);assert.equal(requests.length,2,variant);assert.deepEqual(logs[0][0],{surface:'slash',stage:'reply',outcome:'failed',dispatchReturned:true,count:1,completedPages:0,plannedPages:2});}
   else{assert.equal(requests.filter(isEdit).length,1,variant);assert.equal(requests.filter(isFollow).length,1,variant);assert.equal(requests.length,3,variant);assert.deepEqual(logs[0][0],{surface:'slash',stage:'reply',outcome:'failed',dispatchReturned:true,count:1,completedPages:1,plannedPages:2});}
   const receipt=f.store.findReceipt('discord:'+slash.id).result;assert.equal(receipt.code,'AUTHORED_PAGES');assert.deepEqual(receipt.data.textPages,pages);
   const after=f.store.load().checkpoint.world;assert.deepEqual(after.players[0].resources,before.resources);assert.equal(after.starterGrants.length,2);
   assert.equal(f.engine.adminSnapshot().admin.discordStatus,'ready');assert.equal(f.engine.adminSnapshot().admin.storageReady,true);
  }finally{await adapter.close();await f.engine.close();}
 }
});

test('actual SDK DM HTTP500 is one POST attempt after durable dispatch and does not alter receipt or economy',async()=>{
 const f=await game(),attempts=[];await f.engine.dispatch(ctx('join'),{type:'join'});const before=f.engine.publicSnapshot().players[0];
 const client=sdk(async(url,init)=>{attempts.push({url,method:init.method,body:init.body});return new Response(JSON.stringify({message:'synthetic failure'}),{status:500,headers:{'Content-Type':'application/json'}});});
 const adapter=startDiscord(f.engine,{token:'synthetic.components.token',access,clientFactory:()=>client,clock:f.clock.wallNow});client.emit(Events.ClientReady);
 try{const m=message('!статус','200000000000000099');m.m.reply=options=>client.rest.post('/channels/100000000000000002/messages',{body:options});await adapter.handleMessage(m.m);
  const matching=attempts.filter(a=>a.url.includes('/channels/100000000000000002/messages'));assert.equal(matching.length,1);assert.equal(matching[0].method,'POST');assert.match(matching[0].body,/Игра:/);
  // 8.3a (T5): status keeps no receipt; the failed delivery alters neither the receipts nor the economy.
  assert.equal(f.store.findReceipt('discord:200000000000000099'),null);assert.deepEqual(f.engine.publicSnapshot().players[0].resources,before.resources);assert.equal(f.engine.adminSnapshot().admin.storageReady,true);
 }finally{await adapter.close();await f.engine.close();}
});

test('SQLite shop keeps opaque catalog IDs byte-exact through DM and slash delivery and restart replay',async()=>{
 const raw=JSON.parse(readFileSync('config/game.json','utf8')),ids=['odd@id','Cafe\u0301'];for(const id of ids){raw.gear.items.push({id,name:'Синтетический '+id,category:'gear',weight:1,sellValue:0});raw.catalogs.shop.push({id,name:'Синтетический '+id,category:'gear',cost:{coins:1,ore:0,medkits:0},requiredLevel:1,requiredUnlock:null,description:'fixture'});}const selected=loadGameConfig(raw),f=await game({config:selected});let engine=f.engine,store=f.store;
 await engine.dispatch(ctx('join'),{type:'join'});
 const shopPages=result=>{const pages=result.data.textPages;for(const id of ids)assert.ok(pages.some(page=>page.includes('ID '+id)),id);return pages;};
 const dm=async target=>{const sent=[],adapter=startDiscord(target,{token:'',access,clock:f.clock.wallNow});const m=message('!магазин','200000000000000201');m.m.reply=async value=>sent.push(value);try{await adapter.handleMessage(m.m);}finally{await adapter.close();}return sent;};
 try{
  // 8.3a (T5): shop keeps no receipt; a repeat after restart runs again and delivers the same pages.
  const first=await dm(engine),stored=shopPages({data:{textPages:first.map(x=>x.content)}});assert.equal(store.findReceipt('discord:200000000000000201'),null);assert.deepEqual(first.map(x=>x.content),stored);assert.ok(first.every(x=>x.allowedMentions?.parse?.length===0));
  await engine.close();store=new SQLiteStore(f.file);engine=await createEngine({store,config:selected,clock:f.clock});bindPresentationLink(engine,'http://127.0.0.1:18084');
  const replay=await dm(engine);shopPages({data:{textPages:replay.map(x=>x.content)}});assert.equal(store.findReceipt('discord:200000000000000201'),null);
  const slashSend=async(target,id)=>{const sent=[],adapter=startDiscord(target,{token:'',access,clock:f.clock.wallNow}),interaction={id,user:{id:'100',bot:false},guildId:null,channel:{type:ChannelType.DM},commandName:'shop',options:{data:[]},deferred:false,replied:false,isChatInputCommand:()=>true,async deferReply(){this.deferred=true;},async editReply(value){sent.push(value);},async followUp(value){sent.push(value);}};try{await adapter.handleInteraction(interaction);}finally{await adapter.close();}return sent;};
  const slashFirst=await slashSend(engine,'100000000000000201'),slashStored=shopPages({data:{textPages:slashFirst.map(x=>x.content)}});assert.equal(store.findReceipt('discord:100000000000000201'),null);assert.deepEqual(slashFirst.map(x=>x.content),slashStored);assert.ok(slashFirst.every(x=>x.allowedMentions?.parse?.length===0));
  await engine.close();store=new SQLiteStore(f.file);engine=await createEngine({store,config:selected,clock:f.clock});bindPresentationLink(engine,'http://127.0.0.1:18084');
  const slashReplay=await slashSend(engine,'100000000000000201');shopPages({data:{textPages:slashReplay.map(x=>x.content)}});assert.equal(store.findReceipt('discord:100000000000000201'),null);
 }finally{await engine.close();}
});

test('SQLite restart inventory identifies duplicate-name rescued owners by public hero ID through DM delivery replay',async()=>{
 const f=await game();let engine=f.engine,store=f.store;const join=async(id,actor,name)=>engine.dispatch({kind:'discord',actorId:actor,commandId:'discord:'+id,receivedWallMs:1000000},{type:'join',displayName:name});
 await join('carrier','100','Несущий');await join('owner-a','101','Одинаково');await join('owner-b','102','Одинаково');
 await engine.close();store=new SQLiteStore(f.file);const checkpoint=store.load().checkpoint,w=checkpoint.world,carrier=w.players[0],owners=w.players.slice(1),custody=[];
 for(let n=0;n<2;n++){const item={id:'cargo_'+n,ownerId:owners[n].id,catalogId:'pistol',condition:73,starter:false,location:{kind:'rescued',carrierId:carrier.id,battleId:w.waveId}};w.items.push(item);custody.push({id:'synthetic_custody_'+n,itemId:item.id,ownerId:item.ownerId,from:null,to:item.location,actorId:item.ownerId,cause:'synthetic-grant',gameMs:w.gameMs,wallMs:w.lastObservedWallMs});}
 commitWorld(store,w,{expectedRevision:checkpoint.revision,custodyInserts:custody});store.save('stage');store.close();
 const delivered=async target=>{const replies=[],adapter=startDiscord(target,{token:'',access,clock:f.clock.wallNow}),m=message('!инвентарь','200000000000000301');m.m.author.id='100';m.m.reply=async value=>replies.push(value);try{await adapter.handleMessage(m.m);}finally{await adapter.close();}return replies;};
 store=new SQLiteStore(f.file);engine=await createEngine({store,config,clock:f.clock});bindPresentationLink(engine,'http://127.0.0.1:18084');
 // 8.3a (T5): inventory keeps no receipt; a repeat after restart runs again and delivers the same pages.
 try{const first=await delivered(engine),pages=first.map(x=>x.content);assert.equal(store.findReceipt('discord:200000000000000301'),null);for(const owner of owners){assert.ok(pages.some(page=>page.includes('владелец ID `'+owner.id+'` · Одинаково')),owner.id);assert.ok(first.some(page=>page.content.includes('владелец ID `'+owner.id+'` · Одинаково')),owner.id);}assert.equal(engine.adminSnapshot().admin.storageReady,true);
  await engine.close();store=new SQLiteStore(f.file);engine=await createEngine({store,config,clock:f.clock});bindPresentationLink(engine,'http://127.0.0.1:18084');const replay=await delivered(engine);for(const owner of owners)assert.ok(replay.some(page=>page.content.includes('владелец ID `'+owner.id+'` · Одинаково')),owner.id);assert.equal(store.findReceipt('discord:200000000000000301'),null);assert.equal(engine.adminSnapshot().admin.storageReady,true);
 }finally{await engine.close();}
});
