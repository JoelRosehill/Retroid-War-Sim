/**
 * Can anyone tell a buff is running?
 *
 *   node tools/headless/buff-feedback.mjs
 *
 * The mechanics were already right and already invisible, so this probe is not
 * about the numbers — `buffs.mjs` covers those, and none of them moved. It
 * checks the plumbing the *feedback* stands on:
 *
 *   1. granting a buff raises an announcement, with the donor and the cap state
 *   2. a page that only ever *receives* buff state raises the same announcement,
 *      because that is the only way a watching page can show the callout
 *   3. every buff in the table has an identity, so no later buff renders blank
 *   4. under an aimbot, nothing misses — which is what makes "cannot miss" a
 *      thing a viewer can watch rather than take on trust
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

// BuffKind is a const enum: 0 aimbot, 1 rage, 2 iron wall, 3 overclock.
const AIMBOT = 0;

try {
  const [{ BuffSystem, BUFF_INFO }, { World }, { generateMap }, { resolveMapPlan },
    { seedBases }, { defOf }, config] = await Promise.all([
      load('/src/systems/Buffs.ts'),
      load('/src/systems/World.ts'),
      load('/src/map/MapGenerator.ts'),
      load('/src/map/PlanSource.ts'),
      load('/src/systems/Bootstrap.ts'),
      load('/src/data/registry.ts'),
      load('/src/core/Config.ts'),
    ]);
  const { SpriteLibrary } = await load('/src/render/SpriteLibrary.ts');
  const { TerrainRenderer } = await load('/src/render/TerrainRenderer.ts');
  const sprites = await SpriteLibrary.bake(0, () => {});
  const DT = config.SIM_DT ?? 1 / 30;

  // --- 1: granting announces -------------------------------------------------

  console.log('\nthe arrival is an event');
  {
    const buffs = new BuffSystem();
    buffs.grant(0, AIMBOT, 'FIRST');
    const first = buffs.announcements.at(-1);
    console.log(`  grant       -> ${first.donor} / ${first.remaining}s / `
      + `extended=${first.extended} maxed=${first.maxed}`);
    if (first && first.donor === 'FIRST' && !first.extended) pass('a fresh buff announces itself');
    else fail('granting a buff raised no usable announcement');

    buffs.grant(0, AIMBOT, 'SECOND');
    const second = buffs.announcements.at(-1);
    console.log(`  regrant     -> ${second.donor} / ${second.remaining}s / `
      + `extended=${second.extended} maxed=${second.maxed}`);
    if (second.extended && second.donor === 'SECOND') pass('a repeat reads as an extension, newest donor credited');
    else fail('a repeat gift did not announce as an extension');

    buffs.grant(0, AIMBOT, 'THIRD');
    const third = buffs.announcements.at(-1);
    console.log(`  at the cap  -> ${third.donor} / ${third.remaining}s / maxed=${third.maxed}`);
    if (third.maxed) pass(`the ceiling is announced at ${third.remaining}s`);
    else fail(`hit the cap at ${third.remaining}s without saying so`);
  }

  // --- 2: a watching page sees the same thing --------------------------------

  console.log('\nand it survives being watched, not played');
  {
    const server = new BuffSystem();
    const watcher = new BuffSystem();
    server.grant(1, AIMBOT, 'DONOR');

    // Exactly what a snapshot carries, applied the way a replica applies it.
    watcher.overwrite(1, server.list(1));
    const seen = watcher.announcements.at(-1);
    console.log(`  first snapshot   -> ${seen ? `${seen.donor} / extended=${seen.extended}` : 'nothing'}`);
    if (seen && seen.donor === 'DONOR' && !seen.extended) {
      pass('a new buff arriving over the wire announces itself');
    } else fail('a watching page would show no callout at all');

    // Time passing must not look like a new gift.
    const before = watcher.announcements.length;
    server.update(1);
    watcher.overwrite(1, server.list(1));
    watcher.overwrite(1, server.list(1));
    console.log(`  ticking down     -> ${watcher.announcements.length - before} further announcements`);
    if (watcher.announcements.length === before) pass('a buff merely running raises nothing');
    else fail('the countdown itself is being announced as new gifts');

    // A real extension must be caught.
    server.grant(1, AIMBOT, 'DONOR2');
    watcher.overwrite(1, server.list(1));
    const ext = watcher.announcements.at(-1);
    console.log(`  after a regrant  -> ${ext.donor} / extended=${ext.extended}`);
    if (ext.extended && ext.donor === 'DONOR2') pass('an extension is caught from state alone');
    else fail('an extension over the wire was missed');
  }

  // --- 3: every buff has an identity -----------------------------------------

  console.log('\nnothing renders blank');
  {
    const seenColours = new Set();
    for (const [kind, look] of Object.entries(BUFF_INFO)) {
      const ok = look.label && look.cry && look.glyph && typeof look.colour === 'number';
      console.log(`  ${look.label.padEnd(10)} #${look.colour.toString(16).padStart(6, '0')}  `
        + `${look.glyph.padEnd(8)} "${look.cry}"`);
      if (!ok) fail(`buff ${kind} is missing part of its identity`);
      seenColours.add(look.colour);
    }
    if (seenColours.size === Object.keys(BUFF_INFO).length) {
      pass('all four buffs are tellable apart by colour alone');
    } else fail('two buffs share a colour — they will blur when both are running');
  }

  // --- 4: under an aimbot, every round lands ---------------------------------

  console.log('\ncannot miss, and it shows');
  {
    const plan = resolveMapPlan(SEED);
    const map = generateMap({ size: 96, seed: SEED, plan: plan.plan, source: plan.source });
    const world = new World(map, sprites, new TerrainRenderer(map, sprites), SEED);
    seedBases(world);

    const count = (buffed) => {
      const shooter = world.spawnUnit(defOf('rifleman'), 0, 30, 30);
      let hits = 0;
      const ROUNDS = 300;
      for (let i = 0; i < ROUNDS; i++) {
        const victim = world.spawnUnit(defOf('rifleman'), 1, 32, 30);
        victim.hp = 9999;
        const before = victim.hp;
        world.combat.fire(shooter, defOf('rifleman').weapon, victim, 0);
        if (victim.hp < before) hits++;
        victim.alive = false;
        victim.hp = 0;
      }
      return (hits / ROUNDS) * 100;
    };

    const plain = count(false);
    const structuresBefore = world.structureCount(0) + world.structureCount(1);
    world.buffs.grant(0, AIMBOT, 'PROBE');
    const structuresAfter = world.structureCount(0) + world.structureCount(1);
    if (structuresAfter === structuresBefore) {
      pass('granting a buff creates no battlefield structure');
    } else fail(`granting a buff created ${structuresAfter - structuresBefore} structure(s)`);
    // Past the 0.3 s ramp, so the floor is fully applied.
    for (let i = 0; i < Math.round(0.5 / DT); i++) world.buffs.update(DT);
    const buffed = count(true);

    console.log(`  ordinary rifle fire connects ${plain.toFixed(0)}% of the time`);
    console.log(`  under AIMBOT it connects     ${buffed.toFixed(0)}%`);
    if (buffed >= 99.5) pass('every round lands — there are no miss puffs left to draw');
    else fail(`${(100 - buffed).toFixed(1)}% of rounds still missed under an aimbot`);
    if (plain < 60) pass('and the difference from ordinary fire is enormous, so it reads');
    else fail('ordinary fire is already near-perfect; the buff would be invisible anyway');
  }

  console.log(problems === 0
    ? '\nthe buff announces itself, survives replication, and is visible in the shooting'
    : `\n${problems} PROBLEMS`);
} finally {
  await server.close();
}
