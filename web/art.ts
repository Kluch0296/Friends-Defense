import type {FortKind,TowerKind} from '../src/shared/contracts.js';

export interface Rect{x:number;y:number;width:number;height:number}
export interface Crop{sourceRect:Rect;anchor?:{x:number;y:number}}
export interface Manifest{atlas:{url:string;nativeWidth:number;nativeHeight:number;sprites:Record<string,Crop>};terrain:{url:string;nativeWidth:number;nativeHeight:number;tiles:Record<string,Crop>};extraSprites?:Record<string,{url:string;nativeWidth:number;nativeHeight:number}>}
export const SPRITE_KEYS=['hero','medic','runner','brute','armored','frost','fire','machine','spikes','core','wall','camp','mine','range','hospital','bag'] as const;
export const TERRAIN_KEYS=['grass','earth','path','water'] as const;
export const TERRAIN_TILE_CELLS=11;

export const TOWER_SPRITE:Record<TowerKind,string>={frost:'frost',fire:'fire',machinegun:'machine',spikes:'spikes',trap:'spikes',watchtower:'watchtower',ballista:'machine',mortar:'fire',arc:'frost',beacon:'frost'};
export const towerArtKey=(kind:TowerKind):string=>'tower-'+kind;
export async function loadExtraSprites(manifest:Manifest,load:(url:string)=>Promise<HTMLImageElement>):Promise<Map<string,HTMLImageElement>>{
 const images=new Map<string,HTMLImageElement>();
 await Promise.all(Object.entries(manifest.extraSprites??{}).map(async([key,spec])=>{
  if(typeof spec?.url!=='string'||!spec.url.startsWith('/art/'))return;
  try{images.set(key,await load(spec.url));}catch{/* use the atlas fallback */}
 }));
 return images;
}
export const FORT_SPRITE:Record<FortKind,string>={barricade:'wall',sentry:'machine'};

const invalid=():never=>{throw new Error('ART_INVALID');};
const record=(value:unknown):Record<string,unknown>=>typeof value==='object'&&value!==null&&!Array.isArray(value)?value as Record<string,unknown>:invalid();
const text=(value:unknown):string=>typeof value==='string'&&value.length>0?value:invalid();
const sheet=(value:unknown):number=>Number.isSafeInteger(value)&&(value as number)>0?value as number:invalid();
const unit=(value:unknown):boolean=>typeof value==='number'&&value>=0&&value<=1;
function checkCrop(value:unknown,width:number,height:number):Rect{
 const crop=record(value),rect=record(crop.sourceRect);
 const integer=(v:unknown):number=>Number.isSafeInteger(v)?v as number:invalid();
 const x=integer(rect.x),y=integer(rect.y),w=integer(rect.width),h=integer(rect.height);
 if(x<0||y<0||w<=0||h<=0||x+w>width||y+h>height)invalid();
 if(crop.anchor!==undefined){const a=record(crop.anchor);if(!unit(a.x)||!unit(a.y))invalid();}
 return {x,y,width:w,height:h};
}
export function validateManifest(input:unknown):Manifest{
 const m=record(input),atlas=record(m.atlas),terrain=record(m.terrain);
 text(atlas.url);text(terrain.url);
 const aw=sheet(atlas.nativeWidth),ah=sheet(atlas.nativeHeight),tw=sheet(terrain.nativeWidth),th=sheet(terrain.nativeHeight);
 const sprites=record(atlas.sprites),tiles=record(terrain.tiles);
 for(const key of SPRITE_KEYS)checkCrop(sprites[key],aw,ah);
 for(const key of TERRAIN_KEYS){const r=checkCrop(tiles[key],tw,th);if(r.width%TERRAIN_TILE_CELLS!==0||r.height%TERRAIN_TILE_CELLS!==0)invalid();}
 return input as Manifest;
}
