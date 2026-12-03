import type {PlayerCommand,Resources,ActionView} from '../shared/contracts.js';
import type {GameConfig} from '../domain/config.js';
import type {WorldState,PlayerRecord} from '../domain/state.js';
import type {PresentationPlan,RecordEntry} from './russian-presentation.js';
import {table} from './discord-table.js';
import type {Block} from './discord-table.js';
import {helpRank,helpWithMedkits,helpKey,helpPrice,helpTime,helpPhases,helpLegend,helpNotes,helpSyntaxLines} from './help-reference.js';

// Help as a rules table. Runtime helpers come in through `helpers` to avoid an import cycle; types only otherwise.
// The cell formulas, notes and order come from help-reference.ts, which the site's «Как играть» page uses too.
const LINE_MAX=600,ENTRY_MAX=1700;

export interface HelpHelpers {
 recordLines:(record:RecordEntry)=>string[];
 actionFields:(action:ActionView,w:WorldState,p:PlayerRecord|undefined,supported:ReadonlySet<PlayerCommand['type']>,config:GameConfig)=>string[];
 actionAvailability:(action:ActionView,w:WorldState,p:PlayerRecord|undefined,supported:ReadonlySet<PlayerCommand['type']>)=>string|null;
 reasons:Record<string,string>;
 costText:(value:Partial<Resources>)=>string;
}

// Joins entries with `sep` into lines that start with `prefix` and end with '.'; a line is closed before it would pass LINE_MAX.
// Null when one entry is too long for any line: the caller then falls back to the text lines.
function packed(prefix:string,entries:readonly string[],sep:string):string[]|null {
 if(!entries.length)return [];
 if(entries.some(entry=>entry.length>ENTRY_MAX))return null;
 const lines:string[]=[];let line=prefix+entries[0];
 for(const entry of entries.slice(1)){
  if((line+sep+entry+'.').length>LINE_MAX){lines.push(line+'.');line=prefix+entry;}
  else line+=sep+entry;
 }
 lines.push(line+'.');return lines;
}

export function planHelp(plan:PresentationPlan,w:WorldState,p:PlayerRecord|undefined,config:GameConfig,supported:ReadonlySet<PlayerCommand['type']>,helpers:HelpHelpers):void {
 for(const action of config.catalogs.actions)plan.records.push({category:'1-действие-'+String(helpRank(action.id)).padStart(2,'0'),id:action.id,fields:helpers.actionFields(action,w,p,supported,config)});

 plan.render=(records)=>{
  const syntaxLines=records.filter(record=>record.category.startsWith('0-')).map(record=>record.fields[0]??'');
  const actionRecords=records.filter(record=>record.category.startsWith('1-'));
  const actions=actionRecords.flatMap(record=>{const action=config.catalogs.actions.find(a=>a.id===record.id);return action?[action]:[];});
  if(!actions.length)return syntaxLines;
  const withMedkits=helpWithMedkits(actions),key=helpKey;
  const t=table({head:['Команда','Цена','Время','Фазы'],right:[1,2]},actions.map(a=>[key(a),helpPrice(a,withMedkits),helpTime(a,config),helpPhases(a)]));
  const fallback=()=>[...syntaxLines,...actionRecords.flatMap(helpers.recordLines)];
  if(t===null)return fallback();

  const notes:string[]=[];let oversize=false;
  const add=(prefix:string,entries:readonly string[],sep:string)=>{const lines=packed(prefix,entries,sep);if(lines===null)oversize=true;else notes.push(...lines);};
  notes.push(helpLegend(withMedkits));
  /* A page may not carry the syntax lines, so the notes check the full set. */for(const note of helpNotes(actions,helpSyntaxLines(config.limits),config))if('line' in note)notes.push(note.line);else add(note.prefix,note.entries,note.sep);
  const availability=new Map<string,string[]>();
  for(const a of actions){
   const code=helpers.actionAvailability(a,w,p,supported);
   const label=code===null?'Доступно по правилам':(helpers.reasons[code]??'Недоступно.').replace(/\.$/u,'');
   availability.set(label,[...(availability.get(label)??[]),key(a)]);
  }
  for(const [label,keys] of availability)add(label+': ',keys,', ');
  if(oversize)return fallback();
  const block:Block[]=[...syntaxLines,t,...notes];
  return block;
 };
}
