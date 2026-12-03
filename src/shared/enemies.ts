// Static enemy metadata shared by the server, the config check and the browser. Balance numbers live in config/game.json (combat.enemies).
// Shared enemy IDs, names and sizes.
export const ENEMY_KINDS=['runner','fighter','frost-resistant','brute','gnat-swarm','stone-beetle','bog-slime','slimeling','spitter','shieldbearer','drummer','wolf-rider','sapper','moss-troll','banner-bearer','shaman','rust-mite','ember-imp','wraith','spore-bloom','brood-mother','fog-wisp','berserker','bone-knight','lull-moth','captain','earth-golem','ram','high-shaman','boss-warlord','boss-hive-queen','boss-lich','boss-colossus','boss-dragon'] as const;
export type EnemyKind=typeof ENEMY_KINDS[number];
export type EnemyFamily='beast'|'hive'|'swamp'|'horde'|'undead'|'stone'|'ember';
export type EnemyClass='swarm'|'standard'|'support'|'disruptor'|'heavy'|'commander'|'boss';
export interface EnemyInfo {name:string;family:EnemyFamily;klass:EnemyClass;size:number;tags:readonly string[]}
export const ENEMY_INFO:Record<EnemyKind,EnemyInfo>={
 'runner':{name:'Бегун',family:'beast',klass:'standard',size:0.7,tags:['swarm']},
 'fighter':{name:'Боец',family:'beast',klass:'standard',size:0.7,tags:['horde']},
 'frost-resistant':{name:'Морозостойкий',family:'ember',klass:'standard',size:0.85,tags:[]},
 'brute':{name:'Громила',family:'beast',klass:'heavy',size:1,tags:['siege']},
 'gnat-swarm':{name:'Мошкара',family:'hive',klass:'swarm',size:0.45,tags:['swarm','hive']},
 'stone-beetle':{name:'Жук-панцирник',family:'hive',klass:'standard',size:0.9,tags:['siege','hive']},
 'bog-slime':{name:'Болотный слизень',family:'swamp',klass:'standard',size:0.9,tags:['marsh']},
 'slimeling':{name:'Слизнячок',family:'swamp',klass:'swarm',size:0.5,tags:[]},
 'spitter':{name:'Плевун',family:'swamp',klass:'standard',size:0.8,tags:['marsh']},
 'shieldbearer':{name:'Щитоносец',family:'horde',klass:'standard',size:0.95,tags:['horde']},
 'drummer':{name:'Барабанщик',family:'horde',klass:'support',size:0.95,tags:['horde']},
 'wolf-rider':{name:'Волчий наездник',family:'horde',klass:'standard',size:0.9,tags:['swarm','horde']},
 'sapper':{name:'Подрывник',family:'horde',klass:'standard',size:0.7,tags:['siege','horde']},
 'moss-troll':{name:'Мшистый тролль',family:'swamp',klass:'heavy',size:1.2,tags:['marsh']},
 'banner-bearer':{name:'Знаменосец',family:'horde',klass:'commander',size:1,tags:['horde']},
 'shaman':{name:'Знахарь',family:'swamp',klass:'support',size:0.9,tags:['marsh','horde']},
 'rust-mite':{name:'Ржавчинник',family:'hive',klass:'disruptor',size:0.65,tags:['hive']},
 'ember-imp':{name:'Огненный бес',family:'ember',klass:'standard',size:0.7,tags:['swarm','inferno']},
 'wraith':{name:'Призрак',family:'undead',klass:'standard',size:0.8,tags:['haunt']},
 'spore-bloom':{name:'Споровик',family:'swamp',klass:'support',size:0.85,tags:['marsh']},
 'brood-mother':{name:'Матка',family:'hive',klass:'support',size:1.3,tags:['hive']},
 'fog-wisp':{name:'Туманный огонёк',family:'undead',klass:'disruptor',size:0.7,tags:['haunt']},
 'berserker':{name:'Берсерк',family:'horde',klass:'standard',size:1,tags:['horde']},
 'bone-knight':{name:'Костяной рыцарь',family:'undead',klass:'heavy',size:1,tags:['haunt']},
 'lull-moth':{name:'Сонная моль',family:'undead',klass:'disruptor',size:0.75,tags:['haunt']},
 'captain':{name:'Сотник',family:'horde',klass:'commander',size:1.3,tags:['horde']},
 'earth-golem':{name:'Земляной голем',family:'stone',klass:'heavy',size:1.5,tags:['siege']},
 'ram':{name:'Таран',family:'horde',klass:'heavy',size:1.6,tags:['siege','horde']},
 'high-shaman':{name:'Верховный шаман',family:'swamp',klass:'commander',size:1.2,tags:['marsh','haunt']},
 'boss-warlord':{name:'Вождь Орды Гракх',family:'horde',klass:'boss',size:2.4,tags:['horde']},
 'boss-hive-queen':{name:'Королева Улья Ксиррак',family:'hive',klass:'boss',size:2.8,tags:['hive']},
 'boss-lich':{name:'Лич Мороза Вельгорн',family:'undead',klass:'boss',size:2.4,tags:['haunt']},
 'boss-colossus':{name:'Каменный Колосс Горн',family:'stone',klass:'boss',size:3.4,tags:['siege']},
 'boss-dragon':{name:'Пепельный Змей Игнар',family:'ember',klass:'boss',size:3.6,tags:['inferno']}
};
export const isEnemyKind=(value:unknown):value is EnemyKind=>typeof value==='string'&&Object.hasOwn(ENEMY_INFO,value);
export const ENEMY_NAME=(kind:EnemyKind):string=>ENEMY_INFO[kind].name;

export const ORIGINAL_ENEMY_SPRITE:Partial<Record<EnemyKind,string>>={runner:'runner',fighter:'runner',brute:'brute','frost-resistant':'armored'};
export function enemyAtlasSprite(kind:EnemyKind):string{
 const original=ORIGINAL_ENEMY_SPRITE[kind];if(original)return original;
 const {family,size}=ENEMY_INFO[kind];
 if(family==='beast'||family==='horde'||family==='swamp')return size>=1?'brute':'runner';
 return size>=.8?'armored':'runner';
}
/** Footprint of a monster in map cells; also its railgun hit radius times two. */
export const enemyRadius=(kind:EnemyKind):number=>ENEMY_INFO[kind].size/2;

export const ABILITY_KINDS=['regen','aura-heal','aura-haste','aura-armor','aura-rage','tower-corrode','tower-jam','tower-lull','shield','summon','split','explode','death-heal','siege','evasion','enrage','rebirth'] as const;
export type AbilityKind=typeof ABILITY_KINDS[number];
export type EnemyAbility=
 |{kind:'regen';hpPerSec:number;pausedByBurn?:boolean}
 |{kind:'aura-heal';radius:number;hpPerSec:number}
 |{kind:'aura-haste';radius:number;bonus:number}
 |{kind:'aura-armor';radius:number;reduction:number}
 |{kind:'aura-rage';radius:number;bonus:number}
 |{kind:'tower-corrode';radius:number;reduction:number}
 |{kind:'tower-jam';radius:number;periodGameMs:number;durationGameMs:number}
 |{kind:'tower-lull';radius:number;slowdown:number}
 |{kind:'shield';amount:number}
 |{kind:'summon';spawn:EnemyKind;count:number;everyGameMs:number;maxAlive:number}
 |{kind:'split';spawn:EnemyKind;count:number}
 |{kind:'explode';radius:number;structureDamage:number;heroDamage:number}
 |{kind:'death-heal';radius:number;amount:number}
 |{kind:'siege';multiplier:number}
 |{kind:'evasion';chance:number}
 |{kind:'enrage';belowHpRatio:number;speedBonus:number;damageBonus:number}
 |{kind:'rebirth';hpRatio:number};
/** The abilities of each monster, mirrored from config/game.json for the browser (names, aura rings, the inspector). A test keeps both in step. */
export const ENEMY_ABILITIES:Partial<Record<EnemyKind,readonly EnemyAbility[]>>={
 'bog-slime':[{kind:'split',spawn:'slimeling',count:2}],
 'shieldbearer':[{kind:'shield',amount:220}],
 'drummer':[{kind:'aura-haste',radius:3.5,bonus:0.3}],
 'wolf-rider':[{kind:'enrage',belowHpRatio:0.4,speedBonus:0.25,damageBonus:0.4}],
 'sapper':[{kind:'explode',radius:2,structureDamage:260,heroDamage:40}],
 'moss-troll':[{kind:'regen',hpPerSec:8,pausedByBurn:true}],
 'banner-bearer':[{kind:'aura-armor',radius:3.5,reduction:0.2},{kind:'aura-rage',radius:3.5,bonus:0.25}],
 'shaman':[{kind:'aura-heal',radius:3,hpPerSec:10}],
 'rust-mite':[{kind:'tower-corrode',radius:3,reduction:0.3}],
 'wraith':[{kind:'evasion',chance:0.4}],
 'spore-bloom':[{kind:'death-heal',radius:2.5,amount:120}],
 'brood-mother':[{kind:'summon',spawn:'gnat-swarm',count:2,everyGameMs:6000,maxAlive:8}],
 'fog-wisp':[{kind:'tower-jam',radius:3.5,periodGameMs:8000,durationGameMs:2500}],
 'berserker':[{kind:'enrage',belowHpRatio:0.5,speedBonus:0.5,damageBonus:0.5}],
 'bone-knight':[{kind:'rebirth',hpRatio:0.35}],
 'lull-moth':[{kind:'tower-lull',radius:4,slowdown:0.4}],
 'captain':[{kind:'aura-haste',radius:4,bonus:0.25},{kind:'aura-armor',radius:4,reduction:0.25},{kind:'aura-rage',radius:4,bonus:0.3}],
 'ram':[{kind:'siege',multiplier:4}],
 'high-shaman':[{kind:'aura-heal',radius:4,hpPerSec:25},{kind:'rebirth',hpRatio:0.4}],
 'boss-warlord':[{kind:'aura-haste',radius:5,bonus:0.2},{kind:'aura-rage',radius:5,bonus:0.3},{kind:'aura-armor',radius:5,reduction:0.15},{kind:'summon',spawn:'wolf-rider',count:2,everyGameMs:12000,maxAlive:4},{kind:'enrage',belowHpRatio:0.4,speedBonus:0.3,damageBonus:0.4}],
 'boss-hive-queen':[{kind:'shield',amount:800},{kind:'summon',spawn:'gnat-swarm',count:5,everyGameMs:4000,maxAlive:20},{kind:'aura-heal',radius:5,hpPerSec:15},{kind:'tower-lull',radius:5,slowdown:0.35}],
 'boss-lich':[{kind:'tower-jam',radius:6,periodGameMs:7000,durationGameMs:3000},{kind:'summon',spawn:'bone-knight',count:1,everyGameMs:15000,maxAlive:4},{kind:'rebirth',hpRatio:0.5},{kind:'evasion',chance:0.2},{kind:'aura-armor',radius:5,reduction:0.2}],
 'boss-colossus':[{kind:'shield',amount:2000},{kind:'siege',multiplier:3},{kind:'enrage',belowHpRatio:0.3,speedBonus:0.4,damageBonus:0.5},{kind:'split',spawn:'earth-golem',count:4}],
 'boss-dragon':[{kind:'tower-corrode',radius:6,reduction:0.35},{kind:'tower-jam',radius:6,periodGameMs:6000,durationGameMs:2500},{kind:'aura-rage',radius:6,bonus:0.3},{kind:'summon',spawn:'ember-imp',count:3,everyGameMs:8000,maxAlive:12},{kind:'rebirth',hpRatio:0.3},{kind:'enrage',belowHpRatio:0.5,speedBonus:0.3,damageBonus:0.4}]
};
/** Spikes rules per monster, mirrored from config/game.json (`flying`, `bleedImmune`) for the inspector and the help page. A test keeps both in step. */
export interface EnemyTraits {flying?:true;bleedImmune?:true}
export const ENEMY_TRAITS:Partial<Record<EnemyKind,EnemyTraits>>={
 'gnat-swarm':{flying:true},
 'wraith':{flying:true},
 'fog-wisp':{flying:true},
 'lull-moth':{flying:true},
 'boss-dragon':{flying:true},
 'bone-knight':{bleedImmune:true},
 'earth-golem':{bleedImmune:true},
 'boss-colossus':{bleedImmune:true}
};
/** One Russian line per trait of a monster (none for most), shown after its abilities. */
export function traitTexts(kind:EnemyKind):string[] {
 const traits=ENEMY_TRAITS[kind],out:string[]=[];
 if(traits?.flying)out.push('Летает: шипы его не задевают и не срабатывают от него');
 if(traits?.bleedImmune)out.push('Не кровоточит от шипов');
 return out;
}
/** Live modifiers an enemy gets from auras and rage this step (recomputed every step; absent when neutral). */
export interface EnemyBuff {speed:number;damage:number;armor:number}
const pct=(v:number)=>Math.round(v*100)+'%';
const sec=(ms:number)=>(ms/1000).toLocaleString('ru-RU')+' с';
const cells=(v:number)=>v.toLocaleString('ru-RU');
/** One Russian line per ability, for the help page and the inspector. */
export function abilityText(a:EnemyAbility):string {
 switch(a.kind){
  case 'regen':return 'Регенерация '+a.hpPerSec+' HP/с'+(a.pausedByBurn?' (не лечится, пока горит)':'');
  case 'aura-heal':return 'Лечит союзников в '+cells(a.radius)+' кл.: +'+a.hpPerSec+' HP/с';
  case 'aura-haste':return 'Союзники в '+cells(a.radius)+' кл. быстрее на '+pct(a.bonus);
  case 'aura-armor':return 'Союзники в '+cells(a.radius)+' кл. получают на '+pct(a.reduction)+' меньше урона';
  case 'aura-rage':return 'Союзники в '+cells(a.radius)+' кл. бьют на '+pct(a.bonus)+' сильнее';
  case 'tower-corrode':return 'Башни в '+cells(a.radius)+' кл. бьют на '+pct(a.reduction)+' слабее';
  case 'tower-jam':return 'Глушит башни в '+cells(a.radius)+' кл.: '+sec(a.durationGameMs)+' из каждых '+sec(a.periodGameMs);
  case 'tower-lull':return 'Башни в '+cells(a.radius)+' кл. стреляют на '+pct(a.slowdown)+' реже';
  case 'shield':return 'Щит '+a.amount;
  case 'summon':return 'Призывает '+a.count+' ('+ENEMY_INFO[a.spawn].name+') каждые '+sec(a.everyGameMs)+', до '+a.maxAlive;
  case 'split':return 'После смерти распадается на '+a.count+' ('+ENEMY_INFO[a.spawn].name+')';
  case 'explode':return 'Взрывается у цели: '+a.structureDamage+' стенам и фортам, '+a.heroDamage+' героям';
  case 'death-heal':return 'После смерти лечит союзников в '+cells(a.radius)+' кл. на '+a.amount;
  case 'siege':return 'Осадный урон ×'+a.multiplier+' по стене, форту и ядру';
  case 'evasion':return pct(a.chance)+' выстрелов проходят мимо';
  case 'enrage':return 'Ниже '+pct(a.belowHpRatio)+' HP: скорость +'+pct(a.speedBonus)+', урон +'+pct(a.damageBonus);
  case 'rebirth':return 'Один раз воскресает с '+pct(a.hpRatio)+' HP';
 }
}
