/**
 * The one gift that is allowed to be true.
 *
 * ## What changed, and why the argument reversed
 *
 * NUKE cost 25,999 coins, said "it ends the map", and could not. `strikeFloor`
 * existed for the express purpose of stopping it — see `SimEntity.strikeFloor`
 * and `Clamps` — and the reasoning was sound: a purchasable match-ender turns
 * the broadcast into a credit-card contest, because whoever pays decides who
 * *wins*.
 *
 * That whole argument rested on one assumption, and this event removes it.
 * Nobody wins here. Both armies are annihilated, both headquarters go, no
 * victory and no defeat is recorded, and the match terminates with the
 * `no-result` outcome. Money cannot buy a win because there is no win on offer —
 * it buys the apocalypse, which is a different product and an honest one.
 *
 * So this event, and only this event, takes an exemption from the floor. The
 * guard itself is untouched and still protects every other munition in the
 * game: annihilation does not go through `takeDamage` at all, so there is no
 * clamp to bypass and no code path by which a cruise missile could reach this.
 * See `SimEntity.annihilate`.
 *
 * ## Why the timeline is the whole module
 *
 * Everything below is derived from one number — seconds since the launch was
 * detected — and nothing else. No RNG, no accumulated state, no "what happened
 * last frame". That is not tidiness: `/live`, `/admin`, `/view` and the clean
 * feed have to be on the same frame of the apocalypse, and the cheapest way to
 * guarantee that is for the server to send one float and every page to compute
 * the same picture from it. A sequence that stepped itself on each client would
 * drift, and a thirty-second set piece drifting is four different apocalypses.
 *
 * The clock is **real seconds, not simulation seconds**, for the same reason:
 * the operator's speed switch multiplies the war, not the cinematic. At 8x a
 * sim-timed sequence would be over in four seconds, and the one second of
 * silence before impact — the best second in the game — would be an eighth of
 * one.
 *
 * ## What this module is not allowed to do
 *
 * Decide anything about the war. It reports a phase and a radius; the world
 * applies them. Nothing here reads a unit, a team's strength or a score, so
 * there is no path by which the apocalypse can favour a side. The epicentre is
 * the exact centre of the map — not the front, not a base — because symmetry is
 * the point.
 */
import type { TeamId } from '../core/Config';
import { WAVEFRONT_BAND } from './Wasteland';

// --- The timeline ------------------------------------------------------------
//
// Exported rather than inlined so the views, the audio and the probe all read
// the same numbers. A set piece whose renderer and whose director disagree
// about when the flash happens is a set piece with two timelines.

/** Detection to impact. The countdown the alert card reads down. */
export const DESCENT_SECONDS = 8;

/** T+0: the HUD corrupts and the emergency card lands. */
export const ALERT_AT = 0;
/** The camera cancels whatever it was doing and pulls out to frame the map. */
export const PULLOUT_AT = 0.8;
/** The warhead appears at the top of the frame and starts falling. */
export const DESCENT_AT = 2.5;
/** Contact. One frame. */
export const IMPACT_AT = DESCENT_AT + DESCENT_SECONDS;
/** The white-out. The highest-risk half second in the product. */
export const FLASH_AT = IMPACT_AT;
/** Seconds the flash ramps in over. Never shorten this — see the accessibility note. */
export const FLASH_IN = 0.12;
/** Seconds it ramps back out over, into a dithered falloff. */
export const FLASH_OUT = 0.38;
/** The shockwave leaves the epicentre. */
export const WAVE_AT = FLASH_AT + FLASH_IN + FLASH_OUT;
/** Seconds the ring takes to reach the near map edge. Sets the wave's speed. */
export const WAVE_SECONDS = 4;
/** The stem starts to climb, half a second behind the ring. */
export const MUSHROOM_AT = WAVE_AT + 0.5;
/** Shadows, fires, cook-offs and the first fallout. */
export const AFTERMATH_AT = WAVE_AT + 4;
/** Things start growing out of the dead ground. */
export const ANOMALIES_AT = WAVE_AT + 7;
/**
 * The camera comes down and drifts across what was just done.
 *
 * The survey used to be five seconds, and five seconds is not a showcase — the
 * whole reason for burning silhouettes into the ground, growing spires out of
 * the glass and converting nine thousand tiles is that somebody looks at it
 * afterwards. Thirteen seconds here, then a three-second card, then ten more
 * seconds of countdown played over the same wasteland: about twenty-six seconds
 * of dead world, against six seconds of destroying it.
 */
export const SURVEY_AT = WAVE_AT + 11;
/** The NO RESULT card. */
export const RESULT_AT = WAVE_AT + 24;
/**
 * The card dissolves and the between-matches countdown takes over.
 *
 * Ten seconds of NO RESULT, not three. It is the only moment in the whole event
 * that states plainly what happened and who did it, and three seconds is long
 * enough to read it once — not long enough to take it in, screenshot it, or
 * type anything about it. The wasteland is still being flown over underneath,
 * and the donor's name stays on screen through the countdown after this, so
 * nothing is lost by holding it.
 */
export const SEQUENCE_SECONDS = RESULT_AT + 10;

/**
 * How far behind the ring the ground changes.
 *
 * Small and deliberate: the terrain must visibly be converted *by* the
 * shockwave rather than merely at the same time as it, and a quarter second is
 * the largest lag that still reads as cause and effect.
 */
export const CONVERSION_LAG = 0.25;

/**
 * Seconds of near-silence before contact.
 *
 * The siren stops, everything else has already dropped out, and the warhead is
 * still falling. Protect this.
 */
export const SILENCE_AT = IMPACT_AT - 1;

/**
 * Youngest a match may be and still be ended.
 *
 * A world that had no time to exist is a weaker spectacle than one with an hour
 * of history in it, and the gift is worth more to the donor when there is
 * something on the map to lose. The gift is never refused for this — it is
 * *held*, and fires the instant the match is old enough. Refusing a 25,999-coin
 * purchase and doing nothing with it is the one outcome this system may never
 * produce.
 */
export const MINIMUM_MATCH_AGE = 60;

/** Where the sequence is. Derived from the clock; never stored. */
export type WorldEndPhase =
  /** The alert card, the trefoil, the siren. */
  | 'alert'
  /** The camera pulling out to frame the whole map. */
  | 'pullout'
  /** Eight seconds of a warhead falling and everyone reading a number. */
  | 'descent'
  /** The white-out. */
  | 'flash'
  /** The ring crossing the map, destroying in the order it reaches things. */
  | 'wave'
  /** Shadows, fires, cook-offs, fallout. */
  | 'aftermath'
  /** Things growing out of the dead ground. */
  | 'anomalies'
  /** The slow drift across the wasteland. */
  | 'survey'
  /** NO RESULT. */
  | 'result'
  /** Finished. The between-matches countdown owns the screen from here. */
  | 'done';

/**
 * One apocalypse, as every page reads it.
 *
 * Everything except `id`, `donor`, `team`, `gx`, `gy` and `carried` is a pure
 * function of `elapsed`, and is computed rather than streamed — but it is
 * computed *here*, once, so a view cannot invent its own curve.
 */
export interface WorldEndRun {
  readonly id: number;
  /** Whose name is on it, for the whole descent and for the result card. */
  readonly donor: string;
  /**
   * Which side's gift it was.
   *
   * Recorded for the credit line and for nothing else. It buys no advantage:
   * the epicentre is the map's centre whoever sent it, and both armies die.
   */
  readonly team: TeamId;
  /** Seconds since the launch was detected. The single source of truth. */
  readonly elapsed: number;
  readonly phase: WorldEndPhase;
  /** Epicentre, in grid coordinates. The exact centre of the map. */
  readonly gx: number;
  readonly gy: number;
  /** Whole seconds to impact, 8 down to 0. Only meaningful during the descent. */
  readonly countdown: number;
  /** 0 at the top of the frame, 1 at the ground. */
  readonly fall: number;
  /** White-out level, 0 to 1. Peaks below full white on purpose. */
  readonly flash: number;
  /** The shockwave's radius in tiles. 0 until the wave starts. */
  readonly waveRadius: number;
  /** How far the wasteland has spread, in tiles. Trails the ring. */
  readonly conversionRadius: number;
  /** Radius at which nothing is left standing anywhere on the map. */
  readonly fullRadius: number;
  /**
   * Tiles per second the ring travels. Fixed at lock, from the map size.
   *
   * On the report rather than only inside the director because it has to cross
   * the wire — see {@link runFromWire}.
   */
  readonly speed: number;
  /** 0 to 1 across the mushroom's rise, for the stem, cap and Wilson ring. */
  readonly bloom: number;
  /** Gifts credited during the lock and carried to the next world. */
  readonly carried: number;
}

/**
 * Ramp helper: 0 before `from`, 1 after `from + span`, linear between.
 *
 * Every curve in the sequence is one of these, which is what keeps the whole
 * thing a pure function of the clock.
 */
function ramp(t: number, from: number, span: number): number {
  if (span <= 0) return t >= from ? 1 : 0;
  return Math.max(0, Math.min(1, (t - from) / span));
}

interface Apocalypse {
  id: number;
  donor: string;
  team: TeamId;
  elapsed: number;
  gx: number;
  gy: number;
  /** How far the ring travels per second. Fixed at lock, from the map size. */
  speed: number;
  fullRadius: number;
  carried: number;
  /** Beats already fired, so each fires exactly once. */
  firedFlash: boolean;
  firedComplete: boolean;
  firedResult: boolean;
}

export class WorldEndDirector {
  /** Non-null once the lock is taken. Only ever taken once per match. */
  private run: Apocalypse | null = null;

  /**
   * A request that arrived before the match was old enough.
   *
   * Held rather than refused, and fired the moment the match crosses
   * {@link MINIMUM_MATCH_AGE}. See that constant for why.
   */
  private held: { donor: string; team: TeamId } | null = null;

  private nextId = 1;

  /**
   * @param epicentre the exact centre of the map, and the map's tile size.
   * @param onLock the sequence has begun: take the global cinematic lock, cancel
   *   replays, cut the camera loose from whatever it was doing.
   * @param onFlash contact. Burn the shadows in — this is the only moment the
   *   silhouettes exist to be captured.
   * @param onWave the ring is at this radius, in tiles. Called every tick during
   *   the wave with a monotonically growing number; the world destroys whatever
   *   the ring has now reached and converts the ground behind it.
   * @param onComplete the ring has passed the furthest corner. Called once, and
   *   this is the moment the acceptance assertions have to hold: everything is
   *   destroyed, every tile is converted, and the result card has not been shown
   *   yet. Anything the wave's geometry cannot reach is cleaned up here.
   * @param onResult the match is over with no winner. Called once.
   */
  constructor(
    private readonly epicentre: () => { gx: number; gy: number; size: number },
    private readonly onLock: (run: WorldEndRun) => void = () => {},
    private readonly onFlash: (run: WorldEndRun) => void = () => {},
    private readonly onWave: (radius: number, conversion: number) => void = () => {},
    private readonly onComplete: (run: WorldEndRun) => void = () => {},
    private readonly onResult: (run: WorldEndRun) => void = () => {},
  ) {}

  /**
   * Ask to end the world.
   *
   * @param matchAge simulation seconds this match has been running.
   * @returns `started` if the sequence began now, `held` if the match is too
   *   young and it will fire when it is old enough, `carried` if an apocalypse
   *   is already running and this purchase belongs to the next world.
   *
   * A carried result is the caller's cue to put the donor's name on screen
   * immediately. Never silently swallow this gift and never fire two.
   */
  request(donor: string, team: TeamId, matchAge: number): 'started' | 'held' | 'carried' {
    // One apocalypse per match, and once the lock is taken it is taken. A second
    // one is not a second sequence — it is an entitlement in the next world.
    //
    // The counter is deliberately *not* touched here. `LiveFeed` keeps the
    // ledger of what is owed, this only reflects it — see {@link setCarried}.
    // Incrementing in both places double-counted the one gift that goes through
    // both, which is the second NUKE.
    if (this.run || this.held) return 'carried';
    if (matchAge < MINIMUM_MATCH_AGE) {
      this.held = { donor, team };
      return 'held';
    }
    this.begin(donor, team);
    return 'started';
  }

  /**
   * How many gifts are owed to the next world.
   *
   * Any gift, not only a second NUKE: nothing resolves onto a map that is being
   * annihilated, so everything arriving in the most-watched thirty seconds of
   * the show is credited on screen and carried forward. The number the result
   * card quotes is this one.
   *
   * Mirrored from `LiveFeed`, which holds the actual entitlements, rather than
   * counted here. One ledger, one number: a director keeping its own tally would
   * eventually disagree with the list of people who are actually owed something,
   * and the card would then be quoting the wrong figure to the wrong audience.
   */
  setCarried(count: number): void {
    if (this.run) this.run.carried = count;
  }

  private begin(donor: string, team: TeamId): void {
    const at = this.epicentre();
    /*
     * The ring's speed, fixed once.
     *
     * Set so it reaches the *near edge* — half the map — in `WAVE_SECONDS`,
     * which means it needs another 41% of that time to reach the corners. That
     * is not a fudge: it is why the ring finishes in four seconds and the
     * ground finishes in six, and both numbers fall out of one speed rather
     * than being two independent durations that drift apart.
     */
    const speed = (at.size * 0.5) / WAVE_SECONDS;
    this.run = {
      id: this.nextId++,
      donor,
      team,
      elapsed: 0,
      gx: at.gx,
      gy: at.gy,
      speed,
      // The corner distance, so no tile anywhere is left untouched.
      fullRadius: at.size * Math.SQRT1_2 + 2,
      carried: 0,
      firedFlash: false,
      firedComplete: false,
      firedResult: false,
    };
    this.onLock(this.reportFrom(this.run));
  }

  /**
   * Advance the sequence.
   *
   * @param realDt wall-clock seconds. Not simulation seconds — see the header.
   * @param matchAge simulation seconds this match has been running, for the
   *   held request.
   */
  update(realDt: number, matchAge: number): void {
    if (!this.run) {
      const waiting = this.held;
      if (waiting && matchAge >= MINIMUM_MATCH_AGE) {
        this.held = null;
        this.begin(waiting.donor, waiting.team);
      }
      return;
    }

    const run = this.run;
    run.elapsed += realDt;
    const t = run.elapsed;
    const report = this.reportFrom(run);

    if (!run.firedFlash && run.elapsed >= FLASH_AT) {
      run.firedFlash = true;
      /*
       * Shadows are captured here and nowhere else.
       *
       * A silhouette is what was standing at the instant of the flash. One tick
       * later the wave has started taking things off the map, and every frame
       * after that the answer is a different, smaller set. There is exactly one
       * correct moment and this is it.
       */
      this.onFlash(report);
    }

    if (run.elapsed >= WAVE_AT) {
      this.onWave(report.waveRadius, report.conversionRadius);
      /*
       * The whole pass is finished — the ring *and* the ground behind it.
       *
       * Keyed on the conversion rather than on the shockwave, and that
       * distinction is not pedantic: the ground trails the ring by
       * `CONVERSION_LAG` and then each tile waits out its own share of the
       * dither band before it settles. Firing on the ring reaching the corner
       * ran the acceptance audit while twenty-eight corner tiles were still
       * mid-transition, and it reported four untouched corners on a map that
       * finished completely converted a third of a second later.
       *
       * So the condition is: the conversion front has travelled far enough that
       * even the last tile of the dither band, at the furthest corner, has been
       * released. Computed from the clock rather than asked of the terrain, so a
       * replicating page reaches the same conclusion at the same instant.
       */
      const groundFront = (t - WAVE_AT - CONVERSION_LAG) * run.speed;
      if (!run.firedComplete && groundFront >= run.fullRadius + WAVEFRONT_BAND) {
        run.firedComplete = true;
        this.onComplete(report);
      }
    }

    if (!run.firedResult && run.elapsed >= RESULT_AT) {
      run.firedResult = true;
      this.onResult(report);
    }
  }

  private reportFrom(run: Apocalypse): WorldEndRun {
    const t = run.elapsed;
    return {
      id: run.id,
      donor: run.donor,
      team: run.team,
      elapsed: t,
      phase: phaseAt(t),
      gx: run.gx,
      gy: run.gy,
      /*
       * Nudged off the integer boundary before rounding up.
       *
       * The same fix the orbital countdown carries, for the same reason: thirty
       * steps of a thirtieth of a second is not exactly one second in floating
       * point, and a countdown that reads 8 7 6 6 5 on the one number the whole
       * broadcast is staring at looks broken.
       */
      countdown: Math.max(0, Math.min(DESCENT_SECONDS,
        Math.ceil(IMPACT_AT - t - 1e-6))),
      fall: ramp(t, DESCENT_AT, DESCENT_SECONDS),
      flash: flashAt(t),
      waveRadius: t < WAVE_AT ? 0
        : Math.min(run.fullRadius, (t - WAVE_AT) * run.speed),
      conversionRadius: t < WAVE_AT + CONVERSION_LAG ? 0
        : Math.min(run.fullRadius, (t - WAVE_AT - CONVERSION_LAG) * run.speed),
      fullRadius: run.fullRadius,
      speed: run.speed,
      bloom: ramp(t, MUSHROOM_AT, SURVEY_AT - MUSHROOM_AT),
      carried: run.carried,
    };
  }

  /** What every view reads, or null when the world is not ending. */
  get report(): WorldEndRun | null {
    return this.run ? this.reportFrom(this.run) : null;
  }

  /**
   * True from the first frame of the alert until the next match loads.
   *
   * The global cinematic lock. While this is up nothing else may draw, move the
   * camera, or resolve onto the map.
   */
  get active(): boolean { return this.run !== null; }

  /** True once the world is dead, whatever is still playing over it. */
  get terminated(): boolean {
    return this.run !== null && this.run.elapsed >= WAVE_AT;
  }

  /** A held request that has not fired yet, for the readout. */
  get pending(): boolean { return this.held !== null; }

  clear(): void {
    this.run = null;
    this.held = null;
  }
}

/**
 * Rebuild a run from the six numbers that cross the wire.
 *
 * The other half of the replication contract, and the reason the snapshot
 * carries a float rather than a rendered state. `WorldEndDirector.reportFrom`
 * and this function must produce identical output for identical input — every
 * derived value in a `WorldEndRun` is computed here the same way it is computed
 * there, from the same clock, so an authoritative page and a replicating one
 * are on the same frame of the same apocalypse by construction rather than by
 * agreement.
 *
 * @param speed tiles per second the ring travels. Fixed at lock from the map
 *   size, and sent rather than recomputed: a client that derived it from *its*
 *   idea of the map size would diverge the instant the operator loaded a
 *   different one.
 */
export function runFromWire(wire: {
  id: number; team: TeamId; donor: string; at: number;
  gx: number; gy: number; full: number; speed: number; carried: number;
}): WorldEndRun {
  const t = wire.at;
  return {
    id: wire.id,
    donor: wire.donor,
    team: wire.team,
    elapsed: t,
    phase: phaseAt(t),
    gx: wire.gx,
    gy: wire.gy,
    countdown: Math.max(0, Math.min(DESCENT_SECONDS, Math.ceil(IMPACT_AT - t - 1e-6))),
    fall: ramp(t, DESCENT_AT, DESCENT_SECONDS),
    flash: flashAt(t),
    waveRadius: t < WAVE_AT ? 0 : Math.min(wire.full, (t - WAVE_AT) * wire.speed),
    conversionRadius: t < WAVE_AT + CONVERSION_LAG ? 0
      : Math.min(wire.full, (t - WAVE_AT - CONVERSION_LAG) * wire.speed),
    fullRadius: wire.full,
    speed: wire.speed,
    bloom: ramp(t, MUSHROOM_AT, SURVEY_AT - MUSHROOM_AT),
    carried: wire.carried,
  };
}

/** Which phase a clock reading falls in. Pure; shared by every view. */
export function phaseAt(t: number): WorldEndPhase {
  if (t >= SEQUENCE_SECONDS) return 'done';
  if (t >= RESULT_AT) return 'result';
  if (t >= SURVEY_AT) return 'survey';
  if (t >= ANOMALIES_AT) return 'anomalies';
  if (t >= AFTERMATH_AT) return 'aftermath';
  if (t >= WAVE_AT) return 'wave';
  if (t >= FLASH_AT) return 'flash';
  if (t >= DESCENT_AT) return 'descent';
  if (t >= PULLOUT_AT) return 'pullout';
  return 'alert';
}

/**
 * The white-out, 0 to 1.
 *
 * Ramped in over 120ms and out over 380ms, and it happens exactly once in the
 * sequence. The renderer caps the peak below full white; this is the shape, not
 * the luminance. Nothing else in the project is permitted to drive a full-screen
 * level this fast, and under reduced motion the view substitutes a
 * desaturation — see `WorldEndView`.
 */
export function flashAt(t: number): number {
  if (t < FLASH_AT) return 0;
  const into = t - FLASH_AT;
  if (into < FLASH_IN) return into / FLASH_IN;
  const out = (into - FLASH_IN) / FLASH_OUT;
  return out >= 1 ? 0 : 1 - out;
}
