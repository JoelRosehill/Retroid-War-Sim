/**
 * Does a replay clip survive long enough to be played?
 *
 * A clip is a window onto a ring buffer that is rewritten every ten seconds, so
 * "can it be played" is a question about how long the tape keeps the frames —
 * not about the player. Two cadences are measured: the simulation's own 30 Hz,
 * and the 60 Hz a page replicating the world records at, which is what every
 * page does now.
 */
import { createServer } from 'vite';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
globalThis.localStorage ??= { getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {} };

const server = await createServer({
  root, logLevel: 'error', server: { middlewareMode: true, hmr: false },
  resolve: { alias: { 'pixi.js': resolve(here, 'pixi-stub.js') } },
  plugins: [{ name: 's', enforce: 'pre', resolveId: (id) =>
    /(^|[\\/])render[\\/]SpriteLibrary(\.ts)?$/.test(id) ? resolve(here, 'sprites-stub.js') : null }],
});
const load = (p) => server.ssrLoadModule(p);
const [{ World }, { AIController }, { PROFILES }, { generateMap }, { resolveMapPlan },
  { seedBases, seedOutposts }, config] = await Promise.all([
  load('/src/systems/World.ts'), load('/src/ai/AIController.ts'), load('/src/ai/Profiles.ts'),
  load('/src/map/MapGenerator.ts'), load('/src/map/PlanSource.ts'),
  load('/src/systems/Bootstrap.ts'), load('/src/core/Config.ts')]);
const { SpriteLibrary } = await load('/src/render/SpriteLibrary.ts');
const { TerrainRenderer } = await load('/src/render/TerrainRenderer.ts');

const SIM_DT = 1 / config.SIM_HZ;
/**
 * How long a page will spend on the clip.
 *
 * Read from the edit rather than copied, because it stopped being one number
 * per replay: a kill cam runs the fixed ramp in `ReplayRamp`, and only a cue
 * with no killing blow behind it still plays the old flat quarter-speed pass.
 */
const { REPLAY_REAL_SECONDS } = await load('/src/spectate/ReplayRamp.ts');
const PLAYBACK_RATE = 0.25;
const SOURCE_WINDOW = 3.5;

const seed = Number(process.argv[2] ?? 4471);
/** Extra tape writes per tick: 0 = the simulation's cadence, 1 = a replica's. */
const perTick = Number(process.argv[3] ?? 1);
/** 1 = freeze the tape for the length of playback, as Game now does. */
const hold = process.argv[4] !== '0';

const sprites = await SpriteLibrary.bake(0, () => {});
const plan = resolveMapPlan(seed);
const map = generateMap({ size: 96, seed, plan: plan.plan, source: plan.source });
const world = new World(map, sprites, new TerrainRenderer(map, sprites), seed);
const flip = ((seed >>> 3) & 1) === 1;
const profiles = flip ? [PROFILES[1], PROFILES[0]] : [PROFILES[0], PROFILES[1]];
const agents = [new AIController(world, 0, profiles[0], seed + 11),
                new AIController(world, 1, profiles[1], seed + 29)];
seedBases(world); seedOutposts(world); world.analyseTerrain();

const results = [];
let watching = null;

world.replay.subscribe((cue) => {
  if (watching || results.length >= 6) return;
  const clip = world.replay.capture(cue);
  if (!clip.isValid || clip.frameCount === 0) return;
  watching = {
    kind: cue.kind,
    clip,
    fps: clip.framesPerSecond,
    // What ReplayPlayer would ask of it.
    sourceSeconds: Math.min(SOURCE_WINDOW, clip.duration),
    needsSeconds: cue.kill
      ? REPLAY_REAL_SECONDS
      : Math.min(SOURCE_WINDOW, clip.duration) / PLAYBACK_RATE,
    startedAt: world.elapsed,
    diedAt: null,
  };
  if (hold) world.replay.hold();
});

/** Record the way a replicating page does: once per rendered frame. */
function extraRecords() {
  for (let i = 0; i < perTick; i++) {
    world.replay.record(world.elapsed, world.structures[0], world.structures[1],
      world.units[0], world.units[1], world.projectiles.liveList, world.effects.liveList);
  }
}

const LIMIT = 20 * 60;
while (world.elapsed < LIMIT && results.length < 6) {
  world.update(SIM_DT);
  for (const agent of agents) agent.update(SIM_DT);
  extraRecords();

  if (watching) {
    // Real seconds elapsed since capture. At 1x these are simulation seconds.
    const age = world.elapsed - watching.startedAt;
    if (watching.diedAt === null && !watching.clip.isValid) watching.diedAt = age;
    if (age >= watching.needsSeconds || watching.diedAt !== null) {
      results.push(watching);
      watching = null;
      world.replay.release();
    }
  }
  if (world.winner !== null) break;
}

const rate = perTick === 0 ? 'simulation 30 Hz' : `replica ${(1 + perTick) * config.SIM_HZ} Hz`;
console.log(`\n  seed ${seed} — tape written at ${rate}, `
  + `${hold ? 'held during playback' : 'never held'}\n`);
console.log('  cue                    fps    playback needs   clip died after   verdict');
for (const r of results) {
  const died = r.diedAt === null ? '     —      ' : `${r.diedAt.toFixed(1)}s`.padStart(8) + '    ';
  const ok = r.diedAt === null ? 'survives' : 'CUT SHORT';
  console.log(
    `  ${r.kind.padEnd(22)}${r.fps.toFixed(1).padStart(5)}`
    + `${(r.needsSeconds.toFixed(1) + 's').padStart(16)}`
    + `${died.padStart(18)}${ok.padStart(11)}`,
  );
}
console.log();
await server.close();
process.exit(0);
