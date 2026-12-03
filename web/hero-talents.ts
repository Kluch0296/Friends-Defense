import type {PlayerCommand,PlayerView,ScoutingView,TalentBranch,TalentCard,TalentDef} from '../src/shared/contracts.js';
import {TALENT_BRANCH_NAMES} from '../src/shared/contracts.js';
import type {EnemyKind} from '../src/shared/enemies.js';
import {ENEMY_NAME} from '../src/shared/enemies.js';
import {coordinateOf} from './inspector.js';

// 9.7 (D3-D6): the «Таланты» tab of the hero window. Points, respec, branches, mastery and the scouting report; repainted by the window.
const BRANCHES:TalentBranch[]=['scouting','combat','engineering','medicine','supply','squad'];
const RESPEC_CONFIRM_MS=4000;
export interface HeroTalents{paint(hero:PlayerView,defs:readonly TalentDef[],phase:string):void}

function node<K extends keyof HTMLElementTagNameMap>(tag:K,text?:string,className?:string):HTMLElementTagNameMap[K]{
 const el=document.createElement(tag);
 if(text!==undefined)el.textContent=text;
 if(className)el.className=className;
 return el;
}

// The scouting report as plain lines; the first line carries «от отряда» when a squad member shares it through Связист.
export function scoutingLines(view:ScoutingView):string[]{
 const names=(kinds:readonly EnemyKind[])=>kinds.map(kind=>ENEMY_NAME(kind)).join(', ');
 const lines:string[]=[];
 if(view.forecast){
  const forecast=view.forecast;
  lines.push(`Волна ${forecast.wave}: ${forecast.theme ?? 'тема неизвестна'}`+(forecast.kinds.length?' · '+names(forecast.kinds):''));
  if(forecast.leaders.length)lines.push('Военачальники: '+names(forecast.leaders));
 }
 if(view.composition)lines.push('Состав: '+(view.composition.length?view.composition.map(entry=>`${ENEMY_NAME(entry.kind)} ×${entry.count}`).join(', '):'нет врагов'));
 if(view.entrances)lines.push('Входы: '+view.entrances.map(entry=>`${coordinateOf(entry.cell)} — ${entry.count}`).join(', '));
 if(view.leaderDueGameMs!==null)lines.push(`Военачальник через ${Math.ceil(view.leaderDueGameMs/1000)} с`);
 if(view.shared&&lines.length)lines[0]+=' (от отряда)';
 return lines;
}

export function createHeroTalents(send:(command:PlayerCommand)=>void):HeroTalents|null{
 const root=document.getElementById('hero-talents');
 if(!root)return null;
 // The top row is built once, so the respec button keeps its identity (and focus) across repaints.
 const top=node('div',undefined,'hero-talents-top'),points=node('p',undefined,'talent-points'),respec=node('button',undefined,'talent-respec'),phaseLine=node('p','Таланты берут и пересобирают только в Подготовке.','talent-phase');
 respec.type='button';
 const body=node('div',undefined,'hero-talents-body');
 top.append(points,respec,phaseLine);
 root.replaceChildren(top,body);
 let last:{hero:PlayerView;defs:readonly TalentDef[];phase:string}|null=null,signature='',shownDefs:readonly TalentDef[]|null=null;
 let armed=false,armedCost=0,timer:number|undefined;
 let keyed=new Map<string,HTMLElement>();

 function disarm(){armed=false;if(timer!==undefined){window.clearTimeout(timer);timer=undefined;}}
 function updateTop(){
  if(!last)return;
  const {hero,phase}=last,talents=hero.talents,preparation=phase==='preparation',free=talents.respecCost===0;
  points.textContent=`◆ ${talents.points} свободно · заработано ${talents.earned}`;
  if(armed&&(!preparation||talents.taken.length===0||talents.respecCost!==armedCost))disarm();
  phaseLine.hidden=preparation;
  respec.hidden=!preparation;
  respec.textContent=armed?(free?'Подтвердить · бесплатно':`Подтвердить · ${talents.respecCost} монет`):(free?'Пересобрать · бесплатно':`Пересобрать · ${talents.respecCost} монет`);
  if(talents.taken.length===0)respec.setAttribute('aria-disabled','true');else respec.removeAttribute('aria-disabled');
 }
 // Two presses: the first arms the button for 4 s, the second sends the respec.
 respec.addEventListener('click',()=>{
  if(!last||last.phase!=='preparation'||respec.getAttribute('aria-disabled')==='true')return;
  if(!armed){
   armed=true;armedCost=last.hero.talents.respecCost;
   if(timer!==undefined)window.clearTimeout(timer);
   timer=window.setTimeout(()=>{timer=undefined;disarm();updateTop();},RESPEC_CONFIRM_MS);
   updateTop();
   return;
  }
  disarm();updateTop();
  send({type:'respec-talents'});
 });

 function talentCard(def:TalentDef,card:TalentCard|undefined,preparation:boolean):HTMLElement{
  const el=node('div',undefined,'talent-card'+(card?.taken?' is-taken':''));
  el.dataset.talentId=def.id;
  el.append(node('strong',def.name,'talent-name'),node('small',def.cost+' ◆','talent-cost'),node('p',def.effect,'talent-effect'));
  if(card?.taken)el.append(node('span','Взят','talent-state'));
  else if(card?.available&&preparation){
   const button=node('button',`Взять · ${def.cost} ◆`);
   button.type='button';button.setAttribute('aria-label',`Взять «${def.name}» · ${def.cost} ◆`);button.dataset.focusKey='take:'+def.id;keyed.set(button.dataset.focusKey,button);
   button.addEventListener('click',()=>send({type:'take-talent',talent:def.id}));
   el.append(button);
  }else if(card?.reason)el.append(node('p',card.reason,'talent-reason'));
  return el;
 }
 function masteryCard(def:TalentDef,card:TalentCard|undefined):HTMLElement{
  const el=node('div',undefined,'talent-card'+(card?.taken?' is-taken':''));
  el.dataset.talentId=def.id;
  el.append(node('strong',def.name,'talent-name'),node('p',def.effect,'talent-effect'));
  if(card?.taken)el.append(node('span','Действует','talent-state'));
  else if(card?.reason)el.append(node('p',card.reason,'talent-reason'));
  return el;
 }
 function paintBody(hero:PlayerView,defs:readonly TalentDef[],phase:string){
  const active=document.activeElement as HTMLElement|null,focusKey=active&&body.contains(active)?active.dataset.focusKey:undefined;
  keyed=new Map<string,HTMLElement>();
  const preparation=phase==='preparation',cards=new Map(hero.talents.cards.map(card=>[card.id,card] as const));
  const nodes:HTMLElement[]=[];
  if(hero.scouting){for(const line of scoutingLines(hero.scouting))nodes.push(node('p',line,'talent-scout'));}
  for(const branch of BRANCHES){
   const list=defs.filter(def=>def.branch===branch&&def.kind!=='mastery');
   if(!list.length)continue;
   const section=node('section',undefined,'talent-branch'),grid=node('div',undefined,'talent-grid');
   section.append(node('h3',TALENT_BRANCH_NAMES[branch]),grid);
   for(const def of list)grid.append(talentCard(def,cards.get(def.id),preparation));
   nodes.push(section);
  }
  const masteries=defs.filter(def=>def.kind==='mastery');
  if(masteries.length){
   const section=node('section',undefined,'talent-branch talent-mastery'),grid=node('div',undefined,'talent-grid');
   section.append(node('h3','Мастерство'),grid);
   for(const def of masteries)grid.append(masteryCard(def,cards.get(def.id)));
   nodes.push(section);
  }
  body.replaceChildren(...nodes);
  if(focusKey)keyed.get(focusKey)?.focus();
 }

 return {
  paint(hero,defs,phase){
   last={hero,defs,phase};
   updateTop();
   const next=JSON.stringify([hero.talents,hero.scouting??null,phase]);
   if(next===signature&&defs===shownDefs)return;
   signature=next;shownDefs=defs;
   paintBody(hero,defs,phase);
  },
 };
}
