import {ENEMY_INFO} from '../shared/enemies.js';
import type {EnemyView,Position,Resources} from '../shared/contracts.js';
import type {GameConfig} from './config.js';
import type {HDEffect,PlayerRecord,WorldState} from './state.js';
import {squadAuras,talentsOf} from './talents.js';
import {reviveLimitFor} from './mastery.js';
// Epic 9 ticket 6: effects of the purchasable talents and the boss trophies. 
// A talent acts while its id is in p.talents.taken; squad auras come only from squadAuras, so equal auras never stack. Numbers are
// starting values for the balance ticket (8).
export const TALENT={scout:'scout',tracker:'tracker',signaller:'signaller',connoisseur:'connoisseur',marksman:'marksman',finisher:'finisher',armorBreaker:'armor-breaker',suppression:'suppression',chiefHunter:'chief-hunter',secondWind:'second-wind',sapper:'sapper',spareBlueprints:'spare-blueprints',fieldKit:'field-kit',guardianAngel:'guardian-angel',prospector:'prospector',trader:'trader',quartermaster:'quartermaster',shoulderToShoulder:'shoulder-to-shoulder',banner:'banner',lastStand:'last-stand',battleCry:'battle-cry',stinger:'stinger',coldBlood:'cold-blood',stonemason:'stonemason',ashVolley:'ash-volley'} as const;
export const AURA={banner:'banner',lastStand:'last-stand',stonemason:'stonemason'} as const;
export const MARKSMAN_BONUS=.05,FINISHER_BONUS=.15,FINISHER_HP_RATIO=.3,ARMOR_BREAKER_PIERCE=.15,SUPPRESSION_SLOW=.15,SUPPRESSION_GAME_MS=1500,
 CHIEF_HUNTER_BONUS=.3,SECOND_WIND_GUARD_GAME_MS=2000,CONNOISSEUR_BONUS=.1,SAPPER_FACTOR=1.25,SPARE_BLUEPRINTS_PERCENT=80,FIELD_KIT_MEDKITS=1,
 GUARDIAN_ANGEL_RANGE=3,PROSPECTOR_ORE=1,TRADER_PERCENT=90,QUARTERMASTER_COINS=20,SHOULDER_RANGE=1.5,SHOULDER_ABSORPTION=.1,BANNER_RANGE=3,
 BANNER_BONUS=.08,LAST_STAND_CORE_RATIO=.25,LAST_STAND_BONUS=.15,BATTLE_CRY_SPEED=.2,BATTLE_CRY_GAME_MS=10000,STINGER_DPS=3,STINGER_GAME_MS=4000,
 STINGER_STACKS=3,COLD_BLOOD_BLEED_FACTOR=4/3,COLD_BLOOD_RANGE=1.5,COLD_BLOOD_SLOW=.3,STONEMASON_FACTOR=1.1,ASH_VOLLEY_EVERY=5,ASH_VOLLEY_RATIO=.2,
 ASH_VOLLEY_GAME_MS=3000;
export const hasTalent=(p:PlayerRecord|null|undefined,id:string):boolean=>!!p&&talentsOf(p).includes(id);

// D13: battle-scoped marks live in w.counters under this prefix; run-outcome drops them with the other HD counters.
export const TALENT_COUNTER_PREFIX='hd_talent_';
export const talentCounterKey=(name:'cry'|'wind'|'guard'|'angel'|'ash',playerId?:string):string=>TALENT_COUNTER_PREFIX+name+(playerId===undefined?'':'_'+playerId);
const dist=(a:Position,b:Position):number=>Math.hypot(a.x-b.x,a.y-b.y);
const onField=(p:PlayerRecord):p is PlayerRecord&{position:Position}=>p.joined&&p.deployed&&p.lifeState==='alive'&&p.position!==null;
const byId=(a:{id:string},b:{id:string}):number=>a.id<b.id?-1:a.id>b.id?1:0;

// ── D3/D4 damage ─────────────────────────────────────────────────────────────────────────────────────────────────────
/** Меткость: the hero's ranged weapon damage factor (HD and the watchtower). */
export const weaponTalentFactor=(p:PlayerRecord,melee:boolean):number=>!melee&&hasTalent(p,TALENT.marksman)?1+MARKSMAN_BONUS:1;
/** Последний рубеж: the aura is held in the squad and the core is below a quarter of its maximum (hero defense only). */
export function lastStandActive(w:WorldState,c:GameConfig):boolean {
 return w.phase==='hero-defense'&&w.core.hp>0&&w.core.hp<w.core.maxHp*LAST_STAND_CORE_RATIO&&squadAuras(w,c).has(AURA.lastStand);
}
export const lastStandInterval=(w:WorldState,intervalGameMs:number,c:GameConfig):number=>lastStandActive(w,c)?Math.round(intervalGameMs/(1+LAST_STAND_BONUS)):intervalGameMs;
/** Знамя: the aura holder is on the field and this hero (the holder included) stands within its radius. */
export function bannerActive(w:WorldState,p:PlayerRecord,c:GameConfig):boolean {
 const holderId=squadAuras(w,c).get(AURA.banner);if(!holderId||!p.position)return false;
 const holder=w.players.find(q=>q.id===holderId);
 return !!holder&&onField(holder)&&dist(holder.position,p.position)<=BANNER_RANGE+1e-9;
}
/** D3: the factor applied to a hero-defense shot when it is fired (additive bonuses). */
export function launchDamageFactor(w:WorldState,p:PlayerRecord,melee:boolean,c:GameConfig):number {
 let bonus=weaponTalentFactor(p,melee)-1;
 if(bannerActive(w,p,c))bonus+=BANNER_BONUS;
 if(lastStandActive(w,c))bonus+=LAST_STAND_BONUS;
 return 1+bonus;
}
export const isLeaderKind=(kind:EnemyView['kind']):boolean=>{const klass=ENEMY_INFO[kind]?.klass;return klass==='commander'||klass==='boss';};
/** D4: the per-target factor of a hero shot at impact (additive bonuses); `e` still holds its HP before the hit. */
export function impactDamageFactor(shooter:PlayerRecord|undefined,e:EnemyView):number {
 if(!shooter)return 1;let bonus=0;
 if(hasTalent(shooter,TALENT.finisher)&&e.hp<e.maxHp*FINISHER_HP_RATIO)bonus+=FINISHER_BONUS;
 if(hasTalent(shooter,TALENT.chiefHunter)&&isLeaderKind(e.kind))bonus+=CHIEF_HUNTER_BONUS;
 if(hasTalent(shooter,TALENT.connoisseur)&&shooter.feats?.species?.includes(e.kind))bonus+=CONNOISSEUR_BONUS;
 return 1+bonus;
}
/** Бронелом: how much aura armour a melee hit of this hero ignores. */
export const armorPierceFor=(shooter:PlayerRecord|undefined,melee:boolean):number=>melee&&hasTalent(shooter,TALENT.armorBreaker)?ARMOR_BREAKER_PIERCE:0;
/** Пепельный залп: counts the hero's ranged shots this battle; true for every fifth. */
export function nextShotIgnites(w:WorldState,p:PlayerRecord,melee:boolean):boolean {
 if(melee||!hasTalent(p,TALENT.ashVolley))return false;
 const key=talentCounterKey('ash',p.id),n=(w.counters[key]??0)+1;
 if(n>=ASH_VOLLEY_EVERY){delete w.counters[key];return true;}
 w.counters[key]=n;return false;
}

// ── D5 effects on hero-defense monsters ──────────────────────────────────────────────────────────────────────────────
/** Records the talent effects of one landed hero hit (`dealt` is the damage this target took). Dead targets get nothing. */
export function applyHitTalents(w:WorldState,c:GameConfig,shooter:PlayerRecord|undefined,e:EnemyView,hit:{melee:boolean;dealt:number;ignite:boolean}):void {
 if(!shooter||e.hp<=0||w.phase!=='hero-defense')return;
 const list=w.hdEffects??=[],now=w.gameMs;
 const add=(kind:HDEffect['kind'],magnitude:number,durationGameMs:number)=>{if(list.length<2000)list.push({enemyId:e.id,kind,sourceId:shooter.id,magnitude,createdGameMs:now,expiresGameMs:now+durationGameMs});};
 if(!hit.melee&&hasTalent(shooter,TALENT.suppression)){
  const own=list.find(f=>f.enemyId===e.id&&f.kind==='slow'&&f.sourceId===shooter.id);
  if(own){own.createdGameMs=now;own.expiresGameMs=now+SUPPRESSION_GAME_MS;}else add('slow',SUPPRESSION_SLOW,SUPPRESSION_GAME_MS);
 }
 if(hit.melee&&hasTalent(shooter,TALENT.stinger)){
  const stacks=list.filter(f=>f.enemyId===e.id&&f.kind==='poison'&&f.expiresGameMs>now);
  if(stacks.length>=STINGER_STACKS){const oldest=stacks.reduce((a,b)=>b.createdGameMs<a.createdGameMs?b:a);oldest.sourceId=shooter.id;oldest.createdGameMs=now;oldest.expiresGameMs=now+STINGER_GAME_MS;}
  else add('poison',STINGER_DPS,STINGER_GAME_MS);
 }
 if(hit.ignite&&hit.dealt>0){
  const burning=list.filter(f=>f.enemyId===e.id&&f.kind==='burn'&&f.expiresGameMs>now).reduce((sum,f)=>sum+f.magnitude,0);
  const dps=Math.min(c.combat.maxBurnDps-burning,hit.dealt*ASH_VOLLEY_RATIO);
  if(dps>1e-9)add('burn',Math.round(dps*1e6)/1e6,ASH_VOLLEY_GAME_MS);
 }
 if(!list.length)delete w.hdEffects;
}
/** Холодная кровь and Подавление: the speed factor of one hero-defense monster now (1 = not slowed). */
export function hdSpeedFactor(w:WorldState,c:GameConfig,e:EnemyView):number {
 let slow=0;
 for(const f of w.hdEffects??[])if(f.kind==='slow'&&f.enemyId===e.id&&f.expiresGameMs>w.gameMs&&f.magnitude>slow)slow=f.magnitude;
 for(const p of w.players)if(onField(p)&&hasTalent(p,TALENT.coldBlood)&&dist(p.position,e.position)<=COLD_BLOOD_RANGE+1e-9){
  const resisted=COLD_BLOOD_SLOW*(1-(e.resistances.find(r=>r.kind==='frost-slow')?.reductionRatio??0));if(resisted>slow)slow=resisted;
 }
 return slow>0?Math.max(c.combat.minimumSpeedRatio,1-Math.min(c.combat.maxSlow,slow)):1;
}
/** The public mirror of the HD talent effects (slow and burn; poison is not shown). */
export function mirrorHDEffects(w:WorldState):void {
 const now=w.gameMs,active=(w.hdEffects??[]).filter(f=>f.expiresGameMs>now&&f.kind!=='poison');
 for(const e of w.enemies){
  const own=active.filter(f=>f.enemyId===e.id),out:EnemyView['effects']=[];
  const slow=own.filter(f=>f.kind==='slow'),burn=own.filter(f=>f.kind==='burn');
  if(slow.length)out.push({kind:'slow',magnitude:Math.max(...slow.map(f=>f.magnitude)),remainingGameMs:Math.max(...slow.map(f=>f.expiresGameMs))-now});
  if(burn.length)out.push({kind:'burn',magnitude:Math.round(burn.reduce((sum,f)=>sum+f.magnitude,0)*1e6)/1e6,remainingGameMs:Math.max(...burn.map(f=>f.expiresGameMs))-now});
  if(out.length||e.effects.length)e.effects=out;
 }
}

// ── D6/D7 hero protection ────────────────────────────────────────────────────────────────────────────────────────────
/** Второе дыхание: the hero is inside its 2-second guard. */
export const heroGuarded=(w:WorldState,p:PlayerRecord):boolean=>(w.counters[talentCounterKey('guard',p.id)]??0)>w.gameMs;
/** Плечом к плечу: extra absorption while another living deployed hero stands within 1.5 cells. */
export function shoulderAbsorption(w:WorldState,p:PlayerRecord):number {
 if(!hasTalent(p,TALENT.shoulderToShoulder)||!p.position)return 0;
 return w.players.some(q=>q.id!==p.id&&onField(q)&&dist(q.position,p.position!)<=SHOULDER_RANGE+1e-9)?SHOULDER_ABSORPTION:0;
}
/** Второе дыхание: once per battle a wounding hit leaves 1 HP; marks the battle and starts the guard. */
export function useSecondWind(w:WorldState,p:PlayerRecord):boolean {
 const key=talentCounterKey('wind',p.id);
 if(!hasTalent(p,TALENT.secondWind)||w.counters[key])return false;
 w.counters[key]=1;w.counters[talentCounterKey('guard',p.id)]=w.gameMs+SECOND_WIND_GUARD_GAME_MS;return true;
}
/** Холодная кровь: the bleed of this hero, on the 50 ms grid (45 s → 60 s). */
export const bleedGameMsFor=(p:PlayerRecord,c:GameConfig):number=>hasTalent(p,TALENT.coldBlood)?Math.round(c.injury.bleedGameMs*COLD_BLOOD_BLEED_FACTOR/c.clock.fixedStepMs)*c.clock.fixedStepMs:c.injury.bleedGameMs;
/** Ангел-хранитель: the nearest unused living deployed ally holder within 3 cells who may still revive the fallen hero this battle. */
export function guardianAngelFor(w:WorldState,fallen:PlayerRecord,c:GameConfig):PlayerRecord|undefined {
 if(w.phase!=='hero-defense'||fallen.lifeState!=='wounded'||!fallen.position)return undefined;
 const at=fallen.position;
 return w.players.filter(q=>q.id!==fallen.id&&onField(q)&&hasTalent(q,TALENT.guardianAngel)&&!w.counters[talentCounterKey('angel',q.id)]&&
  dist(q.position!,at)<=GUARDIAN_ANGEL_RANGE+1e-9&&fallen.reviveCountThisWave<reviveLimitFor(q,c)).sort((a,b)=>dist(a.position!,at)-dist(b.position!,at)||byId(a,b))[0];
}
export const markGuardianAngel=(w:WorldState,angel:PlayerRecord):void=>{w.counters[talentCounterKey('angel',angel.id)]=1;};

// ── D8 Боевой клич ───────────────────────────────────────────────────────────────────────────────────────────────────
/** At the start of a hero defense: a deployed holder gives the squad 10 s of +20% movement speed (holders do not stack). */
export function startBattleCry(w:WorldState):void {
 if(w.phase==='hero-defense'&&w.players.some(p=>p.joined&&p.deployed&&hasTalent(p,TALENT.battleCry)))w.counters[talentCounterKey('cry')]=w.gameMs+BATTLE_CRY_GAME_MS;
}
export const battleCryFactor=(w:WorldState|undefined):number=>w&&w.phase==='hero-defense'&&(w.counters[talentCounterKey('cry')]??0)>w.gameMs?1+BATTLE_CRY_SPEED:1;

// ── D9 Каменщик ──────────────────────────────────────────────────────────────────────────────────────────────────────
/** Brings the walls and the core to the base or +10% maximum: the bonus is added to or taken from the current HP (a living hull keeps at
 * least 1 HP), a destroyed segment stays at 0. Hulls with another maximum (old saves, admin) are left alone. */
export function syncStonemason(w:WorldState,c:GameConfig):boolean {
 const factor=squadAuras(w,c).has(AURA.stonemason)?STONEMASON_FACTOR:1;let changed=false;
 const sync=(h:{hp:number;maxHp:number},base:number)=>{
  const plain=base,raised=Math.round(base*STONEMASON_FACTOR),target=Math.round(base*factor);
  if(h.maxHp===target||h.maxHp!==plain&&h.maxHp!==raised)return;
  if(h.hp>0)h.hp=Math.max(1,Math.min(target,h.hp+target-h.maxHp));
  h.maxHp=target;changed=true;
 };
 for(const wall of w.walls)sync(wall,c.combat.wallHp);
 sync(w.core,c.combat.coreHp);
 return changed;
}

// ── D10/D11 supply and engineering ───────────────────────────────────────────────────────────────────────────────────
export const prospectorOre=(p:PlayerRecord):number=>hasTalent(p,TALENT.prospector)?PROSPECTOR_ORE:0;
/** Торговец: the price of one shop unit (coins and ore, rounded up). Sell prices never change. */
export function traderPrice(p:PlayerRecord,cost:Resources):Resources {
 if(!hasTalent(p,TALENT.trader))return {coins:cost.coins,ore:cost.ore,medkits:cost.medkits};
 const price=(x:number)=>Math.ceil(x*TRADER_PERCENT/100);return {coins:price(cost.coins),ore:price(cost.ore),medkits:cost.medkits};
}
/** Интендант and Полевая аптечка: the Preparation that follows a victory. */
export function grantPreparationSupplies(w:WorldState):void {
 for(const p of w.players){
  if(!p.joined)continue;
  if(hasTalent(p,TALENT.quartermaster))p.resources.coins+=QUARTERMASTER_COINS;
  if(hasTalent(p,TALENT.fieldKit))p.resources.medkits+=FIELD_KIT_MEDKITS;
 }
}
/** Сапёр: the hit factor of a spikes tower owned by a holder. */
export function sapperFactor(w:WorldState,tower:{kind:string;ownerId:string}):number {
 return tower.kind==='spikes'&&hasTalent(w.players.find(p=>p.id===tower.ownerId),TALENT.sapper)?SAPPER_FACTOR:1;
}
/** Запасные чертежи: the build price while the hero owns no tower on the current TD map. */
export function blueprintPrice(w:WorldState,p:PlayerRecord,cost:Resources):Resources {
 if(!hasTalent(p,TALENT.spareBlueprints)||w.towers.some(t=>t.ownerId===p.id))return {coins:cost.coins,ore:cost.ore,medkits:cost.medkits};
 const price=(x:number)=>Math.ceil(x*SPARE_BLUEPRINTS_PERCENT/100);return {coins:price(cost.coins),ore:price(cost.ore),medkits:price(cost.medkits)};
}
