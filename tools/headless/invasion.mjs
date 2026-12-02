/**
 * Can the capital ship be killed?
 *
 *   node tools/headless/invasion.mjs
 *
 * The INVASION brief makes one demand louder than any other: a permanent
 * invulnerable capital ship would ruin the game, so its killability is the whole
 * balance design rather than a concession to it. This probe exists to make that
 * checkable rather than asserted — and to catch the failure mode a shield
 * introduces, which is a pool that quietly refuses damage it should have taken.
 *
 *   1. nothing can build one — it arrives as a gift or not at all
 *   2. one per team, and a second is carried rather than stacked
 *   3. it is a real entity: in the lists, in the hash, targetable
 *   4. the shield absorbs first, completely, and nothing reaches the hull
 *   5. the breaking hit spills its overkill through instead of wasting it
 *   6. the shield comes back after a lull, and not before
 *   7. the hull never regenerates
 *   8. damage stages track the hull and are readable
 *   9. it dies, and the kill attributes to whoever killed it
 *  10. it is immune to nothing: every damage type gets through
 *  11. EMP shuts it down for the full lockout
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
    registry, config, ship, { LiveFeed }] = await Promise.all([
      load('/src/live/Gifts.ts'),
      load('/src/systems/World.ts'),
      load('/src/map/MapGenerator.ts'),
      load('/src/map/PlanSource.ts'),
      load('/src/systems/Bootstrap.ts'),
      load('/src/data/registry.ts'),
      load('/src/core/Config.ts'),
      load('/src/entities/Mothership.ts'),
      load('/src/live/LiveFeed.ts'),
    ]);
  const { defOf, producersOf } = registry;
  const { Mothership, SHIELD_MAX, SHIELD_REGEN, SHIELD_CALM, HULL_MAX } = ship;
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

  // --- 1: nobody builds one --------------------------------------------------

  console.log('\nit arrives as a gift, or not at all');
  {
    const def = defOf('mothership');
    console.log(`  ${def.name}: ${def.hp} hull, ${SHIELD_MAX} shield, altitude ${def.altitude}`);
    const builders = producersOf('mothership');
    console.log(`  buildings that can produce it: ${builders.length}`);
    if (builders.length === 0) pass('no producer can queue one, at any price');
    else fail(`${builders.length} building(s) can build a capital ship`);
    if (def.capital === true) pass('flagged capital, so it spawns as a Mothership');
    else fail('the def is not flagged capital');
    if (def.weapon === null) {
      pass('and it is unarmed for now — killable before dangerous');
    } else fail('the ship has a weapon before it has been proved killable');

    const tiers = gifts.GIFTS.filter((g) => g.label === 'INVASION');
    console.log(`  gift: "${tiers[0].blurb}" (${tiers[0].coins} coins)`);
    if (tiers.every((g) => g.effect.kind === 'capital')) {
      pass('the INVASION tier delivers the ship, not three bombers');
    } else fail('INVASION still routes through the old units effect');
    if (tiers.every((g) => g.coins === 10000)) pass('at 10,000 coins, unchanged');
    else fail('the price moved');
  }

  // --- 2: a fleet, not a single ship -----------------------------------------

  console.log('\na fleet, and a ceiling on it');
  {
    const world = build();
    /*
     * This used to assert the opposite.
     *
     * The cap was one a side, and the check here proved it: the second gift was
     * refused and carried. That was the wrong design — it told the second person
     * to spend ten thousand coins that their gift would be shown to somebody
     * else's match — and it is gone. What is left is a ceiling high enough that
     * a real stream never reaches it, and the carry behaviour at the ceiling.
     */
    const donors = ['PATRON', 'ALSO_PATRON', 'THIRD', 'FOURTH', 'FIFTH', 'SIXTH', 'SEVENTH'];
    const got = donors.map((d) => world.spawnCapitalShip(0, d));
    const flying = world.capitalShipsOf(0);
    const over = got.filter((g) => g === null).length;
    console.log(`  ${donors.length} gifts on one side: ${flying.length} flying, ${over} carried`);
    if (flying.length >= 5) pass('a side can hold a fleet, not one ship');
    else fail(`only ${flying.length} ship(s) took the sky`);
    if (over >= 1) pass('and the ones over the ceiling are refused, to be carried');
    else fail('the ceiling did not hold');

    // Every one of them has its own berth, and none of them is on top of another.
    let closest = Infinity;
    for (let a = 0; a < flying.length; a++) {
      for (let b = a + 1; b < flying.length; b++) {
        closest = Math.min(closest,
          Math.hypot(flying[a].gx - flying[b].gx, flying[a].gy - flying[b].gy));
      }
    }
    console.log(`  closest pair: ${closest.toFixed(1)} tiles apart`);
    if (closest > 5) pass('they berth apart rather than stacking');
    else fail(`two hulls are ${closest.toFixed(1)} tiles apart`);

    /*
     * And they do not fire in unison.
     *
     * Four ships charging, sweeping and launching on the same frame read as one
     * weapon with a loud animation. The cycles are phased from the arrival
     * index, so the beam timers should all be different.
     */
    const timers = flying.map((f) => Math.round(f.ops.beamIn));
    const distinct = new Set(timers).size;
    console.log(`  beam countdowns: ${timers.join(', ')}`);
    if (distinct >= Math.min(3, flying.length)) pass('their weapon cycles are phased apart');
    else fail('the fleet fires in unison');

    const other = world.spawnCapitalShip(1, 'ENEMY_PATRON');
    if (other) pass('and the other side can field its own');
    else fail('the other team was refused a ship');
    if (world.capitalShips().length === flying.length + 1) {
      pass('both sides show up in the panel list');
    } else fail('capitalShips() lost one');
  }

  // --- 2b: whose ship is it ---------------------------------------------------

  console.log('\ntwo sides, two colours');
  {
    const { CapitalSprites } = await load('/src/render/CapitalSprites.ts');
    const { CapitalFxSprites } = await load('/src/render/CapitalFxSprites.ts');
    const accents = config.TEAMS.map((t) => t.accent);
    const alpha = CapitalSprites.bake(SEED, accents[0]);
    const bravo = CapitalSprites.bake(SEED, accents[1]);
    const again = CapitalSprites.bake(SEED, accents[0]);
    if (alpha !== bravo) pass('each side bakes its own hull');
    else fail('both sides share one hull texture set');
    /*
     * The cache is the reason a fleet is affordable.
     *
     * Six ships a side must not mean six bakes a side: the set is keyed on the
     * accent, so the second, third and sixth ship of a side reuse the first
     * one's textures exactly.
     */
    if (again === alpha) pass('and a second ship of that side reuses them');
    else fail('every ship rebakes its own textures');

    const fxA = CapitalFxSprites.bake(SEED, accents[0]);
    const fxB = CapitalFxSprites.bake(SEED, accents[1]);
    if (fxA !== fxB) pass('and the lances are different colours too');
    else fail('both sides fire the same coloured beam');
  }

  // --- 2c: it fires through its own -------------------------------------------

  console.log('\nit aims away from its own, and then it commits');
  {
    const world = build();
    const ship = world.spawnCapitalShip(0, 'PATRON');
    /*
     * Unarmed on both sides, so the only thing in this scenario that can deal
     * damage is the ship.
     *
     * The first version of this check used riflemen, put a friendly building on
     * the beam line eight tiles from fourteen enemy rifles, and then reported
     * that the ship had shot its own barracks. It had not — the enemy had. A
     * test that cannot tell which weapon did the damage is not testing the
     * weapon.
     */
    const target = defOf('engineer');
    const ourMen = defOf('engineer');

    const enemy = world.homePosition(1);
    for (let i = 0; i < 14; i += 1) {
      world.spawnUnit(target, 1, enemy.gx - 10 + (i % 5), enemy.gy - 10 + Math.floor(i / 5));
    }

    // Fire now rather than in twenty seconds.
    ship.ops.beamTimer = 0;
    for (let n = 0; n < 400 && ship.ops.beamPhase !== 'charge'; n += 1) world.update(DT);
    if (ship.ops.beamPhase === 'charge') pass('the beam picks a target and starts charging');
    else fail('the beam never charged');

    /*
     * Now walk our own men into the line it has already chosen.
     *
     * This is the exact situation the whole mechanic is about: the ship aimed at
     * a clean cluster, the ground line lit, and then friendly troops moved into
     * it during the three seconds of the charge. It must not re-check.
     */
    const ours = [];
    for (let i = 0; i < 5; i += 1) {
      const at = ship.ops.lancePoint(0.2 + i * 0.15);
      const man = world.spawnUnit(ourMen, 0, at.gx, at.gy);
      if (man) ours.push({ unit: man, gx: man.gx, gy: man.gy });
    }
    const ourHp = ours.map((m) => m.unit.hp);
    /*
     * The ship's running total, taken now rather than compared to zero.
     *
     * Everything before this point is a real match: the ship has been flying
     * for a quarter of a minute and may already have caught its own troops.
     * That used to be impossible by accident, which is why the check compared
     * an absolute count — and then `Wayfinding` started marching idle men
     * across the map and four of them walked into the beam. The claim being
     * made is about these five, so the measurement is about these five.
     */
    const lossesBefore = ship.friendlyLosses;

    /*
     * Held on the line for the length of the sweep.
     *
     * They are props for the beam, not participants: the claim is that the
     * lance does not check whose troops are under it, and a man who steps out
     * of the way tests nothing. Since the stall watchdog exists they *do* step
     * out of the way — five seconds of standing under a beam is exactly what
     * it force-marches — so the staging pins them.
     */
    for (let n = 0; n < 400 && ship.ops.beamPhase !== 'idle'; n += 1) {
      world.update(DT);
      for (const m of ours) {
        if (!m.unit.alive) continue;
        m.unit.gx = m.gx;
        m.unit.gy = m.gy;
      }
    }

    const hurt = ours.filter((m, i) => !m.unit.alive || m.unit.hp < ourHp[i]).length;
    const dead = ours.filter((m) => !m.unit.alive).length;
    const losses = ship.friendlyLosses - lossesBefore;
    console.log(`  ${hurt} of ${ours.length} of our own were under the beam and took it,`
      + ` ${dead} killed`);
    console.log(`  the ship records ${losses} friendly loss(es) from this sweep`);
    if (hurt === ours.length) pass('the lance does not check whose troops are under it');
    else fail(`only ${hurt} of ${ours.length} under the beam were hit`);
    /*
     * At least, rather than exactly, and the difference is other people.
     *
     * The claim is that a friendly death under this ship's own beam is counted
     * against the ship rather than quietly dropped. It used to be checkable as
     * an equality because nothing else on the map moved; now the stall watchdog
     * marches idle troops across it, and any of them that walk through the
     * lance during these few seconds are real friendly losses that this probe
     * did not stage. Requiring equality would fail the ship for being honest
     * about deaths the test did not arrange.
     */
    if (losses >= dead && dead > 0) {
      pass('and every one of them is counted against the ship, not hidden');
    } else {
      fail(`${dead} died under it but the ship recorded only ${losses}`);
    }
  }

  console.log('\nand it cannot finish a headquarters on its own');
  {
    /*
     * The last tenth of a base belongs to the ground war.
     *
     * A mothership parked over an enemy base with a six-hundred-damage lance on
     * a fifteen-second cycle can take a headquarters apart by itself, which is
     * the orbital-strike problem wearing a hull: the most expensive gift in the
     * game would be able to win a match without anybody's infantry arriving, and
     * the ground war is the thing being broadcast. So it softens the base and
     * then has to wait.
     */
    const world = build();
    const ship = world.spawnCapitalShip(0, 'PATRON');
    const hq = world.structuresOf(1).find((b) => b.def.isHeadquarters === true);
    if (!hq) {
      fail('the enemy has no headquarters to test against');
    } else {
      const floor = Math.round(hq.maxHp * 0.1);
      let hits = 0;
      while (hq.alive && hits < 500) { hq.takeDamage(4000, 3, world, ship); hits += 1; }
      console.log(`  after ${hits} lance-sized hits the enemy HQ sits at`
        + ` ${Math.round(hq.hp)} / ${hq.maxHp} (floor ${floor})`);
      if (hq.alive) pass('the ship alone can never destroy it');
      else fail('a capital ship flattened a headquarters by itself');
      if (Math.round(hq.hp) <= floor + 1) pass('but it takes it all the way down to the floor');
      else fail(`it stopped early, at ${Math.round(hq.hp)}`);

      // And then a rifleman finishes the job, which is the intended ending.
      const trooper = world.spawnUnit(defOf('rifleman'), 0, hq.centreX + 2, hq.centreY);
      let shots = 0;
      while (hq.alive && shots < 4000) { hq.takeDamage(30, 0, world, trooper); shots += 1; }
      console.log(`  a rifleman needed ${shots} rounds to finish it`);
      if (!hq.alive) pass('and ground troops deliver the final blow');
      else fail('infantry could not finish the softened headquarters');
    }
  }

  console.log('\nbut never on its own buildings');
  {
    /*
     * The one place friendly fire stops, checked on its own.
     *
     * A headquarters has no strike floor against a capital ship, so a lance
     * across its own base could destroy it and lose the match for the person who
     * paid for the ship. Nothing else in the scenario can deal damage, so an
     * unchanged hit-point total means the beam and only the beam was in play.
     */
    const world = build();
    const ship = world.spawnCapitalShip(0, 'PATRON');
    for (let n = 0; n < 30; n += 1) world.update(DT);

    // Aim the beam by hand at a patch of our own ground, and put a building of
    // ours across the middle of the sweep.
    const home = world.homePosition(0);
    ship.ops.aimX = home.gx + 6;
    ship.ops.aimY = home.gy + 6;
    ship.ops.aimAngle = 0;
    const mid = ship.ops.lancePoint(0.5);
    // Flatten and drain the ground first: the generator does not owe this test a
    // buildable tile at an arbitrary coordinate, and a refused placement would
    // make the check silently prove nothing.
    world.map.levelPad(Math.round(mid.gx), Math.round(mid.gy), 5);
    world.analyseTerrain();
    const shed = world.spawnStructure(defOf('barracks'), 0,
      Math.round(mid.gx), Math.round(mid.gy));
    if (!shed) {
      fail('could not place a friendly building on the beam line');
    } else {
      const before = shed.hp;
      const men = [];
      for (let i = 0; i < 3; i += 1) {
        const at = ship.ops.lancePoint(0.25 + i * 0.25);
        const man = world.spawnUnit(defOf('engineer'), 0, at.gx + 1, at.gy + 1);
        if (man) men.push({ unit: man, gx: man.gx, gy: man.gy });
      }
      // Force the sweep along that line without letting targeting re-aim.
      ship.ops.beamPhase = 'charge';
      ship.ops.beamPhaseAt = 0.99;
      // Pinned for the same reason as above: they are what the beam is being
      // fired at, and men who walk away prove nothing about the beam.
      for (let n = 0; n < 400 && ship.ops.beamPhase !== 'idle'; n += 1) {
        world.update(DT);
        for (const m of men) {
          if (!m.unit.alive) continue;
          m.unit.gx = m.gx;
          m.unit.gy = m.gy;
        }
      }

      const struck = men.filter((m) => !m.unit.alive).length;
      console.log(`  the sweep killed ${struck} of our own men and took`
        + ` ${before - shed.hp} off our own barracks`);
      if (struck > 0) pass('the same sweep did hit our troops, so it really fired');
      else fail('the forced sweep hit nothing, so the check proved nothing');
      if (shed.hp === before) pass('and it left our building alone');
      else fail(`a friendly building lost ${before - shed.hp} to its own ship`);
    }
  }

  console.log('\nand it prefers a clean shot');
  {
    /*
     * A preference, not a veto.
     *
     * Two clusters, one of them mixed with our own. The ship should take the
     * clean one — and this is worth checking because the failure mode is silent:
     * a weighting that never changes the answer looks exactly like one that
     * works until the day somebody stands under it.
     */
    const world = build();
    const ship = world.spawnCapitalShip(0, 'PATRON');
    const rifle = defOf('rifleman');
    const home = world.homePosition(0);
    const clean = { gx: Math.round(home.gx + 22), gy: Math.round(home.gy + 8) };
    const mixed = { gx: Math.round(home.gx + 8), gy: Math.round(home.gy + 22) };
    for (let i = 0; i < 8; i += 1) {
      world.spawnUnit(rifle, 1, clean.gx + (i % 3), clean.gy + Math.floor(i / 3));
      world.spawnUnit(rifle, 1, mixed.gx + (i % 3), mixed.gy + Math.floor(i / 3));
      world.spawnUnit(rifle, 0, mixed.gx + (i % 3), mixed.gy + Math.floor(i / 3));
    }
    ship.ops.beamTimer = 0;
    for (let n = 0; n < 400 && ship.ops.beamPhase === 'idle'; n += 1) world.update(DT);
    const toClean = Math.hypot(ship.ops.aimX - clean.gx, ship.ops.aimY - clean.gy);
    const toMixed = Math.hypot(ship.ops.aimX - mixed.gx, ship.ops.aimY - mixed.gy);
    console.log(`  aimed ${toClean.toFixed(0)} tiles from the clean cluster,`
      + ` ${toMixed.toFixed(0)} from the mixed one`);
    if (toClean < toMixed) pass('equal enemies, it takes the shot without our men in it');
    else fail('the ship ignored its own troops when choosing a target');
  }

  // --- 2d: it falls, and it stays -----------------------------------------------

  console.log('\nit comes down, and it leaves something');
  {
    const world = build();
    const ship = world.spawnCapitalShip(0, 'PATRON');
    for (let n = 0; n < 60; n += 1) world.update(DT);
    const wasAt = { gx: ship.gx, gy: ship.gy };

    const killer = world.spawnUnit(defOf('interceptor'), 1, ship.gx + 4, ship.gy);
    let hits = 0;
    while (ship.alive && hits < 2000) { ship.takeDamage(400, 1, world, killer); hits += 1; }
    console.log(`  brought down after ${hits} hits`);
    if (!ship.alive) pass('it can still be killed');
    else fail('the ship would not die');

    if (world.crashes.length === 1) pass('and what is left of it is falling');
    else fail(`expected one falling hull, found ${world.crashes.length}`);
    if (world.capitalShipsOf(0).length === 0) {
      pass('the entity is gone the moment the hull is, so it cannot still shoot');
    } else fail('a dead capital ship is still in the unit list');

    let ticks = 0;
    while (world.crashes.length > 0 && ticks < 60 / DT) { world.update(DT); ticks += 1; }
    const fell = (ticks * DT).toFixed(1);
    console.log(`  it was in the air for ${fell}s after dying`);
    if (ticks * DT > 1.5 && ticks * DT < 12) pass('the fall is long enough to watch');
    else fail(`the fall took ${fell}s`);

    if (world.derelicts.length === 1) pass('and a wreck is left where it landed');
    else fail(`expected one wreck, found ${world.derelicts.length}`);
    const grave = world.derelicts[0];
    if (grave) {
      const drift = Math.hypot(grave.gx - wasAt.gx, grave.gy - wasAt.gy);
      console.log(`  the wreck lies ${drift.toFixed(0)} tiles from where it was hit,`
        + ` marked ${grave.donor}`);
      if (drift < 25) pass('near enough to where it died to read as the same ship');
      else fail(`the wreck slid ${drift.toFixed(0)} tiles`);
    }

    // And it stays. Nothing clears it, for the rest of the match.
    for (let n = 0; n < 90 / DT; n += 1) world.update(DT);
    if (world.derelicts.length === 1) pass('and it is still there ninety seconds later');
    else fail('the wreck was cleaned up');
  }

  console.log('\nand a page that only watches does not plant its own');
  {
    /*
     * The bug this exists to stop is two wrecks.
     *
     * A watching page runs its own copy of the fall, from an event that carries
     * a position and nothing else — so it lands a tile or two from where the
     * server's did. Close enough that nobody could tell the animations apart,
     * and far enough that if both pages planted a grave the map would end up
     * with two. The server plants the only one and sends it.
     */
    const world = build();
    const ship = world.spawnCapitalShip(0, 'PATRON');
    for (let n = 0; n < 30; n += 1) world.update(DT);
    world.beginCapitalCrash(0, 'PATRON', ship.gx, ship.gy, ship.z, 5, 0);
    let ticks = 0;
    while (world.crashes.length > 0 && ticks < 60 / DT) { world.replicaTick(DT); ticks += 1; }
    console.log(`  the fall finished under replicaTick in ${(ticks * DT).toFixed(1)}s,`
      + ` leaving ${world.derelicts.length} wreck(s)`);
    if (ticks * DT < 12) pass('a watching page runs the fall to the ground');
    else fail('the fall never finished on a replicating page');
    if (world.derelicts.length === 0) pass('and plants nothing — the grave comes down the wire');
    else fail('a replicating page planted its own wreck');
  }

  // --- 3: it is a real entity ------------------------------------------------

  console.log('\nit is in the world, not over it');
  {
    const world = build();
    const ship0 = world.spawnCapitalShip(0, 'PATRON');
    const inList = world.unitsOf(0).includes(ship0);
    console.log(`  in the team list=${inList}  airborne=${ship0.isAirborne}  `
      + `alive=${ship0.alive}`);
    if (inList) pass('it is in the side it fights for');
    else fail('the ship is not in any entity list');
    if (ship0.isAirborne) pass('and in the air, so it blocks no ground pathing');
    else fail('the ship is on the ground');

    // Findable by the thing targeting uses.
    world.update(DT);
    let found = false;
    world.unitHash.query(ship0.gx, ship0.gy, 40, (u) => { if (u === ship0) found = true; });
    console.log(`  found by a spatial query: ${found}`);
    if (found) pass('the hash finds it, so enemy targeting can reach it');
    else fail('nothing can find the ship to shoot at it');

    /*
     * It moves on purpose, and it never bolts.
     *
     * This check used to assert the ship barely moved at all, which was right
     * when holding a point was the whole behaviour. It has states now: HOLD sits
     * back over its own half, ADVANCE walks forward to the contested line, and
     * SIEGE parks over the enemy base — so a ship that has not moved in twenty
     * seconds of ADVANCE is the broken one. What still has to be true is the
     * thing the original check was protecting: it crosses the map at a *capital
     * ship's* pace, never faster than a few tiles a second, and it does not
     * teleport.
     */
    const from = { x: ship0.gx, y: ship0.gy };
    let worstStep = 0;
    let prev = { x: ship0.gx, y: ship0.gy };
    for (let i = 0; i < 600; i++) {
      world.update(DT);
      worstStep = Math.max(worstStep, Math.hypot(ship0.gx - prev.x, ship0.gy - prev.y) / DT);
      prev = { x: ship0.gx, y: ship0.gy };
    }
    const moved = Math.hypot(ship0.gx - from.x, ship0.gy - from.y);
    console.log(`  after 20s it has moved ${moved.toFixed(1)} tiles`
      + `, fastest ${worstStep.toFixed(2)} tiles/s, state ${ship0.ops.state}`);
    /*
     * Holding still has to mean holding still.
     *
     * The patrol swings seven tiles in x and three in y, so anything inside a
     * dozen is the patrol and anything beyond it is the ship going somewhere.
     * This caught a real fault: the arrival put it a third of the way toward the
     * middle of the map and HOLD kept it a third of the way toward the enemy's
     * base, and it slid eighteen tiles closing the gap between the two.
     */
    const holding = ship0.ops.state === 'hold' || ship0.ops.state === 'translate-in';
    if (moved > 0.2) pass('it moves rather than sitting on a coordinate');
    else fail('the ship has not moved at all in twenty seconds');
    if (!holding || moved < 12) pass('and while holding, it patrols rather than travels');
    else fail(`the ship covered ${moved.toFixed(1)} tiles while supposedly holding`);
    if (worstStep < 4) pass('and it moves at a capital ship pace, never a dash');
    else fail(`the ship covered ${worstStep.toFixed(2)} tiles in a second`);
  }

  // --- 4-7: the shield -------------------------------------------------------

  console.log('\nshield first, and completely');
  {
    const world = build();
    const target = world.spawnCapitalShip(0, 'PATRON');
    const shooter = world.spawnUnit(defOf('rifleman'), 1, target.gx + 3, target.gy);

    const before = target.hp;
    target.takeDamage(1000, 1 /* Kinetic */, world, shooter);
    console.log(`  1000 into a full shield: shield ${target.shield}, hull ${target.hp}`);
    if (target.hp === before) pass('not one point reached the hull');
    else fail(`${before - target.hp} damage leaked through a full shield`);
    if (Math.abs(target.shield - (SHIELD_MAX - 1000)) < 1) pass('and the shield took all of it');
    else fail(`the shield is at ${target.shield}`);

    // The breaking hit must not waste its overkill.
    target.shield = 100;
    const hullBefore = target.hp;
    target.takeDamage(600, 1, world, shooter);
    const spilled = hullBefore - target.hp;
    console.log(`  600 into a 100 shield: shield ${target.shield}, `
      + `${spilled.toFixed(0)} spilled to the hull`);
    if (target.shield === 0) pass('the shield broke');
    else fail('the shield survived a hit larger than itself');
    if (spilled > 0) pass('and the overkill went through rather than being wasted');
    else fail('the breaking hit gave the ship a free frame of immunity');
    if (target.shieldJustBroke) pass('the break is flagged, for the SHIELDS DOWN beat');
    else fail('nothing recorded the shield breaking');

    // Regeneration: not before the lull, and then steadily.
    target.shield = 0;
    for (let i = 0; i < Math.round((SHIELD_CALM - 2) / DT); i++) world.update(DT);
    const early = target.shield;
    for (let i = 0; i < Math.round(6 / DT); i++) world.update(DT);
    const later = target.shield;
    console.log(`  shield ${early.toFixed(0)} at ${SHIELD_CALM - 2}s, `
      + `${later.toFixed(0)} four seconds after the lull`);
    if (early === 0) pass(`nothing comes back inside the ${SHIELD_CALM}s lull`);
    else fail(`the shield regenerated ${early.toFixed(0)} too early`);
    if (later > SHIELD_REGEN * 2) pass('and then it comes back steadily');
    else fail('the shield never recovered');

    // The hull, never.
    const wounded = target.hp;
    for (let i = 0; i < Math.round(30 / DT); i++) world.update(DT);
    console.log(`  hull ${wounded.toFixed(0)} -> ${target.hp.toFixed(0)} after 30s`);
    if (target.hp <= wounded) pass('the hull does not heal, ever');
    else fail('the hull regenerated');
  }

  // --- 8: damage states ------------------------------------------------------

  console.log('\nyou can see how hurt it is');
  {
    const world = build();
    const target = world.spawnCapitalShip(0, 'PATRON');
    const seen = [];
    for (const frac of [1, 0.6, 0.4, 0.1]) {
      target.hp = HULL_MAX * frac;
      seen.push(`${Math.round(frac * 100)}%=${target.damageStage}`);
    }
    console.log(`  ${seen.join('  ')}`);
    const stages = [1, 0.6, 0.4, 0.1].map((f) => {
      target.hp = HULL_MAX * f;
      return target.damageStage;
    });
    if (stages[0] === 0 && stages[3] === 3 && stages.every((v, i) => i === 0 || v >= stages[i - 1])) {
      pass('four stages, and they only ever get worse');
    } else fail(`the damage stages read ${stages.join(', ')}`);
  }

  // --- 9-10: it dies, to anything -------------------------------------------

  console.log('\nit is immune to nothing');
  {
    for (const [name, type] of [['Kinetic', 1], ['AntiTank', 2], ['Explosive', 3],
      ['Energy', 5]]) {
      const world = build();
      const target = world.spawnCapitalShip(0, 'PATRON');
      const shooter = world.spawnUnit(defOf('rifleman'), 1, target.gx + 3, target.gy);
      target.shield = 0;
      const before = target.hp;
      target.takeDamage(500, type, world, shooter);
      const dealt = before - target.hp;
      console.log(`  ${name.padEnd(10)} 500 -> ${dealt.toFixed(0)} through the hull`);
      if (dealt > 0) pass(`${name} damages it`);
      else fail(`${name} did nothing — the ship is immune to a damage type`);
    }

    const world = build();
    const target = world.spawnCapitalShip(0, 'PATRON');
    const killer = world.spawnUnit(defOf('rifleman'), 1, target.gx + 3, target.gy);
    target.shield = 0;
    let hits = 0;
    while (target.alive && hits < 400) { target.takeDamage(200, 1, world, killer); hits++; }
    console.log(`  killed after ${hits} hits of 200 through ${HULL_MAX} hull`);
    if (!target.alive) pass('a sustained push brings it down');
    else fail('the ship survived four hundred hits — it cannot be killed');
    if (world.capitalShip(0) === null) pass('and the side no longer has one flying');
    else fail('a dead ship is still counted as on station');
  }

  // --- 11: FREEZE shuts it down ---------------------------------------------

  console.log('\nan EMP seals it up');
  {
    const world = build();
    const target = world.spawnCapitalShip(0, 'PATRON');
    const shooter = world.spawnUnit(defOf('rifleman'), 1, target.gx + 3, target.gy);
    target.shield = 0;
    target.takeDamage(1, 5 /* EMP */, world, shooter);
    console.log(`  disabled=${target.isDisabled} for ${target.disabledFor.toFixed(1)}s`);
    if (target.isDisabled) pass('FREEZE disables a capital ship like anything else');
    else fail('the ship shrugged off an EMP');

    // And the shield stays down while it is out.
    const held = target.shield;
    for (let i = 0; i < Math.round(3 / DT); i++) world.update(DT);
    console.log(`  shield ${held.toFixed(0)} -> ${target.shield.toFixed(0)} while disabled`);
    if (target.shield <= held) pass('and it cannot recover its shield while it is out');
    else fail('the shield regenerated through an EMP lockout');
  }

  // --- 12: it moves, on every page ------------------------------------------

  console.log('\nit is a ship, not a picture of one');
  {
    const world = build();
    const ship0 = world.spawnCapitalShip(0, 'PATRON');
    const rig = ship0.view.children[0];
    const ringOf = () => {
      // The habitat ring's texture is the readable proof that the sections are
      // turning: it is the one part that must never stop for the whole match.
      const parts = rig.children;
      return parts.map((c) => c.texture).filter(Boolean).length > 0
        ? parts[parts.length - 4]?.texture : null;
    };
    void ringOf;

    /*
     * The check that matters: a page replicating an authoritative world runs
     * `replicaTick`, never `update`. The animation lived in `update`, so on
     * `/live` the ship arrived as a static sprite — no ring, no dish, no
     * turrets, no plumes.
     */
    const before = rig.children.map((c) => c.texture);
    for (let i = 0; i < 30; i++) world.replicaTick(DT);
    const after = rig.children.map((c) => c.texture);
    const changed = before.filter((t, i) => t !== after[i]).length;
    console.log(`  after a second of replicaTick, ${changed} section(s) changed frame`);
    if (changed > 0) pass('the sections turn on a page that only watches');
    else fail('the ship is a static sprite when replicating — nothing animates');

    /*
     * It must never be drawn travelling backwards.
     *
     * The check that matters, and the two earlier versions both failed it: one
     * never turned the hull at all, and one aimed it at the enemy's base, which
     * is a bearing rather than a heading. The ship drifts back and forth on
     * station, so half of every cycle it was moving one way with its bow
     * pointing the other.
     *
     * Sampled across a couple of full patrol cycles, comparing the direction it
     * is actually moving in *screen* space against the direction the hull is
     * drawn pointing. A short grace is allowed around each turn: the ship has a
     * deadzone and a dwell so it cannot strobe, which necessarily means a beat
     * where it is moving one way and has not turned yet.
     */
    const iso = (gx, gy) => (gx - gy) * 32;
    let backwards = 0;
    let moving = 0;
    let prev = iso(ship0.gx, ship0.gy);
    let flips = 0;
    let wasFlipped = rig.scale.x < 0;
    for (let i = 0; i < Math.round(90 / DT); i++) {
      world.update(DT);
      const now = iso(ship0.gx, ship0.gy);
      const v = (now - prev) / DT;
      prev = now;
      const flipped = rig.scale.x < 0;
      if (flipped !== wasFlipped) { flips++; wasFlipped = flipped; }
      // Only judge it while it is genuinely under way.
      if (Math.abs(v) < 12) continue;
      moving++;
      if ((v > 0) !== flipped) backwards++;
    }
    const share = moving > 0 ? backwards / moving : 1;
    console.log(`  90s of patrol: moving for ${moving} ticks, `
      + `${(share * 100).toFixed(1)}% of them drawn backwards, ${flips} turns`);
    if (share < 0.12) pass('the bow follows the direction of travel');
    else fail(`the ship is drawn backwards ${(share * 100).toFixed(0)}% of the time it moves`);
    if (flips >= 2 && flips <= 8) pass('and it turns at the ends of its patrol, not constantly');
    else fail(`the hull flipped ${flips} times in 90 seconds`);
  }

  console.log(problems === 0
    ? '\nit arrives, it holds station, and it can be brought down'
    : `\n${problems} PROBLEMS`);
} finally {
  await server.close();
}
