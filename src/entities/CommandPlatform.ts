/**
 * SKYBRIDGE's forward command platform as a real, killable sky unit.
 *
 * It inherits aircraft targeting, damage and EMP handling, but replaces sortie
 * movement with a tethered station. The platform is therefore visible to every
 * AA query in the game and cannot quietly become an invulnerable set piece.
 */
import { Container, Sprite } from 'pixi.js';
import { type TeamId } from '../core/Config';
import type { AircraftDef } from '../data/types';
import type { UnitSprites } from '../render/SpriteLibrary';
import { SkybridgeSprites } from '../render/SkybridgeSprites';
import { stencilText, type StencilCache } from '../render/Stencil';
import { AircraftUnit } from './Aircraft';
import { UnitState } from './SimEntity';
import type { SimEntity } from './SimEntity';
import type { World } from '../systems/World';
import type { DamageType } from '../data/types';

export const PLATFORM_DURATION = 120;
export const PLATFORM_DROP_CYCLE = 30;
export const PLATFORM_REPAIR_RADIUS = 4;
export const PLATFORM_REPAIR_RATE = 3;

export type PlatformState = 'descending' | 'anchoring' | 'station'
  | 'disabled' | 'departing' | 'dying';

/** Compact state beside the ordinary unit row. */
export type CommandPlatformWire = readonly [
  id: number, team: number, runId: number, donor: string, state: PlatformState,
  remaining: number, tetherCount: number, troopsDropped: number,
  repaired: number, stationX: number, stationY: number,
];

export class CommandPlatform extends AircraftUnit {
  /** It flies its own approach; see `Unit.selfDirected`. */
  override get selfDirected(): boolean { return true; }

  donor = '';
  skybridgeRunId = 0;
  platformState: PlatformState = 'descending';
  remaining = PLATFORM_DURATION;
  tetherCount = 4;
  troopsDropped = 0;
  repaired = 0;
  stationX: number;
  stationY: number;

  private supportTick = 0;
  private dropIn = PLATFORM_DROP_CYCLE;
  private departingFor = 0;
  private readonly rig = new Container();
  private set: SkybridgeSprites | null = null;
  private body: Sprite | null = null;
  private nameplate: Sprite | null = null;
  private timerplate: Sprite | null = null;
  private stencils: StencilCache | null = null;
  private donorStencil = '';
  private timerStencil = '';
  private clock = 0;

  constructor(def: AircraftDef, team: TeamId, gx: number, gy: number, sprites: UnitSprites) {
    super(def, team, gx, gy, sprites);
    this.stationX = gx;
    this.stationY = gy;
    this.view.removeChildren();
    this.view.addChild(this.rig);
  }

  /** Build the dedicated deck art on every page, including replicas. */
  fitOut(seed: number, stencils: StencilCache): void {
    if (this.set) return;
    this.stencils = stencils;
    this.set = SkybridgeSprites.bake(seed, this.team === 0 ? 0x7fb4e8 : 0xe8875f);
    this.body = new Sprite(this.set.platformAt(0, 0));
    this.body.anchor.set(0.5, 0.62);
    this.rig.addChild(this.body);
    this.donorStencil = stencilText(this.donor || 'SKYBRIDGE');
    this.nameplate = new Sprite(stencils.acquire(this.donorStencil));
    this.nameplate.anchor.set(0.5, 0.5);
    this.nameplate.scale.set(1.35);
    this.nameplate.position.set(5, -22);
    this.rig.addChild(this.nameplate);
    this.timerStencil = stencilText('02.00');
    this.timerplate = new Sprite(stencils.acquire(this.timerStencil));
    this.timerplate.anchor.set(0.5, 0.5);
    this.timerplate.scale.set(1.25);
    this.timerplate.position.set(-8, -13);
    this.rig.addChild(this.timerplate);
    this.rig.scale.set(0.88);
  }

  setDonor(donor: string): void {
    this.donor = donor.trim().slice(0, 28);
    if (this.nameplate && this.stencils) {
      const next = stencilText(this.donor || 'SKYBRIDGE');
      if (next !== this.donorStencil) {
        if (this.donorStencil) this.stencils.release(this.donorStencil);
        this.donorStencil = next;
        this.nameplate.texture = this.stencils.acquire(next);
      }
    }
  }

  /** Pure presentation; called by both the authoritative and replica frame paths. */
  animate(dt: number): void {
    this.clock += dt;
    if (!this.body || !this.set) return;
    const stage = this.healthFraction > 0.74 ? 0
      : this.healthFraction > 0.49 ? 1 : this.healthFraction > 0.24 ? 2 : 3;
    const disabled = this.disabledFor > 0 || this.platformState === 'disabled';
    this.body.texture = this.set.platformAt(stage, Math.floor(this.clock * 12), disabled);
    const seconds = Math.max(0, Math.ceil(this.remaining));
    const timer = stencilText(`${String(Math.floor(seconds / 60)).padStart(2, '0')}.`
      + `${String(seconds % 60).padStart(2, '0')}`);
    if (this.timerplate && this.stencils && timer !== this.timerStencil) {
      if (this.timerStencil) this.stencils.release(this.timerStencil);
      this.timerStencil = timer;
      this.timerplate.texture = this.stencils.acquire(timer);
    }
    // Whole pixels only: a tethered deck rocks by one pixel, never by a blur.
    this.rig.position.y = disabled ? 2 : Math.round(Math.sin(this.clock * 1.7));
  }

  override orderMove(_gx: number, _gy: number, _world: World): void {
    // Tethered platforms do not accept sortie or officer movement orders.
  }

  /**
   * Unit's EMP early-return correctly stops every system, but it also skips
   * `updateMovement`, which is where the platform normally publishes its
   * state.  Name the blackout before taking that return so `/live` says
   * DISABLED for the same 3.5 seconds in which the deck is actually inert.
   */
  override update(dt: number, world: World): void {
    const locked = this.disabledFor > 0;
    if (locked && this.platformState !== 'dying'
      && this.platformState !== 'departing') {
      this.platformState = 'disabled';
    }
    super.update(dt, world);
    // Unit consumes the final slice of the EMP in its early-return branch. Put
    // the state line back online on that same tick; support resumes next tick.
    if (locked && this.disabledFor <= 0 && this.alive
      && this.platformState === 'disabled') {
      this.platformState = 'station';
    }
  }

  protected override updateMovement(dt: number, world: World): void {
    this.vx = 0;
    this.vy = 0;
    this.gx = this.stationX;
    this.gy = this.stationY;

    if (this.platformState === 'departing') {
      this.departingFor += dt;
      this.z += dt * 11;
      this.state = UnitState.Moving;
      if (this.departingFor >= 4) {
        // A clean departure is not a death and produces no kill/loss record.
        this.alive = false;
        this.state = UnitState.Dead;
      }
      return;
    }

    if (this.age < 6.5) {
      this.platformState = 'descending';
      this.z += (this.def.altitude - this.z) * Math.min(1, dt * 0.72);
    } else if (this.age < 8) {
      this.platformState = 'anchoring';
      this.z = this.def.altitude;
    } else {
      this.platformState = this.disabledFor > 0 ? 'disabled' : 'station';
      this.z = this.def.altitude + Math.round(Math.sin(this.age * 1.1));
    }

    if (this.platformState !== 'station') return;
    this.remaining = Math.max(0, this.remaining - dt);
    this.supportTick -= dt;
    this.dropIn -= dt;
    if (this.supportTick <= 0) {
      this.supportTick = 1;
      this.repaired += world.repairFromPlatform(this, PLATFORM_REPAIR_RADIUS, PLATFORM_REPAIR_RATE);
    }
    if (this.dropIn <= 0) {
      this.dropIn += PLATFORM_DROP_CYCLE;
      this.troopsDropped += world.dropFromPlatform(this, 4);
    }
    if (this.remaining <= 0) this.depart();
  }

  depart(): void {
    if (!this.alive || this.platformState === 'dying') return;
    this.platformState = 'departing';
    this.target = null;
  }

  override takeDamage(
    amount: number, type: DamageType, world: World, source: SimEntity | null,
  ): number {
    const dealt = super.takeDamage(amount, type, world, source);
    if (dealt > 0 && this.alive) {
      this.tetherCount = Math.max(1, Math.ceil(this.healthFraction * 4));
    }
    return dealt;
  }

  protected override onDestroyed(world: World, killer: SimEntity | null): void {
    if (!this.alive) return;
    this.platformState = 'dying';
    this.tetherCount = 0;
    super.onDestroyed(world, killer);
    world.downSkybridgePlatform(this);
  }

  get wire(): CommandPlatformWire {
    return [
      this.id, this.team, this.skybridgeRunId, this.donor, this.platformState,
      this.remaining, this.tetherCount, this.troopsDropped,
      this.repaired, this.stationX, this.stationY,
    ];
  }

  applyWire(row: CommandPlatformWire): void {
    this.skybridgeRunId = row[2];
    this.setDonor(row[3]);
    this.platformState = row[4];
    this.remaining = row[5];
    this.tetherCount = row[6];
    this.troopsDropped = row[7];
    this.repaired = row[8];
    this.stationX = row[9];
    this.stationY = row[10];
  }
}
