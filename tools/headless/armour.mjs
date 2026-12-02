/**
 * The vehicle model: does armour behave like armour?
 *
 *   node tools/headless/armour.mjs
 *
 * Four claims, each measured through the real damage and movement paths rather
 * than by reading the constants back:
 *
 *   1. facing matters — a hit in the back hurts more than one in the face
 *   2. the light tank is a line-breaker, not a base-deleter
 *   3. weight is graded — a light tank shoves, a mech flattens
 *   4. a gifted wave arrives as a wedge, not as a pile
 *
 * These are the pieces every later vehicle inherits, so they are worth a probe
 * that fails loudly the next time one of them is tuned.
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
const MAP_SIZE = 96;
let problems = 0;
const fail = (line) => { problems++; console.log(`  FAIL  ${line}`); };
const pass = (line) => console.log(`  ok    ${line}`);

try {
  const [{ World }, { AIController }, { PROFILES }, { generateMap },
    { resolveMapPlan }, { seedBases, seedOutposts }, { defOf }, config,
    { LiveReinforcements }, { facingName }] = await Promise.all([
      load('/src/systems/World.ts'),
      load('/src/ai/AIController.ts'),
      load('/src/ai/Profiles.ts'),
      load('/src/map/MapGenerator.ts'),
      load('/src/map/PlanSource.ts'),
      load('/src/systems/Bootstrap.ts'),
      load('/src/data/registry.ts'),
      load('/src/core/Config.ts'),
      load('/src/live/LiveReinforcements.ts'),
      load('/src/systems/ArmourFacing.ts'),
    ]);
  const { SpriteLibrary } = await load('/src/render/SpriteLibrary.ts');
  const { TerrainRenderer } = await load('/src/render/TerrainRenderer.ts');

  const sprites = await SpriteLibrary.bake(0, () => {});
  const DT = config.SIM_DT ?? 1 / 30;

  function build() {
    const plan = resolveMapPlan(SEED);
    const map = generateMap({ size: MAP_SIZE, seed: SEED, plan: plan.plan, source: plan.source });
    const world = new World(map, sprites, new TerrainRenderer(map, sprites), SEED);
    const agents = [
      new AIController(world, 0, PROFILES[0], SEED + 11),
      new AIController(world, 1, PROFILES[1], SEED + 29),
    ];
    seedBases(world);
    seedOutposts(world);
    world.analyseTerrain();
    return { world, agents };
  }
  const step = (w, agents, seconds) => {
    for (let i = 0; i < Math.round(seconds / DT); i++) {
      w.update(DT);
      for (const a of agents) a.update(DT);
    }
  };

  // --- 1: armour facing ------------------------------------------------------

  console.log('\nwhere the round lands');
  {
    const { world } = build();
    const shooter = world.spawnUnit(defOf('rifleman'), 1, 40, 40);
    const dealt = {};
    // The hull is pointed one way; the shooter walks around it.
    for (const [name, dx, dy] of [['front', 1, -1], ['side', 1, 1], ['rear', -1, 1]]) {
      const tank = world.spawnUnit(defOf('lightTank'), 0, 50, 50);
      // `facing` is a screen-space heading — build it the way the game does.
      tank.facing = Math.atan2(1 + -1, 1 - -1);
      shooter.gx = 50 + dx * 3;
      shooter.gy = 50 + dy * 3;
      const plate = facingName(tank, shooter.centreX, shooter.centreY);
      const before = tank.hp;
      tank.takeDamage(100, 0 /* Bullet */, world, shooter);
      dealt[name] = { plate, hp: +(before - tank.hp).toFixed(1) };
      console.log(`  shot from the ${name.padEnd(5)} landed on the ${plate.padEnd(5)} `
        + `for ${dealt[name].hp}`);
    }
    if (dealt.front.plate !== 'front') fail('the frontal arc is not where the hull is pointed');
    if (dealt.rear.hp > dealt.side.hp && dealt.side.hp > dealt.front.hp) {
      pass(`rear hits ${(dealt.rear.hp / dealt.front.hp).toFixed(1)}x harder than frontal`);
    } else fail('damage does not increase front -> side -> rear');
  }

  // --- 2: what the cannon is for --------------------------------------------

  console.log('\nline-breaker, not base-deleter');
  {
    const { world, agents } = build();
    const tank = world.spawnUnit(defOf('lightTank'), 0, 40, 40);
    const gun = defOf('lightTank').weapon;
    console.log(`  ${gun.name}: ${gun.damage} ${['bullet', 'explosive', 'fire', 'AT', 'energy', 'EMP'][gun.damageType]}`
      + `, splash ${gun.splash}, vsStructures ${gun.vsStructures ?? 1}`);

    // Against a body, through the real path.
    const man = world.spawnUnit(defOf('rifleman'), 1, 41, 40);
    const beforeMan = man.hp;
    world.combat.fire(tank, gun, man, 0);
    // A shell is a projectile, not a hitscan: it has to fly before it hurts
    // anybody. Firing and reading the health on the same line measured zero and
    // called a working cannon broken.
    step(world, agents, 1.5);
    const toMan = beforeMan - man.hp;

    // Against a headquarters — with the tank parked next to it. An 8.5-tile gun
    // fired at a building sixty tiles away measured zero damage and blamed the
    // limiter.
    const hq = world.structuresOf(1).find((s) => s.def.isHeadquarters);
    tank.gx = hq.centreX + 2;
    tank.gy = hq.centreY;
    const beforeHq = hq.hp;
    world.combat.fire(tank, gun, hq, 0);
    step(world, agents, 1.5);
    const toHq = beforeHq - hq.hp;

    console.log(`  one shell: ${toMan.toFixed(0)} to a rifleman, ${toHq.toFixed(0)} to a headquarters`);
    console.log(`  that headquarters would take ${Math.ceil(hq.maxHp / Math.max(1, toHq))} shells `
      + `(${(Math.ceil(hq.maxHp / Math.max(1, toHq)) * gun.cooldown / 60).toFixed(1)} minutes of one tank firing)`);
    if (toMan >= 60) pass(`kills infantry in two shells, splash on top`);
    else fail(`only ${toMan.toFixed(0)} to an infantryman — it is not a line-breaker`);
    if (toHq < toMan * 0.6) pass('markedly weaker against buildings than against bodies');
    else fail(`${toHq.toFixed(0)} to a headquarters is not "limited vs structures"`);
  }

  // --- 3: weight is graded ---------------------------------------------------

  console.log('\nshove versus flatten');
  {
    const { world, agents } = build();
    for (const [id, expected] of [['lightTank', 'shove'], ['mechWalker', 'flatten']]) {
      const def = defOf(id);
      if (def.crush !== expected) fail(`${id} is '${def.crush}', expected '${expected}'`);

      // Drive one at a stationary soldier and see what is left of him.
      const driver = world.spawnUnit(def, 0, 60, 60);
      const victim = world.spawnUnit(defOf('rifleman'), 1, 60.4, 60);
      driver.orderMove(70, 60, world, 2);
      const startX = victim.gx;
      const startY = victim.gy;
      // Sampled every tick so a death can be traced to how many contacts it took,
      // rather than only reporting that it happened.
      let contacts = 0;
      let last = victim.hp;
      let died = 0;
      for (let t = 0; t < Math.round(3 / DT); t++) {
        /*
         * The gun is held shut for the length of this test.
         *
         * Without it the tank simply shoots the man it is driving at, and the
         * probe reported a working shove as a flatten because something else in
         * the same three seconds did the killing. This measures weight only.
         */
        driver.cooldown = 9;
        world.update(DT);
        for (const a of agents) a.update(DT);
        if (victim.hp < last) { contacts++; last = victim.hp; }
        if (!victim.alive && died === 0) died = t * DT;
      }
      const moved = Math.hypot(victim.gx - startX, victim.gy - startY);
      console.log(`  ${def.name.padEnd(12)} ${contacts} contact(s), knocked ${moved.toFixed(1)} tiles, `
        + `${victim.alive ? `left at ${victim.hp.toFixed(0)}/${victim.maxHp} hp`
          : `dead after ${died.toFixed(1)} s`}`);
      if (expected === 'flatten' && victim.alive) fail('the mech failed to flatten anyone');
      if (expected === 'shove' && !victim.alive) {
        fail(`the light tank killed him in ${contacts} contacts — that is a flatten`);
      }
    }
    pass(`'${defOf('lightTank').crush}' for the light tank, '${defOf('mechWalker').crush}' for the mech`);
  }

  // --- 4: the wedge ----------------------------------------------------------

  console.log('\nrolling out');
  {
    const { world, agents } = build();
    step(world, agents, 60);
    const reinforcements = new LiveReinforcements(world);
    const before = new Set(world.unitsOf(0).map((u) => u.id));
    for (let i = 0; i < 3; i++) reinforcements.deploy(0, 'lightTank');
    const wave = world.unitsOf(0).filter((u) => !before.has(u.id) && u.def.id === 'lightTank');

    if (wave.length < 3) {
      fail(`only ${wave.length} of 3 tanks were placed`);
    } else {
      let closest = Infinity;
      let furthest = 0;
      for (let i = 0; i < wave.length; i++) {
        for (let j = i + 1; j < wave.length; j++) {
          const d = Math.hypot(wave[i].gx - wave[j].gx, wave[i].gy - wave[j].gy);
          closest = Math.min(closest, d);
          furthest = Math.max(furthest, d);
        }
      }
      const headings = wave.map((u) => u.facing.toFixed(2));
      console.log(`  3 tanks, ${closest.toFixed(1)}-${furthest.toFixed(1)} tiles apart`);
      console.log(`  headings: ${headings.join(', ')}`);
      if (closest >= 1.5) pass('spaced — no two share a tile');
      else fail(`two tanks only ${closest.toFixed(1)} tiles apart`);
      if (furthest <= 9) pass('close enough to read as one formation');
      else fail(`the wave is ${furthest.toFixed(1)} tiles across — that is a scatter, not a wedge`);
      if (new Set(headings).size === 1) pass('all pointed the same way, at the enemy');
      else fail('the wave is not facing as one');
    }
  }

  console.log(problems === 0
    ? '\narmour has a front and a back, a role, a weight, and a formation'
    : `\n${problems} PROBLEMS`);
} finally {
  await server.close();
}
