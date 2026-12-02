/**
 * The stack of badges saying what a side has bought and how long it lasts.
 *
 * Built as a component that knows nothing about any particular buff: it reads
 * `BUFF_INFO` for the colour, the glyph and the base duration, and draws
 * whatever `BuffSystem.list` hands it. Adding RAGE, IRON WALL or OVERCLOCK to
 * the screen is a row in that table and a case in `glyph`, not a change here.
 *
 * ## Why badges rather than the line of text this replaces
 *
 * `AIMBOT  27s · SOMEBODY` was correct and unreadable at broadcast scale. Three
 * things fix that, and none of them is more text: an icon, because a shape
 * resolves at a glance where a word does not; a bar, because a *shrinking* bar
 * says "running out" without being read at all; and colour, because two buffs
 * running at once have to be tellable apart in peripheral vision.
 *
 * ## Cost
 *
 * At most four badges a side, rebuilt from pooled rows — the countdown changes
 * every frame, so diffing would save nothing and cost clarity. Text objects are
 * created once per row and reused; nothing here allocates per frame.
 */
import { Container, Graphics, Text } from 'pixi.js';
import { TEAMS, type TeamId } from '../core/Config';
import {
  BUFF_INFO, BUFF_MAX_MULTIPLE, BuffKind,
  type BuffLook, type BuffReport,
} from '../systems/Buffs';
import type { OverclockRunReport } from '../systems/ProductionSystem';
import type { World } from '../systems/World';

/** Height of a shared badge, its richer production row, and the gap between two. */
const ROW_H = 34;
const OVERCLOCK_ROW_H = 54;
const RESULT_ROW_H = 44;
const ROW_GAP = 5;
/** Width of the whole badge, including the icon well. */
export const BUFF_BADGE_W = 344;
const ROW_W = BUFF_BADGE_W;
/** The square the glyph is drawn in, at the leading edge of the badge. */
const ICON = 24;
const PAD = 7;
/** Height of the countdown bar under the label. */
const BAR_H = 4;

/**
 * Seconds an "+EXTENDED" or "MAX" flash stays up after a repeat gift.
 *
 * Long enough to be read on a phone, short enough that a busy stream is not
 * permanently flashing. This is the tell that teaches viewers the buff can be
 * lengthened, so it has to actually be seen.
 */
const FLASH_SECONDS = 2.2;

/** Seconds the compact result remains after the powered grid winds down. */
const RESULT_SECONDS = 4.6;
const RESULT_FRESH_SECONDS = 1.5;
const REDUCED_MOTION = typeof matchMedia === 'function'
  && matchMedia('(prefers-reduced-motion: reduce)').matches;

interface Row {
  readonly container: Container;
  readonly plate: Graphics;
  readonly icon: Graphics;
  readonly label: Text;
  readonly donor: Text;
  readonly detail: Text;
  readonly bar: Graphics;
  readonly flash: Text;
}

export class BuffBadges {
  readonly container = new Container();

  private readonly rows: Row[] = [];
  /** Seconds left on each buff's authoritative contribution flash. */
  private readonly flashing = new Map<number, { until: number; text: string }>();
  private lastAnnouncementSeq = 0;
  private lastResultRunId = 0;
  private resultUntil = 0;
  private result: OverclockRunReport | null = null;
  private clock = 0;

  /**
   * @param grow which way the stack builds from its anchor. ALPHA's badges sit
   *   above the seam and grow upward; BRAVO's sit below it and grow down.
   */
  constructor(
    private readonly world: World,
    private readonly team: TeamId,
    private readonly grow: 'up' | 'down',
  ) {
    this.container.eventMode = 'none';
  }

  update(dt: number): void {
    this.clock += dt;
    this.consumeAnnouncements();
    const active = this.world.buffs.list(this.team);
    const result = this.currentResult();

    let cursor = 0;
    let rowIndex = 0;
    for (const buff of active) {
      const row = this.rows[rowIndex] ?? this.makeRow();
      row.container.visible = true;
      const height = buff.kind === BuffKind.Overclock ? OVERCLOCK_ROW_H : ROW_H;
      this.placeRow(row, cursor, height);
      this.drawRow(row, buff, height);
      cursor += height + ROW_GAP;
      rowIndex++;
    }

    // The completed run survives the disappearing timer just long enough to
    // close the loop: paid queue work became these real deployments and no more.
    if (result && !active.some((buff) => buff.kind === BuffKind.Overclock)) {
      const row = this.rows[rowIndex] ?? this.makeRow();
      row.container.visible = true;
      this.placeRow(row, cursor, RESULT_ROW_H);
      this.drawResult(row, result);
      rowIndex++;
    }

    for (let i = rowIndex; i < this.rows.length; i++) {
      this.rows[i].container.visible = false;
    }
  }

  private placeRow(row: Row, offset: number, height: number): void {
    row.container.y = this.grow === 'up' ? -offset - height : offset;
  }

  private makeRow(): Row {
    const container = new Container();
    const plate = new Graphics();
    const icon = new Graphics();
    const bar = new Graphics();
    const label = new Text({
      text: '',
      style: { fontFamily: 'monospace', fontSize: 14, fontWeight: 'bold', fill: 0xffffff },
    });
    const donor = new Text({
      text: '',
      style: { fontFamily: 'monospace', fontSize: 11, fill: 0xa8b4c2 },
    });
    const detail = new Text({
      text: '',
      style: { fontFamily: 'monospace', fontSize: 9, fontWeight: 'bold', fill: 0xfff6dc },
    });
    const flash = new Text({
      text: '',
      style: { fontFamily: 'monospace', fontSize: 11, fontWeight: 'bold', fill: 0xffffff },
    });
    flash.anchor.set(1, 0);
    container.addChild(plate, icon, bar, label, donor, detail, flash);
    this.container.addChild(container);
    const row = { container, plate, icon, label, donor, detail, bar, flash };
    this.rows.push(row);
    return row;
  }

  private drawRow(row: Row, buff: BuffReport, height: number): void {
    const look = BUFF_INFO[buff.kind];
    const cap = look.seconds * BUFF_MAX_MULTIPLE;
    row.label.visible = true;
    row.donor.visible = true;
    row.bar.visible = true;

    /*
     * The plate: dark, with the buff's own colour as a hard edge down the
     * leading side and a wash behind the icon. The team stripe is deliberately
     * absent — these are already inside that side's band, and two colour codes
     * on one small object is one too many.
     */
    row.plate.clear()
      .rect(0, 0, ROW_W, height)
      .fill({ color: 0x0a0f14, alpha: 0.85 })
      .rect(0, 0, 3, height)
      .fill({ color: look.colour, alpha: 0.95 })
      .rect(3, 0, ICON + PAD, ROW_H)
      .fill({ color: look.colour, alpha: 0.14 });

    this.drawGlyph(row.icon, look);

    row.label.text = `${look.label}  ${Math.ceil(buff.remaining)}s`;
    row.label.style.fill = look.colour;
    row.label.position.set(ICON + PAD * 2, 4);

    const contributors = Math.max(1, buff.contributorCount ?? 1);
    row.donor.text = buff.kind === BuffKind.Overclock && contributors > 1
      ? `POWERED BY ${buff.donor} +${contributors - 1}`
      : buff.donor;
    row.donor.position.set(ICON + PAD * 2, ROW_H - 13);

    row.detail.visible = buff.kind === BuffKind.Overclock;
    if (row.detail.visible) {
      row.detail.text = this.overclockDetail();
      row.detail.position.set(ICON + PAD * 2, ROW_H + 5);
    }

    /*
     * The bar runs against the *ceiling*, not against what this gift bought.
     *
     * Filling it to the end at 30 seconds and again at 90 would tell a viewer
     * nothing about the cap, and the cap is the thing that makes a second gift
     * worth sending. Measured against 90, a fresh AIMBOT fills a third of the
     * bar and the room left over is the invitation.
     */
    const width = ROW_W - ICON - PAD * 3;
    const filled = Math.max(0, Math.min(1, buff.remaining / cap));
    const barX = ICON + PAD * 2;
    const barY = ROW_H - 6;
    row.bar.clear()
      .rect(barX, barY, width, BAR_H)
      .fill({ color: 0xffffff, alpha: 0.1 })
      .rect(barX, barY, width * filled, BAR_H)
      .fill({ color: look.colour, alpha: 0.9 });

    // The one-third and two-third marks, so the cap is legible as a scale.
    for (const mark of [1 / 3, 2 / 3]) {
      row.bar.rect(barX + width * mark, barY, 1, BAR_H).fill({ color: 0x0a0f14, alpha: 0.8 });
    }

    this.drawFlash(row, buff, look);
  }

  /**
   * Read explicit contribution events rather than guessing from timer deltas.
   * A capped gift does not move the timer, and a grant that expires/restarts
   * between render frames has no meaningful delta at all; both still deserve
   * the exact acknowledgement the authority emitted.
   */
  private consumeAnnouncements(): void {
    for (const announcement of this.world.buffs.announcements) {
      if (announcement.seq <= this.lastAnnouncementSeq) continue;
      this.lastAnnouncementSeq = Math.max(this.lastAnnouncementSeq, announcement.seq);
      if (announcement.team !== this.team) continue;
      if (!announcement.extended && !announcement.maxed) continue;
      this.flashing.set(announcement.kind, {
        until: this.clock + FLASH_SECONDS,
        text: announcement.maxHeld ? 'MAX HELD'
          : announcement.maxed ? 'MAX' : '+EXTENDED',
      });
    }
  }

  private drawFlash(row: Row, buff: BuffReport, look: BuffLook): void {
    const flash = this.flashing.get(buff.kind);
    if (!flash || this.clock > flash.until) {
      row.flash.visible = false;
      row.container.scale.set(1);
      return;
    }
    row.flash.visible = true;
    row.flash.text = flash.text;
    row.flash.style.fill = flash.text.startsWith('MAX') ? 0xffffff : look.colour;
    row.flash.position.set(ROW_W - PAD, 5);
    // Blinking, because a static label beside a live countdown reads as part of
    // the furniture rather than as something that just happened.
    row.flash.alpha = REDUCED_MOTION
      ? 1
      : 0.45 + 0.55 * Math.abs(Math.sin(this.clock * 7));
    if (REDUCED_MOTION) {
      row.container.scale.set(1);
    } else {
      const age = FLASH_SECONDS - Math.max(0, flash.until - this.clock);
      row.container.scale.set(1 + Math.max(0, 1 - age / 0.28) * 0.035);
    }
  }

  /** Truthful secondary line beneath the OVERCLOCK badge. */
  private overclockDetail(): string {
    const run = this.world.production.overclock(this.team);
    if (run && run.unitsDeployed > 0) {
      const units = `${run.unitsDeployed} UNIT${run.unitsDeployed === 1 ? '' : 'S'} DEPLOYED`;
      return `${units} · ${Math.round(run.savedBuildSeconds)} BUILD-SECONDS SAVED`;
    }

    const producers = this.world.production.producers(this.team);
    const operational = producers.filter((producer) => producer.operational);
    if (operational.length === 0) {
      return 'PRODUCTION GRID WAITING FOR AN ACTIVE FACTORY';
    }
    const active = operational.filter((producer) => producer.active).length;
    if (active > 0) {
      return `${active} PRODUCTION LINE${active === 1 ? '' : 'S'} ACCELERATING`;
    }
    return 'PRODUCTION GRID ARMED · QUEUES EMPTY';
  }

  /** Newest just-finished run, never a stale result restored by a late join. */
  private currentResult(): OverclockRunReport | null {
    const latest = this.world.production.results(this.team, 1)[0];
    if (latest && latest.runId !== this.lastResultRunId) {
      this.lastResultRunId = latest.runId;
      const fresh = latest.endedAt !== null
        && this.world.elapsed - latest.endedAt <= RESULT_FRESH_SECONDS;
      if (fresh) {
        this.result = latest;
        this.resultUntil = this.clock + RESULT_SECONDS;
      }
    }
    if (!this.result || this.clock >= this.resultUntil) return null;
    return this.result;
  }

  private drawResult(row: Row, result: OverclockRunReport): void {
    const look = BUFF_INFO[BuffKind.Overclock];
    row.container.scale.set(1);
    row.plate.clear()
      .rect(0, 0, ROW_W, RESULT_ROW_H)
      .fill({ color: 0x0a0f14, alpha: 0.9 })
      .rect(0, 0, 3, RESULT_ROW_H)
      .fill({ color: look.colour, alpha: 0.95 })
      .rect(3, 0, ICON + PAD, RESULT_ROW_H)
      .fill({ color: look.colour, alpha: 0.14 });
    this.drawGlyph(row.icon, look);
    row.label.visible = true;
    row.label.text = 'OVERCLOCK COMPLETE';
    row.label.style.fill = look.colour;
    row.label.position.set(ICON + PAD * 2, 5);
    row.donor.visible = false;
    row.bar.visible = false;
    row.flash.visible = false;
    row.detail.visible = true;
    row.detail.text = `${result.unitsDeployed} UNIT${result.unitsDeployed === 1 ? '' : 'S'} DEPLOYED`
      + ` · ${Math.round(result.savedBuildSeconds)} BUILD-SECONDS SAVED`;
    row.detail.position.set(ICON + PAD * 2, 25);
  }

  /**
   * The buff's shape, drawn rather than baked.
   *
   * Four glyphs at twenty-four pixels: nothing here is worth a texture, and
   * keeping them as code means a new buff is a new case rather than a new asset
   * and a new bake step.
   */
  private drawGlyph(g: Graphics, look: BuffLook): void {
    const c = ICON / 2 + PAD / 2 + 2;
    const mid = ROW_H / 2;
    g.clear();
    const line = { color: look.colour, width: 2, alpha: 0.95 };

    switch (look.glyph) {
      case 'reticle':
        // Crosshair: a ring with four ticks and a dot. Reads at any size, and
        // it is the shape every shooter has trained viewers on for decades.
        g.circle(c, mid, 7).stroke(line);
        g.circle(c, mid, 1.5).fill({ color: look.colour });
        for (const [dx, dy] of [[0, -1], [0, 1], [-1, 0], [1, 0]]) {
          g.moveTo(c + dx * 7, mid + dy * 7).lineTo(c + dx * 11, mid + dy * 11).stroke(line);
        }
        break;
      case 'flame':
        g.poly([c, mid - 9, c + 6, mid, c + 3, mid + 8, c - 3, mid + 8, c - 6, mid])
          .stroke(line);
        g.poly([c, mid - 2, c + 3, mid + 3, c, mid + 7, c - 3, mid + 3])
          .fill({ color: look.colour, alpha: 0.7 });
        break;
      case 'shield':
        g.poly([c, mid - 9, c + 7, mid - 5, c + 7, mid + 2, c, mid + 9, c - 7, mid + 2,
          c - 7, mid - 5]).stroke(line);
        g.moveTo(c, mid - 5).lineTo(c, mid + 5).stroke({ ...line, width: 1.5, alpha: 0.6 });
        break;
      case 'bolt':
        g.poly([c + 2, mid - 9, c - 6, mid + 1, c - 1, mid + 1, c - 3, mid + 9,
          c + 6, mid - 2, c + 1, mid - 2]).fill({ color: look.colour, alpha: 0.9 });
        break;
    }
  }

  /** Where the stack's anchor sits, in the parent's coordinates. */
  place(x: number, y: number): void {
    this.container.position.set(x, y);
  }

  /** The side this stack belongs to, for anyone laying it out. */
  get accent(): number { return TEAMS[this.team].accent; }
}
