/**
 * An army running hot.
 *
 * RAGE is +25% fire rate and +25% movement, and a quarter more of anything is
 * invisible on a stream. The numbers are not the problem and are not touched
 * here — this file exists to make a modest multiplier *look* like the thing it
 * is named after, which is a presentation problem with a presentation answer.
 *
 * ## Three layers, because no one of them is enough
 *
 *  · **Tint**, on the soldier — see `Unit.applyHeat`. Cheap, universal, and
 *    limited: a multiply can only darken, so this alone can never look hot.
 *  · **Aura**, on the ground — pooled here into one `Graphics`, so a hundred
 *    raging units cost one draw call rather than a hundred sprites. This is the
 *    layer that can be genuinely bright, because it is drawn rather than tinted.
 *  · **Embers and speed lines**, from a capped subset. The detail that rewards
 *    looking closely, budgeted so that it cannot punish a busy frame.
 *
 * ## Cost
 *
 * Everything scales down as the camera pulls back. At broadcast zoom a skirmish
 * is fully dressed; at map scale the army is a warm mass and nothing per-unit is
 * drawn at all — which is also the honest reading, since none of that detail
 * would be a pixel wide.
 */
import { Container, Graphics } from 'pixi.js';
import type { TeamId } from '../core/Config';
import { gridToScreen } from '../iso/Iso';
import { BUFF_INFO, BuffKind } from '../systems/Buffs';
import type { World } from '../systems/World';

/*
 * Where the dressing switches off, measured rather than guessed — twice.
 *
 * The first attempt put these at 1.15 and 2.2, assuming "zoomed in" meant
 * something above 1. Sampling the director across a match said 0.80–0.95, so
 * both thresholds sat above everything the stream ever shows and switched the
 * whole effect off in the one place it exists for. The second attempt used that
 * sample — and was caught again at 0.63, because the split screen runs two shots
 * and the sample had only seen one of them.
 *
 * So: the broadcast lives somewhere around 0.6–0.95, and these sit well under
 * the bottom of that. The lesson is in the numbers, not the story — a threshold
 * on a value nobody has measured across its whole range is a switch that turns
 * a feature off silently.
 */
/** Below this zoom the per-unit dressing is skipped; only the tint remains. */
const DETAIL_ZOOM = 0.35;
/** Below this zoom the aura is drawn but the embers and speed lines are not. */
const EMBER_ZOOM = 0.5;

/**
 * Most units given a drawn aura in one frame.
 *
 * Past this the ground is a solid sheet of orange and the extra strokes buy
 * nothing — a viewer reads "that whole army is lit" from eighty as easily as
 * from four hundred, and the frame budget does not.
 */
const MAX_AURAS = 120;
/** Embers emitted per second across a whole raging side, at full strength. */
const EMBER_RATE = 14;

/** Seconds the activation shockwave takes to cross the army. */
const FLUSH_SECONDS = 0.85;
/**
 * Seconds between the rhythmic thumps while a side is raging.
 *
 * A pulse rather than a shake per shot: a raging army fires several hundred
 * rounds a second between them, and shaking on each one is not a battle, it is
 * a fault. This is the drumbeat under it.
 */
const THUMP_INTERVAL = 0.62;
const THUMP_FORCE = 2.6;

export class Frenzy {
  readonly container = new Container();

  private readonly shapes = new Graphics();
  private clock = 0;
  /** Seconds left of each side's activation flush. */
  private readonly flush: [number, number] = [0, 0];
  private readonly thump: [number, number] = [0, 0];
  private emberCredit = 0;
  private lastSeq = 0;

  constructor(private readonly world: World) {
    this.container.addChild(this.shapes);
    this.container.eventMode = 'none';
  }

  update(dt: number): void {
    this.clock += dt;
    this.shapes.clear();
    this.noteActivation(dt);

    const zoom = this.world.camera.zoom;
    this.emberCredit += EMBER_RATE * dt;

    for (const team of [0, 1] as TeamId[]) {
      const strength = this.world.buffs.strength(team, BuffKind.Rage);
      const flushing = this.flush[team] > 0;
      if (strength <= 0 && !flushing) {
        this.cool(team);
        continue;
      }
      this.dress(team, strength, zoom, dt);
    }
    this.emberCredit = Math.min(EMBER_RATE, this.emberCredit);
  }

  /** Put every unit of a side back to its own colours when the buff lapses. */
  private cool(team: TeamId): void {
    for (const unit of this.world.unitsOf(team)) {
      if (unit.heat !== 0) unit.heat = 0;
    }
  }

  /**
   * Catch a RAGE landing and start the flush.
   *
   * Reads the announcement list, exactly as the aimbot lock-on does — two
   * independent readers of the one event, so neither has to know the other
   * exists.
   */
  private noteActivation(dt: number): void {
    for (const t of [0, 1] as TeamId[]) {
      if (this.flush[t] > 0) this.flush[t] = Math.max(0, this.flush[t] - dt);
      if (this.thump[t] > 0) this.thump[t] -= dt;
    }
    const list = this.world.buffs.announcements;
    for (let i = list.length - 1; i >= 0; i--) {
      const a = list[i];
      if (a.seq <= this.lastSeq) break;
      if (a.kind === BuffKind.Rage) this.flush[a.team] = FLUSH_SECONDS;
    }
    if (list.length > 0) this.lastSeq = Math.max(this.lastSeq, list[list.length - 1].seq);
  }

  private dress(team: TeamId, strength: number, zoom: number, dt: number): void {
    const hot = BUFF_INFO[BuffKind.Rage].colour;
    const flushing = this.flush[team] / FLUSH_SECONDS;
    // The activation runs hotter than the ongoing state, then settles into it.
    const intensity = Math.max(strength, flushing);

    this.thumpGround(team, strength, dt);

    let drawn = 0;
    const detail = zoom >= DETAIL_ZOOM;
    const embers = zoom >= EMBER_ZOOM;

    for (const unit of this.world.unitsOf(team)) {
      if (!unit.alive) continue;
      // The tint is the one layer everything gets, at any distance.
      unit.heat = intensity;
      if (!detail || drawn >= MAX_AURAS) continue;
      drawn++;

      const at = gridToScreen(unit.gx, unit.gy, unit.groundElevation + unit.z);

      /*
       * A pool of heat under the boots, breathing on its own phase.
       *
       * Offset by unit id so an army does not pulse in unison — a hundred rings
       * beating together is a strobe, and a hundred beating independently is a
       * crowd of things each running hot on its own.
       */
      const beat = 0.62 + 0.38 * Math.abs(Math.sin(this.clock * 5 + unit.id * 0.7));
      const r = (7 + beat * 3) * intensity;
      this.shapes.ellipse(at.x, at.y + 3, r, r * 0.5)
        .fill({ color: hot, alpha: 0.16 * intensity * beat });
      this.shapes.ellipse(at.x, at.y + 3, r * 1.5, r * 0.75)
        .stroke({ color: hot, width: 1, alpha: 0.3 * intensity * (1 - beat) });

      if (!embers) continue;

      /*
       * Speed lines behind anything actually moving.
       *
       * Drawn from the unit's own velocity rather than from its facing, so they
       * only ever appear on something that is genuinely covering ground — which
       * is what makes them read as speed instead of as decoration.
       */
      const speed = Math.hypot(unit.vx, unit.vy);
      if (speed < 0.35) continue;
      const back = gridToScreen(
        unit.gx - unit.vx * 0.28, unit.gy - unit.vy * 0.28,
        unit.groundElevation + unit.z,
      );
      for (let i = 0; i < 2; i++) {
        const lift = 5 + i * 7;
        this.shapes
          .moveTo(back.x, back.y - lift)
          .lineTo(at.x, at.y - lift)
          .stroke({ color: hot, width: 1, alpha: (0.42 - i * 0.14) * intensity });
      }
    }

    if (embers) this.throwEmbers(team, intensity);
    if (flushing > 0) this.drawFlush(team, flushing, hot);
  }

  /**
   * The rhythmic thump under a raging side.
   *
   * Routed through the camera's own impact reporting rather than a shake of its
   * own, so it falls off with distance like everything else — a side going
   * berserk on the far edge of the map does not rattle a shot of somewhere else.
   */
  private thumpGround(team: TeamId, strength: number, _dt: number): void {
    if (strength <= 0 || this.thump[team] > 0) return;
    this.thump[team] = THUMP_INTERVAL;
    const centre = this.world.centreOfMass(team);
    if (!centre) return;
    this.world.camera.reportImpact(centre.gx, centre.gy, THUMP_FORCE * strength);
  }

  /**
   * Embers coming off the army, budgeted for the side rather than per unit.
   *
   * A rate shared across everyone means four hundred raging soldiers cost
   * exactly what five do — the difference between the two is which of them the
   * ember happens to come off, which is the difference nobody can see.
   */
  private throwEmbers(team: TeamId, intensity: number): void {
    const units = this.world.unitsOf(team);
    if (units.length === 0) return;
    while (this.emberCredit >= 1) {
      this.emberCredit -= 1;
      const unit = units[(Math.random() * units.length) | 0];
      if (!unit?.alive) continue;
      this.world.effects.spawnEmber(
        unit.gx, unit.gy, unit.groundElevation + unit.z + 0.4, intensity,
      );
    }
  }

  /** The shockwave that crosses the army when the buff lands. */
  private drawFlush(team: TeamId, progress: number, hot: number): void {
    const centre = this.world.centreOfMass(team);
    if (!centre) return;
    const at = gridToScreen(centre.gx, centre.gy, 0);
    // Opens outward as the flush runs down, so the ring is leaving rather than
    // arriving — this is the heat going *through* them.
    const swept = 1 - progress;
    const r = 40 + swept * 460;
    this.shapes.ellipse(at.x, at.y, r, r * 0.5)
      .stroke({ color: hot, width: 3, alpha: progress * 0.6 });
    this.shapes.ellipse(at.x, at.y, r * 0.82, r * 0.41)
      .stroke({ color: 0xffe0b0, width: 2, alpha: progress * 0.4 });
  }
}
