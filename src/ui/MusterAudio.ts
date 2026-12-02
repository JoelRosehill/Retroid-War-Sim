/**
 * One low bell, into a silence.
 *
 * Every other gift on the board is louder than the last. This one goes the
 * other way, and in a game made of explosions that is the loudest thing
 * available: the mix drops out, a bell rings, twelve men stand up, and the war
 * comes back. The silence does most of the work — see {@link AudioBus.duck},
 * which is where it actually happens.
 *
 * ## Why the bell is synthesised rather than sampled
 *
 * Same reason every sprite in this project is drawn in code: the repo ships no
 * assets. A bell is a decaying stack of inharmonic partials, which is a handful
 * of oscillators, and the version that costs nothing sounds close enough at the
 * bitrate a phone speaker on a live stream is going to reproduce.
 *
 * ## What it will not do
 *
 * It will not ring twice for a chain of gifts. The duck carries the cooldown
 * and the bell follows it: a second muster inside the window gets its ceremony
 * without silencing the broadcast again, because a solemn beat repeated five
 * times in twenty seconds is not solemn, it is a fault.
 */
import type { TeamId } from '../core/Config';
import type { World } from '../systems/World';
import { AudioBus } from './AudioBus';

/** Partials of the bell, as multiples of the root, with their weights. */
const PARTIALS: readonly (readonly [number, number])[] = [
  [1, 0.5], [2.0, 0.22], [2.98, 0.16], [4.13, 0.1], [5.43, 0.06],
];

/** The root, in hertz. Low enough to read as a bell rather than a chime. */
const ROOT = 98;

/** Seconds the bell takes to die away. Long — it rings across the whole pause. */
const DECAY = 3.2;

export class MusterAudio {
  private lastRing = -Infinity;
  /** The muster id each side was last heard to open. */
  private readonly heard: [number, number] = [-1, -1];

  /**
   * Watch the world for a muster opening, and ring for it.
   *
   * Driven from the replicated report rather than from the scheduler, because
   * the scheduler only exists on the page actually running the war — on the
   * broadcast it lives in the world server, which has no speakers. Every page
   * that can hear anything rings its own bell off the same field, which is the
   * same bargain the tracers and the summons run on.
   */
  sync(world: World): void {
    for (const team of [0, 1] as TeamId[]) {
      const report = world.musterReports[team];
      if (!report) {
        // Cleared so a later muster with a recycled id still rings.
        this.heard[team] = -1;
        continue;
      }
      if (report.id === this.heard[team]) continue;
      this.heard[team] = report.id;
      /*
       * The duck is always requested and usually refused.
       *
       * Deciding here whether this muster "deserves" silence would need to know
       * what every other one is doing; the bus already holds that answer in one
       * place as a cooldown, so this asks every time and lets it say no.
       */
      this.open(true);
    }
  }

  /**
   * Ring for a muster opening.
   *
   * @param duck whether to ask for the mix to go down with it. The bus has the
   *   final say through its own cooldown.
   */
  open(duck: boolean): void {
    const bus = AudioBus.get();
    bus.resume();
    const context = bus.audioContext();
    if (!context) return;

    /*
     * The bell rings *before* the duck takes effect, deliberately.
     *
     * It is the thing that causes the silence rather than a thing heard during
     * it — the strike lands at full level and the mix falls away underneath its
     * tail. Ducking first and then ringing would bury the one sound this gift
     * has.
     */
    const rang = this.ring(context);
    if (duck && rang) bus.duck();
  }

  /** @returns whether a bell actually sounded. */
  private ring(context: AudioContext): boolean {
    const now = context.currentTime;
    // Its own guard as well as the bus's: two bells overlapping is a clang.
    if (now - this.lastRing < DECAY * 0.6) return false;
    this.lastRing = now;

    const out = AudioBus.get().master ?? context.destination;
    const bell = context.createGain();
    bell.gain.value = 0.9;
    bell.connect(out);

    for (const [ratio, weight] of PARTIALS) {
      const osc = context.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = ROOT * ratio;

      const gain = context.createGain();
      /*
       * Struck, not faded in: a near-instant attack and a long exponential
       * tail. Higher partials die first, which is what separates a bell from
       * an organ — the sound gets darker as it rings out.
       */
      const tail = DECAY / (1 + ratio * 0.55);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(weight, now + 0.006);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + tail);

      osc.connect(gain);
      gain.connect(bell);
      osc.start(now);
      osc.stop(now + tail + 0.05);
    }

    // A soft low thud under the strike, so it has a body on a phone speaker.
    const body = context.createOscillator();
    body.type = 'triangle';
    body.frequency.setValueAtTime(ROOT * 0.5, now);
    const bodyGain = context.createGain();
    bodyGain.gain.setValueAtTime(0.0001, now);
    bodyGain.gain.exponentialRampToValueAtTime(0.3, now + 0.02);
    bodyGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.9);
    body.connect(bodyGain);
    bodyGain.connect(bell);
    body.start(now);
    body.stop(now + 0.95);

    return true;
  }
}
