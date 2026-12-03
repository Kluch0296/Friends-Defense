// Node-free wire authority, API contract v1.
export type Phase='preparation'|'td-build'|'td-assault'|'hero-defense';
export type Role='defense'|'attack'|'medic';
export type LifeState='alive'|'wounded'|'hospitalized';
export type Activity='active'|'auto-passive'|'manual-passive';
export type TowerKind='frost'|'fire'|'machinegun'|'spikes'|'trap'|'watchtower'|'ballista'|'mortar'|'arc'|'beacon';
import type {EnemyKind,EnemyBuff} from './enemies.js';
export type {EnemyKind,EnemyBuff};
// Keep the saved catalog slots and unlocks when the spear and axe trade progression tiers.
export const SPEAR_KIND='battle-axe';
export const BATTLE_AXE_KIND='spear';
export const BATTLE_AXE_SWING_DEGREES=120;
export const MELEE_COMMAND_NAMES={
 stick:'палка',knife:'нож',club:'дубинка',machete:'мачете',crowbar:'лом',hatchet:'топорик',saber:'сабля',
 [SPEAR_KIND]:'копьё',[BATTLE_AXE_KIND]:'секира','war-hammer':'молот',halberd:'алебарда',
} as const;
export const WEAPON_COMMAND_NAMES={
 ...MELEE_COMMAND_NAMES,
 pistol:'пистолет',shotgun:'дробовик',automatic:'автомат',rifle:'винтовка',carbine:'карабин',
 marksman:'марксман','light-machinegun':'пулемёт',sniper:'снайперская','heavy-rifle':'крупнокалиберная',railgun:'рельсотрон',
} as const;
export const ITEM_COMMAND_NAMES={armor:'броня',medkit:'аптечка'} as const;
// The Russian word `!купить` accepts for a catalog id; the id itself when there is none.
export const shopCommandName=(id:string):string=>(WEAPON_COMMAND_NAMES as Record<string,string>)[id]??(ITEM_COMMAND_NAMES as Record<string,string>)[id]??id;
export type WeaponKind=keyof typeof WEAPON_COMMAND_NAMES;
export const MELEE_SPLASH_TARGETS:Partial<Record<WeaponKind,string>>={
 [SPEAR_KIND]:'все монстры в клетке цели',
 [BATTLE_AXE_KIND]:'все монстры в секторе '+BATTLE_AXE_SWING_DEGREES+'° перед героем',
 halberd:'все монстры в пределах досягаемости',
};
export const isMeleeWeapon=(kind:string):kind is keyof typeof MELEE_COMMAND_NAMES=>Object.hasOwn(MELEE_COMMAND_NAMES,kind);
export type FortKind='barricade'|'sentry';
export const WATCHTOWER_DAMAGE_FACTOR=2.1;
export type TrainingSkill='shooting'|'endurance'|'medicine';
export type Skill=TrainingSkill|'construction';
export interface SkillRequirement {skill:TrainingSkill;rank:number}
export const SKILL_NAMES:Record<Skill,string>={shooting:'стрельба',endurance:'выносливость',medicine:'медицина',construction:'строительство'};
export const skillRequirementText=({skill,rank}:SkillRequirement):string=>SKILL_NAMES[skill]+' '+rank+' ранга';
export const shopRequirementText=(entry:PublicCatalogs['shop'][number]):string=>
 [...(entry.requiredSkill?[skillRequirementText(entry.requiredSkill)]:[]),
  ...(entry.requiredLevel>1||!entry.requiredSkill?['уровень '+entry.requiredLevel]:[])].join(', ');
export interface Cell {x:number;y:number}
export interface Position {x:number;y:number}
export interface Resources {coins:number;ore:number;medkits:number}
export const ORE_PURCHASE_COINS=4,ORE_SALE_COINS=3;
export type PauseReason='no-active-players'|'admin'|'storage'|'shutdown';
export interface HullView {id:string;mapId:string;cell:Cell;hp:number;maxHp:number}
export interface Rect {x:number;y:number;width:number;height:number}
export type BuildingKind='core'|'house'|'hospital'|'shop'|'mine'|'range'|'camp'|'tree'|'well'|'market';
export interface ItemSummary {
 id:string;ownerId:string;ownerName:string;catalogId:string;name:string;
 category:'weapon'|'armor'|'gear'|'consumable';condition:number;
 equipped:boolean;usable:boolean;starter:boolean;
}
export interface TaskView {
 id:string;kind:'move'|'train'|'mine'|'build'|'upgrade'|'fortify'|'dismantle'|'repair'|'revive'|'heal';
 targetCell:Cell|null;targetId:string|null;startedGameMs:number;dueGameMs:number|null;progress:number;
}
export interface ActionView {
 id:string;commandType:PlayerCommand['type'];name:string;syntax:string;phases:Phase[];lifeStates:LifeState[];
 cost:Resources;durationGameMs:number|null;cooldownGameMs:number;remainingCooldownGameMs:number;
 output:{resources:Resources;xp:number;skillRanks:Partial<Record<TrainingSkill,number>>};
 interactionRangeCells:number|null;requiredLevel:number;requiredUnlock:string|null;
 maxLevel:number|null;maxPerWave:number|null;restoreHp:number|null;restoreHpRatio:number|null;
 available:boolean;unavailableCode:string|null;
 targets:{id:string;name:string;cost:Resources;durationGameMs:number|null;
 available:boolean;unavailableCode:string|null}[];
}
export interface CombatEffectView {
 kind:'frost-slow'|'burn'|'splash'|'snare'|'pierce'|'chain'|'aura-damage'|'aura-rate'|'cleanse';magnitude:number;durationGameMs:number;radiusCells:number|null;
}
/** A player's chat line shown as a comic bubble over the character while it is on the field (Discord DM, not a command). */
export const SPEECH_MAX_CHARS=80;
export interface PlayerView {
 id:string;name:string;level:number;xp:number;nextLevelXp:number;synthetic?:boolean;queuedCommands?:number;speech?:{id:string;text:string};
 skills:Record<Skill,number>;unlocks:string[];achievements:string[];actions:ActionView[];
 joined:boolean;deployed:boolean;activity:Activity;lifeState:LifeState;recoveryReady:boolean;
 hp:number;maxHp:number;position:Position|null;motionEpoch:number;anchor:Cell|null;defenseAnchor:Cell|null;role:Role;task:TaskView|null;
 weapon:ItemSummary|null;inventory:ItemSummary[];rescuedItems:ItemSummary[];storedItems:ItemSummary[];
 combat:{weaponKind:WeaponKind|null;damage:number;rangeCells:number;intervalGameMs:number;maxTargets:number;
 speedCellsPerGameSecond:number;incomingDamageMultiplier:number};
 resources:Resources;
 bleedRemainingGameMs:number|null;hospitalRemainingWallMs:number|null;reviveCountThisWave:number;
 talents:{points:number;earned:number;taken:string[];respecs:number;respecCost:number;cards:TalentCard[]};
 title:string|null;chronicle:{entries:ChronicleEntryView[];titles:{id:string;name:string}[]};
 /** 9.6 D12: what the hero's scouts see (Разведчик, Следопыт, shared by Связист); absent when nothing is visible. */
 scouting?:ScoutingView;
}
export interface ScoutingView {
 /** Preparation forecast: theme name, the three likeliest kinds, the leaders and bosses the wave events bring. Never the exact counts. */
 forecast:{wave:number;theme:string|null;kinds:EnemyKind[];leaders:EnemyKind[]}|null;
 /** From the TD start (after lockThreat): the exact counts of the locked wave. */
 composition:{kind:EnemyKind;count:number}[]|null;
 /** Следопыт, TD only: the route entrances that most monsters take, and the game time until the first leader or boss appears. */
 entrances:{routeId:string;cell:Cell;count:number}[]|null;
 leaderDueGameMs:number|null;
 /** True when the report comes from a squad member through Связист. */
 shared:boolean;
}
export interface EnemyView {
 id:string;kind:EnemyKind;position:Position;hp:number;maxHp:number;routeId:string|null;
 damage:number;speedCellsPerGameSecond:number;attackIntervalGameMs:number;attackRangeCells:number;
 resistances:{kind:'ballistic-damage'|'frost-damage'|'frost-slow'|'fire-damage';reductionRatio:number}[];
 routeProgress:number|null;targetId:string|null;
 /** Public mirror of the TD effects: slow (strongest), burn (summed, capped) and the level-3 spikes bleed (one per enemy, lasts until death). */
 effects:{kind:'slow'|'burn'|'bleed';magnitude:number;remainingGameMs:number}[];
 /** Ability state: shield, live aura/rage modifiers, one-time rebirth, summon bookkeeping. */
 shield?:number;maxShield?:number;buff?:EnemyBuff;reborn?:boolean;summonerId?:string;summoned?:number;summonDueGameMs?:number;
}
export interface TowerView {
 id:string;ownerId:string;kind:TowerKind;cell:Cell;level:number;range:number;damage:number;
 intervalGameMs:number;constructionRemainingGameMs:number|null;upgradeRemainingGameMs:number|null;
 effects:CombatEffectView[];/** Watchtower only: the hero sitting in it (absent when empty). */occupantId?:string;/** Present only while a monster ability hampers this tower: jam (not firing), damage and fire-rate multipliers. */suppression?:{jammed:boolean;damage:number;rate:number};nextUpgrade:{level:number;cost:Resources;durationGameMs:number;
 available:boolean;unavailableCode:string|null}|null;
}
export interface FortView extends HullView {ownerId:string;kind:FortKind;level:number;buildCost?:Resources;
 damage:number|null;rangeCells:number|null;intervalGameMs:number|null}
export interface BagView {
 id:string;ownerId:string;ownerName:string;cell:Cell;battleId:string;items:ItemSummary[];
 pickupAvailable:boolean;
}
export interface MapView {
 id:string;kind:'camp'|'td'|'outpost';width:number;height:number;seed:string|null;
 generatorVersion:number;fingerprint:string;generation?:{attempts:number;fallbackReason:'invalid-candidates'|'repeated-layout'|'mixed'|null};
 terrain:('grass'|'dirt'|'stone'|'water'|'road'|'blocked')[]; // row-major width*height
 walkable:Cell[];buildable:Cell[];fortSlots:Cell[];entryCells:Cell[];
 routes:{id:string;cells:Cell[];spawn:Cell;finish:Cell}[];
 stations:{kind:'range'|'endurance'|'medicine'|'ore'|'shop';cell:Cell;spots?:Cell[];area?:Rect}[];
 buildings?:{kind:BuildingKind;rect:Rect;variant:number}[]; // home v2 only: drawing and blocked footprints
 layout?:{wallColumn:number;core:Rect;spawnColumn:number}; // home v2 only
}
export interface DifficultyView {
 lockedWaveId:string|null;rawBudget:number;lockedBudget:number;previousBudget:number;
 active:number;passive:number;living:number;wounded:number;hospitalized:number;deployable:number;
 effectivePlayers:number;defensePower:number;powerFactor:number;capReason:string|null;
 coefficients:Record<string,number>;composition:{kind:EnemyKind;count:number;threatCost:number}[];
}
export interface WaveStats {
 tdKilled:number;tdLeaked:number;hdKilled:number;adminResolved:number;damage:number;healing:number;
 revives:number;gearReturned:number;gearLost:number;rewards:Record<string,number>;teamReserve:number;
}
export const RAILGUN_BEAM_RULE='Луч проходит до края карты и после анимации поражает всех врагов на линии.';
export type ShotStyle='pistol'|'shotgun'|'rifle'|'railgun'|'machinegun'|'melee'|'sentry'|'frost'|'fire'|'spikes'|'trap'|'ballista'|'mortar'|'arc'|'plain';
export interface ShotAnimation {
 style:ShotStyle;
 impactGameMs:number;
 aims:{id:string;position:Position}[];
 beamEnd?:Position;
 /** A level-3 mortar echo: a second blast fixed at `at`, landing at impactGameMs on everything within radiusCells (no aims, no target). */
 blast?:{at:Position;radiusCells:number};
}
export interface PublicEvent {
 id:string;gameMs:number;wallMs:number;mapId:string|null;phaseId:string|null;
 kind:'phase'|'build'|'shot'|'hit'|'kill'|'heal'|'wound'|'revive'|'hospital'|'bag-drop'|'bag-pickup'|'gear-return'|'victory'|'defeat'|'pause'|'achievement';
 sourceId:string|null;targetId:string|null;position:Position|null;amount:number|null;text:string;style:string|null;
 shot?:ShotAnimation;
}
export interface WaveLeaderboardEntry {playerId:string;playerName:string;value:number}
export interface WaveLeaderboardPage {key:'td-damage'|'hd-damage'|'hd-taken'|'hd-healing';title:string;entries:WaveLeaderboardEntry[]}
export interface WaveLeaderboard {waveId:string;wave:number;phaseId:string;pages:WaveLeaderboardPage[]}
export interface PublicSnapshot {
 schemaVersion:1;sessionEpoch:string;seq:number;serverWallMs:number;gameMs:number;fixedStepMs:number;
 speed:1|2|5;paused:boolean;pauseReasons:PauseReason[];testMode:boolean;
 run:{id:string;wave:number;waveId:string;phase:Phase;phaseId:string;
 phaseRemainingGameMs:number|null;phaseElapsedGameMs:number;leaksPending:number;tdOutcome?:{transitionId:string;sourceMapId:string;destinationMapId:string;killed:number;leaked:number;adminResolved:number;total:number;transferred:number;empty:boolean;pendingHDResolution:boolean}};
 map:MapView;walls:HullView[];core:HullView;players:PlayerView[];enemies:EnemyView[];towers:TowerView[];
 forts:FortView[];bags:BagView[];difficulty:DifficultyView;stats:WaveStats;events:PublicEvent[];
 recentWaves:{waveId:string;wave:number;outcome:'victory'|'defeat';stats:WaveStats}[];
 leaderboard?:WaveLeaderboard;
 catalogs:PublicCatalogs;
}
export type TalentBranch='scouting'|'combat'|'engineering'|'medicine'|'supply'|'squad';
export const TALENT_BRANCH_NAMES:Record<TalentBranch,string>={scouting:'Разведка',combat:'Огонь и сталь',engineering:'Инженерия',medicine:'Медицина',supply:'Снабжение',squad:'Отряд'};
export type TalentCondition={kind:'level';level:number}|{kind:'skill';skill:TrainingSkill|'construction';rank:number}|{kind:'talent';id:string}|{kind:'achievement';id:string;name:string};
// Epic 9 ticket 4: kind 'mastery' marks a skill-rank ability that opens by itself (cost 0, one skill condition); absent = a purchasable talent.
export interface TalentDef {id:string;name:string;branch:TalentBranch;cost:number;requires:TalentCondition[];effect:string;squadAura:string|null;enabled:boolean;kind?:'mastery'}
export interface TalentCard {id:string;taken:boolean;available:boolean;reason:string|null}
// 9.5 (D11): one chronicle row; a hidden unearned entry is named '???' and carries no progress.
export interface ChronicleEntryView {id:string;name:string;hidden:boolean;tier:number;tiers:number;progress:number|null;target:number|null;rewards:string[]}
export interface PublicCatalogs {
 shop:{id:string;name:string;category:string;cost:Resources;requiredLevel:number;
 requiredUnlock:string|null;requiredSkill?:SkillRequirement;description:string}[];
 towers:{kind:TowerKind;name:string;cost:Resources;buildDurationGameMs:number;maxLevel:number;description:string;requiredSkill?:{skill:Skill;rank:number};
 levels:{level:number;upgradeCost:Resources|null;upgradeDurationGameMs:number|null;damage:number;rangeCells:number;
 intervalGameMs:number;effects:CombatEffectView[]}[]}[];
 weapons:{kind:WeaponKind;name:string;damage:number;range:number;intervalGameMs:number;maxTargets:number}[];
 forts:{kind:FortKind;name:string;cost:Resources;durationGameMs:number;maxHp:number;
 damage:number|null;rangeCells:number|null;intervalGameMs:number|null;description:string}[];
 actions:ActionView[];
 coordinateAlphabet:string;
 talents:TalentDef[];
}
export interface AdminSnapshot extends PublicSnapshot {
 admin:{storageReady:boolean;discordStatus:'disabled'|'connecting'|'ready'|'disconnected';
 uptimeWallMs:number;lastCheckpointGameMs:number;schemaVersion:number;runtimeVersion:string;
 lastErrorCode:string|null;editableConfig:Record<string,unknown>};
}
export interface CustodyEntry {
 id:string;itemId:string;ownerId:string;from:ItemLocation|null;to:ItemLocation;
 actorId:string;cause:string;gameMs:number;wallMs:number;
}

export type BuyRequest=({catalogId:string}|{resource:'ore'}) & {quantity?:number};
type ImmediatePlayerCommand =
 | {type:'join';displayName?:string}
 | {type:'leave'}|{type:'help'}|{type:'status'}|{type:'inventory'}|{type:'shop'}
 | {type:'move';cell:Cell}|{type:'set-anchor';cell:Cell}|{type:'cancel'}|{type:'attack-enemy';enemyId:string}
 | {type:'train';skill:TrainingSkill}|{type:'mine'}|({type:'buy'} & BuyRequest)|{type:'sell';resource:'ore';quantity?:number}|{type:'equip';selector:string}
 | {type:'build-tower';kind:TowerKind;cell:Cell;toCell?:Cell;cells?:Cell[]}|{type:'upgrade-tower';cell?:Cell;cells?:Cell[]}
 | {type:'set-role';role:Role}|{type:'build-fort';kind:FortKind;cell:Cell;toCell?:Cell;cells?:Cell[]}
 | {type:'dismantle-fort';cell:Cell;fortId:string}
 | {type:'repair';target?:'wall'|'core'|Cell}
 | {type:'revive';selector?:string|Cell}|{type:'heal';selector?:string|Cell}
 | {type:'use-consumable';catalogId:string}|{type:'self-heal-order'}|{type:'pickup';selector?:string|Cell}
|{type:'talents'}|{type:'take-talent';talent:string}|{type:'respec-talents'}|{type:'chronicle'}|{type:'set-title';title:string}|{type:'scouting'};

export type QueueablePlayerCommand=Exclude<ImmediatePlayerCommand,{type:'join'|'leave'|'help'|'status'|'inventory'|'shop'|'cancel'|'attack-enemy'|'talents'|'take-talent'|'respec-talents'|'chronicle'|'set-title'|'scouting'}>;
export type PlayerCommand=ImmediatePlayerCommand & {queued?:true};

export interface CommandResult {
 ok:boolean;code:string;message:string;commandId:string;snapshotSessionEpoch:string;snapshotSeq:number;
 data?:{playerId?:string;itemId?:string;entityId?:string;targets?:{id:string;name:string}[];
 remainingWallMs?:number;required?:Partial<Resources>;available?:Partial<Resources>;textPages?:string[]};
}

export type AdminOperation =
 | {type:'admin-time';paused?:boolean;speed?:1|2|5}
 | {type:'admin-test-mode';enabled:boolean}
 | {type:'admin-phase';action:'preparation'|'td'|'hero'|'finish'|'next-wave'}
 | {type:'admin-run';action:'restart'|'win'|'lose'}
 | {type:'admin-player-teleport';playerId:string;cell:Cell}
 | {type:'admin-player-stats';playerId:string;patch:Partial<{
   level:number;xp:number;maxHp:number;shooting:number;endurance:number;medicine:number;construction:number}>}
 | {type:'admin-player-resources';playerId:string;delta:Partial<Resources>}
 | {type:'admin-player-heal';playerId:string;hp?:number}
 | {type:'admin-player-revive';playerId:string}
 | {type:'admin-player-role';playerId:string;role:Role}
 | {type:'admin-player-activity';playerId:string;mode:'active'|'auto-passive'|'manual-passive'}
 | {type:'admin-player-wound';playerId:string}|{type:'admin-player-hospital';playerId:string}
 | {type:'admin-player-discharge';playerId:string}
 | {type:'admin-hospital-duration';seconds:number;applyToCurrent:boolean}
 | {type:'admin-enemy-spawn';kind:EnemyKind;count:number;cell?:Cell;routeId?:string}
 | {type:'admin-enemy-remove';enemyId:string}
 | {type:'admin-test-attack';scenario:'wall'|'core'|'player';playerId?:string;kind:EnemyKind;count:number}
 | {type:'admin-map-regenerate';seed?:string}
 | {type:'admin-tower-create';kind:TowerKind;cell:Cell;ownerId:string;level:number;bypassCost?:boolean}
 | {type:'admin-tower-remove';towerId:string}|{type:'admin-tower-level';towerId:string;level:number;bypassCost?:boolean}
 | {type:'admin-hull-health';target:'wall'|'core';hp:number}
 | {type:'admin-fort-create';kind:FortKind;cell:Cell;ownerId:string;bypassCost?:boolean}
 | {type:'admin-fort-remove';fortId:string}
 | {type:'admin-difficulty';patch:Record<string,number>;scope:'next-wave'|'test-current'}
 | {type:'admin-bag-create';ownerId:string;cell:Cell;catalogIds:string[]}
 | {type:'admin-bag-move';bagId:string;cell:Cell}|{type:'admin-item-return';itemId:string}
 | {type:'admin-test-redrop';playerId:string}
 | {type:'admin-scenario';scenario:'solo-defense'|'ten-players'|'revive'|'gear-rescue'|'defeat'};

export type ItemLocation =
 | {kind:'inventory';playerId:string}
 | {kind:'equipped';playerId:string;slot:'weapon'|'armor'|'gear'}
 | {kind:'bag';bagId:string;battleId:string}
 | {kind:'rescued';carrierId:string;battleId:string}
 | {kind:'storage';playerId:string}
 | {kind:'lost';eventId:string};


// «Как играть» (GET /api/help): the rules reference built once at start from config by buildHelpReference
// (src/application/help-reference.ts). Prices, times and phases are the same strings as the bot's `!помощь` / `!магазин` cells.
export type HelpGroup='any'|'camp'|'field'|'outpost';
export interface HelpAction {
 id:string;key:string;command:string;name:string;group:HelpGroup;
 price:string;time:string;phases:string;phaseIds:Phase[];
 output:string|null;cooldown:string|null;rangeCells:number|null;health:string[];limits:string[];special:string|null;
}
export interface HelpReference {
 version:1;
 map:{width:number;height:number;alphabet:string};
 starter:{coins:number;ore:number;medkits:number;hp:number};
 phases:{id:Phase;letter:string;title:string;place:string;gameSeconds:number|null;until:string|null;summary:string;commands:string[]}[];
 outcomes:{victory:string;defeat:string};
 legend:string;actions:HelpAction[];notes:{title:string;entries:string[]}[];reviveNote:string|null;syntaxLines:string[];
 shop:{
  legend:string;buyLine:string;
  items:{id:string;name:string;category:string;price:string;level:number;requirement?:string;notes:string[];weapon:{damage:number;targets:string;range:number;interval:string}|null}[];
  unlockNotes:string[];
  towerLevels:string[];
  towers:{kind:TowerKind;name:string;price:string;upgrades:string[];damage:number;rangeCells:number}[];towerNote:string|null;
  forts:{kind:FortKind;name:string;price:string;build:string;hp:number;damage:number|null;rangeCells:number|null}[];fortNote:string|null;
 };
 injury:{bleedSeconds:number;hospitalMinutes:number;restoredHpPercent:number;maxRevivesPerWave:number;reviveSeconds:number;medicReviveSeconds:number;minReviveSeconds:number;repeatReviveSeconds:number;medkits:number};
 roles:{id:Role;command:string;title:string;text:string}[];
 skills:{id:Skill;name:string;command:string|null;effect:string}[];
 unlocks:{name:string;requirement:string}[];
 enemies:{kind:EnemyKind;name:string;hp:number;speed:number;damage:number;fromWave:number;atlasSprite?:string;boss?:boolean;abilities?:string[]}[];
 rules:{maxJoined:number;inactiveMinutes:number;inputsPerSecond:number;burst:number;commandLength:number;levelCap:number;rankCap:number;xpPerLevel:number};
}
