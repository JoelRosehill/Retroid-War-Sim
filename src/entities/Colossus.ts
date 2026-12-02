/**
 * The 7,000-coin ground Colossus.
 *
 * It is a real vehicle for pathing, targeting and damage, but owns three power
 * cycles the generic weapon service cannot express: a charged line-cutting
 * Triune Lance, a close-range Seismic Crown, and a temporary Aegis. The phase
 * fields are wire-ready so every spectator draws the same anticipation and the
 * same release instead of inventing effects from an HP change.
 */
import { Graphics } from 'pixi.js';
import type { TeamId } from '../core/Config';
import { TEAMS } from '../core/Config';
import { headingToFacing8 } from '../core/MathUtils';
import { gridToScreen } from '../iso/Iso';
import type { DamageType, VehicleDef } from '../data/types';
import type { SimEntity } from './SimEntity';
import type { World } from '../systems/World';
import type { UnitSprites } from '../render/SpriteLibrary';
import { COLOSSUS_CROWN_FRAMES } from '../render/sprites/colossus';
import { VehicleUnit } from './Vehicle';

export const COLOSSUS_EVENT = {
  lance: 1,
  stomp: 2,
  aegis: 3,
} as const;

export const COLOSSUS_LANCE_CHARGE = 1.45;
export const COLOSSUS_LANCE_FIRE = 0.5;
export const COLOSSUS_LANCE_CYCLE = 11.5;
export const COLOSSUS_STOMP_CHARGE = 0.62;
export const COLOSSUS_STOMP_RELEASE = 0.5;
export const COLOSSUS_STOMP_CYCLE = 14;
export const COLOSSUS_STOMP_RADIUS = 5.6;
export const COLOSSUS_AEGIS_SECONDS = 4.5;
export const COLOSSUS_AEGIS_CYCLE = 25;
export const COLOSSUS_AEGIS_DAMAGE = 0.55;

/** Compact continuous state carried beside the ordinary entity row. */
export type ColossusWire = readonly [
  id: number,
  lancePhase: number, lanceAt: number, aimX: number, aimY: number,
  stompPhase: number, stompAt: number, aegisFor: number,
  lances: number, stomps: number, aegises: number,
];

export class Colossus extends VehicleUnit {
  /** It flies its own approach; see `Unit.selfDirected`. */
  override get selfDirected(): boolean { return true; }

  declare readonly def: VehicleDef;

  /** 0 idle, 1 charging, 2 release. */
  lancePhase = 0;
  lancePhaseAt = 0;
  aimX = 0;
  aimY = 0;
  /** 0 idle, 1 bracing, 2 shockwave. */
  stompPhase = 0;
  stompPhaseAt = 0;
  aegisFor = 0;

  lanceSweeps = 0;
  stompPulses = 0;
  aegisPulses = 0;
  powerDamage = 0;

  private lanceIn = 3.5;
  private stompIn = 7;
  private aegisIn = 11;
  private visualClock = 0;
  private renderWorld: World | null = null;
  private readonly telegraph = new Graphics();
  private readonly aura = new Graphics();

  constructor(def: VehicleDef, team: TeamId, gx: number, gy: number, sprites: UnitSprites) {
    super(def, team, gx, gy, sprites);
    // A pair should not fire as one indistinguishable object. Entity ids are
    // deterministic per match, so the offset is deterministic on every run.
    this.lanceIn += (this.id & 1) * 2.4;
    this.stompIn += (this.id % 3) * 1.3;
    this.aegisIn += (this.id % 4) * 1.1;
    this.view.addChildAt(this.aura, 0);
    this.view.addChild(this.telegraph);
  }

  override get groundWear(): number { return 28; }
  override get trackWear(): number { return 0; }
  protected override get stencilLift(): number { return 70; }
  protected override get turretElevation(): number { return 51; }

  override update(dt: number, world: World): void {
    super.update(dt, world);
    this.renderWorld = world;
    if (!this.alive || this.isDisabled) return;

    this.aegisFor = Math.max(0, this.aegisFor - dt);
    this.lanceIn -= dt;
    this.stompIn -= dt;
    this.aegisIn -= dt;

    this.serviceLance(dt, world);
    this.serviceStomp(dt, world);
    this.serviceAegis(world);
  }

  /** Presentation-only clock. Called on both authoritative and replica pages. */
  animate(dt: number, world: World): void {
    this.renderWorld = world;
    this.visualClock += dt;
  }

  private serviceLance(dt: number, world: World): void {
    if (this.lancePhase === 0) {
      if (this.lanceIn > 0) return;
      const target = this.powerTarget(world);
      if (!target) {
        // An empty query retries next tick; it never throws the whole cycle away.
        this.lanceIn = 0;
        return;
      }
      this.aimX = target.centreX;
      this.aimY = target.centreY;
      this.lancePhase = 1;
      this.lancePhaseAt = 0;
      this.focusTarget(target);
      return;
    }

    if (this.lancePhase === 1) {
      this.lancePhaseAt = Math.min(1, this.lancePhaseAt + dt / COLOSSUS_LANCE_CHARGE);
      if (this.lancePhaseAt < 1) return;
      this.lancePhase = 2;
      this.lancePhaseAt = 0;
      const report = world.fireColossusLance(this, this.aimX, this.aimY, true);
      this.lanceSweeps++;
      this.powerDamage += report.damage;
      return;
    }

    this.lancePhaseAt += dt / COLOSSUS_LANCE_FIRE;
    if (this.lancePhaseAt < 1) return;
    this.lancePhase = 0;
    this.lancePhaseAt = 0;
    this.lanceIn = COLOSSUS_LANCE_CYCLE;
  }

  private serviceStomp(dt: number, world: World): void {
    // Do not hide the signature lance beneath a second major release.
    if (this.lancePhase !== 0 && this.stompPhase === 0) return;
    if (this.stompPhase === 0) {
      if (this.stompIn > 0 || !this.enemyInside(world, COLOSSUS_STOMP_RADIUS)) return;
      this.stompPhase = 1;
      this.stompPhaseAt = 0;
      return;
    }
    if (this.stompPhase === 1) {
      this.stompPhaseAt = Math.min(1, this.stompPhaseAt + dt / COLOSSUS_STOMP_CHARGE);
      if (this.stompPhaseAt < 1) return;
      this.stompPhase = 2;
      this.stompPhaseAt = 0;
      const report = world.fireColossusStomp(this, true);
      this.stompPulses++;
      this.powerDamage += report.damage;
      return;
    }
    this.stompPhaseAt += dt / COLOSSUS_STOMP_RELEASE;
    if (this.stompPhaseAt < 1) return;
    this.stompPhase = 0;
    this.stompPhaseAt = 0;
    this.stompIn = COLOSSUS_STOMP_CYCLE;
  }

  private serviceAegis(world: World): void {
    if (this.aegisFor > 0 || this.aegisIn > 0) return;
    // It is a reaction to a live battle, not an idle lobby animation.
    if (this.hp >= this.maxHp && !this.target) return;
    this.aegisFor = COLOSSUS_AEGIS_SECONDS;
    this.aegisIn = COLOSSUS_AEGIS_CYCLE;
    this.aegisPulses++;
    world.raiseColossusAegis(this, true);
  }

  private powerTarget(world: World): SimEntity | null {
    if (this.target?.alive && this.inWeaponRange(this.target, this.def.weapon)) return this.target;
    return this.def.weapon ? world.targeting.findTarget(this, this.def.weapon) : null;
  }

  private enemyInside(world: World, radius: number): boolean {
    let found = false;
    world.unitHash.query(this.gx, this.gy, radius, (unit) => {
      if (unit.alive && unit.team !== this.team) found = true;
    });
    return found;
  }

  /** The Aegis reduces; it never makes the Colossus invulnerable. */
  override takeDamage(
    amount: number, type: DamageType, world: World, source: SimEntity | null,
  ): number {
    return super.takeDamage(
      amount * (this.aegisFor > 0 ? COLOSSUS_AEGIS_DAMAGE : 1), type, world, source,
    );
  }

  protected override onDestroyed(world: World, killer: SimEntity | null): void {
    super.onDestroyed(world, killer);
    world.effects.spawnColossusDeath(
      this.team, this.centreX, this.centreY, this.groundElevation, this.facing,
    );
    world.camera.reportImpact(this.centreX, this.centreY, 12);
  }

  /** Major powers brace the chassis instead of continuing its walk cycle. */
  protected override updateWeapons(dt: number, world: World): void {
    if (this.lancePhase === 1 || this.stompPhase === 1) return;
    super.updateWeapons(dt, world);
  }

  override syncView(): void {
    super.syncView();
    const facing = headingToFacing8(this.facing);
    const body = this.sprites.body[this.team].textures[facing];
    if (this.stompPhase !== 0) this.bodySprite.texture = body[Math.min(4, body.length - 1)];
    else if (this.lancePhase !== 0) this.bodySprite.texture = body[Math.min(3, body.length - 1)];

    if (this.turretSprite && this.sprites.turret) {
      const crown = this.sprites.turret[this.team].textures[headingToFacing8(this.aimFacing)];
      const charge = this.lancePhase === 1
        ? Math.min(COLOSSUS_CROWN_FRAMES - 1,
          1 + Math.floor(this.lancePhaseAt * (COLOSSUS_CROWN_FRAMES - 1)))
        : this.lancePhase === 2 ? COLOSSUS_CROWN_FRAMES - 1 : 0;
      this.turretSprite.texture = crown[Math.min(charge, crown.length - 1)];
    }
    this.drawPowerLayers();
  }

  private drawPowerLayers(): void {
    this.telegraph.clear();
    this.aura.clear();
    const accent = TEAMS[this.team].accent;

    if (this.aegisFor > 0) {
      const pulse = 0.8 + Math.abs(Math.sin(this.visualClock * 5)) * 0.2;
      const points: number[] = [];
      for (let i = 0; i < 6; i++) {
        const a = -Math.PI / 2 + i * Math.PI / 3;
        points.push(Math.round(Math.cos(a) * 42), Math.round(-43 + Math.sin(a) * 51));
      }
      this.aura.poly(points).stroke({ color: accent, width: 3, alpha: 0.48 * pulse });
      // Four white interruption marks make the shield readable without colour.
      for (const [x, y] of [[0, -94], [36, -18], [0, 8], [-36, -18]] as const) {
        this.aura.rect(x - 2, y - 1, 5, 2).fill({ color: 0xffffff, alpha: 0.7 * pulse });
      }
    }

    if (this.stompPhase !== 0) {
      const p = this.stompPhase === 1 ? this.stompPhaseAt : 1 - this.stompPhaseAt;
      const radius = 16 + p * 32;
      this.aura.ellipse(0, 1, radius, radius * 0.45)
        .stroke({ color: accent, width: 3, alpha: 0.35 + p * 0.5 });
      this.aura.ellipse(0, 1, radius * 0.72, radius * 0.32)
        .stroke({ color: 0xffffff, width: 1, alpha: 0.55 });
    }

    if (this.lancePhase !== 1 || !this.renderWorld) return;
    const here = gridToScreen(this.gx, this.gy, this.groundElevation);
    const targetZ = this.renderWorld.map.elevationAt(this.aimX | 0, this.aimY | 0);
    const there = gridToScreen(this.aimX, this.aimY, targetZ + 0.2);
    const tx = Math.round(there.x - here.x);
    const ty = Math.round(there.y - here.y);
    const progress = 0.28 + this.lancePhaseAt * 0.72;
    // Three converging, ordered-dash sightlines: the shape itself says TRIUNE.
    for (const startX of [-18, 0, 18]) {
      const startY = -78 + Math.abs(startX) * 0.12;
      const segments = 12;
      for (let i = 0; i < segments; i += 2) {
        const a = i / segments;
        const b = Math.min(progress, (i + 1) / segments);
        if (b <= a) continue;
        this.telegraph.moveTo(
          Math.round(startX + (tx - startX) * a),
          Math.round(startY + (ty - startY) * a),
        ).lineTo(
          Math.round(startX + (tx - startX) * b),
          Math.round(startY + (ty - startY) * b),
        ).stroke({ color: accent, width: 2, alpha: 0.72 });
      }
    }
    this.telegraph.rect(tx - 4, ty - 1, 9, 3)
      .fill({ color: 0xffffff, alpha: 0.85 });
  }

  get wire(): ColossusWire {
    return [
      this.id,
      this.lancePhase, this.lancePhaseAt, this.aimX, this.aimY,
      this.stompPhase, this.stompPhaseAt, this.aegisFor,
      this.lanceSweeps, this.stompPulses, this.aegisPulses,
    ];
  }

  applyWire(row: ColossusWire): void {
    const [, lancePhase, lanceAt, aimX, aimY, stompPhase, stompAt, aegisFor,
      lances, stomps, aegises] = row;
    this.lancePhase = lancePhase;
    this.lancePhaseAt = lanceAt;
    this.aimX = aimX;
    this.aimY = aimY;
    this.stompPhase = stompPhase;
    this.stompPhaseAt = stompAt;
    this.aegisFor = aegisFor;
    this.lanceSweeps = lances;
    this.stompPulses = stomps;
    this.aegisPulses = aegises;
  }
}

