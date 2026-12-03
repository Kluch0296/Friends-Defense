// Run-XP model (ticket 9.8, story-balance-plan D4).
// Deterministic: one hero per scenario, waves 1..30, the squad wins every wave. Uses the real grantXp, awardSkillWork,
// WORK_SCALE, rankWork and PASSIVE_XP_DIVISOR from src/domain/progression.ts and loadGameConfig from src/domain/config.ts.
//
// Training mirror (src/domain/camp.ts + src/domain/speedup.ts + src/domain/tasks.ts):
// - camp.ts planStationTask: a train order starts a task with duration config.tasks.trainingGameMs; the action catalog
//   train-* entries have durationGameMs 60000 too. The camp loop (camp.ts ~line 76-110) and tasks.ts line 63
//   (campHandled train/mine tasks skip the due handler) do not stop a train task at dueGameMs: work accrues every fixed
//   step until the order is cancelled or the skill reaches rankCap. nextCampPeriod re-arms the due time only on a rank-up.
//   So the duration does NOT cap the work; the hero trains for the whole trainShare*preparationGameMs.
// - camp.ts ~line 101-105: each step adds consumeWork(p,w,config,fixedStepMs) to awardSkillWork(p,skill,work,config).
// - speedup.ts consumeWork: an active hero works at WORK_SCALE per game ms inside the daily speedup budget
//   (config.activity.speedupDailyGameMs); a passive hero (not isActive) works at x1. This model assumes an active hero is
//   eligible and never exhausts the daily budget (30 waves x 3 min is far below 7 h); passive is x1.
// - Training skill rotates shooting -> endurance -> medicine, one skill per wave. awardSkillWork grants trainingXp per new rank.
// Not modeled: HD practice ranks (fresh heroes are underestimated), speedup budget exhaustion, talents, damage, deaths.
import {moduleAt} from '../../tests/helpers.mjs';
import {readFileSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';

const progression=await moduleAt('src/domain/progression.ts');
const {loadGameConfig}=await moduleAt('src/domain/config.ts');
const {grantXp,awardSkillWork,WORK_SCALE,rankWork,PASSIVE_XP_DIVISOR}=progression;

const WAVES=30,REPORT_WAVES=[5,10,15,20,25,30],TRAIN_SKILLS=['shooting','endurance','medicine'];

// ---- CLI ----
const opts={sets:[],actions:null,trainShare:0.5,json:null};
for(const arg of process.argv.slice(2)){
 if(arg.startsWith('--set=')){opts.sets.push(arg.slice(6));continue;}
 if(arg.startsWith('--actions=')){
  opts.actions=arg.slice(10).split(',').filter(Boolean).map(part=>{
   const [k,points]=part.split(':'),K=Number(k),P=Number(points);
   if(!Number.isInteger(K)||K<1||!Number.isFinite(P)||P<0)throw new Error('BAD_ACTIONS '+part);
   return {k:K,points:P};
  });
  continue;
 }
 if(arg.startsWith('--train-share=')){opts.trainShare=Number(arg.slice(14));continue;}
 if(arg.startsWith('--json=')){opts.json=arg.slice(7);continue;}
 throw new Error('UNKNOWN_ARG '+arg);
}
if(!(opts.trainShare>=0&&opts.trainShare<=1))throw new Error('BAD_TRAIN_SHARE');

// ---- config: read, apply --set overrides, load ----
const parseValue=text=>{
 if(text.startsWith('{')||text.startsWith('['))return JSON.parse(text);
 if(text==='true')return true;
 if(text==='false')return false;
 if(text==='null')return null;
 if(text.trim()!==''&&Number.isFinite(Number(text)))return Number(text);
 return text;
};
const raw=JSON.parse(readFileSync(resolve('config/game.json'),'utf8'));
for(const set of opts.sets){
 const eq=set.indexOf('=');
 if(eq<0)throw new Error('BAD_SET '+set);
 const keys=set.slice(0,eq).split('.');
 let node=raw;
 for(const key of keys.slice(0,-1)){
  if(!node||typeof node!=='object'||!(key in node))throw new Error('BAD_SET_PATH '+set);
  node=node[key];
 }
 if(!node||typeof node!=='object')throw new Error('BAD_SET_PATH '+set);
 node[keys[keys.length-1]]=parseValue(set.slice(eq+1));
}
// loadGameConfig's strict schema has no actionXp key yet, so the block is taken out before loading and attached after.
const actionXpRaw=raw.progression?.actionXp;
if(actionXpRaw!==undefined)delete raw.progression.actionXp;
const config=loadGameConfig(raw);
if(actionXpRaw!==undefined){
 const a=actionXpRaw;
 for(const key of ['kill','revive','build','repair','capPerWave'])if(!Number.isInteger(a[key])||a[key]<0)throw new Error('BAD_ACTION_XP '+key);
 config.progression.actionXp={kill:a.kill,revive:a.revive,build:a.build,repair:a.repair,capPerWave:a.capPerWave};
}
const actionXp=config.progression.actionXp;
const capPerWave=actionXp?.capPerWave??0;
const pr=config.progression;

// ---- hero ----
function newHero(profile){
 const ranks=profile==='fresh'?0:10;
 const skills={shooting:ranks,endurance:ranks,medicine:ranks,construction:ranks};
 const hp=config.starter.hp+skills.endurance*pr.hpPerEndurance;
 return {id:'model',joined:true,level:1,xp:0,hp,maxHp:hp,lifeState:'alive',skills,skillWork:{},unlocks:['pistol']};
}

// Work credited for one Preparation of training (see header). Passive x1, active WORK_SCALE.
const trainMs=Math.round(opts.trainShare*config.phases.preparationGameMs);
const trainWork=passive=>passive?trainMs:WORK_SCALE*trainMs;

function simulate(scenario){
 const passive=scenario.profile==='passive';
 const p=newHero(scenario.profile);
 const rows=[];
 for(let n=1;n<=WAVES;n++){
  // 1. Training in Preparation: one skill per wave, rotating shooting -> endurance -> medicine.
  awardSkillWork(p,TRAIN_SKILLS[(n-1)%TRAIN_SKILLS.length],trainWork(passive),config);
  // 2. Victory: wave XP for everyone; action XP only for an active hero, capped per wave.
  const waveXp=pr.waveXpBase+pr.waveXpFactor*n;
  let actionGranted=0;
  if(passive){
   grantXp(p,Math.floor(waveXp/PASSIVE_XP_DIVISOR),config);
  }else{
   grantXp(p,waveXp,config);
   actionGranted=Math.min(capPerWave,scenario.points);
   grantXp(p,actionGranted,config);
  }
  rows.push({wave:n,level:p.level,xp:p.xp,points:p.level-1,maxHp:p.maxHp,ranks:{...p.skills},actionXp:actionGranted});
 }
 return rows;
}

// ---- scenarios ----
const scenarios=[];
for(const profile of ['fresh','veteran']){
 scenarios.push({name:`${profile}/cap`,profile,points:capPerWave});
 scenarios.push({name:`${profile}/half`,profile,points:Math.floor(capPerWave/2)});
 scenarios.push({name:`${profile}/none`,profile,points:0});
 for(const m of opts.actions??[])scenarios.push({name:`${profile}/measured K=${m.k}`,profile,points:m.points});
}
scenarios.push({name:'passive',profile:'passive',points:0});

const results=scenarios.map(s=>({...s,waves:simulate(s)}));
const at=(result,wave)=>result.waves[wave-1];
const cell=row=>`L${row.level} ◆${row.level-1} ${Math.round(row.maxHp)}HP`;

// ---- markdown ----
const out=[];
const actionText=actionXp?JSON.stringify(actionXp):'none (absent: action XP 0)';
out.push(`**Header:** nextLevelXpFactor=${pr.nextLevelXpFactor}, waveXpBase=${pr.waveXpBase}, waveXpFactor=${pr.waveXpFactor}, hpPerLevel=${pr.hpPerLevel}, hpPerEndurance=${pr.hpPerEndurance}, trainingXp=${config.tasks.trainingXp}, actionXp=${actionText}, trainShare=${opts.trainShare}`);
out.push('');
out.push('| scenario | '+REPORT_WAVES.map(w=>`wave ${w}`).join(' | ')+' |');
out.push('|---|'+REPORT_WAVES.map(()=>'---').join('|')+'|');
for(const r of results)out.push(`| ${r.name} | `+REPORT_WAVES.map(w=>cell(at(r,w))).join(' | ')+' |');
out.push('');
// The goal is for the steady state: a veteran whose ranks no longer pay much XP. A fresh hero's first run is
// shown for information only: its early ranks pay trainingXp, a catch-up that fades as the ranks grow.
out.push('**Goal check** (veteran; ◆ after wave 10: 3–5; after wave 20: 8–9; fresh is information only):');
for(const name of ['veteran/cap','veteran/half','fresh/cap']){
 const r=results.find(x=>x.name===name);
 const d10=at(r,10).level-1,d20=at(r,20).level-1;
 const ok=d10>=3&&d10<=5&&d20>=8&&d20<=9;
 out.push(`- ${name}: ◆10=${d10} ${d10>=3&&d10<=5?'in range':'out of range'}, ◆20=${d20} ${d20>=8&&d20<=9?'in range':'out of range'} → ${name.startsWith('fresh')?'info (first-run catch-up)':ok?'PASS':'FAIL'}`);
}
out.push('');
out.push('**Notes:**');
out.push(`- level 10 HP = starter + 9×hpPerLevel = ${config.starter.hp} + 9×${pr.hpPerLevel} = ${config.starter.hp+9*pr.hpPerLevel}`);
out.push(`- old reference: level 5 with hpPerLevel 25 = starter + 100 = ${config.starter.hp+4*25}`);
out.push(`- rank 0→1 of shooting costs ${rankWork('shooting',0,config)} work units (${WORK_SCALE}× game ms when active).`);
out.push('- HD practice ranks are not modeled: fresh heroes are underestimated.');
out.push('- Training: work per wave = WORK_SCALE × trainShare × preparationGameMs for active heroes, x1 for passive; the train task duration does not cap it (camp.ts, tasks.ts:63).');
console.log(out.join('\n'));

if(opts.json){
 const payload={
  config:{nextLevelXpFactor:pr.nextLevelXpFactor,waveXpBase:pr.waveXpBase,waveXpFactor:pr.waveXpFactor,hpPerLevel:pr.hpPerLevel,hpPerEndurance:pr.hpPerEndurance,trainingXp:config.tasks.trainingXp,actionXp:actionXp??null,trainShare:opts.trainShare},
  rows:results.map(r=>({scenario:r.name,profile:r.profile,actionPointsPerWave:r.points,waves:r.waves})),
 };
 writeFileSync(resolve(opts.json),JSON.stringify(payload,null,1)+'\n');
}
