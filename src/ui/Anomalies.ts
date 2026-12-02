/**
 * Things grow out of the dead land.
 *
 * The aftermath's job is to keep giving. Twelve seconds of a static wasteland
 * with ash falling on it is a beautiful still image and a bad thirty-second set
 * piece, so from T+18 onward the map keeps producing something new to look at:
 * spires pushing up out of the glass, tears in the air, geysers, tiles that
 * corrupt like bad memory, plants that fork wrong, rubble that stopped obeying
 * gravity, and a light under the epicentre that never explains itself.
 *
 * ## All of it is a lie and none of it does anything
 *
 * Every anomaly is a display object with a position and a frame index. Not in
 * `units`, not in `structures`, not in the spatial hash, not on the nav grid, no
 * health, no hitbox — the same structural argument `Monuments` and `SetPiece`
 * make, for the same reason. There is nothing here for the simulation to reach,
 * so there is no way for the apocalypse's decoration to become one of its
 * mechanics.
 *
 * ## Cyan is the point
 *
 * `Apocalypse.anomaly` is the only cold colour left on the board once the wave
 * has passed. Everything else is fire, ash, glass and dead brown. Reserving one
 * hue for the things that should not be there is what makes them read as wrong
 * rather than as more scenery — so it appears here and in no other file.
 *
 * ## Staggered, capped, and slow
 *
 * No two kinds emerge in the same second, so the audience keeps noticing new
 * things instead of being handed all of it at once. Everything is capped
 * globally, corrupted tiles hardest: a dozen tiles glitching is deeply
 * unsettling and a hundred is a rendering fault. They also update on a slow
 * timer rather than per frame, because a glitch that flickers at sixty hertz is
 * both illegible and a photosensitivity hazard — nothing here is permitted to
 * change faster than about four times a second.
 */
import { Container, Sprite } from 'pixi.js';
import { Apocalypse } from '../render/Palette';
import { GROWTH_STAGES, type ApocalypseSprites } from '../render/ApocalypseSprites';
import { RNG } from '../core/RNG';
import { gridToScreen } from '../iso/Iso';
import { HALF_H, Layer, TILE_W } from '../core/Config';
import { depthKey } from '../iso/Iso';
import type { GameMap } from '../map/GameMap';
import { CHUNKY_FPS } from '../render/sprites/apocalypse';

/** Seconds after the wave at which each kind starts appearing. */
const EMERGE = {
  spire: 0,
  rift: 1.4,
  geyser: 2.6,
  corrupt: 3.8,
  growth: 5,
  drift: 6.2,
  echo: 7.6,
  core: 0.2,
  /**
   * The dead get up as the survey starts, not at the end of it.
   *
   * They were emerging at 8.5 seconds into the anomaly phase and trickling in
   * over six more, which put the last of them on screen about two seconds before
   * the result card. The camera flies over the wasteland for the best part of a
   * minute; the walking has to have started before it does.
   */
  walkers: 2,
} as const;

/** Global caps. The corrupted tiles are the one that actually matters. */
const CAP = {
  spire: 9,
  rift: 7,
  geyser: 6,
  corrupt: 12,
  growth: 26,
  drift: 14,
  /**
   * How many of the dead get back up.
   *
   * Two dozen was the wrong number, and the arithmetic says why: the survey
   * camera comes down to about a quarter of the board, so it sees roughly a
   * sixteenth of the map at a time. Twenty-four walkers spread over the whole
   * grid put *one and a half* of them in frame, which is not a wasteland with
   * things moving in it — it is an empty shot with an occasional accident.
   *
   * Sixty puts three or four in view at any moment, and because they rise at
   * the nuclear shadows they arrive in the clumps the armies died in rather
   * than scattered evenly. Still nowhere near a horde: a horde reads as a
   * mechanic, and the audience starts asking who is fighting them.
   */
  walkers: 60,
} as const;

/**
 * Slowest the corrupted tiles are allowed to change, in seconds.
 *
 * Four hertz. Fast enough to read as a fault in the world, slow enough that it
 * is not a strobe — and this is the only effect in the sequence that repeats,
 * so it is the only one where that distinction has to be enforced rather than
 * merely observed.
 */
const CORRUPT_PERIOD = 0.25;

/** How much larger than life the dead are drawn. See `raiseDead`. */
const WALKER_SCALE = 1.5;

interface Growing {
  view: Sprite;
  /** Textures to walk through as it emerges. */
  frames: import('pixi.js').Texture[];
  /** Seconds after the anomaly phase began that this one started. */
  at: number;
  /** Seconds it takes to finish emerging. */
  span: number;
}

interface Cycling {
  view: Sprite;
  frames: import('pixi.js').Texture[];
  at: number;
  /** Seconds per full cycle. */
  period: number;
  /** Whether it plays once and stops, or loops forever. */
  loop: boolean;
}

/** One of the dead, and everything it is allowed to have. */
interface Walker {
  view: Sprite;
  variant: number;
  /** Grid position. Not a tile — they walk between them. */
  x: number;
  y: number;
  heading: number;
  speed: number;
  /** Seconds into the anomaly phase at which this one gets up. */
  at: number;
  wobble: number;
  elevation: number;
}

interface Corrupted {
  view: Sprite;
  baseX: number;
  baseY: number;
}

export class Anomalies {
  /** Ground-plane anomalies: spires, geysers, flora, corrupted tiles. */
  readonly groundLayer = new Container();
  /** Anomalies that stand up off the ground: rifts, drifting rubble, echoes. */
  readonly airLayer = new Container();

  private readonly growing: Growing[] = [];
  private readonly cycling: Cycling[] = [];
  private readonly corrupted: Corrupted[] = [];
  private readonly flickering: { view: Sprite; frames: import('pixi.js').Texture[]; seed: number }[] = [];
  private readonly drifting: { view: Sprite; baseY: number; phase: number }[] = [];
  private readonly walkers: Walker[] = [];
  private core: Sprite | null = null;
  /** The core's resting size, so its pulse has something to return to. */
  private coreScale = 1;
  /** Tiles across, for keeping the dead on the board. */
  private mapSize = 96;

  private seeded = false;
  private clock = 0;
  private corruptClock = 0;

  constructor(private readonly sprites: ApocalypseSprites) {
    this.groundLayer.eventMode = 'none';
    this.airLayer.eventMode = 'none';
  }

  /**
   * Place everything, once.
   *
   * Seeded from the match seed and the epicentre, so four pages watching the
   * same war grow the same spires in the same places. Nothing about the
   * anomalies crosses the wire — they are reconstructed identically instead,
   * which is the same trade the ground wear makes.
   */
  seed(map: GameMap, gx: number, gy: number, extent: number, matchSeed: number): void {
    if (this.seeded) return;
    this.seeded = true;
    this.mapSize = map.size;
    const rng = new RNG(matchSeed ^ 0xa11c0de);

    const place = (
      layer: Container, texture: import('pixi.js').Texture,
      x: number, y: number, lift = 0,
    ): Sprite => {
      const sprite = new Sprite(texture);
      sprite.anchor.set(0.5, 1);
      const at = gridToScreen(x, y, map.elevationAt(Math.floor(x), Math.floor(y)));
      sprite.position.set(Math.round(at.x), Math.round(at.y + HALF_H - lift));
      sprite.zIndex = depthKey(x, y, Layer.Entity, 0);
      layer.addChild(sprite);
      return sprite;
    };

    // 1. GLASS SPIRES, out of ground zero, tallest at the exact centre.
    for (let i = 0; i < CAP.spire; i++) {
      const r = i === 0 ? 0 : rng.range(1, extent * 0.09);
      const a = rng.range(0, Math.PI * 2);
      const x = gx + Math.cos(a) * r;
      const y = gy + Math.sin(a) * r;
      if (!map.inBounds(Math.floor(x), Math.floor(y))) continue;
      const view = place(this.groundLayer, this.sprites.spire[0], x, y);
      view.scale.set(i === 0 ? 1.6 : rng.range(0.7, 1.15));
      this.growing.push({
        view, frames: this.sprites.spire, at: EMERGE.spire + i * 0.12, span: 2,
      });
    }

    // 2. THE CORE. The epicentre breathing, and still breathing when the next
    //    match starts. One sprite, one slow sine, no explanation.
    const centre = gridToScreen(gx, gy, map.elevationAt(Math.floor(gx), Math.floor(gy)));
    const core = new Sprite(this.sprites.fireball[0]);
    core.anchor.set(0.5, 0.5);
    core.position.set(Math.round(centre.x), Math.round(centre.y));
    core.tint = Apocalypse.anomaly;
    core.alpha = 0;
    this.coreScale = extent * 0.06 * TILE_W / 96;
    core.scale.set(this.coreScale);
    this.groundLayer.addChildAt(core, 0);
    this.core = core;

    // 3. RIFT TEARS: thin vertical scars, anywhere, flickering irregularly.
    for (let i = 0; i < CAP.rift; i++) {
      const x = gx + rng.range(-extent * 0.6, extent * 0.6);
      const y = gy + rng.range(-extent * 0.6, extent * 0.6);
      if (!map.inBounds(Math.floor(x), Math.floor(y))) continue;
      const view = place(this.airLayer, this.sprites.rift[0], x, y, 18);
      view.alpha = 0;
      this.flickering.push({ view, frames: this.sprites.rift, seed: rng.int(0, 999) });
    }

    // 4. ASH GEYSERS, in the slag band, on a slow repeating cycle.
    for (let i = 0; i < CAP.geyser; i++) {
      const r = rng.range(extent * 0.1, extent * 0.2);
      const a = rng.range(0, Math.PI * 2);
      const x = gx + Math.cos(a) * r;
      const y = gy + Math.sin(a) * r;
      if (!map.inBounds(Math.floor(x), Math.floor(y))) continue;
      const view = place(this.groundLayer, this.sprites.geyser[0], x, y);
      view.alpha = 0;
      this.cycling.push({
        view, frames: this.sprites.geyser,
        at: EMERGE.geyser + rng.range(0, 3), period: rng.range(3.4, 5.2), loop: true,
      });
    }

    // 5. CORRUPTED TILES. A dozen, not a hundred — see the header.
    for (let i = 0; i < CAP.corrupt; i++) {
      const x = Math.floor(gx + rng.range(-extent * 0.7, extent * 0.7));
      const y = Math.floor(gy + rng.range(-extent * 0.7, extent * 0.7));
      if (!map.inBounds(x, y)) continue;
      const at = gridToScreen(x, y, map.elevationAt(x, y));
      const view = new Sprite(this.sprites.tumble[i % this.sprites.tumble.length]);
      view.anchor.set(0.5, 0.5);
      view.width = TILE_W;
      view.height = TILE_W / 2;
      view.alpha = 0;
      view.position.set(Math.round(at.x), Math.round(at.y));
      this.groundLayer.addChild(view);
      this.corrupted.push({ view, baseX: at.x, baseY: at.y });
    }

    // 6. MUTANT GROWTH, out through the scorch and blight bands.
    for (let i = 0; i < CAP.growth; i++) {
      const r = rng.range(extent * 0.42, extent * 0.95);
      const a = rng.range(0, Math.PI * 2);
      const x = gx + Math.cos(a) * r;
      const y = gy + Math.sin(a) * r;
      if (!map.inBounds(Math.floor(x), Math.floor(y))) continue;
      const frames = this.sprites.growthFor(i);
      const view = place(this.groundLayer, frames[0], x, y);
      view.alpha = 0;
      this.growing.push({
        view, frames, at: EMERGE.growth + rng.range(0, 3.5), span: 1.6,
      });
    }

    // 7. DRIFT: rubble that lifted off near ground zero and hangs there.
    for (let i = 0; i < CAP.drift; i++) {
      const r = rng.range(1, extent * 0.16);
      const a = rng.range(0, Math.PI * 2);
      const x = gx + Math.cos(a) * r;
      const y = gy + Math.sin(a) * r;
      if (!map.inBounds(Math.floor(x), Math.floor(y))) continue;
      const view = place(this.airLayer, this.sprites.drift[i % this.sprites.drift.length],
        x, y, rng.range(6, 26));
      view.alpha = 0;
      this.drifting.push({ view, baseY: view.position.y, phase: rng.range(0, Math.PI * 2) });
    }
  }

  /**
   * Stand some of the dead back up, where they fell.
   *
   * Called once, with the roster captured at the flash — the same list the
   * debris is thrown from, and the same list the nuclear shadows were burned
   * from. That is the whole idea: a figure gets up *at a silhouette*, on the
   * spot where something was standing when the sky went white, and walks away
   * from its own outline.
   *
   * ## These are not units and structurally cannot become units
   *
   * Not in `units`, not in the spatial hash, not on the nav grid, no health, no
   * weapon, no hitbox — the same argument `Monuments` and `SetPiece` make, and
   * here it is load-bearing rather than tidy. The world-destruction event
   * asserts that **nothing is alive on the map** when it finishes, and that
   * assertion is the entire basis for the tier ending a match with no winner. A
   * zombie that counted as a living unit would falsify it and hand the match
   * straight back to the victory check.
   *
   * So they walk and they do not exist. Nothing can shoot them, they cannot
   * shoot anything, and the next match starts on schedule regardless.
   */
  raiseDead(spots: readonly { x: number; y: number }[], map: GameMap, matchSeed: number): void {
    if (this.walkers.length > 0 || spots.length === 0) return;
    const rng = new RNG(matchSeed ^ 0x2ead17e);

    /*
     * Spread across the roster rather than taken from the front of it.
     *
     * The roster is sorted by distance from the epicentre, so the first two
     * dozen entries are all inside ground zero — every walker would rise in the
     * same small circle of black glass. Striding it puts them across the whole
     * map, which is also where the shadows are.
     */
    const wanted = Math.min(CAP.walkers, spots.length);
    const stride = Math.max(1, Math.floor(spots.length / wanted));
    for (let i = 0; i < wanted; i++) {
      const spot = spots[Math.min(spots.length - 1, i * stride)];
      const view = new Sprite(this.sprites.zombieFrame(i, 0));
      // Anchored at the feet, like every other standing thing in this game.
      view.anchor.set(0.5, 1);
      /*
       * Drawn larger than the men they used to be.
       *
       * Not a stylistic flourish — a legibility one. At the survey's framing a
       * 20-pixel figure lands at about thirteen screen pixels on a 1080-wide
       * broadcast, and at TikTok's bitrate that is a smudge. Half again makes
       * the shamble readable, and something that came back wrong being bigger
       * than it was is the right kind of wrong.
       */
      view.scale.set(WALKER_SCALE);
      view.alpha = 0;
      this.airLayer.addChild(view);
      this.walkers.push({
        view,
        variant: i % 3,
        x: spot.x,
        y: spot.y,
        // Away from the epicentre, mostly. They are leaving.
        heading: rng.range(0, Math.PI * 2),
        // Slow, and *uneven* — a constant speed reads as a patrol.
        speed: rng.range(0.35, 0.8),
        // Tight stagger: they should all be up while the camera is still
        // crossing the map, not still arriving as the result card lands.
        at: EMERGE.walkers + rng.range(0, 3.5),
        wobble: rng.range(0, Math.PI * 2),
        elevation: map.elevationAt(Math.floor(spot.x), Math.floor(spot.y)),
      });
    }
  }

  /**
   * @param since seconds since the anomaly phase began. Negative before it does,
   *   which is what keeps everything hidden until its moment.
   */
  update(since: number, dt: number): void {
    if (!this.seeded) return;
    this.clock = since;
    const frame = Math.floor(since * CHUNKY_FPS);

    for (const item of this.growing) {
      const into = (since - item.at) / item.span;
      if (into <= 0) { item.view.alpha = 0; continue; }
      item.view.alpha = Math.min(1, into * 3);
      const stage = Math.min(item.frames.length - 1,
        Math.floor(Math.min(1, into) * (GROWTH_STAGES - 1) + 0.001));
      item.view.texture = item.frames[stage];
    }

    for (const item of this.cycling) {
      const into = since - item.at;
      if (into <= 0) { item.view.alpha = 0; continue; }
      const phase = (into % item.period) / item.period;
      if (!item.loop && into > item.period) { item.view.alpha = 0; continue; }
      // Erupts across the first two thirds of the cycle and is gone for the rest,
      // so a field of geysers never all fire together.
      const active = phase < 0.66;
      item.view.alpha = active ? 1 : 0;
      if (active) {
        item.view.texture = item.frames[
          Math.min(item.frames.length - 1, Math.floor((phase / 0.66) * item.frames.length))
        ];
      }
    }

    /*
     * The tears flicker on an irregular cycle rather than a periodic one.
     *
     * Two sines at incommensurate rates, per tear, offset by its own seed. A
     * regular blink reads as a marker or a UI element; something appearing at
     * intervals that never quite repeat reads as unstable, which is the whole
     * point of it.
     */
    for (const item of this.flickering) {
      const into = since - EMERGE.rift;
      if (into <= 0) { item.view.alpha = 0; continue; }
      const t = into + item.seed;
      const open = Math.sin(t * 1.7) * 0.6 + Math.sin(t * 0.41 + item.seed) * 0.5;
      item.view.alpha = open > 0.55 ? Math.min(1, (open - 0.55) * 4) : 0;
      if (item.view.alpha > 0) {
        item.view.texture = item.frames[(frame + item.seed) % item.frames.length];
      }
    }

    /*
     * Corrupted tiles, on their own 4 Hz clock.
     *
     * Driven by an accumulator rather than by the sequence clock so the rate is
     * the same on a page running at 30 fps and one at 144, and so it cannot be
     * accelerated by anything — including the operator's speed switch, which
     * must never be able to turn a deliberate 4 Hz glitch into a strobe.
     */
    this.corruptClock += dt;
    if (this.corruptClock >= CORRUPT_PERIOD) {
      this.corruptClock = 0;
      const on = since > EMERGE.corrupt;
      for (let i = 0; i < this.corrupted.length; i++) {
        const item = this.corrupted[i];
        if (!on) { item.view.alpha = 0; continue; }
        // Most of the time the tile is fine. The fault is intermittent.
        const glitching = ((frame * 7 + i * 13) % 11) < 3;
        item.view.alpha = glitching ? 0.75 : 0;
        // Offset by a few whole pixels, never a fraction: this is a tile that
        // has been shifted in memory, not one that is sliding.
        item.view.position.set(
          Math.round(item.baseX + ((i * 5 + frame) % 7) - 3),
          Math.round(item.baseY + ((i * 3 + frame) % 5) - 2),
        );
        item.view.tint = glitching && (frame + i) % 3 === 0 ? Apocalypse.anomaly : 0xffffff;
      }
    }

    for (const item of this.drifting) {
      const into = since - EMERGE.drift;
      if (into <= 0) { item.view.alpha = 0; continue; }
      item.view.alpha = Math.min(1, into * 0.8);
      // Gravity broke here: they rise a little and hang, bobbing on a slow sine.
      const lift = Math.min(10, into * 3) + Math.sin(into * 0.7 + item.phase) * 2;
      item.view.position.y = Math.round(item.baseY - lift);
      item.view.texture = this.sprites.drift[
        (frame + Math.round(item.phase * 3)) % this.sprites.drift.length
      ];
    }

    /*
     * The dead, walking.
     *
     * The only thing in the wasteland with a position that changes, which is
     * exactly why it works: everything else is a still image with a flicker on
     * it, so movement at this point in the sequence is genuinely unsettling.
     *
     * Stepped on real time rather than derived from the clock, because they
     * accumulate a path — and unlike the rest of the sequence a tile of drift
     * between two views is invisible. Same trade the ground wear makes.
     */
    for (const walker of this.walkers) {
      const into = since - walker.at;
      if (into <= 0) { walker.view.alpha = 0; continue; }

      // Up out of the ground over a second and a half, rather than appearing.
      const risen = Math.min(1, into / 1.5);
      walker.view.alpha = risen * 0.9;

      // A slow wander with no destination. The heading drifts rather than being
      // re-picked, so they curve instead of turning corners.
      walker.heading += Math.sin(into * 0.3 + walker.wobble) * dt * 0.4;
      walker.x += Math.cos(walker.heading) * walker.speed * dt;
      walker.y += Math.sin(walker.heading) * walker.speed * dt;
      // Turned back at the edge of the world rather than clamped, so nobody
      // ends up pressed against the map boundary for twenty seconds.
      const edge = 2;
      if (walker.x < edge || walker.x > this.mapSize - edge
        || walker.y < edge || walker.y > this.mapSize - edge) {
        walker.heading += Math.PI;
        walker.x = Math.max(edge, Math.min(this.mapSize - edge, walker.x));
        walker.y = Math.max(edge, Math.min(this.mapSize - edge, walker.y));
      }

      const at = gridToScreen(walker.x, walker.y, walker.elevation);
      // Whole pixels. A figure this small sliding on fractions is a blurred
      // figure, and the shamble is carried by the frames rather than the motion.
      walker.view.position.set(
        Math.round(at.x),
        Math.round(at.y + HALF_H - risen * 2),
      );
      walker.view.zIndex = depthKey(walker.x, walker.y, Layer.Entity, 0);
      // Facing: the sprite is drawn walking one way, so it is flipped for the
      // other half of the compass rather than redrawn.
      walker.view.scale.x = Math.cos(walker.heading) < 0 ? -WALKER_SCALE : WALKER_SCALE;
      walker.view.texture = this.sprites.zombieFrame(walker.variant, frame);
    }

    if (this.core) {
      const into = since - EMERGE.core;
      // Slow, steady, and never resolving into anything. Still going when the
      // next world loads.
      this.core.alpha = into <= 0 ? 0
        : 0.1 + 0.12 * (0.5 + 0.5 * Math.sin(into * 0.9));
      /*
       * Breathing, slowly.
       *
       * This line used to read `scale.x * 0.999 + 0.001 * scale.x`, which is
       * `scale.x` — a no-op dressed up as an easing. The core's pulse was
       * carried entirely by its alpha, and the thing under the glass never
       * changed size at all.
       */
      this.core.scale.set(this.coreScale * (1 + 0.06 * Math.sin(into * 0.9)));
    }
  }

  /** Seconds of anomaly the audience has seen, for the readout. */
  get elapsed(): number { return this.clock; }

  clear(): void {
    for (const layer of [this.groundLayer, this.airLayer]) {
      layer.removeChildren().forEach((child) => child.destroy());
    }
    this.growing.length = 0;
    this.cycling.length = 0;
    this.corrupted.length = 0;
    this.flickering.length = 0;
    this.drifting.length = 0;
    this.walkers.length = 0;
    this.core = null;
    this.seeded = false;
  }
}
