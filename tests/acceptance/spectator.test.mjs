import test from 'node:test';import assert from 'node:assert/strict';import {once} from 'node:events';import {WebSocket} from 'ws';import {moduleAt,fixture,environment,waitFor} from '../helpers.mjs';import {port,launch,halt,send,ready} from './production-harness.mjs';import {webHarness} from './web-harness.mjs';
test('spectator: served production bundle shows the live foundation world; view-only interactions send nothing',{timeout:60000},async()=>{
 const {formatCoordinate}=await moduleAt('src/shared/coordinates.ts');const dir=fixture(),p=await port(),file=environment(dir,p),url='http://127.0.0.1:'+p;const instance=launch(file);const sockets=[];
 try{await ready(instance,url);const html=await (await fetch(url+'/')).text();const source=await (await fetch(url+'/main.js')).text();const manifest=await (await fetch(url+'/art/asset-manifest.json')).json();assert.equal(source.includes('.send('),false,'the served bundle has no WebSocket send');
 // 8.4 (U2): the bundle asks for the light stream; the observer socket passes the subprotocol on, so the view runs on light frames.
 const lightTypes=new Set();class ObserverSocket{constructor(_url,protocol){const ws=new WebSocket(url.replace('http:','ws:')+'/api/stream',protocol,{origin:url});ws.on('message',data=>{try{lightTypes.add(JSON.parse(String(data)).type);}catch{}});ws.sent=[];ws.send=data=>{ws.sent.push(data);};sockets.push(ws);return ws;}}
 const h=webHarness(source,{fetch:path=>fetch(url+path),WebSocket:ObserverSocket,manifest,html});
 await waitFor(()=>h.elements.get('art-status')?.textContent.includes('Рисунки загружены'),45000);await waitFor(()=>h.elements.get('roster')?.textContent.includes('Пока нет участников'),45000);h.render(0);
 const joinA=await send(dir,{actor:'spectator_actor_a',receipt:'spectator_join_a',displayName:'Ира'});assert.equal(joinA.ok,true);const joinB=await send(dir,{actor:'spectator_actor_b',receipt:'spectator_join_b',displayName:'Лена'});assert.equal(joinB.ok,true);
 await waitFor(()=>{const roster=h.elements.get('roster');return roster.textContent.includes('Ира')&&roster.textContent.includes('Лена');},45000);
 const before=await (await fetch(url+'/api/snapshot')).json();assert.equal(before.players.length,2);assert.equal(sockets[0].protocol,'friends-defense.frames.2');assert.ok(lightTypes.has('frame'),'the joins reached the view as light frames: '+[...lightTypes]);
 h.render(0);const hero=h.playerDraw();assert.ok(hero,'hero sprite drawn for a joined player');const cx=hero[5]+hero[7]/2,cy=hero[6]+hero[8]/2;
 h.pointer('pointerdown',cx,cy);h.pointer('pointerup',cx,cy);h.render(0);assert.match(h.elements.get('inspector').textContent,/Ира/);
 const zoomBefore=h.elements.get('zoom').textContent;h.wheel(cx,cy,-1);h.render(0);assert.notEqual(h.elements.get('zoom').textContent,zoomBefore);
 const dragStart=h.playerDraw();h.pointer('pointerdown',300,300);h.pointer('pointermove',340,320);h.pointer('pointerup',340,320);h.render(0);assert.notDeepEqual(h.playerDraw().slice(5,7),dragStart.slice(5,7));
 h.pointer('pointerdown',300,300,1);h.pointer('pointerdown',500,300,2);h.pointer('pointermove',560,300,2);h.pointer('pointerup',560,300,2);h.pointer('pointerup',300,300,1);h.render(0);
 for(const key of ['ArrowUp','+','-','Home'])h.canvasKey(key);h.render(0);
 h.elements.get('follow').emit('click');assert.equal(h.elements.get('follow').attributes['aria-pressed'],'true');h.render(0);
 h.elements.get('objects').children[0].emit('click');assert.match(h.elements.get('inspector').textContent,/Тир/);
 h.elements.get('defense').children[0].emit('click');assert.match(h.elements.get('inspector').textContent,/Стена/);assert.match(h.elements.get('inspector').textContent,new RegExp(formatCoordinate((before.walls.find(w=>w.hp<w.maxHp)??before.walls.reduce((a,w)=>w.hp/w.maxHp<a.hp/a.maxHp?w:a)).cell)));
 for(const id of ['grid','routes','build-cells','range']){const box=h.elements.get(id);box.checked=false;box.emit('change');}h.render(0);
 h.key('Escape');assert.match(h.elements.get('inspector').textContent,/Выберите объект/);
 const after=await (await fetch(url+'/api/snapshot')).json();assert.equal(after.players.length,2);
 for(const player of before.players){const same=after.players.find(p=>p.id===player.id);assert.ok(same,'player '+player.id+' survives view-only interactions');for(const key of ['role','activity','resources','task','level','xp'])assert.deepEqual(same[key],player[key],key);assert.deepEqual(same.inventory.map(i=>i.id),player.inventory.map(i=>i.id));}
 assert.ok(h.requests.every(r=>r.method==='GET'),JSON.stringify(h.requests));assert.ok(sockets.every(ws=>ws.sent.length===0));
 }finally{for(const ws of sockets)ws.terminate();await halt(instance);}
});
