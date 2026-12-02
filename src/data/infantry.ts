/** Category A — the ten infantry types. */
import { ArmorClass, DamageType, EntityKind, TargetMask, type InfantryDef } from './types';
import { Colors } from '../render/Palette';

export const INFANTRY: readonly InfantryDef[] = [
  {
    id: 'rifleman', name: 'Rifleman', kind: EntityKind.Infantry, tier: 0,
    cost: 100, buildTime: 3.5, hp: 110, armor: ArmorClass.Infantry, sight: 9, speed: 2.1,
    weapon: {
      name: 'Service Rifle', damage: 11, damageType: DamageType.Bullet, cooldown: 0.75,
      range: 6.5, projectile: 'hitscan', targets: TargetMask.GroundAndStructure,
      accuracy: 0.82, burst: 3, burstDelay: 0.07, muzzleLength: 7, tracerColor: 0xffe08a,
    },
    visual: { height: 20, backpack: true, weapon: 'rifle', bulk: 1 },
  },
  {
    id: 'sniper', name: 'Sniper', kind: EntityKind.Infantry, tier: 1,
    cost: 320, buildTime: 7, hp: 80, armor: ArmorClass.Infantry, sight: 15, speed: 1.7,
    weapon: {
      name: 'Anti-Materiel Rifle', damage: 95, damageType: DamageType.Bullet, cooldown: 3.1,
      range: 13, projectile: 'hitscan', targets: TargetMask.GroundAndStructure,
      accuracy: 0.97, muzzleLength: 11, tracerColor: 0xfff0c0,
    },
    visual: { height: 20, backpack: false, weapon: 'longRifle', bulk: 0.9, cloak: 0x4a5232 },
  },
  {
    /*
     * The marksman a viewer paid for.
     *
     * Gift-only, like the field medic: nothing produces it, so the only reason
     * one is ever on the map is that somebody spent coins. It exists to make a
     * line of copy true — "a sniper takes the high ground" described nothing the
     * game did, and a reskinned rifleman marched into the line was the opposite
     * of it.
     *
     * ## The numbers, and why they are fair
     *
     * Bullet damage against the armour table does the balancing on its own, with
     * no special cases anywhere in the combat code:
     *
     *   · infantry  ×1.00 → 340 against a 320-hp commando. One hit, one body.
     *   · armour    ×0.18 →  61. Every tank in the game is `ArmorClass.Heavy`,
     *                including the light one, so a bullet weapon cannot take a
     *                real bite out of any of them without being absurd against
     *                the infantry it one-shots. It chips armour; it is not an
     *                answer to it, and pretending otherwise would need a
     *                different damage type and a different unit.
     *   · structure ×0.25 →  85. Enough to matter against a turret, not a wall.
     *   · air       excluded by the target mask. A bolt-action rifle is not flak.
     *
     * Range 18 against the next-longest infantry weapon in the game at 13, so it
     * kills well before anything reaches the line — and a 3.6 s cycle on top of a
     * 0.9 s aim means roughly one shot every four and a half seconds. That is the
     * point of the unit: a shot is an event, not a stream.
     *
     * Eighty health and a held position keep it honest. It cannot defend itself,
     * it does not run, and anything that reaches it kills it. See `overwatch`.
     */
    id: 'giftSniper', name: 'Marksman', kind: EntityKind.Infantry, tier: 2,
    cost: 320, buildTime: 7, hp: 80, armor: ArmorClass.Infantry, sight: 20, speed: 1.7,
    overwatch: true,
    weapon: {
      name: 'Bolt-Action', damage: 340, damageType: DamageType.Bullet, cooldown: 3.6,
      range: 18, projectile: 'hitscan', targets: TargetMask.GroundAndStructure,
      // `aimed` is what the 0.9 s window actually buys — see the flag's note.
      // Not 1.0: it should be the best shot on the field, not an oracle.
      accuracy: 0.94, aimed: true, muzzleLength: 13, tracerColor: 0xfff0c0,
    },
    /*
     * Ghillie, long rifle, crouched — none of which is decoration. This unit has
     * to be identifiable from across the map at broadcast scale, and stance is
     * the only one of the three that survives being scaled down to a phone.
     */
    visual: {
      height: 20, backpack: false, weapon: 'longRifle', bulk: 0.9,
      cloak: 0x5c6338, helmet: 0x6c7444, crouch: true, glow: 0xf2c14e,
    },
  },
  {
    id: 'flamethrower', name: 'Flamethrower', kind: EntityKind.Infantry, tier: 1,
    cost: 220, buildTime: 5.5, hp: 140, armor: ArmorClass.Infantry, sight: 7, speed: 1.85,
    weapon: {
      name: 'Incinerator', damage: 26, damageType: DamageType.Fire, cooldown: 0.45,
      range: 3.4, projectile: 'hitscan', splash: 1.1, targets: TargetMask.GroundAndStructure,
      accuracy: 1, muzzleLength: 14, tracerColor: Colors.fireMid,
    },
    visual: { height: 21, backpack: true, weapon: 'nozzle', bulk: 1.2, helmet: 0x6b2a1c },
  },
  {
    id: 'medic', name: 'Medic', kind: EntityKind.Infantry, tier: 0,
    cost: 180, buildTime: 4.5, hp: 95, armor: ArmorClass.Infantry, sight: 9, speed: 2.2,
    weapon: {
      name: 'Sidearm', damage: 7, damageType: DamageType.Bullet, cooldown: 1.0,
      range: 4.5, projectile: 'hitscan', targets: TargetMask.Ground, accuracy: 0.7, muzzleLength: 4,
    },
    healRate: 14,
    visual: { height: 20, backpack: true, weapon: 'pistol', bulk: 1, helmet: 0xdadada, badge: 0xd0402c },
  },
  {
    /*
     * The medic a viewer paid for.
     *
     * Gift-only: no building lists it under `produces`, so neither commander can
     * ever field one on its own. That is the whole point. A viewer who sends a
     * medic has to be able to find their medic on a map carrying four hundred
     * soldiers, and the surest way to make something findable is for it to be
     * the only one of its kind on the field.
     *
     * Identical to a line medic in every stat that decides a fight — same
     * health, same speed, same near-useless sidearm — and half again the heal
     * rate, which is the one thing the gift is actually buying. Making it tougher
     * as well would have quietly turned a support gift into a combat one.
     */
    id: 'fieldMedic', name: 'Field Medic', kind: EntityKind.Infantry, tier: 1,
    cost: 300, buildTime: 6, hp: 95, armor: ArmorClass.Infantry, sight: 9, speed: 2.2,
    weapon: {
      name: 'Sidearm', damage: 7, damageType: DamageType.Bullet, cooldown: 1.0,
      range: 4.5, projectile: 'hitscan', targets: TargetMask.Ground, accuracy: 0.7, muzzleLength: 4,
    },
    healRate: 21,
    /*
     * Gold helmet, pale cross, gold halo — the same gold as the summon that
     * drops it and the chevron it wears, so "somebody paid for this" is one
     * visual idea across the whole broadcast rather than three.
     *
     * No cloak, deliberately. A white coat would have read beautifully and made
     * ALPHA's medic and BRAVO's medic identical, and on a two-army broadcast the
     * team colour is the one thing a figure may never lose.
     */
    visual: {
      height: 20, backpack: true, weapon: 'pistol', bulk: 1,
      helmet: 0xf2c14e, badge: 0xfff6dc, glow: 0xf2c14e,
    },
  },
  {
    id: 'engineer', name: 'Engineer', kind: EntityKind.Infantry, tier: 0,
    cost: 200, buildTime: 5, hp: 90, armor: ArmorClass.Infantry, sight: 8, speed: 2.0,
    weapon: null,
    repairRate: 22, canCapture: true,
    visual: { height: 20, backpack: true, weapon: 'none', bulk: 1.05, helmet: 0xe0b040, badge: 0x2c3a48 },
  },
  {
    id: 'heavyGunner', name: 'Heavy Gunner', kind: EntityKind.Infantry, tier: 1,
    cost: 260, buildTime: 6, hp: 175, armor: ArmorClass.Infantry, sight: 8.5, speed: 1.45,
    weapon: {
      name: 'Squad Automatic', damage: 9, damageType: DamageType.Bullet, cooldown: 0.9,
      range: 7.5, projectile: 'hitscan', targets: TargetMask.All,
      accuracy: 0.7, burst: 7, burstDelay: 0.05, muzzleLength: 9, tracerColor: 0xffd070,
    },
    visual: { height: 22, backpack: true, weapon: 'rifle', bulk: 1.45 },
  },
  {
    id: 'scout', name: 'Scout', kind: EntityKind.Infantry, tier: 0,
    cost: 90, buildTime: 2.8, hp: 70, armor: ArmorClass.Infantry, sight: 17, speed: 3.1,
    weapon: {
      name: 'Carbine', damage: 8, damageType: DamageType.Bullet, cooldown: 0.8,
      range: 5.5, projectile: 'hitscan', targets: TargetMask.Ground, accuracy: 0.75, muzzleLength: 6,
    },
    visual: { height: 19, backpack: false, weapon: 'rifle', bulk: 0.85, cloak: 0x3f4a35 },
  },
  {
    id: 'antiTank', name: 'Anti-Tank', kind: EntityKind.Infantry, tier: 1,
    cost: 280, buildTime: 6.5, hp: 105, armor: ArmorClass.Infantry, sight: 9, speed: 1.7,
    weapon: {
      name: 'Rocket Tube', damage: 88, damageType: DamageType.AntiTank, cooldown: 3.4,
      range: 8.5, projectile: 'rocket', splash: 0.9, targets: TargetMask.GroundAndStructure,
      accuracy: 0.85, speed: 12, muzzleLength: 10,
    },
    visual: { height: 21, backpack: true, weapon: 'tube', bulk: 1.15 },
  },
  {
    id: 'commando', name: 'Commando', kind: EntityKind.Infantry, tier: 2,
    cost: 700, buildTime: 13, hp: 320, armor: ArmorClass.Infantry, sight: 13, speed: 2.5,
    weapon: {
      name: 'Assault Package', damage: 20, damageType: DamageType.Bullet, cooldown: 0.6,
      range: 8, projectile: 'hitscan', targets: TargetMask.All,
      accuracy: 0.93, burst: 4, burstDelay: 0.06, muzzleLength: 9, tracerColor: 0xffe9a8,
    },
    weapon2: {
      name: 'Demolition Charge', damage: 220, damageType: DamageType.Explosive, cooldown: 9,
      range: 2.5, projectile: 'none', splash: 2.4, targets: TargetMask.Structure, accuracy: 1,
    },
    visual: { height: 22, backpack: true, weapon: 'rifle', bulk: 1.2, helmet: 0x22262a, cloak: 0x2a2f24 },
  },
  {
    /*
     * What the audience gets for the 99-coin alien gift.
     *
     * Deliberately not a reskinned rifleman. A gift is bought for the *look* of
     * it as much as the effect, so this one fires a fast burst of green plasma —
     * the tracer colour is the point of the unit, and it is why the whole
     * `tracerColor` field finally got wired up.
     *
     * Statistically it sits just under a commando: dangerous, worth watching,
     * and not something five of can decide a battle on its own.
     */
    id: 'plasmaTrooper', name: 'Plasma Trooper', kind: EntityKind.Infantry, tier: 3,
    cost: 620, buildTime: 12, hp: 270, armor: ArmorClass.Infantry, sight: 12, speed: 2.4,
    dropPod: true,
    shimmer: true,
    /*
     * Bolts rather than hitscan, and nothing else about the weapon moves.
     *
     * Same damage, same type, same cadence, same reach — the round simply
     * becomes an object that crosses the ground instead of a line that is
     * already there. That is the whole difference between an energy weapon and a
     * rifle with a green tracer, and it costs one field.
     */
    weapon: {
      name: 'Plasma Caster', damage: 26, damageType: DamageType.Energy, cooldown: 0.85,
      range: 9, projectile: 'bolt', speed: 17, targets: TargetMask.All,
      accuracy: 0.9, burst: 3, burstDelay: 0.09, muzzleLength: 13,
      tracerColor: 0x66ff9c,
    },
    /*
     * Taller and leaner than a rifleman, with a lit visor and coils on the gun.
     *
     * Height and bulk do the silhouette: 25 against a rifleman's 20, and
     * narrower rather than wider, so the shape is wrong before any detail
     * resolves. Everything lit is the same green as the bolts, so a squad and
     * its fire read as one thing.
     */
    visual: {
      height: 25, backpack: true, weapon: 'rifle', bulk: 0.95,
      helmet: 0x1d3a28, cloak: 0x27452f, visor: 0x8dffb4, coils: 0x66ff9c,
    },
  },
  {
    id: 'droneOperator', name: 'Drone Operator', kind: EntityKind.Infantry, tier: 2,
    cost: 380, buildTime: 8, hp: 95, armor: ArmorClass.Infantry, sight: 20, speed: 1.9,
    weapon: {
      name: 'Marker Laser', damage: 5, damageType: DamageType.Energy, cooldown: 1.4,
      range: 10, projectile: 'beam', targets: TargetMask.All, accuracy: 0.9,
    },
    spawnsDrone: true,
    visual: { height: 20, backpack: true, weapon: 'antenna', bulk: 1, helmet: 0x2c3a48, badge: Colors.emp },
  },
  /*
   * Gift-only units live at the end of this list, deliberately.
   *
   * The sprite library bakes every definition in order off one shared random
   * stream, so a definition inserted in the middle re-rolls the noise on every
   * unit after it. Appending leaves every existing sprite exactly as it was.
   */
  {
    /*
     * What the one-coin gift sends. Three of them, and every stat a rifleman's.
     *
     * The Rose is the most-sent gift on any stream, which makes this the unit
     * more viewers will see than any other in the game — and until now it was
     * the enemy's own rifleman, indistinguishable from the one-hundred-credit
     * body their barracks turns out once the gift badge faded.
     *
     * The numbers stay a rifleman's on purpose: a coin is a coin, and a better
     * soldier for it would make the cheapest gift the best value in the table.
     * What it buys is the look. No helmet — a gold band with the tails out
     * behind — and a small flag in its side's colour riding above the crowd, so
     * a line with three volunteers in it has three flags over it.
     */
    id: 'giftVolunteer', name: 'Volunteer', kind: EntityKind.Infantry, tier: 0,
    cost: 100, buildTime: 3.5, hp: 110, armor: ArmorClass.Infantry, sight: 9, speed: 2.1,
    weapon: {
      name: 'Service Rifle', damage: 11, damageType: DamageType.Bullet, cooldown: 0.75,
      range: 6.5, projectile: 'hitscan', targets: TargetMask.GroundAndStructure,
      accuracy: 0.82, burst: 3, burstDelay: 0.07, muzzleLength: 7, tracerColor: 0xffe08a,
    },
    visual: {
      height: 20, backpack: false, weapon: 'rifle', bulk: 0.95,
      headband: 0xf2c14e, pennant: true,
    },
  },
  {
    /*
     * What the five-hundred-coin HORDE sends, twenty at a time.
     *
     * It used to send twenty riflemen — the same body as the one-coin gift, only
     * more of it, and the enemy's most common unit besides. A viewer paying five
     * hundred coins got the soldier someone else got for one.
     *
     * ## Built to close
     *
     * A trench gun rather than a rifle: five tiles of reach against a rifle's
     * six and a half, and two heavy rounds a pull. It has to get in to fight,
     * which is what makes the war cry mean something — the charge is how it
     * crosses the ground a rifleman would have shot it on. See `ShockTrooper`.
     *
     * Tougher than a rifleman (150 against 110) and very slightly dearer, so
     * twenty of them are worth about what twenty riflemen were, plus the
     * difference between a tide and a queue.
     */
    id: 'shockTrooper', name: 'Shock Trooper', kind: EntityKind.Infantry, tier: 1,
    cost: 110, buildTime: 4, hp: 150, armor: ArmorClass.Infantry, sight: 9, speed: 2.2,
    weapon: {
      name: 'Trench Gun', damage: 24, damageType: DamageType.Bullet, cooldown: 1.2,
      range: 5, projectile: 'hitscan', targets: TargetMask.GroundAndStructure,
      accuracy: 0.9, burst: 2, burstDelay: 0.12, muzzleLength: 8, tracerColor: 0xffb070,
    },
    warCry: true,
    /*
     * Broad, crested, and gold along the top.
     *
     * The crest is the silhouette: it adds height to the outline, and a line of
     * twenty plumes coming over a rise reads as a charge before a single figure
     * resolves. Gold because gold is what "somebody paid for this" looks like
     * everywhere else on the broadcast. No cloak — team colour stays on the body.
     */
    visual: { height: 21, backpack: true, weapon: 'rifle', bulk: 1.15, crest: 0xf2c14e },
  },
];
