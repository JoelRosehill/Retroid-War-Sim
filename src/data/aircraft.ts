/** Category E — the ten flying object types. */
import { ArmorClass, DamageType, EntityKind, TargetMask, type AircraftDef } from './types';
import { Colors } from '../render/Palette';

export const AIRCRAFT: readonly AircraftDef[] = [
  {
    id: 'scoutDrone', name: 'Scout Drone', kind: EntityKind.Aircraft, tier: 0,
    cost: 150, buildTime: 4, hp: 60, armor: ArmorClass.Air, sight: 22,
    speed: 8.5, turnRate: 3.6, altitude: 5, rotorRadius: 7, loiter: 999,
    weapon: null,
    visual: { fuselageLength: 12, fuselageWidth: 8, wingSpan: 0, wingChord: 0, rotor: 7, tail: false, pylons: false },
  },
  {
    id: 'attackHelicopter', name: 'Attack Helicopter', kind: EntityKind.Aircraft, tier: 2,
    cost: 780, buildTime: 14, hp: 420, armor: ArmorClass.Air, sight: 13,
    speed: 6.4, turnRate: 2.4, altitude: 6, rotorRadius: 15, loiter: 999,
    ordnance: 26, rearmTime: 13,
    weapon: {
      name: 'Chin Gun', damage: 16, damageType: DamageType.AntiTank, cooldown: 0.9,
      range: 8, projectile: 'hitscan', targets: TargetMask.All,
      accuracy: 0.8, burst: 3, burstDelay: 0.07, muzzleLength: 9, tracerColor: 0xffd070,
    },
    weapon2: {
      name: 'Hellfire Pods', damage: 96, damageType: DamageType.AntiTank, cooldown: 5.5,
      range: 9.5, projectile: 'missile', splash: 1.4, targets: TargetMask.GroundAndStructure,
      accuracy: 0.86, speed: 16,
    },
    visual: { fuselageLength: 26, fuselageWidth: 10, wingSpan: 16, wingChord: 5, rotor: 15, tail: true, pylons: true },
  },
  {
    id: 'transportChopper', name: 'Transport Chopper', kind: EntityKind.Aircraft, tier: 1,
    cost: 560, buildTime: 11, hp: 480, armor: ArmorClass.Air, sight: 11,
    speed: 5.6, turnRate: 1.9, altitude: 6, rotorRadius: 18, loiter: 999, transportSlots: 8,
    ordnance: 40, rearmTime: 10,
    weapon: {
      name: 'Door Gun', damage: 9, damageType: DamageType.Bullet, cooldown: 0.8,
      range: 6, projectile: 'hitscan', targets: TargetMask.Ground,
      accuracy: 0.65, burst: 4, burstDelay: 0.06, muzzleLength: 6, tracerColor: 0xffd070,
    },
    visual: { fuselageLength: 30, fuselageWidth: 13, wingSpan: 0, wingChord: 0, rotor: 18, tail: true, pylons: false },
  },
  {
    id: 'fighterJet', name: 'Fighter Jet', kind: EntityKind.Aircraft, tier: 2,
    cost: 820, buildTime: 15, hp: 300, armor: ArmorClass.Air, sight: 16,
    speed: 13.5, turnRate: 1.5, altitude: 11, rotorRadius: 0, loiter: 999,
    ordnance: 14, rearmTime: 15,
    weapon: {
      name: 'Air-to-Air Missiles', damage: 130, damageType: DamageType.Explosive, cooldown: 3.4,
      range: 10, projectile: 'missile', splash: 1.0, targets: TargetMask.Air,
      accuracy: 0.9, speed: 22,
    },
    weapon2: {
      name: 'Nose Cannon', damage: 22, damageType: DamageType.AntiTank, cooldown: 0.5,
      range: 7, projectile: 'hitscan', targets: TargetMask.All,
      accuracy: 0.72, burst: 5, burstDelay: 0.04, muzzleLength: 8, tracerColor: 0xfff0c0,
    },
    visual: { fuselageLength: 30, fuselageWidth: 8, wingSpan: 24, wingChord: 9, rotor: 0, tail: true, pylons: true, glow: Colors.fireMid },
  },
  {
    id: 'heavyBomber', name: 'Heavy Bomber', kind: EntityKind.Aircraft, tier: 3,
    cost: 1500, buildTime: 26, hp: 760, armor: ArmorClass.Air, sight: 12,
    speed: 7.2, turnRate: 0.75, altitude: 13, rotorRadius: 0, loiter: 999,
    ordnance: 5, rearmTime: 22,
    weapon: {
      name: 'Bomb Bay', damage: 170, damageType: DamageType.Explosive, cooldown: 1.6,
      range: 2.5, projectile: 'bomb', splash: 3.0, targets: TargetMask.GroundAndStructure,
      accuracy: 0.6, burst: 1, speed: 7,
    },
    visual: { fuselageLength: 40, fuselageWidth: 13, wingSpan: 40, wingChord: 12, rotor: 0, tail: true, pylons: true, glow: Colors.fireEdge },
  },
  {
    id: 'cruiseMissile', name: 'Cruise Missile', kind: EntityKind.Aircraft, tier: 3,
    cost: 900, buildTime: 12, hp: 45, armor: ArmorClass.Air, sight: 10,
    speed: 11, turnRate: 1.2, altitude: 8, rotorRadius: 0, loiter: 35, oneShot: true,
    strikeMark: 'missile',
    weapon: {
      name: 'Warhead', damage: 640, damageType: DamageType.Explosive, cooldown: 1,
      range: 1.2, projectile: 'none', splash: 5.5, targets: TargetMask.GroundAndStructure, accuracy: 1,
    },
    visual: { fuselageLength: 22, fuselageWidth: 5, wingSpan: 11, wingChord: 3, rotor: 0, tail: true, pylons: false, glow: Colors.fireCore },
  },
  {
    id: 'interceptor', name: 'Interceptor', kind: EntityKind.Aircraft, tier: 2,
    cost: 640, buildTime: 12, hp: 240, armor: ArmorClass.Air, sight: 18,
    speed: 15.5, turnRate: 2.0, altitude: 12, rotorRadius: 0, loiter: 999,
    ordnance: 22, rearmTime: 12,
    weapon: {
      name: 'Interceptor Cannon', damage: 30, damageType: DamageType.Explosive, cooldown: 0.4,
      range: 8, projectile: 'hitscan', targets: TargetMask.Air,
      accuracy: 0.86, burst: 4, burstDelay: 0.05, muzzleLength: 9, tracerColor: 0xfff0c0,
    },
    visual: { fuselageLength: 26, fuselageWidth: 7, wingSpan: 20, wingChord: 7, rotor: 0, tail: true, pylons: false, glow: Colors.emp },
  },
  {
    /*
     * The craft that descends, and takes the bodies.
     *
     * Both flags are presentation and neither costs a point of anything: it
     * still has 690 health, 24 rounds and 44 splash damage. The tier's blurb —
     * "craft descend and take people away" — was two clauses of fiction, and
     * these are the two clauses made literally true without inventing a
     * mechanic. See `DescendingAircraft`.
     */
    id: 'gunship', name: 'Gunship', kind: EntityKind.Aircraft, tier: 3,
    cost: 1250, buildTime: 22, hp: 690, armor: ArmorClass.Air, sight: 14,
    speed: 5.2, turnRate: 1.1, altitude: 9, rotorRadius: 0, loiter: 999,
    ordnance: 24, rearmTime: 20,
    descends: true,
    weapon: {
      name: 'Side Battery', damage: 44, damageType: DamageType.Explosive, cooldown: 0.42,
      range: 9, projectile: 'shell', splash: 1.5, targets: TargetMask.GroundAndStructure,
      accuracy: 0.78, burst: 3, burstDelay: 0.13, speed: 20, muzzleLength: 12,
    },
    /*
     * A disc. Not an aeroplane with a story attached.
     *
     * `disc` replaces the silhouette outright — see `drawSaucer`. The wing,
     * tail and pylon fields are left at zero rather than deleted so the shape
     * of the record still matches every other aircraft, and so that anything
     * that reaches for them gets nothing rather than a stale wingspan.
     */
    visual: {
      fuselageLength: 36, fuselageWidth: 16, wingSpan: 0, wingChord: 0,
      rotor: 0, tail: false, pylons: false, disc: 36,
    },
  },
  {
    /*
     * The UFO. Not a gunship with a story attached — a ship that takes people.
     *
     * ## Why it is its own definition
     *
     * The 1,999 tier used to spawn a gunship with `takesBodies`, which played an
     * abduction beam over units it had already killed. That was a picture of an
     * abduction rather than an abduction, and the tier's whole identity — the
     * only reversible removal in the game — could not exist inside it. This ship
     * captures the living and can be made to give them back. See `Saucer`.
     *
     * ## The size
     *
     * The brief asks for three things that cannot all be true: three times its
     * old footprint (36px, so 108), three times the width of a mech walker
     * (about the same), and six to eight tiles across (384 to 512) — while also
     * being *smaller* than the mothership, whose hull is 320 wide. The first two
     * agree and the third contradicts the ranking, so the two that agree win,
     * rounded up to 132: unmistakably the second largest thing in the sky and
     * still clearly below the capital ship.
     *
     * ## No weapon
     *
     * Its attack laser is a `Beam`, which is a stateful object that recomputes
     * both ends every frame — not a `WeaponDef` fired through the combat system.
     * A weapon here would give it a second, ad-hoc firing path, which is exactly
     * the arrangement the beam rewrite exists to remove.
     */
    id: 'saucer', name: 'UFO', kind: EntityKind.Aircraft, tier: 4,
    cost: 1999, buildTime: 999, hp: 900, armor: ArmorClass.Air, sight: 26,
    speed: 4.0, turnRate: 1.4, altitude: 11, rotorRadius: 0, loiter: 99999,
    saucer: true,
    weapon: null,
    visual: {
      fuselageLength: 132, fuselageWidth: 46, wingSpan: 0, wingChord: 0,
      rotor: 0, tail: false, pylons: false, disc: 132,
    },
  },
  {
    id: 'empDrone', name: 'EMP Drone', kind: EntityKind.Aircraft, tier: 3,
    cost: 700, buildTime: 13, hp: 180, armor: ArmorClass.Air, sight: 15,
    speed: 8.0, turnRate: 2.6, altitude: 8, rotorRadius: 9, loiter: 999,
    ordnance: 4, rearmTime: 18,
    weapon: {
      name: 'EMP Pulse', damage: 55, damageType: DamageType.EMP, cooldown: 6,
      range: 6, projectile: 'none', splash: 4.5, targets: TargetMask.All, accuracy: 1,
    },
    visual: { fuselageLength: 16, fuselageWidth: 11, wingSpan: 0, wingChord: 0, rotor: 9, tail: false, pylons: false, glow: Colors.emp },
  },
  {
    /*
     * The launch that makes orbital fire support possible.
     *
     * Not a weapon: it carries nothing, shoots nothing and cannot be shot down
     * once it is climbing. It exists so that "we have orbital strikes now" is an
     * event with a picture attached — a rocket leaving a silo — rather than a
     * research node quietly ticking over in a panel nobody is looking at.
     */
    id: 'orbitalRocket', name: 'Orbital Rocket', kind: EntityKind.Aircraft, tier: 4,
    cost: 900, buildTime: 20, hp: 200, armor: ArmorClass.Air, sight: 4,
    speed: 3.4, turnRate: 4, altitude: 96, rotorRadius: 0, loiter: 999,
    ascends: true,
    weapon: null,
    visual: { fuselageLength: 26, fuselageWidth: 7, wingSpan: 9, wingChord: 3, rotor: 0, tail: true, pylons: false, glow: Colors.fireCore },
  },
  {
    id: 'orbitalStrike', name: 'Orbital Strike', kind: EntityKind.Aircraft, tier: 4,
    cost: 1800, buildTime: 20, hp: 9999, armor: ArmorClass.Air, sight: 30,
    speed: 24, turnRate: 4, altitude: 26, rotorRadius: 0, loiter: 25, oneShot: true,
    strikeMark: 'orbital',
    weapon: {
      name: 'Kinetic Lance', damage: 1400, damageType: DamageType.Energy, cooldown: 1,
      range: 1.5, projectile: 'beam', splash: 7, targets: TargetMask.GroundAndStructure, accuracy: 1,
    },
    visual: { fuselageLength: 10, fuselageWidth: 6, wingSpan: 0, wingChord: 0, rotor: 0, tail: false, pylons: false, glow: Colors.railCore },
  },
  /*
   * The capital ship. Nothing builds this — it arrives as a gift.
   *
   * Absent from every building's `produces` list, so `PRODUCERS_OF` never maps
   * it and no commander can queue one however much it banks. `hp` here is the
   * *hull*; the shield is a second pool the subclass owns, because it has
   * different rules — see `Mothership`.
   *
   * `weapon: null` for now. The arsenal is the next step in the build order,
   * and the brief is explicit that it has to be killable before it is
   * dangerous.
   */
  {
    /*
     * What comes out of the hangar bays.
     *
     * Nobody builds these — `producersOf` returns nothing for them, exactly as
     * it returns nothing for the ship that launches them. They exist for the
     * duration of a sortie and go home, which is what keeps a capital ship's air
     * wing a *pressure* rather than a second army: eight craft at a time, each
     * with a life measured in seconds, and every one of them killable by the
     * same anti-air that kills anything else.
     *
     * No `ordnance` block, deliberately. An aircraft with a magazine needs a
     * rearm pad to land on, and there is no such pad on a mothership — a fighter
     * that flew back to an airfield the invaders do not own would be the most
     * obvious wrong detail on the board.
     */
    id: 'alienFighter', name: 'Alien Fighter', kind: EntityKind.Aircraft, tier: 4,
    cost: 0, buildTime: 999, hp: 190, armor: ArmorClass.Air, sight: 16,
    speed: 13.5, turnRate: 2.2, altitude: 11, rotorRadius: 0, loiter: 45,
    /*
     * Deliberately weaker than the jet it flies alongside.
     *
     * A fighter jet's nose cannon is 22 a round in bursts of five, and it stops
     * after fourteen rounds and goes home to rearm. These have no magazine and
     * no airfield, so a wing of eight firing a jet's cadence forever is not one
     * more air force, it is four — measured at eight hundred damage a second
     * before anything else on the ship fired. Two rounds a burst on a slower
     * cycle, and a forty-five second life, puts the wing at roughly a third of
     * that: real pressure, and still something an anti-air battery answers.
     */
    weapon: {
      name: 'Plasma Repeater', damage: 26, damageType: DamageType.Energy, cooldown: 0.75,
      range: 8, projectile: 'bolt', targets: TargetMask.All,
      accuracy: 0.78, burst: 2, burstDelay: 0.09, speed: 26,
      muzzleLength: 7, tracerColor: 0x66ff9c,
    },
    // A small disc, so the wing reads as belonging to the ship above it.
    visual: {
      fuselageLength: 17, fuselageWidth: 9, wingSpan: 0, wingChord: 0,
      rotor: 0, tail: false, pylons: false, disc: 17, glow: 0x66ff9c,
    },
  },
  {
    id: 'mothership', name: 'Capital Ship', kind: EntityKind.Aircraft, tier: 4,
    cost: 99999, buildTime: 999, hp: 12000, armor: ArmorClass.Air, sight: 30,
    speed: 0.6, turnRate: 0.15, altitude: 26, rotorRadius: 0, loiter: 99999,
    capital: true,
    weapon: null,
    // Unused: the composite replaces the generated fuselage outright. Present
    // because the interface requires it, and kept small so the sprite library's
    // wasted bake for this id costs almost nothing.
    visual: { fuselageLength: 10, fuselageWidth: 6, wingSpan: 0, wingChord: 0, rotor: 0, tail: false, pylons: false },
  },
  {
    id: 'skybridgePlatform', name: 'Skybridge Command', kind: EntityKind.Aircraft, tier: 4,
    cost: 5500, buildTime: 999, hp: 3000, armor: ArmorClass.Air, sight: 24,
    speed: 0.15, turnRate: 0.2, altitude: 7, rotorRadius: 0, loiter: 99999,
    commandPlatform: true, descends: true,
    weapon: {
      name: 'Skybridge Quad Turrets', damage: 22, damageType: DamageType.Bullet,
      cooldown: 0.42, range: 11, projectile: 'hitscan', targets: TargetMask.All,
      accuracy: 0.72, burst: 4, burstDelay: 0.08, muzzleLength: 8,
      tracerColor: 0xffd36b,
    },
    // Replaced by the purpose-authored platform composite in `fitOut`.
    visual: {
      fuselageLength: 10, fuselageWidth: 6, wingSpan: 0, wingChord: 0,
      rotor: 0, tail: false, pylons: false,
    },
  },
];
