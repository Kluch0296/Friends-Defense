import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync,writeFileSync} from 'node:fs';import {join} from 'node:path';import {ChannelType,ApplicationCommandOptionType} from 'discord.js';import {moduleAt,fixture} from '../helpers.mjs';
const api=await moduleAt('tests/discord-exports.ts');const {startDiscord,loadDiscordAccess,createEngine,bindPresentationLink}=api;
const {SQLiteStore}=await moduleAt('src/infrastructure/sqlite-store.ts');const {loadGameConfig}=await moduleAt('src/domain/config.ts');const {isPublicSnapshot}=await moduleAt('src/shared/validation.ts');
const config=loadGameConfig(JSON.parse(readFileSync('config/game.json','utf8')));
function access(ids=['100','101','102']){const file=join(fixture(),'synthetic-access.json');writeFileSync(file,JSON.stringify({allowedUserIds:ids}));return loadDiscordAccess(file);}
function message(content='!старт',extra={}){const replies=[];const m={guildId:null,channel:{type:ChannelType.DM},author:{id:'100',bot:false,username:'nickname'},id:'200',system:false,webhookId:null,content,...extra,reply:async options=>{replies.push(options);return {};}};return {m,replies};}
function interaction(commandName='start',values={},extra={}){const replies=[];const i={guildId:null,channel:{type:ChannelType.DM},user:{id:'100',bot:false},id:'300',commandName,options:{data:Object.entries(values).map(([name,value])=>({name,type:ApplicationCommandOptionType.String,value}))},isChatInputCommand:()=>true,deferred:false,replied:false,...extra,
 deferReply:async()=>{i.deferred=true;return {};},reply:async options=>{i.replied=true;replies.push(options);return {};},editReply:async options=>{replies.push(options);return {};},followUp:async options=>{replies.push(options);return {};}};return {i,replies};}
async function game(options={}){const file=join(fixture(),'world.sqlite');let wall=1000000;const clock={wallNow:()=>wall,monotonicNow:()=>0},store=new SQLiteStore(file),engine=await createEngine({store,config,clock,...options});bindPresentationLink(engine,'http://127.0.0.1:18084');return {file,clock,store,engine,time:value=>wall=value};}
const names=f=>f.engine.publicSnapshot().players.map(p=>p.name);
const author=(id,fields)=>({id,bot:false,...fields});

test('DM join names the hero after the Discord global name, falling back to username',async()=>{const f=await game(),adapter=startDiscord(f.engine,{token:'',access:access(),clock:f.clock.wallNow});try{
 await adapter.handleMessage(message('!старт',{id:'201',author:author('100',{username:'nick',globalName:'Ира 😀'})}).m);
 await adapter.handleMessage(message('!старт',{id:'202',author:author('101',{username:'boris',globalName:null})}).m);
 assert.deepEqual(names(f),['Ира 😀','boris']);
}finally{await adapter.close();await f.engine.close();}});

test('slash start names the hero the same way',async()=>{const f=await game(),adapter=startDiscord(f.engine,{token:'',access:access(),clock:f.clock.wallNow});try{
 await adapter.handleInteraction(interaction('start',{},{id:'310',user:author('100',{globalName:'Слэш',username:'s'})}).i);
 assert.deepEqual(names(f),['Слэш']);
}finally{await adapter.close();await f.engine.close();}});

test('unusable Discord names fall back to Защитник N and long names are bounded',async()=>{const f=await game(),adapter=startDiscord(f.engine,{token:'',access:access(),clock:f.clock.wallNow});try{
 await adapter.handleMessage(message('!старт',{id:'221',author:author('100',{globalName:'\u0007 \u0001'})}).m);
 const longName='А'.repeat(63)+'😀'+'Б'.repeat(6);
 await adapter.handleMessage(message('!старт',{id:'222',author:author('101',{username:'  '+longName+'  ',globalName:longName})}).m);
 const [first,second]=names(f);assert.match(first,/^Защитник \d+$/);
 assert.equal(second,'А'.repeat(63)+'😀');assert.equal([...second].length,64);
 assert.equal(isPublicSnapshot(f.engine.publicSnapshot()),true);
}finally{await adapter.close();await f.engine.close();}});

test('rename keeps identity and progress; later !старт refreshes the name',async()=>{const f=await game(),adapter=startDiscord(f.engine,{token:'',access:access(),clock:f.clock.wallNow});try{
 await adapter.handleMessage(message('!старт',{id:'401',author:author('100',{username:'nick',globalName:'Старое'})}).m);
 const before=f.store.load().checkpoint.world,p0=before.players[0],starter=before.starterGrants[0].itemId;
 const kept={id:p0.id,level:p0.level,xp:p0.xp,resources:structuredClone(p0.resources)};
 f.time(f.clock.wallNow()+300);
 await adapter.handleMessage(message('!старт',{id:'402',author:author('100',{username:'nick',globalName:'Новое'})}).m);
 const world=f.store.load().checkpoint.world,p=world.players[0];
 assert.equal(world.players.length,1);assert.equal(p.id,kept.id);assert.equal(world.starterGrants[0].itemId,starter);
 assert.equal(p.level,kept.level);assert.equal(p.xp,kept.xp);assert.deepEqual(p.resources,kept.resources);assert.equal(p.name,'Новое');
 assert.deepEqual(names(f),['Новое']);
}finally{await adapter.close();await f.engine.close();}});

test('redelivery of the original join after a rename replays the receipt, not IDEMPOTENCY_CONFLICT',async()=>{const f=await game(),adapter=startDiscord(f.engine,{token:'',access:access(),clock:f.clock.wallNow});try{
 const first=message('!старт',{id:'300',author:author('100',{username:'nick',globalName:'Первый'})});await adapter.handleMessage(first.m);
 assert.ok(first.replies.length>0);
 const redelivered=message('!старт',{id:'300',author:author('100',{username:'nick',globalName:'Второй'})});await adapter.handleMessage(redelivered.m);
 assert.deepEqual(redelivered.replies.map(r=>r.content),first.replies.map(r=>r.content));
 assert.equal(redelivered.replies.map(r=>r.content).join('\n').includes('Этот идентификатор уже использован'),false);
 assert.deepEqual(names(f),['Первый']);
 const sFirst=interaction('start',{},{id:'310',user:author('100',{globalName:'Первый',username:'s'})});await adapter.handleInteraction(sFirst.i);
 const sRedelivered=interaction('start',{},{id:'310',user:author('100',{globalName:'Второй',username:'s'})});await adapter.handleInteraction(sRedelivered.i);
 assert.ok(sFirst.replies.length>0);
 assert.deepEqual(sRedelivered.replies.map(r=>r.content),sFirst.replies.map(r=>r.content));
 assert.equal(sRedelivered.replies.map(r=>r.content).join('\n').includes('Этот идентификатор уже использован'),false);
 assert.deepEqual(names(f),['Первый']);
}finally{await adapter.close();await f.engine.close();}});

test('simulator join keeps displayName in its fingerprint',async()=>{const f=await game({testMode:true});try{
 const context={kind:'simulator',actorId:'sim:hero-name',commandId:'sim:hero-name-join',receivedWallMs:f.clock.wallNow()};
 const first=await f.engine.dispatch(context,{type:'join',displayName:'A'});assert.equal(first.ok,true);
 const second=await f.engine.dispatch(context,{type:'join',displayName:'B'});assert.equal(second.code,'IDEMPOTENCY_CONFLICT');
 assert.deepEqual(names(f),['A']);
}finally{await f.engine.close();}});

test('hero names drop invisible and bidi characters and fall back to the username',async()=>{const f=await game(),adapter=startDiscord(f.engine,{token:'',access:access(['100','101','102','103']),clock:f.clock.wallNow});try{
 await adapter.handleMessage(message('!старт',{id:'501',author:author('100',{username:'boris',globalName:'\u0007'})}).m);
 await adapter.handleMessage(message('!старт',{id:'502',author:author('101',{username:'x',globalName:'\u202Eзло\u2066\u200B'})}).m);
 await adapter.handleMessage(message('!старт',{id:'503',author:author('102',{username:'\u2028',globalName:'\u200B\u0301\u0301'})}).m);
 await adapter.handleMessage(message('!старт',{id:'504',author:author('103',{globalName:'Ира\u2028Б\u0085'})}).m);
 const [a,b,c,d]=names(f);assert.equal(a,'boris');assert.equal(b,'зло');assert.match(c,/^Защитник \d+$/);assert.equal(d,'ИраБ');
}finally{await adapter.close();await f.engine.close();}});
