/**
 * What each side has lost, and where.
 *
 * A running count of the dead per team, plus a short buffer of the most recent
 * fallen with the ground they fell on. Nothing here revives, restores, refunds
 * or reserves anything — it is a record, and it is deliberately incapable of
 * being anything else. Every field is read-only to callers, there is no handle
 * back to the entity, and a record holds no state a unit could be rebuilt from.
 *
 * ## Why it exists as its own system
 *
 * The RESURRECTION tier needed two things the game already knew and had never
 * written down: how many men a side has lost this match, and where the last
 * dozen of them died. Both are pure consequences of deaths that already happen,
 * both are useful well beyond one gift — a post-match recap, a commentary line,
 * a director cue — and neither costs anything to keep.
 *
 * ## Why the count is not the same number as the buffer
 *
 * `lostBy` counts every soldier and machine a side has lost since the match
 * began and never forgets one. `recentFallen` remembers only the last handful,
 * because the only thing anyone needs positions for is the recent past. Keeping
 * them separate is the point: a gift that stands twelve men up must be able to
 * say "twelve came, forty-seven are still gone", and it can only say that if the
 * total is a real total rather than the length of a buffer.
 *
 * ## Structures are not people
 *
 * Buildings and defences are excluded. "What this side has lost" in the sense
 * the muster means it is men and machines that were standing somewhere, and a
 * barracks is neither — standing a rifleman in the footprint of a demolished
 * factory is not the image, and counting it would inflate the number that the
 * whole tier is built on telling the truth about.
 */
import type { TeamId } from '../core/Config';

/**
 * How many recent deaths keep a position, per side.
 *
 * Twelve is one muster, and the buffer holds well over that so a second muster
 * arriving behind the first can walk further back through the ledger rather
 * than standing men on ground the first one has already used.
 */
const RECENT_CAPACITY = 48;

/** One thing this side lost, and the ground it was standing on. */
export interface FallenRecord {
  /** Entity id of the dead unit. An identifier, not a handle — it is gone. */
  readonly entityId: number;
  readonly defId: string;
  /** Display name of the type, for replacement-language labels. */
  readonly name: string;
  readonly gx: number;
  readonly gy: number;
  /** Simulation seconds at which it fell. */
  readonly at: number;
}

export class LossLedger {
  private readonly counts: [number, number] = [0, 0];
  private readonly fallen: [FallenRecord[], FallenRecord[]] = [[], []];

  /**
   * Note that a side lost something.
   *
   * Called from the one place every death already passes through, on the page
   * running the war and on every page watching one — see `World.recordLoss`.
   * That matters: the ceremony is reconstructed client-side from unit arrivals,
   * but the *count* is a number on screen that somebody paid to see, so it
   * travels on the wire rather than being rebuilt from whatever deaths a page
   * happened to be connected for.
   */
  record(
    team: TeamId, entityId: number, defId: string, name: string,
    gx: number, gy: number, at: number,
  ): void {
    this.counts[team]++;
    const list = this.fallen[team];
    list.push({ entityId, defId, name, gx, gy, at });
    if (list.length > RECENT_CAPACITY) list.shift();
  }

  /** Everything this side has lost since the match began. Never decreases. */
  lostBy(team: TeamId): number {
    return this.counts[team];
  }

  /**
   * The most recent fallen, newest first.
   *
   * Newest first because the freshest ground is the ground the fighting is
   * actually on: a muster that walked from the oldest record forward would
   * stand twelve men on a hillside the war left ten minutes ago.
   */
  recentFallen(team: TeamId, limit = RECENT_CAPACITY): readonly FallenRecord[] {
    const list = this.fallen[team];
    const wanted = Math.max(0, Math.min(limit, list.length));
    const out: FallenRecord[] = [];
    for (let i = list.length - 1; i >= list.length - wanted; i--) out.push(list[i]);
    return out;
  }

  /**
   * Overwrite a side's total from an authoritative source.
   *
   * For replicating pages only. A page that joined the broadcast twenty minutes
   * in has watched a fraction of the deaths and would otherwise put a confident,
   * wrong number under a donor's name. The positions are not overwritten — those
   * are only ever used for a ceremony that is scheduled by the world anyway.
   */
  overwriteTotal(team: TeamId, total: number): void {
    this.counts[team] = Math.max(0, Math.floor(total));
  }

  /** A new match starts with nobody lost. */
  clear(): void {
    this.counts[0] = 0;
    this.counts[1] = 0;
    this.fallen[0].length = 0;
    this.fallen[1].length = 0;
  }
}
