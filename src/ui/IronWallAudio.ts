/**
 * A short, restrained cue for IRON WALL coming online.
 *
 * Web Audio is created lazily and unlocked from the first ordinary interaction,
 * so importing this file never starts audio and an autoplay policy can never
 * turn a gift into an exception. If a buff lands before the page is unlocked,
 * the newest cue is held and played after the next gesture.
 */
import type { TeamId } from '../core/Config';
import { AudioBus } from './AudioBus';


/** Smallest non-zero gain accepted by an exponential ramp. */
const SILENCE = 0.0001;
/** Slight stereo separation says which half raised its shields without shouting. */
const TEAM_PAN = 0.16;

export class IronWallAudio {
  private context: AudioContext | null = null;
  private pendingTeam: TeamId | null = null;
  private listening = false;
  private disposed = false;

  private readonly unlock = (): void => {
    void this.resumeAndFlush();
  };

  constructor() {
    this.listenForUnlock();
  }

  /** Play one shields-up cue, or hold the newest one until audio is unlocked. */
  play(team: TeamId): void {
    if (this.disposed) return;
    this.pendingTeam = team;
    void this.resumeAndFlush();
  }

  /** Remove gesture listeners and release this helper's private audio context. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.pendingTeam = null;
    this.stopListeningForUnlock();

    const context = this.context;
    this.context = null;
    if (context && context.state !== 'closed') {
      void context.close().catch(() => {});
    }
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
    /*
     * The shared bus, not a context of this module's own.
     *
     * Four separate `AudioContext`s used to exist here, each wired straight to
     * `destination` — which meant nothing could ever be turned down, and the
     * RESURRECTION duck had no mix to duck. See `AudioBus`.
     */
    this.context = AudioBus.get().audioContext();
    return this.context;
  }

  private async resumeAndFlush(): Promise<void> {
    if (this.disposed) return;
    const context = this.audioContext();
    if (!context) {
      this.pendingTeam = null;
      return;
    }

    if (context.state === 'suspended') {
      try {
        await context.resume();
      } catch {
        // The unlock listeners will try again from a user gesture.
      }
    }

    if (this.disposed || context.state !== 'running') return;
    this.stopListeningForUnlock();

    const team = this.pendingTeam;
    this.pendingTeam = null;
    if (team !== null) this.sound(context, team);
  }

  /** Synthesize a low thrum under three quiet, inharmonic steel partials. */
  private sound(context: AudioContext, team: TeamId): void {
    try {
      const at = context.currentTime + 0.008;
      const master = context.createGain();
      master.gain.setValueAtTime(0.3, at);

      let tail: AudioNode = master;
      let panner: StereoPannerNode | null = null;
      if (typeof context.createStereoPanner === 'function') {
        panner = context.createStereoPanner();
        panner.pan.setValueAtTime(team === 0 ? -TEAM_PAN : TEAM_PAN, at);
        master.connect(panner);
        tail = panner;
      }
      tail.connect(AudioBus.get().master ?? context.destination);

      // A tiny pitch distinction complements the pan and survives a mono mix.
      const pitch = team === 0 ? 1 : 0.975;
      const tones: readonly {
        frequency: number; level: number; duration: number; type: OscillatorType;
      }[] = [
        { frequency: 48, level: 0.16, duration: 0.82, type: 'sine' },
        { frequency: 112, level: 0.18, duration: 0.56, type: 'triangle' },
        { frequency: 181, level: 0.1, duration: 0.4, type: 'sine' },
        { frequency: 287, level: 0.055, duration: 0.27, type: 'triangle' },
      ];

      let remaining = tones.length;
      const release = (): void => {
        remaining--;
        if (remaining > 0) return;
        master.disconnect();
        panner?.disconnect();
      };

      for (const tone of tones) {
        const oscillator = context.createOscillator();
        const gain = context.createGain();
        const end = at + tone.duration;

        oscillator.type = tone.type;
        oscillator.frequency.setValueAtTime(tone.frequency * pitch, at);
        oscillator.frequency.exponentialRampToValueAtTime(
          tone.frequency * pitch * 0.985,
          end,
        );

        gain.gain.setValueAtTime(SILENCE, at);
        gain.gain.exponentialRampToValueAtTime(tone.level, at + 0.009);
        gain.gain.exponentialRampToValueAtTime(SILENCE, end);

        oscillator.connect(gain);
        gain.connect(master);
        oscillator.onended = () => {
          oscillator.disconnect();
          gain.disconnect();
          release();
        };
        oscillator.start(at);
        oscillator.stop(end + 0.02);
      }
    } catch {
      // Audio is feedback, never a reason for the live view to fail.
    }
  }
}
