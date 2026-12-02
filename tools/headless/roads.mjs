/**
 * What a freshly generated battlefield has on it before anyone has walked on it.
 *
 * Counts the pre-placed decals and draws the roads as ASCII, because the thing
 * that went wrong here is invisible in a count: thousands of scattered tread
 * fragments and a handful of connected roads can cover a similar number of
 * tiles, and only one of them is a road.
 */
import { createServer } from 'vite';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
globalThis.localStorage ??= { getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {} };

const server = await createServer({
  root, logLevel: 'error', server: { middlewareMode: true, hmr: false },
  optimizeDeps: { noDiscovery: true, include: [] },
  resolve: { alias: { 'pixi.js': resolve(here, 'pixi-stub.js') } },
});
const load = (p) => server.ssrLoadModule(p);
const [{ generateMap }, { resolveMapPlan }] = await Promise.all([
  load('/src/map/MapGenerator.ts'), load('/src/map/PlanSource.ts')]);

const CRATER = 1, TRACK = 2;
const seeds = process.argv.slice(2).map(Number);
const list = seeds.length ? seeds : [1337, 2024, 4471, 8801];

for (const seed of list) {
  const plan = resolveMapPlan(seed);
  const map = generateMap({ size: 96, seed, plan: plan.plan, source: plan.source });
  const n = map.size * map.size;
  let tracks = 0, craters = 0;
  for (let i = 0; i < n; i++) {
    if (map.decal[i] === TRACK) tracks++;
    else if (map.decal[i] === CRATER) craters++;
  }

  // Longest run of connected road tiles: a real road is one big component.
  const seen = new Uint8Array(n);
  let biggest = 0, components = 0;
  for (let i = 0; i < n; i++) {
    if (map.decal[i] !== TRACK || seen[i]) continue;
    components++;
    let size = 0;
    const stack = [i];
    seen[i] = 1;
    while (stack.length) {
      const at = stack.pop();
      size++;
      const x = at % map.size, y = (at / map.size) | 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx, ny = y + dy;
          if (!map.inBounds(nx, ny)) continue;
          const j = map.idx(nx, ny);
          // One-tile gaps are deliberate; bridge them so a road with grass
          // growing through it still counts as one road.
          if (seen[j]) continue;
          if (map.decal[j] !== TRACK) continue;
          seen[j] = 1;
          stack.push(j);
        }
      }
    }
    if (size > biggest) biggest = size;
  }

  const pct = (v) => `${((v / n) * 100).toFixed(2)}%`;
  console.log(`\n  seed ${seed} — ${map.name}`);
  console.log(`    road tiles    ${String(tracks).padStart(5)}  ${pct(tracks).padStart(7)}`
    + `   in ${components} runs, longest ${biggest}`);
  console.log(`    crater tiles  ${String(craters).padStart(5)}  ${pct(craters).padStart(7)}`);

  if (process.env.DRAW) {
    const step = Math.ceil(map.size / 72);
    for (let y = 0; y < map.size; y += step) {
      let line = '    ';
      for (let x = 0; x < map.size; x += step) {
        const i = map.idx(x, y);
        line += map.decal[i] === TRACK ? '#' : map.decal[i] === CRATER ? 'o'
          : map.blocked[i] ? ' ' : '.';
      }
      console.log(line);
    }
  }
}
console.log();
await server.close();
process.exit(0);
