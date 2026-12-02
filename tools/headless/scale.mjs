/**
 * Does the engine hold up at theatre scale?
 *
 * The phase-0 gate of the THEATRE update. A 448-tile map is twenty-two times
 * the area the simulation was tuned on, and three things were known to break
 * before it: path requests ran out of budget and came back empty, every
 * targeting search walked the whole enemy structure list, and nobody had
 * measured what a tick costs with eight hundred units on the board.
 *
 *   node tools/headless/scale.mjs --map 448 --units 800 --seconds 90
 *
 * Reports, and checks against the plan's targets:
 *
 *   · how long the map takes to generate and analyse
 *   · long routes: found or not, every step legal, length against the optimum
 *   · the cost of a tick with the army marching and fighting
 */
import { createServer } from 'vite';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const tools = resolve(root, 'tools/headless');

const args = new Map();
for (let i = 2; i < process.argv.length; i += 2) {
  args.set(process.argv[i].replace(/^--/, ''), process.argv[i + 1]);
}
const MAP = Number(args.get('map') ?? 448);
const SEED = Number(args.get('seed') ?? 4471);
const UNITS = Number(args.get('units') ?? 800);
const SECONDS = Number(args.get('seconds') ?? 90);
const ROUTES = Number(args.get('routes') ?? 160);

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
const check = (cond, m) => (cond ? pass(m) : fail(m));
const ms = (t) => `${t.toFixed(0)} ms`;

try {
  const [{ World }, { generateMap }, { resolveMapPlan }, { seedBases, seedOutposts },
    registry, { AStar }, nav, config] = await Promise.all([
      load('/src/systems/World.ts'),
      load('/src/map/MapGenerator.ts'),
      load('/src/map/PlanSource.ts'),
      load('/src/systems/Bootstrap.ts'),
      load('/src/data/registry.ts'),
      load('/src/pathfinding/AStar.ts'),
      load('/src/pathfinding/NavGrid.ts'),
      load('/src/core/Config.ts'),
    ]);
  const { SpriteLibrary } = await load('/src/render/SpriteLibrary.ts');
  const { TerrainRenderer } = await load('/src/render/TerrainRenderer.ts');
  const { defOf } = registry;
  const sprites = await SpriteLibrary.bake(0, () => {});
  const DT = config.SIM_DT ?? 1 / 30;
  const Ground = 0;

  // --- 1. Build ----------------------------------------------------------------
  console.log(`\n${MAP}-tile map, seed ${SEED}`);
  let t = performance.now();
  const plan = resolveMapPlan(SEED);
  const map = generateMap({ size: MAP, seed: SEED, plan: plan.plan, source: plan.source });
  const generated = performance.now() - t;

  t = performance.now();
  const world = new World(map, sprites, new TerrainRenderer(map, sprites), SEED);
  seedBases(world);
  seedOutposts(world);
  const seeded = performance.now() - t;

  t = performance.now();
  world.analyseTerrain();
  const analysed = performance.now() - t;
  console.log(`  generate ${ms(generated)} · world + bases ${ms(seeded)} · analyse ${ms(analysed)}`);
  {
    // What the browser has to hold: scenery that is a sprite of its own, and
    // the terrain chunks a camera can ask for.
    const { isTallPropKind } = await load('/src/map/BiomeTypes.ts');
    let tall = 0;
    for (let i = 0; i < MAP * MAP; i++) if (map.prop[i] !== 0 && isTallPropKind(map.prop[i])) tall++;
    const chunks = Math.ceil(MAP / 16) ** 2;
    console.log(`  ${tall} tall props · ${chunks} terrain chunks`);
  }
  check(generated < 20000, `map generates in under 20 s (${ms(generated)})`);
  check(world.groundRouteBetweenBases(), 'the two bases are joined by ground');
  check(world.chokepoints.length > 0 || world.holdingGrounds(0).length > 0,
    `terrain analysis found ground to hold (${world.chokepoints.length} chokepoints)`);

  // --- 2. Routes -----------------------------------------------------------------
  const grid = world.nav;
  let seedState = SEED >>> 0;
  const rand = () => {
    seedState = (seedState * 1664525 + 1013904223) >>> 0;
    return seedState / 0x100000000;
  };
  const home = world.homePosition(0);
  const homeTile = grid.nearestPassable(home.gx | 0, home.gy | 0, Ground, 20);
  const pick = () => {
    for (let tries = 0; tries < 4000; tries++) {
      const x = (rand() * MAP) | 0;
      const y = (rand() * MAP) | 0;
      if (grid.passable(x, y, Ground) && world.sameLandmass(x, y, homeTile.x, homeTile.y)) return { x, y };
    }
    return null;
  };

  /** Walk a returned path tile by tile and report the first illegal step. */
  const illegalStep = (sx, sy, waypoints) => {
    let x = sx;
    let y = sy;
    for (const index of waypoints) {
      const tx = index % MAP;
      const ty = (index / MAP) | 0;
      const dx = Math.abs(tx - x);
      const dy = Math.abs(ty - y);
      const stepX = x < tx ? 1 : -1;
      const stepY = y < ty ? 1 : -1;
      let error = dx - dy;
      let guard = dx + dy + 2;
      while ((x !== tx || y !== ty) && guard-- > 0) {
        const doubled = error * 2;
        let nx = x;
        let ny = y;
        if (doubled > -dy) { error -= dy; nx += stepX; }
        if (doubled < dx) { error += dx; ny += stepY; }
        if (!grid.stepAllowed(x, y, nx, ny, Ground)) return `${x},${y} -> ${nx},${ny}`;
        x = nx;
        y = ny;
      }
    }
    return null;
  };
  const lengthOf = (sx, sy, waypoints) => {
    let x = sx;
    let y = sy;
    let total = 0;
    for (const index of waypoints) {
      const tx = index % MAP;
      const ty = (index / MAP) | 0;
      total += Math.hypot(tx - x, ty - y);
      x = tx;
      y = ty;
    }
    return total;
  };

  const reference = new AStar(grid);
  let found = 0;
  let illegal = 0;
  let firstIllegal = null;
  let wrongEnd = 0;
  let expansions = 0;
  let worstExpansions = 0;
  let longTrips = 0;
  const ratios = [];
  t = performance.now();
  const pairs = [];
  for (let i = 0; i < ROUTES; i++) {
    const a = pick();
    const b = pick();
    if (a && b) pairs.push([a, b]);
  }
  for (const [a, b] of pairs) {
    const result = world.paths.searchNow(a.x, a.y, b.x, b.y, Ground, 6000);
    expansions += result.expanded;
    worstExpansions = Math.max(worstExpansions, result.expanded);
    if (Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) >= 40) longTrips++;
    if (!result.found) continue;
    found++;
    const broken = illegalStep(a.x, a.y, result.waypoints);
    if (broken) { illegal++; firstIllegal ??= broken; }
    const last = result.waypoints[result.waypoints.length - 1];
    if (last !== undefined && last !== b.y * MAP + b.x) wrongEnd++;
  }
  const routed = performance.now() - t;

  // Against the optimum, on a sample: the tile search with no cap at all.
  for (const [a, b] of pairs.slice(0, 24)) {
    const mine = world.paths.searchNow(a.x, a.y, b.x, b.y, Ground, 6000);
    const best = reference.search(a.x, a.y, b.x, b.y, Ground, MAP * MAP * 2);
    if (mine.found && best.found) {
      ratios.push(lengthOf(a.x, a.y, mine.waypoints) / Math.max(1, lengthOf(a.x, a.y, best.waypoints)));
    }
  }
  ratios.sort((p, q) => p - q);
  const medianRatio = ratios[ratios.length >> 1] ?? NaN;
  const worstRatio = ratios[ratios.length - 1] ?? NaN;

  console.log(`\nroutes: ${pairs.length} random pairs on the main landmass, ${longTrips} of them 40+ tiles`);
  console.log(`  ${found}/${pairs.length} found · mean ${(expansions / pairs.length).toFixed(0)} expansions`
    + ` · worst ${worstExpansions} · ${(routed / pairs.length).toFixed(2)} ms each`);
  console.log(`  length vs optimum: median x${medianRatio.toFixed(3)}, worst x${worstRatio.toFixed(3)}`
    + ` (${ratios.length} sampled)`);
  console.log(`  graph answered ${world.paths.graphRoutes}, missed ${world.paths.graphMisses}`);
  check(found === pairs.length, `every route on one landmass is found (${found}/${pairs.length})`);
  check(illegal === 0, `every step of every route is legal${firstIllegal ? ` — first bad: ${firstIllegal}` : ''}`);
  check(wrongEnd === 0, `every route ends on its goal (${wrongEnd} did not)`);
  check(worstExpansions <= 6000, `no route needs more than one tick's cap (worst ${worstExpansions})`);
  check(medianRatio < 1.08, `median route within 8% of the shortest (x${medianRatio.toFixed(3)})`);
  check(worstRatio < 1.35, `worst route within 35% of the shortest (x${worstRatio.toFixed(3)})`);

  // --- 3. A tick with an army on it -------------------------------------------------
  const roster = ['rifleman', 'rifleman', 'heavyGunner', 'antiTank', 'lightJeep', 'lightTank',
    'heavyTank', 'apc', 'artilleryTruck', 'medic'];
  const perSide = Math.round(UNITS / 2);
  const spawned = [0, 0];
  for (const team of [0, 1]) {
    const base = world.homePosition(team);
    for (let i = 0; i < perSide * 3 && spawned[team] < perSide; i++) {
      // A loose block around the base, wide enough that nobody is stacked.
      const ring = 6 + Math.sqrt(i) * 1.6;
      const angle = i * 2.399963;
      const spot = grid.nearestPassable(
        Math.round(base.gx + Math.cos(angle) * ring),
        Math.round(base.gy + Math.sin(angle) * ring), Ground, 6,
      );
      if (!spot || !world.sameLandmass(spot.x, spot.y, homeTile.x, homeTile.y)) continue;
      const unit = world.spawnUnit(defOf(roster[i % roster.length]), team, spot.x + 0.5, spot.y + 0.5);
      if (unit) spawned[team]++;
    }
  }
  // Everybody marches on the other headquarters: the longest trip on the map,
  // ordered all at once, which is the worst case the path queue ever sees.
  for (const team of [0, 1]) {
    const target = world.homePosition(team === 0 ? 1 : 0);
    for (const unit of world.unitsOf(team)) unit.orderMove(target.gx, target.gy, world, 2);
  }

  const ticks = Math.round(SECONDS / DT);
  const costs = new Float64Array(ticks);
  const startAt = world.unitsOf(0).concat(world.unitsOf(1)).map((u) => [u, u.gx, u.gy]);
  let queuePeak = 0;
  const wall = performance.now();
  for (let i = 0; i < ticks; i++) {
    const before = performance.now();
    world.update(DT);
    costs[i] = performance.now() - before;
    queuePeak = Math.max(queuePeak, world.paths.queueLength);
  }
  const wallSeconds = (performance.now() - wall) / 1000;
  const sorted = Float64Array.from(costs).sort();
  const p50 = sorted[ticks >> 1];
  const p95 = sorted[Math.floor(ticks * 0.95)];
  const worst = sorted[ticks - 1];
  // Where the slow ticks are: a spike at the start is the order going out, one
  // in the middle is something else.
  const slowest = Array.from(costs, (cost, index) => ({ cost, index }))
    .sort((a, b) => b.cost - a.cost).slice(0, 4)
    .map((t) => `${t.cost.toFixed(0)} ms @ tick ${t.index}`).join(', ');
  const speed = SECONDS / wallSeconds;

  let moved = 0;
  let alive = 0;
  for (const [unit, x, y] of startAt) {
    if (!unit.alive) continue;
    alive++;
    if (Math.hypot(unit.gx - x, unit.gy - y) > 8) moved++;
  }
  const total = spawned[0] + spawned[1];
  console.log(`\ntick: ${total} units marching across the map for ${SECONDS}s of war`);
  console.log(`  p50 ${p50.toFixed(2)} ms · p95 ${p95.toFixed(2)} ms · worst ${worst.toFixed(1)} ms`
    + ` · ${speed.toFixed(1)}x real time · path queue peaked at ${queuePeak}`);
  console.log(`  slowest ticks: ${slowest}`);
  console.log(`  ${moved}/${alive} survivors have covered more than 8 tiles`);
  check(total >= UNITS * 0.9, `the army fits on the map (${total}/${UNITS})`);
  check(moved >= alive * 0.9, `at least 90% of the army is actually travelling (${moved}/${alive})`);
  check(p95 < 12, `tick p95 under 12 ms (${p95.toFixed(2)} ms)`);
  check(speed >= 20, `simulation runs at 20x real time or better (${speed.toFixed(1)}x)`);

  console.log(`\n${ok} ok, ${bad} FAIL`);
} finally {
  await server.close();
}
process.exit(bad > 0 ? 1 : 0);
