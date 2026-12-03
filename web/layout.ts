// 8.4 (A7): pure map-readability helpers. No canvas, no DOM; unit-tested in tests/domain/web-layout.test.mjs.
export interface Box{x:number;y:number;w:number;h:number}
export const overlaps=(a:Box,b:Box):boolean=>a.x<b.x+b.w&&b.x<a.x+a.w&&a.y<b.y+b.h&&b.y<a.y+a.h;

/** One label: its width/height, preferred left edge and candidate top edges in order of preference. */
export interface LabelRequest{key:string;x:number;w:number;h:number;candidates:readonly number[]}
export interface LabelPlacement{key:string;x:number;y:number;w:number;h:number;hidden:number}
/**
 * V-1/V-9: greedy label placement. Requests come in priority order. Each label is kept inside `bounds`
 * (pressed against the visible edge instead of being cut), tries its candidate rows (below, further below,
 * above, further above) and takes the first row that collides with no placed label and no obstacle.
 * A label with no free row is hidden and counted as “+N” on the placed label that blocked its first row.
 */
export function placeLabels(requests:readonly LabelRequest[],bounds:Box,obstacles:readonly Box[]=[]):LabelPlacement[]{
 const placed:LabelPlacement[]=[];
 const clampX=(x:number,w:number)=>Math.max(bounds.x,Math.min(bounds.x+bounds.w-w,x)),clampY=(y:number,h:number)=>Math.max(bounds.y,Math.min(bounds.y+bounds.h-h,y));
 for(const r of requests){
  const x=clampX(r.x,r.w);let done=false;
  for(const candidate of r.candidates){const box={x,y:clampY(candidate,r.h),w:r.w,h:r.h};if(placed.some(p=>overlaps(p,box))||obstacles.some(o=>overlaps(o,box)))continue;placed.push({key:r.key,...box,hidden:0});done=true;break;}
  if(done)continue;
  const first={x,y:clampY(r.candidates[0]??bounds.y,r.h),w:r.w,h:r.h},blocker=placed.find(p=>overlaps(p,first))??placed.find(p=>r.candidates.some(c=>overlaps(p,{...first,y:clampY(c,r.h)})));
  if(blocker)blocker.hidden++;
 }
 return placed;
}

/** V-2: actors that share a cell are spread on a small circle inside the cell; stable order by id. */
export interface StackItem{id:string;x:number;y:number}
export interface Stack{cellX:number;cellY:number;count:number}
export function stackOffsets(items:readonly StackItem[],radius:number):{offsets:Map<string,{dx:number;dy:number}>;stacks:Stack[]}{
 const groups=new Map<string,StackItem[]>();
 for(const item of items){const key=Math.floor(item.x)+':'+Math.floor(item.y);const list=groups.get(key);if(list)list.push(item);else groups.set(key,[item]);}
 const offsets=new Map<string,{dx:number;dy:number}>(),stacks:Stack[]=[];
 for(const list of groups.values()){
  if(list.length<2){offsets.set(list[0]!.id,{dx:0,dy:0});continue;}
  list.sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);const n=list.length;
  list.forEach((item,i)=>{const angle=-Math.PI/2+2*Math.PI*i/n;offsets.set(item.id,{dx:Math.cos(angle)*radius,dy:Math.sin(angle)*radius});});
  stacks.push({cellX:Math.floor(list[0]!.x),cellY:Math.floor(list[0]!.y),count:n});
 }
 return {offsets,stacks};
}

/**
 * V-5: column ruler labels by their real width. Greedy from the left: a label is drawn only when its left edge
 * clears the previous label by `gap`; the selected column (`keep`) is reserved and drawn separately.
 */
export function rulerLabels(indices:readonly number[],center:(i:number)=>number,width:(i:number)=>number,gap=4,keep:number|null=null):number[]{
 const reserved=keep===null?null:{left:center(keep)-width(keep)/2,right:center(keep)+width(keep)/2};
 const out:number[]=[];let lastRight=-Infinity;
 for(const i of indices){if(i===keep)continue;const c=center(i),w=width(i),left=c-w/2,right=c+w/2;
  if(left<lastRight+gap)continue;if(reserved&&left<reserved.right+gap&&right+gap>reserved.left)continue;out.push(i);lastRight=right;}
 return out;
}

/**
 * V-8: map labels are cut to `max` characters with “…”. When cut labels of different names coincide,
 * each keeps the shortest tail that tells them apart: “Тестовый ге…01”.
 */
export function shortLabels(names:readonly string[],max=15):Map<string,string>{
 const cut=(name:string)=>{const chars=[...name];return chars.length>max?chars.slice(0,max-1).join('')+'…':name;};
 const unique=[...new Set(names)],out=new Map<string,string>(),byCut=new Map<string,string[]>();
 for(const name of unique){const label=cut(name);out.set(name,label);const list=byCut.get(label);if(list)list.push(name);else byCut.set(label,[name]);}
 for(const [label,group] of byCut){
  if(group.length<2||!label.endsWith('…'))continue;
  const chars=group.map(name=>[...name]),longest=Math.max(...chars.map(c=>c.length));
  let k=Math.min(2,longest);for(;k<max-2&&k<=longest;k++){const tails=chars.map(c=>c.slice(-k).join(''));if(new Set(tails).size===group.length)break;}
  const head=Math.max(1,max-1-k);
  for(const [i,name] of group.entries()){const c=chars[i]!;out.set(name,c.slice(0,head).join('')+'…'+c.slice(-k).join(''));}
 }
 return out;
}
