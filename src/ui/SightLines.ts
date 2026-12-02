/**
 * Targeting marks: who is being aimed at, and by what.
 *
 * Two features share this file because they are the same drawing problem — a
 * line from a shooter to whatever it has decided to kill, in a colour that says
 * why. The marksman's is its own team's, because the question there is whose
 * sniper it is. The aimbot's is red for every side, because the question there
 * is not who but *what*: an army that cannot miss.
 *
 * ---
 *
 * What a marksman looks like while it is deciding to kill someone.
 *
 * Two marks, and they do opposite jobs. The **glint** is an idle tell: a
 * marksman that has taken its ground and is watching is otherwise a stationary
 * pixel, and a viewer who paid for one needs to be able to find it on a map with
 * four hundred units on it. The **sightline** is the shot itself announcing
 * itself a second before it happens, which is the only reason a single round
 * from across the map reads as an event rather than as a body falling over for
 * no visible reason.
 *
 * ## Why this is not the unit's own drawing code
 *
 * Nothing here reads simulation state that only the authoritative world has. It
 * runs off `aimProgress`, which the war's own page sets from a real aim timer
 * and a replicating page derives from the weapon cadence it already counts — so
 * one file draws the marksman on every surface, and the broadcast cannot end up
 * showing something the operator's screen does not.
 *
 * Drawn to a single `Graphics` in world space, beneath the units, like the gift
 * badges: a dozen marksmen is one draw call, not a dozen sprites.
 */
import { Container, Graphics } from 'pixi.js';
import { TEAMS, type TeamId } from '../core/Config';
import { BUFF_INFO, BuffKind } from '../systems/Buffs';
import { gridToScreen } from '../iso/Iso';
import type { SimEntity } from '../entities/SimEntity';
import type { Unit } from '../entities/Unit';
import type { World } from '../systems/World';

/**
 * Seconds between scope glints.
 *
 * Slow. This is a tell, not a beacon — often enough that a viewer scanning the
 * map catches one within a few seconds, rare enough that a marksman holding a
 * ridge for two minutes is not a blinking light for all of it.
 */
const GLINT_PERIOD = 2.7;
/** Seconds one glint is actually on screen. */
const GLINT_HOLD = 0.22;
/** Pixels the glint sits above the figure's feet. */
const GLINT_LIFT = 15;

/**
 * Fraction of the aim window the line spends reaching out to the target.
 *
 * It extends, then holds. A line that simply appeared at full length would give
 * the viewer no direction to read, and the whole point of showing it early is
 * that the eye has time to travel down it to whoever is about to die.
 */
const SNAP_FRACTION = 0.45;
/** How far above a unit's feet the shot is taken from and lands. */
const MUZZLE_LIFT = 9;
const IMPACT_LIFT = 7;

/**
 * Seconds the army-wide lock-on plays for when an aimbot lands.
 *
 * The buff itself ramps in over 0.3 s, which is far too quick to register as an
 * event. The sweep runs longer than the ramp on purpose: it is not a readout of
 * the mechanic, it is the announcement of it, and it has to survive a viewer
 * looking down at chat and back up.
 */
const SWEEP_SECONDS = 0.9;
/** Fraction of the sweep the reticles spend snapping shut before they hold. */
const SNAP_SHARE = 0.45;
/**
 * Most aim marks drawn at once, per side.
 *
 * A four-hundred-a-side battle under an aimbot would otherwise put a line on
 * every shooter on the map, which is both a solid red wash — telling the viewer
 * nothing — and hundreds of stroke calls a frame. The cap is generous enough
 * that a skirmish is fully marked and a total war reads as saturated.
 */
const MAX_AIM_MARKS = 90;

export class SightLines {
  readonly container = new Container();

  private readonly shapes = new Graphics();
  private clock = 0;
  /** Seconds left of each side's army-wide lock-on. See `SWEEP_SECONDS`. */
  private readonly sweep: [number, number] = [0, 0];
  /** Newest buff announcement already acted on. */
  private lastSeq = 0;

  constructor(private readonly world: World) {
    this.container.addChild(this.shapes);
    this.container.eventMode = 'none';
  }

  update(dt: number): void {
    this.clock += dt;
    this.shapes.clear();
    this.noteAimbot(dt);

    for (const team of [0, 1] as TeamId[]) {
      const accent = TEAMS[team].accent;
      for (const unit of this.world.unitsOf(team)) {
        if (!unit.alive) continue;
        if ((unit.def as { overwatch?: boolean }).overwatch !== true) continue;

        const target = unit.target;
        const aiming = unit.aimProgress > 0 && target !== null && target.alive;
        if (aiming) this.drawSightline(unit, target, accent);
        else this.drawGlint(unit);
      }
      this.drawAimbot(team);
    }
  }

  /**
   * Catch an aimbot arriving, and start the sweep.
   *
   * Reads the same announcement list the callout does rather than being told by
   * it — the two are independent readers of one fact, so neither has to exist
   * for the other to work, and a page that shows only the battlefield still gets
   * the lock-on.
   */
  private noteAimbot(dt: number): void {
    for (const t of [0, 1] as TeamId[]) {
      if (this.sweep[t] > 0) this.sweep[t] = Math.max(0, this.sweep[t] - dt);
    }
    const list = this.world.buffs.announcements;
    for (let i = list.length - 1; i >= 0; i--) {
      const a = list[i];
      if (a.seq <= this.lastSeq) break;
      if (a.kind === BuffKind.Aimbot) this.sweep[a.team] = SWEEP_SECONDS;
    }
    if (list.length > 0) this.lastSeq = Math.max(this.lastSeq, list[list.length - 1].seq);
  }

  /**
   * Red sights on everything this side is currently shooting at.
   *
   * A unit counts as firing if it has a live target inside its weapon's reach —
   * the same test the replicating pages already use to decide whether to draw a
   * tracer, which is what keeps this identical on every surface without any of
   * it going on the wire.
   */
  private drawAimbot(team: TeamId): void {
    const live = this.world.buffs.remaining(team, BuffKind.Aimbot) > 0;
    const sweeping = this.sweep[team] > 0;
    if (!live && !sweeping) return;

    const red = BUFF_INFO[BuffKind.Aimbot].colour;
    // The sweep opens loud and settles into the quieter ongoing state.
    const swept = sweeping ? this.sweep[team] / SWEEP_SECONDS : 0;
    const emphasis = 0.35 + swept * 0.65;

    let drawn = 0;
    for (const unit of this.world.unitsOf(team)) {
      if (drawn >= MAX_AIM_MARKS) return;
      if (!unit.alive) continue;
      const weapon = unit.def.weapon;
      const target = unit.target;
      if (!weapon || !target || !target.alive) continue;
      if (!unit.inWeaponRange(target, weapon)) continue;
      drawn++;

      const from = gridToScreen(unit.gx, unit.gy, unit.groundElevation + unit.z);
      const to = gridToScreen(
        target.centreX, target.centreY, target.groundElevation + target.z,
      );
      const tx = to.x;
      const ty = to.y - IMPACT_LIFT;

      /*
       * During the sweep the reticle closes from wide open; afterwards it simply
       * sits on the target. The closing is the whole beat — a hundred rings
       * tightening at once is the shot people clip, and a hundred static rings
       * is a rash.
       */
      const ring = sweeping ? 4 + (swept / SNAP_SHARE) * 9 : 4.5;
      this.shapes.ellipse(tx, ty, ring, ring * 0.6)
        .stroke({ color: red, width: 1, alpha: emphasis });
      // Four ticks, so it is a reticle rather than a circle.
      for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]] as const) {
        this.shapes
          .moveTo(tx + dx * ring, ty + dy * ring * 0.6)
          .lineTo(tx + dx * (ring + 3), ty + dy * (ring + 3) * 0.6)
          .stroke({ color: red, width: 1, alpha: emphasis });
      }

      // The line back to whoever is holding the sight, thin and only while the
      // sweep is running — a permanent web of them would bury the battle.
      if (!sweeping) continue;
      this.shapes.moveTo(from.x, from.y - MUZZLE_LIFT).lineTo(tx, ty)
        .stroke({ color: red, width: 1, alpha: swept * 0.4 });
    }
  }

  /**
   * The line, reaching out and then settling.
   *
   * Team-coloured rather than a generic red, because on a two-army broadcast the
   * question a viewer asks first is not "is someone about to be shot" but "is it
   * one of mine". A dark underlay carries it across pale ground — the same trick
   * the replay brackets use, and for the same reason: a one-pixel line over
   * sand is not a line.
   */
  private drawSightline(unit: Unit, target: SimEntity, accent: number): void {
    const from = gridToScreen(unit.gx, unit.gy, unit.groundElevation + unit.z);
    const to = gridToScreen(
      target.centreX, target.centreY, target.groundElevation + target.z,
    );
    const sx = from.x;
    const sy = from.y - MUZZLE_LIFT;
    const tx = to.x;
    const ty = to.y - IMPACT_LIFT;

    const reach = Math.min(1, unit.aimProgress / SNAP_FRACTION);
    const ex = sx + (tx - sx) * reach;
    const ey = sy + (ty - sy) * reach;

    // Brightening as the shot approaches, so the moment it breaks is the moment
    // the line is at its hottest.
    const alpha = 0.3 + unit.aimProgress * 0.55;

    this.shapes.moveTo(sx, sy).lineTo(ex, ey)
      .stroke({ color: 0x06090c, width: 3, alpha: alpha * 0.55 });
    this.shapes.moveTo(sx, sy).lineTo(ex, ey)
      .stroke({ color: accent, width: 1, alpha });

    // The reticle only closes once the line has actually arrived; drawing it
    // early would point at someone the line has not reached yet.
    if (reach < 1) return;
    const ring = 7 - unit.aimProgress * 3;
    this.shapes.ellipse(tx, ty, ring, ring * 0.55)
      .stroke({ color: 0x06090c, width: 3, alpha: 0.5 });
    this.shapes.ellipse(tx, ty, ring, ring * 0.55)
      .stroke({ color: accent, width: 1, alpha: 0.5 + unit.aimProgress * 0.5 });
  }

  /**
   * The idle tell: one hard white flash off the glass.
   *
   * Phase-offset by unit id so a pair on neighbouring ridges never blink
   * together — two marksmen flashing in unison reads as a UI element, one at a
   * time reads as sunlight catching a lens.
   */
  private drawGlint(unit: Unit): void {
    const phase = (this.clock + (unit.id % 17) * 0.31) % GLINT_PERIOD;
    if (phase > GLINT_HOLD) return;

    const t = phase / GLINT_HOLD;
    // Fast on, slow off — a glint is a reflection passing, not a lamp.
    const strength = t < 0.25 ? t / 0.25 : 1 - (t - 0.25) / 0.75;
    const at = gridToScreen(unit.gx, unit.gy, unit.groundElevation + unit.z);
    const x = at.x;
    const y = at.y - GLINT_LIFT;
    const size = 2 + strength * 3;

    this.shapes.moveTo(x - size * 2, y).lineTo(x + size * 2, y)
      .stroke({ color: 0xffffff, width: 1, alpha: strength * 0.85 });
    this.shapes.moveTo(x, y - size).lineTo(x, y + size)
      .stroke({ color: 0xffffff, width: 1, alpha: strength * 0.85 });
    this.shapes.circle(x, y, 1.4).fill({ color: 0xffffff, alpha: strength });
  }
}
