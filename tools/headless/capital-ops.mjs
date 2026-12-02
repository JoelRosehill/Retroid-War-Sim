/**
 * Proof of life: is the capital ship actually doing anything?
 *
 *   node tools/headless/capital-ops.mjs
 *   node tools/headless/capital-ops.mjs --seed 88 --minutes 3
 *
 * The combat patch's central complaint is that a ship which animates beautifully
 * and never touches the simulation is worse than no ship, because it looks
 * finished. "It works" is not a report — so this plays a real three-minute match
 * with two AI agents and enemy units present, drops a capital ship into it, and
 * counts every action it takes.
 *
 * Every minimum below comes from the brief. A zero means that system is not
 * wired up, which is exactly the failure this exists to catch:
 *
 *   prime beam sweeps      >= 7      beam trenches == sweeps
 *   missile volleys        >= 18     fighter wings >= 5
 *   troop pods             >= 5      plasma troopers landed >= 20
 *   tractor lifts          >= 3      abduction-conversions == 0
 *   point-defence shots    >  0      state transitions >= 2
 *   damage dealt           >  0      seconds with no action == 0
 *
 * The last one is measured as the longest gap between visible actions across the
 * whole match, not sampled — see `CapitalOps.act`.
 */
import { createServer } from 'vite';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { installDomStub } from './dom-stub.js';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
globalThis.localStorage ??= {
  getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {},
};
installDomStub();

const args = new Map();
for (let i = 2; i < process.argv.length; i += 2) {
  args.set(process.argv[i].replace(/^--/, ''), process.argv[i + 1]);
}
const SEED = Number(args.get('seed') ?? 4471);
const MINUTES = Number(args.get('minutes') ?? 3);
/**
 * Minutes of war played before the ship arrives.
 *
 * Not padding: the brief asks for a match "with the mothership active and enemy
 * units present", and at four seconds a match has neither army built. The first
 * run of this probe dropped the ship in at T+4s and it annihilated an eleven-man
 * opening force inside a minute — after which every remaining system reported
 * zero, not because it was broken but because there was nothing left to shoot
 * at. Eight minutes is when both sides have a real army, which is also when
 * somebody actually spends ten thousand coins.
 */
const WARM_UP = Number(args.get('warmup') ?? 8);
/**
 * Keep an enemy on the field for the ship to fight, or let the war end.
 *
 * On by default, and the reason is the first finding of this probe rather than a
 * convenience: given to the losing side of a real 74-v-45 match, the ship and
 * what it lands wipe the other army out inside ninety seconds. After that every
 * remaining counter freezes — not because a system is broken, but because there
 * is nothing left to shoot at, and a report full of zeroes would say the wrong
 * thing about why.
 *
 * So the enemy is topped back up to the size it arrived at, one unit at a time,
 * at their own headquarters. Nothing else is touched: their AI still commands
 * them, they still walk to the front, and the ship still has to find and kill
 * them. It is a firing range with a war attached, and it is the only way to
 * measure a three-minute rate for a weapon that ends the match in ninety
 * seconds. Run with `--sustain 0` to see the unsustained match instead.
 */
const SUSTAIN = args.get('sustain') !== '0';
/** What the enemy is topped up with, so every system has something to work on. */
const SUSTAIN_MIX = [
  ['rifleman', 26], ['heavyGunner', 8], ['lightTank', 4], ['attackHelicopter', 2],
];

const server = await createServer({
  root,
  logLevel: 'error',
  server: { middlewareMode: true, hmr: false },
  resolve: { alias: { 'pixi.js': resolve(here, 'pixi-stub.js') } },
  plugins: [{
    name: 'headless-stubs',
    enforce: 'pre',
    resolveId: (id) => (/(^|[\\/])render[\\/]SpriteLibrary(\.ts)?$/.test(id)
      ? resolve(here, 'sprites-stub.js') : null),
  }],
});
const load = (p) => server.ssrLoadModule(p);

let problems = 0;
const fail = (line) => { problems++; console.log(`  FAIL  ${line}`); };
const pass = (line) => console.log(`  ok    ${line}`);
const need = (label, actual, min, strict = false) => {
  const good = strict ? actual > min : actual >= min;
  const bar = strict ? `> ${min}` : `>= ${min}`;
  (good ? pass : fail)(`${label.padEnd(30)} ${String(actual).padStart(7)}   (${bar})`);
};

try {
  const [{ World }, { AIController }, { PROFILES }, { generateMap },
    { resolveMapPlan }, { seedBases, seedOutposts }, config, ops] =
    await Promise.all([
      load('/src/systems/World.ts'),
      load('/src/ai/AIController.ts'),
      load('/src/ai/Profiles.ts'),
      load('/src/map/MapGenerator.ts'),
      load('/src/map/PlanSource.ts'),
      load('/src/systems/Bootstrap.ts'),
      load('/src/core/Config.ts'),
      load('/src/systems/CapitalOps.ts'),
    ]);
  const { tryDefOf } = await load('/src/data/registry.ts');
  const { SpriteLibrary } = await load('/src/render/SpriteLibrary.ts');
  const { TerrainRenderer } = await load('/src/render/TerrainRenderer.ts');
  const sprites = await SpriteLibrary.bake(0, () => {});
  const DT = config.SIM_DT ?? 1 / 30;

  const plan = resolveMapPlan(SEED);
  const map = generateMap({ size: 96, seed: SEED, plan: plan.plan, source: plan.source });
  const terrain = new TerrainRenderer(map, sprites);
  const world = new World(map, sprites, terrain, SEED);
  const flip = ((SEED >>> 3) & 1) === 1;
  const profiles = flip ? [PROFILES[1], PROFILES[0]] : [PROFILES[0], PROFILES[1]];
  const agents = [
    new AIController(world, 0, profiles[0], SEED + 11),
    new AIController(world, 1, profiles[1], SEED + 29),
  ];
  seedBases(world);
  seedOutposts(world);
  world.analyseTerrain();

  // Play the war up to the point where a gift like this would land in it.
  const warmTicks = Math.round((WARM_UP * 60) / DT);
  for (let tick = 0; tick < warmTicks; tick++) {
    agents[0].update(DT);
    agents[1].update(DT);
    world.update(DT);
  }
  const openedWith = [world.unitCount(0), world.unitCount(1)];
  const startedAt = world.elapsed;

  /*
   * The ship goes to whichever side is losing.
   *
   * Not a thumb on the scale, it is what actually happens: an audience spends
   * ten thousand coins on the side it is worried about. It also keeps the match
   * contested long enough for every system to be exercised. Handed to the side
   * already ahead, the first run of this probe watched a 74-v-45 war become
   * 74-v-0 inside two minutes, after which the tractor beam had no vehicles left
   * to lift and the batteries had nothing in range. Those zeroes would have been
   * a report about the map being empty, not about the ship.
   */
  const patron = world.unitCount(0) <= world.unitCount(1) ? 0 : 1;

  let ship = null;
  /** Every distinct state the machine has been in, in order. */
  const states = [];
  /** Sampled once a second after the first wing launched. */
  let wingLaunched = false;
  const fighterCensus = [];
  let emptySky = 0;
  let longestEmptySky = 0;
  let unanswered = 0;
  let longestUnanswered = 0;
  let lastPdShots = 0;
  let deadAt = null;
  const calls = [];
  const eventKinds = new Map();
  let lastEventCount = 0;

  const TICKS = Math.round((MINUTES * 60) / DT);
  let nextSample = 0;

  for (let tick = 0; tick < TICKS; tick++) {
    const now = tick * DT;
    if (!ship) {
      ship = world.spawnCapitalShip(patron, 'PROOF OF LIFE');
      if (!ship) throw new Error('the world refused to spawn a capital ship');
    }
    agents[0].update(DT);
    agents[1].update(DT);
    world.update(DT);

    if (!ship) continue;
    if (!ship.alive && deadAt === null) deadAt = now;

    const state = ship.ops.state;
    if (states[states.length - 1] !== state) states.push(state);
    if (ship.ops.tally.wings > 0) wingLaunched = true;

    // New calls and events, drained by identity rather than re-read.
    for (const call of world.capitalCalls) {
      if (!calls.some((c) => c.seq === call.seq)) calls.push(call);
    }
    for (let i = lastEventCount; i < world.capitalEvents.length; i++) {
      const kind = world.capitalEvents[i].kind;
      eventKinds.set(kind, (eventKinds.get(kind) ?? 0) + 1);
    }
    lastEventCount = world.capitalEvents.length;

    /*
     * Both of these are measured every tick and reported as the longest
     * *continuous* stretch, not sampled once a second.
     *
     * Sampling at 1Hz reported "1s with no fighter alive" for a gap that was
     * two frames long, which is a measurement artefact dressed up as a finding.
     * A stretch is the honest unit: it is how long the sky was actually empty.
     */
    if (wingLaunched && ship.alive) {
      let up = 0;
      for (const unit of world.unitsOf(patron)) {
        if (unit.alive && unit.def.id === 'alienFighter') up++;
      }
      emptySky = up === 0 ? emptySky + DT : 0;
      longestEmptySky = Math.max(longestEmptySky, emptySky);
    }
    let airInRange = false;
    world.unitHash.query(ship.gx, ship.gy, ops.PD_RANGE, (u) => {
      if (u.alive && u.team !== patron && u.isAirborne) airInRange = true;
    });
    /*
     * Only while the batteries are actually crewed.
     *
     * TRANSLATE_IN and DISABLED are states in which the ship deliberately fires
     * nothing — systems are still coming online, or an EMP has taken them out —
     * and counting those against point defence would be measuring the two
     * features that are working.
     */
    const manned = ship.ops.state !== 'translate-in' && ship.ops.state !== 'disabled';
    if (!manned || !airInRange || ship.ops.tally.pdShots !== lastPdShots) unanswered = 0;
    else unanswered += DT;
    longestUnanswered = Math.max(longestUnanswered, unanswered);
    lastPdShots = ship.ops.tally.pdShots;

    if (now < nextSample) continue;
    nextSample = now + 1;

    if (SUSTAIN) {
      const foe = 1 - patron;
      const home = world.homePosition(foe);
      for (const [id, want] of SUSTAIN_MIX) {
        const def = tryDefOf(id);
        if (!def) continue;
        let have = 0;
        for (const unit of world.unitsOf(foe)) if (unit.alive && unit.def.id === id) have++;
        // One a second at most, so the top-up never reads as a wave.
        if (have < want) {
          world.spawnUnit(def, foe, home.gx + (have % 5) - 2, home.gy + ((have / 5) | 0) - 2);
        }
      }
    }
    if (Math.round(now) % 30 === 0) {
      const t = ship.ops.tally;
      console.log(`  T+${String(now.toFixed(0)).padStart(3)}s  enemy ${String(world.unitCount(1 - patron)).padStart(3)}`
        + `  ${ship.ops.state.padEnd(12)} beam ${ship.ops.beamPhase.padEnd(8)}`
        + ` sweeps ${t.beamSweeps}  volleys ${t.volleys}  wings ${t.wings}`
        + `  pods ${t.pods}  lifts ${t.lifts}  pd ${t.pdShots}`);
    }

    let onTheBoard = 0;
    for (const unit of world.unitsOf(patron)) {
      if (unit.alive && unit.def.id === 'alienFighter') onTheBoard++;
    }
    fighterCensus.push(onTheBoard);
  }

  const t = ship.ops.tally;
  const minutes = MINUTES.toFixed(0);

  console.log(`
${minutes} minutes of war with a capital ship in it, seed ${SEED}`);
  console.log(`  it arrived at T+${(startedAt / 60).toFixed(0)}min, into`
    + ` ${openedWith[0]} v ${openedWith[1]} units, and went to ${['ALPHA', 'BRAVO'][patron]}`);
  console.log(`  survived: ${deadAt === null ? 'yes' : `no, shot down at T+${deadAt.toFixed(1)}s`}`);
  console.log(`  states seen: ${states.join(' -> ')}`);
  console.log(`  escalation reached: ${ship.escalation} / 4`);
  console.log(`  enemy: ${SUSTAIN ? 'topped back up each second (see --sustain)' : 'left to be annihilated'}`);
  console.log(`  enemy army at the end: ${world.unitCount(1 - patron)} units\n`);

  console.log('the numbers');
  need('prime beam sweeps', t.beamSweeps, 7);
  need('beam trenches created', t.trenches, 7);
  need('missile volleys fired', t.volleys, 18);
  need('fighter wings launched', t.wings, 5);
  need('troop pods dropped', t.pods, 5);
  need('plasma troopers landed', t.troopers, 20);
  need('tractor beam lifts', t.lifts, 3);
  /*
   * Nothing is converted any more, and that is the assertion.
   *
   * The tractor used to take a soldier every third use, count him dead and send
   * one of theirs back down in a pod. Holding a living unit is the UFO's
   * identity at 1,999 coins, and a 10,000-coin ship doing a lesser version of it
   * in passing made both gifts smaller — so the capital ship lifts and slams
   * machines, and nothing else. See `CapitalOps.tractor` and `Saucer`.
   */
  if (t.conversions === 0) {
    console.log('  ok    nothing is converted: the beam lifts and slams only');
  } else {
    fail(`the capital ship converted ${t.conversions} units`);
  }
  need('point-defence shots fired', t.pdShots, 0, true);
  need('state transitions', t.transitions, 2);
  need('damage dealt to the enemy', Math.round(t.damageDealt), 0, true);

  console.log('\nthe assertions');
  if (t.trenches === t.beamSweeps) {
    pass(`beamTrenches.length === primeBeamSweeps  (${t.trenches})`);
  } else {
    fail(`beamTrenches ${t.trenches} !== primeBeamSweeps ${t.beamSweeps}`);
  }
  if (ship.ops.state) pass(`ship.state !== null  (${ship.ops.state})`);
  else fail('ship.state was null');
  if (t.longestGap < 3) {
    pass(`longest gap with no visible action: ${t.longestGap.toFixed(2)}s  (< 3)`);
  } else {
    fail(`longest gap with no visible action: ${t.longestGap.toFixed(2)}s  (< 3)`);
  }
  // The harsher figure, reported whether or not it is flattering: turret
  // tracking is not allowed to count toward it. See `CapitalTally`.
  console.log(`        longest gap between discrete actions: ${t.longestQuietGap.toFixed(2)}s`);
  if (ship.kills > 0) pass(`ship.killCount > 0  (${ship.kills})`);
  else fail(`ship.killCount was ${ship.kills}`);
  if (!wingLaunched) {
    fail('no wing was ever launched, so the check could not run');
  } else if (longestEmptySky < 1) {
    pass(`a fighter up at all times after the first launch`
      + `  (longest empty sky ${longestEmptySky.toFixed(2)}s)`);
  } else {
    fail(`the sky was empty of fighters for ${longestEmptySky.toFixed(2)}s at a stretch`);
  }
  if (longestUnanswered < 1) {
    pass('point defence answered every aircraft that came into range'
      + `  (longest silence ${longestUnanswered.toFixed(2)}s)`);
  } else {
    fail(`an aircraft was in range unanswered for ${longestUnanswered.toFixed(2)}s`);
  }

  console.log(`
  fighters on the board, once a second: ${fighterCensus.join(' ')}`);
  console.log('\nwhat it left on the map');
  console.log(`  trench tiles cut          ${String(t.trenchTiles).padStart(7)}`);
  console.log(`  crater tiles              ${String(world.marks.craterTileCount).padStart(7)}`);
  console.log(`  infested tiles            ${String(world.marks.infestedTiles).padStart(7)}`);
  console.log(`  quarried tiles            ${String(world.marks.quarryTiles).padStart(7)}`);
  console.log(`  seconds drilling          ${t.drillSeconds.toFixed(1).padStart(7)}`);
  console.log(`  rounds intercepted        ${String(t.pdIntercepts).padStart(7)}`);
  console.log(`  fighters launched         ${String(t.fightersLaunched).padStart(7)}`);
  console.log(`  damage dealt              ${String(Math.round(t.damageDealt)).padStart(7)}`);
  /*
   * What it cost its own side, reported whether or not it is flattering.
   *
   * The ship aims away from friendly troops and fires anyway when they walk
   * under a lit ground line. That is the design, so the number belongs in the
   * report next to the kills rather than buried — it is the only figure here
   * that says what the gift costs the side that bought it.
   */
  console.log(`  its own dead, under it    ${String(ship.friendlyLosses).padStart(7)}`);
  console.log(`  ratio                     ${(ship.kills / Math.max(1, ship.friendlyLosses)).toFixed(1).padStart(7)} : 1`);

  /*
   * SIEGE, forced.
   *
   * The endgame form unlocks at escalation step 3, which is three minutes on
   * station — so a three-minute window that starts at step 0 never reaches it,
   * and the harvest drill, the quarry and the siege targeting all reported zero
   * in the first run of this probe. Zeroes for a system that was never given the
   * chance to run are the least useful thing a report can contain, so the state
   * is entered deliberately here and then checked.
   *
   * The escalation is set rather than waited out. Nothing else is touched: the
   * ship still has to decide to besiege, fly to the enemy base, deploy the drill
   * and cut the ground itself.
   */
  console.log('\nand under siege');
  {
    ship.onStation += 200;
    const quarryBefore = world.marks.quarryTiles;
    const drillBefore = t.drillSeconds;
    let sawSiege = false;
    for (let tick = 0; tick < Math.round(90 / DT); tick++) {
      agents[0].update(DT);
      agents[1].update(DT);
      world.update(DT);
      if (ship.ops.state === 'siege') sawSiege = true;
    }
    const enemyHome = world.homePosition(1 - patron);
    const over = Math.hypot(ship.gx - enemyHome.gx, ship.gy - enemyHome.gy);
    console.log(`  escalation ${ship.escalation} / 4, state ${ship.ops.state},`
      + ` ${over.toFixed(0)} tiles from the enemy base`);
    console.log(`  drilled ${(t.drillSeconds - drillBefore).toFixed(0)}s,`
      + ` quarried ${world.marks.quarryTiles - quarryBefore} tiles`);
    if (sawSiege) pass('it besieges once the ladder reaches step 3');
    else fail('the ship never entered SIEGE with escalation at 3');
    if (t.drillSeconds > drillBefore) pass('the harvest drill deploys');
    else fail('the drill never ran');
    if (world.marks.quarryTiles > quarryBefore) pass('and it takes the ground apart');
    else fail('the drill ran but quarried nothing');
  }

  console.log('\nwhat it said');
  for (const call of calls) {
    console.log(`  T+${call.at.toFixed(0).padStart(3)}s  ${call.line}${call.sub ? ` — ${call.sub}` : ''}`);
  }
  if (calls.length === 0) console.log('  (nothing — the ship never announced anything)');

  console.log('\nwhat crossed the wire');
  const names = ['volley', 'pod', 'wing', 'converted', 'shieldDown', 'tractorDrop'];
  for (const [kind, count] of [...eventKinds].sort((a, b) => a[0] - b[0])) {
    console.log(`  ${(names[kind] ?? kind).padEnd(14)} ${String(count).padStart(5)}`);
  }

  console.log(problems === 0
    ? '\nthe ship fights, reacts, marks the map, and never stands still'
    : `\n${problems} check(s) failed`);
} finally {
  await server.close();
}
process.exit(problems === 0 ? 0 : 1);
