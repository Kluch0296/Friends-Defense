import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {moduleAt} from '../helpers.mjs';

// Perf-R R2: findPath is a typed BFS. The reference is the pre-R2 search copied verbatim; both must return the same route
// (same neighbour order +x, +y, -x, -y, same blocked, allowed and terrain rules) or the same null.
const {findPath,generateCamp,isWalkable,sameCell}=await moduleAt('src/domain/map.ts');
const {loadGameConfig}=await moduleAt('src/domain/config.ts');
const config=loadGameConfig(JSON.parse(readFileSync('config/game.json','utf8')));

function refFindPath(map,start,target,blocked=[],allowedCell){
 const blockedKeys=new Set(blocked.map(c=>c.x+','+c.y));
 if(!isWalkable(map,start)||!isWalkable(map,target)||allowedCell&&(!allowedCell(start)||!allowedCell(target))||blockedKeys.has(target.x+','+target.y)&&!sameCell(start,target))return null;
 const key=c=>c.y*map.width+c.x;const queue=[start],prev=new Map();prev.set(key(start),-1);
 for(let i=0;i<queue.length;i++){const c=queue[i];if(sameCell(c,target)){const route=[];let k=key(c);while(k!==-1){route.unshift({x:k%map.width,y:Math.floor(k/map.width)});k=prev.get(k);}return route;}
  for(const n of [{x:c.x+1,y:c.y},{x:c.x,y:c.y+1},{x:c.x-1,y:c.y},{x:c.x,y:c.y-1}])if(isWalkable(map,n)&&(!allowedCell||allowedCell(n))&&!blockedKeys.has(n.x+','+n.y)&&!prev.has(key(n))){prev.set(key(n),key(c));queue.push(n);}}
 return null;
}

test('typed BFS returns the reference route for 500 random queries on camp maps',()=>{
 const camp=generateCamp('map_path_equivalence',config);
 let seed=424242;const rnd=n=>{seed=(seed+0x6D2B79F5)|0;let t=Math.imul(seed^(seed>>>15),1|seed);t=(t+Math.imul(t^(t>>>7),61|t))^t;return ((t^(t>>>14))>>>0)%n;};
 const variants=[camp,{...camp,terrain:camp.terrain.map(t=>rnd(6)===0?'water':t)},{...camp,terrain:camp.terrain.map(t=>rnd(4)===0?'blocked':t)}];
 let routes=0,nulls=0;
 for(let i=0;i<500;i++){
  const map=variants[i%variants.length];
  const cell=()=>rnd(10)===0?{x:rnd(map.width+2)-1,y:rnd(map.height+2)-1}:{x:rnd(map.width),y:rnd(map.height)};
  const blocked=Array.from({length:rnd(60)},cell);
  if(rnd(3)===0)blocked.push({x:-1,y:rnd(5)},{x:map.width,y:0});
  const start=cell(),target=rnd(4)===0?start:cell();
  const allowed=rnd(2)?undefined:(c=>Math.abs(c.x-start.x)+Math.abs(c.y-start.y)<=12);
  const expected=refFindPath(map,start,target,blocked,allowed),actual=findPath(map,start,target,blocked,allowed);
  assert.deepEqual(actual,expected,JSON.stringify({i,start,target}));
  if(expected)routes++;else nulls++;
 }
 assert.ok(routes>100&&nulls>0,`routes=${routes} nulls=${nulls}`);
});
