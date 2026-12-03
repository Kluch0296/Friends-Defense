// run23 stage D: admin console states — segments with aria-pressed, visible reasons for disabled buttons, danger confirmations,
// a named result card, Russian coefficient names and the «Пульт» side-column view.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {webHarness,mockSockets} from '../acceptance/web-harness.mjs';
import {spectatorFixtures} from '../spectator-fixture.mjs';
const source=readFileSync('dist/public/main.js','utf8'),html=readFileSync('dist/public/index.html','utf8'),css=readFileSync('web/styles.css','utf8'),fixtures=await spectatorFixtures();
const all=(root,predicate)=>{const result=[];const walk=n=>{if(predicate(n))result.push(n);for(const child of n.children??[])walk(child);};walk(root);return result;};
const panel=h=>h.elements.get('admin-panel');
const button=(h,text)=>all(panel(h),n=>n.tagName==='BUTTON'&&n.textContent===text)[0];
const response=(value,status=200)=>({ok:status>=200&&status<300,status,json:async()=>structuredClone(value)});
async function setup(mutate){let world=structuredClone(fixtures.home);world.seq=10;world.paused=true;world.pauseReasons=['admin'];world.speed=1;world.testMode=false;mutate?.(world);const session={authenticated:true,csrfToken:'fixture-csrf',expiresAt:1_000_000+8*3600_000},admin={storageReady:true,discordStatus:'ready',uptimeWallMs:3_723_000,lastCheckpointGameMs:0,schemaVersion:5,runtimeVersion:'fixture',lastErrorCode:null,editableConfig:{}},sockets=mockSockets(),commands=[],errors=[];
 const h=webHarness(source,{html,manifest:fixtures.manifest,pathname:'/admin',wallNow:1_000_000,WebSocket:sockets.Socket,console:{error:(...args)=>errors.push(args)},fetch:async(path,init)=>{
  if(path==='/api/admin/session')return response(session);
  if(path==='/api/admin/snapshot')return response({...world,admin});
  if(path==='/api/admin/command'){const attempt=JSON.parse(init.body);commands.push(attempt);return response({ok:true,code:'ADMIN_CHANGED',message:'Изменение сохранено.',commandId:'admin:'+attempt.requestId,snapshotSessionEpoch:world.sessionEpoch,snapshotSeq:world.seq});}
  if(path==='/api/snapshot')return response(world);if(path==='/art/asset-manifest.json')return response(fixtures.manifest);return {ok:true,status:200};}});
 await h.flush();sockets.sockets[0]?.open();sockets.sockets[0]?.frame(world);await h.flush();h.render(0);
 return {h,commands,errors,frame(mutator){world=structuredClone(world);world.seq++;world.serverWallMs+=200;mutator?.(world);sockets.sockets[0].frame(world);h.render(0);}};
}
test('time, speed and mode segments mark the current state with aria-pressed and follow the snapshot',async()=>{
 const f=await setup(),{h}=f,pressed=text=>button(h,text).getAttribute('aria-pressed');
 assert.equal(pressed('Скорость ×1'),'true');assert.equal(pressed('Скорость ×2'),'false');assert.equal(pressed('Скорость ×5'),'false');
 assert.equal(pressed('Пауза администратора'),'true');assert.equal(pressed('Продолжить'),'false');assert.equal(pressed('Обычный'),'true');assert.equal(pressed('Тестовый'),'false');
 const speed=button(h,'Скорость ×2');assert.equal(speed.parentElement.getAttribute('role'),'group');assert.equal(speed.parentElement.getAttribute('aria-label'),'Скорость');
 f.frame(w=>{w.speed=2;w.paused=false;w.pauseReasons=[];w.testMode=true;});
 assert.equal(pressed('Скорость ×1'),'false');assert.equal(pressed('Скорость ×2'),'true');assert.equal(pressed('Пауза администратора'),'false');assert.equal(pressed('Продолжить'),'true');assert.equal(pressed('Тестовый'),'true');assert.equal(pressed('Обычный'),'false');assert.equal(f.errors.length,0);
});
test('a disabled contextual button shows its reason next to it and drops it once the world allows the action',async()=>{
 const f=await setup(),{h}=f,attack=button(h,'Начать тестовую атаку'),why=all(attack.parentElement,n=>n.classList?.contains('admin-why'))[0];
 assert.equal(attack.disabled,true);assert.ok(why);assert.equal(why.hidden,false);assert.equal(why.textContent,'Нужно: тестовый режим и оборона заставы.');assert.equal(attack.getAttribute('aria-describedby'),why.id);
 const tower=button(h,'Создать башню'),towerWhy=all(tower.parentElement,n=>n.classList?.contains('admin-why'))[0];assert.equal(tower.disabled,true);assert.match(towerWhy.textContent,/поле TD/);
 f.frame(w=>{w.testMode=true;});assert.equal(why.textContent,'Нужно: оборона заставы.');
 f.frame(w=>{w.map.kind='outpost';w.run.phase='hero-defense';});assert.equal(attack.disabled,false);assert.equal(why.hidden,true);assert.equal(attack.getAttribute('aria-describedby'),null);assert.equal(f.errors.length,0);
});
test('danger operations look different in the list and open a danger confirmation; ordinary ones do not',async()=>{
 const f=await setup(),{h}=f,lose=button(h,'Записать поражение');
 assert.ok(lose.classList.contains('btn-danger'));assert.equal(button(h,'Записать победу').classList.contains('btn-danger'),false);
 for(const text of ['Перезапустить забег','Заменить TD карту','Удалить башню','Удалить укрепление','Начать тестовую атаку','Ранить героя'])assert.ok(button(h,text).classList.contains('btn-danger'),text);
 lose.emit('click');const overlay=all(panel(h),n=>n.classList?.contains('admin-confirmation'))[0];assert.ok(overlay,'the overlay stays inside the panel');assert.ok(overlay.classList.contains('is-danger'));assert.match(overlay.textContent,/Опасное действие/);assert.match(overlay.textContent,/Это действие нельзя отменить\./);
 const apply=button(h,'Подтвердить: Записать поражение');assert.ok(apply.classList.contains('btn-danger')&&apply.classList.contains('is-solid'));assert.equal(h.document.activeElement.textContent,'Отмена');button(h,'Отмена').emit('click');assert.equal(f.commands.length,0);
 button(h,'Записать победу').emit('click');const calm=all(panel(h),n=>n.classList?.contains('admin-confirmation'))[0];assert.equal(calm.classList.contains('is-danger'),false);assert.doesNotMatch(calm.textContent,/нельзя отменить/);assert.ok(button(h,'Подтвердить: Записать победу').classList.contains('btn-primary'));assert.equal(f.errors.length,0);
});
test('the result card names the operation, keeps the server text and logs it under «Сейчас»',async()=>{
 const f=await setup(),{h}=f;button(h,'Скорость ×2').emit('click');await h.flush();
 const card=all(panel(h),n=>n.classList?.contains('admin-result'))[0];assert.equal(card.hidden,false);assert.equal(card.dataset.state,'success');
 assert.equal(all(card,n=>n.tagName==='STRONG')[0].textContent,'Скорость ×2');assert.match(card.textContent,/Готово\. Изменение сохранено\./);
 const root=panel(h),now=all(root,n=>n.classList?.contains('admin-now'))[0];assert.ok(root.children.indexOf(now)<root.children.indexOf(card),'the result sits under «Сейчас», never over it');
 const journal=all(root,n=>n.classList?.contains('admin-log'))[0];assert.equal(journal.hidden,false);assert.match(journal.textContent,/Скорость ×2 · Готово\. Изменение сохранено\./);
 // form names lose the «Применить:» prefix (fixed regexp)
 all(root,n=>n.id==='admin-coins')[0].value='5';all(root,n=>n.tagName==='FORM'&&n.textContent.includes('Изменить запасы'))[0].emit('submit');await h.flush();assert.equal(all(card,n=>n.tagName==='STRONG')[0].textContent,'Изменить запасы');assert.equal(f.commands.length,2);assert.equal(f.errors.length,0);
});
test('«Сейчас» shows facts and Russian coefficient names; unknown keys stay as they are',async()=>{
 const f=await setup(w=>{w.difficulty.coefficients={enemySpeedCap:1.3,routeFactor:1.134585,futureKey:7,testCurrent:0};w.difficulty.lockedBudget=42;});
 const now=all(panel(f.h),n=>n.classList?.contains('admin-now'))[0],text=now.textContent;
 assert.match(text,/предел скорости врагов 1,3/);assert.match(text,/множитель маршрута 1,135/);assert.match(text,/futureKey 7/);assert.doesNotMatch(text,/enemySpeedCap|routeFactor|testCurrent/);
 assert.match(text,/бюджет 42/);assert.match(text,/×1/);assert.match(text,/Ход временипауза администратора/);assert.match(text,/Discordготов/);assert.match(text,/1 ч 2 мин/);assert.equal(f.errors.length,0);
});
test('/admin opens the «Пульт» view: a fifth phone tab drives the panel and the observer tabs switch back',async()=>{
 const f=await setup(),{h}=f,tabs=[...h.elements.get('mobile-tabs').children],admin=tabs.find(t=>t.dataset.mobilePanel==='admin');
 assert.ok(admin);assert.equal(admin.textContent,'Пульт');assert.equal(tabs.length,4);assert.equal(admin.getAttribute('aria-pressed'),'true');assert.equal(panel(h).dataset.mobileActive,'true');assert.equal(h.elements.get('roster-panel').dataset.mobileActive,'false');
 tabs.find(t=>t.dataset.mobilePanel==='stats').emit('click');assert.equal(panel(h).dataset.mobileActive,'false');assert.equal(h.elements.get('stats-panel').dataset.mobileActive,'true');assert.equal(admin.getAttribute('aria-pressed'),'false');
 h.elements.get('admin-badge').emit('click');assert.equal(panel(h).dataset.mobileActive,'true');assert.equal(admin.getAttribute('aria-pressed'),'true');assert.equal(f.errors.length,0);
});
test('review F3: the header badge carries the sign-in state in data-signed and its full text in title',async()=>{
 const f=await setup(),{h}=f,badge=h.elements.get('admin-badge');
 assert.equal(badge.dataset.signed,'true');assert.equal(badge.title,'Администратор · вход выполнен');assert.equal(badge.title,badge.textContent);
});
test('review F9: the result card stays in the flow under «Сейчас», never sticky over the groups',()=>{
 const rules=[...css.matchAll(/\.admin-result\{([^}]*)\}/g)].map(m=>m[1]);assert.ok(rules.length>0);for(const rule of rules)assert.doesNotMatch(rule,/position:\s*sticky|(^|;)top:/,rule);
});
