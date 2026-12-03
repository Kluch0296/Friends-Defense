import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {moduleAt} from '../helpers.mjs';
import {webHarness,mockSockets} from '../acceptance/web-harness.mjs';
import {spectatorFixtures} from '../spectator-fixture.mjs';

const source=(await build({entryPoints:['web/main.ts'],bundle:true,platform:'browser',format:'iife',write:false})).outputFiles[0].text;
const {manifest,home}=await spectatorFixtures();
const {sceneObjects}=await moduleAt('web/scene.ts');
const item={id:'rescued_rifle_exact',ownerId:'p_off',ownerName:'Максим',catalogId:'rifle',name:'Винтовка',category:'weapon',condition:74,equipped:false,usable:false,starter:false};
test('public carrier snapshot shows exact cargo details, count, and map badge',async()=>{
 const {Socket,sockets}=mockSockets(),fetch=url=>Promise.resolve({ok:true,json:async()=>manifest}),h=webHarness(source,{fetch,WebSocket:Socket,manifest});for(let i=0;i<4;i++)await h.flush();sockets[0].open();
 const snapshot=structuredClone(home);snapshot.seq+=1;const carrier=snapshot.players.find(p=>p.id==='p_hero');carrier.rescuedItems=[item];sockets[0].frame(snapshot);h.render(0);
 const roster=h.elements.get('roster').children.find(row=>row.dataset.playerId==='p_hero');roster.emit('click');const content=h.elements.get('inspector').textContent;assert.match(content,/переносит 1 предмет/);assert.doesNotMatch(content,/вес/);assert.match(content,/Спасённое/);assert.match(content,/Винтовка · владелец Максим/);assert.doesNotMatch(content,/rescued_rifle_exact|p_off/);assert.match(content,/состояние 74%/);
 const positions=new Map(snapshot.players.filter(p=>p.position).map(p=>[p.id,p.position]));const marker=sceneObjects(snapshot,positions).find(o=>o.ref?.kind==='player'&&o.ref.id==='p_hero');assert.equal(marker.glyph,'cargo');assert.ok(h.labels.some(label=>label[0]==='Г'),'canvas draws the compact cargo badge');
});
