/**
 * The map, converted.
 *
 * This is the system that makes "it ends the map" a literal sentence rather
 * than a marketing one. Every tile on the board becomes wasteland in a radial
 * wave from the epicentre, in the order the shockwave reaches it, and the
 * change is permanent for the rest of the match's display.
 *
 * ## Why it writes biomes instead of drawing an overlay
 *
 * The obvious implementation is a second layer painted on top of the terrain.
 * It is also the wrong one. The terrain renderer bakes tiles into chunk render
 * textures and already knows how to repaint a chunk when one tile changes — see
 * `TerrainRenderer.markTileDirty`. Writing a different biome into the array the
 * generator wrote and letting that machinery do its job means the wasteland is
 * *the map* rather than a sheet lying over it: cliffs get wasteland faces, the
 * chunk cache still works, culling still works, and there is no second set of
 * edge rules to keep in sync with the first. See `WASTELAND_BANDS`.
 *
 * ## The wavefront is the whole visual
 *
 * A hard boundary sweeping across the board reads as a rendering artefact — a
 * line of tiles snapping from green to grey, one row at a time. What sells it is
 * a *band* two or three tiles deep where converted and unconverted tiles are
 * interleaved by an ordered dither, so the change arrives as a spreading
 * texture rather than as an edge.
 *
 * The dither is the same Bayer threshold the sprites use for their soft edges —
 * see `bayer` — which is deliberate: the map-scale gradient and the pixel-scale
 * gradient are visibly one idea at two scales, and that is what makes the
 * conversion look authored rather than procedural.
 *
 * ## What it must never do
 *
 * Change the rules. Wasteland tiles have no movement penalty, no cover, no
 * hazard and no buildability, because nothing is alive to be affected by any of
 * those. A "radiation zone" that damaged survivors would be a mechanic smuggled
 * in under a cosmetic ticket, and there are no survivors to damage.
 *
 * ## What stays readable underneath
 *
 * Roads, tracks and worn paths. `GameMap.wear` and `GameMap.tracks` are left
 * exactly as they were, and the renderer multiplies them over whatever biome is
 * underneath — so the routes both armies actually used are still traceable
 * across the glass. That is what makes it feel like *this* map destroyed rather
 * than a different map loaded, and it costs nothing.
 */
import { bayer } from '../render/PixelCanvas';
import {
  Biome, DecalKind, PropKind, WASTELAND_BANDS, WASTELAND_WATER, isWasteland,
} from '../map/BiomeTypes';
import type { GameMap } from '../map/GameMap';
import type { TerrainRenderer } from '../render/TerrainRenderer';
import type { RNG } from '../core/RNG';

/**
 * How deep the interleave band is, in tiles.
 *
 * Two to three tiles. Any thinner and the dither has too few tiles to work with
 * and the edge snaps anyway; any thicker and the wasteland stops looking like it
 * is being *caused* by the ring and starts looking like a slow fade.
 */
export const WAVEFRONT_BAND = 2.6;

/**
 * Where each band ends, as a share of the distance to the furthest corner.
 *
 * Proportional rather than absolute so the five bands read the same way on a
 * 64-tile skirmish map and a 224-tile one. Ground zero is small on purpose —
 * the vitrified centre is the rarest ground on the board and it should look it.
 */
const BAND_EDGES = [0.09, 0.2, 0.42, 0.68, 1] as const;

/**
 * Everything is a typed array, and that is a measured decision.
 *
 * The first version held one `{i, x, y, d, stage}` object per tile and sorted
 * them with a comparator. On a 224-tile map that is fifty thousand objects
 * allocated in a single frame and a five-million-comparison sort, at the exact
 * moment the page is also rendering a full-map camera pull-out — on `/live`,
 * twice, into two split-screen render textures. It was a large part of why the
 * browser tab was running out of memory and dying with "Aw, Snap".
 *
 * What replaced it costs one Int32Array and one Uint8Array, and no comparator
 * at all: the order comes from a counting sort on the *integer* distance from
 * the epicentre. Tiles inside one integer ring are within a tile of each other
 * and the interleave band is 2.6 tiles deep, so their relative order is
 * invisible — the wavefront cannot tell the difference, and the allocation goes
 * from fifty thousand objects to two buffers.
 */

/** Per-tile state through the conversion. Packed into a Uint8Array. */
const enum TileStage {
  Untouched = 0,
  /** In the band: cracked and charred, but still its original biome. */
  Cracked = 1,
  /** Converted. Final. */
  Settled = 2,
}

export class TerrainConversion {
  /** Tile indices, ordered by integer distance from the epicentre. */
  private ordered = new Int32Array(0);
  /** Distance from the epicentre, per tile index. Not per ordered position. */
  private distance = new Float32Array(0);
  /** {@link TileStage}, per tile index. */
  private stage = new Uint8Array(0);
  /** How far into `ordered` the wavefront's leading edge has reached. */
  private cursor = 0;
  /** Tile indices inside the band that have not settled. A few hundred. */
  private band: number[] = [];
  private started = false;
  /** The furthest any tile is from the epicentre. Sets the band boundaries. */
  private extent = 1;

  constructor(
    private readonly map: GameMap,
    private readonly rng: RNG,
    /** Null on a headless world, which converts the map but draws nothing. */
    private readonly terrain: TerrainRenderer | null,
  ) {}

  /**
   * Order every tile by distance from the epicentre, in one linear pass.
   *
   * A counting sort on the integer distance — count the tiles in each ring,
   * prefix-sum the counts into write positions, then place each tile. No
   * comparator, no per-tile object, and O(n) rather than O(n log n).
   *
   * Done once, at the moment the sequence locks, and it is what makes the
   * per-frame cost proportional to the tiles the ring actually crossed this
   * frame rather than to the size of the map.
   */
  begin(gx: number, gy: number): void {
    if (this.started) return;
    this.started = true;

    const size = this.map.size;
    const n = size * size;
    const distance = new Float32Array(n);
    let extent = 1;

    // Pass 1: distances, and how many tiles fall in each integer ring.
    const rings = new Int32Array(Math.ceil(size * 1.5) + 3);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const dx = x - gx;
        const dy = y - gy;
        const d = Math.sqrt(dx * dx + dy * dy);
        distance[y * size + x] = d;
        if (d > extent) extent = d;
        rings[Math.min(rings.length - 1, d | 0)]++;
      }
    }

    // Pass 2: prefix sums, so each ring knows where its block starts.
    let running = 0;
    for (let r = 0; r < rings.length; r++) {
      const count = rings[r];
      rings[r] = running;
      running += count;
    }

    // Pass 3: place every tile into its ring's block.
    const ordered = new Int32Array(n);
    for (let i = 0; i < n; i++) {
      const ring = Math.min(rings.length - 1, distance[i] | 0);
      ordered[rings[ring]++] = i;
    }

    this.ordered = ordered;
    this.distance = distance;
    this.stage = new Uint8Array(n);
    this.extent = extent;
    this.cursor = 0;
    this.band.length = 0;
  }

  /**
   * Advance the wasteland to a radius.
   *
   * Called every tick with a monotonically growing number that trails the
   * shockwave ring by a quarter second — see `CONVERSION_LAG`. Two passes: pull
   * newly-reached tiles into the band and crack them, then settle the ones the
   * dither says have had long enough.
   */
  advance(radius: number): void {
    if (!this.started) return;

    // 1. Everything the front has now reached enters the band.
    while (this.cursor < this.ordered.length
      && this.distance[this.ordered[this.cursor]] <= radius) {
      const i = this.ordered[this.cursor++];
      this.stage[i] = TileStage.Cracked;

      /*
       * The first of the tile's two stages.
       *
       * A tile that went straight from grass to glass in one frame pops. A
       * scorch decal stamped as the front arrives, and the biome written a
       * fraction of a second later once the dither releases it, gives every
       * tile its own little crack-then-settle — and because the release is
       * staggered across the band, the whole front shimmers as it passes.
       *
       * The chunk is deliberately *not* marked dirty here, only on settling.
       * Marking twice made every chunk the wavefront touched rebake twice as
       * often — a chunk rebake is a render-to-texture over 256 tiles, and the
       * band crosses several chunks a second. The crack still appears: the
       * chunk repaints a fraction of a second later for the settle, and by then
       * the decal is already in the map.
       */
      this.map.decal[i] = DecalKind.Scorch;
      this.map.decalVariant[i] = this.rng.int(0, 2);
      this.band.push(i);
    }

    // 2. Settle whatever the dither has released.
    let write = 0;
    for (let read = 0; read < this.band.length; read++) {
      const i = this.band[read];
      const into = (radius - this.distance[i]) / WAVEFRONT_BAND;
      /*
       * The interleave.
       *
       * A tile converts when the front has moved past it by more than its own
       * Bayer threshold's share of the band. Tiles at the same distance
       * therefore flip at different moments in a fixed, repeating pattern — an
       * ordered dither over the map, drawn in tiles instead of pixels.
       *
       * Deterministic on purpose: every page runs this from the same radius and
       * the same tile coordinates, so four views converting the same map arrive
       * at the same interleave without a byte crossing the wire.
       */
      const size = this.map.size;
      if (into < bayer(i % size, (i / size) | 0, 8) && into < 1) {
        this.band[write++] = i;
        continue;
      }
      this.settle(i);
    }
    this.band.length = write;
  }

  /** Finish instantly. For a page that joined the broadcast after the wave. */
  completeNow(): void {
    if (!this.started) return;
    while (this.cursor < this.ordered.length) this.settle(this.ordered[this.cursor++]);
    for (const i of this.band) this.settle(i);
    this.band.length = 0;
  }

  /** True once every tile on the map has been converted. */
  get complete(): boolean {
    return this.started && this.cursor >= this.ordered.length && this.band.length === 0;
  }

  private settle(i: number): void {
    if (this.stage[i] === TileStage.Settled) return;
    this.stage[i] = TileStage.Settled;

    const map = this.map;
    const size = map.size;
    const x = i % size;
    const y = (i / size) | 0;
    const was = map.biome[i] as Biome;
    const band = this.bandAt(this.distance[i]);
    const to = WASTELAND_BANDS[band];

    /*
     * Water.
     *
     * Boiled off to a cracked bed in the inner three bands, and left stagnant
     * and dark at the edge. Handled before the band lookup rather than inside
     * it, because a lake turning into black glass is the one substitution that
     * reads as a bug — water has to visibly have *gone* somewhere.
     *
     * Both substitutes are *wasteland* biomes, and that is not cosmetic. They
     * were `Mud` and `Charred` — `Charred` is a band, but `Mud` is ordinary
     * living ground, so every lake and riverbed on the map stayed unconverted:
     * measured at 9,000 of 9,216 tiles, with two hundred and sixteen of them
     * rendering as somewhere you could still walk. See `WASTELAND_WATER`.
     */
    map.biome[i] = was === Biome.Water ? WASTELAND_WATER[band] : to;

    /*
     * Props: flattened away from the centre, except where a stump is better.
     *
     * A forest in the scorch band leaves black stumps, which is both what
     * happens and the only thing that tells a viewer this used to be woodland.
     * Everything inside that is gone entirely — there is nothing left standing
     * at ground zero, including the evidence.
     */
    const prop = map.prop[i] as PropKind;
    if (prop !== PropKind.None) {
      const wasTree = prop === PropKind.Pine || prop === PropKind.DeadTree;
      if (wasTree && band >= 3) {
        map.prop[i] = PropKind.Stump;
      } else {
        map.prop[i] = PropKind.None;
      }
      // Tall props are depth-sorted sprites rather than baked pixels, so
      // clearing the array is not enough to make the tree go away.
      if (wasTree) this.terrain?.flattenProp(x, y);
    }

    /*
     * The decal.
     *
     * Rubble at the two innermost bands where structures were pulverised,
     * scorch further out, and nothing at the edge — the blight ring is ground
     * that is dying rather than ground that was hit, and stamping it with burn
     * marks would flatten the gradient the five bands exist to produce.
     */
    if (band <= 1) {
      map.decal[i] = DecalKind.Rubble;
      map.decalVariant[i] = this.rng.int(0, 2);
    } else if (band >= 4) {
      map.decal[i] = DecalKind.None;
    }

    /*
     * `wear` and `tracks` are deliberately untouched.
     *
     * They are the ghost of the old map — the routes both armies wore into the
     * ground, still traceable across the glass. See the header.
     */
    map.recomputeTile(x, y);
    this.terrain?.markTileDirty(i);
  }

  /**
   * How many tiles are wasteland, and how many there are.
   *
   * The assertion, not a diagnostic. "Every tile converts" is the one claim in
   * this feature that is trivially checkable and was quietly false — a
   * substitution that landed on an ordinary biome left the map 97.7% converted,
   * which looks finished and is not. Counted rather than eyeballed, because the
   * tiles that get missed are by definition the ones nobody is looking at.
   */
  audit(): { total: number; converted: number; missed: number } {
    const map = this.map;
    const total = map.size * map.size;
    let converted = 0;
    for (let i = 0; i < total; i++) if (isWasteland(map.biome[i] as Biome)) converted++;
    return { total, converted, missed: total - converted };
  }

  /** Which of the five bands a distance falls in. */
  private bandAt(d: number): number {
    const t = d / this.extent;
    for (let i = 0; i < BAND_EDGES.length; i++) if (t <= BAND_EDGES[i]) return i;
    return BAND_EDGES.length - 1;
  }
}
