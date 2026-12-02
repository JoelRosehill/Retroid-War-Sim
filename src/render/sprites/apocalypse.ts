/**
 * Every pixel of the world-destruction event.
 *
 * ## Why none of this is a particle system
 *
 * A modern nuke — soft alpha, additive bloom, ten thousand simulated embers —
 * dropped into a 64x32 isometric tile game does not read as expensive. It reads
 * as a different game briefly playing on top of this one. The 25,999-coin tier
 * is the *last* place that can afford to look borrowed, so every asset below is
 * authored the way the terrain and the units are authored: an integer-pixel
 * buffer, a ramp of eight to sixteen colours, hard edges, and ordered dithering
 * anywhere a modern engine would blur.
 *
 * Three rules hold throughout, and they are what make the sequence look
 * deliberate rather than cheap:
 *
 * 1. **No smooth gradients.** Softness is Bayer 4x4 or 8x8 — see
 *    `PixelCanvas.ditherFill`. The flash falloff, the fallout haze, the
 *    shockwave's trailing edge and the mushroom's translucent regions are all
 *    the same primitive at different ratios.
 * 2. **No rotation.** Tumbling is an integer *shear* through a small set of
 *    attitudes, because rotating a pixel sprite interpolates it and one blurred
 *    frame undoes the whole art direction. See {@link shear}.
 * 3. **Palette cycling instead of simulation.** Fire and heat are one authored
 *    shape whose colours rotate through a ramp — see {@link cycleFrames}. It is
 *    what the era actually did, it is free at runtime, and it looks better here
 *    than any physical model would.
 *
 * ## What is *not* in this file
 *
 * Anything that has to react to the map: the shockwave ring is drawn as
 * geometry by `WorldEndView` because it grows to the size of the world and
 * cannot be a sprite, and the cooling embers at ground zero are an overlay
 * because a tile baked into a chunk texture cannot fade. Both are noted where
 * they live.
 */
import { PixelCanvas, bayer } from '../PixelCanvas';
import { Apocalypse, Colors } from '../Palette';
import type { RNG } from '../../core/RNG';
import { TAU } from '../../core/MathUtils';

/**
 * The animation cadence for every set piece here.
 *
 * Twelve frames a second against a game running at sixty. Hand-animated cadence
 * reads as craft; interpolating to the frame rate reads as a different engine.
 * Nothing in this sequence is permitted to animate smoothly except the camera.
 */
export const CHUNKY_FPS = 12;

/** Tumble attitudes for the warhead and for debris. See rule 2 in the header. */
export const TUMBLE_FRAMES = 8;

/**
 * Per-frame integer lean, in pixels of shear per row.
 *
 * Eight attitudes that return to where they started, so a loop has no seam.
 * Fractional leans are not offered: a shear of half a pixel is a blurred pixel.
 */
const TUMBLE_LEAN = [0, 1, 2, 1, 0, -1, -2, -1] as const;

/**
 * Shear a canvas: row `y` slides sideways in proportion to its distance from
 * the middle.
 *
 * The whole of this project's rotation vocabulary. An object leaning left or
 * right by a couple of pixels per row, cycled through a few attitudes, reads as
 * tumbling at the size these sprites are drawn — and every pixel stays exactly
 * where a pixel belongs.
 */
function shear(src: PixelCanvas, perRow: number): PixelCanvas {
  if (perRow === 0) return src;
  const pad = Math.ceil(Math.abs(perRow) * src.height * 0.5) + 1;
  const out = new PixelCanvas(src.width + pad * 2, src.height);
  const mid = src.height / 2;
  for (let y = 0; y < src.height; y++) {
    const offset = Math.round((y - mid) * perRow);
    for (let x = 0; x < src.width; x++) {
      const c = src.get(x, y);
      if (c >= 0) out.px(x + pad + offset, y, c);
    }
  }
  return out;
}

/**
 * Rotate a ramp through a shape drawn in colour *indices*.
 *
 * Real palette cycling, baked. The source canvas is drawn once using the ramp's
 * own colours; each output frame re-maps every pixel to the colour `offset`
 * steps further along. The hardware of the era rotated the colour table in
 * place; there is no colour table here, so the rotations are baked once at load
 * and the cost at runtime is a texture swap.
 *
 * This is what animates the fireball, the stem's heat banding and the cap's
 * cooling, and it is why none of those needs a simulation.
 */
function cycleFrames(source: PixelCanvas, ramp: readonly number[], steps: number): PixelCanvas[] {
  const index = new Map<number, number>();
  for (let i = 0; i < ramp.length; i++) index.set(ramp[i], i);

  const frames: PixelCanvas[] = [];
  for (let s = 0; s < steps; s++) {
    const out = new PixelCanvas(source.width, source.height);
    for (let y = 0; y < source.height; y++) {
      for (let x = 0; x < source.width; x++) {
        const c = source.get(x, y);
        if (c < 0) continue;
        const at = index.get(c);
        // Anything not on the ramp is structure, not heat: outlines and rivets
        // must not cycle, or the object dissolves into the fire on its own hull.
        out.px(x, y, at === undefined ? c : ramp[(at + s) % ramp.length]);
      }
    }
    frames.push(out);
  }
  return frames;
}

/** The fire ramp, hottest first. Cycled by {@link cycleFrames}. */
const FIRE_RAMP = [
  Apocalypse.fireballCore,
  Apocalypse.fireballMid,
  Apocalypse.fireballDeep,
  Apocalypse.ember,
] as const;

// --- The warhead -------------------------------------------------------------

/** Canvas the warhead is authored in, before shearing. */
const WARHEAD_W = 18;
const WARHEAD_H = 30;

/**
 * A chunky finned casing with rivets and a hazard stripe.
 *
 * Deliberately *not* sleek. A smooth ogive at 18 pixels wide is four grey
 * pixels and a highlight; what reads at this size is a fat body, hard shoulders,
 * a visible seam and fins that stick out far enough to be a silhouette. The
 * hazard stripe is the one piece of colour on it, and it is there so the object
 * is identifiable in the two frames before anyone has read the alert card.
 */
function drawWarheadBody(): PixelCanvas {
  const px = new PixelCanvas(WARHEAD_W, WARHEAD_H);
  const mid = WARHEAD_W >> 1;
  const shell = 0x5b6068;
  const shellLit = 0x878d97;
  const shellDark = 0x30343a;

  // Nose: a four-step taper, each step a whole pixel wide.
  const taper = [2, 3, 4, 5, 6, 6, 7, 7];
  for (let y = 0; y < taper.length; y++) {
    for (let x = -taper[y]; x <= taper[y]; x++) px.px(mid + x, y + 1, shell);
  }
  // Body.
  for (let y = taper.length + 1; y < WARHEAD_H - 7; y++) {
    for (let x = -7; x <= 7; x++) px.px(mid + x, y, shell);
  }
  // North-lit face down the left third, shadow down the right.
  for (let y = 1; y < WARHEAD_H - 7; y++) {
    px.px(mid - 5, y, shellLit);
    px.px(mid - 4, y, shellLit);
    px.px(mid + 6, y, shellDark);
    px.px(mid + 7, y, shellDark);
  }

  // The seam, and rivets down both sides of it. Two pixels apart: any closer
  // and they merge into a line, any further and they read as damage.
  for (let y = 12; y < WARHEAD_H - 8; y += 3) {
    px.px(mid - 2, y, shellDark);
    px.px(mid + 2, y, shellDark);
    px.px(mid - 2, y + 1, shellLit, 120);
  }
  px.line(mid, 9, mid, WARHEAD_H - 8, shellDark, 150);

  // Hazard stripe: three bands, black-yellow-black, so it survives a dark frame.
  for (let x = -7; x <= 7; x++) {
    px.px(mid + x, 11, Apocalypse.hazardDark);
    px.px(mid + x, 12, Apocalypse.hazard);
    px.px(mid + x, 13, Apocalypse.hazard);
    px.px(mid + x, 14, Apocalypse.hazardDark);
  }

  // Fins: four, two in profile and two seen edge-on, so the tail is a shape
  // rather than a rectangle.
  const finTop = WARHEAD_H - 9;
  for (let y = 0; y < 8; y++) {
    const spread = 7 + Math.min(4, y);
    for (let x = -spread; x <= -7; x++) px.px(mid + x, finTop + y, shellDark);
    for (let x = 7; x <= spread; x++) px.px(mid + x, finTop + y, shellDark);
    for (let x = -3; x <= 3; x++) px.px(mid + x, finTop + y, shell);
  }
  px.outline(Colors.outline);
  return px;
}

/** The warhead at one of its {@link TUMBLE_FRAMES} attitudes. */
export function drawWarhead(frame: number): PixelCanvas {
  return shear(drawWarheadBody(), TUMBLE_LEAN[frame % TUMBLE_FRAMES] * 0.06);
}

/**
 * One segment of the contrail: a dashed, dithered smudge that disperses.
 *
 * Drawn as a sprite rather than as a line so it can be laid down once per
 * segment and left alone — a trail redrawn every frame is a trail that shimmers.
 *
 * @param age 0 fresh, 1 fully dispersed.
 */
export function drawContrail(age: number): PixelCanvas {
  const px = new PixelCanvas(10, 10);
  const spread = 1 + age * 3;
  px.ditherFill(0, 0, 10, 10, Apocalypse.ashPale, (1 - age) * 0.7, 200, 4);
  for (let y = 0; y < 10; y++) {
    for (let x = 0; x < 10; x++) {
      const d = Math.hypot(x - 4.5, y - 4.5);
      if (d > spread + 2) px.px(x, y, 0, 0);
    }
  }
  return px;
}

// --- The fireball ------------------------------------------------------------

/** Palette-cycle steps baked for the fireball and the stem. */
export const FIRE_CYCLE_STEPS = FIRE_RAMP.length;

/**
 * The fireball: concentric heat bands with a dithered rim.
 *
 * One shape, four colours, cycled. The bands are hard-edged because that is
 * what a limited palette does to a bright gradient, and the rim is dithered
 * outward so the ball has an edge that breaks up rather than a circle drawn
 * around it.
 *
 * @returns {@link FIRE_CYCLE_STEPS} frames of the same shape with the ramp
 *   rotated one step per frame.
 */
export function drawFireball(size: number, rng: RNG): PixelCanvas[] {
  const px = new PixelCanvas(size, size);
  const c = size / 2;
  const rand = (): number => rng.next();

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // Lobed rather than round: a perfect circle at this size reads as a
      // rendered sphere, and this has to read as something torn open.
      const dx = x - c;
      const dy = y - c;
      const d = Math.hypot(dx, dy) / c;
      const lobe = 1 + Math.sin(Math.atan2(dy, dx) * 5) * 0.06;
      const t = d / lobe;
      if (t > 1) continue;
      const band = Math.min(FIRE_RAMP.length - 1, Math.floor(t * FIRE_RAMP.length));
      px.px(x, y, FIRE_RAMP[band]);
    }
  }

  // The rim, dithered outward one band's worth. This is the whole difference
  // between "a lit circle" and "something burning".
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const d = Math.hypot(x - c, y - c) / c;
      if (d <= 1 || d > 1.16) continue;
      const ratio = 1 - (d - 1) / 0.16;
      if (ratio > bayer(x, y, 4)) px.px(x, y, Apocalypse.ember);
    }
  }
  px.speckle(0, 0, size, size, Apocalypse.fireballCore, 0.02, rand, 220);
  return cycleFrames(px, FIRE_RAMP, FIRE_CYCLE_STEPS);
}

// --- The mushroom ------------------------------------------------------------

/**
 * The stem: a column of fire and debris, widening as it climbs.
 *
 * Heat banding runs *up* it via palette cycling, which is what sells it as
 * material being drawn upward rather than as a lit pillar. Widening toward the
 * top rather than the bottom is the detail people get wrong — the column feeds
 * the cap, so it flares where it meets it.
 */
export function drawMushroomStem(w: number, h: number, rng: RNG): PixelCanvas[] {
  const px = new PixelCanvas(w, h);
  const rand = (): number => rng.next();

  for (let y = 0; y < h; y++) {
    // 0 at the ground, 1 at the cap.
    const up = 1 - y / h;
    const half = Math.round(w * (0.16 + up * up * 0.3));
    const cx = w / 2 + Math.sin(up * 2.4) * w * 0.03;
    for (let dx = -half; dx <= half; dx++) {
      const edge = Math.abs(dx) / Math.max(1, half);
      // Banded across the column as well as up it, so the stem has a lit side.
      const band = Math.min(FIRE_RAMP.length - 1,
        Math.floor((edge * 0.55 + ((y >> 2) % FIRE_RAMP.length) / FIRE_RAMP.length * 0.45)
          * FIRE_RAMP.length));
      px.px(Math.round(cx + dx), y, FIRE_RAMP[band]);
    }
    // Dithered flanks: the column shedding material sideways.
    for (let dx = half; dx < half + 5; dx++) {
      const ratio = 1 - (dx - half) / 5;
      const yy = y;
      if (ratio > bayer(Math.round(cx + dx), yy, 8)) {
        px.px(Math.round(cx + dx), yy, Apocalypse.ember);
      }
      if (ratio > bayer(Math.round(cx - dx), yy, 8)) {
        px.px(Math.round(cx - dx), yy, Apocalypse.ember);
      }
    }
  }
  // Debris carried up in the column: dark specks against the fire.
  px.speckle(0, 0, w, h, Apocalypse.glass, 0.05, rand, 210);
  return cycleFrames(px, FIRE_RAMP, FIRE_CYCLE_STEPS);
}

/**
 * The cap, and the one detail that separates a good mushroom cloud from a
 * mediocre one: the toroidal roll.
 *
 * The cap is not a dome. It is a ring of material turning itself inside out —
 * rising through the middle, spreading at the top, curling down at the edges and
 * being drawn back under. Drawn here as a scalloped underside whose lobes
 * advance one step per frame, so the eye reads the edge as continuously curling
 * under and back up.
 *
 * @param frames how many roll positions to bake. The lobes must divide evenly
 *   into the frame count or the loop visibly jumps.
 */
export function drawMushroomCap(w: number, h: number, frames: number, rng: RNG): PixelCanvas[] {
  const out: PixelCanvas[] = [];
  const lobes = 6;
  const rand = (): number => rng.next();

  for (let f = 0; f < frames; f++) {
    const px = new PixelCanvas(w, h);
    const cx = w / 2;
    const roll = (f / frames) * TAU;

    /*
     * The dome's half-width at a row.
     *
     * Pulled out of the fill loop because the crown's dither has to respect the
     * same silhouette. It did not: the crown painted across the full canvas
     * width, which left two dithered orange blocks floating in the empty top
     * corners of every cap frame — visible on a real broadcast as a pair of
     * hazard-striped squares stuck to the top of the cloud.
     */
    const halfAt = (y: number): number => {
      const down = y / h;
      // The dome: widest just below the crown, tucking back in at the bottom.
      const spread = Math.sin(Math.min(1, down * 1.35) * Math.PI * 0.62);
      return Math.round((w / 2) * (0.32 + spread * 0.68));
    };

    for (let y = 0; y < h; y++) {
      const down = y / h;
      const half = halfAt(y);
      for (let dx = -half; dx <= half; dx++) {
        const edge = Math.abs(dx) / Math.max(1, half);
        const band = Math.min(FIRE_RAMP.length - 1,
          Math.floor((down * 0.5 + edge * 0.5) * FIRE_RAMP.length));
        px.px(Math.round(cx + dx), y, FIRE_RAMP[band]);
      }
    }

    /*
     * The curl.
     *
     * Along the cap's lower rim, a run of lobes that bulge downward and are
     * scooped out underneath. Advancing their phase by one step per frame is
     * what makes the whole rim read as rolling rather than as wobbling: the
     * lobes travel outward along the edge, which is the direction the material
     * is actually going.
     */
    for (let i = 0; i < w; i++) {
      const t = (i / w) * TAU;
      const rim = Math.sin(Math.min(1, 1) * Math.PI * 0.62);
      void rim;
      const half = (w / 2) * 0.94;
      const dx = i - cx;
      if (Math.abs(dx) > half) continue;
      const base = Math.round(h * 0.72 + Math.cos((dx / half) * Math.PI * 0.5) * h * 0.2);
      const bulge = Math.round(Math.sin(t * lobes + roll) * h * 0.06);
      const bottom = base + Math.abs(bulge) + 2;
      for (let y = base; y < bottom && y < h; y++) {
        px.px(i, y, bulge > 0 ? Apocalypse.fireballDeep : Apocalypse.ember);
      }
      // Scooped underneath: the darkest band, where the material turns back in.
      px.px(i, Math.min(h - 1, bottom), Apocalypse.glass, 200);
    }

    /*
     * The crown, dithered out: the top of a cloud has no edge.
     *
     * Clipped to the dome, and one pixel wider so the dither breaks the
     * silhouette rather than stopping neatly at it. Painting the full row was
     * the bug above.
     */
    for (let y = 0; y < h * 0.3; y++) {
      const ratio = y / (h * 0.3);
      const half = halfAt(y) + 1;
      px.ditherFill(
        Math.round(cx - half), y, half * 2, 1,
        Apocalypse.fireballMid, ratio * 0.5, 170, 8,
      );
    }
    px.speckle(0, 0, w, h, Apocalypse.glass, 0.03, rand, 190);
    out.push(px);
  }
  return out;
}

/**
 * The Wilson ring: condensation flashing into existence around the cap and
 * gone again.
 *
 * Thin, dithered, and brief. It costs one sprite and two seconds of screen time,
 * and it is the single cheapest thing in this file that makes the event read as
 * a real phenomenon rather than as an explosion drawn large.
 */
export function drawWilsonRing(w: number, h: number): PixelCanvas {
  const px = new PixelCanvas(w, h);
  const cx = w / 2;
  const cy = h / 2;
  const rx = w / 2 - 2;
  const ry = h / 2 - 2;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const d = Math.hypot((x - cx) / rx, (y - cy) / ry);
      if (d > 1 || d < 0.86) continue;
      // Brightest at the true edge, dithering inward.
      const ratio = (d - 0.86) / 0.14;
      if (ratio > bayer(x, y, 8)) px.px(x, y, Apocalypse.ashPale, 190);
    }
  }
  return px;
}

/** The low debris skirt spreading outward along the ground at the stem's base. */
export function drawSkirt(w: number, h: number, rng: RNG): PixelCanvas {
  const px = new PixelCanvas(w, h);
  const cx = w / 2;
  const cy = h * 0.55;
  const rand = (): number => rng.next();
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const d = Math.hypot((x - cx) / (w / 2), (y - cy) / (h / 2));
      if (d > 1) continue;
      // Densest at the outer edge — a skirt is a rolling front, not a disc.
      const ratio = Math.min(1, d * 1.4) * (1 - Math.max(0, d - 0.8) / 0.2);
      if (ratio > bayer(x, y, 8)) px.px(x, y, d > 0.6 ? Apocalypse.ash : Apocalypse.ember);
    }
  }
  px.speckle(0, 0, w, h, Apocalypse.glass, 0.05, rand, 200);
  return px;
}

// --- Nuclear shadows ---------------------------------------------------------

/** What was standing there. See `NuclearShadows`. */
export type ShadowKind = 'infantry' | 'vehicle' | 'mech' | 'aircraft' | 'structure';

/**
 * A silhouette burned into the ground, angled away from the epicentre.
 *
 * Flat black, no interior detail, no outline — a shadow is an absence, and any
 * shading at all turns it into a sprite lying on the floor. Authored squashed
 * into the isometric ground plane rather than upright, because that is the plane
 * it is lying in.
 *
 * @param lean pixels of shear per row, from the direction of the epicentre.
 *   This is what makes a field of them all point the same way, which is the
 *   image the whole feature exists for.
 */
export function drawShadow(kind: ShadowKind, lean: number): PixelCanvas {
  const black = 0x000000;
  let px: PixelCanvas;

  switch (kind) {
    case 'infantry': {
      // A person: head, shoulders, two legs. Ten pixels tall before squashing,
      // and every one of them load-bearing.
      px = new PixelCanvas(11, 16);
      px.fillEllipse(5, 2, 2, 2, black);
      px.fillRect(3, 4, 5, 6, black);
      px.fillRect(1, 5, 2, 4, black);
      px.fillRect(8, 5, 2, 4, black);
      px.fillRect(3, 10, 2, 6, black);
      px.fillRect(6, 10, 2, 6, black);
      break;
    }
    case 'vehicle': {
      px = new PixelCanvas(26, 16);
      px.fillRect(2, 6, 22, 7, black);
      px.fillRect(6, 2, 12, 5, black);
      // The barrel: the thing that makes it a tank and not a box.
      px.fillRect(17, 3, 9, 2, black);
      break;
    }
    case 'mech': {
      // Enormous, and it has to be legible as enormous next to the infantry.
      px = new PixelCanvas(34, 30);
      px.fillRect(10, 2, 14, 12, black);
      px.fillRect(6, 5, 4, 7, black);
      px.fillRect(24, 5, 4, 7, black);
      px.fillRect(11, 14, 5, 16, black);
      px.fillRect(19, 14, 5, 16, black);
      px.fillRect(7, 26, 10, 4, black);
      px.fillRect(18, 26, 10, 4, black);
      break;
    }
    case 'aircraft': {
      px = new PixelCanvas(30, 18);
      px.fillRect(13, 1, 4, 16, black);
      px.fillRect(1, 7, 28, 4, black);
      px.fillRect(10, 14, 10, 3, black);
      break;
    }
    default: {
      px = new PixelCanvas(46, 32);
      px.fillRect(3, 8, 40, 22, black);
      px.fillRect(9, 2, 28, 7, black);
      px.fillRect(36, 0, 5, 10, black);
      break;
    }
  }

  // Into the ground plane: half height, whole pixels only.
  const flat = new PixelCanvas(px.width, Math.max(2, px.height >> 1));
  for (let y = 0; y < px.height; y++) {
    for (let x = 0; x < px.width; x++) {
      if (px.get(x, y) >= 0) flat.px(x, y >> 1, black);
    }
  }
  return shear(flat, lean);
}

// --- Destruction -------------------------------------------------------------

/**
 * A chunk of something, tumbling.
 *
 * Launched outward by the shockwave and destroyed on landing. Authored as a
 * ragged lump rather than as a recognisable piece of anything: at this size a
 * detailed fragment reads as noise, whereas a hard silhouette with two lit faces
 * reads as mass.
 */
export function drawTumble(size: number, frame: number, rng: RNG): PixelCanvas {
  const px = new PixelCanvas(size, size);
  const c = size / 2;
  const seed = rng.int(0, 255);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = x - c;
      const dy = y - c;
      const ang = Math.atan2(dy, dx);
      const r = (c - 1) * (0.72 + Math.sin(ang * 3 + seed) * 0.22);
      if (Math.hypot(dx, dy) > r) continue;
      px.px(x, y, dy < 0 ? Apocalypse.ash : Apocalypse.glass);
    }
  }
  // One hot face, because it has just come out of a fireball.
  px.speckle(0, 0, size, size, Apocalypse.ember, 0.12, () => rng.next(), 220);
  px.outline(Colors.outline);
  return shear(px, TUMBLE_LEAN[frame % TUMBLE_FRAMES] * 0.12);
}

// --- Anomalies ---------------------------------------------------------------

/**
 * Glass spires pushing up out of ground zero.
 *
 * Black crystal with a cyan glint on the lit edges — the first thing the
 * audience sees that is not fire, ash or shadow, and the first use of the only
 * cold colour left on the map.
 *
 * @param grown 0 to 1 across the two seconds it takes to emerge.
 */
export function drawGlassSpire(w: number, h: number, grown: number, rng: RNG): PixelCanvas {
  const px = new PixelCanvas(w, h);
  const shards = 3;
  for (let i = 0; i < shards; i++) {
    const base = Math.round(w * (0.25 + i * 0.25));
    const tall = Math.round(h * grown * (0.55 + rng.next() * 0.45));
    const half = Math.max(1, Math.round(w * 0.11));
    for (let y = 0; y < tall; y++) {
      const t = y / Math.max(1, tall);
      const span = Math.max(0, Math.round(half * (1 - t)));
      const lean = Math.round((i - 1) * t * 3);
      for (let dx = -span; dx <= span; dx++) {
        px.px(base + dx + lean, h - 1 - y, dx < 0 ? Apocalypse.glass : 0x0b0c11);
      }
      // The glint, on the lit edge only.
      if (span > 0) px.px(base - span + lean, h - 1 - y, Apocalypse.anomaly, 90 + t * 90);
    }
  }
  return px;
}

/**
 * A rift tear: a thin vertical scar showing a slice of cyan void behind the
 * world.
 *
 * Deliberately shaped like a *tear* rather than a beam — ragged width, one pixel
 * in places, four in others. It flickers in and out on an irregular cycle, which
 * the view drives; this only bakes the shapes.
 */
export function drawRiftTear(h: number, variant: number, rng: RNG): PixelCanvas {
  const w = 9;
  const px = new PixelCanvas(w, h);
  const mid = w >> 1;
  let x = mid;
  for (let y = 0; y < h; y++) {
    if (rng.bool(0.3)) x += rng.int(-1, 1);
    x = Math.max(1, Math.min(w - 2, x));
    const wide = ((y + variant * 3) % 7 === 0) ? 2 : 1;
    for (let dx = -wide; dx <= wide; dx++) {
      const t = 1 - Math.abs(dx) / (wide + 1);
      px.px(x + dx, y, t > 0.6 ? Apocalypse.anomaly : Apocalypse.glass,
        Math.round(120 + t * 135));
    }
  }
  return px;
}

/** A column of ash and ember erupting out of the slag band, then settling. */
export function drawAshGeyser(w: number, h: number, phase: number, rng: RNG): PixelCanvas {
  const px = new PixelCanvas(w, h);
  const rise = Math.min(1, phase * 1.6);
  const fade = Math.max(0, (phase - 0.6) / 0.4);
  const top = Math.round(h * (1 - rise));
  const cx = w / 2;
  for (let y = top; y < h; y++) {
    const up = 1 - (y - top) / Math.max(1, h - top);
    const half = Math.round(w * (0.1 + up * 0.34));
    for (let dx = -half; dx <= half; dx++) {
      const ratio = (1 - Math.abs(dx) / Math.max(1, half)) * (1 - fade);
      if (ratio > bayer(Math.round(cx + dx), y, 8)) {
        px.px(Math.round(cx + dx), y, up > 0.7 ? Apocalypse.ash : Apocalypse.ember);
      }
    }
  }
  px.speckle(0, top, w, h - top, Apocalypse.ashPale, 0.06, () => rng.next(), 190);
  return px;
}

/**
 * Twisted flora pushing up through the scorch and blight bands.
 *
 * Bent stalks, forked wrong, with a bulbous pod that pulses. The pod is drawn in
 * the anomaly colour and the view brightens it on a slow cycle; nothing else on
 * the plant is cold.
 */
export function drawMutantGrowth(w: number, h: number, variant: number, rng: RNG): PixelCanvas {
  const px = new PixelCanvas(w, h);
  const stalk = 0x2f3a26;
  const stalkLit = 0x47542f;
  let x = w >> 1;
  const tall = Math.round(h * (0.6 + rng.next() * 0.4));
  for (let y = 0; y < tall; y++) {
    // The bend: consistent within a plant, so it leans rather than wanders.
    if (y % 3 === 0) x += (variant % 2 === 0 ? 1 : -1) * (rng.bool(0.6) ? 1 : 0);
    x = Math.max(1, Math.min(w - 2, x));
    px.px(x, h - 1 - y, stalk);
    px.px(x + 1, h - 1 - y, stalkLit, 170);
  }
  // A fork, going the wrong way.
  const forkAt = Math.round(tall * 0.55);
  let fx = x;
  for (let i = 0; i < Math.round(tall * 0.3); i++) {
    fx += variant % 2 === 0 ? -1 : 1;
    fx = Math.max(0, Math.min(w - 1, fx));
    px.px(fx, h - 1 - forkAt - i, stalk);
  }
  // The pod.
  px.fillEllipse(x, h - 1 - tall, 2, 3, Apocalypse.anomaly, 210);
  px.px(x, h - 2 - tall, Apocalypse.anomaly);
  return px;
}

/** Rubble that lifted off the ground near ground zero and stayed up. */
export function drawDriftChunk(size: number, frame: number, rng: RNG): PixelCanvas {
  const px = drawTumble(size, frame, rng);
  // The only tell that it is not ordinary debris: a cold underside.
  for (let x = 0; x < px.width; x++) {
    for (let y = px.height - 1; y >= 0; y--) {
      if (px.get(x, y) < 0) continue;
      px.px(x, y, Apocalypse.anomaly, 110);
      break;
    }
  }
  return px;
}

// --- The dead, walking -------------------------------------------------------

/** Frames in a shamble cycle. Four, played at the chunky 12fps cadence. */
export const SHAMBLE_FRAMES = 4;

/**
 * Something that got up again.
 *
 * ## Cosmetic, and structurally incapable of being anything else
 *
 * These are not units. They are not in `units`, not in the spatial hash, not on
 * the nav grid, have no health, no weapon and no hitbox — the same argument
 * `Monuments` and `SetPiece` make, and here it is load-bearing rather than
 * tidy: the world-destruction event asserts that **nothing is alive on the map**
 * when it finishes, and that assertion is the whole basis of the tier ending a
 * match with no winner. A zombie that could be shot at, or that counted as a
 * living unit, would falsify it and hand the match back to the victory check.
 *
 * So they are anomalies. They walk, they do not exist.
 *
 * ## Drawn as a silhouette with two lit points
 *
 * At the size a figure occupies once the camera has come down to a quarter of
 * the board, detail is noise. What reads is an outline that is *wrong* — head
 * down, arms hanging forward, one leg dragging — and two small cold eyes. The
 * eyes are the only anomaly-cyan on it, which ties it to the other things
 * growing out of the glass without spending the colour.
 *
 * @param frame 0..3 of the shamble.
 * @param variant changes the build and which leg drags, so a crowd is not one
 *   figure repeated.
 */
export function drawZombie(frame: number, variant: number): PixelCanvas {
  const w = 13;
  const h = 20;
  const px = new PixelCanvas(w, h);
  const flesh = 0x4a4f43;
  const fleshLit = 0x646a59;
  const rag = 0x2b2f2a;
  const mid = w >> 1;

  // The shamble: a two-pixel sway with a hitch in it, not a walk cycle. The
  // uneven step is what makes it read as dragging rather than marching.
  const sway = [0, 1, 0, -1][frame % SHAMBLE_FRAMES];
  const sink = [0, 0, 1, 1][frame % SHAMBLE_FRAMES];
  const lean = variant % 2 === 0 ? 1 : -1;

  // Head, carried low and forward.
  const headY = 2 + sink;
  px.fillEllipse(mid + lean, headY + 1, 2, 2, flesh);
  px.px(mid + lean - 1, headY, fleshLit);
  // Two cold points where the eyes were.
  px.px(mid + lean + (lean > 0 ? 1 : -2), headY + 1, Apocalypse.anomaly, 220);
  px.px(mid + lean + (lean > 0 ? 2 : -1), headY + 1, Apocalypse.anomaly, 150);

  // Torso, hunched: narrower at the shoulders than at the hips, which is the
  // opposite of every living figure in the game.
  for (let y = headY + 3; y < headY + 10; y++) {
    const half = 1 + ((y - headY) > 5 ? 1 : 0);
    for (let dx = -half; dx <= half; dx++) px.px(mid + dx + (lean > 0 ? 1 : 0), y, rag);
  }
  px.px(mid + lean, headY + 4, fleshLit, 160);

  // Arms hanging forward, one longer than the other.
  const armY = headY + 4;
  for (let i = 0; i < 4; i++) {
    px.px(mid + lean * 2 + i * lean, armY + i, flesh);
    if (i < 3) px.px(mid + lean * 2 + i * lean, armY + i + 1, rag, 200);
  }
  for (let i = 0; i < 3; i++) px.px(mid - lean + i * lean, armY + 1 + i, flesh, 210);

  // Legs: one steps, one drags. `sway` moves only the stepping leg.
  const hipY = headY + 10;
  for (let y = hipY; y < h - 1; y++) {
    px.px(mid - 1 + sway, y, rag);
    px.px(mid + 2, y, rag);
  }
  px.px(mid - 1 + sway, h - 1, flesh);
  // The dragging foot, always trailing behind the direction of travel.
  px.px(mid + 2 - lean, h - 1, flesh, 200);

  px.outline(Colors.outline, 210);
  return px;
}

// --- Screen-space layers -----------------------------------------------------

/**
 * One tile of falling ash, seamless in both axes.
 *
 * Fallout is a single scrolled screen-space layer rather than particles: the
 * whole map is converting in the same frames, and a few thousand ash particles
 * on top of that is the difference between the sequence running and not. Sparse
 * dithered pixels drifting down read identically at this scale and cost one
 * sprite.
 */
export function drawFalloutTile(size: number, rng: RNG): PixelCanvas {
  const px = new PixelCanvas(size, size);
  const flakes = Math.round(size * size * 0.006);
  for (let i = 0; i < flakes; i++) {
    const x = rng.int(0, size - 1);
    const y = rng.int(0, size - 1);
    px.px(x, y, Apocalypse.ashPale, rng.int(90, 210));
    // A second pixel below some of them: a flake with length reads as falling.
    if (rng.bool(0.35)) px.px(x, (y + 1) % size, Apocalypse.ash, 110);
  }
  return px;
}

/**
 * The radiation trefoil, punched on in one frame behind the alert text.
 *
 * Authored at the exact geometry — three 60-degree blades on a 120-degree
 * pitch, inner radius one fifth of the outer — because it is a sign people
 * recognise instantly and a wrong one is uncanny rather than merely wrong.
 */
export function drawTrefoil(size: number): PixelCanvas {
  const px = new PixelCanvas(size, size);
  const c = size / 2;
  const outer = c * 0.92;
  const inner = outer * 0.2;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = x - c;
      const dy = y - c;
      const d = Math.hypot(dx, dy);
      if (d < inner * 0.85) { px.px(x, y, Apocalypse.hazard); continue; }
      if (d < inner * 1.7 || d > outer) continue;
      let ang = Math.atan2(dy, dx) + Math.PI / 2;
      ang = ((ang % (TAU / 3)) + TAU / 3) % (TAU / 3);
      // A 60-degree blade in every 120-degree sector.
      if (ang < TAU / 6) px.px(x, y, Apocalypse.hazard);
    }
  }
  return px;
}

/** A tileable black-and-yellow hazard bar, for the emergency broadcast card. */
export function drawHazardStripe(w: number, h: number): PixelCanvas {
  const px = new PixelCanvas(w, h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      // A 45-degree stripe that wraps: the period must divide the width.
      const band = ((x + y) % w) < w / 2;
      px.px(x, y, band ? Apocalypse.hazard : Apocalypse.hazardDark);
    }
  }
  return px;
}
