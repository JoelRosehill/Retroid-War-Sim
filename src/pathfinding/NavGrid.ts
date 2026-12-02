/**
 * Passability view over the map, combining static terrain with the dynamic
 * footprints of buildings, walls and defences.
 *
 * Units are deliberately *not* in this grid: treating every unit as an obstacle
 * makes paths thrash as the formation moves. Unit-to-unit spacing is handled by
 * local avoidance in MovementSystem instead, which is how RTS games of this era
 * behaved and why their armies flow rather than deadlock.
 */
import type { GameMap } from '../map/GameMap';

export const enum MoveClass {
  /** Ordinary ground: blocked by water, mountains, buildings. */
  Ground = 0,
  /** Hovercraft: water is traversable, everything else the same. */
  Amphibious = 1,
  /** Aircraft: ignores the grid entirely. */
  Air = 2,
}

export class NavGrid {
  readonly size: number;
  /** Non-zero when a structure occupies the tile. Stores the owning entity id. */
  readonly occupancy: Int32Array;
  /** Structures that ground units may walk through (gates). */
  readonly passableStructure: Uint8Array;
  /**
   * Which side owns the structure on each tile; -1 where none does.
   *
   * Kept so a unit can be allowed through its *own* base as a last resort. A
   * base is a wall as far as the pathfinder is concerned, and a base built
   * across the only neck of land walls its own army in — troops on the wrong
   * side of it have nowhere legal to go and stand on the shoreline forever.
   * Their own buildings are the one obstacle they should be able to argue with.
   */
  readonly occupantTeam: Int8Array;

  /**
   * Told whenever a tile's passability may have changed.
   *
   * The long-range graph (`RegionGraph`) keeps derived data per cluster and has
   * to know when a wall goes up, a building comes down or the ground under a
   * tile is rewritten. Both sources are funnelled here so there is one place
   * to listen: structure footprints through `occupy` / `release`, and terrain
   * through the map's own `tileChanged` hook.
   */
  private readonly listeners: ((x: number, y: number) => void)[] = [];

  constructor(private readonly map: GameMap) {
    this.size = map.size;
    this.occupancy = new Int32Array(this.size * this.size);
    this.passableStructure = new Uint8Array(this.size * this.size);
    this.occupantTeam = new Int8Array(this.size * this.size).fill(-1);
    map.tileChanged = (x, y) => this.notify(x, y);
  }

  /** Hear about every tile whose passability may have changed. */
  watch(listener: (x: number, y: number) => void): void {
    this.listeners.push(listener);
  }

  private notify(x: number, y: number): void {
    for (let i = 0; i < this.listeners.length; i++) this.listeners[i](x, y);
  }

  idx(x: number, y: number): number {
    return y * this.size + x;
  }

  inBounds(x: number, y: number): boolean {
    return x >= 0 && y >= 0 && x < this.size && y < this.size;
  }

  /** Claim a rectangular footprint for a structure. */
  occupy(
    gx: number, gy: number, fw: number, fh: number,
    entityId: number, passable: boolean, team = -1,
  ): void {
    for (let y = gy; y < gy + fh; y++) {
      for (let x = gx; x < gx + fw; x++) {
        if (!this.inBounds(x, y)) continue;
        const i = this.idx(x, y);
        this.occupancy[i] = entityId;
        this.passableStructure[i] = passable ? 1 : 0;
        this.occupantTeam[i] = team;
        this.notify(x, y);
      }
    }
  }

  release(gx: number, gy: number, fw: number, fh: number): void {
    for (let y = gy; y < gy + fh; y++) {
      for (let x = gx; x < gx + fw; x++) {
        if (!this.inBounds(x, y)) continue;
        const i = this.idx(x, y);
        this.occupancy[i] = 0;
        this.passableStructure[i] = 0;
        this.occupantTeam[i] = -1;
        this.notify(x, y);
      }
    }
  }

  occupantAt(x: number, y: number): number {
    if (!this.inBounds(x, y)) return 0;
    return this.occupancy[this.idx(x, y)];
  }

  /**
   * @param throughTeam a side whose own structures do not block; -1 for none.
   *
   * Only ever granted after a strict search has already failed — see
   * `Unit.requestPath`. Terrain is never relaxed: water is water, and a unit
   * that would have to swim is still stuck, correctly.
   */
  passable(x: number, y: number, moveClass: MoveClass, throughTeam = -1): boolean {
    if (moveClass === MoveClass.Air) return true;
    if (!this.inBounds(x, y)) return false;
    const i = this.idx(x, y);

    if (this.occupancy[i] !== 0 && this.passableStructure[i] === 0
      && this.occupantTeam[i] !== throughTeam) return false;

    if (this.map.blocked[i]) {
      // Amphibious units treat water as open, but not cliffs or mountains.
      return moveClass === MoveClass.Amphibious && this.map.isWater(x, y);
    }
    return true;
  }

  /** Traversal cost multiplier; 1.0 is open ground. Higher is slower. */
  cost(x: number, y: number, moveClass: MoveClass, throughTeam = -1): number {
    const i = this.idx(x, y);
    /*
     * Squeezing between your own buildings is slow, and priced that way.
     *
     * The relaxed search runs only when the strict one found nothing, so this is
     * not what decides whether to go through the base — it decides the route
     * *within* that answer. Charging heavily keeps a unit hugging the edge of
     * the footprint and popping out at the nearest side rather than strolling
     * diagonally through the middle of a factory.
     */
    if (throughTeam >= 0 && this.occupancy[i] !== 0
      && this.occupantTeam[i] === throughTeam) return 22;
    if (moveClass === MoveClass.Amphibious && this.map.isWater(x, y)) return 1;
    const scale = this.map.costScale[i];
    if (scale <= 0) return 6;
    return 100 / scale;
  }

  /** Elevation change penalty — units prefer to skirt ridges rather than climb. */
  elevationPenalty(fromIdx: number, toIdx: number): number {
    const diff = Math.abs(this.map.elevation[toIdx] - this.map.elevation[fromIdx]);
    return diff > 1 ? Number.POSITIVE_INFINITY : diff * 1.6;
  }

  /**
   * Can a unit step from one tile to the next? The single definition of
   * traversability, so nothing can hold a second opinion about it.
   *
   * It used to be spread across two places that disagreed. The pathfinder
   * rejected a step of more than one elevation level — a cliff — while the
   * reachability flood that labels landmasses only checked passability. So the
   * AI believed ground across a ridge was reachable, sent troops toward it,
   * and every path request they made failed: they walked as far as the high
   * ground and stood on it for the rest of the match, which is exactly the army
   * sitting on a mountain doing nothing. Assembly then waited forever on
   * members who could never arrive, and the operation never attacked.
   */
  stepAllowed(
    fromX: number, fromY: number, toX: number, toY: number, moveClass: MoveClass,
    throughTeam = -1,
  ): boolean {
    if (!this.passable(toX, toY, moveClass, throughTeam)) return false;
    if (moveClass === MoveClass.Air) return true;

    // No corner cutting: a diagonal needs both orthogonal neighbours open.
    if (fromX !== toX && fromY !== toY) {
      if (!this.passable(toX, fromY, moveClass, throughTeam)) return false;
      if (!this.passable(fromX, toY, moveClass, throughTeam)) return false;
    }
    if (!this.inBounds(fromX, fromY)) return false;
    return this.map.canTraverseElevation(fromX, fromY, toX, toY);
  }

  /** Nearest passable tile to (x, y), searched outward. */
  nearestPassable(
    x: number, y: number, moveClass: MoveClass, maxRadius = 12, throughTeam = -1,
  ): { x: number; y: number } | null {
    if (this.passable(x, y, moveClass, throughTeam)) return { x, y };
    for (let r = 1; r <= maxRadius; r++) {
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
          const nx = x + dx, ny = y + dy;
          if (this.passable(nx, ny, moveClass, throughTeam)) return { x: nx, y: ny };
        }
      }
    }
    return null;
  }
}
