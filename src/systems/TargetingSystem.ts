/**
 * Target acquisition.
 *
 * Scoring balances distance against how worthwhile the target is, so a tank
 * doesn't ignore an artillery piece to shoot the rifleman one tile closer. The
 * spatial hash keeps this at a few dozen candidate checks per unit rather than
 * a scan over every entity.
 */
import type { SimEntity } from '../entities/SimEntity';
import type { Structure } from '../entities/Structure';
import { weaponCanHit } from '../entities/Unit';
import { EntityKind, damageMultiplier, type WeaponDef } from '../data/types';
import { dist2 } from '../core/MathUtils';
import { STRUCTURE_REACH, type World } from './World';

/** Relative priority per category, before distance weighting. */
const KIND_PRIORITY: Record<EntityKind, number> = {
  [EntityKind.Infantry]: 1.0,
  [EntityKind.Vehicle]: 1.35,
  [EntityKind.Aircraft]: 1.2,
  [EntityKind.Defense]: 1.5,
  [EntityKind.Building]: 0.75,
};

/** Smoke fools ranged acquisition; troops inside bayonet distance can still be seen. */
export const TACTICAL_SMOKE_REVEAL_RANGE = 4;

export class TargetingSystem {
  constructor(private readonly world: World) {}

  /**
   * Whether emergency smoke hides `candidate` from `seeker` right now.
   *
   * Existing locks call this as well as fresh searches. That distinction is
   * load-bearing: filtering only acquisition makes a screen look thick while
   * every rifle that was already aimed keeps tracking through it.
   */
  hiddenByTacticalSmoke(seeker: SimEntity, candidate: SimEntity): boolean {
    const screened = (candidate as SimEntity & { screenedFor?: number }).screenedFor ?? 0;
    if (screened <= 0) return false;
    /*
     * Infantry, and armour that carries its own launchers.
     *
     * An ordinary tank withdrawing through a squad's smoke is still a tank-sized
     * target and stays visible — that was the rule and it stands. A tank that
     * fired the screen itself, from launchers built for the purpose, is inside
     * its own cloud. See `GhostTank`.
     */
    const launchers = (candidate.def as { smokeLaunchers?: boolean }).smokeLaunchers === true;
    if (candidate.def.kind !== EntityKind.Infantry && !launchers) return false;
    return dist2(seeker.gx, seeker.gy, candidate.centreX, candidate.centreY)
      > TACTICAL_SMOKE_REVEAL_RANGE * TACTICAL_SMOKE_REVEAL_RANGE;
  }

  /** Best target for a mobile unit, searched within its sight radius. */
  findTarget(seeker: SimEntity, weapon: WeaponDef): SimEntity | null {
    const elevationBonus = this.world.map.elevationSightBonusAt(
      Math.floor(seeker.gx), Math.floor(seeker.gy),
    );
    const searchRadius = Math.max(
      seeker.def.sight + elevationBonus,
      weapon.range + elevationBonus,
    ) * 1.05;
    return this.search(seeker, weapon, seeker.gx, seeker.gy, searchRadius, true);
  }

  /** Structures only engage what is already inside weapon range. */
  findTargetForStructure(seeker: Structure, weapon: WeaponDef): SimEntity | null {
    const elevationBonus = this.world.map.elevationSightBonusAt(
      Math.floor(seeker.centreX), Math.floor(seeker.centreY),
    );
    return this.search(
      seeker, weapon, seeker.centreX, seeker.centreY,
      weapon.range + elevationBonus, false,
    );
  }

  /** Lowest damage-adjusted HP target the seeker can shoot without moving. */
  findLowestEffectiveHpInRange(seeker: SimEntity, weapon: WeaponDef): SimEntity | null {
    let best: SimEntity | null = null;
    let bestHp = Infinity;
    // Nothing hostile for a long way: the common case on a large map.
    const reach = weapon.range + 2 + STRUCTURE_REACH;
    if (!this.world.hostileNear(seeker.team, seeker.gx, seeker.gy, reach)) return null;

    const consider = (candidate: SimEntity): void => {
      /*
       * A man on the ground is not a target.
       *
       * He is out of the fight, he cannot shoot back, and a squad emptying
       * magazines into a casualty while a medic runs toward him would spend the
       * whole twelve-second window on something the audience reads as cruelty
       * rather than as tactics. See `SimEntity.downedFor`.
       */
      if (!candidate.alive || candidate.isDowned
        || (candidate as SimEntity & { isImpactAirborne?: boolean }).isImpactAirborne) return;
      if (candidate.team === seeker.team || !weaponCanHit(weapon, candidate)) return;
      if (this.hiddenByTacticalSmoke(seeker, candidate)) return;
      // Range before sight: a subtraction rules out most of the map, and the
      // ray it saves is the expensive half of this function.
      const centreDistance = Math.sqrt(
        dist2(seeker.gx, seeker.gy, candidate.centreX, candidate.centreY),
      );
      const edgeDistance = Math.max(0, centreDistance - candidate.hitRadius);
      if (edgeDistance > weapon.range) return;
      if (weapon.minRange !== undefined && edgeDistance < weapon.minRange) return;
      if (seeker.def.kind !== EntityKind.Aircraft
        && candidate.def.kind !== EntityKind.Aircraft
        && !this.world.map.hasLineOfSight(
          seeker.gx, seeker.gy, candidate.centreX, candidate.centreY,
        )) return;
      const effectiveHp = candidate.hp
        / Math.max(0.05, damageMultiplier(weapon.damageType, candidate.def.armor));
      if (effectiveHp < bestHp || (effectiveHp === bestHp && best && candidate.id < best.id)) {
        best = candidate;
        bestHp = effectiveHp;
      }
    };

    this.world.unitHash.query(seeker.gx, seeker.gy, weapon.range + 2, consider);
    this.world.structureHash[this.world.enemyTeam(seeker.team)]
      .query(seeker.gx, seeker.gy, reach, consider);
    return best;
  }

  private search(
    seeker: SimEntity, weapon: WeaponDef,
    ox: number, oy: number, radius: number, includeStructures: boolean,
  ): SimEntity | null {
    let best: SimEntity | null = null;
    let bestScore = -Infinity;
    const minRange2 = weapon.minRange ? weapon.minRange * weapon.minRange : 0;
    /*
     * The question most searches should stop at.
     *
     * A unit with no target asks this every tick, and on a theatre map the
     * nearest enemy is usually a long way off. Measured with 800 units on the
     * march, acquisition was over half of the whole simulation — each search
     * walking the enemy's entire structure list and casting a sight line at
     * every building on the map before checking whether it was in range.
     */
    if (!this.world.hostileNear(seeker.team, ox, oy, radius + STRUCTURE_REACH)) return null;

    const consider = (candidate: SimEntity): void => {
      if (!candidate.alive || candidate.isDowned || candidate.team === seeker.team
        || (candidate as SimEntity & { isImpactAirborne?: boolean }).isImpactAirborne) return;
      if (!weaponCanHit(weapon, candidate)) return;
      if (this.hiddenByTacticalSmoke(seeker, candidate)) return;

      // Range before sight, for the reason given in `findLowestEffectiveHpInRange`.
      const d2 = dist2(ox, oy, candidate.centreX, candidate.centreY);
      if (d2 > radius * radius) return;
      // A mortar cannot depress far enough to hit what's on top of it.
      if (minRange2 > 0 && d2 < minRange2) return;
      if (seeker.def.kind !== EntityKind.Aircraft
        && candidate.def.kind !== EntityKind.Aircraft
        && !this.world.map.hasLineOfSight(
          ox, oy, candidate.centreX, candidate.centreY,
        )) return;

      // Prefer close, high-value, already-damaged targets.
      const distance = Math.sqrt(d2);
      const priority = KIND_PRIORITY[candidate.def.kind];
      const finishBonus = candidate.healthFraction < 0.35 ? 1.25 : 1;
      const score = (priority * finishBonus * 100) / (distance + 1.5);

      if (score > bestScore) { bestScore = score; best = candidate; }
    };

    this.world.unitHash.query(ox, oy, radius, consider);

    const structures = this.world.structureHash[this.world.enemyTeam(seeker.team)];
    if (includeStructures) {
      structures.query(ox, oy, radius + STRUCTURE_REACH, (structure) => {
        if (structure.asDefense()?.concealed && !structure.target) return;
        consider(structure);
      });
    } else {
      structures.query(ox, oy, radius + STRUCTURE_REACH, consider);
    }

    return best;
  }

  /**
   * Nearest enemy structure to a point — used by the AI to pick attack goals.
   */
  nearestEnemyStructure(team: 0 | 1, gx: number, gy: number): Structure | null {
    let best: Structure | null = null;
    let bestD2 = Infinity;
    for (const s of this.world.structuresOf(this.world.enemyTeam(team))) {
      if (!s.alive) continue;
      const d2 = dist2(gx, gy, s.centreX, s.centreY);
      if (d2 < bestD2) { bestD2 = d2; best = s; }
    }
    return best;
  }
}
