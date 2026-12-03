import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import {moduleAt} from '../helpers.mjs';
// run24 playtest hotfix: balance and task rules asked by the players (no ticket).
const {loadGameConfig}=await moduleAt('src/domain/config.ts');
const raw=JSON.parse(readFileSync('config/game.json','utf8')),config=loadGameConfig(raw);
const action=(c,id)=>c.catalogs.actions.find(a=>a.id===id);

test('all training is free even with legacy price settings',()=>{
 assert.deepEqual(action(config,'train-endurance').cost,{coins:0,ore:0,medkits:0});
 for(const id of ['train-shooting','train-medicine'])assert.deepEqual(action(config,id).cost,{coins:0,ore:0,medkits:0});
 // A config without the optional key keeps the old single price for every skill.
 const legacy=structuredClone(raw);delete legacy.tasks.enduranceTrainingCost;legacy.tasks.trainingCost={coins:10,ore:1,medkits:0};
 assert.deepEqual(action(loadGameConfig(legacy),'train-endurance').cost,{coins:0,ore:0,medkits:0});
 // The key is validated like any price.
 const bad=structuredClone(raw);bad.tasks.enduranceTrainingCost={coins:-1,ore:0,medkits:0};
 assert.throws(()=>loadGameConfig(bad),/INVALID_CONFIG/);
});

test('run24: both preparation phases are twice the run23 length',()=>{
 assert.equal(config.phases.preparationGameMs,360000);
 assert.equal(config.phases.tdBuildGameMs,120000);
});

test('run24: a medic walks 1.5× as fast as a defense or attack hero (roles.medicSpeedFactor), with and without the endurance bonus',async()=>{
 const {heroSpeed}=await moduleAt('src/domain/movement.ts'),{buildHelpReference}=await moduleAt('src/application/help-reference.ts');
 assert.equal(config.roles.medicSpeedFactor,1.5);
 const hero=(role,endurance=0)=>({role,skills:{shooting:0,endurance,medicine:0}});
 for(const endurance of [0,10,20,50]){const soldier=heroSpeed(hero('defense',endurance),config);
  assert.equal(heroSpeed(hero('attack',endurance),config),soldier);assert.ok(Math.abs(heroSpeed(hero('medic',endurance),config)-1.5*soldier)<1e-12,String(endurance));}
 assert.equal(heroSpeed(hero('defense'),config),1);assert.equal(heroSpeed(hero('medic'),config),1.5);
 // Without the key every role walks alike (configs written before run24); the key is bounded to 1…2.
 const legacy=structuredClone(raw);delete legacy.roles.medicSpeedFactor;assert.equal(heroSpeed(hero('medic'),loadGameConfig(legacy)),1);
 const bad=structuredClone(raw);bad.roles.medicSpeedFactor=3;assert.throws(()=>loadGameConfig(bad),/INVALID_CONFIG/);
 assert.ok(buildHelpReference(config).roles.find(r=>r.id==='medic').text.includes('Ходит в 1,5 раза быстрее'));
});
