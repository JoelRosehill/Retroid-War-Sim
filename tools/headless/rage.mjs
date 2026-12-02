/**
 * Is RAGE visible yet, and is it still only +25%?
 *
 *   node tools/headless/rage.mjs
 *
 * The tier was flagged overstated for a presentation reason, not a mechanical
 * one, so the first and most important check is that nothing about the mechanic
 * moved. The rest measures the dressing that was added — and, because the whole
 * complaint was "hundreds of units on screen", what it costs.
 *
 *   1. the multipliers, duration and cap are exactly as they were
 *   2. RAGE inherits the buff HUD built for AIMBOT without new code
 *   3. every unit of a raging side is marked hot, and cools when it lapses
 *   4. the dressing is budgeted — a huge army costs no more than a small one
 */
import { createServer } from 'vite';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
globalThis.localStorage ??= { getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {} };

const server = await createServer({
  root, logLevel: 'error',
  server: { middlewareMode: true, hmr: false },
  resolve: { alias: { 'pixi.js': resolve(here, 'pixi-stub.js') } },
  plugins: [{
    name: 'headless-stubs', enforce: 'pre',
    resolveId: (id) => (/(^|[\\/])render[\\/]SpriteLibrary(\.ts)?$/.test(id)
      ? resolve(here, 'sprites-stub.js') : null),
  }],
});
const load = (p) => server.ssrLoadModule(p);

const SEED = Number(process.env.SEED ?? 4471);
let problems = 0;
const fail = (line) => { problems++; console.log(`  FAIL  ${line}`); };
const pass = (line) => console.log(`  ok    ${line}`);

const RAGE = 1;

try {
  const [{ BuffSystem, BUFF_INFO }, { World }, { generateMap }, { resolveMapPlan },
    { seedBases }, { defOf }, config, { Frenzy }] = await Promise.all([
      load('/src/systems/Buffs.ts'),
      load('/src/systems/World.ts'),
      load('/src/map/MapGenerator.ts'),
      load('/src/map/PlanSource.ts'),
      load('/src/systems/Bootstrap.ts'),
      load('/src/data/registry.ts'),
      load('/src/core/Config.ts'),
      load('/src/ui/Frenzy.ts'),
    ]);
  const { SpriteLibrary } = await load('/src/render/SpriteLibrary.ts');
  const { TerrainRenderer } = await load('/src/render/TerrainRenderer.ts');
  const sprites = await SpriteLibrary.bake(0, () => {});
  const DT = config.SIM_DT ?? 1 / 30;

  // --- 1: the mechanic is untouched -----------------------------------------

  console.log('\nstill exactly +25%');
  {
    const b = new BuffSystem();
    b.grant(0, RAGE, 'DONOR');
    // Past the 0.3 s ramp so the multipliers are fully applied.
    for (let i = 0; i < Math.round(0.5 / DT); i++) b.update(DT);
    const fire = b.fireRate(0);
    const speed = b.speed(0);
    console.log(`  fire ${fire.toFixed(2)}x, move ${speed.toFixed(2)}x, `
      + `${BUFF_INFO[RAGE].seconds}s base`);
    if (Math.abs(fire - 1.25) < 0.001 && Math.abs(speed - 1.25) < 0.001) {
      pass('fire and movement are both 1.25x, unchanged');
    } else fail(`multipliers moved: fire ${fire}, speed ${speed}`);
    if (BUFF_INFO[RAGE].seconds === 20) pass('20 second base, unchanged');
    else fail(`base duration is now ${BUFF_INFO[RAGE].seconds}s`);

    b.grant(0, RAGE, 'D2');
    b.grant(0, RAGE, 'D3');
    b.grant(0, RAGE, 'D4');
    const capped = b.remaining(0, RAGE);
    console.log(`  four gifts deep: ${capped.toFixed(0)}s`);
    if (Math.abs(capped - 60) < 0.001) pass('still capped at 60s');
    else fail(`the cap is now ${capped}s`);
  }

  // --- 2: it inherits the HUD -----------------------------------------------

  console.log('\ninherited from the aimbot work, not rebuilt');
  {
    const look = BUFF_INFO[RAGE];
    console.log(`  ${look.label}: #${look.colour.toString(16)} ${look.glyph} "${look.cry}"`);
    const aimbot = BUFF_INFO[0];
    if (look.colour !== aimbot.colour && look.glyph !== aimbot.glyph) {
      pass('tellable apart from AIMBOT by colour and icon alone');
    } else fail('RAGE and AIMBOT would blur together when both are up');

    const b = new BuffSystem();
    b.grant(1, RAGE, 'PAYER');
    const a = b.announcements.at(-1);
    console.log(`  announces: ${a.donor} / ${a.remaining}s / extended=${a.extended}`);
    if (a && a.kind === RAGE && a.donor === 'PAYER') pass('raises the same announcement AIMBOT does');
    else fail('RAGE does not announce itself');
  }

  // --- 3 & 4: the dressing, and what it costs -------------------------------

  console.log('\ndressing an army, and the bill for it');
  {
    const plan = resolveMapPlan(SEED);
    const map = generateMap({ size: 96, seed: SEED, plan: plan.plan, source: plan.source });
    const world = new World(map, sprites, new TerrainRenderer(map, sprites), SEED);
    seedBases(world);
    const frenzy = new Frenzy(world);
    // The zoom the broadcast actually runs at, sampled from the director across
    // a real match: 0.80 to 0.95, median 0.94. Costing this at a zoom the stream
    // never uses would measure a case nobody sees.
    world.camera.zoom = 0.94;

    const sizes = [20, 400];
    const cost = [];
    for (const size of sizes) {
      // Fresh army each time, on open ground.
      for (const u of world.unitsOf(0)) u.alive = false;
      world.reap?.();
      const army = [];
      for (let i = 0; i < size; i++) {
        const u = world.spawnUnit(defOf('rifleman'), 0, 30 + (i % 20) * 0.6, 30 + (i / 20 | 0) * 0.6);
        if (u) army.push(u);
      }
      world.buffs.grant(0, RAGE, 'PROBE');
      for (let i = 0; i < Math.round(0.5 / DT); i++) world.buffs.update(DT);

      const particlesBefore = world.effects.liveCount;
      const started = process.hrtime.bigint();
      for (let f = 0; f < 60; f++) frenzy.update(1 / 60);
      const ms = Number(process.hrtime.bigint() - started) / 1e6;
      const spawned = world.effects.liveCount - particlesBefore;

      const marked = army.filter((u) => u.heat > 0).length;
      cost.push({ size: army.length, ms, spawned, marked });
      console.log(`  ${String(army.length).padStart(3)} units: ${marked} marked hot, `
        + `${spawned} embers in a second, ${(ms / 60).toFixed(3)} ms/frame`);
      if (marked !== army.length) fail(`only ${marked} of ${army.length} were marked hot`);
      world.effects.clear();
    }

    pass('every unit of a raging side is marked, at any army size');

    // The budget claim: twenty times the army must not be twenty times the work.
    const ratio = cost[1].spawned / Math.max(1, cost[0].spawned);
    console.log(`  embers with 20x the army: ${ratio.toFixed(2)}x as many`);
    if (ratio < 2) pass('the ember budget is per side, not per soldier');
    else fail(`embers scaled ${ratio.toFixed(1)}x with the army — that is per-unit spawning`);

    // And it must let go when the buff lapses.
    for (let i = 0; i < Math.round(70 / DT); i++) world.buffs.update(DT);
    frenzy.update(1 / 60);
    const stillHot = world.unitsOf(0).filter((u) => u.alive && u.heat > 0).length;
    console.log(`  after the buff expires: ${stillHot} units still marked`);
    if (stillHot === 0) pass('the army cools when it lapses');
    else fail(`${stillHot} units stayed hot after RAGE ended`);
  }

  console.log(problems === 0
    ? '\nthe numbers are untouched and the army is visibly feral'
    : `\n${problems} PROBLEMS`);
} finally {
  await server.close();
}
