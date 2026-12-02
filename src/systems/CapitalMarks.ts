/**
 * What the capital ship leaves behind.
 *
 * ## Why this file exists at all
 *
 * The failure this is written against is a ship that animates beautifully and
 * never touches the world. Weapons that fire into a simulation which forgets
 * them the same frame produce a very expensive screensaver — so every one of the
 * ship's big systems writes something permanent into the terrain here, and by
 * late match the ground is a record of where it has been.
 *
 * Four marks, in the order they matter:
 *
 * 1. **Trenches.** Every prime-beam sweep carves one, glowing and then cold, and
 *    they never go away. This single feature does more for "it interacts with
 *    the world" than everything else combined, because it accumulates: eight
 *    minutes in, the map is criss-crossed with the ship's history.
 * 2. **Crater fields.** Missile volleys pit the ground. Capped globally, oldest
 *    forgotten first, so a long match does not end up as one continuous hole.
 * 3. **Infestation.** Green growth creeping out from under the hull while it is
 *    pushing forward. The one thing here with a mechanical consequence, and a
 *    deliberately tiny one — see {@link CapitalMarks.infestedAt}.
 * 4. **The quarry.** What the harvest drill takes out of the ground in SIEGE.
 *
 * ## Why the marks are decals rather than entities
 *
 * The same argument the monuments and craters already won: a decal is a byte in
 * an array the terrain baker already reads. Nothing can path around it, target
 * it, hide behind it or be hurt by it, and it costs one chunk rebake rather than
 * a display object per tile. A hundred trench tiles cost what one tile costs.
 *
 * ## Why it runs on every page
 *
 * The marks are a pure function of where the ship's weapons went, and every page
 * knows that — the beam's aim and sweep are on the wire, and the volleys arrive
 * as events. So each page writes its own decals rather than being sent tens of
 * thousands of tile updates. Cosmetic drift of a tile is invisible; the wire cost
 * of the alternative is not.
 */
import { DecalKind } from '../map/BiomeTypes';
import type { GameMap } from '../map/GameMap';
import type { TerrainRenderer } from '../render/TerrainRenderer';

/** Half-width of the band a beam sweep cuts, in tiles. */
export const TRENCH_HALF_WIDTH = 1;
/** Seconds a trench takes to cool from molten to cold black. */
export const TRENCH_COOL_SECONDS = 15;
/** Trench tiles kept hot at once. Cooling is the only per-tile work there is. */
const MAX_COOLING = 900;

/** Crater tiles kept before the oldest are released back to bare ground. */
const MAX_CRATER_TILES = 420;

/** Tiles a single infestation seed can reach, and how often it grows. */
export const INFEST_MAX_RADIUS = 5;
const INFEST_GROW_SECONDS = 3.5;
/** Seeds kept. Beyond this the oldest stops spreading; its tiles remain. */
const MAX_SEEDS = 26;
/** Seconds a tile takes to go from a few strands to matted. */
const INFEST_AGE_SECONDS = 11;

/** How wide the drill's pit can get, in tiles. */
export const QUARRY_MAX_RADIUS = 3;

interface Cooling { i: number; at: number }
interface Seed { gx: number; gy: number; radius: number; grewAt: number }

export class CapitalMarks {
  /** Trench tiles still cooling, oldest first. */
  private readonly cooling: Cooling[] = [];
  /** Crater tiles laid, oldest first, so the cap can release them. */
  private readonly craterTiles: number[] = [];
  private readonly seeds: Seed[] = [];
  /** Every infested tile and when it was seeded, for the age variant. */
  private readonly infested = new Map<number, number>();
  private readonly quarried = new Map<number, number>();

  private clock = 0;
  private trenchCount = 0;
  private ageCursor = 0;

  constructor(
    private readonly map: GameMap,
    private readonly terrain: TerrainRenderer | null,
  ) {}

  /** Tiles currently reading as trench. The probe counts these. */
  get trenchTiles(): number { return this.trenchCount; }
  get infestedTiles(): number { return this.infested.size; }
  get craterTileCount(): number { return this.craterTiles.length; }
  get quarryTiles(): number { return this.quarried.size; }

  /** True where alien growth has taken. Read by plasma troopers, and nothing else. */
  infestedAt(gx: number, gy: number): boolean {
    const x = gx | 0;
    const y = gy | 0;
    if (!this.map.inBounds(x, y)) return false;
    return this.infested.has(this.map.idx(x, y));
  }

  private stamp(i: number, kind: DecalKind, variant: number): void {
    this.map.decal[i] = kind;
    this.map.decalVariant[i] = variant;
    this.terrain?.markTileDirty(i);
  }

  // --- Trenches --------------------------------------------------------------

  /**
   * Cut a band of ground along one segment of a beam sweep.
   *
   * Called repeatedly as the lance travels, with each short segment it has
   * covered since the last call, rather than once with the whole sweep — the
   * trench has to appear *behind* the beam. A trench that arrives complete the
   * instant the beam starts is a decal; one that opens up under the lance is the
   * beam doing something.
   *
   * @returns tiles newly cut, so a caller can tell a sweep that hit the map from
   *   one that swept off the edge of it.
   */
  carve(
    ax: number, ay: number, bx: number, by: number,
    halfWidth = TRENCH_HALF_WIDTH,
  ): number {
    const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) * 2));
    let cut = 0;
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const cx = ax + (bx - ax) * t;
      const cy = ay + (by - ay) * t;
      for (let dy = -halfWidth; dy <= halfWidth; dy++) {
        for (let dx = -halfWidth; dx <= halfWidth; dx++) {
          const x = (cx + dx) | 0;
          const y = (cy + dy) | 0;
          if (!this.map.inBounds(x, y)) continue;
          const i = this.map.idx(x, y);
          const already = this.map.decal[i] === DecalKind.Trench;
          if (already && this.map.decalVariant[i] === 0) continue;
          if (!already) this.trenchCount++;
          this.stamp(i, DecalKind.Trench, 0);
          this.cooling.push({ i, at: this.clock });
          cut++;
        }
      }
    }
    /*
     * Only the *cooling* is capped, never the trench.
     *
     * Dropping the oldest entry stops it being stepped through its remaining
     * variants; it stays on the map as whatever it had reached. The alternative
     * — capping the trenches themselves — would make the ship's history fade
     * out behind it, which is exactly the thing this file exists to prevent.
     */
    if (this.cooling.length > MAX_COOLING) {
      this.cooling.splice(0, this.cooling.length - MAX_COOLING);
    }
    return cut;
  }

  // --- Craters ---------------------------------------------------------------

  /**
   * Pit the ground where a missile volley landed.
   *
   * Deterministic from the impact point and the volley's sequence number rather
   * than from a random source, because every page stamps its own copy from the
   * same event and two pages disagreeing about where the holes are would be
   * visible on the broadcast's two halves at once.
   */
  craterField(tx: number, ty: number, seq: number, radius = 2): number {
    let laid = 0;
    const r = Math.max(1, radius | 0);
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (dx * dx + dy * dy > r * r) continue;
        const x = (tx + dx) | 0;
        const y = (ty + dy) | 0;
        if (!this.map.inBounds(x, y)) continue;
        // A cheap integer hash: the same holes on every page, no shared RNG.
        const h = (x * 73856093) ^ (y * 19349663) ^ (seq * 83492791);
        if (((h >>> 3) & 3) === 0) continue;
        const i = this.map.idx(x, y);
        if (this.map.decal[i] === DecalKind.Trench) continue;
        this.stamp(i, DecalKind.Crater, ((h >>> 5) & 0xff) % 3);
        this.craterTiles.push(i);
        laid++;
      }
    }
    while (this.craterTiles.length > MAX_CRATER_TILES) {
      const old = this.craterTiles.shift();
      if (old === undefined) break;
      if (this.map.decal[old] === DecalKind.Crater) this.stamp(old, DecalKind.None, 0);
    }
    return laid;
  }

  /**
   * Burn a deterministic patch into the terrain without consuming world RNG.
   *
   * SKYBRIDGE reconstructs its aftermath from the operation wire on a late
   * joining page.  Using `World.scorchGround` here would let the server and the
   * spectator roll different holes in the patch, so the hash is deliberately
   * the same kind of pure, integer decision as {@link craterField}.
   */
  scorchField(tx: number, ty: number, seq: number, radius = 1): number {
    let laid = 0;
    const r = Math.max(0, radius | 0);
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (dx * dx + dy * dy > r * r) continue;
        const x = (tx + dx) | 0;
        const y = (ty + dy) | 0;
        if (!this.map.inBounds(x, y)) continue;
        const h = (x * 73856093) ^ (y * 19349663) ^ (seq * 83492791);
        if (r > 0 && ((h >>> 2) & 3) === 0) continue;
        const i = this.map.idx(x, y);
        if (this.map.decal[i] === DecalKind.Trench) continue;
        this.stamp(i, DecalKind.Scorch, ((h >>> 7) & 0xff) % 3);
        laid++;
      }
    }
    return laid;
  }

  // --- Infestation -----------------------------------------------------------

  /**
   * Seed alien growth under the ship.
   *
   * Seeds coalesce: one dropped near an existing one is ignored rather than
   * starting another, so a ship holding a line produces a spreading patch rather
   * than a row of identical discs.
   */
  seedInfestation(gx: number, gy: number): void {
    for (const seed of this.seeds) {
      if (Math.hypot(seed.gx - gx, seed.gy - gy) < INFEST_MAX_RADIUS) return;
    }
    const seed: Seed = { gx: gx | 0, gy: gy | 0, radius: 0, grewAt: this.clock };
    this.seeds.push(seed);
    if (this.seeds.length > MAX_SEEDS) this.seeds.shift();
    this.growRing(seed);
  }

  private growRing(seed: Seed): void {
    const r = seed.radius;
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        const d2 = dx * dx + dy * dy;
        if (d2 > r * r || (r > 0 && d2 <= (r - 1) * (r - 1))) continue;
        const x = seed.gx + dx;
        const y = seed.gy + dy;
        if (!this.map.inBounds(x, y)) continue;
        const i = this.map.idx(x, y);
        if (this.infested.has(i)) continue;
        // Growth does not paint over the ship's own scars: a trench is what the
        // ship *did*, and it outranks what is merely growing on it.
        if (this.map.decal[i] === DecalKind.Trench) continue;
        this.infested.set(i, this.clock);
        this.stamp(i, DecalKind.Infested, 0);
      }
    }
  }

  // --- The quarry ------------------------------------------------------------

  /** Take another bite out of the ground under the drill. */
  quarry(gx: number, gy: number, radius: number): number {
    const r = Math.min(QUARRY_MAX_RADIUS, Math.max(0, radius | 0));
    let dug = 0;
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        const d2 = dx * dx + dy * dy;
        if (d2 > r * r) continue;
        const x = (gx | 0) + dx;
        const y = (gy | 0) + dy;
        if (!this.map.inBounds(x, y)) continue;
        const i = this.map.idx(x, y);
        // Deeper in the middle: the pit is a cone, not a cylinder.
        const depth = Math.min(2, Math.max(0, r - Math.round(Math.sqrt(d2))));
        if (this.quarried.get(i) === depth) continue;
        this.quarried.set(i, depth);
        this.stamp(i, DecalKind.Quarry, depth);
        dug++;
      }
    }
    return dug;
  }

  // --- Time ------------------------------------------------------------------

  /**
   * Cool the trenches, age the growth, and spread it.
   *
   * All of it bounded: the cooling list is capped, seeds are capped, and a tile
   * only restamps on the tick its variant actually changes. A match with a ship
   * in it for twenty minutes does the same work per tick as one with a ship in
   * it for twenty seconds.
   */
  update(dt: number): void {
    this.clock += dt;

    /*
     * Trenches cool from the front of the list.
     *
     * The list is in age order, so the first entry that has not yet reached its
     * next variant means nothing behind it has either — and the loop stops.
     * Entries that have finished cooling are dropped off the front.
     */
    let done = 0;
    for (let n = 0; n < this.cooling.length; n++) {
      const entry = this.cooling[n];
      if (this.map.decal[entry.i] !== DecalKind.Trench) { done = n + 1; continue; }
      const age = this.clock - entry.at;
      const want = Math.min(3, Math.floor((age / TRENCH_COOL_SECONDS) * 4));
      if (this.map.decalVariant[entry.i] !== want) {
        this.stamp(entry.i, DecalKind.Trench, want);
      }
      if (want >= 3) { done = n + 1; continue; }
      break;
    }
    if (done > 0) this.cooling.splice(0, done);

    // Growth spreads outward.
    for (const seed of this.seeds) {
      if (seed.radius < INFEST_MAX_RADIUS
        && this.clock - seed.grewAt >= INFEST_GROW_SECONDS) {
        seed.grewAt = this.clock;
        seed.radius++;
        this.growRing(seed);
      }
    }
    this.ageGrowth(dt);
  }

  /** A slice of the infested tiles per tick, so ageing never costs a frame. */
  private ageGrowth(dt: number): void {
    const size = this.infested.size;
    if (size === 0) return;
    const budget = Math.min(size, Math.max(6, Math.ceil(size * dt * 0.4)));
    const keys = this.infested.keys();
    /*
     * Walking a Map's iterator from the start every tick would age the first
     * few tiles over and over, so the cursor is advanced through the iterator
     * before the budget is spent. The Map is small — a few hundred tiles at
     * most — and this is a handful of skips, not a copy of the key list.
     */
    let skip = this.ageCursor % size;
    while (skip-- > 0) keys.next();
    for (let n = 0; n < budget; n++) {
      const next = keys.next();
      if (next.done === true) break;
      const i = next.value;
      const at = this.infested.get(i);
      if (at === undefined) continue;
      if (this.map.decal[i] !== DecalKind.Infested) continue;
      const want = Math.min(2, Math.floor((this.clock - at) / INFEST_AGE_SECONDS));
      if (this.map.decalVariant[i] !== want) this.stamp(i, DecalKind.Infested, want);
    }
    this.ageCursor = (this.ageCursor + budget) % size;
  }
}
