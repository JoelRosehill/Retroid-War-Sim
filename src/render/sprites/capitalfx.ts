/**
 * What the capital ship's weapons look like from the ground.
 *
 * The hull is in `capital.ts`; this is everything it *does* — the lance, the
 * ground line that warns you it is coming, the drill, the tractor cone, the
 * shield taking a hit, and the shadow the whole thing drags across the map.
 *
 * ## Two rules that shape all of it
 *
 * **Nothing rotates.** Isometric pixel art has no rotation: a beam drawn at an
 * angle and spun into place is a smear, and this project has spent the whole
 * apocalypse avoiding exactly that. So the lance and the drill are *vertical
 * columns* tiled to whatever height they need — a repeated 16-pixel band, which
 * gives an exactly correct beam at any length and costs one texture. The ground
 * line is not a line at all: it is a row of small chevrons stamped on the tiles
 * it crosses, which is how a grid draws a line.
 *
 * **Everything soft is dithered.** Ordered Bayer, never a gradient, never an
 * alpha ramp with more than a few steps. The beams cycle their palette instead
 * of animating geometry, which is both how the era did it and the only way a
 * four-frame loop reads as energy rather than as a flicker.
 *
 * ## Whose beam it is
 *
 * The hull carries its team in its lights (see `capital.ts`) and its weapons
 * stay alien green — with one exception, which is everything in this file that
 * reaches the ground. Both sides can have ships up at once, a lance is the
 * loudest thing on the screen while it is firing, and an audience watching a
 * two-hundred-pixel column of light cut a trench through a formation needs to
 * know in the first frame whose it is. So the accent replaces the *outer* bands
 * of the ramp and the core stays white-hot: a blue lance and a red lance, both
 * still obviously the same weapon.
 */
import { PixelCanvas, bayer } from '../PixelCanvas';
import { Capital, Colors } from '../Palette';
import { shade } from '../../core/MathUtils';
import { TILE_W, TILE_H } from '../../core/Config';
import type { RNG } from '../../core/RNG';

/** Height of one repeating band of a beam column. Tiled to any length. */
export const BEAM_TILE_H = 16;
/** Palette-cycle steps for the beams. */
export const BEAM_FRAMES = 4;
/** Width of the prime beam's column, in pixels. */
export const LANCE_W = 22;
/** Width of the harvest drill's column. Fatter than the lance: it is a bore. */
export const DRILL_W = 30;
/** Rotation steps baked for the drill's helix. */
export const DRILL_FRAMES = 6;
/** Steps in the shield ripple, and how wide it is baked. */
export const RIPPLE_FRAMES = 5;
export const RIPPLE_W = 96;
export const RIPPLE_H = 60;
/** Steps in the ground-target chevron's blink. */
export const MARK_FRAMES = 4;

/**
 * One repeating band of the prime beam.
 *
 * The ramp rotates by one step per frame, which makes the column appear to pour
 * downward without a single pixel of it moving. Four frames, tiled vertically —
 * the beam is the same at any length, and a lance reaching a tile away and one
 * reaching thirty tiles away are the same texture.
 */
export function drawLanceBand(frame: number, accent: number): PixelCanvas {
  const px = new PixelCanvas(LANCE_W, BEAM_TILE_H);
  const half = LANCE_W / 2;
  // Hot white at the core, the team's colour at the edges, and one step of
  // green between them so it still reads as the same alien weapon on both.
  const ramp = [Capital.beamCore, accent, Capital.plasma, shade(accent, 0.55)];
  for (let y = 0; y < BEAM_TILE_H; y++) {
    for (let x = 0; x < LANCE_W; x++) {
      const edge = Math.abs(x - half) / half;
      if (edge > 0.92) continue;
      /*
       * A hot white core two-thirds of the way out, then the ramp, then a
       * dithered fringe. The core is *not* centred on a single column of
       * pixels: a one-pixel white line reads as a scratch on the screen rather
       * than as the middle of something with volume.
       */
      if (edge < 0.22) { px.px(x, y, 0xffffff, 255); continue; }
      const band = Math.min(ramp.length - 1,
        Math.floor(((edge - 0.22) / 0.7) * ramp.length));
      const colour = ramp[(band + frame) % ramp.length];
      if (edge > 0.62 && (1 - edge) / 0.38 < bayer(x, y, 4)) continue;
      px.px(x, y, colour, edge > 0.8 ? 190 : 245);
    }
  }
  return px;
}

/**
 * Where the lance meets the ground.
 *
 * A splash of light on the tile plus a ring of thrown grit, so the beam
 * terminates in something. Without it the column simply stops, and a beam that
 * stops in mid-air is the most common way an effect like this reads as fake.
 */
export function drawLanceFoot(frame: number, rng: RNG, accent: number): PixelCanvas {
  const w = 72;
  const h = 40;
  const px = new PixelCanvas(w, h);
  const cx = w / 2;
  const cy = h / 2;
  const pulse = 1 + (frame % 2) * 0.12;
  px.fillEllipse(cx, cy, 26 * pulse, 13 * pulse, shade(accent, 0.8), 120);
  px.fillEllipse(cx, cy, 17 * pulse, 8 * pulse, accent, 190);
  px.fillEllipse(cx, cy, 9, 4, 0xffffff, 240);
  // Grit thrown outward, sparse and hard-edged.
  for (let i = 0; i < 26; i++) {
    const a = rng.next() * Math.PI * 2;
    const r = 12 + rng.next() * 20;
    const x = cx + Math.cos(a) * r;
    const y = cy + Math.sin(a) * r * 0.5;
    px.px(x, y, rng.bool(0.5) ? Capital.beamCore : 0x3a2f22, 210);
    px.px(x, y - 1, accent, 120);
  }
  return px;
}

/**
 * A ground-target chevron, blinking.
 *
 * Stamped on each tile the coming sweep will cross, for the full three seconds
 * of the charge. This is the telegraph the whole prime beam is built around: the
 * audience has to be able to read where the lance is going to land and watch
 * people walk into it or out of it. Drawn tile-shaped so a row of them follows
 * the grid rather than cutting across it.
 */
export function drawGroundMark(frame: number, accent: number): PixelCanvas {
  const px = new PixelCanvas(TILE_W, TILE_H);
  const cx = TILE_W / 2;
  const cy = TILE_H / 2;
  const lit = frame % MARK_FRAMES;
  const alpha = [255, 205, 140, 205][lit];
  const colour = lit === 0 ? 0xffffff : accent;

  /*
   * A dashed outline of the tile itself.
   *
   * The first version drew four brackets converging on the middle, which came
   * out as a bowtie: at thirty-two pixels wide the arms met before they read as
   * corners. The tile's own diamond is the shape the eye already knows on this
   * grid, so a dashed version of it says "this square" with no ambiguity at all,
   * and a row of them says "this line".
   */
  for (let x = 2; x < TILE_W - 2; x++) {
    const t = Math.abs(x - cx) / cx;
    const dy = Math.round((1 - t) * (TILE_H / 2 - 2));
    if (((x >> 1) & 1) === 0) continue;
    px.px(x, cy - dy, colour, alpha);
    px.px(x, cy + dy, colour, alpha);
  }
  // The four corner points solid, so the diamond has hard vertices even when
  // the dashes fall in an unlucky place.
  for (const [ox, oy] of [[-cx + 2, 0], [cx - 2, 0], [0, -cy + 2], [0, cy - 2]] as const) {
    px.px(cx + ox, cy + oy, colour, 255);
    px.px(cx + ox, cy + oy + 1, colour, 160);
  }

  // A dithered wash inside it, so the band reads as an area and not an outline.
  for (let y = 3; y < TILE_H - 3; y++) {
    for (let x = 4; x < TILE_W - 4; x++) {
      const inside = Math.abs(x - cx) / (TILE_W / 2) + Math.abs(y - cy) / (TILE_H / 2);
      if (inside > 0.86) continue;
      if (bayer(x, y, 4) > 0.24) continue;
      px.px(x, y, accent, Math.round(alpha * 0.4));
    }
  }
  return px;
}

/**
 * One repeating band of the harvest drill.
 *
 * A helix rather than a straight column, because the drill has to read as
 * *turning* — the frame advances the phase of the twist, so a tiled column of
 * these appears to screw itself into the ground. The one place in this file
 * where the geometry animates rather than the palette, and it is worth the six
 * frames: a drill that only cycles its colours reads as another beam.
 */
export function drawDrillBand(frame: number, accent: number): PixelCanvas {
  const px = new PixelCanvas(DRILL_W, BEAM_TILE_H);
  const half = DRILL_W / 2;
  const phase = (frame / DRILL_FRAMES) * Math.PI * 2;
  for (let y = 0; y < BEAM_TILE_H; y++) {
    /*
     * One helix, not two.
     *
     * The first pass drew a rib and its mirror at equal brightness, which
     * crossed twice per turn and came out as a chain-link braid rather than a
     * screw. A real thread shows its near side bright and its far side dim, and
     * the eye reads the pair as one ribbon wrapping a shaft — which is the whole
     * illusion. Rendered it out and looked at it, which is how this was caught.
     */
    const turn = phase + (y / BEAM_TILE_H) * Math.PI * 2;
    const near = Math.sin(turn);
    const far = Math.sin(turn + Math.PI);
    for (let x = 0; x < DRILL_W; x++) {
      const at = (x - half) / half;
      const edge = Math.abs(at);
      if (edge > 0.95) continue;

      // The shaft: dim, sparse, and left mostly empty so the thread reads.
      if (edge < 0.8 && bayer(x, y, 8) < 0.28) {
        px.px(x, y, edge < 0.25 ? accent : shade(accent, 0.5),
          edge < 0.25 ? 150 : 95);
      }
      // The far side of the thread, behind the shaft.
      if (Math.abs(at - far * 0.78) < 0.13) px.px(x, y, shade(accent, 0.5), 170);
      // The near side, bright and a pixel taller, so it sits in front.
      if (Math.abs(at - near * 0.78) < 0.17) {
        px.px(x, y, 0xffffff, 245);
        px.px(x, y + 1, Capital.beamCore, 190);
      }
    }
  }
  return px;
}

/**
 * The pit under the drill, throwing rock upward.
 *
 * Debris spiralling *up* the beam is the whole reason the drill reads as
 * harvesting rather than as burning: material is being taken, not destroyed.
 */
export function drawDrillMouth(frame: number, rng: RNG, accent: number): PixelCanvas {
  const w = 96;
  const h = 64;
  const px = new PixelCanvas(w, h);
  const cx = w / 2;
  const cy = h - 18;
  px.fillEllipse(cx, cy, 34, 15, 0x0a0806, 235);
  px.fillEllipse(cx, cy - 1, 24, 10, 0x1c1610, 240);
  px.fillEllipse(cx, cy - 2, 13, 6, accent, 90);
  // Rock and dust climbing the column, phase-shifted per frame.
  for (let i = 0; i < 30; i++) {
    const a = rng.next() * Math.PI * 2 + frame * 0.7;
    const climb = ((i / 30) + frame / 6) % 1;
    const r = 20 * (1 - climb * 0.7);
    const x = cx + Math.cos(a) * r;
    const y = cy - climb * (h - 22) - Math.sin(a) * r * 0.35;
    px.px(x, y, rng.bool(0.35) ? accent : 0x5a4a33, 220);
    if (rng.bool(0.4)) px.px(x + 1, y, 0x3a2f22, 180);
  }
  return px;
}

/**
 * The tractor beam's cone, from emitter to victim.
 *
 * Baked at a fixed height and scaled, unlike the columns — a cone's width
 * depends on its length, so a tiled band cannot express it. Vertical scaling
 * stretches the dither slightly; at the sizes this is drawn it is invisible, and
 * the alternative is a texture per possible altitude.
 *
 * @param open 0 as the emitter lights, 1 at full grip.
 */
export function drawTractorCone(
  height: number, open: number, frame: number, accent: number,
): PixelCanvas {
  const w = 84;
  const px = new PixelCanvas(w, height);
  const cx = w / 2;
  const ramp = [accent, shade(accent, 0.78), shade(accent, 0.55), shade(accent, 0.34)];
  for (let y = 0; y < height; y++) {
    const t = y / height;
    // Narrow at the emitter, wide at the ground: it is a beam holding something
    // up, and the thing it is holding is at the bottom.
    const half = (4 + t * 34) * open;
    for (let dx = -half; dx <= half; dx++) {
      const edge = Math.abs(dx) / Math.max(1, half);
      if (edge > 0.55 && (1 - edge) / 0.45 < bayer(cx + dx, y, 8)) continue;
      /*
       * Rings travelling *down* the cone. The direction matters: rings running
       * up read as something being lifted, rings running down read as a beam
       * being projected, and this is the second one — the lifting is done by
       * the thing at the bottom rising, which the audience can already see.
       */
      const ring = ((y + frame * 3) % 14) < 3;
      const band = Math.min(ramp.length - 1, Math.floor(edge * ramp.length));
      px.px(cx + dx, y, ring ? 0xffffff : ramp[band], ring ? 230 : 170);
    }
  }
  return px;
}

/**
 * The shield taking a hit: a hexagonal ripple, expanding.
 *
 * Hexes because a shield in this idiom is a mesh, and because a hex grid is the
 * one pattern that reads as a *surface* rather than as a ring drawn on the air.
 * Ordered dither on the falloff, so it breaks up into cells rather than fading.
 */
export function drawShieldRipple(frame: number, accent: number): PixelCanvas {
  const px = new PixelCanvas(RIPPLE_W, RIPPLE_H);
  const cx = RIPPLE_W / 2;
  const cy = RIPPLE_H / 2;
  const t = frame / (RIPPLE_FRAMES - 1);
  const radius = 12 + t * 34;
  const fade = 1 - t;
  const cell = 7;
  for (let y = 0; y < RIPPLE_H; y++) {
    for (let x = 0; x < RIPPLE_W; x++) {
      const dx = (x - cx) / 1.7;
      const dy = y - cy;
      const d = Math.hypot(dx, dy);
      if (Math.abs(d - radius * 0.6) > 5) continue;
      // The hex lattice: distance to the nearest cell edge, cheaply.
      const hx = Math.abs(((x / cell) % 2) - 1);
      const hy = Math.abs(((y / (cell * 0.86)) % 2) - 1);
      if (hx > 0.62 && hy > 0.62) continue;
      if (fade < bayer(x, y, 4) * 0.9) continue;
      px.px(x, y, d < radius * 0.6 ? 0xffffff : accent,
        Math.round(60 + fade * 190));
    }
  }
  return px;
}

/**
 * The shadow the hull drags over the ground.
 *
 * Cosmetic and structurally incapable of being anything else — it is a sprite on
 * the shadow layer, so nothing can query it, stand in it or be hidden by it.
 * Dithered rather than translucent so it darkens the terrain in the era's idiom:
 * a checker of dark pixels over whatever is underneath, which is how a machine
 * with no alpha blending cast a shadow.
 */
export function drawHullShadow(w: number, h: number): PixelCanvas {
  const px = new PixelCanvas(w, h);
  const cx = w / 2;
  const cy = h / 2;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const nx = (x - cx) / (w / 2);
      const ny = (y - cy) / (h / 2);
      const d = Math.hypot(nx, ny);
      if (d > 1) continue;
      // Solid in the middle, dithering out at the edge. Two thresholds rather
      // than a ramp: more steps would be a gradient wearing a costume.
      const density = d < 0.55 ? 0.85 : d < 0.82 ? 0.5 : 0.22;
      if (bayer(x, y, 4) > density) continue;
      px.px(x, y, 0x000000, d < 0.55 ? 150 : 120);
    }
  }
  return px;
}

/** How wide and tall the wreck is drawn, in world pixels. */
export const DERELICT_W = 300;
export const DERELICT_H = 170;

/**
 * What is left where a capital ship came down.
 *
 * ## The first version was two grey slabs, and this is why
 *
 * It was drawn in *profile* — the same side-on view the flying hull uses — and
 * then put on the ground. A side-on hull lying on an isometric floor reads as a
 * wall standing up, which is exactly what it looked like: two flat-topped grey
 * panels with no ship anywhere in them. Rendering it out and looking at it is
 * the only reason that was caught, and it is the same failure the flying ship's
 * brief named first: a long rectangle reads as nothing.
 *
 * So this one is drawn in the **ground plane**. Every point is placed in ship
 * coordinates — `u` along the keel, `v` across it — and projected the way the
 * map projects a tile: `x = (u - v)`, `y = (u + v) / 2`. The deck faces the
 * camera, the hull is foreshortened along its length exactly as the terrain is,
 * and it lies in the same space as the men walking past it.
 *
 * ## Grey, and grey on purpose
 *
 * The flying hull carries its team in its lights and its painted band. A wreck
 * has neither: no power, no crew, nothing lit. Stripping the colour out is the
 * statement — a dead ship stops belonging to anybody — and it also stops the
 * audience reading a coloured hulk in the middle of the map as a unit that is
 * about to do something.
 *
 * ## What has to survive being blacked out
 *
 * Three things, and they are the three the flying ship was recognised by: the
 * **bow wedge**, the **break** amidships with the spine collapsed into it, and
 * the **engine block** lying apart from the rest with its nozzles pointing the
 * wrong way. Plus the habitat ring, snapped and half-buried, which is the only
 * curve in the whole picture and the fastest thing to recognise at any zoom.
 */
export function drawDerelict(rng: RNG): PixelCanvas {
  const px = new PixelCanvas(DERELICT_W, DERELICT_H);
  const rand = (): number => rng.next();
  /** Dead grey: the hull's own values with the light taken out of them. */
  const V = [0x14171b, 0x23282f, 0x353c45, 0x49515c, 0x5d6672];
  /** Where the keel starts on the canvas, and how the ground plane maps. */
  const OX = 74;
  const OY = 34;

  /** Ship space to canvas: the same projection the terrain uses, 2:1. */
  const at = (u: number, v: number, lift = 0): { x: number; y: number } => ({
    x: Math.round(OX + (u - v) * 0.86),
    y: Math.round(OY + (u + v) * 0.43 - lift),
  });

  /** Half-width of the hull across the keel, at a point along it. */
  const beam = (u: number): number => {
    if (u < 10) return 0;
    if (u < 46) return 4 + ((u - 10) / 36) * 20;        // bow wedge
    if (u < 104) return 24;                              // amidships slab
    if (u < 124) return 24 - ((u - 104) / 20) * 13;      // the waist
    if (u < 132) return 11;                              // the break
    if (u < 150) return 11 + ((u - 132) / 18) * 15;      // engine block
    if (u < 176) return 26;
    return 0;
  };
  /** How far the section stands off the ground, in canvas pixels. */
  const stand = (u: number): number => (u < 46 ? 5 + u * 0.13 : u < 124 ? 11 : 15);

  /*
   * The furrow, first and underneath.
   *
   * Two hundred pixels of ploughed earth running back along the line it came
   * in on. Without it the hull reads as having been parked; with it, the ground
   * shows the last four seconds of the ship's life.
   */
  for (let u = -84; u < 190; u++) {
    const spread = 8 + Math.max(0, (u + 84) / 274) * 22;
    for (let v = -spread; v <= spread; v++) {
      const edge = Math.abs(v) / spread;
      const p = at(u, v);
      if (edge > 0.55 && (1 - edge) / 0.45 < bayer(p.x, p.y, 4)) continue;
      px.px(p.x, p.y, edge > 0.78 ? 0x3c3124 : 0x1e1710, 215);
    }
  }
  px.speckle(4, 30, DERELICT_W - 8, DERELICT_H - 40, 0x2c2219, 0.09, rand, 160);

  /**
   * One section of hull lying on the ground.
   *
   * The deck first, shaded across the beam so the surface curves, then a skirt
   * dropped from the near edge to the dirt so the section has thickness. The
   * skirt is what stops it reading as a decal painted on the map.
   */
  const section = (from: number, to: number, roll: number, lit: number): void => {
    for (let u = from; u < to; u++) {
      const half = beam(u);
      if (half <= 0) continue;
      const lift = stand(u);
      for (let v = -half; v <= half; v++) {
        const across = v / half;
        /*
         * Lit across the beam rather than along it. The section is *rolled*, so
         * one flank catches the light and the other is in shadow, and the roll
         * differs between the two pieces — which is most of what says they broke
         * apart rather than settled together.
         */
        const face = across + roll;
        const shade = face < -0.55 ? 4 : face < -0.1 ? 3 : face < 0.45 ? 2 : 1;
        const p = at(u, v, lift);
        px.px(p.x, p.y, V[Math.min(4, Math.max(0, shade + lit))]);
      }
      // The skirt: the near flank dropping to the ground.
      const near = at(u, half, lift);
      for (let d = 1; d <= lift + 2; d++) {
        px.px(near.x, near.y + d, V[d > lift - 2 ? 0 : 1]);
      }
      // Plating seams across the deck, every eleventh frame.
      if (u % 11 === 0) {
        for (let v = -half; v <= half; v++) {
          const p = at(u, v, lift);
          px.px(p.x, p.y, V[0], 95);
        }
      }
    }
  };

  /*
   * Where it broke and how far each piece rolled, varied per wreck.
   *
   * Three baked variants that differed only in their scattered plating looked
   * like three copies of one drawing, which is what a fleet dying would look
   * like on the map. Rolling the two sections by different amounts changes which
   * flank catches the light on each, and moving the break moves the gap — so two
   * graves side by side read as two ships rather than one stamp used twice.
   */
  const rollBow = -0.25 + rng.range(-0.2, 0.2);
  const rollStern = 0.35 + rng.range(-0.22, 0.22);
  const broke = 122 + rng.int(-7, 7);

  // 1. Bow and amidships, rolled to port and buried at the front.
  section(10, broke, rollBow, 0);
  // 2. The engine block, further back and rolled the other way.
  section(broke + 12, 178, rollStern, -1);

  /*
   * The break.
   *
   * Exposed frame members and nothing else — this is where the ship came apart,
   * so it is the one place with no plating left at all. Drawn as ribs of
   * different lengths leaning at different angles, because a tidy row of them
   * would read as a fence.
   */
  for (let i = 0; i < 20; i++) {
    const u = broke - 4 + rng.range(0, 18);
    const v = rng.range(-14, 14);
    const len = rng.int(5, 14);
    const lean = rng.range(-0.9, 0.9);
    for (let n = 0; n < len; n++) {
      const p = at(u + n * 0.6, v + n * lean, 6 + n * 0.5);
      px.px(p.x, p.y, V[rng.bool(0.35) ? 4 : 1], 240);
    }
  }

  /*
   * The habitat ring, snapped and half-buried.
   *
   * The only curve in the picture, and the single fastest thing to recognise:
   * it was the one round element on a hull of hard blocks when the ship was
   * flying, and it is the one round element in the wreckage. Broken, so the arc
   * stops — a complete ring lying on the ground would look landed rather than
   * fallen.
   */
  const ringU = broke + 6;
  for (let a = -1.15; a < 1.9; a += 0.012) {
    const ru = ringU + Math.cos(a) * 30;
    const rv = Math.sin(a) * 30;
    for (let t = 0; t < 4; t++) {
      const p = at(ru + Math.cos(a) * t * 0.5, rv + Math.sin(a) * t * 0.5, 4 - t);
      px.px(p.x, p.y, V[t === 0 ? 4 : t < 3 ? 2 : 1], 245);
    }
  }

  /*
   * The nozzle cluster, pointing the wrong way.
   *
   * Five dark holes in a row on the end of the engine block. At this size they
   * are the only detail on the stern that carries, and they are what says which
   * end of the wreck used to be the back.
   */
  for (let i = 0; i < 5; i++) {
    const p = at(176, -18 + i * 9, 15);
    px.fillEllipse(p.x, p.y, 5, 3, V[0]);
    px.fillEllipse(p.x, p.y - 1, 3, 2, 0x0a0c0e);
  }
  // Radiator fins on the block's spine, bent out of line.
  for (let i = 0; i < 6; i++) {
    const p = at(142 + i * 6, -10 + Math.sin(i * 1.9) * 5, 15);
    px.fillRect(p.x, p.y - 7, 2, 8, V[2]);
    px.px(p.x, p.y - 7, V[4], 200);
  }

  /*
   * The bow's hazard striping, and the hull number.
   *
   * The two markings that were painted rather than lit, so they are the two that
   * survive the power going out. They are the ship's identity papers: without
   * them a wreck this abstract could be any large grey thing.
   */
  for (let i = 0; i < 22; i++) {
    const p = at(16 + i * 0.7, -9 + i * 0.8, stand(16));
    if ((i >> 1) % 2 === 0) {
      px.px(p.x, p.y, 0x6d5c2c, 215);
      px.px(p.x, p.y + 1, 0x6d5c2c, 215);
    }
  }
  for (let i = 0; i < 3; i++) {
    const p = at(62 + i * 9, -4, stand(62));
    px.fillRect(p.x, p.y - 4, 5, 8, V[4], 190);
    px.fillRect(p.x + 1, p.y - 2, 3, 4, V[1], 190);
  }

  // Loose plating thrown clear, on both sides of the furrow.
  for (let i = 0; i < 26; i++) {
    const p = at(rng.range(-30, 190), rng.range(-46, 46));
    px.fillRect(p.x, p.y, rng.int(3, 8), rng.int(1, 3), V[rng.int(1, 3)], 235);
  }

  /*
   * A few embers, and no fire.
   *
   * The wreck is permanent and fire is not: something still burning eleven
   * minutes later reads as a bug. Scorching and a handful of dull red points in
   * the deepest recesses say "recently" without committing to "still".
   */
  for (let i = 0; i < 11; i++) {
    const p = at(rng.range(10, 176), rng.range(-20, 20), 8);
    px.px(p.x, p.y, 0x8a3410, 200);
  }

  px.outline(Colors.outline, 215);
  return px;
}

/**
 * A piece of the hull, falling.
 *
 * Shed as the ship takes damage and left burning on the ground. Small, hard, and
 * unmistakably *plating* rather than rubble: a flat panel with a lit edge and a
 * ragged tear along one side.
 */
export function drawHullDebris(variant: number, rng: RNG): PixelCanvas {
  const w = 22;
  const h = 16;
  const px = new PixelCanvas(w, h);
  const long = 10 + variant * 3;
  px.fillRect(3, 6, long, 5, 0x47505a);
  px.line(3, 6, 3 + long - 1, 6, 0x8e99a4, 220);
  px.line(3, 10, 3 + long - 1, 10, 0x262c34, 230);
  // The torn edge, and a bent rib hanging off it.
  for (let i = 0; i < 6; i++) {
    px.px(3 + long + rng.int(0, 2), 6 + rng.int(0, 4), 0x7c8792, 220);
  }
  px.line(3 + long - 3, 11, 3 + long + 2, 14, 0x47505a, 235);
  px.px(5, 8, Capital.fire, 200);
  px.outline(Colors.outline, 220);
  return px;
}
