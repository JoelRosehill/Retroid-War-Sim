/**
 * The firing display: a blue instrument screen over the whole broadcast.
 *
 * The world-space half — the crosshairs on the ground — is `BlackoutView`. This
 * is everything that belongs to the *screen*: the tint, the grid, the scan
 * sweep, the header, and the donor's name, which is on it from the first frame
 * to the last because that is what the thousand coins bought.
 *
 * ## Why the broadcast becomes one picture for this
 *
 * `SplitScreen.ts` argues at length that the split is the format and should not
 * rearrange itself, and it is right. It names one exception — the instant
 * replay — and the reason is that a replay is not a third view of the war, so
 * showing it in one half while the other carries on live is incoherent. A
 * barrage is the same case: the sequence is *about the whole board at once*,
 * the four targets are on both sides of the map, and half a firing display is
 * not a firing display. So the halves leave the way they leave for a replay,
 * through the same curtain, and come straight back.
 *
 * ## Legible with the sound off and the colours gone
 *
 * The tint is the mood and carries nothing. Every fact — who paid, which strike
 * is live, how many are left, what each one ruined — is high-contrast monospace
 * over a solid plate, and the plates are drawn *under* the text rather than the
 * text over the corruption. The scan sweep is capped well under the flash rules
 * `WorldEndOverlay` sets out, and reduced motion stops it entirely; the display
 * still says everything it says.
 */
import { Container, Graphics, Text, TextStyle } from 'pixi.js';
import { PULSE_COUNT, type BlackoutRun } from '../systems/Blackout';

/** The instrument blue. Matches the crosshairs and the EMP sparks. */
const SCAN = 0x4de3ff;
const SCAN_BRIGHT = 0xeafbff;
const SPENT = 0xff7a3d;
/** Ground the tint is allowed to take. Low: this sits over the war, not on it. */
const TINT_ALPHA = 0.16;
/** Pixels between grid lines. */
const GRID = 64;

function terminal(size: number, colour: number): TextStyle {
  return new TextStyle({
    fontFamily: 'monospace', fontSize: size, fontWeight: 'bold',
    fill: colour, letterSpacing: 3,
  });
}

export class BlackoutOverlay {
  readonly container = new Container();
  private readonly tint = new Graphics();
  private readonly grid = new Graphics();
  private readonly plates = new Graphics();
  private readonly title: Text;
  private readonly donor: Text;
  private readonly status: Text;
  private readonly rows: Text[] = [];
  private width = 0;
  private height = 0;
  private phase = 0;
  private readonly reduced = typeof matchMedia === 'function'
    && matchMedia('(prefers-reduced-motion: reduce)').matches;

  constructor() {
    this.title = new Text({ text: 'EMP FIRE CONTROL', style: terminal(15, SCAN_BRIGHT) });
    this.donor = new Text({ text: '', style: terminal(21, SCAN_BRIGHT) });
    this.status = new Text({ text: '', style: terminal(13, SCAN) });
    for (let i = 0; i < PULSE_COUNT; i++) {
      this.rows.push(new Text({ text: '', style: terminal(12, SCAN) }));
    }
    this.container.addChild(this.tint, this.grid, this.plates,
      this.title, this.donor, this.status, ...this.rows);
    this.container.eventMode = 'none';
    this.container.visible = false;
  }

  resize(width: number, height: number): void {
    this.width = width;
    this.height = height;
    this.paintGrid();
  }

  update(run: BlackoutRun | null, dt: number): void {
    this.container.visible = run !== null;
    if (!run) return;
    this.phase += dt;

    /*
     * The whole display fades in and out with the sequence's own ends.
     *
     * Tied to the phase rather than to a timer of its own, so a barrage that is
     * cut short — the match ends underneath it — takes its screen with it
     * instead of leaving a firing display over a scoreboard.
     */
    const opening = run.phase === 'intro' ? run.progress : 1;
    const closing = run.phase === 'outro' ? 1 - run.progress : 1;
    this.container.alpha = Math.min(opening, closing);

    this.tint.clear()
      .rect(0, 0, this.width, this.height)
      .fill({ color: 0x05233a, alpha: TINT_ALPHA });

    /*
     * One sweep line, moving down the frame.
     *
     * A single travelling line rather than a field of flickering scanlines: the
     * field version is a strobe across the whole picture, and this says the
     * same thing — an instrument is looking at something — for one line's worth
     * of contrast. Frozen at rest under reduced motion.
     */
    if (!this.reduced) {
      const y = ((this.phase * 0.35) % 1) * this.height;
      this.tint
        .rect(0, y - 1, this.width, 2).fill({ color: SCAN, alpha: 0.22 })
        .rect(0, y - 14, this.width, 13).fill({ color: SCAN, alpha: 0.07 });
    }

    this.plates.clear();
    const pad = 18;
    const headH = 66;
    this.plates
      .rect(pad, pad, this.width - pad * 2, headH)
      .fill({ color: 0x04141f, alpha: 0.82 })
      .rect(pad, pad, 4, headH)
      .fill({ color: SCAN, alpha: 0.95 });

    this.title.position.set(pad + 16, pad + 10);
    this.donor.text = run.donor;
    this.donor.position.set(pad + 16, pad + 32);

    const fired = run.targets.filter((t) => t.fired).length;
    this.status.text = run.phase === 'intro' ? 'ACQUIRING TARGETS'
      : run.phase === 'outro' ? `${run.ruined} RUINED · PERMANENT`
        : `STRIKE ${Math.min(fired + 1, run.targets.length)} OF ${run.targets.length}`;
    this.status.position.set(this.width - pad - 16 - this.status.width, pad + 26);

    /*
     * The target list, bottom left, one line each.
     *
     * Coordinates included on purpose: they are what makes the display read as
     * a machine choosing rather than as a graphic playing. A viewer who sees
     * `62,18` on the list and a crosshair land on a factory has watched the
     * computer work, which is the difference between an effect and an event.
     */
    const listY = this.height - pad - run.targets.length * 20 - 12;
    this.plates
      .rect(pad, listY - 10, 268, run.targets.length * 20 + 18)
      .fill({ color: 0x04141f, alpha: 0.8 });

    for (let i = 0; i < this.rows.length; i++) {
      const row = this.rows[i];
      const target = run.targets[i];
      if (!target) { row.visible = false; continue; }
      row.visible = true;
      const mark = target.fired ? '×' : i === run.index ? '▸' : '·';
      const state = target.fired ? `${Math.max(0, target.ruined)} RUINED`
        : i === run.index && run.phase !== 'intro' ? 'LOCKING' : 'QUEUED';
      row.text = `${mark} ${String(Math.round(target.gx)).padStart(2)},`
        + `${String(Math.round(target.gy)).padStart(2)}  ${state}`;
      row.style.fill = target.fired ? SPENT : i === run.index ? SCAN_BRIGHT : SCAN;
      row.position.set(pad + 14, listY + i * 20);
    }
  }

  /**
   * The grid, painted once per resize rather than per frame.
   *
   * It never changes and it is the most expensive thing here — thirty-odd lines
   * across a phone screen — so redrawing it sixty times a second to say exactly
   * the same thing would be the whole cost of the overlay.
   */
  private paintGrid(): void {
    this.grid.clear();
    for (let x = 0; x <= this.width; x += GRID) {
      this.grid.moveTo(x, 0).lineTo(x, this.height)
        .stroke({ color: SCAN, width: 1, alpha: 0.07 });
    }
    for (let y = 0; y <= this.height; y += GRID) {
      this.grid.moveTo(0, y).lineTo(this.width, y)
        .stroke({ color: SCAN, width: 1, alpha: 0.07 });
    }
  }
}
