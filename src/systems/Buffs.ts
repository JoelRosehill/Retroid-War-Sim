/**
 * Timed advantages bought by the audience.
 *
 * One system covers the whole middle of the gift ladder — aimbot, rage, iron
 * wall, overclock — because they are all the same shape: a side gets a
 * multiplier on something for a number of seconds, and everyone can see whose
 * name is on it. Building them as four separate features would have been four
 * times the code for one idea.
 *
 * ## Extending, never stacking
 *
 * Two viewers sending the same buff *extend* it; they do not multiply it. This
 * is the difference between a lively stream and a broken one: multiplicative
 * stacking means a side with three generous viewers hits triple fire rate at
 * quadruple accuracy and the match is over, which punishes everyone watching —
 * including the people who paid. Duration is the thing money buys, and it is
 * capped so a single viewer cannot hold an advantage open indefinitely.
 *
 * ## Fading in and out
 *
 * Every buff has a strength that ramps up at the start and back down at the end
 * rather than snapping between 1 and 2. A hard edge on a fire-rate multiplier
 * reads as a bug — the army stutters — and a hard edge on the iron-wall tint
 * looks like a rendering fault. Interpolating costs one multiply and makes the
 * whole system feel deliberate.
 */
import type { TeamId } from '../core/Config';

export const enum BuffKind {
  /** Every shot connects. */
  Aimbot = 0,
  /** Faster fire and faster movement. */
  Rage = 1,
  /** Half damage taken, and the army looks like steel. */
  IronWall = 2,
  /** Production floods out of the base. */
  Overclock = 3,
}

export const BUFF_COUNT = 4;

/** How a buff presents itself: what it is called, how long, and what it owns. */
export interface BuffLook {
  readonly label: string;
  readonly seconds: number;
  /**
   * The colour this buff owns everywhere it appears — badge, callout, and the
   * per-unit tell on the battlefield.
   *
   * Four buffs can be running across two armies at once, and a viewer has to be
   * able to tell which is which without reading anything. Colour does that work,
   * so each buff gets one and no two are close: cold red for surgical
   * precision, heat orange for frenzy, cold steel for armour, electric gold for
   * production.
   */
  readonly colour: number;
  /** Which shape the badge draws. Implemented in `BuffBadges`. */
  readonly glyph: 'reticle' | 'flame' | 'shield' | 'bolt';
  /**
   * What the callout shouts when it lands, in the viewer's terms.
   *
   * Not the mechanic — "accuracy floor 1.0" means nothing to anyone watching.
   * This is the promise the gift made, repeated back at the moment it comes
   * true, which is the only moment it can be believed.
   */
  readonly cry: string;
}

/** What each buff is called on screen, how long one gift buys, and its identity. */
export const BUFF_INFO: Readonly<Record<BuffKind, BuffLook>> = {
  [BuffKind.Aimbot]: {
    label: 'AIMBOT', seconds: 30, colour: 0xff3b30, glyph: 'reticle',
    cry: 'YOUR SIDE CANNOT MISS',
  },
  [BuffKind.Rage]: {
    label: 'RAGE', seconds: 20, colour: 0xff8c1a, glyph: 'flame',
    cry: 'FASTER GUNS, FASTER LEGS',
  },
  [BuffKind.IronWall]: {
    label: 'IRON WALL', seconds: 20, colour: 0x8fa8c8, glyph: 'shield',
    cry: 'HALF DAMAGE TAKEN',
  },
  [BuffKind.Overclock]: {
    label: 'OVERCLOCK', seconds: 30, colour: 0xf2c14e, glyph: 'bolt',
    cry: 'EVERY FACTORY FLAT OUT · 3× AND NEVER EMPTY',
  },
};

/**
 * One buff arriving, for the surfaces that announce it.
 *
 * Raised where buffs are granted and streamed to replicas as a bounded event
 * history. Older servers can still be inferred in `overwrite`, which keeps the
 * wire migration backwards compatible.
 */
export interface BuffAnnouncement {
  readonly seq: number;
  readonly kind: BuffKind;
  readonly team: TeamId;
  readonly donor: string;
  /** Simulation time the contribution landed. */
  readonly at: number;
  /** True when this contribution joined a buff lifecycle already in progress. */
  readonly extended: boolean;
  /** True when it hit the ceiling and no further gift can lengthen it. */
  readonly maxed: boolean;
  /** True when the cap prevented this contribution adding its full paid duration. */
  readonly maxHeld: boolean;
  /** Seconds the buff has left at the moment of the announcement. */
  readonly remaining: number;
  /** Seconds this contribution actually added after applying the cap. */
  readonly added: number;
  /** Number of paid gifts represented by this one atomic contribution event. */
  readonly repeatCount: number;
  /** Distinct viewers credited during this uninterrupted run. */
  readonly contributorCount: number;
}

/** Announcements kept for the UI to pick up; anything older has been seen. */
const ANNOUNCE_HISTORY = 8;
/**
 * Seconds of increase that count as a deliberate extension rather than noise.
 *
 * A replicating page compares each snapshot's remaining time against the last,
 * and that number normally falls. Only a rise means somebody paid — but the
 * rise has to clear the jitter of two snapshots arriving out of order.
 */
const EXTENSION_EPSILON = 0.5;

/**
 * Longest any one buff may run, however much is spent on it.
 *
 * Three gifts deep is generous and still bounded. Without a ceiling the correct
 * strategy for a wealthy viewer is to keep one buff open for the entire match,
 * which stops being an event and becomes the weather.
 */
export const BUFF_MAX_MULTIPLE = 3;
/** Seconds the effect takes to come up, and to bleed away at the end. */
export const BUFF_RAMP_IN = 0.3;
export const BUFF_RAMP_OUT = 1;

interface Active {
  remaining: number;
  /** Age of this uninterrupted run. Extensions deliberately do not reset it. */
  age: number;
  /** Who paid, for the banner. */
  donor: string;
  /** Names are kept only on the authority; the wire needs the compact count. */
  contributors: Set<string>;
  contributorCount: number;
}

export interface BuffReport {
  readonly kind: BuffKind;
  readonly label: string;
  readonly remaining: number;
  readonly donor: string;
  /** Run age preserves the ramp exactly on replicas and reconnects. */
  readonly age?: number;
  readonly contributorCount?: number;
}

export class BuffSystem {
  private readonly teams: [Map<BuffKind, Active>, Map<BuffKind, Active>] = [
    new Map(), new Map(),
  ];

  /** Newest last. Drained by nobody — readers track the last `seq` they showed. */
  readonly announcements: BuffAnnouncement[] = [];
  private nextSeq = 1;
  private readonly listeners = new Set<(event: BuffAnnouncement) => void>();

  constructor(private readonly clock: () => number = () => 0) {}

  private announce(
    event: Omit<BuffAnnouncement, 'seq' | 'at'>, notifySimulation = true,
  ): BuffAnnouncement {
    const announcement: BuffAnnouncement = {
      seq: this.nextSeq++,
      at: this.clock(),
      ...event,
    };
    this.announcements.push(announcement);
    if (this.announcements.length > ANNOUNCE_HISTORY) this.announcements.shift();
    if (notifySimulation) {
      for (const listener of this.listeners) listener(announcement);
    }
    return announcement;
  }

  /** Observe authoritative contributions without polling the presentation history. */
  subscribe(listener: (event: BuffAnnouncement) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Bounded contribution stream for snapshots. */
  recentAnnouncements(limit = ANNOUNCE_HISTORY): readonly BuffAnnouncement[] {
    const count = Math.max(0, Math.floor(limit));
    return count === 0 ? [] : this.announcements.slice(-count);
  }

  /**
   * Append authoritative wire events without re-firing simulation listeners.
   * Replica owns the sequence watermark; this method is still idempotent so a
   * repeated snapshot cannot duplicate a callout for another consumer.
   */
  ingestAnnouncements(events: readonly BuffAnnouncement[]): void {
    const known = new Set(this.announcements.map((event) => event.seq));
    for (const event of events) {
      if (known.has(event.seq)) continue;
      this.announcements.push(event);
      known.add(event.seq);
      this.nextSeq = Math.max(this.nextSeq, event.seq + 1);
    }
    this.announcements.sort((a, b) => a.seq - b.seq);
    while (this.announcements.length > ANNOUNCE_HISTORY) this.announcements.shift();
  }

  /**
   * Give a side a buff, or extend one it already has.
   *
   * @returns the seconds now remaining, so the caller can announce it.
   */
  grant(team: TeamId, kind: BuffKind, donor: string, repeatCount = 1): number {
    const base = BUFF_INFO[kind].seconds;
    const repeats = Number.isFinite(repeatCount)
      ? Math.max(1, Math.min(200, Math.round(repeatCount)))
      : 1;
    const current = this.teams[team].get(kind);
    const before = current?.remaining ?? 0;
    const cap = base * BUFF_MAX_MULTIPLE;
    const remaining = Math.min(cap, before + base * repeats);
    const added = remaining - before;

    let active: Active;
    if (current) {
      if (!current.contributors.has(donor)) {
        current.contributors.add(donor);
        current.contributorCount++;
      }
      current.remaining = remaining;
      current.donor = donor;
      active = current;
    } else {
      active = {
        remaining,
        age: 0,
        donor,
        contributors: new Set([donor]),
        contributorCount: 1,
      };
      this.teams[team].set(kind, active);
    }

    this.announce({
      kind,
      team,
      donor,
      extended: current !== undefined,
      maxed: remaining >= cap - 0.1,
      // A near-full timer may accept a fraction of the paid duration before the
      // ceiling clips it. That is still MAX HELD: the cap prevented a full gift.
      maxHeld: current !== undefined && added < base * repeats - 1e-6,
      remaining,
      added,
      repeatCount: repeats,
      contributorCount: active.contributorCount,
    });
    return remaining;
  }

  update(dt: number): void {
    for (const side of this.teams) {
      for (const [kind, active] of side) {
        active.age += dt;
        active.remaining -= dt;
        if (active.remaining <= 0) side.delete(kind);
      }
    }
  }

  /**
   * Cancel every running buff on both sides, at once.
   *
   * Cancelled, not expired. Nothing ramps down, nothing announces, and no
   * contribution is credited — the armies these were bought for are being
   * annihilated in the same second, and a RAGE badge counting itself out over a
   * dead map is the effect outliving everything it applied to.
   *
   * Only the world-destruction event calls this. See `WorldEnd`.
   */
  cancelAll(): void {
    for (const side of this.teams) side.clear();
  }

  /** How many buffs are running across both sides. The assertion reads this. */
  get activeCount(): number {
    return this.teams[0].size + this.teams[1].size;
  }

  /** Seconds left, or 0. */
  remaining(team: TeamId, kind: BuffKind): number {
    return this.teams[team].get(kind)?.remaining ?? 0;
  }

  /**
   * How strongly the buff is applying right now, 0 to 1.
   *
   * Ramped at both ends — see the note at the top of the file. Everything that
   * reads a buff goes through this rather than through a boolean, so nothing in
   * the game ever sees an advantage appear or vanish on a single frame.
   */
  strength(team: TeamId, kind: BuffKind): number {
    const active = this.teams[team].get(kind);
    if (!active) return 0;
    const rampUp = Math.min(1, active.age / BUFF_RAMP_IN);
    const rampDown = Math.min(1, active.remaining / BUFF_RAMP_OUT);
    return Math.max(0, Math.min(rampUp, rampDown));
  }

  // --- What the simulation asks -------------------------------------------------

  /**
   * Chance a shot from this side connects regardless of range, 0 when off.
   *
   * Expressed as a floor rather than a multiplier: aimbot means "cannot miss",
   * and a multiplier on an already-high accuracy would be a rounding error.
   */
  accuracyFloor(team: TeamId): number {
    return this.strength(team, BuffKind.Aimbot);
  }

  /** Multiplier on how often this side's weapons fire. */
  fireRate(team: TeamId): number {
    return 1 + 0.25 * this.strength(team, BuffKind.Rage);
  }

  /** Multiplier on how fast this side moves. */
  speed(team: TeamId): number {
    return 1 + 0.25 * this.strength(team, BuffKind.Rage);
  }

  /** Multiplier on damage this side *receives*. */
  damageTaken(team: TeamId): number {
    return 1 - 0.5 * this.strength(team, BuffKind.IronWall);
  }

  /** Multiplier on how fast this side builds. */
  production(team: TeamId): number {
    return 1 + 2 * this.strength(team, BuffKind.Overclock);
  }

  // --- Reporting -----------------------------------------------------------------

  /** Everything running on a side, for the broadcast banner. */
  list(team: TeamId): BuffReport[] {
    const out: BuffReport[] = [];
    for (const [kind, active] of this.teams[team]) {
      out.push({
        kind,
        label: BUFF_INFO[kind].label,
        remaining: active.remaining,
        donor: active.donor,
        age: active.age,
        contributorCount: active.contributorCount,
      });
    }
    return out.sort((a, b) => b.remaining - a.remaining);
  }

  /** Replace all state from an authoritative snapshot. */
  overwrite(
    team: TeamId, reports: readonly BuffReport[], inferAnnouncements = true,
  ): void {
    const side = this.teams[team];

    /*
     * Build the replacement beside the live map rather than clearing it first.
     *
     * Age is the ramp clock. New snapshots carry it explicitly; older snapshots
     * preserve the local age so a 40-second extension cannot repeatedly look like
     * a brand-new buff and reset its strength to zero.
     */
    const next = new Map<BuffKind, Active>();

    /*
     * Work out what is *new* before replacing anything.
     *
     * A watching page never sees `grant` — the gift landed in the one world that
     * has an economy — so the only evidence a buff was just bought is the shape
     * of the state arriving. A kind that was not here a moment ago is a new
     * grant; one whose remaining time went *up* is an extension, because
     * remaining only ever falls on its own. Reconstructed rather than streamed,
     * exactly like the tracers and the summons.
     */
    for (const report of reports) {
      const before = side.get(report.kind);
      const extended = before !== undefined
        && report.remaining > before.remaining + EXTENSION_EPSILON;
      if (inferAnnouncements && (!before || extended)) {
        const cap = BUFF_INFO[report.kind].seconds * BUFF_MAX_MULTIPLE;
        const added = Math.max(0, report.remaining - (before?.remaining ?? 0));
        this.announce({
          kind: report.kind,
          team,
          donor: report.donor,
          extended,
          maxed: report.remaining >= cap - 0.1,
          maxHeld: false,
          remaining: report.remaining,
          added,
          repeatCount: Math.max(1, Math.round(added / BUFF_INFO[report.kind].seconds)),
          contributorCount: report.contributorCount ?? before?.contributorCount ?? 1,
        }, false);
      }

      next.set(report.kind, {
        remaining: report.remaining,
        age: report.age ?? (before
          ? before.age + Math.max(0, before.remaining - report.remaining)
          : Math.max(0, BUFF_INFO[report.kind].seconds - report.remaining)),
        donor: report.donor,
        contributors: new Set([report.donor]),
        contributorCount: report.contributorCount ?? before?.contributorCount ?? 1,
      });
    }

    side.clear();
    for (const [kind, active] of next) side.set(kind, active);
  }
}
