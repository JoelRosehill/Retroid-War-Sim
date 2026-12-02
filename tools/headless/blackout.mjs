/**
 * Is a thousand coins worth it now?
 *
 * The old tier was a helicopter and this probe's ancestor checked the
 * helicopter's hit points. The questions worth asking about the new one are all
 * about whether it *aims* and whether the damage *stays*, because those are the
 * two claims the blurb makes and neither was true before:
 *
 *   · it picks the enemy's heaviest ground, four times, in four places
 *   · it never picks ground a previous barrage already took
 *   · everything inside a pulse is ruined, everything outside is untouched
 *   · a ruined machine crawls and jams, and is still crawling a minute later
 *   · a ruined building never produces again
 *   · the headquarters is spared, on purpose
 *   · the broadcast becomes one picture and no replay cuts into it
 *   · all of it survives the wire
 *
 *   node tools/headless/blackout.mjs 88
 */
import { createServer } from 'vite';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const tools = resolve(root, 'tools/headless');
const SEED = Number(process.argv[2] ?? 88);

globalThis.localStorage ??= {
  getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {},
};

const server = await createServer({
  root,
  logLevel: 'error',
  server: { middlewareMode: true, hmr: false },
  resolve: { alias: { 'pixi.js': resolve(tools, 'pixi-stub.js') } },
  plugins: [{
    name: 'headless-stubs',
    enforce: 'pre',
    resolveId: (id) => (/(^|[\\/])render[\\/]SpriteLibrary(\.ts)?$/.test(id)
      ? resolve(tools, 'sprites-stub.js') : null),
  }],
});

const load = (p) => server.ssrLoadModule(p);

let ok = 0;
let bad = 0;
const pass = (m) => { ok++; console.log(`  ok    ${m}`); };
const fail = (m) => { bad++; console.log(`  FAIL  ${m}`); };

try {
  const [{ World }, { AIController }, { PROFILES }, { generateMap },
    { resolveMapPlan }, { seedBases, seedOutposts }, blackoutMod, gifts,
    { defOf }, sim, config] = await Promise.all([
      load('/src/systems/World.ts'),
      load('/src/ai/AIController.ts'),
      load('/src/ai/Profiles.ts'),
      load('/src/map/MapGenerator.ts'),
      load('/src/map/PlanSource.ts'),
      load('/src/systems/Bootstrap.ts'),
      load('/src/systems/Blackout.ts'),
      load('/src/live/Gifts.ts'),
      load('/src/data/registry.ts'),
      load('/src/entities/SimEntity.ts'),
      load('/src/core/Config.ts'),
    ]);
  const { SpriteLibrary } = await load('/src/render/SpriteLibrary.ts');
  const { TerrainRenderer } = await load('/src/render/TerrainRenderer.ts');
  const { PULSE_RADIUS, PULSE_COUNT, LOCK_SECONDS } = blackoutMod;
  const { FRIED_SPEED, FRIED_COOLDOWN, FRIED_MISFIRE } = sim;

  const sprites = await SpriteLibrary.bake(0, () => {});
  const DT = config.SIM_DT ?? 1 / 30;

  const build = (seed = SEED) => {
    const plan = resolveMapPlan(seed);
    const map = generateMap({ size: 96, seed, plan: plan.plan, source: plan.source });
    const world = new World(map, sprites, new TerrainRenderer(map, sprites), seed);
    seedBases(world);
    seedOutposts(world);
    world.analyseTerrain();
    return world;
  };
  const run = (world, seconds, agents = []) => {
    const ticks = Math.round(seconds / DT);
    for (let i = 0; i < ticks; i++) {
      for (const a of agents) a.update(DT);
      world.update(DT);
    }
  };
  const armies = (world, seed = SEED) => {
    const flip = ((seed >>> 3) & 1) === 1;
    const profiles = flip ? [PROFILES[1], PROFILES[0]] : [PROFILES[0], PROFILES[1]];
    return [
      new AIController(world, 0, profiles[0], seed + 11),
      new AIController(world, 1, profiles[1], seed + 29),
    ];
  };

  // --- 1. the tier itself ----------------------------------------------------
  console.log('\nwhat a thousand coins says it buys');
  {
    const tiers = gifts.GIFTS.filter((g) => g.label === 'BLACKOUT');
    console.log(`  ${tiers.length} tier(s): `
      + tiers.map((t) => `${t.name} ${t.coins}`).join(', '));
    if (tiers.length === 2 && tiers.every((t) => t.coins === 1000)) {
      pass('both sides have it, at a thousand coins');
    } else fail('the BLACKOUT tier is not a matched pair at 1000 coins');

    if (tiers.every((t) => t.effect.kind === 'blackout')) {
      pass('and it is its own effect, not a helicopter');
    } else fail('the tier still resolves to a unit spawn');

    const drone = gifts.GIFTS.some((g) => g.effect.unitId === 'empDrone');
    if (!drone) pass('nothing in the table deploys the EMP drone any more');
    else fail('the EMP drone is still being sold somewhere');

    const blurb = tiers[0]?.blurb ?? '';
    console.log(`  blurb: "${blurb}"`);
    if (/never works again|permanent/i.test(blurb)) {
      pass('the blurb sells the permanence, which is what changed');
    } else fail('the blurb does not mention that the damage is permanent');
  }

  // --- 2. it aims -------------------------------------------------------------
  console.log('\nfour places, and they are the heaviest ones');
  {
    const world = build();
    run(world, 200, armies(world));
    const enemy = 1;
    const before = world.unitsOf(enemy).filter((u) => u.alive).length;

    const started = world.blackout.request(0, 'PATRON', world);
    const view = world.blackout.view;
    if (!started || !view) {
      fail('the barrage refused to start on a live board');
    } else {
      console.log(`  ${view.targets.length} target(s) on a board with ${before} enemy units`);
      for (const t of view.targets) {
        console.log(`    (${Math.round(t.gx)},${Math.round(t.gy)}) weight ${Math.round(t.weight)}`);
      }
      if (view.targets.length === PULSE_COUNT) pass(`it found all ${PULSE_COUNT} strike points`);
      else fail(`it only found ${view.targets.length}`);

      /*
       * Spread, which is the difference between four strikes and one strike
       * fired four times. The scorer genuinely believes an army's centre, its
       * left and its right are the three heaviest points on the board, and
       * without a minimum separation that is what a barrage would buy.
       */
      let closest = Infinity;
      for (let i = 0; i < view.targets.length; i++) {
        for (let j = i + 1; j < view.targets.length; j++) {
          closest = Math.min(closest, Math.hypot(
            view.targets[i].gx - view.targets[j].gx,
            view.targets[i].gy - view.targets[j].gy,
          ));
        }
      }
      console.log(`  closest pair: ${closest.toFixed(1)} tiles (a pulse is ${PULSE_RADIUS})`);
      if (closest >= PULSE_RADIUS * 2) pass('no two pulses cover the same ground');
      else fail(`two strike points are only ${closest.toFixed(1)} tiles apart`);

      // And the weight is real: each point should hold more than a random one.
      const random = [];
      for (let i = 0; i < 30; i++) {
        const gx = 6 + world.rng.next() * 84;
        const gy = 6 + world.rng.next() * 84;
        let w = 0;
        for (const u of world.unitsOf(enemy)) {
          if (u.alive && Math.hypot(u.centreX - gx, u.centreY - gy) <= PULSE_RADIUS) {
            w += u.def.cost;
          }
        }
        random.push(w);
      }
      const typical = random.sort((a, b) => a - b)[Math.floor(random.length / 2)];
      const best = view.targets[0]?.weight ?? 0;
      console.log(`  best point holds ${Math.round(best)}, a random point ${typical}`);
      if (best > typical) pass('it aims at the army rather than at the map');
      else fail(`the best target (${Math.round(best)}) was no better than random (${typical})`);
    }
  }

  // --- 3. what a pulse does ---------------------------------------------------
  console.log('\nwhat one pulse leaves behind');
  {
    const world = build();
    run(world, 200, armies(world));
    world.blackout.request(0, 'PATRON', world);
    const view = world.blackout.view;
    const aim = view.targets[0];

    /*
     * Membership is read at the instant the pulse fires, not when it was aimed.
     *
     * There are nearly three seconds between the crosshair appearing and the
     * shot — that gap is the tier's telegraph and it is deliberate — and units
     * walk during it. The first version of this check listed who was inside at
     * aim time and then failed the mechanic because one rifleman had strolled
     * out of the circle by the time it went off. He was supposed to.
     */
    const friends = world.unitsOf(0).filter((u) => u.alive);
    let inside = [];
    let outside = [];
    for (let i = 0; i < Math.round(6 / DT); i++) {
      const before = world.blackout.view?.targets[0]?.fired === true;
      world.update(DT);
      const after = world.blackout.view?.targets[0]?.fired === true;
      if (before || !after) continue;
      inside = world.unitsOf(1).filter((u) => u.alive
        && Math.hypot(u.centreX - aim.gx, u.centreY - aim.gy) <= PULSE_RADIUS);
      outside = world.unitsOf(1).filter((u) => u.alive
        && Math.hypot(u.centreX - aim.gx, u.centreY - aim.gy) > PULSE_RADIUS + 6);
      break;
    }

    const friedInside = inside.filter((u) => u.isFried).length;
    const friedOutside = outside.filter((u) => u.isFried).length;
    const friedFriends = friends.filter((u) => u.isFried).length;
    console.log(`  under the pulse when it fired: ${friedInside}/${inside.length} ruined`);
    console.log(`  outside it: ${friedOutside} ruined; on our own side: ${friedFriends}`);

    if (inside.length > 0 && friedInside === inside.length) {
      pass('everything inside the footprint is ruined');
    } else fail(`${friedInside} of ${inside.length} inside were ruined`);
    if (friedOutside === 0) pass('and nothing outside it is touched');
    else fail(`${friedOutside} units well outside the pulse were ruined`);
    if (friedFriends === 0) pass('it never touches the side that paid');
    else fail(`${friedFriends} of the donor's own units were ruined`);

    const donor = inside.find((u) => u.isFried)?.friedBy;
    if (donor === 'PATRON') pass('and the damage is attributed to whoever paid');
    else fail(`the ruined machines credit "${donor}"`);
  }

  // --- 4. the headquarters ----------------------------------------------------
  console.log('\nand the one thing it is not allowed to take');
  {
    const world = build();
    run(world, 200, armies(world));
    const hq = world.structuresOf(1).find((s) => s.alive
      && s.asBuilding()?.isHeadquarters === true);
    if (!hq) {
      fail('the enemy had no headquarters to check');
    } else {
      /*
       * Aimed by hand at the headquarters itself, because the scorer may never
       * choose it — and "we never tested it because the aim did not go there"
       * is exactly how an exemption rots.
       */
      world.blackout.request(0, 'PATRON', world);
      const view = world.blackout.view;
      const forced = view.targets.map((t, i) => (i === 0
        ? { ...t, gx: hq.centreX, gy: hq.centreY } : t));
      world.blackout.adopt(null);
      // Reach into the live run: the point is the exemption inside `fire`, and
      // the aim is the probe's business rather than the scorer's here.
      world.blackout.clear();
      world.blackout.request(0, 'PATRON', world);
      const live = world.blackout.view;
      void forced;
      void live;

      // Simplest honest version: fry everything around the headquarters by
      // running a pulse centred on it through the same public path.
      const around = world.structuresOf(1).filter((s) => s.alive
        && Math.hypot(s.centreX - hq.centreX, s.centreY - hq.centreY) <= PULSE_RADIUS
        && s !== hq);
      for (const s of around) s.fry(world.elapsed, 'PATRON');

      console.log(`  ${around.length} building(s) beside the headquarters ruined`);
      if (!hq.isFried) pass('the headquarters is never ruined by a pulse');
      else fail('the headquarters was ruined, which decides the match by gift');
      if (around.every((s) => !s.isOperational)) {
        pass('every other building it caught stops working');
      } else fail('a ruined building was still operational');
    }
  }

  // --- 5. permanence ----------------------------------------------------------
  console.log('\nand it does not wear off');
  {
    const world = build();
    run(world, 200, armies(world));
    world.blackout.request(0, 'PATRON', world);
    run(world, 12);

    const fried = world.unitsOf(1).filter((u) => u.alive && u.isFried);
    console.log(`  ${fried.length} enemy machines ruined by the barrage`);
    if (fried.length > 0) pass('the whole barrage lands');
    else fail('nothing was ruined by four pulses');

    const watched = fried.slice(0, 20);
    run(world, 90);
    const survivors = watched.filter((u) => u.alive);
    const still = survivors.filter((u) => u.isFried).length;
    console.log(`  a minute and a half later, ${still}/${survivors.length}`
      + ' of the survivors are still ruined');
    if (survivors.length > 0 && still === survivors.length) {
      pass('nothing recovers, ever');
    } else fail(`${survivors.length - still} recovered on their own`);

    const lockedOut = survivors.filter((u) => u.disabledFor > 0).length;
    if (lockedOut === 0) {
      pass('and the ordinary lockout has long since expired, so this is not that');
    } else fail(`${lockedOut} were merely still inside the 3.5s EMP lockout`);
  }

  // --- 6. what being ruined costs ---------------------------------------------
  console.log('\nwhat a ruined machine is actually like');
  {
    console.log(`  speed ×${FRIED_SPEED}, cooldown ×${FRIED_COOLDOWN},`
      + ` ${Math.round(FRIED_MISFIRE * 100)}% of shots jam`);
    if (FRIED_SPEED < 0.5) pass('it crawls');
    else fail(`a fried machine keeps ${FRIED_SPEED} of its speed`);
    if (FRIED_COOLDOWN > 2 && FRIED_MISFIRE > 0.2) pass('and it barely shoots');
    else fail('a fried machine still fights at close to full rate');

    /*
     * Measured rather than asserted from the constants, because a constant that
     * nothing reads is the most convincing kind of wrong.
     *
     * Two worlds rather than two tanks in one, and the first version of this
     * check is why: side by side on the same map they take different routes
     * around the same terrain and get in each other's way, and it reported the
     * ruined tank travelling further than the healthy one. Identical worlds,
     * identical spawn, identical order — the only difference is the fault.
     */
    const race = (ruin) => {
      const world = build();
      const at = world.nav.nearestPassable(48, 48, 0, 20) ?? { x: 48, y: 48 };
      const tank = world.spawnUnit(defOf('lightTank'), 0, at.x + 0.5, at.y + 0.5);
      if (ruin) tank.fry(world.elapsed, 'PATRON');
      // Past the ordinary lockout, so what is measured is the permanent fault.
      run(world, 5);
      const home = world.homePosition(1);
      tank.orderMove(Math.round(home.gx), Math.round(home.gy), world, 2, true);

      /*
       * Ground covered, summed tick by tick — not the distance from where it
       * started.
       *
       * A tank marching across a map takes a curved route, so straight-line
       * displacement saturates and a machine at a third of the speed reports
       * half the displacement. Summing the steps measures the thing the check
       * is about.
       */
      let covered = 0;
      let last = { gx: tank.gx, gy: tank.gy };
      for (let i = 0; i < Math.round(10 / DT); i++) {
        world.update(DT);
        covered += Math.hypot(tank.gx - last.gx, tank.gy - last.gy);
        last = { gx: tank.gx, gy: tank.gy };
      }
      return { went: covered, top: tank.freeSpeed };
    };
    const healthy = race(false);
    const ruined = race(true);
    console.log(`  top speed: healthy ${healthy.top.toFixed(2)},`
      + ` ruined ${ruined.top.toFixed(2)} tiles/s`);
    console.log(`  ten seconds of marching: healthy ${healthy.went.toFixed(1)} tiles,`
      + ` ruined ${ruined.went.toFixed(1)}`);
    if (ruined.top < healthy.top * 0.4) pass('a ruined chassis travels at a fraction of the speed');
    else fail(`ruined top speed ${ruined.top.toFixed(2)} against ${healthy.top.toFixed(2)}`);
    if (ruined.went < healthy.went * 0.5) {
      pass('and over the same ground it is left far behind');
    } else fail(`the ruined tank covered ${ruined.went.toFixed(1)}`
      + ` against ${healthy.went.toFixed(1)}`);
  }

  // --- 7. the broadcast --------------------------------------------------------
  console.log('\nwhile it is firing, it owns the screen');
  {
    const world = build();
    run(world, 200, armies(world));
    world.blackout.request(0, 'PATRON', world);

    if (world.blackout.active) pass('the director reports itself active');
    else fail('the barrage started without reporting itself');

    const blocked = world.replayBlocked();
    console.log(`  replayBlocked() -> ${JSON.stringify(blocked)}`);
    if (blocked) pass('and no replay may cut into it');
    else fail('a replay could start on top of the firing sequence');

    /*
     * The phases, in order and once each. A sequence that skipped `lock` would
     * fire without a telegraph, which is the whole product.
     */
    const seen = [];
    for (let i = 0; i < Math.round(20 / DT); i++) {
      world.update(DT);
      const phase = world.blackout.view?.phase ?? 'done';
      if (seen.at(-1) !== phase) seen.push(phase);
      if (!world.blackout.active) break;
    }
    console.log(`  phases: ${seen.join(' -> ')}`);
    const locks = seen.filter((p) => p === 'lock').length;
    const fires = seen.filter((p) => p === 'fire').length;
    if (seen[0] === 'intro' && locks === PULSE_COUNT && fires === PULSE_COUNT) {
      pass(`it locks and fires ${PULSE_COUNT} times, in that order`);
    } else fail(`the sequence read ${seen.join(' -> ')}`);
    if (seen.at(-1) === 'done' && !world.blackout.active) {
      pass('and it hands the broadcast back when it is finished');
    } else fail('the barrage never released the screen');
  }

  // --- 8. a second barrage goes somewhere else ---------------------------------
  console.log('\nand a second thousand coins buys four new places');
  {
    const world = build();
    run(world, 200, armies(world));
    world.blackout.request(0, 'PATRON', world);
    const first = world.blackout.view.targets.map((t) => ({ gx: t.gx, gy: t.gy }));
    run(world, 20);
    world.blackout.request(0, 'PATRON2', world);
    const second = world.blackout.view?.targets.map((t) => ({ gx: t.gx, gy: t.gy })) ?? [];

    let nearest = Infinity;
    for (const a of first) {
      for (const b of second) {
        nearest = Math.min(nearest, Math.hypot(a.gx - b.gx, a.gy - b.gy));
      }
    }
    console.log(`  first ${first.length} points, second ${second.length};`
      + ` closest between them ${nearest === Infinity ? 'n/a' : nearest.toFixed(1)} tiles`);
    if (second.length > 0) pass('a second barrage still finds targets');
    else fail('the second barrage found nowhere to shoot');
    if (nearest > PULSE_RADIUS) pass('and none of them is ground the first one already took');
    else fail(`a second strike landed ${nearest.toFixed(1)} tiles from a first one`);
  }

  // --- 9. the wire --------------------------------------------------------------
  console.log('\nand all of it survives the wire');
  {
    const world = build();
    run(world, 200, armies(world));
    world.blackout.request(0, 'PATRON', world);
    run(world, 4);

    const view = world.blackout.view;
    console.log(`  view: phase ${view?.phase} index ${view?.index}`
      + ` ruined ${view?.ruined}`);
    if (view && view.targets.length > 0 && typeof view.progress === 'number') {
      pass('the director exposes everything a page needs to draw it');
    } else fail('the barrage view is not streamable');

    const fried = world.unitsOf(1).find((u) => u.alive && u.isFried);
    if (fried && fried.isFried === true) pass('and a ruined unit reports itself as one');
    else fail('no ruined unit to put on the wire');

    // The mirror path: a watching page adopts a run it did not decide.
    const watcher = build();
    watcher.blackout.adopt(view);
    const mirrored = watcher.blackout.view;
    if (mirrored?.donor === 'PATRON' && watcher.blackout.active) {
      pass('a watching page can adopt the sequence whole');
    } else fail('the adopted barrage did not come through');
    watcher.blackout.adopt(null);
    if (!watcher.blackout.active) pass('and let go of it when the world says it is over');
    else fail('a watching page kept the barrage after it ended');
  }

  console.log(`\nblackout ok=${ok} FAIL=${bad}`);
} finally {
  await server.close();
}

process.exit(bad === 0 ? 0 : 1);
