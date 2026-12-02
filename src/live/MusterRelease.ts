/**
 * Twelve men standing up where this side's dead fell.
 *
 * The tier used to say "everyone you have lost stands back up", which was false
 * in both halves: twelve is not everyone, and nothing in this game raises the
 * dead. Building a resurrection to fit the sentence would have been a large
 * balance change hidden inside a cosmetic ticket — at 5,500 coins it would have
 * been the strongest thing on the board by a distance. So the sentence changed
 * and this was built instead, and it is careful about the difference.
 *
 * ## Nothing here revives anything
 *
 * This schedules twelve ordinary heavy gunners. It reads the loss ledger for
 * *ground* — where the last dozen men fell — and stands the new arrivals on it.
 * It never restores a unit, never refunds a cost, never scales with the death
 * count, and never touches a record for anything but its coordinates. The dead
 * stay dead and the counter says so out loud.
 *
 * ## The counter is the design
 *
 *   `12 MUSTERED · 47 LOST THIS MATCH`
 *
 * Two numbers that must never be mistaken for one. `stood` counts gunners that
 * have actually got to their feet and stops at twelve; `lost` is the real
 * running total and is deliberately, usually, much larger. There is no
 * percentage, no "recovered", and no arithmetic between them. The close-out
 * line — twelve came, forty-seven are still gone — is the whole gift in one
 * string, and it is only worth anything because the second number is true.
 *
 * ## Repeats do not merge
 *
 * Unlike the march, a second gift is a second muster: its own twelve, its own
 * donor, its own progress. They are staggered by a second so the ash columns do
 * not run together into one grey wall, and a running muster's chosen ground is
 * off limits to the next one, which walks further back through the ledger
 * instead of standing two men in the same place.
 */
import type { TeamId } from '../core/Config';
import type { FallenRecord } from '../systems/LossLedger';
import type { World } from '../systems/World';

/** Gunners in one muster. Fixed: this count never scales with anything. */
export const MUSTER_SIZE = 12;

/**
 * Seconds between the callout and the first column of ash.
 *
 * Longer than any other gift's lead-in, and that is the point. The bell rings
 * into it and the mix is ducked across it — the pause is the product, and a
 * pause that is not long enough to notice is not a pause.
 */
export const MUSTER_LEAD_IN = 0.9;

/** Seconds between one column and the next. Twelve of these is about three seconds. */
const RISE_INTERVAL = 0.25;

/**
 * Seconds the ash rises before the man stands out of it.
 *
 * The beat the whole ceremony hangs on. Without it the column and the figure
 * appear together and it reads as an ordinary spawn with grey smoke on it.
 */
export const ASH_HOLD = 0.55;

/** Seconds the close-out card stays up once the last gunner is on his feet. */
const COMPLETE_HOLD = 4.2;

/** Seconds a muster keeps trying to place a body before it admits it is stuck. */
const HOLDING_AFTER = 1.5;

/** Seconds a second muster on the same side waits before starting its own sequence. */
const STAGGER = 1;

/** Where a gunner actually ended up, and whether it counts as standing in place. */
export interface MusterPlacement {
  readonly gx: number;
  readonly gy: number;
  /**
   * True only when this man took the ground a fallen one was standing on.
   *
   * Decided by whoever did the placing, because that is the only code that
   * knows whether it honoured the requested spot or gave up and used the drop
   * zone. The split goes on screen, so it must not be inferred here.
   */
  readonly inPlace: boolean;
}

/** What the banner and the probe read. One muster, as it stands right now. */
export interface MusterReport {
  readonly id: number;
  readonly team: TeamId;
  readonly donor: string;
  /** Gunners on their feet. Reaches `target` and stops. */
  readonly stood: number;
  readonly target: number;
  /** Of those standing, how many took a fallen man's ground. */
  readonly inPlace: number;
  /** And how many had to come in at the base instead. */
  readonly atDropZone: number;
  /** This side's real running loss total. Context, never a recovery figure. */
  readonly lost: number;
  readonly holding: boolean;
  readonly complete: boolean;
  /** True before the first column, while the mix is ducked. */
  readonly opening: boolean;
}

interface Muster {
  id: number;
  team: TeamId;
  donor: string;
  owed: number;
  stood: number;
  target: number;
  inPlace: number;
  atDropZone: number;
  /** Seconds until the next column. Starts at the lead-in. */
  timer: number;
  started: boolean;
  stalled: number;
  finishing: number;
  /** Mean ground the muster has taken, for the camera. */
  sumX: number;
  sumY: number;
  /**
   * Entity ids of the fallen whose ground this muster has spoken for.
   *
   * Held per muster rather than globally so that finishing one hands its ground
   * back without disturbing another that is still standing men up. Without any
   * claim at all, two musters a second apart would read the same twelve records
   * and put twenty-four men in twelve places.
   */
  claims: Set<number>;
}

export class MusterRelease {
  /** Every muster running, on either side. Concurrent by design — see above. */
  private readonly live: Muster[] = [];
  private nextId = 1;

  /**
   * @param release places one gunner, on the fallen record's ground when one is
   *   given, and reports where it actually stood. Null means it could not be
   *   placed at all, and the body stays owed.
   * @param onRise called as each column starts, before the man stands.
   * @param onOpen called once per muster, for the bell and the camera.
   */
  constructor(
    private readonly world: World,
    private readonly release: (team: TeamId, from: FallenRecord | null)
      => MusterPlacement | null,
    private readonly onRise: (team: TeamId, gx: number, gy: number, index: number) => void
      = () => {},
    private readonly onOpen: (team: TeamId, donor: string, lost: number) => void = () => {},
  ) {}

  /**
   * Open a muster. Never merges — see the note on repeats.
   *
   * @returns whether this is the only muster running for that side, which is
   *   what the caller uses to decide whether to duck the audio. Silencing the
   *   broadcast once is solemn; silencing it four times in a row is a fault.
   */
  request(team: TeamId, count: number, donor: string): boolean {
    const alone = !this.live.some((m) => m.team === team);
    // A second muster on the same side waits its turn, so the columns stay
    // legible as twelve rising figures rather than one grey wall.
    const queued = this.live.filter((m) => m.team === team).length;

    this.live.push({
      id: this.nextId++,
      team,
      donor,
      owed: count,
      stood: 0,
      target: count,
      inPlace: 0,
      atDropZone: 0,
      timer: MUSTER_LEAD_IN + queued * STAGGER,
      started: false,
      stalled: 0,
      finishing: 0,
      sumX: 0,
      sumY: 0,
      claims: new Set(),
    });
    this.onOpen(team, donor, this.world.losses.lostBy(team));
    return alone;
  }

  update(dt: number): void {
    for (let i = this.live.length - 1; i >= 0; i--) {
      const muster = this.live[i];

      if (muster.finishing > 0) {
        muster.finishing -= dt;
        if (muster.finishing <= 0) this.live.splice(i, 1);
        continue;
      }

      muster.timer -= dt;
      if (muster.timer <= 0) {
        muster.timer += RISE_INTERVAL;
        muster.started = true;
        this.rise(muster);
      }
    }

    // Published where the banner reads it, on this page and on every page
    // watching this one. See `World.musterReports`.
    this.world.musterReports[0] = this.reportFor(0);
    this.world.musterReports[1] = this.reportFor(1);
  }

  /** One column: choose ground, stand a man on it, count what actually happened. */
  private rise(muster: Muster): void {
    if (muster.owed <= 0) return;

    const from = this.claimGround(muster);
    const placed = this.release(muster.team, from);

    if (!placed) {
      // Not an error, and not a body written off — it stays owed and the banner
      // says the muster is holding rather than quietly counting it as arrived.
      if (from) muster.claims.delete(from.entityId);
      muster.stalled += RISE_INTERVAL;
      return;
    }

    muster.owed--;
    muster.stood++;
    muster.stalled = 0;
    if (placed.inPlace) muster.inPlace++;
    else muster.atDropZone++;
    muster.sumX += placed.gx;
    muster.sumY += placed.gy;
    this.onRise(muster.team, placed.gx, placed.gy, muster.stood);

    if (muster.owed <= 0) {
      muster.finishing = COMPLETE_HOLD;
      // Its ground goes back into circulation the moment it stops needing it,
      // rather than staying reserved through the close-out card.
      muster.claims.clear();
    }
  }

  /**
   * The next fallen man's ground this muster may use, or null for the base.
   *
   * Newest first. The freshest records are where the fighting actually is; a
   * muster that walked forward from the oldest would stand twelve men on a
   * hillside the war left ten minutes ago. Ground already spoken for by another
   * running muster is skipped rather than shared.
   */
  private claimGround(muster: Muster): FallenRecord | null {
    for (const record of this.world.losses.recentFallen(muster.team)) {
      if (this.spokenFor(record.entityId)) continue;
      muster.claims.add(record.entityId);
      return record;
    }
    return null;
  }

  /** Whether any running muster has already reserved this man's ground. */
  private spokenFor(entityId: number): boolean {
    for (const muster of this.live) {
      if (muster.claims.has(entityId)) return true;
    }
    return false;
  }

  /**
   * What the banner should say for this side, or null when nothing is mustering.
   *
   * When two musters overlap the newest one is reported, because it is the one
   * the camera cut to and the one whose donor is on screen. The other keeps
   * running and keeps its own count; it simply is not the headline.
   */
  reportFor(team: TeamId): MusterReport | null {
    let chosen: Muster | null = null;
    for (const muster of this.live) {
      if (muster.team !== team) continue;
      if (!chosen || muster.id > chosen.id) chosen = muster;
    }
    if (!chosen) return null;
    return {
      id: chosen.id,
      team: chosen.team,
      donor: chosen.donor,
      stood: chosen.stood,
      target: chosen.target,
      inPlace: chosen.inPlace,
      atDropZone: chosen.atDropZone,
      lost: this.world.losses.lostBy(team),
      holding: chosen.stalled >= HOLDING_AFTER && chosen.owed > 0,
      complete: chosen.owed <= 0,
      opening: !chosen.started,
    };
  }

  /** True while any muster is running. Read by the ash budget and the audio duck. */
  get active(): boolean {
    return this.live.length > 0;
  }

  /** Where a side's muster is, for the camera. Null before anyone has stood. */
  frontFor(team: TeamId): { gx: number; gy: number } | null {
    for (let i = this.live.length - 1; i >= 0; i--) {
      const muster = this.live[i];
      if (muster.team !== team || muster.stood === 0) continue;
      return { gx: muster.sumX / muster.stood, gy: muster.sumY / muster.stood };
    }
    return null;
  }

  /** Abandon everything. A match ending mid-muster reports who actually stood. */
  clear(): void {
    // Each muster owns its own ground claims, so dropping them drops those too.
    this.live.length = 0;
  }
}
