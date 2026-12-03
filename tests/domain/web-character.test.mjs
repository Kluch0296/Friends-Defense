import test from 'node:test';import assert from 'node:assert/strict';import {moduleAt} from '../helpers.mjs';
const {WEAPON_ART,heroPose,recoil,ATTACK_MS,paintHero,GaitTracker}=await moduleAt('web/character.ts');
const {WEAPON_COMMAND_NAMES,isMeleeWeapon,SPEAR_KIND,BATTLE_AXE_KIND}=await moduleAt('src/shared/contracts.ts');
const {Renderer}=await moduleAt('web/renderer.ts');
const {EffectBuffer}=await moduleAt('web/effects.ts');
const kinds=Object.keys(WEAPON_COMMAND_NAMES);
const melee=kinds.filter(k=>isMeleeWeapon(k));
const firearms=kinds.filter(k=>!isMeleeWeapon(k));
const look=(over={})=>({body:'hero',weapon:null,drawn:false,attackMs:null,walkPhase:0,walkAmp:0,timeMs:0,...over});
const fakeContext=()=>{
 const calls=[];const names='save restore translate rotate scale beginPath moveTo lineTo closePath arc ellipse quadraticCurveTo rect clip fill stroke fillRect drawImage'.split(' ');
 const ctx={calls,fillStyle:'#000',strokeStyle:'#000',lineWidth:1,lineCap:'butt',lineJoin:'miter',globalAlpha:1};
 for(const n of names)ctx[n]=()=>{calls.push(n);};
 return ctx;
};

test('WEAPON_ART has the same keys as WEAPON_COMMAND_NAMES with consistent grip data', ()=>{
 assert.deepEqual(Object.keys(WEAPON_ART).sort(),kinds.slice().sort());
 for(const k of kinds){const a=WEAPON_ART[k],isMelee=isMeleeWeapon(k);
  assert.ok(a.muzzle<0,k+' muzzle');assert.ok(a.rear>0,k+' rear');
  assert.equal(a.kick===0,isMelee,k+' kick');
  assert.equal(a.swing!==null,isMelee,k+' swing');
  assert.ok(a.burst>=1,k+' burst');
 }
});

test('drawn:false: every weapon hangs in the hands-free pose; hip weapons sit on the right hip; medic back weapons are behind the body', ()=>{
 for(const k of kinds){
  const pose=heroPose(look({weapon:k}));
  assert.notEqual(pose.weapon,null,k);assert.equal(pose.muzzle,null,k);
  if(WEAPON_ART[k].holster==='hip')assert.ok(pose.weapon.x>0,k+' hip x '+pose.weapon.x);
 }
 assert.equal(heroPose(look({body:'medic',weapon:'rifle'})).behindBody,true);
 assert.equal(heroPose(look({body:'hero',weapon:'rifle'})).behindBody,false);
});

test('drawn at rest: firearms point the muzzle forward, melee weapons raise a tip', ()=>{
 for(const k of firearms){
  const pose=heroPose(look({weapon:k,drawn:true,attackMs:null}));
  assert.ok(pose.muzzle&&pose.muzzle.y<-0.3,k+' muzzle '+JSON.stringify(pose.muzzle));
 }
 for(const k of melee){
  const pose=heroPose(look({weapon:k,drawn:true,attackMs:null}));
  assert.equal(pose.muzzle,null,k);
  assert.ok(pose.tip&&pose.tip.y<0,k+' tip '+JSON.stringify(pose.tip));
 }
});

test('recoil: a shot kicks, automatic bursts jerk per shot, melee never kicks', ()=>{
 const pistol=WEAPON_ART.pistol;
 assert.equal(recoil(pistol,0),1);assert.equal(recoil(pistol,null),0);assert.equal(recoil(pistol,200),0);
 assert.equal(recoil(WEAPON_ART.knife,0),0);
 const auto=WEAPON_ART.automatic;
 assert.ok(recoil(auto,70)>0.9,'burst shot 2');assert.ok(recoil(auto,140)>0.9,'burst shot 3');
 const rest=heroPose(look({weapon:'pistol',drawn:true,attackMs:null})).muzzle;
 const shot=heroPose(look({weapon:'pistol',drawn:true,attackMs:0})).muzzle;
 assert.ok(shot.y>rest.y,'pistol muzzle pushed back: shot y '+shot.y+' rest y '+rest.y);
});

test('melee: a swing moves the tip, and the rest pose returns after the swing', ()=>{
 for(const k of melee){
  const art=WEAPON_ART[k];
  const rest=heroPose(look({weapon:k,drawn:true,attackMs:null}));
  const mid=heroPose(look({weapon:k,drawn:true,attackMs:ATTACK_MS[art.swing]*0.3}));
  const moved=Math.hypot(mid.tip.x-rest.tip.x,mid.tip.y-rest.tip.y);
  assert.ok(moved>0.03,k+' tip moved only '+moved);
  const after=heroPose(look({weapon:k,drawn:true,attackMs:ATTACK_MS[art.swing]+1}));
  assert.deepEqual({tip:after.tip,right:after.right,left:after.left},{tip:rest.tip,right:rest.right,left:rest.left},k);
 }
});

test('the spear thrusts and the axe tip sweeps 120 degrees centered on the aim',()=>{
 assert.equal(WEAPON_ART[SPEAR_KIND].swing,'thrust');
 assert.equal(WEAPON_ART[BATTLE_AXE_KIND].swing,'axe-sweep');
 const tipAt=fraction=>heroPose(look({weapon:BATTLE_AXE_KIND,drawn:true,attackMs:ATTACK_MS['axe-sweep']*fraction})).tip;
 const from=tipAt(.2),middle=tipAt(.41),to=tipAt(.62);
 const angle=({x,y})=>Math.atan2(x,-y);
 assert.ok(Math.abs(angle(from)-Math.PI/3)<1e-9);
 assert.ok(Math.abs(angle(middle))<1e-9);
 assert.ok(Math.abs(angle(to)+Math.PI/3)<1e-9);
 assert.ok(Math.abs(Math.hypot(from.x,from.y)-Math.hypot(middle.x,middle.y))<1e-9);
});

test('the halberd stays forward through one complete turn of the hero body',()=>{
 const ctx=fakeContext(),rotations=[],facing=.6;
 ctx.rotate=angle=>rotations.push(angle);
 const at=attackMs=>look({weapon:'halberd',drawn:true,attackMs});
 for(const [fraction,turn] of [[0,0],[.29,Math.PI/2],[.46,Math.PI],[.63,3*Math.PI/2],[.8,2*Math.PI]]){
  rotations.length=0;
  const look=at(ATTACK_MS.spin*fraction);
  paintHero(ctx,{},look,75,75,80,facing);
  assert.ok(Math.abs(rotations[0]-facing-turn)<1e-9);
  if(fraction>0)assert.ok(heroPose(look).tip.y<heroPose(at(null)).tip.y-.1);
 }
});

test('the rendered attack follows the fired weapon when the hero changes equipment mid-swing',()=>{
 const ctx=fakeContext(),rotations=[],center={x:12.5,y:13.5};
 ctx.rotate=angle=>rotations.push(angle);
 const player={id:'p',lifeState:'alive',combat:{weaponKind:'pistol'}};
 const shot={id:'shot',kind:'shot',text:'halberd',sourceId:player.id,targetId:'target',mapId:'map',phaseId:'hd',gameMs:1000,wallMs:1000,position:center,
  shot:{style:'melee',impactGameMs:1200,aims:[{id:'target',position:{x:13.5,y:13.5}}]}};
 const snapshot={sessionEpoch:'session',map:{id:'map'},run:{phase:'hero-defense',phaseId:'hd'},gameMs:1000,players:[player],events:[shot]};
 const effects=new EffectBuffer();
 effects.accept(snapshot);
 const renderer={snapshot,positions:new Map(),bodies:new Map([['hero',{}]]),aims:new Map(),
  ctx,effectWallMs:1000+.46*ATTACK_MS.spin,gaits:new GaitTracker(),muzzles:new Map(),reducedMotion:false};
 const actor={ref:{kind:'player',id:player.id},sprite:'hero',center};
 const centers=new Map([[player.id,center],['target',{x:11.5,y:13.5}]]);
 const render=active=>{
  const pose=Renderer.prototype.poses.call(renderer,active,centers).get(player.id);
  Renderer.prototype.actor.call(renderer,actor,100,100,80,pose);
 };
 render(effects.active(renderer.effectWallMs,false,renderer.effectWallMs));
 assert.ok(Math.abs(rotations[0]-3*Math.PI/2)<1e-9,'half turn from the original eastward aim');
 assert.equal(renderer.muzzles.has(player.id),false);
 renderer.effectWallMs=1000+ATTACK_MS.spin;
 render([]);
 assert.equal(renderer.muzzles.has(player.id),true);
});

test('walking moves the free arm (right hand differs from standing still)', ()=>{
 const still=heroPose(look({walkPhase:Math.PI/2,walkAmp:0}));
 const walking=heroPose(look({walkPhase:Math.PI/2,walkAmp:1}));
 assert.notDeepEqual(walking.right,still.right);
});

test('GaitTracker: walking east faces +x and builds speed, phase and a full stride; an aim turns it back', ()=>{
 const g=new GaitTracker();
 assert.equal(g.step('a',{x:5,y:5},1000,null,false).facing,0);
 let s;
 for(let i=1;i<=10;i++)s=g.step('a',{x:5+i,y:5},1000+100*i,null,false);
 assert.ok(Math.abs(s.facing-Math.PI/2)<0.05,'facing '+s.facing);
 assert.ok(s.speed>5,'speed '+s.speed);
 assert.equal(GaitTracker.amplitude(s),1);
 assert.ok(s.phase>0,'phase '+s.phase);
 for(let i=1;i<=10;i++)s=g.step('a',{x:15,y:5},2000+100*i,0,false);
 assert.ok(Math.abs(s.facing)<0.05,'aimed facing '+s.facing);
});

test('GaitTracker: reduced motion snaps the facing exactly to the aim', ()=>{
 const g=new GaitTracker();
 g.step('r',{x:0,y:0},1000,null,true);
 assert.equal(g.step('r',{x:0,y:0},1100,Math.PI,true).facing,Math.PI);
});

test('GaitTracker: a teleport stops the actor; a double sweep forgets an actor not stepped in between', ()=>{
 const g=new GaitTracker();
 g.step('a',{x:0,y:0},1000,null,false);
 assert.ok(g.step('a',{x:1,y:0},1100,null,false).speed>0);
 assert.equal(g.step('a',{x:10,y:0},1200,null,false).speed,0,'teleport resets speed');
 g.sweep();g.sweep();
 const fresh=g.step('a',{x:3,y:0},1300,null,false);
 assert.equal(fresh.speed,0);
 assert.deepEqual([fresh.x,fresh.y],[3,0]);
});

test('paintHero draws the body once for every weapon, state and attack time; only drawn firearms return a muzzle', ()=>{
 for(const k of kinds)for(const drawn of [false,true])for(const attackMs of [null,0,100,300]){
  const ctx=fakeContext();
  const res=paintHero(ctx,{},look({weapon:k,drawn,attackMs,timeMs:100}),100,100,80,0.5);
  const id=`${k} drawn=${drawn} attackMs=${attackMs}`;
  assert.equal(ctx.calls.filter(n=>n==='drawImage').length,1,id);
  if(drawn&&!isMeleeWeapon(k)){
   assert.ok(res.muzzle,id+' muzzle');
   assert.ok(Number.isFinite(res.muzzle.x)&&Number.isFinite(res.muzzle.y),id);
  }else assert.equal(res.muzzle,null,id);
 }
});
