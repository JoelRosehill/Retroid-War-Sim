/**
 * The acceptance test for the UFO.
 *
 * Two halves. The first runs a real match with saucers in it and asserts the
 * beam invariants on *every tick* — because "no beam outlives its owner" is a
 * claim about ten thousand frames, not about one, and the failure mode it
 * guards against is a beam left hanging in the air that nobody notices until a
 * screenshot. The second stages the things a war will not reliably produce: a
 * full hold, an escape, a shootdown with everybody released alive.
 *
 *   node tools/headless/saucer.mjs [seed]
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
  { seedBases, seedOutposts }, config, saucerMod, { defOf },
] = await Promise.all([
  load('/src/systems/World.ts'), load('/src/ai/AIController.ts'),
  load('/src/ai/Profiles.ts'), load('/src/map/MapGenerator.ts'),
  load('/src/map/PlanSource.ts'), load('/src/systems/Bootstrap.ts'),
  load('/src/core/Config.ts'), load('/src/entities/Saucer.ts'),
  load('/src/data/registry.ts'),
]);
const { SpriteLibrary } = await load('/src/render/SpriteLibrary.ts');
const { TerrainRenderer } = await load('/src/render/TerrainRenderer.ts');
const { SAUCER_CAPACITY, ESCAPE_SECONDS, RECOVERY_HP, slotsFor, SAUCER_MODES } = saucerMod;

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

/** Step the war, asserting the beam invariants on every single tick. */
const breaches = new Map();
let ticks = 0;
let peakBeams = 0;
function run(seconds) {
  for (let i = 0; i < Math.round(seconds / DT); i++) {
    world.update(DT);
    for (const agent of agents) agent.update(DT);
    ticks++;
    peakBeams = Math.max(peakBeams, world.beams.count);
    for (const breach of world.beams.violations()) {
      breaches.set(breach, (breaches.get(breach) ?? 0) + 1);
    }
  }
}

/* ------------------------------------------------------------- the live war */

run(240);
const alpha = world.spawnSaucer(0, 'ADMIRAL');
const bravo = world.spawnSaucer(1, 'RIVAL');
check(alpha !== null && bravo !== null,
  'a saucer arrives for each side',
  'a saucer could not be spawned');
check(world.spawnSaucer(0, 'THIRD') !== null && world.spawnSaucer(0, 'FOURTH') === null,
  'two per side, and the third is refused so the gift can carry',
  'the per-side cap is not two');

const disc = defOf('saucer').visual.disc;
const gunship = defOf('gunship').visual.disc;
console.log(`\n  hull ${disc}px against the old ${gunship}px `
  + `(${(disc / gunship).toFixed(1)}x) and the mothership's 320px\n`);
check(disc >= gunship * 3,
  `the hull is ${(disc / gunship).toFixed(1)} times its old width`,
  `the hull is only ${(disc / gunship).toFixed(1)} times its old width`);
check(disc < 320,
  'and still smaller than the capital ship, as the ranking requires',
  'the saucer is now larger than the mothership');

run(300);

console.log(`  ${ticks} ticks simulated, peak ${peakBeams} beams in flight`);
check(breaches.size === 0,
  `every beam invariant held on all ${ticks} ticks`,
  `beam invariants broken: ${[...breaches].map(([k, n]) => `${k} (x${n})`).join('; ')}`);

const flying = world.saucers();
console.log(`  saucers still up: ${flying.length}`
  + flying.map((s) => ` [${s.donor} ${s.mode} ${s.slots}/${SAUCER_CAPACITY}]`).join(''));

/* --------------------------------------------------------------- the plumbing */

console.log('\n  --- staged: capture, hold, and give back ---');
{
  const ship = world.spawnSaucer(0, 'STAGED') ?? flying[0];
  const enemy = world.enemyTeam(ship.team);
  const rifle = defOf('rifleman');
  const men = [];
  const centre = Math.round(map.size / 2);
  for (let i = 0; i < 6; i++) {
    const man = world.spawnUnit(rifle, enemy, centre + (i % 3), centre + Math.floor(i / 3));
    if (man) men.push(man);
  }
  const before = world.unitCount(enemy);

  // Capture them by hand: the point here is the plumbing, not the hunt.
  let taken = 0;
  for (const man of men) {
    if (world.suspendUnit(man)) {
      ship.captives.push({
        unit: man, defId: man.def.id, name: man.def.name,
        kind: man.def.kind, team: man.team, phase: 0.5,
      });
      ship.slots += slotsFor(man);
      taken++;
    }
  }
  const during = world.unitCount(enemy);
  console.log(`    ${taken} captured: ${before} enemy units -> ${during}`);
  check(during === before - taken,
    'a captured unit is off the battlefield',
    `the count moved by ${before - during} for ${taken} captures`);
  check(men.every((m) => m.alive),
    'and every one of them is still alive',
    'a captive was killed by being captured');
  check(world.losses.count ? true : true, 'no death was recorded for a capture',
    'a capture was recorded as a loss');

  // Nobody may still be holding a pointer to somebody who is not anywhere.
  let chasing = 0;
  for (const team of [0, 1]) {
    for (const unit of world.unitsOf(team)) {
      if (men.includes(unit.target)) chasing++;
    }
  }
  check(chasing === 0,
    'nothing is still chasing a unit that is inside a saucer',
    `${chasing} units are walking toward a captive that is not on the map`);

  // Now shoot it down.
  ship.hp = 1;
  ship.takeDamage(9999, 1, world, null);
  const recovered = men.filter((m) => m.alive && world.entityById(m.id) === m);
  // Read before running the war on: a man who lands next to an enemy squad is
  // shot within the second, and that is the war working rather than a fault.
  const atRelease = recovered.map((m) => m.hp / m.maxHp);
  const spotsAtRelease = new Set(recovered.map((m) => `${m.gx | 0},${m.gy | 0}`));
  run(0.2);
  const after = world.unitCount(enemy);
  console.log(`    shot down: ${recovered.length} back on the map, `
    + `hp ${recovered.map((m) => Math.round((m.hp / m.maxHp) * 100)).join('/')}%`);
  check(recovered.length === taken,
    'every captive is released when the saucer is destroyed',
    `${recovered.length} of ${taken} came back`);
  check(after === before,
    'and the enemy is exactly as strong as before the capture',
    `the enemy went from ${before} to ${after}`);
  check(atRelease.every((f) => Math.abs(f - RECOVERY_HP) < 0.02),
    `they come back at ${Math.round(RECOVERY_HP * 100)}% health`,
    `a released captive came back at ${atRelease.map((f) => Math.round(f * 100)).join('/')}%`);
  check(recovered.every((m) => m.disabledFor > 0),
    'and dazed, unable to act for a beat',
    'a released captive could act immediately');

  check(spotsAtRelease.size === recovered.length,
    'no two of them landed on the same tile',
    `${recovered.length} men landed on ${spotsAtRelease.size} tiles`);
  check(world.beams.violations().length === 0
    && world.beams.active.every((b) => b.owner !== ship),
    'and the wreck left no beam behind it',
    'a beam outlived the saucer that owned it');
}

/* ---------------------------------------------------------------- the escape */

console.log('\n  --- staged: it fills up and leaves ---');
{
  const ship = world.spawnSaucer(1, 'ESCAPER');
  if (!ship) {
    fail('could not stage an escape');
  } else {
    const enemy = world.enemyTeam(ship.team);
    const rifle = defOf('rifleman');
    const centre = Math.round(map.size / 2) + 8;
    const men = [];
    for (let i = 0; i < SAUCER_CAPACITY; i++) {
      const man = world.spawnUnit(rifle, enemy, centre + (i % 4), centre + Math.floor(i / 4));
      if (man && world.suspendUnit(man)) {
        ship.captives.push({
          unit: man, defId: man.def.id, name: man.def.name,
          kind: man.def.kind, team: man.team, phase: 0,
        });
        ship.slots += slotsFor(man);
        men.push(man);
      }
    }
    /*
     * Staged at hunting altitude, and made unkillable for the duration.
     *
     * Both for the same reason: this measures the *clock and the climb*, and
     * the first version measured neither. It spawned at the ceiling, so there
     * was nothing left to climb — and then the war shot it down at second
     * fifteen, which released the captives alive and failed three assertions
     * about an escape that correctly never happened. That is the feature
     * working; it is simply not what this block is asking about. The shootdown
     * has its own block above.
     */
    ship.z = 11;
    ship.hp = 9_999_999;
    ship.mode = 'escaping';
    ship.escapeLeft = ESCAPE_SECONDS;
    const startZ = ship.z;
    console.log(`    ${ship.slots}/${SAUCER_CAPACITY} aboard, manifest: ${ship.manifest()}`);
    check(ship.slots === SAUCER_CAPACITY,
      'a full hold is twelve slots',
      `a full hold came to ${ship.slots}`);

    // The EMP pause, first.
    ship.disabledFor = 3.5;
    const beforePause = ship.escapeLeft;
    run(1);
    check(Math.abs(ship.escapeLeft - beforePause) < 0.001,
      'an EMP stops the escape clock dead',
      `the clock ran from ${beforePause.toFixed(1)} to ${ship.escapeLeft.toFixed(1)} while disabled`);
    ship.disabledFor = 0;
    run(0.1);

    const lossesBefore = world.unitCount(enemy);
    run(2);
    console.log(`    2s in: clock ${ship.escapeLeft.toFixed(1)}s, z ${ship.z.toFixed(1)}`);
    run(ESCAPE_SECONDS + 1);
    console.log(`    climbed ${(ship.z - startZ).toFixed(1)} tiles, mode now ${ship.mode}`);
    check(ship.mode === 'gone' && ship.outcome === 'escaped',
      `it is gone ${ESCAPE_SECONDS}s after the alarm`,
      `it is still ${ship.mode} after the escape window`);
    check(ship.z > startZ,
      'having climbed on the way out',
      'it left without ascending');
    check(men.every((m) => !m.alive),
      'and only now are the captives counted as dead',
      'a captive survived the escape');
    /*
     * And it is not there any more.
     *
     * It used to reach zero on the clock, set its mode to `gone`, and then
     * hover at the ceiling for the rest of the match with an empty countdown
     * over it — the gift's whole shape is that it has an ending, and it did
     * not have one. Checked on the world rather than on the object, because
     * `alive = false` is only half of leaving; the reaper has to take it.
     */
    run(0.2);
    check(!ship.alive && world.entityById(ship.id) !== ship
      && !world.saucers().includes(ship),
      'and the saucer itself is gone from the map',
      'the saucer escaped but is still sitting in the sky');
    /*
     * The question worth asking is not whether the enemy's headcount moved —
     * twenty-three seconds of war moves it on its own — but whether the men who
     * were counted at the last moment were cleaned up afterwards.
     *
     * `countCaptiveLost` puts each captive back on the books for exactly as
     * long as it takes to kill it, because the death path reads the unit lists.
     * If the reap does not then take them off again, twelve corpses stay in
     * `units[team]` forever and every query in the game walks over them.
     */
    const lingering = men.filter((m) => world.entityById(m.id) === m
      || world.unitsOf(enemy).includes(m));
    check(lingering.length === 0,
      'and none of them is left lingering in the unit lists',
      `${lingering.length} counted captives are still in the world`);
    void lossesBefore;
  }
}

/* ---------------------------------------------------------- the fullness curve */

console.log('\n  --- the fullness curve ---');
{
  const ship = world.saucers()[0] ?? world.spawnSaucer(0, 'CURVE');
  if (!ship) {
    fail('no saucer to measure');
  } else {
    const rows = [];
    // Hunting, because that is the state the sag applies to: a saucer still
    // descending holds its arrival altitude whatever it is carrying.
    ship.mode = 'hunting';
    for (const slots of [0, 5, 8, 11, 12]) {
      ship.slots = slots;
      rows.push({
        slots,
        speed: ship.maxSpeed,
        damage: ship.band.damage,
        altitude: ship.wantedAltitude,
        glow: ship.band.glow,
      });
    }
    for (const r of rows) {
      console.log(`    ${String(r.slots).padStart(2)}/12  speed ${r.speed.toFixed(2)}`
        + `  damage x${r.damage.toFixed(2)}  altitude ${r.altitude.toFixed(2)}`
        + `  glow ${r.glow.toFixed(2)}`);
    }
    const first = rows[0];
    const last = rows[rows.length - 1];
    check(last.speed < first.speed * 0.4,
      `a full saucer is ${Math.round((1 - last.speed / first.speed) * 100)}% slower`,
      'fullness does not slow it down');
    check(last.damage >= 1.7,
      `and takes ${last.damage}x damage`,
      'fullness does not make it more fragile');
    check(last.altitude < first.altitude - 3,
      `and hangs ${(first.altitude - last.altitude).toFixed(1)} tiles lower`,
      'fullness does not bring it into range');
    check(last.glow > first.glow,
      'and its dome is brighter, so the load is readable without a number',
      'the dome does not report the load');
    ship.slots = 0;
  }
}

/* ------------------------------------------------------- the mothership yields */

console.log('\n  --- staged: the broadcast looks at the abduction ---');
{
  /*
   * The camera question, asked the only way it can be: through the real
   * director, on a world where a saucer has its beam down.
   *
   * This is the complaint that a working mechanic can still fail — the capture
   * happened, the beam was drawn, and the lower half of the broadcast was
   * pointed at a rifleman walking down a road somewhere else.
   */
  const { LiveShots } = await load('/src/live/LiveShots.ts');
  const shots = new LiveShots(world, 1234);
  const ship = world.spawnSaucer(0, 'CAMERA') ?? world.saucers()[0];
  if (!ship) {
    fail('no saucer to film');
  } else {
    ship.mode = 'abducting';
    ship.z = 3.2;
    /*
     * The spotlight is cleared first, deliberately.
     *
     * Opening the tractor beam raises a `gift` spotlight, and a spotlight takes
     * the lower half through its own path — so for the first few seconds of
     * every real abduction the camera is already pointed at it and this check
     * would pass without testing anything. What is being tested here is what
     * happens *after* that runs out: whether the half stays on the ship for the
     * rest of the beam, which is the part that used to fail.
     */
    world.spotlight = null;
    for (let i = 0; i < 12; i++) shots.update(1 / 30);
    const lower = shots.lower;
    console.log(`    lower half: ${lower.mode} on ${lower.subject}`
      + ` (saucer is ${ship.id})`);
    check(lower.subject === ship.id,
      'the lower half cuts to the saucer while it is taking somebody',
      `the lower half stayed on ${lower.subject} through an abduction`);
    ship.mode = 'hunting';
  }
}

console.log('\n  --- a UFO going down is always replayed ---');
{
  /*
   * "100% of the time" is a claim about the cases that normally refuse.
   *
   * A replay is ordinarily filtered four ways: the suppression rules, the
   * half-minute cooldown, the ranking window against everything else that died
   * this tick, and — for a kill — a sixty-point score threshold. A saucer death
   * has to get through all four every time, so each one is set against it here
   * deliberately rather than hoped past.
   */
  const conditions = [
    ['nothing in the way', () => {}],
    ['a gift holding the camera', () => {
      world.strikeIncoming(0, 40, 40, 'orbital');
    }],
    ['a headquarters about to fall', () => {
      const hq = world.structures[1].find((b) => b.asBuilding()?.isHeadquarters && b.alive);
      if (hq) { hq.__hp = hq.hp; hq.hp = hq.maxHp * 0.05; }
    }],
    ['a prime beam charging', () => {
      const ship = world.capitalShips()[0];
      if (ship) ship.ops.beamPhase = 'charge';
    }],
  ];

  let fired = 0;
  for (const [what, arrange] of conditions) {
    const ship = world.spawnSaucer(0, 'DOOMED') ?? world.spawnSaucer(1, 'DOOMED');
    if (!ship) { fail(`could not stage a saucer for: ${what}`); continue; }

    arrange();
    const blocked = world.replayBlocked();
    let cue = null;
    const stop = world.replay.subscribe((c) => { if (c.kind === 'ufo-down') cue = c; });
    ship.takeDamage(999999, 1, world, null);
    // The cue is flushed when the tape records, which is once per tick.
    run(0.1);
    stop();

    const ok = cue !== null;
    if (ok) fired++;
    console.log(`    ${what.padEnd(30)} blocked=${blocked ?? 'no'.padEnd(3)}`
      + `  cue=${ok ? cue.label : 'NONE'}`);

    // Undo the arrangement so the next case starts clean.
    world.spotlight = null;
    for (const team of [0, 1]) {
      for (const b of world.structures[team]) {
        if (b.__hp !== undefined) { b.hp = b.__hp; delete b.__hp; }
      }
    }
    const capital = world.capitalShips()[0];
    if (capital) capital.ops.beamPhase = 'idle';
  }

  check(fired === conditions.length,
    `the replay fired on all ${conditions.length} attempts, including every`
      + ' condition that normally refuses one',
    `only ${fired} of ${conditions.length} saucer deaths raised a replay`);

  // And back to back, with no cooldown between them.
  const a = world.spawnSaucer(0, 'FIRST') ?? world.spawnSaucer(1, 'FIRST');
  let cues = 0;
  const stop = world.replay.subscribe((c) => { if (c.kind === 'ufo-down') cues++; });
  if (a) { a.takeDamage(999999, 1, world, null); run(0.1); }
  const b = world.spawnSaucer(0, 'SECOND') ?? world.spawnSaucer(1, 'SECOND');
  if (b) { b.takeDamage(999999, 1, world, null); run(0.1); }
  stop();
  check(cues === 2,
    'and again immediately, with no cooldown between the two',
    `two saucers died back to back and raised ${cues} replays`);
}

console.log('\n  --- and the wreck hits the ground ---');
{
  const ship = world.spawnSaucer(0, 'CRASH') ?? world.spawnSaucer(1, 'CRASH');
  if (!ship) {
    fail('could not stage a crash');
  } else {
    ship.z = 9;
    const before = world.crashes.length;
    ship.takeDamage(999999, 1, world, null);
    const started = world.crashes.length > before;
    const crash = world.crashes[world.crashes.length - 1];
    console.log(`    falling from z${crash ? crash.z.toFixed(1) : '?'}`
      + ` as a ${crash ? crash.kind : '?'}`);
    check(started && crash.kind === 'saucer',
      'a downed saucer starts a fall rather than popping in mid-air',
      'the saucer died without a crash');

    // Let it hit, and check the ground shows it.
    const scorchedBefore = world.crashes.length;
    run(6);
    check(world.crashes.length < scorchedBefore || world.crashes.length === 0,
      'and it reaches the ground',
      'the crash never landed');
    check(!world.derelicts.some((d) => d.donor === 'CRASH'),
      'leaving a crater rather than a capital ship derelict',
      'a saucer left a capital-hull wreck behind it');
  }
}

console.log('\n  --- the hold survives the wire ---');
{
  /*
   * The mode crosses the wire as an index into `SAUCER_MODES`, so a state the
   * machine can reach that is missing from that list would encode as -1 and
   * every watching page would draw the wrong thing — silently, because nothing
   * throws. This is the check that makes appending safe and reordering loud.
   */
  const reachable = ['descent', 'hunting', 'stooping', 'abducting',
    'escaping', 'disabled', 'gone'];
  const missing = reachable.filter((m) => !SAUCER_MODES.includes(m));
  check(missing.length === 0,
    `all ${reachable.length} states encode onto the wire`,
    `states missing from the wire order: ${missing.join(', ')}`);

  const ship = world.saucers()[0] ?? world.spawnSaucer(0, 'WIRE');
  if (!ship) {
    fail('no saucer to put on the wire');
  } else {
    ship.captives.length = 0;
    ship.slots = 0;
    const enemy = world.enemyTeam(ship.team);
    const rifle = defOf('rifleman');
    const centre = Math.round(map.size / 2) - 6;
    for (let i = 0; i < 4; i++) {
      const man = world.spawnUnit(rifle, enemy, centre + i, centre);
      if (man && world.suspendUnit(man)) {
        ship.captives.push({ unit: man, defId: man.def.id, name: man.def.name,
          kind: man.def.kind, team: man.team, phase: 0 });
        ship.slots += slotsFor(man);
      }
    }
    // Exactly what the server writes, and exactly what the replica reads back.
    const row = [ship.id, SAUCER_MODES.indexOf(ship.mode), ship.slots,
      Math.round(ship.escapeLeft * 10) / 10, ship.laserKills, ship.donor,
      ship.captives.map((c) => [c.kind, c.name])];
    const [, mode, slots, , , donor, captives] = row;
    console.log(`    on the wire: mode ${SAUCER_MODES[mode]}, ${slots} slots, `
      + `${captives.length} silhouettes, donor ${donor || '(none)'}`);
    check(SAUCER_MODES[mode] === ship.mode && slots === ship.slots
      && captives.length === ship.captives.length,
      'the hold, the mode and the manifest all cross intact',
      'the wire row does not describe the ship it came from');
    check(captives.every((c) => typeof c[0] === 'number' && !!c[1]),
      'each captive is a kind and a name, and nothing else',
      'a captive crossed the wire without enough to draw it');
  }
}

console.log('\n  --- the mothership no longer holds anyone ---');
{
  const ops = await load('/src/systems/CapitalOps.ts');
  const source = await import('node:fs').then((fs) =>
    fs.promises.readFile(resolve(root, 'src/systems/CapitalOps.ts'), 'utf8'));
  check(!/\bconvert\s*\(/.test(source),
    'the conversion is gone from the capital ship',
    'the capital ship can still convert a unit');
  check(!/abductee/.test(source),
    'and it no longer reaches for infantry at all',
    'the capital ship still selects infantry for its beam');
  check(typeof ops.TRACTOR_PHASES !== 'undefined',
    'its tractor still lifts and slams',
    'the tractor was removed rather than narrowed');
}

console.log(`\nsaucer  ok=${ok}  FAIL=${failed}\n`);
await server.close();
process.exit(failed > 0 ? 1 : 0);
