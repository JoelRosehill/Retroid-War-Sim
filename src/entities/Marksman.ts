/**
 * The marksman: a unit that holds ground instead of taking it.
 *
 * Everything else on the field advances. The officer corps writes an operation,
 * fills it with whatever is standing free, and marches it at something. This
 * unit is the one exception in the roster, and it is an exception in three
 * separate places at once — which is why it is a class rather than a flag read
 * from four different systems:
 *
 *  · **It picks its own ground.** On arrival it looks for high ground behind the
 *    fighting and walks there. It is never offered to an operation; see the
 *    `overwatch` check in `OfficerCorps.assignUnits`.
 *  · **It holds.** Ordinary infantry closes the last stretch to a target it
 *    cannot quite reach, which is exactly the behaviour that turns a sniper into
 *    a rifleman. That override is removed here.
 *  · **It aims.** A shot is preceded by a visible aim window rather than leaving
 *    the barrel the instant a target crosses into range.
 *
 * ## What keeps it fair
 *
 * Nothing about it is defensive. Eighty health, no self-defence bonus, and a
 * position it will not abandon — anything that reaches it kills it, and the
 * whole design intent is that reaching it is the answer. It relocates only when
 * the war has moved so far that it can no longer see anything, never because
 * something is shooting at it.
 */
import { InfantryUnit } from './Infantry';
import { UnitState, type SimEntity } from './SimEntity';
import { EntityKind, type WeaponDef } from '../data/types';
import type { World } from '../systems/World';
import { MoveClass } from '../pathfinding/NavGrid';
import { dist2 } from '../core/MathUtils';

/**
 * Tiles behind *our own* line that a perch is looked for.
 *
 * Measured from our army, not theirs, and that distinction is the whole safety
 * of the unit. Anchoring it thirteen tiles from the enemy's centre of mass was
 * the obvious reading of "rear position" and was measured doing the opposite:
 * their mass advances, so the anchor advanced to meet it, and all three
 * marksmen in the probe were dead inside two minutes. Thirteen tiles behind our
 * own line moves *with* the line and stays behind it.
 *
 * Comfortably inside the eighteen-tile weapon, so it still covers the ground its
 * own side is standing on with five tiles to spare.
 */
const PERCH_STANDOFF = 13;
/** Half-width of the square of ground considered around that point, in tiles. */
const PERCH_SEARCH = 12;
/**
 * How far apart two marksmen's perches must be.
 *
 * A combo sends several at once and they all solve the same problem from the
 * same starting point, so without this they stack on one tile and the crossfire
 * the unit exists to create is a clump instead.
 */
const PERCH_SPACING = 9;
/**
 * How much a tile's elevation is worth against being near the ideal standoff.
 *
 * High enough that the marksman will walk a few tiles out of its way for a
 * ridge, low enough that it will not cross the map for one. "Takes the high
 * ground" has to be true and also has to happen before the battle moves.
 */
const ELEVATION_WEIGHT = 3.5;
/** Seconds between checks that the perch is still worth standing on. */
const PERCH_REVIEW = 6;
/** Tiles of slack before the marksman counts as standing on its perch. */
const PERCH_ARRIVED = 1.4;

/**
 * Seconds spent settling the crosshair before the shot.
 *
 * The whole reason the unit reads as surgical rather than as a rifle with big
 * numbers. It is also the only window in which the sightline is on screen, so
 * it has to survive a viewer glancing down at chat and back — under about half a
 * second nobody sees it happen at all.
 */
export const AIM_SECONDS = 0.9;

/** Targets worth breaking off a shot for, most valuable first. */
const PRIORITY_IDS: Readonly<Record<string, number>> = {
  giftSniper: 3.4,
  sniper: 3.2,
  fieldMedic: 3,
  medic: 2.8,
  engineer: 2.4,
  droneOperator: 2.2,
  commando: 2,
  plasmaTrooper: 1.9,
  antiTank: 1.8,
  heavyGunner: 1.5,
};

export class MarksmanUnit extends InfantryUnit {
  /** Tile it has chosen to fight from; -1 until one is found. */
  private perchX = -1;
  private perchY = -1;
  private perchReview = 0;
  /** Seconds of aim left before the shot breaks. */
  private aimTimer = 0;
  private aimingAt: SimEntity | null = null;

  // --- Ground ----------------------------------------------------------------

  /**
   * Walk to the perch, then stop and stay stopped.
   *
   * Deliberately does not call `super.updateMovement`: the inherited behaviour
   * closes the last stretch toward a target it cannot reach, and a sniper that
   * walks toward what it is shooting at is a rifleman with a longer gun.
   */
  protected override updateMovement(dt: number, world: World): void {
    this.perchReview -= dt;
    if (this.perchX < 0 || this.perchReview <= 0) {
      this.perchReview = PERCH_REVIEW;
      if (this.perchX < 0 || !this.perchStillWorks(world)) this.choosePerch(world);
    }

    const moving = this.followPath(dt, world, this.travelSpeed);
    if (moving) return;

    this.vx = 0;
    this.vy = 0;
    if (this.state === UnitState.Moving) this.state = UnitState.Idle;

    // Close the gap to the perch itself — the one thing worth walking for.
    if (this.perchX >= 0 && !this.atPerch() && !this.pathPending && this.repathTimer <= 0) {
      this.repathTimer = 1.3;
      this.moveGoalX = this.perchX + 0.5;
      this.moveGoalY = this.perchY + 0.5;
      this.hasMoveGoal = true;
      this.requestPath(world, 1);
    }

    /*
     * Separation, but weak.
     *
     * Two marksmen that happen to settle near each other should ease apart
     * rather than shove — a hard push moves one off the ground it chose, and the
     * ground is the whole unit.
     */
    this.applySeparation(dt, world, 0.7, 0.7);
  }

  /**
   * Put this marksman straight onto its ground, without walking there.
   *
   * Called once by the gift pipeline instead of letting it march out of the drop
   * zone, and it is the whole of "takes the high ground" as a piece of staging:
   * a viewer sends a sniper and it is *already* on the ridge, rather than
   * appearing with the infantry and trudging off for twenty seconds while the
   * camera watches somebody else. The insertion glint is what says it got there.
   *
   * @returns whether a perch was found. False leaves the unit where it landed,
   *   which is survivable — it will walk to one on its first movement tick.
   */
  insert(world: World): boolean {
    this.choosePerch(world);
    if (this.perchX < 0) return false;

    const legal = world.nav.nearestPassable(this.perchX, this.perchY, MoveClass.Ground, 3);
    if (!legal) return false;

    this.perchX = legal.x;
    this.perchY = legal.y;
    this.gx = legal.x + 0.5;
    this.gy = legal.y + 0.5;
    this.stanceX = this.gx;
    this.stanceY = this.gy;
    this.groundElevation = world.map.elevationAt(legal.x, legal.y);
    this.syncView();
    world.effects.spawnMarksmanHit(this.gx, this.gy, this.groundElevation + 0.55);
    return true;
  }

  /**
   * On its ground, and staying there. See `Unit.holdsGround`.
   *
   * Only once it has actually arrived: a marksman still walking to its perch is
   * an ordinary unit under way, and if *that* gets stuck it should be marched
   * like anything else.
   */
  override get holdsGround(): boolean { return this.perchX >= 0 && this.atPerch(); }

  /** Stalled on the way to its perch: the perch, never the enemy. */
  override rescueGoal(): { gx: number; gy: number } | null {
    return this.perchX >= 0 ? { gx: this.perchX + 0.5, gy: this.perchY + 0.5 } : null;
  }

  /**
   * Ordinary move orders are refused: a marksman picks its own ground.
   *
   * The officer corps already left marksmen out of its plans, but the base
   * commander did not. Measured over two minutes of one match, it sent three
   * marksmen 176 orders to escort capture parties, 31 recalls to base and 19
   * "go and be useful" orders — and every one that arrived walked a sniper off
   * its ridge and toward the fighting. They used to fail on any long route,
   * which hid it; once long routes started succeeding, the marksmen started
   * ending up in front of their own army.
   *
   * A forced order is still obeyed. Only the stall watchdog gives one, and for
   * a marksman it points at the perch — see `rescueGoal`.
   */
  override orderMove(gx: number, gy: number, world: World, priority = 1, forced = false): void {
    if (!forced) return;
    super.orderMove(gx, gy, world, priority, forced);
  }

  private atPerch(): boolean {
    return dist2(this.gx, this.gy, this.perchX + 0.5, this.perchY + 0.5)
      <= PERCH_ARRIVED * PERCH_ARRIVED;
  }

  /** Still on our side of the war, and still able to see any of it? */
  private perchStillWorks(world: World): boolean {
    const enemy = world.enemyTeam(this.team);
    const theirs = world.centreOfMass(enemy);
    if (!theirs) return true;
    const reach = (this.def.weapon?.range ?? 0) + PERCH_STANDOFF;
    if (dist2(this.perchX, this.perchY, theirs.gx, theirs.gy) > reach * reach) return false;
    /*
     * And still behind our own line.
     *
     * `choosePerch` refuses any tile nearer the enemy than our line, but only at
     * the moment it chooses. A line that then falls back walks past a marksman
     * that stays put, and the perch that was safely in the rear is now in
     * front of the army it covers. Re-asked at every review, so the marksman
     * withdraws with its own side rather than holding a position it no longer
     * has any business in.
     */
    const ours = world.centreOfMass(this.team);
    if (!ours) return true;
    const line = Math.hypot(ours.gx - theirs.gx, ours.gy - theirs.gy);
    return Math.hypot(this.perchX - theirs.gx, this.perchY - theirs.gy) >= line;
  }

  /**
   * Find the highest unclaimed ground a sensible distance behind the fighting.
   *
   * Rings outward from the ideal standoff point rather than sampling randomly,
   * so the answer is stable frame to frame and two marksmen arriving together
   * do not race to the same tile — the spoke phase is offset per unit id, and
   * anything within `PERCH_SPACING` of another marksman's perch is refused
   * outright.
   */
  private choosePerch(world: World): void {
    const enemy = world.enemyTeam(this.team);
    const home = world.homePosition(this.team);
    const theirs = world.centreOfMass(enemy) ?? world.homePosition(enemy);
    const ours = world.centreOfMass(this.team) ?? home;

    /*
     * Back from our own line *toward our own headquarters*.
     *
     * Not simply "away from their army", which is the obvious reading and is
     * wrong in the one situation that matters. Once an enemy push is deep in our
     * half, their centre of mass is behind ours, so stepping away from it steps
     * toward their base — and the probe caught exactly that: a marksman
     * twenty-three tiles in *front* of the army it was supposed to be covering.
     * Our own base is the only direction that is reliably the rear.
     *
     * Falls back to the axis between the headquarters when our line is standing
     * on its own base and there is no "back" to speak of.
     */
    let dx = home.gx - ours.gx;
    let dy = home.gy - ours.gy;
    if (Math.hypot(dx, dy) < 1) { dx = home.gx - theirs.gx; dy = home.gy - theirs.gy; }
    const away = Math.hypot(dx, dy) || 1;
    const ax = Math.round(ours.gx + (dx / away) * PERCH_STANDOFF);
    const ay = Math.round(ours.gy + (dy / away) * PERCH_STANDOFF);

    /*
     * No candidate may sit closer to the enemy than our own line does.
     *
     * The anchor points the search at the rear; this is what actually *keeps* it
     * there. Without it a tall ridge on the enemy side of the search box wins on
     * elevation and puts the marksman in front of the army it is covering — the
     * exact failure the anchor fix was chasing, arriving by a different route.
     */
    const lineStandoff = Math.hypot(ours.gx - theirs.gx, ours.gy - theirs.gy);

    let bestX = -1;
    let bestY = -1;
    let bestScore = -Infinity;

    /*
     * Every tile in the box, not a ring of samples.
     *
     * This sampled twelve spokes on each of seven rings, which is eighty-four
     * points spread over five hundred tiles — and it perched on elevation 0 with
     * higher ground two tiles away that no spoke happened to land on. A dense
     * scan is six hundred array reads, once, for a unit that arrives a handful
     * of times a match. There was never anything here worth sampling to save.
     */
    for (let y = ay - PERCH_SEARCH; y <= ay + PERCH_SEARCH; y++) {
      for (let x = ax - PERCH_SEARCH; x <= ax + PERCH_SEARCH; x++) {
        if (!world.nav.passable(x, y, MoveClass.Ground)) continue;
        if (this.perchTaken(world, x, y)) continue;

        // Distance from the ideal standoff, so height is traded against how far
        // out of position taking it would put the marksman.
        const drift = Math.hypot(x - ax, y - ay);
        if (drift > PERCH_SEARCH) continue;
        if (Math.hypot(x - theirs.gx, y - theirs.gy) < lineStandoff) continue;
        const score = world.map.elevationAt(x, y) * ELEVATION_WEIGHT - drift;
        if (score > bestScore) { bestScore = score; bestX = x; bestY = y; }
      }
    }

    if (bestX < 0) return;
    this.perchX = bestX;
    this.perchY = bestY;
    // The stance point is what the inherited targeting re-acquires around, so it
    // has to move with the perch rather than stay where the unit landed.
    this.stanceX = bestX + 0.5;
    this.stanceY = bestY + 0.5;
  }

  private perchTaken(world: World, x: number, y: number): boolean {
    for (const other of world.unitsOf(this.team)) {
      if (other === this || !other.alive) continue;
      if (!(other instanceof MarksmanUnit) || other.perchX < 0) continue;
      if (dist2(other.perchX, other.perchY, x, y) < PERCH_SPACING * PERCH_SPACING) return true;
    }
    return false;
  }

  // --- Targeting -------------------------------------------------------------

  /**
   * Shoot what is worth shooting, not what is closest.
   *
   * The general targeting system scores on distance and category, which is right
   * for a rifleman firing four rounds a second and wrong for something that gets
   * one shot every four and a half. A marksman that spends its shot on the
   * nearest body while a medic keeps the whole line standing has wasted the gift.
   *
   * Runs on top of the inherited pass rather than replacing it, so if nothing
   * worth choosing is in range the unit still behaves like everything else.
   */
  protected override updateTargeting(dt: number, world: World): void {
    super.updateTargeting(dt, world);

    const weapon = this.def.weapon;
    if (!weapon) return;

    let best: SimEntity | null = null;
    let bestScore = this.target ? this.shotValue(this.target, weapon) : 0;

    world.unitHash.query(this.gx, this.gy, weapon.range, (candidate) => {
      if (candidate.team === this.team || !candidate.alive) return;
      if (!this.inWeaponRange(candidate, weapon)) return;
      const score = this.shotValue(candidate, weapon);
      // Strictly better, so a tie never makes the unit swap mid-aim.
      if (score > bestScore) { bestScore = score; best = candidate; }
    });

    if (best) this.target = best;
  }

  /** How much this marksman's one shot is worth spending on a given target. */
  private shotValue(candidate: SimEntity, weapon: WeaponDef): number {
    if (candidate.isStructure) return 0.2;
    const named = PRIORITY_IDS[candidate.def.id];
    if (named !== undefined) return named;
    /*
     * Vehicles rank below every named foot target on purpose.
     *
     * The rifle takes 18% against heavy armour, so a marksman that preferred the
     * nearest tank would spend its whole match failing to kill it while the
     * infantry it *does* one-shot walked past underneath. Armour is what it
     * shoots when there is nothing better in the glass.
     */
    if (candidate.def.kind === EntityKind.Vehicle) return 0.9;
    if (candidate.def.kind === EntityKind.Aircraft) return 0;
    // A wounded body still costs a whole shot; finishing one is worth a little.
    return 1 + (candidate.healthFraction < 0.4 ? 0.15 : 0)
      + (weapon.damage >= candidate.hp ? 0.1 : 0);
  }

  // --- The shot --------------------------------------------------------------

  /**
   * Settle, hold, then one round.
   *
   * Fully replaces the inherited weapon service: there is no burst, no secondary
   * and no firing on the tick a target appears. `aimProgress` is a rendering
   * signal only — the sightline overlay reads it, and the replicating pages
   * derive their own copy from the same weapon cadence.
   */
  protected override updateWeapons(dt: number, world: World): void {
    const weapon = this.def.weapon;
    const target = this.target;

    if (!weapon || !target || !target.alive || !this.canEngage(target, weapon)) {
      this.aimTimer = 0;
      this.aimingAt = null;
      this.aimProgress = 0;
      return;
    }

    if (this.cooldown > 0) {
      this.aimProgress = 0;
      return;
    }

    // Switching target restarts the aim. Half a settled crosshair is worth
    // nothing, and a marksman that swings onto a new man and fires instantly is
    // the thing this window exists to prevent.
    if (this.aimingAt !== target) {
      this.aimingAt = target;
      this.aimTimer = AIM_SECONDS;
    }

    this.faceTarget(target);
    this.aimTimer -= dt;
    this.aimProgress = Math.max(0, Math.min(1, 1 - this.aimTimer / AIM_SECONDS));
    if (this.aimTimer > 0) return;

    world.combat.fire(this, weapon, target, 0);
    this.onWeaponFired(0);
    world.effects.spawnMarksmanHit(target.centreX, target.centreY, target.z + 0.45);
    this.cooldown = weapon.cooldown / world.buffs.fireRate(this.team);
    this.state = UnitState.Attacking;
    this.aimingAt = null;
    this.aimProgress = 0;
  }
}
