/**
 * Where is the army, actually? One match, one team, sampled every 60 sim-seconds.
 *
 * Throwaway diagnostic: run.mjs reports aggregates, and the question here is
 * structural — how the army divides between garrisons, assaults, start lines and
 * nothing at all, and how far each operation's force is from its own objective.
 */
import { createServer } from 'vite';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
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
const TEAM = Number(process.argv[3] ?? 1);
const MINUTES = Number(process.argv[4] ?? 14);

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
    resolveId(id) {
      return /(^|[\\/])render[\\/]SpriteLibrary(\.ts)?$/.test(id)
        ? resolve(tools, 'sprites-stub.js')
        : null;
    },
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

  const OP_NAME = ['HOLD', 'ASSAULT', 'RAID', 'SCREEN', 'ESCORT', 'INTERCEPT', 'AIRSTRIKE'];
  const STATE = ['forming', 'moving', 'exec', 'ok', 'fail'];
  const ticks = Math.round((MINUTES * 60) / DT);

  for (let i = 0; i < ticks; i++) {
    world.update(DT);
    for (const a of agents) a.update(DT);
    if (world.winner !== null) break;

    if (i % Math.round(60 / DT) !== 0 || i === 0) continue;

    const officers = agents[TEAM].officers;
    const live = officers.live;
    const army = world.unitsOf(TEAM).filter((u) => u.alive);
    const assignedIds = new Set(live.flatMap((op) => [...op.members]));
    const enemies = world.unitsOf(TEAM === 0 ? 1 : 0).filter((u) => u.alive);

    const lines = live.map((op) => {
      const squad = army.filter((u) => op.members.has(u.id));
      const committed = squad.filter((u) => op.committed.has(u.id));
      const cx = squad.length ? squad.reduce((n, u) => n + u.gx, 0) / squad.length : 0;
      const cy = squad.length ? squad.reduce((n, u) => n + u.gy, 0) / squad.length : 0;
      const toObjective = squad.length ? Math.hypot(cx - op.gx, cy - op.gy).toFixed(0) : '-';
      const spread = squad.length
        ? (squad.reduce((n, u) => n + Math.hypot(u.gx - cx, u.gy - cy), 0) / squad.length).toFixed(1)
        : '-';
      const foesNearObjective = enemies.filter((e) =>
        Math.hypot(e.gx - op.gx, e.gy - op.gy) < 14).length;
      return `${OP_NAME[op.kind]}/${STATE[op.state]} n=${squad.length} cmt=${committed.length}`
        + ` d=${toObjective} spread=${spread} foes@obj=${foesNearObjective} "${op.label}"`;
    });

    // The biggest offensive operation, unit by unit: what is each member of an
    // ordered attack actually doing this instant?
    const biggest = live
      .filter((op) => !op.isStatic && op.state === 2)
      .sort((a, b) => b.members.size - a.members.size)[0];
    let detail = '';
    if (biggest) {
      const squad = army.filter((u) => biggest.members.has(u.id));
      const cmt = squad.filter((u) => biggest.committed.has(u.id));
      const tally = { shooting: 0, walking: 0, stuck: 0 };
      for (const u of cmt) {
        if (u.target) tally.shooting++;
        else if (u.hasMoveGoal) tally.walking++;
        else tally.stuck++;
      }
      const dists = cmt.map((u) => Math.hypot(u.gx - biggest.gx, u.gy - biggest.gy))
        .sort((a, b) => a - b);
      detail = `    >> ${biggest.label}: committed ${cmt.length}`
        + ` shooting=${tally.shooting} walking=${tally.walking} stuck=${tally.stuck}`
        + ` | dist to objective min=${(dists[0] ?? 0).toFixed(0)}`
        + ` med=${(dists[Math.floor(dists.length / 2)] ?? 0).toFixed(0)}`
        + ` max=${(dists[dists.length - 1] ?? 0).toFixed(0)}`
        + ` | startLine ${Math.hypot(biggest.stageX - biggest.gx, biggest.stageY - biggest.gy).toFixed(0)} back`;
    }

    const unassigned = army.filter((u) => !assignedIds.has(u.id));
    const idleUnassigned = unassigned.filter((u) => !u.target && !u.hasMoveGoal).length;
    const inContact = army.filter((u) =>
      enemies.some((e) => Math.hypot(e.gx - u.gx, e.gy - u.gy) < 12)).length;

    console.log(`\n[t=${(world.elapsed / 60).toFixed(0)}m] army=${army.length}`
      + ` assigned=${assignedIds.size} unassigned=${unassigned.length}`
      + ` (idle ${idleUnassigned}) inContact=${inContact} enemies=${enemies.length}`);
    for (const l of lines) console.log('   ', l);
    if (detail) console.log(detail);
  }
} finally {
  await server.close();
}
