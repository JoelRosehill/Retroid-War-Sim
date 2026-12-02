/**
 * A circle drawn on the ground, and five seconds of everyone reading it.
 *
 * This is the product of the NUKE tier — more than the flash is. What 25,999
 * coins buys is five seconds where the whole broadcast is looking at ground
 * somebody chose to erase, and the only way that works is if the footprint is
 * drawn *exactly*: the real seven-tile splash, no larger, so a viewer can see
 * who was one tile outside it and lived.
 *
 * ## Cosmetic, and it has to stay that way
 *
 * Nothing here changes targeting and no unit avoids the circle. That is not an
 * oversight — a five-second warning against an enemy that could react would be
 * a completely different weapon. If evasion AI is ever added to this game, this
 * telegraph must be re-balanced before it ships.
 *
 * ## Drawn in world space
 *
 * Same reasoning as the eclipse: the broadcast renders the world twice into two
 * bands, and a screen-space reticle would land on different tiles in each half.
 * In the world's own container it is simply part of the scene.
 */
import { Container, Graphics } from 'pixi.js';
import { TILE_H, TILE_W } from '../core/Config';
import { gridToScreen } from '../iso/Iso';
import type { World } from '../systems/World';

/** Orbital white, and the plasma of the moment of contact. */
const ORBITAL_WHITE = 0xf2f6ff;
const IMPACT_PLASMA = 0xcfe6ff;

/**
 * How far in the reticle tightens over the countdown, as a share of the radius.
 *
 * Deliberately small. The circle must always read as the *real* footprint — a
 * reticle that shrank dramatically would be showing a lie for four of its five
 * seconds. The tightening is a second inner ring closing on the true edge.
 */
const TIGHTEN = 0.35;

export class Reticle {
  readonly container = new Container();

  private readonly marks = new Graphics();
  private clock = 0;

  constructor(private readonly world: World) {
    this.container.eventMode = 'none';
    this.container.addChild(this.marks);
  }

  update(dt: number): void {
    this.clock += dt;
    const run = this.world.strike;
    this.marks.clear();

    if (!run || run.phase === 'complete') {
      this.container.visible = false;
      return;
    }
    this.container.visible = true;

    const at = gridToScreen(run.gx, run.gy, this.world.map.elevationAt(
      Math.floor(run.gx), Math.floor(run.gy),
    ));
    // The true footprint, in screen space. An isometric circle is a 2:1 ellipse.
    const rx = run.radius * TILE_W * 0.5;
    const ry = run.radius * TILE_H * 0.5;

    if (run.phase === 'impact') {
      /*
       * The shockwave: a ring racing out to exactly the splash radius and
       * stopping dead at its edge. The hard stop is the point — the audience
       * should be able to see the boundary, not infer it from a fade.
       */
      const into = Math.min(1, this.clock * 2);
      this.marks.ellipse(at.x, at.y, rx * into, ry * into)
        .stroke({ color: IMPACT_PLASMA, width: 4, alpha: 0.9 * (1 - into * 0.6) });
      this.marks.ellipse(at.x, at.y, rx, ry)
        .stroke({ color: ORBITAL_WHITE, width: 2, alpha: 0.5 });
      return;
    }

    /*
     * The footprint, drawn at its real size for the whole countdown.
     *
     * Solid rather than dashed: at broadcast bitrates a dashed ring smears into
     * a grey smudge, and this is the one shape every viewer is being asked to
     * read carefully.
     */
    this.marks.ellipse(at.x, at.y, rx, ry)
      .stroke({ color: ORBITAL_WHITE, width: 3, alpha: 0.85 });
    this.marks.ellipse(at.x, at.y, rx, ry)
      .fill({ color: ORBITAL_WHITE, alpha: 0.07 });

    // The inner ring, closing on the true edge as the seconds run out.
    const closing = 1 - TIGHTEN * (1 - run.tighten);
    this.marks.ellipse(at.x, at.y, rx * closing, ry * closing)
      .stroke({ color: IMPACT_PLASMA, width: 2, alpha: 0.55 });

    /*
     * Crosshair ticks at the cardinal points, pulsing once a second.
     *
     * The countdown carried as a *shape* rather than only as digits — it is
     * what tells a viewer with the sound off, or one who cannot read the
     * banner, that something is counting down rather than merely marked.
     */
    const beat = 1 - (run.tighten * 5) % 1;
    const tick = 10 + beat * 8;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      this.marks
        .moveTo(at.x + dx * rx, at.y + dy * ry)
        .lineTo(at.x + dx * (rx + tick), at.y + dy * (ry + tick * 0.5))
        .stroke({ color: ORBITAL_WHITE, width: 2, alpha: 0.75 });
    }
  }
}
