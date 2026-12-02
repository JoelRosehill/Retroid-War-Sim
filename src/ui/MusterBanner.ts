/**
 * Twelve came. Forty-seven are still gone.
 *
 * This banner exists to hold two numbers next to each other without ever
 * letting them be mistaken for one, because that pairing *is* the gift. The
 * tier used to promise that everyone a side had lost would stand back up; what
 * it now promises is twelve men in the places of the fallen, and the honesty of
 * that depends entirely on the second number being real and being visible.
 *
 * Three rules, all of them about not lying:
 *
 *  · `MUSTERED` counts gunners who have actually got to their feet. It reaches
 *    twelve and stops. Never queued, never planned.
 *  · `LOST` is this side's real running loss total for the match. It is context,
 *    it is usually far larger, and it is never presented as a number that was
 *    recovered, restored or returned.
 *  · No arithmetic between them, ever. No percentage of losses recovered, no
 *    "12 of 47 raised". The two numbers are neighbours, not a fraction.
 *
 * Every word here is replacement language. `IN PLACE OF`, `STOOD UP`, `STILL
 * LOST` — never `RAISED`, never `RETURNED`, never `REVIVED`. The distinction
 * between standing where a man stood and being that man has to survive every
 * label in this gift, and this is the label most people will read.
 *
 * Everything shown comes from `MusterRelease.reportFor`, which is the only
 * thing that knows the truth. This file is not allowed to compute a total.
 */
import { Container, Graphics, Text } from 'pixi.js';
import { TEAMS, type TeamId } from '../core/Config';
import type { MusterReport } from '../live/MusterRelease';

/** Grave ash, ember gold, and the plate they sit on. See `spawnAshColumn`. */
const ASH = 0x6c6f73;
const EMBER = 0xd8a657;
const SHROUD = 0xd9d4c8;
const PLATE = 0x17181a;

const WIDTH = 300;
const HEIGHT = 52;
const PAD = 9;

export class MusterBanner {
  readonly container = new Container();

  private readonly plate = new Graphics();
  private readonly bar = new Graphics();
  private readonly line: Text;
  private readonly credit: Text;
  private readonly toll: Text;
  /** Flashes as each man stands, so the count is seen moving rather than moving. */
  private tick = 0;
  private lastStood = -1;

  constructor(private readonly grow: 'up' | 'down') {
    this.container.eventMode = 'none';
    this.container.visible = false;

    this.line = new Text({
      text: '',
      style: { fontFamily: 'monospace', fontSize: 15, fontWeight: 'bold', fill: SHROUD },
    });
    this.credit = new Text({
      text: '',
      style: { fontFamily: 'monospace', fontSize: 11, fill: ASH },
    });
    /*
     * The loss total gets its own line and its own colour.
     *
     * Sharing a line with the muster count is exactly how two numbers become
     * one — a reader skims `12 MUSTERED · 47 LOST` and takes away a fraction.
     * Separated and set in ember rather than ash, it reads as what it is: the
     * thing being honoured, not the thing being delivered.
     */
    this.toll = new Text({
      text: '',
      style: { fontFamily: 'monospace', fontSize: 11, fontWeight: 'bold', fill: EMBER },
    });
    this.container.addChild(this.plate, this.bar, this.line, this.credit, this.toll);
  }

  /** Anchor the banner, growing away from the seam. See `HordeBanner.place`. */
  place(x: number, y: number): void {
    this.container.position.set(x, this.grow === 'up' ? y - HEIGHT : y);
  }

  update(dt: number, report: MusterReport | null, team: TeamId): void {
    if (!report) {
      this.container.visible = false;
      this.lastStood = -1;
      return;
    }
    this.container.visible = true;
    if (this.tick > 0) this.tick = Math.max(0, this.tick - dt);
    if (report.stood !== this.lastStood) {
      if (this.lastStood >= 0) this.tick = 0.45;
      this.lastStood = report.stood;
    }
    this.draw(report, team);
  }

  private draw(report: MusterReport, team: TeamId): void {
    /*
     * Four states, and each one says exactly what is true.
     *
     * The opening state matters more here than anywhere else: the ceremony
     * begins with almost a second of nothing, and a banner that appeared blank
     * during it would read as a stall. It announces the muster and the toll
     * before a single man is on his feet.
     */
    const headline = report.holding
      ? 'MUSTER HOLDING — NO CLEAR GROUND'
      : report.opening
        ? `TWELVE MUSTER FOR THE FALLEN`
        : report.complete
          ? `MUSTER COMPLETE — ${report.stood} STOOD UP`
          : `RESURRECTION — ${report.stood} / ${report.target} MUSTERED`;

    this.line.text = headline;
    this.line.style.fill = this.tick > 0 ? 0xffffff : SHROUD;
    this.line.position.set(PAD, 6);

    this.credit.text = `IN PLACE OF THE FALLEN — ${report.donor}`;
    this.credit.position.set(PAD, HEIGHT - 30);

    /*
     * The toll, and the split.
     *
     * Once anyone is standing, the line also says how many took a fallen man's
     * ground and how many had to come in at the base — because the gift's claim
     * is specifically about *where* these men arrive, and a muster that put
     * eight of twelve at the drop zone has not done what it said unless it says
     * so.
     */
    const split = report.stood > 0 && report.atDropZone > 0
      ? `  ·  ${report.inPlace} IN PLACE · ${report.atDropZone} AT THE DROP ZONE`
      : '';
    this.toll.text = report.complete
      ? `${report.lost} STILL LOST${split}`
      : `${report.lost} LOST THIS MATCH${split}`;
    this.toll.position.set(PAD, HEIGHT - 17);

    const filled = report.target > 0 ? report.stood / report.target : 0;
    const barW = WIDTH - PAD * 2;

    this.plate.clear()
      .rect(0, 0, WIDTH, HEIGHT)
      .fill({ color: PLATE, alpha: 0.9 })
      .rect(0, 0, 3, HEIGHT)
      .fill({ color: TEAMS[team].accent, alpha: 0.95 });

    /*
     * The progress bar fills in ember, and it is the only bar in the project
     * that is deliberately short of its track at the end of a successful run —
     * because it measures the twelve, and the twelve are not the loss.
     */
    this.bar.clear()
      .rect(PAD, HEIGHT - 5, barW, 3)
      .fill({ color: SHROUD, alpha: 0.12 })
      .rect(PAD, HEIGHT - 5, barW * filled, 3)
      .fill({ color: report.holding ? 0x6a6660 : EMBER, alpha: 0.95 });
  }
}
