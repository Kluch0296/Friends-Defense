// Ballista, mortar, arc and beacon in the real TD combat step.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {moduleAt,fixture} from '../helpers.mjs';
const {loadGameConfig}=await moduleAt('src/domain/config.ts');
const {generateTDMap,distance,sameCell}=await moduleAt('src/domain/map.ts');
const {pushEvent,validateWorld}=await moduleAt('src/domain/state.ts');
const {createEngine}=await moduleAt('src/application/engine.ts');
const {SQLiteStore}=await moduleAt('src/infrastructure/sqlite-store.ts');
const {createTDRuntime,beginTDAssault,stepTDCombat,towerFrom}=await moduleAt('src/domain/td.ts');
const {lockThreat,bindThreatSchedule,collectThreatInputs}=await moduleAt('src/domain/difficulty.ts');
const abilities=await moduleAt('src/domain/enemy-abilities.ts');
const {parseRussianCommand}=await moduleAt('src/adapters/command-parser.ts');
const raw=JSON.parse(readFileSync('config/game.json','utf8')),config=loadGameConfig(raw);
const def=kind=>config.combat.enemies.find(e=>e.kind===kind);
const centreOf=cell=>({x:cell.x+.5,y:cell.y+.5});
function fixtureBaseline(w){const r=w.tdRuntime,eventId='tdbase_'+createHash('sha256').update(JSON.stringify([w.runId,w.waveId,w.map.id,r.scheduleIdentity])).digest('hex').slice(0,32),terminalOutcomes=w.enemySchedule.filter(e=>['killed','leaked','admin-resolved'].includes(e.outcome)).map(e=>({id:e.id,status:e.outcome})),sourceStats=structuredClone(w.stats),sourceReserve=w.teamReserve;w.stats.teamReserve=sourceReserve;w.tdBaseline={eventId,runId:w.runId,waveId:w.waveId,mapId:w.map.id,scheduleIdentity:r.scheduleIdentity,terminalOutcomes,sourceStats,sourceReserve,remainderCursor:w.remainderCursor%2520};}
async function tdWorld(wave=1){
 const file=join(fixture(),'world.sqlite'),store=new SQLiteStore(file),engine=await createEngine({store,config,clock:{wallNow:()=>1000000,monotonicNow:()=>0},testMode:true});
 let w;try{await engine.dispatch({kind:'simulator',actorId:'sim:ab-0',commandId:'sim:ab-join-0',receivedWallMs:1000000},{type:'join',displayName:'AB'});w=structuredClone(store.load().checkpoint.world);}
 finally{await engine.close();}
 store.close();w.wave=wave;w.map=generateTDMap('ability-test-'+wave,config);w.phase='td-build';w.phaseId='phase_ab_build_'+wave;w.phaseStartedGameMs=w.gameMs;w.phaseDueGameMs=w.gameMs+config.phases.tdBuildGameMs;
 for(const p of w.players){p.deployed=true;p.deployedMapId=w.map.id;p.position=centreOf(w.map.entryCells[0]);p.anchor={...w.map.entryCells[0]};}
 return w;
}
function planned(w){lockThreat(w,config,collectThreatInputs(w,config),{previousBudget:null});w.tdRuntime=createTDRuntime(w,config);bindThreatSchedule(w,w.tdRuntime,config);fixtureBaseline(w);validateWorld(w,config);return w;}
function startAssault(w){w.phase='td-assault';w.phaseId='phase_ab_assault';w.phaseStartedGameMs=w.gameMs;w.phaseDueGameMs=null;beginTDAssault(w);w.speed=1;}
function pushOutSchedule(w){for(const e of w.enemySchedule)if(e.outcome==='scheduled')e.dueGameMs=w.gameMs+1e9;}
function stepFor(w,steps){for(let i=0;i<steps;i++){w.gameMs+=50;stepTDCombat(w,{},config);}}
// An admin-style spawn: the enemy is a registered active schedule entry, so the whole world still validates.
function adminEnemy(w,kind,id,cell,overrides={}){
 const route=w.map.routes[0],e=abilities.createEnemy(w,config,def(kind),{id,position:centreOf(cell??route.cells[0]),routeId:route.id,routeProgress:0});Object.assign(e,overrides);
 const r=w.tdRuntime,offset=w.gameMs-(r.scheduleBaseGameMs??r.assaultStartedGameMs);(r.adminSchedule??=[]).push({id,kind,routeId:route.id,dueOffsetGameMs:offset});w.enemySchedule.push({id,kind,routeId:route.id,dueGameMs:w.gameMs,outcome:'active'});w.enemies.push(e);return e;
}

// Enemies always walk along a route, so tests stand them on route cells with speed 0.
const standAt=(w,kind,id,index,overrides={})=>{const route=w.map.routes[0];return adminEnemy(w,kind,id,route.cells[index],{speedCellsPerGameSecond:0,routeProgress:index/(route.cells.length-1),...overrides});};
const towerCfg=kind=>config.catalogs.towers.find(t=>t.kind===kind);
// A world in the assault with one tower of `kind` on a free cell from which four consecutive route cells [k-3..k] are all in reach; returns k (the front-most index).
async function arena(kind,level=1){
 const w=await tdWorld(5);planned(w);startAssault(w);pushOutSchedule(w);
 const route=w.map.routes[0],range=towerCfg(kind).levels[level-1].rangeCells-.2,spots=w.map.buildable.filter(c=>c.x>1&&c.y>1&&!w.map.routes.some(r=>r.cells.some(x=>sameCell(x,c))));
 let found=null;
 for(const c of spots){for(let k=4;k<route.cells.length-2&&!found;k++){if([0,1,2,3].every(d=>distance(centreOf(c),centreOf(route.cells[k-d]))<=range))found={cell:c,k};}if(found)break;}
 assert.ok(found,'a free cell next to four route cells');
 const owner=w.players[0],tower=towerFrom(kind,level,'tower_'+kind,owner.id,found.cell,config);w.towers.push(tower);w.tdRuntime.attackDue.push({towerId:tower.id,nextAttackDueGameMs:w.gameMs});
 return {w,tower,at:centreOf(found.cell),owner,k:found.k,route,cell:found.cell};
}
const fireOnce=(w,steps=30)=>{for(let i=0;i<steps;i++){w.gameMs+=50;stepTDCombat(w,{},config);}};

test('the roster has ten towers; the new ones are gated by construction rank',()=>{
 assert.deepEqual(config.catalogs.towers.map(t=>t.kind),['frost','fire','machinegun','spikes','trap','ballista','mortar','arc','beacon','watchtower']);
 assert.deepEqual(['mortar','arc','ballista','beacon'].map(k=>towerCfg(k).requiredSkill.rank),[3,5,8,11]);
 for(const k of ['frost','fire','machinegun','spikes','trap'])assert.equal(towerCfg(k).requiredSkill,undefined,k+' stays open to everyone');
 assert.equal(towerCfg('beacon').maxLevel,1);
});

test('the ballista picks the toughest enemy in reach, cannot be dodged and ignores armour auras',async()=>{
 const {w,tower:t,at,k}=await arena('ballista');
 const front=standAt(w,'runner','e_front',k),tank=standAt(w,'brute','e_tank',k-3,{buff:{armor:.5}});
 for(const e of [front,tank])e.hp=e.maxHp=1e6;
 fireOnce(w,80);
 assert.ok(tank.hp<tank.maxHp,'the toughest enemy was the target');
 const dealt=tank.maxHp-tank.hp,expected=t.damage*(1-(def('brute').ballisticResistance??0));
 assert.ok(dealt>=expected-1e-6&&dealt%expected<1e-6,'the armour aura did not reduce the bolt ('+dealt+' vs '+expected+')');
 // a wraith dodges ordinary hits by chance; the bolt always lands
 const wraith=abilities.createEnemy(w,config,def('wraith'),{id:'wr',position:at,routeId:null,routeProgress:null});
 assert.ok(Array.from({length:200},(_,i)=>abilities.applyHit(config,{...wraith,hp:1e9},50,i/200,true)).every(h=>!h.evaded));
 assert.ok(Array.from({length:200},(_,i)=>abilities.applyHit(config,{...wraith,hp:1e9},50,i/200,false)).some(h=>h.evaded),'without pierce some hits are dodged');
 const shielded=abilities.createEnemy(w,config,def('shieldbearer'),{id:'sh',position:at,routeId:null,routeProgress:null}),shield=shielded.shield;
 const hit=abilities.applyHit(config,shielded,100,.5,true);assert.equal(hit.hpDamage,0);assert.equal(shielded.shield,shield-100,'a shield still soaks a piercing hit');
});

test('the mortar shell hurts everything inside its blast and nothing outside',async()=>{
 const {w,tower:t,k,route}=await arena('mortar');
 const radius=towerCfg('mortar').levels[0].effects.find(e=>e.kind==='splash').radiusCells;
 const a=standAt(w,'fighter','m_a',k),b=standAt(w,'fighter','m_b',k-1);
 assert.ok(distance(a.position,b.position)<=radius,'neighbouring route cells are inside the blast');
 const farIndex=[...Array(k).keys()].reverse().find(i=>i<k-1&&distance(centreOf(route.cells[i]),a.position)>radius+.3&&distance(centreOf(route.cells[i]),centreOf(w.towers[0].cell))<=t.range);
 const far=farIndex===undefined?null:standAt(w,'fighter','m_far',farIndex);
 for(const e of [a,b,far].filter(Boolean))e.hp=e.maxHp=1e6;
 fireOnce(w,80);
 assert.ok(a.hp<a.maxHp&&b.hp<b.maxHp,'both enemies in the blast were hit');
 if(far)assert.equal(far.hp,far.maxHp,'the one outside was not');
 assert.equal((a.maxHp-a.hp)%t.damage,0,'each shell deals its full damage');
});

test('the arc jumps to the nearest enemies, at most twice, and no resistance reduces it',async()=>{
 const {w,tower:t,k}=await arena('arc');
 const e=[0,1,2,3].map(d=>standAt(w,'brute','a'+d,k-d));
 for(const x of e)x.hp=x.maxHp=1e6;
 fireOnce(w,80);
 const shot=w.events.find(ev=>ev.kind==='shot'&&ev.sourceId===t.id&&ev.shot);
 assert.deepEqual(shot.shot.aims.map(a=>a.id),['a0','a1','a2'],'the shot animation carries the primary and both hops, in hop order');
 for(const x of e.slice(0,3))assert.ok(x.hp<x.maxHp,x.id+' was struck');
 assert.equal(e[3].hp,e[3].maxHp,'a third jump does not happen');
 assert.equal((e[0].maxHp-e[0].hp)%t.damage,0,'brutes resist bullets by 20% yet take the full lightning');
});

// Damage a machine-gun tower deals in ten seconds to one target, with `n` beacons next to it.
async function tenSeconds(n){
 const {w,cell,k}=await arena('machinegun');
 for(let i=0;i<n;i++){const bc=towerFrom('beacon',1,'tower_beacon'+i,w.players[0].id,{x:cell.x+(i?-1:1),y:cell.y+(cell.y>8?-1:1)},config);w.towers.push(bc);w.tdRuntime.attackDue.push({towerId:bc.id,nextAttackDueGameMs:w.gameMs});}
 const target=standAt(w,'brute','b_t',k);target.hp=target.maxHp=1e9;
 fireOnce(w,200);return {dealt:target.maxHp-target.hp,w};
}
test('a beacon does not shoot; towers in its radius hit harder and faster, and beacons do not stack',async()=>{
 const none=await tenSeconds(0),one=await tenSeconds(1),two=await tenSeconds(2);
 const up=towerCfg('beacon').levels[0].effects,boost=(1+up.find(x=>x.kind==='aura-damage').magnitude)*(1+up.find(x=>x.kind==='aura-rate').magnitude),ratio=one.dealt/none.dealt;
 assert.ok(ratio>boost*.9&&ratio<boost*1.1,'about '+boost.toFixed(2)+'x damage over ten seconds, got '+ratio.toFixed(2));
 assert.ok(Math.abs(two.dealt-one.dealt)/one.dealt<.1,'a second beacon adds nothing');
 assert.ok(!one.w.events.some(ev=>ev.kind==='shot'&&String(ev.sourceId).startsWith('tower_beacon')),'a beacon never fires');
});

test('a tower inside a beacon cannot be corroded; the same tower without it can',async()=>{
 const {w,cell,k}=await arena('machinegun');
 const bc=towerFrom('beacon',1,'tower_beacon',w.players[0].id,{x:cell.x,y:cell.y+(cell.y>8?-1:1)},config);w.towers.push(bc);
 const mite=standAt(w,'rust-mite','mite',k);mite.position={...centreOf(cell)};
 const guarded=abilities.towerSuppression(w,config,cell);assert.deepEqual([guarded.jammed,guarded.damage,guarded.rate],[false,1,1],'the beacon cleanses the tower next to it');
 w.towers=w.towers.filter(t=>t.kind!=='beacon');
 assert.ok(abilities.towerSuppression(w,config,cell).damage<1,'without the beacon the same tower is corroded');
 const aura=abilities.towerAura({...w,towers:[bc]},config,{x:cell.x+9,y:cell.y});assert.deepEqual(aura,{damage:0,rate:0,cleansed:false},'out of reach there is no aura');
});

test('the chat commands for the new towers parse like the old ones',()=>{
 for(const [word,kind] of [['баллиста','ballista'],['мортира','mortar'],['тесла','arc'],['маяк','beacon']]){
  const one=parseRussianCommand('!'+word+' К13');assert.deepEqual([one.type,one.kind],['build-tower',kind],word);
  const row=parseRussianCommand('!башня '+word+' Р10-Р13');assert.deepEqual([row.type,row.kind,!!(row.toCell||row.cells)],['build-tower',kind,true],'the long form for '+word);
 }
});

test('the browser knows every tower: a sprite or fallback tint, a name, a command and a shot animation',async()=>{
 const {TOWER_SPRITE,towerLook,SPRITE_KEYS}=await moduleAt('web/scene.ts');
 const {SHOT_DURATION,MAX_SHOT_DELAY_GAME_MS}=await moduleAt('src/shared/shot-animation.ts');
 for(const t of config.catalogs.towers){
  assert.ok(Object.hasOwn(TOWER_SPRITE,t.kind),t.kind+' has a sprite key');
  const look=towerLook(t.kind);assert.ok(SPRITE_KEYS.includes(look.sprite)||look.sprite==='watchtower',t.kind+' falls back to an atlas sprite');
  assert.equal(towerLook(t.kind,new Set(['tower-'+t.kind])).sprite,'tower-'+t.kind,t.kind+' takes an artist image when the manifest has one');
  if(t.kind!=='watchtower'&&t.kind!=='beacon'){assert.ok(SHOT_DURATION[t.kind]>0&&SHOT_DURATION[t.kind]<=MAX_SHOT_DELAY_GAME_MS,t.kind+' has a shot animation within the pending-shot delay');}
 }
 for(const kind of ['ballista','mortar','arc','beacon'])assert.notEqual(towerLook(kind).tint,null,kind+' is tinted so it differs from its atlas twin');
});

// Spikes and traps standing on a road cell of the route itself.
async function onRoad(kind,index=Math.floor(config.maps.width/2)){
 const w=await tdWorld(5);planned(w);startAssault(w);pushOutSchedule(w);
 const route=w.map.routes[0],cell=route.cells[index],t=towerFrom(kind,1,'tower_'+kind,w.players[0].id,cell,config);
 w.towers.push(t);w.tdRuntime.attackDue.push({towerId:t.id,nextAttackDueGameMs:w.gameMs});
 return {w,t,index,route};
}
test('spikes hit enemies across their own cell and spare enemies across the cell boundary',async()=>{
 const {w,t,index,route}=await onRoad('spikes'),segments=route.cells.length-1;
 const here=standAt(w,'brute','r_here',index);
 const inside=standAt(w,'brute','r_inside',index,{routeProgress:(index+.49)/segments});
 const outside=standAt(w,'brute','r_outside',index,{routeProgress:(index+.51)/segments});
 fireOnce(w,1);
 for(const enemy of [here,inside])assert.equal(enemy.hp,enemy.maxHp-t.damage);
 assert.equal(outside.hp,outside.maxHp);
 assert.equal(w.pendingShots,undefined,'contact damage has no delayed shot');
 assert.ok(w.events.some(event=>event.shot?.style==='spikes'&&event.shot.impactGameMs>w.gameMs),'contact damage retains the visual animation');
 // An old checkpoint can still contain a shot with an off-cell splash target.
 w.pendingShots=[{sourceId:t.id,style:'spikes',towerLevel:1,damage:t.damage,firedGameMs:w.gameMs,impactGameMs:w.gameMs+50,targetIds:[here.id,outside.id]}];
 fireOnce(w,1);
 assert.equal(here.hp,here.maxHp-2*t.damage);
 assert.equal(outside.hp,outside.maxHp);
});
test('spikes apply a configured hit effect on contact',async()=>{
 const {w,index}=await onRoad('spikes'),custom=structuredClone(raw);
 custom.catalogs.towers.find(t=>t.kind==='spikes').levels[0].effects.push({kind:'burn',magnitude:7,durationGameMs:3000,radiusCells:null});
 const enemy=standAt(w,'brute','r_custom',index);
 w.gameMs+=50;stepTDCombat(w,{},loadGameConfig(custom));
 assert.ok(w.tdRuntime.effects.some(effect=>effect.enemyId===enemy.id&&effect.kind==='burn'&&effect.magnitude===7));
});

test('a trap applies slow on entry and releases it as soon as the enemy exits',async()=>{
 const {w,t,index,route}=await onRoad('trap'),segments=route.cells.length-1;
 const enemy=standAt(w,'brute','r_trap',index-1,{routeProgress:(index-.55)/segments,speedCellsPerGameSecond:2});
 const slow=()=>enemy.effects.find(effect=>effect.kind==='slow');
 fireOnce(w,1);
 assert.equal(slow()?.magnitude,.5);
 const entered=enemy.routeProgress;
 fireOnce(w,1);
 assert.ok(Math.abs((enemy.routeProgress-entered)*segments-.05)<1e-9,'inside the cell the enemy moves at half speed');
 for(let i=0;i<25&&slow();i++)fireOnce(w,1);
 assert.notDeepEqual({x:Math.floor(enemy.position.x),y:Math.floor(enemy.position.y)},t.cell);
 assert.equal(slow(),undefined);
 const exited=enemy.routeProgress;
 fireOnce(w,1);
 assert.ok(Math.abs((enemy.routeProgress-exited)*segments-.1)<1e-9,'movement outside resumes at full speed');
 assert.equal(enemy.hp,enemy.maxHp);

 const fast=standAt(w,'brute','r_fast',index-1,{routeProgress:(index-.55)/segments,speedCellsPerGameSecond:40});
 fireOnce(w,1);
 assert.ok(Math.abs(fast.routeProgress*segments-(index+.475))<1e-9,'the fast enemy slows within the same step it enters');
 assert.equal(fast.effects.find(effect=>effect.kind==='slow')?.magnitude,.5);
 fireOnce(w,1);
 assert.ok(Math.abs(fast.routeProgress*segments-(index+2.45))<1e-9,'the fast enemy resumes full speed immediately after the trap boundary');
 assert.deepEqual(fast.effects,[]);
});
test('spikes and traps are short-reach ground defences and cost what they did',()=>{
 assert.deepEqual(towerCfg('spikes').levels.map(level=>level.rangeCells),[.5,.5,.5]);
 assert.deepEqual(towerCfg('trap').levels.map(level=>level.rangeCells),[.5,.5,.5]);
 assert.deepEqual([towerCfg('spikes').cost.coins,towerCfg('trap').cost.coins],[39,52]);
});test('worlds holding road towers and building-cell towers both validate; a machine gun on the road does not',async()=>{
 const w=await tdWorld(5);planned(w);startAssault(w);
 const route=w.map.routes[0],place=(kind,cell,n)=>{const t=towerFrom(kind,1,'tower_v'+n,w.players[0].id,cell,config);w.towers.push(t);w.tdRuntime.attackDue.push({towerId:t.id,nextAttackDueGameMs:w.gameMs});return t;};
 validateWorld(w,config);
 place('machinegun',w.map.buildable[0],0);validateWorld(w,config);
 place('spikes',route.cells[5],1);place('trap',route.cells[9],2);validateWorld(w,config);
 const bad=place('machinegun',route.cells[12],3);assert.throws(()=>validateWorld(w,config),/INVALID_WORLD/,'a machine gun on the road is not a valid world');
 w.towers=w.towers.filter(x=>x!==bad);w.tdRuntime.attackDue=w.tdRuntime.attackDue.filter(d=>d.towerId!==bad.id);
 place('spikes',route.spawn,4);assert.throws(()=>validateWorld(w,config),/INVALID_WORLD/,'nor are spikes on the entrance');
});

test('the four new tower images are in the manifest, exist at the stated size and are served',async()=>{
 const {validateManifest,towerLook}=await moduleAt('web/scene.ts');
 const manifest=JSON.parse(readFileSync('public/art/asset-manifest.json','utf8'));validateManifest(manifest);
 const keys=new Set(Object.keys(manifest.extraSprites));
 for(const kind of ['ballista','mortar','arc','beacon']){
  const spec=manifest.extraSprites['tower-'+kind];assert.ok(spec,kind+' is in extraSprites');
  assert.equal(spec.url,'/art/towers/'+kind+'.webp');
  const b=readFileSync('public'+spec.url);assert.equal(b.toString('latin1',0,4),'RIFF');assert.equal(b.toString('latin1',8,12),'WEBP');assert.equal(b.toString('latin1',12,16),'VP8X','alpha kept');
  assert.deepEqual([1+b.readUIntLE(24,3),1+b.readUIntLE(27,3)],[spec.nativeWidth,spec.nativeHeight],kind+' has the stated size');
  assert.deepEqual(towerLook(kind,keys),{sprite:'tower-'+kind,tint:null},kind+' uses its own image, untinted');
 }
});

test('saved towers take the rebalanced catalog numbers when the world loads, once',async()=>{
 const {restoreWorldInfo}=await moduleAt('src/domain/state.ts');
 const w=await tdWorld(5);planned(w);
 const cells=w.map.buildable.slice(0,2),spikes=towerFrom('spikes',2,'tower_old_spikes',w.players[0].id,cells[0],config),mg=towerFrom('machinegun',1,'tower_old_mg',w.players[0].id,cells[1],config);
 Object.assign(spikes,{range:1.75,intervalGameMs:1800,damage:47.25,effects:[{kind:'splash',magnitude:1,durationGameMs:0,radiusCells:1}]});Object.assign(mg,{range:4,intervalGameMs:250,damage:17.5,nextUpgrade:{...mg.nextUpgrade,cost:{coins:59,ore:2,medkits:0}}});
 w.towers.push(spikes,mg);for(const t of [spikes,mg])w.tdRuntime.attackDue.push({towerId:t.id,nextAttackDueGameMs:w.gameMs});
 const first=restoreWorldInfo(structuredClone(w),config);assert.equal(first.upgraded,true);
 const s=first.world.towers.find(t=>t.id==='tower_old_spikes'),m=first.world.towers.find(t=>t.id==='tower_old_mg');
 assert.deepEqual([s.range,s.intervalGameMs,s.damage],[.5,900,47.25]);assert.deepEqual(s.effects,[],'saved spikes lose their splash');
 assert.deepEqual([m.damage,m.nextUpgrade.cost.coins],[14,13]);
 assert.equal(restoreWorldInfo(structuredClone(first.world),config).upgraded,false,'a second load changes nothing');
});

// Rebalanced towers and the level-2/3 rules: the bleed, the mortar echo, the spikes entry shot, the trap aura and extension.
const quietAll=w=>{for(const d of w.tdRuntime.attackDue)d.nextAttackDueGameMs=1e9;};
const silence=(w,t)=>{w.tdRuntime.attackDue.find(d=>d.towerId===t.id).nextAttackDueGameMs=1e9;};
const stepN=(w,n)=>{for(let i=0;i<n;i++){w.gameMs+=50;stepTDCombat(w,{},config);}};
async function roadWorld(){const w=await tdWorld(5);planned(w);startAssault(w);pushOutSchedule(w);return {w,route:w.map.routes[0]};}
function placeTower(w,kind,level,cell,n){const t=towerFrom(kind,level,'tower_'+kind+'_'+n,w.players[0].id,cell,config);w.towers.push(t);w.tdRuntime.attackDue.push({towerId:t.id,nextAttackDueGameMs:w.gameMs});return t;}

test('the rebalanced catalog numbers are in config/game.json',()=>{
 const rows=JSON.parse(readFileSync('config/game.json','utf8')).catalogs.towers,rawOf=k=>rows.find(t=>t.kind===k);
 const costs=k=>rawOf(k).levels.filter(l=>l.upgradeCost).map(l=>[l.upgradeCost.coins,l.upgradeCost.ore]);
 assert.deepEqual(costs('frost'),[[28,1],[54,2]]);assert.deepEqual(costs('fire'),[[48,2],[96,3]]);assert.deepEqual(costs('machinegun'),[[13,1],[26,1]]);
 assert.deepEqual(costs('spikes'),[[15,1],[30,1]]);assert.deepEqual(costs('trap'),[[39,2],[78,2]]);assert.deepEqual(costs('ballista'),[[46,1],[91,3]]);
 assert.deepEqual(costs('mortar'),[[92,3],[180,5]]);assert.deepEqual(costs('arc'),[[32,1],[63,2]]);
 assert.deepEqual(rawOf('frost').levels.map(l=>[l.damage,l.intervalGameMs,l.rangeCells]),[[2,200,4],[2.7,180,4.25],[3.4,162,4.5]]);
 assert.deepEqual(rawOf('frost').levels[2].effects.map(x=>[x.kind,x.magnitude,x.durationGameMs,x.radiusCells]),[['frost-slow',0.5,3000,null],['splash',1,0,0.5]]);
 assert.deepEqual(rawOf('fire').levels.slice(1).map(l=>[l.effects.find(x=>x.kind==='splash').radiusCells,l.effects.find(x=>x.kind==='burn').magnitude]),[[1.75,11],[1.75,11]]);
 assert.equal(rawOf('fire').levels[2].effects.find(x=>x.kind==='burn').durationGameMs,5000);
 assert.deepEqual(rawOf('mortar').levels.slice(1).map(l=>l.effects.find(x=>x.kind==='splash').radiusCells),[2.75,2.75]);
});
// Expected to fail until the resolved catalog keeps each level's own effects (config.ts resolveCatalogs copies level 1's effects to every level).
test('the loaded catalog keeps each level\'s own effects, as config/game.json states them',()=>{
 const burn=lvl=>towerCfg('fire').levels[lvl-1].effects.find(x=>x.kind==='burn');
 assert.equal(burn(3).magnitude,11);assert.equal(burn(3).durationGameMs,5000);
 assert.equal(towerCfg('mortar').levels[2].effects.find(x=>x.kind==='splash').radiusCells,2.75);
 assert.equal(towerCfg('frost').levels[2].effects.length,2);
});

test('a level-3 fire tower stacks its burn on an enemy up to three shots and no further',async()=>{
 const {w,k}=await arena('fire',3);
 const e=standAt(w,'brute','f_t',k);e.hp=e.maxHp=1e9;
 fireOnce(w,400);
 const one=towerCfg('fire').levels[2].effects.find(x=>x.kind==='burn').magnitude,burns=w.tdRuntime.effects.filter(x=>x.kind==='burn'&&x.enemyId===e.id);
 assert.equal(burns.length,1,'one record per tower and enemy');
 assert.equal(burns[0].magnitude,3*one,'three shots deep and no deeper');
});

test('a level-3 mortar blast repeats a second later on whoever stands in its radius, and not before',async()=>{
 const {w,tower:t,k}=await arena('mortar',3);
 const e=standAt(w,'fighter','m_t',k);e.hp=e.maxHp=1e9;
 let n=0;while(!w.pendingShots?.some(s=>s.blastAt)&&n++<200){w.gameMs+=50;stepTDCombat(w,{},config);}
 assert.ok(w.pendingShots?.some(s=>s.blastAt),'the first shell queued an echo');
 quietAll(w);
 const queuedAt=w.gameMs,hp=e.hp,pending=w.pendingShots.find(s=>s.blastAt),echo=w.events.filter(x=>x.shot?.blast).at(-1);
 assert.ok(echo,'the echo is published as a shot event when it is queued');
 assert.equal(echo.kind,'shot');assert.equal(echo.gameMs,queuedAt);assert.equal(echo.sourceId,t.id);assert.equal(echo.targetId,null);
 assert.deepEqual(echo.position,pending.blastAt,'the event stands on the blast point');
 assert.deepEqual(echo.shot,{style:'mortar',impactGameMs:pending.impactGameMs,aims:[],blast:{at:pending.blastAt,radiusCells:2.75}},'it lands when the pending echo does, over the real radius');
 assert.equal(w.events.filter(x=>x.id===echo.id).length,1,'its id is its own');
 stepN(w,19);
 assert.equal(e.hp,hp,'nothing lands before the second blast');
 stepN(w,1);
 assert.equal(w.gameMs-queuedAt,1000,'the echo lands one second after the shell');
 assert.equal(hp-e.hp,t.damage,'and deals the shell damage');
});

test('a mortar echoes where it killed the entire group and hits an enemy arriving later',async()=>{
 const {w,tower:t,k}=await arena('mortar',3);
 const primary=standAt(w,'fighter','moving_primary',k,{hp:1,speedCellsPerGameSecond:1});
 stepN(w,1);quietAll(w);
 const launch=w.pendingShots.find(s=>s.sourceId===t.id);
 assert.equal(launch.primaryId,primary.id);
 stepN(w,10);
 const hit=w.events.find(e=>e.kind==='hit'&&e.targetId===primary.id);
 const echo=w.pendingShots.find(s=>s.blastAt);
 assert.equal(w.enemies.length,0);
 assert.notDeepEqual(hit.position,launch.aimAt,'the primary moved before impact');
 assert.deepEqual(echo.blastAt,hit.position);
 assert.deepEqual(w.events.find(e=>e.shot?.blast).shot.blast.at,hit.position);
 const newcomer=standAt(w,'fighter','newcomer',k-1,{hp:1000,maxHp:1000});
 stepN(w,19);
 assert.equal(newcomer.hp,1000);
 stepN(w,1);
 assert.equal(newcomer.hp,1000-t.damage);
});

test('a mortar uses the launch aim when its primary disappears, with a fallback for older saves',async()=>{
 for(const source of ['pending-shot','launch-event','legacy-without-aim']){
  const {w,tower:t,k}=await arena('mortar',3);
  const primary=standAt(w,'fighter','removed_primary',k);
  const survivor=standAt(w,'fighter','survivor',k-1,{hp:1000,maxHp:1000});
  stepN(w,1);quietAll(w);
  const launch=w.pendingShots.find(s=>s.sourceId===t.id);
  const aim=w.events.find(e=>e.kind==='shot'&&e.targetId===primary.id).shot.aims[0].position;
  if(source!=='pending-shot')delete launch.aimAt;
  if(source!=='launch-event')w.events=[];
  w.enemies=w.enemies.filter(e=>e.id!==primary.id);
  w.enemySchedule.find(e=>e.id===primary.id).outcome='admin-resolved';
  stepN(w,10);
  const expected=source==='legacy-without-aim'?survivor.position:aim;
  assert.deepEqual(w.pendingShots.find(s=>s.blastAt).blastAt,expected);
 }
});

test('a mortar uses its launch aim when another shell kills the primary earlier in the same step',async()=>{
 const {w,tower:t,k,route}=await arena('mortar',3);
 const primary=standAt(w,'fighter','moving_primary',k,{hp:1,speedCellsPerGameSecond:1});
 standAt(w,'fighter','survivor',k-1,{hp:1000,maxHp:1000});
 const cell=w.map.buildable.find(cell=>!sameCell(cell,t.cell)&&distance(centreOf(cell),centreOf(route.cells[k]))<5);
 const earlier=placeTower(w,'mortar',1,cell,1);
 earlier.id='earlier_shell';
 w.tdRuntime.attackDue.at(-1).towerId=earlier.id;
 stepN(w,1);quietAll(w);
 const launch=w.pendingShots.find(s=>s.sourceId===t.id);
 stepN(w,10);
 const hit=w.events.find(e=>e.kind==='hit'&&e.targetId===primary.id);
 assert.equal(hit.sourceId,earlier.id);
 assert.notDeepEqual(hit.position,launch.aimAt);
 assert.deepEqual(w.pendingShots.find(s=>s.blastAt).blastAt,launch.aimAt);
});

test('natural TD handoff waits for the last mortar shell, echo and visible burst',async()=>{
 const {gameplayDomains}=await moduleAt('src/application/gameplay.ts');
 const {ECHO_BURST_GAME_MS,INTERPOLATION_DELAY_MS}=await moduleAt('src/shared/shot-animation.ts');
 const {phaseCompletion}=gameplayDomains();
 for(const [level,removedInFlight] of [[3,false],[3,true],[1,false]]){
  const {w,k}=await arena('mortar',level);
  const runtime=w.tdRuntime;
  w.speed=5;
  // Finish all regular entries without moving their deadlines away from the frozen schedule.
  for(const [index,entry] of w.enemySchedule.entries()){
   entry.dueGameMs=(runtime.scheduleBaseGameMs??runtime.assaultStartedGameMs)+runtime.schedule[index].dueOffsetGameMs;
   entry.outcome='admin-resolved';
   w.stats.adminResolved++;
  }
  const primary=standAt(w,'fighter','last_primary',k,{hp:1});
  stepN(w,1);quietAll(w);
  const launch=w.pendingShots[0];
  if(removedInFlight){
   w.enemies=[];
   w.enemySchedule.find(e=>e.id===primary.id).outcome='admin-resolved';w.stats.adminResolved++;
   assert.equal(phaseCompletion(w,{},config),false,'the airborne shell still has an echo to queue');
  }
  stepN(w,10);
  assert.equal(w.enemies.length,0);
  if(level===3){
   const echo=w.pendingShots[0];
   assert.deepEqual(echo.blastAt,launch.aimAt);
   assert.equal(echo.impactGameMs-w.gameMs,1000);
   validateWorld(w,config);
   assert.equal(phaseCompletion(w,{},config),false,'the echo is pending');
   const announcement=w.events.find(e=>e.shot?.blast);
   const {shot,...event}=announcement;
   for(let i=0;i<config.publication.maxEvents+1;i++)pushEvent(w,{...event,id:'saturation_'+i,kind:'hit',targetId:primary.id,amount:1,style:'enemy-hit'});
   assert.equal(w.events.length,config.publication.maxEvents);
   assert.ok(w.events.some(e=>e.id===announcement.id),'the pending echo is still published after a full volley');
   stepN(w,19);
   w.gameMs+=50;
   assert.equal(stepTDCombat(w,{},config),true,'an empty detonation still triggers publication');
   assert.equal(w.pendingShots,undefined);
   if(removedInFlight)w.events=[]; // A full event ring can evict the echo event before handoff.
   validateWorld(w,config);
   const visibleSteps=(ECHO_BURST_GAME_MS+INTERPOLATION_DELAY_MS*w.speed)/50;
   stepN(w,visibleSteps-1);
   assert.equal(phaseCompletion(w,{},config),false,'the burst is still visible');
   stepN(w,1);
  }
  assert.equal(phaseCompletion(w,{},config),true);
  assert.equal(w.phase,'hero-defense');
 }
});

test('a level-2 spikes tower fires again when an enemy walks onto its cell, without touching its attack clock',async()=>{
 const {w,route}=await roadWorld(),index=8,t=placeTower(w,'spikes',2,route.cells[index],1);
 const walker=standAt(w,'runner','s_walk',index-1,{speedCellsPerGameSecond:4.25}),outside=standAt(w,'runner','s_outside',index+1);walker.hp=walker.maxHp=1e9;
 w.speed=5;
 silence(w,t);const clock=w.tdRuntime.attackDue.find(d=>d.towerId===t.id).nextAttackDueGameMs;
 let fired=false,n=0;
 while(walker.hp===walker.maxHp&&n++<6){w.gameMs+=50;fired=stepTDCombat(w,{},config)||fired;}
 assert.deepEqual({x:Math.floor(walker.position.x),y:Math.floor(walker.position.y)},t.cell);
 assert.equal(walker.hp,walker.maxHp-t.damage,'the entry hit lands even at high speed');
 assert.equal(w.pendingShots,undefined);
 assert.equal(outside.hp,outside.maxHp);
 assert.ok(fired,'the step reports that the tower fired');
 assert.equal(w.tdRuntime.attackDue.find(d=>d.towerId===t.id).nextAttackDueGameMs,clock,'the attack clock was not touched');
});

test('each simultaneous entry triggers spikes even if the first hit kills both entrants',async()=>{
 const {w,route}=await roadWorld(),index=8,t=placeTower(w,'spikes',2,route.cells[index],1);
 const occupant=standAt(w,'runner','s_occupant',index);
 occupant.hp=occupant.maxHp=1000;
 const arriving=['s_first','s_second'].map(id=>standAt(w,'runner',id,index-1,{hp:1,speedCellsPerGameSecond:4.25}));
 silence(w,t);stepN(w,3);
 assert.ok(arriving.every(enemy=>enemy.hp===0));
 assert.equal(occupant.hp,occupant.maxHp-2*t.damage);
});

test('a level-3 spikes hit leaves one bleed of five a second that fire resistance does not reduce',async()=>{
 const {w,route}=await roadWorld(),index=8;
 const first=placeTower(w,'spikes',3,route.cells[index],1),second=placeTower(w,'spikes',3,route.cells[index+1],2);
 const e=standAt(w,'ember-imp','b_t',index);e.hp=e.maxHp=1e9;
 let n=0;while(!w.tdRuntime.effects.some(x=>x.kind==='bleed')&&n++<100){w.gameMs+=50;stepTDCombat(w,{},config);}
 assert.ok(w.tdRuntime.effects.some(x=>x.kind==='bleed'),'the first hit leaves a bleed');
 silence(w,first);
 e.speedCellsPerGameSecond=1;stepN(w,20);e.speedCellsPerGameSecond=0;
 assert.ok(w.events.some(event=>event.kind==='hit'&&event.sourceId===second.id&&event.targetId===e.id),'the next spikes tower landed a hit');
 quietAll(w);
 assert.equal(w.tdRuntime.effects.filter(x=>x.kind==='bleed'&&x.enemyId===e.id).length,1,'the second spikes tower adds no second bleed');
 const hp=e.hp;stepN(w,40);
 assert.ok(Math.abs((hp-e.hp)-10)<1e-6,'five hit points a second for two seconds, got '+(hp-e.hp));
 const bleed=w.tdRuntime.effects.find(x=>x.kind==='bleed'&&x.enemyId===e.id);
 assert.deepEqual(e.effects,[{kind:'bleed',magnitude:5,remainingGameMs:bleed.expiresGameMs-w.gameMs}],'the public mirror shows the bleed: five a second, until the far expiry');
});

test('a bleed does not pause a troll\'s regeneration',async()=>{
 const {w,route}=await roadWorld(),index=8,t=placeTower(w,'spikes',3,route.cells[index],1);
 const troll=standAt(w,'moss-troll','b_troll',index);troll.hp=troll.maxHp-200;
 silence(w,t);const h0=troll.hp;stepN(w,40);const regen=troll.hp-h0;
 assert.ok(regen>0,'the troll regenerates on its own');
 w.tdRuntime.attackDue.find(d=>d.towerId===t.id).nextAttackDueGameMs=w.gameMs;
 let n=0;while(!w.tdRuntime.effects.some(x=>x.kind==='bleed')&&n++<100){w.gameMs+=50;stepTDCombat(w,{},config);}
 assert.ok(troll.effects.some(x=>x.kind==='bleed')&&!troll.effects.some(x=>x.kind==='burn'),'the troll shows a bleed and no burn');
 silence(w,t);const h1=troll.hp;stepN(w,40);
 assert.ok(Math.abs((troll.hp-h1)-(regen-10))<0.05,'regeneration goes on under the bleed: '+(troll.hp-h1)+' vs '+(regen-10));
});

test('all trap levels continuously slow every monster on their cell without firing or dealing damage',async()=>{
 for(const level of [1,2,3]){
  const {w,route}=await roadWorld(),index=8,segments=route.cells.length-1,t=placeTower(w,'trap',level,route.cells[index],1);
  const center=standAt(w,'brute','t_center',index);
  const inside=standAt(w,'brute','t_inside',index,{routeProgress:(index+.49)/segments});
  const outside=standAt(w,'brute','t_outside',index,{routeProgress:(index+.51)/segments});
  w.tdRuntime.effects.push({enemyId:outside.id,kind:'slow',effectKind:'snare',sourceTowerId:t.id,magnitude:.5,createdGameMs:w.gameMs,lastIntegratedGameMs:w.gameMs,expiresGameMs:w.gameMs+1500});
  w.pendingShots=[{sourceId:t.id,style:'trap',towerLevel:level,damage:99,firedGameMs:w.gameMs,impactGameMs:w.gameMs+50,targetIds:[center.id,outside.id]}];
  for(let step=0;step<40;step++){
   stepN(w,1);
   for(const enemy of [center,inside])assert.equal(enemy.effects.find(effect=>effect.kind==='slow')?.magnitude,.5);
   assert.deepEqual(outside.effects,[]);
  }
  for(const enemy of [center,inside,outside])assert.equal(enemy.hp,enemy.maxHp);
  assert.equal(w.stats.damage,0);
  assert.equal(w.pendingShots,undefined);
  assert.ok(!w.events.some(event=>event.sourceId===t.id&&['shot','hit'].includes(event.kind)));
 }
});

test('a trap slows a monster in the same step a pending shot removes its jammer',async()=>{
 const {w,route}=await roadWorld(),index=8,t=placeTower(w,'trap',1,route.cells[index],1);
 const gun=placeTower(w,'machinegun',1,w.map.buildable[0],2);
 const resident=standAt(w,'brute','t_resident',index),jammer=standAt(w,'fog-wisp','t_jammer',index,{hp:1});
 silence(w,gun);
 w.gameMs+=50;
 for(let i=0;i<160&&!abilities.towerSuppression(w,config,t.cell).jammed;i++)w.gameMs+=50;
 assert.ok(abilities.towerSuppression(w,config,t.cell).jammed);
 w.pendingShots=[{sourceId:gun.id,style:'machinegun',towerLevel:1,damage:100,firedGameMs:w.gameMs-50,impactGameMs:w.gameMs,targetIds:[jammer.id]}];
 stepTDCombat(w,{},config);
 assert.equal(jammer.hp,0);
 assert.equal(resident.effects.find(effect=>effect.kind==='slow')?.magnitude,.5);
});

test("a level-3 trap periodically extends other towers' effects on every enemy on its cell",async()=>{
 const {w,route}=await roadWorld(),k=8;placeTower(w,'trap',3,route.cells[k],1);
 const first=standAt(w,'brute','t_first',k),second=standAt(w,'brute','t_second',k),outside=standAt(w,'brute','t_outside',k+1);
 const now=w.gameMs;for(const enemy of [first,second,outside])w.tdRuntime.effects.push({enemyId:enemy.id,kind:'burn',effectKind:'burn',sourceTowerId:'tower_other_fire',magnitude:7,createdGameMs:now,lastIntegratedGameMs:now,expiresGameMs:now+3000});
 const slow={enemyId:second.id,kind:'slow',effectKind:'frost-slow',sourceTowerId:'tower_other_frost',magnitude:.3,createdGameMs:now,lastIntegratedGameMs:now,expiresGameMs:now+3000};
 w.tdRuntime.effects.push(slow);
 const burn=enemy=>w.tdRuntime.effects.find(effect=>effect.kind==='burn'&&effect.enemyId===enemy.id);
 stepN(w,19);
 assert.deepEqual([first,second,outside].map(enemy=>burn(enemy).expiresGameMs-now),[5000,5000,3000]);
 assert.equal(slow.expiresGameMs,now+5000);
 stepN(w,6);
 assert.deepEqual([first,second,outside].map(enemy=>burn(enemy).expiresGameMs-now),[7000,7000,3000]);
 assert.equal(slow.expiresGameMs,now+7000);
 assert.equal(burn(first).createdGameMs,now,'its start is untouched');
});

test('a level-3 frost shot slows the enemy it hits and every other enemy within half a cell',async()=>{
 const {w,k,route}=await arena('frost',3);
 const a=standAt(w,'brute','fr_a',k),b=adminEnemy(w,'brute','fr_b',route.cells[k],{speedCellsPerGameSecond:0,routeProgress:k/(route.cells.length-1)});
 for(const x of [a,b])x.hp=x.maxHp=1e9;
 fireOnce(w,40);
 for(const x of [a,b])assert.equal(x.effects.find(y=>y.kind==='slow')?.magnitude,0.5,x.id+' is slowed by the level-3 frost');
});

test('a world with a bleed and a mortar echo pending validates and survives a save and restore',async()=>{
 const {restoreWorldInfo}=await moduleAt('src/domain/state.ts');
 // Not arena(): pushOutSchedule breaks the schedule identity that validateWorld checks, so the world stays on its own schedule here.
 const w=await tdWorld(5);planned(w);startAssault(w);
 const route=w.map.routes[0],e=standAt(w,'brute','rt',10);e.hp=e.maxHp=1e9;
 const at=centreOf(route.cells[10]),cell=w.map.buildable.find(c=>distance(centreOf(c),at)<=5&&!w.map.routes.some(r=>r.cells.some(x=>sameCell(x,c))));
 const mortar=placeTower(w,'mortar',3,cell,1),spikes=placeTower(w,'spikes',3,route.cells[7],2);
 w.tdRuntime.effects.push({enemyId:e.id,kind:'bleed',effectKind:'bleed',sourceTowerId:spikes.id,magnitude:5,createdGameMs:w.gameMs,lastIntegratedGameMs:w.gameMs,expiresGameMs:w.gameMs+3600000});
 stepN(w,1);
 const launch=w.pendingShots.find(s=>s.sourceId===mortar.id);
 assert.ok(launch.aimAt);
 validateWorld(w,config);
 const inFlight=restoreWorldInfo(structuredClone(w),config).world;
 assert.deepEqual(inFlight.pendingShots.find(s=>s.sourceId===mortar.id).aimAt,launch.aimAt,'the fallback aim survives the round trip');
 let n=0;while(!w.pendingShots?.some(s=>s.blastAt)&&n++<200){w.gameMs+=50;stepTDCombat(w,{},config);}
 assert.ok(w.pendingShots?.some(s=>s.blastAt),'an echo is pending');
 validateWorld(w,config);
 const restored=restoreWorldInfo(structuredClone(w),config).world;validateWorld(restored,config);
 assert.ok(restored.pendingShots.some(s=>s.blastAt&&s.sourceId===mortar.id),'the echo survives the round trip');
 assert.ok(restored.tdRuntime.effects.some(x=>x.kind==='bleed'&&x.enemyId===e.id&&x.effectKind==='bleed'),'and so does the bleed');
 assert.ok(restored.enemies.find(x=>x.id===e.id).effects.some(x=>x.kind==='bleed'),'with the bleed in its public mirror');
 assert.ok(w.events.some(x=>x.shot?.blast),'the echo event is in the validated world');
 // A mirror that drops the bleed does not validate; a world saved before the bleed was mirrored is mended on restore.
 const hidden=structuredClone(w);hidden.enemies.find(x=>x.id===e.id).effects=hidden.enemies.find(x=>x.id===e.id).effects.filter(x=>x.kind!=='bleed');
 assert.throws(()=>validateWorld(hidden,config));
 const mended=restoreWorldInfo(hidden,config);assert.equal(mended.upgraded,true);
 assert.deepEqual(mended.world.enemies.find(x=>x.id===e.id).effects,w.enemies.find(x=>x.id===e.id).effects,'the restore rebuilds the mirror with the bleed');
});

test('a public snapshot with a bleeding enemy and a pending mortar echo passes the browser validator',async()=>{
 const {isPublicSnapshot}=await moduleAt('src/shared/validation.ts');
 const {w,tower:t,k}=await arena('mortar',3);
 const e=standAt(w,'fighter','pv_t',k);e.hp=e.maxHp=1e9;
 const now=w.gameMs;w.tdRuntime.effects.push({enemyId:e.id,kind:'bleed',effectKind:'bleed',sourceTowerId:t.id,magnitude:5,createdGameMs:now,lastIntegratedGameMs:now,expiresGameMs:now+3600000});
 let n=0;while(!w.pendingShots?.some(s=>s.blastAt)&&n++<200){w.gameMs+=50;stepTDCombat(w,{},config);}
 const snapshot={schemaVersion:1,sessionEpoch:'pv',seq:1,serverWallMs:w.lastObservedWallMs,gameMs:w.gameMs,fixedStepMs:50,speed:1,paused:false,pauseReasons:[],testMode:true,run:{id:w.runId,wave:w.wave,waveId:w.waveId,phase:w.phase,phaseId:w.phaseId,phaseRemainingGameMs:null,phaseElapsedGameMs:w.gameMs-w.phaseStartedGameMs,leaksPending:0},map:w.map,walls:w.walls,core:w.core,players:[],enemies:w.enemies,towers:w.towers,forts:w.forts,bags:[],difficulty:w.difficulty,stats:w.stats,events:w.events.slice(-200),recentWaves:w.recentWaves,catalogs:config.catalogs};
 assert.ok(e.effects.some(x=>x.kind==='bleed'));assert.ok(snapshot.events.some(x=>x.shot?.blast));
 assert.equal(isPublicSnapshot(structuredClone(snapshot)),true);
 const late=structuredClone(snapshot),echo=late.events.find(x=>x.shot?.blast);echo.shot.impactGameMs=echo.gameMs+1050;
 assert.equal(isPublicSnapshot(late),false,'an echo may not lead by more than one second');
 const aimed=structuredClone(snapshot);aimed.events.find(x=>x.shot?.blast).shot.style='rifle';
 assert.equal(isPublicSnapshot(aimed),false,'only a mortar publishes a blast');
 const shell=structuredClone(snapshot),normal=shell.events.find(x=>x.shot&&!x.shot.blast);normal.shot.impactGameMs=normal.gameMs+550;
 assert.equal(isPublicSnapshot(shell),false,'an ordinary shell keeps the 500 ms lead limit');
});

// Flying monsters ignore spikes; bone knights and stone golems do not bleed (config flags `flying` and `bleedImmune`).
test('the catalog marks the flying monsters and the bleed-immune ones',()=>{
 const flagged=flag=>config.combat.enemies.filter(e=>e[flag]===true).map(e=>e.kind).sort();
 assert.deepEqual(flagged('flying'),['boss-dragon','fog-wisp','gnat-swarm','lull-moth','wraith']);
 assert.deepEqual(flagged('bleedImmune'),['bone-knight','boss-colossus','earth-golem']);
});

test('flying monsters neither trigger the spikes entry hit nor take any spikes hit',async()=>{
 const {w,route}=await roadWorld(),index=8,t=placeTower(w,'spikes',2,route.cells[index],1);
 const ground=standAt(w,'runner','s_ground',index),flyer=standAt(w,'gnat-swarm','s_flyer',index);ground.hp=ground.maxHp=1e9;flyer.hp=flyer.maxHp=1e9;
 const walker=standAt(w,'wraith','s_wraith',index-1,{speedCellsPerGameSecond:4.25});walker.hp=walker.maxHp=1e9;
 silence(w,t);stepN(w,3);
 assert.deepEqual({x:Math.floor(walker.position.x),y:Math.floor(walker.position.y)},t.cell,'the flyer walked onto the spikes cell');
 assert.equal(ground.hp,ground.maxHp,'a flyer stepping on the cell fires no entry hit');
 assert.equal(walker.hp,walker.maxHp);
 w.tdRuntime.attackDue.find(d=>d.towerId===t.id).nextAttackDueGameMs=w.gameMs;
 stepN(w,1);
 assert.equal(ground.hp,ground.maxHp-t.damage,'the timed hit lands on the ground monster');
 assert.equal(flyer.hp,flyer.maxHp);assert.equal(walker.hp,walker.maxHp,'and spares every flyer on the cell');
 assert.ok(!w.tdRuntime.effects.some(x=>x.kind==='bleed'&&(x.enemyId===flyer.id||x.enemyId===walker.id)));
});

test('spikes with only flyers on their cell do not fire and keep their attack clock',async()=>{
 const {w,route}=await roadWorld(),index=8,t=placeTower(w,'spikes',3,route.cells[index],1);
 const flyers=['gnat-swarm','wraith','gnat-swarm'].map((kind,i)=>{const e=standAt(w,kind,'s_fly'+i,index);e.hp=e.maxHp=1e9;return e;});
 const due=w.tdRuntime.attackDue.find(d=>d.towerId===t.id).nextAttackDueGameMs;
 stepN(w,10);
 assert.ok(flyers.every(e=>e.hp===e.maxHp),'no flyer is touched');
 assert.ok(!w.events.some(event=>event.shot?.style==='spikes'||event.sourceId===t.id&&event.kind==='hit'),'the tower shows no shot');
 assert.equal(w.tdRuntime.attackDue.find(d=>d.towerId===t.id).nextAttackDueGameMs,due,'the clock waits for a ground target');
});

test('a pending spikes shot from an older checkpoint skips a flyer on its cell',async()=>{
 const {w,route}=await roadWorld(),index=8,t=placeTower(w,'spikes',1,route.cells[index],1);
 const flyer=standAt(w,'gnat-swarm','s_old_flyer',index),ground=standAt(w,'fighter','s_old_ground',index);
 silence(w,t);
 w.pendingShots=[{sourceId:t.id,style:'spikes',towerLevel:1,damage:t.damage,firedGameMs:w.gameMs,impactGameMs:w.gameMs+50,targetIds:[flyer.id,ground.id]}];
 stepN(w,1);
 assert.equal(flyer.hp,flyer.maxHp);assert.ok(ground.hp<ground.maxHp);
});

test('bone knights and stone golems never bleed, other monsters still do',async()=>{
 for(const kind of ['bone-knight','earth-golem','boss-colossus','brute']){
  const {w,route}=await roadWorld(),index=8,t=placeTower(w,'spikes',3,route.cells[index],1);
  const e=standAt(w,kind,'b_'+kind,index);e.hp=e.maxHp=1e9;
  stepN(w,6);
  assert.ok(w.events.some(event=>event.kind==='hit'&&event.sourceId===t.id&&event.targetId===e.id),kind+' is still hit by the spikes');
  assert.equal(w.tdRuntime.effects.some(x=>x.kind==='bleed'&&x.enemyId===e.id),kind==='brute',kind+(kind==='brute'?' bleeds':' does not bleed'));
  assert.equal(e.effects.some(x=>x.kind==='bleed'),kind==='brute');
 }
});

test('a bleed saved on a bleed-immune monster ends on the next step',async()=>{
 const {w,route}=await roadWorld(),index=8,t=placeTower(w,'spikes',3,route.cells[index],1);
 const e=standAt(w,'bone-knight','b_old',index);e.hp=e.maxHp=1e9;silence(w,t);
 w.tdRuntime.effects.push({enemyId:e.id,kind:'bleed',effectKind:'bleed',sourceTowerId:t.id,magnitude:5,createdGameMs:w.gameMs,lastIntegratedGameMs:w.gameMs,expiresGameMs:w.gameMs+3600000});
 stepN(w,10);
 assert.ok(!w.tdRuntime.effects.some(x=>x.kind==='bleed'&&x.enemyId===e.id),'the record is gone');
 assert.equal(e.hp,e.maxHp,'and it dealt no damage');assert.deepEqual(e.effects,[]);
});
