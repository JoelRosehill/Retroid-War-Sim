/**
 * When does the ground route between the two bases close?
 *
 * `run.mjs` reports `enemyBaseReachableOnFoot` once, at the end of the match, so
 * `[false, false]` is ambiguous: either the generator produced a map with no
 * route, or a route existed and something built across it. Those have completely
 * different fixes. This floods the ground grid every sim-minute and prints the
 * minute reachability changes, which distinguishes them outright.
 *
 *   node tools/headless/reach.mjs 9090 31 4471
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
const SEEDS = process.argv.slice(2).map(Number);
const MINUTES = 20;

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
  const [{ World }, { AIController }, { PROFILES }, { generateMap },
    { resolveMapPlan }, { seedBases, seedOutposts }, config] = await Promise.all([
      load('/src/systems/World.ts'),
      load('/src/ai/AIController.ts'),
      load('/src/ai/Profiles.ts'),
      load('/src/map/MapGenerator.ts'),
      load('/src/map/PlanSource.ts'),
      load('/src/systems/Bootstrap.ts'),
      load('/src/core/Config.ts'),
    ]);
  const { SpriteLibrary } = await load('/src/render/SpriteLibrary.ts');
  const { TerrainRenderer } = await load('/src/render/TerrainRenderer.ts');
  const sprites = await SpriteLibrary.bake(0, () => {});
  const DT = config.SIM_DT ?? 1 / 30;

  /** Flood the ground grid from one base and ask whether the other is in it. */
  const reachable = (world) => {
    const nav = world.nav;
    const size = world.map.size;
    const a = world.homePosition(0);
    const b = world.homePosition(1);
    const start = nav.nearestPassable(Math.round(a.gx), Math.round(a.gy), 0, 20);
    const goal = nav.nearestPassable(Math.round(b.gx), Math.round(b.gy), 0, 20);
    if (!start || !goal) return null;

    const seen = new Uint8Array(size * size);
    const queue = [start.x, start.y];
    seen[start.y * size + start.x] = 1;
    for (let head = 0; head < queue.length; head += 2) {
      const x = queue[head];
      const y = queue[head + 1];
      if (x === goal.x && y === goal.y) return true;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
        const nx = x + dx;
        const ny = y + dy;
        if (!nav.inBounds(nx, ny) || seen[ny * size + nx]) continue;
        if (!nav.passable(nx, ny, 0)) continue;
        seen[ny * size + nx] = 1;
        queue.push(nx, ny);
      }
    }
    return false;
  };

  for (const seed of SEEDS) {
    const plan = resolveMapPlan(seed);
    const map = generateMap({ size: 96, seed, plan: plan.plan, source: plan.source });
    const world = new World(map, sprites, new TerrainRenderer(map, sprites), seed);
    const flip = ((seed >>> 3) & 1) === 1;
    const profiles = flip ? [PROFILES[1], PROFILES[0]] : [PROFILES[0], PROFILES[1]];
    const agents = [
      new AIController(world, 0, profiles[0], seed + 11),
      new AIController(world, 1, profiles[1], seed + 29),
    ];
    seedBases(world);
    seedOutposts(world);
    world.analyseTerrain();

    let previous = reachable(world);
    const changes = [`start=${previous}`];
    const ticks = Math.round((MINUTES * 60) / DT);
    const minute = Math.round(60 / DT);

    for (let i = 0; i < ticks; i++) {
      world.update(DT);
      for (const agent of agents) agent.update(DT);
      if (world.winner !== null) break;
      if (i % minute !== 0 || i === 0) continue;
      const now = reachable(world);
      if (now !== previous) {
        changes.push(`t=${Math.round(world.elapsed / 60)}m -> ${now}`);
        previous = now;
      }
    }

    console.log(`seed ${seed}: ${changes.join('  ')}`
      + `  final=${previous} winner=${world.winner === null ? 'timeout' : world.winner}`
      + `  walls=${[0, 1].map((t) => world.structuresOf(t)
        .filter((s) => s.alive && /wall|gate/i.test(s.def.id)).length).join('/')}`);
  }
} finally {
  await server.close();
}
