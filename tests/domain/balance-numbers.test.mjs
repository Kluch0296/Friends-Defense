import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const config = JSON.parse(readFileSync(new URL('../../config/game.json', import.meta.url), 'utf8'));

test('game config contains the expected progression and action XP values', () => {
  const { nextLevelXpFactor, waveXpBase, waveXpFactor, hpPerLevel, actionXp } = config.progression;
  assert.deepEqual({ nextLevelXpFactor, waveXpBase, waveXpFactor, hpPerLevel }, {
    nextLevelXpFactor: 40,
    waveXpBase: 10,
    waveXpFactor: 5,
    hpPerLevel: 11,
  });
  assert.deepEqual(actionXp, { kill: 1, revive: 5, build: 2, repair: 1, capPerWave: 20 });
});

test('a level-ten hero has the expected base HP', () => {
  assert.equal(config.starter.hp + 9 * config.progression.hpPerLevel, 599);
});
