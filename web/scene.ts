import type {Cell,EnemyBuff,EnemyKind,PlayerView,Position,PublicSnapshot,TowerKind} from '../src/shared/contracts.js';
import {ENEMY_INFO,ENEMY_KINDS,ORIGINAL_ENEMY_SPRITE,enemyAtlasSprite,type EnemyFamily} from '../src/shared/enemies.js';
import {coreRect,isTown} from './town.js';
import {FORT_SPRITE,TOWER_SPRITE,TERRAIN_KEYS,TERRAIN_TILE_CELLS,towerArtKey} from './art.js';
import type {Manifest,Rect} from './art.js';
export {FORT_SPRITE,SPRITE_KEYS,TOWER_SPRITE,TERRAIN_KEYS,TERRAIN_TILE_CELLS,validateManifest} from './art.js';
export type {Crop,Manifest,Rect} from './art.js';
export type ObjectKind='player'|'enemy'|'tower'|'fort'|'bag'|'wall'|'core';
export type ObjectRef={kind:ObjectKind;id:string};
export type Hit=ObjectRef|{kind:'cell';cell:Cell};
export type Selection=Hit|null;
/** Monster ability marks on a tower: jammed (purple), damage down (orange), fire rate down (blue). */
export type SuppressionGlyph='jam'|'weak'|'slow';
export type Glyph='snare'|'cargo';
export type FootprintClass='hero'|'medic'|'tower'|'fort'|'wall'|'core'|'station'|'bag'|EnemyKind;
/** A hero who climbed into a watchtower is drawn at this fraction of his normal size, peeking out of the hatch. */
export const SEATED_SCALE=.55;
/** Every monster's footprint is its ENEMY_INFO size; the four original kinds keep their hand-tuned numbers. */
const ENEMY_FOOTPRINT=Object.fromEntries(ENEMY_KINDS.map(k=>[k,{cells:ENEMY_INFO[k].size,minPx:Math.max(10,Math.round(ENEMY_INFO[k].size*20))}])) as Record<EnemyKind,{cells:number;minPx:number}>;
export const FOOTPRINT:Record<FootprintClass,{cells:number;minPx:number}>={...ENEMY_FOOTPRINT,hero:{cells:.8,minPx:18},medic:{cells:.8,minPx:18},runner:{cells:.7,minPx:16},fighter:{cells:.7,minPx:16},brute:{cells:1,minPx:20},'frost-resistant':{cells:.85,minPx:18},tower:{cells:1,minPx:20},fort:{cells:1,minPx:20},wall:{cells:1,minPx:20},core:{cells:1,minPx:20},station:{cells:1,minPx:22},bag:{cells:.7,minPx:16}};
type Terrain=PublicSnapshot['map']['terrain'][number];
type StationKind=PublicSnapshot['map']['stations'][number]['kind'];
export const TERRAIN_ALIAS:Record<Terrain,typeof TERRAIN_KEYS[number]>={grass:'grass',dirt:'earth',stone:'earth',blocked:'earth',road:'path',water:'water'};
/** The four original monsters keep their atlas sprite and get no tint. */
const FAMILY_TINT:Record<EnemyFamily,string|null>={beast:null,hive:'#8a8f3a',swamp:'#4f9a52',horde:'#b0553a',undead:'#7fd0c8',stone:'#8c8c92',ember:'#d9692a'};
/** Atlas sprite key per monster (fallback); an artist image at extraSprites enemy-<kind> replaces it. */
export const ENEMY_SPRITE=Object.fromEntries(ENEMY_KINDS.map(k=>[k,enemyAtlasSprite(k)])) as Record<EnemyKind,string>;
/** Family tint for a fallback sprite (null for the original kinds and for beasts). */
export const ENEMY_TINT=Object.fromEntries(ENEMY_KINDS.map(k=>[k,ORIGINAL_ENEMY_SPRITE[k]?null:FAMILY_TINT[ENEMY_INFO[k].family]])) as Record<EnemyKind,string|null>;
/** The sprite key and tint an enemy is drawn with: its own image when the manifest provides enemy-<kind> (no tint), else the tinted fallback. */
export function enemyLook(kind:EnemyKind,extraKeys:ReadonlySet<string>=new Set<string>()):{sprite:string;tint:string|null}{const own='enemy-'+kind;return extraKeys.has(own)?{sprite:own,tint:null}:{sprite:ENEMY_SPRITE[kind],tint:ENEMY_TINT[kind]};}
/** Fallback tints keep towers distinguishable when their individual images do not load. */
const TOWER_TINT:Partial<Record<TowerKind,string>>={ballista:'#8a5a2b',mortar:'#6b6f78',arc:'#8a5bd0',beacon:'#e0b84a'};
export function towerLook(kind:TowerKind,extraKeys:ReadonlySet<string>=new Set<string>()):{sprite:string;tint:string|null}{const own=towerArtKey(kind);return extraKeys.has(own)?{sprite:own,tint:null}:{sprite:TOWER_SPRITE[kind],tint:TOWER_TINT[kind]??null};}

export const STATION_SPRITE:Record<StationKind,string>={range:'range',endurance:'camp',medicine:'hospital',ore:'mine',shop:'camp'};
export const STATION_LABEL:Record<StationKind,string>={range:'Тир',endurance:'Лагерь',medicine:'Госпиталь',ore:'Рудник',shop:'Лавка'};
export function heroSprite(p:Pick<PlayerView,'role'>):string{return p.role==='medic'?'medic':'hero';}
/** custom: drawn in code instead of an atlas sprite (run25: wall segments, the core citadel, barricades); rect: a multi-cell footprint. */
export interface SceneObject{ref:ObjectRef|null;station:string|null;layer:'structure'|'bag'|'actor';sprite:string;custom:'wall'|'core'|'barricade'|null;rect:Rect|null;footprint:FootprintClass;center:Position;cell:Cell|null;alpha:number;glyph:Glyph|null;level:number|null;hp:{hp:number;maxHp:number}|null;label:string|null;passive:boolean;effects:('slow'|'burn'|'bleed')[];range:number|null;wound:{remainingGameMs:number;rescueProgress:number|null}|null;seated:boolean;rangePreview:boolean;kind:EnemyKind|null;shield:{amount:number;max:number}|null;buff:EnemyBuff|null;tint:string|null;suppression:SuppressionGlyph[]}

export function terrainCrop(m:Manifest,kind:Terrain,x:number,y:number):{key:string;rect:Rect}{
 const key=TERRAIN_ALIAS[kind],t=m.terrain.tiles[key]!.sourceRect,w=t.width/TERRAIN_TILE_CELLS,h=t.height/TERRAIN_TILE_CELLS;
 return {key,rect:{x:t.x+(x%TERRAIN_TILE_CELLS)*w,y:t.y+(y%TERRAIN_TILE_CELLS)*h,width:w,height:h}};
}
export function spriteSize(cls:FootprintClass,scale:number):number{return Math.max(FOOTPRINT[cls].cells*scale,FOOTPRINT[cls].minPx);}
const cellCentre=(cell:Cell):Position=>({x:cell.x+.5,y:cell.y+.5});
const cellOf=(p:Position):Cell=>({x:Math.floor(p.x),y:Math.floor(p.y)});
/** Watchtower: the hero inside is drawn small at the exact tower centre (climbed in, head and shoulders out of the hatch) instead of at their own position. */
const seatOf=(s:PublicSnapshot,id:string):Position|undefined=>{const t=s.towers.find(x=>x.occupantId===id);return t&&t.cell.x>=0&&t.cell.y>=0&&t.cell.x<s.map.width&&t.cell.y<s.map.height?{x:t.cell.x+.5,y:t.cell.y+.5}:undefined;};
/** Watchtower range is the occupant's weapon range ×1.5; an empty watchtower previews its owner's weapon range ×1.5 (faint ring) if the owner is on the map, else no ring. */
const watchRange=(s:PublicSnapshot,t:PublicSnapshot['towers'][number]):{range:number|null;rangePreview:boolean}=>{const occupant=t.occupantId===undefined?undefined:s.players.find(p=>p.id===t.occupantId);if(occupant)return {range:occupant.combat.rangeCells*1.5,rangePreview:false};const owner=s.players.find(p=>p.id===t.ownerId);if(owner)return {range:owner.combat.rangeCells*1.5,rangePreview:true};return {range:null,rangePreview:false};};
const byDrawOrder=(a:SceneObject,b:SceneObject)=>a.center.y-b.center.y||a.center.x-b.center.x;
export function playerVisible(s:PublicSnapshot,p:PlayerView,pos:Position|undefined):pos is Position{const {map}=s;return p.deployed&&p.lifeState!=='hospitalized'&&!!pos&&pos.x>=0&&pos.y>=0&&pos.x<map.width&&pos.y<map.height;}
/** A tower's monster-ability marks, in badge order. */
const suppressionGlyphs=(v:{jammed:boolean;damage:number;rate:number}|undefined):SuppressionGlyph[]=>{const out:SuppressionGlyph[]=[];if(v?.jammed)out.push('jam');if(v&&v.damage<1)out.push('weak');if(v&&v.rate<1)out.push('slow');return out;};
/** extraKeys: the loaded extra sprite keys (enemy-<kind> images take their place over the fallback). */
export function sceneObjects(s:PublicSnapshot,positions:Map<string,Position>,extraKeys:ReadonlySet<string>=new Set<string>()):SceneObject[]{
 const {map}=s,inside=(p:Position)=>p.x>=0&&p.y>=0&&p.x<map.width&&p.y<map.height;
 const make=(o:Pick<SceneObject,'sprite'|'footprint'|'center'|'cell'|'layer'>&Partial<SceneObject>):SceneObject=>({ref:null,station:null,custom:null,rect:null,glyph:null,level:null,hp:null,label:null,passive:false,effects:[],range:null,wound:null,seated:false,rangePreview:false,kind:null,shield:null,buff:null,tint:null,suppression:[],alpha:1,...o});
 const structure:SceneObject[]=[],bags:SceneObject[]=[],actors:SceneObject[]=[];
 // run25: in the town the stations are buildings and yards of the static layer; only generic home maps keep the station sprites.
 const town=isTown(map),core=coreRect(map);
 if(!town)for(const st of map.stations)structure.push(make({station:st.kind,layer:'structure',sprite:STATION_SPRITE[st.kind],footprint:'station',center:cellCentre(st.cell),cell:st.cell,label:STATION_LABEL[st.kind]}));
 for(const wall of s.walls)if(wall.mapId===map.id&&inside(wall.cell))structure.push(make({ref:{kind:'wall',id:wall.id},layer:'structure',sprite:'wall',custom:'wall',footprint:'wall',center:cellCentre(wall.cell),cell:wall.cell,hp:{hp:wall.hp,maxHp:wall.maxHp}}));
 if(s.core.mapId===map.id&&inside(s.core.cell))structure.push(make({ref:{kind:'core',id:s.core.id},layer:'structure',sprite:'core',footprint:'core',...(core?{custom:'core' as const,rect:{...core},center:{x:core.x+core.width/2,y:core.y+core.height/2}}:{center:cellCentre(s.core.cell)}),cell:s.core.cell,hp:{hp:s.core.hp,maxHp:s.core.maxHp}}));
 for(const f of s.forts)if(f.mapId===map.id&&inside(f.cell))structure.push(make({ref:{kind:'fort',id:f.id},layer:'structure',sprite:FORT_SPRITE[f.kind],custom:f.kind==='barricade'?'barricade':null,footprint:'fort',center:cellCentre(f.cell),cell:f.cell,hp:{hp:f.hp,maxHp:f.maxHp},range:f.rangeCells}));
 for(const t of s.towers)if(inside(t.cell)){
  const look=towerLook(t.kind,extraKeys);
  structure.push(make({ref:{kind:'tower',id:t.id},layer:'structure',...look,footprint:'tower',center:cellCentre(t.cell),cell:t.cell,level:t.level,glyph:t.kind==='trap'&&look.sprite===TOWER_SPRITE.trap?'snare':null,suppression:suppressionGlyphs(t.suppression),alpha:t.constructionRemainingGameMs!==null?.5:1,...(t.kind==='watchtower'?watchRange(s,t):{range:t.kind==='spikes'||t.kind==='trap'?null:t.range})}));
 }
 for(const b of s.bags)if(inside(b.cell))bags.push(make({ref:{kind:'bag',id:b.id},layer:'bag',sprite:'bag',footprint:'bag',center:cellCentre(b.cell),cell:b.cell,label:b.ownerName}));
 for(const e of s.enemies){const pos=positions.get(e.id)??e.position,look=enemyLook(e.kind,extraKeys);if(inside(pos))actors.push(make({ref:{kind:'enemy',id:e.id},layer:'actor',sprite:look.sprite,tint:look.tint,footprint:e.kind,kind:e.kind,center:pos,cell:cellOf(pos),hp:{hp:e.hp,maxHp:e.maxHp},effects:[...new Set(e.effects.map(f=>f.kind))],shield:e.maxShield?{amount:e.shield??0,max:e.maxShield}:null,buff:e.buff??null}));}
 for(const p of s.players){const seat=seatOf(s,p.id),pos=seat??positions.get(p.id);if(!playerVisible(s,p,pos))continue;const sprite=heroSprite(p),rescuer=p.lifeState==='wounded'?s.players.find(r=>r.id!==p.id&&r.task?.kind==='revive'&&r.task.targetId===p.id):undefined;actors.push(make({ref:{kind:'player',id:p.id},layer:'actor',sprite,footprint:sprite as 'hero'|'medic',center:pos,cell:cellOf(pos),hp:{hp:p.hp,maxHp:p.maxHp},label:p.name,passive:p.activity!=='active',alpha:p.lifeState==='wounded'?.55:1,glyph:p.rescuedItems.length?'cargo':null,range:p.combat.rangeCells,wound:p.lifeState==='wounded'?{remainingGameMs:p.bleedRemainingGameMs??0,rescueProgress:rescuer?.task?.progress??null}:null,...(seat?{seated:true,label:null,hp:null,glyph:null,range:p.combat.rangeCells*1.5}:{})}));}
 return [...structure.sort(byDrawOrder),...bags.sort(byDrawOrder),...actors.sort(byDrawOrder)];
}
export function pick(s:PublicSnapshot,positions:Map<string,Position>,wx:number,wy:number,scale:number,objects=sceneObjects(s,positions)):Hit[]{
 const {map}=s;if(wx<0||wy<0||wx>=map.width||wy>=map.height)return [];
 const cell=cellOf({x:wx,y:wy});
 const actors=objects.filter(o=>o.layer==='actor'&&o.ref!==null&&!o.seated).map(o=>({o,d:Math.hypot(o.center.x-wx,o.center.y-wy)})).filter(({o,d})=>d<=Math.max(.45,spriteSize(o.footprint,scale)/2/scale)).sort((a,b)=>a.d-b.d).map(({o})=>o.ref!);
 // the core is picked on any cell of its citadel
 const onCell=(kinds:readonly ('bag'|'tower'|'fort'|'wall'|'core')[]):Hit[]=>{const found:Hit[]=[];for(const kind of kinds)for(const o of objects)if(o.ref?.kind===kind&&(o.rect?cell.x>=o.rect.x&&cell.y>=o.rect.y&&cell.x<o.rect.x+o.rect.width&&cell.y<o.rect.y+o.rect.height:o.cell?.x===cell.x&&o.cell?.y===cell.y))found.push(o.ref);return found;};
 // TD field: a tower on the cell wins over a hero standing on it, so the tower can be picked
 const td=map.kind==='td';
 const hits:Hit[]=[...(td?onCell(['tower']):[]),...actors,...onCell(td?['bag','fort','wall','core']:['bag','tower','fort','wall','core'])];
 hits.push({kind:'cell',cell});
 return hits;
}
export function selectionCenter(s:PublicSnapshot,positions:Map<string,Position>,sel:Selection):Position|null{
 if(!sel)return null;
 if(sel.kind==='cell')return cellCentre(sel.cell);
 const id=sel.id;
 if(sel.kind==='player'){const p=s.players.find(x=>x.id===id),pos=seatOf(s,id)??positions.get(id);return p&&playerVisible(s,p,pos)?pos:null;}
 if(sel.kind==='enemy'){const e=s.enemies.find(x=>x.id===id);return e?(positions.get(id)??e.position):null;}
 if(sel.kind==='tower'){const t=s.towers.find(x=>x.id===id);return t?cellCentre(t.cell):null;}
 if(sel.kind==='bag'){const b=s.bags.find(x=>x.id===id);return b?cellCentre(b.cell):null;}
 if(sel.kind==='fort'){const f=s.forts.find(x=>x.id===id);return f&&f.mapId===s.map.id?cellCentre(f.cell):null;}
 const hull=sel.kind==='wall'?s.walls.find(x=>x.id===id):s.core;
 return hull&&hull.id===id&&hull.mapId===s.map.id?cellCentre(hull.cell):null;
}
export function selectionCell(s:PublicSnapshot,positions:Map<string,Position>,sel:Selection):Cell|null{const c=selectionCenter(s,positions,sel);return c?cellOf(c):null;}
