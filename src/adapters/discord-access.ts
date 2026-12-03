import {readFileSync,statSync} from 'node:fs';
import {exact,array} from '../shared/validation.js';
export interface DiscordAccess {allows(authorId:string):boolean;state:'loaded'|'empty'|'missing'|'invalid';count:number}
export const discordId=(value:unknown):value is string=>typeof value==='string'&&/^[0-9]{1,32}$/.test(value);
// Read the selected regular file once, including its actual byte bound. A single
// UTF8 BOM is tolerated for files saved by Windows editors; JSON remains exact.
export function loadDiscordAccess(path:string):DiscordAccess {
 const ids=new Set<string>();let state:'loaded'|'empty'|'missing'|'invalid'='invalid';
 try{const stat=(()=>{try{return statSync(path);}catch(error){if(typeof error==='object'&&error!==null&&(error as {code?:unknown}).code==='ENOENT')state='missing';throw 0;}})();if(!stat.isFile()||stat.size>65536)throw 0;
 const bytes=readFileSync(path);if(bytes.length>65536)throw 0;
 const text=bytes.toString('utf8');const source:unknown=JSON.parse(text.startsWith('\uFEFF')?text.slice(1):text);
 if(!exact(source,{allowedUserIds:array(discordId,4096)}))throw 0;
 const allowed=(source as {allowedUserIds:string[]}).allowedUserIds;if(new Set(allowed).size!==allowed.length)throw 0;for(const id of allowed)ids.add(id);state=ids.size?'loaded':'empty';
 }catch{ids.clear();}
 return Object.freeze({allows:(authorId:string)=>discordId(authorId)&&ids.has(authorId),state,count:state==='loaded'?ids.size:0});
}
