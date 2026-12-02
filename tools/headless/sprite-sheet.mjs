/**
 * Dump a unit's eight facings to a PNG, magnified.
 *
 *   OUT=/tmp/craft.png node tools/headless/sprite-sheet.mjs gunship heavyBomber
 *
 * Sprites in this project are generated in code rather than shipped as files,
 * which makes them fast to iterate on and impossible to look at. Screenshotting
 * the running game is not a substitute: the craft is twenty pixels across, the
 * camera is wherever the director put it, and the render loop stops whenever
 * the tab is not in front — which has now produced several confidently wrong
 * measurements in a row.
 *
 * This runs the real `drawAircraft` through the real `PixelCanvas` and writes
 * the result out at 5x with no filtering, one row per unit id, so silhouettes
 * can be compared side by side. It asserts nothing; `ufo.mjs` does that. This
 * is for looking.
 */
import { createServer } from 'vite';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFileSync } from 'node:fs';
import zlib from 'node:zlib';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
globalThis.localStorage ??= { getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {} };

const server = await createServer({
  root, logLevel: 'silent', server: { middlewareMode: true, hmr: false },
  resolve: { alias: { 'pixi.js': resolve(here, 'pixi-stub.js') } },
});

function png(w, h, rgba) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0;
    Buffer.from(rgba.buffer, y * w * 4, w * 4).copy(raw, y * (w * 4 + 1) + 1);
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body) >>> 0);
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
  ]);
}
let TBL = null;
function crc32(buf) {
  if (!TBL) { TBL = new Int32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; TBL[n] = c; } }
  let c = -1; for (const b of buf) c = TBL[(c ^ b) & 255] ^ (c >>> 8); return c ^ -1;
}

try {
  const { drawAircraft } = await server.ssrLoadModule('/src/render/sprites/units.ts');
  const { teamRamp } = await server.ssrLoadModule('/src/render/Palette.ts');
  const { defOf } = await server.ssrLoadModule('/src/data/registry.ts');
  const ramp = teamRamp(0x2f6fb5, 0x8fc6ff);
  const ids = process.argv.slice(2);
  const S = 5, PAD = 2;
  const rows = ids.map((id) => ({ id, frames: [0,1,2,3,4,5,6,7].map((f) => drawAircraft(defOf(id).visual, ramp, f)) }));
  const fw = rows[0].frames[0].width, fh = rows[0].frames[0].height;
  const W = (fw + PAD) * 8 * S, H = (fh + PAD) * rows.length * S;
  const out = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = (y * W + x) * 4; out[i] = 12; out[i+1] = 14; out[i+2] = 18; out[i+3] = 255; }
  rows.forEach((row, r) => row.frames.forEach((px, f) => {
    for (let y = 0; y < px.height; y++) for (let x = 0; x < px.width; x++) {
      const s = (y * px.width + x) * 4;
      if (px.data[s + 3] === 0) continue;
      for (let dy = 0; dy < S; dy++) for (let dx = 0; dx < S; dx++) {
        const ox = ((f * (fw + PAD)) + x) * S + dx, oy = ((r * (fh + PAD)) + y) * S + dy;
        const d = (oy * W + ox) * 4;
        out[d] = px.data[s]; out[d+1] = px.data[s+1]; out[d+2] = px.data[s+2]; out[d+3] = 255;
      }
    }
  }));
  writeFileSync(process.env.OUT, png(W, H, out));
  console.log(`${W}x${H} -> ${process.env.OUT}`);
} finally { await server.close(); }
