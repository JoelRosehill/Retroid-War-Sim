/**
 * Drawing for the beam system. State lives in `Beams`; this only looks at it.
 *
 * ## Why the split
 *
 * Everything that can be wrong about a beam — detaching from its ship, pointing
 * at a corpse, outliving its owner, two of them on one target — is a question
 * about state, and none of it is visible in a screenshot until it is badly
 * wrong. So the state is testable without a renderer, and this file is a pure
 * function of it: it reads `BeamSystem.active` each frame and draws exactly
 * what is there. It holds no beam of its own and remembers nothing between
 * frames except the scroll phase.
 *
 * ## The two beams look nothing alike, on purpose
 *
 * The attack laser is a line: thin, hot, green-cored, and it snaps. The tractor
 * is a *column* — several tiles across at the ground, built from stacked bands
 * that scroll upward. The upward scroll is the whole trick. A column of light
 * with a downward scroll is a spotlight shining on somebody; the same column
 * scrolling up is something being pulled in, and the difference costs one sign.
 */
import { Container, Graphics } from 'pixi.js';
import { gridToScreen } from '../iso/Iso';
import type { Beam } from '../systems/Beams';

/**
 * Bands in a tractor column.
 *
 * Ten rather than fourteen, and each one mostly a rim rather than a fill. The
 * first version stacked fourteen filled ellipses two and a half tiles wide over
 * a rise of three tiles — so they overlapped almost completely and summed to a
 * solid white blob with the saucer perched on top of it. A column has to be
 * something you can see *through*, or the thing being lifted is invisible
 * inside it and the whole effect is a cloud.
 */
const BANDS = 10;
/** Tiles a second the bands travel up the column. */
const SCROLL = 2.6;
/** Isometric squash: a circle on the ground is this much shorter than it is wide. */
const ISO_SQUASH = 0.5;

const LASER_CORE = 0xdfffe6;
const LASER_EDGE = 0x57e86b;
const TRACTOR_CORE = 0xdfffe6;
const TRACTOR_EDGE = 0x9be8ff;
/** The medic's gold, the same one its helmet and the revive burst use. */
const MEND_GOLD = 0xf2c14e;
const MEND_WARM = 0xfff6dc;

export class BeamView {
  readonly container = new Container();
  private readonly graphics = new Graphics();
  /** Scroll phase, in tiles. Advances on render time, not simulation time. */
  private phase = 0;
  private reduced = false;

  constructor() {
    this.container.addChild(this.graphics);
    this.container.eventMode = 'none';
  }

  setReducedMotion(reduced: boolean): void { this.reduced = reduced; }

  /**
   * Draw every live beam, back to front.
   *
   * Sorted here rather than by a container's own z-index because a beam is not
   * an entity in the depth sorter and does not want to be: it is a light drawn
   * over the world, and the only ordering that matters is between beams.
   */
  render(beams: readonly Beam[], dt: number): void {
    this.phase = (this.phase + (this.reduced ? 0 : SCROLL * dt)) % 1;
    this.graphics.clear();
    if (beams.length === 0) return;

    const order = [...beams].sort((a, b) => a.depth - b.depth);
    for (const beam of order) {
      if (beam.strength <= 0.001) continue;
      if (beam.spec.kind === 'tractor') this.column(beam);
      else if (beam.spec.kind === 'mend') this.mend(beam);
      else this.lance(beam);
    }
  }

  /** The attack laser: a hot line with a pale core. */
  private lance(beam: Beam): void {
    const from = gridToScreen(beam.ox, beam.oy, beam.oz);
    const to = gridToScreen(beam.tx, beam.ty, beam.tz);
    const alpha = beam.strength;
    const width = Math.max(1, beam.spec.width * 6);

    this.graphics.moveTo(from.x, from.y).lineTo(to.x, to.y)
      .stroke({ color: LASER_EDGE, width: width + 4, alpha: 0.28 * alpha });
    this.graphics.moveTo(from.x, from.y).lineTo(to.x, to.y)
      .stroke({ color: LASER_EDGE, width, alpha: 0.9 * alpha });
    this.graphics.moveTo(from.x, from.y).lineTo(to.x, to.y)
      .stroke({ color: LASER_CORE, width: Math.max(1, width - 3), alpha });

    // The burn where it lands, so the shot has a place as well as a direction.
    this.graphics.ellipse(to.x, to.y, 7 * alpha, 7 * alpha * ISO_SQUASH)
      .fill({ color: LASER_CORE, alpha: 0.75 * alpha });
  }

  /**
   * The mend beam: a thin gold line with a pulse running *toward* the patient.
   *
   * The direction is the whole difference between this and every other beam in
   * the game. A tractor's bands climb toward the ship because it is taking
   * something; this one's pulse travels away from the medic because it is
   * giving something. Nobody has to be told that — it is simply what the shape
   * of the motion says.
   */
  private mend(beam: Beam): void {
    const from = gridToScreen(beam.ox, beam.oy, beam.oz + 0.4);
    const to = gridToScreen(beam.tx, beam.ty, beam.tz + 0.3);
    const alpha = beam.strength;

    this.graphics.moveTo(from.x, from.y).lineTo(to.x, to.y)
      .stroke({ color: MEND_GOLD, width: 4, alpha: 0.25 * alpha });
    this.graphics.moveTo(from.x, from.y).lineTo(to.x, to.y)
      .stroke({ color: MEND_WARM, width: 1.5, alpha: 0.95 * alpha });

    // Three pulses travelling medic to patient, evenly spaced along the line.
    for (let i = 0; i < 3; i++) {
      const t = ((this.phase * 1.6) + i / 3) % 1;
      const x = from.x + (to.x - from.x) * t;
      const y = from.y + (to.y - from.y) * t;
      this.graphics.circle(x, y, 2.6)
        .fill({ color: MEND_WARM, alpha: (1 - t * 0.5) * alpha });
    }

    /*
     * A cross at the patient, which is the one place a symbol is worth drawing.
     *
     * Two rectangles rather than a texture: at this size a cross is six pixels
     * and a sprite for it would be a sprite for six pixels.
     */
    this.graphics
      .rect(to.x - 1, to.y - 7, 2, 8).fill({ color: MEND_WARM, alpha: 0.9 * alpha })
      .rect(to.x - 4, to.y - 4, 8, 2).fill({ color: MEND_WARM, alpha: 0.9 * alpha });
  }

  /**
   * The tractor column: stacked bands from a wide base to the aperture.
   *
   * Built bottom-up in world space so the bands sit on the ground plane and
   * narrow toward the ship, which is what gives the column its taper. Each band
   * is an isometric circle — a squashed ellipse — because a column standing on
   * this projection is an ellipse where it meets the ground, and drawing it as
   * a rectangle is what makes a beam look like it was pasted on.
   */
  private column(beam: Beam): void {
    const alpha = beam.strength;
    const baseR = beam.spec.width;
    const topR = baseR * 0.34;
    const groundZ = beam.tz;
    const topZ = beam.oz;
    const rise = Math.max(0.5, topZ - groundZ);

    // The lit ground under the column, drawn first so the bands sit over it.
    const ground = gridToScreen(beam.tx, beam.ty, groundZ);
    this.graphics
      .ellipse(ground.x, ground.y, baseR * 32 * 1.15, baseR * 32 * ISO_SQUASH * 1.15)
      .fill({ color: TRACTOR_EDGE, alpha: 0.12 * alpha });
    this.graphics
      .ellipse(ground.x, ground.y, baseR * 32 * 0.7, baseR * 32 * ISO_SQUASH * 0.7)
      .fill({ color: TRACTOR_CORE, alpha: 0.16 * alpha });
    // And the two walls of the column, so it has edges rather than just volume.
    const topScreen = gridToScreen(beam.ox, beam.oy, topZ);
    for (const side of [-1, 1]) {
      this.graphics
        .moveTo(ground.x + side * baseR * 32, ground.y)
        .lineTo(topScreen.x + side * topR * 32, topScreen.y)
        .stroke({ color: TRACTOR_CORE, width: 2, alpha: 0.5 * alpha });
    }

    for (let i = 0; i < BANDS; i++) {
      /*
       * The scroll is applied to the band's position along the column, not to a
       * texture offset, and it moves *up*: `t` is the share of the way from the
       * ground to the ship, and adding the phase then wrapping means every band
       * climbs and a new one appears at the base. That is the sucking-in read.
       */
      const t = ((i / BANDS) + this.phase) % 1;
      const z = groundZ + rise * t;
      const r = baseR + (topR - baseR) * t;
      // Bands fade as they climb, so the column reads as brightest where the
      // thing being lifted still is.
      const band = alpha * (0.62 - t * 0.34);
      /*
       * Leaned toward the ship as it rises.
       *
       * A saucer is never exactly over its target — it stoops to somewhere
       * near — so a column drawn straight up from the ground misses the
       * aperture by a tile or two and reads as two separate effects. Sliding
       * each band along the ground offset as it climbs makes the column lean,
       * which is both correct and better looking than a vertical pipe.
       */
      const drift = gridToScreen(
        beam.tx + (beam.ox - beam.tx) * t,
        beam.ty + (beam.oy - beam.ty) * t,
        z,
      );

      /*
       * A ring, not a disc.
       *
       * The band is drawn as a stroked ellipse with only a whisper of fill
       * behind it, so ten of them stacked read as ribs travelling up a column
       * instead of summing to an opaque cylinder. The alpha is a tenth of what
       * it was; at these radii — two and a half tiles is a hundred and fifty
       * pixels across — anything more is a wall.
       */
      this.graphics
        .ellipse(drift.x, drift.y, r * 32, r * 32 * ISO_SQUASH)
        .fill({ color: TRACTOR_EDGE, alpha: band * 0.12 });
      this.graphics
        .ellipse(drift.x, drift.y, r * 32, r * 32 * ISO_SQUASH)
        .stroke({ color: TRACTOR_CORE, width: 2, alpha: band * 0.9 });
    }

    // The mouth, so the column plainly comes out of the ship rather than
    // starting in the air underneath it.
    this.graphics
      .ellipse(topScreen.x, topScreen.y, topR * 32 * 1.2, topR * 32 * ISO_SQUASH * 1.2)
      .fill({ color: TRACTOR_CORE, alpha: 0.5 * alpha });
  }
}
