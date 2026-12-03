// 8.4 (user decision U2, F-2): the light spectator stream. A spectator that opens /api/stream with the subprotocol
// LIGHT_STREAM_PROTOCOL gets a key frame (the full PublicSnapshot, the same message as before) and then light frames: a patch
// against the previous frame of the same stream, with only the values that changed. The client keeps the last full state and
// applies each patch, so it rebuilds exactly the frame of that seq: JSON.stringify of the rebuilt frame is byte-identical to the
// server frame. A key frame is sent on connect, on a new
// sessionEpoch, map, catalogs or phase, and at least every keyFrameIntervalMs of server wall time while the state changes. A frame
// whose only change is seq and serverWallMs (a pause without changes) becomes a heartbeat of a few dozen bytes.
// Patch values: a literal JSON value replaces the old one; {"$p":{...}} patches the fields of an object with the same fields in the
// same order; {"$a":{"o":[...],"u":[...]}} rebuilds an array of objects with unique string ids: "o" lists runs [baseIndex,count]
// of old items and new items inline, "u" lists [index,patch] for changed old items; {"$v":value} is a literal that would otherwise
// look like a marker. Keys whose value is undefined are invisible, exactly as in JSON.
export const LIGHT_STREAM_PROTOCOL='friends-defense.frames.2';
type Plain=Record<string,unknown>;
const NONE=Symbol('unchanged');
// Below this many fields a changed object is sent whole: a patch wrapper would not be shorter.
const MIN_PATCH_FIELDS=4;
const plain=(v:unknown):v is Plain=>typeof v==='object'&&v!==null&&!Array.isArray(v);
const visible=(o:Plain):string[]=>Object.keys(o).filter(k=>o[k]!==undefined);
function sameKeys(a:string[],b:string[]):boolean{if(a.length!==b.length)return false;for(let i=0;i<a.length;i++)if(a[i]!==b[i])return false;return true;}
export function sameJson(a:unknown,b:unknown):boolean{
 if(a===b)return true;
 if(typeof a!=='object'||typeof b!=='object'||a===null||b===null)return false;
 if(Array.isArray(a)){if(!Array.isArray(b)||a.length!==b.length)return false;for(let i=0;i<a.length;i++)if(!sameJson(a[i],b[i]))return false;return true;}
 if(Array.isArray(b))return false;
 // Same visible keys in the same order (JSON text depends on the order), without allocating filtered key lists.
 const pa=a as Plain,pb=b as Plain,ka=Object.keys(pa),kb=Object.keys(pb);let i=0,j=0;
 for(;;){
  while(i<ka.length&&pa[ka[i]!]===undefined)i++;while(j<kb.length&&pb[kb[j]!]===undefined)j++;
  if(i===ka.length||j===kb.length)return i===ka.length&&j===kb.length;
  const k=ka[i]!;if(k!==kb[j]||!sameJson(pa[k],pb[k]))return false;i++;j++;
 }
}
const literal=(v:unknown):unknown=>{if(plain(v)){const keys=visible(v);if(keys.length===1&&keys[0]!.startsWith('$'))return {$v:v};}return v;};
function ids(list:unknown[]):Map<string,number>|null{const out=new Map<string,number>();for(let i=0;i<list.length;i++){const item=list[i];if(!plain(item)||typeof item.id!=='string'||out.has(item.id))return null;out.set(item.id,i);}return out;}
function diffObject(base:Plain,next:Plain,keys:string[]):Plain|typeof NONE{
 let out:Plain|null=null;
 for(const k of keys){const d=diff(base[k],next[k]);if(d!==NONE)(out??={})[k]=d;}
 return out??NONE;
}
function diffArray(base:unknown[],next:unknown[]):unknown|typeof NONE{
 const from=ids(base),to=from&&ids(next);
 if(!from||!to)return sameJson(base,next)?NONE:next;
 const order:unknown[]=[],updates:unknown[]=[];let run:[number,number]|null=null;
 for(let j=0;j<next.length;j++){
  const item=next[j] as Plain,i=from.get(item.id as string);
  if(i===undefined){run=null;order.push(item);continue;}
  if(run&&run[0]+run[1]===i)run[1]++;else{run=[i,1];order.push(run);}
  const d=diff(base[i],item);if(d!==NONE)updates.push([j,d]);
 }
 if(!updates.length&&base.length===next.length&&(next.length===0||order.length===1&&run!==null&&run[0]===0))return NONE;
 return {$a:{o:order,u:updates}};
}
function diff(base:unknown,next:unknown):unknown|typeof NONE{
 if(base===next)return NONE;
 if(Array.isArray(base)&&Array.isArray(next))return diffArray(base,next);
 if(plain(base)&&plain(next)){
  const kb=visible(base),kn=visible(next);
  if(!sameKeys(kb,kn))return literal(next);
  if(kn.length<MIN_PATCH_FIELDS)return sameJson(base,next)?NONE:literal(next);
  const d=diffObject(base,next,kn);return d===NONE?NONE:{$p:d};
 }
 return sameJson(base,next)?NONE:literal(next);
}
const own=(o:Plain,k:string)=>Object.prototype.hasOwnProperty.call(o,k);
function put(o:Plain,k:string,v:unknown){if(k==='__proto__')Object.defineProperty(o,k,{value:v,enumerable:true,writable:true,configurable:true});else o[k]=v;}
function patchObject(base:unknown,patch:unknown):Plain{
 if(!plain(base)||!plain(patch))throw new Error('FRAME_PATCH');
 const out:Plain={},keys=visible(base);
 for(const k of Object.keys(patch))if(!keys.includes(k))throw new Error('FRAME_PATCH');
 for(const k of keys)put(out,k,own(patch,k)?apply(base[k],patch[k]):base[k]);
 return out;
}
function patchArray(base:unknown,patch:unknown):unknown[]{
 if(!Array.isArray(base)||!plain(patch)||!Array.isArray(patch.o)||!Array.isArray(patch.u))throw new Error('FRAME_PATCH');
 const out:unknown[]=[];
 for(const op of patch.o){
  if(plain(op)){out.push(op);continue;}
  if(!Array.isArray(op)||op.length!==2)throw new Error('FRAME_PATCH');
  const [i,n]=op as unknown[];if(!Number.isSafeInteger(i)||!Number.isSafeInteger(n)||(i as number)<0||(n as number)<1||(i as number)+(n as number)>base.length)throw new Error('FRAME_PATCH');
  for(let k=0;k<(n as number);k++)out.push(base[(i as number)+k]);
 }
 for(const update of patch.u){
  if(!Array.isArray(update)||update.length!==2||!Number.isSafeInteger(update[0])||update[0]<0||update[0]>=out.length)throw new Error('FRAME_PATCH');
  out[update[0]]=apply(out[update[0]],update[1]);
 }
 return out;
}
function apply(base:unknown,encoded:unknown):unknown{
 if(plain(encoded)){const keys=Object.keys(encoded);if(keys.length===1){
  if(keys[0]==='$v')return encoded.$v;
  if(keys[0]==='$p')return patchObject(base,encoded.$p);
  if(keys[0]==='$a')return patchArray(base,encoded.$a);
 }}
 return encoded;
}
export type StreamMessage={key:boolean;heartbeat:boolean;text:string};
// The server keeps one encoder per stream: every light spectator receives every message of that stream in order, so each patch
// is against the frame that all of them hold. The encoder never changes the frames it is given (published frames are immutable).
export class FrameStreamEncoder {
 private base:Plain|null=null;private keyWallMs=0;private staticJson='';
 constructor(private readonly keyFrameIntervalMs:number){}
 reset():void{this.base=null;}
 encode(frame:unknown,fullJson:()=>string):StreamMessage{
  // map and catalogs are compared as JSON text: one stringify of them is cheaper than a walk over thousands of map cells.
  const fixed=plain(frame)?JSON.stringify([frame.map,frame.catalogs]):'';
  const key=():StreamMessage=>{this.base=plain(frame)?frame:null;this.staticJson=fixed;this.keyWallMs=plain(frame)&&typeof frame.serverWallMs==='number'?frame.serverWallMs:0;return {key:true,heartbeat:false,text:'{"type":"snapshot","snapshot":'+fullJson()+'}'};};
  const base=this.base;
  if(!base||!plain(frame)||base.sessionEpoch!==frame.sessionEpoch||typeof frame.seq!=='number'||typeof base.seq!=='number'||typeof frame.serverWallMs!=='number')return key();
  const keys=visible(frame);if(!sameKeys(visible(base),keys))return key();
  const phase=(s:Plain)=>plain(s.run)?[s.run.phaseId,s.run.phase]:[];
  if(!sameJson(phase(base),phase(frame))||fixed!==this.staticJson)return key();
  // map and catalogs are equal here (a change is a key frame), so they are not walked twice.
  const patch=diffObject(base,frame,keys.filter(k=>k!=='map'&&k!=='catalogs'));
  const changed=patch===NONE?[]:Object.keys(patch);
  if(changed.every(k=>k==='seq'||k==='serverWallMs')){
   this.base=frame;return {key:false,heartbeat:true,text:JSON.stringify({type:'heartbeat',sessionEpoch:frame.sessionEpoch,baseSeq:base.seq,seq:frame.seq,serverWallMs:frame.serverWallMs})};
  }
  const age=frame.serverWallMs-this.keyWallMs;
  if(age<0||age>=this.keyFrameIntervalMs)return key();
  this.base=frame;return {key:false,heartbeat:false,text:JSON.stringify({type:'frame',sessionEpoch:frame.sessionEpoch,baseSeq:base.seq,seq:frame.seq,patch})};
 }
}
// The client keeps one decoder per socket. A key frame replaces the state; a light frame or heartbeat applies only on the frame it
// was made against (same sessionEpoch, baseSeq = the held seq); anything else is a gap: the state is dropped and the caller
// resynchronizes (new connection: key frame first, /api/snapshot meanwhile).
export class FrameStreamDecoder {
 private state:Plain|null=null;
 decode(message:unknown):{snapshot:unknown}|'gap'|null{
  if(!plain(message))return null;
  if(message.type==='snapshot'){this.state=plain(message.snapshot)?message.snapshot:null;return {snapshot:message.snapshot};}
  if(message.type!=='frame'&&message.type!=='heartbeat')return null;
  const state=this.state;
  if(!state||state.sessionEpoch!==message.sessionEpoch||state.seq!==message.baseSeq||typeof message.seq!=='number'){this.state=null;return 'gap';}
  try{
   const next=patchObject(state,message.type==='heartbeat'?{seq:message.seq,serverWallMs:message.serverWallMs}:message.patch);
   if(next.seq!==message.seq||next.sessionEpoch!==state.sessionEpoch)throw new Error('FRAME_PATCH');
   this.state=next;return {snapshot:next};
  }catch{this.state=null;return 'gap';}
 }
}
