/**
 * Shared behaviour for everything that moves: path following, target
 * acquisition and weapon servicing. Concrete movement physics differ per
 * category and are supplied by the subclasses.
 */
import { Sprite } from 'pixi.js';
import { FRIED_COOLDOWN, FRIED_MISFIRE, FRIED_SPEED, SimEntity, UnitState } from './SimEntity';
import type { World } from '../systems/World';
import type { TeamId } from '../core/Config';
import { MoveClass } from '../pathfinding/NavGrid';
import { headingToFacing8, dist, dist2 } from '../core/MathUtils';
import {
  DamageType, EntityKind, TargetMask, damageMultiplier, type EntityDef, type WeaponDef,
} from '../data/types';
import type { HeroUnitSpriteVariants, UnitSprites } from '../render/SpriteLibrary';
import { WALK_CYCLE } from '../render/SpriteLibrary';
import { SUMMON_FLICKER } from '../systems/ParticleSystem';
import { stencilText, type StencilCache } from '../render/Stencil';
import type { ShotHandle } from '../systems/ShotLog';

/**
 * The stutter a summoned unit fades in on, played in order over `SUMMON_FLICKER`.
 *
 * Deliberately not monotonic. Something that steps 0.55 → 0.25 → 0.8 reads as a
 * signal struggling to hold, which is the effect wanted; the same six values
 * sorted ascending would just be a coarse fade.
 */
const ARRIVAL_STEPS = [0.55, 0.25, 0.8, 0.45, 0.9, 1] as const;

/** How long a unit will chase before giving up and returning to its order. */
const CHASE_GIVEUP = 9;
const REPATH_INTERVAL = 1.4;
/**
 * Tiles from a move goal at which a unit counts as having arrived.
 *
 * Wide enough that a vehicle with a turning radius settling near the point is
 * not sent round again, tight enough that "arrived" still means arrived.
 */
const ARRIVE_SLACK = 1.5;
/**
 * How long a formation's pace order stands before the unit returns to its own
 * speed. The officers re-issue every 1.5 s, so this only has to outlive one
 * command cycle — and because it lapses rather than being cleared, a unit whose
 * operation is destroyed goes back to full speed on its own.
 */
const PACE_LEASE = 2.4;
/**
 * Consecutive failed path requests before a unit is treated as stranded.
 *
 * Requests are re-issued about once a second, so this is roughly four seconds of
 * a unit being unable to route anywhere it is told to go. Transient failures —
 * a structure going up across the road, a bridge briefly full — clear well
 * inside that.
 */
const STRANDED_AFTER = 4;
/** The same bands used by vehicle smoke, now also readable in baked paint wear. */
const HERO_SCRATCHED_AT = 0.6;
const HERO_BATTLE_SCARRED_AT = 0.3;
/** How long a retreating infantryman is hidden by his emergency smoke. */
export const TACTICAL_SMOKE_SECONDS = 6;
/** A short burst of speed gets the squad out of the beaten zone, not across the map. */
export const TACTICAL_SMOKE_SPEED = 1.18;

export abstract class Unit extends SimEntity {
  /** Waypoints as flat tile indices, produced by the path service. */
  protected path: Int32Array = new Int32Array(0);
  protected pathIndex = 0;
  protected pathPending = false;

  /** Final destination of the current move order. */
  moveGoalX = 0;
  moveGoalY = 0;
  hasMoveGoal = false;

  /** Set by the AI; the unit re-acquires targets around this point. */
  stanceX = 0;
  stanceY = 0;

  /**
   * How far through squeezing off a shot this unit is, 0 to 1. Rendering only.
   *
   * Lives on `Unit` rather than on the marksman that produces it because the
   * pages that merely *watch* the war have to draw the same sightline, and on
   * those pages nothing runs a marksman's update at all — the replica derives
   * this from the weapon cadence it is already using to pace tracers. One field
   * both surfaces write, one overlay reads it.
   */
  aimProgress = 0;

  /**
   * How hard this unit is running hot, 0 to 1. Rendering only.
   *
   * Set once a frame by `Frenzy` from its side's RAGE strength, on whichever
   * page is drawing — the buff itself is already replicated, so both surfaces
   * arrive at the same number without it going on the wire.
   */
  heat = 0;

  /** The name painted on this machine, and where it came from. See `wearStencil`. */
  private stencilText: string | null = null;
  private stencilCache: StencilCache | null = null;

  /**
   * The capital ship that put this unit on the board, or 0 for the rest.
   *
   * An id rather than a reference, so a dead ship's fighters do not keep it
   * alive in memory and a replicating page can resolve it or not without
   * changing anything. Read in exactly one place — `World.creditCapital` — and
   * it exists because a status panel that says `61 KILLS` has to mean the ship's
   * kills, including the ones its wing and its troopers made.
   */
  capitalPatron = 0;

  /**
   * Seconds of emergency smoke cover left.
   *
   * This is simulation state, not merely a particle clock: target acquisition
   * reads it, and the server appends it to the ordinary unit row so every
   * spectator sees the same retreat. Only infantry can arm it; a tank trailing
   * damage smoke is still a perfectly visible tank.
   */
  screenedFor = 0;

  protected repathTimer = 0;
  protected chaseTimer = 0;
  protected walkPhase = 0;

  /**
   * Advance locomotion art from movement already supplied by the server.
   *
   * A replica never calls a unit's movement implementation: it interpolates
   * between authoritative positions instead. That kept the picture smooth but
   * left `walkPhase` at zero, so multi-frame walkers slid across `/live` on the
   * first pose forever. Feed the distance the replica actually drew through the
   * same phase clock. This is deliberately presentation-only; it changes no
   * position, velocity, path, state or combat value.
   */
  advanceReplicaGait(distance: number): void {
    if (Number.isFinite(distance) && distance > 0) this.walkPhase += distance;
  }

  /** Current velocity in tiles/second. */
  vx = 0;
  vy = 0;

  /**
   * A short, real ballistic flight caused by a Road Titan ram.
   *
   * `z` alone is not enough on the authoritative world: it says where the body
   * is but not who threw it, how fast it is falling, or which recorded shot
   * should own the death on landing. Spectators need none of this state — they
   * receive x/y/z in the ordinary unit row and interpolate the same arc.
   */
  private impactFlight: {
    readonly source: SimEntity;
    readonly shot: ShotHandle;
    worldZ: number;
    vx: number;
    vy: number;
    vz: number;
  } | null = null;

  /** Read by the rammer so one body cannot be launched twice in mid-air. */
  get isImpactAirborne(): boolean { return this.impactFlight !== null; }

  /** Active textures; mechanics continue to read the original `def`. */
  protected sprites: UnitSprites;
  private readonly baseSprites: UnitSprites;
  private heroSpriteVariants: HeroUnitSpriteVariants | null = null;
  protected turretSprite: Sprite | null = null;
  protected turretFacing = 0;

  /** Turrets turn independently of their hull; replay capture needs both. */
  override get aimFacing(): number { return this.turretFacing; }
  override set aimFacing(value: number) { this.turretFacing = value; }

  /** Speed ceiling imposed by a formation, and the lease it stands under. */
  private paceCap = Infinity;
  private paceLease = 0;

  /** Consecutive path requests that came back with no route. */
  private pathFailures = 0;
  /**
   * Seconds during which only the stall watchdog may change where this unit is going.
   *
   * A one-way lock, and it exists because the first version of `Wayfinding` did
   * not have it and did not work. A unit that has stopped moving has almost
   * always stopped because *something is still ordering it* — an officer
   * holding a formation slot on the far side of a cliff, an operation whose
   * objective is unreachable — and that something re-issues its order on the
   * next tick. Measured over six minutes: 1,544 forced orders went out and the
   * worst offender still stood in the same square for five straight minutes,
   * because every one of them was overwritten before the unit took a step.
   *
   * So for the length of the lease the answer to every other move order is no.
   * Targeting and weapons are untouched — it marches and it shoots on the way.
   */
  forcedMarch = 0;
  /**
   * Permission to walk through this side's own buildings, for this path only.
   *
   * A base is a wall to the pathfinder, so a base built across the only neck of
   * land walls its own army in — the troops on the far side of it have nowhere
   * legal to go and stand on the shoreline for the rest of the match. Their own
   * buildings are the one obstacle they should be able to argue with.
   *
   * Granted strictly as a second attempt, never as a first: a unit with any
   * route around goes around, and only a unit with no route at all is let
   * through. It lapses the moment a normal path succeeds or the order is done,
   * so nobody keeps the privilege after they stop needing it.
   */
  protected phasing = false;
  /**
   * The tile this unit was last counted on, so traffic is charged per tile
   * *entered* rather than per tick. Charging per tick would make standing still
   * wear the ground faster than marching over it.
   */
  private wearTile = -1;

  /**
   * True when this unit cannot route anywhere it is sent.
   *
   * Read by the officers, which release a stranded member rather than counting
   * it toward an assembly that it can never reach — a squad waiting on troops
   * stuck the wrong side of a ridge waits for the whole match.
   */
  get isStranded(): boolean { return this.pathFailures >= STRANDED_AFTER; }
  /**
   * Does this unit have a route it is still walking?
   *
   * For `Wayfinding`, which has to tell "ordered somewhere and on its way" from
   * "ordered somewhere the pathfinder could not reach" — the second is the case
   * where an order alone changes nothing and the unit has to be walked by hand.
   */
  get hasRoute(): boolean { return this.path.length > this.pathIndex; }

  /** Burst-fire bookkeeping for the primary weapon. */
  private burstRemaining = 0;
  private burstTimer = 0;
  private targetReviewTimer = 0;
  private forcedFocusTimer = 0;

  constructor(def: EntityDef, team: TeamId, gx: number, gy: number, sprites: UnitSprites) {
    super(def, team, gx, gy);
    this.baseSprites = sprites;
    this.sprites = sprites;
    this.stanceX = gx;
    this.stanceY = gy;
    this.targetReviewTimer = (this.id % 11) * 0.055;

    const set = sprites.body[team];
    this.bodySprite.texture = set.textures[0][0];
    this.bodySprite.anchor.set(set.pivotX / this.bodySprite.texture.width, set.pivotY / this.bodySprite.texture.height);

    if (sprites.turret) {
      const tset = sprites.turret[team];
      this.turretSprite = new Sprite(tset.textures[0][0]);
      this.turretSprite.anchor.set(
        tset.pivotX / this.turretSprite.texture.width,
        tset.pivotY / this.turretSprite.texture.height,
      );
      this.view.addChild(this.turretSprite);
    }
  }

  /**
   * Install a presentation-only hero finish while retaining this unit's
   * original sprite family for a later clear.
   *
   * Variants must preserve the chassis topology: art may change, but a turret
   * cannot appear or disappear because weapon behaviour still comes from the
   * unchanged entity definition.
   */
  installHeroSpriteVariants(variants: HeroUnitSpriteVariants): void {
    const baseHasTurret = this.baseSprites.turret !== null;
    for (const variant of [variants.pristine, variants.scratched, variants.battleScarred]) {
      if (!variant.body[this.team] || (variant.turret !== null) !== baseHasTurret) {
        throw new Error(`Hero sprite topology does not match "${this.def.id}"`);
      }
    }
    this.heroSpriteVariants = variants;
    this.activateSprites(this.heroSpritesForHealth());
  }

  /** Restore the exact sprite family supplied when this unit was constructed. */
  clearHeroSpriteVariants(): void {
    this.heroSpriteVariants = null;
    this.activateSprites(this.baseSprites);
  }

  /** Whether a gift-only visual family is currently installed. */
  get hasHeroSpriteVariants(): boolean { return this.heroSpriteVariants !== null; }

  private heroSpritesForHealth(): UnitSprites {
    const variants = this.heroSpriteVariants;
    if (!variants) return this.baseSprites;
    if (this.healthFraction > HERO_SCRATCHED_AT) return variants.pristine;
    if (this.healthFraction > HERO_BATTLE_SCARRED_AT) return variants.scratched;
    return variants.battleScarred;
  }

  /** Swap references and pivots only when a wear band actually changes. */
  private activateSprites(next: UnitSprites): void {
    if (this.sprites === next) return;
    this.sprites = next;

    const body = next.body[this.team];
    const bodyTexture = body.textures[0][0];
    this.bodySprite.anchor.set(
      body.pivotX / bodyTexture.width,
      body.pivotY / bodyTexture.height,
    );
    if (this.turretSprite && next.turret) {
      const turret = next.turret[this.team];
      const turretTexture = turret.textures[0][0];
      this.turretSprite.anchor.set(
        turret.pivotX / turretTexture.width,
        turret.pivotY / turretTexture.height,
      );
    }
  }

  /**
   * How much crossing a tile wears it. Infantry scuff ground; tracks tear it up.
   *
   * Aircraft override this to nothing — they are not touching it.
   */
  get groundWear(): number { return 1; }

  /**
   * How much *tread* crossing a tile leaves. Nothing, unless it has tracks.
   *
   * Kept apart from `groundWear` so the two layers can look like what they are:
   * boots press ground down, tracks cut into it, and a path that has only ever
   * been walked should never grow wheel ruts however many have walked it.
   */
  get trackWear(): number { return 0; }

  /**
   * Charge this unit's passage to whatever tile it is standing on.
   *
   * Called from the world tick rather than from the movement code so that every
   * kind of unit is counted the same way, including the ones with their own
   * movement implementations.
   */
  markGroundWear(world: World): void {
    const wear = this.groundWear;
    if (wear <= 0) return;
    const tile = (this.gy | 0) * world.map.size + (this.gx | 0);
    if (tile === this.wearTile) return;
    this.wearTile = tile;
    world.addGroundWear(this.gx | 0, this.gy | 0, wear, this.trackWear);
  }

  abstract get moveClass(): MoveClass;
  abstract get maxSpeed(): number;

  /**
   * Does this unit steer itself, outside the order system entirely?
   *
   * False for everything the two armies build and everything the gift tiers
   * deliver as troops. True for the four machines that run their own movement
   * state machines — the mothership, the colossus, the saucer and the command
   * platform — none of which asks the path service for anything.
   *
   * It exists for `Wayfinding`, which force-orders anything that has stopped
   * moving. Hovering over one tile for a minute is a bug for a rifleman and the
   * correct behaviour for a saucer filling its hold, and the difference cannot
   * be read off position.
   */
  get selfDirected(): boolean { return false; }

  /**
   * Where the stall watchdog should send this unit, if not at the enemy.
   *
   * Null for nearly everything: a soldier that has stopped for no reason is
   * most use walking at the enemy headquarters. A unit that chooses its own
   * ground answers with that ground instead — see `MarksmanUnit`. Marching a
   * marksman at the enemy because it paused on the way to its perch put it in
   * front of its own army, and only stopped being rare once long routes
   * started succeeding.
   */
  rescueGoal(): { gx: number; gy: number } | null { return null; }

  /**
   * Is standing exactly here what this unit is *for*, right now?
   *
   * Different from `selfDirected`, which is about a machine that steers itself.
   * This is about a unit that uses the ordinary order system and has chosen to
   * stop — the marksman on its perch is the only one today, and for it the
   * ground is the whole unit: it walks to high ground behind its own line,
   * stops, and outranges everything that comes at it.
   *
   * `Wayfinding` asks before force-marching anything. Without it the watchdog
   * saw a sniper that had not moved for five seconds and sent it at the enemy
   * base — measured as a marksman thirteen tiles in front of its own army,
   * which is the exact failure the tier exists to avoid.
   */
  get holdsGround(): boolean { return false; }

  // --- Orders ---------------------------------------------------------------

  orderMove(gx: number, gy: number, world: World, priority = 1, forced = false): void {
    // Under a forced march, and this is not it. See `forcedMarch`.
    if (this.forcedMarch > 0 && !forced) return;
    this.moveGoalX = gx;
    this.moveGoalY = gy;
    this.hasMoveGoal = true;
    this.stanceX = gx;
    this.stanceY = gy;
    this.requestPath(world, priority);
  }

  orderAttack(target: SimEntity, world: World): void {
    this.target = target;
    this.chaseTimer = CHASE_GIVEUP;
    this.forcedFocusTimer = 2.2;
    if (!this.inWeaponRange(target, this.def.weapon)) {
      this.orderMove(Math.round(target.centreX), Math.round(target.centreY), world, 2);
    }
  }

  /**
   * Concentrate fire without replacing the unit's current movement order.
   *
   * Formation and standoff controllers use this instead of `orderAttack`,
   * because `orderAttack` deliberately chases an out-of-range target. Resetting
   * the chase lease is still essential: assigning `target` directly can leave
   * an already-expired lease in place, causing `updateTargeting` to discard the
   * command on the next tick before the weapon has a chance to fire.
   */
  focusTarget(target: SimEntity): void {
    this.target = target;
    this.chaseTimer = CHASE_GIVEUP;
    this.forcedFocusTimer = 2.2;
  }

  /**
   * March at the formation's pace rather than at this chassis's top speed.
   *
   * A column moves at the speed of its slowest vehicle or it is not a column.
   * Left to themselves, jeeps and light tanks arrive minutes before the
   * infantry they are supposed to be escorting, get shot, and are replaced by
   * the next thing to arrive — the defeat-in-detail this exists to prevent.
   *
   * The order is a lease, not a setting: it lapses on its own, so nothing has
   * to remember to hand a unit its speed back.
   */
  pace(limit: number): void {
    this.paceCap = Math.max(0.35, limit);
    this.paceLease = PACE_LEASE;
  }

  /**
   * Speed to actually travel at this tick, formation pace and buffs included.
   *
   * The buff is applied *after* the formation cap on purpose: a column under
   * Rage should move faster as a column, not break formation because half of it
   * got quicker. Set by `markGroundWear`'s caller each tick.
   */
  protected get travelSpeed(): number {
    const paced = this.paceLease > 0 ? Math.min(this.maxSpeed, this.paceCap) : this.maxSpeed;
    const smokeSprint = this.screenedFor > 0 ? TACTICAL_SMOKE_SPEED : 1;
    return paced * this.speedScale * smokeSprint;
  }

  /**
   * Pop emergency smoke as this infantryman breaks contact.
   *
   * The return value lets the officer count actual deployments rather than
   * announcing a screen when the operation contained armour alone. Re-triggering
   * extends the cover but does not spend another particle burst.
   */
  deployTacticalSmoke(world: World): boolean {
    if (this.def.kind !== EntityKind.Infantry || !this.alive || this.isDowned) return false;
    const fresh = this.screenedFor <= 0;
    this.screenedFor = Math.max(this.screenedFor, TACTICAL_SMOKE_SECONDS);
    if (fresh) world.effects.spawnTacticalScreen(this.gx, this.gy, this.groundElevation);
    return fresh;
  }

  /**
   * Put this ground unit into a ballistic arc without dealing damage yet.
   *
   * The ram is the cause, gravity is the killing blow, and the distinction is
   * visible: the body remains alive for the whole flight and only resolves the
   * recorded `NITRO RAM` when it touches the map. Aircraft and the two premium
   * boss chassis are rejected by the caller; this guard makes the primitive
   * safe if another call site is added later.
   */
  launchFromRoadTitan(
    source: SimEntity, world: World, dirX: number, dirY: number,
    horizontalSpeed: number, lift: number,
  ): boolean {
    const special = this.def as { roadTitan?: boolean; colossus?: boolean };
    if (!this.alive || this.isDowned || this.isAirborne || this.impactFlight
      || special.roadTitan === true || special.colossus === true) return false;

    const length = Math.hypot(dirX, dirY) || 1;
    this.stop(true);
    this.target = null;
    this.state = UnitState.Moving;
    this.z = Math.max(this.z, 0.2);
    const shot = world.shots.open(
      source, 'NITRO RAM · FALL', 'crush', 1.25,
      source.centreX, source.centreY, source.z + source.groundElevation + 0.35,
    );
    this.impactFlight = {
      source,
      shot,
      worldZ: this.groundElevation + this.z,
      vx: dirX / length * horizontalSpeed,
      vy: dirY / length * horizontalSpeed,
      vz: lift,
    };
    world.noteRoadTitanLaunch(source, this);
    return true;
  }

  /** Integrate one ram flight and resolve its deliberately lethal landing. */
  private updateImpactFlight(dt: number, world: World): void {
    const flight = this.impactFlight;
    if (!flight) return;

    const size = world.map.size;
    this.gx = Math.max(0.5, Math.min(size - 1.5, this.gx + flight.vx * dt));
    this.gy = Math.max(0.5, Math.min(size - 1.5, this.gy + flight.vy * dt));
    flight.worldZ += flight.vz * dt;
    flight.vz -= 18 * dt;
    this.vx = flight.vx;
    this.vy = flight.vy;
    this.facing = Math.atan2(this.vx + this.vy, this.vx - this.vy);
    this.walkPhase += Math.hypot(this.vx, this.vy) * dt * 0.35;

    const ground = world.map.elevationAt(this.gx | 0, this.gy | 0);
    this.groundElevation = ground;
    this.z = Math.max(0, flight.worldZ - ground);
    world.shots.sample(flight.shot, this.centreX, this.centreY, flight.worldZ);
    if (flight.vz >= 0 || flight.worldZ > ground) return;

    this.z = 0;
    this.vx = 0;
    this.vy = 0;
    this.state = UnitState.Idle;
    this.impactFlight = null;
    world.shots.land(flight.shot, this.centreX, this.centreY, ground);
    world.shots.begin(flight.shot);
    // Large enough to remain final through heavy armour, front facing and an
    // active IRON WALL. It is fall damage, not a contest with the victim's gun.
    this.takeDamage(Math.max(9999, this.maxHp * 8), DamageType.Explosive, world, flight.source);
    world.shots.end();
    world.noteRoadTitanLanding(flight.source, this);
  }

  /** Buff multiplier for this unit's side, refreshed from the world each tick. */
  private speedScale = 1;

  /**
   * How fast this unit can move with nothing holding it in formation.
   *
   * Between `maxSpeed`, which is the bare chassis figure, and `travelSpeed`,
   * which is what it is doing this tick. It includes the RAGE buff and the
   * permanent damage a BLACKOUT pulse leaves behind — both are facts about the
   * machine — and excludes the column pace, which is a fact about an order.
   *
   * That distinction is the whole reason it exists. `Wayfinding` hand-walks
   * units the pathfinder has stranded, and it read `maxSpeed`, so it walked
   * ruined machines at full speed: a fried tank and a healthy one covered
   * exactly the same ground. Reading `travelSpeed` instead fixed that and broke
   * something else — a stranded unit is by definition not marching with anyone,
   * so inheriting the pace of a column it has lost made the rescue crawl, and
   * one unit went 163 seconds without moving.
   */
  get freeSpeed(): number { return this.maxSpeed * this.speedScale; }

  /**
   * Cancel whatever this unit was walking toward.
   *
   * @param forced set only by the stall watchdog. Everything else is refused
   *   while a forced march is live, and that refusal is the other half of the
   *   lease: `orderMove` covers being *re-*ordered, this covers being stood
   *   down. Both happen — an officer whose wave ends stops every man in it,
   *   and that was cancelling the marches of the exact units the watchdog had
   *   just picked up. See `forcedMarch`.
   */
  stop(forced = false): void {
    if (this.forcedMarch > 0 && !forced) return;
    this.hasMoveGoal = false;
    this.phasing = false;
    this.path = new Int32Array(0);
    this.pathIndex = 0;
    this.vx = 0;
    this.vy = 0;
    if (this.state === UnitState.Moving) this.state = UnitState.Idle;
  }

  protected requestPath(world: World, priority: number, throughOwn = false): void {
    const sx = Math.round(this.gx);
    const sy = Math.round(this.gy);
    this.pathPending = true;
    world.paths.request({
      requesterId: this.id,
      sx, sy,
      gx: Math.round(this.moveGoalX),
      gy: Math.round(this.moveGoalY),
      moveClass: this.moveClass,
      priority,
      throughTeam: throughOwn ? this.team : -1,
      onComplete: (result) => {
        this.pathPending = false;
        if (!this.alive) return;
        this.path = result.waypoints;
        this.pathIndex = 0;
        if (result.found && this.path.length > 0) {
          this.pathFailures = 0;
          this.phasing = throughOwn;
          this.state = UnitState.Moving;
          return;
        }
        if (!result.found) {
          /*
           * Nothing around it. Ask once more, allowing our own footprints —
           * this is the only place that exception is ever granted, and it is
           * granted only because the strict answer was "there is no way".
           */
          if (!throughOwn) {
            this.requestPath(world, priority, true);
            return;
          }
          // Genuinely unreachable — hold position rather than grinding the
          // pathfinder. Counted, because a unit that can never route anywhere
          // needs helping rather than asking again forever.
          this.pathFailures++;
          this.phasing = false;
          this.hasMoveGoal = false;
          this.state = UnitState.Idle;
        }
      },
    });
  }

  // --- Per-tick -------------------------------------------------------------

  override update(dt: number, world: World): void {
    this.age += dt;
    this.screenedFor = Math.max(0, this.screenedFor - dt);
    // Momentum does not pause because the victim was EMP-disabled before the
    // hit. Once launched, the arc owns this unit until the landing.
    if (this.impactFlight) {
      this.updateImpactFlight(dt, world);
      return;
    }
    if (this.disabledFor > 0) {
      this.disabledFor -= dt;
      this.vx *= 0.85;
      this.vy *= 0.85;
      return;
    }

    this.cooldown -= dt;
    this.cooldown2 -= dt;
    this.repathTimer -= dt;
    this.paceLease -= dt;
    if (this.forcedMarch > 0) this.forcedMarch -= dt;

    /*
     * A fried machine crawls, and the penalty rides on the buff scale.
     *
     * Multiplied in rather than clamped, so RAGE on a fried army still helps
     * and still is not enough — which is the honest arithmetic and the more
     * interesting one. See `FRIED_SPEED`.
     */
    this.speedScale = world.buffs.speed(this.team) * (this.isFried ? FRIED_SPEED : 1);
    this.unstick(world);
    this.updateTargeting(dt, world);
    this.updateMovement(dt, world);
    this.updateWeapons(dt, world);
  }

  /**
   * Step out of solid geometry.
   *
   * A unit can end up inside a footprint — a structure raised over it, or a
   * wall closed around it. Nothing else recovers from that: the tile it stands
   * on is impassable, so every path request from it fails immediately and the
   * unit stands there for the rest of the match. Cheap enough to check every
   * tick, and it only ever fires in the broken case.
   */
  protected unstick(world: World): void {
    const gx = this.gx | 0;
    const gy = this.gy | 0;

    /*
     * A unit crossing its own base is not stuck in it.
     *
     * Without this the rescue and the exception fight each other every tick:
     * the pathfinder routes a column through its own factory, and this shoves
     * each unit back out of the footprint the moment it steps inside.
     */
    const through = this.phasing ? this.team : -1;
    if (!world.nav.passable(gx, gy, this.moveClass, through)) {
      const spot = world.nav.nearestPassable(gx, gy, this.moveClass, 6, through);
      if (!spot) return;
      this.relocate(spot.x, spot.y);
      return;
    }

    /*
     * Stranded on a ledge: standing on ground that is legal but goes nowhere.
     *
     * The tile is passable, so the check above is satisfied, yet every step out
     * of the pocket is a cliff the pathfinder refuses. The unit walked in by a
     * legal route — or a structure closed the way behind it — and it will now
     * fail every path request it is ever given. This is the army the screenshot
     * showed sitting on high ground while the war happened elsewhere.
     *
     * Deliberately narrow: only after repeated routing failures, only out of a
     * genuine pocket rather than a real island, and only as far as the nearest
     * tile of a larger region — which for a ledge is a step or two, not a
     * teleport across the map.
     */
    if (this.isStranded && !this.isAirborne
      && world.isGroundPocket(gx, gy)) {
      const escape = world.nearestOpenGround(gx, gy, this.moveClass, 8);
      if (escape) this.relocate(escape.x, escape.y);
    }
  }

  /** Put the unit on a tile and drop whatever route it was following. */
  private relocate(x: number, y: number): void {
    this.gx = x + 0.5;
    this.gy = y + 0.5;
    this.path = new Int32Array(0);
    this.pathIndex = 0;
    this.hasMoveGoal = false;
    this.pathFailures = 0;
  }

  /** Drop dead targets and acquire a new one when idle. */
  protected updateTargeting(dt: number, world: World): void {
    this.forcedFocusTimer = Math.max(0, this.forcedFocusTimer - dt);
    this.targetReviewTimer -= dt;
    /*
     * A target that has gone down is dropped, not just one that has died.
     *
     * Filtering acquisition is not enough on its own: a squad that had already
     * locked on before the man fell keeps the pointer and keeps firing, which
     * killed every casualty within a second of it being created and made the
     * whole medic mechanic look like it did not work. Measured exactly that
     * way — the man was downed, reaped two ticks later, and no medic ever saw
     * him. See `SimEntity.downedFor`.
     */
    if (this.target && (
      !this.target.alive || this.target.isDowned
      || world.targeting.hiddenByTacticalSmoke(this, this.target)
    )) {
      this.target = null;
      this.forcedFocusTimer = 0;
    }

    if (this.target) {
      this.chaseTimer -= dt;
      const d2 = dist2(this.gx, this.gy, this.target.centreX, this.target.centreY);
      // A long-range weapon must be allowed to retain a deliberately assigned
      // target across its own firing envelope. Artillery sight is intentionally
      // modest, so a sight-only leash discarded a 19-tile standoff target one
      // tick before its 20-range weapon could fire.
      const primaryReach = (this.def.weapon?.range ?? 0) + this.target.hitRadius;
      const secondaryReach = (this.def.weapon2?.range ?? 0) + this.target.hitRadius;
      const leash = Math.max(this.def.sight * Math.sqrt(2.2), primaryReach, secondaryReach);
      if (d2 > leash * leash || this.chaseTimer <= 0) {
        this.target = null;
        this.forcedFocusTimer = 0;
      }
    }

    const weapon = this.def.weapon;
    if (weapon && this.forcedFocusTimer <= 0 && this.targetReviewTimer <= 0) {
      this.targetReviewTimer = 0.62 + (this.id % 7) * 0.035;
      const candidate = world.targeting.findLowestEffectiveHpInRange(this, weapon);
      if (candidate && candidate !== this.target) {
        const candidateHp = candidate.hp
          / Math.max(0.05, damageMultiplier(weapon.damageType, candidate.def.armor));
        const currentHp = this.target && this.inWeaponRange(this.target, weapon)
          ? this.target.hp / Math.max(
            0.05, damageMultiplier(weapon.damageType, this.target.def.armor),
          )
          : Infinity;
        // Hysteresis keeps a nearly-even pair from swapping every review.
        if (candidateHp < currentHp * 0.75) {
          this.target = candidate;
          this.chaseTimer = CHASE_GIVEUP;
        }
      }
    }

    if (!this.target && weapon) {
      const found = world.targeting.findTarget(this, weapon);
      if (found) {
        this.target = found;
        this.chaseTimer = CHASE_GIVEUP;
      }
    }
  }

  protected abstract updateMovement(dt: number, world: World): void;

  /** Service both weapon slots against the current target. */
  protected updateWeapons(dt: number, world: World): void {
    const target = this.target;
    // The same guard on the firing path itself, so nothing can shoot a man on
    // the ground even in the tick he goes down.
    if (!target || !target.alive || target.isDowned || !this.hasOrdnance) {
      this.burstRemaining = 0;
      return;
    }

    const primary = this.def.weapon;
    if (primary) {
      // Finish the current burst before re-checking range.
      if (this.burstRemaining > 0) {
        this.burstTimer -= dt;
        if (this.burstTimer <= 0) {
          world.combat.fire(this, primary, target, 0);
          this.onWeaponFired(0);
          this.burstRemaining--;
          this.burstTimer = primary.burstDelay ?? 0.06;
        }
      } else if (this.cooldown <= 0 && this.canEngage(target, primary)) {
        this.faceTarget(target);
        /*
         * A fried gun tries and mostly fails.
         *
         * The cooldown is spent either way — that is what makes it a misfire
         * and not a pause — so the machine goes through the motions of firing,
         * nothing comes out, and it waits the full jammed cycle before trying
         * again. See `FRIED_MISFIRE`.
         */
        const jammed = this.isFried && world.rng.next() < FRIED_MISFIRE;
        if (!jammed) {
          world.combat.fire(this, primary, target, 0);
          this.onWeaponFired(0);
          this.burstRemaining = Math.max(0, (primary.burst ?? 1) - 1);
          this.burstTimer = primary.burstDelay ?? 0.06;
        }
        this.cooldown = primary.cooldown / world.buffs.fireRate(this.team)
          * (this.isFried ? FRIED_COOLDOWN : 1);
        this.state = UnitState.Attacking;
      }
    }

    const secondary = this.def.weapon2;
    if (secondary && this.cooldown2 <= 0 && this.canEngage(target, secondary)) {
      this.faceTarget(target);
      if (!(this.isFried && world.rng.next() < FRIED_MISFIRE)) {
        world.combat.fire(this, secondary, target, 1);
        this.onWeaponFired(1);
      }
      this.cooldown2 = secondary.cooldown / world.buffs.fireRate(this.team)
        * (this.isFried ? FRIED_COOLDOWN : 1);
    }
  }

  /**
   * Called once per round actually released, bursts included. Aircraft use it
   * to run their magazine down; ground units carry unlimited ammunition.
   */
  protected onWeaponFired(_slot: number): void {}

  /** False when the unit is out of ammunition and must rearm before firing. */
  get hasOrdnance(): boolean { return true; }

  /**
   * False while the unit is out of the fight entirely — rearming, or flying
   * back to do so. The AI must not fold these into a wave or hand them targets.
   */
  get isCombatReady(): boolean { return true; }

  protected canEngage(target: SimEntity, weapon: WeaponDef): boolean {
    if (!weaponCanHit(weapon, target)) return false;
    return this.inWeaponRange(target, weapon);
  }

  inWeaponRange(target: SimEntity | null, weapon: WeaponDef | null): boolean {
    if (!target || !weapon) return false;
    const d = dist(this.gx, this.gy, target.centreX, target.centreY) - target.hitRadius;
    if (d > weapon.range) return false;
    if (weapon.minRange !== undefined && d < weapon.minRange) return false;
    return true;
  }

  protected faceTarget(target: SimEntity): void {
    const a = Math.atan2(
      (target.centreX + target.centreY) - (this.gx + this.gy),
      (target.centreX - target.centreY) - (this.gx - this.gy),
    );
    this.turretFacing = a;
    if (!this.sprites.turret) this.facing = a;
  }

  /**
   * A move order outlives the path that was serving it.
   *
   * A path can run out well short of the goal — it was computed from a position
   * the unit has since drifted from, the ground changed under it, or the request
   * came back partial. When that happens the unit still has somewhere to be, so
   * it asks again; and if it is effectively there already, the order is retired
   * so whoever gave it can see the unit is free.
   *
   * This has to be reachable from every movement implementation, not just from
   * `followPath`. Vehicles integrate their own motion and never call it, so for
   * a long time they had no way back at all: a tank whose path ran out simply
   * held `hasMoveGoal` forever, never moved again, and — because the officer
   * corps only re-orders units that are *not* already under orders — was never
   * given another. Measured over ten minutes on one seed: fifty-one vehicles
   * stopped that way, the worst standing still for seven minutes.
   */
  protected resumeMoveGoal(world: World, priority = 1): void {
    if (!this.hasMoveGoal || this.pathPending || this.repathTimer > 0) return;
    if (dist(this.gx, this.gy, this.moveGoalX, this.moveGoalY) > ARRIVE_SLACK) {
      this.repathTimer = REPATH_INTERVAL;
      this.requestPath(world, priority);
    } else {
      this.hasMoveGoal = false;
      this.phasing = false;
    }
  }

  /** Advance along the current path; returns true while still travelling. */
  protected followPath(dt: number, world: World, speed: number): boolean {
    if (this.pathIndex >= this.path.length) {
      this.resumeMoveGoal(world);
      return false;
    }

    const size = world.map.size;
    const nodeIdx = this.path[this.pathIndex];
    const nx = (nodeIdx % size) + 0.5;
    const ny = ((nodeIdx / size) | 0) + 0.5;

    const dx = nx - this.gx;
    const dy = ny - this.gy;
    const d = Math.hypot(dx, dy);

    if (d < 0.22) {
      this.pathIndex++;
      return this.pathIndex < this.path.length;
    }

    const terrain = world.map.speedFactorAt((this.gx) | 0, (this.gy) | 0) || 1;
    const step = speed * terrain * dt;
    const inv = 1 / d;
    this.vx = dx * inv * speed * terrain;
    this.vy = dy * inv * speed * terrain;

    this.gx += dx * inv * Math.min(step, d);
    this.gy += dy * inv * Math.min(step, d);
    this.walkPhase += step;

    // Screen-space heading, not grid heading — sprites are drawn in screen space.
    this.facing = Math.atan2(dx + dy, dx - dy);
    return true;
  }

  /**
   * Push apart from crowded neighbours. Cheap local avoidance keeps formations
   * from stacking into a single tile without touching the pathfinder.
   */
  protected applySeparation(dt: number, world: World, strength: number, radius: number): void {
    let sx = 0, sy = 0, count = 0;
    world.unitHash.query(this.gx, this.gy, radius, (other) => {
      if (other === this || !other.alive) return;
      const dx = this.gx - other.gx;
      const dy = this.gy - other.gy;
      const d2 = dx * dx + dy * dy;
      if (d2 <= 0.0001 || d2 > radius * radius) return;
      const inv = 1 / Math.sqrt(d2);
      sx += dx * inv;
      sy += dy * inv;
      count++;
    });

    if (count === 0) return;
    const inv = 1 / count;
    const push = strength * dt;
    const nx = this.gx + sx * inv * push;
    const ny = this.gy + sy * inv * push;
    if (world.nav.passable(nx | 0, ny | 0, this.moveClass, this.phasing ? this.team : -1)) {
      this.gx = nx;
      this.gy = ny;
    }
  }

  // --- Rendering ------------------------------------------------------------

  override syncView(): void {
    if (this.heroSpriteVariants) this.activateSprites(this.heroSpritesForHealth());
    super.syncView();
    const set = this.sprites.body[this.team];
    const facingIdx = headingToFacing8(this.facing);
    const frames = set.textures[facingIdx];
    const frame = frames.length > 1
      ? frames[WALK_CYCLE[Math.floor(this.walkPhase * 3.2) % WALK_CYCLE.length]]
      : frames[0];
    this.bodySprite.texture = frame;

    /*
     * A ram victim tumbles instead of levitating upright.
     *
     * Replicas do not own `impactFlight`; they only know the streamed z. Ground
     * units otherwise never leave z=0, so height is the common fact both pages
     * can use. Snapping to eighth-turns keeps every pixel hard under nearest-
     * neighbour scaling rather than smearing the sprite through arbitrary
     * sub-pixel rotations.
     */
    if (!this.isAirborne && this.z > 0.12) {
      const step = Math.PI / 4;
      const spin = (this.id & 1) === 0 ? 1 : -1;
      this.view.rotation = Math.round((this.age * 7.2 * spin) / step) * step;
    } else if (this.view.rotation !== 0) {
      this.view.rotation = 0;
    }

    if (this.turretSprite && this.sprites.turret) {
      const tset = this.sprites.turret[this.team];
      this.turretSprite.texture = tset.textures[headingToFacing8(this.turretFacing)][0];
      this.turretSprite.y = -this.turretElevation;
    }

    this.view.alpha = this.materialiseSeconds > 0 && this.age < this.materialiseSeconds
      ? this.arrivalAlpha()
      // Flash white-hot briefly after taking a hit, then settle.
      : this.disabledFor > 0 ? 0.72 + Math.sin(this.age * 22) * 0.12
        : this.shimmer;

    this.applyHeat();
  }

  /**
   * How solid a unit is while it is still arriving.
   *
   * Hidden outright until the summon's light breaks, then stuttered in over
   * {@link SUMMON_FLICKER} rather than faded. A smooth ramp is wrong twice over
   * here: these are sixteen-pixel sprites with hard edges, and a half-transparent
   * one just looks like a rendering fault — and a fade is a *soft* arrival, when
   * the whole sequence before it has been building to a hard one.
   */
  private arrivalAlpha(): number {
    const into = this.age - (this.materialiseSeconds - SUMMON_FLICKER);
    if (into < 0) return 0;
    const step = Math.min(
      ARRIVAL_STEPS.length - 1,
      Math.floor((into / SUMMON_FLICKER) * ARRIVAL_STEPS.length),
    );
    return ARRIVAL_STEPS[step];
  }

  /**
   * Warm the figure while its side is raging.
   *
   * A *slight* shift, and slight for a hard reason: Pixi's tint is a multiply,
   * so every tint darkens, and a properly hot orange over a blue soldier makes
   * mud. Warming barely — dropping green a little and blue a lot — is as far as
   * a multiply can go toward "glowing" before ALPHA stops looking blue.
   *
   * The heat a viewer actually reads comes from the pooled aura underneath and
   * the embers coming off, which are additive and can be as bright as they
   * like; see `Frenzy`. This is the part that colours the soldier himself, and
   * the two together are what sell it.
   *
   * Pulsed, because a constant tint reads as a palette and a breathing one
   * reads as something running.
   */
  private applyHeat(): void {
    /*
     * Shut down beats running hot.
     *
     * A raging army caught by an EMP is not warm, it is off — and the two tints
     * fighting each other over the same sprite would produce a muddy orange-grey
     * that reads as neither. The dead machine wins, because that is the state
     * that changed most recently and the one the audience is being sold.
     */
    const dead = this.blackout;
    if (dead > 0) {
      // Toward dead-signal grey. A multiply cannot desaturate, so this darkens
      // and cools instead — which, next to the live colour outside the ring, is
      // what "the power went out here" looks like.
      const k = dead * 0.78;
      const c = Math.round(255 - 170 * k);
      const b = Math.round(255 - 150 * k);
      this.bodySprite.tint = (c << 16) | (c << 8) | b;
      return;
    }
    if (this.heat <= 0) {
      if (this.bodySprite.tint !== 0xffffff) this.bodySprite.tint = 0xffffff;
      return;
    }
    const pulse = 0.72 + 0.28 * Math.abs(Math.sin(this.age * 6 + this.id));
    const k = this.heat * pulse;
    const g = Math.round(255 - 26 * k);
    const b = Math.round(255 - 74 * k);
    this.bodySprite.tint = (255 << 16) | (g << 8) | b;
  }

  /**
   * How solid a cloaked unit looks right now.  /**
   * How solid a cloaked unit looks right now.
   *
   * A slow phase rather than a fixed transparency: something that is simply
   * half-drawn looks like a rendering fault, and something that *breathes*
   * looks like it is holding itself out of sight. One for everything without a
   * cloak, which is nearly everything.
   *
   * Driven off `age`, so it costs nothing per frame and runs identically on a
   * page watching the war — the same reason the arrival flicker uses it.
   */
  private get shimmer(): number {
    if ((this.def as { shimmer?: boolean }).shimmer !== true) return 1;
    return 0.82 + Math.sin(this.age * 2.4 + this.id) * 0.11;
  }

  /**
   * Paint the owner's name onto the machine.
   *
   * Called once, when a hero identity is attached. The plate is a child of the
   * unit's own view, so it moves, tilts, fades and dies with the machine — a
   * name drawn in screen space would be a label near a mech, and this tier
   * promises a name *on* one.
   *
   * Only the walkers wear it: a stencil on a twenty-pixel rifleman is four
   * unreadable pixels, and the tiers that put a name on something smaller
   * already carry it on the floating plate above.
   */
  wearStencil(cache: StencilCache): void {
    const hero = this.hero;
    if (!hero || this.stencilText !== null) return;

    const text = stencilText(hero.donor, hero.serial);
    const texture = cache.acquire(text);
    this.stencilText = text;
    this.stencilCache = cache;

    const plate = new Sprite(texture);
    plate.anchor.set(0.5, 0.5);
    // Centred on the chest, which for a legged chassis is a little above the
    // hull's pivot rather than on it.
    plate.y = -this.stencilLift;
    plate.zIndex = 10;
    // Held only by the view: `dispose` destroys children, so the sprite needs no
    // separate reference. The cache entry does — that is what `stencilText` is.
    this.view.addChild(plate);
  }

  /**
   * Hand the plate back when the machine is gone.
   *
   * Reference counting is only worth having if the last reference is actually
   * released — a cache that never shrinks is a leak with extra steps, and an
   * hour of gifts is an hour of distinct donor names.
   */
  override dispose(): void {
    if (this.stencilText && this.stencilCache) {
      this.stencilCache.release(this.stencilText);
      this.stencilText = null;
      this.stencilCache = null;
    }
    super.dispose();
  }

  protected override onDestroyed(world: World, killer: SimEntity | null): void {
    // A different weapon can finish a body in flight. Do not let a stale flight
    // survive on the object while the ordinary destruction path reaps it.
    this.impactFlight = null;
    super.onDestroyed(world, killer);
  }

  /** Pixels above the pivot the stencil sits. Overridden by taller chassis. */
  protected get stencilLift(): number { return 8; }

  /** Pixels the turret sits above the hull's pivot. */  /** Pixels the turret sits above the hull's pivot. */
  protected get turretElevation(): number { return 6; }
}

/** Does this weapon's target mask allow engaging `target`? */
export function weaponCanHit(weapon: WeaponDef, target: SimEntity): boolean {
  const mask = weapon.targets;
  if (target.isAirborne) return (mask & TargetMask.Air) !== 0;
  if (target.isStructure) return (mask & TargetMask.Structure) !== 0;
  return (mask & TargetMask.Ground) !== 0;
}
