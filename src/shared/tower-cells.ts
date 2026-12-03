import type {Cell,MapView,TowerKind} from './contracts.js';

/** Spikes and traps are ground defences built on the monster route. */
export const ROAD_TOWER_KINDS:readonly TowerKind[]=['spikes','trap'];
const same=(a:Cell,b:Cell)=>a.x===b.x&&a.y===b.y;
type RouteMap=Pick<MapView,'routes'>;
type TowerMap=Pick<MapView,'routes'|'buildable'>;

/** A road cell of a route that is neither its entrance nor its exit. */
export const isRoadTowerCell=(map:RouteMap,cell:Cell):boolean=>map.routes.some(r=>!same(r.spawn,cell)&&!same(r.finish,cell)&&r.cells.some(c=>same(c,cell)));
export const isRoadTowerKind=(kind:TowerKind):boolean=>ROAD_TOWER_KINDS.includes(kind);
/** Map placement for saved towers and construction orders, including spikes and traps accepted before the road-only rule. */
export const towerCellAllowed=(map:TowerMap,kind:TowerKind,cell:Cell):boolean=>map.buildable.some(c=>same(c,cell))||isRoadTowerKind(kind)&&isRoadTowerCell(map,cell);
/** Map placement for new construction orders. */
export const towerBuildCellAllowed=(map:TowerMap,kind:TowerKind,cell:Cell):boolean=>isRoadTowerKind(kind)?isRoadTowerCell(map,cell):towerCellAllowed(map,kind,cell);

/** Upper bound of towers the map can hold: its building cells plus the distinct road cells of its routes. */
export const towerCellCapacity=(map:TowerMap):number=>map.buildable.length+new Set(map.routes.flatMap(r=>r.cells.filter(c=>!same(r.spawn,c)&&!same(r.finish,c)).map(c=>c.x+','+c.y))).size;
