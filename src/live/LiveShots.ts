/**
 * What each half of the broadcast is looking at.
 *
 * The split used to point each half at its team's centre of mass, which for the
 * first several minutes is that team's base — so the stream was two headquarters,
 * and a replay would fire announcing a wipe that neither half was showing.
 *
 * The rule now is that fighting outranks everything:
 *
 *  · **Top half — the battle.** The hottest contested engagement on the board, the
 *    same ranking the replay system uses, so a replay and the live picture can
 *    never disagree about where the war is.
 *  · **Bottom half — somebody in particular.** Ten seconds at a time. Most of
 *    those turns are spent on **something a viewer paid for** — a capital ship, a
 *    named machine, a squad that arrived in a drop pod — because that is the half
 *    of the screen the gift economy lives on and a donor who spent ten thousand
 *    coins should be able to find their ship. The rest of the time it picks a
 *    unit at *random* and follows it, which is more interesting than any ranking
 *    because a ranking always finds the same answer.
 *  · **Two capital ships fighting each other outrank all of it.** When two of
 *    them close, the lower half pulls back far enough to hold both hulls in one
 *    picture. It is the biggest thing that can happen on this map and framing one
 *    of the two would be the wrong shot.
 *  · **Bases are the fallback, not the rotation.** They used to be half of every
 *    turn. A headquarters is a static shot: nothing in it moves, and the only
 *    movement it can offer is the edit. It now appears when there is genuinely
 *    nothing better, which early in a match is often and later almost never.
 *  · **When nothing is fighting** — between waves, and for the first minutes of
 *    every match — the halves swap jobs rather than both falling back to a base.
 *    The lower one shows one headquarters, then the other, five seconds each; the
 *    upper one goes and finds troops and follows them, rotating through aircraft,
 *    armour and infantry so a quiet stretch is not the same shot twice. Two
 *    static bases side by side was the old behaviour and it was dead air: nothing
 *    in either frame moves, and a viewer arriving during it has no reason to
 *    believe there is a war on at all.
 */
import type { TeamId } from '../core/Config';
import { RNG } from '../core/RNG';
import { isAircraft, isInfantry, isVehicle, type EntityDef } from '../data/types';
import { BuffKind } from '../systems/Buffs';
import type { World } from '../systems/World';
import type { Unit } from '../entities/Unit';
import { Mothership } from '../entities/Mothership';
import { Saucer, SAUCER_CAPACITY } from '../entities/Saucer';

/** Seconds the lower half stays with one subject before handing over. */
const TURN_SECONDS = 10;

/**
 * Share of the lower half's turns spent on something somebody paid for.
 *
 * Turns are all the same length, so a share of the turns is a share of the
 * screen time. Four in five, and the fifth exists on purpose: a lower half that
 * *only* ever showed gifts would stop being a window on the war and become an
 * advertising slot, and the contrast is most of what makes the gift shots land.
 *
 * It only applies when there is something to show. With nothing gifted alive on
 * the board this never fires and the camera goes back to the war.
 */
const GIFTED_SHARE = 0.8;
/**
 * And the share of turns that settle for a headquarters.
 *
 * Low, deliberately. A base is the one shot on this broadcast where nothing
 * moves — it was half of every turn and it was the most boring thing on the
 * stream. It is a fallback now: this is the chance of choosing one when there is
 * something better available, and the camera still lands on a base whenever a
 * better shot cannot be found at all.
 */
const BASE_SHARE = 0.1;
/** Tiles between two enemy capital ships before the camera calls it a duel. */
const DUEL_RANGE = 38;
/**
 * Tiles of margin around a duel, so neither hull sits on the frame edge.
 *
 * A capital ship is around thirteen tiles of hull at broadcast scale, so a shot
 * fitted exactly to the gap between two of them cuts both in half. This is added
 * to the separation before the zoom is worked out.
 */
const DUEL_MARGIN = 22;
/** And the tightest a duel shot will ever go, when the two are almost touching. */
const DUEL_MIN_SPAN = 30;
/**
 * Seconds the lower half stays with one followed unit before re-picking.
 *
 * The same length as a turn, deliberately. It was shorter — seven against a
 * ten-second turn — on the theory that re-picking often is the point of a random
 * camera. It is not: that put a second hard cut in the middle of most turns, so
 * the lower half changed subject roughly every four seconds all match. The
 * variety comes from *which* unit each turn picks, not from picking twice.
 */
const FOLLOW_SECONDS = TURN_SECONDS;
/**
 * Seconds after a gift arrives during which the lower half will interrupt itself.
 *
 * Short. This is a cut *to* an arrival, not a second route onto a gift that has
 * been up for a while — the rotation already handles those.
 */
const ARRIVAL_BEAT = 3;

/**
 * The shortest a lower-half shot may last, in seconds.
 *
 * A rate limit rather than a rule about any one code path, and it exists because
 * the alternative has now failed twice. Every chooser in this file is individually
 * reasonable and any two of them disagreeing produces a camera that changes
 * subject on consecutive frames — which is what happened when a squad of four
 * arrived together and the arrival cut flipped between them sixty times a second.
 *
 * Fixing that one interaction would have left the next one to find. So nothing
 * here gets to change subject faster than this, whatever it thinks: a shot that
 * has been up for less than four seconds cannot be replaced, and the only thing
 * that overrides it is the current subject ceasing to exist.
 */
const MIN_SHOT_SECONDS = 4;
/** Seconds the camera stays on the ground a followed unit died on. */
const DEATH_BEAT = 1.6;

/**
 * How far two capital ships must drift apart before the duel shot lets go.
 *
 * Wider than the range that starts it. Two ships circling each other at exactly
 * the trigger distance would otherwise flip the lower half between a wide duel
 * shot and the ordinary rotation every few frames, which is the same disease the
 * rate limit above treats — and a zoom flicker is worse than a position one,
 * because the whole picture changes scale.
 */
const DUEL_RELEASE = 1.4;
/** A column shot is half a turn, so each side gets two of them. */
const COLUMN_SECONDS = TURN_SECONDS / 2;
/** Units in contact before the top half calls it a battle worth showing. */
const BATTLE_UNITS = 4;
/**
 * Seconds the upper half stays on a fight after the fight is over.
 *
 * Early skirmishes last a few seconds each, and cutting away the instant the last
 * shot is fired made the top half flip between a battle and an empty base every
 * few seconds — measured on one match: eight changes of subject inside ninety
 * seconds. Holding the ground where something just happened is also better
 * television than the base it cuts back to; the smoke and the wreckage are still
 * there.
 */
const BATTLE_HOLD = 8;
/** Tiles from home beyond which a group of troops counts as on the march. */
const MARCHING_FROM_HOME = 16;
/** Cell size used to find clusters of troops, in tiles. */
const CLUSTER = 10;
/**
 * Tiles per second above which a soldier is walking somewhere.
 *
 * Measured from where the unit was, not read off its orders. The orders lie for
 * this purpose: a unit that has *arrived* at its staging slot has cleared its
 * move goal and is standing still waiting for the rest of the wave, which is
 * exactly the thing this camera must not point at. So this asks the only
 * question that matters — did these troops move — and a gathered assault wave
 * answers no however large and however far from home it is.
 *
 * Set above the shuffle that separation produces in a packed crowd and well
 * below infantry pace, so jostling in place never reads as marching.
 */
const MARCH_SPEED = 0.6;
/** How often unit positions are sampled to work that out. */
const SAMPLE_INTERVAL = 0.4;
/** Marching troops a group needs before it is a column worth a shot. */
const MIN_MARCHING = 3;
/** And the share of the group that has to be moving, so a halted mass is out. */
const MARCHING_SHARE = 0.5;
/**
 * Seconds a followed column may stand still before the camera gives up on it.
 *
 * Not zero: troops stop to fire, queue at a bridge, or wait a beat for the unit
 * in front. Cutting on the first stationary frame would make the shot twitch.
 * Cutting after two seconds means the viewer never watches a stopped crowd for
 * longer than that.
 */
const STALL_SECONDS = 2;
/*
 * How far the base shot leads toward the enemy.
 *
 * Framed on the headquarters alone, half the picture is empty rear area and
 * troops leave the shot immediately. Framed too far forward — a flat thirteen
 * tiles was — the base falls out of the picture entirely and the shot stops
 * being a base shot.
 *
 * So it scales with the base: a first-minute headquarters with two buildings
 * barely shifts, and a sprawling late-game base leads much further, because a
 * bigger base both needs more room and pushes its own traffic further out.
 */
const BASE_LEAD_RATIO = 0.5;
const BASE_LEAD_MIN = 2;
const BASE_LEAD_MAX = 14;
/**
 * Troops that must still be alive for the camera to keep following a column.
 *
 * Below this the group has stopped being a column and the shot re-picks.
 */
const MIN_SUBJECT = 2;
/** How fast a half slews to a new subject. Seconds to close most of the gap. */
const EASE = 0.12;
/**
 * Seconds the upper half stays with one body of troops before finding another.
 *
 * Longer than the base cut below it, deliberately: the two halves changing
 * subject on the same beat makes the whole frame blink, and a follow shot needs
 * time to read as following something.
 */
const PEACE_FOLLOW_SECONDS = 6;
/**
 * What the upper half goes looking for, in turn.
 *
 * Rotated rather than ranked, because ranking always finds the same answer —
 * infantry outnumber everything, so "the biggest group of units" is a squad of
 * riflemen every single time. Asking for aircraft, then armour, then infantry
 * puts a helicopter and a tank column on screen during the quiet stretches that
 * would otherwise never show either.
 */
const PEACE_KINDS = ['air', 'armour', 'infantry'] as const;
type PeaceKind = typeof PEACE_KINDS[number];
const PEACE_LABEL: Record<PeaceKind, string> = {
  air: 'AIR PATROL',
  armour: 'ARMOUR',
  infantry: 'INFANTRY',
};

/** Seconds the strike shot holds on the target before cutting to the silo. */
const AIM_BEAT = 1.2;
/** And seconds on the silo, which is when the round actually leaves it. */
const SILO_BEAT = 1.0;
/** One deliberate look at the powered base when a fresh OVERCLOCK run begins. */
const OVERCLOCK_BASE_SECONDS = 3;

export interface Shot {
  gx: number;
  gy: number;
  /** Ground elevation plus altitude of the subject being framed. */
  elevation?: number;
  /** What this half is showing, for the caption. */
  label: string;
  /**
   * Jump to this rather than gliding to it.
   *
   * Easing is right for following a battle and wrong for an edit. The strike
   * sequence is three deliberate shots — the target, the silo, the missile — and
   * sliding between them would spend the whole launch in transit and arrive
   * after the interesting part.
   */
  cut?: boolean;
  /**
   * Tiles this shot needs to fit, or undefined for the ordinary framing.
   *
   * The broadcast's halves are normally locked to one zoom — see `HALF_ZOOM` —
   * because a picture that breathes is a picture the audience has to keep
   * re-reading. Exactly one thing overrides it: two capital ships fighting each
   * other are further apart than the standard frame is wide, and showing one of
   * them would be the wrong shot. See `SplitScreen.render`.
   */
  span?: number;
}

/**
 * What the lower half can be doing on a given turn.
 *
 * A single value chosen once per turn rather than a chain of conditions
 * evaluated every frame: the camera has to *commit* to a subject for ten seconds
 * or the shot reads as indecision, and the previous arrangement — a coin flip
 * between "base" and "columns", re-derived per frame — is what produced a lower
 * half that spent half the match looking at a headquarters.
 */
type SecondaryMode = 'gifted' | 'follow' | 'column' | 'base';

/** Which arm a unit belongs to, for the peacetime rotation. */
function matchesKind(def: EntityDef, kind: PeaceKind): boolean {
  if (kind === 'air') return isAircraft(def);
  if (kind === 'armour') return isVehicle(def);
  return isInfantry(def);
}

interface Cluster {
  gx: number;
  gy: number;
  units: number;
  /** How many of them are measurably moving. */
  marching: number;
  /** Who is in it, so the camera can follow these troops rather than this cell. */
  ids: number[];
}

export class LiveShots {
  private turnLeft = TURN_SECONDS;
  private turnTeam: TeamId = 0;
  /** What this turn is showing. Chosen once per turn — see `chooseMode`. */
  private mode: SecondaryMode = 'base';
  private columnIndex = 0;

  /** The one unit the lower half is following, when it is following one. */
  private followId = 0;
  private followLeft = 0;
  private followLabel = '';
  /** Seconds since the lower half last changed subject. See `MIN_SHOT_SECONDS`. */
  private sinceCut = MIN_SHOT_SECONDS;
  /**
   * Arrivals already cut to, so a squad of four counts as one arrival.
   *
   * Without it, `freshGift` returned the first fresh unit that was not the one
   * being followed — which with four of them arriving together means unit A on
   * one frame, unit B on the next, and A again on the one after, for as long as
   * they were fresh. Bounded, because a long match has a lot of arrivals and
   * this only needs to remember the last few seconds of them.
   */
  private readonly cutTo = new Set<number>();
  /** True while two capital ships are being held in one picture. */
  private duelling = false;
  /** Where the followed unit last was, so the camera can watch it die. */
  private readonly followAt = { gx: 0, gy: 0, elevation: 0 };
  private deadFor = 0;
  /** The last lower-half shot actually shown, for the output rate limit. */
  private held: Shot | null = null;
  private heldMode = 'base';
  private heldId = 0;
  private cueActive = false;

  /** Eased positions, so a cut to a new subject glides rather than snaps. */
  private readonly eased: [Shot, Shot];
  /**
   * The troops the lower half is currently following.
   *
   * Held for the length of the shot. Re-deriving "the best cluster" every frame
   * looked equivalent and was the glitch: units cross a bucket boundary and take
   * their weight to a different cell, and two similar groups swap rank between
   * frames — so the camera jumped between bodies of troops several times a
   * second. Choosing once and following the same soldiers is what a camera
   * operator does, and it is also cheaper.
   */
  private subject = new Set<number>();
  /** Identifies the current shot slot, so the subject is picked once per shot. */
  private slot = '';
  private turnCount = 0;
  /** Seconds the followed column has been standing still. See `STALL_SECONDS`. */
  private stalled = 0;
  /** Which beat of a strike sequence is on screen, so a change of beat cuts. */
  private beat = '';
  /** Latest shared-buff event examined for the one-half OVERCLOCK camera beat. */
  private lastBuffSeq = 0;
  /** A fresh activation gets one short base cut; extensions never replace a shot. */
  private overclockTeam: TeamId | null = null;
  private overclockLeft = 0;
  private overclockCutPending = false;

  /* Peacetime state: the base the lower half is on, and who the upper half has
   * gone to follow. Both only advance while there is no battle to show. */
  /**
   * Which side the lower half is currently on.
   *
   * Kept so the upper half can go and look at the *other* one. This used to be
   * the team whose headquarters the lower half was showing, which stopped
   * meaning anything when the lower half stopped rotating headquarters — and
   * the consequence would have been both pictures settling on the same army
   * about half the time, which turns the split into two views of one side.
   */
  private lowerTeam: TeamId = 0;
  private peaceFollowLeft = 0;
  private peaceSubject = new Set<number>();
  private peaceTeam: TeamId = 0;
  private peaceLabel = '';
  private peaceTurn = 0;

  /** Where each unit was at the last sample, and how fast it has been going. */
  private readonly lastSeen = new Map<number, { gx: number; gy: number }>();
  private readonly paceOf = new Map<number, number>();
  private sampleIn = 0;
  /**
   * The director's own randomness.
   *
   * This used to draw from `world.rng`, which meant the *camera* advanced the
   * simulation's random stream — presentation quietly changing the war, and on
   * any client running its own copy of the world, silently desynchronising it
   * from every other view.
   */
  private readonly rng = new RNG((Math.random() * 0xffffffff) >>> 0);

  constructor(private readonly world: World) {
    const a = world.homePosition(0);
    const b = world.homePosition(1);
    this.eased = [
      { gx: a.gx, gy: a.gy, label: 'ALPHA COMMAND' },
      { gx: b.gx, gy: b.gy, label: 'BRAVO LEGION' },
    ];
  }

  /**
   * What the lower half is doing, and who it is doing it to.
   *
   * Public because the framing of this broadcast is the thing most often wrong
   * about it and the hardest to see from a screenshot — the same argument that
   * made `SplitScreen.currentZoom` public. A probe can now measure the share of
   * screen time spent on gifts, on bases and on one unit, instead of a human
   * watching for ten minutes and forming an impression.
   */
  get lower(): { mode: string; subject: number; span: number; elevation: number;
    sinceCut: number; cue: boolean; duelling: boolean; label: string } {
    return {
      mode: this.lastLowerMode,
      subject: this.followId,
      span: this.eased[1].span ?? 0,
      elevation: this.eased[1].elevation ?? 0,
      sinceCut: this.sinceCut, cue: this.cueActive, duelling: this.duelling,
      // The caption as rendered, so a probe can check the shot says whose it
      // is rather than only that the camera was pointed the right way.
      label: this.eased[1].label,
    };
  }

  private lastLowerMode = 'base';

  /** True while the halves are showing a battle rather than the two bases. */
  get hasBattle(): boolean {
    return this.holding !== null;
  }

  /** The fight currently on screen, including the hold after it ends. */
  private holding: { gx: number; gy: number; label: string } | null = null;
  private holdLeft = 0;

  /**
   * The fight worth watching: contested, and big enough to be a battle rather
   * than two scouts meeting. Ranked exactly as the replay system ranks, so the
   * two never disagree.
   */
  private battle(): { gx: number; gy: number; label: string } | null {
    let best: { gx: number; gy: number; label: string } | null = null;
    let bestScore = 0;
    for (const engagement of this.world.engagements.list) {
      if (!engagement.contested) continue;
      if (engagement.totalUnits < BATTLE_UNITS) continue;
      if (engagement.score <= bestScore) continue;
      bestScore = engagement.score;
      best = { gx: engagement.gx, gy: engagement.gy, label: engagement.title };
    }
    return best;
  }

  /**
   * Measure how fast everyone is actually going.
   *
   * Two and a half times a second over both armies — cheap, and it is the only
   * honest source for "is this column moving". It works identically on a page
   * running its own simulation and on one replicating the authoritative world,
   * because both of them move sprites across the ground, which is the thing
   * being measured.
   */
  private sampleMotion(dt: number): void {
    this.sampleIn -= dt;
    if (this.sampleIn > 0) return;
    const elapsed = Math.max(1e-3, SAMPLE_INTERVAL - this.sampleIn);
    this.sampleIn = SAMPLE_INTERVAL;

    const alive = new Set<number>();
    for (const team of [0, 1] as TeamId[]) {
      for (const unit of this.world.unitsOf(team)) {
        if (!unit.alive) continue;
        alive.add(unit.id);
        const previous = this.lastSeen.get(unit.id);
        if (!previous) {
          this.lastSeen.set(unit.id, { gx: unit.gx, gy: unit.gy });
          // Assumed moving until measured, so troops that spawn and set off
          // immediately are not excluded for the first half second of their life.
          this.paceOf.set(unit.id, MARCH_SPEED);
          continue;
        }
        const moved = Math.hypot(unit.gx - previous.gx, unit.gy - previous.gy) / elapsed;
        const before = this.paceOf.get(unit.id) ?? moved;
        // Lightly smoothed: one sample that lands mid-stride should not decide it.
        this.paceOf.set(unit.id, before + (moved - before) * 0.5);
        previous.gx = unit.gx;
        previous.gy = unit.gy;
      }
    }

    if (this.lastSeen.size === alive.size) return;
    for (const id of [...this.lastSeen.keys()]) {
      if (alive.has(id)) continue;
      this.lastSeen.delete(id);
      this.paceOf.delete(id);
    }
  }

  private isMarching(id: number): boolean {
    return (this.paceOf.get(id) ?? 0) >= MARCH_SPEED;
  }

  /**
   * Groups of this team's troops, coarsely bucketed.
   *
   * A "column" is just a cell of the map with several of our units in it. Cheap,
   * and it finds exactly what the viewer would call a group of troops without
   * needing to reach into the officer corps for its operation list.
   */
  private clusters(team: TeamId): Cluster[] {
    const home = this.world.homePosition(team);
    const buckets = new Map<number, Cluster>();

    for (const unit of this.world.unitsOf(team)) {
      if (!unit.alive) continue;
      const cx = Math.floor(unit.gx / CLUSTER);
      const cy = Math.floor(unit.gy / CLUSTER);
      const key = cy * 1000 + cx;
      let cell = buckets.get(key);
      if (!cell) {
        cell = { gx: 0, gy: 0, units: 0, marching: 0, ids: [] };
        buckets.set(key, cell);
      }
      cell.gx += unit.gx;
      cell.gy += unit.gy;
      cell.units++;
      cell.ids.push(unit.id);
      if (this.isMarching(unit.id)) cell.marching++;
    }

    const out: Cluster[] = [];
    for (const cell of buckets.values()) {
      cell.gx /= cell.units;
      cell.gy /= cell.units;
      const fromHome = Math.hypot(cell.gx - home.gx, cell.gy - home.gy);
      // Troops standing in their own base are the base shot, not a column.
      if (fromHome < MARCHING_FROM_HOME) continue;
      /*
       * A column has to be going somewhere. Both tests are needed: the count
       * stops three moving stragglers in front of a stationary crowd from
       * qualifying the crowd, and the share stops a large halted mass from
       * qualifying on the handful of its members still shuffling into position.
       */
      if (cell.marching < MIN_MARCHING) continue;
      if (cell.marching < cell.units * MARCHING_SHARE) continue;
      out.push(cell);
    }

    /*
     * Ranked on troops actually marching, never on sheer size.
     *
     * The old score was `marching * 2 + units`, which let a big enough stationary
     * pile outrank any moving column simply by existing — and since a gathered
     * assault wave is both large and far from home, it was usually the top-ranked
     * "column" on the board. That is the crowd standing still in the bottom half
     * of the broadcast.
     */
    out.sort((a, b) => (b.marching - a.marching) || (b.units - a.units));
    return out;
  }

  /**
   * A strategic event, when one is happening.
   *
   * This outranks the whole base-and-column rotation and it should: a silo going
   * up, a rocket climbing, a missile crossing the map or an orbital strike
   * arriving are the four rarest things in a match, they are over in seconds, and
   * the director's usual ranking is blind to all of them — it ranks *fighting*,
   * and a launch is quiet right up until it lands.
   */
  private spotlightShot(): Shot | null {
    const cue = this.world.spotlight;
    if (!cue || cue.until <= this.world.elapsed) return null;
    const side = cue.team === 0 ? 'ALPHA' : 'BRAVO';

    if (cue.kind === 'gift') {
      /*
       * A gift arriving takes the lower half outright.
       *
       * Somebody paid for this and the arrival is over in a second or two, so
       * there is no version of "wait for the rotation" that works — the shot has
       * to be now. It cuts rather than glides for the same reason.
       */
      return this.beatShot('gift', cue.gx, cue.gy, `${side} — REINFORCEMENTS`);
    }
    if (cue.kind === 'silo') return { gx: cue.gx, gy: cue.gy, label: `${side} — SILO RISING` };
    if (cue.kind === 'rocket') {
      const rocket = cue.entityId ? this.world.entityById(cue.entityId) : null;
      const at = rocket?.alive ? rocket : null;
      return {
        gx: at ? at.centreX : cue.gx,
        gy: at ? at.centreY : cue.gy,
        label: `${side} — ORBITAL LAUNCH`,
      };
    }

    /*
     * A missile shot in three beats, cut the way a broadcast would cut it.
     *
     * First the ground that is about to be hit, with the reticle already sitting
     * on it — the viewer is told what is going to happen before it does, which is
     * the only way a two-second flight can carry any tension. Then back to the
     * silo, so the launch itself is on screen rather than implied. Then the
     * missile, followed all the way in to the crater.
     *
     * The countdown in `StrikeCommand` exists to buy exactly these first two
     * beats; the round clears the pad as the third begins.
     */
    const orbital = cue.kind === 'orbital';
    const since = this.world.elapsed - cue.startedAt;
    const munition = cue.entityId ? this.world.entityById(cue.entityId) : null;

    if (since < AIM_BEAT) {
      return this.beatShot('aim', cue.gx, cue.gy,
        orbital ? `${side} — ORBITAL TARGET LOCKED` : `${side} — TARGET LOCKED`);
    }
    if (since < AIM_BEAT + SILO_BEAT || !munition?.alive) {
      // Back to the pad — and stay there if the round has already landed, since
      // the alternative is drifting over empty ground where it used to be.
      const launched = since >= AIM_BEAT + SILO_BEAT;
      return launched
        ? this.beatShot('impact', cue.gx, cue.gy,
          orbital ? `${side} — ORBITAL STRIKE` : `${side} — IMPACT`)
        : this.beatShot('silo', cue.fromX, cue.fromY,
          orbital ? `${side} — ORBITAL LAUNCH` : `${side} — MISSILE AWAY`);
    }
    // Following the round itself, so this one tracks rather than cuts.
    return this.beatShot('flight', munition.centreX, munition.centreY,
      orbital ? `${side} — ORBITAL STRIKE` : `${side} — MISSILE INBOUND`, true);
  }

  /**
   * Watch the same sequenced lifecycle stream as the callout and the factory bus.
   *
   * A fresh run earns a cut because the base changing state is the event. A
   * repeat is already visible in the badge and in the network pulse, so stealing
   * the lower half again would make a long paid run monopolise the broadcast.
   */
  private noteOverclock(dt: number): void {
    this.overclockLeft = Math.max(0, this.overclockLeft - dt);
    if (this.overclockLeft <= 0) this.overclockTeam = null;

    const announcements = this.world.buffs.announcements;
    for (const announcement of announcements) {
      if (announcement.seq <= this.lastBuffSeq) continue;
      this.lastBuffSeq = Math.max(this.lastBuffSeq, announcement.seq);
      if (announcement.kind !== BuffKind.Overclock
        || announcement.extended || announcement.maxHeld) continue;
      this.overclockTeam = announcement.team;
      this.overclockLeft = OVERCLOCK_BASE_SECONDS;
      this.overclockCutPending = true;
    }
  }

  /** The lower half's initial OVERCLOCK base shot, or null outside its short beat. */
  private overclockShot(): Shot | null {
    const team = this.overclockTeam;
    if (team === null || this.overclockLeft <= 0) return null;
    const cut = this.overclockCutPending;
    this.overclockCutPending = false;
    return {
      ...this.baseShot(team),
      label: `${team === 0 ? 'ALPHA' : 'BRAVO'} — BASE OVERCLOCKED`,
      cut,
    };
  }

  /** One beat of the strike sequence; cuts on the frame the beat changes. */
  private beatShot(
    beat: string, gx: number, gy: number, label: string, tracking = false,
  ): Shot {
    const changed = this.beat !== beat;
    this.beat = beat;
    return { gx, gy, label, cut: changed && !tracking ? true : changed };
  }

  /**
   * Everything on the board somebody paid for, and is still alive.
   *
   * ## What it used to be, and why that was wrong
   *
   * This asked `giftedUntil`, which is the *badge* timer — fourteen seconds,
   * deliberately short so an hour-old stream is not a map covered in badges. So
   * a squad somebody bought was visible to this camera for fourteen seconds and
   * then, as far as the lower half was concerned, stopped existing. The
   * eighty-per-cent rule at the top of this file was still being applied
   * correctly; it simply had almost nothing to apply itself to. Measured on a
   * real match: seven gifts across eight minutes gave the camera something to
   * point at for about a fifth of the match, and for the other four fifths the
   * rule was dead code.
   *
   * `boughtBy` is the fact rather than the badge, and it lasts as long as the
   * unit does. A rifleman somebody paid for is a rifleman somebody paid for
   * until he dies, and that is the thing this half of the screen is for.
   *
   * ## The order of the branches
   *
   * Most specific first, because a capital ship is also `boughtBy` and
   * `CAPITAL SHIP` is a better caption than `ADMIRAL — MOTHERSHIP`. The last
   * branch is the anonymous fallback: paths that mark a unit without knowing
   * who paid still get their arrival covered, for as long as the badge lasts.
   */
  private gifted(): { unit: Unit; label: string }[] {
    const out: { unit: Unit; label: string }[] = [];
    const now = this.world.elapsed;
    for (const team of [0, 1] as TeamId[]) {
      const side = team === 0 ? 'ALPHA' : 'BRAVO';
      for (const unit of this.world.unitsOf(team)) {
        if (!unit.alive) continue;
        if (unit instanceof Mothership) {
          out.push({ unit, label: `${unit.donor || side} — CAPITAL SHIP` });
        } else if (unit instanceof Saucer) {
          /*
           * The saucer, labelled by what it is doing rather than by what it is.
           *
           * `UFO` on its own is a name; `TAKING A RIFLEMAN` is an event, and an
           * event is what a viewer who just tuned in needs in order to
           * understand why the shot is where it is. The load rides along
           * because it is the stake.
           */
          const doing = unit.mode === 'abducting' ? 'TAKING SOMEBODY'
            : unit.mode === 'escaping' ? 'LEAVING'
              : unit.mode === 'stooping' ? 'COMING DOWN' : 'UFO';
          out.push({
            unit,
            label: `${unit.donor || side} — ${doing}  ${unit.slots}/${SAUCER_CAPACITY}`,
          });
        } else if (unit.hero) {
          out.push({ unit, label: `${unit.hero.donor} — ${unit.def.name.toUpperCase()}` });
        } else if (unit.boughtBy) {
          out.push({ unit, label: `${unit.boughtBy} — ${unit.def.name.toUpperCase()}` });
        } else if (unit.giftedUntil > now) {
          out.push({ unit, label: `${side} — REINFORCEMENTS` });
        }
      }
    }
    return out;
  }

  /**
   * May the lower half change subject right now?
   *
   * Yes if it has held the current one long enough, and yes regardless if there
   * is no current subject or it has stopped existing — a camera pinned to a dead
   * man for four seconds would be a worse bug than the one this prevents.
   */
  private canCut(): boolean {
    // Never in the middle of watching something die. See `followShot`.
    if (this.followId !== 0 && this.deadFor > 0 && this.deadFor < DEATH_BEAT) return false;
    if (this.sinceCut >= MIN_SHOT_SECONDS) return true;
    if (this.followId === 0) return true;
    return this.world.entityById(this.followId)?.alive !== true;
  }

  /**
   * Take a new subject, and commit the rest of the turn to it.
   *
   * Setting the mode is the part that matters. Several paths can decide to
   * follow one unit — an arrival cut, the column branch finding no column — and
   * the first version of each set `followId` while leaving the turn's mode
   * alone. So the next frame ran the *old* mode's branch, found its column again
   * and framed that instead, and the frame after that came back. Measured over
   * eight minutes: fourteen shots that lasted a single frame.
   *
   * A camera that has cut to something is on that thing until it decides
   * otherwise. This makes that true by construction rather than by every caller
   * remembering.
   */
  private take(unit: Unit, label: string, mode: SecondaryMode = 'follow'): Shot {
    this.followId = unit.id;
    this.followLeft = FOLLOW_SECONDS;
    this.followLabel = label;
    this.lowerTeam = unit.team;
    this.sinceCut = 0;
    // Cleared, or a subject taken straight after a death inherits the previous
    // one's spent death beat and can be replaced the moment *it* dies.
    this.deadFor = 0;
    this.followAt.gx = unit.centreX;
    this.followAt.gy = unit.centreY;
    this.followAt.elevation = unit.groundElevation + unit.z;
    this.mode = mode;
    this.lastLowerMode = mode;
    /*
     * A cut restarts the turn as well as the shot.
     *
     * Without this an arrival that lands with one second of the turn left got
     * exactly that second: the turn boundary rolled a new mode and the camera
     * left immediately. Measured as shots that held for three tenths of a second
     * — the same flicker from a different direction.
     *
     * A floor rather than a full turn, and the difference is worth eleven points
     * of screen time. Granting a whole fresh turn meant every arrival stacked
     * another ten seconds of gift on top of the eighty-per-cent roll, and the
     * lower half measured at ninety-two per cent on gifts — past the point where
     * it is a window on the war at all. Long enough to be looked at, not long
     * enough to be a second helping.
     */
    this.turnLeft = Math.max(this.turnLeft, MIN_SHOT_SECONDS + 1);
    return {
      gx: unit.centreX, gy: unit.centreY,
      elevation: unit.groundElevation + unit.z,
      label, cut: true,
    };
  }

  /**
   * A saucer with its beam down, which outranks everything else on the board.
   *
   * ## Why this gets its own path rather than a weight
   *
   * The gift share already points the lower half at paid-for units most of the
   * time, and that is right for the ordinary case — a marksman, a tank, a
   * column of reinforcements are all worth the same kind of attention. An
   * abduction is not that. It is four seconds long, it happens once every
   * thirty or so, it is the only moment in the game where a living unit is
   * taken off the map, and it is over before a share-of-time rule would get
   * round to it. So it is a cut, not a preference.
   *
   * The stoop is included deliberately: the descent *is* the tell, and arriving
   * halfway through the beam means the audience sees a result rather than a
   * decision.
   */
  private takingSomebody(): { unit: Unit; label: string } | null {
    for (const entry of this.gifted()) {
      const ship = entry.unit;
      if (!(ship instanceof Saucer)) continue;
      if (ship.mode === 'abducting' || ship.mode === 'stooping') return entry;
    }
    return null;
  }

  /**
   * Something paid-for that arrived in the last few seconds, if anything did.
   *
   * Age rather than a flag, because every arrival path in the game — a drop pod,
   * a golden summon, a translation tear — produces a unit that is new, and none
   * of them share a marker. Anything already being followed is skipped, so this
   * cannot keep re-cutting to the same ship for its first three seconds.
   */
  private freshGift(): { unit: Unit; label: string } | null {
    let found: { unit: Unit; label: string } | null = null;
    for (const entry of this.gifted()) {
      if (entry.unit.age > ARRIVAL_BEAT) continue;
      /*
       * Every fresh arrival is marked, not just the one chosen.
       *
       * A drop pod puts four men on the ground in the same second, and the
       * camera should cut to the arrival once — not to each of them in turn.
       * Marking the whole group means the other three are already spent by the
       * time this is asked again.
       */
      if (!this.cutTo.has(entry.unit.id)) {
        this.cutTo.add(entry.unit.id);
        found ??= entry;
      }
    }
    if (this.cutTo.size > 64) {
      // Bounded: only the last few seconds of arrivals matter.
      for (const id of [...this.cutTo].slice(0, 32)) this.cutTo.delete(id);
    }
    return found;
  }

  /**
   * Two capital ships fighting each other, framed so both are in the picture.
   *
   * This outranks every other lower-half shot, including the paid ones, because
   * it *is* the paid one twice over — and because it is the only event on this
   * map that the standard framing physically cannot hold. The span is the gap
   * between the two hulls plus enough margin that neither is cut by the frame
   * edge; see `DUEL_MARGIN`.
   *
   * Two ships merely both being airborne is not a duel. They have to be close,
   * which is the only test that does not depend on reading either ship's mind —
   * a state machine can say `hunt` about something forty tiles away, and a shot
   * of two distant specks is not what the audience is owed here.
   */
  private duelShot(): Shot | null {
    const alpha = this.world.capitalShipsOf(0);
    const bravo = this.world.capitalShipsOf(1);
    if (alpha.length === 0 || bravo.length === 0) return null;

    // Wider once it has started, so two ships circling at the trigger distance
    // cannot flip the whole picture's scale back and forth. See `DUEL_RELEASE`.
    const wasDuelling = this.duelling;
    const reach = wasDuelling ? DUEL_RANGE * DUEL_RELEASE : DUEL_RANGE;
    let best: { a: Mothership; b: Mothership; gap: number } | null = null;
    for (const a of alpha) {
      for (const b of bravo) {
        const gap = Math.hypot(a.gx - b.gx, a.gy - b.gy);
        if (gap > reach) continue;
        if (best && gap >= best.gap) continue;
        best = { a, b, gap };
      }
    }
    this.duelling = best !== null;
    if (!best) return null;

    return {
      gx: (best.a.gx + best.b.gx) / 2,
      gy: (best.a.gy + best.b.gy) / 2,
      elevation: (
        best.a.groundElevation + best.a.z
        + best.b.groundElevation + best.b.z
      ) / 2,
      label: `${best.a.donor || 'ALPHA'} v ${best.b.donor || 'BRAVO'}`,
      span: Math.max(DUEL_MIN_SPAN, best.gap + DUEL_MARGIN),
      // The first frame is an edit to a rare event. Cutting all three axes at
      // once prevents the wide shot from opening on two shadows while its aim
      // slowly climbs to the hulls. Tracking resumes normally after the cut.
      cut: !wasDuelling,
    };
  }

  /**
   * What this turn will be about.
   *
   * Rolled once, when the turn starts. Gifts first and by a long way, then a
   * small chance of a base, then a coin flip between following one unit and
   * following a column — because two kinds of follow shot look different enough
   * to be worth alternating and both of them beat a photograph of a building.
   */
  private chooseMode(): SecondaryMode {
    if (this.gifted().length > 0 && this.rng.next() < GIFTED_SHARE) return 'gifted';
    if (this.rng.next() < BASE_SHARE) return 'base';
    return this.rng.bool(0.55) ? 'follow' : 'column';
  }

  /**
   * Stay with the followed unit while it lives — and for a beat after it does not.
   *
   * The beat is not sentiment, it is the fix for the last flicker in this file: a
   * unit picked at random can be killed on the very next frame, and cutting the
   * instant it died produced a shot that lasted a thirtieth of a second. Holding
   * the ground it died on for a moment costs nothing and is the better edit
   * anyway — the audience gets to see the thing they were watching be destroyed,
   * which is the whole reason to have been watching it.
   */
  private followShot(dt: number): Shot | null {
    if (this.followId === 0) return null;
    this.followLeft -= dt;
    const held = this.world.entityById(this.followId);
    if (this.followLeft > 0 && held?.alive === true) {
      this.followAt.gx = held.centreX;
      this.followAt.gy = held.centreY;
      this.followAt.elevation = held.groundElevation + held.z;
      this.deadFor = 0;
      return {
        gx: held.centreX, gy: held.centreY,
        elevation: held.groundElevation + held.z,
        label: this.followLabel,
      };
    }
    if (held?.alive !== true && this.deadFor < DEATH_BEAT) {
      this.deadFor += dt;
      return {
        gx: this.followAt.gx, gy: this.followAt.gy,
        elevation: this.followAt.elevation,
        label: this.followLabel,
      };
    }
    this.followId = 0;
    this.deadFor = 0;
    return null;
  }

  /**
   * Point the camera at one unit, chosen at random.
   *
   * Random rather than ranked, and that is the whole design. Every ranking this
   * file has tried — biggest group, hottest cell, furthest from home — converges
   * on the same handful of answers within a match, because the thing being
   * ranked barely changes. A coin picks a different soldier every time, and a
   * different soldier is a different shot.
   *
   * The one bias kept is against the *other* half's subject: the two pictures
   * showing the same fight from two positions is the one outcome the split
   * format cannot afford.
   */
  private pickFollow(): Shot | null {
    const pool: { unit: Unit; label: string }[] = [];
    for (const team of [0, 1] as TeamId[]) {
      const side = team === 0 ? 'ALPHA' : 'BRAVO';
      for (const unit of this.world.unitsOf(team)) {
        if (!unit.alive || this.peaceSubject.has(unit.id)) continue;
        pool.push({ unit, label: `${side} — ${unit.def.name.toUpperCase()}` });
      }
    }
    if (pool.length === 0) return null;
    const pick = pool[this.rng.int(0, pool.length - 1)];
    return this.take(pick.unit, pick.label, 'follow');
  }

  /**
   * The same, restricted to what somebody paid for.
   *
   * Still a coin, for the reason `pickFollow` gives — but a coin with three
   * tries. Once a gift stays gifted for its whole life rather than for fourteen
   * seconds, the pool stops being "the squad that just landed" and becomes
   * every paid-for unit still standing, and a flat draw over that pool spends
   * most of its turns on a rifleman sitting in a rear echelon doing nothing.
   *
   * So: draw, and if that one is idle, draw again, up to three times. A gifted
   * unit that is moving or fighting wins almost always, an army of idle ones
   * still produces a shot, and it never converges on a single answer the way a
   * ranking would. Three rather than more because the point is to skip the
   * obviously dead shot, not to search for the best one.
   */
  private pickGifted(): Shot | null {
    const pool = this.gifted();
    if (pool.length === 0) return null;
    let pick = pool[this.rng.int(0, pool.length - 1)];
    for (let tries = 0; tries < 2 && !this.doingSomething(pick.unit); tries++) {
      pick = pool[this.rng.int(0, pool.length - 1)];
    }
    return this.take(pick.unit, pick.label, 'gifted');
  }

  /**
   * Is this unit worth ten seconds of screen?
   *
   * Deliberately coarse. Anything with a target, anything under way, and
   * anything still arriving counts — the test is only trying to tell a shot
   * with motion in it from a photograph of a man standing in a field.
   */
  private doingSomething(unit: Unit): boolean {
    if (unit.target?.alive === true) return true;
    if (unit.state === 1 /* Moving */ || unit.state === 2 /* Attacking */) return true;
    // A saucer holding captives is never idle whatever its state says, and
    // neither is anything still inside its arrival.
    if (unit instanceof Saucer) return true;
    return unit.age < ARRIVAL_BEAT * 3;
  }

  /** The lower half's subject for this turn. */
  private secondary(dt: number): Shot {
    const team = this.turnTeam;
    const name = team === 0 ? 'ALPHA' : 'BRAVO';
    this.lowerTeam = team;

    /*
     * Two capital ships in contact take the half, whatever the turn had planned.
     *
     * Checked before the mode rather than as one of the modes, because it is not
     * a thing the camera *chooses* — it is a thing that happens, it is rare, and
     * for as long as it lasts there is nothing else worth pointing at.
     */
    const duel = this.duelShot();
    if (duel) {
      this.subject.clear();
      this.followId = 0;
      this.lastLowerMode = 'duel';
      return duel;
    }

    /*
     * A gift that has just landed takes the half immediately.
     *
     * Turns are ten seconds and gifts do not wait for them, so a squad could
     * arrive two seconds into a turn the camera had already committed to a
     * random rifleman for. That is the one moment a donor is actually watching
     * — they have just pressed the button — and it was the single largest hole
     * in the eighty-per-cent rule: measured over eight minutes, honouring the
     * turn boundary cost about eight points of the share.
     *
     * Only for a few seconds after arrival, so this is a cut *to* a gift rather
     * than a second way of staying on one.
     */
    /*
     * Checked before the arrival cut and before the rate limit.
     *
     * The four-second minimum shot exists to stop the camera strobing between
     * subjects, and it is right about that — but a saucer putting its beam down
     * is the one thing worth interrupting a held shot for, and it is rare
     * enough that it cannot cause the churn the limit was written against. It
     * lasts as long as the beam does, which is longer than the floor anyway.
     */
    const taking = this.takingSomebody();
    if (taking) {
      this.subject.clear();
      this.lastLowerMode = 'gifted';
      return this.take(taking.unit, taking.label, 'gifted');
    }

    const arrival = this.canCut() ? this.freshGift() : null;
    if (arrival) {
      this.subject.clear();
      return this.take(arrival.unit, arrival.label, 'gifted');
    }

    if (this.mode === 'gifted' || this.mode === 'follow') {
      const held = this.followShot(dt);
      if (held) { this.lastLowerMode = this.mode; return held; }
      if (this.canCut()) {
        const fresh = this.mode === 'gifted' ? this.pickGifted() ?? this.pickFollow()
          : this.pickFollow();
        if (fresh) { this.subject.clear(); return fresh; }
      }
    }

    if (this.mode === 'base') {
      this.subject.clear();
      this.followId = 0;
      this.lastLowerMode = 'base';
      return { ...this.baseShot(team), label: `${name} — MUSTERING` };
    }

    // Already following someone: stay with them, for as long as they are going
    // somewhere. The shot tracks the same troops rather than re-deriving "the
    // best cluster" every frame, which is what used to make it jump.
    const following = this.followSubject(team, dt);
    if (following) {
      this.followId = 0;
      this.lastLowerMode = 'column';
      return { gx: following.gx, gy: following.gy, label: `${name} — ON THE MARCH` };
    }

    const columns = this.clusters(team);
    if (columns.length === 0) {
      /*
       * Nothing on the road. One more try at a single unit before a base.
       *
       * This used to go straight to the headquarters, and between waves that is
       * most of the match — which is how a camera with four things to choose
       * from ended up showing a building. Anything alive and moving is a better
       * picture than a building, and there is almost always something alive.
       */
      this.subject.clear();
      const anyone = this.canCut() ? this.pickFollow() : null;
      if (anyone) return anyone;
      this.followId = 0;
      this.lastLowerMode = 'base';
      return { ...this.baseShot(team), label: `${name} — MUSTERING` };
    }
    const column = columns[Math.min(this.columnIndex, columns.length - 1)];
    // Only the marching members, so the group the camera holds cannot be kept
    // alive by the stationary bystanders who happened to share its cell.
    this.subject = new Set(column.ids.filter((id) => this.isMarching(id)));
    this.stalled = 0;
    this.followId = 0;
    this.lastLowerMode = 'column';
    return { gx: column.gx, gy: column.gy, label: `${name} — ON THE MARCH` };
  }

  /**
   * The upper half with nothing to fight over: go and find the army.
   *
   * The half that normally carries the battle is the one that must never be
   * static, so in a lull it becomes a follow camera on whatever is out there —
   * a flight of gunships, a tank column on the road, a squad walking to an
   * outpost. It keeps the same troops for `PEACE_FOLLOW_SECONDS` and then goes
   * looking again, which is what stops it drifting between bodies of men the way
   * a per-frame "best group" search does.
   */
  private peacePatrolShot(dt: number): Shot {
    this.peaceFollowLeft -= dt;
    if (this.peaceFollowLeft > 0) {
      const at = this.centreOf(this.peaceTeam, this.peaceSubject);
      if (at) return { gx: at.gx, gy: at.gy, label: this.peaceLabel };
    }
    return this.pickPatrol();
  }

  /** Middle of the troops being followed, or null once they are gone. */
  private centreOf(team: TeamId, ids: ReadonlySet<number>): { gx: number; gy: number } | null {
    if (ids.size === 0) return null;
    let gx = 0;
    let gy = 0;
    let alive = 0;
    for (const unit of this.world.unitsOf(team)) {
      if (!unit.alive || !ids.has(unit.id)) continue;
      gx += unit.gx;
      gy += unit.gy;
      alive++;
    }
    return alive > 0 ? { gx: gx / alive, gy: gy / alive } : null;
  }

  /**
   * Choose the next thing to follow: this kind if it exists, anything if not.
   *
   * Both the kind and the side rotate, so a two-minute lull shows both armies
   * and all three arms rather than settling on whichever one happens to be
   * numerous. Falling through the kinds in order means a side with no air force
   * yet simply gets its tanks shown twice as often, not an empty screen.
   */
  private pickPatrol(): Shot {
    const wanted = PEACE_KINDS[this.peaceTurn % PEACE_KINDS.length];
    this.peaceTurn++;
    /*
     * Prefer the side the lower half is *not* showing.
     *
     * The two halves are the whole point of the format — the audience is
     * supposed to be watching two armies — and a coin flip put both of them on
     * the same one about half the time, which turns the split into two views of
     * one side. Taking the other team first costs nothing and means the frame
     * almost always has both armies in it.
     */
    const first = (this.lowerTeam === 0 ? 1 : 0) as TeamId;
    const sides: [TeamId, TeamId] = [first, first === 0 ? 1 : 0];
    const kinds: PeaceKind[] = [wanted, ...PEACE_KINDS.filter((k) => k !== wanted)];

    for (const kind of kinds) {
      for (const team of sides) {
        const group = this.bestGroup(team, kind);
        if (!group) continue;
        this.peaceTeam = team;
        this.peaceSubject = new Set(group.ids);
        this.peaceFollowLeft = PEACE_FOLLOW_SECONDS;
        this.peaceLabel = `${team === 0 ? 'ALPHA' : 'BRAVO'} — ${PEACE_LABEL[kind]}`;
        return { gx: group.gx, gy: group.gy, label: this.peaceLabel, cut: true };
      }
    }

    // Neither side has a unit on the field: the opening seconds of a match, and
    // the only moment where a base really is the best available shot.
    this.peaceSubject.clear();
    this.peaceFollowLeft = PEACE_FOLLOW_SECONDS;
    this.peaceLabel = sides[0] === 0 ? 'ALPHA COMMAND' : 'BRAVO LEGION';
    return { ...this.baseShot(sides[0]), label: this.peaceLabel, cut: true };
  }

  /**
   * The most watchable group of one kind, or null if this side has none.
   *
   * Scored on movement first, then numbers, then distance from home — a flight
   * already on its way somewhere beats a bigger one parked on the pad, and troops
   * out on the map beat the same troops standing in their own base, which is the
   * shot the lower half is showing anyway.
   */
  private bestGroup(team: TeamId, kind: PeaceKind): Cluster | null {
    const home = this.world.homePosition(team);
    const buckets = new Map<number, Cluster>();

    for (const unit of this.world.unitsOf(team)) {
      if (!unit.alive || !matchesKind(unit.def, kind)) continue;
      const key = Math.floor(unit.gy / CLUSTER) * 1000 + Math.floor(unit.gx / CLUSTER);
      let cell = buckets.get(key);
      if (!cell) {
        cell = { gx: 0, gy: 0, units: 0, marching: 0, ids: [] };
        buckets.set(key, cell);
      }
      cell.gx += unit.gx;
      cell.gy += unit.gy;
      cell.units++;
      cell.ids.push(unit.id);
      if (this.isMarching(unit.id)) cell.marching++;
    }

    let best: Cluster | null = null;
    let bestScore = -Infinity;
    for (const cell of buckets.values()) {
      cell.gx /= cell.units;
      cell.gy /= cell.units;
      const fromHome = Math.hypot(cell.gx - home.gx, cell.gy - home.gy);
      const score = cell.marching * 3 + cell.units + Math.min(fromHome, 40) * 0.25;
      if (score <= bestScore) continue;
      bestScore = score;
      best = cell;
    }
    return best;
  }

  /**
   * The base, framed with the road out of it rather than the ground behind it.
   *
   * Offset from the headquarters toward the enemy, so the shot holds the base at
   * one edge and the approach its columns use across the rest — which is where
   * the movement is. Aimed at the enemy's base rather than at the map's centre:
   * on a corner-to-corner map those are different directions, and the one that
   * matters is the one the troops actually walk down.
   */
  private baseShot(team: TeamId): { gx: number; gy: number } {
    const home = this.world.homePosition(team);
    const enemy = this.world.homePosition(team === 0 ? 1 : 0);

    // How far the base actually reaches, measured rather than assumed: the
    // furthest thing this side has built from its headquarters.
    let sprawl = 0;
    for (const structure of this.world.structuresOf(team)) {
      if (!structure.alive) continue;
      sprawl = Math.max(sprawl, Math.hypot(
        structure.centreX - home.gx, structure.centreY - home.gy,
      ));
    }
    const lead = Math.max(BASE_LEAD_MIN, Math.min(BASE_LEAD_MAX, sprawl * BASE_LEAD_RATIO));

    const dx = enemy.gx - home.gx;
    const dy = enemy.gy - home.gy;
    const length = Math.hypot(dx, dy) || 1;
    const size = this.world.map.size;
    return {
      gx: Math.max(4, Math.min(size - 5, home.gx + (dx / length) * lead)),
      gy: Math.max(4, Math.min(size - 5, home.gy + (dy / length) * lead)),
    };
  }

  /**
   * Where the troops we are following are now.
   *
   * Returns null once too few of them are left, which is the signal to choose a
   * new column rather than drift over open ground where a squad used to be.
   */
  private followSubject(team: TeamId, dt: number): { gx: number; gy: number } | null {
    if (this.subject.size === 0) return null;
    let gx = 0;
    let gy = 0;
    let alive = 0;
    let marching = 0;
    for (const unit of this.world.unitsOf(team)) {
      if (!unit.alive || !this.subject.has(unit.id)) continue;
      gx += unit.gx;
      gy += unit.gy;
      alive++;
      if (this.isMarching(unit.id)) marching++;
    }
    if (alive < MIN_SUBJECT) return null;

    /*
     * A column that has stopped is no longer a column.
     *
     * Troops arrive, dig in and wait — and without this the camera stayed with
     * them, so a shot that began as a march ended as a crowd standing in a field
     * for the rest of its five seconds. Returning null hands the shot back to
     * `secondary`, which picks another moving column or falls back to the base.
     */
    this.stalled = marching >= MIN_MARCHING && marching >= alive * MARCHING_SHARE
      ? 0
      : this.stalled + dt;
    if (this.stalled >= STALL_SECONDS) {
      this.subject.clear();
      return null;
    }
    return { gx: gx / alive, gy: gy / alive };
  }

  /**
   * Advance the rotation and ease both halves toward their subjects.
   *
   * @returns the two shots: the upper half first.
   */
  update(dt: number): [Shot, Shot] {
    this.noteOverclock(dt);
    this.sampleMotion(dt);
    this.sinceCut += dt;
    this.turnLeft -= dt;
    if (this.turnLeft <= 0) {
      this.turnLeft = TURN_SECONDS;
      this.turnTeam = this.turnTeam === 0 ? 1 : 0;
      this.turnCount++;
      this.mode = this.chooseMode();
      this.columnIndex = 0;
    } else if (this.mode === 'column') {
      // Two columns per turn, five seconds each.
      this.columnIndex = this.turnLeft > COLUMN_SECONDS ? 0 : 1;
    }

    // A new slot means a new subject; within a slot the camera keeps its troops.
    const slot = `${this.turnCount}:${this.turnTeam}:${this.columnIndex}`;
    if (slot !== this.slot) {
      this.slot = slot;
      this.subject.clear();
      this.stalled = 0;
    }

    /*
     * Hold the last fight for a few seconds rather than cutting away the instant
     * it ends — see `BATTLE_HOLD`.
     */
    const found = this.battle();
    if (found) {
      this.holding = found;
      this.holdLeft = BATTLE_HOLD;
    } else if (this.holdLeft > 0) {
      this.holdLeft -= dt;
      if (this.holdLeft <= 0) this.holding = null;
    } else {
      this.holding = null;
    }

    const battle = this.holding;
    /*
     * A strike takes the lower half whether or not there is a battle to show.
     * Holding the base rotation through an orbital strike would be showing the
     * quietest thing on the map during the loudest.
     */
    // Strategic weapons and paid reinforcements still outrank the factory cut;
    // only one lower-half subject can be legible at a time.
    const cue = this.spotlightShot() ?? this.overclockShot();
    this.cueActive = cue !== null;
    if (cue) this.subject.clear();
    else this.beat = '';
    /*
     * The rate limit, enforced on the output rather than on the decision.
     *
     * `canCut` already guards every path that chooses a subject, and it was
     * still not enough: a followed unit dying is allowed to bypass the floor —
     * it has to be, or the camera would sit on a corpse — and that exemption
     * turns out to have more ways of firing than the choosers have of being
     * guarded. Two runs of the probe found two different single-frame swaps
     * that way, and each fix revealed the next one.
     *
     * So this is the last word. Whatever the choosers decided, if the lower half
     * changed subject less than `MIN_SHOT_SECONDS` ago it does not change again:
     * the previous shot is repeated verbatim. It cannot be reached around,
     * because it does not care which path produced the new shot — only that one
     * did, too soon.
     */
    /*
     * Everything the rate limit has to be able to put back.
     *
     * A blocked cut must leave *no* trace, and the first version left one that
     * mattered: `take` sets `sinceCut` to zero, so every rejected attempt reset
     * the very clock that decides whether the next one is allowed. The camera
     * locked onto its first subject and stayed there for the whole match —
     * measured at one subject change in eight minutes, which is the opposite
     * failure and a worse one.
     */
    const before = {
      key: `${this.lastLowerMode}:${this.followId}`,
      sinceCut: this.sinceCut,
      mode: this.mode,
      followLeft: this.followLeft,
      followLabel: this.followLabel,
      deadFor: this.deadFor,
    };
    /*
     * The two changes worth cutting to immediately, whatever the floor says.
     *
     * The rate limit below is deliberately blunt — it does not care which of
     * the choosers wanted the change, because that is what makes it impossible
     * to reach around. So the exemptions have to be named here, and there are
     * exactly two: two capital ships coming into contact, and a saucer putting
     * its tractor beam down. Both are rare, both last several seconds, and
     * neither can produce the churn this limiter exists to stop.
     *
     * Without the second one the abduction was still being *chosen* correctly
     * and then reverted a line later, which is the worst kind of bug to look
     * at: the camera logic is right and the picture is wrong.
     */
    const battleHeld = this.duelling || this.takingSomebody() !== null;
    const targets: [Shot, Shot] = battle
      ? [{ ...battle }, cue ?? this.secondary(dt)]
      /*
       * No battle: the upper half goes hunting for the army, and the lower one
       * runs its ordinary rotation.
       *
       * It used to alternate the two headquarters here, which meant that during
       * every lull — including the first several minutes of every match — the
       * bottom of the screen was a building. The rotation already knows how to
       * fall back to a base when there is genuinely nothing else, so the special
       * case was only ever making that outcome more likely.
       */
      : [this.peacePatrolShot(dt), cue ?? this.secondary(dt)];

    const lowerAfter = `${this.lastLowerMode}:${this.followId}`;
    if (this.held && lowerAfter !== before.key && before.sinceCut < MIN_SHOT_SECONDS
      && cue === null && !battleHeld) {
      // Too soon. Put the previous shot back, and every field the attempt moved.
      targets[1] = this.held;
      this.lastLowerMode = this.heldMode;
      this.followId = this.heldId;
      this.sinceCut = before.sinceCut;
      this.mode = before.mode;
      this.followLeft = before.followLeft;
      this.followLabel = before.followLabel;
      this.deadFor = before.deadFor;
    } else {
      this.held = targets[1];
      this.heldMode = this.lastLowerMode;
      this.heldId = this.followId;
    }

    for (let half = 0; half < 2; half++) {
      const eased = this.eased[half];
      const target = targets[half];
      /*
       * Slew rather than cut.
       *
       * A hard jump between two points on an isometric map reads as a glitch,
       * and on a vertical stream the viewer has no time to re-orient. Easing at
       * a fixed fraction per second is frame-rate independent — important here,
       * because the broadcast is the one view whose frame rate varies with how
       * many gifts are in flight.
       */
      const blend = 1 - Math.pow(EASE, dt);
      // A long jump is a genuine cut; so is a shot that asked to be one.
      const far = target.cut === true
        || Math.hypot(target.gx - eased.gx, target.gy - eased.gy) > 45;
      eased.gx = far ? target.gx : eased.gx + (target.gx - eased.gx) * blend;
      eased.gy = far ? target.gy : eased.gy + (target.gy - eased.gy) * blend;
      const wantElevation = target.elevation ?? 0;
      /*
       * Altitude is part of locating the subject, not a decorative camera
       * offset. Lagging it behind gx/gy makes an aircraft follow its ground
       * shadow every time it crosses a terrace, and made a capital-ship duel
       * spend several seconds below both hulls. Keep it exact while the planar
       * position retains the composed ease.
       */
      eased.elevation = wantElevation;
      eased.label = target.label;
      /*
       * The span eases too, and toward the standard framing when there is none.
       *
       * A zoom that snapped between the duel shot and the ordinary one would be
       * the most jarring cut on the broadcast — the whole picture changes scale
       * at once. Easing it on the same curve as the position means the camera
       * pulls back as the two ships close and settles forward again when one of
       * them dies, which is what a camera operator with a zoom ring does.
       */
      const wantSpan = target.span ?? 0;
      const heldSpan = eased.span ?? 0;
      eased.span = far ? wantSpan : heldSpan + (wantSpan - heldSpan) * blend;
      if (eased.span < 0.5) eased.span = 0;
    }

    return [this.eased[0], this.eased[1]];
  }
}
