import type {CommandResult,TalentCard} from '../shared/contracts.js';
import type {GameConfig,TalentBranch,TalentCondition,TalentDef} from './config.js';
import type {PlayerRecord,WorldState} from './state.js';
import {hasMastery,isMastery,masteryRank} from './mastery.js';
// Epic 9 ticket 3: talent points, taking and respeccing talents. Effects are ticket 6, achievements ticket 5.
export {TALENT_BRANCH_NAMES} from '../shared/contracts.js';
const SKILL_NAMES:Record<'shooting'|'endurance'|'medicine'|'construction',string>={shooting:'стрельба',endurance:'выносливость',medicine:'медицина',construction:'строительство'};
export type TalentOutcome=Pick<CommandResult,'ok'|'code'|'message'|'data'>;
type Refusal={code:string;message:string};
const PHASE_REFUSAL:Refusal={code:'WRONG_PHASE',message:'Таланты берут и пересобирают только в Подготовке.'};
export const talentsOf=(p:PlayerRecord):string[]=>p.talents?.taken??[];
export const respecsOf=(p:PlayerRecord):number=>p.talents?.respecs??0;
// 9.5 (D9): Долгий забег II adds one point; the points stay derived, so the bonus holds at once and in every later run.
export const earnedTalentPoints=(p:PlayerRecord):number=>p.level-1+(p.achievements.includes('long-run-2')?1:0);
export const spentTalentPoints=(p:PlayerRecord,config:GameConfig):number=>talentsOf(p).reduce((sum,id)=>sum+(config.talents.catalog.find(t=>t.id===id)?.cost??0),0);
export const freeTalentPoints=(p:PlayerRecord,config:GameConfig):number=>Math.max(0,earnedTalentPoints(p)-spentTalentPoints(p,config));
// The first respec of a run is free; the next ones cost the configured coins per wave times the wave being prepared for.
export const respecCost=(w:WorldState,p:PlayerRecord,config:GameConfig):number=>respecsOf(p)===0?0:config.talents.respecCoinsPerWave*w.wave;
const normalize=(s:string):string=>s.normalize('NFC').toLowerCase().replaceAll('ё','е').replace(/\s+/g,' ').trim();
export function findTalent(config:GameConfig,text:string):TalentDef|undefined {
 const q=normalize(text);return config.talents.catalog.find(t=>normalize(t.id)===q||normalize(t.name)===q);
}
export function conditionText(p:PlayerRecord,cond:TalentCondition,config:GameConfig):string|null {
 if(cond.kind==='level')return p.level>=cond.level?null:`Нужен уровень забега ${cond.level} (сейчас ${p.level}).`;
 if(cond.kind==='skill'){const current=p.skills[cond.skill]??0;return current>=cond.rank?null:`Нужен навык «${SKILL_NAMES[cond.skill]}» ${cond.rank} (сейчас ${current}).`;}
 if(cond.kind==='talent')return talentsOf(p).includes(cond.id)?null:`Нужен талант «${config.talents.catalog.find(t=>t.id===cond.id)?.name??cond.id}».`;
 return p.achievements.includes(cond.id)?null:`Нужна ачивка «${cond.name}».`;
}
// Epic 9 ticket 4: mastery opens by itself at its skill rank; it is never taken, removed or respecced by a command.
export function masteryRefusal(t:TalentDef):Refusal {
 const r=t.requires[0],skill=r?.kind==='skill'?SKILL_NAMES[r.skill]:'навык';
 return {code:'MASTERY_AUTOMATIC',message:`«${t.name}» — мастерство: открывается само на ранге ${masteryRank(t)} навыка «${skill}», брать не нужно.`};
}
export function talentRefusal(w:WorldState,p:PlayerRecord,t:TalentDef,config:GameConfig,{ignorePhase}={ignorePhase:false}):Refusal|null {
 if(isMastery(t))return masteryRefusal(t);
 if(!ignorePhase&&w.phase!=='preparation')return PHASE_REFUSAL;
 if(talentsOf(p).includes(t.id))return {code:'TALENT_ALREADY_TAKEN',message:`Талант «${t.name}» уже взят.`};
 if(!t.enabled)return {code:'TALENT_CLOSED',message:`Талант «${t.name}» откроется в следующем обновлении.`};
 const unmet=t.requires.map(r=>conditionText(p,r,config)).filter((text):text is string=>text!==null);
 if(unmet.length)return {code:'TALENT_LOCKED',message:unmet.join(' ')};
 const free=freeTalentPoints(p,config);
 if(free<t.cost)return {code:'NO_TALENT_POINTS',message:`Не хватает ◆: нужно ${t.cost}, свободно ${free}.`};
 return null;
}
export function takeTalent(w:WorldState,p:PlayerRecord,text:string,config:GameConfig):TalentOutcome {
 if(w.phase!=='preparation')return {ok:false,...PHASE_REFUSAL};
 const t=findTalent(config,text);
 if(!t)return {ok:false,code:'UNKNOWN_TALENT',message:`Талант «${text}» не найден. Список: !таланты.`};
 if(isMastery(t))return {ok:false,...masteryRefusal(t)};
 const refusal=talentRefusal(w,p,t,config);
 if(refusal)return {ok:false,...refusal};
 p.talents??={taken:[],respecs:0};p.talents.taken.push(t.id);
 return {ok:true,code:'TALENT_LEARNED',message:`Талант «${t.name}» взят. Свободно ◆: ${freeTalentPoints(p,config)}.`};
}
export function respecTalents(w:WorldState,p:PlayerRecord,config:GameConfig):TalentOutcome {
 if(w.phase!=='preparation')return {ok:false,...PHASE_REFUSAL};
 if(!talentsOf(p).length)return {ok:false,code:'NOTHING_TO_RESPEC',message:'Взятых талантов нет, пересобирать нечего.'};
 const cost=respecCost(w,p,config);
 if(cost>p.resources.coins)return {ok:false,code:'INSUFFICIENT_RESOURCES',message:`Пересборка стоит ${cost} монет.`,data:{required:{coins:cost},available:{coins:p.resources.coins}}};
 const returned=spentTalentPoints(p,config),respecs=respecsOf(p);
 p.resources.coins-=cost;p.talents={taken:[],respecs:respecs+1};
 return {ok:true,code:'TALENTS_RESPECCED',message:`Таланты сброшены, возвращено ◆: ${returned}. ${cost?'Пересборка стоила '+cost+' монет.':'Пересборка бесплатная.'} Следующая: ${config.talents.respecCoinsPerWave*w.wave} монет.`};
}
export function talentCards(w:WorldState,p:PlayerRecord,config:GameConfig):TalentCard[] {
 return config.talents.catalog.map(t=>{
  // Mastery: taken = active (rank reached); never available to take; reason = the missing rank.
  if(isMastery(t)){const on=hasMastery(p,t.id,config);return {id:t.id,taken:on,available:false,reason:on?null:t.requires.map(r=>conditionText(p,r,config)).find(x=>x!==null)??null};}
  if(talentsOf(p).includes(t.id))return {id:t.id,taken:true,available:false,reason:null};
  const r=talentRefusal(w,p,t,config,{ignorePhase:true});
  return {id:t.id,taken:false,available:r===null,reason:r?.message??null};
 });
}
// Squad auras: one hero per aura kind, the first joined hero by id that holds a talent with that aura; equal auras never stack.
export function squadAuras(w:WorldState,config:GameConfig):Map<string,string> {
 const out=new Map<string,string>();
 for(const p of w.players.filter(q=>q.joined).sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0))
  for(const id of talentsOf(p)){const aura=config.talents.catalog.find(t=>t.id===id)?.squadAura;if(aura&&!out.has(aura))out.set(aura,p.id);}
 return out;
}
