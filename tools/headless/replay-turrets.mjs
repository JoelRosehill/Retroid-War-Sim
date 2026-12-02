/** Regression: replay vehicles keep their independent turret pose and socket. */
import { createServer } from 'vite';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const server = await createServer({
  root,
  configFile: false,
  appType: 'custom',
  logLevel: 'error',
  server: { middlewareMode: true, hmr: false },
  optimizeDeps: { noDiscovery: true },
  resolve: { alias: { 'pixi.js': resolve(here, 'pixi-stub.js') } },
  plugins: [{
    name: 'headless-sprites',
    enforce: 'pre',
    resolveId: (id) => /(^|[\\/])render[\\/]SpriteLibrary(\.ts)?$/.test(id)
      ? resolve(here, 'sprites-stub.js') : null,
  }],
});

const load = (path) => server.ssrLoadModule(path);
const [{ ReplayTape }, { ReplayPlayer }, { ALL_DEFS }, types, math, pixi] = await Promise.all([
  load('/src/spectate/ReplayTape.ts'),
  load('/src/spectate/ReplayPlayer.ts'),
  load('/src/data/registry.ts'),
  load('/src/data/types.ts'),
  load('/src/core/MathUtils.ts'),
  import('./pixi-stub.js'),
]);

let failures = 0;
const pass = (message) => console.log(`  OK   ${message}`);
const fail = (message) => { failures++; console.log(`  FAIL ${message}`); };
const check = (condition, message) => condition ? pass(message) : fail(message);

const defs = ALL_DEFS.filter((def) => types.isVehicle(def) && def.visual.turret !== null);
const bodyAngles = [0, 0.78, 1.57, 2.35, -1.57, -0.78];
const aimAngles = [Math.PI, -1.57, 0, -0.78, 1.57, 2.35];
const entities = defs.map((def, index) => ({
  id: index + 1,
  def,
  team: index & 1,
  gx: 10 + index * 2,
  gy: 12 + index,
  z: 0,
  facing: bodyAngles[index % bodyAngles.length],
  aimFacing: aimAngles[index % aimAngles.length],
  alive: true,
  state: 2,
  isStructure: false,
  isAirborne: false,
  isDisabled: false,
  healthFraction: 1,
  hero: null,
}));

const tape = new ReplayTape();
tape.record(1, [], [], entities.filter((entity) => entity.team === 0),
  entities.filter((entity) => entity.team === 1));
const clip = tape.capture();
const state = {
  id: 0, x: 0, y: 0, z: 0, facing: 0, aimFacing: 0,
  team: 0, defIndex: 0, flags: 0, health: 1, hero: null,
};
const captured = new Map();
for (let index = 0; index < clip.entityCount(0); index++) {
  if (clip.readEntity(0, index, state)) captured.set(state.id, { ...state });
}

for (const entity of entities) {
  const row = captured.get(entity.id);
  check(!!row, `${entity.def.id} was written to the replay tape`);
  if (!row) continue;
  check(Math.abs(row.aimFacing - entity.aimFacing) < 1e-5,
    `${entity.def.id} kept turret bearing ${entity.aimFacing.toFixed(2)} independently of hull`);
}

const sets = new Map();
const spriteSet = (id, part, team) => ({
  textures: Array.from({ length: 8 }, (_, facing) => [new pixi.Texture({
    width: 40,
    height: 32,
    label: `${id}:${part}:${team}:${facing}`,
  })]),
  pivotX: 20,
  pivotY: 16,
});
for (const def of defs) {
  sets.set(def.id, {
    body: [spriteSet(def.id, 'body', 0), spriteSet(def.id, 'body', 1)],
    turret: [spriteSet(def.id, 'turret', 0), spriteSet(def.id, 'turret', 1)],
  });
}

const cameraMoves = [];
const world = {
  sprites: { spritesFor: (id) => sets.get(id) },
  map: { elevationAt: () => 0 },
  camera: {
    clampZoom: (zoom) => zoom,
    snapTo: (gx, gy, zoom) => cameraMoves.push({ gx, gy, zoom }),
  },
};
const player = new ReplayPlayer(world);
player.resize(1080, 1920);
const started = player.begin(clip, {
  kind: 'kill', at: 1, gx: 15, gy: 15, team: 0,
  count: 1, label: 'TURRET REGRESSION', score: 100, fromCamera: 99,
});
check(started, 'replay player accepted the captured frame');
check(cameraMoves.length === 1, 'replay framing completed without a render fault');

const actors = player.actors;
for (const entity of entities) {
  const actor = actors.find((candidate) => candidate.root.visible
    && candidate.defIndex === captured.get(entity.id)?.defIndex
    && candidate.team === entity.team);
  check(!!actor, `${entity.def.id} has a visible replay actor`);
  if (!actor) continue;
  const expectedFacing = math.headingToFacing8(entity.aimFacing);
  check(actor.turret.texture.label === `${entity.def.id}:turret:${entity.team}:${expectedFacing}`,
    `${entity.def.id} replay turret uses aim facing ${expectedFacing}, not its hull facing`);
  check(actor.turret.x === 0 && actor.turret.y === -entity.def.visual.height - 2,
    `${entity.def.id} turret is attached at socket y=${-entity.def.visual.height - 2}`);
  check(actor.turret.rotation === 0 && actor.turret.scale.x === 1 && actor.turret.scale.y === 1,
    `${entity.def.id} pooled turret transform is reset`);
}

console.log(`\n${defs.length} turreted vehicle types checked; ${failures} failures`);
await server.close();
if (failures > 0) process.exitCode = 1;
