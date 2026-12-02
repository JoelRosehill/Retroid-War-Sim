/**
 * The moment a buff lands, said out loud.
 *
 * The buff badges say what is *running*; this says what just *happened*, and the
 * two are different jobs. A countdown that quietly appears in the corner is
 * missed by everyone who was looking at the battle — which is everyone — so the
 * arrival gets its own beat, in the buff's own colour, with the name of whoever
 * paid for it across the middle of their side of the screen.
 *
 * Generic by construction: it reads `BUFF_INFO` for the colour and the line to
 * shout, and `BuffSystem.announcements` for the event. RAGE, IRON WALL and
 * OVERCLOCK need nothing here beyond the rows they already have in that table.
 *
 * ## Why it reads announcements instead of being called
 *
 * The page running the war could simply call this from the gift handler. The
 * pages *watching* the war have no gift handler — the coins landed somewhere
 * else — and they have to show the same callout at the same moment. Both get it
 * from `BuffSystem`, which raises the event on a grant and on receiving state
 * that contains a grant. One path, both surfaces.
 */
import { Container, Graphics, Text } from 'pixi.js';
import { TEAMS, type TeamId } from '../core/Config';
import { BUFF_INFO } from '../systems/Buffs';
import type { World } from '../systems/World';

/** Seconds the callout is on screen, including both fades. */
const HOLD = 3.2;
/** Seconds it takes to sweep in, and to fade out at the end. */
const IN = 0.28;
const OUT = 0.6;
/** Width of the plate the callout is drawn on. */
const PLATE_W = 560;
const PLATE_H = 74;
/** Old bounded wire history hydrates state, but must not replay a fanfare. */
const FRESH_SECONDS = 1.5;
const REDUCED_MOTION = typeof matchMedia === 'function'
  && matchMedia('(prefers-reduced-motion: reduce)').matches;

export class BuffAnnounce {
  readonly container = new Container();

  private readonly plate = new Graphics();
  private readonly title: Text;
  private readonly cry: Text;
  /** Seconds the current callout has been up; past `HOLD` there is none. */
  private elapsed = HOLD;
  private colour = 0xffffff;
  private width = 1080;
  private height = 1920;
  private team: TeamId = 0;
  /** The last announcement acted on, so each one plays once. */
  private lastSeq = 0;

  constructor(private readonly world: World) {
    this.container.eventMode = 'none';
    this.container.visible = false;

    this.title = new Text({
      text: '',
      style: { fontFamily: 'monospace', fontSize: 30, fontWeight: 'bold', fill: 0xffffff },
    });
    this.title.anchor.set(0.5, 0);
    this.cry = new Text({
      text: '',
      style: { fontFamily: 'monospace', fontSize: 17, fontWeight: 'bold', fill: 0xffffff },
    });
    this.cry.anchor.set(0.5, 0);

    this.container.addChild(this.plate, this.title, this.cry);
  }

  resize(width: number, height: number): void {
    this.width = width;
    this.height = height;
  }

  update(dt: number): void {
    this.consumeAnnouncement();

    if (this.elapsed >= HOLD) {
      this.container.visible = false;
      return;
    }
    this.elapsed += dt;
    this.container.visible = true;
    this.draw();
  }

  /**
   * Take the newest unseen announcement, and only the newest.
   *
   * A gift storm can raise several inside one frame. Queueing them would put the
   * callout minutes behind the war it is describing; showing the last one is
   * both current and correct, because the badges are already carrying every buff
   * that is actually running.
   */
  private consumeAnnouncement(): void {
    const list = this.world.buffs.announcements;
    if (list.length === 0) return;
    const newest = list[list.length - 1];
    if (newest.seq <= this.lastSeq) return;
    this.lastSeq = newest.seq;
    if (this.world.elapsed - newest.at > FRESH_SECONDS) return;

    const look = BUFF_INFO[newest.kind];
    this.team = newest.team;
    this.colour = look.colour;
    this.elapsed = 0;

    const suffix = newest.maxHeld ? '  ·  MAX HELD'
      : newest.maxed ? '  ·  MAX'
      : newest.extended ? '  ·  EXTENDED' : '';
    this.title.text = `${newest.donor} — ${look.label}${suffix}`;
    this.cry.text = look.cry;
  }

  private draw(): void {
    const t = this.elapsed;
    // In fast, hold, out slow: the arrival is the beat, the departure is not.
    const alpha = t < IN ? t / IN
      : t > HOLD - OUT ? Math.max(0, (HOLD - t) / OUT)
        : 1;
    // A short slide, riding the fade in. Enough to read as arriving.
    const slide = !REDUCED_MOTION && t < IN ? (1 - t / IN) * 18 : 0;

    /*
     * Centred on the side that bought it.
     *
     * The broadcast is two stacked screens, one per army, and a callout floating
     * between them would belong to neither. ALPHA's lands in the upper third,
     * BRAVO's in the lower — so a viewer knows whose buff it is before reading a
     * word of it.
     */
    const cx = this.width / 2;
    const cy = this.team === 0 ? this.height * 0.3 : this.height * 0.78;

    const x = cx - PLATE_W / 2;
    const y = cy - PLATE_H / 2 + slide;

    this.plate.clear()
      .rect(x, y, PLATE_W, PLATE_H)
      .fill({ color: 0x05080b, alpha: 0.88 * alpha })
      // Rules top and bottom in the buff's colour rather than a border all the
      // way round: it reads as a broadcast strap instead of a dialog box.
      .rect(x, y, PLATE_W, 3)
      .fill({ color: this.colour, alpha: alpha })
      .rect(x, y + PLATE_H - 3, PLATE_W, 3)
      .fill({ color: this.colour, alpha: alpha })
      // A hairline in the side's own colour down the leading edge.
      .rect(x, y, 4, PLATE_H)
      .fill({ color: TEAMS[this.team].accent, alpha: alpha });

    this.title.position.set(cx, y + 12);
    this.title.style.fill = this.colour;
    this.title.alpha = alpha;

    this.cry.position.set(cx, y + 46);
    this.cry.alpha = alpha * 0.85;
  }
}
