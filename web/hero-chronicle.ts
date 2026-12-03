import type {ChronicleEntryView,PlayerCommand,PlayerView} from '../src/shared/contracts.js';

// 9.7 (D7): the «Летопись» tab of the hero window: the title choice and the achievement records (9.5 facts).
export interface HeroChronicle{paint(hero:PlayerView):void}

function node<K extends keyof HTMLElementTagNameMap>(tag:K,text?:string,className?:string):HTMLElementTagNameMap[K]{
 const el=document.createElement(tag);
 if(text!==undefined)el.textContent=text;
 if(className)el.className=className;
 return el;
}

function entryRow(entry:ChronicleEntryView):HTMLElement{
 const locked=entry.hidden&&entry.tier===0;
 const item=node('li',undefined,'chronicle-entry'+(entry.tier>0?' is-earned':'')),head=node('div',undefined,'chronicle-head');
 head.append(node('strong',locked?'???':entry.name,'chronicle-name'));
 if(entry.tiers>1&&entry.tier>0)head.append(node('span',`уровень ${entry.tier} из ${entry.tiers}`,'chronicle-tier'));
 item.append(head);
 if(!locked&&entry.progress!==null&&entry.target!==null){
  const bar=node('progress',undefined,'chronicle-bar');
  bar.max=entry.target;bar.value=entry.progress;
  item.append(bar,node('small',`${entry.progress}/${entry.target}`,'chronicle-progress'));
 }
 if(!locked&&entry.rewards.length)item.append(node('p',entry.rewards.join('; '),'chronicle-rewards'));
 return item;
}

export function createHeroChronicle(send:(command:PlayerCommand)=>void):HeroChronicle|null{
 const root=document.getElementById('hero-chronicle');
 if(!root)return null;
 const label=node('label',undefined,'chronicle-title'),select=node('select');
 label.textContent='Титул ';
 select.id='hero-title-select';
 label.append(select);
 const list=node('ol',undefined,'chronicle-list');
 root.replaceChildren(label,list);
 select.addEventListener('change',()=>send({type:'set-title',title:select.value||'нет'}));
 let titleSignature='',listSignature='';
 return {
  paint(hero){
   const titles=hero.chronicle.titles,titleKey=JSON.stringify(titles);
   // The options are rebuilt only when the list changes, so a choice in progress is not lost.
   if(titleKey!==titleSignature){
    titleSignature=titleKey;
    const none=node('option','Без титула');none.value='';
    select.replaceChildren(none,...titles.map(title=>{const option=node('option',title.name);option.value=title.name;return option;}));
   }
   if(document.activeElement!==select)select.value=hero.title&&titles.some(title=>title.name===hero.title)?hero.title:'';
   const entriesKey=JSON.stringify(hero.chronicle.entries);
   if(entriesKey===listSignature)return;
   listSignature=entriesKey;
   list.replaceChildren(...hero.chronicle.entries.map(entryRow));
  },
 };
}
