/**
 * What is the bottom of the broadcast actually looking at?
 *
 *   node tools/headless/camera.mjs
 *   node tools/headless/camera.mjs --seed 88 --minutes 8
 *
 * The lower half's framing has been reported wrong more times than anything else
 * in this project, and every one of those was found by a human watching the
 * stream rather than by anything here. Screenshots are the wrong instrument: the
 * question is not "what is on screen now" but "what share of ten minutes was
 * spent on a building", and no screenshot answers that.
 *
 * So this plays a real match and counts the frames:
 *
 *   · time on something a viewer paid for, when there is anything paid for
 *   · time on a headquarters — the shot where nothing moves
 *   · how many *different* subjects it followed, because a random camera that
 *     keeps choosing the same soldier is not a random camera
 *   · and, with two capital ships forced into contact, whether the lower half
 *     pulls back far enough to hold both hulls in one picture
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
const MINUTES = Number(args.get('minutes') ?? 8);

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
const pct = (n, of) => `${((n / Math.max(1, of)) * 100).toFixed(0)}%`;

try {
  const [{ World }, { AIController }, { PROFILES }, { generateMap },
    { resolveMapPlan }, { seedBases, seedOutposts }, { LiveShots }, config] =
    await Promise.all([
      load('/src/systems/World.ts'),
      load('/src/ai/AIController.ts'),
      load('/src/ai/Profiles.ts'),
      load('/src/map/MapGenerator.ts'),
      load('/src/map/PlanSource.ts'),
      load('/src/systems/Bootstrap.ts'),
      load('/src/live/LiveShots.ts'),
      load('/src/core/Config.ts'),
    ]);
  const { SpriteLibrary } = await load('/src/render/SpriteLibrary.ts');
  const { TerrainRenderer } = await load('/src/render/TerrainRenderer.ts');
  const sprites = await SpriteLibrary.bake(0, () => {});
  const DT = config.SIM_DT ?? 1 / 30;
  const { TILE_W, TILE_H } = config;

  const build = () => {
    const plan = resolveMapPlan(SEED);
    const map = generateMap({ size: 96, seed: SEED, plan: plan.plan, source: plan.source });
    const world = new World(map, sprites, new TerrainRenderer(map, sprites), SEED);
    const flip = ((SEED >>> 3) & 1) === 1;
    const profiles = flip ? [PROFILES[1], PROFILES[0]] : [PROFILES[0], PROFILES[1]];
    const agents = [
      new AIController(world, 0, profiles[0], SEED + 11),
      new AIController(world, 1, profiles[1], SEED + 29),
    ];
    seedBases(world);
    seedOutposts(world);
    world.analyseTerrain();
    return { world, agents, shots: new LiveShots(world) };
  };

  // --- 1: what it spends its time on ------------------------------------------

  console.log(`\nwhere the lower half looks, over ${MINUTES} minutes of war`);
  {
    const { world, agents, shots } = build();
    const { tryDefOf } = await load('/src/data/registry.ts');

    /*
     * Six minutes of war before anything is measured.
     *
     * The first version of this probe started counting at T+0 and dropped a
     * capital ship in at one minute. The ship wiped an army that was ninety
     * seconds old, the match ended at T+98s, and the whole reading came from
     * three camera turns — which is how it reported thirty-nine per cent for a
     * rule set to eighty and looked like a bug in the camera. It was a bug in
     * the measurement.
     */
    const warm = Math.round((6 * 60) / DT);
    for (let i = 0; i < warm; i++) {
      for (const a of agents) a.update(DT);
      world.update(DT);
    }

    const time = new Map();
    const subjects = new Set();
    /*
     * Frames where something paid-for was on the board, and the share of those
     * the camera actually spent on one. Counted only while a gift exists, which
     * is the only condition the rule makes a claim about.
     */
    let giftedAvailable = 0;
    let giftedShown = 0;
    /* The same, restricted to gifts whose fourteen-second badge has expired. */
    let staleAvailable = 0;
    let staleShown = 0;
    /** Frames of those where the caption actually named who paid. */
    let namedStale = 0;
    let frames = 0;
    /* Alternating sides, so neither snowballs and ends the match early. */
    let nextGift = world.elapsed;
    let gifts = 0;
    let lastSubject = '';
    let heldFor = 0;
    let cuts = 0;
    let shortest = Infinity;
    /** Shots that lasted under a second — the ones a viewer reads as a flicker. */
    let flickers = 0;

    const ticks = Math.round((MINUTES * 60) / DT);
    for (let i = 0; i < ticks; i++) {
      for (const a of agents) a.update(DT);
      world.update(DT);
      if (world.winner !== null) break;

      if (world.elapsed >= nextGift) {
        nextGift += 75;
        /*
         * Gifted squads and named machines, and deliberately no capital ships.
         *
         * A ship dropped into a six-minute-old match ends it inside ninety
         * seconds — which is a real finding about the ship, reported by
         * `capital-ops.mjs`, and useless here: it collapses the very window this
         * probe needs to measure a share of screen time over. The capital case
         * has its own section below, where the match is not asked to survive.
         */
        const team = gifts % 2;
        const at = world.rallyPoint(team);
        const def = tryDefOf(gifts % 3 === 0 ? 'lightTank' : 'heavyGunner');
        for (let n = 0; n < 4; n++) {
          const man = world.spawnUnit(def, team, at.gx + n, at.gy);
          if (!man) continue;
          /*
           * Marked exactly as `LiveReinforcements.mark` marks one, and the two
           * fields are the whole point of this probe.
           *
           * It used to write `giftedUntil = elapsed + 40` — nearly three times
           * the real badge — which is why it reported a healthy gift share
           * against a camera that in a real match could not see a gift more
           * than fourteen seconds old. The badge is short here because it is
           * short in the game; the donor's name is what lasts.
           */
          man.giftedUntil = world.elapsed + 14;
          man.boughtBy = `PATRON ${gifts}`;
          // Every third gift carries a commander's name as well, which is the
          // other half of what "gifted" means to this camera.
          if (gifts % 3 === 0 && n === 0) {
            world.heroes.adopt?.(man, { kind: 0, donor: `PATRON ${gifts}` });
          }
        }
        gifts++;
      }

      shots.update(DT);
      const lower = shots.lower;
      frames++;
      time.set(lower.mode, (time.get(lower.mode) ?? 0) + 1);
      if (lower.subject !== 0) subjects.add(lower.subject);

      /*
       * How often the picture actually changes, which is the complaint this
       * probe exists to catch.
       *
       * A camera can pass every share-of-time check above and still be
       * unwatchable if it changes subject sixty times a second — and it did:
       * four men arriving in one pod made the arrival cut flip between them
       * every frame. Shares of time cannot see that. This can.
       */
      /*
       * Keyed on the subject, not on the label.
       *
       * The mode is a caption — the same unit can be reported as `gifted` on one
       * turn and `follow` on the next without the camera moving a pixel. Keying
       * on `mode:subject` counted those relabels as cuts and reported them as
       * flickers, which sent me hunting a camera bug that was a probe bug.
       */
      const now = lower.subject !== 0 ? `unit ${lower.subject}` : lower.mode;
      if (now !== lastSubject) {
        if (lastSubject !== '') {
          cuts++;
          shortest = Math.min(shortest, heldFor);
          if (heldFor < 1) {
            flickers++;
            if (flickers <= 8) {
              console.log(`    [flicker] ${lastSubject} held ${heldFor.toFixed(2)}s -> ${now}`
                );
            }
          }
        }
        lastSubject = now;
        heldFor = 0;
      }
      heldFor += DT;

      let anyGift = false;
      /*
       * And separately: is there a gift whose badge has long since gone out?
       *
       * This is the regression. A camera reading the badge scores perfectly on
       * the line above — it just never has anything to point at once the
       * badges expire, and the share is then measured over a handful of frames
       * around each arrival. Counting the stale window on its own makes the
       * difference visible instead of averaging it away.
       */
      let anyStaleGift = false;
      for (const team of [0, 1]) {
        for (const unit of world.unitsOf(team)) {
          if (!unit.alive) continue;
          if (unit.hero || unit.boughtBy || unit.giftedUntil > world.elapsed
            || unit.def.capital === true) {
            anyGift = true;
            if (unit.giftedUntil <= world.elapsed && unit.age > 30) anyStaleGift = true;
          }
        }
      }
      const onGift = lower.mode === 'gifted' || lower.mode === 'duel';
      if (anyGift) {
        giftedAvailable++;
        if (onGift) giftedShown++;
      }
      if (anyStaleGift) {
        staleAvailable++;
        if (onGift) staleShown++;
        const label = lower.label ?? '';
        if (onGift && /PATRON \d/.test(label)) namedStale++;
      }
    }

    console.log(`  ${(frames * DT).toFixed(0)}s measured, ${gifts} gifts dropped in`);
    for (const [mode, n] of [...time].sort((a, b) => b[1] - a[1])) {
      console.log(`    ${mode.padEnd(8)} ${pct(n, frames).padStart(5)}`);
    }

    const baseShare = (time.get('base') ?? 0) / Math.max(1, frames);
    if (baseShare <= 0.2) pass('the lower half is rarely a photograph of a building');
    else fail(`${pct(time.get('base') ?? 0, frames)} of the match was a static base shot`);

    const giftShare = giftedShown / Math.max(1, giftedAvailable);
    console.log(`  with a gift on the board, it was on one ${pct(giftedShown, giftedAvailable)}`
      + ' of the time');
    if (giftShare >= 0.7) pass('gifts get most of the lower half, as the brief asks');
    else fail(`only ${pct(giftedShown, giftedAvailable)} of gifted time was spent on a gift`);

    /*
     * The one that was actually broken.
     *
     * A gift keeps its badge for fourteen seconds and its life for minutes, and
     * the rule at the top of `LiveShots` is about the life. Measured against a
     * camera that read the badge this was near zero — not because the share
     * logic was wrong but because `gifted()` could no longer see the unit.
     */
    const staleShare = staleShown / Math.max(1, staleAvailable);
    console.log(`  with only a badge-expired gift on the board, it was on one `
      + `${pct(staleShown, staleAvailable)} of the time`
      + ` (${(staleAvailable * DT).toFixed(0)}s of the match)`);
    if (staleAvailable > 0 && staleShare >= 0.7) {
      pass('a gift stays a camera subject long after its badge goes out');
    } else fail(`a gift older than its badge got ${pct(staleShown, staleAvailable)}`);

    console.log(`  and named the viewer who paid on ${pct(namedStale, staleShown)}`
      + ' of those shots');
    if (staleShown > 0 && namedStale / staleShown >= 0.6) {
      pass('and the caption says whose it is');
    } else fail(`only ${pct(namedStale, staleShown)} of gift shots named a donor`);

    console.log(`  distinct subjects followed: ${subjects.size}`);
    if (subjects.size >= 12) pass('it keeps choosing somebody new');
    else fail(`only ${subjects.size} different subjects in ${(frames * DT).toFixed(0)}s`);

    const perMinute = cuts / Math.max(1, (frames * DT) / 60);
    const held = (frames * DT) / Math.max(1, cuts);
    console.log(`  ${cuts} subject changes — one every ${held.toFixed(1)}s`
      + ` (${perMinute.toFixed(1)}/min), shortest ${shortest === Infinity ? 'n/a' : shortest.toFixed(2) + 's'}`);
    if (flickers === 0) pass('no shot lasted under a second');
    else fail(`${flickers} shot(s) lasted under a second — that is the flicker`);
    if (perMinute <= 20) pass('and it holds each subject long enough to read');
    else fail(`${perMinute.toFixed(1)} subject changes a minute is a strobe`);
  }

  // --- 2: two capital ships, one picture --------------------------------------

  console.log('\nand when two capital ships close on each other');
  {
    const { world, agents, shots } = build();
    for (let i = 0; i < Math.round(120 / DT); i++) {
      for (const a of agents) a.update(DT);
      world.update(DT);
    }
    const a = world.spawnCapitalShip(0, 'ADMIRAL A');
    const b = world.spawnCapitalShip(1, 'RIVAL X');
    if (!a || !b) throw new Error('could not put a ship up for each side');

    /*
     * Both camera implementations used to point at the ground coordinate while
     * the hull is rendered at `groundElevation + z`. Prove the ordinary
     * spectator follow and the lower `/live` arrival shot carry that third
     * coordinate before measuring the duel framing below.
     */
    const hullElevation = a.groundElevation + a.z;
    world.director.follow(a.id);
    world.director.update(DT, world);
    const directed = world.camera.target;
    console.log(`  directed follow elevation ${directed.elevation.toFixed(1)}`
      + ` / hull ${hullElevation.toFixed(1)}`);
    if (Math.abs(directed.elevation - hullElevation) < 0.01) {
      pass('the spectator follow camera aims at the hull, not its shadow');
    } else {
      fail(`spectator follow aimed at elevation ${directed.elevation.toFixed(1)}`);
    }

    // Select the ship through the same paid-entity follow path used by the
    // lower half. The ordinary shot rotation may still be inside its four-second
    // hold here, so waiting for its random chooser would test timing, not aim.
    world.spotlight = null;
    shots.take(a, 'ADMIRAL A — CAPITAL SHIP', 'gifted');
    const arrival = shots.update(DT)[1];
    console.log(`  live gifted follow elevation ${(arrival.elevation ?? 0).toFixed(1)}`
      + ` / hull ${hullElevation.toFixed(1)}`);
    if (Math.abs((arrival.elevation ?? 0) - hullElevation) < 0.01) {
      pass('the live gifted-entity camera also aims at the hull');
    } else {
      fail(`live gifted follow aimed at elevation ${(arrival.elevation ?? 0).toFixed(1)}`);
    }
    world.director.setAuto();

    /*
     * Walked together rather than teleported.
     *
     * The camera decides from the *gap* between the hulls, so a duel that begins
     * with both ships already in place would never exercise the widening — which
     * is the part most likely to be wrong.
     */
    const middle = world.map.size / 2;
    let duelFrames = 0;
    let widest = 0;
    let framedBoth = 0;
    let elevatedDuelFrames = 0;
    let sawDuel = false;
    for (let i = 0; i < Math.round(60 / DT); i++) {
      a.ops.stationX = middle - 6;
      a.ops.stationY = middle;
      b.ops.stationX = middle + 6;
      b.ops.stationY = middle;
      for (const ag of agents) ag.update(DT);
      world.update(DT);
      shots.update(DT);
      const lower = shots.lower;
      if (lower.mode !== 'duel') continue;
      sawDuel = true;
      duelFrames++;
      widest = Math.max(widest, lower.span);
      const duelElevation = (
        a.groundElevation + a.z + b.groundElevation + b.z
      ) / 2;
      if (Math.abs(lower.elevation - duelElevation) < 0.1) elevatedDuelFrames++;

      /*
       * The real question: are both hulls inside the frame it chose?
       *
       * Worked out the same way the renderer does — the zoom that fits the span
       * into a 1080x960 half — and then asked whether each ship's centre lands
       * inside that picture with room for its hull.
       */
      const span = lower.span;
      if (span <= 0) continue;
      const zoom = Math.min(1.5, 1080 / (span * TILE_W), 960 / (span * TILE_H));
      const halfW = 1080 / 2 / zoom;
      const halfH = 960 / 2 / zoom;
      const cx = (a.gx - a.gy + b.gx - b.gy) / 2 * (TILE_W / 2);
      const cy = (a.gx + a.gy + b.gx + b.gy) / 2 * (TILE_H / 2);
      const inside = [a, b].every((ship) => {
        const sx = (ship.gx - ship.gy) * (TILE_W / 2);
        const sy = (ship.gx + ship.gy) * (TILE_H / 2);
        // A capital ship is about 256 world pixels of hull at its draw scale.
        return Math.abs(sx - cx) + 128 <= halfW && Math.abs(sy - cy) + 60 <= halfH;
      });
      if (inside) framedBoth++;
    }

    console.log(`  the lower half called it a duel on ${duelFrames} frames,`
      + ` widest span ${widest.toFixed(0)} tiles`);
    if (sawDuel) pass('two capital ships in contact take the lower half');
    else fail('the camera never noticed the two ships fighting');
    if (widest > 20) pass('and it pulls back rather than holding the normal framing');
    else fail(`it never widened past ${widest.toFixed(0)} tiles`);
    console.log(`  both hulls inside the frame on ${pct(framedBoth, duelFrames)} of those frames`);
    if (duelFrames > 0 && framedBoth / duelFrames > 0.9) {
      pass('and both ships are actually in the picture');
    } else {
      fail(`only ${pct(framedBoth, duelFrames)} of duel frames held both hulls`);
    }
    if (duelFrames > 0 && elevatedDuelFrames / duelFrames > 0.9) {
      pass('the duel stays centred at capital-ship altitude');
    } else {
      fail(`only ${pct(elevatedDuelFrames, duelFrames)} of duel frames aimed at the hulls`);
    }
  }

  console.log(problems === 0
    ? '\nthe lower half watches the war and the people paying for it'
    : `\n${problems} check(s) failed`);
} finally {
  await server.close();
}
process.exit(problems === 0 ? 0 : 1);
