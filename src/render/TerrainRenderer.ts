/**
 * Terrain rendering.
 *
 * A 96x96 map is ~9,200 tile sprites plus cliffs, decals and ground clutter.
 * Submitting those individually every frame is wasteful, and because each
 * generated tile variant is its own texture they would not batch. So the
 * terrain is baked once into a grid of render textures — one draw call per
 * on-screen chunk instead of thousands.
 *
 * Tall props (pines, dead trees) are deliberately *not* baked: a unit must be
 * able to walk behind them, which means they have to take part in depth
 * sorting. Short clutter is baked, since nothing meaningfully passes behind it.
 *
 * ## Streaming, on a map too large to bake whole
 *
 * A chunk is about a thousand pixels by six hundred — some 2.6 MB of texture —
 * and a 448-tile theatre has 784 of them: two gigabytes, baked at boot, for
 * ground nobody is looking at. So past `EAGER_CHUNKS` the map is *streamed*:
 *
 *   · a chunk is baked when a view first asks for it and reclaimed once no
 *     view has asked for a while, with at most `LIVE_CHUNKS` alive;
 *   · one low-resolution **overview** of the whole map is baked at load and
 *     sits underneath. It is what a wide shot shows — a view of more than
 *     `VIEW_CHUNKS` chunks could not be streamed in any case — and what shows
 *     through for the few frames a freshly cut-to chunk takes to arrive.
 *
 * A map small enough to bake whole still is, exactly as before.
 */
import { Container, Graphics, Renderer, RenderTexture, Sprite } from 'pixi.js';
import { ELEV_STEP, HALF_H, HALF_W, Layer, TILE_H, TILE_W } from '../core/Config';
import { depthKey, gridToScreen } from '../iso/Iso';
import type { GameMap } from '../map/GameMap';
import { Biome, DecalKind, PropKind, isTallPropKind } from '../map/BiomeTypes';
import { TerrainTransition } from '../map/StrategicTerrainTypes';
import type { SpriteLibrary } from './SpriteLibrary';
import type { Sortable } from '../iso/DepthSorter';
import { Colors } from './Palette';

const CHUNK = 16;
/** Maps of this many chunks or fewer (224 tiles) are baked whole at load. */
const EAGER_CHUNKS = 196;
/** Chunk textures alive at once on a streamed map. About 2.6 MB each. */
const LIVE_CHUNKS = 150;
/** A view of more chunks than this is drawn from the overview alone. */
const VIEW_CHUNKS = 90;
/** Frames a chunk may go unasked-for before its texture can be reclaimed. */
const KEEP_FRAMES = 120;
/** Chunks baked per frame while streaming, and when a backlog has built up. */
const STREAM_BUDGET = 3;
const STREAM_BUDGET_BEHIND = 7;
/** Widest the overview texture may be; phones stop at 4096. */
const OVERVIEW_MAX_WIDTH = 3584;

interface ChunkLayout {
  readonly x0: number; readonly y0: number; readonly x1: number; readonly y1: number;
  /** Screen position of the chunk texture's top-left corner. */
  readonly ox: number; readonly oy: number;
  readonly width: number; readonly height: number;
}
const SHADOW_TILES = 3;
const SHADOW_ALPHA = 0.4;
const TILE_DIAMOND = [HALF_W, 0, TILE_W, HALF_H, HALF_W, TILE_H, 0, HALF_H];
const RAMP_FILL = 0x9b7b42;
const RAMP_EDGE = 0xe2c77f;

/** Props that participate in depth sorting rather than being baked in. */
/**
 * What worn ground turns into, per surface.
 *
 * Grass and forest beat down into the yellow-brown mud of a footpath; sand just
 * gets dirtier; rock and mountain go cool and slightly polished rather than
 * muddy, because stone does not churn — it wears smooth and cracks.
 */
/**
 * What each surface turns into under traffic.
 *
 * Multiplied over the grey wear art, so a light touch of it dulls the ground
 * toward this colour and a heavy one replaces it. The greens are deliberately
 * desaturated as well as darkened: pressed-down grass goes yellow-*grey* before
 * it goes brown, and a tint that was purely yellow made the first stage of wear
 * look like spilled sand rather than like flattened turf.
 */
export const WEAR_TINT: Partial<Record<Biome, number>> = {
  [Biome.Grass]: 0xb3a06a,
  [Biome.Forest]: 0xa08c5f,
  [Biome.Plains]: 0xb9a771,
  [Biome.Sand]: 0x9d8355,
  [Biome.Mud]: 0x6f5a3a,
  [Biome.Rock]: 0x9aa2ad,
  [Biome.Mountain]: 0x8d949f,
  [Biome.Snow]: 0xb7b5a7,
  [Biome.Ice]: 0x7695a0,
  [Biome.Rust]: 0x81523a,
  [Biome.Asphalt]: 0x777b7e,
  [Biome.Ashen]: 0x79736a,
  [Biome.Swamp]: 0x5d674e,
  [Biome.Steppe]: 0xafa06d,
  [Biome.Tundra]: 0x8a8e82,
  [Biome.Autumn]: 0xa17a4e,
  [Biome.Volcanic]: 0x665557,
  [Biome.Moss]: 0x74845c,
  [Biome.Concrete]: 0x92928b,
  [Biome.Salt]: 0xbdb5a1,
  [Biome.ConiferForest]: 0x847755,
  [Biome.BirchForest]: 0x968761,
  [Biome.OldGrowth]: 0x75684a,
  [Biome.WetForest]: 0x59634d,
  [Biome.Alpine]: 0x9b926d,
};

/**
 * What tread turns into, from one vehicle to a column.
 *
 * A ramp rather than one colour, because that is the whole request: a tank that
 * crosses clean ground leaves a light brown mark, and a lane that a dozen have
 * used ends up the near-black churn a heavy route deserves. Multiplied over the
 * grey tread art, so these are the colours the marks actually land as.
 */
export const TRACK_TINT = [0xbe9a6c, 0x9a774b, 0x735834, 0x54402a];

/**
 * The same ramp on stone, which does not go brown.
 *
 * Tracks on rock scrape it clean and *lighten* it before they darken it with
 * whatever is being dragged along; a brown rut across a granite ridge reads as
 * a texture error rather than as a track.
 */
export const STONE_TRACK_TINT = [0xc9ced6, 0xa7adb7, 0x878d97, 0x6b7079];

/**
 * Which way the traffic through this tile was going.
 *
 * Wear itself is just a number per tile — it has no idea what a route is. But
 * the neighbours do: a tile in the middle of a path has its worn neighbours
 * lined up along the path, and a tile that has merely been stood on has them
 * scattered. Summing wear along each of the four axes and taking the strongest
 * recovers the direction well enough to point the wheel ruts down the road,
 * which is what makes a run of worn tiles read as one track instead of as a
 * queue of separately scuffed squares.
 */
function trackHeading(map: GameMap, field: Uint16Array, x: number, y: number): number {
  const at = (dx: number, dy: number): number => {
    const nx = x + dx;
    const ny = y + dy;
    return map.inBounds(nx, ny) ? field[map.idx(nx, ny)] : 0;
  };
  const axes = [
    at(1, 0) + at(-1, 0),
    at(0, 1) + at(0, -1),
    at(1, 1) + at(-1, -1),
    at(1, -1) + at(-1, 1),
  ];
  let best = 0;
  for (let i = 1; i < axes.length; i++) if (axes[i] > axes[best]) best = i;
  return best;
}

export interface PropInstance extends Sortable {
  gx: number;
  gy: number;
}

export class TerrainRenderer {
  readonly container = new Container();
  /** Tall props, handed to the entity layer's depth sorter. */
  readonly props: PropInstance[] = [];

  /** Where every chunk goes, baked or not. Row-major, so index order is painter's order. */
  private readonly layout: ChunkLayout[] = [];
  /** Null for a chunk that is not currently baked. */
  private chunkSprites: (Sprite | null)[] = [];
  /** Chunk render targets, kept so a chunk can be redrawn without reallocating. */
  private chunkTextures: (RenderTexture | null)[] = [];
  /** Chunks whose ground has changed appearance and need redrawing. */
  private readonly dirty = new Set<number>();

  /** True when the map is too large to bake whole. */
  private streaming = false;
  /** The frame each chunk was last asked for by any view. */
  private wantedAt: Int32Array = new Int32Array(0);
  /** Asked for and not yet baked. */
  private readonly pending = new Set<number>();
  private liveCount = 0;
  private frame = 0;

  /** The whole map at low resolution, under the chunks. Streaming only. */
  private overview: RenderTexture | null = null;
  private overviewSprite: Sprite | null = null;
  private overviewScale = 1;
  private mapMinX = 0;
  private mapMinY = 0;
  /** Targets for halving a chunk down to the overview's scale, reused. */
  private readonly steps: RenderTexture[] = [];
  private readonly stepSprite = new Sprite();

  constructor(
    private readonly map: GameMap,
    private readonly lib: SpriteLibrary,
  ) {
    // Chunks arrive in any order once they stream, and must still overlap in
    // row order: a later row's cliffs stand in front of an earlier row's ground.
    this.container.sortableChildren = true;
  }

  /** Bake the terrain. Call once, after the map is generated. */
  bake(renderer: Renderer): void {
    this.prepare();
    if (this.streaming) {
      for (let i = 0; i < this.layout.length; i++) this.paintOverview(renderer, i);
    } else {
      for (let i = 0; i < this.layout.length; i++) this.bakeChunk(renderer, i);
    }
    this.collectTallProps();
  }

  /**
   * The same, yielding to the page as it goes.
   *
   * A theatre map's overview is 784 chunks drawn and halved three times each —
   * a few seconds of work, and a few seconds of a frozen loading bar if it is
   * done in one go.
   */
  async bakeAsync(
    renderer: Renderer, onProgress?: (done: number, total: number) => void,
  ): Promise<void> {
    this.prepare();
    const total = this.layout.length;
    for (let i = 0; i < total; i++) {
      if (this.streaming) this.paintOverview(renderer, i);
      else this.bakeChunk(renderer, i);
      if (i % 12 === 11) {
        onProgress?.(i + 1, total);
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      }
    }
    this.collectTallProps();
  }

  /** Work out where every chunk goes, and whether this map streams. */
  private prepare(): void {
    const size = this.map.size;
    const perSide = Math.ceil(size / CHUNK);
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    for (let cy = 0; cy < perSide; cy++) {
      for (let cx = 0; cx < perSide; cx++) {
        const x0 = cx * CHUNK;
        const y0 = cy * CHUNK;
        const x1 = Math.min(size, x0 + CHUNK);
        const y1 = Math.min(size, y0 + CHUNK);

        // Screen-space extents of this chunk, allowing for elevation and cliffs.
        let maxElev = 0;
        for (let y = y0; y < y1; y++) {
          for (let x = x0; x < x1; x++) maxElev = Math.max(maxElev, this.map.elevationAt(x, y));
        }
        const ox = (x0 - (y1 - 1)) * HALF_W - HALF_W;
        const right = ((x1 - 1) - y0) * HALF_W + HALF_W;
        const oy = (x0 + y0) * HALF_H - maxElev * ELEV_STEP;
        const bottom = ((x1 - 1) + (y1 - 1)) * HALF_H + TILE_H + ELEV_STEP * 3 + 8;
        this.layout.push({
          x0, y0, x1, y1, ox, oy,
          width: Math.ceil(right - ox), height: Math.ceil(bottom - oy),
        });
        minX = Math.min(minX, ox);
        minY = Math.min(minY, oy);
        maxX = Math.max(maxX, right);
        maxY = Math.max(maxY, bottom);
      }
    }

    const count = this.layout.length;
    this.chunkSprites = new Array(count).fill(null);
    this.chunkTextures = new Array(count).fill(null);
    this.wantedAt = new Int32Array(count).fill(-KEEP_FRAMES * 2);
    this.streaming = count > EAGER_CHUNKS;
    if (!this.streaming) return;

    // A power-of-two reduction, so it can be reached by clean halvings.
    let halvings = 0;
    while ((maxX - minX) / (1 << halvings) > OVERVIEW_MAX_WIDTH) halvings++;
    this.overviewScale = 1 / (1 << halvings);
    this.mapMinX = minX;
    this.mapMinY = minY;
    this.overview = RenderTexture.create({
      width: Math.ceil((maxX - minX) * this.overviewScale),
      height: Math.ceil((maxY - minY) * this.overviewScale),
      scaleMode: 'linear',
    });
    this.overviewSprite = new Sprite(this.overview);
    this.overviewSprite.position.set(minX, minY);
    this.overviewSprite.scale.set(1 / this.overviewScale);
    this.overviewSprite.zIndex = -1;
    this.container.addChild(this.overviewSprite);

    // One target per halving, each sized for the largest chunk at that step.
    let widest = 0;
    let tallest = 0;
    for (const chunk of this.layout) {
      widest = Math.max(widest, chunk.width);
      tallest = Math.max(tallest, chunk.height);
    }
    for (let step = 0; step < halvings; step++) {
      this.steps.push(RenderTexture.create({
        width: Math.ceil(widest / (1 << step)),
        height: Math.ceil(tallest / (1 << step)),
        scaleMode: 'linear',
      }));
    }
  }

  /** Draw one chunk's tiles into the scratch container, at its own origin. */
  private drawChunk(index: number): Container {
    const chunk = this.layout[index];
    const scratch = this.scratch;
    // Painter's order within a chunk is simply the screen row.
    for (let y = chunk.y0; y < chunk.y1; y++) {
      for (let x = chunk.x0; x < chunk.x1; x++) {
        this.drawTile(scratch, x, y, chunk.ox, chunk.oy);
      }
    }
    return scratch;
  }

  private clearScratch(): void {
    for (const child of this.scratch.removeChildren()) child.destroy();
  }

  private bakeChunk(renderer: Renderer, index: number): void {
    const chunk = this.layout[index];
    const scratch = this.drawChunk(index);
    const texture = RenderTexture.create({
      width: chunk.width, height: chunk.height, scaleMode: 'nearest',
    });
    renderer.render({ container: scratch, target: texture, clear: true });
    this.clearScratch();

    const sprite = new Sprite(texture);
    sprite.position.set(chunk.ox, chunk.oy);
    sprite.zIndex = index;
    this.container.addChild(sprite);
    this.chunkSprites[index] = sprite;
    this.chunkTextures[index] = texture;
    this.liveCount++;
  }

  private dropChunk(index: number): void {
    const sprite = this.chunkSprites[index];
    if (!sprite) return;
    sprite.removeFromParent();
    sprite.destroy();
    this.chunkTextures[index]?.destroy(true);
    this.chunkSprites[index] = null;
    this.chunkTextures[index] = null;
    this.liveCount--;
  }

  /**
   * Draw one chunk into the overview.
   *
   * Reduced by repeated halving through linearly-filtered targets, which is a
   * proper box filter. Drawing pixel art straight to an eighth of its size
   * samples one texel in sixty-four and the result is noise — a forest comes
   * out as speckle rather than as a darker green.
   */
  private paintOverview(renderer: Renderer, index: number): void {
    if (!this.overview) return;
    const chunk = this.layout[index];
    const scratch = this.drawChunk(index);
    const destX = (chunk.ox - this.mapMinX) * this.overviewScale;
    const destY = (chunk.oy - this.mapMinY) * this.overviewScale;

    if (this.steps.length === 0) {
      scratch.position.set(destX, destY);
      renderer.render({ container: scratch, target: this.overview, clear: false });
      scratch.position.set(0, 0);
      this.clearScratch();
      return;
    }

    renderer.render({ container: scratch, target: this.steps[0], clear: true });
    this.clearScratch();
    const sprite = this.stepSprite;
    sprite.scale.set(0.5);
    for (let step = 0; step < this.steps.length; step++) {
      sprite.texture = this.steps[step];
      const last = step === this.steps.length - 1;
      sprite.position.set(last ? destX : 0, last ? destY : 0);
      renderer.render({
        container: sprite,
        target: last ? this.overview : this.steps[step + 1],
        clear: !last,
      });
    }
  }

  /**
   * Mark the chunk containing a tile for redrawing.
   *
   * Terrain is baked into chunk textures, so a single tile changing appearance
   * means redrawing everything around it. That is only affordable because it is
   * rare — wear is reported when a tile crosses a visible threshold, not when
   * its counter moves.
   */
  markTileDirty(index: number): void {
    const size = this.map.size;
    const x = index % size;
    const y = (index / size) | 0;
    const perSide = Math.ceil(size / CHUNK);
    const chunk = ((y / CHUNK) | 0) * perSide + ((x / CHUNK) | 0);
    if (chunk >= 0 && chunk < this.layout.length) this.dirty.add(chunk);
  }

  /**
   * Redraw at most `budget` changed chunks.
   *
   * Throttled hard and deliberately. A chunk is a full render-to-texture pass
   * over a few hundred tiles, and a busy front can dirty a dozen chunks in a
   * second; doing them all on the frame they arrive would stutter the picture
   * to repaint ground the viewer has not looked at yet. One a frame keeps up
   * with any real battle and costs nothing anybody can see.
   */
  rebakeDirty(renderer: Renderer, budget = 1): void {
    if (this.dirty.size === 0) return;
    let done = 0;
    for (const chunk of this.dirty) {
      if (done >= budget) break;
      this.dirty.delete(chunk);
      done++;

      /*
       * One scratch container, reused, and its children destroyed rather than
       * the container with them.
       *
       * A rebake is a few hundred sprites; at one chunk a frame that is
       * invisible, and during the apocalypse's terrain conversion it is six
       * chunks a frame for six seconds — some fifty thousand Containers and
       * Sprites allocated and thrown away, on the frames where the page is
       * already rendering a full-map pull-out twice into split-screen textures.
       * That churn was a real contributor to tabs dying with "Aw, Snap".
       */
      const texture = this.chunkTextures[chunk];
      if (texture) {
        renderer.render({ container: this.drawChunk(chunk), target: texture, clear: true });
        this.clearScratch();
      }
      // The overview is the only picture of a chunk that is not baked, and the
      // wide shot of one that is.
      if (this.streaming) this.paintOverview(renderer, chunk);
    }
  }

  /**
   * Bake what the views asked for last frame, and reclaim what none has asked
   * for in a while. Call once a frame; does nothing on a map baked whole.
   */
  stream(renderer: Renderer): void {
    if (!this.streaming) return;
    this.frame++;

    let budget = this.pending.size > STREAM_BUDGET * 4 ? STREAM_BUDGET_BEHIND : STREAM_BUDGET;
    for (const index of this.pending) {
      if (budget <= 0) break;
      this.pending.delete(index);
      // Asked for and then scrolled away from before its turn came.
      if (this.frame - this.wantedAt[index] > 2 || this.chunkSprites[index]) continue;
      this.bakeChunk(renderer, index);
      budget--;
    }

    if (this.liveCount <= LIVE_CHUNKS) return;
    // Over the cap: the chunks nobody has looked at for longest go first.
    const idle: number[] = [];
    for (let i = 0; i < this.chunkSprites.length; i++) {
      if (this.chunkSprites[i] && this.frame - this.wantedAt[i] > KEEP_FRAMES) idle.push(i);
    }
    idle.sort((p, q) => this.wantedAt[p] - this.wantedAt[q]);
    for (const index of idle) {
      if (this.liveCount <= LIVE_CHUNKS) break;
      this.dropChunk(index);
    }
  }

  /**
   * A view wants the ground inside `bounds`.
   *
   * @returns false when the view is too wide to be drawn from chunks at all,
   *   and the overview is its picture.
   */
  private request(bounds: { x0: number; y0: number; x1: number; y1: number }): boolean {
    const perSide = Math.ceil(this.map.size / CHUNK);
    const cx0 = Math.max(0, Math.floor(bounds.x0 / CHUNK));
    const cy0 = Math.max(0, Math.floor(bounds.y0 / CHUNK));
    const cx1 = Math.min(perSide - 1, Math.floor(bounds.x1 / CHUNK));
    const cy1 = Math.min(perSide - 1, Math.floor(bounds.y1 / CHUNK));
    if (cx1 < cx0 || cy1 < cy0) return true;
    if ((cx1 - cx0 + 1) * (cy1 - cy0 + 1) > VIEW_CHUNKS) return false;
    for (let cy = cy0; cy <= cy1; cy++) {
      for (let cx = cx0; cx <= cx1; cx++) {
        const index = cy * perSide + cx;
        this.wantedAt[index] = this.frame;
        if (!this.chunkSprites[index]) this.pending.add(index);
      }
    }
    return true;
  }

  /** Reused across rebakes. See {@link rebakeDirty}. */
  private readonly scratch = new Container();

  private drawTile(scratch: Container, x: number, y: number, ox: number, oy: number): void {
    const map = this.map;
    const i = map.idx(x, y);
    const biome = map.biome[i] as Biome;
    const elev = map.elevation[i];
    const screen = gridToScreen(x, y, elev);

    // Cliff face, drawn first so the tile top overlaps its upper edge.
    const southEast = map.elevationAt(x + 1, y);
    const southWest = map.elevationAt(x, y + 1);
    const drop = elev - Math.min(southEast, southWest);
    if (drop > 0 && map.transition[i] !== TerrainTransition.Ramp) {
      const cliffSet = this.lib.cliffs[biome];
      const cliff = new Sprite(cliffSet[Math.min(cliffSet.length - 1, drop - 1)]);
      cliff.position.set(screen.x - HALF_W - ox, screen.y - oy);
      scratch.addChild(cliff);
    }

    const variants = this.lib.terrain[biome];
    const tile = new Sprite(variants[map.variant[i] % variants.length]);
    tile.position.set(screen.x - HALF_W - ox, screen.y - oy);
    scratch.addChild(tile);

    // A restrained five-tile survey grid keeps the battlefield's scale readable.
    if (x % 5 === 0 || y % 5 === 0) {
      const grid = new Graphics();
      if (x % 5 === 0) grid.moveTo(HALF_W, 0).lineTo(0, HALF_H);
      if (y % 5 === 0) grid.moveTo(HALF_W, 0).lineTo(TILE_W, HALF_H);
      grid.stroke({
        color: Colors.outline,
        width: 1,
        alpha: 0.055,
      });
      grid.position.set(screen.x - HALF_W - ox, screen.y - oy);
      scratch.addChild(grid);
    }

    /*
     * Ground wear, over the tile and under everything else.
     *
     * Tinted rather than drawn per biome: the overlay art is grey, so the same
     * three sprites become churned yellow mud on grass, dirtied sand on a beach
     * and scuffed, polished stone on rock. Craters and scorch still sit on top,
     * because a shell hole is a thing that happened *to* the path.
     */
    const level = map.wearLevel(i);
    if (level > 0 && biome !== Biome.Water) {
      const set = this.lib.wear[level - 1];
      const sprite = new Sprite(set[(x * 7 + y * 3) % set.length]);
      sprite.tint = WEAR_TINT[biome] ?? 0xb59a5c;
      sprite.position.set(screen.x - HALF_W - ox, screen.y - oy);
      scratch.addChild(sprite);
    }

    /*
     * Tread, over the worn ground and under everything else.
     *
     * Drawn from its own counter with its own colour ramp, so one tank crossing
     * untouched grass shows a light brown pair of marks even though the ground
     * itself has barely registered it — and the same tile goes black if a column
     * keeps using the line.
     */
    const tread = map.trackLevel(i);
    if (tread > 0 && biome !== Biome.Water) {
      const set = this.lib.tracks[tread - 1];
      const sprite = new Sprite(set[trackHeading(map, map.tracks, x, y) % set.length]);
      const stone = biome === Biome.Rock || biome === Biome.Mountain;
      sprite.tint = (stone ? STONE_TRACK_TINT : TRACK_TINT)[tread - 1];
      sprite.position.set(screen.x - HALF_W - ox, screen.y - oy);
      scratch.addChild(sprite);
    }

    const decal = map.decal[i] as DecalKind;
    if (decal !== DecalKind.None) {
      const set = this.lib.decals[decal];
      const sprite = new Sprite(set[map.decalVariant[i] % set.length]);
      sprite.position.set(screen.x - HALF_W - ox, screen.y - oy);
      scratch.addChild(sprite);
    }

    // Elevation uses one canonical NW light: Z1 projects two tiles, Z2 three.
    if (this.receivesElevationShadow(x, y, elev)) {
      const shadow = new Graphics()
        .poly(TILE_DIAMOND)
        .fill({ color: Colors.shadow, alpha: SHADOW_ALPHA });
      shadow.position.set(screen.x - HALF_W - ox, screen.y - oy);
      scratch.addChild(shadow);
    }

    // Ramps are authored portals, never an implied passable part of a cliff.
    if (map.transition[i] === TerrainTransition.Ramp) {
      this.drawRampMarking(scratch, x, y, elev, screen.x - HALF_W - ox, screen.y - oy);
    }

    const prop = map.prop[i] as PropKind;
    if (prop !== PropKind.None && !isTallPropKind(prop)) {
      const set = this.lib.props[prop];
      const variant = map.propVariant[i] % set.length;
      const pivot = this.lib.propPivots[prop][variant];
      const sprite = new Sprite(set[variant]);
      sprite.position.set(
        screen.x - ox - pivot.x,
        screen.y + HALF_H - oy - pivot.y,
      );
      scratch.addChild(sprite);
    }
  }

  /** True when a higher tile to the north-west projects onto this tile. */
  private receivesElevationShadow(x: number, y: number, elevation: number): boolean {
    for (let distance = 1; distance <= SHADOW_TILES; distance++) {
      const casterX = x - distance;
      if (!this.map.inBounds(casterX, y)) continue;
      const casterElevation = this.map.elevationAt(casterX, y);
      if (casterElevation <= elevation) continue;
      const reach = casterElevation >= 2 ? 3 : 2;
      if (distance <= reach) return true;
    }
    return false;
  }

  /** Find the height-changing cardinal axis for a marked ramp tile. */
  private rampAxis(x: number, y: number, elevation: number): readonly [number, number] {
    const neighbours = [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ] as const;

    for (const [dx, dy] of neighbours) {
      const nx = x + dx;
      const ny = y + dy;
      if (!this.map.inBounds(nx, ny)) continue;
      const neighbour = this.map.idx(nx, ny);
      if (this.map.transition[neighbour] !== TerrainTransition.Ramp) continue;
      if (this.map.elevation[neighbour] !== elevation) return [dx, dy];
    }

    // Defensive fallback for legacy maps whose other half was not tagged.
    for (const [dx, dy] of neighbours) {
      if (!this.map.inBounds(x + dx, y + dy)) continue;
      if (this.map.elevationAt(x + dx, y + dy) !== elevation) return [dx, dy];
    }
    return [1, 0];
  }

  /** Muted ochre bed, rails and cross-ties make a portal legible at any zoom. */
  private drawRampMarking(
    scratch: Container,
    x: number,
    y: number,
    elevation: number,
    screenX: number,
    screenY: number,
  ): void {
    const [dx, dy] = this.rampAxis(x, y, elevation);
    const screenDx = (dx - dy) * HALF_W;
    const screenDy = (dx + dy) * HALF_H;
    const length = Math.hypot(screenDx, screenDy);
    const ux = screenDx / length;
    const uy = screenDy / length;
    const nx = -uy;
    const ny = ux;
    const centreX = HALF_W;
    const centreY = HALF_H;
    const ramp = new Graphics()
      .poly(TILE_DIAMOND)
      .fill({ color: RAMP_FILL, alpha: 0.28 });

    for (const side of [-1, 1]) {
      ramp
        .moveTo(centreX - ux * 13 + nx * side * 3, centreY - uy * 13 + ny * side * 3)
        .lineTo(centreX + ux * 13 + nx * side * 3, centreY + uy * 13 + ny * side * 3);
    }
    for (const along of [-7, 0, 7]) {
      ramp
        .moveTo(centreX + ux * along - nx * 4, centreY + uy * along - ny * 4)
        .lineTo(centreX + ux * along + nx * 4, centreY + uy * along + ny * 4);
    }
    ramp.stroke({ color: RAMP_EDGE, width: 1, alpha: 0.7 });
    ramp.position.set(screenX, screenY);
    scratch.addChild(ramp);
  }

  /** Build sortable sprites for the props that units must be able to hide behind. */
  private collectTallProps(): void {
    const map = this.map;
    for (let y = 0; y < map.size; y++) {
      for (let x = 0; x < map.size; x++) {
        const i = map.idx(x, y);
        const prop = map.prop[i] as PropKind;
        if (prop === PropKind.None || !isTallPropKind(prop)) continue;

        const set = this.lib.props[prop];
        const variant = map.propVariant[i] % set.length;
        const pivot = this.lib.propPivots[prop][variant];
        const sprite = new Sprite(set[variant]);
        sprite.anchor.set(pivot.x / sprite.texture.width, pivot.y / sprite.texture.height);

        const screen = gridToScreen(x, y, map.elevation[i]);
        sprite.position.set(Math.round(screen.x), Math.round(screen.y + HALF_H));

        const instance: PropInstance = {
          view: sprite,
          depth: depthKey(x, y, Layer.Entity, -10),
          visible: true,
          gx: x,
          gy: y,
        };
        this.props.push(instance);
        const key = i;
        const bucket = this.propIndex.get(key);
        if (bucket) bucket.push(instance);
        else this.propIndex.set(key, [instance]);
      }
    }
  }

  /**
   * Take a tall prop off the board for good.
   *
   * Clearing `GameMap.prop` is not enough for pines and dead trees: they are
   * depth-sorted sprites collected once at load — see {@link collectTallProps} —
   * rather than pixels baked into a chunk, so a tree whose tile has been
   * converted to ash would otherwise still be standing on it.
   *
   * Only the apocalypse uses this. Nothing in an ordinary match removes a tree,
   * which is why the collection was allowed to be one-shot in the first place.
   * See `TerrainConversion`.
   */
  flattenProp(x: number, y: number): void {
    const key = y * this.map.size + x;
    const here = this.propIndex.get(key);
    if (!here) return;
    this.propIndex.delete(key);

    for (const prop of here) {
      const at = this.props.indexOf(prop);
      if (at >= 0) this.props.splice(at, 1);
      /*
       * Told *before* the view is destroyed, and that ordering is the bug.
       *
       * `World` keeps every tall prop in its depth-sort list as well, so
       * destroying the sprite here left the world holding a dead Container —
       * and the next frame's `cull` set `.visible` on it and threw. The whole
       * page froze on the first frame of the shockwave, with the fireball drawn
       * and nothing after it ever running again.
       */
      this.onPropRemoved?.(prop);
      prop.view.removeFromParent();
      prop.view.destroy();
    }
  }

  /**
   * Told when a prop leaves the board, so anything else holding it can let go.
   *
   * Only the apocalypse removes scenery, which is why the collection was
   * allowed to be one-shot in the first place — and why nothing was watching
   * for it going away again.
   */
  onPropRemoved: ((prop: PropInstance) => void) | null = null;

  /**
   * Tall props by tile index.
   *
   * Built with the collection. Without it, flattening the map meant a linear
   * scan of every prop per tile — on a forested 224-tile map that is ten
   * thousand props scanned ten thousand times, in the six seconds that are
   * already the heaviest frame budget in the product.
   */
  private readonly propIndex = new Map<number, PropInstance[]>();

  /** Hide chunks and props outside a view's grid window. */
  cull(bounds: { x0: number; y0: number; x1: number; y1: number }): void {
    // On a streamed map this is also where a view says what it needs.
    const close = !this.streaming || this.request(bounds);
    for (let i = 0; i < this.chunkSprites.length; i++) {
      const sprite = this.chunkSprites[i];
      if (!sprite) continue;
      const c = this.layout[i];
      sprite.visible = close
        && c.x1 >= bounds.x0 && c.x0 <= bounds.x1 && c.y1 >= bounds.y0 && c.y0 <= bounds.y1;
    }

    for (const prop of this.props) {
      prop.visible =
        prop.gx >= bounds.x0 - 2 && prop.gx <= bounds.x1 + 2 &&
        prop.gy >= bounds.y0 - 2 && prop.gy <= bounds.y1 + 2;
    }
  }

  /** Total baked texture area, reported in the debug overlay. */
  get bakedPixels(): number {
    let total = this.overview ? this.overview.width * this.overview.height : 0;
    for (const sprite of this.chunkSprites) {
      if (sprite) total += sprite.texture.width * sprite.texture.height;
    }
    return total;
  }

  /** Chunks baked right now, and how many a view is still waiting on. */
  get streamState(): { streaming: boolean; live: number; pending: number; total: number } {
    return {
      streaming: this.streaming, live: this.liveCount,
      pending: this.pending.size, total: this.layout.length,
    };
  }

  destroy(): void {
    for (const texture of this.chunkTextures) texture?.destroy(true);
    this.overview?.destroy(true);
    for (const step of this.steps) step.destroy(true);
    this.container.destroy({ children: true });
  }
}

/** Screen size of the whole map, used to frame the minimap. */
export function mapPixelSize(size: number): { width: number; height: number } {
  return { width: size * TILE_W, height: size * TILE_H + ELEV_STEP * 6 };
}
