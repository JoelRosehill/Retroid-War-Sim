/** Render the ten biome-aware neutral buildings into one nearest-neighbour QA sheet. */
import { createServer } from 'vite';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { installDomStub } from './dom-stub.js';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
globalThis.localStorage ??= { getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {} };
installDomStub();

const server = await createServer({
  root, configFile: false, appType: 'custom', logLevel: 'error',
  server: { middlewareMode: true, hmr: false },
  optimizeDeps: { noDiscovery: true },
  resolve: { alias: { 'pixi.js': resolve(here, 'pixi-stub.js') } },
});

const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let bit = 0; bit < 8; bit++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (bytes) => {
  let c = 0xffffffff;
  for (const byte of bytes) c = CRC[(c ^ byte) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, body) => {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length, 0);
  head.write(type, 4, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])), 0);
  return Buffer.concat([head, body, crc]);
};
const png = (rgba, width, height) => {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, y * stride + stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
};

// The second art pass deliberately gives the sites building-sized silhouettes;
// leave enough breathing room to inspect every edge at 2x without one cell
// clipping into the next.
const CELL_W = 286;
const CELL_H = 208;
const COLS = 5;
const SCALE = 2;
const width = CELL_W * COLS;
const height = CELL_H * 2;
const sheet = Buffer.alloc(width * height * 4);
for (let y = 0; y < height; y++) {
  for (let x = 0; x < width; x++) {
    const i = (y * width + x) * 4;
    const checker = ((x >> 4) + (y >> 4)) & 1;
    sheet[i] = checker ? 22 : 17;
    sheet[i + 1] = checker ? 31 : 25;
    sheet[i + 2] = checker ? 27 : 23;
    sheet[i + 3] = 255;
  }
}

function blit(src, ox, oy) {
  for (let y = 0; y < src.height; y++) {
    for (let x = 0; x < src.width; x++) {
      const si = (y * src.width + x) * 4;
      const alpha = src.data[si + 3] / 255;
      if (alpha <= 0) continue;
      for (let yy = 0; yy < SCALE; yy++) {
        for (let xx = 0; xx < SCALE; xx++) {
          const dx = ox + x * SCALE + xx;
          const dy = oy + y * SCALE + yy;
          const di = (dy * width + dx) * 4;
          for (let c = 0; c < 3; c++) {
            sheet[di + c] = Math.round(src.data[si + c] * alpha + sheet[di + c] * (1 - alpha));
          }
          sheet[di + 3] = 255;
        }
      }
    }
  }
}

function sheetPixel(x, y, color) {
  x = Math.round(x); y = Math.round(y);
  if (x < 0 || y < 0 || x >= width || y >= height) return;
  const i = (y * width + x) * 4;
  sheet[i] = (color >> 16) & 255;
  sheet[i + 1] = (color >> 8) & 255;
  sheet[i + 2] = color & 255;
  sheet[i + 3] = 255;
}

function sheetLine(x0, y0, x1, y1, color) {
  x0 = Math.round(x0); y0 = Math.round(y0);
  x1 = Math.round(x1); y1 = Math.round(y1);
  const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
  let error = dx + dy;
  for (;;) {
    sheetPixel(x0, y0, color);
    if (x0 === x1 && y0 === y1) break;
    const e2 = error * 2;
    if (e2 >= dy) { error += dy; x0 += sx; }
    if (e2 <= dx) { error += dx; y0 += sy; }
  }
}

/** Reference terrain tile whose centre is the exact in-game prop pivot. */
function drawGroundReference(cx, cy) {
  const halfW = 32, halfH = 16;
  for (let y = -halfH; y <= halfH; y++) {
    const span = Math.round(halfW * (1 - Math.abs(y) / halfH));
    for (let x = -span; x <= span; x++) sheetPixel(cx + x, cy + y, 0x33453d);
  }
  sheetLine(cx, cy - halfH, cx + halfW, cy, 0x607363);
  sheetLine(cx + halfW, cy, cx, cy + halfH, 0x1c2925);
  sheetLine(cx, cy + halfH, cx - halfW, cy, 0x17231f);
  sheetLine(cx - halfW, cy, cx, cy - halfH, 0x506455);
  sheetPixel(cx, cy, 0xe3bc58);
}

function opaqueBounds(src) {
  let left = src.width, top = src.height, right = -1, bottom = -1;
  for (let y = 0; y < src.height; y++) {
    for (let x = 0; x < src.width; x++) {
      if (src.data[(y * src.width + x) * 4 + 3] === 0) continue;
      left = Math.min(left, x); top = Math.min(top, y);
      right = Math.max(right, x); bottom = Math.max(bottom, y);
    }
  }
  return { left, top, right, bottom };
}

try {
  const [{ drawProp }, { RNG }, { NATURAL_BUILDING_KINDS }] = await Promise.all([
    server.ssrLoadModule('/src/render/sprites/terrain.ts'),
    server.ssrLoadModule('/src/core/RNG.ts'),
    server.ssrLoadModule('/src/map/BiomeTypes.ts'),
  ]);
  const defects = [];
  NATURAL_BUILDING_KINDS.forEach((kind, index) => {
    const art = drawProp(kind, new RNG(0x71a9 + kind * 97));
    const bounds = opaqueBounds(art);
    const pivotY = art.height - 2;
    const col = index % COLS;
    const row = (index / COLS) | 0;
    const groundX = col * CELL_W + Math.round(CELL_W / 2);
    const groundY = row * CELL_H + CELL_H - 22;
    drawGroundReference(groundX, groundY);
    const ox = Math.round(groundX - art.width * SCALE / 2);
    const oy = Math.round(groundY - (art.height - 2) * SCALE);
    blit(art, ox, oy);
    const clipped = bounds.left === 0 || bounds.top === 0
      || bounds.right === art.width - 1 || bounds.bottom === art.height - 1;
    console.log(`${index + 1}. PropKind ${kind}: ${art.width}x${art.height}`
      + ` bounds=${bounds.left},${bounds.top}..${bounds.right},${bounds.bottom}`
      + ` pivotY=${pivotY} contact=${bounds.bottom - pivotY}`
      + `${clipped ? ' CLIPPED' : ''}`);
    if (clipped) defects.push(`PropKind ${kind} touches a canvas edge`);
    if (bounds.bottom !== pivotY) {
      defects.push(`PropKind ${kind} ground ${bounds.bottom} != pivot ${pivotY}`);
    }
  });
  const out = resolve(root, '.art/natural-buildings.png');
  mkdirSync(resolve(root, '.art'), { recursive: true });
  writeFileSync(out, png(sheet, width, height));
  console.log(out);
  if (defects.length > 0) throw new Error(`natural building asset audit failed:\n${defects.join('\n')}`);
} finally {
  await server.close();
}
