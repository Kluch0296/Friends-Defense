// Ticket 9.9: the whole RPG cycle on the real engine over SQLite with the unchanged config/game.json.
// Аня plays through the Discord adapter (direct messages to a fake client), Боря through the simulator and stays manually passive.
// Victories and the defeat go through admin-run, the same settleRunOutcome/awardWaveVictory path as natural outcomes (the compiled server
// plays them naturally in tests/acceptance/rpg-cycle-production.test.mjs). The engine is closed and reopened in the middle of every step,
// and at every checkpoint the snapshot, Аня's Discord replies and her hero window must agree.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {ChannelType} from 'discord.js';
import {build} from 'esbuild';
import {moduleAt,fixture} from '../helpers.mjs';
import {snapshotView,discordView,heroWindowView} from '../rpg-cycle-views.mjs';
const {SQLiteStore}=await moduleAt('src/infrastructure/sqlite-store.ts');
const {createEngine,gameplayDomains}=await moduleAt('tests/foundation-exports.ts');
const {startDiscord,loadDiscordAccess}=await moduleAt('tests/discord-exports.ts');
const {loadGameConfig}=await moduleAt('src/domain/config.ts');
const {parseRussianCommand}=await moduleAt('src/adapters/command-parser.ts');
const config=loadGameConfig(JSON.parse(readFileSync('config/game.json','utf8')));
const source=(await build({entryPoints:['web/main.ts'],bundle:true,platform:'browser',format:'iife',write:false})).outputFiles[0].text;
const html=readFileSync('public/index.html','utf8'),manifest=JSON.parse(readFileSync('public/art/asset-manifest.json','utf8'));

const P=config.progression,STEP=P.nextLevelXpFactor,RESPEC=config.talents.respecCoinsPerWave;
const waveXp=n=>P.waveXpBase+P.waveXpFactor*n;
// Total XP to reach level L is STEP·L·(L−1)/2 (progression.ts grantXp); the level of a total and the XP left over at that level.
const levelOf=total=>{let L=1;while(L<20&&total>=STEP*L*(L+1)/2)L++;return L;};
const leftover=total=>total-STEP*levelOf(total)*(levelOf(total)-1)/2;

// The durable run and legacy of a hero, as saved: what a restart must keep byte-equal and never doubles.
const progression=p=>({id:p.id,level:p.level,xp:p.xp,maxHp:p.maxHp,skills:p.skills,unlocks:[...p.unlocks].sort(),achievements:[...p.achievements].sort(),feats:p.feats??null,title:p.title??null,talents:p.talents??null,victories:p.victories??null,coins:p.resources.coins});

async function cycle(){
 const dir=fixture(),file=join(dir,'world.sqlite'),accessFile=join(dir,'synthetic-access.json');
 writeFileSync(accessFile,JSON.stringify({allowedUserIds:['100']}));const access=loadDiscordAccess(accessFile);
 let wall=1000000,mono=0,messageId=1000,commandId=0;const clock={wallNow:()=>wall,monotonicNow:()=>mono};
 const run=Date.now().toString(36)+Math.random().toString(36).slice(2);
 let store=new SQLiteStore(file),engine=await createEngine({store,config,clock,testMode:true,domains:gameplayDomains()});
 let adapter=startDiscord(engine,{token:'',access,clock:clock.wallNow});
 const restarts=[];
 const world=()=>store.load().checkpoint.world;
 const snapshot=()=>engine.publicSnapshot();
 // Аня: one Discord DM; the reply pages are exactly what the bot sends. A given id replays the same message (Discord redelivery).
 const dm=async(content,id=String(++messageId))=>{wall+=300;const replies=[];const m={guildId:null,channel:{type:ChannelType.DM},author:{id:'100',bot:false,username:'Аня'},id,system:false,webhookId:null,content,reply:async options=>{replies.push(options.content);return {};}};await adapter.handleMessage(m);return {id,pages:replies};};
 // Боря: the trusted simulator.
 const sim=(text,id='b'+(++commandId))=>{wall+=300;return engine.dispatch({kind:'simulator',actorId:'sim:rpg-cycle-borya',commandId:'sim:'+run+':'+id,receivedWallMs:wall},parseRussianCommand(text,snapshot().map.width,snapshot().map.height));};
 const admin=async operation=>{const s=snapshot();wall+=300;const r=await engine.dispatch({kind:'admin',actorId:'admin',commandId:'admin:'+run+':'+(++commandId),receivedWallMs:wall,expected:{mapId:s.map.id,phaseId:s.run.phaseId}},operation);assert.equal(r.ok,true,JSON.stringify(r));return r;};
 // Restart in the middle of a step: close the adapter and the engine, reopen both on the same file, and require every hero's
 // progression to come back byte-equal.
 const restart=async label=>{
  const before=world().players.map(progression),phase=world().phase;
  await adapter.close();await engine.close();
  store=new SQLiteStore(file);engine=await createEngine({store,config,clock,testMode:true,domains:gameplayDomains()});adapter=startDiscord(engine,{token:'',access,clock:clock.wallNow});
  const after=world().players.map(progression);
  assert.deepEqual(after,before,label+': a restart keeps every hero’s level, XP, ranks, talents, respecs, achievements, feats, title and coins');
  restarts.push({label,phase});
 };
 // The three views of Аня must agree; returns the agreed view.
 const agree=async(label,ida)=>{
  const s=snapshot(),fromSnapshot=snapshotView(s,ida);
  const fromDiscord=discordView((await dm('!таланты')).pages,(await dm('!летопись')).pages);
  const fromWindow=await heroWindowView({source,html,manifest,snapshot:s,playerId:ida});
  const {achievements,...discord}=fromDiscord;
  assert.deepEqual(discord,fromSnapshot,label+': the Discord replies show what the snapshot holds');
  assert.equal(achievements,s.players.find(p=>p.id===ida).achievements.length,label+': the Discord chronicle counts the hero’s achievements');
  assert.deepEqual(fromWindow,fromSnapshot,label+': the hero window shows what the snapshot holds');
  return fromSnapshot;
 };
 const close=async()=>{await adapter.close();await engine.close();};
 return {dm,sim,admin,restart,agree,world,snapshot,close,restarts,time:()=>wall};
}

test('9.9 RPG cycle on the engine: victories, levels, talents, active and passive achievements, defeat and a new run, with a restart in every step',{timeout:120000},async()=>{
 const c=await cycle();
 try{
  // Step 0: Аня joins through Discord, Боря through the simulator and goes manually passive.
  assert.match((await c.dm('!старт')).pages.join('\n'),/лагер/u);
  assert.equal((await c.sim('!старт')).ok,true);
  const ids=()=>{const w=c.world();return {anya:w.players.find(p=>p.name==='Аня').id,borya:w.players.find(p=>p.name!=='Аня').id};};
  const {anya,borya}=ids();
  await c.admin({type:'admin-player-activity',playerId:borya,mode:'manual-passive'});
  const hero=id=>c.world().players.find(p=>p.id===id);
  // One chronicle row of a view by group name: 'name|tier' or 'name|tier|progress/target'.
  const row=(v,name)=>v.chronicle.find(x=>x.startsWith(name+'|'));
  const start=await c.agree('joined',anya);
  assert.deepEqual([start.free,start.earned,start.respecCost,start.taken,start.title],[0,0,0,[],null]);
  assert.ok(start.chronicle.every(x=>x.split('|')[1]==='0'),'nothing is earned yet: '+start.chronicle);

  // Step 1: five victories. R1 restarts with the Hero Defense open, before the first victory is written.
  let anyaXp=0,boryaXp=0;
  for(let wave=1;wave<=5;wave++){
   await c.admin({type:'admin-phase',action:'hero'});
   if(wave===1)await c.restart('R1 open Hero Defense before the victory');
   await c.admin({type:'admin-run',action:'win'});
   anyaXp+=waveXp(wave);boryaXp+=Math.floor(waveXp(wave)/4);
   const a=hero(anya),b=hero(borya);
   assert.deepEqual([a.level,a.xp],[levelOf(anyaXp),leftover(anyaXp)],'wave '+wave+': the active hero gets the whole wave XP once');
   assert.deepEqual([b.level,b.xp],[levelOf(boryaXp),leftover(boryaXp)],'wave '+wave+': the passive hero gets a quarter');
   if(wave===1)await c.agree('after the first victory',anya);
  }
  // Step 2 (levels) and achievements of the active and the passive hero.
  assert.equal(hero(anya).level,3);assert.equal(hero(borya).level,1);
  assert.deepEqual([...hero(anya).achievements].sort(),['first-wave','five-waves']);
  assert.deepEqual(hero(borya).achievements,[],'a passive hero earns no squad achievement');
  assert.equal(hero(anya).feats.victories,5);assert.equal(hero(borya).feats?.victories??0,0,'a passive victory is not a veteran victory');
  assert.deepEqual(hero(borya).victories&&hero(borya).victories.count,5,'the passive hero still counts its run victories');
  assert.equal((await c.dm('!титул Выживший')).pages.length>0,true);
  assert.equal(hero(anya).title,'five-waves');
  await c.restart('R2 level gained, no talent yet');
  let view=await c.agree('level 3 in Preparation of wave 6',anya);
  assert.deepEqual([view.free,view.earned,view.respecCost,view.taken,view.title],[2,2,0,[],'Выживший']);
  assert.deepEqual(['Первая волна','Пять волн за забег','Ветеран','Долгий забег'].map(name=>row(view,name)),['Первая волна|full','Пять волн за забег|full','Ветеран|0|5/10','Долгий забег|0|6/10']);

  // Step 3: talents. Take, restart, free respec, take another, paid respec, restart, Discord redelivers the paid respec.
  assert.match((await c.dm('!взять Разведчик')).pages.join('\n'),/взят/u);
  await c.restart('R3 between the take and the respec');
  view=await c.agree('one talent taken',anya);assert.deepEqual([view.free,view.taken],[1,['Разведчик']]);
  assert.match((await c.dm('!пересобрать')).pages.join('\n'),/бесплатн|◆/u);
  assert.deepEqual(hero(anya).talents,{taken:[],respecs:1});
  assert.match((await c.dm('!взять Плечом к плечу')).pages.join('\n'),/взят/u);
  view=await c.agree('second talent after a free respec',anya);
  assert.deepEqual([view.free,view.taken,view.respecCost],[1,['Плечом к плечу'],RESPEC*6]);
  const coins=hero(anya).resources.coins,paid=await c.dm('!пересобрать');
  assert.equal(hero(anya).resources.coins,coins-RESPEC*6,'the second respec of the run costs respecCoinsPerWave × the wave');
  await c.restart('R4 after the paid respec');
  const again=await c.dm('!пересобрать',paid.id);
  assert.deepEqual(again.pages,paid.pages,'a redelivered DM replays the stored reply');
  assert.equal(hero(anya).resources.coins,coins-RESPEC*6,'the replay charges nothing');
  assert.deepEqual(hero(anya).talents,{taken:[],respecs:2});
  assert.match((await c.dm('!взять Разведчик')).pages.join('\n'),/взят/u);
  view=await c.agree('talent taken again after the paid respec',anya);
  assert.deepEqual([view.free,view.taken,view.respecCost],[1,['Разведчик'],RESPEC*6]);

  // Step 4: defeat. R5 restarts with the Hero Defense open; the defeat resets the run and keeps the legacy.
  const legacy=p=>({skills:p.skills,unlocks:[...p.unlocks].sort(),achievements:[...p.achievements].sort(),feats:p.feats??null,title:p.title??null});
  const kept={anya:legacy(hero(anya)),borya:legacy(hero(borya))};const oldRun=c.world().runId;
  await c.admin({type:'admin-phase',action:'hero'});
  await c.restart('R5 open Hero Defense before the defeat');
  await c.admin({type:'admin-run',action:'lose'});
  for(const [name,id] of [['anya',anya],['borya',borya]]){
   const p=hero(id);
   assert.notEqual(c.world().runId,oldRun);
   assert.deepEqual([p.level,p.xp,p.talents?.taken??[],p.talents?.respecs??0,p.resources.coins],[1,0,[],0,config.starter.coins],name+': the defeat resets level, XP, talents and respecs');
   assert.deepEqual(legacy(p),kept[name],name+': ranks, achievements, feats and title survive the defeat');
  }
  assert.equal(hero(anya).maxHp,config.starter.hp+P.hpPerEndurance*hero(anya).skills.endurance,'run HP from levels is gone');
  await c.restart('R5b right after the defeat');
  view=await c.agree('new run, wave 1 Preparation',anya);
  assert.deepEqual([view.free,view.earned,view.taken,view.respecCost],[0,0,[],0]);
  assert.deepEqual(['Первая волна','Пять волн за забег','Ветеран','Долгий забег'].map(name=>row(view,name)),['Первая волна|full','Пять волн за забег|full','Ветеран|0|5/10','Долгий забег|0|6/10'],'the chronicle and its counters survive the defeat');

  // Step 5: the new run keeps the legacy; its first victory does not grant first-wave again and the veteran count goes on.
  await c.admin({type:'admin-phase',action:'hero'});await c.admin({type:'admin-run',action:'win'});
  await c.restart('R6 after the first victory of the new run');
  const a=hero(anya);
  assert.deepEqual([a.level,a.xp],[levelOf(waveXp(1)),leftover(waveXp(1))]);
  assert.equal(a.feats.victories,6);assert.equal(a.victories.count,1,'the run victory count starts over');
  assert.equal(a.achievements.filter(x=>x==='first-wave').length,1);
  assert.equal(c.world().events.filter(e=>e.kind==='achievement'&&e.sourceId===anya&&e.text==='first-wave').length<=1,true,'one achievement event, never a second');
  view=await c.agree('after the first victory of the new run',anya);
  assert.deepEqual([row(view,'Ветеран'),row(view,'Долгий забег')],['Ветеран|0|6/10','Долгий забег|0|6/10'],'the veteran count goes on; the best wave stays the old run’s');
  assert.deepEqual(c.restarts.map(r=>r.label.split(' ')[0]),['R1','R2','R3','R4','R5','R5b','R6']);
 }finally{await c.close();}
});
