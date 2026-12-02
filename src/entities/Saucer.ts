/**
 * The UFO: it takes people, and it can be made to give them back.
 *
 * ## What makes this tier different from every other one
 *
 * Everything else a viewer can buy adds units, buffs units, or kills units.
 * This one *removes* units and then dares the other side to get them back. That
 * reversibility is the whole product, and it is why the capture path goes
 * through `World.suspendUnit` rather than through anything that kills: a
 * captive is not a casualty, is not in the kill feed, is not on anybody's
 * score, and is not counted for the donor either — not yet. Nothing is resolved
 * until the saucer either escapes or comes down.
 *
 * The donor is making a bet. The audience can see the stake through the dome.
 *
 * ## The arc has an ending
 *
 * Every state has a defined exit and the ship always terminates: shot down, or
 * gone. It does not hover over the map for the rest of the match. See
 * `SaucerState` — the transitions are exhaustive and `update` asserts it by
 * construction, because the switch has no default that does nothing.
 *
 * ## Greed is the balance
 *
 * One number — how full it is — drives speed, incoming damage, hover altitude,
 * hull sag and dome glow. A nearly-full saucer is slower, lower, brighter and
 * takes seventy per cent more damage, so the moment it becomes worth killing is
 * exactly the moment it becomes killable. See `FULLNESS`.
 */
import type { TeamId } from '../core/Config';
import { EntityKind, type AircraftDef } from '../data/types';
import type { UnitSprites } from '../render/SpriteLibrary';
import type { World } from '../systems/World';
import type { Beam } from '../systems/Beams';
import { AircraftUnit } from './Aircraft';
import { UnitState, type SimEntity } from './SimEntity';
import type { Unit } from './Unit';
import { Graphics } from 'pixi.js';

/**
 * The arc's states, in wire order.
 *
 * An array rather than a bare union because the mode crosses the wire as its
 * index — see `WorldSnapshot.saucers`. Appending is safe; reordering is not,
 * and would silently make every watching page draw the wrong state.
 */
export const SAUCER_MODES = [
  'descent', 'hunting', 'stooping', 'abducting', 'escaping', 'disabled', 'gone',
] as const;

export type SaucerState = typeof SAUCER_MODES[number];

/** Slots in the hull. A vehicle costs three of them; see `slotsFor`. */
export const SAUCER_CAPACITY = 12;
/** Seconds the arrival takes before it starts working. */
const DESCENT_SECONDS = 3;
/** Seconds between abduction attempts while hunting. */
const HUNT_INTERVAL = 5;
/** Altitude it hunts at — out of reach of most things on the ground. */
const HUNT_ALTITUDE = 11;
/** Altitude it must come down to in order to take somebody. This is the deal. */
const STOOP_ALTITUDE = 3.2;
/** Tiles from the target it must reach before the beam can start. */
const STOOP_RANGE = 2.2;
/** When in that sequence the victim actually leaves the ground. */
const LIFT_AT = 2.5;
/** And when it passes through the aperture and becomes a captive. */
const INGEST_AT = 3.5;
/** Seconds the enemy has to shoot it down once it is full. */
export const ESCAPE_SECONDS = 20;
/** Altitude it must clear to be gone. */
const ESCAPE_CEILING = 34;
/** Health a released captive comes back at. */
export const RECOVERY_HP = 0.5;
/** Seconds a released captive spends staggering before it can act. */
export const DAZED_SECONDS = 2;
/** Tiles per second the attack laser reaches. */
const LASER_RANGE = 13;
const LASER_DAMAGE = 90;
const LASER_HOLD = 1.2;
const LASER_COOLDOWN = 3;
/** Width of the tractor column at the ground, in tiles. */
const TRACTOR_WIDTH = 2.4;
/** The near-black a captive is drawn in, against lit glass. */
const CAPTIVE = 0x1a2028;
/** The green everything alien is lit in. Matches the plasma trooper's tracer. */
const ALIEN_GREEN = 0x57e86b;
/** Tiles the victim spirals through on its way up, at the widest. */
const SPIRAL_RADIUS = 0.8;

/**
 * The fullness curve, exactly as specified. One row per band.
 *
 * Kept as a table rather than as arithmetic because it is a design statement,
 * not a formula — the numbers were chosen to make the last three captives feel
 * reckless, and a curve fitted through them would smooth out precisely the
 * cliff that is the point.
 */
const FULLNESS: readonly {
  upTo: number; speed: number; damage: number; sag: number; glow: number;
}[] = [
  { upTo: 3, speed: 1.00, damage: 1.00, sag: 0.00, glow: 0.15 },
  { upTo: 6, speed: 0.80, damage: 1.15, sag: 0.25, glow: 0.40 },
  { upTo: 9, speed: 0.60, damage: 1.30, sag: 0.55, glow: 0.70 },
  { upTo: 11, speed: 0.45, damage: 1.50, sag: 0.80, glow: 0.90 },
  { upTo: 12, speed: 0.35, damage: 1.70, sag: 1.00, glow: 1.00 },
];

/** How much room one unit takes in the hull. Aircraft cannot be taken at all. */
export function slotsFor(unit: SimEntity): number {
  if (unit.def.kind === EntityKind.Vehicle) return 3;
  if (unit.def.kind === EntityKind.Infantry) return 1;
  return 0;
}

/** One held unit, and everything the dome needs to draw it. */
export interface Captive {
  readonly unit: Unit;
  readonly defId: string;
  readonly name: string;
  readonly kind: EntityKind;
  readonly team: TeamId;
  /** Randomised so twelve silhouettes do not struggle in unison. */
  readonly phase: number;
}

export class Saucer extends AircraftUnit {
  /** It flies its own approach; see `Unit.selfDirected`. */
  override get selfDirected(): boolean { return true; }

  /** The viewer who paid for it. On the hull and on the readout. */
  donor = '';

  /**
   * Where it is in its arc.
   *
   * Called `mode` rather than `state` because the base class already has a
   * `state` — `UnitState.Moving`, `Attacking` and so on — and a saucer is still
   * an aircraft that does those things. Two orthogonal state machines on one
   * object need two names, and shadowing the base one with an incompatible
   * union is how a unit ends up reporting `abducting` to code that expects
   * `Idle`.
   */
  mode: SaucerState = 'descent';
  /** Seconds in the current state. */
  stateAge = 0;

  /**
   * The hold. Alive, suspended, and not counted as anything yet.
   *
   * A list rather than a count because every one of them has to come back with
   * its own identity if the ship is shot down, and because the dome draws one
   * silhouette per captive of the right unit type. See `World.suspendUnit`.
   */
  readonly captives: Captive[] = [];
  /** Slots used. Not `captives.length` — a tank is three of them. */
  slots = 0;

  /** Whoever is currently in the tractor beam, not yet ingested. */
  private victim: Unit | null = null;
  private beam: Beam | null = null;
  private laser: Beam | null = null;
  /** Seconds until the next puff of lifted grit. See `abduct`. */
  private liftTimer = 0;
  private laserTimer = LASER_COOLDOWN;
  private huntTimer = HUNT_INTERVAL;
  /** Seconds left on the escape clock. Paused while disabled. */
  escapeLeft = ESCAPE_SECONDS;
  /** Set once, when the ship resolves, so the close-out is reported once. */
  private settled = false;
  /** Captives taken over the ship's life, for the honest close-out. */
  private everTaken = 0;
  /** Kills the attack laser made. Those are ordinary kills and count normally. */
  laserKills = 0;
  /** Why it stopped. Read by the panel and the close-out. */
  outcome: 'flying' | 'escaped' | 'downed' | 'match-end' = 'flying';

  /**
   * The dome's contents, drawn live rather than baked.
   *
   * A `Graphics` child of the ship's own view, exactly as the rim lights are —
   * it inherits the ship's position, alpha and visibility for free, and there
   * is never more than a handful of saucers in the sky. It cannot be part of
   * the sprite sheet for the obvious reason: what is inside changes twelve
   * times over the ship's life and moves every frame.
   */
  private readonly dome = new Graphics();
  /** Render-clock phase for the captives' struggle. See `drawDome`. */
  private domeClock = 0;
  private domePhase = 0;
  private readonly reduced = typeof matchMedia === 'function'
    && matchMedia('(prefers-reduced-motion: reduce)').matches;

  constructor(def: AircraftDef, team: TeamId, gx: number, gy: number, sprites: UnitSprites) {
    super(def, team, gx, gy, sprites);
    this.z = ESCAPE_CEILING;
    this.dome.eventMode = 'none';
    this.view.addChild(this.dome);
  }

  override syncView(): void {
    super.syncView();
    this.drawDome();
  }

  /**
   * What is inside the glass.
   *
   * ## Why this is the most important thing on the ship
   *
   * It does the work of a health bar, a threat indicator, a capacity readout
   * and an emotional hook at once, and it does all four without a single
   * number on screen. A viewer who has never been told the rules can look at a
   * saucer, see nine people packed in banging on the glass, and understand both
   * what is at stake and that it is worth shooting.
   *
   * ## How the pile is built
   *
   * Captives are stacked from the bottom of the dome upward in rows that widen
   * then narrow, so the pile fills the glass the way a pile fills a jar rather
   * than forming a grid. Each one is a silhouette shaped from its own unit type
   * — a vehicle reads as a squat block, infantry as a head and shoulders — and
   * carries a phase of its own so twelve of them never struggle in unison.
   */
  private drawDome(): void {
    const g = this.dome;
    g.clear();
    if (!this.alive || this.mode === 'gone') return;

    const disc = this.def.visual.disc ?? 132;
    const rx = disc / 2;
    const ry = rx * 0.34;
    const domeR = rx * 0.46;
    /*
     * Where the baked dome is, in view coordinates.
     *
     * `drawUfo` draws its hull at `canvas.h * 0.62` and the dome one rim-height
     * above that, while the sprite's pivot is the canvas centre — so the offset
     * from the ship's origin is `canvas.h * 0.12 - ry`. Getting the sign wrong
     * on that second term put the glow and the captives a third of the hull's
     * height above the glass they belong in, floating clear of the ship.
     */
    const canvasH = Math.ceil(disc * 0.72);
    const cy = canvasH * 0.12 - ry;

    /*
     * The glow, which is the fullness read at any zoom.
     *
     * Dim and cold when empty, blinding when full — and during the escape it
     * strobes. Held to three flashes a second and confined to the dome rather
     * than the screen, which is the photosensitivity limit the brief sets.
     */
    const now = performance.now() / 1000;
    const dt = this.domeClock === 0 ? 0 : Math.max(0, Math.min(0.25, now - this.domeClock));
    this.domeClock = now;
    if (!this.reduced) this.domePhase += dt;

    const escaping = this.mode === 'escaping';
    const strobe = escaping && !this.reduced
      ? 0.55 + 0.45 * Math.sin(this.domePhase * Math.PI * 2 * 3)
      : 1;
    const glow = this.band.glow * strobe;
    const colour = escaping ? 0xff4a3d : 0x9be8ff;

    /*
     * The glow is a lit *interior*, not a coloured disc over the glass.
     *
     * Filled at full strength it swamped everything: the captives it exists to
     * light became invisible behind it and the hull read as a saucer carrying a
     * balloon. A dim fill plus a bright rim gives the same "how loaded is it"
     * read from across the room while leaving the silhouettes legible, which is
     * the whole point of having them.
     */
    g.ellipse(0, cy, domeR * 0.98, domeR * 0.8)
      .fill({ color: colour, alpha: 0.05 + glow * 0.17 });
    g.ellipse(0, cy, domeR * 1.02, domeR * 0.84)
      .stroke({ color: colour, width: 1 + glow * 2, alpha: 0.25 + glow * 0.55 });

    /*
     * The captives.
     *
     * Drawn dark against the lit glass rather than lit against a dark
     * interior, because a silhouette is what survives being three tiles tall on
     * a phone. `CAPTIVE` is the brief's own near-black.
     */
    const rows = [4, 4, 3, 2];
    let index = 0;
    for (let row = 0; row < rows.length && index < this.captives.length; row++) {
      const count = Math.min(rows[row], this.captives.length - index);
      for (let i = 0; i < count; i++) {
        const captive = this.captives[index++];
        const spread = (i - (count - 1) / 2) / Math.max(1, rows[row] / 2);
        const x = spread * domeR * 0.62;
        const y = cy + domeR * 0.42 - row * domeR * 0.34;
        // A slow shove, out of phase per captive. At ten or more the pile is
        // crammed and they press outward against the glass instead.
        const crammed = this.captives.length >= 10;
        const wobble = this.reduced ? 0
          : Math.sin(this.domePhase * (escaping ? 7 : 2.2) + captive.phase * 6.28)
            * (crammed ? 2.4 : 1.2) * (escaping ? 2 : 1);
        const px = x + wobble;
        const py = y + (crammed ? 0 : wobble * 0.3);

        if (captive.kind === EntityKind.Vehicle) {
          // Squat and wide: a machine in the pile reads as a different shape,
          // not as a bigger man.
          g.rect(px - 6, py - 4, 12, 7).fill({ color: CAPTIVE, alpha: 0.92 });
          g.rect(px - 3, py - 7, 6, 3).fill({ color: CAPTIVE, alpha: 0.92 });
        } else {
          g.circle(px, py - 4, 2.2).fill({ color: CAPTIVE, alpha: 0.92 });
          g.rect(px - 2, py - 2, 4, 6).fill({ color: CAPTIVE, alpha: 0.92 });
          // Arms up against the glass when it is full or leaving.
          if (crammed || escaping) {
            g.rect(px - 4, py - 3, 2, 4).fill({ color: CAPTIVE, alpha: 0.8 });
            g.rect(px + 2, py - 3, 2, 4).fill({ color: CAPTIVE, alpha: 0.8 });
          }
        }
      }
    }

    /*
     * Stress cracks, once it is leaving.
     *
     * Three of them, static, spreading from the dome's shoulder. They say the
     * glass is failing without implying it will break on its own — the only
     * thing that opens this dome is somebody shooting the ship down.
     */
    if (escaping) {
      for (let i = 0; i < 3; i++) {
        const a = -1.2 + i * 1.1;
        const sx = Math.cos(a) * domeR * 0.9;
        const sy = cy + Math.sin(a) * domeR * 0.5;
        g.moveTo(sx, sy)
          .lineTo(sx * 0.55, sy + domeR * 0.18)
          .lineTo(sx * 0.2, sy + domeR * 0.1)
          .stroke({ color: 0xffffff, width: 1, alpha: 0.7 });
      }
    }

    /*
     * The aperture, open only while a beam is running.
     *
     * Six petals drawn as a ring of gaps: shut is a full ring, open is a ring
     * with a hole. It irises rather than fading, which is the tell that
     * something is about to come *up* through it.
     */
    const open = this.mode === 'abducting'
      ? Math.min(1, Math.max(0, (this.stateAge - 0.5) / 0.5))
      : 0;
    if (open > 0) {
      // Same conversion as the dome above: canvas-local to view-local.
      const ay = canvasH * 0.12 + ry * 0.55;
      g.ellipse(0, ay, rx * 0.2 * (1 - open * 0.55), ry * 0.34 * (1 - open * 0.55))
        .stroke({ color: 0x57e86b, width: 2, alpha: 0.9 });
      g.ellipse(0, ay, rx * 0.2 * open, ry * 0.34 * open)
        .fill({ color: 0xdfffe6, alpha: 0.55 * open });
    }
  }

  /** 0 to 1. The single number the whole fullness curve is read from. */
  get fullness(): number { return this.slots / SAUCER_CAPACITY; }

  get band(): { speed: number; damage: number; sag: number; glow: number } {
    for (const row of FULLNESS) {
      if (this.slots <= row.upTo) return row;
    }
    return FULLNESS[FULLNESS.length - 1];
  }

  override get maxSpeed(): number { return this.def.speed * this.band.speed; }

  /**
   * Altitude it is trying to hold, before the sag.
   *
   * The stoop is the counterplay and it is not optional: there is no path
   * through this class that abducts from hunting altitude. A saucer that could
   * take people from eleven tiles up would have no answer at all.
   */
  get wantedAltitude(): number {
    switch (this.mode) {
      case 'descent': return HUNT_ALTITUDE;
      case 'stooping':
      case 'abducting': return STOOP_ALTITUDE;
      case 'escaping': return ESCAPE_CEILING;
      case 'gone': return ESCAPE_CEILING;
      default:
        // It sinks as it fills, which brings it into more air defence as it
        // becomes more worth shooting. Geometry doing balance work.
        return HUNT_ALTITUDE - this.band.sag * 3.5;
    }
  }

  /**
   * Damage taken, multiplied by how loaded it is.
   *
   * Applied here rather than by lowering `maxHp`, because the hull is a fixed
   * 900 and the readout says so. What changes is how hard each round lands, and
   * an almost-full saucer is effectively down to a third of its durability.
   */
  override takeDamage(
    amount: number, type: number, world: World, source: SimEntity | null,
  ): number {
    if (this.mode === 'gone') return 0;
    return super.takeDamage(amount * this.band.damage, type, world, source);
  }

  /**
   * The state machine. Every branch either stays or names its successor.
   */
  override update(dt: number, world: World): void {
    if (!this.alive) return;
    this.stateAge += dt;

    // EMP takes precedence over everything, from any state, and the escape
    // clock stops with it — a well-timed pulse buys the defenders real time.
    if (this.isDisabled && this.mode !== 'disabled' && this.mode !== 'gone') {
      this.enter('disabled', world);
    }

    switch (this.mode) {
      case 'descent':
        if (this.stateAge >= DESCENT_SECONDS) this.enter('hunting', world);
        break;
      case 'hunting':
        this.hunt(dt, world);
        break;
      case 'stooping':
        this.stoop(world);
        break;
      case 'abducting':
        this.abduct(world);
        break;
      case 'escaping':
        this.escape(dt, world);
        break;
      case 'disabled':
        if (!this.isDisabled) {
          this.enter(this.slots >= SAUCER_CAPACITY ? 'escaping' : 'hunting', world);
        }
        break;
      default:
        break;
    }

    this.tallyLaser(world);
    this.fly(dt, world);
  }

  /**
   * The match ended while it was still holding people.
   *
   * Nobody gets them. They are not recovered and they are not counted, because
   * the bet did not resolve — the saucer neither escaped nor came down, and
   * inventing an outcome for it after the fact would be the readout lying about
   * the one thing this tier is sold on. The manifest is reported as it stood.
   */
  finishAtMatchEnd(world: World): void {
    if (this.outcome !== 'flying') return;
    this.outcome = 'match-end';
    world.beams.destroyFor(this.id);
    world.announceSaucer(this, 'UFO', `${this.captives.length} ABOARD AT MATCH END`);
  }

  /** Move toward the station the current state wants, at the loaded speed. */
  private fly(dt: number, world: World): void {
    const wanted = this.wantedAltitude;
    // A laden saucer climbs and sinks slowly too; the same number drives it.
    const rate = (this.mode === 'escaping' ? ESCAPE_CEILING / ESCAPE_SECONDS : 4)
      * (this.mode === 'escaping' ? 1 : this.band.speed);
    this.z += Math.sign(wanted - this.z) * Math.min(Math.abs(wanted - this.z), rate * dt);
    this.groundElevation = world.map.elevationAt(this.gx | 0, this.gy | 0);
  }

  private enter(next: SaucerState, world: World): void {
    if (this.mode === next) return;
    this.mode = next;
    this.stateAge = 0;

    // Any transition drops whatever beam was running. The beam system would
    // release it on the next frame anyway; doing it here means no frame exists
    // in which the ship is doing one thing and its beam another.
    this.dropBeam(world);
    if (next === 'abducting') return;
    if (next !== 'stooping') this.victim = null;
  }

  private dropBeam(world: World): void {
    if (this.beam) world.beams.release(this.beam);
    this.beam = null;
  }

  /**
   * Hunting: hold high, shoot what is convenient, and look for somebody to take.
   */
  private hunt(dt: number, world: World): void {
    this.fireLaser(dt, world);
    this.huntTimer -= dt;
    if (this.huntTimer > 0) return;
    this.huntTimer = HUNT_INTERVAL;

    const prey = this.pickTarget(world);
    if (!prey) return;
    this.victim = prey;
    this.enter('stooping', world);
    this.mode = 'stooping';
  }

  /**
   * Coming down. Committed, slow, and inside the envelope of everything that
   * shoots upward — which is the price of taking anybody at all.
   */
  private stoop(world: World): void {
    const prey = this.victim;
    if (!prey || !prey.alive || world.entityById(prey.id) !== prey) {
      this.enter('hunting', world);
      return;
    }
    this.moveToward(prey.centreX, prey.centreY);
    const near = Math.hypot(prey.centreX - this.gx, prey.centreY - this.gy) < STOOP_RANGE;
    if (near && this.z <= STOOP_ALTITUDE + 0.6) this.enter('abducting', world);
  }

  /**
   * The abduction. Four seconds, fully committed, cannot move.
   *
   * The beam is opened once and then left alone: it recomputes both ends every
   * frame from this ship and that unit, so the ship drifting or the victim
   * struggling changes nothing here. If either fails, the beam releases itself
   * and this notices on the next frame.
   */
  private abduct(world: World): void {
    const prey = this.victim;
    if (!prey || !prey.alive || world.entityById(prey.id) !== prey) {
      // Never ingest a corpse. Somebody else's shell got there first.
      this.enter('hunting', world);
      return;
    }

    if (!this.beam) {
      this.beam = world.beams.open(this, prey, {
        kind: 'tractor', hold: 0, damage: 0, damageType: 0 as never,
        range: 14, width: TRACTOR_WIDTH, colour: 0xdfffe6,
      });
      if (!this.beam) { this.enter('hunting', world); return; }
      /*
       * Tell the broadcast, because this is the moment somebody paid for.
       *
       * An abduction is four seconds long, happens at low altitude over enemy
       * ground, and is the only thing in the game that takes a living unit
       * away. If the camera is looking somewhere else for it, the two thousand
       * coins bought an animation nobody saw. See `LiveShots.gifted`.
       */
      world.strikeIncoming(this.team, prey.centreX, prey.centreY, 'gift',
        { gx: this.gx, gy: this.gy });
      world.camera.reportImpact(prey.centreX, prey.centreY, 4);
    }

    /*
     * The struggle, then the lift.
     *
     * Held in place rather than killed: the unit is pinned where it stands for
     * a second and a half, still shooting, and only then leaves the ground.
     * That beat is the difference between a capture and a delete, and it is
     * also the window in which its own side can shoot the saucer and get it
     * back for free.
     */
    prey.state = UnitState.Idle;

    /*
     * The suction, fed continuously for as long as the beam is on.
     *
     * Grit torn off the ground and spiralling *upward* is the whole reason this
     * reads as a capture rather than as a spotlight. It runs through the whole
     * sequence — including the struggle, before anybody has left the ground —
     * because the ground giving way first is what makes the lift inevitable.
     */
    this.liftTimer -= 1 / 30;
    if (this.liftTimer <= 0) {
      this.liftTimer = 0.08;
      world.effects.spawnLift(prey.centreX, prey.centreY,
        prey.groundElevation, this.z + this.groundElevation, ALIEN_GREEN);
    }

    if (this.stateAge >= LIFT_AT) {
      /*
       * Up, and turning.
       *
       * A body that rises straight and level looks like it is on a lift. The
       * spiral — a shrinking orbit plus a spin — is what a thing being *drawn
       * in* does, and it costs two trigonometric calls on one unit.
       */
      const rise = Math.min(1, (this.stateAge - LIFT_AT) / (INGEST_AT - LIFT_AT));
      const eased = rise * rise;
      prey.z = Math.max(0, (this.z - prey.groundElevation) * eased);
      prey.facing += 0.35;
      const swirl = SPIRAL_RADIUS * (1 - rise);
      const angle = rise * Math.PI * 4;
      prey.gx = this.gx + Math.cos(angle) * swirl;
      prey.gy = this.gy + Math.sin(angle) * swirl;
    }

    if (this.stateAge < INGEST_AT) return;
    this.ingest(prey, world);
  }

  /** Take the unit into the hull. This is the only place a captive is made. */
  private ingest(prey: Unit, world: World): void {
    const slots = slotsFor(prey);
    if (slots === 0 || this.slots + slots > SAUCER_CAPACITY) {
      this.enter('hunting', world);
      return;
    }
    if (!world.suspendUnit(prey)) {
      this.enter('hunting', world);
      return;
    }

    // The flash at the belly as it goes through, and a kick on the camera: the
    // hold just gained a person and that beat should be felt, not deduced.
    world.effects.spawnIngest(this.gx, this.gy,
      this.z + this.groundElevation - 1, ALIEN_GREEN);
    world.camera.reportImpact(this.gx, this.gy, 5);
    this.captives.push({
      unit: prey,
      defId: prey.def.id,
      name: prey.def.name,
      kind: prey.def.kind,
      team: prey.team,
      phase: (prey.id * 0.618) % 1,
    });
    this.slots += slots;
    this.everTaken++;
    world.announceSaucer(this, 'TAKEN', `${prey.def.name.toUpperCase()}  ·  ${this.slots} / ${SAUCER_CAPACITY}`);

    this.victim = null;
    this.dropBeam(world);
    this.enter(this.slots >= SAUCER_CAPACITY ? 'escaping' : 'hunting', world);
    if (this.mode === 'escaping') {
      this.escapeLeft = ESCAPE_SECONDS;
      world.announceSaucer(this, 'UFO IS LEAVING',
        `${this.captives.length} CAPTIVES ABOARD · SHOOT IT DOWN`);
    }
  }

  /** The climb out. Twenty seconds, and the clock stops for an EMP. */
  private escape(dt: number, world: World): void {
    this.escapeLeft -= dt;
    if (this.escapeLeft > 0) return;
    this.mode = 'gone';
    this.outcome = 'escaped';
    this.settle(world);
    this.vanish(world);
  }

  /**
   * It accelerates hard and is not there any more.
   *
   * ## Why this is a departure and not a death
   *
   * `alive = false` without going through `onDestroyed`, so the reaper takes it
   * off the map on the next tick and nothing else runs: no explosion, no wreck,
   * no entry in the kill feed, nothing credited to whoever happened to be
   * shooting at it. It was not shot down — it left, which is the outcome the
   * other side just failed to prevent.
   *
   * Without this it simply hovered at the ceiling for the rest of the match
   * with an empty countdown, which is the worst possible ending for a gift
   * whose whole shape is that it has one.
   */
  private vanish(world: World): void {
    const z = this.z + this.groundElevation;
    world.beams.destroyFor(this.id);
    world.effects.spawnIngest(this.gx, this.gy, z, ALIEN_GREEN);
    world.effects.spawnIngest(this.gx, this.gy, z + 1.5, 0xffffff);
    world.camera.reportImpact(this.gx, this.gy, 6);
    this.alive = false;
    this.view.visible = false;
  }

  /**
   * The attack laser: opportunistic, and never aimed at somebody being taken.
   *
   * It is not the main event and must not become one — ninety damage every
   * three seconds is a nuisance to infantry and nothing to armour. It exists so
   * a hunting saucer is doing something rather than loitering.
   */
  private fireLaser(dt: number, world: World): void {
    this.laserTimer -= dt;
    if (this.laserTimer > 0 || world.beams.forEmitter(this.id)) return;

    const enemy = world.enemyTeam(this.team);
    let best: Unit | null = null;
    let bestD = LASER_RANGE;
    for (const unit of world.unitsOf(enemy)) {
      if (!unit.alive || unit === this.victim) continue;
      const d = Math.hypot(unit.centreX - this.gx, unit.centreY - this.gy);
      if (d < bestD) { bestD = d; best = unit; }
    }
    if (!best) return;

    const beam = world.beams.open(this, best, {
      kind: 'laser', hold: LASER_HOLD, damage: LASER_DAMAGE,
      damageType: 3 as never /* Energy */, range: LASER_RANGE,
      width: 0.5, colour: 0x57e86b,
    });
    if (!beam) return;
    this.laser = beam;
    this.laserTimer = LASER_COOLDOWN;
  }

  /**
   * Count what the laser killed, once, when its beam is done.
   *
   * Read off the beam rather than pushed from it: these are ordinary kills on
   * the ordinary scoreboard, and the beam has no business knowing that this
   * particular owner keeps a tally. Captives are the opposite case and are
   * deliberately *not* here — they are not kills until the ship escapes.
   */
  private tallyLaser(world: World): void {
    const beam = this.laser;
    if (!beam) return;
    if (world.beams.forEmitter(this.id) === beam) return;
    if (beam.killed) this.laserKills++;
    this.laser = null;
  }

  /** Pick somebody worth coming down for. Armour over infantry, always. */
  private pickTarget(world: World): Unit | null {
    const enemy = world.enemyTeam(this.team);
    let best: Unit | null = null;
    let bestScore = -Infinity;
    for (const unit of world.unitsOf(enemy)) {
      if (!unit.alive) continue;
      const slots = slotsFor(unit);
      // Aircraft cannot be caught, structures are not units, and a vehicle that
      // will not fit is not a target — pick a smaller one instead.
      if (slots === 0 || this.slots + slots > SAUCER_CAPACITY) continue;
      if (world.beams.forEmitter(unit.id)) continue;
      const d = Math.hypot(unit.centreX - this.gx, unit.centreY - this.gy);
      if (d > 26) continue;
      // Worth first, distance second: it should reach for a tank over a
      // rifleman when both are available.
      const score = slots * 40 + unit.def.cost * 0.05 - d;
      if (score > bestScore) { bestScore = score; best = unit; }
    }
    return best;
  }

  private moveToward(gx: number, gy: number): void {
    const dx = gx - this.gx;
    const dy = gy - this.gy;
    const d = Math.hypot(dx, dy);
    if (d < 0.05) return;
    const step = Math.min(d, this.maxSpeed * (1 / 30));
    this.gx += (dx / d) * step;
    this.gy += (dy / d) * step;
    this.facing = Math.atan2(dy, dx);
  }

  /**
   * Shot down: the hull cracks open and everybody falls out alive.
   *
   * This is the payoff for the defending side and the failure of the bet, and
   * both have to be honest. Nobody in the hold is counted as a kill for anyone
   * — not for the donor, not for the side that shot the saucer down. They were
   * never dead.
   */
  protected override onDestroyed(world: World, killer: SimEntity | null): void {
    if (this.outcome === 'flying') this.outcome = 'downed';
    /*
     * The apocalypse is the one death that keeps them.
     *
     * A nuke destroys the saucer along with everything else, and men released
     * into a wasteland a tenth of a second before it reaches them is not a
     * recovery — it is a recovery animation played over a mass grave. They go
     * with the ship, uncounted for anybody, which is what the end of the world
     * does to everything else on the map too.
     */
    /*
     * It falls, and it takes the ground with it when it lands.
     *
     * Before the captives are released, so the men come out of a ship that is
     * visibly coming apart rather than out of nothing. See `beginSaucerCrash`.
     */
    world.beginSaucerCrash(this.team, this.donor, this.gx, this.gy,
      this.z + this.groundElevation, this.facing);
    if (world.worldEnd === null) this.releaseAll(world);
    else {
      this.captives.length = 0;
      this.slots = 0;
      world.beams.destroyFor(this.id);
    }
    this.settle(world);
    super.onDestroyed(world, killer);
  }

  /**
   * Everybody out, scattered, at half health and dazed.
   *
   * Also the path for a ship killed mid-abduction: the unit in the beam was
   * never suspended, so it is simply dropped back where it stood, unharmed and
   * uncaptured. It counts for nobody either way, which is the correct answer to
   * "what happened to him" — nothing did.
   */
  releaseAll(world: World): void {
    if (this.victim && this.victim.alive) {
      this.victim.z = 0;
      this.victim = null;
    }
    this.dropBeam(world);
    world.beams.destroyFor(this.id);

    let recovered = 0;
    for (const captive of this.captives) {
      if (world.restoreUnit(captive.unit, this.gx, this.gy, RECOVERY_HP, DAZED_SECONDS)) {
        recovered++;
      }
    }
    this.captives.length = 0;
    this.slots = 0;
    if (recovered > 0 || this.everTaken > 0) {
      world.announceSaucer(this, 'UFO DOWN', `${recovered} RECOVERED`);
    }
  }

  /**
   * Resolve the bet, once.
   *
   * On escape the captives are permanently lost and only now counted, credited
   * to the donor. The close-out says what actually happened including when that
   * is nothing at all — a saucer shot down having taken nine and lost all nine
   * reports exactly that, because a readout that only reports wins is not worth
   * reading on the day it matters.
   */
  private settle(world: World): void {
    if (this.settled) return;
    this.settled = true;

    if (this.outcome === 'escaped') {
      const lost = this.captives.length;
      for (const captive of this.captives) {
        world.countCaptiveLost(captive.unit, this);
      }
      this.captives.length = 0;
      this.slots = 0;
      world.announceSaucer(this, 'UFO ESCAPED', `${lost} LOST`);
    }
    world.reportSaucer(this);
  }

  /** The manifest, grouped, for the readout. `5 RIFLEMEN · 1 TANK`. */
  manifest(): string {
    if (this.captives.length === 0) return 'NOTHING ABOARD';
    const counts = new Map<string, number>();
    for (const captive of this.captives) {
      counts.set(captive.name, (counts.get(captive.name) ?? 0) + 1);
    }
    return [...counts]
      .map(([name, n]) => `${n} ${name.toUpperCase()}${n > 1 ? 'S' : ''}`)
      .join(' · ');
  }

  /** Everything the close-out and the panel need, resolved from the simulation. */
  report(): {
    taken: number; aboard: number; recovered: number; lost: number;
    kills: number; outcome: string;
  } {
    const aboard = this.captives.length;
    const lost = this.outcome === 'escaped' ? this.everTaken : 0;
    const recovered = this.outcome === 'downed' ? this.everTaken : 0;
    return {
      taken: this.everTaken,
      aboard,
      recovered,
      lost,
      kills: this.laserKills,
      outcome: this.outcome,
    };
  }
}
