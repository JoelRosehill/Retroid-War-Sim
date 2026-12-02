/**
 * Does the march tell the truth?
 *
 *   node tools/headless/horde.mjs
 *
 * HORDE was flagged overstated because the delivery is honest in count and
 * dishonest in character, and the fix is entirely cadence and presentation. So
 * the first check is that the delivery has not quietly changed — and the rest is
 * about the counter, which is a literal promise to somebody who spent 500 coins
 * and is the one thing here that must never round up.
 *
 *   1. twenty bodies, four ranks, the same three seconds
 *   2. the count never runs ahead of what has actually landed
 *   3. losses do not decrement it — it counts DEPLOYED, not alive
 *   4. a repeat gift merges: the beat does not restart, the total grows
 *   5. a march with nowhere to land holds honestly instead of stalling silently
 *   6. it survives replication, because the broadcast is a watching page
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
  const [{ HordeRelease, RANK_SIZE, RANK_INTERVAL, LEAD_IN }, { World },
    { generateMap }, { resolveMapPlan }, { seedBases }, { defOf }, config, gifts]
    = await Promise.all([
      load('/src/live/HordeRelease.ts'),
      load('/src/systems/World.ts'),
      load('/src/map/MapGenerator.ts'),
      load('/src/map/PlanSource.ts'),
      load('/src/systems/Bootstrap.ts'),
      load('/src/data/registry.ts'),
      load('/src/core/Config.ts'),
      load('/src/live/Gifts.ts'),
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

  /** A march whose placement can be made to succeed or fail on command. */
  const rig = (world, place = () => ({ gx: 20, gy: 20 })) => {
    const beats = [];
    const opens = [];
    const h = new HordeRelease(
      world,
      (team, slot) => place(team, slot),
      (team, rank, landed) => beats.push({ at: Number(clock.toFixed(2)), rank, landed }),
      (team, donor, merged) => opens.push({ donor, merged }),
    );
    let clock = 0;
    const step = (seconds) => {
      for (let i = 0; i < Math.round(seconds / DT); i++) { clock += DT; h.update(DT); }
    };
    return { h, beats, opens, step, now: () => clock };
  };

  // --- 1: the delivery is unchanged -----------------------------------------

  console.log('\ntwenty bodies, same three seconds');
  {
    const horde = gifts.GIFTS.filter((g) => g.label === 'HORDE');
    for (const g of horde) {
      const e = g.effect;
      console.log(`  ${g.name.padEnd(14)} ${e.count} x ${e.unitId}, cohort=${e.cohort === true}`);
      /*
       * Twenty shock troopers, not twenty riflemen, and that is deliberate.
       *
       * The count and the cadence are this probe's claim and they have not
       * moved. The body changed: twenty riflemen was the one-coin gift's soldier
       * in bulk and the enemy's own besides, so the tier now sends a unit nobody
       * else can build. `giftunits.mjs` checks what that unit does.
       */
      if (e.count !== 20 || e.unitId !== 'shockTrooper') {
        fail(`${g.name} no longer delivers 20 shock troopers`);
      }
      if (e.cohort !== true) fail(`${g.name} is not routed through the march scheduler`);
    }

    const world = build();
    const { h, beats, step } = rig(world);
    h.request(0, 20, 'DONOR');
    step(4);
    const span = beats.length > 1 ? beats.at(-1).at - beats[0].at : 0;
    console.log(`  ${beats.length} ranks of ${beats.map((b) => b.landed).join('/')}, `
      + `first at ${beats[0]?.at}s, last at ${beats.at(-1)?.at}s`);
    console.log(`  release spans ${(LEAD_IN + span).toFixed(2)}s from the gift landing`);
    if (beats.length === 4 && beats.every((b) => b.landed === RANK_SIZE)) {
      pass('four ranks of five');
    } else fail(`expected four ranks of ${RANK_SIZE}`);
    if (LEAD_IN + span >= 2.5 && LEAD_IN + span <= 3.6) {
      pass('still about three seconds end to end');
    } else fail(`the release now spans ${(LEAD_IN + span).toFixed(2)}s`);
    if (Math.abs(RANK_INTERVAL - 0.75) < 0.001) pass('beats are 0.75s apart');
    else fail(`beat interval is ${RANK_INTERVAL}s`);
  }

  // --- 2 & 3: the count is a promise ----------------------------------------

  console.log('\nthe counter never lies');
  {
    const world = build();
    const { h, step } = rig(world);
    h.request(0, 20, 'DONOR');

    const before = h.reportFor(0);
    console.log(`  the instant it is requested: ${before.deployed} / ${before.target}`);
    if (before.deployed === 0) pass('queued bodies are not pre-counted as deployed');
    else fail(`${before.deployed} counted before anything landed`);

    const seen = [];
    for (let i = 0; i < 5; i++) { step(RANK_INTERVAL); seen.push(h.reportFor(0)?.deployed); }
    console.log(`  ticks: ${seen.join(' -> ')}`);
    if (seen.join(',') === '5,10,15,20,20') pass('it ticks 5 -> 10 -> 15 -> 20 with the ranks');
    else fail(`the count ran ${seen.join(' -> ')}`);

    /*
     * Kill bodies and confirm the count does not move.
     *
     * The rig places no real units — it is testing the ledger, not the drop zone
     * — so this kills whatever is on the field. That is the point: the counter
     * must be independent of who is alive, whoever they are.
     */
    let killed = 0;
    for (const u of world.unitsOf(0)) {
      if (killed >= 8) break;
      if (u.alive && u.def.id === 'rifleman') { u.alive = false; killed++; }
    }
    step(0.1);
    const after = h.reportFor(0);
    console.log(`  after killing ${killed}: still reports ${after.deployed} / ${after.target}`);
    if (after.deployed === 20) pass('losses do not decrement it');
    else fail(`the count fell to ${after.deployed} when bodies died`);
    if (after.complete) pass('and it reads as complete');
    else fail('a finished march does not report complete');
  }

  // --- 4: a repeat merges ---------------------------------------------------

  console.log('\na second gift joins the march');
  {
    const world = build();
    const { h, beats, opens, step } = rig(world);
    h.request(0, 20, 'FIRST');
    step(RANK_INTERVAL * 1.5);
    const mid = h.reportFor(0);

    const opened = h.request(0, 20, 'SECOND');
    const merged = h.reportFor(0);
    console.log(`  mid-march ${mid.deployed} / ${mid.target}, `
      + `after a second gift ${merged.deployed} / ${merged.target}`);
    if (merged.target === 40 && merged.deployed === mid.deployed) {
      pass('the total grows honestly and nothing is retroactively credited');
    } else fail(`the merge produced ${merged.deployed} / ${merged.target}`);
    if (!opened && opens.filter((o) => !o.merged).length === 1) {
      pass('the camera cut fires once, not again on the merge');
    } else fail('a merge re-opened the march');
    if (merged.donor === 'SECOND' && merged.gifts === 2) {
      pass('newest donor credited, contributor count kept');
    } else fail(`credit reads ${merged.donor} / ${merged.gifts} gifts`);

    // The cadence must not have restarted: beats stay on the original grid.
    const beforeCount = beats.length;
    // Forty bodies is eight ranks. Stepping six intervals measured seven of them
    // and called a working merge a lost body count.
    step(RANK_INTERVAL * 9);
    const gaps = [];
    for (let i = 1; i < beats.length; i++) gaps.push(+(beats[i].at - beats[i - 1].at).toFixed(2));
    console.log(`  beat gaps across the merge: ${gaps.join(', ')}`);
    if (gaps.every((g) => Math.abs(g - RANK_INTERVAL) < 0.05)) {
      pass('the drum never stutters — every gap is one interval');
    } else fail(`the cadence broke: ${gaps.join(', ')}`);
    if (beats.length > beforeCount) pass('and it keeps landing ranks past the first gift');
    else fail('the merged bodies never arrived');
    const end = h.reportFor(0);
    if (end.deployed === 40) pass(`all ${end.deployed} landed`);
    else fail(`only ${end.deployed} of 40 landed`);
  }

  // --- 5: nowhere to land ---------------------------------------------------

  console.log('\nnowhere to put them');
  {
    const world = build();
    let allow = false;
    const { h, step } = rig(world, () => (allow ? { gx: 20, gy: 20 } : null));
    h.request(0, 20, 'DONOR');
    step(RANK_INTERVAL * 4);

    const stuck = h.reportFor(0);
    console.log(`  after four refused ranks: ${stuck.deployed} / ${stuck.target}, `
      + `holding=${stuck.holding}`);
    if (stuck.deployed === 0 && stuck.target === 20) {
      pass('nothing was counted and nothing was quietly dropped');
    } else fail(`a refused march reported ${stuck.deployed} / ${stuck.target}`);
    if (stuck.holding) pass('and it says so rather than looking finished');
    else fail('a stuck march does not report holding');

    allow = true;
    step(RANK_INTERVAL * 5);
    const freed = h.reportFor(0);
    console.log(`  once ground is available: ${freed.deployed} / ${freed.target}`);
    if (freed.deployed === 20) pass('the bodies still owed are released the moment they can be');
    else fail(`only ${freed.deployed} arrived after the drop zone cleared`);
  }

  // --- 6: it reaches a watching page ----------------------------------------

  console.log('\nand the broadcast can see it');
  {
    const world = build();
    const { h, step } = rig(world);
    h.request(1, 20, 'WATCHER');
    step(RANK_INTERVAL * 2);

    // Exactly what the world server puts on the wire.
    const wire = JSON.parse(JSON.stringify(h.reportFor(1)));
    console.log(`  on the wire: ${JSON.stringify(wire)}`);
    const keys = ['id', 'deployed', 'target', 'donor', 'gifts', 'holding', 'complete'];
    if (keys.every((k) => k in wire)) pass('every field the banner needs survives the trip');
    else fail(`the snapshot is missing ${keys.filter((k) => !(k in wire)).join(', ')}`);
    if (wire.deployed === 10 && wire.target === 20) pass('and the numbers arrive intact');
    else fail(`the replicated count reads ${wire.deployed} / ${wire.target}`);
  }

  console.log(problems === 0
    ? '\nsame twenty bodies, arriving on a beat, counted honestly'
    : `\n${problems} PROBLEMS`);
} finally {
  await server.close();
}
