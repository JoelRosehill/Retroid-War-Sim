/**
 * Proof that the 7,000-coin Colossus is not an expensive reskin.
 *
 *   node tools/headless/colossus-ops.mjs
 *
 * This runs a controlled two-minute battle with targets continually present,
 * then verifies the three independent powers, permanent beam scars, damage,
 * Aegis reduction, custom entity class and the exclusive death monument.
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
    { World }, { Colossus }, { generateMap }, { resolveMapPlan },
    { seedBases }, { defOf }, { SpriteLibrary, WALK_CYCLE }, { TerrainRenderer },
    { HeroKind }, gifts, config, { WorldReplica },
  ] = await Promise.all([
    load('/src/systems/World.ts'),
    load('/src/entities/Colossus.ts'),
    load('/src/map/MapGenerator.ts'),
    load('/src/map/PlanSource.ts'),
    load('/src/systems/Bootstrap.ts'),
    load('/src/data/registry.ts'),
    load('/src/render/SpriteLibrary.ts'),
    load('/src/render/TerrainRenderer.ts'),
    load('/src/systems/Heroes.ts'),
    load('/src/live/Gifts.ts'),
    load('/src/core/Config.ts'),
    load('/src/net/Replica.ts'),
  ]);

  const SEED = 77117;
  const DT = config.SIM_DT ?? 1 / 30;
  const plan = resolveMapPlan(SEED);
  const map = generateMap({ size: 96, seed: SEED, plan: plan.plan, source: plan.source });
  // A controlled arena removes water/cliffs as an explanation for a silent
  // power cycle. It changes no combat rule and is made before NavGrid exists.
  map.levelPad(34, 34, 27);
  const sprites = await SpriteLibrary.bake(0, () => {});
  const terrain = new TerrainRenderer(map, sprites);
  const world = new World(map, sprites, terrain, SEED);

  console.log('\nthe gift and the chassis');
  const tier = gifts.GIFTS.filter((gift) => gift.coins === 7000);
  const cheap = gifts.GIFTS.filter((gift) => gift.coins === 1000);
  expect(tier.length === 2 && tier.every((gift) => gift.effect.kind === 'units'
    && gift.effect.unitId === 'colossus' && gift.effect.count === 2),
  'both 7,000-coin gifts deploy exactly two purpose-built Colossi');
  expect(cheap.every((gift) => gift.effect.kind !== 'commander'
    || gift.effect.unitId === 'roadTitan'),
  'the 1,000-coin tier deploys the separate Road Titan');

  const colossus = world.spawnUnit(defOf('colossus'), 0, 47, 47);
  if (!(colossus instanceof Colossus)) throw new Error('colossus def did not select Colossus');
  world.heroes.attach(colossus, { kind: HeroKind.Colossus, donor: 'PROOF' }, world.elapsed);
  expect(colossus.maxHp === 3400 && colossus.def.tier === 99,
    'the gift chassis is 3,400 hp and cannot enter an AI production queue');

  console.log('\nthe chassis walks instead of sliding');
  const marcher = world.spawnUnit(defOf('colossus'), 0, 38, 38);
  if (!(marcher instanceof Colossus)) throw new Error('march probe did not spawn a Colossus');
  const sample = world.map.idx(38, 38);
  console.log(`  arena sample blocked=${world.map.blocked[sample]}`
    + ` biome=${world.map.biome[sample]} prop=${world.map.prop[sample]}`
    + ` occupied=${world.nav.occupancy[sample]} moveClass=${marcher.moveClass}`);
  let route = null;
  routeSearch: for (let y = 34; y <= 60; y += 1) {
    for (let x = 34; x <= 52; x += 1) {
      let clear = true;
      for (let step = 0; step <= 8; step += 1) {
        if (world.nav.passable(x + step, y, marcher.moveClass)) continue;
        clear = false;
        break;
      }
      if (!clear) continue;
      route = { x, y };
      break routeSearch;
    }
  }
  if (!route) throw new Error('controlled arena has no eight-tile walking lane');
  marcher.gx = route.x + 0.5;
  marcher.gy = route.y + 0.5;
  const marchStart = { gx: marcher.gx, gy: marcher.gy };
  /*
   * Give the movement implementation a known flat waypoint directly. The
   * asynchronous path queue belongs to a different test and, with the seeded
   * bases active, can legitimately replace this toy order before the marcher
   * takes its first step. This proof is specifically about the vehicle mover
   * advancing the animation phase from distance actually covered.
   */
  const goalX = route.x + 8;
  marcher.path = Int32Array.of(route.y * world.map.size + goalX);
  marcher.pathIndex = 0;
  marcher.hasMoveGoal = true;
  marcher.moveGoalX = goalX + 0.5;
  marcher.moveGoalY = route.y + 0.5;
  console.log(`  route ${marcher.path.length} waypoint · start passable=`
    + `${world.nav.passable(route.x, route.y, marcher.moveClass)}`
    + ` · goal passable=${world.nav.passable(goalX, route.y, marcher.moveClass)}`);
  for (let tick = 0; tick < Math.round(7 / DT); tick += 1) world.update(DT);
  console.log(`  mover speed ${marcher.speed.toFixed(2)} · path `
    + `${marcher.pathIndex}/${marcher.path.length} · alive=${marcher.alive}`);
  const marched = Math.hypot(marcher.gx - marchStart.gx, marcher.gy - marchStart.gy);
  const gait = marcher.walkPhase;
  console.log(`  moved ${marched.toFixed(2)} tiles · gait phase ${gait.toFixed(2)}`);
  expect(marched > 1 && gait > 0.75,
    'actual distance advances the three-frame Colossus gait');
  marcher.stop();

  console.log('\nthe replicated pair walks instead of sliding');
  const replicaMate = world.spawnUnit(defOf('colossus'), 1, route.x + 0.5, route.y + 3.5);
  if (!(replicaMate instanceof Colossus)) throw new Error('replica mate was not a Colossus');
  const replica = new WorldReplica(world);
  replica.ready = true;
  const walkers = [marcher, replicaMate];
  const replicaStarts = walkers.map((walker) => ({ gx: walker.gx, gy: walker.gy }));
  for (const [index, walker] of walkers.entries()) {
    // `trackFor` is the exact ordinary-snapshot interpolation path. It is a
    // TypeScript-private method rather than a JS #field, deliberately reached
    // here so this regression test fails if a spectator can only slide again.
    replica.trackFor(walker, walker.gx, walker.gy, walker.z, walker.facing, walker.aimFacing);
  }
  const beforeReplicaGait = walkers.map((walker) => walker.walkPhase);
  const selectedPoses = walkers.map(() => new Set());
  /*
   * Feed the same small legs a 15 Hz server emits. A single multi-tile target
   * would legitimately cross several chunky poses between rendered frames;
   * that is a teleport test, not a walking test. The Pixi headless stub also
   * aliases all Texture objects, so inspect the exact selector `Unit.syncView`
   * uses rather than comparing stub texture identity.
   */
  for (let leg = 1; leg <= 24; leg += 1) {
    for (let i = 0; i < walkers.length; i += 1) {
      const walker = walkers[i];
      replica.trackFor(
        walker,
        replicaStarts[i].gx + (i === 0 ? 0.1 : -0.1) * leg,
        replicaStarts[i].gy,
        walker.z,
        walker.facing,
        walker.aimFacing,
      );
    }
    for (let frame = 0; frame < 2; frame += 1) {
      replica.update(DT);
      for (let i = 0; i < walkers.length; i += 1) {
        const phase = walkers[i].walkPhase;
        selectedPoses[i].add(WALK_CYCLE[Math.floor(phase * 3.2) % WALK_CYCLE.length]);
      }
    }
  }
  const replicaGaits = walkers.map((walker, i) => walker.walkPhase - beforeReplicaGait[i]);
  console.log(`  client gait ${replicaGaits.map((phase) => phase.toFixed(2)).join(' / ')}`
    + ` · distinct poses ${selectedPoses.map((poses) => poses.size).join(' / ')}`);
  expect(replicaGaits.every((phase) => phase > 1.5),
    'both spectator-side Colossi advance gait from interpolated distance');
  expect(selectedPoses.every((poses) => poses.size >= 3),
    'both spectator-side Colossi visibly cycle all three walking poses');

  // Bases are intentionally seeded after the walking lane. Their large
  // footprints are relevant to combat but not to proving a chassis gait.
  seedBases(world);

  /*
   * Engineers are deliberate: they are real, targetable ground units, but
   * unarmed. The first version used tanks and proved only that twenty-eight
   * enemies can kill one machine before its second cycle. Killability is tested
   * separately below; this section measures whether every timer keeps firing.
   */
  const enemyDefs = ['engineer'];
  let serial = 0;
  const reinforce = () => {
    let alive = 0;
    for (const unit of world.unitsOf(1)) {
      if (!unit.alive) continue;
      // Keep the firing range around the subject. Otherwise it can clear the
      // first ring between samples, acquire a distant HQ, and end the match —
      // which tests lethality but not a two-minute cycle rate.
      const angle = (alive * 2.399963) % (Math.PI * 2);
      const radius = 4.2 + (alive % 6) * 0.9;
      unit.gx = colossus.gx + Math.cos(angle) * radius;
      unit.gy = colossus.gy + Math.sin(angle) * radius;
      unit.stop();
      alive += 1;
    }
    while (alive < 28) {
      const angle = (serial * 2.399963) % (Math.PI * 2);
      const radius = 4.2 + (serial % 6) * 0.9;
      const x = 47 + Math.cos(angle) * radius;
      const y = 47 + Math.sin(angle) * radius;
      const enemy = world.spawnUnit(defOf(enemyDefs[serial % enemyDefs.length]), 1, x, y);
      serial += 1;
      if (!enemy) break;
      enemy.focusTarget(colossus);
      alive += 1;
    }
  };
  reinforce();

  const RUN_SECONDS = 120;
  for (let tick = 0; tick < Math.round(RUN_SECONDS / DT) && colossus.alive; tick += 1) {
    if (tick % Math.round(1 / DT) === 0) reinforce();
    world.update(DT);
  }

  console.log('\nproof of life — two minutes with enemies continuously present');
  console.log(`  Triune Lance sweeps       ${colossus.lanceSweeps}`);
  console.log(`  Seismic Crown pulses     ${colossus.stompPulses}`);
  console.log(`  Aegis activations         ${colossus.aegisPulses}`);
  console.log(`  power damage              ${Math.round(colossus.powerDamage)}`);
  console.log(`  permanent trench tiles   ${world.marks.trenchTiles}`);
  console.log(`  streamed release facts   ${world.colossusEvents.length}`);
  expect(colossus.lanceSweeps >= 7, 'Triune Lance released at least seven times');
  expect(colossus.stompPulses >= 5, 'Seismic Crown released at least five times');
  expect(colossus.aegisPulses >= 3, 'Aegis visibly cycled at least three times');
  expect(colossus.powerDamage > 0, 'the powers dealt real simulation damage');
  expect(world.marks.trenchTiles >= colossus.lanceSweeps,
    'every lance left permanent scorched ground behind it');
  const eventKinds = new Set(world.colossusEvents.map((event) => event.kind));
  expect(eventKinds.size === 3, 'lance, stomp and Aegis all emitted spectator facts');

  console.log('\nthe Aegis reduces damage; it never grants immunity');
  const shielded = world.spawnUnit(defOf('colossus'), 0, 38, 38);
  const bare = world.spawnUnit(defOf('colossus'), 0, 40, 38);
  shielded.aegisFor = 2;
  const shieldedDamage = shielded.takeDamage(200, 0, world, null);
  const bareDamage = bare.takeDamage(200, 0, world, null);
  const ratio = shieldedDamage / bareDamage;
  console.log(`  200-point hit: ${shieldedDamage.toFixed(1)} through Aegis / ${bareDamage.toFixed(1)} bare`);
  expect(shieldedDamage > 0 && Math.abs(ratio - 0.55) < 0.01,
    'Aegis passes exactly 55% of otherwise-identical damage');

  console.log('\nthe death belongs to the tier');
  const before = world.monuments.list.length;
  colossus.takeDamage(999999, 1, world, null);
  expect(!colossus.alive, 'the Colossus remains killable');
  expect(world.monuments.list.length === before + 1,
    'its death records one permanent named statue');

  const ordinary = world.spawnUnit(defOf('roadTitan'), 0, 42, 42);
  world.heroes.attach(ordinary, { kind: HeroKind.Titan, donor: 'CHEAPER' }, world.elapsed);
  ordinary.takeDamage(999999, 1, world, null);
  expect(world.monuments.list.length === before + 1,
    'the 1,000-coin Road Titan still leaves no Colossus statue');

  console.log(`\n${problems === 0 ? 'COLOSSUS PROOF PASSED' : `${problems} COLOSSUS CHECK(S) FAILED`}\n`);
  if (problems > 0) process.exitCode = 1;
} finally {
  await server.close();
}
