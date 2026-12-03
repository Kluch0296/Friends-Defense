import test from 'node:test';import assert from 'node:assert/strict';import {moduleAt} from '../helpers.mjs';
const {EffectBuffer}=await moduleAt('web/effects.ts');
const base=()=>({sessionEpoch:'epoch_a',map:{id:'map_a'},run:{phaseId:'phase_a'},paused:false,players:[{id:'p_a',position:{x:2,y:3},motionEpoch:0,lifeState:'alive',deployed:true}],enemies:[],events:[]});
const event=(id,patch={})=>({id,kind:'hit',gameMs:100,wallMs:1000,mapId:'map_a',phaseId:'phase_a',sourceId:null,targetId:'p_a',position:{x:2.5,y:3.5},amount:4,text:'Удар',style:null,...patch});
test('first snapshot seeds history; only new current-lineage effects animate once within a bounded wall-time window',()=>{
 const s=base(),buffer=new EffectBuffer();s.events=[event('historical')];buffer.accept(s);assert.equal(buffer.active(1000).length,0);
 const next=structuredClone(s);next.serverWallMs=1010;next.events=[...s.events,event('new')];buffer.accept(next);assert.deepEqual(buffer.active(1109).map(x=>x.id),['new']);
 const repeated=structuredClone(next);repeated.serverWallMs=1020;buffer.accept(repeated);assert.equal(buffer.active(1109).length,1,'ring replay is deduplicated');assert.equal(buffer.active(1111).length,0,'expired effect is removed');
});
test('historical, wrong-map/phase, reduced-motion, reconnect and motion-epoch events never produce ghosts',()=>{
 const s=base(),buffer=new EffectBuffer();buffer.accept(s);
 const stale=structuredClone(s);stale.serverWallMs=1500;stale.events=[event('too-old',{wallMs:1000})];buffer.accept(stale);assert.equal(buffer.active(1500).length,0);
 const wrong=structuredClone(stale);wrong.serverWallMs=1510;wrong.events=[event('wrong-map',{wallMs:1500,mapId:'map_old'}),event('wrong-phase',{wallMs:1500,phaseId:'phase_old'})];buffer.accept(wrong);assert.equal(buffer.active(1510).length,0);
 const reduced=structuredClone(stale);reduced.serverWallMs=2000;reduced.events=[event('reduced',{wallMs:1990})];buffer.accept(reduced,false,true);assert.equal(buffer.active(2000).length,0);
 const reconnect=structuredClone(reduced);reconnect.serverWallMs=3000;reconnect.events=[event('reconnect',{wallMs:2990})];buffer.accept(reconnect,true);assert.equal(buffer.active(3000).length,0);
 const motion=structuredClone(reconnect);motion.players[0].motionEpoch=1;motion.serverWallMs=4000;motion.events=[event('teleport',{wallMs:3990})];buffer.accept(motion);assert.equal(buffer.active(4000).length,0);
});
test('effect buffer bounds IDs and active effects',()=>{const s=base(),buffer=new EffectBuffer();buffer.accept(s);const next=structuredClone(s);next.serverWallMs=1000;next.events=Array.from({length:100},(_,i)=>event('fx_'+i,{wallMs:1000}));buffer.accept(next);assert.ok(buffer.active(1000).length<=48);});
test('tower projectile resolves its real source center and published enemy target',()=>{
 const s=base();s.towers=[{id:'tower_a',cell:{x:3,y:4}}];s.enemies=[{id:'enemy_a',position:{x:8.5,y:4.5}}];
 const buffer=new EffectBuffer();buffer.accept(s);
 const next=structuredClone(s);next.serverWallMs=1010;next.events=[event('tower-shot',{kind:'shot',wallMs:1010,sourceId:'tower_a',targetId:'enemy_a',position:{x:3.5,y:4.5}})];buffer.accept(next);
 const shot=buffer.active(1010).find(x=>x.id==='tower-shot');assert.ok(shot);assert.deepEqual(shot.source,{x:3.5,y:4.5});assert.deepEqual(shot.target,{x:8.5,y:4.5});
});
test('fire/frost shot identity comes from the published tower kind and event muzzle stays at its event-time source',()=>{
 const s=base();s.players[0].position={x:2.5,y:3.5};s.enemies=[{id:'enemy_a',position:{x:8.5,y:4.5}},{id:'enemy_b',position:{x:9.5,y:4.5}},{id:'enemy_c',position:{x:10.5,y:4.5}}];s.towers=[{id:'tower_fire',kind:'fire',cell:{x:3,y:4}},{id:'tower_frost',kind:'frost',cell:{x:4,y:4}}];
 const buffer=new EffectBuffer();buffer.accept(s);const next=structuredClone(s);next.serverWallMs=1010;next.players[0].position={x:7.5,y:7.5};next.events=[event('fire-shot',{kind:'shot',wallMs:1010,sourceId:'tower_fire',targetId:'enemy_a',position:{x:3.5,y:4.5}}),event('frost-shot',{kind:'shot',wallMs:1010,sourceId:'tower_frost',targetId:'enemy_b',position:{x:4.5,y:4.5}}),event('hero-shot',{kind:'shot',wallMs:1010,sourceId:'p_a',targetId:'enemy_c',position:{x:2.5,y:3.5}})];buffer.accept(next);
 const effects=new Map(buffer.active(1010).map(effect=>[effect.id,effect]));assert.equal(effects.get('fire-shot')?.sourceKind,'fire');assert.equal(effects.get('frost-shot')?.sourceKind,'frost');assert.deepEqual(effects.get('hero-shot')?.source,{x:2.5,y:3.5},'shot source uses the published event-time muzzle, even after the player moves');assert.deepEqual(effects.get('fire-shot')?.target,{x:8.5,y:4.5});
});
test('5 Hz repeated hit/shot events retain their feed data but cap same-location flashes to three per second',()=>{
 const s=base(),buffer=new EffectBuffer();buffer.accept(s);let events=[...s.events],shown=0;
 for(let i=0;i<10;i++){const wall=1010+i*200,next=structuredClone(s);next.serverWallMs=wall;const kind=i%2?'shot':'hit';events=[...events,event('rapid_'+i,{kind,wallMs:wall,sourceId:'p_a',targetId:'enemy_a',position:{x:2.5,y:3.5}})];next.events=events;buffer.accept(next);if(buffer.active(wall).some(effect=>effect.id==='rapid_'+i))shown++;}
 assert.equal(events.length,10,'the authoritative snapshot ring retains every source event for the event feed');assert.equal(shown,5,'same source/target/location visuals repeat no faster than every 334ms even when event kinds alternate');
});
test('cadence cap follows each shooter and target independently when the other endpoint changes',()=>{
 const run=mode=>{const s=base(),buffer=new EffectBuffer();buffer.accept(s);let events=[],shown=0;for(let i=0;i<10;i++){const wall=1010+i*200,next=structuredClone(s);next.serverWallMs=wall;const sourceId=mode==='targets'?'p_a':i%2?'p_a':'p_b',targetId=mode==='targets'?i%2?'enemy_a':'enemy_b':'enemy_a';events=[...events,event('alt_'+i,{kind:'hit',wallMs:wall,sourceId,targetId,position:{x:2.5,y:3.5}})];next.events=events;buffer.accept(next);if(buffer.active(wall).some(effect=>effect.id==='alt_'+i))shown++;}assert.equal(events.length,10);return shown;};assert.equal(run('targets'),5,'one shooter cannot flash faster than 3Hz across alternating targets');assert.equal(run('sources'),5,'one target cannot flash faster than 3Hz across alternating shooters');
});
test('wound immediately clears that actor attack effects while its later revive marker still renders',()=>{
 const s=base(),buffer=new EffectBuffer();buffer.accept(s);const shot=structuredClone(s);shot.serverWallMs=1010;shot.events=[event('alive-shot',{kind:'shot',wallMs:1010,sourceId:'p_a',targetId:'enemy_a',position:{x:2.5,y:3.5}})];buffer.accept(shot);assert.equal(buffer.active(1010).length,1);
 const wounded=structuredClone(shot);wounded.serverWallMs=1020;wounded.players[0].lifeState='wounded';wounded.players[0].hp=0;wounded.players[0].bleedRemainingGameMs=30000;wounded.events=[...shot.events,event('wounded-shot',{kind:'shot',wallMs:1020,sourceId:'p_a',targetId:'enemy_a',position:{x:2.5,y:3.5}})];buffer.accept(wounded);assert.equal(buffer.active(1020).length,0,'old and newly published attack visuals stop when source is wounded');
 const recovered=structuredClone(wounded);recovered.serverWallMs=1030;recovered.players[0].lifeState='alive';recovered.players[0].hp=30;recovered.players[0].bleedRemainingGameMs=null;recovered.events=[...wounded.events,event('revived',{kind:'revive',wallMs:1030,sourceId:'rescuer',targetId:'p_a',position:{x:3.5,y:3.5}})];buffer.accept(recovered);assert.deepEqual(buffer.active(1030).map(effect=>effect.id),['revived'],'the authoritative rescue marker remains visible across a life-state transition');
});
test('a removed player is unavailable as an old or new shot source',()=>{
 const s=base(),buffer=new EffectBuffer();buffer.accept(s);const shot=structuredClone(s);shot.serverWallMs=1010;shot.events=[event('alive-shot',{kind:'shot',wallMs:1010,sourceId:'p_a',targetId:'enemy_a',position:{x:2.5,y:3.5}})];buffer.accept(shot);assert.equal(buffer.active(1010).length,1);
 const removed=structuredClone(shot);removed.players=[];removed.serverWallMs=1020;buffer.accept(removed);assert.equal(buffer.active(1020).length,0,'an active shot is removed with its departed source');
 const orphan=structuredClone(removed);orphan.serverWallMs=1030;orphan.events=[...removed.events,event('orphan-shot',{kind:'shot',wallMs:1030,sourceId:'p_a',targetId:'enemy_a',position:{x:2.5,y:3.5}})];buffer.accept(orphan);assert.equal(buffer.active(1030).length,0,'a newly published shot cannot outlive its departed source');
});
// 8.4 A7 (V-7): the renderer's effect clock is FrameBuffer.renderWall, the positions' interpolation clock. With 5 Hz publication and 60 FPS
// drawing, (almost) every event is drawn and for (almost) its whole configured duration. Before the fix: hit 61 % drawn, ~64 of 110 ms.
const {FrameBuffer,INTERPOLATION_DELAY_MS}=await moduleAt('web/frame-buffer.ts');
test('V-7: at 5 Hz publication every shot/hit/kill effect is drawn (≥95 %) for ≥80 % of its duration on the interpolation clock',()=>{
 const scenarios=[['hit',{}],['kill',{}],['shot',{sourceId:'t_frost'}],['shot',{sourceId:'t_fire'}],['shot',{sourceId:'t_gun'}],['shot',{sourceId:'t_spikes'}],['shot',{sourceId:'t_trap'}],['shot',{sourceId:'p_a',text:'pistol'}],['shot',{sourceId:'p_a',text:'shotgun'}],['shot',{sourceId:'p_a',text:'rifle'}]];
 assert.equal(INTERPOLATION_DELAY_MS,200);
 for(const [kind,patch] of scenarios){
  const s=base();s.enemies=[{id:'enemy_a',position:{x:8.5,y:4.5},hp:10}];s.towers=[['t_frost','frost'],['t_fire','fire'],['t_gun','machinegun'],['t_spikes','spikes'],['t_trap','trap']].map(([id,k],i)=>({id,kind:k,cell:{x:3+i,y:3}}));
  const events=[];for(let t=1000,i=0;t<61000;t+=530,i++)events.push(event('ev'+i,{kind,wallMs:t,targetId:'enemy_a',sourceId:'src',...patch}));
  const buffer=new EffectBuffer(),frames=new FrameBuffer(),visible=new Map(),durations=new Map();let latest=null;
  for(let now=1000;now<61500;now+=1000/60){const published=Math.floor(now/200)*200;if(!latest||published>latest.serverWallMs){latest={...structuredClone(s),serverWallMs:published,events:events.filter(e=>e.wallMs<=published).slice(-200)};buffer.accept(latest);frames.latest=latest;frames.received=now;}
   for(const e of buffer.active(frames.renderWall(now))){visible.set(e.id,(visible.get(e.id)??0)+1000/60);durations.set(e.id,e.durationMs);}}
  const label=kind+(patch.text??patch.sourceId??''),shown=[...visible.values()],mean=shown.reduce((a,b)=>a+b,0)/Math.max(1,shown.length),configured=[...durations.values()][0];
  assert.ok(shown.length/events.length>=.95,label+': drawn '+shown.length+'/'+events.length);assert.ok(mean>=.8*configured,label+': mean '+Math.round(mean)+' of '+configured+' ms');
 }
});
test('V-6/R-1/R-2: shot style comes from the weapon or tower; a shotgun keeps its other pellet targets from the same-instant hits',()=>{
 const s=base();s.players[0].combat={weaponKind:'rifle'};s.enemies=['a','b','c','d','e'].map((id,i)=>({id:'enemy_'+id,position:{x:8.5,y:3.5+i},hp:10}));s.towers=[{id:'t_gun',kind:'machinegun',cell:{x:3,y:4}},{id:'t_trap',kind:'trap',cell:{x:5,y:4}}];s.forts=[{id:'f_sentry',kind:'sentry',mapId:'map_a',cell:{x:6,y:6},hp:10}];
 const buffer=new EffectBuffer();buffer.accept(s);const next=structuredClone(s);next.serverWallMs=1010;
 next.events=[event('gun',{kind:'shot',wallMs:1010,sourceId:'t_gun',targetId:'enemy_d',position:{x:3.5,y:4.5}}),event('trap',{kind:'shot',wallMs:1010,sourceId:'t_trap',targetId:'enemy_e',position:{x:5.5,y:4.5}}),event('sentry',{kind:'shot',wallMs:1010,sourceId:'f_sentry',targetId:'enemy_f',position:{x:6.5,y:6.5}}),
  event('blast',{kind:'shot',wallMs:1010,sourceId:'p_a',targetId:'enemy_a',text:'shotgun',position:{x:2.5,y:3.5}}),event('pellet_a',{kind:'hit',wallMs:1010,sourceId:'p_a',targetId:'enemy_a'}),event('pellet_b',{kind:'hit',wallMs:1010,sourceId:'p_a',targetId:'enemy_b'}),event('pellet_c',{kind:'hit',wallMs:1010,sourceId:'p_a',targetId:'enemy_c'})];
 buffer.accept(next);const fx=new Map(buffer.active(1010).map(e=>[e.id,e]));
 assert.equal(fx.get('gun').style,'machinegun');assert.equal(fx.get('trap').style,'trap');assert.equal(fx.get('sentry').style,'sentry');assert.equal(fx.get('blast').style,'shotgun');
 assert.deepEqual(fx.get('blast').pellets.map(p=>p.id),['enemy_b','enemy_c'],'side pellets fly to the other enemies hit by the same blast');
 const later=structuredClone(next);later.serverWallMs=2010;later.events=[...next.events,event('plain',{kind:'shot',wallMs:2010,sourceId:'p_a',targetId:'enemy_a',text:'Выстрел',position:{x:2.5,y:3.5}})];buffer.accept(later);
 assert.equal(buffer.active(2010).find(e=>e.id==='plain').style,'rifle','without a weapon token the published weapon of the shooter is used');
});
test('a mortar echo is drawn at its fixed blast point from the queue until a burst after it lands, never muted and with no target',async()=>{
 const {ECHO_BURST_GAME_MS}=await moduleAt('web/effects.ts');
 const s=base();s.gameMs=1000;s.serverWallMs=1000;s.towers=[{id:'tower_m',kind:'mortar',cell:{x:3,y:4}}];
 const buffer=new EffectBuffer();buffer.accept(s);
 const next=structuredClone(s);next.gameMs=1050;next.serverWallMs=1050;next.events=[event('echo',{kind:'shot',gameMs:1050,wallMs:1050,sourceId:'tower_m',targetId:null,position:{x:8,y:5},text:'Эхо',shot:{style:'mortar',impactGameMs:2050,aims:[],blast:{at:{x:8,y:5},radiusCells:2.75}}})];buffer.accept(next);
 const [echo]=buffer.active(1050,false,1050);assert.ok(echo,'the echo is active while it waits');
 assert.deepEqual(echo.blast,{at:{x:8,y:5},radiusCells:2.75,impactGameMs:2050});assert.deepEqual(echo.position,{x:8,y:5});assert.equal(echo.targetId,null);assert.equal(echo.style,'mortar');assert.ok(!echo.mutedFlash);
 assert.equal(echo.durationMs,1000+ECHO_BURST_GAME_MS,'the wait plus the burst');
 assert.equal(buffer.active(1050,false,2050+ECHO_BURST_GAME_MS-50).length,1,'still drawn just before the burst ends');
 assert.equal(buffer.active(1050,false,2050+ECHO_BURST_GAME_MS).length,0,'and gone after it');
});
