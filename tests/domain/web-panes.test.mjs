// Desktop layout (web/panes.ts): collapsing the map and side panels, the saved side width and the removed events toggle.
import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import {build} from 'esbuild';import {webHarness,mockSockets} from '../acceptance/web-harness.mjs';
const source=(await build({entryPoints:['web/main.ts'],bundle:true,platform:'browser',format:'iife',write:false})).outputFiles[0].text;
const manifest=JSON.parse(readFileSync('public/art/asset-manifest.json','utf8')),html=readFileSync('public/index.html','utf8');
const KEY='friends-defense.layout.v1';
const json=(value,status=200)=>({ok:status>=200&&status<300,status,json:async()=>structuredClone(value)});
// Play is disabled, so only the observer page and the layout code run.
function setup(storage=new Map()){
 const {Socket}=mockSockets();
 const fetch=async url=>{
  if(url==='/api/play/session')return json({enabled:false,authenticated:false});
  if(url==='/api/snapshot')return new Promise(()=>{});
  return json(manifest);
 };
 return {storage,h:webHarness(source,{fetch,WebSocket:Socket,manifest,html,storage})};
}
test('the header events button is gone from the page',async()=>{
 const {h}=setup();await h.flush();
 assert.equal(html.includes('play-events-toggle'),false);
 assert.equal(h.document.getElementById('play-events-toggle'),null);
});
test('layout B has no side pane collapse: the inspection pane has no toggle and nothing is saved',async()=>{
 const {h,storage}=setup();await h.flush();
 const panel=h.elements.get('inspection-panel');
 assert.doesNotMatch(html,/pane-toggle/,'no pane has a collapse toggle');
 assert.equal(panel.classList.contains('is-collapsed'),false);
 assert.equal(storage.get(KEY),undefined,'no pane layout is written');
});
test('the map collapse button stays hidden on layout B and does not collapse the map',async()=>{
 const {h}=setup();await h.flush();
 const layout=h.elements.get('layout');
 assert.match(html,/id="map-collapse"[^>]* hidden>/,'the map collapse button is hidden in the markup');
 h.elements.get('map-collapse').emit('click');
 assert.equal(layout.classList.contains('map-collapsed'),false);
});
test('a saved pane layout is ignored: the side panels are never collapsed',async()=>{
 const {h}=setup(new Map([[KEY,JSON.stringify({heights:{},collapsed:{panels:true}})]]));await h.flush();
 assert.equal(h.elements.get('side-panels').classList.contains('is-collapsed'),false);
});
test('the side column has no resizer on layout B: a key on its edge changes nothing and saves nothing',async()=>{
 const {h,storage}=setup();await h.flush();
 h.elements.get('side-resizer').emit('keydown',{key:'ArrowLeft'});
 assert.equal(storage.get(KEY),undefined);
});
