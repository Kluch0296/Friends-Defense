import type {BuildingKind,HullView,MapView,Rect} from '../src/shared/contracts.js';
import {isWallGate} from '../src/shared/home-walls.js';
/**
 * run25: the home town drawn in code. paintTown paints the static layer (terrain, mountains, buildings, yards) once per (map, cell
 * size) into an offscreen canvas; walls, the core crystal and barricades change with hp and are painted every frame. One light
 * from the top left, shadows to the bottom right, the atlas palette (warm wood, brass, grey-blue stone, dark brown outlines).
 * Everything is plain Canvas2D paths in the world plane (no transforms), so it also works unchanged on a recording test context.
 */
type Ctx=CanvasRenderingContext2D;type Terrain=MapView['terrain'][number];
export type TileKey='grass'|'earth'|'path'|'water';
/** Draws one terrain material crop into a destination rectangle; false when the art is not available. */
export type TileDrawer=(key:TileKey,x:number,y:number,dx:number,dy:number,dw:number,dh:number)=>boolean;
export const FLAT:Record<TileKey,string>={grass:'#365A42',earth:'#8A6849',path:'#A18C66',water:'#486E78'};
const INK='#2B1F17',SHADOW='rgba(14,24,14,.32)';
/** A home map with town buildings (the v2 template); generic and TD maps keep the classic tiles and station sprites. */
export const isTown=(map:Pick<MapView,'buildings'>):boolean=>!!map.buildings?.some(b=>b.kind!=='core');
export const coreRect=(map:Pick<MapView,'layout'|'buildings'>):Rect|null=>map.layout?.core??map.buildings?.find(b=>b.kind==='core')?.rect??null;
export function hash(x:number,y:number,salt=0):number{let h=Math.imul(x|0,374761393)+Math.imul(y|0,668265263)+Math.imul(salt|0,2246822519)|0;h=Math.imul(h^(h>>>13),1274126177);h^=h>>>16;return (h>>>0)/4294967296;}
const lin=(c:Ctx,x0:number,y0:number,x1:number,y1:number,stops:[number,string][]):string|CanvasGradient=>{const g=typeof c.createLinearGradient==='function'?c.createLinearGradient(x0,y0,x1,y1):undefined;if(!g)return stops[0]![1];for(const [o,v] of stops)g.addColorStop(o,v);return g;};
const rad=(c:Ctx,x:number,y:number,r:number,stops:[number,string][]):string|CanvasGradient=>{const g=typeof c.createRadialGradient==='function'?c.createRadialGradient(x,y,0,x,y,Math.max(.01,r)):undefined;if(!g)return stops[stops.length-1]![1];for(const [o,v] of stops)g.addColorStop(o,v);return g;};
function rr(c:Ctx,x:number,y:number,w:number,h:number,r:number|[number,number,number,number]){const [a,b,d,e]=typeof r==='number'?[r,r,r,r]:r,m=Math.min(w,h)/2,tl=Math.min(a,m),tr=Math.min(b,m),br=Math.min(d,m),bl=Math.min(e,m);c.beginPath();c.moveTo(x+tl,y);c.lineTo(x+w-tr,y);if(tr)c.arcTo(x+w,y,x+w,y+tr,tr);else c.lineTo(x+w,y);c.lineTo(x+w,y+h-br);if(br)c.arcTo(x+w,y+h,x+w-br,y+h,br);else c.lineTo(x+w,y+h);c.lineTo(x+bl,y+h);if(bl)c.arcTo(x,y+h,x,y+h-bl,bl);else c.lineTo(x,y+h);c.lineTo(x,y+tl);if(tl)c.arcTo(x,y,x+tl,y,tl);else c.lineTo(x,y);c.closePath();}
function poly(c:Ctx,pts:number[],fill?:string|CanvasGradient,stroke?:string,lw=1){c.beginPath();c.moveTo(pts[0]!,pts[1]!);for(let i=2;i<pts.length;i+=2)c.lineTo(pts[i]!,pts[i+1]!);c.closePath();if(fill!==undefined){c.fillStyle=fill;c.fill();}if(stroke){c.strokeStyle=stroke;c.lineWidth=lw;c.stroke();}}
function disc(c:Ctx,x:number,y:number,r:number,fill:string|CanvasGradient,stroke?:string,lw=1){c.beginPath();c.arc(x,y,Math.max(.1,r),0,Math.PI*2);c.fillStyle=fill;c.fill();if(stroke){c.strokeStyle=stroke;c.lineWidth=lw;c.stroke();}}
function oval(c:Ctx,x:number,y:number,rx:number,ry:number,fill:string){c.beginPath();c.ellipse(x,y,Math.max(.1,rx),Math.max(.1,ry),0,0,Math.PI*2);c.fillStyle=fill;c.fill();}
function seg(c:Ctx,x0:number,y0:number,x1:number,y1:number,color:string,lw:number){c.beginPath();c.moveTo(x0,y0);c.lineTo(x1,y1);c.strokeStyle=color;c.lineWidth=lw;c.stroke();}
const ROOFS:[string,string,string][]=[['#B4553A','#7E3523','#D27552'],['#5A7590','#3D5268','#7E9AB4'],['#6E8C40','#4A6229','#8FAE5B'],['#C99B45','#94702D','#E2BE6E']];
const WALLS=['#E8D7B2','#BDB7A8','#B98C5C','#ECE0C2'];

export function paintTown(c:Ctx,map:MapView,tile:TileDrawer|null,ox:number,oy:number,S:number){
 const W=map.width,H=map.height,X=(x:number)=>ox+x*S,Y=(y:number)=>oy+y*S,lw=Math.max(1,S*.04),detail=S>=12;
 const owner:(BuildingKind|null)[]=new Array(W*H).fill(null);for(const b of map.buildings??[])for(let y=b.rect.y;y<b.rect.y+b.rect.height;y++)for(let x=b.rect.x;x<b.rect.x+b.rect.width;x++)if(x>=0&&y>=0&&x<W&&y<H)owner[y*W+x]=b.kind;
 const inside=(x:number,y:number)=>x>=0&&y>=0&&x<W&&y<H,t=(x:number,y:number):Terrain|null=>inside(x,y)?map.terrain[y*W+x]!:null,own=(x:number,y:number)=>inside(x,y)?owner[y*W+x]!:null;
 const mountain=(x:number,y:number)=>t(x,y)==='blocked'&&own(x,y)===null,rocky=(x:number,y:number)=>!inside(x,y)||mountain(x,y)||own(x,y)==='mine';
 const grassy=(x:number,y:number)=>{const k=t(x,y);return k==='grass'||(k==='blocked'&&!rocky(x,y));};
 const cell=(x:number,y:number)=>{const x0=Math.floor(X(x)),y0=Math.floor(Y(y));return {x0,y0,w:Math.floor(X(x+1))-x0,h:Math.floor(Y(y+1))-y0};};
 const material=(key:TileKey,x:number,y:number)=>{const q=cell(x,y);if(!(tile&&tile(key,x,y,q.x0,q.y0,q.w,q.h))){c.fillStyle=FLAT[key];c.fillRect(q.x0,q.y0,q.w,q.h);}};
 // Convex corners of water and rock are rounded, so the lake and the massif read as shapes, not squares.
 const radii=(x:number,y:number,same:(x:number,y:number)=>boolean,r:number):[number,number,number,number]=>[!same(x,y-1)&&!same(x-1,y)?r:0,!same(x,y-1)&&!same(x+1,y)?r:0,!same(x,y+1)&&!same(x+1,y)?r:0,!same(x,y+1)&&!same(x-1,y)?r:0];
 const water=(x:number,y:number)=>!inside(x,y)||t(x,y)==='water';
 // 1. ground materials
 for(let y=0;y<H;y++)for(let x=0;x<W;x++){const k=t(x,y)!;
  if(k==='road')material('path',x,y);else if(k==='dirt')material('earth',x,y);else if(k==='stone')stone(x,y);
  else if(k==='water'){const r=radii(x,y,water,S*.5);if(r.some(v=>v>0)){material('grass',x,y);const q=cell(x,y);c.save();rr(c,q.x0,q.y0,q.w,q.h,r);c.clip();material('water',x,y);c.restore();}else material('water',x,y);}
  else material('grass',x,y);}
 function stone(x:number,y:number){const q=cell(x,y);c.fillStyle='#6F695D';c.fillRect(q.x0,q.y0,q.w,q.h);if(S<7)return;
  const n=S>=30?3:2,s=q.w/n,shade=['#9C9584','#A8A190','#928B7B','#B2AB98','#A09886'];
  for(let j=0;j<n;j++)for(let i=-1;i<n;i++){const off=(y*n+j)%2?s/2:0,bx=q.x0+i*s+off,by=q.y0+j*s,bw=s,x0=Math.max(q.x0,bx+1),x1=Math.min(q.x0+q.w,bx+bw-1);if(x1-x0<1)continue;
   const v=hash(x*7+i,y*7+j,3);c.fillStyle=shade[Math.floor(v*shade.length)]!;c.fillRect(x0,by+1,x1-x0,s-2);
   if(detail){c.fillStyle='rgba(255,250,235,.22)';c.fillRect(x0,by+1,x1-x0,Math.max(1,s*.12));c.fillStyle='rgba(30,25,20,.22)';c.fillRect(x0,by+s-1-Math.max(1,s*.12),x1-x0,Math.max(1,s*.12));}}}
 // concave lake corners: a land cell with water on two sides and the diagonal gets a rounded water fillet
 const wet=(x:number,y:number)=>t(x,y)==='water';
 for(let y=0;y<H;y++)for(let x=0;x<W;x++){if(wet(x,y)||!inside(x,y))continue;const q=cell(x,y),r=S*.3;for(const [dx,dy] of [[-1,-1],[1,-1],[1,1],[-1,1]] as [number,number][]){if(!(wet(x+dx,y)&&wet(x,y+dy)&&wet(x+dx,y+dy)))continue;
  const cx=dx<0?q.x0:q.x0+q.w,cy=dy<0?q.y0:q.y0+q.h,ox2=cx-dx*r,oy2=cy-dy*r;
  c.save();c.beginPath();c.moveTo(cx,cy);c.lineTo(cx-dx*r,cy);c.arc(ox2,oy2,r,Math.atan2(dy,0),Math.atan2(0,dx),(dx*dy)>0);c.closePath();c.clip();material('water',x,y);c.restore();
  for(const [color,width,d] of [['rgba(28,48,44,.55)',S*.07,S*.03],['rgba(226,244,238,.45)',S*.035,S*.13]] as [string,number,number][]){c.beginPath();c.arc(ox2,oy2,r+d,Math.atan2(dy,0),Math.atan2(0,dx),(dx*dy)>0);c.strokeStyle=color;c.lineWidth=Math.max(1,width);c.stroke();}}}
 // 2. water banks: a wet dark rim and a light foam line on land sides
 for(let y=0;y<H;y++)for(let x=0;x<W;x++){if(t(x,y)!=='water')continue;const q=cell(x,y),r=radii(x,y,water,S*.5),land=[!water(x,y-1),!water(x+1,y),!water(x,y+1),!water(x-1,y)];
  for(const [inset,color,width] of [[S*.03,'rgba(28,48,44,.55)',S*.07],[S*.13,'rgba(226,244,238,.45)',S*.035]] as [number,string,number][]){c.beginPath();sides(q.x0,q.y0,q.w,r,land,inset);c.strokeStyle=color;c.lineWidth=Math.max(1,width);c.stroke();}}
 function sides(x0:number,y0:number,s:number,r:[number,number,number,number],land:boolean[],d:number){
  const [tl,tr,br,bl]=r;const corner=(cx:number,cy:number,rad:number,a0:number)=>{if(rad>d){c.moveTo(cx+Math.cos(a0)*(rad-d),cy+Math.sin(a0)*(rad-d));c.arc(cx,cy,rad-d,a0,a0+Math.PI/2);}};
  if(land[0]){c.moveTo(x0+Math.max(tl,0),y0+d);c.lineTo(x0+s-Math.max(tr,0),y0+d);}if(land[1]){c.moveTo(x0+s-d,y0+Math.max(tr,0));c.lineTo(x0+s-d,y0+s-Math.max(br,0));}
  if(land[2]){c.moveTo(x0+Math.max(bl,0),y0+s-d);c.lineTo(x0+s-Math.max(br,0),y0+s-d);}if(land[3]){c.moveTo(x0+d,y0+Math.max(tl,0));c.lineTo(x0+d,y0+s-Math.max(bl,0));}
  if(tl)corner(x0+tl,y0+tl,tl,Math.PI);if(tr)corner(x0+s-tr,y0+tr,tr,-Math.PI/2);if(br)corner(x0+s-br,y0+s-br,br,0);if(bl)corner(x0+bl,y0+s-bl,bl,Math.PI/2);}
 // 3. soft grass fringes over roads, yards, paving and banks
 if(S>=8)for(let y=0;y<H;y++)for(let x=0;x<W;x++){const k=t(x,y);if(k!=='road'&&k!=='dirt'&&k!=='water'&&k!=='stone')continue;const q=cell(x,y);
  const dirs:[number,number][]=[[0,-1],[1,0],[0,1],[-1,0]];dirs.forEach(([dx,dy],side)=>{if(!grassy(x+dx,y+dy))return;
   if(k==='stone'){c.fillStyle='rgba(38,34,28,.45)';const w=Math.max(1,S*.05);if(dx)c.fillRect(dx>0?q.x0+q.w-w:q.x0,q.y0,w,q.h);else c.fillRect(q.x0,dy>0?q.y0+q.h-w:q.y0,q.w,w);return;}
   const n=Math.max(3,Math.round(S/5));for(let i=0;i<n;i++){const v=hash(x*13+side,y*13+i,9),u=(i+.5)/n+(v-.5)*.5/n,len=S*(k==='water'?.07:.06+.1*v),half=S*.5/n*(1.1+v*.5);
    const [ax,ay]=side===0?[q.x0+u*q.w,q.y0]:side===2?[q.x0+u*q.w,q.y0+q.h]:side===1?[q.x0+q.w,q.y0+u*q.h]:[q.x0,q.y0+u*q.h];
    const [nx,ny]=[-dx,-dy],[tx,ty]=[Math.abs(dy),Math.abs(dx)];
    poly(c,[ax-tx*half,ay-ty*half,ax+nx*len+tx*(v-.5)*half,ay+ny*len+ty*(v-.5)*half,ax+tx*half,ay+ty*half],v>.5?'#47722F':'#3D6629');}});}
 // 4. gardens: dirt next to a house is a vegetable plot with furrows and a picket fence
 const garden=(x:number,y:number)=>t(x,y)==='dirt'&&!inArea(x,y)&&[[1,0],[-1,0],[0,1],[0,-1],[1,1],[-1,1],[1,-1],[-1,-1]].some(([dx,dy])=>own(x+dx!,y+dy!)==='house');
 function inArea(x:number,y:number){return (map.buildings??[]).some(b=>(b.kind==='range'||b.kind==='camp')&&x>=b.rect.x&&y>=b.rect.y&&x<b.rect.x+b.rect.width&&y<b.rect.y+b.rect.height)||own(x,y-1)==='mine'||own(x,y-2)==='mine';}
 for(let y=0;y<H;y++)for(let x=0;x<W;x++){if(!garden(x,y))continue;const q=cell(x,y),rows=3,crop=hash(x,y,21);
  for(let i=0;i<rows;i++){const ry=q.y0+(i+.5)*q.h/rows;c.fillStyle='rgba(60,36,20,.55)';c.fillRect(q.x0+S*.06,ry+S*.04,q.w-S*.12,Math.max(1,S*.06));
   if(S<9)continue;const k=Math.max(2,Math.round(S/9));for(let j=0;j<k;j++){const px=q.x0+(j+.5)*q.w/k,v=hash(x*5+j,y*5+i,22);if(crop<.5){disc(c,px,ry,S*.08,v>.3?'#6FA046':'#5C8C3A','#3E5F27',Math.max(.6,S*.015));}else{poly(c,[px,ry+S*.03,px-S*.08,ry-S*.06,px-S*.02,ry],'#7DB24E');poly(c,[px,ry+S*.03,px+S*.08,ry-S*.07,px+S*.02,ry],'#5E9338');if(v>.7)disc(c,px,ry-S*.02,S*.035,'#E0A43A');}}}
  if(S>=10)for(const [dx,dy] of [[0,-1],[1,0],[0,1],[-1,0]] as [number,number][]){if(garden(x+dx,y+dy)||own(x+dx,y+dy)==='house')continue;fence(c,dx?(dx>0?q.x0+q.w-S*.06:q.x0+S*.06):q.x0,dy?(dy>0?q.y0+q.h-S*.06:q.y0+S*.06):q.y0,dx?q.x0+(dx>0?q.w-S*.06:S*.06):q.x0+q.w,dy?q.y0+(dy>0?q.h-S*.06:S*.06):q.y0+q.h,S,'#E8DCC0',dy===0?true:false);}}
 // 5. the massif: rounded rock ground, then overlapping lit peaks (back rows first) with snow on inner cells
 const height=new Map<number,number>();{const queue:number[]=[];for(let y=0;y<H;y++)for(let x=0;x<W;x++)if(!rocky(x,y)){height.set(y*W+x,0);queue.push(y*W+x);}
  for(let i=0;i<queue.length;i++){const id=queue[i]!,x=id%W,y=Math.floor(id/W),hv=height.get(id)!;for(const [dx,dy] of [[1,0],[-1,0],[0,1],[0,-1],[1,1],[1,-1],[-1,1],[-1,-1]] as [number,number][]){const nx=x+dx,ny=y+dy;if(!inside(nx,ny)||height.has(ny*W+nx))continue;height.set(ny*W+nx,hv+1);queue.push(ny*W+nx);}}}
 const peakH=(x:number,y:number)=>inside(x,y)?height.get(y*W+x)??9:9;
 for(let y=0;y<H;y++)for(let x=0;x<W;x++){if(!mountain(x,y))continue;const q=cell(x,y);rr(c,q.x0,q.y0,q.w,q.h,radii(x,y,rocky,S*.45));c.fillStyle='#6E665B';c.fill();
  if(detail){c.fillStyle='rgba(255,255,255,.07)';c.fillRect(q.x0+S*hash(x,y,5)*.6,q.y0+S*hash(x,y,6)*.6,S*.3,S*.12);}}
 const peak=(bx:number,by:number,left:number,right:number,ph:number,snow:number,s1:number,s2:number)=>{const ax=bx+(s1-.5)*S*.3,ay=by-ph,mx=bx+(ax-bx)*.25+S*.06;
  poly(c,[bx-left,by,ax,ay,mx,by],lin(c,ax,ay,bx-left,by,[[0,'#B8AF9F'],[1,'#8C8374']]));poly(c,[ax,ay,bx+right,by,mx,by],lin(c,ax,ay,bx+right,by,[[0,'#7C7366'],[1,'#554D44']]));
  if(detail){seg(c,ax,ay,mx,by,'rgba(40,32,26,.35)',Math.max(1,S*.025));const r1=.4+.3*s2;seg(c,ax+(bx-left-ax)*r1,ay+(by-ay)*r1,ax+(bx-left-ax)*r1+S*.2,ay+(by-ay)*r1+S*.06,'rgba(255,250,235,.28)',Math.max(1,S*.025));const r2=.55+.25*s1;seg(c,ax+(bx+right-ax)*r2,ay+(by-ay)*r2,ax+(bx+right-ax)*r2-S*.16,ay+(by-ay)*r2+S*.08,'rgba(20,16,12,.3)',Math.max(1,S*.025));}
  if(snow>0){const k=snow,lx=ax+(bx-left-ax)*k,ly=ay+(by-ay)*k,rx=ax+(bx+right-ax)*k*.85,ry=ay+(by-ay)*k*.85,jx=(lx+rx)/2+(s2-.5)*S*.1,jy=Math.max(ly,ry)+S*.05;
   poly(c,[ax,ay,lx,ly,lx+(jx-lx)*.5,ly-S*.06,jx,jy,rx-(rx-jx)*.4,ry-S*.07,rx,ry],'#F2F4EF');poly(c,[ax,ay,jx,jy,rx-(rx-jx)*.4,ry-S*.07,rx,ry],'#C2CDD6');}
  c.beginPath();c.moveTo(bx-left,by);c.lineTo(ax,ay);c.lineTo(bx+right,by);c.strokeStyle='rgba(43,31,23,.75)';c.lineWidth=Math.max(1,S*.03);c.stroke();};
 for(let y=0;y<H;y++)for(let x=0;x<W;x++){if(!mountain(x,y))continue;const hv=Math.min(4,peakH(x,y)),v=hash(x,y,31),bx=X(x+.5)+(v-.5)*S*.3,by=Y(y+1)+S*.04,ph=S*(.36+.27*hv+hash(x,y,34)*.4);
  const left=S*(rocky(x-1,y)?.62+.07*hv:.46),right=S*(rocky(x+1,y)?.62+.07*hv:.46),snow=hv>=3?.44:hv>=2&&hash(x,y,35)>.25?.3:0;
  // some cells carry a smaller second summit, so the ridge does not look like a grid of identical cones
  if(hv>=2&&hash(x,y,36)<.4)peak(bx+(hash(x,y,37)<.5?-1:1)*S*.32,by-S*.1,S*.4,S*.4,ph*.62,hv>=3?.36:0,hash(x,y,38),hash(x,y,39));
  peak(bx,by,left,right,ph,snow,hash(x,y,32),hash(x,y,33));}
 // foothill boulders and a little grass life (flowers, pebbles, tufts) on open grass
 if(S>=9)for(let y=0;y<H;y++)for(let x=0;x<W;x++){if(t(x,y)!=='grass')continue;const q=cell(x,y),near=[[1,0],[-1,0],[0,1],[0,-1],[1,1],[-1,1]].some(([dx,dy])=>mountain(x+dx!,y+dy!)),v=hash(x,y,41);
  if(near&&v<.6){boulder(c,q.x0+S*(.25+.5*hash(x,y,42)),q.y0+S*(.3+.45*hash(x,y,43)),S*(.12+.08*v),S);if(v<.25)boulder(c,q.x0+S*(.2+.6*hash(x,y,44)),q.y0+S*(.25+.5*hash(x,y,45)),S*.08,S);continue;}
  if(v<.07){const fx=q.x0+S*(.2+.6*hash(x,y,46)),fy=q.y0+S*(.2+.6*hash(x,y,47)),col=['#F3EBD2','#F2C94C','#C9A0DC','#E98C7A'][Math.floor(hash(x,y,48)*4)]!;for(let i=0;i<4;i++)disc(c,fx+Math.cos(i*1.9)*S*.09,fy+Math.sin(i*1.9)*S*.07,S*.035,col);}
  else if(v<.11)boulder(c,q.x0+S*(.3+.4*hash(x,y,49)),q.y0+S*(.3+.4*hash(x,y,50)),S*.07,S);
  else if(v<.2&&detail){const fx=q.x0+S*(.2+.6*hash(x,y,51)),fy=q.y0+S*(.3+.5*hash(x,y,52));for(let i=-1;i<=1;i++)seg(c,fx,fy,fx+i*S*.06,fy-S*.13,'#5C8F3E',Math.max(1,S*.03));}}
 // 6. buildings and yards, back to front
 const order=[...(map.buildings??[])].sort((a,b)=>(a.kind==='range'||a.kind==='camp'?-1:0)-(b.kind==='range'||b.kind==='camp'?-1:0)||a.rect.y+a.rect.height-(b.rect.y+b.rect.height)||a.rect.x-b.rect.x);
 for(const b of order){const x0=X(b.rect.x),y0=Y(b.rect.y),w=b.rect.width*S,h=b.rect.height*S;
  switch(b.kind){case 'house':house(c,x0,y0,w,h,b.variant,S,hash(b.rect.x,b.rect.y,7));break;case 'hospital':hospital(c,x0,y0,w,h,S);break;case 'shop':shop(c,x0,y0,w,h,S);break;case 'market':market(c,x0,y0,w,h,S);break;
   case 'mine':mine(c,x0,y0,w,h,S);break;case 'well':well(c,x0,y0,S);break;case 'tree':tree(c,x0,y0,S,b.variant,hash(b.rect.x,b.rect.y,8));break;case 'core':citadel(c,x0,y0,w,h,S);break;
   case 'range':range(c,b.rect,X,Y,S);break;case 'camp':camp(c,b.rect,X,Y,S);break;}}
 // street lamps at the corners of the town square
 if(S>=10)for(let y=0;y<H;y++)for(let x=0;x<W;x++){if(t(x,y)!=='stone'||own(x,y)!==null)continue;const sq=(t(x-1,y)==='stone'||own(x-1,y)==='core')&&t(x+1,y)!=='stone'&&t(x+1,y)!==null&&(t(x,y-1)!=='stone'||t(x,y+1)!=='stone')&&x<(map.layout?.wallColumn??W)-2;if(sq)lamp(c,X(x+.78),Y(y+.5),S);}
}
function boulder(c:Ctx,x:number,y:number,r:number,S:number){oval(c,x+r*.35,y+r*.45,r*1.05,r*.6,SHADOW);rr(c,x-r,y-r*.75,r*2,r*1.5,r*.7);c.fillStyle='#8E8676';c.fill();c.strokeStyle='rgba(43,31,23,.6)';c.lineWidth=Math.max(.8,S*.02);c.stroke();oval(c,x-r*.3,y-r*.35,r*.45,r*.25,'rgba(255,250,235,.35)');}
function fence(c:Ctx,x0:number,y0:number,x1:number,y1:number,S:number,color:string,vertical:boolean){const len=Math.hypot(x1-x0,y1-y0),n=Math.max(1,Math.round(len/(S*.25))),lw=Math.max(1,S*.035);
 seg(c,x0,y0,x1,y1,'rgba(43,31,23,.7)',lw*2.2);seg(c,x0,y0,x1,y1,color,lw);for(let i=0;i<=n;i++){const px=x0+(x1-x0)*i/n,py=y0+(y1-y0)*i/n;rr(c,px-lw*1.2,py-lw*(vertical?1.2:2.6),lw*2.4,lw*(vertical?2.4:3.4),lw*.6);c.fillStyle=color;c.fill();c.strokeStyle='rgba(43,31,23,.75)';c.lineWidth=Math.max(.6,lw*.5);c.stroke();}}
function lamp(c:Ctx,x:number,y:number,S:number){oval(c,x+S*.08,y+S*.1,S*.09,S*.05,SHADOW);seg(c,x,y+S*.08,x,y-S*.32,INK,Math.max(1.2,S*.05));disc(c,x,y-S*.36,S*.16,rad(c,x,y-S*.36,S*.16,[[0,'rgba(255,214,130,.55)'],[1,'rgba(255,214,130,0)']]));rr(c,x-S*.06,y-S*.44,S*.12,S*.14,S*.03);c.fillStyle='#F6D88C';c.fill();c.strokeStyle=INK;c.lineWidth=Math.max(.8,S*.025);c.stroke();}
function walls3q(c:Ctx,x0:number,y0:number,w:number,h:number,S:number,o:{wall:string;roof:[string,string,string];roofTop?:number;wallTop?:number;thatch?:boolean;timber?:boolean;stone?:boolean;planks?:boolean}){
 const m=S*.09,lw=Math.max(1,S*.04),wx0=x0+m+S*.05,wx1=x0+w-m-S*.05,wy0=y0+h*(o.wallTop??.5),wy1=y0+h-m;
 rr(c,x0+m+S*.16,y0+m+S*.2,w-2*m,h-2*m,S*.12);c.fillStyle=SHADOW;c.fill();
 c.fillStyle=o.wall;c.fillRect(wx0,wy0,wx1-wx0,wy1-wy0);
 if(o.planks)for(let yy=wy0+S*.14;yy<wy1;yy+=S*.14)seg(c,wx0,yy,wx1,yy,'rgba(70,40,20,.35)',Math.max(.7,S*.02));
 if(o.stone){for(let yy=wy0,row=0;yy<wy1;yy+=S*.16,row++){seg(c,wx0,yy,wx1,yy,'rgba(60,55,48,.45)',Math.max(.7,S*.02));for(let xx=wx0+(row%2?S*.12:S*.24);xx<wx1;xx+=S*.24)seg(c,xx,yy,xx,Math.min(wy1,yy+S*.16),'rgba(60,55,48,.4)',Math.max(.7,S*.02));}}
 c.fillStyle='rgba(70,62,52,.85)';c.fillRect(wx0,wy1-S*.09,wx1-wx0,S*.09);
 if(o.timber){c.fillStyle='#5B3A22';const b=Math.max(1,S*.07);c.fillRect(wx0,wy0,b,wy1-wy0);c.fillRect(wx1-b,wy0,b,wy1-wy0);c.fillRect(wx0,wy0+(wy1-wy0)*.18,wx1-wx0,b*.8);}
 c.strokeStyle=INK;c.lineWidth=lw;c.strokeRect(wx0,wy0,wx1-wx0,wy1-wy0);
 return {wx0,wx1,wy0,wy1,roof:()=>{const [base,dark,light]=o.roof,rx0=x0+m-S*.05,rx1=x0+w-m+S*.05,ry0=y0+m*.6,ry1=y0+h*(o.roofTop??.56),ridge=ry0+(ry1-ry0)*.36;
  if(o.thatch){rr(c,rx0,ry0,rx1-rx0,ry1-ry0,S*.28);c.fillStyle=lin(c,0,ry0,0,ry1,[[0,light],[.4,base],[1,dark]]);c.fill();for(let i=0;i<Math.round((rx1-rx0)/(S*.09));i++){const px=rx0+S*.1+i*S*.09,v=((i*37)%10)/10;seg(c,px,ridge+S*.06,px+S*.02,ry1-S*.04-v*S*.06,'rgba(110,80,30,.45)',Math.max(.7,S*.022));}
   seg(c,rx0+S*.16,ridge,rx1-S*.16,ridge,'rgba(255,240,200,.45)',Math.max(1,S*.05));rr(c,rx0,ry0,rx1-rx0,ry1-ry0,S*.28);c.strokeStyle=INK;c.lineWidth=lw;c.stroke();return;}
  c.fillStyle=light;c.fillRect(rx0,ry0,rx1-rx0,ridge-ry0);c.fillStyle=base;c.fillRect(rx0,ridge,rx1-rx0,ry1-ridge);c.fillStyle=dark;c.fillRect(rx0,ry1-S*.08,rx1-rx0,S*.08);
  if(S>=10){for(let yy=ridge+S*.17,row=0;yy<ry1-S*.09;yy+=S*.17,row++){seg(c,rx0,yy,rx1,yy,dark,Math.max(.7,S*.025));for(let xx=rx0+(row%2?S*.1:S*.2);xx<rx1;xx+=S*.2)seg(c,xx,yy-S*.17,xx,yy,'rgba(0,0,0,.18)',Math.max(.6,S*.018));}
   for(let yy=ry0+S*.14;yy<ridge-S*.04;yy+=S*.14)seg(c,rx0,yy,rx1,yy,'rgba(0,0,0,.12)',Math.max(.6,S*.018));}
  seg(c,rx0,ridge,rx1,ridge,'rgba(255,245,225,.55)',Math.max(1,S*.05));seg(c,rx0,ridge+Math.max(1,S*.04),rx1,ridge+Math.max(1,S*.04),dark,Math.max(.7,S*.025));
  c.strokeStyle=INK;c.lineWidth=lw;c.strokeRect(rx0,ry0,rx1-rx0,ry1-ry0);}};}
function door(c:Ctx,cx:number,bottom:number,w:number,h:number,S:number,color='#5E3B22'){rr(c,cx-w/2,bottom-h,w,h,[w*.45,w*.45,0,0]);c.fillStyle=color;c.fill();c.strokeStyle=INK;c.lineWidth=Math.max(1,S*.035);c.stroke();if(S>=12){seg(c,cx,bottom-h+w*.2,cx,bottom,'rgba(0,0,0,.35)',Math.max(.6,S*.02));disc(c,cx+w*.28,bottom-h*.45,Math.max(.8,S*.025),'#D6B36B');}}
function windowAt(c:Ctx,x:number,y:number,s:number,S:number,lit:boolean,box=false){c.fillStyle='#4A3322';c.fillRect(x-s/2-S*.03,y-s/2-S*.03,s+S*.06,s+S*.06);c.fillStyle=lit?'#F3D27E':'#9CC4D2';c.fillRect(x-s/2,y-s/2,s,s);
 if(!lit){c.fillStyle='rgba(255,255,255,.45)';c.fillRect(x-s/2,y-s/2,s*.4,s*.3);}if(S>=12){seg(c,x,y-s/2,x,y+s/2,'#4A3322',Math.max(.7,S*.025));seg(c,x-s/2,y,x+s/2,y,'#4A3322',Math.max(.7,S*.025));}
 if(box){c.fillStyle='#7A4A2A';c.fillRect(x-s/2-S*.04,y+s/2+S*.03,s+S*.08,S*.07);for(let i=0;i<3;i++)disc(c,x-s/2+(i+.5)*s/3,y+s/2+S*.02,S*.04,i%2?'#F2C94C':'#D9534F');}}
function chimney(c:Ctx,x:number,y:number,S:number){c.fillStyle='#8A4B36';c.fillRect(x-S*.1,y-S*.2,S*.2,S*.3);c.fillStyle='#3A2A22';c.fillRect(x-S*.12,y-S*.24,S*.24,S*.07);c.strokeStyle=INK;c.lineWidth=Math.max(.8,S*.03);c.strokeRect(x-S*.1,y-S*.2,S*.2,S*.3);
 for(let i=0;i<3;i++)disc(c,x+S*(.06+i*.1),y-S*(.34+i*.13),S*(.07+i*.025),'rgba(236,232,224,'+(.5-i*.13)+')');}
function house(c:Ctx,x0:number,y0:number,w:number,h:number,variant:number,S:number,seed:number){const v=variant%4,b=walls3q(c,x0,y0,w,h,S,{wall:WALLS[v]!,roof:ROOFS[v]!,thatch:v===3,timber:v===0,stone:v===1,planks:v===2});
 const doorX=v%2?(b.wx0+b.wx1)/2:b.wx0+(b.wx1-b.wx0)*(seed<.5?.28:.72),dh=(b.wy1-b.wy0)*.7;door(c,doorX,b.wy1,S*.34,dh,S,v===2?'#4C3020':'#6A4226');
 const wy=b.wy0+(b.wy1-b.wy0)*.48,ws=S*.26;for(const fx of v%2?[.2,.8]:[doorX<(b.wx0+b.wx1)/2?.72:.28])windowAt(c,b.wx0+(b.wx1-b.wx0)*fx,wy,ws,S,hash(seed*100,v,1)<.35,v===3||v===1);
 b.roof();if(v===0||v===2)chimney(c,x0+w*(v===0?.28:.7),y0+h*.22,S);}
function hospital(c:Ctx,x0:number,y0:number,w:number,h:number,S:number){const b=walls3q(c,x0,y0,w,h,S,{wall:'#F1EEE6',roof:['#8FA4B4','#5F7586','#B6C7D3'],wallTop:.55,roofTop:.6});
 const cx=(b.wx0+b.wx1)/2;for(const f of [.14,.32,.68,.86])windowAt(c,b.wx0+(b.wx1-b.wx0)*f,b.wy0+(b.wy1-b.wy0)*.42,S*.26,S,false);door(c,cx,b.wy1,S*.6,(b.wy1-b.wy0)*.75,S,'#557A8A');seg(c,cx,b.wy1-(b.wy1-b.wy0)*.75,cx,b.wy1,INK,Math.max(1,S*.035));
 b.roof();const ry=y0+h*.26;disc(c,cx,ry,S*.36,'#FFFFFF',INK,Math.max(1,S*.035));c.fillStyle='#D23B35';c.fillRect(cx-S*.08,ry-S*.24,S*.16,S*.48);c.fillRect(cx-S*.24,ry-S*.08,S*.48,S*.16);
 // a striped canopy over the porch, in front of the door
 const ay=y0+h,aw=S*1.3;poly(c,[cx-aw/2,ay-S*.06,cx+aw/2,ay-S*.06,cx+aw/2+S*.06,ay+S*.3,cx-aw/2-S*.06,ay+S*.3],'#F4F1EA',INK,Math.max(1,S*.03));const n=6;for(let i=0;i<n;i+=2){const a=cx-aw/2+i*aw/n;poly(c,[a,ay-S*.06,a+aw/n,ay-S*.06,a+aw/n+S*.01,ay+S*.3,a-S*.01,ay+S*.3],'#D23B35');}
 for(let i=0;i<=n;i++){const a=cx-aw/2-S*.06+i*(aw+S*.12)/n;disc(c,a,ay+S*.3,S*.05,i%2?'#D23B35':'#F4F1EA');}}
function shop(c:Ctx,x0:number,y0:number,w:number,h:number,S:number){const b=walls3q(c,x0,y0,w,h,S,{wall:'#C9A473',roof:['#8C5A35','#5E3A20','#AE7A4C'],planks:true,wallTop:.56,roofTop:.62});
 windowAt(c,b.wx0+(b.wx1-b.wx0)*.25,b.wy0+(b.wy1-b.wy0)*.45,S*.3,S,true);door(c,b.wx0+(b.wx1-b.wx0)*.62,b.wy1,S*.36,(b.wy1-b.wy0)*.72,S);b.roof();
 // the counter faces the porch (north): a striped awning with a scalloped edge over it
 const ax0=x0+S*.08,ax1=x0+w-S*.08,top=y0-S*.32,bot=y0+S*.3,n=8,sw=(ax1-ax0)/n;poly(c,[ax0+S*.06,bot,ax1-S*.06,bot,ax1,top,ax0,top],'#EFE2C4',INK,Math.max(1,S*.035));
 for(let i=0;i<n;i+=2){const a=ax0+i*sw,f=(u:number)=>ax0+S*.06+(u-ax0)*(ax1-ax0-S*.12)/(ax1-ax0);poly(c,[a,top,a+sw,top,f(a+sw),bot,f(a)],'#B8432F');}
 for(let i=0;i<n;i++){c.beginPath();c.arc(ax0+(i+.5)*sw,top,sw/2,Math.PI,0);c.fillStyle=i%2?'#EFE2C4':'#B8432F';c.fill();c.strokeStyle=INK;c.lineWidth=Math.max(.7,S*.025);c.stroke();}
 // crates and a barrel by the wall, a hanging coin sign
 const crate=(x:number,y:number,s:number)=>{c.fillStyle='rgba(14,24,14,.3)';c.fillRect(x+s*.15,y+s*.15,s,s);c.fillStyle='#B98A52';c.fillRect(x,y,s,s);c.strokeStyle=INK;c.lineWidth=Math.max(.8,S*.03);c.strokeRect(x,y,s,s);seg(c,x,y,x+s,y+s,'#7A5530',Math.max(.7,S*.03));seg(c,x+s,y,x,y+s,'#7A5530',Math.max(.7,S*.03));};
 crate(x0+w-S*.62,y0+h-S*.5,S*.4);crate(x0+w-S*.42,y0+h-S*.85,S*.32);disc(c,x0+S*.36,y0+h-S*.3,S*.2,'#8A5A33',INK,Math.max(.8,S*.03));seg(c,x0+S*.17,y0+h-S*.3,x0+S*.55,y0+h-S*.3,'#3A2A22',Math.max(.8,S*.035));
 const sx=b.wx0+(b.wx1-b.wx0)*.25,sy=b.wy0+S*.02;seg(c,sx,sy,sx,sy+S*.12,INK,Math.max(.8,S*.025));disc(c,sx,sy+S*.24,S*.15,'#E2B84F',INK,Math.max(.8,S*.03));disc(c,sx,sy+S*.24,S*.07,'#B98A2F');}
// an open market stall: a plank counter with a green and cream awning, an ore heap on the counter and a coin sign
function market(c:Ctx,x0:number,y0:number,w:number,h:number,S:number){const b=walls3q(c,x0,y0,w,h,S,{wall:'#B98A52',roof:['#4E7F4A','#335A31','#7FAE6A'],planks:true,wallTop:.6,roofTop:.58});b.roof();
 const ax0=x0+S*.08,ax1=x0+w-S*.08,top=y0-S*.32,bot=y0+S*.3,n=8,sw=(ax1-ax0)/n;poly(c,[ax0+S*.06,bot,ax1-S*.06,bot,ax1,top,ax0,top],'#EFE2C4',INK,Math.max(1,S*.035));
 for(let i=0;i<n;i+=2){const a=ax0+i*sw,f=(u:number)=>ax0+S*.06+(u-ax0)*(ax1-ax0-S*.12)/(ax1-ax0);poly(c,[a,top,a+sw,top,f(a+sw),bot,f(a)],'#3F7A45');}
 for(let i=0;i<n;i++){c.beginPath();c.arc(ax0+(i+.5)*sw,top,sw/2,Math.PI,0);c.fillStyle=i%2?'#EFE2C4':'#3F7A45';c.fill();c.strokeStyle=INK;c.lineWidth=Math.max(.7,S*.025);c.stroke();}
 const hx=x0+w*.62,hy=y0+h-S*.28;oval(c,hx,hy+S*.1,S*.5,S*.14,SHADOW);for(let i=0;i<6;i++)disc(c,hx-S*.22+(i%3)*S*.22,hy-(i>2?S*.12:0)+S*.02*(i%2),S*.1,i%2?'#C8862B':'#A7A094',INK,Math.max(.6,S*.02));
 const sx=b.wx0+(b.wx1-b.wx0)*.25,sy=b.wy0+S*.02;seg(c,sx,sy,sx,sy+S*.12,INK,Math.max(.8,S*.025));disc(c,sx,sy+S*.24,S*.15,'#E2B84F',INK,Math.max(.8,S*.03));disc(c,sx,sy+S*.24,S*.07,'#B98A2F');}
function mine(c:Ctx,x0:number,y0:number,w:number,h:number,S:number){
 // a rock face with the timber adit at its foot; rails run out to the yard
 rr(c,x0-S*.1,y0,w+S*.2,h,[S*.4,S*.4,0,0]);c.fillStyle=lin(c,0,y0,0,y0+h,[[0,'#958C7D'],[1,'#5D554B']]);c.fill();for(let i=1;i<4;i++)seg(c,x0,y0+h*i/4.3,x0+w,y0+h*i/4.3+S*.08*(i%2?1:-1),'rgba(40,32,26,.35)',Math.max(.8,S*.03));
 const cx=x0+w/2,ow=S*1.05,oh=S*1.05,ob=y0+h;rr(c,cx-ow/2,ob-oh,ow,oh,[ow*.45,ow*.45,0,0]);c.fillStyle=lin(c,0,ob-oh,0,ob,[[0,'#0E0A08'],[1,'#2A1E16']]);c.fill();
 const pw=Math.max(2,S*.14);c.fillStyle='#7B5230';c.fillRect(cx-ow/2-pw,ob-oh+S*.1,pw,oh-S*.1);c.fillRect(cx+ow/2,ob-oh+S*.1,pw,oh-S*.1);c.fillStyle='#8E6239';c.fillRect(cx-ow/2-pw*1.6,ob-oh,ow+pw*3.2,pw*1.1);
 c.strokeStyle=INK;c.lineWidth=Math.max(1,S*.035);c.strokeRect(cx-ow/2-pw,ob-oh+S*.1,pw,oh-S*.1);c.strokeRect(cx+ow/2,ob-oh+S*.1,pw,oh-S*.1);c.strokeRect(cx-ow/2-pw*1.6,ob-oh,ow+pw*3.2,pw*1.1);
 disc(c,cx+ow/2+pw*2,ob-oh*.55,S*.07,'#F6D88C',INK,Math.max(.7,S*.02));
 // rails from the dark mouth to the yard, an ore cart and an ore heap
 const r0=ob-oh*.55,r1=ob+S*.92,gx=S*.2;for(let yy=r0+S*.08;yy<r1;yy+=S*.16)seg(c,cx-gx-S*.07,yy,cx+gx+S*.07,yy,'#5A3B24',Math.max(1,S*.05));seg(c,cx-gx,r0,cx-gx,r1,'#9AA0A6',Math.max(1,S*.04));seg(c,cx+gx,r0,cx+gx,r1,'#9AA0A6',Math.max(1,S*.04));
 const ky=ob+S*.42;c.fillStyle=SHADOW;c.fillRect(cx-S*.3+S*.08,ky-S*.18+S*.1,S*.6,S*.42);rr(c,cx-S*.3,ky-S*.2,S*.6,S*.42,S*.05);c.fillStyle='#6E4A2C';c.fill();c.strokeStyle=INK;c.lineWidth=Math.max(1,S*.035);c.stroke();
 for(let i=0;i<5;i++)disc(c,cx-S*.18+i*S*.09,ky-S*.18+(i%2)*S*.05,S*.08,i%2?'#E0A53A':'#C8862B',INK,Math.max(.6,S*.02));
 for(let i=0;i<6;i++)disc(c,x0+w+S*.75+(i%3)*S*.14-S*.1,ob+S*.45-(i>2?S*.12:0),S*.1,i%2?'#C8862B':'#A7A094',INK,Math.max(.6,S*.02));}
function well(c:Ctx,x0:number,y0:number,S:number){const cx=x0+S/2,cy=y0+S*.55;oval(c,cx+S*.1,cy+S*.12,S*.36,S*.26,SHADOW);disc(c,cx,cy,S*.34,'#A39C8B',INK,Math.max(1,S*.035));disc(c,cx,cy,S*.22,'#1F3A44');disc(c,cx-S*.05,cy-S*.05,S*.08,'rgba(150,200,215,.35)');
 const lw=Math.max(1.2,S*.06);seg(c,cx-S*.38,cy-S*.1,cx-S*.38,cy-S*.5,'#6A4426',lw);seg(c,cx+S*.38,cy-S*.1,cx+S*.38,cy-S*.5,'#6A4426',lw);poly(c,[cx-S*.48,cy-S*.48,cx,cy-S*.66,cx+S*.48,cy-S*.48,cx+S*.48,cy-S*.38,cx-S*.48,cy-S*.38],'#9B5A3A',INK,Math.max(.8,S*.03));
 seg(c,cx,cy-S*.38,cx,cy-S*.05,'#D8C08A',Math.max(.7,S*.02));rr(c,cx-S*.07,cy-S*.08,S*.14,S*.12,S*.02);c.fillStyle='#7B5230';c.fill();}
function tree(c:Ctx,x0:number,y0:number,S:number,variant:number,seed:number){const cx=x0+S/2,cy=y0+S*.45,v=variant%3;oval(c,cx+S*.16,cy+S*.3,S*.42,S*.24,SHADOW);c.fillStyle='#5E3D22';c.fillRect(cx-S*.06,cy+S*.1,S*.12,S*.32);
 if(v===1){for(let k=0;k<3;k++){const r=S*(.48-k*.13),yy=cy+S*.22-k*S*.22,pts:number[]=[];for(let i=0;i<14;i++){const a=i*Math.PI/7-Math.PI/2,rr2=i%2?r*.62:r;pts.push(cx+Math.cos(a)*rr2,yy+Math.sin(a)*rr2*.72);}poly(c,pts,k%2?'#3D7350':'#2F5E40',INK,Math.max(.7,S*.025));}disc(c,cx-S*.05,cy-S*.28,S*.05,'rgba(255,255,255,.25)');return;}
 const dark=v===2?'#4E8238':'#2F5A2A',mid=v===2?'#6A9F45':'#3F7535',light=v===2?'#8DBE5C':'#5C9446',blobs:[number,number,number][]=[[-.2,.05,.27],[.2,.06,.26],[0,-.16,.3],[-.05,.14,.25],[.12,-.04,.24]];
 for(const [dx,dy,r] of blobs)disc(c,cx+dx*S,cy+dy*S,r*S,dark,INK,Math.max(.7,S*.025));for(const [dx,dy,r] of blobs)disc(c,cx+dx*S-S*.03,cy+dy*S-S*.04,r*S*.8,mid);for(const [dx,dy,r] of blobs.slice(0,3))disc(c,cx+dx*S-S*.08,cy+dy*S-S*.09,r*S*.38,light);
 if(v===2)for(let i=0;i<5;i++)disc(c,cx+(hash(i,seed*1e4,61)-.5)*S*.6,cy+(hash(i,seed*1e4,62)-.5)*S*.5,S*.045,'#D9483B');}
function citadel(c:Ctx,x0:number,y0:number,w:number,h:number,S:number){
 // a stone keep: thick crenellated curtain, four round towers, an inner court with the crystal dais (the crystal itself is dynamic)
 const m=S*.06,lw=Math.max(1,S*.04),t=Math.min(w,h)*.16;rr(c,x0+m+S*.14,y0+m+S*.18,w-2*m,h-2*m,S*.2);c.fillStyle=SHADOW;c.fill();
 c.fillStyle='#8E8878';c.fillRect(x0+m,y0+m,w-2*m,h-2*m);c.fillStyle=lin(c,x0,y0,x0+w,y0+h,[[0,'#C9C2AE'],[1,'#B3AC98']]);c.fillRect(x0+m+t,y0+m+t,w-2*m-2*t,h-2*m-2*t);
 for(let i=0;i<4;i++)for(let j=0;j<4;j++){if((i+j)%2)continue;c.fillStyle='rgba(120,112,98,.25)';const cw=(w-2*m-2*t)/4,chh=(h-2*m-2*t)/4;c.fillRect(x0+m+t+i*cw,y0+m+t+j*chh,cw,chh);}
 c.strokeStyle=INK;c.lineWidth=lw;c.strokeRect(x0+m,y0+m,w-2*m,h-2*m);c.strokeRect(x0+m+t,y0+m+t,w-2*m-2*t,h-2*m-2*t);
 const n=Math.max(3,Math.round(w/(S*.34)));for(let i=0;i<n;i++){const u=(i+.5)/n;for(const [px,py] of [[x0+m+u*(w-2*m),y0+m+t*.5],[x0+m+u*(w-2*m),y0+h-m-t*.5],[x0+m+t*.5,y0+m+u*(h-2*m)],[x0+w-m-t*.5,y0+m+u*(h-2*m)]] as [number,number][]){c.fillStyle='#D5CFBD';c.fillRect(px-t*.32,py-t*.32,t*.64,t*.5);c.fillStyle='#6F695D';c.fillRect(px-t*.32,py+t*.18,t*.64,t*.16);}}
 // the gate faces the town (east), banners hang by it
 const gy=y0+h/2;c.fillStyle='#5E3B22';c.fillRect(x0+w-m-t,gy-S*.28,t,S*.56);c.strokeStyle=INK;c.strokeRect(x0+w-m-t,gy-S*.28,t,S*.56);for(let k=-1;k<=1;k+=2){c.fillStyle='#3E6FA8';poly(c,[x0+w-m-t*.2,gy+k*S*.42-S*.1,x0+w-m+S*.14,gy+k*S*.42-S*.1,x0+w-m+S*.14,gy+k*S*.42+S*.14,x0+w-m+S*.04,gy+k*S*.42+S*.06,x0+w-m-t*.2,gy+k*S*.42+S*.14],'#3E6FA8',INK,Math.max(.7,S*.025));}
 for(const [px,py] of [[x0+m+t*.6,y0+m+t*.6],[x0+w-m-t*.6,y0+m+t*.6],[x0+m+t*.6,y0+h-m-t*.6],[x0+w-m-t*.6,y0+h-m-t*.6]] as [number,number][]){const r=S*.4;oval(c,px+S*.12,py+S*.14,r,r*.8,SHADOW);disc(c,px,py,r,'#A59E8B',INK,lw);for(let k=0;k<8;k++){const a=k*Math.PI/4+Math.PI/8;disc(c,px+Math.cos(a)*r*.86,py+Math.sin(a)*r*.86,S*.06,'#CEC7B3',INK,Math.max(.5,S*.018));}
  cone(c,px,py,r*.7,S);}
 const cx=x0+w/2,cy=y0+h/2,r=Math.min(w,h)*.2,oct:number[]=[];for(let k=0;k<8;k++){const a=k*Math.PI/4+Math.PI/8;oct.push(cx+Math.cos(a)*r,cy+Math.sin(a)*r*.9);}poly(c,oct,'#7D8D9A',INK,lw);const oct2:number[]=[];for(let k=0;k<8;k++){const a=k*Math.PI/4+Math.PI/8;oct2.push(cx+Math.cos(a)*r*.68,cy+Math.sin(a)*r*.62-S*.04);}poly(c,oct2,'#A9B7C2',INK,Math.max(.7,S*.025));}
function range(c:Ctx,r:Rect,X:(x:number)=>number,Y:(y:number)=>number,S:number){
 // shooting range: lanes, a sandbag firing line right of the two shooter columns, three targets with hay bales at the far end
 const x0=X(r.x),y0=Y(r.y),x1=X(r.x+r.width),y1=Y(r.y+r.height),line=X(r.x+2)+S*.08,end=X(r.x+r.width-1)+S*.1;
 for(let i=1;i<r.height;i++)seg(c,line+S*.2,Y(r.y+i),end-S*.1,Y(r.y+i),'rgba(245,238,220,.35)',Math.max(1,S*.03));
 for(let i=0;i<4;i++){const px=line+(end-line)*(i+1)/5;for(let j=0;j<r.height;j++)disc(c,px,Y(r.y+j+.5),Math.max(.8,S*.025),'rgba(245,238,220,.4)');}
 const bags=Math.max(3,Math.round(r.height*2.5));for(let i=0;i<bags;i++){const by=y0+S*.14+i*(y1-y0-S*.28)/bags,bh=(y1-y0-S*.28)/bags;rr(c,line,by,S*.3,bh*.92,S*.08);c.fillStyle=i%2?'#C8B184':'#BBA375';c.fill();c.strokeStyle=INK;c.lineWidth=Math.max(.8,S*.028);c.stroke();}
 c.fillStyle=SHADOW;c.fillRect(line+S*.3,y0+S*.18,S*.08,y1-y0-S*.32);
 for(let i=0;i<Math.round(r.height*1.6);i++){const hy=y0+S*.12+i*(y1-y0-S*.24)/Math.round(r.height*1.6),hh=(y1-y0-S*.24)/Math.round(r.height*1.6);rr(c,end+S*.42,hy,S*.36,hh*.94,S*.06);c.fillStyle='#D8B95C';c.fill();c.strokeStyle='#8E7330';c.lineWidth=Math.max(.7,S*.025);c.stroke();if(S>=12)seg(c,end+S*.48,hy+hh*.5,end+S*.72,hy+hh*.5,'#A88A3E',Math.max(.6,S*.02));}
 for(const k of [.18,.5,.82]){const ty=y0+(y1-y0)*k,tx=end+S*.08;oval(c,tx+S*.1,ty+S*.3,S*.3,S*.1,SHADOW);seg(c,tx-S*.2,ty+S*.32,tx,ty,'#6A4426',Math.max(1,S*.05));seg(c,tx+S*.2,ty+S*.32,tx,ty,'#6A4426',Math.max(1,S*.05));
  for(const [rad2,col] of [[.34,'#F4EEDC'],[.26,'#C8392F'],[.18,'#F4EEDC'],[.09,'#C8392F']] as [number,string][])disc(c,tx,ty,S*rad2,col,rad2===.34?INK:undefined,Math.max(.8,S*.03));}
 // a weapons rack by the gate
 const gx=X(r.x+Math.floor(r.width/2))-S*.9,gy=y1-S*.28;c.fillStyle='#6A4426';c.fillRect(gx,gy,S*.6,S*.08);for(let i=0;i<3;i++)seg(c,gx+S*(.1+i*.2),gy-S*.3,gx+S*(.1+i*.2)+S*.04,gy+S*.06,'#3A3632',Math.max(1,S*.05));
 yardFence(c,r,X,Y,S,[{side:2,at:r.x+Math.floor(r.width/2)},{side:3,at:r.y+Math.floor(r.height/2)}]);}
function camp(c:Ctx,r:Rect,X:(x:number)=>number,Y:(y:number)=>number,S:number){
 // training camp: tyres, a climbing wall, a balance log, a rope frame and hurdles between the exercise spots
 const cx=(x:number)=>X(r.x+x),cy=(y:number)=>Y(r.y+y);
 // a tyre run: staggered tyres along the top lane, between the exercise spots
 for(let i=0;i<9;i++){const tx=cx(2.25+i*.55),ty=cy(1.5)+(i%2?S*.2:-S*.2);oval(c,tx+S*.06,ty+S*.08,S*.2,S*.12,SHADOW);disc(c,tx,ty,S*.2,'#2F2C29',INK,Math.max(.8,S*.03));disc(c,tx,ty,S*.09,'#8A6849',INK,Math.max(.6,S*.02));c.beginPath();c.arc(tx,ty,S*.15,Math.PI*1.05,Math.PI*1.6);c.strokeStyle='rgba(255,255,255,.25)';c.lineWidth=Math.max(.8,S*.035);c.stroke();}
 const wx=cx(.6),wy=cy(2.3),ww=S*1.8;c.fillStyle=SHADOW;c.fillRect(wx+S*.12,wy+S*.14,ww,S*.62);c.fillStyle='#A9733F';c.fillRect(wx,wy,ww,S*.18);c.fillStyle='#8A5A33';c.fillRect(wx,wy+S*.18,ww,S*.5);for(let i=1;i<5;i++)seg(c,wx+i*ww/5,wy+S*.18,wx+i*ww/5,wy+S*.68,'rgba(40,25,12,.4)',Math.max(.6,S*.02));
 c.strokeStyle=INK;c.lineWidth=Math.max(1,S*.035);c.strokeRect(wx,wy,ww,S*.68);for(let i=0;i<7;i++)disc(c,wx+S*.15+hash(i,3,71)*(ww-S*.3),wy+S*.28+hash(i,4,72)*S*.32,S*.045,['#E2B84F','#C8392F','#3E6FA8'][i%3]!);
 const lx=cx(3.3),ly=cy(3.45);c.fillStyle=SHADOW;c.fillRect(lx+S*.1,ly+S*.08,S*2.4,S*.2);rr(c,lx,ly-S*.1,S*2.4,S*.2,S*.1);c.fillStyle='#8E5E35';c.fill();c.strokeStyle=INK;c.lineWidth=Math.max(1,S*.035);c.stroke();seg(c,lx+S*.1,ly-S*.04,lx+S*2.3,ly-S*.04,'rgba(255,230,190,.35)',Math.max(.6,S*.025));disc(c,lx+S*2.36,ly,S*.09,'#C9A273',INK,Math.max(.6,S*.02));
 for(const [a,b] of [[3.7,3.35],[4.4,4.0]] as [number,number][])for(const s of [-1,1])seg(c,lx+S*(a-3.3+.15),ly+S*.1,lx+S*(b-3.3+.15)+s*S*.08,ly+S*.3,'#6A4426',Math.max(1,S*.04));
 const p0=cx(6.5),p1=cx(8.4),py=cy(2.6);for(const px of [p0,p1]){oval(c,px+S*.12,py+S*.5,S*.16,S*.07,SHADOW);seg(c,px-S*.16,py+S*.5,px,py-S*.2,'#6A4426',Math.max(1.2,S*.06));seg(c,px+S*.16,py+S*.5,px,py-S*.2,'#6A4426',Math.max(1.2,S*.06));}
 c.beginPath();c.moveTo(p0,py-S*.2);c.quadraticCurveTo((p0+p1)/2,py+S*.45,p1,py-S*.2);c.strokeStyle='#D8C08A';c.lineWidth=Math.max(1,S*.05);c.stroke();seg(c,(p0+p1)/2,py+S*.12,(p0+p1)/2+S*.04,py+S*.62,'#D8C08A',Math.max(1,S*.04));
 for(let i=0;i<4;i++){const hx=cx(1.5+i*2),hy=cy(r.height-.45);seg(c,hx-S*.32,hy,hx+S*.32,hy,'#A9733F',Math.max(1.2,S*.07));for(const s of [-1,1])seg(c,hx+s*S*.3,hy-S*.06,hx+s*S*.3,hy+S*.18,'#5E3B22',Math.max(1,S*.05));}
 yardFence(c,r,X,Y,S,[{side:0,at:r.x+Math.floor(r.width/2)},{side:3,at:r.y+Math.floor(r.height/2)}]);}
function yardFence(c:Ctx,r:Rect,X:(x:number)=>number,Y:(y:number)=>number,S:number,gates:{side:number;at:number}[]){const i=S*.06,x0=X(r.x)+i,y0=Y(r.y)+i,x1=X(r.x+r.width)-i,y1=Y(r.y+r.height)-i,col='#9A6A3E';
 const run=(side:number,a0:number,a1:number,fixed:number,vertical:boolean)=>{const g=gates.find(q=>q.side===side);if(!g){fence(c,vertical?fixed:a0,vertical?a0:fixed,vertical?fixed:a1,vertical?a1:fixed,S,col,vertical);return;}const g0=(vertical?Y(g.at):X(g.at))-S*.1,g1=(vertical?Y(g.at+1):X(g.at+1))+S*.1;
  fence(c,vertical?fixed:a0,vertical?a0:fixed,vertical?fixed:g0,vertical?g0:fixed,S,col,vertical);fence(c,vertical?fixed:g1,vertical?g1:fixed,vertical?fixed:a1,vertical?a1:fixed,S,col,vertical);};
 run(0,x0,x1,y0,false);run(2,x0,x1,y1,false);run(3,y0,y1,x0,true);run(1,y0,y1,x1,true);}

/** Wall segments of the home map as one continuous stone wall: crenellations to the enemy side, towers, a gatehouse on the road, cracks by damage, rubble at 0. */
export function paintWalls(c:Ctx,map:MapView,walls:readonly HullView[],X:(x:number)=>number,Y:(y:number)=>number,S:number){
 const list=walls.filter(w=>w.mapId===map.id).sort((a,b)=>a.cell.y-b.cell.y);if(!list.length)return;const at=new Map(list.map(w=>[w.cell.x+','+w.cell.y,w]));
 const gates=new Set(list.filter(w=>isWallGate(map,w.cell)).map(w=>w.cell.y)),ys=list.map(w=>w.cell.y),towers=new Set<number>([ys[0]!,ys[ys.length-1]!]);
 for(const g of gates){towers.add(g-1);towers.add(g+1);}const marks=[...towers].sort((a,b)=>a-b);for(let i=1;i<marks.length;i++){const a=marks[i-1]!,b=marks[i]!;if(b-a>=8&&!gates.has(Math.round((a+b)/2)))towers.add(Math.round((a+b)/2));}
 const lw=Math.max(1,S*.045),thin=Math.max(.6,S*.022),standing=(x:number,y:number)=>{const w=at.get(x+','+y);return !!w&&w.hp>0;};
 // pass 1: east shadows (under everything), pass 2: wall bodies, pass 3: towers on top
 for(const w of list){if(w.hp<=0)continue;const {x,y}=w.cell,x1=X(x+1)-S*.06,top=standing(x,y-1)||gates.has(y-1)?0:S*.1;c.fillStyle='rgba(12,22,12,.38)';c.fillRect(x1,Y(y)+top+S*.06,S*.24,S-top);}
 for(const w of list){const {x,y}=w.cell,x0=X(x)+S*.06,x1=X(x+1)-S*.06,ya=Y(y),yb=Y(y+1),ratio=w.maxHp>0?Math.max(0,Math.min(1,w.hp/w.maxHp)):1,seed=hash(x,y,90);
  if(w.hp<=0){rubble(c,X(x),ya,S,seed,standing(x,y-1),standing(x,y+1));continue;}
  if(gates.has(y)){
   // gatehouse: stone jambs north and south, the road runs under an arched timber gate
   const jh=S*.2;for(const [jy,h] of [[ya,jh],[yb-jh,jh]] as [number,number][]){c.fillStyle='#8B8473';c.fillRect(x0-S*.06,jy,x1-x0+S*.12,h);c.strokeStyle=INK;c.lineWidth=lw;c.strokeRect(x0-S*.06,jy,x1-x0+S*.12,h);}
   c.fillStyle='rgba(20,14,10,.55)';c.fillRect(x0,ya+jh,x1-x0,S*.08);
   const gx0=x0+S*.1,gx1=x1-S*.1,gy0=ya+jh+S*.06,gy1=yb-jh-S*.02;c.fillStyle='#7C532F';c.fillRect(gx0,gy0,gx1-gx0,gy1-gy0);for(let k=1;k<4;k++)seg(c,gx0+k*(gx1-gx0)/4,gy0,gx0+k*(gx1-gx0)/4,gy1,'rgba(40,24,12,.6)',thin);
   for(const fy of [.3,.72])seg(c,gx0,gy0+(gy1-gy0)*fy,gx1,gy0+(gy1-gy0)*fy,'#35312D',Math.max(1,S*.055));for(let k=0;k<4;k++)for(const fy of [.3,.72])disc(c,gx0+(k+.5)*(gx1-gx0)/4,gy0+(gy1-gy0)*fy,Math.max(.6,S*.025),'#B9B2A0');
   c.strokeStyle=INK;c.lineWidth=lw;c.strokeRect(gx0,gy0,gx1-gx0,gy1-gy0);damage(c,gx0,gy0,gx1-gx0,gy1-gy0,ratio,seed,S);continue;}
  // body: outer stone, a paved walkway, a low parapet inside (west) and merlons outside (east, towards the enemy)
  c.fillStyle='#8E8775';c.fillRect(x0,ya,x1-x0,yb-ya);const wx0=x0+S*.15,wx1=x1-S*.27;c.fillStyle='#B0A994';c.fillRect(wx0,ya,wx1-wx0,yb-ya);
  if(S>=10)for(let k=0;k<3;k++){const yy=ya+k*S/3;seg(c,wx0,yy,wx1,yy,'rgba(70,64,54,.5)',thin);const jx=wx0+(wx1-wx0)*((k+(y%2))%2?.35:.7);seg(c,jx,yy,jx,yy+S/3,'rgba(70,64,54,.45)',thin);}
  // a low continuous inner parapet (town side)
  c.fillStyle='#C7C0AB';c.fillRect(x0,ya,S*.15,yb-ya);c.fillStyle='rgba(60,54,46,.55)';c.fillRect(x0+S*.15,ya,Math.max(1,S*.035),yb-ya);
  c.fillStyle='#4F4A40';c.fillRect(x1-S*.27,ya,S*.27,yb-ya);
  for(let k=0;k<3;k++){if(ratio<.5&&hash(x*3+k,y,91)<(.5-ratio)*2)continue;const my=ya+k*S/3+S*.03,mh=S/3*.7;c.fillStyle='#D3CCB8';c.fillRect(x1-S*.27,my,S*.27,mh);c.fillStyle='#736C5C';c.fillRect(x1-S*.27,my+mh,S*.27,S*.07);c.strokeStyle=INK;c.lineWidth=thin;c.strokeRect(x1-S*.27,my,S*.27,mh+S*.07);c.fillStyle='rgba(255,255,255,.3)';c.fillRect(x1-S*.25,my+S*.02,S*.08,mh*.6);}
  seg(c,x0,ya,x0,yb,INK,lw);seg(c,x1,ya,x1,yb,INK,lw);
  if(!standing(x,y-1)&&!gates.has(y-1))seg(c,x0,ya,x1,ya,INK,lw);
  if(!standing(x,y+1)&&!gates.has(y+1)&&y+1<map.height){const fh=S*.26;c.fillStyle='#6F6858';c.fillRect(x0,yb-fh,x1-x0,fh);for(let k=1;k<3;k++)seg(c,x0+k*(x1-x0)/3,yb-fh,x0+k*(x1-x0)/3,yb,'rgba(30,26,22,.55)',thin);seg(c,x0,yb-fh/2,x1,yb-fh/2,'rgba(30,26,22,.45)',thin);c.strokeStyle=INK;c.lineWidth=lw;c.strokeRect(x0,yb-fh,x1-x0,fh);}
  damage(c,wx0,ya,x1-wx0,yb-ya,ratio,seed,S);}
 for(const w of list){const {x,y}=w.cell;if(!towers.has(y)||w.hp<=0||gates.has(y))continue;const ratio=w.maxHp>0?Math.max(0,Math.min(1,w.hp/w.maxHp)):1,cx=X(x+.5),cy=Y(y+.5),r=S*.56,seed=hash(x,y,90);
  oval(c,cx+S*.16,cy+S*.18,r,r*.85,'rgba(12,22,12,.36)');disc(c,cx,cy,r,'#958E7B',INK,lw);
  for(let k=0;k<10;k++){if(ratio<.5&&hash(k,y,92)<(.5-ratio)*2)continue;const a=k*Math.PI/5;rr(c,cx+Math.cos(a)*r*.86-S*.075,cy+Math.sin(a)*r*.86-S*.075,S*.15,S*.15,S*.03);c.fillStyle='#CEC7B3';c.fill();c.strokeStyle=INK;c.lineWidth=thin;c.stroke();}
  // a slate cone roof lit from the top left (like the citadel towers)
  cone(c,cx,cy,r*.68,S);
  if(y===ys[0]||gates.has(y+1)||gates.has(y-1)){seg(c,cx,cy-S*.04,cx,cy-S*.66,'#4A3322',Math.max(1,S*.035));poly(c,[cx,cy-S*.66,cx+S*.36,cy-S*.57,cx,cy-S*.48],'#3E6FA8',INK,Math.max(.6,S*.02));}
  damage(c,cx-r*.7,cy-r*.7,r*1.4,r*1.4,ratio,seed+.5,S);}}
/** A slate cone roof seen from above, lit from the top left: a shaded disc with rings of tiles and a brass finial. */
function cone(c:Ctx,cx:number,cy:number,r:number,S:number){disc(c,cx,cy,r,lin(c,cx-r,cy-r,cx+r,cy+r,[[0,'#8FB0D0'],[.5,'#58799C'],[1,'#344B66']]),INK,Math.max(.8,S*.03));
 for(const k of [.72,.45])disc(c,cx-r*(1-k)*.25,cy-r*(1-k)*.25,r*k,'rgba(0,0,0,0)','rgba(20,30,45,.35)',Math.max(.6,S*.02));c.beginPath();c.arc(cx,cy,r*.82,Math.PI*1.05,Math.PI*1.45);c.strokeStyle='rgba(255,255,255,.35)';c.lineWidth=Math.max(.8,S*.035);c.stroke();disc(c,cx,cy,Math.max(1.2,S*.06),'#D6B36B',INK,Math.max(.5,S*.015));}
function damage(c:Ctx,x:number,y:number,w:number,h:number,ratio:number,seed:number,S:number){if(ratio>=.85)return;const n=(ratio<.85?1:0)+(ratio<.6?1:0)+(ratio<.4?2:0)+(ratio<.2?2:0);
 if(ratio<.35){c.fillStyle='rgba(40,30,22,.28)';c.beginPath();c.ellipse(x+w*.5,y+h*.55,w*.45,h*.32,0,0,Math.PI*2);c.fill();}
 for(let i=0;i<n;i++){let px=x+w*(.15+.7*hash(i,seed*1e5,93)),py=y+h*(.05+.6*hash(i,seed*1e5,94));const pts:[number,number][]=[[px,py]];for(let k=0;k<3;k++){px+=(hash(i*7+k,seed*1e5,95)-.5)*S*.32;py+=S*(.09+.1*hash(i*7+k,seed*1e5,96));pts.push([Math.max(x,Math.min(x+w,px)),Math.min(y+h,py)]);}
  for(const [color,width] of [['rgba(255,250,235,.35)',Math.max(1.4,S*.06)],['#241D18',Math.max(1,S*.035)]] as [string,number][]){c.beginPath();c.moveTo(pts[0]![0]+(width>S*.05?S*.015:0),pts[0]![1]);for(const [qx,qy] of pts.slice(1))c.lineTo(qx+(width>S*.05?S*.015:0),qy);c.strokeStyle=color;c.lineWidth=width;c.stroke();}}}
function rubble(c:Ctx,x0:number,y0:number,S:number,seed:number,north:boolean,south:boolean){oval(c,x0+S*.55,y0+S*.52,S*.56,S*.44,'rgba(70,60,48,.5)');
 // broken stubs keep the line of the wall readable next to standing neighbours
 for(const [on,sy] of [[north,y0],[south,y0+S*.78]] as [boolean,number][])if(on){poly(c,[x0+S*.06,sy,x0+S*.94,sy,x0+S*.94,sy+S*.14,x0+S*.7,sy+S*.22,x0+S*.45,sy+S*.12,x0+S*.2,sy+S*.24,x0+S*.06,sy+S*.16],'#8B8473',INK,Math.max(.8,S*.035));}
 for(let i=0;i<11;i++){const px=x0+S*(.1+.9*hash(i,seed*1e5,97)),py=y0+S*(.18+.66*hash(i,seed*1e5,98)),r=S*(.07+.08*hash(i,seed*1e5,99));
  rr(c,px-r,py-r*.8,r*2,r*1.6,r*.45);c.fillStyle=['#ABA48F','#8E8776','#BDB6A1','#7A7363'][i%4]!;c.fill();c.strokeStyle=INK;c.lineWidth=Math.max(.7,S*.03);c.stroke();c.fillStyle='rgba(255,255,255,.25)';c.fillRect(px-r*.7,py-r*.6,r*.6,r*.3);}}
/** The core crystal over the citadel's dais: its glow follows core hp and pulses gently (no pulse with reduced motion). */
export function paintCrystal(c:Ctx,cx:number,cy:number,S:number,ratio:number,wallMs:number,reduced:boolean){const r=Math.max(0,Math.min(1,ratio)),pulse=reduced?1:.88+.12*Math.sin(wallMs/650),glow=S*(.7+.6*r)*pulse;
 disc(c,cx,cy,glow,rad(c,cx,cy,glow,[[0,'rgba(150,230,255,'+(.25+.45*r)+')'],[.55,'rgba(90,190,235,'+(.1+.2*r)+')'],[1,'rgba(90,190,235,0)']]));
 const h=S*.42,wd=S*.2,y=cy-S*.06,light=r>.3?'#BFF2FF':'#A9C6D2',mid=r>.3?'#5EC4EA':'#7EA2B4',dark=r>.3?'#2A7FAE':'#4F6E80';
 poly(c,[cx,y-h,cx-wd,y-h*.35,cx-wd*.8,y+h*.45,cx,y+h*.7],light);poly(c,[cx,y-h,cx+wd,y-h*.35,cx+wd*.8,y+h*.45,cx,y+h*.7],mid);poly(c,[cx-wd*.8,y+h*.45,cx,y+h*.7,cx+wd*.8,y+h*.45,cx,y+h*.25],dark);
 poly(c,[cx,y-h,cx-wd,y-h*.35,cx-wd*.8,y+h*.45,cx,y+h*.7,cx+wd*.8,y+h*.45,cx+wd,y-h*.35],undefined,INK,Math.max(1,S*.035));seg(c,cx,y-h,cx,y+h*.25,'rgba(255,255,255,.55)',Math.max(.7,S*.025));
 if(r<.5){seg(c,cx-wd*.5,y-h*.2,cx+wd*.1,y+h*.05,'#1F2E36',Math.max(.8,S*.025));seg(c,cx+wd*.1,y+h*.05,cx-wd*.2,y+h*.35,'#1F2E36',Math.max(.8,S*.025));}
 const sp=S*.08*pulse;seg(c,cx-wd*.45-sp,y-h*.45,cx-wd*.45+sp,y-h*.45,'#FFFFFF',Math.max(.8,S*.025));seg(c,cx-wd*.45,y-h*.45-sp,cx-wd*.45,y-h*.45+sp,'#FFFFFF',Math.max(.8,S*.025));}
/** A wooden spiked barricade (cheval de frise) in one cell; stakes break as it loses hp. */
export function paintBarricade(c:Ctx,cx:number,cy:number,size:number,ratio:number){
 const s=size,lw=Math.max(1,s*.045);
 c.save();
 oval(c,cx+s*.24,cy+s*.1,s*.17,s*.5,'rgba(12,22,12,.38)');
 c.translate(cx,cy);
 c.rotate(-Math.PI/2);
 c.translate(-cx,-cy);
 const stake=(x0:number,y0:number,x1:number,y1:number,broken:boolean)=>{const dx=x1-x0,dy=y1-y0,l=Math.hypot(dx,dy)||1,nx=-dy/l,ny=dx/l,wv=s*.075,tip=s*.15;
  poly(c,[x0+nx*wv,y0+ny*wv,x0-nx*wv,y0-ny*wv,x1-nx*wv,y1-ny*wv,x1+nx*wv,y1+ny*wv],'#A8743F',INK,lw);seg(c,x0+nx*wv*.4,y0+ny*wv*.4,x1+nx*wv*.4,y1+ny*wv*.4,'rgba(255,225,170,.45)',Math.max(.6,s*.025));
  if(broken){poly(c,[x1-nx*wv,y1-ny*wv,x1+dx/l*s*.05+nx*wv*.3,y1+dy/l*s*.05+ny*wv*.3,x1+nx*wv,y1+ny*wv],'#E6D2A6',INK,Math.max(.6,s*.02));}
  else poly(c,[x1-nx*wv,y1-ny*wv,x1+dx/l*tip,y1+dy/l*tip,x1+nx*wv,y1+ny*wv],'#EAD8AE',INK,Math.max(.6,s*.025));};
 // three crossed pairs of sharpened stakes on a log beam (a cheval de frise); stakes break as it loses hp
 const pairs:[number,boolean,boolean][]=[-1,0,1].map(i=>[i,ratio<.6&&hash(i,1,77)<(.6-ratio)*1.8,ratio<.6&&hash(i,2,77)<(.6-ratio)*1.8]);
 for(const [i,b1] of pairs){const bx=cx+i*s*.3;stake(bx+s*.13,cy+s*.24,bx-s*.13,cy-s*.32*(b1?.5:1),b1);}
 rr(c,cx-s*.47,cy-s*.08,s*.94,s*.18,s*.09);c.fillStyle='#6E4526';c.fill();c.strokeStyle=INK;c.lineWidth=lw;c.stroke();seg(c,cx-s*.42,cy-s*.04,cx+s*.42,cy-s*.04,'rgba(255,225,180,.35)',Math.max(.6,s*.03));
 for(const ex of [-.47,.47])disc(c,cx+ex*s,cy+s*.01,s*.08,'#D2AE7C',INK,Math.max(.6,s*.03));
 for(const [i,,b2] of pairs){const bx=cx+i*s*.3;stake(bx-s*.13,cy+s*.24,bx+s*.13,cy-s*.32*(b2?.5:1),b2);disc(c,bx,cy,s*.05,'#D8C08A',INK,Math.max(.5,s*.02));}
 c.restore();
}
