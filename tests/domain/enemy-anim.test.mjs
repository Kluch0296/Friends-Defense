import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync,readdirSync,statSync} from 'node:fs';import {moduleAt} from '../helpers.mjs';
const {ENEMY_KINDS}=await moduleAt('src/shared/enemies.ts');
const {parseAnimMeta,walkFrame,attackFrame,pickFrame,ATTACK_FRAME_MS,ATTACK_LEAD_FRAMES}=await moduleAt('web/enemy-anim.ts');
const packed=JSON.parse(readFileSync('public/art/enemies/anim.json','utf8'));
const ORIGINAL=['runner','fighter','brute','frost-resistant'];

test('the packed animation covers every new monster with consistent numbers and files',()=>{
 const meta=parseAnimMeta(packed);
 assert.deepEqual([...meta.keys()].sort(),ENEMY_KINDS.filter(k=>!ORIGINAL.includes(k)).sort());
 for(const [kind,m] of meta){
  for(const part of ['walk','attack']){
   const file=`public/art/enemies/${kind}-${part}.webp`,size=statSync(file).size;
   assert.ok(size>1000&&size<400_000,file+' is a packed strip ('+size+' B)');
  }
  assert.ok(m.attack.hitFrame<m.attack.frames,kind+' hit frame is inside the clip');
 }
});
test('the whole packed set stays small enough to ship (≤4 MB)',()=>{
 const total=readdirSync('public/art/enemies').reduce((s,n)=>s+statSync('public/art/enemies/'+n).size,0);
 assert.ok(total<4_000_000,'enemy art is '+total+' B');
});
test('strips are WebP with the width of frames × frame size',()=>{
 for(const [kind,m] of Object.entries(packed.monsters))for(const [part,frames] of [['walk',m.walk.frames],['attack',m.attack.frames]]){
  const b=readFileSync(`public/art/enemies/${kind}-${part}.webp`);
  assert.equal(b.toString('latin1',0,4),'RIFF');assert.equal(b.toString('latin1',8,12),'WEBP');
  // VP8X (alpha) keeps the canvas size at bytes 24..29 as 24-bit (w-1,h-1)
  assert.equal(b.toString('latin1',12,16),'VP8X',kind+' keeps its alpha channel');
  const w=1+b.readUIntLE(24,3),h=1+b.readUIntLE(27,3);
  assert.equal(w,m.frame*frames,kind+' '+part+' width');assert.equal(h,m.frame,kind+' '+part+' height');
 }
});
test('malformed animation metadata is rejected and unknown kinds are skipped',()=>{
 assert.throws(()=>parseAnimMeta(null));assert.throws(()=>parseAnimMeta({}));
 const good={frame:128,walk:{frames:8},attack:{frames:10,hitFrame:5}};
 assert.equal(parseAnimMeta({monsters:{'no-such-monster':good}}).size,0);
 assert.throws(()=>parseAnimMeta({monsters:{captain:{...good,frame:9999}}}));
 assert.throws(()=>parseAnimMeta({monsters:{captain:{...good,attack:{frames:10,hitFrame:10}}}}));
 assert.throws(()=>parseAnimMeta({monsters:{captain:{...good,walk:{frames:0}}}}));
});
test('the walk frame follows the gait phase and a standing monster shows frame 0',()=>{
 assert.equal(walkFrame(0,1,8),0);assert.equal(walkFrame(Math.PI*2,1,8),4);assert.equal(walkFrame(Math.PI*4-.001,1,8),7);
 assert.equal(walkFrame(Math.PI*4+Math.PI/2,1,8),walkFrame(Math.PI/2,1,8),'one cycle is two steps');
 assert.equal(walkFrame(2,0,8),0);assert.equal(walkFrame(NaN,1,8),0);assert.equal(walkFrame(-1,1,8)>=0,true);
});
test('the attack clip enters shortly before its hit frame and ends after the last frame',()=>{
 assert.equal(attackFrame(0,10,5),5-ATTACK_LEAD_FRAMES);
 assert.equal(attackFrame(ATTACK_FRAME_MS*ATTACK_LEAD_FRAMES,10,5),5);
 assert.equal(attackFrame(ATTACK_FRAME_MS*(10-3),10,5),null,'past the last frame');
 assert.equal(attackFrame(-1,10,5),null);assert.equal(attackFrame(NaN,10,5),null);assert.equal(attackFrame(0,10,0),0);
});
test('pickFrame plays the attack right after a hit, otherwise the walk cycle',()=>{
 const clip=n=>({image:{},frames:n}),anim={frame:128,walk:clip(8),attack:clip(10),hitFrame:5};
 assert.equal(pickFrame(anim,0,1,1).clip,anim.attack);
 assert.equal(pickFrame(anim,5000,Math.PI*2,1).clip,anim.walk);assert.equal(pickFrame(anim,5000,Math.PI*2,1).index,4);
 assert.equal(pickFrame(anim,null,0,0).index,0);
});
