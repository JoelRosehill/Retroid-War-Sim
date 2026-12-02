/**
 * The firing computer's marks, drawn on the ground it is about to ruin.
 *
 * The screen-space half of BLACKOUT — the blue filter, the header, the donor's
 * name — is `BlackoutOverlay`. This is the half that lives in the world, so it
 * moves with the camera and lands exactly on the tiles the pulse will take.
 *
 * ## Why the crosshair is drawn before the shot and not after
 *
 * Everything expensive in this game telegraphs: the orbital strike draws its
 * circle for five seconds, the mothership's lance lights its line, the nuke
 * counts down out loud. The reason is the same every time and it is not
 * fairness — nothing in the game evades any of these — it is that a viewer who
 * can see what is about to happen has something to feel about it. A pulse that
 * simply goes off is a flash; a crosshair settling over a tank park while the
 * seconds run out is an event.
 *
 * ## Three states, and they have to be told apart at a glance
 *
 *  · **Queued** — a thin dashed ring, dim. This is ground the computer has
 *    picked but has not reached yet.
 *  · **Locking** — the ring tightens from wide to exact over `LOCK_SECONDS`,
 *    the crosshair arms cut in, and it flashes faster the closer it gets.
 *  · **Spent** — a hard broken ring with the count of what it ruined stamped in
 *    the middle. It stays for the rest of the sequence, so by the last pulse
 *    the audience is looking at a map with four holes in it and a number in
 *    each.
 */
import { Container, Graphics, Text, TextStyle } from 'pixi.js';
import { gridToScreen } from '../iso/Iso';
import { TILE_W } from '../core/Config';
import { LOCK_SECONDS, PULSE_RADIUS, type BlackoutRun } from '../systems/Blackout';
import type { World } from '../systems/World';

/** The tier's colour: a cold instrument blue, not a team colour. */
const SCAN = 0x4de3ff;
const SCAN_BRIGHT = 0xeafbff;
/** And the colour a spent mark turns, so ruined ground reads as done. */
const SPENT = 0xff7a3d;
/** Segments in a ring. Enough to read as a circle, few enough to read as digital. */
const SEGMENTS = 48;

export class BlackoutView {
  readonly container = new Container();
  private readonly marks = new Graphics();
  private readonly labels: Text[] = [];
  private phase = 0;
  private readonly reduced = typeof matchMedia === 'function'
    && matchMedia('(prefers-reduced-motion: reduce)').matches;

  constructor(private readonly world: World) {
    this.container.addChild(this.marks);
    this.container.eventMode = 'none';
    this.container.visible = false;
  }

  update(dt: number): void {
    const run = this.world.blackout.view;
    this.container.visible = run !== null;
    this.marks.clear();
    if (!run) {
      for (const label of this.labels) label.visible = false;
      return;
    }
    this.phase += dt;

    for (let i = 0; i < run.targets.length; i++) {
      const target = run.targets[i];
      const ground = this.world.map.elevationAt(target.gx | 0, target.gy | 0);
      const at = gridToScreen(target.gx, target.gy, ground);
      const active = i === run.index && (run.phase === 'lock' || run.phase === 'fire');

      if (target.fired) this.spent(at.x, at.y, i, target.ruined);
      else if (active) this.locking(at.x, at.y, run, i);
      else this.queued(at.x, at.y);
    }
    for (let i = run.targets.length; i < this.labels.length; i++) {
      this.labels[i].visible = false;
    }
  }

  /**
   * Ground the computer has chosen and not yet reached.
   *
   * Dim and dashed, because the only thing it has to say is "this one is on the
   * list". Every pixel it spends beyond that competes with the crosshair that
   * is actually live.
   */
  private queued(x: number, y: number): void {
    this.ring(x, y, PULSE_RADIUS, SCAN, 0.3, 2, 2);
    this.marks.circle(x, y, 3).fill({ color: SCAN, alpha: 0.4 });
  }

  /**
   * The crosshair settling.
   *
   * The ring comes in from twice the pulse radius to exactly the pulse radius,
   * so the size it stops at is the truth about how much ground is about to go —
   * a telegraph that lied about its own footprint would be worse than none.
   */
  private locking(x: number, y: number, run: BlackoutRun, index: number): void {
    const t = run.phase === 'fire' ? 1 : run.progress;
    const radius = PULSE_RADIUS * (2 - t);
    /*
     * Capped at four hertz, and off entirely under reduced motion.
     *
     * The same rule the apocalypse sequence works under. A lock that blinks
     * faster as it closes is the obvious way to build tension and it is also
     * the way to build a strobe, so the rate is fixed and only the depth of the
     * pulse changes.
     */
    const beat = this.reduced ? 1 : 0.72 + 0.28 * Math.sin(this.phase * 8);
    this.ring(x, y, radius, SCAN_BRIGHT, 0.85 * beat, 3, 0);
    this.ring(x, y, PULSE_RADIUS, SCAN, 0.5, 1.5, 3);

    // Arms, cut back from the centre so the ground under the mark stays visible.
    const arm = radius * TILE_W * 0.5;
    const gap = 10;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      this.marks
        .moveTo(x + dx * gap, y + dy * gap * 0.5)
        .lineTo(x + dx * arm, y + dy * arm * 0.5)
        .stroke({ color: SCAN_BRIGHT, width: 2, alpha: 0.8 * beat });
    }

    const seconds = Math.max(0, LOCK_SECONDS * (1 - run.progress));
    this.label(index, x, y, run.phase === 'fire' ? 'FIRING' : seconds.toFixed(1), SCAN_BRIGHT);
  }

  /** Ground that has already been taken, and how much was in it. */
  private spent(x: number, y: number, index: number, ruined: number): void {
    this.ring(x, y, PULSE_RADIUS, SPENT, 0.55, 2, 4);
    this.marks
      .moveTo(x - 9, y - 4.5).lineTo(x + 9, y + 4.5)
      .stroke({ color: SPENT, width: 2, alpha: 0.7 })
      .moveTo(x - 9, y + 4.5).lineTo(x + 9, y - 4.5)
      .stroke({ color: SPENT, width: 2, alpha: 0.7 });
    this.label(index, x, y, `${Math.max(0, ruined)} RUINED`, SPENT);
  }

  /**
   * A flat isometric ring, drawn as segments.
   *
   * Segments rather than an `ellipse` stroke for the same reason the casualty
   * clock is: this has to be a circle lying *on the ground*, and it has to be
   * able to break into dashes, which a primitive cannot do.
   *
   * @param dash segments drawn per segment skipped; 0 draws a solid ring.
   */
  private ring(
    x: number, y: number, tiles: number, colour: number,
    alpha: number, width: number, dash: number,
  ): void {
    const rx = tiles * TILE_W * 0.5;
    const ry = rx * 0.5;
    for (let i = 0; i < SEGMENTS; i++) {
      if (dash > 0 && i % (dash + 1) === 0) continue;
      const a0 = (i / SEGMENTS) * Math.PI * 2;
      const a1 = ((i + 1) / SEGMENTS) * Math.PI * 2;
      this.marks
        .moveTo(x + Math.cos(a0) * rx, y + Math.sin(a0) * ry)
        .lineTo(x + Math.cos(a1) * rx, y + Math.sin(a1) * ry)
        .stroke({ color: colour, width, alpha });
    }
  }

  /** One pooled label per target, so four marks never allocate mid-sequence. */
  private label(index: number, x: number, y: number, text: string, colour: number): void {
    while (this.labels.length <= index) {
      const made = new Text({
        text: '',
        style: new TextStyle({
          fontFamily: 'monospace', fontSize: 13, fontWeight: 'bold',
          fill: SCAN_BRIGHT, letterSpacing: 2,
        }),
      });
      made.anchor.set(0.5, 0.5);
      made.eventMode = 'none';
      this.labels.push(made);
      this.container.addChild(made);
    }
    const label = this.labels[index];
    label.visible = true;
    label.text = text;
    label.style.fill = colour;
    label.position.set(x, y - 26);
  }
}
