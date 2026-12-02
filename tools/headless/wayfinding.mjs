/**
 * Does anything on this map stand still?
 *
 * `Wayfinding` makes one claim: no unit stays in the same place for five
 * seconds unless it is standing still for a reason. That is a claim about
 * positions over time, which is exactly the sort of thing a headless run can
 * check and a person watching a broadcast cannot — a viewer sees one soldier in
 * one shot and has no way to know it has been there for four minutes.
 *
 * Two halves:
 *
 *   · A controlled bench, where one unit is put on the map with no orders and
 *     nothing else is running, so the trigger, the exemptions and the unstick
 *     can each be measured on their own.
 *   · A real match with both armies, where the same measurement is taken
 *     independently of the system under test — the probe tracks every position
 *     itself and counts the frozen, rather than believing the counter.
 *
 *   node tools/headless/wayfinding.mjs 88 6
 */
import { createServer } from 'vite';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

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

let ok = 0;
let bad = 0;
const pass = (m) => { ok++; console.log(`  ok    ${m}`); };
const fail = (m) => { bad++; console.log(`  FAIL  ${m}`); };

try {
  const [{ World }, { AIController }, { PROFILES }, { generateMap },
    { resolveMapPlan }, { seedBases, seedOutposts }, { STALL_SECONDS },
    { defOf }, config] = await Promise.all([
      load('/src/systems/World.ts'),
      load('/src/ai/AIController.ts'),
      load('/src/ai/Profiles.ts'),
      load('/src/map/MapGenerator.ts'),
      load('/src/map/PlanSource.ts'),
      load('/src/systems/Bootstrap.ts'),
      load('/src/systems/Wayfinding.ts'),
      load('/src/data/registry.ts'),
      load('/src/core/Config.ts'),
    ]);
  const { SpriteLibrary } = await load('/src/render/SpriteLibrary.ts');
  const { TerrainRenderer } = await load('/src/render/TerrainRenderer.ts');
  const { MoveClass } = await load('/src/pathfinding/NavGrid.ts');

  const sprites = await SpriteLibrary.bake(0, () => {});
  const DT = config.SIM_DT ?? 1 / 30;

  const build = (seed) => {
    const plan = resolveMapPlan(seed);
    const map = generateMap({ size: 96, seed, plan: plan.plan, source: plan.source });
    const world = new World(map, sprites, new TerrainRenderer(map, sprites), seed);
    seedBases(world);
    seedOutposts(world);
    world.analyseTerrain();
    return world;
  };

  const run = (world, seconds, agents = []) => {
    const ticks = Math.round(seconds / DT);
    for (let i = 0; i < ticks; i++) {
      for (const a of agents) a.update(DT);
      world.update(DT);
      if (world.winner !== null) return i * DT;
    }
    return seconds;
  };

  /** Somewhere flat and legal, well away from either base. */
  const emptyGround = (world) => {
    const mid = Math.round(world.map.size / 2);
    const spot = world.nav.nearestPassable(mid, mid, MoveClass.Ground, 20);
    return spot ?? { x: mid, y: mid };
  };

  // --- 1. the trigger --------------------------------------------------------
  console.log('\na unit with nothing to do, and nothing else running');
  {
    const world = build(SEED);
    const at = emptyGround(world);
    const man = world.spawnUnit(defOf('rifleman'), 0, at.x + 0.5, at.y + 0.5);
    if (!man) throw new Error('could not place the test unit');

    /*
     * Just under the limit first.
     *
     * A watchdog that fires early is as wrong as one that never fires: five
     * seconds is short enough that a unit pausing to turn around must not trip
     * it, and this is the half of the rule that is easy to break by accident.
     */
    /*
     * Asked of the unit, not of the counter.
     *
     * `seedBases` puts both armies on the map, so the world's forced total
     * counts their idle men too — the first version of this probe read it and
     * reported eight orders against a test unit that had received none. The
     * lease is the per-unit answer: nothing but the watchdog ever sets it.
     */
    run(world, STALL_SECONDS - 0.7);
    if (man.forcedMarch <= 0 && !man.hasMoveGoal) {
      pass(`nothing is ordered before ${STALL_SECONDS}s`);
    } else fail(`it was ordered after only ${(STALL_SECONDS - 0.7).toFixed(1)}s`);

    run(world, 1.4);
    const enemyHome = world.homePosition(1);
    const aimed = Math.hypot(man.moveGoalX - enemyHome.gx, man.moveGoalY - enemyHome.gy);
    console.log(`  after ${STALL_SECONDS}s: lease=${man.forcedMarch.toFixed(1)}s`
      + ` goal=(${man.moveGoalX},${man.moveGoalY})`
      + ` enemy base=(${Math.round(enemyHome.gx)},${Math.round(enemyHome.gy)})`
      + ` gap=${aimed.toFixed(1)} tiles`);
    if (man.forcedMarch > 0) pass('a unit standing still for five seconds is ordered');
    else fail('the watchdog never fired');
    if (man.hasMoveGoal && aimed <= 6) pass('and the order points at the enemy base');
    else fail(`the order pointed ${aimed.toFixed(1)} tiles from the enemy base`);

    // And it actually goes. A move goal nothing acts on would be the same bug
    // with a counter attached.
    const from = { gx: man.gx, gy: man.gy };
    run(world, 12);
    const travelled = Math.hypot(man.gx - from.gx, man.gy - from.gy);
    console.log(`  and walked ${travelled.toFixed(1)} tiles in the twelve seconds after`);
    if (travelled >= 3) pass('the ordered unit actually moves');
    else fail(`it only covered ${travelled.toFixed(1)} tiles`);
  }

  // --- 2. the exemptions -----------------------------------------------------
  console.log('\nthe cases where standing still is the job');
  {
    const cases = [
      ['shut down by an EMP', (u) => { u.disabledFor = 30; }],
      ['face-down bleeding out', (u) => { u.downedFor = 30; }],
      ['inside a saucer’s hold', (u) => { u.visible = false; }],
      ['still arriving', (u) => { u.materialiseSeconds = 30; }],
    ];
    for (const [name, prepare] of cases) {
      const world = build(SEED);
      const at = emptyGround(world);
      const man = world.spawnUnit(defOf('rifleman'), 0, at.x + 0.5, at.y + 0.5);
      prepare(man);
      run(world, STALL_SECONDS + 4);
      if (man.forcedMarch <= 0 && !man.hasMoveGoal) pass(`${name}: left alone`);
      else fail(`${name}: force-marched anyway`);
    }
  }

  // --- 3. the machines that steer themselves ---------------------------------
  console.log('\nand the machines with their own movement');
  {
    const world = build(SEED);
    const saucer = world.spawnSaucer(0, 'PATRON');
    if (!saucer) {
      fail('could not spawn a saucer to check');
    } else {
      // Pinned in place, which for anything else would be four forced orders.
      const held = { gx: saucer.gx, gy: saucer.gy };
      const ticks = Math.round(14 / DT);
      for (let i = 0; i < ticks; i++) {
        world.update(DT);
        saucer.gx = held.gx;
        saucer.gy = held.gy;
      }
      console.log(`  saucer.selfDirected=${saucer.selfDirected}`
        + ` lease=${saucer.forcedMarch.toFixed(1)}s`);
      if (saucer.selfDirected === true && saucer.forcedMarch <= 0) {
        pass('a saucer holding station is not marched at the enemy base');
      } else fail('the saucer was force-marched at the enemy base');
    }
  }

  // --- 4. the unstick --------------------------------------------------------
  console.log('\na man standing somewhere he cannot stand');
  {
    const world = build(SEED);
    let water = null;
    for (let y = 4; y < world.map.size - 4 && !water; y++) {
      for (let x = 4; x < world.map.size - 4; x++) {
        if (world.nav.passable(x, y, MoveClass.Ground)) continue;
        // Needs legal ground within reach, or the unstick correctly refuses.
        if (!world.nav.nearestPassable(x, y, MoveClass.Ground, 6)) continue;
        water = { x, y };
        break;
      }
    }
    if (!water) {
      console.log('  no impassable tile with legal ground nearby on this map — skipped');
    } else {
      const man = world.spawnUnit(defOf('rifleman'), 0, water.x + 0.5, water.y + 0.5);
      man.gx = water.x + 0.5;
      man.gy = water.y + 0.5;
      run(world, 30);
      const ends = world.nav.passable(man.gx | 0, man.gy | 0, MoveClass.Ground);
      console.log(`  put on (${water.x},${water.y}); ended on `
        + `(${man.gx | 0},${man.gy | 0}) passable=${ends}`
        + ` unstuck=${world.wayfinding.unstuck}`);
      if (ends) pass('he ends up on ground he is allowed to stand on');
      else fail('he was still standing on impassable ground after thirty seconds');
    }
  }

  // --- 5. real matches, measured independently -------------------------------
  /*
   * Three seeds, not one.
   *
   * Every change to this system reshuffles the match it is measured on — units
   * that used to be stuck now arrive somewhere and die there, so the ids, the
   * fights and the ground each side ends up on are all different. Two runs of
   * one seed cannot be compared across a change, and tuning on a number that
   * moves for unrelated reasons is how a system gets fitted to one match. The
   * worst case across three is a fact about the system.
   */
  console.log(`
${MINUTES} minutes of real war, three times`);
  let anyForced = 0;
  let worstEver = 0;
  let worstSeed = 0;
  let spellRate = 0;
  for (const seed of [SEED, SEED + 1, SEED + 2]) {
    const world = build(seed);
    const flip = ((seed >>> 3) & 1) === 1;
    const profiles = flip ? [PROFILES[1], PROFILES[0]] : [PROFILES[0], PROFILES[1]];
    const agents = [
      new AIController(world, 0, profiles[0], seed + 11),
      new AIController(world, 1, profiles[1], seed + 29),
    ];

    /*
     * The probe keeps its own book.
     *
     * Reading `wayfinding.stalled` would only prove the system agrees with
     * itself. This tracks every position from outside it, on the same rule the
     * system uses for what counts as movement, and reports the worst case: the
     * longest any single unit went without going anywhere.
     */
    const seen = new Map();
    let worst = 0;
    let worstId = 0;
    let frozenTen = 0;
    const ticks = Math.round((MINUTES * 60) / DT);

    for (let i = 0; i < ticks; i++) {
      for (const a of agents) a.update(DT);
      world.update(DT);
      if (world.winner !== null) break;

      for (const team of [0, 1]) {
        for (const unit of world.unitsOf(team)) {
          if (!unit.alive || unit.selfDirected) continue;
          // The same exemptions the system honours; counting a medic mid-treat
          // as frozen would be measuring the wrong thing.
          const busy = unit.disabledFor > 0 || unit.isDowned || !unit.visible
            || unit.age < unit.materialiseSeconds
            || unit.state === 2 || unit.state === 3 || unit.state === 4;
          const mark = seen.get(unit.id);
          if (!mark) {
            seen.set(unit.id, { gx: unit.gx, gy: unit.gy, still: 0, counted: false });
            continue;
          }
          if (busy || Math.hypot(unit.gx - mark.gx, unit.gy - mark.gy) >= 0.35) {
            mark.gx = unit.gx;
            mark.gy = unit.gy;
            mark.still = 0;
            mark.counted = false;
            continue;
          }
          mark.still += DT;
          if (mark.still > worst) { worst = mark.still; worstId = unit.id; }
          if (mark.still >= 10 && !mark.counted) { mark.counted = true; frozenTen++; }
        }
      }
    }

    const minutes = world.elapsed / 60;
    console.log(`  seed ${seed}: ${world.elapsed.toFixed(0)}s, ${seen.size} units,`
      + ` ${world.wayfinding.forced} forced orders`
      + ` (${(world.wayfinding.forced / minutes).toFixed(0)}/min),`
      + ` ${world.wayfinding.drifted} ticks walked by hand,`
      + ` ${world.wayfinding.unstuck} unstuck`);
    console.log(`    longest spell without moving: ${worst.toFixed(1)}s (unit ${worstId});`
      + ` spells over ten seconds: ${frozenTen}`);
    anyForced += world.wayfinding.forced;
    spellRate += frozenTen / minutes;
    if (worst > worstEver) { worstEver = worst; worstSeed = seed; }
  }

  if (anyForced > 0) pass('the watchdog fires in a real match');
  else fail('nothing was ever ordered — the war is perfect or the hook is dead');

  /*
   * Fifteen, derived rather than chosen to fit.
   *
   * Five seconds to notice a unit has stopped, up to four more before it is
   * re-ordered, two after that before it is walked by hand: eleven is what the
   * design allows, and the rest is slack for a unit that spends part of that
   * window legitimately busy. The same measurement before this system existed
   * read 313 seconds.
   */
  console.log(`  worst across all three: ${worstEver.toFixed(1)}s (seed ${worstSeed})`);
  if (worstEver <= 15) {
    pass(`no unit anywhere stood still longer than ${worstEver.toFixed(1)}s`);
  } else fail(`a unit stood still for ${worstEver.toFixed(1)}s on seed ${worstSeed}`);

  const perMinute = spellRate / 3;
  console.log(`  ten-second spells: ${perMinute.toFixed(2)} per minute of war`);
  if (perMinute <= 1) pass('and long spells are rare rather than routine');
  else fail(`${perMinute.toFixed(2)} ten-second spells a minute is not rare`);

  console.log(`\nwayfinding ok=${ok} FAIL=${bad}`);
} finally {
  await server.close();
}

process.exit(bad === 0 ? 0 : 1);
