/**
 * Does the craft descend, and does it only take the dead?
 *
 *   node tools/headless/ufo.mjs
 *
 * UFO was fiction in two clauses that failed for different reasons. "Craft
 * descend" was free — nothing stopped the aircraft actually descending. "Take
 * people away" needed a death *presentation* override, and the entire risk of
 * that idea is it quietly becoming a mechanic. So most of this probe is about
 * the beam not doing anything.
 *
 *   1. one gunship, 690 hp, 24 rounds, 44 splash — untouched
 *   2. it genuinely starts high and descends, and holds fire until it arrives
 *   3. the beam fires only on a kill, only on infantry, only from the craft
 *   4. it never touches anything living, and never delays a death
 *   5. concurrent beams are capped, and everyone over the cap still dies visibly
 *   6. the silhouette is a disc, and does not read as an aeroplane from any angle
 *   7. the rim lights report the hull's health without a health bar
 *   8. it climbs back out once the magazine is empty
 *   9. and the beam reaches the page the gift is actually watched on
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
    { defOf }, config] = await Promise.all([
      load('/src/live/Gifts.ts'),
      load('/src/systems/World.ts'),
      load('/src/map/MapGenerator.ts'),
      load('/src/map/PlanSource.ts'),
      load('/src/systems/Bootstrap.ts'),
      load('/src/data/registry.ts'),
      load('/src/core/Config.ts'),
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

  // --- 1: the craft is untouched --------------------------------------------

  console.log('\none gunship, twenty-four rounds');
  {
    const g = defOf('gunship');
    console.log(`  ${g.name}: ${g.hp} hp, ${g.cost} build, ${g.ordnance} rounds, `
      + `${g.weapon.damage} damage, ${g.weapon.splash} splash`);
    if (g.hp === 690 && g.ordnance === 24) pass('690 hp and 24 rounds, unchanged');
    else fail(`the craft is now ${g.hp} hp with ${g.ordnance} rounds`);
    if (g.weapon.damage === 44 && g.weapon.splash === 1.5) {
      pass('44 splash damage over 1.5 tiles, unchanged');
    } else fail(`the gun is now ${g.weapon.damage} over ${g.weapon.splash}`);

    /*
     * The tier stopped being a gunship, and this check had not been told.
     *
     * UFO now spawns a `Saucer` — a ship that abducts living units and holds
     * them — and everything about that tier is covered by `saucer.mjs`, which
     * is where its 38 checks live. What is left here is the gunship itself,
     * which still exists as a `SKYBRIDGE` unit and whose numbers the checks
     * above are still worth pinning.
     */
    const tiers = gifts.GIFTS.filter((t) => t.label === 'UFO');
    if (tiers.length === 2 && tiers.every((t) => t.effect.kind === 'saucer')) {
      pass('both sides still get exactly one saucer — see saucer.mjs for the tier');
    } else fail('the UFO tier no longer deploys a saucer to each side');
  }

  // --- 2: it actually descends ----------------------------------------------

  console.log('\nit comes down out of the sky');
  {
    const world = build();
    const g = defOf('gunship');
    const craft = world.spawnUnit(g, 0, 40, 40);

    console.log(`  spawns at z ${craft.z.toFixed(1)}, cruise is ${g.altitude}`);
    if (craft.z > g.altitude * 2) pass('it arrives well above its firing altitude');
    else fail(`it spawned at ${craft.z}, barely above cruise`);
    if (!craft.hasOrdnance) pass('and it holds fire on the way down');
    else fail('it can already shoot while still descending');

    const heights = [];
    for (let i = 0; i < 4; i++) {
      for (let t = 0; t < Math.round(0.5 / DT); t++) craft.update(DT, world);
      heights.push(+craft.z.toFixed(1));
    }
    console.log(`  descent: ${heights.join(' -> ')}`);
    const falling = heights.every((v, i) => i === 0 || v <= heights[i - 1]);
    if (falling) pass('it descends rather than teleporting to altitude');
    else fail(`the descent read ${heights.join(' -> ')}`);
    if (craft.hasOrdnance) pass('and once it arrives, it is ready to work');
    else fail(`still not ready to fire at z ${craft.z.toFixed(1)}`);

    // A craft with no descent flag must be unchanged.
    const plain = world.spawnUnit(defOf('heavyBomber'), 0, 45, 45);
    console.log(`  a bomber spawns at z ${plain.z.toFixed(1)} of ${defOf('heavyBomber').altitude}`);
    if (Math.abs(plain.z - defOf('heavyBomber').altitude) < 0.01 && plain.hasOrdnance) {
      pass('nothing else in the roster changed');
    } else fail('the descent leaked onto aircraft that never asked for it');
  }

  // --- 3 & 4: the beam only ever takes the already-dead ---------------------

  console.log('\nit takes bodies, and only bodies');
  {
    const world = build();
    const craft = world.spawnUnit(defOf('gunship'), 0, 30, 30);
    let beams = 0;
    const realAbduct = world.effects.spawnAbduction.bind(world.effects);
    world.effects.spawnAbduction = (...args) => { beams++; return realAbduct(...args); };

    // A living infantryman, shot but not killed, must not be touched.
    const survivor = world.spawnUnit(defOf('rifleman'), 1, 31, 30);
    survivor.takeDamage(10, 1, world, craft);
    console.log(`  survivor at ${survivor.hp.toFixed(0)} hp, alive=${survivor.alive}, `
      + `beams=${beams}`);
    if (survivor.alive && beams === 0) pass('a unit that lived is never lifted');
    else fail('the beam fired on something that was still standing');

    // Killed by the craft: taken.
    const victim = world.spawnUnit(defOf('rifleman'), 1, 31, 30);
    victim.takeDamage(9999, 1, world, craft);
    console.log(`  infantry killed by the craft: alive=${victim.alive}, beams=${beams}`);
    if (!victim.alive && beams === 1) pass('an infantryman it kills is taken');
    else fail(`the beam did not play for a confirmed kill (beams=${beams})`);

    // The kill must already be in the feed by the time anything is drawn.
    const feedHit = world.killFeed.some((k) => k.at === world.elapsed || k.killer);
    if (feedHit) pass('and the kill is in the feed — the beam is after the fact');
    else fail('the kill feed did not receive the death');

    // Killed by something else: ordinary death.
    const before = beams;
    const rifle = world.spawnUnit(defOf('rifleman'), 0, 32, 30);
    const shotByInfantry = world.spawnUnit(defOf('rifleman'), 1, 32.5, 30);
    shotByInfantry.takeDamage(9999, 0, world, rifle);
    console.log(`  killed by a rifleman instead: beams=${beams}`);
    if (beams === before) pass('a kill the craft did not make plays no beam');
    else fail("the beam fired for a kill the craft did not make");

    // A vehicle it kills gets a wreck, not a lift.
    const tank = world.spawnUnit(defOf('lightTank'), 1, 33, 30);
    tank.takeDamage(9999, 1, world, craft);
    console.log(`  vehicle killed by the craft: beams=${beams}`);
    if (beams === before) pass('armour is never hauled into the sky');
    else fail('the craft lifted a tank');
  }

  // --- 5: the cap ------------------------------------------------------------

  console.log('\nsix at once, four beams');
  {
    const world = build();
    const craft = world.spawnUnit(defOf('gunship'), 0, 60, 60);
    let taken = 0;
    let ordinary = 0;
    const realAbduct = world.effects.spawnAbduction.bind(world.effects);
    world.effects.spawnAbduction = (...args) => {
      const played = realAbduct(...args);
      if (played) taken++; else ordinary++;
      return played;
    };

    for (let i = 0; i < 8; i++) {
      const v = world.spawnUnit(defOf('rifleman'), 1, 61 + i * 0.2, 60);
      v.takeDamage(9999, 1, world, craft);
    }
    console.log(`  eight killed at once: ${taken} taken, ${ordinary} refused`);
    if (taken > 0 && taken <= 4) pass(`concurrent beams capped at ${taken}`);
    else fail(`${taken} beams ran at once`);
    if (taken + ordinary === 8) pass('and everyone over the cap still got a death');
    else fail('some deaths played nothing at all');
  }

  // --- 6: it is a disc, from every angle ------------------------------------

  console.log('\nnot an aeroplane');
  {
    const { drawAircraft } = await load('/src/render/sprites/units.ts');
    const { teamRamp } = await load('/src/render/Palette.ts');
    const ramp = teamRamp(0x2f6fb5, 0x8fc6ff);
    const g = defOf('gunship');

    if (g.visual.disc > 0) pass(`drawn as a disc ${g.visual.disc}px across`);
    else fail('the gunship has no disc silhouette');
    const parts = ['wingSpan', 'wingChord', 'rotor'].filter((k) => g.visual[k] > 0);
    if (parts.length === 0 && !g.visual.tail && !g.visual.pylons) {
      pass('no wings, no tail, no rotor, no pylons');
    } else fail(`it still carries ${[...parts, g.visual.tail && 'tail'].filter(Boolean)}`);

    /*
     * The real test of "does it read as an aeroplane": does its footprint swing
     * as it turns? A fuselage-and-wings figure is long one way and short the
     * other, so its bounding box changes shape completely between facings. A
     * disc's does not, because a disc looks the same from everywhere — which is
     * the whole reason it reads as a hovering object rather than a flying one.
     */
    /*
     * Measured against the aeroplanes rather than against a number.
     *
     * Two earlier versions of this check asserted a shape constant — an aspect
     * ratio, then a share of rows at full width — and both were failing the art
     * for missing a target I had invented, which measures my guess and nothing
     * else. The brief's actual test is comparative: *if it reads as an
     * aeroplane, the silhouette is wrong*. So the craft is measured beside the
     * two aeroplanes already in the roster, which nothing in this work touched.
     */
    const profile = (def) => {
      const shapes = [];
      for (let facing = 0; facing < 8; facing++) {
        const px = drawAircraft(def.visual, ramp, facing);
        const rows = [];
        let x0 = 999, x1 = -1;
        for (let y = 0; y < px.height; y++) {
          let count = 0;
          for (let x = 0; x < px.width; x++) {
            if (px.data[(y * px.width + x) * 4 + 3] === 0) continue;
            count++;
            if (x < x0) x0 = x; if (x > x1) x1 = x;
          }
          if (count > 0) rows.push(count);
        }
        shapes.push({ w: x1 - x0 + 1, h: rows.length, rows });
      }
      const widths = shapes.map((b) => b.w);
      const heights = shapes.map((b) => b.h);
      return {
        // How much the footprint reshapes itself over a full turn. An aeroplane
        // is long one way and short the other; a disc is a disc from anywhere.
        swing: Math.max(...widths) - Math.min(...widths)
          + Math.max(...heights) - Math.min(...heights),
        // The top row, as a share of the widest. A dome tapers to a point; a
        // fuselage with a tail fin does not.
        crown: shapes[0].rows[0] / shapes[0].w,
        w: shapes[0].w, h: shapes[0].h,
        widths, heights,
      };
    };

    const disc = profile(g);
    const planes = [defOf('heavyBomber'), defOf('fighterJet')].map(profile);
    console.log(`  saucer:  ${Math.min(...disc.widths)}-${Math.max(...disc.widths)} wide, `
      + `${Math.min(...disc.heights)}-${Math.max(...disc.heights)} tall over 8 facings, `
      + `swing ${disc.swing}, crown ${(disc.crown * 100) | 0}%`);
    for (const [i, plane] of planes.entries()) {
      console.log(`  ${['bomber', 'jet'][i].padEnd(8)} ${Math.min(...plane.widths)}-`
        + `${Math.max(...plane.widths)} wide, ${Math.min(...plane.heights)}-`
        + `${Math.max(...plane.heights)} tall, swing ${plane.swing}`);
    }

    const leastPlaneSwing = Math.min(...planes.map((p) => p.swing));
    if (disc.swing * 3 <= leastPlaneSwing) {
      pass(`its footprint barely moves as it turns (${disc.swing} against `
        + `${planes.map((p) => p.swing).join(' and ')}) — it hovers, it does not fly`);
    } else fail(`it reshapes itself like an aeroplane as it turns (${disc.swing})`);

    if (disc.crown < 0.4) pass('and it tapers to a dome rather than carrying a fin');
    else fail(`its top row is ${(disc.crown * 100) | 0}% of its width — that is not a dome`);
  }

  // --- 7: the lights are the health bar -------------------------------------

  console.log('\nten lights, and the hull it is losing');
  {
    const world = build();
    const craft = world.spawnUnit(defOf('gunship'), 0, 50, 50);

    /*
     * Counted off the draws themselves rather than off the health arithmetic,
     * so this measures what a viewer would actually see on the ring. A lit
     * light paints a glow and a core; a dead one paints a single dark square.
     */
    const ring = () => {
      const tally = { lit: 0, dead: 0 };
      craft.rimSprite.fill = ({ color }) => {
        if (color === 0xe6d8ff) tally.lit++;
        if (color === 0x2a2333) tally.dead++;
        return craft.rimSprite;
      };
      craft.syncView();
      return tally;
    };

    const full = ring();
    console.log(`  undamaged: ${full.lit} lit, ${full.dead} out`);
    if (full.lit === 10 && full.dead === 0) pass('all ten lights burn on an untouched hull');
    else fail(`an undamaged craft showed ${full.lit} lit and ${full.dead} out`);

    const seen = [];
    for (const fraction of [0.75, 0.45, 0.15]) {
      craft.hp = craft.maxHp * fraction;
      const t = ring();
      seen.push(`${(fraction * 100) | 0}%:${t.lit}`);
      if (t.lit + t.dead !== 10) {
        fail(`the ring lost a slot at ${fraction} health (${t.lit}+${t.dead})`);
      }
    }
    console.log(`  lights lit by health — ${seen.join('  ')}`);
    const counts = seen.map((s) => Number(s.split(':')[1]));
    if (counts.every((v, i) => i === 0 || v < counts[i - 1])) {
      pass('they go out as the hull does, so the ring is the health read');
    } else fail(`the count read ${counts.join(' -> ')}`);
    if (counts.at(-1) > 0) pass('and a craft still flying still shows a light');
    else fail('a living craft went completely dark');

    // A slot that has failed is still drawn, or the audience is counting gaps
    // in a ring whose size they can no longer see.
    craft.hp = craft.maxHp * 0.15;
    const dim = ring();
    if (dim.dead > 0) pass('a failed light stays on the hull, dark, in its slot');
    else fail('dead lights vanish instead of going out');

    /*
     * And they have to actually turn.
     *
     * Cheap, and worth having because rotation is the one part of this craft
     * that cannot be checked from a single frame — a still screenshot of a
     * frozen ring and a turning one are the same picture. Draw, wait real time,
     * draw again, and see whether it moved.
     */
    craft.hp = craft.maxHp;
    craft.syncView();
    const still = craft.rimPhase;
    await new Promise((done) => setTimeout(done, 120));
    craft.syncView();
    const turnedIdle = craft.rimPhase - still;

    craft.state = 2 /* UnitState.Attacking */;
    craft.syncView();
    const mark = craft.rimPhase;
    await new Promise((done) => setTimeout(done, 120));
    craft.syncView();
    const turnedFiring = craft.rimPhase - mark;

    console.log(`  rotation over 120ms: ${turnedIdle.toFixed(3)} rad idle, `
      + `${turnedFiring.toFixed(3)} rad firing`);
    if (turnedIdle > 0) pass('the ring turns between frames');
    else fail('the rim lights are frozen — the rotation clock is not advancing');
    if (turnedFiring > turnedIdle) pass('and it quickens while the gun is working');
    else fail('firing does not speed the rotation up');
  }

  // --- 8: and it leaves the way it came -------------------------------------

  console.log('\nit climbs back out');
  {
    const world = build();
    const craft = world.spawnUnit(defOf('gunship'), 0, 40, 40);
    // Bring it down first, so the climb is measured from working altitude.
    for (let t = 0; t < Math.round(6 / DT); t++) craft.update(DT, world);
    const working = craft.z;

    craft.rounds = 0;
    const climb = [];
    for (let i = 0; i < 4; i++) {
      for (let t = 0; t < Math.round(1 / DT); t++) craft.update(DT, world);
      climb.push(+craft.z.toFixed(1));
    }
    console.log(`  empty at z ${working.toFixed(1)}, then ${climb.join(' -> ')}`);
    if (climb.at(-1) > working * 1.5) pass('an empty craft climbs rather than flying off level');
    else fail(`it stayed at ${climb.at(-1)} after emptying its magazine`);
    if (climb.every((v, i) => i === 0 || v >= climb[i - 1])) {
      pass('and the ascent mirrors the descent instead of blinking out');
    } else fail(`the climb read ${climb.join(' -> ')}`);

    // The exit must not have quietly cost it the rearm cycle it always had.
    const g = defOf('gunship');
    if (g.rearmTime === 20 && g.ordnance === 24) pass('the rearm cycle is untouched — it is an altitude, not a mechanic');
    else fail('the departure changed how the craft rearms');
  }

  // --- 9: the beam reaches the broadcast ------------------------------------

  console.log('\nvisible on a page that is only watching');
  {
    const world = build();
    const craft = world.spawnUnit(defOf('gunship'), 0, 70, 70);

    const victim = world.spawnUnit(defOf('rifleman'), 1, 71, 70);
    victim.takeDamage(9999, 1, world, craft);
    const shotByRifle = world.spawnUnit(defOf('rifleman'), 1, 72, 70);
    shotByRifle.takeDamage(9999, 1, world, world.spawnUnit(defOf('rifleman'), 0, 72.5, 70));

    console.log(`  published: ${world.abductions.length} abduction(s) for 2 deaths`);
    if (world.abductions.length === 1 && world.abductions[0].id === victim.id) {
      pass('only the death the craft caused is published');
    } else fail(`the wire carried ${world.abductions.length} rows`);

    /*
     * Exactly the row `world-server.mjs` builds and exactly what `Replica`
     * does with it. The victim's position is deliberately not on the wire —
     * the receiving page had him a frame ago — so what has to survive the trip
     * is the identity, and that is what this asserts.
     */
    const round1 = (n) => Math.round(n * 10) / 10;
    const round2 = (n) => Math.round(n * 100) / 100;
    const taken = world.abductions
      .filter((a) => world.elapsed - a.at <= 2)
      .map((a) => [a.id, round1(a.fromZ), round2(a.at)]);
    const wire = JSON.parse(JSON.stringify({ taken }));
    const takenBy = new Map();
    for (const [id, fromZ] of wire.taken ?? []) takenBy.set(id, fromZ);

    console.log(`  on the wire: ${JSON.stringify(wire.taken)}`);
    if (takenBy.has(victim.id)) pass('the receiving page can find the body it belongs to');
    else fail('the abduction did not survive serialisation');
    if (!takenBy.has(shotByRifle.id)) pass('and it cannot find one for a kill the craft did not make');
    else fail('a rifleman kill arrived as an abduction');
    if (takenBy.get(victim.id) > 0) pass('with the altitude the beam came from');
    else fail('the beam has no origin altitude to fall from');

    // A page that missed the moment must not replay it. The freshness filter
    // is the only thing standing between a late joiner and a phantom beam.
    world.elapsed += 5;
    const stale = world.abductions.filter((a) => world.elapsed - a.at <= 2);
    console.log(`  five seconds later: ${stale.length} row(s) still sent`);
    if (stale.length === 0) pass('a late joiner is not shown a beam for a body it never had');
    else fail('stale abductions are still going out');
  }

  console.log(problems === 0
    ? '\nit descends, it works, it leaves — and it only ever claims the dead'
    : `\n${problems} PROBLEMS`);
} finally {
  await server.close();
}
