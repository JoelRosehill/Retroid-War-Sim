/**
 * Where does a gifted unit actually land?
 *
 *   node tools/headless/dropzone.mjs
 *
 * The failure this guards against is specific and was reported from a live
 * stream: the camera was on the enemy base, a viewer sent three soldiers, and
 * the three soldiers appeared inside the enemy base. Reinforcements follow the
 * broadcast, the broadcast follows the fighting, and late in a match the
 * fighting *is* the enemy's base — so the drop has to be checked against their
 * headquarters rather than merely offset from the battle.
 */
import { createServer } from 'vite';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
globalThis.localStorage ??= { getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {} };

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
  const [{ World }, { generateMap }, { resolveMapPlan }, { seedBases },
    { LiveReinforcements }] = await Promise.all([
      load('/src/systems/World.ts'), load('/src/map/MapGenerator.ts'),
      load('/src/map/PlanSource.ts'), load('/src/systems/Bootstrap.ts'),
      load('/src/live/LiveReinforcements.ts'),
    ]);
  const { SpriteLibrary } = await load('/src/render/SpriteLibrary.ts');
  const { TerrainRenderer } = await load('/src/render/TerrainRenderer.ts');

  const SEED = 88;
  const sprites = await SpriteLibrary.bake(0, () => {});
  const plan = resolveMapPlan(SEED);
  const map = generateMap({ size: 96, seed: SEED, plan: plan.plan, source: plan.source });
  const world = new World(map, sprites, new TerrainRenderer(map, sprites), SEED);
  seedBases(world);
  world.analyseTerrain();

  const reinforcements = new LiveReinforcements(world);
  const home = world.homePosition(0);
  const enemy = world.homePosition(1);
  const span = Math.hypot(home.gx - enemy.gx, home.gy - enemy.gy);

  /** Pretend the broadcast is looking at a point, and ask where a gift lands. */
  const zoneAt = (gx, gy) => {
    Object.defineProperty(world, 'broadcastFocus', {
      configurable: true, get: () => (gx === null ? null : { gx, gy }),
    });
    // dropZone is private; reach it the way the deploy path does.
    return reinforcements.dropZone
      ? reinforcements.dropZone(0)
      : Reflect.get(Object.getPrototypeOf(reinforcements), 'dropZone').call(reinforcements, 0);
  };

  const cases = [
    ['no fighting at all', null, null],
    ['fight at OUR base', home.gx, home.gy],
    ['fight at the midpoint', (home.gx + enemy.gx) / 2, (home.gy + enemy.gy) / 2],
    ['fight deep in their half', home.gx + (enemy.gx - home.gx) * 0.8, home.gy + (enemy.gy - home.gy) * 0.8],
    ['fight INSIDE their base', enemy.gx, enemy.gy],
  ];

  console.log(`\n  bases are ${span.toFixed(0)} tiles apart; drop must stay 24+ from theirs\n`);
  console.log('  scenario                     drop lands      from ours   from theirs   verdict');
  console.log('  ---------------------------------------------------------------------------------');
  let allOk = true;
  for (const [label, gx, gy] of cases) {
    const z = zoneAt(gx, gy);
    const toHome = Math.hypot(z.gx - home.gx, z.gy - home.gy);
    const toEnemy = Math.hypot(z.gx - enemy.gx, z.gy - enemy.gy);
    const ok = toEnemy >= 24 && toHome <= toEnemy;
    if (!ok) allOk = false;
    console.log(`  ${label.padEnd(28)} (${z.gx.toFixed(0)},${z.gy.toFixed(0)})`.padEnd(48)
      + `${toHome.toFixed(0).padStart(6)}      ${toEnemy.toFixed(0).padStart(6)}        ${ok ? 'safe' : 'IN THEIR HALF'}`);
  }
  console.log(`\n  ${allOk ? 'every case lands on our own side, clear of their base' : 'FAILURES ABOVE'}\n`);
} finally {
  await server.close();
}
