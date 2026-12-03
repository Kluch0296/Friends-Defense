import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import {moduleAt,root} from '../helpers.mjs';
const {ENEMY_KINDS,ENEMY_INFO,ENEMY_ABILITIES,ENEMY_TRAITS,traitTexts}=await moduleAt('src/shared/enemies.ts');
const {FOOTPRINT,ENEMY_SPRITE,SPRITE_KEYS}=await moduleAt('web/scene.ts');
const {ENEMY_NAME}=await moduleAt('web/inspector.ts');
const {ENEMY_TONES}=await moduleAt('web/game-sounds.ts');
test('every monster kind has a name, a footprint, a sprite fallback and a sound tone',()=>{
 assert.equal(ENEMY_KINDS.length,34);
 for(const kind of ENEMY_KINDS){
  assert.ok(ENEMY_INFO[kind].name.length>0,kind+' has a name');assert.equal(ENEMY_NAME[kind],ENEMY_INFO[kind].name,kind+' inspector name');
  const footprint=FOOTPRINT[kind];assert.ok(footprint.cells>0&&footprint.minPx>0,kind+' has a footprint');
  assert.ok(SPRITE_KEYS.includes(ENEMY_SPRITE[kind]),kind+' falls back to an atlas sprite');
  const tone=ENEMY_TONES[kind];assert.ok(tone.intensity>0&&tone.pitch>0,kind+' has a tone');
 }
});
test('the four original monsters keep their footprints and tones',()=>{
 assert.deepEqual(FOOTPRINT.runner,{cells:.7,minPx:16});
 assert.deepEqual(FOOTPRINT.fighter,{cells:.7,minPx:16});
 assert.deepEqual(FOOTPRINT.brute,{cells:1,minPx:20});
 assert.deepEqual(FOOTPRINT['frost-resistant'],{cells:.85,minPx:18});
 assert.deepEqual(ENEMY_TONES.runner,{intensity:0.75,pitch:1.2});
 assert.deepEqual(ENEMY_TONES.fighter,{intensity:1,pitch:1});
 assert.deepEqual(ENEMY_TONES.brute,{intensity:1.3,pitch:0.75});
 assert.deepEqual(ENEMY_TONES['frost-resistant'],{intensity:1,pitch:0.9});
});
test('bosses are the loudest tones and footprints grow with their size',()=>{
 for(const kind of ENEMY_KINDS.filter(k=>ENEMY_INFO[k].klass==='boss'))assert.ok(ENEMY_TONES[kind].intensity>=1.8,kind+' is loud enough');
 assert.ok(FOOTPRINT['boss-dragon'].cells>FOOTPRINT['gnat-swarm'].cells);
});
test('ENEMY_ABILITIES mirrors the abilities of every enemy in config/game.json',()=>{
 const config=JSON.parse(readFileSync(root+'/config/game.json','utf8'));
 for(const enemy of config.combat.enemies){
  if(enemy.abilities===undefined)assert.equal(ENEMY_ABILITIES[enemy.kind],undefined,enemy.kind+' has no abilities in the config, so none in the browser');
  else assert.deepEqual(JSON.parse(JSON.stringify(ENEMY_ABILITIES[enemy.kind])),enemy.abilities,enemy.kind+' abilities');
 }
});
test('ENEMY_TRAITS mirrors the flying and bleedImmune flags of every enemy in config/game.json',()=>{
 const config=JSON.parse(readFileSync(root+'/config/game.json','utf8'));
 for(const enemy of config.combat.enemies){
  const expected={...(enemy.flying?{flying:true}:{}),...(enemy.bleedImmune?{bleedImmune:true}:{})};
  assert.deepEqual(ENEMY_TRAITS[enemy.kind]??{},expected,enemy.kind+' traits');
 }
});
test('traits read as Russian lines and most monsters have none',()=>{
 assert.deepEqual(traitTexts('wraith'),['Летает: шипы его не задевают и не срабатывают от него']);
 assert.deepEqual(traitTexts('bone-knight'),['Не кровоточит от шипов']);
 assert.deepEqual(traitTexts('runner'),[]);
});
