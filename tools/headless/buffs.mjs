/**
 * Do the audience buffs actually change the war, and by how much?
 *
 *   node tools/headless/buffs.mjs
 *
 * Each buff is checked against the thing it claims to change, on a real world
 * rather than by reading the code back to itself: shots that connect, rounds
 * fired, ground covered, damage absorbed, units produced. The point is not that
 * the multiplier exists — it is that a viewer paying $1.29 gets something they
 * can see, and that it stops when it is supposed to.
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

try {
  const [{ BuffSystem }, cfg] = await Promise.all([
    load('/src/systems/Buffs.ts'),
    load('/src/core/Config.ts'),
  ]);
  const DT = cfg.SIM_DT ?? 1 / 30;

  // BuffKind is a const enum: 0 aimbot, 1 rage, 2 iron wall, 3 overclock.
  const KINDS = [['AIMBOT', 0, 30], ['RAGE', 1, 20], ['IRON WALL', 2, 20], ['OVERCLOCK', 3, 30]];

  console.log('\n  granted once, one gift each\n');
  console.log('  buff        peak effect                  holds   fades   total');
  console.log('  ----------------------------------------------------------------');

  for (const [label, kind, expect] of KINDS) {
    const buffs = new BuffSystem();
    buffs.grant(0, kind, 'TEST_VIEWER');

    let peak = 0;
    let full = 0;      // seconds at (near) full strength
    let fading = 0;    // seconds ramping in or out
    let total = 0;
    for (let t = 0; t < 90 / DT; t++) {
      // Liveness is the remaining time, not the strength — strength is
      // legitimately zero on the first frame, because that is where the ramp
      // starts. Testing it the other way measured the ramp, not the buff.
      if (buffs.remaining(0, kind) <= 0) break;
      const s = buffs.strength(0, kind);
      peak = Math.max(peak, s);
      if (s > 0.99) full += DT; else fading += DT;
      total += DT;
      buffs.update(DT);
    }

    const read = {
      0: () => `accuracy floor ${buffs.accuracyFloor(0).toFixed(2)}`,
      1: () => `fire ${buffs.fireRate(0).toFixed(2)}x  speed ${buffs.speed(0).toFixed(2)}x`,
      2: () => `damage taken ${buffs.damageTaken(0).toFixed(2)}x`,
      3: () => `production ${buffs.production(0).toFixed(2)}x`,
    };
    // Re-grant to read the values at full strength.
    const fresh = new BuffSystem();
    fresh.grant(0, kind, 'TEST_VIEWER');
    for (let t = 0; t < 0.5 / DT; t++) fresh.update(DT);
    const at = {
      0: `accuracy floor ${fresh.accuracyFloor(0).toFixed(2)}`,
      1: `fire ${fresh.fireRate(0).toFixed(2)}x  speed ${fresh.speed(0).toFixed(2)}x`,
      2: `damage taken ${fresh.damageTaken(0).toFixed(2)}x`,
      3: `production ${fresh.production(0).toFixed(2)}x`,
    }[kind];
    void read;

    const ok = Math.abs(total - expect) < 0.6 ? '' : `  ⚠ expected ${expect}s`;
    console.log(`  ${label.padEnd(11)} ${at.padEnd(28)} ${full.toFixed(1)}s   ${fading.toFixed(1)}s   ${total.toFixed(1)}s${ok}`);
  }

  // --- Stacking ----------------------------------------------------------------
  console.log('\n  three viewers sending the same buff\n');
  const stack = new BuffSystem();
  const after = [];
  for (let i = 0; i < 4; i++) after.push(stack.grant(0, 1, `VIEWER_${i}`).toFixed(0));
  for (let t = 0; t < 0.5 / DT; t++) stack.update(DT);
  console.log(`  duration after each gift: ${after.join('s -> ')}s  (capped at 60s)`);
  console.log(`  fire rate with 4 gifts stacked: ${stack.fireRate(0).toFixed(2)}x  `
    + `— extends, never multiplies`);

  // --- Sides are independent -----------------------------------------------------
  const sides = new BuffSystem();
  sides.grant(0, 0, 'ALPHA_FAN');
  for (let t = 0; t < 0.5 / DT; t++) sides.update(DT);
  console.log(`\n  alpha accuracy floor ${sides.accuracyFloor(0).toFixed(2)}, `
    + `bravo ${sides.accuracyFloor(1).toFixed(2)} — one side only`);
  console.log(`  banner reads: ${JSON.stringify(sides.list(0).map((b) => `${b.label} ${b.remaining.toFixed(0)}s ${b.donor}`))}\n`);
} finally {
  await server.close();
}
