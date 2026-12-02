/**
 * Synthesised industrial cue for OVERCLOCK's lifecycle.
 *
 * The sound follows the same sequenced buff announcements as the callout and
 * factory bus, so an authoritative world and every watching page hear the same
 * activation/extension. Expiry is derived from state because it is not a paid
 * event: the last turbine winds down when the timer actually reaches zero.
 *
 * Web Audio is opened lazily. If autoplay is locked, only the newest cue is
 * retained and released on the first ordinary gesture; visuals never wait for
 * it. Closely spaced contributions coalesce into one machine beat rather than
 * stacking oscillators into noise.
 */
import type { TeamId } from '../core/Config';
import { AudioBus } from './AudioBus';
import { BuffKind } from '../systems/Buffs';
import type { World } from '../systems/World';

type CueKind = 'activate' | 'extend' | 'max' | 'expire';

interface Cue {
  readonly team: TeamId;
  readonly kind: CueKind;
}

const SILENCE = 0.0001;
const TEAM_PAN = 0.18;
/** Wall seconds between machine cues during a gift storm. */
const COALESCE_SECONDS = 0.42;

export class OverclockAudio {
  private context: AudioContext | null = null;
  private noise: AudioBuffer | null = null;
  private pending: Cue | null = null;
  private listening = false;
  private disposed = false;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private lastSeq = 0;
  private lastPlayedAt = -Infinity;
  private readonly wasActive: [boolean, boolean] = [false, false];

  private readonly unlock = (): void => {
    void this.resumeAndFlush();
  };

  constructor() {
    this.listenForUnlock();
  }

  update(world: World): void {
    if (this.disposed) return;

    for (const announcement of world.buffs.announcements) {
      if (announcement.seq <= this.lastSeq) continue;
      this.lastSeq = Math.max(this.lastSeq, announcement.seq);
      if (announcement.kind !== BuffKind.Overclock) continue;
      this.queue({
        team: announcement.team,
        kind: announcement.maxHeld ? 'max'
          : !announcement.extended ? 'activate'
            : announcement.maxed ? 'max' : 'extend',
      });
    }

    for (const team of [0, 1] as TeamId[]) {
      const active = world.buffs.remaining(team, BuffKind.Overclock) > 0;
      if (this.wasActive[team] && !active) this.queue({ team, kind: 'expire' });
      this.wasActive[team] = active;
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.pending = null;
    if (this.flushTimer !== null) clearTimeout(this.flushTimer);
    this.flushTimer = null;
    this.stopListeningForUnlock();
    const context = this.context;
    this.context = null;
    if (context && context.state !== 'closed') void context.close().catch(() => {});
  }

  private queue(cue: Cue): void {
    const now = typeof performance === 'undefined' ? Date.now() : performance.now();
    if (now - this.lastPlayedAt < COALESCE_SECONDS * 1000) {
      // Keep the strongest semantic beat in the window; a MAX pulse should not
      // be replaced by the ordinary extension that happened beside it.
      if (!this.pending || this.priority(cue.kind) >= this.priority(this.pending.kind)) {
        this.pending = cue;
      }
      if (this.flushTimer === null) {
        const wait = COALESCE_SECONDS * 1000 - (now - this.lastPlayedAt);
        this.flushTimer = setTimeout(() => {
          this.flushTimer = null;
          void this.resumeAndFlush();
        }, Math.max(0, wait));
      }
      return;
    }
    this.pending = cue;
    void this.resumeAndFlush();
  }

  private priority(kind: CueKind): number {
    if (kind === 'activate') return 3;
    if (kind === 'max') return 2;
    if (kind === 'expire') return 1;
    return 0;
  }

  private listenForUnlock(): void {
    if (this.listening || typeof window === 'undefined') return;
    this.listening = true;
    window.addEventListener('pointerdown', this.unlock, { passive: true });
    window.addEventListener('touchend', this.unlock, { passive: true });
    window.addEventListener('keydown', this.unlock);
  }

  private stopListeningForUnlock(): void {
    if (!this.listening || typeof window === 'undefined') return;
    this.listening = false;
    window.removeEventListener('pointerdown', this.unlock);
    window.removeEventListener('touchend', this.unlock);
    window.removeEventListener('keydown', this.unlock);
  }

  private audioContext(): AudioContext | null {
    if (this.context) return this.context;
    if (this.disposed) return null;
    // The shared bus — see `AudioBus`, and the note in `HordeAudio`.
    this.context = AudioBus.get().audioContext();
    return this.context;
  }

  private async resumeAndFlush(): Promise<void> {
    if (this.disposed) return;
    const context = this.audioContext();
    if (!context) {
      this.pending = null;
      return;
    }
    if (context.state === 'suspended') {
      try {
        await context.resume();
      } catch {
        // A real gesture will invoke this again.
      }
    }
    if (this.disposed || context.state !== 'running') return;
    this.stopListeningForUnlock();

    const cue = this.pending;
    this.pending = null;
    if (!cue) return;
    this.lastPlayedAt = typeof performance === 'undefined' ? Date.now() : performance.now();
    this.sound(context, cue);
  }

  private sound(context: AudioContext, cue: Cue): void {
    try {
      const at = context.currentTime + 0.008;
      const master = context.createGain();
      master.gain.setValueAtTime(cue.kind === 'activate' ? 0.24 : 0.16, at);

      let tail: AudioNode = master;
      let panner: StereoPannerNode | null = null;
      if (typeof context.createStereoPanner === 'function') {
        panner = context.createStereoPanner();
        panner.pan.setValueAtTime(cue.team === 0 ? -TEAM_PAN : TEAM_PAN, at);
        master.connect(panner);
        tail = panner;
      }
      tail.connect(AudioBus.get().master ?? context.destination);

      const releaseAt = cue.kind === 'activate' ? at + 1.05 : at + 0.82;
      const cleanup = (): void => {
        master.disconnect();
        panner?.disconnect();
      };

      if (cue.kind === 'expire') {
        this.turbine(context, master, at, 245, 58, 0.78, 0.14, cleanup);
        return;
      }

      // The breaker K-THUNK. Short, low, and dry so it reads as machinery rather
      // than another battlefield explosion.
      const breaker = context.createOscillator();
      const breakerGain = context.createGain();
      breaker.type = 'square';
      breaker.frequency.setValueAtTime(cue.kind === 'activate' ? 58 : 82, at);
      breaker.frequency.exponentialRampToValueAtTime(34, at + 0.14);
      breakerGain.gain.setValueAtTime(0.32, at);
      breakerGain.gain.exponentialRampToValueAtTime(SILENCE, at + 0.18);
      breaker.connect(breakerGain).connect(master);
      breaker.start(at);
      breaker.stop(at + 0.2);

      const high = cue.kind === 'max' ? 340 : cue.kind === 'activate' ? 270 : 225;
      this.turbine(
        context, master, at + 0.04,
        cue.kind === 'activate' ? 78 : 130,
        high,
        cue.kind === 'activate' ? 0.86 : 0.46,
        cue.kind === 'max' ? 0.18 : 0.12,
      );

      // Restrained band-limited crackle: short grains instead of a continuous
      // hiss, so rapid paid extensions remain audible without masking the war.
      this.noise ??= this.makeNoise(context);
      const crackle = context.createBufferSource();
      const filter = context.createBiquadFilter();
      const crackleGain = context.createGain();
      crackle.buffer = this.noise;
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(cue.kind === 'max' ? 2300 : 1750, at);
      filter.Q.setValueAtTime(1.4, at);
      crackleGain.gain.setValueAtTime(SILENCE, at);
      crackleGain.gain.linearRampToValueAtTime(0.11, at + 0.035);
      crackleGain.gain.exponentialRampToValueAtTime(SILENCE, releaseAt);
      crackle.connect(filter).connect(crackleGain).connect(master);
      crackle.start(at);
      crackle.stop(releaseAt);
      crackle.onended = cleanup;
    } catch {
      // Audio feedback must never be able to interrupt a live render.
    }
  }

  private turbine(
    context: AudioContext,
    destination: AudioNode,
    at: number,
    from: number,
    to: number,
    duration: number,
    level: number,
    ended?: () => void,
  ): void {
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.type = 'sawtooth';
    oscillator.frequency.setValueAtTime(from, at);
    oscillator.frequency.exponentialRampToValueAtTime(to, at + duration);
    gain.gain.setValueAtTime(SILENCE, at);
    gain.gain.exponentialRampToValueAtTime(level, at + Math.min(0.12, duration * 0.25));
    gain.gain.exponentialRampToValueAtTime(SILENCE, at + duration);
    oscillator.connect(gain).connect(destination);
    oscillator.onended = () => {
      oscillator.disconnect();
      gain.disconnect();
      ended?.();
    };
    oscillator.start(at);
    oscillator.stop(at + duration + 0.01);
  }

  private makeNoise(context: AudioContext): AudioBuffer {
    const buffer = context.createBuffer(1, Math.ceil(context.sampleRate * 1.1), context.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) {
      const gate = i % 997 < 34 || i % 613 < 17 ? 1 : 0.08;
      data[i] = (Math.random() * 2 - 1) * gate;
    }
    return buffer;
  }
}
