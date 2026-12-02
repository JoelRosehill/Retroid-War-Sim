/** Render every SKYBRIDGE asset to one inspection sheet. */
import { createServer } from 'vite';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { installDomStub } from './dom-stub.js';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
installDomStub();
const server = await createServer({
  root, logLevel: 'error', server: { middlewareMode: true, hmr: false },
  resolve: { alias: { 'pixi.js': resolve(here, 'pixi-stub.js') } },
});
const load = (path) => server.ssrLoadModule(path);

const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (body) => {
  let c = 0xffffffff;
  for (const byte of body) c = CRC[(c ^ byte) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (name, body) => {
  const head = Buffer.alloc(8); head.writeUInt32BE(body.length); head.write(name, 4, 'ascii');
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])));
  return Buffer.concat([head, body, crc]);
};
const png = (rgba, width, height) => {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0)),
  ]);
};

const W = 1760;
const H = 1120;
const out = Buffer.alloc(W * H * 4);
for (let i = 0; i < W * H; i++) {
  out[i * 4] = 13; out[i * 4 + 1] = 16; out[i * 4 + 2] = 20; out[i * 4 + 3] = 255;
}
const blit = (src, ox, oy, scale = 1, flip = false) => {
  for (let y = 0; y < src.height; y++) for (let x = 0; x < src.width; x++) {
    const sx = flip ? src.width - 1 - x : x;
    const si = (y * src.width + sx) * 4;
    const a = src.data[si + 3];
    if (!a) continue;
    for (let yy = 0; yy < scale; yy++) for (let xx = 0; xx < scale; xx++) {
      const dx = ox + x * scale + xx;
      const dy = oy + y * scale + yy;
      if (dx < 0 || dy < 0 || dx >= W || dy >= H) continue;
      const di = (dy * W + dx) * 4;
      const alpha = a / 255;
      for (let k = 0; k < 3; k++) out[di + k] = Math.round(
        src.data[si + k] * alpha + out[di + k] * (1 - alpha));
      out[di + 3] = 255;
    }
  }
};

try {
  const art = await load('/src/render/sprites/skybridge.ts');
  const { RNG } = await load('/src/core/RNG.ts');
  const { TEAMS } = await load('/src/core/Config.ts');
  const rng = new RNG(5500);

  // Squadron — twenty readable silhouettes, not a pile.
  for (let i = 0; i < 20; i++) {
    const row = Math.floor(i / 5);
    const col = i % 5;
    blit(art.drawBomber((i + row) & 3, TEAMS[0].accent, row === 0),
      80 + col * 245 + row * 34, 60 + row * 88, 2);
  }
  blit(art.drawCrash(2, TEAMS[0].accent), 1430, 110, 3);
  blit(art.drawBomberWreck(rng.fork(7), TEAMS[1].accent), 1410, 265, 3);

  // Walking impact, local fire, smoke, flak and bomb.
  for (let f = 0; f < art.BLAST_FRAMES; f++) {
    blit(art.drawBlast(f, rng.fork(10 + f)), 60 + f * 230, 460, 3);
  }
  for (let f = 0; f < art.FLAK_FRAMES; f++) {
    blit(art.drawFlak(f), 1430 + f * 58, 470, 2);
  }
  for (let f = 0; f < 4; f++) {
    blit(art.drawFire(f, rng.fork(30 + f)), 1420 + f * 72, 600, 3);
    blit(art.drawBomb(f), 1440 + f * 60, 735, 3);
  }
  blit(art.drawDud(1), 1670, 735, 3);

  // Wave two kit.
  for (let f = 0; f < 4; f++) {
    blit(art.drawPod(f, TEAMS[0].accent, false), 80 + f * 90, 700, 3);
  }
  blit(art.drawPod(0, TEAMS[0].accent, true), 450, 760, 4);
  blit(art.drawSidePod(TEAMS[1].accent), 430, 865, 4);
  for (let f = 0; f < 4; f++) {
    blit(art.drawHeavyDrop(f, TEAMS[0].accent), 600 + f * 220, 680, 2);
  }
  blit(art.drawPalletWreck(TEAMS[0].accent), 600, 925, 3);
  for (let f = 0; f < 4; f++) {
    blit(art.drawFastRopeTrooper(f, TEAMS[0].accent), 820 + f * 54, 930, 3);
  }

  // Command platform: healthy, damaged, disabled and wrecked.
  blit(art.drawPlatform(0, TEAMS[0].accent, 0, false), 1060, 820, 3);
  blit(art.drawPlatform(2, TEAMS[1].accent, 2, false), 1060, 1060 - 82 * 2, 2);
  blit(art.drawPlatform(1, TEAMS[0].accent, 1, true), 1370, 860, 2);
  blit(art.drawPlatformWreck(rng.fork(99), TEAMS[1].accent), 1320, 1000, 3);

  mkdirSync(resolve(root, '.art'), { recursive: true });
  const file = resolve(root, '.art/skybridge-assets.png');
  writeFileSync(file, png(out, W, H));
  console.log(`  ${file}  ${W}x${H}`);
} finally {
  await server.close();
}
