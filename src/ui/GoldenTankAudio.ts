/** Coalesced, synthesized entrance cue for GOLDEN TANK deployments. */
import { AudioBus } from './AudioBus';
import { HeroEventKind, HeroKind } from '../systems/Heroes';
import type { World } from '../systems/World';

const COMBO_WINDOW = 1.1;
const FRESH_EVENT = 1.8;

export class GoldenTankAudio {
  private context: AudioContext | null = null;
  private noise: AudioBuffer | null = null;
  private lastSeq = 0;
  private lastPlayedAt = -Infinity;

  update(world: World): void {
    const events = world.heroes.recent(16);
    if (events.length === 0) return;
    let newestSeq = this.lastSeq;
    let shouldPlay = false;
    for (const event of events) {
      if (event.seq <= this.lastSeq) continue;
      newestSeq = Math.max(newestSeq, event.seq);
      if (event.type === HeroEventKind.Deployed && event.heroKind === HeroKind.GoldenTank
        && world.elapsed - event.at <= FRESH_EVENT) shouldPlay = true;
    }
    this.lastSeq = newestSeq;
    if (!shouldPlay || world.elapsed - this.lastPlayedAt < COMBO_WINDOW) return;
    this.lastPlayedAt = world.elapsed;
    this.play();
  }

  private play(): void {
    // The shared bus — see `AudioBus`, and the note in `HordeAudio`.
    this.context ??= AudioBus.get().audioContext();
    const ctx = this.context;
    if (!ctx) return;
    if (ctx.state === 'suspended') void ctx.resume();
    const now = ctx.currentTime + 0.015;

    const master = ctx.createGain();
    master.gain.setValueAtTime(0.0001, now);
    master.gain.exponentialRampToValueAtTime(0.18, now + 0.035);
    master.gain.exponentialRampToValueAtTime(0.0001, now + 1.05);
    master.connect(AudioBus.get().master ?? ctx.destination);

    // Low brass/thrum: two close partials falling into the same root.
    for (const [type, frequency, gain] of [
      ['sawtooth', 110, 0.2], ['triangle', 73.4, 0.28],
    ] as const) {
      const osc = ctx.createOscillator();
      const voice = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(frequency, now);
      osc.frequency.exponentialRampToValueAtTime(frequency * 0.72, now + 0.75);
      voice.gain.setValueAtTime(gain, now);
      voice.gain.exponentialRampToValueAtTime(0.0001, now + 0.85);
      osc.connect(voice).connect(master);
      osc.start(now);
      osc.stop(now + 0.9);
    }

    // Diesel/tread grind, filtered low so it supports rather than hisses.
    this.noise ??= this.makeNoise(ctx);
    const grind = ctx.createBufferSource();
    const grindFilter = ctx.createBiquadFilter();
    const grindGain = ctx.createGain();
    grind.buffer = this.noise;
    grindFilter.type = 'lowpass';
    grindFilter.frequency.setValueAtTime(520, now);
    grindFilter.frequency.exponentialRampToValueAtTime(170, now + 0.8);
    grindGain.gain.setValueAtTime(0.12, now + 0.08);
    grindGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.9);
    grind.connect(grindFilter).connect(grindGain).connect(master);
    grind.start(now + 0.08);
    grind.stop(now + 0.94);

    // Hydraulic KA-CHUNK at the reveal beat.
    const chunk = ctx.createOscillator();
    const chunkGain = ctx.createGain();
    chunk.type = 'square';
    chunk.frequency.setValueAtTime(64, now + 0.48);
    chunk.frequency.exponentialRampToValueAtTime(38, now + 0.62);
    chunkGain.gain.setValueAtTime(0.0001, now);
    chunkGain.gain.setValueAtTime(0.32, now + 0.48);
    chunkGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.68);
    chunk.connect(chunkGain).connect(master);
    chunk.start(now + 0.47);
    chunk.stop(now + 0.7);
  }

  private makeNoise(ctx: AudioContext): AudioBuffer {
    const buffer = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * 1.1), ctx.sampleRate);
    const data = buffer.getChannelData(0);
    let last = 0;
    for (let i = 0; i < data.length; i++) {
      // Brown-ish noise has the mass of treads without a broadband casino hiss.
      last = (last + (Math.random() * 2 - 1) * 0.16) / 1.025;
      data[i] = Math.max(-1, Math.min(1, last * 2.5));
    }
    return buffer;
  }
}
