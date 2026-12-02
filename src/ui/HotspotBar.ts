/** Ranked, persistent combat contacts for the broadcast HUD. */
import {
  Container, FederatedPointerEvent, Graphics, Rectangle, Text, TextStyle,
} from 'pixi.js';
import { TEAMS } from '../core/Config';
import { clamp } from '../core/MathUtils';
import { Colors } from '../render/Palette';
import type { Engagement, EngagementTracker } from '../spectate/EngagementTracker';

const HEADER_H = 20;
const ROW_H = 27;
const EDGE_MARGIN = 16;
/**
 * Narrowest the bar is still worth drawing.
 *
 * Below this the title ellipsizes down to a few characters and the counts
 * crowd the frame, so it costs a strip of the picture to say nothing. Hidden
 * is a better answer than illegible.
 */
const MIN_PANEL_W = 240;

export type HotspotSelectHandler = (engagementId: number) => void;

interface HotspotRow {
  id: number;
  root: Container;
  plate: Graphics;
  stripe: Graphics;
  meter: Graphics;
  title: Text;
  counts: Text;
  alpha: number;
  targetAlpha: number;
  targetY: number;
}

function rowLabel(size: number, color: number, weight: 'normal' | 'bold' = 'normal'): TextStyle {
  return new TextStyle({
    fontFamily: 'monospace',
    fontSize: size,
    fontWeight: weight,
    fill: color,
    letterSpacing: 1.1,
  });
}

export class HotspotBar {
  readonly container = new Container();

  private readonly frame = new Graphics();
  private readonly rows = new Map<number, HotspotRow>();
  private readonly heading: Text;
  private selectHandler: HotspotSelectHandler | null = null;
  private panelWidth = 460;
  private maxRows = 5;
  private frameRows = 0;

  constructor(private readonly engagements: EngagementTracker) {
    this.container.addChild(this.frame);

    this.heading = new Text({
      text: 'FIELD SIGNAL // LIVE HOTSPOTS',
      style: rowLabel(9, Colors.hudText, 'bold'),
    });
    this.heading.position.set(9, 4);
    this.container.addChild(this.heading);

    this.redrawFrame();
  }

  setSelectHandler(handler: HotspotSelectHandler | null): void {
    this.selectHandler = handler;
  }

  /**
   * `available` is the room the bar actually has, which is not the width of the
   * frame: it sits in the gap between the two team panels, and the caller is
   * the only thing that knows how wide those are. Measured against the frame
   * instead, a 500px bar centred in 1024 runs from 262 to 762 and lies across
   * panels that end at 266 and start at 758 — which is what it used to do on
   * any screen narrower than about 1100.
   */
  resize(
    viewWidth: number,
    viewHeight: number,
    available = viewWidth - EDGE_MARGIN * 2,
  ): void {
    const tall = viewHeight > viewWidth;
    this.maxRows = tall ? 3 : viewWidth < 1200 ? 4 : 5;

    const room = Math.min(tall ? 440 : 500, available);
    this.container.visible = room >= MIN_PANEL_W;
    this.panelWidth = Math.max(MIN_PANEL_W, room);
    this.container.position.set(
      Math.round((viewWidth - this.panelWidth) / 2),
      122,
    );
    this.redrawFrame();

    for (const row of this.rows.values()) {
      row.root.hitArea = new Rectangle(0, 0, this.panelWidth, ROW_H);
    }
  }

  update(dt: number): void {
    const live = this.engagements.list.slice(0, this.maxRows);
    const visibleIds = new Set<number>();

    for (let index = 0; index < live.length; index++) {
      const engagement = live[index];
      visibleIds.add(engagement.id);

      const row = this.rows.get(engagement.id) ?? this.createRow(engagement.id);
      row.targetAlpha = 1;
      row.targetY = HEADER_H + index * ROW_H;
      row.root.eventMode = 'static';
      row.root.cursor = 'pointer';
      this.paintRow(row, engagement, index);
    }

    for (const row of this.rows.values()) {
      if (!visibleIds.has(row.id)) {
        row.targetAlpha = 0;
        row.root.eventMode = 'none';
        row.root.cursor = 'default';
      }

      const fadeRate = row.targetAlpha > row.alpha ? 10 : 4.5;
      const t = 1 - Math.exp(-fadeRate * clamp(dt, 0, 0.1));
      row.alpha += (row.targetAlpha - row.alpha) * t;
      row.root.y += (row.targetY - row.root.y) * (1 - Math.exp(-12 * clamp(dt, 0, 0.1)));
      row.root.alpha = row.alpha;
      row.root.visible = row.alpha > 0.01;
    }

    for (const [id, row] of this.rows) {
      if (row.targetAlpha !== 0 || row.alpha >= 0.02) continue;
      row.root.removeFromParent();
      row.root.destroy({ children: true });
      this.rows.delete(id);
    }

    const nextFrameRows = Math.min(this.maxRows, Math.max(live.length, this.rows.size));
    if (nextFrameRows !== this.frameRows) {
      this.frameRows = nextFrameRows;
      this.redrawFrame();
    }
  }

  private createRow(id: number): HotspotRow {
    const root = new Container();
    const plate = new Graphics();
    const stripe = new Graphics();
    const meter = new Graphics();
    const title = new Text({ text: '', style: rowLabel(10, Colors.hudText, 'bold') });
    const counts = new Text({ text: '', style: rowLabel(10, Colors.hudGold, 'bold') });

    title.position.set(10, 6);
    counts.anchor.set(1, 0);
    counts.position.set(this.panelWidth - 9, 6);
    root.addChild(plate, stripe, meter, title, counts);
    root.alpha = 0;
    root.y = HEADER_H;
    root.hitArea = new Rectangle(0, 0, this.panelWidth, ROW_H);

    const row: HotspotRow = {
      id, root, plate, stripe, meter, title, counts,
      alpha: 0, targetAlpha: 1, targetY: HEADER_H,
    };
    root.on('pointertap', (event: FederatedPointerEvent) => {
      if (!this.selectHandler) return;
      event.stopPropagation();
      this.selectHandler(row.id);
    });

    this.container.addChild(root);
    this.rows.set(id, row);
    return row;
  }

  private paintRow(row: HotspotRow, engagement: Engagement, index: number): void {
    const attacker = TEAMS[engagement.attacker];
    const meterWidth = this.panelWidth - 8;
    const intensity = engagement.peakHeat > 0
      ? clamp(engagement.heat / engagement.peakHeat, 0, 1)
      : 0;

    row.plate.clear();
    row.plate
      .rect(0, 0, this.panelWidth, ROW_H - 1)
      .fill({ color: Colors.hudBg, alpha: index === 0 ? 0.9 : 0.74 });
    row.plate
      .rect(0, 0, this.panelWidth, ROW_H - 1)
      .stroke({ color: Colors.hudLine, width: 1, alpha: index === 0 ? 0.95 : 0.62 });

    row.stripe.clear();
    row.stripe.rect(0, 0, 3, ROW_H - 1).fill({ color: attacker.primary, alpha: 1 });

    row.meter.clear();
    row.meter.rect(4, ROW_H - 3, meterWidth, 2).fill({ color: 0x17212a, alpha: 0.95 });
    row.meter
      .rect(4, ROW_H - 3, Math.max(1, Math.round(meterWidth * intensity)), 2)
      .fill({ color: attacker.accent, alpha: 0.9 });

    const total = engagement.totalUnits;
    const title = /\bUNITS?\b/.test(engagement.title)
      ? engagement.title
      : `${engagement.title} · ${total} UNIT${total === 1 ? '' : 'S'}`;
    row.title.text = this.ellipsize(title, this.panelWidth - 82);
    row.title.style.fill = index === 0 ? Colors.hudText : 0x8196a8;
    row.counts.position.x = this.panelWidth - 9;
    row.counts.text = `${engagement.counts[0]} V ${engagement.counts[1]}`;
  }

  private redrawFrame(): void {
    const height = HEADER_H + this.frameRows * ROW_H;
    this.frame.clear();
    this.frame
      .rect(0, 0, this.panelWidth, height)
      .fill({ color: Colors.hudBg, alpha: 0.16 })
      .stroke({ color: Colors.hudLine, width: 1, alpha: 0.72 });
    this.frame.rect(this.panelWidth - 36, 9, 27, 1).fill({ color: Colors.hudGold, alpha: 0.65 });
  }

  private ellipsize(value: string, width: number): string {
    // Monospace 10px + tracking averages a little under seven screen pixels.
    const maxChars = Math.max(8, Math.floor(width / 6.8));
    return value.length <= maxChars ? value : `${value.slice(0, maxChars - 1)}…`;
  }
}
