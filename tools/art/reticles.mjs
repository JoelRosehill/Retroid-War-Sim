/**
 * Draw the two strike reticles.
 *
 *   node tools/art/reticles.mjs
 *
 * These are UI art rather than world sprites, so they are files under
 * `public/ui/` like the cursor — but they are *authored here* rather than by
 * hand, because they have to line up exactly with numbers in the simulation: the
 * orbital ring is drawn at the radius its blast actually covers, so the mark on
 * the ground is a promise the explosion keeps.
 *
 * PNG is written directly. It is four chunks and a zlib stream, `node:zlib` is
 * built in, and the alternative is a dependency for something this small.
 */
import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const out = resolve(dirname(fileURLToPath(import.meta.url)), '../../public/ui');
mkdirSync(out, { recursive: true });

// --- PNG ---------------------------------------------------------------------

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

function encodePng(width, height, rgba) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;   // bit depth
  header[9] = 6;   // RGBA
  // Scanlines with filter byte 0. Pixel art compresses well enough unfiltered.
  const raw = Buffer.alloc(height * (width * 4 + 1));
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0;
    rgba.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// --- Canvas ------------------------------------------------------------------

function canvas(size) {
  const px = Buffer.alloc(size * size * 4);
  const set = (x, y, [r, g, b, a = 255]) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    const i = (y * size + x) * 4;
    // Simple source-over, so overlapping strokes do not punch holes.
    const src = a / 255;
    const dst = px[i + 3] / 255;
    const outA = src + dst * (1 - src);
    if (outA <= 0) return;
    px[i] = (r * src + px[i] * dst * (1 - src)) / outA;
    px[i + 1] = (g * src + px[i + 1] * dst * (1 - src)) / outA;
    px[i + 2] = (b * src + px[i + 2] * dst * (1 - src)) / outA;
    px[i + 3] = outA * 255;
  };
  return {
    px, size, set,
    rect(x, y, w, h, c) {
      for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) set(x + i, y + j, c);
    },
    /** A one-pixel ring, drawn by testing the distance band per pixel. */
    ring(cx, cy, radius, thickness, c, dashed = 0) {
      const inner = radius - thickness / 2;
      const outer = radius + thickness / 2;
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
          if (d < inner || d > outer) continue;
          if (dashed) {
            const angle = Math.atan2(y + 0.5 - cy, x + 0.5 - cx);
            const seg = Math.floor((angle + Math.PI) / (Math.PI * 2) * dashed);
            if (seg % 2 === 1) continue;
          }
          set(x, y, c);
        }
      }
    },
  };
}

/** Four corner brackets — the shape that reads as "target" at any size. */
function brackets(c8, box, arm, thickness, colour) {
  const { size } = c8;
  const lo = Math.round((size - box) / 2);
  const hi = lo + box - thickness;
  for (const [x, y, dx, dy] of [
    [lo, lo, 1, 1], [hi, lo, -1, 1], [lo, hi, 1, -1], [hi, hi, -1, -1],
  ]) {
    for (let i = 0; i < arm; i++) {
      c8.rect(x + (dx > 0 ? i : -i), y, thickness, thickness, colour);
      c8.rect(x, y + (dy > 0 ? i : -i), thickness, thickness, colour);
    }
  }
}

// --- The missile mark --------------------------------------------------------

/*
 * Near-white on purpose: the sprite is tinted to the firing side's colour, and
 * tint multiplies, so any colour authored in here would be a colour the tint
 * could only ever darken.
 */
const INK = [236, 240, 245, 255];
const INK_SOFT = [236, 240, 245, 150];

function missileMark() {
  const size = 48;
  const c = canvas(size);
  const mid = size / 2;

  brackets(c, 34, 9, 2, INK);
  // Crosshair ticks that stop short of the middle, so the mark frames the
  // ground rather than covering the thing standing on it.
  c.rect(mid - 1, 3, 2, 7, INK);
  c.rect(mid - 1, size - 10, 2, 7, INK);
  c.rect(3, mid - 1, 7, 2, INK);
  c.rect(size - 10, mid - 1, 7, 2, INK);
  c.ring(mid, mid, 6.5, 1.6, INK_SOFT);
  c.rect(mid - 1, mid - 1, 2, 2, INK);

  return { size, buffer: c.px };
}

// --- The orbital mark --------------------------------------------------------

/*
 * Purple, and deliberately not tinted by the firing side.
 *
 * An orbital strike is not really that army's weapon in the way a rifle is —
 * it arrives from outside the battle and it kills whatever is under it. Giving
 * it a colour neither side owns says so before the beam lands, and means a
 * viewer never has to work out whose it is to know to look.
 */
const VIOLET = [176, 108, 255, 255];
const VIOLET_MID = [140, 82, 226, 210];
const VIOLET_SOFT = [122, 63, 208, 120];

function orbitalMark() {
  const size = 128;
  const c = canvas(size);
  const mid = size / 2;

  // Outer hazard ring, dashed, at the edge of the blast.
  c.ring(mid, mid, 58, 3, VIOLET_MID, 24);
  c.ring(mid, mid, 44, 2, VIOLET_SOFT);
  c.ring(mid, mid, 26, 3, VIOLET);
  c.ring(mid, mid, 12, 2, VIOLET_MID);

  // Long crosshair arms running the full width — the mark should be readable
  // from across the map, which is where the thing that fires it is.
  c.rect(mid - 2, 0, 4, 22, VIOLET);
  c.rect(mid - 2, size - 22, 4, 22, VIOLET);
  c.rect(0, mid - 2, 22, 4, VIOLET);
  c.rect(size - 22, mid - 2, 22, 4, VIOLET);

  brackets(c, 96, 20, 4, VIOLET);

  // A solid core, so the aim point itself is unambiguous.
  c.rect(mid - 3, mid - 3, 6, 6, VIOLET);

  return { size, buffer: c.px };
}

for (const [name, mark] of [
  ['ui_target_missile.png', missileMark()],
  ['ui_target_orbital.png', orbitalMark()],
]) {
  const png = encodePng(mark.size, mark.size, mark.buffer);
  writeFileSync(resolve(out, name), png);
  console.log(`  ${name}  ${mark.size}x${mark.size}  ${(png.length / 1024).toFixed(1)} KB`);
}
