import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {Client,ClientApplication,ChannelType,Events,HTTPError} from 'discord.js';
import {moduleAt,fixture,waitFor} from '../helpers.mjs';
const {startDiscord,createEngine,loadDiscordAccess,bindPresentationLink,discordSlashCatalog,discordClientOptions}=await moduleAt('tests/discord-exports.ts');
const {SQLiteStore}=await moduleAt('src/infrastructure/sqlite-store.ts'),{loadGameConfig}=await moduleAt('src/domain/config.ts');
const config=loadGameConfig(JSON.parse(readFileSync('config/game.json','utf8'))),pause=()=>new Promise(r=>setImmediate(r));
const APP='100000000000000000';
const result={ok:true,code:'STATUS',message:'Сохранённый ответ',commandId:'discord:200',snapshotSessionEpoch:'epoch',snapshotSeq:1};
function access(ids=['100']){const file=join(fixture(),'synthetic-access.json');writeFileSync(file,JSON.stringify({allowedUserIds:ids}));return loadDiscordAccess(file);}
async function game(){const file=join(fixture(),'world.sqlite'),clock={wallNow:()=>1000000,monotonicNow:()=>0},store=new SQLiteStore(file),engine=await createEngine({store,config,clock});bindPresentationLink(engine,'http://127.0.0.1:18084');return {file,clock,store,engine};}
function response(body,headers={}){return new Response(JSON.stringify(body),{status:200,headers:{'Content-Type':'application/json',...headers}});}
function http503(){return new HTTPError(503,'Service Unavailable','POST','https://discord.invalid/synthetic',{});}
function sdkClient(fetch){const c=new Client({intents:[]});c.rest.setToken('synthetic-only');c.rest.options.offset=0;c.rest.options.makeRequest=fetch;c.application=new ClientApplication(c,{id:APP,name:'synthetic',flags:0});c.login=async()=>{};return c;}
class LoginFake extends EventEmitter {application={commands:{create:async command=>command,fetch:async()=>new Map()}};logins=0;errors;constructor(errors){super();this.errors=[...errors];}async login(){this.logins++;if(this.errors.length)throw this.errors.shift();queueMicrotask(()=>this.emit(Events.ClientReady));}destroy(){this.destroyed=true;}}
function echoed(command,overrides={}){return {id:'2'+String(discordSlashCatalog().findIndex(c=>c.name===command.name)+1).padStart(17,'0'),application_id:APP,version:'100000000000000000',type:command.type,name:command.name,description:command.description,options:(command.options??[]).map(o=>({name:o.name,description:o.description,type:o.type,required:o.required,...(o.choices?{choices:o.choices}:{}),...(o.maxLength?{max_length:o.maxLength}:{})})),contexts:command.contexts,integration_types:[0],default_member_permissions:null,nsfw:false,...overrides};}
const unrelated={id:'900000000000000001',application_id:APP,version:'100000000000000000',type:1,name:'other',description:'Синтетическая посторонняя команда',options:[],contexts:[0],default_member_permissions:null,nsfw:false};

test('transient 503 login rejections retry on configured delays and reach ready with no per-attempt listeners',async()=>{
 const f=await game(),client=new LoginFake([http503(),http503()]);
 const adapter=startDiscord(f.engine,{token:'synthetic.components.token',access:access(),clientFactory:()=>client,clock:f.clock.wallNow,loginRetryDelaysMs:[10,10]});const baseline=client.eventNames();
 try{await waitFor(()=>f.engine.adminSnapshot().admin.discordStatus==='ready',3000);assert.equal(client.logins,3);assert.deepEqual(client.eventNames(),baseline);}
 finally{await adapter.close();await f.engine.close();}
});

test('non-transient login rejection stays terminal: one attempt, disconnected, and registration failed',async()=>{
 const f=await game(),client=new LoginFake([new Error('synthetic')]);
 const adapter=startDiscord(f.engine,{token:'synthetic.components.token',access:access(),clientFactory:()=>client,clock:f.clock.wallNow,registerSlash:true,loginRetryDelaysMs:[10,10]});
 try{await new Promise(r=>setTimeout(r,100));assert.equal(client.logins,1);assert.equal(f.engine.adminSnapshot().admin.discordStatus,'disconnected');assert.equal(adapter.slashRegistrationStatus(),'failed');}
 finally{await adapter.close();await f.engine.close();}
});

test('close during a transient login retry wait cancels the pending retry so no later login starts',async()=>{
 const f=await game(),client=new LoginFake([http503()]);
 const adapter=startDiscord(f.engine,{token:'synthetic.components.token',access:access(),clientFactory:()=>client,clock:f.clock.wallNow,loginRetryDelaysMs:[200]});
 try{await pause();assert.equal(client.logins,1);let finished=false;const closing=adapter.close().then(()=>{finished=true;});await new Promise(r=>setTimeout(r,400));assert.equal(client.logins,1);await closing;assert.equal(finished,true);}
 finally{await adapter.close();await f.engine.close();}
});

test('actual SDK registration of identical echoed catalog commands performs zero writes, keeps unrelated commands and reports ready',async()=>{
 const catalog=discordSlashCatalog(),writes=[];let gets=0,registered=-1;
 const client=sdkClient(async(url,init)=>{const method=init.method??'GET';if(method==='GET'){gets++;return response([...catalog.map(c=>echoed(c)),unrelated]);}writes.push({method,url,name:JSON.parse(init.body).name});return response({});});
 const f=await game(),adapter=startDiscord(f.engine,{token:'synthetic.components.token',access:access(),clientFactory:()=>client,clock:f.clock.wallNow,registerSlash:true,replyTimeoutMs:1000,onRegistrationWrites:c=>registered=c});
 try{client.emit(Events.ClientReady);await waitFor(()=>adapter.slashRegistrationStatus()==='ready');assert.equal(gets,1);assert.deepEqual(writes,[]);assert.equal(registered,0);}
 finally{await adapter.close();await f.engine.close();}
});

test('actual SDK registration with a changed description and a missing command posts exactly those two, both globally, and leaves unrelated commands untouched',async()=>{
 const catalog=discordSlashCatalog(),writes=[];let registered=-1;
 const client=sdkClient(async(url,init)=>{const method=init.method??'GET';if(method==='GET')return response([...catalog.filter(c=>c.name!=='help').map(c=>c.name==='move'?echoed(c,{description:'Старое описание'}):echoed(c)),unrelated]);writes.push({method,url,name:JSON.parse(init.body).name});return response({id:'200000000000000001',application_id:APP,version:'100000000000000000',...JSON.parse(init.body)});});
 const f=await game(),adapter=startDiscord(f.engine,{token:'synthetic.components.token',access:access(),clientFactory:()=>client,clock:f.clock.wallNow,registerSlash:true,replyTimeoutMs:1000,onRegistrationWrites:c=>registered=c});
 try{client.emit(Events.ClientReady);await waitFor(()=>adapter.slashRegistrationStatus()==='ready');assert.equal(writes.length,2);assert.equal(registered,2);assert.deepEqual(writes.map(w=>w.name).sort(),['help','move']);for(const w of writes){assert.equal(w.method,'POST');assert.ok(new URL(w.url).pathname.endsWith('/applications/'+APP+'/commands'));assert.equal(w.url.includes('/guilds/'),false);}assert.equal(writes.some(w=>w.name==='other'),false);}
 finally{await adapter.close();await f.engine.close();}
});

test('actual SDK registration GET failure yields failed registration and no command writes',async()=>{
 const writes=[];
 const client=sdkClient(async(url,init)=>{const method=init.method??'GET';if(method!=='GET'){writes.push(method);return response({});}return new Response(JSON.stringify({message:'synthetic failure'}),{status:500,headers:{'Content-Type':'application/json'}});});
 const f=await game(),adapter=startDiscord(f.engine,{token:'synthetic.components.token',access:access(),clientFactory:()=>client,clock:f.clock.wallNow,registerSlash:true,replyTimeoutMs:1000});
 try{client.emit(Events.ClientReady);await waitFor(()=>adapter.slashRegistrationStatus()==='failed');assert.deepEqual(writes,[]);}
 finally{await adapter.close();await f.engine.close();}
});

test('whitelist load reports explicit state and count, and every non-loaded state refuses everyone',()=>{
 const dir=fixture();const cases=[['valid.json',JSON.stringify({allowedUserIds:['100000000000000001','100000000000000002']}),'loaded',2],['empty.json','{"allowedUserIds":[]}','empty',0],['invalid.json','not json','invalid',0]];
 for(const [name,text,state,count] of cases){const file=join(dir,name);writeFileSync(file,text);const loaded=loadDiscordAccess(file);assert.equal(loaded.state,state);assert.equal(loaded.count,count);if(state!=='loaded')assert.equal(loaded.allows('123456789012345678'),false);else assert.equal(loaded.allows('100000000000000001'),true);}
 const missing=loadDiscordAccess(join(dir,'missing.json'));assert.equal(missing.state,'missing');assert.equal(missing.count,0);assert.equal(missing.allows('123456789012345678'),false);
});

test('DM reply options carry failIfNotExists false alongside the existing mention-safe options',async()=>{
 const replies=[];const m={guildId:null,channel:{type:ChannelType.DM},author:{id:'100',bot:false},id:'200',webhookId:null,system:false,content:'!статус',reply:async o=>{replies.push(o);return {};}};
 const adapter=startDiscord({publicSnapshot:()=>({map:{width:36,height:26}}),dispatch:async()=>result},{token:'',access:access()});
 try{await adapter.handleMessage(m);assert.equal(replies.length,1);assert.deepEqual(replies[0],{content:result.message,allowedMentions:{parse:[],repliedUser:false},failIfNotExists:false});}
 finally{await adapter.close();}
});

test('retry resets discord.js ws.destroyed so close still destroys the real gateway client after failed logins',async()=>{
 const f=await game();let client=null,gatewayCalls=0,destroyedBeforeThird=null;
 const adapter=startDiscord(f.engine,{token:'synthetic.components.token',access:access(),clock:f.clock.wallNow,loginRetryDelaysMs:[10,10],clientFactory:()=>{client=new Client(discordClientOptions());client.rest.options.makeRequest=async(url,init)=>{assert.ok(url.endsWith('/gateway/bot'));gatewayCalls++;if(gatewayCalls<=2)return new Response(JSON.stringify({message:'synthetic'}),{status:503,headers:{'Content-Type':'application/json'}});destroyedBeforeThird=client.ws.destroyed;return new Promise((_,reject)=>init.signal.addEventListener('abort',()=>reject(new DOMException('Aborted','AbortError')),{once:true}));};return client;}});
 try{await waitFor(()=>gatewayCalls===3,5000);await pause();assert.equal(gatewayCalls,3);assert.equal(destroyedBeforeThird,false);const started=Date.now();await adapter.close();assert.ok(Date.now()-started<5000);assert.equal(client.ws.destroyed,true);}
 finally{await adapter.close();await f.engine.close();}
});
