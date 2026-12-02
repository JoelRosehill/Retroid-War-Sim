/**
 * How far does the lower half's camera jump between frames?
 *
 * The complaint was that a shot of marching troops glitches. Re-deriving the best
 * cluster every frame made the target teleport when a unit crossed a bucket
 * boundary or two groups swapped rank; following a chosen group should make the
 * motion continuous. This measures it: per-frame movement of the eased shot,
 * excluding the deliberate cuts at shot changes.
 *
 *   node tools/headless/shotjitter.mjs 88 6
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
const SEED = Number(process.argv[2] ?? 88);
const MINUTES = Number(process.argv[3] ?? 6);
globalThis.localStorage ??= { getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {} };
const server = await createServer({
  root, logLevel: 'error', server: { middlewareMode: true, hmr: false },
  resolve: { alias: { 'pixi.js': resolve(tools, 'pixi-stub.js') } },
  plugins: [{ name: 's', enforce: 'pre',
    resolveId: (id) => (/(^|[\\/])render[\\/]SpriteLibrary(\.ts)?$/.test(id) ? resolve(tools, 'sprites-stub.js') : null) }],
});
const load = (p) => server.ssrLoadModule(p);
try {
  const [{ World }, { AIController }, { PROFILES }, { generateMap }, { resolveMapPlan },
    { seedBases, seedOutposts }, { LiveShots }, config] = await Promise.all([
      load('/src/systems/World.ts'), load('/src/ai/AIController.ts'), load('/src/ai/Profiles.ts'),
      load('/src/map/MapGenerator.ts'), load('/src/map/PlanSource.ts'),
      load('/src/systems/Bootstrap.ts'), load('/src/live/LiveShots.ts'), load('/src/core/Config.ts')]);
  const { SpriteLibrary } = await load('/src/render/SpriteLibrary.ts');
  const { TerrainRenderer } = await load('/src/render/TerrainRenderer.ts');
  const sprites = await SpriteLibrary.bake(0, () => {});
  const DT = config.SIM_DT ?? 1 / 30;

  const plan = resolveMapPlan(SEED);
  const map = generateMap({ size: 96, seed: SEED, plan: plan.plan, source: plan.source });
  const world = new World(map, sprites, new TerrainRenderer(map, sprites), SEED);
  const flip = ((SEED >>> 3) & 1) === 1;
  const profiles = flip ? [PROFILES[1], PROFILES[0]] : [PROFILES[0], PROFILES[1]];
  const agents = [new AIController(world, 0, profiles[0], SEED + 11),
                  new AIController(world, 1, profiles[1], SEED + 29)];
  seedBases(world); seedOutposts(world); world.analyseTerrain();

  const shots = new LiveShots(world);
  let prev = null, prevLabel = '';
  const jumps = [];
  let cuts = 0;

  /*
   * What the previous approach produced, computed alongside for comparison:
   * re-bucket every frame into ten-tile cells, rank them, take the best.
   */
  const CLUSTER = 10, FROM_HOME = 16;
  const naiveBest = (team) => {
    const home = world.homePosition(team);
    const buckets = new Map();
    for (const u of world.unitsOf(team)) {
      if (!u.alive) continue;
      const key = (Math.floor(u.gy / CLUSTER)) * 1000 + Math.floor(u.gx / CLUSTER);
      let c = buckets.get(key);
      if (!c) { c = { gx: 0, gy: 0, n: 0, m: 0 }; buckets.set(key, c); }
      c.gx += u.gx; c.gy += u.gy; c.n++; if (u.hasMoveGoal) c.m++;
    }
    let best = null, score = -1;
    for (const c of buckets.values()) {
      c.gx /= c.n; c.gy /= c.n;
      if (Math.hypot(c.gx - home.gx, c.gy - home.gy) < FROM_HOME || c.n < 3) continue;
      const s = c.m * 2 + c.n;
      if (s > score) { score = s; best = c; }
    }
    return best;
  };
  let prevNaive = null;
  const naiveJumps = [];
  const ticks = Math.round((MINUTES * 60) / DT);
  for (let i = 0; i < ticks; i++) {
    world.update(DT);
    for (const a of agents) a.update(DT);
    const [, bottom] = shots.update(DT);
    if (world.winner !== null) break;
    if (prev) {
      const d = Math.hypot(bottom.gx - prev.gx, bottom.gy - prev.gy);
      if (bottom.label !== prevLabel) cuts++;      // deliberate change of subject
      else jumps.push(d);
    }
    prev = { gx: bottom.gx, gy: bottom.gy };
    prevLabel = bottom.label;

    const n = naiveBest(i % 600 < 300 ? 0 : 1);
    if (n && prevNaive) naiveJumps.push(Math.hypot(n.gx - prevNaive.gx, n.gy - prevNaive.gy));
    prevNaive = n;
  }
  jumps.sort((a, b) => a - b);
  const p = (q) => jumps[Math.floor(jumps.length * q)].toFixed(3);
  console.log(`frames ${jumps.length}, deliberate cuts ${cuts}`);
  console.log(`per-frame camera movement, tiles:  median ${p(0.5)}  p99 ${p(0.99)}  max ${jumps[jumps.length-1].toFixed(2)}`);
  console.log(`frames jumping more than 1 tile: ${jumps.filter(d => d > 1).length}`);
  console.log(`frames jumping more than 4 tiles: ${jumps.filter(d => d > 4).length}`);
  naiveJumps.sort((a, b) => a - b);
  const q = (x) => naiveJumps[Math.floor(naiveJumps.length * x)].toFixed(3);
  console.log('');
  console.log('the previous approach, same match, same frames:');
  console.log(`  target movement, tiles:  median ${q(0.5)}  p99 ${q(0.99)}  max ${naiveJumps[naiveJumps.length-1].toFixed(2)}`);
  console.log(`  frames jumping more than 4 tiles: ${naiveJumps.filter(d => d > 4).length}`);
  console.log(`  frames jumping more than 20 tiles: ${naiveJumps.filter(d => d > 20).length}`);
} finally { await server.close(); }
