import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {moduleAt} from '../helpers.mjs';
const maps=await moduleAt('src/domain/map.ts'),{loadGameConfig}=await moduleAt('src/domain/config.ts');
const config=loadGameConfig(JSON.parse(readFileSync('config/game.json','utf8')));
const key=c=>c.x+','+c.y;
function oracle(map){
 assert.ok(map.routes.length>=1&&map.routes.length<=3);const seen=new Set([key(map.entryCells[0])]),queue=[map.entryCells[0]];
 for(let i=0;i<queue.length;i++){const c=queue[i];for(const n of [{x:c.x+1,y:c.y},{x:c.x-1,y:c.y},{x:c.x,y:c.y+1},{x:c.x,y:c.y-1}])if(n.x>=0&&n.y>=0&&n.x<map.width&&n.y<map.height&&!['water','blocked'].includes(map.terrain[n.y*map.width+n.x])&&!seen.has(key(n))){seen.add(key(n));queue.push(n);}}
 assert.ok(seen.has(key(map.entryCells[0])));assert.ok(map.routes.every(r=>r.cells.every(c=>seen.has(key(c)))));
 const routes=new Set(),endpoints=new Set();for(const r of map.routes){assert.ok(r.cells.length>=Math.max(18,Math.ceil(config.maps.routeLengthMin*map.width-1e-9))&&r.cells.length<=Math.floor(config.maps.routeLengthMax*map.width+1e-9),'U3 route length band');assert.equal(new Set(r.cells.map(key)).size,r.cells.length);assert.deepEqual(r.spawn,r.cells[0]);assert.deepEqual(r.finish,r.cells.at(-1));assert.notDeepEqual(r.spawn,r.finish);for(const c of [r.spawn,r.finish])assert.ok(c.x===0||c.y===0||c.x===map.width-1||c.y===map.height-1,'route endpoint lies on edge');for(const endpoint of [key(r.spawn),key(r.finish)]){assert.ok(!endpoints.has(endpoint),'route endpoints are distinct');endpoints.add(endpoint);}for(let i=0;i<r.cells.length;i++){const c=r.cells[i];assert.ok(c.x>=0&&c.y>=0&&c.x<map.width&&c.y<map.height,'route cell is in bounds');assert.equal(map.terrain[c.y*map.width+c.x],'road');if(i)assert.equal(Math.abs(c.x-r.cells[i-1].x)+Math.abs(c.y-r.cells[i-1].y),1);routes.add(key(c));}}
 assert.ok(map.buildable.length>=18);for(const c of map.buildable){assert.ok(seen.has(key(c)));assert.ok(!routes.has(key(c)));assert.notEqual(map.terrain[c.y*map.width+c.x],'road');}
 for(const r of map.routes){const interior=r.cells.slice(1,-1),covered=interior.filter(c=>[{x:c.x+1,y:c.y},{x:c.x-1,y:c.y},{x:c.x,y:c.y+1},{x:c.x,y:c.y-1}].some(n=>map.buildable.some(b=>key(b)===key(n)))).length;assert.ok(covered/interior.length>=.4);}
}
test('independent oracle validates 1000 consecutive default layouts for routes, edge endpoints, reachability and safe build geometry',()=>{let previous;for(let i=0;i<1000;i++){const map=maps.generateTDMap('oracle-default-'+i,config,previous);maps.validateMap(map);oracle(map);assert.deepEqual(maps.generateTDMap('oracle-default-'+i,config,previous),map);assert.notEqual(map.fingerprint,previous);previous=map.fingerprint;}});
test('v2 generation has independent legal geometry, deterministic replay and consecutive semantic diversity at all boundary dimensions',()=>{
 for(const [width,height] of [[12,12],[12,64],[64,12],[64,64]]){let previous;const cfg={...config,maps:{...config.maps,width,height}};for(let i=0;i<100;i++){const seed=`boundary-${width}-${height}-${i}`,a=maps.generateTDMap(seed,cfg,previous),b=maps.generateTDMap(seed,cfg,previous);maps.validateMap(a);oracle(a);assert.deepEqual(a,b);assert.notEqual(a.fingerprint,previous);previous=a.fingerprint;}}
});
test('v2 semantic fingerprint ignores map/route ids and cosmetic terrain while validation rejects illegal roads and routes',()=>{
 const original=maps.generateTDMap('semantic',config),changed=structuredClone(original);changed.id='different-map-id';changed.routes.forEach((r,i)=>r.id='cosmetic-route-'+i);const cosmetic=changed.terrain.findIndex((t,i)=>t==='grass'&&!changed.routes.some(r=>r.cells.some(c=>c.y*changed.width+c.x===i)));changed.terrain[cosmetic]='stone';assert.equal(maps.semanticFingerprint(original),maps.semanticFingerprint(changed));assert.equal(original.fingerprint,changed.fingerprint);maps.validateMap(changed);
 const rehash=x=>{x.fingerprint=maps.semanticFingerprint(x);return x;};
 const roadWater=structuredClone(original);const c=roadWater.routes[0].cells[2];roadWater.terrain[c.y*roadWater.width+c.x]='water';assert.throws(()=>maps.validateMap(roadWater),/INVALID_WORLD/);
 const repeat=rehash(structuredClone(original));repeat.routes[0].cells[2]={...repeat.routes[0].cells[1]};rehash(repeat);assert.throws(()=>maps.validateMap(repeat),/INVALID_WORLD/);
 const gap=rehash(structuredClone(original));gap.routes[0].cells[5]={x:gap.routes[0].cells[5].x+2,y:gap.routes[0].cells[5].y};rehash(gap);assert.throws(()=>maps.validateMap(gap),/INVALID_WORLD/);
 const overlap=rehash(structuredClone(original));overlap.buildable.push({...overlap.routes[0].cells[0]});rehash(overlap);assert.throws(()=>maps.validateMap(overlap),/INVALID_WORLD/);
 const noRoutes=rehash(structuredClone(original));noRoutes.routes=[];rehash(noRoutes);assert.throws(()=>maps.validateMap(noRoutes),/INVALID_WORLD/);
 const unreachableEntry=structuredClone(original);const entry=unreachableEntry.entryCells[0];unreachableEntry.terrain[entry.y*unreachableEntry.width+entry.x]='blocked';unreachableEntry.walkable=unreachableEntry.walkable.filter(c=>key(c)!==key(entry));assert.throws(()=>maps.validateMap(unreachableEntry),/INVALID_WORLD/);
 const unreachableBuild=structuredClone(original),build=unreachableBuild.buildable[0];unreachableBuild.terrain[build.y*unreachableBuild.width+build.x]='blocked';unreachableBuild.walkable=unreachableBuild.walkable.filter(c=>key(c)!==key(build));assert.throws(()=>maps.validateMap(unreachableBuild),/INVALID_WORLD/);
 const lowCoverage=structuredClone(original),route=lowCoverage.routes[0],routeInterior=route.cells.slice(1,-1),adjacent=c=>[{x:c.x+1,y:c.y},{x:c.x-1,y:c.y},{x:c.x,y:c.y+1},{x:c.x,y:c.y-1}],covered=()=>routeInterior.filter(c=>adjacent(c).some(n=>lowCoverage.buildable.some(b=>key(b)===key(n)))).length/routeInterior.length;
 for(const b of [...lowCoverage.buildable]){if(covered()<.4)break;const index=lowCoverage.buildable.findIndex(c=>key(c)===key(b));lowCoverage.buildable.splice(index,1);if(lowCoverage.buildable.length<18){lowCoverage.buildable.push(b);break;}}
 assert.ok(lowCoverage.buildable.length>=18);assert.ok(covered()<.4);rehash(lowCoverage);assert.throws(()=>maps.validateMap(lowCoverage),/INVALID_WORLD/);
});
test('bounded fallback records ordinary attempts and why candidate search exhausted; v1 map identity remains readable',()=>{
 const cfg={...config,maps:{...config.maps,maxGenerationAttempts:32}},seed='s'.repeat(256),valid=maps.generateTDMap('fallback-template',cfg),invalid=structuredClone(valid);const road=invalid.routes[0].cells[0];invalid.terrain[road.y*invalid.width+road.x]='water';let calls=0;
 const rejected=maps.generateTDMapWithCandidateFactory(seed,cfg,undefined,undefined,()=>{calls++;return structuredClone(invalid);});assert.equal(calls,32);assert.equal(rejected.seed,seed);assert.deepEqual(rejected.generation,{attempts:32,fallbackReason:'invalid-candidates'});maps.validateMap(rejected);
 let repeatedCalls=0;const repeated=maps.generateTDMapWithCandidateFactory('forced-repeat',cfg,valid.fingerprint,undefined,()=>{repeatedCalls++;return structuredClone(valid);});assert.equal(repeatedCalls,32);assert.deepEqual(repeated.generation,{attempts:32,fallbackReason:'repeated-layout'});assert.notEqual(repeated.fingerprint,valid.fingerprint);
 let mixedCalls=0;const mixed=maps.generateTDMapWithCandidateFactory('forced-mixed',cfg,valid.fingerprint,undefined,(_hash,attempt)=>{mixedCalls++;return attempt===0?structuredClone(invalid):structuredClone(valid);});assert.equal(mixedCalls,32);assert.deepEqual(mixed.generation,{attempts:32,fallbackReason:'mixed'});
 const legacy=structuredClone(valid);legacy.generatorVersion=1;delete legacy.generation;legacy.fingerprint=maps.mapFingerprint({width:legacy.width,height:legacy.height,terrain:legacy.terrain,stations:legacy.stations,routes:legacy.routes,buildable:legacy.buildable});maps.validateMap(legacy);assert.equal(legacy.id,valid.id);assert.notEqual(legacy.fingerprint,valid.fingerprint);
});

