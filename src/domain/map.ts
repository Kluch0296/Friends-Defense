import type {Cell,MapView,Position} from '../shared/contracts.js';
import type {GameConfig} from './config.js';
import {isMapView,canonicalJson} from '../shared/validation.js';
export const sameCell=(a:Cell,b:Cell)=>a.x===b.x&&a.y===b.y;
// Shared micro-helpers of the domain reducers: id order, cell centre, Euclidean distance and the cell under a position.
export const byId=(a:{id:string},b:{id:string})=>a.id<b.id?-1:a.id>b.id?1:0;
export const center=(cell:Cell):Position=>({x:cell.x+.5,y:cell.y+.5});
export const distance=(a:Position,b:Position)=>Math.hypot(a.x-b.x,a.y-b.y);
export const cellOf=(p:Position):Cell=>({x:Math.floor(p.x),y:Math.floor(p.y)});
export function mapFingerprint(map:Pick<MapView,'width'|'height'|'terrain'|'stations'>&Partial<Pick<MapView,'buildings'|'layout'>>):string {
 let hash=2166136261;for(const ch of canonicalJson(map)){hash^=ch.charCodeAt(0);hash=Math.imul(hash,16777619);}return (hash>>>0).toString(16).padStart(8,'0');
}
type Rect=NonNullable<MapView['layout']>['core'];
type HomeParts={terrain:MapView['terrain'];stations:MapView['stations'];buildings:NonNullable<MapView['buildings']>;layout:NonNullable<MapView['layout']>;entry:Cell};
const rect=(x:number,y:number,width:number,height:number):Rect=>({x,y,width,height});
const TOWN_MARKET=rect(5,7,2,2);
const townShop=():MapView['stations'][number]=>({
 kind:'shop',cell:{x:6,y:18},spots:rectCells(rect(5,18,3,1)),area:rect(5,15,3,4),
});
export const rectCells=(r:Rect):Cell[]=>{const out:Cell[]=[];for(let y=r.y;y<r.y+r.height;y++)for(let x=r.x;x<r.x+r.width;x++)out.push({x,y});return out;};
// Original 36×26 town template.
function templateHome(W:number,H:number):HomeParts {
 const T:MapView['terrain']=Array(W*H).fill('grass');type Terrain=MapView['terrain'][number];
 const paint=(r:Rect,t:Terrain)=>{for(const c of rectCells(r))T[c.y*W+c.x]=t;};
 // Road first; stone, dirt and blocked later; the cells the spec keeps as road are painted again at the end.
 paint(rect(3,12,33,1),'road');paint(rect(4,1,1,24),'road');paint(rect(16,7,1,5),'road');paint(rect(16,13,1,4),'road');paint(rect(29,8,1,4),'road');
 paint(rect(0,10,4,5),'stone');paint(rect(9,0,1,26),'stone');paint(rect(10,0,1,26),'stone');paint(rect(5,11,4,3),'stone');paint(rect(5,5,4,1),'stone');paint(rect(5,14,3,1),'stone');
 paint(rect(3,12,1,1),'road');paint(rect(5,12,4,1),'road');paint(rect(10,12,1,1),'road');
 paint(rect(12,2,9,5),'dirt');paint(rect(12,17,9,6),'dirt');paint(rect(27,7,4,1),'dirt');paint(rect(2,4,2,2),'dirt');paint(rect(2,19,2,2),'dirt');
 const B:NonNullable<MapView['buildings']>=[{kind:'core',rect:rect(0,11,3,3),variant:0}];
 const houses:[number,number][]=[[0,1],[2,1],[0,4],[0,7],[0,16],[0,19],[0,22],[2,22],[5,7],[7,7],[5,20],[7,20],[5,23],[7,23]];
 houses.forEach(([x,y],i)=>B.push(x===TOWN_MARKET.x&&y===TOWN_MARKET.y?{kind:'market',rect:rect(x,y,2,2),variant:0}:{kind:'house',rect:rect(x,y,2,2),variant:i%4}));
 B.push({kind:'hospital',rect:rect(5,2,4,3),variant:0},{kind:'shop',rect:rect(5,15,3,3),variant:0},{kind:'mine',rect:rect(28,5,2,2),variant:0},{kind:'well',rect:rect(6,10,1,1),variant:0});
 const trees:[number,number][]=[[2,8],[2,16],[8,16],[18,9],[22,8],[26,10],[33,9],[21,15],[32,15],[13,24],[23,24]];
 trees.forEach(([x,y],i)=>B.push({kind:'tree',rect:rect(x,y,1,1),variant:i%3}));
 B.push({kind:'range',rect:rect(12,2,9,5),variant:0},{kind:'camp',rect:rect(12,17,9,6),variant:0});
 for(const b of B)if(b.kind!=='core'&&b.kind!=='range'&&b.kind!=='camp')paint(b.rect,'blocked');
 // Mountains (rock, no building entry) and the lake.
 const mountains:[number,number,number][]=[[24,33,0],[24,33,1],[25,33,2],[25,32,3],[26,32,4],[26,27,5],[30,32,5],[27,27,6],[30,31,6]];
 for(const [x0,x1,y] of mountains)paint(rect(x0,y,x1-x0+1,1),'blocked');
 const lake:[number,number,number][]=[[25,29,19],[24,30,20],[24,31,21],[25,30,22],[26,29,23]];
 for(const [x0,x1,y] of lake)paint(rect(x0,y,x1-x0+1,1),'water');
 const stations:MapView['stations']=[
  {kind:'range',cell:{x:13,y:4},spots:rectCells(rect(12,2,2,5)),area:rect(12,2,9,5)},
  {kind:'endurance',cell:{x:13,y:18},spots:[{x:13,y:18},{x:15,y:18},{x:17,y:18},{x:19,y:18},{x:13,y:21},{x:15,y:21},{x:17,y:21},{x:19,y:21}],area:rect(12,17,9,6)},
  {kind:'medicine',cell:{x:6,y:5},spots:[{x:5,y:5},{x:6,y:5},{x:7,y:5},{x:8,y:5}],area:rect(5,2,4,4)},
  {kind:'ore',cell:{x:28,y:7},spots:[{x:27,y:7},{x:28,y:7},{x:29,y:7},{x:30,y:7}],area:rect(27,5,4,3)},
  townShop(),
 ];
 return {terrain:T,stations,buildings:B,layout:{wallColumn:10,core:rect(0,11,3,3),spawnColumn:W-1},entry:{x:4,y:12}};
}
// Sizes without a town template use a core, one wall column, and one cell per station.
function genericHome(W:number,H:number):HomeParts {
 const mid=Math.floor(H/2),wc=Math.max(3,Math.floor(W*.28)),core=rect(0,mid-1,2,2),T:MapView['terrain']=Array(W*H).fill('grass');
 const paint=(r:Rect,t:MapView['terrain'][number])=>{for(const c of rectCells(r))T[c.y*W+c.x]=t;};
 paint(rect(2,mid,W-2,1),'road');paint(core,'stone');paint(rect(wc,0,1,H),'stone');paint(rect(wc,mid,1,1),'road');
 const used=new Set<string>([...rectCells(core),{x:wc-1,y:mid-1},...Array.from({length:H},(_,y)=>({x:wc,y})),...Array.from({length:H},(_,y)=>({x:W-1,y}))].map(c=>c.x+','+c.y));
 const place=(x:number,y:number):Cell=>{let at=Math.min(Math.max(x,1),W-2);while(used.has(at+','+y)&&at<W-2)at++;if(used.has(at+','+y))throw new Error('INVALID_CONFIG');used.add(at+','+y);return {x:at,y};};
 const stations:MapView['stations']=[['medicine',1,1],['shop',1,H-2],['range',wc+2,1],['endurance',wc+2,H-2],['ore',W-3,1]].map(([kind,x,y])=>{const cell=place(x as number,y as number);paint(rect(cell.x,cell.y,1,1),'dirt');return {kind:kind as MapView['stations'][number]['kind'],cell,spots:[cell],area:rect(cell.x,cell.y,1,1)};});
 return {terrain:T,stations,buildings:[{kind:'core',rect:core,variant:0}],layout:{wallColumn:wc,core,spawnColumn:W-1},entry:{x:wc-1,y:mid-1}};
}
export const EXPANDED_HOME_SEED='home-v2-wide';

function expandedHome(width:number,height:number):HomeParts {
 const terrain:MapView['terrain']=Array(width*height).fill('grass');
 const paint=(area:Rect,type:MapView['terrain'][number])=>{
  for(const cell of rectCells(area))terrain[cell.y*width+cell.x]=type;
 };
 const range=rect(2,1,9,5),camp=rect(2,27,9,6),core=rect(0,15,3,3);
 const hospital=rect(8,8,4,3),shop=rect(9,19,3,3),mine=rect(30,0,2,2),market=rect(10,13,2,2);

 // Main square links the keep and gate. Side streets lead to the doors and yards.
 for(const paving of [
  rect(13,0,2,height),rect(0,14,4,5),rect(3,15,9,3),rect(3,16,11,1),
  rect(6,6,1,21),rect(1,9,6,1),rect(1,13,6,1),rect(6,11,6,1),
  rect(1,21,6,1),rect(6,22,6,1),rect(1,25,12,1),
 ])paint(paving,'stone');
 paint(range,'dirt');
 paint(camp,'dirt');
 for(const garden of [rect(1,6,2,1),rect(1,10,2,1),rect(1,22,2,1),rect(8,26,2,1)])paint(garden,'dirt');

 // The only exterior trail leads up from the gate to the mine.
 for(const section of [rect(14,16,10,1),rect(23,12,1,5),rect(23,12,5,1),rect(27,7,1,6),rect(27,7,4,1),rect(30,2,1,6)])paint(section,'road');
 paint(rect(29,2,4,1),'dirt');

 // The mine opens south through a gap in the ridge.
 const ridge:[number,number,number][]=[
  [23,38,0],[24,39,1],[24,28,2],[33,38,2],[24,28,3],[34,38,3],
  [25,28,4],[35,37,4],[26,27,5],[35,36,5],
 ];
 for(const [left,right,y] of ridge)paint(rect(left,y,right-left+1,1),'blocked');

 const shoreline:[number,number,number][]=[
  [39,43,22],[37,45,23],[36,46,24],[36,45,25],[37,44,26],[39,43,27],[40,42,28],
 ];
 for(const [left,right,y] of shoreline)paint(rect(left,y,right-left+1,1),'water');

 const buildings:HomeParts['buildings']=[
  {kind:'core',rect:core,variant:0},{kind:'range',rect:range,variant:0},{kind:'camp',rect:camp,variant:0},
  {kind:'hospital',rect:hospital,variant:0},{kind:'shop',rect:shop,variant:0},{kind:'mine',rect:mine,variant:0},
  {kind:'market',rect:market,variant:0},{kind:'well',rect:rect(8,14,1,1),variant:0},
 ];
 const houses:[number,number,number][]=[
  [1,7,0],[4,7,1],[1,11,2],[4,11,0],[11,3,3],[8,12,1],
  [1,19,1],[4,19,2],[1,23,3],[4,23,0],[8,23,2],[11,23,1],[11,29,3],
 ];
 for(const [x,y,variant] of houses)buildings.push({kind:'house',rect:rect(x,y,2,2),variant});
 const trees:[number,number,number][]=[
  [1,2,2],[12,7,0],[11,18,2],[12,27,2],[1,29,0],
  [17,3,1],[19,3,0],[18,4,1],[20,5,1],[19,6,0],[17,7,2],[21,8,0],
  [42,5,1],[44,6,0],[45,7,1],[43,8,1],[47,9,1],[45,10,0],[42,11,0],[46,12,1],
  [20,22,0],[19,24,1],[21,25,1],[23,24,0],[24,26,1],[19,27,2],[22,28,0],[25,29,1],[20,30,1],
  [33,22,0],[35,27,1],[37,28,0],[38,30,2],[45,29,1],[47,26,0],
 ];
 for(const [x,y,variant] of trees)buildings.push({kind:'tree',rect:rect(x,y,1,1),variant});
 for(const building of buildings)if(building.kind!=='core'&&building.kind!=='range'&&building.kind!=='camp')paint(building.rect,'blocked');

 const stations:HomeParts['stations']=[
  {kind:'range',area:range,cell:{x:3,y:3},spots:rectCells(rect(2,1,2,5))},
  {kind:'endurance',area:camp,cell:{x:3,y:28},spots:[28,31].flatMap(y=>[3,5,7,9].map(x=>({x,y})))},
  {kind:'medicine',area:rect(8,8,4,4),cell:{x:9,y:11},spots:rectCells(rect(8,11,4,1))},
  {kind:'shop',area:rect(9,19,3,4),cell:{x:10,y:22},spots:rectCells(rect(9,22,3,1))},
  {kind:'ore',area:rect(29,0,4,3),cell:{x:30,y:2},spots:rectCells(rect(29,2,4,1))},
 ];
 return {terrain,stations,buildings,layout:{wallColumn:14,core,spawnColumn:width-1},entry:{x:4,y:16}};
}

export const campDimensions=(config:GameConfig)=>config.maps.home??config.maps;


export function campMapFor(id:string,width:number,height:number):MapView {
 const expanded=width===50&&height===34;
 const home=expanded?expandedHome(width,height):width===36&&height===26?templateHome(width,height):genericHome(width,height);
 const walkable:Cell[]=[];for(let y=0;y<height;y++)for(let x=0;x<width;x++)if(!['water','blocked'].includes(home.terrain[y*width+x]!))walkable.push({x,y});
 const map:MapView={id,kind:'camp',width,height,seed:expanded?EXPANDED_HOME_SEED:'home-v2',generatorVersion:2,fingerprint:'',terrain:home.terrain,walkable,buildable:[],fortSlots:[],entryCells:[home.entry],routes:[],stations:home.stations,buildings:home.buildings,layout:home.layout};
 map.fingerprint=mapFingerprint({width,height,terrain:home.terrain,stations:home.stations,buildings:home.buildings,layout:home.layout});
 // Build-time assertion (spec): every station spot, the whole wall column, the core rect and the walkable spawn column are reachable from the entry.
 const reached=new Set(reachable(map,home.entry).map(c=>c.x+','+c.y));
 const must:Cell[]=[...home.stations.flatMap(s=>s.spots??[]),...rectCells(home.layout.core),...Array.from({length:height},(_,y)=>({x:home.layout.wallColumn,y})),...Array.from({length:height},(_,y)=>({x:home.layout.spawnColumn,y})).filter(c=>isWalkable(map,c))];
 if(!must.every(c=>reached.has(c.x+','+c.y)))throw new Error('INVALID_CONFIG');
 validateMap(map);return map;
}
// The entrance moved to the other side of the shop. Existing paths stay valid.
export function relocateTownShop(map:MapView):boolean {
 if(map.seed!=='home-v2'||map.width!==36||map.height!==26)return false;
 const shop=map.stations.find(s=>s.kind==='shop');
 if(!shop||!sameCell(shop.cell,{x:6,y:14}))return false;
 validateMap(map);
 const {width,height,terrain,buildings,layout}=map;
 if(!buildings||!layout)throw new Error('INVALID_WORLD');
 map.stations=map.stations.map(s=>s===shop?townShop():s);
 map.fingerprint=mapFingerprint({width,height,terrain,stations:map.stations,buildings,layout});
 return true;
}
// Walkable cells orthogonally next to the town market; ore is traded from one of them.
export function marketEntranceCells(map:MapView):Cell[] {
 const market=(map.buildings??[]).find(b=>b.kind==='market');if(!market)return [];
 const r=market.rect,inside=(c:Cell)=>c.x>=r.x&&c.x<r.x+r.width&&c.y>=r.y&&c.y<r.y+r.height;
 const seen=new Map<string,Cell>();
 for(const c of rectCells(r))for(const [dx,dy] of [[1,0],[0,1],[-1,0],[0,-1]]){const n={x:c.x+dx!,y:c.y+dy!};if(n.x<0||n.y<0||n.x>=map.width||n.y>=map.height||inside(n)||!isWalkable(map,n))continue;seen.set(n.x+','+n.y,n);}
 return [...seen.values()].sort((a,b)=>a.y-b.y||a.x-b.x);
}
// The house on the town market cell becomes the market. Terrain is unchanged (the cells are already blocked).
export function installTownMarket(map:MapView):boolean {
 if(map.seed!=='home-v2'||map.width!==36||map.height!==26)return false;
 const {width,height,terrain,stations,buildings,layout}=map;
 if(!buildings||!layout||buildings.some(b=>b.kind==='market'))return false;
 const house=buildings.find(b=>b.kind==='house'&&b.rect.x===TOWN_MARKET.x&&b.rect.y===TOWN_MARKET.y&&b.rect.width===TOWN_MARKET.width&&b.rect.height===TOWN_MARKET.height);
 if(!house)return false;
 const next=buildings.map(b=>b===house?{kind:'market' as const,rect:{...TOWN_MARKET},variant:0}:b);
 map.buildings=next;
 map.fingerprint=mapFingerprint({width,height,terrain,stations,buildings:next,layout});
 validateMap(map);
 return true;
}
export function generateCamp(id:string,config:GameConfig):MapView {const {width,height}=campDimensions(config);return campMapFor(id,width,height);}
/** v1 home (run24 and older): kept only for reading legacy worlds and for the upgrade fixture of the tests. */
export function generateCampV1(id:string,config:GameConfig):MapView {
 const {width,height}=config.maps;const terrain:MapView['terrain']=[];
 for(let y=0;y<height;y++)for(let x=0;x<width;x++)terrain.push(x===0||y===0?'blocked':x>=width-5&&y<Math.min(7,height-7)?'water':x===Math.floor(width/2)||y===Math.floor(height/2)?'road':'grass');
 const nearX=Math.max(2,Math.round(5*width/36)),farX=Math.max(4,Math.round(9*width/36)),nearY=Math.max(2,Math.round(5*height/26)),farY=Math.max(4,Math.round(9*height/26));
 const stations:MapView['stations']=[{kind:'range',cell:{x:nearX,y:nearY}},{kind:'endurance',cell:{x:farX,y:nearY}},{kind:'medicine',cell:{x:nearX,y:farY}},{kind:'ore',cell:{x:width-8,y:height-5}},{kind:'shop',cell:{x:farX,y:farY}}];
 for(const s of stations)terrain[s.cell.y*width+s.cell.x]='dirt';
 const walkable:Cell[]=[];for(let y=0;y<height;y++)for(let x=0;x<width;x++)if(!['water','blocked'].includes(terrain[y*width+x]!))walkable.push({x,y});
 const map:MapView={id,kind:'camp',width,height,seed:'home-v1',generatorVersion:1,fingerprint:'',terrain,walkable,buildable:[],fortSlots:[{x:Math.floor(width/2)-2,y:height-7},{x:Math.floor(width/2)+2,y:height-7}],entryCells:[{x:Math.floor(width/2),y:Math.floor(height/2)}],routes:[],stations};
 map.fingerprint=mapFingerprint({width,height,terrain,stations});validateMap(map);return map;
}
const validatedMaps=new Map<string,true>();
export function validateMap(map:MapView):void {
 if(!isMapView(map)||(map.kind==='td'?![1,2,3].includes(map.generatorVersion):![1,2].includes(map.generatorVersion)))throw new Error('INVALID_WORLD');
 const signature=JSON.stringify(map);if(validatedMaps.has(signature))return;validateMapGeometry(map);
 validatedMaps.set(signature,true);if(validatedMaps.size>32)validatedMaps.delete(validatedMaps.keys().next().value!);
}
function validateMapGeometry(map:MapView):void {
 const keys=new Set(map.walkable.map(c=>c.x+','+c.y));if(keys.size!==map.walkable.length)throw new Error('INVALID_WORLD');
 for(let y=0;y<map.height;y++)for(let x=0;x<map.width;x++)if(keys.has(x+','+y)!==!['water','blocked'].includes(map.terrain[y*map.width+x]!))throw new Error('INVALID_WORLD');
 if(map.entryCells.length<1||map.entryCells.some(c=>!isWalkable(map,c)))throw new Error('INVALID_WORLD');
 const reached=new Set(reachable(map,map.entryCells[0]!).map(c=>c.x+','+c.y));
 const validCells=(cells:Cell[])=>new Set(cells.map(c=>c.x+','+c.y)).size===cells.length&&cells.every(c=>reached.has(c.x+','+c.y));
 if(!validCells(map.buildable)||!validCells(map.fortSlots)||!validCells(map.entryCells)||map.stations.some(s=>!reached.has(s.cell.x+','+s.cell.y)))throw new Error('INVALID_WORLD');
 if(map.kind!=='td'){
  if(map.generatorVersion===2)return validateHomeV2(map,reached);
  if(map.generation!==undefined||map.routes.length!==0||map.buildable.length!==0||map.stations.length!==5||new Set(map.stations.map(s=>s.kind)).size!==5||map.buildings!==undefined||map.layout!==undefined||map.stations.some(s=>s.spots!==undefined||s.area!==undefined)||map.fingerprint!==mapFingerprint({width:map.width,height:map.height,terrain:map.terrain,stations:map.stations}))throw new Error('INVALID_WORLD');return;
 }
 if(map.routes.length<1||map.routes.length>3||map.stations.length!==0||map.fortSlots.length!==0||new Set(map.routes.map(r=>r.id)).size!==map.routes.length)throw new Error('INVALID_WORLD');
 if(map.generatorVersion===1){
  if(map.routes.length<1||map.routes.length>3||map.buildable.length<18||map.generation!==undefined||map.fingerprint!==legacyTdFingerprint(map))throw new Error('INVALID_WORLD');
  validateLegacyTDRoutes(map,reached);return;
 }
 if(!map.generation||map.generation.attempts<1||map.generation.attempts>32||!['invalid-candidates','repeated-layout','mixed',null].includes(map.generation.fallbackReason)||map.fingerprint!==semanticFingerprint(map))throw new Error('INVALID_WORLD');
 validateRoutes(map,reached);
}
// Home v2 geometry (run25): layout, buildings and the fingerprint over them; every station has spots and an area, all spots reachable.
function validateHomeV2(map:MapView,reached:Set<string>):void {
 const L=map.layout,B=map.buildings;
 if(!L||!B||map.generation!==undefined||map.routes.length!==0||map.buildable.length!==0||map.fortSlots.length!==0||map.stations.length!==5||new Set(map.stations.map(s=>s.kind)).size!==5||map.fingerprint!==mapFingerprint({width:map.width,height:map.height,terrain:map.terrain,stations:map.stations,buildings:B,layout:L}))throw new Error('INVALID_WORLD');
 const reachedCell=(c:Cell)=>isWalkable(map,c)&&reached.has(c.x+','+c.y);
 if(B.filter(b=>b.kind==='core').length!==1||L.wallColumn<1||L.wallColumn>=map.width-1||L.spawnColumn!==map.width-1||!rectCells(L.core).every(reachedCell))throw new Error('INVALID_WORLD');
 for(let y=0;y<map.height;y++){if(!reachedCell({x:L.wallColumn,y}))throw new Error('INVALID_WORLD');if(isWalkable(map,{x:L.spawnColumn,y})&&!reachedCell({x:L.spawnColumn,y}))throw new Error('INVALID_WORLD');}
 for(const s of map.stations){if(!s.spots||s.spots.length<1||!s.area||!s.spots.some(c=>sameCell(c,s.cell))||!s.spots.every(reachedCell)||new Set(s.spots.map(c=>c.x+','+c.y)).size!==s.spots.length)throw new Error('INVALID_WORLD');}
}
function validateLegacyTDRoutes(map:MapView,reached:Set<string>):void {
 const routeKeys=new Set(map.routes.flatMap(r=>r.cells.map(c=>c.x+','+c.y))),buildKeys=new Set(map.buildable.map(c=>c.x+','+c.y));
 if(map.buildable.some(c=>routeKeys.has(c.x+','+c.y)))throw new Error('INVALID_WORLD');
 for(const r of map.routes){
  const edge=(c:Cell)=>c.x===0||c.y===0||c.x===map.width-1||c.y===map.height-1;
  if(r.cells.length<18||r.cells.length>90||!sameCell(r.cells[0]!,r.spawn)||!sameCell(r.cells[r.cells.length-1]!,r.finish)||!edge(r.spawn)||!edge(r.finish)||new Set(r.cells.map(c=>c.x+','+c.y)).size!==r.cells.length||r.cells.some(c=>!reached.has(c.x+','+c.y))||r.cells.some((c,i)=>i>0&&Math.abs(c.x-r.cells[i-1]!.x)+Math.abs(c.y-r.cells[i-1]!.y)!==1))throw new Error('INVALID_WORLD');
  const interior=r.cells.slice(1,-1),covered=interior.filter(c=>[{x:c.x+1,y:c.y},{x:c.x-1,y:c.y},{x:c.x,y:c.y+1},{x:c.x,y:c.y-1}].some(n=>buildKeys.has(n.x+','+n.y))).length;
  if(covered/interior.length<.4)throw new Error('INVALID_WORLD');
 }
}
function validateRoutes(map:MapView,reached:Set<string>):void {
 // v2 routes were capped at 90 cells; v3 routes are bounded by the generator's width-relative length rule (U3), so here only by the map area.
 const routeKeys=new Set<string>(),buildKeys=new Set(map.buildable.map(c=>c.x+','+c.y)),endpoints=new Set<string>(),maxCells=map.generatorVersion===2?90:map.width*map.height;
 for(const r of map.routes){
  const edge=(c:Cell)=>c.x===0||c.y===0||c.x===map.width-1||c.y===map.height-1;
  const routeSet=new Set(r.cells.map(c=>c.x+','+c.y));
  if(r.cells.length<18||r.cells.length>maxCells||routeSet.size!==r.cells.length||!sameCell(r.cells[0]!,r.spawn)||!sameCell(r.cells[r.cells.length-1]!,r.finish)||sameCell(r.spawn,r.finish)||!edge(r.spawn)||!edge(r.finish)||!r.cells.every(c=>reached.has(c.x+','+c.y))||r.cells.some((c,i)=>i>0&&Math.abs(c.x-r.cells[i-1]!.x)+Math.abs(c.y-r.cells[i-1]!.y)!==1))throw new Error('INVALID_WORLD');
  const spawnKey=r.spawn.x+','+r.spawn.y,finishKey=r.finish.x+','+r.finish.y;if(endpoints.has(spawnKey)||endpoints.has(finishKey)||spawnKey===finishKey)throw new Error('INVALID_WORLD');endpoints.add(spawnKey);endpoints.add(finishKey);
  for(const c of r.cells){const key=c.x+','+c.y;if(map.terrain[c.y*map.width+c.x]!=='road'||routeKeys.has(key))throw new Error('INVALID_WORLD');routeKeys.add(key);}
  const interior=r.cells.slice(1,-1),covered=interior.filter(c=>[{x:c.x+1,y:c.y},{x:c.x-1,y:c.y},{x:c.x,y:c.y+1},{x:c.x,y:c.y-1}].some(n=>buildKeys.has(n.x+','+n.y))).length;
  if(covered/interior.length<.4)throw new Error('INVALID_WORLD');
 }
 if(map.buildable.some(c=>routeKeys.has(c.x+','+c.y)||map.terrain[c.y*map.width+c.x]==='road')||map.buildable.length<18)throw new Error('INVALID_WORLD');
}
export function reachable(map:MapView,start:Cell):Cell[] {
 const q=[start],seen=new Set([start.x+','+start.y]);for(let i=0;i<q.length;i++){const c=q[i]!;for(const n of [{x:c.x+1,y:c.y},{x:c.x-1,y:c.y},{x:c.x,y:c.y+1},{x:c.x,y:c.y-1}])if(isWalkable(map,n)&&!seen.has(n.x+','+n.y)){seen.add(n.x+','+n.y);q.push(n);}}return q;
}
/** TD start (2026-11-22): `count` heroes spread evenly across the walkable bottom-row cells reachable from the entry; the entry cell if there are none. */
export function tdStartCells(map:MapView,count:number):Cell[] {
 const entry=map.entryCells[0]!,bottom=map.height-1;
 const row=reachable(map,entry).filter(c=>c.y===bottom).sort((a,b)=>a.x-b.x);
 if(!row.length)return Array.from({length:count},()=>({...entry}));
 return Array.from({length:count},(_,i)=>({...row[Math.floor((i+.5)*row.length/count)]!}));
}
function legacyTdFingerprint(map:MapView):string {return mapFingerprint({width:map.width,height:map.height,terrain:map.terrain,stations:map.stations,...{routes:map.routes,buildable:map.buildable}});}
function fnv(value:unknown):string {let hash=2166136261;for(const ch of canonicalJson(value)){hash^=ch.charCodeAt(0);hash=Math.imul(hash,16777619);}return (hash>>>0).toString(16).padStart(8,'0');}
export function semanticTDLayout(map:Pick<MapView,'width'|'height'|'routes'|'buildable'>):{width:number;height:number;routes:Cell[][];buildable:Cell[]} {
 const routes=map.routes.map(r=>r.cells.map(c=>({x:c.x,y:c.y}))).sort((a,b)=>{const x=canonicalJson(a),y=canonicalJson(b);return x<y?-1:x>y?1:0;});
 const buildable=map.buildable.map(c=>({x:c.x,y:c.y})).sort((a,b)=>a.y-b.y||a.x-b.x);
 return {width:map.width,height:map.height,routes,buildable};
}
export function semanticFingerprint(map:Pick<MapView,'width'|'height'|'routes'|'buildable'>):string {return fnv(semanticTDLayout(map));}
export function generateTDMap(seed:string,config:GameConfig,previousFingerprint?:string,mapId?:string):MapView {
 return generateTDMapWithCandidateFactory(seed,config,previousFingerprint,mapId);
}
/** @internal Candidate factory is used only by generator tests to force bounded exhaustion. */
export function generateTDMapWithCandidateFactory(seed:string,config:GameConfig,previousFingerprint?:string,mapId?:string,candidateFactory?:(seedHash:number,attempt:number)=>MapView):MapView {
 if(typeof seed!=='string'||seed.length===0||seed.length>256)throw new Error('INVALID_CONFIG');
 let hash=2166136261;for(const ch of seed){hash^=ch.charCodeAt(0);hash=Math.imul(hash,16777619);}hash>>>=0;
 const ordinaryLimit=config.maps.maxGenerationAttempts;if(!Number.isInteger(ordinaryLimit)||ordinaryLimit<1||ordinaryLimit>32)throw new Error('INVALID_CONFIG');
 let sawValid=false,sawInvalid=false;
 for(let attempt=0;attempt<ordinaryLimit;attempt++){
  let map:MapView;try{map=candidateFactory?candidateFactory(hash,attempt):candidate(seed,hash,attempt,config,mapId);validateMap(map);sawValid=true;}catch{sawInvalid=true;continue;}
  if(semanticFingerprint(map)!==previousFingerprint){map.generation={attempts:attempt+1,fallbackReason:null};return map;}
 }
 const fallbackReason:NonNullable<MapView['generation']>['fallbackReason']=sawValid?(sawInvalid?'mixed':'repeated-layout'):'invalid-candidates';
 for(let offset=0;offset<64;offset++){
  let map:MapView;try{map=candidate(seed,hash,ordinaryLimit+offset,config,mapId);validateMap(map);}catch{continue;}
  if(semanticFingerprint(map)!==previousFingerprint){map.generation={attempts:ordinaryLimit,fallbackReason};return map;}
 }
 // This can only happen if a caller supplies an unusable previous fingerprint space/configuration.
 throw new Error('MAP_GENERATION_FAILED');
}
/** U3 (2026-11-14): every generated TD route is ceil(routeLengthMin×width)…floor(routeLengthMax×width) cells long. */
export function routeLengthBounds(width:number,config:Pick<GameConfig,'maps'>):{min:number;max:number} {
 return {min:Math.ceil(config.maps.routeLengthMin*width-1e-9),max:Math.floor(config.maps.routeLengthMax*width+1e-9)};
}
// Seeded PRNG (mulberry32) over the FNV hash of seed and attempt: the same generator version, seed, attempt and configuration give the same map.
function seededRandom(seed:string,attempt:number):()=>number {
 let a=parseInt(fnv([seed,attempt,'td-v3']),16)>>>0;
 return ()=>{a=(a+0x6D2B79F5)>>>0;let t=a;t=Math.imul(t^(t>>>15),t|1);t^=t+Math.imul(t^(t>>>7),t|61);return ((t^(t>>>14))>>>0)/4294967296;};
}
const TURN_SPACING=3;
/** One left-to-right road inside rows lo..hi with vertical runs at increasing columns (D-1, D-2): x never decreases, so cells never repeat. */
function bandRoute(random:()=>number,width:number,lo:number,hi:number,minExtra:number,maxExtra:number):Cell[]|null {
 const int=(a:number,b:number)=>a+Math.floor(random()*(b-a+1)),maxRun=hi-lo,columns=width-2,maxRuns=columns<1?0:Math.floor((columns-1)/TURN_SPACING)+1;
 const top=Math.min(maxExtra,maxRun*maxRuns);if(top<minExtra)return null;
 for(let tries=0;tries<24;tries++){
  const extra=int(minExtra,top),runs=extra===0?0:int(Math.max(1,Math.ceil(extra/Math.max(1,maxRun))),Math.min(maxRuns,extra));
  const parts:number[]=Array(runs).fill(1);for(let left=extra-runs;left>0;){const i=int(0,runs-1);if(parts[i]!<maxRun){parts[i]!++;left--;}}
  let y=int(lo,hi);const startY=y,moves:number[]=[];let ok=true;
  for(const len of parts){const up=y-lo>=len,down=hi-y>=len;if(!up&&!down){ok=false;break;}const dir=up&&down?(random()<.5?-1:1):up?-1:1;moves.push(dir*len);y+=dir*len;}
  if(!ok)continue;
  const slack=columns-(TURN_SPACING*(runs-1)+1),offsets=Array.from({length:runs},()=>int(0,slack)).sort((a,b)=>a-b),turnAt=new Map(offsets.map((s,j)=>[1+s+TURN_SPACING*j,moves[j]!]));
  const cells:Cell[]=[];y=startY;
  for(let x=0;x<width;x++){cells.push({x,y});const move=turnAt.get(x);if(move)for(let s=0;s<Math.abs(move);s++){y+=Math.sign(move);cells.push({x,y});}}
  return cells;
 }
 return null;
}
/** Generator v3 (8.4, C-5/U3): bent routes of bounded length in separate row bands, impassable water/rock zones away from the roads, cosmetic decor. */
function candidate(seed:string,hash:number,attempt:number,config:GameConfig,mapId?:string):MapView {
 const {width,height}=config.maps,random=seededRandom(seed,attempt),int=(a:number,b:number)=>a+Math.floor(random()*(b-a+1));
 const bounds=routeLengthBounds(width,config),minExtra=Math.max(0,bounds.min-width),maxExtra=bounds.max-width;if(maxExtra<minExtra)throw new Error('MAP_GENERATION_FAILED');
 // Rows 0 and height-1 stay off-road (the hero entry is on the bottom edge); routes live in disjoint row bands one free row apart (D-3).
 const rows=height-2,maxRuns=Math.floor((width-3)/TURN_SPACING)+1,bandHeight=(n:number)=>Math.floor((rows-(n-1))/n),fits=(n:number)=>bandHeight(n)>=2&&(bandHeight(n)-1)*maxRuns>=Math.ceil(minExtra*1.25);
 let count=1+((hash+attempt)%3);while(count>1&&!fits(count))count--;if(bandHeight(count)<1)throw new Error('MAP_GENERATION_FAILED');
 const heights:number[]=Array(count).fill(bandHeight(count));for(let extra=rows-(count-1)-bandHeight(count)*count;extra>0;extra--)heights[int(0,count-1)]!++;
 const terrain:MapView['terrain']=Array(width*height).fill('grass'),routes:MapView['routes']=[];let lo=1;
 for(let i=0;i<count;i++){
  const hi=lo+heights[i]!-1,cells=bandRoute(random,width,lo,hi,minExtra,maxExtra);if(!cells)throw new Error('MAP_GENERATION_FAILED');
  // Monsters walk right-to-left: spawn on the right edge, finish on the left edge.
  cells.reverse();
  routes.push({id:'route_'+i,cells,spawn:{...cells[0]!},finish:{...cells[cells.length-1]!}});for(const c of cells)terrain[c.y*width+c.x]='road';lo=hi+2;
 }
 const entry={x:Math.floor(width/2),y:height-1},idx=(x:number,y:number)=>y*width+x;
 // Obstacles keep one free ring around every road cell and the entry, so road neighbours stay buildable (D-4).
 const reserved=new Uint8Array(width*height);
 for(const c of [...routes.flatMap(r=>r.cells),entry])for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){const x=c.x+dx,y=c.y+dy;if(x>=0&&y>=0&&x<width&&y<height)reserved[idx(x,y)]=1;}
 const open=(x:number,y:number)=>x>=0&&y>=0&&x<width&&y<height&&!reserved[idx(x,y)]&&terrain[idx(x,y)]==='grass';
 const passable=(t:string|undefined)=>t!=='water'&&t!=='blocked',connected=()=>{
  const seen=new Uint8Array(width*height),q=[idx(entry.x,entry.y)];seen[q[0]!]=1;let total=0;for(const t of terrain)if(passable(t))total++;
  for(let i=0;i<q.length;i++){const k=q[i]!,x=k%width,y=Math.floor(k/width);for(const [nx,ny] of [[x+1,y],[x-1,y],[x,y+1],[x,y-1]] as const){if(nx<0||ny<0||nx>=width||ny>=height)continue;const j=idx(nx,ny);if(!seen[j]&&passable(terrain[j])){seen[j]=1;q.push(j);}}}
  return q.length===total;
 };
 const area=width*height,zones=int(1+Math.floor(area/400),2+Math.floor(area/150));
 for(let z=0;z<zones;z++){
  const free:number[]=[];for(let k=0;k<area;k++)if(open(k%width,Math.floor(k/width)))free.push(k);if(!free.length)break;
  const kind:'water'|'blocked'=random()<.5?'water':'blocked',size=int(3,Math.max(3,Math.floor(area/60))),start=free[int(0,free.length-1)]!,zone=[start];terrain[start]=kind;
  for(let grow=1;grow<size;grow++){const from=zone[int(0,zone.length-1)]!,x=from%width,y=Math.floor(from/width),[nx,ny]=[[x+1,y],[x-1,y],[x,y+1],[x,y-1]][int(0,3)]!;if(open(nx!,ny!)){terrain[idx(nx!,ny!)]=kind;zone.push(idx(nx!,ny!));}}
  if(!connected())for(const k of zone)terrain[k]='grass';
 }
 // Decor: walkable stone/dirt patches; cosmetic terrain is outside the semantic fingerprint.
 for(let d=int(3,3+Math.floor(area/150));d>0;d--){const k=int(0,area-1),kind=random()<.5?'stone':'dirt';for(const j of [k,k+1,k+width])if(j<area&&terrain[j]==='grass'&&Math.floor(j/width)===Math.floor(k/width)+(j===k+width?1:0))terrain[j]=kind;}
 const walkable:Cell[]=[];for(let y=0;y<height;y++)for(let x=0;x<width;x++)if(passable(terrain[idx(x,y)]))walkable.push({x,y});
 const buildable=walkable.filter(c=>terrain[idx(c.x,c.y)]!=='road');
 const semanticId='td_'+hash.toString(16)+'_'+attempt,id=mapId??semanticId;
 const map:MapView={id,kind:'td',width,height,seed,generatorVersion:3,fingerprint:'',generation:{attempts:1,fallbackReason:null},terrain,walkable,buildable,fortSlots:[],entryCells:[entry],routes,stations:[]};map.fingerprint=semanticFingerprint(map);return map;
}
// Direct check (D-18) that accepts exactly what isCell accepts: a plain object whose only own keys are the enumerable data properties x and y,
// safe integers inside the map, on a cell that is neither water nor blocked.
const cellCoordinate=(c:object,key:'x'|'y',size:number):number=>{const d=Object.getOwnPropertyDescriptor(c,key);return d&&d.enumerable&&Object.hasOwn(d,'value')&&Number.isSafeInteger(d.value)&&d.value>=0&&d.value<size?d.value:-1;};
export function isWalkable(map:MapView,c:Cell):boolean {
 if(typeof c!=='object'||c===null||Object.getPrototypeOf(c)!==Object.prototype||Reflect.ownKeys(c).length!==2)return false;
 const x=cellCoordinate(c,'x',map.width),y=cellCoordinate(c,'y',map.height);if(x<0||y<0)return false;const terrain=map.terrain[y*map.width+x];return terrain!=='water'&&terrain!=='blocked';
}
export const STRUCTURE_WORK_RANGE=1;
export const isStructureWorkCell=(cell:Cell,target:Cell):boolean=>Math.abs(cell.x-target.x)+Math.abs(cell.y-target.y)<=STRUCTURE_WORK_RANGE;
export function structureWorkCells(target:Cell):Cell[] {
 const {x,y}=target;
 return [{x,y:y-1},{x:x-1,y},target,{x:x+1,y},{x,y:y+1}];
}
// Breadth-first search over typed arrays. Neighbour order breaks ties between shortest routes.
const STEPS:readonly (readonly [number,number])[]=[[1,0],[0,1],[-1,0],[0,-1]];
const VERTICAL_FIRST_STEPS:typeof STEPS=[[0,1],[0,-1],[1,0],[-1,0]];
export function walkingDistances(map:MapView,origin:Cell,allowedCell?:(cell:Cell)=>boolean,startsVertical?:Uint8Array):Int32Array {
 const {width,height,terrain}=map,steps=startsVertical?VERTICAL_FIRST_STEPS:STEPS;
 const start=origin.y*width+origin.x;
 const distances=new Int32Array(width*height).fill(-1),queue:number[]=[start];
 distances[start]=0;
 if(startsVertical)startsVertical[start]=0;
 for(let i=0;i<queue.length;i++){
  const index=queue[i]!,x=index%width,y=Math.floor(index/width),nextDistance=distances[index]!+1;
  for(const [dx,dy] of steps){
   const nx=x+dx,ny=y+dy,next=ny*width+nx;
    if(nx<0||ny<0||nx>=width||ny>=height||distances[next]!==-1||terrain[next]==='blocked'||terrain[next]==='water'||allowedCell&&!allowedCell({x:nx,y:ny}))continue;
   distances[next]=nextDistance;
   if(startsVertical)startsVertical[next]=index===start?Number(dy!==0):startsVertical[index]!;
   queue.push(next);
  }
 }
 return distances;
}
// findPath is synchronous and never re-entered, so its three W×H work buffers are reused between calls (reset on every call).
let scratchSize=0,scratchBlocked=new Uint8Array(0),scratchPrev=new Int32Array(0),scratchQueue=new Int32Array(0);
export function findPath(map:MapView,start:Cell,target:Cell,blocked:readonly Cell[]=[],allowedCell?:(cell:Cell)=>boolean,verticalFirst=false):Cell[]|null {
 const steps=verticalFirst?VERTICAL_FIRST_STEPS:STEPS;
 const W=map.width,H=map.height;if(scratchSize!==W*H){scratchSize=W*H;scratchBlocked=new Uint8Array(scratchSize);scratchPrev=new Int32Array(scratchSize);scratchQueue=new Int32Array(scratchSize);}
 const blockedMask=scratchBlocked.fill(0);
 for(const c of blocked)if(Number.isInteger(c.x)&&Number.isInteger(c.y)&&c.x>=0&&c.y>=0&&c.x<W&&c.y<H)blockedMask[c.y*W+c.x]=1;
 if(!isWalkable(map,start)||!isWalkable(map,target)||allowedCell&&(!allowedCell(start)||!allowedCell(target))||blocked.some(c=>c.x===target.x&&c.y===target.y)&&!sameCell(start,target))return null;
 const prev=scratchPrev.fill(-2),queue=scratchQueue;let head=0,tail=0;
 const startKey=start.y*W+start.x,goal=target.y*W+target.x;prev[startKey]=-1;queue[tail++]=startKey;
 while(head<tail){const k=queue[head++]!;
  if(k===goal){const route:Cell[]=[];let r=k;while(r!==-1){route.unshift({x:r%W,y:Math.floor(r/W)});r=prev[r]!;}return route;}
  const cx=k%W,cy=Math.floor(k/W);
  for(const [dx,dy] of steps){const x=cx+dx,y=cy+dy;
   if(x<0||y<0||x>=W||y>=H)continue;const terrain=map.terrain[y*W+x];if(terrain==='water'||terrain==='blocked')continue;
   if(allowedCell&&!allowedCell({x,y}))continue;const j=y*W+x;if(blockedMask[j]||prev[j]!==-2)continue;
   prev[j]=k;queue[tail++]=j;}
 }
 return null;
}



