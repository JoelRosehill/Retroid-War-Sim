/**
 * Proof that the 1,000-coin Road Titan is a fast contact weapon, not a tank.
 *
 *   node tools/headless/road-titan.mjs
 *
 * A controlled flat lane holds unarmed enemies in front of the real autonomous
 * class for one minute. The report measures movement, boost cycles, ballistic
 * height, landings and attributed fall kills through the production code path.
 */
import { createServer } from 'vite';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { installDomStub } from './dom-stub.js';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
globalThis.localStorage ??= {
  getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {},
};
installDomStub();

const server = await createServer({
  root, configFile: false, appType: 'custom', logLevel: 'error',
  server: { middlewareMode: true, hmr: false },
  optimizeDeps: { noDiscovery: true },
  resolve: { alias: { 'pixi.js': resolve(here, 'pixi-stub.js') } },
  plugins: [{
    name: 'headless-sprite-stub', enforce: 'pre',
    resolveId: (id) => (/(^|[\\/])render[\\/]SpriteLibrary(\.ts)?$/.test(id)
      ? resolve(here, 'sprites-stub.js') : null),
  }],
});
const load = (path) => server.ssrLoadModule(path);

let problems = 0;
const pass = (line) => console.log(`  ok    ${line}`);
const fail = (line) => { problems += 1; console.log(`  FAIL  ${line}`); };
const expect = (condition, line) => (condition ? pass : fail)(line);

try {
  const [
    { World }, { RoadTitan, ROAD_TITAN_EVENT }, { Colossus },
    { generateMap }, { resolveMapPlan }, { seedBases }, { defOf },
    { SpriteLibrary }, { TerrainRenderer }, config, gifts,
  ] = await Promise.all([
    load('/src/systems/World.ts'),
    load('/src/entities/RoadTitan.ts'),
    load('/src/entities/Colossus.ts'),
    load('/src/map/MapGenerator.ts'),
    load('/src/map/PlanSource.ts'),
    load('/src/systems/Bootstrap.ts'),
    load('/src/data/registry.ts'),
    load('/src/render/SpriteLibrary.ts'),
    load('/src/render/TerrainRenderer.ts'),
    load('/src/core/Config.ts'),
    load('/src/live/Gifts.ts'),
  ]);

  const SEED = 101000;
  const DT = config.SIM_DT ?? 1 / 30;
  const plan = resolveMapPlan(SEED);
  const map = generateMap({ size: 96, seed: SEED, plan: plan.plan, source: plan.source });
  // One broad legal arena: no lake or cliff can be blamed for a silent ram.
  map.levelPad(12, 12, 70);
  const sprites = await SpriteLibrary.bake(0, () => {});
  const world = new World(map, sprites, new TerrainRenderer(map, sprites), SEED);
  seedBases(world);

  console.log('\nthe product is its own chassis');
  const tier = gifts.GIFTS.filter((gift) => gift.coins === 1000
    && (gift.name === 'Galaxy' || gift.name === 'Dinosaur'));
  expect(tier.length === 2 && tier.every((gift) => gift.label === 'ROAD TITAN'
    && gift.effect.kind === 'commander' && gift.effect.unitId === 'roadTitan'),
  'both 1,000-coin gifts deploy one named Road Titan');

  const roadDef = defOf('roadTitan');
  const heavy = defOf('heavyTank');
  const mech = defOf('mechWalker');
  expect(roadDef.weapon === null, 'the chassis has no fallback tank gun');
  expect(roadDef.speed > heavy.speed * 3, 'its base speed is over three heavy tanks');
  expect(mech.id === 'mechWalker' && mech.weapon?.name === 'Twin Autocannon',
    'the ordinary mech walker remains a separate armed unit');

  const road = world.spawnUnit(roadDef, 0, 27.5, 48.5);
  if (!(road instanceof RoadTitan)) throw new Error('roadTitan def did not select RoadTitan');
  road.boughtBy = 'STUNTDRIVER';

  const victims = [];
  for (let i = 0; i < 28; i += 1) {
    const x = 39 + (i % 8) * 4.5;
    const y = 39 + ((i / 8) | 0) * 5.8 + (i % 2) * 1.2;
    const unit = world.spawnUnit(defOf('engineer'), 1, x, y);
    if (unit) victims.push(unit);
  }

  console.log('\none minute on the road');
  const start = { x: road.gx, y: road.gy };
  let maxAir = 0;
  let airborneFrames = 0;
  let longestSilent = 0;
  for (let tick = 0; tick < Math.round(60 / DT); tick += 1) {
    world.update(DT);
    for (const victim of victims) {
      maxAir = Math.max(maxAir, victim.z);
      if (victim.z > 0.12) airborneFrames += 1;
    }
    longestSilent = Math.max(longestSilent, road.secondsSinceRamAction);
    if (!road.alive) break;
  }

  const travelled = Math.hypot(road.gx - start.x, road.gy - start.y);
  const survivors = victims.filter((unit) => unit.alive).length;
  const kinds = new Set(world.roadTitanEvents.map((event) => event.kind));
  console.log(`  position ${start.x.toFixed(1)},${start.y.toFixed(1)} -> `
    + `${road.gx.toFixed(1)},${road.gy.toFixed(1)} (${travelled.toFixed(1)} net tiles)`);
  console.log(`  ${road.boosts} boosts · ${road.launches} launches · `
    + `${road.landings} landings · ${road.fallKills} fall kills`);
  console.log(`  highest victim ${maxAir.toFixed(2)} tiles · ${airborneFrames} airborne frames`);
  console.log(`  ${survivors}/${victims.length} targets survived · longest action gap `
    + `${longestSilent.toFixed(2)}s`);
  console.log(`  spectator event kinds: ${[...kinds].sort((a, b) => a - b).join(', ')}`);

  expect(road.selfDirected && road instanceof RoadTitan,
    'the def selects an autonomous RoadTitan, not VehicleUnit');
  expect(road.boosts >= 4, 'nitro committed at least four times');
  expect(road.launches >= 5, 'physical contact launched at least five enemies');
  expect(road.landings === road.launches,
    'every launched body came back down exactly once');
  expect(road.fallKills === road.landings && road.fallKills > 0,
    'gravity, not a hidden gun, finished every landing');
  expect(maxAir > 2.5 && airborneFrames > 20,
    'victims spent visible time high above the terrain');
  expect(kinds.has(ROAD_TITAN_EVENT.rev) && kinds.has(ROAD_TITAN_EVENT.boost)
    && kinds.has(ROAD_TITAN_EVENT.launch) && kinds.has(ROAD_TITAN_EVENT.land),
  'rev, nitro, launch and landing all emitted spectator facts');

  console.log('\nthe expensive bosses keep their weight');
  const colossus = world.spawnUnit(defOf('colossus'), 1, road.gx + 1, road.gy);
  if (!(colossus instanceof Colossus)) throw new Error('colossus def did not select Colossus');
  const refused = colossus.launchFromRoadTitan(road, world, 1, 0, 7, 12);
  expect(refused === false && !colossus.isImpactAirborne,
    'a 7,000-coin Colossus cannot be thrown like infantry');
  const hp = colossus.hp;
  const dealt = world.ramRoadTitanBoss(road, colossus, 360);
  console.log(`  ram plate dealt ${dealt.toFixed(1)}; colossus `
    + `${hp.toFixed(0)} -> ${colossus.hp.toFixed(0)} hp`);
  expect(dealt > 0 && colossus.alive, 'a boss takes a heavy ram hit without becoming weightless');
  expect(kinds.size >= 4 && world.roadTitanEvents.some(
    (event) => event.kind === ROAD_TITAN_EVENT.bossHit),
  'boss contact emits its own replicated impact fact');

  console.log(`\n${problems === 0 ? 'ROAD TITAN PROOF PASSED' : `${problems} ROAD TITAN CHECK(S) FAILED`}\n`);
  if (problems > 0) process.exitCode = 1;
} finally {
  await server.close();
}
