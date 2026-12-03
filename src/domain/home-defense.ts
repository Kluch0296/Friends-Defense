import type {Cell,HullView,MapView,Rect} from '../shared/contracts.js';
import {EXPANDED_HOME_SEED,isWalkable,rectCells,sameCell} from './map.js';
// Home defence geometry (run25): the wall column of segments, the core rect, and the placement rule of forts. Pure functions of the home map.
export type HomeLayout=NonNullable<MapView['layout']>;
export function homeLayout(map:MapView):HomeLayout {if(!map.layout)throw new Error('INVALID_WORLD');return map.layout;}
export function coreRectOf(map:MapView):Rect {return homeLayout(map).core;}
/** The core centre cell: x + floor((w-1)/2), y + floor(h/2) (3×3 → the middle cell, 2×2 → the lower-left of the middle). */
export function coreCellOf(map:MapView):Cell {const r=coreRectOf(map);return {x:r.x+Math.floor((r.width-1)/2),y:r.y+Math.floor(r.height/2)};}
export function coreRectCells(map:MapView):Cell[] {return rectCells(coreRectOf(map));}
export function isWallCell(map:MapView,cell:Cell):boolean {return map.layout!==undefined&&cell.x===map.layout.wallColumn;}
export function inCoreRect(map:MapView,cell:Cell):boolean {const r=coreRectOf(map);return cell.x>=r.x&&cell.x<r.x+r.width&&cell.y>=r.y&&cell.y<r.y+r.height;}
/** One segment per walkable cell of the wall column, top to bottom; full hp. */
export function createWalls(home:MapView,runId:string,config:{combat:{wallHp:number}}):HullView[] {
 const L=homeLayout(home),out:HullView[]=[];
 for(let y=0;y<home.height;y++){const cell={x:L.wallColumn,y};if(isWalkable(home,cell))out.push({id:'wall_'+runId+'_'+y,mapId:home.id,cell,hp:config.combat.wallHp,maxHp:config.combat.wallHp});}
 return out;
}
/** The core of a run: id core_<runId> (or the kept id of a saved core), cell = the centre of the core rect. */
export function createCore(home:MapView,runId:string,config:{combat:{coreHp:number}},keep?:{id:string;hp:number}):HullView {
 const maxHp=config.combat.coreHp;return {id:keep?.id??'core_'+runId,mapId:home.id,cell:coreCellOf(home),hp:keep?Math.min(keep.hp,maxHp):maxHp,maxHp};
}
/** Static part of the fort rule (walkable, not the wall column, not the core rect): the same rule validation applies to saved forts. */
export function fortStaticOk(home:MapView,cell:Cell):boolean {return isWalkable(home,cell)&&!isWallCell(home,cell)&&!inCoreRect(home,cell);}
export const HD_FLANK_ENTRY_WIDTH=11;
export function isHDSpawnCell(map:MapView,cell:Cell):boolean {
 const {spawnColumn}=homeLayout(map);
 return cell.x===spawnColumn||map.seed===EXPANDED_HOME_SEED&&(cell.y===0||cell.y===map.height-1)&&cell.x>spawnColumn-HD_FLANK_ENTRY_WIDTH;
}
/** Placement rule of !укрепить and admin fort create: null, or INVALID_TARGET (not a place for a fort) or OCCUPIED_CELL (a live fort or a reservation). */
export function fortPlacementError(w:{homeMap:MapView;forts:{cell:Cell;hp:number}[];reservations:{cell:Cell|null}[]},cell:Cell):string|null {
 if(!fortStaticOk(w.homeMap,cell)||isHDSpawnCell(w.homeMap,cell))return 'INVALID_TARGET';
 if(w.forts.some(f=>f.hp>0&&sameCell(f.cell,cell))||w.reservations.some(r=>r.cell&&sameCell(r.cell,cell)))return 'OCCUPIED_CELL';
 return null;
}
/** Temporary single-segment view for code that still reasons about one wall (hero AI, admin test attack): the segment nearest to the core row, the first one on a tie. */
export function wallNearCore(w:{walls:HullView[];core:HullView}):HullView {
 let best:HullView|undefined;for(const s of w.walls)if(best===undefined||Math.abs(s.cell.y-w.core.cell.y)<Math.abs(best.cell.y-w.core.cell.y))best=s;
 if(best===undefined)throw new Error('INVALID_WORLD');return best;
}
