import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {ChannelType} from 'discord.js';
import {moduleAt,fixture,commitWorld} from '../helpers.mjs';
const api=await moduleAt('tests/discord-exports.ts');
const {startDiscord,loadDiscordAccess,createEngine}=api;
const {gameplayDomains}=await moduleAt('tests/foundation-exports.ts');
const {SQLiteStore}=await moduleAt('src/infrastructure/sqlite-store.ts');
const {loadGameConfig}=await moduleAt('src/domain/config.ts');
const {parseRussianCommand}=await moduleAt('src/adapters/command-parser.ts');
const config=loadGameConfig(JSON.parse(readFileSync('config/game.json','utf8')));
const SPEECH_MAX_CHARS=80;
function access(ids=['100']){const file=join(fixture(),'synthetic-access.json');writeFileSync(file,JSON.stringify({allowedUserIds:ids}));return loadDiscordAccess(file);}
function message(content,extra={}){const replies=[];const m={guildId:null,channel:{type:ChannelType.DM},author:{id:'100',bot:false,username:'nickname'},id:'200',system:false,webhookId:null,content,...extra,reply:async options=>{replies.push(options);return {};}};return {m,replies};}

test('a private non-command line is trimmed and offered to speak once; commands, groups, strangers and over-long lines never reach it',async()=>{
 const spoken=[];const engine={publicSnapshot:()=>({map:{width:36,height:26}}),dispatch:async()=>null,speak:(id,text)=>{spoken.push([id,text]);return true;}};
 const adapter=startDiscord(engine,{token:'',access:access()});
 try{
  await adapter.handleMessage(message('  Держим   ворота\n\tсрочно ').m);
  assert.deepEqual(spoken,[['100','Держим ворота срочно']]);
  await adapter.handleMessage(message('!помощь').m);
  assert.equal(spoken.length,1,'a ! command is not a bubble');
  await adapter.handleMessage(message('привет',{guildId:'1'}).m);
  assert.equal(spoken.length,1,'a guild message is not a bubble');
  const stranger=message('привет',{author:{id:'999',bot:false,username:'x'}});await adapter.handleMessage(stranger.m);
  assert.equal(spoken.length,1,'a refused user is not a bubble');assert.equal(stranger.replies.length,0);
  const long=message('а'.repeat(SPEECH_MAX_CHARS+1));await adapter.handleMessage(long.m);
  assert.equal(spoken.length,1,'an over-long line is not spoken');
  assert.equal(long.replies.length,1);assert.ok(JSON.stringify(long.replies[0]).includes(String(SPEECH_MAX_CHARS)),'the refusal names the limit');
  const exact=message('б'.repeat(SPEECH_MAX_CHARS));await adapter.handleMessage(exact.m);
  assert.equal(spoken.length,2);assert.equal(spoken[1][1].length,SPEECH_MAX_CHARS);
 }finally{await adapter.close();}
});

test('speak shows a bubble only for a player on the field, and the frame drops it after its lifetime',async()=>{
 const file=join(fixture(),'world.sqlite');let wall=1000000;const clock={wallNow:()=>wall,monotonicNow:()=>0};
 let store=new SQLiteStore(file),engine=await createEngine({store,config,clock,testMode:true,domains:gameplayDomains()});
 await engine.dispatch({kind:'discord',actorId:'100',commandId:'discord:join',receivedWallMs:wall},parseRussianCommand('!старт',36,26));
 await engine.close();
 // The same joined player, first off the field and then on it (set in the saved world, then the engine is reopened).
 const place=(deployed)=>{store=new SQLiteStore(file);const world=structuredClone(store.load().checkpoint.world);const player=world.players.find(p=>p.joined);player.deployed=deployed;player.lifeState='alive';player.position=deployed?{x:player.defenseAnchor.x+.5,y:player.defenseAnchor.y+.5}:null;player.deployedMapId=deployed?world.map.id:null;commitWorld(store,world);return player.id;};
 const playerId=place(false);
 engine=await createEngine({store,config,clock,testMode:true,domains:gameplayDomains()});
 try{assert.equal(engine.speak('100','Привет'),false,'an off-field player is refused');}finally{await engine.close();}
 place(true);
 engine=await createEngine({store,config,clock,testMode:true,domains:gameplayDomains()});
 try{
  assert.equal(engine.speak('100','Держим ворота!'),true);
  wall+=1000;await engine.advance(wall,wall);
  assert.equal(engine.publicSnapshot().players.find(p=>p.id===playerId).speech?.text,'Держим ворота!');
  wall+=7000;await engine.advance(wall,wall);
  assert.equal(engine.publicSnapshot().players.find(p=>p.id===playerId).speech,undefined,'the bubble is gone after its lifetime');
 }finally{await engine.close();}
});
