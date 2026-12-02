/**
 * Weapon resolution: hitscan, beams, ballistic shells, homing missiles and
 * area detonations, plus the accuracy model and splash falloff.
 */
import type { SimEntity } from '../entities/SimEntity';
import { DamageType, type WeaponDef } from '../data/types';
import { BuffKind } from './Buffs';
import type { World } from './World';
import type { TeamId } from '../core/Config';
import { clamp, dist, mixColor } from '../core/MathUtils';
import { HeroKind } from './Heroes';
import { weaponClassOf } from './ShotLog';

/**
 * What `weapon` actually does to `victim`, after any anti-structure limiter.
 *
 * One function rather than the multiplication inlined at each of the seven
 * places damage is applied: a limiter that is honoured on direct hits and
 * forgotten on splash is worse than no limiter, because it is wrong only in the
 * case nobody tests.
 */
export function weaponDamage(weapon: WeaponDef, victim: SimEntity): number {
  return victim.isStructure ? weapon.damage * (weapon.vsStructures ?? 1) : weapon.damage;
}

/** The orange a raging army's rounds are dragged toward. Matches `BUFF_INFO`. */
export const RAGE_TRACER = 0xff8c1a;
/** Bullion cannon signature. Cosmetic only; weapon numbers remain on the def. */
export const GOLDEN_CANNON_FLASH = 0xfff1b0;

/** Mix two packed colours, `t` of the way from `from` to `to`. */
export function blendToward(from: number, to: number, t: number): number {
  // Kept as a name the tracer and buff code already calls; the implementation
  // lives with the other colour maths so the monument's oxidation sweep is not
  // a second copy of it. See `mixColor`.
  return mixColor(from, to, t);
}

/**
 * A little over two rounds in five, for rifles and machine guns.
 *
 * The comment here said "roughly one round in five", which describes 0.2 and
 * not this number. Worth being exact about: it is the figure the AIMBOT tier is
 * priced against, and a reader tuning balance off the old sentence would think
 * the buff was worth five times what it is.
 */
const SMALL_ARMS_HIT_CHANCE = 0.42;
/** Cooldown at or above which a weapon counts as an aimed shot, not spray. */
const AIMED_SHOT_COOLDOWN = 2.5;
const AIMED_HIT_CHANCE = 0.75;
/** A flamethrower throws a cone; most of it arrives. */
const FIRE_HIT_CHANCE = 0.85;
/** Tiles a missed round is thrown off the line of fire, at minimum and per range. */
const MISS_DRIFT_MIN = 1.2;
const MISS_DRIFT_RANGE = 2.6;

export class CombatSystem {
  constructor(private readonly world: World) {}

  /**
   * Fire one shot. `slot` selects the muzzle offset so a hull machine gun and a
   * turret cannon don't emit their flashes from the same pixel.
   */
  fire(shooter: SimEntity, weapon: WeaponDef, target: SimEntity, slot: number): void {
    const world = this.world;
    const sx = shooter.centreX;
    const sy = shooter.centreY;
    const sz = shooter.z + shooter.groundElevation + (shooter.isStructure ? 0.6 : 0.35);

    const tx = target.centreX;
    const ty = target.centreY;
    const tz = target.z + target.groundElevation + 0.3;

    world.engagements.report(sx, sy, 0.6);

    /*
     * `tracerColor` had been sitting on fifteen weapon definitions, describing
     * exactly what each one should look like, and nothing read it — every gun in
     * the game fired the same white-hot streak. Honouring it costs one argument
     * and is the difference between a rifle and a plasma caster.
     */
    /*
     * A raging side's rounds run hot.
     *
     * RAGE is a quarter more fire, which nobody can count — so the *rounds*
     * change instead: every flash is a large one, and the tracer is dragged
     * toward the buff's own orange. The gun sounds louder by looking louder,
     * which is the only lever presentation has.
     *
     * Read from the buff rather than passed in, so the marksman's bolt, the
     * tank's shell and a rifleman's round all get it without any of them
     * knowing the buff exists.
     */
    const rage = world.buffs.strength(shooter.team, BuffKind.Rage);
    const golden = shooter.hero?.kind === HeroKind.GoldenTank;
    const baseColour = golden ? GOLDEN_CANNON_FLASH : weapon.tracerColor ?? 0xffffff;
    const shotColour = rage > 0
      // Keep the named cannon bullion-readable even when its whole side rages.
      ? blendToward(baseColour, RAGE_TRACER, rage * (golden ? 0.24 : 0.65))
      : baseColour;
    const goldenCannon = golden && slot === 0 && weapon.projectile === 'shell';

    const angle = Math.atan2((tx + ty) - (sx + sy), (tx - ty) - (sx - sy));
    if (weapon.muzzleLength) {
      world.effects.spawnMuzzleFlash(
        sx, sy, sz, angle, goldenCannon || weapon.muzzleLength > 12 || rage > 0.4, shotColour,
      );
    }

    switch (weapon.projectile) {
      case 'hitscan': {
        const range = dist(sx, sy, tx, ty);
        const hit = this.rollAccuracy(weapon, range, shooter.team);
        const heavy = (weapon.muzzleLength ?? 0) > 10;

        if (hit) {
          world.effects.spawnTracer(sx, sy, sz, tx, ty, tz, heavy, shotColour);
          /*
           * The round is recorded before it is resolved, and only when it hits.
           *
           * A miss has no path worth drawing and cannot kill anybody, so it
           * costs nothing here — which matters, because two thirds of the small
           * arms fire in this game misses on purpose. See `ShotLog`.
           */
          const shot = world.shots.instant(
            shooter, weapon.name, weaponClassOf(weapon), weapon.splash ?? 0,
            sx, sy, sz, tx, ty, tz,
          );
          world.shots.begin(shot);
          target.takeDamage(weaponDamage(weapon, target), weapon.damageType, world, shooter);
          if (weapon.splash) {
            this.applySplash(tx, ty, weapon.splash, weapon.damage * 0.5, weapon.damageType, shooter.team, shooter, weapon.vsStructures);
          }
          world.shots.end();
          world.effects.spawnImpactSpark(tx, ty, tz, shotColour);
          break;
        }

        /*
         * A miss has to go somewhere other than the target.
         *
         * The tracer used to be drawn to the target's tile whether or not the
         * round connected, so a miss looked exactly like a hit that happened to
         * do no damage — the spread was invisible and the shooting read as
         * broken rather than inaccurate. A missed round is deflected off the
         * line of fire and carries past the target, which is what makes the
         * volume of fire legible: you can see which rounds went wide.
         */
        const miss = this.missPoint(sx, sy, tx, ty, range, weapon);
        world.effects.spawnTracer(sx, sy, sz, miss.x, miss.y, miss.z, heavy, shotColour);
        world.effects.spawnImpactSpark(miss.x, miss.y, miss.z, shotColour);
        break;
      }

      case 'beam': {
        const kind = weapon.damageType === DamageType.EMP ? 'emp'
          : weapon.damage > 200 ? 'rail' : 'laser';
        world.effects.spawnBeam(sx, sy, sz, tx, ty, tz, kind);
        const shot = world.shots.instant(
          shooter, weapon.name, 'beam', weapon.splash ?? 0, sx, sy, sz, tx, ty, tz,
        );
        world.shots.begin(shot);
        target.takeDamage(weaponDamage(weapon, target), weapon.damageType, world, shooter);
        if (weapon.splash) {
          this.applySplash(tx, ty, weapon.splash, weapon.damage * 0.6, weapon.damageType, shooter.team, shooter, weapon.vsStructures);
        }
        world.shots.end();
        world.effects.spawnImpactSpark(tx, ty, tz);
        break;
      }

      case 'bolt': {
        /*
         * An energy round: it flies, it glows, and it is the weapon's colour.
         *
         * Launched through the same projectile system as a shell rather than
         * given one of its own — the difference between a plasma bolt and a
         * tank round is a tint, a trail and a speed, and none of those is worth
         * a parallel implementation.
         */
        const spread = this.spreadFor(weapon, dist(sx, sy, tx, ty));
        world.effects.spawnMuzzleFlash(sx, sy, sz, angle, false, shotColour);
        world.projectiles.launch({
          shot: world.shots.open(shooter, weapon.name, 'plasma', weapon.splash ?? 0, sx, sy, sz),
          texture: world.sprites.effects.spark,
          motion: 'direct',
          fromX: sx, fromY: sy, fromZ: sz,
          toX: tx + world.rng.range(-spread, spread),
          toY: ty + world.rng.range(-spread, spread),
          target,
          speed: weapon.speed ?? 18,
          damage: weapon.damage,
          damageType: weapon.damageType,
          splash: weapon.splash ?? 0,
          vsStructures: weapon.vsStructures,
          team: shooter.team,
          owner: shooter,
          trail: false,
          trailKind: 'plasma',
          tint: shotColour,
        });
        break;
      }

      case 'shell':
      case 'rocket':
      case 'missile':
      case 'bomb': {
        const spread = this.spreadFor(weapon, dist(sx, sy, tx, ty));
        const aimX = tx + world.rng.range(-spread, spread);
        const aimY = ty + world.rng.range(-spread, spread);

        const fx = world.sprites.effects;
        const texture = weapon.projectile === 'shell' ? fx.shell
          : weapon.projectile === 'rocket' ? fx.rocket
          : weapon.projectile === 'bomb' ? fx.bomb
          : fx.missile;

        const motion = weapon.arcing ? 'arcing'
          : weapon.projectile === 'missile' ? 'homing'
          : weapon.projectile === 'bomb' ? 'falling'
          : 'direct';

        world.projectiles.launch({
          // Opened here rather than inside `launch` because this is where the
          // weapon is still known; the projectile only carries the handle.
          shot: world.shots.open(
            shooter, weapon.name, weaponClassOf(weapon), weapon.splash ?? 0, sx, sy, sz,
          ),
          texture,
          motion,
          fromX: sx, fromY: sy, fromZ: sz,
          toX: aimX, toY: aimY,
          // Arcing and dropped ordnance land on a point; direct fire tracks the unit.
          target: motion === 'arcing' || motion === 'falling' ? null : target,
          speed: weapon.speed ?? 16,
          damage: weapon.damage,
          damageType: weapon.damageType,
          splash: weapon.splash ?? 0,
          vsStructures: weapon.vsStructures,
          team: shooter.team,
          owner: shooter,
          trail: weapon.projectile === 'rocket' || weapon.projectile === 'missile',
          tint: goldenCannon ? GOLDEN_CANNON_FLASH : undefined,
        });
        break;
      }

      case 'none':
      default:
        // Contact weapons: demolition charges, mines, EMP bursts.
        this.detonate(shooter, weapon, tx, ty);
        break;
    }

  }

  /** Immediate area detonation at a point, used by mines and one-shot units. */
  detonate(source: SimEntity, weapon: WeaponDef, gx: number, gy: number): void {
    const world = this.world;
    const radius = weapon.splash ?? 1;

    /*
     * No line to draw — a charge goes off where it is — so the replay draws a
     * blast ring and spokes to each victim instead.
     *
     * Except for something that arrived from orbit. A cruise missile or a
     * kinetic rod detonates through this same path, and its origin is genuinely
     * hundreds of feet above the crater; recording that as a flat explosion
     * throws away the one fact that makes it readable, which is that it came
     * from the sky. The replay draws those straight down out of the top of the
     * frame with the altitude on the line.
     */
    const fromOrbit = (source.def as { oneShot?: boolean }).oneShot === true;
    const shot = world.shots.instant(
      source, weapon.name, fromOrbit ? 'orbital' : 'explosion', radius,
      source.centreX, source.centreY, source.z + source.groundElevation, gx, gy, 0.2,
    );
    world.shots.begin(shot);
    this.applySplash(gx, gy, radius, weapon.damage, weapon.damageType, source.team, source, weapon.vsStructures);
    world.shots.end();

    if (weapon.damageType === DamageType.EMP) {
      world.effects.spawnEmp(gx, gy, 0.3, radius);
    } else {
      world.effects.spawnExplosion(gx, gy, 0.2, radius);
    }
    world.camera.reportImpact(gx, gy, Math.min(12, radius * 2.4));
    world.engagements.report(gx, gy, 2);
    world.scorchGround(gx, gy, radius);
  }

  /**
   * Damage everything hostile inside `radius`, falling off linearly.
   *
   * Friendly fire is off by default and that has not changed: with two AI agents
   * brawling at this density, ordinary shellfire hurting its own side produces
   * more confusion than drama, and nobody watching can tell whose shell it was.
   *
   * `friendlyFire` opens it, and exactly one thing in the game passes it — the
   * capital ship. The difference is that its weapons are *announced*: a lance
   * draws a ground line for three seconds before it fires and a volley flips its
   * hatches open first, so troops caught underneath are a thing the audience
   * watched happen rather than an invisible dice roll. Buildings are never hit
   * by their own side's ship; see `CapitalOps.cutAndKill` for why.
   *
   * @param friendlyFire share of the damage the source's own units take, 0 to 1.
   */
  applySplash(
    gx: number, gy: number, radius: number, damage: number,
    type: DamageType, team: TeamId, source: SimEntity | null,
    vsStructures = 1, friendlyFire = 0,
  ): void {
    const world = this.world;

    world.unitHash.query(gx, gy, radius, (entity) => {
      if (!entity.alive) return;
      const own = entity.team === team;
      if (own && (friendlyFire <= 0 || entity === source)) return;
      const d = dist(gx, gy, entity.centreX, entity.centreY);
      const falloff = clamp(1 - d / radius, 0.15, 1);
      entity.takeDamage(damage * falloff * (own ? friendlyFire : 1), type, world, source);
    });

    for (const structure of world.structuresOf(world.enemyTeam(team))) {
      if (!structure.alive) continue;
      const d = dist(gx, gy, structure.centreX, structure.centreY) - structure.hitRadius;
      if (d > radius) continue;
      const falloff = clamp(1 - Math.max(0, d) / radius, 0.15, 1);
      structure.takeDamage(damage * falloff * vsStructures, type, world, source);
    }
  }

  /**
   * Base chance a shot connects at all, before range is taken into account.
   *
   * Every round used to hit at point-blank range, which made a firefight look
   * like an accounting exercise: two lines of troops deleting each other at a
   * fixed rate, with the tracers purely decorative. Rifles and machine guns
   * now land roughly every second or third round, and the ones that miss fly
   * wide — enough spread to read as a firefight, without the exchange taking
   * so long that nobody dies.
   *
   * Weapons that are not suppressive fire keep their reliability: a marksman
   * taking one aimed shot every three seconds is not spraying, a flamethrower
   * throws a cone rather than a bullet, and shells and rockets already scatter
   * through `spreadFor` instead of rolling a hit at all.
   */
  private baseHitChance(weapon: WeaponDef): number {
    if (weapon.projectile !== 'hitscan') return 1;
    // A weapon that bought its accuracy with an aim window keeps it. See `aimed`.
    if (weapon.aimed === true) return 1;
    if (weapon.damageType === DamageType.Fire) return FIRE_HIT_CHANCE;
    if (weapon.cooldown >= AIMED_SHOT_COOLDOWN) return AIMED_HIT_CHANCE;
    return SMALL_ARMS_HIT_CHANCE;
  }

  /**
   * Accuracy also degrades with range. Rolling a miss still draws the tracer,
   * which is most of what sells a firefight.
   */
  private rollAccuracy(weapon: WeaponDef, distance: number, team: TeamId): boolean {
    const t = clamp(distance / Math.max(0.001, weapon.range), 0, 1);
    const ranged = 1 - (1 - weapon.accuracy) * t * t;
    const chance = this.baseHitChance(weapon) * ranged;
    /*
     * Aimbot raises the hit chance to certainty rather than multiplying it.
     *
     * "Cannot miss" has to mean cannot miss, and a floor is the only shape that
     * delivers that. This comment used to justify it by saying most weapons
     * already hit eight or nine times in ten, which is not true of anything
     * here: small arms hit 42% of the time and an aimed shot 75%. The
     * conclusion survives its reasoning being wrong — and the tier is worth
     * far more than the old sentence implied, since it roughly doubles a rifle
     * line's output rather than topping up a rounding error. Measured in
     * `value.mjs`: the largest swing of any buff in the game, at half the price
     * of the two below it.
     */
    const floor = this.world.buffs.accuracyFloor(team);
    return this.world.rng.next() < chance + (1 - chance) * floor;
  }

  /**
   * Where a missed round actually ends up.
   *
   * Pushed sideways off the line of fire and a little long, so it passes the
   * target rather than stopping short of it — a round that fell short every
   * time would read as hitting the dirt at the shooter's feet. Scatter grows
   * with range, because a shot that misses at distance misses by more.
   */
  private missPoint(
    sx: number, sy: number, tx: number, ty: number,
    range: number, weapon: WeaponDef,
  ): { x: number; y: number; z: number } {
    const rng = this.world.rng;
    const dx = tx - sx;
    const dy = ty - sy;
    const length = Math.hypot(dx, dy) || 1;
    const ux = dx / length;
    const uy = dy / length;

    // Perpendicular kick, at least a tile so it never overlaps the target.
    const drift = MISS_DRIFT_MIN
      + (range / Math.max(1, weapon.range)) * MISS_DRIFT_RANGE;
    const side = rng.bool(0.5) ? 1 : -1;
    const lateral = (drift * side) * rng.range(0.55, 1);
    const overshoot = range * rng.range(0.05, 0.3);

    return {
      x: tx - uy * lateral + ux * overshoot,
      y: ty + ux * lateral + uy * overshoot,
      z: 0,
    };
  }

  /** Aim scatter in tiles for projectile weapons. */
  private spreadFor(weapon: WeaponDef, distance: number): number {
    const t = clamp(distance / Math.max(0.001, weapon.range), 0, 1);
    return (1 - weapon.accuracy) * t * (weapon.arcing ? 3.2 : 1.4);
  }
}
