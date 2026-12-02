/**
 * Does OVERCLOCK buy exactly the production surge it promises, and can a
 * watching page tell the same truthful story?
 *
 *   node tools/headless/overclock.mjs
 *
 * This is deliberately a headless integration probe. It exercises the paid
 * LiveFeed path, the real buff and production systems, and (below) the compact
 * snapshot/replica contract. Pixi is replaced with the repository's recording
 * stub, so assertions inspect state, events and pooled display objects rather
 * than browser pixels.
 */
import { createServer } from 'vite';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');

globalThis.localStorage ??= {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
  clear: () => {},
};

let reducedMotion = false;
globalThis.matchMedia = () => ({
  get matches() { return reducedMotion; },
  media: '(prefers-reduced-motion: reduce)',
  onchange: null,
  addListener: () => {},
  removeListener: () => {},
  addEventListener: () => {},
  removeEventListener: () => {},
  dispatchEvent: () => false,
});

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
const load = (path) => server.ssrLoadModule(path);

let problems = 0;
const pass = (line) => console.log(`  ok    ${line}`);
const fail = (line) => { problems++; console.log(`  FAIL  ${line}`); };
const close = (actual, expected, epsilon = 1e-6) => Math.abs(actual - expected) <= epsilon;
const expect = (condition, good, bad = good) => (condition ? pass(good) : fail(bad));

// BuffKind is a const enum and therefore erased by Vite's TypeScript transform.
const OVERCLOCK = 3;
const SEED = Number(process.env.SEED ?? 4471);

try {
  const [buffModule, { ProductionSystem }, { LiveFeed }, { giftFor }, { defOf },
    { World }, { generateMap }, { resolveMapPlan }, { WorldReplica },
    { BuffBadges }, { BuffAnnounce }, { Overclock, OVERCLOCK_PALETTE },
    { OverclockAudio }, { LiveShots }]
    = await Promise.all([
      load('/src/systems/Buffs.ts'),
      load('/src/systems/ProductionSystem.ts'),
      load('/src/live/LiveFeed.ts'),
      load('/src/live/Gifts.ts'),
      load('/src/data/registry.ts'),
      load('/src/systems/World.ts'),
      load('/src/map/MapGenerator.ts'),
      load('/src/map/PlanSource.ts'),
      load('/src/net/Replica.ts'),
      load('/src/ui/BuffBadges.ts'),
      load('/src/ui/BuffAnnounce.ts'),
      load('/src/ui/Overclock.ts'),
      load('/src/ui/OverclockAudio.ts'),
      load('/src/live/LiveShots.ts'),
    ]);
  const {
    BuffSystem, BUFF_INFO, BUFF_MAX_MULTIPLE, BUFF_RAMP_IN, BUFF_RAMP_OUT,
  } = buffModule;
  const { SpriteLibrary } = await load('/src/render/SpriteLibrary.ts');
  const { TerrainRenderer } = await load('/src/render/TerrainRenderer.ts');
  const sprites = await SpriteLibrary.bake(0, () => {});

  const build = () => {
    const plan = resolveMapPlan(SEED);
    const map = generateMap({ size: 96, seed: SEED, plan: plan.plan, source: plan.source });
    return new World(map, sprites, new TerrainRenderer(map, sprites), SEED);
  };

  const firstBuildable = (world, def) => {
    for (let gy = 1; gy < world.map.size - def.fh - 1; gy++) {
      for (let gx = 1; gx < world.map.size - def.fw - 1; gx++) {
        if (world.map.footprintOnBuildableTerrain(gx, gy, def.fw, def.fh)) {
          return { gx, gy };
        }
      }
    }
    throw new Error(`no buildable footprint for ${def.id}`);
  };

  const visibleText = (rootNode) => {
    const found = [];
    const visit = (node) => {
      if (node?.visible === false) return;
      if (typeof node?.text === 'string' && node.text.length > 0) found.push(node.text);
      for (const child of node?.children ?? []) visit(child);
    };
    visit(rootNode);
    return found;
  };

  const listenToAudio = (audio) => {
    const cues = [];
    Reflect.set(audio, 'context', { state: 'running', close: async () => {} });
    Reflect.set(audio, 'sound', (_context, cue) => cues.push(cue));
    return cues;
  };

  /** A cheap real ProductionSystem host, with deterministic producer/unit ids. */
  const productionHost = ({ producers = [[], []], rejectSpawn = false } = {}) => {
    let nextUnitId = 10_000;
    const spawned = [];
    const world = {
      elapsed: 0,
      structuresOf: (team) => producers[team],
      research: { isUnlocked: () => true },
      economy: { trySpend: () => true },
      nav: { passable: () => true },
      rallyPoint: () => ({ gx: 50, gy: 50 }),
      spawnUnit: (def, team, gx, gy) => {
        if (rejectSpawn) return null;
        const unit = {
          id: nextUnitId++, def, team, gx, gy,
          orderMove: () => {},
        };
        spawned.push(unit);
        return unit;
      },
    };
    world.buffs = new BuffSystem(() => world.elapsed);
    world.production = new ProductionSystem(world);
    return { world, spawned, producers };
  };

  const producer = (id, team, { operational = true, queue = [], timer = 0 } = {}) => {
    const row = {
      id,
      team,
      def: defOf('barracks'),
      alive: true,
      buildProgress: operational ? 1 : 0.5,
      disabledFor: 0,
      queue: [...queue],
      queueTimer: timer,
      fw: 2,
      fh: 3,
      centreX: 20 + id,
      centreY: 20 + id,
      asBuilding() { return this.def; },
    };
    Object.defineProperty(row, 'isOperational', {
      enumerable: true,
      get() {
        return this.alive && this.buildProgress >= 1 && this.disabledFor <= 0;
      },
    });
    return row;
  };

  const lineState = (production, team) => {
    const views = production.producers(team);
    return {
      activeLines: views.filter((view) => view.active).length,
      waiting: !views.some((view) => view.operational),
    };
  };

  // --- 1: paid ingress, exact duration, and one coalesced combo event --------

  console.log('\npaid time is literal and coalesced');
  {
    const moneyGun = giftFor('Money Gun', 500);
    const starMap = giftFor('Star Map Polaris', 500);
    expect(
      moneyGun.team === 0 && moneyGun.effect.kind === 'buff'
        && moneyGun.effect.buff === OVERCLOCK
        && starMap.team === 1 && starMap.effect.kind === 'buff'
        && starMap.effect.buff === OVERCLOCK,
      'Money Gun and Star Map Polaris map to opposite-side OVERCLOCK',
      'the two 500-coin gifts no longer map to opposite-side OVERCLOCK',
    );

    const buffs = new BuffSystem();
    const durations = ['ONE', 'TWO', 'THREE', 'FOUR']
      .map((donor) => buffs.grant(0, OVERCLOCK, donor));
    console.log(`  separate gifts: ${durations.join('s -> ')}s`);
    expect(
      durations.every((seconds, index) => seconds === [30, 60, 90, 90][index]),
      'four separate payloads give exactly 30 -> 60 -> 90 -> 90',
      `separate payloads changed duration to ${durations.join(' -> ')}`,
    );
    const held = buffs.announcements.at(-1);
    expect(
      held?.maxHeld === true && held.maxed === true && held.extended === true
        && held.added === 0 && held.donor === 'FOUR',
      'a paid repeat at the cap is an explicit MAX HELD event',
      'the fourth paid payload disappeared at the 90-second cap',
    );

    const combo = new BuffSystem();
    const comboDuration = combo.grant(0, OVERCLOCK, 'COMBO', 3);
    const comboEvent = combo.announcements.at(-1);
    expect(
      comboDuration === 90 && combo.announcements.length === 1
        && comboEvent?.repeatCount === 3 && comboEvent.added === 90
        && comboEvent.contributorCount === 1,
      'a three-count combo buys 90s in one contribution/callout event',
      `count:3 produced ${comboDuration}s and ${combo.announcements.length} events`,
    );

    const feedBuffs = new BuffSystem();
    const feedCalls = [];
    const feed = new LiveFeed(
      () => true,
      () => true,
      () => {},
      (team, kind, donor, repeatCount) => {
        feedCalls.push({ team, kind, donor, repeatCount });
        feedBuffs.grant(team, kind, donor, repeatCount);
      },
    );
    feed.accept({
      kind: 'gift', team: 1, giftName: 'Money Gun', coins: 500,
      count: 3, sender: 'TRIPLE', at: 0,
    });
    feed.accept({
      kind: 'gift', team: 0, giftName: 'Star Map Polaris', coins: 500,
      count: 1, sender: 'SINGLE', at: 0,
    });
    feed.update(1);
    expect(
      feedCalls.length === 2
        && feedCalls[0]?.team === 0 && feedCalls[0]?.repeatCount === 3
        && feedCalls[1]?.team === 1 && feedCalls[1]?.repeatCount === 1
        && feedBuffs.remaining(0, OVERCLOCK) === 90
        && feedBuffs.remaining(1, OVERCLOCK) === 30,
      'LiveFeed preserves paid combo count while coalescing each payload',
      `LiveFeed callbacks=${JSON.stringify(feedCalls)}, durations=`
        + `${feedBuffs.remaining(0, OVERCLOCK)}/${feedBuffs.remaining(1, OVERCLOCK)}`,
    );
    expect(
      feed.totalGifts === 4
        && feed.contributed[0] === 1500 && feed.contributed[1] === 500,
      'gift totals, team routing and buff duration agree on the paid counts',
      `feed totals disagree: gifts=${feed.totalGifts}, coins=${feed.contributed.join('/')}`,
    );
  }

  // --- 2: 3x, one run ramp, no multiplier stacking --------------------------

  console.log('\nfull 3x, with one ramp per uninterrupted run');
  {
    const buffs = new BuffSystem();
    buffs.grant(0, OVERCLOCK, 'RAMP');
    const atStart = buffs.production(0);
    buffs.update(BUFF_RAMP_IN / 2);
    const halfway = buffs.production(0);
    buffs.update(BUFF_RAMP_IN / 2);
    const settled = buffs.production(0);
    buffs.grant(0, OVERCLOCK, 'EXTENDER');
    const afterExtension = buffs.production(0);

    console.log(`  ramp ${atStart.toFixed(2)}x -> ${halfway.toFixed(2)}x -> `
      + `${settled.toFixed(2)}x; extension ${afterExtension.toFixed(2)}x`);
    expect(
      close(atStart, 1) && close(halfway, 2) && close(settled, 3),
      `fresh activation ramps 1x -> 2x -> 3x in ${BUFF_RAMP_IN}s`,
      `fresh ramp was ${atStart} -> ${halfway} -> ${settled}`,
    );
    expect(
      close(afterExtension, 3),
      'extension changes duration only; settled production stays continuously 3x',
      `extension replayed ramp-in and dropped production to ${afterExtension}x`,
    );

    // Put this same uninterrupted run in its last half-second.
    buffs.update(buffs.remaining(0, OVERCLOCK) - BUFF_RAMP_OUT / 2);
    const fading = buffs.production(0);
    buffs.update(BUFF_RAMP_OUT / 2);
    const expired = buffs.production(0);
    expect(
      close(fading, 2) && close(expired, 1) && buffs.remaining(0, OVERCLOCK) === 0,
      `the final ${BUFF_RAMP_OUT}s ramps out and expiry restores 1x`,
      `ramp-out/expiry read ${fading}x -> ${expired}x`,
    );

    const scope = new BuffSystem();
    scope.grant(0, OVERCLOCK, 'SCOPE', 3);
    scope.update(BUFF_RAMP_IN);
    expect(
      close(scope.production(0), 3) && close(scope.production(1), 1)
        && close(scope.accuracyFloor(0), 0)
        && close(scope.fireRate(0), 1)
        && close(scope.speed(0), 1)
        && close(scope.damageTaken(0), 1),
      'OVERCLOCK changes only its own side\'s production multiplier',
      'OVERCLOCK leaked into the other side, weapons, movement or damage',
    );
    expect(
      BUFF_INFO[OVERCLOCK].seconds === 30 && BUFF_MAX_MULTIPLE === 3,
      'base duration is 30s and the shared cap multiple is exactly three',
      `duration/cap constants changed to ${BUFF_INFO[OVERCLOCK].seconds}/${BUFF_MAX_MULTIPLE}`,
    );
  }

  // --- 3: real queue work, active/waiting truth, completion accounting -------

  console.log('\nreal production queues tell the truth');
  {
    const alpha = producer(101, 0, { queue: ['rifleman'], timer: 10 });
    const disabled = producer(102, 0, { operational: false, queue: ['rifleman'], timer: 10 });
    const idle = producer(103, 0);
    const bravo = producer(201, 1, { queue: ['rifleman'], timer: 10 });
    const host = productionHost({ producers: [[alpha, disabled, idle], [bravo]] });
    const { world } = host;

    world.buffs.grant(0, OVERCLOCK, 'LINE ONE');
    world.buffs.update(BUFF_RAMP_IN);
    world.elapsed = BUFF_RAMP_IN;
    world.production.update(1);

    expect(
      close(alpha.queueTimer, 7) && close(bravo.queueTimer, 9)
        && close(disabled.queueTimer, 10),
      'one producer-second consumes 3 build-seconds; baseline consumes 1; disabled consumes 0',
      `queue timers are alpha=${alpha.queueTimer}, bravo=${bravo.queueTimer}, disabled=${disabled.queueTimer}`,
    );
    /*
     * Two lines working, not one, and the third producer is the reason.
     *
     * `idle` was created with an empty queue and used to stay that way, which
     * is what the tier's whole failure was: an operational factory with nothing
     * in it, being offered a multiplier. It is now loaded by the run itself on
     * the first tick, so it consumes its own three build-seconds and bypasses
     * two of them exactly as `alpha` does. Four is the arithmetic being checked
     * and the change from two is the fix. See `ProductionSystem.flood`.
     */
    const active = world.production.overclock(0);
    expect(
      close(active?.savedBuildSeconds ?? -1, 4),
      'two loaded lines bypass two baseline seconds each',
      `pre-completion report is units=${active?.unitsDeployed}, saved=${active?.savedBuildSeconds}`,
    );
    expect(
      active !== null && active.granted > 0,
      'and the run says how many of those it put in the queue itself',
      `the run granted ${active?.granted} units`,
    );
    expect(
      lineState(world.production, 0).activeLines === 2
        && lineState(world.production, 0).waiting === false,
      'every operational producer is a working line while a run is on',
      `line state is ${JSON.stringify(lineState(world.production, 0))}`,
    );

    disabled.queueTimer = 10;
    idle.buildProgress = 0.5;
    alpha.queue.length = 0;
    world.production.update(1);
    /*
     * Emptied by hand, and full again a tick later.
     *
     * This assertion used to be the opposite — that an emptied factory stays
     * empty and is credited nothing — and it was the probe faithfully recording
     * the bug. Under a live run a producing building cannot be idle: that is
     * the product, and a factory that could still be drained while somebody was
     * paying for it would be the old tier again.
     */
    expect(
      alpha.queue.length > 0 && lineState(world.production, 0).activeLines >= 1,
      'a line emptied mid-run is refilled rather than left standing',
      `alpha holds ${alpha.queue.length} after being emptied`,
    );

    alpha.buildProgress = 0.5;
    expect(
      lineState(world.production, 0).activeLines === 0
        && lineState(world.production, 0).waiting === true,
      'zero operational producers truthfully reports waiting',
      `no-operational-producer state is ${JSON.stringify(lineState(world.production, 0))}`,
    );

    // Resume the same half-built item: OVERCLOCK must spend its remaining timer,
    // never replace it with the definition's full build time.
    alpha.buildProgress = 1;
    alpha.queue.push('rifleman');
    alpha.queueTimer = 1.25;
    world.production.update(0.25);
    expect(
      close(alpha.queueTimer, 0.5),
      'an already-part-built queue item accelerates without resetting',
      `half-built item was reset or consumed incorrectly (${alpha.queueTimer}s left)`,
    );

    world.elapsed = 12.5;
    const spawnedBefore = host.spawned.length;
    const deployedBefore = world.production.overclock(0)?.unitsDeployed ?? -1;
    world.production.update(0.2);
    const event = world.production.events.at(-1);
    const afterUnit = world.production.overclock(0);
    /*
     * Measured as a delta, because the run is no longer the only thing putting
     * units in queues — it is putting them there itself. What the check is
     * about is unchanged: a deployment is counted when and only when a unit
     * really came out, one for one with a spawn.
     */
    expect(
      host.spawned.length - spawnedBefore === 1
        && (afterUnit?.unitsDeployed ?? -1) - deployedBefore === 1,
      'only a real spawned unit increments the deployment count',
      `spawn/accounting mismatch: spawned=${host.spawned.length - spawnedBefore},`
      + ` counted=${(afterUnit?.unitsDeployed ?? -1) - deployedBefore}`,
    );
    expect(
      event?.at === 12.5 && event.team === 0 && event.producerId === alpha.id
        && event.entityId === host.spawned.at(-1)?.id
        && event.overclockRunId === afterUnit?.runId,
      'completion event carries sim time, team, producer id, unit entity id and run id',
      `completion event is ${JSON.stringify(event)}`,
    );

    const savedBeforeExpiry = afterUnit?.savedBuildSeconds ?? 0;
    world.buffs.update(200);
    world.elapsed = 212.5;
    world.production.update(0);
    world.production.update(0);
    const results = world.production.results(0);
    expect(
      world.production.overclock(0) === null && results.length === 1
        && results[0]?.endedAt === 212.5
        && results[0]?.unitsDeployed === 1
        && close(results[0]?.savedBuildSeconds ?? -1, savedBeforeExpiry),
      'expiry emits one immutable result and repeated updates do not duplicate it',
      `expiry state active=${JSON.stringify(world.production.overclock(0))}, results=${JSON.stringify(results)}`,
    );

    world.elapsed = 220;
    world.buffs.grant(0, OVERCLOCK, 'FRESH');
    const fresh = world.production.overclock(0);
    expect(
      fresh?.runId !== results[0]?.runId && fresh?.unitsDeployed === 0
        && fresh.savedBuildSeconds === 0 && fresh.contributorCount === 1
        && fresh.latestDonor === 'FRESH',
      'a fresh post-expiry grant starts a clean run and history remains separate',
      `fresh run retained stale accounting: ${JSON.stringify(fresh)}`,
    );
  }

  // --- 4: donor history and bounded forty-line load -------------------------

  console.log('\nforty factories stay bounded');
  {
    const factories = Array.from({ length: 40 }, (_, index) => producer(
      500 + index,
      0,
      { queue: Array(5).fill('rifleman'), timer: defOf('rifleman').buildTime },
    ));
    const host = productionHost({ producers: [factories, []] });
    const { world } = host;
    world.buffs.grant(0, OVERCLOCK, 'A');
    world.buffs.grant(0, OVERCLOCK, 'B');
    world.buffs.grant(0, OVERCLOCK, 'C');
    world.buffs.update(BUFF_RAMP_IN);
    world.elapsed = BUFF_RAMP_IN;

    const run = world.production.overclock(0);
    expect(
      run?.latestDonor === 'C' && run.contributorCount === 3,
      'run credit is the latest donor plus two prior distinct contributors',
      `contributor history is donor=${run?.latestDonor}, count=${run?.contributorCount}`,
    );

    const started = process.hrtime.bigint();
    const TICKS = 120;
    for (let tick = 0; tick < TICKS; tick++) {
      world.elapsed += 1 / 30;
      world.production.update(1 / 30);
    }
    const msPerTick = Number(process.hrtime.bigint() - started) / 1e6 / TICKS;
    const sequences = world.production.events.map((event) => event.seq);
    const unique = new Set(sequences);
    console.log(`  40 producers: ${msPerTick.toFixed(3)} ms/tick, `
      + `${host.spawned.length} completions, ${world.production.events.length} retained events`);
    expect(
      world.production.producers(0).length === 40
        && world.production.events.length <= 64
        && unique.size === sequences.length,
      'producer rows and sparse completion history are bounded and idempotence-ready',
      `bounded model grew to producers=${world.production.producers(0).length}, events=${world.production.events.length}`,
    );
    expect(
      msPerTick < 1,
      '40 real production lines cost less than 1 ms/tick headless',
      `40 production lines cost ${msPerTick.toFixed(3)} ms/tick`,
    );
  }

  // --- 5: the shared badge/callout says exactly what happened ---------------

  console.log('\nshared HUD is explicit, current and truthful');
  {
    const line = producer(801, 0, { queue: ['rifleman'], timer: 10 });
    const host = productionHost({ producers: [[line], []] });
    const { world } = host;
    const badges = new BuffBadges(world, 0, 'down');
    const announce = new BuffAnnounce(world);

    world.buffs.grant(0, OVERCLOCK, 'ALICE');
    badges.update(0);
    announce.update(0);
    let badgeText = visibleText(badges.container);
    let calloutText = visibleText(announce.container);
    expect(
      badgeText.includes('OVERCLOCK  30s') && badgeText.includes('ALICE')
        && badgeText.includes('1 PRODUCTION LINE ACCELERATING'),
      'the shared badge shows icon row, countdown, donor and one active line',
      `fresh badge text is ${badgeText.join(' / ')}`,
    );
    expect(
      calloutText.includes('ALICE — OVERCLOCK')
        && calloutText.includes('EVERY FACTORY FLAT OUT · 3× AND NEVER EMPTY'),
      'fresh activation announces donor, OVERCLOCK and the full 3x promise',
      `fresh callout text is ${calloutText.join(' / ')}`,
    );

    world.buffs.grant(0, OVERCLOCK, 'BOB');
    badges.update(0);
    announce.update(0);
    badgeText = visibleText(badges.container);
    calloutText = visibleText(announce.container);
    expect(
      badgeText.includes('+EXTENDED') && badgeText.includes('POWERED BY BOB +1')
        && calloutText.includes('BOB — OVERCLOCK  ·  EXTENDED'),
      'a separate repeat says +EXTENDED and credits the latest donor + history',
      `extension presentation is ${badgeText.concat(calloutText).join(' / ')}`,
    );

    world.buffs.grant(0, OVERCLOCK, 'CAROL');
    badges.update(0);
    announce.update(0);
    expect(
      visibleText(badges.container).includes('MAX')
        && visibleText(announce.container).includes('CAROL — OVERCLOCK  ·  MAX'),
      'the contribution reaching 90 seconds says MAX',
      `MAX presentation is ${visibleText(badges.container).concat(visibleText(announce.container)).join(' / ')}`,
    );

    world.buffs.grant(0, OVERCLOCK, 'DAVE');
    badges.update(0);
    announce.update(0);
    expect(
      visibleText(badges.container).includes('MAX HELD')
        && visibleText(announce.container).includes('DAVE — OVERCLOCK  ·  MAX HELD'),
      'a paid contribution at cap remains visible as literal MAX HELD',
      `MAX HELD presentation is ${visibleText(badges.container).concat(visibleText(announce.container)).join(' / ')}`,
    );

    line.queue.length = 0;
    badges.update(0);
    expect(
      visibleText(badges.container).includes('PRODUCTION GRID ARMED · QUEUES EMPTY'),
      'an idle operational producer is ARMED with empty queues, not waiting',
      `idle detail is ${visibleText(badges.container).join(' / ')}`,
    );
    line.buildProgress = 0.5;
    badges.update(0);
    expect(
      visibleText(badges.container).includes('PRODUCTION GRID WAITING FOR AN ACTIVE FACTORY'),
      'WAITING is reserved for zero operational producers',
      `non-operational detail is ${visibleText(badges.container).join(' / ')}`,
    );

    // Completion numbers come from the real run report, never a UI-side guess.
    line.buildProgress = 1;
    line.queue.push('rifleman');
    line.queueTimer = 0.1;
    world.buffs.update(BUFF_RAMP_IN);
    world.elapsed = BUFF_RAMP_IN;
    world.production.update(0.1);
    badges.update(0);
    badgeText = visibleText(badges.container);
    expect(
      badgeText.some((text) => text.startsWith('1 UNIT DEPLOYED · ')
        && text.endsWith(' BUILD-SECONDS SAVED')),
      'the live badge reads actual deployment and saved build-seconds from the run',
      `post-completion detail is ${badgeText.join(' / ')}`,
    );

    world.buffs.update(200);
    world.elapsed = 200.3;
    world.production.update(0);
    badges.update(0);
    badgeText = visibleText(badges.container);
    expect(
      badgeText.includes('OVERCLOCK COMPLETE')
        && badgeText.some((text) => text.startsWith('1 UNIT DEPLOYED · ')),
      'expiry closes with the immutable run result',
      `expiry result is ${badgeText.join(' / ')}`,
    );

    const clean = productionHost();
    const cleanBadges = new BuffBadges(clean.world, 0, 'down');
    clean.world.buffs.grant(0, OVERCLOCK, 'OLD');
    cleanBadges.update(0);
    clean.world.buffs.update(31);
    clean.world.elapsed = 31;
    clean.world.production.update(0);
    clean.world.buffs.grant(0, OVERCLOCK, 'FRESH');
    cleanBadges.update(0);
    const freshText = visibleText(cleanBadges.container);
    expect(
      freshText.includes('FRESH') && !freshText.includes('+EXTENDED')
        && !freshText.includes('MAX') && !freshText.includes('MAX HELD'),
      'expiry followed by a fresh grant forgets every extension flash',
      `fresh lifecycle retained stale language: ${freshText.join(' / ')}`,
    );
  }

  // --- 6: one paid payload makes one machine beat and one camera cut --------

  console.log('\naudio and camera stay legible in gift storms');
  {
    const host = productionHost();
    const audio = new OverclockAudio();
    const cues = listenToAudio(audio);
    host.world.buffs.grant(0, OVERCLOCK, 'COMBO', 3);
    audio.update(host.world);
    audio.update(host.world);
    expect(
      cues.length === 1 && cues[0]?.kind === 'activate',
      'one three-count combo makes one activation sound and duplicates make none',
      `combo audio produced ${JSON.stringify(cues)}`,
    );

    host.world.buffs.grant(0, OVERCLOCK, 'E1');
    host.world.buffs.grant(0, OVERCLOCK, 'E2');
    host.world.buffs.grant(0, OVERCLOCK, 'E3');
    audio.update(host.world);
    expect(
      cues.length === 1 && Reflect.get(audio, 'pending')?.kind === 'max',
      'rapid extensions coalesce behind one strongest pending machine cue',
      `rapid audio cues=${JSON.stringify(cues)}, pending=${JSON.stringify(Reflect.get(audio, 'pending'))}`,
    );
    audio.dispose();

    const cameraWorld = productionHost().world;
    Object.assign(cameraWorld, {
      map: { size: 96 },
      engagements: { list: [] },
      spotlight: null,
      homePosition: (team) => team === 0 ? { gx: 8, gy: 8 } : { gx: 88, gy: 88 },
      unitsOf: () => [],
      structuresOf: () => [],
      entityById: () => null,
      /*
       * The director asks about capital ships and saucers every frame now: two
       * ships in contact take the lower half outright, and so does a saucer
       * with its beam down. A stub world that answers neither crashes it, and
       * the crash is the stub falling behind the interface rather than a fault
       * in the camera. See `LiveShots.duelShot` and `takingSomebody`.
       */
      capitalShipsOf: () => [],
      saucersOf: () => [],
      casualties: () => [],
      medicsOf: () => [],
    });
    const shots = new LiveShots(cameraWorld);
    const cameraCues = [];
    const overclockShot = Reflect.get(shots, 'overclockShot').bind(shots);
    Reflect.set(shots, 'overclockShot', () => {
      const cue = overclockShot();
      cameraCues.push(cue ? { ...cue } : null);
      return cue;
    });
    cameraWorld.buffs.grant(1, OVERCLOCK, 'TRIPLE', 3);
    const first = { ...shots.update(0)[1] };
    const held = { ...shots.update(0.1)[1] };
    shots.update(3.1);
    cameraWorld.buffs.grant(1, OVERCLOCK, 'AT CAP');
    const afterExtension = { ...shots.update(0)[1] };
    expect(
      first.label === 'BRAVO — BASE OVERCLOCKED'
        && held.label === 'BRAVO — BASE OVERCLOCKED'
        && cameraCues[0]?.cut === true && cameraCues[1]?.cut !== true,
      'one combo earns one deliberate base cut, then holds without cutting again',
      `camera combo shots were ${JSON.stringify(first)} then ${JSON.stringify(held)}; `
        + `cues=${JSON.stringify(cameraCues)}`,
    );
    expect(
      afterExtension.label !== 'BRAVO — BASE OVERCLOCKED' && cameraCues[3] === null,
      'extensions and MAX HELD never replay the base cut',
      `extension stole the camera with ${JSON.stringify(afterExtension)}`,
    );
  }

  // --- 7: one batched industrial layer stays bounded at forty producers -----

  console.log('\nindustrial presentation is pooled and zoom-aware');
  {
    const world = build();
    const barracks = defOf('barracks');
    const site = firstBuildable(world, barracks);
    const factories = [];
    for (let index = 0; index < 40; index++) {
      const factory = world.spawnStructure(barracks, 0, site.gx, site.gy, 1);
      if (!factory) break;
      factory.queue.push('rifleman');
      factory.queueTimer = defOf('rifleman').buildTime * 0.5;
      factories.push(factory);
    }

    const renderer = new Overclock(world);
    let exitParticles = 0;
    world.effects.spawnOverclockExit = () => { exitParticles++; return true; };
    world.buffs.grant(0, OVERCLOCK, 'GRID');
    world.buffs.update(BUFF_RAMP_IN);

    const children = [...renderer.container.children];
    const started = process.hrtime.bigint();
    const FRAMES = 120;
    for (let frame = 0; frame < FRAMES; frame++) renderer.update(1 / 60, 1);
    const msPerFrame = Number(process.hrtime.bigint() - started) / 1e6 / FRAMES;
    const routes = Reflect.get(renderer, 'routes');
    const exits = Reflect.get(renderer, 'exits');
    console.log(`  40 producers: ${msPerFrame.toFixed(3)} ms/frame, `
      + `${routes.size} cached routes, ${exits.length} exit slots`);
    expect(
      factories.length === 40 && world.production.producers(0).length === 40
        && renderer.container.visible && renderer.container.children.length === 1
        && renderer.container.children[0] === children[0]
        && routes.size === 40 && exits.length === 16,
      'forty producers share one stable Graphics batch, bounded routes and sixteen exit slots',
      `visual model is factories=${factories.length}, producers=${world.production.producers(0).length}, `
        + `children=${renderer.container.children.length}, routes=${routes.size}, exits=${exits.length}`,
    );
    expect(
      msPerFrame < 1,
      'forty powered producer visuals cost less than 1 ms/frame headless',
      `forty powered producer visuals cost ${msPerFrame.toFixed(3)} ms/frame`,
    );

    const runId = world.production.overclock(0)?.runId ?? 1;
    world.production.ingestEvents(factories.map((factory, index) => ({
      seq: index + 1,
      at: world.elapsed,
      team: 0,
      producerId: factory.id,
      entityId: 20_000 + index,
      unitId: 'rifleman',
      overclockRunId: runId,
    })));
    renderer.update(0, 1);
    const activeExits = exits.filter((exit) => exit.active).length;
    const firstPassParticles = exitParticles;
    renderer.update(0, 1);
    expect(
      activeExits === 16 && firstPassParticles === 40 && exitParticles === firstPassParticles,
      'forty truthful completions merge into sixteen slots and duplicate frames replay none',
      `completion visuals are slots=${activeExits}, first=${firstPassParticles}, after duplicate=${exitParticles}`,
    );

    world.production.ingestEvents([{
      seq: 41, at: world.elapsed, team: 0, producerId: factories[0].id,
      entityId: 21_000, unitId: 'rifleman', overclockRunId: runId,
    }]);
    renderer.update(0, 0.2);
    expect(
      exitParticles === firstPassParticles,
      'map-scale LOD keeps the stable completion stamp but drops additive exit particles',
      `low zoom emitted ${exitParticles - firstPassParticles} exit particle bursts`,
    );

    const palette = Object.values(OVERCLOCK_PALETTE);
    expect(
      OVERCLOCK_PALETTE.gold === BUFF_INFO[OVERCLOCK].colour
        && new Set(palette).size === palette.length
        && [0, 1, 2].every((kind) => !palette.includes(BUFF_INFO[kind].colour)),
      'electric gold/copper/soot palette is internally distinct and separate from other buffs',
      `OVERCLOCK palette lost identity: ${palette.map((colour) => colour.toString(16)).join('/')}`,
    );

    // Reduced motion is module-scoped, so reload only presentation modules while
    // the media query is true. State and accounting remain the same.
    world.buffs.update(world.buffs.remaining(0, OVERCLOCK) - 0.5);
    renderer.update(0, 1);
    const ordinaryWind = Reflect.get(renderer, 'wind')[0];
    reducedMotion = true;
    const [{ Overclock: ReducedOverclock }, { BuffBadges: ReducedBadges },
      { BuffAnnounce: ReducedAnnounce }] = await Promise.all([
      load('/src/ui/Overclock.ts?overclock-reduced=1'),
      load('/src/ui/BuffBadges.ts?overclock-reduced=1'),
      load('/src/ui/BuffAnnounce.ts?overclock-reduced=1'),
    ]);
    const reducedRenderer = new ReducedOverclock(world);
    exitParticles = 0;
    world.production.ingestEvents([{
      seq: 42, at: world.elapsed, team: 0, producerId: factories[0].id,
      entityId: 21_001, unitId: 'rifleman', overclockRunId: runId,
    }]);
    reducedRenderer.update(0, 1);

    const reducedHost = productionHost({ producers: [[producer(990, 0)], []] });
    const reducedBadges = new ReducedBadges(reducedHost.world, 0, 'down');
    const reducedAnnounce = new ReducedAnnounce(reducedHost.world);
    reducedHost.world.buffs.grant(0, OVERCLOCK, 'RM ONE');
    reducedHost.world.buffs.grant(0, OVERCLOCK, 'RM TWO');
    reducedBadges.update(0);
    reducedAnnounce.update(0);
    const reducedRow = Reflect.get(reducedBadges, 'rows')[0];
    const titleY = Reflect.get(reducedAnnounce, 'title').y;
    reducedBadges.update(0.1);
    reducedAnnounce.update(0.1);
    expect(
      close(ordinaryWind, 0.5) && close(Reflect.get(reducedRenderer, 'wind')[0], 1)
        && exitParticles === 0,
      'reduced motion keeps a static powered bus and suppresses completion particles',
      `reduced visual state is ordinaryWind=${ordinaryWind}, reducedWind=${Reflect.get(reducedRenderer, 'wind')[0]}, particles=${exitParticles}`,
    );
    expect(
      reducedRow?.flash.alpha === 1 && reducedRow.container.scale.x === 1
        && Reflect.get(reducedAnnounce, 'title').y === titleY,
      'reduced motion removes badge blink/grow and callout slide',
      `reduced UI is alpha=${reducedRow?.flash.alpha}, scale=${reducedRow?.container.scale.x}, `
        + `title=${titleY}->${Reflect.get(reducedAnnounce, 'title').y}`,
    );
    reducedMotion = false;
  }

  // --- 8: sparse wire state hydrates quietly, then advances once ------------

  console.log('\nsnapshot replicas preserve queue truth without replaying history');
  {
    const side = ({ buffs = [], units = 0, structures = 1 } = {}) => ({
      coins: 0,
      income: 0,
      earned: 0,
      spent: 0,
      rigs: 0,
      units,
      structures,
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
    const feed = {
      connected: true,
      simulated: false,
      totalGifts: 1,
      pending: 0,
      contributed: [500, 0],
      notices: [],
    };

    const world = build();
    const site = firstBuildable(world, defOf('barracks'));
    const report = (remaining, donor, age, contributorCount) => ({
      kind: OVERCLOCK,
      label: BUFF_INFO[OVERCLOCK].label,
      remaining,
      donor,
      age,
      contributorCount,
    });
    const snapshot = ({
      elapsed,
      remaining = 80,
      donor = 'REMOTE A',
      age = 10,
      contributorCount = 1,
      unit = false,
      structure = true,
      queueDepth = 2,
      progress = 0.4,
      active = true,
      buffEvents = [[1, OVERCLOCK, 0, 'REMOTE A', 1, 80, 30, 0, 0, 0, 1, 1]],
      productionEvents = [[1, 1, 0, 7001, 9001, 1, 1]],
      runActive = true,
      endedAt = null,
      deployed = 0,
      saved = 0,
    }) => ({
      type: 'snapshot',
      match: {
        matchId: 17,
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
      defs: ['barracks', 'rifleman'],
      units: unit ? [[9002, 1, 0, site.gx + 5, site.gy + 2, 0, 1, 0, 0, 0, 0]] : [],
      heroes: [],
      heroEvents: [],
      structures: structure ? [[7001, 0, 0, site.gx, site.gy, 1, 1, 0]] : [],
      producers: structure ? [[7001, 0, 1, active ? 1 : 0, queueDepth, progress,
        active ? 1 : -1]] : [],
      productionEvents,
      overclockRuns: [[
        1, 0, 0, endedAt, runActive ? 1 : 0, donor, contributorCount,
        deployed, saved, deployed > 0 ? [[1, deployed]] : [],
      ]],
      buffEvents,
      ops: [],
      sides: [
        side({
          buffs: runActive ? [report(remaining, donor, age, contributorCount)] : [],
          units: unit ? 1 : 0,
          structures: structure ? 1 : 0,
        }),
        side({ structures: 0 }),
      ],
      feed,
      outposts: [],
      spotlight: null,
      kills: [],
    });

    const replica = new WorldReplica(world);
    const badges = new BuffBadges(world, 0, 'down');
    const announce = new BuffAnnounce(world);
    const renderer = new Overclock(world);
    const audio = new OverclockAudio();
    const audioCues = listenToAudio(audio);
    const shots = new LiveShots(world);
    let exitParticles = 0;
    world.effects.spawnOverclockExit = () => { exitParticles++; return true; };

    const initial = snapshot({ elapsed: 10 });
    replica.apply(initial);
    badges.update(0);
    announce.update(0);
    renderer.update(0, 1);
    audio.update(world);
    const initialShot = shots.update(0)[1];
    const hydratedView = world.production.producerView(world.structureById(7001));
    expect(
      hydratedView?.active === true && hydratedView.queueDepth === 2
        && close(hydratedView.progress, 0.4)
        && world.production.overclock(0)?.latestDonor === 'REMOTE A',
      'late join hydrates active queue progress and the active run model',
      `hydrated producer/run is ${JSON.stringify(hydratedView)} / ${JSON.stringify(world.production.overclock(0))}`,
    );
    expect(
      world.buffs.announcements.length === 0 && world.production.events.length === 0
        && audioCues.length === 0 && exitParticles === 0
        && announce.container.visible === false
        && initialShot.label !== 'ALPHA — BASE OVERCLOCKED',
      'first snapshot restores state without stale callout, audio, camera cut or completion flourish',
      `hydration replayed announcements=${world.buffs.announcements.length}, events=${world.production.events.length}, `
        + `audio=${audioCues.length}, exits=${exitParticles}, shot=${initialShot.label}`,
    );
    expect(
      visibleText(badges.container).includes('OVERCLOCK  80s')
        && visibleText(badges.container).includes('1 PRODUCTION LINE ACCELERATING'),
      'late join immediately shows the live timer and replicated active line',
      `hydrated badge is ${visibleText(badges.container).join(' / ')}`,
    );

    replica.apply(initial);
    renderer.update(0, 1);
    audio.update(world);
    expect(
      world.production.events.length === 0 && world.buffs.announcements.length === 0
        && exitParticles === 0 && audioCues.length === 0,
      'duplicating the hydration snapshot is fully idempotent',
      'a duplicate hydration snapshot manufactured a presentation event',
    );

    const completed = snapshot({
      elapsed: 10.1,
      remaining: 79.9,
      age: 10.1,
      unit: true,
      queueDepth: 1,
      progress: 0.6,
      productionEvents: [
        [1, 1, 0, 7001, 9001, 1, 1],
        [2, 10.1, 0, 7001, 9002, 1, 1],
      ],
      deployed: 1,
      saved: 2.1,
    });
    const boltAnchors = [];
    const drawBolt = Reflect.get(renderer, 'drawBolt').bind(renderer);
    Reflect.set(renderer, 'drawBolt', (x, y, alpha, time) => {
      boltAnchors.push({ x, y });
      return drawBolt(x, y, alpha, time);
    });
    replica.apply(completed);
    renderer.update(0, 1);
    badges.update(0);
    const replicatedEvent = world.production.events.at(-1);
    const completedView = world.production.producerView(world.structureById(7001));
    expect(
      world.production.events.length === 1 && replicatedEvent?.seq === 2
        && replicatedEvent.producerId === 7001 && replicatedEvent.entityId === 9002
        && replicatedEvent.unitId === 'rifleman' && replicatedEvent.team === 0
        && close(completedView?.progress ?? -1, 0.6),
      'one fresh sparse event advances entity, queue progress and exact completion cause',
      `replicated completion/view is ${JSON.stringify(replicatedEvent)} / ${JSON.stringify(completedView)}`,
    );
    expect(
      exitParticles === 1
        && visibleText(badges.container).includes('1 UNIT DEPLOYED · 2 BUILD-SECONDS SAVED'),
      'one replicated completion gets one flourish and truthful rounded live stats',
      `replicated presentation exits=${exitParticles}, badge=${visibleText(badges.container).join(' / ')}`,
    );

    const completionSlot = Reflect.get(renderer, 'exits')
      .find((slot) => slot.active && slot.entityId === 9002);
    const doorAnchor = completionSlot
      ? { x: completionSlot.x, y: completionSlot.y }
      : null;
    const firstBolt = boltAnchors.at(-1);
    const completedUnit = world.entityById(9002);
    const originalUnitX = completedUnit?.gx;
    if (completedUnit) completedUnit.gx += 2;
    renderer.update(0.1, 1);
    const movedBolt = boltAnchors.at(-1);
    if (completedUnit && originalUnitX !== undefined) completedUnit.gx = originalUnitX;
    expect(
      completionSlot?.entityId === replicatedEvent?.entityId
        && completionSlot?.producerId === replicatedEvent?.producerId
        && doorAnchor !== null
        && completionSlot.x === doorAnchor.x && completionSlot.y === doorAnchor.y
        && firstBolt !== undefined && movedBolt !== undefined
        && (!close(firstBolt.x, movedBolt.x) || !close(firstBolt.y, movedBolt.y)),
      'completion slot keeps the real entity id: bolt follows the unit while the door wave stays put',
      `completion anchor is event=${replicatedEvent?.entityId}/${replicatedEvent?.producerId}, `
        + `slot=${completionSlot?.entityId}/${completionSlot?.producerId}, `
        + `door=${JSON.stringify(doorAnchor)}->${JSON.stringify(completionSlot && { x: completionSlot.x, y: completionSlot.y })}, `
        + `bolt=${JSON.stringify(firstBolt)}->${JSON.stringify(movedBolt)}`,
    );

    replica.apply(completed);
    renderer.update(0, 1);
    expect(
      world.production.events.length === 1 && exitParticles === 1,
      'duplicate production snapshots cannot replay a completion',
      `duplicate completion grew events/exits to ${world.production.events.length}/${exitParticles}`,
    );

    const maxHeld = snapshot({
      elapsed: 10.2,
      remaining: 90,
      donor: 'REMOTE B',
      age: 10.2,
      contributorCount: 2,
      unit: true,
      queueDepth: 1,
      progress: 0.6,
      buffEvents: [
        [1, OVERCLOCK, 0, 'REMOTE A', 1, 80, 30, 0, 0, 0, 1, 1],
        [2, OVERCLOCK, 0, 'REMOTE B', 10.2, 90, 0, 1, 1, 1, 2, 1],
      ],
      productionEvents: completed.productionEvents,
      deployed: 1,
      saved: 2.1,
    });
    replica.apply(maxHeld);
    badges.update(0);
    announce.update(0);
    renderer.update(0, 1);
    audio.update(world);
    const cappedShot = shots.update(0)[1];
    expect(
      world.buffs.announcements.length === 1
        && visibleText(badges.container).includes('MAX HELD')
        && visibleText(badges.container).includes('POWERED BY REMOTE B +1')
        && visibleText(announce.container).includes('REMOTE B — OVERCLOCK  ·  MAX HELD')
        && Reflect.get(renderer, 'pulse')[0].kind === 2,
      'fresh wire contribution drives shared MAX HELD badge, donor history, callout and grid pulse',
      `wire MAX HELD presentation is ${visibleText(badges.container).concat(visibleText(announce.container)).join(' / ')}`,
    );
    expect(
      audioCues.length === 1 && audioCues[0]?.kind === 'max'
        && cappedShot.label !== 'ALPHA — BASE OVERCLOCKED',
      'wire MAX HELD makes one coalesced audio cue and never steals the camera',
      `wire MAX HELD audio/camera is ${JSON.stringify(audioCues)} / ${cappedShot.label}`,
    );

    replica.apply(maxHeld);
    renderer.update(0, 1);
    audio.update(world);
    shots.update(0);
    expect(
      world.buffs.announcements.length === 1 && audioCues.length === 1
        && world.production.events.length === 1 && exitParticles === 1,
      'duplicate wire contribution is idempotent across UI, audio, camera and effects',
      'a duplicate wire contribution replayed a consumer',
    );

    const expired = snapshot({
      elapsed: 100.2,
      remaining: 0,
      donor: 'REMOTE B',
      age: 90,
      contributorCount: 2,
      unit: true,
      structure: false,
      queueDepth: 0,
      progress: 0,
      active: false,
      buffEvents: maxHeld.buffEvents,
      productionEvents: completed.productionEvents,
      runActive: false,
      endedAt: 100.2,
      deployed: 1,
      saved: 2.1,
    });
    replica.apply(expired);
    replica.update(1 / 30);
    badges.update(0);
    renderer.update(1.1, 1);
    expect(
      world.production.overclock(0) === null && world.production.results(0).length === 1
        && world.structureById(7001) === null && world.production.producers(0).length === 0
        && renderer.container.visible === false && Reflect.get(renderer, 'routes').size <= 96,
      'expiry/death clears the active run and dead producer while dormant cache stays bounded',
      `cleanup is active=${JSON.stringify(world.production.overclock(0))}, results=${world.production.results(0).length}, `
        + `structure=${world.structureById(7001)}, producers=${world.production.producers(0).length}, routes=${Reflect.get(renderer, 'routes').size}`,
    );
    expect(
      visibleText(badges.container).includes('OVERCLOCK COMPLETE')
        && visibleText(badges.container).includes('1 UNIT DEPLOYED · 2 BUILD-SECONDS SAVED'),
      'fresh expiry displays the final truthful run result',
      `fresh expiry badge is ${visibleText(badges.container).join(' / ')}`,
    );
    world.buffs.grant(1, OVERCLOCK, 'CACHE SWEEP');
    renderer.update(1.1, 1);
    expect(
      Reflect.get(renderer, 'routes').size === 0,
      'the next visible prune removes the dead producer route',
      `dead producer left ${Reflect.get(renderer, 'routes').size} cached routes`,
    );
    replica.apply(expired);
    expect(
      world.production.results(0).length === 1,
      'duplicate expiry snapshots cannot duplicate run results',
      `duplicate expiry produced ${world.production.results(0).length} results`,
    );
    audio.dispose();

    const reconnectWorld = build();
    const reconnectReplica = new WorldReplica(reconnectWorld);
    const reconnectBadges = new BuffBadges(reconnectWorld, 0, 'down');
    const reconnectAnnounce = new BuffAnnounce(reconnectWorld);
    const reconnectRenderer = new Overclock(reconnectWorld);
    const reconnectAudio = new OverclockAudio();
    const reconnectCues = listenToAudio(reconnectAudio);
    const reconnectShots = new LiveShots(reconnectWorld);
    const stale = {
      ...expired,
      match: { ...expired.match, elapsed: 105 },
    };
    reconnectReplica.apply(stale);
    reconnectBadges.update(0);
    reconnectAnnounce.update(0);
    reconnectRenderer.update(0, 1);
    reconnectAudio.update(reconnectWorld);
    const reconnectShot = reconnectShots.update(0)[1];
    expect(
      reconnectWorld.production.results(0).length === 1
        && visibleText(reconnectBadges.container).length === 0
        && reconnectAnnounce.container.visible === false
        && reconnectRenderer.container.visible === false
        && reconnectCues.length === 0
        && reconnectShot.label !== 'ALPHA — BASE OVERCLOCKED',
      'reconnect retains history but suppresses stale result, callout, grid, audio and camera',
      `reconnect leaked badge=${visibleText(reconnectBadges.container).join('/')}, `
        + `announce=${reconnectAnnounce.container.visible}, grid=${reconnectRenderer.container.visible}, `
        + `audio=${reconnectCues.length}, shot=${reconnectShot.label}`,
    );
    reconnectAudio.dispose();
  }

  // --- the one thing this probe never asked -----------------------------------

  /*
   * Does it do anything?
   *
   * Every check above is about arithmetic, accounting and presentation, and
   * every one of them passed against a tier that, on a real board, did nothing
   * at all: the multiplier was applied to queues that were empty. Measured on
   * seed 88, thirty seconds of OVERCLOCK produced three units and thirty
   * seconds without it produced three. At five minutes, five against five. The
   * viewer who reported it was right, and nothing here could see it, because a
   * probe that only checks the sums cannot tell you the sum is of nothing.
   *
   * So: two identical matches, one gift, and a count of bodies.
   */
  console.log('\nand on a real board, does it actually do anything');
  {
    const { AIController } = await load('/src/ai/AIController.ts');
    const { PROFILES } = await load('/src/ai/Profiles.ts');
    const { seedBases, seedOutposts } = await load('/src/systems/Bootstrap.ts');
    const config = await load('/src/core/Config.ts');
    const DT = config.SIM_DT ?? 1 / 30;

    const match = (seed, boost, warmSeconds) => {
      const plan = resolveMapPlan(seed);
      const map = generateMap({ size: 96, seed, plan: plan.plan, source: plan.source });
      const world = new World(map, sprites, new TerrainRenderer(map, sprites), seed);
      seedBases(world);
      seedOutposts(world);
      world.analyseTerrain();
      const flip = ((seed >>> 3) & 1) === 1;
      const profiles = flip ? [PROFILES[1], PROFILES[0]] : [PROFILES[0], PROFILES[1]];
      const agents = [
        new AIController(world, 0, profiles[0], seed + 11),
        new AIController(world, 1, profiles[1], seed + 29),
      ];
      const step = (seconds) => {
        for (let i2 = 0; i2 < Math.round(seconds / DT); i2++) {
          for (const a of agents) a.update(DT);
          world.update(DT);
        }
      };
      step(warmSeconds);
      const producers = world.structuresOf(0)
        .filter((x) => x.alive && x.isOperational && x.asBuilding()?.produces?.length);
      const queued = producers.reduce((n, x) => n + x.queue.length, 0);
      if (boost) world.buffs.grant(0, OVERCLOCK, 'PATRON', 1);

      const seen = new Set(world.unitsOf(0).map((u) => u.id));
      let made = 0;
      for (let i2 = 0; i2 < Math.round(30 / DT); i2++) {
        for (const a of agents) a.update(DT);
        world.update(DT);
        for (const u of world.unitsOf(0)) {
          if (u.alive && !seen.has(u.id)) { seen.add(u.id); made++; }
        }
      }
      /*
       * The run is read from history, not from the live slot.
       *
       * Thirty seconds is exactly the buff duration, so by the last tick of the
       * window the run has already been closed and `overclock(team)` is null.
       * The first version of this check read the live slot and reported that
       * the tier had granted nothing while the unit count in front of it said
       * twenty-eight — the probe contradicting itself in adjacent lines.
       */
      const closed = world.production.overclockReports()
        .filter((r) => r.team === 0).at(-1) ?? world.production.overclock(0);
      return { made, producers: producers.length, queued, run: closed };
    };

    let lastRun = null;
    for (const warm of [90, 300]) {
      const control = match(88, false, warm);
      const boosted = match(88, true, warm);
      lastRun = boosted.run;
      console.log(`  at ${warm}s: ${control.producers} producers holding`
        + ` ${control.queued} queued item(s) between them`);
      console.log(`    thirty seconds without it: ${control.made} units`);
      console.log(`    thirty seconds with it:    ${boosted.made} units`
        + ` (${boosted.run?.granted ?? 0} of them queued by the tier)`);
      expect(
        boosted.made >= control.made * 3,
        `at ${warm}s the gift trebles what comes out of the base`,
        `at ${warm}s the gift produced ${boosted.made} against a control's ${control.made}`,
      );
      expect(
        (boosted.run?.granted ?? 0) > 0,
        `at ${warm}s it loads the queues rather than waiting for the economy`,
        `at ${warm}s the run granted nothing, so it was a multiplier on an empty queue`,
      );
    }

    /*
     * And it is bounded. A tier that kept donating for its whole duration
     * across a late-game base would be a second army rather than a surge.
     */
    console.log(`  the last run donated ${lastRun?.granted ?? 0} units in total`);
    expect(
      (lastRun?.granted ?? 0) <= 28,
      'and it stops donating once the budget is spent',
      `the run gave away ${lastRun?.granted} units`,
    );
  }

  // --- and can you see it happening -------------------------------------------

  /*
   * The other half of the complaint was that nothing looked different.
   *
   * `Overclock` draws an instrument panel keyed on producers that have work,
   * and for most of a match none of them did, so the panel drew nothing. That
   * is fixed by the flood above. `Overdrive` is the physical tell on top of it,
   * and this checks the one thing a headless run can check about it: that a
   * building being flooded is actually shaken, and that it stops when the run
   * does. A renderer that silently never fires is exactly the bug being fixed,
   * so it does not get to go unmeasured this time.
   */
  console.log('\nand the base visibly runs hot');
  {
    const { Overdrive } = await load('/src/ui/Overdrive.ts');
    const { AIController } = await load('/src/ai/AIController.ts');
    const { PROFILES } = await load('/src/ai/Profiles.ts');
    const { seedBases, seedOutposts } = await load('/src/systems/Bootstrap.ts');
    const config = await load('/src/core/Config.ts');
    const DT = config.SIM_DT ?? 1 / 30;

    const plan = resolveMapPlan(88);
    const map = generateMap({ size: 96, seed: 88, plan: plan.plan, source: plan.source });
    const world = new World(map, sprites, new TerrainRenderer(map, sprites), 88);
    seedBases(world);
    seedOutposts(world);
    world.analyseTerrain();
    const agents = [
      new AIController(world, 0, PROFILES[0], 99),
      new AIController(world, 1, PROFILES[1], 117),
    ];
    const overdrive = new Overdrive(world);
    const step = (seconds) => {
      for (let i2 = 0; i2 < Math.round(seconds / DT); i2++) {
        for (const a of agents) a.update(DT);
        world.update(DT);
        overdrive.update(DT);
      }
    };

    step(120);
    const quiet = world.structuresOf(0)
      .filter((x) => x.asBuilding()?.produces?.length)
      .reduce((n, x) => n + Math.abs(x.shakeX) + Math.abs(x.shakeY), 0);

    world.buffs.grant(0, OVERCLOCK, 'PATRON', 1);
    step(4);
    const shaking = world.structuresOf(0)
      .filter((x) => x.alive && x.isOperational && x.asBuilding()?.produces?.length)
      .filter((x) => Math.abs(x.shakeX) + Math.abs(x.shakeY) > 0.1).length;
    const stamped = overdrive.container.children.length;

    console.log(`  before the gift, total judder across the base: ${quiet.toFixed(2)}px`);
    console.log(`  four seconds in: ${shaking} building(s) shaking,`
      + ` ${stamped} drawn object(s) on the overdrive layer`);
    expect(quiet < 0.001, 'nothing shakes while nobody has paid', `idle judder was ${quiet}`);
    expect(shaking > 0, 'and every flooding building shakes once somebody has',
      'no building moved a pixel under a live run');

    // Long enough for the buff to lapse and the judder to settle.
    step(40);
    const after = world.structuresOf(0)
      .filter((x) => x.asBuilding()?.produces?.length)
      .reduce((n, x) => n + Math.abs(x.shakeX) + Math.abs(x.shakeY), 0);
    console.log(`  after it lapses: ${after.toFixed(3)}px of judder left`);
    expect(after < 0.05, 'and the base settles when the run ends',
      `${after.toFixed(2)}px of judder was left running forever`);
  }

  console.log(problems === 0
    ? '\nOVERCLOCK is exact, truthful and bounded from gift through every watching page'
    : `\n${problems} OVERCLOCK PROBLEMS`);
} catch (error) {
  fail(`probe crashed: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
} finally {
  await server.close();
}

if (problems > 0) process.exitCode = 1;
