import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {webHarness,mockSockets} from '../acceptance/web-harness.mjs';
import {spectatorFixtures} from '../spectator-fixture.mjs';
const source=readFileSync('dist/public/main.js','utf8'),html=readFileSync('dist/public/index.html','utf8'),fixtures=await spectatorFixtures();
const all=(root,predicate)=>{const result=[];const walk=n=>{if(predicate(n))result.push(n);for(const child of n.children??[])walk(child);};walk(root);return result;};
const button=(h,text)=>all(h.elements.get('admin-panel'),n=>n.tagName==='BUTTON'&&n.textContent===text)[0];
const input=(h,name)=>all(h.elements.get('admin-panel'),n=>n.id==='admin-'+name)[0];
const response=(value,status=200)=>({ok:status>=200&&status<300,status,json:async()=>structuredClone(value)});
async function setup({authenticated=true,empty=false,command,adminRefresh}={}){let world=structuredClone(fixtures.home),auth=authenticated,expired=false,refreshFailed=false,next=0;world.seq=10;world.paused=true;world.pauseReasons=['admin'];if(empty)world.players=[];const session={authenticated:true,csrfToken:'fixture-csrf',expiresAt:1_000_000+8*3600_000},admin={storageReady:true,discordStatus:'disabled',uptimeWallMs:1000,lastCheckpointGameMs:0,schemaVersion:4,runtimeVersion:'fixture',lastErrorCode:null,editableConfig:{}},sockets=mockSockets(),commands=[],errors=[];const h=webHarness(source,{html,manifest:fixtures.manifest,pathname:'/admin',wallNow:1_000_000,WebSocket:sockets.Socket,console:{error:(...args)=>errors.push(args)},fetch:async(path,init)=>{
 if(path==='/api/admin/session')return response(auth?session:{authenticated:false});
 if(path==='/api/admin/login'){auth=true;return response(session);}
 if(path==='/api/admin/logout'){auth=false;return response({ok:true});}
 if(path==='/api/admin/snapshot')return refreshFailed?response({ok:false,code:'STORAGE_UNAVAILABLE'},503):expired?response({ok:false,code:'UNAUTHORIZED',message:'Доступ завершён'},401):adminRefresh?adminRefresh({world:structuredClone(world),admin,response}):response({...world,admin});
 if(path==='/api/admin/command'){const attempt=JSON.parse(init.body);commands.push(attempt);if(expired)return response({ok:false,code:'UNAUTHORIZED',message:'Доступ завершён'},401);if(command)return command(attempt,{world,response});return response({ok:true,code:'ADMIN_CHANGED',message:'Изменение сохранено.',commandId:'admin:'+attempt.requestId,snapshotSessionEpoch:world.sessionEpoch,snapshotSeq:world.seq});}
 if(path==='/api/snapshot')return response(world);if(path==='/art/asset-manifest.json')return response(fixtures.manifest);return {ok:true,status:200};}});
 await h.flush();sockets.sockets[0]?.open();sockets.sockets[0]?.frame(world);await h.flush();h.render(0);
 return {h,commands,errors,sockets,get world(){return world;},frame(mutator){world=structuredClone(world);world.seq++;world.serverWallMs+=200;mutator?.(world);sockets.sockets[0].frame(world);h.render(0);},expire(){expired=true;},failAdminRefresh(failed=true){refreshFailed=failed;},setWorld(value){world=value;}};
}
test('admin DOM sign-in clears secret, preserves dirty/focused fields across streamed snapshots, uses Russian status and disables expired authority',async()=>{
 const f=await setup({authenticated:false}),{h}=f,token=input(h,'token');
 h.elements.get('roster').children[0].emit('click');
 const hero=f.world.players[0],inspector=h.elements.get('inspector');
 assert.ok(inspector.textContent.includes(hero.name));
 assert.equal(inspector.textContent.includes(hero.id),false);
 assert.ok(token);assert.match(h.elements.get('admin-panel').textContent,/войдите с токеном/);token.value='synthetic-only-secret';const login=all(h.elements.get('admin-panel'),n=>n.tagName==='FORM'&&n.contains(token))[0];login.emit('submit');await h.flush();assert.equal(token.value,'');assert.equal(h.elements.get('admin-panel').textContent.includes('synthetic-only-secret'),false);assert.equal(button(h,'Скорость ×2').disabled,false);
 assert.ok(inspector.textContent.includes('ID героя: '+hero.id));
 const level=input(h,'level');level.value='7';level.focus();f.frame(w=>w.players[0].resources.coins=901);assert.equal(level.value,'7');assert.equal(h.document.activeElement,level);assert.match(h.elements.get('admin-panel').textContent,/монеты 901/);assert.match(h.elements.get('admin-panel').textContent,/жив|ранен/);assert.equal(h.elements.get('admin-panel').textContent.includes('hero-defense'),false);
 f.expire();button(h,'Обновить состояние').emit('click');await h.flush();assert.match(h.elements.get('admin-panel').textContent,/Доступ администратора завершён/);assert.equal(button(h,'Скорость ×2').disabled,true);assert.ok(h.playerDraw(),'public map continues drawing after expiry');
 assert.ok(inspector.textContent.includes(hero.name));
 assert.equal(inspector.textContent.includes(hero.id),false);assert.equal(f.errors.length,0);
});
test('admin DOM malformed target/HP inputs produce Russian validation and no uncaught exception or mutation',async()=>{
 const empty=await setup({empty:true});button(empty.h,'Вооружить перенос на карте').emit('click');button(empty.h,'Лечить живого героя').emit('click');assert.equal(empty.commands.length,0);assert.match(empty.h.elements.get('admin-panel').textContent,/Выберите существующего героя/);assert.equal(empty.errors.length,0);
 const f=await setup();input(f.h,'heal-hp').value='not-a-number';button(f.h,'Лечить живого героя').emit('click');assert.equal(f.commands.length,0);assert.match(f.h.elements.get('admin-panel').textContent,/проверьте значения/);assert.equal(f.errors.length,0);
});
test('admin DOM confirmation is Cancel-first, traps focus, cancels stale context, and never reports optimistic success',async()=>{
 let resolveCommand;const f=await setup({command:attempt=>new Promise(resolve=>{resolveCommand=()=>resolve(response({ok:true,code:'ADMIN_CHANGED',message:'Сохранено.',commandId:'admin:'+attempt.requestId,snapshotSessionEpoch:'fixture',snapshotSeq:10}));})}),{h}=f;
 const trigger=button(h,'Записать победу');trigger.emit('click');assert.equal(h.document.activeElement.textContent,'Отмена');const dialog=all(h.elements.get('admin-panel'),n=>n.getAttribute?.('role')==='dialog')[0];dialog.emit('keydown',{key:'Tab'});assert.equal(h.document.activeElement.textContent,'Подтвердить: Записать победу');dialog.emit('keydown',{key:'Tab'});assert.equal(h.document.activeElement.textContent,'Отмена');button(h,'Отмена').emit('click');assert.equal(f.commands.length,0);assert.equal(h.document.activeElement,trigger);
 trigger.emit('click');f.frame(w=>w.run.phaseId='changed-context');assert.equal(all(h.elements.get('admin-panel'),n=>n.getAttribute?.('role')==='dialog').length,0);assert.equal(f.commands.length,0);
 trigger.emit('click');button(h,'Подтвердить: Записать победу').emit('click');await h.flush();assert.equal(f.commands.length,1);assert.equal(button(h,'Скорость ×2').disabled,true);assert.match(h.elements.get('admin-panel').textContent,/Сохраняем операцию/);assert.equal(h.elements.get('admin-panel').textContent.includes('Готово.'),false);resolveCommand();await h.flush();assert.match(h.elements.get('admin-panel').textContent,/Готово. Сохранено/);assert.equal(f.errors.length,0);
});
test('admin DOM ordinary dragging pans; armed drag shows only preview until reply and Escape cancels it; coordinate fallback submits once',async()=>{
 let resolveCommand;const f=await setup({command:attempt=>new Promise(resolve=>{resolveCommand=()=>resolve(response({ok:true,code:'ADMIN_PLAYER_TELEPORTED',message:'Перенос сохранён.',commandId:'admin:'+attempt.requestId,snapshotSessionEpoch:'fixture',snapshotSeq:10}));})}),{h}=f;h.render(0);const initial=h.playerDraw().slice(5,7);h.pointer('pointerdown',300,300);h.pointer('pointermove',340,320);h.pointer('pointerup',340,320);h.render(0);assert.notDeepEqual(h.playerDraw().slice(5,7),initial);assert.equal(f.commands.length,0);
 h.elements.get('fit').emit('click');h.render(0);button(h,'Вооружить перенос на карте').emit('click');const hero=h.playerDraw(),x=hero[5]+hero[7]/2,y=hero[6]+hero[8]/2;h.pointer('pointerdown',x,y);h.pointer('pointermove',x+20,y);h.render(0);assert.ok(h.labels.some(a=>a[0].startsWith('Предпросмотр')));assert.equal(f.commands.length,0);h.canvasKey('Escape');h.render(0);assert.equal(h.labels.some(a=>a[0].startsWith('Предпросмотр')),false);assert.equal(f.commands.length,0);
 button(h,'Вооружить перенос на карте').emit('click');h.pointer('pointerdown',x,y);h.pointer('pointermove',x+20,y);h.pointer('pointerup',x+20,y);assert.ok(button(h,'Подтвердить: Перенести героя'));button(h,'Подтвердить: Перенести героя').emit('click');await h.flush();h.render(0);assert.equal(f.commands.length,1);assert.ok(h.labels.some(a=>a[0].startsWith('Предпросмотр')),'preview remains while response is pending');assert.deepEqual(h.playerDraw().slice(5,7),hero.slice(5,7),'server position never moved optimistically');resolveCommand();await h.flush();h.render(0);assert.equal(h.labels.some(a=>a[0].startsWith('Предпросмотр')),false);
 input(h,'coordinate').value='Л14';const form=all(h.elements.get('admin-panel'),n=>n.tagName==='FORM'&&n.textContent.includes('Перенести героя'))[0];form.emit('submit');await h.flush();assert.equal(f.commands.length,2);assert.equal(f.commands[1].operation.type,'admin-player-teleport');assert.deepEqual(f.commands[1].expected,{mapId:f.world.map.id,phaseId:f.world.run.phaseId});resolveCommand();await h.flush();assert.equal(f.errors.length,0);
});
test('admin DOM lost reply refreshes before explicit same-ID retry; edits abandon that retry and use a new ID',async()=>{
 let calls=0;const f=await setup({command:(attempt,{world})=>{if(calls++===0)return Promise.reject(new Error('lost'));return Promise.resolve(response({ok:true,code:'TIME_CHANGED',message:'Сохранено.',commandId:'admin:'+attempt.requestId,snapshotSessionEpoch:'old-epoch',snapshotSeq:999999}));}}),{h}=f;button(h,'Скорость ×2').emit('click');await h.flush();assert.match(h.elements.get('admin-panel').textContent,/исход операции неизвестен/);const retry=button(h,'Повторить ту же операцию');assert.equal(retry.hidden,false);assert.equal(retry.disabled,false);const refreshIndex=h.requests.findLastIndex(r=>r.url==='/api/admin/snapshot'),commandIndex=h.requests.findLastIndex(r=>r.url==='/api/admin/command');assert.ok(refreshIndex>commandIndex);assert.equal(f.commands.length,1);retry.emit('click');button(h,'Повторить запрос').emit('click');await h.flush();assert.equal(f.commands.length,2);assert.equal(f.commands[0].requestId,f.commands[1].requestId);assert.match(h.elements.get('admin-panel').textContent,/Готово/);
 button(h,'Скорость ×1').emit('click');await h.flush();assert.notEqual(f.commands[2].requestId,f.commands[1].requestId);assert.equal(f.errors.length,0);
});

test('admin refusal feedback remains a persistent status before long operation forms across streamed updates',async()=>{
 const f=await setup({command:attempt=>Promise.resolve(response({ok:false,code:'INSUFFICIENT_RESOURCES',message:'Запас не может стать отрицательным.',commandId:'admin:'+attempt.requestId,snapshotSessionEpoch:'fixture',snapshotSeq:10}))}),{h}=f;input(h,'coins').value='-999999';const form=all(h.elements.get('admin-panel'),n=>n.tagName==='FORM'&&n.textContent.includes('Изменить запасы'))[0];form.emit('submit');await h.flush();const root=h.elements.get('admin-panel'),feedback=all(root,n=>n.getAttribute?.('role')==='status'&&n.textContent.includes('Отказ.'))[0];assert.ok(feedback);assert.equal(feedback.hidden,false);assert.ok(feedback.classList.contains('admin-result'));assert.ok(root.children.indexOf(feedback)<root.children.indexOf(button(h,'Скорость ×2').parentElement.parentElement),'refusal status precedes the long form workspace');f.frame(w=>w.players[0].resources.coins=200);assert.match(feedback.textContent,/Запас не может стать отрицательным/);assert.equal(input(h,'coins').value,'-999999');assert.equal(f.errors.length,0);
});

test('lost reply keeps mutations blocked through healthy public renders and edited input until authorized refresh succeeds',async()=>{
 const f=await setup({command:()=>Promise.reject(new Error('lost'))}),{h}=f;f.failAdminRefresh();button(h,'Скорость ×2').emit('click');await h.flush();assert.equal(f.commands.length,1);assert.match(h.elements.get('admin-panel').textContent,/Исход операции неизвестен/);
 f.frame();assert.equal(button(h,'Скорость ×1').disabled,true);button(h,'Скорость ×1').emit('click');await h.flush();assert.equal(f.commands.length,1,'a new-ID action remains blocked despite a healthy public render');
 input(h,'coins').value='17';h.elements.get('admin-panel').emit('input');f.frame();const form=all(h.elements.get('admin-panel'),n=>n.tagName==='FORM'&&n.textContent.includes('Изменить запасы'))[0];form.emit('submit');await h.flush();assert.equal(f.commands.length,1,'changed input does not clear the required protected refresh');assert.equal(button(h,'Скорость ×1').disabled,true);assert.match(h.elements.get('admin-panel').textContent,/Сначала обновите состояние/);
 button(h,'Обновить состояние').emit('click');await h.flush();f.frame();assert.equal(button(h,'Скорость ×1').disabled,true);assert.equal(f.commands.length,1);
 f.failAdminRefresh(false);button(h,'Обновить состояние').emit('click');await h.flush();f.frame();assert.equal(button(h,'Скорость ×1').disabled,false);form.emit('submit');await h.flush();assert.equal(f.commands.length,2);assert.notEqual(f.commands[1].requestId,f.commands[0].requestId);assert.equal(f.errors.length,0);
});

test('older manual refresh cannot clear a newer lost-command refresh requirement',async()=>{
 let refreshes=0,completeOldRefresh,rejectCommand;const f=await setup({adminRefresh:({world,admin,response})=>++refreshes===2?new Promise(resolve=>{completeOldRefresh=()=>resolve(response({...world,admin}));}):response({...world,admin}),command:()=>new Promise((_resolve,reject)=>{rejectCommand=reject;})}),{h}=f;
 button(h,'Обновить состояние').emit('click');await h.flush();assert.equal(typeof completeOldRefresh,'function');button(h,'Скорость ×2').emit('click');await h.flush();assert.equal(f.commands.length,1);completeOldRefresh();await h.flush();assert.equal(button(h,'Скорость ×1').disabled,true);
 f.failAdminRefresh();rejectCommand(new Error('lost'));await h.flush();assert.match(h.elements.get('admin-panel').textContent,/Исход операции неизвестен/);f.frame();assert.equal(button(h,'Скорость ×1').disabled,true);button(h,'Скорость ×1').emit('click');await h.flush();assert.equal(f.commands.length,1,'old protected response cannot authorize a new-ID mutation after recovery refresh failed');
 f.failAdminRefresh(false);button(h,'Обновить состояние').emit('click');await h.flush();f.frame();assert.equal(button(h,'Скорость ×1').disabled,false);assert.equal(button(h,'Повторить ту же операцию').disabled,false);assert.equal(f.errors.length,0);
});
test('protected refresh from a previous session cannot clear the new session refresh requirement',async()=>{
 let refreshes=0,completeOldRefresh;const f=await setup({adminRefresh:({world,admin,response})=>++refreshes===2?new Promise(resolve=>{completeOldRefresh=()=>resolve(response({...world,admin}));}):response({...world,admin})}),{h}=f;button(h,'Обновить состояние').emit('click');await h.flush();button(h,'Выйти').emit('click');await h.flush();f.failAdminRefresh();const token=input(h,'token'),login=all(h.elements.get('admin-panel'),n=>n.tagName==='FORM'&&n.contains(token))[0];token.value='new-synthetic-session';login.emit('submit');await h.flush();completeOldRefresh();await h.flush();f.frame();assert.equal(button(h,'Скорость ×1').disabled,true);button(h,'Скорость ×1').emit('click');await h.flush();assert.equal(f.commands.length,0);f.failAdminRefresh(false);button(h,'Обновить состояние').emit('click');await h.flush();f.frame();assert.equal(button(h,'Скорость ×1').disabled,false);assert.equal(f.errors.length,0);
});

test('admin shows replay seed, locked composition and disables actions outside compatible phases',async()=>{
 const f=await setup(),{h}=f;f.frame(w=>{w.map.kind='td';w.map.seed='saved-seed';w.run.phase='td-build';w.testMode=true;w.difficulty.lockedBudget=77;w.difficulty.coefficients={activeWeight:2,passiveWeight:1,testCurrent:0};});
 const root=h.elements.get('admin-panel'),replay=button(h,'Повторить текущий seed карты');assert.equal(replay.disabled,false);assert.match(root.textContent,/Seed: saved-seed/);assert.match(root.textContent,/Состав: 5 занято/);assert.match(root.textContent,/вес активности 2/);
 replay.emit('click');button(h,'Подтвердить: Повторить текущий seed карты').emit('click');await h.flush();assert.equal(f.commands.at(-1).operation.type,'admin-map-regenerate');assert.equal(f.commands.at(-1).operation.seed,'saved-seed');
 f.frame(w=>{w.map.kind='outpost';w.run.phase='hero-defense';w.map.seed=null;w.enemies=[];});assert.equal(button(h,'Создать башню').disabled,true);assert.equal(button(h,'Создать укрепление').disabled,false);assert.equal(button(h,'Начать тестовую атаку').disabled,false);input(h,'scenario-kind').value='revive';assert.equal(button(h,'Выполнить сценарий').disabled,true);
 f.frame(w=>{w.testMode=false;});assert.equal(button(h,'Начать тестовую атаку').disabled,true);assert.equal(button(h,'Создать тестовую сумку').disabled,true);assert.equal(f.errors.length,0);
});

test('admin renders locked threat counts and nonempty enemy composition independently of the live roster',async()=>{
 const f=await setup(),{h}=f;
 f.frame(w=>{w.difficulty.lockedWaveId=w.run.waveId;w.difficulty.active=7;w.difficulty.passive=3;w.difficulty.living=6;w.difficulty.wounded=2;w.difficulty.hospitalized=2;w.difficulty.deployable=6;w.difficulty.lockedBudget=39;w.difficulty.composition=[{kind:'fighter',count:9,threatCost:3},{kind:'brute',count:2,threatCost:6}];});
 const root=h.elements.get('admin-panel'),readout=all(root,n=>n.tagName==='P'&&n.textContent.startsWith('Зафиксировано при блокировке TD'))[0];
 assert.ok(readout);assert.match(readout.textContent,/текущей волны: активных 7, пассивных 3, живых 6, раненых 2, в госпитале 2, доступных к развёртыванию 6/);assert.match(readout.textContent,/боец ×9 \(угроза 3\), громила ×2 \(угроза 6\)/);assert.match(root.textContent,/Состав: 5 занято/);
 const frozen=readout.textContent;f.frame(w=>{w.players[0].activity='manual-passive';w.players[1].activity='manual-passive';});assert.equal(readout.textContent,frozen,'live activity does not rewrite locked difficulty inputs');
 f.frame(w=>{w.run.waveId='later-wave';});assert.match(readout.textContent,/предыдущей волны/);assert.equal(f.errors.length,0);
});
test('8.4 A7 (V-4/V-14): the header badge reports the open session; kinds and the turret are named in Russian',async()=>{
 const f=await setup(),{h}=f;assert.equal(h.elements.get('admin-badge').textContent,'Администратор · вход выполнен');assert.equal(h.elements.get('admin-badge').hidden,false);
 const kinds=all(input(h,'fort-kind'),n=>n.tagName==='OPTION').map(n=>n.textContent);assert.deepEqual(kinds,['Турель','Баррикада']);
 assert.doesNotMatch(input(h,'fort-target').textContent,/sentry|barricade/);
 f.expire();button(h,'Обновить состояние').emit('click');await h.flush();assert.equal(h.elements.get('admin-badge').textContent,'Администратор · требуется вход');
});
