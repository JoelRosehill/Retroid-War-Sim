/**
 * Does the monument stand, and can it ever matter?
 *
 *   node tools/headless/monument.mjs
 *
 * The 7,000-coin tier now owns a purpose-built Colossus chassis and a matching
 * statue. This probe keeps the original permanence promises honest while also
 * proving the cheaper Road Titan still clears instead of setting a statue.
 *
 *   1. two purpose-built Colossi, separate from the 1,000-coin Road Titan
 *   2. both carry the donor's name, numbered, and numbered again on a repeat
 *   3. only a Colossus sets a monument; the 1,000-coin Road Titan never does
 *   4. the inscription is read, never estimated, and never flatters
 *   5. the monument is not an entity, so nothing can shoot, block or path on it
 *   6. the cap degrades the oldest rather than accumulating for ever
 *   7. and every statue reaches the page the gift is watched on
 */
import { createServer } from 'vite';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { installDomStub } from './dom-stub.js';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
globalThis.localStorage ??= { getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {} };
/*
 * The plate is rasterised inside the simulation rather than inside the sprite
 * bake, so unlike every other texture in the project it is not skipped by the
 * `SpriteLibrary` stub. See `dom-stub.js`.
 */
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
    { defOf }, config, { HeroKind }, { MAX_MONUMENTS, inscription }] =
    await Promise.all([
      load('/src/live/Gifts.ts'),
      load('/src/systems/World.ts'),
      load('/src/map/MapGenerator.ts'),
      load('/src/map/PlanSource.ts'),
      load('/src/systems/Bootstrap.ts'),
      load('/src/data/registry.ts'),
      load('/src/core/Config.ts'),
      load('/src/systems/Heroes.ts'),
      load('/src/systems/Monuments.ts'),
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
    world.update(DT);
    return world;
  };

  /** Put a named machine of the correct tier on the field and kill it. */
  const fell = (world, kind, donor, gx, gy, opts = {}) => {
    const unitId = kind === HeroKind.Colossus ? 'colossus' : 'roadTitan';
    const unit = world.spawnUnit(defOf(unitId), 0, gx, gy);
    if (!unit) return null;
    world.heroes.attach(unit, { kind, donor }, world.elapsed - (opts.stood ?? 0));
    if (opts.kills) unit.hero.kills = opts.kills;
    unit.takeDamage(999999, 1, world, null);
    return unit;
  };

  // --- 1: the two tiers stay distinct ---------------------------------------

  console.log('\ntwo purpose-built Colossi; the cheaper Road Titan stays distinct');
  {
    const w = defOf('mechWalker');
    console.log(`  ${w.name}: ${w.hp} hp, ${w.cost} build, crush=${w.crush}`);
    if (w.hp === 1450 && w.cost === 1450) pass('1450 hp at 1450 build, unchanged');
    else fail(`the walker is now ${w.hp} hp at ${w.cost}`);

    const titan = gifts.GIFTS.filter((g) => g.label === 'TITAN');
    const mine = gifts.GIFTS.filter((g) => g.label === 'ROAD TITAN');
    console.log(`  TITAN: ${titan.map((g) => `${g.effect.count} x ${g.effect.unitId}`).join(', ')}`
      + `  ·  ROAD TITAN: ${mine.map((g) => g.effect.unitId).join(', ')}`);
    if (titan.length === 2 && titan.every((g) => g.effect.count === 2
      && g.effect.unitId === 'colossus' && g.effect.lance === true)) {
      pass('exactly two purpose-built Colossi per gift');
    } else fail('the TITAN tier no longer deploys a lance of two');

    const chassis = defOf('colossus');
    const perMachine = titan[0].coins / titan[0].effect.count;
    const cheap = mine[0].coins;
    console.log(`  Colossus: ${chassis.hp} hp, ${chassis.cost} notional build`
      + `  ·  ${perMachine} coins each against ${cheap} for ROAD TITAN`);
    if (chassis.colossus === true && chassis.hp === 3400 && chassis.tier === 99) {
      pass('the 7,000-coin tier has its own unbuildable gift chassis');
    } else fail('the Colossus has fallen back to an ordinary production unit');
  }

  // --- 2: the copy, and the naming ------------------------------------------

  console.log('\ntwo colossi, named apart');
  {
    const blurbs = [...new Set(gifts.GIFTS.filter((g) => g.label === 'TITAN').map((g) => g.blurb))];
    console.log(`  blurb: "${blurbs[0]}"`);
    if (blurbs.length === 1) pass('both sides say the same thing');
    else fail('the two sides promise different things');
    if (/two|2|colossi|pair|lance/i.test(blurbs[0])) pass('it no longer says "a colossus" of a pair');
    else fail(`the blurb still describes one machine: "${blurbs[0]}"`);
    if (!/statue/i.test(blurbs[0]) || /stay|remain/i.test(blurbs[0])) {
      pass('and the second clause is something the code actually does');
    } else fail('the blurb still promises an unbuilt statue');

    const world = build();
    const a = world.spawnUnit(defOf('colossus'), 0, 40, 40);
    const b = world.spawnUnit(defOf('colossus'), 0, 42, 40);
    world.heroes.attach(a, { kind: HeroKind.Colossus, donor: 'PATRON' }, world.elapsed);
    world.heroes.attach(b, { kind: HeroKind.Colossus, donor: 'PATRON' }, world.elapsed);
    console.log(`  serials: ${a.hero.serial} and ${b.hero.serial}`);
    if (a.hero.serial === 1 && b.hero.serial === 2) pass('the pair is -01 and -02');
    else fail(`the pair numbered ${a.hero.serial} and ${b.hero.serial}`);

    // A second gift from the same donor continues rather than restarting.
    const c = world.spawnUnit(defOf('colossus'), 0, 44, 40);
    const d = world.spawnUnit(defOf('colossus'), 0, 46, 40);
    world.heroes.attach(c, { kind: HeroKind.Colossus, donor: 'PATRON' }, world.elapsed);
    world.heroes.attach(d, { kind: HeroKind.Colossus, donor: 'PATRON' }, world.elapsed);
    console.log(`  a second gift: ${c.hero.serial} and ${d.hero.serial}`);
    if (c.hero.serial === 3 && d.hero.serial === 4) pass('a repeat continues at -03 and -04');
    else fail(`the second gift numbered ${c.hero.serial} and ${d.hero.serial}`);
  }

  // --- 3: only TITAN leaves anything ----------------------------------------

  console.log('\nthe 1,000-coin Road Titan still clears');
  {
    const world = build();
    fell(world, HeroKind.Titan, 'CHEAPER', 50, 50, { stood: 90, kills: 5 });
    console.log(`  a ROAD TITAN fell: ${world.monuments.list.length} monuments`);
    if (world.monuments.list.length === 0) pass('a 1,000-coin Road Titan leaves no landmark');
    else fail('the cheap tier is setting monuments — the premium buys nothing');

    // An ordinary AI-built walker has no hero at all.
    const plain = world.spawnUnit(defOf('mechWalker'), 0, 52, 50);
    plain.takeDamage(999999, 1, world, null);
    if (world.monuments.list.length === 0) pass('and an ordinary walker never does');
    else fail('an unnamed walker set a monument');

    fell(world, HeroKind.Colossus, 'PATRON', 54, 50, { stood: 252, kills: 23 });
    console.log(`  a Colossus fell: ${world.monuments.list.length} monuments`);
    if (world.monuments.list.length === 1) pass('a 7,000-coin walker stays where it fell');
    else fail('the TITAN machine left nothing');
  }

  // --- 4: the inscription ---------------------------------------------------

  console.log('\nwhat the plate says');
  {
    const world = build();
    fell(world, HeroKind.Colossus, 'PATRON', 60, 60, { stood: 252, kills: 23 });
    const [name, stats] = inscription(world.monuments.list[0]);
    console.log(`  "${name}"  /  "${stats}"`);
    if (name === 'PATRON') pass('the name line is the donor');
    else fail(`the name line reads "${name}"`);
    if (stats === 'STOOD 4M 12S  23 KILLS') pass('and the stats are the real ones');
    else fail(`the stats read "${stats}"`);

    /*
     * The plate can only draw what the 3x5 stencil font has glyphs for. A
     * middle dot or a lowercase letter does not fail loudly — it silently
     * vanishes and leaves a hole in the inscription.
     */
    const drawable = /^[A-Z0-9\-. ]*$/;
    if (drawable.test(name) && drawable.test(stats)) pass('every character can actually be drawn');
    else fail('the inscription contains glyphs the plate font does not have');

    // The dismal case has to be as truthful as the impressive one.
    const world2 = build();
    fell(world2, HeroKind.Colossus, 'UNLUCKY', 60, 60, { stood: 4, kills: 0 });
    const [, dismal] = inscription(world2.monuments.list[0]);
    console.log(`  fell during boot-up: "${dismal}"`);
    if (dismal === 'STOOD 0M 04S  0 KILLS') pass('an embarrassing plate is still an honest plate');
    else fail(`the dismal case reads "${dismal}"`);

    // And nothing anywhere claims it survived.
    const revival = /\b(SURVIVED|LASTED|RETURNED|LIVES|IMMORTAL)\b/i;
    if (!revival.test(dismal) && !revival.test(stats)) {
      pass('and no wording implies the machine came through');
    } else fail('the inscription overstates what happened');
  }

  // --- 5: the monument cannot touch the war ---------------------------------

  console.log('\nit cannot be shot, blocked on, or pathed around');
  {
    const world = build();
    fell(world, HeroKind.Colossus, 'PATRON', 45, 45, { stood: 60, kills: 3 });
    const monument = world.monuments.list[0];
    console.log(`  standing at ${monument.gx.toFixed(1)}, ${monument.gy.toFixed(1)}`);

    /*
     * The structural argument, asserted rather than assumed. A monument is a
     * view and a depth key; it is in none of the lists the simulation reaches
     * into, so there is no code path that could target, damage or path around
     * it even if somebody wanted one.
     */
    const inUnits = [...world.unitsOf(0), ...world.unitsOf(1)].some((u) => u === monument);
    const inStructures = [...world.structuresOf(0), ...world.structuresOf(1)]
      .some((s) => s === monument);
    if (!inUnits && !inStructures) pass('it is in neither entity list');
    else fail('the monument was registered as an entity');

    let hashHits = 0;
    world.unitHash.query(monument.gx, monument.gy, 3, () => { hashHits++; });
    const nearby = [...world.unitsOf(0), ...world.unitsOf(1)].filter(
      (u) => u.alive && Math.hypot(u.gx - monument.gx, u.gy - monument.gy) <= 3,
    ).length;
    console.log(`  spatial hash within 3 tiles: ${hashHits} items, ${nearby} of them real units`);
    if (hashHits === nearby) pass('the spatial hash does not know it exists');
    else fail('the monument is in the spatial hash and can be found by targeting');

    const tile = { x: Math.floor(monument.gx), y: Math.floor(monument.gy) };
    const passable = world.nav.passable(tile.x, tile.y, 0 /* MoveClass.Ground */);
    console.log(`  ground under it passable=${passable}`);
    if (passable) pass('units walk straight through it');
    else fail('the monument blocked the nav grid');

    if (typeof monument.hp === 'undefined' && typeof monument.takeDamage === 'undefined') {
      pass('and it has no health and no way to be damaged');
    } else fail('the monument has a damage surface');
  }

  // --- 6: the cap -----------------------------------------------------------

  console.log('\neight stand, and the ninth costs the oldest');
  {
    const world = build();
    const wanted = MAX_MONUMENTS + 3;
    for (let i = 0; i < wanted; i++) {
      fell(world, HeroKind.Colossus, `PATRON${i}`, 30 + i * 3, 30, { stood: 30 + i, kills: i });
    }
    console.log(`  ${wanted} titans fell: ${world.monuments.list.length} standing, `
      + `${world.monuments.lost} degraded`);
    if (world.monuments.list.length === MAX_MONUMENTS) pass(`capped at ${MAX_MONUMENTS}`);
    else fail(`${world.monuments.list.length} monuments are standing`);
    if (world.monuments.lost === wanted - MAX_MONUMENTS) {
      pass('and the overflow is counted rather than hidden');
    } else fail(`${world.monuments.lost} were reported degraded`);

    // Oldest first: the newest arrival is always the one still standing.
    const donors = world.monuments.list.map((m) => m.donor);
    console.log(`  standing: ${donors.join(' ')}`);
    if (donors.includes(`PATRON${wanted - 1}`) && !donors.includes('PATRON0')) {
      pass('the oldest went and the newest stayed');
    } else fail('the cap dropped the wrong monuments');

    /*
     * And the sorter must not be left holding the dead.
     *
     * A degraded monument destroys its display object; if its depth-sort entry
     * stays in the world's list, the very next frame walks a destroyed Pixi
     * container and throws in `structureDidChange`, taking the renderer down
     * with it. Found in the browser, not here — so it is asserted here now.
     */
    world.syncViews();
    pass('the depth sort survives a monument being degraded');

    // Two that fall in one place must read as two.
    const world2 = build();
    fell(world2, HeroKind.Colossus, 'A', 40, 40, { stood: 10, kills: 1 });
    fell(world2, HeroKind.Colossus, 'B', 40, 40, { stood: 10, kills: 1 });
    const [m1, m2] = world2.monuments.list;
    const gap = Math.hypot(m1.gx - m2.gx, m1.gy - m2.gy);
    console.log(`  two fell on one spot: ${gap.toFixed(2)} tiles apart`);
    if (world2.monuments.list.length === 2 && gap > 1) pass('they set side by side, not merged');
    else fail(`the two monuments are ${gap.toFixed(2)} tiles apart`);
  }

  // --- 7: and the broadcast stands the same landmarks -----------------------

  console.log('\nvisible on a page that is only watching');
  {
    const world = build();
    fell(world, HeroKind.Colossus, 'PATRON', 55, 55, { stood: 252, kills: 23 });
    fell(world, HeroKind.Colossus, 'PATRON', 62, 55, { stood: 90, kills: 4 });

    const round1 = (n) => Math.round(n * 10) / 10;
    const round2 = (n) => Math.round(n * 100) / 100;
    const rows = world.monuments.list.map((m) => [
      m.id, m.team, round1(m.gx), round1(m.gy), round2(m.facing),
      m.serial, round1(m.stoodFor), m.kills, round1(m.fellAt), m.donor,
    ]);
    const wire = JSON.parse(JSON.stringify({ monuments: rows }));
    console.log(`  on the wire: ${wire.monuments.length} monuments`);
    if (wire.monuments.length === 2) pass('both landmarks travel');
    else fail(`${wire.monuments.length} reached the wire`);

    const watching = build();
    for (const row of wire.monuments) {
      const [id, team, gx, gy, facing, serial, stoodFor, kills, fellAt, donor] = row;
      watching.applyMonument({ id, team, gx, gy, facing, donor, serial, stoodFor, kills, fellAt });
    }
    console.log(`  watching page: ${watching.monuments.list.length} standing`);
    if (watching.monuments.list.length === 2) pass('a page that saw neither death stands both');
    else fail(`the watching page has ${watching.monuments.list.length}`);

    /*
     * Applied repeatedly, because the full list is sent every snapshot. Two
     * statues in one place is the failure this guards, and it is the reason
     * `set` is keyed by id rather than appending.
     */
    for (let i = 0; i < 5; i++) {
      for (const row of wire.monuments) {
        const [id, team, gx, gy, facing, serial, stoodFor, kills, fellAt, donor] = row;
        watching.applyMonument({ id, team, gx, gy, facing, donor, serial, stoodFor, kills, fellAt });
      }
    }
    console.log(`  after five more snapshots: ${watching.monuments.list.length} standing`);
    if (watching.monuments.list.length === 2) pass('and re-applying the snapshot builds nothing twice');
    else fail(`repeated snapshots produced ${watching.monuments.list.length} monuments`);

    // The plate has to say the same thing on both pages.
    const here = inscription(world.monuments.list[0]);
    const there = inscription(watching.monuments.list[0]);
    console.log(`  plate here: "${here[1]}"  ·  there: "${there[1]}"`);
    if (here[0] === there[0] && here[1] === there[1]) {
      pass('the inscription is identical on both');
    } else fail('the two views disagree about what the plate says');
  }

  console.log(problems === 0
    ? '\ntwo fell, and the ground kept them'
    : `\n${problems} PROBLEMS`);
} finally {
  await server.close();
}
