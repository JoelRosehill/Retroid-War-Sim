/** Capture real replay clips and check where they would be framed. */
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
  { seedBases, seedOutposts }, { ReplayFlags }, config] = await Promise.all([
  load('/src/systems/World.ts'), load('/src/ai/AIController.ts'), load('/src/ai/Profiles.ts'),
  load('/src/map/MapGenerator.ts'), load('/src/map/PlanSource.ts'),
  load('/src/systems/Bootstrap.ts'), load('/src/spectate/ReplayTape.ts'),
  load('/src/core/Config.ts')]);
const { SpriteLibrary } = await load('/src/render/SpriteLibrary.ts');
const { TerrainRenderer } = await load('/src/render/TerrainRenderer.ts');

const seed = Number(process.argv[2] ?? 4471);
const sprites = await SpriteLibrary.bake(0, () => {});
const plan = resolveMapPlan(seed);
const map = generateMap({ size: 96, seed, plan: plan.plan, source: plan.source });
const world = new World(map, sprites, new TerrainRenderer(map, sprites), seed);
const flip = ((seed >>> 3) & 1) === 1;
const profiles = flip ? [PROFILES[1], PROFILES[0]] : [PROFILES[0], PROFILES[1]];
const agents = [new AIController(world, 0, profiles[0], seed + 11),
                new AIController(world, 1, profiles[1], seed + 29)];
seedBases(world); seedOutposts(world); world.analyseTerrain();

const captured = [];
world.replay.subscribe((cue) => {
  const clip = world.replay.capture(cue);
  if (!clip.isValid || clip.frameCount === 0) {
    captured.push({ kind: cue.kind, invalid: true });
    return;
  }
  // Reproduce ReplayPlayer.findCasualties on the real clip.
  const state = {
    id: 0, x: 0, y: 0, z: 0, facing: 0, aimFacing: 0,
    team: 0, defIndex: 0, flags: 0, health: 1, hero: null,
  };
  const lastSeen = new Map(); const survivors = new Set();
  const finalFrame = clip.frameCount - 1;
  for (let f = 0; f < clip.frameCount; f++) {
    for (let i = 0; i < clip.entityCount(f); i++) {
      if (!clip.readEntity(f, i, state)) continue;
      if ((state.flags & ReplayFlags.Structure) !== 0) continue;
      lastSeen.set(state.id, { x: state.x, y: state.y });
      if (f === finalFrame) survivors.add(state.id);
    }
  }
  const dead = [...lastSeen].filter(([id]) => !survivors.has(id)).map(([, v]) => v);
  const centre = dead.length
    ? { x: dead.reduce((s, d) => s + d.x, 0) / dead.length,
        y: dead.reduce((s, d) => s + d.y, 0) / dead.length }
    : null;
  // Where are the entities in the clip's middle frame?
  const mid = Math.floor(clip.frameCount / 2);
  let mx = 0, my = 0, n = 0;
  for (let i = 0; i < clip.entityCount(mid); i++) {
    if (!clip.readEntity(mid, i, state)) continue;
    if ((state.flags & ReplayFlags.Structure) !== 0) continue;
    mx += state.x; my += state.y; n++;
  }
  captured.push({
    kind: cue.kind,
    label: cue.label,
    cue: `${cue.gx.toFixed(0)},${cue.gy.toFixed(0)}`,
    frames: clip.frameCount,
    mobileInClip: n,
    casualties: dead.length,
    casualtyCentre: centre ? `${centre.x.toFixed(0)},${centre.y.toFixed(0)}` : 'none',
    clipCentre: n ? `${(mx / n).toFixed(0)},${(my / n).toFixed(0)}` : 'empty',
    cueToCasualties: centre
      ? Math.hypot(cue.gx - centre.x, cue.gy - centre.y).toFixed(1) : 'n/a',
  });
});

const DT = config.SIM_DT;
for (let i = 0; i < Math.round(900 / DT) && captured.length < 8; i++) {
  world.update(DT);
  for (const a of agents) a.update(DT);
  if (world.winner !== null) break;
}
console.log(JSON.stringify(captured, null, 1));
await server.close();
