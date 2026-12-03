import type {Cell,MapView} from '../shared/contracts.js';
import {isWalkable,sameCell} from './map.js';
import {homeLayout,coreCellOf} from './home-defense.js';

/** A home defense anchor nobody chose: none, or the home entry cell every new or reset hero gets (engine join, run reset). */
export function isDefaultDefenseAnchor(home:MapView,anchor:Cell|null):boolean {
 return anchor===null||sameCell(anchor,home.entryCells[0]!);
}
const key=(c:Cell)=>c.x+','+c.y;
/**
 * Default defense slots (run25 H2, spread run26): the walkable cells of the rampart column (wallColumn-1). Consecutive heroes are spread 3 rows
 * apart around the core centre row: core.y, core.y-3, core.y+3, core.y-6, core.y+6, ... (skipping non-candidate rows), then the remaining
 * candidate rows by distance from the core row, then by row. Every slot is walkable, safe for the caller and reachable from the home entry.
 */
export function hdDefenseSlots(home:MapView,safe:(cell:Cell)=>boolean,reachableKeys:ReadonlySet<string>):Cell[] {
 const x=homeLayout(home).wallColumn-1,core=coreCellOf(home),cells:Cell[]=[],byRow=new Map<number,Cell>();
 for(let y=0;y<home.height;y++){const cell={x,y};if(isWalkable(home,cell)&&safe(cell)&&reachableKeys.has(key(cell))){cells.push(cell);byRow.set(y,cell);}}
 const spread:number[]=[core.y];for(let k=1;core.y-3*k>=0||core.y+3*k<home.height;k++)spread.push(core.y-3*k,core.y+3*k);
 const head=spread.filter(y=>byRow.has(y)).map(y=>byRow.get(y)!);
 const tail=cells.filter(c=>!spread.includes(c.y)).sort((a,b)=>Math.abs(a.y-core.y)-Math.abs(b.y-core.y)||a.y-b.y);
 return [...head,...tail];
}
