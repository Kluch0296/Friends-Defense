import type {Cell,MapView} from '../shared/contracts.js';
import {wallBlocksHero} from '../shared/home-walls.js';
import {findPath,sameCell,walkingDistances} from './map.js';
import type {WorldState} from './state.js';

export function isHeroWallBlocked(w:WorldState,map:MapView,cell:Cell):boolean {
 return w.walls.some(wall=>sameCell(wall.cell,cell)&&wallBlocksHero(map,wall));
}

export function findHeroPath(w:WorldState,map:MapView,start:Cell,target:Cell,allowedCell?:(cell:Cell)=>boolean,verticalFirst=false):Cell[]|null {
 const blocked=w.walls.filter(wall=>wallBlocksHero(map,wall)).map(wall=>wall.cell);
 if(blocked.some(cell=>sameCell(cell,target)))return null;
 return findPath(map,start,target,blocked,allowedCell,verticalFirst);
}

export function heroWalkingDistances(w:WorldState,origin:Cell,allowedCell?:(cell:Cell)=>boolean,startsVertical?:Uint8Array):Int32Array {
 const {map}=w,key=(cell:Cell)=>cell.y*map.width+cell.x;
 const blocked=new Set(w.walls.filter(wall=>wallBlocksHero(map,wall)).map(wall=>key(wall.cell)));
 const distances=walkingDistances(map,origin,cell=>!blocked.has(key(cell))&&(!allowedCell||allowedCell(cell)),startsVertical);
 // Keep an occupied wall cell as the search origin while excluding it as a destination.
 if(blocked.has(key(origin)))distances[key(origin)]=-1;
 return distances;
}
