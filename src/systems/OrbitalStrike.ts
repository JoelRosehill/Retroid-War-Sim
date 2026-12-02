/**
 * A circle drawn on the ground, five seconds of siren, and one line from orbit.
 *
 * ## The contradiction this tier was built on
 *
 * NUKE cost 25,999 coins and promised to end the map, while `SimEntity.strikeFloor`
 * sat in the codebase for the sole purpose of preventing exactly that. The most
 * expensive gift in the game was the one the engine was written to defeat, and
 * the engine won without saying anything.
 *
 * The floor is correct and it stays. What changed is that the clamp now
 * announces itself — see `ClampLog` — and that the tier stopped selling a
 * match-ender and started selling the thing it can actually deliver: five
 * seconds where the whole broadcast is looking at a circle somebody drew, and a
 * permanent scar on the terrain afterwards.
 *
 * ## The countdown is the product
 *
 * Not the explosion. Everyone knowing what is coming, and being able to see
 * precisely which ground is inside the footprint, is worth more than the flash —
 * and it costs nothing, because the telegraph is cosmetic. Nothing here changes
 * targeting and no unit flees the circle. If evasion AI is ever added, this
 * telegraph has to be re-balanced before it ships, because a five-second warning
 * against an enemy that can react is a different weapon entirely.
 *
 * ## One at a time
 *
 * Two strikes flashing at once is both unreadable and a photosensitivity
 * hazard, so this holds a global lock with a minimum spacing between impacts and
 * queues the rest, crediting their donors immediately. Same discipline as the
 * mothership crossing.
 */
import type { TeamId } from '../core/Config';

/** Seconds between the reticle landing and the impact. The whole product. */
export const COUNTDOWN_SECONDS = 5;

/** The weapon's splash, in tiles. Drawn exactly, never larger. */
export const STRIKE_RADIUS = 7;

/**
 * Seconds between one impact and the next being allowed to start its countdown.
 *
 * Readability and photosensitivity at once: the flash is the highest-risk
 * effect in the game, and this is what guarantees it can never repeat quickly.
 */
const MIN_SPACING = 6;

/** Seconds the result card stays up after impact. */
const RESULT_HOLD = 6;

/** Where a strike is in its life. */
export type StrikePhase = 'countdown' | 'impact' | 'complete';

/** What the reticle, the banner and the wire read. */
export interface StrikeRun {
  readonly id: number;
  readonly team: TeamId;
  readonly donor: string;
  readonly gx: number;
  readonly gy: number;
  readonly radius: number;
  readonly phase: StrikePhase;
  /** Whole seconds left, 5 down to 0. Only meaningful during the countdown. */
  readonly countdown: number;
  /** 0 to 1 across the countdown, for the tightening reticle. */
  readonly tighten: number;
  /** Confirmed kills, resolved after impact. -1 while still unknown. */
  readonly kills: number;
  readonly vehicles: number;
  /** Set when the strike floor held a headquarters up. */
  readonly heldAt: number | null;
  readonly queued: number;
}

interface Strike {
  id: number;
  team: TeamId;
  donor: string;
  gx: number;
  gy: number;
  age: number;
  phase: StrikePhase;
  kills: number;
  vehicles: number;
  heldAt: number | null;
  /** Entity id of the munition, so kills can be attributed to it exactly. */
  munitionId: number;
}

export class OrbitalStrikeDirector {
  private running: Strike | null = null;
  private readonly waiting: { team: TeamId; donor: string }[] = [];
  private nextId = 1;
  private sinceImpact = MIN_SPACING;

  /**
   * @param aim chooses the impact point for a side, or null if it cannot.
   * @param fire launches the munition at the locked point and returns its entity
   *   id, or 0 if nothing could be launched.
   * @param resolve reports confirmed kills for a munition after it detonated.
   * @param onImpact called once at detonation, for the crater and the audio.
   */
  constructor(
    private readonly aim: (team: TeamId) => { gx: number; gy: number } | null,
    private readonly fire: (team: TeamId, gx: number, gy: number) => number,
    private readonly resolve: (munitionId: number)
      => { kills: number; vehicles: number; heldAt: number | null },
    private readonly onImpact: (strike: StrikeRun) => void = () => {},
    private readonly onLock: (team: TeamId, donor: string) => void = () => {},
  ) {}

  /**
   * Ask for a strike.
   *
   * @returns whether the countdown began now. False means it is queued — the
   *   caller should credit the donor immediately rather than letting the most
   *   expensive gift in the game appear to do nothing.
   */
  request(team: TeamId, donor: string): boolean {
    if (this.running || this.sinceImpact < MIN_SPACING) {
      this.waiting.push({ team, donor });
      return false;
    }
    return this.begin(team, donor);
  }

  private begin(team: TeamId, donor: string): boolean {
    const at = this.aim(team);
    if (!at) {
      // Nowhere to aim. The gift is not silently swallowed — it stays queued so
      // a later tick, with an army back on the field, can fire it.
      this.waiting.unshift({ team, donor });
      return false;
    }
    this.running = {
      id: this.nextId++,
      team,
      donor,
      gx: at.gx,
      gy: at.gy,
      age: 0,
      phase: 'countdown',
      kills: -1,
      vehicles: 0,
      heldAt: null,
      munitionId: 0,
    };
    this.onLock(team, donor);
    return true;
  }

  update(dt: number): void {
    this.sinceImpact += dt;
    const run = this.running;
    if (!run) {
      const next = this.waiting.shift();
      if (next && this.sinceImpact >= MIN_SPACING) {
        if (!this.begin(next.team, next.donor)) this.waiting.shift();
      }
      return;
    }

    run.age += dt;

    if (run.phase === 'countdown' && run.age >= COUNTDOWN_SECONDS) {
      run.phase = 'impact';
      run.munitionId = this.fire(run.team, run.gx, run.gy);
      this.sinceImpact = 0;
      return;
    }

    /*
     * Kills are read after the fact, from what the simulation actually
     * recorded, and never from a radius query taken before the shot. A
     * pre-impact count includes everything that was standing there and would
     * report men who walked out of the circle as dead.
     */
    if (run.phase === 'impact' && run.age >= COUNTDOWN_SECONDS + IMPACT_SETTLE) {
      const result = this.resolve(run.munitionId);
      run.kills = result.kills;
      run.vehicles = result.vehicles;
      run.heldAt = result.heldAt;
      run.phase = 'complete';
      this.onImpact(this.reportFrom(run));
    }

    if (run.phase === 'complete'
      && run.age >= COUNTDOWN_SECONDS + IMPACT_SETTLE + RESULT_HOLD) {
      this.running = null;
    }
  }

  private reportFrom(run: Strike): StrikeRun {
    const left = Math.max(0, COUNTDOWN_SECONDS - run.age);
    return {
      id: run.id,
      team: run.team,
      donor: run.donor,
      gx: run.gx,
      gy: run.gy,
      radius: STRIKE_RADIUS,
      phase: run.phase,
      /*
       * Nudged off the integer boundary before rounding up.
       *
       * Thirty steps of a thirtieth of a second is not exactly one second in
       * floating point, so sampling near a tick could land either side of it —
       * measured as a countdown reading `5 4 3 3 2 1`. A repeated digit on the
       * one number the whole broadcast is staring at reads as broken.
       */
      countdown: Math.max(0, Math.ceil(left - 1e-6)),
      tighten: Math.max(0, Math.min(1, run.age / COUNTDOWN_SECONDS)),
      kills: run.kills,
      vehicles: run.vehicles,
      heldAt: run.heldAt,
      queued: this.waiting.length,
    };
  }

  /** What the reticle and the banner read, or null when the sky is quiet. */
  get report(): StrikeRun | null {
    return this.running ? this.reportFrom(this.running) : null;
  }

  get active(): boolean { return this.running !== null; }

  clear(): void {
    this.running = null;
    this.waiting.length = 0;
    this.sinceImpact = MIN_SPACING;
  }
}

/**
 * Seconds between launch and reading the result.
 *
 * The munition is a real object with a real flight, so the damage does not
 * resolve on the same tick it is fired. This is long enough for it to arrive and
 * for the losses to be recorded, and short enough that the result card still
 * feels like part of the same event.
 */
const IMPACT_SETTLE = 2.5;
