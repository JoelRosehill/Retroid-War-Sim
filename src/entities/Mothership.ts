/**
 * The capital ship, as a thing in the world rather than a prop crossing it.
 *
 * ## What it used to be, and why that had to go
 *
 * The mothership was a set piece: non-targetable, weaponless, non-colliding,
 * and gone in six seconds. That was a deliberate design — see `SetPiece` — and
 * the argument was sound at the time, because giving a 10,000-coin gift hit
 * points and a weapon turns the biggest cinematic in the game into the biggest
 * balance change in the table.
 *
 * The INVASION patch takes the opposite position and pays for it honestly: the
 * ship arrives, stays for the rest of the match, fights for the side that bought
 * it, and **can be shot down**. Its killability is not a concession, it is the
 * whole balance design. A permanent invulnerable capital ship would ruin the
 * game; a permanent *killable* one creates the tension the gift is actually
 * selling — the other side has to deal with it, now.
 *
 * ## Shield, then hull
 *
 * Two pools with different rules, and the order matters. The shield is large,
 * regenerates after a lull, and must be fully broken before a single point
 * reaches the hull — so chip damage achieves nothing and a concentrated push
 * achieves everything. The hull does not regenerate, so every committed attack
 * leaves a permanent mark and the enemy can see they are winning.
 *
 * Nothing here is immune to anything. There are no invulnerability phases, no
 * damage caps, no resistance to a weapon type, and no dodging. Everything that
 * can hit an aircraft can hit this.
 *
 * ## An aircraft, structurally
 *
 * It extends `AircraftUnit` rather than being a new kind of object, and that
 * buys the whole integration for free: the spatial hash finds it, the targeting
 * system ranks it, the combat system can hit it, kills attribute to whoever
 * killed it, and it sorts into the air layer without blocking ground pathing or
 * line of sight. A parallel implementation would have needed every one of those
 * taught about it separately, and would have got at least one wrong.
 */
import { Container, Sprite } from 'pixi.js';
import type { AircraftDef } from '../data/types';
import { TEAMS, type TeamId } from '../core/Config';
import type { DamageType } from '../data/types';
import type { SimEntity } from './SimEntity';
import type { UnitSprites } from '../render/SpriteLibrary';
import type { StencilCache } from '../render/Stencil';
import { stencilText } from '../render/Stencil';
import { CapitalSprites } from '../render/CapitalSprites';
import {
  BEAM_X, DISH_FRAMES, HANGAR_X, HULL_H, HULL_W, MISSILE_X, NOZZLES,
  RING_FRAMES, RING_H, RING_W, RING_X, TOWER_X, TURRET_FACINGS, TURRET_MOUNTS,
} from '../render/sprites/capital';
import { gridToScreen } from '../iso/Iso';
import { CapitalOps } from '../systems/CapitalOps';
import { AircraftUnit } from './Aircraft';
import type { World } from '../systems/World';

/** The shield pool, and how fast it comes back once nobody is shooting. */
export const SHIELD_MAX = 4000;
export const SHIELD_REGEN = 40;
/** Seconds without taking a hit before the shield starts recovering. */
export const SHIELD_CALM = 15;
/** The hull pool. Does not regenerate, ever. */
export const HULL_MAX = 12000;

/** Seconds on station before each escalation step, and the cap. */
export const ESCALATION_EVERY = 60;
export const ESCALATION_CAP = 4;

/**
 * How big the ship is drawn, in world pixels per authored pixel.
 *
 * Set from a measurement rather than by eye. The hull is authored 320 pixels
 * long, and the broadcast renders its halves at `HALF_ZOOM` 1.5 into a
 * 1080-wide frame — so the scale that puts the ship across about a third of the
 * picture is `360 / (320 * 1.5)`, which is 0.75. Rounded up slightly because a
 * third is a floor rather than a target.
 *
 * The first value here was 1.15, which measured 408 world pixels — 612 on the
 * broadcast, or 57% of the frame. Big enough to be the most important object in
 * the sky is the requirement; big enough to *be* the sky is not, and the war
 * underneath still has to be readable.
 */
const SHIP_SCALE = 0.8;

/** Frames a second the ship's big sections animate at. Chunky, on purpose. */
const SHIP_FPS = 12;

/**
 * How fast it has to be going, in screen pixels a second, before it turns.
 *
 * A ship at the end of its drift is barely moving, and the *sign* of a
 * near-zero velocity is noise. Without a deadzone a three-hundred-pixel hull
 * strobes back and forth at the ends of every cycle.
 */
const FLIP_DEADZONE = 6;
/**
 * Seconds it must hold a heading before it may turn again.
 *
 * Short, because every one of them is a moment the ship is visibly moving the
 * wrong way. Three seconds left it drawn backwards for 4.4% of the time it was
 * under way; 1.2 brings that to 1.7%, and the deadzone rather than the dwell is
 * what actually stops it strobing — this only stops a double-turn at the ends.
 */
const FLIP_DWELL = 1.2;

/**
 * One animated section of the composite.
 *
 * Everything on the ship that moves is one of these: a sprite, a list of
 * textures, and a rule for picking one. Keeping them uniform is what makes the
 * ship a handful of cheap sub-sprites rather than dozens of emitters.
 */
interface Section {
  view: Sprite;
  frames: readonly import('pixi.js').Texture[];
}

export class Mothership extends AircraftUnit {
  /** It flies its own approach; see `Unit.selfDirected`. */
  override get selfDirected(): boolean { return true; }

  /** The donor who paid for it. On the hull, and on the status panel. */
  donor = '';

  /** Absorbs everything until it is gone. See the header. */
  shield = SHIELD_MAX;
  /** Seconds since the last hit landed, for the regeneration lull. */
  private sinceHit = SHIELD_CALM;
  /** True for one frame on the tick the shield collapses. */
  shieldJustBroke = false;

  /** Seconds this ship has been on station. Drives the escalation ladder. */
  onStation = 0;
  /** 0 to {@link ESCALATION_CAP}. Announced when it changes. */
  escalation = 0;

  /** Confirmed kills by the ship, its fighters and its landed troops. */
  kills = 0;
  troopersLanded = 0;
  /** Enemy soldiers taken up and sent back down as ours. See `CapitalOps`. */
  converted = 0;
  /**
   * Its own side's dead, killed by its own weapons.
   *
   * Kept and shown rather than hidden. The ship aims away from friendly troops
   * and fires anyway when they walk under it, so this number is the honest price
   * of a weapon that announces itself for three seconds and then goes off — and
   * it belongs on the panel under the name of whoever paid for it.
   */
  friendlyLosses = 0;

  /**
   * What it is doing, and everything it does.
   *
   * Built here rather than injected because a ship without a behaviour machine
   * is the exact failure the combat patch exists to fix — there is no valid
   * configuration of this class in which `ops` is absent, so it is not optional
   * and it is not nullable. See `CapitalOps`.
   */
  readonly ops: CapitalOps;

  private readonly rig = new Container();
  /**
   * Named `rigSprites`, not `sprites`.
   *
   * `Unit` already owns a `sprites` field holding the generated body art, and
   * shadowing it with a different type is how a subclass quietly breaks its
   * base class. This is the composite's texture set; that one is still there
   * and still unused.
   */
  private rigSprites: CapitalSprites | null = null;
  private hullSprite: Sprite | null = null;
  private damageSprite: Sprite | null = null;
  private ring: Section | null = null;
  private dish: Section | null = null;
  private readonly turrets: Section[] = [];
  private readonly doors: Sprite[] = [];
  private readonly pods: Sprite[] = [];
  private beamSprite: Sprite | null = null;
  private readonly plumes: Sprite[] = [];
  private nameplate: Sprite | null = null;
  private clock = 0;

  constructor(def: AircraftDef, team: TeamId, gx: number, gy: number, sprites: UnitSprites) {
    super(def, team, gx, gy, sprites);
    this.ops = new CapitalOps(this, (gx * 733 + gy * 977 + team) | 0);
    this.ops.stationX = gx;
    this.ops.stationY = gy;
    /*
     * The generated aircraft body is thrown away.
     *
     * `spawnUnit` hands every aircraft a baked fuselage from its `visual` block,
     * and this one's art is a hand-authored composite instead. Emptying the view
     * and rebuilding it is cheaper and clearer than teaching the sprite library
     * about a one-off.
     */
    this.view.removeChildren();
    this.view.addChild(this.rig);
  }

  /**
   * Build the composite. Called once, after the world can supply the seed.
   *
   * Separate from the constructor because the textures are baked lazily and the
   * donor's name is not known until the gift is applied — and because a page
   * that is only replicating still needs to build the same rig from the same
   * seed without the gift ever passing through it.
   */
  fitOut(seed: number, stencils: StencilCache): void {
    if (this.rigSprites) return;
    // Its own side's hull: same plating, this team's lights. See `capital.ts`.
    const set = CapitalSprites.bake(seed, TEAMS[this.team].accent);
    this.rigSprites = set;

    const at = (sprite: Sprite, x: number, y: number): Sprite => {
      // Authored coordinates are hull-relative with the bow at 0; the rig is
      // centred on the hull so the entity's position is the ship's middle.
      sprite.position.set(x - HULL_W / 2, y - HULL_H / 2);
      this.rig.addChild(sprite);
      return sprite;
    };

    // Plumes go down first: they trail behind the stern.
    for (let i = 0; i < NOZZLES; i++) {
      const plume = new Sprite(set.plumeAt(0.3, i));
      this.plumes.push(at(plume, HULL_W - 2, 27 + i * 11));
    }
    this.hullSprite = at(new Sprite(set.hull), 0, 0);

    for (const bay of HANGAR_X) this.doors.push(at(new Sprite(set.hangar[0]), bay, 56));
    for (const mx of MISSILE_X) this.pods.push(at(new Sprite(set.pod[0]), mx, 12));
    this.beamSprite = at(new Sprite(set.beamAt(0, 0)), BEAM_X - 28, 80);

    this.ring = { view: at(new Sprite(set.ring[0]), RING_X - RING_W / 2, 53 - RING_H / 2), frames: set.ring };
    this.dish = { view: at(new Sprite(set.dish[0]), TOWER_X + 20, 0), frames: set.dish };
    TURRET_MOUNTS.forEach(([tx, ty], i) => {
      const view = at(new Sprite(set.turret[i % TURRET_FACINGS]), tx - 7, ty - 7);
      this.turrets.push({ view, frames: set.turret });
    });

    // Damage sits over everything structural and under nothing.
    this.damageSprite = at(new Sprite(set.damage[0]), 0, 0);
    this.damageSprite.visible = false;

    /*
     * The donor's name, stencilled large on the flank.
     *
     * The same cache the named machines use — see `StencilCache` — so a ship
     * and a titan bought by the same person are lettered identically, and the
     * texture is shared rather than baked twice.
     */
    const plate = new Sprite(stencils.acquire(stencilText(this.donor)));
    plate.anchor.set(0, 0.5);
    plate.scale.set(1.6);
    at(plate, 106, 50);
    this.nameplate = plate;

    this.rig.scale.set(SHIP_SCALE);
    this.rig.position.set(0, 0);
  }

  /**
   * Letter the hull with whoever paid for it.
   *
   * Split from {@link fitOut} because the rig and the name arrive at different
   * times and from different directions. The rig is built the instant the ship
   * exists — including on a page that is only replicating, where nothing knows
   * the donor yet — and the name follows from the gift or from the snapshot.
   *
   * Getting that ordering wrong is how the ship ends up *invisible*: the replica
   * spawns a `Mothership` from the wire like any other unit, and if the rig were
   * only ever built by the gift path then every page except the one that took
   * the gift would draw an empty container.
   */
  setDonor(donor: string, stencils: StencilCache): void {
    if (donor === this.donor) return;
    this.donor = donor;
    if (!this.nameplate) return;
    this.nameplate.texture = stencils.acquire(stencilText(donor));
  }

  // --- Taking fire -----------------------------------------------------------

  /**
   * Shield first, then hull, and no exceptions on the way.
   *
   * Overridden rather than routed through the base implementation because the
   * ordering *is* the mechanic: chip damage must achieve nothing while the
   * shield is up, and the moment it breaks must be a single readable event
   * rather than a gradual crossover. The base class's armour multiplier still
   * applies through `super.takeDamage` once the shield is gone, so the ship is
   * no more and no less resistant to a weapon type than any other aircraft.
   */
  override takeDamage(
    amount: number, type: DamageType, world: World, source: import('./SimEntity').SimEntity | null,
  ): number {
    if (!this.alive) return 0;
    this.sinceHit = 0;
    /*
     * Whoever did this is now a candidate for RETALIATE.
     *
     * Recorded before the shield is touched, deliberately: a ship that only
     * notices attackers once its shield is gone would spend the first four
     * thousand points of every fight ignoring the people shooting it, which is
     * the "a ship that ignores damage feels dead" failure with an extra step.
     */
    this.ops.noteHit(source, amount, world);

    if (this.shield > 0) {
      const absorbed = Math.min(this.shield, amount);
      this.shield -= absorbed;
      if (this.shield <= 0) {
        this.shield = 0;
        this.shieldJustBroke = true;
      }
      /*
       * Overkill spills through on the breaking hit.
       *
       * A round that removes the last of the shield should not be wasted — the
       * alternative gives the ship a free frame of immunity at exactly the
       * moment the attacker earned the breakthrough.
       */
      const spill = amount - absorbed;
      return spill > 0 ? super.takeDamage(spill, type, world, source) : 0;
    }
    return super.takeDamage(amount, type, world, source);
  }

  /**
   * The shield collapsing, called to both sides.
   *
   * Raised here rather than polled, because the moment is the event: a bar that
   * quietly reaches zero in the corner of a status panel is missed by everybody,
   * and the whole point of the shield is that breaking it is an achievement the
   * attacking side should be told about.
   */
  private callShieldBreak(world: World): void {
    world.announceCapital(this.team, 'SHIELDS DOWN', this.donor);
    world.pushCapitalEvent(this.id, 4 /* CAPITAL_EVENT.shieldDown */,
      this.gx, this.gy, 0);
  }

  /**
   * Nothing repairs a capital ship. Not even its own side.
   *
   * The brief says the hull does not regenerate, and the first version honoured
   * that by simply never adding to it — which missed that something *else*
   * does. `SimEntity.heal` is public and field medics call it on any damaged
   * friendly unit in range, so a wounded ship parked over its own lines was
   * quietly being patched up by infantry standing twenty-six elevation units
   * below it. Measured at eleven hull points in thirty seconds: small, invisible,
   * and enough to make "the enemy can see they are winning" false.
   *
   * The shield is the thing that comes back. The hull is the permanent record of
   * what the other side has managed to do, and it only goes one way.
   */
  override heal(): void {}

  /**
   * It does not vanish. It falls.
   *
   * The entity dies here exactly as any other unit does — the base class marks
   * it dead, the kill is attributed, the feed gets its line — and then the world
   * is handed a falling hull that is no longer an entity at all. Splitting it
   * that way is what keeps a four-second crash from putting a dead ship into
   * every targeting query in the game. See `World.downCapital`.
   */
  protected override onDestroyed(world: World, killer: SimEntity | null): void {
    super.onDestroyed(world, killer);
    world.downCapital(this);
  }

  /** 0 pristine, 1 scorched, 2 breached, 3 dying. Read from the hull alone. */
  get damageStage(): number {
    const left = this.healthFraction;
    if (left > 0.75) return 0;
    if (left > 0.5) return 1;
    if (left > 0.25) return 2;
    return 3;
  }

  get shieldFraction(): number { return this.shield / SHIELD_MAX; }

  // --- Living in the sky -----------------------------------------------------

  /**
   * Hold station, and keep every section moving.
   *
   * The ship does not path, does not chase and does not take orders. It holds a
   * point, drifts slowly around it, and edges toward the contested line over
   * the course of the match. Everything else here is animation — and the
   * animation is not decoration: a ship where nothing moves is a background.
   */
  override update(dt: number, world: World): void {
    this.onStation += dt;

    /*
     * EMP seals it up completely.
     *
     * `disabledFor` is the same field a stalled tank uses, set by the base
     * class when an EMP round lands — so FREEZE disabling a capital ship costs
     * nothing beyond honouring the flag here. Weapons dead, bays shut, lights
     * out, drifting, and the shield does not recover while it is down.
     */
    if (!this.isDisabled) {
      this.sinceHit += dt;
      if (this.sinceHit >= SHIELD_CALM && this.shield < SHIELD_MAX) {
        this.shield = Math.min(SHIELD_MAX, this.shield + SHIELD_REGEN * dt);
      }
      /*
       * The ladder counts time on station *plus* time spent drilling.
       *
       * Fifteen seconds of harvest buys a minute, so a ship that has reached the
       * enemy base and started taking it apart escalates faster than one still
       * holding over its own half. The clock the other side feels running is
       * supposed to speed up when things are going badly for them.
       */
      const step = Math.floor(
        (this.onStation + this.ops.drillEscalation) / ESCALATION_EVERY,
      );
      const next = Math.min(ESCALATION_CAP, step);
      if (next > this.escalation) {
        this.escalation = next;
        world.announceCapital(this.team,
          `INVASION ESCALATING — STEP ${next} / ${ESCALATION_CAP}`, this.donor);
      }
    }

    if (this.shieldJustBroke) {
      this.shieldJustBroke = false;
      this.callShieldBreak(world);
    }

    this.ops.update(dt, world);
    this.ops.intercept(world);
    this.holdStation(dt, world);
    // Deliberately not `super.update`: that is a combat aircraft's think-move-
    // shoot loop, and this neither paths nor chases. It holds a point.
  }

  /**
   * Turn the sections, on every page that draws the ship.
   *
   * Separated from {@link update} because `update` is the *simulation*, and a
   * page replicating an authoritative world never runs one — `World.replicaTick`
   * moves entities from the snapshot and deliberately steps nobody's logic. The
   * animation was inside `update`, so on `/live` the ship arrived as a
   * completely static sprite: no ring, no dish, no turrets tracking, no plumes.
   * It read, accurately, as a picture of a ship rather than a ship.
   *
   * Nothing in here touches position, health or state, so it is safe to run
   * against a world this page does not own — which is the whole point.
   */
  animate(dt: number, world: World): void {
    this.clock += dt;
    this.steer(dt, world);
    this.paint(this.isDisabled);
  }

  /**
   * Point the bow the way the ship is actually going.
   *
   * ## Two wrong answers before this one
   *
   * The first version never turned the hull at all: it is authored bow-left, so
   * a ship stationed left of the enemy sat with its engines toward them.
   *
   * The second aimed it at the enemy's headquarters. Stable, cheap, and still
   * wrong — a bearing is not a heading. The ship drifts back and forth on
   * station, so half of every cycle it was moving one way with its bow pointing
   * the other, which is precisely "floating backwards". Where the war is tells
   * you where it is *looking*; only its own velocity tells you which way it is
   * *travelling*, and the engines are at the back.
   *
   * ## Why velocity is safe to derive here
   *
   * Position is replicated, so screen velocity is known identically on every
   * page — the same trade the ground wear makes. Nothing extra crosses the wire.
   *
   * ## Why it needs a deadzone and a dwell
   *
   * A capital ship on station is nearly stationary at the ends of its drift, and
   * near-zero velocity has a noisy sign. Flipping on that would strobe a
   * three-hundred-pixel hull. So it only turns when it is genuinely moving
   * ({@link FLIP_DEADZONE}) and cannot turn again for a few seconds after
   * ({@link FLIP_DWELL}) — which also stops the turn at each end of the patrol
   * from happening twice.
   */
  private steer(dt: number, world: World): void {
    const here = gridToScreen(this.gx, this.gy, 0);
    /*
     * Rounding on an attacker overrides the ordinary steering.
     *
     * RETALIATE is the one state where the hull's heading is a *statement*
     * rather than a consequence of where it happens to be drifting — the
     * audience has to be able to see the ship turn toward whoever hurt it. Set
     * by `CapitalOps.reposition`, in screen space, because that is what the
     * facing is decided in.
     */
    const forced = this.ops.faceScreenX;
    if (forced !== null) {
      this.facingRight = forced >= this.gx - this.gy;
      this.lastScreenX = here.x;
      return;
    }
    if (this.lastScreenX === null) {
      /*
       * The first frame has no velocity to read, so the ship starts facing the
       * war. After that its own motion takes over and this is never used again.
       */
      const enemy = world.homePosition(this.team === 0 ? 1 : 0);
      this.facingRight = gridToScreen(enemy.gx, enemy.gy, 0).x >= here.x;
      this.lastScreenX = here.x;
      return;
    }

    // Pixels a second, smoothed. Per-frame deltas are far too noisy to steer a
    // ship by, and at 60fps they are a fraction of a pixel.
    const raw = dt > 0 ? (here.x - this.lastScreenX) / dt : 0;
    this.lastScreenX = here.x;
    this.driftVx = this.driftVx * 0.88 + raw * 0.12;

    this.flipDwell = Math.max(0, this.flipDwell - dt);
    const goingRight = this.driftVx > 0;
    if (Math.abs(this.driftVx) > FLIP_DEADZONE
      && goingRight !== this.facingRight && this.flipDwell <= 0) {
      this.facingRight = goingRight;
      this.flipDwell = FLIP_DWELL;
    }
  }

  /** Screen x last frame, for the velocity. Null until the first frame. */
  private lastScreenX: number | null = null;
  /** Smoothed screen-space velocity, in pixels a second. */
  private driftVx = 0;
  /** Seconds before the ship may turn around again. */
  private flipDwell = 0;

  /**
   * Drift, and lean toward the fighting without ever sitting on top of it.
   *
   * Two rules, and the second one wins every argument between them: the ship
   * edges from the donor's half toward the contested line as the match goes on,
   * and it never occupies the ground the battle is actually being fought over.
   * Battle readability beats ship placement, always — a capital ship parked over
   * the front line is a 10,000-coin gift that makes the war unwatchable.
   */
  private holdStation(dt: number, world: World): void {
    void dt;
    void world;
    /*
     * Never perfectly static, never fast.
     *
     * Two slow sines at rates that do not divide into each other, so it never
     * repeats a position within a match. This is the difference between a ship
     * holding against something and a sprite pinned to a coordinate.
     */
    /*
     * A long patrol rather than a wobble.
     *
     * The period matters as much as the amplitude now that the hull turns to
     * follow its heading: a twenty-second cycle meant the ship reversed every
     * ten seconds, and a capital ship that turns around twice a minute reads as
     * confused rather than as holding a line. Forty seconds gives it a good
     * twenty-second run in each direction, which is long enough to look
     * deliberate and to let the drive plumes mean something.
     */
    this.gx = this.ops.stationX + Math.sin(this.clock * 0.157) * 7;
    this.gy = this.ops.stationY + Math.sin(this.clock * 0.104 + 1.3) * 3.4;
    this.z = this.def.altitude;
  }

  /**
   * True when the bow should point screen-right.
   *
   * The hull is authored bow-left and nothing was turning it, so a ship
   * stationed to the left of the enemy sat with its engines toward them and its
   * bow toward its own base — visibly flying backwards. Set in {@link animate},
   * because that is the method every page runs.
   */
  private facingRight = false;

  /** The six idle motions, plus the ones damage adds. */
  private paint(disabled: boolean): void {
    const set = this.rigSprites;
    if (!set) return;
    /*
     * Arriving, the hull comes through the rip rather than appearing in it.
     *
     * `clock` starts at zero when the entity is constructed, and that happens on
     * the same frame on every page: the authoritative one spawns it, the others
     * spawn it from the snapshot that carries it. So this is a clock every page
     * agrees on without a byte being sent, and the rip `CapitalView` draws runs
     * off the same one.
     */
    this.view.alpha = this.ops.state === 'translate-in'
      ? Math.max(0, Math.min(1, (this.clock - 1.4) / 1.6))
      : 1;
    const frame = Math.floor(this.clock * SHIP_FPS);

    // 1. The habitat ring turns for the whole match — the one curve on a hull
    //    of hard blocks, and the thing that makes the silhouette read.
    if (this.ring) {
      /*
       * It seizes and judders when the ship is dying rather than stopping.
       *
       * A stopped ring reads as an animation bug; a ring that advances two
       * steps, sticks, and jerks reads as a ship whose machinery is failing.
       * The same is true when the power is out — see the EMP note above.
       */
      const dying = this.damageStage >= 3;
      const step = disabled ? 0
        : dying ? Math.floor(frame / 3) + (frame % 7 === 0 ? 2 : 0)
          : frame;
      this.ring.view.texture = this.ring.frames[
        ((step % RING_FRAMES) + RING_FRAMES) % RING_FRAMES
      ];
    }

    // 2. The sensor dish sweeps.
    if (this.dish) {
      this.dish.view.texture = this.dish.frames[
        disabled ? 0 : Math.floor(frame / 2) % DISH_FRAMES
      ];
      this.dish.view.visible = !disabled;
    }

    /*
     * 3. Point defence tracks, constantly and independently.
     *
     * Each turret runs on its own offset so they never line up, which is the
     * entire trick: eight objects moving out of step read as eight crews, and
     * that is what makes the ship feel alive when it is not shooting at
     * anything. Dead turrets stop and slump as the hull takes damage.
     */
    const dead = this.damageStage >= 3 ? 4 : this.damageStage >= 1 ? 1 : 0;
    this.turrets.forEach((turret, i) => {
      if (i >= this.turrets.length - dead) {
        turret.view.texture = turret.frames[0];
        turret.view.alpha = 0.55;
        return;
      }
      turret.view.alpha = 1;
      const bearing = disabled ? 0
        : Math.floor(this.clock * (0.7 + i * 0.13) + i * 2) % TURRET_FACINGS;
      turret.view.texture = turret.frames[((bearing % TURRET_FACINGS) + TURRET_FACINGS) % TURRET_FACINGS];
    });

    // 4. Engine plumes cycle, and gutter when the drives are failing.
    const load = disabled ? 0 : this.damageStage >= 2 ? 0.35 : 0.5;
    this.plumes.forEach((plume, i) => {
      const misfiring = this.damageStage >= 2 && (frame + i * 3) % 11 < 2;
      plume.visible = !disabled && !misfiring;
      if (plume.visible) plume.texture = set.plumeAt(load, frame + i);
    });

    // 5. Running lights: irregular, and out entirely when the power is.
    if (this.hullSprite) this.hullSprite.alpha = disabled ? 0.72 : 1;
    if (this.nameplate) this.nameplate.alpha = disabled ? 0.4 : 0.85;

    // 6. Damage overlay, by stage.
    if (this.damageSprite) {
      const stage = this.damageStage;
      this.damageSprite.visible = stage > 0;
      if (stage > 0) this.damageSprite.texture = set.damage[stage];
    }

    // The ship lists as it dies — silhouette damage, readable at any zoom and
    // without relying on colour.
    this.rig.rotation = this.damageStage >= 3 ? 0.13 : this.damageStage >= 2 ? 0.05 : 0;

    /*
     * Face the fighting, by mirroring rather than by a second set of art.
     *
     * The nameplate is counter-mirrored so the donor's name stays readable
     * whichever way the ship is pointing — a flipped stencil is worse than no
     * stencil, and it is the one thing on this hull somebody paid for.
     */
    this.rig.scale.x = this.facingRight ? -SHIP_SCALE : SHIP_SCALE;
    if (this.nameplate) this.nameplate.scale.x = this.facingRight ? -1.6 : 1.6;

    this.paintWeapons(disabled);
  }

  /**
   * The moving parts the behaviour machine owns.
   *
   * Read off `ops` rather than pushed into the ship, and `ops` is replicated —
   * so the hangar doors on the broadcast open on the same frame as the ones on
   * the page running the war, and the beam mount is laid on the same bearing.
   * Called from `paint`, which every page runs.
   */
  private paintWeapons(disabled: boolean): void {
    const ops = this.ops;
    this.setHangar(disabled ? 0 : ops.doorOpen);
    this.setPods(disabled ? 0 : ops.podOpen);

    /*
     * The mount is laid on the target for the whole cycle, not just the shot.
     *
     * `traverse` runs -1 forward to 1 aft, so it is taken in *screen* space
     * against the hull's own heading — and negated when the hull is mirrored,
     * because a mirrored ship's bow is on the other side and an un-negated
     * bearing would swing the gun exactly the wrong way.
     */
    const here = gridToScreen(this.gx, this.gy, 0);
    const at = gridToScreen(ops.aimX, ops.aimY, 0);
    const along = Math.max(-1, Math.min(1, (at.x - here.x) / 320));
    const traverse = this.facingRight ? along : -along;
    const charge = ops.beamPhase === 'sweep' ? 1
      : ops.beamPhase === 'charge' ? ops.beamPhaseAt : 0;
    this.setBeam(disabled ? 0 : traverse, disabled ? 0 : charge);
  }

  /** Hangar doors, 0 shut to 1 wide. Driven by the fighter bay once it exists. */
  setHangar(open: number): void {
    const set = this.rigSprites;
    if (!set) return;
    const s = Math.max(0, Math.min(set.hangar.length - 1,
      Math.round(open * (set.hangar.length - 1))));
    for (const door of this.doors) door.texture = set.hangar[s];
  }

  /** Missile hatches, 0 shut to 1 flipped open. */
  setPods(open: number): void {
    const set = this.rigSprites;
    if (!set) return;
    const s = Math.max(0, Math.min(set.pod.length - 1,
      Math.round(open * (set.pod.length - 1))));
    for (const pod of this.pods) pod.texture = set.pod[s];
  }

  /** The prime beam mount's bearing and charge. */
  setBeam(traverse: number, charge: number): void {
    if (!this.rigSprites || !this.beamSprite) return;
    this.beamSprite.texture = this.rigSprites.beamAt(traverse, charge);
  }
}
