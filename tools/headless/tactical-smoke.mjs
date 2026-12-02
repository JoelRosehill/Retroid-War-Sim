/**
 * Proof that tactical smoke is a rule, not a decorative puff.
 *
 *   node tools/headless/tactical-smoke.mjs 88
 */
import { createServer } from 'vite';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const tools = resolve(root, 'tools/headless');
const seed = Number(process.argv[2] ?? 88);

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
const load = (path) => server.ssrLoadModule(path);

let ok = 0;
let bad = 0;
const pass = (line) => { ok++; console.log(`  ok    ${line}`); };
const fail = (line) => { bad++; console.log(`  FAIL  ${line}`); };

try {
  const [{ World }, { generateMap }, { resolveMapPlan }, { defOf }, { MoveClass },
    { TACTICAL_SMOKE_SECONDS }, { TACTICAL_SMOKE_REVEAL_RANGE }] = await Promise.all([
      load('/src/systems/World.ts'),
      load('/src/map/MapGenerator.ts'),
      load('/src/map/PlanSource.ts'),
      load('/src/data/registry.ts'),
      load('/src/pathfinding/NavGrid.ts'),
      load('/src/entities/Unit.ts'),
      load('/src/systems/TargetingSystem.ts'),
    ]);
  const { SpriteLibrary } = await load('/src/render/SpriteLibrary.ts');
  const { TerrainRenderer } = await load('/src/render/TerrainRenderer.ts');
  const plan = resolveMapPlan(seed);
  const map = generateMap({ size: 96, seed, plan: plan.plan, source: plan.source });
  const sprites = await SpriteLibrary.bake(0, () => {});
  const world = new World(map, sprites, new TerrainRenderer(map, sprites), seed);
  const baselineDistance = TACTICAL_SMOKE_REVEAL_RANGE + 2;

  let lane = null;
  for (let y = 8; y < map.size - 8 && !lane; y++) {
    for (let x = 8; x < map.size - 18; x++) {
      if (!world.nav.passable(x, y, MoveClass.Ground)) continue;
      if (!world.nav.passable(x + baselineDistance, y, MoveClass.Ground)) continue;
      if (!map.hasLineOfSight(
        x + 0.5, y + 0.5, x + baselineDistance + 0.5, y + 0.5,
      )) continue;
      lane = { x, y };
      break;
    }
  }
  if (!lane) throw new Error('no straight test lane');

  const seeker = world.spawnUnit(defOf('rifleman'), 0, lane.x + 0.5, lane.y + 0.5);
  const runner = world.spawnUnit(
    defOf('engineer'), 1, lane.x + baselineDistance + 0.5, lane.y + 0.5,
  );
  if (!seeker || !runner || !seeker.def.weapon) throw new Error('test units failed to spawn');
  world.update(1 / 30);
  seeker.target = null;

  const before = world.targeting.findTarget(seeker, seeker.def.weapon);
  if (before === runner) pass('the exposed infantryman can be acquired at range');
  else fail('the baseline target was not visible');

  const particlesBefore = world.effects.liveCount;
  const covered = world.raiseTacticalSmoke([runner]);
  console.log(`\n  screen: ${covered} infantry · ${runner.screenedFor.toFixed(1)}s`
    + ` · ${world.effects.liveCount - particlesBefore} pooled puffs`);
  if (covered === 1 && world.tacticalRetreats === 1) pass('one operation screen is counted');
  else fail(`screen count was ${covered}/${world.tacticalRetreats}`);
  if (Math.abs(runner.screenedFor - TACTICAL_SMOKE_SECONDS) < 0.01) {
    pass(`cover lasts ${TACTICAL_SMOKE_SECONDS}s`);
  } else fail(`cover clock is ${runner.screenedFor}s`);
  if (world.effects.liveCount - particlesBefore === 4) pass('the screen uses exactly four pooled puffs');
  else fail('the screen did not respect its particle budget');

  seeker.target = runner;
  seeker.update(1 / 30, world);
  if (seeker.target === null) pass('an existing long-range lock is broken');
  else fail('the old target lock tracked through smoke');
  if (world.targeting.findTarget(seeker, seeker.def.weapon) === null) {
    pass('fresh ranged acquisition cannot see through smoke');
  } else fail('a new ranged lock ignored the screen');

  seeker.gx = runner.gx - (TACTICAL_SMOKE_REVEAL_RANGE - 0.5);
  if (world.targeting.findTarget(seeker, seeker.def.weapon) === runner) {
    pass(`close troops still see inside ${TACTICAL_SMOKE_REVEAL_RANGE} tiles`);
  } else fail('smoke became close-range invulnerability');

  runner.update(TACTICAL_SMOKE_SECONDS + 0.1, world);
  seeker.gx = runner.gx - baselineDistance;
  if (runner.screenedFor === 0
    && world.targeting.findTarget(seeker, seeker.def.weapon) === runner) {
    pass('the screen expires and the infantryman becomes targetable again');
  } else fail('cover did not end cleanly');

  const tank = world.spawnUnit(defOf('lightTank'), 1, lane.x + 5.5, lane.y + 2.5);
  if (!tank) throw new Error('test tank failed to spawn');
  if (world.raiseTacticalSmoke([tank]) === 0 && tank.screenedFor === 0) {
    pass('armour cannot claim infantry smoke concealment');
  } else fail('a tank became hidden by an infantry screen');

  console.log(`\n  ${ok} checks passed · ${bad} failed\n`);
  if (bad > 0) process.exitCode = 1;
} finally {
  await server.close();
}
