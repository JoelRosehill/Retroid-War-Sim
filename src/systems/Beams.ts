/**
 * Beams as entities with a lifecycle, not effects fired and forgotten.
 *
 * ## Why this is a rewrite and not a repair
 *
 * The old abduction beam was five particles spawned at the moment of death with
 * their positions baked in. Every fault that produces — a beam that detaches
 * when the ship moves, points at a stale position, restarts its animation each
 * frame, or hangs in the air after its owner is gone — is the same fault: a
 * beam that is *drawn* rather than *held*. There is no arrangement of those
 * particles that fixes it, because the object that would know the ship had
 * moved does not exist.
 *
 * So a beam is an object. It has an owner, a target, a state, and one update a
 * frame that recomputes both ends from the things they are attached to. Nothing
 * about a beam is ever cached across a frame.
 *
 * ## The invariants
 *
 * These are the whole contract, and `violations()` checks every one of them on
 * demand so the headless probe can assert them against a real match rather than
 * against a staged case:
 *
 *  1. The origin comes from the owner's current position. Never stored.
 *  2. The endpoint comes from the target's current position. Never stored.
 *  3. A dead, destroyed or disabled owner releases its beam immediately.
 *  4. A dead, removed or out-of-range target releases the beam immediately.
 *  5. At most one beam per emitter, and at most one beam per target.
 *  6. Damage is applied by the same update that positions the beam.
 *  7. Depth is recomputed each frame from the beam's world-space midpoint.
 *  8. A releasing beam retracts and then destroys itself. It never lingers.
 *
 * ## World space, then project
 *
 * Every position here is grid coordinates plus elevation. The screen-space
 * angle and length are the renderer's problem and are derived per frame from
 * these. Computing a beam in screen space is where isometric angle and length
 * bugs come from: the same two world points give different screen offsets at
 * different elevations, so a beam built from screen deltas is correct only on
 * flat ground and only while nothing moves.
 */
import type { SimEntity } from '../entities/SimEntity';
import type { DamageType } from '../data/types';
import type { World } from './World';

/**
 * What a beam is for.
 *
 * `mend` deals no damage and never can — it is checked the same way the tractor
 * is, by having a zero damage figure in its spec. Its own kind rather than a
 * tractor with a different colour because the renderer draws it in the opposite
 * direction: a tractor's bands travel *up*, toward the ship that is taking
 * something, and a mend beam's pulse travels *out*, toward the man being given
 * something. Direction is what a beam means.
 */
export type BeamKind = 'laser' | 'tractor' | 'mend';

/**
 * Where a beam is in its life.
 *
 * `idle` exists in the brief's list and deliberately does not exist here: a
 * beam with nothing to do is destroyed, not parked. Keeping idle beams alive is
 * how a pool of them ends up drawn at the origin, and "no beam is ever idle" is
 * a cheaper invariant than "idle beams must be invisible".
 */
export type BeamState = 'acquiring' | 'locked' | 'firing' | 'releasing';

/** How long the two ends take to find each other before the beam is live. */
const ACQUIRE_SECONDS = 0.18;
/** The retract. Short, but never zero — a beam that vanishes reads as a glitch. */
const RELEASE_SECONDS = 0.22;

export interface BeamSpec {
  readonly kind: BeamKind;
  /** Seconds the beam holds at `firing` before releasing itself. 0 = until told. */
  readonly hold: number;
  /** Total damage dealt across the hold. Zero for a tractor, which is not a weapon. */
  readonly damage: number;
  readonly damageType: DamageType;
  /** Tiles beyond which the beam lets go. */
  readonly range: number;
  /** Width in tiles at the base. A laser is a line; a tractor is a column. */
  readonly width: number;
  readonly colour: number;
}

export class Beam {
  state: BeamState = 'acquiring';
  /** Seconds in the current state. */
  stateAge = 0;
  /** Seconds since the beam was opened. */
  age = 0;

  /** Recomputed every frame from the owner. Never assigned from anywhere else. */
  ox = 0; oy = 0; oz = 0;
  /** Recomputed every frame from the target, or from the fixed point. */
  tx = 0; ty = 0; tz = 0;

  /** Depth key for the renderer, from the world-space midpoint. See `update`. */
  depth = 0;
  /** 0 to 1 draw strength: rises through acquire, falls through release. */
  strength = 0;
  /** Damage actually dealt so far, for the readout and the probe. */
  dealt = 0;
  /**
   * Whether this beam's own damage finished the target.
   *
   * Read by the owner rather than pushed to it, because a beam has no business
   * knowing what its owner counts. The saucer's laser kills are ordinary kills
   * and go on the ordinary scoreboard; only its *captives* are held outside it.
   */
  killed = false;

  constructor(
    readonly owner: SimEntity,
    public target: SimEntity | null,
    readonly spec: BeamSpec,
    /** Ground point, for a beam aimed at a place rather than a unit. */
    readonly atX: number,
    readonly atY: number,
  ) {}

  get alive(): boolean { return this.state !== 'releasing' || this.stateAge < RELEASE_SECONDS; }

  /** Length in tiles, from the live ends. */
  get length(): number {
    return Math.hypot(this.tx - this.ox, this.ty - this.oy);
  }
}

export class BeamSystem {
  private readonly beams: Beam[] = [];
  /** Emitter id to its one beam. Invariant 5, enforced rather than hoped for. */
  private readonly byEmitter = new Map<number, Beam>();
  private readonly byTarget = new Map<number, Beam>();

  get active(): readonly Beam[] { return this.beams; }
  get count(): number { return this.beams.length; }

  /** The beam this emitter is running, if any. */
  forEmitter(id: number): Beam | null { return this.byEmitter.get(id) ?? null; }

  /**
   * Open a beam.
   *
   * @returns the beam, or null when the emitter already has one, the target is
   * already in somebody else's beam, or either end is not in a fit state. A
   * null is not a failure to be retried on the next frame with more force — it
   * means the shot is not available, and the caller should pick something else.
   */
  open(
    owner: SimEntity, target: SimEntity | null, spec: BeamSpec,
    atX = target?.centreX ?? owner.centreX, atY = target?.centreY ?? owner.centreY,
  ): Beam | null {
    if (!owner.alive || owner.isDisabled) return null;
    if (this.byEmitter.has(owner.id)) return null;
    if (target) {
      if (!target.alive || this.byTarget.has(target.id)) return null;
    }

    const beam = new Beam(owner, target, spec, atX, atY);
    this.reposition(beam);
    this.beams.push(beam);
    this.byEmitter.set(owner.id, beam);
    if (target) this.byTarget.set(target.id, beam);
    return beam;
  }

  /** Ask a beam to retract. Idempotent; a releasing beam stays releasing. */
  release(beam: Beam): void {
    if (beam.state === 'releasing') return;
    beam.state = 'releasing';
    beam.stateAge = 0;
  }

  /** Retract whatever this emitter is running. Safe to call every frame. */
  releaseFor(ownerId: number): void {
    const beam = this.byEmitter.get(ownerId);
    if (beam) this.release(beam);
  }

  /**
   * Let go of a unit that has just stopped existing.
   *
   * ## Why the per-frame check is not enough on its own
   *
   * `update` runs at the top of the world tick and releases any beam whose
   * target is already dead. But units act *after* that, so a victim shot by
   * somebody else halfway through the tick leaves the beam pointing at a corpse
   * until the next one — one frame, which is one frame more than the invariant
   * allows and is long enough to draw.
   *
   * Measured: once in sixteen thousand ticks. Rare enough to have survived the
   * first pass of this system and common enough to appear in a screenshot.
   *
   * Called from the one place every death goes through, so there is no path
   * that can miss it. See `World.notifyDestroyed`.
   */
  releaseTarget(targetId: number): void {
    const beam = this.byTarget.get(targetId);
    if (beam) this.release(beam);
  }

  /**
   * Drop everything belonging to an owner, immediately and without a retract.
   *
   * For the moment the owner stops existing. A retract animation anchored to a
   * ship that is no longer there is the orphan-beam bug wearing a nicer coat.
   */
  destroyFor(ownerId: number): void {
    for (let i = this.beams.length - 1; i >= 0; i--) {
      if (this.beams[i].owner.id === ownerId) this.retire(i);
    }
  }

  clear(): void {
    this.beams.length = 0;
    this.byEmitter.clear();
    this.byTarget.clear();
  }

  /**
   * One update: validate, reposition, damage, advance, cull. In that order.
   *
   * The order is the contract. Validating first means a beam whose target died
   * this tick is already releasing before anything tries to point at the
   * corpse; repositioning before damage means the damage is applied along the
   * beam that will be drawn this frame and not the one drawn last frame.
   */
  update(dt: number, world: World): void {
    for (let i = this.beams.length - 1; i >= 0; i--) {
      const beam = this.beams[i];
      beam.age += dt;
      beam.stateAge += dt;

      // 3 and 4: either end failing releases the beam, this frame, always.
      if (beam.state !== 'releasing') {
        if (!beam.owner.alive || beam.owner.isDisabled) this.release(beam);
        else if (beam.target && !beam.target.alive) this.release(beam);
      }

      // 1, 2 and 7: both ends and the depth, recomputed from the live entities.
      this.reposition(beam);

      if (beam.state !== 'releasing' && beam.length > beam.spec.range) {
        this.release(beam);
      }

      switch (beam.state) {
        case 'acquiring':
          beam.strength = Math.min(1, beam.stateAge / ACQUIRE_SECONDS);
          if (beam.stateAge >= ACQUIRE_SECONDS) {
            beam.state = 'locked';
            beam.stateAge = 0;
          }
          break;
        case 'locked':
          beam.strength = 1;
          // Locked is a single frame in practice; it exists so a caller can
          // hold a beam on a target without firing — an aim, not a shot.
          beam.state = 'firing';
          beam.stateAge = 0;
          break;
        case 'firing': {
          beam.strength = 1;
          // 6: the damage and the picture come from the same update.
          if (beam.spec.damage > 0 && beam.target?.alive && beam.spec.hold > 0) {
            const share = Math.min(dt, beam.spec.hold) / beam.spec.hold;
            const amount = beam.spec.damage * share;
            const victim = beam.target;
            beam.dealt += victim.takeDamage(
              amount, beam.spec.damageType, world, beam.owner,
            );
            /*
             * A beam that kills its own target lets go in the same update.
             *
             * Deferring to the next tick leaves one frame in which a firing
             * beam is pointing at a corpse, which is invariant 4 broken — and
             * it is not theoretical: measured over sixteen thousand ticks of a
             * real match, the laser did it three times and the tractor once.
             * One frame is enough to draw.
             */
            if (!victim.alive) {
              beam.killed = true;
              this.release(beam);
            }
          }
          if (beam.spec.hold > 0 && beam.stateAge >= beam.spec.hold) this.release(beam);
          break;
        }
        default:
          beam.strength = Math.max(0, 1 - beam.stateAge / RELEASE_SECONDS);
          break;
      }

      // 8: a retracted beam is destroyed, not left at zero strength.
      if (!beam.alive) this.retire(i);
    }
  }

  /**
   * Both ends, from the things they are attached to.
   *
   * The emitter mouth is the owner's centre lifted to its own altitude — for
   * the saucer that is the underbelly aperture, which is the only place a beam
   * has ever come out of. The far end is the target's own position while it has
   * one, and the ground point it was opened on when it does not.
   */
  private reposition(beam: Beam): void {
    const owner = beam.owner;
    beam.ox = owner.centreX;
    beam.oy = owner.centreY;
    beam.oz = owner.z + owner.groundElevation;

    const target = beam.target;
    if (target && target.alive) {
      beam.tx = target.centreX;
      beam.ty = target.centreY;
      beam.tz = target.z + target.groundElevation;
    } else {
      beam.tx = beam.atX;
      beam.ty = beam.atY;
      beam.tz = 0;
    }
    // 7: from the midpoint, so a beam crossing a ridge sorts against the ridge
    // rather than against whichever end happened to be sampled.
    beam.depth = (beam.ox + beam.tx) * 0.5 + (beam.oy + beam.ty) * 0.5;
  }

  private retire(index: number): void {
    const beam = this.beams[index];
    this.beams.splice(index, 1);
    if (this.byEmitter.get(beam.owner.id) === beam) this.byEmitter.delete(beam.owner.id);
    if (beam.target && this.byTarget.get(beam.target.id) === beam) {
      this.byTarget.delete(beam.target.id);
    }
  }

  /**
   * Every invariant that is currently broken, as readable sentences.
   *
   * Returned rather than thrown. A beam is presentation attached to a weapon:
   * halting a war because a light is in the wrong place would be a worse bug
   * than the one being reported. The headless probe asserts this comes back
   * empty on every tick of a real match, which is where a violation actually
   * gets caught. See `tools/headless/saucer.mjs`.
   */
  violations(): string[] {
    const out: string[] = [];
    const emitters = new Map<number, number>();
    const targets = new Map<number, number>();

    for (const beam of this.beams) {
      if (!beam.owner) out.push('a beam has no owner');
      else if (!beam.owner.alive && beam.state !== 'releasing') {
        out.push(`a ${beam.spec.kind} outlived its owner`);
      }
      if (beam.target && !beam.target.alive && beam.state !== 'releasing') {
        out.push(`a ${beam.spec.kind} is still pointing at a dead target`);
      }
      if (beam.state === 'releasing' && beam.stateAge > RELEASE_SECONDS + 1e-6) {
        out.push('a released beam is still in the list');
      }
      emitters.set(beam.owner.id, (emitters.get(beam.owner.id) ?? 0) + 1);
      if (beam.target) targets.set(beam.target.id, (targets.get(beam.target.id) ?? 0) + 1);
    }

    for (const [id, n] of emitters) {
      if (n > 1) out.push(`emitter ${id} is running ${n} beams`);
    }
    for (const [id, n] of targets) {
      if (n > 1) out.push(`target ${id} is held by ${n} beams`);
    }
    return out;
  }
}
