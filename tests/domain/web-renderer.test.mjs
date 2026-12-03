import test from 'node:test';import assert from 'node:assert/strict';import {build} from 'esbuild';import {moduleAt} from '../helpers.mjs';import {webHarness,mockSockets} from '../acceptance/web-harness.mjs';import {spectatorFixtures,cellCentre} from '../spectator-fixture.mjs';
const source=(await build({entryPoints:['web/main.ts'],bundle:true,platform:'browser',format:'iife',write:false})).outputFiles[0].text;
const rulersSource=source.replace('rulers: false','rulers: true');
// The harness answers the phone query at widths up to 699 px, so main.ts would pick the phone cover fit there; contain tests pin the whole-map fit.
function withContainFit(text){const out=text.replace('renderer.fitCover = isMobile();','renderer.fitCover = false;').replace('const cover = isMobile();','const cover = false;');if(out===text||out.includes('isMobile()')&&out.includes('fitCover = isMobile'))throw new Error('the fit mode is missing from the bundle');return out;}
const {manifest,home,td}=await spectatorFixtures();
const trapArt=manifest.extraSprites['tower-trap'].url;
const {validateManifest,terrainCrop,pick,selectionCenter,sceneObjects,FOOTPRINT,TERRAIN_ALIAS,TERRAIN_KEYS}=await moduleAt('web/scene.ts');
const {FrameBuffer}=await moduleAt('web/frame-buffer.ts');
const {formatCoordinate}=await moduleAt('src/shared/coordinates.ts');
function setup({imageSize,storage,resizeObserverImmediate,initialSize,console:consoleSink,reducedMotion,rulers,contain}={}){if(rulers&&rulersSource===source)throw new Error('the rulers flag is missing from the bundle');const {Socket,sockets}=mockSockets();const fetch=url=>url==='/api/snapshot'?new Promise(()=>{}):Promise.resolve({ok:true,json:async()=>manifest});const h=webHarness(contain?withContainFit(rulers?rulersSource:source):(rulers?rulersSource:source),{fetch,WebSocket:Socket,manifest,imageSize,storage,resizeObserverImmediate,initialSize,console:consoleSink,reducedMotion});return {h,sockets};}
async function live(options){const {h,sockets}=setup(options);for(let i=0;i<4;i++)await h.flush();sockets[0].open();return {h,sockets};}
const zoomPercent=h=>Number(h.elements.get('zoom').textContent.replace('%',''));
function zoomTo(h,percent){let guard=0;while(zoomPercent(h)<percent&&guard++<20)h.elements.get('zoom-in').emit('click');}
const spriteRect=key=>manifest.atlas.sprites[key].sourceRect;
const spriteDraw=(h,key)=>{const r=spriteRect(key);return h.draws.find(d=>d[0].kind==='atlas'&&d[1]===r.x&&d[2]===r.y&&d[3]===r.width&&d[4]===r.height);};
const keyOf=d=>{const hit=Object.entries(manifest.atlas.sprites).find(([,c])=>c.sourceRect.x===d[1]&&c.sourceRect.y===d[2]&&c.sourceRect.width===d[3]&&c.sourceRect.height===d[4]);assert.ok(hit,'atlas draw matches no manifest crop');return hit[0];};
// Screen projection from the hero draw: the hero sprite size is max(.8*scale,18), so scale is valid whenever .8*scale>18.
function geometry(h,heroPosition){const hero=h.playerDraw();const scale=hero[7]/FOOTPRINT.hero.cells;const hx=hero[5]+hero[7]/2,hy=hero[6]+hero[8]/2;return {scale,x0:hx-heroPosition.x*scale,y0:hy-heroPosition.y*scale};}
// Home has a medic two cells east of the hero, so scale can be read from two objects without any size rule.
function homeGeometry(h){const hero=h.playerDraw(),medic=spriteDraw(h,'medic');const hx=hero[5]+hero[7]/2,hy=hero[6]+hero[8]/2,mx=medic[5]+medic[7]/2;const scale=(mx-hx)/2;return {scale,x0:hx-12.5*scale,y0:hy-13.5*scale};}
const tdHeroPosition=td.players.find(p=>p.id==='p_hero').position;
const tdPositions=new Map(td.players.filter(p=>p.position).map(p=>[p.id,p.position]));
const homePositions=new Map(home.players.filter(p=>p.position).map(p=>[p.id,p.position]));

test('validateManifest accepts the shipped manifest and rejects inferred or broken rectangles',()=>{
 assert.doesNotThrow(()=>validateManifest(structuredClone(manifest)));
 const broken=[m=>{delete m.atlas.sprites.bag;},m=>{m.atlas.sprites.hero.sourceRect.width=313.5;},m=>{m.atlas.sprites.bag.sourceRect.x=941;},m=>{m.terrain.tiles.grass.sourceRect.width=626;},m=>{m.atlas.sprites.hero.anchor.x=2;}];
 for(const change of broken){const copy=structuredClone(manifest);change(copy);assert.throws(()=>validateManifest(copy),{message:'ART_INVALID'});}
});

test('served renderer refuses art whose image size disagrees with the manifest',async()=>{
 const {h,sockets}=await live({imageSize:2048});sockets[0].frame(home);
 assert.match(h.elements.get('art-status').textContent,/Не удалось загрузить рисунки/);
 h.render(0);
 assert.equal(h.draws.filter(d=>d[0].kind==='atlas').length,0);
 assert.ok(h.draws.every(d=>![2048,512,313.5].includes(d[3])));
 assert.ok(h.ops.filter(o=>o[0]==='fillRect').length>=home.map.width*home.map.height);
});

test('snapshot before a deferred ResizeObserver waits for a usable canvas then fits and paints',async()=>{
 const errors=[],{h,sockets}=setup({resizeObserverImmediate:false,initialSize:{width:0,height:0},console:{error:(...args)=>errors.push(args)}});for(let i=0;i<4;i++)await h.flush();sockets[0].open();sockets[0].frame(home);h.render(0);
 assert.equal(errors.length,0);assert.equal(h.ops.filter(op=>op[0]==='arc').length,0);
 h.resize(900,650);h.render(16);
 assert.equal(errors.length,0);assert.ok(h.playerDraw(),'the recovered frame draws the hero');assert.ok(zoomPercent(h)>0);
 assert.ok(h.ops.some(op=>op[0]==='arc'&&Number.isFinite(op[3])&&op[3]>=0),'recovered scene arcs have valid radii');
});

test('zero, tiny and visible-to-zero canvases recover by fitting on the first usable resize',async()=>{
 for(const initialSize of [{width:0,height:0},{width:40,height:30}]){
  const errors=[],{h,sockets}=setup({initialSize,console:{error:(...args)=>errors.push(args)}});for(let i=0;i<4;i++)await h.flush();sockets[0].open();sockets[0].frame(home);h.render(0);
  assert.equal(errors.length,0);assert.equal(h.ops.filter(op=>op[0]==='arc').length,0);h.resize(900,650);h.render(16);
  assert.equal(errors.length,0);assert.ok(h.playerDraw());assert.ok(zoomPercent(h)>0);
 }
 const errors=[],{h,sockets}=await live({console:{error:(...args)=>errors.push(args)}});sockets[0].frame(home);h.render(0);const fitted=zoomPercent(h);h.elements.get('zoom-in').emit('click');h.pointer('pointerdown',400,300);h.pointer('pointermove',430,320);h.pointer('pointerup',430,320);h.render(16);
 assert.notEqual(zoomPercent(h),fitted);h.resize(0,0);h.render(32);assert.equal(errors.length,0);assert.equal(h.ops.filter(op=>op[0]==='arc').length,0);
 h.resize(900,650);h.render(48);assert.equal(errors.length,0);assert.ok(h.playerDraw());assert.equal(zoomPercent(h),fitted,'recovery after an unusable viewport performs a fresh fit');
});

test('normal usable resizes preserve the fitted camera and zoom',async()=>{
 const {h,sockets}=await live();sockets[0].frame(frameOf(home,11));h.render(0);h.elements.get('zoom-in').emit('click');h.pointer('pointerdown',400,300);h.pointer('pointermove',420,310);h.pointer('pointerup',420,310);h.render(0);
 const before=homeGeometry(h),center={x:(450-before.x0)/before.scale,y:(325-before.y0)/before.scale},zoom=zoomPercent(h);
 h.resize(1100,800);h.render(16);const after=homeGeometry(h),resizedCenter={x:(550-after.x0)/after.scale,y:(400-after.y0)/after.scale};
 assert.equal(zoomPercent(h),zoom);assert.ok(Math.abs(center.x-resizedCenter.x)<1e-8);assert.ok(Math.abs(center.y-resizedCenter.y)<1e-8);
});

test('terrain crops sample exact sub-rectangles of the 627px quadrants by world position',async()=>{
 const kinds=['grass','dirt','stone','water','road','blocked'];
 for(const kind of kinds)for(let y=0;y<24;y++)for(let x=0;x<24;x++){
  const {key,rect}=terrainCrop(manifest,kind,x,y),tile=manifest.terrain.tiles[key].sourceRect;
  assert.equal(key,TERRAIN_ALIAS[kind]);
  assert.ok(TERRAIN_KEYS.includes(key));
  assert.equal(rect.width,57);assert.equal(rect.height,57);
  assert.ok(Number.isInteger(rect.x)&&Number.isInteger(rect.y));
  assert.ok(rect.x>=tile.x&&rect.y>=tile.y&&rect.x+rect.width<=tile.x+tile.width&&rect.y+rect.height<=tile.y+tile.height);
  const next=terrainCrop(manifest,kind,x+1,y).rect;
  assert.equal(next.x,(x+1)%11===0?tile.x:rect.x+57);
 }
 const {h,sockets}=await live();sockets[0].frame(home);h.render(0);
 const terrainDraws=h.draws.filter(d=>d[0].kind==='terrain');
 assert.ok(terrainDraws.length>0);
 const quadrantOf=d=>TERRAIN_KEYS.filter(key=>{const t=manifest.terrain.tiles[key].sourceRect;return d[1]>=t.x&&d[2]>=t.y&&d[1]+d[3]<=t.x+t.width&&d[2]+d[4]<=t.y+t.height;});
 for(const d of terrainDraws){assert.equal(d[3],57);assert.equal(d[4],57);assert.equal(quadrantOf(d).length,1);}
 const used=new Set(terrainDraws.map(d=>quadrantOf(d)[0]));
 assert.deepEqual([...used].sort(),[...new Set(home.map.terrain.map(k=>TERRAIN_ALIAS[k]))].sort());
 // run25: the home town paints stone, rock and buildings in code; TD maps keep one contiguous integer tile per cell, row by row.
 sockets[0].frame(td);h.render(1);const tdDraws=h.draws.filter(d=>d[0].kind==='terrain');assert.ok(tdDraws.length>=td.map.width*td.map.height);
 tdDraws.forEach((d,i)=>{const next=tdDraws[i+1];assert.equal(quadrantOf(d).length,1);if(!next||next[6]!==d[6])return;assert.ok([d[5],d[6],d[7],d[8]].every(Number.isInteger));assert.equal(d[5]+d[7],next[5]);});
});

test('every atlas crop alias and footprint renders from the exact manifest sourceRect',async()=>{
 const {h,sockets}=await live();sockets[0].frame(home);h.render(0);zoomTo(h,150);h.render(0);
 const homeAtlas=h.draws.filter(d=>d[0].kind==='atlas');
 // run25: wall segments, the core citadel, the barricade and the town stations are drawn in code, not from the atlas.
 assert.deepEqual(homeAtlas.map(keyOf).sort(),['bag','hero','hero','machine','medic'].sort());
 const homeObjects=sceneObjects(home,homePositions).filter(o=>o.custom===null);
 assert.deepEqual([...new Set(sceneObjects(home,homePositions).filter(o=>o.custom!==null).map(o=>o.custom))].sort(),['barricade','core','wall']);
 assert.ok(!sceneObjects(home,homePositions).some(o=>o.station!==null),'town stations are buildings of the static layer');
 assert.equal(homeAtlas.length,homeObjects.length);
 const scale=geometry(h,{x:12.5,y:13.5}).scale;const g=geometry(h,{x:12.5,y:13.5});
 homeObjects.forEach((o,i)=>{const d=homeAtlas[i];assert.equal(keyOf(d),o.sprite);assert.equal(d[7],d[8]);assert.ok(Math.abs(d[7]-Math.max(FOOTPRINT[o.footprint].cells*scale,FOOTPRINT[o.footprint].minPx))<1e-6);assert.ok(Math.abs(d[5]+d[7]/2-(g.x0+o.center.x*scale))<1e-6);assert.ok(Math.abs(d[6]+d[8]/2-(g.y0+o.center.y*scale))<1e-6);});
 sockets[0].frame(td);h.render(1);zoomTo(h,150);h.render(1);
 const tdAtlas=h.draws.filter(d=>d[0].kind==='atlas');
 assert.deepEqual(tdAtlas.map(keyOf).sort(),['armored','bag','brute','fire','frost','hero','machine','runner','runner','spikes'].sort());
 const tdObjects=sceneObjects(td,tdPositions,new Set(Object.keys(manifest.extraSprites)));
 const atlasObjects=tdObjects.filter(o=>o.sprite in manifest.atlas.sprites);
 assert.equal(tdAtlas.length,atlasObjects.length);
 const tg=geometry(h,tdHeroPosition);
 atlasObjects.forEach((o,i)=>{const d=tdAtlas[i];assert.equal(keyOf(d),o.sprite);assert.equal(d[7],d[8]);assert.ok(Math.abs(d[7]-Math.max(FOOTPRINT[o.footprint].cells*tg.scale,FOOTPRINT[o.footprint].minPx))<1e-6);assert.ok(Math.abs(d[5]+d[7]/2-(tg.x0+o.center.x*tg.scale))<1e-6);});
 const objectsByKind=sceneObjects(td,tdPositions);
 const trap=tdObjects.find(o=>o.ref?.id==='tower_trap');
 assert.equal(trap.sprite,'tower-trap');assert.equal(trap.glyph,null);assert.equal(trap.alpha,.5);
 const trapDraw=h.draws.find(d=>d[0].url===trapArt);
 assert.ok(trapDraw);
 assert.ok(Math.abs(trapDraw[1]+trapDraw[3]/2-(tg.x0+trap.center.x*tg.scale))<1e-6);
 assert.ok(Math.abs(trapDraw[2]+trapDraw[4]/2-(tg.y0+trap.center.y*tg.scale))<1e-6);
 const fallback=objectsByKind.find(o=>o.ref?.id==='tower_trap');
 assert.equal(fallback.sprite,'spikes');assert.equal(fallback.glyph,'snare');
 assert.equal(objectsByKind.find(o=>o.ref?.id==='enemy_fighter').glyph,null);
 assert.equal(objectsByKind.find(o=>o.ref?.id==='enemy_frost-resistant').glyph,null);
 const forts=sceneObjects(home,homePositions).filter(o=>o.ref?.kind==='fort');
 assert.equal(forts.length,2);
 for(const fort of forts){assert.equal(fort.glyph,null);assert.equal(fort.level,null);}
});

test('off-map wall core and forts never produce a sprite, a selection ring or a camera jump',async()=>{
 const {h,sockets}=await live();sockets[0].frame(td);h.render(0);
 const wallCell=td.walls[0].cell;
 assert.deepEqual(pick(td,tdPositions,wallCell.x+.5,wallCell.y+.5,30),[{kind:'cell',cell:wallCell}]);
 for(const wall of td.walls)assert.equal(selectionCenter(td,tdPositions,{kind:'wall',id:wall.id}),null);
 assert.equal(selectionCenter(td,tdPositions,{kind:'core',id:td.core.id}),null);
 assert.equal(selectionCenter(td,tdPositions,{kind:'fort',id:'fort_off'}),null);
 assert.ok(!sceneObjects(td,tdPositions).some(o=>o.ref&&['wall','core','fort'].includes(o.ref.kind)));
 const before=h.playerDraw();
 h.elements.get('defense').children[0].emit('click');h.canvas.emit('dblclick');h.render(0);
 const after=h.playerDraw();assert.equal(after[5],before[5]);assert.equal(after[6],before[6]);assert.ok(!h.ops.some(o=>o[0]==='strokeRect'));
});

test('strict overhead keeps the camera untransformed and turns only the barricade sprite',async()=>{
 const {h,sockets}=await live();sockets[0].frame(home);
 const all=[];h.resize(900,650);all.push(...h.ops);
 h.render(0);all.push(...h.ops);
 sockets[0].frame(td);h.render(1);all.push(...h.ops);
 assert.ok(all.some(o=>o[0]==='setTransform'));
 assert.ok(!all.some(o=>o[0]==='transform'));
 const turns=all.flatMap((op,i)=>op[0]==='rotate'?[i]:[]);
 const rotations=turns.filter(i=>all[i-3]?.[0]==='ellipse'),spriteTurns=turns.filter(i=>!rotations.includes(i));
 assert.ok(rotations.length>0);
 // the only other turned sprite is the machine-gun turret, resting 90° clockwise (facing right)
 for(const i of spriteTurns){assert.deepEqual(all[i],['rotate',Math.PI/2]);assert.equal(all[i+1][0],'drawImage');}
 for(const i of rotations){
  const [save,,shadow,,anchor,rotation,back]=all.slice(i-5,i+2);
  assert.deepEqual(save,['save']);
  assert.equal(shadow[0],'ellipse');
  assert.ok(shadow[1]>anchor[1]&&shadow[2]>anchor[2]&&shadow[4]>shadow[3],'vertical shadow falls down and right');
  assert.equal(anchor[0],'translate');
  assert.deepEqual(rotation,['rotate',-Math.PI/2]);
  assert.deepEqual(back,['translate',-anchor[1],-anchor[2]]);
 }
 assert.ok(!h.ops.some((o,i)=>o[0]==='rotate'&&h.ops[i-3]?.[0]==='ellipse'),'the TD scene has no barricade to rotate');
 for(const o of all.filter(o=>o[0]==='setTransform'))assert.deepEqual(o.slice(1),[1,0,0,1,0,0]);
});

test('Cyrillic rulers label every column including Ё and double letters and highlight the selected coordinate',async()=>{
 const {h,sockets}=await live({rulers:true,initialSize:{width:1480,height:1050}});sockets[0].frame(home);h.render(0);
 assert.ok(h.elements.get('zoom').textContent.endsWith('%'));
 const texts=h.labels.map(l=>l[0]);
 for(let x=0;x<home.map.width;x++){
  const column=formatCoordinate({x,y:0}).slice(0,-1);
  assert.ok(texts.includes(column),column);
 }
 assert.ok(texts.includes('1')&&texts.includes(String(home.map.height)));
 const g=homeGeometry(h),scale=g.scale;assert.ok(scale>=15);
 const cx=g.x0+11.5*scale,cy=g.y0+12.5*scale;
 h.pointer('pointerdown',cx,cy);h.pointer('pointerup',cx,cy);h.render(0);
 assert.ok(h.labels.some(l=>l[0]==='К'&&l[3]==='#15110E'));
 assert.ok(h.labels.some(l=>l[0]==='13'&&l[3]==='#15110E'));
 assert.ok(h.ops.some(o=>o[0]==='strokeRect'));
 assert.ok(h.labels.some(l=>l[0]==='К13'));
});

test('pointer, touch and keyboard camera: zoom around pointer, pan, pinch, fit, follow',async()=>{
 const {h,sockets}=await live();sockets[0].frame(home);h.render(0);
 const fitText=h.elements.get('zoom').textContent;
 let g=homeGeometry(h);const wx=(400-g.x0)/g.scale,wy=(300-g.y0)/g.scale;
 h.wheel(400,300,-1);h.render(0);g=homeGeometry(h);
 assert.ok(Math.abs((400-g.x0)/g.scale-wx)<1e-6);assert.ok(Math.abs((300-g.y0)/g.scale-wy)<1e-6);
 const dragStart=h.playerDraw();
 h.pointer('pointerdown',400,300);h.pointer('pointermove',460,330);h.pointer('pointerup',460,330);h.render(0);
 const dragged=h.playerDraw();assert.ok(Math.abs(dragged[5]-dragStart[5]-60)<1e-9);assert.ok(Math.abs(dragged[6]-dragStart[6]-30)<1e-9);
 assert.match(h.elements.get('inspector').textContent,/Выберите объект/);
 g=homeGeometry(h);const s0=g.scale;const midBefore=(450-g.x0)/g.scale,midBeforeY=(300-g.y0)/g.scale;
 h.pointer('pointerdown',300,300,1);h.pointer('pointerdown',500,300,2);h.pointer('pointermove',600,300,2);h.render(0);
 g=homeGeometry(h);assert.ok(Math.abs(g.scale/s0-1.5)<1e-9);
 assert.ok(Math.abs((450-g.x0)/g.scale-midBefore)<1e-6);assert.ok(Math.abs((300-g.y0)/g.scale-midBeforeY)<1e-6);
 h.pointer('pointerup',600,300,2);h.render(0);
 const beforePan=h.playerDraw();
 h.pointer('pointermove',320,300,1);h.render(0);
 assert.ok(Math.abs(h.playerDraw()[5]-beforePan[5]-20)<1e-9);
 h.pointer('pointerup',320,300,1);h.render(0);
 assert.match(h.elements.get('inspector').textContent,/Выберите объект/);
 h.canvasKey('Home');h.render(0);assert.equal(h.elements.get('zoom').textContent,fitText);
 const leftStart=h.playerDraw();h.canvasKey('ArrowLeft');h.render(0);assert.ok(Math.abs(h.playerDraw()[5]-leftStart[5]-40)<1e-9);
 h.canvasKey('Home');h.render(0);
 g=homeGeometry(h);const s1=g.scale;h.canvasKey('+');h.render(0);assert.ok(Math.abs(homeGeometry(h).scale/s1-1.2)<1e-9);
 h.canvasKey('-');h.render(0);assert.ok(Math.abs(homeGeometry(h).scale/s1-1)<1e-9);
 h.canvasKey('Home');h.render(0);assert.equal(h.elements.get('zoom').textContent,fitText);
 h.elements.get('roster').children[0].emit('click');
 h.elements.get('follow').emit('click');assert.equal(h.elements.get('follow').attributes['aria-pressed'],'true');
 const moved=structuredClone(home);moved.seq=home.seq+1;moved.serverWallMs=home.serverWallMs+200;moved.players[0].position={x:15.5,y:13.5};
 h.setTime(1000);sockets[0].frame(moved);h.render(1200);
 const followed=h.playerDraw();assert.ok(Math.abs(followed[5]+followed[7]/2-450)<1);assert.ok(Math.abs(followed[6]+followed[8]/2-325)<1);
 h.pointer('pointerdown',400,300);h.pointer('pointermove',450,300);h.pointer('pointerup',450,300);h.render(1200);
 assert.equal(h.elements.get('follow').attributes['aria-pressed'],'false');
 h.elements.get('roster').children[1].emit('click');h.render(1200);
 assert.equal(h.elements.get('follow').attributes['aria-pressed'],'false');
});

test('manual pinch while following disables follow and keeps its camera anchor across a frame',async()=>{
 const {h,sockets}=await live();let seq=10;const push=mutate=>sockets[0].frame(frameOf(home,++seq,mutate));push();h.render(0);
 h.elements.get('roster').children.find(r=>r.dataset.playerId==='p_hero').emit('click');h.elements.get('follow').emit('click');h.render(0);
 const follow=h.elements.get('follow');assert.equal(follow.attributes['aria-pressed'],'true');const before=homeScreen(h),midpoint={x:500,y:325};
 const worldAtMidpoint={x:(midpoint.x-before.x0)/before.S,y:(midpoint.y-before.y0)/before.S};
 h.pointer('pointerdown',400,325,1);h.pointer('pointerdown',500,325,2);assert.equal(follow.attributes['aria-pressed'],'false');assert.equal(follow.textContent,'Следовать');
 h.pointer('pointermove',600,325,2);h.render(0);const pinched=homeScreen(h);
 assert.ok(near((midpoint.x-pinched.x0)/pinched.S,worldAtMidpoint.x));assert.ok(near((midpoint.y-pinched.y0)/pinched.S,worldAtMidpoint.y));
 push(s=>{s.players.find(p=>p.id==='p_hero').position={x:15.5,y:13.5};});h.render(1200);const afterFrame=homeScreen(h);
 assert.ok(near(afterFrame.x0,pinched.x0)&&near(afterFrame.y0,pinched.y0)&&near(afterFrame.S,pinched.S));
 assert.ok(near((midpoint.x-afterFrame.x0)/afterFrame.S,worldAtMidpoint.x));assert.ok(near((midpoint.y-afterFrame.y0)/afterFrame.S,worldAtMidpoint.y));
});

test('layer toggles change only local drawing',async()=>{
 const {h,sockets}=await live();sockets[0].frame(td);h.render(0);
 const g=geometry(h,tdHeroPosition),spawn=td.map.routes[0].spawn,spawnX=g.x0+(spawn.x+.5)*g.scale,spawnY=g.y0+(spawn.y+.5)*g.scale;
 const spawnRing=ops=>ops.some(o=>o[0]==='arc'&&Math.abs(o[1]-spawnX)<1e-6&&Math.abs(o[2]-spawnY)<1e-6&&Math.abs(o[3]-g.scale*.3)<1e-9);
 assert.equal(spawnRing(h.ops),true);
 const moveToBefore=h.ops.filter(o=>o[0]==='moveTo').length;
 h.elements.get('build-cells').checked=false;h.elements.get('build-cells').emit('change');h.render(0);
 const moveToAfter=h.ops.filter(o=>o[0]==='moveTo').length;
 assert.ok(moveToAfter<moveToBefore);
 assert.equal(spawnRing(h.ops),true);
 h.elements.get('routes').checked=false;h.elements.get('routes').emit('change');h.render(0);
 assert.equal(spawnRing(h.ops),false);
 const routeDash=Math.max(3,g.scale*.3);assert.ok(!h.ops.some(o=>o[0]==='setLineDash'&&o[1].length>0&&Math.abs(o[1][0]-routeDash)<1e-9));
 const frost=td.towers[0];h.pointer('pointerdown',g.x0+(frost.cell.x+.5)*g.scale,g.y0+(frost.cell.y+.5)*g.scale);h.pointer('pointerup',g.x0+(frost.cell.x+.5)*g.scale,g.y0+(frost.cell.y+.5)*g.scale);h.render(0);
 const dashed=()=>h.ops.some(o=>o[0]==='setLineDash'&&o[1][0]===6&&o[1][1]===4);
 assert.equal(dashed(),true);
 h.elements.get('range').checked=false;h.elements.get('range').emit('change');h.render(0);
 assert.equal(dashed(),false);
 assert.equal(h.requests.filter(r=>r.method!=='GET').length,0);
 assert.deepEqual(sockets[0].sent,[]);
});

// Independent screen oracles: station and tower sprite centres are fixed by their literal cells, so scale and origin follow without any web/scene.ts table.
const centreOf=d=>({x:d[5]+d[7]/2,y:d[6]+d[8]/2});
const atlasDraws=h=>h.draws.map((d,i)=>({d,state:h.drawStates[i]})).filter(({d})=>d[0].kind==='atlas');
function frameOf(base,seq,mutate){const s=structuredClone(base);s.seq=seq;s.serverWallMs=base.serverWallMs+(seq-base.seq)*200;if(mutate)mutate(s);return s;}
// run25: the fixture's sentry (cell 20,19) and bag (cell 22,16) are the home oracles (town stations have no sprites any more).
function homeScreen(h){const sentry=centreOf(spriteDraw(h,'machine')),bag=centreOf(spriteDraw(h,'bag'));const S=(bag.x-sentry.x)/2;return {S,x0:sentry.x-20.5*S,y0:sentry.y-19.5*S};}
function tdScreen(h){const frost=centreOf(spriteDraw(h,'frost')),fire=centreOf(spriteDraw(h,'fire'));const S=fire.x-frost.x,cell=td.towers.find(t=>t.kind==='frost').cell;return {S,x0:frost.x-(cell.x+.5)*S,y0:frost.y-(cell.y+.5)*S};}
test('enemy interpolation drives the integrated renderer draw, hit target and selected camera center at x1/x2/x5',async()=>{
 for(const speed of [1,2,5]){
  const {h,sockets}=await live(),start=structuredClone(td);start.speed=speed;sockets[0].frame(start);h.render(0);
  const enemy=start.enemies.find(e=>e.id==='enemy_runner'),from={...enemy.position},next=frameOf(start,start.seq+1,s=>{s.speed=speed;s.enemies.find(e=>e.id===enemy.id).position.x+=2;});
  h.setTime(200);sockets[0].frame(next);h.render(200);h.render(300);
  const expected={x:from.x+1,y:from.y},buffer=new FrameBuffer();buffer.accept(start,0);buffer.accept(next,200);
  const positions=buffer.positions(300),selected=selectionCenter(next,positions,{kind:'enemy',id:enemy.id});
  assert.ok(Math.abs(positions.get(enemy.id).x-expected.x)<1e-8,'the same wall-time midpoint is used at x'+speed);
  assert.deepEqual(selected,expected,'enemy selection center uses the interpolated position');
  const {S,x0,y0}=tdScreen(h),target={x:x0+expected.x*S,y:y0+expected.y*S};
  const runnerDraw=()=>atlasDraws(h).filter(({d})=>keyOf(d)==='runner').map(({d})=>centreOf(d)).sort((a,b)=>Math.hypot(a.x-target.x,a.y-target.y)-Math.hypot(b.x-target.x,b.y-target.y))[0];
  const drawn=runnerDraw();assert.ok(Math.abs(drawn.x-target.x)<1e-6&&Math.abs(drawn.y-target.y)<1e-6,'enemy sprite is painted at the shared interpolation midpoint');
  h.pointer('pointerdown',target.x,target.y);h.pointer('pointerup',target.x,target.y);h.canvas.emit('dblclick');h.render(300);
  const centered=atlasDraws(h).filter(({d})=>keyOf(d)==='runner').map(({d})=>centreOf(d)).sort((a,b)=>Math.hypot(a.x-450,a.y-325)-Math.hypot(b.x-450,b.y-325))[0];
  assert.ok(Math.abs(centered.x-450)<1e-6&&Math.abs(centered.y-325)<1e-6,'the picked enemy selection follows the same interpolated center');
 }
});
const strokeOf=(h,i)=>{for(let j=i+1;j<h.ops.length&&h.ops[j][0]!=='arc'&&h.ops[j][0]!=='beginPath';j++)if(h.ops[j][0]==='stroke')return h.states[j].strokeStyle;return undefined;};
const arcs=(h,colour)=>h.ops.map((o,i)=>[o,i]).filter(([o,i])=>o[0]==='arc'&&strokeOf(h,i)===colour).map(([o])=>o);
const near=(a,b)=>Math.abs(a-b)<1e-6;
function zoomToFloor(h){let guard=0,prev;do{prev=h.elements.get('zoom').textContent;h.elements.get('zoom-out').emit('click');}while(h.elements.get('zoom').textContent!==prev&&guard++<40);}

test('terrain alias is the literal API bridge and each alias draws from its literal quadrant',async()=>{
 assert.deepEqual(TERRAIN_ALIAS,{grass:'grass',dirt:'earth',stone:'earth',blocked:'earth',road:'path',water:'water'});
 const {h,sockets}=await live();sockets[0].frame(frameOf(home,11));h.render(0);
 const {S,x0,y0}=homeScreen(h);
 const quadrant={path:{x:0,y:627},earth:{x:627,y:0},grass:{x:0,y:0},water:{x:627,y:627}};
 // run25: in the town, mountains (blocked) stand on grass and paving (stone) is drawn in code; TD keeps the alias for every kind.
 for(const [kind,cell,alias] of [['road',{x:15,y:16},'path'],['dirt',{x:2,y:1},'earth'],['grass',{x:22,y:14},'grass'],['water',{x:39,y:24},'water'],['blocked',{x:27,y:1},'grass']]){
  assert.equal(home.map.terrain[cell.y*home.map.width+cell.x],kind);
  const d=h.draws.find(d=>d[0].kind==='terrain'&&Math.abs(d[5]-(x0+cell.x*S))<1&&Math.abs(d[6]-(y0+cell.y*S))<1);
  assert.ok(d,kind);const q=quadrant[alias];
  assert.ok(d[1]>=q.x&&d[2]>=q.y&&d[1]+d[3]<=q.x+627&&d[2]+d[4]<=q.y+627,kind);
 }
 const stone={x:home.map.layout.wallColumn-1,y:5};assert.equal(home.map.terrain[stone.y*home.map.width+stone.x],'stone');
 assert.ok(!h.draws.some(d=>d[0].kind==='terrain'&&Math.abs(d[5]-(x0+stone.x*S))<1&&Math.abs(d[6]-(y0+stone.y*S))<1),'paving is drawn in code');
});

const FRACTION={hero:.8,medic:.8,runner:.7,brute:1,armored:.85,range:1,camp:1,hospital:1,mine:1,wall:1,core:1,machine:1,frost:1,fire:1,spikes:1,bag:.7};
const MIN_PX={hero:18,medic:18,runner:16,brute:20,armored:18,range:22,camp:22,hospital:22,mine:22,wall:20,core:20,machine:20,frost:20,fire:20,spikes:20,bag:16};
test('sprite widths follow the literal footprints above 30px and the literal minimums at the zoom floor',async()=>{
 const {h,sockets}=await live();sockets[0].frame(frameOf(home,11));h.render(0);zoomTo(h,150);h.render(0);
 let {S}=homeScreen(h);assert.ok(S>=30);
 for(const {d} of atlasDraws(h)){const key=keyOf(d);assert.ok(near(d[7],FRACTION[key]*S),'home '+key);assert.equal(d[8],d[7]);}
 zoomToFloor(h);h.render(0);
 for(const {d} of atlasDraws(h)){const key=keyOf(d);assert.equal(d[7],MIN_PX[key],'home min '+key);}
 sockets[0].frame(frameOf(td,12));h.render(0);zoomTo(h,150);h.render(0);
 ({S}=tdScreen(h));assert.ok(S>=30);
 for(const {d} of atlasDraws(h)){const key=keyOf(d);assert.ok(near(d[7],FRACTION[key]*S),'td '+key);assert.equal(d[8],d[7]);}
 zoomToFloor(h);h.render(0);
 for(const {d} of atlasDraws(h)){const key=keyOf(d);assert.equal(d[7],MIN_PX[key],'td min '+key);}
});

test('structures draw first, then bags, then people',async()=>{
 const {h,sockets}=await live();sockets[0].frame(frameOf(home,11));h.render(0);
 const keys=h.draws.filter(d=>d[0].kind==='atlas').map(keyOf);
 const structure=['camp','range','hospital','mine','wall','core','machine'];
 const lastStructure=Math.max(...keys.map((k,i)=>structure.includes(k)?i:-1));
 const firstBag=keys.indexOf('bag'),firstActor=keys.findIndex(k=>k==='hero'||k==='medic');
 assert.ok(firstBag>=0);assert.ok(lastStructure<firstBag);assert.ok(firstBag<firstActor);
});

test('state markers draw with literal alpha, glyphs, level numerals and ring colours',async()=>{
 const {h,sockets}=await live();sockets[0].frame(frameOf(td,11));h.render(0);
 const spikes=atlasDraws(h).filter(({d})=>keyOf(d)==='spikes');
 const trapIndex=h.draws.findIndex(d=>d[0].url===trapArt);
 assert.equal(spikes.length,1);assert.equal(spikes[0].state.globalAlpha,1);
 assert.ok(trapIndex>=0);assert.equal(h.drawStates[trapIndex].globalAlpha,.5);
 const glyphs=(text)=>h.ops.map((o,i)=>[o,i]).filter(([o,i])=>o[0]==='fillText'&&o[1]===text&&h.states[i].font.startsWith('bold'));
 assert.equal(glyphs('Б').length,0);
 for(const [digit,count] of [['1',3],['2',1],['3',1]])assert.equal(glyphs(digit).length,count,digit);
 const t=tdScreen(h),S=t.S;
 const runner=td.enemies.find(e=>e.id==='enemy_runner'),runnerX=t.x0+runner.position.x*S,runnerY=t.y0+runner.position.y*S,runnerR=Math.max(.7*S,16)/2+1;
 assert.ok(arcs(h,'#93D8E9').some(o=>near(o[1],runnerX)&&near(o[2],runnerY)&&near(o[3],runnerR)));
 const brute=td.enemies.find(e=>e.id==='enemy_brute'),bruteX=t.x0+brute.position.x*S,bruteY=t.y0+brute.position.y*S,bruteR=Math.max(S,20)/2+4;
 assert.ok(arcs(h,'#F28C58').some(o=>near(o[1],bruteX)&&near(o[2],bruteY)&&near(o[3],bruteR)));
 const lastAtlas=h.ops.reduce((m,o,i)=>o[0]==='drawImage'&&o[1].kind==='atlas'?i:m,-1);
 const marks=h.ops.map((o,i)=>[o,i]).filter(([o,i])=>(o[0]==='fillText'&&h.states[i].font.startsWith('bold'))||(o[0]==='arc'&&['#93D8E9','#F28C58'].includes(strokeOf(h,i))));
 assert.ok(marks.length>0&&marks.every(([,i])=>i>lastAtlas));
 sockets[0].frame(frameOf(home,12));h.render(0);
 const heroes=atlasDraws(h).filter(({d})=>keyOf(d)==='hero').sort((a,b)=>a.d[5]-b.d[5]);
 assert.equal(heroes.length,2);assert.equal(heroes[0].state.globalAlpha,1);assert.equal(heroes[1].state.globalAlpha,.55);
 assert.equal(glyphs('У').length,0);
 for(const level of new Set(home.forts.map(f=>String(f.level))))assert.equal(glyphs(level).length,0,level);
 for(const name of ['Ира','Лена','Саша'])assert.ok(h.labels.some(l=>l[0]===name),name);
 assert.ok(h.labels.some(l=>l[0]==='Максим'));
 const hs=homeScreen(h),bagX=hs.x0+22.5*hs.S,bagY=hs.y0+16.5*hs.S,bagR=Math.max(.7*hs.S,16)/2+2;
 assert.ok(arcs(h,'#E9B85A').some(o=>near(o[1],bagX)&&near(o[2],bagY)&&near(o[3],bagR)));
});

test('published fire/frost tower shots draw distinct colors from source center to the current published enemy target',async()=>{
 const {h,sockets}=await live();sockets[0].frame(frameOf(td,11));h.render(0);
 const countColor=color=>h.ops.reduce((n,op,i)=>n+(op[0]==='stroke'&&h.states[i].strokeStyle===color?1:0),0),beforeFire=countColor('#F28C58'),beforeFrost=countColor('#93D8E9');
 const next=frameOf(td,12,s=>{s.enemies.push({...s.enemies[0],id:'enemy_frost',position:{x:s.enemies[0].position.x,y:s.enemies[0].position.y+1}});s.events=['fire','frost'].map((kind,index)=>{const tower=s.towers.find(t=>t.kind===kind),target=s.enemies[index];return{id:'shot_'+kind,gameMs:s.gameMs,wallMs:s.serverWallMs,mapId:s.map.id,phaseId:s.run.phaseId,kind:'shot',sourceId:tower.id,targetId:target.id,position:{x:tower.cell.x+.5,y:tower.cell.y+.5},amount:1,text:'shot',style:null};});});next.events=next.events.filter(e=>e.id==='shot_fire'||e.id==='shot_frost');sockets[0].frame(next);h.render(200);assert.ok(countColor('#F28C58')>beforeFire,'fire shot adds a warm muzzle-to-target streak');assert.ok(countColor('#93D8E9')>beforeFrost,'frost shot adds a cool muzzle-to-target streak');
});

test('selection draws gold rulers, the cell bracket and a literal ring around the selected person',async()=>{
 const {h,sockets}=await live({rulers:true});sockets[0].frame(frameOf(home,11));h.render(0);
 const {S,x0,y0}=homeScreen(h);
 const cx=x0+11.5*S,cy=y0+12.5*S;
 h.pointer('pointerdown',cx,cy);h.pointer('pointerup',cx,cy);h.render(0);
 const X=x0+11*S,Y=y0+12*S;
 const gold=h.ops.map((o,i)=>[o,i]).filter(([o,i])=>o[0]==='fillRect'&&h.states[i].fillStyle==='#E9B85A').map(([o])=>o.slice(1));
 assert.equal(gold.length,2);
 assert.ok(gold.some(a=>near(a[0],X)&&a[1]===4&&near(a[2],S)&&a[3]===22));
 assert.ok(gold.some(a=>a[0]===2&&near(a[1],Y)&&a[2]===26&&near(a[3],S)));
 assert.ok(h.ops.some(o=>o[0]==='strokeRect'&&near(o[1],X)&&near(o[2],Y)&&near(o[3],S)&&near(o[4],S)));
 const px=x0+12.5*S,py=y0+13.5*S;
 h.pointer('pointerdown',px,py);h.pointer('pointerup',px,py);h.render(0);
 const r=Math.max(.8*S,18)/2+3;
 assert.ok(arcs(h,'#E9B85A').some(o=>near(o[1],px)&&near(o[2],py)&&near(o[3],r)));
});

test('undeployed, hospitalized and off-map people are not drawn and never followed',async()=>{
 const {h,sockets}=await live();let seq=10;const push=mutate=>sockets[0].frame(frameOf(home,++seq,mutate));
 const people=()=>h.draws.filter(d=>d[0].kind==='atlas'&&['hero','medic'].includes(keyOf(d))).length;
 push();h.render(0);const baseline=people();assert.equal(baseline,3);
 push(s=>{s.players.find(p=>p.id==='p_off').position={x:20.5,y:10.5};});h.render(0);
 assert.equal(people(),baseline);
 push();h.render(0);const before=h.playerDraw();
 h.elements.get('roster').children.find(r=>r.dataset.playerId==='p_hosp').emit('click');
 h.canvas.emit('dblclick');h.elements.get('follow').emit('click');h.render(0);
 const after=h.playerDraw();assert.equal(after[5],before[5]);assert.equal(after[6],before[6]);
 h.elements.get('follow').emit('click');
 sockets[0].frame(frameOf(td,++seq));h.render(0);const tdCount=h.draws.filter(d=>d[0].kind==='atlas').length;
 sockets[0].frame(frameOf(td,++seq,s=>{s.enemies.push({...s.enemies[0],id:'enemy_off',position:{x:td.map.width+2,y:3.5}});}));h.render(0);
 assert.equal(h.draws.filter(d=>d[0].kind==='atlas').length,tdCount);
});

test('grid toggle removes exactly the grid lines',async()=>{
 const {h,sockets}=await live();sockets[0].frame(frameOf(home,11));h.render(0);
 const moves=()=>h.ops.filter(o=>o[0]==='moveTo').length;
 const on=moves();h.elements.get('grid').checked=false;h.elements.get('grid').emit('change');h.render(0);
 assert.equal(on-moves(),home.map.width+home.map.height+2);
});

test('wheel ignores zero deltas, zooms both ways, and the zoom button steps by 1.2',async()=>{
 const {h,sockets}=await live({initialSize:{width:1200,height:900}});sockets[0].frame(frameOf(home,11));h.render(0);
 const z=()=>zoomPercent(h);
 const z0=z(),w0=h.playerDraw()[7];h.wheel(450,325,-1);h.render(0);
 assert.ok(z()>z0);assert.ok(h.playerDraw()[7]>w0);
 const z1=z(),w1=h.playerDraw()[7];h.wheel(450,325,1);h.render(0);
 assert.ok(z()<z1);assert.ok(h.playerDraw()[7]<w1);
 const z2=z(),w2=h.playerDraw()[7];h.wheel(450,325,0);h.render(0);
 assert.equal(z(),z2);assert.equal(h.playerDraw()[7],w2);
 h.elements.get('zoom-in').emit('click');assert.ok(Math.abs(z()-z2*1.2)<=1);
});

test('follow centres the selection; keyboard pan stops following without re-centring; Home and Escape behave',async()=>{
 const {h,sockets}=await live();let seq=10;const push=mutate=>sockets[0].frame(frameOf(home,++seq,mutate));
 push();h.render(0);
 h.elements.get('roster').children[0].emit('click');h.elements.get('follow').emit('click');h.render(0);
 const follow=h.elements.get('follow');assert.equal(follow.attributes['aria-pressed'],'true');assert.equal(follow.textContent,'Следовать · вкл');
 const c=h.playerDraw();assert.ok(near(c[5]+c[7]/2,450)&&near(c[6]+c[8]/2,325));
 const beforeX=c[5]+c[7]/2;
 h.canvasKey('ArrowLeft');h.render(0);assert.equal(follow.attributes['aria-pressed'],'false');assert.equal(follow.textContent,'Следовать');
 h.setTime(1000);push(s=>{s.players[0].position={x:15.5,y:13.5};});h.render(1200);
 const {S}=homeScreen(h);const moved=h.playerDraw();
 assert.ok(near(moved[5]+moved[7]/2,beforeX+40+3*S));
 assert.ok(!near(moved[5]+moved[7]/2,450));
 h.canvasKey('Escape');assert.match(h.elements.get('inspector').textContent,/Выберите объект/);
 h.elements.get('roster').children[0].emit('click');h.elements.get('follow').emit('click');h.canvasKey('Home');assert.equal(follow.attributes['aria-pressed'],'false');
});

test('double-click centres a selected tower; pointercancel after a tap never selects',async()=>{
 const {h,sockets}=await live();sockets[0].frame(frameOf(td,11));h.render(0);
 h.elements.get('objects').children.find(b=>b.textContent.includes('Башня «Мороз»')).emit('click');
 h.canvas.emit('dblclick');h.render(0);
 const tower=centreOf(spriteDraw(h,'frost'));assert.ok(Math.abs(tower.x-450)<=1&&Math.abs(tower.y-325)<=1);
 const {h:h2,sockets:s2}=await live();s2[0].frame(frameOf(home,11));h2.render(0);
 const hero=h2.playerDraw(),x=hero[5]+hero[7]/2,y=hero[6]+hero[8]/2;
 h2.pointer('pointerdown',x,y);h2.pointer('pointercancel',x,y);h2.render(0);
 assert.match(h2.elements.get('inspector').textContent,/Выберите объект/);
 h2.pointer('pointerdown',x,y);h2.pointer('pointerup',x,y);h2.render(0);
 assert.match(h2.elements.get('inspector').textContent,/Ира/);
});

test('zoom floor is 25 percent and Home restores the fitted view that zoom-in can leave',async()=>{
 const {h,sockets}=await live();sockets[0].frame(frameOf(home,11));h.render(0);
 const fit=h.elements.get('zoom').textContent;
 zoomToFloor(h);assert.equal(h.elements.get('zoom').textContent,'25%');
 h.canvasKey('Home');h.render(0);assert.equal(h.elements.get('zoom').textContent,fit);
 h.elements.get('zoom-in').emit('click');assert.ok(zoomPercent(h)>Number(fit.replace('%','')));
});

test('low-zoom actor picking uses the visible hero footprint away from its centre',async()=>{
 const {h,sockets}=await live();sockets[0].frame(frameOf(home,11,s=>{s.players=s.players.filter(p=>p.id==='p_hero');}));h.render(0);zoomToFloor(h);h.render(0);assert.equal(h.elements.get('zoom').textContent,'25%');
 const hero=h.playerDraw(),x=hero[5]+hero[7]/2,y=hero[6]+hero[8]/2;h.pointer('pointerdown',x+6,y);h.pointer('pointerup',x+6,y);h.render(0);
 assert.doesNotMatch(h.elements.get('inspector').textContent,/ID героя|p_hero/);
});

test('wound status backplate and text stay inside the drawable canvas at a low-zoom map edge',async()=>{
 const {h,sockets}=await live({initialSize:{width:360,height:800},rulers:true}),cell=home.map.walkable.reduce((best,c)=>!best||c.x<best.x||c.x===best.x&&c.y<best.y?c:best,null);
 sockets[0].frame(frameOf(home,21,s=>{const hero=s.players.find(p=>p.id==='p_hero');hero.lifeState='wounded';hero.hp=0;hero.bleedRemainingGameMs=45000;hero.position={x:cell.x+.5,y:cell.y+.5};}));
 h.render(0);zoomToFloor(h);h.render(0);
 const label=h.labels.find(row=>String(row[0]).startsWith('Ранен ·'));assert.ok(label,'wounded actor keeps its readable status');
 const boxIndex=h.ops.findIndex((op,i)=>op[0]==='strokeRect'&&h.states[i].strokeStyle==='#FFACA0');assert.ok(boxIndex>=0,'wound label has a backplate');
 const [,x,y,width,height]=h.ops[boxIndex];assert.ok(x>=30&&x+width<=360,'backplate stays within horizontal map bounds');assert.ok(y>=30&&y+height<=800,'backplate stays within vertical map bounds');
 const textWidth=String(label[0]).length*7;assert.ok(label[1]-textWidth/2>=x+4,'the first character is not clipped by the map ruler');assert.ok(label[1]+textWidth/2<=x+width-4,'the last character remains inside its backplate');
});

test('served wound marker renders real rescuer progress and removes it when the channel cancels, including reduced motion',async()=>{
 const {h,sockets}=await live({initialSize:{width:900,height:650},reducedMotion:true}),push=(seq,withRescue)=>sockets[0].frame(frameOf(home,seq,s=>{const wounded=s.players.find(p=>p.id==='p_wounded'),rescuer=s.players.find(p=>p.id==='p_medic');wounded.lifeState='wounded';wounded.hp=0;wounded.bleedRemainingGameMs=30000;rescuer.task=withRescue?{id:'task_real_help',kind:'revive',targetCell:null,targetId:wounded.id,startedGameMs:0,dueGameMs:8000,progress:.5}:null;}));
 push(31,true);h.render(0);const withProgress=h.labels.find(row=>String(row[0]).includes('помощь 50%'));assert.ok(withProgress,'the wounded target label reflects the published rescuer task progress');assert.ok(h.ops.some(op=>op[0]==='arc'&&Math.abs((op[5]-op[4])-Math.PI)<1e-6),'the wounded target renders a half progress arc');assert.match(withProgress[0],/00:30/,'wound deadline remains visible with rescue progress');
 push(32,false);h.render(0);assert.ok(h.labels.some(row=>String(row[0]).startsWith('Ранен · 00:30')),'canceling the rescue leaves the static wound timer');assert.ok(!h.labels.some(row=>String(row[0]).includes('помощь ')),'canceling the task removes rescue progress from the marker');assert.equal(h.ops.some(op=>op[0]==='arc'&&Math.abs((op[5]-op[4])-Math.PI)<1e-6),false,'canceling the task removes the progress arc');
});

test('map change fits once and same-map frames keep the camera',async()=>{
 const {h,sockets}=await live();sockets[0].frame(frameOf(home,11));h.render(0);
 const fitHome=h.elements.get('zoom').textContent;
 h.elements.get('zoom-in').emit('click');h.elements.get('zoom-in').emit('click');
 h.pointer('pointerdown',400,300);h.pointer('pointermove',430,320);h.pointer('pointerup',430,320);h.render(0);
 const zoomed=h.elements.get('zoom').textContent,hero=h.playerDraw().slice(5,7);assert.notEqual(zoomed,fitHome);
 sockets[0].frame(frameOf(home,12));h.render(0);sockets[0].frame(frameOf(home,13));h.render(0);
 assert.equal(h.elements.get('zoom').textContent,zoomed);assert.deepEqual(h.playerDraw().slice(5,7),hero);
 const range=spriteDraw(h,'machine').slice(5,7);
 sockets[0].close();h.reconnect();const current=sockets[1];current.open();current.frame(frameOf(home,14,s=>{s.sessionEpoch='fixture_b';}));h.render(0);
 assert.equal(h.elements.get('zoom').textContent,zoomed);assert.deepEqual(spriteDraw(h,'machine').slice(5,7),range);
 current.frame(frameOf(td,15,s=>{s.sessionEpoch='fixture_b';}));h.render(0);
 const fresh=await live();fresh.sockets[0].frame(frameOf(td,15,s=>{s.sessionEpoch='fixture_b';}));fresh.h.render(0);
 assert.equal(h.elements.get('zoom').textContent,fresh.h.elements.get('zoom').textContent);assert.notEqual(h.elements.get('zoom').textContent,zoomed);
 assert.deepEqual(spriteDraw(h,'frost').slice(5,7),spriteDraw(fresh.h,'frost').slice(5,7));
 current.frame(frameOf(td,16,s=>{s.sessionEpoch='fixture_b';}));h.render(0);
 assert.equal(h.elements.get('zoom').textContent,fresh.h.elements.get('zoom').textContent);assert.deepEqual(spriteDraw(h,'frost').slice(5,7),spriteDraw(fresh.h,'frost').slice(5,7));
});

test('pan is bounded so the map stays reachable',async()=>{
 const {h,sockets}=await live({rulers:true});sockets[0].frame(frameOf(home,11));h.render(0);
 // Map corners come from two fixed sprite centres (the sentry and the bag), not from the renderer's clamp.
 const reachable=()=>{const {S,x0,y0}=homeScreen(h);const right=x0+home.map.width*S,bottom=y0+home.map.height*S;const ox=Math.min(right,900)-Math.max(x0,30),oy=Math.min(bottom,650)-Math.max(y0,30);assert.ok(ox>=40-1e-6,'x overlap '+ox);assert.ok(oy>=40-1e-6,'y overlap '+oy);};
 h.pointer('pointerdown',400,300);h.pointer('pointermove',5400,5300);h.pointer('pointerup',5400,5300);h.render(0);reachable();
 h.pointer('pointerdown',400,300);h.pointer('pointermove',-9600,-9700);h.pointer('pointerup',-9600,-9700);h.render(0);reachable();
});

test('follow centres at the click, before the next frame',async()=>{
 const {h,sockets}=await live();sockets[0].frame(frameOf(home,11));h.render(0);
 // Pan away from centre first so a stale camera cannot coincide with the centred one.
 h.pointer('pointerdown',400,300);h.pointer('pointermove',600,300);h.pointer('pointerup',600,300);h.render(0);
 h.elements.get('roster').children[0].emit('click');h.elements.get('follow').emit('click');
 // No render between the click and the key: the hero must already sit at canvas centre (450,325) when the 40px pan applies.
 h.canvasKey('ArrowLeft');h.render(0);
 const c=h.playerDraw();assert.ok(near(c[5]+c[7]/2,490)&&near(c[6]+c[8]/2,325));
});

// 8.4 A7: map readability and weapon effects in the served renderer.
const fillRects=(h,colour)=>h.ops.map((o,i)=>[o,i]).filter(([o,i])=>o[0]==='fillRect'&&h.states[i].fillStyle===colour);
const strokesOf=(h,colour)=>h.ops.filter((o,i)=>o[0]==='stroke'&&h.states[i].strokeStyle===colour).length;
const boxOverlap=(a,b)=>a[1]<b[1]+b[3]&&b[1]<a[1]+a[3]&&a[2]<b[2]+b[4]&&b[2]<a[2]+a[4];
test('V-2: actors in one cell get a “×N” plate and are spread inside the cell',async()=>{
 const {h,sockets}=await live();sockets[0].frame(frameOf(home,11,s=>{const hero=s.players.find(p=>p.id==='p_hero');s.players.find(p=>p.id==='p_medic').position={...hero.position};}));h.render(0);
 assert.ok(h.labels.some(l=>l[0]==='×2'),'stack count plate');
 const {S,x0,y0}=homeScreen(h),hero=centreOf(h.playerDraw()),medic=centreOf(spriteDraw(h,'medic')),cell={x:x0+12*S,y:y0+13*S};
 assert.ok(Math.hypot(hero.x-medic.x,hero.y-medic.y)>S*.3,'the two sprites no longer sit on one point');
 for(const p of [hero,medic])assert.ok(p.x>cell.x&&p.x<cell.x+S&&p.y>cell.y&&p.y<cell.y+S,'spread stays inside the cell');
 sockets[0].frame(frameOf(home,12));h.render(200);assert.ok(!h.labels.some(l=>String(l[0]).startsWith('×')),'no plate without a stack');
});
test('V-1/V-8: all health bars come before every name; name plates never overlap; equal cut names stay distinct',async()=>{
 const {h,sockets}=await live();sockets[0].frame(frameOf(home,11,s=>{const hero=s.players.find(p=>p.id==='p_hero');const w=s.players.find(p=>p.id==='p_wounded');w.lifeState='alive';w.hp=w.maxHp;w.bleedRemainingGameMs=null;
  s.players.find(p=>p.id==='p_medic').position={x:hero.position.x+1,y:hero.position.y};w.position={x:hero.position.x+.5,y:hero.position.y+1};hero.name='Тестовый герой 01';s.players.find(p=>p.id==='p_medic').name='Тестовый герой 02';}));h.render(0);
 const plates=fillRects(h,'#15110EDF').filter(([o])=>o[4]===18).map(([o])=>o);assert.ok(plates.length>=3);
 for(const [i,a] of plates.entries())for(const b of plates.slice(i+1))assert.equal(boxOverlap(a,b),false,'plates '+a+' / '+b);
 const lastBar=Math.max(...fillRects(h,'#B4DEA4').map(([,i])=>i)),firstName=h.ops.findIndex(o=>o[0]==='fillText'&&['Тестовый гер…01','Тестовый гер…02','Саша'].includes(o[1]));
 assert.ok(firstName>lastBar,'every health bar is drawn before the first name');
 for(const name of ['Тестовый гер…01','Тестовый гер…02','Саша'])assert.ok(h.labels.some(l=>l[0]===name),name);
});
test('V-5: column ruler labels (two-letter after Я) are spaced by their measured width',async()=>{
 // 650 px wide: about 16.7 px per column, narrower than a two-letter label.
 const {h,sockets}=await live({initialSize:{width:650,height:650},rulers:true,contain:true});sockets[0].frame(frameOf(td,11));h.render(0);
 const ruler=h.labels.filter(l=>l[2]===20).sort((a,b)=>a[1]-b[1]);assert.ok(ruler.some(l=>[...String(l[0])].length===2),'two-letter columns are labelled');
 for(let i=1;i<ruler.length;i++){const a=ruler[i-1],b=ruler[i];assert.ok(b[1]-a[1]>=(String(a[0]).length+String(b[0]).length)*7/2+4-1e-9,a[0]+' / '+b[0]);}
});
test('V-6/R-1/R-2: pistol, shotgun, rifle, machine gun, spikes and trap draw distinguishable effects; the hero turns to aim',async()=>{
 const {h,sockets}=await live();let seq=11,at=0;sockets[0].frame(frameOf(td,seq));h.render(0);
 const fire=(make)=>{seq+=3;at+=1000;h.setTime(at);sockets[0].frame(frameOf(td,seq,s=>{s.events=[make(s)].map(e=>({id:'fx_'+seq,gameMs:s.gameMs,wallMs:s.serverWallMs,mapId:s.map.id,phaseId:s.run.phaseId,kind:'shot',amount:0,style:null,...e}));}));h.render(at+200);};
 const heroShot=text=>s=>{const hero=s.players.find(p=>p.id==='p_hero');return {sourceId:hero.id,targetId:s.enemies[0].id,position:{...hero.position},text};};
 const towerShot=kind=>s=>{const t=s.towers.find(x=>x.kind===kind);return {sourceId:t.id,targetId:s.enemies[1].id,position:{x:t.cell.x+.5,y:t.cell.y+.5},text:'shot'};};
 fire(heroShot('pistol'));const pistol=strokesOf(h,'#F2E6CC');assert.ok(pistol>0);assert.equal(strokesOf(h,'#F2D49B'),0);assert.ok(h.ops.some(o=>o[0]==='rotate'),'the hero sprite turns to its target');
 fire(heroShot('shotgun'));assert.equal(strokesOf(h,'#F2D49B'),3,'a fan of three pellets');
 fire(heroShot('rifle'));assert.ok(strokesOf(h,'#FFF6DE')>=1,'a long thin rifle line');assert.ok(h.ops.some((o,i)=>o[0]==='stroke'&&h.states[i].strokeStyle==='#FFF6DE'&&h.states[i].lineWidth===1));
 fire(towerShot('machinegun'));assert.ok(strokesOf(h,'#F2C46B')>=1,'machine-gun tracers');
 const lineFrom=(h,kind)=>{const t=td.towers.find(x=>x.kind===kind),g=geometry(h,tdHeroPosition),x=g.x0+(t.cell.x+.5)*g.scale,y=g.y0+(t.cell.y+.5)*g.scale;return h.ops.some(o=>o[0]==='moveTo'&&Math.abs(o[1]-x)<1e-6&&Math.abs(o[2]-y)<1e-6);};
 fire(towerShot('spikes'));assert.ok(h.ops.some((o,i)=>o[0]==='fill'&&h.states[i].fillStyle==='#E4DDCB'),'spikes pop on the target cell');assert.equal(lineFrom(h,'spikes'),false,'spikes draw no shot line');
 fire(towerShot('trap'));assert.ok(arcs(h,'#E9B85A').length>=2,'trap jaws close on the target');assert.equal(lineFrom(h,'trap'),false,'the trap draws no shot line');
});
// run25: the home town.
const nonPlayerBars=h=>h.ops.filter((o,i)=>o[0]==='fillRect'&&o[4]===3&&h.states[i].fillStyle==='#15110E').length;
test('run25: structures show a health bar only when damaged; heroes and enemies always',async()=>{
 const {h,sockets}=await live();let seq=11;sockets[0].frame(frameOf(home,seq,s=>{s.forts.forEach(f=>{f.hp=f.maxHp;});}));h.render(0);
 assert.equal(nonPlayerBars(h),0,'intact walls, core and forts have no bar');assert.equal(h.ops.filter((o,i)=>o[0]==='fillRect'&&o[4]===4&&h.states[i].fillStyle==='#15110E').length,3,'every visible hero keeps a bar');
 sockets[0].frame(frameOf(home,++seq,s=>{s.walls[2].hp=10;s.walls[5].hp=0;s.walls[9].hp=s.walls[9].maxHp-1;s.core.hp=1;}));h.render(0);assert.equal(nonPlayerBars(h),4+2,'three damaged segments, the core and both damaged forts');
 sockets[0].frame(frameOf(home,++seq,s=>{s.forts=[];s.enemies=[{...td.enemies[0],id:'enemy_town',position:{x:20.5,y:12.5},hp:40,maxHp:40}];}));h.render(0);assert.equal(nonPlayerBars(h),1,'an enemy at full hp keeps its bar');
});
test('run25: town station labels sit at the centre of their areas; the core is selected on its whole citadel',async()=>{
 const {h,sockets}=await live();sockets[0].frame(frameOf(home,11));h.render(0);const {S,x0,y0}=homeScreen(h);
 for(const st of home.map.stations){const a=st.area,label=h.labels.find(l=>l[0]===({range:'Тир',endurance:'Лагерь',medicine:'Госпиталь',ore:'Рудник',shop:'Лавка'})[st.kind]);assert.ok(label,st.kind);assert.ok(Math.abs(label[1]-(x0+(a.x+a.width/2)*S))<1,st.kind+' centred on its area');}
 const core=home.map.layout.core;for(const c of [{x:core.x,y:core.y},{x:core.x+core.width-1,y:core.y+core.height-1}])assert.ok(pick(home,homePositions,c.x+.5,c.y+.5,S).some(hit=>hit.kind==='core'),'core cell '+c.x+','+c.y);
 h.pointer('pointerdown',x0+(core.x+.5)*S,y0+(core.y+.5)*S);h.pointer('pointerup',x0+(core.x+.5)*S,y0+(core.y+.5)*S);h.render(0);
 assert.ok(h.ops.some((o,i)=>o[0]==='strokeRect'&&h.states[i].strokeStyle==='#E9B85A'&&near(o[1],x0+core.x*S)&&near(o[3],core.width*S)&&near(o[4],core.height*S)),'the selection outlines the citadel');
});
test('run25: the static town layer is painted once per map and cell-size bucket into an offscreen canvas and blitted every frame',async()=>{
 const {h,sockets}=await live();const paints=[];const create=h.document.createElement;
 h.document.createElement=tag=>{if(tag!=='canvas')return create(tag);const ops=[];const ctx=new Proxy({},{get:(t,k)=>k in t?t[k]:(...a)=>{ops.push(k);return k==='createLinearGradient'||k==='createRadialGradient'?{addColorStop(){}}:undefined;},set:(t,k,v)=>{t[k]=v;return true;}});const canvas={width:0,height:0,getContext:()=>ctx,kind:'town',ops};paints.push(canvas);return canvas;};
 sockets[0].frame(frameOf(home,11));h.render(0);h.render(16);sockets[0].frame(frameOf(home,12));h.render(32);
 assert.equal(paints.length,1,'one offscreen paint for three frames of the same map');assert.ok(paints[0].ops.length>1000,'the town is painted into it');
 assert.equal(paints[0].width%home.map.width,0);assert.equal(paints[0].width/home.map.width,paints[0].height/home.map.height);
 assert.ok(h.draws.some(d=>d[0].kind==='town'),'the frame blits the cached town');assert.ok(!h.draws.some(d=>d[0].kind==='terrain'),'no per-cell tiles on the screen');
 for(let i=0;i<6;i++)h.elements.get('zoom-in').emit('click');h.render(48);assert.equal(paints.length,2,'a new size bucket repaints once');
 sockets[0].frame(frameOf(td,13));h.render(64);assert.equal(paints.length,2,'TD maps keep the classic per-cell tiles');assert.ok(h.draws.some(d=>d[0].kind==='terrain'));
});
test('watchtower: the occupant climbs in (small, at the tower centre, not picked), the range is the occupant range ×1.5, an empty one previews the owner range, and the watchtower image fills the tower square',async()=>{
 const cell=td.map.buildable.find(c=>!td.towers.some(t=>t.cell.x===c.x&&t.cell.y===c.y));
 const watch={...td.towers[0],id:'tower_watch',kind:'watchtower',cell,level:1,range:0,damage:0,intervalGameMs:1000,constructionRemainingGameMs:null,upgradeRemainingGameMs:null,effects:[],nextUpgrade:null,occupantId:'p_hero'};
 const s=structuredClone(td);s.towers=[...s.towers,watch];s.seq=td.seq+1;
 const centre={x:cell.x+.5,y:cell.y+.5};
 const objects=sceneObjects(s,tdPositions),seated=objects.find(o=>o.ref?.kind==='player'&&o.ref.id==='p_hero');
 assert.ok(seated,'the occupant is drawn');assert.equal(seated.layer,'actor');assert.deepEqual(seated.center,centre);
 assert.equal(seated.seated,true);assert.equal(seated.label,null);assert.equal(seated.hp,null);assert.equal(seated.range,s.players.find(p=>p.id==='p_hero').combat.rangeCells*1.5);
 assert.equal(objects.find(o=>o.ref?.id==='tower_watch').range,s.players.find(p=>p.id==='p_hero').combat.rangeCells*1.5);
 assert.deepEqual(selectionCenter(s,tdPositions,{kind:'player',id:'p_hero'}),centre);
 const hits=pick(s,tdPositions,centre.x,centre.y,30);
 assert.ok(!hits.some(hit=>hit.kind==='player'&&hit.id==='p_hero'),'the climbed-in hero is not picked');assert.ok(hits.some(hit=>hit.kind==='tower'&&hit.id==='tower_watch'),'the tower cell selects the tower');
 const empty=structuredClone(s);delete empty.towers.at(-1).occupantId;empty.towers.at(-1).ownerId='p_hero';
 const preview=sceneObjects(empty,tdPositions).find(o=>o.ref?.id==='tower_watch');
 assert.equal(preview.range,s.players.find(p=>p.id==='p_hero').combat.rangeCells*1.5,'an empty watchtower previews the owner range');assert.equal(preview.rangePreview,true);
 const orphan=structuredClone(empty);orphan.towers.at(-1).ownerId='p_nobody';
 const none=sceneObjects(orphan,tdPositions).find(o=>o.ref?.id==='tower_watch');assert.equal(none.range,null,'no owner on the map, no ring');assert.equal(none.rangePreview,false);
test('TD: a tower on a cell is the first pick even when a walking hero stands on it',()=>{
 const tower=td.towers[0],centre={x:tower.cell.x+.5,y:tower.cell.y+.5};
 const positions=new Map(tdPositions);positions.set('p_hero',centre);
 const hits=pick(td,positions,centre.x,centre.y,30);
 const heroAt=hits.findIndex(hit=>hit.kind==='player'&&hit.id==='p_hero');assert.ok(heroAt>=0,'the hero standing on the tower is still among the hits');
 assert.equal(hits[0].kind,'tower');assert.equal(hits[0].id,tower.id,'the tower is the first hit, ahead of the hero');
});
 const {h,sockets}=await live();sockets[0].frame(td);h.render(0);const g=geometry(h,tdHeroPosition);
 sockets[0].frame(s);h.render(0);
 const image=h.draws.find(d=>d[0].url==='/art/watchtower.png');assert.ok(image,'the watchtower image is drawn');
 assert.ok(Math.abs(image[1]+image[3]/2-(g.x0+(cell.x+.5)*g.scale))<1e-6);assert.ok(Math.abs(image[2]+image[4]/2-(g.y0+(cell.y+.5)*g.scale))<1e-6);
 assert.equal(image[3],image[4]);
});
test('manifest extraSprites is optional: the shipped manifest and one without it both validate',()=>{
 const without=structuredClone(manifest);delete without.extraSprites;
 assert.doesNotThrow(()=>validateManifest(without));assert.doesNotThrow(()=>validateManifest(structuredClone(manifest)));
 assert.equal(manifest.extraSprites.watchtower.url,'/art/watchtower.png');
});
// Level-3 spikes bleed and level-3 mortar echo (f769d2f mechanics made visible).
const BLEED='#C2362B';
const fillsOf=(h,colour)=>h.ops.filter((o,i)=>o[0]==='fill'&&h.states[i].fillStyle===colour).length;
test('a bleeding enemy carries the bleed in its scene object and shows three dark-red drops at its lower edge, apart from the slow and burn rings',async()=>{
 const bleeding=s=>{s.enemies.find(e=>e.kind==='runner').effects.push({kind:'bleed',magnitude:5,remainingGameMs:3599000});};
 const s=frameOf(td,11,bleeding),objects=sceneObjects(s,tdPositions),runner=objects.find(o=>o.ref?.id==='enemy_runner');
 assert.deepEqual([...runner.effects].sort(),['bleed','slow'],'the scene passes the bleed through with the slow');
 assert.deepEqual(objects.find(o=>o.ref?.id==='enemy_fighter').effects,[]);
 const {h,sockets}=await live();sockets[0].frame(frameOf(td,11));h.render(0);
 assert.equal(fillsOf(h,BLEED),0,'no drops without a bleed');
 sockets[0].frame(frameOf(td,12,bleeding));h.render(200);
 assert.equal(fillsOf(h,BLEED),3,'three drops');
 const g=geometry(h,tdHeroPosition),pos=td.enemies.find(e=>e.kind==='runner').position,px=g.x0+pos.x*g.scale,py=g.y0+pos.y*g.scale;
 const drops=h.ops.map((o,i)=>[o,i]).filter(([o,i])=>o[0]==='arc'&&h.ops.slice(i+1).find(x=>x[0]==='fill'||x[0]==='beginPath')?.[0]==='fill'&&h.states[h.ops.slice(i+1).findIndex(x=>x[0]==='fill')+i+1].fillStyle===BLEED).map(([o])=>o);
 assert.equal(drops.length,3);
 for(const d of drops){assert.ok(d[2]>py,'below the enemy centre');assert.ok(Math.abs(d[1]-px)<g.scale*.5,'under the enemy');}
 assert.ok(arcs(h,'#93D8E9').length>=1,'the slow ring is still drawn');
});
test('a mortar echo marks the real blast radius while it waits and bursts bigger than a shell when it lands',async()=>{
 const {h,sockets}=await live();sockets[0].frame(frameOf(td,11));h.render(0);
 const at={x:8.5,y:6.5},G=td.gameMs+50,echo=s=>({id:'fx_echo',gameMs:G,wallMs:s.serverWallMs,mapId:s.map.id,phaseId:s.run.phaseId,kind:'shot',sourceId:s.towers[0].id,targetId:null,position:{...at},amount:null,text:'Мортира: второй взрыв через секунду.',style:'tower-shot',shot:{style:'mortar',impactGameMs:G+1000,aims:[],blast:{at:{...at},radiusCells:2.75}}});
 h.setTime(1000);sockets[0].frame(frameOf(td,12,s=>{s.gameMs=G;s.events=[echo(s)];}));h.render(1200);
 const g=geometry(h,tdHeroPosition),R=2.75*g.scale,cx=g.x0+at.x*g.scale,cy=g.y0+at.y*g.scale,on=o=>near(o[1],cx)&&near(o[2],cy);
 assert.ok(arcs(h,'#F28C58').some(o=>on(o)&&near(o[3],R)),'a dashed telegraph ring at the 2.75-cell radius');
 assert.ok(h.ops.some(o=>o[0]==='setLineDash'&&o[1].length>0),'the telegraph edge is dashed');
 assert.ok(h.ops.some((o,i)=>o[0]==='fill'&&h.states[i].fillStyle==='#F28C58'&&h.states[i].globalAlpha<.2),'with a faint disc');
 h.setTime(2200);sockets[0].frame(frameOf(td,17,s=>{s.gameMs=G+1100;s.events=[echo(s)];}));h.render(2400);
 const burst=arcs(h,'#F28C58').filter(on).map(o=>o[3]);
 assert.ok(burst.length>=1,'the burst ring is drawn on the blast point');
 assert.ok(Math.max(...burst)>1.1*g.scale,'bigger than a shell burst (1.1 cells at its widest)');
 assert.ok(h.ops.some((o,i)=>o[0]==='fill'&&h.states[i].fillStyle==='#FFF6DE'),'a bright core flash');
 h.setTime(3200);sockets[0].frame(frameOf(td,22,s=>{s.gameMs=G+1000+500;s.events=[echo(s)];}));h.render(3400);
 assert.equal(arcs(h,'#F28C58').filter(on).length,0,'gone after the burst');
});
// A tesla bolt: the bright core of each segment is one path; its last point is where that segment ends.
const boltPaths=h=>{const paths=[];let cur=[];h.ops.forEach((o,i)=>{if(o[0]==='beginPath')cur=[];else if(o[0]==='moveTo'||o[0]==='lineTo')cur.push([o[1],o[2]]);else if(o[0]==='stroke'&&h.states[i].strokeStyle==='#C9A8FF')paths.push(cur);});return paths;};
test('a tesla bolt jumps on from the primary to each chained enemy',async()=>{
 const {h,sockets}=await live();sockets[0].frame(frameOf(td,11));h.render(0);
 const A=td.enemies[0],B=td.enemies[1]??{...structuredClone(td.enemies[0]),id:'enemy_chain_b',position:{x:td.enemies[0].position.x+2,y:td.enemies[0].position.y}};
 const tower=td.towers[0],centre={x:tower.cell.x+.5,y:tower.cell.y+.5},G=Math.ceil(td.gameMs/50)*50+50;
 const bolt=s=>({id:'fx_bolt',gameMs:G,wallMs:s.serverWallMs,mapId:s.map.id,phaseId:s.run.phaseId,kind:'shot',sourceId:s.towers[0].id,targetId:A.id,position:{...centre},amount:null,text:'Башня выстрелила.',style:'tower-shot',shot:{style:'arc',impactGameMs:G+300,aims:[{id:A.id,position:{...A.position}},{id:B.id,position:{...B.position}}]}});
 const withB=s=>{if(!td.enemies[1])s.enemies.push(structuredClone(B));};
 // The shot is admitted at G; a snapshot 120 ms later (40 % of its 300 ms) shows the first hop under way.
 h.setTime(1000);sockets[0].frame(frameOf(td,12,s=>{s.gameMs=G;withB(s);s.events=[bolt(s)];}));h.render(1000);
 sockets[0].frame(frameOf(td,13,s=>{s.gameMs=G+120;withB(s);s.events=[bolt(s)];}));h.render(1100);
 const g=geometry(h,tdHeroPosition),screen=p=>({x:g.x0+p.x*g.scale,y:g.y0+p.y*g.scale}),ends=boltPaths(h).map(p=>p[p.length-1]);
 const struck=p=>{const q=screen(p);return ends.some(e=>Math.abs(e[0]-q.x)<g.scale*.05&&Math.abs(e[1]-q.y)<g.scale*.05);};
 assert.ok(struck(A.position),'the bolt reaches the primary');
 assert.ok(struck(B.position),'the bolt jumps on from the primary to the chained enemy');
});

// Mouse pointer events carry pointerType, button and buttons, which the shared pointer helper does not send.
const mouse=(h,type,x,y,buttons=1,button=0)=>h.canvas.emit(type,{clientX:x,clientY:y,pointerId:1,pointerType:'mouse',button,buttons});
const heroAt=h=>{const d=h.playerDraw();return [d[5],d[6]];};
const heroCentre=h=>{const g=homeGeometry(h);return [g.x0+12.5*g.scale,g.y0+13.5*g.scale];};

test('a left-button mouse drag pans, and a move with no button held ends the pan',async()=>{
 const {h,sockets}=await live();sockets[0].frame(home);h.render(0);zoomTo(h,150);h.render(0);
 const before=heroAt(h);
 mouse(h,'pointerdown',400,300);mouse(h,'pointermove',430,320);h.render(16);
 const panned=heroAt(h);assert.notDeepEqual(panned,before,'the drag moves the camera');
 mouse(h,'pointermove',460,340,0);h.render(32);const ended=heroAt(h);
 mouse(h,'pointermove',520,400);h.render(48);
 assert.deepEqual(heroAt(h),ended,'moves after the buttonless move do not pan');
});

test('a right-button press does not pan the map',async()=>{
 const {h,sockets}=await live();sockets[0].frame(home);h.render(0);zoomTo(h,150);h.render(0);
 const before=heroAt(h);
 mouse(h,'pointerdown',400,300,2,2);mouse(h,'pointermove',430,320,2,2);mouse(h,'pointermove',460,340,2,2);mouse(h,'pointerup',460,340,0,2);h.render(16);
 assert.deepEqual(heroAt(h),before);
});

test('pointercancel ends a pan and a press that is cancelled does not select the hero',async()=>{
 const {h,sockets}=await live();sockets[0].frame(home);h.render(0);zoomTo(h,150);h.render(0);
 const [hx,hy]=heroCentre(h);
 mouse(h,'pointerdown',hx,hy);mouse(h,'pointerup',hx,hy,0);h.render(16);
 assert.equal(h.elements.get('inspection-panel').classList.contains('is-empty'),false,'control: a click on the hero selects it');
 const cancelled=await live();cancelled.sockets[0].frame(home);cancelled.h.render(0);zoomTo(cancelled.h,150);cancelled.h.render(0);
 const [cx,cy]=heroCentre(cancelled.h);
 cancelled.h.canvasKey('Escape');mouse(cancelled.h,'pointerdown',cx,cy);mouse(cancelled.h,'pointercancel',cx,cy,0);cancelled.h.render(16);
 assert.equal(cancelled.h.elements.get('inspection-panel').classList.contains('is-empty'),true,'a cancelled press selects nothing');
 const pan=await live();pan.sockets[0].frame(home);pan.h.render(0);zoomTo(pan.h,150);pan.h.render(0);
 const before=heroAt(pan.h);
 mouse(pan.h,'pointerdown',400,300);mouse(pan.h,'pointermove',430,320);mouse(pan.h,'pointercancel',430,320,0);pan.h.render(16);
 const ended=heroAt(pan.h);assert.notDeepEqual(ended,before,'the pan moved before the cancel');
 mouse(pan.h,'pointermove',520,400);pan.h.render(32);assert.deepEqual(heroAt(pan.h),ended,'moves after the cancel do not pan');
});

test('a lost pointer capture ends a pan',async()=>{
 const {h,sockets}=await live();sockets[0].frame(home);h.render(0);zoomTo(h,150);h.render(0);
 const before=heroAt(h);
 mouse(h,'pointerdown',400,300);mouse(h,'pointermove',430,320);h.render(16);
 const panned=heroAt(h);assert.notDeepEqual(panned,before);
 h.canvas.emit('lostpointercapture',{clientX:430,clientY:320,pointerId:1});
 mouse(h,'pointermove',520,400);h.render(32);
 assert.deepEqual(heroAt(h),panned,'moves after the lost capture do not pan');
});

// The renderer is built on a stub canvas and window, so the context menu and the touch timer can be driven without a browser.
function stubBrowser(extra={}){const previous={window:globalThis.window,ResizeObserver:globalThis.ResizeObserver};globalThis.window={devicePixelRatio:1,addEventListener(){},matchMedia:()=>({matches:false,addEventListener(){}}),...extra};globalThis.ResizeObserver=class{observe(){}};return ()=>{globalThis.window=previous.window;globalThis.ResizeObserver=previous.ResizeObserver;};}
const stubCanvas=listeners=>({getContext:()=>({}),addEventListener(type,fn){listeners.set(type,fn);},getBoundingClientRect:()=>({left:10,top:20,width:900,height:650}),setPointerCapture(){},focus(){},style:{}});
test('a right click on the map is suppressed and reports its point to the menu; the context-menu key reports no point',async()=>{
 const {Renderer}=await moduleAt('web/renderer.ts');const restore=stubBrowser();
 try{
  const listeners=new Map(),r=new Renderer(stubCanvas(listeners),()=>{},()=>{},()=>{});const calls=[];r.menuRequested=(x,y)=>calls.push([x,y]);r.width=900;r.height=650;r.update(home,new Map());r.fit();
  let prevented=0;listeners.get('contextmenu')({clientX:130,clientY:100,preventDefault(){prevented++;}});
  assert.equal(prevented,1,'the browser menu is suppressed on the map');assert.deepEqual(calls,[[120,80]],'the menu opens at the cursor, in canvas pixels');
  let keyPrevented=0;listeners.get('keydown')({key:'ContextMenu',preventDefault(){keyPrevented++;}});
  assert.equal(keyPrevented,1);assert.deepEqual(calls[1],[null,null],'the menu key opens the menu without a point');
 }finally{restore();}
});
test('a touch long press opens the menu once at its point; a move past 8 px or a second finger cancels the timer',async()=>{
 const {Renderer}=await moduleAt('web/renderer.ts');const timers=[];
 const restore=stubBrowser({setTimeout:fn=>{timers.push(fn);return timers.length;},clearTimeout:id=>{timers[id-1]=null;}});
 try{
  const listeners=new Map(),r=new Renderer(stubCanvas(listeners),()=>{},()=>{},()=>{});const calls=[];r.menuRequested=(x,y)=>calls.push([x,y]);r.width=900;r.height=650;r.update(home,new Map());r.fit();
  const down=(id,x,y)=>listeners.get('pointerdown')({pointerId:id,pointerType:'touch',button:0,buttons:1,clientX:x,clientY:y,preventDefault(){}});
  const move=(id,x,y)=>listeners.get('pointermove')({pointerId:id,pointerType:'touch',buttons:1,clientX:x,clientY:y});
  const up=(id,x,y)=>listeners.get('pointerup')({pointerId:id,pointerType:'touch',buttons:0,clientX:x,clientY:y,shiftKey:false});
  down(1,130,100);assert.notEqual(timers[0],null,'a press starts the long-press timer');
  timers[0]();assert.deepEqual(calls,[[120,80]],'the timer opens the menu at the press point');
  up(1,130,100);assert.deepEqual(calls,[[120,80]],'the release after a long press opens nothing more');
  down(2,200,200);move(2,230,200);assert.equal(timers[1],null,'a move past 8 px cancels the timer');up(2,230,200);
  down(3,300,300);down(4,400,300);assert.equal(timers[2],null,'a second finger cancels the timer');
  assert.deepEqual(calls,[[120,80]],'no menu from the cancelled presses');
 }finally{restore();}
});
test('a right click with the context menu on the map does not pan the camera',async()=>{
 const {h,sockets}=await live();sockets[0].frame(home);h.render(0);zoomTo(h,150);h.render(0);
 const before=heroAt(h);let prevented=0;
 mouse(h,'pointerdown',400,300,2,2);mouse(h,'pointermove',430,320,2,2);
 h.canvas.emit('contextmenu',{clientX:430,clientY:320,preventDefault(){prevented++;}});
 mouse(h,'pointermove',460,340,2,2);mouse(h,'pointerup',460,340,0,2);h.render(16);
 assert.equal(prevented,1,'the browser menu is suppressed');assert.deepEqual(heroAt(h),before,'the right button moves nothing');
});

test('a mouse pointerdown prevents the native default and clears the text selection, but not for the right button',async()=>{
 const {h,sockets}=await live();sockets[0].frame(home);h.render(0);
 let prevented=0,cleared=0;h.window.getSelection=()=>({removeAllRanges(){cleared++;}});
 h.canvas.emit('pointerdown',{clientX:400,clientY:300,pointerId:1,pointerType:'mouse',button:0,buttons:1,preventDefault(){prevented++;}});
 assert.equal(prevented,1);assert.equal(cleared,1);
 h.canvas.emit('pointerdown',{clientX:400,clientY:300,pointerId:2,pointerType:'mouse',button:2,buttons:2,preventDefault(){prevented++;}});
 assert.equal(prevented,1);assert.equal(cleared,1);
});

test('a tinted sprite is cached at device pixels, so a 2x screen draws from a 2x copy',async()=>{
 const {h,sockets}=await live();
 const createElement=h.document.createElement;
 h.document.createElement=tag=>tag!=='canvas'?createElement(tag):{tagName:'CANVAS',width:0,height:0,getContext:()=>({drawImage(){},fillRect(){}})};
 h.window.devicePixelRatio=2;h.resize(900,650);
 sockets[0].frame(frameOf(td,11,s=>{s.enemies.push({...s.enemies[0],id:'enemy_gnat-swarm',kind:'gnat-swarm'});}));h.render(1);
 const tinted=h.draws.filter(d=>d[0].tagName==='CANVAS');
 assert.ok(tinted.length>0,'the td enemies draw tinted copies');
 for(const d of tinted)assert.equal(d[0].width,Math.round(d[7]*2));
});
// Layout B renderer: the selection's on-screen box, the tower ghost ring and the numbered mass marks, drawn on a recording context.
test('anchorBox is null without a selection and is the selected cell square on the map; the ghost draws its range ring; mass marks are numbered',async()=>{
 if(globalThis.window===undefined)globalThis.window={devicePixelRatio:1,addEventListener(){},matchMedia:()=>({matches:false,addEventListener(){}})};
 if(globalThis.ResizeObserver===undefined)globalThis.ResizeObserver=class{observe(){}};
 const {Renderer}=await moduleAt('web/renderer.ts');
 const calls=[];const ctx=new Proxy({measureText:()=>({width:10})},{get(target,key){if(key in target)return target[key];return (...args)=>{calls.push([key,...args]);};}});
 const canvas={getContext:()=>ctx,addEventListener(){},getBoundingClientRect:()=>({left:0,top:0,width:900,height:650}),setPointerCapture(){},focus(){},style:{}};
 const r=new Renderer(canvas,()=>{},()=>{},()=>{});
 r.width=900;r.height=650;r.update(td,new Map());r.fit();
 assert.equal(r.anchorBox(),null,'no selection, no box');
 r.selection={kind:'cell',cell:{x:3,y:4}};
 if(r.scale<14)r.zoom(14/r.scale+.01);
 const S=r.scale,box=r.anchorBox();
 assert.ok(box&&box.size>0,'a selected cell has a box');assert.equal(box.size,S);
 assert.ok(Math.abs(box.x-(r.x+3*S))<1e-9&&Math.abs(box.y-(r.y+4*S))<1e-9,'the box is the cell square in canvas pixels');
 r.selection=null;assert.equal(r.anchorBox(),null,'a cleared selection has no box');
 const ring=()=>calls.filter(([k,,,rad])=>k==='arc'&&Math.abs(rad-5*S)<1e-9).length;
 r.ghost={cell:{x:3,y:4},kind:'frost',rangeCells:5};calls.length=0;r.draw();
 assert.equal(ring(),1,'the ghost draws its range ring once');
 r.ghost=null;calls.length=0;r.draw();assert.equal(ring(),0,'no ghost, no ring');
 r.marks={cells:[{x:1,y:1},{x:2,y:1}],anchor:null};calls.length=0;r.draw();
 assert.ok(calls.some(([k,t])=>k==='fillText'&&t==='1'),'the first marked cell is numbered 1');assert.ok(calls.some(([k,t])=>k==='fillText'&&t==='2'),'the second is numbered 2');
});
// The build plan is drawn as faded buildings under a yellow wash, with or without mass mode; no plan, no wash.
test('the build plan draws a yellow wash on every planned cell, also when no mass marks are set',async()=>{
 if(globalThis.window===undefined)globalThis.window={devicePixelRatio:1,addEventListener(){},matchMedia:()=>({matches:false,addEventListener(){}})};
 if(globalThis.ResizeObserver===undefined)globalThis.ResizeObserver=class{observe(){}};
 const {Renderer}=await moduleAt('web/renderer.ts');
 const calls=[];const ctx=new Proxy({measureText:()=>({width:10})},{get(target,key){if(key in target)return target[key];return (...args)=>{calls.push([key,...args]);};}});
 const canvas={getContext:()=>ctx,addEventListener(){},getBoundingClientRect:()=>({left:0,top:0,width:900,height:650}),setPointerCapture(){},focus(){},style:{}};
 const r=new Renderer(canvas,()=>{},()=>{},()=>{});
 r.width=900;r.height=650;r.update(td,new Map());r.fit();
 const S=r.scale,washAt=c=>calls.some(([k,x,y,w])=>k==='fillRect'&&Math.abs(x-(r.x+c.x*S))<1e-9&&Math.abs(y-(r.y+c.y*S))<1e-9&&Math.abs(w-S)<1e-9);
 const count=()=>calls.filter(([k,,,w])=>k==='fillRect'&&w===S).length;
 calls.length=0;r.draw();const plain=count();
 r.plan=[{type:'build-tower',kind:'frost',cell:{x:1,y:1}},{type:'build-fort',kind:'barricade',cell:{x:2,y:1}},{type:'build-fort',kind:'sentry',cell:{x:3,y:1}}];
 calls.length=0;r.draw();
 for(const c of [{x:1,y:1},{x:2,y:1},{x:3,y:1}])assert.ok(washAt(c),'a planned cell gets the wash: '+c.x+','+c.y);
 assert.ok(count()>=plain+3,'three planned cells add three washes');
 r.plan=null;calls.length=0;r.draw();assert.equal(count(),plain,'a cleared plan loses its washes');
});
// Rulers are an optional layer (off by default): without them the map uses the whole canvas and a hovered cell shows its coordinate at the cursor.
function rulerTestRenderer(Renderer,snapshot=home){
 const listeners=new Map(),calls=[];
 const ctx=new Proxy({measureText:text=>({width:String(text).length*7})},{get(target,key){if(key in target)return target[key];return (...args)=>{calls.push([key,...args]);};}});
 const canvas={getContext:()=>ctx,addEventListener(type,fn){listeners.set(type,fn);},getBoundingClientRect:()=>({left:0,top:0,width:900,height:650}),setPointerCapture(){},focus(){},style:{}};
 const picks=[],menu=[];const r=new Renderer(canvas,hits=>picks.push(hits),()=>{},()=>{});r.menuRequested=(x,y)=>menu.push([x,y]);
 r.width=900;r.height=650;r.update(snapshot,new Map());r.fit();
 return {r,listeners,calls,picks,menu};
}
test('rulers are off by default: the map covers the canvas from its fit, its top-left cell is picked, and with rulers on the band is not a cell',async()=>{
 const {Renderer}=await moduleAt('web/renderer.ts');const restore=stubBrowser();
 try{
  const {r}=rulerTestRenderer(Renderer);
  assert.equal(r.layers.rulers,false,'rulers are off by default');assert.equal(r.gutter,0,'no band is reserved');
  assert.ok(r.x>=0&&r.y>=0&&r.x<40&&r.y<40,'the fitted map starts at the canvas corner');
  const S=r.scale;
  assert.deepEqual(r.cellAt({clientX:r.x+.5*S,clientY:r.y+.5*S}),{x:0,y:0},'the top-left cell is picked without a band');
  r.layers.rulers=true;
  assert.equal(r.cellAt({clientX:5,clientY:5}),null,'with rulers on, a point on the band is not a cell');
  assert.deepEqual(r.cellAt({clientX:r.x+.5*S,clientY:r.y+.5*S}),null,'with rulers on the top-left cell lies under the band');
 }finally{restore();}
});
test('with rulers off the hovered cell coordinate is drawn at the cursor until the pointer leaves; with rulers on it is not',async()=>{
 const {Renderer}=await moduleAt('web/renderer.ts');const {formatCoordinate}=await moduleAt('src/shared/coordinates.ts');const restore=stubBrowser();
 try{
  const {r,listeners,calls}=rulerTestRenderer(Renderer,td);
  const S=r.scale,cell={x:3,y:2},text=formatCoordinate(cell),shown=()=>calls.some(([k,t])=>k==='fillText'&&t===text);
  listeners.get('pointermove')({pointerId:1,pointerType:'mouse',buttons:0,clientX:r.x+3.5*S,clientY:r.y+2.5*S});
  calls.length=0;r.draw();assert.ok(shown(),'the hovered cell coordinate is drawn');
  listeners.get('pointerleave')();calls.length=0;r.draw();assert.ok(!shown(),'the chip is gone after pointerleave');
  r.layers.rulers=true;listeners.get('pointermove')({pointerId:1,pointerType:'mouse',buttons:0,clientX:r.x+3.5*S,clientY:r.y+2.5*S});
  calls.length=0;r.draw();assert.ok(!shown(),'the hover chip is not drawn while the rulers are on');
 }finally{restore();}
});
test('a right click beyond the map edge opens no menu; a right click on the map opens it at its point',async()=>{
 const {Renderer}=await moduleAt('web/renderer.ts');const restore=stubBrowser();
 try{
  const {r,listeners,menu}=rulerTestRenderer(Renderer),S=r.scale;
  let prevented=0;
  listeners.get('contextmenu')({clientX:r.x+home.map.width*S+30,clientY:r.y+2*S,preventDefault(){prevented++;}});
  assert.equal(prevented,1,'the browser menu is still suppressed');
  assert.deepEqual(menu,[],'a right click beyond the map edge opens no menu');
  listeners.get('contextmenu')({clientX:r.x+2.5*S,clientY:r.y+2.5*S,preventDefault(){}});
  assert.deepEqual(menu,[[r.x+2.5*S,r.y+2.5*S]],'a right click on the map opens the menu at its point');
 }finally{restore();}
});
test('fitCover: a tall phone viewport fills with the cover scale, zoom-out floor unchanged; off keeps the contain fit',async()=>{
 const {Renderer}=await moduleAt('web/renderer.ts');const restore=stubBrowser();
 try{
  const {r}=rulerTestRenderer(Renderer);
  r.width=400;r.height=900;
  const contain=Math.min((r.width-20)/home.map.width,(r.height-20)/home.map.height),cover=Math.max((r.width-20)/home.map.width,(r.height-20)/home.map.height);
  assert.ok(cover>contain,'the tall viewport makes the two fits differ');
  r.fit();assert.equal(r.scale,contain,'off: the whole map fits (unchanged)');
  r.fitCover=true;r.fit();
  assert.ok(Math.abs(r.scale-cover)<1e-9,'on: the scale covers the viewport');
  r.zoom(.1);assert.ok(Math.abs(r.scale-Math.min(5,contain))<1e-9,'on: zoom out reaches the same floor as the contain fit');
 }finally{restore();}
});
test('chat bubble: a player line (up to 80 characters) draws a cream comic bubble over its character, in at most three lines',async()=>{
 const {h,sockets}=await live();sockets[0].frame(frameOf(home,11,s=>{const hero=s.players.find(p=>p.id==='p_hero');hero.deployed=true;hero.lifeState='alive';hero.speech={id:'sp_1',text:'Держим ворота, не пускайте мортиры к складу, ребята, быстрее давайте!'};}));h.render(0);
 assert.ok(h.ops.some((o,k)=>o[0]==='fill'&&h.states[k].fillStyle==='#FFF8E7'),'the bubble fill is drawn');
 const lines=h.ops.map((o,k)=>[o,h.states[k]]).filter(([o,st])=>o[0]==='fillText'&&st.font.includes('Golos')).map(([o])=>o[1]);
 assert.ok(lines.length>=2&&lines.length<=3,'wrapped to two or three lines, got '+lines.length);
 assert.equal(lines.join(' '),'Держим ворота, не пускайте мортиры к складу, ребята, быстрее давайте!');
});
