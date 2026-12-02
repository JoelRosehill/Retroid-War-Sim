/**
 * The UFO's readout: what is aboard, and whether it is getting away.
 *
 * ## Why the manifest is not a kill count
 *
 * `TAKEN: 5 RIFLEMEN · 1 TANK` is a list of people who are alive. Nothing on
 * this panel has been resolved yet — that is the whole tier — and a panel that
 * showed captives as kills would be quietly asserting the bet had already been
 * won. The count only becomes a score when the saucer clears the ceiling, and
 * at that point this panel is gone and the close-out says so instead.
 *
 * ## Why the state line is in words
 *
 * The same argument as the capital ship's panel. A saucer reading `HUNTING` for
 * five minutes with an empty hold is a bug visible from across the room; one
 * that reads `HUNTING → STOOPING → ABDUCTING → HUNTING` is the machine working.
 * During the escape the line is replaced by the countdown, in alarm red,
 * because at that point there is exactly one thing worth knowing.
 *
 * ## Everything is resolved from the simulation
 *
 * Hull, slots, manifest, state and the clock all come off the ship, and the
 * ship is replicated — so this panel reads the same on the broadcast as on the
 * page running the war. A counter kept here would drift the moment a viewer
 * joined late, and it goes under somebody's name.
 */
import { Container, Graphics, Text, TextStyle } from 'pixi.js';
import { TEAMS, type TeamId } from '../core/Config';
import { SAUCER_CAPACITY } from '../entities/Saucer';
import type { World } from '../systems/World';

export const SAUCER_PANEL_W = 300;
const PANEL_H = 76;
/** Alarm red, and the only place on the panel it appears. */
const ALARM = 0xff4a3d;
const DOME = 0x9be8ff;

function line(size: number, fill: number, weight: 'normal' | 'bold' = 'normal'): TextStyle {
  return new TextStyle({
    fontFamily: 'monospace', fontSize: size, fontWeight: weight,
    fill, letterSpacing: 1,
  });
}

export class SaucerPanel {
  readonly container = new Container();
  private readonly plate = new Graphics();
  private readonly bars = new Graphics();
  private readonly title: Text;
  private readonly manifest: Text;
  private readonly state: Text;
  /** The two bar captions, built once. See `drawBar`. */
  private readonly barLabels: [Text, Text];

  constructor(private readonly world: World, private readonly team: TeamId) {
    this.title = new Text({ text: '', style: line(12, 0xf4f7fa, 'bold') });
    this.manifest = new Text({ text: '', style: line(10, 0x9fb4c4) });
    this.state = new Text({ text: '', style: line(11, DOME, 'bold') });
    this.barLabels = [
      new Text({ text: '', style: line(8, 0x6d8296) }),
      new Text({ text: '', style: line(8, 0x6d8296) }),
    ];
    this.container.addChild(this.plate, this.bars, this.title, this.manifest,
      this.state, ...this.barLabels);
    this.container.visible = false;
    this.container.eventMode = 'none';
  }

  update(): void {
    /*
     * The leading saucer, and a count of the rest.
     *
     * A side can have two, and two panels of five lines each is a wall. The
     * fuller one leads, because that is the one worth shooting.
     */
    const ships = this.world.saucersOf(this.team)
      .sort((a, b) => b.slots - a.slots);
    const ship = ships[0];
    this.container.visible = ship !== undefined;
    if (!ship) return;

    const accent = TEAMS[this.team].accent;
    const escaping = ship.mode === 'escaping';

    this.plate.clear()
      .roundRect(0, 0, SAUCER_PANEL_W, PANEL_H, 3)
      .fill({ color: 0x080a0c, alpha: 0.85 })
      .rect(0, 0, 3, PANEL_H)
      .fill({ color: escaping ? ALARM : accent, alpha: 1 });

    const others = ships.length - 1;
    this.title.text = `UFO — ${ship.donor || 'ANON'}`
      + (others > 0 ? `  (+${others})` : '');
    this.title.position.set(12, 8);

    /*
     * Two bars: what it can take, and what it is carrying.
     *
     * Hull first because that is the thing the defenders act on, captives
     * second because that is the thing they are acting *for*. Both are blocks
     * rather than numbers so the state is readable at broadcast size.
     */
    const hull = Math.max(0, Math.min(1, ship.healthFraction));
    const load = ship.slots / SAUCER_CAPACITY;
    this.bars.clear();
    this.drawBar(0, 12, 26, hull, escaping ? ALARM : 0x8ad8ff, 'HULL');
    this.drawBar(1, 160, 26, load, load >= 1 ? ALARM : DOME,
      `${ship.slots} / ${SAUCER_CAPACITY}`);

    this.manifest.text = `TAKEN: ${ship.manifest()}`;
    this.manifest.position.set(12, 42);

    if (escaping) {
      const left = Math.max(0, Math.ceil(ship.escapeLeft));
      this.state.text = `LEAVING — ${String(Math.floor(left / 60)).padStart(2, '0')}`
        + `:${String(left % 60).padStart(2, '0')}`;
      this.state.style.fill = ALARM;
    } else {
      const hunting = ship.mode === 'hunting' && ship.slots === 0;
      this.state.text = `STATE: ${ship.mode.toUpperCase()}`
        + (hunting ? '  ·  NO TARGETS IN RANGE' : '');
      this.state.style.fill = DOME;
    }
    this.state.position.set(12, 58);
  }

  /**
   * A labelled block bar. Ten cells, so the count reads without a number.
   *
   * The caption is one of two `Text` objects built in the constructor and moved
   * here, rather than a new one per frame — this runs sixty times a second for
   * as long as a saucer is up, and the first version quietly added two text
   * objects to the container on every one of those frames.
   */
  private drawBar(
    slot: 0 | 1, x: number, y: number, fill: number, colour: number, label: string,
  ): void {
    const cells = 10;
    const lit = Math.round(Math.max(0, Math.min(1, fill)) * cells);
    for (let i = 0; i < cells; i++) {
      this.bars.rect(x + i * 8, y, 6, 8)
        .fill({ color: i < lit ? colour : 0x2a3540, alpha: i < lit ? 1 : 0.7 });
    }
    const text = this.barLabels[slot];
    text.text = label;
    text.position.set(x + cells * 8 + 6, y - 1);
  }

  resize(x: number, y: number): void {
    this.container.position.set(x, y);
  }

  /** Height this panel occupies, for whoever is stacking the chrome. */
  get height(): number { return PANEL_H; }
}
