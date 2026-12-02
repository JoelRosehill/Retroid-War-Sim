/**
 * Everything drawn over a replay that says who killed whom, with what.
 *
 * ## The one job
 *
 * Somebody who was not watching should be able to look at the freeze frame and
 * say what happened. That is a higher bar than "shows the moment again", and
 * almost none of it is camera work — it is a line drawn between two units, both
 * of them named, with a weapon and a distance under them.
 *
 * ## Two spaces, two containers
 *
 * `worldLayer` is drawn inside the camera's transform, so the trajectory,
 * nameplates and markers sit on the ground and move with it. `overlay` is
 * screen space: the letterbox, the badge, the slug line and the summary card,
 * none of which should slide around while the camera drifts.
 *
 * ## Why the line persists
 *
 * It draws itself at the round's own speed during the slow section — you watch
 * the shot travel — and then it *stays* for the rest of the clip. A trajectory
 * that faded with the round would be gone by the freeze frame, which is the one
 * frame anybody screenshots. The whole point is that the still image explains
 * itself.
 *
 * ## No colour-only information
 *
 * Every line has a white core and a dash pattern belonging to its weapon class,
 * the killer is marked with a chevron and the victim with a cross, and both
 * carry a name. A viewer who cannot tell the two team colours apart still gets
 * all of it. See `dashFor`.
 */
import { Container, Graphics, Text, TextStyle } from 'pixi.js';
import { TEAMS } from '../core/Config';
import { clamp } from '../core/MathUtils';
import { gridToScreen } from '../iso/Iso';
import { Colors } from '../render/Palette';
import type { KillRecord, WeaponClass } from '../systems/ShotLog';
import type { GameMap } from '../map/GameMap';

/** Screen-space point on the drawn trajectory. */
interface Point { x: number; y: number }

/**
 * How the line for one weapon class is drawn.
 *
 * Exported with the table below because the acceptance test for "you can tell
 * the weapon from the line" is that no two classes share a signature, and that
 * is a claim about this data rather than about any picture. See
 * `tools/headless/killcam.mjs`.
 */
export interface LineStyle {
  /** Core thickness in pixels, before the dark backing pass. */
  width: number;
  /** Dash length and gap; zero dash means a solid line. */
  dash: number;
  gap: number;
  /** Puffs laid along the path — smoke for anything burning fuel. */
  trail: 'none' | 'smoke' | 'motes';
  /** Sideways wobble in pixels, for a rocket that corkscrews. */
  wobble: number;
  /** A beam has no travel: it arrives at full length. */
  instant: boolean;
  /** Drawn instead of a line: a blast ring at the origin with spokes. */
  blast: boolean;
}

/**
 * The per-class table.
 *
 * This is the part that makes a weapon identifiable without a caption, so the
 * differences are deliberately larger than realism would ask for: a sniper's
 * line is one pixel wide and snaps in, a rocket's is four with smoke rolling
 * off it, a beam does not travel at all.
 */
export const TRAJECTORY_STYLES: Record<WeaponClass, LineStyle> = {
  bullet: { width: 2, dash: 5, gap: 4, trail: 'none', wobble: 0, instant: false, blast: false },
  sniper: { width: 2, dash: 14, gap: 3, trail: 'none', wobble: 0, instant: false, blast: false },
  shell: { width: 3, dash: 0, gap: 0, trail: 'smoke', wobble: 0, instant: false, blast: false },
  artillery: { width: 3, dash: 0, gap: 0, trail: 'smoke', wobble: 0, instant: false, blast: false },
  rocket: { width: 4, dash: 0, gap: 0, trail: 'smoke', wobble: 3, instant: false, blast: false },
  plasma: { width: 4, dash: 0, gap: 0, trail: 'motes', wobble: 0, instant: false, blast: false },
  beam: { width: 6, dash: 0, gap: 0, trail: 'none', wobble: 0, instant: true, blast: false },
  orbital: { width: 4, dash: 9, gap: 5, trail: 'none', wobble: 0, instant: false, blast: false },
  explosion: { width: 3, dash: 0, gap: 0, trail: 'none', wobble: 0, instant: true, blast: true },
  crush: { width: 4, dash: 6, gap: 5, trail: 'none', wobble: 0, instant: true, blast: false },
  melee: { width: 3, dash: 4, gap: 4, trail: 'none', wobble: 0, instant: true, blast: false },
  other: { width: 3, dash: 6, gap: 5, trail: 'none', wobble: 0, instant: false, blast: false },
};

/** Human wording for the slug line. Names the act, not the projectile kind. */
const CLASS_WORDS: Record<WeaponClass, string> = {
  bullet: 'RIFLE FIRE', sniper: 'AIMED SHOT', shell: 'DIRECT FIRE',
  artillery: 'ARTILLERY', rocket: 'ROCKET', plasma: 'PLASMA',
  beam: 'BEAM', orbital: 'FROM ORBIT', explosion: 'BLAST',
  crush: 'CRUSHED', melee: 'CLOSE QUARTERS', other: 'DESTROYED',
};

/**
 * Bars top and bottom, as a share of frame height.
 *
 * Thin, because the map is the thing being watched — but never thinner than
 * the slug line that lives inside the bottom one. The first version sized the
 * bar from the frame alone and wrote the slug above it, and on a tall broadcast
 * frame the second line landed half inside the bar: gold text on near-black,
 * cut across the middle. Caught in a screenshot, which is the only way that
 * kind of thing is ever caught.
 */
const LETTERBOX = 0.045;
/** Enough for two lines of slug at the sizes below. */
const LETTERBOX_MIN = 62;
/** White core drawn over every trajectory, so allegiance is never the only cue. */
const CORE = 0xffffff;
const PLATE = 0x080a0c;
/** The warning red a friendly-fire slug is set in. */
const FRIENDLY_FIRE = 0xe86a4a;

/**
 * Screen pixels per tile of altitude, matching the world's own projection.
 *
 * Imported as a number rather than derived, because the trajectory has to lie
 * on the same ground the units are standing on — a line that used a different
 * elevation scale would float above the terraces it crosses.
 */
const ELEVATION = 16;

export class KillCam {
  readonly worldLayer = new Container();
  readonly overlay = new Container();

  private readonly path = new Graphics();
  private readonly marks = new Graphics();
  private readonly bars = new Graphics();
  private readonly card = new Graphics();
  private readonly badge = new Graphics();

  private readonly killerPlate = new Graphics();
  private readonly killerName: Text;
  private readonly victimPlate = new Graphics();
  private readonly victimName: Text;
  private readonly slugTop: Text;
  private readonly slugSub: Text;
  private readonly counter: Text;
  private readonly cardLines: Text[] = [];
  private readonly distanceLabel: Text;

  private kill: KillRecord | null = null;
  /**
   * Which side of the frame the summary card sits on.
   *
   * Chosen per replay from where the victim is, because the card is the one
   * thing on screen large enough to bury a nameplate — and it buried exactly
   * the one that matters, the victim's, in the first frame anybody looked at.
   * The card and the body it describes do not share a corner.
   */
  private cardLeft = false;
  private points: Point[] = [];
  /** Cumulative screen length at each point, for drawing a partial line. */
  private lengths: number[] = [];
  private total = 0;
  private frameW = 1920;
  private frameH = 1080;
  private reduced = false;
  /**
   * Where the fire came from, when the shooter is outside the frame.
   *
   * A capital ship firing across the map, or a rod dropped from orbit, cannot
   * be held in the same picture as the infantryman it killed without zooming
   * out until neither is visible. The honest alternative is to frame the impact
   * and say, on the edge of the picture, which way to look and how far.
   */
  private incoming: { dx: number; dy: number; label: string } | null = null;
  private readonly incomingLabel: Text;

  constructor(private readonly map: GameMap) {
    this.worldLayer.addChild(this.path, this.marks,
      this.killerPlate, this.victimPlate);
    this.killerName = plateText(11);
    this.victimName = plateText(11);
    this.distanceLabel = plateText(10);
    this.worldLayer.addChild(this.killerName, this.victimName, this.distanceLabel);

    this.slugTop = plateText(20);
    this.slugTop.anchor.set(0, 0.5);
    this.slugSub = plateText(13);
    this.slugSub.anchor.set(0, 0.5);
    this.counter = plateText(34);
    this.counter.anchor.set(1, 0.5);
    this.incomingLabel = plateText(12);
    this.incomingLabel.anchor.set(0.5, 0.5);
    for (let i = 0; i < 5; i++) {
      const line = plateText(11);
      line.anchor.set(0, 0.5);
      this.cardLines.push(line);
    }
    this.overlay.addChild(this.bars, this.badge, this.card,
      this.slugTop, this.slugSub, this.counter, this.incomingLabel,
      ...this.cardLines);
    this.overlay.eventMode = 'none';
    this.worldLayer.visible = false;
    this.overlay.visible = false;
  }

  resize(width: number, height: number): void {
    this.frameW = width;
    this.frameH = height;
  }

  /**
   * Point at a shooter the frame cannot hold.
   *
   * `dx`/`dy` are a direction in *screen* axes, already converted from the
   * isometric grid by the caller — the arrow has to point where the shooter is
   * on the picture, and on this projection that is not the same direction as
   * north-east on the map.
   */
  setIncoming(from: { dx: number; dy: number; label: string } | null): void {
    this.incoming = from;
  }

  /** Reduced motion removes the movement, never the information. See §13. */
  setReducedMotion(reduced: boolean): void { this.reduced = reduced; }

  /**
   * Take a kill and precompute its screen-space path.
   *
   * `centre` is where the replay's camera will sit, which this needs only to
   * keep the summary card out of the victim's corner.
   *
   * Done once rather than per frame because the path is fixed the moment the
   * shot is recorded: the samples are world coordinates and the camera
   * transform is applied to the whole container, so the polyline never has to
   * be rebuilt while the replay runs.
   */
  begin(kill: KillRecord | null, centre: { gx: number; gy: number }): void {
    this.kill = kill;
    this.points = [];
    this.lengths = [];
    this.total = 0;
    this.worldLayer.visible = kill !== null;
    this.overlay.visible = true;
    this.path.clear();
    this.marks.clear();
    if (!kill) {
      this.slugTop.text = '';
      this.slugSub.text = '';
      this.counter.text = '';
      this.card.clear();
      for (const line of this.cardLines) line.text = '';
      return;
    }

    const samples = kill.shot.samples;
    for (let i = 0; i + 3 < samples.length; i += 4) {
      this.points.push(this.project(samples[i + 1], samples[i + 2], samples[i + 3]));
    }
    /*
     * A recorded path can be a single point — a contact charge, a crush, a beam
     * that never travelled. The muzzle and the impact are always known, so they
     * are the fallback, and a two-point line is a perfectly good trajectory.
     */
    if (this.points.length < 2) {
      this.points = [
        this.project(kill.shot.ox, kill.shot.oy, kill.shot.oz),
        this.project(kill.shot.ix, kill.shot.iy, kill.shot.iz),
      ];
    }

    this.lengths.push(0);
    for (let i = 1; i < this.points.length; i++) {
      const a = this.points[i - 1];
      const b = this.points[i];
      this.total += Math.hypot(b.x - a.x, b.y - a.y);
      this.lengths.push(this.total);
    }

    /*
     * A victim in the right half of the shot pushes the card to the left.
     *
     * Screen axes, not grid axes: on this projection a unit that is north-east
     * on the map is to the *left* on the picture, so asking which side of the
     * frame something is on means asking about `u - v`, not about `u`.
     */
    this.cardLeft = (kill.victim.x - centre.gx) - (kill.victim.y - centre.gy) > 0;
    this.writeSlug(kill);
    this.writeCard(kill);
  }

  /**
   * Draw one frame.
   *
   * @param draw how much of the trajectory is in, 0 to 1.
   * @param sinceImpact seconds of clip time since the round landed; negative
   *   before it lands. Drives the death cross and the multi-kill counter.
   * @param labels 0 to 1 fade for the nameplates and the slug.
   * @param card 0 to 1 fade for the summary card, up only on the freeze frame.
   * @param time real seconds since the replay began, for the pulsing badge.
   */
  update(draw: number, sinceImpact: number, labels: number, card: number, time: number): void {
    this.drawFrame(labels, card, time);
    const kill = this.kill;
    if (!kill) return;

    this.drawTrajectory(kill, clamp(draw, 0, 1));
    this.drawParticipants(kill, sinceImpact, labels);
    this.drawCounter(kill, sinceImpact);
  }

  stop(): void {
    this.kill = null;
    this.worldLayer.visible = false;
    this.overlay.visible = false;
    this.path.clear();
    this.marks.clear();
  }

  /** Grid to screen, on the ground the units are standing on. */
  private project(gx: number, gy: number, z: number): Point {
    const ground = this.map.elevationAt(gx | 0, gy | 0);
    // The sample's own z is an altitude above that ground, exactly as the
    // simulation stores it; adding them is what makes an arc rise over a ridge
    // instead of sinking into it.
    const at = gridToScreen(gx, gy, ground);
    return { x: at.x, y: at.y - z * ELEVATION };
  }

  private drawTrajectory(kill: KillRecord, draw: number): void {
    const style = TRAJECTORY_STYLES[kill.weapon.class];
    const colour = kill.killer ? TEAMS[kill.killer.team].accent : Colors.hudGold;
    this.path.clear();

    if (style.blast) {
      this.drawBlast(kill, draw, colour);
      return;
    }

    const shown = style.instant ? 1 : draw;
    const upto = this.total * shown;
    const line = this.pathUpTo(upto, style.wobble);
    if (line.length < 2) return;

    /*
     * Three passes: a dark backing, the team colour, then a white core.
     *
     * The backing is what makes the line survive being drawn over pale sand,
     * and the core is what makes it readable for somebody who cannot separate
     * the two team colours. Neither is decoration.
     */
    this.stroke(line, style, 0x06090c, style.width + 3, 0.65);
    this.stroke(line, style, colour, style.width, 1);
    this.stroke(line, style, CORE, Math.max(1, style.width - 2), 0.9);

    if (style.trail !== 'none') this.drawTrail(line, style.trail, colour);

    // The head, while it is still travelling.
    if (!style.instant && draw < 1 && line.length > 0) {
      const head = line[line.length - 1];
      this.path.circle(head.x, head.y, style.width + 2)
        .fill({ color: CORE, alpha: 0.95 });
      this.path.circle(head.x, head.y, style.width + 5)
        .stroke({ color: colour, width: 2, alpha: 0.7 });
    }

    // The muzzle flash fires with the first of the line, not before it.
    if (draw > 0 && this.points.length > 0) {
      const from = this.points[0];
      const flash = clamp(1 - draw * 4, 0, 1);
      if (flash > 0) {
        this.path.circle(from.x, from.y, 4 + flash * 9)
          .fill({ color: Colors.muzzle, alpha: 0.55 * flash });
      }
    }

    if (draw >= 1) this.drawDistance(kill, line);
  }

  /**
   * A charge that went off where it stood: a ring on the ground and a spoke to
   * each body, which is the only honest way to draw a weapon that has no line.
   */
  private drawBlast(kill: KillRecord, draw: number, colour: number): void {
    const centre = this.project(kill.shot.ix, kill.shot.iy, 0);
    const radius = Math.max(1, kill.weapon.splash);
    // The blast ring is drawn as the isometric ellipse it actually is, so the
    // viewer can see exactly who was standing inside it.
    const rx = radius * 32;
    const ry = radius * 16;
    const grow = this.reduced ? 1 : clamp(draw * 1.6, 0, 1);
    this.path.ellipse(centre.x, centre.y, rx * grow, ry * grow)
      .stroke({ color: 0x06090c, width: 5, alpha: 0.5 });
    this.path.ellipse(centre.x, centre.y, rx * grow, ry * grow)
      .stroke({ color: colour, width: 3, alpha: 0.85 });

    if (draw < 0.35) return;
    const spoke = (to: { x: number; y: number }): void => {
      this.path.moveTo(centre.x, centre.y).lineTo(to.x, to.y)
        .stroke({ color: 0x06090c, width: 5, alpha: 0.45 });
      this.path.moveTo(centre.x, centre.y).lineTo(to.x, to.y)
        .stroke({ color: CORE, width: 2, alpha: 0.8 });
    };
    spoke(this.project(kill.victim.x, kill.victim.y, kill.victim.z));
    for (const other of kill.alsoKilled) {
      spoke(this.project(other.x, other.y, other.z));
    }
  }

  /** Stroke a polyline, dashed or solid, in one pass. */
  private stroke(
    line: Point[], style: LineStyle, colour: number, width: number, alpha: number,
  ): void {
    if (style.dash <= 0) {
      this.path.moveTo(line[0].x, line[0].y);
      for (let i = 1; i < line.length; i++) this.path.lineTo(line[i].x, line[i].y);
      this.path.stroke({ color: colour, width, alpha });
      return;
    }

    let carry = 0;
    let on = true;
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1];
      const b = line[i];
      const span = Math.hypot(b.x - a.x, b.y - a.y);
      let walked = 0;
      while (walked < span) {
        const want = (on ? style.dash : style.gap) - carry;
        const step = Math.min(want, span - walked);
        if (on) {
          const t0 = walked / span;
          const t1 = (walked + step) / span;
          this.path
            .moveTo(a.x + (b.x - a.x) * t0, a.y + (b.y - a.y) * t0)
            .lineTo(a.x + (b.x - a.x) * t1, a.y + (b.y - a.y) * t1);
        }
        walked += step;
        carry += step;
        if (carry >= (on ? style.dash : style.gap)) { on = !on; carry = 0; }
      }
    }
    this.path.stroke({ color: colour, width, alpha });
  }

  /** Smoke or motes laid along the path, dithered rather than blurred. */
  private drawTrail(line: Point[], kind: 'smoke' | 'motes', colour: number): void {
    const step = kind === 'smoke' ? 11 : 7;
    let walked = 0;
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1];
      const b = line[i];
      const span = Math.hypot(b.x - a.x, b.y - a.y);
      for (let d = 0; d < span; d += step) {
        walked += step;
        const t = d / Math.max(1, span);
        const x = a.x + (b.x - a.x) * t;
        const y = a.y + (b.y - a.y) * t;
        // Puffs alternate side and grow toward the muzzle end, which is what
        // makes a rocket's trail read as billowing rather than as a stripe.
        const side = (walked / step) % 2 === 0 ? 1 : -1;
        const size = kind === 'smoke' ? 2 + ((walked / step) % 3) : 1.5;
        this.path.circle(x + side * size, y - size * 0.5, size)
          .fill({
            color: kind === 'smoke' ? Colors.smokeLight : colour,
            alpha: kind === 'smoke' ? 0.35 : 0.5,
          });
      }
    }
  }

  /** Ticks along the line with the tile count at its midpoint. */
  private drawDistance(kill: KillRecord, line: Point[]): void {
    if (line.length < 2 || kill.weapon.class === 'crush') {
      this.distanceLabel.visible = false;
      return;
    }
    /*
     * The midpoint by length, not the middle element of the array.
     *
     * A hitscan shot has exactly two samples, so "the middle element" is the
     * impact — which put `10 TILES` on top of the victim's own nameplate and
     * left the line itself unlabelled. Walking the polyline costs nothing and
     * is right for an arc as well as for a straight line.
     */
    const mid = pointAlong(line, 0.5);
    this.distanceLabel.visible = true;
    this.distanceLabel.text = `${kill.distance.toFixed(0)} TILES`;
    this.distanceLabel.anchor.set(0.5, 0.5);
    /*
     * Below the line, not above it.
     *
     * Above puts it in the same band as both nameplates, which sit over their
     * units' heads — and on a short shot the three of them land on top of each
     * other. Nothing else is drawn under the trajectory.
     */
    this.distanceLabel.position.set(Math.round(mid.x), Math.round(mid.y + 16));
  }

  /**
   * Walk the polyline to a given length, optionally wobbling it sideways.
   *
   * The wobble is applied here rather than baked into the samples so the
   * recorded path stays the path the round actually flew — a rocket corkscrews
   * on screen because rockets look like that, not because the simulation
   * pretended it did.
   */
  private pathUpTo(upto: number, wobble: number): Point[] {
    const out: Point[] = [];
    if (this.points.length === 0) return out;
    for (let i = 0; i < this.points.length; i++) {
      const at = this.lengths[i];
      if (at > upto) {
        const prev = this.points[i - 1];
        if (!prev) break;
        const span = at - this.lengths[i - 1];
        const t = span > 0 ? (upto - this.lengths[i - 1]) / span : 0;
        out.push({
          x: prev.x + (this.points[i].x - prev.x) * t,
          y: prev.y + (this.points[i].y - prev.y) * t,
        });
        break;
      }
      const point = this.points[i];
      if (wobble > 0 && i > 0 && i < this.points.length - 1) {
        const phase = Math.sin(i * 1.9) * wobble;
        out.push({ x: point.x, y: point.y + phase });
      } else {
        out.push(point);
      }
    }
    return out;
  }

  /** Chevron over the killer, cross over the victim, names over both. */
  private drawParticipants(kill: KillRecord, sinceImpact: number, fade: number): void {
    this.marks.clear();
    const killerColour = kill.killer ? TEAMS[kill.killer.team].accent : Colors.hudGold;
    const victimColour = TEAMS[kill.victim.team].accent;

    if (kill.killer) {
      const at = this.project(kill.killer.x, kill.killer.y, kill.killer.z);
      this.outline(at, killerColour, 12);
      // A chevron, so the killer is identifiable without reading the colour.
      this.marks
        .poly([at.x - 7, at.y - 30, at.x, at.y - 22, at.x + 7, at.y - 30])
        .fill({ color: killerColour, alpha: fade });
      this.nameplate(this.killerPlate, this.killerName,
        kill.killer.donor ? `${kill.killer.donor}'S ${shortName(kill.killer.name)}`
          : kill.killer.name.toUpperCase(),
        at.x, at.y - 44, killerColour, fade);
    } else {
      this.killerPlate.clear();
      this.killerName.text = '';
    }

    const victimAt = this.project(kill.victim.x, kill.victim.y, kill.victim.z);
    this.outline(victimAt, victimColour, 11);
    this.nameplate(this.victimPlate, this.victimName,
      kill.victim.donor ? `${kill.victim.donor}'S ${shortName(kill.victim.name)}`
        : kill.victim.name.toUpperCase(),
      victimAt.x, victimAt.y - 40, victimColour, fade);

    /*
     * The cross stamps on at the moment of death, not before it.
     *
     * Marking a unit as dead while it is still standing is the single most
     * confusing thing this overlay could do — the viewer reads the outcome
     * before the shot lands and the whole beat is spent.
     */
    if (sinceImpact >= 0) {
      const punch = this.reduced ? 1 : clamp(sinceImpact / 0.14, 0, 1);
      const r = 9 + (1 - punch) * 16;
      const y = victimAt.y - 8;
      this.marks
        .moveTo(victimAt.x - r, y - r).lineTo(victimAt.x + r, y + r)
        .moveTo(victimAt.x + r, y - r).lineTo(victimAt.x - r, y + r)
        .stroke({ color: 0x06090c, width: 6, alpha: 0.6 });
      this.marks
        .moveTo(victimAt.x - r, y - r).lineTo(victimAt.x + r, y + r)
        .moveTo(victimAt.x + r, y - r).lineTo(victimAt.x - r, y + r)
        .stroke({ color: victimColour, width: 3, alpha: 0.95 });

      for (const other of kill.alsoKilled) {
        if (this.kill && other.at - kill.at > sinceImpact) continue;
        const p = this.project(other.x, other.y, other.z);
        const c = TEAMS[other.team].accent;
        this.marks
          .moveTo(p.x - 7, p.y - 15).lineTo(p.x + 7, p.y - 1)
          .moveTo(p.x + 7, p.y - 15).lineTo(p.x - 7, p.y - 1)
          .stroke({ color: 0x06090c, width: 5, alpha: 0.55 });
        this.marks
          .moveTo(p.x - 7, p.y - 15).lineTo(p.x + 7, p.y - 1)
          .moveTo(p.x + 7, p.y - 15).lineTo(p.x - 7, p.y - 1)
          .stroke({ color: c, width: 2, alpha: 0.9 });
      }
    }
  }

  /**
   * A bright ring around a participant.
   *
   * Drawn in the overlay layer, which sits above the terrain and every prop, so
   * a unit standing behind a rock or below a terrace is still found by the eye.
   * That is the x-ray the brief asks for, arrived at by layering rather than by
   * a stencil pass: the replay already draws its own actors above the map.
   */
  private outline(at: Point, colour: number, radius: number): void {
    this.marks.circle(at.x, at.y - 8, radius + 2)
      .stroke({ color: 0x06090c, width: 5, alpha: 0.5 });
    this.marks.circle(at.x, at.y - 8, radius)
      .stroke({ color: colour, width: 2, alpha: 0.9 });
  }

  private nameplate(
    plate: Graphics, text: Text, label: string,
    x: number, y: number, colour: number, fade: number,
  ): void {
    text.text = label;
    text.anchor.set(0.5, 0.5);
    text.position.set(Math.round(x), Math.round(y));
    text.alpha = fade;
    const width = Math.ceil(text.width) + 14;
    plate.clear()
      .roundRect(Math.round(x - width / 2), Math.round(y - 9), width, 18, 2)
      .fill({ color: PLATE, alpha: 0.85 * fade })
      .rect(Math.round(x - width / 2), Math.round(y + 7), width, 2)
      .fill({ color: colour, alpha: 0.9 * fade });
  }

  /** `×1 ×2 ×3` in the corner, one number per body, each punching in. */
  private drawCounter(kill: KillRecord, sinceImpact: number): void {
    if (kill.alsoKilled.length === 0 || sinceImpact < 0) {
      this.counter.text = '';
      return;
    }
    let count = 1;
    for (const other of kill.alsoKilled) {
      if (other.at - kill.at <= sinceImpact) count++;
    }
    this.counter.text = `×${count}`;
    this.counter.style.fill = Colors.hudGold;
    const punch = this.reduced ? 1 : clamp((sinceImpact % 1) / 0.12, 0, 1);
    this.counter.scale.set(1 + (1 - punch) * 0.25);
    this.counter.position.set(
      this.frameW - 34,
      Math.max(LETTERBOX_MIN, Math.round(this.frameH * LETTERBOX)) + 46,
    );
  }

  /** `REPLAY ▸ KILLER → VICTIM` over `WEAPON · N TILES`. */
  private writeSlug(kill: KillRecord): void {
    const killer = kill.killer?.donor
      ? `${kill.killer.donor}'S ${shortName(kill.killer.name)}`
      : (kill.killer?.name ?? kill.sourceLabel ?? 'UNKNOWN').toUpperCase();
    const victim = kill.alsoKilled.length > 0
      ? `×${1 + kill.alsoKilled.length}`
      : (kill.victim.donor
        ? `${kill.victim.donor}'S ${shortName(kill.victim.name)}`
        : kill.victim.name.toUpperCase());

    this.slugTop.text = `REPLAY  ▸  ${killer}  →  ${victim}`;
    this.slugTop.style.fill = kill.friendlyFire ? FRIENDLY_FIRE : 0xf4f7fa;

    const parts: string[] = [];
    if (kill.weapon.class !== 'crush') parts.push(`${kill.distance.toFixed(0)} TILES`);
    parts.push(kill.weapon.name.toUpperCase());
    if (kill.weapon.splash > 0) parts.push(`${kill.weapon.splash.toFixed(1)} TILE SPLASH`);
    else parts.push(CLASS_WORDS[kill.weapon.class]);
    if (!kill.killerAlive) parts.push('POSTHUMOUS');
    if (kill.friendlyFire) parts.push('FRIENDLY FIRE');
    if (kill.revenge) parts.push('REVENGE');
    this.slugSub.text = parts.join(' · ');
    this.slugSub.style.fill = kill.friendlyFire ? FRIENDLY_FIRE : Colors.hudGold;
  }

  /** The corner card shown under the freeze frame. */
  private writeCard(kill: KillRecord): void {
    const minutes = Math.floor(kill.at / 60);
    const seconds = Math.floor(kill.at % 60);
    const stamp = `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
    const killer = kill.killer?.donor
      ? `${kill.killer.donor}'S ${shortName(kill.killer.name)}`
      : (kill.killer?.name ?? kill.sourceLabel ?? 'UNKNOWN').toUpperCase();

    const lines = [
      `KILL  ·  ${stamp}`,
      killer,
      `  ↓  ${kill.weapon.name.toUpperCase()}`
        + (kill.weapon.class === 'crush' ? '' : ` · ${kill.distance.toFixed(0)} TILES`),
      kill.alsoKilled.length > 0
        ? `${kill.victim.name.toUpperCase()}  +${kill.alsoKilled.length} MORE`
        : kill.victim.name.toUpperCase(),
      kill.assists.length > 0
        ? `ASSIST: ${kill.assists[0].name.toUpperCase()} (${kill.assists[0].damage} DMG)`
        : '',
    ];
    for (let i = 0; i < this.cardLines.length; i++) {
      this.cardLines[i].text = lines[i] ?? '';
      this.cardLines[i].style.fill = i === 0 ? Colors.hudGold
        : i === 2 ? 0x9fb4c4 : 0xf4f7fa;
    }
  }

  /** Letterbox, badge, slug and card — everything in screen space. */
  private drawFrame(labels: number, card: number, time: number): void {
    const bar = Math.max(LETTERBOX_MIN, Math.round(this.frameH * LETTERBOX));
    this.bars.clear()
      .rect(0, 0, this.frameW, bar).fill({ color: 0x05070a, alpha: 0.92 })
      .rect(0, this.frameH - bar, this.frameW, bar).fill({ color: 0x05070a, alpha: 0.92 });

    /*
     * A vignette, drawn as four flat bands rather than a gradient.
     *
     * Nothing in this game is allowed a gradient — see the rendering rules — so
     * the focus pull is four rectangles of increasing darkness at the edges,
     * which at broadcast size reads as exactly the same thing.
     */
    for (let i = 0; i < 3; i++) {
      const inset = i * 26;
      const alpha = 0.05;
      this.bars
        .rect(0, bar + inset, this.frameW, 26).fill({ color: 0x05070a, alpha })
        .rect(0, this.frameH - bar - inset - 26, this.frameW, 26)
        .fill({ color: 0x05070a, alpha });
    }

    // The badge: a dot that pulses slowly, and the word.
    const pulse = this.reduced ? 0.8 : 0.55 + 0.45 * Math.sin(time * 3.4);
    this.badge.clear()
      .circle(26, bar + 22, 6).fill({ color: 0xe8503a, alpha: pulse })
      .circle(26, bar + 22, 9).stroke({ color: 0xe8503a, width: 1, alpha: 0.4 });

    // Inside the bar, which is what the bar is for.
    const slugY = this.frameH - bar + 21;
    this.slugTop.position.set(28, slugY);
    this.slugTop.alpha = labels;
    this.slugSub.position.set(28, slugY + 23);
    this.slugSub.alpha = labels;

    this.drawIncoming(labels, bar);

    this.card.clear();
    const show = card > 0.01;
    for (const line of this.cardLines) line.alpha = show ? card : 0;
    if (!show) return;

    let width = 190;
    for (const line of this.cardLines) width = Math.max(width, Math.ceil(line.width) + 24);
    const height = 22 + this.cardLines.filter((l) => l.text !== '').length * 17;
    const x = this.cardLeft ? 26 : this.frameW - width - 26;
    const y = bar + 66;
    this.card
      .roundRect(x, y, width, height, 3).fill({ color: PLATE, alpha: 0.9 * card })
      .roundRect(x, y, width, height, 3)
      .stroke({ color: Colors.hudGold, width: 1, alpha: 0.5 * card });
    let row = y + 16;
    for (const line of this.cardLines) {
      if (line.text === '') continue;
      line.position.set(x + 12, row);
      row += 17;
    }
  }

  /** An arrow on the frame edge, pointing at fire from outside it. */
  private drawIncoming(fade: number, bar: number): void {
    const from = this.incoming;
    if (!from || fade <= 0.01) {
      this.incomingLabel.visible = false;
      return;
    }
    const len = Math.hypot(from.dx, from.dy) || 1;
    const ux = from.dx / len;
    const uy = from.dy / len;
    // Placed on an inset ellipse rather than at a true edge intersection: the
    // arrow is a signpost, not a measurement, and this keeps it clear of the
    // letterbox and the slug line at every aspect ratio.
    const cx = this.frameW / 2;
    const cy = this.frameH / 2;
    const x = cx + ux * (this.frameW / 2 - 90);
    const y = cy + uy * (this.frameH / 2 - bar - 80);

    const angle = Math.atan2(uy, ux);
    const tip = { x: x + Math.cos(angle) * 16, y: y + Math.sin(angle) * 16 };
    const left = { x: x + Math.cos(angle + 2.5) * 14, y: y + Math.sin(angle + 2.5) * 14 };
    const right = { x: x + Math.cos(angle - 2.5) * 14, y: y + Math.sin(angle - 2.5) * 14 };
    this.badge
      .poly([tip.x, tip.y, left.x, left.y, right.x, right.y])
      .fill({ color: Colors.hudGold, alpha: 0.95 * fade })
      .poly([tip.x, tip.y, left.x, left.y, right.x, right.y])
      .stroke({ color: 0x06090c, width: 2, alpha: 0.6 * fade });

    this.incomingLabel.visible = true;
    this.incomingLabel.text = from.label;
    this.incomingLabel.alpha = fade;
    this.incomingLabel.style.fill = Colors.hudGold;
    this.incomingLabel.position.set(
      Math.round(clamp(x, 90, this.frameW - 90)),
      Math.round(clamp(y + 22, bar + 20, this.frameH - bar - 20)),
    );
  }
}

/** The point a given fraction of the way along a polyline, by length. */
function pointAlong(line: Point[], t: number): Point {
  let total = 0;
  for (let i = 1; i < line.length; i++) {
    total += Math.hypot(line[i].x - line[i - 1].x, line[i].y - line[i - 1].y);
  }
  let want = total * t;
  for (let i = 1; i < line.length; i++) {
    const span = Math.hypot(line[i].x - line[i - 1].x, line[i].y - line[i - 1].y);
    if (want <= span || i === line.length - 1) {
      const f = span > 0 ? want / span : 0;
      return {
        x: line[i - 1].x + (line[i].x - line[i - 1].x) * f,
        y: line[i - 1].y + (line[i].y - line[i - 1].y) * f,
      };
    }
    want -= span;
  }
  return line[line.length - 1];
}

/** Trim a display name down to what fits over a soldier's head. */
function shortName(name: string): string {
  // Hero names arrive as `[DONOR] GOLDEN TANK`; the donor is already shown
  // separately in every place this is used, so only the chassis is wanted.
  const bracket = name.indexOf(']');
  return (bracket >= 0 ? name.slice(bracket + 1) : name).trim().toUpperCase();
}

function plateText(size: number): Text {
  return new Text({
    text: '',
    style: new TextStyle({
      fontFamily: 'monospace', fontSize: size, fontWeight: 'bold',
      fill: 0xf4f7fa, letterSpacing: 1,
    }),
  });
}
