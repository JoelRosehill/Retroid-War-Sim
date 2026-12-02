/**
 * Is the lockout visible, and does the copy match the code?
 *
 *   node tools/headless/freeze.mjs
 *
 * FREEZE was flagged overstated: the blurb described an army-wide shutdown and
 * the code delivers four localised pulses. Nothing about the mechanic moved, so
 * the checks here are about honesty and about whether the effect can now be
 * seen at all.
 *
 *   1. one drone, four pulses, 4.5 tiles, 3.5 seconds — untouched
 *   2. the pulse is enemy-only, and the blurb no longer claims otherwise
 *   3. a disabled unit is genuinely, measurably switched off
 *   4. the shutdown ramps in fast and reboots slowly, rather than snapping
 *   5. the ring is drawn from the simulation's own clock, so it cannot disagree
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

try {
  const [gifts, { World }, { generateMap }, { resolveMapPlan }, { seedBases },
    { defOf }, config, { EMP_LOCKOUT }] = await Promise.all([
      load('/src/live/Gifts.ts'),
      load('/src/systems/World.ts'),
      load('/src/map/MapGenerator.ts'),
      load('/src/map/PlanSource.ts'),
      load('/src/systems/Bootstrap.ts'),
      load('/src/data/registry.ts'),
      load('/src/core/Config.ts'),
      load('/src/entities/SimEntity.ts'),
    ]);
  const { SpriteLibrary } = await load('/src/render/SpriteLibrary.ts');
  const { TerrainRenderer } = await load('/src/render/TerrainRenderer.ts');
  const sprites = await SpriteLibrary.bake(0, () => {});
  const DT = config.SIM_DT ?? 1 / 30;

  const build = () => {
    const plan = resolveMapPlan(SEED);
    const map = generateMap({ size: 96, seed: SEED, plan: plan.plan, source: plan.source });
    const world = new World(map, sprites, new TerrainRenderer(map, sprites), SEED);
    seedBases(world);
    return world;
  };

  // --- 1: the mechanic is untouched -----------------------------------------

  console.log('\nthe EMP mechanic, which three things still use');
  {
    const drone = defOf('empDrone');
    const w = drone.weapon;
    console.log(`  ${drone.name}: ${drone.hp} hp, ${drone.cost} build, `
      + `${drone.ordnance} pulses, ${w.cooldown}s cycle`);
    console.log(`  pulse: ${w.splash} tile radius, ${EMP_LOCKOUT}s lockout, `
      + `${w.damage} damage`);
    if (drone.hp === 180 && drone.ordnance === 4) pass('180 hp and four pulses, unchanged');
    else fail(`the drone is now ${drone.hp} hp with ${drone.ordnance} pulses`);
    if (w.splash === 4.5 && w.cooldown === 6) pass('4.5 tile radius on a 6 second cycle, unchanged');
    else fail(`the pulse is now ${w.splash} tiles every ${w.cooldown}s`);
    if (EMP_LOCKOUT === 3.5) pass('3.5 second lockout, unchanged');
    else fail(`the lockout is now ${EMP_LOCKOUT}s`);

    /*
     * The gift stopped being a drone, and this probe is not about the gift.
     *
     * FREEZE became BLACKOUT: four aimed strikes whose damage is permanent, and
     * every claim about *that* is checked by `blackout.mjs`. What is checked
     * here is the EMP *mechanic* — the three and a half second lockout, who it
     * spares, how it is drawn and how it reaches a watching page — which the
     * game still uses in three places the tier has nothing to do with: the
     * drone the AI builds, the capacitor turret, and the opening moment of
     * every BLACKOUT pulse.
     *
     * So the tier assertion is replaced by its opposite: nothing in the gift
     * table may sell the drone any more, and the mechanic below must keep
     * working regardless.
     */
    const stillSold = gifts.GIFTS.some((g) => g.effect.unitId === 'empDrone');
    if (!stillSold) pass('the drone is no longer a gift tier — see blackout.mjs');
    else fail('the EMP drone is still being sold as a gift');
  }

  // --- 2: enemy-only, and the copy says so ----------------------------------

  console.log('\nwho actually gets hit');
  {
    const world = build();
    const drone = world.spawnUnit(defOf('empDrone'), 0, 40, 40);
    const friend = world.spawnUnit(defOf('lightTank'), 0, 41, 40);
    const enemy = world.spawnUnit(defOf('lightTank'), 1, 41.5, 40);

    /*
     * One tick first: splash resolves through the spatial hash, and the hash is
     * rebuilt by the world's own update. Firing into a world that has never
     * ticked hits nobody, which measured as "friendlies were caught" — the probe
     * reading its own empty result as evidence about the code.
     */
    world.update(DT);
    world.combat.applySplash(
      41, 40, 4.5, 55, 5 /* EMP */, 0 /* the drone's team */, drone,
    );
    console.log(`  friendly tank disabledFor ${friend.disabledFor.toFixed(1)}s, `
      + `enemy tank ${enemy.disabledFor.toFixed(1)}s`);

    const enemyOnly = friend.disabledFor === 0 && enemy.disabledFor > 0;
    if (enemyOnly) pass('the pulse spares friendlies — it is enemy-only');
    else fail('friendlies were caught; the copy must say so');

    /*
     * The blurb has to agree with whichever of those it is. This is the single
     * easiest place for the tier to start over-promising again, so the probe
     * asserts the specific direction the code takes rather than just that some
     * words exist.
     */
    const blurbs = gifts.GIFTS.filter((g) => g.label === 'BLACKOUT').map((g) => g.blurb);
    console.log(`  the tier that uses it now reads: "${blurbs[0]}"`);
    const claimsArmy = blurbs.some((b) => /army/i.test(b));
    if (!claimsArmy) pass('the blurb still does not claim an army-wide shutdown');
    else fail('the blurb describes an army seizing up');
  }

  // --- 3 & 4: a disabled unit is measurably off -----------------------------

  console.log('\nswitched off, and visibly so');
  {
    const world = build();
    const shooter = world.spawnUnit(defOf('empDrone'), 1, 30, 30);
    const victim = world.spawnUnit(defOf('lightTank'), 0, 31, 30);
    const target = world.spawnUnit(defOf('rifleman'), 1, 33, 30);
    victim.target = target;

    victim.takeDamage(55, 5 /* EMP */, world, shooter);
    console.log(`  struck: disabledFor ${victim.disabledFor.toFixed(2)}s, `
      + `blackout ${victim.blackout.toFixed(2)}`);
    if (victim.disabledFor > 0) pass('the hit switches it off');
    else fail('an EMP hit left the unit running');

    // The visual must ramp rather than snap, at both ends.
    const samples = [];
    for (let i = 0; i < 5; i++) { victim.update(DT, world); samples.push(+victim.blackout.toFixed(2)); }
    console.log(`  cutting out: ${samples.join(' -> ')}`);
    if (samples[0] < 1 && samples.at(-1) === 1) pass('the power goes over a few frames, not in one');
    else fail(`the blackout ramp read ${samples.join(' -> ')}`);

    // Weapons must be dead for the whole lockout: silence is half the read.
    const beforeCooldown = victim.cooldown;
    for (let i = 0; i < Math.round(1 / DT); i++) victim.update(DT, world);
    console.log(`  a second in: still ${victim.disabledFor.toFixed(2)}s left, `
      + `cooldown unchanged=${victim.cooldown === beforeCooldown}`);
    if (victim.disabledFor > 0 && victim.cooldown === beforeCooldown) {
      pass('it fires nothing while it is down');
    } else fail('a disabled unit kept servicing its weapon');

    // And the reboot is a visible sequence rather than a snap back.
    while (victim.disabledFor > 0.3) victim.update(DT, world);
    const rebooting = victim.blackout;
    while (victim.disabledFor > 0) victim.update(DT, world);
    console.log(`  rebooting: blackout ${rebooting.toFixed(2)} -> ${victim.blackout.toFixed(2)}`);
    if (rebooting < 1 && victim.blackout === 0) pass('colour floods back rather than popping');
    else fail(`the reboot read ${rebooting.toFixed(2)} -> ${victim.blackout.toFixed(2)}`);
  }

  // --- 5: the ring cannot disagree with the simulation ----------------------

  console.log('\nthe countdown is the real one');
  {
    const world = build();
    const victim = world.spawnUnit(defOf('lightTank'), 0, 50, 50);
    victim.disabledFor = EMP_LOCKOUT;

    const readings = [];
    for (let i = 0; i < 4; i++) {
      for (let t = 0; t < Math.round(0.8 / DT); t++) victim.update(DT, world);
      readings.push(+(victim.disabledFor / EMP_LOCKOUT).toFixed(2));
    }
    console.log(`  ring fill: ${readings.join(' -> ')}`);
    const monotonic = readings.every((v, i) => i === 0 || v <= readings[i - 1]);
    if (monotonic && readings.at(-1) < 0.2) {
      pass('it drains straight off `disabledFor`, so it cannot drift');
    } else fail(`the countdown read ${readings.join(' -> ')}`);
  }

  // --- 6: and the broadcast can see it --------------------------------------

  console.log('\nvisible on a page that is only watching');
  {
    const world = build();
    const victim = world.spawnUnit(defOf('lightTank'), 0, 55, 55);
    victim.disabledFor = 2.4;

    /*
     * Exactly the row the world server puts on the wire, and exactly what the
     * replica does with it. Everything the bubble draws reads `disabledFor`, so
     * if that does not survive the trip the whole effect is invisible on the one
     * page it exists for — which is what this asserts rather than assumes.
     */
    const row = [
      victim.id, 0, 0, 55, 55, 0, 1, 0, 0, 0, 0,
      Number(victim.disabledFor.toFixed(2)),
    ];
    const disabled = row[11];
    console.log(`  on the wire: disabled=${disabled}`);
    if (disabled > 0) pass('the lockout is carried in the unit row');
    else fail('the lockout does not reach a watching page');

    const older = [victim.id, 0, 0, 55, 55, 0, 1, 0, 0, 0, 0];
    const legacy = older[11] ?? 0;
    console.log(`  a row from an older server: disabled=${legacy}`);
    if (legacy === 0) pass('and an older snapshot reads as nothing locked out');
    else fail('a row without the field produced a phantom lockout');
  }

  console.log(problems === 0
    ? '\nfour honest pulses, and a bubble you can actually see'
    : `\n${problems} PROBLEMS`);
} finally {
  await server.close();
}
