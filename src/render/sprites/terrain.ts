/**
 * Terrain, cliff and scatter-prop sprite generation.
 *
 * Each biome gets several tile variants so large expanses don't visibly tile.
 * Variants move a small vocabulary of hard pixel clusters and ordered-dither
 * patches around the diamond, which is how the era's artists made a tiny tile
 * feel authored without smoothing it into photographic noise.
 */
import { PixelCanvas, bayer } from '../PixelCanvas';
import { Colors, step } from '../Palette';
import { TILE_W, TILE_H, ELEV_STEP } from '../../core/Config';
import { TAU } from '../../core/MathUtils';
import type { RNG } from '../../core/RNG';
import { Biome, biomeDef, DecalKind, PropKind } from '../../map/BiomeTypes';

const HALF_W = TILE_W / 2;
const HALF_H = TILE_H / 2;
/** Eight hand-pixelled variants keep broad fields from resolving into a stamp grid. */
export const TERRAIN_VARIANTS = 8;

/** Lower boundary of the tile diamond for a given column, used by cliff faces. */
function diamondBottomY(x: number): number {
  return x < HALF_W
    ? HALF_H + (x * HALF_H) / HALF_W
    : TILE_H - 1 - ((x - HALF_W) * HALF_H) / HALF_W;
}

/** Paint clipped, palette-pure regions with ordered-dithered edges. */
function paintBroadPatches(
  px: PixelCanvas,
  rng: RNG,
  count: number,
  dark: number,
  light: number,
  darkAlpha = 44,
  lightAlpha = 30,
): void {
  for (let patch = 0; patch < count; patch++) {
    const cx = HALF_W + rng.int(-22, 22);
    const cy = rng.int(5, TILE_H - 6);
    const rx = rng.int(7, 14);
    const ry = rng.int(3, 7);
    const color = rng.bool(0.62) ? dark : light;
    const alpha = color === dark ? darkAlpha : lightAlpha;
    // The centre never exceeds a little over one pixel in three. Stronger
    // coverage turned snow and ice into television static at survey zoom.
    const density = Math.min(0.4, 0.12 + alpha / 250);
    for (let y = cy - ry; y <= cy + ry; y++) {
      for (let x = cx - rx; x <= cx + rx; x++) {
        const dx = (x - cx) / rx;
        const dy = (y - cy) / ry;
        const radial = dx * dx + dy * dy;
        if (radial > 1 || px.get(x, y) < 0) continue;
        const edge = Math.min(1, (1 - radial) * 2.5);
        if (bayer(x + patch * 3, y + patch, 4) < density * edge) px.px(x, y, color);
      }
    }
  }
}

/**
 * Era-correct ground grain: opaque two- and three-pixel marks, never full-screen
 * noise and never a filtered gradient. The clusters are deliberately sparse
 * enough that units keep first visual priority, but dense enough that a field
 * still reads as soil when the camera is close.
 */
function paintRetroGrain(px: PixelCanvas, rng: RNG, dark: number, light: number, amount = 16): void {
  const clusters = Math.max(4, Math.round(amount * 0.65));
  for (let i = 0; i < clusters; i++) {
    const x = HALF_W + rng.int(-25, 25);
    const y = rng.int(5, TILE_H - 6);
    if (px.get(x, y) < 0) continue;
    const color = rng.bool(0.68) ? dark : light;
    const width = rng.bool(0.7) ? 2 : 3;
    for (let dx = 0; dx < width; dx++) if (px.get(x + dx, y) >= 0) px.px(x + dx, y, color);
    if (rng.bool(0.35) && px.get(x + (width >> 1), y + 1) >= 0) {
      px.px(x + (width >> 1), y + 1, color);
    }
  }
}

/** One terrain tile top: a 64x32 diamond with per-biome texture. */
export function drawTileTop(biome: Biome, rng: RNG, variant: number): PixelCanvas {
  const px = new PixelCanvas(TILE_W, TILE_H);
  const def = biomeDef(biome);
  const r = def.ramp;

  // One quiet mid-tone. Lighting is ordered dither between authored ramp steps,
  // never an alpha wash that invents hundreds of soft in-between colours.
  for (let y = 0; y < TILE_H; y++) {
    const t = y < HALF_H ? y / HALF_H : (TILE_H - y) / HALF_H;
    const span = Math.round(HALF_W * t);
    const northLight = Math.max(0, 1 - y / HALF_H);
    const southShade = Math.max(0, (y - (TILE_H - 7)) / 7);
    for (let x = -span; x <= span; x++) {
      const screenX = HALF_W + x;
      px.px(screenX, y, step(r, 2));
      if (bayer(screenX + variant * 3, y + variant, 4) < northLight * 0.22) {
        px.px(screenX, y, step(r, 3));
      }
      if (bayer(screenX + variant, y + variant * 3, 4) < southShade * 0.28) {
        px.px(screenX, y, step(r, 1));
      }
    }
  }


  switch (biome) {
    case Biome.Water: {
      // Horizontal wave bands plus a couple of specular glints.
      for (let y = 2; y < TILE_H - 2; y += 3) {
        const offset = ((variant * 7 + y * 5) % 11) - 5;
        const t = y < HALF_H ? y / HALF_H : (TILE_H - y) / HALF_H;
        const span = Math.round(HALF_W * t) - 4;
        if (span <= 0) continue;
        for (let x = -span; x <= span; x++) {
          const wave = Math.sin((x + offset + variant * 3) * 0.35) > 0.55;
          if (wave) px.px(HALF_W + x, y, step(r, 4));
        }
      }
      break;
    }
    case Biome.Forest: {
      // Canopy shadow reads as pooled regions, not salt-and-pepper noise.
      paintBroadPatches(px, rng, 3, step(r, 1), step(r, 3), 48, 30);
      paintRetroGrain(px, rng, step(r, 0), step(r, 4), 20);
      break;
    }
    case Biome.ConiferForest: {
      paintBroadPatches(px, rng, 5, step(r, 0), step(r, 3), 52, 24);
      // Needle litter lies in short, similarly oriented strokes.
      for (let i = 0; i < 18; i++) {
        const x = HALF_W + rng.int(-22, 22);
        const y = rng.int(7, 24);
        if (px.get(x, y) >= 0) px.line(x, y, x + rng.int(1, 3), y + 1, step(r, rng.bool(0.72) ? 1 : 4), 110);
      }
      break;
    }
    case Biome.BirchForest: {
      paintBroadPatches(px, rng, 4, step(r, 1), step(r, 4), 42, 26);
      const litter = [0x8b8061, 0xa29570, 0x5f6848, 0xc0b58f];
      for (let i = 0; i < 15; i++) {
        const x = HALF_W + rng.int(-22, 22);
        const y = rng.int(7, 24);
        if (px.get(x, y) >= 0) px.fillRect(x, y, rng.int(1, 2), 1, rng.pick(litter), rng.int(70, 125));
      }
      break;
    }
    case Biome.OldGrowth: {
      paintBroadPatches(px, rng, 6, step(r, 0), step(r, 3), 58, 24);
      // Exposed roots and fallen bark make old woodland read at map scale.
      for (let i = 0; i < 4; i++) {
        const x = HALF_W + rng.int(-17, 17);
        const y = rng.int(9, 22);
        px.line(x, y, x + rng.int(-8, 8), y + rng.int(-2, 2), rng.bool() ? 0x2d241a : step(r, 4), 120);
      }
      paintRetroGrain(px, rng, step(r, 0), step(r, 4), 20);
      break;
    }
    case Biome.WetForest: {
      paintBroadPatches(px, rng, 5, step(r, 0), step(r, 3), 58, 28);
      for (let i = 0; i < 4; i++) {
        const x = HALF_W + rng.int(-18, 18);
        const y = rng.int(8, 23);
        px.fillEllipse(x, y, rng.int(2, 5), 1, 0x183a3d, 120);
        px.px(x - 1, y, step(r, 4), 95);
      }
      paintRetroGrain(px, rng, step(r, 0), step(r, 4), 15);
      break;
    }
    case Biome.Alpine: {
      paintBroadPatches(px, rng, 4, step(r, 1), step(r, 3), 34, 24);
      for (let i = 0; i < 10; i++) {
        const x = HALF_W + rng.int(-22, 22);
        const y = rng.int(7, 24);
        if (px.get(x, y) < 0) continue;
        px.px(x, y, rng.bool(0.7) ? 0x889078 : 0xb9b28b, 120);
        if (rng.bool(0.3)) px.px(x, y - 1, 0xc5b86d, 135);
      }
      break;
    }
    case Biome.Mountain:
    case Biome.Rock: {
      paintBroadPatches(px, rng, 2, step(r, 1), step(r, 3), 42, 26);
      // A few short fracture lines.
      for (let i = 0; i < 3; i++) {
        const sx = HALF_W + rng.int(-18, 18);
        const sy = rng.int(6, TILE_H - 8);
        px.line(sx, sy, sx + rng.int(-7, 7), sy + rng.int(-3, 3), step(r, 0), 105);
      }
      paintRetroGrain(px, rng, step(r, 0), step(r, 4), 16);
      break;
    }
    case Biome.Mud: {
      paintBroadPatches(px, rng, 2, step(r, 0), step(r, 3), 40, 22);
      // Standing water glints.
      for (let i = 0; i < 2; i++) {
        px.fillEllipse(HALF_W + rng.int(-14, 14), rng.int(10, 22), rng.int(2, 5), 2, 0x2a3c46, 100);
      }
      paintRetroGrain(px, rng, step(r, 0), step(r, 3), 14);
      break;
    }
    case Biome.Sand: {
      paintBroadPatches(px, rng, 2, step(r, 1), step(r, 3), 28, 22);
      // Wind ripples.
      for (let y = 8; y < TILE_H - 6; y += 5) {
        const span = Math.round(HALF_W * (y < HALF_H ? y / HALF_H : (TILE_H - y) / HALF_H)) - 8;
        if (span > 2) px.line(HALF_W - span, y, HALF_W + span, y + 1, step(r, 3), 45);
      }
      paintRetroGrain(px, rng, step(r, 1), step(r, 4), 13);
      break;
    }
    case Biome.Snow: {
      paintBroadPatches(px, rng, 3, step(r, 1), step(r, 3), 30, 28);
      for (let y = 7; y < TILE_H - 5; y += 5) {
        const span = Math.round(HALF_W * (y < HALF_H ? y / HALF_H : (TILE_H - y) / HALF_H)) - 8;
        if (span > 3) px.line(HALF_W - span, y, HALF_W + span - 4, y, step(r, 4), 72);
      }
      paintRetroGrain(px, rng, step(r, 1), step(r, 4), 8);
      break;
    }
    case Biome.Ice: {
      // Full-tile ordered dither turns a frozen lake into a checkerboard when
      // hundreds of diamonds meet. Broad cloudy bloom and a few hard fissures
      // keep it hand-pixelled without exposing the tile grid.
      paintBroadPatches(px, rng, 4, step(r, 1), step(r, 3), 22, 24);
      for (let i = 0; i < 4; i++) {
        const x = HALF_W + rng.int(-19, 19);
        const y = rng.int(7, TILE_H - 8);
        const mx = x + rng.int(-7, 7);
        const my = y + rng.int(-2, 2);
        px.line(x, y, mx, my, step(r, 0), 185);
        if (rng.bool()) px.line(mx, my, mx + rng.int(-5, 5), my + rng.int(-2, 2), step(r, 4), 125);
      }
      break;
    }
    case Biome.Rust:
    case Biome.Mesa: {
      paintBroadPatches(px, rng, 4, step(r, 0), step(r, 4), 48, 28);
      for (let y = 7; y < TILE_H - 5; y += 6) {
        const span = Math.round(HALF_W * (y < HALF_H ? y / HALF_H : (TILE_H - y) / HALF_H)) - 8;
        if (span > 2) px.line(HALF_W - span, y, HALF_W + span, y + (variant & 1), step(r, 1), 92);
      }
      paintRetroGrain(px, rng, step(r, 0), step(r, 4), 18);
      break;
    }
    case Biome.Asphalt: {
      paintBroadPatches(px, rng, 2, step(r, 1), step(r, 3), 30, 18);
      const seam = 8 + (variant % 3) * 7;
      px.line(HALF_W - 24, seam, HALF_W + 23, seam + 12, step(r, 0), 88);
      for (let i = 0; i < 3; i++) {
        const x = HALF_W + rng.int(-18, 18);
        const y = rng.int(8, 23);
        px.line(x, y, x + rng.int(-6, 6), y + rng.int(-2, 2), step(r, 0), 125);
      }
      paintRetroGrain(px, rng, step(r, 0), step(r, 4), 10);
      break;
    }
    case Biome.Ashen: {
      paintBroadPatches(px, rng, 4, step(r, 0), step(r, 3), 52, 20);
      for (let i = 0; i < 5; i++) {
        const x = HALF_W + rng.int(-18, 18);
        const y = rng.int(7, 24);
        px.line(x, y, x + rng.int(3, 10), y + 1, step(r, 4), 48);
      }
      paintRetroGrain(px, rng, step(r, 0), step(r, 4), 14);
      break;
    }
    case Biome.Swamp: {
      paintBroadPatches(px, rng, 4, step(r, 0), step(r, 3), 52, 30);
      for (let i = 0; i < 4; i++) {
        const x = HALF_W + rng.int(-17, 17);
        const y = rng.int(8, 23);
        px.fillEllipse(x, y, rng.int(2, 6), rng.int(1, 2), 0x183943, 135);
        px.px(x - 1, y - 1, 0x4f7965, 120);
      }
      paintRetroGrain(px, rng, step(r, 0), step(r, 4), 18);
      break;
    }
    case Biome.Steppe: {
      paintBroadPatches(px, rng, 3, step(r, 1), step(r, 3), 42, 24);
      for (let i = 0; i < 18; i++) {
        const x = HALF_W + rng.int(-23, 23);
        const y = rng.int(7, 24);
        if (px.get(x, y) < 0) continue;
        px.line(x, y, x + (rng.bool() ? 1 : -1), y - rng.int(1, 3), rng.pick([step(r, 1), step(r, 4)]), 125);
      }
      paintRetroGrain(px, rng, step(r, 0), step(r, 4), 10);
      break;
    }
    case Biome.Tundra: {
      paintBroadPatches(px, rng, 4, step(r, 1), step(r, 3), 42, 26);
      for (let i = 0; i < 9; i++) {
        const x = HALF_W + rng.int(-20, 20);
        const y = rng.int(7, 24);
        if (px.get(x, y) < 0) continue;
        px.fillRect(x, y, rng.int(1, 3), 1, rng.pick([0x6f765d, 0x9a9a7d, step(r, 1)]), 120);
      }
      break;
    }
    case Biome.Autumn: {
      paintBroadPatches(px, rng, 4, step(r, 0), step(r, 3), 46, 24);
      const leaves = [0x8e4b28, 0xa76a32, 0x6f3922, 0xc08a49];
      for (let i = 0; i < 15; i++) {
        const x = HALF_W + rng.int(-22, 22);
        const y = rng.int(7, 24);
        if (px.get(x, y) >= 0) px.px(x, y, rng.pick(leaves), rng.int(85, 145));
      }
      break;
    }
    case Biome.Volcanic:
    case Biome.BasaltWall: {
      paintBroadPatches(px, rng, 4, step(r, 0), step(r, 3), 54, 18);
      for (let i = 0; i < 4; i++) {
        const x = HALF_W + rng.int(-18, 18);
        const y = rng.int(8, 23);
        const ex = x + rng.int(-9, 9);
        const ey = y + rng.int(-3, 3);
        px.line(x, y, ex, ey, step(r, 0), 210);
        if (variant === 0 && rng.bool(0.28)) px.px(ex, ey, 0x8b3421, 145);
      }
      paintRetroGrain(px, rng, step(r, 0), step(r, 3), 14);
      break;
    }
    case Biome.Moss:
    case Biome.RootedRise: {
      paintBroadPatches(px, rng, 5, step(r, 0), step(r, 4), 52, 32);
      for (let i = 0; i < 12; i++) {
        const x = HALF_W + rng.int(-21, 21);
        const y = rng.int(7, 24);
        if (px.get(x, y) >= 0) px.fillRect(x, y, rng.int(1, 3), 1, rng.pick([step(r, 1), step(r, 4)]), 105);
      }
      break;
    }
    case Biome.Concrete:
    case Biome.ConcreteWall: {
      paintBroadPatches(px, rng, 2, step(r, 1), step(r, 3), 26, 17);
      const y = 9 + (variant % 3) * 5;
      px.line(HALF_W - 20, y, HALF_W + 20, y + 10, step(r, 0), 72);
      const x = HALF_W - 13 + (variant % 4) * 8;
      px.line(x, 8, x + 16, 24, step(r, 0), 55);
      paintRetroGrain(px, rng, step(r, 0), step(r, 4), 12);
      break;
    }
    case Biome.Salt: {
      paintBroadPatches(px, rng, 3, step(r, 1), step(r, 3), 30, 25);
      for (let i = 0; i < 5; i++) {
        const x = HALF_W + rng.int(-18, 18);
        const y = rng.int(8, 23);
        const ex = x + rng.int(-8, 8);
        const ey = y + rng.int(-3, 3);
        px.line(x, y, ex, ey, step(r, 0), 145);
        px.line(ex, ey, ex + rng.int(-5, 5), ey + rng.int(-2, 2), step(r, 1), 100);
      }
      break;
    }
    case Biome.IceShelf: {
      paintBroadPatches(px, rng, 5, step(r, 1), step(r, 3), 26, 24);
      // Small 2x2 facets suggest old compressed ice. They are intentionally
      // irregular and sparse; a repeating Bayer field was visible from orbit.
      for (let i = 0; i < 8; i++) {
        const x = HALF_W + rng.int(-21, 21);
        const y = rng.int(7, 23);
        if (px.get(x, y) < 0) continue;
        const color = rng.bool(0.68) ? step(r, 1) : step(r, 4);
        px.px(x, y, color, rng.int(75, 130));
        if (rng.bool(0.45) && px.get(x + 1, y) >= 0) px.px(x + 1, y, color, 70);
      }
      for (let i = 0; i < 5; i++) {
        const x = HALF_W + rng.int(-18, 18);
        const y = rng.int(7, 23);
        px.line(x, y, x + rng.int(-9, 9), y + rng.int(-3, 3), rng.bool() ? step(r, 0) : step(r, 4), 160);
      }
      break;
    }
    case Biome.CrystalWall: {
      paintBroadPatches(px, rng, 3, step(r, 0), step(r, 3), 42, 28);
      for (let i = 0; i < 6; i++) {
        const x = HALF_W + rng.int(-20, 20);
        const y = rng.int(8, 23);
        px.line(x, y + 2, x + rng.int(-3, 3), y - rng.int(2, 5), step(r, 4), 140);
        px.px(x, y + 1, 0x8aa0cb, 160);
      }
      break;
    }
    /*
     * The five wasteland bands.
     *
     * Authored as ordinary tile variants against the ordinary ramps, at the
     * ordinary resolution, and that is the requirement rather than a
     * convenience: the conversion runs through the existing tile renderer with
     * no special-casing, so a glassed tile has to be a tile in every respect
     * that machinery cares about. Anything that could not be baked into a chunk
     * texture — the cooling embers, the flame vents' flicker — is drawn by
     * `WorldEndView` over the top instead of being faked in here.
     */
    case Biome.Glass: {
      /*
       * Vitrified, and the only tile in the game with a specular highlight.
       *
       * Glass is defined by being *smoother* than everything around it, so this
       * is the one surface that gets no speckle at all: a broad north-lit sheen
       * across the diamond and a few hairline fractures. Speckling it would
       * have made it read as more dark gravel.
       */
      for (let y = 3; y < HALF_H; y++) {
        const span = Math.round(HALF_W * (y / HALF_H)) - 6;
        if (span <= 0) continue;
        px.line(HALF_W - span, y, HALF_W + span, y, step(r, 3), 40 + y * 4);
      }
      for (let i = 0; i < 3; i++) {
        const sx = HALF_W + rng.int(-16, 16);
        const sy = rng.int(7, TILE_H - 9);
        const ex = sx + rng.int(-9, 9);
        px.line(sx, sy, ex, sy + rng.int(-3, 3), step(r, 0), 220);
        // A single lit pixel on one side of the crack: the ember still in it.
        px.px(ex, sy + 1, Colors.emberCrack, 150);
      }
      break;
    }
    case Biome.Slag: {
      // Bubbled rather than speckled — molten ground cooled with the bubbles
      // still in it, so the texture is discs, not grains.
      for (let i = 0; i < 7; i++) {
        const cx = HALF_W + rng.int(-18, 18);
        const cy = rng.int(6, TILE_H - 7);
        const rr = rng.int(1, 3);
        px.fillEllipse(cx, cy, rr, Math.max(1, rr - 1), step(r, 1), 200);
        px.px(cx, cy - 1, step(r, 3), 160);
      }
      break;
    }
    case Biome.Ash: {
      /*
       * Drifted, not flat. The dune lines run along one of the two grid axes so
       * a field of these reads as wind having crossed it in a direction, which
       * is the only thing that stops a large grey expanse looking like an
       * untextured surface.
       */
      paintBroadPatches(px, rng, 3, step(r, 1), step(r, 3), 38, 24);
      for (let y = 7; y < TILE_H - 6; y += 6) {
        const span = Math.round(HALF_W * (y < HALF_H ? y / HALF_H : (TILE_H - y) / HALF_H)) - 7;
        if (span > 2) px.line(HALF_W - span, y, HALF_W + span, y + 1, step(r, 3), 42);
      }
      // Bone-white fragments. Rare, because they only work if you have to find
      // them — a tile of scattered bones is a texture, one bone is a detail.
      if (rng.bool(0.22)) {
        const bx = HALF_W + rng.int(-13, 13);
        const by = rng.int(11, TILE_H - 10);
        px.line(bx, by, bx + rng.int(2, 4), by + rng.int(-1, 1), Colors.boneWhite, 210);
      }
      break;
    }
    case Biome.Charred: {
      paintBroadPatches(px, rng, 3, step(r, 0), step(r, 3), 46, 20);
      // Drought cracks, forking once. Burned earth splits, it does not crumble.
      for (let i = 0; i < 2; i++) {
        const sx = HALF_W + rng.int(-15, 15);
        const sy = rng.int(9, TILE_H - 10);
        const mx = sx + rng.int(-6, 6);
        const my = sy + rng.int(-2, 3);
        px.line(sx, sy, mx, my, step(r, 0), 230);
        px.line(mx, my, mx + rng.int(-5, 5), my + rng.int(-2, 2), step(r, 0), 190);
      }
      break;
    }
    case Biome.Blight: {
      /*
       * The outermost ring, and the hardest one to get right: it has to read as
       * ground that is *dying* rather than ground that is dead, or the wavefront
       * has no gradient at its leading edge and the whole conversion snaps.
       *
       * So the tile keeps a little of the green it used to have, dithered
       * against the drained brown-grey rather than replaced by it, with dust
       * hazing the north face.
       */
      px.dither(0, 0, TILE_W, TILE_H, step(r, 2), Colors.blightGreen, 0.28);
      paintBroadPatches(px, rng, 2, step(r, 0), step(r, 3), 34, 20);
      for (let y = 2; y < HALF_H - 2; y++) {
        const span = Math.round(HALF_W * (y / HALF_H)) - 5;
        if (span > 0) px.line(HALF_W - span, y, HALF_W + span, y, step(r, 4), 34);
      }
      break;
    }
    case Biome.Boiled: {
      /*
       * A lake bed with the water gone.
       *
       * Defined by the crack pattern rather than by colour: mud that dried fast
       * splits into polygons, and a run of these tiles has to read as a *basin*
       * — something that used to hold water — or it is indistinguishable from
       * the scorch band it sits next to.
       */
      paintBroadPatches(px, rng, 2, step(r, 1), step(r, 3), 38, 18);
      for (let i = 0; i < 4; i++) {
        const sx = HALF_W + rng.int(-16, 16);
        const sy = rng.int(7, TILE_H - 8);
        const ex = sx + rng.int(-8, 8);
        const ey = sy + rng.int(-3, 3);
        px.line(sx, sy, ex, ey, step(r, 0), 235);
        // Each crack forks once, which is what makes the pattern polygonal
        // rather than scratched.
        px.line(ex, ey, ex + rng.int(-6, 6), ey + rng.int(-2, 2), step(r, 0), 190);
      }
      // A pale rim high on the tile: the old waterline, still visible.
      for (let y = 4; y < 8; y++) {
        const span = Math.round(HALF_W * (y / HALF_H)) - 4;
        if (span > 0) px.line(HALF_W - span, y, HALF_W + span, y, step(r, 4), 70);
      }
      break;
    }
    case Biome.Stagnant: {
      /*
       * Still water at the edge of the world.
       *
       * The last cold thing on the board that is not an anomaly, and the only
       * wasteland tile with any reflection left in it. Flat bands rather than
       * the living water's waves — nothing is moving it any more.
       */
      for (let y = 5; y < TILE_H - 4; y += 4) {
        const span = Math.round(HALF_W * (y < HALF_H ? y / HALF_H : (TILE_H - y) / HALF_H)) - 6;
        if (span > 0) px.line(HALF_W - span, y, HALF_W + span, y, step(r, 3), 90);
      }
      // Ash floats in pooled, low-contrast slicks rather than isolated pixels.
      paintBroadPatches(px, rng, 2, step(r, 0), Colors.boneWhite, 30, 12);
      break;
    }
    default: {
      paintBroadPatches(px, rng, 2, step(r, 1), step(r, 3), 38, 24);
      paintRetroGrain(px, rng, step(r, 0), step(r, 4), 18);
      break;
    }
  }

  // Soften the south edge so adjacent tiles read as a continuous surface.
  for (let x = 0; x < TILE_W; x++) {
    const by = Math.round(diamondBottomY(x));
    px.px(x, by, step(r, 1), 35);
  }

  return px;
}

/**
 * Cliff face below an elevated tile: the two front quads of the tile's column.
 * Both faces stay hard and dark; the left receives only one controlled lift.
 */
export function drawCliff(biome: Biome, height: number, rng: RNG): PixelCanvas {
  const h = Math.max(1, Math.round(height * ELEV_STEP));
  const px = new PixelCanvas(TILE_W, h + HALF_H + 2);
  const r = biomeDef(biome).ramp;

  for (let x = 0; x < TILE_W; x++) {
    const top = Math.round(diamondBottomY(x));
    const lit = x < HALF_W;
    const face = lit ? step(r, 1) : step(r, 0);
    for (let y = top; y < top + h; y++) {
      const t = (y - top) / h;
      px.px(x, y, face);
      if (t > 0.74) {
        px.px(x, y, Colors.outline, Math.round(((t - 0.74) / 0.26) * 125));
      }
    }
    px.px(x, top, step(r, 0), 225);
    px.px(x, top + h - 1, Colors.outline, 170);
  }

  // Mostly vertical cuts establish height; sparse strata keep the rock layered.
  for (let i = 0; i < 6; i++) {
    const x = rng.int(4, TILE_W - 5);
    const top = Math.round(diamondBottomY(x)) + rng.int(2, Math.max(2, h - 2));
    const bottom = Math.min(Math.round(diamondBottomY(x)) + h - 2, top + rng.int(4, 11));
    for (let y = top; y <= bottom; y++) {
      if (px.get(x, y) >= 0) px.px(x, y, step(r, 0), 120);
    }
  }
  for (let i = 0; i < 2; i++) {
    const y = HALF_H + rng.int(2, Math.max(3, h - 2));
    const x0 = rng.int(6, 22);
    const x1 = rng.int(40, 58);
    const slope = rng.int(-1, 1);
    for (let x = x0; x <= x1; x++) {
      const sy = y + Math.round(((x - x0) / Math.max(1, x1 - x0)) * slope);
      if (px.get(x, sy) >= 0) px.px(x, sy, step(r, 0), 95);
    }
  }

  // Regional faces keep the silhouette rules but carry their own geology.
  if (biome === Biome.Mesa) {
    for (let y = HALF_H + 4; y < HALF_H + h - 2; y += 5) {
      px.line(5, y, TILE_W - 6, y + ((y / 5) & 1), step(r, 3), 95);
    }
  } else if (biome === Biome.ConcreteWall) {
    for (let x = 12; x < TILE_W; x += 16) px.line(x, HALF_H, x, HALF_H + h - 2, step(r, 0), 120);
    for (let y = HALF_H + 8; y < HALF_H + h; y += 12) px.line(3, y, TILE_W - 4, y, step(r, 3), 55);
  } else if (biome === Biome.BasaltWall) {
    for (let x = 7; x < TILE_W - 5; x += 9) px.line(x, HALF_H + 1, x + 2, HALF_H + h - 2, step(r, 0), 155);
  } else if (biome === Biome.IceShelf) {
    for (let x = 8; x < TILE_W - 5; x += 12) px.line(x, HALF_H + 1, x - 3, HALF_H + h - 2, step(r, 4), 125);
  } else if (biome === Biome.CrystalWall) {
    for (let x = 7; x < TILE_W - 5; x += 10) {
      px.line(x, HALF_H + h - 2, x + 4, HALF_H + 3, step(r, 4), 120);
    }
  } else if (biome === Biome.RootedRise) {
    for (let x = 8; x < TILE_W - 6; x += 11) {
      px.line(x, HALF_H + 1, x + rng.int(-5, 5), HALF_H + h - 2, 0x2b2118, 180);
    }
  }

  return px;
}

/** Ground decals painted over terrain before props are placed. */
/** How many stages of wear there are between clean ground and a road. */
export const WEAR_STAGES = 6;

/**
 * How many directions a track can run in, for both worn ground and old roads.
 *
 * Four, because in this projection a tile has exactly four axes: the two grid
 * axes, which come out as the shallow diagonals, and the two grid diagonals,
 * which come out straight down and straight across the screen. Anything a
 * column can walk along is one of those four to within half a tile.
 */
export const TRACK_DIRECTIONS = 4;

/**
 * Screen-space heading for each track direction, before normalisation.
 *
 * `gridToScreen` maps a step of +x to (+HALF_W, +HALF_H) and +y to
 * (-HALF_W, +HALF_H), which is where these come from — index them with
 * `trackDirection`, never by writing the number out.
 */
const TRACK_VECTORS: readonly (readonly [number, number])[] = [
  [2, 1],   // along grid x — down and to the right
  [-2, 1],  // along grid y — down and to the left
  [0, 1],   // along grid (1,1) — straight down the screen
  [1, 0],   // along grid (1,-1) — straight across it
];

/** Which of the four track directions a grid step is closest to. */
export function trackDirection(dx: number, dy: number): number {
  if (dy === 0) return 0;
  if (dx === 0) return 1;
  return Math.sign(dx) === Math.sign(dy) ? 2 : 3;
}

/** Distance inside the tile diamond: 1 at the centre, 0 at the rim, <0 outside. */
function diamond(x: number, y: number): number {
  return 1 - (Math.abs(x - HALF_W) / HALF_W + Math.abs(y - HALF_H) / HALF_H);
}

/**
 * How far off the centre line a rut can sit here and still be on the tile.
 *
 * Two wheel ruts a fixed distance apart do not survive an isometric grid. A
 * track running down the screen leaves its tile through the diamond's bottom
 * *corner*, where the tile is a pixel or two wide — so a rut held out at its
 * full gauge is clipped off well short of the edge, the neighbouring tile's rut
 * starts equally short, and a straight road comes out as a chain of separate
 * lozenges with a gap between every tile. That is what this fixes.
 *
 * Feeding the available room back into the gauge makes the pair converge toward
 * the corner and open out again on the other side, which is both continuous and
 * correct: it is what two ruts do where a track passes through a narrow point.
 */
function rutRoom(cx: number, cy: number, nx: number, ny: number, want: number): number {
  let room = 0;
  while (room + 0.5 <= want && diamond(cx + nx * (room + 0.5), cy + ny * (room + 0.5)) > 0) {
    room += 0.5;
  }
  return room;
}

/**
 * Ground that has been walked on.
 *
 * ## It sinks before it breaks
 *
 * Ground under traffic does not go from green to bare in stages of gravel. It
 * is pressed down first: the grass flattens, stops standing up again, loses its
 * colour and goes a dull yellow-grey, and only much later — after a great deal
 * of weight has gone over it — does the surface actually break and start showing
 * what is underneath.
 *
 * So this draws three things, and they arrive in that order:
 *
 * 1. **The sink**, from the first stage. One smooth depression covering the tile,
 *    feathered out to the rim, irregular at low frequency so it is not a disc.
 *    Early on it is barely a shadow. This is the only thing a lightly-used tile
 *    has, and it is why a fresh track looks like ground rather than like damage.
 * 2. **Rock and grit**, from about the fifth stage. Stones exposed as the
 *    surface finally gives way, lit on top and shadowed underneath so they sit
 *    in the ground instead of floating on it.
 *
 * Tread is *not* here. It lives in `drawTracks` on its own counter, because a
 * tank leaves marks the first time it crosses a tile and thirty soldiers walking
 * the same line should never produce a wheel rut. See `TRACK_STEPS`.
 *
 * The version before this built every stage out of scattered blobs, which gave
 * even the lightest wear a spotted, chewed-up look — bare patches punched in
 * clean grass with hard edges between. One smooth depression is what "walked on"
 * actually looks like, and the shape of a *path* comes from which tiles are worn,
 * not from anything inside a tile.
 *
 * ## Colour comes from depth
 *
 * These are painted in greys and multiplied by the biome's worn colour by the
 * renderer, so one family of art serves grass, sand and stone. A shallow sink
 * uses a light grey at low opacity, which multiplies out as a faint yellow-grey
 * dulling of whatever is underneath; a deep one uses a much darker grey at high
 * opacity, which is what finally turns grass into churned earth. The tint never
 * changes — how much of it lands does.
 *
 * @param level 1 (pressed down) to `WEAR_STAGES` (a road in all but name).
 */
export function drawWear(level: number, rng: RNG): PixelCanvas {
  const px = new PixelCanvas(TILE_W, TILE_H);
  const rand = () => rng.next();
  const t = Math.min(1, Math.max(0, (level - 1) / (WEAR_STAGES - 1)));

  /** Depth accumulator, resolved to pixels in one pass at the end. */
  const depth = new Float32Array(TILE_W * TILE_H);

  /*
   * The sink.
   *
   * `reach` starts wide rather than growing from the middle out. A depression
   * that stopped short of the tile border would make a worn route read as a row
   * of separate stains — ground does not know where the grid is, and wear has to
   * run off one tile onto the next. What the stages change is how *deep* it is.
   */
  const reach = 0.82 + t * 0.46;
  /*
   * Deliberately short of 1 at the top of the range.
   *
   * The sink saturating means the ruts stop being able to darken anything, and
   * the most heavily used ground in the match ended up the *least* legible — a
   * uniform brown square with the wheel marks swallowed by it. Leaving headroom
   * keeps the ruts readable right through to the last stage.
   */
  const weight = 0.26 + t * 0.58;
  const phase = [rand() * TAU, rand() * TAU, rand() * TAU];
  for (let y = 0; y < TILE_H; y++) {
    for (let x = 0; x < TILE_W; x++) {
      const inside = diamond(x, y);
      if (inside <= 0) continue;
      const ang = Math.atan2((y - HALF_H) / HALF_H, (x - HALF_W) / HALF_W);
      // Three low harmonics: irregular enough not to read as a shape, smooth
      // enough never to read as lumps.
      const wobble = 1
        + Math.sin(ang * 2 + phase[0]) * 0.15
        + Math.sin(ang * 3 + phase[1]) * 0.09
        + Math.sin(ang * 5 + phase[2]) * 0.05;
      const d = (1 - inside) / Math.max(0.05, reach * wobble);
      if (d >= 1) continue;
      depth[y * TILE_W + x] += (1 - d * d) ** 1.6 * weight;
    }
  }

  /*
   * Resolve depth into pixels.
   *
   * Deeper ground is both more opaque *and* a darker grey, so it takes more of
   * the biome's worn colour. The whole progression from "the grass here is a bit
   * flat" to "this is a mud road" comes out of these two lines.
   */
  for (let y = 0; y < TILE_H; y++) {
    for (let x = 0; x < TILE_W; x++) {
      const inside = diamond(x, y);
      if (inside <= 0) continue;
      const d = depth[y * TILE_W + x];
      if (d <= 0.02) continue;
      const density = Math.min(1, d);
      // One pixel of feather at the rim and no more: enough to stop the boundary
      // aliasing into a hard line, not enough to isolate the tile.
      const alpha = Math.round(Math.min(232, density * 248) * Math.min(1, inside * 26));
      if (alpha < 6) continue;
      // 0xc8 barely tints; 0x66 takes the tint fully.
      const grey = Math.round(0xc8 - density * 0x62);
      px.px(x, y, (grey << 16) | (grey << 8) | grey, alpha);
    }
  }

  /*
   * Rock and grit, the last thing to appear.
   *
   * Each stone is a lit pixel with a shadow under it, which is the whole
   * difference between a stone lying in the ground and a speck of noise on top
   * of it. They only go where the ground has actually broken, so a lightly worn
   * tile has none at all.
   */
  if (t > 0.42) {
    const exposure = (t - 0.42) / 0.58;
    const stones = Math.round(exposure * 46);
    for (let n = 0; n < stones; n++) {
      const x = Math.round(rand() * TILE_W);
      const y = Math.round(rand() * TILE_H);
      if (diamond(x, y) <= 0.1) continue;
      if (depth[y * TILE_W + x] < 0.45) continue;
      const wide = rand() < 0.35 ? 2 : 1;
      for (let i = 0; i < wide; i++) {
        px.px(x + i, y, 0xd8d4c9, 150);
        px.px(x + i, y + 1, 0x4e463a, 130);
      }
    }
    // Fine grit between the stones, so the surface reads as loose rather than
    // as a few pebbles on smooth ground.
    const grit = exposure * 0.1;
    for (let y = 2; y < TILE_H - 2; y++) {
      for (let x = 4; x < TILE_W - 4; x++) {
        if (diamond(x, y) <= 0.08) continue;
        if (depth[y * TILE_W + x] < 0.35) continue;
        if (rand() > grit) continue;
        const dark = rand() < 0.6;
        px.px(x, y, dark ? 0x5e564a : 0xcdc7ba, dark ? 140 : 100);
      }
    }
  }

  return px;
}

/**
 * @param variant meaning depends on the kind. For `MudTrack` it is the track
 *   direction — see `trackDirection` — because a road that bends has to bend in
 *   the artwork too. Everything else uses it only to vary the noise.
 */
/** How many stages of tread there are between one pass and a churned lane. */
export const TRACK_STAGES = 4;

/**
 * Tread: what something with tracks leaves behind it.
 *
 * Its own layer, over the wear and under the props, because it answers a
 * different question. Wear is how far the ground has given way and takes a
 * crowd to produce; tread is a record of one vehicle, and it is there the moment
 * the vehicle has gone. A tank crossing clean grass has to leave a mark — that
 * is most of what makes armour feel heavy from a camera two hundred feet up —
 * and it cannot wait for thirty crossings to earn one.
 *
 * ## What changes with the stages
 *
 * The **cleats** are the tell. A fresh track is a crisp ladder of bars pressed
 * into the surface, which is instantly readable as tracked and nothing else; as
 * more vehicles use the same line the bars are overrun, the two ruts cut in and
 * spread, and the ground between them breaks up. By the last stage the tread
 * pattern is gone entirely and what is left is a churned lane. So the cleats
 * *fade* as the level rises while everything else deepens, which is the opposite
 * of what a naive ramp would do and is what the ground actually does.
 *
 * Painted in greys and tinted by the renderer, so the same art is light brown on
 * soil at one pass and near-black at forty. See `TRACK_TINT`.
 *
 * @param level 1 (one vehicle went past) to `TRACK_STAGES` (a column did).
 * @param direction which way it was going; see `TRACK_VECTORS`.
 */
export function drawTracks(level: number, rng: RNG, direction = 0): PixelCanvas {
  const px = new PixelCanvas(TILE_W, TILE_H);
  const rand = () => rng.next();
  const t = Math.min(1, Math.max(0, (level - 1) / (TRACK_STAGES - 1)));

  const depth = new Float32Array(TILE_W * TILE_H);
  const [vx, vy] = TRACK_VECTORS[direction % TRACK_DIRECTIONS];
  const span = Math.hypot(vx, vy);
  const ux = vx / span;
  const uy = vy / span;
  const nx = -uy;
  const ny = ux;

  const add = (x: number, y: number, amount: number): void => {
    const ix = Math.round(x);
    const iy = Math.round(y);
    if (ix < 0 || ix >= TILE_W || iy < 0 || iy >= TILE_H) return;
    depth[iy * TILE_W + ix] += amount;
  };

  /*
   * The two ruts, edge to edge so they continue onto the next tile.
   *
   * They wander more as they deepen: a first pass is a straight clean line, and
   * a lane forty vehicles have used is not.
   */
  const halfWidth = 1.2 + t * 2.2;
  /*
   * How far apart the two ruts sit, and it is not the same for every direction.
   *
   * A track along a grid axis crosses the tile through the middle of an edge,
   * where the diamond is at its widest and there is room for a full gauge. One
   * along a grid *diagonal* leaves through a corner, where there is almost no
   * width at all — hold the ruts out at the same distance there and they pinch
   * to a point at every corner, so a straight road comes out as a chain of
   * lenses. A narrower gauge on those two keeps the pair close to parallel.
   */
  const GAUGE = direction >= 2 ? 2.2 : 3.5;
  for (const side of [-1, 1]) {
    for (let along = -TILE_W; along <= TILE_W; along += 0.5) {
      const cx = HALF_W + ux * along;
      const cy = HALF_H + uy * along;
      if (diamond(cx, cy) <= 0) continue;

      // Converge toward the tile's corners rather than being clipped there.
      const room = rutRoom(cx, cy, nx * side, ny * side, GAUGE + halfWidth);
      const gauge = Math.max(0, room - halfWidth);
      const squeeze = gauge / GAUGE;
      const drift = (Math.sin(along * 0.16 + side * 2.1) * (0.35 + t * 0.9)
        + (rand() - 0.5) * (0.3 + t * 0.5)) * squeeze;
      const offset = side * gauge + drift;

      for (let w = -halfWidth; w <= halfWidth; w += 0.5) {
        add(
          cx + nx * (offset + w),
          cy + ny * (offset + w),
          (1 - (Math.abs(w) / (halfWidth + 0.5)) ** 2) * (0.3 + t * 0.6),
        );
      }

      /*
       * Cleats: the bars across the rut, three pixels apart along it.
       *
       * The whole reason this reads as *tracked* rather than as a pair of tyre
       * lines. They are strongest on a fresh mark and are gone by the last
       * stage, overrun by everything that came after.
       */
      const cleat = (1 - t) * 0.62;
      if (cleat > 0.02 && Math.abs(along % 3) < 0.3) {
        for (let w = -halfWidth - 0.8; w <= halfWidth + 0.8; w += 0.5) {
          add(cx + nx * (offset + w), cy + ny * (offset + w), cleat);
        }
      }
    }
  }

  /*
   * Ground broken up between and beside the ruts, once enough has gone over.
   *
   * Without it a heavily used lane is two dark stripes with clean grass down
   * the middle of it, which is not what the middle of a tank route looks like.
   */
  if (t > 0.3) {
    const churn = (t - 0.3) / 0.7;
    /*
     * Kept narrow, and narrower than it wants to be.
     *
     * A wide band of churn is clipped by the tile diamond into an ellipse, and
     * a row of ellipses touching at their ends is a string of beads rather than
     * a lane — which is exactly how the heaviest stage came out when this
     * reached six pixels either side. The ruts run edge to edge and are what
     * has to carry the line; this only fills between them.
     */
    for (let along = -TILE_W; along <= TILE_W; along += 0.5) {
      for (let w = -4; w <= 4; w += 0.5) {
        if (rand() > 0.35) continue;
        add(
          HALF_W + ux * along + nx * w,
          HALF_H + uy * along + ny * w,
          churn * (1 - Math.abs(w) / 5) * 0.3,
        );
      }
    }
  }

  for (let y = 0; y < TILE_H; y++) {
    for (let x = 0; x < TILE_W; x++) {
      const inside = diamond(x, y);
      if (inside <= 0) continue;
      const d = Math.min(1, depth[y * TILE_W + x]);
      if (d <= 0.04) continue;
      const alpha = Math.round(
        Math.min(224, d * (140 + t * 95)) * Math.min(1, inside * 26),
      );
      if (alpha < 8) continue;
      // Lighter at one pass, so the tint reads as bare soil rather than as a
      // shadow; darker as the lane is cut in.
      const grey = Math.round(0xd4 - t * 0x26 - d * 0x54);
      px.px(x, y, (grey << 16) | (grey << 8) | grey, alpha);
    }
  }

  return px;
}

export function drawDecal(kind: DecalKind, rng: RNG, variant = 0): PixelCanvas {
  const px = new PixelCanvas(TILE_W, TILE_H);

  switch (kind) {
    case DecalKind.Crater: {
      const rx = rng.int(11, 17);
      const ry = Math.round(rx * 0.5);
      px.fillEllipse(HALF_W, HALF_H, rx, ry, 0x2b2018, 210);
      px.fillEllipse(HALF_W, HALF_H + 1, rx - 4, ry - 2, 0x171009, 230);
      // Raised rim on the lit side.
      for (let a = 0; a < 28; a++) {
        const ang = (a / 28) * Math.PI * 2;
        px.px(HALF_W + Math.cos(ang) * rx, HALF_H + Math.sin(ang) * ry, 0x4a3a28, 170);
      }
      px.speckle(HALF_W - rx, HALF_H - ry, rx * 2, ry * 2, 0x3d2f20, 0.2, () => rng.next(), 160);
      break;
    }
    case DecalKind.MudTrack: {
      /*
       * One tile of an old road: two tread ruts running the way the road runs.
       *
       * The direction is the point. These used to be scattered at random over a
       * tenth of the map, all of them pointing the same way, which is why a
       * freshly generated battlefield looked like it had already been driven
       * over — thousands of disconnected fragments of tread with no road
       * anywhere. They are laid along real routes now, and each tile is drawn
       * along its own stretch of the route, so a road that turns turns.
       */
      const [vx, vy] = TRACK_VECTORS[variant % TRACK_DIRECTIONS];
      const span = Math.hypot(vx, vy);
      const ux = vx / span;
      const uy = vy / span;
      const nx = -uy;
      const ny = ux;
      for (const side of [-1, 1]) {
        for (let along = -TILE_W; along <= TILE_W; along += 0.5) {
          const cx = HALF_W + ux * along;
          const cy = HALF_H + uy * along;
          if (diamond(cx, cy) <= 0) continue;
          // Same convergence as tread — see `rutRoom`. Without it a road running
          // down the screen breaks into one lozenge per tile.
          const wide = variant % TRACK_DIRECTIONS >= 2 ? 2.4 : 4;
          const room = rutRoom(cx, cy, nx * side, ny * side, wide + 0.8);
          const gauge = Math.max(0, room - 0.8);
          const offset = side * gauge + Math.sin(along * 0.14 + side) * 0.6 * (gauge / wide);
          const x = cx + nx * offset;
          const y = cy + ny * offset;
          px.px(x, y, 0x30251a, 190);
          if (diamond(x + nx, y + ny) > 0) px.px(x + nx, y + ny, 0x241b12, 160);
        }
      }
      px.speckle(8, 6, TILE_W - 16, TILE_H - 12, 0x1d1610, 0.06, () => rng.next(), 130);
      break;
    }
    case DecalKind.Scorch: {
      px.fillEllipse(HALF_W, HALF_H, rng.int(9, 15), rng.int(5, 8), 0x14100c, 170);
      px.speckle(HALF_W - 14, HALF_H - 7, 28, 14, 0x0a0806, 0.25, () => rng.next(), 150);
      break;
    }
    case DecalKind.Rubble: {
      for (let i = 0; i < 14; i++) {
        const x = HALF_W + rng.int(-15, 15);
        const y = HALF_H + rng.int(-7, 7);
        px.fillRect(x, y, rng.int(1, 3), rng.int(1, 2), rng.pick([0x4a4d52, 0x35383c, 0x5d626a]), 220);
      }
      break;
    }
    /*
     * A cut, not a stain.
     *
     * The variant is heat rather than a noise seed — see `DecalKind.Trench` —
     * so a fresh trench is molten in the middle and a fifteen-second-old one is
     * cold black, and the same tile plays that out by swapping variants. What
     * has to survive is the *cut*: a hard-edged gouge with a lip, so that a
     * criss-cross of them late in a match reads as damage to the ground rather
     * than as a dirty texture.
     */
    case DecalKind.Trench: {
      const heat = Math.min(3, variant) / 3;
      // The gouge runs across the tile diamond. Full width, so consecutive
      // tiles join into a continuous cut rather than a row of dashes.
      for (let x = 2; x < TILE_W - 2; x++) {
        const across = Math.abs(x - HALF_W) / HALF_W;
        const halfDepth = Math.max(1, Math.round(4.5 * (1 - across * across)));
        for (let dy = -halfDepth; dy <= halfDepth; dy++) {
          const y = HALF_H + dy + Math.round(Math.sin(x * 0.21) * 1.4);
          if (diamond(x, y) <= 0) continue;
          const edge = Math.abs(dy) / halfDepth;
          /*
           * Molten core, dithered so it breaks up rather than glowing evenly.
           * Ordered dither, as everything soft in this project is — a gradient
           * here would be the one un-retro pixel on the map.
           */
          const glow = heat * (1 - edge * 0.85);
          if (glow > 0.12 && glow > bayer(x, y, 4) * 0.9) {
            px.px(x, y, glow > 0.55 ? 0xffd08a : 0xd8541e, 235);
          } else {
            px.px(x, y, edge > 0.75 ? 0x241b14 : 0x0b0908, 225);
          }
        }
        // The lip: spoil thrown up on the near side, catching the light.
        const lipY = HALF_H + halfDepth + 1 + Math.round(Math.sin(x * 0.21) * 1.4);
        if (diamond(x, lipY) > 0) px.px(x, lipY, 0x3a2e22, 170);
        const topY = HALF_H - halfDepth - 1 + Math.round(Math.sin(x * 0.21) * 1.4);
        if (diamond(x, topY) > 0) px.px(x, topY, 0x51422f, 140);
      }
      break;
    }
    /*
     * Alien growth, creeping.
     *
     * Green veins over the ground rather than a green tint over it: the veins
     * have to read at far zoom, and a tint would just make the terrain look
     * mis-coloured. Variant is age — a freshly seeded tile is a few strands, an
     * old one is matted.
     */
    case DecalKind.Infested: {
      const age = (Math.min(2, variant) + 1) / 3;
      const strands = Math.round(5 + age * 9);
      for (let i = 0; i < strands; i++) {
        // Each vein walks out from the middle, wandering. Drawn as a walk and
        // not a line so no two tiles look stamped from the same die.
        let x = HALF_W + rng.int(-6, 6);
        let y = HALF_H + rng.int(-3, 3);
        const dx = rng.range(-1, 1);
        const dy = rng.range(-0.5, 0.5);
        const len = rng.int(4, 14);
        for (let n = 0; n < len; n++) {
          x += dx + rng.range(-0.5, 0.5);
          y += dy + rng.range(-0.3, 0.3);
          if (diamond(x, y) <= 0) break;
          px.px(x, y, n < len * 0.5 ? 0x2f7a3c : 0x1d5027, 210);
          if (rng.bool(0.22)) px.px(x, y - 1, 0x66d47a, 190);
        }
      }
      // Spore nodes, the only saturated pixels, and few of them.
      for (let i = 0; i < Math.round(age * 4); i++) {
        const x = HALF_W + rng.int(-13, 13);
        const y = HALF_H + rng.int(-6, 6);
        if (diamond(x, y) <= 0) continue;
        px.px(x, y, 0x8dff9e, 240);
        px.px(x, y + 1, 0x2f7a3c, 200);
      }
      break;
    }
    /*
     * Ground the harvest drill has taken away.
     *
     * Deeper than a crater and squarer, because it is excavation rather than
     * an explosion: concentric steps cut down, with the spoil gone rather than
     * thrown up around the rim.
     */
    case DecalKind.Quarry: {
      const depth = Math.min(2, variant);
      const rings = 2 + depth;
      for (let r = 0; r < rings; r++) {
        px.fillDiamond(HALF_W, HALF_H + r, HALF_W - 4 - r * 5, HALF_H - 2 - r * 3,
          [0x3b2f22, 0x241c14, 0x14100b, 0x080605][Math.min(3, r)], 225);
      }
      // Exposed strata on the lit face, so the hole has walls.
      for (let x = 6; x < TILE_W - 6; x += 3) {
        const y = HALF_H - 3;
        if (diamond(x, y) <= 0) continue;
        px.px(x, y, 0x5a4a33, 150);
      }
      px.speckle(HALF_W - 10, HALF_H - 5, 20, 10, 0x0a0806, 0.2, () => rng.next(), 170);
      break;
    }
    default:
      break;
  }

  return px;
}

/**
 * Scatter props. Anchored bottom-centre so they sort on the tile they occupy.
 */
export function drawProp(kind: PropKind, rng: RNG): PixelCanvas {
  switch (kind) {
    case PropKind.Pine:      return drawPine(rng);
    case PropKind.DeadTree:  return drawDeadTree(rng);
    case PropKind.Boulder:   return drawBoulder(rng);
    case PropKind.RockCluster: return drawRockCluster(rng);
    case PropKind.Bush:      return drawBush(rng);
    case PropKind.Stump:     return drawStump(rng);
    case PropKind.Fir:       return drawFir(rng, false);
    case PropKind.Birch:     return drawBirch(rng);
    case PropKind.AutumnTree:return drawAutumnTree(rng);
    case PropKind.DryGrass:  return drawGrassTuft(rng, false);
    case PropKind.Reeds:     return drawReeds(rng, false);
    case PropKind.GlowReeds: return drawReeds(rng, true);
    case PropKind.CrystalSpire: return drawCrystalSpire(rng);
    case PropKind.Cactus:    return drawCactus(rng);
    case PropKind.BasaltPillar: return drawBasaltPillar(rng);
    case PropKind.IceBoulder:return drawIceBoulder(rng);
    case PropKind.Mushroom:  return drawMushrooms(rng);
    case PropKind.Scrap:     return drawScrap(rng);
    case PropKind.PipeRack:  return drawPipeRack(rng);
    case PropKind.FuelTank:  return drawFuelTank(rng);
    case PropKind.RelayDish: return drawRelayDish(rng);
    case PropKind.Bunker:    return drawBunker(rng);
    case PropKind.GeoVent:   return drawGeoVent(rng);
    case PropKind.DropshipWreck: return drawDropshipWreck(rng);
    case PropKind.NeutralTurret: return drawNeutralTurret(rng);
    case PropKind.CityRuin:  return drawCityRuin(rng);
    case PropKind.OverpassPier: return drawOverpassPier(rng);
    case PropKind.SnowShrub: return drawSnowShrub(rng);
    case PropKind.Flowers:   return drawFlowers(rng);
    case PropKind.Oak:       return drawOak(rng);
    case PropKind.Willow:    return drawWillow(rng);
    case PropKind.Cedar:     return drawCedar(rng);
    case PropKind.Fern:      return drawFern(rng);
    case PropKind.FallenLog: return drawFallenLog(rng);
    case PropKind.Alder:     return drawAlder(rng);
    case PropKind.Heather:   return drawHeather(rng);
    case PropKind.LilyPads:  return drawLilyPads(rng);
    case PropKind.WoodlandShack: return drawWoodlandShack(rng);
    case PropKind.FishingCamp: return drawFishingCamp(rng);
    case PropKind.RangerCabin: return drawRangerCabin(rng);
    case PropKind.HuntingLodge: return drawHuntingLodge(rng);
    case PropKind.StiltHut: return drawStiltHut(rng);
    case PropKind.Farmstead: return drawFarmstead(rng);
    case PropKind.DesertCamp: return drawDesertCamp(rng);
    case PropKind.IceFishingHut: return drawIceFishingHut(rng);
    case PropKind.MountainShrine: return drawMountainShrine(rng);
    case PropKind.ScavengerPost: return drawScavengerPost(rng);
    default:                 return new PixelCanvas(1, 1);
  }
}

function drawPine(rng: RNG): PixelCanvas {
  const h = rng.int(34, 46);
  const w = 26;
  const px = new PixelCanvas(w, h);
  const cx = w >> 1;
  const trunkH = Math.round(h * 0.22);

  // Ground contact shadow.
  px.fillEllipse(cx, h - 2, 7, 3, Colors.shadow, 70);

  // Trunk.
  px.fillRect(cx - 1, h - trunkH - 2, 3, trunkH, 0x3a2a1c);
  px.line(cx - 1, h - trunkH - 2, cx - 1, h - 3, 0x24180f);

  // Stacked canopy tiers, widest at the base.
  const tiers = rng.int(4, 6);
  const canopyTop = 2;
  const canopyH = h - trunkH - canopyTop - 2;
  for (let t = tiers - 1; t >= 0; t--) {
    const ty = canopyTop + Math.round((canopyH * t) / tiers);
    const tierH = Math.round(canopyH / tiers) + 5;
    const spread = Math.round(3 + ((tiers - t) / tiers) * (w * 0.42));
    for (let y = 0; y < tierH; y++) {
      const frac = y / tierH;
      const span = Math.round(spread * frac);
      for (let x = -span; x <= span; x++) {
        // Left half lit, right half shaded, with a dithered seam.
        const lit = x < -span * 0.15;
        const edge = Math.abs(x) > span - 2;
        const c = edge ? 0x152a19 : lit ? 0x2f5a34 : 0x22432a;
        px.px(cx + x, ty + y, c);
      }
    }
    // Snow-free highlight flecks on the sunward side.
    px.speckle(cx - spread, ty, spread, tierH, 0x437a45, 0.06, () => rng.next());
  }

  px.outline(Colors.outline, 200);
  return px;
}

function drawDeadTree(rng: RNG): PixelCanvas {
  const h = rng.int(26, 36);
  const px = new PixelCanvas(22, h);
  const cx = 11;
  px.fillEllipse(cx, h - 2, 6, 2, Colors.shadow, 60);
  px.fillRect(cx - 1, h - h + 4, 2, h - 6, 0x36291d);

  for (let i = 0; i < rng.int(3, 6); i++) {
    const y = 6 + rng.int(0, h - 16);
    const dir = rng.bool() ? 1 : -1;
    const len = rng.int(4, 8);
    px.line(cx, y, cx + dir * len, y - rng.int(2, 6), 0x2c2116);
  }
  px.outline(Colors.outline, 170);
  return px;
}

function drawBoulder(rng: RNG): PixelCanvas {
  const w = rng.int(14, 22);
  const h = Math.round(w * 0.75);
  const px = new PixelCanvas(w, h + 4);
  const cx = w >> 1;

  px.fillEllipse(cx, h + 1, Math.round(w * 0.45), 3, Colors.shadow, 70);
  px.fillEllipse(cx, h - 4, Math.round(w * 0.44), Math.round(h * 0.42), 0x4a4f56);
  px.fillEllipse(cx - 2, h - 6, Math.round(w * 0.3), Math.round(h * 0.26), 0x62686f);
  px.speckle(2, 2, w - 4, h - 4, 0x35393e, 0.14, () => rng.next());
  px.outline(Colors.outline, 200);
  return px;
}

function drawRockCluster(rng: RNG): PixelCanvas {
  const px = new PixelCanvas(28, 20);
  px.fillEllipse(14, 18, 11, 3, Colors.shadow, 60);
  for (let i = 0; i < 4; i++) {
    const x = rng.int(5, 23);
    const y = rng.int(9, 16);
    const r = rng.int(2, 5);
    px.fillEllipse(x, y, r, Math.round(r * 0.7), 0x484d54);
    px.fillEllipse(x - 1, y - 1, Math.max(1, r - 2), Math.max(1, Math.round(r * 0.4)), 0x5d636c);
  }
  px.outline(Colors.outline, 180);
  return px;
}

function drawBush(rng: RNG): PixelCanvas {
  const px = new PixelCanvas(20, 16);
  px.fillEllipse(10, 14, 8, 2, Colors.shadow, 55);
  for (let i = 0; i < 5; i++) {
    px.fillEllipse(rng.int(5, 15), rng.int(7, 12), rng.int(3, 5), rng.int(2, 4), rng.pick([0x284c2d, 0x1d3823, 0x356239]));
  }
  px.outline(Colors.outline, 150);
  return px;
}

function drawStump(rng: RNG): PixelCanvas {
  const px = new PixelCanvas(14, 12);
  const height = rng.int(4, 6);
  px.fillEllipse(7, 10, 5, 2, Colors.shadow, 60);
  px.fillRect(4, 10 - height, 6, height, 0x3a2a1c);
  px.fillEllipse(7, 10 - height, 3, 2, 0x6b5236);
  px.px(7, 10 - height, 0x4a3a25);
  px.outline(Colors.outline, 170);
  return px;
}

function drawFir(rng: RNG, snowy: boolean): PixelCanvas {
  const h = rng.int(39, 52);
  const px = new PixelCanvas(25, h);
  const cx = 12;
  px.fillEllipse(cx, h - 2, 7, 3, Colors.shadow, 65);
  px.fillRect(cx - 1, 12, 3, h - 14, 0x332518);
  for (let y = 4; y < h - 8; y += 5) {
    const span = Math.min(11, 3 + Math.round(y * 0.17));
    px.fillPolygon([
      { x: cx, y: y - 3 }, { x: cx - span, y: y + 6 },
      { x: cx - 2, y: y + 4 }, { x: cx + span, y: y + 6 },
    ], y < h * 0.45 ? 0x1c3b2a : 0x173222);
    px.line(cx - span + 2, y + 4, cx - 1, y - 1, 0x315943, 150);
    if (snowy) px.line(cx - span + 2, y + 3, cx + Math.round(span * 0.3), y + 2, 0xc7d0ca, 210);
  }
  px.outline(Colors.outline, 205);
  return px;
}

function drawBirch(rng: RNG): PixelCanvas {
  const h = rng.int(30, 39);
  const px = new PixelCanvas(26, h);
  const cx = 13;
  px.fillEllipse(cx, h - 2, 8, 3, Colors.shadow, 58);
  px.fillRect(cx - 1, 11, 3, h - 13, 0xc5c0a9);
  for (let y = 14; y < h - 4; y += 5) px.px(cx, y, 0x34322d);
  for (let i = 0; i < 8; i++) {
    const x = cx + rng.int(-8, 8);
    const y = rng.int(5, 17);
    px.fillEllipse(x, y, rng.int(3, 6), rng.int(2, 4), rng.pick([0x36583b, 0x4d7047, 0x29452f]));
  }
  px.outline(Colors.outline, 185);
  return px;
}

function drawAutumnTree(rng: RNG): PixelCanvas {
  const h = rng.int(33, 43);
  const px = new PixelCanvas(31, h);
  const cx = 15;
  px.fillEllipse(cx, h - 2, 9, 3, Colors.shadow, 60);
  px.fillRect(cx - 1, 15, 3, h - 17, 0x4a2d1d);
  const leaves = [0x74331d, 0x984625, 0xb35f2b, 0xce8440, 0x6e4825];
  for (let i = 0; i < 11; i++) {
    px.fillEllipse(cx + rng.int(-10, 10), rng.int(6, 20), rng.int(4, 7), rng.int(3, 5), rng.pick(leaves));
  }
  px.outline(Colors.outline, 190);
  return px;
}

function drawOak(rng: RNG): PixelCanvas {
  const h = rng.int(35, 45);
  const px = new PixelCanvas(36, h);
  const cx = 18;
  px.fillEllipse(cx, h - 2, 11, 3, Colors.shadow, 62);
  px.fillRect(cx - 2, 17, 5, h - 19, 0x46301e);
  px.line(cx - 1, 18, cx - 7, 10, 0x3a2719);
  px.line(cx + 1, 19, cx + 8, 11, 0x3a2719);
  const leaves = [0x1b3822, 0x28502c, 0x37653a, 0x4b7744];
  for (let i = 0; i < 13; i++) {
    px.fillEllipse(cx + rng.int(-12, 12), rng.int(6, 20), rng.int(4, 8), rng.int(3, 6), rng.pick(leaves));
  }
  px.outline(Colors.outline, 195);
  return px;
}

function drawWillow(rng: RNG): PixelCanvas {
  const h = rng.int(38, 49);
  const px = new PixelCanvas(38, h);
  const cx = 19;
  px.fillEllipse(cx, h - 2, 12, 3, Colors.shadow, 60);
  px.fillRect(cx - 2, 16, 4, h - 18, 0x4a3725);
  const crown = [0x294d34, 0x376044, 0x486f50];
  for (let i = 0; i < 10; i++) {
    const x = cx + rng.int(-12, 12);
    const y = rng.int(7, 18);
    px.fillEllipse(x, y, rng.int(4, 7), rng.int(3, 5), rng.pick(crown));
    px.line(x, y + 2, x + rng.int(-2, 2), y + rng.int(9, 17), rng.pick(crown), 185);
  }
  px.outline(Colors.outline, 185);
  return px;
}

function drawCedar(rng: RNG): PixelCanvas {
  const h = rng.int(43, 56);
  const px = new PixelCanvas(30, h);
  const cx = 15;
  px.fillEllipse(cx, h - 2, 8, 3, Colors.shadow, 65);
  px.fillRect(cx - 1, 9, 3, h - 11, 0x33271c);
  for (let y = 5; y < h - 9; y += 4) {
    const age = y / h;
    const span = Math.round(4 + age * 10 + Math.sin(y * 0.7) * 2);
    px.line(cx - span, y + 5, cx, y, 0x1e3b2a, 235);
    px.line(cx, y, cx + span, y + 5, 0x172f23, 235);
    px.line(cx - span + 2, y + 4, cx - 1, y + 1, 0x355a3c, 150);
  }
  px.outline(Colors.outline, 205);
  return px;
}

function drawFern(rng: RNG): PixelCanvas {
  const px = new PixelCanvas(20, 15);
  px.fillEllipse(10, 13, 8, 2, Colors.shadow, 36);
  const colours = [0x31593a, 0x427048, 0x24452f];
  for (let arm = 0; arm < 7; arm++) {
    const ex = 10 + rng.int(-8, 8);
    const ey = rng.int(2, 9);
    const c = rng.pick(colours);
    px.line(10, 13, ex, ey, c);
    const steps = 3;
    for (let j = 1; j <= steps; j++) {
      const x = Math.round(10 + (ex - 10) * j / (steps + 1));
      const y = Math.round(13 + (ey - 13) * j / (steps + 1));
      px.px(x + (arm & 1 ? 1 : -1), y, c, 190);
    }
  }
  return px;
}

function drawFallenLog(rng: RNG): PixelCanvas {
  const px = new PixelCanvas(31, 15);
  px.fillEllipse(15, 13, 13, 2, Colors.shadow, 45);
  const rise = rng.int(-2, 2);
  px.line(4, 10, 27, 8 + rise, 0x382719, 255);
  px.line(4, 9, 27, 7 + rise, 0x60452a, 255);
  px.fillEllipse(5, 9, 3, 3, 0x755737);
  px.px(5, 9, 0x332418);
  for (let i = 0; i < 6; i++) px.px(rng.int(7, 25), rng.int(6, 10), 0x46613b, 150);
  px.outline(Colors.outline, 150);
  return px;
}

function drawAlder(rng: RNG): PixelCanvas {
  const h = rng.int(27, 36);
  const px = new PixelCanvas(27, h);
  const cx = 13;
  px.fillEllipse(cx, h - 2, 8, 2, Colors.shadow, 50);
  for (const root of [-4, 0, 4]) px.line(cx, h - 4, cx + root, h - 1, 0x3b2e22);
  px.fillRect(cx - 1, 11, 3, h - 14, 0x584331);
  for (let i = 0; i < 9; i++) {
    px.fillEllipse(cx + rng.int(-8, 8), rng.int(5, 15), rng.int(3, 5), rng.int(2, 4), rng.pick([0x294d36, 0x3b6547, 0x527957]));
  }
  px.outline(Colors.outline, 180);
  return px;
}

function drawHeather(rng: RNG): PixelCanvas {
  const px = new PixelCanvas(18, 12);
  for (let i = 0; i < 11; i++) {
    const x = rng.int(2, 15);
    const y = rng.int(4, 10);
    px.line(x, 11, x + rng.int(-1, 1), y, 0x3d5938, 180);
    px.px(x, y, rng.pick([0x8d6c8a, 0xa47e9c, 0x75657f]), 210);
  }
  return px;
}

function drawLilyPads(rng: RNG): PixelCanvas {
  const px = new PixelCanvas(24, 12);
  for (let i = 0; i < 5; i++) {
    const x = rng.int(4, 20);
    const y = rng.int(4, 9);
    px.fillEllipse(x, y, rng.int(2, 4), rng.int(1, 2), rng.pick([0x31573d, 0x416b48, 0x254632]), 225);
    px.px(x + 1, y, 0x172f26, 180);
    if (i === 0 && rng.bool(0.55)) px.px(x, y - 2, 0xb8a3b8, 230);
  }
  return px;
}

function drawGrassTuft(rng: RNG, snow: boolean): PixelCanvas {
  const px = new PixelCanvas(14, 12);
  px.fillEllipse(7, 10, 5, 2, Colors.shadow, 36);
  const colors = snow ? [0x6d766b, 0x8c9486] : [0x6f6535, 0x8a7841, 0x514d2c];
  for (let i = 0; i < 8; i++) {
    const x = 3 + rng.int(0, 8);
    px.line(7, 10, x, rng.int(2, 7), rng.pick(colors));
  }
  return px;
}

function drawReeds(rng: RNG, glowing: boolean): PixelCanvas {
  const px = new PixelCanvas(18, 19);
  px.fillEllipse(9, 17, 7, 2, Colors.shadow, 42);
  for (let i = 0; i < 9; i++) {
    const x = 3 + i + rng.int(-1, 1);
    const top = rng.int(3, 10);
    px.line(9, 17, x, top, glowing ? 0x3f7956 : 0x59653b);
    if (i % 3 === 0) {
      px.fillRect(x - 1, top - 2, 2, 3, glowing ? 0x55d9a8 : 0x6f4d2c);
      if (glowing) px.px(x, top - 3, 0x9ffff0, 220);
    }
  }
  return px;
}

function drawCrystalSpire(rng: RNG): PixelCanvas {
  const h = rng.int(30, 43);
  const px = new PixelCanvas(31, h);
  px.fillEllipse(15, h - 3, 11, 4, Colors.shadow, 62);
  const shard = (x: number, top: number, w: number, base: number): void => {
    px.fillPolygon([{ x, y: top }, { x: x - w, y: base }, { x: x + w, y: base }], 0x344267);
    px.fillPolygon([{ x, y: top }, { x, y: base }, { x: x - w, y: base }], 0x6579a8, 235);
    px.line(x, top + 1, x, base - 1, 0xa8b6d5, 210);
  };
  shard(15, 2, 7, h - 4);
  shard(7, 13, 5, h - 3);
  shard(23, 10, 6, h - 3);
  for (let i = 0; i < 5; i++) px.px(rng.int(7, 23), rng.int(8, h - 8), 0xcbd8ee, 190);
  px.outline(Colors.outline, 205);
  return px;
}

function drawCactus(rng: RNG): PixelCanvas {
  const h = rng.int(25, 35);
  const px = new PixelCanvas(21, h);
  const cx = 10;
  px.fillEllipse(cx, h - 2, 6, 2, Colors.shadow, 55);
  px.fillRect(cx - 2, 5, 5, h - 7, 0x49603a);
  px.line(cx - 1, 6, cx - 1, h - 4, 0x738052, 170);
  for (const side of [-1, 1]) {
    const y = rng.int(11, 18);
    px.fillRect(cx + side * 3 - (side < 0 ? 3 : 0), y, 4, 4, 0x49603a);
    px.fillRect(cx + side * 6 - (side < 0 ? 2 : 0), y - 5, 3, 7, 0x49603a);
  }
  px.outline(Colors.outline, 190);
  return px;
}

function drawBasaltPillar(rng: RNG): PixelCanvas {
  const h = rng.int(26, 40);
  const px = new PixelCanvas(24, h);
  px.fillEllipse(12, h - 2, 8, 3, Colors.shadow, 65);
  const w = rng.int(7, 10);
  px.fillPolygon([{ x: 12 - w, y: 9 }, { x: 12 - w + 3, y: 4 }, { x: 12 + w - 2, y: 6 }, { x: 12 + w, y: h - 4 }, { x: 12 - w, y: h - 4 }], 0x24272c);
  px.fillPolygon([{ x: 12 - w + 3, y: 4 }, { x: 12 + 2, y: 2 }, { x: 12 + w - 2, y: 6 }, { x: 12 - w, y: 9 }], 0x50545a);
  px.line(12, 6, 12, h - 5, 0x111317, 180);
  px.outline(Colors.outline, 210);
  return px;
}

function drawIceBoulder(rng: RNG): PixelCanvas {
  const px = new PixelCanvas(26, 23);
  px.fillEllipse(13, 20, 10, 3, Colors.shadow, 55);
  px.fillPolygon([{ x: 3, y: 17 }, { x: 8, y: 5 }, { x: 17, y: 2 }, { x: 23, y: 14 }, { x: 20, y: 19 }, { x: 6, y: 19 }], 0x537786);
  px.fillPolygon([{ x: 8, y: 5 }, { x: 17, y: 2 }, { x: 13, y: 14 }, { x: 5, y: 16 }], 0x91acb4);
  px.line(17, 3, 13, 14, 0xc7d4d4, 190);
  if (rng.bool()) px.line(8, 6, 13, 14, 0x315b6c, 125);
  px.outline(Colors.outline, 185);
  return px;
}

function drawMushrooms(rng: RNG): PixelCanvas {
  const px = new PixelCanvas(19, 15);
  px.fillEllipse(9, 13, 7, 2, Colors.shadow, 40);
  for (let i = 0; i < 4; i++) {
    const x = 4 + i * 4 + rng.int(-1, 1);
    const y = rng.int(6, 10);
    px.fillRect(x, y, 2, 5, 0xaaa184);
    px.fillEllipse(x + 1, y, rng.int(2, 3), 2, rng.pick([0x6d3c31, 0x8c5537, 0x596a42]));
  }
  return px;
}

function drawScrap(rng: RNG): PixelCanvas {
  const px = new PixelCanvas(25, 16);
  px.fillEllipse(12, 14, 10, 2, Colors.shadow, 45);
  for (let i = 0; i < 10; i++) {
    const x = rng.int(3, 21), y = rng.int(7, 13);
    px.fillRect(x, y, rng.int(2, 5), rng.int(1, 3), rng.pick([0x41494d, 0x6c4b35, 0x79684a]));
  }
  px.line(4, 12, 19, 5, 0x252b2e, 190);
  px.outline(Colors.outline, 145);
  return px;
}

function drawPipeRack(rng: RNG): PixelCanvas {
  const px = new PixelCanvas(39, 29);
  px.fillEllipse(19, 27, 15, 3, Colors.shadow, 58);
  for (const x of [7, 31]) {
    px.fillRect(x - 2, 10, 4, 16, 0x3c4244);
    px.line(x - 1, 10, x - 1, 25, 0x697173, 140);
  }
  for (let y = 10; y <= 20; y += 5) {
    px.fillRect(7, y, 25, 3, rng.pick([0x6b3c2c, 0x4c5557, 0x7d6843]));
    px.line(8, y, 30, y, 0x929a96, 110);
  }
  px.outline(Colors.outline, 185);
  return px;
}

function drawFuelTank(rng: RNG): PixelCanvas {
  const px = new PixelCanvas(35, 37);
  px.fillEllipse(17, 34, 14, 3, Colors.shadow, 65);
  px.fillRect(6, 13, 23, 18, 0x555c5d);
  px.fillEllipse(17, 13, 11, 5, 0x777e7b);
  px.fillEllipse(17, 31, 11, 4, 0x3c4243);
  px.fillRect(7, 17, 21, 3, 0x78422d);
  px.fillRect(15, 7, 4, 5, 0x343a3b);
  if (rng.bool()) px.px(24, 16, 0xd3af4e);
  px.outline(Colors.outline, 200);
  return px;
}

function drawRelayDish(rng: RNG): PixelCanvas {
  const px = new PixelCanvas(54, 49);
  px.fillEllipse(27, 46, 17, 4, Colors.shadow, 65);
  px.fillRect(22, 28, 10, 17, 0x444b4d);
  px.fillRect(18, 41, 18, 4, 0x2b3032);
  px.line(27, 29, 30, 19, 0x8a928f);
  px.fillEllipse(25, 17, 17, 9, 0x596264);
  px.fillEllipse(20, 14, 11, 5, 0x858d89);
  px.line(27, 18, 34, 10, 0x252a2c);
  px.px(34, 9, 0xd2b64d);
  px.fillRect(14, 35, 8, 8, 0x3c4446);
  px.fillRect(16, 37, 4, 2, rng.bool() ? 0x8ca86b : 0x576d5b);
  px.outline(Colors.outline, 205);
  return px;
}

function drawBunker(rng: RNG): PixelCanvas {
  const px = new PixelCanvas(58, 39);
  px.fillEllipse(29, 36, 24, 5, Colors.shadow, 70);
  px.fillPolygon([{ x: 5, y: 27 }, { x: 13, y: 13 }, { x: 44, y: 13 }, { x: 53, y: 27 }, { x: 48, y: 35 }, { x: 9, y: 35 }], 0x404541);
  px.fillPolygon([{ x: 13, y: 13 }, { x: 21, y: 8 }, { x: 45, y: 12 }, { x: 44, y: 17 }, { x: 13, y: 17 }], 0x71736b);
  px.fillRect(15, 23, 28, 4, 0x151918);
  px.fillRect(25, 27, 8, 8, 0x262b29);
  for (let i = 0; i < 5; i++) px.px(rng.int(10, 48), rng.int(16, 32), 0x8b7c61, 120);
  px.outline(Colors.outline, 210);
  return px;
}

function drawGeoVent(rng: RNG): PixelCanvas {
  const px = new PixelCanvas(31, 38);
  px.fillEllipse(15, 34, 12, 4, Colors.shadow, 60);
  for (let i = 0; i < 7; i++) {
    const x = 5 + i * 3 + rng.int(-1, 1);
    const top = rng.int(17, 25);
    px.fillPolygon([{ x, y: 33 }, { x: x - 2, y: top + 3 }, { x: x + 1, y: top }, { x: x + 3, y: 33 }], rng.pick([0x30353a, 0x454b50, 0x5c5f5d]));
  }
  for (let i = 0; i < 9; i++) {
    const x = 15 + rng.int(-7, 7), y = 3 + rng.int(0, 16);
    px.px(x, y, rng.pick([0x8a9994, 0xb2bbb2, 0x6f7f7c]), rng.int(45, 105));
  }
  px.outline(Colors.outline, 170);
  return px;
}

function drawDropshipWreck(rng: RNG): PixelCanvas {
  const px = new PixelCanvas(86, 50);
  px.fillEllipse(43, 46, 36, 6, Colors.shadow, 75);
  px.fillPolygon([{ x: 7, y: 35 }, { x: 22, y: 20 }, { x: 64, y: 18 }, { x: 79, y: 31 }, { x: 66, y: 42 }, { x: 20, y: 44 }], 0x454b50);
  px.fillPolygon([{ x: 22, y: 20 }, { x: 36, y: 12 }, { x: 65, y: 18 }, { x: 56, y: 27 }, { x: 16, y: 31 }], 0x747c7d);
  px.fillPolygon([{ x: 39, y: 13 }, { x: 55, y: 17 }, { x: 50, y: 24 }, { x: 34, y: 22 }], 0x243a43);
  px.fillPolygon([{ x: 8, y: 35 }, { x: 1, y: 27 }, { x: 25, y: 31 }], 0x343a3e);
  px.fillPolygon([{ x: 69, y: 28 }, { x: 84, y: 20 }, { x: 78, y: 35 }], 0x343a3e);
  px.fillRect(25, 34, 28, 3, 0x6c3d2a);
  for (let i = 0; i < 11; i++) px.fillRect(rng.int(12, 73), rng.int(25, 43), rng.int(1, 3), 1, rng.pick([0x24282c, 0x8a7044, 0x7f3e29]));
  px.outline(Colors.outline, 215);
  return px;
}

function drawNeutralTurret(rng: RNG): PixelCanvas {
  const px = new PixelCanvas(34, 39);
  px.fillEllipse(17, 36, 12, 3, Colors.shadow, 65);
  px.fillPolygon([{ x: 8, y: 33 }, { x: 11, y: 23 }, { x: 23, y: 23 }, { x: 27, y: 33 }], 0x42494a);
  px.fillEllipse(17, 22, 9, 5, 0x626a69);
  const dir = rng.bool() ? 1 : -1;
  px.fillRect(dir > 0 ? 18 : 2, 19, 15, 3, 0x303638);
  px.fillRect(14, 14, 7, 8, 0x4e5657);
  px.px(17, 16, 0xd2b64d);
  px.outline(Colors.outline, 205);
  return px;
}

function drawCityRuin(rng: RNG): PixelCanvas {
  const px = new PixelCanvas(70, 61);
  px.fillEllipse(35, 57, 29, 5, Colors.shadow, 68);
  px.fillRect(9, 25, 23, 30, 0x444847);
  px.fillRect(38, 14, 24, 41, 0x505553);
  px.fillPolygon([{ x: 9, y: 25 }, { x: 19, y: 18 }, { x: 32, y: 25 }], 0x6c6e67);
  px.fillPolygon([{ x: 38, y: 14 }, { x: 49, y: 7 }, { x: 62, y: 14 }], 0x777971);
  // Bite large, readable holes out of the shell.
  px.fillRect(16, 32, 8, 11, Colors.transparentKey, 0);
  px.fillRect(45, 22, 9, 13, Colors.transparentKey, 0);
  for (let y = 29; y < 52; y += 9) px.line(11, y, 30, y, 0x252928, 150);
  for (let i = 0; i < 13; i++) px.fillRect(rng.int(7, 63), rng.int(49, 58), rng.int(2, 5), rng.int(1, 2), rng.pick([0x373b3a, 0x656760]));
  px.outline(Colors.outline, 210);
  return px;
}

function drawOverpassPier(rng: RNG): PixelCanvas {
  const px = new PixelCanvas(80, 55);
  px.fillEllipse(40, 52, 31, 4, Colors.shadow, 65);
  for (const x of [20, 58]) {
    px.fillRect(x - 5, 25, 10, 25, 0x474b49);
    px.line(x - 4, 26, x - 4, 49, 0x777b74, 135);
  }
  px.fillPolygon([{ x: 3, y: 18 }, { x: 15, y: 10 }, { x: 75, y: 19 }, { x: 64, y: 27 }], 0x6d706a);
  px.fillPolygon([{ x: 3, y: 18 }, { x: 64, y: 27 }, { x: 64, y: 33 }, { x: 3, y: 24 }], 0x383c3b);
  px.line(9, 17, 69, 25, 0xb0a35e, 170);
  for (let i = 0; i < 8; i++) px.fillRect(rng.int(5, 70), rng.int(20, 31), rng.int(2, 5), 1, 0x272b2a, 120);
  px.outline(Colors.outline, 200);
  return px;
}

function drawSnowShrub(rng: RNG): PixelCanvas {
  const px = drawGrassTuft(rng, true);
  for (let x = 3; x < 11; x += 2) px.px(x, rng.int(4, 8), 0xd7d9ce, 180);
  return px;
}

function drawFlowers(rng: RNG): PixelCanvas {
  const px = new PixelCanvas(16, 12);
  const colors = [0xc6b65d, 0xb57862, 0x8e9dc0, 0xd0c6a6];
  for (let i = 0; i < 8; i++) {
    const x = rng.int(2, 13), y = rng.int(3, 9);
    px.px(x, y + 1, 0x365236);
    px.px(x, y, rng.pick(colors));
  }
  return px;
}

/*
 * Inhabited landscape props use the same visual grammar as military
 * structures: a real 2:1 footprint, two differently lit wall planes, a
 * foundation and a roof with thickness. The first pass was a set of flat
 * polygons; these helpers make the buildings occupy space before the unique
 * clutter pass says what each place is used for.
 */

interface NaturalPoint { x: number; y: number; }

interface NaturalHouseStyle {
  wallLight: number;
  wallMid: number;
  wallDark: number;
  timber: number;
  foundation: number;
  roofLight: number;
  roofMid: number;
  roofDark: number;
  material: 'logs' | 'boards' | 'timber' | 'metal';
}

interface NaturalHouseShape {
  top: [NaturalPoint, NaturalPoint, NaturalPoint, NaturalPoint];
  ground: [NaturalPoint, NaturalPoint, NaturalPoint, NaturalPoint];
  ridge: [NaturalPoint, NaturalPoint];
}

function at(a: NaturalPoint, b: NaturalPoint, t: number): NaturalPoint {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

function lower(p: NaturalPoint, y: number): NaturalPoint {
  return { x: p.x, y: p.y + y };
}

function drawFaceInset(
  px: PixelCanvas, a: NaturalPoint, b: NaturalPoint,
  t0: number, t1: number, y0: number, y1: number,
  frame: number, fill: number,
): void {
  const p0 = lower(at(a, b, t0), y0);
  const p1 = lower(at(a, b, t1), y0);
  const p2 = lower(at(a, b, t1), y1);
  const p3 = lower(at(a, b, t0), y1);
  px.fillPolygon([p0, p1, p2, p3], frame);
  const inset = Math.min(0.035, (t1 - t0) * 0.18);
  px.fillPolygon([
    lower(at(a, b, t0 + inset), y0 + 2),
    lower(at(a, b, t1 - inset), y0 + 2),
    lower(at(a, b, t1 - inset), y1 - 2),
    lower(at(a, b, t0 + inset), y1 - 2),
  ], fill);
}

function drawIsoHouse(
  px: PixelCanvas,
  ground: [NaturalPoint, NaturalPoint, NaturalPoint, NaturalPoint],
  wallHeight: number,
  roofHeight: number,
  style: NaturalHouseStyle,
  shadow = true,
): NaturalHouseShape {
  const [, e, s, w] = ground;
  const top = ground.map((p) => lower(p, -wallHeight)) as NaturalHouseShape['top'];
  const [tn, te, ts, tw] = top;
  const ridge0 = lower(at(tn, tw, 0.5), -roofHeight);
  const ridge1 = lower(at(te, ts, 0.5), -roofHeight);

  if (shadow) {
    px.fillPolygon(ground.map((p) => ({ x: p.x + 5, y: p.y + 3 })), Colors.shadow, 74);
  }

  // Stone or timber sill: a separate low extrusion makes the walls feel
  // planted rather than pasted onto the tile.
  px.fillPolygon([lower(tw, wallHeight - 4), lower(ts, wallHeight - 4), s, w], style.foundation);
  px.fillPolygon([lower(te, wallHeight - 4), lower(ts, wallHeight - 4), s, e], style.foundation);

  // Viewer-facing wall planes. The left plane catches the north-west light.
  px.fillPolygon([tw, ts, s, w], style.wallLight);
  px.fillPolygon([te, ts, s, e], style.wallDark);
  px.fillPolygon([te, ts, ridge1], style.wallMid);

  if (style.material === 'logs') {
    for (let y = 4; y < wallHeight - 3; y += 4) {
      px.line(tw.x, tw.y + y, ts.x, ts.y + y, style.wallDark, 175);
      px.line(te.x, te.y + y, ts.x, ts.y + y, style.timber, 145);
    }
    for (let t = 0.16; t < 1; t += 0.2) {
      const p = at(tw, ts, t);
      px.fillRect(p.x - 1, p.y + 2, 2, 2, style.wallMid);
    }
  } else {
    const segments = style.material === 'metal' ? 6 : 5;
    for (let i = 1; i < segments; i++) {
      const t = i / segments;
      const a = at(tw, ts, t);
      const b = at(te, ts, t);
      px.line(a.x, a.y + 1, a.x, a.y + wallHeight - 4, style.wallDark, 145);
      px.line(b.x, b.y + 1, b.x, b.y + wallHeight - 4, style.timber, 125);
    }
  }

  // Corner posts and a heavy eave beam survive even at minimap-like zoom.
  for (const p of [tw, ts, te]) px.fillRect(p.x - 1, p.y, 3, wallHeight - 3, style.timber);
  px.line(tw.x, tw.y + 1, ts.x, ts.y + 1, style.timber);
  px.line(te.x, te.y + 1, ts.x, ts.y + 1, style.timber);

  if (style.material === 'timber') {
    px.line(tw.x + 2, tw.y + wallHeight - 5, ts.x - 2, ts.y + 4, style.timber);
    px.line(te.x + 2, te.y + wallHeight - 5, ts.x - 2, ts.y + 4, style.timber);
  }

  // Gabled roof, rear plane first. A dark two-pixel eave makes the roof a
  // slab instead of a painted shape.
  px.fillPolygon([tn, te, ridge1, ridge0], style.roofLight);
  px.fillPolygon([ridge0, ridge1, ts, tw], style.roofMid);
  px.line(tw.x - 2, tw.y + 1, ts.x + 2, ts.y + 1, style.roofDark);
  px.line(te.x + 1, te.y + 1, ts.x + 2, ts.y + 1, style.roofDark);
  px.line(ridge0.x, ridge0.y, ridge1.x, ridge1.y, style.roofDark);
  px.line(ridge0.x, ridge0.y - 1, ridge1.x, ridge1.y - 1, style.roofLight);

  // Shingle/corrugation rhythm follows the actual roof planes.
  for (const t of [0.32, 0.64]) {
    const a = at(ridge0, tw, t);
    const b = at(ridge1, ts, t);
    px.line(a.x, a.y, b.x, b.y, style.roofDark, 155);
  }
  for (const t of [0.2, 0.42, 0.64, 0.84]) {
    const a = at(ridge0, ridge1, t);
    const b = at(tw, ts, t);
    px.line(a.x, a.y + 1, b.x, b.y, style.roofDark, 90);
  }

  return { top, ground, ridge: [ridge0, ridge1] };
}

/**
 * Finish a natural prop against the exact pivot used by SpriteLibrary.
 *
 * Props are anchored at `(width / 2, height - 2)`. Hand-picking a canvas
 * height made several first-pass sites float or lose their bottom outline.
 * Deriving the output height from the lowest authored pixel guarantees that
 * the final outline itself lands on the pivot, with one transparent safety
 * row below it. Symmetric horizontal padding preserves the authored centre.
 */
function finishNaturalProp(src: PixelCanvas, outlineAlpha: number): PixelCanvas {
  let bottom = -1;
  for (let y = 0; y < src.height; y++) {
    for (let x = 0; x < src.width; x++) {
      if (src.get(x, y) >= 0) bottom = y;
    }
  }
  const sidePad = 2;
  const topPad = 2;
  const out = new PixelCanvas(src.width + sidePad * 2, Math.max(5, bottom + topPad + 3));
  out.blit(src, sidePad, topPad);
  out.outline(Colors.outline, outlineAlpha);
  return out;
}

/** A thick isometric stone/wood slab with both viewer-facing sides. */
function drawIsoSlab(
  px: PixelCanvas, cx: number, northY: number, halfW: number, halfH: number, thickness: number,
  top: number, left: number, right: number,
): void {
  const n = { x: cx, y: northY };
  const e = { x: cx + halfW, y: northY + halfH };
  const s = { x: cx, y: northY + halfH * 2 };
  const w = { x: cx - halfW, y: northY + halfH };
  px.fillPolygon([w, s, lower(s, thickness), lower(w, thickness)], left);
  px.fillPolygon([s, e, lower(e, thickness), lower(s, thickness)], right);
  px.fillPolygon([n, e, s, w], top);
  px.line(w.x, w.y, s.x, s.y, 0xa0a49d, 125);
  px.line(s.x, s.y, e.x, e.y, 0x30383c, 150);
}

const LOG_HOUSE: NaturalHouseStyle = {
  wallLight: 0x8d6238, wallMid: 0x6f482c, wallDark: 0x52331f,
  timber: 0x352319, foundation: 0x4b4a3f,
  roofLight: 0x71664c, roofMid: 0x494337, roofDark: 0x292720,
  material: 'logs',
};

function drawWoodlandShack(rng: RNG): PixelCanvas {
  const px = new PixelCanvas(84, 70);
  const shape = drawIsoHouse(px, [
    { x: 37, y: 42 }, { x: 70, y: 52 }, { x: 45, y: 65 }, { x: 12, y: 55 },
  ], 21, 12, LOG_HOUSE);
  const [, te, ts, tw] = shape.top;

  drawFaceInset(px, tw, ts, 0.2, 0.47, 6, 14, 0x2b2119, 0x31505a);
  px.line(20, 39, 27, 41, 0xa9c47c, 180);
  drawFaceInset(px, te, ts, 0.25, 0.61, 5, 21, 0x281b14, 0x3a2519);
  px.line(58, 39, 49, 58, 0x9a6b39, 150);
  px.px(56, 48, 0xe2b55e);

  // Rubble-stone chimney with a soot-dark cap and a mossy roof patch.
  px.fillPolygon([{ x: 23, y: 21 }, { x: 29, y: 19 }, { x: 34, y: 21 }, { x: 28, y: 24 }], 0x746c58);
  px.fillRect(23, 9 + rng.int(-1, 1), 7, 13, 0x625c50);
  px.fillRect(22, 8, 9, 3, 0x302d29);
  px.px(24, 13, 0x99917a); px.px(28, 17, 0x3e3c37);
  px.fillPolygon([{ x: 30, y: 25 }, { x: 39, y: 28 }, { x: 32, y: 32 }, { x: 24, y: 29 }], 0x4b5d39, 210);

  // Chopping block, axe and a substantial split-log stack.
  px.fillEllipse(10, 62, 5, 3, 0x563822);
  px.fillRect(8, 56, 5, 6, 0x6e492a);
  px.line(11, 56, 17, 50, 0x9f8253);
  px.fillPolygon([{ x: 16, y: 49 }, { x: 21, y: 50 }, { x: 17, y: 54 }], 0x777d78);
  for (let row = 0; row < 3; row++) {
    for (let i = 0; i < 4 - row; i++) {
      const x = 62 + i * 5 + row * 2;
      const y = 61 - row * 4;
      px.fillRect(x, y, 7, 3, row & 1 ? 0x604025 : 0x7a512d);
      px.px(x + 6, y + 1, 0xc08c4c);
    }
  }
  return finishNaturalProp(px, 210);
}

function drawFishingCamp(rng: RNG): PixelCanvas {
  const px = new PixelCanvas(118, 74);
  px.fillEllipse(58, 68, 52, 5, Colors.shadow, 50);

  // Pier first, so the hut and net rack sit on top of it instead of floating.
  px.fillPolygon([{ x: 3, y: 56 }, { x: 75, y: 35 }, { x: 91, y: 41 }, { x: 18, y: 64 }], 0x5c4027);
  px.fillPolygon([{ x: 3, y: 53 }, { x: 75, y: 32 }, { x: 91, y: 38 }, { x: 18, y: 61 }], 0x8a633a);
  px.line(5, 53, 76, 32, 0xc08d50);
  for (let i = 0; i < 10; i++) {
    const a = at({ x: 8, y: 54 }, { x: 83, y: 36 }, i / 10);
    px.line(a.x, a.y - 2, a.x + 8, a.y + 4, 0x48301f, 190);
  }
  for (const p of [{ x: 12, y: 57 }, { x: 31, y: 54 }, { x: 70, y: 42 }, { x: 87, y: 39 }]) {
    px.fillRect(p.x, p.y, 3, 13, 0x302319);
    px.px(p.x, p.y, 0xa07746);
  }

  const fishStyle: NaturalHouseStyle = {
    wallLight: 0x8a7650, wallMid: 0x6b593e, wallDark: 0x4b4231,
    timber: 0x352b21, foundation: 0x4b3b2a,
    roofLight: 0x687970, roofMid: 0x3f5652, roofDark: 0x253b39,
    material: 'boards',
  };
  const shape = drawIsoHouse(px, [
    { x: 80, y: 39 }, { x: 109, y: 48 }, { x: 89, y: 59 }, { x: 60, y: 50 },
  ], 18, 9, fishStyle, false);
  const [, te, ts, tw] = shape.top;
  drawFaceInset(px, tw, ts, 0.17, 0.45, 5, 13, 0x30291f, 0x41666c);
  drawFaceInset(px, te, ts, 0.24, 0.58, 4, 18, 0x2a211a, 0x38291f);
  px.px(98, 47, 0xe2b45b);

  // Boat, drying rack and a knotted net make this unmistakably a working camp.
  px.fillPolygon([{ x: 4, y: 43 }, { x: 20, y: 35 }, { x: 34, y: 39 }, { x: 17, y: 48 }], 0x382a22);
  px.fillPolygon([{ x: 8, y: 42 }, { x: 20, y: 37 }, { x: 30, y: 40 }, { x: 17, y: 45 }], rng.bool() ? 0xb45f3e : 0x4c7776);
  px.line(11, 42, 27, 40, 0xe0b878, 170);
  px.line(39, 30, 39, 53, 0x38281c);
  px.line(56, 27, 56, 48, 0x38281c);
  px.line(39, 30, 56, 27, 0x9a855a);
  for (let i = 0; i < 6; i++) {
    px.line(40 + i * 3, 31, 44 + i * 2, 47, 0xa49b73, 150);
    if ((i & 1) === 0) px.px(42 + i * 3, 33, 0xd56d47);
  }
  px.line(41, 36, 54, 44, 0x5f5944, 160);
  return finishNaturalProp(px, 205);
}

function drawRangerCabin(rng: RNG): PixelCanvas {
  const px = new PixelCanvas(98, 86);
  const rangerStyle: NaturalHouseStyle = {
    wallLight: 0x88613a, wallMid: 0x6c482d, wallDark: 0x4c321f,
    timber: 0x30241a, foundation: 0x53564c,
    roofLight: 0x5f765c, roofMid: 0x36533f, roofDark: 0x20362c,
    material: 'logs',
  };
  const shape = drawIsoHouse(px, [
    { x: 42, y: 52 }, { x: 79, y: 63 }, { x: 51, y: 78 }, { x: 14, y: 67 },
  ], 23, 13, rangerStyle);
  const [, te, ts, tw] = shape.top;
  drawFaceInset(px, tw, ts, 0.18, 0.43, 7, 15, 0x26302d, 0x47717b);
  px.line(22, 51, 30, 53, 0xc5d59a, 180);
  drawFaceInset(px, te, ts, 0.22, 0.52, 5, 23, 0x271b14, 0x3b281b);
  px.px(68, 56, 0xe3b95c);

  // Radio mast is a real lattice, guyed to the roof, with a direction vane.
  const mastX = 73 + rng.int(-1, 1);
  px.line(mastX, 41, mastX, 5, 0x6f7875);
  px.line(mastX - 4, 39, mastX, 8, 0x444b4b);
  px.line(mastX + 4, 39, mastX, 8, 0x444b4b);
  for (let y = 13; y < 39; y += 6) px.line(mastX - 3, y, mastX + 3, y, 0x8b938c);
  px.line(mastX, 8, mastX + 13, 12, 0x8b938c);
  px.fillPolygon([{ x: mastX + 13, y: 12 }, { x: mastX + 7, y: 8 }, { x: mastX + 7, y: 14 }], 0xc76d42);

  // Covered front step, water barrel and stacked winter firewood.
  px.fillPolygon([{ x: 40, y: 77 }, { x: 53, y: 71 }, { x: 62, y: 75 }, { x: 49, y: 82 }], 0x786046);
  px.line(43, 78, 58, 74, 0xb38b58);
  px.fillEllipse(81, 74, 5, 3, 0x4e3423);
  px.fillRect(76, 66, 10, 8, 0x4f6b66);
  px.line(77, 69, 85, 69, 0xa88454);
  for (let i = 0; i < 5; i++) {
    px.fillRect(5 + i * 6, 76 - (i & 1) * 3, 9, 4, i & 1 ? 0x5a3a23 : 0x704a29);
    px.px(12 + i * 6, 77 - (i & 1) * 3, 0xc08a48);
  }
  return finishNaturalProp(px, 215);
}

function drawHuntingLodge(rng: RNG): PixelCanvas {
  const px = new PixelCanvas(118, 88);
  const lodgeStyle: NaturalHouseStyle = {
    wallLight: 0x9a6335, wallMid: 0x75482b, wallDark: 0x4f2f20,
    timber: 0x342219, foundation: 0x555147,
    roofLight: 0x766451, roofMid: 0x493b31, roofDark: 0x29231f,
    material: 'timber',
  };
  const shape = drawIsoHouse(px, [
    { x: 46, y: 54 }, { x: 105, y: 72 }, { x: 65, y: 86 }, { x: 6, y: 68 },
  ], 25, 15, lodgeStyle);
  const [, te, ts, tw] = shape.top;

  // Three warm windows and a broad double door sell a communal interior.
  for (const [a, b] of [[0.12, 0.29], [0.4, 0.57], [0.68, 0.85]] as const) {
    drawFaceInset(px, tw, ts, a, b, 7, 15, 0x30251c, 0x6f8890);
    const c = at(tw, ts, (a + b) * 0.5);
    px.px(c.x, c.y + 9, 0xe4bd67);
  }
  drawFaceInset(px, te, ts, 0.22, 0.62, 6, 25, 0x2a1b14, 0x493023);
  px.line(87, 54, 71, 76, 0xb38752, 160);
  px.line(73, 50, 88, 76, 0xb38752, 160);

  // Deep porch with posts, bench and a carved antler crest.
  px.fillPolygon([{ x: 23, y: 79 }, { x: 61, y: 71 }, { x: 78, y: 79 }, { x: 42, y: 87 }], 0x5f452e);
  px.fillPolygon([{ x: 22, y: 75 }, { x: 60, y: 67 }, { x: 78, y: 75 }, { x: 41, y: 84 }], 0x916b43);
  for (const p of [{ x: 26, y: 55 }, { x: 59, y: 65 }, { x: 73, y: 61 }]) px.fillRect(p.x, p.y, 3, 19, 0x3a271c);
  px.fillRect(28, 77, 20, 4, 0x5b3d28);
  px.fillRect(30, 73, 3, 7, 0x3b291e);
  px.fillRect(44, 76, 3, 7, 0x3b291e);
  px.fillRect(81, 44, 3, 8, 0xb89961);
  px.line(82, 45, 75, 39, 0xd1b477);
  px.line(82, 45, 90, 38, 0xd1b477);
  px.line(76, 39, 73, 35, 0xd1b477);
  px.line(89, 39, 93, 34, 0xd1b477);

  // Large masonry chimney is deliberately offset from the roof ridge.
  px.fillPolygon([{ x: 29, y: 26 }, { x: 38, y: 28 }, { x: 38, y: 43 }, { x: 29, y: 40 }], 0x5b554b);
  px.fillPolygon([{ x: 38, y: 28 }, { x: 44, y: 25 }, { x: 44, y: 39 }, { x: 38, y: 43 }], 0x3f3c37);
  px.fillPolygon([{ x: 28, y: 25 }, { x: 38, y: 22 }, { x: 45, y: 25 }, { x: 37, y: 29 }], 0x81796a);
  if (rng.bool()) px.px(32, 33, 0xa69c86);
  return finishNaturalProp(px, 220);
}

function drawStiltHut(rng: RNG): PixelCanvas {
  const px = new PixelCanvas(94, 96);
  px.fillEllipse(48, 91, 39, 5, Colors.shadow, 46);

  const deck: [NaturalPoint, NaturalPoint, NaturalPoint, NaturalPoint] = [
    { x: 45, y: 57 }, { x: 78, y: 67 }, { x: 51, y: 80 }, { x: 18, y: 70 },
  ];
  // Tall piles and cross bracing are drawn before the deck/building.
  for (const p of [deck[1], deck[2], deck[3], { x: 35, y: 75 }]) {
    px.fillRect(p.x - 1, p.y - 1, 4, 18, 0x3a2a1d);
    px.line(p.x, p.y, p.x + (p.x < 48 ? 10 : -10), 92, 0x241c16, 190);
    px.px(p.x, 91, 0x171b18);
  }
  px.fillPolygon(deck, 0x806344);
  px.line(deck[3].x, deck[3].y, deck[2].x, deck[2].y, 0xb18a59);

  const stiltStyle: NaturalHouseStyle = {
    wallLight: 0x8b7950, wallMid: 0x6a603f, wallDark: 0x49513b,
    timber: 0x382c20, foundation: 0x4c3827,
    roofLight: 0xb3a15f, roofMid: 0x7d6f3f, roofDark: 0x4b4329,
    material: 'boards',
  };
  const shape = drawIsoHouse(px, deck, 22, 14, stiltStyle, false);
  const [, te, ts, tw] = shape.top;
  drawFaceInset(px, tw, ts, 0.2, 0.48, 6, 14, 0x25312a, 0x4f7970);
  drawFaceInset(px, te, ts, 0.25, 0.62, 5, 22, 0x28211a, 0x3f3324);
  px.px(69, 60, 0xd8b45d);

  // Thick irregular reed fringe, not a clean factory-made roof edge.
  for (let i = 0; i < 15; i++) {
    const p = at(shape.ridge[0], shape.top[3], i / 14);
    px.line(p.x, p.y, p.x + rng.int(-1, 1), p.y + rng.int(3, 7), 0x655c34, 210);
  }

  // Boardwalk, fish basket and punt pole.
  px.fillPolygon([{ x: 2, y: 86 }, { x: 31, y: 72 }, { x: 39, y: 76 }, { x: 10, y: 91 }], 0x4b3726);
  px.fillPolygon([{ x: 3, y: 82 }, { x: 31, y: 69 }, { x: 39, y: 73 }, { x: 10, y: 87 }], 0x76593a);
  for (let i = 0; i < 7; i++) px.line(6 + i * 5, 81 - i * 2, 12 + i * 5, 85 - i * 2, 0x3c2d21);
  px.fillEllipse(76, 84, 7, 4, 0x594127);
  px.line(70, 84, 82, 84, 0xa48b59, 150);
  px.line(83, 85, 89, 57, 0x705537);
  return finishNaturalProp(px, 205);
}

function drawFarmstead(rng: RNG): PixelCanvas {
  const px = new PixelCanvas(130, 86);
  px.fillEllipse(65, 81, 56, 5, Colors.shadow, 56);

  // Silo is a complete second mass: conical cap, banded cylinder, hatch and
  // ladder. It is drawn first so the barn overlaps it naturally.
  const siloX = 102 + rng.int(-2, 2);
  px.fillEllipse(siloX, 79, 13, 4, Colors.shadow, 55);
  px.fillRect(siloX - 11, 36, 23, 40, 0x737b77);
  px.fillRect(siloX - 10, 36, 8, 40, 0xa5aaa0);
  px.fillRect(siloX + 7, 36, 5, 40, 0x515a58);
  px.fillEllipse(siloX, 36, 11, 5, 0xbfc0b1);
  px.fillPolygon([{ x: siloX - 12, y: 35 }, { x: siloX, y: 21 }, { x: siloX + 13, y: 35 }], 0x8c5b42);
  px.line(siloX, 23, siloX, 34, 0xd39a68, 160);
  for (let y = 45; y < 74; y += 8) px.line(siloX - 11, y, siloX + 11, y, 0x525b59, 170);
  px.line(siloX + 6, 41, siloX + 6, 73, 0x353d3d);
  for (let y = 45; y < 72; y += 5) px.line(siloX + 6, y, siloX + 11, y, 0x69716d);

  const barnStyle: NaturalHouseStyle = {
    wallLight: 0xb15b39, wallMid: 0x91432e, wallDark: 0x6c3026,
    timber: 0xe0c18a, foundation: 0x686158,
    roofLight: 0xbd7050, roofMid: 0x743d35, roofDark: 0x472b29,
    material: 'timber',
  };
  const shape = drawIsoHouse(px, [
    { x: 34, y: 53 }, { x: 83, y: 68 }, { x: 52, y: 83 }, { x: 3, y: 68 },
  ], 24, 15, barnStyle);
  const [, te, ts, tw] = shape.top;
  drawFaceInset(px, tw, ts, 0.1, 0.35, 8, 17, 0x50342a, 0x6e8790);
  drawFaceInset(px, te, ts, 0.13, 0.66, 4, 24, 0x4a2d25, 0x55352b);
  px.line(71, 54, 55, 76, 0xd6b67e);
  px.line(57, 49, 73, 75, 0xd6b67e);
  px.fillRect(64, 51, 4, 4, 0xe5c67f);

  // Fence, trough, hay bales and a weather vane keep the farm civilian.
  px.line(5, 81, 30, 85, 0xa57b48);
  px.line(9, 76, 31, 80, 0x6f4c2e);
  for (let x = 7; x < 34; x += 7) px.fillRect(x, 74 + ((x / 7) | 0), 3, 11, 0x68452b);
  px.fillPolygon([{ x: 79, y: 76 }, { x: 92, y: 72 }, { x: 101, y: 76 }, { x: 87, y: 81 }], 0x5c4937);
  px.line(81, 76, 98, 75, 0x9c8059);
  for (const x of [111, 120]) {
    px.fillRect(x, 74, 9, 6, 0xb99243);
    px.line(x, 76, x + 8, 76, 0x7a5e2f);
  }
  px.line(47, 36, 47, 17, 0x575c58);
  px.line(39, 18, 56, 18, 0x737a74);
  px.fillPolygon([{ x: 38, y: 18 }, { x: 44, y: 15 }, { x: 44, y: 21 }], 0xc86d43);
  return finishNaturalProp(px, 215);
}

function drawDesertCamp(rng: RNG): PixelCanvas {
  const px = new PixelCanvas(112, 70);
  px.fillEllipse(56, 65, 48, 5, Colors.shadow, 45);

  // Woven ground rugs make the camp a place rather than a tent icon.
  px.fillPolygon([{ x: 8, y: 57 }, { x: 47, y: 47 }, { x: 67, y: 55 }, { x: 28, y: 66 }], 0x715342);
  for (let i = 0; i < 6; i++) px.line(14 + i * 7, 56 - i, 31 + i * 7, 62 - i, i & 1 ? 0xb56c48 : 0xd2a160, 170);

  // Main pavilion: two cloth planes, a dark entrance fold and reinforced hem.
  px.fillPolygon([{ x: 8, y: 54 }, { x: 36, y: 15 }, { x: 65, y: 53 }], 0xb98c59);
  px.fillPolygon([{ x: 36, y: 15 }, { x: 65, y: 53 }, { x: 48, y: 47 }], 0x785039);
  px.fillPolygon([{ x: 31, y: 52 }, { x: 45, y: 30 }, { x: 52, y: 52 }], 0x342821);
  px.line(10, 53, 64, 53, 0xe0b978);
  px.line(36, 16, 36, 53, 0x5b4332);
  for (let y = 24; y < 48; y += 7) px.line(17 + (y - 24) / 2, y, 57 - (y - 24) / 3, y, 0xd1a66d, 110);
  px.fillRect(33, 10, 6, 6, rng.bool() ? 0xa94c3e : 0x4b7275);

  // Separate shade awning with posts, ropes and tied fabric edge.
  px.fillPolygon([{ x: 58, y: 32 }, { x: 99, y: 23 }, { x: 105, y: 34 }, { x: 64, y: 44 }], 0x8f6244);
  px.fillPolygon([{ x: 58, y: 32 }, { x: 99, y: 23 }, { x: 96, y: 27 }, { x: 60, y: 35 }], 0xc1915d);
  for (const p of [{ x: 60, y: 33 }, { x: 101, y: 25 }, { x: 65, y: 43 }, { x: 105, y: 34 }]) {
    px.fillRect(p.x, p.y, 3, 25 - Math.max(0, p.y - 28), 0x3b2c23);
  }
  px.line(60, 34, 51, 60, 0x6a523e);
  px.line(102, 27, 110, 59, 0x6a523e);

  // Supply cluster, ceramic water jars and a contained fire.
  px.fillRect(72, 49, 14, 10, 0x5d4835);
  px.strokeRect(72, 49, 14, 10, 0x9b754b);
  px.line(73, 50, 84, 58, 0x8b6a46, 130);
  px.fillEllipse(92, 55, 5, 7, 0x5c7378);
  px.fillEllipse(101, 57, 4, 6, 0x8d5d43);
  px.px(91, 51, 0xb7c5b2); px.px(100, 53, 0xd59a68);
  px.fillEllipse(47, 62, 9, 3, 0x392821);
  px.line(40, 63, 54, 60, 0x6b432c);
  px.line(42, 60, 53, 64, 0x6b432c);
  px.fillPolygon([{ x: 47, y: 60 }, { x: 50, y: 52 }, { x: 54, y: 60 }], rng.bool() ? 0xffa23e : 0xe66a2f);
  px.px(50, 55, 0xffd46b);
  return finishNaturalProp(px, 205);
}

function drawIceFishingHut(rng: RNG): PixelCanvas {
  const px = new PixelCanvas(92, 72);
  px.fillEllipse(45, 67, 38, 5, Colors.shadow, 38);

  // Twin runners remain visible beneath the actual building footprint.
  px.line(13, 63, 54, 69, 0xc5d7d4, 210);
  px.line(28, 57, 70, 64, 0xc5d7d4, 210);
  px.line(14, 64, 10, 61, 0x65777a);
  px.line(55, 70, 60, 67, 0x65777a);

  const iceStyle: NaturalHouseStyle = {
    wallLight: 0x7895a0, wallMid: 0x5d7a87, wallDark: 0x3e5968,
    timber: 0x293e47, foundation: 0x46575b,
    roofLight: 0xd7ded7, roofMid: 0x9fb4b7, roofDark: 0x687e84,
    material: 'boards',
  };
  const shape = drawIsoHouse(px, [
    { x: 38, y: 42 }, { x: 72, y: 52 }, { x: 48, y: 65 }, { x: 14, y: 55 },
  ], 19, 11, iceStyle, false);
  const [, te, ts, tw] = shape.top;
  drawFaceInset(px, tw, ts, 0.2, 0.49, 6, 14, 0x273a43, 0x3c6575);
  px.line(23, 45, 31, 47, 0xe2f3ea, 190);
  drawFaceInset(px, te, ts, 0.23, 0.6, 4, 19, 0x23333a, 0x344953);
  px.px(61, 51, 0xe5aa55);

  // Snow load uses hard stepped patches, never a soft white overlay.
  px.fillPolygon([{ x: 21, y: 29 }, { x: 35, y: 20 }, { x: 47, y: 24 }, { x: 34, y: 32 }], 0xe9e9dc);
  px.fillPolygon([{ x: 43, y: 33 }, { x: 59, y: 38 }, { x: 52, y: 42 }, { x: 37, y: 37 }], 0xcbd8d4);

  // Stove pipe, sled, augered hole and hand auger.
  px.fillRect(57, 15, 6, 16, 0x3c484a);
  px.fillRect(55, 14, 10, 4, 0x232b2e);
  px.px(59, 21, 0x788487);
  px.fillEllipse(80, 66, 9, 4, 0x173a4c);
  px.fillEllipse(80, 65, 6, 2, 0x285c72);
  px.line(72, 62, 85, 47, 0x74543b);
  px.line(81, 48, 89, 51, 0x87969a);
  px.fillPolygon([{ x: 2, y: 61 }, { x: 19, y: 56 }, { x: 31, y: 60 }, { x: 14, y: 66 }], 0x6b4b34);
  px.line(4, 65, 31, 69, 0xcad7d3);
  px.line(3, 62, 29, 66, 0x9a6b43);
  if (rng.bool()) px.fillRect(7, 55, 7, 5, 0xb45c3e);
  return finishNaturalProp(px, 205);
}

function drawMountainShrine(rng: RNG): PixelCanvas {
  const px = new PixelCanvas(84, 112);
  px.fillEllipse(42, 106, 37, 5, Colors.shadow, 62);

  // A real three-course plinth. Each course has top, lit face and shaded
  // face, so the foundation visibly descends all the way to the terrain.
  drawIsoSlab(px, 42, 77, 36, 13, 5, 0x60696d, 0x465056, 0x343d43);
  drawIsoSlab(px, 42, 70, 30, 11, 5, 0x747e80, 0x566065, 0x404a50);
  drawIsoSlab(px, 42, 63, 23, 9, 4, 0x929a97, 0x6a7475, 0x515b60);

  // Projecting stairs overlap the front faces instead of terminating in open
  // air. Back-to-front ordering makes every tread and riser readable.
  for (let i = 0; i < 5; i++) {
    drawIsoSlab(
      px, 42, 79 + i * 5, 8 + i * 2, 3, 2,
      i & 1 ? 0x8d9692 : 0xa0a7a1, 0x646e6e, 0x4b5559,
    );
  }

  // The altar is built before the uprights. Its crystal is socketed into a
  // stone pedestal; it no longer hangs unsupported between the columns.
  drawIsoSlab(px, 42, 59, 10, 5, 4, 0x858e8c, 0x5a6467, 0x414c52);
  px.fillPolygon([
    { x: 42, y: 42 }, { x: 49, y: 49 }, { x: 47, y: 62 },
    { x: 42, y: 67 }, { x: 36, y: 61 }, { x: 35, y: 49 },
  ], 0x26343b);
  px.fillPolygon([
    { x: 42, y: 45 }, { x: 47, y: 50 }, { x: 45, y: 59 },
    { x: 42, y: 63 }, { x: 38, y: 59 }, { x: 38, y: 50 },
  ], rng.bool() ? 0x66c2cc : 0x9b83be);
  px.line(39, 50, 42, 46, 0xc8edf0, 190);
  px.fillRect(37, 64, 10, 3, 0x3b464b);

  // Twin coursed pillars sit on broad feet. The cap beam is drawn last and
  // overlaps their capitals by six pixels: these pieces physically meet.
  for (const x of [25, 59]) {
    const topY = 31;
    const baseY = 77;
    px.fillPolygon([
      { x: x - 6, y: topY + 3 }, { x, y: topY },
      { x, y: baseY - 3 }, { x: x - 6, y: baseY },
    ], 0x8c9594);
    px.fillPolygon([
      { x, y: topY }, { x: x + 7, y: topY + 3 },
      { x: x + 7, y: baseY }, { x, y: baseY - 3 },
    ], 0x515c62);
    for (let y = topY + 9; y < baseY - 4; y += 8) {
      px.line(x - 5, y + 2, x, y, 0xb1b7ae, 125);
      px.line(x, y, x + 6, y + 2, 0x353f45, 155);
    }
    drawIsoSlab(px, x, topY - 5, 8, 4, 3, 0xaab0a9, 0x737d7e, 0x566168);
    drawIsoSlab(px, x, baseY - 5, 8, 4, 3, 0x89918d, 0x5d6768, 0x455057);
    px.px(x + (rng.bool() ? 4 : -3), 53, 0xc0c5ba);
  }

  // One thick lintel/cap assembly, not two unrelated floating polygons.
  drawIsoSlab(px, 42, 18, 35, 8, 7, 0x798388, 0x535e64, 0x3b464d);
  px.line(9, 25, 42, 10, 0x9fa7a2);
  px.line(42, 10, 77, 23, 0x8f9897);
  px.fillPolygon([{ x: 8, y: 24 }, { x: 16, y: 18 }, { x: 17, y: 26 }], 0x5e696f);
  px.fillPolygon([{ x: 77, y: 22 }, { x: 70, y: 16 }, { x: 69, y: 25 }], 0x4b565d);

  // Flag poles are grounded in the lower plinth and the rope is visibly tied
  // to them. Nothing in the upper silhouette floats independently anymore.
  px.line(8, 91, 8, 24, 0x5e5b50);
  px.line(76, 89, 76, 12, 0x5e5b50);
  px.fillRect(6, 88, 5, 4, 0x343c40);
  px.fillRect(74, 86, 5, 4, 0x343c40);
  px.line(8, 25, 76, 13, 0x8b826b);
  const flags = [0xbd5b4d, 0xd4b052, 0x5d8992, 0x826ca0];
  for (let i = 0; i < 7; i++) {
    const x = 12 + i * 9;
    const y = 24 - i * 2;
    px.fillPolygon([
      { x, y }, { x: x + 6, y: y - 1 },
      { x: x + 5, y: y + 6 }, { x: x + 1, y: y + 5 },
    ], flags[(i + rng.int(0, 3)) % flags.length]);
  }
  for (const x of [14, 70]) {
    px.fillEllipse(x, 99, 6, 3, 0x4d5558);
    px.fillEllipse(x, 95, 4, 3, 0x737c7c);
    px.fillEllipse(x, 92, 2, 2, 0xa0a59f);
  }
  return finishNaturalProp(px, 225);
}

function drawScavengerPost(rng: RNG): PixelCanvas {
  const px = new PixelCanvas(112, 88);
  px.fillEllipse(56, 83, 48, 5, Colors.shadow, 60);

  const scrapStyle: NaturalHouseStyle = {
    wallLight: 0x6d6860, wallMid: 0x56544f, wallDark: 0x3d4546,
    timber: 0x292f30, foundation: 0x48433d,
    roofLight: 0x8b7257, roofMid: 0x5c5145, roofDark: 0x34383a,
    material: 'metal',
  };
  const shape = drawIsoHouse(px, [
    { x: 37, y: 53 }, { x: 75, y: 65 }, { x: 49, y: 79 }, { x: 11, y: 67 },
  ], 22, 8, scrapStyle);
  const [, te, ts, tw] = shape.top;
  drawFaceInset(px, tw, ts, 0.15, 0.4, 7, 15, 0x252b2c, 0x49636a);
  drawFaceInset(px, te, ts, 0.22, 0.61, 4, 22, 0x252525, 0x303435);
  // Mismatched corrugated roof plates are clustered, not random noise.
  px.fillPolygon([{ x: 25, y: 39 }, { x: 38, y: 32 }, { x: 50, y: 36 }, { x: 38, y: 43 }], 0x8b4e3d);
  px.fillPolygon([{ x: 44, y: 43 }, { x: 59, y: 48 }, { x: 52, y: 52 }, { x: 38, y: 47 }], 0x416467);
  for (let i = 0; i < 4; i++) px.line(16 + i * 10, 45 - i * 3, 45 + i * 6, 54 - i, 0x252c2d, 125);

  // Freestanding watch tower with lattice legs, ladder and patched canopy.
  px.fillPolygon([{ x: 77, y: 33 }, { x: 93, y: 28 }, { x: 108, y: 34 }, { x: 91, y: 40 }], 0x8a7962);
  px.fillPolygon([{ x: 75, y: 29 }, { x: 92, y: 23 }, { x: 110, y: 29 }, { x: 91, y: 36 }], 0x586266);
  px.fillPolygon([{ x: 75, y: 29 }, { x: 89, y: 24 }, { x: 95, y: 27 }, { x: 81, y: 32 }], 0x9a553e);
  for (const p of [{ x: 80, y: 36 }, { x: 103, y: 31 }, { x: 89, y: 39 }, { x: 95, y: 37 }]) {
    px.line(p.x, p.y, p.x + (p.x < 92 ? -7 : 7), 80, 0x333a3c);
  }
  px.line(79, 38, 102, 79, 0x50595a);
  px.line(103, 34, 82, 79, 0x50595a);
  px.line(91, 39, 91, 80, 0x697273);
  for (let y = 45; y < 78; y += 5) px.line(87, y, 95, y, 0x747d7b);
  px.line(92, 24, 92, 5, 0x727b7b);
  px.line(92, 8, 106, 14, 0x727b7b);
  px.px(106, 14, 0xe0b94f);

  // Tyres, fuel drums, a sloped salvage rack and readable warning plate.
  for (const [x, y] of [[5, 77], [13, 80], [6, 70]] as const) {
    px.fillEllipse(x, y, 6, 5, 0x1e2528);
    px.fillEllipse(x, y, 3, 2, 0x646b68);
  }
  for (const [x, color] of [[63, 0x854b38], [73, 0x47696a]] as const) {
    px.fillRect(x, 70, 10, 11, color);
    px.line(x + 1, 73, x + 8, 73, 0xb08c60, 150);
    px.line(x + 1, 78, x + 8, 78, 0x30393a, 150);
  }
  px.fillPolygon([{ x: 20, y: 83 }, { x: 42, y: 74 }, { x: 57, y: 79 }, { x: 34, y: 87 }], 0x3a4548);
  px.line(22, 82, 52, 77, 0x8c583e);
  px.line(28, 84, 50, 76, 0x778184);
  px.fillRect(53, 58, 13, 6, 0xb3914d);
  px.fillRect(55, 60, 9, 2, 0x252a2b);
  if (rng.bool()) px.px(58, 61, 0xd6d29b);
  return finishNaturalProp(px, 220);
}
