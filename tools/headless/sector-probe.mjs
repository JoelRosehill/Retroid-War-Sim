/** End-to-end: real board -> sector payload -> live DeepSeek -> parsed order. */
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
  { seedBases, seedOutposts }, { summariseSectors, sectorCentre, allSectorIds },
  { buildAdvisorPrompt, parseDoctrineDelta }, config] = await Promise.all([
  load('/src/systems/World.ts'), load('/src/ai/AIController.ts'), load('/src/ai/Profiles.ts'),
  load('/src/map/MapGenerator.ts'), load('/src/map/PlanSource.ts'),
  load('/src/systems/Bootstrap.ts'), load('/src/ai/Sectors.ts'),
  load('/src/ai/Advisor.ts'), load('/src/core/Config.ts')]);
const { SpriteLibrary } = await load('/src/render/SpriteLibrary.ts');
const { TerrainRenderer } = await load('/src/render/TerrainRenderer.ts');

const seed = 4471;
const sprites = await SpriteLibrary.bake(0, () => {});
const plan = resolveMapPlan(seed);
const map = generateMap({ size: 96, seed, plan: plan.plan, source: plan.source });
const world = new World(map, sprites, new TerrainRenderer(map, sprites), seed);
const agents = [new AIController(world, 0, PROFILES[0], seed + 11),
                new AIController(world, 1, PROFILES[1], seed + 29)];
seedBases(world); seedOutposts(world); world.analyseTerrain();

// Play a few minutes so the board has something to describe.
const DT = config.SIM_DT;
for (let i = 0; i < Math.round(420 / DT); i++) {
  world.update(DT);
  for (const a of agents) a.update(DT);
}

const sectors = summariseSectors(world, 0);
const board = {
  version: 1, elapsed: world.elapsed, sectors,
  self: { team: 0, coins: 0, income: 0, baseIntegrity: 1, techTier: 1, units: {}, structures: {} },
  enemy: { team: 1, coins: 0, income: 0, baseIntegrity: 1, techTier: 1, units: {}, structures: {} },
  hotspots: [],
};
const prompt = buildAdvisorPrompt(board);

console.log('=== SECTOR PAYLOAD ===');
console.log(JSON.stringify(sectors));
console.log('payload chars:', JSON.stringify(sectors).length,
  ' full prompt chars:', prompt.length);

const res = await fetch('http://127.0.0.1:5173/api/deepseek/chat/completions', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    model: 'deepseek-chat', temperature: 1.3,
    response_format: { type: 'json_object' },
    messages: [
      { role: 'system', content: 'You are a decisive RTS field commander. You answer only with JSON.' },
      { role: 'user', content: prompt },
    ],
  }),
});
const payload = await res.json();
const raw = payload.choices?.[0]?.message?.content;
console.log('\n=== RAW MODEL REPLY ===');
console.log(raw);

const delta = parseDoctrineDelta(raw);
console.log('\n=== AFTER VALIDATION ===');
console.log(JSON.stringify(delta, null, 1));
if (delta?.sectorOrder) {
  const c = sectorCentre(delta.sectorOrder.target_sector, map.size);
  console.log(`\ntarget ${delta.sectorOrder.target_sector} -> tile ${c.gx.toFixed(0)},${c.gy.toFixed(0)}`);
}
console.log('\nvalid ids:', allSectorIds().join(' '));
await server.close();
