// Ticket 9.8 combat simulator (plan D5-D7): the real engine on SQLite and config/game.json, one run per
// (wave, roster, build, leak fraction f, seed). The seed depends on (seed, wave, roster, f) only, so builds on the
// same seed see the identical wave (paired comparison).
import crypto from 'node:crypto';
import {syncBuiltinESMExports} from 'node:module';
import {readFileSync, writeFileSync, mkdirSync, rmSync} from 'node:fs';
import {join, resolve, dirname} from 'node:path';

// --- deterministic UUIDs: the seed is installed per run; this must run before the engine modules are loaded ---
let uuidSeed = '', uuidN = 0;
const hex = s => crypto.createHash('sha256').update(s).digest('hex');
crypto.randomUUID = () => {
 const h = hex(uuidSeed + ':' + ++uuidN);
 return h.slice(0, 8) + '-' + h.slice(8, 12) + '-4' + h.slice(13, 16) + '-8' + h.slice(17, 20) + '-' + h.slice(20, 32);
};
syncBuiltinESMExports();
const {fixture, moduleAt, commitWorld, shopTeleport} = await import('../../tests/helpers.mjs');
const {SQLiteStore} = await moduleAt('src/infrastructure/sqlite-store.ts');
const {createEngine} = await moduleAt('src/application/engine.ts');
const {gameplayDomains} = await moduleAt('src/application/gameplay.ts');
const {loadGameConfig} = await moduleAt('src/domain/config.ts');

const MAX_STEPS = 120000;
const STEP_MS = 50;
const SAMPLE_STEPS = 4;
const ACTIVITY_STEPS = 4000; // 200 game s, well inside the 600 s inactivity limit
const X_MAX = 4;
const WINDOW = [0.6, 0.7, 0.8, 0.9, 1, 1.1, 1.2, 1.3, 1.4];

// --- hero profile by wave (plan D4 input): linear between the anchors 10, 20, 30; clamped outside that range ---
const PROFILE_WAVES = [10, 20, 30];
export const PROFILE = {
 level: [5, 9, 13],
 shooting: [7, 11, 15],
 endurance: [5, 10, 14],
 medicine: [5, 8, 10],
 construction: [0, 0, 0],
};
export function profileAt(wave, key) {
 const v = PROFILE[key], x = Math.min(30, Math.max(10, wave));
 const i = x <= 20 ? 0 : 1, t = (x - PROFILE_WAVES[i]) / (PROFILE_WAVES[i + 1] - PROFILE_WAVES[i]);
 return Math.round(v[i] + (v[i + 1] - v[i]) * t);
}

// --- talent builds in priority order (plan D6) ---
export const BUILDS = {
 none: [],
 mvp: ['marksman', 'finisher', 'shoulder-to-shoulder', 'guardian-angel', 'sapper', 'scout'],
 full: ['marksman', 'finisher', 'banner', 'chief-hunter', 'shoulder-to-shoulder', 'ash-volley', 'battle-cry', 'last-stand',
  'second-wind', 'suppression', 'guardian-angel', 'cold-blood', 'stonemason'],
};
// Ablation builds for D7 (which effect moves the defeat share most): SIM_BUILDS='{"name":["id",...]}' adds or replaces builds.
if (process.env.SIM_BUILDS) Object.assign(BUILDS, JSON.parse(process.env.SIM_BUILDS));
// Refusals that a build may hit (cost or conditions). Any other take-talent failure is fatal.
const TOLERATED_TALENT_REFUSALS = new Set(['NO_TALENT_POINTS', 'TALENT_LOCKED', 'TALENT_CLOSED']);

const RAW = JSON.parse(readFileSync(resolve('config/game.json'), 'utf8'));

// --- --set=dotted.path=value: the value is JSON when it parses, otherwise the plain string ---
function applyOverrides(raw, sets) {
 for (const item of sets) {
  const eq = item.indexOf('=');
  if (eq < 0) throw new Error('--set needs path=value: ' + item);
  const path = item.slice(0, eq).split('.'), text = item.slice(eq + 1);
  let value;
  try { value = JSON.parse(text); } catch { value = text; }
  let node = raw;
  for (const k of path.slice(0, -1)) {
   if (node[k] === undefined || typeof node[k] !== 'object') throw new Error('--set path not found: ' + item);
   node = node[k];
  }
  if (!(path.at(-1) in node)) throw new Error('--set path not found: ' + item);
  node[path.at(-1)] = value;
 }
 return raw;
}

function must(result, label) {
 if (!result || !result.ok) throw new Error(label + ' failed: ' + (result?.code ?? 'no result') + ' ' + (result?.message ?? ''));
 return result;
}

// One run: returns the result record of the plan (section "One run").
export async function runWave({wave, roster, build, f, seed, overrides = []}) {
 if (!BUILDS[build]) throw new Error('unknown build ' + build);
 uuidSeed = seed + ':' + wave + ':' + roster + ':' + f;
 uuidN = 0;
 const started = Date.now();
 const dir = fixture(), file = join(dir, 'sim.sqlite');
 const ctx = {engine: null, wall: 1_000_000, mono: 0, n: 0, paced: true};
 const clock = {wallNow: () => ctx.wall, monotonicNow: () => ctx.mono};
 // Threat knob x (coordinator change to D5): x ≤ 1 keeps the share x of the TD enemies (the rest are removed during the assault, as if
 // towers killed them); x > 1 lets every enemy leak and scales difficulty.baseBudget by x, so a squad that beats a whole wave still
 // meets its defeat threshold. The threat formula, enemy costs and the lock stay the real ones.
 const raw = applyOverrides(structuredClone(RAW), overrides);
 if (f > 1) raw.difficulty.baseBudget = Math.round(raw.difficulty.baseBudget * f);
 const config = loadGameConfig(raw);
 let store = new SQLiteStore(file);
 // The engine throttles each actor (burst 8, 4 inputs per second of wall time). Setup commands are spaced by one
 // second of game time in Preparation (harmless there); the TD removal loop runs unpaced.
 const pace = async () => {
  if (!ctx.paced) return;
  ctx.wall += 1000;
  ctx.mono += 1000;
  await ctx.engine.advance(ctx.wall, ctx.mono);
 };
 const sim = async (i, command) => {
  await pace();
  return ctx.engine.dispatch({kind: 'simulator', actorId: 'sim:p' + i, commandId: 'sim:' + ++ctx.n, receivedWallMs: ctx.wall}, command);
 };
 // `snap` is the caller's current frame (publicSnapshot clones, so the TD loop passes the one it already has).
 const admin = async (operation, snap = null) => {
  await pace();
  const s = snap ?? ctx.engine.publicSnapshot();
  return ctx.engine.dispatch({kind: 'admin', actorId: 'admin', commandId: 'admin:' + ++ctx.n, receivedWallMs: ctx.wall, expected: {mapId: s.map.id, phaseId: s.run.phaseId}}, operation);
 };
 try {
  // 1. open an empty world and join the roster
  ctx.engine = await createEngine({store, config, clock, testMode: true, domains: gameplayDomains()});
  for (let i = 0; i < roster; i++) must(await sim(i, {type: 'join', displayName: 'Герой ' + (i + 1)}), 'join ' + i);
  await ctx.engine.advance(ctx.wall, ctx.mono);
  const heroes = store.load().checkpoint.world.players.slice(0, roster);
  if (heroes.length !== roster) throw new Error('expected ' + roster + ' heroes, got ' + heroes.length);

  // 2. roles: K>=3 -> hero 0 medic, the rest defense; K=1 -> defense
  for (let i = 0; i < roster; i++) {
   const want = roster >= 3 && i === 0 ? 'medic' : 'defense';
   if (heroes[i].role !== want) must(await sim(i, {type: 'set-role', role: want}), 'set-role ' + i);
  }

  // 3. stats, heal, medkits, and the best ranged weapon the shooting rank unlocks (bought at the shop)
  const cap = config.progression;
  const level = Math.min(cap.levelCap, profileAt(wave, 'level'));
  const shooting = Math.min(cap.rankCap, profileAt(wave, 'shooting'));
  const endurance = Math.min(cap.rankCap, profileAt(wave, 'endurance'));
  const medicine = Math.min(cap.rankCap, profileAt(wave, 'medicine'));
  const maxHp = config.starter.hp + (level - 1) * cap.hpPerLevel + endurance * cap.hpPerEndurance;
  const candidates = cap.unlocks.filter(u => u.id === 'pistol' || (u.skill === 'shooting' && u.rank <= shooting));
  const unlock = candidates.reduce((a, b) => (b.rank >= a.rank ? b : a));
  const entry = config.catalogs.shop.find(s => s.id === unlock.id && s.category === 'weapon');
  if (!entry) throw new Error('no shop weapon for unlock ' + unlock.id);
  for (let i = 0; i < roster; i++) {
   const pid = heroes[i].id;
   must(await admin({type: 'admin-player-stats', playerId: pid, patch: {level, xp: 0, shooting, endurance, medicine, construction: 0, maxHp}}), 'stats ' + i);
   must(await admin({type: 'admin-player-heal', playerId: pid}), 'heal ' + i);
   must(await admin({type: 'admin-player-resources', playerId: pid, delta: {coins: entry.cost.coins, ore: entry.cost.ore, medkits: 3}}), 'resources ' + i);
   must(await admin(shopTeleport(ctx.engine.publicSnapshot(), pid)), 'teleport ' + i);
   const bought = must(await sim(i, {type: 'buy', catalogId: entry.id}), 'buy ' + entry.id + ' hero ' + i);
   // A bought weapon is equipped at once by the purchase itself; equip explicitly only when it was not.
   if (!bought.message.includes('Экипировано сразу')) {
    if (!bought.data?.itemId) throw new Error('buy returned no itemId for hero ' + i);
    must(await sim(i, {type: 'equip', selector: bought.data.itemId}), 'equip ' + i);
   }
  }
  await ctx.engine.advance(ctx.wall, ctx.mono);
  await ctx.engine.close();
  store.close();

  // 4. stage: wave N, plus the achievements that the build's legendary talents require (mvp and full only)
  store = new SQLiteStore(file);
  const edit = store.load().checkpoint.world;
  edit.wave = wave;
  if (build !== 'none') {
   const needed = new Set();
   for (const id of BUILDS[build]) {
    const talent = config.talents.catalog.find(t => t.id === id);
    for (const r of talent?.requires ?? []) if (r.kind === 'achievement') needed.add(r.id);
   }
   for (const p of edit.players.slice(0, roster)) for (const id of needed) if (!p.achievements.includes(id)) p.achievements.push(id);
  }
  commitWorld(store, edit);
  store.save('stage');
  store.close();

  // 5. reopen, take the build's talents in Preparation, then enter TD
  store = new SQLiteStore(file);
  ctx.engine = await createEngine({store, config, clock, testMode: true, domains: gameplayDomains()});
  // The taken list is recorded here: a settled wave resets the run, and the reset clears talents.taken.
  const refused = [];
  const takenBy = heroes.map(() => []);
  for (let i = 0; i < roster; i++) {
   for (const id of BUILDS[build]) {
    const r = await sim(i, {type: 'take-talent', talent: id});
    if (r.ok) takenBy[i].push(id);
    else {
     if (!TOLERATED_TALENT_REFUSALS.has(r.code)) throw new Error('take-talent ' + id + ' hero ' + i + ' failed: ' + r.code + ' ' + r.message);
     refused.push({hero: i, talent: id, code: r.code});
    }
   }
  }
  must(await admin({type: 'admin-phase', action: 'td'}), 'admin-phase td');
  ctx.paced = false;

  // 6. leak fraction: keep the first round(f*total) distinct enemies in first-seen order, remove every other enemy
  const kept = new Set();
  let keep = null, lock = null, total = null, steps = 0, outcome = 'timeout', contributions = {};
  // The run resets in the same step that appends the settled wave, so core and walls come from the last frame before it.
  let lastLive = null;
  for (steps = 0; steps < MAX_STEPS; steps++) {
   ctx.wall += STEP_MS;
   ctx.mono += STEP_MS;
   await ctx.engine.advance(ctx.wall, ctx.mono);
   // A snapshot clones the frame (most of the run time): read it every SAMPLE_STEPS steps (200 game ms); a new TD enemy is removed at most that late.
   if (steps % SAMPLE_STEPS !== 0) continue;
   const s = ctx.engine.publicSnapshot();
   if (process.env.SIM_DEBUG && steps % 2000 === 0) console.error('debug', steps, s.run.phase, 'enemies', s.enemies.length, 'pending', s.run.leaksPending, 'core', Math.round(s.core.hp), 'life', s.players.map(p => p.lifeState[0] + (p.deployed ? '' : '-')).join(''), JSON.stringify(s.enemies.slice(0, 3).map(e => [e.kind, Math.round(e.position.x), Math.round(e.position.y), Math.round(e.hp)])));
   // Real players keep engaging. Without commands every hero turns passive after activity.inactiveWallMs (10 min) and the squad
   // pauses as idle (a long 10-hero wave froze in hero defense), so the heroes are marked active again every ACTIVITY_STEPS.
   // One hero per ACTIVITY_STEPS/10 steps keeps every hero refreshed within ACTIVITY_STEPS and stays under the admin rate limit.
   if (steps % (ACTIVITY_STEPS / 10) === 0) {const h = heroes[(steps / (ACTIVITY_STEPS / 10)) % roster]; must(await admin({type: 'admin-player-activity', playerId: h.id, mode: 'active'}, s), 'activity ' + h.name);}
   const hit = s.recentWaves.find(r => r.wave === wave);
   if (hit) {
    outcome = hit.outcome;
    break;
   }
   lastLive = {core: s.core, walls: s.walls};
   if (s.run.phase === 'td-assault') {
    if (keep === null) {
     lock = store.load().checkpoint.world.threatLock;
     if (!lock) throw new Error('threatLock missing in td-assault');
     total = lock.composition.reduce((a, c) => a + c.count, 0);
     keep = Math.round(Math.min(1, f) * total);
    }
    for (const e of s.enemies) {
     if (kept.has(e.id)) continue;
     if (kept.size < keep) kept.add(e.id);
     else must(await admin({type: 'admin-enemy-remove', enemyId: e.id}, s), 'admin-enemy-remove ' + e.id);
    }
   }
   if (s.run.phase === 'hero-defense' && steps % (SAMPLE_STEPS * 10) === 0) {
    const cw = store.load().checkpoint.world.waveContributions;
    if (cw !== undefined) contributions = cw;
   }
  }
  // 7. result
  const final = store.load().checkpoint.world;
  if (lock === null) lock = final.threatLock;
  const core = lastLive?.core ?? {hp: final.core.hp, maxHp: final.core.maxHp};
  const walls = lastLive?.walls ?? final.walls;
  const names = new Map(final.players.map(p => [p.id, p.name]));
  const talents = Object.fromEntries(heroes.map((h, i) => [h.name, takenBy[i]]));
  const byHero = src => Object.fromEntries(Object.entries(src ?? {}).map(([id, v]) => [names.get(id) ?? id, v]));
  const actions = contributions.actions;
  return {
   wave, roster, build, f, seed,
   outcome,
   coreHpLeft: core.hp,
   coreHpMax: core.maxHp,
   wallHpLeft: walls.reduce((a, h) => a + h.hp, 0),
   lockedBudget: lock?.lockedBudget ?? null,
   kept: kept.size,
   total,
   talents,
   refusedTalents: refused,
   actionSource: actions === undefined ? 'hdKills' : 'actions',
   actionsPerHero: byHero(actions ?? contributions.hdKills),
   hdKillsPerHero: byHero(contributions.hdKills),
   steps,
   seconds: (Date.now() - started) / 1000,
  };
 } finally {
  try { await ctx.engine?.close(); } catch {}
  try { store.close(); } catch {}
  rmSync(dir, {recursive: true, force: true});
 }
}

// ---------------------------------------------------------------- CLI
function parseArgs(argv) {
 const out = {set: []};
 for (const a of argv) {
  const m = /^--([^=]+)(?:=(.*))?$/.exec(a);
  if (!m) throw new Error('bad argument ' + a);
  if (m[1] === 'set') out.set.push(m[2] ?? '');
  else out[m[1]] = m[2] ?? true;
 }
 return out;
}
const list = (text, conv = x => x) => String(text).split(',').map(conv);
const r3 = x => Math.round(x * 1000) / 1000;
const mean = xs => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);
const pct = x => (Number.isNaN(x) ? 'n/a' : (100 * x).toFixed(1));

async function main() {
 const args = parseArgs(process.argv.slice(2));
 const overrides = args.set;

 if (args.single) {
  const [w, k, b, fv, ...rest] = String(args.single).split(':');
  const result = await runWave({wave: Number(w), roster: Number(k), build: b, f: Number(fv), seed: rest.join(':'), overrides});
  console.log(JSON.stringify(result, null, 1));
  return;
 }

 const waves = list(args.waves ?? '10,20,30', Number);
 const rosters = list(args.rosters ?? '1,3,10', Number);
 const seedCount = Number(args.seeds ?? 8);
 const iterations = Number(args.iterations ?? 5);
 const builds = list(args.builds ?? 'none,mvp,full');
 const seeds = Array.from({length: seedCount}, (_, i) => 's' + (i + 1));
 const allRuns = new Map();
 const cells = [];
 const rows = [];
 const started = Date.now();

 const save = () => {
  if (!args.out) return;
  mkdirSync(dirname(args.out), {recursive: true});
  writeFileSync(args.out, JSON.stringify({args: {...args}, cells, runs: [...allRuns.values()]}, null, 1));
 };

 for (const wave of waves) for (const roster of rosters) {
  const cellName = 'w' + wave + ' K' + roster;
  const get = async (build, f, seed) => {
   const key = [wave, roster, build, f, seed].join('|');
   if (!allRuns.has(key)) {
    const r = await runWave({wave, roster, build, f, seed, overrides});
    allRuns.set(key, r);
    console.error(`[${cellName}] ${build} f=${f} ${seed} -> ${r.outcome} core ${r.coreHpLeft}/${r.coreHpMax} (${r.seconds.toFixed(1)} s)`);
   }
   return allRuns.get(key);
  };
  const runAll = async (build, f) => {
   const out = [];
   for (const seed of seeds) out.push(await get(build, f, seed));
   return out;
  };
  const defeatShare = rs => rs.filter(r => r.outcome === 'defeat').length / rs.length;

  // calibration on the baseline build (none): find the knob x where it loses on half the seeds; x ranges over 0..X_MAX
  let fStar, note = '';
  // --x-star skips the calibration (a confirmation pass on new window seeds reuses the x* of an earlier run).
  if (args['x-star']) { fStar = Number(args['x-star']); note = 'x* given'; } else {
  const atMax = await runAll('none', X_MAX);
  if (defeatShare(atMax) < 0.5) {
   fStar = X_MAX;
   note = `x=${X_MAX} kept (none loses on ${atMax.filter(r => r.outcome === 'defeat').length}/${seeds.length} seeds)`;
  } else {
   const atOne = await runAll('none', 1);
   let lo = defeatShare(atOne) >= 0.5 ? 0 : 1, hi = lo === 0 ? 1 : X_MAX;
   for (let i = 0; i < iterations; i++) {
    const mid = (lo + hi) / 2;
    if (defeatShare(await runAll('none', mid)) >= 0.5) hi = mid; else lo = mid;
   }
   fStar = r3((lo + hi) / 2);
  }
  }

  // Comparison window (coordinator change to D5): outcomes flip almost together for every seed at one leak count, so a single point
  // f* is degenerate (all wins or all losses). Each build instead plays f = f*·k for k in WINDOW on the window seeds: the baseline loses
  // about half of that window, and a build that moves the threshold shows as a lower defeat share.
  const windowFs = [...new Set(WINDOW.map(k => r3(fStar * k)))];
  const windowSeeds = args['window-seed-list'] ? list(args['window-seed-list']) : seeds.slice(0, Number(args['window-seeds'] ?? 3));
  const byBuild = {};
  // --skip-none: an ablation pass compares offline with the baseline runs of an earlier output (the runs are deterministic).
  for (const b of new Set([...(args['skip-none'] ? [] : ['none']), ...builds])) {
   byBuild[b] = [];
   for (const f of windowFs) for (const seed of windowSeeds) byBuild[b].push(await get(b, f, seed));
  }
  const d = b => defeatShare(byBuild[b]);
  const coreLeft = b => mean(byBuild[b].map(r => r.coreHpLeft / r.coreHpMax));
  const baseline = byBuild.none ?? byBuild[builds[0]];
  const actionsPerHero = mean(baseline.map(r => mean(Object.values(r.actionsPerHero))));
  const budget = mean(baseline.map(r => r.lockedBudget ?? NaN));
  const has = b => builds.includes(b) && b !== 'none';
  const cell = {
   cell: cellName, wave, roster, fStar, note, windowFs, windowSeeds,
   defeat: Object.fromEntries(Object.keys(byBuild).map(b => [b, d(b)])),
   coreLeft: Object.fromEntries(Object.keys(byBuild).map(b => [b, coreLeft(b)])),
   deltaMvpPp: has('mvp') && byBuild.none ? 100 * (d('mvp') - d('none')) : NaN,
   deltaFullPp: has('full') && byBuild.none ? 100 * (d('full') - d('none')) : NaN,
   actionsPerHero, budget,
   actionSource: baseline[0]?.actionSource,
  };
  cells.push(cell);
  const cellRow = b => (byBuild[b] ? pct(cell.defeat[b]) : 'n/a');
  const coreRow = b => (byBuild[b] ? pct(cell.coreLeft[b]) : 'n/a');
  rows.push(`| ${cellName} | ${fStar} | ${cellRow('none')} | ${cellRow('mvp')} | ${cellRow('full')} | ${has('mvp') ? cell.deltaMvpPp.toFixed(1) : 'n/a'} | ${has('full') ? cell.deltaFullPp.toFixed(1) : 'n/a'} | ${coreRow('none')} | ${coreRow('mvp')} | ${coreRow('full')} | ${actionsPerHero.toFixed(1)} | ${budget.toFixed(0)} |`);
  save();
 }

 console.log('| cell | f* | defeat% none | defeat% mvp | defeat% full | Δmvp pp | Δfull pp | core HP left % none | core HP left % mvp | core HP left % full | actions/hero (none) | lockedBudget |');
 console.log('|---|---|---|---|---|---|---|---|---|---|---|---|');
 for (const row of rows) console.log(row);
 for (const c of cells) if (c.note) console.log(`note ${c.cell}: ${c.note}`);
 console.log(`runs ${allRuns.size}, seconds ${((Date.now() - started) / 1000).toFixed(1)}`);
}

main().catch(e => {
 console.error(e);
 process.exit(1);
});
