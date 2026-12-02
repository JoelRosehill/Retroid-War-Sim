/**
 * Influence maps: where each side is *strong*, not merely where it is.
 *
 * Both generals used to path straight at the enemy, so both arrived at the same
 * ground at the same time and the match became a frontline that never moved.
 * Knowing where the enemy is tells you nothing about where they are thin — and
 * "where are they thin" is the only question a flanking manoeuvre is an answer
 * to.
 *
 * Two layers, one per team, each a coarse grid of accumulated combat power with
 * distance falloff. The general reads them to find the enemy's main body, the
 * cheapest lane around it, and the bearing to attack from.
 *
 * ## Why it is cheap
 *
 * The naive form — every unit against every cell, every frame — is O(units ×
 * cells) and touches memory in the worst possible order. Four constraints keep
 * this one to a few thousand writes a second:
 *
 *  · One contiguous `Float32Array` per layer, indexed `y * width + x`. No
 *    arrays of arrays, no cell objects, no pointer chasing.
 *  · A power-of-two cell size, so a tile coordinate becomes a cell index with a
 *    bitwise shift rather than a division.
 *  · Localised splatting: a unit only writes the cells inside its own influence
 *    radius, found as a bounding box, not the whole map.
 *  · Time slicing at 2.5 Hz. Strategy does not need to be recomputed thirty
 *    times a second, and nothing downstream can react faster than the officers'
 *    1.5-second command cycle anyway.
 *
 * At this project's scale — a 224-tile map is 28×28 cells, and a large army is
 * 150 units — that is about 2,400 cell writes per rebuild. The naive version
 * would also have run; doing it properly costs nothing extra and keeps the door
 * open to much bigger boards.
 */
import { enemyOf, type TeamId } from '../core/Config';
import type { World } from '../systems/World';
import type { SimEntity } from '../entities/SimEntity';

/** Tiles per cell. Must be a power of two — the shift below depends on it. */
const CELL = 8;
const CELL_SHIFT = 3;
/** Seconds between rebuilds. 2.5 Hz; the officers only decide at 0.67 Hz. */
const REBUILD_INTERVAL = 0.4;
/** Smallest radius anything projects, so a rifleman still marks its own ground. */
const MIN_RADIUS = 7;
/** Largest, so one artillery piece does not tint half the board. */
const MAX_RADIUS = 22;
/** Samples taken along a lane when costing it. */
const LANE_SAMPLES = 9;

/**
 * A unit's or turret's weight in the map.
 *
 * Health alone rates a bulldozer above a tank destroyer; damage alone rates a
 * mortar above everything it cannot survive contact with. The product of what
 * it can take and what it can deal is a serviceable proxy for "how much of a
 * problem is this thing", which is all the map needs.
 */
export function combatPower(entity: SimEntity): number {
  const weapon = entity.def.weapon;
  if (!weapon) return 0.15;
  const dps = (weapon.damage * (weapon.burst ?? 1)) / Math.max(0.1, weapon.cooldown);
  return (0.4 + entity.hp / 260) * (0.5 + dps / 26);
}

/** How far it projects that power: its reach, plus a margin for closing it. */
function influenceRadius(entity: SimEntity): number {
  const range = entity.def.weapon?.range ?? 0;
  return Math.min(MAX_RADIUS, Math.max(MIN_RADIUS, range * 1.7));
}

export interface Hotspot {
  gx: number;
  gy: number;
  score: number;
}

export class InfluenceMap {
  readonly width: number;
  readonly height: number;
  /** One contiguous block per team, indexed `y * width + x`. */
  private readonly layers: readonly [Float32Array, Float32Array];
  private timer = 0;

  constructor(mapSize: number) {
    this.width = Math.max(1, mapSize >> CELL_SHIFT);
    this.height = this.width;
    this.layers = [
      new Float32Array(this.width * this.height),
      new Float32Array(this.width * this.height),
    ];
  }

  /** Rebuild on a slow cadence, off the back of the simulation tick. */
  update(dt: number, world: World): void {
    this.timer -= dt;
    if (this.timer > 0) return;
    this.timer = REBUILD_INTERVAL;
    this.rebuild(world);
  }

  private rebuild(world: World): void {
    for (const team of [0, 1] as TeamId[]) {
      const layer = this.layers[team];
      layer.fill(0);

      for (const unit of world.unitsOf(team)) {
        if (!unit.alive || !unit.isCombatReady) continue;
        this.splat(layer, unit.gx, unit.gy, combatPower(unit), influenceRadius(unit));
      }
      /*
       * Armed structures only. A turret is a fact about who controls ground; a
       * supply depot is an objective, and counting it as strength would tell
       * the general that the enemy's undefended rear is their strong point.
       */
      for (const structure of world.structuresOf(team)) {
        if (!structure.alive || !structure.def.weapon) continue;
        this.splat(
          layer, structure.centreX, structure.centreY,
          combatPower(structure) * 1.3, influenceRadius(structure),
        );
      }
    }
  }

  /**
   * Add one source's influence to a layer, touching only the cells it reaches.
   *
   * Linear falloff rather than the textbook inverse square: `1/d²` is singular
   * at the source, so a unit standing on a cell centre contributes an infinity
   * that poisons every comparison downstream. Linear is monotonic in exactly
   * the same direction, bounded at both ends, and one multiply instead of a
   * divide.
   */
  private splat(
    layer: Float32Array, worldX: number, worldY: number,
    strength: number, radius: number,
  ): void {
    if (strength <= 0) return;

    // Bitwise conversion is safe here because tile coordinates are never
    // negative; `>>` truncates toward zero, which is floor for positives.
    const startX = Math.max(0, ((worldX - radius) | 0) >> CELL_SHIFT);
    const endX = Math.min(this.width - 1, ((worldX + radius) | 0) >> CELL_SHIFT);
    const startY = Math.max(0, ((worldY - radius) | 0) >> CELL_SHIFT);
    const endY = Math.min(this.height - 1, ((worldY + radius) | 0) >> CELL_SHIFT);
    const half = CELL >> 1;
    const radiusSq = radius * radius;

    for (let cy = startY; cy <= endY; cy++) {
      // Hoisted out of the inner loop: one multiply per row, not per cell.
      const rowOffset = cy * this.width;
      const dy = worldY - ((cy << CELL_SHIFT) + half);
      const dySq = dy * dy;

      for (let cx = startX; cx <= endX; cx++) {
        const dx = worldX - ((cx << CELL_SHIFT) + half);
        const distSq = dx * dx + dySq;
        if (distSq >= radiusSq) continue;
        layer[rowOffset + cx] += strength * (1 - Math.sqrt(distSq) / radius);
      }
    }
  }

  private cellIndex(gx: number, gy: number): number {
    const cx = Math.min(this.width - 1, Math.max(0, (gx | 0) >> CELL_SHIFT));
    const cy = Math.min(this.height - 1, Math.max(0, (gy | 0) >> CELL_SHIFT));
    return cy * this.width + cx;
  }

  /** How much force the given team projects onto this point. */
  strengthAt(team: TeamId, gx: number, gy: number): number {
    return this.layers[team][this.cellIndex(gx, gy)];
  }

  /** How much force is projected *against* the given team here. */
  threatAt(team: TeamId, gx: number, gy: number): number {
    return this.layers[enemyOf(team)][this.cellIndex(gx, gy)];
  }

  /** Positive where we hold the ground, negative where they do. */
  controlAt(team: TeamId, gx: number, gy: number): number {
    const index = this.cellIndex(gx, gy);
    return this.layers[team][index] - this.layers[enemyOf(team)][index];
  }

  /**
   * Mean hostile influence along a straight line — what a march down this
   * bearing would have to walk through.
   *
   * Sampled rather than integrated: nine points over a forty-tile approach is
   * one sample every five tiles, finer than the eight-tile grid it reads from,
   * so a finer sweep would just re-read the same cells.
   */
  laneThreat(
    team: TeamId, ax: number, ay: number, bx: number, by: number,
  ): number {
    let total = 0;
    for (let i = 0; i < LANE_SAMPLES; i++) {
      const t = (i + 0.5) / LANE_SAMPLES;
      total += this.threatAt(team, ax + (bx - ax) * t, ay + (by - ay) * t);
    }
    return total / LANE_SAMPLES;
  }

  /** The enemy's main body: the cell they hold most strongly. */
  enemyMainForce(team: TeamId): Hotspot | null {
    const layer = this.layers[enemyOf(team)];
    let best = -1;
    let bestIndex = -1;
    for (let i = 0; i < layer.length; i++) {
      if (layer[i] > best) { best = layer[i]; bestIndex = i; }
    }
    if (bestIndex < 0 || best <= 0) return null;
    const half = CELL >> 1;
    return {
      gx: ((bestIndex % this.width) << CELL_SHIFT) + half,
      gy: (((bestIndex / this.width) | 0) << CELL_SHIFT) + half,
      score: best,
    };
  }
}
