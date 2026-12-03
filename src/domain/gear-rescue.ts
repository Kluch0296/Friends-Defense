import type {Cell,ItemLocation,PublicEvent,Position} from '../shared/contracts.js';
import type {GameConfig} from './config.js';
import {pushEvent,type WorldState,type PlayerRecord,type ItemInstance} from './state.js';
import {moveItem} from './economy.js';
import type {NewId,EconomyIntents} from './economy.js';
import {isWalkable,byId,center,distance,sameCell,cellOf} from './map.js';
import {heroWalkingDistances} from './hero-path.js';
import {MOVE_CENTER_TOLERANCE} from './movement.js';

// The custody id source and the intents are the economy's own NewId and EconomyIntents (ticket 5.4).
export type GearRescueRefusal='WRONG_PHASE'|'NOT_ALIVE'|'NOT_DEPLOYED'|'NO_TARGET'|'NOT_ADJACENT'|'AMBIGUOUS_TARGET'|'OUT_OF_BOUNDS';
export type BagSelection=string|Cell|undefined;
type Bag=WorldState['bags'][number];
type PickupRefusal={ok:false;code:GearRescueRefusal|'UNREACHABLE';bags:Bag[]};
type PickupPlan={ok:true;bag:Bag;approach:Cell|null}|PickupRefusal;
const bagItems=(w:WorldState,bagId:string)=>w.items.filter(i=>i.location.kind==='bag'&&i.location.bagId===bagId).sort(byId);
const sameBattleBags=(w:WorldState)=>w.phase==='hero-defense'?w.bags.filter(b=>b.battleId===w.phaseId&&w.map.kind!=='td'&&isWalkable(w.map,b.cell)):[];

/** Select a current HD bag, then apply life, deployment, map and range admission without mutation. Weight never limits a pickup (epic 9, ticket 1). */
function bagCandidates(w:WorldState,p:PlayerRecord,selector:BagSelection):{ok:true;bags:Bag[]}|PickupRefusal{
 if(w.phase!=='hero-defense')return {ok:false,code:'WRONG_PHASE',bags:[]};
 if(!p.joined||p.lifeState!=='alive')return {ok:false,code:'NOT_ALIVE',bags:[]};
 if(!p.deployed||p.deployedMapId!==w.map.id||!p.position)return {ok:false,code:'NOT_DEPLOYED',bags:[]};
 let candidates=sameBattleBags(w);
 if(typeof selector==='string')candidates=candidates.filter(b=>b.id===selector);
 else if(selector){
  if(!Number.isInteger(selector.x)||!Number.isInteger(selector.y)||selector.x<0||selector.y<0||selector.x>=w.map.width||selector.y>=w.map.height)return {ok:false,code:'OUT_OF_BOUNDS',bags:[]};
  candidates=candidates.filter(b=>sameCell(b.cell,selector));
 }
 candidates=candidates.filter(b=>w.items.some(item=>item.location.kind==='bag'&&item.location.bagId===b.id));
 if(!candidates.length)return {ok:false,code:'NO_TARGET',bags:[]};
 return {ok:true,bags:candidates};
}
const inPickupReach=(position:Position,bag:Bag,config:GameConfig)=>distance(position,center(bag.cell))<=config.roles.interactionRange+1e-9;
/** Resolve a pickup at the hero's current position. Ownership changes only after this check. */
export function resolveBagPickup(w:WorldState,p:PlayerRecord,selector:BagSelection,c:GameConfig):{ok:true;bag:Bag;items:ItemInstance[]}|PickupRefusal {
 const candidates=bagCandidates(w,p,selector);if(!candidates.ok)return candidates;
 const nearby=candidates.bags.filter(b=>inPickupReach(p.position!,b,c)).sort(byId);
 if(!nearby.length)return {ok:false,code:selector===undefined?'NO_TARGET':'NOT_ADJACENT',bags:[]};
 if(nearby.length>1)return {ok:false,code:'AMBIGUOUS_TARGET',bags:nearby};
 const bag=nearby[0]!;
 return {ok:true,bag,items:bagItems(w,bag.id)};
}

// Find a reachable cell in pickup range. The caller shares one distance map across all candidate bags.
function bagApproach(w:WorldState,bag:Bag,range:number,distances:Int32Array):{cell:Cell;steps:number}|null {
 let best:{cell:Cell;steps:number}|null=null;
 const from=center(bag.cell),{width,height}=w.map;
 for(let y=Math.max(0,Math.ceil(bag.cell.y-range));y<=Math.min(height-1,Math.floor(bag.cell.y+range));y++){
  for(let x=Math.max(0,Math.ceil(bag.cell.x-range));x<=Math.min(width-1,Math.floor(bag.cell.x+range));x++){
   const steps=distances[y*width+x]!;
   if(steps<0||best&&steps>=best.steps||Math.hypot(x+.5-from.x,y+.5-from.y)>range+1e-9)continue;
   best={cell:{x,y},steps};
  }
 }
 return best;
}

export function planBagPickup(w:WorldState,p:PlayerRecord,selector:BagSelection,config:GameConfig):PickupPlan {
 const candidates=bagCandidates(w,p,selector);if(!candidates.ok)return candidates;
 if(selector!==undefined&&candidates.bags.length>1)return {ok:false,code:'AMBIGUOUS_TARGET',bags:candidates.bags.sort(byId)};
 const position=p.position!;
 const ordered=candidates.bags.sort((a,b)=>distance(position,center(a.cell))-distance(position,center(b.cell))||byId(a,b));
 const immediate=ordered.find(bag=>inPickupReach(position,bag,config));
 if(immediate)return {ok:true,bag:immediate,approach:null};
 const origin=cellOf(position),originCenter=center(origin),distances=heroWalkingDistances(w,origin);
 // A center already reached by the movement planner cannot be a new destination.
 if(Math.abs(position.x-originCenter.x)+Math.abs(position.y-originCenter.y)<=MOVE_CENTER_TOLERANCE){
  distances[origin.y*w.map.width+origin.x]=-1;
 }
 let best:{bag:Bag;approach:Cell;steps:number}|null=null;
 for(const bag of ordered){
  const plan=bagApproach(w,bag,config.roles.interactionRange,distances);
  if(plan&&(!best||plan.steps<best.steps))best={bag,approach:plan.cell,steps:plan.steps};
 }
 return best?{ok:true,bag:best.bag,approach:best.approach}:{ok:false,code:'UNREACHABLE',bags:[]};
}

/** All-or-nothing transition of every item in one named bag into this carrier's rescued location. */
export function pickupBag(w:WorldState,p:PlayerRecord,bagId:BagSelection,c:GameConfig,intents:Pick<EconomyIntents,'custodyInserts'>,newId:NewId):
 {ok:true;bagId:string;itemIds:string[]}|PickupRefusal{
 const selected=resolveBagPickup(w,p,bagId,c);if(!selected.ok)return selected;
 const {bag,items}=selected,fromBattle=bag.battleId,to:ItemLocation={kind:'rescued',carrierId:p.id,battleId:fromBattle};
 for(const item of items)moveItem(w,item,to,p.id,'rescue-pickup',intents.custodyInserts,newId, {kind:'bag',bagId:bag.id,battleId:fromBattle});
 w.bags.splice(w.bags.findIndex(b=>b.id===bag.id),1);
 gearEvent(w,'bag-pickup',p.id,bag.id,p.position,items.length,'pickup');
 return {ok:true,bagId:bag.id,itemIds:items.map(i=>i.id)};
}

/** Group items by immutable original owner and make one ground bag per owner at the shared cell. */
export function redropItemsAtCell(w:WorldState,items:readonly ItemInstance[],cell:Cell,battleId:string,actorId:string,cause:string,intents:Pick<EconomyIntents,'custodyInserts'>,newId:NewId,emitEvents=true):string[]{
 if(w.phase!=='hero-defense'||w.map.kind==='td'||battleId!==w.phaseId||!isWalkable(w.map,cell))throw new Error('INVALID_RESCUE_DROP_CELL');
 const bagIds:string[]=[];
 for(const ownerId of [...new Set(items.map(i=>i.ownerId))].sort()){
  const owner=w.players.find(q=>q.id===ownerId);if(!owner)throw new Error('INVALID_ITEM_OWNER');
  const bag={id:newId('bag'),ownerId,ownerName:owner.name,cell:{x:cell.x,y:cell.y},battleId};w.bags.push(bag);bagIds.push(bag.id);
  for(const item of items.filter(i=>i.ownerId===ownerId).sort(byId)){
   const from=structuredClone(item.location);
   if(from.kind==='lost'||from.kind==='storage'||from.kind==='bag')throw new Error('ITEM_UNAVAILABLE');
   moveItem(w,item,{kind:'bag',bagId:bag.id,battleId},actorId,cause,intents.custodyInserts,newId,from);
  }
  if(emitEvents)gearEvent(w,'bag-drop',actorId,bag.id,center(cell),items.filter(i=>i.ownerId===ownerId).length,cause);
 }
 return bagIds;
}

export function carriedRescueItems(w:WorldState,carrierId:string):ItemInstance[]{return w.items.filter(i=>i.location.kind==='rescued'&&i.location.carrierId===carrierId).sort(byId);}

export function gearEvent(w:WorldState,kind:PublicEvent['kind'],sourceId:string|null,targetId:string|null,position:Position|null,amount:number|null,text:string):void{
 const sequence=(w.counters.gearEvent??0)+1;w.counters.gearEvent=sequence;
 pushEvent(w,{id:'gear_'+w.runId+'_'+sequence,gameMs:w.gameMs,wallMs:w.lastObservedWallMs,mapId:position?w.map.id:null,phaseId:position?w.phaseId:null,kind,sourceId,targetId,position:position?{x:position.x,y:position.y}:null,amount,text,style:null});
}

export function carrierCell(w:WorldState,p:PlayerRecord):Cell|null{
 if(w.phase!=='hero-defense'||!p.deployed||p.deployedMapId!==w.map.id||!p.position)return null;
 const cell=cellOf(p.position);return isWalkable(w.map,cell)?cell:null;
}
