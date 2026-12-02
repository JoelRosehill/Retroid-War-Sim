/**
 * The 1,000-coin Road Titan: an autonomous nitro rammer, not a tank reskin.
 *
 * It owns no gun and never enters the ordinary firing service. It hunts a
 * moving ground target, telegraphs a short rev, commits to a fast pass, and
 * turns contact into a real ballistic flight. The body stays alive in the air;
 * gravity resolves the recorded killing blow only when it reaches the ground.
 */
import type { TeamId } from '../core/Config';
import type { VehicleDef } from '../data/types';
import type { UnitSprites } from '../render/SpriteLibrary';
import type { World } from '../systems/World';
import { Colossus } from './Colossus';
import type { SimEntity } from './SimEntity';
import { UnitState } from './SimEntity';
import type { Unit } from './Unit';
import { VehicleUnit } from './Vehicle';

/** One-shot presentation facts copied to spectator pages. */
export const ROAD_TITAN_EVENT = {
  rev: 1,
  boost: 2,
  launch: 3,
  land: 4,
  bossHit: 5,
} as const;

export type RoadTitanMode = 'hunt' | 'rev' | 'boost' | 'recover';

const TARGET_REVIEW = 0.42;
const ROUTE_REVIEW = 0.62;
const REV_SECONDS = 0.58;
const BOOST_SECONDS = 1.72;
const RECOVER_SECONDS = 0.62;
const BOOST_COOLDOWN = 2.9;
const BOOST_TRIGGER = 14;
const CRUISE_SPEED = 0.64;
const BOOST_SPEED = 1.42;
const RECOVER_SPEED = 0.34;
const CONTACT_PADDING = 0.42;
const CONTACT_LOCK = 0.72;
const MAX_CONTACTS_PER_TICK = 4;
const RAM_BOSS_DAMAGE = 360;

export class RoadTitan extends VehicleUnit {
  override get selfDirected(): boolean { return true; }
  override get groundWear(): number { return 18; }
  override get trackWear(): number { return 22; }
  protected override get stencilLift(): number { return 25; }

  ramMode: RoadTitanMode = 'hunt';
  boosts = 0;
  launches = 0;
  landings = 0;
  fallKills = 0;
  bossHits = 0;
  /** Diagnostic: a live machine should keep resetting this through its passes. */
  secondsSinceRamAction = 0;

  private modeFor = 0;
  private targetReviewIn = 0;
  private routeIn = 0;
  private boostIn = 0.8;
  private driveSpeed = 0;
  private dustIn = 0;
  private readonly contactLocks = new Map<number, number>();

  constructor(def: VehicleDef, team: TeamId, gx: number, gy: number, sprites: UnitSprites) {
    super(def, team, gx, gy, sprites);
    // Deterministic staggering keeps several gifts from revving on one frame.
    this.boostIn += (this.id % 5) * 0.17;
  }

  /** Counters are mutated from World, where the authoritative effect is born. */
  recordBoost(): void { this.boosts++; this.secondsSinceRamAction = 0; }
  recordLaunch(): void { this.launches++; this.secondsSinceRamAction = 0; }
  recordLanding(killed: boolean): void {
    this.landings++;
    if (killed) this.fallKills++;
    this.secondsSinceRamAction = 0;
  }
  recordBossHit(): void { this.bossHits++; this.secondsSinceRamAction = 0; }

  /** The Road Titan chooses ground prey; no generic weapon query is involved. */
  protected override updateTargeting(dt: number, world: World): void {
    this.targetReviewIn -= dt;
    if (this.target && !this.validTarget(this.target)) this.target = null;
    if (this.target && this.targetReviewIn > 0) return;

    this.targetReviewIn = TARGET_REVIEW + (this.id % 3) * 0.04;
    let best: Unit | null = null;
    let bestScore = Infinity;
    for (const candidate of world.unitsOf(world.enemyTeam(this.team))) {
      if (!this.validTarget(candidate)) continue;
      const distance = Math.hypot(candidate.gx - this.gx, candidate.gy - this.gy);
      // Expensive and viewer-bought targets are worth a slightly longer chase,
      // but proximity still dominates so the car does not zig-zag across map.
      const value = Math.min(8, candidate.def.cost / 420)
        + (candidate.boughtBy ? 3.5 : 0)
        + (candidate instanceof Colossus || candidate instanceof RoadTitan ? 4 : 0);
      const score = distance - value;
      if (score < bestScore || (score === bestScore && best && candidate.id < best.id)) {
        best = candidate;
        bestScore = score;
      }
    }
    if (best !== this.target) {
      this.target = best;
      this.routeIn = 0;
    }
  }

  private validTarget(target: SimEntity): target is Unit {
    return target.alive && !target.isStructure && !target.isAirborne
      && !target.isDowned && target.team !== this.team
      && !((target as Unit).isImpactAirborne);
  }

  /** State machine: cruise -> audible rev -> committed boost -> short recovery. */
  protected override updateMovement(dt: number, world: World): void {
    this.secondsSinceRamAction += dt;
    this.targetReviewLocks(dt);
    this.routeIn -= dt;
    this.boostIn -= dt;
    this.dustIn -= dt;

    if (this.ramMode === 'hunt' && this.target && this.boostIn <= 0) {
      const distance = Math.hypot(this.target.centreX - this.gx, this.target.centreY - this.gy);
      if (distance <= BOOST_TRIGGER) this.beginRev(world);
    }

    if (this.ramMode === 'rev') {
      this.face(this.target);
      this.modeFor -= dt;
      this.driveSpeed = Math.max(0, this.driveSpeed - this.def.brake * dt);
      this.vx = 0;
      this.vy = 0;
      this.state = UnitState.Idle;
      if (this.modeFor <= 0) this.beginBoost(world);
      return;
    }

    if (this.ramMode === 'boost') {
      this.modeFor -= dt;
      if (this.modeFor <= 0) {
        this.ramMode = 'recover';
        this.modeFor = RECOVER_SECONDS;
      }
    } else if (this.ramMode === 'recover') {
      this.modeFor -= dt;
      if (this.modeFor <= 0) this.ramMode = 'hunt';
    }

    this.refreshRoute(world);
    const multiplier = this.ramMode === 'boost' ? BOOST_SPEED
      : this.ramMode === 'recover' ? RECOVER_SPEED : CRUISE_SPEED;
    const wanted = this.freeSpeed * multiplier;
    const rate = wanted > this.driveSpeed ? this.def.accel : this.def.brake;
    this.driveSpeed += Math.sign(wanted - this.driveSpeed)
      * Math.min(Math.abs(wanted - this.driveSpeed), rate * dt);

    const moving = this.followPath(dt, world, this.driveSpeed);
    if (!moving) {
      this.vx = 0;
      this.vy = 0;
      this.state = UnitState.Idle;
      // A failed/finished route is retried rather than turning into a parked
      // decorative gift. The path service coalesces duplicate requests by id.
      this.routeIn = Math.min(this.routeIn, 0.08);
    } else {
      this.state = UnitState.Moving;
      if (this.dustIn <= 0) {
        this.dustIn = this.ramMode === 'boost' ? 0.08 : 0.18;
        world.effects.spawnDust(this.gx, this.gy, this.groundElevation);
      }
      this.collide(world);
    }
  }

  private beginRev(world: World): void {
    this.ramMode = 'rev';
    this.modeFor = REV_SECONDS;
    this.boostIn = BOOST_COOLDOWN + REV_SECONDS + BOOST_SECONDS;
    this.face(this.target);
    world.noteRoadTitanRev(this);
    this.secondsSinceRamAction = 0;
  }

  private beginBoost(world: World): void {
    this.ramMode = 'boost';
    this.modeFor = BOOST_SECONDS;
    this.routeIn = 0;
    world.noteRoadTitanBoost(this);
  }

  private face(target: SimEntity | null): void {
    if (!target) return;
    const dx = target.centreX - this.gx;
    const dy = target.centreY - this.gy;
    this.facing = Math.atan2(dx + dy, dx - dy);
  }

  /** Refresh a pursuit route, or keep prowling the enemy half if none are alive. */
  private refreshRoute(world: World): void {
    if (this.routeIn > 0 || this.pathPending) return;
    this.routeIn = this.ramMode === 'boost' ? 0.24 : ROUTE_REVIEW;

    let gx: number;
    let gy: number;
    if (this.target && this.validTarget(this.target)) {
      const lead = this.ramMode === 'boost' ? 0.3 : 0.16;
      gx = this.target.centreX + this.target.vx * lead;
      gy = this.target.centreY + this.target.vy * lead;
    } else {
      const home = world.homePosition(world.enemyTeam(this.team));
      const phase = this.age * 0.22 + this.id * 1.37;
      gx = home.gx + Math.cos(phase) * (8 + this.id % 4);
      gy = home.gy + Math.sin(phase) * (8 + (this.id + 2) % 4);
    }

    const legal = world.nav.nearestPassable(
      Math.round(gx), Math.round(gy), this.moveClass, 7, this.team,
    );
    if (!legal) return;
    super.orderMove(legal.x + 0.5, legal.y + 0.5, world, 3);
  }

  /** Contact is the weapon; distance only changes how theatrical the arc is. */
  private collide(world: World): void {
    if (this.driveSpeed < this.freeSpeed * 0.28) return;
    const contacts: Unit[] = [];
    world.unitHash.query(this.gx, this.gy, this.hitRadius + 2, (other) => {
      if (contacts.length >= MAX_CONTACTS_PER_TICK || other === this) return;
      if (!this.validTarget(other) || this.contactLocks.has(other.id)) return;
      const reach = this.hitRadius + other.hitRadius + CONTACT_PADDING;
      const dx = other.gx - this.gx;
      const dy = other.gy - this.gy;
      if (dx * dx + dy * dy <= reach * reach) contacts.push(other);
    });

    const travel = Math.hypot(this.vx, this.vy) || 1;
    const dirX = this.vx / travel;
    const dirY = this.vy / travel;
    for (const victim of contacts) {
      this.contactLocks.set(victim.id, CONTACT_LOCK);
      if (victim instanceof Colossus || victim instanceof RoadTitan) {
        world.ramRoadTitanBoss(this, victim, RAM_BOSS_DAMAGE);
        this.ramMode = 'recover';
        this.modeFor = RECOVER_SECONDS;
        this.driveSpeed *= 0.38;
        continue;
      }

      const boost = this.ramMode === 'boost' ? 1 : 0;
      const horizontal = 4.9 + boost * 2.1 + Math.min(1.4, this.driveSpeed * 0.1);
      const lift = 8.5 + boost * 2.8 + Math.min(1.2, victim.hitRadius);
      victim.launchFromRoadTitan(this, world, dirX, dirY, horizontal, lift);
    }
  }

  private targetReviewLocks(dt: number): void {
    for (const [id, left] of this.contactLocks) {
      if (left > dt) this.contactLocks.set(id, left - dt);
      else this.contactLocks.delete(id);
    }
  }

  /** There is no hidden fallback gun. Contact and gravity are the whole attack. */
  protected override updateWeapons(_dt: number, _world: World): void {}

  protected override onDestroyed(world: World, killer: SimEntity | null): void {
    super.onDestroyed(world, killer);
    world.effects.spawnRoadTitanCrash(
      this.team, this.centreX, this.centreY,
      this.z + this.groundElevation, this.facing,
    );
    world.camera.reportImpact(this.centreX, this.centreY, 9);
  }
}
