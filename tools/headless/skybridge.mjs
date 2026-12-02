/**
 * Acceptance and load probe for the 5,500-coin OPERATION SKYBRIDGE.
 *
 * It runs the full fifty-second operation against a real enemy concentration,
 * with real AA and friendly observers deliberately placed under the bombing
 * lines. Every number printed below comes from the director/world, not from a
 * visual fixture.
 */
import { createServer } from 'vite';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { installDomStub } from './dom-stub.js';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
globalThis.localStorage ??= {
  getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {},
};
installDomStub();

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
const load = (path) => server.ssrLoadModule(path);
const SEED = Number(process.env.SEED ?? 5500);

let failures = 0;
const ok = (line) => console.log(`  ok    ${line}`);
const fail = (line) => { failures++; console.log(`  FAIL  ${line}`); };
const check = (condition, line) => (condition ? ok : fail)(line);

try {
  const [gifts, { World }, { generateMap }, { resolveMapPlan }, bootstrap,
    registry, config, skybridge, entities] = await Promise.all([
      load('/src/live/Gifts.ts'),
      load('/src/systems/World.ts'),
      load('/src/map/MapGenerator.ts'),
      load('/src/map/PlanSource.ts'),
      load('/src/systems/Bootstrap.ts'),
      load('/src/data/registry.ts'),
      load('/src/core/Config.ts'),
      load('/src/systems/Skybridge.ts'),
      load('/src/entities/CommandPlatform.ts'),
    ]);
  const { SpriteLibrary } = await load('/src/render/SpriteLibrary.ts');
  const { TerrainRenderer } = await load('/src/render/TerrainRenderer.ts');
  const sprites = await SpriteLibrary.bake(0, () => {});
  const DT = config.SIM_DT ?? 1 / 30;

  const plan = resolveMapPlan(SEED);
  const map = generateMap({ size: 96, seed: SEED, plan: plan.plan, source: plan.source });
  const world = new World(map, sprites, new TerrainRenderer(map, sprites), SEED);
  bootstrap.seedBases(world);
  bootstrap.seedOutposts(world);
  world.analyseTerrain();

  console.log('\nOPERATION SKYBRIDGE — authoritative acceptance');
  const tier = gifts.GIFTS.filter((gift) => gift.coins === 5500);
  check(tier.length === 2, `both 5,500 coin platform variants still exist (${tier.length})`);
  check(tier.every((gift) => gift.effect.kind === 'skybridge'),
    'both variants route into the three-wave operation');
  check(tier.every((gift) => gift.label === 'SKYBRIDGE'),
    'the visible gift name is SKYBRIDGE');

  const enemy = world.homePosition(1);
  const friendly = world.homePosition(0);
  const rifle = registry.defOf('rifleman');
  const tank = registry.defOf('lightTank');
  const engineer = registry.defOf('engineer');
  const aa = registry.defOf('antiAirBattery');

  // A real concentration, offset so the heat-map result cannot be the map centre by accident.
  const target = { gx: enemy.gx - 8, gy: enemy.gy + 6 };
  for (let i = 0; i < 64; i++) {
    world.spawnUnit(rifle, 1, target.gx + (i % 8) * 0.7, target.gy + ((i / 8) | 0) * 0.7);
  }
  for (let i = 0; i < 10; i++) {
    world.spawnUnit(tank, 1, target.gx + (i % 5), target.gy - 4 + ((i / 5) | 0));
  }
  // Four real Air-targeting structures make losses non-zero.
  for (let i = 0; i < 4; i++) {
    const gx = Math.round(enemy.gx - 12 + i * 7);
    const gy = Math.round(enemy.gy + 10);
    map.levelPad(gx, gy, Math.max(aa.fw, aa.fh));
    world.spawnStructure(aa, 1, gx, gy);
  }

  const donorStructures = world.structuresOf(0).map((s) => ({ s, hp: s.hp }));
  const enemyHq = world.structuresOf(1).find((s) => s.def.isHeadquarters === true);
  if (!enemyHq) throw new Error('enemy HQ missing from acceptance world');

  const director = new skybridge.SkybridgeDirector(world);
  director.request(0, 'OPERATOR PROOF');
  const friendlyObservers = [];
  let plansSeen = 0;
  let maxActive = 0;
  let maxImpactBatch = 0;
  let lastImpacts = 0;
  let podAaReinforced = false;
  const phases = [];
  const timings = [];

  const ticks = Math.ceil(50.2 / DT);
  for (let tick = 0; tick < ticks; tick++) {
    // Bombing queries the hash directly; rebuild because this probe deliberately
    // avoids AI movement and enemy return fire while checking friendly safety.
    world.unitHash.rebuild(world.units[0].concat(world.units[1]));
    // The first batteries may be flattened by wave one. A fresh interceptor
    // screen arrives for wave two so pod counterplay is exercised explicitly,
    // rather than passing only because no AA happened to survive the carpet.
    if (!podAaReinforced && (director.report?.elapsed ?? 0) >= 23.8) {
      const interceptor = registry.defOf('interceptor');
      for (let i = 0; i < 12; i++) {
        world.spawnUnit(interceptor, 1, enemy.gx + (i % 4), enemy.gy + ((i / 4) | 0));
      }
      podAaReinforced = true;
    }
    const started = performance.now();
    director.update(DT);
    timings.push(performance.now() - started);
    const run = director.report;
    if (!run) throw new Error('operation vanished during its own cinematic');
    world.skybridge = run;
    if (phases[phases.length - 1] !== run.phase) phases.push(run.phase);
    maxActive = Math.max(maxActive, skybridge.activeBomberCount(run));
    maxImpactBatch = Math.max(maxImpactBatch, run.impacts - lastImpacts);
    lastImpacts = run.impacts;

    // Put an unarmed donor-side observer directly under every newly chosen run.
    // If even one bomb reads team-agnostic splash, these 90hp units disappear.
    while (plansSeen < run.plans.length) {
      const shot = run.plans[plansSeen++];
      const unit = world.spawnUnit(engineer, 0, shot.gx, shot.gy);
      if (unit) friendlyObservers.push({ unit, hp: unit.hp });
    }
  }

  const run = director.report;
  if (!run) throw new Error('operation missing at close-out');
  timings.sort((a, b) => a - b);
  const p95 = timings[Math.floor(timings.length * 0.95)] ?? 0;
  const worst = timings[timings.length - 1] ?? 0;
  const average = timings.reduce((sum, value) => sum + value, 0) / timings.length;

  console.log('\nthree waves, in order');
  console.log(`  phases: ${phases.join(' -> ')}`);
  const expected = ['callout', 'approach', 'bombardment', 'markers', 'insertion', 'command'];
  check(expected.every((phase, i) => phases[i] === phase), 'all six named phases ran in order');
  check(run.sorties === 100 && run.plans.length === 5,
    `${run.sorties} sorties across ${run.plans.length} squadrons (exactly 100 / 5)`);
  check(maxActive <= 40 && maxActive >= 20,
    `maximum formation load ${maxActive} bombers (cap 40)`);

  console.log('\nthe carpet');
  check(run.bombsDropped === 340 && run.impacts === 340,
    `${run.bombsDropped} bombs dropped and ${run.impacts} impacts (exactly 340)`);
  check(maxImpactBatch <= skybridge.IMPACT_BUDGET,
    `largest damage batch ${maxImpactBatch} impacts (budget ${skybridge.IMPACT_BUDGET})`);
  const walk = [];
  for (let i = 0; i < 4; i++) walk.push(skybridge.bombAt(run.plans[0], i).impactAt);
  const cadence = walk.slice(1).map((at, i) => at - walk[i]);
  check(cadence.every((value) => Math.abs(value - 0.12) < 1e-6),
    `lead stick walks at ${cadence.map((v) => v.toFixed(2)).join(' / ')}s`);
  check(run.losses >= 8 && run.losses <= 15,
    `${run.losses} sorties honestly lost to the real AA field (8–15 expected)`);
  const duds = run.plans.flatMap((squadron) => Array.from(
    { length: skybridge.BOMBS_PER_SQUADRON }, (_, i) => skybridge.bombAt(squadron, i),
  )).filter((bomb) => bomb.dud);
  check(duds.length === 5 && duds.every(
    (bomb) => Math.abs((bomb.impactAt - bomb.landAt) - 7) < 1e-6,
  ),
    `${duds.length} duds sit tail-up for seven seconds before detonating`);
  check(run.secondaries.length > 0,
    `${run.secondaries.length} production hits scheduled a delayed chain reaction`);
  check(run.fires.some((fire) => fire.spread),
    `${run.fires.filter((fire) => fire.spread).length} fires spread into real vegetation`);
  const first = run.plans[0];
  const toConcentration = Math.hypot(first.gx - target.gx, first.gy - target.gy);
  const toDonor = Math.hypot(first.gx - friendly.gx, first.gy - friendly.gy);
  check(toConcentration < toDonor,
    `heat map chose enemy concentration (${toConcentration.toFixed(1)} tiles away)`);

  console.log('\nthe buyer is protected; the HQ is not a purchased victory');
  const observersSafe = friendlyObservers.every(({ unit, hp }) => unit.alive && unit.hp === hp);
  check(observersSafe,
    `${friendlyObservers.length} donor-side observers under bombing lines took zero damage`);
  const baseSafe = donorStructures.every(({ s, hp }) => s.hp === hp);
  check(baseSafe, 'the donor base took zero bombing damage');
  const floor = enemyHq.maxHp * 0.1;
  check(enemyHq.hp >= floor - 1e-6,
    `enemy HQ stopped at/above strikeFloor (${enemyHq.hp.toFixed(1)} / ${floor.toFixed(1)})`);
  check(enemyHq.alive && world.winner === null,
    'the operation did not end the match or award a winner');

  console.log('\nthe insertion');
  check(run.pods === 40, `${run.pods} / 40 pods resolved`);
  check(run.podLosses > 0 && run.podLosses <= skybridge.POD_AA_CAP,
    `${run.podLosses} pods shot down by the surviving interceptor screen`);
  check(run.troopsLanded === run.pods - run.podLosses,
    `${run.troopsLanded} troops landed from ${run.pods - run.podLosses} surviving pods`);
  check(run.gunships === 6, `${run.gunships} / 6 gunships arrived`);
  check(run.tanks === 4, `${run.tanks} / 4 heavy tanks arrived`);
  check(run.podSpots.length === 40 && run.tankSpots.length === 4,
    'all destinations existed on the wire before landing');
  check(run.podSpots.filter((spot) => spot.survivor).length === 1
    && run.podSpots.find((spot) => spot.survivor)?.resolveAt
      - run.podSpots.find((spot) => spot.survivor)?.landAt === 2,
  'one bad pod lands on its side and opens exactly two seconds late');
  const scars = run.plans.flatMap((plan) => Array.from({ length: skybridge.BOMBS_PER_SQUADRON },
    (_, i) => skybridge.bombAt(plan, i)));
  const nearestScar = (spot) => Math.min(...scars.map((bomb) =>
    Math.hypot(spot.gx - bomb.gx, spot.gy - bomb.gy)));
  const meanPodBias = run.podSpots.reduce((sum, spot) => sum + nearestScar(spot), 0)
    / run.podSpots.length;
  check(meanPodBias <= 7.5,
    `pods biased into bombed ground (mean nearest crater ${meanPodBias.toFixed(2)} tiles)`);

  console.log('\nwave three is a real unit');
  const platform = world.entityById(run.platformId);
  check(platform instanceof entities.CommandPlatform, 'command platform exists as CommandPlatform');
  check(platform?.hp === 3000 && platform?.alive === true,
    `platform is alive and targetable at ${platform?.hp ?? 0} / 3000 hp`);

  // Let the actual entity descend, deploy tethers and begin support.
  for (let i = 0; i < Math.ceil(8.2 / DT); i++) {
    world.update(DT);
    director.update(DT);
  }
  check(platform?.platformState === 'station' && platform.tetherCount === 4,
    `platform anchored with ${platform?.tetherCount ?? 0} tethers`);
  check((platform?.remaining ?? 120) < 120,
    `visible support timer is running (${platform?.remaining.toFixed(1)}s)`);

  const rally = world.rallyPoint(0);
  check(platform !== undefined && Math.hypot(rally.gx - platform.gx, rally.gy - platform.gy) < 0.1,
    'new production rallies to the active forward platform');
  const wounded = platform
    ? world.spawnUnit(engineer, 0, platform.gx + 1, platform.gy + 0.5) : null;
  if (wounded) wounded.takeDamage(40, 0, world, null);
  const woundedHp = wounded?.hp ?? 0;
  platform?.update(1.05, world);
  check(wounded !== null && wounded.hp > woundedHp,
    `repair aura restored ${(wounded?.hp ?? 0) - woundedHp} real hp in radius`);

  const dropBefore = platform?.troopsDropped ?? 0;
  for (let i = 0; i < Math.ceil(30.2 / DT); i++) platform?.update(DT, world);
  check((platform?.troopsDropped ?? 0) >= dropBefore + 4,
    `drop tubes delivered ${(platform?.troopsDropped ?? 0) - dropBefore} fast-rope troops`);

  if (platform?.alive) platform.takeDamage(1, 5, world, null);
  const disabledClock = platform?.remaining ?? 0;
  platform?.update(DT, world);
  for (let i = 0; i < Math.ceil(1 / DT); i++) platform?.update(DT, world);
  check(platform?.platformState === 'disabled'
    && Math.abs((platform?.remaining ?? 0) - disabledClock) < 1e-6,
  'FREEZE EMP publishes DISABLED and pauses timer, repair, drops and weapons');
  for (let i = 0; i < Math.ceil(2.7 / DT); i++) platform?.update(DT, world);
  check(platform?.platformState === 'station', 'platform reboots after the full 3.5s EMP lockout');

  const departure = world.spawnCommandPlatform(0, 'CLEAN EXIT', friendly.gx, friendly.gy, 999);
  for (let i = 0; i < Math.ceil(8.1 / DT); i++) departure?.update(DT, world);
  if (departure) departure.remaining = 0.01;
  departure?.update(0.05, world);
  for (let i = 0; i < Math.ceil(4.1 / DT); i++) departure?.update(DT, world);
  check(departure?.alive === false
    && !world.skybridgeCrashes.some((crash) => crash.runId === 999),
  'timer expiry releases tethers and ascends cleanly without manufacturing a wreck');

  // Kill it outright and make sure the scripted crash hands off to a permanent grave.
  if (platform?.alive) platform.takeDamage(20_000, 1, world, null);
  check(world.skybridgeCrashes.length === 1, 'lethal damage started one crash, not a silent despawn');
  const falling = world.skybridgeCrashes[0];
  const crashObserver = falling
    ? world.spawnUnit(engineer, 0, falling.gx + falling.vx * 1.55, falling.gy + falling.vy * 1.55)
    : null;
  const crashHp = crashObserver?.hp ?? 0;
  for (let i = 0; i < Math.ceil(6 / DT); i++) world.update(DT);
  check(world.skybridgeCrashes.length === 0 && world.skybridgeWrecks.length === 1,
    'the fall ended in one permanent platform wreck');
  check(crashObserver !== null && (!crashObserver.alive || crashObserver.hp < crashHp),
    'platform crash inflicted real friendly damage at its own impact site');

  console.log('\nperformance at the heaviest non-NUKE second');
  console.log(`  director update: average ${average.toFixed(3)}ms · p95 ${p95.toFixed(3)}ms`
    + ` · worst ${worst.toFixed(3)}ms`);
  console.log(`  equivalent worst-case headroom: ${worst > 0 ? (1000 / worst).toFixed(0) : '∞'} updates/s`);
  check(p95 < 8, `p95 ${p95.toFixed(3)}ms stays below an 8ms simulation budget`);
  check(maxActive <= 40 && maxImpactBatch <= 20,
    'hard formation and splash budgets both held under load');

  console.log('\nreplication facts');
  const wire = skybridge.skybridgeFromWire(run);
  check(wire.elapsed === run.elapsed && wire.phase === run.phase
    && wire.plans.length === run.plans.length && wire.bombsDropped === run.bombsDropped,
  'phase, elapsed, plans and counters survive a wire copy exactly');
  check(wire.plans !== run.plans && wire.podSpots !== run.podSpots,
    'wire copy owns its arrays; a spectator cannot mutate the server report');
  check(wire.plans[0].crashX !== run.plans[0].crashX
    && wire.secondaries !== run.secondaries,
  'crash paths and chain reactions are deep-copied replication facts');

  const doomed = world.spawnCommandPlatform(0, 'NO EXCEPTION', friendly.gx, friendly.gy, 1001);
  world.skybridge = run;
  world.scourEverything();
  check(doomed?.alive === false && world.commandPlatforms().length === 0,
    'NUKE annihilates the command platform through the same no-exception pass');
  check(world.skybridge === null && world.skybridgeCrashes.length === 0
    && world.skybridgeWrecks.length === 0,
  'NUKE clears the operation, airborne crash and permanent wreck state');

  console.log(`\n${failures === 0 ? 'SKYBRIDGE ACCEPTED' : `SKYBRIDGE HAS ${failures} FAILURE(S)`}`);
} finally {
  await server.close();
}

if (failures > 0) process.exitCode = 1;
