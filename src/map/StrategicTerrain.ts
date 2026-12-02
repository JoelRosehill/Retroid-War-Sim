/**
 * Structured procedural battlefield generation.
 *
 * Mirrored Voronoi districts shape a small number of broad landmasses, then
 * explicit lanes, cliffs, ramps and hardpoints carve tactical intent into them.
 * A generation-only high-cost A* remains as a final connectivity guard, never
 * as the primary map designer.
 */
import { clamp } from '../core/MathUtils';
import { RNG, ValueNoise } from '../core/RNG';
import { findGenerationPath } from '../pathfinding/GenerationPath';
import {
  Biome, biomeDef, DecalKind, PropKind,
  isDestructibleProp, isIndestructibleProp,
} from './BiomeTypes';
import type { GameMap } from './GameMap';
import type { BiomePlan } from './MapPlan';
import {
  CoverKind,
  ElevationTier,
  StrategicRouteKind,
  TerrainTransition,
  TERRAIN_PROFILES,
  type StrategicFeatureKind,
  type StrategicSite,
  type TerrainGenerationReport,
  type TerrainProfile,
  type TerrainSymmetry,
} from './StrategicTerrainTypes';

const DOMAIN_NEIGHBOURS: readonly (readonly [number, number])[] = [
  [1, 0], [0, 1], [-1, 0], [0, -1],
];

interface ThemeDefinition {
  readonly label: string;
  readonly open: readonly [Biome, Biome];
  readonly terrace: Biome;
  readonly high: Biome;
  readonly low: Biome;
  readonly props: readonly PropKind[];
  readonly propDensity: number;
  readonly features: readonly StrategicFeatureKind[];
  readonly weights: readonly [number, number, number];
  /** Mirrored pools and drainage scars; zero leaves the region dry. */
  readonly wetness: number;
}

const THEMES: Readonly<Record<TerrainProfile, ThemeDefinition>> = {
  'boreal-taiga': {
    label: 'Boreal Taiga',
    open: [Biome.Tundra, Biome.Snow], terrace: Biome.Moss,
    high: Biome.IceShelf, low: Biome.Ice,
    props: [PropKind.Fir, PropKind.Pine, PropKind.SnowShrub, PropKind.IceBoulder], propDensity: 0.18,
    features: ['comms-relay', 'bunker-network', 'crashed-dropship', 'geothermal-vent'],
    weights: [0.08, 0.34, 0.18],
    wetness: 0.72,
  },
  'rust-canyons': {
    label: 'Rust Canyons',
    open: [Biome.Rust, Biome.Sand], terrace: Biome.Rust,
    high: Biome.Mesa, low: Biome.Mud,
    props: [PropKind.Cactus, PropKind.Boulder, PropKind.DryGrass, PropKind.BasaltPillar], propDensity: 0.12,
    features: ['highway-overpass', 'abandoned-refinery', 'bunker-network', 'automated-turret', 'crashed-dropship'],
    weights: [0.02, 0.34, 0.34],
    wetness: 0.08,
  },
  'urban-sprawl': {
    label: 'Urban Sprawl',
    open: [Biome.Asphalt, Biome.Concrete], terrace: Biome.Concrete,
    high: Biome.ConcreteWall, low: Biome.Mud,
    props: [PropKind.Scrap, PropKind.DryGrass, PropKind.RockCluster], propDensity: 0.075,
    features: ['city-block-ruins', 'abandoned-refinery', 'comms-relay', 'automated-turret', 'highway-overpass'],
    weights: [0.04, 0.38, 0.24],
    wetness: 0.12,
  },
  'ash-wastes': {
    label: 'Ash Wastes',
    open: [Biome.Ashen, Biome.Volcanic], terrace: Biome.Ashen,
    high: Biome.BasaltWall, low: Biome.Mud,
    props: [PropKind.DeadTree, PropKind.Stump, PropKind.BasaltPillar, PropKind.RockCluster], propDensity: 0.09,
    features: ['bunker-network', 'crashed-dropship', 'automated-turret', 'geothermal-vent', 'comms-relay'],
    weights: [0.12, 0.24, 0.18],
    wetness: 0.04,
  },
  'neon-swamp': {
    label: 'Neon Swamp',
    open: [Biome.Swamp, Biome.Moss], terrace: Biome.Forest,
    high: Biome.RootedRise, low: Biome.Water,
    props: [PropKind.GlowReeds, PropKind.Reeds, PropKind.Mushroom, PropKind.DeadTree, PropKind.Bush], propDensity: 0.22,
    features: ['geothermal-vent', 'bunker-network', 'comms-relay', 'automated-turret'],
    weights: [0.2, 0.3, 0.1],
    wetness: 0.9,
  },
  'crystal-steppes': {
    label: 'Crystal Steppes',
    open: [Biome.Steppe, Biome.Grass], terrace: Biome.Steppe,
    high: Biome.CrystalWall, low: Biome.Sand,
    props: [PropKind.CrystalSpire, PropKind.DryGrass, PropKind.Flowers, PropKind.RockCluster], propDensity: 0.14,
    features: ['comms-relay', 'crashed-dropship', 'automated-turret', 'geothermal-vent'],
    weights: [0.02, 0.28, 0.2],
    wetness: 0.06,
  },
  'temperate-frontier': {
    label: 'Temperate Frontier',
    open: [Biome.Grass, Biome.Moss], terrace: Biome.Forest,
    high: Biome.Mountain, low: Biome.Water,
    props: [PropKind.Pine, PropKind.Birch, PropKind.Bush, PropKind.Flowers, PropKind.Reeds], propDensity: 0.2,
    features: ['comms-relay', 'abandoned-refinery', 'bunker-network', 'crashed-dropship', 'highway-overpass'],
    weights: [0.14, 0.3, 0.16],
    wetness: 0.66,
  },
  'autumn-highlands': {
    label: 'Autumn Highlands',
    open: [Biome.Autumn, Biome.Plains], terrace: Biome.Forest,
    high: Biome.Mountain, low: Biome.Mud,
    props: [PropKind.AutumnTree, PropKind.Birch, PropKind.Bush, PropKind.Mushroom, PropKind.Stump], propDensity: 0.2,
    features: ['comms-relay', 'bunker-network', 'city-block-ruins', 'crashed-dropship'],
    weights: [0.1, 0.32, 0.2],
    wetness: 0.35,
  },
  'volcanic-rift': {
    label: 'Volcanic Rift',
    open: [Biome.Volcanic, Biome.Ashen], terrace: Biome.Volcanic,
    high: Biome.BasaltWall, low: Biome.Mud,
    props: [PropKind.BasaltPillar, PropKind.DeadTree, PropKind.RockCluster, PropKind.Scrap], propDensity: 0.1,
    features: ['geothermal-vent', 'automated-turret', 'abandoned-refinery', 'bunker-network'],
    weights: [0.04, 0.38, 0.3],
    wetness: 0.02,
  },
  'salt-marsh': {
    label: 'Salt Marsh',
    open: [Biome.Salt, Biome.Swamp], terrace: Biome.Steppe,
    high: Biome.Mesa, low: Biome.Water,
    props: [PropKind.Reeds, PropKind.DryGrass, PropKind.Bush, PropKind.Scrap], propDensity: 0.17,
    features: ['comms-relay', 'abandoned-refinery', 'geothermal-vent', 'crashed-dropship', 'automated-turret'],
    weights: [0.25, 0.22, 0.08],
    wetness: 0.84,
  },
};

const SECONDARY: Readonly<Record<TerrainProfile, TerrainProfile>> = {
  'boreal-taiga': 'crystal-steppes',
  'rust-canyons': 'ash-wastes',
  'urban-sprawl': 'ash-wastes',
  'ash-wastes': 'rust-canyons',
  'neon-swamp': 'boreal-taiga',
  'crystal-steppes': 'boreal-taiga',
  'temperate-frontier': 'autumn-highlands',
  'autumn-highlands': 'temperate-frontier',
  'volcanic-rift': 'ash-wastes',
  'salt-marsh': 'neon-swamp',
};

interface District {
  readonly id: number;
  readonly seedX: number;
  readonly seedY: number;
  readonly elevation: ElevationTier;
}

interface BattlefieldLayout {
  readonly centreX: number;
  readonly centreY: number;
  readonly massLeft: number;
  readonly massRight: number;
  readonly massTop: number;
  readonly massBottom: number;
  readonly coreTop: number;
  readonly coreBottom: number;
  readonly coreWidth: number;
  readonly flankWidth: number;
  readonly northTop: number;
  readonly southTop: number;
  readonly spawnLeftX: number;
  readonly spawnRightX: number;
  readonly terraceWidth: number;
  readonly terraceHeight: number;
}

interface GenerationContext {
  readonly seed: number;
  readonly rng: RNG;
  readonly noise: ValueNoise;
  readonly primary: TerrainProfile;
  readonly secondary: TerrainProfile | null;
  readonly theme: ThemeDefinition;
  readonly symmetry: TerrainSymmetry;
  readonly layout: BattlefieldLayout;
  readonly owner: Int16Array;
  readonly districts: readonly District[];
  readonly selectedStructures: StrategicFeatureKind[];
  readonly sites: StrategicSite[];
  readonly rampGroups: number[][];
  route: Int32Array;
  portalCount: number;
  fortifiedEntrances: number;
}

/** Replace the old noise-first procedural branch with a strategic battlefield. */
export function generateStrategicTerrain(
  map: GameMap,
  plan: BiomePlan,
  seed: number,
): TerrainGenerationReport {
  const rng = new RNG(seed ^ 0x74a7c15d);
  const primary = TERRAIN_PROFILES[Math.abs(seed | 0) % TERRAIN_PROFILES.length];
  const secondary = rng.bool(0.2) ? SECONDARY[primary] : null;
  const symmetry: TerrainSymmetry = 'axis-x';
  const topology = buildDistricts(map.size, rng, symmetry);
  const layout = buildBattlefieldLayout(map.size);
  const context: GenerationContext = {
    seed,
    rng,
    noise: new ValueNoise(seed ^ 0x2c1b3c6d),
    primary,
    secondary,
    theme: THEMES[primary],
    symmetry,
    layout,
    owner: topology.owner,
    districts: topology.districts,
    selectedStructures: [],
    sites: [],
    rampGroups: [],
    route: new Int32Array(0),
    portalCount: 0,
    fortifiedEntrances: 0,
  };

  map.terrainProfile = primary;
  map.terrainSymmetry = symmetry;
  map.strictTransitions = true;
  map.strategicSites.length = 0;
  map.district.set(topology.owner);
  map.transition.fill(TerrainTransition.None);
  map.strategicRoute.fill(StrategicRouteKind.None);
  map.centralMass.fill(0);
  map.reservedRoute.fill(0);
  map.prop.fill(PropKind.None);
  map.decal.fill(DecalKind.None);

  paintDistricts(map, context);
  stampRegionalLandforms(map, context);
  context.portalCount = buildCliffsAndPortals(map, context);
  smoothElevationAnomalies(map, context);
  placeBalancedSpawns(map, plan, context);
  map.recomputeAll();

  const initialBreaches = validateAndCarve(map, context);
  chooseAndPlaceStructures(map, context);
  scatterBiomeProps(map, context);
  scatterBattleDamage(map, context);
  map.recomputeAll();
  sealUnmarkedElevationEdges(map, context);
  map.recomputeAll();
  const finalBreaches = validateAndCarve(map, context);
  decorateReservedRoute(map, context);
  map.recomputeAll();

  const validation = validateResult(map, context);
  const report: TerrainGenerationReport = {
    seed,
    primaryBiome: primary,
    secondaryBiome: secondary,
    symmetry,
    districtCount: context.districts.length,
    portalCount: context.portalCount,
    centralMassTiles: countSet(map.centralMass),
    coreLaneWidth: layout.coreWidth,
    flankLaneWidth: layout.flankWidth,
    rampGroupCount: context.rampGroups.length,
    elevationAnomalies: countElevationAnomalies(map)
      + countUndersizedBlockingPropComponents(map),
    fortifiedEntrances: countFortifiedEntrances(map, layout),
    selectedStructures: context.selectedStructures.slice(),
    initialBreaches,
    finalBreaches,
    reservedRouteTiles: countSet(map.reservedRoute),
    surfaceBiomeCount: distinctNonWastelandBiomes(map),
    propKindCount: distinctProps(map),
    neutralLandmarkCount: context.sites.length,
    validation,
  };
  map.generationReport = report;
  map.strategicSites.push(...context.sites);
  map.summary = [
    THEMES[primary].label,
    secondary ? `with ${THEMES[secondary].label}` : null,
    'axis-symmetric three-lane battlefield',
    `${context.districts.length} broad Voronoi districts`,
  ].filter((part): part is string => part !== null).join(' · ');
  return report;
}

function buildDistricts(
  size: number,
  rng: RNG,
  symmetry: TerrainSymmetry,
): { owner: Int16Array; districts: District[] } {
  const domainWidth = symmetry === 'axis-x' ? Math.ceil(size / 2) : size;
  const domainHeight = symmetry === 'point' ? Math.ceil(size / 2) : size;
  const pairCount = clamp(Math.round(size / 20), 5, 9);
  const domainOwner = new Int16Array(domainWidth * domainHeight);
  domainOwner.fill(-1);
  const seeds: { x: number; y: number }[] = [];
  const minSpacing = Math.max(
    8,
    Math.floor(Math.sqrt(domainWidth * domainHeight / pairCount) * 0.62),
  );

  for (let id = 0; id < pairCount; id++) {
    let chosen: { x: number; y: number } | null = null;
    for (let attempt = 0; attempt < 120; attempt++) {
      const candidate = {
        x: rng.int(4, Math.max(4, domainWidth - 5)),
        y: rng.int(4, Math.max(4, domainHeight - 5)),
      };
      if (seeds.every((seed) => Math.hypot(
        seed.x - candidate.x,
        seed.y - candidate.y,
      ) >= minSpacing)) {
        chosen = candidate;
        break;
      }
    }
    chosen ??= {
      x: clamp(Math.round(((id + 0.5) / pairCount) * domainWidth), 1, domainWidth - 2),
      y: clamp(Math.round(((id * 0.618 + 0.3) % 1) * domainHeight), 1, domainHeight - 2),
    };
    seeds.push(chosen);
  }

  const elevatedCount = clamp(Math.round(pairCount / 3), 2, 3);
  const elevatedIds = new Set(seeds
    .map((seed, id) => ({
      id,
      distance: Math.hypot(
        (domainWidth - 1) - seed.x,
        (domainHeight - 1) * 0.5 - seed.y,
      ),
    }))
    .sort((a, b) => a.distance - b.distance)
    .slice(0, elevatedCount)
    .map(({ id }) => id));

  // True nearest-seed Voronoi ownership gives broad, legible surface regions.
  for (let y = 0; y < domainHeight; y++) {
    for (let x = 0; x < domainWidth; x++) {
      let nearest = 0;
      let nearestDistance = Infinity;
      for (let id = 0; id < seeds.length; id++) {
        const dx = x - seeds[id].x;
        const dy = y - seeds[id].y;
        const distance = dx * dx + dy * dy;
        if (distance < nearestDistance) {
          nearest = id;
          nearestDistance = distance;
        }
      }
      domainOwner[y * domainWidth + x] = nearest;
    }
  }

  const owner = new Int16Array(size * size);
  owner.fill(-1);
  const districts = new Array<District>(pairCount * 2);
  for (let id = 0; id < pairCount; id++) {
    const seed = seeds[id];
    const mirror = transformPoint(seed.x, seed.y, size, symmetry);
    districts[id] = {
      id,
      seedX: seed.x,
      seedY: seed.y,
      elevation: elevatedIds.has(id) ? ElevationTier.HighGround : ElevationTier.Ground,
    };
    districts[id + pairCount] = {
      id: id + pairCount,
      seedX: mirror.x,
      seedY: mirror.y,
      elevation: elevatedIds.has(id) ? ElevationTier.HighGround : ElevationTier.Ground,
    };
  }

  for (let y = 0; y < domainHeight; y++) {
    for (let x = 0; x < domainWidth; x++) {
      const baseId = domainOwner[y * domainWidth + x];
      const index = y * size + x;
      const mirror = mirrorIndex(index, size, symmetry);
      owner[index] = baseId;
      owner[mirror] = baseId + pairCount;
    }
  }
  return { owner, districts };
}

function paintDistricts(map: GameMap, context: GenerationContext): void {
  const size = map.size;
  const pairCount = context.districts.length / 2;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const index = map.idx(x, y);
      const district = context.districts[context.owner[index]];
      const districtPair = district.id % pairCount;
      const theme = useSecondary(district.id % pairCount, context)
        ? THEMES[context.secondary as TerrainProfile]
        : context.theme;
      const canonical = canonicalPoint(x, y, size, context.symmetry);
      const region = context.noise.fbm(
        canonical.x * 0.045 + districtPair * 2.7,
        canonical.y * 0.045 + districtPair * 1.9,
        3,
      );
      map.elevation[index] = ElevationTier.Ground;
      map.biome[index] = region < 0.49 ? theme.open[0] : theme.open[1];
      map.variant[index] = symmetricHash(
        canonical.x,
        canonical.y,
        size,
        context.symmetry,
        context.seed ^ 0x5bd1e995,
      ) & 7;
    }
  }
}

/**
 * Give regions hydrology and erosion before tactical routes are cut through
 * them. Pools are broad, mirrored landforms with a one-tile ecotone; they are
 * not individual noisy water pixels. Dry maps use the same pass as old wash
 * beds, which keeps the terrain believable without making every biome wet.
 */
function stampRegionalLandforms(map: GameMap, context: GenerationContext): void {
  const wet = context.theme.wetness;
  const count = clamp(Math.round(2 + wet * 5), 2, 7);
  const half = Math.floor(map.size / 2);

  for (let site = 0; site < count; site++) {
    const cx = context.rng.int(Math.max(7, Math.round(map.size * 0.1)), Math.max(8, half - 7));
    const cy = context.rng.int(7, map.size - 8);
    const rx = context.rng.int(3, Math.max(4, Math.round(4 + wet * 4)));
    const ry = context.rng.int(2, Math.max(3, Math.round(3 + wet * 3)));
    const angle = context.rng.range(-0.65, 0.65);
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);

    for (let dy = -ry - 2; dy <= ry + 2; dy++) {
      for (let dx = -rx - 2; dx <= rx + 2; dx++) {
        const x = cx + dx;
        const y = cy + dy;
        if (!map.inBounds(x, y)) continue;
        const u = (dx * cos - dy * sin) / rx;
        const v = (dx * sin + dy * cos) / ry;
        const rough = (symmetricHash(
          x, y, map.size, context.symmetry, context.seed ^ (site * 0x45d9f3b),
        ) % 100) / 100;
        const distance = u * u + v * v + (rough - 0.5) * 0.24;
        if (distance > 1.28) continue;
        const index = map.idx(x, y);
        const mirror = mirrorIndex(index, map.size, context.symmetry);
        const interior = distance < 0.72;
        const surface = interior ? context.theme.low : context.theme.open[1];
        const lowDef = biomeDef(surface);
        for (const at of index === mirror ? [index] : [index, mirror]) {
          map.biome[at] = surface;
          map.elevation[at] = interior && lowDef.isWater
            ? ElevationTier.Trench : ElevationTier.Ground;
          map.variant[at] = symmetricHash(
            at % map.size, (at / map.size) | 0, map.size,
            context.symmetry, context.seed ^ 0x72f36e21,
          ) & 7;
        }
      }
    }
  }
}

function useSecondary(
  districtId: number,
  context: GenerationContext,
): boolean {
  if (!context.secondary) return false;
  return symmetricHash(
    districtId,
    districtId * 7 + 3,
    context.districts.length,
    'axis-x',
    context.seed ^ 0x41c64e6d,
  ) % 5 === 0;
}

function buildCliffsAndPortals(map: GameMap, context: GenerationContext): number {
  context.rampGroups.length = 0;
  map.transition.fill(TerrainTransition.None);
  map.strategicRoute.fill(StrategicRouteKind.None);
  map.centralMass.fill(0);

  const mass = createCentralMassMask(map, context);
  stampCentralMass(map, mass, context);
  stampStrategicRoutes(map, context);
  stampTerraceHardpoints(map, context);
  stampFortifiedEntrances(map, context);

  context.fortifiedEntrances = 2;
  return context.rampGroups.length;
}

function buildBattlefieldLayout(size: number): BattlefieldLayout {
  const coreWidth = size >= 128 ? 5 : 4;
  const flankWidth = 3;
  const coreTop = Math.floor((size - coreWidth) / 2);
  const coreBottom = coreTop + coreWidth - 1;
  const massLeft = Math.round(size * 0.425);
  const massRight = size - 1 - massLeft;
  const massTop = Math.round(size * 0.29);
  const massBottom = size - 1 - massTop;
  const spawnLeftX = Math.round(size * 0.13);
  return {
    centreX: (size - 1) / 2,
    centreY: Math.floor(size / 2),
    massLeft,
    massRight,
    massTop,
    massBottom,
    coreTop,
    coreBottom,
    coreWidth,
    flankWidth,
    northTop: clamp(massTop - flankWidth - 4, 3, massTop - flankWidth - 1),
    southTop: clamp(massBottom + 5, massBottom + 2, size - flankWidth - 3),
    spawnLeftX,
    spawnRightX: size - 1 - spawnLeftX,
    terraceWidth: clamp(Math.round(size * 0.075), 8, 12),
    terraceHeight: clamp(Math.round(size * 0.055), 7, 10),
  };
}

function createCentralMassMask(
  map: GameMap,
  context: GenerationContext,
): Uint8Array {
  const { size } = map;
  const { layout } = context;
  const mask = new Uint8Array(size * size);
  const half = Math.max(5, (layout.massRight - layout.massLeft) / 2);
  const centre = layout.centreX;
  const height = Math.max(1, layout.massBottom - layout.massTop);

  /*
   * Three overlapping lobes, pinched by low-frequency terrain noise. The old
   * mask was a chamfered rectangle and read as a poured concrete slab in every
   * biome. This stays strategically central without asking nature to draw a
   * perfect box.
   */
  for (let y = layout.massTop - 3; y <= layout.massBottom + 3; y++) {
    if (y < 1 || y >= size - 1) continue;
    const along = (y - layout.massTop) / height;
    const lobe = 0.72 + Math.sin(along * Math.PI * 5 + 0.5) * 0.2;
    const canonicalY = Math.min(y, size - 1 - y);
    const rough = context.noise.fbm(canonicalY * 0.09 + 13, 7.25, 3) - 0.5;
    const width = half * (lobe + rough * 0.65);
    const cap = Math.sin(clamp(along, 0, 1) * Math.PI);
    const usable = Math.max(0, width * Math.max(0.2, cap));
    for (let x = Math.floor(centre - usable - 2); x <= Math.ceil(centre + usable + 2); x++) {
      if (!map.inBounds(x, y)) continue;
      const edgeJitter = (symmetricHash(
        Math.min(x, size - 1 - x), canonicalY, size, context.symmetry,
        context.seed ^ 0x18f4b21d,
      ) % 100) / 100 - 0.5;
      if (Math.abs(x - centre) <= usable + edgeJitter * 1.5) mask[map.idx(x, y)] = 1;
    }
  }
  return smoothBinaryMask(mask, size, 1);
}

function smoothBinaryMask(source: Uint8Array, size: number, passes: number): Uint8Array {
  let current = source;
  for (let pass = 0; pass < passes; pass++) {
    const next = new Uint8Array(current.length);
    for (let y = 1; y < size - 1; y++) {
      for (let x = 1; x < size - 1; x++) {
        let neighbours = 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            neighbours += current[(y + dy) * size + x + dx];
          }
        }
        const index = y * size + x;
        next[index] = current[index]
          ? (neighbours >= 3 ? 1 : 0)
          : (neighbours >= 6 ? 1 : 0);
      }
    }
    current = next;
  }
  return current;
}

function stampCentralMass(map: GameMap, mask: Uint8Array, context: GenerationContext): void {
  for (let index = 0; index < mask.length; index++) {
    if (!mask[index]) continue;
    map.centralMass[index] = 1;
    map.elevation[index] = ElevationTier.HighGround;
    map.biome[index] = context.theme.high;
    map.transition[index] = TerrainTransition.None;
    map.prop[index] = PropKind.None;
    map.decal[index] = DecalKind.None;
  }
}

function stampStrategicRoutes(map: GameMap, context: GenerationContext): void {
  const layout = context.layout;
  const lastFlankRow = layout.flankWidth - 1;

  stampRouteRectangle(
    map, 2, layout.northTop, map.size - 3, layout.northTop + lastFlankRow,
    StrategicRouteKind.NorthFlank, context,
  );
  stampRouteRectangle(
    map, layout.spawnLeftX - 1, layout.northTop,
    layout.spawnLeftX + 1, layout.coreTop - 1,
    StrategicRouteKind.NorthFlank, context,
  );
  stampRouteRectangle(
    map, layout.spawnRightX - 1, layout.northTop,
    layout.spawnRightX + 1, layout.coreTop - 1,
    StrategicRouteKind.NorthFlank, context,
  );

  stampRouteRectangle(
    map, 2, layout.southTop, map.size - 3, layout.southTop + lastFlankRow,
    StrategicRouteKind.SouthFlank, context,
  );
  stampRouteRectangle(
    map, layout.spawnLeftX - 1, layout.coreBottom + 1,
    layout.spawnLeftX + 1, layout.southTop + lastFlankRow,
    StrategicRouteKind.SouthFlank, context,
  );
  stampRouteRectangle(
    map, layout.spawnRightX - 1, layout.coreBottom + 1,
    layout.spawnRightX + 1, layout.southTop + lastFlankRow,
    StrategicRouteKind.SouthFlank, context,
  );

  // Stamp the core last so its uninterrupted width remains authoritative.
  stampRouteRectangle(
    map, 2, layout.coreTop, map.size - 3, layout.coreBottom,
    StrategicRouteKind.Core, context,
  );
}

function stampRouteRectangle(
  map: GameMap,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  route: StrategicRouteKind,
  context: GenerationContext,
): void {
  for (let y = Math.max(1, y0); y <= Math.min(map.size - 2, y1); y++) {
    for (let x = Math.max(1, x0); x <= Math.min(map.size - 2, x1); x++) {
      const index = map.idx(x, y);
      const canonical = canonicalPoint(x, y, map.size, context.symmetry);
      map.centralMass[index] = 0;
      map.strategicRoute[index] = route;
      map.reservedRoute[index] = 1;
      map.elevation[index] = ElevationTier.Ground;
      map.biome[index] = context.theme.open[0];
      map.variant[index] = symmetricHash(
        Math.floor(canonical.x / 7) * 7,
        Math.floor(canonical.y / 7) * 7,
        map.size,
        context.symmetry,
        context.seed,
      ) & 3;
      map.transition[index] = TerrainTransition.None;
      map.prop[index] = PropKind.None;
      map.decal[index] = DecalKind.None;
    }
  }
}

function stampTerraceHardpoints(map: GameMap, context: GenerationContext): void {
  const layout = context.layout;
  const leftX = layout.massLeft - layout.terraceWidth - 4;
  const rightX = layout.massRight + 5;
  const topY = layout.coreTop - layout.terraceHeight - 4;
  const bottomY = layout.coreBottom + 4;

  stampTerrace(map, leftX, topY, 'left', context);
  stampTerrace(map, leftX, bottomY, 'left', context);
  stampTerrace(map, rightX, topY, 'right', context);
  stampTerrace(map, rightX, bottomY, 'right', context);
}

function stampTerrace(
  map: GameMap,
  x0: number,
  y0: number,
  entrySide: 'left' | 'right',
  context: GenerationContext,
): void {
  const x1 = x0 + context.layout.terraceWidth - 1;
  const y1 = y0 + context.layout.terraceHeight - 1;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      if (!map.inBounds(x, y)) continue;
      const index = map.idx(x, y);
      const wall = x - x0 < 2 || x1 - x < 2
        || y - y0 < 2 || y1 - y < 2;
      map.centralMass[index] = 0;
      map.strategicRoute[index] = StrategicRouteKind.None;
      map.elevation[index] = ElevationTier.Terrace;
      map.biome[index] = wall ? context.theme.high : context.theme.terrace;
      map.transition[index] = TerrainTransition.None;
      map.prop[index] = PropKind.None;
      map.decal[index] = DecalKind.None;
    }
  }

  const highX = entrySide === 'left' ? x0 : x1;
  const lowX = entrySide === 'left' ? x0 - 1 : x1 + 1;
  const centreY = Math.floor((y0 + y1) / 2);
  const group: number[] = [];
  for (let offset = -1; offset <= 1; offset++) {
    const y = centreY + offset;
    const high = map.idx(highX, y);
    const low = map.idx(lowX, y);
    map.biome[high] = context.theme.terrace;
    const innerX = entrySide === 'left' ? highX + 1 : highX - 1;
    const inner = map.idx(innerX, y);
    map.biome[inner] = context.theme.terrace;
    map.transition[inner] = TerrainTransition.None;
    map.prop[inner] = PropKind.None;
    map.decal[inner] = DecalKind.None;
    map.reservedRoute[inner] = 1;
    map.reservedRoute[high] = 1;
    map.transition[high] = TerrainTransition.Ramp;
    map.elevation[low] = ElevationTier.Ground;
    map.biome[low] = context.theme.open[0];
    map.transition[low] = TerrainTransition.Ramp;
    map.reservedRoute[low] = 1;
    map.prop[low] = PropKind.None;
    map.decal[low] = DecalKind.None;
    group.push(high, low);
  }
  context.rampGroups.push(group);
}

function stampFortifiedEntrances(map: GameMap, context: GenerationContext): void {
  const layout = context.layout;
  for (const x of [layout.massLeft - 2, layout.massRight + 1]) {
    stampHardCoverBlock(map, x, layout.coreTop - 2, context);
    stampHardCoverBlock(map, x, layout.coreBottom + 1, context);
  }
}

function stampHardCoverBlock(
  map: GameMap,
  x0: number,
  y0: number,
  context: GenerationContext,
): void {
  for (let y = y0; y < y0 + 2; y++) {
    for (let x = x0; x < x0 + 2; x++) {
      const index = map.idx(x, y);
      map.centralMass[index] = 0;
      map.strategicRoute[index] = StrategicRouteKind.None;
      map.elevation[index] = ElevationTier.Ground;
      map.biome[index] = context.theme.open[0];
      map.transition[index] = TerrainTransition.None;
      map.prop[index] = hardCoverFor(context.primary);
      map.propVariant[index] = symmetricHash(
        x, y, map.size, context.symmetry, context.seed ^ 0x27d4eb2d,
      ) % 3;
      map.decal[index] = DecalKind.None;
    }
  }
}

function placeBalancedSpawns(map: GameMap, plan: BiomePlan, context: GenerationContext): void {
  void plan;
  const { spawnLeftX, spawnRightX, centreY } = context.layout;
  map.spawns = [
    { gx: spawnLeftX, gy: centreY },
    { gx: spawnRightX, gy: centreY },
  ];
  clearSpawnPad(map, spawnLeftX, centreY, context);
  clearSpawnPad(map, spawnRightX, centreY, context);
}

function clearSpawnPad(map: GameMap, cx: number, cy: number, context: GenerationContext): void {
  for (let dy = -6; dy <= 6; dy++) {
    for (let dx = -6; dx <= 6; dx++) {
      if (dx * dx + dy * dy > 42) continue;
      const x = cx + dx;
      const y = cy + dy;
      if (!map.inBounds(x, y)) continue;
      const index = map.idx(x, y);
      map.biome[index] = context.theme.open[0];
      map.elevation[index] = ElevationTier.Ground;
      map.transition[index] = TerrainTransition.None;
      map.prop[index] = PropKind.None;
      map.decal[index] = DecalKind.None;
      map.reservedRoute[index] = 1;
    }
  }
}

function validateAndCarve(map: GameMap, context: GenerationContext): number {
  if (map.spawns.length < 2) return 0;
  map.recomputeAll();
  const [start, goal] = map.spawns;
  const startIndex = map.idx(start.gx, start.gy);
  const goalIndex = map.idx(goal.gx, goal.gy);
  const wallCost = Math.max(100_000, map.size * map.size * 4 + 1);
  const result = findGenerationPath(
    map.size,
    startIndex,
    goalIndex,
    (from, to) => ordinaryStep(map, from, to)
      ? (map.biome[to] === Biome.Mud ? 2 : 1)
      : wallCost,
  );
  if (!result.found) return 0;

  let breaches = 0;
  for (let i = 0; i < result.path.length; i++) {
    const index = result.path[i];
    reserveAround(map, index, context.symmetry, 2);
    if (i === 0 || ordinaryStep(map, result.path[i - 1], index)) continue;
    carveBreach(map, result.path[i - 1], index, context);
    breaches++;
  }
  context.route = result.path;
  if (breaches > 0) map.recomputeAll();
  return breaches;
}

/**
 * Any passable tier edge not chosen as a portal becomes a cliff. Reserved
 * route edges are the sole exception: they are graded and marked as ramps.
 */
function sealUnmarkedElevationEdges(map: GameMap, context: GenerationContext): void {
  const size = map.size;
  for (let pass = 0; pass < 2; pass++) {
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const from = map.idx(x, y);
        for (const [dx, dy] of [[1, 0], [0, 1]] as const) {
          const nx = x + dx;
          const ny = y + dy;
          if (!map.inBounds(nx, ny)) continue;
          const to = map.idx(nx, ny);
          if (map.blocked[from] || map.blocked[to]) continue;
          const difference = Math.abs(map.elevation[from] - map.elevation[to]);
          if (difference === 0 || (difference === 1 && map.hasTransitionBetweenIndices(from, to))) continue;

          const high = map.elevation[from] > map.elevation[to] ? from : to;
          const low = high === from ? to : from;
          if (map.reservedRoute[from] || map.reservedRoute[to]) {
            if (difference > 1) {
              map.elevation[high] = (map.elevation[low] + 1) as ElevationTier;
              map.biome[high] = surfaceForIndex(context.theme, map.elevation[high]);
            }
            map.transition[high] = TerrainTransition.Ramp;
            map.transition[low] = TerrainTransition.Ramp;
            map.prop[high] = PropKind.None;
          } else {
            map.biome[high] = context.theme.high;
            map.transition[high] = TerrainTransition.None;
            map.prop[high] = PropKind.None;
          }
          mirrorTileState(map, high, context.symmetry);
          mirrorTileState(map, low, context.symmetry);
        }
      }
    }
    map.recomputeAll();
  }
}

function ordinaryStep(map: GameMap, from: number, to: number): boolean {
  if (map.blocked[to]) return false;
  return map.canTraverseElevationByIndex(from, to);
}

function carveBreach(
  map: GameMap,
  from: number,
  to: number,
  context: GenerationContext,
): void {
  const oldCover = map.cover[to] as CoverKind;
  const fromElevation = map.elevation[from];
  const oldElevation = map.elevation[to];
  let nextElevation = oldElevation;
  if (nextElevation === ElevationTier.Trench) nextElevation = ElevationTier.Ground;
  if (Math.abs(nextElevation - fromElevation) > 1) {
    nextElevation = (fromElevation + Math.sign(nextElevation - fromElevation)) as ElevationTier;
  }

  map.elevation[to] = nextElevation;
  map.biome[to] = nextElevation === ElevationTier.Ground
    ? context.theme.open[0]
    : surfaceForIndex(context.theme, nextElevation);
  map.prop[to] = PropKind.None;
  if (oldCover === CoverKind.HardDestructible) {
    map.decal[to] = DecalKind.Rubble;
    map.decalVariant[to] = symmetricHash(to % map.size, (to / map.size) | 0, map.size, context.symmetry, context.seed) % 3;
  }
  map.transition[to] = nextElevation === fromElevation
    ? TerrainTransition.Gate
    : TerrainTransition.Ramp;
  if (nextElevation !== fromElevation) map.transition[from] = TerrainTransition.Ramp;

  if (Math.abs(oldElevation - fromElevation) > 1) {
    gradeValleyNeighbours(map, to, nextElevation, context);
  }
  mirrorTileState(map, from, context.symmetry);
  mirrorTileState(map, to, context.symmetry);
}

function gradeValleyNeighbours(
  map: GameMap,
  centre: number,
  level: number,
  context: GenerationContext,
): void {
  const x = centre % map.size;
  const y = (centre / map.size) | 0;
  for (const [dx, dy] of DOMAIN_NEIGHBOURS) {
    const nx = x + dx;
    const ny = y + dy;
    if (!map.inBounds(nx, ny)) continue;
    const index = map.idx(nx, ny);
    if (Math.abs(map.elevation[index] - level) <= 1) continue;
    map.elevation[index] = (level + Math.sign(map.elevation[index] - level)) as ElevationTier;
    map.biome[index] = surfaceForIndex(context.theme, map.elevation[index]);
    map.prop[index] = PropKind.None;
    map.transition[index] = TerrainTransition.Ramp;
    mirrorTileState(map, index, context.symmetry);
  }
}

function smoothElevationAnomalies(map: GameMap, context: GenerationContext): void {
  for (let pass = 0; pass < 2; pass++) {
    const repairs = findSingleTileElevationRepairs(map);
    if (repairs.length === 0) break;
    for (const { index, level } of repairs) {
      setSmoothedElevation(map, index, level, context);
    }
  }
  for (const index of findUndersizedElevationComponents(map)) {
    setSmoothedElevation(map, index, ElevationTier.Ground, context);
  }
}

function countElevationAnomalies(map: GameMap): number {
  const indices = new Set<number>();
  for (const repair of findSingleTileElevationRepairs(map)) indices.add(repair.index);
  for (const index of findUndersizedElevationComponents(map)) indices.add(index);
  return indices.size;
}

function findSingleTileElevationRepairs(
  map: GameMap,
): { index: number; level: ElevationTier }[] {
  const repairs: { index: number; level: ElevationTier }[] = [];
  for (let y = 1; y < map.size - 1; y++) {
    for (let x = 1; x < map.size - 1; x++) {
      const index = map.idx(x, y);
      const level = map.elevation[index] as ElevationTier;
      const replacement = map.elevation[index - 1] as ElevationTier;
      if (replacement === level) continue;
      if (map.elevation[index + 1] === replacement
        && map.elevation[index - map.size] === replacement
        && map.elevation[index + map.size] === replacement) {
        repairs.push({ index, level: replacement });
      }
    }
  }
  return repairs;
}

function setSmoothedElevation(
  map: GameMap,
  index: number,
  level: ElevationTier,
  context: GenerationContext,
): void {
  map.elevation[index] = level;
  map.transition[index] = TerrainTransition.None;
  map.prop[index] = PropKind.None;
  if (level === ElevationTier.HighGround) {
    map.centralMass[index] = 1;
    map.biome[index] = context.theme.high;
  } else {
    map.centralMass[index] = 0;
    map.biome[index] = surfaceForIndex(context.theme, level);
  }
}

function findUndersizedElevationComponents(map: GameMap): number[] {
  const visited = new Uint8Array(map.size * map.size);
  const anomalies: number[] = [];
  for (let start = 0; start < visited.length; start++) {
    if (visited[start] || map.elevation[start] === ElevationTier.Ground) continue;
    const level = map.elevation[start];
    const queue = [start];
    const component: number[] = [];
    visited[start] = 1;
    for (let head = 0; head < queue.length; head++) {
      const index = queue[head];
      component.push(index);
      const x = index % map.size;
      const y = (index / map.size) | 0;
      for (const [dx, dy] of DOMAIN_NEIGHBOURS) {
        const nx = x + dx;
        const ny = y + dy;
        if (!map.inBounds(nx, ny)) continue;
        const next = map.idx(nx, ny);
        if (visited[next] || map.elevation[next] !== level) continue;
        visited[next] = 1;
        queue.push(next);
      }
    }

    const containsTwoByTwo = component.some((index) => {
      const x = index % map.size;
      const y = (index / map.size) | 0;
      if (x >= map.size - 1 || y >= map.size - 1) return false;
      return map.elevation[index + 1] === level
        && map.elevation[index + map.size] === level
        && map.elevation[index + map.size + 1] === level;
    });
    if (!containsTwoByTwo) anomalies.push(...component);
  }
  return anomalies;
}

function countUndersizedBlockingPropComponents(map: GameMap): number {
  const visited = new Uint8Array(map.size * map.size);
  let anomalies = 0;
  for (let start = 0; start < visited.length; start++) {
    if (visited[start] || !isBlockingProp(map.prop[start] as PropKind)) continue;
    const queue = [start];
    const component: number[] = [];
    visited[start] = 1;
    for (let head = 0; head < queue.length; head++) {
      const index = queue[head];
      component.push(index);
      const x = index % map.size;
      const y = (index / map.size) | 0;
      for (const [dx, dy] of DOMAIN_NEIGHBOURS) {
        const nx = x + dx;
        const ny = y + dy;
        if (!map.inBounds(nx, ny)) continue;
        const next = map.idx(nx, ny);
        if (visited[next] || !isBlockingProp(map.prop[next] as PropKind)) continue;
        visited[next] = 1;
        queue.push(next);
      }
    }
    const xs = component.map((index) => index % map.size);
    const ys = component.map((index) => (index / map.size) | 0);
    const coherentGrove = component.length >= 3
      && Math.max(...xs) > Math.min(...xs)
      && Math.max(...ys) > Math.min(...ys);
    const landmark = component.some((index) => isLandmarkProp(map.prop[index] as PropKind));
    if (!coherentGrove && !landmark) anomalies += component.length;
  }
  return anomalies;
}

function countFortifiedEntrances(map: GameMap, layout: BattlefieldLayout): number {
  let fortified = 0;
  for (const x of [layout.massLeft - 2, layout.massRight + 1]) {
    const top = hardCoverBlockPresent(map, x, layout.coreTop - 2);
    const bottom = hardCoverBlockPresent(map, x, layout.coreBottom + 1);
    if (top && bottom) fortified++;
  }
  return fortified;
}

function hardCoverBlockPresent(map: GameMap, x0: number, y0: number): boolean {
  for (let y = y0; y < y0 + 2; y++) {
    for (let x = x0; x < x0 + 2; x++) {
      const index = map.idx(x, y);
      if (!isBlockingProp(map.prop[index] as PropKind)
        || map.cover[index] === CoverKind.None) return false;
    }
  }
  return true;
}

function chooseAndPlaceStructures(map: GameMap, context: GenerationContext): void {
  const wanted = context.rng.int(2, 4);
  const candidates = context.rng.shuffle(context.theme.features.slice());
  for (const kind of candidates) {
    if (context.selectedStructures.length >= wanted) break;
    if (kind === 'crashed-dropship' && context.selectedStructures.includes('highway-overpass')) continue;
    if (kind === 'highway-overpass' && context.selectedStructures.includes('crashed-dropship')) continue;
    context.selectedStructures.push(kind);
  }
  while (context.selectedStructures.length < 2) {
    if (!context.selectedStructures.includes('comms-relay')) context.selectedStructures.push('comms-relay');
    else context.selectedStructures.push('geothermal-vent');
  }

  for (let id = 0; id < context.selectedStructures.length; id++) {
    const kind = context.selectedStructures[id];
    const ideal = independentFeaturePoint(map.size, id, context.selectedStructures.length, context.symmetry);
    const site = findFeatureSite(map, ideal.x, ideal.y, context);
    const mirror = transformPoint(site.x, site.y, map.size, context.symmetry);
    stampFeature(map, kind, site.x, site.y, context);
    stampFeature(map, kind, mirror.x, mirror.y, context);
    context.sites.push({ id, kind, gx: site.x, gy: site.y, mirrored: false });
    if (site.x !== mirror.x || site.y !== mirror.y) {
      context.sites.push({ id, kind, gx: mirror.x, gy: mirror.y, mirrored: true });
    }
  }
}

function independentFeaturePoint(
  size: number,
  index: number,
  count: number,
  symmetry: TerrainSymmetry,
): { x: number; y: number } {
  const along = (index + 1) / (count + 1);
  if (symmetry === 'axis-x') {
    return { x: Math.round(size * 0.38), y: Math.round(size * (0.18 + along * 0.64)) };
  }
  return { x: Math.round(size * (0.2 + along * 0.6)), y: Math.round(size * 0.38) };
}

function findFeatureSite(
  map: GameMap,
  ox: number,
  oy: number,
  context: GenerationContext,
): { x: number; y: number } {
  for (let radius = 0; radius <= Math.floor(map.size * 0.18); radius++) {
    for (let dy = -radius; dy <= radius; dy++) {
      for (let dx = -radius; dx <= radius; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== radius) continue;
        const x = ox + dx;
        const y = oy + dy;
        if (x < 5 || y < 5 || x >= map.size - 5 || y >= map.size - 5) continue;
        if (!isIndependentPoint(x, y, map.size, context.symmetry)) continue;
        if (!featureSiteClear(map, x, y, context)) continue;
        return { x, y };
      }
    }
  }
  for (let y = 5; y < map.size - 5; y++) {
    for (let x = 5; x < Math.ceil(map.size / 2); x++) {
      if (featureSiteClear(map, x, y, context)) return { x, y };
    }
  }
  throw new Error('Unable to place a strategic feature outside protected topology');
}

function featureSiteClear(
  map: GameMap, x: number, y: number, context: GenerationContext,
): boolean {
  return featureFootprintClear(map, x, y, 4)
    && (context.symmetry !== 'axis-x' || x <= Math.floor(map.size / 2) - 6)
    && map.spawns.every((spawn) => Math.hypot(spawn.gx - x, spawn.gy - y) >= 15)
    && context.sites.every((site) => Math.hypot(site.gx - x, site.gy - y) >= 12);
}

function featureFootprintClear(
  map: GameMap,
  cx: number,
  cy: number,
  radius: number,
): boolean {
  for (let dy = -radius; dy <= radius; dy++) {
    for (let dx = -radius; dx <= radius; dx++) {
      if (!map.inBounds(cx + dx, cy + dy)) return false;
      const index = map.idx(cx + dx, cy + dy);
      if (map.reservedRoute[index]
        || map.centralMass[index]
        || map.elevation[index] !== ElevationTier.Ground
        || map.transition[index] !== TerrainTransition.None
        || map.blocked[index]
        || map.prop[index] !== PropKind.None) return false;
    }
  }
  return true;
}

function stampFeature(
  map: GameMap,
  kind: StrategicFeatureKind,
  cx: number,
  cy: number,
  context: GenerationContext,
): void {
  const radius = kind === 'crashed-dropship' ? 3 : 2;
  for (let dy = -radius; dy <= radius; dy++) {
    for (let dx = -radius; dx <= radius; dx++) {
      const x = cx + dx;
      const y = cy + dy;
      if (!map.inBounds(x, y)) continue;
      const index = map.idx(x, y);
      const cornerBlock = Math.abs(dx) >= radius - 1 && Math.abs(dy) >= radius - 1;
      const fixtureX = cx < map.size / 2
        ? dx >= 0 && dx <= 1
        : dx >= -1 && dx <= 0;
      const twoByTwoFixture = fixtureX && dy >= 0 && dy <= 1;
      const cardinalGate = (dx === 0 || dy === 0) && Math.max(Math.abs(dx), Math.abs(dy)) === radius;

      switch (kind) {
        case 'comms-relay':
          map.biome[index] = context.theme.open[0];
          map.elevation[index] = ElevationTier.Ground;
          map.prop[index] = cornerBlock ? PropKind.RockCluster : PropKind.None;
          break;
        case 'highway-overpass':
          map.biome[index] = Biome.Rock;
          map.elevation[index] = Math.abs(dy) <= 1 ? ElevationTier.Terrace : ElevationTier.Ground;
          map.transition[index] = Math.abs(dx) === radius ? TerrainTransition.Ramp : TerrainTransition.Gate;
          map.prop[index] = PropKind.None;
          break;
        case 'abandoned-refinery':
          map.biome[index] = dx * dx + dy * dy <= 2 ? Biome.Mud : context.theme.open[0];
          map.elevation[index] = ElevationTier.Ground;
          map.prop[index] = twoByTwoFixture ? PropKind.Boulder : PropKind.None;
          break;
        case 'bunker-network':
          map.biome[index] = cornerBlock ? context.theme.high : context.theme.low;
          map.elevation[index] = cornerBlock ? ElevationTier.Terrace : ElevationTier.Ground;
          map.transition[index] = cardinalGate ? TerrainTransition.Stairs : TerrainTransition.None;
          map.prop[index] = PropKind.None;
          break;
        case 'geothermal-vent':
          map.biome[index] = Biome.Mud;
          map.elevation[index] = ElevationTier.Ground;
          map.prop[index] = (dx * dx + dy * dy <= 3) ? PropKind.Bush : PropKind.None;
          break;
        case 'crashed-dropship':
          map.biome[index] = cornerBlock ? context.theme.high : context.theme.terrace;
          map.elevation[index] = ElevationTier.Ground;
          map.prop[index] = cornerBlock ? PropKind.Boulder : PropKind.None;
          break;
        case 'automated-turret':
          map.biome[index] = context.theme.open[0];
          map.elevation[index] = ElevationTier.Ground;
          map.prop[index] = twoByTwoFixture ? PropKind.Boulder : PropKind.None;
          break;
        case 'city-block-ruins':
          map.biome[index] = cornerBlock ? context.theme.high : context.theme.low;
          map.elevation[index] = ElevationTier.Ground;
          map.prop[index] = PropKind.None;
          break;
      }
    }
  }

  // The old implementation stopped at the footprint: a comms relay was four
  // generic stones, a refinery was four more generic stones, and the metadata
  // was the only place their identity existed. Plant one large, authored,
  // neutral landmark in the cleared centre so the site can be read by eye.
  const centre = map.idx(cx, cy);
  map.prop[centre] = landmarkFor(kind);
  map.propVariant[centre] = symmetricHash(
    cx, cy, map.size, context.symmetry, context.seed ^ 0x51ed270b,
  ) % 3;
  if (kind === 'abandoned-refinery' && map.inBounds(cx, cy - 1)) {
    const rack = map.idx(cx, cy - 1);
    map.prop[rack] = PropKind.PipeRack;
    map.propVariant[rack] = map.propVariant[centre];
  }
}

function landmarkFor(kind: StrategicFeatureKind): PropKind {
  switch (kind) {
    case 'comms-relay': return PropKind.RelayDish;
    case 'highway-overpass': return PropKind.OverpassPier;
    case 'abandoned-refinery': return PropKind.FuelTank;
    case 'bunker-network': return PropKind.Bunker;
    case 'geothermal-vent': return PropKind.GeoVent;
    case 'crashed-dropship': return PropKind.DropshipWreck;
    case 'automated-turret': return PropKind.NeutralTurret;
    case 'city-block-ruins': return PropKind.CityRuin;
  }
}

function scatterBiomeProps(map: GameMap, context: GenerationContext): void {
  const size = map.size;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (!isIndependentPoint(x, y, size, context.symmetry)) continue;
      const index = map.idx(x, y);
      const mirror = mirrorIndex(index, size, context.symmetry);
      if (map.reservedRoute[index] || map.reservedRoute[mirror]) continue;
      if (map.transition[index] !== TerrainTransition.None
        || map.transition[mirror] !== TerrainTransition.None) continue;
      if (map.prop[index] !== PropKind.None || map.prop[mirror] !== PropKind.None) continue;
      if (biomeDef(map.biome[index] as Biome).blocksGround) continue;
      if (nearStrategicSite(x, y, context.sites, 5)) continue;
      const clump = context.noise.fbm(x * 0.13 + 9, y * 0.13 + 27, 2);
      if (clump < 0.48 || !context.rng.bool(context.theme.propDensity * (0.45 + clump))) continue;
      const prop = context.rng.pick(context.theme.props);
      const variant = context.rng.int(0, 2);
      if (isBlockingProp(prop)) {
        if (!propClusterClear(map, x, y, context)) continue;
        stampPropCluster(map, x, y, prop, variant, context.symmetry);
      } else {
        map.prop[index] = prop;
        map.propVariant[index] = variant;
        map.prop[mirror] = prop;
        map.propVariant[mirror] = variant;
      }
    }
  }
}

function isBlockingProp(prop: PropKind): boolean {
  return isDestructibleProp(prop) || isIndestructibleProp(prop);
}

function isLandmarkProp(prop: PropKind): boolean {
  return prop === PropKind.FuelTank || prop === PropKind.PipeRack
    || prop === PropKind.RelayDish || prop === PropKind.Bunker
    || prop === PropKind.GeoVent || prop === PropKind.DropshipWreck
    || prop === PropKind.NeutralTurret || prop === PropKind.CityRuin
    || prop === PropKind.OverpassPier;
}

function hardCoverFor(profile: TerrainProfile): PropKind {
  switch (profile) {
    case 'boreal-taiga': return PropKind.IceBoulder;
    case 'rust-canyons': return PropKind.BasaltPillar;
    case 'urban-sprawl': return PropKind.PipeRack;
    case 'ash-wastes': return PropKind.BasaltPillar;
    case 'neon-swamp': return PropKind.DeadTree;
    case 'crystal-steppes': return PropKind.Boulder;
    case 'temperate-frontier': return PropKind.Pine;
    case 'autumn-highlands': return PropKind.AutumnTree;
    case 'volcanic-rift': return PropKind.BasaltPillar;
    case 'salt-marsh': return PropKind.Boulder;
  }
}

function propClusterClear(
  map: GameMap,
  x0: number,
  y0: number,
  context: GenerationContext,
): boolean {
  for (let dy = 0; dy < 2; dy++) {
    for (let dx = 0; dx < 2; dx++) {
      const x = x0 + dx;
      const y = y0 + dy;
      if (!map.inBounds(x, y) || nearStrategicSite(x, y, context.sites, 5)) return false;
      const index = map.idx(x, y);
      const mirror = mirrorIndex(index, map.size, context.symmetry);
      if (map.reservedRoute[index] || map.reservedRoute[mirror]
        || map.transition[index] !== TerrainTransition.None
        || map.transition[mirror] !== TerrainTransition.None
        || map.elevation[index] !== ElevationTier.Ground
        || map.elevation[mirror] !== ElevationTier.Ground
        || biomeDef(map.biome[index] as Biome).blocksGround
        || biomeDef(map.biome[mirror] as Biome).blocksGround
        || map.prop[index] !== PropKind.None
        || map.prop[mirror] !== PropKind.None) return false;
    }
  }
  return true;
}

function stampPropCluster(
  map: GameMap,
  x0: number,
  y0: number,
  prop: PropKind,
  variant: number,
  symmetry: TerrainSymmetry,
): void {
  const omitted = variant & 3;
  for (let dy = 0; dy < 2; dy++) {
    for (let dx = 0; dx < 2; dx++) {
      if (dy * 2 + dx === omitted) continue;
      const index = map.idx(x0 + dx, y0 + dy);
      const mirror = mirrorIndex(index, map.size, symmetry);
      map.prop[index] = prop;
      map.propVariant[index] = (variant + dx + dy * 2) % 3;
      map.prop[mirror] = prop;
      map.propVariant[mirror] = map.propVariant[index];
    }
  }
}

function scatterBattleDamage(map: GameMap, context: GenerationContext): void {
  const siteCount = context.primary === 'ash-wastes' ? 7 : 3;
  for (let site = 0; site < siteCount; site++) {
    const x = context.rng.int(6, Math.floor(map.size / 2) - 4);
    const y = context.rng.int(6, map.size - 7);
    const radius = context.rng.int(2, 4);
    for (let dy = -radius; dy <= radius; dy++) {
      for (let dx = -radius; dx <= radius; dx++) {
        if (dx * dx + dy * dy > radius * radius || !context.rng.bool(0.42)) continue;
        const tx = x + dx;
        const ty = y + dy;
        if (!map.inBounds(tx, ty)) continue;
        const index = map.idx(tx, ty);
        if (map.reservedRoute[index] || map.prop[index] !== PropKind.None || map.blocked[index]) continue;
        map.decal[index] = DecalKind.Crater;
        map.decalVariant[index] = context.rng.int(0, 2);
        mirrorTileState(map, index, context.symmetry);
      }
    }
  }
}

function decorateReservedRoute(map: GameMap, context: GenerationContext): void {
  const route = context.route;
  for (let at = 1; at < route.length; at++) {
    const index = route[at];
    if (map.blocked[index] || map.biome[index] === Biome.Water) continue;
    const previous = route[at - 1];
    const dx = (index % map.size) - (previous % map.size);
    const dy = ((index / map.size) | 0) - ((previous / map.size) | 0);
    map.decal[index] = DecalKind.MudTrack;
    map.decalVariant[index] = dx !== 0 ? 0 : dy !== 0 ? 1 : 0;
    mirrorTileState(map, index, context.symmetry);
  }
}

function validateResult(
  map: GameMap,
  context: GenerationContext,
): TerrainGenerationReport['validation'] {
  let symmetric = true;
  let tieredElevation = true;
  for (let index = 0; index < map.size * map.size; index++) {
    const mirror = mirrorIndex(index, map.size, context.symmetry);
    if (map.biome[index] !== map.biome[mirror]
      || map.elevation[index] !== map.elevation[mirror]
      || map.transition[index] !== map.transition[mirror]
      || map.prop[index] !== map.prop[mirror]
      || map.propVariant[index] !== map.propVariant[mirror]
      || map.decal[index] !== map.decal[mirror]
      || map.decalVariant[index] !== map.decalVariant[mirror]
      || map.variant[index] !== map.variant[mirror]
      || map.reservedRoute[index] !== map.reservedRoute[mirror]
      || map.strategicRoute[index] !== map.strategicRoute[mirror]
      || map.centralMass[index] !== map.centralMass[mirror]) symmetric = false;
    if (map.elevation[index] < ElevationTier.Trench
      || map.elevation[index] > ElevationTier.HighGround) tieredElevation = false;
    const x = index % map.size;
    const y = (index / map.size) | 0;
    for (const [dx, dy] of [[1, 0], [0, 1]] as const) {
      const nx = x + dx;
      const ny = y + dy;
      if (!map.inBounds(nx, ny)) continue;
      const next = map.idx(nx, ny);
      if (map.blocked[index] || map.blocked[next]) continue;
      const diff = Math.abs(map.elevation[index] - map.elevation[next]);
      if (diff > 1 || (diff === 1 && !map.hasTransitionBetweenIndices(index, next))) {
        tieredElevation = false;
      }
    }
  }

  const connected = map.spawns.length >= 2 && findGenerationPath(
    map.size,
    map.idx(map.spawns[0].gx, map.spawns[0].gy),
    map.idx(map.spawns[1].gx, map.spawns[1].gy),
    (from, to) => ordinaryStep(map, from, to) ? 1 : Infinity,
  ).found;
  const layout = context.layout;
  const coreLaneClear = routeRectangleIsClear(
    map, StrategicRouteKind.Core,
    2, layout.coreTop, map.size - 3, layout.coreBottom,
  );
  const flankRoutesClear = routeRectangleIsClear(
    map, StrategicRouteKind.NorthFlank,
    2, layout.northTop, map.size - 3,
    layout.northTop + layout.flankWidth - 1,
  ) && routeRectangleIsClear(
    map, StrategicRouteKind.SouthFlank,
    2, layout.southTop, map.size - 3,
    layout.southTop + layout.flankWidth - 1,
  ) && routeRectangleIsClear(
    map, StrategicRouteKind.NorthFlank,
    layout.spawnLeftX - 1, layout.northTop,
    layout.spawnLeftX + 1, layout.coreTop - 1,
  ) && routeRectangleIsClear(
    map, StrategicRouteKind.NorthFlank,
    layout.spawnRightX - 1, layout.northTop,
    layout.spawnRightX + 1, layout.coreTop - 1,
  ) && routeRectangleIsClear(
    map, StrategicRouteKind.SouthFlank,
    layout.spawnLeftX - 1, layout.coreBottom + 1,
    layout.spawnLeftX + 1, layout.southTop + layout.flankWidth - 1,
  ) && routeRectangleIsClear(
    map, StrategicRouteKind.SouthFlank,
    layout.spawnRightX - 1, layout.coreBottom + 1,
    layout.spawnRightX + 1, layout.southTop + layout.flankWidth - 1,
  );
  const rampsWide = context.rampGroups.length === 4
    && context.rampGroups.every((group) => rampGroupIsValid(map, group));

  return {
    symmetric,
    connected,
    tieredElevation,
    structuresInRange: context.selectedStructures.length >= 2
      && context.selectedStructures.length <= 4,
    structuredCentralMass: isStructuredCentralMass(map),
    noSingleTileAnomalies: countElevationAnomalies(map) === 0
      && countUndersizedBlockingPropComponents(map) === 0,
    coreLaneClear,
    flankRoutesClear,
    rampsWide,
    entrancesFortified: countFortifiedEntrances(map, context.layout) === 2,
  };
}

function isStructuredCentralMass(map: GameMap): boolean {
  let tiles = 0;
  for (let index = 0; index < map.centralMass.length; index++) {
    if (!map.centralMass[index]) continue;
    tiles++;
    if (map.elevation[index] !== ElevationTier.HighGround
      || !biomeDef(map.biome[index] as Biome).blocksGround
      || !map.blocked[index]) return false;
  }
  return tiles >= Math.floor(map.size * map.size * 0.013);
}

function routeRectangleIsClear(
  map: GameMap,
  kind: StrategicRouteKind,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): boolean {
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      if (!map.inBounds(x, y)) return false;
      const index = map.idx(x, y);
      if (map.strategicRoute[index] !== kind
        || map.blocked[index]
        || map.elevation[index] !== ElevationTier.Ground) return false;
    }
  }
  return true;
}

function rampGroupIsValid(map: GameMap, group: readonly number[]): boolean {
  if (group.length !== 6) return false;
  const highTiles: { x: number; y: number }[] = [];
  for (let at = 0; at < group.length; at += 2) {
    const high = group[at];
    const low = group[at + 1];
    if (map.transition[high] !== TerrainTransition.Ramp
      || map.transition[low] !== TerrainTransition.Ramp
      || map.elevation[high] !== ElevationTier.Terrace
      || map.elevation[low] !== ElevationTier.Ground
      || map.blocked[high] || map.blocked[low]) return false;
    const hx = high % map.size;
    const hy = (high / map.size) | 0;
    const lx = low % map.size;
    const ly = (low / map.size) | 0;
    if (Math.abs(hx - lx) + Math.abs(hy - ly) !== 1) return false;
    highTiles.push({ x: hx, y: hy });
  }
  highTiles.sort((a, b) => a.y - b.y || a.x - b.x);
  return highTiles.every((tile, index) => tile.x === highTiles[0].x
    && tile.y === highTiles[0].y + index);
}

function reserveAround(
  map: GameMap,
  centre: number,
  symmetry: TerrainSymmetry,
  radius: number,
): void {
  const cx = centre % map.size;
  const cy = (centre / map.size) | 0;
  for (let dy = -radius; dy <= radius; dy++) {
    for (let dx = -radius; dx <= radius; dx++) {
      if (Math.abs(dx) + Math.abs(dy) > radius + 1) continue;
      const x = cx + dx;
      const y = cy + dy;
      if (!map.inBounds(x, y)) continue;
      const index = map.idx(x, y);
      map.reservedRoute[index] = 1;
      map.reservedRoute[mirrorIndex(index, map.size, symmetry)] = 1;
    }
  }
}

function mirrorTileState(map: GameMap, index: number, symmetry: TerrainSymmetry): void {
  const mirror = mirrorIndex(index, map.size, symmetry);
  map.biome[mirror] = map.biome[index];
  map.elevation[mirror] = map.elevation[index];
  map.variant[mirror] = map.variant[index];
  map.decal[mirror] = map.decal[index];
  map.decalVariant[mirror] = map.decalVariant[index];
  map.prop[mirror] = map.prop[index];
  map.propVariant[mirror] = map.propVariant[index];
  map.transition[mirror] = map.transition[index];
  map.reservedRoute[mirror] = map.reservedRoute[index];
  map.strategicRoute[mirror] = map.strategicRoute[index];
  map.centralMass[mirror] = map.centralMass[index];
}

function surfaceForIndex(theme: ThemeDefinition, elevation: number): Biome {
  if (elevation <= ElevationTier.Trench) return theme.low;
  if (elevation === ElevationTier.Terrace) return theme.terrace;
  if (elevation >= ElevationTier.HighGround) return theme.high;
  return theme.open[0];
}

function mirrorIndex(index: number, size: number, symmetry: TerrainSymmetry): number {
  const x = index % size;
  const y = (index / size) | 0;
  const point = transformPoint(x, y, size, symmetry);
  return point.y * size + point.x;
}

function transformPoint(
  x: number,
  y: number,
  size: number,
  symmetry: TerrainSymmetry,
): { x: number; y: number } {
  return symmetry === 'axis-x'
    ? { x: size - 1 - x, y }
    : { x: size - 1 - x, y: size - 1 - y };
}

function canonicalPoint(
  x: number,
  y: number,
  size: number,
  symmetry: TerrainSymmetry,
): { x: number; y: number } {
  return isIndependentPoint(x, y, size, symmetry)
    ? { x, y }
    : transformPoint(x, y, size, symmetry);
}

function isIndependentPoint(
  x: number,
  y: number,
  size: number,
  symmetry: TerrainSymmetry,
): boolean {
  return symmetry === 'axis-x' ? x < size / 2 : y < size / 2;
}

function symmetricHash(
  x: number,
  y: number,
  size: number,
  symmetry: TerrainSymmetry,
  seed: number,
): number {
  const point = canonicalPoint(x, y, size, symmetry);
  let value = Math.imul(point.x + 0x9e37, 0x85ebca6b)
    ^ Math.imul(point.y + 0x632b, 0xc2b2ae35)
    ^ seed;
  value ^= value >>> 16;
  value = Math.imul(value, 0x7feb352d);
  value ^= value >>> 15;
  return value >>> 0;
}

function nearStrategicSite(
  x: number,
  y: number,
  sites: readonly StrategicSite[],
  radius: number,
): boolean {
  return sites.some((site) => Math.abs(site.gx - x) <= radius && Math.abs(site.gy - y) <= radius);
}

function countSet(values: Uint8Array): number {
  let count = 0;
  for (const value of values) if (value) count++;
  return count;
}

function distinctNonWastelandBiomes(map: GameMap): number {
  const kinds = new Set<number>();
  for (let i = 0; i < map.biome.length; i++) kinds.add(map.biome[i]);
  return kinds.size;
}

function distinctProps(map: GameMap): number {
  const kinds = new Set<number>();
  for (let i = 0; i < map.prop.length; i++) {
    if (map.prop[i] !== PropKind.None) kinds.add(map.prop[i]);
  }
  return kinds.size;
}
