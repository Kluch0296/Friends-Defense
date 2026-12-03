import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import {moduleAt} from '../helpers.mjs';
const T=await moduleAt('src/domain/talents.ts'),P=await moduleAt('src/domain/progression.ts'),{loadGameConfig}=await moduleAt('src/domain/config.ts');
const base=JSON.parse(readFileSync('config/game.json','utf8')),config=loadGameConfig(base);
const hero=(extra={})=>({id:'p_1',name:'A',level:1,xp:0,skills:{shooting:0,endurance:0,medicine:0},hp:100,maxHp:100,joined:true,lifeState:'alive',unlocks:['pistol'],achievements:[],resources:{coins:100,ore:0,medkits:0},...extra});
const world=(players,extra={})=>({phase:'preparation',wave:1,players,...extra});

test('talents: earned points are run level minus one; free points subtract taken costs',()=>{
 const p=hero();const w=world([p]);
 assert.equal(T.earnedTalentPoints(p),0);assert.equal(T.freeTalentPoints(p,config),0);
 P.grantXp(p,240,config);assert.equal(p.level,4);
 assert.equal(T.earnedTalentPoints(p),3);assert.equal(T.freeTalentPoints(p,config),3);
 assert.equal(T.takeTalent(w,p,'scout',config).ok,true);assert.equal(T.freeTalentPoints(p,config),2);
 assert.equal(T.talentsOf(p).length,1);
});

test('talents: take in preparation refuses repeats, locked conditions, closed talents and missing points with Russian text',()=>{
 const p=hero({level:2});const w=world([p]);
 assert.equal(T.takeTalent(w,p,'scout',config).code,'TALENT_LEARNED');
 const again=T.takeTalent(w,p,'scout',config);assert.equal(again.code,'TALENT_ALREADY_TAKEN');assert.equal(again.message,'Талант «Разведчик» уже взят.');
 const q=hero({level:2});const locked=T.takeTalent(world([q]),q,'tracker',config);assert.equal(locked.code,'TALENT_LOCKED');assert.equal(locked.message,'Нужен талант «Разведчик».');
 const s=hero({level:2,talents:{taken:['scout'],respecs:0}});const level=T.takeTalent(world([s]),s,'signaller',config);assert.equal(level.code,'TALENT_LOCKED');assert.ok(level.message.includes('Нужен уровень забега 4 (сейчас 2).'));
 const m=hero({level:6,skills:{shooting:3,endurance:0,medicine:0}});const marks=T.takeTalent(world([m]),m,'marksman',config);assert.equal(marks.code,'TALENT_LOCKED');assert.equal(marks.message,'Нужен навык «стрельба» 5 (сейчас 3).');
 const g=hero({level:9});const angel=T.takeTalent(world([g]),g,'guardian-angel',config);assert.ok(angel.message.includes('Нужна ачивка «Спаситель II».'));
 // 9.6 opened every talent; a talent closed in the config is still refused.
 const closedConfig={...config,talents:{...config.talents,catalog:config.talents.catalog.map(t=>t.id==='banner'?{...t,enabled:false}:t)}};
 const b=hero({level:6});const banner=T.takeTalent(world([b]),b,'banner',closedConfig);assert.equal(banner.code,'TALENT_CLOSED');assert.equal(banner.message,'Талант «Знамя» откроется в следующем обновлении.');
 const z=hero({level:1});const none=T.takeTalent(world([z]),z,'scout',config);assert.equal(none.code,'NO_TALENT_POINTS');assert.equal(none.message,'Не хватает ◆: нужно 1, свободно 0.');
 const t=hero({level:2});const tdw=world([t],{phase:'td-build'});const wrong=T.takeTalent(tdw,t,'scout',config);assert.equal(wrong.code,'WRONG_PHASE');assert.equal(wrong.message,'Таланты берут и пересобирают только в Подготовке.');
 assert.equal(T.takeTalent(tdw,t,'unknown-talent',config).code,'WRONG_PHASE');
 const u=hero({level:2});assert.equal(T.takeTalent(world([u]),u,'несуществующий',config).code,'UNKNOWN_TALENT');
});

test('talents: lookup by name ignores case and treats ё as е',()=>{
 const p=hero({level:2});assert.equal(T.takeTalent(world([p]),p,'сапер',config).ok,true);
 const q=hero({level:2});assert.equal(T.takeTalent(world([q]),q,'  САПЁР ',config).ok,true);
 const r=hero({level:2});assert.equal(T.takeTalent(world([r]),r,'Плечом к плечу',config).ok,true);
});

test('talents: cards show availability ignoring phase and the same reason as the refusal',()=>{
 const p=hero({level:2});const w=world([p],{phase:'td-build'});
 const cards=T.talentCards(w,p,config);const scout=cards.find(c=>c.id==='scout'),tracker=cards.find(c=>c.id==='tracker');
 assert.deepEqual(scout,{id:'scout',taken:false,available:true,reason:null});
 assert.equal(tracker.available,false);assert.equal(tracker.reason,'Нужен талант «Разведчик».');
});

test('talents: respec in preparation is free once per run, returns all points and drops dependent talents without touching skills',()=>{
 const p=hero({level:3,skills:{shooting:2,endurance:0,medicine:0},talents:{taken:['scout','tracker'],respecs:0}});const w=world([p]);
 const out=T.respecTalents(w,p,config);
 assert.equal(out.ok,true);assert.equal(out.code,'TALENTS_RESPECCED');
 assert.equal(out.message,'Таланты сброшены, возвращено ◆: 2. Пересборка бесплатная. Следующая: 25 монет.');
 assert.deepEqual(p.talents,{taken:[],respecs:1});assert.equal(p.resources.coins,100);assert.deepEqual(p.skills,{shooting:2,endurance:0,medicine:0});
 assert.equal(T.freeTalentPoints(p,config),2);
});

test('talents: second respec costs coins per wave (250 at wave 10) and refuses without coins; nothing changes on refusal',()=>{
 const p=hero({level:3,resources:{coins:300,ore:0,medkits:0},talents:{taken:['scout'],respecs:1}});const w=world([p],{wave:10});
 assert.equal(T.respecCost(w,p,config),250);
 const paid=T.respecTalents(w,p,config);assert.equal(paid.ok,true);assert.equal(p.resources.coins,50);assert.deepEqual(p.talents,{taken:[],respecs:2});
 assert.ok(paid.message.includes('Пересборка стоила 250 монет.'));
 const q=hero({level:3,resources:{coins:100,ore:0,medkits:0},talents:{taken:['scout'],respecs:2}});const before=structuredClone(q);
 const refused=T.respecTalents(world([q],{wave:10}),q,config);
 assert.equal(refused.code,'INSUFFICIENT_RESOURCES');assert.equal(refused.message,'Пересборка стоит 250 монет.');assert.deepEqual(refused.data,{required:{coins:250},available:{coins:100}});
 assert.deepEqual(q,before);
});

test('talents: respec with nothing taken does not spend the free respec; outside preparation it refuses',()=>{
 const p=hero({level:2});const w=world([p]);
 const empty=T.respecTalents(w,p,config);assert.equal(empty.code,'NOTHING_TO_RESPEC');assert.equal(empty.message,'Взятых талантов нет, пересобирать нечего.');
 assert.equal(p.talents,undefined);
 T.takeTalent(w,p,'scout',config);assert.equal(T.respecTalents(w,p,config).ok,true);assert.equal(p.talents.respecs,1);
 const q=hero({level:2,talents:{taken:['scout'],respecs:0}});const wrong=T.respecTalents(world([q],{phase:'hero-defense'}),q,config);assert.equal(wrong.code,'WRONG_PHASE');assert.deepEqual(q.talents,{taken:['scout'],respecs:0});
});

test('talents: resetRunLevel removes talents and the respec counter',()=>{
 const p=hero({level:5,talents:{taken:['scout'],respecs:2}});P.resetRunLevel(p,config);
 assert.equal(p.level,1);assert.equal(p.talents,undefined);assert.equal(T.respecsOf(p),0);
});

test('talents: equal squad auras do not stack; the lower hero id keeps the aura',()=>{
 const a=hero({id:'p_2',talents:{taken:['banner'],respecs:0}}),b=hero({id:'p_1',talents:{taken:['banner'],respecs:0}});
 const auras=T.squadAuras(world([a,b]),config);
 assert.equal(auras.size,1);assert.equal(auras.get('banner'),'p_1');
 const c=hero({id:'p_3',joined:false,talents:{taken:['last-stand'],respecs:0}});assert.equal(T.squadAuras(world([c]),config).size,0);
});

test('talents: config refuses a talent that requires itself, a later talent or a duplicate id',()=>{
 const self=structuredClone(base);self.talents.catalog[0].requires=[{kind:'talent',id:'scout'}];
 assert.throws(()=>loadGameConfig(self),/INVALID_CONFIG/);
 const forward=structuredClone(base);forward.talents.catalog[0].requires=[{kind:'talent',id:'tracker'}];
 assert.throws(()=>loadGameConfig(forward),/INVALID_CONFIG/);
 const duplicate=structuredClone(base);duplicate.talents.catalog[1].id='scout';
 assert.throws(()=>loadGameConfig(duplicate),/INVALID_CONFIG/);
});
