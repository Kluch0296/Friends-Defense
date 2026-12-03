import test from 'node:test';import assert from 'node:assert/strict';import {join} from 'node:path';import {homedir} from 'node:os';import {spawn} from 'node:child_process';import {once} from 'node:events';import {mkdirSync,writeFileSync,readFileSync} from 'node:fs';import {DatabaseSync} from 'node:sqlite';import {fixture,environment,waitFor,secret,root,moduleAt} from '../helpers.mjs';import {port,launch,halt,ready,crash,adminActivity} from './production-harness.mjs';
const {formatCoordinate}=await moduleAt('src/shared/coordinates.ts');
const snap=async url=>(await fetch(url+'/api/snapshot',{signal:AbortSignal.timeout(5000)})).json();const sleep=ms=>new Promise(r=>setTimeout(r,ms));const textOf=r=>[r.message,...(r.data?.textPages??[])].join('\n');
const cli=async(file,{actor,receipt,command,name})=>{const child=spawn(process.execPath,['scripts/simulate.mjs','--config-env='+file,'--actor='+actor,'--receipt='+receipt,'--command='+command,...(name?['--name='+name]:[])],{cwd:root,windowsHide:true});const out=[],err=[];child.stdout.on('data',d=>out.push(d));child.stderr.on('data',d=>err.push(d));await once(child,'close');const stdout=Buffer.concat(out).toString('utf8'),stderr=Buffer.concat(err).toString('utf8');const first=stdout.split(/\r?\n/)[0];if(!first)throw new Error('CLI printed no reply; stderr: '+stderr);return JSON.parse(first);};
const statusRow=(text,key,value)=>text.split("\n").some(l=>{const cells=l.split("|");return cells.length===2&&cells[0].trim()===key&&(cells[1].trim()===value||cells[1].trim().startsWith(value+' · '));});
test('preparation session: documented production session through dist/main.js and the operator CLI — limited choices, yields, owned gear, restarts, duplicate and error conservation',{timeout:600000},async()=>{
 const dir=fixture(),p=await port(),file=environment(dir,p),url='http://127.0.0.1:'+p;let instance=launch(file);
 const out=process.env.PREPARATION_SESSION_OUT??join(dir,'session');mkdirSync(out,{recursive:true});
 const md=[],jsonl=[],replies=new Map(),started=new Date().toISOString(),names=['Ира','Олег','Саша'],who={ira:'Ира',oleg:'Олег',sasha:'Саша'},pid={};let n=0;
 const note=(text,state)=>{md.push('','## '+text,'');if(state)md.push('Состояние: '+JSON.stringify(state),'');jsonl.push({event:text,at:new Date().toISOString(),...(state?{state}:{})});};
 const heroes=s=>Object.fromEntries(names.map(name=>[name,s.players.find(h=>h.name===name)]));
 const state=h=>({level:h.level,xp:h.xp,skills:h.skills,unlocks:h.unlocks,resources:h.resources,maxHp:h.maxHp,task:h.task?{id:h.task.id,kind:h.task.kind,startedGameMs:h.task.startedGameMs,dueGameMs:h.task.dueGameMs}:null,inventory:h.inventory.map(i=>({id:i.id,catalogId:i.catalogId,equipped:i.equipped})),incoming:h.combat.incomingDamageMultiplier});
 const st=(s,name)=>state(heroes(s)[name]);
 const pos=(s,name)=>heroes(s)[name].position;
 const everyone=async()=>{const s=await snap(url);return Object.fromEntries(names.map(name=>[name,state(heroes(s)[name])]));};
 const writeTranscript=()=>{writeFileSync(join(out,'session-transcript.md'),['# Сессия подготовки — ticket 2.3','','Начало: '+started+' · node '+process.version+' · dist/main.js --trusted-simulator, x1','',...md,''].join('\n'));writeFileSync(join(out,'session-transcript.jsonl'),jsonl.map(line=>JSON.stringify(line)).join('\n')+'\n');};
 const step=async(actor,receipt,command,name,replay=false)=>{const r=await cli(file,{actor,receipt,command,name});const s=await snap(url);const hero=heroes(s)[who[actor]];if(!replies.has(receipt))replies.set(receipt,{actor,command,name,reply:r});const shown=r.data?.textPages?.length&&r.data.textPages[0]===r.message?r.data.textPages.join('\n'):textOf(r);
  md.push('### '+(++n)+'. '+who[actor]+' — '+command+(replay?' (повтор квитанции '+receipt+')':''),'','```','npm run simulate -- --config-env=<env-файл> --actor='+actor+' --receipt='+receipt+' --command="'+command+'"'+(name?' --name='+name:''),'```','Ответ: '+(r.ok?'ok':'отказ')+' · '+r.code,...shown.split('\n').map(line=>'> '+line),'Состояние: '+JSON.stringify(state(hero)),'');
  jsonl.push({step:n,actor,receipt,command,ok:r.ok,code:r.code,reply:shown,state:state(hero),...(replay?{replay:true}:{})});return {r,s};};
 try{
  await ready(instance,url);
  note('Запуск: node dist/main.js --config-env=<env-файл> --discord-access-file=<файл доступа> --discord-register-timeout-ms=60000 --trusted-simulator (порт и каталог данных — временные)');
  // A. Join and baseline
  for(const [actor,receipt,name] of [['ira','s_join_ira','Ира'],['oleg','s_join_oleg','Олег'],['sasha','s_join_sasha','Саша']]){const joined=await step(actor,receipt,'!старт',name);assert.equal(joined.r.ok,true);}
  let s=await snap(url);
  for(const name of names){pid[name]=heroes(s)[name].id;assert.deepEqual(st(s,name).resources,{coins:160,ore:4,medkits:1});assert.equal(st(s,name).xp,0);assert.equal(st(s,name).level,1);assert.deepEqual(st(s,name).skills,{shooting:0,endurance:0,medicine:0,construction:0});assert.equal(st(s,name).task,null);assert.deepEqual(st(s,name).inventory.map(i=>[i.catalogId,i.equipped]).sort(),[['pistol',true],['stick',false]]);}
  const sasha0=st(s,'Саша');const sashaPos0=pos(s,'Саша');
  note('Начало: три героя вошли, стартовые значения',await everyone());
  // B. Limited choices and refusals
  const {cell:shopCell}=s.map.stations.find(station=>station.kind==='shop');
  // The walk takes 12 s of game time at x1; the server under the 50 ms snapshot polling runs near 0.8x, so 15 s is too tight.
  const enterShop=async actor=>{
   assert.equal((await step(actor,'s_shop_'+actor,'!'+formatCoordinate(shopCell))).r.code,'MOVING');
   await waitFor(async()=>{
    const hero=heroes(await snap(url))[who[actor]];
    return hero.position?.x===shopCell.x+.5&&hero.position.y===shopCell.y+.5&&!hero.task;
   },30000);
  };
  await enterShop('ira');
  const shotgun=await step('ira','s_ira_shotgun','!купить дробовик');
  assert.equal(shotgun.r.ok,false);assert.equal(shotgun.r.code,'LOCKED_ITEM');assert.deepEqual(st(shotgun.s,'Ира').resources,{coins:160,ore:4,medkits:1});
  const train=await step('ira','s_ira_train','!тир');
  assert.equal(train.r.ok,true);assert.equal(train.r.code,'TASK_ROUTED');const iraTrain=train.r.data.entityId;
  assert.equal(st(train.s,'Ира').resources.coins,160);assert.equal(st(train.s,'Ира').task.kind,'train');assert.equal(st(train.s,'Ира').task.id,iraTrain);
  const trainDup=await step('ira','s_ira_train','!тир',undefined,true);
  assert.deepEqual(trainDup.r,train.r);assert.equal(st(trainDup.s,'Ира').resources.coins,160);assert.equal(st(trainDup.s,'Ира').task.id,iraTrain);
  const trainConflict=await step('ira','s_ira_train','!руда',undefined,true);
  assert.equal(trainConflict.r.ok,false);assert.equal(trainConflict.r.code,'IDEMPOTENCY_CONFLICT');assert.equal(st(trainConflict.s,'Ира').task.id,iraTrain);assert.equal(st(trainConflict.s,'Ира').resources.coins,160);
  const waterIndex=s.map.terrain.indexOf('water');
  assert.ok(waterIndex>=0);
  const waterCell={x:waterIndex%s.map.width,y:Math.floor(waterIndex/s.map.width)};
  const water=await step('ira','s_ira_water','!'+formatCoordinate(waterCell));
  assert.equal(water.r.ok,false);assert.equal(water.r.code,'BLOCKED_CELL');assert.equal(st(water.s,'Ира').task.id,iraTrain);assert.equal(st(water.s,'Ира').resources.coins,160);
  await enterShop('oleg');
  const armor1Step=await step('oleg','s_oleg_armor1','!купить броня');
  assert.equal(armor1Step.r.ok,true);assert.equal(armor1Step.r.code,'PURCHASED');const armor1=armor1Step.r.data.itemId;assert.ok(armor1);
  assert.equal(st(armor1Step.s,'Олег').resources.coins,85);assert.equal(st(armor1Step.s,'Олег').resources.ore,2);assert.equal(st(armor1Step.s,'Олег').task,null);
  const armor2Step=await step('oleg','s_oleg_armor2','!купить броня');
  assert.equal(armor2Step.r.ok,true);assert.equal(armor2Step.r.code,'PURCHASED');const armor2=armor2Step.r.data.itemId;assert.ok(armor2);
  assert.equal(st(armor2Step.s,'Олег').resources.coins,10);assert.equal(st(armor2Step.s,'Олег').resources.ore,0);
  const ration=await step('oleg','s_oleg_ration','!купить броня');
  assert.equal(ration.r.ok,false);assert.equal(ration.r.code,'INSUFFICIENT_RESOURCES');assert.equal(st(ration.s,'Олег').resources.coins,10);assert.equal(st(ration.s,'Олег').resources.ore,0);assert.deepEqual(st(ration.s,'Олег').inventory,st(armor2Step.s,'Олег').inventory);
  const ambiguous=await step('oleg','s_oleg_equip_amb','!экипировать броня');
  /* run28: the purchase equips each armor at once, so only armor1 is unequipped: the name resolves to it (no AMBIGUOUS_TARGET) */assert.equal(ambiguous.r.ok,true);assert.equal(ambiguous.r.code,'EQUIPPED');assert.equal(st(ambiguous.s,'Олег').inventory.find(i=>i.id===armor1).equipped,true);assert.equal(st(ambiguous.s,'Олег').inventory.find(i=>i.id===armor2).equipped,false);assert.equal(st(ambiguous.s,'Олег').incoming,0.85);
  const equip=await step('oleg','s_oleg_equip','!экипировать '+armor1);
  assert.equal(equip.r.ok,true);assert.equal(equip.r.code,'ALREADY_EQUIPPED');
  assert.equal(st(equip.s,'Олег').inventory.find(i=>i.id===armor1).equipped,true);assert.equal(st(equip.s,'Олег').inventory.find(i=>i.id===armor2).equipped,false);assert.equal(st(equip.s,'Олег').incoming,0.85);
  const beforeForeign=await everyone();
  const foreign=await step('ira','s_ira_foreign','!экипировать '+armor2);
  assert.equal(foreign.r.ok,false);assert.equal(foreign.r.code,'FOREIGN_ITEM');assert.deepEqual(st(foreign.s,'Олег'),beforeForeign['Олег']);assert.deepEqual(st(foreign.s,'Ира'),beforeForeign['Ира']);
  const status=await step('ira','s_ira_status','!статус');assert.equal(status.r.ok,true);
  const mine=await step('oleg','s_oleg_mine','!руда');
  assert.equal(mine.r.ok,true);assert.equal(mine.r.code,'TASK_ROUTED');const olegMine=mine.r.data.entityId;assert.equal(st(mine.s,'Олег').resources.coins,10);
  // C. Completed yields
  for(const [name,id] of [['Ира',iraTrain],['Олег',olegMine]]){await waitFor(async()=>{const t=heroes(await snap(url))[name].task;return !!t&&t.dueGameMs!==null;},90000);s=await snap(url);assert.equal(st(s,name).task.dueGameMs-st(s,name).task.startedGameMs,name==='Ира'?40000:15000);assert.equal(st(s,name).task.id,id);}
  note('Прибытие на станции: 40 000 мс до первого ранга и 15 000 мс на добычу',await everyone());
  // run24: training and mining repeat. Each hero's first period pays once, then its next period starts under a new task id;
  // !отмена stops that repeat as soon as it is seen (keeping partial progress), so the session goes on from one finished period each.
  const stopRepeats=async(tag,running,timeout)=>{const stopped=new Set();await waitFor(async()=>{const q=heroes(await snap(url));for(const [actor,id] of Object.entries(running))if(!stopped.has(actor)&&q[who[actor]].task&&q[who[actor]].task.id!==id){const r=(await step(actor,'s_'+actor+'_stop_repeat_'+tag,'!отмена')).r;if(r.ok)stopped.add(actor);}return stopped.size===Object.keys(running).length;},timeout);};
  await stopRepeats('c',{ira:iraTrain,oleg:olegMine},120000);
  await waitFor(async()=>{const q=heroes(await snap(url));return q['Ира'].task===null&&q['Ира'].xp===20&&q['Олег'].task===null&&q['Олег'].resources.ore===3;},10000);
  note('Задачи завершены: выход тренировки и добычи',await everyone());
  s=await snap(url);
  assert.equal(st(s,'Ира').xp,20);assert.equal(st(s,'Ира').level,1);assert.deepEqual(st(s,'Ира').skills,{shooting:1,endurance:0,medicine:0,construction:0});assert.equal(st(s,'Ира').resources.coins,160);assert.equal(st(s,'Ира').resources.ore,4);
  assert.equal(st(s,'Олег').resources.coins,25);assert.equal(st(s,'Олег').resources.ore,3);assert.equal(st(s,'Олег').xp,0);
  // D. No AFK window
  note('Окно без команд: ждём больше одной задачи (≥16 000 мс игры)');
  const before=await everyone();const sBefore=await snap(url);const gameMsBefore=sBefore.gameMs;const posBefore=Object.fromEntries(names.map(name=>[name,pos(sBefore,name)]));
  await waitFor(async()=>(await snap(url)).gameMs-gameMsBefore>=16000,60000);
  const sAfter=await snap(url);const gameMsAfter=sAfter.gameMs;assert.ok(gameMsAfter-gameMsBefore>=16000);
  assert.deepEqual(await everyone(),before);assert.deepEqual((await everyone())['Саша'],sasha0);
  assert.deepEqual(Object.fromEntries(names.map(name=>[name,pos(sAfter,name)])),posBefore);assert.deepEqual(pos(sAfter,'Саша'),sashaPos0);
  note('После окна без команд: ничего не началось и не куплено (игровое время +'+(gameMsAfter-gameMsBefore)+' мс)',await everyone());
  // E. Restart mid-task (SIGKILL)
  const iraMineStep=await step('ira','s_ira_mine','!руда');
  assert.equal(iraMineStep.r.ok,true);assert.equal(iraMineStep.r.code,'TASK_ROUTED');const iraMine=iraMineStep.r.data.entityId;
  const olegTrainStep=await step('oleg','s_oleg_train','!тир');
  assert.equal(olegTrainStep.r.ok,true);assert.equal(olegTrainStep.r.code,'TASK_ROUTED');const olegTrain=olegTrainStep.r.data.entityId;assert.equal(st(olegTrainStep.s,'Олег').resources.coins,25);
  await waitFor(async()=>{const q=heroes(await snap(url));return !!q['Ира'].task&&!!q['Олег'].task&&q['Ира'].task.dueGameMs!==null&&q['Олег'].task.dueGameMs!==null;},120000);
  const key=h=>({id:h.task.id,startedGameMs:h.task.startedGameMs,dueGameMs:h.task.dueGameMs});
  s=await snap(url);const kI=key(heroes(s)['Ира']),kO=key(heroes(s)['Олег']);
  assert.equal(kI.dueGameMs-kI.startedGameMs,15000);assert.equal(kO.dueGameMs-kO.startedGameMs,40000);assert.equal(kI.id,iraMine);assert.equal(kO.id,olegTrain);
  await sleep(2000);
  const pre=await snap(url);assert.ok(!!heroes(pre)['Ира'].task&&!!heroes(pre)['Олег'].task&&pre.gameMs<kI.dueGameMs&&pre.gameMs<kO.dueGameMs,'tasks finished before the kill; timing assumption broken');
  note('Обе задачи в работе перед SIGKILL',await everyone());
  // 8.3a T3: a SIGKILL restores the latest save; the pause save of every hero writes both running tasks and partial progress before the kill, the admin resume restores them after the restart.
  for(const actor of Object.keys(who)){const paused=await adminActivity(url,'manual-passive',{name:who[actor],requestId:'s_'+actor+'_save_pause'});assert.equal(paused.code,'ADMIN_PLAYER_ACTIVITY',JSON.stringify(paused));}
  await waitFor(async()=>(await snap(url)).pauseReasons.includes('no-active-players'),5000);
  note('SIGKILL посреди работы (принудительное завершение процесса)');await crash(instance);
  instance=launch(file);await ready(instance,url);
  s=await snap(url);
  assert.equal(key(heroes(s)['Ира']).startedGameMs,kI.startedGameMs);assert.equal(key(heroes(s)['Олег']).startedGameMs,kO.startedGameMs);
  assert.equal(st(s,'Ира').task.id,iraMine);assert.equal(st(s,'Олег').task.id,olegTrain);assert.equal(st(s,'Олег').resources.coins,25);assert.equal(st(s,'Ира').resources.coins,160);assert.deepEqual(pos(s,'Саша'),sashaPos0);
  note('Перезапуск после SIGKILL: задачи и прогресс восстановлены',await everyone());
  for(const actor of Object.keys(who)){const resumed=await adminActivity(url,'active',{name:who[actor],requestId:'s_'+actor+'_resume'});assert.equal(resumed.code,'ADMIN_PLAYER_ACTIVITY',JSON.stringify(resumed));}
  await stopRepeats('e',{ira:iraMine,oleg:olegTrain},150000);
  await waitFor(async()=>{const q=heroes(await snap(url));return q['Ира'].task===null&&q['Олег'].task===null&&q['Ира'].resources.ore===7&&q['Олег'].xp===20;},10000);
  note('Задачи после перезапуска завершены ровно один раз',await everyone());
  s=await snap(url);
  assert.equal(st(s,'Ира').resources.coins,175);assert.equal(st(s,'Ира').resources.ore,7);assert.equal(st(s,'Ира').xp,20);assert.equal(st(s,'Ира').skills.shooting,1);
  assert.equal(st(s,'Олег').resources.coins,25);assert.equal(st(s,'Олег').resources.ore,3);assert.equal(st(s,'Олег').xp,20);assert.equal(st(s,'Олег').skills.shooting,1);
  assert.equal(st(s,'Олег').inventory.find(i=>i.id===armor1).equipped,true);
  assert.deepEqual(st(s,'Саша'),sasha0);
  // F. Replay every duplicate after restart
  note('Повтор всех квитанций после перезапуска');
  const beforeReplays=await everyone();
  /* 8.3a T5: an informational reply keeps no receipt, so its replay answers again from the current state */const informational=new Set(['!статус','!инвентарь','!магазин','!помощь']);
  for(const [receipt,rec] of replies){const replayed=await step(rec.actor,receipt,rec.command,rec.name,true);if(informational.has(rec.command)){assert.equal(replayed.r.ok,rec.reply.ok);assert.equal(replayed.r.code,rec.reply.code);assert.equal(replayed.r.commandId,rec.reply.commandId);}else assert.deepEqual(replayed.r,rec.reply);if(receipt==='s_oleg_ration'){assert.equal(replayed.r.code,'INSUFFICIENT_RESOURCES');assert.equal(st(replayed.s,'Олег').resources.coins,25);}}
  const conflictReplay=await step('ira','s_ira_train','!руда',undefined,true);assert.equal(conflictReplay.r.ok,false);assert.equal(conflictReplay.r.code,'IDEMPOTENCY_CONFLICT');
  assert.deepEqual(await everyone(),beforeReplays);note('После повторов: состояние не изменилось',await everyone());
  // G. Second restart
  // 8.3a T3: TerminateProcess restores the latest save; the heroes' pause save writes the finished tasks before the stop, and the audit below reads that save.
  for(const actor of Object.keys(who)){const paused=await adminActivity(url,'manual-passive',{name:who[actor],requestId:'s_'+actor+'_save_pause_2'});assert.equal(paused.code,'ADMIN_PLAYER_ACTIVITY',JSON.stringify(paused));}
  await waitFor(async()=>(await snap(url)).pauseReasons.includes('no-active-players'),5000);
  const prior=await everyone();note('Второй перезапуск: принудительная остановка процесса (на Windows TerminateProcess) и новый запуск');await halt(instance);
  instance=launch(file);await ready(instance,url);
  const sSecond=await snap(url);assert.deepEqual(await everyone(),prior);assert.deepEqual(pos(sSecond,'Саша'),sashaPos0);note('После второго перезапуска: профиль сохранён',await everyone());
  const status2=await step('ira','s_ira_status2','!статус');assert.equal(status2.r.ok,true);const statusText=textOf(status2.r);assert.ok(statusRow(statusText,'Опыт','20/40'));assert.ok(statusRow(statusText,'Стрельба','1'));assert.ok(statusRow(statusText,'Выносливость','0'));assert.ok(statusRow(statusText,'Медицина','0'));
  const inventory=await step('oleg','s_oleg_inventory','!инвентарь');assert.equal(inventory.r.ok,true);
  const final=await everyone();assert.deepEqual(final,prior);
  await halt(instance);
  // H. SQLite audit
  const db=new DatabaseSync(join(dir,'world.sqlite'),{readOnly:true});let savedWorld,custodyRows,locationRows;
  try{savedWorld=JSON.parse(db.prepare('SELECT json FROM world WHERE id=1').get().json);custodyRows=db.prepare('SELECT json FROM custody_events ORDER BY rowid').all().map(r=>JSON.parse(r.json));locationRows=savedWorld.items.map(i=>({itemId:i.id,locationKind:i.location.kind}));}finally{db.close();}
  // Schema 5 (8.3a, T1/T2): no reward ledger or item_locations; task rewards are the saved wallets and XP, a starter is starterGrants.
  const savedPlayer=name=>savedWorld.players.find(p=>p.id===pid[name]);
  for(const name of ['Ира','Олег'])assert.equal(savedPlayer(name).xp,20);
  for(const name of ['Ира','Олег','Саша'])assert.deepEqual(savedPlayer(name).resources,final[name].resources);
  assert.ok(savedWorld.starterGrants.some(g=>g.playerId===pid['Саша']));
  assert.equal(160+15,final['Ира'].resources.coins);assert.equal(4+3,final['Ира'].resources.ore);
  assert.equal(160-75-75+15,final['Олег'].resources.coins);assert.equal(4-2-2+3,final['Олег'].resources.ore);
  const purchases=custodyRows.filter(c=>c.cause==='purchase');assert.equal(purchases.length,2);assert.deepEqual(purchases.map(c=>c.itemId).sort(),[armor1,armor2].sort());
  const causesOf=id=>custodyRows.filter(c=>c.itemId===id).map(c=>c.cause);
  /* run28: each purchase equips at once; buying armor2 unequips armor1; the name equip swaps back to armor1 */assert.deepEqual(causesOf(armor1),['purchase','equip','unequip','equip']);assert.deepEqual(causesOf(armor2),['purchase','equip','unequip']);
  assert.equal(custodyRows.filter(c=>c.cause==='starter').length,6);
  assert.equal(locationRows.length,8);const location=Object.fromEntries(locationRows.map(r=>[r.itemId,r.locationKind]));assert.equal(location[armor1],'equipped');assert.equal(location[armor2],'inventory');
  note('Аудит SQLite',{saved:{Ира:{xp:savedPlayer('Ира').xp,...savedPlayer('Ира').resources},Олег:{xp:savedPlayer('Олег').xp,...savedPlayer('Олег').resources}},purchases:purchases.length,itemLocations:locationRows.length,conservation:{Ира:'160+15=175, 4+3=7',Олег:'160−75−75+15=25, 4−2−2+3=3'}});
  // I. Transcript hygiene
  writeTranscript();
  const mdPath=join(out,'session-transcript.md'),jsonlPath=join(out,'session-transcript.jsonl');
  for(const file2 of [mdPath,jsonlPath]){const text=readFileSync(file2,'utf8');for(const leak of [secret,dir,dir.replaceAll('\\','/'),JSON.stringify(dir).slice(1,-1),root,root.replaceAll('\\','/'),JSON.stringify(root).slice(1,-1),homedir(),JSON.stringify(homedir()).slice(1,-1),'inherited-private-discord-sentinel','inherited-private-admin-sentinel'])assert.equal(text.includes(leak),false);}
  const mdText=readFileSync(mdPath,'utf8');assert.ok(mdText.includes('### 1. Ира — !старт'));assert.ok(mdText.includes('SIGKILL'));md.push('','## Итог: все проверки сессии пройдены','');jsonl.push({event:'PASS'});writeTranscript();
 }finally{await halt(instance);writeTranscript();}
});
