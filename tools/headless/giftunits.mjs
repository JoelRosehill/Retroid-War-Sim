/**
 * Does every cheap gift now send something the enemy cannot build?
 *
 * Three tiers delivered the enemy's own troops — the one-coin SQUAD sent
 * riflemen, the twenty-coin ARMOUR sent light tanks, the five-hundred-coin
 * HORDE sent twenty more riflemen — and the golden tank was the one named hero
 * with no ability. This checks the four things that changed:
 *
 *   · each of the three sends a unit no barracks or factory produces
 *   · the ghost tank vanishes into its own smoke when hit, and guns lose it
 *   · shock troopers land charging: faster, firing double-time, at the enemy
 *   · the horde carries its donor's name now, which it never did
 *   · the golden tank's kills pay its side, and the card can say how much
 *
 *   node tools/headless/giftunits.mjs 88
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
  const [{ World }, { generateMap }, { resolveMapPlan }, { seedBases, seedOutposts },
    gifts, registry, profiles, { ShockTrooper, WAR_CRY_SECONDS, CHARGE_SPEED },
    { GhostTank, SMOKE_RELOAD }, { LiveReinforcements }, { HordeRelease },
    { HeroKind }, config] = await Promise.all([
      load('/src/systems/World.ts'),
      load('/src/map/MapGenerator.ts'),
      load('/src/map/PlanSource.ts'),
      load('/src/systems/Bootstrap.ts'),
      load('/src/live/Gifts.ts'),
      load('/src/data/registry.ts'),
      load('/src/ai/Profiles.ts'),
      load('/src/entities/ShockTrooper.ts'),
      load('/src/entities/GhostTank.ts'),
      load('/src/live/LiveReinforcements.ts'),
      load('/src/live/HordeRelease.ts'),
      load('/src/systems/Heroes.ts'),
      load('/src/core/Config.ts'),
    ]);
  const { SpriteLibrary } = await load('/src/render/SpriteLibrary.ts');
  const { TerrainRenderer } = await load('/src/render/TerrainRenderer.ts');
  const { defOf, BUILDINGS } = registry;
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
  const run = (world, seconds, hold) => {
    for (let i = 0; i < Math.round(seconds / DT); i++) {
      world.update(DT);
      if (hold) hold();
    }
  };
  const open = (world) => {
    const mid = Math.round(world.map.size / 2);
    return world.nav.nearestPassable(mid, mid, 0, 20) ?? { x: mid, y: mid };
  };

  // --- 1. the enemy cannot build any of them ---------------------------------
  console.log('\nwhat the three cheap tiers send now');
  {
    const tiers = { SQUAD: 'giftVolunteer', ARMOUR: 'ghostTank', HORDE: 'shockTrooper' };
    const produced = new Set();
    for (const b of BUILDINGS) for (const id of b.produces ?? []) produced.add(id);
    const composed = new Set();
    for (const p of profiles.PROFILES) for (const e of p.composition ?? []) composed.add(e.id);

    for (const [label, want] of Object.entries(tiers)) {
      const rows = gifts.GIFTS.filter((g) => g.label === label);
      const sends = rows.map((g) => g.effect.unitId);
      const exclusive = !produced.has(want) && !composed.has(want);
      console.log(`  ${label.padEnd(7)} sends ${sends.join(', ')}`
        + ` — buildable by the AI: ${exclusive ? 'no' : 'YES'}`);
      if (rows.length === 2 && sends.every((id) => id === want)) {
        pass(`${label} sends its own unit on both sides`);
      } else fail(`${label} still sends ${sends.join(', ')}`);
      if (exclusive) pass(`and nothing the enemy builds is a ${defOf(want).name}`);
      else fail(`the enemy can build ${want} too`);
    }

    const golden = gifts.GIFTS.filter((g) => g.label === 'GOLDEN TANK');
    if (golden.every((g) => /gold/i.test(g.blurb) && /kill/i.test(g.blurb))) {
      pass('and the golden tank’s blurb names its new trick');
    } else fail('the golden tank blurb does not mention what its kills do');
  }

  // --- 2. the ghost tank -------------------------------------------------------
  console.log('\nthe ghost tank, hit once');
  {
    const world = build();
    const at = open(world);
    const tank = world.spawnUnit(defOf('ghostTank'), 0, at.x + 0.5, at.y + 0.5);
    const buddy = world.spawnUnit(defOf('rifleman'), 0, at.x + 2.5, at.y + 0.5);
    const far = world.spawnUnit(defOf('rifleman'), 0, at.x + 12.5, at.y + 0.5);
    const gunner = world.spawnUnit(defOf('lightTank'), 1, at.x + 7.5, at.y + 0.5);
    run(world, 0.2);

    if (tank instanceof GhostTank) pass('it is built as its own class');
    else fail('the ghost tank was built as an ordinary vehicle');

    const seenBefore = !world.targeting.hiddenByTacticalSmoke(gunner, tank);
    tank.takeDamage(40, 0, world, gunner);
    const hidden = world.targeting.hiddenByTacticalSmoke(gunner, tank);
    console.log(`  before the hit visible=${seenBefore}; after, hidden=${hidden},`
      + ` screen ${tank.screenedFor.toFixed(1)}s, reload ${tank.reload.toFixed(0)}s`);
    if (seenBefore && hidden) pass('one hit, and the gun that fired it has lost it');
    else fail('the tank stayed visible after its smoke went up');

    const buddyHidden = world.targeting.hiddenByTacticalSmoke(gunner, buddy);
    const farHidden = world.targeting.hiddenByTacticalSmoke(gunner, far);
    if (buddyHidden && !farHidden) {
      pass('the rifleman beside it is inside the screen, the one far off is not');
    } else fail(`screen cover was wrong: beside=${buddyHidden}, far=${farHidden}`);

    // A second hit straight after must not fire again: it is reloading.
    const salvos = tank.salvos;
    tank.takeDamage(40, 0, world, gunner);
    if (tank.salvos === salvos) pass(`and it reloads rather than firing on every hit (${SMOKE_RELOAD}s)`);
    else fail('a second hit fired a second salvo immediately');

    // An ordinary light tank in the same smoke stays a target — the rule stands.
    const plain = world.spawnUnit(defOf('lightTank'), 0, at.x + 1.5, at.y + 1.5);
    plain.screenedFor = 6;
    if (!world.targeting.hiddenByTacticalSmoke(gunner, plain)) {
      pass('a tank without launchers is still visible in smoke');
    } else fail('an ordinary tank became invisible in smoke');

    run(world, 7);
    if (!world.targeting.hiddenByTacticalSmoke(gunner, tank)) {
      pass('and when the smoke clears it can be seen again');
    } else fail('the ghost tank stayed hidden after its screen ran out');
  }

  // --- 3. shock troopers -------------------------------------------------------------
  console.log('\nshock troopers, landing');
  {
    const world = build();
    const at = open(world);
    const trooper = world.spawnUnit(defOf('shockTrooper'), 0, at.x + 0.5, at.y + 0.5);
    world.spawnUnit(defOf('rifleman'), 1, at.x + 14.5, at.y + 0.5);
    if (trooper instanceof ShockTrooper) pass('it is built as its own class');
    else fail('the shock trooper was built as an ordinary rifleman');

    run(world, 0.5);
    console.log(`  half a second in: charging=${trooper.charging},`
      + ` ${trooper.chargeLeft.toFixed(1)}s left, top speed ${trooper.maxSpeed.toFixed(2)}`
      + ` against ${defOf('shockTrooper').speed}, leased ${trooper.forcedMarch.toFixed(1)}s`);
    if (trooper.charging && Math.abs(trooper.maxSpeed - defOf('shockTrooper').speed * CHARGE_SPEED) < 0.01) {
      pass('it lands charging, at the charge speed');
    } else fail('it did not start charging on landing');
    if (trooper.forcedMarch > 0 && trooper.hasMoveGoal) {
      pass('and the charge is an order nobody can call back');
    } else fail('the charge was not ordered, or not leased');

    /*
     * Ground covered, against a trooper whose cry is already spent.
     *
     * Two worlds, same spawn, same order, same three seconds — the only
     * difference is whether the charge is live. The first version of this
     * measured straight-line displacement and failed a trooper that was running
     * flat out round a hill; summing the steps against a control measures the
     * sprint and nothing else.
     */
    const sprint = (spent) => {
      const w = build();
      const spot = open(w);
      const man = w.spawnUnit(defOf('shockTrooper'), 0, spot.x + 0.5, spot.y + 0.5);
      w.spawnUnit(defOf('rifleman'), 1, spot.x + 14.5, spot.y + 0.5);
      // A cry already spent: the body has "arrived" long enough ago.
      if (spent) man.materialiseSeconds = -(WAR_CRY_SECONDS + 1);
      w.update(DT);
      man.forcedMarch = 5;
      man.orderMove(spot.x + 14, spot.y, w, 2, true);
      let covered = 0;
      let last = { gx: man.gx, gy: man.gy };
      for (let i = 0; i < Math.round(3 / DT); i++) {
        w.update(DT);
        covered += Math.hypot(man.gx - last.gx, man.gy - last.gy);
        last = { gx: man.gx, gy: man.gy };
      }
      return covered;
    };
    const charging = sprint(false);
    const walking = sprint(true);
    console.log(`  three seconds: charging ${charging.toFixed(1)} tiles,`
      + ` the same trooper with its cry spent ${walking.toFixed(1)}`);
    if (charging > walking * 1.35) pass('and it actually runs at the enemy');
    else fail(`the charge covered ${charging.toFixed(1)} against ${walking.toFixed(1)}`);

    run(world, WAR_CRY_SECONDS);
    if (!trooper.charging && Math.abs(trooper.maxSpeed - defOf('shockTrooper').speed) < 0.01) {
      pass('the cry is spent after its time and it walks like anyone else');
    } else fail('the charge never ended');

    /*
     * Double-time fire, measured on the weapon's own cycle: the cooldown
     * should drain at twice the rate while charging and at the normal rate
     * afterwards.
     */
    const fresh = world.spawnUnit(defOf('shockTrooper'), 0, at.x + 3.5, at.y + 3.5);
    run(world, 0.1);
    fresh.cooldown = 1;
    run(world, 0.3);
    const drained = 1 - fresh.cooldown;
    console.log(`  a charging trooper's cooldown drained ${drained.toFixed(2)}s in 0.3s`);
    if (drained > 0.55) pass('and its gun cycles at double time while it charges');
    else fail(`the cooldown drained only ${drained.toFixed(2)}s`);
  }

  // --- 4. the horde carries its donor ------------------------------------------------
  console.log('\na HORDE through the real march scheduler');
  {
    const world = build();
    const reinforcements = new LiveReinforcements(world);
    const horde = new HordeRelease(
      world, (team, slot, donor) => reinforcements.deployMarcher(team, slot, donor),
    );
    const before = new Set(world.unitsOf(0).map((u) => u.id));
    horde.request(0, 20, 'HORDEFAN');
    for (let i = 0; i < Math.round(6 / DT); i++) {
      horde.update(DT);
      world.update(DT);
    }
    const arrived = world.unitsOf(0).filter((u) => !before.has(u.id));
    const troopers = arrived.filter((u) => u instanceof ShockTrooper);
    const named = arrived.filter((u) => u.boughtBy === 'HORDEFAN');
    console.log(`  ${arrived.length} arrived: ${troopers.length} shock troopers,`
      + ` ${named.length} carrying the donor`);
    if (arrived.length === 20 && troopers.length === 20) pass('twenty, and every one a shock trooper');
    else fail(`${arrived.length} arrived, ${troopers.length} of them shock troopers`);
    if (named.length === arrived.length && arrived.length > 0) {
      pass('and every body carries the donor’s name, which the old horde never did');
    } else fail(`${named.length} of ${arrived.length} carried the donor`);
  }

  // --- 5. the golden tank pays -----------------------------------------------------
  console.log('\nthe golden tank’s kills');
  {
    const world = build();
    const at = open(world);
    const tank = world.spawnUnit(defOf('heavyTank'), 0, at.x + 0.5, at.y + 0.5);
    world.heroes.attach(tank, { kind: HeroKind.GoldenTank, donor: 'MIDAS' }, world.elapsed);
    const victim = world.spawnUnit(defOf('lightTank'), 1, at.x + 4.5, at.y + 0.5);
    /*
     * Read on the same frame as the kill, not a tick later.
     *
     * The treasury also earns from rigs every tick, so a reading taken after
     * `run` includes a few credits of ordinary income — which the first version
     * of this check did, and then accused the gold tank of an overpayment and an
     * ungilded tank of a bounty. The kill resolves synchronously; so does this.
     */
    const coinsBefore = world.economy.coins(0);
    victim.takeDamage(99999, 0, world, tank);
    const paid = world.economy.coins(0) - coinsBefore;
    console.log(`  killed a ${victim.def.name} (${victim.def.cost}):`
      + ` treasury +${Math.round(paid)}, card reads ${tank.hero.bounty}`);
    if (paid > 0 && Math.abs(paid - tank.hero.bounty) < 1) {
      pass('its kill paid its side, and the record says exactly how much');
    } else fail(`treasury moved ${paid}, the record says ${tank.hero.bounty}`);

    const plain = world.spawnUnit(defOf('heavyTank'), 0, at.x + 0.5, at.y + 3.5);
    const other = world.spawnUnit(defOf('lightTank'), 1, at.x + 4.5, at.y + 3.5);
    const again = world.economy.coins(0);
    other.takeDamage(99999, 0, world, plain);
    if (world.economy.coins(0) - again < 1) pass('an ordinary heavy tank’s kill pays nothing');
    else fail('an ungilded tank’s kill paid a bounty too');
  }

  console.log(`\ngiftunits ok=${ok} FAIL=${bad}`);
} finally {
  await server.close();
}

process.exit(bad === 0 ? 0 : 1);
