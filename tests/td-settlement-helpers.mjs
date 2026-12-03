import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {fixture,moduleAt,commitWorld} from './helpers.mjs';

const {loadGameConfig}=await moduleAt('src/domain/config.ts');
const {SQLiteStore}=await moduleAt('src/infrastructure/sqlite-store.ts');
const {createEngine}=await moduleAt('src/application/engine.ts');
const {gameplayDomains}=await moduleAt('src/application/gameplay.ts');
const raw=JSON.parse(readFileSync('config/game.json','utf8'));

export const tdModules=await Promise.all([
 moduleAt('src/domain/td.ts'),moduleAt('src/domain/state.ts'),moduleAt('src/domain/map.ts'),
 moduleAt('src/domain/td-schedule.ts'),moduleAt('src/application/projection.ts')
]);
export const [td,state,map,schedule,projection]=tdModules;
export const domains=gameplayDomains;
export const configFor=({enemies=1,activeLimit=10}={})=>{
 const config=loadGameConfig(structuredClone(raw));
 config.phases.preparationGameMs=50;config.phases.tdBuildGameMs=50;
 config.limits.maxJoined=activeLimit;
 if(enemies!==undefined){Object.assign(config.difficulty,{baseBudget:enemies,waveGrowth:0,playerGrowth:0,powerMin:1,powerMax:1,minWaveIncrease:0,mixVarietyGrowth:0,enemyHpGrowth:0,enemyDamageGrowth:0,enemySpeedGrowth:0});for(const entry of config.combat.enemies)entry.threatCost=1;}
 return config;
};

export async function tdHarness({players=1,enemies=1,activeLimit=10}={}){
 const config=configFor({enemies,activeLimit}),directory=fixture(),file=join(directory,'settlement.sqlite');
 let wall=1_000_000,mono=0,store=new SQLiteStore(file),engine=await createEngine({store,config,clock:{wallNow:()=>wall,monotonicNow:()=>mono},testMode:true,domains:gameplayDomains()});
 const advance=async(steps=1)=>{for(let i=0;i<steps;i++){wall+=50;mono+=50;await engine.advance(wall,mono);}};
 const command=async(command,actor)=>engine.dispatch({kind:'simulator',actorId:'sim:'+actor,commandId:'sim:td-settle-'+actor+'-'+Math.trunc(wall),receivedWallMs:wall},command);
 for(let i=0;i<players;i++){const reply=await command({type:'join',displayName:'Settlement '+i},'join-'+i);assert.equal(reply.ok,true,JSON.stringify(reply));}
 await engine.advance(wall,mono); // establish the clock sample only after joins have activated the phase clock
 await advance();
 const baseline=structuredClone(store.load().checkpoint.world);
 try{
  assert.equal(baseline.phase,'td-build');assert.ok(baseline.tdBaseline,'phase entry committed a baseline');
  // T1 (8.3a): the td-baseline ledger row is gone; its world equivalent is the committed world.tdBaseline marker asserted above.
 }catch(error){await engine.close();store.close();throw error;}
 return {config,directory,file,get store(){return store;},get engine(){return engine;},get wall(){return wall;},get mono(){return mono;},baseline,advance,command,
  async restart(){await engine.close();store.close();store=new SQLiteStore(file);engine=await createEngine({store,config,clock:{wallNow:()=>wall,monotonicNow:()=>mono},testMode:true,domains:gameplayDomains()});await engine.advance(wall,mono);return store.load().checkpoint.world;},
  async commitWorld(world){await engine.close();store.close();store=new SQLiteStore(file);const loaded=store.load();commitWorld(store,world,{expectedRevision:loaded.checkpoint.revision});store.save('stage');store.close();store=new SQLiteStore(file);engine=await createEngine({store,config,clock:{wallNow:()=>wall,monotonicNow:()=>mono},testMode:true,domains:gameplayDomains()});await engine.advance(wall,mono);},
  async close(){await engine.close();store.close();}};
}

export function makeEnemy(world,config,index,{hp=1,routeProgress=0}={}){
 const frozen=world.tdRuntime.schedule[index],scheduled=world.enemySchedule.find(entry=>entry.id===frozen.id),definition=config.combat.enemies.find(entry=>entry.kind===frozen.kind),route=world.map.routes.find(entry=>entry.id===frozen.routeId);
 assert.ok(frozen&&scheduled&&definition&&route);
 scheduled.outcome='active';
 return {id:frozen.id,kind:frozen.kind,position:{x:route.spawn.x+.5,y:route.spawn.y+.5},hp,maxHp:definition.hp,routeId:route.id,damage:definition.damage,speedCellsPerGameSecond:definition.speed,attackIntervalGameMs:definition.intervalGameMs,attackRangeCells:definition.range,resistances:[{kind:'ballistic-damage',reductionRatio:definition.ballisticResistance},{kind:'frost-damage',reductionRatio:definition.frostResistance},{kind:'frost-slow',reductionRatio:definition.slowResistance}],routeProgress,targetId:null,effects:[]};
}
export function enterDirectAssault(world){world.phase='td-assault';world.phaseId='phase_test_'+world.tdRuntime.scheduleIdentity;world.phaseStartedGameMs=world.gameMs;world.phaseDueGameMs=null;td.beginTDAssault(world);}
export function makeTower(world,config,index,{damage=10_000,kind='machinegun'}={}){
 const definition=config.catalogs.towers.find(entry=>entry.kind===kind).levels[0],id='tower_settle_'+index,cell=world.map.buildable[index%world.map.buildable.length];
 const tower={id,ownerId:world.players[0].id,kind,cell:{...cell},level:1,range:Math.max(definition.rangeCells,100),damage,intervalGameMs:50,constructionRemainingGameMs:null,upgradeRemainingGameMs:null,effects:structuredClone(definition.effects),nextUpgrade:null};
 world.towers.push(tower);world.tdRuntime.attackDue.push({towerId:id,nextAttackDueGameMs:world.gameMs});return tower;
}
export function awardPoolOracle(pool,playerIds,cursor){
 const sorted=[...playerIds].sort((a,b)=>a<b?-1:a>b?1:0),amounts=new Map(sorted.map(id=>[id,0]));
 if(!sorted.length)return {shares:[],cursor:cursor%2520};
 for(let coin=0;coin<pool;coin++){const recipient=sorted[(cursor+coin)%sorted.length];amounts.set(recipient,amounts.get(recipient)+1);}
 return {shares:sorted.map(playerId=>({playerId,amount:amounts.get(playerId)})),cursor:(cursor+pool%sorted.length)%2520};
}
