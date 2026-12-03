// Epic 9 ticket 5 part B: chronicle, titles, commands, reply and snapshot.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {moduleAt} from '../helpers.mjs';
import {frameWorld} from '../frame-world.mjs';
const A=await moduleAt('src/domain/achievements.ts'),{loadGameConfig}=await moduleAt('src/domain/config.ts'),{generateCamp}=await moduleAt('src/domain/map.ts');
const {parseRussianCommand:parse}=await moduleAt('src/adapters/command-parser.ts');
const {planBuiltinPresentation,builtinDecision}=await moduleAt('tests/discord-exports.ts');
const {project}=await moduleAt('src/application/projection.ts'),{isPublicSnapshot}=await moduleAt('src/shared/validation.ts');
const config=loadGameConfig(JSON.parse(readFileSync('config/game.json','utf8')));
const supported=new Set(['chronicle','set-title']);
const hero=(extra={})=>({id:'p_a',name:'Ира',level:1,xp:0,skills:{shooting:0,endurance:0,medicine:0},hp:100,maxHp:100,role:'defense',resources:{coins:0,ore:0,medkits:0},joined:true,deployed:true,manualPassive:false,lastEngagementWallMs:1000000,position:{x:20.5,y:13.5},anchor:{x:20,y:13},defenseAnchor:{x:20,y:13},motionEpoch:0,task:null,...extra});
// frameWorld resets achievements, so tests set them on the returned player.
const world=players=>frameWorld({stateVersion:1,gameMs:0,lastObservedWallMs:1000000,speed:1,testMode:true,runId:'run',waveId:'wave',phaseId:'phase',map:generateCamp('map_fixture',config),items:[],starterGrants:[],players},config);
const entryOf=(entries,id)=>entries.find(e=>e.id===id);

test('chronicle: hidden groups stay "???" until earned; veteran shows its level, counter, target and the talent it gives',()=>{
 const w=world([hero({feats:{victories:12}})]);const p=w.players[0];p.achievements=['veteran-1'];
 const entries=A.chronicleEntries(p,config);
 assert.equal(entries.length,17);
 assert.deepEqual(entryOf(entries,'loner'),{id:'loner',name:'???',hidden:true,tier:0,tiers:1,progress:null,target:null,rewards:[]});
 assert.equal(entryOf(entries,'flawless').name,'???');
 const veteran=entryOf(entries,'veteran');
 assert.equal(veteran.name,'Ветеран I');assert.equal(veteran.tier,1);assert.equal(veteran.tiers,3);assert.equal(veteran.progress,12);assert.equal(veteran.target,50);
 assert.equal(veteran.hidden,false);assert.ok(veteran.rewards.includes('талант «Интендант»'));assert.ok(veteran.rewards.includes('титул «Ветеран»'));
});

test('chronicle: nothing earned shows the plain group name and the first target; trophies count tiers out of 5',()=>{
 const w=world([hero()]);const p=w.players[0];
 const none=A.chronicleEntries(p,config);
 assert.equal(entryOf(none,'veteran').name,'Ветеран');assert.equal(entryOf(none,'veteran').target,10);assert.equal(entryOf(none,'veteran').progress,0);
 assert.equal(entryOf(none,'kingslayer').progress,null);assert.equal(entryOf(none,'kingslayer').target,null);
 p.achievements=['trophy-warlord','trophy-lich'];
 const trophies=entryOf(A.chronicleEntries(p,config),'trophies');
 assert.equal(trophies.name,'Трофеи боссов');assert.equal(trophies.tier,2);assert.equal(trophies.tiers,5);assert.equal(trophies.progress,2);assert.equal(trophies.target,5);
});

test('chronicle: an earned hidden group shows its real data',()=>{
 const w=world([hero()]);const p=w.players[0];p.achievements=['loner'];
 const loner=entryOf(A.chronicleEntries(p,config),'loner');
 assert.equal(loner.name,'Одиночка');assert.equal(loner.hidden,true);assert.equal(loner.tier,1);assert.equal(loner.tiers,1);
});

test('titles: only earned titles are set; an unearned title is refused without being named; clearing and empty text work',()=>{
 const w=world([hero()]);const p=w.players[0];
 assert.deepEqual(A.setTitle(p,'Новобранец'),{ok:false,code:'UNKNOWN_TITLE',message:'Титул «Новобранец» недоступен. Титулов пока нет — их дают ачивки (!летопись).'});
 p.achievements=['first-wave'];
 assert.deepEqual(A.availableTitles(p),[{id:'first-wave',name:'Новобранец'}]);
 assert.deepEqual(A.setTitle(p,'  НОВОБРАНЕЦ '),{ok:true,code:'TITLE_SET',message:'Титул «Новобранец» выбран.'});
 assert.equal(p.title,'first-wave');assert.equal(A.titleName(p),'Новобранец');
 assert.deepEqual(A.setTitle(p,''),{ok:false,code:'UNKNOWN_TITLE',message:'Укажите титул. Доступны: Новобранец.'});
 assert.deepEqual(A.setTitle(p,'Последний'),{ok:false,code:'UNKNOWN_TITLE',message:'Титул «Последний» недоступен. Доступны: Новобранец.'});
 assert.deepEqual(A.setTitle(p,'без титула'),{ok:true,code:'TITLE_CLEARED',message:'Титул снят.'});
 assert.equal(p.title,undefined);assert.equal(A.titleName(p),null);
});

test('commands: !летопись, !титул name, and a bare !титул parse to the new command types',()=>{
 assert.deepEqual(parse('!летопись'),{type:'chronicle'});
 assert.deepEqual(parse('!титул Новобранец'),{type:'set-title',title:'Новобранец'});
 assert.deepEqual(parse('!титул'),{type:'set-title',title:''});
 assert.deepEqual(parse('!титул нет'),{type:'set-title',title:'нет'});
 assert.equal(parse('!титул '+'я'.repeat(65)).code,'INVALID_COMMAND');
});

test('reply: !летопись gives a summary, the title line and one record per chronicle group with its status, counter and rewards',()=>{
 const w=world([hero({feats:{victories:12}})]);const p=w.players[0];p.achievements=['first-wave','veteran-1'];p.title='first-wave';
 const plan=planBuiltinPresentation(builtinDecision({ok:true,code:'CHRONICLE',message:'Летопись героя.'}),w,p,{type:'chronicle'},config,supported,null);
 assert.ok(plan);
 assert.equal(plan.summary,'Летопись: ачивок 2 · титул: «Новобранец».');
 assert.ok(plan.header.includes('Выбрать титул: `!титул название`, снять: `!титул нет`. Доступны: Новобранец.'));
 assert.equal(plan.records.length,17);
 assert.deepEqual(plan.records[0].fields.slice(0,2),['Первая волна','получена']);
 assert.equal(plan.records[0].category,'00-Летопись');
 const veteran=plan.records.find(r=>r.id==='veteran');
 assert.equal(veteran.category,'04-Летопись');assert.deepEqual(veteran.fields.slice(0,3),['Ветеран I','уровень 1 из 3','12/50']);
 const loner=plan.records.find(r=>r.id==='loner');
 assert.deepEqual(loner.fields,['???','скрытая ачивка']);
});

test('snapshot: the player view carries the title name and the chronicle, and the public validator accepts it',()=>{
 const w=world([hero()]);const p=w.players[0];p.achievements=['first-wave','loner'];p.title='first-wave';
 const frame=project(w,config,'epoch',1,1000000,[]);const view=frame.players[0];
 assert.equal(view.title,'Новобранец');
 assert.equal(view.chronicle.entries.length,17);assert.equal(entryOf(view.chronicle.entries,'loner').name,'Одиночка');
 assert.deepEqual(view.chronicle.titles,[{id:'first-wave',name:'Новобранец'},{id:'loner',name:'Последний'}]);
 assert.equal(isPublicSnapshot(frame),true);
 delete p.title;assert.equal(project(w,config,'epoch',2,1000000,[]).players[0].title,null);
});
