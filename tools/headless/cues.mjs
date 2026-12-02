/**
 * How often a replay would actually fire, and on what.
 *
 * Replays are gated twice — cues have to survive ranking, and then a thirty
 * second cooldown — so "does the selection still let anything through" is a
 * question about rate, not about whether cues exist. This runs a real match and
 * reports what the broadcast would have shown.
 */
import { createServer } from 'vite';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
globalThis.localStorage ??= { getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {} };

const server = await createServer({
  root, logLevel: 'error', server: { middlewareMode: true, hmr: false },
  optimizeDeps: { noDiscovery: true, include: [] },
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
/** Matches `REPLAY_COOLDOWN_SECONDS` and the selection window in Game.ts. */
const COOLDOWN = 30;
const SELECTION = 2;
/** Real seconds one replay occupies, so the cooldown starts from the end. */
const PLAYBACK = 14;

const seeds = process.argv.slice(2).map(Number);
const list = seeds.length ? seeds : [4471, 1337];
const LIMIT = 20 * 60;

for (const seed of list) {
  const sprites = await SpriteLibrary.bake(0, () => {});
  const plan = resolveMapPlan(seed);
  const map = generateMap({ size: 96, seed, plan: plan.plan, source: plan.source });
  const world = new World(map, sprites, new TerrainRenderer(map, sprites), seed);
  const flip = ((seed >>> 3) & 1) === 1;
  const profiles = flip ? [PROFILES[1], PROFILES[0]] : [PROFILES[0], PROFILES[1]];
  const agents = [new AIController(world, 0, profiles[0], seed + 11),
                  new AIController(world, 1, profiles[1], seed + 29)];
  seedBases(world); seedOutposts(world); world.analyseTerrain();

  const raised = [];
  world.replay.subscribe((cue) => raised.push(cue));

  // Reproduce Game's gate: best cue in a 1.2s window, then a cooldown that
  // starts when playback ends.
  const played = [];
  let pending = null;
  let readyAt = 0;

  while (world.elapsed < LIMIT && world.winner === null) {
    world.update(SIM_DT);
    for (const agent of agents) agent.update(SIM_DT);

    while (raised.length) {
      const cue = raised.shift();
      if (world.elapsed < readyAt) continue;
      if (!pending || cue.score > pending.cue.score) {
        pending = { cue, dueAt: cue.at + SELECTION };
      }
    }
    if (pending && world.elapsed >= pending.dueAt) {
      played.push(pending.cue);
      readyAt = world.elapsed + PLAYBACK + COOLDOWN;
      pending = null;
    }
  }

  const mins = world.elapsed / 60;
  const byKind = {};
  for (const c of played) byKind[c.kind] = (byKind[c.kind] ?? 0) + 1;
  const offCamera = played.filter((c) => c.fromCamera >= 30).length;

  console.log(`\n  seed ${seed} — ${mins.toFixed(1)} minutes, winner ${world.winner ?? 'none'}`);
  console.log(`    replays played   ${played.length}`
    + `  (one every ${played.length ? (mins / played.length).toFixed(1) : '—'} min)`);
  console.log(`    off camera 30+   ${offCamera} of ${played.length}`);
  console.log(`    by kind          ${Object.entries(byKind).map(([k, n]) => `${k} ${n}`).join(', ') || 'none'}`);
  const sample = played.slice(0, 6).map((c) =>
    `${(c.at / 60).toFixed(1)}m ${c.kind} ${c.fromCamera.toFixed(0)}t`);
  if (sample.length) console.log(`    first few        ${sample.join(' | ')}`);
}
console.log();
await server.close();
process.exit(0);
