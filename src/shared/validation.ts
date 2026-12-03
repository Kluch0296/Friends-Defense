import type {Cell,Position,PlayerCommand,QueueablePlayerCommand,AdminOperation,CommandResult,PublicSnapshot,AdminSnapshot,ItemLocation,CustodyEntry,MapView,WaveLeaderboard} from './contracts.js';
import {SPEECH_MAX_CHARS} from './contracts.js';
import {BLAST_ECHO_DELAY_GAME_MS,MAX_SHOT_DELAY_GAME_MS,SHOT_DURATION} from './shot-animation.js';
import {WEAPON_COMMAND_NAMES} from './contracts.js';
import {ENEMY_KINDS} from './enemies.js';
export type SafeObjectArrayLimit=(path:readonly (string|number)[])=>number|undefined;
// Facts of one outermost synchronous validation: nodes proven safe under default array limits (with the greatest depth that passed),
// and roots checked with a limiter. Validators are pure predicates, so the facts cannot go stale before the scope ends.
let safeScope:Map<object,number>|null=null,limitedRoots:Map<SafeObjectArrayLimit,Set<object>>|null=null;
export function withSafeScope<T>(fn:()=>T):T{if(safeScope)return fn();safeScope=new Map();limitedRoots=new Map();try{return fn();}finally{safeScope=null;limitedRoots=null;}}
// -1 unsafe; 0 safe under default limits only; 1 safe, and a limiter supplied some array limit inside the subtree.
function walk(input:unknown,depth:number,limit:SafeObjectArrayLimit|undefined,path:(string|number)[]):number{
 if(depth>40)return -1;
 if(typeof input==='number')return Number.isFinite(input)?0:-1;
 if(input===null||typeof input==='boolean'||typeof input==='string')return 0;
 if(typeof input!=='object')return -1;
 if(!limit&&safeScope){const at=safeScope.get(input);if(at!==undefined&&depth<=at)return 0;}
 let custom=0;
 if(Array.isArray(input)){
  const own=limit?.(path.slice());if(own!==undefined)custom=1;const max=own??20000;
  if(input.length>max||Object.getPrototypeOf(input)!==Array.prototype||Reflect.ownKeys(input).length!==input.length+1)return -1;
  for(let i=0;i<input.length;i++){const d=Object.getOwnPropertyDescriptor(input,String(i));if(d===undefined||d.enumerable!==true||!Object.hasOwn(d,'value'))return -1;if(limit)path.push(i);const r=walk(d.value,depth+1,limit,path);if(limit)path.pop();if(r<0)return -1;custom|=r;}
 }else{
  if(Object.getPrototypeOf(input)!==Object.prototype)return -1;
  for(const k of Reflect.ownKeys(input)){const d=Object.getOwnPropertyDescriptor(input,k);if(typeof k!=='string'||['__proto__','constructor','prototype'].includes(k)||d===undefined||d.enumerable!==true||!Object.hasOwn(d,'value'))return -1;if(limit)path.push(k);const r=walk(d.value,depth+1,limit,path);if(limit)path.pop();if(r<0)return -1;custom|=r;}
 }
 if(custom===0&&safeScope){const at=safeScope.get(input);if(at===undefined||depth>at)safeScope.set(input,depth);}
 return custom;
}
export function safeObject(input:unknown,depth=0,arrayLimitForPath?:SafeObjectArrayLimit,path:readonly (string|number)[]=[]):boolean {try{
 if(depth===0&&arrayLimitForPath!==undefined&&path.length===0&&limitedRoots&&typeof input==='object'&&input!==null){
  let roots=limitedRoots.get(arrayLimitForPath);if(roots?.has(input))return true;
  const ok=walk(input,0,arrayLimitForPath,[])>=0;if(ok){if(!roots)limitedRoots.set(arrayLimitForPath,roots=new Set());roots.add(input);}return ok;
 }
 return walk(input,depth,arrayLimitForPath,arrayLimitForPath?[...path]:[])>=0;
 }catch{return false;}
}
// Code points as the iterator counts them: a surrogate pair is one, a lone surrogate is one.
function codePoints(s:string):number{let n=0;for(let i=0;i<s.length;i++){const c=s.charCodeAt(i);if(c>=0xd800&&c<=0xdbff&&i+1<s.length){const d=s.charCodeAt(i+1);if(d>=0xdc00&&d<=0xdfff)i++;}n++;}return n;}
export type Rule=(input:unknown)=>boolean;
export const integer=(min=0,max=Number.MAX_SAFE_INTEGER):Rule=>v=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=min&&v<=max;
export const finite=(min=0,max=Number.MAX_SAFE_INTEGER):Rule=>v=>typeof v==='number'&&Number.isFinite(v)&&v>=min&&v<=max;
export const string=(max=256,min=1):Rule=>v=>{if(typeof v!=='string')return false;const n=codePoints(v);return n>=min&&n<=max&&!/[\u0000-\u001f\u007f]/u.test(v);};
export const bool:Rule=v=>typeof v==='boolean';
export const oneOf=(...values:unknown[]):Rule=>v=>values.includes(v);
export const nullable=(rule:Rule):Rule=>v=>v===null||rule(v);
export const array=(rule:Rule,max=20000):Rule=>v=>Array.isArray(v)&&v.length<=max&&v.every(rule);
export const record=(rule:Rule,max=256):Rule=>v=>withSafeScope(()=>!!v&&typeof v==='object'&&!Array.isArray(v)&&safeObject(v)&&Object.keys(v).length<=max&&Object.values(v).every(rule));
export function exact(input:unknown,fields:Record<string,Rule>,optional:Record<string,Rule>={},arrayLimitForPath?:SafeObjectArrayLimit):boolean {return withSafeScope(()=>exactInScope(input,fields,optional,arrayLimitForPath));}
function exactInScope(input:unknown,fields:Record<string,Rule>,optional:Record<string,Rule>,arrayLimitForPath?:SafeObjectArrayLimit):boolean {
 if(!input||typeof input!=='object'||Array.isArray(input)||!safeObject(input,0,arrayLimitForPath))return false;
 const v=input as Record<string,unknown>;
 return Object.keys(v).every(k=>Object.hasOwn(fields,k)||Object.hasOwn(optional,k))&&Object.entries(fields).every(([k,rule])=>Object.hasOwn(v,k)&&rule(v[k]))&&Object.entries(optional).every(([k,rule])=>!Object.hasOwn(v,k)||rule(v[k]));
}
const obj=(fields:Record<string,Rule>,optional:Record<string,Rule>={}):Rule=>v=>exact(v,fields,optional);
const id=string(),text:Rule=v=>typeof v==='string'&&[...v].length<=4096&&!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(v),nat=integer(),positive=integer(1),num=finite(),ratio=finite(0,1);
const role=oneOf('defense','attack','medic'),life=oneOf('alive','wounded','hospitalized'),phase=oneOf('preparation','td-build','td-assault','hero-defense'),skill=oneOf('shooting','endurance','medicine'),tower=oneOf('frost','fire','machinegun','spikes','trap','watchtower','ballista','mortar','arc','beacon'),fort=oneOf('barricade','sentry'),enemy=oneOf(...ENEMY_KINDS),weapon=oneOf(...Object.keys(WEAPON_COMMAND_NAMES));
export const resources:Rule=obj({coins:nat,ore:nat,medkits:nat});
export function isCell(input:unknown,width=64,height=64):input is Cell {return exact(input,{x:integer(0,width-1),y:integer(0,height-1)});}
export function isPosition(input:unknown,width=64,height=64):input is Position {return exact(input,{x:v=>finite()(v)&&(v as number)<width,y:v=>finite()(v)&&(v as number)<height});}
const cell:Rule=v=>isCell(v),position:Rule=v=>isPosition(v);
const partialResources=obj({}, {coins:nat,ore:nat,medkits:nat});
// Epic 9 ticket 3: a talent catalog row; a condition is exactly one of four shapes.
const TALENT_BRANCHES=['scouting','combat','engineering','medicine','supply','squad'] as const;
const talentCondition:Rule=v=>exact(v,{kind:oneOf('level'),level:integer(1,20)})||exact(v,{kind:oneOf('skill'),skill:oneOf('shooting','endurance','medicine','construction'),rank:integer(1,20)})||exact(v,{kind:oneOf('talent'),id:string(64)})||exact(v,{kind:oneOf('achievement'),id:string(64),name:string(64)});
// Epic 9 ticket 4: a mastery entry costs 0 and has exactly one skill condition and no aura; a purchasable talent costs 1..3.
export const talentRule:Rule=v=>{
 if(!exact(v,{id:string(64),name:string(64),branch:oneOf(...TALENT_BRANCHES),cost:integer(0,3),requires:array(talentCondition,8),effect:string(256),squadAura:nullable(string(64)),enabled:bool},{kind:oneOf('mastery')}))return false;
 const t=v as {cost:number;requires:{kind:string}[];squadAura:unknown;kind?:string};
 return t.kind==='mastery'?t.cost===0&&t.requires.length===1&&t.requires[0]!.kind==='skill'&&t.squadAura===null:t.cost>=1;
};
export const PLAYER_COMMAND_TYPES=['join','leave','help','status','inventory','shop','move','set-anchor','cancel','attack-enemy','train','mine','buy','equip','build-tower','upgrade-tower','set-role','build-fort','dismantle-fort','repair','revive','heal','use-consumable','self-heal-order','pickup','sell','talents','take-talent','respec-talents','chronicle','set-title','scouting'] as const;
const IMMEDIATE_ONLY_COMMANDS=new Set<PlayerCommand['type']>(['join','leave','help','status','inventory','shop','cancel','attack-enemy','talents','take-talent','respec-talents','chronicle','set-title','scouting']);
export const isQueueableCommand=(command:PlayerCommand):command is QueueablePlayerCommand=>!IMMEDIATE_ONLY_COMMANDS.has(command.type);
export const isCampCommand=(command:PlayerCommand):command is Extract<QueueablePlayerCommand,{type:'train'|'mine'}>=>command.type==='train'||command.type==='mine';
export const MAX_QUEUED_FINITE_COMMANDS=32;

export function isPlayerCommandQueue(input:unknown,width:number,height:number):input is QueueablePlayerCommand[] {
 if(!Array.isArray(input)||!input.length||input.length>MAX_QUEUED_FINITE_COMMANDS+1)return false;
 return input.every((command:unknown,index)=>validatePlayerCommand(command,width,height)&&command.queued===undefined&&isQueueableCommand(command)
  &&(isCampCommand(command)?index===input.length-1:index<MAX_QUEUED_FINITE_COMMANDS));
}

// run28 C1: a line build runs along one column or one row, between two different cells.
const sameRow=(a:Cell,b:Cell):boolean=>(a.x===b.x||a.y===b.y)&&!(a.x===b.x&&a.y===b.y);
// Mass build (web «Массовая постройка»): an optional cells list of 2..64 distinct cells, first one equal to cell, and no toCell with it.
const cellsOf=(c:Record<string,unknown>,at:(v:unknown)=>boolean):boolean=>{const list=c.cells;if(list===undefined)return true;if(!Array.isArray(list)||list.length<2||list.length>64||!list.every(at))return false;const first=list[0] as Cell,cell=c.cell as Cell;const keys=new Set(list.map(v=>(v as Cell).x+','+(v as Cell).y));return keys.size===list.length&&first.x===cell.x&&first.y===cell.y&&c.toCell===undefined;};
export function validatePlayerCommand(input:unknown,width=64,height=64):input is PlayerCommand {
 const c=input as Record<string,unknown>;if(!safeObject(input)||!c||typeof c!=='object')return false;const at:Rule=v=>isCell(v,width,height),select:Rule=v=>id(v)||at(v);const type=(t:string)=>({type:oneOf(t)});
 if(Object.hasOwn(c,'queued')){
  const {queued,...command}=c;
  return queued===true&&validatePlayerCommand(command,width,height)&&isQueueableCommand(command);
 }
 switch(c.type){
 case 'join':return exact(c,type('join'),{displayName:v=>string(64)(v)&&(v as string).trim().length>0});
 case 'leave':case 'help':case 'status':case 'inventory':case 'shop':case 'cancel':case 'mine':case 'self-heal-order':return exact(c,type(c.type));
 case 'move':case 'set-anchor':return exact(c,{...type(c.type),cell:at});
 case 'attack-enemy':return exact(c,{...type(c.type),enemyId:id});
 case 'upgrade-tower':return exact(c,type(c.type),{cell:at,cells:v=>Array.isArray(v)})&&(c.cells===undefined||c.cell!==undefined)&&cellsOf(c,at);
 case 'train':return exact(c,{...type(c.type),skill});
 case 'buy':return exact(c,{...type(c.type),catalogId:id},{quantity:positive})||exact(c,{...type(c.type),resource:oneOf('ore')},{quantity:positive});
 case 'sell':return exact(c,{...type(c.type),resource:oneOf('ore')},{quantity:positive});
 case 'use-consumable':return exact(c,{...type(c.type),catalogId:id});
 case 'equip':return exact(c,{...type(c.type),selector:id});
 case 'build-tower':return exact(c,{...type(c.type),kind:tower,cell:at},{toCell:at,cells:v=>Array.isArray(v)})&&(c.toCell===undefined||sameRow(c.cell as Cell,c.toCell as Cell))&&cellsOf(c,at);
 case 'set-role':return exact(c,{...type(c.type),role});
 case 'build-fort':return exact(c,{...type(c.type),kind:fort,cell:at},{toCell:at,cells:v=>Array.isArray(v)})&&(c.toCell===undefined||sameRow(c.cell as Cell,c.toCell as Cell))&&cellsOf(c,at);
 case 'dismantle-fort':return exact(c,{...type(c.type),cell:at,fortId:id});
 case 'repair':return exact(c,type(c.type),{target:v=>oneOf('wall','core')(v)||at(v)});
 case 'revive':case 'heal':case 'pickup':return exact(c,type(c.type),{selector:select});
 case 'talents':case 'respec-talents':case 'chronicle':case 'scouting':return exact(c,type(c.type));
 case 'take-talent':return exact(c,{...type(c.type),talent:string(64)});
 case 'set-title':return exact(c,{...type(c.type),title:string(64,0)});
 default:return false;
 }
}
export const DIFFICULTY_FIELDS=['baseBudget','waveGrowth','activeWeight','passiveWeight','woundedWeight','powerMin','powerMax','growthCap','enemyHpGrowth','enemyDamageGrowth','enemySpeedGrowth'] as const;
export const isDifficultyPatch:Rule=v=>exact(v,{},Object.fromEntries(DIFFICULTY_FIELDS.map(k=>[k,k==='baseBudget'?integer(1,10000):k==='growthCap'?finite(1,10):finite(0,10000)])))&&Object.keys(v as object).length>0;
export function validateAdminOperation(input:unknown,width=64,height=64):input is AdminOperation {
 const c=input as Record<string,unknown>;if(!safeObject(input)||!c||typeof c!=='object')return false;const at:Rule=v=>isCell(v,width,height);const t={type:oneOf(c.type)},p={...t,playerId:id};
 switch(c.type){
 case 'admin-time':return exact(c,t,{paused:bool,speed:oneOf(1,2,5)})&&Object.keys(c).length>1;
 case 'admin-test-mode':return exact(c,{...t,enabled:bool});
 case 'admin-phase':return exact(c,{...t,action:oneOf('preparation','td','hero','finish','next-wave')});
 case 'admin-run':return exact(c,{...t,action:oneOf('restart','win','lose')});
 case 'admin-player-teleport':return exact(c,{...p,cell:at});
 case 'admin-player-stats':return exact(c,{...p,patch:v=>exact(v,{}, {level:integer(1,20),xp:integer(0,1000000000),maxHp:integer(1,1000000),shooting:integer(0,20),endurance:integer(0,20),medicine:integer(0,20),construction:integer(0,20)})&&Object.keys(v as object).length>0});
 case 'admin-player-resources':return exact(c,{...p,delta:v=>exact(v,{}, {coins:integer(-1000000000,1000000000),ore:integer(-1000000000,1000000000),medkits:integer(-1000000000,1000000000)})&&Object.keys(v as object).length>0});
 case 'admin-player-heal':return exact(c,p,{hp:integer(1,1000000)});
 case 'admin-player-revive':case 'admin-player-wound':case 'admin-player-hospital':case 'admin-player-discharge':case 'admin-test-redrop':return exact(c,p);
 case 'admin-player-role':return exact(c,{...p,role});
 case 'admin-player-activity':return exact(c,{...p,mode:oneOf('active','auto-passive','manual-passive')});
 case 'admin-hospital-duration':return exact(c,{...t,seconds:integer(1,86400),applyToCurrent:bool});
 case 'admin-enemy-spawn':return exact(c,{...t,kind:enemy,count:integer(1,100)},{cell:at,routeId:id});
 case 'admin-enemy-remove':return exact(c,{...t,enemyId:id});
 case 'admin-test-attack':return exact(c,{...t,scenario:oneOf('wall','core','player'),kind:enemy,count:integer(1,100)},{playerId:id})&&(c.scenario!=='player'||id(c.playerId));
 case 'admin-map-regenerate':return exact(c,t,{seed:id});
 case 'admin-tower-create':return exact(c,{...t,kind:tower,cell:at,ownerId:id,level:integer(1,3)},{bypassCost:bool});
 case 'admin-tower-remove':return exact(c,{...t,towerId:id});
 case 'admin-tower-level':return exact(c,{...t,towerId:id,level:integer(1,3)},{bypassCost:bool});
 case 'admin-hull-health':return exact(c,{...t,target:oneOf('wall','core'),hp:integer(0,1000000)});
 case 'admin-fort-create':return exact(c,{...t,kind:fort,cell:at,ownerId:id},{bypassCost:bool});
 case 'admin-fort-remove':return exact(c,{...t,fortId:id});
case 'admin-difficulty':return exact(c,{...t,scope:oneOf('next-wave','test-current'),patch:isDifficultyPatch});
 case 'admin-bag-create':return exact(c,{...t,ownerId:id,cell:at,catalogIds:array(id,100)})&&(c.catalogIds as unknown[]).length>0;
 case 'admin-bag-move':return exact(c,{...t,bagId:id,cell:at});
 case 'admin-item-return':return exact(c,{...t,itemId:id});
 case 'admin-scenario':return exact(c,{...t,scenario:oneOf('solo-defense','ten-players','revive','gear-rescue','defeat')});
 default:return false;
 }
}
export function validateCommandContext(input:unknown):boolean {
 const c=input as Record<string,unknown>;if(!safeObject(input)||!c||typeof c!=='object')return false;
 const fields={kind:oneOf(c.kind),actorId:id,commandId:id,receivedWallMs:nat};
 if(c.kind==='admin')return exact(c,{...fields,actorId:oneOf('admin')},{expected:obj({mapId:id,phaseId:id})})&&typeof c.commandId==='string'&&c.commandId.startsWith('admin:');
 if(c.kind==='discord'||c.kind==='simulator')return exact(c,fields)&&typeof c.commandId==='string'&&c.commandId.startsWith(c.kind==='discord'?'discord:':'sim:')&&(c.kind!=='simulator'||typeof c.actorId==='string'&&c.actorId.startsWith('sim:'));
 if(c.kind==='web')return exact(c,fields)&&typeof c.commandId==='string'&&c.commandId.startsWith('web:')&&typeof c.actorId==='string'&&/^[0-9]{1,32}$/.test(c.actorId);
 return false;
}
export function validateAdminEnvelope(input:unknown,width=64,height=64):boolean {return exact(input,{requestId:id,operation:v=>validateAdminOperation(v,width,height)},{expected:obj({mapId:id,phaseId:id})});}
export function isCommandResult(input:unknown):input is CommandResult {return exact(input,{ok:bool,code:string(64),message:text,commandId:id,snapshotSessionEpoch:id,snapshotSeq:positive},{data:obj({}, {playerId:id,itemId:id,entityId:id,targets:array(obj({id,name:string(64)}),250),remainingWallMs:nat,required:partialResources,available:partialResources,textPages:array(v=>typeof v==='string'&&[...v].length<=1900&&!/[\u0000-\u0009\u000b-\u001f\u007f]/u.test(v),100)})});}
export function isItemLocation(input:unknown):input is ItemLocation {
 const l=input as Record<string,unknown>;if(!safeObject(input)||!l||typeof l!=='object')return false;
 switch(l.kind){case 'inventory':case 'storage':return exact(l,{kind:oneOf(l.kind),playerId:id});case 'equipped':return exact(l,{kind:oneOf(l.kind),playerId:id,slot:oneOf('weapon','armor','gear')});case 'bag':return exact(l,{kind:oneOf(l.kind),bagId:id,battleId:id});case 'rescued':return exact(l,{kind:oneOf(l.kind),carrierId:id,battleId:id});case 'lost':return exact(l,{kind:oneOf(l.kind),eventId:id});default:return false;}
}
export function isCustodyEntry(input:unknown):input is CustodyEntry {return exact(input,{id,itemId:id,ownerId:id,from:nullable(isItemLocation),to:isItemLocation,actorId:id,cause:id,gameMs:nat,wallMs:nat});}
const item=obj({id,ownerId:id,ownerName:string(64),catalogId:id,name:string(256),category:oneOf('weapon','armor','gear','consumable'),condition:finite(0,100),equipped:bool,usable:bool,starter:bool});
const task=obj({id,kind:oneOf('move','train','mine','build','upgrade','fortify','dismantle','repair','revive','heal'),targetCell:nullable(cell),targetId:nullable(id),startedGameMs:nat,dueGameMs:nullable(nat),progress:ratio});
const skills=obj({shooting:integer(0,20),endurance:integer(0,20),medicine:integer(0,20),construction:integer(0,20)});
const effect=obj({kind:oneOf('frost-slow','burn','splash','snare','pierce','chain','aura-damage','aura-rate','cleanse'),magnitude:num,durationGameMs:nat,radiusCells:nullable(num)});
export const actionRule=obj({id,commandType:oneOf(...PLAYER_COMMAND_TYPES),name:string(256),syntax:string(512),phases:array(phase,4),lifeStates:array(life,3),cost:resources,durationGameMs:nullable(positive),cooldownGameMs:nat,remainingCooldownGameMs:nat,output:obj({resources,xp:nat,skillRanks:obj({}, {shooting:integer(0,20),endurance:integer(0,20),medicine:integer(0,20)})}),interactionRangeCells:nullable(num),requiredLevel:integer(1,20),requiredUnlock:nullable(id),maxLevel:nullable(positive),maxPerWave:nullable(positive),restoreHp:nullable(num),restoreHpRatio:nullable(ratio),available:bool,unavailableCode:nullable(id),targets:array(obj({id,name:string(256),cost:resources,durationGameMs:nullable(positive),available:bool,unavailableCode:nullable(id)}),250)});
const hullFields={id,mapId:id,cell,hp:num,maxHp:finite(1)};
const hull:Rule=v=>exact(v,hullFields)&&(v as {hp:number;maxHp:number}).hp<=(v as {maxHp:number}).maxHp;
const player=obj({id,name:string(64),level:integer(1,20),xp:nat,nextLevelXp:nat,skills,unlocks:array(id,100),achievements:array(id,100),actions:array(actionRule,100),joined:bool,deployed:bool,activity:oneOf('active','auto-passive','manual-passive'),lifeState:life,recoveryReady:bool,hp:num,maxHp:finite(1),position:nullable(position),motionEpoch:nat,anchor:nullable(cell),defenseAnchor:nullable(cell),role,task:nullable(task),weapon:nullable(item),inventory:array(item,1000),rescuedItems:array(item,1000),storedItems:array(item,1000),combat:obj({weaponKind:nullable(weapon),damage:num,rangeCells:num,intervalGameMs:nat,maxTargets:nat,speedCellsPerGameSecond:num,incomingDamageMultiplier:ratio}),resources,bleedRemainingGameMs:nullable(nat),hospitalRemainingWallMs:nullable(nat),reviveCountThisWave:nat,talents:obj({points:nat,earned:nat,taken:array(id,64),respecs:nat,respecCost:nat,cards:array(obj({id,taken:bool,available:bool,reason:nullable(text)}),64)}),title:nullable(string(64)),chronicle:obj({entries:array(obj({id,name:string(64),hidden:bool,tier:nat,tiers:positive,progress:nullable(nat),target:nullable(nat),rewards:array(string(128),16)}),32),titles:array(obj({id,name:string(64)}),32)})},{synthetic:bool,queuedCommands:positive,speech:obj({id,text:string(SPEECH_MAX_CHARS)}),scouting:obj({forecast:nullable(obj({wave:positive,theme:nullable(string(64)),kinds:array(enemy,3),leaders:array(enemy,16)})),composition:nullable(array(obj({kind:enemy,count:positive}),64)),entrances:nullable(array(obj({routeId:id,cell,count:positive}),16)),leaderDueGameMs:nullable(nat),shared:bool})});
const enemyRule=obj({id,kind:enemy,position,hp:num,maxHp:finite(1),routeId:nullable(id),damage:num,speedCellsPerGameSecond:num,attackIntervalGameMs:positive,attackRangeCells:num,resistances:array(obj({kind:oneOf('ballistic-damage','frost-damage','frost-slow','fire-damage'),reductionRatio:ratio}),4),routeProgress:nullable(num),targetId:nullable(id),effects:array(obj({kind:oneOf('slow','burn','bleed'),magnitude:num,remainingGameMs:nat}),200)},{shield:finite(0),maxShield:finite(0),buff:obj({speed:finite(0,10),damage:finite(0,10),armor:ratio}),reborn:bool,summonerId:id,summoned:nat,summonDueGameMs:nat});
const towerRule=obj({id,ownerId:id,kind:tower,cell,level:integer(1,3),range:num,damage:num,intervalGameMs:positive,constructionRemainingGameMs:nullable(nat),upgradeRemainingGameMs:nullable(nat),effects:array(effect,10),nextUpgrade:nullable(obj({level:integer(1,3),cost:resources,durationGameMs:positive,available:bool,unavailableCode:nullable(id)}))},{occupantId:id,suppression:obj({jammed:bool,damage:finite(0,1),rate:finite(0,1)})});
const fortRule:Rule=v=>exact(v,{...hullFields,ownerId:id,kind:fort,level:positive,damage:nullable(num),rangeCells:nullable(num),intervalGameMs:nullable(positive)},{buildCost:resources})&&(v as {hp:number;maxHp:number}).hp<=(v as {maxHp:number}).maxHp;
const bag=obj({id,ownerId:id,ownerName:string(64),cell,battleId:id,items:array(item,1000),pickupAvailable:bool});
export function isMapView(input:unknown):input is MapView {
 if(!exact(input,{id,kind:oneOf('camp','td','outpost'),width:integer(12,64),height:integer(12,64),seed:nullable(id),generatorVersion:positive,fingerprint:id,terrain:array(oneOf('grass','dirt','stone','water','road','blocked'),4096),walkable:array(cell,4096),buildable:array(cell,4096),fortSlots:array(cell,4096),entryCells:array(cell,4096),routes:array(obj({id,cells:array(cell,4096),spawn:cell,finish:cell}),3),stations:array(obj({kind:oneOf('range','endurance','medicine','ore','shop'),cell},{spots:array(cell,64),area:rectRule}),5)},{generation:obj({attempts:integer(1,32),fallbackReason:oneOf('invalid-candidates','repeated-layout','mixed',null)}),buildings:array(obj({kind:oneOf('core','house','hospital','shop','mine','range','camp','tree','well','market'),rect:rectRule,variant:integer(0,15)}),256),layout:obj({wallColumn:nat,core:rectRule,spawnColumn:nat})}))return false;
 const m=input as MapView;if(!(m.terrain.length===m.width*m.height&&[...m.walkable,...m.buildable,...m.fortSlots,...m.entryCells,...m.routes.flatMap(r=>[...r.cells,r.spawn,r.finish]),...m.stations.flatMap(s=>[s.cell,...(s.spots??[])])].every(c=>isCell(c,m.width,m.height))))return false;
 return m.stations.every(s=>!s.area||rectInside(s.area,m.width,m.height))&&(m.buildings??[]).every(b=>rectInside(b.rect,m.width,m.height))&&(!m.layout||rectInside(m.layout.core,m.width,m.height)&&m.layout.wallColumn<m.width&&m.layout.spawnColumn<m.width);
}
const stats=obj({tdKilled:nat,tdLeaked:nat,hdKilled:nat,adminResolved:nat,damage:num,healing:num,revives:nat,gearReturned:nat,gearLost:nat,rewards:record(nat,2500),teamReserve:nat});
const difficulty=obj({lockedWaveId:nullable(id),rawBudget:nat,lockedBudget:nat,previousBudget:nat,active:nat,passive:nat,living:nat,wounded:nat,hospitalized:nat,deployable:nat,effectivePlayers:num,defensePower:num,powerFactor:num,capReason:nullable(id),coefficients:record(num),composition:array(obj({kind:enemy,count:nat,threatCost:positive}),ENEMY_KINDS.length)},{pendingCoefficients:v=>v===null||isDifficultyPatch(v)});
export const isMapPoint=(input:unknown,width=64,height=64):input is Position=>exact(input,{x:finite(0,width),y:finite(0,height)});
const shotAnimation=obj({style:oneOf(...Object.keys(SHOT_DURATION)),impactGameMs:nat,aims:array(obj({id,position}),3)},{beamEnd:v=>isMapPoint(v),blast:obj({at:v=>isMapPoint(v),radiusCells:finite(Number.MIN_VALUE,10)})});
const event:Rule=v=>exact(v,{id,gameMs:nat,wallMs:nat,mapId:nullable(id),phaseId:nullable(id),kind:oneOf('phase','build','shot','hit','kill','heal','wound','revive','hospital','bag-drop','bag-pickup','gear-return','victory','defeat','pause','achievement'),sourceId:nullable(id),targetId:nullable(id),position:nullable(position),amount:nullable(num),text,style:nullable(id)},{shot:shotAnimation})&&validShotEvent(v as PublicSnapshot['events'][number])&&((v as {position:unknown;mapId:unknown;phaseId:unknown}).position===null||((v as {mapId:unknown}).mapId!==null&&(v as {phaseId:unknown}).phaseId!==null))&&(((v as {mapId:unknown}).mapId===null)===((v as {phaseId:unknown}).phaseId===null));
export const catalogsRule=obj({shop:array(obj({id,name:string(256),category:id,cost:resources,requiredLevel:integer(1,20),requiredUnlock:nullable(id),description:text},{requiredSkill:obj({skill,rank:integer(1,20)})}),1000),towers:array(obj({kind:tower,name:string(256),cost:resources,buildDurationGameMs:positive,maxLevel:integer(1,3),description:text,levels:array(obj({level:integer(1,3),upgradeCost:nullable(resources),upgradeDurationGameMs:nullable(positive),damage:num,rangeCells:num,intervalGameMs:positive,effects:array(effect,10)}),3)},{requiredSkill:obj({skill:oneOf('shooting','endurance','medicine','construction'),rank:integer(1,20)})}),10),weapons:array(obj({kind:weapon,name:string(256),damage:num,range:num,intervalGameMs:positive,maxTargets:positive}),Object.keys(WEAPON_COMMAND_NAMES).length),forts:array(obj({kind:fort,name:string(256),cost:resources,durationGameMs:positive,maxHp:finite(1),damage:nullable(num),rangeCells:nullable(num),intervalGameMs:nullable(positive),description:text}),2),actions:array(actionRule,100),coordinateAlphabet:oneOf('АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ')},{talents:array(talentRule,64)});
const rectRule=obj({x:nat,y:nat,width:positive,height:positive});
const rectInside=(r:{x:number;y:number;width:number;height:number},w:number,h:number)=>r.x+r.width<=w&&r.y+r.height<=h;
function validShotEvent(e:PublicSnapshot['events'][number]):boolean {
 const shot=e.shot;
 if(!shot)return true;
 if(e.kind!=='shot'||e.position===null||e.sourceId===null||(shot.style==='railgun')!==(shot.beamEnd!==undefined)||shot.impactGameMs<=e.gameMs||shot.impactGameMs%50!==0)return false;
 // A mortar echo is published when it is queued: no aims and no target, the event stands on the fixed blast point, and it lands up to a second later.
 if(shot.blast)return shot.style==='mortar'&&shot.aims.length===0&&e.targetId===null&&e.position.x===shot.blast.at.x&&e.position.y===shot.blast.at.y&&shot.impactGameMs-e.gameMs<=BLAST_ECHO_DELAY_GAME_MS;
 return shot.aims.length>0&&shot.aims[0]!.id===e.targetId&&shot.impactGameMs-e.gameMs<=MAX_SHOT_DELAY_GAME_MS;
}
const leaderboardPage=(v:unknown)=>obj({key:oneOf('td-damage','hd-damage','hd-taken','hd-healing'),title:string(80),entries:array(x=>obj({playerId:id,playerName:string(64),value:finite(Number.MIN_VALUE,Number.MAX_SAFE_INTEGER)})(x),10000)})(v);
export function isWaveLeaderboard(v:unknown):v is WaveLeaderboard {
 if(!obj({waveId:id,wave:positive,phaseId:id,pages:array(leaderboardPage,4)})(v))return false;
 const board=v as WaveLeaderboard,keys=board.pages.map(p=>p.key);
 return (keys.length===1&&keys[0]==='td-damage'||keys.length===4&&keys.join(',')==='td-damage,hd-damage,hd-taken,hd-healing')&&board.pages.every(p=>new Set(p.entries.map(e=>e.playerId)).size===p.entries.length&&p.entries.every((e,i)=>e.value>0&&(i===0||p.entries[i-1]!.value>e.value||p.entries[i-1]!.value===e.value&&(p.entries[i-1]!.playerName<e.playerName||p.entries[i-1]!.playerName===e.playerName&&p.entries[i-1]!.playerId<=e.playerId))));
}
const leaderboardRule=(v:unknown)=>isWaveLeaderboard(v);
const snapshotFields={schemaVersion:oneOf(1),sessionEpoch:id,seq:positive,serverWallMs:nat,gameMs:nat,fixedStepMs:oneOf(50),speed:oneOf(1,2,5),paused:bool,pauseReasons:array(oneOf('no-active-players','admin','storage','shutdown'),4),testMode:bool,run:obj({id,wave:positive,waveId:id,phase,phaseId:id,phaseRemainingGameMs:nullable(nat),phaseElapsedGameMs:nat,leaksPending:nat},{tdOutcome:v=>obj({transitionId:id,sourceMapId:id,destinationMapId:id,killed:nat,leaked:nat,adminResolved:nat,total:nat,transferred:nat,empty:bool,pendingHDResolution:bool})(v)}),map:isMapView,walls:array(hull,64),core:hull,players:array(player,10000),enemies:array(enemyRule,250),towers:array(towerRule,4096),forts:array(fortRule,4096),bags:array(bag,4096),difficulty,stats,events:array(event,200),recentWaves:array(obj({waveId:id,wave:positive,outcome:oneOf('victory','defeat'),stats}),20),catalogs:catalogsRule};
export function isPublicSnapshot(input:unknown):input is PublicSnapshot {
 if(!exact(input,snapshotFields,{leaderboard:leaderboardRule}))return false;const s=input as PublicSnapshot;const outcome=s.run.tdOutcome;
 const board=s.leaderboard;
 return (!board||board.phaseId===s.run.phaseId&&board.waveId===s.recentWaves.at(-1)?.waveId&&board.wave===s.recentWaves.at(-1)?.wave&&s.run.phase==='preparation'&&new Set(board.pages.map(p=>p.key)).size===board.pages.length&&board.pages[0]?.key==='td-damage'&&(board.pages.length===1||board.pages.length===4)&&board.pages.every(p=>p.entries.every((entry,index)=>entry.value>0&&(index===0||p.entries[index-1]!.value>=entry.value))))&&(!outcome||outcome.total<=250&&outcome.total===outcome.killed+outcome.leaked+outcome.adminResolved&&outcome.transferred===outcome.leaked&&outcome.empty===(outcome.transferred===0)&&outcome.pendingHDResolution&&outcome.sourceMapId!==outcome.destinationMapId&&outcome.destinationMapId===s.map.id&&s.map.kind==='outpost'&&s.run.phase==='hero-defense')&&s.paused===(s.pauseReasons.length>0)&&new Set(s.pauseReasons).size===s.pauseReasons.length&&new Set(s.players.map(p=>p.id)).size===s.players.length&&[s.enemies,s.towers,s.forts].every(list=>new Set(list.map(entity=>entity.id)).size===list.length)&&s.players.filter(p=>p.joined).length<=10&&s.players.every(p=>p.hp<=p.maxHp&&(p.position===null||isPosition(p.position,s.map.width,s.map.height))&&(p.anchor===null||isCell(p.anchor,s.map.width,s.map.height))&&(p.task?.targetCell==null||isCell(p.task.targetCell,s.map.width,s.map.height)))&&s.enemies.every(e=>e.hp<=e.maxHp&&isPosition(e.position,s.map.width,s.map.height))&&s.towers.every(t=>isCell(t.cell,s.map.width,s.map.height))&&s.bags.every(b=>isCell(b.cell,s.map.width,s.map.height))&&(!(s.run.phase==='td-assault'||s.run.phase==='hero-defense')||s.run.phaseRemainingGameMs===null);
}
export function isAdminSnapshot(input:unknown):input is AdminSnapshot {
 if(!exact(input,{...snapshotFields,admin:obj({storageReady:bool,discordStatus:oneOf('disabled','connecting','ready','disconnected'),uptimeWallMs:nat,lastCheckpointGameMs:nat,schemaVersion:positive,runtimeVersion:id,lastErrorCode:nullable(id),editableConfig:record(v=>safeObject(v))})},{leaderboard:leaderboardRule}))return false;
 const {admin:_,...publicFields}=input as AdminSnapshot;return isPublicSnapshot(publicFields);
}
export function canonicalJson(value:unknown):string {
 if(Array.isArray(value))return '['+value.map(canonicalJson).join(',')+']';
 if(value&&typeof value==='object')return '{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+canonicalJson((value as Record<string,unknown>)[k])).join(',')+'}';
 return JSON.stringify(value);
}


export const isItemSummary:Rule=item;
export const isEnemyView:Rule=v=>enemyRule(v)&&(v as {hp:number;maxHp:number}).hp<=(v as {maxHp:number}).maxHp;
export const isTowerView:Rule=towerRule;
export const isFortView:Rule=fortRule;

