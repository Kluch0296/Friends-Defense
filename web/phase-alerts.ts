import type {Phase, PublicSnapshot} from '../src/shared/contracts.js';
import {recordingUrl} from './sound-types.js';

export interface PhaseAlerts {
  update(snapshot: PublicSnapshot): void;
  preview(): void;
  volumeChanged(): void;
}

const NOTES: Record<Exclude<Phase, 'hero-defense'>, readonly number[]> = {
  preparation: [587.33, 440],
  'td-build': [523.25, 659.25],
  'td-assault': [392, 523.25],
};
const PHASES: readonly Phase[] = ['preparation', 'td-build', 'td-assault', 'hero-defense'];
const HORN_HARMONICS = Float32Array.of(0, 1, 0.68, 0.38, 0.23, 0.12, 0.06, 0.03);

function connectVolume(context: AudioContext): GainNode {
  const volume = context.createGain();
  volume.connect(context.destination);
  return volume;
}

function startTone(tone: OscillatorNode, envelope: GainNode, volume: GainNode, start: number, end: number) {
  tone.connect(envelope);
  envelope.connect(volume);
  tone.onended = () => { tone.disconnect(); envelope.disconnect(); };
  tone.start(start);
  tone.stop(end);
}

function playDefenseHorn(context: AudioContext, volume: GainNode, start: number) {
  const tone = context.createOscillator();
  const envelope = context.createGain();
  const end = start + 1.55;
  tone.setPeriodicWave(context.createPeriodicWave(new Float32Array(HORN_HARMONICS.length), HORN_HARMONICS));
  tone.frequency.setValueAtTime(182, start);
  tone.frequency.linearRampToValueAtTime(196, start + 0.2);
  tone.frequency.linearRampToValueAtTime(194, start + 1.05);
  tone.frequency.linearRampToValueAtTime(190, end);
  envelope.gain.setValueAtTime(0, start);
  envelope.gain.linearRampToValueAtTime(0.36, start + 0.18);
  envelope.gain.linearRampToValueAtTime(0.29, start + 0.38);
  envelope.gain.setValueAtTime(0.29, start + 0.92);
  envelope.gain.exponentialRampToValueAtTime(0.05, start + 1.34);
  envelope.gain.exponentialRampToValueAtTime(0.001, end - 0.01);
  startTone(tone, envelope, volume, start, end);
}

export function createPhaseAlerts(volume: () => number): PhaseAlerts | undefined {
  if (typeof window.AudioContext !== 'function') return undefined;
  let audio: { context: AudioContext; volume: GainNode } | undefined;
  const recordings = new Map<Phase, AudioBuffer>();
  let epoch: string | undefined;
  let announcedPhaseId: string | undefined;

  function preloadRecordings(context: AudioContext) {
    for (const phase of PHASES) {
      void (async () => {
        const response = await fetch(recordingUrl('phase-' + phase));
        if (response.ok) recordings.set(phase, await context.decodeAudioData(await response.arrayBuffer()));
      })().catch(() => {});
    }
  }

  function unlock() {
    try {
      if (!audio) {
        const context = new window.AudioContext();
        audio = { context, volume: connectVolume(context) };
        preloadRecordings(context);
      }
      if (audio.context.state !== 'running') void audio.context.resume().catch(() => {});
    } catch {}
  }

  document.addEventListener('click', unlock, true);
  document.addEventListener('keydown', unlock, true);

  // Phase tones are scheduled on the same output as the tones already playing; a silenced output is replaced
  // on unmute so tones scheduled while audible cannot come back.
  let silent = false;

  function playPhase(phase: Phase, level: number) {
    if (!audio) return;
    const { context } = audio;
    audio.volume.gain.value = level;
    const start = context.currentTime + 0.01;
    const recording = recordings.get(phase);
    if (recording) {
      const source = context.createBufferSource();
      source.buffer = recording;
      source.connect(audio.volume);
      source.onended = () => source.disconnect();
      source.start(start);
      return;
    }
    // Synthesized signals stand in until the recording has loaded.
    if (phase === 'hero-defense') {
      playDefenseHorn(context, audio.volume, start);
      return;
    }
    NOTES[phase].forEach((frequency, index) => {
      const at = start + index * 0.15;
      const tone = context.createOscillator();
      const envelope = context.createGain();
      tone.frequency.value = frequency;
      envelope.gain.setValueAtTime(0, at);
      envelope.gain.linearRampToValueAtTime(0.32, at + 0.025);
      envelope.gain.exponentialRampToValueAtTime(0.004, at + 0.23);
      startTone(tone, envelope, audio!.volume, at, at + 0.24);
    });
  }

  return {
    update(snapshot: PublicSnapshot) {
      const newSession = epoch !== snapshot.sessionEpoch;
      if (newSession) {
        epoch = snapshot.sessionEpoch;
        announcedPhaseId = undefined;
      }

      const { phase, phaseId, tdOutcome } = snapshot.run;
      // TD survivors can be waiting off-map. An admin can open HD before spawning enemies.
      const emptyDefense = phase === 'hero-defense' && tdOutcome?.empty !== false && !snapshot.enemies.length;
      if (announcedPhaseId === phaseId || emptyDefense) return;
      announcedPhaseId = phaseId;
      if (newSession || !audio || audio.context.state !== 'running') return;

      const level = volume();
      if (!(level > 0)) return;
      silent = false;
      playPhase(phase, level);
    },

    preview() {
      unlock();
      const level = volume();
      if (!audio || audio.context.state !== 'running' || !(level > 0)) return;
      silent = false;
      playPhase('preparation', level);
    },

    volumeChanged() {
      if (!audio) return;
      const level = volume();
      const now = audio.context.currentTime;
      if (!(level > 0)) {
        silent = true;
        audio.volume.gain.setTargetAtTime(0, now, 0.01);
        return;
      }
      if (silent) {
        // Leave muted tones behind on the old output, then start a fresh one.
        audio.volume.disconnect();
        audio.volume = connectVolume(audio.context);
        audio.volume.gain.value = level;
        silent = false;
        return;
      }
      audio.volume.gain.setTargetAtTime(level, now, 0.01);
    },
  };
}
