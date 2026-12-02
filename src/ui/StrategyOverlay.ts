/**
 * The strategy overlay: what the officers are actually doing, drawn on the map.
 *
 * Toggled with `G`. Lives in world space beneath the units so it reads as
 * markings on the ground rather than as chrome, and it is part of the rendered
 * frame — a recording with the overlay on is a recording that explains itself.
 *
 * Every shape corresponds to a live `Operation`, so this cannot drift out of
 * sync with what the AI believes: if the picture is wrong, the plan is wrong.
 */
import { Container, Graphics, Text, TextStyle } from 'pixi.js';
import { TEAMS, type TeamId } from '../core/Config';
import { gridToScreen } from '../iso/Iso';
import { OpKind, OpState } from '../ai/Operations';
import type { World } from '../systems/World';
import type { CommanderView, OperationView } from '../net/CommanderView';

/** Alpha for an operation still gathering, versus one under way. */
const FORMING_ALPHA = 0.35;
const ACTIVE_ALPHA = 0.85;

export class StrategyOverlay {
  readonly container = new Container();

  private readonly shapes = new Graphics();
  private readonly labels: Text[] = [];
  private enabled = false;

  constructor(
    private readonly world: World,
    private readonly agents: readonly CommanderView[],
  ) {
    this.container.addChild(this.shapes);
    this.container.visible = false;
    this.container.eventMode = 'none';
  }

  toggle(): boolean {
    this.enabled = !this.enabled;
    this.container.visible = this.enabled;
    return this.enabled;
  }

  setVisible(visible: boolean): void {
    this.enabled = visible;
    this.container.visible = visible;
  }

  get visible(): boolean { return this.enabled; }

  update(): void {
    if (!this.enabled) return;

    this.shapes.clear();
    let labelIndex = 0;

    for (const agent of this.agents) {
      const meta = TEAMS[agent.team];
      for (const op of agent.officers.live) {
        this.drawOperation(op, meta.accent, agent.team);
        labelIndex = this.drawLabel(op, meta.accent, labelIndex);
      }
    }

    // Chokepoints are terrain rather than intent, but they are the reason half
    // these operations exist, so they earn a permanent marker.
    for (const point of this.world.chokepoints) {
      const screen = gridToScreen(point.gx, point.gy, 0);
      this.shapes
        .circle(screen.x, screen.y, 26)
        .stroke({ color: 0xe8c46a, width: 1, alpha: 0.4 });
      this.shapes
        .circle(screen.x, screen.y, 5)
        .fill({ color: 0xe8c46a, alpha: 0.5 });
    }

    for (let i = labelIndex; i < this.labels.length; i++) this.labels[i].visible = false;
  }

  private drawOperation(op: OperationView, colour: number, team: TeamId): void {
    const alpha = op.state === OpState.Forming ? FORMING_ALPHA : ACTIVE_ALPHA;
    const target = gridToScreen(op.gx, op.gy, 0);

    if (op.isStatic) {
      // Ground being held: a ring you can see from across the map.
      const radius = op.kind === OpKind.Hold ? 34 : 26;
      this.shapes
        .circle(target.x, target.y, radius)
        .stroke({ color: colour, width: 2, alpha });
      this.shapes
        .circle(target.x, target.y, radius * 0.5)
        .stroke({ color: colour, width: 1, alpha: alpha * 0.5 });
      return;
    }

    // Everything else is a movement: draw the intent as an arrow from where the
    // force gathers to what it is being sent at.
    const from = gridToScreen(op.stageX, op.stageY, 0);
    this.arrow(from.x, from.y, target.x, target.y, colour, alpha,
      op.kind === OpKind.Escort);

    this.shapes
      .circle(from.x, from.y, 7)
      .stroke({ color: colour, width: 1, alpha: alpha * 0.7 });

    const head = op.kind === OpKind.Raid ? 9 : 13;
    this.shapes
      .circle(target.x, target.y, head)
      .stroke({ color: colour, width: 2, alpha });

    // Members, so a plan with nobody in it looks like one.
    let drawn = 0;
    for (const unit of this.world.unitsOf(team)) {
      if (!op.members.has(unit.id) || drawn > 40) continue;
      const at = gridToScreen(unit.gx, unit.gy, 0);
      this.shapes.circle(at.x, at.y, 3).fill({ color: colour, alpha: alpha * 0.5 });
      drawn++;
    }
  }

  /** A line with a chevron at the far end; dashed for escorts. */
  private arrow(
    x0: number, y0: number, x1: number, y1: number,
    colour: number, alpha: number, dashed: boolean,
  ): void {
    const dx = x1 - x0;
    const dy = y1 - y0;
    const length = Math.hypot(dx, dy) || 1;
    const ux = dx / length;
    const uy = dy / length;

    if (dashed) {
      const step = 14;
      for (let travelled = 0; travelled < length - 16; travelled += step * 2) {
        this.shapes
          .moveTo(x0 + ux * travelled, y0 + uy * travelled)
          .lineTo(x0 + ux * Math.min(length - 16, travelled + step),
            y0 + uy * Math.min(length - 16, travelled + step))
          .stroke({ color: colour, width: 2, alpha });
      }
    } else {
      this.shapes
        .moveTo(x0, y0)
        .lineTo(x1 - ux * 16, y1 - uy * 16)
        .stroke({ color: colour, width: 2, alpha });
    }

    // Chevron.
    const tipX = x1 - ux * 14;
    const tipY = y1 - uy * 14;
    const wing = 9;
    this.shapes
      .moveTo(tipX - uy * wing - ux * wing, tipY + ux * wing - uy * wing)
      .lineTo(tipX, tipY)
      .lineTo(tipX + uy * wing - ux * wing, tipY - ux * wing - uy * wing)
      .stroke({ color: colour, width: 2, alpha });
  }

  private drawLabel(op: OperationView, colour: number, index: number): number {
    const text = this.labelAt(index);
    const anchor = op.isStatic
      ? gridToScreen(op.gx, op.gy, 0)
      : gridToScreen((op.gx + op.stageX) / 2, (op.gy + op.stageY) / 2, 0);

    text.text = `${op.name}  ${op.members.size}/${op.wanted}`;
    text.style.fill = colour;
    text.position.set(Math.round(anchor.x), Math.round(anchor.y - 42));
    text.alpha = op.state === OpState.Forming ? 0.6 : 1;
    text.visible = true;
    return index + 1;
  }

  private labelAt(index: number): Text {
    let text = this.labels[index];
    if (!text) {
      text = new Text({
        text: '',
        style: new TextStyle({
          fontFamily: 'monospace', fontSize: 11, fontWeight: 'bold',
          fill: 0xffffff, letterSpacing: 1.5,
          stroke: { color: 0x07090c, width: 3 },
        }),
      });
      text.anchor.set(0.5, 1);
      this.labels[index] = text;
      this.container.addChild(text);
    }
    return text;
  }
}
