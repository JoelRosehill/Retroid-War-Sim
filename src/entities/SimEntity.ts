/**
 * Root of the entity hierarchy.
 *
 * Every simulated object — infantry, vehicle, aircraft, building, defence —
 * inherits spatial data, team ownership and a health pool from here. Rendering
 * state lives alongside the simulation state rather than in a parallel
 * structure, because the depth sorter needs both every frame and splitting them
 * costs a pointer chase per sprite per frame.
 */
import { Container, Sprite } from 'pixi.js';
import type { TeamId } from '../core/Config';
import { Layer } from '../core/Config';
import { depthKey, gridToScreen } from '../iso/Iso';
import { damageMultiplier, isBuilding, type DamageType, type EntityDef } from '../data/types';
import { facingMultiplier } from '../systems/ArmourFacing';
import type { HeroIdentity } from '../systems/Heroes';
import type { World } from '../systems/World';

/**
 * Seconds a structure must go un-hit before anyone can repair it.
 *
 * Long enough that a sustained assault suppresses repair entirely, short enough
 * that a building shot once by a passing scout is patched up afterwards.
 */
const REPAIR_LOCKOUT = 6;

/**
 * Share of a headquarters' health that silo munitions can never remove.
 *
 * See `strikeFloor`.
 */
const HEADQUARTERS_STRIKE_FLOOR = 0.1;

/**
 * Seconds a unit stays shut down after an EMP hit. Unchanged; named so the
 * presentation can read the same number the simulation applies.
 */
export const EMP_LOCKOUT = 3.5;

/**
 * What a BLACKOUT pulse leaves behind, and it never wears off.
 *
 * ## Why this is not a longer lockout
 *
 * `EMP_LOCKOUT` is three and a half seconds of a machine doing nothing, and
 * three and a half seconds is the right length for a weapon that a drone fires
 * every six. Making the thousand-coin tier a *longer* version of that would
 * have been the obvious upgrade and it would have been the wrong one: a unit
 * that is switched off is a unit nobody looks at, and a minute of forty units
 * standing perfectly still is a minute of nothing happening.
 *
 * A fried machine is worse off than a stopped one and much better television.
 * It still walks, still shoots, still takes part — badly. It crawls, its gun
 * jams more often than it fires, and it drags a broken halo around with it for
 * the rest of its life. The army it belongs to is visibly losing without being
 * visibly absent, and the damage is permanent: nothing in the game clears it,
 * and the only way a side gets those machines back is to lose them and build
 * more.
 */
/** What a fried machine's speed is multiplied by. It crawls. */
export const FRIED_SPEED = 0.28;
/** And what its weapon cooldowns are multiplied by. It barely shoots. */
export const FRIED_COOLDOWN = 3.4;
/**
 * Chance that a fried machine's shot simply does not happen.
 *
 * On top of the cooldown, and it is the part that reads as *broken* rather than
 * as slow. A gun on a long cooldown looks like a big gun; a gun that visibly
 * tries to fire and fails looks like a gun that is ruined, which is what the
 * tier sells.
 */
export const FRIED_MISFIRE = 0.45;
/** Seconds the power takes to go, and to come back. Presentation only. */
const EMP_CUT_IN = 0.12;
const EMP_REBOOT = 0.45;

export const enum UnitState {
  Idle = 0,
  Moving = 1,
  Attacking = 2,
  Repairing = 3,
  Constructing = 4,
  Dying = 5,
  Dead = 6,
}

let nextEntityId = 1;

/**
 * Restart entity numbering for a new match.
 *
 * Ids are not just labels: a unit staggers its target re-evaluation by
 * `id % 11` so the whole army does not re-think on the same tick. That is worth
 * keeping, but it means a global counter leaks one match into the next — the
 * same seed replayed after another match gave every unit a different phase and
 * therefore a different battle. Measured in the headless runner: one seed
 * finished at 15.9 minutes run alone and ran past the time limit when it was
 * the fifth match in the same process. A match owns its own numbering.
 */
export function resetEntityIds(): void {
  nextEntityId = 1;
}

export abstract class SimEntity {
  readonly id: number;
  readonly def: EntityDef;
  readonly team: TeamId;

  /** Grid position. Fractional for units, integral (north-west corner) for structures. */
  gx: number;
  gy: number;
  /** Altitude in elevation units above the terrain. Zero for everything grounded. */
  z = 0;

  hp: number;
  readonly maxHp: number;
  alive = true;
  state: UnitState = UnitState.Idle;

  /** Screen-space heading in radians; drives which of the 8 facings is drawn. */
  facing = 0;

  /** Seconds until the primary and secondary weapons may fire again. */
  cooldown = 0;
  cooldown2 = 0;

  /** Current acquisition target. Cleared automatically when it dies. */
  target: SimEntity | null = null;

  /** Seconds of EMP lockout remaining; zero means fully operational. */
  disabledFor = 0;
  /**
   * Permanently ruined by a BLACKOUT pulse.
   *
   * A flag *and* a timestamp, and the pair is not redundant. The flag is the
   * fact; the time is only for the presentation, which shows a violent fault
   * for the first few seconds and a settled one afterwards.
   *
   * They were one field — `friedAt`, with 0 meaning "never" — and that made
   * simulation time zero indistinguishable from not having happened. It cannot
   * come up in a match, where nothing is fried in the first frame, and it came
   * up immediately in a bench that fried a unit before ticking the world: the
   * machine was slowed, jammed and glitched by every rule that reads the flag,
   * and reported itself perfectly healthy. Sentinels inside a value's own range
   * are worth exactly this much.
   */
  fried = false;
  /** When it happened, for the renderers. Meaningless unless `fried`. */
  friedAt = 0;
  /** Who paid for it, kept so the damage can be attributed for the rest of the match. */
  friedBy = '';

  /** Permanently damaged by a BLACKOUT pulse. Never recovers. See `friedAt`. */
  get isFried(): boolean { return this.fried; }

  /**
   * Fry this entity, once.
   *
   * Idempotent on purpose: a second pulse landing on the same machine must not
   * restart the glitch or re-credit the damage, because the barrage explicitly
   * aims away from ground it has already taken and a unit that happens to be
   * inside two footprints is not worth two of anything.
   */
  fry(at: number, donor: string): boolean {
    if (this.fried || !this.alive) return false;
    this.fried = true;
    this.friedAt = at;
    this.friedBy = donor;
    // The hard stop first: everything that is fried is also switched off for
    // the ordinary lockout, so the moment of the hit reads the way an EMP hit
    // has always read before the permanent fault settles in.
    this.disabledFor = Math.max(this.disabledFor, EMP_LOCKOUT);
    return true;
  }
  /**
   * Seconds left before a downed man bleeds out. Zero means he is on his feet.
   *
   * ## Why this is not just low health
   *
   * A unit at one hit point is still a unit: it shoots, it walks, and the enemy
   * shoots back at it. A *downed* one is out of the fight and out of the enemy's
   * target list, and it has a clock. It is the one state in this game that can
   * be reversed by something other than time — a field medic reaching it — and
   * that reversal is the entire five-coin MEDICS tier. See `Medic`.
   */
  downedFor = 0;
  /**
   * Who killed it, remembered while it bleeds out.
   *
   * If nobody reaches it in time the death is an ordinary death, attributed to
   * whoever actually did it twelve seconds earlier — not to the clock, and not
   * to nobody. The kill feed, the score and the replay must not be able to tell
   * that the man spent that time on the ground.
   */
  downedBy: SimEntity | null = null;
  /**
   * A man is carried off the field once.
   *
   * Without this a medic and a rifleman become an immortal pair: down, revive,
   * down, revive, for as long as the medic lives. The second time is death.
   */
  wasRevived = false;

  /** Out of the fight and on the ground. Nothing may target it. */
  get isDowned(): boolean { return this.downedFor > 0; }

  /** Root display object; positioned by `syncView`. */
  readonly view: Container;
  protected readonly bodySprite: Sprite;
  depth = 0;
  visible = true;

  /** Elevation of the tile beneath the entity, cached for rendering. */
  groundElevation = 0;

  /** Seconds since spawn, used for animation phase and grace periods. */
  age = 0;
  /** Seconds since this entity was last hit. Gates structure repair. */
  lastHitAge = REPAIR_LOCKOUT;
  /** Persistent viewer identity for commander gifts; null for ordinary units. */
  hero: HeroIdentity | null = null;
  /**
   * Simulation time until which this entity is marked as a viewer's gift.
   *
   * Someone paid for this one and needs to be able to pick it out of four
   * hundred identical soldiers. The mark is temporary on purpose — permanent
   * badges on every gifted unit would, after an hour of a busy stream, be a
   * badge on the entire army and therefore on nothing.
   */
  giftedUntil = 0;
  /**
   * Who paid for this entity, for as long as it lives. Empty for everything else.
   *
   * Deliberately *not* `giftedUntil`. That field answers "should this one be
   * wearing a badge right now", and the answer has to go false after a few
   * seconds or a busy stream ends up with a badge on the whole army. This one
   * answers "did somebody buy this", and that never stops being true.
   *
   * They were the same field once, and the broadcast camera read the badge
   * timer because it was the only thing there — so the lower half, which is
   * supposed to spend most of its time on paid-for units, stopped being able to
   * see a gift fourteen seconds after it landed. A viewer who bought a squad got
   * fourteen seconds of camera and then nothing, which is not what the rule says
   * and is not what they paid for. See `LiveShots.gifted`.
   */
  boughtBy = '';
  /**
   * Seconds this entity spends arriving before it is drawn at full strength.
   *
   * Zero for everything the war produces itself — a soldier walking out of a
   * barracks has already been paid for in build time and needs no ceremony. It
   * is set only for units summoned by a gift, and it exists so the summon effect
   * and the thing being summoned are one event rather than two: the unit stays
   * invisible while the ground charges, and flickers in on the beat the light
   * breaks.
   *
   * Measured against `age` rather than counted down, so it costs nothing per
   * frame and is correct on a replicating page, where `age` is time since this
   * page first saw the unit — which is exactly when its arrival should play.
   */
  materialiseSeconds = 0;

  constructor(def: EntityDef, team: TeamId, gx: number, gy: number) {
    this.id = nextEntityId++;
    this.def = def;
    this.team = team;
    this.gx = gx;
    this.gy = gy;
    this.maxHp = def.hp;
    this.hp = def.hp;

    this.view = new Container();
    this.bodySprite = new Sprite();
    this.view.addChild(this.bodySprite);
  }

  /** Centre of the entity in grid space — structures return their footprint centre. */
  get centreX(): number { return this.gx; }
  get centreY(): number { return this.gy; }

  /**
   * How dead this machine currently looks, 0 to 1.
   *
   * Ramped at both ends rather than switched: a hull that snaps to grey and
   * snaps back reads as a rendering fault, and the reboot at the end is a beat
   * the tier is specifically buying. Derived from `disabledFor` alone, so it
   * costs nothing to store and is identical on a page watching the war.
   */
  get blackout(): number {
    if (this.disabledFor <= 0) return 0;
    // Fast to dead, slower coming back — the crack is instant, the reboot is a
    // sequence somebody should be able to watch.
    const elapsed = EMP_LOCKOUT - this.disabledFor;
    return Math.max(0, Math.min(1,
      Math.min(elapsed / EMP_CUT_IN, this.disabledFor / EMP_REBOOT)));
  }

  /** Radius used for hit tests and splash falloff, in tiles. */
  get hitRadius(): number { return 0.5; }

  /**
   * Direction the independently-aimed part of this entity is facing.
   *
   * Most entities aim with their body, so the base implementation is their
   * hull facing. Vehicles and armed structures override this with the turret
   * bearing. Keeping this on the simulation entity lets render-state recorders
   * preserve the real pose without reaching into a renderer's protected
   * sprites or guessing the aim from the hull after the fact.
  */
  get aimFacing(): number { return this.facing; }
  set aimFacing(value: number) { this.facing = value; }

  get isAirborne(): boolean { return false; }
  get isStructure(): boolean { return false; }

  abstract update(dt: number, world: World): void;

  /**
   * Apply damage after armour-class multipliers.
   * @returns the damage actually dealt.
   */
  takeDamage(amount: number, type: DamageType, world: World, source: SimEntity | null): number {
    if (!this.alive || this.state === UnitState.Dying) return 0;

    // Iron Wall is a discount on damage *received*, so it reads from the victim.
    /*
     * Armour class, then armour *facing*, then whatever the audience has bought.
     *
     * The facing term is what makes a vehicle's turning radius matter: see
     * `ArmourFacing`. Damage with no traceable source skips it, because a hit
     * from nowhere has no bearing to take.
     */
    const shielding = world.buffs.damageTaken(this.team);
    let dealt = amount * damageMultiplier(type, this.def.armor)
      * (source ? facingMultiplier(this, source.centreX, source.centreY) : 1)
      * shielding;
    /*
     * Silo munitions break armies and outbuildings; they do not end matches.
     *
     * And when the rule bites, it says so. This used to clamp a number and go
     * quiet, which made the most expensive gift in the game look weaker than
     * advertised rather than *stopped by a rule* — see `ClampLog`. The event is
     * emitted here because this is the only place that knows the requested
     * value, the allowed value and whether the difference mattered, all at once.
     */
    const floor = this.strikeFloor(source);
    if (floor > 0) {
      const allowed = Math.max(0, this.hp - floor);
      if (dealt > allowed) {
        const remaining = this.hp - allowed;
        world.clamps.emit({
          rule: 'strikeFloor',
          at: world.elapsed,
          entityId: this.id,
          defId: this.def.id,
          team: this.team,
          requested: dealt,
          applied: allowed,
          remaining,
          remainingFraction: this.maxHp > 0 ? remaining / this.maxHp : 0,
          wouldHaveKilled: dealt >= this.hp,
        });
      }
      dealt = Math.min(dealt, allowed);
    }

    /*
     * The round sparking off an IRON WALL, raised here and nowhere else.
     *
     * This is the only place in the codebase that knows all three things the
     * effect needs at once: that something was struck, that a shield was up, and
     * — because the health has not been subtracted yet — whether the shot would
     * have killed without it. That last one is the beat worth having, and it is
     * unrecoverable a line later.
     */
    if (shielding < 1 && dealt > 0 && !this.isStructure) {
      /*
       * Loud only when the wall is what kept the unit standing. A merely lethal
       * incoming number is not enough: if the halved result still kills, the
       * shield did not make the save and should not claim the hero beat.
       */
      const savedByWall = dealt < this.hp && dealt / shielding >= this.hp;
      world.effects.spawnShieldHit(this, source, savedByWall);
    }

    // Attribute only health that actually existed. A 9,999-point crush on a
    // 100-hp soldier is 100 damage, not a five-digit hero statistic.
    const applied = Math.max(0, Math.min(this.hp, dealt));
    this.hp -= applied;
    // Every hit, so the replay can name who softened a target somebody else
    // finished. Bounded ring, five fields written; see `ShotLog.noteDamage`.
    world.shots.noteDamage(this, source, applied);
    if (source?.hero && source.team !== this.team) source.hero.damage += applied;
    this.lastHitAge = 0;

    // EMP suppresses rather than destroys: vehicles and aircraft stall out.
    if (type === 5 /* DamageType.EMP */) {
      this.disabledFor = Math.max(this.disabledFor, EMP_LOCKOUT);
    }

    // Retaliate if idle and the attacker is reachable.
    if (source && source.alive && this.target === null && !this.isStructure) {
      this.target = source;
    }

    if (this.hp <= 0) {
      /*
       * A casualty, not a corpse — if somebody can reach him.
       *
       * Checked here rather than in `onDestroyed` because a downed man has not
       * been destroyed: nothing downstream of that call should run, not the
       * kill feed, not the loss counters, not the replay tape. He is still
       * alive, still on his own side's books, and the twelve seconds that
       * follow are the only thing standing between the two outcomes.
       *
       * See `World.tryDownInsteadOfDying` for every condition this has to pass.
       */
      if (world.tryDownInsteadOfDying(this, source)) {
        this.hp = 1;
        return applied;
      }
      this.hp = 0;
      this.onDestroyed(world, source);
    }
    return applied;
  }

  /**
   * Mend damage — but not on a building that is currently being shelled.
   *
   * Engineers repair structures, and a headquarters under siege was being mended
   * as fast as it was being hit. Measured: both sides with troops standing two
   * tiles from the enemy headquarters, for forty minutes, neither building ever
   * dropping below 63% — an assault that arrived, did its work, and had the work
   * undone in front of it. Nobody repairs a wall while it is being fired at.
   *
   * Units are exempt: field medics dragging a wounded rifleman out of a firefight
   * is exactly what they are for, and infantry die fast enough that it never
   * becomes a stalemate.
   */
  heal(amount: number): void {
    if (!this.alive) return;
    if (this.isStructure && this.lastHitAge < REPAIR_LOCKOUT) return;
    this.hp = Math.min(this.maxHp, this.hp + amount);
  }

  /**
   * The health below which a strike may not push this entity, or 0 for no floor.
   *
   * A headquarters cannot be destroyed by cruise missiles, orbital fire, or a
   * capital ship. The
   * strike department exists to stop a match stalling in a four-hundred-a-side
   * deadlock, and a weapon that can also *win* from orbit would do more than
   * that: it would make the ground war optional, and the ground war is the
   * thing being broadcast. So the munitions can take a headquarters down to a
   * tenth and no further — enough that arriving infantry finish it in seconds,
   * never enough that nobody had to arrive.
   *
   * Only silo munitions are limited. A tank shell finishing a headquarters that
   * an orbital strike softened is exactly the intended ending.
   *
   * ## And capital ships, for the same reason
   *
   * A mothership parked over a base with a six-hundred-damage lance on a
   * fifteen-second cycle can take a headquarters apart on its own, and that is
   * the orbital-strike problem again wearing a hull: the most expensive gift in
   * the game would be able to *win the match* without anybody's infantry
   * arriving, and the ground war is the thing being broadcast.
   *
   * So the same tenth applies. The ship softens the base, sets fire to it, and
   * then has to sit there while the war catches up — which is a better ending
   * than the one it replaces, because the last shot belongs to somebody's
   * riflemen instead of to a gift.
   *
   * Narrowly the *ship*, and not what it carries. Its landed plasma troopers are
   * ground troops and finishing a headquarters is precisely their job; its
   * fighters are eight killable craft rather than a capital weapon. The flag is
   * on the hull, so only what the hull itself fires is limited.
   */
  protected strikeFloor(source: SimEntity | null): number {
    if (!source || !this.isStructure) return 0;
    const from = source.def as { oneShot?: boolean; capital?: boolean };
    if (from.oneShot !== true && from.capital !== true) return 0;
    const building = isBuilding(this.def) ? this.def : null;
    if (building?.isHeadquarters !== true) return 0;
    return this.maxHp * HEADQUARTERS_STRIKE_FLOOR;
  }

  /**
   * Remove this from the world outright, with no damage roll and no rules.
   *
   * **The `strikeFloor` exemption, and the only one that exists.**
   *
   * `strikeFloor` stops a one-shot munition taking a headquarters below a tenth
   * of its health, and it is a good rule: a purchasable match-*ender* turns the
   * broadcast into a credit-card contest. That argument holds because ending a
   * match normally means somebody wins it.
   *
   * The world-destruction event removes that premise — both sides are
   * annihilated, no victory is awarded to anyone, and the match terminates with
   * no result. See `WorldEnd`. So this path exists, and it takes the exemption
   * in the safest possible way: **it does not go through `takeDamage` at all.**
   * There is no clamp here to bypass, no flag for another weapon to set, and no
   * argument any munition could pass to reach it. The guard upstairs is exactly
   * as strong for cruise missiles and orbital fire as it was before this method
   * was written, because nothing about it was touched.
   *
   * Nothing else in the project may call this. A weapon that wanted it would be
   * asking for a purchasable win, which is the thing the floor is for.
   */
  annihilate(world: World): void {
    if (!this.alive || this.state === UnitState.Dying) return;
    this.hp = 0;
    // Killed by nothing, deliberately: attributing this to the donor would put
    // several hundred kills against one viewer's name for a thing that killed
    // their own side too.
    this.onDestroyed(world, null);
  }

  /**
   * Finish a man who ran out of time on the ground.
   *
   * The only way out of the downed state other than a medic. It goes through
   * the ordinary death path with the ordinary killer, so nothing downstream can
   * tell that twelve seconds passed — deliberately *not* through `takeDamage`,
   * which would offer him the downed state a second time and produce a soldier
   * who can never die while a medic is alive.
   *
   * Nothing but `World.updateCasualties` may call this.
   */
  bleedOut(world: World, killer: SimEntity | null): void {
    if (!this.alive || this.state === UnitState.Dying) return;
    this.hp = 0;
    this.downedFor = 0;
    this.onDestroyed(world, killer);
  }

  /** Called once when hp reaches zero. Subclasses add wreckage and effects. */
  protected onDestroyed(world: World, killer: SimEntity | null): void {
    this.state = UnitState.Dying;
    this.alive = false;
    world.notifyDestroyed(this, killer);
  }

  /** Position the display object for the current camera frame. */
  syncView(): void {
    const p = gridToScreen(this.gx, this.gy, this.groundElevation + this.z);
    this.view.position.set(Math.round(p.x), Math.round(p.y));
    this.depth = depthKey(this.gx, this.gy, this.isAirborne ? Layer.Air : Layer.Entity, this.z * 4);
  }

  /** Clear cross-references so a dead entity can be collected. */
  dispose(): void {
    this.target = null;
    this.view.removeFromParent();
    this.view.destroy({ children: true });
  }

  /** 0-1 health fraction, for HUD bars and AI evaluation. */
  get healthFraction(): number {
    return this.maxHp > 0 ? this.hp / this.maxHp : 0;
  }

  get isDisabled(): boolean {
    return this.disabledFor > 0;
  }
}
