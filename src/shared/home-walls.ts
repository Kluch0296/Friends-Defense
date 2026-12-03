import type {Cell,HullView,MapView} from './contracts.js';

// The road through the wall is drawn as the town gate.
export const isWallGate=(map:MapView,cell:Cell):boolean=>map.terrain[cell.y*map.width+cell.x]==='road';

export const wallBlocksHero=(map:MapView,wall:HullView):boolean=>wall.mapId===map.id&&wall.hp>0&&!isWallGate(map,wall.cell);
