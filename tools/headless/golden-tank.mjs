/**
 * Is every GOLDEN TANK a real, named heavy tank from gift to reconnect?
 *
 *   node tools/headless/golden-tank.mjs
 *
 * This stays below the browser. It drives the real gift queue, reinforcement
 * placement, combat bookkeeping, sparse wire format, replica reconciliation and
 * pooled presentation models through Pixi's headless stand-in.
 */
import { createServer } from 'vite';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const spriteStubId = '\0golden-tank-sprite-stub';
globalThis.localStorage ??= {
  getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {},
};

const server = await createServer({
  root, logLevel: 'error',
  server: { middlewareMode: true, hmr: false },
  resolve: { alias: { 'pixi.js': resolve(here, 'pixi-stub.js') } },
  plugins: [{
    name: 'headless-stubs', enforce: 'pre',
    resolveId: (id) => (/(^|[\\/])render[\\/]SpriteLibrary(\.ts)?$/.test(id)
      ? spriteStubId : null),
    load: (id) => (id === spriteStubId
      ? `export * from '/tools/headless/sprites-stub.js';\n`
        + `export const GOLDEN_TANK_HERO_SPRITES = 'goldenTank';\n`
      : null),
  }],
});
const load = (path) => server.ssrLoadModule(path);

const SEED = Number(process.env.SEED ?? 4471);
const MAP_SIZE = 96;
let problems = 0;
const fail = (line) => { problems++; console.log(`  FAIL  ${line}`); };
const pass = (line) => console.log(`  ok    ${line}`);
const close = (actual, expected, epsilon = 0.001) => Math.abs(actual - expected) <= epsilon;

function visibleCharacters(value) {
  if (typeof Intl.Segmenter === 'function') {
    return [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(value)]
      .map((entry) => entry.segment);
  }
  return Array.from(value);
}

function visibleText(container) {
  const found = [];
  const visit = (node) => {
    if (node?.visible !== false && typeof node?.text === 'string' && node.text.length > 0) {
      found.push(node.text);
    }
    for (const child of node?.children ?? []) visit(child);
  };
  visit(container);
  return found;
}

try {
  const [{ World }, { generateMap }, { resolveMapPlan }, { seedBases }, { defOf }, config,
    { LiveFeed }, { LiveReinforcements }, heroesModule, { WorldReplica },
    { NamedHeroMarkers }, { HeroOverlay }, { GoldenTankAudio }] = await Promise.all([
      load('/src/systems/World.ts'),
      load('/src/map/MapGenerator.ts'),
      load('/src/map/PlanSource.ts'),
      load('/src/systems/Bootstrap.ts'),
      load('/src/data/registry.ts'),
      load('/src/core/Config.ts'),
      load('/src/live/LiveFeed.ts'),
      load('/src/live/LiveReinforcements.ts'),
      load('/src/systems/Heroes.ts'),
      load('/src/net/Replica.ts'),
      load('/src/ui/NamedHeroMarkers.ts'),
      load('/src/live/HeroOverlay.ts'),
      load('/src/ui/GoldenTankAudio.ts'),
    ]);
  const {
    HERO_DONOR_MAX_VISIBLE, HeroEventKind, HeroKind, sanitizeHeroDonor,
  } = heroesModule;
  const { SpriteLibrary } = await load('/src/render/SpriteLibrary.ts');
  const { TerrainRenderer } = await load('/src/render/TerrainRenderer.ts');
  const sprites = await SpriteLibrary.bake(0, () => {});
  // The shared stub predates hero finish variants. Keep the probe isolated by
  // giving its baked library three stable copies of the ordinary texture shape.
  sprites.heroSpritesFor ??= () => {
    const ordinary = sprites.spritesFor('heavyTank');
    return { pristine: ordinary, scratched: ordinary, battleScarred: ordinary };
  };
  const DT = config.SIM_DT ?? 1 / 30;

  function build(withBases = true) {
    const plan = resolveMapPlan(SEED);
    const map = generateMap({ size: MAP_SIZE, seed: SEED, plan: plan.plan, source: plan.source });
    const world = new World(map, sprites, new TerrainRenderer(map, sprites), SEED);
    if (withBases) {
      seedBases(world);
      world.analyseTerrain();
    }
    return world;
  }

  const gift = (giftName, sender, team = 0, count = 1) => ({
    kind: 'gift', team, giftName, coins: 299, count, sender, at: Date.now(), simulated: true,
  });

  const golden = (donor) => ({ kind: HeroKind.GoldenTank, donor });

  // --- 1: actual gift path, one unchanged body ------------------------------

  console.log('\none gift, one unchanged heavy tank');
  {
    const world = build();
    const reinforcements = new LiveReinforcements(world);
    const callbacks = [];
    const feed = new LiveFeed(
      (team, unitId, sender, hero) => {
        callbacks.push({ team, unitId, sender, hero });
        return reinforcements.deploy(team, unitId, hero);
      },
      (team, unitId) => reinforcements.strike(team, unitId),
      (team, coins) => world.economy.refund(team, coins),
      (team, buff, sender) => world.buffs.grant(team, buff, sender),
    );

    feed.accept(gift('Corgi', 'Field Marshal', 1));
    feed.accept(gift('Boxing Gloves', 'Red Baron', 0));
    feed.update(1);

    const blue = world.unitsOf(0).filter((unit) => unit.def.id === 'heavyTank');
    const red = world.unitsOf(1).filter((unit) => unit.def.id === 'heavyTank');
    if (blue.length === 1 && red.length === 1) pass('Corgi and Boxing Gloves each add exactly one body');
    else fail(`Corgi/Boxing produced ${blue.length}/${red.length} heavy tanks`);

    const canonical = defOf('heavyTank');
    const fingerprint = (unit) => ({
      id: unit?.def.id,
      hp: unit?.maxHp,
      speed: unit?.def.speed,
      accel: unit?.def.accel,
      brake: unit?.def.brake,
      turnRate: unit?.def.turnRate,
      radius: unit?.def.radius,
      damage: unit?.def.weapon?.damage,
      cooldown: unit?.def.weapon?.cooldown,
      range: unit?.def.weapon?.range,
      splash: unit?.def.weapon?.splash,
      accuracy: unit?.def.weapon?.accuracy,
      coaxDamage: unit?.def.weapon2?.damage,
      coaxCooldown: unit?.def.weapon2?.cooldown,
    });
    const expected = {
      id: 'heavyTank', hp: 1250, speed: 2.3, accel: 1.5, brake: 3,
      turnRate: 1.05, radius: 0.8, damage: 155, cooldown: 3.2, range: 10,
      splash: 1.4, accuracy: 0.9, coaxDamage: 8, coaxCooldown: 0.6,
    };
    const untouched = [...blue, ...red].every((unit) => unit.def === canonical
      && JSON.stringify(fingerprint(unit)) === JSON.stringify(expected));
    if (untouched) pass('both gifts use the canonical 1,250-HP heavy tank and its unchanged guns/mobility');
    else fail(`a GOLDEN TANK changed the heavy chassis: ${JSON.stringify([...blue, ...red].map(fingerprint))}`);

    if (callbacks[0]?.sender === 'Field Marshal' && callbacks[0]?.hero?.donor === 'Field Marshal'
      && callbacks[1]?.sender === 'Red Baron' && callbacks[1]?.hero?.donor === 'Red Baron') {
      pass('the donor survives LiveFeed and reaches deployment identity');
    } else fail(`LiveFeed lost a sender: ${JSON.stringify(callbacks)}`);

    if (blue[0]?.hero?.kind === HeroKind.GoldenTank
      && red[0]?.hero?.kind === HeroKind.GoldenTank) {
      pass('only metadata makes the ordinary heavy tanks golden heroes');
    } else fail('a GOLDEN TANK reached the field without GoldenTank identity');

    if (world.buffs.list(0).length === 0 && world.buffs.list(1).length === 0) {
      pass('GOLDEN TANK creates no timed buff entry');
    } else fail('GOLDEN TANK was incorrectly implemented as a timed buff');
  }

  // --- 2: hostile names and visible truncation ------------------------------

  console.log('\nnames stay safe and readable');
  {
    const dirty = '  AL\u0000ICE\t \u202e THE\u2066  GREAT\u2069  ';
    const clean = sanitizeHeroDonor(dirty);
    if (clean === 'AL ICE THE GREAT') pass('C0/C1, bidi controls and repeated whitespace are neutralised');
    else fail(`unsafe donor sanitised to ${JSON.stringify(clean)}`);

    if (sanitizeHeroDonor('\u0000\u0085\u202e\u2066') === 'VIEWER') {
      pass('an empty hostile name gets the stable VIEWER fallback');
    } else fail('an all-control donor did not fall back to VIEWER');

    const long = sanitizeHeroDonor('😀'.repeat(HERO_DONOR_MAX_VISIBLE + 8));
    const visible = visibleCharacters(long);
    const body = visible.slice(0, -1);
    if (visible.length === HERO_DONOR_MAX_VISIBLE && visible.at(-1) === '…'
      && body.every((character) => character === '😀')) {
      pass(`long Unicode names end in a safe ellipsis at ${HERO_DONOR_MAX_VISIBLE} visible characters`);
    } else fail(`Unicode truncation produced ${visible.length} chars ending ${JSON.stringify(visible.at(-1))}`);

    const hasUnsafe = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u
      .test(clean + long);
    if (!hasUnsafe && !long.includes('\ufffd')) pass('no control, bidi or broken replacement glyph survives');
    else fail('sanitised output still contains an unsafe or broken glyph');
  }

  // --- 3: serial scope and visible numerals --------------------------------

  console.log('\nserials belong to donor, side and successful bodies');
  {
    const world = build();
    const reinforcements = new LiveReinforcements(world);
    reinforcements.deploy(0, 'heavyTank', golden('ACE'));
    reinforcements.deploy(0, 'heavyTank', golden('ACE'));
    reinforcements.deploy(1, 'heavyTank', golden('ACE'));
    reinforcements.deploy(0, 'heavyTank', golden('OTHER'));

    const aceBlue = world.unitsOf(0).filter((unit) => unit.hero?.donor === 'ACE');
    const aceRed = world.unitsOf(1).filter((unit) => unit.hero?.donor === 'ACE');
    const otherBlue = world.unitsOf(0).filter((unit) => unit.hero?.donor === 'OTHER');
    if (aceBlue.map((unit) => unit.hero.serial).join(',') === '1,2'
      && aceRed[0]?.hero?.serial === 1 && otherBlue[0]?.hero?.serial === 1) {
      pass('same donor/team advances I→II; another team or donor starts at I');
    } else fail(`serial scope is wrong: blue=${aceBlue.map((u) => u.hero?.serial)}, red=${aceRed[0]?.hero?.serial}, other=${otherBlue[0]?.hero?.serial}`);

    const markers = new NamedHeroMarkers(world);
    markers.update(0.94);
    const markerRows = Reflect.get(markers, 'rows');
    const labels = markerRows.map((row) => row.label.text);
    const overlay = new HeroOverlay(world);
    overlay.update(0);
    const cardLabels = Reflect.get(overlay, 'cards').map((row) => row.name.text);
    if (labels.includes('ACE I’S TANK') && labels.includes('ACE II’S TANK')
      && cardLabels.includes('ACE I') && cardLabels.includes('ACE II')) {
      pass('I and II are visible on both persistent plates and hero cards');
    } else fail(`visible serials are incomplete: markers=${labels.join(' / ')}, cards=${cardLabels.join(' / ')}`);

    const freshWorld = build();
    const freshDeploy = new LiveReinforcements(freshWorld);
    freshDeploy.deploy(0, 'heavyTank', golden('ACE'));
    const reset = freshWorld.heroes.active()[0]?.hero?.serial;
    if (reset === 1) pass('a new World starts the match-scoped serial back at I');
    else fail(`a new match started ACE at serial ${reset}`);
  }

  // --- 4: a full army gets treasury, never a ghost tank ---------------------

  console.log('\nfull population means an explicit reserve');
  {
    const world = build();
    for (let i = 0; world.unitCount(0) < 400; i++) {
      world.spawnUnit(defOf('rifleman'), 0, 22 + (i % 20) * 0.3, 22 + Math.floor(i / 20) * 0.3);
    }
    const reinforcements = new LiveReinforcements(world);
    let summons = 0;
    let rollouts = 0;
    let cameraCues = 0;
    world.effects.spawnSummon = () => { summons++; };
    world.effects.spawnRollOut = () => { rollouts++; };
    world.strikeIncoming = () => { cameraCues++; };

    const feed = new LiveFeed(
      (team, unitId, _sender, hero) => reinforcements.deploy(team, unitId, hero),
      (team, unitId) => reinforcements.strike(team, unitId),
      (team, coins) => world.economy.refund(team, coins),
      (team, buff, sender) => world.buffs.grant(team, buff, sender),
    );
    const before = { ...world.economy.ledger(0) };
    feed.accept(gift('Corgi', 'DONOR'));
    feed.update(1);

    const ledger = world.economy.ledger(0);
    const reserve = world.heroes.recent().at(-1);
    if (world.unitCount(0) === 400 && world.heroes.active().length === 0
      && reserve?.type === HeroEventKind.Reserve && reserve.donor === 'DONOR') {
      pass('the capped gift records Reserve and creates no hero entity');
    } else fail(`cap result was units=${world.unitCount(0)}, heroes=${world.heroes.active().length}, event=${reserve?.type}`);

    if (close(ledger.coins - before.coins, 120) && close(ledger.earned - before.earned, 120)
      && ledger.spent === before.spent) {
      pass('reserve preserves the existing +120 treasury refund exactly');
    } else fail(`reserve changed ledger by coins=${ledger.coins - before.coins}, earned=${ledger.earned - before.earned}`);

    const overlay = new HeroOverlay(world);
    overlay.resize(1080, 1920);
    overlay.update(1 / 60);
    const copy = visibleText(overlay.container);
    if (copy.includes('[DONOR]’S GOLDEN TANK — IN RESERVE')
      && copy.some((line) => line.includes('+120 TREASURY'))) {
      pass('the reserve result is donor-named and explicit on screen');
    } else fail(`reserve copy is ${copy.join(' / ')}`);

    let audioContexts = 0;
    const previousAudioContext = globalThis.AudioContext;
    globalThis.AudioContext = class { constructor() { audioContexts++; } };
    try {
      new GoldenTankAudio().update(world);
    } finally {
      if (previousAudioContext === undefined) delete globalThis.AudioContext;
      else globalThis.AudioContext = previousAudioContext;
    }
    if (summons === 0 && rollouts === 0 && cameraCues === 0 && audioContexts === 0
      && world.spotlight === null) {
      pass('reserve plays no summon, rollout, camera cue or hero audio');
    } else fail(`reserve leaked arrival work: summon=${summons}, rollout=${rollouts}, camera=${cameraCues}, audio=${audioContexts}`);

    if (feed.pendingUnits() === 0) pass('the reserve consumes the gift instead of queuing a future body');
    else fail(`${feed.pendingUnits()} reserved bodies remained queued`);

    const disposable = world.unitsOf(0)[0];
    disposable.alive = false;
    world.update(DT);
    feed.update(10);
    const beforeRetry = world.unitsOf(0).filter((unit) => unit.def.id === 'heavyTank').length;
    feed.accept(gift('Corgi', 'DONOR'));
    feed.update(1);
    const deployed = world.unitsOf(0).find((unit) => unit.def.id === 'heavyTank');
    if (beforeRetry === 0 && deployed?.hero?.serial === 1) {
      pass('Reserve consumes no serial; the next successful body is DONOR I');
    } else fail(`reserve leaked a body or serial: before=${beforeRetry}, after=${deployed?.hero?.serial}`);
  }

  // --- 5: real combat owns clamped damage and results -----------------------

  console.log('\ncombat results come from actual health removed');
  {
    const world = build();
    const hero = world.spawnUnit(defOf('heavyTank'), 0, 40, 40);
    world.heroes.attach(hero, golden('GUNNER'), world.elapsed);
    const soldier = world.spawnUnit(defOf('rifleman'), 1, 41, 40);
    soldier.hp = 37;
    const bodyHp = soldier.hp;
    const bodyApplied = soldier.takeDamage(99999, 3 /* AntiTank */, world, hero);
    const afterFirst = { ...hero.hero };
    const duplicateApplied = soldier.takeDamage(99999, 3 /* AntiTank */, world, hero);

    const structure = world.structuresOf(1).find((candidate) => candidate.def.isHeadquarters)
      ?? world.structuresOf(1)[0];
    const structureHp = structure.hp;
    const structureApplied = structure.takeDamage(99999, 3 /* AntiTank */, world, hero);

    if (close(bodyApplied, bodyHp) && duplicateApplied === 0
      && close(structureApplied, structureHp)
      && close(hero.hero.damage, bodyHp + structureHp)) {
      pass(`damage is clamped to ${bodyHp} body + ${structureHp} structure HP`);
    } else fail(`damage accounting was body=${bodyApplied}/${bodyHp}, structure=${structureApplied}/${structureHp}, total=${hero.hero.damage}`);

    if (afterFirst.kills === 1 && hero.hero.kills === 1 && hero.hero.structures === 1) {
      pass('one body and one structure produce exactly 1 kill / 1 structure');
    } else fail(`combat results are kills=${hero.hero.kills}, structures=${hero.hero.structures}`);

    const lastKill = world.killFeed.at(-1);
    if (lastKill?.killer === '[GUNNER] GOLDEN TANK') pass('kill attribution uses the named hero');
    else fail(`kill feed attributed the hero as ${JSON.stringify(lastKill?.killer)}`);

    const enemy = world.spawnUnit(defOf('rifleman'), 1, hero.gx + 1, hero.gy);
    hero.takeDamage(99999, 3 /* AntiTank */, world, enemy);
    const fallen = world.heroes.results().at(-1);
    if (fallen?.type === HeroEventKind.Fallen && fallen.entityId === hero.id
      && fallen.kills === 1 && fallen.structures === 1
      && close(fallen.damage, bodyHp + structureHp)) {
      pass('death freezes the hero result exactly once before cleanup');
    } else fail(`fallen result is ${JSON.stringify(fallen)}`);

    if (world.heroes.active().length === 0) pass('a dead hero leaves the active model immediately');
    else fail('a dead hero remained active');
    world.update(DT);
    if (world.entityById(hero.id) === null) pass('World reap removes the dead hero entity');
    else fail('the dead hero entity survived World reap');
  }

  // --- 6: sparse hero rows survive late join, then clean up -----------------

  console.log('\nsparse identity survives replication and reconnect');
  {
    const side = (units) => ({
      coins: 0, income: 0, earned: 0, spent: 0, rigs: 0,
      units, structures: 0, tier: 1, doctrine: [0, 0, 0, 0],
      rationale: null, advisorRound: 0, play: null, posture: '', wave: 0,
      armySize: units, attackers: 0, target: null, stance: 'defend', attackPattern: 'direct',
      research: {
        points: 0, spent: 0, yieldPerSecond: 0, completed: [], current: null, progress: 0,
      },
      outposts: 0, buffs: [],
    });
    const snapshot = ({ elapsed, heroAlive, eventType }) => ({
      type: 'snapshot',
      match: {
        matchId: 9, seed: SEED, mapSize: MAP_SIZE, prompt: '', startedAt: 0,
        elapsed, winner: null, nextIn: null, running: true, speedIndex: 0,
      },
      defs: ['heavyTank', 'rifleman'],
      units: heroAlive
        ? [[9001, 0, 0, 40, 40, 0, 0.72, 0, 0, 0, 1], [9002, 1, 0, 42, 40, 0, 1, 0, 0, 0, 0]]
        : [[9002, 1, 0, 42, 40, 0, 1, 0, 0, 0, 0]],
      heroes: heroAlive ? [[9001, HeroKind.GoldenTank, 'REMOTE', 2, 3, 4, 678.5, 1]] : [],
      heroEvents: [[
        eventType === HeroEventKind.Fallen ? 8 : 4,
        eventType,
        eventType === HeroEventKind.Fallen ? elapsed : 3,
        0, 9001, HeroKind.GoldenTank, 'REMOTE', 2, 4, 678.5, 1,
        eventType === HeroEventKind.Fallen ? elapsed - 3 : 0,
      ]],
      structures: [], ops: [], sides: [side(heroAlive ? 2 : 1), side(0)],
      feed: {
        connected: true, simulated: false, totalGifts: 1, pending: 0,
        contributed: [299, 0], notices: [],
      },
      outposts: [], spotlight: null, kills: [],
    });

    const living = snapshot({ elapsed: 10, heroAlive: true, eventType: HeroEventKind.Deployed });
    const dead = snapshot({ elapsed: 14, heroAlive: false, eventType: HeroEventKind.Fallen });
    const world = build(false);
    const replica = new WorldReplica(world);
    let arrivals = 0;
    world.effects.spawnSummon = () => { arrivals++; };
    replica.apply(living);

    const hydrated = world.entityById(9001);
    if (world.unitCount(0) === 2 && world.heroes.active().length === 1
      && hydrated?.hero?.donor === 'REMOTE' && hydrated.hero.serial === 2
      && hydrated.hero.kills === 4 && close(hydrated.hero.damage, 678.5)) {
      pass('one sparse HeroRow hydrates one of two units with complete stats');
    } else fail('late-join hydration lost sparse identity or stats');
    if (arrivals === 0) pass('a late join reconstructs state without replaying arrival');
    else fail(`late join replayed ${arrivals} arrivals`);

    replica.apply(living);
    if (world.unitCount(0) === 2 && world.heroes.active().length === 1
      && world.heroes.recent().length === 1) {
      pass('reapplying a snapshot is idempotent for entity, identity and history');
    } else fail('duplicate snapshot duplicated hero state');

    const markers = new NamedHeroMarkers(world);
    markers.update(0.94);
    replica.apply(dead);
    replica.update(1 / 30);
    markers.update(0.94);
    const visibleRows = Reflect.get(markers, 'rows').filter((row) => row.root.visible).length;
    if (world.entityById(9001) === null && world.entityById(9002)?.hero === null
      && world.heroes.active().length === 0 && visibleRows === 0
      && world.heroes.results().at(-1)?.type === HeroEventKind.Fallen) {
      pass('death snapshot removes the entity, active identity and persistent marker');
    } else fail('death snapshot left stale hero state behind');

    const reconnectWorld = build(false);
    const reconnect = new WorldReplica(reconnectWorld);
    reconnect.apply(dead);
    if (reconnectWorld.unitCount(0) === 1 && reconnectWorld.heroes.active().length === 0
      && reconnectWorld.heroes.results().at(-1)?.donor === 'REMOTE') {
      pass('reconnect after death restores the result without resurrecting a hero');
    } else fail('reconnect manufactured a ghost hero or lost its result');
  }

  // --- 7: forty heroes stay pooled and bounded ------------------------------

  console.log('\nforty persistent heroes stay bounded');
  {
    const world = build(false);
    for (let i = 0; i < 40; i++) {
      const unit = world.spawnUnit(defOf('heavyTank'), i % 2, 24 + (i % 10) * 2, 24 + Math.floor(i / 10) * 2);
      world.heroes.attach(unit, golden(`HERO ${i + 1}`), world.elapsed);
    }
    world.camera.zoom = 0.94;
    const markers = new NamedHeroMarkers(world);
    const overlay = new HeroOverlay(world);
    overlay.resize(1080, 1920);
    markers.update(world.camera.zoom);
    overlay.update(0);

    const markerRows = Reflect.get(markers, 'rows');
    const cards = Reflect.get(overlay, 'cards');
    const markerChildren = [...markers.container.children];
    const overlayChildren = [...overlay.container.children];
    const collapsed = visibleText(overlay.container).filter((line) => line.startsWith('+'));
    if (markerRows.length === 40 && markerRows.filter((row) => row.root.visible).length === 40) {
      pass('all 40 living heroes get one pooled battlefield marker');
    } else fail(`40 heroes allocated ${markerRows.length} rows / ${markerRows.filter((r) => r.root.visible).length} visible`);
    if (cards.length === 3 && cards.filter((row) => row.root.visible).length === 3
      && collapsed.some((line) => /\+\d+ GOLDEN TANK/.test(line))) {
      pass('hero cards cap at three and collapse the remaining stories');
    } else fail(`card model expanded ${cards.length} rows with collapsed=${collapsed.join(',')}`);

    const started = process.hrtime.bigint();
    for (let frame = 0; frame < 60; frame++) {
      markers.update(world.camera.zoom);
      overlay.update(1 / 60);
    }
    const msPerFrame = Number(process.hrtime.bigint() - started) / 1e6 / 60;
    const stableMarkers = markerChildren.length === markers.container.children.length
      && markerChildren.every((child, index) => markers.container.children[index] === child);
    const stableOverlay = overlayChildren.length === overlay.container.children.length
      && overlayChildren.every((child, index) => overlay.container.children[index] === child);
    console.log(`  40 heroes: ${msPerFrame.toFixed(3)} ms/frame, ${markerRows.length} marker rows, ${cards.length} card rows`);
    if (stableMarkers && stableOverlay) pass('sixty frames allocate no new marker or card rows');
    else fail('persistent hero presentation allocated rows per frame');
    if (msPerFrame < 1) pass('40-hero presentation costs less than 1 ms/frame headless');
    else fail(`40-hero presentation cost ${msPerFrame.toFixed(2)} ms/frame`);

    for (const entity of world.heroes.active()) entity.alive = false;
    world.reap?.();
    markers.update(world.camera.zoom);
    overlay.update(1 / 60);
    if (world.heroes.active().length === 0
      && markerRows.every((row) => !row.root.visible)
      && cards.every((row) => !row.root.visible)) {
      pass('pooled rows all hide after their heroes are reaped');
    } else fail('hero presentation retained visible rows after cleanup');
  }

  console.log(problems === 0
    ? '\nGOLDEN TANK is one unchanged named heavy, from gift through reconnect'
    : `\n${problems} PROBLEMS`);
} catch (error) {
  fail(`probe crashed: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
} finally {
  await server.close();
}

if (problems > 0) process.exitCode = 1;
