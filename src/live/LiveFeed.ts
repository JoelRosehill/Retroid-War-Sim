/**
 * The viewer feed: events in, a bounded number of spawns per tick out.
 *
 * A gift storm is the failure case that matters. TikTok delivers combo streaks in
 * bursts, and a thousand-coin gift arriving alongside two hundred roses is a
 * single instant that wants three hundred units. Instantiating those in one frame
 * drops the stream, which is the one thing a live broadcast cannot survive — so
 * everything queues, and the queue drains at a fixed rate no matter how much is
 * in it.
 *
 * The transport is Server-Sent Events rather than a WebSocket. The traffic is
 * strictly one-way, `EventSource` reconnects on its own, and it needs no
 * dependency at either end — which means the whole pipeline can be exercised
 * against the simulator with nothing installed.
 */
import type { TeamId } from '../core/Config';
import {
  HeroKind, heroInboundNotice, sanitizeHeroDonor, type HeroDeployContext,
} from '../systems/Heroes';
import { giftFor, type GiftDef, type LiveEvent } from './Gifts';

/**
 * Units released per *second*, not per frame.
 *
 * The blueprint says five to ten spawns per frame. At this simulation's thirty
 * ticks a second that is 150–300 units a second, which fills the map inside the
 * first minute and drowns the war the reinforcements are supposed to be joining —
 * a screenshot of the opening seconds showed a forest packed solid with infantry.
 *
 * The right unit is time, not frames: a rate expressed per frame silently changes
 * meaning with the frame rate, and on a live stream the frame rate is the thing
 * varying. Six a second is still far faster than either side can build, so
 * generous support is obvious on screen without replacing the battle.
 */
const SPAWNS_PER_SECOND = 6;
/**
 * Hard ceiling on the backlog.
 *
 * A queue allowed to grow without limit turns a thirty-second gift storm into
 * ten minutes of units trickling in long after the viewers who sent them have
 * left, which reads as a broken game rather than a busy one. Past this the oldest
 * pending support is dropped and the newest kept, because the stream is live and
 * what just happened matters more than what happened a minute ago.
 */
const MAX_BACKLOG = 400;
/** Strikes are rare and loud; never drop one, and never run two at once. */
const STRIKE_COOLDOWN = 4;

export interface LiveOrder {
  readonly team: TeamId;
  readonly gift: GiftDef;
  readonly sender: string;
  /** Present only for the semantic `commander` effect. */
  readonly hero: HeroDeployContext | null;
  /** Units still to be released from this order. */
  remaining: number;
}

/** What the feed did, for the on-screen event ticker. */
export interface LiveNotice {
  readonly text: string;
  readonly team: TeamId;
  readonly coins: number;
  readonly at: number;
}

/**
 * What the broadcast overlay needs from a gift feed.
 *
 * On a page running its own simulation that is `LiveFeed` itself. On a page
 * watching the authoritative world it is `StreamedFeed`, filled from the
 * snapshot — because the gifts landed on the server, in the one world where
 * they can actually spawn anything, and the overlay is only reporting them.
 */
export interface FeedView {
  readonly notices: readonly LiveNotice[];
  readonly totalGifts: number;
  readonly connected: boolean;
  readonly simulated: boolean;
  pendingUnits(): number;
}

/** A feed whose events happened somewhere else. Display only. */
export class StreamedFeed implements FeedView {
  notices: LiveNotice[] = [];
  totalGifts = 0;
  connected = false;
  simulated = false;
  private pending = 0;

  apply(state: {
    readonly notices: readonly (readonly [string, number, number, number])[];
    readonly totalGifts: number;
    readonly connected: boolean;
    readonly simulated: boolean;
    readonly pending: number;
  }): void {
    this.notices = state.notices.map(([text, team, coins, at]) => ({
      text, team: team as TeamId, coins, at,
    }));
    this.totalGifts = state.totalGifts;
    this.connected = state.connected;
    this.simulated = state.simulated;
    this.pending = state.pending;
  }

  pendingUnits(): number { return this.pending; }
}

export class LiveFeed implements FeedView {
  /** Pending support, oldest first. */
  private readonly queue: LiveOrder[] = [];
  private strikeCooldown = 0;
  /** Fractional spawn allowance carried between ticks. */
  private spawnCredit = 0;
  private source: EventSource | null = null;

  /** Rolling record of what viewers have contributed, for the overlay. */
  readonly notices: LiveNotice[] = [];
  readonly contributed: [number, number] = [0, 0];
  totalGifts = 0;
  connected = false;
  /** True once any event has arrived from the test source rather than TikTok. */
  simulated = false;

  /**
   * Handed the effects to apply. The feed owns *when*, the caller owns *what* —
   * so the rate limiting cannot be bypassed by accident from the game side.
   */
  constructor(
    private readonly onUnits: (
      team: TeamId, unitId: string, sender: string, hero: HeroDeployContext | null,
    ) => boolean,
    private readonly onStrike: (team: TeamId, unitId: string, sender: string) => boolean,
    private readonly onTreasury: (team: TeamId, coins: number, sender: string) => void
      = () => {},
    private readonly onBuff: (
      team: TeamId, buff: number, sender: string, repeatCount: number,
    ) => void
      = () => {},
    /** A whole march at once. See the `cohort` branch in `update`. */
    private readonly onCohort: (team: TeamId, count: number, sender: string) => void
      = () => {},
    /** A whole muster at once, for the same reason as the march. */
    private readonly onMuster: (team: TeamId, count: number, sender: string) => void
      = () => {},
    /** One mothership crossing. The craft come out of it, not from the queue. */
    private readonly onMothership: (team: TeamId, sender: string) => void = () => {},
    /**
     * The end of the world.
     *
     * Its own callback rather than a `strike` with a large number, because it
     * is not a weapon — it terminates the match with no winner. See `WorldEnd`.
     *
     * @returns how the request was taken: `started`, `held` while the match is
     *   still too young, or `carried` because one is already running and this
     *   purchase belongs to the next world. Never a boolean, because "it did not
     *   fire" is three different things to the person who paid and they must be
     *   told which.
     */
    private readonly onWorldEnd: (team: TeamId, sender: string)
      => 'started' | 'held' | 'carried' = () => 'carried',
    /**
     * A capital ship, on station for the rest of the match.
     *
     * @returns whether one actually arrived. False means this side already has
     *   one flying — the cap is one per team — and the caller carries the gift
     *   to the next world rather than stacking a second into the sky.
     */
    private readonly onCapital: (team: TeamId, sender: string) => boolean = () => false,
    /** A whole SKYBRIDGE operation, handed to its own phase director. */
    private readonly onSkybridge: (team: TeamId, sender: string) => void = () => {},
    /**
     * A saucer over the enemy's half.
     *
     * @returns whether one arrived. False means this side is already at its cap
     *   of two, and the gift carries rather than being swallowed.
     */
    private readonly onSaucer: (team: TeamId, sender: string) => boolean = () => false,
    /**
     * Four aimed EMP strikes on the other side's heaviest ground.
     *
     * Refusable, like the capital ship and the saucer: one barrage owns the
     * whole broadcast while it runs, so a second cannot start on top of it and
     * is carried to the next world rather than dropped.
     */
    private readonly onBlackout: (team: TeamId, sender: string) => boolean = () => false,
  ) {}

  /**
   * Whether a world-destruction sequence currently owns the map.
   *
   * Set by the host. While it returns true, **nothing** in the queue resolves:
   * every gift is credited on screen by name and carried into the next match.
   * No spawn, no buff, no strike and no coin lands on a map that is being
   * annihilated — partly because it would be absurd, and mostly because a viewer
   * who spent money during the most-watched thirty seconds of the show must see
   * their name and get what they paid for, in that order.
   */
  locked: (() => boolean) | null = null;

  /** Gifts credited during the lock and owed to the next world. */
  private carried: { team: TeamId; gift: GiftDef; sender: string }[] = [];

  /**
   * Take the carried entitlements and clear them.
   *
   * Called by the host as the next match starts. Whatever it hands back is
   * owed: these were paid for, acknowledged on screen, and deliberately not
   * resolved.
   */
  takeCarried(): { team: TeamId; gift: GiftDef; sender: string }[] {
    const owed = this.carried;
    this.carried = [];
    return owed;
  }

  /** How many gifts are waiting for the next world, for the readout. */
  get carriedCount(): number { return this.carried.length; }

  /** Open the feed. Safe to call when no middleware is running. */
  connect(url = '/live/events'): void {
    if (this.source) return;
    const source = new EventSource(url);
    this.source = source;

    source.onopen = () => { this.connected = true; };
    source.onerror = () => {
      // EventSource retries on its own; the flag only drives the overlay badge.
      this.connected = false;
    };
    source.onmessage = (message: MessageEvent<string>) => {
      try {
        this.accept(JSON.parse(message.data) as LiveEvent);
      } catch {
        // A malformed frame is the middleware's problem, not the broadcast's.
      }
    };
  }

  disconnect(): void {
    this.source?.close();
    this.source = null;
    this.connected = false;
  }

  /**
   * Take one event off the wire.
   *
   * Public so the simulator can drive the same path the network does — a test
   * source that bypassed the queue would be testing something else.
   */
  accept(event: LiveEvent): void {
    if (event.kind !== 'gift') return;
    if (event.simulated) this.simulated = true;
    const gift = giftFor(event.giftName, event.coins);
    const count = Math.max(1, Math.min(200, Math.round(event.count)));
    const team = this.sideFor(gift, event);
    const hero = this.heroFor(gift, event.sender);

    this.totalGifts += count;
    this.contributed[team] += gift.coins * count;
    this.note(hero
      ? `${heroInboundNotice(hero)}${count > 1 ? ` x${count}` : ''}`
      : `${event.sender} sent ${gift.label}${count > 1 ? ` x${count}` : ''}`,
    team, gift.coins * count);

    // A treasury gift is one payment however big the combo; everything else
    // scales with the streak.
    const units = gift.effect.kind === 'units' ? gift.effect.count * count : count;
    this.queue.push({
      team, gift, sender: event.sender, hero, remaining: units,
    });

    // Trim from the front: the newest support is the support the audience is
    // currently watching for.
    let pending = this.pendingUnits();
    while (pending > MAX_BACKLOG && this.queue.length > 1) {
      const dropped = this.queue.shift();
      pending -= dropped?.remaining ?? 0;
    }
  }

  /**
   * Whose side this gift fights for.
   *
   * The gift decides, because that is the whole point: a viewer picks a team by
   * choosing which button to press, and the table pairs every tier so neither
   * side is cheaper to support.
   *
   * TikTok has hundreds of gifts and adds more constantly, so an unrecognised
   * one has no side of its own. Rather than drop it — a viewer who spent coins
   * and saw nothing is the worst thing this system can do — it goes to whichever
   * side that person last backed, and for a newcomer to whichever army is
   * currently smaller. That keeps a regular loyal to their team and quietly
   * balances the newcomers.
   */
  private sideFor(gift: GiftDef, event: LiveEvent): TeamId {
    if (gift.team !== null) {
      this.allegiance.set(event.sender, gift.team);
      return gift.team;
    }
    const known = this.allegiance.get(event.sender);
    if (known !== undefined) return known;
    return this.smallerSide?.() ?? event.team;
  }

  /** Commander gifts become named heroes; ordinary reinforcement gifts do not. */
  private heroFor(gift: GiftDef, sender: string): HeroDeployContext | null {
    /*
     * A lance is the one `units` gift whose bodies are named.
     *
     * TITAN delivers two machines and each needs its own name, serial, record
     * and fallen card — so it stays a counted `units` effect and picks up a
     * hero context here instead. The serial counter is already keyed on
     * `team:kind:donor`, so the first gift's pair is `-01`/`-02` and the same
     * donor's next one is `-03`/`-04` without anything extra.
     */
    if (gift.effect.kind === 'units') {
      if (gift.effect.lance !== true) return null;
      return { kind: HeroKind.Colossus, donor: sanitizeHeroDonor(sender) };
    }
    // Nothing else is a named machine — least of all the world-destruction
    // event, whose donor gets the alert card and the result card instead.
    if (gift.effect.kind !== 'commander') return null;
    const goldenTank = gift.effect.unitId === 'heavyTank' && gift.label === 'GOLDEN TANK';
    const titan = gift.effect.unitId === 'roadTitan' && gift.label === 'ROAD TITAN';
    return {
      kind: goldenTank ? HeroKind.GoldenTank : titan ? HeroKind.Titan : HeroKind.Generic,
      donor: sanitizeHeroDonor(sender),
    };
  }

  /** Remembered sides, so an unrecognised gift still lands where it should. */
  private readonly allegiance = new Map<string, TeamId>();

  /** Set by the host so an unaligned gift can reinforce whoever needs it. */
  smallerSide: (() => TeamId) | null = null;

  private note(text: string, team: TeamId, coins: number): void {
    this.notices.push({ text, team, coins, at: Date.now() });
    if (this.notices.length > 40) this.notices.shift();
  }

  pendingUnits(): number {
    let total = 0;
    for (const order of this.queue) total += order.remaining;
    return total;
  }

  /** Release units at the fixed per-second rate. Called once per simulation tick. */
  update(dt: number): void {
    this.strikeCooldown = Math.max(0, this.strikeCooldown - dt);

    // Carry the fraction across ticks, so the rate is exact rather than rounded
    // up to one per tick — which would be thirty a second however small the rate.
    this.spawnCredit = Math.min(
      SPAWNS_PER_SECOND, this.spawnCredit + SPAWNS_PER_SECOND * dt,
    );
    let budget = Math.floor(this.spawnCredit);
    if (budget <= 0) return;
    this.spawnCredit -= budget;
    /*
     * Nothing resolves onto a map that is being annihilated.
     *
     * Drained rather than merely paused: holding the queue would mean twenty
     * riflemen walking out of a headquarters that no longer exists the moment
     * the next world loaded, attributed to a donor who sent them half a minute
     * and one apocalypse ago. They are credited by name on screen — the notice
     * is already written by `accept` — and carried forward as entitlements
     * instead. See {@link takeCarried}.
     */
    if (this.locked?.() === true) {
      while (this.queue.length > 0) {
        const order = this.queue.shift();
        if (!order) break;
        this.carried.push({ team: order.team, gift: order.gift, sender: order.sender });
        this.note(`${order.sender} — ${order.gift.label} · CARRIED TO NEXT WORLD`,
          order.team, order.gift.coins);
      }
      return;
    }

    while (budget > 0 && this.queue.length > 0) {
      const order = this.queue[0];
      const effect = order.gift.effect;

      if (effect.kind === 'skybridge') {
        /*
         * One purchase is one operation. Its own controller paces all three
         * waves and queues repeats; draining it through the six-body spawn
         * budget would turn one paid operation into an unrelated trickle.
         */
        this.onSkybridge(order.team, order.sender);
        order.remaining = 0;
        budget--;
      } else if (effect.kind === 'capital') {
        /*
         * Handed over whole, and never stacked.
         *
         * One ship a side. A second purchase is credited by name and carried
         * forward exactly like a second apocalypse — the gift is not swallowed,
         * it simply belongs to the next world.
         */
        if (!this.onCapital(order.team, order.sender)) {
          this.carried.push({ team: order.team, gift: order.gift, sender: order.sender });
          this.note(`${order.sender} — INVASION · CARRIED TO NEXT WORLD`,
            order.team, order.gift.coins);
        }
        order.remaining = 0;
        budget--;
      } else if (effect.kind === 'saucer') {
        /*
         * Handed over whole, and stackable up to the per-side cap.
         *
         * Unlike the capital ship, a second purchase is a second saucer rather
         * than a carry-forward: each one is a separate bet with its own hold,
         * and merging them would make the second gift shorten the first instead
         * of adding to it. Past the cap it carries, exactly as INVASION does.
         */
        if (!this.onSaucer(order.team, order.sender)) {
          this.carried.push({ team: order.team, gift: order.gift, sender: order.sender });
          this.note(`${order.sender} — UFO · CARRIED TO NEXT WORLD`,
            order.team, order.gift.coins);
        }
        order.remaining = 0;
        budget--;
      } else if (effect.kind === 'worldEnd') {
        /*
         * Handed over whole and never repeated.
         *
         * A combo of three NUKEs is one apocalypse and two entitlements, not
         * three sequences: `remaining` is zeroed here rather than decremented,
         * and the director's own answer decides what the other two become.
         */
        const taken = this.onWorldEnd(order.team, order.sender);
        if (taken === 'held') {
          this.note(`${order.sender} — NUKE · ARMED, THE WORLD IS TOO YOUNG`,
            order.team, order.gift.coins);
        } else if (taken === 'carried') {
          this.carried.push({ team: order.team, gift: order.gift, sender: order.sender });
          this.note(`${order.sender} — NUKE · CARRIED TO NEXT WORLD`,
            order.team, order.gift.coins);
        }
        order.remaining = 0;
        budget--;
      } else if (effect.kind === 'blackout') {
        /*
         * Handed over whole, and never drained.
         *
         * A combo of three is one barrage, not three: the sequence takes the
         * broadcast for ten seconds and the aiming deliberately refuses ground
         * it has already taken, so the second and third would be four pulses
         * each into progressively emptier map. They carry instead.
         */
        if (!this.onBlackout(order.team, order.sender)) {
          this.carried.push({ team: order.team, gift: order.gift, sender: order.sender });
          this.note(`${order.sender} — BLACKOUT · CARRIED TO NEXT WORLD`,
            order.team, order.gift.coins);
        }
        order.remaining = 0;
        budget--;
      } else if (effect.kind === 'strike') {
        if (this.strikeCooldown > 0) return; // wait, do not skip
        if (this.onStrike(order.team, effect.unitId, order.sender)) {
          this.strikeCooldown = STRIKE_COOLDOWN;
        }
        order.remaining--;
        budget--;
      } else if (effect.kind === 'buff') {
        /*
         * Applied atomically, not drained one gift at a time. A combo of three is
         * one contribution event that adds three base durations (still capped),
         * so the donor gets one legible callout without losing paid time.
         */
        this.onBuff(order.team, effect.buff, order.sender, order.remaining);
        order.remaining = 0;
        budget--;
      } else if (effect.kind === 'units' && effect.mothership === true) {
        /*
         * Handed over whole. The crossing is on a fixed path and opens its own
         * bays on its own schedule, so draining craft through this queue would
         * put them on the ground while the ship that supposedly carried them
         * was still two seconds from the map edge.
         */
        this.onMothership(order.team, order.sender);
        order.remaining = 0;
        budget--;
      } else if (effect.kind === 'units' && effect.muster === true) {
        /*
         * Handed over whole, exactly like a march, and for the same reason: the
         * ceremony has its own cadence and draining it through this queue's
         * six-a-second would give it a different one. The rate limit that
         * protects against a gift storm still decides *when* the order is
         * picked up.
         *
         * `remaining` is already the body count — `accept` multiplied the
         * gift's own count by the combo streak when the order was queued.
         */
        this.onMuster(order.team, order.remaining, order.sender);
        order.remaining = 0;
        budget--;
      } else if (effect.kind === 'units' && effect.cohort === true) {
        /*
         * Handed over whole, like a buff, and for the same reason.
         *
         * A march is one event with one cadence, and draining it through this
         * queue's six-a-second would give it a different rhythm than the one it
         * is scheduled on. The queue still decides *when* the order is picked
         * up — the rate limit that protects a gift storm is untouched — and the
         * cohort decides how the bodies land after that. One spawn path, one
         * queue, one pacer downstream of it.
         */
        // `remaining` is already the body count: `accept` multiplied the gift's
        // own count by the combo streak when the order was queued. Multiplying
        // again here asked for four hundred bodies from a twenty-body gift.
        this.onCohort(order.team, order.remaining, order.sender);
        order.remaining = 0;
        budget--;
      } else if (effect.kind === 'treasury') {
        // Coins rather than bodies: the side's own commander decides what to buy,
        // which is the right shape for a gift that is explicitly money.
        this.onTreasury(order.team, effect.coins, order.sender);
        order.remaining = 0;
        budget--;
      } else {
        // A refused spawn — no legal ground, roster locked — still consumes the
        // order, or a single impossible gift stalls the whole queue behind it.
        this.onUnits(order.team, effect.unitId, order.sender, order.hero);
        order.remaining--;
        budget--;
      }

      if (order.remaining <= 0) this.queue.shift();
    }
  }
}
