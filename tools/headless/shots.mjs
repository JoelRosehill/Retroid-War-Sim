/**
 * Does the broadcast look at the right things?
 *
 * The split screen is the one part of the live view that cannot be checked from
 * the headless harness by eye, but the *decisions* behind it are pure logic over
 * the world — which half shows what, and when it changes. This runs a real match
 * and prints the two shots every few seconds, so the rules can be checked without
 * a browser:
 *
 *   · the upper half follows the biggest contested fight
 *   · the lower half alternates sides every ten seconds
 *   · each turn is either that side's base or two five-second looks at columns
 *   · with nothing fighting, the halves swap jobs: the lower one cuts between
 *     the two headquarters every five seconds and the upper one follows troops,
 *     rotating through aircraft, armour and infantry
 *
 *   node tools/headless/shots.mjs 88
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
    { resolveMapPlan }, { seedBases, seedOutposts }, { LiveShots }, config] =
    await Promise.all([
      load('/src/systems/World.ts'),
      load('/src/ai/AIController.ts'),
      load('/src/ai/Profiles.ts'),
      load('/src/map/MapGenerator.ts'),
      load('/src/map/PlanSource.ts'),
      load('/src/systems/Bootstrap.ts'),
      load('/src/live/LiveShots.ts'),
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

  const shots = new LiveShots(world);
  const ticks = Math.round((MINUTES * 60) / DT);
  const sample = Math.round(2.5 / DT);
  let lastLower = '';
  let switches = 0;
  let battleTicks = 0;
  let sampleCount = 0;

  console.log('  time | upper half                      | lower half');
  console.log('  -----+---------------------------------+---------------------------');

  for (let i = 0; i < ticks; i++) {
    world.update(DT);
    for (const a of agents) a.update(DT);
    const [top, bottom] = shots.update(DT);
    if (world.winner !== null) break;

    if (shots.hasBattle) battleTicks++;
    if (i % sample !== 0) continue;
    sampleCount++;

    if (bottom.label !== lastLower) { switches++; lastLower = bottom.label; }
    const mmss = `${String(Math.floor(world.elapsed / 60)).padStart(2, '0')}:`
      + `${String(Math.floor(world.elapsed % 60)).padStart(2, '0')}`;
    console.log(`  ${mmss} | ${top.label.padEnd(31)} | ${bottom.label}`);
  }

  console.log('');
  console.log(`battle on the upper half: ${(battleTicks / (ticks) * 100).toFixed(0)}% of the match`);
  console.log(`lower-half subject changed ${switches} times over ${sampleCount} samples`);
} finally {
  await server.close();
}
