import {isMeleeWeapon,ORE_PURCHASE_COINS,ORE_SALE_COINS,type ItemLocation,type CustodyEntry,type Resources} from '../shared/contracts.js';
import type {GameConfig} from './config.js';
import {STARTER_CATALOG_ID,STARTER_MELEE_CATALOG_ID,RESOURCE_CHARGES,SELF_HEAL_CATALOG_ID,LEGACY_RATION_ID} from './config.js';
import type {WorldState,PlayerRecord,ItemInstance} from './state.js';
import {unlockDue} from './progression.js';
import {traderPrice} from './talent-effects.js';
import {taskEscrow} from './tasks.js';

export function weaponSkillMet(p:PlayerRecord,catalogId:string,c:GameConfig):boolean {
 if(catalogId!=='railgun')return true;
 const unlock=c.progression.unlocks.find(entry=>entry.id===catalogId);
 return !!unlock&&unlockDue(p,unlock);
}
/** GDD §5: the equipped, usable (condition > 0), unlocked weapon a hero owns. hero.ts fires it and difficulty.ts weaponDps counts it in the threat. */
export function equippedWeapon(w:WorldState,p:PlayerRecord,c:GameConfig):{item:ItemInstance;def:GameConfig['catalogs']['weapons'][number]}|null {
 const item=w.items.find(i=>i.ownerId===p.id&&i.location.kind==='equipped'&&i.location.playerId===p.id&&i.location.slot==='weapon'&&i.condition>0);
 if(!item||!p.unlocks.includes(item.catalogId)||!weaponSkillMet(p,item.catalogId,c))return null;const def=c.catalogs.weapons.find(x=>x.kind===item.catalogId);return def?{item,def}:null;
}
export const holdsMeleeWeapon=(w:WorldState,p:PlayerRecord,c:GameConfig):boolean=>{const weapon=equippedWeapon(w,p,c);return !!weapon&&isMeleeWeapon(weapon.def.kind);};
export function orePurchaseQuote(p:PlayerRecord,quantity:number):{code:'INVALID_QUANTITY'|'INSUFFICIENT_RESOURCES'|null;coins:number}{
 const coins=quantity*ORE_PURCHASE_COINS,escrow=p.task?taskEscrow(p.task).ore:0;
 if(!Number.isSafeInteger(quantity)||quantity<1||!Number.isSafeInteger(coins)||!Number.isSafeInteger(p.resources.ore+escrow+quantity))return {code:'INVALID_QUANTITY',coins};
 return {code:p.resources.coins<coins?'INSUFFICIENT_RESOURCES':null,coins};
}
// Ore sells at the town market for a fixed price; only the free balance is sold (escrow stays with its task).
export function oreSaleQuote(p:PlayerRecord,quantity?:number):{code:'INVALID_QUANTITY'|'INSUFFICIENT_RESOURCES';available:number}|{code:null;quantity:number;coins:number}{
 const count=quantity??p.resources.ore;
 if(quantity!==undefined&&(!Number.isSafeInteger(quantity)||quantity<1))return {code:'INVALID_QUANTITY',available:p.resources.ore};
 if(count<1||p.resources.ore<count)return {code:'INSUFFICIENT_RESOURCES',available:p.resources.ore};
 if(!Number.isSafeInteger(count*ORE_SALE_COINS+p.resources.coins))return {code:'INVALID_QUANTITY',available:p.resources.ore};
 return {code:null,quantity:count,coins:count*ORE_SALE_COINS};
}
export function sellOre(p:PlayerRecord,quantity?:number):{quantity:number;coins:number}{
 const quote=oreSaleQuote(p,quantity);
 if(quote.code!==null)throw new Error(quote.code);
 p.resources.ore-=quote.quantity;p.resources.coins+=quote.coins;
 return {quantity:quote.quantity,coins:quote.coins};
}
export type NewId=(prefix:'item'|'custody'|'bag')=>string;
export type EconomyIntents={custodyInserts:CustodyEntry[]};
export type EconomyCategory='permanent'|'resource'|'consumable'|'run';
export type ShopEntry=GameConfig['catalogs']['shop'][number];
// Explicit category policy (GDD §3/§7/§8, API §6): a descriptive summary of the seams below, not a second rule set; there is no second
// economy. Its hospital column only names who decides (ticket 5.4, review NIT-9): 'configured-loss' = applyHospitalConsumablePolicy
// (config.gear.hospitalLosesConsumables); 'named-rescue' = DEPARTURE_POLICY / leavesWithHero below, the ONE place that decides which
// of a departing hero's own held items leave (user decision D15). Rebalance there, never here.
export const CATEGORY_POLICY:Readonly<Record<EconomyCategory,{holds:string;hospital:'keep'|'configured-loss'|'named-rescue';defeat:'keep'|'starter-grant'|'lost'}>>={permanent:{holds:'level, xp, skills, unlocks, achievements',hospital:'keep',defeat:'keep'},resource:{holds:'coins, ore',hospital:'keep',defeat:'starter-grant'},consumable:{holds:'medkit charges',hospital:'configured-loss',defeat:'starter-grant'},run:{holds:'owned weapon, armor and gear instances',hospital:'named-rescue',defeat:'lost'}};
export const SLOT_FOR={weapon:'weapon',armor:'armor',gear:'gear'} as const;
export const catalogItem=(config:GameConfig,catalogId:string)=>config.gear.items.find(g=>g.id===catalogId);
export function itemCategory(config:GameConfig,catalogId:string):EconomyCategory|null{const d=catalogItem(config,catalogId);return !d?null:d.category==='consumable'?'consumable':'run';}
const usableOwned=(i:ItemInstance,playerId:string)=>i.ownerId===playerId&&(i.location.kind==='inventory'||i.location.kind==='equipped')&&i.condition>0;
export const sellValue=(item:ItemInstance,config:GameConfig)=>item.starter?0:catalogItem(config,item.catalogId)?.sellValue??0;
export type ItemVerb='equip'|'use'|'sell'|'dismantle'|'upgrade'|'transfer';
const sameLocation=(a:ItemLocation,b:ItemLocation):boolean=>a.kind!==b.kind?false:a.kind==='inventory'||a.kind==='storage'?b.kind===a.kind&&a.playerId===b.playerId:a.kind==='equipped'?b.kind==='equipped'&&a.playerId===b.playerId&&a.slot===b.slot:a.kind==='bag'?b.kind==='bag'&&a.bagId===b.bagId&&a.battleId===b.battleId:a.kind==='rescued'?b.kind==='rescued'&&a.carrierId===b.carrierId&&a.battleId===b.battleId:b.kind==='lost'&&a.eventId===b.eventId;
// Every item mutation passes this gate: only the immutable owner acts, only on an owned usable inventory/equipped instance; ownership never transfers.
export function itemAuthority(w:WorldState,actorId:string,itemId:string,verb:ItemVerb):{ok:true;item:ItemInstance}|{ok:false;code:'NO_TARGET'|'FOREIGN_ITEM'|'ITEM_UNAVAILABLE';item:ItemInstance|null}{
 const item=w.items.find(i=>i.id===itemId)??null;if(!item)return {ok:false,code:'NO_TARGET',item};if(item.ownerId!==actorId)return {ok:false,code:'FOREIGN_ITEM',item};
 if(verb==='transfer'||!usableOwned(item,actorId))return {ok:false,code:'ITEM_UNAVAILABLE',item};return {ok:true,item};
}
// One location change from the current location to the next, with its custody row in the same candidate. Lost tombstones never move.
export function moveItem(w:WorldState,item:ItemInstance,to:ItemLocation,actorId:string,cause:string,custody:CustodyEntry[],newId:NewId,expectedFrom?:ItemLocation):void{
 if('playerId' in to&&to.playerId!==item.ownerId)throw new Error('FOREIGN_ITEM');if(item.location.kind==='lost')throw new Error('ITEM_UNAVAILABLE');if(expectedFrom&&!sameLocation(item.location,expectedFrom))throw new Error('STALE_ITEM_LOCATION');
 custody.push({id:newId('custody'),itemId:item.id,ownerId:item.ownerId,from:structuredClone(item.location),to:structuredClone(to),actorId,cause,gameMs:w.gameMs,wallMs:w.lastObservedWallMs});item.location=structuredClone(to);
}
export function createItem(w:WorldState,spec:{ownerId:string;catalogId:string;starter:boolean;location:ItemLocation},actorId:string,cause:string,custody:CustodyEntry[],newId:NewId):ItemInstance{
 if('playerId' in spec.location&&spec.location.playerId!==spec.ownerId)throw new Error('FOREIGN_ITEM');
 const item:ItemInstance={id:newId('item'),ownerId:spec.ownerId,catalogId:spec.catalogId,condition:100,starter:spec.starter,location:structuredClone(spec.location)};w.items.push(item);
 custody.push({id:newId('custody'),itemId:item.id,ownerId:item.ownerId,from:null,to:structuredClone(item.location),actorId,cause,gameMs:w.gameMs,wallMs:w.lastObservedWallMs});return item;
}
type ShopQuote={code:'INVALID_QUANTITY'}|{code:'LOCKED_ITEM'}|{code:'CAPACITY_EXCEEDED'}|{code:'INSUFFICIENT_RESOURCES'|null;cost:Resources};
const RESOURCE_KEYS=['coins','ore','medkits'] as const;
// Skill gates use the current rank, including for profiles that earned level-based weapon unlocks before the rank gates.
export function shopQuote(w:WorldState,p:PlayerRecord,entry:ShopEntry,config:GameConfig,quantity?:number):ShopQuote {
 const count=quantity===undefined?1:quantity;
 if(!Number.isSafeInteger(count)||count<1||quantity!==undefined&&(entry.id!==SELF_HEAL_CATALOG_ID||entry.category!=='consumable'))return {code:'INVALID_QUANTITY'};
 // 9.6 D10 Торговец: the unit price drops by 10% (rounded up); sell prices stay.
 const unit=traderPrice(p,entry.cost),cost={coins:unit.coins*count,ore:unit.ore*count,medkits:unit.medkits*count};
 if(RESOURCE_KEYS.some(k=>!Number.isSafeInteger(cost[k])))return {code:'INVALID_QUANTITY'};
 if(p.level<entry.requiredLevel)return {code:'LOCKED_ITEM'};
 if(entry.requiredUnlock!==null){
  const unlock=config.progression.unlocks.find(u=>u.id===entry.requiredUnlock);
  if(!unlock||!unlockDue(p,unlock)&&(unlock.skill!==null||!p.unlocks.includes(unlock.id)))return {code:'LOCKED_ITEM'};
 }
 const definition=catalogItem(config,entry.id);
 if(definition?.category!=='consumable'&&ownedItemCount(w,p.id)>=config.gear.maxOwnedItems)return {code:'CAPACITY_EXCEEDED'};
 if(RESOURCE_KEYS.some(k=>p.resources[k]<cost[k]))return {code:'INSUFFICIENT_RESOURCES',cost};
 if(definition?.category==='consumable'){
  const charge=Object.hasOwn(RESOURCE_CHARGES,entry.id)?RESOURCE_CHARGES[entry.id]!:null;
  const owned=charge?p.resources[charge]-cost[charge]+(p.task?taskEscrow(p.task)[charge]:0):consumableCount(p,entry.id);
  if(!Number.isSafeInteger(owned+count))return {code:'INVALID_QUANTITY'};
 }
 return {code:null,cost};
}
export function shopRefusal(w:WorldState,p:PlayerRecord,entry:ShopEntry,config:GameConfig):ShopQuote['code'] {
 return shopQuote(w,p,entry,config).code;
}
// Spend from the free balance only after the entire order has passed admission.
export function purchase(w:WorldState,p:PlayerRecord,entry:ShopEntry,config:GameConfig,custody:CustodyEntry[],newId:NewId,quantity?:number):{itemId:string|null;charge:string|null}{
 const definition=catalogItem(config,entry.id);if(!definition)throw new Error('ITEM_UNAVAILABLE');
 const quote=shopQuote(w,p,entry,config,quantity);if(quote.code!==null)throw new Error(quote.code);
 if(entry.requiredUnlock!==null&&!p.unlocks.includes(entry.requiredUnlock))p.unlocks.push(entry.requiredUnlock);
 for(const k of RESOURCE_KEYS)p.resources[k]-=quote.cost[k];
 if(definition.category==='consumable'){if(Object.hasOwn(RESOURCE_CHARGES,definition.id)){const charge=RESOURCE_CHARGES[definition.id]!;p.resources[charge]+=quantity??1;return {itemId:null,charge};}p.consumables={...(p.consumables??{}),[definition.id]:consumableCount(p,definition.id)+1};return {itemId:null,charge:definition.id};}
 return {itemId:createItem(w,{ownerId:p.id,catalogId:definition.id,starter:false,location:{kind:'inventory',playerId:p.id}},p.id,'purchase',custody,newId).id,charge:null};
}
export type EquipResolution={ok:true;item:ItemInstance;already:boolean}|{ok:false;code:'NO_TARGET'|'FOREIGN_ITEM'|'ITEM_UNAVAILABLE'|'AMBIGUOUS_TARGET'|'LOCKED_ITEM';targets:ItemInstance[]};
// Selector is an item ID, else a catalog ID among the actor's own items; several equal candidates are listed, never picked unpredictably.
export function resolveEquip(w:WorldState,p:PlayerRecord,selector:string,config:GameConfig):EquipResolution{
 const wearable=(item:ItemInstance,already:boolean):EquipResolution=>{
  const definition=catalogItem(config,item.catalogId);
  if(!definition||definition.category==='consumable')return {ok:false,code:'ITEM_UNAVAILABLE',targets:[]};
  if(!weaponSkillMet(p,item.catalogId,config))return {ok:false,code:'LOCKED_ITEM',targets:[]};
  return {ok:true,item,already};
 };
 if(w.items.some(i=>i.id===selector)){const a=itemAuthority(w,p.id,selector,'equip');return a.ok?wearable(a.item,a.item.location.kind==='equipped'):{ok:false,code:a.code,targets:[]};}
 const definition=catalogItem(config,selector);if(!definition)return {ok:false,code:'NO_TARGET',targets:[]};if(definition.category==='consumable')return {ok:false,code:'ITEM_UNAVAILABLE',targets:[]};
 const mine=w.items.filter(i=>i.ownerId===p.id&&i.catalogId===selector),ready=mine.filter(i=>i.location.kind==='inventory'&&i.condition>0);
 if(ready.length>1)return {ok:false,code:'AMBIGUOUS_TARGET',targets:ready};if(ready[0])return wearable(ready[0],false);
 const worn=mine.find(i=>i.location.kind==='equipped'&&i.condition>0);if(worn)return wearable(worn,true);if(mine.length)return {ok:false,code:'ITEM_UNAVAILABLE',targets:[]};
 return w.items.some(i=>i.ownerId!==p.id&&i.catalogId===selector&&i.location.kind==='rescued'&&i.location.carrierId===p.id)?{ok:false,code:'FOREIGN_ITEM',targets:[]}:{ok:false,code:'NO_TARGET',targets:[]};
}
// The slot follows the catalog category; its previous occupant returns to the owner's inventory first. Returns that previous item.
// The custody actor is the owner (a command) unless a reducer passes 'system' (owner-storage delivery, gear-settlement.ts, empty slots only).
export function equipItem(w:WorldState,p:PlayerRecord,item:ItemInstance,config:GameConfig,custody:CustodyEntry[],newId:NewId,actorId:string=p.id):ItemInstance|null{
 const category=catalogItem(config,item.catalogId)?.category;if(category!=='weapon'&&category!=='armor'&&category!=='gear')throw new Error('ITEM_UNAVAILABLE');if(item.location.kind==='equipped')return null;
 const slot=SLOT_FOR[category],previous=w.items.find(i=>i.location.kind==='equipped'&&i.location.playerId===p.id&&i.location.slot===slot)??null;
 if(previous)moveItem(w,previous,{kind:'inventory',playerId:p.id},actorId,'unequip',custody,newId);moveItem(w,item,{kind:'equipped',playerId:p.id,slot},actorId,'equip',custody,newId);return previous;
}
export const consumableCount=(p:PlayerRecord,catalogId:string)=>p.consumables&&Object.hasOwn(p.consumables,catalogId)?p.consumables[catalogId]??0:0;
export const ownedItemCount=(w:WorldState,playerId:string)=>w.items.filter(i=>i.ownerId===playerId&&i.location.kind!=='lost').length;
// Grant and event ids stay within the 256-char id bound; a longer composite keeps a readable prefix plus a deterministic FNV-1a digest.
export const boundedId=(s:string)=>{if(s.length<=256)return s;let h=0x811c9dc5;for(let i=0;i<s.length;i++){h^=s.charCodeAt(i);h=Math.imul(h,0x01000193)>>>0;}return s.slice(0,240)+':'+h.toString(16).padStart(8,'0');};
// Saves from before the medkit/ration merge may hold field-ration charges: each becomes one medkit in the resource pouch (called once at load, before validation). Returns whether anything changed.
export function foldLegacyRations(w:WorldState):boolean {
 let changed=false;
 for(const p of w.players){const charges=p.consumables;if(!charges||!Object.hasOwn(charges,LEGACY_RATION_ID))continue;const n=charges[LEGACY_RATION_ID]??0;p.resources.medkits+=n;delete charges[LEGACY_RATION_ID];changed=true;}
 return changed;
}
// A usable owned weapon is held (inventory or equipped) and unbroken. Purchases and starter grants record permanent unlocks.
export const hasUsableWeapon=(w:WorldState,playerId:string,config:GameConfig)=>{
 const p=w.players.find(player=>player.id===playerId);
 return !!p&&w.items.some(i=>usableOwned(i,playerId)&&catalogItem(config,i.catalogId)?.category==='weapon'&&weaponSkillMet(p,i.catalogId,config));
};
// Unique zero-value starter pistol (join, new run, hospital discharge after stored gear is delivered): once per grant event and only without a usable owned weapon.
export function ensureStarterWeapon(w:WorldState,p:PlayerRecord,eventId:string,config:GameConfig,intents:EconomyIntents,newId:NewId):{itemId:string}|null{
 if(w.starterGrants.some(g=>g.eventId===eventId)||hasUsableWeapon(w,p.id,config))return null;
 const free=!w.items.some(i=>i.location.kind==='equipped'&&i.location.playerId===p.id&&i.location.slot==='weapon');
 const item=createItem(w,{ownerId:p.id,catalogId:STARTER_CATALOG_ID,starter:true,location:free?{kind:'equipped',playerId:p.id,slot:'weapon'}:{kind:'inventory',playerId:p.id}},p.id,'starter',intents.custodyInserts,newId);
 w.starterGrants.push({eventId,playerId:p.id,itemId:item.id});return {itemId:item.id};
}
// First join and a new run grant both weapons. Discharge continues to use the pistol fallback alone.
export function ensureStarterLoadout(w:WorldState,p:PlayerRecord,eventId:string,config:GameConfig,intents:EconomyIntents,newId:NewId):{itemId:string}|null {
 const pistol=ensureStarterWeapon(w,p,eventId,config,intents,newId);
 if(!pistol||catalogItem(config,STARTER_MELEE_CATALOG_ID)?.category!=='weapon')return pistol;
 const stick=createItem(w,{ownerId:p.id,catalogId:STARTER_MELEE_CATALOG_ID,starter:true,location:{kind:'inventory',playerId:p.id}},p.id,'starter',intents.custodyInserts,newId);
 w.starterGrants.push({eventId:boundedId('starter-stick:'+eventId),playerId:p.id,itemId:stick.id});
 if(!p.unlocks.includes(STARTER_MELEE_CATALOG_ID))p.unlocks.push(STARTER_MELEE_CATALOG_ID);
 return pistol;
}
// Hospital admission (medical epic caller, after the task refund and before named-gear drops): coins, ore and the permanent profile stay; consumables are lost when configured.
export function applyHospitalConsumablePolicy(w:WorldState,p:PlayerRecord,eventId:string,config:GameConfig,custody:CustodyEntry[],newId:NewId):{medkitsLost:number;consumablesLost?:Record<string,number>;itemIds:string[]}{
 if(!config.gear.hospitalLosesConsumables)return {medkitsLost:0,itemIds:[]};const medkitsLost=p.resources.medkits;p.resources.medkits=0;const charges={...(p.consumables??{})};if(p.consumables)p.consumables={};
 const lost=w.items.filter(i=>i.ownerId===p.id&&(i.location.kind==='inventory'||i.location.kind==='equipped')&&catalogItem(config,i.catalogId)?.category==='consumable');for(const i of lost)moveItem(w,i,{kind:'lost',eventId},'system','hospital-consumables',custody,newId);return {medkitsLost,consumablesLost:charges,itemIds:lost.map(i=>i.id)};
}
// Departure gear policy (ticket 5.1 R2, user decision "всё именное", kept easy to rebalance): the ONE rule for which of a hero's own held
// items leave with a hero that leaves the battle wounded. Callers only choose where those items go: a bleed-out drops them in death-cell
// bags (medical.ts admitToHospital), the wave-end evacuation of a still-wounded hero
// secures them in owner storage on victory and loses them on defeat (gear-settlement.ts).
// Fixed rules beside it, not balance: a revive moves no item; consumables follow config.gear.hospitalLosesConsumables (above); carried
// rescue cargo always leaves a hospitalized carrier (state.ts invariant) and settles at the battle end in gear-settlement.ts; run defeat
// removes remaining gear for the joined roster (resetRunEconomy below); a discharge first receives its owner storage (gear-settlement.ts deliverOwnerStorage),
// then a starter only without a usable owned weapon (ensureStarterWeapon). A later departure adds a DepartureKind here and calls
// leavesWithHero; it never filters a departing hero's items itself.
// Balance today: all named gear, equipped and unequipped. "Equipped only" = DEPARTURE_HELD_SLOTS ['equipped']; both departures follow.
// Ticket 5.3: both departures share ONE rule (GDD §7: a battle-end evacuation uses "the same loss/rescue bookkeeping" as a bleed-out),
// so a held consumable instance follows config.gear.hospitalLosesConsumables in both (the former evacuation 'any' rule lost it; 5.1 D16).
export type DepartureKind='bleed-out'|'wave-end-evacuation';
export type DepartureSlot='equipped'|'inventory';
// A category list names named gear only (weapon/armor/gear); 'any' would also take held consumable instances. Consumables are not
// departure balance: config.gear.hospitalLosesConsumables decides them first (applyHospitalConsumablePolicy), so no shipped rule uses
// 'any' (ticket 5.4, review NIT-10). A list that should name consumables would need a type change here.
export type DepartureRule={readonly slots:readonly DepartureSlot[];readonly categories:readonly ('weapon'|'armor'|'gear')[]|'any'};
export type DeparturePolicy=Readonly<Record<DepartureKind,DepartureRule>>;
const DEPARTURE_HELD_SLOTS:readonly DepartureSlot[]=Object.freeze(['equipped','inventory'] as const);
const HOSPITAL_DEPARTURE:DepartureRule=Object.freeze({slots:DEPARTURE_HELD_SLOTS,categories:Object.freeze(['weapon','armor','gear'] as const)});
export const DEPARTURE_POLICY:DeparturePolicy=Object.freeze({'bleed-out':HOSPITAL_DEPARTURE,'wave-end-evacuation':HOSPITAL_DEPARTURE});
// True when this item is the hero's own held gear that the policy sends away with the hero for this departure. Foreign items, carried
// cargo, bags, storage and lost tombstones are never the hero's held gear. Pure; the policy argument exists for tests and future callers.
export function leavesWithHero(item:ItemInstance,heroId:string,kind:DepartureKind,config:GameConfig,policy:DeparturePolicy=DEPARTURE_POLICY):boolean{
 const rule=policy[kind],l=item.location;if((l.kind!=='equipped'&&l.kind!=='inventory')||l.playerId!==heroId||!rule.slots.includes(l.kind))return false;
 if(rule.categories==='any')return true;const category=catalogItem(config,item.catalogId)?.category;return (category==='weapon'||category==='armor'||category==='gear')&&rule.categories.includes(category);
}
// Ticket 8.3a (user decision 2026-11-07, U4(2)): entering Preparation folds finished cycles: lost tombstones and the starter grants of
// removed items leave the world; the loss count stays in recentWaves stats.gearLost and custody rows of removed items go at the next save.
export function foldFinishedHistory(w:WorldState):string[]{
 const removed=w.items.filter(i=>i.location.kind==='lost').map(i=>i.id);if(!removed.length)return removed;
 const gone=new Set(removed);w.items=w.items.filter(i=>!gone.has(i.id));w.starterGrants=w.starterGrants.filter(g=>!gone.has(g.itemId));return removed;
}
// Defeat resets supplies for every profile. Only the joined roster loses its remaining gear and receives a fresh starter loadout.
export function resetRunEconomy(w:WorldState,p:PlayerRecord,eventId:string,config:GameConfig,intents:EconomyIntents,newId:NewId):{lostItemIds:string[];starterItemId:string|null}{
 const grantId=boundedId('starter:'+eventId+':'+p.id);if(w.starterGrants.some(g=>g.eventId===grantId))return {lostItemIds:[],starterItemId:null};
 p.resources={coins:config.starter.coins,ore:config.starter.ore,medkits:config.starter.medkits};if(p.consumables)p.consumables={};
 const lost=w.items.filter(i=>i.ownerId===p.id&&i.location.kind!=='lost'&&(p.joined||itemCategory(config,i.catalogId)!=='run'));
 for(const i of lost)moveItem(w,i,{kind:'lost',eventId},'system','run-reset',intents.custodyInserts,newId);
 const starter=p.joined?ensureStarterLoadout(w,p,grantId,config,intents,newId):null;
 return {lostItemIds:lost.map(i=>i.id),starterItemId:starter?.itemId??null};
}
