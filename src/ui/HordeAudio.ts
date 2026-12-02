/**
 * The marching cadence: a whistle, then a drum hit under every rank.
 *
 * Built on the same lazy, gesture-unlocked Web Audio as the other gift cues, and
 * different from all of them in one way that matters: this is not a one-shot.
 * The rhythm *is* the gift, so the beats have to line up with the ranks exactly
 * — which is why nothing here keeps time. `HordeRelease` schedules the ranks and
 * calls `beat()` when one lands, so a drum and a body can never drift apart.
 * The alternative was a metronome in here that agreed with the scheduler most of
 * the time, which is worse than no drum at all.
 *
 * Synthesised rather than sampled, like the rest: a kick is a pitch-swept sine
 * through a short envelope, and a snare is filtered noise. Two oscillators is a
 * marching drum at broadcast quality and costs nothing to ship.
 */
import type { TeamId } from '../core/Config';
import { AudioBus } from './AudioBus';


/** Smallest non-zero gain accepted by an exponential ramp. */
const SILENCE = 0.0001;
/** Slight stereo separation says which half is marching. */
const TEAM_PAN = 0.16;
/** Beats before the accent lands again — four ranks, so the fourth is the big one. */
const ACCENT_EVERY = 4;

export class HordeAudio {
  private context: AudioContext | null = null;
  private noise: AudioBuffer | null = null;
  private listening = false;
  private disposed = false;
  private unlocked = false;
  /** Which side the current march belongs to, for the pan. */
  private team: TeamId = 0;
  private beatIndex = 0;

  private readonly unlock = (): void => {
    void this.resume();
  };

  constructor() {
    this.listenForUnlock();
  }

  /** A march opening: the whistle before the boots. */
  open(team: TeamId): void {
    if (this.disposed) return;
    this.team = team;
    this.beatIndex = 0;
    void this.resume().then(() => this.whistle());
  }

  /**
   * One rank landing.
   *
   * Never queued or held: a drum hit that arrives after the bodies it was meant
   * to accompany is worse than a missed one, so if audio is not unlocked yet
   * this simply does not play. The dust and the camera nudge carry the beat
   * regardless — see the note on keeping the cadence legible without sound.
   */
  beat(): void {
    if (this.disposed || !this.unlocked) return;
    const accent = this.beatIndex % ACCENT_EVERY === ACCENT_EVERY - 1;
    this.beatIndex++;
    this.hit(accent);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stopListeningForUnlock();
    const context = this.context;
    this.context = null;
    this.noise = null;
    if (context && context.state !== 'closed') void context.close().catch(() => {});
  }

  // --- Plumbing ---------------------------------------------------------------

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

  private async resume(): Promise<void> {
    if (this.disposed) return;
    const context = this.ensureContext();
    if (!context) return;
    if (context.state === 'suspended') {
      try { await context.resume(); } catch { return; }
    }
    if (context.state === 'running') this.unlocked = true;
  }

  private ensureContext(): AudioContext | null {
    /*
     * The shared bus, not a context of this module's own.
     *
     * Four separate `AudioContext`s used to exist here, each wired straight to
     * `destination` — which meant nothing could ever be turned down, and the
     * RESURRECTION duck had no mix to duck. See `AudioBus`.
     */
    this.context ??= AudioBus.get().audioContext();
    return this.context;
  }

  /** A second of white noise, made once and reused for every snare. */
  private noiseBuffer(context: AudioContext): AudioBuffer {
    if (this.noise) return this.noise;
    const frames = Math.floor(context.sampleRate * 0.4);
    const buffer = context.createBuffer(1, frames, context.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < frames; i++) data[i] = Math.random() * 2 - 1;
    this.noise = buffer;
    return buffer;
  }

  private pan(context: AudioContext): StereoPannerNode | null {
    if (typeof context.createStereoPanner !== 'function') return null;
    const node = context.createStereoPanner();
    node.pan.value = this.team === 0 ? -TEAM_PAN : TEAM_PAN;
    return node;
  }

  // --- The kit ----------------------------------------------------------------

  /** Two short falling tones: the call that starts a march. */
  private whistle(): void {
    const context = this.context;
    if (!context || !this.unlocked) return;
    const now = context.currentTime;

    for (const [at, from, to] of [[0, 1180, 880], [0.16, 1320, 990]] as const) {
      const osc = context.createOscillator();
      const gain = context.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(from, now + at);
      osc.frequency.exponentialRampToValueAtTime(to, now + at + 0.12);
      gain.gain.setValueAtTime(SILENCE, now + at);
      gain.gain.exponentialRampToValueAtTime(0.14, now + at + 0.02);
      gain.gain.exponentialRampToValueAtTime(SILENCE, now + at + 0.14);

      const panner = this.pan(context);
      osc.connect(gain);
      const out = AudioBus.get().master ?? context.destination;
      if (panner) { gain.connect(panner); panner.connect(out); }
      else gain.connect(out);
      osc.start(now + at);
      osc.stop(now + at + 0.18);
    }
  }

  /**
   * One drum hit: a kick, with a snare over it on the accent.
   *
   * The accent is every fourth beat, which is the last rank of a single gift —
   * so an ordinary HORDE resolves on the big one, and a merged march rolls
   * straight through it into the next four.
   */
  private hit(accent: boolean): void {
    const context = this.context;
    if (!context) return;
    const now = context.currentTime;
    const panner = this.pan(context);
    const sink = AudioBus.get().master ?? context.destination;
    const out = panner ?? sink;
    if (panner) panner.connect(sink);

    // Kick: a sine swept down hard and cut short.
    const kick = context.createOscillator();
    const kickGain = context.createGain();
    kick.type = 'sine';
    kick.frequency.setValueAtTime(accent ? 150 : 120, now);
    kick.frequency.exponentialRampToValueAtTime(accent ? 44 : 52, now + 0.11);
    kickGain.gain.setValueAtTime(SILENCE, now);
    kickGain.gain.exponentialRampToValueAtTime(accent ? 0.34 : 0.22, now + 0.008);
    kickGain.gain.exponentialRampToValueAtTime(SILENCE, now + (accent ? 0.34 : 0.24));
    kick.connect(kickGain);
    kickGain.connect(out);
    kick.start(now);
    kick.stop(now + 0.4);

    if (!accent) return;

    // Snare on the accent only: filtered noise, short.
    const snare = context.createBufferSource();
    snare.buffer = this.noiseBuffer(context);
    const band = context.createBiquadFilter();
    band.type = 'bandpass';
    band.frequency.value = 1900;
    band.Q.value = 0.8;
    const snareGain = context.createGain();
    snareGain.gain.setValueAtTime(SILENCE, now);
    snareGain.gain.exponentialRampToValueAtTime(0.13, now + 0.006);
    snareGain.gain.exponentialRampToValueAtTime(SILENCE, now + 0.2);
    snare.connect(band);
    band.connect(snareGain);
    snareGain.connect(out);
    snare.start(now);
    snare.stop(now + 0.25);
  }
}
