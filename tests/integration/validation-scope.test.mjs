import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {moduleAt} from '../helpers.mjs';
import {frameWorld} from '../frame-world.mjs';

// Perf-R R1: one validation scope per outermost check. The walker is compared with a verbatim copy of the pre-R1 walker,
// so verdicts (not only timings) are pinned: depth limit 40, limiter-supplied array limits, DAG sharing and string code points.
const V=await moduleAt('src/shared/validation.ts');
const {validateWorld}=await moduleAt('src/domain/state.ts');
const {generateCamp}=await moduleAt('src/domain/map.ts');
const {loadGameConfig}=await moduleAt('src/domain/config.ts');
const config=loadGameConfig(JSON.parse(readFileSync('config/game.json','utf8')));
const limiter=path=>path.length===2&&path[0]==='tdRuntime'&&path[1]==='effects'?20001:undefined;
const worldLimiter=path=>path.length===2&&path[0]==='tdRuntime'&&path[1]==='effects'?20000:path.length===2&&path[0]==='tdBaseline'&&path[1]==='terminalOutcomes'?250:undefined;

// Reference: the pre-R1 walker, copied verbatim (no scope, no path cache, no memo).
function refSafeObject(input,depth=0,arrayLimitForPath,path=[]){try{
 if(depth>40)return false;
 if(typeof input==='number')return Number.isFinite(input);
 if(input===null||typeof input==='boolean'||typeof input==='string')return true;
 if(Array.isArray(input)){const max=arrayLimitForPath?.(path)??20000;if(input.length>max||Object.getPrototypeOf(input)!==Array.prototype||Reflect.ownKeys(input).length!==input.length+1)return false;for(let i=0;i<input.length;i++){const d=Object.getOwnPropertyDescriptor(input,String(i));if(d===undefined||d.enumerable!==true||!Object.hasOwn(d,'value')||!refSafeObject(d.value,depth+1,arrayLimitForPath,[...path,i]))return false;}return true;}
 if(typeof input!=='object'||Object.getPrototypeOf(input)!==Object.prototype)return false;
 return Reflect.ownKeys(input).every(k=>{const d=Object.getOwnPropertyDescriptor(input,k);return typeof k==='string'&&!['__proto__','constructor','prototype'].includes(k)&&d!==undefined&&d.enumerable===true&&Object.hasOwn(d,'value')&&refSafeObject(d.value,depth+1,arrayLimitForPath,[...path,k]);});
}catch{return false;}}
const refString=(max=256,min=1)=>v=>typeof v==='string'&&[...v].length>=min&&[...v].length<=max&&!/[\u0000-\u001f\u007f]/u.test(v);

function chain(depth,leaf){let node=leaf;for(let i=0;i<depth;i++)node={n:node};return node;}

test('a 20001-entry tdRuntime.effects array is accepted only through its limiter',()=>{
 const world={tdRuntime:{effects:new Array(20001).fill(0)}};
 assert.equal(V.safeObject(world,0,limiter),true);
 assert.equal(refSafeObject(world,0,limiter),true);
 assert.equal(V.safeObject(world),false);
 assert.equal(refSafeObject(world),false);
 assert.equal(V.exact(world,{tdRuntime:()=>true},{},limiter),true);
 assert.equal(V.exact(world,{tdRuntime:()=>true}),false);
});

test('a shared node is judged by its deepest use, in either order',()=>{
 const shared={a:{b:1}};
 const shallowFirst={shallow:shared,deep:chain(38,shared)};
 const deepFirst={deep:chain(38,shared),shallow:shared};
 for(const root of [shallowFirst,deepFirst]){
  assert.equal(refSafeObject(root),false);
  assert.equal(V.safeObject(root),false);
  assert.equal(V.exact(root,{shallow:()=>true,deep:()=>true}),false);
 }
 const small={a:1};
 const ok={p:small,q:chain(38,small)};
 assert.equal(refSafeObject(ok),true);
 assert.equal(V.safeObject(ok),true);
});

test('a scope does not survive its outermost call',()=>{
 const node={v:1};const holder={n:node};
 assert.equal(V.safeObject(holder),true);
 assert.equal(V.exact(holder,{n:()=>true}),true);
 node.v=NaN;
 assert.equal(V.safeObject(holder),false);
 assert.equal(V.exact(holder,{n:()=>true}),false);
});

test('string counts code points: a surrogate pair is one, a lone surrogate is one',()=>{
 assert.equal(V.string(1)('😀'),true);
 assert.equal(V.string(1)('\ud800\ud800'),false);
 assert.equal(V.string(256)('😀'.repeat(256)),true);
 assert.equal(V.string(256)('😀'.repeat(257)),false);
 const samples=['','a','я','😀','\ud800','\udc00x','a😀\ud800','x'.repeat(256),'😀'.repeat(256),'😀'.repeat(257),'\u0001'];
 for(const v of samples)for(const [max,min] of [[256,1],[64,1],[1,1],[256,0],[3,2]])assert.equal(V.string(max,min)(v),refString(max,min)(v),JSON.stringify(v));
});

// Differential check over mutated worlds: each mutation is judged by the new and the reference walker.
const hero=(id,name,cell)=>({id,name,level:1,xp:0,skills:{shooting:0,endurance:0,medicine:0},hp:100,maxHp:100,role:'defense',resources:{coins:160,ore:4,medkits:1},joined:true,deployed:true,manualPassive:false,lastEngagementWallMs:1000,position:{x:cell.x+.5,y:cell.y+.5},anchor:{...cell},defenseAnchor:{...cell},motionEpoch:0,task:null});
const item=(id,ownerId,catalogId,location)=>({id,ownerId,catalogId,condition:100,starter:false,location});
function baseWorld(){
 const map=generateCamp('map_scope_test',config),[a,b]=map.walkable;assert.ok(a&&b);
 const w=frameWorld({stateVersion:1,gameMs:0,lastObservedWallMs:1000,speed:1,testMode:true,runId:'run_scope_test',waveId:'wave_scope_test',phaseId:'phase_scope_prep',map,items:[],starterGrants:[],players:[hero('p_a','Alpha',a),hero('p_b','Bravo',b)]},config);
 w.phase='hero-defense';w.phaseId='phase_scope_hd';w.phaseStartedGameMs=0;w.phaseDueGameMs=null;
 w.items=[item('item_gun_a','p_a','pistol',{kind:'equipped',playerId:'p_a',slot:'weapon'}),item('item_gun_b','p_b','pistol',{kind:'equipped',playerId:'p_b',slot:'weapon'})];
 validateWorld(w,config);return w;
}
const bad=[()=>NaN,()=>Infinity,()=>undefined,()=>({}),()=>[],()=>'x',()=>-1,()=>1e15,()=>1.5,()=>null,()=>true,()=>'\u0001',()=>'\ud800',()=>Object.create(null),()=>{const o={};Object.defineProperty(o,'g',{get(){return 1;},enumerable:true});return o;},()=>new Array(20001).fill(0),()=>({extra:1}),()=>chain(41,1)];
function nodes(v,path=[],out=[]){out.push(path);if(v&&typeof v==='object')for(const k of Object.keys(v))nodes(v[k],[...path,Array.isArray(v)?Number(k):k],out);return out;}

test('mutated worlds get the same verdict from the new and the reference walker',()=>{
 const base=baseWorld();assert.equal(V.safeObject(base,0,worldLimiter),true);
 let seed=20260501;const rnd=n=>{seed=(seed+0x6D2B79F5)|0;let t=Math.imul(seed^(seed>>>15),1|seed);t=(t+Math.imul(t^(t>>>7),61|t))^t;return ((t^(t>>>14))>>>0)%n;};
 const all=nodes(base);let cases=0,diff=[];
 for(let i=0;i<400;i++){
  const w=structuredClone(base);const path=all[rnd(all.length)];if(path.length===0)continue;
  let parent=w;for(const k of path.slice(0,-1))parent=parent[k];const key=path.at(-1);const fn=bad[rnd(bad.length)];
  if(rnd(4)===0&&Array.isArray(parent)===false&&parent&&typeof parent==='object'&&Object.keys(parent).length)delete parent[key];else parent[key]=fn();
  if(rnd(10)===0&&w.enemies.length>1)w.enemies[1]=w.enemies[0];
  cases++;
  const a=V.safeObject(w,0,worldLimiter),b=refSafeObject(w,0,worldLimiter);
  const c=V.safeObject(w),d=refSafeObject(w);
  if(a!==b||c!==d)diff.push({path:path.join('.'),a,b,c,d});
 }
 assert.ok(cases>=300);
 assert.deepEqual(diff,[]);
});
