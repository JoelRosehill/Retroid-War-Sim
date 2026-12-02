/**
 * The field medic: it goes to the wounded, and it takes casualties back.
 *
 * ## What this replaces
 *
 * The five-coin MEDICS tier was three ordinary infantry with a `healRate` and
 * one line of behaviour — heal whoever happens to be within four and a half
 * tiles, twice a second, from wherever it was standing. It never moved toward
 * anybody, nothing it did was visible past two tiles, and no outcome in the
 * match was different for it having been bought. It was the only gift in the
 * game with no dedicated code of any kind.
 *
 * ## The one idea
 *
 * A downed man is not a dead man if a medic can reach him in time. Nothing else
 * in this game reverses a loss: every other tier adds units, buffs units, or
 * kills units. The UFO takes enemy units away and dares the other side to get
 * them back; this is the same idea on the friendly side, and it is the only
 * thing on the board that can undo a casualty.
 *
 * The downed state itself lives in `World.tryDownInsteadOfDying`, because it is
 * a fact about the death path rather than about this class. What lives here is
 * the reason a casualty is worth having: somebody who runs to it.
 *
 * ## Why it is a subclass
 *
 * Three overrides — where it wants to be, what it is doing, and what it draws —
 * and each is a different method. The alternative was `if (def.healRate)`
 * scattered through movement, targeting and rendering code that has nothing
 * else to do with medics. Same argument as `MarksmanUnit`, which is the other
 * infantry the game gives its own class to.
 */
import { Graphics } from 'pixi.js';
import type { TeamId } from '../core/Config';
import { EntityKind, type InfantryDef } from '../data/types';
import type { UnitSprites } from '../render/SpriteLibrary';
import type { Beam } from '../systems/Beams';
import type { World } from '../systems/World';
import { InfantryUnit } from './Infantry';
import { UnitState, type SimEntity } from './SimEntity';
import type { Unit } from './Unit';

/** What the medic is doing. Shown on the readout; see `MedicPanel`. */
export type MedicState = 'follow' | 'responding' | 'treating';

/** Tiles it will run to reach somebody. Matches the world's casualty reach. */
const TRIAGE_RANGE = 11;
/** And how close it has to get before it can work. */
const TREAT_RANGE = 1.6;
/** Multiplier on its speed while answering a casualty. It runs. */
const RESPONSE_SPRINT = 1.7;
/** Health fraction below which a standing man is worth walking to. */
const WOUNDED_AT = 0.55;
/** Seconds between re-picking a patient, so three medics do not swarm one man. */
const TRIAGE_INTERVAL = 0.4;
/** Health a second the mend beam restores. Half again the old passive rate. */
const MEND_RATE = 32;

export class MedicUnit extends InfantryUnit {
  /** The viewer who paid for it, for the saved-count and the readout. */
  giftDonor = '';

  medicState: MedicState = 'follow';
  /** Who it is going to, or working on. */
  private patient: Unit | null = null;
  private beam: Beam | null = null;
  private triageTimer = 0;
  /** Men this one has personally taken back off the ground. */
  saves = 0;

  /**
   * The kit light and the kneel, drawn live.
   *
   * A `Graphics` child of its own view, exactly as the saucer's dome and the
   * aircraft rim lights are: it inherits position, alpha and visibility for
   * free, and a medic is a small sprite that needs one bright thing on it to be
   * findable in a crowd of forty riflemen.
   */
  private readonly kit = new Graphics();
  private kitPhase = 0;
  private kitClock = 0;

  constructor(def: InfantryDef, team: TeamId, gx: number, gy: number, sprites: UnitSprites) {
    super(def, team, gx, gy, sprites);
    this.kit.eventMode = 'none';
    this.view.addChild(this.kit);
  }

  /**
   * Faster while answering a casualty.
   *
   * The sprint is most of what makes the mechanic readable: a medic that
   * strolls to a dying man is a medic nobody watches. Twelve seconds is not
   * long, and crossing eleven tiles at two and a bit tiles a second uses most
   * of it — so the run is not decoration, it is the difference between arriving
   * and not.
   */
  override get maxSpeed(): number {
    return this.def.speed * (this.medicState === 'responding' ? RESPONSE_SPRINT : 1);
  }

  override update(dt: number, world: World): void {
    if (!this.alive || this.isDowned) return;
    this.triage(dt, world);

    if (this.medicState === 'follow') {
      // Nothing to do: behave exactly like the infantry it is, which means it
      // walks with its side and defends itself with its sidearm.
      super.update(dt, world);
      return;
    }

    const patient = this.patient;
    if (!patient || !patient.alive || world.entityById(patient.id) !== patient) {
      this.release(world);
      super.update(dt, world);
      return;
    }

    const gap = Math.hypot(patient.centreX - this.gx, patient.centreY - this.gy);
    if (gap > TREAT_RANGE) {
      this.medicState = 'responding';
      this.releaseBeam(world);
      /*
       * Walked toward directly rather than pathed.
       *
       * A casualty is somewhere its own side was standing a moment ago, so the
       * ground between is ground this unit could already walk. Asking the path
       * service for a route to a point four tiles away, four times a second,
       * for three medics, would cost more than the entire tier.
       */
      this.stepToward(patient.centreX, patient.centreY, dt);
      this.state = UnitState.Moving;
      this.drawKit();
      return;
    }

    this.medicState = 'treating';
    this.state = UnitState.Repairing;
    this.treat(patient, dt, world);
    this.drawKit();
  }

  /**
   * Pick somebody, and prefer the ones on a clock.
   *
   * Downed men outrank wounded men absolutely — a bleed-out timer is a deadline
   * and a wounded rifleman is not — and within each group the nearest wins. A
   * casualty somebody else is already treating is skipped, which is the whole
   * of the "three medics do not swarm one man" rule and costs one field.
   */
  private triage(dt: number, world: World): void {
    this.triageTimer -= dt;
    if (this.triageTimer > 0) return;
    this.triageTimer = TRIAGE_INTERVAL;

    // Keep working on a patient that still needs it.
    const held = this.patient;
    if (held?.alive && (held.isDowned || held.healthFraction < 1)
      && Math.hypot(held.centreX - this.gx, held.centreY - this.gy) <= TRIAGE_RANGE) {
      return;
    }

    let best: Unit | null = null;
    let bestScore = -Infinity;
    world.unitHash.query(this.gx, this.gy, TRIAGE_RANGE, (other) => {
      if (other === this || other.team !== this.team || !other.alive) return;
      if (other.def.kind !== EntityKind.Infantry) return;
      if (world.claimedByMedic(other, this)) return;
      const gap = Math.hypot(other.centreX - this.gx, other.centreY - this.gy);
      if (other.isDowned) {
        // A thousand ahead of any wounded man, so the ordering cannot be
        // reached by distance alone however far away the casualty is.
        const score = 1000 - gap;
        if (score > bestScore) { bestScore = score; best = other; }
        return;
      }
      if (other.healthFraction >= WOUNDED_AT) return;
      const score = (1 - other.healthFraction) * 10 - gap;
      if (score > bestScore) { bestScore = score; best = other; }
    });

    if (best === this.patient) return;
    this.releaseBeam(world);
    this.patient = best;
    this.medicState = best ? 'responding' : 'follow';
  }

  /** Mend, and take a casualty back if that is what this one is. */
  private treat(patient: Unit, dt: number, world: World): void {
    if (!this.beam) {
      this.beam = world.beams.open(this, patient, {
        kind: 'mend', hold: 0, damage: 0, damageType: 0 as never,
        range: TRIAGE_RANGE + 2, width: 0.4, colour: 0xf2c14e,
      });
    }

    if (patient.isDowned) {
      /*
       * Stabilising takes a moment, and the moment is the point.
       *
       * An instant revive on contact would make the run irrelevant — the whole
       * tension of the mechanic is a medic kneeling over somebody with a clock
       * running, in the open, while the fight goes on around them.
       */
      this.stabilising += dt;
      if (this.stabilising >= STABILISE_SECONDS) {
        this.stabilising = 0;
        if (world.reviveDowned(patient, this)) this.saves++;
        this.release(world);
      }
      return;
    }

    this.stabilising = 0;
    patient.heal(MEND_RATE * dt);
    if (patient.healthFraction >= 1) this.release(world);
  }

  /** Seconds spent kneeling over the current casualty. See `treat`. */
  private stabilising = 0;

  private release(world: World): void {
    this.releaseBeam(world);
    this.patient = null;
    this.stabilising = 0;
    this.medicState = 'follow';
  }

  private releaseBeam(world: World): void {
    if (this.beam) world.beams.release(this.beam);
    this.beam = null;
  }

  /** Whoever this medic is committed to, so no two take the same man. */
  get claimed(): Unit | null { return this.patient; }

  /** Straight-line movement toward a point, at the sprinting speed. */
  private stepToward(gx: number, gy: number, dt: number): void {
    const dx = gx - this.gx;
    const dy = gy - this.gy;
    const d = Math.hypot(dx, dy);
    if (d < 0.02) return;
    const step = Math.min(d, this.maxSpeed * dt);
    this.gx += (dx / d) * step;
    this.gy += (dy / d) * step;
    this.facing = Math.atan2(dy, dx);
  }

  protected override onDestroyed(world: World, killer: SimEntity | null): void {
    this.releaseBeam(world);
    world.beams.destroyFor(this.id);
    super.onDestroyed(world, killer);
  }

  /**
   * The kit lamp: a gold pulse on its shoulder, brighter while it works.
   *
   * One bright thing, so a medic can be picked out of a line of forty riflemen
   * without a nameplate. Run off the render clock rather than simulation time
   * for the same reason the aircraft rim lights are — it carries no information
   * beyond "this one is a medic, and it is busy".
   */
  private drawKit(): void {
    const now = performance.now() / 1000;
    const dt = this.kitClock === 0 ? 0 : Math.max(0, Math.min(0.25, now - this.kitClock));
    this.kitClock = now;
    this.kitPhase += dt * (this.medicState === 'treating' ? 5.5 : 1.8);

    const pulse = 0.55 + 0.45 * Math.sin(this.kitPhase);
    const busy = this.medicState !== 'follow';
    this.kit.clear();
    this.kit
      .rect(-4, -14, 3, 3)
      .fill({ color: 0xf2c14e, alpha: busy ? 0.55 + 0.45 * pulse : 0.4 });
    if (!busy) return;
    // A cross over its head while it is working, which is the read at distance.
    this.kit
      .rect(-1, -22, 2, 6).fill({ color: 0xfff6dc, alpha: 0.9 * pulse })
      .rect(-3, -20, 6, 2).fill({ color: 0xfff6dc, alpha: 0.9 * pulse });
  }
}

/** Seconds a medic must kneel before a casualty is back on his feet. */
const STABILISE_SECONDS = 1.6;
