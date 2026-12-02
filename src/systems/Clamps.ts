/**
 * When a rule changes an outcome, the game says so.
 *
 * ## The contradiction this exists to end
 *
 * `SimEntity.strikeFloor` prevents a one-shot munition from taking a
 * headquarters below a tenth of its health. It is a good rule and it stays: a
 * single purchase deciding a match turns the broadcast into a credit-card
 * contest and ends the show the audience came for. But the NUKE tier's copy
 * promised "it ends the map" — so the most expensive gift in the game was the
 * one the engine was specifically written to defeat, and the engine won
 * *silently*. A number got clamped, nothing said anything, and the difference
 * between "this weapon is weaker than advertised" and "a rule stopped it" was
 * invisible.
 *
 * A silent clamp is a lie. A stated one is a story: the strike landed, the base
 * is a wreck, and it is still standing.
 *
 * ## Why this is a general primitive rather than a NUKE feature
 *
 * Any rule that quietly alters a result has the same problem. This records the
 * requested value, the applied value and which rule was responsible, so the
 * readout can report it and the probe can assert it. Adding a second clamp
 * later means emitting one more event, not building a second honesty system.
 *
 * ## What it must never do
 *
 * Change anything. Nothing here alters damage, and nothing in the simulation
 * reads these events back — they are written at the moment of truth and
 * consumed only by presentation. A clamp record with any influence over the
 * clamp would be a rule reporting on itself.
 */
import type { TeamId } from '../core/Config';

/** Which rule bit. Extend as more clamps learn to announce themselves. */
export type ClampRule = 'strikeFloor';

/** One moment where a rule changed what would otherwise have happened. */
export interface ClampEvent {
  readonly seq: number;
  readonly rule: ClampRule;
  /** Simulation seconds. */
  readonly at: number;
  readonly entityId: number;
  readonly defId: string;
  readonly team: TeamId;
  /** Damage the weapon would have dealt. */
  readonly requested: number;
  /** Damage the rule allowed. */
  readonly applied: number;
  /** Health the entity was left holding, and what share of its maximum. */
  readonly remaining: number;
  readonly remainingFraction: number;
  /** True when the unclamped hit would have destroyed it — the beat worth having. */
  readonly wouldHaveKilled: boolean;
}

/** Recent clamps, bounded. A log, not a ledger — nothing accumulates forever. */
const CAPACITY = 16;

export class ClampLog {
  private readonly events: ClampEvent[] = [];
  private nextSeq = 1;

  emit(event: Omit<ClampEvent, 'seq'>): ClampEvent {
    const stored: ClampEvent = { ...event, seq: this.nextSeq++ };
    this.events.push(stored);
    if (this.events.length > CAPACITY) this.events.shift();
    return stored;
  }

  /** Everything recorded, oldest first. */
  get list(): readonly ClampEvent[] { return this.events; }

  /** The most recent clamp still worth putting on screen, or null. */
  latest(now: number, freshFor = 8): ClampEvent | null {
    for (let i = this.events.length - 1; i >= 0; i--) {
      const event = this.events[i];
      if (now - event.at <= freshFor) return event;
    }
    return null;
  }

  /** Overwrite from an authoritative source, for replicating pages. */
  overwrite(events: readonly ClampEvent[]): void {
    this.events.length = 0;
    for (const event of events) this.events.push(event);
    for (const event of events) this.nextSeq = Math.max(this.nextSeq, event.seq + 1);
  }

  clear(): void {
    this.events.length = 0;
    this.nextSeq = 1;
  }
}

/**
 * The line to put on screen for a clamp.
 *
 * Split out so the probe can assert the exact strings. Every word is chosen
 * against a specific failure: it says `HELD` rather than `SURVIVED` because the
 * building did not do anything, and it quotes the real remaining percentage
 * rather than rounding — a headquarters shown at 0% and still standing is the
 * lie this whole file exists to prevent.
 */
export function clampHeadline(event: ClampEvent): string {
  const pct = Math.max(1, Math.round(event.remainingFraction * 100));
  return `HQ HELD AT ${pct}% — STRUCTURE INTEGRITY FLOOR`;
}

/** The same fact for the readout, phrased as an outcome rather than a rule. */
export function clampReadout(event: ClampEvent): string {
  const pct = Math.max(1, Math.round(event.remainingFraction * 100));
  return `HQ REDUCED TO ${pct}% · HELD`;
}
