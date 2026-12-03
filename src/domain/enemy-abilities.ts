import {createHash} from 'node:crypto';
import type {Cell,EnemyView,Position} from '../shared/contracts.js';
import type {EnemyAbility} from '../shared/enemies.js';
import type {GameConfig} from './config.js';
import type {WorldState} from './state.js';
import {distance} from './map.js';
import {currentThreatLock,r6,threatMultipliersFor} from './difficulty.js';

// Monster abilities. Auras, rage, regeneration, tower suppression are pure functions of positions and game time, so they
// need no stored timers; only shields, rebirth and summon pacing are state on the enemy. Used by both the TD and the Hero Defense step.
type Def=GameConfig['combat']['enemies'][number];
type AbilityOf<K extends EnemyAbility['kind']>=Extract<EnemyAbility,{kind:K}>;

const NO_ABILITIES:readonly EnemyAbility[]=[];
const defCache=new WeakMap<GameConfig,Map<string,Def>>();
export function defOf(c:GameConfig,kind:string):Def|undefined {
 let map=defCache.get(c);if(!map){map=new Map(c.combat.enemies.map(e=>[e.kind,e]));defCache.set(c,map);}
 return map.get(kind);
}
/** A flying monster passes over spikes: they neither trigger on it nor hit it. */
export const isFlying=(c:GameConfig,kind:string):boolean=>defOf(c,kind)?.flying===true;
/** A bleed-immune monster (bone knights, stone golems) never starts a spikes bleed. */
export const isBleedImmune=(c:GameConfig,kind:string):boolean=>defOf(c,kind)?.bleedImmune===true;
export const abilitiesOf=(c:GameConfig,kind:string):readonly EnemyAbility[]=>defOf(c,kind)?.abilities??NO_ABILITIES;
export function abilityOf<K extends EnemyAbility['kind']>(c:GameConfig,kind:string,ability:K):AbilityOf<K>|undefined {
 return abilitiesOf(c,kind).find((a):a is AbilityOf<K>=>a.kind===ability);
}
const hex=(seed:unknown)=>createHash('sha256').update(JSON.stringify(seed)).digest('hex');
/** Deterministic 0..1 roll for one hit on one enemy (evasion). */
export const hitRoll=(enemyId:string,key:unknown):number=>parseInt(hex([enemyId,key]).slice(0,13),16)/2**52;

export interface EnemyInit {id:string;position:Position;routeId:string|null;routeProgress:number|null;targetId?:string|null;summonerId?:string}
/** The one place an enemy is built from its catalog row: wave multipliers, boss team scaling, shield, summon pacing. */
export function createEnemy(w:WorldState,c:GameConfig,def:Def,init:EnemyInit):EnemyView {
 const m=threatMultipliersFor(w),players=currentThreatLock(w)?.effectivePlayers??1,scale=def.bossOnly?1+c.combat.waves.bossHpPerPlayer*Math.max(0,players-1):1;
 const hp=m.hp===1&&scale===1?def.hp:Math.round(def.hp*m.hp*scale),damage=m.damage===1?def.damage:Math.round(def.damage*m.damage*100)/100,speed=m.speed===1?def.speed:r6(def.speed*m.speed);
 const resistances:EnemyView['resistances']=[{kind:'ballistic-damage',reductionRatio:def.ballisticResistance},{kind:'frost-damage',reductionRatio:def.frostResistance},{kind:'frost-slow',reductionRatio:def.slowResistance}];
 if(def.fireResistance)resistances.push({kind:'fire-damage',reductionRatio:def.fireResistance});
 const e:EnemyView={id:init.id,kind:def.kind,position:{...init.position},hp,maxHp:hp,routeId:init.routeId,damage,speedCellsPerGameSecond:speed,attackIntervalGameMs:def.intervalGameMs,attackRangeCells:def.range,resistances,routeProgress:init.routeProgress,targetId:init.targetId??null,effects:[]};
 const shield=def.abilities?.find((a):a is AbilityOf<'shield'>=>a.kind==='shield');
 if(shield){const amount=Math.round(shield.amount*m.hp*scale);e.shield=amount;e.maxShield=amount;}
 const summon=def.abilities?.find((a):a is AbilityOf<'summon'>=>a.kind==='summon');
 if(summon)e.summonDueGameMs=w.gameMs+summon.everyGameMs;
 if(init.summonerId!==undefined)e.summonerId=init.summonerId;
 return e;
}

/** Shield, armor aura and evasion applied to one hit of `raw` damage. A `roll` of null (burn, poison) cannot be evaded. */
export function applyHit(c:GameConfig,e:EnemyView,raw:number,roll:number|null,pierce=false,armorPierce=0):{hpDamage:number;dealt:number;evaded:boolean} {
 const evasion=abilityOf(c,e.kind,'evasion');
 // A piercing hit (the ballista) cannot be dodged and ignores armour auras; a shield still soaks it.
 if(!pierce&&roll!==null&&evasion&&roll<evasion.chance)return {hpDamage:0,dealt:0,evaded:true};
 // armorPierce (Бронелом, ticket 9.6) lowers the aura armour this hit meets.
 let amount=raw*(1-(pierce?0:Math.max(0,(e.buff?.armor??0)-armorPierce))),absorbed=0;
 if(e.shield!==undefined&&e.shield>0){absorbed=Math.min(e.shield,amount);e.shield=e.shield-absorbed<1e-9?0:e.shield-absorbed;amount-=absorbed;}
 return {hpDamage:amount,dealt:absorbed+Math.min(e.hp,amount),evaded:false};
}

/** Rebirth: a first death restores part of the health instead. Returns whether the enemy rose. */
export function tryRebirth(c:GameConfig,e:EnemyView):boolean {
 const a=abilityOf(c,e.kind,'rebirth');if(!a||e.reborn)return false;
 e.reborn=true;e.hp=Math.max(1,Math.ceil(e.maxHp*a.hpRatio));return true;
}

/** Death-heal and split. `spawn` places a child (TD registers it in the schedule) and says whether it was admitted. */
export function deathEffects(w:WorldState,c:GameConfig,e:EnemyView,spawn:(child:EnemyView)=>boolean):void {
 for(const a of abilitiesOf(c,e.kind)){
  if(a.kind==='death-heal'){
   for(const ally of w.enemies)if(ally.id!==e.id&&ally.hp>0&&distance(ally.position,e.position)<=a.radius)ally.hp=Math.min(ally.maxHp,ally.hp+a.amount);
  }else if(a.kind==='split'){
   const def=defOf(c,a.spawn);if(!def)continue;
   for(let i=0;i<a.count;i++){
    const child=createEnemy(w,c,def,{id:'spl_'+hex([e.id,i]).slice(0,24),position:{x:e.position.x+(i-(a.count-1)/2)*0.15,y:e.position.y},routeId:e.routeId,routeProgress:e.routeProgress,summonerId:e.id});
    spawn(child);
   }
  }
 }
}

export const siegeMultiplier=(c:GameConfig,e:EnemyView):number=>abilityOf(c,e.kind,'siege')?.multiplier??1;
export const explodeOf=(c:GameConfig,e:EnemyView)=>abilityOf(c,e.kind,'explode');

/**
 * One 50 ms step of every living enemy's passive abilities: aura buffs and rage (stored as e.buff for movement, attack and hit code),
 * regeneration and healing auras, and summoning. `spawn` admits a summoned child (false when the wave is at its enemy limit).
 */
export function stepEnemyAbilities(w:WorldState,c:GameConfig,spawn:(child:EnemyView)=>boolean):boolean {
 const alive=w.enemies.filter(e=>e.hp>0);if(!alive.length)return false;
 type Source={e:EnemyView;radius:number;value:number};
 const haste:Source[]=[],armor:Source[]=[],rage:Source[]=[],heal:Source[]=[];
 for(const e of alive)for(const a of abilitiesOf(c,e.kind)){
  if(a.kind==='aura-haste')haste.push({e,radius:a.radius,value:a.bonus});else if(a.kind==='aura-armor')armor.push({e,radius:a.radius,value:a.reduction});else if(a.kind==='aura-rage')rage.push({e,radius:a.radius,value:a.bonus});else if(a.kind==='aura-heal')heal.push({e,radius:a.radius,value:a.hpPerSec});
 }
 const strongest=(sources:Source[],e:EnemyView):number=>{
  let best=0;for(const s of sources)if(s.e!==e&&s.value>best&&distance(s.e.position,e.position)<=s.radius)best=s.value;return best;
 };
 const dt=c.clock.fixedStepMs;let changed=false;
 for(const e of alive){
  const abilities=abilitiesOf(c,e.kind);
  let speed=1+strongest(haste,e),damage=1+strongest(rage,e);const armorValue=Math.min(0.75,strongest(armor,e));
  let rate=strongest(heal,e);
  const burning=e.effects.some(f=>f.kind==='burn');
  for(const a of abilities){
   if(a.kind==='enrage'&&e.hp/e.maxHp<=a.belowHpRatio){speed*=1+a.speedBonus;damage*=1+a.damageBonus;}
   else if(a.kind==='regen'&&!(a.pausedByBurn&&burning))rate+=a.hpPerSec;
  }
  if(speed!==1||damage!==1||armorValue>0)e.buff={speed:r6(speed),damage:r6(damage),armor:r6(armorValue)};else if(e.buff)delete e.buff;
  if(rate>0&&e.hp<e.maxHp){e.hp=Math.min(e.maxHp,e.hp+rate*dt/1000);changed=true;}
  const summon=abilities.find((a):a is AbilityOf<'summon'>=>a.kind==='summon');
  if(summon&&e.summonDueGameMs!==undefined&&w.gameMs>=e.summonDueGameMs){
   e.summonDueGameMs=w.gameMs+summon.everyGameMs;
   const def=defOf(c,summon.spawn),living=w.enemies.filter(x=>x.hp>0&&x.summonerId===e.id).length;
   if(def)for(let i=0;i<summon.count&&living+i<summon.maxAlive;i++){
    const n=(e.summoned??0)+1;e.summoned=n;
    const child=createEnemy(w,c,def,{id:'sum_'+hex([e.id,n]).slice(0,24),position:e.position,routeId:e.routeId,routeProgress:e.routeProgress,summonerId:e.id});
    if(spawn(child))changed=true;else{e.summoned=n-1;break;}
   }
  }
 }
 return changed;
}

// ── Tower suppression ────────────────────────────────────────────────────────────────────────────────────────────────
interface Suppressor {x:number;y:number;phase:number;a:AbilityOf<'tower-corrode'>|AbilityOf<'tower-jam'>|AbilityOf<'tower-lull'>}
const suppressorCache=new WeakMap<WorldState,{gameMs:number;count:number;list:Suppressor[]}>();
// Movement can change suppression without changing the clock or the number of enemies.
export function invalidateTowerSuppression(w:WorldState):void {suppressorCache.delete(w);}
function suppressors(w:WorldState,c:GameConfig):Suppressor[] {
 const hit=suppressorCache.get(w);if(hit&&hit.gameMs===w.gameMs&&hit.count===w.enemies.length)return hit.list;
 const list:Suppressor[]=[];
 for(const e of w.enemies){if(e.hp<=0)continue;for(const a of abilitiesOf(c,e.kind))if(a.kind==='tower-corrode'||a.kind==='tower-jam'||a.kind==='tower-lull')list.push({x:e.position.x,y:e.position.y,phase:a.kind==='tower-jam'?parseInt(hex(e.id).slice(0,8),16)%a.periodGameMs:0,a});}
 suppressorCache.set(w,{gameMs:w.gameMs,count:w.enemies.length,list});return list;
}
export interface TowerSuppression {jammed:boolean;damage:number;rate:number}
const NEUTRAL:TowerSuppression={jammed:false,damage:1,rate:1};
/** What the monsters nearby do to a tower (or a sentry) at this cell right now. */
/** A beacon's aura at a tower's cell: the strongest damage and rate bonus of the beacons in reach (they do not stack), and whether the tower is cleansed of suppression. */
export interface TowerAura {damage:number;rate:number;cleansed:boolean}
const NO_AURA:TowerAura={damage:0,rate:0,cleansed:false};
export function towerAura(w:WorldState,c:GameConfig,cell:Cell):TowerAura {
 if(!w.towers.length)return NO_AURA;
 const def=c.catalogs.towers.find(t=>t.kind==='beacon'),level=def?.levels[0];if(!def||!level)return NO_AURA;
 const at={x:cell.x+0.5,y:cell.y+0.5};let damage=0,rate=0,cleansed=false;
 const bonus=(kind:string)=>level.effects.find(x=>x.kind===kind)?.magnitude??0,hasCleanse=level.effects.some(x=>x.kind==='cleanse');
 for(const b of w.towers){
  if(b.kind!=='beacon'||(b.cell.x===cell.x&&b.cell.y===cell.y))continue;
  if(distance(at,{x:b.cell.x+0.5,y:b.cell.y+0.5})>level.rangeCells)continue;
  damage=Math.max(damage,bonus('aura-damage'));rate=Math.max(rate,bonus('aura-rate'));if(hasCleanse)cleansed=true;
 }
 return damage||rate||cleansed?{damage,rate,cleansed}:NO_AURA;
}
export function towerSuppression(w:WorldState,c:GameConfig,cell:Cell):TowerSuppression {
 const list=suppressors(w,c);if(!list.length)return NEUTRAL;
 if(towerAura(w,c,cell).cleansed)return NEUTRAL;
 const at={x:cell.x+0.5,y:cell.y+0.5};let jammed=false,damage=1,rate=1;
 for(const s of list){
  if(distance(at,s)>s.a.radius)continue;
  if(s.a.kind==='tower-corrode')damage=Math.min(damage,1-s.a.reduction);
  else if(s.a.kind==='tower-lull')rate=Math.min(rate,1-s.a.slowdown);
  else if((w.gameMs+s.phase)%s.a.periodGameMs<s.a.durationGameMs)jammed=true;
 }
 return jammed||damage!==1||rate!==1?{jammed,damage,rate}:NEUTRAL;
}
export const isSuppressed=(s:TowerSuppression):boolean=>s.jammed||s.damage!==1||s.rate!==1;
