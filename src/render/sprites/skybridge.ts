/**
 * OPERATION SKYBRIDGE's native-resolution art.
 *
 * The operation is intentionally the largest conventional spectacle in the
 * game, but none of its scale comes from soft particles or interpolated art.
 * Every shape below is authored into an integer RGBA buffer, every translucent
 * edge is an ordered Bayer pattern, and fire moves by swapping a four-colour
 * palette at twelve frames a second. One hundred bombers therefore still look
 * as though they belong to the same machine that drew the riflemen beneath
 * them.
 */
import { PixelCanvas, bayer } from '../PixelCanvas';
import { Colors } from '../Palette';
import type { RNG } from '../../core/RNG';

export const SKYBRIDGE_FPS = 12;
export const BOMBER_W = 72;
export const BOMBER_H = 38;
export const BLAST_FRAMES = 6;
export const FIRE_FRAMES = 4;
export const FLAK_FRAMES = 5;
export const PLATFORM_FRAMES = 4;
export const PLATFORM_W = 136;
export const PLATFORM_H = 82;

/** Limited operation palette: cold military metal, hot ordnance, team paint. */
export const SkybridgePalette = {
  black: 0x0b0d10,
  shadow: 0x151a20,
  metalDark: 0x303844,
  metal: 0x596573,
  metalLight: 0x95a0aa,
  metalTop: 0xc0c7ca,
  canopy: 0x283d51,
  canopyLight: 0x6fa9bd,
  bomb: 0x363a3f,
  dirt: 0x5e4733,
  dust: 0xa08a69,
  smoke: 0x34343a,
  smokeLight: 0x68666a,
  ember: 0x9d2419,
  fire: 0xe84b1f,
  orange: 0xffa62b,
  core: 0xffefba,
  warning: 0xf0c431,
} as const;

const FIRE = [
  SkybridgePalette.core, SkybridgePalette.orange,
  SkybridgePalette.fire, SkybridgePalette.ember,
] as const;

/** Remap only the four heat colours, leaving hull structure untouched. */
function cycle(src: PixelCanvas, shift: number): PixelCanvas {
  const out = new PixelCanvas(src.width, src.height);
  for (let y = 0; y < src.height; y++) {
    for (let x = 0; x < src.width; x++) {
      const colour = src.get(x, y);
      if (colour < 0) continue;
      const at = FIRE.indexOf(colour as typeof FIRE[number]);
      out.px(x, y, at < 0 ? colour : FIRE[(at + shift) % FIRE.length]);
    }
  }
  return out;
}

/** A broad, unmistakable four-engine heavy bomber seen from above/behind. */
export function drawBomber(
  frame: number, accent: number, doorsOpen = false, burning = false,
): PixelCanvas {
  const p = new PixelCanvas(BOMBER_W, BOMBER_H);
  const mid = 19;

  // Wings are one strong silhouette, with stepped trailing edges and notches.
  p.fillPolygon([
    { x: 12, y: mid - 2 }, { x: 30, y: 4 }, { x: 41, y: 4 },
    { x: 47, y: 12 }, { x: 64, y: 15 }, { x: 64, y: 20 },
    { x: 43, y: 20 }, { x: 36, y: 25 }, { x: 13, y: 23 },
  ], SkybridgePalette.metalDark);
  p.fillPolygon([
    { x: 15, y: 18 }, { x: 32, y: 7 }, { x: 40, y: 7 },
    { x: 45, y: 14 }, { x: 62, y: 17 }, { x: 42, y: 18 },
    { x: 35, y: 22 }, { x: 16, y: 21 },
  ], SkybridgePalette.metal);
  // Top-facing ribs make the wing read as a plane, not one grey lozenge.
  p.line(22, 17, 37, 7, SkybridgePalette.metalLight);
  p.line(42, 9, 49, 17, SkybridgePalette.metalLight);
  p.line(18, 20, 42, 19, SkybridgePalette.shadow);

  // Long fuselage, blunt tail and a stepped armoured nose.
  p.fillPolygon([
    { x: 4, y: 16 }, { x: 13, y: 12 }, { x: 48, y: 12 },
    { x: 66, y: 16 }, { x: 70, y: 19 }, { x: 66, y: 22 },
    { x: 48, y: 25 }, { x: 12, y: 24 }, { x: 4, y: 21 },
  ], SkybridgePalette.metal);
  p.fillPolygon([
    { x: 9, y: 16 }, { x: 15, y: 14 }, { x: 50, y: 14 },
    { x: 65, y: 17 }, { x: 67, y: 19 }, { x: 49, y: 20 },
    { x: 15, y: 20 },
  ], SkybridgePalette.metalLight);
  p.fillPolygon([
    { x: 54, y: 15 }, { x: 66, y: 18 }, { x: 69, y: 19 },
    { x: 64, y: 21 }, { x: 53, y: 21 },
  ], SkybridgePalette.canopy);
  p.line(58, 16, 66, 18, SkybridgePalette.canopyLight);

  // Twin fins and a horizontal stabiliser break the tail silhouette.
  p.fillPolygon([
    { x: 5, y: 16 }, { x: 0, y: 9 }, { x: 8, y: 13 }, { x: 17, y: 17 },
  ], SkybridgePalette.metalDark);
  p.fillPolygon([
    { x: 6, y: 22 }, { x: 1, y: 28 }, { x: 9, y: 25 }, { x: 18, y: 21 },
  ], SkybridgePalette.metalDark);
  p.fillPolygon([
    { x: 8, y: 16 }, { x: 10, y: 8 }, { x: 15, y: 9 }, { x: 17, y: 17 },
  ], SkybridgePalette.metalLight);

  // Four engine nacelles; the exhaust alternates one pixel at 12 fps.
  for (const [x, y] of [[31, 9], [43, 12], [31, 23], [43, 21]] as const) {
    p.fillRect(x - 4, y - 2, 9, 5, SkybridgePalette.shadow);
    p.fillRect(x - 2, y - 1, 6, 3, SkybridgePalette.metalLight);
    p.fillRect(x - 5 - (frame & 1), y, 2 + (frame & 1), 2,
      burning && x === 31 && y === 9 ? SkybridgePalette.fire : SkybridgePalette.core);
  }

  // Team recognition survives far LOD as one uninterrupted painted band.
  p.fillRect(24, 15, 24, 2, accent);
  p.fillRect(18, 21, 16, 1, accent);
  // Bomb doors are a real silhouette change at T+9.5.
  if (doorsOpen) {
    p.fillRect(30, 23, 5, 6, SkybridgePalette.shadow);
    p.fillRect(38, 23, 5, 6, SkybridgePalette.shadow);
    p.line(31, 23, 27, 28, SkybridgePalette.metalLight);
    p.line(42, 23, 46, 28, SkybridgePalette.metalLight);
  }

  if (burning) {
    p.fillRect(25, 6, 3, 3, FIRE[frame % FIRE.length]);
    p.fillRect(22, 4, 3, 2, FIRE[(frame + 1) % FIRE.length]);
  }
  p.outline(SkybridgePalette.black);
  return p;
}

export function drawBomb(frame: number): PixelCanvas {
  const p = new PixelCanvas(9, 18);
  p.fillPolygon([
    { x: 4, y: 0 }, { x: 7, y: 4 }, { x: 7, y: 12 },
    { x: 5, y: 16 }, { x: 3, y: 16 }, { x: 1, y: 12 }, { x: 1, y: 4 },
  ], SkybridgePalette.bomb);
  p.fillRect(2, 5, 2, 8, SkybridgePalette.metalLight);
  p.fillRect(1, 7, 7, 2, (frame & 1) ? SkybridgePalette.warning : SkybridgePalette.shadow);
  p.line(1, 12, 0, 17, SkybridgePalette.black);
  p.line(7, 12, 8, 17, SkybridgePalette.black);
  p.outline(SkybridgePalette.black);
  return p;
}

/** The one low, fast aircraft that writes the landing zone. */
export function drawPathfinder(frame: number, accent: number): PixelCanvas {
  const p = new PixelCanvas(46, 24);
  p.fillPolygon([
    { x: 1, y: 11 }, { x: 15, y: 7 }, { x: 25, y: 1 },
    { x: 31, y: 3 }, { x: 30, y: 8 }, { x: 44, y: 10 },
    { x: 45, y: 13 }, { x: 29, y: 14 }, { x: 21, y: 22 },
    { x: 15, y: 21 }, { x: 17, y: 14 }, { x: 2, y: 14 },
  ], SkybridgePalette.metalDark);
  p.fillPolygon([
    { x: 6, y: 11 }, { x: 18, y: 9 }, { x: 25, y: 4 },
    { x: 28, y: 5 }, { x: 27, y: 10 }, { x: 40, y: 11 },
    { x: 27, y: 12 }, { x: 20, y: 18 }, { x: 18, y: 17 }, { x: 20, y: 12 },
  ], SkybridgePalette.metalLight);
  p.fillRect(29, 10, 10, 2, accent);
  p.fillRect(2 - (frame & 1), 11, 3 + (frame & 1), 2, SkybridgePalette.core);
  p.outline(SkybridgePalette.black);
  return p;
}

/** One dithered formation shadow; stretched in world space by the view. */
export function drawFormationShadow(): PixelCanvas {
  const p = new PixelCanvas(128, 48);
  const cx = 64;
  const cy = 24;
  for (let y = 0; y < p.height; y++) {
    for (let x = 0; x < p.width; x++) {
      const d = ((x - cx) / 62) ** 2 + ((y - cy) / 20) ** 2;
      if (d >= 1) continue;
      const density = Math.min(0.72, (1 - d) * 0.9 + 0.08);
      if (density > bayer(x, y, 8)) p.px(x, y, SkybridgePalette.black, 150);
    }
  }
  return p;
}

/** Flak opens as a black core, gains an orange bite, then breaks into dither. */
export function drawFlak(frame: number): PixelCanvas {
  const p = new PixelCanvas(28, 28);
  const t = frame / Math.max(1, FLAK_FRAMES - 1);
  const r = 3 + Math.round(t * 10);
  const cx = 14;
  const cy = 14;
  for (let y = -r; y <= r; y++) {
    for (let x = -r; x <= r; x++) {
      const d = Math.sqrt(x * x + y * y) / r;
      if (d > 1) continue;
      if (d > 0.42 && (1 - d) * (1 - t * 0.45) > bayer(x + cx, y + cy, 4)) {
        p.px(cx + x, cy + y, SkybridgePalette.smokeLight, 210);
      } else if (d <= 0.58 && t < 0.62) {
        p.px(cx + x, cy + y,
          d < 0.24 ? SkybridgePalette.orange : SkybridgePalette.smoke);
      }
    }
  }
  return p;
}

/** One local impact: no screen flash, only a hard world-space fire/dirt bloom. */
export function drawBlast(frame: number, rng: RNG): PixelCanvas {
  const p = new PixelCanvas(64, 52);
  const cx = 32;
  const ground = 43;
  const ring = 4 + frame * 5;

  // A broken, compressed shock ring on the ground. Never a filled oval.
  for (let x = -ring; x <= ring; x++) {
    const q = 1 - (x * x) / Math.max(1, ring * ring);
    if (q < 0 || ((x + frame) & 2) !== 0) continue;
    const y = Math.round(Math.sqrt(q) * (2 + frame * 0.75));
    p.px(cx + x, ground - y, SkybridgePalette.dust, 210);
    if ((x & 3) === 0) p.px(cx + x, ground + y, SkybridgePalette.dirt, 180);
  }

  // Dirt spikes arrive before the fireball and outlive its hottest core.
  const spikes = 8 + frame * 2;
  for (let i = 0; i < spikes; i++) {
    const dx = rng.int(-Math.max(3, ring - 4), Math.max(3, ring - 4));
    const height = rng.int(3, 8 + frame * 3);
    const lean = dx === 0 ? 0 : Math.sign(dx) * rng.int(0, 4);
    p.line(cx + dx, ground - 1, cx + dx + lean, ground - height,
      i % 3 === 0 ? SkybridgePalette.dust : SkybridgePalette.dirt,
      170 + (i & 1) * 50);
  }

  if (frame <= 3) {
    const rx = 4 + frame * 6;
    const ry = 4 + frame * 4;
    const cy = ground - 7 - frame * 4;
    // Lobed outer fire: several hard circles, then smaller hot lobes inside.
    const outer = frame < 2 ? SkybridgePalette.orange : SkybridgePalette.fire;
    p.fillEllipse(cx, cy, rx, ry, outer);
    p.fillEllipse(cx - Math.round(rx * 0.55), cy + 2, Math.max(2, rx >> 1),
      Math.max(2, ry - 2), SkybridgePalette.ember);
    p.fillEllipse(cx + Math.round(rx * 0.48), cy + 1, Math.max(2, rx >> 1),
      Math.max(2, ry - 3), SkybridgePalette.fire);
    p.fillEllipse(cx - 3 + (frame & 1) * 5, cy - 2,
      Math.max(2, rx - 7), Math.max(2, ry - 5), SkybridgePalette.orange);
    p.fillEllipse(cx + 1, cy - 3, Math.max(2, rx - 12),
      Math.max(2, ry - 8), SkybridgePalette.core);
    // Bayer holes roughen the edge without soft alpha.
    for (let y = cy - ry; y <= cy + ry; y++) for (let x = cx - rx; x <= cx + rx; x++) {
      const d = Math.hypot((x - cx) / Math.max(1, rx), (y - cy) / Math.max(1, ry));
      if (d > 0.72 && d < 1.08 && bayer(x, y, 4) > 0.58) p.px(x, y,
        frame >= 2 ? SkybridgePalette.smoke : SkybridgePalette.fire, 190);
    }
  } else {
    // The last two frames are a rising dirt/smoke column, not another fireball.
    const height = 20 + (frame - 4) * 9;
    for (let y = ground - height; y < ground; y++) {
      const rise = (ground - y) / height;
      const sway = Math.round(Math.sin(y * 0.55 + frame) * 3);
      const half = Math.max(2, Math.round(8 - rise * 3 + Math.sin(rise * Math.PI) * 5));
      for (let x = -half; x <= half; x++) {
        const density = (1 - Math.abs(x) / (half + 1)) * (0.72 - rise * 0.18);
        if (density > bayer(cx + x + sway, y, 4)) p.px(cx + x + sway, y,
          rise > 0.48 ? SkybridgePalette.smokeLight : SkybridgePalette.smoke, 220);
      }
    }
    p.fillEllipse(cx, ground - 3, 13 + frame * 2, 5, SkybridgePalette.dirt, 190);
  }
  return p;
}

export function drawFire(frame: number, rng: RNG): PixelCanvas {
  const p = new PixelCanvas(22, 34);
  const cx = 11;
  for (let y = 4; y < 31; y++) {
    const rise = 1 - y / 34;
    const sway = ((frame + (y >> 2)) & 1) ? 2 : -1;
    const half = Math.max(1, Math.round((1 - Math.abs(y - 21) / 18) * 7));
    for (let x = -half; x <= half; x++) {
      if (rng.next() < 0.18) continue;
      const band = Math.min(3, Math.max(0, Math.floor((Math.abs(x) / Math.max(1, half)
        + rise * 0.35) * 3)));
      p.px(cx + x + Math.round(sway * rise), y, FIRE[band]);
    }
  }
  p.fillEllipse(cx, 30, 9, 3, SkybridgePalette.smoke);
  return cycle(p, frame);
}

export function drawSmokeColumn(stage: number, rng: RNG): PixelCanvas {
  const p = new PixelCanvas(38, 76);
  const grown = (stage + 1) / 5;
  const bottom = 70;
  const top = Math.round(bottom - grown * 62);
  for (let y = bottom; y >= top; y--) {
    const t = (bottom - y) / Math.max(1, bottom - top);
    const cx = 19 + Math.round(Math.sin((t * 7 + stage) * 1.2) * 3);
    const half = 3 + Math.round(t * 11);
    for (let x = -half; x <= half; x++) {
      const d = Math.abs(x) / Math.max(1, half);
      const density = (1 - d) * (0.75 - t * 0.2);
      if (density > bayer(cx + x, y, 4)) {
        p.px(cx + x, y, t > 0.55 ? SkybridgePalette.smokeLight : SkybridgePalette.smoke,
          210);
      }
    }
  }
  // Seeded pinholes stop two nearby columns reading as copied sprites.
  p.speckle(3, top, 32, bottom - top + 1, SkybridgePalette.shadow, 0.025,
    () => rng.next(), 170);
  return p;
}

export function drawFlare(frame: number, accent: number): PixelCanvas {
  const p = new PixelCanvas(18, 48);
  const sway = (frame & 1) ? 2 : -1;
  p.fillRect(8, 39, 3, 6, SkybridgePalette.metalDark);
  for (let y = 3; y < 40; y++) {
    const t = (40 - y) / 37;
    const half = Math.max(1, Math.round(t * 6));
    for (let x = -half; x <= half; x++) {
      if ((0.58 - t * 0.2) > bayer(x + 9, y, 4)) {
        p.px(9 + x + Math.round(sway * t), y, accent, 190);
      }
    }
  }
  p.fillRect(7, 37, 5, 3, SkybridgePalette.core);
  return p;
}

export function drawPod(frame: number, accent: number, landed = false): PixelCanvas {
  const p = new PixelCanvas(24, landed ? 22 : 34);
  if (!landed) {
    p.fillPolygon([
      { x: 12, y: 1 }, { x: 19, y: 8 }, { x: 19, y: 24 },
      { x: 15, y: 31 }, { x: 9, y: 31 }, { x: 5, y: 24 }, { x: 5, y: 8 },
    ], SkybridgePalette.metal);
    p.fillPolygon([
      { x: 12, y: 3 }, { x: 16, y: 9 }, { x: 16, y: 23 },
      { x: 12, y: 27 }, { x: 9, y: 23 }, { x: 9, y: 9 },
    ], SkybridgePalette.metalLight);
    p.fillRect(5, 13, 14, 3, accent);
    if (frame >= 2) {
      p.fillRect(6, 30, 4, 3 + (frame & 1), FIRE[(frame + 1) & 3]);
      p.fillRect(14, 30, 4, 3 + ((frame + 1) & 1), FIRE[frame & 3]);
    }
  } else {
    p.fillPolygon([
      { x: 3, y: 7 }, { x: 12, y: 3 }, { x: 21, y: 8 },
      { x: 18, y: 17 }, { x: 7, y: 19 }, { x: 2, y: 14 },
    ], SkybridgePalette.metalDark);
    p.fillPolygon([
      { x: 5, y: 8 }, { x: 12, y: 5 }, { x: 18, y: 9 },
      { x: 16, y: 14 }, { x: 8, y: 16 }, { x: 4, y: 13 },
    ], SkybridgePalette.metal);
    // Blown door panels lie apart from the shell.
    p.fillPolygon([{ x: 0, y: 16 }, { x: 5, y: 15 }, { x: 8, y: 19 }, { x: 2, y: 21 }], accent);
    p.fillPolygon([{ x: 18, y: 17 }, { x: 23, y: 15 }, { x: 23, y: 20 }, { x: 19, y: 21 }], accent);
  }
  p.outline(SkybridgePalette.black);
  return p;
}

/** Tank, breakaway pallet and four chutes as one cheap scripted descent. */
export function drawHeavyDrop(frame: number, accent: number): PixelCanvas {
  const p = new PixelCanvas(70, 78);
  // Four stepped parachute canopies with dithered lower edges.
  for (const cx of [14, 28, 42, 56]) {
    p.fillEllipse(cx, 14 + (cx & 2), 12, 9, 0xd7d0b8);
    p.ditherFill(cx - 11, 14, 23, 9, SkybridgePalette.shadow, 0.28, 170, 4);
    p.line(cx - 9, 17, 25 + (cx > 35 ? 18 : 0), 48, SkybridgePalette.metalLight);
    p.line(cx + 9, 17, 43 - (cx < 35 ? 18 : 0), 48, SkybridgePalette.metalLight);
  }
  // Pallet frame under a compact tank silhouette.
  p.fillPolygon([
    { x: 15, y: 58 }, { x: 34, y: 49 }, { x: 57, y: 59 },
    { x: 37, y: 69 },
  ], SkybridgePalette.dirt);
  p.fillPolygon([
    { x: 18, y: 52 }, { x: 35, y: 44 }, { x: 54, y: 53 }, { x: 36, y: 62 },
  ], SkybridgePalette.metalDark);
  p.fillPolygon([
    { x: 24, y: 49 }, { x: 35, y: 44 }, { x: 47, y: 50 }, { x: 35, y: 56 },
  ], SkybridgePalette.metal);
  p.fillRect(34, 42, 3, 10, accent);
  p.line(36, 46, 56, 41, SkybridgePalette.black);
  if (frame & 1) p.fillRect(17, 64, 40, 2, SkybridgePalette.dust);
  return p;
}

export function drawPalletWreck(accent: number): PixelCanvas {
  const p = new PixelCanvas(58, 26);
  p.line(3, 8, 48, 21, SkybridgePalette.dirt);
  p.line(10, 22, 54, 5, SkybridgePalette.dirt);
  p.line(5, 12, 50, 18, SkybridgePalette.metalDark);
  p.fillRect(19, 9, 8, 2, accent);
  p.fillRect(42, 15, 9, 2, SkybridgePalette.metalLight);
  return p;
}

/** One five-pixel-wide trooper sliding down an anchor cable. */
export function drawFastRopeTrooper(frame: number, accent: number): PixelCanvas {
  const p = new PixelCanvas(12, 22);
  const sway = (frame & 1) ? 1 : -1;
  p.fillEllipse(6 + sway, 4, 3, 3, 0xb78358);
  p.fillRect(3 + sway, 7, 7, 8, accent);
  p.fillRect(4 + sway, 9, 5, 4, SkybridgePalette.metalDark);
  p.line(4 + sway, 14, 2, 20, SkybridgePalette.shadow);
  p.line(8 + sway, 14, 10, 20, SkybridgePalette.shadow);
  p.line(3 + sway, 9, 0, 14, SkybridgePalette.metalLight);
  p.line(9 + sway, 9, 11, 13, SkybridgePalette.metalLight);
  p.outline(SkybridgePalette.black);
  return p;
}

/** Anchored flying command deck; four frames move dish, lights and thrusters. */
export function drawPlatform(
  frame: number, accent: number, damageStage = 0, disabled = false,
): PixelCanvas {
  const p = new PixelCanvas(PLATFORM_W, PLATFORM_H);
  // Heavy underside, then a wide asymmetric flight deck with a bitten corner.
  p.fillPolygon([
    { x: 10, y: 38 }, { x: 59, y: 64 }, { x: 126, y: 34 },
    { x: 126, y: 51 }, { x: 62, y: 78 }, { x: 10, y: 52 },
  ], SkybridgePalette.shadow);
  p.fillPolygon([
    { x: 7, y: 31 }, { x: 56, y: 57 }, { x: 129, y: 25 },
    { x: 129, y: 39 }, { x: 61, y: 69 }, { x: 7, y: 44 },
  ], SkybridgePalette.metalDark);
  p.fillPolygon([
    { x: 12, y: 27 }, { x: 58, y: 51 }, { x: 123, y: 22 },
    { x: 128, y: 28 }, { x: 57, y: 59 }, { x: 8, y: 35 },
  ], SkybridgePalette.metalLight);
  p.fillPolygon([
    { x: 28, y: 27 }, { x: 59, y: 43 }, { x: 102, y: 24 },
    { x: 93, y: 16 }, { x: 51, y: 16 },
  ], SkybridgePalette.metalTop);

  // Flight deck stripe, runway chevrons and a real control block.
  p.line(21, 34, 57, 52, accent);
  p.line(58, 52, 115, 27, accent);
  for (let i = 0; i < 5; i++) {
    const x = 31 + i * 10;
    p.fillRect(x, 28 + ((x + frame) & 1), 5, 2, disabled ? SkybridgePalette.shadow : accent);
  }
  p.fillPolygon([
    { x: 70, y: 18 }, { x: 88, y: 27 }, { x: 103, y: 20 },
    { x: 103, y: 10 }, { x: 85, y: 4 }, { x: 70, y: 10 },
  ], SkybridgePalette.metalDark);
  p.fillPolygon([
    { x: 73, y: 12 }, { x: 87, y: 18 }, { x: 99, y: 13 },
    { x: 86, y: 8 },
  ], disabled ? SkybridgePalette.shadow : SkybridgePalette.canopy);

  // Rotating radar dish, authored as four cardinal attitudes.
  const dish = [[-10, -3, 11, 2], [-3, -7, 4, 8], [10, -3, -11, 2], [-3, 7, 4, -8]][frame & 3];
  p.line(88, 8, 88 + dish[0], 8 + dish[1], SkybridgePalette.metalLight);
  p.line(88, 8, 88 + dish[2], 8 + dish[3], SkybridgePalette.metalLight);
  p.fillRect(86, 7, 5, 3, SkybridgePalette.shadow);

  // Four distinct thruster clusters. Palette cycles; disabled means black cans.
  for (const [x, y] of [[16, 43], [50, 61], [117, 42], [84, 62]] as const) {
    p.fillRect(x - 5, y - 2, 11, 7, SkybridgePalette.shadow);
    p.fillRect(x - 3, y - 1, 7, 4, SkybridgePalette.metal);
    if (!disabled) {
      p.fillRect(x - 2, y + 4, 5, 5 + ((frame + x) & 1), FIRE[(frame + x) & 3]);
      p.px(x, y + 10, SkybridgePalette.core);
    }
  }

  // Edge turrets are structural silhouettes, not lights.
  for (const [x, y] of [[19, 29], [50, 49], [113, 24], [104, 49]] as const) {
    p.fillRect(x - 3, y - 4, 7, 6, SkybridgePalette.shadow);
    p.line(x, y - 3, x + (((frame + x) & 1) ? 8 : -8), y - 5,
      disabled ? SkybridgePalette.shadow : SkybridgePalette.metalTop);
  }

  // Damage is readable at broadcast zoom: missing corners, fire, smoke holes.
  if (damageStage >= 1) {
    p.fillRect(29, 35, 13, 8, SkybridgePalette.shadow);
    p.line(25, 31, 43, 46, SkybridgePalette.black);
  }
  if (damageStage >= 2) {
    p.fillRect(95, 29, 16, 10, SkybridgePalette.black);
    p.fillRect(102, 24, 4, 5, FIRE[frame & 3]);
  }
  if (damageStage >= 3) {
    p.fillRect(48, 52, 20, 10, SkybridgePalette.black);
    p.fillRect(54, 47, 5, 7, FIRE[(frame + 2) & 3]);
    p.ditherFill(41, 4, 30, 18, SkybridgePalette.smoke, 0.46, 210, 4);
  }
  p.outline(SkybridgePalette.black);
  return p;
}

/** A fallen platform in the ground plane, split and buried rather than scaled. */
export function drawPlatformWreck(rng: RNG, accent: number): PixelCanvas {
  const p = new PixelCanvas(126, 62);
  p.fillEllipse(62, 47, 57, 12, SkybridgePalette.shadow, 175);
  // A single crushed spine remains continuous underneath both broken deck halves.
  p.fillPolygon([
    { x: 29, y: 35 }, { x: 54, y: 25 }, { x: 83, y: 31 },
    { x: 103, y: 42 }, { x: 78, y: 49 }, { x: 48, y: 45 },
  ], SkybridgePalette.shadow);
  p.line(34, 37, 99, 39, SkybridgePalette.metalLight);
  p.line(42, 45, 89, 28, SkybridgePalette.metalDark);
  p.line(52, 25, 76, 50, SkybridgePalette.metalLight);
  p.fillPolygon([
    { x: 4, y: 31 }, { x: 42, y: 15 }, { x: 71, y: 31 },
    { x: 39, y: 50 }, { x: 7, y: 43 },
  ], SkybridgePalette.metalDark);
  p.fillPolygon([
    { x: 7, y: 29 }, { x: 41, y: 17 }, { x: 66, y: 30 },
    { x: 37, y: 42 }, { x: 9, y: 38 },
  ], SkybridgePalette.metal);
  p.fillPolygon([
    { x: 62, y: 32 }, { x: 92, y: 12 }, { x: 122, y: 24 },
    { x: 111, y: 48 }, { x: 80, y: 50 },
  ], SkybridgePalette.metalDark);
  p.fillPolygon([
    { x: 68, y: 30 }, { x: 94, y: 15 }, { x: 117, y: 24 },
    { x: 106, y: 40 }, { x: 82, y: 43 },
  ], SkybridgePalette.metalLight);
  p.line(13, 33, 54, 27, accent);
  p.line(85, 32, 112, 25, accent);
  // Bent tether stakes and detached deck plates make the crash read physically.
  for (let i = 0; i < 7; i++) {
    const x = 12 + rng.int(0, 105);
    const y = 40 + rng.int(0, 16);
    p.line(x, y, x + rng.int(-8, 8), y - rng.int(3, 12), SkybridgePalette.metalLight);
  }
  // A crushed centre, but crossed by exposed frame so it never reads detached.
  p.fillPolygon([
    { x: 55, y: 28 }, { x: 67, y: 25 }, { x: 78, y: 31 },
    { x: 72, y: 43 }, { x: 58, y: 41 },
  ], SkybridgePalette.black);
  p.line(53, 30, 78, 39, SkybridgePalette.metalLight);
  p.line(57, 42, 74, 27, SkybridgePalette.metalDark);
  p.fillRect(64, 23, 5, 6, SkybridgePalette.ember);
  p.outline(SkybridgePalette.black);
  return p;
}

/** One seamless-ish haze tile; the view scrolls it in whole-pixel steps. */
export function drawHazeTile(rng: RNG): PixelCanvas {
  const p = new PixelCanvas(128, 128);
  for (let y = 0; y < 128; y++) {
    for (let x = 0; x < 128; x++) {
      const wave = 0.16 + Math.sin((x + y * 0.47) * 0.075) * 0.055
        + Math.sin((x * 0.31 - y) * 0.043) * 0.04;
      if (wave > bayer(x, y, 8)) p.px(x, y, SkybridgePalette.smoke, 95);
    }
  }
  p.speckle(0, 0, 128, 128, SkybridgePalette.smokeLight, 0.015,
    () => rng.next(), 70);
  return p;
}

/** A simple broken line tile used for the LZ perimeter. */
export function drawLzDash(accent: number): PixelCanvas {
  const p = new PixelCanvas(22, 10);
  p.fillPolygon([
    { x: 1, y: 4 }, { x: 10, y: 0 }, { x: 20, y: 4 },
    { x: 11, y: 9 },
  ], accent, 210);
  p.ditherFill(3, 2, 16, 6, SkybridgePalette.core, 0.24, 180, 4);
  return p;
}

/** High-altitude damaged bomber crash marker, seen for only a few seconds. */
export function drawCrash(frame: number, accent: number): PixelCanvas {
  const p = drawBomber(frame, accent, false, true);
  // Missing wingtip is a silhouette event, not a texture decal.
  for (let y = 4; y < 17; y++) {
    for (let x = 45 + y; x < p.width; x++) {
      const i = (y * p.width + x) * 4;
      p.data[i + 3] = 0;
    }
  }
  return p;
}

/** The deliberately memorable bad landing: one pod on its side, hatch jammed. */
export function drawSidePod(accent: number): PixelCanvas {
  const p = new PixelCanvas(36, 20);
  p.fillPolygon([
    { x: 4, y: 11 }, { x: 9, y: 5 }, { x: 27, y: 5 },
    { x: 33, y: 10 }, { x: 27, y: 15 }, { x: 9, y: 16 },
  ], SkybridgePalette.metalDark);
  p.fillPolygon([
    { x: 8, y: 10 }, { x: 12, y: 7 }, { x: 26, y: 7 },
    { x: 30, y: 10 }, { x: 25, y: 12 }, { x: 11, y: 13 },
  ], SkybridgePalette.metal);
  p.fillRect(13, 7, 3, 6, accent);
  p.fillRect(24, 7, 2, 6, SkybridgePalette.shadow);
  // The door is visibly crooked rather than detached.
  p.line(25, 8, 31, 14, SkybridgePalette.metalLight);
  p.line(26, 9, 32, 15, SkybridgePalette.black);
  p.outline(SkybridgePalette.black);
  return p;
}

/** The one failed bomb sitting tail-up before its delayed detonation. */
export function drawDud(frame: number): PixelCanvas {
  const p = new PixelCanvas(18, 24);
  p.fillPolygon([
    { x: 7, y: 4 }, { x: 11, y: 4 }, { x: 13, y: 16 },
    { x: 10, y: 21 }, { x: 7, y: 17 }, { x: 6, y: 8 },
  ], SkybridgePalette.metalDark);
  p.fillRect(8, 6, 3, 10, SkybridgePalette.metal);
  p.fillRect(8, 1, 1, 5, SkybridgePalette.metalLight);
  p.fillRect(5, 2, 3, 2, SkybridgePalette.shadow);
  p.fillRect(10, 2, 4, 2, SkybridgePalette.shadow);
  // A slow, irregular ember: tension, not a strobe.
  if ((frame & 7) < 3) p.fillRect(9, 18, 2, 2, SkybridgePalette.ember);
  p.outline(SkybridgePalette.black);
  return p;
}

/** A bomber folded into the ground plane after its scripted fall. */
export function drawBomberWreck(rng: RNG, accent: number): PixelCanvas {
  const p = new PixelCanvas(78, 43);
  const ox = 39;
  const oy = 24;
  const at = (u: number, v: number) => ({
    x: Math.round(ox + (u - v) * 0.82),
    y: Math.round(oy + (u + v) * 0.41),
  });
  const poly = (points: readonly [number, number][], colour: number) => {
    p.fillPolygon(points.map(([u, v]) => at(u, v)), colour);
  };

  // One continuous, bent fuselage; the wing pieces overlap it so no section
  // can read as a loose grey tile.
  poly([[-25, -3], [17, -4], [29, 0], [17, 4], [-25, 4], [-31, 1]],
    SkybridgePalette.shadow);
  poly([[-23, -2], [16, -3], [25, 0], [15, 2], [-22, 2], [-28, 0]],
    SkybridgePalette.metalDark);
  poly([[-7, -3], [5, -15], [14, -13], [10, -2]], SkybridgePalette.metal);
  poly([[-8, 2], [3, 14], [13, 11], [9, 1]], SkybridgePalette.metalDark);
  // The surviving team stripe makes ownership readable even when ash-grey.
  const stripeA = at(-13, -1);
  const stripeB = at(8, -1);
  p.line(stripeA.x, stripeA.y, stripeB.x, stripeB.y, accent);
  // Bent tail, exposed ribs and the torn engine block.
  poly([[-25, -2], [-31, -10], [-20, -5], [-14, -2]], SkybridgePalette.metal);
  for (let u = -2; u <= 12; u += 4) {
    const a = at(u, -4);
    const b = at(u + rng.int(-1, 1), 4);
    p.line(a.x, a.y, b.x, b.y, SkybridgePalette.metalLight);
  }
  const engine = at(-3, 5);
  p.fillRect(engine.x - 4, engine.y - 2, 8, 4, SkybridgePalette.black);
  p.fillRect(engine.x - 2, engine.y - 4, 3, 3, SkybridgePalette.ember);
  for (let i = 0; i < 11; i++) {
    const x = ox + rng.int(-31, 31);
    const y = oy + rng.int(7, 15);
    p.px(x, y, i & 1 ? SkybridgePalette.metalDark : SkybridgePalette.dirt);
  }
  p.outline(SkybridgePalette.black);
  return p;
}

/** Avoid importing the broad global effect palette for one muzzle-like spark. */
export const SKYBRIDGE_WHITE = Colors.fireCore;
