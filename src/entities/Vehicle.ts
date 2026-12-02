/**
 * Ground vehicles: acceleration, braking and a turning radius.
 *
 * A vehicle only accelerates along its current heading, so it must rotate
 * before it can pursue — that constraint is what makes tanks read as heavy and
 * makes flanking meaningful. Hovercraft override the move class to ignore
 * water.
 */
import { Unit } from './Unit';
import { UnitState, type SimEntity } from './SimEntity';
import { MoveClass } from '../pathfinding/NavGrid';
import type { World } from '../systems/World';
import type { TeamId } from '../core/Config';
import type { VehicleDef, WeaponDef } from '../data/types';
import type { UnitSprites } from '../render/SpriteLibrary';
import { angleDelta, clamp, dist, turnToward } from '../core/MathUtils';
import { DamageType } from '../data/types';
import { HeroKind } from '../systems/Heroes';

/**
 * Radians per second a turret swings through to bring a target into its sights.
 *
 * Slower than the eight facings the turret is actually drawn in can show, which
 * is the point: a turret that snapped to its target was indistinguishable from
 * a hull-mounted gun, and the traverse is most of what says the thing on top
 * moves separately from the thing underneath.
 */
const TURRET_TRAVERSE = 2.2;
/**
 * How far off the mark the gun may be and still fire, in radians.
 *
 * Roughly the width of one drawn facing. Tighter than this and a tank tracking
 * something that circles it never gets a shot away; looser and the traverse is
 * decorative, because it would fire before it finished swinging.
 */
const LAID_ON = 0.38;
/** Seconds a fired gun takes to run back out after recoiling. */
const RECOIL_RECOVERY = 0.28;
/** Pixels the barrel kicks back on firing, at full recoil. */
const RECOIL_THROW = 3;
/** A named Golden Tank gets a little more theatre, never a faster weapon. */
const GOLDEN_RECOIL_THROW = 4;
/** Short, presentation-only crown/turret beat used by the deployment sequence. */
const HERO_SALUTE_SECONDS = 0.72;
const HERO_SALUTE_LIFT = 3;
const HERO_SALUTE_TILT = 0.045;

/** Health fractions at which a vehicle starts showing that it is losing. */
const SMOKE_AT = 0.6;
const BURNING_AT = 0.3;
/** Seconds between damage puffs at each state. */
const SMOKE_INTERVAL = 0.55;
const BURNING_INTERVAL = 0.28;

/**
 * Damage a shove does, before armour class.
 *
 * Survivable — four of them for a rifleman at full health. Being knocked down by
 * a tank should be a bad afternoon, not a death sentence; the death sentence is
 * `flatten`, and it belongs to the chassis heavy enough to earn it.
 */
const SHOVE_DAMAGE = 26;
/**
 * Tiles a shoved soldier is thrown clear.
 *
 * Has to exceed the hull radius with room to spare, or the shove puts him back
 * under the tracks and the next quarter-second shoves him again — measured
 * killing a rifleman in three seconds of driving, which is a flatten with extra
 * steps. Cleared properly, one encounter costs him a quarter of his health.
 */
const SHOVE_DISTANCE = 1.6;

/**
 * Tiles a walker covers between footfalls.
 *
 * Tuned against the mech's 2.0 tiles a second: a step roughly every two thirds
 * of a second at full pace, which reads as deliberate rather than as scurrying.
 */
const STRIDE_TILES = 1.35;
/**
 * Camera nudge per step.
 *
 * Small on purpose, and routed through the ordinary impact reporting so it falls
 * off with distance and coalesces with everything else shaking the frame — four
 * walkers must not add up to an unwatchable picture.
 */
const FOOTFALL_SHAKE = 1.1;

export class VehicleUnit extends Unit {
  declare readonly def: VehicleDef;
  /** Current forward speed in tiles/second. */
  private speed = 0;
  private dustTimer = 0;
  private crushTimer = 0;
  /** Where the gun is being pointed, as opposed to where it currently points. */
  private turretGoal = 0;
  /** 1 the instant a round leaves the barrel, decaying to 0. Rendering only. */
  private recoil = 0;
  private smokeTimer = 0;
  /** Distance walked since the last foot planted, in tiles. See `serviceStride`. */
  private strideCarry = 0;
  /** Which foot is next. Alternated so the stride reads as walking, not hopping. */
  private footIndex = 0;
  /** Unit age at the last requested salute; no simulation timer is serviced. */
  private heroSaluteStartedAt = -Infinity;

  constructor(def: VehicleDef, team: TeamId, gx: number, gy: number, sprites: UnitSprites) {
    super(def, team, gx, gy, sprites);
    this.facing = Math.PI / 2;
    this.turretFacing = this.facing;
    this.turretGoal = this.facing;
  }

  override get moveClass(): MoveClass {
    return this.def.amphibious ? MoveClass.Amphibious : MoveClass.Ground;
  }
  override get maxSpeed(): number { return this.def.speed; }
  override get hitRadius(): number { return this.def.radius; }
  /** Tracks and heavy wheels: an order of magnitude more than a boot. */
  override get groundWear(): number { return 10; }
  /** And the tread marks that go with them, visible from the first pass. */
  override get trackWear(): number { return 10; }
  /**
   * A vehicle wears its name on the hull, not under it.
   *
   * The base class assumes a figure whose pivot is roughly its middle; a chassis
   * pivots at the ground, so eight pixels up landed the plate at the tracks.
   * Measured against the hull's own height instead, which is the only number
   * that knows how tall this particular machine is.
   */
  protected override get stencilLift(): number {
    return this.def.visual.height + 4;
  }

  protected override get turretElevation(): number { return this.def.visual.height + 2; }

  /**
   * Play a brief turret/crown beat without moving the simulated gun bearing.
   * Safe to call on both an authoritative unit and a snapshot replica.
   */
  playHeroSalute(): void {
    this.heroSaluteStartedAt = this.age;
  }

  protected override updateMovement(dt: number, world: World): void {
    /*
     * Before anything about where the hull is going.
     *
     * The turret has to finish traversing before `updateWeapons` asks whether
     * the gun is laid, and the base class runs movement first and weapons
     * second — so this is the point in the tick where the answer is current.
     */
    this.serviceTurret(dt);
    this.serviceDamage(dt, world);
    if (this.def.visual.locomotion === 'leg') this.serviceStride(dt, world);

    const waypoint = this.currentWaypoint(world);

    if (!waypoint) {
      // Brake to a stop and hold.
      this.speed = Math.max(0, this.speed - this.def.brake * dt);
      this.advance(dt, world);
      if (this.speed <= 0.01 && this.state === UnitState.Moving) this.state = UnitState.Idle;
      this.maybeRepathToTarget(world);
      /*
       * And if it was simply told to go somewhere, ask for a new path.
       *
       * This branch used to end at `maybeRepathToTarget`, which returns
       * immediately when there is nothing to shoot — so a tank sent across the
       * map whose path ran out short of the objective braked, held its move
       * goal, and stood there for the rest of the match. Infantry never showed
       * it because they route through `followPath`, which has always recovered.
       *
       * Skipped while the vehicle is actually shooting something in range: that
       * is a firefight, and dragging it back onto an old waypoint would pull it
       * off a target it is already engaging.
       */
      const engaging = this.target?.alive === true && this.def.weapon
        && this.inWeaponRange(this.target, this.def.weapon);
      if (!engaging) this.resumeMoveGoal(world);
      return;
    }

    const dx = waypoint.x - this.gx;
    const dy = waypoint.y - this.gy;
    const distance = Math.hypot(dx, dy);
    if (distance < 0.3) {
      this.pathIndex++;
      return;
    }

    // Screen-space heading toward the waypoint.
    const desired = Math.atan2(dx + dy, dx - dy);
    const turn = this.def.turnRate * dt;
    this.facing = turnToward(this.facing, desired, turn);

    // Only accelerate once roughly pointed the right way.
    const alignment = Math.abs(angleDelta(this.facing, desired));
    const terrain = world.map.speedFactorAt(this.gx | 0, this.gy | 0) || 1;
    // `travelSpeed`, not the chassis maximum: a vehicle marching with a
    // formation is held to the formation's pace.
    const top = this.travelSpeed;
    const targetSpeed = alignment > 1.1 ? top * 0.22 : top * terrain;

    // Slow down for the final waypoint so the vehicle settles rather than skids.
    const remaining = this.pathIndex >= this.path.length - 1 ? distance : Infinity;
    const brakeSpeed = Math.sqrt(Math.max(0, 2 * this.def.brake * remaining));

    const cap = Math.min(targetSpeed, brakeSpeed);
    this.speed = this.speed < cap
      ? Math.min(cap, this.speed + this.def.accel * dt)
      : Math.max(cap, this.speed - this.def.brake * dt);

    this.advance(dt, world);
    this.state = UnitState.Moving;

    this.dustTimer -= dt;
    if (this.speed > this.def.speed * 0.4 && this.dustTimer <= 0) {
      this.dustTimer = 0.18;
      world.effects.spawnDust(this.gx, this.gy, this.groundElevation);
    }

    this.runDownInfantry(dt, world);
  }

  /**
   * Swing the gun toward whatever is being tracked, and let the recoil out.
   *
   * Runs whether or not the hull is moving, which is the whole point of a
   * turret: a tank crossing open ground with its gun already on the treeline is
   * doing something a hull-mounted weapon cannot.
   */
  private serviceTurret(dt: number): void {
    const target = this.target;
    if (target?.alive === true) {
      this.turretGoal = Math.atan2(
        (target.centreX + target.centreY) - (this.gx + this.gy),
        (target.centreX - target.centreY) - (this.gx - this.gy),
      );
    } else if (this.speed > 0.05) {
      // Nothing to track: the gun settles forward over the front plate, which is
      // how a column reads as travelling rather than as hunting.
      this.turretGoal = this.facing;
    }
    this.turretFacing = turnToward(this.turretFacing, this.turretGoal, TURRET_TRAVERSE * dt);
    if (this.recoil > 0) this.recoil = Math.max(0, this.recoil - dt / RECOIL_RECOVERY);
  }

  /**
   * Smoke, once it is losing.
   *
   * Two thresholds and two rates rather than a continuous ramp — see
   * `spawnDamageSmoke`. A wounded vehicle is worth reading from across the map,
   * because it is the thing an opponent should be pushing to finish and the
   * thing its own side should be pulling back.
   */
  private serviceDamage(dt: number, world: World): void {
    const health = this.healthFraction;
    if (health > SMOKE_AT) return;

    const critical = health <= BURNING_AT;
    this.smokeTimer -= dt;
    if (this.smokeTimer > 0) return;
    this.smokeTimer = critical ? BURNING_INTERVAL : SMOKE_INTERVAL;
    world.effects.spawnDamageSmoke(
      this.gx, this.gy, this.groundElevation + this.def.visual.height * 0.03, critical,
    );
  }

  /**
   * Vehicles do not simply stop existing; they burn down.
   *
   * The base explosion is raised by `notifyDestroyed` inside `super`, and the
   * cook-off is staged on top of it — ammunition going up in ones and twos with
   * the turret in the air over it. It is the most watchable half-second armour
   * produces, and a twenty-coin gift that ends in one deserves it.
   */
  protected override onDestroyed(world: World, killer: SimEntity | null): void {
    super.onDestroyed(world, killer);
    // The gift-only Colossus owns a ten-frame reactor collapse and then sets as
    // its matching statue. Let its subclass play that death; layering the
    // ordinary walker's topple over it produces two bodies falling at once.
    if (this.def.colossus === true || this.def.roadTitan === true) return;
    /*
     * A walker goes over; it does not brew up where it stands.
     *
     * The cook-off is right for a tank — the spectacle is the fire. A machine
     * with height loses the height, and that is the shot worth having, so the
     * two deaths are deliberately different rather than the same effect scaled.
     */
    if (this.def.visual.locomotion === 'leg') {
      world.effects.spawnTopple(
        this.centreX, this.centreY, this.z + this.groundElevation, this.facing,
      );
      world.camera.reportImpact(this.centreX, this.centreY, 11);
      return;
    }
    world.effects.spawnCookOff(
      this.centreX, this.centreY, this.z + this.groundElevation,
      this.hero?.kind === HeroKind.GoldenTank,
    );
  }

  /**
   * A walker plants a foot every so many tiles, and the ground notices.
   *
   * Driven by distance covered rather than by a timer, so a mech slowed by
   * terrain or by a formation's pace takes *fewer* steps rather than the same
   * number of shorter ones — which is what stops the stride sliding when it is
   * limping. A limp is exactly what a damaged walker should have, and it comes
   * out of this for free: less speed, fewer footfalls, longer between thumps.
   *
   * The camera nudge is small and falls off with distance through the usual
   * impact reporting, so four walkers on the far side of the map cannot shake a
   * shot of something else to pieces.
   */
  private serviceStride(dt: number, world: World): void {
    if (this.speed <= 0.05) return;
    this.strideCarry += this.speed * dt;
    if (this.strideCarry < STRIDE_TILES) return;
    this.strideCarry -= STRIDE_TILES;

    // Alternating feet, offset either side of the hull's line of travel.
    const side = (this.footIndex++ & 1) === 0 ? 1 : -1;
    const ox = -Math.sin(this.facing) * this.def.radius * 0.7 * side;
    const oy = Math.cos(this.facing) * this.def.radius * 0.7 * side;

    world.effects.spawnFootfall(this.gx + ox, this.gy + oy, this.groundElevation);
    world.camera.reportImpact(this.gx, this.gy, FOOTFALL_SHAKE);
  }

  /** Integrate along the hull's heading and reject illegal tiles. */
  private advance(dt: number, world: World): void {
    if (this.speed <= 0) { this.vx = 0; this.vy = 0; return; }

    const beforeX = this.gx;
    const beforeY = this.gy;

    // Convert the screen-space heading back into grid deltas.
    const sx = Math.cos(this.facing);
    const sy = Math.sin(this.facing);
    const gxDir = (sx + sy) * 0.5;
    const gyDir = (sy - sx) * 0.5;
    const inv = 1 / (Math.hypot(gxDir, gyDir) || 1);

    this.vx = gxDir * inv * this.speed;
    this.vy = gyDir * inv * this.speed;

    const nx = this.gx + this.vx * dt;
    const ny = this.gy + this.vy * dt;

    // A vehicle that was routed through its own base has to be able to drive
    // through it too, or the path it was given is one it cannot follow.
    const through = this.phasing ? this.team : -1;
    if (world.nav.passable(nx | 0, this.gy | 0, this.moveClass, through)) this.gx = nx;
    else this.speed *= 0.5;
    if (world.nav.passable(this.gx | 0, ny | 0, this.moveClass, through)) this.gy = ny;
    else this.speed *= 0.5;

    this.gx = clamp(this.gx, 0.5, world.map.size - 1.5);
    this.gy = clamp(this.gy, 0.5, world.map.size - 1.5);

    /*
     * Vehicles normally have one hull frame, so their movement never advanced
     * Unit.walkPhase. That became visible when the Colossus received three real
     * gait poses: all three were baked, but the selector stayed on frame zero
     * forever. Drive the phase from distance actually covered, not requested
     * speed, so a legged chassis blocked by a cliff plants its feet instead of
     * moonwalking in place.
     */
    if (this.def.visual.locomotion === 'leg') {
      this.walkPhase += Math.hypot(this.gx - beforeX, this.gy - beforeY);
    }
  }

  private currentWaypoint(world: World): { x: number; y: number } | null {
    if (this.pathIndex >= this.path.length) return null;
    const size = world.map.size;
    const idx = this.path[this.pathIndex];
    return { x: (idx % size) + 0.5, y: ((idx / size) | 0) + 0.5 };
  }

  private maybeRepathToTarget(world: World): void {
    if (!this.target || !this.def.weapon) return;
    if (this.inWeaponRange(this.target, this.def.weapon)) return;
    if (this.pathPending || this.repathTimer > 0) return;
    this.repathTimer = 1.3;
    this.moveGoalX = this.target.centreX;
    this.moveGoalY = this.target.centreY;
    this.hasMoveGoal = true;
    this.requestPath(world, 2);
  }

  /**
   * What happens to infantry standing where this vehicle wants to be.
   *
   * Two behaviours behind one call, chosen by the chassis: see
   * `VehicleDef.crush`. Both need real speed behind them — a tank edging into
   * somebody does nothing, which is why the check is against a fraction of top
   * speed rather than against contact alone.
   */
  private runDownInfantry(dt: number, world: World): void {
    const mode = this.def.crush;
    if (!mode) return;
    this.crushTimer -= dt;
    if (this.crushTimer > 0 || this.speed < this.def.speed * 0.35) return;
    this.crushTimer = 0.25;

    world.unitHash.query(this.gx, this.gy, this.def.radius + 0.3, (other) => {
      if (other.team === this.team || !other.alive) return;
      if (other.def.kind !== 0 /* Infantry */) return;
      if (dist(this.gx, this.gy, other.gx, other.gy) > this.def.radius + 0.25) return;

      if (mode === 'flatten') {
        /*
         * Recorded as a shot, because it kills like one.
         *
         * There is no round and no line to draw, which the replay's trajectory
         * renderer handles by stamping a footfall marker and an arrow from the
         * hull to the body instead. Without the recording this death would be
         * one of the unexplained ones the replay is now required to refuse.
         */
        const shot = world.shots.instant(
          this, 'TRACKS', 'crush', 0,
          this.centreX, this.centreY, this.z + this.groundElevation,
          other.centreX, other.centreY, other.z + other.groundElevation,
        );
        world.shots.begin(shot);
        other.takeDamage(9999, DamageType.Explosive, world, this);
        world.shots.end();
        world.effects.spawnCrush(other.gx, other.gy, other.groundElevation);
        return;
      }

      /*
       * A shove: shouldered *sideways*, out of the vehicle's path.
       *
       * Pushing him radially away from the hull is the obvious implementation
       * and it bulldozes: a soldier standing directly in front is pushed
       * directly forward, stays in front, and is shoved again every quarter
       * second until he dies — measured killing a rifleman in three seconds,
       * which is a flatten wearing a different name. Perpendicular to the
       * direction of travel, on whichever side he is already closer to, clears
       * him properly in one contact.
       *
       * The displacement is checked against the nav grid before it is applied,
       * because shoving somebody into a cliff or a lake puts him where every
       * path request from him fails — the stuck-in-geometry case that `unstick`
       * exists to rescue, arriving here by our own hand.
       */
      const travel = Math.hypot(this.vx, this.vy) || 1;
      const dirX = this.vx / travel;
      const dirY = this.vy / travel;
      const offX = other.gx - this.gx;
      const offY = other.gy - this.gy;
      // Perpendicular to travel, signed so it points at the side he is nearer.
      const side = Math.sign(offX * -dirY + offY * dirX) || 1;
      const px = -dirY * side;
      const py = dirX * side;
      const len = Math.hypot(px, py) || 1;
      const nx = other.gx + (px / len) * SHOVE_DISTANCE;
      const ny = other.gy + (py / len) * SHOVE_DISTANCE;
      if (world.nav.passable(nx | 0, ny | 0, other.moveClass)) {
        other.gx = nx;
        other.gy = ny;
      }
      other.takeDamage(SHOVE_DAMAGE, DamageType.Explosive, world, this);
      world.effects.spawnDust(other.gx, other.gy, other.groundElevation);
    });
  }

  /**
   * Lay the gun, and only shoot once it is laid.
   *
   * `faceTarget` on the base class snaps the turret onto the bearing, which is
   * right for anything whose weapon is its whole body. Here it sets a goal and
   * the traverse runs every frame — including while the hull is driving
   * somewhere else, which is the behaviour worth having.
   */
  protected override faceTarget(target: SimEntity): void {
    this.turretGoal = Math.atan2(
      (target.centreX + target.centreY) - (this.gx + this.gy),
      (target.centreX - target.centreY) - (this.gx - this.gy),
    );
    if (!this.sprites.turret) this.facing = this.turretGoal;
  }

  /** A turret still swinging is a turret that has not got a shot yet. */
  protected override canEngage(target: SimEntity, weapon: WeaponDef): boolean {
    if (!super.canEngage(target, weapon)) return false;
    if (!this.sprites.turret) return true;
    return Math.abs(angleDelta(this.turretFacing, this.turretGoal)) <= LAID_ON;
  }

  protected override onWeaponFired(_slot: number): void {
    this.recoil = 1;
  }

  override syncView(): void {
    super.syncView();
    if (!this.turretSprite) return;
    /*
     * The gun runs back along its own bearing and eases out again.
     *
     * Applied after `super.syncView`, which sets the turret's resting offset —
     * this rides on top of it rather than replacing it, so a chassis with a
     * raised turret keeps its height while it kicks.
     */
    const recoilThrow = this.hero?.kind === HeroKind.GoldenTank
      ? GOLDEN_RECOIL_THROW
      : RECOIL_THROW;
    const back = this.recoil * recoilThrow;
    const saluteElapsed = this.age - this.heroSaluteStartedAt;
    const saluteProgress = saluteElapsed >= 0 && saluteElapsed < HERO_SALUTE_SECONDS
      ? saluteElapsed / HERO_SALUTE_SECONDS
      : -1;
    const saluteLift = saluteProgress >= 0
      ? Math.sin(saluteProgress * Math.PI) * HERO_SALUTE_LIFT
      : 0;
    const saluteTilt = saluteProgress >= 0
      ? Math.sin(saluteProgress * Math.PI * 2) * HERO_SALUTE_TILT
      : 0;

    this.turretSprite.x = -Math.cos(this.turretFacing) * back;
    this.turretSprite.y = -this.turretElevation
      - Math.sin(this.turretFacing) * back
      - saluteLift;
    this.turretSprite.rotation = saluteTilt;
  }
}
