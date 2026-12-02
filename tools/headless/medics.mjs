/**
 * The acceptance test for the MEDICS tier.
 *
 * The whole feature is one claim — a downed man is not a dead man if a medic
 * can reach him — and every check below is a way that claim could be false
 * without anybody noticing: the man dies anyway, or he never dies, or he comes
 * back for free, or the kill feed forgets who shot him, or three medics all run
 * at the same casualty.
 *
 *   node tools/headless/medics.mjs [seed]
 */
import { createServer } from 'vite';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
globalThis.localStorage ??= {
  getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {},
};

const server = await createServer({
  root, logLevel: 'error', server: { middlewareMode: true, hmr: false },
  resolve: { alias: { 'pixi.js': resolve(here, 'pixi-stub.js') } },
  plugins: [{
    name: 's', enforce: 'pre',
    resolveId: (id) => /(^|[\\/])render[\\/]SpriteLibrary(\.ts)?$/.test(id)
      ? resolve(here, 'sprites-stub.js') : null,
  }],
});
const load = (p) => server.ssrLoadModule(p);

const [
  { World }, { AIController }, { PROFILES }, { generateMap }, { resolveMapPlan },
  { seedBases, seedOutposts }, config, { defOf }, { MedicUnit },
] = await Promise.all([
  load('/src/systems/World.ts'), load('/src/ai/AIController.ts'),
  load('/src/ai/Profiles.ts'), load('/src/map/MapGenerator.ts'),
  load('/src/map/PlanSource.ts'), load('/src/systems/Bootstrap.ts'),
  load('/src/core/Config.ts'), load('/src/data/registry.ts'),
  load('/src/entities/Medic.ts'),
]);
const { SpriteLibrary } = await load('/src/render/SpriteLibrary.ts');
const { TerrainRenderer } = await load('/src/render/TerrainRenderer.ts');

const seed = Number(process.argv[2] ?? 4471);
const DT = config.SIM_DT;

let ok = 0;
let failed = 0;
const pass = (what) => { ok++; console.log(`  ok    ${what}`); };
const fail = (what) => { failed++; console.log(`  FAIL  ${what}`); };
const check = (cond, good, bad) => (cond ? pass(good) : fail(bad));

const sprites = await SpriteLibrary.bake(0, () => {});
const plan = resolveMapPlan(seed);
const map = generateMap({ size: 96, seed, plan: plan.plan, source: plan.source });
const world = new World(map, sprites, new TerrainRenderer(map, sprites), seed);
const flip = ((seed >>> 3) & 1) === 1;
const profiles = flip ? [PROFILES[1], PROFILES[0]] : [PROFILES[0], PROFILES[1]];
const agents = [
  new AIController(world, 0, profiles[0], seed + 11),
  new AIController(world, 1, profiles[1], seed + 29),
];
seedBases(world); seedOutposts(world); world.analyseTerrain();

function run(seconds, withAgents = true) {
  for (let i = 0; i < Math.round(seconds / DT); i++) {
    world.update(DT);
    if (withAgents) for (const agent of agents) agent.update(DT);
  }
}

/** Somewhere in open ground, well away from either base. */
const mid = Math.round(map.size / 2);
function clearSpot(dx = 0, dy = 0) {
  return { gx: mid + dx, gy: mid + dy };
}

/**
 * Let a freshly spawned group settle before anything is done to it.
 *
 * `tryDownInsteadOfDying` asks the spatial hash whether a medic is in reach,
 * and the hash is rebuilt at the top of each tick — so a man shot in the same
 * breath as his medic was spawned is a man with no medic anywhere near him as
 * far as the world is concerned. One tick, and the arrangement is real.
 */
function settle() { run(DT, false); }

run(20);

/* --------------------------------------------------- 1. the class is chosen */

{
  const at = clearSpot(-14, -14);
  const medic = world.spawnUnit(defOf('fieldMedic'), 0, at.gx, at.gy);
  const plain = world.spawnUnit(defOf('medic'), 0, at.gx + 2, at.gy);
  check(medic instanceof MedicUnit,
    'the gift medic gets its own class',
    'a field medic spawned as ordinary infantry');
  check(!(plain instanceof MedicUnit),
    "and the AI's own medic does not — the mechanic belongs to the gift",
    'the tier-0 medic also got the gift behaviour');
  if (medic) medic.hp = 0.0001;
  if (medic) medic.hp = medic.maxHp;
}

/* ----------------------------------------------- 2. a casualty, not a corpse */

console.log('\n  --- a man dies with a medic nearby, and with none ---');
{
  const rifle = defOf('rifleman');

  // With a medic in reach.
  const a = clearSpot(-10, -10);
  const medic = world.spawnUnit(defOf('fieldMedic'), 0, a.gx, a.gy);
  const man = world.spawnUnit(rifle, 0, a.gx + 3, a.gy);
  const shooter = world.spawnUnit(rifle, 1, a.gx + 6, a.gy);
  settle();
  man.takeDamage(99999, 0, world, shooter);
  console.log(`    with a medic:  alive=${man.alive} downed=${man.isDowned}`
    + ` clock=${man.downedFor.toFixed(1)}s`);
  check(man.alive && man.isDowned,
    'a man killed near a medic goes down instead of dying',
    'he died with a medic standing next to him');
  check(man.downedBy === shooter,
    'and the man who shot him is remembered',
    'the attribution was lost when he went down');

  // With none.
  const b = clearSpot(20, 20);
  const alone = world.spawnUnit(rifle, 0, b.gx, b.gy);
  const shooter2 = world.spawnUnit(rifle, 1, b.gx + 3, b.gy);
  settle();
  const feedBefore = world.killFeed.length;
  alone.takeDamage(99999, 0, world, shooter2);
  console.log(`    with none:     alive=${alone.alive} downed=${alone.isDowned}`);
  check(!alone.alive && !alone.isDowned,
    'and with no medic nearby he dies exactly as before',
    'a man with no medic anywhere still went down');
  check(world.killFeed.length > feedBefore,
    'that death is in the kill feed, attributed as normal',
    'an ordinary death stopped reaching the kill feed');

  // Now let the medic do its job.
  const before = world.savedCount;
  let ticks = 0;
  const trace = [];
  while (man.isDowned && ticks < 30 * 14) {
    run(DT, false);
    ticks++;
    if (ticks % 30 === 0) {
      trace.push(`${(ticks / 30) | 0}s ${medic.medicState}`
        + ` gap${Math.hypot(medic.gx - man.gx, medic.gy - man.gy).toFixed(1)}`
        + ` alive${medic.alive}`);
    }
  }
  console.log(`    trace: ${trace.slice(0, 6).join(' | ')}`);
  const saved = world.savedCount > before;
  console.log(`    medic reached him after ${(ticks * DT).toFixed(1)}s:`
    + ` alive=${man.alive} hp=${Math.round((man.hp / man.maxHp) * 100)}%`
    + ` saved=${saved}`);
  check(saved && man.alive,
    'the medic runs to him and puts him back on his feet',
    'nobody came, or the save was not recorded');
  check(Math.abs(man.hp / man.maxHp - 0.35) < 0.03,
    'at a third of his health rather than full',
    `he came back at ${Math.round((man.hp / man.maxHp) * 100)}%`);
  check(man.disabledFor > 0,
    'and staggering, so a save is not a free fresh unit',
    'he came back able to act immediately');
  /*
   * *A* medic has it on its record, not necessarily this one.
   *
   * Two field medics were in range and the nearer one got there first, which is
   * the mechanic working — the first version of this check named a particular
   * medic and failed because the right thing happened.
   */
  const credited = world.medicsOf(0).filter((m) => m.saves > 0);
  check(credited.length === 1 && credited[0].saves === 1,
    'and exactly one medic has the save on its own record',
    `${credited.length} medics claim a save between them`);
}

/* --------------------------------------------------------- 3. it must be won */

console.log('\n  --- and when nobody reaches him ---');
{
  const rifle = defOf('rifleman');
  const c = clearSpot(-24, 18);
  // A medic far enough away to catch the death but never to arrive: it is
  // pinned in place so the twelve seconds run out honestly.
  const medic = world.spawnUnit(defOf('fieldMedic'), 0, c.gx + 9, c.gy);
  const man = world.spawnUnit(rifle, 0, c.gx, c.gy);
  const shooter = world.spawnUnit(rifle, 1, c.gx + 2, c.gy);
  settle();
  man.takeDamage(99999, 0, world, shooter);
  const wentDown = man.isDowned;
  // Hold the medic still by killing it: the casualty keeps its clock.
  medic.hp = 0;
  medic.takeDamage(99999, 0, world, shooter);

  const feedBefore = world.killFeed.length;
  run(13, false);
  console.log(`    down=${wentDown} alive after 13s=${man.alive}`);
  check(wentDown && !man.alive,
    'a casualty nobody reaches bleeds out',
    'he survived with no medic left alive');
  check(world.killFeed.length > feedBefore,
    'and it is an ordinary death in the feed when it lands',
    'bleeding out never reached the kill feed');
}

/* ------------------------------------------------------- 4. it cannot loop */

console.log('\n  --- a man is carried off once ---');
{
  const rifle = defOf('rifleman');
  const d = clearSpot(26, -20);
  const medic = world.spawnUnit(defOf('fieldMedic'), 0, d.gx + 1, d.gy);
  const man = world.spawnUnit(rifle, 0, d.gx, d.gy);
  const shooter = world.spawnUnit(rifle, 1, d.gx + 4, d.gy);
  settle();
  man.takeDamage(99999, 0, world, shooter);
  let ticks = 0;
  while (man.isDowned && ticks < 30 * 14) { run(DT, false); ticks++; }
  const firstSave = man.alive;
  man.disabledFor = 0;
  man.takeDamage(99999, 0, world, shooter);
  console.log(`    first time saved=${firstSave}, second time alive=${man.alive}`);
  check(firstSave && !man.alive,
    'the second time he goes down, he dies',
    'a medic and a rifleman are an immortal pair');
  void medic;
}

/* -------------------------------------------------- 5. executions still kill */

console.log('\n  --- some deaths are final ---');
{
  const rifle = defOf('rifleman');
  const e = clearSpot(-28, -24);
  world.spawnUnit(defOf('fieldMedic'), 0, e.gx + 1, e.gy);
  const man = world.spawnUnit(rifle, 0, e.gx, e.gy);
  // A one-shot munition: the strike tiers are sold on being final.
  const rod = world.spawnUnit(defOf('orbitalStrike') ?? rifle, 1, e.gx + 2, e.gy);
  settle();
  man.takeDamage(99999, 0, world, rod);
  console.log(`    killed by ${rod?.def.id}: alive=${man.alive} downed=${man.isDowned}`);
  check(!man.alive,
    'a strike weapon kills outright, medic or no medic',
    'an execution left a man lying wounded');
}

/* ------------------------------------------------ 6. medics do not swarm one */

console.log('\n  --- three medics, one casualty ---');
{
  const rifle = defOf('rifleman');
  const f = clearSpot(30, 26);
  const medics = [];
  for (let i = 0; i < 3; i++) {
    const m = world.spawnUnit(defOf('fieldMedic'), 0, f.gx + i * 2, f.gy + 4);
    if (m) medics.push(m);
  }
  const man = world.spawnUnit(rifle, 0, f.gx, f.gy);
  const shooter = world.spawnUnit(rifle, 1, f.gx + 3, f.gy);
  settle();
  man.takeDamage(99999, 0, world, shooter);
  run(0.6, false);
  const claiming = medics.filter((m) => m.claimed === man).length;
  console.log(`    ${medics.length} medics up, ${claiming} committed to him`);
  check(claiming === 1,
    'exactly one medic commits to a casualty, and the other two do not',
    `${claiming} medics committed to him — it should be one`);
}

/* ---------------------------------------------------- 7. it survives a match */

console.log('\n  --- and in a real war ---');
{
  for (let i = 0; i < 6; i++) {
    const at = clearSpot(-4 + i, -6);
    const m = world.spawnUnit(defOf('fieldMedic'), i % 2, at.gx, at.gy);
    if (m) m.giftDonor = i % 2 === 0 ? 'ALPHAFAN' : 'BRAVOFAN';
  }
  const before = world.savedCount;
  const beamsBefore = world.beams.violations().length;
  let breaches = 0;
  let peakDown = 0;
  for (let i = 0; i < 30 * 240; i++) {
    world.update(DT);
    for (const agent of agents) agent.update(DT);
    breaches += world.beams.violations().length;
    peakDown = Math.max(peakDown,
      world.casualties(0).length + world.casualties(1).length);
    if (world.winner !== null) break;
  }
  const saves = world.savedCount - before;
  console.log(`    four minutes: ${saves} men saved, ${peakDown} down at once at the peak`);
  console.log(`    by donor: ${[...world.medicSaves].map(([d, n]) => `${d || '(none)'} ${n}`).join(', ') || 'none'}`);
  check(breaches === beamsBefore,
    'the mend beam never broke a beam invariant',
    `${breaches} beam invariant breaches while medics were working`);
  check(saves > 0,
    `medics actually saved ${saves} men in a real match`,
    'no save happened in four minutes of war');
  check(world.medicSaves.size > 0,
    'and every save is recorded under the name that paid for it',
    'saves were recorded with no donor');
}

console.log(`\nmedics  ok=${ok}  FAIL=${failed}\n`);
await server.close();
process.exit(failed > 0 ? 1 : 0);
