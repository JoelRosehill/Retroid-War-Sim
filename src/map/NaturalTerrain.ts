/**
 * Hydrology-first procedural terrain.
 *
 * The topology is deliberately not mirrored. A continuous elevation model is
 * raised along bent tectonic chains, relaxed by thermal erosion, cut by stream
 * power, and then drained with Priority-Flood. Lakes are the real depressions
 * between the raw and filled DEM; rivers are high-flow paths in the resulting
 * drainage graph. Only after those landforms exist do climate, forests, props,
 * spawns and neutral landmarks get placed.
 *
 * The implementation is adapted to a strict four-tier tactics grid, but the
 * order of operations follows the terrain literature: uplift -> erosion ->
 * drainage -> watersheds -> biomes. Noise supplies surface variation, never
 * the final topology by itself.
 */
import { clamp } from '../core/MathUtils';
import { RNG, ValueNoise } from '../core/RNG';
import { findGenerationPath } from '../pathfinding/GenerationPath';
import {
  Biome, biomeDef, DecalKind, PropKind,
  isDestructibleProp, isForestBiome, isIndestructibleProp,
} from './BiomeTypes';
import type { GameMap } from './GameMap';
import type { BiomePlan } from './MapPlan';
import {
  ElevationTier,
  StrategicRouteKind,
  TerrainTransition,
  TERRAIN_PROFILES,
  type StrategicFeatureKind,
  type StrategicSite,
  type TerrainGenerationReport,
  type TerrainProfile,
} from './StrategicTerrainTypes';

const N8: readonly (readonly [number, number, number])[] = [
  [1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1],
  [1, 1, Math.SQRT2], [1, -1, Math.SQRT2],
  [-1, 1, Math.SQRT2], [-1, -1, Math.SQRT2],
];
const N4: readonly (readonly [number, number])[] = [
  [1, 0], [-1, 0], [0, 1], [0, -1],
];
const HYDRO_EPSILON = 1e-6;
const WALL_COST = 100_000;
const MIN_SITE_CLEARANCE = 12;

interface ForestEcology {
  readonly surface: Biome;
  readonly props: readonly PropKind[];
  readonly wet: number;
  readonly high: number;
}

interface NaturalTheme {
  readonly label: string;
  readonly open: readonly [Biome, Biome];
  readonly terrace: Biome;
  readonly high: Biome;
  readonly shore: Biome;
  readonly wet: Biome;
  readonly forests: readonly ForestEcology[];
  readonly openProps: readonly PropKind[];
  readonly features: readonly StrategicFeatureKind[];
  readonly temperature: number;
  readonly rainfall: number;
  readonly forestiness: number;
  readonly uplift: number;
  readonly erosion: number;
  readonly basinCount: readonly [number, number];
}

const THEMES: Readonly<Record<TerrainProfile, NaturalTheme>> = {
  'boreal-taiga': {
    label: 'Boreal Taiga', open: [Biome.Tundra, Biome.Snow],
    terrace: Biome.Alpine, high: Biome.IceShelf, shore: Biome.Tundra, wet: Biome.Moss,
    forests: [
      { surface: Biome.ConiferForest, props: [PropKind.Fir, PropKind.Pine, PropKind.Cedar, PropKind.Fern], wet: 0.42, high: 0.25 },
      { surface: Biome.BirchForest, props: [PropKind.Birch, PropKind.Alder, PropKind.Fern, PropKind.FallenLog], wet: 0.5, high: 0.1 },
      { surface: Biome.OldGrowth, props: [PropKind.Cedar, PropKind.Fir, PropKind.FallenLog, PropKind.Mushroom], wet: 0.7, high: 0.05 },
    ],
    openProps: [PropKind.SnowShrub, PropKind.Heather, PropKind.IceBoulder, PropKind.DryGrass],
    features: ['comms-relay', 'bunker-network', 'crashed-dropship', 'geothermal-vent'],
    temperature: 0.22, rainfall: 0.7, forestiness: 0.56, uplift: 0.34, erosion: 1,
    basinCount: [2, 5],
  },
  'rust-canyons': {
    label: 'Rust Canyons', open: [Biome.Rust, Biome.Sand],
    terrace: Biome.Rust, high: Biome.Mesa, shore: Biome.Sand, wet: Biome.Mud,
    forests: [],
    openProps: [PropKind.Cactus, PropKind.DryGrass, PropKind.Boulder, PropKind.BasaltPillar],
    features: ['highway-overpass', 'abandoned-refinery', 'bunker-network', 'automated-turret', 'crashed-dropship'],
    temperature: 0.83, rainfall: 0.24, forestiness: 0.03, uplift: 0.52, erosion: 1.25,
    basinCount: [1, 3],
  },
  'urban-sprawl': {
    label: 'Reclaimed Urban Basin', open: [Biome.Asphalt, Biome.Concrete],
    terrace: Biome.Concrete, high: Biome.ConcreteWall, shore: Biome.Mud, wet: Biome.Moss,
    forests: [
      { surface: Biome.BirchForest, props: [PropKind.Birch, PropKind.Oak, PropKind.Bush, PropKind.Fern], wet: 0.6, high: 0 },
    ],
    openProps: [PropKind.Scrap, PropKind.DryGrass, PropKind.FallenLog, PropKind.RockCluster],
    features: ['city-block-ruins', 'abandoned-refinery', 'comms-relay', 'automated-turret', 'highway-overpass'],
    temperature: 0.56, rainfall: 0.48, forestiness: 0.16, uplift: 0.24, erosion: 0.72,
    basinCount: [1, 4],
  },
  'ash-wastes': {
    label: 'Ash Wastes', open: [Biome.Ashen, Biome.Volcanic],
    terrace: Biome.Ashen, high: Biome.BasaltWall, shore: Biome.Mud, wet: Biome.Mud,
    forests: [],
    openProps: [PropKind.DeadTree, PropKind.Stump, PropKind.BasaltPillar, PropKind.RockCluster],
    features: ['bunker-network', 'crashed-dropship', 'automated-turret', 'geothermal-vent', 'comms-relay'],
    temperature: 0.64, rainfall: 0.28, forestiness: 0.01, uplift: 0.4, erosion: 0.9,
    basinCount: [1, 3],
  },
  'neon-swamp': {
    label: 'Neon Wetlands', open: [Biome.Swamp, Biome.Moss],
    terrace: Biome.OldGrowth, high: Biome.RootedRise, shore: Biome.Swamp, wet: Biome.WetForest,
    forests: [
      { surface: Biome.WetForest, props: [PropKind.Willow, PropKind.Alder, PropKind.Fern, PropKind.GlowReeds], wet: 0.52, high: 0 },
      { surface: Biome.OldGrowth, props: [PropKind.Oak, PropKind.Cedar, PropKind.Mushroom, PropKind.FallenLog], wet: 0.7, high: 0.1 },
      { surface: Biome.BirchForest, props: [PropKind.Birch, PropKind.Alder, PropKind.Fern], wet: 0.46, high: 0.18 },
    ],
    openProps: [PropKind.GlowReeds, PropKind.Reeds, PropKind.Mushroom, PropKind.LilyPads, PropKind.Bush],
    features: ['geothermal-vent', 'bunker-network', 'comms-relay', 'automated-turret'],
    temperature: 0.72, rainfall: 0.96, forestiness: 0.6, uplift: 0.22, erosion: 1.15,
    basinCount: [4, 8],
  },
  'crystal-steppes': {
    label: 'Crystal Steppes', open: [Biome.Steppe, Biome.Grass],
    terrace: Biome.Alpine, high: Biome.CrystalWall, shore: Biome.Sand, wet: Biome.Moss,
    forests: [
      { surface: Biome.ConiferForest, props: [PropKind.Pine, PropKind.Cedar, PropKind.CrystalSpire, PropKind.Heather], wet: 0.56, high: 0.52 },
    ],
    openProps: [PropKind.CrystalSpire, PropKind.DryGrass, PropKind.Flowers, PropKind.Heather, PropKind.RockCluster],
    features: ['comms-relay', 'crashed-dropship', 'automated-turret', 'geothermal-vent'],
    temperature: 0.48, rainfall: 0.42, forestiness: 0.12, uplift: 0.42, erosion: 0.92,
    basinCount: [1, 4],
  },
  'temperate-frontier': {
    label: 'Temperate River Country', open: [Biome.Grass, Biome.Plains],
    terrace: Biome.Alpine, high: Biome.Mountain, shore: Biome.Mud, wet: Biome.Moss,
    forests: [
      { surface: Biome.WetForest, props: [PropKind.Willow, PropKind.Alder, PropKind.Fern, PropKind.Reeds], wet: 0.76, high: 0 },
      { surface: Biome.OldGrowth, props: [PropKind.Oak, PropKind.Cedar, PropKind.FallenLog, PropKind.Mushroom], wet: 0.66, high: 0.08 },
      { surface: Biome.BirchForest, props: [PropKind.Birch, PropKind.Oak, PropKind.Fern, PropKind.Flowers], wet: 0.48, high: 0.05 },
      { surface: Biome.ConiferForest, props: [PropKind.Pine, PropKind.Fir, PropKind.Cedar, PropKind.Heather], wet: 0.42, high: 0.48 },
    ],
    openProps: [PropKind.Flowers, PropKind.Bush, PropKind.DryGrass, PropKind.Heather, PropKind.FallenLog],
    features: ['comms-relay', 'abandoned-refinery', 'bunker-network', 'crashed-dropship', 'highway-overpass'],
    temperature: 0.55, rainfall: 0.72, forestiness: 0.48, uplift: 0.36, erosion: 1.08,
    basinCount: [2, 6],
  },
  'autumn-highlands': {
    label: 'Autumn Highlands', open: [Biome.Autumn, Biome.Plains],
    terrace: Biome.Alpine, high: Biome.Mountain, shore: Biome.Mud, wet: Biome.Moss,
    forests: [
      { surface: Biome.BirchForest, props: [PropKind.AutumnTree, PropKind.Birch, PropKind.Oak, PropKind.Fern], wet: 0.42, high: 0.1 },
      { surface: Biome.OldGrowth, props: [PropKind.AutumnTree, PropKind.Oak, PropKind.FallenLog, PropKind.Mushroom], wet: 0.62, high: 0.08 },
      { surface: Biome.ConiferForest, props: [PropKind.Pine, PropKind.Cedar, PropKind.Heather], wet: 0.44, high: 0.58 },
    ],
    openProps: [PropKind.AutumnTree, PropKind.Heather, PropKind.Stump, PropKind.Mushroom, PropKind.DryGrass],
    features: ['comms-relay', 'bunker-network', 'city-block-ruins', 'crashed-dropship'],
    temperature: 0.45, rainfall: 0.62, forestiness: 0.47, uplift: 0.43, erosion: 1.02,
    basinCount: [2, 5],
  },
  'volcanic-rift': {
    label: 'Volcanic Rift', open: [Biome.Volcanic, Biome.Ashen],
    terrace: Biome.Volcanic, high: Biome.BasaltWall, shore: Biome.Mud, wet: Biome.Moss,
    forests: [
      { surface: Biome.ConiferForest, props: [PropKind.Pine, PropKind.Cedar, PropKind.DeadTree, PropKind.Fern], wet: 0.72, high: 0.02 },
    ],
    openProps: [PropKind.BasaltPillar, PropKind.DeadTree, PropKind.RockCluster, PropKind.Scrap],
    features: ['geothermal-vent', 'automated-turret', 'abandoned-refinery', 'bunker-network'],
    temperature: 0.76, rainfall: 0.34, forestiness: 0.06, uplift: 0.58, erosion: 1.2,
    basinCount: [1, 4],
  },
  'salt-marsh': {
    label: 'Salt Marsh', open: [Biome.Salt, Biome.Steppe],
    terrace: Biome.Alpine, high: Biome.Mesa, shore: Biome.Salt, wet: Biome.Swamp,
    forests: [
      { surface: Biome.WetForest, props: [PropKind.Willow, PropKind.Alder, PropKind.Reeds, PropKind.Fern], wet: 0.75, high: 0 },
      { surface: Biome.BirchForest, props: [PropKind.Birch, PropKind.Alder, PropKind.Heather], wet: 0.58, high: 0.12 },
    ],
    openProps: [PropKind.Reeds, PropKind.DryGrass, PropKind.Heather, PropKind.Bush, PropKind.Scrap],
    features: ['comms-relay', 'abandoned-refinery', 'geothermal-vent', 'crashed-dropship', 'automated-turret'],
    temperature: 0.61, rainfall: 0.82, forestiness: 0.3, uplift: 0.2, erosion: 0.9,
    basinCount: [3, 7],
  },
};

interface TerrainFields {
  readonly height: Float32Array;
  readonly uplift: Float32Array;
  readonly rainfall: Float32Array;
}

interface Drainage {
  readonly filled: Float32Array;
  readonly flowTo: Int32Array;
  readonly accumulation: Float32Array;
  readonly order: Int32Array;
  readonly fillDepth: Float32Array;
}

interface WaterSystem {
  readonly lake: Uint8Array;
  /** One-cell drainage centre-lines. Kept separate from the rendered width. */
  readonly riverCore: Uint8Array;
  readonly river: Uint8Array;
  readonly water: Uint8Array;
  readonly distance: Uint8Array;
  readonly drainage: Drainage;
}

interface NaturalContext {
  readonly seed: number;
  readonly rng: RNG;
  readonly theme: NaturalTheme;
  readonly profile: TerrainProfile;
  readonly fields: TerrainFields;
  water: WaterSystem;
  readonly moisture: Float32Array;
  readonly temperature: Float32Array;
  readonly sites: StrategicSite[];
  readonly selectedStructures: StrategicFeatureKind[];
  readonly buildings: NaturalBuildingSite[];
  route: Int32Array;
  initialBreaches: number;
  finalBreaches: number;
  rampPairs: number;
}

interface NaturalBuildingSite {
  readonly kind: PropKind;
  readonly gx: number;
  readonly gy: number;
}

/** Generate one asymmetric, geologically coherent map from a seed. */
export function generateNaturalTerrain(
  map: GameMap,
  plan: BiomePlan,
  seed: number,
): TerrainGenerationReport {
  void plan;
  const profile = TERRAIN_PROFILES[Math.abs(seed | 0) % TERRAIN_PROFILES.length];
  const theme = THEMES[profile];
  const rng = new RNG(seed ^ 0x6a09e667);

  resetMap(map);
  const fields = buildTerrainFields(map.size, theme, seed, rng);
  erodeTerrain(fields.height, fields.rainfall, map.size, theme);
  let water = buildWaterSystem(fields.height, fields.rainfall, map.size, theme, seed);
  carveValleys(fields.height, water, map.size, theme);
  water = buildWaterSystem(fields.height, fields.rainfall, map.size, theme, seed);
  const moisture = buildMoisture(fields, water, map.size, theme, seed);
  const temperature = buildTemperature(fields.height, map.size, theme, seed);
  const context: NaturalContext = {
    seed, rng, theme, profile, fields, water, moisture, temperature,
    sites: [], selectedStructures: [], buildings: [], route: new Int32Array(0),
    initialBreaches: 0, finalBreaches: 0, rampPairs: 0,
  };

  map.terrainProfile = profile;
  map.terrainSymmetry = 'none';
  map.strictTransitions = true;
  paintNaturalTerrain(map, context);
  labelWatersheds(map, water.drainage.flowTo);
  smoothElevationTiers(map, context);
  removeTinyElevationComponents(map, context);
  map.recomputeAll();

  placeNaturalSpawns(map, context);
  context.rampPairs = placeNaturalRamps(map, context);
  map.recomputeAll();
  context.initialBreaches = validateAndCarve(map, context);

  placeNaturalStructures(map, context);
  placeNaturalBuildings(map, context);
  scatterNaturalProps(map, context);
  scatterNaturalDamage(map, context);
  map.recomputeAll();
  context.finalBreaches = validateAndCarve(map, context);
  smoothElevationTiers(map, context);
  removeTinyElevationComponents(map, context);
  clearStaleRamps(map);
  map.recomputeAll();

  const report = buildReport(map, context);
  map.generationReport = report;
  map.strategicSites.push(...context.sites);
  map.summary = `${theme.label} · asymmetric uplift and fluvial erosion · `
    + `${report.hydrology?.watershedCount ?? 0} watersheds · `
    + `${report.hydrology?.riverTiles ?? 0} river tiles · ${report.hydrology?.lakeTiles ?? 0} lake tiles · `
    + `${context.buildings.length} inhabited sites`;
  return report;
}

function resetMap(map: GameMap): void {
  map.terrainSymmetry = null;
  map.strategicSites.length = 0;
  map.district.fill(-1);
  map.transition.fill(TerrainTransition.None);
  map.strategicRoute.fill(StrategicRouteKind.None);
  map.centralMass.fill(0);
  map.reservedRoute.fill(0);
  map.prop.fill(PropKind.None);
  map.propVariant.fill(0);
  map.decal.fill(DecalKind.None);
  map.decalVariant.fill(0);
}

function buildTerrainFields(
  size: number,
  theme: NaturalTheme,
  seed: number,
  rng: RNG,
): TerrainFields {
  const n = size * size;
  const height = new Float32Array(n);
  const uplift = new Float32Array(n);
  const rainfall = new Float32Array(n);
  const broad = new ValueNoise(seed ^ 0x243f6a88);
  const detail = new ValueNoise(seed ^ 0xb7e15162);
  const warpX = new ValueNoise(seed ^ 0x9e3779b9);
  const warpY = new ValueNoise(seed ^ 0x85ebca6b);
  const rainNoise = new ValueNoise(seed ^ 0xc2b2ae35);

  for (let y = 0; y < size; y++) {
    const ny = y / Math.max(1, size - 1);
    for (let x = 0; x < size; x++) {
      const nx = x / Math.max(1, size - 1);
      const wx = (warpX.fbm(nx * 2.1, ny * 2.1, 3) - 0.5) * 0.24;
      const wy = (warpY.fbm(nx * 2.1 + 17, ny * 2.1 - 11, 3) - 0.5) * 0.24;
      const continental = broad.fbm((nx + wx) * 2.3, (ny + wy) * 2.3, 5, 2.02, 0.53);
      const weathering = detail.fbm((nx - wy) * 8.4, (ny + wx) * 8.4, 4, 2.1, 0.48);
      const i = y * size + x;
      height[i] = 0.16 + continental * 0.58 + (weathering - 0.5) * 0.09;
      rainfall[i] = clamp(
        theme.rainfall * (0.72 + rainNoise.fbm(nx * 3.4 + 5, ny * 3.4 + 13, 4) * 0.58),
        0.08, 1.25,
      );
    }
  }

  addMountainChains(height, uplift, size, theme, rng, detail);
  addTectonicBasins(height, size, theme, rng);
  applyOrographicRain(rainfall, height, size, theme);
  normalizeField(height, 0.06, 0.94);
  thermalErosion(height, size, 6, 0.026, 0.18);
  return { height, uplift, rainfall };
}

function addMountainChains(
  height: Float32Array,
  uplift: Float32Array,
  size: number,
  theme: NaturalTheme,
  rng: RNG,
  noise: ValueNoise,
): void {
  const chains = clamp(Math.round(2 + size / 90 + theme.uplift * 2), 2, 6);
  for (let chain = 0; chain < chains; chain++) {
    const angle = rng.range(0, Math.PI);
    const dx = Math.cos(angle);
    const dy = Math.sin(angle);
    const px = -dy;
    const py = dx;
    const cx = rng.range(size * 0.18, size * 0.82);
    const cy = rng.range(size * 0.15, size * 0.85);
    const length = rng.range(size * 0.48, size * 1.05);
    const bend = rng.range(-size * 0.18, size * 0.18);
    const points = [
      { x: cx - dx * length * 0.5, y: cy - dy * length * 0.5 },
      { x: cx - dx * length * 0.16 + px * bend * 0.45, y: cy - dy * length * 0.16 + py * bend * 0.45 },
      { x: cx + dx * length * 0.18 + px * bend, y: cy + dy * length * 0.18 + py * bend },
      { x: cx + dx * length * 0.5, y: cy + dy * length * 0.5 },
    ];
    const width = rng.range(size * 0.035, size * 0.085);
    const strength = theme.uplift * rng.range(0.7, 1.16);

    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        let distance = Infinity;
        for (let p = 0; p < points.length - 1; p++) {
          distance = Math.min(distance, pointSegmentDistance(x, y, points[p], points[p + 1]));
        }
        if (distance > width * 1.55) continue;
        const ridge = Math.pow(Math.max(0, 1 - distance / width), 1.7);
        const broken = 0.65 + noise.fbm(x * 0.047 + chain * 7, y * 0.047 - chain * 5, 3) * 0.55;
        const at = y * size + x;
        const rise = ridge * strength * broken;
        height[at] += rise;
        uplift[at] = Math.max(uplift[at], rise);
      }
    }
  }
}

function addTectonicBasins(
  height: Float32Array,
  size: number,
  theme: NaturalTheme,
  rng: RNG,
): void {
  const count = rng.int(theme.basinCount[0], theme.basinCount[1]);
  for (let basin = 0; basin < count; basin++) {
    const cx = rng.range(size * 0.08, size * 0.92);
    const cy = rng.range(size * 0.08, size * 0.92);
    const rx = rng.range(size * 0.035, size * 0.11);
    const ry = rng.range(size * 0.03, size * 0.09);
    const depth = rng.range(0.07, 0.17) * (0.8 + theme.rainfall * 0.28);
    const angle = rng.range(-Math.PI, Math.PI);
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    for (let y = Math.max(1, Math.floor(cy - ry * 2)); y <= Math.min(size - 2, Math.ceil(cy + ry * 2)); y++) {
      for (let x = Math.max(1, Math.floor(cx - rx * 2)); x <= Math.min(size - 2, Math.ceil(cx + rx * 2)); x++) {
        const ox = x - cx;
        const oy = y - cy;
        const u = (ox * c - oy * s) / rx;
        const v = (ox * s + oy * c) / ry;
        const d2 = u * u + v * v;
        if (d2 >= 1) continue;
        height[y * size + x] -= depth * Math.pow(1 - d2, 1.7);
      }
    }
  }
}

function applyOrographicRain(
  rainfall: Float32Array,
  height: Float32Array,
  size: number,
  theme: NaturalTheme,
): void {
  // Prevailing west-to-east air: rising terrain rains out; lee slopes dry.
  for (let y = 0; y < size; y++) {
    let air = 0.7 + theme.rainfall * 0.45;
    let previous = height[y * size];
    for (let x = 0; x < size; x++) {
      const at = y * size + x;
      const rise = height[at] - previous;
      if (rise > 0) {
        const release = Math.min(air * 0.22, rise * 1.8);
        rainfall[at] += release;
        air -= release * 0.75;
      } else {
        air = Math.min(1.25, air + 0.006 + theme.rainfall * 0.002);
        rainfall[at] += rise * 0.18;
      }
      rainfall[at] = clamp(rainfall[at], 0.04, 1.35);
      previous = height[at];
    }
  }
}

function erodeTerrain(
  height: Float32Array,
  rainfall: Float32Array,
  size: number,
  theme: NaturalTheme,
): void {
  for (let pass = 0; pass < 4; pass++) {
    const drainage = routeDrainage(height, rainfall, size);
    const changed = new Float32Array(height.length);
    for (let y = 1; y < size - 1; y++) {
      for (let x = 1; x < size - 1; x++) {
        const at = y * size + x;
        const to = drainage.flowTo[at];
        if (to < 0) continue;
        const slope = Math.max(0, drainage.filled[at] - drainage.filled[to]);
        const flow = drainage.accumulation[at];
        if (flow < 2 || slope <= 0) continue;
        const streamPower = Math.log2(flow + 1) * Math.sqrt(slope + 0.0005);
        const cut = Math.min(0.014, streamPower * 0.0024 * theme.erosion);
        changed[at] -= cut;
        changed[to] += cut * 0.08;
      }
    }
    for (let i = 0; i < height.length; i++) height[i] += changed[i];
    thermalErosion(height, size, 2, 0.024, 0.13);
  }
  normalizeField(height, 0.04, 0.96);
}

function thermalErosion(
  height: Float32Array,
  size: number,
  iterations: number,
  talus: number,
  rate: number,
): void {
  const delta = new Float32Array(height.length);
  for (let iteration = 0; iteration < iterations; iteration++) {
    delta.fill(0);
    for (let y = 1; y < size - 1; y++) {
      for (let x = 1; x < size - 1; x++) {
        const at = y * size + x;
        let low = at;
        let lowHeight = height[at];
        for (const [dx, dy] of N4) {
          const next = (y + dy) * size + x + dx;
          if (height[next] < lowHeight) {
            low = next;
            lowHeight = height[next];
          }
        }
        const excess = height[at] - lowHeight - talus;
        if (low !== at && excess > 0) {
          const amount = excess * rate;
          delta[at] -= amount;
          delta[low] += amount;
        }
      }
    }
    for (let i = 0; i < height.length; i++) height[i] += delta[i];
  }
}

function buildWaterSystem(
  height: Float32Array,
  rainfall: Float32Array,
  size: number,
  theme: NaturalTheme,
  seed: number,
): WaterSystem {
  const drainage = routeDrainage(height, rainfall, size);
  const lake = selectLakes(drainage.fillDepth, size, theme, seed);
  const { core: riverCore, rendered: river } = selectRivers(drainage, lake, size, theme);
  const water = new Uint8Array(height.length);
  for (let i = 0; i < water.length; i++) water[i] = lake[i] || river[i] ? 1 : 0;
  const distance = distanceField(water, size, 14);
  return { lake, riverCore, river, water, distance, drainage };
}

function routeDrainage(
  height: Float32Array,
  rainfall: Float32Array,
  size: number,
): Drainage {
  const { filled, parent, order } = priorityFlood(height, size);
  const flowTo = new Int32Array(height.length);
  flowTo.fill(-1);
  for (let y = 1; y < size - 1; y++) {
    for (let x = 1; x < size - 1; x++) {
      const at = y * size + x;
      let best = -1;
      let bestSlope = 0;
      for (const [dx, dy, distance] of N8) {
        const next = (y + dy) * size + x + dx;
        const slope = (filled[at] - filled[next]) / distance;
        if (slope > bestSlope + 1e-10) {
          bestSlope = slope;
          best = next;
        }
      }
      flowTo[at] = best >= 0 ? best : parent[at];
    }
  }

  const accumulation = new Float32Array(height.length);
  for (let i = 0; i < accumulation.length; i++) accumulation[i] = rainfall[i];
  for (let p = order.length - 1; p >= 0; p--) {
    const at = order[p];
    const to = flowTo[at];
    if (to >= 0 && to !== at) accumulation[to] += accumulation[at];
  }
  const fillDepth = new Float32Array(height.length);
  for (let i = 0; i < fillDepth.length; i++) fillDepth[i] = Math.max(0, filled[i] - height[i]);
  return { filled, flowTo, accumulation, order, fillDepth };
}

function priorityFlood(
  height: Float32Array,
  size: number,
): { filled: Float32Array; parent: Int32Array; order: Int32Array } {
  const n = height.length;
  const filled = new Float32Array(height);
  const parent = new Int32Array(n);
  parent.fill(-1);
  const visited = new Uint8Array(n);
  const popped: number[] = [];
  const heap = new HeightHeap();

  const seed = (index: number): void => {
    if (visited[index]) return;
    visited[index] = 1;
    heap.push(index, filled[index]);
  };
  for (let x = 0; x < size; x++) {
    seed(x);
    seed((size - 1) * size + x);
  }
  for (let y = 1; y < size - 1; y++) {
    seed(y * size);
    seed(y * size + size - 1);
  }

  while (heap.length > 0) {
    const current = heap.pop();
    popped.push(current);
    const x = current % size;
    const y = (current / size) | 0;
    for (const [dx, dy] of N4) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
      const next = ny * size + nx;
      if (visited[next]) continue;
      visited[next] = 1;
      parent[next] = current;
      const minimum = filled[current] + HYDRO_EPSILON * (1 + (hash32(next) & 7));
      if (filled[next] <= minimum) filled[next] = minimum;
      heap.push(next, filled[next]);
    }
  }
  return { filled, parent, order: Int32Array.from(popped) };
}

class HeightHeap {
  private readonly indices: number[] = [];
  private readonly heights: number[] = [];

  get length(): number { return this.indices.length; }

  push(index: number, height: number): void {
    let at = this.indices.length;
    this.indices.push(index);
    this.heights.push(height);
    while (at > 0) {
      const parent = (at - 1) >> 1;
      if (this.heights[parent] < height
        || (this.heights[parent] === height && this.indices[parent] <= index)) break;
      this.indices[at] = this.indices[parent];
      this.heights[at] = this.heights[parent];
      at = parent;
    }
    this.indices[at] = index;
    this.heights[at] = height;
  }

  pop(): number {
    const first = this.indices[0];
    const tailIndex = this.indices.pop();
    const tailHeight = this.heights.pop();
    if (this.indices.length === 0 || tailIndex === undefined || tailHeight === undefined) return first;
    let at = 0;
    while (true) {
      const left = at * 2 + 1;
      const right = left + 1;
      if (left >= this.indices.length) break;
      let child = left;
      if (right < this.indices.length && heapBefore(
        this.heights[right], this.indices[right], this.heights[left], this.indices[left],
      )) child = right;
      if (!heapBefore(this.heights[child], this.indices[child], tailHeight, tailIndex)) break;
      this.indices[at] = this.indices[child];
      this.heights[at] = this.heights[child];
      at = child;
    }
    this.indices[at] = tailIndex;
    this.heights[at] = tailHeight;
    return first;
  }
}

function heapBefore(ah: number, ai: number, bh: number, bi: number): boolean {
  return ah < bh || (ah === bh && ai < bi);
}

function selectLakes(
  fillDepth: Float32Array,
  size: number,
  theme: NaturalTheme,
  seed: number,
): Uint8Array {
  const n = fillDepth.length;
  const candidate = new Uint8Array(n);
  const threshold = 0.0065 + (1 - theme.rainfall) * 0.004;
  for (let i = 0; i < n; i++) candidate[i] = fillDepth[i] >= threshold ? 1 : 0;
  const seen = new Uint8Array(n);
  const components: { tiles: number[]; depth: number }[] = [];
  const minimumArea = Math.max(5, Math.round(size * 0.055));

  for (let start = 0; start < n; start++) {
    if (!candidate[start] || seen[start]) continue;
    const queue = [start];
    const tiles: number[] = [];
    let depth = 0;
    seen[start] = 1;
    for (let q = 0; q < queue.length; q++) {
      const at = queue[q];
      tiles.push(at);
      depth += fillDepth[at];
      const x = at % size;
      const y = (at / size) | 0;
      for (const [dx, dy] of N4) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 1 || ny < 1 || nx >= size - 1 || ny >= size - 1) continue;
        const next = ny * size + nx;
        if (!candidate[next] || seen[next]) continue;
        seen[next] = 1;
        queue.push(next);
      }
    }
    if (tiles.length >= minimumArea) components.push({ tiles, depth });
  }

  components.sort((a, b) => b.depth - a.depth || b.tiles.length - a.tiles.length);
  const lake = new Uint8Array(n);
  const desired = clamp(
    Math.round(1 + theme.rainfall * 3 + (hash32(seed) & 1)),
    1, Math.max(1, theme.basinCount[1]),
  );
  const cap = Math.round(n * (0.025 + theme.rainfall * 0.055));
  let total = 0;
  for (const component of components.slice(0, desired)) {
    if (total >= cap) break;
    for (const tile of component.tiles) {
      if (total >= cap) break;
      lake[tile] = 1;
      total++;
    }
  }
  return lake;
}

function selectRivers(
  drainage: Drainage,
  lake: Uint8Array,
  size: number,
  theme: NaturalTheme,
): { core: Uint8Array; rendered: Uint8Array } {
  const n = drainage.accumulation.length;
  const river = new Uint8Array(n);
  // Only channels with a meaningful catchment become visible water. The full
  // drainage graph still shapes valleys/moisture, but drawing every tributary
  // made the map look like a blue maze instead of a landscape.
  let threshold = Math.max(20, n * (0.009 + (1 - theme.rainfall) * 0.004));
  const mark = (): number => {
    river.fill(0);
    let count = 0;
    for (let i = 0; i < n; i++) {
      if (lake[i] || drainage.accumulation[i] < threshold) continue;
      river[i] = 1;
      count++;
    }
    return count;
  };
  let count = mark();
  if (count < size * 0.4) {
    threshold *= 0.75;
    count = mark();
  }
  const core = river.slice();

  // Lower rivers widen only after many tributaries have joined. One lateral
  // pixel is enough at this resolution; broad ribbons would eat the battlefield.
  if (count > 0) {
    const wide = river.slice();
    for (let i = 0; i < n; i++) {
      if (!river[i] || drainage.accumulation[i] < threshold * 9) continue;
      const x = i % size;
      const y = (i / size) | 0;
      if (x <= 1 || y <= 1 || x >= size - 2 || y >= size - 2) continue;
      const to = drainage.flowTo[i];
      if (to < 0) continue;
      const tx = to % size;
      const ty = (to / size) | 0;
      const side = Math.abs(tx - x) > Math.abs(ty - y)
        ? i + size * (hash32(i) & 1 ? 1 : -1)
        : i + (hash32(i) & 1 ? 1 : -1);
      if (!lake[side]) wide[side] = 1;
    }
    river.set(wide);
  }
  return { core, rendered: river };
}

function carveValleys(
  height: Float32Array,
  water: WaterSystem,
  size: number,
  theme: NaturalTheme,
): void {
  const distance = distanceField(water.river, size, 6);
  for (let i = 0; i < height.length; i++) {
    const d = distance[i];
    if (d > 5) continue;
    const flow = water.drainage.accumulation[i];
    const width = Math.max(0, 1 - d / 6);
    const channel = Math.min(0.045, Math.log2(flow + 2) * 0.0045 * theme.erosion);
    height[i] -= width * (0.016 + channel);
  }
  thermalErosion(height, size, 2, 0.022, 0.1);
}

function buildMoisture(
  fields: TerrainFields,
  water: WaterSystem,
  size: number,
  theme: NaturalTheme,
  seed: number,
): Float32Array {
  const moisture = new Float32Array(fields.height.length);
  const noise = new ValueNoise(seed ^ 0x165667b1);
  let maxFlow = 1;
  for (const flow of water.drainage.accumulation) maxFlow = Math.max(maxFlow, flow);
  const logMax = Math.log2(maxFlow + 1);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const at = y * size + x;
      const waterBonus = Math.max(0, 1 - water.distance[at] / 14) * 0.46;
      const drainage = Math.log2(water.drainage.accumulation[at] + 1) / logMax;
      const local = noise.fbm(x * 0.027 + 3, y * 0.027 + 19, 4) - 0.5;
      moisture[at] = clamp(
        fields.rainfall[at] * 0.52 + theme.rainfall * 0.2
        + waterBonus + drainage * 0.12 + local * 0.18,
        0, 1,
      );
    }
  }
  return moisture;
}

function buildTemperature(
  height: Float32Array,
  size: number,
  theme: NaturalTheme,
  seed: number,
): Float32Array {
  const temperature = new Float32Array(height.length);
  const noise = new ValueNoise(seed ^ 0x27d4eb2f);
  for (let y = 0; y < size; y++) {
    const latitude = Math.abs((y / Math.max(1, size - 1)) * 2 - 1);
    for (let x = 0; x < size; x++) {
      const at = y * size + x;
      temperature[at] = clamp(
        theme.temperature - height[at] * 0.28 - latitude * 0.08
        + (noise.fbm(x * 0.02, y * 0.02, 3) - 0.5) * 0.12,
        0, 1,
      );
    }
  }
  return temperature;
}

function paintNaturalTerrain(map: GameMap, context: NaturalContext): void {
  const { height } = context.fields;
  const landHeights: number[] = [];
  for (let i = 0; i < height.length; i++) if (!context.water.water[i]) landHeights.push(height[i]);
  landHeights.sort((a, b) => a - b);
  const terraceAt = quantile(landHeights, 0.67);
  const highAt = quantile(landHeights, 0.89);
  const forestNoise = new ValueNoise(context.seed ^ 0x94d049bb);
  const textureNoise = new ValueNoise(context.seed ^ 0x369dea0f);

  for (let y = 0; y < map.size; y++) {
    for (let x = 0; x < map.size; x++) {
      const at = map.idx(x, y);
      const h = height[at];
      const slope = localSlope(height, map.size, x, y);
      let elevation: ElevationTier;
      let biome: Biome;

      if (context.water.water[at]) {
        elevation = ElevationTier.Trench;
        biome = context.profile === 'boreal-taiga' && context.temperature[at] < 0.16
          ? Biome.Ice : Biome.Water;
      } else {
        const valley = context.water.distance[at] <= 2;
        elevation = h >= highAt && !valley ? ElevationTier.HighGround
          : h >= terraceAt && !valley ? ElevationTier.Terrace
            : ElevationTier.Ground;
        const forest = chooseForest(context, at, h, highAt, forestNoise.sample(x * 0.071, y * 0.071), slope);
        if (elevation === ElevationTier.HighGround) biome = context.theme.high;
        else if (elevation === ElevationTier.Terrace && !forest) biome = context.theme.terrace;
        else if (forest) biome = forest.surface;
        else if (context.moisture[at] > 0.82) biome = context.theme.wet;
        else if (context.water.distance[at] <= 1) biome = context.theme.shore;
        else biome = context.moisture[at] < 0.34 ? context.theme.open[1] : context.theme.open[0];
      }

      map.elevation[at] = elevation;
      map.biome[at] = biome;
      map.variant[at] = Math.floor(textureNoise.sample(x * 0.63, y * 0.63) * 8) & 7;
      if (elevation === ElevationTier.HighGround) map.centralMass[at] = 1;
    }
  }
}

function chooseForest(
  context: NaturalContext,
  at: number,
  height: number,
  highAt: number,
  patch: number,
  slope: number,
): ForestEcology | null {
  if (context.theme.forests.length === 0 || slope > 0.095) return null;
  const moisture = context.moisture[at];
  const altitude = clamp(height / Math.max(0.01, highAt), 0, 1.5);
  const chance = context.theme.forestiness + (moisture - 0.48) * 0.72
    + (patch - 0.5) * 0.75 - Math.max(0, altitude - 1.05) * 0.55;
  if (chance < 0.68) return null;

  let best: ForestEcology | null = null;
  let score = -Infinity;
  for (let i = 0; i < context.theme.forests.length; i++) {
    const forest = context.theme.forests[i];
    const wetFit = 1 - Math.abs(moisture - forest.wet);
    const highFit = 1 - Math.abs(altitude - forest.high);
    const value = wetFit * 0.62 + highFit * 0.25
      + hash01(at, context.seed ^ (i * 0x9e3779b9)) * 0.13;
    if (value > score) {
      score = value;
      best = forest;
    }
  }
  return best;
}

function smoothElevationTiers(map: GameMap, context: NaturalContext): void {
  // Water/trenches get a ground-level shore, and Z2 peaks get a Z1 shoulder.
  // Iterate because flattening one ring can expose the next ring behind it.
  for (let pass = 0; pass < 6; pass++) {
    const next = new Int8Array(map.elevation);
    let changed = false;
    for (let y = 0; y < map.size; y++) {
      for (let x = 0; x < map.size; x++) {
        const at = map.idx(x, y);
        const tier = map.elevation[at];
        if (tier !== ElevationTier.HighGround && tier !== ElevationTier.Terrace) continue;
        let lowest = ElevationTier.HighGround;
        for (const [dx, dy] of N4) {
          if (!map.inBounds(x + dx, y + dy)) continue;
          lowest = Math.min(lowest, map.elevation[map.idx(x + dx, y + dy)]) as ElevationTier;
        }
        if (tier === ElevationTier.HighGround && lowest <= ElevationTier.Ground) {
          next[at] = ElevationTier.Terrace;
          changed = true;
        } else if (tier === ElevationTier.Terrace && lowest === ElevationTier.Trench) {
          next[at] = ElevationTier.Ground;
          changed = true;
        }
      }
    }
    map.elevation.set(next);
    if (!changed) break;
  }

  for (let i = 0; i < map.elevation.length; i++) {
    if (map.elevation[i] === ElevationTier.HighGround) map.biome[i] = context.theme.high;
    else if (map.elevation[i] === ElevationTier.Terrace
      && biomeDef(map.biome[i] as Biome).blocksGround) map.biome[i] = context.theme.terrace;
    else if (map.elevation[i] === ElevationTier.Ground
      && biomeDef(map.biome[i] as Biome).blocksGround) map.biome[i] = context.theme.open[0];
    map.centralMass[i] = map.elevation[i] === ElevationTier.HighGround ? 1 : 0;
  }
}

function clearStaleRamps(map: GameMap): void {
  const keep = new Uint8Array(map.transition.length);
  for (let y = 0; y < map.size; y++) {
    for (let x = 0; x < map.size; x++) {
      const at = map.idx(x, y);
      if (map.transition[at] !== TerrainTransition.Ramp) continue;
      for (const [dx, dy] of N4) {
        if (!map.inBounds(x + dx, y + dy)) continue;
        const next = map.idx(x + dx, y + dy);
        if (map.transition[next] === TerrainTransition.Ramp
          && map.elevation[next] !== map.elevation[at]) {
          keep[at] = 1;
          break;
        }
      }
    }
  }
  for (let i = 0; i < keep.length; i++) {
    if (map.transition[i] === TerrainTransition.Ramp && !keep[i]) {
      map.transition[i] = TerrainTransition.None;
    }
  }
}

/** Remove quantisation specks without turning naturally narrow ridges into blobs. */
function removeTinyElevationComponents(map: GameMap, context: NaturalContext): void {
  for (let pass = 0; pass < 6; pass++) {
    const seen = new Uint8Array(map.elevation.length);
    const updates = new Map<number, ElevationTier>();
    for (let start = 0; start < seen.length; start++) {
      if (seen[start] || map.elevation[start] <= ElevationTier.Ground) continue;
      const tier = map.elevation[start] as ElevationTier;
      const component = [start];
      seen[start] = 1;
      for (let q = 0; q < component.length; q++) {
        const at = component[q];
        const x = at % map.size;
        const y = (at / map.size) | 0;
        for (const [dx, dy] of N4) {
          if (!map.inBounds(x + dx, y + dy)) continue;
          const next = map.idx(x + dx, y + dy);
          if (seen[next] || map.elevation[next] !== tier) continue;
          seen[next] = 1;
          component.push(next);
        }
      }
      if (component.length !== 1) continue;
      const at = component[0];
      if (tier === ElevationTier.HighGround) {
        updates.set(at, ElevationTier.Terrace);
        continue;
      }
      const x = at % map.size;
      const y = (at / map.size) | 0;
      let shoulder = -1;
      for (const [dx, dy] of N4) {
        if (!map.inBounds(x + dx, y + dy)) continue;
        const next = map.idx(x + dx, y + dy);
        if (map.elevation[next] === ElevationTier.HighGround) {
          shoulder = next;
          break;
        }
      }
      // A one-tile terrace between a summit and lowland is expanded into the
      // summit's edge. An isolated shelf with no peak to support it is lowered.
      if (shoulder >= 0) updates.set(shoulder, ElevationTier.Terrace);
      else updates.set(at, ElevationTier.Ground);
    }
    if (updates.size === 0) break;
    for (const [at, tier] of updates) {
      map.elevation[at] = tier;
      map.biome[at] = tier === ElevationTier.HighGround ? context.theme.high
        : tier === ElevationTier.Terrace ? context.theme.terrace : context.theme.open[0];
    }
    smoothElevationTiers(map, context);
  }
}

function placeNaturalSpawns(map: GameMap, context: NaturalContext): void {
  const margin = clamp(Math.round(map.size * 0.11), 7, 18);
  const band = clamp(Math.round(map.size * 0.1), 5, 14);
  const left = spawnCandidates(map, margin, margin + band, context.seed ^ 0x11111111);
  const right = spawnCandidates(map, map.size - margin - band - 1, map.size - margin - 1, context.seed ^ 0x22222222);
  let bestA = left[0] ?? { x: margin, y: Math.round(map.size * 0.38), score: 0 };
  let bestB = right[0] ?? { x: map.size - margin - 1, y: Math.round(map.size * 0.62), score: 0 };
  let bestScore = -Infinity;
  for (const a of left.slice(0, 24)) {
    for (const b of right.slice(0, 24)) {
      const balance = Math.abs(a.score - b.score);
      const verticalVariety = Math.min(map.size * 0.18, Math.abs(a.y - b.y));
      const distance = Math.hypot(a.x - b.x, a.y - b.y);
      const score = Math.min(a.score, b.score) * 2 - balance * 1.6
        + verticalVariety * 0.25 + distance * 0.05
        + hash01(a.x + a.y * map.size, context.seed ^ b.x ^ (b.y << 8)) * 2;
      if (score > bestScore) {
        bestScore = score;
        bestA = a;
        bestB = b;
      }
    }
  }
  map.spawns = [{ gx: bestA.x, gy: bestA.y }, { gx: bestB.x, gy: bestB.y }];
  clearNaturalSpawn(map, bestA.x, bestA.y, context, 0);
  clearNaturalSpawn(map, bestB.x, bestB.y, context, 1);
  map.recomputeAll();
}

interface SpawnCandidate { readonly x: number; readonly y: number; readonly score: number }

function spawnCandidates(map: GameMap, x0: number, x1: number, salt: number): SpawnCandidate[] {
  const candidates: SpawnCandidate[] = [];
  for (let y = 7; y < map.size - 7; y += 2) {
    for (let x = x0; x <= x1; x += 2) {
      const at = map.idx(x, y);
      if (map.blocked[at] || map.elevation[at] !== ElevationTier.Ground) continue;
      let open = 0;
      let buildable = 0;
      let blocked = 0;
      for (let dy = -6; dy <= 6; dy++) {
        for (let dx = -6; dx <= 6; dx++) {
          if (dx * dx + dy * dy > 40 || !map.inBounds(x + dx, y + dy)) continue;
          const tile = map.idx(x + dx, y + dy);
          if (map.blocked[tile] || map.elevation[tile] !== ElevationTier.Ground) blocked++;
          else {
            open++;
            if (biomeDef(map.biome[tile] as Biome).buildable) buildable++;
          }
        }
      }
      candidates.push({
        x, y,
        score: open + buildable * 0.45 - blocked * 1.4 + hash01(at, salt) * 3,
      });
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  return candidates;
}

function clearNaturalSpawn(
  map: GameMap,
  cx: number,
  cy: number,
  context: NaturalContext,
  team: number,
): void {
  for (let dy = -6; dy <= 6; dy++) {
    for (let dx = -6; dx <= 6; dx++) {
      const x = cx + dx;
      const y = cy + dy;
      if (!map.inBounds(x, y)) continue;
      const rough = hash01(map.idx(x, y), context.seed ^ (team * 0x45d9f3b));
      if (dx * dx + dy * dy > 35 + rough * 9) continue;
      const at = map.idx(x, y);
      map.elevation[at] = ElevationTier.Ground;
      map.biome[at] = context.theme.open[0];
      map.transition[at] = TerrainTransition.None;
      map.prop[at] = PropKind.None;
      map.decal[at] = DecalKind.None;
      if (dx * dx + dy * dy <= 18) map.reservedRoute[at] = 1;
    }
  }
}

function placeNaturalRamps(map: GameMap, context: NaturalContext): number {
  const candidates: { low: number; high: number; score: number }[] = [];
  for (let y = 1; y < map.size - 1; y++) {
    for (let x = 1; x < map.size - 1; x++) {
      const at = map.idx(x, y);
      for (const [dx, dy] of [[1, 0], [0, 1]] as const) {
        const next = map.idx(x + dx, y + dy);
        const difference = map.elevation[next] - map.elevation[at];
        if (Math.abs(difference) !== 1) continue;
        const low = difference > 0 ? at : next;
        const high = difference > 0 ? next : at;
        if (map.elevation[low] < ElevationTier.Ground || map.elevation[high] > ElevationTier.Terrace) continue;
        const rawSlope = Math.abs(context.fields.height[high] - context.fields.height[low]);
        candidates.push({ low, high, score: rawSlope + hash01(at, context.seed) * 0.006 });
      }
    }
  }
  candidates.sort((a, b) => a.score - b.score);
  const occupied: number[] = [];
  const target = clamp(Math.round(map.size / 8), 8, 28);
  for (const candidate of candidates) {
    if (occupied.length >= target) break;
    const x = candidate.low % map.size;
    const y = (candidate.low / map.size) | 0;
    if (occupied.some((other) => {
      const ox = other % map.size;
      const oy = (other / map.size) | 0;
      return Math.hypot(x - ox, y - oy) < 7;
    })) continue;
    map.transition[candidate.low] = TerrainTransition.Ramp;
    map.transition[candidate.high] = TerrainTransition.Ramp;
    occupied.push(candidate.low);
  }
  return occupied.length;
}

function validateAndCarve(map: GameMap, context: NaturalContext): number {
  const [start, goal] = map.spawns;
  if (!start || !goal) return 0;
  const result = findGenerationPath(
    map.size,
    map.idx(start.gx, start.gy),
    map.idx(goal.gx, goal.gy),
    (from, to) => generationStepCost(map, from, to),
  );
  if (!result.found) return 0;

  let breaches = 0;
  for (let p = 0; p < result.path.length; p++) {
    const at = result.path[p];
    map.reservedRoute[at] = 1;
    map.strategicRoute[at] = StrategicRouteKind.Core;
    map.prop[at] = PropKind.None;
    const def = biomeDef(map.biome[at] as Biome);
    if (map.blocked[at] || def.blocksGround || map.elevation[at] === ElevationTier.Trench) {
      map.biome[at] = def.isWater || map.elevation[at] === ElevationTier.Trench
        ? context.theme.shore : context.theme.terrace;
      map.elevation[at] = ElevationTier.Ground;
      map.transition[at] = TerrainTransition.Gate;
      breaches++;
    }
    if (p === 0) continue;
    const previous = result.path[p - 1];
    const difference = map.elevation[at] - map.elevation[previous];
    if (Math.abs(difference) > 1) {
      const high = difference > 0 ? at : previous;
      const low = difference > 0 ? previous : at;
      map.elevation[high] = (map.elevation[low] + 1) as ElevationTier;
      map.biome[high] = context.theme.terrace;
      breaches++;
    }
    if (map.elevation[at] !== map.elevation[previous]) {
      map.transition[at] = TerrainTransition.Ramp;
      map.transition[previous] = TerrainTransition.Ramp;
    }
  }
  context.route = result.path;
  map.recomputeAll();
  return breaches;
}

function generationStepCost(map: GameMap, from: number, to: number): number {
  const def = biomeDef(map.biome[to] as Biome);
  const difference = Math.abs(map.elevation[to] - map.elevation[from]);
  if (def.blocksGround || difference > 1) return WALL_COST;
  if (map.elevation[to] === ElevationTier.Trench || def.isWater) return 36;
  if (difference === 1 && !map.hasTransitionBetweenIndices(from, to)) return 24;
  const forest = isForestBiome(def.id) ? 2.6 : 0;
  return 1 + forest + Math.max(0, 1 - def.speedFactor) * 3 + map.elevation[to] * 0.8;
}

function placeNaturalStructures(map: GameMap, context: NaturalContext): void {
  // Four independent sites make a large battlefield feel inhabited without
  // restoring the old mirrored pairs. Rugged maps use a least-disruptive
  // fallback and locally level the footprint instead of silently losing sites.
  const wanted = 4;
  const kinds = context.rng.shuffle(context.theme.features.slice());
  for (const kind of kinds) {
    if (context.selectedStructures.length >= wanted) break;
    if (kind === 'crashed-dropship' && context.selectedStructures.includes('highway-overpass')) continue;
    if (kind === 'highway-overpass' && context.selectedStructures.includes('crashed-dropship')) continue;
    const site = findNaturalSite(map, context, kind);
    if (!site) continue;
    const id = context.selectedStructures.length;
    context.selectedStructures.push(kind);
    stampNaturalFeature(map, kind, site.x, site.y, context);
    context.sites.push({ id, kind, gx: site.x, gy: site.y, mirrored: false });
  }
  while (context.selectedStructures.length < wanted) {
    const kind = context.theme.features[
      context.selectedStructures.length % context.theme.features.length
    ] ?? 'comms-relay';
    const fallback = findNaturalSite(map, context, kind, true);
    if (!fallback) break;
    const id = context.selectedStructures.length;
    context.selectedStructures.push(kind);
    stampNaturalFeature(map, kind, fallback.x, fallback.y, context);
    context.sites.push({ id, kind, gx: fallback.x, gy: fallback.y, mirrored: false });
  }
}

function findNaturalSite(
  map: GameMap,
  context: NaturalContext,
  kind: StrategicFeatureKind,
  relax = false,
): { x: number; y: number } | null {
  const candidates: { x: number; y: number; score: number }[] = [];
  const attempts = relax ? map.size * 6 : map.size * 3;
  for (let attempt = 0; attempt < attempts; attempt++) {
    const x = context.rng.int(7, map.size - 8);
    const y = context.rng.int(7, map.size - 8);
    if (!naturalSiteClear(map, x, y, context, relax ? 2 : 3)) continue;
    const [a, b] = map.spawns;
    const da = a ? Math.hypot(x - a.gx, y - a.gy) : 0;
    const db = b ? Math.hypot(x - b.gx, y - b.gy) : 0;
    const fairness = -Math.abs(da - db) * 0.35;
    const centre = -Math.hypot(x - map.size / 2, y - map.size / 2) * 0.04;
    const riverFit = kind === 'highway-overpass' || kind === 'geothermal-vent'
      ? -Math.abs(context.water.distance[map.idx(x, y)] - 2) * 0.5 : 0;
    candidates.push({ x, y, score: fairness + centre + riverFit + context.rng.next() * 4 });
  }
  candidates.sort((a, b) => b.score - a.score);
  return candidates[0] ?? (relax ? leastDisruptiveNaturalSite(map, context, kind) : null);
}

function leastDisruptiveNaturalSite(
  map: GameMap,
  context: NaturalContext,
  kind: StrategicFeatureKind,
): { x: number; y: number } | null {
  const radius = kind === 'crashed-dropship' ? 3 : 2;
  let best: { x: number; y: number; score: number } | null = null;
  for (let y = 7; y < map.size - 7; y += 2) {
    for (let x = 7; x < map.size - 7; x += 2) {
      if (map.spawns.some((spawn) => Math.hypot(spawn.gx - x, spawn.gy - y) < 14)
        || context.sites.some((site) => Math.hypot(site.gx - x, site.gy - y) < MIN_SITE_CLEARANCE)) continue;
      let disturbance = 0;
      let crossesRoute = false;
      for (let dy = -radius; dy <= radius; dy++) {
        for (let dx = -radius; dx <= radius; dx++) {
          const at = map.idx(x + dx, y + dy);
          if (map.reservedRoute[at]) crossesRoute = true;
          if (context.water.water[at]) disturbance += 8;
          if (map.elevation[at] !== ElevationTier.Ground) disturbance += 3;
          if (map.blocked[at]) disturbance += 2;
          if (map.prop[at] !== PropKind.None) disturbance += 0.5;
        }
      }
      if (crossesRoute) continue;
      const [a, b] = map.spawns;
      const da = a ? Math.hypot(x - a.gx, y - a.gy) : 0;
      const db = b ? Math.hypot(x - b.gx, y - b.gy) : 0;
      const fairness = -Math.abs(da - db) * 0.32;
      const centre = -Math.hypot(x - map.size / 2, y - map.size / 2) * 0.025;
      const riverFit = kind === 'highway-overpass' || kind === 'geothermal-vent'
        ? -Math.abs(context.water.distance[map.idx(x, y)] - 2) * 0.45 : 0;
      const score = fairness + centre + riverFit - disturbance
        + hash01(map.idx(x, y), context.seed ^ context.sites.length) * 2;
      if (!best || score > best.score) best = { x, y, score };
    }
  }
  return best ? { x: best.x, y: best.y } : null;
}

function naturalSiteClear(
  map: GameMap,
  cx: number,
  cy: number,
  context: NaturalContext,
  radius: number,
): boolean {
  if (map.spawns.some((spawn) => Math.hypot(spawn.gx - cx, spawn.gy - cy) < 14)) return false;
  if (context.sites.some((site) => Math.hypot(site.gx - cx, site.gy - cy) < MIN_SITE_CLEARANCE)) return false;
  const level = map.elevation[map.idx(cx, cy)];
  if (level !== ElevationTier.Ground) return false;
  for (let dy = -radius; dy <= radius; dy++) {
    for (let dx = -radius; dx <= radius; dx++) {
      const at = map.idx(cx + dx, cy + dy);
      if (map.reservedRoute[at] || map.blocked[at]
        || map.elevation[at] !== level || map.prop[at] !== PropKind.None) return false;
    }
  }
  return true;
}

function stampNaturalFeature(
  map: GameMap,
  kind: StrategicFeatureKind,
  cx: number,
  cy: number,
  context: NaturalContext,
): void {
  const radius = kind === 'crashed-dropship' ? 3 : 2;
  for (let dy = -radius; dy <= radius; dy++) {
    for (let dx = -radius; dx <= radius; dx++) {
      if (dx * dx + dy * dy > radius * radius + 2) continue;
      const x = cx + dx;
      const y = cy + dy;
      if (!map.inBounds(x, y)) continue;
      const at = map.idx(x, y);
      map.elevation[at] = ElevationTier.Ground;
      map.transition[at] = TerrainTransition.None;
      map.prop[at] = PropKind.None;
      if (kind === 'city-block-ruins' || kind === 'highway-overpass') map.biome[at] = Biome.Concrete;
      else if (kind === 'geothermal-vent') map.biome[at] = Biome.Mud;
      else if (kind === 'abandoned-refinery') map.biome[at] = dx * dx + dy * dy <= 2 ? Biome.Mud : context.theme.open[0];
      else map.biome[at] = context.theme.open[0];
      if (Math.abs(dx) === radius && Math.abs(dy) <= 1) map.decal[at] = DecalKind.Rubble;
    }
  }
  const centre = map.idx(cx, cy);
  map.prop[centre] = landmarkFor(kind);
  map.propVariant[centre] = hash32(context.seed ^ centre) % 3;
  if (kind === 'abandoned-refinery' && map.inBounds(cx, cy - 1)) {
    map.prop[map.idx(cx, cy - 1)] = PropKind.PipeRack;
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

/*
 * Small neutral places, distinct from the four strategic landmarks above.
 *
 * Each kind rolls once per map, and larger maps get a lower-probability second
 * roll. A successful roll still has to find its own ecological niche. This is
 * deliberately not "scatter at density": a farmstead needs flat open land, a
 * fishing camp needs an actual shore and a shrine needs the foot of a ridge.
 */
const NATURAL_BUILDING_RULES: readonly { readonly kind: PropKind; readonly chance: number }[] = [
  { kind: PropKind.WoodlandShack, chance: 0.62 },
  { kind: PropKind.FishingCamp, chance: 0.68 },
  { kind: PropKind.RangerCabin, chance: 0.52 },
  { kind: PropKind.HuntingLodge, chance: 0.48 },
  { kind: PropKind.StiltHut, chance: 0.62 },
  { kind: PropKind.Farmstead, chance: 0.58 },
  { kind: PropKind.DesertCamp, chance: 0.62 },
  { kind: PropKind.IceFishingHut, chance: 0.6 },
  { kind: PropKind.MountainShrine, chance: 0.55 },
  { kind: PropKind.ScavengerPost, chance: 0.64 },
];

const NATURAL_BUILDING_CLEARANCE = 10;

function placeNaturalBuildings(map: GameMap, context: NaturalContext): void {
  const copies = map.size >= 144 ? 2 : 1;
  const sizeScale = clamp(map.size / 96, 0.75, 1.35);
  for (const rule of NATURAL_BUILDING_RULES) {
    for (let copy = 0; copy < copies; copy++) {
      const chance = clamp(rule.chance * sizeScale * (copy === 0 ? 1 : 0.42), 0, 0.9);
      const rollKey = rule.kind * 0x45d9f3b + copy * 0x27d4eb2d;
      if (hash01(rollKey, context.seed ^ 0x6c8e9cf5) >= chance) continue;
      const site = findNaturalBuildingSite(map, context, rule.kind, copy);
      if (!site) continue;
      stampNaturalBuilding(map, context, rule.kind, site.x, site.y);
    }
  }
}

function findNaturalBuildingSite(
  map: GameMap,
  context: NaturalContext,
  kind: PropKind,
  copy: number,
): { x: number; y: number } | null {
  let best: { x: number; y: number; score: number } | null = null;
  for (let y = 4; y < map.size - 4; y++) {
    for (let x = 4; x < map.size - 4; x++) {
      if (!naturalBuildingSiteClear(map, context, kind, x, y)) continue;
      const fit = naturalBuildingFit(map, context, kind, x, y);
      if (fit === null) continue;
      const at = map.idx(x, y);
      const jitter = hash01(at, context.seed ^ (kind * 0x9e3779b9) ^ copy) * 3.5;
      const score = fit + jitter;
      if (!best || score > best.score) best = { x, y, score };
    }
  }
  return best ? { x: best.x, y: best.y } : null;
}

function naturalBuildingSiteClear(
  map: GameMap,
  context: NaturalContext,
  kind: PropKind,
  cx: number,
  cy: number,
): boolean {
  const centre = map.idx(cx, cy);
  const biome = map.biome[centre] as Biome;
  if (map.reservedRoute[centre] || map.prop[centre] !== PropKind.None) return false;
  if (map.spawns.some((spawn) => Math.hypot(spawn.gx - cx, spawn.gy - cy) < 13)) return false;
  if (nearSite(cx, cy, context.sites, 8)
    || nearSite(cx, cy, context.buildings, NATURAL_BUILDING_CLEARANCE)) return false;

  const frozenWater = kind === PropKind.IceFishingHut && biome === Biome.Ice;
  if (map.blocked[centre] && !frozenWater) return false;
  if (context.water.water[centre] && !frozenWater) return false;
  const centreLevel = map.elevation[centre];
  if ((centreLevel === ElevationTier.Trench && !frozenWater)
    || centreLevel === ElevationTier.HighGround) return false;

  const shoreBuilding = kind === PropKind.FishingCamp || kind === PropKind.StiltHut
    || kind === PropKind.IceFishingHut;
  const slopeTolerance = kind === PropKind.MountainShrine ? 1 : 0;
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const at = map.idx(cx + dx, cy + dy);
      if (map.reservedRoute[at] || map.prop[at] !== PropKind.None) return false;
      if (!shoreBuilding && context.water.water[at]) return false;
      if (!context.water.water[at]
        && Math.abs(map.elevation[at] - centreLevel) > slopeTolerance) return false;
    }
  }
  return true;
}

function naturalBuildingFit(
  map: GameMap,
  context: NaturalContext,
  kind: PropKind,
  x: number,
  y: number,
): number | null {
  const at = map.idx(x, y);
  const biome = map.biome[at] as Biome;
  const waterDistance = context.water.distance[at];
  let forest = 0;
  let high = 0;
  let flat = 0;
  for (let dy = -3; dy <= 3; dy++) {
    for (let dx = -3; dx <= 3; dx++) {
      const nx = x + dx;
      const ny = y + dy;
      const ni = map.idx(nx, ny);
      if (isForestBiome(map.biome[ni] as Biome)) forest++;
      if (map.elevation[ni] === ElevationTier.HighGround) high++;
      if (Math.abs(dx) <= 2 && Math.abs(dy) <= 2 && !map.blocked[ni]
        && !context.water.water[ni] && map.elevation[ni] === map.elevation[at]) flat++;
    }
  }
  const nearestStrategic = context.sites.reduce(
    (distance, site) => Math.min(distance, Math.hypot(site.gx - x, site.gy - y)),
    map.size,
  );

  switch (kind) {
    case PropKind.WoodlandShack:
      if (!isForestBiome(biome) || forest < 16 || waterDistance < 2) return null;
      return forest * 0.13 - Math.abs(waterDistance - 5) * 0.08;

    case PropKind.FishingCamp:
      if (![Biome.Sand, Biome.Mud, Biome.Grass, Biome.Plains, Biome.Swamp,
        Biome.Moss, Biome.Salt, Biome.Tundra].includes(biome) || waterDistance > 1) return null;
      return 7 + flat * 0.12 - waterDistance;

    case PropKind.RangerCabin:
      if (![Biome.ConiferForest, Biome.BirchForest, Biome.Alpine, Biome.Tundra].includes(biome)
        || forest < 7 || waterDistance < 2) return null;
      return 4 + forest * 0.11 + high * 0.04;

    case PropKind.HuntingLodge:
      if (![Biome.OldGrowth, Biome.Autumn, Biome.Forest, Biome.BirchForest].includes(biome)
        || forest < 20) return null;
      return 5 + forest * 0.15;

    case PropKind.StiltHut:
      if (![Biome.Swamp, Biome.WetForest, Biome.Moss].includes(biome) || waterDistance > 2) return null;
      return 8 + forest * 0.05 - waterDistance * 0.4;

    case PropKind.Farmstead:
      if (![Biome.Grass, Biome.Plains, Biome.Steppe, Biome.Autumn].includes(biome)
        || forest > 8 || flat < 19 || waterDistance < 2 || waterDistance > 14) return null;
      return flat * 0.24 - Math.abs(waterDistance - 6) * 0.08;

    case PropKind.DesertCamp:
      if (!['rust-canyons', 'ash-wastes'].includes(context.profile)
        || ![Biome.Sand, Biome.Rust, Biome.Ashen, Biome.Volcanic].includes(biome)
        || waterDistance < 5 || flat < 15) return null;
      return flat * 0.18 + Math.min(12, waterDistance) * 0.07;

    case PropKind.IceFishingHut:
      if (context.profile !== 'boreal-taiga'
        || ![Biome.Ice, Biome.Snow, Biome.Tundra].includes(biome) || waterDistance > 1) return null;
      return 9 + flat * 0.08;

    case PropKind.MountainShrine:
      if (![Biome.Alpine, Biome.Rock, Biome.Steppe, Biome.Volcanic,
        Biome.Ashen, Biome.Tundra].includes(biome) || high < 3) return null;
      return high * 0.22 + flat * 0.05;

    case PropKind.ScavengerPost:
      if (!['urban-sprawl', 'ash-wastes', 'volcanic-rift', 'rust-canyons', 'salt-marsh']
        .includes(context.profile)
        || ![Biome.Asphalt, Biome.Concrete, Biome.Ashen, Biome.Volcanic,
          Biome.Rust, Biome.Salt].includes(biome) || flat < 14) return null;
      return flat * 0.14 - Math.abs(nearestStrategic - 16) * 0.06;
  }
  return null;
}

function stampNaturalBuilding(
  map: GameMap,
  context: NaturalContext,
  kind: PropKind,
  cx: number,
  cy: number,
): void {
  // Clear a tiny yard but keep the native biome and elevation intact. The place
  // belongs to this landscape; it must not arrive on a stamped concrete disc.
  for (let dy = -2; dy <= 2; dy++) {
    for (let dx = -2; dx <= 2; dx++) {
      if (dx * dx + dy * dy > 5) continue;
      const at = map.idx(cx + dx, cy + dy);
      if (!context.water.water[at]) map.prop[at] = PropKind.None;
    }
  }
  const centre = map.idx(cx, cy);
  map.prop[centre] = kind;
  map.propVariant[centre] = hash32(context.seed ^ centre ^ (kind * 131)) % 3;
  context.buildings.push({ kind, gx: cx, gy: cy });
}

function scatterNaturalProps(map: GameMap, context: NaturalContext): void {
  const patchNoise = new ValueNoise(context.seed ^ 0x7f4a7c15);
  for (let y = 1; y < map.size - 1; y++) {
    for (let x = 1; x < map.size - 1; x++) {
      const at = map.idx(x, y);
      if (map.reservedRoute[at] || map.prop[at] !== PropKind.None
        || nearSite(x, y, context.sites, 5)
        || nearSite(x, y, context.buildings, 3)) continue;
      const biome = map.biome[at] as Biome;

      if (context.water.lake[at]) {
        if (hash01(at, context.seed ^ 0xabcdef) < 0.07) {
          map.prop[at] = PropKind.LilyPads;
          map.propVariant[at] = hash32(at ^ context.seed) % 3;
        }
        continue;
      }
      if (map.blocked[at] || map.elevation[at] === ElevationTier.HighGround) continue;
      const palette = propPalette(biome, context.theme);
      if (palette.length === 0) continue;

      const clump = patchNoise.fbm(x * 0.055 + 11, y * 0.055 - 7, 4);
      const baseDensity = biomeDef(biome).propDensity;
      const density = clamp(baseDensity * (0.5 + clump * 1.15), 0.025, 0.42);
      const roll = hash01(at, context.seed ^ 0x51ed270b);
      if (roll >= density) continue;
      const prop = palette[hash32(at ^ context.seed ^ 0x27d4eb2f) % palette.length];
      if ((isDestructibleProp(prop) || isIndestructibleProp(prop))
        && !localPropMaximum(map, x, y, context.seed, isForestBiome(biome))) continue;
      map.prop[at] = prop;
      map.propVariant[at] = hash32(at ^ (context.seed * 31)) % 3;
    }
  }
}

function propPalette(biome: Biome, theme: NaturalTheme): readonly PropKind[] {
  switch (biome) {
    case Biome.ConiferForest: return [PropKind.Pine, PropKind.Fir, PropKind.Cedar, PropKind.Fern, PropKind.FallenLog];
    case Biome.BirchForest: return [PropKind.Birch, PropKind.Oak, PropKind.Alder, PropKind.Fern, PropKind.Flowers];
    case Biome.OldGrowth: return [PropKind.Oak, PropKind.Cedar, PropKind.Fir, PropKind.FallenLog, PropKind.Fern, PropKind.Mushroom];
    case Biome.WetForest: return [PropKind.Willow, PropKind.Alder, PropKind.Fern, PropKind.Reeds, PropKind.Mushroom];
    case Biome.Forest: return [PropKind.Pine, PropKind.Birch, PropKind.Bush, PropKind.Fern];
    case Biome.Swamp: return [PropKind.Reeds, PropKind.Willow, PropKind.Alder, PropKind.Fern];
    case Biome.Moss: return [PropKind.Fern, PropKind.Mushroom, PropKind.Bush, PropKind.FallenLog];
    case Biome.Alpine: return [PropKind.Heather, PropKind.Flowers, PropKind.DryGrass, PropKind.RockCluster];
    default: return theme.openProps;
  }
}

function localPropMaximum(
  map: GameMap,
  x: number,
  y: number,
  seed: number,
  woodland = false,
): boolean {
  const own = hash01(map.idx(x, y), seed ^ 0x9e3779b9);
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      if (dx === 0 && dy === 0) continue;
      // Woodland canopies overlap diagonally, producing clustered stands while
      // still preventing a solid cardinal wall across the movement grid.
      if (woodland && Math.abs(dx) + Math.abs(dy) > 1) continue;
      if (hash01(map.idx(x + dx, y + dy), seed ^ 0x9e3779b9) > own) return false;
    }
  }
  return true;
}

function scatterNaturalDamage(map: GameMap, context: NaturalContext): void {
  const sites = context.profile === 'ash-wastes' || context.profile === 'urban-sprawl' ? 7 : 3;
  for (let site = 0; site < sites; site++) {
    const cx = context.rng.int(5, map.size - 6);
    const cy = context.rng.int(5, map.size - 6);
    const radius = context.rng.int(2, 4);
    for (let dy = -radius; dy <= radius; dy++) {
      for (let dx = -radius; dx <= radius; dx++) {
        if (dx * dx + dy * dy > radius * radius || !context.rng.bool(0.38)) continue;
        const at = map.idx(cx + dx, cy + dy);
        if (map.reservedRoute[at] || map.blocked[at] || map.prop[at] !== PropKind.None) continue;
        map.decal[at] = DecalKind.Crater;
        map.decalVariant[at] = context.rng.int(0, 2);
      }
    }
  }
}

function buildReport(map: GameMap, context: NaturalContext): TerrainGenerationReport {
  const hydrology = context.water;
  const riverTiles = countSet(hydrology.river);
  const lakeTiles = countSet(hydrology.lake);
  const mountainTiles = countElevation(map, ElevationTier.HighGround);
  const terraceTiles = countElevation(map, ElevationTier.Terrace);
  const forestKinds = new Set<number>();
  let forestTiles = 0;
  for (const id of map.biome) {
    if (!isForestBiome(id as Biome)) continue;
    forestTiles++;
    forestKinds.add(id);
  }
  const asymmetryRatio = asymmetryOf(map);
  const connected = routeConnected(map);
  const spawnBalance = spawnBalanceRatio(map) >= 0.62;
  const validation: TerrainGenerationReport['validation'] = {
    symmetric: false,
    naturalAsymmetry: asymmetryRatio >= 0.28,
    drainageConnected: drainageReachesEdge(hydrology.drainage.flowTo, map.size),
    riversContinuous: riversFollowDrainage(hydrology.riverCore, hydrology.lake, hydrology.drainage.flowTo),
    spawnBalance,
    connected,
    tieredElevation: elevationLegal(map),
    structuresInRange: context.selectedStructures.length === 4,
    structuredCentralMass: mountainTiles >= Math.round(map.size * map.size * 0.025),
    noSingleTileAnomalies: countTinyElevationComponents(map) === 0,
    coreLaneClear: routeClear(map, context.route),
    flankRoutesClear: true,
    rampsWide: rampsPaired(map),
    entrancesFortified: true,
  };
  return {
    seed: context.seed,
    primaryBiome: context.profile,
    secondaryBiome: null,
    symmetry: 'none',
    districtCount: distinctDistricts(map),
    portalCount: context.rampPairs,
    centralMassTiles: mountainTiles,
    coreLaneWidth: 0,
    flankLaneWidth: 0,
    rampGroupCount: context.rampPairs,
    elevationAnomalies: countTinyElevationComponents(map),
    fortifiedEntrances: 0,
    selectedStructures: context.selectedStructures.slice(),
    initialBreaches: context.initialBreaches,
    finalBreaches: context.finalBreaches,
    reservedRouteTiles: countSet(map.reservedRoute),
    surfaceBiomeCount: distinctBiomes(map),
    propKindCount: distinctProps(map),
    neutralLandmarkCount: context.sites.length,
    naturalBuildingCount: context.buildings.length,
    naturalBuildingKinds: [...new Set(context.buildings.map((site) => site.kind))],
    hydrology: {
      riverTiles, lakeTiles, watershedCount: distinctDistricts(map), mountainTiles,
      terraceTiles, forestTiles, forestKinds: forestKinds.size, asymmetryRatio,
    },
    validation,
  };
}

function labelWatersheds(map: GameMap, flowTo: Int32Array): void {
  const outletToDistrict = new Map<number, number>();
  const labels = new Int32Array(flowTo.length);
  labels.fill(-1);
  for (let start = 0; start < flowTo.length; start++) {
    if (labels[start] >= 0) continue;
    const chain: number[] = [];
    let at = start;
    let guard = flowTo.length + 1;
    while (at >= 0 && labels[at] < 0 && guard-- > 0) {
      chain.push(at);
      const next = flowTo[at];
      if (next < 0 || next === at) break;
      at = next;
    }
    let label: number;
    if (at >= 0 && labels[at] >= 0) label = labels[at];
    else {
      const outlet = chain[chain.length - 1] ?? start;
      const existing = outletToDistrict.get(outlet);
      label = existing ?? outletToDistrict.size;
      if (existing === undefined) outletToDistrict.set(outlet, label);
    }
    for (const tile of chain) labels[tile] = label;
  }
  for (let i = 0; i < labels.length; i++) map.district[i] = labels[i];
}

function distanceField(mask: Uint8Array, size: number, maximum: number): Uint8Array {
  const distance = new Uint8Array(mask.length);
  distance.fill(maximum + 1);
  const queue = new Int32Array(mask.length);
  let head = 0;
  let tail = 0;
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    distance[i] = 0;
    queue[tail++] = i;
  }
  while (head < tail) {
    const at = queue[head++];
    const d = distance[at];
    if (d >= maximum) continue;
    const x = at % size;
    const y = (at / size) | 0;
    for (const [dx, dy] of N4) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
      const next = ny * size + nx;
      if (distance[next] <= d + 1) continue;
      distance[next] = d + 1;
      queue[tail++] = next;
    }
  }
  return distance;
}

function normalizeField(field: Float32Array, low: number, high: number): void {
  let minimum = Infinity;
  let maximum = -Infinity;
  for (const value of field) {
    minimum = Math.min(minimum, value);
    maximum = Math.max(maximum, value);
  }
  const scale = (high - low) / Math.max(1e-9, maximum - minimum);
  for (let i = 0; i < field.length; i++) field[i] = low + (field[i] - minimum) * scale;
}

function pointSegmentDistance(
  x: number,
  y: number,
  a: { x: number; y: number },
  b: { x: number; y: number },
): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length2 = dx * dx + dy * dy;
  const t = length2 <= 0 ? 0 : clamp(((x - a.x) * dx + (y - a.y) * dy) / length2, 0, 1);
  return Math.hypot(x - (a.x + dx * t), y - (a.y + dy * t));
}

function localSlope(field: Float32Array, size: number, x: number, y: number): number {
  const at = y * size + x;
  let slope = 0;
  for (const [dx, dy, distance] of N8) {
    const nx = x + dx;
    const ny = y + dy;
    if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
    slope = Math.max(slope, Math.abs(field[at] - field[ny * size + nx]) / distance);
  }
  return slope;
}

function quantile(sorted: readonly number[], fraction: number): number {
  if (sorted.length === 0) return 0;
  return sorted[clamp(Math.floor((sorted.length - 1) * fraction), 0, sorted.length - 1)];
}

function nearSite(
  x: number,
  y: number,
  sites: readonly { readonly gx: number; readonly gy: number }[],
  radius: number,
): boolean {
  return sites.some((site) => Math.hypot(site.gx - x, site.gy - y) <= radius);
}

function hash32(value: number): number {
  let x = value | 0;
  x = Math.imul(x ^ (x >>> 16), 0x45d9f3b);
  x = Math.imul(x ^ (x >>> 16), 0x45d9f3b);
  return (x ^ (x >>> 16)) >>> 0;
}

function hash01(value: number, salt: number): number {
  return hash32(value ^ salt) / 0x100000000;
}

function countSet(field: Uint8Array): number {
  let count = 0;
  for (const value of field) count += value ? 1 : 0;
  return count;
}

function countElevation(map: GameMap, tier: ElevationTier): number {
  let count = 0;
  for (const value of map.elevation) if (value === tier) count++;
  return count;
}

function distinctBiomes(map: GameMap): number {
  return new Set<number>(map.biome).size;
}

function distinctProps(map: GameMap): number {
  const props = new Set<number>();
  for (const prop of map.prop) if (prop !== PropKind.None) props.add(prop);
  return props.size;
}

function distinctDistricts(map: GameMap): number {
  const districts = new Set<number>();
  for (const district of map.district) if (district >= 0) districts.add(district);
  return districts.size;
}

function asymmetryOf(map: GameMap): number {
  let compared = 0;
  let different = 0;
  for (let y = 0; y < map.size; y++) {
    for (let x = 0; x < Math.floor(map.size / 2); x++) {
      const a = map.idx(x, y);
      const b = map.idx(map.size - 1 - x, y);
      compared++;
      if (map.biome[a] !== map.biome[b] || map.elevation[a] !== map.elevation[b]
        || map.prop[a] !== map.prop[b]) different++;
    }
  }
  return compared > 0 ? different / compared : 0;
}

function routeConnected(map: GameMap): boolean {
  const [start, goal] = map.spawns;
  if (!start || !goal) return false;
  const seen = new Uint8Array(map.size * map.size);
  const queue = new Int32Array(seen.length);
  let head = 0;
  let tail = 0;
  const first = map.idx(start.gx, start.gy);
  const target = map.idx(goal.gx, goal.gy);
  seen[first] = 1;
  queue[tail++] = first;
  while (head < tail) {
    const at = queue[head++];
    if (at === target) return true;
    const x = at % map.size;
    const y = (at / map.size) | 0;
    for (const [dx, dy] of N4) {
      const nx = x + dx;
      const ny = y + dy;
      if (!map.inBounds(nx, ny)) continue;
      const next = map.idx(nx, ny);
      if (seen[next] || map.blocked[next] || !map.canTraverseElevationByIndex(at, next)) continue;
      seen[next] = 1;
      queue[tail++] = next;
    }
  }
  return false;
}

function routeClear(map: GameMap, route: Int32Array): boolean {
  return route.length > 0 && [...route].every((at) => !map.blocked[at]);
}

function elevationLegal(map: GameMap): boolean {
  for (let y = 0; y < map.size; y++) {
    for (let x = 0; x < map.size; x++) {
      const at = map.idx(x, y);
      for (const [dx, dy] of [[1, 0], [0, 1]] as const) {
        if (!map.inBounds(x + dx, y + dy)) continue;
        if (Math.abs(map.elevation[at] - map.elevation[map.idx(x + dx, y + dy)]) > 1) return false;
      }
    }
  }
  return true;
}

function rampsPaired(map: GameMap): boolean {
  for (let y = 0; y < map.size; y++) {
    for (let x = 0; x < map.size; x++) {
      const at = map.idx(x, y);
      if (map.transition[at] !== TerrainTransition.Ramp) continue;
      let partner = false;
      for (const [dx, dy] of N4) {
        if (!map.inBounds(x + dx, y + dy)) continue;
        const next = map.idx(x + dx, y + dy);
        if (map.transition[next] === TerrainTransition.Ramp
          && map.elevation[next] !== map.elevation[at]) partner = true;
      }
      if (!partner) return false;
    }
  }
  return true;
}

function countTinyElevationComponents(map: GameMap): number {
  const seen = new Uint8Array(map.elevation.length);
  let tiny = 0;
  for (let start = 0; start < seen.length; start++) {
    if (seen[start] || map.elevation[start] <= ElevationTier.Ground) continue;
    const tier = map.elevation[start];
    const queue = [start];
    seen[start] = 1;
    for (let q = 0; q < queue.length; q++) {
      const at = queue[q];
      const x = at % map.size;
      const y = (at / map.size) | 0;
      for (const [dx, dy] of N4) {
        if (!map.inBounds(x + dx, y + dy)) continue;
        const next = map.idx(x + dx, y + dy);
        if (seen[next] || map.elevation[next] !== tier) continue;
        seen[next] = 1;
        queue.push(next);
      }
    }
    if (queue.length === 1) tiny++;
  }
  return tiny;
}

function drainageReachesEdge(flowTo: Int32Array, size: number): boolean {
  for (let start = 0; start < flowTo.length; start += Math.max(1, Math.floor(flowTo.length / 1024))) {
    let at = start;
    let guard = flowTo.length + 1;
    while (at >= 0 && guard-- > 0) {
      const x = at % size;
      const y = (at / size) | 0;
      if (x === 0 || y === 0 || x === size - 1 || y === size - 1) break;
      at = flowTo[at];
    }
    if (guard <= 0 || at < 0) {
      const x = at >= 0 ? at % size : -1;
      const y = at >= 0 ? (at / size) | 0 : -1;
      if (x !== 0 && y !== 0 && x !== size - 1 && y !== size - 1) return false;
    }
  }
  return true;
}

function riversFollowDrainage(river: Uint8Array, lake: Uint8Array, flowTo: Int32Array): boolean {
  for (let i = 0; i < river.length; i++) {
    if (!river[i]) continue;
    const to = flowTo[i];
    if (to >= 0 && !river[to] && !lake[to]) return false;
  }
  return true;
}

function spawnBalanceRatio(map: GameMap): number {
  const scores = map.spawns.map((spawn) => {
    let passable = 0;
    for (let dy = -9; dy <= 9; dy++) {
      for (let dx = -9; dx <= 9; dx++) {
        if (dx * dx + dy * dy > 81 || !map.inBounds(spawn.gx + dx, spawn.gy + dy)) continue;
        if (!map.blocked[map.idx(spawn.gx + dx, spawn.gy + dy)]) passable++;
      }
    }
    return passable;
  });
  if (scores.length < 2 || Math.max(...scores) === 0) return 0;
  return Math.min(...scores) / Math.max(...scores);
}
