import type {PublicSnapshot} from '../src/shared/contracts.js';

const PAGE_MS=7000;
type Board=NonNullable<PublicSnapshot['leaderboard']>;
const byId=(id:string)=>document.getElementById(id)!;

function tableFor(page:Board['pages'][number],format:(value:number)=>string):HTMLElement {
 const wrap=document.createElement('div');wrap.className='wave-leaderboard-table-wrap';
 const valueTitle=page.key==='hd-healing'?'Здоровье':'Урон';
 const nameTitle=page.key==='td-damage'?'Владелец':'Игрок';
 const table=document.createElement('table');table.className='wave-leaderboard-table';
 const head=document.createElement('thead'),headRow=document.createElement('tr');
 for(const title of ['№',nameTitle,valueTitle]){const cell=document.createElement('th');cell.scope='col';cell.textContent=title;headRow.append(cell);}
 head.append(headRow);
 const body=document.createElement('tbody');
 page.entries.forEach((entry,index)=>{
  const row=document.createElement('tr');if(index===0)row.className='wave-leaderboard-leader';
  const rank=document.createElement('td');rank.className='wave-leaderboard-rank';rank.textContent=String(index+1);
  const name=document.createElement('th');name.scope='row';name.textContent=entry.playerName;
  const value=document.createElement('td');value.textContent=format(entry.value);
  row.append(rank,name,value);body.append(row);
 });
 table.append(head,body);wrap.append(table);return wrap;
}

export function createWaveLeaderboard(format:(value:number)=>string){
 const panel=byId('wave-leaderboard'),chip=byId('wave-leaderboard-chip'),wave=byId('wave-leaderboard-wave');
 const heading=byId('wave-leaderboard-title'),badge=byId('wave-leaderboard-badge'),body=byId('wave-leaderboard-body');
 const progress=byId('wave-leaderboard-progress'),timer=byId('wave-leaderboard-timer-fill') as HTMLElement;
 const back=byId('wave-leaderboard-back') as HTMLButtonElement,next=byId('wave-leaderboard-next') as HTMLButtonElement;
 let key='',board:Board|null=null,page=0,remaining=PAGE_MS,lastTick=0,open=false,tourComplete=false;
 const dismissed=new Set<string>();

 function draw():void {
  panel.hidden=!open;chip.hidden=!board||open||dismissed.has(key);
  if(!board||!open)return;
  const current=board.pages[page]!;
  wave.textContent='ВОЛНА '+board.wave;heading.textContent=current.title;
  badge.textContent=current.key==='td-damage'?'TD':'HD';
  progress.textContent=(page+1)+' / '+board.pages.length;
  back.disabled=page===0;back.hidden=board.pages.length===1;
  next.textContent=page+1===board.pages.length?'Готово':'Далее →';
  timer.style.width=(Math.max(0,Math.min(1,1-remaining/PAGE_MS))*100)+'%';
  chip.textContent='Волна '+board.wave+' · Итоги · Показать';
  body.replaceChildren(tableFor(current,format));
 }
 function minimize(focusChip=false):void {
  open=false;draw();if(focusChip&&!chip.hidden)chip.focus();
 }
 function dismiss():void {
  if(key)dismissed.add(key);open=false;draw();
 }
 function choosePage(index:number):void {
  if(!board)return;
  page=Math.max(0,Math.min(board.pages.length-1,index));remaining=PAGE_MS;
  tourComplete=false;lastTick=performance.now();draw();
 }

 (byId('wave-leaderboard-minimize') as HTMLButtonElement).addEventListener('click',()=>minimize(true));
 (byId('wave-leaderboard-close') as HTMLButtonElement).addEventListener('click',dismiss);
 chip.addEventListener('click',()=>{
  if(!board||dismissed.has(key))return;
  open=true;lastTick=performance.now();draw();panel.focus();
 });
 back.addEventListener('click',()=>choosePage(page-1));
 next.addEventListener('click',()=>{
  if(!board)return;
  if(page+1===board.pages.length){dismiss();return;}
  choosePage(page+1);
 });

 function update(snapshot:PublicSnapshot,now:number):void {
  const settled=snapshot.run.phase==='preparation'&&snapshot.leaderboard?.phaseId===snapshot.run.phaseId?snapshot.leaderboard:null;
  // Pages nobody scored on are skipped; a wave with no scores at all (e.g. a defeat before any tower was built) shows no result.
  const pages=settled?settled.pages.filter(entry=>entry.entries.length>0):[];
  const candidate=settled&&pages.length?{...settled,pages}:null;
  if(!candidate){if(board){board=null;key='';open=false;draw();}return;}
  const nextKey=candidate.waveId+'\0'+candidate.phaseId;
  if(nextKey===key){board=candidate;page=Math.min(page,pages.length-1);return;}
  key=nextKey;board=candidate;page=0;remaining=PAGE_MS;tourComplete=false;
  lastTick=now;open=!dismissed.has(key);draw();
 }
 function tick(now:number):void {
  if(!board||!open||tourComplete){lastTick=now;return;}
  remaining-=Math.max(0,now-lastTick);lastTick=now;
  timer.style.width=(Math.max(0,Math.min(1,1-remaining/PAGE_MS))*100)+'%';
  if(remaining>0)return;
  if(page+1<board.pages.length){page++;remaining=PAGE_MS;draw();return;}
  tourComplete=true;remaining=0;minimize();
 }
 return {update,tick};
}
