import {MELEE_SPLASH_TARGETS,type Cell,type FortKind,type MapView,type Position,type PublicSnapshot,type TowerKind,type WeaponKind} from '../src/shared/contracts.js';
import {formatCoordinate} from '../src/shared/coordinates.js';
import {ENEMY_ABILITIES,ENEMY_INFO,ENEMY_KINDS,type EnemyKind} from '../src/shared/enemies.js';
import {SEATED_SCALE,STATION_LABEL,TERRAIN_ALIAS,pick,sceneObjects,selectionCell,selectionCenter,spriteSize,terrainCrop,towerLook} from './scene.js';
import {FORT_SPRITE,loadExtraSprites,validateManifest} from './art.js';
import {ECHO_BURST_GAME_MS,EffectBuffer} from './effects.js';
import {loadEnemyAnims,pickFrame} from './enemy-anim.js';
import type {EnemyAnim} from './enemy-anim.js';
import {GaitTracker,armlessBody,paintHero,ATTACK_MS,WEAPON_ART} from './character.js';
import type {HeroBody} from './character.js';
import {coreRect,isTown,paintBarricade,paintCrystal,paintTown,paintWalls} from './town.js';
import type {TileDrawer} from './town.js';
import type {TransientEffect} from './effects.js';
import {placeLabels,rulerLabels,shortLabels,stackOffsets} from './layout.js';
import type {Box,LabelRequest,Stack} from './layout.js';
import type {Hit,Manifest,Rect,SceneObject,Selection,SuppressionGlyph} from './scene.js';
export type {Selection,Hit} from './scene.js';
const FLAT:Record<string,string>={grass:'#365A42',earth:'#8A6849',path:'#A18C66',water:'#486E78'};
export class Renderer {
 private ctx:CanvasRenderingContext2D;private atlas:HTMLImageElement|null=null;private terrain:HTMLImageElement|null=null;private extras=new Map<string,HTMLImageElement>();private anims=new Map<EnemyKind,EnemyAnim>();
 private snapshot:PublicSnapshot|null=null;private positions=new Map<string,Position>();private mapId='';private width=0;private height=0;private scale=20;private x=30;private y=30;private pointers=new Map<number,{x:number;y:number}>();private pinch=0;private objects:SceneObject[]=[];fitCover=false;private fitScale=0;private hasUsableFit=false;private effectBuffer=new EffectBuffer();private effectWallMs=0;private effectGameMs=0;private reducedMotion=false;
 private spread=new Map<string,{dx:number;dy:number}>();private stacks:Stack[]=[];private aims=new Map<string,{targetId:string;fallback:Position|null;wallMs:number;until:number;melee:boolean;weaponKind?:WeaponKind;fixedAngle?:number;beamEnd?:Position}>();private gaits=new GaitTracker();private bodies=new Map<HeroBody,HTMLCanvasElement>();private muzzles=new Map<string,Position>();private rulerWidths=new Map<string,number>();private townLayer:{key:string;canvas:HTMLCanvasElement}|null=null;private offscreen=true;private tints=new Map<string,HTMLCanvasElement>();
 private teleportTool:{playerId:string;mapId:string;phaseId:string;cell:Cell|null;valid:boolean;pointer:number|null;locked:boolean;preview:(cell:Cell|null,valid:boolean)=>void;drop:(cell:Cell)=>void;cancel:()=>void}|null=null;
 doubled:((cell:Cell)=>boolean)|null=null;selection:Selection=null;marks:{cells:Cell[];anchor:Cell|null}|null=null;plan:{type:'build-tower'|'build-fort';kind:string;cell:Cell}[]|null=null;ghost:{cell:Cell;kind:string;rangeCells:number|null}|null=null;lastShift=false;layers={grid:true,routes:true,build:true,range:true,rulers:false};hover:{x:number;y:number}|null=null;follow=false;art:'loading'|'ready'|'failed'='loading';manifest:Manifest|null=null;menuRequested:((sx:number|null,sy:number|null,cell?:Cell)=>void)|null=null;gesture:(()=>void)|null=null;
 constructor(private canvas:HTMLCanvasElement,private picked:(hits:Hit[])=>void,private cleared:()=>void,private cameraChanged:()=>void){const ctx=canvas.getContext('2d');if(!ctx)throw new Error('CANVAS_UNAVAILABLE');this.ctx=ctx;
 new ResizeObserver(()=>this.resize()).observe(canvas);
 const watchDpr=()=>{const m=window.matchMedia?.('(resolution: '+(window.devicePixelRatio||1)+'dppx)');m?.addEventListener?.('change',()=>{this.resize();watchDpr();},{once:true});};watchDpr();
 canvas.addEventListener('wheel',event=>{event.preventDefault();if(event.deltaY===0)return;this.gesture?.();const r=canvas.getBoundingClientRect();this.zoom(event.deltaY<0?1.15:1/1.15,event.clientX-r.left,event.clientY-r.top);},{passive:false});
 let down:{x:number;y:number;originX:number;originY:number;id:number}|null=null;let distance=0;let pressTimer:number|null=null;let pressStart:{id:number;x:number;y:number}|null=null;let longPressed:number|null=null;const cancelPress=()=>{if(pressTimer!==null)window.clearTimeout(pressTimer);pressTimer=null;pressStart=null;};
 canvas.addEventListener('pointerdown',event=>{if(event.pointerType==='mouse'&&event.button!==0)return;event.preventDefault?.();window.getSelection?.()?.removeAllRanges?.();const r=canvas.getBoundingClientRect();this.pointers.set(event.pointerId,{x:event.clientX-r.left,y:event.clientY-r.top});canvas.setPointerCapture(event.pointerId);canvas.focus();distance=0;if(this.teleportTool&&!this.teleportTool.locked){const hits=this.snapshot?pick(this.snapshot,this.positions,(event.clientX-r.left-this.x)/this.scale,(event.clientY-r.top-this.y)/this.scale,this.scale):[];if(hits.some(h=>h.kind==='player'&&h.id===this.teleportTool!.playerId)){this.teleportTool.pointer=event.pointerId;down=null;this.teleportPreview(event.clientX-r.left,event.clientY-r.top);return;}}down={x:event.clientX,y:event.clientY,originX:this.x,originY:this.y,id:event.pointerId};if(this.pointers.size===2){if(this.follow){this.follow=false;this.cameraChanged();}const [a,b]=[...this.pointers.values()];this.pinch=Math.hypot(a!.x-b!.x,a!.y-b!.y);}if(event.pointerType!=='mouse'){cancelPress();if(this.pointers.size===1&&!this.teleportTool){const x=event.clientX-r.left,y=event.clientY-r.top;pressStart={id:event.pointerId,x,y};pressTimer=window.setTimeout(()=>{pressTimer=null;if(!pressStart)return;longPressed=pressStart.id;pressStart=null;this.lastShift=false;if(x>=this.gutter&&y>=this.gutter)this.choose(x,y,true);},450);}}});
 canvas.addEventListener('pointermove',event=>{if(event.pointerType==='mouse'){const r=canvas.getBoundingClientRect();this.hover={x:event.clientX-r.left,y:event.clientY-r.top};}if(!this.pointers.has(event.pointerId))return;if(event.pointerType==='mouse'&&event.buttons===0){up(event,false);return;}const r=canvas.getBoundingClientRect();this.pointers.set(event.pointerId,{x:event.clientX-r.left,y:event.clientY-r.top});if(pressStart&&pressStart.id===event.pointerId&&Math.hypot(event.clientX-r.left-pressStart.x,event.clientY-r.top-pressStart.y)>8)cancelPress();if(this.teleportTool?.pointer===event.pointerId){this.teleportPreview(event.clientX-r.left,event.clientY-r.top);return;}if(this.pointers.size===2){const [a,b]=[...this.pointers.values()];const next=Math.hypot(a!.x-b!.x,a!.y-b!.y);this.gesture?.();if(this.pinch>0)this.zoom(next/this.pinch,(a!.x+b!.x)/2,(a!.y+b!.y)/2);this.pinch=next;distance=10;return;}if(down&&down.id===event.pointerId){const dx=event.clientX-down.x,dy=event.clientY-down.y;distance=Math.max(distance,Math.hypot(dx,dy));if(distance>=5)this.hover=null;if(distance>8)this.gesture?.();this.x=down.originX+dx;this.y=down.originY+dy;this.follow=false;this.clamp();this.cameraChanged();}});
 const up=(event:PointerEvent,pick=true)=>{const r=canvas.getBoundingClientRect();const sx=event.clientX-r.left,sy=event.clientY-r.top,wasLong=longPressed===event.pointerId;if(wasLong)longPressed=null;cancelPress();if(this.teleportTool?.pointer===event.pointerId){const tool=this.teleportTool;tool.pointer=null;this.pointers.delete(event.pointerId);if(pick){this.teleportPreview(sx,sy);if(tool.valid&&tool.cell){tool.locked=true;tool.drop({...tool.cell});}}else this.cancelTeleport();down=null;return;}this.lastShift=event.shiftKey;if(pick&&down&&distance<5&&this.pointers.size===1&&sx>=this.gutter&&sy>=this.gutter&&!wasLong)this.choose(sx,sy);this.pointers.delete(event.pointerId);this.pinch=0;const rest=this.pointers.size===1?[...this.pointers.entries()][0]:undefined;if(rest){const [id,p]=rest;down={x:p.x+r.left,y:p.y+r.top,originX:this.x,originY:this.y,id};distance=10;}else down=null;};
 canvas.addEventListener('pointerleave',()=>{this.hover=null;});canvas.addEventListener('pointerup',event=>up(event));canvas.addEventListener('pointercancel',event=>up(event,false));canvas.addEventListener('contextmenu',event=>{event.preventDefault();if(this.teleportTool)return;const r=canvas.getBoundingClientRect(),sx=event.clientX-r.left,sy=event.clientY-r.top;this.lastShift=false;if(sx>=this.gutter&&sy>=this.gutter)this.choose(sx,sy,true);});
 canvas.addEventListener('lostpointercapture',event=>{if(this.pointers.has(event.pointerId))up(event,false);});canvas.addEventListener('dragstart',event=>event.preventDefault());canvas.addEventListener('selectstart',event=>event.preventDefault());canvas.addEventListener('mousedown',event=>{if(event.detail>1)event.preventDefault();});
 window.addEventListener?.('blur',()=>{for(const id of [...this.pointers.keys()])up({pointerId:id,clientX:0,clientY:0,shiftKey:false} as PointerEvent,false);});
 canvas.addEventListener('dblclick',event=>{const cell=this.teleportTool?null:this.cellAt(event);if(cell&&this.doubled?.(cell))return;this.center();});
 canvas.addEventListener('keydown',event=>{if(event.key==='ContextMenu'||(event.key==='F10'&&event.shiftKey)){event.preventDefault();this.menuRequested?.(null,null);return;}if(['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','+','-','=','Home','Escape'].includes(event.key))event.preventDefault();else return;if(event.key!=='Escape')this.gesture?.();if(event.key==='Home')this.fit();else if(event.key==='+'||event.key==='=')this.zoom(1.2);else if(event.key==='-')this.zoom(1/1.2);else if(event.key==='Escape'){if(this.teleportTool){const cancel=this.teleportTool.cancel;this.cancelTeleport();cancel();}else this.cleared();}else {this.x+=event.key==='ArrowLeft'?40:event.key==='ArrowRight'?-40:0;this.y+=event.key==='ArrowUp'?40:event.key==='ArrowDown'?-40:0;this.follow=false;this.clamp();this.cameraChanged();}});
 }
 async load():Promise<void>{this.art='loading';try{const response=await fetch('/art/asset-manifest.json');if(!response.ok)throw new Error('ART_UNAVAILABLE');const m=validateManifest(await response.json());
 const load=(url:string)=>new Promise<HTMLImageElement>((resolve,reject)=>{const image=new Image();image.onload=()=>resolve(image);image.onerror=reject;image.src=url;});
 const atlasLoad=load(m.atlas.url),terrainLoad=load(m.terrain.url);
 const extraLoad=loadExtraSprites(m,load);
 // monster animation strips (enemy-anim.ts) are best-effort too: a monster without them keeps its still sprite.
 const animLoad=loadEnemyAnims(load,async url=>{const r=await fetch(url);if(!r.ok)throw new Error('ANIM_UNAVAILABLE');return r.json();});
 const [atlas,terrain,anims,extras]=await Promise.all([atlasLoad,terrainLoad,animLoad,extraLoad]);
 this.anims=anims;
 if(atlas.naturalWidth!==m.atlas.nativeWidth||atlas.naturalHeight!==m.atlas.nativeHeight||terrain.naturalWidth!==m.terrain.nativeWidth||terrain.naturalHeight!==m.terrain.nativeHeight)throw new Error('ART_INVALID');
 this.manifest=m;this.atlas=atlas;this.terrain=terrain;this.extras=extras;this.bodies.clear();for(const key of ['hero','medic'] as const){const body=armlessBody(atlas,m.atlas.sprites[key]!.sourceRect,key);if(body)this.bodies.set(key,body);}this.art='ready';
 }catch(error){this.art='failed';throw error;}}
 armTeleport(playerId:string,preview:(cell:Cell|null,valid:boolean)=>void,drop:(cell:Cell)=>void,cancel:()=>void){if(!this.snapshot)return;this.teleportTool={playerId,mapId:this.snapshot.map.id,phaseId:this.snapshot.run.phaseId,cell:null,valid:false,pointer:null,locked:false,preview,drop,cancel};this.canvas.style.cursor='crosshair';}
 cancelTeleport(){this.teleportTool=null;this.canvas.style.cursor='';}
 private teleportPreview(sx:number,sy:number){const tool=this.teleportTool,s=this.snapshot;if(!tool||!s)return;const cell={x:Math.floor((sx-this.x)/this.scale),y:Math.floor((sy-this.y)/this.scale)},valid=s.map.walkable.some(c=>c.x===cell.x&&c.y===cell.y)&&!s.towers.some(t=>t.cell.x===cell.x&&t.cell.y===cell.y)&&!s.forts.some(f=>f.mapId===s.map.id&&f.cell.x===cell.x&&f.cell.y===cell.y)&&![...s.walls,s.core].some(h=>h.mapId===s.map.id&&h.cell.x===cell.x&&h.cell.y===cell.y);tool.cell=cell;tool.valid=valid;tool.preview({...cell},valid);}
 acceptSnapshot(snapshot:PublicSnapshot,reset=false){if(this.teleportTool&&(snapshot.map.id!==this.teleportTool.mapId||snapshot.run.phaseId!==this.teleportTool.phaseId)){const cancel=this.teleportTool.cancel;this.cancelTeleport();cancel();}this.reducedMotion=window.matchMedia?.('(prefers-reduced-motion: reduce)').matches??false;this.effectBuffer.accept(snapshot,reset,this.reducedMotion);}
 private usableViewport(width=this.width,height=this.height):boolean{return Number.isFinite(width)&&Number.isFinite(height)&&width>50&&height>50;}private get gutter(){return this.layers.rulers?30:0;}
// The map cell under a mouse event; null on the ruler, off the map or without a usable fit.
private cellAt(event:{clientX?:number;clientY?:number}|undefined):Cell|null{
 if(!this.snapshot||!this.hasUsableFit||!this.usableViewport())return null;
 const clientX=event?.clientX,clientY=event?.clientY;
 if(typeof clientX!=='number'||typeof clientY!=='number'||!Number.isFinite(clientX)||!Number.isFinite(clientY))return null;
 const r=this.canvas.getBoundingClientRect(),sx=clientX-r.left,sy=clientY-r.top;
 if(sx<this.gutter||sy<this.gutter)return null;
 const cell={x:Math.floor((sx-this.x)/this.scale),y:Math.floor((sy-this.y)/this.scale)},{map}=this.snapshot;
 if(cell.x<0||cell.y<0||cell.x>=map.width||cell.y>=map.height)return null;
 return cell;
}
 private resize(){const r=this.canvas.getBoundingClientRect(),preserve=this.hasUsableFit&&this.usableViewport()&&Number.isFinite(this.scale)&&this.scale>0,cx=preserve?(this.width/2-this.x)/this.scale:0,cy=preserve?(this.height/2-this.y)/this.scale:0;this.width=Number.isFinite(r.width)?Math.max(0,r.width):0;this.height=Number.isFinite(r.height)?Math.max(0,r.height):0;const deviceScale=window.devicePixelRatio||1,dpr=Number.isFinite(deviceScale)&&deviceScale>0?deviceScale:1;this.canvas.width=Math.round(this.width*dpr);this.canvas.height=Math.round(this.height*dpr);this.ctx.setTransform(dpr,0,0,dpr,0,0);this.ctx.imageSmoothingEnabled=true;if('imageSmoothingQuality' in this.ctx)this.ctx.imageSmoothingQuality='high';if(!this.usableViewport()){this.hasUsableFit=false;return;}if(preserve){this.x=this.width/2-cx*this.scale;this.y=this.height/2-cy*this.scale;this.clamp();this.cameraChanged();}else if(this.snapshot)this.fit();}
 update(snapshot:PublicSnapshot,positions:Map<string,Position>,renderWallMs=snapshot.serverWallMs,renderGameMs=snapshot.gameMs){this.snapshot=snapshot;this.positions=positions;this.effectWallMs=renderWallMs;this.effectGameMs=renderGameMs;this.reducedMotion=window.matchMedia?.('(prefers-reduced-motion: reduce)').matches??false;this.objects=sceneObjects(snapshot,positions,new Set(this.extras.keys()));if(snapshot.map.id!==this.mapId){this.mapId=snapshot.map.id;this.aims.clear();this.fit();}this.spreadStacks();if(this.follow)this.center(false);}
 /** V-2: actors sharing a cell are spread on a small circle inside it; a new offset is eased in so interpolation never jumps. */
 private spreadStacks(){const actors=this.objects.filter(o=>o.layer==='actor'&&o.ref!==null&&!o.seated),{offsets,stacks}=stackOffsets(actors.map(o=>({id:o.ref!.kind+':'+o.ref!.id,x:o.center.x,y:o.center.y})),STACK_RADIUS),next=new Map<string,{dx:number;dy:number}>();this.stacks=stacks;
 for(const o of actors){const key=o.ref!.kind+':'+o.ref!.id,target=offsets.get(key)??{dx:0,dy:0},old=this.spread.get(key),k=this.reducedMotion||!old?1:.25,current=old?{dx:old.dx+(target.dx-old.dx)*k,dy:old.dy+(target.dy-old.dy)*k}:target;next.set(key,current);if(current.dx||current.dy)o.center={x:o.center.x+current.dx,y:o.center.y+current.dy};}
 this.spread=next;}
 fit(){if(!this.snapshot||!this.usableViewport()){this.hasUsableFit=false;return;}const {map}=this.snapshot,gut=this.gutter,scale=Math.min((this.width-gut-20)/map.width,(this.height-gut-20)/map.height);if(!Number.isFinite(scale)||scale<=0||!Number.isFinite(map.width)||!Number.isFinite(map.height)||map.width<=0||map.height<=0){this.hasUsableFit=false;return;}this.fitScale=scale;this.scale=this.fitCover?Math.max((this.width-gut-20)/map.width,(this.height-gut-20)/map.height):scale;this.follow=false;this.x=gut+(this.width-gut-map.width*this.scale)/2;this.y=gut+(this.height-gut-map.height*this.scale)/2;this.hasUsableFit=true;this.clamp();this.cameraChanged();}
 zoom(factor:number,cx=this.width/2,cy=this.height/2){if(!this.hasUsableFit||!this.usableViewport()||!Number.isFinite(factor)||factor<=0)return;const next=Math.max(Math.min(5,this.fitScale||5),Math.min(Math.max(90,this.fitScale||90),this.scale*factor));if(!Number.isFinite(next)||next<=0)return;const ratio=next/this.scale;this.x=cx-(cx-this.x)*ratio;this.y=cy-(cy-this.y)*ratio;this.scale=next;this.clamp();this.cameraChanged();}
 private clamp(){if(!this.snapshot||!this.hasUsableFit||!this.usableViewport()||!Number.isFinite(this.scale)||this.scale<=0)return;this.x=Math.max(this.gutter-this.snapshot.map.width*this.scale+40,Math.min(this.width-40,this.x));this.y=Math.max(this.gutter-this.snapshot.map.height*this.scale+40,Math.min(this.height-40,this.y));}
 get zoomPercent(){return Math.round(this.scale/20*100);}
 /** The visible map area in cells, or null before a usable fit (used by the sound pan and distance). */
 viewCells():{x:number;y:number;width:number;height:number}|null{
  if(!this.hasUsableFit||!this.usableViewport()||!(this.scale>0))return null;
  return {x:-this.x/this.scale,y:-this.y/this.scale,width:this.width/this.scale,height:this.height/this.scale};
 }
 center(notify=true){if(!this.snapshot||!this.hasUsableFit||!this.usableViewport())return;const c=selectionCenter(this.snapshot,this.positions,this.selection);if(!c)return;this.x=this.width/2-c.x*this.scale;this.y=this.height/2-c.y*this.scale;this.clamp();if(notify)this.cameraChanged();}
 selectedCell():Cell|null{return this.snapshot?selectionCell(this.snapshot,this.positions,this.selection):null;}
 /** The on-screen square of the selection in CSS pixels from the canvas corner: the cell itself, or one cell centred on the selected object; null when nothing is drawn. */
 anchorBox():{x:number;y:number;size:number}|null{
  const s=this.snapshot,sel=this.selection;if(!s||!sel||!this.hasUsableFit||!this.usableViewport()||!(this.scale>0))return null;
  const S=this.scale;
  if(sel.kind==='cell')return {x:this.x+sel.cell.x*S,y:this.y+sel.cell.y*S,size:S};
  const o=this.objects.find(x=>x.ref!==null&&x.ref.kind===sel.kind&&x.ref.id===sel.id);if(!o)return null;
  return {x:this.x+o.center.x*S-S/2,y:this.y+o.center.y*S-S/2,size:S};
 }
 private choose(sx:number,sy:number,openMenu=false):boolean{if(!this.snapshot||!this.hasUsableFit||!this.usableViewport())return false;const wx=(sx-this.x)/this.scale,wy=(sy-this.y)/this.scale,hits=pick(this.snapshot,this.positions,wx,wy,this.scale,this.objects);if(hits.length){this.picked(hits);const hit=hits.at(-1);if(openMenu&&hit?.kind==='cell')this.menuRequested?.(sx,sy,hit.cell);return true;}const cell={x:Math.floor(wx),y:Math.floor(wy)};if(cell.x>=0&&cell.y>=0&&cell.x<this.snapshot.map.width&&cell.y<this.snapshot.map.height){this.picked([{kind:'cell',cell}]);return true;}this.cleared();return false;}
 draw(){const c=this.ctx;c.clearRect(0,0,this.width,this.height);if(this.width>0&&this.height>0){c.fillStyle='#15110E';c.fillRect(0,0,this.width,this.height);}const s=this.snapshot;if(!s||!this.hasUsableFit||!this.usableViewport()||!Number.isFinite(this.scale)||this.scale<=0||!Number.isFinite(this.x)||!Number.isFinite(this.y))return;const S=this.scale,X=(wx:number)=>this.x+wx*S,Y=(wy:number)=>this.y+wy*S;const {map}=s;const gut=this.gutter;
 c.save();c.beginPath();c.rect(gut,gut,this.width-gut,this.height-gut);c.clip();
 // run25: the home map (town, mountains, buildings) is one static layer; TD maps keep the per-cell tiles exactly as before.
 if(map.kind!=='td'){this.drawTown(map,X,Y,S);paintWalls(c,map,s.walls,X,Y,S);const core=coreRect(map);if(core&&s.core.mapId===map.id)paintCrystal(c,X(core.x+core.width/2),Y(core.y+core.height/2),S,s.core.maxHp>0?s.core.hp/s.core.maxHp:1,this.effectWallMs,this.reducedMotion);}
 else for(let y=0;y<map.height;y++)for(let x=0;x<map.width;x++){const kind=map.terrain[y*map.width+x]!;if(X(x+1)<=gut||Y(y+1)<=gut||X(x)>=this.width||Y(y)>=this.height)continue;
 const x0=Math.floor(X(x)),y0=Math.floor(Y(y)),w=Math.floor(X(x+1))-x0,h=Math.floor(Y(y+1))-y0;
 if(this.terrain&&this.manifest){const {rect}=terrainCrop(this.manifest,kind,x,y);c.drawImage(this.terrain,rect.x,rect.y,rect.width,rect.height,x0,y0,w,h);}
 else{c.fillStyle=FLAT[TERRAIN_ALIAS[kind]]!;c.fillRect(x0,y0,w,h);}
 if(kind==='stone'){c.fillStyle='#526B5866';c.fillRect(X(x)+S*.15,Y(y)+S*.15,S*.7,S*.7);}
 else if(kind==='blocked'){c.fillStyle='#15110E8C';c.fillRect(X(x),Y(y),S,S);c.strokeStyle='#C4CBB755';c.lineWidth=1;c.beginPath();c.moveTo(X(x)+S*.2,Y(y)+S*.2);c.lineTo(X(x+1)-S*.2,Y(y+1)-S*.2);c.stroke();}
 }
 if(this.layers.grid){c.strokeStyle='#f2e6cc22';c.lineWidth=0.5;c.beginPath();for(let x=0;x<=map.width;x++){c.moveTo(X(x),this.y);c.lineTo(X(x),this.y+map.height*S);}for(let y=0;y<=map.height;y++){c.moveTo(this.x,Y(y));c.lineTo(this.x+map.width*S,Y(y));}c.stroke();}
 if(this.layers.routes)for(const route of map.routes){
 const pts=route.cells.map(p=>({x:X(p.x+.5),y:Y(p.y+.5)}));
 c.setLineDash([Math.max(3,S*.3),Math.max(2,S*.2)]);c.strokeStyle='#F2E6CCBF';c.lineWidth=Math.max(1.5,S*.08);c.beginPath();pts.forEach((p,i)=>{if(i===0)c.moveTo(p.x,p.y);else c.lineTo(p.x,p.y);});c.stroke();c.setLineDash([]);
 for(let i=1;i<route.cells.length-1;i+=3){const a=route.cells[i]!,b=route.cells[i+1]!,cx=X(a.x+.5),cy=Y(a.y+.5),angle=Math.atan2(b.y-a.y,b.x-a.x);c.beginPath();for(const sign of [-1,1]){const theta=angle+Math.PI+sign*35*Math.PI/180;c.moveTo(cx,cy);c.lineTo(cx+Math.cos(theta)*S*.25,cy+Math.sin(theta)*S*.25);}c.stroke();}
 c.beginPath();c.arc(X(route.spawn.x+.5),Y(route.spawn.y+.5),S*.3,0,Math.PI*2);c.strokeStyle='#F2E6CC';c.stroke();
 c.beginPath();c.arc(X(route.finish.x+.5),Y(route.finish.y+.5),S*.3,0,Math.PI*2);c.strokeStyle='#E9B85A';c.stroke();
 }
 if(this.layers.build){const i=S*.12,a=S*.22;const brackets=(cells:Cell[],color:string,width:number)=>{c.strokeStyle=color;c.lineWidth=width;c.beginPath();for(const cell of cells){const x0=X(cell.x)+i,y0=Y(cell.y)+i,x1=X(cell.x+1)-i,y1=Y(cell.y+1)-i;
 c.moveTo(x0,y0+a);c.lineTo(x0,y0);c.lineTo(x0+a,y0);
 c.moveTo(x1-a,y0);c.lineTo(x1,y0);c.lineTo(x1,y0+a);
 c.moveTo(x0,y1-a);c.lineTo(x0,y1);c.lineTo(x0+a,y1);
 c.moveTo(x1-a,y1);c.lineTo(x1,y1);c.lineTo(x1,y1-a);}c.stroke();};
 brackets(map.buildable,'#C4CBB766',1);brackets(map.fortSlots,'#E9B85A',Math.max(1,S*.05));}
 const objects=this.objects,active=this.effectBuffer.active(this.effectWallMs,this.reducedMotion,this.effectGameMs),centers=new Map<string,Position>();for(const o of objects)if(o.ref)centers.set(o.ref.id,o.center);const pose=this.poses(active,centers);this.muzzles.clear();this.drawAuras(objects,X,Y,S);
 const badge=(bx:number,by:number,r:number)=>{c.beginPath();c.arc(bx,by,r,0,Math.PI*2);c.fillStyle='#15110E';c.fill();c.strokeStyle='#E9B85A';c.lineWidth=1.5;c.stroke();};
 const glyphText=(t:string,bx:number,by:number,r:number)=>{c.font='bold '+Math.max(10,Math.round(r*1.3))+'px Trebuchet MS, Segoe UI, sans-serif';c.fillStyle='#F2E6CC';c.textAlign='center';c.textBaseline='middle';c.fillText(t,bx,by);c.textBaseline='alphabetic';};
 for(const o of objects){
 const size=spriteSize(o.footprint,S)*(o.seated?SEATED_SCALE:1),p=o.ref?pose.get(o.ref.id):undefined,px=X(o.center.x),py=Y(o.center.y);
 // a hero who climbed into a watchtower sits in a dark hatch: the hatch is drawn first, then the small actor on top of it.
 if(o.seated){c.globalAlpha=.7;c.beginPath();c.arc(px,py,size*.55,0,Math.PI*2);c.fillStyle='#15110E';c.fill();}
 c.globalAlpha=o.alpha;if(o.custom==='barricade'){const f=o.hp;paintBarricade(c,px,py,size,f&&f.maxHp>0?f.hp/f.maxHp:1);}else if(o.custom===null&&o.layer==='actor'&&o.ref)this.actor(o,px,py,size,p);else if(o.custom===null)this.sprite(o.sprite,px+(p?.dx??0),py+(p?.dy??0),size,ROTATING_SPRITES.has(o.sprite)?(p?p.angle:REST_ANGLE[o.sprite]??0):0,o.tint);c.globalAlpha=1;if(o.layer==='bag'){c.beginPath();c.arc(px,py,size/2+2,0,Math.PI*2);c.strokeStyle='#E9B85A';c.lineWidth=2;c.stroke();}}
 for(const o of objects){
 const size=spriteSize(o.footprint,S)*(o.seated?SEATED_SCALE:1),px=X(o.center.x),py=Y(o.center.y);
 if(o.glyph==='snare'){const r=size*.36,dx=size*.5,dy=size*.5,d=Math.hypot(dx,dy),alpha=Math.acos(r/d),phi=Math.atan2(dy,dx);c.beginPath();c.arc(px,py,r,0,Math.PI*2);c.moveTo(px+r*Math.cos(phi-alpha),py+r*Math.sin(phi-alpha));c.lineTo(px+dx,py+dy);c.strokeStyle='#F2E6CC';c.lineWidth=1.5;c.stroke();}
 else if(o.glyph==='cargo'){const r=Math.max(6,size*.16),bx=px+size*.38,by=py-size*.38;badge(bx,by,r);glyphText('Г',bx,by,r);}
 if(o.level!==null){const r=Math.max(6,size*.16),bx=px-size*.38,by=py-size*.38;badge(bx,by,r);glyphText(String(o.level),bx,by,r);}
 if(o.effects.includes('slow')){c.beginPath();c.arc(px,py,size/2+1,0,Math.PI*2);c.strokeStyle='#93D8E9';c.lineWidth=2;c.stroke();}
 if(o.effects.includes('burn')){c.setLineDash([3,2]);c.beginPath();c.arc(px,py,size/2+4,0,Math.PI*2);c.strokeStyle='#F28C58';c.lineWidth=2;c.stroke();c.setLineDash([]);}
 if(o.effects.includes('bleed'))this.drawBleed(px,py,size);
 // V-13: the passive marker is a 4.5 px ring (was 3 px), readable at small zoom.
 if(o.passive){c.beginPath();c.arc(px+size*.45,py-size*.3,4.5,0,Math.PI*2);c.fillStyle='#15110E';c.fill();c.strokeStyle='#E9B85A';c.lineWidth=1.5;c.stroke();}
 }
 // V-2: one “×N” plate per cell that holds several actors (their sprites are spread inside the cell in update()).
 for(const st of this.stacks){const text='×'+st.count;c.font='bold 11px Trebuchet MS, Segoe UI, sans-serif';const w=c.measureText(text).width+8,h=14,bx=X(st.cellX+1)-w-1,by=Y(st.cellY+1)-h-1;c.fillStyle='#15110E';c.fillRect(bx,by,w,h);c.strokeStyle='#E9B85A';c.lineWidth=1;c.strokeRect(bx,by,w,h);c.fillStyle='#F2E6CC';c.textAlign='center';c.textBaseline='middle';c.fillText(text,bx+w/2,by+h/2);c.textBaseline='alphabetic';}
 // monster ability marks on towers (jammed, damage down, fire rate down): one badge each along the top-right corner.
 for(const o of objects){if(o.suppression.length===0)continue;const size=spriteSize(o.footprint,S),px=X(o.center.x),py=Y(o.center.y),r=Math.max(4,size*.13);
  o.suppression.forEach((glyph,i)=>{const bx=px+size/2-r-i*(2*r+2),by=py-size/2+r;c.beginPath();c.arc(bx,by,r,0,Math.PI*2);c.fillStyle=SUPPRESSION_COLOR[glyph];c.fill();c.strokeStyle='#15110E';c.lineWidth=1;c.stroke();
   if(glyph==='jam'){c.fillStyle='#F2E6CC';c.fillRect(bx-r*.55,by-r*.15,r*1.1,r*.3);}});}
 this.gaits.sweep();this.drawEffects(X,Y,S,active,centers);
 const tool=this.teleportTool;if(tool?.cell){c.strokeStyle=tool.valid?'#E9B85A':'#FFACA0';c.lineWidth=3;c.setLineDash([5,4]);c.strokeRect(X(tool.cell.x),Y(tool.cell.y),S,S);const source=s.players.find(p=>p.id===tool.playerId)?.position;if(source){c.beginPath();c.moveTo(X(source.x),Y(source.y));c.lineTo(X(tool.cell.x+.5),Y(tool.cell.y+.5));c.stroke();}c.setLineDash([]);c.fillStyle='#15110E';c.fillRect(X(tool.cell.x),Y(tool.cell.y)-22,180,22);c.fillStyle='#F2E6CC';c.font='13px sans-serif';c.fillText('Предпросмотр · '+(tool.valid?formatCoordinate(tool.cell):'недоступно'),X(tool.cell.x)+4,Y(tool.cell.y)-6);}
 const sel=this.selection,sc=this.selectedCell(),selectedObject=sel&&sel.kind!=='cell'?objects.find(o=>o.ref!==null&&o.ref.kind===sel.kind&&o.ref.id===sel.id):undefined;
 if(selectedObject&&this.layers.range&&selectedObject.range!==null&&selectedObject.range>0){c.setLineDash(selectedObject.rangePreview?[3,5]:[6,4]);c.beginPath();c.arc(X(selectedObject.center.x),Y(selectedObject.center.y),selectedObject.range*S,0,Math.PI*2);c.strokeStyle=selectedObject.rangePreview?'#E9B85A66':'#E9B85AB3';c.lineWidth=1.5;c.stroke();c.setLineDash([]);}
 if(sel&&(sel.kind==='player'||sel.kind==='enemy')){if(selectedObject){c.beginPath();c.arc(X(selectedObject.center.x),Y(selectedObject.center.y),spriteSize(selectedObject.footprint,S)*(selectedObject.seated?SEATED_SCALE:1)/2+3,0,Math.PI*2);c.strokeStyle='#E9B85A';c.lineWidth=2;c.stroke();}}
 else if(sc){c.strokeStyle='#E9B85A';c.lineWidth=2;if(selectedObject?.rect){const r=selectedObject.rect;c.strokeRect(X(r.x),Y(r.y),r.width*S,r.height*S);}else c.strokeRect(X(sc.x),Y(sc.y),S,S);}
 // The hero's build plan: every planned building as a faded sprite under a yellow wash. It stays on the map when the task is cancelled.
 if(this.plan?.length){const extraKeys=new Set(this.extras.keys());
  for(const e of this.plan){const px=X(e.cell.x+.5),py=Y(e.cell.y+.5),gx=X(e.cell.x),gy=Y(e.cell.y),size=spriteSize(e.type==='build-tower'?'tower':'fort',S);
   c.globalAlpha=.5;
   if(e.type==='build-tower'){const look=towerLook(e.kind as TowerKind,extraKeys);if(this.extras.has(look.sprite)||this.manifest?.atlas.sprites[look.sprite==='watchtower'?'frost':look.sprite])this.sprite(look.sprite,px,py,size,0,look.tint);}
   else if(e.kind==='barricade')paintBarricade(c,px,py,size,1);
   else this.sprite(FORT_SPRITE[e.kind as FortKind]??'wall',px,py,size);
   c.globalAlpha=1;c.fillStyle='#E9B85A40';c.fillRect(gx,gy,S,S);c.strokeStyle='#E9B85A99';c.lineWidth=1;c.strokeRect(gx+.5,gy+.5,S-1,S-1);}}
 // «Массовая постройка» marks: filled cells, and the dashed anchor of a Shift or «Рамкой» rectangle.
 if(this.marks){this.marks.cells.forEach((m,i)=>{c.fillStyle='#E9B85A40';c.fillRect(X(m.x),Y(m.y),S,S);c.strokeStyle='#E9B85A';c.lineWidth=1.5;c.strokeRect(X(m.x),Y(m.y),S,S);
  // The build order number (1-based) sits in the cell centre, on a small gold disc, when the cell is large enough to read.
  if(S>=14){const fs=Math.max(10,Math.min(14,S*.45)),bx=X(m.x+.5),by=Y(m.y+.5);c.beginPath();c.arc(bx,by,fs*.7,0,Math.PI*2);c.fillStyle='#e9b85a';c.fill();c.font=`600 ${fs}px "Golos Text", system-ui, sans-serif`;c.fillStyle='#1a130c';c.textAlign='center';c.textBaseline='middle';c.fillText(String(i+1),bx,by);c.textBaseline='alphabetic';}});
 const a=this.marks.anchor;if(a){c.setLineDash([4,3]);c.strokeStyle='#E9B85A';c.lineWidth=2;c.strokeRect(X(a.x),Y(a.y),S,S);c.setLineDash([]);}}
 // Tower ghost (hover on a build row): the picked tower faded on its cell, a dashed cell edge and, when it has range, the dashed ring of that range in cells (the same unit as a built tower's range).
 if(this.ghost){const g=this.ghost,gx=X(g.cell.x),gy=Y(g.cell.y),center={x:X(g.cell.x+.5),y:Y(g.cell.y+.5)},look=towerLook(g.kind as TowerKind,new Set(this.extras.keys()));
  c.globalAlpha=.55;if(this.extras.has(look.sprite)||this.manifest?.atlas.sprites[look.sprite==='watchtower'?'frost':look.sprite])this.sprite(look.sprite,center.x,center.y,spriteSize('tower',S),0,look.tint);else{c.fillStyle='#e9b85a33';c.fillRect(gx,gy,S,S);}c.globalAlpha=1;
  if(g.rangeCells!==null&&g.rangeCells>0&&this.layers.range){c.setLineDash([6,4]);c.beginPath();c.arc(center.x,center.y,g.rangeCells*S,0,Math.PI*2);c.strokeStyle='#e9b85a';c.lineWidth=1.5;c.stroke();c.setLineDash([]);}
  c.setLineDash([4,3]);c.strokeStyle='#e9b85a';c.lineWidth=1.5;c.strokeRect(gx,gy,S,S);c.setLineDash([]);}
 if(sc){const label=formatCoordinate(sc);c.font='13px Consolas, Liberation Mono, monospace';const tw=c.measureText(label).width,tx=X(sc.x+1)+4,ty=Y(sc.y);c.fillStyle='#15110EDF';c.fillRect(tx-3,ty,tw+6,18);c.fillStyle='#E9B85A';c.textAlign='left';c.textBaseline='top';c.fillText(label,tx,ty);c.textBaseline='alphabetic';}
 // V-1: every health bar first, then every label, so no bar crosses a neighbour's name.
 // run25: structures (wall segments, the core, forts) show a bar only when damaged; heroes and enemies always.
 for(const o of objects){if(o.hp===null||o.ref===null)continue;if((o.ref.kind==='wall'||o.ref.kind==='core'||o.ref.kind==='fort')&&o.hp.hp>=o.hp.maxHp)continue;const size=o.rect?Math.max(o.rect.width,o.rect.height)*S*.9:spriteSize(o.footprint,S),px=X(o.center.x),py=Y(o.center.y),ratio=Math.max(0,Math.min(1,o.hp.hp/o.hp.maxHp));
 if(o.ref.kind==='player'){const w=Math.max(24,size);c.fillStyle='#15110E';c.fillRect(px-w/2,py-size/2-8,w,4);c.fillStyle='#B4DEA4';c.fillRect(px-w/2,py-size/2-8,w*ratio,4);}
 else{const wall=o.ref.kind==='wall',boss=o.kind!==null&&ENEMY_INFO[o.kind].klass==='boss',h=boss?6:3,w=wall?Math.max(10,S*.8):Math.max(18,size*.9),y0=wall?Y(o.center.y-.5)+2:py-size/2-5-(h-3);c.fillStyle='#15110E';c.fillRect(px-w/2,y0,w,h);c.fillStyle=ratio>.3?'#B4DEA4':'#FFACA0';c.fillRect(px-w/2,y0,w*ratio,h);
 // enemies: a cyan shield bar directly above the HP bar, then a dot per live buff (speed yellow, damage red, armour blue-grey) after the bar.
 if(o.shield){c.fillStyle='#15110E';c.fillRect(px-w/2,y0-4,w,2);c.fillStyle='#6FD0FF';c.fillRect(px-w/2,y0-4,w*Math.max(0,Math.min(1,o.shield.amount/o.shield.max)),2);}
 const buff=o.buff,dots=buff?[buff.speed>1?'#E8C547':'',buff.damage>1?'#E0533B':'',buff.armor>0?'#7FA3C7':''].filter(Boolean):[];
 dots.forEach((color,i)=>{c.beginPath();c.arc(px+w/2+4+i*6,y0+h/2,2.2,0,Math.PI*2);c.fillStyle=color;c.fill();});}}
 const obstacles:Box[]=[];
 for(const o of objects){if(o.wound===null)continue;const size=spriteSize(o.footprint,S),px=X(o.center.x),py=Y(o.center.y);
 const seconds=Math.ceil(Math.max(0,o.wound.remainingGameMs)/1000),clock=String(Math.floor(seconds/60)).padStart(2,'0')+':'+String(seconds%60).padStart(2,'0'),timer='Ранен · '+clock+(o.wound.rescueProgress===null?'':' · помощь '+Math.round(Math.max(0,Math.min(1,o.wound.rescueProgress))*100)+'%');c.font='13px Trebuchet MS, Segoe UI, sans-serif';
 // V-13: a medical cross on the left of the wound plate.
 const tw=c.measureText(timer).width,cross=14,boxW=tw+10+cross,boxH=23,minX=Math.min(gut,Math.max(0,this.width-boxW)),maxX=Math.max(minX,this.width-boxW),minY=Math.min(gut,Math.max(0,this.height-boxH)),maxY=Math.max(minY,this.height-boxH),x=Math.max(minX,Math.min(maxX,px-boxW/2)),y=Math.max(minY,Math.min(maxY,py-size/2-34));
 c.fillStyle='#15110E';c.fillRect(x,y,boxW,boxH);c.strokeStyle='#FFACA0';c.lineWidth=1;c.strokeRect(x,y,boxW,boxH);c.fillStyle='#FFACA0';c.fillRect(x+5,y+boxH/2-1.5,9,3);c.fillRect(x+8,y+boxH/2-4.5,3,9);c.fillStyle='#F2E6CC';c.textAlign='center';c.textBaseline='middle';c.fillText(timer,x+cross+boxW/2-cross/2,y+boxH/2);c.textBaseline='alphabetic';obstacles.push({x,y,w:boxW,h:boxH});
 if(o.wound.rescueProgress!==null){const r=size/2+6;c.beginPath();c.arc(px,py,r,-Math.PI/2,-Math.PI/2+Math.PI*2*Math.max(0,Math.min(1,o.wound.rescueProgress)));c.strokeStyle='#93D8E9';c.lineWidth=3;c.stroke();}}
 const visible=(px:number,py:number)=>px>=gut&&px<=this.width&&py>=gut&&py<=this.height;
 // Chat bubbles: a player's last private line, drawn above its character (the server drops it after its lifetime).
 const speeches=new Map(s.players.filter(p=>p.speech).map(p=>[p.id,p.speech!.text] as const));
 for(const o of objects){if(o.ref?.kind!=='player')continue;const text=speeches.get(o.ref.id);if(!text)continue;const size=spriteSize(o.footprint,S),px=X(o.center.x),py=Y(o.center.y);if(!visible(px,py))continue;drawSpeechBubble(c,text,px,py-size/2-12);}
 const selectedPlayer=sel?.kind==='player'?sel.id:null,names=shortLabels(objects.filter(o=>o.ref?.kind==='player'&&o.label!==null).map(o=>o.label!));
 const requests:(LabelRequest&{text:string;color:string})[]=[];c.font='13px Trebuchet MS';
 const request=(o:SceneObject,key:string,text:string,color:string)=>{const size=spriteSize(o.footprint,S),px=X(o.center.x),py=Y(o.center.y);if(!visible(px,py))return;const w=c.measureText(text).width+6,h=18,below=py+size/2+2,above=py-size/2-10-h;requests.push({key,x:px-w/2,w,h,candidates:[below,below+h+1,above,above-h-1],text,color});};
 const labelled=objects.filter(o=>o.ref?.kind==='player'&&o.label!==null).sort((a,b)=>(a.ref!.id===selectedPlayer?0:1)-(b.ref!.id===selectedPlayer?0:1));
 for(const o of labelled)request(o,'player:'+o.ref!.id,names.get(o.label!)??o.label!,'#F2E6CC');
 // bosses always carry their name above them, even at small zoom.
 for(const o of objects)if(o.ref?.kind==='enemy'&&o.kind!==null&&ENEMY_INFO[o.kind].klass==='boss')request(o,'enemy:'+o.ref.id,ENEMY_INFO[o.kind].name,'#F2E6CC');
 for(const o of objects){if(o.station!==null&&S>=16&&o.label!==null)request(o,'station:'+o.station+':'+o.cell?.x+':'+o.cell?.y,o.label,'#C4CBB7');
 else if(o.layer==='bag'&&o.label!==null){if(S>=16){const chars=[...o.label];request(o,'bag:'+o.ref?.id,chars.length>12?chars.slice(0,11).join('')+'…':o.label,'#C4CBB7');}
 // V-13: at small zoom the bag keeps its owner as an initial.
 else{const size=spriteSize(o.footprint,S),px=X(o.center.x),py=Y(o.center.y),r=Math.max(6,size*.16);if(visible(px,py)){badge(px+size*.38,py+size*.38,r);glyphText([...o.label][0]??'?',px+size*.38,py+size*.38,r);}}}}
 if(isTown(map)&&S>=14)for(const st of map.stations){const a=st.area??{x:st.cell.x,y:st.cell.y,width:1,height:1},text=STATION_LABEL[st.kind],cx=X(a.x+a.width/2);if(!visible(cx,Y(a.y+a.height/2)))continue;
  const w=c.measureText(text).width+6,h=18,below=Y(a.y+a.height)+2,above=Y(a.y)-h-2;requests.push({key:'station:'+st.kind+':'+st.cell.x+':'+st.cell.y,x:cx-w/2,w,h,candidates:[below,above,Y(a.y+a.height/2)-h/2],text,color:'#E9DFC4'});}
 const byKey=new Map(requests.map(r=>[r.key,r]));
 for(const p of placeLabels(requests,{x:gut,y:gut,w:this.width-gut,h:this.height-gut},obstacles)){const r=byKey.get(p.key)!;c.font='13px Trebuchet MS';c.fillStyle='#15110EDF';c.fillRect(p.x,p.y,p.w,p.h);c.fillStyle=r.color;c.textAlign='center';c.fillText(r.text,p.x+p.w/2,p.y+14);
 if(p.hidden){const more='+'+p.hidden,mw=c.measureText(more).width+6;c.fillStyle='#15110EDF';c.fillRect(p.x+p.w+1,p.y,mw,p.h);c.fillStyle='#E9B85A';c.fillText(more,p.x+p.w+1+mw/2,p.y+14);}}
 c.restore();if(this.layers.rulers){c.fillStyle='#1C1713';c.fillRect(0,0,this.width,gut);c.fillRect(0,0,gut,this.height);
 c.fillStyle='#F2E6CC';c.textAlign='center';c.font='14px Consolas, Liberation Mono, monospace';
 const selX=sc?X(sc.x+.5):NaN,selY=sc?Y(sc.y+.5):NaN;const colVisible=selX>=gut&&selX<this.width,rowVisible=selY>=gut&&selY<this.height;
 if(sc){c.fillStyle='#E9B85A';if(colVisible)c.fillRect(X(sc.x),4,S,22);if(rowVisible)c.fillRect(2,Y(sc.y),26,S);}
 c.fillStyle='#F2E6CC';
 // V-5: column labels are spaced by their measured width, so АА/АБ/АВ never run together.
 const column=(x:number)=>formatCoordinate({x,y:0}).slice(0,-1),measure=(text:string)=>{let w=this.rulerWidths.get(text);if(w===undefined){w=c.measureText(text).width;this.rulerWidths.set(text,w);}return w;};
 for(const x of rulerLabels(Array.from({length:map.width},(_,i)=>i),x=>X(x+.5),x=>measure(column(x)),4,sc&&colVisible?sc.x:null)){const px=X(x+.5);if(px>=gut&&px<this.width)c.fillText(column(x),px,20);}
 for(let y=0;y<map.height;y+=Math.max(1,Math.ceil(14/S))){const py=Y(y+.5);if(py>=gut&&py<this.height&&y!==sc?.y)c.fillText(String(y+1),14,py+4);}
 if(sc){c.fillStyle='#15110E';if(colVisible)c.fillText(column(sc.x),selX,20);if(rowVisible)c.fillText(String(sc.y+1),14,selY+4);}}if(!this.layers.rulers&&this.hover&&this.pointers.size===0){const hv=this.hover,cell={x:Math.floor((hv.x-this.x)/S),y:Math.floor((hv.y-this.y)/S)};if(cell.x>=0&&cell.y>=0&&cell.x<map.width&&cell.y<map.height){c.save();const label=formatCoordinate(cell);c.font='600 12px "Golos Text", system-ui, sans-serif';const w=c.measureText(label).width+14,bh=20;let bx=hv.x+14,by=hv.y+18;if(bx+w>this.width)bx=hv.x-14-w;if(by+bh>this.height)by=hv.y-18-bh;c.fillStyle='#15110EDF';c.beginPath();if(c.roundRect)c.roundRect(bx,by,w,bh,6);else c.rect(bx,by,w,bh);c.fill();c.fillStyle='#F5EBD8';c.textAlign='left';c.textBaseline='middle';c.fillText(label,bx+7,by+bh/2);c.restore();}}
 }
 /**
  * run25: the town is painted once per (map fingerprint, cell size bucket, art state) into an offscreen canvas and blitted every frame;
  * zoom re-renders only when it crosses a size bucket, and the cache is capped (~6 Mpx) for phones. Without an offscreen 2D context
  * (a test DOM) the same painter draws straight onto the screen.
  */
 private drawTown(map:MapView,X:(x:number)=>number,Y:(y:number)=>number,S:number){const c=this.ctx,dpr=Math.max(1,window.devicePixelRatio||1);
  const cap=Math.max(4,Math.floor(Math.sqrt(6e6/(map.width*map.height)))),px=Math.min(cap,TOWN_BUCKETS.find(b=>b>=S*dpr)??TOWN_BUCKETS[TOWN_BUCKETS.length-1]!),key=map.id+':'+map.fingerprint+':'+px+':'+this.art;
  if(this.offscreen&&this.townLayer?.key!==key){const canvas=document.createElement('canvas'),ctx=typeof canvas.getContext==='function'?canvas.getContext('2d'):null;
   if(!ctx)this.offscreen=false;else{canvas.width=map.width*px;canvas.height=map.height*px;paintTown(ctx,map,this.tiles(ctx),0,0,px);this.townLayer={key,canvas};}}
  if(!this.offscreen||!this.townLayer){paintTown(c,map,this.tiles(c),X(0),Y(0),S);return;}
  c.imageSmoothingEnabled=true;c.drawImage(this.townLayer.canvas,X(0),Y(0),map.width*S,map.height*S);}
 private tiles(target:CanvasRenderingContext2D):TileDrawer|null{const image=this.terrain,m=this.manifest;if(!image||!m)return null;return (key,x,y,dx,dy,dw,dh)=>{const {rect}=terrainCrop(m,TILE_TERRAIN[key],x,y);target.drawImage(image,rect.x,rect.y,rect.width,rect.height,dx,dy,dw,dh);return true;};}
 /**
  * Heroes and enemies turn smoothly towards their aim, else towards where they walk. Heroes are layered (character.ts):
  * the weapon is in the hands during a fight and slung on the back or the hip otherwise; enemies waddle as they walk.
  */
 private actor(o:SceneObject,px:number,py:number,size:number,p:ActorPose|undefined){
  const ref=o.ref!,s=this.snapshot!,gait=this.gaits.step(ref.kind+':'+ref.id,this.positions.get(ref.id)??o.center,this.effectWallMs,p?p.angle:null,this.reducedMotion),amp=this.reducedMotion?0:GaitTracker.amplitude(gait),x=px+(p?.dx??0),y=py+(p?.dy??0);
  const anim=ref.kind==='enemy'&&o.kind!==null?this.anims.get(o.kind):undefined;
  if(anim){const {clip,index}=pickFrame(anim,this.reducedMotion?null:p?.since??null,gait.phase,amp),fx=anim.frame,c=this.ctx;
   c.save();c.translate(x,y);c.rotate(gait.facing);c.drawImage(clip.image,index*fx,0,fx,fx,-size/2,-size/2,size,size);c.restore();return;}
  if(ref.kind==='enemy'){this.sprite(o.sprite,x,y,size,gait.facing+Math.sin(gait.phase)*.07*amp,o.tint);return;}
  const player=s.players.find(q=>q.id===ref.id),body=this.bodies.get(o.sprite as HeroBody);
  if(!player||!body){this.sprite(o.sprite,x,y,size,p?p.angle:gait.facing);return;}
  const alive=player.lifeState==='alive',busy=!!player.task&&player.task.kind!=='move',fight=s.run.phase==='td-assault'||s.run.phase==='hero-defense';
  const equipped=player.combat.weaponKind,fired=p?.weaponKind??equipped,swing=fired?WEAPON_ART[fired].swing:null;
  const weapon=alive&&p&&swing&&p.since<ATTACK_MS[swing]?fired:equipped;
  const {muzzle}=paintHero(this.ctx,body,{body:o.sprite as HeroBody,weapon,drawn:alive&&(!!p||fight&&!busy),attackMs:alive&&p&&weapon===fired?p.since:null,walkPhase:gait.phase,walkAmp:alive?amp:0,timeMs:this.effectWallMs},x,y,size,p?.fixedAngle??gait.facing);
  if(muzzle)this.muzzles.set(ref.id,muzzle);
 }
 private sprite(key:string,px:number,py:number,size:number,angle=0,tint:string|null=null){const c=this.ctx,extra=this.extras.get(key);
 // an extra image (watchtower.png) is drawn whole in the same square as an atlas sprite; without it the watchtower falls back to the atlas frost sprite.
 if(extra){if(angle){c.save();c.translate(px,py);c.rotate(angle);c.drawImage(extra,-size/2,-size/2,size,size);c.restore();}else c.drawImage(extra,px-size/2,py-size/2,size,size);return;}
 const name=key==='watchtower'?'frost':key,crop=this.manifest?.atlas.sprites[name];if(!crop||!this.atlas){c.fillStyle='#F2E6CC';c.beginPath();c.arc(px,py,size*.3,0,Math.PI*2);c.fill();return;}const r=crop.sourceRect,a=crop.anchor??{x:.5,y:.5},tinted=tint?this.tinted(name,r,tint,size):null,[image,sx,sy,sw,sh]:[CanvasImageSource,number,number,number,number]=tinted?[tinted,0,0,tinted.width,tinted.height]:[this.atlas,r.x,r.y,r.width,r.height];
 // DESIGN: characters and weapons may rotate about the ground-plane centre to face their aim; the art faces up.
 if(angle){c.save();c.translate(px,py);c.rotate(angle);c.drawImage(image,sx,sy,sw,sh,-size*a.x,-size*a.y,size,size);c.restore();}else c.drawImage(image,sx,sy,sw,sh,px-size*a.x,py-size*a.y,size,size);}
 /** A cached square copy of one atlas crop with a family tint laid over it (source-atop, alpha .38), so the transparent background stays transparent. */
 private tinted(name:string,rect:Rect,tint:string,size:number):HTMLCanvasElement|null{
  const deviceScale=window.devicePixelRatio||1,dpr=Number.isFinite(deviceScale)&&deviceScale>0?deviceScale:1,px=Math.max(1,Math.round(size*dpr)),key=name+'|'+tint+'|'+px,cached=this.tints.get(key);if(cached)return cached;
  if(!this.atlas)return null;const canvas=document.createElement('canvas');canvas.width=px;canvas.height=px;const t=canvas.getContext('2d');if(!t)return null;
  t.drawImage(this.atlas,rect.x,rect.y,rect.width,rect.height,0,0,px,px);t.globalCompositeOperation='source-atop';t.globalAlpha=.38;t.fillStyle=tint;t.fillRect(0,0,px,px);
  if(this.tints.size>=TINT_CACHE_LIMIT)this.tints.clear();this.tints.set(key,canvas);return canvas;}
 /** Enemy aura rings (ENEMY_ABILITIES with a radius): faint circles in cells, drawn under every actor. */
 private drawAuras(objects:SceneObject[],X:(x:number)=>number,Y:(y:number)=>number,S:number){const c=this.ctx;
  for(const o of objects){const rings=o.kind===null?undefined:AURA_RINGS.get(o.kind);if(!rings)continue;const px=X(o.center.x),py=Y(o.center.y);
   for(const ring of rings){c.beginPath();c.arc(px,py,ring.radius*S,0,Math.PI*2);c.globalAlpha=.06;c.fillStyle=ring.color;c.fill();c.globalAlpha=.35;c.strokeStyle=ring.color;c.lineWidth=1;c.stroke();}}
  c.globalAlpha=1;}
 /** V-6: aim (held a little after the shot) and a 1–2 px recoil for shooters, from active shot effects only. */
 private poses(active:readonly TransientEffect[],centers:Map<string,Position>):Map<string,ActorPose>{
 const out=new Map<string,ActorPose>(),wall=this.effectWallMs;if(this.reducedMotion){this.aims.clear();return out;}
 for(const e of active)if(e.kind==='shot'&&e.sourceId&&e.targetId&&e.style!=='spikes'&&e.style!=='trap'){
  const old=this.aims.get(e.sourceId);if(old&&old.wallMs>e.wallMs)continue;
  let fixedAngle:number|undefined;
  if(e.weaponKind&&MELEE_SPLASH_TARGETS[e.weaponKind]&&e.target){
   const dx=e.target.x-e.position.x,dy=e.target.y-e.position.y;
   fixedAngle=dx===0&&dy===0?0:Math.atan2(dy,dx)+Math.PI/2;
  }
  this.aims.set(e.sourceId,{targetId:e.targetId,fallback:e.target,wallMs:e.wallMs,until:e.wallMs+e.durationMs+AIM_HOLD_MS,melee:e.style==='melee',...(e.weaponKind?{weaponKind:e.weaponKind}:{}),...(fixedAngle!==undefined?{fixedAngle}:{}),...(e.beamEnd?{beamEnd:e.beamEnd}:{})});
 }
 for(const [id,aim] of this.aims){if(wall>aim.until||wall<aim.wallMs){if(wall>aim.until)this.aims.delete(id);continue;}
 const fired:Pick<ActorPose,'weaponKind'>=aim.weaponKind?{weaponKind:aim.weaponKind}:{};
 if(aim.fixedAngle!==undefined){out.set(id,{dx:0,dy:0,angle:aim.fixedAngle,fixedAngle:aim.fixedAngle,since:wall-aim.wallMs,...fired});continue;}
 const from=centers.get(id),to=aim.beamEnd??centers.get(aim.targetId)??aim.fallback;if(!from||!to)continue;const dx=to.x-from.x,dy=to.y-from.y,len=Math.hypot(dx,dy);if(len<1e-6)continue;
 const t=(wall-aim.wallMs)/Math.max(1,AIM_HOLD_MS),kick=!aim.melee&&t<RECOIL_SHARE?RECOIL_PX*(1-t/RECOIL_SHARE):0;out.set(id,{dx:-dx/len*kick,dy:-dy/len*kick,angle:Math.atan2(dy,dx)+Math.PI/2,since:wall-aim.wallMs,...fired});}
 if(this.aims.size>256)this.aims.clear();
 return out;}
 private drawEffects(X:(x:number)=>number,Y:(y:number)=>number,S:number,active:readonly TransientEffect[],centers:Map<string,Position>){const c=this.ctx;for(const effect of active){const age=Math.max(0,effect.gameMs===undefined?this.effectWallMs-effect.wallMs:this.effectGameMs-effect.gameMs),t=Math.min(1,age/effect.durationMs),x=X(effect.position.x),y=Y(effect.position.y);c.save();c.globalAlpha=(1-t)*(effect.mutedFlash ? .45 : 1);
  if(effect.wave)this.drawMedicWave(effect,t,X,Y,S,centers);
  else if(effect.blast)this.drawEcho(effect,X,Y,S);
  else if(effect.kind==='shot')this.drawShot(effect,t,X,Y,S,centers);
  else if(effect.kind==='hit'||effect.kind==='kill'){const radius=S*(.16+t*.34);c.beginPath();c.arc(x,y,radius,0,Math.PI*2);c.strokeStyle=effect.kind==='kill'?'#F28C58':'#FFACA0';c.lineWidth=effect.kind==='kill'?2:3;c.stroke();if(effect.kind==='kill'){for(let i=0;i<4;i++){const a=i*Math.PI/2+t*.3;c.beginPath();c.moveTo(x+Math.cos(a)*radius,y+Math.sin(a)*radius);c.lineTo(x+Math.cos(a)*(radius+S*.16),y+Math.sin(a)*(radius+S*.16));c.stroke();}}}
  else{const radius=S*(.2+t*.45);c.beginPath();c.arc(x,y,radius,-Math.PI/2,-Math.PI/2+Math.PI*1.8);c.strokeStyle=effect.kind==='heal'||effect.kind==='revive'?'#93D8E9':'#E9B85A';c.lineWidth=2;c.stroke();}
  c.restore();}}
 /** Bleed (level-3 spikes): three dark-red drops hanging from the lower edge of the enemy, the middle one larger; no ring, so it never reads as slow or burn. */
 private drawBleed(px:number,py:number,size:number){const c=this.ctx,r=Math.max(2.6,size*.1),edge=py+size/2;
  const drop=(x:number,y:number,radius:number)=>{const tip=radius*1.9,theta=Math.acos(1/1.9);c.beginPath();c.moveTo(x,y-tip);c.arc(x,y,radius,-Math.PI/2+theta,Math.PI*1.5-theta);c.closePath();c.fillStyle=BLEED_COLOR;c.fill();c.strokeStyle='#2A0E0C';c.lineWidth=1;c.stroke();};
  drop(px,edge+r*1.3,r);drop(px-size*.24,edge+r*.4,r*.75);drop(px+size*.24,edge+r*.4,r*.75);}
 /**
  * Mortar echo (level 3): while it waits, a faint orange disc with a dashed edge at the real blast radius and a ring that grows to meet that
  * edge at the moment of impact; then a burst over the whole radius (flash, two shock rings, debris), bigger and longer than a shell's.
  */
 private drawEcho(effect:TransientEffect,X:(x:number)=>number,Y:(y:number)=>number,S:number){
  const c=this.ctx,blast=effect.blast!,now=this.effectGameMs,cx=X(blast.at.x),cy=Y(blast.at.y),R=blast.radiusCells*S,seed=effectSeed(effect.id);
  const ring=(radius:number,color:string,width:number,alpha:number)=>{c.globalAlpha=alpha;c.beginPath();c.arc(cx,cy,Math.max(.5,radius),0,Math.PI*2);c.strokeStyle=color;c.lineWidth=width;c.stroke();};
  const disc=(radius:number,color:string,alpha:number)=>{c.globalAlpha=alpha;c.beginPath();c.arc(cx,cy,Math.max(.5,radius),0,Math.PI*2);c.fillStyle=color;c.fill();};
  if(now<blast.impactGameMs){
   const wait=blast.impactGameMs-effect.gameMs!,k=wait>0?Math.max(0,Math.min(1,(now-effect.gameMs!)/wait)):1;
   disc(R,'#F28C58',.05+.07*k);
   c.setLineDash([6,5]);ring(R,'#F28C58',1.5,.4+.35*k);c.setLineDash([]);
   ring(R*k,'#FFD08A',1.5,.25+.45*k);
   const arm=Math.max(3,S*.18);c.globalAlpha=.55+.35*k;c.beginPath();c.moveTo(cx-arm,cy);c.lineTo(cx+arm,cy);c.moveTo(cx,cy-arm);c.lineTo(cx,cy+arm);c.strokeStyle='#FFD08A';c.lineWidth=1.5;c.stroke();
   return;
  }
  const b=Math.max(0,Math.min(1,(now-blast.impactGameMs)/ECHO_BURST_GAME_MS)),fade=1-b;
  disc(R*(.35+.65*Math.sqrt(b)),'#FFD08A',.32*fade);
  ring(R*(.3+.75*b),'#F28C58',Math.max(2,S*.12)*(1-b*.5),fade);
  ring(R*(.15+.55*b),'#FFD08A',2,.8*fade);
  disc(S*.45*fade,'#FFF6DE',fade);
  c.globalAlpha=fade;c.fillStyle='#C9B27A';
  for(let i=0;i<8;i++){const a=seed+i*Math.PI/4,d=R*(.2+.8*b);c.beginPath();c.arc(cx+Math.cos(a)*d,cy+Math.sin(a)*d,Math.max(1.5,S*.06),0,Math.PI*2);c.fill();}
 }
 /** Medic wave: a soft green glow ring rolls from the medic over the whole map; each living hero sparkles as the front passes it. */
 private drawMedicWave(effect:TransientEffect,t:number,X:(x:number)=>number,Y:(y:number)=>number,S:number,centers:Map<string,Position>){
  const c=this.ctx,map=this.snapshot?.map,o=effect.position,sx=X(o.x),sy=Y(o.y);
  const reach=map?Math.max(Math.hypot(o.x,o.y),Math.hypot(map.width-o.x,o.y),Math.hypot(o.x,map.height-o.y),Math.hypot(map.width-o.x,map.height-o.y)):12;
  const front=reach*(1-(1-t)**3)*S,band=Math.max(S*1.2,front*.18),fade=t<.85?1:(1-t)/.15;
  c.globalCompositeOperation='lighter';
  if(typeof c.createRadialGradient==='function'){
   const outer=front+band*.35,g=c.createRadialGradient(sx,sy,Math.max(0,front-band*2.5),sx,sy,Math.max(.01,outer));
   g.addColorStop(0,'rgba(60,220,130,0)');g.addColorStop(.7,'rgba(80,235,150,'+(.32*fade)+')');g.addColorStop(.92,'rgba(170,255,200,'+(.55*fade)+')');g.addColorStop(1,'rgba(80,235,150,0)');
   c.globalAlpha=1;c.fillStyle=g;c.beginPath();c.arc(sx,sy,outer,0,Math.PI*2);c.fill();
  }
  c.globalAlpha=.9*fade;c.strokeStyle='#C8FFD8';c.lineWidth=Math.max(2,S*.08);c.shadowColor='#4CF08F';c.shadowBlur=Math.max(6,S*.5);c.beginPath();c.arc(sx,sy,front,0,Math.PI*2);c.stroke();c.shadowBlur=0;
  if(t<.35){const k=t/.35;c.globalAlpha=(1-k)*.9;c.fillStyle='#9CFFC0';c.beginPath();c.arc(sx,sy,S*(.3+k*.9),0,Math.PI*2);c.fill();}
  for(const p of this.snapshot?.players??[]){
   const at=centers.get(p.id)??this.positions.get(p.id);if(!at||p.lifeState!=='alive'||!p.deployed)continue;
   const since=(front-Math.hypot(at.x-o.x,at.y-o.y)*S)/Math.max(1,S*3);if(since<0||since>1)continue;
   const px=X(at.x),py=Y(at.y),arm=Math.max(1.5,S*.07);c.globalAlpha=(1-since)*fade;c.strokeStyle='#7DFFAE';c.lineWidth=2;c.beginPath();c.arc(px,py,S*(.3+since*.35),0,Math.PI*2);c.stroke();
   c.fillStyle='#E6FFF0';for(let i=0;i<4;i++){const a=i*Math.PI/2+since*1.2,r=S*(.25+since*.4),qx=px+Math.cos(a)*r,qy=py+Math.sin(a)*r-since*S*.3;c.fillRect(qx-arm/2,qy-arm*1.5,arm,arm*3);c.fillRect(qx-arm*1.5,qy-arm/2,arm*3,arm);}
  }
 }
 /**
  * V-6/R-1/R-2: each weapon and tower draws differently. Pistol — a short travelling tracer; shotgun — a fan of three pellets;
  * rifle — a long thin bright line; railgun — a fixed beam to the map edge; machine gun and sentry turret — a burst of short tracers; frost — a dashed beam and snowflakes;
  * fire — a beam and rising embers; spikes and trap — effects at the spikes' cell and the trap's target. The line ends at the drawn
  * (interpolated) target. All shapes are a handful of Canvas2D primitives.
  */
 private drawShot(effect:TransientEffect,t:number,X:(x:number)=>number,Y:(y:number)=>number,S:number,centers:Map<string,Position>){
 const c=this.ctx,style=effect.style??'plain',at=(id:string|null,fallback:Position|null)=>(id!==null?centers.get(id)??this.positions.get(id):undefined)??fallback;
 const from=effect.gameMs===undefined?at(effect.sourceId,effect.source??effect.position)!:effect.position,muzzle=effect.sourceId!==null&&GUN_STYLES.has(style)?this.muzzles.get(effect.sourceId):undefined,sx=muzzle?.x??X(from.x),sy=muzzle?.y??Y(from.y),to=effect.beamEnd??at(effect.targetId,effect.target),seed=effectSeed(effect.id);
 const line=(x0:number,y0:number,x1:number,y1:number,color:string,width:number)=>{c.beginPath();c.moveTo(x0,y0);c.lineTo(x1,y1);c.strokeStyle=color;c.lineWidth=width;c.stroke();};
 const tracer=(x1:number,y1:number,progress:number,length:number,color:string,width:number)=>{if(progress<0||progress>1)return;const dx=x1-sx,dy=y1-sy,len=Math.hypot(dx,dy)||1,hx=sx+dx*progress,hy=sy+dy*progress,l=Math.min(length,len*progress);line(hx-dx/len*l,hy-dy/len*l,hx,hy,color,width);};
 const dot=(px:number,py:number,r:number,color:string)=>{c.beginPath();c.arc(px,py,r,0,Math.PI*2);c.fillStyle=color;c.fill();};
 if(style==='spikes'||style==='trap'){const p=style==='spikes'?from:to??from,px=X(p.x),py=Y(p.y);
  if(style==='spikes'){const grow=Math.sin(Math.PI*Math.min(1,t*1.3)),r0=S*.08,hw=Math.max(1.5,S*.05);c.fillStyle='#E4DDCB';for(let i=0;i<6;i++){const a=seed+i*Math.PI/3,ux=Math.cos(a),uy=Math.sin(a),tip=r0+Math.max(3,S*.32)*grow;c.beginPath();c.moveTo(px+ux*r0-uy*hw,py+uy*r0+ux*hw);c.lineTo(px+ux*tip,py+uy*tip);c.lineTo(px+ux*r0+uy*hw,py+uy*r0-ux*hw);c.closePath();c.fill();}c.beginPath();c.arc(px,py,S*.38,0,Math.PI*2);c.strokeStyle='#C4CBB7';c.lineWidth=1.5;c.stroke();}
  else{const R=Math.max(4,S*.3),gap=R*.8*(1-Math.min(1,t*2.2));c.strokeStyle='#E9B85A';c.lineWidth=2;c.beginPath();c.arc(px,py-gap,R,Math.PI,Math.PI*2);c.stroke();c.beginPath();c.arc(px,py+gap,R,0,Math.PI);c.stroke();if(t>.45){c.beginPath();c.arc(px,py,R*(1+(t-.45)*1.2),0,Math.PI*2);c.strokeStyle='#F2E6CC';c.lineWidth=1.5;c.stroke();}}
  return;}
 if(!to){const r=Math.max(3,S*.08);c.beginPath();c.moveTo(sx-r,sy);c.lineTo(sx+r,sy);c.moveTo(sx,sy-r);c.lineTo(sx,sy+r);c.strokeStyle='#F2E6CC';c.lineWidth=2;c.stroke();return;}
 const tx=X(to.x),ty=Y(to.y),dx=tx-sx,dy=ty-sy,len=Math.hypot(dx,dy)||1,ux=dx/len,uy=dy/len,flash=(r:number,color:string)=>{const reach=muzzle?0:S*.35;if(!effect.mutedFlash&&t<.3)dot(sx+ux*reach,sy+uy*reach,r*(1-t/.3),color);};
 const brightness=effect.mutedFlash ? .45 : 1;
 switch(style){
  case 'melee':{
   if(effect.weaponKind&&MELEE_SPLASH_TARGETS[effect.weaponKind])break;
   const angle=Math.atan2(dy,dx)+(t-.5)*.95;
   c.beginPath();c.arc(sx,sy,Math.max(len,S*.28),angle-.5,angle+.5);
   c.strokeStyle='#F2E6CC';c.lineWidth=Math.max(2,S*.09);c.stroke();
   dot(tx,ty,Math.max(1.5,S*.075)*(1-t*.6),'#FFD08A');break;
  }
  case 'pistol':{tracer(tx,ty,effect.gameMs===undefined?t*1.6:t,Math.max(6,S*.45),'#F2E6CC',2);flash(Math.max(2,S*.08),'#FFE7A8');break;}
  case 'shotgun':{const aims=[{x:tx,y:ty},...effect.pellets.map(p=>at(p.id,p.position)).filter((p):p is Position=>!!p).map(p=>({x:X(p.x),y:Y(p.y)}))];
   // A single hit target still draws a fan: the side pellets fly 15° to either side, a little shorter.
   for(const side of [-1,1]){if(aims.length>=3)break;const a=Math.atan2(dy,dx)+side*SHOTGUN_SPREAD;aims.push({x:sx+Math.cos(a)*len*.85,y:sy+Math.sin(a)*len*.85});}
   for(const p of aims.slice(0,3))tracer(p.x,p.y,effect.gameMs===undefined?t*1.8:t,Math.max(4,S*.3),'#F2D49B',1.5);flash(Math.max(3,S*.12),'#FFE7A8');break;}
  case 'railgun':this.drawRailgun(sx,sy,tx,ty,t,S,seed,brightness);break;
  case 'rifle':{line(sx,sy,tx,ty,'#FFF6DE',1);c.globalAlpha*=.45;line(sx,sy,sx+dx*Math.min(1,t*3),sy+dy*Math.min(1,t*3),'#FFFFFF',3);c.globalAlpha/=.45;dot(tx,ty,Math.max(1.5,S*.05),'#FFF6DE');break;}
  case 'machinegun':case 'sentry':{for(let k=0;k<3;k++)tracer(tx,ty,t*(effect.gameMs===undefined?2.2:1.7)-k*.35,Math.max(4,S*.25),'#F2C46B',1.5);flash(Math.max(2,S*.07),'#FFE7A8');break;}
  case 'ballista':{const k=Math.min(1,t*4);line(sx,sy,sx+dx*k,sy+dy*k,'#E8D8B0',Math.max(2,S*.09));c.globalAlpha=(1-t)*brightness;dot(tx,ty,Math.max(2,S*.1)*(1-t*.5),'#FFE7A8');break;}
  case 'mortar':{const k=Math.min(1,t/.8);if(t<.8)dot(sx+dx*k,sy+dy*k-Math.sin(Math.PI*k)*Math.max(8,len*.35),Math.max(2,S*.1),'#C9B27A');else{const b=(t-.8)/.2;c.globalAlpha=(1-b)*brightness;c.beginPath();c.arc(tx,ty,S*(.2+.9*b),0,Math.PI*2);c.strokeStyle='#F28C58';c.lineWidth=2;c.stroke();dot(tx,ty,S*.25*(1-b),'#FFD08A');}break;}
  case 'arc':{
   // The bolt strikes the primary, then jumps on to each chained enemy in hop order (effect.pellets); each hop flashes a little later.
   const hops=[{x:sx,y:sy},{x:tx,y:ty},...effect.pellets.map(p=>at(p.id,p.position)).filter((p):p is Position=>!!p).map(p=>({x:X(p.x),y:Y(p.y)}))];
   for(let h=0;h+1<hops.length;h++){const k=t-h*ARC_HOP_DELAY,alpha=Math.max(0,1-k*1.6)*brightness;if(k<0||alpha<=0)continue;
    const a=hops[h]!,b=hops[h+1]!;this.drawBolt(a.x,a.y,b.x,b.y,S,seed+h*1.7,alpha,h?1.6:2);c.globalAlpha=alpha;dot(b.x,b.y,Math.max(2,S*(h?.07:.08)),'#EBDDFF');}
   break;}
  case 'frost':{const beam=Math.max(0,1-t*1.6);if(beam>0){c.globalAlpha=beam*brightness;c.setLineDash([3,2]);line(sx,sy,tx,ty,'#93D8E9',3);c.setLineDash([]);dot(tx,ty,Math.max(2,S*.07),'#93D8E9');}
   c.globalAlpha=(1-t)*brightness;c.strokeStyle='#E4F7FF';c.lineWidth=1;const r=Math.max(2,S*.07);c.beginPath();for(let i=0;i<4;i++){const a=seed+i*Math.PI/2,d=S*(.12+.38*t),fx=tx+Math.cos(a)*d,fy=ty+Math.sin(a)*d+S*.1*t;for(let k=0;k<3;k++){const b=a+k*Math.PI/3;c.moveTo(fx-Math.cos(b)*r,fy-Math.sin(b)*r);c.lineTo(fx+Math.cos(b)*r,fy+Math.sin(b)*r);}}c.stroke();break;}
  case 'fire':{const beam=Math.max(0,1-t*1.6);if(beam>0){c.globalAlpha=beam*brightness;line(sx,sy,tx,ty,'#F28C58',2);dot(tx,ty,Math.max(2,S*.07),'#F28C58');}
   c.globalAlpha=(1-t)*brightness;for(let i=0;i<5;i++){const a=seed-Math.PI/2+(i-2)*.55,d=S*(.08+.4*t),r=Math.max(1.2,S*.05)*(1-t*.5);dot(tx+Math.cos(a)*d,ty+Math.sin(a)*d-S*.25*t,r,i%2?'#FFD08A':'#F28C58');}break;}
  default:{line(sx,sy,tx,ty,'#F2E6CC',2);dot(tx,ty,Math.max(2,S*.07),'#F2E6CC');}
 }}
 /** One jagged lightning segment: a faint violet glow under a bright core, kinked at fixed (seeded) offsets so it does not flicker. */
 private drawBolt(x0:number,y0:number,x1:number,y1:number,S:number,seed:number,alpha:number,width:number):void {
  const c=this.ctx,dx=x1-x0,dy=y1-y0,len=Math.hypot(dx,dy)||1,ux=dx/len,uy=dy/len,n=Math.max(3,Math.round(len/(S*.45)));
  const pts:[number,number][]=[[x0,y0]];
  for(let i=1;i<n;i++){const k=i/n,j=(((Math.floor(seed*7)+i*13)%10)-5)/5*S*.12;pts.push([x0+dx*k-uy*j,y0+dy*k+ux*j]);}
  pts.push([x1,y1]);
  for(const [color,w,a] of [['#8A5BD0',width*3,.35],['#C9A8FF',width,1]] as const){c.globalAlpha=alpha*a;c.beginPath();c.moveTo(pts[0]![0],pts[0]![1]);for(const [px,py] of pts.slice(1))c.lineTo(px,py);c.strokeStyle=color;c.lineWidth=w;c.stroke();}
 }
 private drawRailgun(sx:number,sy:number,tx:number,ty:number,t:number,scale:number,seed:number,brightness:number):void {
  const c=this.ctx,dx=tx-sx,dy=ty-sy,length=Math.hypot(dx,dy);
  if(length===0)return;
  const ux=dx/length,uy=dy/length,angle=Math.atan2(dy,dx);
  const travel=1-(1-Math.min(1,t/.68))**2;
  const headX=sx+dx*travel,headY=sy+dy*travel;
  const glow=brightness*Math.min(1,(1-t)/.32);
  c.lineCap='butt';
  for(const [color,width,alpha] of [
   ['#6856FF',Math.max(12,scale*.82),.26],
   ['#408EFF',Math.max(8,scale*.48),.55],
   ['#71EDFF',Math.max(4,scale*.24),.93],
   ['#F0FDFF',Math.max(2,scale*.095),1],
  ] as const){
   c.globalAlpha=glow*alpha;
   c.strokeStyle=color;c.lineWidth=width;
   c.beginPath();c.moveTo(sx,sy);c.lineTo(headX,headY);c.stroke();
  }
  for(const delay of [0,.14]){
   const age=(t-delay)/.63;
   if(age<0||age>=1)continue;
   const radius=scale*(.18+age*.78),offset=scale*age*.68;
   c.globalAlpha=glow*(1-age)*.85;
   c.strokeStyle=delay?'#A990FF':'#95F4FF';c.lineWidth=Math.max(1,scale*.055);
   c.beginPath();c.ellipse(sx+ux*offset,sy+uy*offset,radius*.38,radius,angle,0,Math.PI*2);c.stroke();
  }
  if(travel<1){
   const radius=Math.max(3,scale*.19);
   c.globalAlpha=glow*.75;c.fillStyle='#93F4FF';
   c.beginPath();c.arc(headX,headY,radius,0,Math.PI*2);c.fill();
  }
  c.fillStyle='#C0F4FF';
  for(let i=0;i<8;i++){
   const along=length*travel*(i+1)/9;
   const side=(i%2?1:-1)*scale*(.14+t*.5)*(.8+.2*Math.sin(seed+i));
   c.globalAlpha=glow*(.45+(i%3)*.13);
   c.beginPath();c.arc(sx+ux*along-uy*side,sy+uy*along+ux*side,Math.max(1.1,scale*.04),0,Math.PI*2);c.fill();
  }
 }
}
type ActorPose={dx:number;dy:number;angle:number;since:number;weaponKind?:WeaponKind;fixedAngle?:number};
const ROTATING_SPRITES=new Set(['hero','medic','machine','tower-ballista']);
/** Resting orientation: the machine-gun texture is drawn facing up, so at rest it is turned 90° clockwise to face right. */
const REST_ANGLE:Record<string,number>={machine:Math.PI/2};
const TOWN_BUCKETS=[6,8,10,12,14,16,20,24,28,32,40,48,56,64,80,96],TILE_TERRAIN={grass:'grass',earth:'dirt',path:'road',water:'water'} as const;
const GUN_STYLES=new Set<string>(['pistol','shotgun','rifle','railgun','machinegun']);
const TINT_CACHE_LIMIT=200;
const AURA_COLOR:Partial<Record<string,string>>={'aura-heal':'#5ccf6a','aura-haste':'#e8c547','aura-armor':'#7fa3c7','aura-rage':'#e0533b','tower-corrode':'#d98a3c','tower-jam':'#b07be0','tower-lull':'#8b8be8'};
const SUPPRESSION_COLOR:Record<SuppressionGlyph,string>={jam:'#8E4FD0',weak:'#E0823A',slow:'#4F8FD6'};
/** Ring radius (cells) and colour per monster kind: one ring for each ability that reaches cells. */
const AURA_RINGS=new Map<EnemyKind,{radius:number;color:string}[]>();
for(const kind of ENEMY_KINDS){const rings=(ENEMY_ABILITIES[kind]??[]).flatMap(a=>{const color=AURA_COLOR[a.kind];return color&&'radius' in a?[{radius:a.radius,color}]:[];});if(rings.length)AURA_RINGS.set(kind,rings);}
const BLEED_COLOR='#C2362B',AIM_HOLD_MS=700,RECOIL_PX=1.6,RECOIL_SHARE=.12,SHOTGUN_SPREAD=15*Math.PI/180,STACK_RADIUS=.22;
/** Share of the tesla shot's animation between one chain hop and the next. */
const ARC_HOP_DELAY=.18;
const effectSeed=(id:string)=>{let h=0;for(let i=0;i<id.length;i++)h=(h*31+id.charCodeAt(i))|0;return (Math.abs(h)%628)/100;};

const SPEECH_LINE_PX=17,SPEECH_MAX_LINES=3,SPEECH_MAX_WIDTH=240,SPEECH_TAIL=10;
/** Splits text into at most maxLines lines no wider than maxWidth; an over-long word is broken, the rest ends with an ellipsis. */
function wrapSpeech(c:CanvasRenderingContext2D,text:string,maxWidth:number,maxLines:number):string[]{
 const lines:string[]=[];let cur='';
 for(const word of text.split(' ')){
  const joined=cur?cur+' '+word:word;
  if(c.measureText(joined).width<=maxWidth){cur=joined;continue;}
  if(cur)lines.push(cur);
  cur=word;
  while(c.measureText(cur).width>maxWidth&&[...cur].length>1){const chars=[...cur];let k=chars.length-1;while(k>1&&c.measureText(chars.slice(0,k).join('')).width>maxWidth)k--;lines.push(chars.slice(0,k).join(''));cur=chars.slice(k).join('');}
 }
 if(cur)lines.push(cur);
 if(lines.length>maxLines){const kept=lines.slice(0,maxLines);kept[maxLines-1]=kept[maxLines-1]!.replace(/\s+$/,'')+'…';return kept;}
 return lines;
}
/** A comic bubble: cream fill, thick dark outline, a tail pointing down at (x, bottom). Drawn over the sprite, not clipped to a cell. */
function drawSpeechBubble(c:CanvasRenderingContext2D,text:string,x:number,bottom:number):void{
 c.save();
 c.font='600 13px "Golos Text", Trebuchet MS, Segoe UI, sans-serif';
 const lines=wrapSpeech(c,text,SPEECH_MAX_WIDTH-16,SPEECH_MAX_LINES);
 const pad=8,innerW=Math.max(...lines.map(l=>c.measureText(l).width)),w=Math.ceil(innerW)+pad*2,h=lines.length*SPEECH_LINE_PX+pad*2-2;
 const left=x-w/2,right=left+w,top=bottom-SPEECH_TAIL-h,bottomEdge=top+h,r=9;
 // one outline: rounded box, with a triangular tail at the bottom centre (x, bottom)
 c.beginPath();c.moveTo(left+r,top);c.lineTo(right-r,top);c.quadraticCurveTo(right,top,right,top+r);
 c.lineTo(right,bottomEdge-r);c.quadraticCurveTo(right,bottomEdge,right-r,bottomEdge);
 c.lineTo(x+6,bottomEdge);c.lineTo(x,bottom);c.lineTo(x-6,bottomEdge);
 c.lineTo(left+r,bottomEdge);c.quadraticCurveTo(left,bottomEdge,left,bottomEdge-r);
 c.lineTo(left,top+r);c.quadraticCurveTo(left,top,left+r,top);c.closePath();
 c.fillStyle='#FFF8E7';c.fill();c.strokeStyle='#15110E';c.lineWidth=2.5;c.lineJoin='round';c.stroke();
 c.fillStyle='#15110E';c.textAlign='left';c.textBaseline='top';
 lines.forEach((line,i)=>c.fillText(line,left+pad,top+pad+i*SPEECH_LINE_PX-1));
 c.restore();
}
