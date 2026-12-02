/** When does the ground route between the two bases get cut, and by what? */
import { createServer } from 'vite';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
globalThis.localStorage ??= { getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {} };

const server = await createServer({
  root, logLevel: 'error', server: { middlewareMode: true, hmr: false },
  resolve: { alias: { 'pixi.js': resolve(here, 'pixi-stub.js') } },
  plugins: [{ name: 's', enforce: 'pre', resolveId: (id) =>
    /(^|[\\/])render[\\/]SpriteLibrary(\.ts)?$/.test(id) ? resolve(here, 'sprites-stub.js') : null }],
});
const load = (p) => server.ssrLoadModule(p);
const [{ World }, { AIController }, { PROFILES }, { generateMap }, { resolveMapPlan },
  { seedBases, seedOutposts }, config] = await Promise.all([
  load('/src/systems/World.ts'), load('/src/ai/AIController.ts'), load('/src/ai/Profiles.ts'),
  load('/src/map/MapGenerator.ts'), load('/src/map/PlanSource.ts'),
  load('/src/systems/Bootstrap.ts'), load('/src/core/Config.ts')]);
const { SpriteLibrary } = await load('/src/render/SpriteLibrary.ts');
const { TerrainRenderer } = await load('/src/render/TerrainRenderer.ts');

const seed = Number(process.argv[2] ?? 20260815);
const sprites = await SpriteLibrary.bake(0, () => {});
const plan = resolveMapPlan(seed);
const map = generateMap({ size: 96, seed, plan: plan.plan, source: plan.source });
const world = new World(map, sprites, new TerrainRenderer(map, sprites), seed);
const flip = ((seed >>> 3) & 1) === 1;
const profiles = flip ? [PROFILES[1], PROFILES[0]] : [PROFILES[0], PROFILES[1]];
const agents = [new AIController(world, 0, profiles[0], seed + 11),
                new AIController(world, 1, profiles[1], seed + 29)];
console.log('after world construction :', connected());
seedBases(world);
console.log('after seedBases           :', connected());
seedOutposts(world);
console.log('after seedOutposts        :', connected());
world.analyseTerrain();
console.log('outposts placed           :', world.outposts.length);

function connected() {
  const nav = world.nav, size = map.size;
  const [a, b] = map.spawns;
  const seen = new Uint8Array(size * size);
  const open = (x, y) => x >= 0 && y >= 0 && x < size && y < size && nav.passable(x, y, 0);
  const s = nav.nearestPassable(a.gx, a.gy, 0, 20), g = nav.nearestPassable(b.gx, b.gy, 0, 20);
  if (!s || !g) return null;
  const q = [s.x, s.y]; seen[s.y * size + s.x] = 1;
  for (let h = 0; h < q.length; h += 2) {
    const x = q[h], y = q[h + 1];
    if (x === g.x && y === g.y) return true;
    for (const [dx, dy] of [[1,0],[-1,0],[0,1],[0,-1],[1,1],[1,-1],[-1,1],[-1,-1]]) {
      const nx = x + dx, ny = y + dy;
      if (!open(nx, ny) || seen[ny * size + nx]) continue;
      if (dx && dy && (!open(x + dx, y) || !open(x, y + dy))) continue;
      seen[ny * size + nx] = 1; q.push(nx, ny);
    }
  }
  return false;
}

const DT = config.SIM_DT;
let last = true;
for (let i = 0; i < Math.round(1500 / DT); i++) {
  world.update(DT);
  for (const a of agents) a.update(DT);
  if (i % Math.round(15 / DT) === 0) {
    const now = connected();
    if (now !== last) {
      const walls = [0, 1].map((t) => world.structuresOf(t).filter((s) =>
        s.alive && !s.asBuilding()?.produces).length);
      console.log(`t=${(world.elapsed / 60).toFixed(1)}min  connected=${now}  ` +
        `structures ${world.structuresOf(0).filter(s=>s.alive).length}v${world.structuresOf(1).filter(s=>s.alive).length}  ` +
        `non-producing ${walls[0]}v${walls[1]}`);
      last = now;
    }
  }
  if (world.winner !== null) break;
}
console.log(`final: connected=${connected()} winner=${world.winner} at ${(world.elapsed/60).toFixed(1)}min`);
await server.close();
