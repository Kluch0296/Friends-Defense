import {SPEAR_KIND,BATTLE_AXE_KIND,BATTLE_AXE_SWING_DEGREES,type Position,type WeaponKind} from '../src/shared/contracts.js';
/**
 * Hero characters drawn in layers: the painted atlas body with its painted arms cut away, then arms, boots and the
 * equipped weapon drawn in code, so the hands can hold, aim and swing any of the 21 weapons.
 *
 * Units: one unit is the sprite box; the origin is its centre and the character faces −y (the art faces up).
 * Weapons are drawn in their own grip frame: the origin is the main (right) hand, the muzzle or blade points to −y
 * and the side profile shows its underside (grip, magazine, edge) towards +x, like the painted pistol and the shop icons.
 */
type Ctx=CanvasRenderingContext2D;
export type Grip='pistol'|'long'|'one-hand'|'polearm'|'heavy';
export type Swing='slash'|'stab'|'thrust'|'axe-sweep'|'spin'|'chop';
export type Holster='back'|'hip';
export type HeroBody='hero'|'medic';
interface Anim{pump:number;glow:number}
export interface WeaponArt{grip:Grip;holster:Holster;swing:Swing|null;
 /** Grip-frame y of the left hand on the weapon (null: the left hand stays free). */
 support:number|null;
 /** Grip-frame y of the muzzle or blade tip (negative) and of the rear end (positive). */
 muzzle:number;rear:number;
 /** Recoil strength: 0 for melee. */
 kick:number;
 /** Shots in one burst (automatic fire jerks the weapon this many times). */
 burst:number;
 paint:(p:Painter,a:Anim)=>void}

const C={out:'#1b130d',steel:'#6d757e',steelHi:'#c3cbd2',steelDk:'#40464d',black:'#2d3034',blackHi:'#5b6168',wood:'#7d4a27',woodHi:'#a96d3d',woodDk:'#56311a',
 brass:'#c99a3e',brassHi:'#f3d18a',brassDk:'#87631f',olive:'#5b6740',oliveHi:'#7d8a58',poly:'#3f443d',polyHi:'#646b60',red:'#9b3424',redHi:'#c9583f',
 leather:'#4b2f1f',leatherHi:'#6e4a33',cyan:'#71EDFF',cyanHi:'#E8FDFF',grip:'#2a1a12'} as const;

/** Small vector painter in unit coordinates; every filled shape gets the dark outline of the painted art. */
export class Painter {
 constructor(readonly c:Ctx,readonly ow:number,readonly detail:boolean){}
 private finish(fill:string,outline=true){const c=this.c;c.fillStyle=fill;c.fill();if(outline){c.lineWidth=this.ow;c.strokeStyle=C.out;c.lineJoin='round';c.stroke();}}
 poly(fill:string,...pts:number[]){const c=this.c;c.beginPath();c.moveTo(pts[0]!,pts[1]!);for(let i=2;i<pts.length;i+=2)c.lineTo(pts[i]!,pts[i+1]!);c.closePath();this.finish(fill);}
 box(x0:number,y0:number,x1:number,y1:number,fill:string){this.poly(fill,x0,y0,x1,y0,x1,y1,x0,y1);}
 disc(x:number,y:number,r:number,fill:string,outline=true){const c=this.c;c.beginPath();c.arc(x,y,r,0,Math.PI*2);this.finish(fill,outline);}
 rod(x0:number,y0:number,x1:number,y1:number,w:number,fill:string){const c=this.c;c.lineCap='round';c.beginPath();c.moveTo(x0,y0);c.lineTo(x1,y1);c.strokeStyle=C.out;c.lineWidth=w+this.ow*2;c.stroke();c.strokeStyle=fill;c.lineWidth=w;c.stroke();c.lineCap='butt';}
 /** A highlight or groove line without outline; skipped when the sprite is too small to show it. */
 hi(x0:number,y0:number,x1:number,y1:number,w:number,color:string){if(!this.detail)return;const c=this.c;c.beginPath();c.moveTo(x0,y0);c.lineTo(x1,y1);c.strokeStyle=color;c.lineWidth=w;c.stroke();}
 shape(fill:string,build:(c:Ctx)=>void){const c=this.c;c.beginPath();build(c);this.finish(fill);}
}

// ── Firearms ────────────────────────────────────────────────────────────────────────────────────────────────────
const woodStock=(p:Painter,len:number,butt:number,fill:string=C.wood)=>{p.poly(fill,-.014,-.005,.016,-.005,.026,len*.45,butt,len,-.024,len,-.02,len*.4);p.hi(-.008,len*.2,-.016,len*.9,.006,C.woodHi);};
const pistolGrip=(p:Painter,y:number,fill:string=C.grip)=>p.poly(fill,.008,y-.012,.022,y-.016,.05,y+.016,.04,y+.03,.012,y+.012);
const scope=(p:Painter,y0:number,y1:number,x=-.038,r=.014)=>{p.rod(-.014,(y0*.3+y1*.7),x,(y0*.3+y1*.7),.008,C.black);p.rod(-.014,(y0*.7+y1*.3),x,(y0*.7+y1*.3),.008,C.black);p.box(x-r*.75,y0+.03,x+r*.75,y1-.03,C.black);p.box(x-r,y0,x+r,y0+.035,C.black);p.box(x-r*.9,y1-.03,x+r*.9,y1,C.black);p.hi(x-r*.3,y0+.01,x-r*.3,y1-.01,.005,C.blackHi);p.disc(x,y0-.002,r*.55,'#9fd3e6',false);};

const FIREARMS={
 // A brass revolver, the gun of the original painting.
 pistol:{grip:'pistol',holster:'hip',swing:null,support:.012,muzzle:-.17,rear:.035,kick:1,burst:1,paint:p=>{
  pistolGrip(p,.004,C.woodDk);
  p.poly(C.brass,-.016,-.03,.016,-.03,.02,.006,-.012,.01);
  p.box(-.012,-.17,.008,-.07,C.brass);p.box(-.02,-.078,.017,-.028,C.brassDk);
  p.hi(-.006,-.165,-.006,-.08,.006,C.brassHi);p.hi(-.012,-.072,-.012,-.034,.004,C.brassHi);p.hi(.006,-.072,.006,-.034,.004,'#5d4416');
  p.disc(-.002,-.168,.007,C.brass);
 }},
 shotgun:{grip:'long',holster:'back',swing:null,support:-.24,muzzle:-.43,rear:.15,kick:1.5,burst:1,paint:(p,a)=>{
  woodStock(p,.15,.044);pistolGrip(p,-.002,C.wood);
  p.box(-.022,-.11,.02,-.0,C.steelDk);p.hi(-.016,-.1,-.016,-.01,.006,C.steel);
  p.box(-.024,-.43,-.002,-.1,C.steelDk);p.box(.0,-.41,.018,-.1,C.steelDk);
  p.hi(-.016,-.42,-.016,-.12,.005,C.steelHi);p.hi(.008,-.4,.008,-.12,.004,C.steel);
  const s=a.pump*.06;p.box(-.028,-.31+s,.024,-.19+s,C.wood);
  for(let i=0;i<4;i++)p.hi(-.022,-.29+s+i*.026,.018,-.29+s+i*.026,.004,C.woodDk);
 }},
 automatic:{grip:'long',holster:'back',swing:null,support:-.19,muzzle:-.38,rear:.15,kick:.8,burst:3,paint:p=>{
  woodStock(p,.15,.04);pistolGrip(p,-.004,C.wood);
  p.box(-.02,-.14,.02,.0,C.black);p.hi(-.014,-.13,-.014,-.01,.005,C.blackHi);
  p.poly(C.black,.018,-.125,.05,-.13,.1,-.1,.09,-.078,.052,-.094,.018,-.084);p.hi(.03,-.118,.085,-.096,.004,C.blackHi);
  p.box(-.022,-.25,.022,-.14,C.wood);p.hi(-.012,-.24,-.012,-.15,.006,C.woodHi);
  p.box(-.012,-.28,.004,-.25,C.black);p.box(-.007,-.38,.007,-.25,C.black);p.box(-.022,-.36,-.007,-.345,C.black);
 }},
 rifle:{grip:'long',holster:'back',swing:null,support:-.27,muzzle:-.57,rear:.17,kick:1.1,burst:1,paint:p=>{
  p.poly(C.wood,-.016,-.42,.016,-.42,.018,-.04,.022,.02,.05,.17,-.024,.17,-.02,.04,-.016,-.02);
  p.hi(-.009,-.4,-.009,-.06,.006,C.woodHi);p.hi(-.012,.04,-.016,.15,.006,C.woodHi);
  p.box(-.016,-.13,.014,-.03,C.steelDk);p.rod(.012,-.06,.046,-.045,.008,C.steel);p.disc(.048,-.044,.011,C.steelDk);
  p.box(-.007,-.57,.007,-.42,C.steelDk);p.box(-.018,-.33,.018,-.315,C.steel);p.box(-.018,-.18,.018,-.165,C.steel);p.box(-.013,-.565,-.006,-.55,C.steel);
 }},
 // A short wooden carbine with a folded bayonet along the barrel.
 carbine:{grip:'long',holster:'back',swing:null,support:-.22,muzzle:-.45,rear:.13,kick:.9,burst:1,paint:p=>{
  p.poly(C.woodDk,-.016,-.33,.016,-.33,.018,-.03,.022,.02,.046,.13,-.022,.13,-.018,.03,-.016,-.02);
  p.hi(-.009,-.31,-.009,-.05,.006,C.wood);
  p.box(-.016,-.12,.014,-.03,C.steelDk);p.box(.014,-.1,.042,-.06,C.steelDk);
  p.box(-.007,-.45,.007,-.33,C.steelDk);
  p.poly(C.steelHi,.009,-.43,.017,-.43,.017,-.31,.009,-.3);p.box(.007,-.3,.02,-.28,C.black);
 }},
 marksman:{grip:'long',holster:'back',swing:null,support:-.25,muzzle:-.53,rear:.16,kick:1.1,burst:1,paint:p=>{
  woodStock(p,.16,.044,C.woodDk);pistolGrip(p,-.004,C.black);
  p.box(-.018,-.16,.018,.0,C.black);p.box(.016,-.12,.056,-.07,C.black);
  p.box(-.02,-.36,.02,-.16,C.woodDk);p.hi(-.012,-.35,-.012,-.17,.006,C.wood);
  p.box(-.007,-.53,.007,-.36,C.black);p.box(-.011,-.535,.011,-.5,C.black);
  scope(p,-.23,-.04);
 }},
 'light-machinegun':{grip:'long',holster:'back',swing:null,support:-.21,muzzle:-.52,rear:.16,kick:.9,burst:3,paint:p=>{
  woodStock(p,.16,.048);pistolGrip(p,-.004,C.black);
  p.box(-.027,-.16,.026,.0,C.black);p.hi(-.02,-.15,-.02,-.01,.006,C.blackHi);
  p.box(.026,-.13,.098,-.035,C.olive);p.hi(.04,-.12,.04,-.045,.005,C.oliveHi);p.hi(.026,-.085,.098,-.085,.004,'#3c4529');
  p.shape(C.black,c=>{c.moveTo(-.027,-.13);c.lineTo(-.055,-.12);c.lineTo(-.055,-.06);c.lineTo(-.027,-.05);c.lineTo(-.04,-.075);c.lineTo(-.04,-.105);c.closePath();});
  p.box(-.017,-.4,.017,-.16,C.steelDk);
  if(p.detail)for(let i=0;i<6;i++)p.disc(0,-.375+i*.036,.006,C.out,false);
  p.box(-.007,-.52,.007,-.4,C.black);p.box(-.012,-.525,.012,-.5,C.black);
  p.rod(-.004,-.41,-.045,-.3,.008,C.steelDk);p.rod(.004,-.41,.045,-.3,.008,C.steelDk);
 }},
 sniper:{grip:'long',holster:'back',swing:null,support:-.27,muzzle:-.69,rear:.18,kick:1.3,burst:1,paint:p=>{
  p.poly(C.poly,-.016,-.36,.018,-.36,.02,-.02,.03,.06,.052,.18,-.026,.18,-.024,.04,-.018,-.02);
  p.disc(.012,.075,.012,C.out,false);p.hi(-.01,-.34,-.01,-.04,.006,C.polyHi);
  p.box(-.016,-.18,.016,-.04,C.black);p.rod(.014,-.07,.045,-.06,.008,C.black);p.disc(.047,-.06,.01,C.black);
  p.box(-.006,-.65,.006,-.36,C.black);p.box(-.013,-.69,.013,-.645,C.black);p.hi(-.013,-.665,.013,-.665,.004,C.blackHi);
  scope(p,-.27,-.03,-.04,.016);
 }},
 'heavy-rifle':{grip:'long',holster:'back',swing:null,support:-.28,muzzle:-.77,rear:.19,kick:1.8,burst:1,paint:p=>{
  p.poly(C.black,-.022,-.02,.022,-.02,.03,.06,.056,.19,-.03,.19,-.026,.04);p.hi(-.016,.02,-.02,.17,.006,C.blackHi);
  pistolGrip(p,-.004,C.black);
  p.box(-.026,-.24,.024,-.0,C.steelDk);p.box(.024,-.16,.066,-.08,C.steelDk);p.hi(-.018,-.23,-.018,-.01,.006,C.steel);
  p.box(-.013,-.71,.013,-.24,C.steelDk);p.hi(-.006,-.7,-.006,-.25,.005,C.steel);
  p.box(-.032,-.77,.032,-.705,C.black);if(p.detail)for(const y of [-.755,-.737,-.719])p.hi(-.032,y,.032,y,.006,'#0c0d0e');
  p.rod(-.006,-.6,-.026,-.47,.01,C.steelDk);p.rod(.006,-.6,.026,-.47,.01,C.steelDk);
  scope(p,-.27,-.03,-.046,.019);
 }},
 // Brass body, twin rails and glowing cyan coils.
 railgun:{grip:'long',holster:'back',swing:null,support:-.2,muzzle:-.6,rear:.12,kick:1.6,burst:1,paint:(p,a)=>{
  p.poly(C.brassDk,-.03,-.01,.03,-.01,.036,.06,.024,.12,-.026,.12,-.034,.06);pistolGrip(p,-.004,C.grip);
  p.box(-.036,-.2,.034,-.0,C.brass);p.hi(-.026,-.19,-.026,-.01,.007,C.brassHi);
  p.box(-.03,-.6,-.012,-.2,C.steelDk);p.box(.01,-.6,.028,-.2,C.steelDk);
  const glow=.35+.65*a.glow,c=p.c;c.save();c.globalAlpha*=glow;c.fillStyle=C.cyan;c.fillRect(-.012,-.58,.022,.38);c.globalAlpha*=.5;c.fillStyle=C.cyanHi;c.fillRect(-.005,-.58,.008,.38);c.restore();
  for(let i=0;i<5;i++){const y=-.25-i*.075;p.box(-.038,y-.016,.036,y,C.brassDk);if(p.detail){c.save();c.globalAlpha*=glow;p.hi(-.03,y-.008,.028,y-.008,.006,C.cyan);c.restore();}}
  p.disc(.0,-.1,.016,C.cyan);
 }},
} satisfies Record<string,WeaponArt>;

// ── Melee ───────────────────────────────────────────────────────────────────────────────────────────────────────
const haft=(p:Painter,y0:number,y1:number,w:number,fill:string=C.wood)=>{p.rod(0,y0,0,y1,w,fill);p.hi(-w*.25,y0-.01,-w*.25,y1+.01,w*.3,C.woodHi);};
const wrap=(p:Painter,y0:number,y1:number,w:number)=>{p.box(-w/2,y1,w/2,y0,C.leather);if(p.detail)for(let y=y1+.012;y<y0;y+=.016)p.hi(-w/2,y,w/2,y-.008,.004,C.out);};

const MELEE={
 stick:{grip:'one-hand',holster:'back',swing:'slash',support:null,muzzle:-.44,rear:.06,kick:0,burst:1,paint:p=>{
  p.shape(C.wood,c=>{c.moveTo(-.012,.06);c.lineTo(-.014,-.12);c.lineTo(-.02,-.2);c.lineTo(-.012,-.3);c.lineTo(-.012,-.44);c.lineTo(.01,-.44);c.lineTo(.012,-.28);c.lineTo(.018,-.18);c.lineTo(.012,-.1);c.lineTo(.012,.06);c.closePath();});
  p.hi(-.006,.04,-.008,-.42,.005,C.woodHi);p.disc(.02,-.23,.008,C.woodDk);p.disc(-.017,-.34,.006,C.woodDk);
 }},
 knife:{grip:'one-hand',holster:'hip',swing:'stab',support:null,muzzle:-.18,rear:.05,kick:0,burst:1,paint:p=>{
  wrap(p,.05,-.03,.024);p.box(-.022,-.04,.022,-.028,C.brass);
  p.poly(C.steel,-.012,-.04,.013,-.04,.016,-.12,.0,-.18,-.012,-.135);p.hi(-.004,-.05,-.004,-.15,.005,C.steelHi);
 }},
 club:{grip:'one-hand',holster:'back',swing:'chop',support:null,muzzle:-.38,rear:.06,kick:0,burst:1,paint:p=>{
  p.shape(C.wood,c=>{c.moveTo(-.012,.06);c.lineTo(-.016,-.12);c.lineTo(-.04,-.28);c.quadraticCurveTo(-.045,-.38,.0,-.385);c.quadraticCurveTo(.045,-.38,.04,-.28);c.lineTo(.016,-.12);c.lineTo(.012,.06);c.closePath();});
  p.hi(-.006,.04,-.022,-.3,.007,C.woodHi);wrap(p,.06,-.03,.028);
  if(p.detail)for(const [x,y] of [[-.025,-.3],[.022,-.28],[-.005,-.34],[.018,-.35],[-.028,-.24],[.03,-.22]] as const)p.disc(x,y,.007,C.steelHi);
 }},
 machete:{grip:'one-hand',holster:'hip',swing:'slash',support:null,muzzle:-.38,rear:.05,kick:0,burst:1,paint:p=>{
  p.box(-.013,-.035,.013,.05,C.black);p.hi(-.006,.04,-.006,-.025,.005,C.blackHi);
  p.poly(C.steel,-.016,-.035,.016,-.035,.036,-.33,.012,-.38,-.018,-.33);
  p.hi(-.012,-.04,-.014,-.32,.006,C.steelHi);p.hi(.026,-.25,.034,-.32,.004,'#e7edf1');
 }},
 // A red-painted pry bar: a split claw at the back, a hook in front.
 crowbar:{grip:'one-hand',holster:'back',swing:'slash',support:null,muzzle:-.4,rear:.1,kick:0,burst:1,paint:p=>{
  const c=p.c,w=.02;c.lineCap='round';c.lineJoin='round';
  const bar=()=>{c.beginPath();c.moveTo(-.006,.08);c.lineTo(.0,-.3);c.quadraticCurveTo(.004,-.39,.05,-.39);c.quadraticCurveTo(.08,-.385,.075,-.35);};
  bar();c.strokeStyle=C.out;c.lineWidth=w+p.ow*2;c.stroke();bar();c.strokeStyle=C.red;c.lineWidth=w;c.stroke();
  c.lineCap='butt';p.hi(-.006,.06,-.004,-.29,.006,C.redHi);
  p.poly(C.steelDk,-.016,.07,-.004,.07,-.008,.11);p.poly(C.steelDk,.0,.07,.012,.07,.008,.11);
 }},
 hatchet:{grip:'one-hand',holster:'hip',swing:'chop',support:null,muzzle:-.3,rear:.06,kick:0,burst:1,paint:p=>{
  haft(p,.06,-.28,.022);
  p.poly(C.steel,-.012,-.2,.016,-.2,.07,-.18,.084,-.25,.078,-.305,.016,-.275,-.012,-.275);
  p.hi(.068,-.19,.08,-.29,.006,'#e7edf1');p.box(-.03,-.27,-.012,-.205,C.steelDk);
 }},
 saber:{grip:'one-hand',holster:'hip',swing:'slash',support:null,muzzle:-.46,rear:.06,kick:0,burst:1,paint:p=>{
  const c=p.c;wrap(p,.05,-.03,.02);
  c.lineCap='round';c.beginPath();c.moveTo(-.005,.06);c.quadraticCurveTo(.06,.02,.03,-.04);c.strokeStyle=C.out;c.lineWidth=.014+p.ow*2;c.stroke();c.strokeStyle=C.brass;c.lineWidth=.014;c.stroke();c.lineCap='butt';
  p.box(-.03,-.044,.034,-.03,C.brass);
  p.shape(C.steel,k=>{k.moveTo(-.011,-.04);k.quadraticCurveTo(-.03,-.26,-.06,-.46);k.quadraticCurveTo(-.02,-.3,.011,-.04);k.closePath();});
  p.hi(-.002,-.06,-.04,-.38,.005,C.steelHi);
 }},
 [BATTLE_AXE_KIND]:{grip:'heavy',holster:'back',swing:'axe-sweep',support:.07,muzzle:-.53,rear:.12,kick:0,burst:1,paint:p=>{
  haft(p,.12,-.5,.026);wrap(p,.12,.03,.03);
  for(const s of [1,-1])p.shape(C.steel,c=>{c.moveTo(.012*s,-.35);c.quadraticCurveTo(.05*s,-.34,.085*s,-.3);c.quadraticCurveTo(.12*s,-.42,.085*s,-.54);c.quadraticCurveTo(.05*s,-.5,.012*s,-.49);c.closePath();});
  p.hi(.08,-.31,.098,-.53,.006,'#e7edf1');p.hi(-.08,-.31,-.098,-.53,.006,'#e7edf1');
  p.poly(C.steelDk,-.016,-.5,.016,-.5,.0,-.56);p.box(-.018,-.48,.018,-.36,C.steelDk);
 }},
 [SPEAR_KIND]:{grip:'polearm',holster:'back',swing:'thrust',support:-.27,muzzle:-.82,rear:.3,kick:0,burst:1,paint:p=>{
  haft(p,.3,-.64,.019);wrap(p,-.6,-.66,.024);
  p.poly(C.steel,.0,-.82,.024,-.72,.012,-.65,-.012,-.65,-.024,-.72);p.hi(.0,-.8,.0,-.67,.005,C.steelHi);
 }},
 'war-hammer':{grip:'heavy',holster:'back',swing:'chop',support:.07,muzzle:-.55,rear:.12,kick:0,burst:1,paint:p=>{
  haft(p,.12,-.44,.026);wrap(p,.12,.03,.03);
  p.box(-.062,-.5,.072,-.4,C.steelDk);p.box(-.07,-.495,-.05,-.405,C.steel);p.box(.06,-.495,.08,-.405,C.steel);
  p.hi(-.04,-.49,.05,-.49,.006,C.steel);p.poly(C.steelDk,-.014,-.5,.014,-.5,.0,-.555);
 }},
 halberd:{grip:'polearm',holster:'back',swing:'spin',support:-.29,muzzle:-.88,rear:.3,kick:0,burst:1,paint:p=>{
  haft(p,.3,-.7,.019);
  p.shape(C.steel,c=>{c.moveTo(.01,-.56);c.lineTo(.07,-.54);c.quadraticCurveTo(.11,-.6,.1,-.7);c.lineTo(.01,-.67);c.closePath();});
  p.poly(C.steelDk,-.01,-.585,-.06,-.64,-.01,-.635);
  p.poly(C.steel,.0,-.88,.014,-.71,-.014,-.71);p.hi(.088,-.6,.092,-.68,.006,'#e7edf1');
 }},
} satisfies Record<string,WeaponArt>;

export const WEAPON_ART:Record<WeaponKind,WeaponArt>={...FIREARMS,...MELEE} as Record<WeaponKind,WeaponArt>;

// ── Poses ───────────────────────────────────────────────────────────────────────────────────────────────────────
export interface V{x:number;y:number}
export interface HeroLook{
 body:HeroBody;weapon:WeaponKind|null;
 /** The weapon is in the hands (a fight); otherwise it hangs on the back or the hip. */
 drawn:boolean;
 /** Wall ms since the latest attack started, or null. */
 attackMs:number|null;
 walkPhase:number;walkAmp:number;timeMs:number;
}
export interface Pose{weapon:{x:number;y:number;angle:number;sx:number;sy:number}|null;behindBody:boolean;right:V;left:V;muzzle:V|null;
 /** Tip of a melee weapon (for the swing trail). */
 tip:V|null}
export const SHOULDER={right:{x:.19,y:-.035},left:{x:-.185,y:-.03}} as const;
export const ATTACK_MS={slash:420,stab:340,thrust:460,'axe-sweep':280,spin:300,chop:560} as const;
const ease=(t:number)=>t<.5?2*t*t:1-(-2*t+2)**2/2,out=(t:number)=>1-(1-t)**3;
const lerp=(a:number,b:number,t:number)=>a+(b-a)*t;
const SPIN_EXTEND=.12,SPIN_RECOVER=.2;
function bodyTurn(look:HeroLook):number{
 if(!look.drawn||look.weapon!=='halberd'||look.attackMs===null)return 0;
 const progress=(look.attackMs/ATTACK_MS.spin-SPIN_EXTEND)/(1-SPIN_EXTEND-SPIN_RECOVER);
 return Math.PI*2*Math.max(0,Math.min(1,progress));
}
const rot=(v:V,a:number):V=>({x:v.x*Math.cos(a)-v.y*Math.sin(a),y:v.x*Math.sin(a)+v.y*Math.cos(a)});
const along=(w:{x:number;y:number;angle:number;sx:number;sy:number},local:V):V=>{const r=rot({x:local.x*w.sx,y:local.y*w.sy},w.angle);return {x:w.x+r.x,y:w.y+r.y};};
/** Gun recoil 1→0 per shot of the burst. */
export function recoil(art:WeaponArt,ms:number|null):number{if(ms===null||art.kick===0||ms<0)return 0;let k=0;for(let i=0;i<art.burst;i++){const t=(ms-i*70)/90;if(t>=0&&t<1)k=Math.max(k,1-t);}return k;}
/** Where the hands and the weapon are for this frame. Everything is in the body frame (unit sprite box, facing −y). */
export function heroPose(look:HeroLook):Pose{
 const art=look.weapon?WEAPON_ART[look.weapon]:null,swingArm=Math.sin(look.walkPhase)*.045*look.walkAmp;
 const rest:Pose={weapon:null,behindBody:false,right:{x:.245,y:.11-swingArm},left:{x:-.235,y:.115+swingArm},muzzle:null,tip:null};
 if(!art)return rest;
 if(!look.drawn){
  if(art.holster==='hip'){const w={x:.2,y:.15,angle:Math.PI+.25,sx:.85,sy:.85};return {...rest,weapon:w};}
  const mid=(art.rear+art.muzzle)/2,a=.62,c=rot({x:0,y:mid},a),w={x:.06-c.x,y:.15-c.y,angle:a,sx:1,sy:1};
  return {...rest,weapon:w,behindBody:look.body==='medic'};
 }
 const ms=look.attackMs,swing=art.swing;
 let w={x:0,y:0,angle:0,sx:1,sy:1},freeLeft:V|null=null;
 switch(art.grip){
  case 'pistol':{const k=recoil(art,ms);w={x:.2,y:-.2+.035*k,angle:-.06-.25*k,sx:1,sy:1};freeLeft={x:-.17,y:-.13};break;}
  case 'long':{const k=recoil(art,ms);w={x:.155,y:-.1+.04*k*art.kick,angle:-.04-.1*k*art.kick,sx:1,sy:1};break;}
  case 'one-hand':{
   const at=(phi:number,r=.175)=>({x:SHOULDER.right.x+r*Math.sin(phi),y:SHOULDER.right.y-r*Math.cos(phi)});
   let theta=.3,reach=.175,lift=0;
   if(ms!==null&&swing&&ms<ATTACK_MS[swing]){const t=ms/ATTACK_MS[swing];
    if(swing==='stab'){const k=t<.1?-ease(t/.1)*.3:t<.35?lerp(-.3,1,out((t-.1)/.25)):1-ease((t-.35)/.65);theta=.3-.3*Math.max(0,k);reach=.175+.17*k;}
    else if(swing==='chop'){lift=t<.3?ease(t/.3):t<.48?1-out((t-.3)/.18):0;theta=t<.3?lerp(.3,.1,ease(t/.3)):t<.48?lerp(.1,-.25,out((t-.3)/.18)):lerp(-.25,.3,ease((t-.48)/.52));reach=t<.3?.175:t<.48?lerp(.175,.24,out((t-.3)/.18)):lerp(.24,.175,ease((t-.48)/.52));}
    else{const from=1.15,to=-1.05;theta=t<.12?lerp(.3,from,ease(t/.12)):t<.42?lerp(from,to,out((t-.12)/.3)):lerp(to,.3,ease((t-.42)/.58));}
   }
   const h=at(theta*.75+.05,reach);w={x:h.x,y:h.y,angle:theta,sx:1+.25*lift,sy:1-.6*lift};freeLeft={x:-.17,y:-.17};break;}
  case 'polearm':{
   let push=0,angle=-.07,x=.155;
   if(ms!==null&&swing&&ms<ATTACK_MS[swing]){const t=ms/ATTACK_MS[swing];
    if(swing==='thrust')push=t<.12?-.05*ease(t/.12):t<.35?lerp(-.05,.2,out((t-.12)/.23)):.2*(1-ease((t-.35)/.65));
    if(swing==='spin'){
     const extend=ease(Math.min(1,t/SPIN_EXTEND,(1-t)/SPIN_RECOVER));
     push=.16*extend;angle=lerp(-.07,0,extend);x=lerp(.155,.06,extend);
    }}
   const d=rot({x:0,y:-push},angle);w={x:x+d.x,y:-.05+d.y,angle,sx:1,sy:1};break;}
  case 'heavy':{
   let angle=.18,lift=0,y=-.13;
   if(ms!==null&&swing&&ms<ATTACK_MS[swing]){const t=ms/ATTACK_MS[swing];
    if(swing==='axe-sweep'){
     const halfArc=BATTLE_AXE_SWING_DEGREES*Math.PI/360,windup=.2,followThrough=.62;
     const progress=(t-windup)/(followThrough-windup);
     const sweep=lerp(halfArc,-halfArc,ease(Math.max(0,Math.min(1,progress))));
     const extend=ease(Math.min(1,t/windup,(1-t)/(1-followThrough)));
     const hand=rot({x:0,y:-.24},sweep);
     w={x:lerp(.12,hand.x,extend),y:lerp(-.13,hand.y,extend),angle:lerp(.18,sweep,extend),sx:1,sy:1};
     break;
    }
    lift=t<.32?ease(t/.32):t<.46?1-out((t-.32)/.14):0;
    angle=t<.32?lerp(.18,.05,ease(t/.32)):t<.46?lerp(.05,-.12,out((t-.32)/.14)):lerp(-.12,.18,ease((t-.46)/.54));
    y=t<.32?lerp(-.13,-.02,ease(t/.32)):t<.46?lerp(-.02,-.24,out((t-.32)/.14)):lerp(-.24,-.13,ease((t-.46)/.54));}
   w={x:.12,y,angle,sx:1+.3*lift,sy:1-.65*lift};break;}
 }
 const right=along(w,{x:.0,y:.0}),left=freeLeft??along(w,art.grip==='pistol'?{x:-.03,y:.02}:{x:-.004,y:art.support??0});
 return {weapon:w,behindBody:false,right,left,muzzle:art.kick>0?along(w,{x:0,y:art.muzzle}):null,tip:art.kick>0?null:along(w,{x:0,y:art.muzzle})};
}

// ── Body ────────────────────────────────────────────────────────────────────────────────────────────────────────
/** Painted arms cut out of each body, in the 314 px atlas cell (they are replaced by code arms). */
const ARM_MASKS:Record<HeroBody,number[][]>={
 hero:[[198,0,314,0,314,212,262,206,246,196,240,176,238,128,206,122],[30,150,96,150,104,168,106,218,30,218]],
 medic:[[58,150,92,150,96,176,96,242,58,242],[226,150,262,150,262,214,228,214]],
};
const LOOK:Record<HeroBody,{coat:string;coatHi:string;sleeve:string;cuff:string;glove:string}>={
 hero:{coat:'#344f39',coatHi:'#4b6f50',sleeve:'#4a2f22',cuff:'#4a2f22',glove:'#352116'},
 medic:{coat:'#ddd0b3',coatHi:'#f4ecd8',sleeve:'#4f7c64',cuff:'#4f7c64',glove:'#5a3b26'},
};
/** The atlas body without its painted arms; null where an offscreen 2D canvas is unavailable (then the plain sprite is drawn). */
export function armlessBody(atlas:CanvasImageSource,rect:{x:number;y:number;width:number;height:number},body:HeroBody):HTMLCanvasElement|null{
 if(typeof document==='undefined')return null;const canvas=document.createElement('canvas'),c=typeof canvas.getContext==='function'?canvas.getContext('2d'):null;if(!c)return null;
 canvas.width=rect.width;canvas.height=rect.height;c.drawImage(atlas,rect.x,rect.y,rect.width,rect.height,0,0,rect.width,rect.height);
 const k=rect.width/314;c.globalCompositeOperation='destination-out';c.fillStyle='#000';
 for(const m of ARM_MASKS[body]){c.beginPath();c.moveTo(m[0]!*k,m[1]!*k);for(let i=2;i<m.length;i+=2)c.lineTo(m[i]!*k,m[i+1]!*k);c.closePath();c.fill();}
 c.globalCompositeOperation='source-over';return canvas;
}

function arm(p:Painter,body:HeroBody,shoulder:V,hand:V,side:1|-1){
 const look=LOOK[body],dx=hand.x-shoulder.x,dy=hand.y-shoulder.y,d=Math.hypot(dx,dy)||1e-6,seg=.17,bend=Math.min(.045,d<seg*2?Math.sqrt(seg*seg-(d/2)**2):0);
 let nx=-dy/d,ny=dx/d;if(nx*side<0){nx=-nx;ny=-ny;}
 const elbow={x:(shoulder.x+hand.x)/2+nx*bend,y:(shoulder.y+hand.y)/2+ny*bend},c=p.c;c.lineCap='round';c.lineJoin='round';
 const at=(t:number):V=>({x:elbow.x+(hand.x-elbow.x)*t,y:elbow.y+(hand.y-elbow.y)*t});
 const stroke=(a:V,b:V,w:number,color:string)=>{c.beginPath();c.moveTo(a.x,a.y);c.lineTo(b.x,b.y);c.strokeStyle=color;c.lineWidth=w;c.stroke();};
 stroke(shoulder,elbow,.08+p.ow*2,C.out);stroke(elbow,hand,.064+p.ow*2,C.out);
 stroke(shoulder,elbow,.08,look.coat);stroke(elbow,hand,.064,look.coat);
 if(p.detail)stroke({x:shoulder.x-.01*side,y:shoulder.y-.008},{x:elbow.x-.01*side,y:elbow.y-.008},.018,look.coatHi);
 const w0=at(.7),w1=at(.86);c.lineCap='butt';stroke(w0,w1,.062+p.ow*2,C.out);stroke(w0,w1,.062,look.cuff);
}
function boots(p:Painter,look:HeroLook){
 const s=Math.sin(look.walkPhase)*look.walkAmp,c=p.c;
 for(const [x,k] of [[-.078,s],[.078,-s]] as const){const y=.365+.055*k;c.beginPath();c.ellipse(x,y,.034,.052,0,0,Math.PI*2);c.fillStyle='#2b1a10';c.fill();c.lineWidth=p.ow;c.strokeStyle=C.out;c.stroke();
  if(p.detail){c.beginPath();c.ellipse(x-.008,y+.012,.014,.022,0,0,Math.PI*2);c.fillStyle='#4a3020';c.fill();}}
}
function weaponAt(p:Painter,art:WeaponArt,w:NonNullable<Pose['weapon']>,anim:Anim,sheathed:boolean){
 const c=p.c;c.save();c.translate(w.x,w.y);c.rotate(w.angle);c.scale(w.sx,w.sy);
 const tucked=sheathed&&art.holster==='hip'&&(art.kick>0||art.swing==='slash'||art.swing==='stab');
 if(tucked){c.save();c.beginPath();c.rect(-1,-.035,2,1.2);c.clip();art.paint(p,anim);c.restore();}else art.paint(p,anim);
 if(sheathed&&art.holster==='hip'){if(art.kick>0)p.poly(C.leather,-.03,-.03,.03,-.03,.026,art.muzzle-.01,-.026,art.muzzle-.01);
  else if(art.swing==='slash'||art.swing==='stab'){p.poly(C.leather,-.022,-.04,.026,-.04,.03,art.muzzle*.8,.008,art.muzzle-.012,-.024,art.muzzle*.85);p.hi(-.012,-.05,-.014,art.muzzle*.8,.006,C.leatherHi);p.poly(C.brass,.03,art.muzzle*.8,.008,art.muzzle-.012,-.024,art.muzzle*.85,-.02,art.muzzle*.78,.029,art.muzzle*.74);}}
 c.restore();
}
export interface PaintResult{muzzle:Position|null}
/**
 * Paints one hero at screen (x,y), sprite size `size` px, turned by `angle` (0 = facing up). `body` is the armless body
 * from armlessBody(); the returned muzzle is in screen pixels.
 */
export function paintHero(c:Ctx,body:CanvasImageSource,look:HeroLook,x:number,y:number,size:number,angle:number):PaintResult{
 const pose=heroPose(look),art=look.weapon?WEAPON_ART[look.weapon]:null,ow=Math.max(.7,Math.min(1.3,size/55))/size,p=new Painter(c,ow,size>=34);
 const lastShot=look.attackMs===null?1e9:look.attackMs,anim:Anim={pump:look.weapon==='shotgun'&&lastShot>160&&lastShot<460?Math.sin((lastShot-160)/300*Math.PI):0,glow:look.weapon==='railgun'?(lastShot<600?1-lastShot/600:0)*.8+.2+.2*Math.sin(look.timeMs/260):0};
 const bob=Math.abs(Math.sin(look.walkPhase))*look.walkAmp,sway=Math.sin(look.walkPhase)*.035*look.walkAmp;
 const turn=bodyTurn(look);
 c.save();c.translate(x,y);c.rotate(angle+turn);c.scale(size,size);
 c.save();c.globalAlpha*=.14;c.fillStyle='#000';c.beginPath();c.ellipse(.035,.1,.27,.31,0,0,Math.PI*2);c.fill();c.restore();
 boots(p,look);
 if(art&&pose.weapon&&pose.behindBody)weaponAt(p,art,pose.weapon,anim,true);
 const handR=pose.right,handL=pose.left;
 const hanging=(h:V,s:V)=>h.y>s.y+.04;
 if(!hanging(handL,SHOULDER.left))arm(p,look.body,SHOULDER.left,handL,-1);if(!hanging(handR,SHOULDER.right))arm(p,look.body,SHOULDER.right,handR,1);
 c.save();c.rotate(sway);c.scale(1+.018*bob,1+.018*bob);c.drawImage(body,-.5,-.5,1,1);c.restore();
 if(art&&pose.weapon&&!look.drawn&&!pose.behindBody)weaponAt(p,art,pose.weapon,anim,true);
 if(hanging(handL,SHOULDER.left))arm(p,look.body,SHOULDER.left,handL,-1);if(hanging(handR,SHOULDER.right))arm(p,look.body,SHOULDER.right,handR,1);
 if(art?.swing&&look.drawn&&look.attackMs!==null&&look.attackMs<ATTACK_MS[art.swing]){
  // The swing trail follows where the weapon tip was over the last ~110 ms.
  const tips:V[]=[];
  for(let i=0;i<=6;i++){
   const ms=look.attackMs-i*18;if(ms<0)break;
   const previous={...look,attackMs:ms},tip=heroPose(previous).tip;
   if(tip)tips.push(rot(tip,bodyTurn(previous)-turn));
  }
  let travel=0;for(let i=1;i<tips.length;i++)travel+=Math.hypot(tips[i]!.x-tips[i-1]!.x,tips[i]!.y-tips[i-1]!.y);
  if(tips.length>2&&travel>.12){c.save();c.lineCap='round';for(let i=1;i<tips.length;i++){const a=tips[i-1]!,b=tips[i]!;c.globalAlpha=.42*(1-i/tips.length);c.strokeStyle='#F2E6CC';c.lineWidth=.05*(1-i/tips.length)+.01;c.beginPath();c.moveTo(a.x,a.y);c.lineTo(b.x,b.y);c.stroke();}c.restore();}
 }
 if(art&&pose.weapon&&look.drawn)weaponAt(p,art,pose.weapon,anim,false);
 const glove=LOOK[look.body].glove;for(const h of [handL,handR]){p.disc(h.x,h.y,.027,glove);if(p.detail)p.disc(h.x-.007,h.y-.008,.01,'#6b4a33',false);}
 c.restore();
 if(!pose.muzzle)return {muzzle:null};
 const m=rot({x:pose.muzzle.x*size,y:pose.muzzle.y*size},angle);return {muzzle:{x:x+m.x,y:y+m.y}};
}

// ── Gait ────────────────────────────────────────────────────────────────────────────────────────────────────────
export interface Gait{x:number;y:number;wallMs:number;facing:number;phase:number;speed:number;seen:number}
/** Cells walked per full step cycle (two steps). */
export const STRIDE_CELLS=.9;
const wrapAngle=(a:number)=>{a=(a+Math.PI)%(Math.PI*2);if(a<0)a+=Math.PI*2;return a-Math.PI;};
/**
 * Per-actor walking state from the drawn (interpolated) positions: speed, step phase and a facing angle that turns
 * smoothly towards the aim, or else towards the direction of travel, and stays put when the actor stops.
 */
export class GaitTracker {
 private states=new Map<string,Gait>();private frame=0;
 step(id:string,pos:Position,wallMs:number,aim:number|null,reduced:boolean):Gait{
  let g=this.states.get(id);
  if(!g){g={x:pos.x,y:pos.y,wallMs,facing:aim??0,phase:0,speed:0,seen:this.frame};this.states.set(id,g);return g;}
  g.seen=this.frame;const dt=wallMs-g.wallMs,dx=pos.x-g.x,dy=pos.y-g.y,d=Math.hypot(dx,dy);
  if(dt<0||d>2){Object.assign(g,{x:pos.x,y:pos.y,wallMs,speed:0,...(aim!==null?{facing:aim}:{})});return g;}
  if(dt===0){if(aim!==null&&reduced)g.facing=aim;return g;}
  const k=Math.min(1,dt/140);g.speed+=(Math.min(20,d/dt*1000)-g.speed)*k;
  const target=aim??(d>1e-4&&g.speed>.15?Math.atan2(dy,dx)+Math.PI/2:null);
  if(target!==null)g.facing=reduced?target:wrapAngle(g.facing+wrapAngle(target-g.facing)*Math.min(1,dt/90));
  if(!reduced)g.phase=(g.phase+d/STRIDE_CELLS*Math.PI*2)%(Math.PI*4);
  g.x=pos.x;g.y=pos.y;g.wallMs=wallMs;return g;
 }
 /** Leg swing 0…1: full stride from about one cell per second. */
 static amplitude(g:Gait):number{return Math.max(0,Math.min(1,(g.speed-.12)/.9));}
 /** Forget actors that were not stepped since the previous sweep. */
 sweep(){for(const [id,g] of this.states)if(g.seen<this.frame)this.states.delete(id);this.frame++;}
}
