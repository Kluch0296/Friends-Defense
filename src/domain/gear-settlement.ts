import type {CustodyEntry} from '../shared/contracts.js';
import type {GameConfig} from './config.js';
import type {WorldState,PlayerRecord,ItemInstance} from './state.js';
import {moveItem,leavesWithHero,DEPARTURE_POLICY,catalogItem,itemAuthority,equipItem,SLOT_FOR,weaponSkillMet} from './economy.js';
import type {DeparturePolicy,NewId,EconomyIntents} from './economy.js';
import {gearEvent} from './gear-rescue.js';
import {awardGearRescue} from './achievements.js';
import {byId} from './map.js';

// Battle-end gear settlement and owner-storage delivery. This is the one place that moves battle cargo,
// bags and owner storage at a phase boundary:
// - settleRunOutcome (run-outcome.ts) calls settleBattleGear once per HD outcome, victory or defeat; a later protected-admin forced
//   outcome reuses that same call (ticket 7.x) instead of a second rule set;
// - discharge (medical.ts dischargeReadyPatients) and the Preparation sweep (deliverEligibleStorage) call deliverOwnerStorage.
// Which of an evacuated hero's own items leave with the hero stays in economy.ts DEPARTURE_POLICY (user decision D15); the run reset of
// a defeat stays in economy.ts resetRunEconomy. Bags and lost tombstones are never delivered: an owner cannot reclaim unrescued gear.
export type BattleResult='victory'|'defeat';
export type BattleGearSummary={returned:string[];stored:string[];lost:string[]};

/** Settles every battle-bound item once at the end of the current HD, before the destination is applied (phase, wave, map, bags and
 * player deployment still describe the source battle). In world item order:
 * - an evacuated hero's own gear chosen by the departure policy goes to owner storage on victory ('wave-end-wounded-stored')
 *   and is lost on defeat ('wave-end-wounded-loss');
 * - every item still in a bag is lost ('wave-end-uncollected'), on victory and on defeat;
 * - carried rescue cargo is lost on defeat ('defeat-carried-loss') or when its carrier is no longer a joined, source-wave carrier that is
 *   alive or was evacuated wounded at this battle end ('wave-end-carried-loss'; U5: a wounded carrier still holds its cargo at the victory);
 *   otherwise it returns for its original owner ('wave-end-return', actor = carrier): into a living eligible owner's inventory, else into
 *   that owner's storage until an eligible Preparation deployment (deliverOwnerStorage).
 * Afterwards no item is in a bag or rescue cargo. Other owner inventory, equipment and storage are untouched here (a defeat run reset follows). */
export function settleBattleGear(w:WorldState,result:BattleResult,evacuated:ReadonlySet<string>,eventId:string,config:GameConfig,custody:CustodyEntry[],newId:NewId,policy:DeparturePolicy=DEPARTURE_POLICY):BattleGearSummary{
 if(w.phase!=='hero-defense')throw new Error('INVALID_GEAR_SETTLEMENT');
 const sourceWaveId=w.waveId,summary:BattleGearSummary={returned:[],stored:[],lost:[]};
 const lose=(item:ItemInstance,cause:string)=>{moveItem(w,item,{kind:'lost',eventId},'system',cause,custody,newId);w.stats.gearLost++;summary.lost.push(item.id);};
 for(const item of [...w.items]){const location=item.location;
  if(evacuated.has(item.ownerId)&&leavesWithHero(item,item.ownerId,'wave-end-evacuation',config,policy)){
   if(result==='defeat'){lose(item,'wave-end-wounded-loss');continue;}
   moveItem(w,item,{kind:'storage',playerId:item.ownerId},'system','wave-end-wounded-stored',custody,newId);w.stats.gearReturned++;summary.stored.push(item.id);continue;
  }
  if(location.kind==='bag'){lose(item,'wave-end-uncollected');continue;}
  if(location.kind!=='rescued')continue;
  if(result==='defeat'){lose(item,'defeat-carried-loss');continue;}
  const carrier=w.players.find(p=>p.id===location.carrierId),owner=w.players.find(p=>p.id===item.ownerId);
  if(!carrier||carrier.lifeState!=='alive'&&!evacuated.has(carrier.id)||!carrier.joined||carrier.eligibleWaveId!==sourceWaveId){lose(item,'wave-end-carried-loss');continue;}
  const toInventory=owner?.lifeState==='alive'&&owner.joined&&owner.eligibleWaveId===sourceWaveId;
  moveItem(w,item,toInventory?{kind:'inventory',playerId:item.ownerId}:{kind:'storage',playerId:item.ownerId},carrier.id,'wave-end-return',custody,newId);w.stats.gearReturned++;if(carrier.id!==item.ownerId)awardGearRescue(w,carrier);
  (toInventory?summary.returned:summary.stored).push(item.id);
 }
 return summary;
}

/** A Preparation step in the home camp (never a TD map or a battle map). It is the one world gate shared by the hospital discharge
 * (medical.ts dischargeReadyPatients) and owner-storage delivery (storageDeliveryEligible below; ticket 5.4, review 5.3 F8). The engine
 * runs both only on running steps, so a paused Preparation waits for its resume. */
export function homePreparation(w:WorldState):boolean {
 return w.phase==='preparation'&&w.map.kind!=='td'&&w.map.id===w.homeMap.id;
}

/** An eligible Preparation deployment: joined, alive and deployed in the camp of a running Preparation for the current wave. Only then
 * does owner storage become personal inventory again (GDD §8 "hospitalized owners receive it only at their next valid Preparation
 * deployment"); a hospitalized, wounded, departed or not-yet-deployed owner keeps waiting. */
export function storageDeliveryEligible(w:WorldState,p:PlayerRecord):boolean {
 return homePreparation(w)&&p.joined&&p.lifeState==='alive'&&p.deployed&&p.deployedMapId===w.map.id&&p.position!==null&&p.eligibleWaveId===w.waveId&&p.excludedWaveId!==w.waveId;
}

/** Moves every storage item of an eligible owner into that owner's inventory, once (expected-location custody 'storage-delivery'), and
 * reports it with one public 'gear-return' event. Then, in the same item id order, each delivered usable weapon, armor or gear item is
 * equipped into its matching slot only while that slot is empty (user decision F1, ticket 5.3 R1): the first delivered item of a slot takes
 * it, an occupied slot keeps its item and the delivered one stays in inventory. The equip goes through economy.ts equipItem (custody
 * 'equip', actor 'system') and never displaces an item. Bags, carried cargo and lost tombstones are never touched. Returns the moved ids. */
export function deliverOwnerStorage(w:WorldState,p:PlayerRecord,config:GameConfig,custody:CustodyEntry[],newId:NewId):string[] {
 if(!storageDeliveryEligible(w,p))return [];
 const stored=w.items.filter(i=>i.ownerId===p.id&&i.location.kind==='storage').sort(byId);
 for(const item of stored)moveItem(w,item,{kind:'inventory',playerId:p.id},'system','storage-delivery',custody,newId,{kind:'storage',playerId:p.id});
 for(const item of stored)wearIfSlotEmpty(w,p,item,config,custody,newId);
 if(stored.length)gearEvent(w,'gear-return',null,p.id,p.position,stored.length,'storage-delivery');
 return stored.map(i=>i.id);
}
/** The delivery's empty-slot rule, with the owner authority, wearable categories and slot mapping of a manual !экипировать. */
function wearIfSlotEmpty(w:WorldState,p:PlayerRecord,item:ItemInstance,config:GameConfig,custody:CustodyEntry[],newId:NewId):boolean {
 const category=catalogItem(config,item.catalogId)?.category;if(category!=='weapon'&&category!=='armor'&&category!=='gear')return false;
 if(item.location.kind!=='inventory'||!itemAuthority(w,p.id,item.id,'equip').ok||!weaponSkillMet(p,item.catalogId,config))return false;
 const slot=SLOT_FOR[category];if(w.items.some(i=>i.location.kind==='equipped'&&i.location.playerId===p.id&&i.location.slot===slot))return false;
 equipItem(w,p,item,config,custody,newId,'system');return true;
}

/** Preparation sweep (engine bleed seam, after discharge): delivers waiting storage to every owner at an eligible deployment, e.g. a
 * hero who joined late or rejoined after the victory that secured its gear. Hospital discharge delivers its own storage itself, before
 * its starter check. One pass over the items finds the owners that hold storage (ticket 5.4, review 5.3 F6); only they are visited, in
 * player id order, so a step where every storage owner is still waiting (hospitalized or away) costs one item scan. A delivery moves
 * only its own owner's items, so the owner set stays exact during the loop and the result equals visiting every player. */
export function deliverEligibleStorage(w:WorldState,config:GameConfig,intents:Pick<EconomyIntents,'custodyInserts'>,newId:NewId):boolean {
 if(w.phase!=='preparation')return false;
 const owners=new Set<string>();for(const i of w.items)if(i.location.kind==='storage')owners.add(i.ownerId);if(!owners.size)return false;
 let changed=false;for(const p of [...w.players].sort(byId))if(owners.has(p.id)&&deliverOwnerStorage(w,p,config,intents.custodyInserts,newId).length)changed=true;return changed;
}
