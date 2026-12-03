// Desktop layout: drag the side column's width and the side panels' heights, collapse/expand the map and each side panel; saved per browser. Phone layout (<700px) ignores all of it (CSS).
const KEY='friends-defense.layout.v1';
type PaneId='play'|'inspection'|'panels';
type SizedId='play'|'inspection';
interface Layout{sideW?:number;heights:{play?:number;inspection?:number};collapsed:{map?:boolean;play?:boolean;inspection?:boolean;panels?:boolean}}
const clamp=(v:number,lo:number,hi:number)=>Math.max(lo,Math.min(hi,v));
const inRange=(v:unknown,lo:number,hi:number):number|undefined=>typeof v==='number'&&Number.isFinite(v)&&v>=lo&&v<=hi?v:undefined;
function load():Layout{
 const fallback:Layout={heights:{},collapsed:{}};
 try{
  const saved=JSON.parse(localStorage.getItem(KEY)??'null');
  if(!saved||typeof saved!=='object')return fallback;
  const state:Layout={heights:{},collapsed:{}},sideW=inRange(saved.sideW,200,2000);
  if(sideW!==undefined)state.sideW=sideW;
  for(const id of ['play','inspection'] as const){const h=inRange(saved.heights?.[id],48,2000);if(h!==undefined)state.heights[id]=h;}
  for(const id of ['map','play','inspection','panels'] as const){const c=saved.collapsed?.[id];if(typeof c==='boolean')state.collapsed[id]=c;}
  return state;
 }catch{return fallback;}
}
export function setupPanes():void{
 const layout=document.getElementById('layout'),mapButton=document.getElementById('map-collapse'),collapsedTitle=document.getElementById('map-collapsed-title'),sideResizer=document.getElementById('side-resizer'),playPanel=document.getElementById('play-panel'),playResizer=document.getElementById('play-resizer'),inspectionPanel=document.getElementById('inspection-panel'),inspectionResizer=document.getElementById('inspection-resizer'),sidePanels=document.getElementById('side-panels');
 if(!layout||!mapButton||!collapsedTitle||!sideResizer||!playPanel||!playResizer||!inspectionPanel||!inspectionResizer||!sidePanels)return;
 const state=load();
 const save=()=>{try{localStorage.setItem(KEY,JSON.stringify(state));}catch{}};
 const panes:{id:PaneId;el:HTMLElement;title:string}[]=[{id:'play',el:playPanel,title:'Мой герой'},{id:'inspection',el:inspectionPanel,title:'Сведения'},{id:'panels',el:sidePanels,title:'Отряд и события'}];
 const paneButtons=new Map<PaneId,HTMLButtonElement>();
 // Collapse buttons go first in each side pane, so the sticky button and title sit above the pane's own content.
 for(const p of panes){
  const button=document.createElement('button');button.type='button';button.className='pane-collapse pane-toggle';
  const label=document.createElement('span');label.className='pane-title';label.textContent=p.title;
  p.el.insertBefore(label,p.el.firstChild);p.el.insertBefore(button,p.el.firstChild);
  paneButtons.set(p.id,button);
 }
 const paintPane=(p:{id:PaneId;el:HTMLElement;title:string})=>{
  const button=paneButtons.get(p.id);if(!button)return;
  const c=!!state.collapsed[p.id];p.el.classList.toggle('is-collapsed',c);button.textContent=c?'▸':'▾';button.setAttribute('aria-expanded',String(!c));
  const text=(c?'Развернуть «':'Свернуть «')+p.title+'»';button.setAttribute('aria-label',text);button.title=text;
 };
 for(const p of panes)paneButtons.get(p.id)?.addEventListener('click',()=>{state.collapsed[p.id]=!state.collapsed[p.id];paintPane(p);save();});
 const paintMap=()=>{
  const c=!!state.collapsed.map;layout.classList.toggle('map-collapsed',c);collapsedTitle.hidden=!c;mapButton.textContent=c?'▸':'▾';mapButton.setAttribute('aria-expanded',String(!c));
  const text=c?'Развернуть карту':'Свернуть карту';mapButton.setAttribute('aria-label',text);mapButton.title=text;
 };
 mapButton.addEventListener('click',()=>{state.collapsed.map=!state.collapsed.map;paintMap();save();});
 const maxH=()=>Math.max(48,(document.getElementById('side')?.getBoundingClientRect?.().height??900)-160);
 const applyHeight=(id:SizedId,el:HTMLElement)=>{
  const h=state.heights[id];
  if(typeof h==='number'){el.classList.add('is-sized');el.style.setProperty?.('--pane-h',h+'px');}
  else{el.classList.remove('is-sized');el.style.removeProperty?.('--pane-h');}
 };
 const setHeight=(id:SizedId,el:HTMLElement,h:number)=>{state.heights[id]=Math.round(clamp(h,48,maxH()));applyHeight(id,el);};
 function wireHeight(resizer:HTMLElement,id:SizedId){
  const pane=panes.find(p=>p.id===id)!,el=pane.el;
  let dragging=false,startY=0,startH=0;
  const stop=()=>{if(!dragging)return;dragging=false;resizer.classList.remove('is-dragging');save();};
  resizer.addEventListener('pointerdown',event=>{
   event.preventDefault();
   if(state.collapsed[id]){state.collapsed[id]=false;paintPane(pane);}
   startY=event.clientY;startH=el.getBoundingClientRect?.().height??state.heights[id]??200;
   resizer.setPointerCapture?.(event.pointerId);dragging=true;resizer.classList.add('is-dragging');
  });
  resizer.addEventListener('pointermove',event=>{if(dragging)setHeight(id,el,startH+(event.clientY-startY));});
  resizer.addEventListener('pointerup',stop);
  resizer.addEventListener('pointercancel',stop);
  resizer.addEventListener('keydown',event=>{
   const delta=event.key==='ArrowUp'?-24:event.key==='ArrowDown'?24:0;if(!delta)return;
   event.preventDefault();setHeight(id,el,(el.getBoundingClientRect?.().height??200)+delta);save();
  });
  resizer.addEventListener('dblclick',()=>{delete state.heights[id];applyHeight(id,el);save();});
 }
 const maxW=()=>{const w=window.innerWidth||1280;return Math.max(260,Math.min(w*0.6,w-420));};
 const applyWidth=()=>{if(typeof state.sideW==='number')layout.style.setProperty?.('--side-w',state.sideW+'px');else layout.style.removeProperty?.('--side-w');};
 const setWidth=(w:number)=>{state.sideW=Math.round(clamp(w,260,maxW()));applyWidth();};
 const sideWidth=()=>document.getElementById('side')?.getBoundingClientRect?.().width??state.sideW??360;
 let sideDrag=false,startX=0,startW=0;
 const sideStop=()=>{if(!sideDrag)return;sideDrag=false;sideResizer.classList.remove('is-dragging');save();};
 sideResizer.addEventListener('pointerdown',event=>{
  event.preventDefault();startX=event.clientX;startW=sideWidth();
  sideResizer.setPointerCapture?.(event.pointerId);sideDrag=true;sideResizer.classList.add('is-dragging');
 });
 // The side column grows to the left, so moving the pointer left makes it wider.
 sideResizer.addEventListener('pointermove',event=>{if(sideDrag)setWidth(startW-(event.clientX-startX));});
 sideResizer.addEventListener('pointerup',sideStop);
 sideResizer.addEventListener('pointercancel',sideStop);
 sideResizer.addEventListener('keydown',event=>{
  const delta=event.key==='ArrowLeft'?24:event.key==='ArrowRight'?-24:0;if(!delta)return;
  event.preventDefault();setWidth(sideWidth()+delta);save();
 });
 sideResizer.addEventListener('dblclick',()=>{delete state.sideW;applyWidth();save();});
 wireHeight(playResizer,'play');
 wireHeight(inspectionResizer,'inspection');
 for(const p of panes)paintPane(p);
 paintMap();
 applyHeight('play',playPanel);applyHeight('inspection',inspectionPanel);
 applyWidth();
}
