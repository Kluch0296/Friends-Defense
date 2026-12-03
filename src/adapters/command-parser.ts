import {WEAPON_COMMAND_NAMES,ITEM_COMMAND_NAMES,type Cell,type PlayerCommand} from '../shared/contracts.js';
import {CoordinateError,parseCoordinate} from '../shared/coordinates.js';
import {isQueueableCommand,validatePlayerCommand} from '../shared/validation.js';
export interface ParseError {code:string;message:string}
const basic:Record<string,PlayerCommand>={
 'старт':{type:'join'},'выйти':{type:'leave'},'помощь':{type:'help'},'статус':{type:'status'},'инвентарь':{type:'inventory'},'магазин':{type:'shop'},'отмена':{type:'cancel'},
 'тир':{type:'train',skill:'shooting'},'выносливость':{type:'train',skill:'endurance'},'медицина':{type:'train',skill:'medicine'},'руда':{type:'mine'},'лечиться':{type:'self-heal-order'},
 'слезть':{type:'cancel'},'оборона':{type:'set-role',role:'defense'},'атака':{type:'set-role',role:'attack'},'медик':{type:'set-role',role:'medic'},'аптечка':{type:'use-consumable',catalogId:'medkit'},'рацион':{type:'use-consumable',catalogId:'medkit'},'таланты':{type:'talents'},'пересобрать':{type:'respec-talents'},'летопись':{type:'chronicle'},'разведка':{type:'scouting'}
};
const weapons:Record<string,string>=Object.fromEntries(Object.entries(WEAPON_COMMAND_NAMES).flatMap(([kind,name])=>[[kind,kind],[name,kind],[name.replaceAll('ё','е'),kind]]));
const itemIds:Record<string,string>=Object.fromEntries(Object.entries(ITEM_COMMAND_NAMES).map(([id,name])=>[name,id]));
const items:Record<string,string>={...weapons,...itemIds};
const towers:Record<string,'frost'|'fire'|'machinegun'|'watchtower'|'ballista'|'mortar'|'arc'|'beacon'>={'мороз':'frost','огонь':'fire','пулемёт':'machinegun','пулемет':'machinegun','вышка':'watchtower','баллиста':'ballista','мортира':'mortar','тесла':'arc','маяк':'beacon'};
const forts:Record<string,'barricade'|'sentry'>={'баррикада':'barricade','турель':'sentry'};
const invalid=():ParseError=>({code:'INVALID_COMMAND',message:'Некорректная команда. !помощь — синтаксис. Прежняя задача сохранена.'});
const opaque=(v:string)=>[...v].length<=256&&!/[\s\u0000-\u001f\u007f]/u.test(v);
const alias=(v:string)=>{const key=v.normalize('NFC').toLowerCase();return Object.hasOwn(weapons,key)?weapons[key]!:v;};
const itemAlias=(v:string)=>{const key=v.normalize('NFC').toLowerCase();return Object.hasOwn(items,key)?items[key]!:v;};
export function parseRussianCommand(text:string,width=36,height=26):PlayerCommand|ParseError {
 if(typeof text!=='string'||[...text].length>512)return {code:'INVALID_COMMAND',message:'Команда слишком длинная. Максимум 512 символов.'};
 const supplied=text.trim();if(!supplied.startsWith('!')||/[\u0000-\u001f\u007f]/u.test(supplied))return invalid();
 const queued=supplied.startsWith('!!');
 const [rawHead='',...args]=supplied.slice(queued?2:1).split(/\s+/u);const head=rawHead.normalize('NFC');
 const word=head.toLowerCase(),name=Object.hasOwn(towers,word)?'башня':Object.hasOwn(forts,word)?'укрепление':word;
 if(name!==word)args.unshift(word);
 const coordinate=(value:string)=>parseCoordinate(value,width,height);
 // Construction accepts one cell or a straight row or column with both endpoints included.
 const lineOf=(value:string):{cell:Cell;toCell?:Cell}|ParseError=>{
  const parts=value.split('-');if(parts.length!==2||!parts[0]||!parts[1])return {cell:coordinate(value)};
  const from=coordinate(parts[0]),to=coordinate(parts[1]);
  if(from.x===to.x&&from.y===to.y)return {cell:from};
  if(from.x!==to.x&&from.y!==to.y)return {code:'INVALID_COMMAND',message:'Ряд строится только по прямой: одна буква или одна цифра, например Р10-Р13 или К2-К24. Прежняя задача сохранена.'};
  return {cell:from,toCell:to};
 };
 let command:PlayerCommand;
 try {
 // `!аптечка` heals oneself; `!аптечка ID/клетка` is `!лечить` on an ally (medic only, enforced by the heal reducer). `!рацион` is the retired name of the same command.
 if(name==='аптечка'&&args.length){if(args.length>1||!opaque(args[0]!))return invalid();const value=args[0]!;command={type:'heal',selector:/^[а-яё]+[0-9]+$/iu.test(value.normalize('NFC'))?coordinate(value):value};}
 else if(Object.hasOwn(basic,name)){if(args.length)return invalid();command={...basic[name]!};}
 else if(/^[а-яё]+[0-9]+$/iu.test(head)){if(args.length)return invalid();command={type:'move',cell:coordinate(head)};}
 else if(name==='залезть'){if(args.length!==1)return invalid();command={type:'move',cell:coordinate(args[0]!)};}
 else if(name==='позиция'){if(args.length!==1)return invalid();command={type:'set-anchor',cell:coordinate(args[0]!)};}
 else if(name==='улучшить'){if(args.length>1)return invalid();command=args.length?{type:'upgrade-tower',cell:coordinate(args[0]!)}:{type:'upgrade-tower'};}
 else if(name==='купить'){
  const [item,count]=args;if(item===undefined||!opaque(item)||args.length>2||count!==undefined&&!/^[0-9]+$/u.test(count))return invalid();
  command={type:'buy',catalogId:itemAlias(item),...(count===undefined?{}:{quantity:Number(count)})};
 }
 else if(name==='купить-руду'){
  const [count]=args;if(args.length>1||count!==undefined&&!/^[0-9]+$/u.test(count))return invalid();
  command={type:'buy',resource:'ore',...(count===undefined?{}:{quantity:Number(count)})};
 }
 else if(name==='продать'){
  const [what,count]=args,resource=what?.normalize('NFC').toLowerCase();
  if(args.length<1||args.length>2||count!==undefined&&!/^[0-9]+$/u.test(count))return invalid();
  if(!['руда','руду','ore'].includes(resource!))return {code:'INVALID_COMMAND',message:'Продать можно только руду: `!продать руда 10`. Прежняя задача сохранена.'};
  command={type:'sell',resource:'ore',...(count===undefined?{}:{quantity:Number(count)})};
 }
 else if(name==='оружие'||name==='экипировать'){if(args.length!==1||!opaque(args[0]!))return invalid();command={type:'equip',selector:name==='оружие'?alias(args[0]!):itemAlias(args[0]!)};}
 else if(name==='башня'){if(args.length!==2||!Object.hasOwn(towers,args[0]!.normalize('NFC').toLowerCase()))return invalid();const line=lineOf(args[1]!);if('code' in line)return line;command={type:'build-tower',kind:towers[args[0]!.normalize('NFC').toLowerCase()]!,...line};}
 else if(name==='шипы'||name==='ловушка'){if(args.length!==1)return invalid();command={type:'build-tower',kind:name==='шипы'?'spikes':'trap',cell:coordinate(args[0]!)};}
 else if(name==='укрепление'){if(args.length!==2||!Object.hasOwn(forts,args[0]!.normalize('NFC').toLowerCase()))return invalid();const line=lineOf(args[1]!);if('code' in line)return line;command={type:'build-fort',kind:forts[args[0]!.normalize('NFC').toLowerCase()]!,...line};}
 else if(name==='ремонт'){
  if(args.length>1)return invalid();const value=args[0],target=value?.normalize('NFC').toLowerCase();
  command=value?{type:'repair',target:target==='стена'?'wall':target==='ядро'?'core':coordinate(value)}:{type:'repair'};
 }
 else if(name==='помочь'||name==='лечить'||name==='подобрать'){if(args.length>1)return invalid();const type=name==='помочь'?'revive':name==='лечить'?'heal':'pickup';if(!args.length)command={type};else {const value=args[0]!;if(!opaque(value))return invalid();command={type,selector:/^[а-яё]+[0-9]+$/iu.test(value.normalize('NFC'))?coordinate(value):value};}}
 else if(name==='использовать'){if(args.length!==1||!['аптечка','medkit','рацион','field-ration'].includes(args[0]!.normalize('NFC').toLowerCase()))return invalid();command={type:'use-consumable',catalogId:'medkit'};}
 else if(name==='взять'){const talent=args.join(' ');if(!args.length||[...talent].length>64||/[\u0000-\u001f\u007f]/u.test(talent))return invalid();command={type:'take-talent',talent};}
 else if(name==='титул'){const title=args.join(' ');if([...title].length>64||/[\u0000-\u001f\u007f]/u.test(title))return invalid();command={type:'set-title',title};}
 else return {code:'INVALID_COMMAND',message:'Неизвестная команда. !помощь — доступные команды.'};
 if(queued){
  if(!isQueueableCommand(command))return {code:'INVALID_COMMAND',message:'Для этой команды используйте один знак !.'};
  command={...command,queued:true};
 }
 return validatePlayerCommand(command,width,height)?command:invalid();
 } catch(e){const code=e instanceof CoordinateError?e.code:'INVALID_COORDINATE';return {code,message:code==='OUT_OF_BOUNDS'?'Клетка за пределами карты. Прежняя задача сохранена.':'Координата должна иметь вид АБ23. Прежняя задача сохранена.'};}
}
