/**
 * The ARMOUR tier's tank: it gets shot once, and then it is not there.
 *
 * ## What this replaces
 *
 * Twenty coins bought three light tanks — the same light tank the enemy's
 * factory builds, formed up in a wedge on arrival and indistinguishable from
 * then on. It was generous and it was anonymous, and a gift a viewer cannot
 * find is a gift they do not send twice.
 *
 * ## The trick
 *
 * Smoke launchers. The first time it takes a hit with the launchers loaded, it
 * throws a ring of grenades round itself and drops out of every enemy gun's
 * sights for six seconds — along with any friendly infantry standing inside
 * the ring — and sprints while it is hidden. Then it reloads.
 *
 * Deliberately built on the tactical-smoke rule that already exists rather
 * than a stealth system of its own. The screen is the same `screenedFor` clock
 * an infantry retreat raises, it travels to watching pages the same way, and
 * every gun in the game already honours it through `hiddenByTacticalSmoke` —
 * including guns that were locked on before the smoke went up. The only change
 * that rule needed was to stop assuming that nothing with tracks could hide.
 *
 * ## Why on the first hit
 *
 * Not on sighting an enemy, and not on a timer. A tank that vanishes the moment
 * it sees something has vanished before anybody watching knew there was a
 * fight; a tank that takes a shell, shudders, and *then* disappears into a
 * ring of its own smoke is a sequence, and the hit is what makes it read.
 */
import { EntityKind, type DamageType } from '../data/types';
import type { World } from '../systems/World';
import type { SimEntity } from './SimEntity';
import { TACTICAL_SMOKE_SECONDS } from './Unit';
import { VehicleUnit } from './Vehicle';

/** Seconds between one salvo and the launchers being ready again. */
export const SMOKE_RELOAD = 18;
/** Tiles of friendly infantry the screen also covers. */
export const SMOKE_COVER = 4;

export class GhostTank extends VehicleUnit {
  /** Seconds until the launchers are loaded. Zero means ready. */
  reload = 0;
  /** Salvos fired this life, for the probe and the readouts. */
  salvos = 0;

  override update(dt: number, world: World): void {
    if (this.reload > 0) this.reload = Math.max(0, this.reload - dt);
    super.update(dt, world);
  }

  override takeDamage(
    amount: number, type: DamageType, world: World, source: SimEntity | null,
  ): number {
    const applied = super.takeDamage(amount, type, world, source);
    /*
     * After the hit lands, not before.
     *
     * The shell connects, the tank takes it, and the screen goes up on the
     * same frame — so the audience sees cause and effect in that order. Popping
     * smoke *instead* of taking the hit would be a shield, and this tier is
     * priced as three tanks, not three tanks nobody can damage.
     *
     * And never decided on a page that is only watching: the salvo arrives
     * there through the `screened` clock on the wire, the same way an infantry
     * retreat's smoke does, and deciding it twice would fire it twice.
     */
    if (world.spectating) return applied;
    if (applied > 0 && this.alive && this.reload <= 0 && !this.isFried) {
      this.popSmoke(world);
    }
    return applied;
  }

  /**
   * Fire the salvo: hide this tank and the infantry beside it.
   *
   * @returns how many friendly soldiers were covered besides the tank.
   */
  popSmoke(world: World): number {
    this.reload = SMOKE_RELOAD;
    this.salvos++;
    this.screenedFor = Math.max(this.screenedFor, TACTICAL_SMOKE_SECONDS);
    world.effects.spawnSmokeSalvo(this.centreX, this.centreY, this.groundElevation);

    let covered = 0;
    for (const unit of world.unitsOf(this.team)) {
      if (unit === this || !unit.alive || unit.def.kind !== EntityKind.Infantry) continue;
      if (Math.hypot(unit.centreX - this.centreX, unit.centreY - this.centreY) > SMOKE_COVER) {
        continue;
      }
      // The same call a retreating squad makes, so their cover is identical.
      if (unit.deployTacticalSmoke(world)) covered++;
    }
    return covered;
  }
}
