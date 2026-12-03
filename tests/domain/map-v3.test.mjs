import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {moduleAt} from '../helpers.mjs';

// 8.4 C-5 / user decision U3: the TD generator builds bent routes whose length is 1.8X–2.6X cells (X = map width), impassable zones
// that never cut a route or the hero entry off, and decor; layouts and route shapes vary across seeds. The bounds are computed here from
// the configuration, independently of the generator.
const maps=await moduleAt('src/domain/map.ts'),{loadGameConfig}=await moduleAt('src/domain/config.ts');
const config=loadGameConfig(JSON.parse(readFileSync('config/game.json','utf8')));
const key=c=>c.x+','+c.y,neighbours=c=>[{x:c.x+1,y:c.y},{x:c.x-1,y:c.y},{x:c.x,y:c.y+1},{x:c.x,y:c.y-1}];
const bounds=width=>({min:Math.ceil(1.8*width-1e-9),max:Math.floor(2.6*width+1e-9)});
const shape=r=>r.cells.slice(1).map((c,i)=>c.x-r.cells[i].x===1?'R':c.y>r.cells[i].y?'D':'U').join('');
const turns=r=>{let n=0;const s=shape(r);for(let i=1;i<s.length;i++)if(s[i]!==s[i-1])n++;return n;};
const impassable=t=>t==='water'||t==='blocked';

test('U3: config carries the route length band 1.8X–2.6X and the reference length 2.2X',()=>{
 assert.deepEqual([config.maps.routeLengthMin,config.maps.routeLengthMax,config.maps.routeReferenceLength],[1.8,2.6,2.13]);
 assert.deepEqual(maps.routeLengthBounds(36,config),{min:65,max:93});assert.deepEqual(maps.routeLengthBounds(20,config),bounds(20),'an exact 1.8X stays inclusive');
 // A config file written before 8.4 (no route keys) loads with the same defaults.
 const raw=JSON.parse(readFileSync('config/game.json','utf8'));for(const k of ['routeLengthMin','routeLengthMax','routeReferenceLength','routeFactorMin','routeFactorMax'])delete raw.maps[k];
 assert.deepEqual(loadGameConfig(raw).maps,config.maps);
 const bad=JSON.parse(readFileSync('config/game.json','utf8'));bad.maps.routeReferenceLength=3;assert.throws(()=>loadGameConfig(bad),/INVALID_CONFIG/);
});

test('C-5/U3: 1000 default seeds give bent routes within the length band, varied shapes and impassable zones that block nothing',()=>{
 const {min,max}=bounds(config.maps.width),layouts=new Set(),shapes=new Set();let withZones=0,previous;
 for(let i=0;i<1000;i++){
  const map=maps.generateTDMap('c5-variety-'+i,config,previous);previous=map.fingerprint;layouts.add(map.fingerprint);assert.equal(map.generatorVersion,3);
  const roads=new Map();for(const r of map.routes){
   assert.ok(r.cells.length>=min&&r.cells.length<=max,`route length ${r.cells.length} outside ${min}..${max}`);assert.ok(turns(r)>=2,'route bends');
   assert.equal(r.spawn.x,map.width-1);assert.equal(r.finish.x,0);shapes.add(shape(r));for(const c of r.cells)roads.set(key(c),r.id);
  }
  // Routes never touch: no road cell has an orthogonal neighbour that belongs to another route (D-3).
  for(const r of map.routes)for(const c of r.cells)for(const n of neighbours(c)){const other=roads.get(key(n));assert.ok(other===undefined||other===r.id,'routes stay apart');}
  const zone=map.terrain.map((t,k)=>impassable(t)?k:-1).filter(k=>k>=0);if(zone.length)withZones++;
  // No impassable cell touches a road (even diagonally), so every road neighbour stays buildable.
  for(const k of zone){const x=k%map.width,y=Math.floor(k/map.width);for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++)assert.ok(!roads.has((x+dx)+','+(y+dy)),'impassable zone keeps off the road');}
  // Every passable cell is reachable from the hero entry; every road cell is in buildable reach of a tower cell.
  const seen=new Set([key(map.entryCells[0])]),queue=[map.entryCells[0]];
  for(let q=0;q<queue.length;q++)for(const n of neighbours(queue[q]))if(n.x>=0&&n.y>=0&&n.x<map.width&&n.y<map.height&&!impassable(map.terrain[n.y*map.width+n.x])&&!seen.has(key(n))){seen.add(key(n));queue.push(n);}
  assert.equal(seen.size,map.terrain.filter(t=>!impassable(t)).length,'impassable zones do not cut any cell off');
  assert.ok(map.buildable.every(c=>!impassable(map.terrain[c.y*map.width+c.x])&&!roads.has(key(c))));
 }
 assert.ok(layouts.size>=990,'distinct layouts '+layouts.size);assert.ok(shapes.size>500,'distinct route shapes '+shapes.size);assert.ok(withZones>=950,'maps with impassable zones '+withZones);
});

test('U3 length band and legal geometry hold at boundary map sizes; generation is deterministic per seed',()=>{
 for(const [width,height] of [[12,12],[12,64],[64,12],[64,64],[20,20]]){const cfg={...config,maps:{...config.maps,width,height}},{min,max}=bounds(width);
  for(let i=0;i<60;i++){const a=maps.generateTDMap(`v3-${width}-${height}-${i}`,cfg),b=maps.generateTDMap(`v3-${width}-${height}-${i}`,cfg);assert.deepEqual(a,b);maps.validateMap(a);
   for(const r of a.routes)assert.ok(r.cells.length>=min&&r.cells.length<=max,`${width}x${height}: ${r.cells.length} outside ${min}..${max}`);}}
});

test('saved worlds: a straight v2 map from before 8.4 still validates; v2 keeps its 90-cell cap while v3 routes may be longer',()=>{
 const width=config.maps.width,height=config.maps.height,y=7,cells=Array.from({length:width},(_,x)=>({x,y})),terrain=Array(width*height).fill('grass');for(const c of cells)terrain[c.y*width+c.x]='road';terrain[0]='stone';
 const walkable=[];for(let yy=0;yy<height;yy++)for(let x=0;x<width;x++)walkable.push({x,y:yy});
 const legacy={id:'td_legacy_v2',kind:'td',width,height,seed:'legacy-v2',generatorVersion:2,fingerprint:'',generation:{attempts:1,fallbackReason:null},terrain,walkable,buildable:walkable.filter(c=>c.y!==y),fortSlots:[],entryCells:[{x:Math.floor(width/2),y:height-1}],routes:[{id:'route_0',cells,spawn:{...cells[0]},finish:{...cells.at(-1)}}],stations:[]};
 legacy.fingerprint=maps.semanticFingerprint(legacy);maps.validateMap(legacy);
 let long;for(let i=0;!long;i++){assert.ok(i<500,'a seed with a route over 90 cells');const map=maps.generateTDMap('v3-long-route-'+i,config);if(map.routes.some(r=>r.cells.length>90))long=map;}
 maps.validateMap(long);const asV2=structuredClone(long);asV2.generatorVersion=2;assert.throws(()=>maps.validateMap(asV2),/INVALID_WORLD/);
});
