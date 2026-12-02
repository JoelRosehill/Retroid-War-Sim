/**
 * What a fried machine looks like, for the rest of its life.
 *
 * `Blackout` (in this folder) draws the three and a half seconds of an ordinary
 * EMP hit: a countdown ring that drains and a machine that comes back. This
 * draws the thing that does not come back. A unit caught by a BLACKOUT pulse
 * carries a broken halo from the moment it is hit until the moment it dies, and
 * that halo is the tier's receipt — an hour later a viewer can still point at a
 * tank and say that one was in the barrage.
 *
 * ## Why a fault and not a status ring
 *
 * Every other state in this game gets a ring under the unit's feet, and rings
 * are right for states with a clock: they drain, and the draining is the
 * information. This state has no clock. A ring that never moves is a ring the
 * eye stops seeing inside a minute, which for a permanent effect is the whole
 * failure mode.
 *
 * So it is drawn as damage instead: the sprite tears sideways in bands, a
 * ragged arc of interference sits over it, and it stutters. Those read as
 * *broken* rather than as *marked*, they stay legible at any zoom, and they do
 * not need to be understood to be understood.
 *
 * ## And why it settles down
 *
 * The first few seconds after a pulse are violent and then the fault becomes a
 * quieter permanent one. Two reasons, and the second is the real one: a whole
 * army tearing at full strength for twenty minutes is unreadable, and the moment
 * of being hit deserves to look different from the condition of having been hit.
 *
 * ## Budgeted, like every other field effect
 *
 * A barrage can ruin sixty machines at once. The tears are capped globally and
 * the sparks come out of one credit for the whole battlefield, exactly as
 * `Blackout` and `Frenzy` do — thirty broken machines and three cost the same.
 */
import { Container, Graphics } from 'pixi.js';
import type { TeamId } from '../core/Config';
import { gridToScreen } from '../iso/Iso';
import type { SimEntity } from '../entities/SimEntity';
import type { World } from '../systems/World';

/** The fault's colour. The same instrument blue the firing display uses. */
const SCAN = 0x4de3ff;
const ARC_WHITE = 0xeafbff;
/** Seconds after the hit during which the fault is violent. */
const RAW_SECONDS = 6;
/** Most entities given tear bands in one frame. */
const MAX_TORN = 60;
/** Sparks a second across the whole field, however many machines are ruined. */
const SPARK_RATE = 7;
/** Below this zoom the bands are dropped and only the halo is kept. */
const DETAIL_ZOOM = 0.55;

export class Glitch {
  readonly container = new Container();
  private readonly shapes = new Graphics();
  private clock = 0;
  private sparkCredit = 0;
  private readonly reduced = typeof matchMedia === 'function'
    && matchMedia('(prefers-reduced-motion: reduce)').matches;

  constructor(private readonly world: World) {
    this.container.addChild(this.shapes);
    this.container.eventMode = 'none';
  }

  update(dt: number): void {
    this.clock += dt;
    this.shapes.clear();
    this.sparkCredit = Math.min(SPARK_RATE, this.sparkCredit + SPARK_RATE * dt);

    const detail = this.world.camera.zoom >= DETAIL_ZOOM;
    const fried: SimEntity[] = [];
    for (const team of [0, 1] as TeamId[]) {
      for (const unit of this.world.unitsOf(team)) {
        if (unit.alive && unit.isFried) fried.push(unit);
      }
      for (const structure of this.world.structuresOf(team)) {
        if (structure.alive && structure.isFried) fried.push(structure);
      }
    }
    if (fried.length === 0) return;

    let drawn = 0;
    for (const entity of fried) {
      if (drawn >= MAX_TORN) break;
      drawn++;
      this.draw(entity, detail);
    }
    this.throwSparks(fried);
  }

  private draw(entity: SimEntity, detail: boolean): void {
    const at = gridToScreen(
      entity.centreX, entity.centreY, entity.groundElevation + entity.z,
    );
    const age = Math.max(0, this.world.elapsed - entity.friedAt);
    /*
     * Violent for `RAW_SECONDS`, then a permanent low-level fault.
     *
     * Never reaching zero is the point: this is the one state in the game that
     * does not end, and a fault that faded out completely would be a lie about
     * the mechanic within ten seconds of it happening.
     */
    const heat = age < RAW_SECONDS ? 1 - (age / RAW_SECONDS) * 0.62 : 0.38;
    const size = entity.isStructure ? 22 : 11;

    /*
     * The halo: a broken arc, not a circle.
     *
     * A closed ring reads as a selection marker — the game already uses rings
     * for buffs, lockouts and bleed-out clocks, and a fifth would be one ring
     * too many to tell apart. An arc with pieces missing reads as interference,
     * which is what it is.
     */
    const seed = entity.id * 2.399963;
    for (let i = 0; i < 14; i++) {
      // Stable per entity, so a machine's fault is its own rather than a
      // shimmer that crawls over the whole army in step.
      const wobble = Math.sin(seed + i * 1.7 + (this.reduced ? 0 : this.clock * 3));
      if (wobble < -0.2) continue;
      const a0 = (i / 14) * Math.PI * 2;
      const a1 = ((i + 0.7) / 14) * Math.PI * 2;
      this.shapes
        .moveTo(at.x + Math.cos(a0) * size, at.y - size * 0.6 + Math.sin(a0) * size * 0.5)
        .lineTo(at.x + Math.cos(a1) * size, at.y - size * 0.6 + Math.sin(a1) * size * 0.5)
        .stroke({ color: SCAN, width: 1.5, alpha: 0.25 + 0.45 * heat });
    }

    if (!detail) return;

    /*
     * Tear bands: short horizontal slices offset sideways.
     *
     * This is the read that says *broken* rather than *glowing*. Offsets are
     * quantised to whole pixels because the game is drawn on a pixel grid and a
     * sub-pixel tear reads as blur rather than as corruption.
     */
    const bands = entity.isStructure ? 4 : 3;
    for (let i = 0; i < bands; i++) {
      const phase = this.reduced ? seed + i : seed + i * 2.2 + this.clock * 9;
      const shift = Math.round(Math.sin(phase) * 4 * heat);
      if (shift === 0) continue;
      const y = at.y - size * 1.5 + (i + 0.5) * (size * 1.6 / bands);
      this.shapes
        .rect(at.x - size * 0.75 + shift, y, size * 1.5, 2)
        .fill({ color: shift > 0 ? SCAN : ARC_WHITE, alpha: 0.3 + 0.4 * heat });
    }
  }

  /**
   * Crackle, off one budget for the whole field.
   *
   * Which machine a spark comes off is a difference nobody can see, so the
   * budget is spent on a random one rather than divided between all of them —
   * the same argument `Blackout` makes for the lockout sparks.
   */
  private throwSparks(fried: readonly SimEntity[]): void {
    while (this.sparkCredit >= 1) {
      this.sparkCredit -= 1;
      const entity = fried[(Math.random() * fried.length) | 0];
      if (!entity) return;
      this.world.effects.spawnEmpSpark(
        entity.centreX, entity.centreY,
        entity.groundElevation + entity.z + 0.5,
      );
    }
  }
}
