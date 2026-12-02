/**
 * How many ways across are there, and how many does the AI know about?
 *
 *   node tools/headless/crossings.mjs 88 4471 1337
 *
 * `analyseTerrain` runs one A* between the bases and looks for narrow places
 * along that single road, so every crossing the strategic layer knows about lies
 * on the shortest path. This finds the others the honest way: block the route
 * that was found, ask the pathfinder again, and see whether it comes back with a
 * different way round. Each answer is a crossing that exists on the map and that
 * nothing in the game can currently anchor a plan on.
 */
import { createServer } from 'vite';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const SEEDS = process.argv.slice(2).map(Number).filter(Number.isFinite);
const seeds = SEEDS.length ? SEEDS : [88, 4471, 1337, 7, 2024];

globalThis.localStorage ??= {
  getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {},
};

const server = await createServer({
  root,
  logLevel: 'error',
  server: { middlewareMode: true, hmr: false },
  resolve: { alias: { 'pixi.js': resolve(here, 'pixi-stub.js') } },
  plugins: [{
    name: 'headless-stubs',
    enforce: 'pre',
    resolveId: (id) => (/(^|[\\/])render[\\/]SpriteLibrary(\.ts)?$/.test(id)
      ? resolve(here, 'sprites-stub.js') : null),
  }],
});
const load = (p) => server.ssrLoadModule(p);

try {
  const [{ World }, { generateMap }, { resolveMapPlan }, { seedBases }, nav] =
    await Promise.all([
      load('/src/systems/World.ts'),
      load('/src/map/MapGenerator.ts'),
      load('/src/map/PlanSource.ts'),
      load('/src/systems/Bootstrap.ts'),
      load('/src/pathfinding/NavGrid.ts'),
    ]);
  const { SpriteLibrary } = await load('/src/render/SpriteLibrary.ts');
  const { TerrainRenderer } = await load('/src/render/TerrainRenderer.ts');
  const sprites = await SpriteLibrary.bake(0, () => {});
  const GROUND = nav.MoveClass.Ground;

  console.log('\n  seed      detected   actually exist   unused');
  console.log('  --------------------------------------------------');

  for (const seed of seeds) {
    const plan = resolveMapPlan(seed);
    const map = generateMap({ size: 96, seed, plan: plan.plan, source: plan.source });
    const world = new World(map, sprites, new TerrainRenderer(map, sprites), seed);
    seedBases(world);
    world.analyseTerrain();

    const a = world.nav.nearestPassable(world.homePosition(0).gx | 0, world.homePosition(0).gy | 0, GROUND, 20);
    const b = world.nav.nearestPassable(world.homePosition(1).gx | 0, world.homePosition(1).gy | 0, GROUND, 20);
    if (!a || !b) { console.log(`  ${String(seed).padEnd(9)} no route`); continue; }

    /*
     * Enumerate distinct ways across by blocking each route as it is found and
     * asking again. A route that survives having the previous one walled off is
     * by definition a different way through.
     */
    const routes = [];
    const blocked = [];
    const BLOCK = 5;
    for (let attempt = 0; attempt < 5; attempt++) {
      const route = world.paths.searchNow(a.x, a.y, b.x, b.y, GROUND, 200_000);
      if (!route.found) break;

      // The narrowest point of this route is where to wall it off.
      let narrow = null;
      const pts = route.waypoints;
      for (let i = 6; i < pts.length - 6; i += 3) {
        const gx = pts[i] % map.size;
        const gy = (pts[i] / map.size) | 0;
        let open = 0;
        for (let d = -8; d <= 8; d++) {
          if (world.nav.passable(gx + d, gy, GROUND)) open++;
          if (world.nav.passable(gx, gy + d, GROUND)) open++;
        }
        if (!narrow || open < narrow.open) narrow = { gx, gy, open };
      }
      if (!narrow) break;
      routes.push({ gx: narrow.gx, gy: narrow.gy, width: narrow.open, length: pts.length });

      const id = 900_000 + attempt;
      world.nav.occupy(narrow.gx - BLOCK, narrow.gy - BLOCK, BLOCK * 2 + 1, BLOCK * 2 + 1, id, false);
      blocked.push({ gx: narrow.gx - BLOCK, gy: narrow.gy - BLOCK, w: BLOCK * 2 + 1 });
    }
    for (const b2 of blocked) world.nav.release(b2.gx, b2.gy, b2.w, b2.w);

    const detected = world.chokepoints.length;
    const spread = routes.map((r) =>
      `(${r.gx},${r.gy})`).join(' ');
    console.log(`  ${String(seed).padEnd(9)} ${String(detected).padEnd(10)} ${String(routes.length).padEnd(16)} ${Math.max(0, routes.length - 1)}`);
    console.log(`            crossings found by re-routing: ${spread}`);
    console.log(`            chokepoints the AI can anchor on: `
      + world.chokepoints.map((c) => `(${c.gx},${c.gy}) w${c.width}`).join(' '));
  }
  console.log('');
} finally {
  await server.close();
}
