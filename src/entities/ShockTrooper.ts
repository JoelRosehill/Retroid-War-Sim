/**
 * The HORDE's infantry: it lands shouting, and it runs at you.
 *
 * ## What this replaces
 *
 * Five hundred coins bought twenty riflemen — the same body the one-coin Rose
 * sends three of, and the most common unit in the enemy's own army. The march
 * scheduler made them arrive on a drum, which was real work and read well, and
 * once they had landed nothing about them could be told apart from the troops
 * they were fighting. A gift has to put something on the field the other side
 * cannot build.
 *
 * ## The war cry
 *
 * Every trooper charges the moment it finishes arriving, and the charge is the
 * whole unit:
 *
 *  · **It runs.** Sixty per cent faster, straight at the nearest enemy, for
 *    `WAR_CRY_SECONDS`. The order is leased — see `Unit.forcedMarch` — so no
 *    officer can call the charge back to a formation slot halfway across.
 *  · **It fires double-time.** The weapon cooldown burns twice as fast while
 *    the charge lasts. A trench gun is a short-range weapon, and the sprint is
 *    how it crosses the ground a rifleman would have shot it on; arriving and
 *    then shooting at the ordinary rate would waste the arrival.
 *  · **You can see it.** A shout over each head as it goes, and dust off the
 *    boots for as long as it runs.
 *
 * ## Why it is derived from age
 *
 * The charge begins when the trooper finishes materialising and lasts a fixed
 * time after that, so it is a pure function of `age` and `materialiseSeconds`.
 * That makes it correct on a page that is only watching — nothing about it has
 * to travel on the wire, and the shout plays on `/live` on exactly the frame
 * the body appears.
 */
import { Graphics } from 'pixi.js';
import type { TeamId } from '../core/Config';
import type { InfantryDef } from '../data/types';
import type { UnitSprites } from '../render/SpriteLibrary';
import type { World } from '../systems/World';
import { InfantryUnit } from './Infantry';
import { UnitState } from './SimEntity';

/** Seconds the charge lasts once the trooper has finished arriving. */
export const WAR_CRY_SECONDS = 8;
/** Multiplier on speed while charging. */
export const CHARGE_SPEED = 1.6;
/** How much faster the weapon cycles while charging. */
export const CHARGE_FIRE = 2;
/** Seconds the shout mark stays over the head at the start of the charge. */
const SHOUT_SECONDS = 1.3;
/** Tiles the charge looks for somebody to run at before falling back to their base. */
const CHARGE_REACH = 30;
/**
 * Dust puffs a second across *every* charging trooper on the map.
 *
 * Shared rather than per body, because twenty land at once and a puff per
 * trooper per quarter second is eighty particles a second of the same dust.
 */
const DUST_RATE = 14;
let dustCredit = 0;
let dustClock = -1;

export class ShockTrooper extends InfantryUnit {
  /** Whether the charge order has been given. Once per life. */
  private launched = false;
  private readonly mark = new Graphics();
  private readonly reduced = typeof matchMedia === 'function'
    && matchMedia('(prefers-reduced-motion: reduce)').matches;

  constructor(def: InfantryDef, team: TeamId, gx: number, gy: number, sprites: UnitSprites) {
    super(def, team, gx, gy, sprites);
    this.mark.eventMode = 'none';
    this.view.addChild(this.mark);
  }

  /** Seconds since it finished arriving, or negative while it is still arriving. */
  private get sinceLanded(): number { return this.age - this.materialiseSeconds; }

  /** Seconds of charge left. Zero before it lands and after the cry is spent. */
  get chargeLeft(): number {
    const since = this.sinceLanded;
    if (since < 0) return 0;
    return Math.max(0, WAR_CRY_SECONDS - since);
  }

  get charging(): boolean { return this.chargeLeft > 0; }

  override get maxSpeed(): number {
    return this.def.speed * (this.charging ? CHARGE_SPEED : 1);
  }

  override update(dt: number, world: World): void {
    if (!this.alive) return;
    if (!this.launched && this.sinceLanded >= 0 && !this.isDowned) {
      this.launched = true;
      this.charge(world);
    }

    super.update(dt, world);

    /*
     * Double-time rifles: the cooldown burns a second time.
     *
     * Done here rather than by threading a multiplier through the combat code,
     * which knows about buffs and nothing about unit classes. The effect is
     * exact — the cycle takes half as long — and it stops the frame the charge
     * does, with no state to clean up.
     */
    if (this.charging && this.disabledFor <= 0) {
      const extra = dt * (CHARGE_FIRE - 1);
      this.cooldown -= extra;
      this.cooldown2 -= extra;
    }
    this.animate(dt, world);
  }

  /**
   * Point the charge at somebody.
   *
   * The nearest enemy body inside `CHARGE_REACH` if there is one, because a
   * charge at a coordinate is a jog. Failing that, their headquarters — twenty
   * men sprinting at the enemy base is still a charge, and it is still where
   * the war is going to be.
   */
  private charge(world: World): void {
    const enemy = world.enemyTeam(this.team);
    let best: { gx: number; gy: number } | null = null;
    let bestD2 = CHARGE_REACH * CHARGE_REACH;
    for (const other of world.unitsOf(enemy)) {
      if (!other.alive || other.isDowned || other.isAirborne) continue;
      const dx = other.centreX - this.gx;
      const dy = other.centreY - this.gy;
      const d2 = dx * dx + dy * dy;
      if (d2 < bestD2) { bestD2 = d2; best = { gx: other.centreX, gy: other.centreY }; }
    }
    const at = best ?? world.homePosition(enemy);
    /*
     * Leased, so the charge actually happens.
     *
     * An officer who has adopted this trooper would otherwise re-issue its
     * formation slot on the next tick and the war cry would end in a jog back
     * to the rally point. For the length of the cry the only order that counts
     * is this one.
     */
    this.forcedMarch = WAR_CRY_SECONDS;
    this.orderMove(Math.round(at.gx), Math.round(at.gy), world, 2, true);
  }

  /**
   * The shout and the dust.
   *
   * Animation only — it touches no position, health or state — so a watching
   * page runs it too, from `World.replicaTick`, and derives everything it needs
   * from the trooper's own age.
   */
  animate(dt: number, world: World): void {
    this.mark.clear();
    if (!this.alive) return;
    const since = this.sinceLanded;
    if (since < 0 || since > WAR_CRY_SECONDS) return;

    if (since < SHOUT_SECONDS) {
      /*
       * Three arcs opening out from the mouth, and a bar-and-dot above them.
       *
       * The arcs are the sound; the mark above is the part that survives a
       * phone screen. Twenty of them appearing on one beat is what a war cry
       * looks like from a camera a hundred metres up.
       */
      const t = since / SHOUT_SECONDS;
      const fade = 1 - t;
      const head = -19;
      for (let i = 0; i < 3; i++) {
        const r = 3 + i * 2.5 + t * 4;
        this.mark.arc(0, head, r, -Math.PI * 0.85, -Math.PI * 0.15)
          .stroke({ color: 0xf2c14e, width: 1.2, alpha: fade * (0.9 - i * 0.22) });
      }
      const lift = this.reduced ? 0 : t * 3;
      this.mark.rect(-1, head - 13 - lift, 2, 5).fill({ color: 0xfff1c4, alpha: fade })
        .rect(-1, head - 7 - lift, 2, 2).fill({ color: 0xfff1c4, alpha: fade });
    }

    // Dust off the boots, out of one shared budget.
    const now = world.elapsed;
    if (dustClock !== now) {
      dustCredit = Math.min(DUST_RATE, dustCredit + DUST_RATE * Math.max(0, dt));
      dustClock = now;
    }
    if (!this.reduced && dustCredit >= 1 && this.state === UnitState.Moving) {
      dustCredit -= 1;
      world.effects.spawnDust(this.gx, this.gy, this.groundElevation);
    }
  }
}
