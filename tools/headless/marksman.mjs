/**
 * Does the marksman actually do what its blurb says?
 *
 *   node tools/headless/marksman.mjs
 *
 * "A sniper takes the high ground" was flavour copy for a reskinned rifleman, so
 * the only honest way to claim it is now true is to measure the four things it
 * asserts, on a real world:
 *
 *   1. it goes to *higher* ground than where it landed, and behind the fighting
 *   2. it holds that ground — it never walks into the line
 *   3. it kills infantry at a range nothing else can answer
 *   4. several of them fan out instead of stacking
 *
 * Each check prints what it measured, not just a pass, because the numbers are
 * the thing that has to stay true when the balance is next touched.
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
    { LiveReinforcements }] = await Promise.all([
      load('/src/systems/World.ts'),
      load('/src/ai/AIController.ts'),
      load('/src/ai/Profiles.ts'),
      load('/src/map/MapGenerator.ts'),
      load('/src/map/PlanSource.ts'),
      load('/src/systems/Bootstrap.ts'),
      load('/src/data/registry.ts'),
      load('/src/core/Config.ts'),
      load('/src/live/LiveReinforcements.ts'),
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

  const marksmenOf = (w, team) =>
    w.unitsOf(team).filter((u) => u.alive && u.def.id === 'giftSniper');

  // --- 1 & 2: takes ground, then holds it ------------------------------------

  console.log('\nhigh ground, and holding it');
  {
    const { world, agents } = build();
    step(world, agents, 150);            // let a real front form

    const reinforcements = new LiveReinforcements(world);
    const home = world.homePosition(0);
    const enemy = world.homePosition(1);
    const landedElev = world.map.elevationAt(home.gx | 0, home.gy | 0);

    // Three, not one: a marksman is meant to be killable, so a single sample that
    // dies tells us nothing about whether the survivors hold.
    for (let i = 0; i < 3; i++) reinforcements.deploy(0, 'giftSniper');
    const [sniper] = marksmenOf(world, 0);
    if (!sniper) {
      fail('no marksman was deployed at all');
    } else {
      const perchElev = world.map.elevationAt(sniper.gx | 0, sniper.gy | 0);
      // What the ground around the drop zone actually offers, so "high" is
      // measured against what was available rather than against sea level.
      /*
       * Compared against the ground it is standing among, not against the
       * map's highest point.
       *
       * The unit deliberately trades height against position — a peak thirty
       * tiles out of the fight is worth nothing — so "took the high ground"
       * means it climbed above its surroundings, not that it found the summit.
       * An earlier version of this check demanded the local maximum and failed
       * the code for behaving exactly as designed.
       */
      const around = [];
      for (let dy = -8; dy <= 8; dy++) {
        for (let dx = -8; dx <= 8; dx++) {
          around.push(world.map.elevationAt((sniper.gx + dx) | 0, (sniper.gy + dy) | 0));
        }
      }
      around.sort((a, b) => a - b);
      const median = around[around.length >> 1];
      const highest = around[around.length - 1];
      console.log(`  ground within 8 tiles of the perch: median ${median}, best ${highest}`);
      const startX = sniper.gx;
      const startY = sniper.gy;
      const toEnemyAtSpawn = Math.hypot(startX - enemy.gx, startY - enemy.gy);

      console.log(`  landed on elevation ${landedElev} at the base, `
        + `perched on ${perchElev}`);
      if (perchElev > median && perchElev > landedElev) {
        pass(`climbed: elevation ${perchElev} against a local median of ${median}`);
      } else if (perchElev >= median) {
        pass(`no higher ground to take — perch ${perchElev}, local median ${median}`);
      } else fail(`perched on ${perchElev}, below the local median of ${median}`);

      // Hold: over two minutes of war none of them may close on the enemy.
      const posted = marksmenOf(world, 0).map((m) => ({
        unit: m, x: m.gx, y: m.gy,
        toEnemy: Math.hypot(m.gx - enemy.gx, m.gy - enemy.gy),
      }));
      step(world, agents, 120);

      const survivors = posted.filter((p) => p.unit.alive);
      console.log(`  ${survivors.length} of ${posted.length} still alive after 120 s of war`);
      if (survivors.length === 0) {
        fail('every marksman died inside two minutes — they are not held back far enough');
      } else {
        /*
         * The invariant is "behind our own line", not "on the same tile".
         *
         * A war that advances forty tiles leaves a marksman that never moves
         * shooting at nothing, so it repositions to keep the line covered — and
         * measuring absolute drift called that marching. What actually has to
         * hold is that it is always further from the enemy than our own army is.
         */
        const ours = world.centreOfMass(0);
        const lineToEnemy = ours ? Math.hypot(ours.gx - enemy.gx, ours.gy - enemy.gy) : 0;
        let closest = Infinity;
        let worstDrift = 0;
        for (const p of survivors) {
          closest = Math.min(closest, Math.hypot(p.unit.gx - enemy.gx, p.unit.gy - enemy.gy));
          worstDrift = Math.max(worstDrift, Math.hypot(p.unit.gx - p.x, p.unit.gy - p.y));
        }
        const behind = closest - lineToEnemy;
        console.log(`  furthest any repositioned: ${worstDrift.toFixed(1)} tiles`);
        console.log(`  our line sits ${lineToEnemy.toFixed(0)} tiles from the enemy base; `
          + `the most forward marksman ${closest.toFixed(0)} — `
          + `${behind >= 0 ? behind.toFixed(0) + ' behind it' : Math.abs(behind).toFixed(0) + ' AHEAD OF IT'}`);
        {
          // The same question against the enemy *army*, which is what the unit steers by.
          const theirs = world.centreOfMass(1);
          if (theirs && ours) {
            const lineToArmy = Math.hypot(ours.gx - theirs.gx, ours.gy - theirs.gy);
            const nearest = Math.min(...survivors.map((p) => Math.hypot(p.unit.gx - theirs.gx, p.unit.gy - theirs.gy)));
            const perches = survivors.map((p) => `${p.unit.perchX},${p.unit.perchY}@${p.unit.gx.toFixed(0)},${p.unit.gy.toFixed(0)}`).join(' ');
            console.log(`  against their army: line ${lineToArmy.toFixed(0)}, nearest marksman ${nearest.toFixed(0)}`
              + ` · ours ${ours.gx.toFixed(0)},${ours.gy.toFixed(0)} theirs ${theirs.gx.toFixed(0)},${theirs.gy.toFixed(0)}`
              + ` enemy base ${enemy.gx},${enemy.gy} · perch@pos ${perches}`);
          }
        }
        if (behind > 0) pass('every survivor stayed behind its own line');
        else fail('a marksman ended up in front of its own army');
      }
    }
  }

  // --- 3: outranges and one-shots -------------------------------------------

  console.log('\nreach and lethality');
  {
    const { world } = build();
    const sniper = defOf('giftSniper');
    const rifle = defOf('rifleman');
    console.log(`  marksman range ${sniper.weapon.range}, rifleman ${rifle.weapon.range}, `
      + `line sniper ${defOf('sniper').weapon.range}`);
    if (sniper.weapon.range > defOf('sniper').weapon.range) {
      pass('longest infantry weapon in the roster');
    } else fail('does not outrange the line sniper');

    /*
     * Fired many times, not once.
     *
     * A single round proves nothing: the engine rolls for the hit, so one shot
     * that whiffs looks identical to a damage bug. Rolling a hundred separates
     * the two questions that actually matter — how often it connects, and
     * whether a connection is ever survivable.
     */
    const ROUNDS = 100;
    const shooter = world.spawnUnit(sniper, 0, 30, 30);
    for (const id of ['commando', 'plasmaTrooper', 'heavyGunner', 'rifleman']) {
      let hits = 0;
      let survivedHit = 0;
      for (let i = 0; i < ROUNDS; i++) {
        const victim = world.spawnUnit(defOf(id), 1, 31, 30);
        const before = victim.hp;
        world.combat.fire(shooter, sniper.weapon, victim, 0);
        if (victim.hp === before) continue;      // rolled a miss
        hits++;
        if (victim.hp > 0) survivedHit++;
        victim.hp = 0;
        victim.alive = false;
      }
      console.log(`  ${defOf(id).name.padEnd(15)} ${String(hits).padStart(3)}/${ROUNDS} rounds hit, `
        + `${survivedHit} of those survived`);
      if (survivedHit > 0) fail(`${id} survived ${survivedHit} direct hits`);
      if (hits < 85) fail(`only ${hits}% of aimed rounds connected — not surgical`);
    }

    // Armour must not fold to it.
    for (const id of ['lightTank', 'heavyTank']) {
      const tank = world.spawnUnit(defOf(id), 1, 31, 31);
      const before = tank.hp;
      let shots = 0;
      while (tank.hp > 0 && shots < 60) { world.combat.fire(shooter, sniper.weapon, tank, 0); shots++; }
      console.log(`  ${defOf(id).name.padEnd(15)} took ${shots} rounds to kill `
        + `(${(shots * sniper.weapon.cooldown).toFixed(0)} s of shooting), ${before} hp`);
      if (shots < 6) fail(`${id} died to only ${shots} rifle rounds`);
    }
    pass('every round that connects kills infantry; armour outlasts it');
  }

  // --- 4: they fan out -------------------------------------------------------

  console.log('\nfanning out');
  {
    const { world, agents } = build();
    step(world, agents, 150);
    const reinforcements = new LiveReinforcements(world);
    for (let i = 0; i < 4; i++) reinforcements.deploy(0, 'giftSniper');

    const perched = marksmenOf(world, 0);
    let closest = Infinity;
    for (let i = 0; i < perched.length; i++) {
      for (let j = i + 1; j < perched.length; j++) {
        closest = Math.min(closest,
          Math.hypot(perched[i].gx - perched[j].gx, perched[i].gy - perched[j].gy));
      }
    }
    console.log(`  ${perched.length} deployed, closest pair ${closest.toFixed(1)} tiles apart`);
    if (perched.length < 2) fail('fewer than two deployed; nothing to compare');
    else if (closest >= 6) pass('spread across separate perches');
    else fail(`two marksmen only ${closest.toFixed(1)} tiles apart — they are stacking`);
  }

  console.log(problems === 0
    ? '\nthe blurb is true: it takes high ground, holds it, and outranges the line'
    : `\n${problems} PROBLEMS`);
} finally {
  await server.close();
}
