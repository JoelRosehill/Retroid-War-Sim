/**
 * Men on the ground, and how long they have.
 *
 * ## Why this is a world overlay and not a sprite
 *
 * A downed man is an ordinary unit that has stopped doing anything, so his own
 * sprite is still drawn where he fell — which is right, and is most of the
 * picture. What is missing is the two facts that make him worth watching: that
 * he is *down* rather than standing still, and how long is left.
 *
 * Both change every frame and neither belongs in a sprite sheet. So they are
 * drawn here, in one `Graphics` over the world, in the same way the gift
 * markers and strike reticles already are.
 *
 * ## The ring is the clock
 *
 * A shrinking arc rather than a number, for the same reason the aircraft rim
 * lights count health in lit segments: it survives being zoomed out, being
 * colour-blind and having the sound off. A viewer who has never been told the
 * rules can see a ring closing and a medic running, and know what the race is.
 */
import { Container, Graphics } from 'pixi.js';
import { TEAMS, type TeamId } from '../core/Config';
import { gridToScreen } from '../iso/Iso';
import type { World } from '../systems/World';

/** Seconds a casualty starts with. Mirrors `BLEED_OUT_SECONDS` in `World`. */
const FULL_CLOCK = 12;
/** Under this many seconds the ring turns and starts flashing. */
const CRITICAL = 4;
const CRITICAL_RED = 0xe8503a;
const MEDIC_GOLD = 0xf2c14e;

export class CasualtyMarkers {
  readonly container = new Container();
  private readonly marks = new Graphics();
  private phase = 0;
  private readonly reduced = typeof matchMedia === 'function'
    && matchMedia('(prefers-reduced-motion: reduce)').matches;

  constructor(private readonly world: World) {
    this.container.addChild(this.marks);
    this.container.eventMode = 'none';
  }

  /** @param dt real seconds, for the flash. The clock itself is simulation time. */
  update(dt: number): void {
    this.phase += dt;
    this.marks.clear();

    for (const team of [0, 1] as TeamId[]) {
      const casualties = this.world.casualties(team);
      if (casualties.length === 0) continue;
      const accent = TEAMS[team].accent;

      for (const man of casualties) {
        const ground = this.world.map.elevationAt(man.gx | 0, man.gy | 0);
        const at = gridToScreen(man.centreX, man.centreY, ground);
        const left = Math.max(0, Math.min(1, man.downedFor / FULL_CLOCK));
        const critical = man.downedFor <= CRITICAL;
        const flash = critical && !this.reduced
          ? 0.55 + 0.45 * Math.sin(this.phase * 8)
          : 1;

        /*
         * The body: a flat ellipse in the team's colour where he fell.
         *
         * Prone rather than a marker floating over him — a casualty is *on the
         * ground*, and the shape has to say that at a glance next to forty men
         * who are standing up.
         */
        this.marks.ellipse(at.x, at.y - 2, 9, 4)
          .fill({ color: 0x06090c, alpha: 0.5 });
        this.marks.ellipse(at.x, at.y - 3, 7, 3)
          .fill({ color: accent, alpha: 0.85 });

        /*
         * The clock: an arc that closes anticlockwise as the seconds go.
         *
         * Drawn as a run of short segments rather than one `arc` call, because
         * the ring has to be an *isometric* circle — flat on the ground, half as
         * tall as it is wide — and an arc primitive would draw a circle standing
         * up in the air.
         */
        const segments = 28;
        const lit = Math.ceil(segments * left);
        for (let i = 0; i < lit; i++) {
          const a = (i / segments) * Math.PI * 2 - Math.PI / 2;
          const x = at.x + Math.cos(a) * 13;
          const y = at.y - 3 + Math.sin(a) * 6.5;
          this.marks.rect(x - 1, y - 1, 2, 2)
            .fill({
              color: critical ? CRITICAL_RED : MEDIC_GOLD,
              alpha: (critical ? 0.95 : 0.8) * flash,
            });
        }
      }
    }
  }

  clear(): void { this.marks.clear(); }
}
