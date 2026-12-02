/**
 * The capital ship's status panel.
 *
 * ## Why the state goes on it in words
 *
 * Every other number here — shield, hull, kills, troopers — is the audience's.
 * The `STATE` line is partly ours: it is the fastest way to tell, from outside,
 * whether the behaviour machine is actually running. A ship that says `HOLD` for
 * twenty minutes is a bug you can see from across the room, and one that reads
 * `HOLD → ADVANCE → SIEGE → RETALIATE` over a match is the feature working. It
 * earns its place for the viewer too: it is the only thing on screen that says
 * what the ship is about to do next.
 *
 * ## When a side has more than one
 *
 * The panel is still one ship's — the leading one, the first that arrived and is
 * still flying — because five lines about five hulls is a wall of numbers and
 * the brief's format exists for a reason. What a fleet adds is one extra line:
 * how many more are up, whose they are, and the *combined* kills. So the panel
 * always answers "what is the flagship doing" and never lies about what the
 * fleet as a whole has done.
 *
 * ## Why every figure is resolved from the simulation
 *
 * Nothing here is estimated, accumulated locally, or reconstructed. Shield,
 * hull, escalation, kills, troopers, conversions and the beam countdown all come
 * off the ship, and the ship is replicated — so the panel on the broadcast shows
 * the same numbers as the panel on the page running the war, to the frame. A
 * counter kept by the overlay would drift the moment a viewer joined late, and
 * it goes under somebody's name.
 */
import { Container, Graphics, Text } from 'pixi.js';
import { TEAMS, type TeamId } from '../core/Config';
import { Capital } from '../render/Palette';
import { ESCALATION_CAP, HULL_MAX, SHIELD_MAX } from '../entities/Mothership';
import type { World } from '../systems/World';

export const CAPITAL_PANEL_W = 300;
const PANEL_H = 92;
/** Extra height for the fleet line, when a side has more than one ship up. */
const FLEET_LINE = 15;
const PAD = 10;
/** Segments in each bar. Blocks, not a smooth fill — see the retro spec. */
const SEGMENTS = 12;
const SEG_GAP = 2;

const font = (size: number, fill: number, weight: 'normal' | 'bold' = 'normal'): {
  fontFamily: string; fontSize: number; fontWeight: 'normal' | 'bold'; fill: number;
} => ({ fontFamily: 'monospace', fontSize: size, fontWeight: weight, fill });

export class CapitalPanel {
  readonly container = new Container();

  private readonly plate = new Graphics();
  private readonly bars = new Graphics();
  private readonly title: Text;
  private readonly state: Text;
  private readonly beam: Text;
  private readonly score: Text;
  /** Only drawn when this side has more than one ship in the sky. */
  private readonly fleet: Text;

  constructor(private readonly world: World, private readonly team: TeamId) {
    this.container.eventMode = 'none';
    this.container.visible = false;

    this.title = new Text({ text: '', style: font(13, 0xffffff, 'bold') });
    this.state = new Text({ text: '', style: font(12, Capital.violet, 'bold') });
    this.beam = new Text({ text: '', style: font(11, Capital.plasma) });
    this.score = new Text({ text: '', style: font(10, 0x9fb0c0) });
    this.fleet = new Text({ text: '', style: font(10, 0x6d8296) });
    this.fleet.visible = false;

    this.container.addChild(this.plate, this.bars, this.title, this.state,
      this.beam, this.score, this.fleet);
  }

  /** Top-left corner of the panel, in screen pixels. */
  place(x: number, y: number): void {
    this.container.position.set(Math.round(x), Math.round(y));
  }

  update(): void {
    const flying = this.world.capitalShipsOf(this.team);
    const ship = flying[0];
    if (!ship || !ship.alive) {
      this.container.visible = false;
      return;
    }
    this.container.visible = true;
    const ops = ship.ops;
    const accent = TEAMS[this.team].accent;
    const others = flying.length - 1;
    const height = PANEL_H + (others > 0 ? FLEET_LINE : 0);

    this.plate.clear()
      .rect(0, 0, CAPITAL_PANEL_W, height)
      .fill({ color: 0x0a0f14, alpha: 0.82 })
      .rect(0, 0, CAPITAL_PANEL_W, 2)
      .fill({ color: accent, alpha: 0.9 });

    this.title.text = others > 0
      ? `CAPITAL SHIPS ×${flying.length} — ${ship.donor || 'UNCLAIMED'}`
      : `CAPITAL SHIP — ${ship.donor || 'UNCLAIMED'}`;
    this.title.position.set(PAD, PAD - 2);
    this.title.style.fill = accent;

    // --- The two pools -------------------------------------------------------
    const barY = PAD + 18;
    this.bars.clear();
    this.drawBar(PAD, barY, ship.shield / SHIELD_MAX, Capital.violet, 'SHIELD');
    this.drawBar(PAD + CAPITAL_PANEL_W / 2 - 6, barY, ship.hp / HULL_MAX,
      ship.hp / HULL_MAX > 0.35 ? 0x7fe0a0 : Capital.fire, 'HULL');

    this.state.text = `STATE: ${ops.label} · ESCALATION ${ship.escalation} / ${ESCALATION_CAP}`;
    this.state.position.set(PAD, barY + 20);
    /*
     * The state's colour is the state.
     *
     * Retaliation and the hunt are the two the audience most needs to notice
     * without reading, because both mean the ship has stopped doing the normal
     * thing and picked somebody.
     */
    this.state.style.fill = ops.state === 'retaliate' ? Capital.fire
      : ops.state === 'hunt' ? Capital.marking
        : ops.state === 'siege' ? Capital.plasma
          : ops.state === 'disabled' ? 0x6d8296 : Capital.violet;

    const seconds = Math.max(0, Math.ceil(ops.beamIn));
    const clock = `${String(Math.floor(seconds / 60)).padStart(2, '0')}`
      + `:${String(seconds % 60).padStart(2, '0')}`;
    this.beam.text = ops.beamPhase === 'sweep' ? 'PRIME BEAM ▸ FIRING'
      : ops.beamPhase === 'charge' ? `PRIME BEAM ▸ CHARGING ${clock}`
        : `PRIME BEAM ▸ ${clock}`;
    this.beam.position.set(PAD, barY + 36);
    this.beam.style.fill = ops.beamPhase === 'idle' ? 0x6d8296 : Capital.plasma;

    this.score.text = `${ship.kills} KILLS · ${ship.troopersLanded} TROOPERS LANDED`
      + ` · ${ship.converted} CONVERTED`;
    this.score.position.set(PAD, barY + 52);

    if (others > 0) {
      let fleetKills = 0;
      const names: string[] = [];
      for (const other of flying) {
        fleetKills += other.kills;
        if (other !== ship && names.length < 3) names.push(other.donor || '?');
      }
      const more = others > names.length ? ` +${others - names.length}` : '';
      this.fleet.text = `FLEET ${fleetKills} KILLS · ${names.join(', ')}${more}`;
      this.fleet.position.set(PAD, barY + 66);
    }
    this.fleet.visible = others > 0;
  }

  /** One segmented bar with its label. Blocks rather than a smooth fill. */
  private drawBar(x: number, y: number, fraction: number, colour: number, label: string): void {
    const width = CAPITAL_PANEL_W / 2 - PAD - 6;
    const labelW = 46;
    const barW = width - labelW;
    const segW = (barW - (SEGMENTS - 1) * SEG_GAP) / SEGMENTS;
    const lit = Math.round(Math.max(0, Math.min(1, fraction)) * SEGMENTS);

    if (!this.labels.has(label)) {
      const text = new Text({ text: label, style: font(9, 0x6d8296, 'bold') });
      this.container.addChild(text);
      this.labels.set(label, text);
    }
    const text = this.labels.get(label);
    if (text) text.position.set(x, y + 1);

    for (let i = 0; i < SEGMENTS; i++) {
      const sx = x + labelW + i * (segW + SEG_GAP);
      this.bars.rect(sx, y, segW, 9)
        .fill({ color: i < lit ? colour : 0x1b2430, alpha: i < lit ? 0.95 : 0.7 });
    }
  }

  private readonly labels = new Map<string, Text>();

  destroy(): void {
    this.container.removeFromParent();
    this.container.destroy({ children: true });
  }
}
