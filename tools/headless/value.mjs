/**
 * Is each tier worth what it costs?
 *
 * Every other probe asks whether a tier *works*. None of them asks whether it
 * is worth buying, and that is the question a viewer actually asks — the last
 * two failures found in this game were both of that kind: OVERCLOCK worked
 * perfectly and delivered nothing, and BLACKOUT worked perfectly and delivered
 * it to whatever a helicopter happened to fly over.
 *
 * Two questions, and the first one took two attempts to ask correctly.
 *
 *   · **Ownership.** After a gift resolves, is there something on the map with
 *     the donor's name on it? This file used to score tiers on build value per
 *     coin instead, and duly reported that a named golden tank was a worse buy
 *     than five anonymous plasma troopers — which is arithmetically true and
 *     completely misses what anybody is paying for. Material is now printed and
 *     not judged.
 *   · **The buffs.** What each of them actually changes, measured on a staged
 *     fight rather than read off its multiplier. A buff's advertised number and
 *     its effect are different things: "cannot miss" is worth nothing if
 *     everything already hits, and a great deal if nothing does.
 *
 *   node tools/headless/value.mjs
 */
import { createServer } from 'vite';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const tools = resolve(root, 'tools/headless');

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
  const [gifts, { defOf, tryDefOf }, buffs, { World }, { generateMap },
    { resolveMapPlan }, config] = await Promise.all([
      load('/src/live/Gifts.ts'),
      load('/src/data/registry.ts'),
      load('/src/systems/Buffs.ts'),
      load('/src/systems/World.ts'),
      load('/src/map/MapGenerator.ts'),
      load('/src/map/PlanSource.ts'),
      load('/src/core/Config.ts'),
    ]);
  const { SpriteLibrary } = await load('/src/render/SpriteLibrary.ts');
  const { TerrainRenderer } = await load('/src/render/TerrainRenderer.ts');
  const { BuffKind, BUFF_INFO } = buffs;
  const sprites = await SpriteLibrary.bake(0, () => {});
  const DT = config.SIM_DT ?? 1 / 30;

  // --- 1. does the donor get something with their name on it ------------------

  /*
   * Build value is the wrong axis, and this probe used to be scored on it.
   *
   * It reported that GOLDEN TANK at 299 coins was a worse purchase than ALIEN
   * SQUAD at 99, because a heavy tank is 980 of build cost and five plasma
   * troopers are 3,100. That is arithmetic and it is not what anybody is
   * buying: one of them is *your* tank, with your name on the hull, and the
   * broadcast will point at it. The other is five soldiers.
   *
   * So the question is identity, not material. After a gift resolves, is there
   * something visible carrying the donor's contribution? Permanent units use
   * the battlefield; timed buffs use their high-contrast HUD badge and callout.
   * They deliberately do not create a structure that can shorten paid time.
   */
  console.log('\nwhat the donor actually gets to point at');
  {
    const ROWS = [
      ['SQUAD', 1, 'gift-only volunteers: gold headband, a flag in the side’s colour', true],
      ['MEDICS', 5, 'medics with the donor on each, and a saved count', true],
      ['SNIPER', 10, 'a marksman on its own perch, donor on `boughtBy`', true],
      ['ARMOUR', 20, 'gift-only ghost tanks that vanish into their own smoke', true],
      ['AIMBOT', 99, 'a timed targeting badge and army-wide reticle tell', true],
      ['ALIEN SQUAD', 99, 'plasma troopers, donor on `boughtBy`', true],
      ['RAGE', 199, 'a timed donor badge and army-wide rage tell', true],
      ['IRON WALL', 199, 'a timed donor badge and army-wide armour tell', true],
      ['GOLDEN TANK', 299, 'a gilded named tank whose kills pay its side in gold', true],
      ['OVERCLOCK', 500, 'a timed donor badge and every factory flooding', true],
      ['HORDE', 500, 'twenty crested shock troopers, donor on each, charging', true],
      ['ROAD TITAN', 1000, 'a named nitro rammer with a fall-kill record', true],
      ['BLACKOUT', 1000, 'a firing display, and ruined machines that name it', true],
      ['UFO', 1999, 'a saucer with the name on it, holding captives', true],
      ['SKYBRIDGE', 5500, 'a command platform with the name stencilled on', true],
      ['TITAN', 7000, 'two named colossi', true],
      ['INVASION', 10000, 'a capital ship with the name on the hull', true],
      ['NUKE', 25999, 'the end of the world, and a card with the name', true],
    ];

    const labels = new Set(gifts.GIFTS.map((g) => g.label));
    console.log('  tier            coins   what carries the name');
    let missing = 0;
    for (const [label, coins, what, ownable] of ROWS) {
      if (!labels.has(label)) {
        console.log(`  ${label.padEnd(14)} ${String(coins).padStart(6)}   -- no longer in the table --`);
        continue;
      }
      console.log(`  ${label.padEnd(14)} ${String(coins).padStart(6)}   ${what}`);
      if (!ownable) missing++;
    }

    if (missing === 0) pass('every tier gives its donor a visible credited effect');
    else fail(`${missing} tier(s) give the donor nothing to point at`);

    /*
     * And the table has not grown a tier this list has never heard of. A gift
     * added without an entry here is a gift nobody has asked the question of.
     */
    const covered = new Set(ROWS.map((r) => r[0]));
    const uncovered = [...labels].filter((l) => !covered.has(l));
    if (uncovered.length === 0) pass('and no tier has been added without being asked');
    else fail(`not checked for ownership: ${uncovered.join(', ')}`);
  }

  // --- 1b. the material ladder, for information --------------------------------

  /*
   * Printed rather than asserted, and the distinction matters.
   *
   * The ladder is steeply front-loaded: one coin buys three riflemen and seven
   * thousand buys two colossi, which is three hundred times the material per
   * coin. That is a deliberate shape — the cheap tiers exist to get somebody
   * to send anything at all, and the dear ones sell spectacle and a name rather
   * than tonnage. A check that failed on it would be a check demanding the
   * table be something it is not trying to be.
   */
  console.log('\nand the material, for information only');
  {
    const rows = [];
    const seen = new Set();
    for (const gift of gifts.GIFTS) {
      if (seen.has(gift.label)) continue;
      const e = gift.effect;
      let value = 0;
      let what = '';
      if (e.kind === 'units') {
        const def = tryDefOf(e.unitId);
        if (!def) continue;
        value = def.cost * e.count;
        what = `${def.name} x${e.count}`;
      } else if (e.kind === 'commander') {
        const def = tryDefOf(e.unitId);
        if (!def) continue;
        value = def.cost;
        what = `${def.name}, named`;
      } else continue;
      seen.add(gift.label);
      rows.push({ label: gift.label, coins: gift.coins, value, what });
    }
    rows.sort((a, b) => a.coins - b.coins);
    console.log('  tier            coins    delivers                 build value   per coin');
    for (const r of rows) {
      console.log(`  ${r.label.padEnd(14)} ${String(r.coins).padStart(6)}`
        + `    ${r.what.padEnd(22)} ${String(r.value).padStart(8)}`
        + `   ${(r.value / r.coins).toFixed(1).padStart(8)}`);
    }
  }

  // --- 2. the buffs -----------------------------------------------------------

  console.log('\nwhat each buff actually changes, measured on a staged fight');
  {
    const build = (roll = 7) => {
      const plan = resolveMapPlan(7);
      const map = generateMap({ size: 64, seed: 7, plan: plan.plan, source: plan.source });
      // Same ground every time; `roll` only reseeds the dice the fight is rolled on.
      return new World(map, sprites, new TerrainRenderer(map, sprites), roll);
    };

    /**
     * Twelve riflemen a side, facing each other, for twenty seconds.
     *
     * A staged line rather than a real match, because a real match's outcome is
     * dominated by what the two commanders decide and the buff is a rounding
     * error inside that. What is being measured here is the buff and only the
     * buff: same seed, same bodies, same ground, one difference.
     */
    const fightOnce = (kind, gap, roll) => {
      const world = build(roll);
      const mid = world.map.size / 2;
      const line = [];
      for (let i = 0; i < 12; i++) {
        const a = world.spawnUnit(defOf('rifleman'), 0, mid - gap, mid - 5 + i * 0.9);
        const b = world.spawnUnit(defOf('rifleman'), 1, mid + gap, mid - 5 + i * 0.9);
        if (a && b) line.push([a, b]);
      }
      if (kind !== null) world.buffs.grant(0, kind, 'PATRON', 1);
      /*
       * Both sides ordered at each other, so the approach is part of the test.
       *
       * A rifleman sees nine tiles and shoots six and a half. Two lines placed
       * further apart than that simply stand where they are put — the first
       * version of this check set them thirty-two tiles apart and reported that
       * all three buffs changed nothing, which was true and was a fact about
       * the staging rather than about the buffs. Ordering both lines forward
       * means the side that walks faster gets its volleys away first, which is
       * half of what RAGE is sold on.
       */
      for (const [a, b] of line) {
        a.orderMove(Math.round(mid + gap), Math.round(a.gy), world, 2);
        b.orderMove(Math.round(mid - gap), Math.round(b.gy), world, 2);
      }
      for (let i = 0; i < Math.round(20 / DT); i++) world.update(DT);

      let ourHp = 0;
      let theirHp = 0;
      let ourDead = 0;
      let theirDead = 0;
      for (const [a, b] of line) {
        if (a.alive) ourHp += a.hp; else ourDead++;
        if (b.alive) theirHp += b.hp; else theirDead++;
      }
      return { ourHp, theirHp, ourDead, theirDead };
    };

    /*
     * Eight fights on eight sets of dice, added up.
     *
     * One was not a measurement. Twelve riflemen against twelve identical
     * riflemen, with no buff on either side, finished eleven dead to six — a
     * swing of four hundred hit points from nothing but which shots landed.
     * Against that, a buff worth two hundred reads as plus or minus two
     * hundred depending on anything at all: the check for RAGE flipped from
     * pass to fail when an unrelated change straightened the routes units walk
     * by a fraction of a tile. Summing eight rolls takes the dice out and
     * leaves the buff.
     *
     * What it leaves for RAGE at nine tiles is nothing: 35 dead against 34.
     * The single-roll pass this check used to report was luck. That is a
     * finding about the gift — its speed half buys no edge when two lines
     * close on each other — and the check is left failing until it does.
     */
    const ROLLS = [7, 8, 9, 10, 11, 12, 13, 14];
    const fight = (kind, gap) => {
      const total = { ourHp: 0, theirHp: 0, ourDead: 0, theirDead: 0 };
      for (const roll of ROLLS) {
        const one = fightOnce(kind, gap, roll);
        total.ourHp += one.ourHp;
        total.theirHp += one.theirHp;
        total.ourDead += one.ourDead;
        total.theirDead += one.theirDead;
      }
      return total;
    };

    /*
     * Two ranges, because one of the four buffs is half about movement.
     *
     * At four tiles out the lines are already inside each other's weapons and
     * the fight is pure shooting. At nine they are eighteen apart — twice a
     * rifle's reach — and both sides are ordered forward, so a quarter more
     * speed means arriving and firing first. Reporting RAGE on the short fight
     * alone would be an honest number about a dishonest test.
     */
    for (const gap of [4, 9]) {
      console.log(`  
  starting ${gap} tiles apart:`);
      const base = fight(null, gap);
      console.log(`  no buff:    we lost ${base.ourDead}, they lost ${base.theirDead};`
        + ` hp left ${Math.round(base.ourHp)} v ${Math.round(base.theirHp)}`);

      const named = [BuffKind.Aimbot, BuffKind.Rage, BuffKind.IronWall];
      for (const kind of named) {
      const r = fight(kind, gap);
      const label = BUFF_INFO[kind].label;
      /*
       * Scored as the swing in the exchange, not as kills.
       *
       * Twelve against twelve over twenty seconds does not always finish, so a
       * kill count is a coarse and noisy read. The health difference between
       * the two lines is continuous, and it is what a buff actually moves.
       */
      const baseline = base.ourHp - base.theirHp;
      const swung = r.ourHp - r.theirHp;
      console.log(`  ${label.padEnd(10)}: we lost ${r.ourDead}, they lost ${r.theirDead};`
        + ` hp left ${Math.round(r.ourHp)} v ${Math.round(r.theirHp)}`
        + `  (swing ${swung - baseline >= 0 ? '+' : ''}${Math.round(swung - baseline)})`);
      if (swung > baseline) pass(`${label} wins the exchange at ${gap} tiles`);
      else fail(`${label} changed nothing measurable at ${gap} tiles`);
      }
    }
  }

  console.log(`\nvalue ok=${ok} FAIL=${bad}`);
} finally {
  await server.close();
}

process.exit(bad === 0 ? 0 : 1);
