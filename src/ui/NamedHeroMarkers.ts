/**
 * Persistent battlefield ownership for named gift units.
 *
 * The ordinary gift chevron is intentionally temporary. A named hero is the
 * opposite: its owner must remain readable for the unit's whole life, then
 * disappear with the unit. Rows are pooled and capped for gift-storm safety.
 */
import { Container, Graphics, Text, TextStyle } from 'pixi.js';
import { TEAMS, type TeamId } from '../core/Config';
import { gridToScreen } from '../iso/Iso';
import { HeroKind } from '../systems/Heroes';
import type { World } from '../systems/World';

const MAX_MARKERS = 40;
const NAME_ZOOM = 0.72;
const GOLD_TOP = 0xfff1b0;
const GOLD = 0xe8c46a;
const BRONZE = 0x7a4b17;
const INK = 0x21170e;

interface MarkerRow {
  readonly root: Container;
  readonly plate: Graphics;
  readonly crown: Graphics;
  readonly label: Text;
}

function roman(value: number): string {
  if (value <= 0) return '';
  const table: readonly (readonly [number, string])[] = [
    [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I'],
  ];
  let left = Math.max(1, Math.min(39, Math.floor(value)));
  let out = '';
  for (const [amount, glyph] of table) {
    while (left >= amount) { out += glyph; left -= amount; }
  }
  return out;
}

function markerLabel(donor: string, serial: number, kind: HeroKind): string {
  const suffix = roman(serial);
  const named = `${donor}${suffix ? ` ${suffix}` : ''}`;
  if (kind === HeroKind.GoldenTank) return `${named}’S TANK`;
  // This is ownership painted into the product, not a temporary gift badge.
  if (kind === HeroKind.Titan) return `${named}’S ROAD TITAN`;
  return named;
}

export class NamedHeroMarkers {
  readonly container = new Container();
  private readonly rows: MarkerRow[] = [];

  constructor(private readonly world: World) {
    this.container.eventMode = 'none';
  }

  update(zoom = 1): void {
    let used = 0;
    for (const entity of this.world.heroes.active()) {
      const hero = entity.hero;
      if (!hero || used >= MAX_MARKERS) break;
      const row = this.rows[used] ?? this.makeRow();
      this.draw(row, entity.team, hero.kind, hero.donor, hero.serial, zoom);

      const at = gridToScreen(entity.gx, entity.gy, entity.groundElevation + entity.z);
      row.root.position.set(Math.round(at.x), Math.round(at.y - 39));
      row.root.visible = true;
      used++;
    }

    for (let i = used; i < this.rows.length; i++) this.rows[i].root.visible = false;
  }

  private makeRow(): MarkerRow {
    const root = new Container();
    const plate = new Graphics();
    const crown = new Graphics();
    const label = new Text({
      text: '',
      style: new TextStyle({
        fontFamily: 'monospace', fontSize: 9, fontWeight: 'bold',
        fill: GOLD_TOP, letterSpacing: 0.7,
      }),
    });
    label.anchor.set(0.5, 0.5);
    root.addChild(plate, crown, label);
    this.container.addChild(root);
    const row = { root, plate, crown, label };
    this.rows.push(row);
    return row;
  }

  private draw(
    row: MarkerRow,
    team: TeamId,
    kind: HeroKind,
    donor: string,
    serial: number,
    zoom: number,
  ): void {
    const full = zoom >= NAME_ZOOM;
    const golden = kind === HeroKind.GoldenTank;
    const accent = TEAMS[team].accent;
    row.label.visible = full;
    row.plate.visible = full;

    row.crown.clear();
    if (!full) {
      // The far-zoom promise: one compact silhouette, still team-readable.
      row.crown
        .poly([-8, 3, -8, -4, -4, 0, 0, -7, 4, 0, 8, -4, 8, 3])
        .fill({ color: INK, alpha: 0.95 })
        .poly([-6, 2, -6, -2, -3, 1, 0, -5, 3, 1, 6, -2, 6, 2])
        .fill({ color: golden ? GOLD : accent, alpha: 1 })
        .rect(-6, 3, 12, 2)
        .fill({ color: accent, alpha: 1 });
      return;
    }

    row.label.text = markerLabel(donor, serial, kind);
    row.label.style.fill = golden ? GOLD_TOP : 0xf4f7fa;
    row.label.position.set(7, 0);
    const width = Math.max(80, Math.ceil(row.label.width) + 27);
    const left = -width / 2;

    row.plate.clear()
      .roundRect(left, -9, width, 18, 2)
      .fill({ color: 0x080a0c, alpha: 0.86 })
      .rect(left, -9, 3, 18)
      .fill({ color: accent, alpha: 1 })
      .rect(left + 3, 7, width - 3, 2)
      .fill({ color: golden ? BRONZE : accent, alpha: 0.88 });

    const cx = left + 13;
    row.crown
      .poly([cx - 6, 2, cx - 6, -4, cx - 3, -1, cx, -6, cx + 3, -1, cx + 6, -4, cx + 6, 2])
      .fill({ color: golden ? GOLD : accent, alpha: 1 })
      .rect(cx - 6, 3, 12, 2)
      .fill({ color: golden ? GOLD_TOP : 0xffffff, alpha: 0.95 });
  }
}
