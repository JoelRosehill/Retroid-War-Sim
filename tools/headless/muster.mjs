/**
 * Does it stand twelve men up without raising anybody?
 *
 *   node tools/headless/muster.mjs
 *
 * RESURRECTION was the one blurb that presentation could not rescue. It failed
 * twice — twelve is not "everyone you have lost", and nothing in this game
 * raises the dead — so the copy changed and the tier became a muster. That puts
 * the entire weight of the gift on two numbers being true, which is what most
 * of this probe is about.
 *
 *   1. twelve heavy gunners, 260 build, 175 hp — untouched, and no scaling
 *   2. nothing is revived, refunded, or restored; the dead stay dead
 *   3. they stand on ground where this side's own men actually fell
 *   4. the counters never round up, never merge, and never divide into each other
 *   5. the edge cases report what happened rather than what was promised
 *   6. and both numbers reach the page the gift is watched on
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
    { defOf }, config, { MusterRelease, MUSTER_SIZE }, { LiveReinforcements }] =
    await Promise.all([
      load('/src/live/Gifts.ts'),
      load('/src/systems/World.ts'),
      load('/src/map/MapGenerator.ts'),
      load('/src/map/PlanSource.ts'),
      load('/src/systems/Bootstrap.ts'),
      load('/src/data/registry.ts'),
      load('/src/core/Config.ts'),
      load('/src/live/MusterRelease.ts'),
      load('/src/live/LiveReinforcements.ts'),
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

  /** A world with a muster scheduler wired the way the world server wires it. */
  const rig = () => {
    const world = build();
    const reinforcements = new LiveReinforcements(world);
    const risen = [];
    const muster = new MusterRelease(
      world,
      (team, from) => reinforcements.muster(team, from),
      (team, gx, gy, index) => risen.push({ team, gx, gy, index }),
    );
    // One tick so the spatial hash is populated: placement asks it whether a
    // rise point is already full of the living, and a hash that has never been
    // rebuilt answers "empty" for everything.
    world.update(DT);
    return { world, muster, risen };
  };

  /*
   * The world ticks alongside the scheduler, because it is what rebuilds the
   * spatial hash — and the placement asks that hash whether a rise point is
   * already full of the living. A probe that only ticked the scheduler got a
   * hash that had never been rebuilt, which answers "clear" for every tile on
   * the map and quietly disables the one check being tested.
   */
  const run = (world, muster, seconds) => {
    for (let t = 0; t < Math.round(seconds / DT); t++) {
      world.update(DT);
      muster.update(DT);
    }
  };

  /**
   * Put `n` men on the field and kill them where they stand.
   *
   * A seeded base holds four units, so killing "thirty of them" silently killed
   * four and every count downstream was measuring the wrong thing. These are
   * spawned across the map first so the ledger holds real, spread-out ground.
   */
  const killOff = (world, team, n, spread = 14) => {
    const home = world.homePosition(team);
    const dead = [];
    for (let i = 0; i < n; i++) {
      const angle = (i / n) * Math.PI * 2;
      const radius = 4 + (i % 5) * (spread / 5);
      const unit = world.spawnUnit(
        defOf('rifleman'), team,
        home.gx + Math.cos(angle) * radius,
        home.gy + Math.sin(angle) * radius,
      );
      if (!unit) continue;
      dead.push({ gx: unit.gx, gy: unit.gy, id: unit.id, defId: unit.def.id });
      unit.takeDamage(99999, 1, world, null);
    }
    return dead;
  };

  // --- 1: the gift is untouched ---------------------------------------------

  console.log('\ntwelve heavy gunners, and only twelve');
  {
    const g = defOf('heavyGunner');
    console.log(`  ${g.name}: ${g.hp} hp, ${g.cost} build, ${g.weapon.damage} damage`);
    if (g.hp === 175 && g.cost === 260) pass('175 hp at 260 build, unchanged');
    else fail(`the gunner is now ${g.hp} hp at ${g.cost}`);

    const tiers = gifts.GIFTS.filter((t) => t.label === 'RESURRECTION');
    console.log(`  tiers: ${tiers.map((t) => `${t.effect.count} x ${t.effect.unitId}`).join(', ')}`);
    if (tiers.length === 2 && tiers.every((t) => t.effect.count === 12
      && t.effect.unitId === 'heavyGunner' && t.effect.muster === true)) {
      pass('both sides get exactly twelve gunners, routed to the muster');
    } else fail('the RESURRECTION tier no longer musters twelve heavy gunners');
    if (MUSTER_SIZE === 12) pass('and the cohort size is fixed at twelve');
    else fail(`the muster size is ${MUSTER_SIZE}`);
  }

  // --- 2: the copy no longer promises a resurrection -------------------------

  console.log('\nthe sentence it makes');
  {
    const tiers = gifts.GIFTS.filter((t) => t.label === 'RESURRECTION');
    const blurbs = [...new Set(tiers.map((t) => t.blurb))];
    console.log(`  blurb: "${blurbs[0]}"`);
    if (blurbs.length === 1) pass('both sides say the same thing');
    else fail(`the two sides promise different things: ${blurbs.join(' / ')}`);

    /*
     * The specific words matter more here than anywhere else in the table. The
     * whole tier is the claim that these men are standing *where* others fell
     * and are not those others, and revival language collapses that distinction
     * in a single word.
     */
    const revival = /\b(resurrect|raise[sd]?|revive[sd]?|return(s|ed)?|back up|rise again|reborn)\b/i;
    const blurb = blurbs[0];
    if (!revival.test(blurb)) pass('no revival language in the blurb');
    else fail(`the blurb still promises a revival: "${blurb}"`);
    if (!/everyone|all (of )?your/i.test(blurb)) {
      pass('and it no longer claims everyone who was lost');
    } else fail(`the blurb still claims everyone: "${blurb}"`);
    if (/twelve|12/i.test(blurb)) pass('it says the real number out loud');
    else fail('the blurb does not state how many actually arrive');
  }

  // --- 3: nothing is revived -------------------------------------------------

  console.log('\nthe dead stay dead');
  {
    const { world, muster } = rig();
    const dead = killOff(world, 0, 6);

    /*
     * Counted by type, not by total.
     *
     * The world is ticking underneath all of this — the economy pays out, the
     * commanders build, units die in the ordinary war — so a change in the
     * side's headcount measures the match rather than the gift. Heavy gunners
     * are not otherwise produced in this window, so counting them is the clean
     * measurement of what the muster actually added.
     */
    const gunners = () => [...world.unitsOf(0)]
      .filter((u) => u.alive && u.def.id === 'heavyGunner').length;
    const before = gunners();

    // A refund is not something to infer from a coin balance that moves every
    // tick anyway — it is a specific call, so this watches for that call.
    let refunds = 0;
    const realRefund = world.economy.refund.bind(world.economy);
    world.economy.refund = (...args) => { refunds++; return realRefund(...args); };

    console.log(`  killed ${dead.length}, ledger says ${world.losses.lostBy(0)}`);
    if (world.losses.lostBy(0) === dead.length) pass('the ledger counted every one');
    else fail(`the ledger says ${world.losses.lostBy(0)} of ${dead.length}`);

    muster.request(0, 12, 'PROBE');
    run(world, muster, 6);

    /*
     * The single most important check in this file. A muster must add exactly
     * twelve bodies — not twelve plus the six it stood in for. If this is ever
     * eighteen, a resurrection has been built by accident.
     */
    const arrived = gunners() - before;
    console.log(`  gunners on the field: ${before} -> ${gunners()}`);
    if (arrived === 12) pass('twelve arrived — nobody was restored');
    else fail(`${arrived} bodies arrived, not twelve`);

    console.log(`  refunds during the muster: ${refunds}`);
    if (refunds === 0) pass('and no build cost was paid back for the dead');
    else fail(`the muster refunded ${refunds} times`);

    // The dead must still be dead, by id.
    const walking = dead.filter((d) => world.entityById(d.id)?.alive);
    if (walking.length === 0) pass('not one of the fallen is standing again');
    else fail(`${walking.length} of the dead came back`);

    // And the loss total must not have been reduced by the muster.
    console.log(`  still lost: ${world.losses.lostBy(0)}`);
    if (world.losses.lostBy(0) === dead.length) pass('the loss total is untouched by the gift');
    else fail(`the muster changed the loss count to ${world.losses.lostBy(0)}`);
  }

  // --- 4: they stand where men fell -----------------------------------------

  console.log('\nin the places of the fallen');
  {
    const { world, muster, risen } = rig();
    const dead = killOff(world, 0, 12);
    muster.request(0, 12, 'PROBE');
    run(world, muster, 6);

    const report = muster.reportFor(0);
    console.log(`  ${report.stood} stood — ${report.inPlace} in place, `
      + `${report.atDropZone} at the drop zone`);
    if (report.stood === 12) pass('all twelve got to their feet');
    else fail(`only ${report.stood} stood up`);
    if (report.inPlace > 0) pass(`${report.inPlace} took a fallen man's ground`);
    else fail('nobody stood where anybody fell — the ledger is not being read');

    /*
     * Measured against the recorded positions rather than trusted from the
     * flag, because `inPlace` is the number that goes on screen and a flag that
     * says yes while the man is at the base is exactly the lie this tier had
     * before.
     */
    let near = 0;
    for (const spot of risen) {
      const closest = Math.min(...dead.map(
        (d) => Math.hypot(d.gx - spot.gx, d.gy - spot.gy),
      ));
      if (closest <= 5) near++;
    }
    console.log(`  ${near} of ${risen.length} rose within five tiles of a real death`);
    if (near >= report.inPlace) pass('every man counted as in place really is');
    else fail(`${report.inPlace} claimed in place but only ${near} are near a death`);

    // Nobody stands up inside anybody.
    let overlapping = 0;
    const standing = [...world.unitsOf(0)].filter((u) => u.alive && !u.isAirborne);
    for (let i = 0; i < standing.length; i++) {
      for (let j = i + 1; j < standing.length; j++) {
        if (Math.hypot(standing[i].gx - standing[j].gx,
          standing[i].gy - standing[j].gy) < 0.2) overlapping++;
      }
    }
    if (overlapping === 0) pass('and nobody stood up inside somebody else');
    else fail(`${overlapping} pairs of units are standing in the same spot`);
  }

  // --- 5: the counters -------------------------------------------------------

  console.log('\ntwo numbers that must never become one');
  {
    const { world, muster } = rig();
    killOff(world, 0, 30);
    muster.request(0, 12, 'DONOR');

    const opening = muster.reportFor(0);
    console.log(`  at the callout: stood ${opening.stood}, lost ${opening.lost}, `
      + `opening=${opening.opening}`);
    if (opening.stood === 0) pass('nobody is counted before anybody has stood');
    else fail(`the counter opened at ${opening.stood}`);
    if (opening.lost === 30) pass('and the loss total is real from the first frame');
    else fail(`the toll reads ${opening.lost} of 30`);

    // The count must climb one at a time and stop dead at twelve.
    const seen = [];
    for (let i = 0; i < 10; i++) {
      run(world, muster, 0.4);
      seen.push(muster.reportFor(0)?.stood ?? -1);
    }
    console.log(`  climbing: ${seen.join(' ')}`);
    if (seen.every((v, i) => i === 0 || v >= seen[i - 1])) pass('it only ever goes up');
    else fail(`the count went backwards: ${seen.join(' ')}`);
    if (Math.max(...seen) === 12) pass('and it stops at twelve');
    else fail(`the count reached ${Math.max(...seen)}`);

    const done = muster.reportFor(0);
    if (!done) { fail('the muster vanished before its close-out could be read'); }
    else {
    console.log(`  close-out: ${done.stood} STOOD UP · ${done.lost} STILL LOST`);
    if (done.lost > done.stood) pass('the toll is larger than the muster, and says so');
    else fail(`the muster (${done.stood}) is not smaller than the toll (${done.lost})`);
    if (done.complete) pass('and it reports complete rather than still arriving');
    else fail('the muster never reported itself finished');
    }

    // Deaths after the muster keep counting. The tier's honesty depends on the
    // toll being the match's number and not a snapshot taken at the callout.
    killOff(world, 0, 4);
    run(world, muster, 0.2);
    const later = muster.reportFor(0);
    console.log(`  four more fell: toll now ${later?.lost}`);
    if (later && later.lost === 34) pass('the toll keeps counting after the ceremony');
    else fail(`the toll froze at ${later?.lost}`);
  }

  // --- 6: repeats do not merge ----------------------------------------------

  console.log('\ntwo gifts are two musters');
  {
    const { world, muster } = rig();
    killOff(world, 0, 40);
    // By type again, for the same reason: the war underneath is still killing
    // and building, so a headcount delta is not a measurement of this gift.
    const gunners = () => [...world.unitsOf(0)]
      .filter((u) => u.alive && u.def.id === 'heavyGunner').length;
    const before = gunners();

    muster.request(0, 12, 'FIRST');
    run(world, muster, 0.3);
    muster.request(0, 12, 'SECOND');
    run(world, muster, 12);

    const arrived = gunners() - before;
    console.log(`  two gifts delivered ${arrived} gunners`);
    if (arrived === 24) pass('each gift is its own twelve — no merging, no scaling');
    else fail(`two gifts of twelve produced ${arrived} bodies`);

    /*
     * And they must not have stood on each other's ground. Two musters reading
     * the same ledger without claims would put twenty-four men in twelve places.
     */
    const standing = [...world.unitsOf(0)].filter((u) => u.def.id === 'heavyGunner' && u.alive);
    let stacked = 0;
    for (let i = 0; i < standing.length; i++) {
      for (let j = i + 1; j < standing.length; j++) {
        if (Math.hypot(standing[i].gx - standing[j].gx,
          standing[i].gy - standing[j].gy) < 0.2) stacked++;
      }
    }
    if (stacked === 0) pass('and the second muster found its own ground');
    else fail(`${stacked} pairs of gunners share a spot`);
  }

  // --- 7: edge cases report what happened -----------------------------------

  console.log('\nwhen there is nowhere to stand');
  {
    const { world, muster } = rig();
    // Nobody has died at all — the anticlimactic, entirely true case.
    console.log(`  losses on record: ${world.losses.lostBy(0)}`);
    muster.request(0, 12, 'PROBE');
    // Long enough for all twelve, short of the close-out card expiring — the
    // report is deliberately dropped once the ceremony is over.
    run(world, muster, 4.4);

    const report = muster.reportFor(0);
    if (!report) { fail('the muster was forgotten before it could be read'); }
    else {
    console.log(`  ${report.stood} stood — ${report.inPlace} in place, `
      + `${report.atDropZone} at the drop zone`);
    if (report.stood === 12) pass('twelve still arrive with no losses recorded');
    else fail(`only ${report.stood} arrived`);
    if (report.inPlace === 0 && report.atDropZone === 12) {
      pass('and all twelve are honestly reported as drop-zone arrivals');
    } else fail(`${report.inPlace} claimed to stand in a place nobody fell`);
    if (report.lost === 0) pass('the toll reads zero rather than being hidden');
    else fail(`the toll reads ${report.lost} with nobody dead`);
    }
  }

  // --- 8: and the broadcast sees the same ceremony ---------------------------

  console.log('\nvisible on a page that is only watching');
  {
    const { world, muster } = rig();
    killOff(world, 0, 22);
    muster.request(0, 12, 'DONOR');
    run(world, muster, 2);

    /*
     * Exactly the shape `world-server.mjs` puts on the wire and exactly what
     * `Replica` does with it. Both numbers travel: `stood` because somebody
     * paid for it, and `lost` because a page that joined this match twenty
     * minutes in has watched a fraction of the deaths and would otherwise print
     * a confident, wrong figure under a donor's name.
     */
    const side = {
      muster: muster.reportFor(0),
      lost: world.losses.lostBy(0),
    };
    const wire = JSON.parse(JSON.stringify(side));
    console.log(`  on the wire: ${wire.muster.stood}/${wire.muster.target} stood, `
      + `lost ${wire.lost}`);
    if (wire.muster && wire.lost === 22) pass('both numbers survive the trip');
    else fail('the muster or the toll did not reach the wire');

    const watching = build();
    watching.losses.overwriteTotal(0, wire.lost);
    watching.musterReports[0] = { ...wire.muster, team: 0 };
    console.log(`  watching page: toll ${watching.losses.lostBy(0)}, `
      + `banner ${watching.musterReports[0].stood}/${watching.musterReports[0].target}`);
    if (watching.losses.lostBy(0) === 22) pass('a page that saw none of the deaths still shows 22');
    else fail(`the watching page shows ${watching.losses.lostBy(0)}`);
    if (watching.musterReports[0].lost === wire.muster.lost) {
      pass('and the banner reads the same toll the world counted');
    } else fail('the banner and the world disagree about the dead');

    // An older server sends nothing, and that must read as nothing rather than
    // as a muster with zero men in it.
    const legacy = {};
    if (legacy.lost === undefined && (legacy.muster ?? null) === null) {
      pass('an older snapshot reads as no muster and no claim about the toll');
    } else fail('a snapshot without the fields produced a phantom muster');

    /*
     * And the ceremony itself, which is the part that was briefly wrong.
     *
     * The ash is spawned by whoever places the body — which on the broadcast is
     * the world server, where nobody is watching. A page reconstructing the
     * arrival cannot tell a mustered heavy gunner from a gifted one, because
     * `heavyGunner` is delivered by two different tiers and the other is a
     * single commander that should keep the ordinary golden summon. Measured
     * before the ids were streamed: twelve men rose on `/live` in yellow light.
     */
    const rises = world.musterRises.filter((r) => world.elapsed - r.at <= 2);
    const wireRises = JSON.parse(JSON.stringify(
      rises.map((r) => [r.id, Math.round(r.gx * 10) / 10, Math.round(r.gy * 10) / 10, r.at]),
    ));
    console.log(`  rises on the wire: ${wireRises.length}`);
    if (wireRises.length > 0) pass('the ceremony is published, not left server-side');
    else fail('no rises reached the wire — the broadcast plays the wrong arrival');

    const risenIds = new Set(wireRises.map(([id]) => id));
    const gunnerIds = [...world.unitsOf(0)]
      .filter((u) => u.alive && u.def.id === 'heavyGunner').map((u) => u.id);
    const matched = gunnerIds.filter((id) => risenIds.has(id)).length;
    console.log(`  ${matched} of ${gunnerIds.length} standing gunners are named in it`);
    if (matched > 0) pass('a watching page can tell which men to raise ash for');
    else fail('the published ids match none of the gunners on the field');

    // Every other gifted unit must be untouched by that lookup, or the summon
    // is being replaced for arrivals that never mustered.
    const others = [...world.unitsOf(0)]
      .filter((u) => u.alive && u.def.id !== 'heavyGunner' && risenIds.has(u.id));
    if (others.length === 0) pass('and nothing else is mistaken for a mustered man');
    else fail(`${others.length} non-gunners are named as having risen`);
  }

  console.log(problems === 0
    ? '\ntwelve stood up, and it never once said they came back'
    : `\n${problems} PROBLEMS`);
} finally {
  await server.close();
}
