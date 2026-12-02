/**
 * Does every gift map to something the game actually has?
 *
 * A gift whose unit id does not exist throws the first time a viewer sends it —
 * on stream, with their coins spent. Cheap to check here instead.
 */
import { createServer } from 'vite';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
/*
 * The repo, found rather than typed.
 *
 * This was an absolute path to one developer's home directory, which meant the
 * probe could only ever run on the machine it was written on — everywhere else
 * it failed with `Failed to load url /src/...`, which reads like the source is
 * missing rather than like the root is wrong.
 */
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const tools = resolve(root, 'tools/headless');
globalThis.localStorage ??= { getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {} };
const server = await createServer({
  root, logLevel: 'error', server: { middlewareMode: true, hmr: false },
  resolve: { alias: { 'pixi.js': resolve(tools, 'pixi-stub.js') } },
  plugins: [{ name: 's', enforce: 'pre',
    resolveId: (id) => (/(^|[\\/])render[\\/]SpriteLibrary(\.ts)?$/.test(id) ? resolve(tools, 'sprites-stub.js') : null) }],
});
try {
  const { GIFTS, giftFor } = await server.ssrLoadModule('/src/live/Gifts.ts');
  const { defOf } = await server.ssrLoadModule('/src/data/registry.ts');
  const { BUFF_INFO } = await server.ssrLoadModule('/src/systems/Buffs.ts');
  const fs = await import('node:fs');
  let bad = 0;
  console.log('gift            coins   effect                        art');
  console.log('--------------- ------- ----------------------------- ---');
  for (const g of GIFTS) {
    const e = g.effect;
    let detail = '', ok = true;
    if (e.kind === 'treasury') detail = `${e.coins} coins to treasury`;
    // A buff names no unit, so there is nothing here to resolve. Running it
    // through `defOf` reported all eight of them broken, which is worse than no
    // check at all: eight standing failures is how a probe stops being read.
    else if (e.kind === 'buff') detail = `buff: ${BUFF_INFO[e.buff].label} ${BUFF_INFO[e.buff].seconds}s`;
    // The world-destruction event names no unit either, and for a stronger
    // reason than a buff does: it is not a weapon and deliberately has no
    // munition to resolve. See `WorldEnd`, and `nuke.mjs` for what does check it.
    else if (e.kind === 'worldEnd') detail = 'worldEnd: terminates the match';
    // The capital ship names no unit id either: it is not delivered, it arrives.
    // `invasion.mjs` is what actually checks it. See `Mothership`.
    else if (e.kind === 'capital') detail = 'capital: a ship, on station';
    /*
     * Effects that name no unit id.
     *
     * The fall-through below reports `undefined MISSING` for any kind it does
     * not know, which is right for a typo'd unit id and wrong for a kind that
     * has no unit to name. SKYBRIDGE has been reported as broken here since it
     * was added, and the UFO would have joined it: both are whole operations
     * rather than an order for a unit.
     */
    else if (e.kind === 'skybridge') detail = 'skybridge: three waves';
    else if (e.kind === 'saucer') detail = 'saucer: it captures, and can lose them';
    // Four aimed EMP strikes, which name no unit for the same reason: the tier
    // is the strike, not the thing that carries it. See blackout.mjs.
    else if (e.kind === 'blackout') detail = 'blackout: four aimed strikes, permanent';
    else {
      try { const d = defOf(e.unitId); detail = `${e.kind}: ${d.name}`; }
      catch { detail = `${e.kind}: ${e.unitId} MISSING`; ok = false; }
      if (e.kind === 'units') detail += ` x${e.count}`;
    }
    const slug = g.name.toLowerCase().replace(/[^a-z0-9]/g, '');
    const art = fs.existsSync(`${root}/public/gifts/${slug}.png`);
    if (!ok || !art) bad++;
    console.log(`${g.name.padEnd(15)} ${String(g.coins).padStart(6)}  ${detail.padEnd(29)} ${art ? 'yes' : 'NO'}`);
  }
  // Unknown gifts must still resolve to something real.
  for (const coins of [1, 40, 200, 900, 40000]) {
    const g = giftFor('Some New Gift', coins);
    const e = g.effect;
    if (e.kind === 'worldEnd') { console.log('FALLBACK ENDS THE WORLD at', coins); bad++; }
    else if (e.kind === 'capital') { console.log('FALLBACK SENDS A CAPITAL SHIP at', coins); bad++; }
    else if (e.kind !== 'treasury') { try { defOf(e.unitId); } catch { console.log('FALLBACK BROKEN at', coins); bad++; } }
  }
  console.log(bad === 0 ? '\nall gifts resolve to real units and have art' : `\n${bad} PROBLEMS`);
} finally { await server.close(); }
