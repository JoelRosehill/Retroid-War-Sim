import { Ramps, type Ramp } from '../render/Palette';

export const enum Biome {
  Water = 0,
  Sand = 1,
  Grass = 2,
  Plains = 3,
  Forest = 4,
  Mud = 5,
  Rock = 6,
  Mountain = 7,

  /*
   * The five wasteland bands.
   *
   * Real biomes rather than an overlay, and that is the whole design decision.
   * The terrain renderer bakes tiles into chunk textures and knows how to redraw
   * a chunk when one changes — see `TerrainRenderer.markTileDirty`. Converting
   * the map means writing a different biome into the same array the generator
   * wrote and letting the existing machinery repaint it. An overlay would have
   * meant a second full-map draw pass, a second set of edge rules, and a
   * wasteland that sat *on top of* the world instead of replacing it.
   *
   * They are deliberately inert: no movement penalty, no cover, no hazard, no
   * buildability. Nothing is alive to walk on them. See `WorldEnd`.
   */
  /** Ground zero: vitrified black glass, mirror-smooth, ember cracks cooling. */
  Glass = 8,
  /** Warped, molten-looking ground with a bubbled texture and flame vents. */
  Slag = 9,
  /** Deep grey ash drifted into dunes, with bone-white fragments in it. */
  Ash = 10,
  /** Burned earth, black stumps, cracked and dry. */
  Charred = 11,
  /** The outer ring: discoloured, dying vegetation, dust hazing the tiles. */
  Blight = 12,

  /*
   * What was water.
   *
   * Two more, and they exist because of a specific bug: water tiles were being
   * converted to ordinary `Mud`, which is a *living* biome. The map then read
   * as 9,000 of 9,216 tiles converted — two hundred and sixteen lakes and
   * riverbeds sitting in the middle of a dead world still rendering as
   * somewhere you could stand. "Every tile converts" has to mean every tile,
   * and a substitution that lands on a normal biome is a hole in it.
   */
  /** A boiled lake bed: cracked mud, inside the inner three bands. */
  Boiled = 13,
  /** Water at the map's edge, gone dark and still. */
  Stagnant = 14,

  /*
   * Living regional surfaces.
   *
   * The strategic generator used to advertise six environments while painting
   * almost all of them with the original eight tiles. Rust Canyons, Urban
   * Sprawl and Ash Wastes therefore resolved to the same broad grey plates.
   * These are real renderer-level surfaces, not theme labels: each one gets its
   * own limited ramp, tile marks, movement rules and cliff treatment.
   */
  Snow = 15,
  Ice = 16,
  Rust = 17,
  Asphalt = 18,
  Ashen = 19,
  Swamp = 20,
  Steppe = 21,
  Tundra = 22,
  Autumn = 23,
  Volcanic = 24,
  Moss = 25,
  Concrete = 26,
  Salt = 27,

  /** Regional, impassable high-ground faces. */
  Mesa = 28,
  ConcreteWall = 29,
  BasaltWall = 30,
  IceShelf = 31,
  CrystalWall = 32,
  RootedRise = 33,

  /*
   * Forest ecology surfaces. A forest is not one green tile with a different
   * tree sprinkled over it: needle litter, birch scrub, old-growth humus and a
   * saturated floodplain have different ground colour, movement and cover.
   */
  ConiferForest = 34,
  BirchForest = 35,
  OldGrowth = 36,
  WetForest = 37,
  Alpine = 38,
}

export const BIOME_COUNT = 39;

/**
 * The wasteland bands, innermost first.
 *
 * Ordered, because `TerrainConversion` picks a band by distance from the
 * epicentre and the order is the gradient from vitrified to merely dying. Kept
 * beside the enum so adding a band cannot leave the two disagreeing.
 */
export const WASTELAND_BANDS: readonly Biome[] = [
  Biome.Glass, Biome.Slag, Biome.Ash, Biome.Charred, Biome.Blight,
];

/**
 * What water becomes, by band. Innermost first, matching {@link WASTELAND_BANDS}.
 *
 * A lake turning into black glass is the one substitution that reads as a
 * rendering fault — water has to visibly have *gone* somewhere. So it boils off
 * to cracked bed in the inner three bands and goes stagnant at the edge, and
 * both of those are wasteland biomes rather than ordinary ones. See `Boiled`.
 */
export const WASTELAND_WATER: readonly Biome[] = [
  Biome.Boiled, Biome.Boiled, Biome.Boiled, Biome.Stagnant, Biome.Stagnant,
];

/**
 * True for ground the apocalypse made. Nothing else in the game produces these.
 *
 * The assertion `every tile is wasteland` is checked through this function, so
 * anything the conversion can possibly write has to be inside this range — see
 * `Boiled` for the two hundred tiles that were not.
 */
export function isWasteland(id: Biome): boolean {
  return id >= Biome.Glass && id <= Biome.Stagnant;
}

export interface BiomeDef {
  readonly id: Biome;
  readonly code: string;
  readonly name: string;
  readonly ramp: Ramp;
  /** Ground units cannot enter. Hovercraft ignore `waterOnly` blockers. */
  readonly blocksGround: boolean;
  readonly isWater: boolean;
  /** Movement multiplier for ground units. */
  readonly speedFactor: number;
  /** Chance a tile spawns scatter props (trees, rocks). */
  readonly propDensity: number;
  /** Buildings may be placed here. */
  readonly buildable: boolean;
}

export const BIOMES: readonly BiomeDef[] = [
  { id: Biome.Water,    code: 'w', name: 'Water',    ramp: Ramps.water,    blocksGround: true,  isWater: true,  speedFactor: 0,    propDensity: 0,    buildable: false },
  { id: Biome.Sand,     code: 's', name: 'Sand',     ramp: Ramps.sand,     blocksGround: false, isWater: false, speedFactor: 0.88, propDensity: 0.03, buildable: true },
  { id: Biome.Grass,    code: 'g', name: 'Grass',    ramp: Ramps.grass,    blocksGround: false, isWater: false, speedFactor: 1.0,  propDensity: 0.07, buildable: true },
  { id: Biome.Plains,   code: 'p', name: 'Plains',   ramp: Ramps.plains,   blocksGround: false, isWater: false, speedFactor: 1.05, propDensity: 0.04, buildable: true },
  { id: Biome.Forest,   code: 'f', name: 'Forest',   ramp: Ramps.foliage,  blocksGround: false, isWater: false, speedFactor: 0.7,  propDensity: 0.55, buildable: true },
  { id: Biome.Mud,      code: 'u', name: 'Mud',      ramp: Ramps.mud,      blocksGround: false, isWater: false, speedFactor: 0.62, propDensity: 0.02, buildable: true },
  { id: Biome.Rock,     code: 'r', name: 'Badlands', ramp: Ramps.rock,     blocksGround: false, isWater: false, speedFactor: 0.82, propDensity: 0.22, buildable: true },
  { id: Biome.Mountain, code: 'm', name: 'Mountain', ramp: Ramps.mountain, blocksGround: true,  isWater: false, speedFactor: 0,    propDensity: 0.3,  buildable: false },
  // Final-state ground. Every property below is deliberately neutral: the
  // apocalypse leaves a picture, not a rule. See `WorldEnd`.
  { id: Biome.Glass,    code: 'G', name: 'Glass',    ramp: Ramps.glass,    blocksGround: false, isWater: false, speedFactor: 1,    propDensity: 0,    buildable: false },
  { id: Biome.Slag,     code: 'L', name: 'Slag',     ramp: Ramps.slag,     blocksGround: false, isWater: false, speedFactor: 1,    propDensity: 0,    buildable: false },
  { id: Biome.Ash,      code: 'A', name: 'Ash',      ramp: Ramps.ash,      blocksGround: false, isWater: false, speedFactor: 1,    propDensity: 0,    buildable: false },
  { id: Biome.Charred,  code: 'C', name: 'Scorch',   ramp: Ramps.charred,  blocksGround: false, isWater: false, speedFactor: 1,    propDensity: 0,    buildable: false },
  { id: Biome.Blight,   code: 'B', name: 'Blight',   ramp: Ramps.blight,   blocksGround: false, isWater: false, speedFactor: 1,    propDensity: 0,    buildable: false },
  // `isWater` is false for both: nothing is left to swim in, nothing may block
  // on them, and a hovercraft rule firing on a dead lake bed would be the
  // apocalypse quietly keeping a mechanic alive.
  { id: Biome.Boiled,   code: 'O', name: 'Boiled',   ramp: Ramps.boiled,   blocksGround: false, isWater: false, speedFactor: 1,    propDensity: 0,    buildable: false },
  { id: Biome.Stagnant, code: 'S', name: 'Stagnant', ramp: Ramps.stagnant, blocksGround: false, isWater: false, speedFactor: 1,    propDensity: 0,    buildable: false },
  { id: Biome.Snow,     code: 'n', name: 'Snow',     ramp: Ramps.snow,     blocksGround: false, isWater: false, speedFactor: 0.86, propDensity: 0.04, buildable: true },
  { id: Biome.Ice,      code: 'i', name: 'Ice',      ramp: Ramps.ice,      blocksGround: false, isWater: false, speedFactor: 1.12, propDensity: 0.01, buildable: false },
  { id: Biome.Rust,     code: 'x', name: 'Rust',     ramp: Ramps.rustSoil, blocksGround: false, isWater: false, speedFactor: 0.9,  propDensity: 0.07, buildable: true },
  { id: Biome.Asphalt,  code: 't', name: 'Asphalt',  ramp: Ramps.asphalt,  blocksGround: false, isWater: false, speedFactor: 1.08, propDensity: 0.01, buildable: true },
  { id: Biome.Ashen,    code: 'h', name: 'Ash Soil', ramp: Ramps.ashen,    blocksGround: false, isWater: false, speedFactor: 0.92, propDensity: 0.04, buildable: true },
  { id: Biome.Swamp,    code: 'q', name: 'Swamp',    ramp: Ramps.swamp,    blocksGround: false, isWater: false, speedFactor: 0.6,  propDensity: 0.12, buildable: false },
  { id: Biome.Steppe,   code: 'e', name: 'Steppe',   ramp: Ramps.steppe,   blocksGround: false, isWater: false, speedFactor: 1.06, propDensity: 0.05, buildable: true },
  { id: Biome.Tundra,   code: 'd', name: 'Tundra',   ramp: Ramps.tundra,   blocksGround: false, isWater: false, speedFactor: 0.95, propDensity: 0.05, buildable: true },
  { id: Biome.Autumn,   code: 'a', name: 'Autumn',   ramp: Ramps.autumn,   blocksGround: false, isWater: false, speedFactor: 0.96, propDensity: 0.1,  buildable: true },
  { id: Biome.Volcanic, code: 'v', name: 'Volcanic', ramp: Ramps.volcanic, blocksGround: false, isWater: false, speedFactor: 0.78, propDensity: 0.05, buildable: false },
  { id: Biome.Moss,     code: 'o', name: 'Moss',     ramp: Ramps.moss,     blocksGround: false, isWater: false, speedFactor: 0.82, propDensity: 0.18, buildable: true },
  { id: Biome.Concrete, code: 'c', name: 'Concrete', ramp: Ramps.concrete, blocksGround: false, isWater: false, speedFactor: 1.0,  propDensity: 0.01, buildable: true },
  { id: Biome.Salt,     code: 'z', name: 'Salt',     ramp: Ramps.salt,     blocksGround: false, isWater: false, speedFactor: 1.02, propDensity: 0.02, buildable: true },
  { id: Biome.Mesa,         code: 'X', name: 'Mesa',          ramp: Ramps.mesa,         blocksGround: true, isWater: false, speedFactor: 0, propDensity: 0.08, buildable: false },
  { id: Biome.ConcreteWall, code: 'T', name: 'Concrete Wall', ramp: Ramps.concreteWall, blocksGround: true, isWater: false, speedFactor: 0, propDensity: 0,    buildable: false },
  { id: Biome.BasaltWall,   code: 'V', name: 'Basalt Wall',   ramp: Ramps.basalt,       blocksGround: true, isWater: false, speedFactor: 0, propDensity: 0.03, buildable: false },
  { id: Biome.IceShelf,     code: 'I', name: 'Ice Shelf',     ramp: Ramps.iceShelf,     blocksGround: true, isWater: false, speedFactor: 0, propDensity: 0.03, buildable: false },
  { id: Biome.CrystalWall,  code: 'K', name: 'Crystal Wall',  ramp: Ramps.crystal,      blocksGround: true, isWater: false, speedFactor: 0, propDensity: 0.03, buildable: false },
  { id: Biome.RootedRise,   code: 'R', name: 'Rooted Rise',   ramp: Ramps.rooted,       blocksGround: true, isWater: false, speedFactor: 0, propDensity: 0.16, buildable: false },
  { id: Biome.ConiferForest, code: 'j', name: 'Conifer Forest', ramp: Ramps.conifer,     blocksGround: false, isWater: false, speedFactor: 0.68, propDensity: 0.52, buildable: true },
  { id: Biome.BirchForest,   code: 'J', name: 'Birch Forest',   ramp: Ramps.birchForest, blocksGround: false, isWater: false, speedFactor: 0.76, propDensity: 0.46, buildable: true },
  { id: Biome.OldGrowth,     code: 'Y', name: 'Old Growth',     ramp: Ramps.oldGrowth,   blocksGround: false, isWater: false, speedFactor: 0.58, propDensity: 0.65, buildable: false },
  { id: Biome.WetForest,     code: 'W', name: 'Wet Forest',     ramp: Ramps.wetForest,   blocksGround: false, isWater: false, speedFactor: 0.52, propDensity: 0.56, buildable: false },
  { id: Biome.Alpine,        code: 'H', name: 'Alpine Meadow',  ramp: Ramps.alpine,      blocksGround: false, isWater: false, speedFactor: 0.84, propDensity: 0.1,  buildable: false },
];

const CODE_TO_BIOME = new Map<string, Biome>(BIOMES.map((b) => [b.code, b.id]));

export function biomeFromCode(code: string): Biome {
  return CODE_TO_BIOME.get(code) ?? Biome.Plains;
}

export function biomeDef(id: Biome): BiomeDef {
  return BIOMES[id];
}

/** Scatter prop kinds placed on top of the terrain layer. */
export const enum PropKind {
  None = 0,
  Pine = 1,
  DeadTree = 2,
  Boulder = 3,
  RockCluster = 4,
  Bush = 5,
  Stump = 6,
  Fir = 7,
  Birch = 8,
  AutumnTree = 9,
  DryGrass = 10,
  Reeds = 11,
  GlowReeds = 12,
  CrystalSpire = 13,
  Cactus = 14,
  BasaltPillar = 15,
  IceBoulder = 16,
  Mushroom = 17,
  Scrap = 18,
  PipeRack = 19,
  FuelTank = 20,
  RelayDish = 21,
  Bunker = 22,
  GeoVent = 23,
  DropshipWreck = 24,
  NeutralTurret = 25,
  CityRuin = 26,
  OverpassPier = 27,
  SnowShrub = 28,
  Flowers = 29,
  Oak = 30,
  Willow = 31,
  Cedar = 32,
  Fern = 33,
  FallenLog = 34,
  Alder = 35,
  Heather = 36,
  LilyPads = 37,

  /*
   * Inhabited-landscape landmarks. These are not capture sites and are never
   * mirrored: they are the small, neutral places that make a generated world
   * feel as though somebody lived there before the armies arrived.
   */
  WoodlandShack = 38,
  FishingCamp = 39,
  RangerCabin = 40,
  HuntingLodge = 41,
  StiltHut = 42,
  Farmstead = 43,
  DesertCamp = 44,
  IceFishingHut = 45,
  MountainShrine = 46,
  ScavengerPost = 47,
}

/** Every non-zero prop id is contiguous, so texture baking can stay data-led. */
export const PROP_KIND_COUNT = 48;

/** The ten probabilistic biome/location buildings, kept contiguous by design. */
export const NATURAL_BUILDING_KINDS: readonly PropKind[] = [
  PropKind.WoodlandShack,
  PropKind.FishingCamp,
  PropKind.RangerCabin,
  PropKind.HuntingLodge,
  PropKind.StiltHut,
  PropKind.Farmstead,
  PropKind.DesertCamp,
  PropKind.IceFishingHut,
  PropKind.MountainShrine,
  PropKind.ScavengerPost,
];

export function isNaturalBuildingProp(prop: PropKind): boolean {
  return prop >= PropKind.WoodlandShack && prop <= PropKind.ScavengerPost;
}

export function isForestBiome(biome: Biome): boolean {
  return biome === Biome.Forest || biome === Biome.ConiferForest
    || biome === Biome.BirchForest || biome === Biome.OldGrowth
    || biome === Biome.WetForest;
}

/** Props that need entity-layer depth sorting rather than terrain baking. */
export function isTallPropKind(prop: PropKind): boolean {
  return prop === PropKind.Pine || prop === PropKind.DeadTree
    || prop === PropKind.Fir || prop === PropKind.Birch
    || prop === PropKind.AutumnTree || prop === PropKind.CrystalSpire
    || prop === PropKind.Cactus || prop === PropKind.BasaltPillar
    || prop === PropKind.IceBoulder || prop === PropKind.PipeRack
    || prop === PropKind.FuelTank || prop === PropKind.RelayDish
    || prop === PropKind.Bunker || prop === PropKind.GeoVent
    || prop === PropKind.DropshipWreck || prop === PropKind.NeutralTurret
    || prop === PropKind.CityRuin || prop === PropKind.OverpassPier
    || prop === PropKind.Oak || prop === PropKind.Willow
    || prop === PropKind.Cedar || prop === PropKind.Alder
    || isNaturalBuildingProp(prop);
}

export function isSoftCoverProp(prop: PropKind): boolean {
  return prop === PropKind.Bush || prop === PropKind.Stump
    || prop === PropKind.DryGrass || prop === PropKind.Reeds
    || prop === PropKind.GlowReeds || prop === PropKind.Mushroom
    || prop === PropKind.SnowShrub || prop === PropKind.Flowers
    || prop === PropKind.Scrap || prop === PropKind.GeoVent
    || prop === PropKind.Fern || prop === PropKind.FallenLog
    || prop === PropKind.Heather || prop === PropKind.LilyPads;
}

export function isDestructibleProp(prop: PropKind): boolean {
  return prop === PropKind.Pine || prop === PropKind.DeadTree
    || prop === PropKind.Fir || prop === PropKind.Birch
    || prop === PropKind.AutumnTree || prop === PropKind.Cactus
    || prop === PropKind.FuelTank || prop === PropKind.NeutralTurret
    || prop === PropKind.Oak || prop === PropKind.Willow
    || prop === PropKind.Cedar || prop === PropKind.Alder;
}

export function isIndestructibleProp(prop: PropKind): boolean {
  return prop === PropKind.Boulder || prop === PropKind.RockCluster
    || prop === PropKind.CrystalSpire || prop === PropKind.BasaltPillar
    || prop === PropKind.IceBoulder || prop === PropKind.PipeRack
    || prop === PropKind.RelayDish || prop === PropKind.Bunker
    || prop === PropKind.DropshipWreck || prop === PropKind.CityRuin
    || prop === PropKind.OverpassPier || isNaturalBuildingProp(prop);
}

/** Ground decals baked into the terrain texture. */
export const enum DecalKind {
  None = 0,
  Crater = 1,
  MudTrack = 2,
  Scorch = 3,
  Rubble = 4,
  /**
   * Ground a capital ship's prime beam has cut through.
   *
   * The variant is *heat*, not noise: 0 is molten, 3 is cold black. A trench
   * cools through the four over about fifteen seconds and then stays for the
   * rest of the match, which is what turns the ship's history into something
   * you can read off the map. See `CapitalMarks`.
   */
  Trench = 5,
  /** Alien growth creeping out from under a ship. Variant is age. */
  Infested = 6,
  /** Ground quarried away by the harvest drill. Variant is depth. */
  Quarry = 7,
}

/** How many variants each decal kind is baked with. */
export const DECAL_VARIANTS: Readonly<Record<number, number>> = {
  [DecalKind.Crater]: 3,
  [DecalKind.MudTrack]: 8,
  [DecalKind.Scorch]: 3,
  [DecalKind.Rubble]: 3,
  [DecalKind.Trench]: 4,
  [DecalKind.Infested]: 3,
  [DecalKind.Quarry]: 3,
};
