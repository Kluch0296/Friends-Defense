import type {GameConfig} from '../domain/config.js';
import type {WorldState,PlayerRecord} from '../domain/state.js';
import {safeReplyText} from './safe-reply-text.js';
import {table,plainName} from './discord-table.js';
import type {Block} from './discord-table.js';
import type {PresentationPlan,RecordEntry} from './russian-presentation.js';

type Item=WorldState['items'][number];
const prose=(text:string)=>safeReplyText(text.normalize('NFC'));
const slotLabel:Record<string,string>={weapon:'оружие',armor:'броня',gear:'снаряж.'};
const placeLabel:Record<string,string>={inventory:'инвентарь',rescued:'груз',storage:'хранилище',bag:'сумка',lost:'утрачено'};
const CHUNK=10;

// Builds the inventory reply as a monospace table per 10 items with copyable ids.
// Records keep their categories and ids; their fields are the text fallback used only when a table is too wide.
export function planInventory(plan:PresentationPlan,w:WorldState,p:PlayerRecord,config:GameConfig,link:string|null,helpers:{recordLines:(r:RecordEntry)=>string[];wornLines:(w:WorldState,p:PlayerRecord,config:GameConfig)=>string[]}):void {
 plan.header.push('**Инвентарь** · монеты '+p.resources.coins+' · руда '+p.resources.ore+' · аптечки '+p.resources.medkits,...helpers.wornLines(w,p,config));
 if(!plan.records.length)plan.header.push('Предметов нет.');
 plan.footer.push('Экипируйте предмет по названию, например `!экипировать автомат`. Если у вас несколько одинаковых, укажите его ID: `!экипировать itemId`.');
 if(link)plan.footer.push('Полный список опубликованных вещей: сайт → Участники → герой → Личное / Спасённое / На хранении. Утраченные вещи и сумки сюда не входят.');
 let numbers:Map<RecordEntry,number>|undefined;
 plan.render=records=>{
  numbers??=new Map(plan.records.map((record,index)=>[record,index+1]));
  const blocks:Block[]=[],equipped:string[]=[],kinds=new Set<string>();
  let starter=false,tabled=false;
  for(let at=0;at<records.length;at+=CHUNK){
   const chunk=records.slice(at,at+CHUNK);
   const found=chunk.flatMap(record=>{const item=w.items.find(i=>i.id===record.id);return item?[{record,item,n:numbers!.get(record)!}]:[];});
   const rows=found.map(({item,n})=>{
    const name=prose(config.gear.items.find(g=>g.id===item.catalogId)?.name??item.catalogId)+(item.starter?'*':'');
    const place=item.location.kind==='equipped'?slotLabel[item.location.slot]??'':placeLabel[item.location.kind]??item.location.kind;
    return [String(n),name,place,item.condition+'%'];
   });
   const t=found.length===chunk.length?table({head:['№','Предмет','Место','Сост'],right:[0,3]},rows):null;
   if(!t){blocks.push(...chunk.flatMap(helpers.recordLines));continue;}
   tabled=true;blocks.push(t);
   for(const {item,n} of found){
    const owner=w.players.find(x=>x.id===item.ownerId);
    const carrierId=item.location.kind==='rescued'?item.location.carrierId:null,carrier=carrierId?w.players.find(x=>x.id===carrierId):undefined;
    let line='№'+n+': `'+item.id+'`';
    if(item.ownerId!==p.id)line+=' — владелец ID `'+item.ownerId+'` · '+plainName(prose(owner?.name??item.ownerId))+' (чужой груз)';
    if(carrierId&&carrierId!==p.id)line+=' — несёт ID `'+carrierId+'` · '+plainName(prose(carrier?.name??carrierId))+' (см. «Спасённое» у этого героя)';
    blocks.push(line);
    if(item.starter)starter=true;
    if(item.location.kind==='equipped'){const label=slotLabel[item.location.slot]??'';if(label&&!equipped.includes(label))equipped.push(label);}
    else kinds.add(item.location.kind);
   }
  }
  if(tabled){
   const parts:string[]=[];
   if(equipped.length)parts.push(equipped.join(', ')+' — экипировано');
   if(kinds.has('rescued'))parts.push('груз — переносимый груз');
   if(kinds.has('bag'))parts.push('сумка — сумка на поле (недоступно в личном списке сайта)');
   if(kinds.has('lost'))parts.push('утрачено — утрачено (недоступно на сайте)');
   if(parts.length)blocks.push('Место: '+parts.join('; ')+'.');
   if(starter)blocks.push('* стартовый, цена продажи 0.');
   blocks.push('Владелец — вы, если не указано иное.');
  }
  return blocks;
 };
}
