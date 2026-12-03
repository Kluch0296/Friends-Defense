import test from 'node:test';
import assert from 'node:assert/strict';
import {moduleAt} from '../helpers.mjs';
import {syntaxCases} from '../command-syntax-fixtures.mjs';

const {parseRussianCommand:parse}=await moduleAt('src/adapters/command-parser.ts');
const {parseDiscordSlash:slash}=await moduleAt('src/adapters/discord-slash.ts');

test('text parser preserves exact accepted opaque selector values',()=>{
 const decomposed='Cafe\u0301';
 assert.deepEqual(parse('!купить odd@id'),{type:'buy',catalogId:'odd@id'});
 assert.deepEqual(parse('!купить '+decomposed),{type:'buy',catalogId:decomposed});
 assert.deepEqual(parse('!экипировать '+decomposed),{type:'equip',selector:decomposed});
 assert.deepEqual(parse('!помочь odd@id'),{type:'revive',selector:'odd@id'});
});

test('command lexeme normalization does not alter opaque selectors',()=>{
 const decomposed='Cafe\u0301';
 assert.deepEqual(parse('  !КУПИТЬ '+decomposed+'  '),{type:'buy',catalogId:decomposed});

 assert.equal(parse('!купить two words').code,'INVALID_COMMAND');
 assert.equal(parse('!тир odd@id').code,'INVALID_COMMAND');
 assert.equal(parse('!неизвестно odd@id').code,'INVALID_COMMAND');
});test('structured slash scalar options preserve exact opaque selector values',()=>{
 const decomposed='Cafe\u0301';
 assert.deepEqual(slash('buy',[{name:'id',type:3,value:'odd@id'}]),{type:'buy',catalogId:'odd@id'});
 assert.deepEqual(slash('buy',[{name:'id',type:3,value:decomposed}]),{type:'buy',catalogId:decomposed});
 assert.deepEqual(slash('equip',[{name:'selector',type:3,value:decomposed}]),{type:'equip',selector:decomposed});
 assert.equal(slash('buy',[{name:'id',type:3,value:'two words'}]).code,'INVALID_COMMAND');
});

test('all declared text syntax accepts command-head case and outer spaces',()=>{
 for(const [text,command] of syntaxCases){
  assert.deepEqual(parse(text),command,text);
  const head=/^(!\S+)(.*)$/u.exec(text);assert.ok(head,text);
  assert.deepEqual(parse(head[1].toLocaleUpperCase('ru')+head[2]),command,'case '+text);
  assert.deepEqual(parse('  '+text+'  '),command,'outer spaces '+text);
 }
});

test('malformed, bounded, prototype-sensitive, control and coordinate inputs refuse safely',()=>{
 for(const text of ['!купить','!купить one two','!тир extra','!неизвестная-команда','!__proto__','!toString','!статус\n!выйти','!статус\u0001'])assert.equal(parse(text).code,'INVALID_COMMAND',JSON.stringify(text));
 assert.equal(parse('!статус'+' '.repeat(505)).type,'status');
 assert.equal(parse('!статус'+' '.repeat(506)).code,'INVALID_COMMAND');
 assert.deepEqual(parse('!купить '+'x'.repeat(256)),{type:'buy',catalogId:'x'.repeat(256)});
 assert.equal(parse('!купить '+'x'.repeat(257)).code,'INVALID_COMMAND');
 for(const [text,code] of [['!АБ2x','INVALID_COMMAND'],['!АБ27','OUT_OF_BOUNDS'],['!АГ1','OUT_OF_BOUNDS'],['!позиция','INVALID_COMMAND'],['!позиция А1 лишнее','INVALID_COMMAND']])assert.equal(parse(text).code,code,text);
 assert.deepEqual(parse('!АА1'),{type:'move',cell:{x:33,y:0}});
 assert.deepEqual(parse('!АБ23'),{type:'move',cell:{x:34,y:22}});
});

test('economy syntax: buy/equip aliases and slash forms',()=>{
 assert.deepEqual(parse('!купить броня'),{type:'buy',catalogId:'armor'});
 assert.deepEqual(parse('!купить аптечка'),{type:'buy',catalogId:'medkit'});
 assert.deepEqual(parse('!КУПИТЬ-РУДУ 2'),{type:'buy',resource:'ore',quantity:2});
 assert.deepEqual(parse('!купить руда'),{type:'buy',catalogId:'руда'});
 assert.deepEqual(slash('buy-ore',[{name:'quantity',type:3,value:'2'}]),parse('!купить-руду 2'));
 assert.equal(parse('!купить-руду 0').code,'INVALID_COMMAND');
 assert.deepEqual(parse('!купить ore'),{type:'buy',catalogId:'ore'});
 assert.deepEqual(parse('!купить ДРОБОВИК'),{type:'buy',catalogId:'shotgun'});
 assert.deepEqual(parse('!экипировать броня'),{type:'equip',selector:'armor'});
 assert.deepEqual(parse('!экипировать item_x'),{type:'equip',selector:'item_x'});
 assert.deepEqual(parse('!оружие винтовка'),{type:'equip',selector:'rifle'});
 assert.deepEqual(parse('!оружие броня'),{type:'equip',selector:'броня'});
 assert.deepEqual(slash('buy',[{name:'id',type:3,value:'броня'}]),{type:'buy',catalogId:'armor'});
 assert.deepEqual(slash('buy',[{name:'id',type:3,value:'аптечка'}]),parse('!купить аптечка'));
 assert.deepEqual(slash('equip',[{name:'selector',type:3,value:'броня'}]),parse('!экипировать броня'));
 assert.deepEqual(slash('weapon',[{name:'selector',type:3,value:'винтовка'}]),parse('!оружие винтовка'));
 assert.deepEqual(slash('use',[{name:'item',type:3,value:'medkit'}]),{type:'use-consumable',catalogId:'medkit'});
});

test('short slash forms share the DM commands and keep explicit options',()=>{
 for(const [name,text] of [['use','!аптечка'],['upgrade','!улучшить'],['repair','!ремонт']])assert.deepEqual(slash(name,[]),parse(text));
 assert.deepEqual(slash('upgrade',[{name:'cell',type:3,value:'К13'}]),parse('!улучшить К13'));
 assert.deepEqual(slash('repair',[{name:'target',type:3,value:'core'}]),parse('!ремонт ядро'));
 assert.deepEqual(slash('pickup',[{name:'selector',type:3,value:'К13'}]),parse('!подобрать К13'));
 assert.equal(parse('!аптечка a b').code,'INVALID_COMMAND');assert.equal(parse('!рацион extra').code,'INVALID_COMMAND');
 assert.deepEqual(parse('!аптечка К13'),{type:'heal',selector:{x:11,y:12}});assert.deepEqual(parse('!рацион'),{type:'use-consumable',catalogId:'medkit'});
 assert.equal(parse('!огонь К1-Л2').code,'INVALID_COMMAND');
});
test('sell: !продать руда takes an optional ore quantity, accepts руду, and refuses anything but positive ore counts',()=>{
 assert.deepEqual(parse('!продать руда 10'),{type:'sell',resource:'ore',quantity:10});
 assert.deepEqual(parse('!продать руда'),{type:'sell',resource:'ore'});
 assert.deepEqual(parse('!продать руду 3'),{type:'sell',resource:'ore',quantity:3});
 assert.equal(parse('!!продать руда 5').queued,true);
 assert.equal(parse('!!продать руда 5').type,'sell');
 for(const text of ['!продать руда 0','!продать руда -1','!продать руда 1 2'])assert.equal(parse(text).code,'INVALID_COMMAND',text);
 assert.equal(parse('!продать аптечка 1').code,'INVALID_COMMAND');
 assert.match(parse('!продать аптечка 1').message,/только руду/);
});
