/**
 * Aircraft ignore the ground grid entirely — they steer directly toward their
 * goal on a turn-rate constraint and live on an elevated render layer. Each one
 * projects a semi-transparent shadow onto the terrain directly below, which is
 * what communicates altitude in an isometric view where "higher on screen" is
 * otherwise ambiguous with "further away".
 */
import { Graphics, Sprite } from 'pixi.js';
import { Unit } from './Unit';
import { UnitState } from './SimEntity';
import { MoveClass } from '../pathfinding/NavGrid';
import type { World } from '../systems/World';
import type { TeamId } from '../core/Config';
import { ELEV_STEP } from '../core/Config';
import type { AircraftDef } from '../data/types';
import type { UnitSprites } from '../render/SpriteLibrary';
import { SAUCER_RIM_DROP, SAUCER_RIM_RATIO } from '../render/sprites/units';
import { clamp, damp, dist, turnToward } from '../core/MathUtils';
import { gridToScreen } from '../iso/Iso';

/**
 * Tiles from its move goal at which an aircraft counts as arrived.
 *
 * Generous, because an aircraft does not stop — it circles. A tight radius would
 * be crossed and re-crossed every orbit; this is wider than the turn any of them
 * can hold, so an arrival is decided once.
 */
const AIR_ARRIVE_RADIUS = 3.5;

/** Seconds between exhaust puffs on a munition or a launch. */
const TRAIL_INTERVAL = 0.05;

/** What the aircraft is currently doing between the front and the pad. */
const enum Sortie {
  /** Armed and fighting. */
  Active = 0,
  /** Out of ordnance, flying back to a pad. */
  Rearming = 1,
  /** Parked on the pad with the clock running. */
  OnPad = 2,
  /** No pad left to return to; heading home to be written off. */
  Stranded = 3,
}

/**
 * How far above its cruise height a descending craft appears, as a multiple.
 *
 * High enough to be a speck when it arrives and to take about two seconds to
 * come down under the existing damp — which is long enough for infantry to look
 * up and short enough that nobody is waiting for the gift to start.
 */
const DESCENT_START = 5;
/**
 * Altitude above cruise, as a multiple, at which a descending craft may fire.
 *
 * It descends *then* works: opening fire on the way down would collapse the
 * arrival and the gun run into one indistinct event, and the arrival is half of
 * what this tier is selling.
 */
const DESCENT_READY = 1.35;

/**
 * Lights around the rim of a disc, and the rate they turn at.
 *
 * Ten because it is the largest count that still resolves as *discrete points*
 * at broadcast zoom — twelve or more smear into a continuous ring, and a ring
 * that is always the same brightness cannot say anything about health.
 */
const RIM_LIGHTS = 10;
/** Radians per second at rest, and the multiple while the gun is working. */
const RIM_SPIN = 1.5;
const RIM_SPIN_FIRING = 3.2;
/** Seconds the faster rotation persists after the last round. */
const RIM_SPIN_DECAY = 0.55;

/**
 * How long each rim light survives, by its position on the ring.
 *
 * A light is lit while its rank is under the number the hull's health allows,
 * so the ring empties in this order: 3 is the last light standing, 4 is the
 * first to go. Scattered rather than sequential on purpose — lights dying in
 * index order would read as a dark arc rotating around the craft, which looks
 * like part of the animation rather than like damage. Failing in a scatter
 * reads as *lights going out*, which is the health bar this tier buys instead
 * of putting a health bar on something unidentified.
 *
 * A table rather than a search, so the ring costs ten array reads a frame.
 */
const RIM_SURVIVAL_RANK: readonly number[] = [2, 7, 4, 0, 9, 6, 3, 8, 1, 5];

/** Vertical hover wobble in pixels, at the point the hull is nearly gone. */
const HOVER_WOBBLE = 2.6;

/** The rim palette. A light that is out is still drawn — see `drawRim`. */
const RIM_VIOLET = 0xb07cff;
const RIM_CORE = 0xe6d8ff;
const RIM_DEAD = 0x2a2333;

export class AircraftUnit extends Unit {
  declare readonly def: AircraftDef;

  /** Shadow lives in its own layer so it never sorts above ground units. */
  readonly shadowSprite: Sprite | null;
  private rotorSprite: Sprite | null = null;
  private lifetime: number;
  private returning = false;

  /** Rounds left this sortie; Infinity for unarmed and one-shot types. */
  private rounds: number;
  private sortie = Sortie.Active;
  private rearmTimer = 0;
  /** Seconds until the next exhaust puff, for one-shot munitions and launches. */
  private trailTimer = 0;
  /** Pad being flown to, held so the aircraft doesn't re-pick one every tick. */
  private padId = -1;
  /** Completed rearm cycles, for the debug overlay. */
  private sorties = 0;

  /**
   * The rotating perimeter lights, for craft drawn as a disc.
   *
   * A `Graphics` child of the craft's own view rather than an entry in one of
   * the battlefield overlays. Three of those already exist and a fourth was
   * owed a base class before it was written — but this is not a fourth: the
   * lights belong to *this craft*, they inherit its alpha and visibility for
   * free, and there are never more than a handful of discs in the air.
   */
  private readonly rimSprite: Graphics | null;
  /** Accumulated rotation, and the wall clock it was last advanced from. */
  private rimPhase = Math.random() * Math.PI * 2;
  private rimClock = 0;
  /** Seconds of "recently fired" left, which is what speeds the rotation up. */
  private rimHeat = 0;

  constructor(def: AircraftDef, team: TeamId, gx: number, gy: number, sprites: UnitSprites) {
    super(def, team, gx, gy, sprites);
    /*
     * A descending craft starts well above its cruise height.
     *
     * The chassis already eases `z` toward `def.altitude` every tick, so this is
     * the whole of the descent: begin high and let the existing damp run. The
     * shadow growing on the ground underneath it is already implemented too —
     * see `syncView`, which scales the shadow by altitude.
     */
    this.z = def.descends === true ? def.altitude * DESCENT_START : def.altitude;
    this.lifetime = def.loiter;
    this.rounds = def.ordnance ?? Infinity;

    this.shadowSprite = sprites.airShadow ? new Sprite(sprites.airShadow) : null;
    if (this.shadowSprite) this.shadowSprite.anchor.set(0.5, 0.5);

    if (sprites.rotor) {
      this.rotorSprite = new Sprite(sprites.rotor[0]);
      this.rotorSprite.anchor.set(0.5, 0.5);
      this.view.addChild(this.rotorSprite);
    }

    this.rimSprite = def.visual.disc === undefined ? null : new Graphics();
    if (this.rimSprite) {
      this.rimSprite.eventMode = 'none';
      this.view.addChild(this.rimSprite);
    }
  }

  override get moveClass(): MoveClass { return MoveClass.Air; }
  override get maxSpeed(): number { return this.def.speed; }
  override get isAirborne(): boolean { return true; }
  /** Nothing airborne is touching the ground, so nothing airborne wears it. */
  override get groundWear(): number { return 0; }
  override get hitRadius(): number { return 0.6; }

  /**
   * Rounds left — and, for a descending craft, whether it has arrived yet.
   *
   * Gated on altitude rather than on a timer, so a craft slowed on the way down
   * still finishes arriving before it opens fire; the condition is "am I there",
   * which is the thing that actually matters. Opening fire during the descent
   * would collapse the arrival and the gun run into one indistinct event, and
   * the arrival is half of what this tier sells.
   */
  override get hasOrdnance(): boolean {
    if (this.rounds <= 0) return false;
    if (this.def.descends !== true) return true;
    return this.z <= this.def.altitude * DESCENT_READY;
  }

  override get isCombatReady(): boolean { return this.sortie === Sortie.Active; }

  /** Rounds remaining and magazine size, for the HUD and debug overlay. */
  get ammo(): { rounds: number; capacity: number; sorties: number } {
    return { rounds: this.rounds, capacity: this.def.ordnance ?? Infinity, sorties: this.sorties };
  }

  protected override onWeaponFired(): void {
    if (this.rounds !== Infinity) this.rounds--;
    this.rimHeat = RIM_SPIN_DECAY;
  }

  override orderMove(gx: number, gy: number, _world: World): void {
    // An aircraft on its way to rearm takes no orders — it has nothing to
    // shoot with, and letting the AI drag it back to the front is exactly how
    // the magazine limit would end up meaning nothing.
    if (this.sortie !== Sortie.Active) return;

    // No pathfinding: aircraft fly straight lines.
    this.moveGoalX = gx;
    this.moveGoalY = gy;
    this.hasMoveGoal = true;
    this.stanceX = gx;
    this.stanceY = gy;
    this.state = UnitState.Moving;
  }

  /** Suppress acquisition unless armed and on station. */
  protected override updateTargeting(dt: number, world: World): void {
    if (this.sortie !== Sortie.Active || !this.hasOrdnance) {
      this.target = null;
      return;
    }
    super.updateTargeting(dt, world);
  }

  protected override updateMovement(dt: number, world: World): void {
    if (this.def.ascends) {
      this.climbOut(dt, world);
      return;
    }
    this.updateSortie(dt, world);

    if (this.sortie === Sortie.OnPad) {
      // Parked. Settle onto the deck and hold there until rearmed, so a pad
      // full of aircraft reads as a working airfield rather than a hover.
      this.vx = 0;
      this.vy = 0;
      this.z = damp(this.z, 0.6, 2.2, dt);
      this.state = UnitState.Idle;
      return;
    }

    this.lifetime -= dt;
    if (this.lifetime <= 0 && !this.returning) {
      this.returning = true;
      const home = world.homePosition(this.team);
      this.moveGoalX = home.gx;
      this.moveGoalY = home.gy;
      this.hasMoveGoal = true;
    }

    /*
     * Arriving retires the order.
     *
     * Nothing else did. `hasMoveGoal` was raised by every order an aircraft
     * received and lowered in exactly one place — the moment it touched down to
     * rearm — so the first point an aircraft was ever sent to became the point
     * it orbited for the rest of its life. Every branch of the officer corps
     * that could have re-tasked it (close on the target, form up with the
     * flight, go to the objective, escort, intercept) is gated on the unit *not*
     * already holding an order, so none of them ever fired. Since the first
     * order of a match is a rally near home, that is an air force circling its
     * own airfield from the first minute to the last.
     *
     * Measured on one seed before this: aircraft held a move goal 91% of the
     * time, sat more than 25 tiles from their own objective 87% of the time,
     * and had something to shoot at 6% of the time.
     *
     * The return leg is exempt — that goal ends in a despawn, not an arrival —
     * and so is the rearm cycle, which owns the goal while it runs.
     */
    if (this.hasMoveGoal && !this.returning
      && dist(this.gx, this.gy, this.moveGoalX, this.moveGoalY) <= AIR_ARRIVE_RADIUS) {
      this.hasMoveGoal = false;
      this.state = UnitState.Idle;
    }

    // Chase the target when we have one, otherwise hold the move goal.
    let tx = this.hasMoveGoal ? this.moveGoalX : this.stanceX;
    let ty = this.hasMoveGoal ? this.moveGoalY : this.stanceY;
    if (this.target && this.target.alive) {
      tx = this.target.centreX;
      ty = this.target.centreY;
    }

    const dx = tx - this.gx;
    const dy = ty - this.gy;
    const distance = Math.hypot(dx, dy);

    if (this.def.oneShot && this.target && distance <= Math.max(0.8, this.def.weapon?.range ?? 1)) {
      this.detonate(world);
      return;
    }

    if (distance > 0.05) {
      const desired = Math.atan2(dx + dy, dx - dy);
      this.facing = turnToward(this.facing, desired, this.def.turnRate * dt);
      this.turretFacing = this.facing;
    }

    // Loitering aircraft orbit rather than hovering on the spot.
    const engagementRange = this.def.weapon?.range ?? 6;
    const orbit = this.target && distance < engagementRange * 0.6 ? 0.45 : 1;

    const sx = Math.cos(this.facing);
    const sy = Math.sin(this.facing);
    const gxDir = (sx + sy) * 0.5;
    const gyDir = (sy - sx) * 0.5;
    const inv = 1 / (Math.hypot(gxDir, gyDir) || 1);

    const speed = this.def.speed * orbit;
    this.vx = gxDir * inv * speed;
    this.vy = gyDir * inv * speed;

    this.gx = clamp(this.gx + this.vx * dt, 0.5, world.map.size - 1.5);
    this.gy = clamp(this.gy + this.vy * dt, 0.5, world.map.size - 1.5);

    /*
     * Munitions smoke. Nothing else does.
     *
     * A cruise missile crossing a hundred tiles in nine seconds is, without a
     * trail, a two-pixel sprite nobody sees until the crater appears. The smoke
     * is what makes the shot legible — and because it outlives the flight, it is
     * also what tells a viewer arriving late where the thing came from.
     */
    if (this.def.oneShot) {
      this.trailTimer -= dt;
      if (this.trailTimer <= 0) {
        this.trailTimer = TRAIL_INTERVAL;
        world.effects.spawnExhaust(this.gx, this.gy, Math.max(0, this.z - 0.4));
      }
    }

    /*
     * Ease to cruise altitude, dive a little onto a ground target — and climb
     * back out once the magazine is empty.
     *
     * The climb is what closes the shape of a descending craft: it comes down
     * out of the sky, does its work, and goes back up the way it came instead
     * of turning and flying off like an aeroplane. It costs nothing. The craft
     * was already flying to a rearm pad with no ordnance and no orders; this
     * only changes what altitude it does that at, so the round count, the
     * rearm time and the counterplay window are all exactly as they were.
     */
    const departing = this.def.descends === true && this.sortie !== Sortie.Active;
    const targetAlt = departing
      ? this.def.altitude * DESCENT_START
      : this.target && !this.target.isAirborne
        ? this.def.altitude * 0.78
        : this.def.altitude;
    // Slower going up than coming down: an ascent should read as a departure
    // being watched, not as the craft being yanked off the screen.
    this.z = damp(this.z, targetAlt, departing ? 0.7 : 1.4, dt);

    if (this.returning && dist(this.gx, this.gy, this.moveGoalX, this.moveGoalY) < 2.5) {
      // Reached home — despawn quietly.
      this.hp = 0;
      this.alive = false;
      world.notifyDestroyed(this, null);
    }
  }

  /**
   * The rearm cycle: fight until the magazine is empty, fly to the nearest
   * friendly pad, sit on it, then go back out.
   *
   * The aircraft is deliberately defenceless and un-orderable for the whole
   * return leg. That window is the counterplay air power previously lacked —
   * and it is what makes an airfield worth bombing, since a side with no pad
   * left cannot rearm at all and its air force retires one sortie later.
   */
  private updateSortie(dt: number, world: World): void {
    if (this.def.oneShot || this.def.ordnance === undefined) return;

    switch (this.sortie) {
      case Sortie.Active: {
        if (this.rounds > 0) return;
        const pad = world.nearestRearmPad(this.team, this.gx, this.gy);
        if (!pad) {
          // Nowhere to reload. Head home and be written off on arrival.
          this.sortie = Sortie.Stranded;
          const home = world.homePosition(this.team);
          this.flyTo(home.gx, home.gy);
          this.returning = true;
          return;
        }
        this.sortie = Sortie.Rearming;
        this.padId = pad.id;
        this.flyTo(pad.centreX, pad.centreY);
        return;
      }

      case Sortie.Rearming: {
        // The pad can be destroyed mid-flight; divert to another if one exists.
        const pad = world.structureById(this.padId);
        if (!pad || !pad.alive || !pad.isOperational) {
          const next = world.nearestRearmPad(this.team, this.gx, this.gy);
          if (!next) {
            this.sortie = Sortie.Stranded;
            const home = world.homePosition(this.team);
            this.flyTo(home.gx, home.gy);
            this.returning = true;
            return;
          }
          this.padId = next.id;
          this.flyTo(next.centreX, next.centreY);
          return;
        }

        this.flyTo(pad.centreX, pad.centreY);
        if (dist(this.gx, this.gy, pad.centreX, pad.centreY) <= 1.6) {
          this.sortie = Sortie.OnPad;
          this.rearmTimer = this.def.rearmTime ?? 12;
          this.hasMoveGoal = false;
          this.state = UnitState.Idle;
        }
        return;
      }

      case Sortie.OnPad: {
        const pad = world.structureById(this.padId);
        if (!pad || !pad.alive || !pad.isOperational) {
          // Bombed while parked — go looking for another pad.
          this.sortie = Sortie.Rearming;
          return;
        }
        this.rearmTimer -= dt;
        if (this.rearmTimer <= 0) {
          this.rounds = this.def.ordnance ?? Infinity;
          this.sorties++;
          this.sortie = Sortie.Active;
          this.lifetime = this.def.loiter;
        }
        return;
      }

      case Sortie.Stranded:
        return;
    }
  }

  private flyTo(gx: number, gy: number): void {
    this.moveGoalX = gx;
    this.moveGoalY = gy;
    this.hasMoveGoal = true;
    this.stanceX = gx;
    this.stanceY = gy;
  }

  /**
   * Straight up, and gone.
   *
   * A launch rather than a sortie: no orders, no targets, no return leg. It
   * clears the pad, climbs, and the moment it is high enough it hands its side
   * the capability it was carrying and leaves the world. The horizontal drift is
   * deliberate and small — a rocket that rose on a perfectly vertical line would
   * sit motionless in an isometric projection, which reads as a bug rather than
   * as a launch.
   */
  private climbOut(dt: number, world: World): void {
    this.target = null;
    this.hasMoveGoal = false;
    this.state = UnitState.Moving;

    const ceiling = this.def.altitude;
    this.z += Math.max(2.5, ceiling * 0.22) * dt;
    this.gx = clamp(this.gx + this.def.speed * 0.06 * dt, 0.5, world.map.size - 1.5);
    this.gy = clamp(this.gy - this.def.speed * 0.06 * dt, 0.5, world.map.size - 1.5);
    this.vx = 0;
    this.vy = 0;

    this.trailTimer -= dt;
    if (this.trailTimer <= 0) {
      this.trailTimer = TRAIL_INTERVAL;
      world.effects.spawnExhaust(this.gx, this.gy, Math.max(0, this.z - 1.5), 7);
    }

    if (this.z >= ceiling) {
      world.noteOrbitalOnline(this.team);
      this.hp = 0;
      this.alive = false;
      world.notifyDestroyed(this, null);
    }
  }

  /** Cruise missiles and orbital strikes deliver their payload and die. */
  private detonate(world: World): void {
    const weapon = this.def.weapon;
    if (weapon) {
      world.combat.detonate(this, weapon, this.gx, this.gy);
    }
    this.hp = 0;
    this.alive = false;
    world.notifyDestroyed(this, null);
  }

  /**
   * The rotating perimeter lights, and the health they report.
   *
   * ## Why this is a health bar
   *
   * The lights die one at a time as the hull goes, in a scattered order, and
   * a dead one is still drawn — dark, in its slot. So the ring always has ten
   * positions and the audience counts the lit ones. That is a health read that
   * survives being zoomed out, being colour-blind and having the sound off,
   * without putting a bar over a unit that is supposed to be unidentified.
   *
   * ## Why the rotation runs off the render clock and not the simulation
   *
   * The spin carries no information. The lit *count* is the health read, and
   * that comes from `healthFraction`, which is on the wire; the rotation only
   * says the craft is powered. So it is driven by the clock that by definition
   * advances whenever this function is called at all — the one that just drew
   * the frame — rather than by the unit's `age`, which would couple a purely
   * decorative spin to how each individual page happens to drive entity state.
   *
   * Measured in the browser at 1.62 rad/s against a nominal 1.5, and in
   * `tools/headless/ufo.mjs`, which draws two frames a real interval apart and
   * asserts the ring moved between them.
   *
   * What it gives up is stopping when the war is paused, which for a hovering
   * craft's marker lights is the right trade. The *speed* still comes from the
   * simulation — `state` is replicated, so the ring quickens while the gun is
   * working on every page that shows it.
   */
  private drawRim(): void {
    const rim = this.rimSprite;
    const diameter = this.def.visual.disc;
    if (!rim || diameter === undefined) return;

    /*
     * Clamped, because the gap since the last draw is unbounded: a craft that
     * was off camera for nine seconds must resume turning, not spin up.
     */
    const now = performance.now() / 1000;
    const dt = this.rimClock === 0 ? 0 : Math.max(0, Math.min(0.25, now - this.rimClock));
    this.rimClock = now;
    this.rimHeat = Math.max(0, this.rimHeat - dt);
    const firing = this.rimHeat > 0 || this.state === UnitState.Attacking;
    this.rimPhase += (firing ? RIM_SPIN_FIRING : RIM_SPIN) * dt;

    // The ring the sprite baked, not a second one that happens to look similar.
    const rx = diameter / 2;
    const ry = rx * SAUCER_RIM_RATIO;

    /*
     * The wobble, and the reason it is applied to the view rather than the rim.
     *
     * A hull losing its hover should move the *craft*; moving only the lights
     * would read as the lights being loose. The shadow is exempt for free — it
     * hangs off the world's ground layer and is positioned separately below.
     */
    const hurt = 1 - this.healthFraction;
    if (hurt > 0.15) {
      // Off the same render clock as the rotation, for the same reason: a
      // wobble that freezes whenever the craft leaves the camera is a stutter.
      this.view.y += Math.round(
        Math.sin(now * 5.5) * HOVER_WOBBLE * (hurt - 0.15) / 0.85,
      );
    }

    rim.clear();
    const lit = Math.ceil(RIM_LIGHTS * this.healthFraction);
    for (let i = 0; i < RIM_LIGHTS; i++) {
      const a = this.rimPhase + (i / RIM_LIGHTS) * Math.PI * 2;
      const x = Math.cos(a) * rx;
      const y = Math.sin(a) * ry + SAUCER_RIM_DROP;
      // The far half of the ring is behind the dome, so it reads dimmer.
      const near = Math.sin(a) > 0;
      const alive = RIM_SURVIVAL_RANK[i] < lit;

      if (!alive) {
        rim.rect(x - 1, y - 1, 2, 2).fill({ color: RIM_DEAD, alpha: 0.75 });
        continue;
      }
      /*
       * A glow under a hard core, rather than one soft blob.
       *
       * At broadcast zoom the glow is all that survives and the ring reads as a
       * band of violet; close in, the cores separate and it reads as discrete
       * rotating lights. Both are the intended picture, from the same two draws.
       */
      rim.circle(x, y, near ? 2.6 : 1.9)
        .fill({ color: RIM_VIOLET, alpha: near ? 0.34 : 0.2 });
      rim.rect(x - 1, y - 1, 2, 2)
        .fill({ color: RIM_CORE, alpha: near ? 0.95 : 0.6 });
    }
  }

  override syncView(): void {
    super.syncView();
    this.drawRim();

    if (this.rotorSprite && this.sprites.rotor) {
      this.rotorSprite.texture = this.sprites.rotor[(this.age * 24) & 1];
      this.rotorSprite.y = -this.def.visual.fuselageWidth * 0.5 - 3;
    }

    if (this.shadowSprite) {
      const ground = gridToScreen(this.gx, this.gy, this.groundElevation);
      this.shadowSprite.position.set(Math.round(ground.x), Math.round(ground.y));
      // Higher altitude means a smaller, fainter shadow.
      const t = clamp(1 - this.z / (this.def.altitude * 2 + 1), 0.25, 1);
      this.shadowSprite.scale.set(0.55 + t * 0.6);
      /*
       * Scaled by the aircraft's own alpha, because the shadow hangs off the
       * world's shadow layer rather than under `view` and so inherits nothing
       * from it. Without this an aircraft still flickering in from a summon
       * casts a full shadow onto ground it is not yet standing over.
       */
      this.shadowSprite.alpha = (0.28 + t * 0.42) * this.view.alpha;
      this.shadowSprite.visible = this.visible;
    }
  }

  override dispose(): void {
    this.shadowSprite?.removeFromParent();
    this.shadowSprite?.destroy();
    // The rim is a child of `view`, which the base class destroys with its
    // children — but it holds a geometry buffer, so it is released explicitly
    // rather than left to that.
    this.rimSprite?.destroy();
    super.dispose();
  }

  /** Screen-space vertical offset used by tracer origins. */
  get screenAltitude(): number {
    return this.z * ELEV_STEP;
  }
}
