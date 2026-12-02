/** Deterministic acceptance sweep for the asymmetric hydrology terrain generator. */
import { createServer } from 'vite';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const requestedSeeds = process.argv.slice(2).map(Number).filter(Number.isFinite);
const seeds = requestedSeeds.length > 0
  ? requestedSeeds
  : [...Array.from({ length: 20 }, (_, index) => index), 4471, 1337];
const sizes = [72, 96, 128, 160, 208];
const richForestProfiles = new Set([
  'boreal-taiga', 'neon-swamp', 'temperate-frontier', 'autumn-highlands', 'salt-marsh',
]);

globalThis.localStorage ??= {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
  clear: () => {},
};

const server = await createServer({
  root,
  configFile: false,
  appType: 'custom',
  logLevel: 'error',
  server: { middlewareMode: true, hmr: false },
  optimizeDeps: { noDiscovery: true },
  resolve: { alias: { 'pixi.js': resolve(here, 'pixi-stub.js') } },
});

try {
  const [{ generateMap }, { resolveMapPlan }, { NATURAL_BUILDING_KINDS }] = await Promise.all([
    server.ssrLoadModule('/src/map/MapGenerator.ts'),
    server.ssrLoadModule('/src/map/PlanSource.ts'),
    server.ssrLoadModule('/src/map/BiomeTypes.ts'),
  ]);

  const failures = [];
  const profiles = new Map();
  const metrics = {
    rivers: [], lakes: [], mountains: [], terraces: [], forests: [], asymmetry: [],
    watersheds: [], portals: [], breaches: [], surfaces: [], props: [], landmarks: [],
    naturalBuildings: [],
  };
  const naturalBuildingSet = new Set(NATURAL_BUILDING_KINDS);
  const seenNaturalBuildings = new Set();
  const naturalBuildingSamples = new Map();

  for (const size of sizes) {
    for (const seed of seeds) {
      const resolved = resolveMapPlan(seed, true);
      const map = generateMap({ size, seed, plan: resolved.plan, source: 'procedural' });
      const report = map.generationReport;
      const fail = (problem) => failures.push({ size, seed, problem });
      if (!report) {
        fail('missing generation report');
        continue;
      }
      const h = report.hydrology;
      if (!h) {
        fail('missing hydrology report');
        continue;
      }
      const profile = profiles.get(report.primaryBiome) ?? {
        maps: 0, riverTiles: 0, lakeTiles: 0, forestTiles: 0,
        forestKinds: Infinity, mountainTiles: 0,
      };
      profile.maps++;
      profile.riverTiles += h.riverTiles;
      profile.lakeTiles += h.lakeTiles;
      profile.forestTiles += h.forestTiles;
      profile.forestKinds = Math.min(profile.forestKinds, h.forestKinds);
      profile.mountainTiles += h.mountainTiles;
      profiles.set(report.primaryBiome, profile);

      metrics.rivers.push(h.riverTiles);
      metrics.lakes.push(h.lakeTiles);
      metrics.mountains.push(h.mountainTiles);
      metrics.terraces.push(h.terraceTiles);
      metrics.forests.push(h.forestTiles);
      metrics.asymmetry.push(h.asymmetryRatio);
      metrics.watersheds.push(h.watershedCount);
      metrics.portals.push(report.portalCount);
      metrics.breaches.push(report.initialBreaches + report.finalBreaches);
      metrics.surfaces.push(report.surfaceBiomeCount);
      metrics.props.push(report.propKindCount);
      metrics.landmarks.push(report.neutralLandmarkCount);
      const buildings = [];
      for (let at = 0; at < map.prop.length; at++) {
        const kind = map.prop[at];
        if (!naturalBuildingSet.has(kind)) continue;
        buildings.push({ at, kind, x: at % map.size, y: (at / map.size) | 0 });
        seenNaturalBuildings.add(kind);
        const x = at % map.size;
        const y = (at / map.size) | 0;
        const margin = Math.min(x, y, map.size - 1 - x, map.size - 1 - y);
        const sample = naturalBuildingSamples.get(kind);
        // Keep the most central occurrence so a visual-audit camera can frame
        // the site without being clamped against the edge of the world.
        if (!sample || margin > sample.margin) {
          naturalBuildingSamples.set(kind, { seed, size, x, y, margin });
        }
        if (map.reservedRoute[at]) fail(`natural building ${kind} on reserved route`);
      }
      metrics.naturalBuildings.push(buildings.length);
      if (report.naturalBuildingCount !== buildings.length) {
        fail(`natural building report ${report.naturalBuildingCount} != ${buildings.length}`);
      }
      for (let a = 0; a < buildings.length; a++) {
        for (let b = a + 1; b < buildings.length; b++) {
          if (Math.hypot(buildings[a].x - buildings[b].x, buildings[a].y - buildings[b].y) < 9.5) {
            fail(`natural buildings overlap at ${buildings[a].x},${buildings[a].y}`);
          }
        }
      }

      if (report.symmetry !== 'none') fail(`symmetry mode is ${report.symmetry}`);
      if (exactlyMirrored(map)) fail('map is exactly mirrored');
      if (report.validation.symmetric !== false) fail('legacy symmetric flag is true');
      for (const check of [
        'naturalAsymmetry', 'drainageConnected', 'riversContinuous', 'spawnBalance',
        'connected', 'tieredElevation', 'structuresInRange', 'structuredCentralMass',
        'noSingleTileAnomalies', 'coreLaneClear', 'rampsWide',
      ]) {
        if (report.validation[check] !== true) fail(check);
      }
      if (h.asymmetryRatio < 0.28) fail(`weak asymmetry ${h.asymmetryRatio.toFixed(3)}`);
      if (h.riverTiles < Math.round(size * 0.55)) fail(`too few river tiles ${h.riverTiles}`);
      if (h.riverTiles > Math.round(size * size * 0.075)) fail(`too many river tiles ${h.riverTiles}`);
      if (h.lakeTiles === 0) fail('no lake tiles');
      if (h.lakeTiles > Math.round(size * size * 0.09)) fail(`too many lake tiles ${h.lakeTiles}`);
      if (h.mountainTiles < Math.round(size * size * 0.025)) fail(`too few mountain tiles ${h.mountainTiles}`);
      if (report.selectedStructures.length !== 4 || report.neutralLandmarkCount !== 4) {
        fail(`neutral landmark count ${report.neutralLandmarkCount}`);
      }
      if (report.surfaceBiomeCount < 5) fail(`surface variety ${report.surfaceBiomeCount}`);
      if (report.propKindCount < 5) fail(`prop variety ${report.propKindCount}`);
      if (richForestProfiles.has(report.primaryBiome)) {
        if (h.forestTiles < Math.round(size * size * 0.025)) fail(`too little forest ${h.forestTiles}`);
        if (h.forestKinds < 2) fail(`forest ecologies ${h.forestKinds}`);
      }
    }
  }

  if (requestedSeeds.length === 0) {
    for (const kind of NATURAL_BUILDING_KINDS) {
      if (!seenNaturalBuildings.has(kind)) failures.push({ size: 0, seed: 0, problem: `natural building ${kind} never spawned` });
    }
  }

  // Same seed, size and profile must produce byte-identical terrain.
  for (const seed of seeds.slice(0, 10)) {
    const resolved = resolveMapPlan(seed, true);
    const a = generateMap({ size: 96, seed, plan: resolved.plan, source: 'procedural' });
    const b = generateMap({ size: 96, seed, plan: resolved.plan, source: 'procedural' });
    for (const field of ['biome', 'elevation', 'transition', 'prop', 'decal', 'district']) {
      if (!sameTypedArray(a[field], b[field])) {
        failures.push({ size: 96, seed, problem: `non-deterministic ${field}` });
      }
    }
  }

  const result = {
    maps: sizes.length * seeds.length,
    sizes,
    seeds,
    profiles: Object.fromEntries([...profiles.entries()].sort().map(([name, stat]) => [name, {
      maps: stat.maps,
      averageRiverTiles: round(stat.riverTiles / stat.maps),
      averageLakeTiles: round(stat.lakeTiles / stat.maps),
      averageForestTiles: round(stat.forestTiles / stat.maps),
      minimumForestKinds: Number.isFinite(stat.forestKinds) ? stat.forestKinds : 0,
      averageMountainTiles: round(stat.mountainTiles / stat.maps),
    }])),
    ranges: Object.fromEntries(Object.entries(metrics).map(([name, values]) => [name, range(values)])),
    naturalBuildingKindsSeen: [...seenNaturalBuildings].sort((a, b) => a - b),
    naturalBuildingSamples: Object.fromEntries([...naturalBuildingSamples.entries()]
      .sort(([a], [b]) => a - b)),
    failureCount: failures.length,
    failures: failures.slice(0, 200),
  };
  console.log(JSON.stringify(result, null, 2));
  if (failures.length > 0) process.exitCode = 1;
} finally {
  await server.close();
}

function exactlyMirrored(map) {
  for (let y = 0; y < map.size; y++) {
    for (let x = 0; x < Math.floor(map.size / 2); x++) {
      const a = map.idx(x, y);
      const b = map.idx(map.size - 1 - x, y);
      if (map.biome[a] !== map.biome[b] || map.elevation[a] !== map.elevation[b]
        || map.prop[a] !== map.prop[b]) return false;
    }
  }
  return true;
}

function sameTypedArray(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function range(values) {
  if (values.length === 0) return { min: 0, average: 0, max: 0 };
  return {
    min: round(Math.min(...values)),
    average: round(values.reduce((sum, value) => sum + value, 0) / values.length),
    max: round(Math.max(...values)),
  };
}

function round(value) {
  return Math.round(value * 1000) / 1000;
}
