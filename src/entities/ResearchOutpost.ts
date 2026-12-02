/**
 * A neutral research station that either side can take and hold.
 *
 * Deliberately not a `Structure`. Structures carry a readonly team and live in
 * per-team arrays, which cannot express "owned by nobody yet" or "changed hands
 * twice this minute". More importantly an outpost is **captured, never
 * destroyed** — it stays on the map for the whole match as a fixed objective
 * both sides have to keep coming back to, which is what makes it a recurring
 * attack *and* defence problem rather than a one-off demolition.
 */
import { Container, Graphics, Sprite } from 'pixi.js';
import { Layer, TEAMS, type TeamId } from '../core/Config';
import { depthKey, gridToScreen } from '../iso/Iso';
import { Colors } from '../render/Palette';
import type { UnitSprites } from '../render/SpriteLibrary';
import type { Sortable } from '../iso/DepthSorter';
import { SiteKind } from '../map/Theatre';

/** Tiles from the centre in which a unit contests the point. */
export const CAPTURE_RADIUS = 5.5;
/** Seconds one unit alone needs to flip a neutral point. */
export const CAPTURE_SECONDS = 12;
/** Extra contributors past the first are worth this much each. */
export const CAPTURE_STACK = 0.45;
/** Footprint side, in tiles. */
export const OUTPOST_SIZE = 3;

export class ResearchOutpost implements Sortable {
  readonly view = new Container();
  private readonly body: Sprite;
  private readonly ring = new Graphics();

  depth = 0;
  visible = true;

  /** Null while nobody holds it. */
  owner: TeamId | null = null;
  /**
   * -1..+1. Negative belongs to team 0, positive to team 1; ownership flips at
   * the extremes. Capture therefore has to drag the bar all the way across,
   * which is what makes retaking a point take real time and real bodies.
   */
  control = 0;
  /** Teams with units inside the radius this tick. */
  readonly present: [number, number] = [0, 0];

  groundElevation = 0;

  constructor(
    readonly id: number,
    readonly gx: number,
    readonly gy: number,
    sprites: UnitSprites,
    /**
     * What holding it is worth. Every capture point on a small map is a
     * research station; a theatre has towns, refineries, relays and the rest,
     * all captured the same way. See `map/Theatre`.
     */
    readonly kind: SiteKind = SiteKind.Research,
    /** The name the war map and the commanders call it by; empty on a small map. */
    readonly name = '',
  ) {
    this.body = new Sprite(sprites.body[0].textures[0][0]);
    const set = sprites.body[0];
    this.body.anchor.set(
      set.pivotX / this.body.texture.width,
      set.pivotY / this.body.texture.height,
    );
    this.view.addChild(this.ring, this.body);
  }

  get centreX(): number { return this.gx + OUTPOST_SIZE / 2; }
  get centreY(): number { return this.gy + OUTPOST_SIZE / 2; }

  /** True while both sides have units inside the radius. */
  get contested(): boolean {
    return this.present[0] > 0 && this.present[1] > 0;
  }

  /**
   * Advance capture for one tick.
   *
   * A contested point is frozen rather than flipping to whoever has one more
   * body: a stand-up fight over the station should look like a stand-up fight,
   * not a progress bar quietly ticking through it.
   */
  update(dt: number): void {
    const [a, b] = this.present;
    if (a > 0 && b > 0) return;

    let direction = 0;
    let strength = 0;
    if (a > 0) { direction = -1; strength = 1 + (a - 1) * CAPTURE_STACK; }
    else if (b > 0) { direction = 1; strength = 1 + (b - 1) * CAPTURE_STACK; }
    else {
      // Nobody present: an uncontested point stays where it is.
      return;
    }

    this.control += direction * (strength / CAPTURE_SECONDS) * dt;
    this.control = Math.max(-1, Math.min(1, this.control));

    if (this.control <= -1) this.owner = 0;
    else if (this.control >= 1) this.owner = 1;
    else if ((this.owner === 0 && this.control > -1) || (this.owner === 1 && this.control < 1)) {
      // Lost the extreme, so the flag comes down until someone finishes the job.
      this.owner = null;
    }
  }

  /** 0-1 progress of whoever is currently pushing, for the HUD. */
  get captureFraction(): number {
    return Math.abs(this.control);
  }

  syncView(): void {
    const point = gridToScreen(this.centreX, this.centreY, this.groundElevation);
    this.view.position.set(Math.round(point.x), Math.round(point.y));
    this.depth = depthKey(
      this.gx + OUTPOST_SIZE - 1, this.gy + OUTPOST_SIZE - 1, Layer.Entity,
    );

    // Neutral reads as unpowered grey; an owner tints it their colour.
    this.body.tint = this.owner === null ? 0x8b949c : TEAMS[this.owner].primary;

    const fraction = this.captureFraction;
    this.ring.clear();
    if (fraction > 0.02 && this.owner === null) {
      const pushing = this.control < 0 ? 0 : 1;
      this.ring
        .arc(0, 6, 22, -Math.PI / 2, -Math.PI / 2 + fraction * Math.PI * 2)
        .stroke({ color: TEAMS[pushing].accent, width: 3, alpha: 0.95 });
    } else if (this.contested) {
      this.ring.circle(0, 6, 22).stroke({ color: Colors.hudGold, width: 2, alpha: 0.8 });
    }
  }
}
