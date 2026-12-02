/**
 * The apocalypse, in world space.
 *
 * Everything that happens on the map rather than on the screen: the warhead and
 * its contrail, the fireball, the shockwave ring, the mushroom cloud, the
 * launched debris, the shadows, the fires and the anomalies. The screen-space
 * half — the alert card, the white-out, the fallout haze, the NO RESULT card —
 * is `WorldEndOverlay`.
 *
 * Split that way for the same reason the eclipse and the strike reticle are in
 * world space: the broadcast renders the world twice into two bands, and
 * anything drawn in screen coordinates would land on different tiles in each
 * half. A mushroom cloud in the wrong place on one side of a split screen is
 * worse than no mushroom cloud.
 *
 * ## Everything here is a function of the run's clock
 *
 * Not one frame of this is stepped or accumulated. Given the same `elapsed`,
 * this draws the same picture — which is what lets four pages on four machines
 * watch the same apocalypse from one float on the wire. The only exceptions are
 * the two that genuinely cannot be pure, and both are marked: the debris roster,
 * captured once at the flash, and the particle system's fires, which are already
 * best-effort everywhere else in the project.
 *
 * ## Reduced motion
 *
 * Checked once, at construction, and it changes four things: the white-out
 * becomes a desaturation with a contained bloom, the shockwave holds as a single
 * expanding outline instead of a filled front, the mushroom keeps its rise but
 * loses the cap-roll animation, and the camera holds still instead of drifting.
 * The sequence still happens and still ends the world; it simply stops moving so
 * much. Someone who needs this setting should be able to watch the most
 * expensive event in the game, not be handed a black screen with a card on it.
 */
import { Container, Graphics, Sprite } from 'pixi.js';
import { HALF_H, TILE_H, TILE_W } from '../core/Config';
import { gridToScreen } from '../iso/Iso';
import { RNG } from '../core/RNG';
import { Apocalypse } from '../render/Palette';
import { ApocalypseSprites, CAP_W, STEM_H } from '../render/ApocalypseSprites';
import { CHUNKY_FPS } from '../render/sprites/apocalypse';
import {
  AFTERMATH_AT, ANOMALIES_AT, DESCENT_AT, FLASH_AT, MUSHROOM_AT, SURVEY_AT,
  WAVE_AT, type WorldEndRun,
} from '../systems/WorldEnd';
import { isAircraft, isInfantry, isVehicle } from '../data/types';
import type { World } from '../systems/World';
import { Anomalies } from './Anomalies';
import { NuclearShadows } from './NuclearShadows';

/** How wide the cap gets, in tiles. */
const CAP_TILES = 19;
/** How tall the whole cloud stands, in world pixels. */
const CLOUD_HEIGHT = 960;
/** Seconds the ember cracks at ground zero take to go from orange to black. */
const EMBER_COOLING = 20;
/** Debris chunks in the pool. Capped: the wave crosses thousands of bodies. */
const DEBRIS_POOL = 160;

/**
 * Inside this share of the map's extent, nothing is launched.
 *
 * Vaporised outright, with no tumbling body and no arc. It is the correct
 * physics and it is also the readable choice: debris thrown from the exact
 * centre would fly straight through the fireball, and the audience would see
 * chunks of tank surviving the middle of a nuclear detonation.
 */
const VAPOUR_SHARE = 0.11;

/** One thing that was standing when the flash went off. */
interface Casualty {
  x: number;
  y: number;
  z: number;
  d: number;
  /** Bigger things throw more, and more of it. */
  chunks: number;
  launched: boolean;
}

interface Chunk {
  view: Sprite;
  live: boolean;
  age: number;
  life: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  spin: number;
}

function reducedMotion(): boolean {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export class WorldEndView {
  /** Flat on the ground: the ring, the shadows, the ember glow, ground anomalies. */
  readonly groundLayer = new Container();
  /** Above everything: the warhead, the cloud, the debris, air anomalies. */
  readonly skyLayer = new Container();

  private sprites: ApocalypseSprites | null = null;
  private shadows: NuclearShadows | null = null;
  private anomalies: Anomalies | null = null;

  private readonly ring = new Graphics();
  private readonly embers = new Graphics();
  /** The cloud's shadow, on the ground it left. See {@link drawCloud}. */
  private readonly cloudShade = new Graphics();
  private readonly warhead = new Sprite();
  private readonly contrail = new Container();
  private readonly fireball = new Sprite();
  private readonly stem = new Sprite();
  private readonly cap = new Sprite();
  private readonly wilson = new Sprite();
  private readonly skirt = new Sprite();

  private readonly chunks: Chunk[] = [];
  private roster: Casualty[] = [];
  private rng = new RNG(1);

  /** Set once, at the flash. Everything after that is derived from it. */
  private centre = { x: 0, y: 0 };
  private extent = 1;
  /** Tiles across, for scaling the cloud to the board it is standing on. */
  private mapSize = 96;
  private runId = 0;
  private lastContrailAt = -1;
  private nextFireAt = 0;
  private readonly gentle = reducedMotion();

  constructor() {
    for (const layer of [this.groundLayer, this.skyLayer]) {
      layer.eventMode = 'none';
      layer.visible = false;
    }
    this.groundLayer.addChild(this.cloudShade, this.embers, this.ring);
    /*
     * Back to front, and the order is the whole point.
     *
     * The fireball is a ball of fire sitting *on the ground* at the epicentre.
     * The cloud rises out of it. Adding the fireball last put it in front of the
     * cap, so for the four seconds they overlap the ground explosion punched a
     * bright hole through the middle of the mushroom — which is exactly
     * backwards, and it read as the cloud being behind a fire rather than
     * growing out of one.
     *
     * Fireball first, then the ground skirt, then the column, then the cap and
     * its condensation ring on top of everything.
     */
    for (const part of [this.fireball, this.skirt, this.stem, this.cap, this.wilson]) {
      part.anchor.set(0.5, 0.5);
      part.visible = false;
      this.skyLayer.addChild(part);
    }
    this.stem.anchor.set(0.5, 1);
    this.skirt.anchor.set(0.5, 0.5);
    this.warhead.anchor.set(0.5, 0.5);
    this.warhead.visible = false;
    this.skyLayer.addChild(this.contrail, this.warhead);
  }

  /**
   * Draw one frame of the end of the world.
   *
   * @param run null when nothing is ending, which hides everything and is the
   *   only way anything here is ever switched off.
   * @param dt real seconds, for the two effects that are allowed an accumulator.
   */
  update(run: WorldEndRun | null, dt: number, world: World): void {
    if (!run) {
      this.groundLayer.visible = false;
      this.skyLayer.visible = false;
      return;
    }
    if (run.id !== this.runId) this.begin(run, world);
    this.groundLayer.visible = true;
    this.skyLayer.visible = true;

    const t = run.elapsed;
    this.drawDescent(run, t);
    this.drawFireball(t);
    this.drawRing(run, t);
    this.drawCloud(run, t);
    this.drawEmbers(run, t);
    this.launchDebris(run, t);
    this.stepDebris(dt);
    this.burnTheWorld(run, t, dt, world);
    this.anomalies?.update(t - ANOMALIES_AT, dt);
  }

  private begin(run: WorldEndRun, world: World): void {
    this.runId = run.id;
    this.rng = new RNG(run.id * 7919 + world.seed);
    this.sprites = ApocalypseSprites.bake(world.seed);
    this.centre = gridToScreen(run.gx, run.gy,
      world.map.elevationAt(Math.floor(run.gx), Math.floor(run.gy)));
    this.extent = run.fullRadius;
    this.mapSize = world.map.size;
    this.lastContrailAt = -1;
    this.nextFireAt = AFTERMATH_AT;

    this.shadows = new NuclearShadows(this.sprites);
    this.groundLayer.addChildAt(this.shadows.container, 0);
    this.anomalies = new Anomalies(this.sprites);
    this.groundLayer.addChild(this.anomalies.groundLayer);
    this.skyLayer.addChild(this.anomalies.airLayer);
    this.anomalies.seed(world.map, run.gx, run.gy, run.fullRadius, world.seed);

    this.warhead.texture = this.sprites.warhead[0];
    this.fireball.texture = this.sprites.fireball[0];
    this.stem.texture = this.sprites.stem[0];
    this.cap.texture = this.sprites.cap[0];
    this.wilson.texture = this.sprites.wilson;
    this.skirt.texture = this.sprites.skirt;

    for (let i = 0; i < DEBRIS_POOL; i++) {
      const view = new Sprite(this.sprites.tumble[0]);
      view.anchor.set(0.5, 0.5);
      view.visible = false;
      this.skyLayer.addChild(view);
      this.chunks.push({
        view, live: false, age: 0, life: 0,
        x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, spin: 0,
      });
    }
  }

  // --- The descent -----------------------------------------------------------

  private drawDescent(run: WorldEndRun, t: number): void {
    const falling = t >= DESCENT_AT && t < FLASH_AT;
    this.warhead.visible = falling;
    this.contrail.visible = t >= DESCENT_AT && t < WAVE_AT + 2;
    if (!falling) {
      if (t >= FLASH_AT) this.contrail.alpha = Math.max(0, 1 - (t - FLASH_AT) * 0.6);
      return;
    }

    const sprites = this.sprites;
    if (!sprites) return;

    /*
     * Down from the top of the frame to the ground, growing as it comes.
     *
     * The height is in world pixels rather than in tiles of elevation, because
     * the object is above the map rather than on it — and it starts far enough
     * up that at the framing the camera has taken, it enters from off-screen
     * rather than materialising in shot.
     */
    const from = -2600;
    this.warhead.position.set(
      Math.round(this.centre.x),
      Math.round(this.centre.y + from * (1 - run.fall)),
    );
    // 1x at the top, 3x on contact: the object gets closer, and at this camera
    // distance nothing else would read as approaching.
    this.warhead.scale.set(1 + run.fall * run.fall * 2);
    this.warhead.texture = sprites.warhead[
      Math.floor(t * CHUNKY_FPS * 0.75) % sprites.warhead.length
    ];

    /*
     * The contrail: dropped as discrete segments, never redrawn.
     *
     * A trail rebuilt every frame shimmers, because each segment's dither
     * pattern is recomputed against a position that moved by a fraction of a
     * pixel. Laying a segment down and leaving it alone is both cheaper and the
     * only way it holds still.
     */
    const every = 0.09;
    if (t - this.lastContrailAt >= every) {
      this.lastContrailAt = t;
      const puff = new Sprite(sprites.contrail[0]);
      puff.anchor.set(0.5, 0.5);
      puff.position.copyFrom(this.warhead.position);
      puff.scale.set(2 + run.fall * 3);
      this.contrail.addChild(puff);
      if (this.contrail.children.length > 120) {
        this.contrail.removeChildAt(0).destroy();
      }
    }
    // Each segment disperses on its own age, oldest at the front of the list.
    const stages = sprites.contrail.length;
    for (let i = 0; i < this.contrail.children.length; i++) {
      const puff = this.contrail.children[i] as Sprite;
      const age = 1 - i / this.contrail.children.length;
      puff.texture = sprites.contrail[Math.min(stages - 1, Math.floor(age * stages))];
      puff.alpha = 0.85 * (1 - age * 0.8);
    }
  }

  // --- The fireball ----------------------------------------------------------

  private drawFireball(t: number): void {
    const sprites = this.sprites;
    if (!sprites) return;
    const into = t - WAVE_AT;
    if (into < -0.5 || into > 5) { this.fireball.visible = false; return; }

    this.fireball.visible = true;
    this.fireball.position.set(Math.round(this.centre.x), Math.round(this.centre.y - 40));
    /*
     * Expanding in chunky steps rather than smoothly.
     *
     * Quantised to the 12 fps cadence, so the ball grows in visible jumps the
     * way a hand-animated one would. A smoothly scaling sprite is the single
     * clearest tell that an effect came from a different engine.
     */
    const step = Math.floor(Math.max(0, into) * CHUNKY_FPS) / CHUNKY_FPS;
    const grow = Math.min(1, step / 1.6);
    const tiles = 3 + grow * 13;
    this.fireball.scale.set((tiles * TILE_W) / 96);
    this.fireball.alpha = into < 2.5 ? 1 : Math.max(0, 1 - (into - 2.5) / 2.5);
    this.fireball.texture = sprites.fireball[
      Math.floor(t * CHUNKY_FPS) % sprites.fireball.length
    ];
  }

  // --- The shockwave ---------------------------------------------------------

  /**
   * A hard ring with a compressed leading edge, racing out to the map's corners.
   *
   * Drawn as geometry rather than as a sprite for one reason: it grows to the
   * size of the world. A texture large enough to hold it at full extent on a
   * 224-tile map would be some 14,000 pixels across.
   *
   * It keeps the art direction anyway. There is no gradient in it — the trailing
   * edge is a fixed run of concentric strokes at stepped alphas, which is what a
   * dithered falloff looks like once the bands are wider than a pixel, and the
   * leading edge is a single bright stroke twice the width of the rest.
   */
  private drawRing(run: WorldEndRun, t: number): void {
    this.ring.clear();
    if (t < WAVE_AT || run.waveRadius >= run.fullRadius) return;

    const r = run.waveRadius;
    const rx = r * TILE_W * 0.5;
    const ry = r * TILE_H * 0.5;
    const fade = Math.max(0, 1 - r / run.fullRadius);

    if (this.gentle) {
      // Reduced motion: one expanding outline, nothing behind it.
      this.ring.ellipse(this.centre.x, this.centre.y, rx, ry)
        .stroke({ color: Apocalypse.ashPale, width: 3, alpha: 0.7 * fade + 0.3 });
      return;
    }

    // The trailing edge: five hard bands, brightest at the front.
    for (let i = 5; i >= 1; i--) {
      const back = 1 - i * 0.035;
      this.ring.ellipse(this.centre.x, this.centre.y, rx * back, ry * back)
        .stroke({
          color: i > 3 ? Apocalypse.ember : Apocalypse.fireballMid,
          width: 2,
          alpha: (0.5 - i * 0.07) * (0.35 + fade * 0.65),
        });
    }
    // The front itself: compressed, bright, and the thing the eye tracks.
    this.ring.ellipse(this.centre.x, this.centre.y, rx, ry)
      .stroke({ color: Apocalypse.ashPale, width: 4, alpha: 0.35 + fade * 0.6 });
    this.ring.ellipse(this.centre.x, this.centre.y, rx * 0.985, ry * 0.985)
      .stroke({ color: Apocalypse.fireballCore, width: 2, alpha: 0.3 + fade * 0.5 });
  }

  // --- The mushroom ----------------------------------------------------------

  private drawCloud(run: WorldEndRun, t: number): void {
    const sprites = this.sprites;
    if (!sprites || t < MUSHROOM_AT) {
      this.stem.visible = false;
      this.cap.visible = false;
      this.wilson.visible = false;
      this.skirt.visible = false;
      this.cloudShade.clear();
      return;
    }

    /*
     * And then it has to get out of the way.
     *
     * The cloud used to stand at full size over the epicentre for the rest of
     * the sequence — through the survey and through the entire between-matches
     * hold. The survey camera comes *down onto the map's centre*, which is
     * precisely where the cloud is, so zooming in to look at the wasteland
     * meant zooming into an ash-grey mushroom. The thing the whole event exists
     * to show was behind the thing it exists to be remembered for.
     *
     * So it disperses as the survey opens: five seconds, and then the ground is
     * clear for the rest of the showcase. The ember glow at ground zero stays,
     * because that is on the ground rather than over it.
     */
    const disperse = t < SURVEY_AT ? 1 : Math.max(0, 1 - (t - SURVEY_AT) / 5);
    if (disperse <= 0) {
      this.stem.visible = false;
      this.cap.visible = false;
      this.wilson.visible = false;
      this.skirt.visible = false;
      this.cloudShade.clear();
      return;
    }

    const rise = Math.min(1, (t - MUSHROOM_AT) / 6.5);
    const eased = 1 - (1 - rise) * (1 - rise);
    const frame = Math.floor(t * CHUNKY_FPS);

    /*
     * How the cloud reads as *height* in a game with no height.
     *
     * This projection has no vertical axis — everything is a diamond on a flat
     * grid — so a sprite moved up the screen is ambiguous: it could be rising,
     * or it could be standing further north. Three things resolve it, and the
     * cloud needs all three or it reads as a fire painted on the ground:
     *
     *   1. **A ground shadow that stays put** while the cloud climbs away from
     *      it. The gap between an object and its own shadow is the strongest
     *      height cue an isometric scene has, and it is the one this was
     *      missing entirely.
     *   2. **Scale that grows with altitude.** Things nearer the camera are
     *      bigger, and up is nearer.
     *   3. **A stem that visibly connects the two**, so the cap is anchored to
     *      the epicentre rather than floating over the map.
     *
     * The rise itself is eased hard at the start — a detonation column leaves
     * the ground fast and then labours — and it keeps creeping for the whole
     * sequence rather than settling, because a cloud that stops moving stops
     * being a cloud.
     */
    const scaleFor = (map: number): number => (map / 96);
    const lift = CLOUD_HEIGHT * scaleFor(this.mapSize) * (eased + run.bloom * 0.35);

    /*
     * The shadow it casts, on the ground it came from.
     *
     * Drawn in the ground layer rather than here, and it does not move: the
     * epicentre is where the cloud is standing, and the distance between this
     * and the cap is the whole illusion.
     */
    this.cloudShade.clear();
    const shadeW = CAP_TILES * TILE_W * (0.4 + eased * 0.9) * 0.5;
    this.cloudShade
      .ellipse(this.centre.x, this.centre.y, shadeW, shadeW * 0.5)
      .fill({ color: 0x000000, alpha: 0.28 * eased * disperse });

    // The stem: climbing out of the epicentre, widening as it goes, and long
    // enough to reach the cap wherever the cap has got to.
    this.stem.visible = true;
    this.stem.position.set(Math.round(this.centre.x), Math.round(this.centre.y));
    this.stem.scale.set((CAP_TILES * TILE_W * 0.34) / 64, lift / STEM_H);
    this.stem.texture = sprites.stem[frame % sprites.stem.length];
    this.stem.alpha = disperse;

    // The cap: blooming outward at the top, rolling, and getting bigger as it
    // climbs toward the camera.
    this.cap.visible = true;
    this.cap.position.set(
      Math.round(this.centre.x),
      Math.round(this.centre.y - lift),
    );
    const altitude = 1 + eased * 0.35;
    const capW = CAP_TILES * TILE_W * (0.35 + eased * 0.65)
      * (1 + run.bloom * 0.55) * altitude;
    this.cap.scale.set(capW / CAP_W);
    this.cap.alpha = disperse;
    // Reduced motion keeps the rise and drops the roll: the cloud still grows,
    // it simply stops churning.
    this.cap.texture = this.gentle
      ? sprites.cap[0]
      : sprites.cap[frame % sprites.cap.length];
    // Cooling: fireball orange through ember red to ash grey, by tint alone.
    const cooled = Math.min(1, Math.max(0, (t - MUSHROOM_AT - 2) / 8));
    const cool = (a: number, b: number): number => {
      const mix = (shift: number): number => Math.round(
        ((a >> shift) & 255) * (1 - cooled) + ((b >> shift) & 255) * cooled,
      );
      return (mix(16) << 16) | (mix(8) << 8) | mix(0);
    };
    const tint = cool(0xffffff, Apocalypse.ash);
    this.cap.tint = tint;
    this.stem.tint = tint;

    /*
     * The Wilson ring: two seconds, once.
     *
     * Condensation flashing into existence in the air around the cap and gone
     * again. It is the cheapest thing in the sequence and it does more for
     * plausibility than anything except the shadows.
     */
    const wilsonInto = t - MUSHROOM_AT - 0.8;
    this.wilson.visible = wilsonInto > 0 && wilsonInto < 2;
    if (this.wilson.visible) {
      const spread = wilsonInto / 2;
      this.wilson.position.copyFrom(this.cap.position);
      this.wilson.scale.set((capW * (1.1 + spread * 0.9)) / 256);
      this.wilson.alpha = 0.75 * (1 - spread);
    }

    // The skirt: low debris spreading outward along the ground.
    this.skirt.visible = true;
    this.skirt.position.set(Math.round(this.centre.x), Math.round(this.centre.y));
    const skirtW = CAP_TILES * TILE_W * (0.5 + eased * 1.1);
    this.skirt.scale.set(skirtW / 256);
    this.skirt.alpha = Math.min(0.9, eased * 1.4) * disperse;
  }

  // --- Ground zero -----------------------------------------------------------

  /**
   * Cooling ember cracks, fading from orange to black over twenty seconds.
   *
   * Drawn over the terrain rather than baked into it, because a tile is baked
   * into a chunk render texture and cannot change once it is there — see
   * `TerrainConversion`. This is the only part of the wasteland that animates,
   * and it is the last warm thing left on the map.
   */
  private drawEmbers(run: WorldEndRun, t: number): void {
    this.embers.clear();
    const into = t - WAVE_AT;
    if (into < 0) return;
    const heat = Math.max(0, 1 - into / EMBER_COOLING);
    if (heat <= 0) return;

    const zero = this.extent * 0.09;
    // Concentric hard bands rather than a gradient: a stack of stepped alphas
    // is what the era's palette gave you, and it reads as heat rather than as
    // a glow filter.
    for (let i = 4; i >= 1; i--) {
      const share = i / 4;
      this.embers.ellipse(
        this.centre.x, this.centre.y,
        zero * TILE_W * 0.5 * share, zero * TILE_H * 0.5 * share,
      ).fill({ color: Apocalypse.ember, alpha: heat * 0.06 * i });
    }
    // A few individual cracks, in fixed places, cooling with everything else.
    const cracks = this.rng.fork(run.id);
    for (let i = 0; i < 14; i++) {
      const a = cracks.range(0, Math.PI * 2);
      const r = cracks.range(0.1, 1) * zero;
      const x = this.centre.x + Math.cos(a) * r * TILE_W * 0.5;
      const y = this.centre.y + Math.sin(a) * r * TILE_H * 0.5;
      const len = cracks.range(6, 22);
      this.embers.moveTo(x, y).lineTo(x + Math.cos(a) * len, y + Math.sin(a) * len * 0.5)
        .stroke({ color: Apocalypse.fireballMid, width: 2, alpha: heat * 0.8 });
    }
  }

  // --- Destruction -----------------------------------------------------------

  /**
   * Record what was standing, at the flash.
   *
   * The same instant the shadows are captured, and for the same reason: one tick
   * later the answer is different. The roster is what the debris is thrown from,
   * which means the launch is a pure function of the run clock afterwards — a
   * page that is only replicating throws exactly the same chunks off exactly the
   * same bodies, without any of them needing to still exist.
   */
  captureRoster(world: World, run: WorldEndRun): void {
    if (!this.shadows) return;
    this.shadows.burn(world, run.gx, run.gy);

    const roster: Casualty[] = [];
    const record = (
      x: number, y: number, z: number, chunks: number,
    ): void => {
      roster.push({ x, y, z, d: Math.hypot(x - run.gx, y - run.gy), chunks, launched: false });
    };
    for (const team of [0, 1] as const) {
      for (const unit of world.unitsOf(team)) {
        if (!unit.alive) continue;
        const def = unit.def;
        record(unit.gx, unit.gy, unit.z,
          isInfantry(def) ? 1 : isAircraft(def) ? 2 : isVehicle(def) ? 2 : 1);
      }
      for (const s of world.structuresOf(team)) {
        if (!s.alive) continue;
        // Buildings throw the most, and headquarters cook off on top of it.
        record(s.centreX, s.centreY, 0, 4);
      }
    }
    // Nearest first, so the ring reaches them in list order and the launch loop
    // can stop as soon as it finds one it has not reached.
    roster.sort((a, b) => a.d - b.d);
    this.roster = roster;

    /*
     * And some of them get back up.
     *
     * The same roster the debris is thrown from and the shadows were burned
     * from, which is the whole point: a figure rises *at a silhouette*, on the
     * exact spot where something was standing when the sky went white, and
     * walks away from its own outline.
     *
     * Cosmetic, and structurally unable to be otherwise — see
     * `Anomalies.raiseDead`. If these were units the annihilation audit would
     * fail on the next frame, which is the check that lets this tier end a match
     * with no winner.
     */
    this.anomalies?.raiseDead(roster, world.map, world.seed);
  }

  /**
   * Throw everything the ring has just reached.
   *
   * In wavefront order and never all at once: the roster is sorted by distance,
   * so this walks forward from the front and stops at the first body the ring
   * has not got to yet. That ordering is the whole readability of the wave —
   * destruction that resolved simultaneously would look like the map being
   * switched off rather than like something crossing it.
   */
  private launchDebris(run: WorldEndRun, t: number): void {
    if (t < WAVE_AT || this.roster.length === 0) return;
    const vapour = this.extent * VAPOUR_SHARE;

    for (const body of this.roster) {
      if (body.launched) continue;
      if (body.d > run.waveRadius) break;
      body.launched = true;
      // Inside the vapour radius there is no launch at all. Nothing survives the
      // middle of it long enough to be thrown anywhere.
      if (body.d < vapour) continue;

      // Proximity-scaled impulse: hard at the front, a shove at the edge.
      const power = Math.max(0.15, 1 - body.d / this.extent);
      const away = Math.atan2(body.y - run.gy, body.x - run.gx);
      for (let i = 0; i < body.chunks; i++) this.fling(body, away, power);
    }
  }

  private fling(body: Casualty, away: number, power: number): void {
    const chunk = this.chunks.find((c) => !c.live);
    if (!chunk) return;
    const spread = this.rng.range(-0.5, 0.5);
    const speed = (5 + power * 22) * this.rng.range(0.7, 1.3);
    chunk.live = true;
    chunk.age = 0;
    chunk.life = this.rng.range(0.8, 1.9);
    chunk.x = body.x;
    chunk.y = body.y;
    chunk.z = body.z + 0.4;
    chunk.vx = Math.cos(away + spread) * speed;
    chunk.vy = Math.sin(away + spread) * speed;
    chunk.vz = 6 + power * 16;
    chunk.spin = this.rng.range(6, 18);
    chunk.view.visible = true;
    chunk.view.scale.set(this.rng.range(0.7, 1.6));
  }

  private stepDebris(dt: number): void {
    const sprites = this.sprites;
    if (!sprites) return;
    for (const chunk of this.chunks) {
      if (!chunk.live) continue;
      chunk.age += dt;
      if (chunk.age >= chunk.life) {
        chunk.live = false;
        chunk.view.visible = false;
        continue;
      }
      chunk.x += chunk.vx * dt;
      chunk.y += chunk.vy * dt;
      chunk.z += chunk.vz * dt;
      chunk.vz -= 26 * dt;
      const at = gridToScreen(chunk.x, chunk.y, chunk.z);
      chunk.view.position.set(Math.round(at.x), Math.round(at.y));
      // Tumbling by frame, not by rotation. See the art module's rule 2.
      chunk.view.texture = sprites.tumble[
        Math.floor(chunk.age * chunk.spin) % sprites.tumble.length
      ];
      chunk.view.alpha = Math.min(1, (chunk.life - chunk.age) * 2);
    }
  }

  /**
   * Fires, cook-offs and ash columns across the dead map.
   *
   * Handed to the existing particle system rather than reimplemented: those
   * effects are already authored in this game's palette at this game's
   * resolution, and a second set of explosions drawn slightly differently is
   * exactly the inconsistency the whole art direction exists to avoid.
   *
   * Irregular on purpose — ammunition and fuel do not detonate on a metronome —
   * and rate-limited, because the frame after a full-map conversion is the
   * tightest budget in the product.
   */
  private burnTheWorld(run: WorldEndRun, t: number, dt: number, world: World): void {
    void dt;
    if (t < AFTERMATH_AT || t > SURVEY_AT + 4) return;
    if (t < this.nextFireAt) return;
    this.nextFireAt = t + this.rng.range(0.18, 0.55);

    const a = this.rng.range(0, Math.PI * 2);
    // Weighted outward: the middle has nothing left to burn.
    const r = this.extent * Math.sqrt(this.rng.range(0.04, 0.85));
    const x = run.gx + Math.cos(a) * r;
    const y = run.gy + Math.sin(a) * r;
    if (!world.map.inBounds(Math.floor(x), Math.floor(y))) return;

    if (this.rng.bool(0.35)) {
      world.effects.spawnCookOff(x, y, 0);
      world.camera.reportImpact(x, y, 0.8);
    } else if (this.rng.bool(0.5)) {
      world.effects.spawnEmber(x, y, 0, this.rng.range(0.4, 1));
    } else {
      world.effects.spawnAshColumn(x, y, 0);
    }
  }

  /** Take everything down. A new match starts with a world that is not ending. */
  clear(): void {
    this.runId = 0;
    this.roster = [];
    this.ring.clear();
    this.embers.clear();
    this.cloudShade.clear();
    this.contrail.removeChildren().forEach((child) => child.destroy());
    for (const chunk of this.chunks) {
      chunk.view.destroy();
    }
    this.chunks.length = 0;
    this.shadows?.clear();
    this.anomalies?.clear();
    this.shadows = null;
    this.anomalies = null;
    this.sprites = null;
    this.groundLayer.visible = false;
    this.skyLayer.visible = false;
  }
}

/** Screen position of a grid point, for callers that only have this module. */
export function epicentreScreen(gx: number, gy: number, elevation: number): {
  x: number; y: number;
} {
  const at = gridToScreen(gx, gy, elevation);
  return { x: at.x, y: at.y + HALF_H };
}
