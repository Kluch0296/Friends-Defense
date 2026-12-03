import {createHash} from 'node:crypto';
export type ListKind='help'|'shop'|'inventory';
type Position={next:number;fingerprint:string};
export function presentationCursors(){
 const entries=new Map<string,Position>();
 return {preview(actor:string,kind:ListKind,ids:readonly string[]){
  const key=actor+'\0'+kind,hash=createHash('sha256');for(const id of ids)hash.update(id.length+':'+id);const fingerprint=hash.digest('hex');
  const old=entries.get(key),reset=!old||old.fingerprint!==fingerprint;
  return {start:reset?0:old.next,reset,changed:!!old&&old.fingerprint!==fingerprint,committed(next:number){entries.delete(key);entries.set(key,{next,fingerprint});if(entries.size>4096)entries.delete(entries.keys().next().value!);}};
 }};
}
