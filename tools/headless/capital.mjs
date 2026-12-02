/**
 * Look at the capital ship before anything is built on top of it.
 *
 *   node tools/headless/capital.mjs
 *
 * The INVASION brief's build order opens with a blunt instruction: build the
 * ship first, and *show it*, because "if it still looks like a grey pile,
 * nothing else matters". This is how it gets shown. The sprites are generated
 * by the same code the game runs and composed into a PNG at `.art/`, at 1x and
 * at 3x, plus a pure black silhouette.
 *
 * The silhouette sheet is the important one. The first of the four art failures
 * the brief names is "no silhouette" — a long rectangle reads as nothing — and
 * the only honest test of that is to black the ship out and see whether you can
 * still tell what it is. A ship that fails that test is not fixed by adding
 * detail to it.
 */
import { createServer } from 'vite';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { installDomStub } from './dom-stub.js';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
globalThis.localStorage ??= { getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {} };
installDomStub();

const server = await createServer({
  root, logLevel: 'error',
  server: { middlewareMode: true, hmr: false },
  resolve: { alias: { 'pixi.js': resolve(here, 'pixi-stub.js') } },
});
const load = (p) => server.ssrLoadModule(p);

// --- PNG, the same encoder the icon baker uses -------------------------------
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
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
const encodePng = (rgba, width, height) => {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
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

/** A plain RGBA sheet the sprites get blitted into. */
function sheet(w, h, bg = [10, 12, 16, 255]) {
  const buf = Buffer.alloc(w * h * 4);
  for (let i = 0; i < w * h; i += 1) {
    buf[i * 4] = bg[0]; buf[i * 4 + 1] = bg[1];
    buf[i * 4 + 2] = bg[2]; buf[i * 4 + 3] = bg[3];
  }
  return buf;
}

/** Blit a PixelCanvas onto a sheet, honouring its alpha. */
function blit(dst, dw, src, ox, oy, { silhouette = false, scale = 1 } = {}) {
  for (let y = 0; y < src.height; y += 1) {
    for (let x = 0; x < src.width; x += 1) {
      const si = (y * src.width + x) * 4;
      const a = src.data[si + 3];
      if (a === 0) continue;
      for (let sy = 0; sy < scale; sy += 1) {
        for (let sx = 0; sx < scale; sx += 1) {
          const dx = ox + x * scale + sx;
          const dy = oy + y * scale + sy;
          const di = (dy * dw + dx) * 4;
          if (di < 0 || di + 3 >= dst.length) continue;
          const alpha = a / 255;
          const put = (c, i) => {
            dst[di + i] = Math.round(c * alpha + dst[di + i] * (1 - alpha));
          };
          if (silhouette) { put(0, 0); put(0, 1); put(0, 2); }
          else { put(src.data[si], 0); put(src.data[si + 1], 1); put(src.data[si + 2], 2); }
          dst[di + 3] = 255;
        }
      }
    }
  }
}

try {
  const capital = await load('/src/render/sprites/capital.ts');
  const { RNG } = await load('/src/core/RNG.ts');
  const {
    drawCapitalHull, drawHabitatRing, drawSensorDish, drawTurret, drawHangarDoor,
    drawMissilePod, drawBeamMount, drawPlume, drawTear, drawDamage,
    HULL_W, HULL_H, HANGAR_X, MISSILE_X, TURRET_MOUNTS, NOZZLES,
    RING_FRAMES, DOOR_STEPS, RING_X, RING_W, RING_H, BEAM_X, TOWER_X,
  } = capital;

  const config = await load('/src/core/Config.ts');
  /*
   * The two sides' accents, read from the game rather than typed in here.
   *
   * The hull is baked per side now — same plating, this team's lights and
   * painted band — so a sheet that hard-coded a colour would stop being a
   * picture of the ship the moment somebody retuned the palette.
   */
  const ACCENTS = config.TEAMS.map((t) => t.accent);
  const ACCENT = ACCENTS[0];

  const rng = new RNG(0x5eed);

  /** Compose the whole ship at one moment in its idle animation. */
  const compose = (dst, dw, ox, oy, opts) => {
    const {
      ringFrame = 0, dish = 0, doorStep = 0, podStep = 0, traverse = 0,
      charge = 0, load = 0.25, damage = 0, scale = 1, silhouette = false,
      accent = ACCENT,
    } = opts ?? {};
    const S = { scale, silhouette };
    // Plumes first: they sit behind the stern.
    for (let i = 0; i < NOZZLES; i += 1) {
      const plume = drawPlume(ringFrame % 4, load, rng.fork(90 + i));
      blit(dst, dw, plume, ox + (HULL_W - 2) * scale, oy + (30 + i * 11 - 3) * scale, S);
    }
    blit(dst, dw, drawCapitalHull(rng.fork(1), accent), ox, oy, S);
    // The ring straddles the hull amidships.
    // The ring straddles the waist, protruding above and below the hull.
    blit(dst, dw, drawHabitatRing(ringFrame, accent),
      ox + (RING_X - RING_W / 2) * scale, oy + (53 - RING_H / 2) * scale, S);
    blit(dst, dw, drawSensorDish(dish, accent), ox + (TOWER_X + 20) * scale, oy + 0 * scale, S);
    for (const bay of HANGAR_X) {
      blit(dst, dw, drawHangarDoor(doorStep), ox + bay * scale, oy + 56 * scale, S);
    }
    for (const mx of MISSILE_X) {
      blit(dst, dw, drawMissilePod(podStep), ox + mx * scale, oy + 12 * scale, S);
    }
    blit(dst, dw, drawBeamMount(traverse, charge), ox + (BEAM_X - 28) * scale,
      oy + 80 * scale, S);
    TURRET_MOUNTS.forEach(([tx, ty], i) => {
      blit(dst, dw, drawTurret((ringFrame + i * 3) % 8), ox + (tx - 7) * scale,
        oy + (ty - 7) * scale, S);
    });
    if (damage > 0) blit(dst, dw, drawDamage(damage, rng.fork(700 + damage)), ox, oy, S);
  };

  mkdirSync(resolve(root, '.art'), { recursive: true });
  const pad = 16;

  // 1. The ship at 3x, idle, so the plating and the clusters are visible.
  {
    const w = (HULL_W + 60) * 3 + pad * 2;
    const h = (HULL_H + 60) * 3 + pad * 2;
    const dst = sheet(w, h);
    compose(dst, w, pad, pad + 24 * 3, { scale: 3, ringFrame: 3, dish: 2, load: 0.3 });
    writeFileSync(resolve(root, '.art/capital-ship-3x.png'), encodePng(dst, w, h));
    console.log(`  .art/capital-ship-3x.png   ${w}x${h}`);
  }

  // 2. THE SILHOUETTE TEST. Black, on white. If this is not readable as a ship,
  //    nothing else in the brief matters.
  {
    const w = (HULL_W + 60) * 2 + pad * 2;
    const h = (HULL_H + 60) * 2 + pad * 2;
    const dst = sheet(w, h, [236, 238, 240, 255]);
    compose(dst, w, pad, pad + 24 * 2, { scale: 2, ringFrame: 3, dish: 2, silhouette: true });
    writeFileSync(resolve(root, '.art/capital-silhouette.png'), encodePng(dst, w, h));
    console.log(`  .art/capital-silhouette.png ${w}x${h}   <-- the test that matters`);
  }

  // 3. States: doors shut vs open, pods shut vs open, beam charging, and the
  //    four damage stages — everything the ship has to be able to say.
  {
    const rowH = (HULL_H + 60) * 2;
    const w = (HULL_W + 60) * 2 + pad * 2;
    const h = rowH * 4 + pad * 2;
    const dst = sheet(w, h);
    const rows = [
      { doorStep: 0, podStep: 0, charge: 0, traverse: -0.6, damage: 0, load: 0.2 },
      { doorStep: DOOR_STEPS - 1, podStep: DOOR_STEPS - 1, charge: 0.7, traverse: 0.3, damage: 1, load: 0.6 },
      { doorStep: 2, podStep: 1, charge: 1, traverse: 0, damage: 2, load: 0.9 },
      { doorStep: 0, podStep: 0, charge: 0, traverse: 0.6, damage: 3, load: 1 },
    ];
    rows.forEach((opts, i) => {
      compose(dst, w, pad, pad + i * rowH + 24 * 2, { ...opts, scale: 2, ringFrame: i * 3, dish: i * 2 });
    });
    writeFileSync(resolve(root, '.art/capital-states.png'), encodePng(dst, w, h));
    console.log(`  .art/capital-states.png    ${w}x${h}   (pristine -> dying)`);
  }

  /*
   * 3b. The two sides, together.
   *
   * The check this sheet exists for is a blunt one: at broadcast zoom, can you
   * tell whose ship you are looking at? Both hulls are the same grey and the
   * difference is entirely in the lights, the viewport strips, the ring segments
   * and the painted band. If they read as the same ship in two moods rather than
   * as two sides' ships, the accent is not doing enough work.
   */
  {
    const rowH = (HULL_H + 60) * 2;
    const w = (HULL_W + 60) * 2 + pad * 2;
    const h = rowH * 2 + pad * 2;
    const dst = sheet(w, h);
    ACCENTS.forEach((accent, i) => {
      compose(dst, w, pad, pad + i * rowH + 24 * 2, {
        accent, scale: 2, ringFrame: i * 5, dish: i * 3, load: 0.6,
        doorStep: i * 2, charge: i * 0.6,
      });
    });
    writeFileSync(resolve(root, '.art/capital-sides.png'), encodePng(dst, w, h));
    console.log(`  .art/capital-sides.png     ${w}x${h}   (ALPHA over BRAVO)`);
  }

  // 4. The habitat ring's rotation, laid out as a strip. The one curve on a
  //    hull of hard blocks, and it turns for the whole match.
  {
    const cell = RING_W * 2 + 6;
    const w = cell * RING_FRAMES + pad * 2;
    const h = RING_H * 2 + pad * 2;
    const dst = sheet(w, h);
    for (let f = 0; f < RING_FRAMES; f += 1) {
      blit(dst, w, drawHabitatRing(f, ACCENT), pad + f * cell, pad, { scale: 2 });
    }
    writeFileSync(resolve(root, '.art/capital-ring.png'), encodePng(dst, w, h));
    console.log(`  .art/capital-ring.png      ${w}x${h}`);
  }

  // 5. The translation tear, opening.
  {
    const w = 40 * 3 * 5 + pad * 2;
    const h = 160 * 3 + pad * 2;
    const dst = sheet(w, h);
    for (let i = 0; i < 5; i += 1) {
      blit(dst, w, drawTear(160, (i + 1) / 5, rng.fork(400 + i), ACCENTS[i % 2]),
        pad + i * 40 * 3, pad, { scale: 3 });
    }
    writeFileSync(resolve(root, '.art/capital-tear.png'), encodePng(dst, w, h));
    console.log(`  .art/capital-tear.png      ${w}x${h}`);
  }

  /*
   * 6. What it fires.
   *
   * The weapons had no sheet at all until now, which meant the lance, the
   * telegraph, the drill and the tractor cone were written and shipped without
   * anybody looking at them once. Same rule as the hull: if it is drawn, it gets
   * rendered to a file before it reaches a viewer.
   */
  {
    const fx = await load('/src/render/sprites/capitalfx.ts');
    const {
      drawLanceBand, drawLanceFoot, drawGroundMark, drawDrillBand, drawDrillMouth,
      drawTractorCone, drawShieldRipple, drawHullShadow, drawHullDebris, drawDerelict,
      BEAM_FRAMES, BEAM_TILE_H, DRILL_FRAMES, MARK_FRAMES, RIPPLE_FRAMES,
      LANCE_W, DRILL_W,
    } = fx;
    const S = 3;
    const w = 1240;
    const h = 760;
    const dst = sheet(w, h);
    let x = pad;

    // The lance, tiled eight bands tall - which is how the game draws it.
    for (let f = 0; f < BEAM_FRAMES; f += 1) {
      for (let n = 0; n < 8; n += 1) {
        blit(dst, w, drawLanceBand(f, ACCENTS[f % 2]), x, pad + n * BEAM_TILE_H * S, { scale: S });
      }
      blit(dst, w, drawLanceFoot(f, rng.fork(500 + f), ACCENTS[f % 2]),
        Math.round(x - 36 * S + LANCE_W * S / 2), pad + 8 * BEAM_TILE_H * S, { scale: S });
      x += LANCE_W * S + 46;
    }

    // The drill, the same way, and its mouth.
    x += 40;
    for (let f = 0; f < DRILL_FRAMES; f += 1) {
      for (let n = 0; n < 8; n += 1) {
        blit(dst, w, drawDrillBand(f, ACCENTS[f % 2]), x, pad + n * BEAM_TILE_H * S, { scale: S });
      }
      x += DRILL_W * S + 12;
    }
    blit(dst, w, drawDrillMouth(0, rng.fork(600), ACCENT), x + 10, pad + 5 * BEAM_TILE_H * S, { scale: S });

    // Ground telegraph, shield ripple, shadow, debris, cone.
    let y = pad + 8 * BEAM_TILE_H * S + 150;
    x = pad;
    for (let f = 0; f < MARK_FRAMES; f += 1) {
      blit(dst, w, drawGroundMark(f, ACCENTS[f % 2]), x, y, { scale: 2 });
      x += 64 * 2 + 10;
    }
    x += 20;
    for (let f = 0; f < RIPPLE_FRAMES; f += 1) {
      blit(dst, w, drawShieldRipple(f, ACCENTS[f % 2]), x, y - 20, { scale: 1 });
      x += 100;
    }
    y += 100;
    x = pad;
    blit(dst, w, drawHullShadow(300, 120), x, y, { scale: 1 });
    x += 320;
    for (let v = 0; v < 3; v += 1) {
      blit(dst, w, drawHullDebris(v, rng.fork(700 + v)), x, y + 20, { scale: 3 });
      x += 22 * 3 + 10;
    }
    x += 30;
    blit(dst, w, drawTractorCone(160, 1, 0, ACCENTS[0]), x, y - 60, { scale: 1 });
    blit(dst, w, drawTractorCone(160, 0.4, 2, ACCENTS[1]), x + 110, y - 60, { scale: 1 });

    writeFileSync(resolve(root, '.art/capital-weapons.png'), encodePng(dst, w, h));

    /*
     * And the wreck, on its own sheet.
     *
     * The one piece of this ship's art that has to work at a *glance and then
     * forever*: it sits on the map for the rest of the match, so it has to read
     * as a broken hull at broadcast zoom and still hold up when the camera
     * happens to sit on it for twenty seconds.
     */
    {
      const ww = 300 * 3 + pad * 2;
      const wh = 170 * 3 * 3 + pad * 4;
      const wd = sheet(ww, wh);
      for (let v = 0; v < 3; v += 1) {
        blit(wd, ww, drawDerelict(rng.fork(900 + v)), pad, pad + v * 170 * 3, { scale: 3 });
      }
      writeFileSync(resolve(root, '.art/capital-wreck.png'), encodePng(wd, ww, wh));
      console.log(`  .art/capital-wreck.png     ${ww}x${wh}   (what it leaves behind)`);
    }
    console.log(`  .art/capital-weapons.png   ${w}x${h}   (lance, drill, telegraph, ripple, shadow, debris, cone)`);
  }

  console.log('\nblack out the silhouette sheet. if you cannot tell what it is,');
  console.log('the ship has failed and no amount of detail will fix it.');
} finally {
  await server.close();
}
