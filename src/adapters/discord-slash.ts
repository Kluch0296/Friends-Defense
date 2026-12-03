import {ApplicationCommandOptionType,ApplicationCommandType,ApplicationIntegrationType,InteractionContextType} from 'discord.js';
import type {ApplicationCommandDataResolvable} from 'discord.js';
import {parseCoordinate,CoordinateError} from '../shared/coordinates.js';
import {parseRussianCommand} from './command-parser.js';
import type {ParseError} from './command-parser.js';
import type {PlayerCommand} from '../shared/contracts.js';
type Option={name:string;description:string;required?:boolean;choices?:{name:string;value:string}[];maxLength?:number};
type Definition={name:string;description:string;options?:Option[];text:(values:Record<string,string>)=>string};
const cell:Option={name:'cell',description:'Клетка, например АБ23',required:true,maxLength:32};
const selector:Option={name:'selector',description:'ID героя, предмета или сумки либо клетка',maxLength:256};
const choice=(name:string,description:string,choices:[string,string][]):Option=>({name,description,required:true,choices:choices.map(([value,label])=>({name:label,value}))});
const basics:Definition[]=[['start','Войти в отряд','старт'],['leave','Выйти в начале следующего цикла','выйти'],['help','Показать команды и ограничения','помощь'],['status','Показать состояние героя','статус'],['inventory','Показать имущество и ресурсы','инвентарь'],['shop','Показать цены и доступность магазина','магазин'],['cancel','Отменить текущую задачу','отмена'],['mine','Добывать руду','руда']].map(([name,description,command])=>({name:name!,description:description!,text:()=> '!'+command}));
export const slashDefinitions:readonly Definition[]=[...basics,
 {name:'move',description:'Идти к клетке',options:[cell],text:v=>'!'+v.cell},
 {name:'anchor',description:'Назначить позицию обороны',options:[cell],text:v=>'!позиция '+v.cell},
 {name:'train',description:'Тренировать навык',options:[choice('skill','Навык',[['shooting','Стрельба'],['endurance','Выносливость'],['medicine','Медицина']])],text:v=>'!'+({shooting:'тир',endurance:'выносливость',medicine:'медицина'}[v.skill!]??'')},
 {name:'buy',description:'Купить предмет по ID каталога или несколько аптечек',options:[{name:'id',description:'ID из магазина',required:true,maxLength:256},{name:'quantity',description:'Количество аптечек',maxLength:16}],text:v=>'!купить '+v.id+(v.quantity?' '+v.quantity:'')},
 {name:'buy-ore',description:'Купить руду на рынке (по 4 монеты)',options:[{name:'quantity',description:'Количество руды, по умолчанию одна единица',maxLength:16}],text:v=>'!купить-руду'+(v.quantity?' '+v.quantity:'')},
 {name:'sell',description:'Продать руду на рынке (по 3 монеты)',options:[{name:'quantity',description:'Количество руды; без числа — вся руда',maxLength:16}],text:v=>'!продать руда'+(v.quantity?' '+v.quantity:'')},
 {name:'equip',description:'Экипировать собственный предмет',options:[{...selector,required:true}],text:v=>'!экипировать '+v.selector},
 {name:'weapon',description:'Выбрать своё оружие по типу или ID',options:[{...selector,required:true}],text:v=>'!оружие '+v.selector},
 {name:'tower',description:'Построить башню',options:[choice('kind','Тип башни',[['frost','Мороз'],['fire','Огонь'],['machinegun','Пулемёт'],['spikes','Шипы'],['trap','Ловушка'],['ballista','Баллиста'],['mortar','Мортира'],['arc','Тесла'],['beacon','Маяк'],['watchtower','Сторожевая башня']]),cell],text:v=>v.kind==='spikes'?'!шипы '+v.cell:v.kind==='trap'?'!ловушка '+v.cell:v.kind==='watchtower'?'!вышка '+v.cell:'!башня '+({frost:'мороз',fire:'огонь',machinegun:'пулемёт',ballista:'баллиста',mortar:'мортира',arc:'тесла',beacon:'маяк'}[v.kind!]??'')+' '+v.cell},
 {name:'upgrade',description:'Улучшить свою башню самого низкого уровня или башню в клетке',options:[{...cell,required:false}],text:v=>v.cell?'!улучшить '+v.cell:'!улучшить'},
 {name:'role',description:'Выбрать роль героя',options:[choice('role','Роль',[['defense','Оборона'],['attack','Атака'],['medic','Медик']])],text:v=>'!'+({defense:'оборона',attack:'атака',medic:'медик'}[v.role!]??'')},
 {name:'fort',description:'Построить укрепление',options:[choice('kind','Тип укрепления',[['barricade','Баррикада'],['sentry','Турель']]),cell],text:v=>'!укрепление '+({barricade:'баррикада',sentry:'турель'}[v.kind!]??'')+' '+v.cell},
 {name:'repair',description:'Починить всё на заставе или выбранную цель',options:[{name:'target',description:'стена, ядро либо клетка',maxLength:256}],text:v=>v.target?'!ремонт '+(v.target==='wall'?'стена':v.target==='core'?'ядро':v.target):'!ремонт'},
 ...(['revive','heal','pickup'] as const).map(name=>({name,description:{revive:'Помочь раненому герою',heal:'Лечить героя',pickup:'Подобрать сумку'}[name],options:[selector],text:(v:Record<string,string>)=>'!'+{revive:'помочь',heal:'лечить',pickup:'подобрать'}[name]+(v.selector?' '+v.selector:'')})),
 {name:'use',description:'Использовать аптечку на себя',options:[{...choice('item','Предмет',[['medkit','Аптечка']]),required:false}],text:()=> '!аптечка'},
 {name:'heal-self',description:'Применять аптечки на себя до полного здоровья',text:()=> '!лечиться'}
];
export function discordSlashCatalog():ApplicationCommandDataResolvable[] {return slashDefinitions.map(({name,description,options=[]})=>({name,description,type:ApplicationCommandType.ChatInput,contexts:[InteractionContextType.BotDM],integrationTypes:[ApplicationIntegrationType.GuildInstall],options:options.map(o=>({name:o.name,description:o.description,type:ApplicationCommandOptionType.String,required:o.required??false,...(o.choices?{choices:o.choices}:{}),...(o.maxLength?{maxLength:o.maxLength}:{})}))}));}
export function parseDiscordSlash(name:string,options:readonly {name:string;type:number;value?:unknown}[],width=36,height=26):PlayerCommand|ParseError {
 const refuse=():ParseError=>({code:'INVALID_COMMAND',message:'Некорректные параметры команды. /help — синтаксис. Прежняя задача сохранена.'});
 const definition=slashDefinitions.find(d=>d.name===name);if(!definition||!Array.isArray(options)||options.length>(definition.options?.length??0))return refuse();const values:Record<string,string>={};
 for(const option of options){const declared=definition.options?.find(o=>o.name===option.name);if(!declared||Object.hasOwn(values,option.name)||option.type!==ApplicationCommandOptionType.String||typeof option.value!=='string'||!option.value.trim()||[...option.value].length>(declared.maxLength??256)||declared.choices&&!declared.choices.some(c=>c.value===option.value))return refuse();values[option.name]=option.value;}
 if(definition.options?.some(o=>o.required&&!Object.hasOwn(values,o.name)))return refuse();
 if(name==='move'){try{return {type:'move',cell:parseCoordinate(values.cell!,width,height)};}catch(error){return {code:error instanceof CoordinateError?error.code:'INVALID_COORDINATE',message:'Клетка должна иметь вид АБ23 и находиться в пределах карты. Прежняя задача сохранена.'};}}
 return parseRussianCommand(definition.text(values),width,height);
}
export async function registerDiscordSlash(commands:{fetch():Promise<{values():Iterable<{name:string;equals(command:ApplicationCommandDataResolvable,enforceOptionOrder?:boolean):boolean}>}>;create(command:ApplicationCommandDataResolvable):Promise<unknown>}):Promise<number> {const existing=[...(await commands.fetch()).values()];let writes=0;for(const command of discordSlashCatalog()){const current=existing.find(e=>e.name===(command as {name:string}).name);if(current?.equals(command,true))continue;await commands.create(command);writes++;}return writes;}
