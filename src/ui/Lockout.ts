/**
 * A bubble of stopped war.
 *
 * ## The name
 *
 * This was `Blackout`, and it stopped being able to keep that name when the
 * thousand-coin tier became BLACKOUT. The two are genuinely different things
 * and confusing them would be expensive: this draws the ordinary three and a
 * half second EMP lockout, which ends; `Glitch` draws the tier's permanent
 * damage, which does not. A lockout is a machine waiting; a fried machine is a
 * machine ruined.
 *
 * The EMP lockout was real and nearly invisible: three and a half seconds of a
 * unit doing nothing, rendered as a faint wobble in its alpha. The mechanic did
 * not need changing — it needed *showing*, which is what this draws.
 *
 * ## The honest spectacle, and the dishonest one
 *
 * The blurb says the enemy army seizes up, and the code disables everything
 * inside four and a half tiles. A global frost overlay would sell the blurb and
 * be a lie. What is actually true is better television anyway: a circle of the
 * battlefield goes grey and silent while the war carries on around it, and the
 * contrast between the two is the whole effect. So nothing here is drawn
 * full-screen and nothing is drawn per-army — every mark is attached to a unit
 * that the simulation genuinely switched off.
 *
 * ## Three reads, so it survives colour-blindness and a muted phone
 *
 *  · **Colour drains**, on the machine — see `Unit.applyHeat`, which the dead
 *    state overrides.
 *  · **A countdown ring** under each unit, draining over the real remaining
 *    time. This is the read that works without any colour at all.
 *  · **Sparks**, budgeted globally rather than per unit, so thirty disabled
 *    machines is a bubble of crackle and not a particle storm.
 *
 * ## On the third copy of this shape
 *
 * `Frenzy` and `Bulwark` do the same job for their own effects, and when I built
 * the second I wrote that three would be the point at which extracting a base
 * class was worth it. This is the third. It is written out longhand anyway
 * because doing the refactor and this feature in one change would make both
 * harder to check — but the extraction is now genuinely owed, and the three
 * files should collapse into one before a fourth arrives.
 */
import { Container, Graphics } from 'pixi.js';
import type { TeamId } from '../core/Config';
import { gridToScreen } from '../iso/Iso';
import { EMP_LOCKOUT, type SimEntity } from '../entities/SimEntity';
import type { World } from '../systems/World';

/** The cyan an electromagnetic kill is drawn in. Not ice — a machine going dark. */
const EMP_CYAN = 0x4de3ff;
const ARC_WHITE = 0xeafbff;

/** Below this zoom only the rings are drawn; the per-unit sparks are dropped. */
const SPARK_ZOOM = 0.5;

/**
 * Sparks emitted per second across the whole battlefield, at any bubble size.
 *
 * A budget rather than a rate per unit, for the same reason the frenzy embers
 * are: thirty disabled machines and three cost the same, and which one a spark
 * comes off is the difference nobody can see.
 */
const SPARK_RATE = 11;

/** Most countdown rings drawn in one frame. Two full bubbles' worth. */
const MAX_RINGS = 80;

export class Lockout {
  readonly container = new Container();

  private readonly shapes = new Graphics();
  private sparkCredit = 0;
  private clock = 0;

  constructor(private readonly world: World) {
    this.container.addChild(this.shapes);
    this.container.eventMode = 'none';
  }

  update(dt: number): void {
    this.clock += dt;
    this.shapes.clear();
    this.sparkCredit = Math.min(SPARK_RATE, this.sparkCredit + SPARK_RATE * dt);

    const sparks = this.world.camera.zoom >= SPARK_ZOOM;
    const dead: SimEntity[] = [];

    for (const team of [0, 1] as TeamId[]) {
      for (const unit of this.world.unitsOf(team)) {
        if (unit.alive && unit.disabledFor > 0) dead.push(unit);
      }
      for (const structure of this.world.structuresOf(team)) {
        if (structure.alive && structure.disabledFor > 0) dead.push(structure);
      }
    }

    let drawn = 0;
    for (const entity of dead) {
      if (drawn >= MAX_RINGS) break;
      drawn++;
      this.drawRing(entity);
    }

    if (sparks && dead.length > 0) this.throwSparks(dead);
  }

  /**
   * The countdown, under the unit's feet.
   *
   * An arc rather than a filled ring, drained anticlockwise from the top, so the
   * remaining time is readable as a *shape* — which is the read that survives
   * being colour-blind, being zoomed out, and having the sound off. It is drawn
   * from `disabledFor` directly, so it can never disagree with the simulation
   * about when the unit wakes up.
   */
  private drawRing(entity: SimEntity): void {
    const at = gridToScreen(
      entity.centreX, entity.centreY, entity.groundElevation + entity.z,
    );
    const left = Math.max(0, Math.min(1, entity.disabledFor / EMP_LOCKOUT));
    const r = entity.isStructure ? 20 : 11;
    const y = at.y + 3;

    // The track it drains along, so an almost-finished ring still reads as a ring.
    this.shapes.ellipse(at.x, y, r, r * 0.5)
      .stroke({ color: EMP_CYAN, width: 1, alpha: 0.16 });

    /*
     * Drawn as segments rather than as an arc, because the ring is an isometric
     * ellipse and Pixi's arc is circular — a circular arc squashed by a
     * transform would drift off the ellipse it is supposed to be tracking.
     */
    const steps = 22;
    const lit = Math.round(steps * left);
    for (let i = 0; i < lit; i++) {
      const a0 = -Math.PI / 2 + (i / steps) * Math.PI * 2;
      const a1 = -Math.PI / 2 + ((i + 1) / steps) * Math.PI * 2;
      this.shapes
        .moveTo(at.x + Math.cos(a0) * r, y + Math.sin(a0) * r * 0.5)
        .lineTo(at.x + Math.cos(a1) * r, y + Math.sin(a1) * r * 0.5)
        .stroke({ color: EMP_CYAN, width: 2, alpha: 0.85 });
    }

    /*
     * A crawling arc across the hull, one segment per unit per frame.
     *
     * Cheap enough to give every disabled machine its own, and it is what says
     * *electrical* rather than merely *stopped* — a unit that had simply been
     * paused would sit there with a ring under it and nothing else.
     */
    const phase = this.clock * 6 + entity.id;
    const lift = entity.isStructure ? 14 : 9;
    const spread = entity.isStructure ? 14 : 6;
    const ax = at.x + Math.sin(phase) * spread;
    const ay = at.y - lift + Math.cos(phase * 1.7) * 3;
    this.shapes
      .moveTo(ax, ay)
      .lineTo(ax + Math.sin(phase * 2.3) * 4, ay + Math.cos(phase * 3.1) * 3)
      .stroke({ color: ARC_WHITE, width: 1, alpha: 0.5 + 0.35 * Math.sin(phase * 5) });
  }

  /** Sparks off whichever dead machines the shared budget happens to reach. */
  private throwSparks(dead: readonly SimEntity[]): void {
    while (this.sparkCredit >= 1) {
      this.sparkCredit -= 1;
      const entity = dead[(Math.random() * dead.length) | 0];
      if (!entity?.alive) continue;
      this.world.effects.spawnEmpSpark(
        entity.centreX, entity.centreY,
        entity.groundElevation + entity.z + (entity.isStructure ? 0.9 : 0.4),
      );
    }
  }
}
