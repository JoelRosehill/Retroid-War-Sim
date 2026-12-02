/**
 * The light going out across the whole map, and a hull too big to frame.
 *
 * This is what 10,000 coins actually buys. Not more damage — the biggest thing
 * anyone has seen in this game: a shadow with a hard edge sweeping the entire
 * battlefield, and a surface crossing overhead whose edges never fit on screen.
 * Everyone watching sees it regardless of where the camera happens to be
 * pointed, which is the one thing no other tier in the table can claim.
 *
 * ## Why it is drawn in world space
 *
 * The obvious implementation is a screen-space overlay. It is wrong here: the
 * broadcast renders the world twice into two bands — see `SplitScreen` — so a
 * screen-space darkening would need to know about viewports, and the shadow's
 * edge would sit at a different place on the terrain in each half. Drawn into
 * the world's own container it is simply part of the scene, and every view that
 * renders the world gets the same shadow over the same tiles for nothing.
 *
 * ## Why it cannot affect the war
 *
 * It reads {@link SetPieceDirector.eclipse} and writes pixels. There is no path
 * from here into accuracy, vision, stealth or detection, because this file
 * imports nothing that computes any of them and nothing imports this. The
 * promise that the eclipse is cosmetic is kept by the shape of the dependency
 * graph rather than by remembering not to.
 *
 * ## Photosensitivity
 *
 * The level is ramped by the director over a second at each end and the global
 * lock forbids overlapping crossings, so this can never strobe. Nothing here
 * introduces motion faster than that ramp.
 */
import { Container, Graphics } from 'pixi.js';
import { ELEV_STEP } from '../core/Config';
import { gridToScreen } from '../iso/Iso';
import type { World } from '../systems/World';

/** The dark the map falls to. Deliberately blue-black, not neutral grey. */
const ECLIPSE_SHADOW = 0x0e1116;

/** The faction's palette, shared with the saucer. Same army, same ship. */
const HULL_PEWTER = 0x9aa4ae;
const HULL_DARK = 0x4a5158;
const RIM_VIOLET = 0xb07cff;
const BAY_GLOW = 0xdfffe6;

/**
 * How far above the terrain the hull sits, in elevation units.
 *
 * Well above the aircraft ceiling, so nothing shares its layer — but not so far
 * that it leaves the frame entirely. An earlier value put it three screens up:
 * technically enormous, and invisible, which is the one thing it must not be.
 */
const HULL_ALTITUDE = 34;

/** Bays along the hull, matching the three the director opens. */
const BAY_POSITIONS = [-0.22, 0, 0.22] as const;

export class Eclipse {
  readonly container = new Container();

  private readonly shade = new Graphics();
  private readonly hull = new Graphics();
  private clock = 0;

  constructor(private readonly world: World) {
    this.container.eventMode = 'none';
    this.container.addChild(this.shade, this.hull);
  }

  update(dt: number): void {
    this.clock += dt;
    const run = this.world.setPiece;
    this.shade.clear();
    this.hull.clear();

    if (!run || run.eclipse <= 0.001) {
      this.container.visible = false;
      return;
    }
    this.container.visible = true;

    const size = this.world.map.size;
    /*
     * The map's four corners in screen space. An isometric map is a diamond,
     * so the shadow is drawn as that diamond rather than as a rectangle — a
     * rectangle would darken a large area of nothing beyond the edges and give
     * the effect a visible frame it should not have.
     */
    const north = gridToScreen(0, 0, 0);
    const east = gridToScreen(size, 0, 0);
    const south = gridToScreen(size, size, 0);
    const west = gridToScreen(0, size, 0);

    /*
     * Only the ground the shadow has actually reached.
     *
     * This is the whole effect and the first version got it wrong: it darkened
     * the entire map at once and moved a line across the top, which reads as
     * the renderer dimming with a stripe on it. What sells the scale is that
     * one part of the battlefield is in shadow and the rest is not, with a hard
     * boundary travelling between them — so the shape drawn here is the *swept
     * portion* of the map diamond, growing from one face to the opposite one.
     */
    const front = Math.max(0, Math.min(1, run.phase));
    const leadStart = {
      x: north.x + (west.x - north.x) * front,
      y: north.y + (west.y - north.y) * front,
    };
    const leadEnd = {
      x: east.x + (south.x - east.x) * front,
      y: east.y + (south.y - east.y) * front,
    };
    this.shade
      .poly([
        north.x, north.y, east.x, east.y,
        leadEnd.x, leadEnd.y, leadStart.x, leadStart.y,
      ])
      .fill({ color: ECLIPSE_SHADOW, alpha: run.eclipse });

    /*
     * The leading edge, drawn as a bright seam.
     *
     * Without it the boundary is a change of alpha, which at broadcast bitrates
     * smears into nothing. The seam is what survives compression.
     */
    if (front > 0 && front < 1) {
      this.shade.moveTo(leadStart.x, leadStart.y).lineTo(leadEnd.x, leadEnd.y)
        .stroke({ color: RIM_VIOLET, width: 3, alpha: 0.4 * (run.eclipse / 0.62) });
    }

    this.drawHull(run.phase, run.baysOpened, north, south);
  }

  /**
   * The hull: a surface, not a ship.
   *
   * Deliberately drawn wider than the map and clipped by the screen at every
   * zoom the broadcast uses, so the audience never sees an edge. A silhouette
   * with visible ends is a big aircraft; a surface with no ends is something
   * the frame cannot contain, and only one of those is worth 10,000 coins.
   */
  private drawHull(
    phase: number,
    baysOpened: number,
    north: { x: number; y: number }, south: { x: number; y: number },
  ): void {
    const span = south.y - north.y;
    // Crossing along the same axis the shadow sweeps, a little ahead of it so
    // the shadow reads as cast by the hull rather than as attached to it.
    const lead = Math.min(1, phase + 0.06);
    const cy = north.y + span * lead - HULL_ALTITUDE * ELEV_STEP;
    const cx = (north.x + south.x) / 2;

    /*
     * Wide enough never to show an end, shallow enough to still be a sky.
     *
     * The first version was a third of the map deep and opaque, which is what
     * "too large to frame" gets you if you take it in both axes at once: a grey
     * wall across the battlefield with the war hidden behind it. The *width* is
     * what must not fit — an edge is what makes something a ship rather than a
     * ceiling — and the depth is a band that passes over.
     */
    const halfWidth = span * 1.5;
    const halfDepth = span * 0.055;

    // Underside first, so the lit rim reads as an edge rather than an outline.
    this.hull.ellipse(cx, cy, halfWidth, halfDepth)
      .fill({ color: HULL_DARK, alpha: 0.97 });
    this.hull.ellipse(cx, cy - halfDepth * 0.3, halfWidth * 0.96, halfDepth * 0.66)
      .fill({ color: HULL_PEWTER, alpha: 0.95 });

    /*
     * Structural detail: a few long ribs. Enough that the surface reads as
     * built rather than as a shape, and few enough that it never becomes a
     * thing whose parts anybody could count.
     */
    for (let i = -5; i <= 5; i++) {
      const x = cx + (i / 5.5) * halfWidth * 0.92;
      this.hull.moveTo(x, cy - halfDepth * 0.7).lineTo(x, cy + halfDepth * 0.7)
        .stroke({ color: HULL_DARK, width: 2, alpha: 0.45 });
    }

    // Rotating rim lights, the same tell the saucer carries.
    const lights = 22;
    for (let i = 0; i < lights; i++) {
      const t = ((i / lights) + this.clock * 0.05) % 1;
      const x = cx - halfWidth + t * halfWidth * 2;
      this.hull.rect(x - 2, cy + halfDepth * 0.86, 4, 3)
        .fill({ color: RIM_VIOLET, alpha: 0.8 });
    }

    /*
     * The bays: white-green light flooding *downward* out of the hull.
     *
     * Drawn only for doors the director has actually opened, so the visual and
     * the counter cannot disagree about how many craft have left.
     */
    for (let bay = 0; bay < Math.min(baysOpened, BAY_POSITIONS.length); bay++) {
      const x = cx + BAY_POSITIONS[bay] * halfWidth;
      // Sized off the hull's depth rather than its width, which is enormous —
      // scaling a door by the width of the ship gave doors the size of a base.
      const doorW = halfDepth * 1.1;
      this.hull.ellipse(x, cy + halfDepth * 0.55, doorW, halfDepth * 0.42)
        .fill({ color: BAY_GLOW, alpha: 0.92 });
      // The shaft of light under it, spreading and fading as it falls.
      const drop = HULL_ALTITUDE * ELEV_STEP * 0.8;
      this.hull.poly([
        x - doorW * 0.8, cy + halfDepth * 0.55,
        x + doorW * 0.8, cy + halfDepth * 0.55,
        x + doorW * 1.7, cy + halfDepth * 0.55 + drop,
        x - doorW * 1.7, cy + halfDepth * 0.55 + drop,
      ]).fill({ color: BAY_GLOW, alpha: 0.1 });
    }
  }
}
