import {ACHIEVEMENT_GROUPS,BOSS_TROPHIES,achievementTier,type FeatCounter} from '../shared/achievements.js';
import type {EnemyView} from '../shared/contracts.js';
import type {GameConfig} from './config.js';
import type {TalentOutcome} from './talents.js';
import {pushEvent,type PlayerRecord,type WorldState} from './state.js';
// Epic 9 ticket 5: achievements are granted once with an achievement event; counters live in p.feats and survive defeats.
// Activity is passed in as a predicate (progression -> difficulty would be an import cycle), so this module imports no progression or difficulty code.
/** Grants the achievement once; returns whether it was new. */
export function earn(w:WorldState,p:PlayerRecord,id:string):boolean {
 if(p.achievements.includes(id))return false;
 p.achievements.push(id);
 pushEvent(w,{id:'ach_'+p.id+'_'+id,gameMs:w.gameMs,wallMs:w.lastObservedWallMs,mapId:w.map.id,phaseId:w.phaseId,kind:'achievement',sourceId:p.id,targetId:null,position:p.position?{...p.position}:null,amount:null,text:id,style:null});
 return true;
}
const feats=(p:PlayerRecord)=>p.feats??={};
/** Every tier of the group whose target the counter has reached, in order: a jump from 0 to 60 grants veteran-1 and veteran-2, never skips. */
export function earnTiers(w:WorldState,p:PlayerRecord,groupId:string,value:number):void {
 const group=ACHIEVEMENT_GROUPS.find(g=>g.id===groupId);if(!group)return;
 for(const tier of group.tiers)if(tier.target!==null&&value>=tier.target)earn(w,p,tier.id);
}
/** Squad membership at the moment of the event: joined, in this wave's squad, not excluded from it. */
const inWaveSquad=(p:PlayerRecord,w:WorldState):boolean=>p.joined&&p.eligibleWaveId===w.waveId&&p.excludedWaveId!==w.waveId;
const byId=(a:PlayerRecord,b:PlayerRecord):number=>a.id<b.id?-1:a.id>b.id?1:0;
/** Called only for an active hero of a victorious wave (progression.ts awardWaveVictory). eligibleIds is the wave's deduplicated squad list. */
export function awardVictoryAchievements(w:WorldState,p:PlayerRecord,runCount:number,eligibleIds:readonly string[],config:GameConfig):void {
 earn(w,p,'first-wave');if(runCount>=config.progression.survivalAchievementWaves)earn(w,p,'five-waves');
 const f=feats(p);f.victories=(f.victories??0)+1;earnTiers(w,p,'veteran',f.victories);
 // Reaching wave N is winning wave N-1, so the best wave is the victory wave plus one.
 f.bestWave=Math.max(f.bestWave??0,w.wave+1);earnTiers(w,p,'long-run',f.bestWave);
 if(w.core.hp>0&&w.core.hp<0.1*w.core.maxHp)earn(w,p,'last-stand');
 if(w.wave>=8&&w.tdOutcome&&w.tdOutcome.total>0&&w.tdOutcome.leaked===0&&w.tdOutcome.adminResolved===0)earn(w,p,'clean-work');
 if(eligibleIds.length>=2){const alive=eligibleIds.map(id=>w.players.find(q=>q.id===id)).filter((q):q is PlayerRecord=>q!==undefined&&q.lifeState==='alive');if(alive.length===1&&alive[0]!.id===p.id)earn(w,p,'loner');}
 const wc=w.waveContributions;
 if(wc?.hdCombat&&!((wc.hdTaken[p.id]??0)>0)&&(wc.hdKills?.[p.id]??0)>=15&&p.lifeState==='alive')earn(w,p,'flawless');
}
/** A monster died in the wave (td.ts killEnemy, hero.ts recordHDKill): active squad heroes record the kind; a boss also gives kingslayer and its trophy. */
export function awardEnemyDown(w:WorldState,kind:EnemyView['kind'],_config:GameConfig,active:(p:PlayerRecord)=>boolean):void {
 for(const p of w.players.filter(q=>inWaveSquad(q,w)&&active(q)).sort(byId)){
  const species=feats(p).species??=[];if(!species.includes(kind))species.push(kind);earnTiers(w,p,'naturalist',species.length);
  const trophy=BOSS_TROPHIES[kind];if(trophy){earn(w,p,'kingslayer');earn(w,p,trophy);}
 }
}
/** A completed revive by a medic (medical.ts): the rescuer counts a revive, the revived hero counts being revived. Admin revives do not reach here. */
export function awardRevive(w:WorldState,rescuer:PlayerRecord,target:PlayerRecord):void {
 earn(w,rescuer,'first-revive');const r=feats(rescuer);r.revives=(r.revives??0)+1;earnTiers(w,rescuer,'savior',r.revives);
 const t=feats(target);t.revived=(t.revived??0)+1;earnTiers(w,target,'survivor',t.revived);
}
export function awardGearRescue(w:WorldState,carrier:PlayerRecord):void {earn(w,carrier,'first-gear-rescue');}
/** A hero finishes a tower with its own build task (td.ts). Admin towers do not count. */
export function awardTowerBuilt(w:WorldState,p:PlayerRecord):void {const f=feats(p);f.towers=(f.towers??0)+1;earnTiers(w,p,'builder',f.towers);}
// 9.5 (D2, D10, D11): the chronicle is derived from the catalog and the hero's achievements; a title is the id of an earned tier that carries one.
export interface ChronicleEntry {id:string;name:string;hidden:boolean;tier:number;tiers:number;progress:number|null;target:number|null;rewards:string[]}
const ROMAN=['I','II','III'];
const normalizeTitle=(s:string):string=>s.normalize('NFC').toLowerCase().replaceAll('ё','е').replace(/\s+/g,' ').trim();
const counterValue=(p:PlayerRecord,counter:FeatCounter):number=>counter==='species'?(p.feats?.species?.length??0):(p.feats?.[counter]??0);
export function chronicleEntries(p:PlayerRecord,config:GameConfig):ChronicleEntry[] {
 return ACHIEVEMENT_GROUPS.map(g=>{
  const ids=g.tiers.map(t=>t.id),tier=ids.filter(id=>p.achievements.includes(id)).length,topIndex=g.tiers.reduce((m,t,i)=>p.achievements.includes(t.id)?i:m,-1);
  if(g.hidden&&tier===0)return {id:g.id,name:'???',hidden:true,tier:0,tiers:g.tiers.length,progress:null,target:null,rewards:[]};
  const name=g.id==='trophies'?g.name:g.tiers.length===1?g.tiers[0]!.name:g.name+(topIndex>=0?' '+ROMAN[topIndex]:'');
  const progress=g.id==='trophies'?tier:g.counter===null?null:counterValue(p,g.counter);
  const target=g.id==='trophies'?5:g.counter===null?null:(g.tiers.find(t=>!p.achievements.includes(t.id))?.target??null);
  const rewards=[...g.tiers.flatMap(t=>t.title?['титул «'+t.title+'»']:[]),...config.talents.catalog.filter(t=>t.requires.some(r=>r.kind==='achievement'&&ids.includes(r.id))).map(t=>'талант «'+t.name+'»'),...(g.id==='long-run'?['+1 ◆ в каждом забеге']:[])];
  return {id:g.id,name,hidden:g.hidden,tier,tiers:g.tiers.length,progress,target,rewards};
 });
}
/** Name of the title the hero wears (p.title is the id of the tier that gives it), or null. */
export function titleName(p:PlayerRecord):string|null {return p.title?achievementTier(p.title)?.tier.title??null:null;}
/** Titles of the earned tiers that carry one, in catalog order. */
export function availableTitles(p:PlayerRecord):{id:string;name:string}[] {
 return ACHIEVEMENT_GROUPS.flatMap(g=>g.tiers.flatMap(t=>t.title&&p.achievements.includes(t.id)?[{id:t.id,name:t.title}]:[]));
}
const CLEAR_WORDS=['нет','снять','без титула'];
/** `!титул`: sets a title the hero has earned, or clears it. Unearned titles (hidden or not) are refused without naming them. */
export function setTitle(p:PlayerRecord,text:string):TalentOutcome {
 const q=normalizeTitle(text),titles=availableTitles(p);
 const list=titles.length?'Доступны: '+titles.map(t=>t.name).join(', ')+'.':'Титулов пока нет — их дают ачивки (!летопись).';
 if(!q)return {ok:false,code:'UNKNOWN_TITLE',message:'Укажите титул. '+list};
 if(CLEAR_WORDS.includes(q)){delete p.title;return {ok:true,code:'TITLE_CLEARED',message:'Титул снят.'};}
 const hit=titles.find(t=>normalizeTitle(t.name)===q);
 if(hit){p.title=hit.id;return {ok:true,code:'TITLE_SET',message:'Титул «'+hit.name+'» выбран.'};}
 return {ok:false,code:'UNKNOWN_TITLE',message:'Титул «'+text+'» недоступен. '+list};
}
