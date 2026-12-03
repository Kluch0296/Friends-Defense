import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {moduleAt} from '../helpers.mjs';

// RR4-1 (8.4): a route band the TD generator cannot satisfy is refused when the config loads, not at the first TD entry.
const {loadGameConfig}=await moduleAt('src/domain/config.ts');
const raw=()=>JSON.parse(readFileSync('config/game.json','utf8'));
const withMaps=patch=>{const r=raw();Object.assign(r.maps,patch);return r;};

test('the default config file loads',()=>{
 assert.equal(loadGameConfig(raw()).maps.width,36);
});

test('a route band of 1/1.2/1.4 on a 12x12 map is refused as INVALID_CONFIG',()=>{
 assert.throws(()=>loadGameConfig(withMaps({width:12,height:12,routeLengthMin:1,routeReferenceLength:1.2,routeLengthMax:1.4})),/INVALID_CONFIG/);
});

test('a fixed route band of 4/4/4 on a 14x12 map is refused as INVALID_CONFIG',()=>{
 assert.throws(()=>loadGameConfig(withMaps({width:14,height:12,routeLengthMin:4,routeReferenceLength:4,routeLengthMax:4})),/INVALID_CONFIG/);
});

test('a fixed route band of 4/4/4 on a 36x12 map loads',()=>{
 assert.equal(loadGameConfig(withMaps({width:36,height:12,routeLengthMin:4,routeReferenceLength:4,routeLengthMax:4})).maps.routeReferenceLength,4);
});
