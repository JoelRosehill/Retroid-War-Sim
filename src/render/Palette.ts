/**
 * A deliberately small, hand-tuned palette. Restricting every sprite to these
 * ramps is what makes procedurally generated art read as a coherent tileset
 * rather than as noise — the same discipline the 90s/2000s isometric games
 * followed because of hardware palette limits.
 */

export interface Ramp {
  /** Darkest to lightest, 5 steps. */
  readonly steps: readonly [number, number, number, number, number];
}

function ramp(a: number, b: number, c: number, d: number, e: number): Ramp {
  return { steps: [a, b, c, d, e] };
}

/**
 * The Golden Tank's armour colours, kept literal so baking cannot drift them
 * through generic tinting or brightness helpers.
 */
export const GoldenTankPalette = {
  specular: 0xfff1b0,
  gold: 0xe8c46a,
  bronze: 0x7a4b17,
  shadow: 0x21170e,
} as const;

export const Ramps = {
  // Living terrain gets one restrained colour lift: roughly one palette step
  // brighter at the top end and a little more chroma through the middle. The
  // darkest entries stay dark, preserving cliff depth and unit readability.
  grass: ramp(0x213a24, 0x2f5130, 0x416a3a, 0x598347, 0x73a158),
  plains: ramp(0x403f27, 0x565335, 0x6d6842, 0x868057, 0xa09a70),
  dirt: ramp(0x33261a, 0x473724, 0x5c4930, 0x735e3e, 0x8d7752),
  mud: ramp(0x292016, 0x392d20, 0x4b3b29, 0x5e4b34, 0x725d42),
  sand: ramp(0x735f3a, 0x90794b, 0xab9360, 0xc5ab78, 0xddc793),
  rock: ramp(0x272b30, 0x3a4047, 0x4f565f, 0x666e79, 0x818a96),
  mountain: ramp(0x1f2227, 0x32373e, 0x474e57, 0x606874, 0x7e8896),
  water: ramp(0x0b2740, 0x123b59, 0x1a5073, 0x24678e, 0x3581ad),
  foliage: ramp(0x142b1b, 0x1e4026, 0x2a5630, 0x386e3c, 0x49894a),
  metal: ramp(0x1c1f22, 0x2e3338, 0x454b52, 0x60676f, 0x7f868f),
  concrete: ramp(0x2a2b29, 0x3d3e3a, 0x53544e, 0x6b6c65, 0x86877e),
  rust: ramp(0x2b1710, 0x40241a, 0x573224, 0x6f4330, 0x8a583f),

  /*
   * The wasteland, warm to dead.
   *
   * One palette for the whole apocalypse, and it is limited on purpose: the
   * mushroom, the fireball, the shockwave ring and all five ground bands are
   * drawn from these and nothing else. That is what stops a modern-looking
   * particle effect from appearing inside a retro tile game — every pixel of the
   * most expensive event in the product is authored against the same twelve
   * colours the terrain uses. See `sprites/apocalypse.ts`.
   *
   * The ramps read inward from the edge of the map: blight is barely dying
   * ground, charred is burned, ash is what is left of a forest, slag is what is
   * left of ash, and glass is what is left of everything.
   */
  glass: ramp(0x05060a, 0x0e1015, 0x1a1b22, 0x272a35, 0x3b3f52),
  slag: ramp(0x180f0c, 0x2a1913, 0x40231a, 0x5d2d1c, 0x8c1a0f),
  ash: ramp(0x2b2a27, 0x43423d, 0x5d5b55, 0x7d7a72, 0xb5b0a3),
  charred: ramp(0x110f0d, 0x211d17, 0x332b21, 0x463a2c, 0x5a4b3a),
  blight: ramp(0x272720, 0x38382c, 0x4b4838, 0x5f5a46, 0x767059),

  /*
   * The capital ship's hull, and the reason it is a ramp at all.
   *
   * The mothership used to be drawn in one grey, and one grey is not a hull —
   * it is a shape. A solid object reads as solid because its top-facing
   * surfaces are lighter than its sides and its recesses are darker than both,
   * consistently, from one light direction. Five steps is the minimum that can
   * express plating, a seam, a vent and the shadow under an overhang without
   * any of them collapsing into each other.
   */
  capital: ramp(0x262c34, 0x47505a, 0x7c8792, 0x8e99a4, 0xb4bdc6),
  /** A boiled lake bed. Warmer and paler than mud — it dried, it did not settle. */
  boiled: ramp(0x1e1813, 0x30271d, 0x453728, 0x5c4a34, 0x776043),
  /** Water at the edge of it all, gone dark and still. The last cold ground. */
  stagnant: ramp(0x080d10, 0x101a1e, 0x1a282c, 0x26383a, 0x364a48),
  snow: ramp(0x69777d, 0x8c989c, 0xafb9b6, 0xd0d5cd, 0xedede1),
  ice: ramp(0x173e50, 0x245c72, 0x3d7990, 0x67a0b2, 0x9fc5ce),
  rustSoil: ramp(0x331f1a, 0x4d2d22, 0x6a3e2c, 0x885338, 0xa76d46),
  asphalt: ramp(0x1b1e22, 0x292e33, 0x3a4046, 0x50565b, 0x6b7176),
  ashen: ramp(0x292620, 0x3e3a32, 0x554f45, 0x6e685d, 0x898276),
  swamp: ramp(0x152820, 0x223d2f, 0x31543b, 0x47704c, 0x638a60),
  steppe: ramp(0x414825, 0x575e2f, 0x71763b, 0x8d9050, 0xaaad6b),
  tundra: ramp(0x354139, 0x4b5950, 0x647168, 0x818b82, 0xa0a69b),
  autumn: ramp(0x422e1d, 0x633f22, 0x835329, 0xa46936, 0xc48349),
  volcanic: ramp(0x171215, 0x292024, 0x3d2d31, 0x563e41, 0x765357),
  moss: ramp(0x192b1d, 0x29442a, 0x3b5d35, 0x527845, 0x6e955b),
  salt: ramp(0x6b6554, 0x898171, 0xa69f8e, 0xc4beae, 0xe1dccd),
  mesa: ramp(0x321e18, 0x4c2d22, 0x6a3e2d, 0x89543a, 0xaa704b),
  concreteWall: ramp(0x222526, 0x363b3c, 0x4e5453, 0x69706d, 0x898d87),
  basalt: ramp(0x111217, 0x21242a, 0x32363e, 0x484d55, 0x646a72),
  iceShelf: ramp(0x1d4351, 0x346577, 0x578798, 0x84abb5, 0xbad0d1),
  crystal: ramp(0x252d44, 0x3b486a, 0x576896, 0x8195c0, 0xb6c7e5),
  rooted: ramp(0x122218, 0x203523, 0x304b2d, 0x486342, 0x647f5a),
  conifer: ramp(0x11251a, 0x1a3623, 0x264a2d, 0x356039, 0x4b7a4b),
  birchForest: ramp(0x22331f, 0x32482a, 0x48613c, 0x637b4f, 0x819764),
  oldGrowth: ramp(0x0f2113, 0x19321c, 0x274527, 0x385b38, 0x50734d),
  wetForest: ramp(0x0f2821, 0x193d31, 0x275445, 0x396e58, 0x568a6b),
  alpine: ramp(0x394a37, 0x526148, 0x6c7957, 0x89936e, 0xa9ad8d),
  // A five-step ramp backed by four authored colours. Bronze is intentionally
  // repeated: adding an interpolated fifth shade would muddy the hard palette.
  goldenTank: ramp(
    GoldenTankPalette.shadow,
    GoldenTankPalette.bronze,
    GoldenTankPalette.bronze,
    GoldenTankPalette.gold,
    GoldenTankPalette.specular,
  ),
} as const;

/**
 * The apocalypse, as a named set rather than as numbers scattered through the
 * art files.
 *
 * Twelve colours for the whole thirty-second sequence. `anomaly` is the only
 * cold one on the board after the wave has passed, which is precisely what makes
 * the things growing out of the dead ground read as wrong — it is reserved for
 * them and used nowhere else. See `Anomalies`.
 */
export const Apocalypse = {
  flash: 0xffffff,
  fireballCore: 0xfff4c2,
  fireballMid: 0xffae2b,
  fireballDeep: 0xe5461f,
  ember: 0x8c1a0f,
  ash: 0x7d7a72,
  ashPale: 0xb5b0a3,
  wasteland: 0x5a4b3a,
  glass: 0x1a1b22,
  /** The only cold colour left on the map. Anomalies only. */
  anomaly: 0x4de3ff,
  /** Hazard bars on the emergency broadcast card. */
  hazard: 0xf2c31d,
  hazardDark: 0x14140c,
} as const;

/**
 * The invaders' accents, shared with UFO and ALIEN SQUAD.
 *
 * Deliberately a *small* set on top of a grey hull. The failure mode this is
 * written against is the one every cheap sci-fi ship has: lights scattered over
 * flat plating, standing in for structure that was never drawn. Structure
 * first — ribs, seams, collars, fins, hazard striping — and these last, on the
 * few places that have a reason to glow.
 */
export const Capital = {
  /** Running lights, trim, viewports. The faction's colour. */
  violet: 0xb07cff,
  /** Weapons and fighter tracers. */
  plasma: 0x57e86b,
  /** The prime beam's core. */
  beamCore: 0xdfffe6,
  /** Drive plumes — the only cyan on the ship. */
  engine: 0x4de3ff,
  /** Fires and breaches only. Never decoration. */
  fire: 0xff7a34,
  /** Hazard striping and painted hull markings. */
  marking: 0xd8b23a,
} as const;

export const Colors = {
  transparentKey: 0xff00ff,

  outline: 0x0b0d10,
  outlineSoft: 0x141821,
  shadow: 0x000000,

  skin: 0xa9764f,
  skinShade: 0x7c5336,

  glassLit: 0x9fd7f0,
  glassDark: 0x2a5a75,

  muzzle: 0xffe9a8,
  fireCore: 0xfff2c4,
  fireMid: 0xffa73a,
  fireEdge: 0xd8451c,
  smokeLight: 0x9aa0a6,
  smokeDark: 0x4a4f55,
  sparkHot: 0xfff6d0,

  laser: 0xff4d4d,
  laserGlow: 0xff9b9b,
  railCore: 0xd6f0ff,
  railGlow: 0x66c6ff,
  emp: 0x8ad8ff,
  empCore: 0xe8fbff,

  bloodDark: 0x4a1414,

  /*
   * Three details the wasteland tiles need and nothing else in the game uses.
   *
   * Kept here rather than inlined in `sprites/terrain.ts` because they are the
   * only colours in those five tiles that are *not* drawn from the tile's own
   * ramp, and a hard-coded hex sitting in the middle of otherwise disciplined
   * palette work is exactly how a tileset starts drifting.
   */
  /** The last heat in a fracture at ground zero. One pixel, on one side. */
  emberCrack: 0x8c1a0f,
  /** What is left in the ash field, if you look. */
  boneWhite: 0xb5b0a3,
  /** The green still in the outermost ring, dithered against the drained brown. */
  blightGreen: 0x4a5a34,

  healthGood: 0x54c25a,
  healthWarn: 0xe0b040,
  healthBad: 0xd0402c,

  hudBg: 0x0d1218,
  hudLine: 0x2c3a48,
  hudText: 0x9fb4c7,
  hudGold: 0xe8c46a,
} as const;

/** Per-team ramp used to tint infantry fatigues, hull plating and flags. */
export function teamRamp(primary: number, secondary: number): Ramp {
  const mix = (a: number, b: number, t: number): number => {
    const ar = (a >> 16) & 255, ag = (a >> 8) & 255, ab = a & 255;
    const br = (b >> 16) & 255, bg = (b >> 8) & 255, bb = b & 255;
    return (
      (Math.round(ar + (br - ar) * t) << 16) |
      (Math.round(ag + (bg - ag) * t) << 8) |
      Math.round(ab + (bb - ab) * t)
    );
  };
  return ramp(
    mix(secondary, 0x000000, 0.45),
    secondary,
    mix(secondary, primary, 0.6),
    primary,
    mix(primary, 0xffffff, 0.32),
  );
}

/** Fetch a ramp step with clamping, so callers can index freely. */
export function step(r: Ramp, index: number): number {
  return r.steps[Math.max(0, Math.min(4, index | 0))];
}
