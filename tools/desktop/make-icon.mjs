/**
 * Bakes the desktop icon: `public/favicon.ico`, plus a scaled preview PNG.
 *
 * The art is authored as character grids at 16x16 and 32x32 — the two sizes a
 * pixel artist would actually draw — and every shipped resolution is an
 * integer multiple of one of them (16 -> 16/48, 32 -> 32/64/96/128/256). That
 * constraint is the whole point: nearest-neighbour at a whole number keeps
 * every pixel square, so the icon stays crisp in the taskbar and readable on
 * the desktop instead of turning into the resampled mush a single 256px
 * source would give. Colours come from the in-game ramps in
 * src/render/Palette.ts, so the icon is lit by the same palette as the sim.
 *
 * No dependencies: the ICO container, its BMP entries and the PNG entries are
 * all written by hand here.
 */

import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));

/** Character key -> RGB. Named after the ramp each colour is lifted from. */
const PALETTE = {
  '.': null,          // transparent (only used inside pasted sprites)
  o: 0x05070a,        // outer bezel
  F: 0x2c3a48,        // frame steel, as the HUD uses it
  A: 0xe8c46a,        // corner bracket, gold
  1: 0x0d1218,        // backdrop, top band
  2: 0x0a0e13,        // backdrop, middle band
  3: 0x07090c,        // backdrop, bottom band — the page background
  n: 0x1e3320,        // grass ramp, darkest
  v: 0x2c4a2b,        // grass ramp, mid
  w: 0x3d6135,        // grass ramp, lit edge
  K: 0x0b0d10,        // sprite outline
  S: 0x21170e,        // golden tank, shadow
  B: 0x7a4b17,        // golden tank, bronze
  G: 0xe8c46a,        // golden tank, gold
  H: 0xfff1b0,        // golden tank, specular
  M: 0x60676f,        // metal ramp, track highlight
  m: 0x2e3338,        // metal ramp, track shadow
};

/** A mutable grid of palette characters. */
class Grid {
  constructor(size, fill) {
    this.size = size;
    this.rows = Array.from({ length: size }, () => new Array(size).fill(fill));
  }

  set(x, y, ch) {
    if (x < 0 || y < 0 || x >= this.size || y >= this.size) return;
    this.rows[y][x] = ch;
  }

  /** Horizontal span, inclusive of both ends. */
  span(x0, x1, y, ch) {
    for (let x = x0; x <= x1; x += 1) this.set(x, y, ch);
  }

  rect(x0, y0, x1, y1, ch) {
    for (let y = y0; y <= y1; y += 1) this.span(x0, x1, y, ch);
  }

  /** Single-pixel outline rectangle. */
  frame(x0, y0, x1, y1, ch) {
    this.span(x0, x1, y0, ch);
    this.span(x0, x1, y1, ch);
    for (let y = y0; y <= y1; y += 1) { this.set(x0, y, ch); this.set(x1, y, ch); }
  }

  /** Stamps a sprite; '.' in the sprite leaves whatever is underneath. */
  paste(sprite, ox, oy) {
    sprite.forEach((row, y) => {
      [...row].forEach((ch, x) => {
        if (ch !== '.') this.set(ox + x, oy + y, ch);
      });
    });
  }
}

/**
 * The Golden Tank's turret, hull and tracks, 24x14. The barrel is not here —
 * it is drawn as a line so it can climb the isometric 2:1 slope exactly.
 *
 * Drawn flat rather than in true isometric: at 32 pixels the projection is
 * invisible and the silhouette is everything, so turret, hull and tracks each
 * get a clean band of their own.
 */
const TANK_32 = [
  '....KKKKKKKKK...........',
  '...KGHHHHHHHGK..........',
  '...KGGGGGGGGGK..........',
  '...KGGGGGGGGGK..........',
  '..KKBBBBBBBBBKK.........',
  'KKKKKKKKKKKKKKKKKKKKKKK.',
  'KGGGGGGGGGGGGGGGGGGGGGK.',
  'KGGGGGGGGGGGGGGGGGGGGGK.',
  'KBBBBBBBBBBBBBBBBBBBBBK.',
  'KSBBBBBBBBBBBBBBBBBBBSK.',
  'KKKKKKKKKKKKKKKKKKKKKKK.',
  '.KMmMmMmMmMmMmMmMmMmMK..',
  '.KMMmMMmMMmMMmMMmMMmMK..',
  '..KKKKKKKKKKKKKKKKKKK...',
];

/**
 * The same tank at 12x6, for the 16px grid — same turret-over-hull-over-tracks
 * stack, same raised barrel, so the 16 and 48 entries read as the 32's little
 * brother rather than as a second, unrelated tank.
 *
 * The outline is dropped entirely — against the near-black backdrop the
 * background *is* the outline, and at this size a border pixel would eat the
 * shape it was meant to define.
 */
const TANK_16 = [
  '..GGGGG.....',
  '..GGGGG.....',
  '..GBBBB.....',
  'GGGGGGGGGGGG',
  'BBBBBBBBBBBB',
  'mMmMmMmMmMmM',
];

/** The 32x32 master: bezel, bracketed frame, ground tile, tank. */
function art32() {
  const g = new Grid(32, '3');

  // Backdrop in three bands rather than a smooth gradient — banding is the
  // look, and a dithered ramp would fight the sprite for attention.
  g.rect(1, 1, 30, 10, '1');
  g.rect(1, 11, 30, 19, '2');

  // The near half of an isometric ground tile, tucked under the tracks. Only
  // the near half is drawn: the far half would sit behind the hull, so every
  // pixel of it would be spent on nothing.
  for (let y = 25; y <= 27; y += 1) {
    const half = 11 - (y - 25) * 4;
    g.span(16 - half, 16 + half, y, y === 25 ? 'v' : 'n');
    if (y === 25) { g.set(16 - half, y, 'w'); g.set(16 + half, y, 'w'); }
  }

  g.paste(TANK_32, 4, 11);

  // The barrel, climbing the 2:1 isometric slope one pixel up per two across.
  // Only the length clear of the turret gets an underside and an outline: run
  // those back to the root and they bite a bronze notch out of the turret's
  // own gold, which at 32px looks like damage rather than shading.
  for (let i = 0; i <= 12; i += 1) {
    const x = 16 + i;
    const y = 13 - (i >> 1);
    g.set(x, y, 'G');
    if (i < 2) continue;
    g.set(x, y + 1, 'B');
    g.set(x, y - 1, 'K');
    g.set(x, y + 2, 'K');
  }

  g.frame(1, 1, 30, 30, 'F');
  g.frame(0, 0, 31, 31, 'o');

  // Targeting brackets in the corners, the way the HUD marks a selection.
  for (const [cx, cy, sx, sy] of [[2, 2, 1, 1], [29, 2, -1, 1], [2, 29, 1, -1], [29, 29, -1, -1]]) {
    g.set(cx, cy, 'A');
    g.set(cx + sx, cy, 'A');
    g.set(cx, cy + sy, 'A');
  }

  return g;
}

/** The 16x16 master: frame, ground line, tank. Everything else is cut. */
function art16() {
  const g = new Grid(16, '3');

  g.paste(TANK_16, 2, 5);
  // One pixel thick, plus a joint pixel wherever the slope steps up. On a 2:1
  // slope the runs meet only at their corners, which scaled up for the 48px
  // entry reads as three loose blocks; the joint welds them without the
  // thickness that would fuse the barrel into the turret.
  for (let i = 0; i <= 5; i += 1) {
    const y = 6 - (i >> 1);
    g.set(8 + i, y, 'G');
    if (i > 0 && i % 2 === 0) g.set(8 + i, y + 1, 'G');
  }

  g.span(3, 12, 11, 'v');
  g.span(6, 9, 12, 'n');

  g.frame(0, 0, 15, 15, 'F');
  for (const [x, y] of [[1, 1], [14, 1], [1, 14], [14, 14]]) g.set(x, y, 'A');
  return g;
}

/** Grid -> RGBA bytes, scaled by an integer factor. */
function raster(grid, scale) {
  const size = grid.size * scale;
  const out = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const rgb = PALETTE[grid.rows[(y / scale) | 0][(x / scale) | 0]];
      const i = (y * size + x) * 4;
      out[i] = rgb === null ? 0 : (rgb >> 16) & 0xff;
      out[i + 1] = rgb === null ? 0 : (rgb >> 8) & 0xff;
      out[i + 2] = rgb === null ? 0 : rgb & 0xff;
      out[i + 3] = rgb === null ? 0 : 0xff;
    }
  }
  return { size, rgba: out };
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, body) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length, 0);
  head.write(type, 4, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])), 0);
  return Buffer.concat([head, body, crc]);
}

function encodePng({ size, rgba, width = size, height = size }) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0; // filter: none — flat colour compresses fine
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, y * stride + stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;  // bit depth
  ihdr[9] = 6;  // truecolour with alpha
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * A 32-bit BMP entry for the ICO: BITMAPINFOHEADER, bottom-up BGRA, then the
 * 1bpp AND mask. The mask is redundant next to the alpha channel but the
 * format requires it, and shells that predate alpha still read it.
 */
function encodeBmp({ size, rgba }) {
  const maskStride = (((size + 7) >> 3) + 3) & ~3;
  const xor = Buffer.alloc(size * size * 4);
  const and = Buffer.alloc(maskStride * size);
  for (let y = 0; y < size; y += 1) {
    const src = y * size * 4;
    const dst = (size - 1 - y) * size * 4;
    for (let x = 0; x < size; x += 1) {
      const s = src + x * 4;
      const d = dst + x * 4;
      xor[d] = rgba[s + 2];
      xor[d + 1] = rgba[s + 1];
      xor[d + 2] = rgba[s];
      xor[d + 3] = rgba[s + 3];
      if (rgba[s + 3] === 0) {
        const m = (size - 1 - y) * maskStride + (x >> 3);
        and[m] |= 0x80 >> (x & 7);
      }
    }
  }
  const header = Buffer.alloc(40);
  header.writeUInt32LE(40, 0);
  header.writeInt32LE(size, 4);
  header.writeInt32LE(size * 2, 8); // image + mask, as the format demands
  header.writeUInt16LE(1, 12);
  header.writeUInt16LE(32, 14);
  header.writeUInt32LE(xor.length + and.length, 20);
  return Buffer.concat([header, xor, and]);
}

function encodeIco(images) {
  const dir = Buffer.alloc(6);
  dir.writeUInt16LE(1, 2);
  dir.writeUInt16LE(images.length, 4);

  let offset = 6 + images.length * 16;
  const entries = [];
  for (const { size, data } of images) {
    const e = Buffer.alloc(16);
    e[0] = size >= 256 ? 0 : size; // 256 is encoded as 0
    e[1] = size >= 256 ? 0 : size;
    e.writeUInt16LE(1, 4);
    e.writeUInt16LE(32, 6);
    e.writeUInt32LE(data.length, 8);
    e.writeUInt32LE(offset, 12);
    entries.push(e);
    offset += data.length;
  }

  return Buffer.concat([dir, ...entries, ...images.map((i) => i.data)]);
}

const small = art16();
const large = art32();

// PNG above 64px, BMP at and below it: the size where PNG entries became
// universal is also the size where BMP entries start to bloat the file.
const images = [
  { grid: small, scale: 1 },   // 16
  { grid: large, scale: 1 },   // 32
  { grid: small, scale: 3 },   // 48
  { grid: large, scale: 2 },   // 64
  { grid: large, scale: 3 },   // 96
  { grid: large, scale: 4 },   // 128
  { grid: large, scale: 8 },   // 256
].map(({ grid, scale }) => {
  const bitmap = raster(grid, scale);
  return {
    size: bitmap.size,
    data: bitmap.size > 64 ? encodePng(bitmap) : encodeBmp(bitmap),
  };
}).sort((a, b) => a.size - b.size);

const icoPath = `${root}public/favicon.ico`;
const pngPath = `${root}public/ui/ui_app_icon_256.png`;

mkdirSync(dirname(icoPath), { recursive: true });
mkdirSync(dirname(pngPath), { recursive: true });
writeFileSync(icoPath, encodeIco(images));
writeFileSync(pngPath, encodePng(raster(large, 8)));

const sizes = images.map((i) => i.size).join(', ');
console.log(`icon  ${icoPath}  [${sizes}]`);
console.log(`png   ${pngPath}`);

/*
 * `--preview` writes a contact sheet to the scratch .art/ folder: every
 * shipped resolution rendered at its true pixel count, then blown up so the
 * 16px entry can be judged by eye instead of by faith.
 */
if (process.argv.includes('--preview')) {
  const shots = [[small, 1], [large, 1], [small, 3], [large, 2]].map(([g, s]) => raster(g, s));
  const zoom = 8;
  const gap = 8;
  const width = shots.reduce((w, s) => w + s.size * zoom + gap, gap);
  const height = Math.max(...shots.map((s) => s.size)) * zoom + gap * 2;
  const sheet = Buffer.alloc(width * height * 4);
  for (let i = 3; i < sheet.length; i += 4) sheet[i] = 0xff; // opaque black mat

  let x0 = gap;
  for (const shot of shots) {
    for (let y = 0; y < shot.size * zoom; y += 1) {
      for (let x = 0; x < shot.size * zoom; x += 1) {
        const src = (((y / zoom) | 0) * shot.size + ((x / zoom) | 0)) * 4;
        const dst = ((y + gap) * width + x + x0) * 4;
        shot.rgba.copy(sheet, dst, src, src + 4);
      }
    }
    x0 += shot.size * zoom + gap;
  }

  const previewPath = `${root}.art/desktop-icon-preview.png`;
  mkdirSync(dirname(previewPath), { recursive: true });
  writeFileSync(previewPath, encodePng({ size: 0, rgba: sheet, width, height }));
  console.log(`prev  ${previewPath}`);
}
