/**
 * Something enormous crosses the sky, and it is incapable of doing anything.
 *
 * The INVASION tier promised a mothership. There is no mothership unit, and the
 * temptation with a 10,000-coin gift is to build one — give it hit points so it
 * can be shot at, a weapon so it earns its price, a hover so it stays. Every one
 * of those turns the biggest cinematic in the game into the biggest balance
 * change in the table.
 *
 * So a set piece is not a unit and cannot become one. It has a fixed path
 * decided at spawn, a phase between 0 and 1, and no other state. It is not in
 * `units`, not in `structures`, not in the spatial hash, not on the nav grid,
 * and it has no health, no weapon and no hitbox — the same structural argument
 * `Monuments` makes, for the same reason. There is no code path by which
 * anything can shoot it, be blocked by it, or be helped by it, because there is
 * nothing to reach.
 *
 * ## What it *is* allowed to do
 *
 * Exactly two things: darken the sky, and open a door. The darkening is a
 * rendered light level and touches no simulation value anywhere — see
 * {@link SetPieceRun.eclipse}. The door hands three ordinary heavy bombers to
 * the ordinary reinforcement path, at which point the set piece is finished
 * with them and they are just aircraft.
 *
 * ## One at a time, globally
 *
 * A map-wide darkening is the one effect in the project that cannot overlap
 * with itself: two eclipses at different phases is a light level fighting
 * itself, and it flattens the thing the tier is selling. So a second gift does
 * not start a second crossing — it queues behind the first and its donor is
 * credited immediately, which is honest about what they bought and when it will
 * happen.
 */
import type { TeamId } from '../core/Config';

/** Seconds the hull takes to cross the map, edge to edge. */
export const CROSSING_SECONDS = 6;

/**
 * Seconds the light takes to fall and to come back.
 *
 * Ramped rather than switched, and slowly, for a reason that is not aesthetic:
 * a map-wide light level that snaps is a strobe, and this can fire repeatedly
 * on a busy stream. Nothing here is permitted to oscillate faster than this.
 */
export const ECLIPSE_RAMP = 1;

/** How dark it gets under the hull. Not black — the war has to stay readable. */
export const ECLIPSE_DEPTH = 0.62;

/** Phase at which each bay opens and drops its craft. */
const BAY_PHASES = [0.34, 0.46, 0.58] as const;

/** Craft carried. Fixed: this never scales with anything. */
export const BAY_COUNT = BAY_PHASES.length;

/** One crossing, as the banner and the wire see it. */
export interface SetPieceRun {
  readonly id: number;
  readonly team: TeamId;
  readonly donor: string;
  /** 0 at the near edge, 1 clear of the far one. */
  readonly phase: number;
  /**
   * Rendered darkness, 0 to 1.
   *
   * A number the renderer multiplies a colour by, and nothing else in the
   * project is allowed to read it. It is deliberately not on the world, not on
   * a team, and not near anything that computes accuracy, vision or detection —
   * the tier's promise is that the eclipse is cosmetic, and the cheapest way to
   * keep that promise is to give the value nowhere to leak into.
   */
  readonly eclipse: number;
  /**
   * Craft that actually left the ship, of {@link BAY_COUNT}.
   *
   * Not the same as bays opened, and the difference is the honest one: a bay
   * whose craft could not be placed still opens, because the hull is on a fixed
   * path and cannot wait for the drop zone to clear. The counter reports what
   * flew, never what was intended.
   */
  readonly deployed: number;
  /** Bays that have opened, which is what the hull's animation follows. */
  readonly baysOpened: number;
  /** How many crossings are waiting behind this one. */
  readonly queued: number;
}

interface Crossing {
  id: number;
  team: TeamId;
  donor: string;
  /** Seconds since the hull entered. */
  age: number;
  /** Doors that have opened. Always reaches `BAY_COUNT`. */
  baysOpened: number;
  /** Craft that reached the field. May be fewer. */
  deployed: number;
}

export class SetPieceDirector {
  private running: Crossing | null = null;
  private readonly waiting: { team: TeamId; donor: string }[] = [];
  private nextId = 1;

  /**
   * @param deploy called once per bay, with the bay's index. Returns whether a
   *   craft actually reached the field; a refusal is counted honestly rather
   *   than reported as a deployment.
   * @param onOpen called when a crossing actually begins, for the camera and
   *   the sub-bass note. Not called for one that merely queued.
   */
  constructor(
    private readonly deploy: (team: TeamId, donor: string, bay: number) => boolean,
    private readonly onOpen: (team: TeamId, donor: string) => void = () => {},
  ) {}

  /**
   * Ask for a crossing.
   *
   * @returns whether it started now. False means it is queued behind one
   *   already in the sky — the caller should credit the donor immediately and
   *   say so, rather than letting the gift look like it did nothing.
   */
  request(team: TeamId, donor: string): boolean {
    if (this.running) {
      this.waiting.push({ team, donor });
      return false;
    }
    this.begin(team, donor);
    return true;
  }

  private begin(team: TeamId, donor: string): void {
    this.running = { id: this.nextId++, team, donor, age: 0, baysOpened: 0, deployed: 0 };
    this.onOpen(team, donor);
  }

  update(dt: number): void {
    const run = this.running;
    if (!run) return;
    run.age += dt;

    const phase = run.age / CROSSING_SECONDS;
    while (run.baysOpened < BAY_COUNT && phase >= BAY_PHASES[run.baysOpened]) {
      /*
       * The bay opens whether or not a craft comes out of it.
       *
       * A blocked deployment — the population cap, no legal ground — must not
       * stall the crossing or silently retry, because the hull is on a fixed
       * path and cannot wait for the drop zone to clear. So the door is counted
       * separately from the aircraft, and the readout quotes the aircraft.
       */
      if (this.deploy(run.team, run.donor, run.baysOpened)) run.deployed++;
      run.baysOpened++;
    }

    if (run.age >= CROSSING_SECONDS + ECLIPSE_RAMP) {
      this.running = null;
      const next = this.waiting.shift();
      if (next) this.begin(next.team, next.donor);
    }
  }

  /**
   * The light level right now, 0 to 1.
   *
   * Ramped in as the hull arrives and out as it leaves, and clamped so a long
   * queue can never hold the map dark: the crossing itself is what darkens the
   * sky, and between crossings the light is fully back regardless of how many
   * are waiting.
   */
  get eclipse(): number {
    const run = this.running;
    if (!run) return 0;
    const inRamp = Math.min(1, run.age / ECLIPSE_RAMP);
    const outRamp = Math.min(1, Math.max(0,
      (CROSSING_SECONDS + ECLIPSE_RAMP - run.age) / ECLIPSE_RAMP));
    return ECLIPSE_DEPTH * Math.min(inRamp, outRamp);
  }

  /** What the banner and the wire read, or null when the sky is clear. */
  get report(): SetPieceRun | null {
    const run = this.running;
    if (!run) return null;
    return {
      id: run.id,
      team: run.team,
      donor: run.donor,
      phase: Math.max(0, Math.min(1, run.age / CROSSING_SECONDS)),
      eclipse: this.eclipse,
      deployed: run.deployed,
      baysOpened: run.baysOpened,
      queued: this.waiting.length,
    };
  }

  /** True while anything is crossing. Read by the global lock. */
  get active(): boolean { return this.running !== null; }

  /** Abandon everything. A match ending mid-crossing restores the light. */
  clear(): void {
    this.running = null;
    this.waiting.length = 0;
  }
}
