/**
 * Who is standing still, and why?
 *
 *   node tools/headless/idle.mjs 88 --minutes 12
 *
 * A camera that avoids stationary troops only hides the question. This answers
 * it: every unit is watched for how long it has gone without moving, and anything
 * that stands still for a long stretch is reported with everything that might
 * explain it — what it was ordered to do, whether it has a target, whether the
 * pathfinder gave up on it, whose operation it belongs to and what state that
 * operation is in.
 *
 * Some stillness is correct. A Hold operation garrisons ground; a defender waits
 * to be attacked. What is not correct is a unit belonging to no operation, with
 * no target and no move goal, in open country — that one has been forgotten.
 */
import { createServer } from 'vite';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const SEED = Number(process.argv[2] ?? 88);
const minutesArg = process.argv.indexOf('--minutes');
const MINUTES = minutesArg > 0 ? Number(process.argv[minutesArg + 1]) : 12;

/** Tiles per second below which a unit counts as stopped. */
const STOPPED = 0.3;
/** Seconds of not moving after which a unit is "idle" for this report. */
const IDLE_AFTER = 45;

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
    { resolveMapPlan }, { seedBases, seedOutposts }, config] = await Promise.all([
      load('/src/systems/World.ts'),
      load('/src/ai/AIController.ts'),
      load('/src/ai/Profiles.ts'),
      load('/src/map/MapGenerator.ts'),
      load('/src/map/PlanSource.ts'),
      load('/src/systems/Bootstrap.ts'),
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

  const at = new Map();      // last position
  const stillFor = new Map(); // seconds without moving
  const longest = new Map();  // worst stretch this unit ever had
  const ticks = Math.round((MINUTES * 60) / DT);
  /** Sampled every few seconds: how much of each army is stationary. */
  const stationaryShare = [];
  const reasons = new Map();

  const bump = (key) => reasons.set(key, (reasons.get(key) ?? 0) + 1);

  for (let i = 0; i < ticks && world.winner === null; i++) {
    world.update(DT);
    for (const a of agents) a.update(DT);

    let stopped = 0;
    let total = 0;
    for (const team of [0, 1]) {
      for (const unit of world.unitsOf(team)) {
        if (!unit.alive) continue;
        total++;
        const was = at.get(unit.id);
        if (!was) {
          at.set(unit.id, { gx: unit.gx, gy: unit.gy });
          stillFor.set(unit.id, 0);
          continue;
        }
        const moved = Math.hypot(unit.gx - was.gx, unit.gy - was.gy) / DT;
        was.gx = unit.gx;
        was.gy = unit.gy;
        const still = moved < STOPPED ? (stillFor.get(unit.id) ?? 0) + DT : 0;
        stillFor.set(unit.id, still);
        if (still > 0) stopped++;
        longest.set(unit.id, Math.max(longest.get(unit.id) ?? 0, still));

        // Classify only on the tick it crosses the threshold, so one stuck unit
        // is one entry rather than thousands.
        if (still >= IDLE_AFTER && still - DT < IDLE_AFTER) {
          const op = agents[team].officers.live.find((o) => o.members.has(unit.id));
          const home = world.homePosition(team);
          const fromHome = Math.hypot(unit.gx - home.gx, unit.gy - home.gy);
          const kind = ['inf', 'veh', 'air'][unit.def.kind] ?? String(unit.def.kind);

          /*
           * The mechanical state first, membership second.
           *
           * The first version of this asked "does it belong to an operation"
           * before "is it stuck", so every stalled unit in an operation was
           * filed as "in an operation, not moving" and the actual cause —
           * stranded, or holding a move goal it is not acting on — could never
           * appear. Ownership is context; the mechanism is the answer.
           */
          const where = op
            ? (op.committed.has(unit.id) ? 'committed' : 'waiting')
            : 'no operation';
          const staged = op
            ? Math.hypot(unit.gx - op.stageX, unit.gy - op.stageY).toFixed(0)
            : '-';

          if (unit.target) bump(`${kind}: engaging a target (${where})`);
          else if (unit.isStranded) bump(`${kind}: STRANDED, pathfinder gave up (${where})`);
          else if (unit.hasMoveGoal) bump(`${kind}: move goal set but not moving (${where})`);
          else if (op && op.isStatic) bump(`${kind}: garrisoning — ${op.name}`);
          else if (op) bump(`${kind}: no move goal, ${where}, ${staged} tiles off the start line`);
          else if (fromHome < 14) bump(`${kind}: no orders, in its own base`);
          else bump(`${kind}: NO ORDERS in open ground, ${fromHome.toFixed(0)} tiles out`);
        }
      }
    }
    if (i % Math.round(5 / DT) === 0 && total > 0) stationaryShare.push(stopped / total);
  }

  const worst = [...longest.values()].sort((a, b) => b - a);
  const median = worst[Math.floor(worst.length / 2)] ?? 0;
  const avgStationary = stationaryShare.reduce((a, b) => a + b, 0)
    / Math.max(1, stationaryShare.length);

  console.log(`\n  seed ${SEED} — ${(world.elapsed / 60).toFixed(1)} min, ${longest.size} units lived\n`);
  console.log(`  army stationary at any moment   ${(avgStationary * 100).toFixed(0)}%`);
  console.log(`  longest still stretch, median   ${median.toFixed(0)}s`);
  console.log(`  longest still stretch, worst    ${(worst[0] ?? 0).toFixed(0)}s`);
  console.log(`  units still for over ${IDLE_AFTER}s      ${worst.filter((s) => s >= IDLE_AFTER).length}`);
  console.log('\n  why they stopped (first time each unit crossed the threshold):');
  for (const [reason, count] of [...reasons.entries()].sort((a, b) => b[1] - a[1])) {
    console.log(`    ${String(count).padStart(4)}  ${reason}`);
  }
  console.log('');
} finally {
  await server.close();
}
