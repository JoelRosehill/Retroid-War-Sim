/**
 * One line for the MEDICS tier: who paid, how many they have saved, who is down.
 *
 * ## Why saves and not heals
 *
 * Health restored is the number the old tier would have reported, and it is
 * unreadable — a medic topping a rifleman up from 60% to 70% is real and means
 * nothing to anybody watching. A *save* is a man who was on the ground with a
 * clock running and is now back on his feet. That is the only number this tier
 * produces that anybody would repeat out loud, so it is the only one here.
 *
 * ## Why `DOWN` is on it
 *
 * It is the tension. A line reading `SAVED 4 · DOWN 2` says there are two men
 * on the ground right now and somebody is running. The saves are the record and
 * the down count is the stakes.
 */
import { Container, Graphics, Text, TextStyle } from 'pixi.js';
import { TEAMS, type TeamId } from '../core/Config';
import type { World } from '../systems/World';

export const MEDIC_PANEL_W = 300;
const PANEL_H = 34;
/** The medic's gold, the same one its helmet and the revive burst use. */
const GOLD = 0xf2c14e;
/** And the red the down count turns when somebody is on the ground. */
const URGENT = 0xe8503a;

export class MedicPanel {
  readonly container = new Container();
  private readonly plate = new Graphics();
  private readonly line: Text;

  constructor(private readonly world: World, private readonly team: TeamId) {
    this.line = new Text({
      text: '',
      style: new TextStyle({
        fontFamily: 'monospace', fontSize: 11, fontWeight: 'bold',
        fill: GOLD, letterSpacing: 1,
      }),
    });
    this.container.addChild(this.plate, this.line);
    this.container.visible = false;
    this.container.eventMode = 'none';
  }

  update(): void {
    const medics = this.world.medicsOf(this.team);
    const down = this.world.casualties(this.team).length;
    /*
     * Shown while this side has gift medics, or while anybody is still on the
     * ground — a casualty outliving the last medic is exactly the moment the
     * line is worth reading, and hiding it then would remove the readout at the
     * point of maximum tension.
     */
    this.container.visible = medics.length > 0 || down > 0;
    if (!this.container.visible) return;

    let saves = 0;
    const donors = new Set<string>();
    for (const medic of medics) {
      saves += medic.saves;
      if (medic.giftDonor) donors.add(medic.giftDonor);
    }
    // Medics die; their saves should not vanish with them, so the running total
    // comes off the world's own record and the per-medic figure is only used to
    // decide whose name to show.
    const donor = donors.size === 1 ? [...donors][0]
      : donors.size > 1 ? `${donors.size} DONORS` : '';
    const total = this.world.savedCount;

    this.plate.clear()
      .roundRect(0, 0, MEDIC_PANEL_W, PANEL_H, 3)
      .fill({ color: 0x080a0c, alpha: 0.85 })
      .rect(0, 0, 3, PANEL_H)
      .fill({ color: down > 0 ? URGENT : TEAMS[this.team].accent, alpha: 1 });

    const head = `MEDICS${donor ? ` — ${donor}` : ''}`;
    this.line.text = `${head}  ×${medics.length}`
      + `   SAVED ${saves > 0 ? saves : total}`
      + (down > 0 ? `   DOWN ${down}` : '');
    this.line.style.fill = down > 0 ? URGENT : GOLD;
    this.line.position.set(12, 11);
  }

  resize(x: number, y: number): void {
    this.container.position.set(x, y);
  }
}
