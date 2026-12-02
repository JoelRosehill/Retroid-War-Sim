/**
 * Nobody stands still in a war.
 *
 * ## The problem this exists for
 *
 * A unit in this game can stop moving for reasons that are not decisions. A
 * path request that came back empty, a squad wedged against a lake shore, a
 * formation slot on the far side of a cliff, an operation whose objective died
 * while the order was still in flight — every one of them ends with a soldier
 * standing in a field, forever, doing nothing. They are rare individually and
 * they accumulate: over a long match both armies quietly fill up with men who
 * are technically alive, are counted in every strength readout, and will never
 * take another step.
 *
 * It is also the worst thing that can happen to the broadcast, because the
 * camera cannot tell the difference between a soldier holding a position and a
 * soldier who is stuck. It picks one at random, points at it for ten seconds,
 * and shows the audience a man standing in a field.
 *
 * ## The rule
 *
 * Every unit's position is checked every tick. If it has not moved for five
 * seconds, and it is not standing still for a *reason*, it is force-ordered at
 * the enemy headquarters. No exemption by unit type and no deference to what
 * its commander thinks it is doing: the order is overwritten.
 *
 * ## What counts as a reason
 *
 * Standing still is correct in a handful of cases and this must not break them:
 * a rifleman firing at something *it can actually reach*, a marksman on the
 * perch it chose, a medic kneeling over a casualty, an engineer building, a man
 * face-down bleeding out, anything shut down by an EMP, and anything that has
 * not finished arriving. Those hold their ground, and their clock does not run.
 *
 * The two qualifications are both mistakes this made first. A unit in the
 * attacking state whose target is forty tiles away is not shooting anything, it
 * is standing in a field aiming, which is the case this system exists for. And
 * a marksman whose whole tier is "take high ground and hold it" was measured
 * thirteen tiles in front of its own army after the watchdog decided it had
 * been idle too long.
 *
 * Four machines are exempt outright, by `Unit.selfDirected`: the mothership,
 * the colossus, the saucer and the command platform each run their own movement
 * state machine, and an order to march on the enemy base would break a UFO
 * mid-abduction. None of them uses the ground path service at all, so none of
 * them can be stuck in the way this watches for.
 *
 * ## An order alone is not enough, and that is most of this file
 *
 * The first version did only the above and did not work. Measured over six
 * minutes it issued 1,544 forced orders and the worst offender still stood in
 * the same square for five straight minutes. Three separate things were undoing
 * it, and each had to be answered:
 *
 *  · **Something was still commanding the unit.** A unit stops because an
 *    officer is holding it in a formation slot it cannot reach, or a wave ends
 *    and stands every member down — and that order is re-issued on the next
 *    tick. So a forced march takes a *lease*: for nine seconds the answer to
 *    every other move order, and to every attempt to stand the unit down, is
 *    no. See `Unit.forcedMarch`.
 *  · **There was no route.** `requestPath` tries twice and then correctly gives
 *    up, which leaves the unit holding a goal it will never reach. So after two
 *    seconds of not moving the unit is walked by hand: one step a tick toward
 *    the enemy base, along a bearing that turns until it finds an opening and
 *    then stays there. See `drift`.
 *  · **It had a route and was not walking it.** A dozen jeeps stacked on one
 *    square each hold a valid path and none of them can take a step. Whether a
 *    unit holds a path is not evidence about whether it is moving, so the
 *    hand-walk ignores it.
 *
 * With all three: worst case across three matches 14.3 seconds, and a spell of
 * ten seconds or more happens about once every four minutes of war.
 *
 * ## And when even that does not help
 *
 * Some are not confused, they are trapped — blasted onto water, or left on a
 * tile that stopped being passable when something was built on it. A unit that
 * has been ordered three times and still has not moved is picked up and put on
 * the nearest tile it is allowed to stand on. That is a teleport, so it is the
 * last resort: bounded to a few tiles, and only for a unit whose current ground
 * genuinely cannot be walked on.
 */
import type { TeamId } from '../core/Config';
import { UnitState, type SimEntity } from '../entities/SimEntity';
import type { Unit } from '../entities/Unit';
import type { World } from './World';

/** Seconds of not moving before the order is overridden. */
export const STALL_SECONDS = 5;
/**
 * Tiles a unit must cover to count as having moved.
 *
 * Not zero, and that matters. A unit shuffling inside its formation slot, or
 * oscillating a hundredth of a tile between two path nodes, is stuck in every
 * sense a viewer cares about — it is in the same place, it will be in the same
 * place in a minute, and an exact-equality test would call that movement and
 * let it stand there for the rest of the match.
 */
const MOVED = 0.35;
/**
 * Seconds before a unit that ignored one forced order is given another.
 *
 * The cooldown exists so a genuinely stuck unit does not issue a path request
 * every tick for the rest of the match. Together with the five seconds it takes
 * to notice and the two before the unit is walked by hand, it sets the worst
 * case a viewer can see: about eleven seconds from a unit stopping to a unit
 * being carried.
 */
const REORDER_EVERY = 4;
/**
 * Seconds a forced march outranks every other order. See `Unit.forcedMarch`.
 *
 * Longer than `REORDER_EVERY`, so the lease is still live when the watchdog
 * comes back round to a unit that has not moved — otherwise the unit spends
 * every fifth second back under the command of whatever stranded it.
 */
const MARCH_LEASE = 9;
/**
 * Seconds after a forced order before the unit is walked by hand.
 *
 * The order gets a fair chance first: a path request resolves within a tick or
 * two and a unit that can walk will have started. Two seconds later it has not,
 * and no number of further requests is going to produce a different answer.
 *
 * It was a *count* of orders rather than a timer, which meant the hand-walking
 * could not begin until the second order at nine seconds — and nine seconds of
 * a man standing in a field is exactly the thing this file exists to prevent.
 */
const DRIFT_AFTER = 2;
/**
 * How far the escape bearing turns each tick while a unit has nowhere to go.
 *
 * ## Why a turning bearing rather than a list of directions to try
 *
 * The obvious version is a fan: straight at the goal, then wider, then wider.
 * It has two failure modes and this file hit both. Stop the fan at ninety
 * degrees and a unit standing on the corner of four tiles with three of them
 * blocked has no legal step at all and stands there — measured at 1,524 ticks.
 * Open the fan past ninety and it steps backwards, finds the way forward clear
 * again next tick, steps back in, and repeats: it moves every tick for seventy
 * seconds and never goes anywhere.
 *
 * The difference between those is *memory*. A bearing that turns until it finds
 * an opening and then stays there is how anything gets out of a corner: keep
 * one hand on the wall and follow it. It is kept on the track rather than
 * recomputed, and it is not reset when the unit moves, so a unit that had to
 * back out of a pocket keeps backing out instead of walking straight into it
 * again.
 */
const BEARING_TURN = 0.7;
/** Bearings tried per tick before giving the unit up as walled in. */
const BEARING_TRIES = 10;

/** Forced orders that changed nothing before the unit is physically moved. */
const UNSTICK_AFTER = 3;
/** Tiles away the unstick will look for legal ground. */
const UNSTICK_REACH = 6;
/** Ticks between sweeps for tracks whose unit is gone. */
const SWEEP_EVERY = 600;

interface Track {
  gx: number;
  gy: number;
  /** Seconds since this unit last covered `MOVED` tiles. */
  still: number;
  /** Seconds until it may be ordered again. */
  cooldown: number;
  /** Forced orders it has been given without moving since. */
  orders: number;
  /** Seconds since the last forced order. */
  sinceOrder: number;
  /**
   * Radians the hand-walk is currently offset from "straight at the goal".
   *
   * Zero when the way ahead is clear. Deliberately survives the unit moving:
   * see `BEARING_TURN`.
   */
  bearing: number;
  /** Tick stamp, so tracks for dead units can be dropped. */
  seen: number;
}

export class Wayfinding {
  private readonly tracks = new Map<number, Track>();
  private tick = 0;

  /** Forced orders issued this match, for the readout and the probe. */
  forced = 0;
  /** Units physically moved off ground they could not stand on. */
  unstuck = 0;
  /** Units over the limit right now. */
  stalled = 0;
  /** Ticks spent walking a unit by hand because no route existed. */
  drifted = 0;

  update(dt: number, world: World): void {
    this.tick++;
    this.stalled = 0;

    for (const team of [0, 1] as TeamId[]) {
      for (const unit of world.unitsOf(team)) {
        if (!unit.alive) continue;
        this.watch(unit, dt, world);
        this.drift(unit, dt, world);
      }
    }

    /*
     * Tracks for units that no longer exist are swept rarely.
     *
     * A stale entry costs one small object and is never read again — the id is
     * never reissued — so this is housekeeping rather than correctness, and
     * doing it every tick would cost more than the leak it prevents.
     */
    if (this.tick % SWEEP_EVERY === 0) {
      for (const [id, track] of this.tracks) {
        if (track.seen !== this.tick) this.tracks.delete(id);
      }
    }
  }

  /** Forget everything. Called between matches. */
  clear(): void {
    this.tracks.clear();
    this.forced = 0;
    this.unstuck = 0;
    this.stalled = 0;
    this.drifted = 0;
  }

  private watch(unit: Unit, dt: number, world: World): void {
    /*
     * The machines that steer themselves are not watched at all.
     *
     * Not merely exempted from the order — not tracked, so a saucer that hovers
     * over one tile for a minute while it fills up never accumulates a clock
     * that would fire the instant it landed.
     */
    if (unit.selfDirected) return;

    let track = this.tracks.get(unit.id);
    if (!track) {
      this.tracks.set(unit.id, {
        gx: unit.gx, gy: unit.gy, still: 0, cooldown: 0, orders: 0,
        sinceOrder: 0, bearing: 0, seen: this.tick,
      });
      return;
    }
    track.seen = this.tick;
    track.cooldown = Math.max(0, track.cooldown - dt);
    track.sinceOrder += dt;

    if (Math.hypot(unit.gx - track.gx, unit.gy - track.gy) >= MOVED) {
      track.gx = unit.gx;
      track.gy = unit.gy;
      track.still = 0;
      /*
       * It moved, so whatever was wrong is over and the escalation resets with
       * it. Otherwise a unit that got stuck twice in one match would be
       * teleported on the second occasion for a count it earned ten minutes
       * earlier and had already walked off.
       */
      track.orders = 0;
      return;
    }

    if (this.busy(unit)) {
      // Standing still on purpose. The clock does not run, and the anchor moves
      // with it so that the moment it stops working it starts from zero rather
      // than from however long it stood there doing its job.
      track.still = 0;
      track.gx = unit.gx;
      track.gy = unit.gy;
      return;
    }

    track.still += dt;
    if (track.still < STALL_SECONDS) return;
    this.stalled++;
    if (track.cooldown > 0) return;

    track.cooldown = REORDER_EVERY;
    track.sinceOrder = 0;
    track.orders++;
    this.forced++;
    this.march(unit, world);

    if (track.orders >= UNSTICK_AFTER && this.unstick(unit, world)) {
      track.orders = 0;
      track.still = 0;
      track.gx = unit.gx;
      track.gy = unit.gy;
    }
  }

  /**
   * Walk a unit that has been ordered somewhere the pathfinder cannot reach.
   *
   * ## Why an order is not always enough
   *
   * `requestPath` gives up after trying twice — once strictly, once allowing
   * its own side's footprints — and then clears the goal and stands the unit
   * down. That is the right behaviour for the path service and it is the end of
   * the line for the unit: measured over six minutes of war, a rifleman, a
   * supply truck and nine jeeps spent between two and five minutes each holding
   * one square with no route and nothing left to ask.
   *
   * So when there is no route, the unit is walked directly instead: one step
   * per tick toward the enemy base, sliding along whichever axis is legal when
   * the diagonal is not. It is how a person walks around a lake, and it is only
   * ever reached by a unit that has already failed to be routed twice.
   *
   * Passability is still checked on every step. This makes stuck units move; it
   * does not let them walk on water.
   */
  private drift(unit: Unit, dt: number, world: World): void {
    if (unit.forcedMarch <= 0 || unit.selfDirected) return;
    const track = this.tracks.get(unit.id);
    if (!track || track.orders < 1 || track.sinceOrder < DRIFT_AFTER) return;
    /*
     * A route it cannot walk is not a route.
     *
     * This used to bail out whenever the unit had a path, on the reasoning that
     * a unit with somewhere to go does not need carrying. It does: measured on
     * one jeep, 2,185 ticks of holding a valid path it never took a step along
     * — pinned by the dozen other jeeps stacked on the same square. The stall
     * clock has already established that this unit is not moving, and whether
     * it holds a path it is not walking changes nothing about that.
     */
    if (this.busy(unit)) return;

    const dx = unit.moveGoalX - unit.gx;
    const dy = unit.moveGoalY - unit.gy;
    const away = Math.hypot(dx, dy);
    if (away < 1) return;

    /*
     * Its own speed, buffs and damage included, formation pace excluded.
     *
     * `maxSpeed` ignores the speed buff and the permanent damage a BLACKOUT
     * pulse does, so hand-walking at it quietly undid both for exactly the
     * units most likely to need hand-walking — a fried tank was rescued at the
     * speed of a healthy one. `travelSpeed` overcorrects the other way by
     * inheriting a column's pace, and a stranded unit is not in a column. See
     * `Unit.freeSpeed`. The floor stays, because a unit slowed to almost
     * nothing still has to get out of the hole.
     */
    const step = Math.max(0.4, unit.freeSpeed) * dt;
    /*
     * Legal by the strict rule, or legal because it is our own base.
     *
     * The second half is the exception `requestPath` grants on its second
     * attempt, and it is here for the same reason: units mass at a rally point
     * inside their own base, so the tiles around them are their own factory and
     * their own depot. A strict test alone says every direction is a wall and
     * the unit stands in the doorway of its own barracks for the rest of the
     * match — measured as 1,865 ticks of one jeep with nowhere legal to put a
     * foot, on completely open ground.
     *
     * Both are asked rather than only the relaxed one, because `NavGrid` treats
     * a tile occupied by *nobody's* structure as passable when it is given no
     * team and impassable when it is given one — `occupantTeam` is -1 there and
     * so is the "no exception" sentinel, so the two compare equal by accident.
     * Asking both ways is correct under either reading and costs one array
     * lookup. Measured as 1,567 ticks of a rifleman boxed in on ground the
     * strict test called open.
     */
    const can = (x: number, y: number) => world.nav.passable(x | 0, y | 0, unit.moveClass)
      || world.nav.passable(x | 0, y | 0, unit.moveClass, unit.team);

    /*
     * The hand alternates with the unit's id.
     *
     * Two men in the same corner otherwise turn the same way, shuffle into each
     * other and stay there. Taking it from the id costs nothing and means a
     * crowd disperses instead of queueing.
     */
    const hand = (unit.id & 1) === 0 ? 1 : -1;
    const heading = Math.atan2(dy, dx);
    const walk = (bend: number): boolean => {
      const a = heading + bend * hand;
      const tryX = unit.gx + Math.cos(a) * step;
      const tryY = unit.gy + Math.sin(a) * step;
      if (!can(tryX, tryY)) return false;
      unit.gx = tryX;
      unit.gy = tryY;
      return true;
    };

    let moved = false;
    // Straight at the goal, always tried first and always preferred: the moment
    // the way ahead opens the unit stops following the wall and goes.
    if (walk(0)) {
      track.bearing = 0;
      moved = true;
    } else {
      // Otherwise carry on along the bearing it was already following, turning
      // it further only when that is blocked too.
      for (let i = 0; i < BEARING_TRIES && !moved; i++) {
        if (walk(track.bearing)) moved = true;
        else track.bearing = (track.bearing + BEARING_TURN) % (Math.PI * 2);
      }
    }
    // Walled in on every bearing. Rare, and the escalation below covers it.
    if (!moved) return;
    unit.groundElevation = world.map.elevationAt(unit.gx | 0, unit.gy | 0);
    unit.facing = Math.atan2(dy, dx);
    this.drifted++;
  }

  /**
   * Is this unit standing still because standing still is the job?
   *
   * Read off state rather than off intent. A unit that *believes* it is
   * attacking but has no target and is not in the attacking state is exactly
   * the case this system exists to catch, and asking a unit what it thinks it
   * is doing would let it answer its way out of being fixed.
   */
  private busy(unit: Unit): boolean {
    // Shut down. It could not move if it wanted to, and it will move on its own
    // the moment the lockout ends. See FREEZE.
    if (unit.disabledFor > 0) return true;
    // Standing exactly where it means to stand. See `Unit.holdsGround`.
    if (unit.holdsGround) return true;
    // Face-down with a bleed-out clock running. See `World.tryDownInsteadOfDying`.
    if (unit.isDowned) return true;
    // Still arriving: held until its pod cracks or its summon light breaks.
    if (unit.age < unit.materialiseSeconds) return true;
    // Held inside a saucer's hold, which suspends rather than kills. See `Saucer`.
    if (!unit.visible) return true;
    /*
     * Firing, mending or building. All three are work done from a standstill.
     *
     * Range is part of the question, not a detail. A unit in the attacking
     * state whose target is out of reach is not shooting anything: it is
     * standing in a field aiming at something forty tiles away, which is
     * precisely the case this system exists for and the one an intent-based
     * test lets through.
     */
    if (unit.state === UnitState.Attacking && unit.target?.alive === true
      && (unit.inWeaponRange(unit.target, unit.def.weapon)
        || unit.inWeaponRange(unit.target, unit.def.weapon2 ?? null))) {
      return true;
    }
    return unit.state === UnitState.Repairing || unit.state === UnitState.Constructing;
  }

  /**
   * The order itself: go to the enemy headquarters.
   *
   * The enemy base rather than "somewhere else" or "back to your formation",
   * because the base is the one destination that always exists, is always worth
   * reaching, and is always the right answer for a unit with nothing else to
   * do. A stalled army marching on the enemy capital is a war; a stalled army
   * shuffling back into formation is the same bug one tile over.
   *
   * The headquarters *structure* is preferred over the map position while one
   * is standing, so the unit arrives with something to shoot rather than with a
   * coordinate.
   */
  private march(unit: Unit, world: World): void {
    // A unit that picks its own ground is walked to that ground. See `Unit.rescueGoal`.
    const own = unit.rescueGoal();
    if (own) {
      unit.forcedMarch = MARCH_LEASE;
      unit.orderMove(Math.round(own.gx), Math.round(own.gy), world, 2, true);
      return;
    }
    const enemy = world.enemyTeam(unit.team);
    const hq = this.headquarters(enemy, world);
    const at = hq ?? world.homePosition(enemy);
    /*
     * Forced, and leased.
     *
     * The order has to outrank whatever put the unit here or it is undone
     * before the unit takes a step — which is exactly what happened without
     * the lease. See `Unit.forcedMarch`.
     */
    unit.forcedMarch = MARCH_LEASE;
    unit.orderMove(Math.round(at.gx), Math.round(at.gy), world, 2, true);
    /*
     * Given the base as a target only when it has nothing better.
     *
     * A unit that is stuck *and* has a live enemy in front of it should keep
     * shooting that enemy while it walks; overwriting its target with a
     * building on the far side of the map would turn a fixed unit into a
     * passive one. The move order is the part that always applies.
     */
    if (hq && unit.target?.alive !== true) unit.focusTarget(hq);
  }

  /** The enemy's headquarters, or null if it has already fallen. */
  private headquarters(team: TeamId, world: World): SimEntity | null {
    for (const structure of world.structuresOf(team)) {
      if (!structure.alive) continue;
      if ((structure.def as { isHeadquarters?: boolean }).isHeadquarters === true) {
        return structure;
      }
    }
    return null;
  }

  /**
   * Pick a unit up and put it on ground it is allowed to stand on.
   *
   * Only for a unit whose current tile is genuinely impassable for its move
   * class — blasted into a river, or built over. A merely confused unit on
   * legal ground is never teleported however long it has been confused, because
   * the order is the right fix for that and a soldier flickering across the map
   * is worse than a soldier who is late.
   */
  private unstick(unit: Unit, world: World): boolean {
    const x = unit.gx | 0;
    const y = unit.gy | 0;
    if (world.nav.passable(x, y, unit.moveClass)) return false;
    const spot = world.nav.nearestPassable(x, y, unit.moveClass, UNSTICK_REACH);
    if (!spot) return false;
    unit.gx = spot.x + 0.5;
    unit.gy = spot.y + 0.5;
    unit.groundElevation = world.map.elevationAt(spot.x, spot.y);
    this.unstuck++;
    this.march(unit, world);
    return true;
  }
}
