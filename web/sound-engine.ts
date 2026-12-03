import {DEFAULT_SOUND_SETTINGS, soundBus} from './sound-types.js';
import type {SoundBus, SoundCue, SoundEngine, SoundName, SoundSettings} from './sound-types.js';

const SETTINGS_KEY = 'friends-defense.sound-settings';
const DEFAULT_ATTACK = 0.002;
const MASTER_SCALE = 0.7;
const MAX_VOICES_PER_NAME = 4;
const MAX_VOICES = 24;
const DEFAULT_COMBAT_GAP = 35;
const UI_GAP = 60;
const MIN_GAP: Partial<Record<SoundName, number>> = {
  'shot-machinegun': 0, // The burst is limited per source for its full duration.
  'shot-automatic': 45,
  'shot-sentry': 45,
  'enemy-kill': 80,
  'enemy-hit-core': 250,
  'enemy-hit-wall': 90,
  'hero-wound': 300,
};

// ---------- recipe data ----------

export interface Filter {
  type: BiquadFilterType;
  freq: number;
  freqEnd?: number;
  q?: number;
}

export interface NoiseLayer {
  kind: 'noise';
  at: number;
  dur: number;
  filter: Filter;
  attack: number;
  decay: number;
  peak: number;
}

export interface ToneLayer {
  kind: 'tone';
  at: number;
  wave: OscillatorType;
  f0: number;
  f1: number;
  dur: number;
  attack: number;
  decay: number;
  peak: number;
  filter?: Filter;
}

export type Layer = NoiseLayer | ToneLayer;

export function noiseLayer(
  at: number,
  dur: number,
  filter: Filter,
  env: {attack?: number; decay: number; peak: number},
): NoiseLayer {
  return {kind: 'noise', at, dur, filter, attack: env.attack ?? DEFAULT_ATTACK, decay: env.decay, peak: env.peak};
}

export function toneLayer(
  at: number,
  wave: OscillatorType,
  f0: number,
  f1: number,
  dur: number,
  env: {attack?: number; decay?: number; peak: number},
  filter?: Filter,
): ToneLayer {
  const layer: ToneLayer = {
    kind: 'tone',
    at,
    wave,
    f0,
    f1,
    dur,
    attack: env.attack ?? DEFAULT_ATTACK,
    decay: env.decay ?? dur,
    peak: env.peak,
  };
  if (filter) layer.filter = filter;
  return layer;
}

const victoryLayers = [523, 659, 784, 1046].map((f, i) => toneLayer(i * 0.11, 'triangle', f, f, 0.35, {peak: 0.22}));
const defeatLayers = [392, 330, 262, 196].map((f, i) => toneLayer(i * 0.18, 'triangle', f, f, 0.5, {peak: 0.22}));

const RECORDING_NAMES = [
  'shot-pistol', 'shot-shotgun', 'shot-automatic', 'shot-machinegun', 'shot-rifle', 'shot-heavy', 'shot-railgun',
  'tower-frost', 'tower-fire', 'tower-trap', 'tower-ballista', 'tower-mortar',
  'melee-blade', 'melee-heavy-blade', 'melee-blunt', 'melee-heavy-blunt', 'melee-spear',
  'enemy-hit-wall', 'enemy-hit-barricade', 'enemy-hit-sentry', 'enemy-hit-core',
  'enemy-kill', 'hero-wound', 'heal', 'revive', 'bag-drop', 'bag-pickup', 'gear-return',
  'work-hammer', 'work-repair',
] as const satisfies readonly SoundName[];

const RECORDING_ALIASES = {
  'shot-sentry': 'shot-pistol',
  'shot-plain': 'shot-pistol',
  'enemy-hit-hero': 'melee-blunt',
} as const satisfies Partial<Record<SoundName, typeof RECORDING_NAMES[number]>>;

type RecordedSound = typeof RECORDING_NAMES[number] | keyof typeof RECORDING_ALIASES;
const recordingAliases: Partial<Record<SoundName, typeof RECORDING_NAMES[number]>> = RECORDING_ALIASES;

const SYNTHESIZED: Partial<Record<SoundName, Layer[]>> = {
  'tower-spikes': [
    toneLayer(0, 'square', 600, 300, 0.05, {peak: 0.2}),
    noiseLayer(0, 0.08, {type: 'bandpass', freq: 3000, q: 4}, {decay: 0.08, peak: 0.4}),
    toneLayer(0, 'sine', 140, 80, 0.08, {peak: 0.3}),
  ],
  purchase: [
    toneLayer(0, 'sine', 1318, 1318, 0.07, {peak: 0.2}),
    toneLayer(0.07, 'sine', 1976, 1976, 0.25, {peak: 0.2}),
    noiseLayer(0, 0.03, {type: 'highpass', freq: 6000}, {decay: 0.03, peak: 0.1}),
  ],
  sell: [
    toneLayer(0, 'sine', 1976, 1976, 0.07, {peak: 0.2}),
    toneLayer(0.07, 'sine', 1318, 1318, 0.25, {peak: 0.2}),
    noiseLayer(0, 0.03, {type: 'highpass', freq: 6000}, {decay: 0.03, peak: 0.1}),
  ],
  equip: [
    noiseLayer(0, 0.05, {type: 'bandpass', freq: 2500, q: 2}, {decay: 0.05, peak: 0.3}),
    toneLayer(0, 'square', 900, 700, 0.04, {peak: 0.08}),
    noiseLayer(0.07, 0.05, {type: 'bandpass', freq: 2500, q: 2}, {decay: 0.05, peak: 0.3}),
    toneLayer(0.07, 'square', 900, 700, 0.04, {peak: 0.08}),
  ],
  'command-fail': [
    toneLayer(0, 'square', 220, 180, 0.12, {peak: 0.1}),
    toneLayer(0.14, 'square', 200, 160, 0.12, {peak: 0.1}),
  ],
  'build-complete': [
    toneLayer(0, 'sine', 300, 150, 0.06, {peak: 0.3}),
    toneLayer(0.05, 'triangle', 784, 784, 0.2, {peak: 0.2}),
    toneLayer(0.14, 'triangle', 1175, 1175, 0.3, {peak: 0.2}),
  ],
  'upgrade-complete': [
    toneLayer(0, 'triangle', 784, 784, 0.2, {peak: 0.2}),
    toneLayer(0.08, 'triangle', 988, 988, 0.2, {peak: 0.2}),
    toneLayer(0.16, 'triangle', 1318, 1318, 0.3, {peak: 0.2}),
  ],
  'repair-complete': [
    noiseLayer(0, 0.04, {type: 'bandpass', freq: 3000, q: 2}, {decay: 0.04, peak: 0.3}),
    toneLayer(0, 'sine', 660, 990, 0.2, {peak: 0.18}),
  ],
  victory: victoryLayers,
  defeat: defeatLayers,
} satisfies Record<Exclude<SoundName, RecordedSound>, Layer[]>;

// ---------- synthesis ----------

interface Track {
  nodes: AudioNode[];
  pending: number;
  done: () => void;
}

const clampFreq = (f: number) => Math.min(20000, Math.max(20, f));
const finite = (v: number | undefined, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const jitter = (amount: number) => 1 + (Math.random() * 2 - 1) * amount;

function makeNoise(context: BaseAudioContext): AudioBuffer {
  const buffer = context.createBuffer(1, context.sampleRate, context.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  return buffer;
}

function layerEnd(layer: Layer): number {
  return layer.at + Math.max(layer.dur, layer.attack + layer.decay);
}

function trackSource(track: Track, source: AudioScheduledSourceNode) {
  track.nodes.push(source);
  track.pending++;
  source.onended = () => {
    track.pending--;
    if (track.pending <= 0) track.done();
  };
}

/** Builds every layer of a recipe into `out`, starting at `t0`. Works for AudioContext and OfflineAudioContext. */
function buildLayers(
  context: BaseAudioContext,
  noise: AudioBuffer,
  out: AudioNode,
  layers: readonly Layer[],
  t0: number,
  pitch: number,
  track: Track,
) {
  for (const layer of layers) {
    const at = t0 + layer.at;
    const stop = at + Math.max(layer.dur, layer.attack + layer.decay);
    const env = context.createGain();
    env.gain.setValueAtTime(0, at);
    env.gain.linearRampToValueAtTime(layer.peak, at + layer.attack);
    env.gain.exponentialRampToValueAtTime(0.001, at + layer.attack + layer.decay);
    env.connect(out);
    track.nodes.push(env);

    let source: AudioScheduledSourceNode;
    let filter: BiquadFilterNode;
    if (layer.kind === 'noise') {
      const src = context.createBufferSource();
      src.buffer = noise;
      src.loop = true;
      source = src;
      filter = context.createBiquadFilter();
      filter.type = layer.filter.type;
      filter.frequency.setValueAtTime(clampFreq(layer.filter.freq * pitch), at);
      if (layer.filter.freqEnd !== undefined) {
        filter.frequency.exponentialRampToValueAtTime(clampFreq(layer.filter.freqEnd * pitch), stop);
      }
      if (layer.filter.q !== undefined) filter.Q.value = layer.filter.q;
      src.connect(filter);
      filter.connect(env);
      track.nodes.push(filter);
      trackSource(track, src);
      src.start(at, Math.random() * 0.5);
      src.stop(stop);
    } else {
      const osc = context.createOscillator();
      osc.type = layer.wave;
      osc.frequency.setValueAtTime(layer.f0 * pitch, at);
      if (layer.f1 !== layer.f0) osc.frequency.exponentialRampToValueAtTime(layer.f1 * pitch, at + layer.dur);
      source = osc;
      let head: AudioNode = osc;
      if (layer.filter) {
        const f = context.createBiquadFilter();
        f.type = layer.filter.type;
        f.frequency.value = clampFreq(layer.filter.freq * pitch);
        if (layer.filter.q !== undefined) f.Q.value = layer.filter.q;
        osc.connect(f);
        track.nodes.push(f);
        head = f;
      }
      head.connect(env);
      trackSource(track, osc);
      osc.start(at);
      osc.stop(stop);
    }
  }
}

// ---------- settings ----------

function sanitize(raw: {[key: string]: unknown}, base: SoundSettings): SoundSettings {
  const volume = (value: unknown, fallback: number) =>
    typeof value === 'number' && Number.isFinite(value) ? clamp(value, 0, 1) : fallback;
  return {
    master: volume(raw.master, base.master),
    combat: volume(raw.combat, base.combat),
    ui: volume(raw.ui, base.ui),
    alerts: volume(raw.alerts, base.alerts),
    muted: typeof raw.muted === 'boolean' ? raw.muted : base.muted,
  };
}

type SoundStorage = Pick<Storage, 'getItem' | 'setItem'>;

function defaultStorage(): SoundStorage | undefined {
  try {
    return typeof window === 'undefined' ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
}

const LEGACY_ALERTS_KEY = 'friends-defense.phase-sound';

/** Reads the stored settings. Pure apart from the storage it is given, so it can be tested directly. */
export function loadSettings(storage: SoundStorage | undefined): SoundSettings {
  const fallback: SoundSettings = {...DEFAULT_SOUND_SETTINGS};
  let parsed: Record<string, unknown> = {};
  try {
    const raw = storage?.getItem(SETTINGS_KEY);
    if (raw) {
      const value: unknown = JSON.parse(raw);
      if (typeof value === 'object' && value !== null && !Array.isArray(value)) parsed = value as Record<string, unknown>;
    }
  } catch {
    parsed = {};
  }
  // Legacy: the old phase-alert button stored 'off' under its own key. Keep that choice once, unless alerts were saved since.
  if (typeof parsed.alerts !== 'number') {
    let legacyOff = false;
    try {
      legacyOff = storage?.getItem(LEGACY_ALERTS_KEY) === 'off';
    } catch {
      legacyOff = false;
    }
    if (legacyOff) parsed = {...parsed, alerts: 0};
  }
  return sanitize(parsed, fallback);
}

function saveSettings(storage: SoundStorage | undefined, settings: SoundSettings) {
  try {
    storage?.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // Storage can be blocked; the settings still apply for this page view.
  }
}

// ---------- engine ----------

interface Graph {
  context: AudioContext;
  master: GainNode;
  buses: Record<SoundBus, GainNode>;
  noise: AudioBuffer;
}

export function createSoundEngine(storage: SoundStorage | undefined = defaultStorage()): SoundEngine | null {
  if (typeof window === 'undefined' || typeof window.AudioContext !== 'function') return null;

  let settings = loadSettings(storage);
  let graph: Graph | undefined;
  const recordings = new Map<SoundName, AudioBuffer>();
  const lastPlayed = new Map<SoundName, number>();
  const activeMachinegunSources = new Set<string>();
  const activePerName = new Map<SoundName, number>();
  let activeTotal = 0;

  function effectiveMaster(s: SoundSettings) {
    return s.muted ? 0 : s.master * MASTER_SCALE;
  }

  function applyGains(immediate: boolean) {
    if (!graph) return;
    const now = graph.context.currentTime;
    const targets: [AudioParam, number][] = [
      [graph.master.gain, effectiveMaster(settings)],
      [graph.buses.combat.gain, settings.combat],
      [graph.buses.ui.gain, settings.ui],
    ];
    for (const [param, value] of targets) {
      if (immediate) param.value = value;
      else param.setTargetAtTime(value, now, 0.02);
    }
  }

  function build(context: AudioContext): Graph {
    const master = context.createGain();
    const compressor = context.createDynamicsCompressor();
    compressor.threshold.value = -18;
    compressor.knee.value = 12;
    compressor.ratio.value = 4;
    compressor.attack.value = 0.003;
    compressor.release.value = 0.15;
    master.connect(compressor);
    compressor.connect(context.destination);
    const combat = context.createGain();
    const ui = context.createGain();
    combat.connect(master);
    ui.connect(master);
    return {context, master, buses: {combat, ui}, noise: makeNoise(context)};
  }

  function preloadRecordings(context: AudioContext) {
    for (const name of RECORDING_NAMES) {
      void (async () => {
        // Revised recordings keep their filenames on the server.
        const version = name === 'shot-machinegun' || name === 'work-repair' ? '?v=2' : '';
        const response = await fetch(`/sounds/${name}.mp3${version}`);
        if (response.ok) recordings.set(name, await context.decodeAudioData(await response.arrayBuffer()));
      })().catch(() => {});
    }
  }

  function unlock() {
    try {
      if (!graph) {
        const context = new window.AudioContext();
        graph = build(context);
        applyGains(true);
        preloadRecordings(context);
      }
      if (graph.context.state !== 'running') void graph.context.resume().catch(() => {});
    } catch {
      // Audio is optional; the game keeps running without it.
    }
  }

  function admit(name: SoundName, bus: SoundBus, now: number): boolean {
    const gap = bus === 'ui' ? UI_GAP : (MIN_GAP[name] ?? DEFAULT_COMBAT_GAP);
    const last = lastPlayed.get(name);
    if (last !== undefined && now - last < gap) return false;
    if (bus === 'combat') {
      if ((activePerName.get(name) ?? 0) >= MAX_VOICES_PER_NAME) return false;
      if (activeTotal >= MAX_VOICES) return false;
    }
    lastPlayed.set(name, now);
    return true;
  }

  function play(cue: SoundCue) {
    const g = graph;
    if (!g || g.context.state !== 'running') return;
    if (settings.muted) return;
    const bus = soundBus(cue.name);
    if (settings.master * settings[bus] === 0) return;
    const recording = recordings.get(recordingAliases[cue.name] ?? cue.name);
    const layers = SYNTHESIZED[cue.name];
    if (!recording && !layers) return;
    const machinegunSource = cue.name === 'shot-machinegun' ? cue.sourceId ?? '' : null;
    if (machinegunSource !== null && activeMachinegunSources.has(machinegunSource)) return;
    if (!admit(cue.name, bus, performance.now())) return;

    const context = g.context;
    const gain = clamp(finite(cue.intensity, 1), 0, 1.5) * (1 - 0.75 * clamp(finite(cue.distance, 0), 0, 1)) * jitter(0.1);
    if (gain <= 0) return;
    const pitch = clamp(finite(cue.pitch, 1), 0.5, 2) * jitter(0.06);
    // Recordings and synthesized cues share the same gain, pan and voice limits.
    const voiceGain = context.createGain();
    voiceGain.gain.value = gain;
    const nodes: AudioNode[] = [voiceGain];
    if (typeof context.createStereoPanner === 'function') {
      const panner = context.createStereoPanner();
      panner.pan.value = clamp(finite(cue.pan, 0), -1, 1);
      voiceGain.connect(panner);
      panner.connect(g.buses[bus]);
      nodes.push(panner);
    } else {
      voiceGain.connect(g.buses[bus]);
    }

    if (machinegunSource !== null) activeMachinegunSources.add(machinegunSource);
    activeTotal++;
    activePerName.set(cue.name, (activePerName.get(cue.name) ?? 0) + 1);
    const track: Track = {
      nodes,
      pending: 0,
      done: () => {
        for (const node of track.nodes) node.disconnect();
        activeTotal--;
        if (machinegunSource !== null) activeMachinegunSources.delete(machinegunSource);
        const left = (activePerName.get(cue.name) ?? 1) - 1;
        if (left > 0) activePerName.set(cue.name, left);
        else activePerName.delete(cue.name);
      },
    };
    try {
      const start = context.currentTime + 0.005;
      if (recording) {
        const source = context.createBufferSource();
        source.buffer = recording;
        source.playbackRate.value = pitch;
        source.connect(voiceGain);
        trackSource(track, source);
        try {
          source.start(start);
        } catch (error) {
          track.pending--;
          throw error;
        }
      } else if (layers) {
        buildLayers(context, g.noise, voiceGain, layers, start, pitch, track);
      }
    } catch {
      // A failed voice must not leak its slot.
      if (track.pending === 0) track.done();
    }
  }

  if (typeof document !== 'undefined') {
    document.addEventListener('pointerdown', unlock, true);
    document.addEventListener('keydown', unlock, true);
  }

  return {
    play,
    settings: () => ({...settings}),
    setSettings(patch) {
      settings = sanitize({...settings, ...patch}, settings);
      saveSettings(storage, settings);
      applyGains(false);
    },
    unlock,
  };
}

/** Renders a synthesized cue at pitch 1 without randomness. Used for a sanity check; returns null without OfflineAudioContext. */
export function renderRecipeOffline(name: SoundName, sampleRate = 22050): Promise<Float32Array> | null {
  if (typeof OfflineAudioContext !== 'function') return null;
  const layers = SYNTHESIZED[name];
  if (!layers) return null;
  const longest = layers.reduce((max, layer) => Math.max(max, layerEnd(layer)), 0);
  const length = Math.ceil((longest + 0.1) * sampleRate);
  const context = new OfflineAudioContext(1, length, sampleRate);
  const out = context.createGain();
  out.connect(context.destination);
  const track: Track = {nodes: [], pending: 0, done: () => {}};
  buildLayers(context, makeNoise(context), out, layers, context.currentTime + 0.005, 1, track);
  return context.startRendering().then((buffer) => buffer.getChannelData(0));
}
