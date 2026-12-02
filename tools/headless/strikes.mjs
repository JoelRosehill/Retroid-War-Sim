/**
 * Does Strike Command arm, and does it change anything?
 *
 *   node tools/headless/strikes.mjs 2024 --minutes 60
 *
 * Reports when the department switched on, what it built, what it fired and what
 * the armies were doing either side of that — the question being whether the
 * safeguard actually breaks a deadlock or merely makes a noise in one.
 */
import { createServer } from 'vite';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const SEED = Number(process.argv[2] ?? 2024);
const minutesArg = process.argv.indexOf('--minutes');
const MINUTES = minutesArg > 0 ? Number(process.argv[minutesArg + 1]) : 60;

globalThis.localStorage ??= {
  getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {},
};

const server = await createServer({
  root, logLevel: 'error',
  server: { middlewareMode: true, hmr: false },
  resolve: { alias: { 'pixi.js': resolve(here, 'pixi-stub.js') } },
  plugins: [{
    name: 'headless-stubs', enforce: 'pre',
    resolveId: (id) => (/(^|[\\/])render[\\/]SpriteLibrary(\.ts)?$/.test(id)
      ? resolve(here, 'sprites-stub.js') : null),
  }],
});
const load = (p) => server.ssrLoadModule(p);

try {
  const [{ World }, { AIController }, { PROFILES }, { generateMap },
    { resolveMapPlan }, { seedBases, seedOutposts }, config] = await Promise.all([
      load('/src/systems/World.ts'), load('/src/ai/AIController.ts'),
      load('/src/ai/Profiles.ts'), load('/src/map/MapGenerator.ts'),
      load('/src/map/PlanSource.ts'), load('/src/systems/Bootstrap.ts'),
      load('/src/core/Config.ts'),
    ]);
  const { SpriteLibrary } = await load('/src/render/SpriteLibrary.ts');
  const { TerrainRenderer } = await load('/src/render/TerrainRenderer.ts');

  const sprites = await SpriteLibrary.bake(0, () => {});
  const DT = config.SIM_DT ?? 1 / 30;
  const plan = resolveMapPlan(SEED);
  const map = generateMap({ size: 96, seed: SEED, plan: plan.plan, source: plan.source });
  const world = new World(map, sprites, new TerrainRenderer(map, sprites), SEED);
  const flip = ((SEED >>> 3) & 1) === 1;
  const profiles = flip ? [PROFILES[1], PROFILES[0]] : [PROFILES[0], PROFILES[1]];
  const agents = [
    new AIController(world, 0, profiles[0], SEED + 11),
    new AIController(world, 1, profiles[1], SEED + 29),
  ];
  seedBases(world);
  seedOutposts(world);
  world.analyseTerrain();

  const log = [];
  const armedAt = [null, null];
  const siloAt = [null, null];
  const orbitalAt = [null, null];
  let peakUnits = 0;
  const ticks = Math.round((MINUTES * 60) / DT);

  for (let i = 0; i < ticks && world.winner === null; i++) {
    world.update(DT);
    for (const a of agents) a.update(DT);
    peakUnits = Math.max(peakUnits, world.unitCount(0) + world.unitCount(1));

    for (const team of [0, 1]) {
      const s = agents[team].strike.snapshot();
      if (s.armed && armedAt[team] === null) {
        armedAt[team] = world.elapsed;
        log.push(`${(world.elapsed / 60).toFixed(1)}m  team ${team} STRIKE COMMAND ARMED `
          + `(${world.unitCount(0)}v${world.unitCount(1)} in the field)`);
      }
      if (s.hasSilo && siloAt[team] === null) {
        siloAt[team] = world.elapsed;
        log.push(`${(world.elapsed / 60).toFixed(1)}m  team ${team} silo operational`);
      }
      if (s.orbitalReady && orbitalAt[team] === null) {
        orbitalAt[team] = world.elapsed;
        log.push(`${(world.elapsed / 60).toFixed(1)}m  team ${team} ORBITAL ONLINE`);
      }
    }
  }

  console.log(`\n  seed ${SEED} — ran ${(world.elapsed / 60).toFixed(1)} min, `
    + `winner ${world.winner === null ? 'NONE (timeout)' : `team ${world.winner}`}`);
  console.log(`  peak army on the map: ${peakUnits}\n`);
  for (const line of log) console.log(`  ${line}`);
  console.log('');
  for (const team of [0, 1]) {
    const s = agents[team].strike.snapshot();
    console.log(`  team ${team}: ${s.why} · silo ${s.hasSilo} · orbital ${s.orbitalReady}`
      + ` · ${s.missilesFired} missiles · ${s.orbitalsFired} orbital strikes`);
  }
  const hq = [0, 1].map((t) => {
    const b = world.structuresOf(t).find((x) => x.asBuilding()?.isHeadquarters);
    return b ? b.healthFraction : 0;
  });
  console.log(`  headquarters health: ${hq[0].toFixed(2)} / ${hq[1].toFixed(2)}\n`);
} finally {
  await server.close();
}
