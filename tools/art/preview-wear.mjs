/**
 * Render worn ground so it can be judged before it ships.
 *
 *   node tools/art/preview-wear.mjs
 *
 * Composites exactly what `TerrainRenderer.drawTile` does — the biome tile, then
 * the grey wear overlay multiplied by that biome's tint — for every surface at
 * every level, in one strip. Wear is the kind of art that looks fine in isolation
 * and wrong on the ground it is lying on, so it has to be seen on the ground.
 */
import { createServer } from 'vite';
import { writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');

const CRC = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c; }
  return t;
})();
const crc32 = (b) => { let c = -1; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 0xff] ^ (c >>> 8); return (c ^ -1) >>> 0; };
const chunk = (type, data) => {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
};
function png(w, h, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  const raw = Buffer.alloc(h * (w * 4 + 1));
  for (let y = 0; y < h; y++) {
    Buffer.from(rgba.buffer, rgba.byteOffset + y * w * 4, w * 4).copy(raw, y * (w * 4 + 1) + 1);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0)),
  ]);
}

globalThis.localStorage ??= { getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {} };

const server = await createServer({
  root, logLevel: 'error',
  server: { middlewareMode: true, hmr: false },
  resolve: { alias: { 'pixi.js': resolve(root, 'tools/headless/pixi-stub.js') } },
});
const load = (p) => server.ssrLoadModule(p);

try {
  const [{ drawTileTop, drawWear, drawTracks, TRACK_STAGES }, { RNG },
    { WEAR_TINT, TRACK_TINT, STONE_TRACK_TINT }] = await Promise.all([
    load('/src/render/sprites/terrain.ts'),
    load('/src/core/RNG.ts'),
    load('/src/render/TerrainRenderer.ts'),
  ]);

  // Read from the renderer rather than copied, so this preview cannot show a
  // colour the game does not use.
  const surfaces = [
    ['grass', 2], ['forest', 4], ['plains', 3], ['sand', 1], ['rock', 6],
  ].map(([name, biome]) => [name, biome, WEAR_TINT[biome]]);
  /** Which of the four rut directions to draw. Pass one on the command line. */
  const DIR = Number(process.argv[2] ?? 0);
  const STAGES = 6;
  const TW = 64, TH = 32, SCALE = 4, PAD = 2;
  const cols = STAGES + 1, rows = surfaces.length;
  const W = cols * (TW + PAD) * SCALE, H = rows * (TH + PAD) * SCALE;
  const out = new Uint8ClampedArray(W * H * 4);

  const blend = (dst, x, y, r, g, b, a) => {
    if (x < 0 || y < 0 || x >= W || y >= H || a === 0) return;
    const i = (y * W + x) * 4;
    const sa = a / 255, da = dst[i + 3] / 255, oa = sa + da * (1 - sa);
    if (oa <= 0) return;
    dst[i] = (r * sa + dst[i] * da * (1 - sa)) / oa;
    dst[i + 1] = (g * sa + dst[i + 1] * da * (1 - sa)) / oa;
    dst[i + 2] = (b * sa + dst[i + 2] * da * (1 - sa)) / oa;
    dst[i + 3] = oa * 255;
  };

  /** One overlay multiplied over one tile, exactly as Pixi's tint does it. */
  const composite = (out, layers, biome, col, row) => {
    const tile = drawTileTop(biome, new RNG(11), 0);
    const ox = col * (TW + PAD) * SCALE;
    const oy = row * (TH + PAD) * SCALE;
    for (let y = 0; y < TH; y++) {
      for (let x = 0; x < TW; x++) {
        const s = (y * TW + x) * 4;
        let [r, g, b] = [tile.data[s], tile.data[s + 1], tile.data[s + 2]];
        if (tile.data[s + 3] === 0) continue;
        for (const [layer, tint] of layers) {
          if (!layer || layer.data[s + 3] === 0) continue;
          const tr = ((tint >> 16) & 255) / 255;
          const tg = ((tint >> 8) & 255) / 255;
          const tb = (tint & 255) / 255;
          const la = layer.data[s + 3] / 255;
          r = layer.data[s] * tr * la + r * (1 - la);
          g = layer.data[s + 1] * tg * la + g * (1 - la);
          b = layer.data[s + 2] * tb * la + b * (1 - la);
        }
        for (let sy = 0; sy < SCALE; sy++) {
          for (let sx = 0; sx < SCALE; sx++) {
            blend(out, ox + x * SCALE + sx, oy + y * SCALE + sy, r, g, b, 255);
          }
        }
      }
    }
  };

  surfaces.forEach(([name, biome, tint], row) => {
    for (let level = 0; level <= STAGES; level++) {
      const worn = level > 0 ? drawWear(level, new RNG(level * 131)) : null;
      composite(out, [[worn, tint]], biome, level, row);
    }
    console.log(`  ${name}: clean -> ${STAGES} stages of wear`);
  });
  writeFileSync(resolve(here, `../../.art/wear.png`), png(W, H, out));
  console.log('  -> .art/wear.png');

  /*
   * Tread, on its own strip.
   *
   * Shown twice per surface: once on clean ground, which is the case that
   * matters — one tank crossing untouched grass — and once over stage-four wear,
   * which is what a lane the column keeps using looks like underneath it.
   */
  const tOut = new Uint8ClampedArray(W * H * 4);
  surfaces.forEach(([name, biome, tint], row) => {
    const stone = biome === 6;
    const ramp = stone ? STONE_TRACK_TINT : TRACK_TINT;
    composite(tOut, [], biome, 0, row);
    for (let level = 1; level <= TRACK_STAGES; level++) {
      const tread = drawTracks(level, new RNG(level * 197 + DIR), DIR);
      composite(tOut, [[tread, ramp[level - 1]]], biome, level, row);
    }
    // The last two columns: heavy tread over ground that has also worn down.
    for (let n = 0; n < 2; n++) {
      const level = TRACK_STAGES - 1 + n;
      const tread = drawTracks(level, new RNG(level * 197 + DIR), DIR);
      const worn = drawWear(4 + n * 2, new RNG(97 + n));
      composite(tOut, [[worn, tint], [tread, ramp[level - 1]]], biome,
        TRACK_STAGES + 1 + n, row);
    }
    console.log(`  ${name}: clean -> ${TRACK_STAGES} stages of tread -> tread over wear`);
  });
  writeFileSync(resolve(here, `../../.art/tracks-${DIR}.png`), png(W, H, tOut));
  console.log(`  -> .art/tracks-${DIR}.png`);
} finally {
  await server.close();
}
