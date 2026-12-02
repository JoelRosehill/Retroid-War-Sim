/**
 * Twenty bodies arriving as four ranks on a beat, instead of as a dump.
 *
 * The gift already delivered its count honestly and read as a lie anyway:
 * "twenty bodies, and they keep coming" describes a tide, and what actually
 * happened was a three-second trickle of the same rifleman the one-coin gift
 * sends three of. Nothing here changes what is delivered. It changes *when*,
 * and it tells the truth about it on screen while it happens.
 *
 * ## The rhythm is the product
 *
 * Four ranks of five, three-quarters of a second apart, each landing on a beat
 * with a thump and a counter tick. Same twenty bodies, same three seconds, same
 * riflemen — and four readable arrivals rather than twenty overlapping ones.
 * That is the entire mechanism, and it is worth being clear that it buys nothing
 * mechanically: this is a pacing change, and the value-per-coin question it does
 * not touch is a pricing question.
 *
 * ## Why the count is kept this carefully
 *
 * A counter on a live stream is a promise. `deployed` counts bodies that have
 * *landed* — never queued ones, never planned ones — and it does not decrement
 * when they die, because the claim is "twenty were sent", not "twenty are
 * alive". A body that could not be placed stays owed and stays visible in the
 * total. The one thing this system must never do is round up.
 *
 * ## Repeats
 *
 * A second gift during an active march merges into the same cohort: the beat
 * does not restart, the camera does not cut again, and the total grows to 40.
 * That is the honest reading of "they keep coming" — they keep coming for as
 * long as people keep sending, and the number owed is on screen the whole time.
 */
import type { TeamId } from '../core/Config';
import type { World } from '../systems/World';

/** Bodies released on each beat. Four of these is one gift. */
export const RANK_SIZE = 5;
/** Seconds between beats. Four ranks spans 2.25s; with the lead-in, about three. */
export const RANK_INTERVAL = 0.75;
/**
 * Seconds between the callout and the first rank landing.
 *
 * The whistle, before the boots. Long enough for the banner to be read and the
 * camera to have cut, short enough that the gift does not feel like it stalled.
 */
export const LEAD_IN = 0.55;
/**
 * Seconds the completion card stays up after the last body lands.
 *
 * Then the cohort is forgotten entirely and the bodies are just infantry — no
 * lingering marker, no aura, no prompt to send another.
 */
const COMPLETE_HOLD = 3.4;
/**
 * Seconds a cohort keeps trying before it admits it is stuck.
 *
 * Not a give-up: the bodies stay owed and the banner says so. This only decides
 * when "arriving" becomes "holding — no secure drop zone", which is a thing the
 * audience deserves to be told rather than left to infer from a stalled count.
 */
const HOLDING_AFTER = 1.6;

/** Where one body sits in its rank, so the front comes out wide and shallow. */
export interface HordeSlot {
  /** Which beat this body arrived on, from zero. */
  readonly rank: number;
  /** Position across the rank, from zero. */
  readonly index: number;
  /** How many are in this rank, so the caller can centre it. */
  readonly size: number;
}

/** What the banner and the probe read. A snapshot of one march. */
export interface HordeReport {
  readonly id: number;
  readonly team: TeamId;
  readonly deployed: number;
  readonly target: number;
  readonly donor: string;
  /** How many separate gifts have merged into this march. */
  readonly gifts: number;
  readonly holding: boolean;
  readonly complete: boolean;
}

interface Cohort {
  id: number;
  team: TeamId;
  /** Bodies still to place. Falls only when one actually lands. */
  owed: number;
  /** Bodies that have landed. Never decremented — see the note above. */
  deployed: number;
  /** Everything ever promised, across every merged gift. */
  target: number;
  rank: number;
  /** Seconds until the next beat. */
  timer: number;
  donor: string;
  gifts: number;
  /** Seconds spent failing to place anything. */
  stalled: number;
  /** Seconds left of the completion card. */
  finishing: number;
  /** Mean position of the last rank that actually landed, in grid tiles. */
  landedX: number;
  landedY: number;
  hasLanded: boolean;
}

export class HordeRelease {
  private readonly cohorts: (Cohort | null)[] = [null, null];
  private nextId = 1;

  /**
   * @param release places one body and reports *where* it arrived, or null if
   *   it could not be placed. A refusal is not an error — the drop zone may be
   *   full or under a building — and the body stays owed.
   * @param onBeat called on each rank, for the drum, the thump and the nudge.
   *   Given the number that actually landed, which may be short of `RANK_SIZE`.
   */
  constructor(
    private readonly world: World,
    private readonly release: (team: TeamId, slot: HordeSlot, donor: string)
      => { gx: number; gy: number } | null,
    private readonly onBeat: (team: TeamId, rank: number, landed: number) => void = () => {},
    private readonly onOpen: (team: TeamId, donor: string, merged: boolean) => void = () => {},
  ) {}

  /**
   * Take a gift's worth of bodies, opening a march or joining the one running.
   *
   * @returns whether this opened a new march, so the caller knows whether to cut
   *   the camera. A merge deliberately does not — the shot is already there.
   */
  request(team: TeamId, count: number, donor: string): boolean {
    const existing = this.cohorts[team];
    if (existing && existing.finishing <= 0) {
      existing.owed += count;
      existing.target += count;
      existing.donor = donor;
      existing.gifts++;
      // The beat is deliberately untouched. A merge that reset the cadence
      // would stutter the march every time somebody joined it.
      this.onOpen(team, donor, true);
      return false;
    }

    this.cohorts[team] = {
      id: this.nextId++,
      team,
      owed: count,
      deployed: 0,
      target: count,
      rank: 0,
      timer: LEAD_IN,
      donor,
      gifts: 1,
      stalled: 0,
      finishing: 0,
      landedX: 0,
      landedY: 0,
      hasLanded: false,
    };
    this.onOpen(team, donor, false);
    return true;
  }

  update(dt: number): void {
    for (const team of [0, 1] as TeamId[]) {
      const cohort = this.cohorts[team];
      if (!cohort) continue;

      if (cohort.finishing > 0) {
        cohort.finishing -= dt;
        if (cohort.finishing <= 0) this.cohorts[team] = null;
        continue;
      }


      cohort.timer -= dt;
      if (cohort.timer <= 0) {
        cohort.timer += RANK_INTERVAL;
        this.beat(cohort);
      }
    }

    // Published after the tick, where the banner reads it — on this page and on
    // every page watching this one. See `World.hordeReports`.
    this.world.hordeReports[0] = this.reportFor(0);
    this.world.hordeReports[1] = this.reportFor(1);
  }

  /** One rank: place up to five, count only what landed, tell whoever is listening. */
  private beat(cohort: Cohort): void {
    const wanted = Math.min(RANK_SIZE, cohort.owed);
    let landed = 0;
    let sumX = 0;
    let sumY = 0;

    for (let i = 0; i < wanted; i++) {
      const placed = this.release(cohort.team, {
        rank: cohort.rank, index: i, size: wanted,
      }, cohort.donor);
      if (!placed) continue;
      landed++;
      sumX += placed.gx;
      sumY += placed.gy;
      cohort.owed--;
      cohort.deployed++;
    }

    /*
     * Remember where the rank actually came down.
     *
     * The dust and the camera nudge used to fire at the broadcast focus, which
     * is where the *camera* is — measured twenty-five tiles from where the
     * bodies landed, so the thump played over an empty hillside while the march
     * arrived silently somewhere else. The only honest answer is the mean of the
     * ground the rank actually took.
     */
    if (landed > 0) {
      cohort.landedX = sumX / landed;
      cohort.landedY = sumY / landed;
      cohort.hasLanded = true;
    }

    /*
     * A rank that placed nobody is not a rank.
     *
     * The beat still happened — the cadence must not drift — but the rank index
     * only advances when bodies actually took the ground, so the lateral offsets
     * stay meaningful and a stalled march does not silently walk its formation
     * off into the distance.
     */
    if (landed > 0) {
      cohort.rank++;
      cohort.stalled = 0;
      this.onBeat(cohort.team, cohort.rank, landed);
    } else if (cohort.owed > 0) {
      cohort.stalled += RANK_INTERVAL;
    }

    if (cohort.owed <= 0) cohort.finishing = COMPLETE_HOLD;
  }

  /** What the banner should say for this side, or null when nothing is marching. */
  reportFor(team: TeamId): HordeReport | null {
    const c = this.cohorts[team];
    if (!c) return null;
    return {
      id: c.id,
      team: c.team,
      deployed: c.deployed,
      target: c.target,
      donor: c.donor,
      gifts: c.gifts,
      holding: c.stalled >= HOLDING_AFTER && c.owed > 0,
      complete: c.owed <= 0,
    };
  }

  /** True while either side has a march running. Read by the dust wall. */
  get active(): boolean {
    return this.cohorts[0] !== null || this.cohorts[1] !== null;
  }

  /**
   * Where a side's march actually is: the mean of the last rank that landed.
   *
   * Falls back to the home position only before the first rank has arrived,
   * which is the one moment there is nothing better to point at.
   */
  frontFor(team: TeamId): { gx: number; gy: number } | null {
    const cohort = this.cohorts[team];
    if (!cohort) return null;
    if (!cohort.hasLanded) return this.world.homePosition(team);
    return { gx: cohort.landedX, gy: cohort.landedY };
  }

  /** Abandon everything. A match ending mid-march reports what actually landed. */
  clear(): void {
    this.cohorts[0] = null;
    this.cohorts[1] = null;
  }
}
