// 8.4 A7: viewer and admin texts (V-3, V-4, V-10, V-11, V-14, V-15) and the default defense anchor shown to viewers.
import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import {build} from 'esbuild';import {moduleAt} from '../helpers.mjs';import {webHarness,mockSockets} from '../acceptance/web-harness.mjs';import {spectatorFixtures} from '../spectator-fixture.mjs';
const source=(await build({entryPoints:['web/main.ts'],bundle:true,platform:'browser',format:'iife',write:false})).outputFiles[0].text,html=readFileSync('public/index.html','utf8');
const {manifest,home,td}=await spectatorFixtures();const {defenseAnchorText,phaseText}=await moduleAt('web/inspector.ts'),{formatCoordinate}=await moduleAt('src/shared/coordinates.ts');
const frameOf=(base,seq,mutate)=>{const s=structuredClone(base);s.seq=seq;s.serverWallMs=base.serverWallMs+(seq-base.seq)*200;mutate?.(s);return s;};
async function live(options={}){const {Socket,sockets}=mockSockets();const fetch=url=>url==='/api/snapshot'?new Promise(()=>{}):url==='/api/admin/session'?Promise.resolve({ok:true,status:200,json:async()=>({authenticated:false})}):Promise.resolve({ok:true,json:async()=>manifest});const h=webHarness(source,{fetch,WebSocket:Socket,manifest,html,...options});for(let i=0;i<4;i++)await h.flush();sockets[0].open();return {h,sockets};}
const status=h=>h.elements.get('world-status').textContent;

test('V-3/V-11: the header shows the wall and core summary in every phase and the roster counts passive players',async()=>{
 const {h,sockets}=await live();sockets[0].frame(frameOf(home,11));h.render(0);
 assert.match(status(h),new RegExp('Стены: целы '+home.walls.length+' из '+home.walls.length+' · Ядро 3.500/3.500'));const passive=home.players.filter(p=>p.activity!=='active').length;assert.ok(passive>0);
 assert.match(h.elements.get('roster-count').textContent,new RegExp('Пассивные: '+passive+' · '));assert.match(h.elements.get('defense').textContent,new RegExp('Пассивные '+passive));
 sockets[0].frame(frameOf(td,12,s=>{s.run.phase='td-assault';}));h.render(0);assert.match(status(h),/Стены: целы \d+ из \d+ · Ядро [0-9 \u00a0\u202f]+\/[0-9 \u00a0\u202f]+/,'kept during TD, where wall and core are not on the map');
});
test('V-10: the first preparation after an outcome names it (Voice copy for a defeat); later preparations do not',async()=>{
 const {h,sockets}=await live();const wave=(n,outcome)=>({waveId:'w'+n,wave:n,outcome,stats:structuredClone(home.stats)});
 sockets[0].frame(frameOf(home,11,s=>{s.run.wave=1;s.recentWaves=[wave(4,'defeat')];}));h.render(0);
 assert.match(status(h),/Итог волны 4: поражение\. Ядро уничтожено\. Снаряжение потеряли все, кто состоял в отряде к концу боя\. Забег сброшен: уровень, опыт, таланты и ресурсы\. Навыки, мастерство и ачивки сохранены\./);
 sockets[0].frame(frameOf(home,12,s=>{s.run.wave=3;s.recentWaves=[wave(2,'victory')];}));h.render(0);assert.match(status(h),/Итог волны 2: победа\. Застава удержана/);
 sockets[0].frame(frameOf(home,13,s=>{s.run.wave=4;s.recentWaves=[wave(2,'victory')];}));h.render(0);assert.doesNotMatch(status(h),/Итог волны/,'an older outcome is not repeated');
 sockets[0].frame(frameOf(home,14,s=>{s.run.wave=3;s.run.phase='hero-defense';s.recentWaves=[wave(2,'victory')];}));h.render(0);assert.doesNotMatch(status(h),/Итог волны/,'only in preparation');
});
test('V-10/8.4: the phase line and a Hero Defense wound read as Russian sentences in the announcement and the notice',async()=>{
 const {h,sockets}=await live();sockets[0].frame(frameOf(home,11));h.render(0);const hero=home.players[0];
 const ev=(id,kind,text,targetId=null)=>({id,gameMs:home.gameMs,wallMs:home.serverWallMs,mapId:home.map.id,phaseId:home.run.phaseId,kind,sourceId:null,targetId,position:null,amount:null,text,style:null});
 sockets[0].frame(frameOf(home,12,s=>{s.run.phase='hero-defense';s.events=[...s.events,ev('e_wound','wound','weapon',hero.id),ev('e_phase','phase','hero-defense')];}));h.render(0);
 assert.match(h.elements.get('announcement').textContent,/^Начался этап: оборона героев\.$/);
 assert.equal(h.elements.get('hd-notice').hidden,false);assert.equal(h.elements.get('hd-notice').textContent,hero.name+' ранен.');
 assert.doesNotMatch(h.elements.get('hd-notice').textContent,/Событие сервера/);
});
test('V-15: the TD attack phase strip carries the Voice hint about Discord; the TD transfer total says «застава»',()=>{
 const s=structuredClone(td);s.run.phase='td-assault';s.run.phaseRemainingGameMs=null;assert.match(phaseText(s),/^Поле обороны · Штурм TD · .* · строительство и улучшения доступны через Discord$/);
 s.run.phase='td-build';assert.doesNotMatch(phaseText(s),/Discord/);
});
test('8.4 anchor: an unchosen home anchor shows the default slot behind the wall in hero defense, never the entry cell',()=>{
 const s=structuredClone(home),entry=s.map.entryCells[0],slot={x:entry.x+2,y:entry.y-3};
 s.run.phase='hero-defense';assert.match(defenseAnchorText(s,{defenseAnchor:{...entry},anchor:slot}),/\(по умолчанию\)$/);
 assert.equal(defenseAnchorText(s,{defenseAnchor:{...entry},anchor:slot}),'Позиция обороны: '+formatCoordinate(slot)+' (по умолчанию)','the slot, not the entry cell '+formatCoordinate(entry));
 const chosen={x:entry.x+5,y:entry.y-6};assert.doesNotMatch(defenseAnchorText(s,{defenseAnchor:chosen,anchor:slot}),/по умолчанию/,'a chosen anchor is shown as chosen');
 s.run.phase='preparation';assert.match(defenseAnchorText(s,{defenseAnchor:{...entry},anchor:{x:3,y:3}}),/по умолчанию · место за стеной назначается в начале обороны/);
 assert.equal(defenseAnchorText(s,{defenseAnchor:null,anchor:null}),'');
});
test('V-4: /admin shows a persistent header badge that links to the panel and states the sign-in',async()=>{
 const {h,sockets}=await live({pathname:'/admin'});sockets[0].frame(frameOf(home,11));await h.flush();h.render(0);
 const badge=h.elements.get('admin-badge');assert.equal(badge.hidden,false);assert.equal(badge.textContent,'Администратор · требуется вход');
 assert.match(html,/<a id="admin-badge" href="#admin-panel" hidden>/);// run23 D: the panel is a view of the side column, not a third column inside the map section.
 assert.match(html,/<aside[^>]*>(?:(?!<\/aside>)[\s\S])*id="admin-panel"(?:(?!<\/aside>)[\s\S])*<\/aside>/);const css=readFileSync('web/styles.css','utf8');assert.match(css,/main:has\(#admin-panel:not\(\[hidden\]\)\)/);assert.doesNotMatch(css,/\.map-section:has\(#admin-panel/);
 const viewer=await live();viewer.sockets[0].frame(frameOf(home,11));viewer.h.render(0);assert.equal(viewer.h.elements.get('admin-badge').textContent,'','the public viewer never activates the badge (it keeps the hidden attribute from index.html)');
});
