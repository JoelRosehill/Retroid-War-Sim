/**
 * The badge over a unit somebody paid for.
 *
 * A viewer who sends a gift gets five soldiers indistinguishable from the four
 * hundred already on the field. Without a mark the purchase is invisible the
 * instant the arrival effect fades, and "where did my gift go" is the fastest
 * way to stop somebody sending a second one.
 *
 * So each gifted unit wears a golden chevron for a few seconds: a ring at its
 * feet that pulses, and an arrow above it that bobs. Both are drawn in world
 * space beneath the units, so the badge sits on the ground with the soldier
 * rather than floating over the interface, and both are drawn to a single
 * `Graphics` — a hundred marked units is one draw call, not a hundred sprites.
 */
import { Container, Graphics } from 'pixi.js';
import { TEAMS, type TeamId } from '../core/Config';
import { gridToScreen } from '../iso/Iso';
import type { World } from '../systems/World';

/** Beats per second of the pulse. Fast enough to read as "look here". */
const PULSE_RATE = 2.6;
/** Radius of the ring at the unit's feet, in pixels. */
const RING_RADIUS = 13;
/** How far above the unit the chevron floats, and how far it bobs. */
const CHEVRON_LIFT = 26;
const CHEVRON_BOB = 3;
/** Gold, matching the arrival pillar so the two read as one idea. */
const GOLD = 0xf2c14e;
/**
 * Most marks drawn at once.
 *
 * A gift storm can mark hundreds of units inside a few seconds, and past a
 * point the badges stop identifying anything and simply cover the battle. The
 * newest are the ones somebody is currently watching for.
 */
const MAX_MARKS = 60;

export class GiftMarkers {
  readonly container = new Container();

  private readonly shapes = new Graphics();
  private clock = 0;

  constructor(private readonly world: World) {
    this.container.addChild(this.shapes);
    this.container.eventMode = 'none';
  }

  update(dt: number): void {
    this.clock += dt;
    this.shapes.clear();

    const pulse = 0.5 + 0.5 * Math.sin(this.clock * Math.PI * 2 * PULSE_RATE / 2);
    const bob = Math.sin(this.clock * Math.PI * 2 * PULSE_RATE / 2) * CHEVRON_BOB;
    let drawn = 0;

    for (const team of [0, 1] as TeamId[]) {
      const accent = TEAMS[team].accent;
      for (const unit of this.world.unitsOf(team)) {
        if (!unit.alive || unit.giftedUntil <= this.world.elapsed) continue;
        if (drawn++ >= MAX_MARKS) return;

        const at = gridToScreen(unit.gx, unit.gy, unit.groundElevation + unit.z);

        // The ring: a hard gold circle, and a wider softer one breathing out of
        // it so the mark has movement even when the unit is standing still.
        this.shapes
          .ellipse(at.x, at.y + 3, RING_RADIUS, RING_RADIUS * 0.5)
          .stroke({ color: GOLD, width: 2, alpha: 0.85 });
        this.shapes
          .ellipse(at.x, at.y + 3, RING_RADIUS * (1 + pulse * 0.45),
            RING_RADIUS * 0.5 * (1 + pulse * 0.45))
          .stroke({ color: GOLD, width: 1, alpha: 0.5 * (1 - pulse) });

        /*
         * The chevron. Filled in gold with the owning side's colour behind it,
         * so a glance tells you both that this was bought and who bought it for.
         */
        const y = at.y - CHEVRON_LIFT + bob;
        this.shapes
          .poly([at.x - 7, y - 7, at.x + 7, y - 7, at.x, y + 4])
          .fill({ color: accent, alpha: 0.9 });
        this.shapes
          .poly([at.x - 5, y - 6, at.x + 5, y - 6, at.x, y + 1])
          .fill({ color: GOLD, alpha: 0.95 });
      }
    }
  }
}
