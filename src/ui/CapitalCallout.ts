/**
 * What the capital ship says out loud.
 *
 * `SHIELDS DOWN`, `RETURNING FIRE`, `PRIORITY TARGET ACQUIRED`, `SUBJECT
 * CONVERTED`, `INVASION ESCALATING`. Five sentences, and every one of them is a
 * thing the audience would otherwise have to be watching a status bar to notice.
 *
 * ## Why it reads a list instead of being called
 *
 * The page running the war could raise these directly from the ops machine. The
 * pages *watching* it have no ops machine — the simulation is somewhere else —
 * and they have to show the same line at the same moment. Both read
 * `World.capitalCalls`, which the authoritative world writes and the snapshot
 * overwrites. One path, every surface. The same argument `BuffAnnounce` makes.
 *
 * ## Why it plays each line once
 *
 * The calls are sequence-numbered rather than time-stamped, so a call that sits
 * in the list for eight snapshots plays once — and a page that joins mid-match
 * inherits the backlog silently rather than shouting a minute of history.
 */
import { Container, Graphics, Text } from 'pixi.js';
import { TEAMS, type TeamId } from '../core/Config';
import { Capital } from '../render/Palette';
import type { World } from '../systems/World';

/** Seconds a call is on screen, including the fade. */
const HOLD = 2.8;
const IN = 0.16;
const OUT = 0.5;
const PLATE_W = 460;
const PLATE_H = 54;

export class CapitalCallout {
  readonly container = new Container();

  private readonly plate = new Graphics();
  private readonly line: Text;
  private readonly sub: Text;
  private elapsed = HOLD;
  private team: TeamId = 0;
  private width = 1080;
  private height = 1920;
  /** The last call acted on, so each one plays exactly once. */
  private lastSeq = 0;
  /** Where the plate sits, as a fraction of the frame's height. */
  private band = 0.34;

  constructor(private readonly world: World) {
    this.container.eventMode = 'none';
    this.container.visible = false;
    this.line = new Text({
      text: '',
      style: { fontFamily: 'monospace', fontSize: 26, fontWeight: 'bold', fill: 0xffffff },
    });
    this.line.anchor.set(0.5, 0);
    this.sub = new Text({
      text: '',
      style: { fontFamily: 'monospace', fontSize: 14, fontWeight: 'bold', fill: 0x9fb0c0 },
    });
    this.sub.anchor.set(0.5, 0);
    this.container.addChild(this.plate, this.line, this.sub);
  }

  resize(width: number, height: number): void {
    this.width = width;
    this.height = height;
  }

  /** Put the plate somewhere other than a third of the way down. */
  setBand(fraction: number): void { this.band = fraction; }

  update(dt: number): void {
    this.consume();
    this.elapsed += dt;
    if (this.elapsed >= HOLD) {
      this.container.visible = false;
      return;
    }

    this.container.visible = true;
    /*
     * A short sweep in and a long fade out.
     *
     * The arrival has to be quick enough to catch the eye of somebody looking at
     * the battle; the departure has to be slow enough not to look like a glitch.
     * The same asymmetry every other callout in this project uses.
     */
    const alpha = this.elapsed < IN ? this.elapsed / IN
      : this.elapsed > HOLD - OUT ? (HOLD - this.elapsed) / OUT : 1;
    this.container.alpha = Math.max(0, Math.min(1, alpha));

    const x = Math.round(this.width / 2);
    const y = Math.round(this.height * this.band);
    const accent = TEAMS[this.team].accent;
    this.plate.clear()
      .rect(x - PLATE_W / 2, y, PLATE_W, PLATE_H)
      .fill({ color: 0x0a0f14, alpha: 0.88 })
      .rect(x - PLATE_W / 2, y, 3, PLATE_H)
      .fill({ color: accent, alpha: 0.95 })
      .rect(x - PLATE_W / 2, y + PLATE_H - 1, PLATE_W, 1)
      .fill({ color: Capital.violet, alpha: 0.5 });
    this.line.position.set(x, y + 6);
    this.sub.position.set(x, y + 34);
  }

  private consume(): void {
    const calls = this.world.capitalCalls;
    if (calls.length === 0) return;
    const latest = calls[calls.length - 1];
    if (latest.seq <= this.lastSeq) return;

    /*
     * A page joining mid-match inherits the backlog without shouting it.
     *
     * The first call this instance ever sees sets the mark and plays nothing —
     * otherwise a viewer who arrives twelve minutes in gets `SHIELDS DOWN` for a
     * shield that came back eight minutes ago.
     */
    const first = this.lastSeq === 0;
    this.lastSeq = latest.seq;
    if (first) return;

    this.team = latest.team;
    this.line.text = latest.line;
    this.line.style.fill = latest.line.startsWith('SHIELDS') ? Capital.fire : 0xffffff;
    this.sub.text = latest.sub;
    this.elapsed = 0;
  }
}
