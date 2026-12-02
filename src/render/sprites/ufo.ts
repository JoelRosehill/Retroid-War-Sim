/**
 * The UFO's hull: a domed saucer big enough to read as a building in the sky.
 *
 * ## Why this is not the old `drawSaucer` with a bigger number
 *
 * The old disc is thirty-six pixels wide and works because at that size a lens
 * with a lit rim is legible. Multiply it by three and the same shape becomes a
 * grey plate — there is nothing inside the silhouette, so all the extra pixels
 * buy is more nothing. A large object needs interior structure: stepped plating
 * that steps, a rim with thickness, an aperture you can see is an aperture, and
 * a dome that sits proud of the hull rather than being painted on it.
 *
 * ## The five values
 *
 * Every surface is one of five greys and nothing between them. That constraint
 * is what keeps a big shape reading as *panelled metal* rather than as a soft
 * blob: each plating ring is a flat value, and the step between rings is the
 * only shading there is. Accents — rim violet, dome cyan, aperture green — are
 * the only saturated colour, and they are all light sources.
 *
 * ## The silhouette test
 *
 * Blacked out this reads as: wide flat rim, a stepped shoulder, a raised dome.
 * The mothership blacked out reads as a long horizontal hull. At any zoom the
 * two are different shapes rather than different sizes of the same shape, which
 * is the actual requirement.
 */
import { PixelCanvas, bayer } from '../PixelCanvas';
import type { AircraftVisual } from './units';

/** Hull ramp, light to dark. Five values, and nothing between them. */
const HULL_HIGHLIGHT = 0xb4bdc6;
const HULL_LIGHT = 0x8e99a4;
const HULL_MID = 0x7c8792;
const HULL_DARK = 0x47505a;
const HULL_SHADOW = 0x262c34;

const RIM_VIOLET = 0xb07cff;
const PLASMA_GREEN = 0x57e86b;
const DOME_GLOW = 0x9be8ff;
const DOME_GLASS = 0x3d5e70;

/**
 * Discs at least this wide get this hull instead of the small lens.
 *
 * A size threshold rather than a flag on the definition, because the reason is
 * genuinely about size: below this the interior structure is smaller than a
 * pixel and the simpler shape reads better. The gunship keeps its lens.
 */
export const UFO_MIN_DISC = 100;

/** How tall a saucer's rim ellipse is, as a share of its width. */
const RIM_RATIO = 0.34;

/** Canvas big enough for the disc plus the dome standing on top of it. */
export function ufoCanvasFor(disc: number): { w: number; h: number } {
  return { w: Math.ceil(disc * 1.12), h: Math.ceil(disc * 0.72) };
}

/**
 * One facing of the hull.
 *
 * The rim lights, the dome contents and the aperture iris are all drawn live by
 * `Saucer` rather than baked here: they change every frame with the ship's load
 * and state, and a sprite sheet cannot hold twelve captives shifting about.
 * What is baked is the metal.
 */
export function drawUfo(visual: AircraftVisual): PixelCanvas {
  const disc = visual.disc ?? UFO_MIN_DISC;
  const size = ufoCanvasFor(disc);
  const px = new PixelCanvas(size.w, size.h);
  const cx = size.w / 2;
  const rx = disc / 2;
  const ry = rx * RIM_RATIO;
  // The hull sits low in the canvas so the dome has room above it.
  const cy = size.h * 0.62;

  /*
   * The underbelly, and the aperture in the middle of it.
   *
   * Narrower than the rim, so the silhouette tapers below as well as above —
   * a saucer's width lives at one height, and a shape that is full width top to
   * bottom is a cylinder.
   */
  px.fillEllipse(cx, cy + ry * 0.62, rx * 0.7, ry * 0.82, HULL_SHADOW, 240);
  px.fillEllipse(cx, cy + ry * 0.5, rx * 0.44, ry * 0.6, HULL_DARK, 200);
  // The iris: a lit ring with a dark centre, so it reads as a hole rather than
  // as a light. The petals themselves are animated live; this is the housing.
  px.fillEllipse(cx, cy + ry * 0.55, rx * 0.2, ry * 0.34, PLASMA_GREEN, 150);
  px.fillEllipse(cx, cy + ry * 0.55, rx * 0.13, ry * 0.22, HULL_SHADOW, 235);

  /*
   * The rim: wide and thick, drawn as three stacked ellipses.
   *
   * Thickness is what stops it reading as a coin. The underside is the darkest
   * value on the ship and the top edge the lightest, so the rim has a visible
   * edge-on face between them at every facing.
   */
  px.fillEllipse(cx, cy + 2, rx, ry, HULL_DARK);
  px.fillEllipse(cx, cy, rx, ry, HULL_MID);
  px.fillEllipse(cx, cy - 1, rx * 0.98, ry * 0.94, HULL_LIGHT, 210);

  /*
   * The plating: three stepped rings climbing to the dome base.
   *
   * Each ring is one flat value and sits a little higher and narrower than the
   * one below, so the shoulder of the ship is a staircase. Seams are cut into
   * the steps rather than drawn over them.
   */
  const rings: readonly { r: number; lift: number; value: number }[] = [
    { r: 0.86, lift: 0.30, value: HULL_MID },
    { r: 0.68, lift: 0.62, value: HULL_LIGHT },
    { r: 0.50, lift: 0.90, value: HULL_HIGHLIGHT },
  ];
  for (const ring of rings) {
    px.fillEllipse(cx, cy - ry * ring.lift, rx * ring.r, ry * ring.r * 0.9, ring.value);
    // A dark lip under each step, which is the whole of the shading.
    px.fillEllipse(cx, cy - ry * ring.lift + ry * 0.16,
      rx * ring.r, ry * ring.r * 0.34, HULL_DARK, 90);
  }

  /*
   * Panel seams, cut radially through the plating.
   *
   * Eight of them, dithered so they are a suggestion of a join rather than
   * eight black lines across the hull. Kept off the rim, which is busy enough
   * with lights.
   */
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    for (let t = 0.34; t < 0.86; t += 0.02) {
      const x = Math.round(cx + Math.cos(a) * rx * t);
      const y = Math.round(cy - ry * 0.42 + Math.sin(a) * ry * t * 0.9);
      if (bayer(x, y, 4) > 0.45) px.px(x, y, HULL_DARK, 120);
    }
  }

  /*
   * The dome: the star of the ship, and the reason it is worth being large.
   *
   * Drawn as glass rather than as metal — a dark interior with a bright rim and
   * a highlight, so that whatever `Saucer` draws inside it at runtime is
   * plainly *inside* something. Its base sits on the top plating ring.
   */
  const domeR = rx * 0.46;
  const domeY = cy - ry * 1.0;
  px.fillEllipse(cx, domeY, domeR * 1.06, domeR * 0.62, HULL_HIGHLIGHT, 235);
  px.fillEllipse(cx, domeY - domeR * 0.1, domeR, domeR * 0.86, DOME_GLASS, 215);
  // Highlight on the upper-left, the one place a specular is allowed.
  px.fillEllipse(cx - domeR * 0.34, domeY - domeR * 0.42,
    domeR * 0.34, domeR * 0.26, DOME_GLOW, 120);
  // And a lit ring where the glass meets the hull.
  for (let i = 0; i < 48; i++) {
    const a = (i / 48) * Math.PI * 2;
    const x = Math.round(cx + Math.cos(a) * domeR * 1.02);
    const y = Math.round(domeY + Math.sin(a) * domeR * 0.6);
    px.px(x, y, DOME_GLOW, Math.sin(a) > 0 ? 150 : 90);
  }

  /*
   * Greebles, clustered where the brief asks for them: around the dome base and
   * the aperture, with the mid-hull left quiet. Sensor blisters and folded
   * struts, three of each, placed by angle rather than at random so they are
   * the same on every facing.
   */
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2 + 0.4;
    const bx = Math.round(cx + Math.cos(a) * rx * 0.58);
    const by = Math.round(cy - ry * 0.5 + Math.sin(a) * ry * 0.5);
    px.fillEllipse(bx, by, 3, 2, HULL_HIGHLIGHT, 230);
    px.px(bx, by - 1, DOME_GLOW, 160);
  }
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + 0.8;
    const sx = Math.round(cx + Math.cos(a) * rx * 0.88);
    const sy = Math.round(cy + ry * 0.3 + Math.sin(a) * ry * 0.7);
    px.line(sx, sy, sx, sy + 4, HULL_DARK, 230);
    px.px(sx, sy + 4, HULL_SHADOW, 230);
  }

  // Hazard striping on the forward rim, dithered so it reads at distance
  // without becoming a pattern of dots close up.
  for (let i = 0; i < 26; i++) {
    const a = -0.9 + (i / 26) * 1.8;
    const x = Math.round(cx + Math.cos(a) * rx * 0.93);
    const y = Math.round(cy + Math.sin(a) * ry * 0.93);
    if (((i / 3) | 0) % 2 === 0) px.px(x, y, RIM_VIOLET, 180);
  }

  return px;
}
