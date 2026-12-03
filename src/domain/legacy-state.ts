import type {Cell,Position,Resources,ItemLocation,MapView,TrainingSkill} from '../shared/contracts.js';
import {isCell,isPosition,safeObject,exact} from '../shared/validation.js';
import {campDimensions,isWalkable,sameCell,validateMap} from './map.js';
import type {GameConfig} from './config.js';
export interface MovementTask {id:string;kind:'move';targetCell:Cell;startedGameMs:number;dueGameMs:number;route:Cell[];segment:number;segmentStart:Position;segmentProgress:number;totalDistance:number;travelled:number}
export interface PlayerRecord {id:string;name:string;level:number;xp:number;skills:Record<TrainingSkill,number>;hp:number;maxHp:number;role:'defense';resources:Resources;joined:boolean;deployed:boolean;manualPassive:boolean;lastEngagementWallMs:number;position:Position|null;anchor:Cell|null;defenseAnchor:Cell|null;motionEpoch:number;task:MovementTask|null}
export interface ItemInstance {id:string;ownerId:string;catalogId:'pistol';condition:100;starter:true;location:ItemLocation}
export interface StarterGrant {eventId:string;playerId:string;itemId:string}
export interface WorldState {stateVersion:1;gameMs:number;lastObservedWallMs:number;speed:1|2|5;testMode:boolean;runId:string;waveId:string;phaseId:string;map:MapView;players:PlayerRecord[];items:ItemInstance[];starterGrants:StarterGrant[]}
const integer=(n:unknown,min=0)=>typeof n==='number'&&Number.isSafeInteger(n)&&n>=min;
export function validateLegacyWorld(w:WorldState,config?:GameConfig):void {
 if(!safeObject(w)||w.stateVersion!==1||!integer(w.gameMs)||w.gameMs%50!==0||!integer(w.lastObservedWallMs)||![1,2,5].includes(w.speed)||typeof w.testMode!=='boolean'||typeof w.runId!=='string'||typeof w.phaseId!=='string'||typeof w.waveId!=='string'||!Array.isArray(w.players)||!Array.isArray(w.items)||!Array.isArray(w.starterGrants))throw new Error('INVALID_WORLD');
 const keys=(v:unknown,names:string[])=>exact(v,Object.fromEntries(names.map(k=>[k,()=>true])));
 if(!keys(w,['stateVersion','gameMs','lastObservedWallMs','speed','testMode','runId','waveId','phaseId','map','players','items','starterGrants']))throw new Error('INVALID_WORLD');
 for(const p of w.players){if(!keys(p,['id','name','level','xp','skills','hp','maxHp','role','resources','joined','deployed','manualPassive','lastEngagementWallMs','position','anchor','defenseAnchor','motionEpoch','task']))throw new Error('INVALID_WORLD');if(p.task&&!keys(p.task,['id','kind','targetCell','startedGameMs','dueGameMs','route','segment','segmentStart','segmentProgress','totalDistance','travelled']))throw new Error('INVALID_WORLD');}
 for(const item of w.items)if(!keys(item,['id','ownerId','catalogId','condition','starter','location'])||!keys(item.location,['kind','playerId','slot']))throw new Error('INVALID_WORLD');
 for(const grant of w.starterGrants)if(!keys(grant,['eventId','playerId','itemId']))throw new Error('INVALID_WORLD'); validateMap(w.map);if(config&&![config.maps,campDimensions(config)].some(size=>size.width===w.map.width&&size.height===w.map.height))throw new Error('INVALID_WORLD');
 const ids=new Set(w.players.map(p=>p.id)),items=new Set(w.items.map(i=>i.id));
 if(ids.size!==w.players.length||items.size!==w.items.length||w.players.filter(p=>p.joined).length>(config?.limits.maxJoined??10))throw new Error('INVALID_WORLD');
 for(const p of w.players){
 if(typeof p.id!=='string'||!p.id.startsWith('p_')||typeof p.name!=='string'||p.name.length===0||[...p.name].length>64||/[\u0000-\u001f\u007f]/u.test(p.name)||!integer(p.level,1)||p.level>20||!integer(p.xp)||!integer(p.hp)||!integer(p.maxHp,1)||p.hp>p.maxHp||p.role!=='defense'||!integer(p.motionEpoch)||!integer(p.lastEngagementWallMs)||typeof p.joined!=='boolean'||typeof p.deployed!=='boolean'||typeof p.manualPassive!=='boolean'||!p.skills||Object.values(p.skills).some(n=>!integer(n)||n>20)||Object.keys(p.skills).sort().join(',')!=='endurance,medicine,shooting'||!p.resources||Object.keys(p.resources).sort().join(',')!=='coins,medkits,ore'||Object.values(p.resources).some(n=>!integer(n)))throw new Error('INVALID_WORLD');
 if(p.deployed!==p.joined||(p.deployed&&!p.position)||(!p.deployed&&(p.position!==null||p.task!==null)))throw new Error('INVALID_WORLD');
 for(const c of [p.anchor,p.defenseAnchor])if(c&&!isWalkable(w.map,c))throw new Error('INVALID_WORLD');
 if(p.position&&(!isPosition(p.position,w.map.width,w.map.height)||!isWalkable(w.map,{x:Math.floor(p.position.x),y:Math.floor(p.position.y)})))throw new Error('INVALID_WORLD');
 if(p.task){const t=p.task;if(t.kind!=='move'||typeof t.id!=='string'||!isCell(t.targetCell,w.map.width,w.map.height)||!isWalkable(w.map,t.targetCell)||!integer(t.startedGameMs)||!integer(t.dueGameMs)||t.dueGameMs<t.startedGameMs||t.startedGameMs>w.gameMs||!Array.isArray(t.route)||t.route.length<1||t.route.some(c=>!isWalkable(w.map,c))||t.route.some((c,i)=>i>0&&Math.abs(c.x-t.route[i-1]!.x)+Math.abs(c.y-t.route[i-1]!.y)!==1)||!sameCell(t.route[t.route.length-1]!,t.targetCell)||!integer(t.segment)||t.segment>=t.route.length||!Number.isFinite(t.segmentProgress)||t.segmentProgress<0||t.segmentProgress>=1||!Number.isFinite(t.totalDistance)||t.totalDistance<=0||!Number.isFinite(t.travelled)||t.travelled<0||t.travelled>t.totalDistance||!isPosition(t.segmentStart,w.map.width,w.map.height))throw new Error('INVALID_WORLD');
 const near=(a:number,b:number)=>Math.abs(a-b)<1e-7;const end={x:t.route[t.segment]!.x+0.5,y:t.route[t.segment]!.y+0.5};
 const firstLength=t.totalDistance-(t.route.length-1);const length=t.segment===0?firstLength:1;
 const dx=end.x-t.segmentStart.x,dy=end.y-t.segmentStart.y;const completed=t.segment===0?0:firstLength+t.segment-1;
 if(firstLength<=0||firstLength>1+1e-7||!(near(dx,0)||near(dy,0))||!near(Math.abs(dx)+Math.abs(dy),length)||!isWalkable(w.map,{x:Math.floor(t.segmentStart.x),y:Math.floor(t.segmentStart.y)})||
 (t.segment>0&&(!near(t.segmentStart.x,t.route[t.segment-1]!.x+0.5)||!near(t.segmentStart.y,t.route[t.segment-1]!.y+0.5)))||!p.position||
 !near(p.position.x,t.segmentStart.x+dx*t.segmentProgress)||!near(p.position.y,t.segmentStart.y+dy*t.segmentProgress)||
 !near(t.travelled,completed+length*t.segmentProgress)||!near(t.travelled,(w.gameMs-t.startedGameMs)/1000)||
 t.dueGameMs!==t.startedGameMs+Math.ceil(t.totalDistance*1000/50)*50||t.startedGameMs%50!==0||t.dueGameMs%50!==0)throw new Error('INVALID_WORLD');
 }
 }
 for(const i of w.items){if(i.catalogId!=='pistol'||i.condition!==100||i.starter!==true||!ids.has(i.ownerId)||i.location.kind!=='equipped'||i.location.playerId!==i.ownerId||i.location.slot!=='weapon')throw new Error('INVALID_WORLD');}
 const grants=new Set(w.starterGrants.map(g=>g.eventId));if(grants.size!==w.starterGrants.length||w.starterGrants.length!==w.items.length||new Set(w.starterGrants.map(g=>g.itemId)).size!==w.items.length||new Set(w.starterGrants.map(g=>g.playerId)).size!==w.players.length||w.players.length!==w.items.length)throw new Error('INVALID_WORLD');
 for(const g of w.starterGrants)if(!w.items.some(i=>i.id===g.itemId&&i.ownerId===g.playerId))throw new Error('INVALID_WORLD');
}
