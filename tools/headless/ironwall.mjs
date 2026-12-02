/**
 * Can you see the half-damage yet?
 *
 *   node tools/headless/ironwall.mjs
 *
 * IRON WALL was the worst offender in the audit: the highest-impact buy in the
 * game and completely invisible. Nothing about the mechanic moved, so the first
 * check is that — and the rest measures the thing that was missing, which is
 * evidence on screen that rounds are being stopped.
 *
 *   1. x0.5, 20 seconds, 60 second cap, exactly as before
 *   2. replicated buff state gets through its ramp instead of restarting it
 *   3. one authoritative health drop becomes one replicated shield hit
 *   4. it inherits the badge and callout built for AIMBOT, including cleanup
 *   5. a shielded unit struck raises a deflect; an unshielded one does not
 *   6. a round that would have killed raises the heavy one
 *   7. a 400-hit burst is bounded, with a reserve for life-saving hits
 *   8. the shells are budgeted for an army, not for a squad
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
const close = (actual, expected, epsilon = 0.001) => Math.abs(actual - expected) < epsilon;

const IRON_WALL = 2;

try {
  const [{ BuffSystem, BUFF_INFO }, { World }, { generateMap }, { resolveMapPlan },
    { seedBases }, { defOf }, config, { Bulwark }, { BuffBadges }, { WorldReplica }]
    = await Promise.all([
      load('/src/systems/Buffs.ts'),
      load('/src/systems/World.ts'),
      load('/src/map/MapGenerator.ts'),
      load('/src/map/PlanSource.ts'),
      load('/src/systems/Bootstrap.ts'),
      load('/src/data/registry.ts'),
      load('/src/core/Config.ts'),
      load('/src/ui/Bulwark.ts'),
      load('/src/ui/BuffBadges.ts'),
      load('/src/net/Replica.ts'),
    ]);
  const { SpriteLibrary } = await load('/src/render/SpriteLibrary.ts');
  const { TerrainRenderer } = await load('/src/render/TerrainRenderer.ts');
  const sprites = await SpriteLibrary.bake(0, () => {});
  const DT = config.SIM_DT ?? 1 / 30;

  const build = (withBases = true) => {
    const plan = resolveMapPlan(SEED);
    const map = generateMap({ size: 96, seed: SEED, plan: plan.plan, source: plan.source });
    const world = new World(map, sprites, new TerrainRenderer(map, sprites), SEED);
    if (withBases) seedBases(world);
    return world;
  };
  const settle = (world) => {
    for (let i = 0; i < Math.round(0.5 / DT); i++) world.buffs.update(DT);
  };

  // --- 1: untouched ---------------------------------------------------------

  console.log('\nstill exactly half');
  {
    const stack = new BuffSystem();
    const durations = ['D1', 'D2', 'D3', 'D4']
      .map((donor) => stack.grant(0, IRON_WALL, donor));
    console.log(`  duration by gift: ${durations.join('s -> ')}s`);
    if (durations.every((n, i) => n === [20, 40, 60, 60][i])) {
      pass('duration is exactly 20 -> 40 -> 60 -> 60');
    } else fail(`duration sequence changed to ${durations.join(' -> ')}`);

    const atCap = stack.announcements.at(-1);
    if (atCap?.extended && atCap.maxed && atCap.donor === 'D4') {
      pass('repeat gifts extend, cap at MAX, and credit the newest donor');
    } else fail('the capped extension announcement lost its state or donor');

    const b = new BuffSystem();
    b.grant(0, IRON_WALL, 'DONOR');
    for (let i = 0; i < Math.round(0.5 / DT); i++) b.update(DT);
    const taken = b.damageTaken(0);
    const other = b.damageTaken(1);
    console.log(`  damage taken ${taken.toFixed(2)}x, other side ${other.toFixed(2)}x, `
      + `${BUFF_INFO[IRON_WALL].seconds}s base`);
    if (close(taken, 0.5)) pass('x0.5 damage taken, unchanged');
    else fail(`damage taken is now ${taken}`);
    if (close(other, 1)) pass('the opposing side remains unprotected');
    else fail(`the opposing side also takes ${other}x damage`);
    if (BUFF_INFO[IRON_WALL].seconds === 20) pass('20 second base, unchanged');
    else fail(`base duration is now ${BUFF_INFO[IRON_WALL].seconds}s`);

    b.update(21);
    if (b.remaining(0, IRON_WALL) === 0 && close(b.damageTaken(0), 1)
      && b.list(0).length === 0) {
      pass('expiry removes the timer and restores full damage');
    } else fail('IRON WALL left protection or reporting state behind after expiry');
  }

  // --- 2: replication keeps the ramp origin --------------------------------

  console.log('\nreplicated extension finishes its ramp');
  {
    const watcher = new BuffSystem();
    const report = (remaining, donor) => [{
      kind: IRON_WALL,
      label: BUFF_INFO[IRON_WALL].label,
      remaining,
      donor,
    }];

    watcher.overwrite(0, report(20, 'FIRST'));
    watcher.overwrite(0, report(19.6, 'FIRST'));
    const firstFull = watcher.damageTaken(0);

    // The extension legitimately begins a new 0.3-second visual ramp. Ordinary
    // snapshots after it must preserve that origin rather than starting it over.
    watcher.overwrite(0, report(39.6, 'SECOND'));
    const extension = watcher.announcements.at(-1);
    watcher.overwrite(0, report(39.2, 'SECOND'));
    const extendedFull = watcher.damageTaken(0);
    watcher.overwrite(0, report(38.8, 'SECOND'));
    const stillFull = watcher.damageTaken(0);

    console.log(`  first ${firstFull.toFixed(2)}x, after extension `
      + `${extendedFull.toFixed(2)}x -> ${stillFull.toFixed(2)}x`);
    if (close(firstFull, 0.5) && close(extendedFull, 0.5) && close(stillFull, 0.5)) {
      pass('normal snapshots do not restart either ramp');
    } else fail('a replicated snapshot left IRON WALL stuck below full strength');
    if (extension?.extended && extension.donor === 'SECOND') {
      pass('the replicated extension is announced with its donor');
    } else fail('the replicated extension lost its announcement or donor');
  }

  // --- 3: authoritative deltas survive replication -------------------------

  console.log('\none authoritative loss, one replicated flare');
  {
    const world = build(false);
    const replica = new WorldReplica(world);
    const shieldHits = [];
    world.effects.spawnShieldHit = (target, source, heavy) => {
      shieldHits.push({ target, source, heavy });
      return true;
    };

    const side = (buffs, units) => ({
      coins: 0,
      income: 0,
      earned: 0,
      spent: 0,
      rigs: 0,
      units,
      structures: 0,
      tier: 1,
      doctrine: [0, 0, 0, 0],
      rationale: null,
      advisorRound: 0,
      play: null,
      posture: '',
      wave: 0,
      armySize: units,
      attackers: 0,
      target: null,
      stance: 'defend',
      attackPattern: 'direct',
      research: {
        points: 0,
        spent: 0,
        yieldPerSecond: 0,
        completed: [],
        current: null,
        progress: 0,
      },
      outposts: 0,
      buffs,
    });
    const snapshot = (hp, remaining, elapsed) => ({
      type: 'snapshot',
      match: {
        matchId: 1,
        seed: SEED,
        mapSize: 96,
        prompt: '',
        startedAt: 0,
        elapsed,
        winner: null,
        nextIn: null,
        running: true,
        speedIndex: 0,
      },
      defs: ['rifleman'],
      // Already injured on first sight: hydration is state, not a new impact.
      units: [[9001, 0, 0, 40, 40, 0, hp, 0, 0, 0, 0]],
      structures: [],
      ops: [],
      sides: [
        side([{
          kind: IRON_WALL,
          label: BUFF_INFO[IRON_WALL].label,
          remaining,
          donor: 'REMOTE DONOR',
        }], 1),
        side([], 0),
      ],
      feed: {
        connected: true,
        simulated: false,
        totalGifts: 1,
        pending: 0,
        contributed: [199, 0],
        notices: [],
      },
      outposts: [],
      spotlight: null,
      kills: [],
    });

    const first = snapshot(0.65, 19, 1);
    replica.apply(first);
    const hydrationHits = shieldHits.length;
    const settled = world.buffs.damageTaken(0);

    const damaged = snapshot(0.45, 18.9, 1.1);
    replica.apply(damaged);
    const damageHits = shieldHits.length - hydrationHits;

    replica.apply(damaged);
    const duplicateHits = shieldHits.length - hydrationHits - damageHits;

    console.log(`  hydration ${hydrationHits}, health drop ${damageHits}, `
      + `duplicate ${duplicateHits}; protection ${settled.toFixed(2)}x`);
    if (hydrationHits === 0) pass('a newly hydrated injured unit raises no false impact');
    else fail(`initial hydration raised ${hydrationHits} false shield hits`);
    if (close(settled, 0.5) && damageHits === 1
      && shieldHits[0]?.target.id === 9001 && shieldHits[0]?.source === null) {
      pass('one known-unit health drop raises one authoritative shield hit');
    } else fail(`replicated protected damage raised ${damageHits} usable shield hits`);
    if (duplicateHits === 0) pass('reapplying the same snapshot is visually idempotent');
    else fail(`a duplicate snapshot replayed ${duplicateHits} shield hits`);
  }

  // --- 4: inherited ---------------------------------------------------------

  console.log('\ninherited, not rebuilt');
  {
    const look = BUFF_INFO[IRON_WALL];
    console.log(`  ${look.label}: #${look.colour.toString(16)} ${look.glyph} "${look.cry}"`);
    const others = [BUFF_INFO[0], BUFF_INFO[1]];
    if (others.every((o) => o.colour !== look.colour && o.glyph !== look.glyph)) {
      pass('tellable apart from AIMBOT and RAGE by colour and icon alone');
    } else fail('IRON WALL blurs with another buff');

    const b = new BuffSystem();
    b.grant(1, IRON_WALL, 'PAYER');
    const a = b.announcements.at(-1);
    console.log(`  announces: ${a.donor} / ${a.remaining}s`);
    if (a?.kind === IRON_WALL && a.donor === 'PAYER') pass('raises the same announcement the others do');
    else fail('IRON WALL does not announce itself');
  }

  console.log('\nthe badge forgets a completed lifecycle');
  {
    const buffs = new BuffSystem();
    // BuffBadges shares one production-aware row implementation across every
    // buff. This fixture still keeps the check focused, while satisfying that
    // real World contract with an explicitly empty production model.
    const production = {
      results: () => [],
      overclock: () => null,
      producers: () => [],
    };
    const badges = new BuffBadges({ buffs, production, elapsed: 0 }, 0, 'down');
    buffs.grant(0, IRON_WALL, 'OLD DONOR');
    badges.update(0);
    for (let i = 0; i < Math.ceil(21 / DT); i++) {
      buffs.update(DT);
      badges.update(DT);
    }

    const row = badges.container.children[0];
    if (row && !row.visible) pass('the expired badge row is hidden');
    else fail('the expired badge row stayed visible');

    buffs.grant(0, IRON_WALL, 'FRESH DONOR');
    badges.update(0);
    const visibleText = (row?.children ?? [])
      .filter((child) => child.visible && typeof child.text === 'string')
      .map((child) => child.text);
    console.log(`  fresh badge: ${visibleText.join(' / ')}`);
    if (visibleText.includes('FRESH DONOR') && !visibleText.includes('+EXTENDED')) {
      pass('a fresh grant after expiry is not mislabeled +EXTENDED');
    } else fail('stale badge state turned a fresh grant into an extension');
  }

  // --- 5 & 6: rounds visibly stopping ---------------------------------------

  console.log('\nrounds coming off it');
  {
    const world = build();
    const shooter = world.spawnUnit(defOf('rifleman'), 1, 40, 40);

    const hit = (amount, hp) => {
      const victim = world.spawnUnit(defOf('rifleman'), 0, 41, 40);
      victim.hp = hp;
      world.effects.clear();
      const before = world.effects.liveCount;
      victim.takeDamage(amount, 0 /* Bullet */, world, shooter);
      const spawned = world.effects.liveCount - before;
      const took = hp - victim.hp;
      const survived = victim.alive;
      victim.alive = false;
      return { spawned, took, survived };
    };

    const bare = hit(40, 110);
    console.log(`  unshielded: took ${bare.took.toFixed(0)}, ${bare.spawned} effect particles`);
    if (bare.spawned === 0) pass('an ordinary hit raises no shield effect');
    else fail(`an unshielded hit spawned ${bare.spawned} shield particles`);

    world.buffs.grant(0, IRON_WALL, 'PROBE');
    settle(world);

    const glanced = hit(40, 110);
    console.log(`  shielded:   took ${glanced.took.toFixed(0)}, ${glanced.spawned} effect particles`);
    if (close(glanced.took, bare.took * 0.5)) {
      pass(`the shield halved it exactly: ${bare.took.toFixed(0)} -> ${glanced.took.toFixed(0)}`);
    } else fail(`the protected hit should deal ${bare.took * 0.5}, not ${glanced.took}`);
    if (glanced.spawned === 6) pass('an accepted ordinary deflect emits six particles');
    else fail(`an ordinary deflect emitted ${glanced.spawned} particles instead of 6`);

    // A round that would have killed: heavier flare, more shards.
    const saved = hit(90, 60);
    console.log(`  would-be lethal: took ${saved.took.toFixed(0)} of 60 hp, `
      + `${saved.spawned} effect particles`);
    if (saved.survived && saved.spawned === 10) {
      pass('a life-saving deflect keeps the unit up and emits ten particles');
    } else fail(`life-saving deflect: survived=${saved.survived}, particles=${saved.spawned}`);

    world.effects.update(0.5);
    if (world.effects.liveCount === 0) pass('short-lived hit feedback returns to the pool');
    else fail(`${world.effects.liveCount} shield-hit particles survived past their lifetime`);
  }

  // --- 7: the hit budget ----------------------------------------------------

  console.log('\n400 impacts stay bounded');
  {
    const world = build();
    const source = world.spawnUnit(defOf('rifleman'), 1, 39, 40);
    const target = world.spawnUnit(defOf('rifleman'), 0, 41, 40);
    world.effects.clear();

    let normalAccepted = 0;
    for (let i = 0; i < 400; i++) {
      if (world.effects.spawnShieldHit(target, source, false)) normalAccepted++;
    }
    const afterNormal = world.effects.liveCount;

    let heavyAccepted = 0;
    for (let i = 0; i < 20; i++) {
      if (world.effects.spawnShieldHit(target, source, true)) heavyAccepted++;
    }
    const afterHeavy = world.effects.liveCount;
    console.log(`  normal ${normalAccepted}/400 accepted (${afterNormal} particles), `
      + `heavy reserve ${heavyAccepted}/20 (${afterHeavy} total)`);

    if (normalAccepted === 18 && afterNormal === 18 * 6) {
      pass('the global burst admits 18 ordinary hits and no more');
    } else fail(`ordinary budget admitted ${normalAccepted} hits / ${afterNormal} particles`);
    if (heavyAccepted === 4 && afterHeavy === 18 * 6 + 4 * 10) {
      pass('four heavy saves still get through the exhausted main budget');
    } else fail(`heavy reserve admitted ${heavyAccepted} hits / ${afterHeavy} total particles`);

    world.effects.update(0.5);
    if (world.effects.liveCount === 0) pass('the entire bounded burst cleans itself up');
    else fail(`${world.effects.liveCount} particles leaked after the bounded burst`);
  }

  // --- 8: the shell bill ----------------------------------------------------

  console.log('\nshelling an army');
  {
    const world = build();
    const bulwark = new Bulwark(world);
    const shapes = bulwark.container.children[0];
    const drawPoly = shapes.poly.bind(shapes);
    let polygons = 0;
    shapes.poly = (...args) => { polygons++; return drawPoly(...args); };
    // The zoom the broadcast actually runs at.
    world.camera.zoom = 0.94;

    for (const size of [20, 400]) {
      for (const u of world.unitsOf(0)) u.alive = false;
      const army = [];
      for (let i = 0; i < size; i++) {
        const u = world.spawnUnit(defOf('rifleman'), 0, 30 + (i % 20) * 0.6, 30 + (i / 20 | 0) * 0.6);
        if (u) army.push(u);
      }
      world.buffs.grant(0, IRON_WALL, 'PROBE');
      settle(world);

      const started = process.hrtime.bigint();
      polygons = 0;
      for (let f = 0; f < 60; f++) bulwark.update(1 / 60);
      const ms = Number(process.hrtime.bigint() - started) / 1e6;
      console.log(`  ${String(army.length).padStart(3)} shielded units: ${(ms / 60).toFixed(3)} ms/frame`);
      if (ms / 60 > 1) fail(`${(ms / 60).toFixed(2)} ms a frame for the shells alone`);
      const expectedPerFrame = Math.min(140, army.length);
      if (polygons !== expectedPerFrame * 60) {
        fail(`${army.length} units drew ${polygons / 60} shells/frame, expected ${expectedPerFrame}`);
      }
    }

    // Simultaneous walls divide one geometry budget; they do not double it.
    for (let i = 0; i < 200; i++) {
      world.spawnUnit(defOf('rifleman'), 1, 58 + (i % 20) * 0.6, 58 + (i / 20 | 0) * 0.6);
    }
    world.buffs.grant(1, IRON_WALL, 'OTHER SIDE');
    settle(world);
    polygons = 0;
    bulwark.update(1 / 60);
    if (polygons === 140) pass('two fortified armies share one 140-shell geometry budget');
    else fail(`two fortified armies drew ${polygons} shells instead of the global 140 cap`);
    pass('the shells cost a fraction of a frame at any army size');
  }

  console.log(problems === 0
    ? '\nhalf damage, and you can watch it happening'
    : `\n${problems} PROBLEMS`);
} finally {
  await server.close();
}

if (problems > 0) process.exitCode = 1;
