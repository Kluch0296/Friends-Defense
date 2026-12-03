// Ticket 9.9: the whole RPG cycle on the compiled production entry. Test infrastructure only.
// dist/ is copied byte-identically into an isolated work directory and dist/main.js runs with the trusted simulator and Discord off.
// Аня and Боря play through simulator commands; the simulator returns the same CommandResult the Discord adapter pages out unchanged
// (src/adapters/discord.ts resultPages), so its !таланты/!летопись pages are the Discord view. The hero window is the served
// /main.js in the Node DOM harness. Admin HTTP operations only: hero activity (Боря stays passive; a hold forces a save), ending a
// Preparation early, and the defeat. Victories are natural: Аня's machine-gun tower kills every TD enemy and the empty Hero Defense
// is won by the engine.
// Saves (8.3a): the engine keeps the accepted world and the new command receipts in memory and writes both in one transaction at a
// save (stage entry, mid-stage, idle pause, shutdown). A graceful stop saves; a crash goes back to the last save with its receipts,
// so a command after it is lost whole and runs once when redelivered, and a command before it is replayed.
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {cpSync,existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {createServer} from 'node:net';
import {createHash,randomBytes} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {send,adminCommand,adminActivity,standForStructureCommand} from './production-harness.mjs';
import {tuneConfig,coord} from './cycle-driver.mjs';
import {snapshotView,discordView,heroWindowView} from '../rpg-cycle-views.mjs';

const sha=b=>createHash('sha256').update(b).digest('hex'),sleep=ms=>new Promise(r=>setTimeout(r,ms));
// Two natural victories reach level 3 (65 + 70 = 135 ≥ 120 at nextLevelXpFactor 40): two ◆ for the talent steps. The real XP numbers
// are covered on the engine (tests/integration/rpg-cycle.test.mjs) and by ticket 9.8.
export const RPG_CYCLE_WAVE_XP_BASE=60;
// Long Preparations end early by the admin once their step is done; a long TD build leaves room for a restart before the tower.
const PREPARATION_GAME_MS=600000,TD_BUILD_GAME_MS=40000;
const sorted=list=>[...list].sort();
// The run and legacy a restart must keep, in one shape for a saved world record and for a public snapshot view.
const fromRecord=p=>({id:p.id,level:p.level,xp:p.xp,maxHp:p.maxHp,skills:{shooting:p.skills.shooting,endurance:p.skills.endurance,medicine:p.skills.medicine,construction:p.skills.construction??0},unlocks:sorted(p.unlocks),achievements:sorted(p.achievements),title:p.title??null,talents:{taken:p.talents?.taken??[],respecs:p.talents?.respecs??0},coins:p.resources.coins});
const fromView=v=>({id:v.id,level:v.level,xp:v.xp,maxHp:v.maxHp,skills:{shooting:v.skills.shooting,endurance:v.skills.endurance,medicine:v.skills.medicine,construction:v.skills.construction??0},unlocks:sorted(v.unlocks),achievements:sorted(v.achievements),title:v.chronicle.titles.find(t=>t.name===v.title)?.id??null,talents:{taken:v.talents.taken,respecs:v.talents.respecs},coins:v.resources.coins});
const chronicleProgress=v=>Object.fromEntries(v.chronicle.entries.filter(e=>e.progress!==null).map(e=>[e.id,e.progress]));

export async function runRpgCycle({repo,workDir,log=()=>{}}){
 repo=resolve(repo);workDir=resolve(workDir);if(existsSync(workDir))throw new Error('WORKDIR_EXISTS '+workDir);
 const APP=join(workDir,'app'),DIST=join(APP,'dist'),DATA=join(workDir,'data'),DB=join(DATA,'world.sqlite'),ENV=join(workDir,'runtime.env'),ACCESS=join(workDir,'synthetic-access.json');
 const report={checks:[],commands:[],launches:[],restarts:[],views:[],identity:null,hardChecksPass:false};
 let child=null,childLog=[],url='',token='',counter=0;
 const check=(ok,name,detail)=>{report.checks.push({name,ok:!!ok,...(detail===undefined?{}:{detail})});if(!ok)throw new Error('CHECK_FAILED '+name+' '+JSON.stringify(detail).slice(0,2000));};
 const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
 const alive=()=>child&&child.exitCode===null&&child.signalCode===null;
 const get=async path=>{const r=await fetch(url+path,{signal:AbortSignal.timeout(5000),cache:'no-store'});if(!r.ok)throw new Error('HTTP '+r.status+' '+path);return r;};
 const snapshot=async()=>(await get('/api/snapshot')).json();
 const waitUntil=async(pred,label,ms=120000)=>{const end=Date.now()+ms;let last=null;while(Date.now()<end){if(!alive())throw new Error('SERVER_EXIT '+label+' '+Buffer.concat(childLog).toString('utf8').slice(-1500));try{last=await snapshot();}catch{await sleep(100);continue;}if(pred(last))return last;await sleep(150);}throw new Error('TIMEOUT '+label+' '+JSON.stringify(last&&{run:last.run,paused:last.paused,pauseReasons:last.pauseReasons,towers:last.towers?.length,enemies:last.enemies?.length}));};
 const savedWorld=()=>{const d=new DatabaseSync(DB,{readOnly:true});try{const row=d.prepare('SELECT revision,json FROM world WHERE id=1').get();return {revision:Number(row.revision),world:JSON.parse(row.json)};}finally{d.close();}};
 const savedReceipt=commandId=>{const d=new DatabaseSync(DB,{readOnly:true});try{return d.prepare('SELECT commandId FROM command_receipts WHERE commandId=?').get(commandId)!==undefined;}finally{d.close();}};
 const launch=()=>{child=spawn(process.execPath,[join(DIST,'main.js'),'--config-env='+ENV,'--discord-access-file='+ACCESS,'--discord-register-timeout-ms=60000','--trusted-simulator'],{cwd:workDir,windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,DISCORD_TOKEN:'',ADMIN_TOKEN:''}});childLog=[];child.stdout.on('data',d=>childLog.push(d));child.stderr.on('data',d=>childLog.push(d));report.launches.push({n:report.launches.length+1});log('launch '+report.launches.length);};
 const ready=async()=>{const end=Date.now()+60000;while(Date.now()<end){if(!alive())throw new Error('SERVER_EXIT_BEFORE_READY '+Buffer.concat(childLog).toString('utf8').slice(-1500));try{const h=await (await get('/api/health')).json();if(h.ready)return h;}catch{}await sleep(150);}throw new Error('HEALTH_TIMEOUT');};
 const stop=async signal=>{if(!child)return;const c=child;if(alive()){c.kill(signal);const t=setTimeout(()=>{try{c.kill('SIGKILL');}catch{}},15000);await once(c,'exit');clearTimeout(t);}Object.assign(report.launches.at(-1),{exitCode:c.exitCode,signal:c.signalCode,stoppedWith:signal});child=null;};
 // One player command through the trusted simulator; a receipt can be given to redeliver the same command.
 const cmd=async(who,text,{expect,receipt='rpg99-'+(++counter),name}={})=>{
  await standForStructureCommand(ENV,{name:who==='anya'?'Аня':'Боря',token},text);
  const result=await send(DATA,{actor:'rpg99-'+who,receipt,command:text,token,...(name?{displayName:name}:{})});
  const rec={who,receipt,command:text,ok:result.ok,code:result.code};report.commands.push(rec);log(JSON.stringify(rec));
  if(expect!==undefined){const allowed=Array.isArray(expect)?expect:[expect];check(allowed.includes(result.code),'command '+text+' by '+who+' returns '+allowed.join('|'),{...rec,message:result.message});}
  return result;};
 const admin=async(operation,label)=>{const s=await snapshot(),r=await adminCommand(url,operation,{token,requestId:'rpg99-admin-'+(++counter),expected:{mapId:s.map.id,phaseId:s.run.phaseId}});report.commands.push({who:'admin',command:label??operation.type,ok:r.ok,code:r.code});check(r.ok,'admin '+(label??operation.type)+' succeeds',r);return r;};
 const activity=async(who,mode)=>{const r=await adminActivity(url,mode,{playerId:ids[who],token,requestId:'rpg99-activity-'+(++counter)});report.commands.push({who:'admin',command:'admin-player-activity '+mode+' '+who,ok:r.ok,code:r.code});check(r.code==='ADMIN_PLAYER_ACTIVITY','activity '+mode+' of '+who,r);};
 const ids={};
 const view=(s,who)=>s.players.find(p=>p.id===ids[who]);
 const heroes=s=>s.players.map(fromView);
 // A restart in the middle of a step, of one of two kinds:
 // - 'planned': the operator's stop. On Windows a child process cannot be stopped gracefully (kill() terminates it and the SIGTERM
 //   handler never runs; the engine's own shutdown save is covered in tests/integration/rpg-cycle.test.mjs), so the driver first holds
 //   the world the way tests/acceptance/cycle-driver.mjs does: both heroes passive, the idle pause saves, the save on disk equals the
 //   live heroes. Then the process stops and every hero must come back as it was live.
 // - 'crash': the process is killed with no save. Every hero must come back exactly as the last save on disk, read after the crash.
 const waitSaved=async label=>{const end=Date.now()+20000;let live,disk;while(Date.now()<end){live=heroes(await snapshot());disk=savedWorld().world.players.map(fromRecord);if(same(live,disk))return;await sleep(150);}check(false,label+': the hold saves the live heroes',{live,disk});};
 const restart=async(label,kind='planned')=>{
  const wasActive=view(await snapshot(),'anya').activity==='active';
  if(kind==='planned'){if(wasActive)await activity('anya','manual-passive');await waitUntil(x=>x.paused&&x.pauseReasons.includes('no-active-players'),label+' hold');await waitSaved(label);}
  const s0=await snapshot(),live=heroes(s0);await stop('SIGKILL');const disk=savedWorld(),saved=disk.world.players.map(fromRecord);launch();await ready();const s1=await snapshot(),back=heroes(s1);
  if(kind==='planned')check(same(back,live),label+': a planned restart keeps every hero’s level, XP, ranks, talents, respecs, achievements, title and coins',{live,back});
  else check(same(back,saved),label+': after a crash every hero is exactly the last save (world and receipts are written together)',{saved,back,live});
  check(s0.sessionEpoch!==s1.sessionEpoch,label+': a new process');
  if(wasActive)await activity('anya','active');
  report.restarts.push({label,kind,phase:s1.run.phase,wave:s1.run.wave,savedRevision:disk.revision,lostSinceSave:!same(live,saved)});
  return snapshot();};
 // The three views of Аня must agree. The window runs the entry, page and art manifest this server serves.
 const agree=async label=>{
  const s=await snapshot(),fromSnapshot=snapshotView(s,ids.anya);
  const pages=r=>r.data?.textPages?.length?r.data.textPages:[r.message];
  const talents=await cmd('anya','!таланты',{expect:'TALENTS'}),chronicle=await cmd('anya','!летопись',{expect:'CHRONICLE'});
  const {achievements,...fromDiscord}=discordView(pages(talents),pages(chronicle));
  const [source,html,manifest]=[await (await get('/main.js')).text(),await (await get('/')).text(),await (await get('/art/asset-manifest.json')).json()];
  const fromWindow=await heroWindowView({source,html,manifest,snapshot:s,playerId:ids.anya});
  check(same(fromDiscord,fromSnapshot)&&achievements===view(s,'anya').achievements.length,label+': the Discord replies show what the snapshot holds',{snapshot:fromSnapshot,discord:fromDiscord,achievements});
  check(same(fromWindow,fromSnapshot),label+': the hero window shows what the snapshot holds',{snapshot:fromSnapshot,window:fromWindow});
  report.views.push({label,phase:s.run.phase,wave:s.run.wave,runId:s.run.id,view:fromSnapshot,achievements,discordPages:{talents:pages(talents),chronicle:pages(chronicle)},snapshot:s});
  return fromSnapshot;};
 // One natural victory from a Preparation: end it early, Аня builds a machine-gun tower in TD_BUILD, the tower kills every TD enemy and
 // the empty Hero Defense is won. `midBuild` runs after the lock and before the tower (a restart).
 const victory=async(label,midBuild)=>{
  const s0=await snapshot(),wave=s0.run.wave,runId=s0.run.id;
  await admin({type:'admin-phase',action:'finish'},'admin-phase finish (end Preparation of '+label+')');
  const build=await waitUntil(x=>x.run.phase==='td-build'&&x.difficulty.lockedWaveId===x.run.waveId,label+' TD_BUILD');
  if(midBuild)await midBuild();
  await cmd('anya','!башня пулемёт '+coord(build.map.buildable[0]),{expect:'TOWER_BUILDING'});
  await waitUntil(x=>x.towers.length===1&&x.towers.every(t=>t.constructionRemainingGameMs===null),label+' tower built',60000);
  const done=await waitUntil(x=>x.run.phase==='preparation'&&x.run.wave===wave+1,label+' victory',120000);
  const row=done.recentWaves.find(r=>r.wave===wave&&r.outcome==='victory');
  check(done.run.id===runId&&row&&row.stats.adminResolved===0&&row.stats.tdLeaked===0,label+': a natural victory (no admin-resolved enemy, no leak) keeps the run',{runId:[runId,done.run.id],stats:row?.stats});
  return done;};
 try{
  mkdirSync(workDir,{recursive:true});mkdirSync(APP);mkdirSync(DATA);cpSync(join(repo,'dist'),DIST,{recursive:true});
  const cfgPath=join(DIST,'config','game.json'),sourceText=readFileSync(cfgPath,'utf8'),{config,overrides}=tuneConfig(JSON.parse(sourceText),'victory',{fastForts:true,preparationGameMs:PREPARATION_GAME_MS});
  // Аня builds one machine-gun tower a wave from her own wallet; ore costs nothing so the starter 4 ore never runs out (coins still pay).
  config.phases.tdBuildGameMs=TD_BUILD_GAME_MS;config.progression.waveXpBase=RPG_CYCLE_WAVE_XP_BASE;config.catalogs.towers.find(t=>t.kind==='machinegun').cost.ore=0;
  Object.assign(overrides,{'phases.tdBuildGameMs':TD_BUILD_GAME_MS,'progression.waveXpBase':RPG_CYCLE_WAVE_XP_BASE,'towers.machinegun.cost.ore':0});
  writeFileSync(cfgPath,JSON.stringify(config,null,2)+'\n');
  const srv=createServer();await new Promise(ok=>srv.listen(0,'127.0.0.1',ok));const port=srv.address().port;await new Promise(ok=>srv.close(ok));url='http://127.0.0.1:'+port;
  token=randomBytes(24).toString('hex');writeFileSync(ENV,'ADMIN_TOKEN='+token+'\nDISCORD_TOKEN=\nHOST=127.0.0.1\nPORT='+port+'\nDATA_DIR='+JSON.stringify(DATA)+'\nPUBLIC_ORIGIN='+url+'\nCOOKIE_SECURE=false\n');writeFileSync(ACCESS,'{"allowedUserIds":[]}\n');
  report.identity={compiledMainSha256:sha(readFileSync(join(repo,'dist','main.js'))),copiedMainSha256:sha(readFileSync(join(DIST,'main.js'))),servedWebSha256:sha(readFileSync(join(DIST,'public','main.js'))),sourceConfigSha256:sha(sourceText),overrides};
  check(report.identity.compiledMainSha256===report.identity.copiedMainSha256,'compiled dist copied byte-identically');
  const C=config.progression,waveXp=n=>C.waveXpBase+C.waveXpFactor*n,respec=config.talents.respecCoinsPerWave,toLevel=L=>C.nextLevelXpFactor*L*(L-1)/2;
  launch();await ready();

  // Step 0: Аня and Боря join; Боря is manually passive for the whole cycle.
  await cmd('anya','!старт',{expect:'JOINED',name:'Аня'});await cmd('borya','!старт',{expect:'JOINED',name:'Боря'});
  {const s=await snapshot();ids.anya=s.players.find(p=>p.name==='Аня').id;ids.borya=s.players.find(p=>p.name==='Боря').id;}
  await activity('borya','manual-passive');
  check(view(await snapshot(),'borya').activity!=='active','Боря is passive');
  await agree('joined');

  // Step 1: two natural victories; R1 restarts wave 2 in TD_BUILD after the lock, before the tower.
  await victory('wave 1');
  await victory('wave 2',()=>restart('R1 wave 2 TD build after the lock','crash'));
  let s=await snapshot(),a=view(s,'anya'),b=view(s,'borya');
  const anyaXp=waveXp(1)+waveXp(2),boryaXp=Math.floor(waveXp(1)/4)+Math.floor(waveXp(2)/4);
  // Step 2: levels; achievements of the active and the passive hero.
  check(a.level===3&&a.xp===anyaXp-toLevel(3),'Аня (active) has the whole wave XP: level 3',{level:a.level,xp:a.xp,total:anyaXp});
  check(b.level===1&&b.xp===boryaXp,'Боря (passive) has a quarter of the wave XP',{level:b.level,xp:b.xp,total:boryaXp});
  check(a.achievements.includes('first-wave')&&chronicleProgress(a).veteran===2,'the active hero earns first-wave and counts veteran victories',{achievements:a.achievements,progress:chronicleProgress(a)});
  check(b.achievements.length===0&&chronicleProgress(b).veteran===0,'the passive hero earns no squad achievement and no veteran victory',{achievements:b.achievements,progress:chronicleProgress(b)});
  let v=await agree('wave 3 Preparation, level 3');check(v.free===2&&v.earned===2&&v.respecCost===0,'two free points, free respec',v);

  // Step 3: talents. R2 is a planned restart between the take and the free respec.
  await cmd('anya','!взять Разведчик',{expect:'TALENT_LEARNED'});
  await restart('R2 between the take and the free respec');
  await cmd('anya','!пересобрать',{expect:'TALENTS_RESPECCED'});
  await cmd('anya','!взять Плечом к плечу',{expect:'TALENT_LEARNED'});
  v=await agree('second talent after the free respec');check(v.respecCost===respec*3,'the next respec costs respecCoinsPerWave × wave 3',v);
  // The paid respec, then a hold: with both heroes passive the world pauses and saves. A take after the save, then a crash (R3).
  const coins=view(await snapshot(),'anya').resources.coins,paid=await cmd('anya','!пересобрать',{expect:'TALENTS_RESPECCED',receipt:'rpg99-paid-respec'});
  check(view(await snapshot(),'anya').resources.coins===coins-respec*3,'the paid respec charges its price');
  await activity('anya','manual-passive');
  await waitUntil(x=>x.paused&&x.pauseReasons.includes('no-active-players'),'hold pause');
  const saved=await (async()=>{const end=Date.now()+20000;while(Date.now()<end){if(savedReceipt('sim:rpg99-paid-respec'))return true;await sleep(150);}return false;})();
  check(saved&&savedWorld().world.players.find(p=>p.id===ids.anya).resources.coins===coins-respec*3,'the idle pause saves the paid respec and its receipt together');
  await activity('anya','active');
  const lost=await cmd('anya','!взять Плечом к плечу',{expect:'TALENT_LEARNED',receipt:'rpg99-take-after-save'});
  await restart('R3 crash after a take that follows the save','crash');
  s=await snapshot();a=view(s,'anya');
  check(same(a.talents.taken,[])&&a.talents.respecs===2&&!savedReceipt('sim:rpg99-take-after-save'),'the crash drops the unsaved take whole: no talent and no receipt',{talents:a.talents});
  await activity('anya','active');
  const replay=await cmd('anya','!пересобрать',{receipt:'rpg99-paid-respec'});
  s=await snapshot();a=view(s,'anya');
  check(replay.code===paid.code&&replay.message===paid.message&&a.resources.coins===coins-respec*3&&a.talents.respecs===2,'the saved paid respec replays its reply and charges nothing again',{code:replay.code,coins:a.resources.coins,respecs:a.talents.respecs});
  const redelivered=await cmd('anya','!взять Плечом к плечу',{expect:'TALENT_LEARNED',receipt:'rpg99-take-after-save'});
  s=await snapshot();a=view(s,'anya');
  check(redelivered.code===lost.code&&same(a.talents.taken,['shoulder-to-shoulder'])&&a.talents.points===1,'the lost take runs once when redelivered',{talents:a.talents});
  await cmd('anya','!титул Новобранец',{expect:'TITLE_SET'});
  v=await agree('talent taken after the crash, title set');

  // Step 4: the defeat (admin-run lose) in TD_BUILD after a restart (R4), then a restart right after it (R5).
  const legacy=p=>({skills:p.skills,unlocks:sorted(p.unlocks),achievements:sorted(p.achievements),title:p.title,progress:chronicleProgress(p)});
  s=await snapshot();const kept={anya:legacy(view(s,'anya')),borya:legacy(view(s,'borya'))},oldRun=s.run.id;
  await admin({type:'admin-phase',action:'finish'},'admin-phase finish (end Preparation of wave 3)');
  await waitUntil(x=>x.run.phase==='td-build','wave 3 TD_BUILD');
  await restart('R4 wave 3 TD build before the defeat','crash');
  await admin({type:'admin-run',action:'lose'},'admin-run lose');
  s=await restart('R5 right after the defeat');
  for(const who of ['anya','borya']){const p=view(s,who);
   check(s.run.id!==oldRun&&p.level===1&&p.xp===0&&p.talents.taken.length===0&&p.talents.respecs===0&&p.talents.earned===0&&p.resources.coins===config.starter.coins&&p.maxHp===config.starter.hp+C.hpPerEndurance*p.skills.endurance,who+': the defeat resets level, XP, level HP, talents, respecs and coins',{level:p.level,xp:p.xp,talents:{taken:p.talents.taken,respecs:p.talents.respecs},coins:p.resources.coins,maxHp:p.maxHp});
   check(same(legacy(p),kept[who]),who+': ranks, unlocks, achievements, counters and title survive the defeat',{before:kept[who],after:legacy(p)});}
  v=await agree('new run, wave 1 Preparation');check(v.free===0&&v.earned===0&&v.taken.length===0&&v.title==='Новобранец','a new run starts with no points and the legacy title',v);

  // Step 5: the new run's first natural victory keeps the legacy; R6 restarts after it.
  await victory('new run wave 1');
  s=await restart('R6 after the first victory of the new run','crash');a=view(s,'anya');
  check(a.level===2&&chronicleProgress(a).veteran===3&&a.achievements.filter(x=>x==='first-wave').length===1,'the new run levels from 1, the veteran count goes on and first-wave is not granted twice',{level:a.level,progress:chronicleProgress(a),achievements:a.achievements});
  v=await agree('new run after its first victory');
  check(v.free===1&&v.earned===1,'one point from the new run’s level 2',v);
  report.hardChecksPass=true;
  return report;
 }catch(error){error.report=report;throw error;}
 finally{await stop('SIGTERM').catch(()=>{});}
}
