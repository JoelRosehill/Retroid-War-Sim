/**
 * Frame-exact capture off a live `/live` page.
 *
 * The page's own recorder (`spectate/Recorder`) films in real time, which is
 * the wrong clock for a promo: a take has to *wait* for its moment — a ghost
 * tank's first hit, a titan's first launch — and then keep the second before
 * it. So this takes the page's clock away:
 *
 *   * `performance.now` and `Date.now` are virtual, and move only when a frame
 *     is rendered. Everything in the game that times itself off either — replay
 *     cooldowns, the capital reveal, the feed's staleness check — keeps its
 *     word in *video* time, however long a frame actually took to draw.
 *   * The Pixi ticker is stopped and stepped by hand, exactly 1/30 s a frame,
 *     so the simulation and the footage cannot drift apart.
 *   * Every rendered frame goes straight into a WebCodecs H.264 encoder, and a
 *     take keeps a rolling window of encoded frames. When the take's trigger
 *     fires, the window already holds the build-up.
 *
 * Nothing here changes a rule of the war. Gifts go in through the real feed
 * (`LiveFeed.accept`), exactly as a TikTok gift does, and the only liberties
 * taken are presentational: one full-frame camera instead of the split, the
 * broadcast overlay off (the editor draws its own captions), and replays held
 * back so they cannot take the camera mid-take.
 *
 * Use from the console of `/live?world=off&gifts=off&advisor=local&seed=N`:
 *
 *   const { Studio } = await import('/tools/promo/studio.js');
 */
import { GIFTS } from '/src/live/Gifts.ts';

export const FPS = 30;
export const WIDTH = 1080;
export const HEIGHT = 1920;
const FRAME_MS = 1000 / FPS;
const FRAME_US = 1_000_000 / FPS;
export const RECEIVER = 'http://127.0.0.1:8199';

/** High Profile, level 4.2: 1080x1920 at 30 fps sits right at level 4.0's ceiling. */
export const CODEC = 'avc1.64002A';

export function base64(bytes) {
  let text = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(text);
}

export async function put(path, body) {
  const response = await fetch(`${RECEIVER}/file/${path}`, { method: 'PUT', body });
  if (!response.ok) throw new Error(`receiver refused ${path}: ${response.status}`);
  return response.json();
}

export class Studio {
  constructor({ bitrate = 24_000_000 } = {}) {
    const handle = window.__retroid;
    if (!handle?.game) throw new Error('no __retroid.game on this page — is it /live?world=off?');
    this.handle = handle;
    this.game = handle.game;
    this.world = handle.world;
    this.app = handle.app;
    this.camera = this.world.camera;
    if (!this.game.liveFeed) throw new Error('this page has no local gift feed — open it with ?world=off');

    // --- the clock -----------------------------------------------------------
    this.now = performance.now();
    const offset = Date.now() - this.now;
    performance.now = () => this.now;
    Date.now = () => Math.floor(this.now + offset);
    this.app.ticker.stop();

    // --- one picture, no chrome --------------------------------------------------
    const curtain = this.game.curtain;
    curtain.close = () => {};
    curtain.phase = 'open';
    curtain.amount = 1;
    if (this.game.splitScreen) {
      this.game.splitScreen.render = () => {};
      this.app.stage.removeChild(this.game.splitScreen.container);
    }
    if (this.game.liveOverlay) this.app.stage.removeChild(this.game.liveOverlay.container);
    handle.suppressReplays(1e7);
    this.world.director.enterFree(this.world);

    // --- the encoder ---------------------------------------------------------------
    this.frame = 0;
    this.sink = null;
    this.description = null;
    this.failure = null;
    this.encoder = new VideoEncoder({
      output: (chunk, meta) => {
        if (meta?.decoderConfig?.description) {
          this.description = new Uint8Array(meta.decoderConfig.description);
        }
        const data = new Uint8Array(chunk.byteLength);
        chunk.copyTo(data);
        this.sink?.push({
          data,
          key: chunk.type === 'key',
          frame: Math.round(chunk.timestamp / FRAME_US),
        });
      },
      error: (error) => { this.failure = error; },
    });
    this.encoder.configure({
      codec: CODEC, width: WIDTH, height: HEIGHT, bitrate, framerate: FPS,
      avc: { format: 'avc' }, latencyMode: 'quality',
    });

    // Where the camera is being eased toward, and where it is.
    this.aimAt = null;
  }

  // --- time ------------------------------------------------------------------------

  /** Render one frame of video time. Does not encode. */
  tick() {
    /*
     * A tab driven by a tool usually reports itself hidden, and the page pauses
     * the war for a hidden tab — rightly, for a viewer. Here the frames are the
     * point, so the pause is lifted every frame rather than once.
     */
    this.game.pausedByVisibility = false;
    if (this.aimAt) this.easeCamera();
    this.now += FRAME_MS;
    this.app.ticker.update(this.now);
  }

  /**
   * Render and encode one frame; with `thumb`, also keep a small copy of it.
   *
   * Both reads happen before the first `await`. A WebGL canvas without
   * `preserveDrawingBuffer` is only guaranteed to hold the frame until the task
   * that drew it ends.
   */
  async shoot(keyFrame, thumb = false) {
    this.tick();
    if (this.failure) throw this.failure;
    const frame = new VideoFrame(this.app.canvas, {
      timestamp: this.frame * FRAME_US, duration: FRAME_US,
    });
    const small = thumb
      ? createImageBitmap(this.app.canvas, { resizeWidth: 216, resizeHeight: 384 })
      : null;
    this.encoder.encode(frame, { keyFrame });
    frame.close();
    this.frame++;
    while (this.encoder.encodeQueueSize > 6) {
      await new Promise((resolve) => this.encoder.addEventListener('dequeue', resolve, { once: true }));
    }
    return small ? await small : null;
  }

  /**
   * Advance the war without drawing it, until `until()` is true.
   *
   * The page's own sim-only step (`__retroid.step`), which also runs the feed
   * and the march scheduler. Nothing that runs on frame time moves — cinematics
   * belong to rendered frames — so this is for getting units to a fight, not
   * for skipping through a set piece.
   * @returns seconds advanced
   */
  async fastForward(maxSeconds, until = () => false) {
    let spent = 0;
    while (spent < maxSeconds && !until()) {
      await this.handle.step(0.5);
      spent += 0.5;
    }
    return spent;
  }

  /** Render (without encoding) for a while, so views and particles settle. */
  roll(seconds) {
    for (let i = 0; i < Math.round(seconds * FPS); i++) this.tick();
  }

  // --- gifts ---------------------------------------------------------------------

  /** Land a gift through the real feed, exactly as TikTok would deliver it. */
  gift(name, { sender = 'YOUR NAME', count = 1 } = {}) {
    const def = GIFTS.find((gift) => gift.name.toLowerCase() === name.toLowerCase());
    if (!def) throw new Error(`no gift called ${name}`);
    this.game.liveFeed.accept({
      kind: 'gift', team: def.team ?? 0, giftName: def.name, coins: def.coins,
      count, sender, at: Date.now(),
    });
    return def;
  }

  // --- camera --------------------------------------------------------------------

  /**
   * Aim the full-frame camera. `snap` cuts; otherwise it eases, at `rate` per
   * second, which is the whole difference between a follow and a lock-on.
   */
  aim(gx, gy, { zoom = this.camera.targetZoom, elevation = 0, snap = false, rate = 3.2 } = {}) {
    if (snap || !this.aimAt) {
      this.camera.snapTo(gx, gy, zoom, elevation);
      this.aimAt = { gx, gy, elevation, x: gx, y: gy, e: elevation, rate };
    }
    Object.assign(this.aimAt, { gx, gy, elevation, rate });
    this.camera.setZoom(zoom);
  }

  /** Aim at an entity as it is drawn — aircraft included. */
  aimEntity(entity, options = {}) {
    this.aim(entity.centreX, entity.centreY, {
      ...options, elevation: (entity.groundElevation ?? 0) + (entity.z ?? 0),
    });
  }

  /** Let the game drive the camera (a blackout, the apocalypse). */
  release() { this.aimAt = null; }

  easeCamera() {
    const a = this.aimAt;
    const k = 1 - Math.exp(-a.rate / FPS);
    a.x += (a.gx - a.x) * k;
    a.y += (a.gy - a.y) * k;
    a.e += (a.elevation - a.e) * k;
    this.camera.cut(a.x, a.y, this.camera.targetZoom, a.e);
  }

  // --- takes -----------------------------------------------------------------------

  /**
   * Film until `trigger` fires, keeping `pre` seconds before it and `post` after.
   *
   * `direct(studio, frame)` runs before every frame — that is where the camera
   * is aimed. The window is cut on a keyframe, so a take always decodes on its
   * own. A take that never triggers is treated as triggering at `timeout`, and
   * says so.
   */
  async take({ id, direct = () => {}, trigger, pre = 2, post = 3, timeout = 40, keyEvery = 15, thumbs = 8 }) {
    const buffer = [];
    this.sink = buffer;
    const first = this.frame;
    const preFrames = Math.round(pre * FPS);
    const postFrames = Math.round(post * FPS);
    const limit = Math.round(timeout * FPS);
    const thumbnails = [];
    let fired = -1;
    let timedOut = false;

    for (let local = 0; ; local++) {
      direct(this, local);
      const bitmap = await this.shoot(local % keyEvery === 0, local % 3 === 0);
      if (bitmap) thumbnails.push({ local, bitmap });
      if (fired < 0) {
        if (trigger(this, local)) fired = local;
        else if (local >= limit) { fired = local; timedOut = true; }
      }
      if (fired >= 0 && local >= fired + postFrames) break;

      // Drop what can no longer be inside the window.
      if (fired < 0 && local % FPS === 0) {
        const keep = local - preFrames - keyEvery;
        while (buffer.length > 0 && buffer[0].frame - first < keep) buffer.shift();
        while (thumbnails.length > 0 && thumbnails[0].local < keep) thumbnails.shift().bitmap.close();
        while (buffer.length > 0 && !buffer[0].key) buffer.shift();
      }
    }
    await this.encoder.flush();
    this.sink = null;

    // The latest keyframe at or before the start of the window.
    const wanted = first + Math.max(0, fired - preFrames);
    let start = 0;
    for (let i = 0; i < buffer.length; i++) {
      if (buffer[i].key && buffer[i].frame <= wanted) start = i;
    }
    const kept = buffer.slice(start);
    for (let i = 1; i < kept.length; i++) {
      if (kept[i].frame !== kept[i - 1].frame + 1) throw new Error(`take ${id}: frames out of order`);
    }
    const startFrame = kept[0].frame;

    // A contact sheet across the kept window, for checking the take by eye.
    const shown = thumbnails.filter((t) => t.local + first >= startFrame);
    const step = Math.max(1, Math.floor(shown.length / thumbs));
    const picks = shown.filter((_, i) => i % step === 0).slice(0, thumbs);
    const sheet = new OffscreenCanvas(216 * picks.length, 384 + 22);
    const g = sheet.getContext('2d');
    g.fillStyle = '#000';
    g.fillRect(0, 0, sheet.width, sheet.height);
    g.font = 'bold 16px monospace';
    picks.forEach((pick, i) => {
      g.drawImage(pick.bitmap, i * 216, 22);
      const t = (pick.local + first - startFrame) / FPS;
      const marked = Math.abs(pick.local - fired) < 3;
      g.fillStyle = marked ? '#ff5' : '#ccc';
      g.fillText(`${t.toFixed(1)}s${marked ? ' *' : ''}`, i * 216 + 6, 16);
    });
    for (const t of thumbnails) t.bitmap.close();

    const bytes = kept.reduce((sum, c) => sum + c.data.length, 0);
    const blob = new Uint8Array(bytes);
    const frames = [];
    let at = 0;
    for (const chunk of kept) {
      blob.set(chunk.data, at);
      frames.push([at, chunk.data.length, chunk.key ? 1 : 0]);
      at += chunk.data.length;
    }
    const meta = {
      id, fps: FPS, width: WIDTH, height: HEIGHT, codec: CODEC,
      description: base64(this.description),
      trigger: first + fired - startFrame,
      timedOut,
      seconds: kept.length / FPS,
      frames,
    };
    await put(`takes/${id}.bin`, blob);
    await put(`takes/${id}.json`, JSON.stringify(meta));
    await put(`takes/${id}.png`, await sheet.convertToBlob({ type: 'image/png' }));
    return { id, seconds: meta.seconds, trigger: meta.trigger / FPS, timedOut, mb: +(bytes / 1e6).toFixed(1) };
  }

  // --- the battlefield ---------------------------------------------------------------

  units(team) { return this.world.unitsOf(team).filter((u) => u.alive); }

  /** Distance to the nearest living enemy unit or structure. */
  nearestEnemy(entity) {
    let best = null;
    let bestD = Infinity;
    const enemy = this.world.enemyTeam(entity.team);
    for (const other of this.world.allEntities()) {
      if (!other.alive || other.team !== enemy) continue;
      const d = Math.hypot(other.centreX - entity.centreX, other.centreY - entity.centreY);
      if (d < bestD) { bestD = d; best = other; }
    }
    return { entity: best, distance: bestD };
  }

  /** The unit of `defId` on `team` that is closest to the enemy's base. */
  leader(team, defId, filter = () => true) {
    const home = this.world.homePosition(this.world.enemyTeam(team));
    let best = null;
    let bestD = Infinity;
    for (const unit of this.units(team)) {
      if (unit.def.id !== defId || !filter(unit)) continue;
      const d = Math.hypot(unit.centreX - home.gx, unit.centreY - home.gy);
      if (d < bestD) { bestD = d; best = unit; }
    }
    return best;
  }
}
