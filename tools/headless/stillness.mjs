/**
 * Is the bottom half of the broadcast pointed at troops that are moving?
 *
 *   node tools/headless/stillness.mjs 88
 *   node tools/headless/stillness.mjs 88 --legacy    # the old selection, for comparison
 *
 * The complaint this measures is "the bottom screen keeps showing a huge pile of
 * army just standing still", which is not something the shot logs can show — a
 * shot labelled ON THE MARCH is labelled that whether or not anybody is marching.
 * So this asks the picture instead: while the lower half is on a column shot,
 * what share of the troops in frame actually moved this tick, and how long do the
 * dead stretches last.
 *
 * `--legacy` reimplements the previous selection — bucket the map, score each
 * cell `marching * 2 + units` off the `hasMoveGoal` order flag, keep the best —
 * so the two can be run against the same seed and compared.
 */
import { createServer } from 'vite';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const SEED = Number(process.argv[2] ?? 88);
const minutesArg = process.argv.indexOf('--minutes');
const MINUTES = minutesArg > 0 ? Number(process.argv[minutesArg + 1]) : 10;
const LEGACY = process.argv.includes('--legacy');

/** Tiles from the shot centre counted as "in frame" for the lower half. */
const IN_FRAME = 11;
/** Tiles per second above which a unit counts as moving. */
const MOVING = 0.6;
/** Share of the troops in frame that must be moving for the shot to be alive. */
const ALIVE_SHARE = 0.34;

globalThis.localStorage ??= {
  getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {},
};

const server = await createServer({
  root,
  logLevel: 'error',
  server: { middlewareMode: true, hmr: false },
  resolve: { alias: { 'pixi.js': resolve(here, 'pixi-stub.js') } },
  plugins: [{
    name: 'headless-stubs',
    enforce: 'pre',
    resolveId: (id) => (/(^|[\\/])render[\\/]SpriteLibrary(\.ts)?$/.test(id)
      ? resolve(here, 'sprites-stub.js') : null),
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

  /** Ground truth: displacement since the previous tick, per unit. */
  const previous = new Map();
  const speedOf = new Map();
  const measure = () => {
    for (const team of [0, 1]) {
      for (const unit of world.unitsOf(team)) {
        if (!unit.alive) continue;
        const was = previous.get(unit.id);
        if (was) {
          speedOf.set(unit.id, Math.hypot(unit.gx - was.gx, unit.gy - was.gy) / DT);
          was.gx = unit.gx;
          was.gy = unit.gy;
        } else {
          previous.set(unit.id, { gx: unit.gx, gy: unit.gy });
          speedOf.set(unit.id, 0);
        }
      }
    }
  };

  /** The old selection, reimplemented so the two can be compared on one match. */
  const legacyColumn = (team) => {
    const home = world.homePosition(team);
    const buckets = new Map();
    for (const unit of world.unitsOf(team)) {
      if (!unit.alive) continue;
      const key = Math.floor(unit.gy / 10) * 1000 + Math.floor(unit.gx / 10);
      let cell = buckets.get(key);
      if (!cell) { cell = { gx: 0, gy: 0, units: 0, marching: 0 }; buckets.set(key, cell); }
      cell.gx += unit.gx; cell.gy += unit.gy; cell.units++;
      if (unit.hasMoveGoal) cell.marching++;
    }
    let best = null;
    for (const cell of buckets.values()) {
      cell.gx /= cell.units; cell.gy /= cell.units;
      if (Math.hypot(cell.gx - home.gx, cell.gy - home.gy) < 16) continue;
      if (cell.units < 3) continue;
      const score = cell.marching * 2 + cell.units;
      if (!best || score > best.score) best = { ...cell, score };
    }
    return best;
  };

  const ticks = Math.round((MINUTES * 60) / DT);
  let columnFrames = 0;
  let deadFrames = 0;
  let runFrames = 0;
  let worstRun = 0;
  let inFrameTotal = 0;
  let movingTotal = 0;
  let turnTeam = 0;

  for (let i = 0; i < ticks && world.winner === null; i++) {
    world.update(DT);
    for (const a of agents) a.update(DT);
    measure();
    const [, bottom] = shots.update(DT);

    turnTeam = bottom.label.startsWith('ALPHA') ? 0 : 1;
    let centre = null;
    if (LEGACY) {
      // The old rule had no base/column alternation worth reproducing: it is the
      // column choice that is under test, so evaluate it whenever one existed.
      const column = legacyColumn(turnTeam);
      if (column) centre = { gx: column.gx, gy: column.gy };
    } else if (bottom.label.includes('ON THE MARCH')) {
      centre = { gx: bottom.gx, gy: bottom.gy };
    }
    if (!centre) { runFrames = 0; continue; }

    columnFrames++;
    let inFrame = 0;
    let moving = 0;
    for (const team of [0, 1]) {
      for (const unit of world.unitsOf(team)) {
        if (!unit.alive) continue;
        if (Math.hypot(unit.gx - centre.gx, unit.gy - centre.gy) > IN_FRAME) continue;
        inFrame++;
        if ((speedOf.get(unit.id) ?? 0) >= MOVING) moving++;
      }
    }
    inFrameTotal += inFrame;
    movingTotal += moving;

    const dead = inFrame >= 4 && moving < inFrame * ALIVE_SHARE;
    if (dead) {
      deadFrames++;
      runFrames++;
      worstRun = Math.max(worstRun, runFrames);
    } else {
      runFrames = 0;
    }
  }

  const pct = (n, d) => (d === 0 ? '—' : `${(n / d * 100).toFixed(1)}%`);
  console.log(`\n  ${LEGACY ? 'LEGACY' : 'CURRENT'} column selection — seed ${SEED}, ${(world.elapsed / 60).toFixed(1)} min\n`);
  console.log(`  column-shot frames            ${columnFrames}`);
  console.log(`  troops in frame, avg          ${(inFrameTotal / Math.max(1, columnFrames)).toFixed(1)}`);
  console.log(`  of those, moving              ${pct(movingTotal, inFrameTotal)}`);
  console.log(`  frames showing a static crowd ${deadFrames}  (${pct(deadFrames, columnFrames)})`);
  console.log(`  longest such stretch          ${(worstRun * DT).toFixed(1)}s\n`);
} finally {
  await server.close();
}
