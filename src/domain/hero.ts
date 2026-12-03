import {SPEAR_KIND,BATTLE_AXE_KIND,BATTLE_AXE_SWING_DEGREES,isMeleeWeapon,type Cell,type EnemyView,type Position,type ShotAnimation,type WeaponKind} from '../shared/contracts.js';
import {weaponShotStyle} from '../shared/shot-animation.js';
import {aimRailgun,railgunTargets} from './railgun.js';
import {launchShot,resolveShots,type PendingShot} from './pending-shots.js';
import {weaponPenetration,type GameConfig} from './config.js';
import {pushEvent,type WorldState,type PlayerRecord} from './state.js';
import {EXPANDED_HOME_SEED,isWalkable,sameCell,byId,cellOf,center,distance} from './map.js';
import {heroWalkingDistances,isHeroWallBlocked} from './hero-path.js';
import {MOVE_CENTER_TOLERANCE,planMove,type MoveOptions} from './movement.js';
import {replaceExclusiveTask,cancelExclusiveTask} from './tasks.js';
import {enterWound} from './injury.js';
import {medicalPatient,medicalApproachCell,inMedicalReach,damageInterruptsChannel} from './medical.js';
import {homeLayout,coreRectOf,HD_FLANK_ENTRY_WIDTH} from './home-defense.js';
import {isDefaultDefenseAnchor} from './hd-approach.js';
import {hdMonsterRouting,forgetHDMonsterRoute,MONSTER_STEPS} from './hd-monster-routing.js';
import {isActive} from './difficulty.js';
import {applyHit,deathEffects,explodeOf,hitRoll,siegeMultiplier,stepEnemyAbilities,towerSuppression,tryRebirth} from './enemy-abilities.js';
import {awardActionWork,markContribution} from './speedup.js';
import {equippedWeapon,holdsMeleeWeapon} from './economy.js';
import {MELEE_DAMAGE_ABSORPTION,hdRoleAbsorption,hdRoleInterval,hdRoleRange,rawWeaponDamage} from './progression.js';
import {markHDCombat,recordAction,recordHDDamage,recordHDKillBy,recordHDTaken} from './wave-leaderboards.js';
import {awardEnemyDown} from './achievements.js';
import {steadyHandHolds,STEADY_HAND_EXTENSION_MS} from './mastery.js';
import {reviveWounded} from './medical.js';
import {awardRevive} from './achievements.js';
import {applyHitTalents,armorPierceFor,guardianAngelFor,hdSpeedFactor,heroGuarded,impactDamageFactor,lastStandInterval,launchDamageFactor,markGuardianAngel,mirrorHDEffects,nextShotIgnites,shoulderAbsorption,useSecondWind} from './talent-effects.js';

const EXTERIOR_STAND_OFF=1e-7;
const ATTACK_RECHECK_GAME_MS=300;
const ATTACK_INTERCEPT_SEPARATION=2;
type Rect={x:number;y:number;width:number;height:number};
function pointToRectDistance(p:Position,r:Rect):number {
 const dx=Math.max(r.x-p.x,0,p.x-(r.x+r.width)),dy=Math.max(r.y-p.y,0,p.y-(r.y+r.height));return Math.hypot(dx,dy);
}
function exteriorApproachPosition(from:Position,cell:Cell):Position {
 const clamp=(value:number,min:number,max:number)=>Math.max(min,Math.min(max,value)),stand=EXTERIOR_STAND_OFF;
 const candidates:Position[]=[
  {x:cell.x-stand,y:clamp(from.y,cell.y,cell.y+1)},
  {x:cell.x+1+stand,y:clamp(from.y,cell.y,cell.y+1)},
  {x:clamp(from.x,cell.x,cell.x+1),y:cell.y-stand},
  {x:clamp(from.x,cell.x,cell.x+1),y:cell.y+1+stand},
 ];
 return candidates.sort((a,b)=>distance(from,a)-distance(from,b))[0]!;
}
function orthogonalStep(from:Position,to:Position,travel:number):Position {
 const dx=to.x-from.x,dy=to.y-from.y,horizontal=Math.abs(dx)>1e-9,delta=horizontal?dx:dy,step=Math.min(Math.abs(delta),travel);
 return horizontal?{x:from.x+Math.sign(dx)*step,y:from.y}:{x:from.x,y:from.y+Math.sign(dy)*step};
}

// run25 H2 monster AI. One reverse Dijkstra per step from the core rect (goal, cost 0). Entering a live structure (wall segment with hp>0,
// fort with hp>0) costs 1+BREACH, BREACH = 4·W·H, any other walkable cell costs 1, water and blocked cells are never entered. A monster
// therefore takes an open detour whenever one exists and breaks a structure only when the way is sealed.
type MonsterField={key:string;cost:Float64Array;dist:Float64Array};
const monsterFields:[MonsterField?,MonsterField?]=[];
function heapPush(heap:number[],value:number):void {
 heap.push(value);let i=heap.length-1;while(i>0){const parent=(i-1)>>1;if(heap[parent]!<=value)break;heap[i]=heap[parent]!;i=parent;}heap[i]=value;
}
function heapPop(heap:number[]):number {
 const top=heap[0]!,last=heap.pop()!;if(heap.length){let i=0;for(;;){let child=2*i+1;if(child>=heap.length)break;const right=child+1;if(right<heap.length&&heap[right]!<heap[child]!)child=right;if(heap[child]!>=last)break;heap[i]=heap[child]!;i=child;}heap[i]=last;}
 return top;
}
function monsterFieldOf(w:WorldState,coreSide=false):MonsterField {
 const W=w.map.width,H=w.map.height,N=W*H,r=coreRectOf(w.map),live=[...w.walls.filter(s=>s.hp>0).map(s=>s.cell),...w.forts.filter(f=>f.hp>0).map(f=>f.cell)];
 const limitX=coreSide?homeLayout(w.map).wallColumn:W;
 const key=[w.map.id,w.map.fingerprint,W,H,limitX,r.x,r.y,r.width,r.height,...live.map(c=>c.x+','+c.y).sort()].join('|');
 const slot=coreSide?1:0,cached=monsterFields[slot];
 if(cached?.key===key)return cached;
 const BREACH=4*N,cost=new Float64Array(N),dist=new Float64Array(N).fill(Infinity),heap:number[]=[];
 for(let i=0;i<N;i++){const t=w.map.terrain[i];cost[i]=i%W>=limitX||t==='water'||t==='blocked'?-1:1;}
 for(const c of live){const i=c.y*W+c.x;if(cost[i]!>=0)cost[i]=1+BREACH;}
 for(let y=r.y;y<r.y+r.height;y++)for(let x=r.x;x<r.x+r.width;x++){if(x<0||y<0||x>=W||y>=H)continue;const i=y*W+x;if(cost[i]!>=0){cost[i]=0;dist[i]=0;heapPush(heap,i);}}
 while(heap.length){
  const top=heapPop(heap),i=top%N,d=(top-i)/N;if(d>dist[i]!)continue;
  const x=i%W,y=(i-x)/W;
  for(const [dx,dy] of MONSTER_STEPS){const nx=x+dx,ny=y+dy;if(nx<0||ny<0||nx>=W||ny>=H)continue;const j=ny*W+nx;if(cost[j]!<0)continue;const next=d+cost[i]!;if(next<dist[j]!){dist[j]=next;heapPush(heap,next*N+j);}}
 }
 return monsterFields[slot]={key,cost,dist};
}
function liveWallAt(w:WorldState,cell:Cell):WorldState['walls'][number]|undefined {return w.walls.find(s=>s.hp>0&&sameCell(s.cell,cell));}
function liveFortAt(w:WorldState,cell:Cell):WorldState['forts'][number]|undefined {return w.forts.find(f=>f.hp>0&&sameCell(f.cell,cell));}
function orthogonalMove(e:EnemyView,to:Position,travel:number):boolean {
 const remaining=distance(e.position,to);if(remaining<=1e-12)return false;e.position=orthogonalStep(e.position,to,travel);return true;
}
// 8.4 A2 (C-1): a hero with an unchosen home anchor holds the defense slot it was given on HD entry (its current anchor).
function homeAnchor(w:WorldState,p:PlayerRecord):Cell|null {return p.defenseAnchor&&w.homeMap&&isDefaultDefenseAnchor(w.homeMap,p.defenseAnchor)?p.anchor??p.defenseAnchor:p.defenseAnchor??p.anchor;}
function effectiveRole(w:WorldState,p:PlayerRecord,c:GameConfig):PlayerRecord['role'] {
 return isActive(p,w,c)?p.role:'defense';
}
function defensePriorities(w:WorldState):Map<string,number> {
 const wallColumn=homeLayout(w.map).wallColumn,liveWalls=w.walls.filter(wall=>wall.hp>0);
 const walls=new Map(liveWalls.map(wall=>[wall.id,wall.cell]));
 const heroes=new Map(w.players.filter(p=>p.deployed&&p.lifeState==='alive'&&p.position).map(p=>[p.id,p.position!]));
 const priorities=new Map<string,number>();
 for(const enemy of w.enemies){
  if(enemy.hp<=0)continue;
  if(enemy.targetId===w.core.id){priorities.set(enemy.id,0);continue;}
  if(enemy.position.x<wallColumn){priorities.set(enemy.id,1);continue;}
  if(enemy.targetId===null)continue;
  const wall=walls.get(enemy.targetId),hero=heroes.get(enemy.targetId),reach=enemy.attackRangeCells+1e-9;
  const canHitWall=(cell:Cell)=>pointToRectDistance(enemy.position,{...cell,width:1,height:1})<=reach;
  // A wall attacker can turn on a nearby hero before the defender can reach it with a melee weapon.
  if(wall&&canHitWall(wall)||hero&&distance(enemy.position,hero)<=reach&&liveWalls.some(wall=>canHitWall(wall.cell)))priorities.set(enemy.id,2);
 }
 return priorities;
}
// An exterior enemy may turn on the arriving defender before the defender's melee range is reached.
function defensePriority(priorities:ReadonlyMap<string,number>,p:PlayerRecord,enemy:EnemyView):number {
 return priorities.get(enemy.id)??(enemy.targetId===p.id&&p.position&&distance(p.position,enemy.position)<=enemy.attackRangeCells+1e-9?3:4);
}

/** Check the angle from the hero's aim to a candidate. */
function inAttackCone(origin:Position,aim:Position,target:Position,totalDegrees=90):boolean {
 const ax=aim.x-origin.x,ay=aim.y-origin.y,tx=target.x-origin.x,ty=target.y-origin.y;
 if(ax===0&&ay===0||tx===0&&ty===0)return true;
 const dot=ax*tx+ay*ty,cross=ax*ty-ay*tx;
 return Math.atan2(Math.abs(cross),dot)<=totalDegrees*Math.PI/360+1e-12;
}
export {inAttackCone as inShotgunCone};

export function selectWeaponTargets(origin:Position,aim:Position,enemies:readonly EnemyView[],kind:WeaponKind,range:number,maxTargets:number):EnemyView[] {
 const candidates=enemies.filter(e=>e.hp>0&&distance(origin,e.position)<=range+1e-9&&
  (kind!=='shotgun'||inAttackCone(origin,aim,e.position,90)));
 candidates.sort((a,b)=>kind!=='pistol'&&kind!=='shotgun'?distance(a.position,aim)-distance(b.position,aim)||distance(origin,a.position)-distance(origin,b.position)||byId(a,b):distance(origin,a.position)-distance(origin,b.position)||byId(a,b));
 return candidates.slice(0,kind==='shotgun'?Math.min(3,maxTargets):1);
}
export function heroDamage(raw:number,resistance:number,armor:number,penetration=0):number {
 return Math.max(1,raw*(1-Math.max(0,resistance-penetration))*(1-armor));
}

function event(w:WorldState,kind:'shot'|'hit'|'kill'|'wound',sourceId:string,targetId:string,position:Position,amount:number,text:string,shot?:ShotAnimation):void {
 const sequence=(w.counters.hdEvent??0)+1;w.counters.hdEvent=sequence;
 pushEvent(w,{id:'hd_'+w.runId+'_'+sequence,gameMs:w.gameMs,wallMs:w.lastObservedWallMs,mapId:w.map.id,phaseId:w.phaseId,kind,sourceId,targetId,position:{...position},amount,text,style:null,...(shot?{shot}:{})});
}
function recordHDKill(w:WorldState,enemy:EnemyView,c:GameConfig):void {
 delete w.counters['hd_enemy_'+enemy.id];
 forgetHDMonsterRoute(w,enemy.id);
 w.stats.hdKilled++;
 awardEnemyDown(w,enemy.kind,c,p=>isActive(p,w,c));
}
function attackHero(w:WorldState,p:PlayerRecord,c:GameConfig,intentOf:()=>HeroIntent,priorities:ReadonlyMap<string,number>):boolean {
 if(!p.deployed||p.lifeState!=='alive'||!p.position)return false;
 // A hero busy with any finite task (build, upgrade, fortify, repair, mine, train, revive, heal) holds fire: both hands are occupied. Only a
 // move task leaves the weapon free, so a hero can shoot while running to a point. A revive or heal (5.1) is interrupted by movement, a role
 // choice or the phase end, and by damage except for an acting medic's revive or heal (user decisions D4 and D9, medical.ts damageInterruptsChannel).
 if(p.task&&p.task.kind!=='move')return false;
 const weapon=equippedWeapon(w,p,c);if(!weapon)return false;
 // A medic keeps the selected patient's pending medical intent, including at
 // adjacent range, until that patient is no longer eligible. Treatment starts in medical.ts stepMedicAutomation (5.1).
 const role=effectiveRole(w,p,c);
 const focus=p.attackIntent?.phaseId===w.phaseId?p.attackIntent:undefined;
 if(role==='medic'&&!focus?.ordered&&!p.task?.work&&intentOf().kind==='patient')return false;
 const range=hdRoleRange(role,weapon.def.kind,weapon.def.range),interval=lastStandInterval(w,hdRoleInterval(role,weapon.def.intervalGameMs),c);
 const due=p.cooldowns.hdAttack??0;if(due>w.gameMs)return false;
 const inRange=w.enemies.filter(e=>e.hp>0&&distance(p.position!,e.position)<=range+1e-9);
 if(!inRange.length)return false;
 inRange.sort((a,b)=>(role==='defense'?defensePriority(priorities,p,a)-defensePriority(priorities,p,b):0)||distance(p.position!,a.position)-distance(p.position!,b.position)||byId(a,b));
 const attacking=role==='attack'||focus?.ordered===true;
 const intent=attacking?focus:undefined;
 // Keep the primary aim synchronized with the automatic chase. Explicit moves still permit opportunistic fire.
 const primary=intent?inRange.find(e=>e.id===intent.targetId):attacking?
  inRange.find(e=>e.targetId===w.core.id)??inRange.find(e=>e.position.x<homeLayout(w.map).wallColumn)??inRange[0]:inRange[0];
 if(!primary)return false;
 const kind=weapon.def.kind,origin=p.position;
 let targets=[primary];
 switch(kind){
  case 'shotgun':targets=selectWeaponTargets(origin,primary.position,inRange,kind,range,weapon.def.maxTargets);break;
  case SPEAR_KIND:{
   const cell=cellOf(primary.position);
   targets=[primary,...w.enemies.filter(e=>e!==primary&&e.hp>0&&sameCell(cell,cellOf(e.position))).sort(byId)];
   break;
  }
  case BATTLE_AXE_KIND:{
   const at=primary.position,aim=at.x===origin.x&&at.y===origin.y?{x:origin.x,y:origin.y-1}:at;
   targets=inRange.filter(e=>inAttackCone(origin,aim,e.position,BATTLE_AXE_SWING_DEGREES));
   break;
  }
  case 'halberd':targets=inRange;break;
 }
 if(!targets.length)return false;
 if(kind==='shotgun'&&(attacking||role==='defense')&&!targets.includes(primary))targets[targets.length-1]=primary;
 p.cooldowns.hdAttack=w.gameMs+interval;
 const aim=targets.includes(primary)?primary:targets[0]!;
 const beam=kind==='railgun'?aimRailgun(origin,aim.position,w.map):undefined;
 const practice=isActive(p,w,c)?{practiceGameMs:interval}:{};
 // 9.6 D3/D5: Меткость, Знамя, Последний рубеж at launch; every fifth ranged shot of a Пепельный залп holder ignites its targets.
 const melee=isMeleeWeapon(kind),ignite=nextShotIgnites(w,p,melee);
 const shot=launchShot(w,{sourceId:p.id,style:weaponShotStyle(kind),damage:rawWeaponDamage(weapon.def,p,c)*launchDamageFactor(w,p,melee,c),penetration:weaponPenetration(c,kind),...practice,...(beam?{beam}:{}),...(ignite?{ignite:true as const}:{})},aim,targets);
 event(w,'shot',p.id,aim.id,origin,0,kind,shot);
 return true;
}

function heroDefenseImpact(w:WorldState,shot:PendingShot,enemies:Map<string,EnemyView>,c:GameConfig):boolean {
 let changed=false;
 const shooter=shot.style==='sentry'?undefined:w.players.find(q=>q.id===shot.sourceId);
 const targets=shot.beam?railgunTargets(shot.beam,enemies.values()):shot.targetIds.map(id=>enemies.get(id));
 for(const enemy of targets){
  if(!enemy||enemy.hp<=0)continue;
  const melee=shot.style==='melee',resistance=melee?0:enemy.resistances.find(r=>r.kind==='ballistic-damage')?.reductionRatio??0;
  // 9.6 D4: Добивание, Охотник на вожаков, Знаток per target (HP before the hit); Бронелом lowers aura armour for melee.
  const hit=applyHit(c,enemy,heroDamage(shot.damage*impactDamageFactor(shooter,enemy),resistance,0,shot.penetration),hitRoll(enemy.id,[shot.sourceId,shot.firedGameMs]),false,armorPierceFor(shooter,melee));
  if(hit.evaded)continue;
  const amount=hit.dealt;
  enemy.hp=Math.max(0,enemy.hp-hit.hpDamage);
  applyHitTalents(w,c,shooter,enemy,{melee,dealt:amount,ignite:shot.ignite===true});
  w.stats.damage+=amount;if(shooter)recordHDDamage(w,shooter.id,amount);
  event(w,'hit',shot.sourceId,enemy.id,enemy.position,amount,shot.style==='sentry'?'sentry':'weapon');
  if(enemy.hp<=0&&!tryRebirth(c,enemy)){
   enemy.hp=0;
   recordHDKill(w,enemy,c);if(shooter){recordHDKillBy(w,shooter.id);recordAction(w,shooter.id,c.progression.actionXp?.kill??0);}
   event(w,'kill',shot.sourceId,enemy.id,enemy.position,amount,'hero-defense');
   deathEffects(w,c,enemy,child=>spawnChild(w,c,child));
  }
  changed=true;
 }
 if(changed&&shooter){
  markContribution(w,shooter,c);
  if(shot.practiceGameMs!==undefined&&shooter.joined&&isActive(shooter,w,c)){
   awardActionWork(w,shooter,shot.style==='melee'?'endurance':'shooting',shot.practiceGameMs,c);
  }
 }
 return changed;
}
/** A monster made in the defense (summon, split) joins the field at once; refused at the enemy limit. */
function spawnChild(w:WorldState,c:GameConfig,child:EnemyView):boolean {
 if(w.enemies.length>=Math.min(c.limits.maxEnemies,250))return false;
 w.enemies.push(child);return true;
}
/** A sapper blows up at its target: structures, the core and heroes in the radius take the blast, and the monster is gone. */
function detonate(w:WorldState,e:EnemyView,boom:NonNullable<ReturnType<typeof explodeOf>>,c:GameConfig):void {
 const origin=e.position,scale=e.buff?.damage??1,structure=boom.structureDamage*scale,core=coreRectOf(w.map);
 const blast=(hull:{id:string;hp:number},cell:Cell,text:string)=>{const amount=Math.min(hull.hp,structure);hull.hp=Math.max(0,hull.hp-amount);event(w,'hit',e.id,hull.id,center(cell),amount,text);};
 for(const wall of w.walls)if(wall.hp>0&&distance(center(wall.cell),origin)<=boom.radius+.5)blast(wall,wall.cell,'wall');
 for(const fort of [...w.forts].sort(byId))if(fort.hp>0&&distance(center(fort.cell),origin)<=boom.radius+.5){blast(fort,fort.cell,fort.kind);if(fort.hp===0)w.forts=w.forts.filter(f=>f.id!==fort.id);}
 if(w.core.hp>0&&pointToRectDistance(origin,core)<=boom.radius)blast(w.core,w.core.cell,'core');
 for(const p of [...w.players].sort(byId))if(p.deployed&&p.lifeState==='alive'&&p.position&&distance(p.position,origin)<=boom.radius)hurtHero(w,p,boom.heroDamage*scale,e.id,c);
 e.hp=0;recordHDKill(w,e,c);event(w,'kill',e.id,e.id,origin,0,'hero-defense');
}

/** Resolve the monster's attack or movement for this step. */
function enemyTurn(w:WorldState,e:EnemyView,c:GameConfig,field:MonsterField,coreFieldOf:()=>MonsterField,routing:ReturnType<typeof hdMonsterRouting>):boolean {
 const L=homeLayout(w.map),core=coreRectOf(w.map),W=w.map.width,H=w.map.height,range=e.attackRangeCells,travel=e.speedCellsPerGameSecond*(e.buff?.speed??1)*hdSpeedFactor(w,c,e)*c.clock.fixedStepMs/1000,key='hd_enemy_'+e.id;
 const attacksHeroes=e.kind!=='ram';
 const lock=attacksHeroes&&e.id.startsWith('adminenemy_')&&w.players.some(p=>p.id===e.targetId&&p.deployed&&p.lifeState==='alive')?e.targetId:null,setTarget=(id:string)=>{if(lock===null)e.targetId=id;};
 e.routeId='hd-main';e.routeProgress=e.position.x<L.wallColumn?1:0;if(lock===null)e.targetId=null;
 if(attacksHeroes){
  const hero=w.players.filter(p=>p.deployed&&p.lifeState==='alive'&&p.position&&(lock===null||p.id===lock)&&distance(p.position,e.position)<=range+1e-9).sort((a,b)=>distance(a.position!,e.position)-distance(b.position!,e.position)||byId(a,b))[0];
  if(hero){setTarget(hero.id);return damageHero(w,e,hero,c);}
 }
 const coreCentre={x:core.x+core.width/2,y:core.y+core.height/2};
 if(pointToRectDistance(e.position,core)<=range+1e-9){
  const target=w.core;setTarget(target.id);if(target.hp<=0)return false;
  if((w.counters[key]??0)>w.gameMs)return false;w.counters[key]=w.gameMs+e.attackIntervalGameMs;
  const boom=explodeOf(c,e);if(boom){detonate(w,e,boom,c);return true;}
  const amount=Math.min(target.hp,e.damage*(e.buff?.damage??1)*siegeMultiplier(c,e));target.hp=Math.max(0,target.hp-amount);event(w,'hit',e.id,target.id,center(target.cell),amount,'core');return true;
 }
 const u=cellOf(e.position);
 if(u.x<0||u.y<0||u.x>=W||u.y>=H)return false;
 let best=routing.next(e,u);
 if(!best){
  // A reachable route from inside keeps the monster on the core side and lets it battle enclosing forts.
  if(u.x<L.wallColumn){
   const coreField=coreFieldOf();
   if(Number.isFinite(coreField.dist[u.y*W+u.x]))field=coreField;
  }
  let bestTotal=Infinity,bestSpace=Infinity;
  for(const [dx,dy] of MONSTER_STEPS){
   const v={x:u.x+dx,y:u.y+dy};if(v.x<0||v.y<0||v.x>=W||v.y>=H)continue;const k=v.y*W+v.x,enter=field.cost[k]!,rest=field.dist[k]!;
   if(enter<0||!Number.isFinite(rest))continue;const total=enter+rest,space=distance(center(v),coreCentre);
   if(total<bestTotal||total===bestTotal&&space<bestSpace){best=v;bestTotal=total;bestSpace=space;}
  }
 }
 if(!best)return false;
 if(sameCell(best,u))return orthogonalMove(e,center(best),travel);
 const structure=liveWallAt(w,best),fort=structure?undefined:liveFortAt(w,best);
 if(structure||fort){
  const target=(structure??fort)!,text=structure?'wall':fort!.kind;setTarget(target.id);
  if(pointToRectDistance(e.position,{x:best.x,y:best.y,width:1,height:1})<=range+1e-9){
   if((w.counters[key]??0)>w.gameMs)return false;w.counters[key]=w.gameMs+e.attackIntervalGameMs;
   const boom=explodeOf(c,e);if(boom){detonate(w,e,boom,c);return true;}
   const amount=Math.min(target.hp,e.damage*(e.buff?.damage??1)*siegeMultiplier(c,e));target.hp=Math.max(0,target.hp-amount);event(w,'hit',e.id,target.id,center(best),amount,text);
   if(target.hp===0&&fort)w.forts=w.forts.filter(f=>f.id!==fort.id);
   return true;
  }
  return orthogonalMove(e,exteriorApproachPosition(e.position,best),travel);
 }
 return orthogonalMove(e,center(best),travel);
}

/** Batch spawn (run25 H2): the first hdBatchSize queued survivors enter on the spawn column, once the batch is due (no counter means due now). */
export function spawnHDBatch(w:WorldState,c:GameConfig):boolean {
 if(w.leaks.length===0)return false;
 const due=w.counters.hd_batch_next;if(due!==undefined&&w.gameMs<due)return false;
 const batchNo=w.counters.hd_batch_count??0,spawnColumn=homeLayout(w.map).spawnColumn,candidates:Cell[]=[];
 for(let y=0;y<w.map.height;y++){const cell={x:spawnColumn,y};if(isWalkable(w.map,cell)&&!w.forts.some(f=>f.hp>0&&sameCell(f.cell,cell)))candidates.push(cell);}
 const ranks=(cells:Cell[])=>{
  const values=new Map(cells.map(cell=>[cell,fnv32(JSON.stringify(cell.x===spawnColumn?[w.waveId,batchNo,cell.y]:[w.waveId,batchNo,cell.x,cell.y]))]));
  return cells.sort((a,b)=>values.get(a)!-values.get(b)!||a.y-b.y||a.x-b.x);
 };
 let entries=candidates;
 if(w.map.seed===EXPANDED_HOME_SEED){
  const flank=(y:number)=>ranks(Array.from({length:HD_FLANK_ENTRY_WIDTH},(_,i)=>({x:spawnColumn-HD_FLANK_ENTRY_WIDTH+1+i,y}))
   .filter(cell=>isWalkable(w.map,cell)&&!w.forts.some(f=>f.hp>0&&sameCell(f.cell,cell))));
  const east=ranks(candidates.filter(cell=>cell.y>=11&&cell.y<23));
  const groups=[east,flank(0),flank(w.map.height-1)];
  const offset=(fnv32(w.waveId)+batchNo)%groups.length,ordered=[...groups.slice(offset),...groups.slice(0,offset)];
  entries=[];
  for(let i=0;i<Math.max(...ordered.map(group=>group.length));i++){
   for(const group of ordered)if(group[i])entries.push(group[i]!);
  }
  if(!entries.length)entries=ranks(candidates);
 }else ranks(entries);
 if(!entries.length)return false;
 const batch=w.leaks.slice(0,c.combat.hdBatchSize);w.leaks=w.leaks.slice(batch.length);
 batch.forEach((enemy,i)=>{const cell=entries[i%entries.length]!;w.enemies.push({...enemy,position:center(cell),routeId:'hd-main',routeProgress:0,targetId:null,effects:[]});});if(batch.length)markHDCombat(w);
 w.counters.hd_batch_next=w.gameMs+c.combat.hdBatchIntervalGameMs;w.counters.hd_batch_count=batchNo+1;
 return true;
}
function fnv32(text:string):number {let hash=2166136261;for(let i=0;i<text.length;i++){hash^=text.charCodeAt(i);hash=Math.imul(hash,16777619);}return hash>>>0;}

function hurtHero(w:WorldState,p:PlayerRecord,raw:number,sourceId:string,c:GameConfig):void {
 // 9.6 D6: Второе дыхание guard ignores hits; Плечом к плечу adds absorption.
 if(heroGuarded(w,p))return;
 const armorForPlayer=w.items.some(i=>i.ownerId===p.id&&i.location.kind==='equipped'&&i.location.slot==='armor'&&i.condition>0&&c.gear.items.some(g=>g.id===i.catalogId&&g.category==='armor'))?c.gear.armorReduction:0,absorption=armorForPlayer+(holdsMeleeWeapon(w,p,c)?MELEE_DAMAGE_ABSORPTION:0)+hdRoleAbsorption(effectiveRole(w,p,c),holdsMeleeWeapon(w,p,c))+shoulderAbsorption(w,p);
 const potential=Math.max(1,raw*(1-absorption));let amount=Math.min(p.hp,potential);
 if(amount>=p.hp&&useSecondWind(w,p))amount=Math.max(0,p.hp-1);
 p.hp=Math.max(0,p.hp-amount);w.stats.damage+=amount;recordHDTaken(w,p.id,amount);event(w,'hit',sourceId,p.id,p.position!,amount,'enemy');
 if(p.hp>0&&damageInterruptsChannel(w,p,c)){if(steadyHandHolds(p,c))p.task!.dueGameMs+=STEADY_HAND_EXTENSION_MS;else cancelExclusiveTask(w,p);}
 if(p.hp===0&&enterWound(w,p,c)){
  event(w,'wound',sourceId,p.id,p.position!,0,'bleed');
  // 9.6 D7 Ангел-хранитель: the nearest unused holder within 3 cells lifts the fallen hero at once, without a medkit.
  const angel=guardianAngelFor(w,p,c);
  if(angel&&reviveWounded(w,p,c,angel.id,angel)){markGuardianAngel(w,angel);awardRevive(w,angel,p);recordAction(w,angel.id,c.progression.actionXp?.revive??0);markContribution(w,angel,c);}
 }
}
function damageHero(w:WorldState,e:EnemyView,p:PlayerRecord,c:GameConfig):boolean {
 const key='hd_enemy_'+e.id,next=w.counters[key]??0;if(next>w.gameMs)return false;w.counters[key]=w.gameMs+e.attackIntervalGameMs;
 const boom=explodeOf(c,e);if(boom){detonate(w,e,boom,c);return true;}
 hurtHero(w,p,e.damage*(e.buff?.damage??1),e.id,c);
 return true;
}

function sentryCombat(w:WorldState,c:GameConfig):boolean {
 let changed=false;for(const fort of [...w.forts].sort(byId))if(fort.kind==='sentry'&&fort.hp>0){const due=w.counters['hd_sentry_'+fort.id]??0;if(due>w.gameMs)continue;const sup=towerSuppression(w,c,fort.cell);if(sup.jammed)continue;const targets=w.enemies.filter(e=>e.hp>0&&distance(center(fort.cell),e.position)<=(fort.rangeCells??0)+1e-9).sort((a,b)=>distance(center(fort.cell),a.position)-distance(center(fort.cell),b.position)||byId(a,b));const target=targets[0];if(!target)continue;w.counters['hd_sentry_'+fort.id]=w.gameMs+Math.round((fort.intervalGameMs??1200)/sup.rate);
  const shot=launchShot(w,{sourceId:fort.id,style:'sentry',damage:(fort.damage??10)*sup.damage},target,[target]);
  event(w,'shot',fort.id,target.id,center(fort.cell),0,'sentry',shot);
  changed=true;
 }
 return changed;
}

function planHeroMove(w:WorldState,p:PlayerRecord,target:Cell,taskId:string,c:GameConfig,options?:MoveOptions):boolean {
 const task=planMove(w,p,target,taskId,c,options);if(!task)return false;
 return replaceExclusiveTask(w,p,task)=== 'OK';
}

function roleTarget(w:WorldState,p:PlayerRecord,c:GameConfig,anchor:Cell):EnemyView|null {
 if(!p.position)return null;
 const radius=c.roles.defensePursuit;
 const nearby=w.enemies.filter(e=>e.hp>0&&distance(p.position!,e.position)<=radius+1e-9&&distance(center(anchor),center(cellOf(e.position)))<=radius+1e-9);
 return nearby.sort((a,b)=>distance(p.position!,a.position)-distance(p.position!,b.position)||byId(a,b))[0]??null;
}
type HeroIntent={kind:'patient';target:PlayerRecord}|{kind:'enemy';target:EnemyView}|{kind:'anchor'};
function heroIntent(w:WorldState,p:PlayerRecord,c:GameConfig):HeroIntent {
 const role=effectiveRole(w,p,c);
 if(role==='medic'){
  // 5.1: one shared medical selection (wounded first, then low HP; only patients this medic can treat now), see medical.ts.
  const patient=medicalPatient(w,p,c);if(patient)return {kind:'patient',target:patient};
 }
 const anchor=homeAnchor(w,p);
 if(anchor){const enemy=roleTarget(w,p,c,anchor);if(enemy)return {kind:'enemy',target:enemy};}
 return {kind:'anchor'};
}
function roleTaskWithinRadius(p:PlayerRecord,anchor:Cell,radius:number):boolean {
 const task=p.task;if(!p.position||task?.kind!=='move'||distance(p.position,center(anchor))>radius+1e-9||distance(task.segmentStart,center(anchor))>radius+1e-9)return false;
 return task.route.slice(task.segment).every(cell=>distance(center(cell),center(anchor))<=radius+1e-9);
}
type AttackApproach={enemy:EnemyView;cell:Cell|null;pathLength:number};
function attackApproach(map:WorldState['map'],enemy:EnemyView,range:number,distances:Int32Array,firstLeg:number,startsVertical?:Uint8Array):AttackApproach|null {
 // Consider only cells whose centers can reach the enemy, including its own cell.
 const at=enemy.position;
 const minX=Math.max(0,Math.ceil(at.x-range-.5-1e-9)),maxX=Math.min(map.width-1,Math.floor(at.x+range-.5+1e-9));
 const minY=Math.max(0,Math.ceil(at.y-range-.5-1e-9)),maxY=Math.min(map.height-1,Math.floor(at.y+range-.5+1e-9));
 let best:AttackApproach|null=null,bestStartsVertical=false;
 for(let y=minY;y<=maxY;y++)for(let x=minX;x<=maxX;x++){
  const index=y*map.width+x,steps=distances[index]!,pathLength=firstLeg+steps;
  const vertical=startsVertical?.[index]===1;
  if(steps<0||best&&(pathLength>best.pathLength||pathLength===best.pathLength&&(!vertical||bestStartsVertical)))continue;
  if(Math.hypot(x+.5-at.x,y+.5-at.y)>range+1e-9)continue;
  best={enemy,cell:{x,y},pathLength};
  bestStartsVertical=vertical;
 }
 return best;
}
function manageAttackMovement(w:WorldState,p:PlayerRecord,c:GameConfig,anchor:Cell|null,position:Position,orderedTarget?:EnemyView):void {
 const weapon=equippedWeapon(w,p,c)?.def;
 const range=orderedTarget&&weapon?hdRoleRange(effectiveRole(w,p,c),weapon.kind,weapon.range):weapon?.range;
 const move=p.task?.kind==='move'?p.task:null,taskId='role_'+p.id+'_'+w.gameMs;
 const returnToAnchor=()=>{
  delete p.attackIntent;
  if(!anchor||sameCell(cellOf(position),anchor)){if(move)cancelExclusiveTask(w,p);}
  else if(!move||!sameCell(move.targetCell,anchor)){if(!planHeroMove(w,p,anchor,taskId,c)&&move)cancelExclusiveTask(w,p);}
 };
 if(range===undefined){returnToAnchor();return;}

 const intent=p.attackIntent?.phaseId===w.phaseId?p.attackIntent:undefined;
 const pursued=orderedTarget??(intent?w.enemies.find(e=>e.id===intent.targetId&&e.hp>0):undefined);
 const inRange=(enemy:EnemyView,from:Position=position)=>distance(from,enemy.position)<=range+1e-9;
 const nearest=(enemies:EnemyView[])=>enemies.sort((a,b)=>distance(position,a.position)-distance(position,b.position)||byId(a,b));
 const waypoint=move&&move.segmentProgress>1e-9?move.route[move.segment]:intent?.waypoint;
 const via=waypoint&&isWalkable(w.map,waypoint)&&!isHeroWallBlocked(w,w.map,waypoint)?waypoint:undefined;
 const origin=via??cellOf(position);
 const firstLeg=distance(position,center(origin));
 let distances:Int32Array|undefined,startsVertical:Uint8Array|undefined;
 const approach=(enemy:EnemyView):AttackApproach|null=>{
  if(inRange(enemy))return {enemy,cell:null,pathLength:0};
  startsVertical??=new Uint8Array(w.map.width*w.map.height);
  distances??=heroWalkingDistances(w,origin,undefined,startsVertical);
  return attackApproach(w.map,enemy,range,distances,firstLeg,startsVertical);
 };

 let target=pursued;
 let choice:AttackApproach|null=null;
 if(target){
  // An engaged hero keeps its aim. Brief range fluctuations after contact cannot trigger a return switch.
  if(!orderedTarget&&!inRange(target)&&w.gameMs-(intent?.lastInRangeGameMs??-Infinity)>=ATTACK_RECHECK_GAME_MS){
   const original=target;
   target=nearest(w.enemies.filter(enemy=>enemy.hp>0&&inRange(enemy)&&
    distance(enemy.position,original.position)+1e-9>=ATTACK_INTERCEPT_SEPARATION))[0]??original;
  }
  if(target===pursued&&!inRange(target)&&move&&inRange(target,center(move.targetCell))&&!isHeroWallBlocked(w,w.map,move.targetCell)){
   if(intent)delete intent.lostSinceGameMs;
   return;
  }
  choice=approach(target);
 }
 const lostSinceGameMs=!orderedTarget&&target&&!choice?(intent?.lostSinceGameMs??w.gameMs):undefined;
 if(!orderedTarget&&(!target||lostSinceGameMs!==undefined&&w.gameMs-lostSinceGameMs>=ATTACK_RECHECK_GAME_MS)){
  for(const enemy of nearest(w.enemies.filter(e=>e.hp>0&&e!==target))){
   choice=approach(enemy);
   if(choice){target=enemy;break;}
  }
 }
 if(!target){returnToAnchor();return;}

 const lastInRangeGameMs=choice?.cell===null?w.gameMs:target===pursued?intent?.lastInRangeGameMs:undefined;
 p.attackIntent={targetId:target.id,phaseId:w.phaseId,anchor:anchor??cellOf(position),...(orderedTarget?{ordered:true}:{}),
  ...(lastInRangeGameMs!==undefined?{lastInRangeGameMs}:{}),
  ...(!choice&&lostSinceGameMs!==undefined?{lostSinceGameMs}:{}),...(!choice?.cell&&via?{waypoint:via}:{})};
 const destination=choice?.cell;
 if(!destination){if(move)cancelExclusiveTask(w,p);return;}
 if(move&&sameCell(move.targetCell,destination))return;
 if(!planHeroMove(w,p,destination,taskId,c,{verticalFirst:true,...(via?{via}:{})})&&move)cancelExclusiveTask(w,p);
}
function manageDefenseMovement(w:WorldState,p:PlayerRecord,c:GameConfig,position:Position,priorities:ReadonlyMap<string,number>):void {
 const weapon=equippedWeapon(w,p,c)?.def,range=weapon?hdRoleRange('defense',weapon.kind,weapon.range):undefined,move=p.task?.kind==='move'?p.task:null;
 const current=cellOf(position),waypoint=move&&move.segmentProgress>1e-9?move.route[move.segment]:undefined;
 const via=waypoint&&!isHeroWallBlocked(w,w.map,waypoint)?waypoint:undefined;
 const origin=via??current,firstLeg=distance(position,center(origin));
 let distances:Int32Array|undefined,choice:AttackApproach|null=null,rank=Infinity;
 if(range!==undefined)for(const enemy of w.enemies){
  if(enemy.hp<=0)continue;
  const priority=defensePriority(priorities,p,enemy);
  if(priority===4||priority>rank)continue;
  const space=distance(position,enemy.position);
  const candidate=space<=range+1e-9?{enemy,cell:null,pathLength:0}:attackApproach(w.map,enemy,range,distances??=heroWalkingDistances(w,origin),firstLeg);
  if(!candidate)continue;
  if(priority<rank||!choice||(candidate.pathLength-choice.pathLength||space-distance(position,choice.enemy.position)||byId(enemy,choice.enemy))<0){
   rank=priority;choice=candidate;
  }
 }
 const orderedPosition=p.defensePositionOrderPhaseId===w.phaseId?p.defenseAnchor:null;
 const target=choice?choice.cell:orderedPosition;
 if(!target){if(move)cancelExclusiveTask(w,p);return;}
 if(move&&sameCell(move.targetCell,target))return;
 if(!planHeroMove(w,p,target,'role_'+p.id+'_'+w.gameMs,c,via?{via}:undefined)&&move&&!via)cancelExclusiveTask(w,p);
}
function manageRoleMovement(w:WorldState,p:PlayerRecord,c:GameConfig,intentOf:()=>HeroIntent,priorities:ReadonlyMap<string,number>):void {
 if(p.repairOrder||p.medicalOrder||p.buildOrder||!p.deployed||p.lifeState!=='alive'||!p.position||p.task&&p.task.kind!=='move'||p.task?.kind==='move'&&!p.task.id.startsWith('role_')){
  delete p.attackIntent;return;
 }
 const focus=p.attackIntent;
 if(focus?.ordered){
  const target=focus.phaseId===w.phaseId?w.enemies.find(e=>e.id===focus.targetId&&e.hp>0):undefined;
  if(target){manageAttackMovement(w,p,c,null,p.position,target);return;}
  delete p.attackIntent;
  if(p.task?.kind==='move')cancelExclusiveTask(w,p);
 }
 if(!p.task&&p.defensePositionOrderPhaseId===w.phaseId&&p.defenseAnchor&&
  distance(p.position,center(p.defenseAnchor))<=MOVE_CENTER_TOLERANCE)delete p.defensePositionOrderPhaseId;
 const role=effectiveRole(w,p,c);
 if(role==='defense'){delete p.attackIntent;manageDefenseMovement(w,p,c,p.position,priorities);return;}
 const anchor=homeAnchor(w,p);
 if(role==='attack'){manageAttackMovement(w,p,c,anchor,p.position);return;}
 delete p.attackIntent;
 if(!anchor)return;
 let target:Cell|null=null,chasing=false;
 const intent=intentOf(),radius=c.roles.defensePursuit;
 if(intent.kind==='patient'){
  if(!inMedicalReach(p,intent.target,c))target=medicalApproachCell(w,p,intent.target,c);
  else {if(p.task?.kind==='move'&&p.task.id.startsWith('role_'))cancelExclusiveTask(w,p);return;}
 }else if(intent.kind==='enemy'){target={x:Math.floor(intent.target.position.x),y:Math.floor(intent.target.position.y)};chasing=true;}
 if(!target){if(!sameCell({x:Math.floor(p.position.x),y:Math.floor(p.position.y)},anchor))target=anchor;else if(p.task?.kind==='move')cancelExclusiveTask(w,p);}
 if(target){
  const current={x:Math.floor(p.position.x),y:Math.floor(p.position.y)},roleTask=p.task?.kind==='move'&&p.task.id.startsWith('role_');
  if(sameCell(current,target)&&intent.kind!=='patient'){if(chasing&&roleTask)cancelExclusiveTask(w,p);return;}
  if(roleTask&&sameCell(p.task!.targetCell,target)&&(!chasing||roleTaskWithinRadius(p,anchor,radius)))return;
  if(chasing){
   if(planHeroMove(w,p,target,'role_'+p.id+'_'+w.gameMs,c,{bounds:{anchor,radius}}))return;
   if(roleTask)cancelExclusiveTask(w,p);
   if(distance(p.position,center(anchor))<=radius+1e-9)return;
   planHeroMove(w,p,anchor,'role_'+p.id+'_'+w.gameMs,c);return;
  }
  planHeroMove(w,p,target,'role_'+p.id+'_'+w.gameMs,c);
 }
}

export function stepHeroDefense(w:WorldState,c:GameConfig):boolean {
 if(w.phase!=='hero-defense')return false;return heroDefenseStep(w,c);
}
function heroDefenseStep(w:WorldState,c:GameConfig):boolean {
 let changed=spawnHDBatch(w,c);
 const hdKilled=w.stats.hdKilled;
 if(stepEnemyAbilities(w,c,child=>spawnChild(w,c,child)))changed=true;
 const living=[...w.enemies].sort(byId).filter(e=>e.hp>0);
 if(living.length){
  const field=monsterFieldOf(w);
  let coreField:MonsterField|undefined;
  const coreFieldOf=()=>coreField??=monsterFieldOf(w,true);
  const routing=hdMonsterRouting(w,cell=>{
   const field=coreFieldOf(),i=cell.y*w.map.width+cell.x;
   return field.cost[i]!+field.dist[i]!;
  });
  for(const enemy of living)if(enemyTurn(w,enemy,c,field,coreFieldOf,routing))changed=true;
 }

 if(resolveShots(w,(shot,enemies)=>heroDefenseImpact(w,shot,enemies,c)))changed=true;
 if(tickHDEffects(w,c))changed=true;
 if(w.stats.hdKilled!==hdKilled)w.enemies=w.enemies.filter(enemy=>enemy.hp>0);
 if(sentryCombat(w,c))changed=true;
 const priorities=defensePriorities(w);
  // Medics use the same patient for movement and for holding fire on this step.
 for(const p of [...w.players].sort(byId)){
  let intent:HeroIntent|undefined;const intentOf=()=>intent??=heroIntent(w,p,c);
  manageRoleMovement(w,p,c,intentOf,priorities);
  if(attackHero(w,p,c,intentOf,priorities))changed=true;
 }
 mirrorHDEffects(w);
 return changed;
}
/** 9.6 D5: one 50 ms tick of the poison and burn talent effects; the source hero gets the damage and the kill. Expired effects and
 * effects on dead monsters are dropped. */
function tickHDEffects(w:WorldState,c:GameConfig):boolean {
 const list=w.hdEffects;if(!list?.length)return false;
 const enemies=new Map(w.enemies.map(e=>[e.id,e])),dt=c.clock.fixedStepMs;let changed=false;
 for(const f of list){
  if(f.kind==='slow'||f.createdGameMs>=w.gameMs||f.expiresGameMs<w.gameMs)continue;
  const enemy=enemies.get(f.enemyId);if(!enemy||enemy.hp<=0)continue;
  const resistance=f.kind==='burn'?enemy.resistances.find(r=>r.kind==='fire-damage')?.reductionRatio??0:0;
  const hit=applyHit(c,enemy,f.magnitude*dt/1000*(1-resistance),null);
  enemy.hp=Math.max(0,enemy.hp-hit.hpDamage);
  const source=w.players.find(q=>q.id===f.sourceId);
  w.stats.damage+=hit.dealt;if(source)recordHDDamage(w,source.id,hit.dealt);
  if(enemy.hp<=0&&!tryRebirth(c,enemy)){
   enemy.hp=0;recordHDKill(w,enemy,c);if(source){recordHDKillBy(w,source.id);recordAction(w,source.id,c.progression.actionXp?.kill??0);}
   event(w,'kill',f.sourceId,enemy.id,enemy.position,hit.dealt,'hero-defense');
   deathEffects(w,c,enemy,child=>spawnChild(w,c,child));
  }
  changed=true;
 }
 const kept=list.filter(f=>f.expiresGameMs>w.gameMs&&(enemies.get(f.enemyId)?.hp??0)>0);
 if(kept.length)w.hdEffects=kept;else delete w.hdEffects;
 return changed;
}
