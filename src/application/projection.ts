import type {MapView,PublicSnapshot,PlayerView,ItemSummary,PauseReason,WaveStats,ActionView,Cell,EnemyView,TowerView,FortView,PublicEvent,PlayerCommand} from '../shared/contracts.js';
import type {WorldState,PlayerRecord,ItemInstance} from '../domain/state.js';
import type {GameConfig} from '../domain/config.js';
import {starterItemName,isMedkitAction,medkitHealHp} from '../domain/config.js';
import {convertLegacyWorld,finiteWorkOf} from '../domain/state.js';
import {actionUnavailable,remainingActionCooldownMs,shopEntranceCells} from './commands.js';
import {medicalCandidates,medicalRefusal,reviveDurationGameMs,medicalCost} from '../domain/medical.js';
import type {MedicalKind} from '../domain/medical.js';
import {taskEscrow} from '../domain/tasks.js';
import {heroSpeed} from '../domain/movement.js';
import {isActive} from '../domain/difficulty.js';
import {isSuppressed,towerSuppression} from '../domain/enemy-abilities.js';
import {structureDuration} from '../domain/construction.js';
import {campTiming,hospitalTrainingCount} from '../domain/camp.js';
import {hospitalRemainingWallMs} from '../domain/hospital-recovery.js';
import {weaponSkillMet,equippedWeapon,ownedItemCount,shopRefusal} from '../domain/economy.js';
import {MELEE_DAMAGE_ABSORPTION,hdRoleAbsorption,hdRoleInterval,hdRoleRange,rawWeaponDamage} from '../domain/progression.js';
import {repairCostFor,towerUpgradeCostFor} from '../domain/mastery.js';
import {earnedTalentPoints,freeTalentPoints,respecCost,respecsOf,talentCards,talentsOf} from '../domain/talents.js';
import {availableTitles,chronicleEntries,titleName} from '../domain/achievements.js';
import {scoutingView,waveForecast,type WaveForecast} from '../domain/scouting.js';
import {traderPrice,weaponTalentFactor} from '../domain/talent-effects.js';
import {isMeleeWeapon} from '../shared/contracts.js';
export function activity(p:PlayerRecord,w:WorldState,c:GameConfig):PlayerView['activity']{return p.manualPassive?'manual-passive':isActive(p,w,c)?'active':'auto-passive';}
export function reasons(w:WorldState,c:GameConfig,operational:PauseReason[]=[]):PauseReason[]{return [...(w.players.some(p=>p.joined&&activity(p,w,c)==='active')||w.testMode&&w.activityBypass?[]:['no-active-players' as const]),...(w.adminPaused?['admin' as const]:[]),...operational];}
type ShopOffer=GameConfig['catalogs']['shop'][number];
const cell=(p:Cell):Cell=>({x:p.x,y:p.y});
const position=(p:{x:number;y:number})=>({x:p.x,y:p.y});
const resource=(r:{coins:number;ore:number;medkits:number})=>({coins:r.coins,ore:r.ore,medkits:r.medkits});
function stats(s:WaveStats):WaveStats{return {tdKilled:s.tdKilled,tdLeaked:s.tdLeaked,hdKilled:s.hdKilled,adminResolved:s.adminResolved,damage:s.damage,healing:s.healing,revives:s.revives,gearReturned:s.gearReturned,gearLost:s.gearLost,rewards:Object.fromEntries(Object.entries(s.rewards)),teamReserve:s.teamReserve};}
function mapView(source:MapView):MapView{return {...(source.buildings?{buildings:source.buildings.map(b=>({kind:b.kind,rect:{...b.rect},variant:b.variant}))}:{}),...(source.layout?{layout:{wallColumn:source.layout.wallColumn,core:{...source.layout.core},spawnColumn:source.layout.spawnColumn}}:{}),id:source.id,kind:source.kind,width:source.width,height:source.height,seed:source.seed,generatorVersion:source.generatorVersion,fingerprint:source.fingerprint,...(source.generation?{generation:{...source.generation}}:{}),terrain:[...source.terrain],walkable:source.walkable.map(cell),buildable:source.buildable.map(cell),fortSlots:source.fortSlots.map(cell),entryCells:source.entryCells.map(cell),routes:source.routes.map(r=>({id:r.id,cells:r.cells.map(cell),spawn:cell(r.spawn),finish:cell(r.finish)})),stations:source.stations.map(s=>({kind:s.kind,cell:cell(s.cell),...(s.spots?{spots:s.spots.map(cell)}:{}),...(s.area?{area:{...s.area}}:{})}))};}
function summary(w:WorldState,i:ItemInstance,c:GameConfig):ItemSummary {
 const definition=c.gear.items.find(g=>g.id===i.catalogId)!,owner=w.players.find(p=>p.id===i.ownerId)!;return {id:i.id,ownerId:i.ownerId,ownerName:owner.name,catalogId:i.catalogId,name:i.starter?starterItemName(definition.name,i.catalogId):definition.name,category:definition.category,condition:i.condition,equipped:i.location.kind==='equipped',usable:i.condition>0&&weaponSkillMet(owner,i.catalogId,c)&&i.location.kind!=='lost'&&i.location.kind!=='bag'&&i.location.kind!=='rescued'&&i.location.kind!=='storage',starter:i.starter};
}
export function itemSummaries(w:WorldState,playerId:string,c:GameConfig):ItemSummary[]{return w.items.filter(i=>i.ownerId===playerId&&['inventory','equipped'].includes(i.location.kind)).map(i=>summary(w,i,c));}
const effect=(e:TowerView['effects'][number])=>({kind:e.kind,magnitude:e.magnitude,durationGameMs:e.durationGameMs,radiusCells:e.radiusCells});
function enemy(e:EnemyView):EnemyView{return {id:e.id,kind:e.kind,position:position(e.position),hp:e.hp,maxHp:e.maxHp,routeId:e.routeId,damage:e.damage,speedCellsPerGameSecond:e.speedCellsPerGameSecond,attackIntervalGameMs:e.attackIntervalGameMs,attackRangeCells:e.attackRangeCells,resistances:e.resistances.map(r=>({kind:r.kind,reductionRatio:r.reductionRatio})),routeProgress:e.routeProgress,targetId:e.targetId,effects:e.effects.map(f=>({kind:f.kind,magnitude:f.magnitude,remainingGameMs:f.remainingGameMs})),...(e.shield!==undefined?{shield:e.shield,maxShield:e.maxShield??e.shield}:{}),...(e.buff?{buff:{speed:e.buff.speed,damage:e.buff.damage,armor:e.buff.armor}}:{}),...(e.reborn?{reborn:true}:{}),...(e.summonerId!==undefined?{summonerId:e.summonerId}:{})};}
function tower(t:TowerView,w:WorldState,c:GameConfig):TowerView {
 const sup=towerSuppression(w,c,t.cell);
 const catalog=c.catalogs.towers.find(x=>x.kind===t.kind),current=catalog?.levels[t.level-1];
 const task=w.players.find(p=>{const work=finiteWorkOf(p.task);return work?.kind==='upgrade'&&work.targetId===t.id;})?.task;
 const next=current?.upgradeCost&&current.upgradeDurationGameMs!=null&&catalog&&t.level<catalog.maxLevel
  ?{level:t.level+1,cost:resource(towerUpgradeCostFor(w.players.find(p=>p.id===t.ownerId),t,current.upgradeCost,c)),durationGameMs:current.upgradeDurationGameMs,available:!task,unavailableCode:task?'TARGET_RESERVED':null}:null;
 return {id:t.id,ownerId:t.ownerId,kind:t.kind,cell:cell(t.cell),level:t.level,range:t.range,damage:current?.damage??t.damage,intervalGameMs:t.intervalGameMs,constructionRemainingGameMs:null,upgradeRemainingGameMs:task?.kind==='upgrade'?Math.max(0,task.dueGameMs-w.gameMs):null,effects:(current?.effects??t.effects).map(effect),nextUpgrade:next,...(t.occupantId!==undefined?{occupantId:t.occupantId}:{}),...(isSuppressed(sup)?{suppression:{jammed:sup.jammed,damage:sup.damage,rate:sup.rate}}:{})};
}
function fort(f:FortView):FortView{return {id:f.id,mapId:f.mapId,cell:cell(f.cell),hp:f.hp,maxHp:f.maxHp,ownerId:f.ownerId,kind:f.kind,level:f.level,damage:f.damage,rangeCells:f.rangeCells,intervalGameMs:f.intervalGameMs};}
function event(e:PublicEvent):PublicEvent{return {id:e.id,gameMs:e.gameMs,wallMs:e.wallMs,mapId:e.mapId,phaseId:e.phaseId,kind:e.kind,sourceId:e.sourceId,targetId:e.targetId,position:e.position?position(e.position):null,amount:e.amount,text:e.text,style:e.style,...(e.shot?{shot:{...e.shot,aims:e.shot.aims.map(aim=>({id:aim.id,position:position(aim.position)})),...(e.shot.beamEnd?{beamEnd:position(e.shot.beamEnd)}:{}),...(e.shot.blast?{blast:{at:position(e.shot.blast.at),radiusCells:e.shot.blast.radiusCells}}:{})}}:{})};}
// 5.1: advisory per-target revive/heal rows from the same medical admission rules the dispatch revalidates. Healing works in every
// phase, a revive only in HD; elsewhere (and without a medical handler) the list stays empty, never a guessed target.
function medicalTargets(w:WorldState,p:PlayerRecord,kind:MedicalKind,c:GameConfig):ActionView['targets']{
 if(kind==='revive'&&w.phase!=='hero-defense')return [];
 const cost=medicalCost(c,kind),refund=p.task?taskEscrow(p.task):{coins:0,ore:0,medkits:0};
 return medicalCandidates(w,p,kind).slice(0,250).map(q=>{
  const same=p.task?.kind===kind&&p.task.targetId===q.id;
  const code=same?null:medicalRefusal(w,p,kind,q,c)??(w.reservations.some(r=>r.targetId===q.id&&r.playerId!==p.id)?'OCCUPIED_CELL':(['coins','ore','medkits'] as const).some(k=>p.resources[k]+refund[k]<cost[k])?'INSUFFICIENT_RESOURCES':null);
  return {id:q.id,name:q.name,cost:resource(cost),durationGameMs:kind==='revive'?reviveDurationGameMs(w,p,q,c):c.tasks.healGameMs,available:code===null,unavailableCode:code};
 });
}
// The buy action carries up to one quick-purchase target per branch of the weapon progression.
function shopWeaponTargets(w:WorldState,p:PlayerRecord,c:GameConfig,offers:ShopOffer[]):ActionView['targets']{
 if(offers.length===0||ownedItemCount(w,p.id)>=c.gear.maxOwnedItems)return [];
 const best=[false,true].map(melee=>offers.find(e=>isMeleeWeapon(e.id)===melee&&shopRefusal(w,p,e,c)===null));
 return best.flatMap(e=>e?[{id:e.id,name:e.name,cost:resource(traderPrice(p,e.cost)),durationGameMs:null,available:true,unavailableCode:null}]:[]);
}
export function project(input:WorldState,c:GameConfig,sessionEpoch:string,seq:number,serverWallMs:number,operational:PauseReason[],supported:ReadonlySet<PlayerCommand['type']>=new Set()):PublicSnapshot {
 // Legacy compatibility exists only for direct projector callers. Engine/Store always validate and explicitly convert before admission.
 const w=input.worldFormat===2?input:convertLegacyWorld({...input,map:mapView(input.map),players:input.players.map(p=>({...p,position:p.position?position(p.position):null,anchor:p.anchor?cell(p.anchor):null,defenseAnchor:p.defenseAnchor?cell(p.defenseAnchor):null,task:p.task?{...p.task,targetCell:p.task.targetCell?cell(p.task.targetCell):null}:null}))},c);
 const pauseReasons=reasons(w,c,operational);
 const hospitalTrainers=pauseReasons.length===0&&w.players.some(p=>p.lifeState==='hospitalized'&&!p.recoveryReady)?hospitalTrainingCount(w,c):0;
 const availableTypes=new Set<PlayerCommand['type']>(['join','move','cancel',...supported]);
 // Action views are shallow copies of the catalog actions (8.3b B a6): a frame is never changed in place, and it leaves the engine
 // only as JSON (publicFrame) or as a deep copy (publicSnapshot, adminSnapshot).
 const actions:ActionView[]=c.catalogs.actions.map(a=>{const unavailableCode=actionUnavailable(a,undefined,w,availableTypes.has(a.commandType));return {...a,available:unavailableCode===null,unavailableCode};});
 const unlockLevel=(e:ShopOffer)=>Math.max(e.requiredLevel,c.progression.unlocks.find(u=>u.id===e.requiredUnlock)?.level??0);
 const weaponOffers=shopEntranceCells(w).length===0?[]:c.catalogs.shop.filter(e=>e.category==='weapon').sort((a,b)=>
  (b.requiredSkill?.rank??0)-(a.requiredSkill?.rank??0)||unlockLevel(b)-unlockLevel(a)||b.cost.coins-a.cost.coins
 );
 let forecast:WaveForecast|undefined;const forecastOf=()=>forecast??=waveForecast(w,c);
 const players:PlayerView[]=w.players.filter(p=>p.joined).map(p=>{
 const combatRole=w.phase==='hero-defense'&&activity(p,w,c)!=='active'?'defense':p.role,inHD=w.phase==='hero-defense';
 const gear=itemSummaries(w,p.id,c),weaponItem=gear.find(i=>i.equipped&&i.category==='weapon')??null,weapon=equippedWeapon(w,p,c)?.def;
 const rescued=w.items.filter(i=>i.location.kind==='rescued'&&i.location.carrierId===p.id).map(i=>summary(w,i,c));
 const playerActions=actions.map(a=>{
  const unavailableCode=actionUnavailable(a,p,w,availableTypes.has(a.commandType));
  const durationGameMs=a.durationGameMs!==null&&['repair','build-fort','build-tower','upgrade-tower'].includes(a.commandType)?structureDuration(a.durationGameMs,p,c):a.durationGameMs;
  const restoreHp=a.restoreHp!==null&&isMedkitAction(a.commandType)?medkitHealHp(a.restoreHp,p.skills.medicine):a.restoreHp;
  const targets=(a.commandType==='revive'||a.commandType==='heal')&&availableTypes.has(a.commandType)?medicalTargets(w,p,a.commandType,c)
   :a.commandType==='buy'&&unavailableCode===null?shopWeaponTargets(w,p,c,weaponOffers):a.targets;
  const cost=a.commandType==='repair'?repairCostFor(p,a.cost,c):a.cost;
  return {...a,cost,durationGameMs,restoreHp,available:unavailableCode===null,unavailableCode,remainingCooldownGameMs:remainingActionCooldownMs(a,p,w.gameMs),targets};
 });
 const camp=p.campOrder&&p.task?.kind===p.campOrder.type?campTiming(w,p,p.campOrder,c):null;
 const dismantleTarget=p.task?.kind==='move'&&p.task.work?.kind==='dismantle'?p.task.work.targetId:null;
 return {id:p.id,name:p.name,level:p.level,xp:p.xp,nextLevelXp:c.progression.nextLevelXpFactor*p.level,...(p.synthetic?{synthetic:true}:{}),...(p.commandQueue?.length?{queuedCommands:p.commandQueue.length}:{}),skills:{shooting:p.skills.shooting,endurance:p.skills.endurance,medicine:p.skills.medicine,construction:p.skills.construction??0},unlocks:[...p.unlocks],achievements:[...p.achievements],title:titleName(p),chronicle:{entries:chronicleEntries(p,c),titles:availableTitles(p)},...((scouting=>scouting?{scouting}:{})(scoutingView(w,p,c,forecastOf))),actions:playerActions,joined:p.joined,deployed:p.deployed,activity:activity(p,w,c),lifeState:p.lifeState,recoveryReady:p.recoveryReady,hp:p.hp,maxHp:p.maxHp,position:p.position?position(p.position):null,motionEpoch:p.motionEpoch,anchor:p.anchor?cell(p.anchor):null,defenseAnchor:p.defenseAnchor?cell(p.defenseAnchor):null,role:combatRole,task:p.task?.kind==='move'&&p.task.then?{id:p.task.id,kind:p.task.then.kind,targetCell:cell(p.task.then.stationCell),targetId:null,startedGameMs:p.task.startedGameMs,dueGameMs:null,progress:0}:p.task?{id:p.task.id,kind:p.task.kind,targetCell:p.task.targetCell?cell(p.task.targetCell):null,targetId:p.task.kind==='move'?dismantleTarget:p.task.targetId,startedGameMs:p.task.startedGameMs,dueGameMs:camp?.remainingGameMs!=null?w.gameMs+camp.remainingGameMs:p.task.dueGameMs,progress:camp?.progress??(p.task.kind==='move'?Math.min(1,p.task.travelled/p.task.totalDistance):Math.min(1,(w.gameMs-p.task.startedGameMs)/(p.task.dueGameMs-p.task.startedGameMs)))}:null,weapon:weaponItem,inventory:gear,rescuedItems:rescued,storedItems:w.items.filter(i=>i.ownerId===p.id&&i.location.kind==='storage').map(i=>summary(w,i,c)),combat:{weaponKind:weapon?.kind??null,damage:weapon?rawWeaponDamage(weapon,p,c)*weaponTalentFactor(p,isMeleeWeapon(weapon.kind)):0,rangeCells:weapon?(inHD?hdRoleRange(combatRole,weapon.kind,weapon.range):weapon.range):0,intervalGameMs:weapon?(inHD?hdRoleInterval(combatRole,weapon.intervalGameMs):weapon.intervalGameMs):0,maxTargets:weapon?.maxTargets??0,speedCellsPerGameSecond:heroSpeed(p,c,w),incomingDamageMultiplier:1-(gear.some(i=>i.category==='armor'&&i.equipped&&i.usable)?c.gear.armorReduction:0)-(weapon&&isMeleeWeapon(weapon.kind)?MELEE_DAMAGE_ABSORPTION:0)-(inHD?hdRoleAbsorption(combatRole,!!weapon&&isMeleeWeapon(weapon.kind)):0)},resources:resource(p.resources),bleedRemainingGameMs:p.bleedDueGameMs===null?null:Math.max(0,p.bleedDueGameMs-w.gameMs),hospitalRemainingWallMs:hospitalRemainingWallMs(p,w.lastObservedWallMs,hospitalTrainers),reviveCountThisWave:p.reviveCountThisWave,talents:{points:freeTalentPoints(p,c),earned:earnedTalentPoints(p),taken:[...talentsOf(p)],respecs:respecsOf(p),respecCost:respecCost(w,p,c),cards:talentCards(w,p,c)}};});
 const d=w.difficulty;
 const hull=(h:WorldState['walls'][number])=>({id:h.id,mapId:h.mapId,cell:cell(h.cell),hp:h.hp,maxHp:h.maxHp});
 const leaderboard=w.settledLeaderboard&&w.phase==='preparation'&&w.phaseId===w.settledLeaderboard.phaseId?{...w.settledLeaderboard,pages:w.settledLeaderboard.pages.map(p=>({...p,entries:p.entries.map(entry=>({...entry}))}))}:undefined;
 return {schemaVersion:1,sessionEpoch,seq,serverWallMs,gameMs:w.gameMs,fixedStepMs:50,speed:w.speed,paused:pauseReasons.length>0,pauseReasons,testMode:w.testMode,run:{id:w.runId,wave:w.wave,waveId:w.waveId,phase:w.phase,phaseId:w.phaseId,phaseRemainingGameMs:w.phaseDueGameMs===null?null:Math.max(0,w.phaseDueGameMs-w.gameMs),phaseElapsedGameMs:w.gameMs-w.phaseStartedGameMs,leaksPending:w.leaks.length,...(w.tdOutcome?{tdOutcome:{...w.tdOutcome}}:{})},map:mapView(w.map),walls:w.walls.map(h=>hull(h)),core:hull(w.core),players,enemies:w.enemies.map(enemy),towers:w.towers.map(t=>tower(t,w,c)),forts:w.forts.map(fort),bags:w.bags.map(b=>{const items=w.items.filter(i=>i.location.kind==='bag'&&i.location.bagId===b.id).map(i=>summary(w,i,c)),isCurrent=w.phase==='hero-defense'&&w.map.kind!=='td'&&b.battleId===w.phaseId&&items.length>0;return {id:b.id,ownerId:b.ownerId,ownerName:w.players.find(p=>p.id===b.ownerId)!.name,cell:cell(b.cell),battleId:b.battleId,items,pickupAvailable:isCurrent&&players.some(view=>{const p=w.players.find(source=>source.id===view.id);return !!p&&p.joined&&p.lifeState==='alive'&&p.deployed&&p.deployedMapId===w.map.id&&p.position&&Math.hypot(p.position.x-(b.cell.x+.5),p.position.y-(b.cell.y+.5))<=c.roles.interactionRange+1e-9;})};}),difficulty:{lockedWaveId:d.lockedWaveId,rawBudget:d.rawBudget,lockedBudget:d.lockedBudget,previousBudget:d.previousBudget,active:d.active,passive:d.passive,living:d.living,wounded:d.wounded,hospitalized:d.hospitalized,deployable:d.deployable,effectivePlayers:d.effectivePlayers,defensePower:d.defensePower,powerFactor:d.powerFactor,capReason:d.capReason,coefficients:Object.fromEntries(Object.entries(d.coefficients)),composition:d.composition.map(e=>({kind:e.kind,count:e.count,threatCost:e.threatCost}))},stats:stats(w.stats),events:w.events.map(event),recentWaves:w.recentWaves.map(r=>({waveId:r.waveId,wave:r.wave,outcome:r.outcome,stats:stats(r.stats)})),...(leaderboard?{leaderboard}:{}),catalogs:{...structuredClone(c.catalogs),actions,talents:structuredClone(c.talents.catalog)}};
}

