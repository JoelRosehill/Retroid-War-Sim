/**
 * Render a structure sprite to a PNG so it can actually be looked at.
 *
 *   node tools/art/preview-structure.mjs silo
 *   node tools/art/preview-structure.mjs silo commandCenter airfield
 *
 * All the art in this project is generated at runtime, which normally means the
 * only way to see a sprite is to boot the game and find one on the battlefield.
 * That is a slow loop for a shape that is wrong, and a shape that is wrong is
 * exactly what it produces. `PixelCanvas` is a plain RGBA buffer until the very
 * last step, so it renders perfectly well in Node — this writes the buffer out
 * and the sprite can be checked in a second.
 */
import { createServer } from 'vite';
import { writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const ids = process.argv.slice(2);
if (ids.length === 0) ids.push('silo');

const CRC = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();
const crc32 = (b) => {
  let c = -1;
  for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
};
function png(width, height, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 6;
  const raw = Buffer.alloc(height * (width * 4 + 1));
  for (let y = 0; y < height; y++) {
    Buffer.from(rgba.buffer, rgba.byteOffset + y * width * 4, width * 4)
      .copy(raw, y * (width * 4 + 1) + 1);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

globalThis.localStorage ??= {
  getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {},
};

const server = await createServer({
  root, logLevel: 'error',
  server: { middlewareMode: true, hmr: false },
  resolve: { alias: { 'pixi.js': resolve(root, 'tools/headless/pixi-stub.js') } },
});
const load = (p) => server.ssrLoadModule(p);

try {
  const [{ drawStructure }, { defOf }, { RNG }, palette] = await Promise.all([
    load('/src/render/sprites/structures.ts'),
    load('/src/data/registry.ts'),
    load('/src/core/RNG.ts'),
    load('/src/render/Palette.ts'),
  ]);
  // Team trim is a ramp like any other; metal reads closest to the blue side.
  const teamRamp = palette.Ramps.metal;

  for (const id of ids) {
    const def = defOf(id);
    if (!def.visual) { console.log(`  ${id}: no visual`); continue; }
    const sprite = drawStructure(def.visual, teamRamp, new RNG(7));
    const c = sprite.canvas;

    /*
     * Upscaled nearest-neighbour, and trimmed to what was actually drawn.
     *
     * A structure canvas is sized for the tallest building in the game, so most
     * sprites sit in a corner of a mostly-empty field at 1:1 — which is exactly
     * the size at which a wrong shape looks fine.
     */
    let x0 = c.width, y0 = c.height, x1 = 0, y1 = 0;
    for (let y = 0; y < c.height; y++) {
      for (let x = 0; x < c.width; x++) {
        if (c.data[(y * c.width + x) * 4 + 3] === 0) continue;
        if (x < x0) x0 = x; if (x > x1) x1 = x;
        if (y < y0) y0 = y; if (y > y1) y1 = y;
      }
    }
    if (x1 < x0) { console.log(`  ${id}: empty`); continue; }
    const w = x1 - x0 + 1, h = y1 - y0 + 1;
    const SCALE = Number(process.env.ART_SCALE ?? 4);
    const out = new Uint8ClampedArray(w * SCALE * h * SCALE * 4);
    for (let y = 0; y < h * SCALE; y++) {
      for (let x = 0; x < w * SCALE; x++) {
        const src = ((y / SCALE | 0) + y0) * c.width + ((x / SCALE | 0) + x0);
        const dst = (y * w * SCALE + x) * 4;
        out[dst] = c.data[src * 4];
        out[dst + 1] = c.data[src * 4 + 1];
        out[dst + 2] = c.data[src * 4 + 2];
        out[dst + 3] = c.data[src * 4 + 3];
      }
    }
    writeFileSync(resolve(here, `../../.art/${id}.png`), png(w * SCALE, h * SCALE, out));
    console.log(`  ${id}  ${w}x${h} drawn  -> .art/${id}.png at ${SCALE}x`);
  }
} finally {
  await server.close();
}
