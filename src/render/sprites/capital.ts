/**
 * The capital ship.
 *
 * ## What was wrong with the old one
 *
 * "A long grey pile with lights" was an accurate description, and it named four
 * separate failures rather than one. Every function in this file exists to fix a
 * specific one of them, so they are worth stating plainly:
 *
 * 1. **No silhouette.** A long rectangle reads as nothing. Black this sprite out
 *    and you should still know what it is — so the hull is built from four
 *    distinct masses at four different heights with deliberate notches cut
 *    between them, a hard wedge at the bow, a slab amidships, a narrow waist and
 *    a heavy engine block aft. Masts break the top line; weapon gondolas break
 *    the bottom line. Nothing about it is symmetrical along its length.
 * 2. **No value range.** One grey is a shape, not a hull. Everything here is
 *    drawn from `Ramps.capital`, five steps, used the same way every time:
 *    lightest on top-facing surfaces, darkest in recesses and under overhangs,
 *    lit from one consistent direction.
 * 3. **Uniform detail density.** Detail spread evenly becomes noise, noise reads
 *    as texture, and texture at distance reads as grey — which is exactly how
 *    the old ship failed. So detail is *clustered* into four hot spots — the
 *    bridge tower, the hangar mouths, the engine block and the beam mount —
 *    separated by large, deliberately quiet areas of bare plating. The contrast
 *    between busy and empty is what makes an object look big.
 * 4. **Lights instead of structure.** Dots on grey is the cheapest thing in
 *    science fiction. Structure is drawn first and lights are the last five per
 *    cent: ribs, plating seams, radiator fins, docking collars, exposed frame,
 *    hazard striping, a painted hull number, and the donor's name.
 *
 * ## Whose ship it is
 *
 * Both sides can have one in the sky at once, so the hull has to say which is
 * which from across the map. It says it with the *last five per cent* rather
 * than by being repainted: the plating stays the same grey on both, and the
 * running lights, the viewport strips, the habitat ring's segments and one
 * painted band take the team's accent. That is deliberate. Two ships in two
 * flat colours would be a pair of toys; two identical hulls with different
 * lights are two ships from the same yard flying for different people, which is
 * both better-looking and truer to what the gift is.
 *
 * The weapons stay alien green on both, because a weapon is not a flag — see
 * `capitalfx.ts` for the one exception, which is the prime beam.
 *
 * ## Layered, not flat
 *
 * The ship is a composite. The hull is one sprite; the habitat ring, the sensor
 * dish, the point-defence turrets, the hangar doors, the missile hatches, the
 * beam mount and the engine plumes are all separate, because each of them has to
 * animate on its own clock. A ship where nothing moves is a background; a ship
 * where six things move is a character. See `CapitalShipView`.
 *
 * ## Retro spec
 *
 * The same rules as the apocalypse: native-resolution pixel art, nearest
 * neighbour, limited palette, ordered dithering for every soft edge, palette
 * cycling for plumes and fire, big elements animated at a chunky 12fps. No
 * bloom, no gradients, no soft particles.
 */
import { PixelCanvas, bayer } from '../PixelCanvas';
import { Capital, Colors, Ramps, step } from '../Palette';
import type { RNG } from '../../core/RNG';

/** The hull's canvas. Bow at x=0, stern at x=HULL_W. */
export const HULL_W = 320;
export const HULL_H = 112;

/** Point-defence turrets, and the facings each is baked at. */
export const TURRET_FACINGS = 8;
/** Rotation steps baked for the habitat ring. */
export const RING_FRAMES = 12;
/** Sweep steps baked for the sensor dish. */
export const DISH_FRAMES = 8;
/** Open/closed steps baked for a hangar door and a missile hatch. */
export const DOOR_STEPS = 4;
/** Palette-cycle steps for the engine plumes. */
export const PLUME_FRAMES = 4;

const R = Ramps.capital;
/** Shorthand: 0 is the deepest shadow, 4 the brightest top-facing surface. */
const V = (i: number): number => step(R, i);

/**
 * Where everything sits along the hull.
 *
 * Laid out so the four dense clusters — beam mount, bridge-and-hangars, habitat
 * ring, engine block — are separated by genuinely bare plating. The first pass
 * had the ring sitting on top of the hangars and the bridge, which is how it
 * ended up reading as a wireframe drawn over the ship rather than a part of it.
 */
/** Where the three hangar mouths sit along the flank, and how wide they are. */
export const HANGAR_X = [100, 132, 164] as const;
export const HANGAR_W = 26;
/** The prime beam mount's centre, under the bow. */
export const BEAM_X = 66;
/** The bridge tower's left edge and width. */
export const TOWER_X = 104;
export const TOWER_W = 34;
/**
 * The habitat ring's centre, in the waist.
 *
 * Deliberately *in the notch*. A ring around the narrowest part of the hull
 * protrudes furthest above and below it, which is what lets one element break
 * the top and bottom of the silhouette at once — and it makes the waist read
 * more strongly rather than competing with it.
 */
export const RING_X = 206;
export const RING_W = 32;
export const RING_H = 94;
/** The ventral troop bay's left edge. */
export const TROOP_X = 140;
/** The tractor emitter's centre. */
export const TRACTOR_X = 178;
/** Drive nozzles, and their spacing down the stern. */
export const NOZZLES = 5;
const NOZZLE_Y0 = 30;
const NOZZLE_GAP = 11;
const NOZZLE_H = 8;

/** Where each missile pod sits on the dorsal spine, aft of the tower. */
export const MISSILE_X = [146, 160, 174, 188] as const;
/** Where the point-defence turrets sit, as `[x, y]` on the hull. */
export const TURRET_MOUNTS = [
  [70, 30], [96, 24], [148, 20], [232, 26],
  [88, 80], [124, 84], [172, 84], [244, 82],
] as const;

/**
 * The hull's profile: the top and bottom edge at a given column.
 *
 * The entire silhouette lives in this one function, which is deliberate — it is
 * the thing most likely to be wrong and the thing most worth being able to read
 * in one place. Four masses, three notches between them, and an outline that is
 * different at every point along its length.
 */
function profile(x: number): { top: number; bottom: number } | null {
  const w = HULL_W;
  // 1. BOW: a hard angled wedge with an armoured ram face.
  if (x < 18) return null;
  if (x < 62) {
    const t = (x - 18) / 44;
    return { top: 52 - t * 20, bottom: 60 + t * 16 };
  }
  // 2. FORWARD HULL: widening out of the wedge into the slab.
  if (x < 96) {
    const t = (x - 62) / 34;
    return { top: 32 - t * 6, bottom: 76 + t * 4 };
  }
  // 3. AMIDSHIPS SLAB: the tallest mass, and the quietest plating on the ship —
  //    except along the bottom, where the three hangar mouths are cut *into*
  //    the outline. Recessing them into the silhouette rather than painting
  //    them on the flank is what makes them read as openings at any distance.
  if (x < 188) {
    let bottom = 80;
    for (const bay of HANGAR_X) {
      if (x > bay - 2 && x < bay + HANGAR_W + 2) bottom = 70;
    }
    return { top: 26, bottom };
  }
  // 4. THE WAIST: a deep notch. This is the single most important thirty pixels
  //    of the outline — without it the ship is one long block.
  if (x < 224) {
    const t = (x - 188) / 36;
    const pinch = Math.sin(t * Math.PI);
    return { top: 26 + pinch * 12, bottom: 80 - pinch * 10 };
  }
  // 5. ENGINE BLOCK: heavy, square, and taller than the waist it grows out of.
  if (x < 300) {
    const t = Math.min(1, (x - 224) / 20);
    return { top: 38 - t * 16, bottom: 70 + t * 14 };
  }
  if (x < w - 6) return { top: 22, bottom: 84 };
  return null;
}

/** Plate the hull with the value ramp, lit from above. */
function plate(px: PixelCanvas, x: number, top: number, bottom: number): void {
  const height = bottom - top;
  for (let y = Math.round(top); y <= Math.round(bottom); y++) {
    const down = (y - top) / Math.max(1, height);
    /*
     * One light direction, applied the same way everywhere.
     *
     * Top two rows read as a lit top-facing surface, the upper third as light
     * plating, the middle as the body colour, and the bottom third falls away
     * into shadow. This single rule is most of the difference between a hull
     * and a rectangle.
     */
    let v: number;
    if (down < 0.05) v = 4;
    else if (down < 0.3) v = 3;
    else if (down < 0.62) v = 2;
    else if (down < 0.88) v = 1;
    else v = 0;
    px.px(x, y, V(v));
  }
}

/** A run of plating seams, so the hull reads as built rather than extruded. */
function seams(px: PixelCanvas, from: number, to: number, every: number): void {
  for (let x = from; x < to; x += every) {
    const at = profile(x);
    if (!at) continue;
    for (let y = Math.round(at.top) + 1; y < at.bottom; y++) {
      // Darker than the plate it crosses, and one pixel of highlight on the
      // near side: a seam is a groove, not a line.
      px.px(x, y, V(0), 90);
      px.px(x + 1, y, V(4), 40);
    }
  }
}

/**
 * The hull, with everything that does not move baked in.
 *
 * The animated sections — ring, dish, turrets, doors, hatches, beam mount,
 * plumes — are separate sprites laid over this by `CapitalShipView`. What is
 * here is the structure they are bolted to.
 */
export function drawCapitalHull(rng: RNG, accent: number): PixelCanvas {
  const px = new PixelCanvas(HULL_W, HULL_H);
  const rand = (): number => rng.next();

  // --- The four masses -------------------------------------------------------
  for (let x = 0; x < HULL_W; x++) {
    const at = profile(x);
    if (at) plate(px, x, at.top, at.bottom);
  }

  /*
   * QUIET: the amidships slab is left almost bare on purpose.
   *
   * It is the largest single surface on the ship and it gets three seams and
   * nothing else. Every instinct says to fill it; filling it is what turned the
   * old ship into texture. The empty plating is what makes the busy parts read
   * as busy.
   */
  seams(px, 104, 186, 26);

  // --- Cluster 1: the bridge tower ------------------------------------------
  /*
   * Offset forward of centre rather than centred, and the densest point on the
   * ship. A centred tower reads as a toy; an offset one reads as a vessel that
   * was laid out around its machinery.
   */
  const towerX = TOWER_X;
  const towerW = TOWER_W;
  for (let x = towerX; x < towerX + towerW; x++) {
    const t = (x - towerX) / towerW;
    // Stepped, not sloped: three deck levels with hard shoulders.
    const top = t < 0.28 ? 12 : t < 0.72 ? 6 : 16;
    plate(px, x, top, 26);
  }
  // Lit viewports, in two rows, irregular. A row of identical squares is a
  // window decal; gaps and doubles read as a structure with rooms in it.
  for (let i = 0; i < 11; i++) {
    const vx = towerX + 3 + i * 3;
    if (i === 4 || i === 8) continue;
    px.px(vx, 11, accent, 230);
    if (i % 3 !== 1) px.px(vx, 18, accent, 170);
  }
  // Comms masts breaking the top line — silhouette, not decoration.
  for (const [mx, mh] of [[towerX + 6, 6], [towerX + 26, 10], [towerX + 30, 4]] as const) {
    for (let y = 0; y < mh; y++) px.px(mx, 6 - y + (mx === towerX + 6 ? 6 : 0), V(1));
  }
  px.line(towerX + 26, 0, towerX + 26, 6, V(3), 200);

  // --- Cluster 2: hangar mouths ---------------------------------------------
  /*
   * Three recessed bays along the flank. Drawn as *holes* — a dark interior
   * with a lit lip and a hard shadow under the upper edge — so that when the
   * doors are open the audience is looking into the ship rather than at a
   * painted rectangle.
   */
  for (const bay of HANGAR_X) {
    // The recess itself: black, with a hard shadow under the upper lip. The
    // doors that slide across it are darker than the hull too — a shut bay has
    // to read as a closed *hole*, and the first pass drew them lighter than the
    // plating around them, which made them look like boxes stuck on the side.
    px.fillRect(bay, 56, HANGAR_W, 14, V(0));
    for (let y = 58; y < 68; y++) {
      for (let x = bay + 2; x < bay + HANGAR_W - 2; x++) {
        if (0.4 > bayer(x, y, 4)) px.px(x, y, 0x40301c);
      }
    }
    px.line(bay, 56, bay + HANGAR_W - 1, 56, 0x000000, 255);
    px.line(bay, 55, bay + HANGAR_W - 1, 55, V(4), 150);
    // Docking collars either side: structure, and they break the bay's outline.
    px.fillRect(bay - 3, 52, 3, 20, V(1));
    px.fillRect(bay + HANGAR_W, 52, 3, 20, V(1));
    px.line(bay - 3, 52, bay - 1, 52, V(4), 200);
    px.line(bay + HANGAR_W, 52, bay + HANGAR_W + 2, 52, V(4), 200);
  }

  // --- Cluster 3: the engine block ------------------------------------------
  /*
   * Radiator fins on the dorsal spine of the block, and the nozzle housings.
   * The fins are the reason the stern reads as machinery: a run of hard
   * verticals against the plating, catching the light on their upper edges.
   */
  for (let i = 0; i < 9; i++) {
    const fx = 236 + i * 6;
    px.fillRect(fx, 24, 3, 14, V(1));
    px.line(fx, 24, fx + 2, 24, V(4), 200);
    px.px(fx + 1, 30, Capital.fire, 60);
  }
  for (let i = 0; i < NOZZLES; i++) {
    const ny = NOZZLE_Y0 + i * NOZZLE_GAP;
    px.fillRect(HULL_W - 16, ny, 14, NOZZLE_H, V(0));
    px.fillRect(HULL_W - 18, ny - 1, 4, NOZZLE_H + 2, V(1));
    px.line(HULL_W - 18, ny - 1, HULL_W - 15, ny - 1, V(3), 190);
  }

  // --- Cluster 4: the prime beam mount housing -------------------------------
  /*
   * The gimbal cradle under the bow, and it has to be *heavy*.
   *
   * The brief calls this a huge underslung cannon; the first pass drew a cradle
   * ten pixels deep and a one-pixel barrel, which read as an aerial. A capital
   * ship's main gun should be visibly the largest single fitting on the hull,
   * and its housing should hang below the bow far enough to break the outline.
   */
  px.fillRect(BEAM_X - 20, 68, 44, 18, V(1));
  px.line(BEAM_X - 20, 68, BEAM_X + 23, 68, V(4), 210);
  px.fillRect(BEAM_X - 20, 82, 44, 4, V(0));
  // Ribbed housing: verticals across it, so it reads as machinery.
  for (let i = 0; i < 7; i++) {
    px.line(BEAM_X - 17 + i * 6, 70, BEAM_X - 17 + i * 6, 81, V(0), 120);
    px.px(BEAM_X - 16 + i * 6, 70, V(3), 150);
  }
  // The trunnion the barrel swings on.
  px.fillEllipse(BEAM_X + 2, 86, 9, 5, V(2));
  px.fillEllipse(BEAM_X + 2, 85, 7, 4, V(3));

  // --- Structure between the clusters ---------------------------------------
  // Weapon gondolas breaking the bottom line, at two different depths.
  px.fillRect(84, 78, 26, 9, V(1));
  px.line(84, 78, 109, 78, V(3), 170);
  px.fillRect(170, 78, 20, 7, V(1));
  px.line(170, 78, 189, 78, V(3), 170);

  // Exposed frame in the waist: ribs with the plating cut away between them.
  for (let i = 0; i < 5; i++) {
    const rx = 192 + i * 7;
    const at = profile(rx);
    if (!at) continue;
    for (let y = Math.round(at.top) + 2; y < at.bottom - 1; y++) {
      px.px(rx, y, V(0), 200);
      px.px(rx + 1, y, V(3), 120);
    }
  }

  // The ventral troop bay, shut. A hatch outline, not a hole — it opens later.
  px.fillRect(TROOP_X, 78, 26, 5, V(0));
  px.line(TROOP_X, 78, TROOP_X + 25, 78, V(3), 150);
  px.line(TROOP_X + 13, 78, TROOP_X + 13, 82, V(0), 220);

  // The tractor emitter: a recessed dish, dark until it is used.
  px.fillEllipse(TRACTOR_X, 79, 8, 4, V(0));
  px.fillEllipse(TRACTOR_X, 78, 6, 3, V(1));

  // --- The last five per cent: markings, then lights -------------------------
  // Hazard striping on the bow ram face — the only saturated block up front.
  for (let x = 26; x < 52; x++) {
    const at = profile(x);
    if (!at) continue;
    const y = Math.round(at.top) + 3 + ((x - 26) % 4 < 2 ? 0 : 1);
    px.px(x, y, (x >> 1) % 2 === 0 ? Capital.marking : V(0), 220);
    px.px(x, y + 1, (x >> 1) % 2 === 0 ? Capital.marking : V(0), 220);
  }
  /*
   * A painted band along the forward slab, in the team's colour.
   *
   * The only large flat area of accent on the ship, and the reason it is
   * *painted* rather than lit: at the zoom the broadcast uses, a dozen running
   * lights merge into one dot, and something with actual area is needed to
   * carry the identification. Worn through in places, like the hull number
   * beside it, so it reads as applied to the plating rather than composited
   * over it.
   */
  for (let x = 92; x < 190; x++) {
    const at = profile(x);
    if (!at) continue;
    for (let y = 30; y < 34; y++) {
      if ((x * 7 + y * 13) % 23 === 0) continue;
      px.px(x, y, accent, y === 30 ? 235 : 200);
    }
    px.px(x, 34, V(0), 120);
  }

  // A large painted hull number on the forward slab. Blocky, worn, and one of
  // the few things readable at far zoom.
  drawHullNumber(px, 68, 44);

  /*
   * Running lights: irregular, and last.
   *
   * Spaced unevenly and only where a real vessel would carry them — the bow,
   * the shoulders of the masses, the stern. A uniform run of dots down the
   * flank is the exact cliché this ship is written against.
   */
  for (const [lx, ly] of [
    [22, 56], [66, 30], [98, 27], [154, 24], [188, 30], [226, 34], [300, 24], [300, 82],
  ] as const) {
    px.px(lx, ly, accent, 240);
    px.px(lx, ly + 1, accent, 90);
  }

  /*
   * A lit viewport strip along the slab.
   *
   * The one long run of the faction's colour on the ship, and it is on the
   * quietest surface deliberately: it needs bare plating around it to read as
   * light coming out of a hull rather than as more detail. Irregular — doubles
   * and gaps — because an even row of dots is the cliché this ship is written
   * against.
   */
  for (let i = 0; i < 24; i++) {
    const vx = 106 + i * 3;
    if (i % 7 === 3 || i % 7 === 4) continue;
    px.px(vx, 40, accent, i % 3 === 0 ? 240 : 150);
    px.px(vx, 41, accent, 60);
  }
  px.line(104, 38, 178, 38, V(0), 170);
  px.line(104, 43, 178, 43, V(4), 90);

  // Grime, sparingly, to break up the two large quiet surfaces.
  px.speckle(96, 28, 90, 50, V(1), 0.03, rand, 120);
  px.speckle(230, 24, 70, 58, V(0), 0.035, rand, 130);

  px.outline(Colors.outline, 235);
  return px;
}

/**
 * A worn painted hull number.
 *
 * Authored as blocks rather than as a font: at this size a real glyph set would
 * be unreadable anyway, and what carries at distance is the *rhythm* of a large
 * marking on bare plating.
 */
function drawHullNumber(px: PixelCanvas, x: number, y: number): void {
  const digits = [
    [1, 1, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 1, 1],
    [0, 1, 0, 1, 1, 0, 0, 1, 0, 0, 1, 0, 1, 1, 1],
    [1, 1, 1, 0, 0, 1, 1, 1, 1, 1, 0, 0, 1, 1, 1],
  ];
  digits.forEach((glyph, d) => {
    for (let i = 0; i < glyph.length; i++) {
      if (!glyph[i]) continue;
      const gx = x + d * 10 + (i % 3) * 2;
      const gy = y + ((i / 3) | 0) * 2;
      // Painted on, and flaking: a fixed dither keeps it looking applied to the
      // hull rather than composited over it.
      px.fillRect(gx, gy, 2, 3, V(4), 210);
      px.px(gx, gy + 2, V(1), 220);
    }
  });
}

// --- The moving parts --------------------------------------------------------

/**
 * The habitat ring, amidships.
 *
 * The brief is right that this one element does more for the silhouette than
 * anything else on the ship, and the reason is that it is the only *curve* on a
 * hull made entirely of hard blocks. It keeps turning for the whole match.
 *
 * Drawn as a 2:1 ellipse — the ring lies in the world's ground plane, not
 * upright — with spokes and lit segments that advance one step per frame.
 */
export function drawHabitatRing(frame: number, accent: number): PixelCanvas {
  const w = RING_W;
  const h = RING_H;
  const px = new PixelCanvas(w, h);
  const cx = w / 2;
  const cy = h / 2;
  const rx = w / 2 - 1;
  const ry = h / 2 - 1;
  const spin = (frame / RING_FRAMES) * Math.PI * 2;
  const band = 5;

  /*
   * An upright ring around the hull's cross-section, seen nearly edge-on.
   *
   * The first version drew this flat in the ground plane, 2:1, which put a wide
   * pale ellipse *across* the ship — it read as a wireframe balloon someone had
   * scribbled over the hull, and it added nothing whatsoever to the outline.
   * The whole value of a ring section is that it protrudes above and below the
   * hull, so it has to stand up.
   */
  /*
   * Filled between two ellipses, per pixel.
   *
   * Walking the perimeter and stepping inward — the first attempt — leaves
   * holes wherever the curve is steep, because the step in y is larger than a
   * pixel there. In silhouette that came out moth-eaten, which is the one place
   * a ring cannot afford gaps: it is carrying the outline.
   */
  const inner = 1 - band / Math.min(rx, ry) * 1.6;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const nx = (x - cx) / rx;
      const ny = (y - cy) / ry;
      const d = Math.hypot(nx, ny);
      if (d > 1 || d < inner) continue;
      /*
       * Lit from above, and the near face of the torus is brighter than the far
       * one. The top arc catches the light, the bottom falls into shadow, and
       * the sides read as the thickness between them.
       */
      const up = -ny / Math.max(0.001, d);
      let v = up > 0.55 ? 4 : up > 0.1 ? 3 : up > -0.45 ? 2 : 1;
      // The inner lip is in shadow whichever way it faces.
      if (d < inner + 0.14) v = Math.max(0, v - 2);
      px.px(x, y, V(v));
    }
  }

  /*
   * Segment lights, travelling round with the spin.
   *
   * Sixteen of them, so the rotation is legible as discrete movement rather
   * than a smear — the same reason nothing else in this project animates
   * smoothly.
   */
  for (let i = 0; i < 16; i++) {
    const ang = spin + (i / 16) * Math.PI * 2;
    const x = Math.round(cx + Math.cos(ang) * (rx - 1));
    const y = Math.round(cy + Math.sin(ang) * (ry - 1));
    px.px(x, y, accent, 240);
    px.px(x, y + 1, accent, 110);
  }

  // Four spokes to the hub, turning with the ring. They are what say it is
  // *attached* rather than floating around the ship.
  for (let i = 0; i < 4; i++) {
    const ang = spin + i * (Math.PI / 2);
    px.line(cx, cy, cx + Math.cos(ang) * (rx - 2), cy + Math.sin(ang) * (ry - 2),
      V(1), 200);
  }
  px.fillEllipse(cx, cy, 5, 7, V(2));
  px.fillEllipse(cx - 1, cy - 1, 3, 5, V(3));
  return px;
}

/** The bridge's sensor dish, sweeping. */
export function drawSensorDish(frame: number, accent: number): PixelCanvas {
  const w = 16;
  const h = 12;
  const px = new PixelCanvas(w, h);
  // The sweep is a change of *width*, which is what a dish turning edge-on to
  // the camera actually does. Rotating the sprite would interpolate it.
  const t = frame / DISH_FRAMES;
  const face = Math.abs(Math.cos(t * Math.PI * 2));
  const rx = Math.max(1, Math.round(6 * face));
  px.fillEllipse(8, 6, rx, 5, V(2));
  px.fillEllipse(8, 5, Math.max(1, rx - 1), 4, V(3));
  px.line(8, 6, 8, 11, V(1));
  if (rx > 3) px.px(8, 4, accent, 220);
  return px;
}

/**
 * A point-defence turret, at one of {@link TURRET_FACINGS} bearings.
 *
 * Small, and there are eight of them. Their constant independent tracking is
 * the ship's idle animation — the thing that makes it feel crewed when it is
 * not shooting at anything.
 */
export function drawTurret(facing: number): PixelCanvas {
  const px = new PixelCanvas(15, 15);
  const ang = (facing / TURRET_FACINGS) * Math.PI * 2;
  // A barbette under a rotating head, rather than a dome: the step between the
  // two is what makes an eleven-pixel object read as a turret and not a bolt.
  px.fillEllipse(7, 9, 6, 4, V(0));
  px.fillEllipse(7, 8, 5, 3, V(1));
  px.fillEllipse(7, 6, 4, 3, V(2));
  px.fillEllipse(7, 5, 3, 2, V(4));
  // Twin barrels, out along the bearing, two pixels thick so they survive.
  for (let i = 2; i < 8; i++) {
    const bx = Math.round(7 + Math.cos(ang) * i);
    const by = Math.round(6 + Math.sin(ang) * i * 0.6);
    px.px(bx, by, V(0));
    px.px(bx, by - 1, V(3));
  }
  px.px(7, 4, Capital.plasma, 190);
  return px;
}

/**
 * A hangar door, from shut to fully open.
 *
 * Two leaves sliding apart, so an open bay is a *hole with edges* rather than a
 * lit rectangle. When these are open the audience should be able to see into
 * the ship.
 */
export function drawHangarDoor(step_: number): PixelCanvas {
  const px = new PixelCanvas(HANGAR_W, 16);
  const open = step_ / (DOOR_STEPS - 1);
  const leaf = Math.round((HANGAR_W / 2) * (1 - open));
  /*
   * Darker than the hull around them.
   *
   * A shut bay is a closed hole set into the flank, so its doors sit *in* the
   * recess and catch less light than the plating. Drawing them lighter — the
   * first pass — made three pale boxes that looked stuck on the side of the
   * ship rather than let into it.
   */
  for (let x = 0; x < leaf; x++) {
    for (let y = 1; y < 15; y++) px.px(x, y, V(y < 3 ? 2 : y > 11 ? 0 : 1));
    for (let x2 = HANGAR_W - 1 - x; x2 > HANGAR_W - 2 - leaf; x2--) {
      for (let y = 1; y < 15; y++) px.px(x2, y, V(y < 3 ? 2 : y > 11 ? 0 : 1));
    }
  }
  // The leading edge of each leaf, so the gap has a hard lip.
  if (leaf > 0) {
    px.line(leaf - 1, 1, leaf - 1, 14, V(4), 200);
    px.line(HANGAR_W - leaf, 1, HANGAR_W - leaf, 14, V(4), 200);
  }
  return px;
}

/** A missile pod, hatches shut through fully flipped open. */
export function drawMissilePod(step_: number): PixelCanvas {
  const px = new PixelCanvas(16, 16);
  const open = step_ / (DOOR_STEPS - 1);
  /*
   * A block that stands *off* the spine, not a panel let into it.
   *
   * The first pass drew these the same value as the plating they sat on, so
   * four launchers along the dorsal line read as one grey strip. A dark skirt
   * under a lit top separates the pod from the hull and gives the top line four
   * more steps in it.
   */
  px.fillRect(0, 12, 16, 4, V(0));
  px.fillRect(0, 5, 16, 8, V(1));
  px.line(0, 5, 15, 5, V(4), 230);
  px.line(0, 11, 15, 11, V(0), 200);
  for (let i = 0; i < 4; i++) px.line(3 + i * 4, 6, 3 + i * 4, 10, V(0), 110);
  // Two hatches hinging up and outward.
  const lift = Math.round(open * 5);
  for (let i = 0; i < 2; i++) {
    const hx = i * 8;
    px.fillRect(hx + 1, 4 - lift, 6, 2, V(2));
    px.line(hx + 1, 4 - lift, hx + 6, 4 - lift, V(4), 230);
  }
  if (open > 0.5) {
    // Tubes visible once the hatches are clear.
    for (let i = 0; i < 4; i++) {
      px.px(2 + i * 4, 6, Capital.plasma, 200);
      px.px(2 + i * 4, 7, Capital.plasma, 90);
    }
  }
  return px;
}

/**
 * The prime beam mount, traversing.
 *
 * A limited-traverse gimbal: the barrel swings through a arc beneath the bow
 * rather than turning all the way round, which is both what an underslung
 * spinal weapon does and what makes its aiming readable.
 *
 * @param traverse -1 fully forward, 0 straight down, 1 fully aft.
 * @param charge 0 to 1. Coils along the barrel light in sequence.
 */
export function drawBeamMount(traverse: number, charge: number): PixelCanvas {
  const w = 56;
  const h = 40;
  const px = new PixelCanvas(w, h);
  const cx = w / 2;
  const ang = Math.PI / 2 + traverse * 0.7;

  // The cradle.
  px.fillEllipse(cx, 6, 9, 5, V(1));
  px.fillEllipse(cx, 5, 7, 4, V(3));

  /*
   * The barrel, out along the bearing, and it has to have *mass*.
   *
   * Three pixels across read as an aerial in silhouette — a thin line hanging
   * off the bow, which is exactly how the first pass looked. Six across with a
   * lit upper edge and a shadowed lower one reads as the largest single fitting
   * on the ship, which is what a spinal main gun should be.
   */
  const len = 24;
  for (let i = 0; i < len; i++) {
    const bx = Math.round(cx + Math.cos(ang) * i);
    const by = Math.round(6 + Math.sin(ang) * i);
    const across = Math.abs(Math.cos(ang)) > 0.5;
    for (let t = -3; t <= 2; t++) {
      const px2 = across ? bx : bx + t;
      const py2 = across ? by + t : by;
      px.px(px2, py2, V(t <= -2 ? 3 : t <= 0 ? 2 : t === 1 ? 1 : 0));
    }
    /*
     * Charge coils, lighting in sequence from the breech outward.
     *
     * Sequenced rather than brightened all at once: a run of lights travelling
     * along the barrel says "this is filling up" without a single number on
     * screen, and it is what makes the three-second warning legible.
     */
    if (i % 4 === 2) {
      const lit = charge > i / len;
      px.px(bx, by, lit ? Capital.beamCore : V(0), lit ? 250 : 180);
      if (lit) px.px(bx, by - 1, Capital.beamCore, 150);
    }
  }
  // The muzzle: a heavier block at the end, so the barrel terminates in
  // something rather than just stopping.
  const mx = Math.round(cx + Math.cos(ang) * len);
  const my = Math.round(6 + Math.sin(ang) * len);
  px.fillEllipse(mx, my, 4, 4, V(1));
  px.fillEllipse(mx, my - 1, 3, 2, V(3));
  if (charge > 0.9) px.fillEllipse(mx, my, 2, 2, Capital.beamCore, 240);
  return px;
}

/**
 * A drive plume, palette-cycled.
 *
 * The only cyan on the ship. Four frames with the ramp rotated one step each,
 * so the plume appears to flow without anything being simulated.
 *
 * @param load 0 idle, 1 under full burn — the plume lengthens and the core
 *   widens rather than merely brightening.
 */
export function drawPlume(frame: number, load: number, rng: RNG): PixelCanvas {
  const w = Math.round(20 + load * 34);
  const h = 12;
  const px = new PixelCanvas(w, h);
  const ramp = [Capital.engine, 0x2ea8cc, 0x1d6f8c, 0x123f52];
  for (let x = 0; x < w; x++) {
    const t = x / w;
    // Narrowing away from the nozzle, and dithered at the tail so it breaks up
    // rather than stopping.
    const half = Math.max(0, Math.round((h / 2 - 1) * (1 - t) * (0.6 + load * 0.4)));
    for (let dy = -half; dy <= half; dy++) {
      const edge = Math.abs(dy) / Math.max(1, half);
      const band = Math.min(ramp.length - 1,
        Math.floor((edge * 0.6 + t * 0.4) * ramp.length));
      const c = ramp[(band + frame) % ramp.length];
      if (t > 0.55 && (1 - t) / 0.45 < bayer(x, dy + 6, 4)) continue;
      px.px(x, 6 + dy, c);
    }
  }
  px.speckle(0, 0, w, h, Capital.beamCore, 0.02, () => rng.next(), 200);
  return px;
}

/**
 * The violet tear the ship translates in through.
 *
 * A vertical rip with a bright core and a dithered falloff, opening and closing
 * on a single parameter so the arrival and the departure are the same asset
 * played in opposite directions.
 *
 * @param open 0 shut, 1 wide enough for the hull.
 */
export function drawTear(
  height: number, open: number, rng: RNG, accent: number,
): PixelCanvas {
  const w = 40;
  const px = new PixelCanvas(w, height);
  const cx = w / 2;
  for (let y = 0; y < height; y++) {
    const t = y / height;
    // Widest at the middle, tapering to points top and bottom — a tear, not a
    // door.
    const half = Math.max(0, (w / 2 - 2) * open * Math.sin(t * Math.PI));
    for (let dx = -half; dx <= half; dx++) {
      const edge = Math.abs(dx) / Math.max(1, half);
      if (edge > 0.62 && (1 - edge) / 0.38 < bayer(cx + dx, y, 8)) continue;
      px.px(Math.round(cx + dx), y, edge < 0.25 ? 0xffffff : accent,
        edge < 0.25 ? 255 : 220);
    }
  }
  px.speckle(0, 0, w, height, accent, 0.05, () => rng.next(), 160);
  return px;
}

/**
 * Damage overlaid on the hull, by stage.
 *
 * Readable from across the map is the requirement, so this is scorching, hanging
 * plates and open breaches rather than a tint. Stage 0 is pristine and draws
 * nothing at all.
 */
export function drawDamage(stage: number, rng: RNG): PixelCanvas {
  const px = new PixelCanvas(HULL_W, HULL_H);
  if (stage <= 0) return px;
  const rand = (): number => rng.next();

  // Scorching, from stage 1.
  for (let i = 0; i < stage * 7; i++) {
    const x = rng.int(30, HULL_W - 30);
    const at = profile(x);
    if (!at) continue;
    const y = rng.int(Math.round(at.top) + 2, Math.round(at.bottom) - 2);
    px.fillEllipse(x, y, rng.int(3, 8), rng.int(2, 5), 0x141518, 190);
    px.speckle(x - 8, y - 4, 16, 8, V(0), 0.3, rand, 160);
  }

  // Breaches with fire, from stage 2.
  if (stage >= 2) {
    for (let i = 0; i < stage * 2; i++) {
      const x = rng.int(60, HULL_W - 50);
      const at = profile(x);
      if (!at) continue;
      const y = rng.int(Math.round(at.top) + 4, Math.round(at.bottom) - 4);
      px.fillEllipse(x, y, rng.int(4, 9), rng.int(3, 6), 0x000000, 240);
      // The lit rim of the hole, which is what makes it a hole.
      px.fillEllipse(x, y + 1, rng.int(2, 5), 2, Capital.fire, 220);
      px.px(x, y - 2, Capital.fire, 160);
    }
  }

  // Plating hanging loose, from stage 3. Silhouette damage — the outline itself
  // should tell you the ship is dying.
  if (stage >= 3) {
    for (let i = 0; i < 5; i++) {
      const x = rng.int(80, HULL_W - 60);
      const at = profile(x);
      if (!at) continue;
      const drop = rng.int(4, 10);
      px.fillRect(x, Math.round(at.bottom) - 2, rng.int(5, 11), drop, V(1), 235);
      px.px(x, Math.round(at.bottom) + drop, V(0));
    }
  }
  return px;
}
