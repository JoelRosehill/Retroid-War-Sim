/**
 * Does the air force ever go to the war?
 *
 *   node tools/headless/air.mjs 88 --minutes 20
 *
 * Aircraft orbit their stance point when they have nothing else to do, so an
 * air force with no orders looks busy: it circles the airfield all match. This
 * measures the thing that circling hides — how far each aircraft ever got from
 * home, how much of its life it spent within sight of its own base, whether it
 * was ever assigned to an operation, and whether it ever fired.
 */
import { createServer } from 'vite';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const SEED = Number(process.argv[2] ?? 88);
const minutesArg = process.argv.indexOf('--minutes');
const MINUTES = minutesArg > 0 ? Number(process.argv[minutesArg + 1]) : 20;
/** Tiles from home inside which an aircraft counts as "still at base". */
const AT_BASE = 22;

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

  /** id -> record */
  const planes = new Map();
  let airstrikesOpened = 0;
  const byKind = new Map();
  const seenOps = new Set();
  const ticks = Math.round((MINUTES * 60) / DT);

  for (let i = 0; i < ticks && world.winner === null; i++) {
    world.update(DT);
    for (const a of agents) a.update(DT);

    for (const team of [0, 1]) {
      for (const op of agents[team].officers.live) {
        if (seenOps.has(op.id)) continue;
        seenOps.add(op.id);
        if (op.kind === 6 /* Airstrike */) airstrikesOpened++;
      }
      const home = world.homePosition(team);
      for (const unit of world.unitsOf(team)) {
        if (!unit.alive || !unit.isAirborne) continue;
        let rec = planes.get(unit.id);
        if (!rec) {
          rec = {
            team, def: unit.def.id, life: 0, atBase: 0,
            furthest: 0, assigned: 0, hadTarget: 0, hadGoal: 0, ready: 0, armed: 0,
            atObjective: 0, farFromObjective: 0, objSum: 0, objN: 0, idleOnObjective: 0,
          };
          planes.set(unit.id, rec);
        }
        rec.life += DT;
        const fromHome = Math.hypot(unit.gx - home.gx, unit.gy - home.gy);
        rec.furthest = Math.max(rec.furthest, fromHome);
        if (fromHome <= AT_BASE) rec.atBase += DT;
        if (unit.target) rec.hadTarget += DT;
        if (unit.isCombatReady) rec.ready += DT;
        if (unit.hasOrdnance) rec.armed += DT;
        if (unit.hasMoveGoal) rec.hadGoal += DT;
        const op = agents[team].officers.live.find((o) => o.members.has(unit.id));
        if (op) {
          rec.assigned += DT;
          const name = ['HOLD', 'ASSAULT', 'RAID', 'SCREEN', 'ESCORT', 'INTERCEPT', 'AIRSTRIKE'][op.kind]
            ?? String(op.kind);
          byKind.set(name, (byKind.get(name) ?? 0) + DT);

          /*
           * The decisive question: are they failing to reach the objective, or
           * sitting on one with nothing to shoot? Those are opposite bugs.
           */
          const toObj = Math.hypot(unit.gx - op.gx, unit.gy - op.gy);
          rec.objSum += toObj * DT;
          rec.objN += DT;
          if (toObj <= 8) {
            rec.atObjective += DT;
            if (!unit.target) rec.idleOnObjective += DT;
          } else if (toObj > 25) {
            rec.farFromObjective += DT;
          }
        } else {
          byKind.set('— none —', (byKind.get('— none —') ?? 0) + DT);
        }
      }
    }
  }

  const all = [...planes.values()];
  const pct = (n, d) => (d === 0 ? '  —' : `${(n / d * 100).toFixed(0)}%`.padStart(4));
  const sum = (f) => all.reduce((a, r) => a + f(r), 0);
  const totalLife = sum((r) => r.life);

  console.log(`\n  seed ${SEED} — ${(world.elapsed / 60).toFixed(1)} min`);
  console.log(`  aircraft built: ${all.length}   airstrike operations opened: ${airstrikesOpened}\n`);
  if (all.length === 0) {
    console.log('  no aircraft were ever built.\n');
  } else {
    console.log(`  share of aircraft-time spent within ${AT_BASE} tiles of home   ${pct(sum((r) => r.atBase), totalLife)}`);
    console.log(`  share of aircraft-time assigned to any operation          ${pct(sum((r) => r.assigned), totalLife)}`);
    console.log(`  share of aircraft-time holding a move goal                ${pct(sum((r) => r.hadGoal), totalLife)}`);
    console.log(`  share of aircraft-time with a target                      ${pct(sum((r) => r.hadTarget), totalLife)}`);
    console.log(`  share of aircraft-time armed and on sortie                 ${pct(sum((r) => r.ready), totalLife)}`);
    console.log(`  share of aircraft-time rearming or parked                  ${pct(totalLife - sum((r) => r.ready), totalLife)}`);
    const never = all.filter((r) => r.furthest <= AT_BASE).length;
    console.log(`  aircraft that never left home at all                     ${never} of ${all.length}`);
    const med = all.map((r) => r.furthest).sort((a, b) => a - b)[Math.floor(all.length / 2)];
    console.log(`  furthest from home, median aircraft                      ${med.toFixed(0)} tiles`);
    console.log(`  map is ${map.size} tiles; the two bases are ${Math.hypot(
      world.homePosition(0).gx - world.homePosition(1).gx,
      world.homePosition(0).gy - world.homePosition(1).gy).toFixed(0)} tiles apart\n`);
    console.log(`  distance to its own objective, time-weighted mean         ${(sum((r) => r.objSum) / Math.max(1, sum((r) => r.objN))).toFixed(0)} tiles`);
    console.log(`  share of assigned time within 8 tiles of the objective     ${pct(sum((r) => r.atObjective), sum((r) => r.objN))}`);
    console.log(`  ... and with nothing to shoot while there                 ${pct(sum((r) => r.idleOnObjective), sum((r) => r.objN))}`);
    console.log(`  share of assigned time more than 25 tiles from it          ${pct(sum((r) => r.farFromObjective), sum((r) => r.objN))}`);
    console.log('');
    console.log('  aircraft-time by operation kind:');
    for (const [name, seconds] of [...byKind.entries()].sort((a, b) => b[1] - a[1])) {
      console.log(`    ${name.padEnd(10)} ${pct(seconds, totalLife)}`);
    }
    console.log('');
    console.log('  per aircraft:');
    for (const r of all.slice(0, 14)) {
      console.log(`    team ${r.team} ${r.def.padEnd(14)} lived ${r.life.toFixed(0).padStart(4)}s`
        + ` · furthest ${r.furthest.toFixed(0).padStart(3)}t`
        + ` · at base ${pct(r.atBase, r.life)}`
        + ` · assigned ${pct(r.assigned, r.life)}`
        + ` · shooting ${pct(r.hadTarget, r.life)}`);
    }
    console.log('');
  }
} finally {
  await server.close();
}
