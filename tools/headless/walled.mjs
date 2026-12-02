/**
 * Does a unit walled in by its own base get out — and does it still go around
 * when going around is possible?
 *
 *   node tools/headless/walled.mjs
 *
 * Two cases on one contrived map, because the requirement has two halves and
 * only testing the first would hide the failure that matters: a unit that
 * strolls through its own factory when the road beside it was open.
 */
import { createServer } from 'vite';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');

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
  const [{ NavGrid, MoveClass }, { AStar }] = await Promise.all([
    load('/src/pathfinding/NavGrid.ts'),
    load('/src/pathfinding/AStar.ts'),
  ]);

  /** A bare 40x40 map: all open ground, no water, no cliffs. */
  const SIZE = 40;
  const map = {
    size: SIZE,
    blocked: new Uint8Array(SIZE * SIZE),
    costScale: new Uint8Array(SIZE * SIZE).fill(100),
    elevation: new Uint8Array(SIZE * SIZE),
    isWater: () => false,
    canTraverseElevation: () => true,
  };

  const run = (label, wall, expectThrough) => {
    const nav = new NavGrid(map);
    // A friendly wall of buildings across the middle, owned by team 0.
    for (const [x, y, w, h] of wall) nav.occupy(x, y, w, h, 1000 + x, false, 0);
    const astar = new AStar(nav);

    const strict = astar.search(20, 4, 20, 35, MoveClass.Ground, 60_000);
    const relaxed = astar.search(20, 4, 20, 35, MoveClass.Ground, 60_000, 0);

    /*
     * Walk the whole line, not just the corners.
     *
     * Waypoints are turning points — a straight run across the map compresses to
     * two of them — so counting occupied waypoints answers a different question
     * from "did this route cross the base", and answers it wrongly.
     */
    const crossedBy = (result) => {
      let hits = 0;
      const pts = result.waypoints;
      for (let i = 0; i + 1 < pts.length; i++) {
        const ax = pts[i] % SIZE, ay = (pts[i] / SIZE) | 0;
        const bx = pts[i + 1] % SIZE, by = (pts[i + 1] / SIZE) | 0;
        const steps = Math.max(Math.abs(bx - ax), Math.abs(by - ay));
        for (let s = 0; s <= steps; s++) {
          const x = Math.round(ax + ((bx - ax) * s) / Math.max(1, steps));
          const y = Math.round(ay + ((by - ay) * s) / Math.max(1, steps));
          if (nav.occupancy[y * SIZE + x] !== 0) hits++;
        }
      }
      return hits;
    };
    const crossed = crossedBy(relaxed);
    const verdict = expectThrough
      ? (!strict.found && relaxed.found && crossed > 0 ? 'PASS' : 'FAIL')
      : (strict.found && crossed === 0 ? 'PASS' : 'FAIL');

    console.log(`  ${verdict}  ${label}`);
    console.log(`        strict search: ${strict.found ? `route of ${strict.waypoints.length}` : 'no route'}`);
    console.log(`        relaxed search: ${relaxed.found ? `route of ${relaxed.waypoints.length}, ${crossed} tiles through the base` : 'no route'}`);
  };

  console.log('\n  Own buildings as a last resort\n');

  // Case 1: the wall spans the whole map. There is genuinely no way around.
  run('sealed in — must be allowed through its own base',
    [[0, 18, SIZE, 3]], true);

  // Case 2: the same wall with a gap at one end. Going around is possible.
  run('gap on the flank — must go around, not through',
    [[0, 18, 30, 3]], false);

  console.log('');
} finally {
  await server.close();
}
