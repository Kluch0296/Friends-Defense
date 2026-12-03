import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {moduleAt} from '../helpers.mjs';
const {loadGameConfig,starterItemName}=await moduleAt('src/domain/config.ts');
const {createEngine}=await moduleAt('src/application/engine.ts');
const {isItemSummary}=await moduleAt('src/shared/validation.ts');
const base=JSON.parse(readFileSync('config/game.json','utf8'));
const withPistol=name=>{const raw=structuredClone(base);raw.gear.items.find(i=>i.id==='pistol').name=name;return raw;};
const clock={wallNow:()=>1000000,monotonicNow:()=>0};
const ctx=id=>({kind:'discord',actorId:'actor_1',commandId:'discord:'+id,receivedWallMs:1000000});
function fakeStore(){const receipts=new Map(),commits=[];return {commits,load:()=>({checkpoint:null,identities:[]}),lookupIdentity:()=>null,findReceipt:id=>receipts.get(id)??null,commit:b=>{commits.push(b);for(const r of b.receiptInserts)receipts.set(r.commandId,r);return {revision:commits.length};},save:()=>({revision:commits.length,bytes:0}),saved:()=>null,custody:()=>[],backup:async()=>{throw Error('unused');},close(){}};}

test('starter catalog name that cannot fit the starter projection is refused at config load',()=>{assert.throws(()=>loadGameConfig(withPistol('П'.repeat(252))),/INVALID_CONFIG/);assert.throws(()=>loadGameConfig(withPistol('П'.repeat(247))),/INVALID_CONFIG/);});

test('lowercasing growth counts toward the starter name bound',()=>{assert.equal([...'İ'.toLocaleLowerCase('ru')].length,2);assert.throws(()=>loadGameConfig(withPistol('İ'+'Ж'.repeat(245))),/INVALID_CONFIG/);});

test('maximum fitting starter name keeps Unicode fidelity through durable join',async()=>{const prefix='Пистолет 😀 ',name=prefix+'Ж'.repeat(246-[...prefix].length);assert.equal([...name].length,246);const config=loadGameConfig(withPistol(name)),store=fakeStore(),engine=await createEngine({store,config,clock});try{const joined=await engine.dispatch(ctx('join3'),{type:'join'});assert.equal(joined.ok,true);const summary=engine.publicSnapshot().players[0].weapon;assert.equal(summary.name,starterItemName(name));assert.equal([...summary.name].length,256);assert.equal(summary.starter,true);assert.equal(isItemSummary(summary),true);assert.equal(store.commits.some(b=>b.checkpoint.world.items.some(i=>i.catalogId==='pistol')),true);}finally{await engine.close();}});

test('non-starter gear keeps the full 256-codepoint name bound',()=>{const raw=withPistol('Пистолет');raw.gear.items.push({id:'long-armor',name:'Б'.repeat(256),category:'armor',weight:1,sellValue:0});const config=loadGameConfig(raw);assert.equal(config.gear.items.find(i=>i.id==='long-armor').name,'Б'.repeat(256));});
const {validateWorld}=await moduleAt('src/domain/state.ts');
test('starter catalog item must be a weapon',()=>{const raw=structuredClone(base);raw.gear.items.find(i=>i.id==='pistol').category='armor';assert.throws(()=>loadGameConfig(raw),/INVALID_CONFIG/);});
test('restored worlds refuse starter flags on non-starter catalogs',async()=>{const store=fakeStore(),config=loadGameConfig(structuredClone(base)),engine=await createEngine({store,config,clock});try{const joined=await engine.dispatch(ctx('join'),{type:'join'});assert.equal(joined.ok,true);const world=structuredClone(store.commits.at(-1).checkpoint.world);assert.doesNotThrow(()=>validateWorld(world,config));const other=config.gear.items.find(i=>i.id!=='pistol'&&i.category==='weapon').id;world.items.find(i=>i.starter).catalogId=other;assert.throws(()=>validateWorld(world,config),/INVALID_WORLD/);}finally{await engine.close();}});
