/**
 * Does it end the map?
 *
 *   node tools/headless/nuke.mjs
 *
 * NUKE used to be the one tier the engine was written to defeat.
 * `SimEntity.strikeFloor` exists for the sole purpose of stopping a one-shot
 * munition from taking a headquarters below a tenth of its health, so the most
 * expensive gift in the game promised to end the map and a named function said
 * no. The fix at the time was to change the sentence.
 *
 * That was right *while ending a match meant somebody won it*. It no longer
 * does: this event annihilates both sides, awards no victory to anyone, and
 * terminates the match with `no-result`. Money cannot buy a win because there is
 * no win on offer. So the original sentence went back, and this probe exists to
 * check that it is now true — and, just as importantly, that the exemption did
 * not weaken the guard for anything else.
 *
 *   1. the copy says "it ends the map", and both sides say it
 *   2. `strikeFloor` is completely intact for every other munition
 *   3. annihilation bypasses it without touching it, and clamps nothing
 *   4. the timeline is one function of one clock, at the stated seconds
 *   5. the flash happens once, ramped, and the silence before it is protected
 *   6. nothing survives — both armies, both headquarters, no exceptions
 *   7. the destruction is ordered outward, never simultaneous
 *   8. NO RESULT: no winner, no loser, no tie, and the match is settled
 *   9. every tile converts, in five bands, and the old routes stay readable
 *  10. four views rebuild the same frame from one float
 *  11. a young world is held, never refused; a second NUKE is carried, never fired
 *  12. gifts bought during the lock are carried forward, not swallowed
 *  13. the decoration cannot reach the simulation
 */
import { createServer } from 'vite';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { installDomStub } from './dom-stub.js';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
globalThis.localStorage ??= { getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {} };
installDomStub();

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
    { defOf }, config, end, clamps, biomes, { LiveReinforcements }, { LiveFeed }] =
    await Promise.all([
      load('/src/live/Gifts.ts'),
      load('/src/systems/World.ts'),
      load('/src/map/MapGenerator.ts'),
      load('/src/map/PlanSource.ts'),
      load('/src/systems/Bootstrap.ts'),
      load('/src/data/registry.ts'),
      load('/src/core/Config.ts'),
      load('/src/systems/WorldEnd.ts'),
      load('/src/systems/Clamps.ts'),
      load('/src/map/BiomeTypes.ts'),
      load('/src/live/LiveReinforcements.ts'),
      load('/src/live/LiveFeed.ts'),
    ]);
  const {
    WorldEndDirector, runFromWire, phaseAt, flashAt,
    ALERT_AT, PULLOUT_AT, DESCENT_AT, DESCENT_SECONDS, IMPACT_AT, FLASH_AT,
    FLASH_IN, FLASH_OUT, WAVE_AT, SURVEY_AT, RESULT_AT, SEQUENCE_SECONDS,
    SILENCE_AT, MINIMUM_MATCH_AGE, CONVERSION_LAG,
  } = end;
  const { Biome, WASTELAND_BANDS, isWasteland, biomeDef } = biomes;
  const { SpriteLibrary } = await load('/src/render/SpriteLibrary.ts');
  const { TerrainRenderer } = await load('/src/render/TerrainRenderer.ts');
  const sprites = await SpriteLibrary.bake(0, () => {});
  const DT = config.SIM_DT ?? 1 / 30;
  /** Wall-clock step the sequence is driven at. Real seconds, not simulation. */
  const FRAME = 1 / 60;

  const build = () => {
    const plan = resolveMapPlan(SEED);
    const map = generateMap({ size: 96, seed: SEED, plan: plan.plan, source: plan.source });
    const world = new World(map, sprites, new TerrainRenderer(map, sprites), SEED);
    seedBases(world);
    world.update(DT);
    return world;
  };

  /** A world with the director wired exactly as `Game` and the world server do. */
  const rig = (world = build()) => {
    const centre = () => world.map.size / 2;
    const flashes = [];
    const audits = [];
    const director = new WorldEndDirector(
      () => ({ gx: centre(), gy: centre(), size: world.map.size }),
      () => {},
      (run) => {
        flashes.push(run.elapsed);
        world.haltProduction();
        world.buffs.cancelAll();
      },
      (radius) => world.annihilate(centre(), centre(), radius),
      () => {
        // Exactly what `Game` and the world server do, in the same order, so
        // what this probe checks is the shipped path rather than a rehearsal.
        world.scourEverything();
        world.terminateWithNoResult();
        audits.push(world.auditAnnihilation());
      },
      () => {},
    );
    return { world, director, flashes, audits };
  };

  /** Advance the sequence for `seconds` of wall clock, converting as it goes. */
  const play = (world, director, seconds, onFrame = null) => {
    for (let i = 0; i < Math.round(seconds / FRAME); i++) {
      director.update(FRAME, world.elapsed);
      world.worldEnd = director.report;
      if (world.worldEnd) world.convertGround(world.worldEnd);
      if (onFrame) onFrame(world.worldEnd);
    }
  };

  const alive = (world) => [0, 1].reduce((n, t) => n
    + world.unitsOf(t).filter((u) => u.alive).length
    + world.structuresOf(t).filter((s) => s.alive).length, 0);

  // --- 1: the sentence ------------------------------------------------------

  console.log('\nthe sentence it makes');
  {
    const tiers = gifts.GIFTS.filter((g) => g.label === 'NUKE');
    const blurbs = [...new Set(tiers.map((g) => g.blurb))];
    console.log(`  blurb: "${blurbs[0]}"  (${tiers.length} tiers, ${tiers[0].coins} coins)`);
    if (blurbs.length === 1 && tiers.length === 2) pass('both sides say the same thing');
    else fail('the two sides promise different things');
    if (blurbs[0] === 'It ends the map') pass('and what they say is the original claim');
    else fail(`the blurb reads "${blurbs[0]}"`);
    if (tiers.every((g) => g.effect.kind === 'worldEnd')) {
      pass('it is a world-end effect, not a strike with a big number on it');
    } else fail('the NUKE tier still routes through the weapon path');
    if (tiers.every((g) => g.coins === 25999)) pass('at 25,999 coins, unchanged');
    else fail('the price moved');

    /*
     * An unrecognised gift must never be able to do this.
     *
     * The mapping from a coin value to an effect is a guess, and guessing "end
     * the match" would let a gift nobody has heard of terminate a war. Ending a
     * world is a decision made by name, at a visible price.
     */
    const stranger = gifts.giftFor('Some Gift Added Last Tuesday', 999999);
    console.log(`  a 999,999-coin unknown gift becomes: ${stranger.label}`);
    if (stranger.effect.kind !== 'worldEnd') pass('and no unknown gift can end a world');
    else fail('an unrecognised gift was able to end the match');
  }

  // --- 2 & 3: the guard, and the exemption ----------------------------------

  console.log('\nthe floor, still exactly as strong as it was');
  {
    const world = build();
    const hq = [...world.structuresOf(1)].find((s) => s.def.isHeadquarters);
    const rod = world.spawnUnit(defOf('orbitalStrike'), 0, hq.gx, hq.gy);
    hq.takeDamage(999999, 5 /* Energy */, world, rod);
    const left = hq.hp / hq.maxHp;
    console.log(`  orbital strike on a headquarters: ${(left * 100).toFixed(0)}% left, `
      + `alive=${hq.alive}`);
    if (hq.alive && Math.abs(left - 0.1) < 0.001) pass('a one-shot munition still cannot pass a tenth');
    else fail(`the guard let a strike take it to ${(left * 100).toFixed(1)}%`);
    const event = world.clamps.latest(world.elapsed);
    if (event && event.rule === 'strikeFloor' && event.wouldHaveKilled) {
      pass('and the clamp still announces itself');
    } else fail('the floor bit silently');

    /*
     * The exemption, and the whole reason it is safe.
     *
     * Annihilation does not go through `takeDamage`, so there is nothing here
     * for a weapon to reach: no flag to set, no argument to pass, no clamp to
     * bypass. The proof is that the same headquarters the strike could not
     * finish is gone, and that no clamp was recorded for it.
     */
    const before = world.clamps.list.length;
    hq.annihilate(world);
    console.log(`  the same headquarters, annihilated: alive=${hq.alive}, hp=${hq.hp}`);
    if (!hq.alive && hq.hp === 0) pass('annihilation takes it, floor and all');
    else fail('the world-destruction path was stopped by the strike floor');
    if (world.clamps.list.length === before) {
      pass('and clamped nothing on the way — it never entered the damage path');
    } else fail('annihilation went through takeDamage and tripped a clamp');

    // And the exemption is not reachable from a weapon.
    const source = String(await import('node:fs').then((fs) =>
      fs.promises.readFile(resolve(root, 'src/entities/SimEntity.ts'), 'utf8')));
    const inTakeDamage = /takeDamage\([\s\S]*?annihilate/.test(
      source.slice(source.indexOf('takeDamage('), source.indexOf('protected strikeFloor')));
    if (!inTakeDamage) pass('nothing in the damage path can call it');
    else fail('takeDamage can reach the annihilation path');
  }

  // --- 4: the timeline ------------------------------------------------------

  console.log('\none clock, and everything hangs off it');
  {
    const beats = [
      ['alert', ALERT_AT + 0.1, 'alert'],
      ['pullout', PULLOUT_AT + 0.1, 'pullout'],
      ['descent', DESCENT_AT + 0.1, 'descent'],
      ['flash', FLASH_AT + 0.05, 'flash'],
      ['wave', WAVE_AT + 0.1, 'wave'],
      ['survey', SURVEY_AT + 0.1, 'survey'],
      ['result', RESULT_AT + 0.1, 'result'],
      ['done', SEQUENCE_SECONDS + 0.1, 'done'],
    ];
    const wrong = beats.filter(([, t, want]) => phaseAt(t) !== want);
    console.log(`  ${beats.map(([n, t]) => `${n}@${t.toFixed(2)}`).join('  ')}`);
    if (wrong.length === 0) pass('every phase boundary lands where it says it does');
    else fail(`${wrong.length} phase(s) wrong: ${wrong.map(([n]) => n).join(', ')}`);

    if (Math.abs(IMPACT_AT - DESCENT_AT - DESCENT_SECONDS) < 1e-9) {
      pass(`the descent is exactly ${DESCENT_SECONDS} seconds`);
    } else fail('the descent does not match the countdown it shows');

    const { world, director } = rig();
    director.request('PATRON', 0, 600);
    const digits = [];
    let last = -1;
    play(world, director, IMPACT_AT, (run) => {
      if (run && run.countdown !== last) { last = run.countdown; digits.push(run.countdown); }
    });
    console.log(`  countdown: ${digits.join(' ')}`);
    if (digits[0] === DESCENT_SECONDS) pass(`it starts at ${DESCENT_SECONDS}`);
    else fail(`the countdown opened at ${digits[0]}`);
    if (digits.every((v, i) => i === 0 || v < digits[i - 1])) {
      pass('and every digit is shown exactly once, always falling');
    } else fail(`the countdown read ${digits.join(' ')} — a digit repeated or rose`);
  }

  // --- 5: the flash ---------------------------------------------------------

  console.log('\nthe most dangerous half second in the product');
  {
    let peakAt = 0;
    let peak = 0;
    let lit = 0;
    let crossings = 0;
    let wasLit = false;
    for (let t = 0; t < SEQUENCE_SECONDS; t += 1 / 240) {
      const v = flashAt(t);
      if (v > peak) { peak = v; peakAt = t; }
      if (v > 0) lit += 1 / 240;
      if (v > 0 !== wasLit) { crossings++; wasLit = v > 0; }
    }
    console.log(`  peak ${peak.toFixed(2)} at T+${peakAt.toFixed(2)}, `
      + `lit for ${lit.toFixed(2)}s, ${crossings} transition(s)`);
    if (crossings === 2) pass('it happens exactly once in the whole sequence');
    else fail(`the flash switched ${crossings} times — that is a strobe`);
    if (FLASH_IN >= 0.12) pass(`ramped in over ${(FLASH_IN * 1000).toFixed(0)}ms`);
    else fail(`the flash ramps in over ${(FLASH_IN * 1000).toFixed(0)}ms — too fast`);
    if (FLASH_OUT >= 0.38) pass(`and out over ${(FLASH_OUT * 1000).toFixed(0)}ms`);
    else fail(`the flash ramps out over ${(FLASH_OUT * 1000).toFixed(0)}ms — too fast`);
    if (Math.abs(peakAt - (FLASH_AT + FLASH_IN)) < 0.02) pass('peaking at contact plus the ramp');
    else fail('the peak is not where the ramp puts it');
    if (flashAt(FLASH_AT - 0.001) === 0) pass('and nothing at all before contact');
    else fail('the screen was already lit before the warhead landed');

    // The silence, which is a timeline fact rather than an audio one.
    console.log(`  silence opens at T+${SILENCE_AT.toFixed(1)}, contact at T+${IMPACT_AT.toFixed(1)}`);
    if (Math.abs(IMPACT_AT - SILENCE_AT - 1) < 1e-9) pass('one full second of it, protected');
    else fail('the silence before contact is not a second long');
  }

  // --- 6 & 7: no survivors, in order ----------------------------------------

  console.log('\nno survivors, and the ring is what takes them');
  {
    const { world, director } = rig();
    const centre = world.map.size / 2;
    // A company at each of three distances, so the ordering is measurable.
    const rings = [6, 24, 44];
    const marks = rings.map((r) => world.spawnUnit(defOf('rifleman'), 0, centre + r, centre));
    world.update(DT);
    const before = alive(world);

    director.request('PATRON', 0, 600);
    const died = new Map();
    play(world, director, WAVE_AT + 6, (run) => {
      if (!run) return;
      marks.forEach((unit, i) => {
        if (!unit.alive && !died.has(i)) died.set(i, run.waveRadius);
      });
    });

    const after = alive(world);
    console.log(`  ${before} standing before, ${after} after`);
    if (after === 0) pass('nothing is left alive on either side');
    else fail(`${after} entities survived the end of the world`);

    const order = rings.map((r, i) => `${r}t@r=${(died.get(i) ?? -1).toFixed(0)}`);
    console.log(`  reached: ${order.join('  ')}`);
    const radii = rings.map((_, i) => died.get(i) ?? -1);
    if (radii.every((v) => v >= 0)) pass('the ring reached all three');
    else fail('the ring did not reach everything on the map');
    if (radii[0] < radii[1] && radii[1] < radii[2]) {
      pass('and reached them in order, near before far — never simultaneously');
    } else fail(`the wave took them at ${radii.join(', ')} — not a rolling front`);

    // Both headquarters, with no floor holding either up.
    const hqs = [0, 1].map((t) => world.structuresOf(t)
      .filter((s) => s.def.isHeadquarters && s.alive).length);
    console.log(`  headquarters remaining: ${hqs.join(' and ')}`);
    if (hqs.every((n) => n === 0)) pass('both bases are gone, outright');
    else fail('a headquarters survived');

    // And the donor's own army, which is the check people assume is missing.
    const donorSide = world.unitsOf(0).filter((u) => u.alive).length
      + world.structuresOf(0).filter((s) => s.alive).length;
    console.log(`  the donor's own side: ${donorSide} left`);
    if (donorSide === 0) pass('the donor killed their own army too');
    else fail(`${donorSide} of the donor's own units survived`);
  }

  // --- the acceptance pass ---------------------------------------------------

  console.log('\nthe acceptance check, on the world itself');
  {
    const { world, director, audits } = rig();
    const centre = world.map.size / 2;

    /*
     * A world with something of everything in it.
     *
     * The default rig is a fresh match: two bases, a handful of units and empty
     * production queues, which is the easiest possible thing to annihilate. This
     * loads the board with the specific things that have to die and are easy to
     * miss — a queue mid-build, a running buff, an aircraft, a monument, and a
     * unit in the furthest corner the ring reaches last.
     */
    for (let i = 0; i < 12; i++) {
      world.spawnUnit(defOf('rifleman'), i % 2, centre + (i - 6) * 5, centre + 3);
    }
    world.spawnUnit(defOf('gunship'), 0, centre + 10, centre - 10);
    world.spawnUnit(defOf('mechWalker'), 1, centre - 14, centre + 8);
    // The corner: the last tile the wave reaches, and the classic survivor.
    world.spawnUnit(defOf('rifleman'), 0, 1, 1);
    world.spawnUnit(defOf('rifleman'), 1, world.map.size - 2, world.map.size - 2);
    for (const t of [0, 1]) {
      const producer = world.structuresOf(t).find((st) => st.queue !== undefined);
      if (producer) producer.queue.push('rifleman', 'rifleman');
    }
    world.buffs.grant(0, 1 /* Rage */, 'BUFF_PATRON', 1);
    world.buffs.grant(1, 2 /* IronWall */, 'BUFF_PATRON', 1);
    world.monuments.set({
      kind: 'monument', team: 0, gx: centre + 6, gy: centre + 6, facing: 0,
      donor: 'TITAN_PATRON', serial: 1, stoodFor: 100, kills: 4, fellAt: 1,
    }, () => ({ destroy() {}, removeFromParent() {} }));
    world.update(DT);

    const before = {
      units: [0, 1].reduce((a, t) => a + world.unitsOf(t).filter((u) => u.alive).length, 0),
      structures: [0, 1].reduce((a, t) =>
        a + world.structuresOf(t).filter((st) => st.alive).length, 0),
      queued: [0, 1].reduce((a, t) =>
        a + world.structuresOf(t).reduce((q, st) => q + st.queue.length, 0), 0),
      buffs: world.buffs.activeCount,
      monuments: world.monuments.list.length,
    };
    console.log(`  before: ${before.units} units, ${before.structures} structures, `
      + `${before.queued} queued, ${before.buffs} buffs, ${before.monuments} monuments`);

    director.request('PATRON', 0, 600);
    play(world, director, WAVE_AT + 8);

    /*
     * The audit runs on the world, at the moment the ring passes the last
     * corner, inside the same callback the game and the server use — so what is
     * asserted here is the shipped code path rather than a re-implementation of
     * it in the probe.
     */
    console.log(`  audit ran ${audits.length} time(s)`);
    if (audits.length === 1) pass('the completion pass fired exactly once');
    else fail(`the completion pass fired ${audits.length} times`);
    const problems = audits[0] ?? ['the completion pass never ran'];
    if (problems.length === 0) {
      pass('and every acceptance clause held: nothing alive, nothing standing,');
      pass('  no queue, no buff, no monument, every tile, no winner');
    } else {
      for (const problem of problems) fail(problem);
    }

    // Spelled out individually too, so a failure names itself rather than
    // arriving as one line from the audit.
    const after = {
      units: [0, 1].reduce((a, t) => a + world.unitsOf(t).filter((u) => u.alive).length, 0),
      structures: [0, 1].reduce((a, t) =>
        a + world.structuresOf(t).filter((st) => st.alive).length, 0),
      queued: [0, 1].reduce((a, t) =>
        a + world.structuresOf(t).reduce((q, st) => q + st.queue.length, 0), 0),
      buffs: world.buffs.activeCount,
      monuments: world.monuments.list.length,
    };
    console.log(`  after:  ${after.units} units, ${after.structures} structures, `
      + `${after.queued} queued, ${after.buffs} buffs, ${after.monuments} monuments`);
    if (after.units === 0) pass('zero living units, both teams, corners included');
    else fail(`${after.units} units survived`);
    if (after.structures === 0) pass('zero standing structures');
    else fail(`${after.structures} structures survived`);
    if (before.queued > 0 && after.queued === 0) pass('production queues emptied');
    else fail(`${after.queued} items still queued (was ${before.queued})`);
    if (before.buffs > 0 && after.buffs === 0) pass('every running buff cancelled');
    else fail(`${after.buffs} buffs still running (was ${before.buffs})`);
    if (before.monuments > 0 && after.monuments === 0) {
      pass('the TITAN monuments went with everything else');
    } else fail(`${after.monuments} monuments still standing (was ${before.monuments})`);

    const ground = world.conversion.audit();
    console.log(`  ground: ${ground.converted}/${ground.total} converted, `
      + `${ground.missed} missed`);
    if (ground.missed === 0) pass('and the whole grid is wasteland');
    else fail(`${ground.missed} tiles were never converted`);

    console.log(`  match: outcome=${world.outcome} winner=${world.winner} `
      + `settled=${world.settled}`);
    if (world.outcome === 'no-result' && world.winner === null) {
      pass('terminated at the moment the world died, with no winner');
    } else fail('the match was not terminated by the annihilation pass');

    /*
     * And the ordinary victory path stays bypassed afterwards.
     *
     * Both headquarters are gone, which is precisely the state `checkVictory`
     * exists to react to. Left un-gated it would find team 0 with no base, hand
     * team 1 the win, and undo the entire point of the tier.
     */
    for (let i = 0; i < 300; i++) world.update(DT);
    console.log(`  300 ticks later: outcome=${world.outcome} winner=${world.winner}`);
    if (world.winner === null && world.outcome === 'no-result') {
      pass('and five seconds of ticking never awarded anybody the win');
    } else fail(`the victory path fired late and gave it to team ${world.winner}`);
  }

  // --- 8: NO RESULT ---------------------------------------------------------

  console.log('\nnobody won it');
  {
    const { world, director } = rig();
    director.request('PATRON', 0, 600);
    play(world, director, SEQUENCE_SECONDS + 0.5);
    // And keep the simulation running afterwards: a victory check that fires a
    // frame late would be the exact bug this outcome exists to prevent.
    for (let i = 0; i < 120; i++) world.update(DT);

    console.log(`  winner=${world.winner}  outcome=${world.outcome}  settled=${world.settled}`);
    if (world.outcome === 'no-result') pass('the match is terminated, not decided');
    else fail(`the outcome is "${world.outcome}"`);
    if (world.winner === null) pass('no winner is recorded');
    else fail(`team ${world.winner} was credited with a victory`);
    if (world.settled) pass('and the match is settled, so the next one can start');
    else fail('the dead map would sit there forever');

    /*
     * Not a tie either, and this is the check that keeps the distinction real.
     *
     * A draw is something two armies arrive at. This is a match terminated with
     * both of them still standing, and any standings system has to treat it as
     * one that did not conclude — so there must be no state anywhere that reads
     * as "both sides finished equal".
     */
    if (!['draw', 'tie'].includes(String(world.outcome))) pass('and it is not a tie');
    else fail('the terminated match was recorded as a draw');
  }

  // --- 9: the ground --------------------------------------------------------

  console.log('\nthe map itself');
  {
    const { world, director } = rig();
    const map = world.map;
    const n = map.size * map.size;
    const waterBefore = [...map.biome].filter((b) => biomeDef(b).isWater).length;
    // A route worn into the ground, to check it survives.
    const routeAt = map.idx(Math.floor(map.size / 2) + 20, Math.floor(map.size / 2));
    map.wear[routeAt] = 4000;
    map.tracks[routeAt] = 4000;

    director.request('PATRON', 0, 600);
    play(world, director, SEQUENCE_SECONDS);

    const converted = [...map.biome].filter((b) => isWasteland(b)).length;
    const water = [...map.biome].filter((b) => biomeDef(b).isWater).length;
    const bands = WASTELAND_BANDS.map((b) => [...map.biome].filter((x) => x === b).length);
    console.log(`  ${converted}/${n} tiles converted, ${waterBefore} water tiles -> ${water}`);
    console.log(`  bands  glass ${bands[0]}  slag ${bands[1]}  ash ${bands[2]}`
      + `  scorch ${bands[3]}  blight ${bands[4]}`
      + `  boiled ${[...map.biome].filter((x) => x === Biome.Boiled).length}`
      + `  stagnant ${[...map.biome].filter((x) => x === Biome.Stagnant).length}`);

    /*
     * Counted, with no exclusions.
     *
     * This check used to read `!isWasteland(b) && b !== Biome.Mud && b !==
     * Biome.Charred`, and those two exemptions were the bug: water was being
     * converted to ordinary `Mud`, which is living ground, so the map finished
     * at 9,000 of 9,216 tiles and the probe said it was fine. An assertion with
     * an exemption list in it is an assertion that has already been argued with.
     */
    if (converted === n) pass(`every one of ${n} tiles is wasteland — no exemptions`);
    else fail(`${n - converted} tiles are not wasteland`);
    if (water === 0) pass('no water is left anywhere on the board');
    else fail(`${water} water tiles are still there`);

    /*
     * The four corners, by name.
     *
     * Redundant with the count and worth keeping: stopping the wave at a radius
     * that only covers the inscribed circle leaves exactly four green corners,
     * it is the likeliest way this breaks, and a count does not say *which*
     * tiles were missed.
     */
    const last = map.size - 1;
    const corners = [[0, 0], [last, 0], [0, last], [last, last]]
      .map(([x, y]) => [x, y, map.biome[map.idx(x, y)]]);
    console.log(`  corners: ${corners.map(([x, y, b]) =>
      `${x},${y}=${biomeDef(b).name}`).join('  ')}`);
    if (corners.every(([, , b]) => isWasteland(b))) {
      pass('all four literal map corners converted');
    } else fail('a map corner was never reached');
    if (bands.every((count) => count > 0)) pass('all five bands are on the board');
    else fail(`a band is missing: ${bands.join(', ')}`);
    if (bands[0] < bands[4]) pass('and ground zero is the rarest ground on it');
    else fail('the bands are the wrong way round');

    // The ghost of the old map.
    console.log(`  the worn route: wear=${map.wear[routeAt]} tracks=${map.tracks[routeAt]}`);
    if (map.wear[routeAt] > 0 && map.tracks[routeAt] > 0) {
      pass('the routes both armies wore in are still traceable across the glass');
    } else fail('the conversion erased the paths the war made');

    /*
     * And it changed no rules.
     *
     * The whole wasteland is a picture. A movement penalty, a cover value or a
     * hazard would be a mechanic smuggled in under a cosmetic ticket — and
     * there is nobody left for it to apply to.
     */
    const meddling = WASTELAND_BANDS.map(biomeDef)
      .filter((d) => d.speedFactor !== 1 || d.blocksGround || d.propDensity !== 0);
    if (meddling.length === 0) pass('and no band has a speed, a block or a prop density');
    else fail(`${meddling.length} wasteland band(s) affect movement`);

    // The conversion trails the ring rather than leading it.
    const { world: w2, director: d2 } = rig();
    d2.request('PATRON', 0, 600);
    let lagOk = true;
    play(w2, d2, WAVE_AT + 3, (run) => {
      if (!run || run.waveRadius <= 0) return;
      if (run.conversionRadius > run.waveRadius + 1e-6) lagOk = false;
    });
    if (lagOk) pass(`the ground changes behind the ring, never ahead of it (${CONVERSION_LAG}s)`);
    else fail('the wasteland outran the shockwave that is supposed to cause it');
  }

  // --- 10: four views, one frame -------------------------------------------

  console.log('\nfour windows on one apocalypse');
  {
    const { world, director } = rig();
    director.request('PATRON', 0, 600);
    let mismatched = 0;
    let checked = 0;
    play(world, director, SEQUENCE_SECONDS, (run) => {
      if (!run) return;
      checked++;
      /*
       * The wire carries nine values; a page rebuilds the rest. The rounding
       * is exactly what the world server applies, so what is compared is what a
       * client actually receives rather than an idealised copy — including the
       * clock, which is deliberately the one field it does not round. Quantising
       * it to a millisecond was measured putting a client a whole phase ahead of
       * the server on the four frames that land on a boundary.
       */
      const wire = {
        id: run.id, team: run.team, donor: run.donor,
        at: run.elapsed,
        gx: Math.round(run.gx * 10) / 10, gy: Math.round(run.gy * 10) / 10,
        full: run.fullRadius, speed: run.speed,
        carried: run.carried,
      };
      const rebuilt = runFromWire(wire);
      const drift = Math.max(
        Math.abs(rebuilt.waveRadius - run.waveRadius),
        Math.abs(rebuilt.conversionRadius - run.conversionRadius),
        Math.abs(rebuilt.flash - run.flash),
        Math.abs(rebuilt.bloom - run.bloom),
        Math.abs(rebuilt.fall - run.fall),
      );
      if (rebuilt.phase !== run.phase || rebuilt.countdown !== run.countdown || drift > 0) {
        mismatched++;
      }
    });
    console.log(`  ${checked} frames compared, ${mismatched} disagreed`);
    if (mismatched === 0) {
      pass('a replicating page rebuilds the identical frame from the wire');
    } else fail(`${mismatched} frames differ between the director and the wire`);
  }

  // --- 11: one at a time, and not too soon ---------------------------------

  console.log('\none apocalypse, and not on a world that just started');
  {
    const { world, director } = rig();
    const young = director.request('EAGER', 0, 5);
    console.log(`  requested at T+5s of the match: ${young}`);
    if (young === 'held') pass(`a world younger than ${MINIMUM_MATCH_AGE}s holds the order`);
    else fail(`a five-second-old match answered "${young}"`);
    if (director.report === null) pass('and nothing has started yet');
    else fail('the sequence began on a match that had barely begun');
    if (director.pending) pass('the purchase is remembered, not refused');
    else fail('a 25,999-coin gift was thrown away');

    // It fires the moment the match is old enough, without being asked again.
    world.elapsed = MINIMUM_MATCH_AGE + 1;
    director.update(FRAME, world.elapsed);
    console.log(`  at T+${world.elapsed}s: ${director.active ? 'firing' : 'still waiting'}`);
    if (director.active && director.report.donor === 'EAGER') {
      pass('and fires on its own the instant the world is old enough');
    } else fail('the held order never fired');

    const second = director.request('LATE', 1, world.elapsed);
    console.log(`  a second NUKE, mid-sequence: ${second}`);
    if (second === 'carried') pass('a second one is carried, never fired');
    else fail(`a second world-destruction answered "${second}"`);
    if (director.report.id === 1) pass('there is still exactly one sequence running');
    else fail('a second sequence started');

    /*
     * The counter on the result card is mirrored, not tallied here.
     *
     * `LiveFeed` holds the actual entitlements — the list of people who are owed
     * something — and this only reflects its size. Counting in both places
     * double-counted the one gift that goes through both, which is a second
     * NUKE, and a card quoting a number nobody is owed is the failure this whole
     * tier is written against.
     */
    director.setCarried(3);
    console.log(`  ledger says 3 owed: card reads ${director.report.carried}`);
    if (director.report.carried === 3) pass('and the card quotes the feed ledger, not its own tally');
    else fail(`the card reads ${director.report.carried} against a ledger of 3`);
  }

  // --- 12: nothing lands on a dying map ------------------------------------

  console.log('\ngifts bought during the end of the world');
  {
    let spawned = 0;
    let locked = false;
    const feed = new LiveFeed(
      () => { spawned++; return true; },
      () => { spawned++; return true; },
      () => { spawned++; },
      () => { spawned++; },
      () => { spawned++; },
      () => { spawned++; },
      () => { spawned++; },
      () => 'carried',
    );
    feed.locked = () => locked;

    const send = (name, coins, sender) => feed.accept({
      kind: 'gift', team: 0, giftName: name, coins, count: 1, sender, at: Date.now(),
    });

    send('Rose', 1, 'BEFORE');
    for (let i = 0; i < 30; i++) feed.update(DT);
    const normal = spawned;
    console.log(`  before the lock: ${normal} effect(s) resolved`);
    if (normal > 0) pass('an ordinary gift resolves normally');
    else fail('the feed is not spawning at all');

    locked = true;
    send('Rose', 1, 'DURING');
    send('Galaxy', 1000, 'ALSO_DURING');
    for (let i = 0; i < 30; i++) feed.update(DT);
    console.log(`  during the lock: ${spawned - normal} effect(s) resolved, `
      + `${feed.carriedCount} carried`);
    if (spawned === normal) pass('nothing at all lands on a map being annihilated');
    else fail(`${spawned - normal} gifts resolved onto a dying world`);
    if (feed.carriedCount === 2) pass('both are carried to the next world');
    else fail(`${feed.carriedCount} of 2 gifts were carried`);

    const credited = feed.notices.filter((n) => /CARRIED TO NEXT WORLD/.test(n.text));
    console.log(`  credited on screen: ${credited.map((n) => n.text.split(' —')[0]).join(', ')}`);
    if (credited.length === 2) pass('and both donors are named on screen while it happens');
    else fail('a donor paid during the lock and saw nothing');

    const owed = feed.takeCarried();
    if (owed.length === 2 && feed.carriedCount === 0) {
      pass('the next match takes the debt and the ledger clears');
    } else fail('the carried entitlements did not hand over cleanly');
  }

  // --- 13: the decoration cannot reach the war ------------------------------

  console.log('\nnone of it can touch anything');
  {
    const { world, director } = rig();
    const before = [0, 1].reduce((n, t) =>
      n + world.unitsOf(t).length + world.structuresOf(t).length, 0);
    director.request('PATRON', 0, 600);
    play(world, director, SEQUENCE_SECONDS);

    // The epicentre is the middle of the map, whoever sent it.
    const run = director.report;
    const centre = world.map.size / 2;
    console.log(`  epicentre ${run.gx}, ${run.gy} of a ${world.map.size}-tile map`);
    if (run.gx === centre && run.gy === centre) pass('dead centre, not the front and not a base');
    else fail('the epicentre favours somewhere');

    // And a gift from the other side puts it in exactly the same place.
    const other = rig();
    other.director.request('OTHERSIDE', 1, 600);
    const mirror = other.director.report;
    if (mirror.gx === run.gx && mirror.gy === run.gy) {
      pass('and it is the same point whichever side paid for it');
    } else fail('the two sides get different epicentres');

    /*
     * The conversion touched the map arrays and nothing else.
     *
     * Counted rather than asserted empty: dead entities stay in their lists
     * until the next `reap`, so "the board is clear" is a claim about the
     * simulation ticking, not about the apocalypse. What matters here is that
     * nothing was *added* — five bands of wasteland, several thousand converted
     * tiles, and not one new thing for the war to reach.
     */
    const counted = [0, 1].reduce((n, t) =>
      n + world.unitsOf(t).length + world.structuresOf(t).length, 0);
    console.log(`  entities before ${before} / after ${counted}, all dead=${alive(world) === 0}`);
    if (counted <= before) pass('no entity list gained anything from the wasteland');
    else fail(`the apocalypse added ${counted - before} entities to the board`);

    if (typeof world.conversion.takeDamage !== 'function'
      && typeof world.conversion.hp === 'undefined') {
      pass('the conversion has no health and no damage surface');
    } else fail('the terrain conversion can be damaged');

    world.syncViews();
    pass('the depth sort survives the end of the world');
  }

  console.log(problems === 0
    ? '\nit ends the map. nobody won, and nothing was hidden'
    : `\n${problems} PROBLEMS`);
} finally {
  await server.close();
}
