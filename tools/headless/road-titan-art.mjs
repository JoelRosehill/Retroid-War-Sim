/** Render the exact Road Titan sprite code at nearest-neighbour 3x for review. */
import { createServer } from 'vite';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const server = await createServer({
  root, configFile: false, appType: 'custom', logLevel: 'error',
  server: { middlewareMode: true, hmr: false }, optimizeDeps: { noDiscovery: true },
});

const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let i = 0; i < 8; i += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC[(c ^ byte) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (name, data) => {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0); head.write(name, 4, 'ascii');
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, tail]);
};
function png(rgba, width, height) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
function canvas(width, height, bg = [20, 22, 27, 255]) {
  const out = Buffer.alloc(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    out[i * 4] = bg[0]; out[i * 4 + 1] = bg[1];
    out[i * 4 + 2] = bg[2]; out[i * 4 + 3] = bg[3];
  }
  return out;
}
function blit(dst, dw, source, ox, oy, scale = 3, silhouette = false) {
  for (let y = 0; y < source.height; y += 1) {
    for (let x = 0; x < source.width; x += 1) {
      const si = (y * source.width + x) * 4;
      if (source.data[si + 3] === 0) continue;
      for (let yy = 0; yy < scale; yy += 1) for (let xx = 0; xx < scale; xx += 1) {
        const di = ((oy + y * scale + yy) * dw + ox + x * scale + xx) * 4;
        dst[di] = silhouette ? 0 : source.data[si];
        dst[di + 1] = silhouette ? 0 : source.data[si + 1];
        dst[di + 2] = silhouette ? 0 : source.data[si + 2];
        dst[di + 3] = 255;
      }
    }
  }
}

try {
  const [{ drawRoadTitan, ROAD_TITAN_CANVAS }, { RNG }, { teamRamp }, { TEAMS }] = await Promise.all([
    server.ssrLoadModule('/src/render/sprites/roadTitan.ts'),
    server.ssrLoadModule('/src/core/RNG.ts'),
    server.ssrLoadModule('/src/render/Palette.ts'),
    server.ssrLoadModule('/src/core/Config.ts'),
  ]);
  const blue = teamRamp(TEAMS[0].primary, TEAMS[0].secondary);
  const red = teamRamp(TEAMS[1].primary, TEAMS[1].secondary);
  const scale = 3;
  const pad = 14;
  const cellW = ROAD_TITAN_CANVAS.w * scale + pad;
  const cellH = ROAD_TITAN_CANVAS.h * scale + pad;
  const width = cellW * 4 + pad;
  const height = cellH * 2 + pad;
  const out = canvas(width, height);
  const silhouette = canvas(width, height, [235, 237, 240, 255]);
  for (let facing = 0; facing < 8; facing += 1) {
    const x = pad + (facing % 4) * cellW;
    const y = pad + ((facing / 4) | 0) * cellH;
    const sprite = drawRoadTitan(blue, facing, 1, new RNG(1000 + facing));
    blit(out, width, sprite, x, y, scale);
    blit(silhouette, width, sprite, x, y, scale, true);
  }
  mkdirSync(resolve(root, '.art'), { recursive: true });
  writeFileSync(resolve(root, '.art/road-titan-facings.png'), png(out, width, height));
  writeFileSync(resolve(root, '.art/road-titan-silhouette.png'),
    png(silhouette, width, height));

  const moveW = ROAD_TITAN_CANVAS.w * scale * 3 + pad * 4;
  const moveH = ROAD_TITAN_CANVAS.h * scale + pad * 2;
  const movement = canvas(moveW, moveH);
  for (let frame = 0; frame < 3; frame += 1) {
    const sprite = drawRoadTitan(red, 1, frame, new RNG(2000 + frame));
    blit(movement, moveW, sprite, pad + frame * (ROAD_TITAN_CANVAS.w * scale + pad),
      pad, scale);
  }
  writeFileSync(resolve(root, '.art/road-titan-movement.png'), png(movement, moveW, moveH));
  console.log(`  .art/road-titan-facings.png ${width}x${height}`);
  console.log(`  .art/road-titan-silhouette.png ${width}x${height}`);
  console.log(`  .art/road-titan-movement.png ${moveW}x${moveH}`);
} finally {
  await server.close();
}
