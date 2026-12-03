import {createHash} from 'node:crypto';
import type {Cell,EnemyView,HullView} from '../shared/contracts.js';
import {homeLayout} from './home-defense.js';
import {center,distance,isWalkable,sameCell} from './map.js';
import type {WorldState} from './state.js';

export interface HDMonsterRoute {
 enemyId:string;
 assignments:number;
 coins:number;
 target?:{wallId:string;kind:'wall'|'breach'};
 waypoint?:Cell;
 detour?:Cell[];
}

const EXTRA_STEPS=4;
const BREACH_RANGE=10;
export const MONSTER_STEPS=[[-1,0],[0,1],[0,-1],[1,0]] as const;

interface ExteriorField {
 width:number;
 height:number;
 wallColumn:number;
 passable:Uint8Array;
 distances:Map<number,Int16Array>;
}

let cachedExterior:{key:string;field:ExteriorField}|undefined;

function exteriorFieldOf(w:WorldState):ExteriorField {
 const {id,fingerprint,width,height}=w.map,wallColumn=homeLayout(w.map).wallColumn;
 const forts=w.forts.filter(f=>f.hp>0&&f.cell.x>wallColumn).map(f=>f.cell.y*width+f.cell.x).sort((a,b)=>a-b);
 const rows=w.walls.map(wall=>wall.cell.y);
 const key=JSON.stringify([id,fingerprint,width,height,wallColumn,forts,rows]);
 if(cachedExterior?.key===key)return cachedExterior.field;

 const passable=new Uint8Array(width*height);
 for(let y=0;y<height;y++)for(let x=wallColumn+1;x<width;x++){
  passable[y*width+x]=Number(isWalkable(w.map,{x,y}));
 }
 for(const index of forts)passable[index]=0;

 const field={width,height,wallColumn,passable,distances:new Map<number,Int16Array>()};
 const queue=new Int16Array(width*height);
 for(const row of rows){
  const root=row*width+wallColumn+1;
  const distances=new Int16Array(width*height).fill(-1);
  field.distances.set(row,distances);
  if(!passable[root])continue;
  queue[0]=root;
  distances[root]=0;
  let end=1;
  for(let head=0;head<end;head++){
   const at=queue[head]!,x=at%width,y=Math.floor(at/width);
   for(const [dx,dy] of MONSTER_STEPS){
    const next=indexOf(field,{x:x+dx,y:y+dy});
    if(next<0||distances[next]!==-1)continue;
    distances[next]=distances[at]!+1;
    queue[end++]=next;
   }
  }
 }
 cachedExterior={key,field};
 return field;
}

function indexOf(field:ExteriorField,{x,y}:Cell):number {
 if(x<=field.wallColumn||x>=field.width||y<0||y>=field.height)return -1;
 const i=y*field.width+x;
 return field.passable[i]?i:-1;
}

interface WallApproach {wall:HullView;distance:number}

function closest(approaches:WallApproach[]):WallApproach|undefined {
 let best:WallApproach|undefined;
 for(const entry of approaches)if(!best||entry.distance<best.distance)best=entry;
 return best;
}

function draw(waveId:string,enemyId:string,nonce:string):number {
 const digest=createHash('sha256').update(waveId+'|'+enemyId+'|'+nonce).digest();
 return digest.readUInt32BE(0)/0x1_0000_0000;
}

function chooseWall(w:WorldState,e:EnemyView,route:HDMonsterRoute,approaches:WallApproach[],routes:ReadonlyMap<string,HDMonsterRoute>,wallColumn:number):HullView|undefined {
 const nearest=closest(approaches);
 if(!nearest)return undefined;
 const candidates=approaches.filter(entry=>entry.distance<=nearest.distance+EXTRA_STEPS);
 const nonce='wall:'+route.assignments++;
 if(candidates.length===1)return nearest.wall;
 const first=candidates.splice(Math.floor(draw(w.waveId,e.id,nonce)*candidates.length),1)[0]!;
 const second=candidates[Math.floor(draw(w.waveId,e.id,nonce+':second')*candidates.length)]!;
 let firstLoad=0,secondLoad=0;
 for(const other of w.enemies){
  if(other===e||other.hp<=0||other.position.x<wallColumn+1)continue;
  const target=routes.get(other.id)?.target;
  if(target?.kind!=='wall')continue;
  if(target.wallId===first.wall.id)firstLoad++;
  if(target.wallId===second.wall.id)secondLoad++;
 }
 return secondLoad<firstLoad?second.wall:first.wall;
}

function nextToward(field:ExteriorField,from:Cell,goal:Cell,distances:Int16Array):Cell|undefined {
 let best:Cell|undefined,bestSpace=Infinity;
 const remaining=distances[indexOf(field,from)]!;
 for(const [dx,dy] of MONSTER_STEPS){
  const next={x:from.x+dx,y:from.y+dy},index=indexOf(field,next);
  if(index<0||distances[index]!==remaining-1)continue;
  const space=distance(next,goal);
  if(space<bestSpace){best=next;bestSpace=space;}
 }
 return best;
}

function continueAround(field:ExteriorField,west:Cell,edgeX:number,distances:Int16Array,progress:number,budget:number):Cell[]|undefined {
 const queue:Cell[][]=[[]],seen=new Set([indexOf(field,west)]);
 for(let head=0;head<queue.length;head++){
  const path=queue[head]!,cell=path.at(-1)??west;
  if(distances[indexOf(field,cell)]!<progress)return path;
  for(const [dx,dy] of MONSTER_STEPS){
   const next={x:cell.x+dx,y:cell.y+dy},index=indexOf(field,next),rest=distances[index]!;
   if(next.x>=edgeX||index<0||rest<0||path.length+1+rest>budget||seen.has(index))continue;
   seen.add(index);
   queue.push([...path,next]);
  }
 }
 return undefined;
}

/** Follow the east edge of the obstacle until the first free westward step. */
function aroundSide(field:ExteriorField,from:Cell,side:1|-1,distances:Int16Array,remaining:number):Cell[]|undefined {
 const path:Cell[]=[];
 for(let y=from.y+side;;y+=side){
  const edge={x:from.x,y},edgeIndex=indexOf(field,edge);
  if(edgeIndex<0)return undefined;
  path.push(edge);
  const west={x:from.x-1,y},westIndex=indexOf(field,west);
  if(westIndex<0)continue;
  const rest=distances[westIndex]!;
  const budget=remaining+EXTRA_STEPS;
  if(rest<0||path.length+1+rest>budget)return undefined;
  path.push(west);
  if(rest<distances[edgeIndex]!)return path;
  // Keep walking past the obstruction when a fort makes the first west cell a tempting U-turn.
  const continuation=continueAround(field,west,from.x,distances,Math.min(rest,remaining),budget-path.length);
  return continuation?[...path,...continuation]:undefined;
 }
}

function beginDetour(w:WorldState,e:EnemyView,route:HDMonsterRoute,field:ExteriorField,from:Cell,distances:Int16Array):void {
 if(from.x<=field.wallColumn+1||indexOf(field,{x:from.x-1,y:from.y})>=0)return;
 const remaining=distances[indexOf(field,from)]!;
 const north=aroundSide(field,from,-1,distances,remaining),south=aroundSide(field,from,1,distances,remaining);
 if(north&&south)route.detour=draw(w.waveId,e.id,'coin:'+route.coins++)<.5?north:south;
}

export function forgetHDMonsterRoute(w:WorldState,enemyId:string):void {
 if(w.hdMonsterRoutes)w.hdMonsterRoutes=w.hdMonsterRoutes.filter(route=>route.enemyId!==enemyId);
 if(w.hdMonsterRoutes?.length===0)delete w.hdMonsterRoutes;
}

export function hdMonsterRouting(w:WorldState,corePathCost:(from:Cell)=>number):{next:(e:EnemyView,from:Cell)=>Cell|undefined} {
 const routes=new Map(w.hdMonsterRoutes?.map(route=>[route.enemyId,route]));
 const wallColumn=homeLayout(w.map).wallColumn;
 const mapSize=w.map.width*w.map.height;
 const inward=(wall:Cell)=>({x:wall.x-1,y:wall.y});
 const breachCost=(wall:HullView)=>wall.hp===0?corePathCost(inward(wall.cell)):Infinity;
 let field:ExteriorField|undefined,forts:WorldState['forts']|undefined;
 function routeOf(enemyId:string):HDMonsterRoute {
  const existing=routes.get(enemyId);
  if(existing)return existing;
  const route={enemyId,assignments:0,coins:0};
  (w.hdMonsterRoutes??=[]).push(route);
  routes.set(enemyId,route);
  return route;
 }
 function next(e:EnemyView,from:Cell):Cell|undefined {
  const current=routes.get(e.id);
  if(from.x<wallColumn){
   if(current){routes.delete(e.id);forgetHDMonsterRoute(w,e.id);}
   return undefined;
  }
  if(from.x===wallColumn){
   if(current){
    delete current.target;
    delete current.detour;
    if(current.waypoint&&sameCell(current.waypoint,from)&&distance(e.position,center(from))>1e-9)return from;
    delete current.waypoint;
   }
   const next=inward(from);
   return Number.isFinite(corePathCost(next))?next:undefined;
  }

  if(!field||forts!==w.forts){
   field=exteriorFieldOf(w);
   forts=w.forts;
  }
  const at=indexOf(field,from);
  const route=routeOf(e.id);
  const stepsTo=(wall:HullView)=>field!.distances.get(wall.cell.y)?.[at]??-1;
  const canEnter=(wall:HullView)=>Number.isFinite(breachCost(wall));
  const remembered=route.target&&w.walls.find(wall=>wall.id===route.target!.wallId&&stepsTo(wall)>=0);
  let breach=route.target?.kind==='breach'&&remembered&&canEnter(remembered)?remembered:undefined;
  if(!breach){
   let nearest=BREACH_RANGE,blocked=true;
   for(const wall of w.walls){
    const steps=stepsTo(wall);
    if(steps<0||steps>=BREACH_RANGE)continue;
    const cost=breachCost(wall),requiresAttack=cost>mapSize;
    if(Number.isFinite(cost)&&(!breach||blocked&&!requiresAttack||blocked===requiresAttack&&steps<nearest)){
     breach=wall;
     nearest=steps;
     blocked=requiresAttack;
    }
   }
   if(route.target?.kind==='breach'||breach){
    delete route.target;
    delete route.detour;
   }
   if(breach)route.target={kind:'breach',wallId:breach.id};
  }
  if(route.waypoint){
   const waypoint=route.waypoint;
   const passable=indexOf(field,waypoint)>=0||breach&&sameCell(waypoint,breach.cell);
   if(passable&&distance(e.position,center(waypoint))>1e-9)return waypoint;
   if(!passable)delete route.detour;
   delete route.waypoint;
  }
  let wall=breach??(route.target?.kind==='wall'&&remembered&&(remembered.hp>0||canEnter(remembered))?remembered:undefined);
  if(!wall){
   delete route.target;
   delete route.detour;
   const exteriorFace=w.walls.find(wall=>wall.hp>0&&stepsTo(wall)===0);
   if(exteriorFace){
    wall=exteriorFace;
    route.assignments++;
   }else{
    const intact:WallApproach[]=[];
    let rubble:WallApproach|undefined;
    for(const segment of w.walls){
     const steps=stepsTo(segment);
     if(steps<0)continue;
     if(segment.hp>0)intact.push({wall:segment,distance:steps});
     else if(canEnter(segment)&&(!rubble||steps<rubble.distance))rubble={wall:segment,distance:steps};
    }
    wall=chooseWall(w,e,route,intact,routes,wallColumn)??rubble?.wall;
   }
   if(wall)route.target={kind:'wall',wallId:wall.id};
  }
  if(!wall)return undefined;

  const goal={x:wallColumn+1,y:wall.cell.y};
  if(sameCell(from,goal)){
   if(wall.hp>0)return wall.cell;
   route.waypoint=wall.cell;
   return route.waypoint;
  }
  const distances=field.distances.get(wall.cell.y)!;
  if(route.detour?.some(cell=>indexOf(field!,cell)<0))delete route.detour;
  if(route.target?.kind==='wall'&&!route.detour)beginDetour(w,e,route,field,from,distances);
  const waypoint=route.detour?.shift()??nextToward(field,from,goal,distances);
  if(route.detour?.length===0)delete route.detour;
  if(waypoint)route.waypoint=waypoint;
  return waypoint;
 }
 return {next};
}
