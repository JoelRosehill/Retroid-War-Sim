/**
 * Render the 7,000-coin Colossus family from the exact art code used in-game.
 *
 *   node tools/headless/colossus.mjs
 *
 * Four sheets answer four separate questions: does the silhouette read at all
 * eight headings, do the team accents and power poses read, is the collapse a
 * real authored sequence, and is the permanent object visibly a statue rather
 * than the living sprite turned grey.
 */
import { createServer } from 'vite';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { installDomStub } from './dom-stub.js';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
globalThis.localStorage ??= {
  getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {},
};
installDomStub();

const server = await createServer({
  root, configFile: false, appType: 'custom', logLevel: 'error',
  server: { middlewareMode: true, hmr: false },
  optimizeDeps: { noDiscovery: true },
  resolve: { alias: { 'pixi.js': resolve(here, 'pixi-stub.js') } },
});
const load = (path) => server.ssrLoadModule(path);

const CRC = Array.from({ length: 256 }, (_, n) => {
  let value = n;
  for (let i = 0; i < 8; i += 1) {
    value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  }
  return value >>> 0;
});
const crc32 = (bytes) => {
  let value = 0xffffffff;
  for (const byte of bytes) value = CRC[(value ^ byte) & 0xff] ^ (value >>> 8);
  return (value ^ 0xffffffff) >>> 0;
};
const chunk = (kind, body) => {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length, 0); head.write(kind, 4, 'ascii');
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])), 0);
  return Buffer.concat([head, body, tail]);
};
const png = (rgba, width, height) => {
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
};

function sheet(width, height, rgb = [13, 16, 20]) {
  const out = Buffer.alloc(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    out[i * 4] = rgb[0]; out[i * 4 + 1] = rgb[1];
    out[i * 4 + 2] = rgb[2]; out[i * 4 + 3] = 255;
  }
  return out;
}

function blit(dst, dw, src, ox, oy, { scale = 1, silhouette = false } = {}) {
  for (let y = 0; y < src.height; y += 1) {
    for (let x = 0; x < src.width; x += 1) {
      const at = (y * src.width + x) * 4;
      const alpha = src.data[at + 3] / 255;
      if (alpha === 0) continue;
      for (let sy = 0; sy < scale; sy += 1) for (let sx = 0; sx < scale; sx += 1) {
        const dx = ox + x * scale + sx;
        const dy = oy + y * scale + sy;
        if (dx < 0 || dy < 0) continue;
        const put = (dy * dw + dx) * 4;
        if (put < 0 || put + 3 >= dst.length) continue;
        for (let channel = 0; channel < 3; channel += 1) {
          const source = silhouette ? 0 : src.data[at + channel];
          dst[put + channel] = Math.round(source * alpha + dst[put + channel] * (1 - alpha));
        }
        dst[put + 3] = 255;
      }
    }
  }
}

function pixelDifference(a, b) {
  let changed = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    if (a.data[i] !== b.data[i] || a.data[i + 1] !== b.data[i + 1]
      || a.data[i + 2] !== b.data[i + 2] || a.data[i + 3] !== b.data[i + 3]) changed++;
  }
  return changed;
}

/** Eight-connected opaque islands, largest first. A statue should be one. */
function opaqueComponents(canvas, minAlpha = 128) {
  const { width, height, data } = canvas;
  const seen = new Uint8Array(width * height);
  const sizes = [];
  const neighbours = [-1, -1, 0, -1, 1, -1, -1, 0, 1, 0, -1, 1, 0, 1, 1, 1];
  for (let start = 0; start < width * height; start += 1) {
    if (seen[start] || data[start * 4 + 3] < minAlpha) continue;
    let size = 0;
    const queue = [start];
    seen[start] = 1;
    for (let head = 0; head < queue.length; head += 1) {
      const at = queue[head];
      const x = at % width;
      const y = (at / width) | 0;
      size++;
      for (let n = 0; n < neighbours.length; n += 2) {
        const nx = x + neighbours[n];
        const ny = y + neighbours[n + 1];
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const next = ny * width + nx;
        if (seen[next] || data[next * 4 + 3] < minAlpha) continue;
        seen[next] = 1;
        queue.push(next);
      }
    }
    sizes.push(size);
  }
  return sizes.sort((a, b) => b - a);
}

try {
  const art = await load('/src/render/sprites/colossus.ts');
  const { teamRamp } = await load('/src/render/Palette.ts');
  const { TEAMS } = await load('/src/core/Config.ts');
  const ramps = TEAMS.map((team) => teamRamp(team.primary, team.secondary));
  const {
    COLOSSUS_CANVAS, COLOSSUS_PIVOT, COLOSSUS_CROWN_PIVOT,
    COLOSSUS_DEATH_CANVAS, COLOSSUS_DEATH_FRAMES,
    COLOSSUS_MONUMENT_CANVAS,
    drawColossusBody, drawColossusCrown, drawColossusCollapse, drawColossusStatue,
  } = art;

  mkdirSync(resolve(root, '.art'), { recursive: true });
  const pad = 12;
  const scale = 3;
  const cellW = COLOSSUS_CANVAS.w * scale;
  const cellH = COLOSSUS_CANVAS.h * scale;

  const compose = (dst, width, team, facing, pose, charge, x, y, opts = {}) => {
    const body = drawColossusBody(ramps[team], facing, pose);
    const crown = drawColossusCrown(ramps[team], facing, charge);
    blit(dst, width, body, x, y, { scale, ...opts });
    const crownX = x + (COLOSSUS_PIVOT.x - COLOSSUS_CROWN_PIVOT.x) * scale;
    const crownY = y + (COLOSSUS_PIVOT.y - 51 - COLOSSUS_CROWN_PIVOT.y) * scale;
    blit(dst, width, crown, crownX, crownY, { scale, ...opts });
  };

  const gait = [0, 1, 2].map((pose) => drawColossusBody(ramps[0], 1, pose));
  const gaitDiff = [pixelDifference(gait[0], gait[1]), pixelDifference(gait[0], gait[2])];
  console.log(`  gait frame differences              ${gaitDiff.join(' / ')} pixels`);
  if (gaitDiff.some((changed) => changed < 120)) {
    throw new Error('Colossus walk frames are not visually distinct');
  }

  // All headings, both factions. A shape that only works facing east is not a
  // sprite family; these are the exact sixteen living sprites the game picks.
  {
    const width = cellW * 8 + pad * 2;
    const height = cellH * 2 + pad * 3;
    const out = sheet(width, height);
    for (let team = 0; team < 2; team += 1) for (let facing = 0; facing < 8; facing += 1) {
      compose(out, width, team, facing, facing % 3, 0,
        pad + facing * cellW, pad + team * (cellH + pad));
    }
    writeFileSync(resolve(root, '.art/colossus-sides.png'), png(out, width, height));
    console.log(`  .art/colossus-sides.png          ${width}x${height}`);
  }

  // Pure outline test, intentionally stripping away all panel work and colour.
  {
    const width = cellW * 8 + pad * 2;
    const height = cellH + pad * 2;
    const out = sheet(width, height, [235, 237, 239]);
    for (let facing = 0; facing < 8; facing += 1) {
      compose(out, width, 0, facing, 0, 0, pad + facing * cellW, pad, { silhouette: true });
    }
    writeFileSync(resolve(root, '.art/colossus-silhouette.png'), png(out, width, height));
    console.log(`  .art/colossus-silhouette.png     ${width}x${height}  <-- silhouette test`);
  }

  // The five body poses and four crown charge steps, so static/invisible power
  // bugs cannot hide behind a combat test that only counts damage.
  {
    const width = cellW * 5 + pad * 2;
    const height = cellH + pad * 2;
    const out = sheet(width, height);
    for (let frame = 0; frame < 5; frame += 1) {
      compose(out, width, frame & 1, 1, frame, Math.min(3, frame),
        pad + frame * cellW, pad);
    }
    writeFileSync(resolve(root, '.art/colossus-powers.png'), png(out, width, height));
    console.log(`  .art/colossus-powers.png         ${width}x${height}`);
  }

  // Collapse sequence followed by the two finished faction statues. Neither is
  // derived from the living body at runtime.
  {
    const deathScale = 2;
    const deathW = COLOSSUS_DEATH_CANVAS.w * deathScale;
    const deathH = COLOSSUS_DEATH_CANVAS.h * deathScale;
    const monumentW = COLOSSUS_MONUMENT_CANVAS.w * deathScale;
    const width = deathW * COLOSSUS_DEATH_FRAMES + pad * 2;
    const height = deathH + COLOSSUS_MONUMENT_CANVAS.h * deathScale + pad * 3;
    const out = sheet(width, height);
    for (let frame = 0; frame < COLOSSUS_DEATH_FRAMES; frame += 1) {
      blit(out, width, drawColossusCollapse(ramps[0], 1, frame),
        pad + frame * deathW, pad, { scale: deathScale });
    }
    for (let team = 0; team < 2; team += 1) {
      const statue = drawColossusStatue(ramps[team], team ? 5 : 1, 1);
      const components = opaqueComponents(statue);
      console.log(`  team ${team} statue components       ${components.slice(0, 4).join(' / ')}`);
      if ((components[1] ?? 0) > 12) {
        throw new Error(`team ${team} statue has a detached ${components[1]}-pixel part`);
      }
      blit(out, width, statue,
        pad + team * (monumentW + pad), deathH + pad * 2, { scale: deathScale });
    }
    writeFileSync(resolve(root, '.art/colossus-death-statue.png'), png(out, width, height));
    console.log(`  .art/colossus-death-statue.png   ${width}x${height}`);
  }
} finally {
  await server.close();
}
