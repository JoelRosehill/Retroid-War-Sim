/**
 * A base running past its rating, and everything that says so.
 *
 * ## Why there are two renderers for one tier
 *
 * `Overclock` draws the *circuitry*: a bus laid over the base, a node per
 * producer, queue progress, and a stamp where a finished unit came out. It is
 * an instrument panel, and it is right — but it is a panel about a machine that
 * was, until now, usually idle. The tier multiplied the rate at which an empty
 * queue was consumed, so for most of a match there was no progress to draw and
 * nothing came out of any door. A viewer who bought it saw nothing happen, and
 * said so.
 *
 * `ProductionSystem.flood` fixed the mechanic. This file is the other half: not
 * an instrument panel but the *physical* consequence, so that a base under
 * OVERCLOCK is obviously in trouble from across the map at any zoom.
 *
 *  · **It shakes.** Every producing building judders while it is flooding, at
 *    an amplitude that follows how much is queued in it. This is the read that
 *    survives being zoomed out past every other tell.
 *  · **It vents.** Steam and embers off the roofline, budgeted globally.
 *  · **It glows.** A hot rim that brightens with the queue, and a floor of
 *    light under the footprint.
 *  · **It counts.** A stamp over each building saying how many it has put out,
 *    because the number is the product and the number was never shown.
 *  · **It surges and it overheats.** A gold ring leaves every producer at the
 *    moment the tier lands, and when the run ends the whole base blows off heat
 *    for two seconds instead of simply stopping.
 *
 * ## Budgets
 *
 * Sixty-seven producers on one side is an ordinary late-game figure, so nothing
 * here is per-building-per-frame: particles come out of one credit shared
 * across both armies, exactly as `Lockout` and `Glitch` do, and the drawn
 * detail drops out below a zoom where it would be a smear anyway.
 */
import { Container, Graphics, Text, TextStyle } from 'pixi.js';
import type { TeamId } from '../core/Config';
import { gridToScreen } from '../iso/Iso';
import { BuffKind } from '../systems/Buffs';
import type { Structure } from '../entities/Structure';
import type { World } from '../systems/World';
import { OVERCLOCK_PALETTE } from './Overclock';

/** Below this zoom only the glow survives; the stamps and vents are dropped. */
const DETAIL_ZOOM = 0.45;
/** Pixels of judder at a full queue. Small: this is a building, not a bomb. */
const SHAKE_MAX = 1.8;
/** Judders a second. Fast enough to read as a machine, slow enough to see. */
const SHAKE_RATE = 26;
/** Steam puffs a second across both armies, whatever the producer count. */
const VENT_RATE = 9;
/** Seconds the base blows off heat after the run ends. */
const COOLDOWN_SECONDS = 2;
/** Most buildings given stamps in one frame. */
const MAX_STAMPS = 24;

interface Cooling {
  team: TeamId;
  left: number;
  delivered: number;
}

export class Overdrive {
  readonly container = new Container();
  private readonly shapes = new Graphics();
  private readonly stamps: Text[] = [];
  private clock = 0;
  private ventCredit = 0;
  /** Per side: whether a run was live last frame, and its unit count then. */
  private readonly wasLive: [boolean, boolean] = [false, false];
  private readonly cooling: (Cooling | null)[] = [null, null];
  /** Units each building has put out during the current run. */
  private readonly delivered = new Map<number, number>();
  private readonly seenEvents = new Set<number>();
  private readonly reduced = typeof matchMedia === 'function'
    && matchMedia('(prefers-reduced-motion: reduce)').matches;

  constructor(private readonly world: World) {
    this.container.addChild(this.shapes);
    this.container.eventMode = 'none';
  }

  update(dt: number): void {
    this.clock += dt;
    this.shapes.clear();
    this.ventCredit = Math.min(VENT_RATE, this.ventCredit + VENT_RATE * dt);
    const detail = this.world.camera.zoom >= DETAIL_ZOOM;
    let stampCount = 0;

    this.countDeliveries();

    for (const team of [0, 1] as TeamId[]) {
      const live = this.world.buffs.remaining(team, BuffKind.Overclock) > 0;
      const run = this.world.production.overclock(team);

      /*
       * The surge, on the frame the tier lands.
       *
       * Fired from the edge rather than from a timer, so it happens exactly
       * once however the buff arrived — a gift, a combo of three, or a page
       * that has just replicated one already in progress.
       */
      if (live && !this.wasLive[team]) this.surge(team);
      if (!live && this.wasLive[team]) {
        this.cooling[team] = {
          team,
          left: COOLDOWN_SECONDS,
          delivered: run?.unitsDeployed ?? 0,
        };
        this.delivered.clear();
        this.seenEvents.clear();
      }
      this.wasLive[team] = live;

      const cool = this.cooling[team];
      if (cool) {
        cool.left -= dt;
        if (cool.left <= 0) this.cooling[team] = null;
      }

      for (const structure of this.world.structuresOf(team)) {
        if (!structure.alive) continue;
        const view = this.world.production.producerView(structure);
        if (!view) continue;

        if (!live) {
          // Settle any judder left over from the run rather than snapping it
          // off, which would read as the building teleporting a pixel.
          structure.shakeX *= 0.8;
          structure.shakeY *= 0.8;
          if (cool && view.operational) this.vent(structure, 0.5);
          if (cool) this.cool(structure, cool.left / COOLDOWN_SECONDS);
          continue;
        }
        if (!view.operational) continue;

        /*
         * Heat follows the queue, not the buff.
         *
         * A building with nothing in it is not overclocked in any sense a
         * viewer would accept, and before the flood existed that described
         * almost every building on the map. Reading the queue means the tell is
         * the truth about that building rather than about its side.
         */
        const heat = Math.min(1, view.queueDepth / 4);
        this.shake(structure, heat);
        this.glow(structure, heat, detail);
        if (view.active) this.vent(structure, heat);
        if (detail && stampCount < MAX_STAMPS) {
          const made = this.delivered.get(structure.id) ?? 0;
          if (made > 0) {
            this.stamp(stampCount++, structure, `+${made}`);
          }
        }
      }
    }

    for (let i = stampCount; i < this.stamps.length; i++) this.stamps[i].visible = false;
  }

  /** Forget everything between matches, and let go of every building. */
  clear(): void {
    this.shapes.clear();
    this.delivered.clear();
    this.seenEvents.clear();
    this.cooling[0] = null;
    this.cooling[1] = null;
    this.wasLive[0] = false;
    this.wasLive[1] = false;
    for (const stamp of this.stamps) stamp.visible = false;
  }

  /**
   * Who delivered what, off the same completion events the panel reads.
   *
   * Counted from the event stream rather than by watching queues shrink,
   * because a queue that drops from three to two might have finished a unit or
   * might have had one cancelled — and this is the number the tier is judged
   * on, so it has to come from the thing that actually happened.
   */
  private countDeliveries(): void {
    for (const event of this.world.production.events) {
      if (event.overclockRunId === null) continue;
      if (this.seenEvents.has(event.seq)) continue;
      this.seenEvents.add(event.seq);
      this.delivered.set(
        event.producerId, (this.delivered.get(event.producerId) ?? 0) + 1,
      );
    }
    // Bounded: the event list is itself a ring, so the ids that matter are
    // always recent. This keeps the guard set from growing across a long match.
    if (this.seenEvents.size > 512) this.seenEvents.clear();
  }

  /** A ring of gold leaving every producer on the side that just bought it. */
  private surge(team: TeamId): void {
    for (const structure of this.world.structuresOf(team)) {
      if (!structure.alive) continue;
      if (!this.world.production.producerView(structure)?.operational) continue;
      this.world.effects.spawnSummon(structure.centreX, structure.centreY);
      this.world.effects.spawnGoldenImpact(
        structure.centreX, structure.centreY, structure.groundElevation,
      );
    }
  }

  /**
   * The judder.
   *
   * Two frequencies rather than one, and not harmonically related, so the
   * motion never settles into a readable loop — a single sine reads as a float
   * rather than as a machine that is being asked for too much.
   */
  private shake(structure: Structure, heat: number): void {
    if (this.reduced || heat <= 0) {
      structure.shakeX = 0;
      structure.shakeY = 0;
      return;
    }
    const t = this.clock * SHAKE_RATE + structure.id;
    structure.shakeX = Math.sin(t) * SHAKE_MAX * heat;
    structure.shakeY = Math.sin(t * 0.61 + 1.3) * SHAKE_MAX * 0.6 * heat;
  }

  /** A hot rim and a floor of light, both scaled by how loaded the building is. */
  private glow(structure: Structure, heat: number, detail: boolean): void {
    const at = gridToScreen(structure.centreX, structure.centreY, structure.groundElevation);
    const w = Math.max(structure.fw, structure.fh) * 16;
    const pulse = this.reduced ? 0.8 : 0.7 + 0.3 * Math.sin(this.clock * 6 + structure.id);

    this.shapes.ellipse(at.x, at.y + 4, w * 1.15, w * 0.55)
      .fill({ color: OVERCLOCK_PALETTE.gold, alpha: 0.10 * heat * pulse });
    if (!detail) return;
    this.shapes.ellipse(at.x, at.y + 4, w * 0.8, w * 0.4)
      .stroke({ color: OVERCLOCK_PALETTE.hazard, width: 2, alpha: 0.5 * heat * pulse });
  }

  /** Steam and embers off the roofline, out of one shared budget. */
  private vent(structure: Structure, heat: number): void {
    if (this.ventCredit < 1 || heat <= 0) return;
    this.ventCredit -= 1;
    const top = structure.groundElevation + 1.2;
    this.world.effects.spawnSmoke(
      structure.centreX + (Math.random() - 0.5) * structure.fw * 0.6,
      structure.centreY + (Math.random() - 0.5) * structure.fh * 0.6,
      top, 0.7 + heat * 0.5,
    );
    if (Math.random() < heat * 0.6) {
      this.world.effects.spawnEmber(structure.centreX, structure.centreY, top, heat);
    }
  }

  /** The blow-off after the run: a fading ring and one last breath of steam. */
  private cool(structure: Structure, left: number): void {
    const at = gridToScreen(structure.centreX, structure.centreY, structure.groundElevation);
    const w = Math.max(structure.fw, structure.fh) * 16;
    this.shapes.ellipse(at.x, at.y + 4, w * (1.2 + (1 - left) * 0.6), w * 0.5)
      .stroke({ color: OVERCLOCK_PALETTE.copper, width: 2, alpha: 0.35 * left });
  }

  /** One pooled label per drawn building. */
  private stamp(slot: number, structure: Structure, text: string): void {
    while (this.stamps.length <= slot) {
      const made = new Text({
        text: '',
        style: new TextStyle({
          fontFamily: 'monospace', fontSize: 12, fontWeight: 'bold',
          fill: OVERCLOCK_PALETTE.core, letterSpacing: 1,
        }),
      });
      made.anchor.set(0.5, 1);
      made.eventMode = 'none';
      this.stamps.push(made);
      this.container.addChild(made);
    }
    const label = this.stamps[slot];
    const at = gridToScreen(structure.centreX, structure.centreY, structure.groundElevation);
    label.visible = true;
    label.text = text;
    label.position.set(at.x, at.y - Math.max(structure.fw, structure.fh) * 12 - 10);
  }
}
