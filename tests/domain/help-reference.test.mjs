// «Как играть» (run23): the site's rules reference is built from the same config and the same formulas as the bot's `!помощь`
// and `!магазин` tables, so every price, time and phase on the page equals the bot's cell and the raw config numbers.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {moduleAt,fixture} from '../helpers.mjs';
const {planBuiltinPresentation,composeGeneratedResult,builtinDecision}=await moduleAt('tests/discord-exports.ts');
const {createEngine,gameplayDomains}=await moduleAt('tests/foundation-exports.ts');
const {SQLiteStore}=await moduleAt('src/infrastructure/sqlite-store.ts');
const {loadGameConfig}=await moduleAt('src/domain/config.ts');
const {buildHelpReference,helpReferenceJson}=await moduleAt('src/application/help-reference.ts');
const {shopCommandName}=await moduleAt('src/shared/contracts.ts');
const raw=JSON.parse(readFileSync('config/game.json','utf8')),config=loadGameConfig(raw);
const supported=new Set(['join','leave','help','status','inventory','shop','move','set-anchor','cancel','set-role','buy']);

// A fresh world from a real engine; the help and shop replies before `!старт` do not depend on a player.
async function freshWorld(cfg){
 const store=new SQLiteStore(join(fixture(),'world.sqlite')),clock={wallNow:()=>1000000,monotonicNow:()=>0};
 const engine=await createEngine({store,config:cfg,clock,testMode:true,domains:gameplayDomains()});
 const world=store.load().checkpoint.world;await engine.close();return world;
}
// The reply pages of a builtin command through the real planner and composer.
function pages(world,type,cfg){
 const plan=planBuiltinPresentation(builtinDecision({ok:true,code:'OK',message:'',data:{}}),world,undefined,{type},cfg,supported,null);
 assert.ok(plan);const out=[];let start=0;
 for(let guard=0;guard<50;guard++){const c=composeGeneratedResult({ok:true,code:'OK',message:'',data:{}},plan,start,false);out.push(...c.result.data.textPages);if(!c.next)break;start=c.next;}
 return out.join('\n');
}
// Code-block tables of a reply: head cells and rows of trimmed cells.
function tables(text){
 const result=[];let open=false,current=null;
 for(const line of text.split('\n')){
  if(line==='```'){open=!open;if(open){current={head:null,rows:[]};result.push(current);}continue;}
  if(!open||/^-+(-\+-+)*$/u.test(line))continue;
  const cells=line.split(' | ').map(c=>c.trim());
  if(!current.head)current.head=cells;else current.rows.push(cells);
 }
 return result;
}
// A table split over pages repeats its head, so the parts are joined.
const tableWith=(text,first)=>{const parts=tables(text).filter(t=>t.head[0]===first);assert.ok(parts.length,'no table '+first+'\n'+text);return {head:parts[0].head,rows:parts.flatMap(t=>t.rows)};};
// The shop lists records by id, the page in config order: rows are compared as sorted lists.
const sorted=rows=>[...rows].map(r=>r.join(' | ')).sort();
// A shop table too wide for a phone falls back to record lines "name · ID id · цена p · …"; either form must carry the page's cells.
function shopRows(text,first,rows,line){
 if(tables(text).some(t=>t.head[0]===first)){const t=tableWith(text,first);assert.deepEqual(sorted(rows),sorted(t.rows));return t;}
 for(const row of rows)assert.ok(text.split('\n').includes(line(row)),line(row));
 return null;
}
const priceOf=(cost,withMedkits)=>cost.coins+'/'+cost.ore+(withMedkits?'/'+cost.medkits:'');

async function check(cfg){
 const reference=buildHelpReference(cfg),world=await freshWorld(cfg);
 const help=pages(world,'help',cfg),shop=pages(world,'shop',cfg);
 // 1. Help table: the same rows in the same order, cell for cell.
 const helpTable=tableWith(help,'Команда');
 assert.deepEqual(reference.actions.map(a=>[a.key,a.price,a.time,a.phases]),helpTable.rows);
 assert.equal(reference.actions.length,cfg.catalogs.actions.length);
 // 2. The same cells from the raw config numbers.
 const withMedkits=cfg.catalogs.actions.some(a=>!['buy','build-tower','upgrade-tower','build-fort'].includes(a.commandType)&&a.cost.medkits>0);
 for(const a of cfg.catalogs.actions){
  const row=reference.actions.find(r=>r.id===a.id);assert.ok(row,a.id);
  const variable=['buy','build-tower','upgrade-tower','build-fort'].includes(a.commandType),free=a.cost.coins===0&&a.cost.ore===0&&a.cost.medkits===0;
  assert.equal(row.price,variable?'маг.':free?'—':priceOf(a.cost,withMedkits),a.id);
  assert.equal(row.time,a.commandType==='train'?'разное':a.commandType==='revive'?Math.ceil(cfg.injury.reviveBaseGameMs/1000)+' с*':a.durationGameMs===null?'—':Math.ceil(a.durationGameMs/1000)+' с',a.id);
  assert.equal(row.phases,['join','cancel'].includes(a.commandType)?'любая':a.phases.map(p=>({preparation:'П','td-build':'С','td-assault':'Ш','hero-defense':'О'})[p]).join(','),a.id);
  assert.deepEqual(row.phaseIds,a.phases);
  assert.equal(row.rangeCells,a.interactionRangeCells);
  assert.equal(row.cooldown,a.cooldownGameMs>0?Math.ceil(a.cooldownGameMs/1000)+' с игры':null);
  if(a.maxPerWave!==null)assert.ok(row.limits.includes('максимум '+a.maxPerWave+' за волну'),a.id);
  if(a.output.xp)assert.match(row.output,new RegExp(a.output.xp+' XP'));
 }
 // 3. Legend, notes, the revive note and the syntax lines are the bot's own lines.
 const lines=help.split('\n');
 assert.ok(lines.includes(reference.legend),reference.legend);
 if(reference.reviveNote)assert.ok(lines.includes(reference.reviveNote),reference.reviveNote);
 for(const syntax of reference.syntaxLines)assert.ok(lines.includes(syntax),syntax);
 for(const note of reference.notes){
  const noteLines=lines.filter(l=>l.startsWith(note.title+': '));
  assert.ok(noteLines.length,note.title);
  for(const entry of note.entries)assert.ok(noteLines.some(l=>l.includes(entry)),note.title+': '+entry);
 }
 // 4. Shop: item, tower and fort tables equal the `!магазин` cells and the raw costs.
 const shopMedkits=[...cfg.catalogs.shop.map(e=>e.cost),...cfg.catalogs.towers.map(t=>t.cost),...cfg.catalogs.towers.flatMap(t=>t.levels.flatMap(l=>l.upgradeCost?[l.upgradeCost]:[])),...cfg.catalogs.forts.map(f=>f.cost)].some(c=>c.medkits>0);
 for(const item of reference.shop.items){assert.ok(shop.includes(shopCommandName(item.id)),item.id);assert.ok(shop.includes(item.price),item.id+' '+item.price);}
 for(const e of cfg.catalogs.shop){const item=reference.shop.items.find(i=>i.id===e.id);assert.equal(item.price,priceOf(e.cost,shopMedkits));assert.equal(item.level,e.requiredLevel);}
 for(const item of reference.shop.items.filter(i=>i.weapon))assert.ok(shop.includes(String(item.weapon.damage)),item.id);
 // A one-level tower (the watchtower) next to upgradeable ones is a line under the table, not a table row.
 const towerRows=reference.shop.towers.map(t=>[t.name,t.kind,t.price,...t.upgrades]),fixedTower=r=>r.slice(3).every(u=>u==='—')&&towerRows.some(x=>x.slice(3).some(u=>u!=='—'));
 for(const r of towerRows.filter(fixedTower))assert.ok(shop.split('\n').includes([r[0],'ID '+r[1],'цена '+r[2],'без улучшений'].join(' · ')),r[0]);
 const towerTable=shopRows(shop,'Башня TD',towerRows.filter(r=>!fixedTower(r)),r=>[r[0],'ID '+r[1],'цена '+r[2],...r.slice(3).map((u,i)=>reference.shop.towerLevels[i]+' '+u)].join(' · '));
 if(towerTable)assert.deepEqual(towerTable.head.slice(3),reference.shop.towerLevels);
 for(const t of cfg.catalogs.towers){const view=reference.shop.towers.find(v=>v.kind===t.kind);assert.equal(view.price,priceOf(t.cost,shopMedkits));
  t.levels.forEach((l,i)=>{if(l.upgradeCost)assert.equal(view.upgrades[i],priceOf(l.upgradeCost,shopMedkits));});}
 shopRows(shop,'Для героев',reference.shop.forts.map(f=>[f.name,f.kind,f.price,f.build]),r=>r[0]+' · ID '+r[1]+' · цена '+r[2]+' · стройка '+r[3]);
 for(const f of cfg.catalogs.forts){const view=reference.shop.forts.find(v=>v.kind===f.kind);assert.equal(view.price,priceOf(f.cost,shopMedkits));assert.equal(view.build,Math.ceil(f.durationGameMs/1000)+' с');assert.equal(view.hp,f.maxHp);}
 const shopLines=shop.split('\n');
 for(const line of [reference.shop.legend,reference.shop.buyLine,reference.shop.towerNote,reference.shop.fortNote,...reference.shop.unlockNotes].filter(Boolean))assert.ok(shopLines.includes(line),line);
  // 5. Raw rule numbers.
 assert.deepEqual(reference.starter,{coins:cfg.starter.coins,ore:cfg.starter.ore,medkits:cfg.starter.medkits,hp:cfg.starter.hp});
 assert.deepEqual(reference.phases.map(p=>[p.id,p.letter,p.gameSeconds]),[['preparation','П',cfg.phases.preparationGameMs/1000],['td-build','С',cfg.phases.tdBuildGameMs/1000],['td-assault','Ш',null],['hero-defense','О',null]]);
 assert.deepEqual(reference.map,{width:cfg.maps.width,height:cfg.maps.height,alphabet:cfg.catalogs.coordinateAlphabet});
 assert.equal(reference.injury.bleedSeconds,cfg.injury.bleedGameMs/1000);
 assert.equal(reference.injury.hospitalMinutes,cfg.injury.hospitalWallMs/60000);
 assert.equal(reference.injury.restoredHpPercent,Math.round(cfg.injury.restoredHpRatio*100));
 assert.equal(reference.injury.maxRevivesPerWave,cfg.injury.maxRevivesPerWave);
 assert.equal(reference.injury.reviveSeconds,cfg.injury.reviveBaseGameMs/1000);
 assert.equal(reference.injury.medicReviveSeconds,cfg.injury.medicReviveGameMs/1000);
 assert.deepEqual(reference.rules,{maxJoined:cfg.limits.maxJoined,inactiveMinutes:cfg.activity.inactiveWallMs/60000,inputsPerSecond:cfg.limits.inputsPerSecond,burst:cfg.limits.burst,commandLength:cfg.limits.commandLength,levelCap:cfg.progression.levelCap,rankCap:cfg.progression.rankCap,xpPerLevel:cfg.progression.nextLevelXpFactor});
 // Summon-only kinds are not listed; bosses carry `boss`, and kinds with abilities carry one text per ability, plus one per flying / bleedImmune flag.
 const listed=cfg.combat.enemies.filter(e=>!e.summonOnly);
 assert.deepEqual(reference.enemies.map(e=>[e.kind,e.hp,e.damage,e.fromWave]),listed.map(e=>[e.kind,e.hp,e.damage,e.unlockWave]));
 assert.deepEqual(reference.enemies.map(e=>[e.kind,!!e.boss,(e.abilities??[]).length]),listed.map(e=>[e.kind,!!e.bossOnly,(e.abilities??[]).length+(e.flying?1:0)+(e.bleedImmune?1:0)]));
 // Phase chips list only the actions allowed in that phase.
 for(const phase of reference.phases)for(const chip of phase.commands){const a=reference.actions.find(x=>'!'+x.key===chip);assert.ok(a&&a.phaseIds.includes(phase.id),phase.id+' '+chip);}
 return reference;
}

test('help reference for config/game.json: every price, time and phase equals the !помощь and !магазин cells and the config',async()=>{
 const reference=await check(config);
 // Spot values a player sees on the page (config/game.json at run23).
 const row=id=>reference.actions.find(a=>a.id===id);
 assert.deepEqual([row('train-shooting').price,row('train-shooting').time,row('train-shooting').phases],['—','разное','П']);
 assert.equal(row('train-endurance').price,row('mine').price,'run24: endurance training is free, like mining');
 assert.equal(row('revive').time,'8 с*');
 assert.equal(row('build-tower').price,'маг.');
 assert.equal(reference.shop.items.find(i=>i.id==='shotgun').price,'700/14');
 assert.deepEqual(JSON.parse(JSON.stringify(reference)),reference,'the reference is plain JSON');
});

test('help reference follows a changed config: new prices, times and the medkit column reach both the bot and the page',async()=>{
 const changed=structuredClone(raw);
 changed.tasks.trainingCost={coins:12,ore:1,medkits:0};changed.tasks.miningGameMs=21500;changed.phases.preparationGameMs=240000;
 changed.injury.reviveBaseGameMs=9000;changed.catalogs.shop.find(e=>e.id==='armor').cost={coins:80,ore:3,medkits:1};
 const cfg=loadGameConfig(changed);
 const reference=await check(cfg);
 const row=id=>reference.actions.find(a=>a.id===id);
 assert.equal(row('train-shooting').price,'—');
 // run24: endurance has its own price (tasks.enduranceTrainingCost), free in config/game.json.
 assert.equal(row('train-endurance').price,row('mine').price);
 assert.equal(row('mine').time,'22 с');
 assert.equal(row('revive').time,'9 с*');
 assert.equal(reference.phases[0].gameSeconds,240);
 assert.equal(reference.shop.items.find(i=>i.id==='armor').price,'80/3/1');
 assert.equal(reference.shop.legend,'Цена: монеты/руда/аптечки.');
});
test('review F4: a reference that fails to build gives no help JSON instead of an exception, so the site still starts',()=>{
 assert.deepEqual(JSON.parse(helpReferenceJson(config)),JSON.parse(JSON.stringify(buildHelpReference(config))));
 const broken={...config,catalogs:{...config.catalogs,actions:null}};assert.throws(()=>buildHelpReference(broken));assert.equal(helpReferenceJson(broken),undefined);
});
