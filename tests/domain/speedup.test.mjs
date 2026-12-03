import test from 'node:test';
import assert from 'node:assert/strict';
import {moduleAt} from '../helpers.mjs';

const {consumeWork,markContribution,rotateContribution,speedupActive,speedupLeftMs}=await moduleAt('src/domain/speedup.ts');
const DAY=86_400_000,LIMIT=14_400_000;
const config={activity:{inactiveWallMs:600_000,speedupDailyGameMs:LIMIT}};
const world=(phase='preparation',wall=10*DAY)=>{const w={phase,lastObservedWallMs:wall,players:[]};w.players.push({joined:true,manualPassive:false,lastEngagementWallMs:wall});return w;};

test('an active hero with a fresh profile works at x4 and spends daily x4 time', () => {
 const w=world(),p=w.players[0];
 assert.equal(speedupActive(p,w,config),true);
 assert.equal(consumeWork(p,w,config,50),200);
 assert.equal(speedupLeftMs(p,w,config),LIMIT-50);
});

test('a passive hero always works at x1 and spends nothing', () => {
 const w=world(),p=w.players[0];p.lastEngagementWallMs=w.lastObservedWallMs-600_001;
 assert.equal(consumeWork(p,w,config,50),50);
 assert.equal(speedupLeftMs(p,w,config),LIMIT);
 p.lastEngagementWallMs=w.lastObservedWallMs;p.manualPassive=true;
 assert.equal(consumeWork(p,w,config,50),50);
});

test('x4 needs a contribution in the previous wave: the first wave is a grace wave, an idle wave ends it', () => {
 const w=world(),p=w.players[0];
 rotateContribution(w); // wave 1 settled with no contribution
 assert.equal(p.speedup.eligible,false);
 assert.equal(consumeWork(p,w,config,50),50);
 w.phase='hero-defense';markContribution(w,p,config);rotateContribution(w); // wave 2: real contribution
 assert.equal(p.speedup.eligible,true);
 w.phase='preparation';
 assert.equal(consumeWork(p,w,config,50),200);
 rotateContribution(w); // wave 3: idle again
 assert.equal(speedupActive(p,w,config),false);
});

test('only an active hero in a wave phase contributes', () => {
 const w=world('preparation'),p=w.players[0];
 markContribution(w,p,config);assert.equal(p.speedup?.contributed??false,false,'preparation work is not a contribution');
 w.phase='hero-defense';p.lastEngagementWallMs=w.lastObservedWallMs-600_001;
 markContribution(w,p,config);assert.equal(p.speedup?.contributed??false,false,'a passive hero firing on its own is not a contribution');
 p.lastEngagementWallMs=w.lastObservedWallMs;
 markContribution(w,p,config);assert.equal(p.speedup.contributed,true);
});

test('daily x4 time is capped at four hours, splits one step across the cap and resets on a new wall day', () => {
 const w=world(),p=w.players[0];
 assert.equal(consumeWork(p,w,config,LIMIT-30),(LIMIT-30)*4);
 assert.equal(consumeWork(p,w,config,50),30*4+20,'the step that crosses the cap is mixed');
 assert.equal(consumeWork(p,w,config,50),50,'after the cap work is x1');
 assert.equal(speedupActive(p,w,config),false);
 w.lastObservedWallMs+=DAY;p.lastEngagementWallMs=w.lastObservedWallMs;
 assert.equal(speedupLeftMs(p,w,config),LIMIT);
 assert.equal(consumeWork(p,w,config,50),200,'a new wall day restores the allowance');
});
