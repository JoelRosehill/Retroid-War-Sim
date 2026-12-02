/**
 * One audio context, one master gain, and the ability to go quiet.
 *
 * ## Why this exists
 *
 * The RESURRECTION brief asks for the battle mix to be ducked hard for about a
 * second and a half — in a game made of explosions, cutting the sound is the
 * loudest thing available. It was not buildable as written, and the reason is
 * worth writing down: there was no mix. Every gift stinger in the project built
 * its **own** `AudioContext` and wired straight to `context.destination`, so
 * there was no point at which anything could be turned down, and there is no
 * ambient battle audio at all.
 *
 * So the duck needed a bus before it could need a cue. Everything that makes a
 * sound now shares this one context and hangs off {@link AudioBus.master},
 * which means "quiet for a moment" is a single gain ramp rather than a
 * negotiation between four independent graphs.
 *
 * ## Why one context rather than four
 *
 * Browsers cap the number of live `AudioContext`s, each one carries its own
 * hardware callback, and each one needs its own unlock gesture — so four of
 * them was already a latent bug on top of being unduckable. This is created
 * lazily on the first sound and unlocked by the first gesture, exactly as the
 * individual ones were.
 *
 * ## The duck is deliberately hard to fire twice
 *
 * Silence is only solemn once. A chain of five musters that each silenced the
 * broadcast would turn the best beat in the table into a fault, so the cue
 * carries a cooldown and a second request inside it is ignored rather than
 * queued.
 */

type AudioContextConstructor = new () => AudioContext;

/** Seconds the bus stays down before it comes back up. */
const DUCK_HOLD = 1.5;
/** Seconds the level takes to fall, and to return. Down fast, back up slowly. */
const DUCK_FALL = 0.12;
const DUCK_RISE = 1.1;
/** How far down "quiet" is. Not zero — a dead bus reads as a bug, not a pause. */
const DUCK_LEVEL = 0.06;

/**
 * Seconds before the duck may fire again.
 *
 * Comfortably longer than the ceremony it belongs to, so a chain of gifts gets
 * one silence and then plays normally.
 */
const DUCK_COOLDOWN = 14;

export class AudioBus {
  private static shared: AudioBus | null = null;

  private context: AudioContext | null = null;
  private gain: GainNode | null = null;
  private duckedUntil = -Infinity;
  private lastDuck = -Infinity;

  /** The one bus. Everything that makes a sound uses it. */
  static get(): AudioBus {
    AudioBus.shared ??= new AudioBus();
    return AudioBus.shared;
  }

  /**
   * The context, created on first use, or null where there is no audio at all.
   *
   * Null is a completely ordinary answer: the headless probes, a server-side
   * render and a browser that has not been touched yet all return it, and every
   * caller is expected to give up quietly rather than treat it as a failure.
   */
  audioContext(): AudioContext | null {
    if (this.context) return this.context;
    if (typeof window === 'undefined') return null;
    const Ctor = (window.AudioContext
      ?? (window as unknown as { webkitAudioContext?: AudioContextConstructor })
        .webkitAudioContext) as AudioContextConstructor | undefined;
    if (!Ctor) return null;

    try {
      const context = new Ctor();
      const gain = context.createGain();
      gain.gain.value = 1;
      gain.connect(context.destination);
      this.context = context;
      this.gain = gain;
      return context;
    } catch {
      return null;
    }
  }

  /**
   * Where every sound should connect, instead of `context.destination`.
   *
   * Connecting past this is not a style question — it is the difference between
   * a sound that can be ducked and one that plays straight through the silence.
   */
  get master(): AudioNode | null {
    this.audioContext();
    return this.gain;
  }

  /** Browsers start a context suspended until the page has been interacted with. */
  resume(): void {
    const context = this.audioContext();
    if (context && context.state === 'suspended') void context.resume();
  }

  /**
   * Take the whole mix down for a beat, then let it back up.
   *
   * @returns whether the duck actually fired. False means the cooldown refused
   *   it, and the caller should carry on without one rather than waiting: the
   *   ceremony still happens, it simply does not silence the broadcast again.
   */
  duck(): boolean {
    const context = this.audioContext();
    const gain = this.gain;
    if (!context || !gain) return false;

    const now = context.currentTime;
    if (now - this.lastDuck < DUCK_COOLDOWN) return false;
    this.lastDuck = now;
    this.duckedUntil = now + DUCK_HOLD;

    /*
     * Ramped from the value it currently holds rather than from 1, so a duck
     * landing during a previous one's recovery falls from where the level
     * actually is instead of jumping up to full first.
     */
    gain.gain.cancelScheduledValues(now);
    gain.gain.setValueAtTime(gain.gain.value, now);
    gain.gain.linearRampToValueAtTime(DUCK_LEVEL, now + DUCK_FALL);
    gain.gain.setValueAtTime(DUCK_LEVEL, now + DUCK_HOLD);
    gain.gain.linearRampToValueAtTime(1, now + DUCK_HOLD + DUCK_RISE);
    return true;
  }

  /** Whether the mix is currently down. For anything that wants to hold off. */
  get ducked(): boolean {
    const context = this.context;
    return context !== null && context.currentTime < this.duckedUntil;
  }
}
