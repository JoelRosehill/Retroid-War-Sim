/**
 * Does a Road Titan tear in carrying your name?
 *
 *   node tools/headless/titan.mjs
 *
 * The 1,000-coin tier is no longer an ordinary mech walker with a label. This
 * probe keeps the identity path honest while the combat proof lives in
 * `road-titan.mjs`.
 *
 *   1. the product is a purpose-built unarmed Road Titan
 *   2. the gift is recognised as its own hero kind, not the generic fallback
 *   3. the donor's name is on it, everywhere a name appears
 *   4. it is tellable apart from the golden tank at every one of those places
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

let problems = 0;
const fail = (line) => { problems++; console.log(`  FAIL  ${line}`); };
const pass = (line) => console.log(`  ok    ${line}`);

try {
  const [gifts, heroes, { defOf }, { LiveFeed }] = await Promise.all([
    load('/src/live/Gifts.ts'),
    load('/src/systems/Heroes.ts'),
    load('/src/data/registry.ts'),
    load('/src/live/LiveFeed.ts'),
  ]);
  const { HeroKind, heroDisplayName, heroInboundNotice } = heroes;

  // --- 1: the purpose-built chassis -----------------------------------------

  console.log('\none Road Titan, not one ordinary walker');
  {
    const tiers = gifts.GIFTS.filter((g) => g.label === 'ROAD TITAN');
    for (const g of tiers) {
      const e = g.effect;
      console.log(`  ${g.name.padEnd(10)} ${g.coins} coins -> ${e.kind} ${e.unitId}`);
      if (e.unitId !== 'roadTitan') fail(`${g.name} does not deliver a Road Titan`);
      if (g.coins !== 1000) fail(`${g.name} is now ${g.coins} coins`);
    }
    if (tiers.length !== 2) fail(`expected a pair of ROAD TITAN gifts, found ${tiers.length}`);

    const road = defOf('roadTitan');
    const mech = defOf('mechWalker');
    console.log(`  ${road.name}: ${road.hp} hp, ${road.speed} speed, weapon ${road.weapon}`);
    if (road.roadTitan === true && road.weapon === null) {
      pass('the class-selector is explicit and there is no hidden tank gun');
    } else fail('the Road Titan fell back to generic vehicle behavior');
    if (mech.weapon?.name === 'Twin Autocannon') pass('the ordinary mech remains ordinary');
    else fail('the production mech was changed while replacing the gift');
  }

  // --- 2 & 3: the gift is recognised, and the name is on it -----------------

  console.log('\nand it carries a name');
  {
    /*
     * `heroFor` is private, so this drives the real path: hand the feed a gift
     * event and read the hero context off the queued order. Testing the public
     * behaviour rather than reaching past it is the point — a probe that pokes
     * at internals passes when the wiring is wrong.
     */
    const captured = [];
    const feed = new LiveFeed(
      (team, unitId, sender, hero) => { captured.push({ unitId, sender, hero }); return true; },
      () => true, () => {}, () => {}, () => {},
    );
    feed.accept({
      kind: 'gift', team: 0, giftName: 'Galaxy', coins: 1000, count: 1,
      sender: 'STARLORD', at: Date.now(), simulated: true,
    });
    // Drain the release queue so the order actually reaches the deploy callback.
    for (let i = 0; i < 40; i++) feed.update(1 / 30);

    const got = captured[0];
    console.log(`  deployed: ${got?.unitId} for ${got?.hero?.donor}, `
      + `kind=${got?.hero?.kind}`);
    if (got?.unitId === 'roadTitan') pass('the gift reaches the drop zone as a Road Titan');
    else fail(`the gift deployed '${got?.unitId}'`);
    if (got?.hero?.kind === HeroKind.Titan) pass('recognised as a titan, not the generic fallback');
    else fail(`hero kind is ${got?.hero?.kind}, expected Titan (${HeroKind.Titan})`);
    if (got?.hero?.donor === 'STARLORD') pass('the donor rides with it');
    else fail(`the donor came through as '${got?.hero?.donor}'`);
  }

  // --- 4: every place a name appears ----------------------------------------

  console.log('\neverywhere a name is shown');
  {
    const titan = { kind: HeroKind.Titan, donor: 'STARLORD' };
    const golden = { kind: HeroKind.GoldenTank, donor: 'STARLORD' };
    const generic = { kind: HeroKind.Generic, donor: 'STARLORD' };

    const notice = heroInboundNotice(titan);
    const goldNotice = heroInboundNotice(golden);
    const plainNotice = heroInboundNotice(generic);
    console.log(`  inbound: "${notice}"`);
    console.log(`  golden:  "${goldNotice}"`);
    console.log(`  generic: "${plainNotice}"`);
    if (notice.includes('STARLORD') && notice.includes('TITAN')) {
      pass('the callout names the donor and says what it is');
    } else fail(`the inbound notice reads "${notice}"`);
    if (notice !== goldNotice && notice !== plainNotice) {
      pass('and it is not the golden tank line or the generic one');
    } else fail('the titan reuses another tier\'s callout');

    const road = defOf('roadTitan');
    const display = heroDisplayName({ def: road, hero: { ...titan, serial: 1 } });
    const goldDisplay = heroDisplayName({ def: defOf('heavyTank'), hero: { ...golden, serial: 1 } });
    console.log(`  kill feed: "${display}"  (golden tank: "${goldDisplay}")`);
    if (display.includes('STARLORD') && display.includes('ROAD TITAN')) {
      pass('the kill feed credits the donor by name');
    } else fail(`the kill feed shows "${display}"`);
    if (display !== goldDisplay) pass('distinct from the golden tank in the feed too');
    else fail('the titan and the golden tank share a display name');
  }

  console.log(problems === 0
    ? '\nthe blurb is true: a Road Titan, carrying somebody\'s name'
    : `\n${problems} PROBLEMS`);
} finally {
  await server.close();
}
