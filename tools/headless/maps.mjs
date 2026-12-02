/**
 * What do the generated maps actually look like?
 *
 * Water style, water coverage, how many crossings the chokepoint finder can see,
 * and whether the two bases are connected on foot — for a run of seeds at once.
 * Written because every procedural map used to be a river down the middle, and
 * "the maps are all the same" is a claim worth being able to check rather than
 * argue about.
 *
 *   node tools/headless/maps.mjs 20        # first 20 seeds
 *   node tools/headless/maps.mjs 4471 88   # named seeds
 */
import { createServer } from 'vite';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

/*
 * The repo, found rather than typed.
 *
 * This was an absolute path to one developer's home directory, which meant the
 * probe could only ever run on the machine it was written on — everywhere else
 * it failed with `Failed to load url /src/...`, which reads like the source is
 * missing rather than like the root is wrong.
 */
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const tools = resolve(root, 'tools/headless');

const args = process.argv.slice(2).map(Number);
const SEEDS = args.length === 1
  ? Array.from({ length: args[0] }, (_, i) => i + 1)
  : args;

globalThis.localStorage ??= {
  getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {},
};

const server = await createServer({
  root,
  logLevel: 'error',
  server: { middlewareMode: true, hmr: false },
  resolve: { alias: { 'pixi.js': resolve(tools, 'pixi-stub.js') } },
  plugins: [{
    name: 'headless-stubs',
    enforce: 'pre',
    resolveId: (id) => (/(^|[\\/])render[\\/]SpriteLibrary(\.ts)?$/.test(id)
      ? resolve(tools, 'sprites-stub.js') : null),
  }],
});

const load = (p) => server.ssrLoadModule(p);

try {
  const [{ World }, { generateMap }, { resolveMapPlan }, { seedBases, seedOutposts }]
    = await Promise.all([
      load('/src/systems/World.ts'),
      load('/src/map/MapGenerator.ts'),
      load('/src/map/PlanSource.ts'),
      load('/src/systems/Bootstrap.ts'),
    ]);
  const { SpriteLibrary } = await load('/src/render/SpriteLibrary.ts');
  const { TerrainRenderer } = await load('/src/render/TerrainRenderer.ts');
  const sprites = await SpriteLibrary.bake(0, () => {});

  const tally = {};
  const rows = [];

  for (const seed of SEEDS) {
    const plan = resolveMapPlan(seed);
    const map = generateMap({ size: 96, seed, plan: plan.plan, source: plan.source });
    const world = new World(map, sprites, new TerrainRenderer(map, sprites), seed);
    seedBases(world);
    seedOutposts(world);
    world.analyseTerrain();

    let water = 0;
    for (let i = 0; i < map.size * map.size; i++) if (map.isWater(i % map.size, (i / map.size) | 0)) water++;

    const a = world.homePosition(0);
    const b = world.homePosition(1);
    const style = plan.plan.summary.split('—')[0].trim().split(',')[0];

    tally[style] = (tally[style] ?? 0) + 1;
    // Outposts pay for research. A map that places none leaves both sides at
    // zero tech for the whole match, which is a silent way to lose a war.
    const reachableOutposts = world.outposts.filter((o) =>
      world.sameLandmass(a.gx, a.gy, o.centreX, o.centreY)
      && world.sameLandmass(b.gx, b.gy, o.centreX, o.centreY)).length;
    rows.push({
      seed,
      style,
      waterPct: +(water / (map.size * map.size) * 100).toFixed(1),
      rivers: plan.plan.rivers.length,
      crossings: world.chokepoints.length,
      outposts: world.outposts.length,
      bothCanReach: reachableOutposts,
      connected: world.sameLandmass(a.gx, a.gy, b.gx, b.gy),
    });
  }

  console.table(rows);
  console.log('styles:', JSON.stringify(tally));
  console.log('disconnected maps:', rows.filter((r) => !r.connected).length, '/', rows.length);
  console.log('mean crossings:',
    (rows.reduce((n, r) => n + r.crossings, 0) / rows.length).toFixed(1));
} finally {
  await server.close();
}
