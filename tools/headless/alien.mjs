/**
 * Does the alien squad arrive like aliens, and shoot like them?
 *
 *   node tools/headless/alien.mjs
 *
 * The tier already delivered mechanically, so nothing here is about buffing it —
 * the first check is that the numbers did not move. The rest measures the things
 * that were added:
 *
 *   1. the stats are exactly what they were
 *   2. five pods, ringed and staggered, with the troopers held until they land
 *   3. a pod landing throws whoever was standing there
 *   4. the caster fires travelling rounds, not an instant line
 *   5. the squad concentrates its fire without being told to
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
  const [{ World }, { AIController }, { PROFILES }, { generateMap }, { resolveMapPlan },
    { seedBases, seedOutposts }, { defOf }, config, { LiveReinforcements }] =
    await Promise.all([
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
    const map = generateMap({ size: 96, seed: SEED, plan: plan.plan, source: plan.source });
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

  // --- 1: nothing was buffed -------------------------------------------------

  console.log('\nthe numbers are where they were');
  {
    const d = defOf('plasmaTrooper');
    const want = { cost: 620, hp: 270, speed: 2.4, damage: 26, range: 9, cooldown: 0.85 };
    const got = {
      cost: d.cost, hp: d.hp, speed: d.speed,
      damage: d.weapon.damage, range: d.weapon.range, cooldown: d.weapon.cooldown,
    };
    console.log(`  ${Object.entries(got).map(([k, v]) => `${k} ${v}`).join(', ')}`);
    const moved = Object.keys(want).filter((k) => want[k] !== got[k]);
    if (moved.length === 0) pass('cost, health, speed, damage, reach and cadence all unchanged');
    else fail(`these moved: ${moved.map((k) => `${k} ${want[k]}->${got[k]}`).join(', ')}`);
    if (d.weapon.damageType === 4 /* Energy */) pass('still energy damage');
    else fail('the damage type changed');
  }

  // --- 2: the drop ----------------------------------------------------------

  console.log('\nfive pods, one insertion');
  {
    const { world, agents } = build();
    step(world, agents, 40);
    const r = new LiveReinforcements(world);
    const before = new Set(world.unitsOf(0).map((u) => u.id));
    for (let i = 0; i < 5; i++) r.deploy(0, 'plasmaTrooper');
    const squad = world.unitsOf(0).filter((u) => !before.has(u.id));

    console.log(`  ${squad.length} troopers, held for `
      + `${squad.map((u) => u.materialiseSeconds.toFixed(2)).join(', ')} s`);
    if (squad.length === 5) pass('five arrived');
    else fail(`${squad.length} arrived, expected 5`);

    // Staggered: each pod leaves later than the last, so they land in sequence.
    const holds = squad.map((u) => u.materialiseSeconds);
    const rising = holds.every((v, i) => i === 0 || v > holds[i - 1]);
    if (rising) pass(`staggered — first lands at ${holds[0].toFixed(2)} s, last at ${holds.at(-1).toFixed(2)} s`);
    else fail('pods are not staggered; they would land as one flash');

    // Ringed: spread, but obviously one drop.
    let closest = Infinity;
    let furthest = 0;
    for (let i = 0; i < squad.length; i++) {
      for (let j = i + 1; j < squad.length; j++) {
        const d = Math.hypot(squad[i].gx - squad[j].gx, squad[i].gy - squad[j].gy);
        closest = Math.min(closest, d);
        furthest = Math.max(furthest, d);
      }
    }
    console.log(`  landing zone ${closest.toFixed(1)}-${furthest.toFixed(1)} tiles across`);
    if (closest >= 2) pass('no two pods on the same ground');
    else fail(`two pods only ${closest.toFixed(1)} tiles apart`);
    if (furthest <= 10) pass('tight enough to read as one drop');
    else fail(`${furthest.toFixed(1)} tiles across is a scatter, not an insertion`);

    // And they are invisible until their own pod cracks.
    if (holds.every((v) => v > 0.5)) pass('every trooper is held until its pod lands');
    else fail('a trooper appears before its pod does');
  }

  // --- 3: the pod hits ------------------------------------------------------

  console.log('\nan entrance with consequence');
  {
    const { world, agents } = build();
    step(world, agents, 40);
    const r = new LiveReinforcements(world);

    // Stand a line of enemy infantry on the ground the pods are aimed at.
    const focus = world.homePosition(0);
    const victims = [];
    for (let i = 0; i < 6; i++) {
      const u = world.spawnUnit(defOf('rifleman'), 1, focus.gx + i * 0.7, focus.gy);
      if (u) victims.push({ u, x: u.gx, y: u.gy, hp: u.hp });
    }
    for (let i = 0; i < 5; i++) r.deploy(0, 'plasmaTrooper');
    step(world, agents, 2.2);            // past every landing

    const moved = victims.filter((v) => Math.hypot(v.u.gx - v.x, v.u.gy - v.y) > 0.5).length;
    const hurt = victims.filter((v) => v.u.hp < v.hp || !v.u.alive).length;
    console.log(`  of ${victims.length} enemies under the drop: ${moved} thrown, ${hurt} hurt`);
    if (moved > 0 && hurt > 0) pass('pods land on people and it matters');
    else fail('the pods landed among enemy infantry and did nothing');
  }

  // --- 4: bolts, not hitscan ------------------------------------------------

  console.log('\nrounds that cross the ground');
  {
    const { world, agents } = build();
    const gun = defOf('plasmaTrooper').weapon;
    console.log(`  ${gun.name}: ${gun.projectile}, ${gun.speed} tiles/s, `
      + `tracer #${gun.tracerColor.toString(16)}`);
    if (gun.projectile === 'bolt') pass('fires a travelling round');
    else fail(`still ${gun.projectile} — the shot has no travel to see`);

    const shooter = world.spawnUnit(defOf('plasmaTrooper'), 0, 40, 40);
    const victim = world.spawnUnit(defOf('rifleman'), 1, 46, 40);
    const before = victim.hp;
    world.combat.fire(shooter, gun, victim, 0);
    const immediate = victim.hp;
    step(world, agents, 1);
    const after = victim.hp;
    console.log(`  target ${before} hp -> ${immediate} on the shot -> ${after} a second later`);
    if (immediate === before && after < before) {
      pass('the round takes time to arrive, then lands');
    } else fail('damage was applied instantly; the bolt is not flying');
  }

  // --- 5: does the squad already concentrate? --------------------------------

  console.log('\nfocus fire, without being told');
  {
    const { world, agents } = build();
    const squad = [];
    for (let i = 0; i < 5; i++) {
      squad.push(world.spawnUnit(defOf('plasmaTrooper'), 0, 50 + i * 0.8, 50));
    }
    for (let i = 0; i < 5; i++) world.spawnUnit(defOf('rifleman'), 1, 54 + i * 0.8, 52);
    step(world, agents, 1.5);

    const counts = new Map();
    let aiming = 0;
    for (const t of squad) {
      if (!t.alive || !t.target?.alive) continue;
      aiming++;
      counts.set(t.target.id, (counts.get(t.target.id) ?? 0) + 1);
    }
    const biggest = Math.max(0, ...counts.values());
    console.log(`  ${aiming} troopers aiming at ${counts.size} different targets; `
      + `${biggest} share one`);
    if (aiming >= 2 && biggest >= 2) {
      pass('the existing lowest-health targeting already concentrates them');
    } else fail('every trooper picked a different man — they are not a squad');
  }

  console.log(problems === 0
    ? '\nthe aliens drop in, land on people, and shoot green'
    : `\n${problems} PROBLEMS`);
} finally {
  await server.close();
}
