/**
 * The count, and the promise it makes.
 *
 * `HORDE — 14 / 20 DEPLOYED` is the whole of this component, and the reason it
 * is a component rather than a line in the notice ticker is that a number on a
 * live stream is a claim somebody paid for. It has exactly three jobs and they
 * are all about not lying:
 *
 *  · It counts bodies that have **landed**, never bodies that are queued.
 *  · It counts **deployed**, not alive — losses do not decrement it, because the
 *    claim is "twenty were sent", not "twenty are standing".
 *  · When bodies cannot be placed it says so, rather than letting a stalled
 *    number look like a finished one.
 *
 * Everything it shows comes from `HordeRelease.reportFor`, which is the only
 * thing that knows the truth. This file is not allowed to compute a total.
 */
import { Container, Graphics, Text } from 'pixi.js';
import { TEAMS, type TeamId } from '../core/Config';
import type { HordeReport } from '../live/HordeRelease';

/** Dirt, and the pale highlight in it. Matches the marching dust. */
const DUST = 0xc9ae84;
const BONE = 0xe8dcc2;
const PLATE = 0x1a1610;

const WIDTH = 268;
const HEIGHT = 46;
const PAD = 9;

export class HordeBanner {
  readonly container = new Container();

  private readonly plate = new Graphics();
  private readonly bar = new Graphics();
  private readonly line: Text;
  private readonly credit: Text;
  /** Flashes on each tick, so the count is seen changing rather than just changing. */
  private tick = 0;
  private lastDeployed = -1;

  constructor(private readonly grow: 'up' | 'down') {
    this.container.eventMode = 'none';
    this.container.visible = false;

    this.line = new Text({
      text: '',
      style: { fontFamily: 'monospace', fontSize: 15, fontWeight: 'bold', fill: BONE },
    });
    this.credit = new Text({
      text: '',
      style: { fontFamily: 'monospace', fontSize: 11, fill: DUST },
    });
    this.container.addChild(this.plate, this.bar, this.line, this.credit);
  }

  /**
   * Anchor the banner, growing away from the seam.
   *
   * The offset is applied here rather than per frame because `update` used to
   * set `container.y` directly and quietly threw this away — the banner was
   * correct, populated, and parked forty-six pixels above the top of its band
   * where nothing could ever see it.
   */
  place(x: number, y: number): void {
    this.container.position.set(x, this.grow === 'up' ? y - HEIGHT : y);
  }

  update(dt: number, report: HordeReport | null, team: TeamId): void {
    if (!report) {
      this.container.visible = false;
      this.lastDeployed = -1;
      return;
    }
    this.container.visible = true;
    if (this.tick > 0) this.tick = Math.max(0, this.tick - dt);
    if (report.deployed !== this.lastDeployed) {
      // A rank landed. The flash is the visual half of the beat, and it is what
      // carries the cadence for anyone watching with the sound off.
      if (this.lastDeployed >= 0) this.tick = 0.4;
      this.lastDeployed = report.deployed;
    }

    this.draw(report, team);
  }

  private draw(report: HordeReport, team: TeamId): void {
    /*
     * Three states, and each says exactly what is true.
     *
     * Holding is the interesting one: a march with nowhere to land keeps its
     * banner and says why, rather than showing a count that has quietly stopped
     * moving. Truthful and delayed beats fake and immediate.
     */
    const headline = report.holding
      ? 'HORDE HOLDING — NO SECURE DROP ZONE'
      : report.complete
        ? `HORDE COMPLETE — ${report.deployed} / ${report.target} DEPLOYED`
        : `HORDE — ${report.deployed} / ${report.target} DEPLOYED`;

    this.line.text = headline;
    this.line.style.fill = this.tick > 0 ? 0xffffff : BONE;
    this.line.position.set(PAD, 7);

    /*
     * Contributor credit that does not overstate the newest donor.
     *
     * One gift is "MARCHING FOR NAME". Several is "MARCHING FOR NAME +2", which
     * says this person sent the most recent one and two others are in this wave
     * — rather than implying they paid for every body on the field.
     */
    this.credit.text = report.gifts > 1
      ? `MARCHING FOR ${report.donor}  +${report.gifts - 1}`
      : `MARCHING FOR ${report.donor}`;
    this.credit.position.set(PAD, HEIGHT - 17);

    const filled = report.target > 0 ? report.deployed / report.target : 0;
    const barW = WIDTH - PAD * 2;

    this.plate.clear()
      .rect(0, 0, WIDTH, HEIGHT)
      .fill({ color: PLATE, alpha: 0.88 })
      .rect(0, 0, 3, HEIGHT)
      .fill({ color: TEAMS[team].accent, alpha: 0.95 });

    this.bar.clear()
      .rect(PAD, HEIGHT - 5, barW, 3)
      .fill({ color: BONE, alpha: 0.14 })
      .rect(PAD, HEIGHT - 5, barW * filled, 3)
      .fill({ color: report.holding ? 0x8a8578 : DUST, alpha: 0.95 });
  }
}
