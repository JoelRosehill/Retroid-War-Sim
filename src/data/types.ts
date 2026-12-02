import type { InfantryVisual, VehicleVisual, AircraftVisual } from '../render/sprites/units';
import type { StructureVisual } from '../render/sprites/structures';

export const enum EntityKind {
  Infantry = 0,
  Vehicle = 1,
  Aircraft = 2,
  Building = 3,
  Defense = 4,
}

/** What a weapon is allowed to shoot at. */
export const enum TargetMask {
  None = 0,
  Ground = 1,
  Air = 2,
  Structure = 4,
  GroundAndStructure = 5,
  All = 7,
}

/** Armour classes drive the damage multiplier table. */
export const enum ArmorClass {
  Infantry = 0,
  Light = 1,
  Heavy = 2,
  Structure = 3,
  Air = 4,
}

export const enum DamageType {
  Bullet = 0,
  Explosive = 1,
  Fire = 2,
  AntiTank = 3,
  Energy = 4,
  EMP = 5,
}

/**
 * Damage multiplier per (damage type, armour class). This is the single knob
 * that makes unit composition matter: bullets shred infantry and bounce off
 * heavy armour, AT rockets do the reverse.
 */
export const DAMAGE_TABLE: readonly (readonly number[])[] = [
  //          Infantry  Light  Heavy  Structure  Air
  /* Bullet */   [1.00,  0.55,  0.18,     0.25,  0.60],
  /* Explosive */[0.85,  1.00,  0.70,     1.00,  0.35],
  /* Fire */     [1.45,  0.70,  0.30,     0.55,  0.10],
  /* AntiTank */ [0.35,  1.30,  1.55,     0.80,  0.25],
  /* Energy */   [1.10,  1.00,  0.95,     0.70,  1.05],
  /* EMP */      [0.20,  1.20,  1.20,     0.40,  1.40],
];

export function damageMultiplier(type: DamageType, armor: ArmorClass): number {
  return DAMAGE_TABLE[type][armor];
}

/**
 * `bolt` is a visible energy round: it travels, glows, and leaves motes.
 *
 * Distinct from `beam`, which arrives instantly and is a line rather than an
 * object — a plasma caster should be dodgeable-looking, which means the round
 * has to exist in the air for a moment where anyone can see it.
 */
export type ProjectileKind =
  'hitscan' | 'shell' | 'rocket' | 'missile' | 'bomb' | 'bolt' | 'beam' | 'none';

export interface WeaponDef {
  readonly name: string;
  readonly damage: number;
  readonly damageType: DamageType;
  /** Seconds between shots (or between bursts). */
  readonly cooldown: number;
  /** Maximum range in tiles. */
  readonly range: number;
  /** Minimum range in tiles — mortars and artillery cannot hit adjacent targets. */
  readonly minRange?: number;
  readonly projectile: ProjectileKind;
  /** Splash radius in tiles; 0 for single-target. */
  readonly splash?: number;
  readonly targets: TargetMask;
  /** 0-1 chance to hit at maximum range; always hits at point blank. */
  readonly accuracy: number;
  /**
   * Trust this weapon's own `accuracy` instead of the suppressive-fire cap.
   *
   * `CombatSystem.baseHitChance` deliberately overrides what a hitscan weapon
   * claims, because a rifle firing four times a second landing every round is
   * not a firefight — it is a laser. That is right for everything that sprays
   * and wrong for a weapon whose entire cost is that it spends a second aiming
   * before each shot: paying that second and then missing one round in four
   * makes the aim look like decoration.
   *
   * Opt-in, so no existing weapon's behaviour moves.
   */
  readonly aimed?: boolean;
  /**
   * Share of this weapon's damage that reaches buildings. Default 1.
   *
   * A tank cannon that shreds a line of infantry and also flattens a
   * headquarters is not a line-breaker, it is a win condition on tracks — and
   * the ground war is the show. Limiting it here rather than through the damage
   * table keeps the knob per-weapon: the same shell can be devastating in the
   * open and nearly useless against a wall, which is roughly true of real
   * high-explosive anyway.
   */
  readonly vsStructures?: number;
  readonly burst?: number;
  readonly burstDelay?: number;
  /** Parabolic trajectory that arcs over obstacles (mortars, artillery). */
  readonly arcing?: boolean;
  /** Projectile travel speed in tiles/second. Ignored for hitscan. */
  readonly speed?: number;
  /** Muzzle flash length in pixels; 0 suppresses the flash. */
  readonly muzzleLength?: number;
  /** Tracer tint. */
  readonly tracerColor?: number;
}

interface BaseDef {
  readonly id: string;
  readonly name: string;
  readonly kind: EntityKind;
  readonly cost: number;
  /** Seconds to produce. */
  readonly buildTime: number;
  readonly hp: number;
  readonly armor: ArmorClass;
  /** Vision and auto-acquire radius in tiles. */
  readonly sight: number;
  readonly weapon: WeaponDef | null;
  /** Secondary weapon, e.g. an APC's pintle gun. */
  readonly weapon2?: WeaponDef;
  /** Tech tier; a producer must exist before the AI can queue it. */
  readonly tier: number;
}

export interface InfantryDef extends BaseDef {
  readonly kind: EntityKind.Infantry;
  /** Tiles per second. */
  readonly speed: number;
  readonly visual: InfantryVisual;
  /** Heals nearby friendly infantry. */
  readonly healRate?: number;
  /** Repairs nearby friendly vehicles and structures. */
  readonly repairRate?: number;
  /** Can capture neutral or enemy structures. */
  readonly canCapture?: boolean;
  /** Spawns a scout drone that follows the operator. */
  readonly spawnsDrone?: boolean;
  /**
   * Fights from a held rear position instead of joining the line.
   *
   * Changes three things at once, which is why it is one flag rather than
   * three: the unit picks its own perch and holds it, the officer corps stops
   * offering it to operations, and it aims before each shot instead of firing
   * the moment a target enters range. Any unit with this set is a marksman.
   */
  readonly overwatch?: boolean;
  /**
   * Arrives by orbital drop pod instead of walking out of a drop zone.
   *
   * Deliberately a flag on the unit rather than on the gift: the top
   * science-fiction tiers are meant to borrow the same insertion, and a pod is a
   * property of what is being delivered, not of who paid for it.
   */
  readonly dropPod?: boolean;
  /**
   * The figure phases in and out rather than being drawn solid.
   *
   * Purely presentational — nothing in the simulation is harder to hit for it.
   * A cloak that actually altered targeting would be a stealth mechanic, and
   * this tier is priced as five bodies, not as five bodies nobody can shoot.
   */
  readonly shimmer?: boolean;
  /**
   * Lands charging: a war cry, a sprint, and double-time rifles for a few seconds.
   *
   * The HORDE tier's class selector, in the same way `overwatch` selects the
   * marksman. Twenty bodies arriving on a drum used to be twenty of the enemy's
   * own riflemen, and the only thing a viewer could see about them was the
   * gift badge until it faded. A tier that costs five hundred coins has to put
   * something on the field the enemy cannot build. See `ShockTrooper`.
   */
  readonly warCry?: boolean;
}

/**
 * Aircraft that arrive from above rather than crossing in at strike altitude.
 *
 * Costs nothing mechanically: the chassis already damps toward its cruise
 * height, so starting well above it and letting that run *is* the descent. The
 * shadow growing on the ground as it comes down is already implemented too.
 */
export interface DescendingAircraft {
  readonly descends?: boolean;
}

export interface VehicleDef extends BaseDef {
  readonly kind: EntityKind.Vehicle;
  /**
   * The gift-only Road Titan chassis.
   *
   * Like `colossus`, this is a class selector rather than a balance tag. The
   * hot-rod has its own pursuit, boost, collision and fall-damage machinery;
   * letting an ordinary `VehicleUnit` silently inherit those rules would turn
   * every fast jeep into the same product.
   */
  readonly roadTitan?: boolean;
  /**
   * A gift-only Colossus chassis.
   *
   * This selects the dedicated simulation class and authored sprite family; it
   * is deliberately not inferred from size or from `locomotion: 'leg'`, because
   * the ordinary mech walker must remain an ordinary vehicle.
   */
  readonly colossus?: boolean;
  /**
   * Carries smoke launchers, and can vanish into its own screen.
   *
   * The ARMOUR tier's class selector. Three light tanks was three of the
   * enemy's own light tanks; this one pops a ring of smoke grenades the first
   * time it is hit, hides itself and the infantry around it from ranged fire,
   * and reloads. It reuses the tactical-smoke rule rather than inventing a
   * stealth mechanic — the screen is the same screen an infantry retreat
   * raises, and it is honoured by the same targeting check. See `GhostTank`.
   */
  readonly smokeLaunchers?: boolean;
  readonly speed: number;
  /** Tiles/second^2. */
  readonly accel: number;
  readonly brake: number;
  /** Radians per second. */
  readonly turnRate: number;
  /** Collision radius in tiles. */
  readonly radius: number;
  readonly visual: VehicleVisual;
  /** Ignores water pathing restrictions. */
  readonly amphibious?: boolean;
  /** Crushes enemy infantry it drives over. */
  /**
   * What this chassis does to infantry it drives over.
   *
   * Graded rather than boolean, because "runs people down" was one flag shared
   * by a scout jeep and a forty-ton walker and they should not feel the same. A
   * `shove` knocks a soldier aside and hurts him; a `flatten` is the end of him.
   * Keeping the heavy version for the heaviest chassis is what stops the light
   * tank and the mech reading as the same unit at different sizes.
   */
  readonly crush?: 'shove' | 'flatten';
  /** Repairs nearby friendlies. */
  readonly repairRate?: number;
  /** Adds to the owner's coin drip while alive. */
  readonly supplyBonus?: number;
  /** Carries infantry. */
  readonly transportSlots?: number;
}

export interface AircraftDef extends BaseDef, DescendingAircraft {
  readonly kind: EntityKind.Aircraft;
  readonly speed: number;
  readonly turnRate: number;
  /** Cruise altitude in elevation units; drives shadow offset and scale. */
  readonly altitude: number;
  readonly visual: AircraftVisual;
  /** Rotor disc radius; 0 for fixed-wing. */
  readonly rotorRadius: number;
  /** Detonates on arrival and dies (cruise missiles, orbital strikes). */
  readonly oneShot?: boolean;
  /**
   * A capital ship: it holds station instead of flying a sortie.
   *
   * The one flag on this interface that chooses a *class* rather than tuning a
   * number — `spawnUnit` builds a `Mothership` for it. Same reasoning as the
   * marksman's `overwatch`: its departures from an ordinary aircraft are each an
   * override of a different method (it takes damage through a shield, it holds a
   * point rather than pathing, and it draws a hand-authored composite instead of
   * a generated fuselage), so a subclass is the honest shape.
   */
  readonly capital?: boolean;
  /**
   * SKYBRIDGE's tethered forward command platform.
   *
   * Like `capital`, this selects a real simulation subclass. It holds a fixed
   * sky station, repairs and rallies friendlies, drops infantry, can be EMPed,
   * and has distinct crash/departure paths—none of which an ordinary sortie
   * aircraft can express honestly.
   */
  /**
   * Builds a `Saucer`: the UFO tier's ship, which captures rather than kills.
   *
   * A flag rather than a subclass chosen by id, for the same reason `capital`
   * and `commandPlatform` are flags — the class overrides movement, damage and
   * its entire update, and the alternative is that knowledge living in a string
   * comparison inside `spawnUnit`.
   */
  readonly saucer?: boolean;
  readonly commandPlatform?: boolean;
  /**
   * Climbs out of the world and is gone — a launch, not a sortie.
   *
   * The vehicle for putting something in orbit. It takes no orders, engages
   * nothing and never comes back; reaching altitude *is* the whole job, and what
   * it unlocks is decided by whoever is watching for it to arrive.
   */
  readonly ascends?: boolean;
  /**
   * Which aiming mark the broadcast draws over this munition's target.
   *
   * Declared by the munition rather than guessed by the interface: the reticle
   * has to say how much ground is about to be erased, and only the weapon knows
   * that. A future munition picks a mark by saying so here.
   */
  readonly strikeMark?: 'missile' | 'orbital';
  /** Seconds before the aircraft must return to base and despawn. */
  readonly loiter: number;
  readonly transportSlots?: number;
  /**
   * Weapon releases available per sortie. When these run out the aircraft
   * breaks off, flies to a friendly pad and rearms.
   *
   * This is the main balance lever on air power. Without it a bomber loitered
   * for a minute dropping a bomb every half-second — several hundred 210-damage
   * detonations from one 1,500-coin purchase, which no ground force can answer.
   * Omit for unarmed or one-shot types.
   */
  readonly ordnance?: number;
  /** Seconds parked on a pad before the aircraft can fly again. */
  readonly rearmTime?: number;
}

export interface BuildingDef extends BaseDef {
  readonly kind: EntityKind.Building;
  /** Footprint in tiles. */
  readonly fw: number;
  readonly fh: number;
  readonly visual: StructureVisual;
  /** Unit ids this structure can produce. */
  readonly produces?: readonly string[];
  /** Multiplies the owner's passive coin drip. */
  readonly incomeMultiplier?: number;
  /** Unlocks the given tech tier. */
  readonly unlocksTier?: number;
  /** Repairs friendly units within this radius. */
  readonly repairRadius?: number;
  readonly repairRate?: number;
  /** Heals friendly infantry within this radius. */
  readonly healRadius?: number;
  /** Extends the buildable area. */
  readonly buildRadius?: number;
  /** Ground units path through it (gates). */
  readonly passable?: boolean;
  /** Aircraft may land here to rearm. Lose every pad and your air force grounds. */
  readonly rearmsAircraft?: boolean;
  /** Losing every structure with this flag ends the match. */
  readonly isHeadquarters?: boolean;
  /** Reveals the map and boosts allied accuracy. */
  readonly grantsRadar?: boolean;
  /** Enables an off-map ability. */
  readonly grantsAbility?: 'orbitalStrike' | 'empBurst' | 'airstrike';
}

export interface DefenseDef extends BaseDef {
  readonly kind: EntityKind.Defense;
  readonly fw: number;
  readonly fh: number;
  readonly visual: StructureVisual;
  /** Rotating turret drawn on top of the base. */
  readonly turret?: { radius: number; barrelLength: number; barrelWidth: number };
  /** Detonates when an enemy comes within `triggerRadius` tiles, then dies. */
  readonly proximity?: { triggerRadius: number; targets: TargetMask };
  /** Invisible to the enemy AI's threat map until it fires. */
  readonly concealed?: boolean;
  /** Blocks ground pathing without being a real building. */
  readonly blocks?: boolean;
}

export type EntityDef = InfantryDef | VehicleDef | AircraftDef | BuildingDef | DefenseDef;

/** Narrowing helpers used all over the systems layer. */
export const isInfantry = (d: EntityDef): d is InfantryDef => d.kind === EntityKind.Infantry;
export const isVehicle = (d: EntityDef): d is VehicleDef => d.kind === EntityKind.Vehicle;
export const isAircraft = (d: EntityDef): d is AircraftDef => d.kind === EntityKind.Aircraft;
export const isBuilding = (d: EntityDef): d is BuildingDef => d.kind === EntityKind.Building;
export const isDefense = (d: EntityDef): d is DefenseDef => d.kind === EntityKind.Defense;
