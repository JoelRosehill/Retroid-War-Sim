/**
 * Tile storage. Everything is a flat typed array indexed by `y * size + x`:
 * the grid is read every tick by pathfinding, targeting and rendering, so
 * cache locality matters more than ergonomics here.
 */
import { ROAD_SPEED, type TheatrePlan } from './Theatre';
import {
  Biome, biomeDef, DecalKind, PropKind,
  isDestructibleProp, isForestBiome, isIndestructibleProp, isSoftCoverProp,
} from './BiomeTypes';
import {
  CoverKind,
  ElevationTier,
  TerrainTransition,
  type StrategicSite,
  type TerrainGenerationReport,
  type TerrainProfile,
  type TerrainSymmetry,
} from './StrategicTerrainTypes';

/** Movement speed through woodland, as a fraction of open ground. */
const TREE_SPEED = 0.75;

/** Ceiling on the traffic counter; past this a tile cannot look any more used. */
export const WEAR_MAX = 4000;
/**
 * Traffic thresholds for each visible stage.
 *
 * Six of them, and deliberately not evenly spaced. The early ones are close
 * together because the first hint of a track appearing is the interesting part
 * and it should show up quickly; the later ones spread out because turning
 * ground into a road should take a genuine column going over it repeatedly, not
 * a patrol wandering past twice.
 *
 * A soldier crossing a tile adds 1 and a tank adds 10, so the first scuff is
 * about thirty boots or three tanks, and the last stage is thousands.
 */
const WEAR_STEPS = [30, 110, 290, 620, 1150, 2000];

export function wearLevelOf(value: number): number {
  for (let level = WEAR_STEPS.length; level > 0; level--) {
    if (value >= WEAR_STEPS[level - 1]) return level;
  }
  return 0;
}

/**
 * Tread thresholds, counted separately from wear and reached far sooner.
 *
 * A tank leaves a mark the first time it crosses a tile. That is not what wear
 * measures — wear is the ground gradually giving way under everything that goes
 * over it, and it takes thirty boots to show at all — so tread is its own
 * counter with its own scale. A tracked vehicle adds ten, so:
 *
 *   one pass    a clean pair of tread marks pressed into the surface
 *   ~five       the marks are cut in and starting to join up
 *   ~fifteen    ruts, with the ground between them broken
 *   ~forty      churned, and the same black mud a heavy route ends up as
 *
 * Infantry contribute nothing here. Soldiers wear ground down; they do not
 * leave tread, and a footpath that grew wheel ruts because enough people walked
 * it would be saying something untrue about who came this way.
 */
const TRACK_STEPS = [8, 45, 140, 400];

export function trackLevelOf(value: number): number {
  for (let level = TRACK_STEPS.length; level > 0; level--) {
    if (value >= TRACK_STEPS[level - 1]) return level;
  }
  return 0;
}

export class GameMap {
  readonly size: number;
  readonly biome: Uint8Array;
  /** Signed so the Z-1 trench tier is represented directly. */
  readonly elevation: Int8Array;
  readonly variant: Uint8Array;
  readonly decal: Uint8Array;
  readonly decalVariant: Uint8Array;
  /** Explicit ramp/stair/gate state for authoritative height transitions. */
  readonly transition: Uint8Array;
  readonly cover: Uint8Array;
  readonly blocksSight: Uint8Array;
  /** Tiles reserved around the validated spawn-to-spawn route. */
  readonly reservedRoute: Uint8Array;
  /** Named routes used by gameplay audits and the strategic minimap. */
  readonly strategicRoute: Uint8Array;
  /** Readable central impassable landmass, independent from surface biome. */
  readonly centralMass: Uint8Array;
  /** Voronoi district ownership, retained for audits and tactical systems. */
  readonly district: Int16Array;
  /**
   * How much traffic each tile has taken.
   *
   * Ground remembers being walked on. Infantry add a little, tracked vehicles a
   * great deal, and it fades once nothing comes that way any more — so the map
   * grows the routes the armies actually chose rather than the ones the terrain
   * suggested, and abandoned ones heal over.
   *
   * Sixteen bits because a chokepoint on a long match takes an enormous amount
   * of traffic and the interesting range is the bottom of it; the value is
   * clamped rather than allowed to wrap.
   */
  readonly wear: Uint16Array;
  /**
   * How much *tracked* traffic each tile has taken, on its own scale.
   *
   * Separate from `wear` rather than derived from it, because the two say
   * different things and change at different rates: wear is how far the ground
   * has given way, tread is what has driven over it. A tile can have deep wear
   * and no tread — a route the infantry walk — or fresh tread and almost no
   * wear, which is exactly what one tank crossing clean grass leaves behind.
   */
  readonly tracks: Uint16Array;
  readonly prop: Uint8Array;
  readonly propVariant: Uint8Array;
  /** Static terrain blocking: water, mountains and large props. */
  readonly blocked: Uint8Array;
  /** Movement cost multiplier x100, precomputed from biome and props. */
  readonly costScale: Uint8Array;
  /**
   * Called after a tile's derived blocking or cost is refreshed.
   *
   * Null while the map is being generated — nothing is listening yet, and a
   * generator recomputes every tile several times over. The nav grid claims it
   * once the map is in use; see `NavGrid.watch`.
   */
  tileChanged: ((x: number, y: number) => void) | null = null;
  /**
   * 1 where a theatre road runs. Faster ground for everybody, and the lines
   * supply follows; see `map/Theatre`.
   */
  readonly road: Uint8Array;
  /** Sites, regional bases and roads, on a map large enough to be a theatre. */
  theatre: TheatrePlan | null = null;

  /** Metadata carried from the plan for the HUD. */
  name = 'Unnamed Sector';
  summary = '';
  source: 'authored' | 'procedural' = 'procedural';
  terrainProfile: TerrainProfile | null = null;
  terrainSymmetry: TerrainSymmetry | null = null;
  strictTransitions = false;
  readonly strategicSites: StrategicSite[] = [];
  generationReport: TerrainGenerationReport | null = null;

  spawns: { gx: number; gy: number }[] = [];

  constructor(size: number) {
    this.size = size;
    const n = size * size;
    this.biome = new Uint8Array(n);
    this.elevation = new Int8Array(n);
    this.variant = new Uint8Array(n);
    this.decal = new Uint8Array(n);
    this.decalVariant = new Uint8Array(n);
    this.transition = new Uint8Array(n);
    this.cover = new Uint8Array(n);
    this.blocksSight = new Uint8Array(n);
    this.reservedRoute = new Uint8Array(n);
    this.strategicRoute = new Uint8Array(n);
    this.centralMass = new Uint8Array(n);
    this.district = new Int16Array(n);
    this.district.fill(-1);
    this.wear = new Uint16Array(n);
    this.tracks = new Uint16Array(n);
    this.prop = new Uint8Array(n);
    this.propVariant = new Uint8Array(n);
    this.blocked = new Uint8Array(n);
    this.costScale = new Uint8Array(n);
    this.road = new Uint8Array(n);
  }

  idx(x: number, y: number): number {
    return y * this.size + x;
  }

  inBounds(x: number, y: number): boolean {
    return x >= 0 && y >= 0 && x < this.size && y < this.size;
  }

  biomeAt(x: number, y: number): Biome {
    if (!this.inBounds(x, y)) return Biome.Mountain;
    return this.biome[this.idx(x, y)] as Biome;
  }

  elevationAt(x: number, y: number): number {
    if (!this.inBounds(x, y)) return 0;
    return this.elevation[this.idx(x, y)];
  }

  /** Terrain-only blocking; unit and building occupancy lives in NavGrid. */
  isBlocked(x: number, y: number): boolean {
    if (!this.inBounds(x, y)) return true;
    return this.blocked[this.idx(x, y)] !== 0;
  }

  isWater(x: number, y: number): boolean {
    if (!this.inBounds(x, y)) return false;
    return biomeDef(this.biome[this.idx(x, y)] as Biome).isWater;
  }

  /** 1.0 is open ground; lower is slower. */
  speedFactorAt(x: number, y: number): number {
    if (!this.inBounds(x, y)) return 0;
    return this.costScale[this.idx(x, y)] / 100;
  }

  hasTransitionBetweenIndices(from: number, to: number): boolean {
    const a = this.transition[from] as TerrainTransition;
    const b = this.transition[to] as TerrainTransition;
    return a === TerrainTransition.Ramp || a === TerrainTransition.Stairs
      || b === TerrainTransition.Ramp || b === TerrainTransition.Stairs;
  }

  /** True when the elevation edge itself is legal; collision is checked elsewhere. */
  canTraverseElevationByIndex(from: number, to: number): boolean {
    const difference = Math.abs(this.elevation[to] - this.elevation[from]);
    if (difference === 0) return true;
    if (difference > 1) return false;
    return !this.strictTransitions || this.hasTransitionBetweenIndices(from, to);
  }

  canTraverseElevation(fromX: number, fromY: number, toX: number, toY: number): boolean {
    if (!this.inBounds(fromX, fromY) || !this.inBounds(toX, toY)) return false;
    return this.canTraverseElevationByIndex(this.idx(fromX, fromY), this.idx(toX, toY));
  }

  /** Z1 and Z2 positions gain one tile of acquisition range. */
  elevationSightBonusAt(x: number, y: number): number {
    return this.elevationAt(x, y) >= ElevationTier.Terrace ? 1 : 0;
  }

  /** Height-aware grid raycast used by target acquisition. */
  hasLineOfSight(fromX: number, fromY: number, toX: number, toY: number): boolean {
    fromX = Math.floor(fromX); fromY = Math.floor(fromY);
    toX = Math.floor(toX); toY = Math.floor(toY);
    if (!this.inBounds(fromX, fromY) || !this.inBounds(toX, toY)) return false;

    const fromIndex = this.idx(fromX, fromY);
    const toIndex = this.idx(toX, toY);
    const fromElevation = this.elevation[fromIndex];
    const toElevation = this.elevation[toIndex];
    if (this.cover[toIndex] === CoverKind.Soft && fromElevation <= toElevation) return false;

    const total = Math.max(Math.abs(toX - fromX), Math.abs(toY - fromY));
    if (total <= 1) return true;
    const dx = Math.abs(toX - fromX);
    const sx = fromX < toX ? 1 : -1;
    const dy = -Math.abs(toY - fromY);
    const sy = fromY < toY ? 1 : -1;
    let error = dx + dy;
    let x = fromX;
    let y = fromY;
    let travelled = 0;

    while (x !== toX || y !== toY) {
      const twice = error * 2;
      if (twice >= dy) { error += dy; x += sx; }
      if (twice <= dx) { error += dx; y += sy; }
      travelled++;
      if (x === toX && y === toY) break;

      const index = this.idx(x, y);
      const fraction = travelled / total;
      const rayHeight = fromElevation + (toElevation - fromElevation) * fraction + 0.35;
      if (this.elevation[index] > rayHeight + 0.2) return false;
      if (this.blocksSight[index] && this.elevation[index] + 0.9 >= rayHeight) return false;
    }
    return true;
  }

  /**
   * Terrain that can never host a structure, whatever else is true of the
   * tile: water and mountain. Distinct from `isBuildable`, which also rejects
   * transient obstructions like scatter props.
   */
  isTerrainBuildable(x: number, y: number): boolean {
    if (!this.inBounds(x, y)) return false;
    return !biomeDef(this.biome[this.idx(x, y)] as Biome).blocksGround;
  }

  /** True only if every tile of the footprint can host a structure. */
  footprintOnBuildableTerrain(gx: number, gy: number, fw: number, fh: number): boolean {
    for (let y = gy; y < gy + fh; y++) {
      for (let x = gx; x < gx + fw; x++) {
        if (!this.isTerrainBuildable(x, y)) return false;
      }
    }
    return true;
  }

  isBuildable(x: number, y: number): boolean {
    if (!this.inBounds(x, y)) return false;
    const i = this.idx(x, y);
    if (this.blocked[i]) return false;
    if (this.prop[i] !== PropKind.None) return false;
    return biomeDef(this.biome[i] as Biome).buildable;
  }

  /**
   * Record something crossing a tile.
   *
   * @returns the wear level after the addition, so a caller can notice a change
   *   of appearance without recomputing it.
   */
  addWear(x: number, y: number, amount: number): number {
    if (!this.inBounds(x, y)) return 0;
    const i = this.idx(x, y);
    this.wear[i] = Math.min(WEAR_MAX, this.wear[i] + amount);
    return wearLevelOf(this.wear[i]);
  }

  /** 0 for untouched ground, up to 3 for a road in all but name. */
  wearLevel(i: number): number {
    return wearLevelOf(this.wear[i]);
  }

  /** Record tread. @returns the tread level afterwards, as `addWear` does. */
  addTracks(x: number, y: number, amount: number): number {
    if (!this.inBounds(x, y)) return 0;
    const i = this.idx(x, y);
    this.tracks[i] = Math.min(WEAR_MAX, this.tracks[i] + amount);
    return trackLevelOf(this.tracks[i]);
  }

  /** 0 where nothing has driven, up to 4 where a column has. */
  trackLevel(i: number): number {
    return trackLevelOf(this.tracks[i]);
  }

  setDecal(x: number, y: number, kind: DecalKind, variant: number): void {
    if (!this.inBounds(x, y)) return;
    const i = this.idx(x, y);
    this.decal[i] = kind;
    this.decalVariant[i] = variant;
  }

  /**
   * Make a square of ground fit to build on: one elevation, drained, cleared.
   *
   * The same treatment the generator gives the two spawn areas, exposed so a
   * capture point that found nowhere naturally flat can have somewhere made for
   * it. A margin of one tile is levelled around the footprint as well, so troops
   * can actually walk onto the thing once it is there.
   */
  levelPad(gx: number, gy: number, size: number): void {
    /*
     * Draining water has to raise its trench floor as well as repaint it.
     *
     * Natural maps encode water as `ElevationTier.Trench`. Keeping that value
     * while replacing the water biome with sand produces a dry-looking pad
     * whose derived `blocked` bit remains set, contradicting this method's
     * promise and stranding anything spawned on it. Preserve real terraces and
     * high ground, but a drained trench becomes ordinary ground.
     */
    const level = Math.max(ElevationTier.Ground, this.elevationAt(gx, gy));
    for (let y = gy - 1; y <= gy + size; y++) {
      for (let x = gx - 1; x <= gx + size; x++) {
        if (!this.inBounds(x, y)) continue;
        const i = this.idx(x, y);
        const def = biomeDef(this.biome[i] as Biome);
        if (def.blocksGround) this.biome[i] = def.isWater ? Biome.Sand : Biome.Plains;
        this.elevation[i] = level;
        this.prop[i] = PropKind.None;
        this.recomputeTile(x, y);
      }
    }
  }

  clearProp(x: number, y: number): void {
    if (!this.inBounds(x, y)) return;
    const i = this.idx(x, y);
    this.prop[i] = PropKind.None;
    this.recomputeTile(x, y);
  }

  /** Refresh derived blocking/cost for one tile. */
  recomputeTile(x: number, y: number): void {
    const i = this.idx(x, y);
    const def = biomeDef(this.biome[i] as Biome);
    const prop = this.prop[i] as PropKind;

    /*
     * Troops go through woodland, slowly. Rock does not move.
     *
     * Pines used to block outright, which turned any dense stand of trees into
     * a solid wall — and because the generator scatters them in broad belts,
     * whole armies ended up parked against a treeline with no route through,
     * standing still for minutes at a time. Cover should cost you speed, not
     * deny the ground.
     */
    let cover = def.id === Biome.Mountain
      ? CoverKind.HardIndestructible
      : isForestBiome(def.id) ? CoverKind.Soft : CoverKind.None;
    if (isDestructibleProp(prop)) {
      cover = CoverKind.HardDestructible;
    } else if (isIndestructibleProp(prop)) {
      cover = CoverKind.HardIndestructible;
    } else if (isSoftCoverProp(prop)) {
      cover = CoverKind.Soft;
    }
    this.cover[i] = cover;

    const crystalShard = this.terrainProfile === 'crystal-steppes'
      && (prop === PropKind.RockCluster || prop === PropKind.CrystalSpire);
    const strategicPropBlocks = cover === CoverKind.HardDestructible
      || (cover === CoverKind.HardIndestructible && !crystalShard);
    const legacyPropBlocks = isIndestructibleProp(prop);
    const propBlocks = this.strictTransitions ? strategicPropBlocks : legacyPropBlocks;
    const trenchBlocks = this.strictTransitions && this.elevation[i] === ElevationTier.Trench;
    this.blocked[i] = def.blocksGround || propBlocks || trenchBlocks ? 1 : 0;
    this.blocksSight[i] = cover === CoverKind.HardDestructible
      || cover === CoverKind.HardIndestructible ? 1 : 0;

    const propPenalty = isDestructibleProp(prop) ? TREE_SPEED
      : isSoftCoverProp(prop) ? 0.85
      : 1;
    this.costScale[i] = Math.round(Math.max(0, def.speedFactor * propPenalty) * 100);
    // A road is quicker than whatever it was laid over.
    if (this.road[i] && !this.blocked[i]) {
      this.costScale[i] = Math.max(this.costScale[i], Math.round(ROAD_SPEED * 100));
    }
    this.tileChanged?.(x, y);
  }

  recomputeAll(): void {
    for (let y = 0; y < this.size; y++) {
      for (let x = 0; x < this.size; x++) this.recomputeTile(x, y);
    }
  }
}
