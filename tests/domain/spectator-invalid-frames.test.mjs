import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {moduleAt} from '../helpers.mjs';
import {webHarness,mockSockets} from '../acceptance/web-harness.mjs';
import {spectatorFixtures} from '../spectator-fixture.mjs';

const source=readFileSync('dist/public/main.js','utf8');
const html=readFileSync('dist/public/index.html','utf8');
const manifest=JSON.parse(readFileSync('dist/public/art/asset-manifest.json','utf8'));
const {isPublicSnapshot}=await moduleAt('src/shared/validation.ts');
const sentinels=['SPECTATOR_BAD_JSON_SENTINEL','SPECTATOR_BAD_ACTOR_SENTINEL','SPECTATOR_BAD_ITEM_SENTINEL','SPECTATOR_BAD_EVENT_SENTINEL','SPECTATOR_SECRET_SENTINEL','SPECTATOR_PATH_SENTINEL','SPECTATOR_STACK_SENTINEL'];

const observe=h=>({
 phase:h.elements.get('phase').textContent,
 worldStatus:h.elements.get('world-status').textContent,
 defense:h.elements.get('defense').textContent,
 stats:h.elements.get('stats-detail').textContent,
 events:h.elements.get('announcement').textContent,
 rosterCount:h.elements.get('roster-count').textContent,
 roster:h.elements.get('roster').textContent,
 inspector:h.elements.get('inspector').textContent,
 canvasAria:h.canvas.getAttribute('aria-label'),
 draws:h.draws.map(draw=>draw.slice(1)),
 labels:h.labels.map(label=>[...label]),
});
const allRenderedText=h=>[h.document.title,...[...h.elements.values()].map(element=>element.textContent),...h.labels.flatMap(label=>label.map(String))].join('\n');

test('served spectator rejects malformed wire frames without poisoning the selected world, then accepts the next valid frame',async()=>{
 const fixtures=await spectatorFixtures();
 const frame=structuredClone(fixtures.td);
 frame.sessionEpoch='spectator-invalid-frames-epoch';frame.seq=41;frame.serverWallMs=2000000;
 const hero=frame.players.find(player=>player.id==='p_hero');assert.ok(hero);
 const ownItem={id:'fixture_wire_personal_ira',ownerId:hero.id,ownerName:hero.name,catalogId:'pistol',name:'Пистолет Иры',category:'weapon',condition:91,equipped:false,usable:true,starter:false};
 hero.inventory=[ownItem];
 assert.equal(isPublicSnapshot(frame),true,'the admitted baseline is a complete valid public DTO');

 const logs=[];const consoleSink={log:(...args)=>logs.push(args.map(String).join(' ')),warn:(...args)=>logs.push(args.map(String).join(' ')),error:(...args)=>logs.push(args.map(String).join(' '))};
 const {Socket,sockets}=mockSockets();
 const fetch=url=>url==='/api/snapshot'?new Promise(()=>{}):Promise.resolve({ok:true,json:async()=>manifest});
 const h=webHarness(source,{fetch,WebSocket:Socket,manifest,html,console:consoleSink});
 await h.flush();assert.equal(sockets.length,1);
 const socket=sockets[0];socket.open();socket.frame(frame);h.render(0);
 const heroButton=h.elements.get('roster').children.find(button=>button.textContent.includes(hero.name));
 assert.ok(heroButton,'the published participant is selectable through the actual roster button');
 heroButton.emit('click');h.render(0);
 assert.match(h.elements.get('inspector').textContent,/Пистолет Иры/,'selected inspector shows the valid personal item');assert.doesNotMatch(h.elements.get('inspector').textContent,/fixture_wire_personal_ira/,'item IDs stay hidden from players');
 const accepted=observe(h);const logsAtAdmission=[...logs];

 socket.emit('message',{data:'{"type":"snapshot","snapshot":"SPECTATOR_BAD_JSON_SENTINEL"'});
 h.render(0);
 assert.deepEqual(observe(h),accepted,'malformed JSON leaves phase, public world controls, roster, selection, item and canvas geometry unchanged');
 assert.deepEqual(logs,logsAtAdmission,'malformed JSON does not write raw parser errors or stack traces to console');
 assert.doesNotMatch(allRenderedText(h),/SPECTATOR_BAD_JSON_SENTINEL|SPECTATOR_SECRET_SENTINEL|SPECTATOR_PATH_SENTINEL|SPECTATOR_STACK_SENTINEL/);

 const invalid=structuredClone(frame);invalid.seq=42;invalid.serverWallMs=2000200;
 const invalidHero=invalid.players.find(player=>player.id==='p_hero');
 invalidHero.name='SPECTATOR_BAD_ACTOR_SENTINEL';
 invalidHero.inventory=[{...ownItem,id:'SPECTATOR_BAD_ITEM_SENTINEL',name:'SPECTATOR_BAD_ITEM_SENTINEL',ownerName:'SPECTATOR_SECRET_SENTINEL'}];
 invalid.enemies[0].position={x:-1,y:invalid.map.height+1};
 invalid.events=[{id:'fixture_bad_event',gameMs:invalid.gameMs,wallMs:invalid.serverWallMs,mapId:invalid.map.id,phaseId:invalid.run.phaseId,kind:'unsupported-private-event',sourceId:null,targetId:null,position:null,amount:null,text:'SPECTATOR_BAD_EVENT_SENTINEL SPECTATOR_PATH_SENTINEL SPECTATOR_STACK_SENTINEL',style:null}];
 assert.equal(isPublicSnapshot(invalid),false,'the whole schema-invalid DTO is rejected');
 socket.frame(invalid);h.render(0);
 assert.deepEqual(observe(h),accepted,'schema-invalid actor/item/position/event changes never reach the authoritative scene or selected inspector');
 assert.deepEqual(logs,logsAtAdmission,'schema-invalid DTO does not write its payload or an exception stack to console');
 assert.doesNotMatch(allRenderedText(h),new RegExp(sentinels.join('|')));

 const next=structuredClone(frame);next.seq=43;next.serverWallMs=2000400;next.gameMs+=400;next.run.phaseElapsedGameMs+=400;
 const nextHero=next.players.find(player=>player.id==='p_hero');nextHero.name='Ира — обновлена';
 nextHero.inventory[0].name='Пистолет — обновлён';nextHero.inventory[0].condition=88;
 const nextEnemy=next.enemies[0];nextEnemy.position.x=Math.min(next.map.width-.5,nextEnemy.position.x+.25);
 assert.equal(isPublicSnapshot(next),true,'the recovery snapshot is a complete valid DTO');
 socket.frame(next);h.render(400);
 assert.match(h.elements.get('roster').textContent,/Ира — обновлена/,'the next valid roster is admitted');
 assert.doesNotMatch(h.elements.get('inspector').textContent,/fixture_wire_personal_ira/,'item IDs stay hidden after the update');
 assert.match(h.elements.get('inspector').textContent,/Пистолет — обновлён/,'the valid item update reaches the selected inspector');
 assert.match(h.elements.get('inspector').textContent,/88%/,'the valid item condition reaches the selected inspector');
 assert.notDeepEqual(h.draws.map(draw=>draw.slice(1)),accepted.draws,'a legitimate scene-position update reaches the canvas');
 assert.doesNotMatch(allRenderedText(h),new RegExp(sentinels.join('|')),'rejected payload sentinels remain absent after recovery');
 assert.deepEqual(logs,logsAtAdmission,'valid recovery and rejected messages produce no payload or stack logging');
 socket.close();
});
