/**
 * Pooled particles: explosions, smoke, dust, tracers, beams and debris.
 *
 * Everything here is short-lived and high-churn, so like projectiles it is
 * pooled. Tracers and beams are the one place we use sprite rotation instead of
 * pre-baked facings — a three-pixel streak has no silhouette worth preserving.
 */
import { Container, Sprite, type Texture } from 'pixi.js';
import { ObjectPool, SwapList, type Poolable } from '../core/ObjectPool';
import { depthKey, gridToScreen } from '../iso/Iso';
import { Layer } from '../core/Config';
import { RNG } from '../core/RNG';
import type { EffectSprites } from '../render/SpriteLibrary';
import type { SimEntity } from '../entities/SimEntity';
import { BUFF_INFO, BuffKind } from './Buffs';

/** The colour money arrives in. */
const SUMMON_GOLD = 0xf2c14e;
/** The pale core of the same light, for the hottest parts of an arrival. */
const SUMMON_CORE = 0xfff6dc;
/** Remaining colours in OVERCLOCK's electrical/industrial palette. */
const OVERCLOCK_HAZARD = 0xffd95a;
const OVERCLOCK_COPPER = 0xa86f20;
const OVERCLOCK_SPARK_COLOURS = [
  SUMMON_CORE, SUMMON_GOLD, OVERCLOCK_HAZARD, OVERCLOCK_COPPER,
] as const;
const REDUCED_MOTION = typeof matchMedia === 'function'
  && matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * Seconds the ground gathers light before the arrival lands.
 *
 * This is anticipation, and it is the whole reason the effect reads as a summon
 * rather than as a flash: something has to visibly *build* before it breaks, or
 * the eye has nothing to follow and the arrival is over before a viewer has
 * turned to look at it. Long enough to notice from across a phone screen, short
 * enough that the next gift in a busy stream is not queued behind it.
 *
 * Exported because the units being summoned have to stay hidden for exactly this
 * long — see `materialiseSeconds`.
 */
export const SUMMON_CHARGE = 0.42;
/** Seconds a summoned unit spends flickering in once the arrival has landed. */
export const SUMMON_FLICKER = 0.26;
/**
 * Seconds between arrivals for one side.
 *
 * A twenty-unit gift asks for twenty summons; twenty overlapping pillars of
 * light is a strobe, not an arrival. One per burst reads as a single event,
 * which is what it is. Lives here rather than with the reinforcements because
 * every surface that draws the effect needs the same answer — the page running
 * the war and the pages merely watching it.
 */
export const SUMMON_COOLDOWN = 0.45;
/**
 * Radians a gathering mote sweeps around the drop point on its way in.
 *
 * Straight lines converging on a point read as a targeting reticle. A little
 * over half a turn reads as a vortex, which is what this wants to be — and any
 * more than that starts to look like a loading spinner.
 */
const CHARGE_SPIN = 2.3;

/**
 * How far above the ground a drop pod starts, and how long it takes to arrive.
 *
 * High enough that the pod enters from outside any sensible camera frame — it
 * has to come from *somewhere else*, and a streak that begins on screen is a
 * firework. Two-thirds of a second is long enough to turn a head and short
 * enough that five of them read as a barrage rather than as a wait.
 */
const POD_DROP_HEIGHT = 46;
const POD_FALL_SECONDS = 0.66;

/** The steel-blue everything IRON WALL draws is lit in. One source of truth. */
const SHIELD_STEEL = BUFF_INFO[BuffKind.IronWall].colour;

/**
 * The dirt HORDE is made of. Marching dust, and a pale bone highlight in it.
 *
 * Chosen against every other gift's palette on purpose: gold means bought, green
 * means alien, orange means frenzied, steel means shielded. Brown means twenty
 * ordinary men who walked here, which is the only thing this gift is claiming.
 */
const MARCH_DUST = 0xc9ae84;
const MARCH_BONE = 0xe8dcc2;


/**
 * The muster palette. Deliberately the opposite of everything else on the board.
 *
 * HORDE arrives in warm brown dust on a drum. ALIEN SQUAD slams down in green.
 * UFO lifts bodies *up* in white-green light. This one is grey ash rising out
 * of the ground with a single warm light in it, and figures standing up — the
 * exact inverse of the saucer's picture, which is why the two must never share
 * a colour. See `spawnAshColumn`.
 */
const GRAVE_ASH = 0x6c6f73;
const EMBER_GOLD = 0xd8a657;
const PALE_SHROUD = 0xd9d4c8;
const TURNED_EARTH = 0x7a6a54;

/** Seconds an ash column rises before the man stands out of it. */
const ASH_SECONDS = 0.55;

/**
 * Most ash columns drawn at once, across both sides.
 *
 * Twelve rise per muster and two musters can overlap, so without a ceiling a
 * chain of gifts turns the ceremony into a grey wall. Over the cap the column
 * still plays, just as the shorter, cheaper version — the ceremony never simply
 * fails to happen for a man who is about to stand up in it.
 */
const MAX_ASH = 14;
/** Pale face of the plate, used for a life-saving hit and the ricochet core. */
const SHIELD_CORE = 0xdcebff;

/*
 * A dense splash can touch hundreds of protected units on one tick. The signal
 * gets stronger up to a point and then becomes a particle storm that hides the
 * battle it is supposed to explain. A token bucket keeps the ordinary traffic
 * lively, permits a short opening volley, and reserves a few slots for the
 * would-have-killed clangs even if the cheap hits have spent the main budget.
 */
const SHIELD_HIT_BURST = 18;
const SHIELD_HITS_PER_SECOND = 36;
const SHIELD_HEAVY_RESERVE = 4;
const SHIELD_HEAVY_PER_SECOND = 3;

/**
 * Completed queues can line up on the same simulation tick, especially while
 * OVERCLOCK is at full strength. The exit flourish is intentionally substantial,
 * so it is budgeted as an event rather than letting every producer spend ten
 * particles at once. Four may break together; after that the bucket refills fast
 * enough to keep a busy base lively without turning it into an opaque smoke bank.
 */
const OVERCLOCK_EXIT_BURST = 4;
const OVERCLOCK_EXITS_PER_SECOND = 6;

const enum ParticleMode {
  Animated = 0,
  Streak = 1,
  Ballistic = 2,
  Beam = 3,
  /**
   * Spirals inward to a fixed point, tightening and dropping as it goes.
   *
   * The charge phase needs motion that reads as *gathering*, and gathering is
   * the one thing a ballistic particle cannot do — it can only be thrown. A
   * polar interpolation gives the tightening spiral for three floats and no
   * per-particle velocity bookkeeping.
   */
  Converge = 4,
}

class Particle implements Poolable {
  mode: ParticleMode = ParticleMode.Animated;
  gx = 0;
  gy = 0;
  z = 0;
  vx = 0;
  vy = 0;
  vz = 0;
  life = 0;
  maxLife = 0;
  frames: readonly Texture[] | null = null;
  rotation = 0;
  scale = 1;
  /** Y scale for a streak/beam; x remains the line length. */
  beamWidth = 1;
  fade = true;
  /**
   * Seconds per animation frame. Zero spreads the frames across the whole life.
   *
   * A smoke puff that has to hang around for six seconds cannot also stretch a
   * four-frame animation across those six seconds — it would sit on one frame
   * for a second and a half at a time, which reads as a stuck sprite rather than
   * as smoke. This lets a long-lived particle animate at its own natural rate and
   * then simply persist.
   */
  frameSpan = 0;
  /**
   * Colour multiplied over the sprite; white leaves it alone.
   *
   * The effect sprites are baked in their own palettes, which is right for smoke
   * and fire and wrong the moment something wants to be gold. One field here is
   * cheaper than a parallel set of every effect texture in another colour.
   */
  tint = 0xffffff;
  /**
   * Seconds of life over which the particle fades out; 0 fades across all of it.
   *
   * A trail should stay solid and then go, not spend its whole existence
   * half-transparent.
   */
  fadeTail = 0;
  /**
   * Scale at the end of life; negative holds `scale` constant.
   *
   * A ring that contracts as energy gathers and a shockwave that expands as it
   * releases are the same particle with this field set the two opposite ways,
   * which is cheaper than two more modes and keeps the pair visually related.
   */
  scaleTo = -1;
  /** Converge mode only: the point being spiralled into. */
  toX = 0;
  toY = 0;
  toZ = 0;
  /** Converge mode only: where the spiral starts, in polar terms about that point. */
  orbitRadius = 0;
  orbitAngle = 0;
  orbitLift = 0;
  readonly sprite = new Sprite();

  constructor() {
    this.sprite.anchor.set(0.5, 0.5);
  }

  reset(): void {
    this.frames = null;
    this.tint = 0xffffff;
    this.frameSpan = 0;
    this.fadeTail = 0;
    this.scaleTo = -1;
    this.beamWidth = 1;
    this.sprite.visible = false;
    this.sprite.rotation = 0;
    this.sprite.scale.set(1);
    this.sprite.alpha = 1;
  }
}

/** The gold every part of the medic tier is lit in. Matches its helmet. */
const MEDIC_GOLD = 0xf2c14e;
/** And the dark red a casualty marks the ground with. */
const CASUALTY_RED = 0x8f2a24;

export class ParticleSystem {
  readonly container = new Container();
  private readonly pool: ObjectPool<Particle>;
  private readonly active = new SwapList<Particle>();
  private readonly rng: RNG;
  /**
   * Effects that have not happened yet, waiting on a clock.
   *
   * Anything staged over time — a summon gathering before it breaks, a burning
   * tank throwing secondary blasts — is one event to everyone outside this file
   * and should be one call. The alternative was a timer on each caller, which
   * meant every one of them owning half an effect and remembering to tick it.
   *
   * A closure per entry allocates, and that is affordable precisely because
   * these are the rare beats: an arrival, a death. Nothing per-frame queues here.
   */
  private readonly pending: { delay: number; run: () => void }[] = [];
  /** Ash columns currently rising. See `MAX_ASH`. */
  private ash = 0;
  private shieldHitTokens = SHIELD_HIT_BURST;
  private shieldHeavyTokens = SHIELD_HEAVY_RESERVE;
  private overclockExitTokens = OVERCLOCK_EXIT_BURST;

  constructor(private readonly fx: EffectSprites, seed = 1337, prewarm = 256) {
    this.pool = new ObjectPool<Particle>(() => new Particle(), prewarm);
    this.rng = new RNG(seed);
    this.container.sortableChildren = false;
  }

  private spawn(): Particle {
    const p = this.pool.acquire();
    p.sprite.visible = true;
    p.sprite.alpha = 1;
    p.sprite.rotation = 0;
    p.sprite.scale.set(1);
    p.vx = 0; p.vy = 0; p.vz = 0;
    p.fade = true;
    this.container.addChild(p.sprite);
    this.active.add(p);
    return p;
  }

  /** @param radius splash radius in tiles; selects the explosion size. */
  spawnExplosion(gx: number, gy: number, z: number, radius: number): void {
    const frames = radius >= 3.2 ? this.fx.explosionLarge
      : radius >= 1.4 ? this.fx.explosionMedium
      : this.fx.explosionSmall;

    const p = this.spawn();
    p.mode = ParticleMode.Animated;
    p.frames = frames;
    p.gx = gx; p.gy = gy; p.z = z;
    p.maxLife = p.life = 0.08 * frames.length;
    p.scale = 0.85 + radius * 0.06;
    p.fade = false;

    // Debris fan.
    const chunks = Math.min(10, 2 + Math.round(radius * 2));
    for (let i = 0; i < chunks; i++) {
      const d = this.spawn();
      d.mode = ParticleMode.Ballistic;
      d.frames = [this.rng.pick(this.fx.debris)];
      d.gx = gx; d.gy = gy; d.z = z + 0.2;
      const a = this.rng.range(0, Math.PI * 2);
      const speed = this.rng.range(1.5, 4.5);
      d.vx = Math.cos(a) * speed;
      d.vy = Math.sin(a) * speed;
      d.vz = this.rng.range(3, 9);
      d.maxLife = d.life = this.rng.range(0.5, 1.1);
    }
  }

  spawnImpactSpark(gx: number, gy: number, z: number, tint = 0xffffff): void {
    const p = this.spawn();
    p.tint = tint;
    p.mode = ParticleMode.Animated;
    p.frames = this.fx.explosionSmall;
    p.gx = gx; p.gy = gy; p.z = z;
    p.maxLife = p.life = 0.05 * this.fx.explosionSmall.length;
    p.scale = 0.45;
    p.fade = false;
  }

  /** Gold-white contact plus a short bronze fan for the named 120mm cannon. */
  spawnGoldenImpact(gx: number, gy: number, z: number): void {
    this.spawnImpactSpark(gx, gy, z, 0xfff1b0);
    for (let i = 0; i < 4; i++) {
      const p = this.spawn();
      p.mode = ParticleMode.Ballistic;
      p.frames = [this.fx.spark];
      p.tint = i === 0 ? 0xfff1b0 : 0xb87328;
      p.gx = gx; p.gy = gy; p.z = z + 0.12;
      const angle = this.rng.range(-Math.PI * 0.15, Math.PI * 1.15);
      const speed = this.rng.range(1.8, 4.2);
      p.vx = Math.cos(angle) * speed;
      p.vy = Math.sin(angle) * speed;
      p.vz = this.rng.range(2.8, 6.5);
      p.maxLife = p.life = this.rng.range(0.18, 0.34);
      p.scale = this.rng.range(0.7, 1.2);
      p.fade = true;
    }
  }

  spawnMuzzleFlash(
    gx: number, gy: number, z: number, angle: number, large: boolean,
    tint = 0xffffff,
  ): void {
    const p = this.spawn();
    p.tint = tint;
    p.mode = ParticleMode.Animated;
    p.frames = large ? this.fx.muzzleLarge : this.fx.muzzleSmall;
    p.gx = gx; p.gy = gy; p.z = z;
    p.rotation = angle;
    p.maxLife = p.life = 0.035 * p.frames.length;
    p.scale = 1;
    p.fade = false;
    p.sprite.anchor.set(0.1, 0.5);
  }

  /** Instant-hit visual: a streak drawn between shooter and victim. */
  spawnTracer(
    fromX: number, fromY: number, fromZ: number,
    toX: number, toY: number, toZ: number, heavy: boolean,
    tint = 0xffffff,
  ): void {
    const a = gridToScreen(fromX, fromY, fromZ);
    const b = gridToScreen(toX, toY, toZ);
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const length = Math.hypot(dx, dy);
    if (length < 1) return;

    const p = this.spawn();
    p.tint = tint;
    p.mode = ParticleMode.Streak;
    p.frames = [heavy ? this.fx.tracerHeavy : this.fx.tracer];
    p.gx = (fromX + toX) / 2;
    p.gy = (fromY + toY) / 2;
    p.z = (fromZ + toZ) / 2;
    p.rotation = Math.atan2(dy, dx);
    p.scale = length / (heavy ? 15 : 9);
    p.maxLife = p.life = 0.07;
  }

  spawnBeam(
    fromX: number, fromY: number, fromZ: number,
    toX: number, toY: number, toZ: number,
    kind: 'laser' | 'rail' | 'emp',
  ): void {
    const a = gridToScreen(fromX, fromY, fromZ);
    const b = gridToScreen(toX, toY, toZ);
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const length = Math.hypot(dx, dy);
    if (length < 1) return;

    const p = this.spawn();
    p.mode = ParticleMode.Beam;
    p.frames = [
      kind === 'laser' ? this.fx.beamLaser : kind === 'rail' ? this.fx.beamRail : this.fx.beamEmp,
    ];
    p.gx = (fromX + toX) / 2;
    p.gy = (fromY + toY) / 2;
    p.z = (fromZ + toZ) / 2;
    p.rotation = Math.atan2(dy, dx);
    p.scale = length / 8;
    p.maxLife = p.life = kind === 'rail' ? 0.22 : 0.13;
  }

  /** A white beam sprite tinted at runtime, with an authored hold time. */
  private spawnTintedBeam(
    fromX: number, fromY: number, fromZ: number,
    toX: number, toY: number, toZ: number,
    tint: number, width: number, life: number,
  ): void {
    const a = gridToScreen(fromX, fromY, fromZ);
    const b = gridToScreen(toX, toY, toZ);
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const length = Math.hypot(dx, dy);
    if (length < 1) return;
    const p = this.spawn();
    p.mode = ParticleMode.Beam;
    p.frames = [this.fx.beamWhite];
    p.gx = (fromX + toX) / 2;
    p.gy = (fromY + toY) / 2;
    p.z = (fromZ + toZ) / 2;
    p.rotation = Math.atan2(dy, dx);
    p.scale = length / 8;
    p.maxLife = p.life = life;
    p.tint = tint;
    // Beam mode only stretches x. Y is authored into the texture, so width is
    // expressed by laying hard-edged bands beside one another below.
    p.beamWidth = width;
  }

  /**
   * The Colossus signature: three crown rays converge, punch through, and split
   * back apart at the target. It is deliberately not the generic red laser.
   */
  spawnColossusLance(
    fromX: number, fromY: number, fromZ: number,
    toX: number, toY: number, toZ: number, accent: number,
  ): void {
    const dx = toX - fromX;
    const dy = toY - fromY;
    const length = Math.hypot(dx, dy) || 1;
    const nx = -dy / length;
    const ny = dx / length;
    const core = 0xffffff;
    for (const side of [-1, 0, 1]) {
      const originSpread = side * 0.34;
      const impactSpread = side * 0.08;
      this.spawnTintedBeam(
        fromX + nx * originSpread, fromY + ny * originSpread,
        fromZ + (side === 0 ? 0.18 : 0),
        toX + nx * impactSpread, toY + ny * impactSpread, toZ,
        accent, side === 0 ? 1.2 : 0.8, 0.42,
      );
      // One-pixel white cores make allegiance secondary to weapon readability.
      this.spawnTintedBeam(
        fromX + nx * originSpread, fromY + ny * originSpread,
        fromZ + (side === 0 ? 0.18 : 0),
        toX + nx * impactSpread, toY + ny * impactSpread, toZ,
        core, 0.45, 0.22,
      );
    }

    // Prism forks after contact. They stay inside the same damaging band: no
    // decorative ray claims a hit somewhere the simulation did not touch.
    for (const side of [-1, 1]) {
      this.spawnTintedBeam(
        toX, toY, toZ,
        toX + dx / length * 1.7 + nx * side * 1.1,
        toY + dy / length * 1.7 + ny * side * 1.1,
        toZ + 0.08,
        side < 0 ? accent : 0xffffff, 0.75, 0.3,
      );
    }

    const impact = this.spawn();
    impact.mode = ParticleMode.Animated;
    impact.frames = [this.fx.shockRing];
    impact.gx = toX; impact.gy = toY; impact.z = toZ + 0.05;
    impact.maxLife = impact.life = 0.48;
    impact.scale = 0.25;
    impact.scaleTo = 3.8;
    impact.fade = true;
    impact.tint = accent;
    for (let i = 0; i < 9; i++) {
      const angle = (i / 9) * Math.PI * 2;
      const spark = this.spawn();
      spark.mode = ParticleMode.Ballistic;
      spark.frames = [this.fx.spark];
      spark.gx = toX; spark.gy = toY; spark.z = toZ + 0.2;
      spark.vx = Math.cos(angle) * this.rng.range(1.2, 3.4);
      spark.vy = Math.sin(angle) * this.rng.range(1.2, 3.4);
      spark.vz = this.rng.range(2, 6);
      spark.maxLife = spark.life = this.rng.range(0.25, 0.55);
      spark.tint = i % 3 === 0 ? core : accent;
      spark.fade = true;
    }
  }

  /** Three hard rings and a crown of vertical sparks: weight without blur. */
  spawnColossusStomp(gx: number, gy: number, z: number, accent: number): void {
    for (let ring = 0; ring < 3; ring++) {
      this.pending.push({
        delay: ring * 0.08,
        run: () => {
          const wave = this.spawn();
          wave.mode = ParticleMode.Animated;
          wave.frames = [this.fx.shockRing];
          wave.gx = gx; wave.gy = gy; wave.z = z + 0.04;
          wave.maxLife = wave.life = 0.5 + ring * 0.08;
          wave.scale = 0.5 + ring * 0.45;
          wave.scaleTo = 7.4 - ring * 0.55;
          wave.fade = true;
          wave.tint = ring === 1 ? 0xffffff : accent;
        },
      });
    }
    for (let i = 0; i < 12; i++) {
      const angle = (i / 12) * Math.PI * 2;
      const p = this.spawn();
      p.mode = ParticleMode.Ballistic;
      p.frames = [this.fx.spark];
      p.gx = gx + Math.cos(angle) * 0.6;
      p.gy = gy + Math.sin(angle) * 0.6;
      p.z = z + 0.05;
      p.vx = Math.cos(angle) * 2.6;
      p.vy = Math.sin(angle) * 2.6;
      p.vz = this.rng.range(3, 8);
      p.maxLife = p.life = this.rng.range(0.35, 0.7);
      p.tint = i % 2 === 0 ? accent : 0xffffff;
      p.fade = true;
    }
  }

  /** The defensive pulse arriving; the persistent hex is drawn on the unit. */
  spawnColossusAegis(gx: number, gy: number, z: number, accent: number): void {
    for (let i = 0; i < 2; i++) {
      const ring = this.spawn();
      ring.mode = ParticleMode.Animated;
      ring.frames = [this.fx.shockRing];
      ring.gx = gx; ring.gy = gy; ring.z = z + 0.65;
      ring.maxLife = ring.life = 0.42 + i * 0.12;
      ring.scale = 3.8 - i * 0.7;
      ring.scaleTo = 1.1 + i * 0.4;
      ring.fade = true;
      ring.tint = i === 0 ? accent : 0xffffff;
    }
  }

  /** The living chassis collapses into a reactor vent before its statue sets. */
  spawnColossusDeath(
    team: number, gx: number, gy: number, z: number, facing: number,
  ): void {
    const facings = this.fx.colossusDeath[team] ?? this.fx.colossusDeath[0];
    const index = ((Math.round(facing / (Math.PI / 4)) % 8) + 8) % 8;
    const frames = facings?.[index];
    if (frames?.length) {
      const body = this.spawn();
      body.mode = ParticleMode.Animated;
      body.frames = frames;
      body.gx = gx; body.gy = gy; body.z = z;
      body.maxLife = body.life = frames.length / 12;
      body.fade = false;
      body.sprite.anchor.set(0.5, 104 / 112);
    }
    // Reactor vent, then two asymmetrical cook-offs as the knees fold.
    this.spawnTintedBeam(gx, gy, z + 0.8, gx, gy, z + 4.4,
      0x4de3ff, 1, 0.55);
    for (const [delay, ox, oy, radius] of [
      [0.28, -0.45, 0.2, 1.4], [0.64, 0.55, -0.25, 2.2],
    ] as const) {
      this.pending.push({ delay, run: () => this.spawnExplosion(gx + ox, gy + oy, z, radius) });
    }
  }

  spawnSmoke(gx: number, gy: number, z: number, scale = 1): void {
    const p = this.spawn();
    p.mode = ParticleMode.Animated;
    p.frames = this.fx.smoke;
    p.gx = gx; p.gy = gy; p.z = z;
    p.vz = 0.9;
    p.maxLife = p.life = 0.13 * this.fx.smoke.length;
    p.scale = scale;
    p.fade = false;
  }

  /**
   * A retreat screen: broad, low and long-lived rather than a rising damage puff.
   *
   * Four pooled sprites per infantryman are enough because an operation breaks
   * as a body. Their overlapping silhouettes become one bank without a particle
   * emitter or alpha blur, and the baked smoke frames retain the game's hard
   * nearest-neighbour pixels throughout the six-second gameplay window.
   */
  spawnTacticalScreen(gx: number, gy: number, z: number): void {
    for (let i = 0; i < 4; i++) {
      const p = this.spawn();
      const angle = this.rng.range(0, Math.PI * 2);
      const radius = this.rng.range(0.25, 0.95);
      p.mode = ParticleMode.Animated;
      p.frames = this.fx.smoke;
      p.gx = gx + Math.cos(angle) * radius;
      p.gy = gy + Math.sin(angle) * radius;
      p.z = z + this.rng.range(0.05, 0.22);
      p.vz = this.rng.range(0.08, 0.18);
      p.maxLife = p.life = 5.4 + this.rng.range(0, 0.8);
      p.frameSpan = 0.13;
      p.scale = this.rng.range(1.35, 1.8);
      p.scaleTo = p.scale + this.rng.range(0.45, 0.75);
      p.fade = true;
      p.fadeTail = 2.2;
      p.tint = i === 1 ? 0xd8ddd8 : 0xc2ccc6;
    }
  }

  /**
   * A tank's smoke launchers going off: a ring of banks, not one cloud.
   *
   * Six grenades land in a circle round the hull and each one blooms into the
   * same screen an infantry retreat raises. The ring is the read — one cloud
   * is somebody's engine on fire, six in a circle is a machine that decided to
   * disappear. Each gets a small white flash where it lands so the salvo has a
   * moment, rather than simply fading in. See `GhostTank`.
   */
  spawnSmokeSalvo(gx: number, gy: number, z: number): void {
    const banks = 6;
    for (let i = 0; i < banks; i++) {
      const a = (i / banks) * Math.PI * 2 + this.rng.range(-0.2, 0.2);
      const reach = this.rng.range(1.3, 2.1);
      const x = gx + Math.cos(a) * reach;
      const y = gy + Math.sin(a) * reach * 0.8;
      this.spawnTacticalScreen(x, y, z);
      this.spawnImpactSpark(x, y, z + 0.2, 0xf4f6f8);
    }
    // And one over the hull itself, so the tank is inside the ring, not beside it.
    this.spawnTacticalScreen(gx, gy, z);
  }

  /**
   * Coins thrown up out of a wreck the golden tank just made.
   *
   * Ballistic gold sparks, a pale one in every three for the glint, sized by
   * the bounty so a destroyed factory showers and a dead rifleman spits a few.
   * The same gold as the tank's finish and its muzzle flash. See `payMidas`.
   */
  spawnCoinBurst(gx: number, gy: number, z: number, coins: number): void {
    for (let i = 0; i < coins; i++) {
      const p = this.spawn();
      p.mode = ParticleMode.Ballistic;
      p.frames = [this.fx.spark];
      p.gx = gx + this.rng.range(-0.2, 0.2);
      p.gy = gy + this.rng.range(-0.2, 0.2);
      p.z = z + 0.3;
      p.vx = this.rng.range(-0.9, 0.9);
      p.vy = this.rng.range(-0.9, 0.9);
      p.vz = this.rng.range(2.2, 3.8);
      p.maxLife = p.life = this.rng.range(0.7, 1.1);
      p.scale = this.rng.range(0.8, 1.2);
      p.scaleTo = 0.5;
      p.fade = true;
      p.tint = i % 3 === 0 ? 0xfff1c4 : 0xf2c14e;
    }
  }

  spawnTrailPuff(gx: number, gy: number, z: number): void {
    const p = this.spawn();
    p.mode = ParticleMode.Animated;
    p.frames = this.fx.smoke;
    p.gx = gx; p.gy = gy; p.z = z;
    p.maxLife = p.life = 0.28;
    p.scale = 0.35;
    p.fade = true;
  }

  /**
   * The smoke a missile leaves behind it.
   *
   * Long-lived on purpose: the trail is how a viewer reads where the thing came
   * from after it has already arrived, so it has to outlast the flight by
   * several seconds. Each puff gets its own randomised lifetime, which is what
   * makes the trail dissolve a cloud at a time from the oldest end rather than
   * blinking out all at once — a whole line of smoke vanishing on one frame is
   * the single most artificial thing a particle system can do.
   */
  spawnExhaust(gx: number, gy: number, z: number, life = 6): void {
    const p = this.spawn();
    p.mode = ParticleMode.Animated;
    p.frames = this.fx.smoke;
    p.gx = gx + this.rng.range(-0.12, 0.12);
    p.gy = gy + this.rng.range(-0.12, 0.12);
    p.z = z;
    // Drifts up and thins, as smoke in still air does.
    p.vz = this.rng.range(0.12, 0.32);
    p.maxLife = p.life = life * this.rng.range(0.78, 1.22);
    p.frameSpan = 0.16;
    p.scale = this.rng.range(0.4, 0.62);
    p.fade = true;
    p.fadeTail = 1.4;
  }

  /**
   * The arrival of something paid for: light gathers, then breaks.
   *
   * Two beats, and the first one is the reason this works. A gift that simply
   * flashed into existence was over before anybody watching a phone had looked
   * up — so the ground now spends {@link SUMMON_CHARGE} pulling light inward
   * before anything lands, which gives the eye something to follow *to* the
   * arrival instead of asking it to catch the arrival itself.
   *
   * Composed from effects that already exist rather than a new sprite set,
   * because the shape of a summon is motion, not artwork: tinted rings, a
   * vertical shaft, converging motes and rising sparks. Everything is pooled and
   * the whole sequence is around forty particles, which matters — on a busy
   * stream this plays constantly.
   *
   * Deliberately loud. This runs when a viewer has spent real money, and the one
   * thing it must not be is easy to miss.
   */
  spawnSummon(gx: number, gy: number): void {
    this.summonCharge(gx, gy);
    this.pending.push({ delay: SUMMON_CHARGE, run: () => this.summonBurst(gx, gy) });
  }

  /**
   * The bullion reveal beat: forge-white flash, then one specular sweep.
   *
   * Scheduled to the shared summon break so the glint travels over a visible
   * tank rather than over the empty ground where it will appear. Reduced-motion
   * viewers receive the same acknowledgement as one static flash.
   */
  spawnGoldenReveal(gx: number, gy: number, z: number): void {
    const flash = (): void => {
      const p = this.spawn();
      p.mode = ParticleMode.Animated;
      p.frames = [this.fx.spark];
      p.tint = SUMMON_CORE;
      p.gx = gx; p.gy = gy; p.z = z + 0.5;
      p.maxLife = p.life = REDUCED_MOTION ? 0.32 : 0.18;
      p.scale = REDUCED_MOTION ? 3.2 : 2.4;
      p.scaleTo = REDUCED_MOTION ? 3.2 : 4.8;
      p.fade = true;
    };
    this.pending.push({ delay: SUMMON_CHARGE, run: flash });
    if (REDUCED_MOTION) return;

    // Four points moving across the front plate read as one travelling glint.
    for (let i = 0; i < 4; i++) {
      this.pending.push({
        delay: SUMMON_CHARGE + 0.055 + i * 0.055,
        run: () => {
          const p = this.spawn();
          p.mode = ParticleMode.Animated;
          p.frames = [this.fx.spark];
          p.tint = i < 2 ? 0xfff1b0 : 0xe8c46a;
          p.gx = gx + (i - 1.5) * 0.12;
          p.gy = gy - (i - 1.5) * 0.12;
          p.z = z + 0.38 + i * 0.035;
          p.maxLife = p.life = 0.14;
          p.scale = 1.35;
          p.scaleTo = 2.4;
          p.fade = true;
        },
      });
    }
  }

  /**
   * Beat one: the ground gathers.
   *
   * Nothing here is bright. The charge has to stay dim enough that the break
   * reads as a jump in intensity rather than as more of the same — if the gather
   * is as loud as the arrival, there is no arrival, just a long flash.
   */
  private summonCharge(gx: number, gy: number): void {
    /*
     * Motes spiralling in out of the air.
     *
     * Staggered lives rather than staggered starts: they all set off together
     * and land across the last fifth of the charge, so the gather thickens into
     * the break instead of arriving as one clean ring. Starting them apart
     * instead would leave the early ones sitting at full radius doing nothing.
     */
    for (let i = 0; i < 16; i++) {
      const p = this.spawn();
      p.mode = ParticleMode.Converge;
      p.frames = [this.fx.spark];
      p.toX = gx; p.toY = gy; p.toZ = 0.35;
      p.orbitRadius = this.rng.range(2.4, 4.2);
      p.orbitAngle = (i / 16) * Math.PI * 2 + this.rng.range(-0.25, 0.25);
      p.orbitLift = this.rng.range(0.8, 3.2);
      p.gx = gx; p.gy = gy; p.z = p.toZ;
      p.maxLife = p.life = SUMMON_CHARGE * this.rng.range(0.8, 1);
      p.scale = this.rng.range(1.4, 2.4);
      p.fade = false;
      p.tint = this.rng.bool(0.35) ? SUMMON_CORE : SUMMON_GOLD;
    }

    /*
     * Two rings closing on the drop point, drawn under the motes.
     *
     * Contracting is the whole trick: every other ring in this file opens
     * outward because it is a blast, and reversing the direction is what tells a
     * viewer this one has not happened yet. Two of them at different rates read
     * as an iris tightening, where one alone reads as a circle that is merely
     * getting smaller.
     *
     * `shockRing` rather than the EMP frames: it is a still ellipse already
     * drawn in the ground plane's proportions, so scaling it is the only motion
     * in it. The EMP frames animate outward on their own, which fought the
     * contraction and left the ring looking like it could not decide.
     */
    for (let i = 0; i < 2; i++) {
      const ring = this.spawn();
      ring.mode = ParticleMode.Animated;
      ring.frames = [this.fx.shockRing];
      ring.gx = gx; ring.gy = gy; ring.z = 0.06 + i * 0.02;
      ring.maxLife = ring.life = SUMMON_CHARGE * (i === 0 ? 1 : 0.72);
      ring.scale = i === 0 ? 4.2 : 2.6;
      ring.scaleTo = i === 0 ? 1 : 0.6;
      ring.fade = true;
      ring.fadeTail = SUMMON_CHARGE;
      ring.tint = i === 0 ? SUMMON_GOLD : SUMMON_CORE;
    }
  }

  /**
   * Beat two: it breaks.
   *
   * Fired by `update` once the charge has run, not by the caller — see
   * `pending`.
   */
  private summonBurst(gx: number, gy: number): void {
    /*
     * The shockwave, thrown outward fast and gone quickly.
     *
     * Short-lived on purpose. This is the frame the eye actually registers as
     * "it landed", and a slow expanding ring turns that instant into an event
     * with a duration, which is a different and much softer thing.
     */
    const wave = this.spawn();
    wave.mode = ParticleMode.Animated;
    wave.frames = [this.fx.shockRing];
    wave.gx = gx; wave.gy = gy; wave.z = 0.08;
    wave.maxLife = wave.life = 0.34;
    wave.scale = 0.9;
    wave.scaleTo = 7;
    wave.fade = true;
    wave.tint = SUMMON_CORE;

    // Rings behind it, a beat apart, so the ground reads as opening rather than
    // flashing once.
    for (let i = 0; i < 2; i++) {
      const p = this.spawn();
      p.mode = ParticleMode.Animated;
      p.frames = this.fx.emp;
      p.gx = gx; p.gy = gy; p.z = 0.1 + i * 0.05;
      p.maxLife = p.life = 0.6 + i * 0.22;
      p.frameSpan = 0.05;
      p.scale = 1.2 + i * 0.8;
      p.scaleTo = 2.6 + i * 1.4;
      p.fade = true;
      p.tint = i === 0 ? SUMMON_CORE : SUMMON_GOLD;
    }

    /*
     * The shaft of light, built from several beams standing side by side.
     *
     * Streak mode scales a particle along its length only — its width is
     * whatever the texture is, which for a laser beam is a couple of pixels. One
     * streak therefore gives a thin gold *line*, not a pillar. Six of them a
     * fraction of a tile apart read as one solid column with soft edges, and the
     * pale core against the gold outside is what stops it looking flat.
     *
     * The column overshoots its height and settles back, which is the only place
     * in the sequence anything eases at all — a pillar that simply appears at
     * full height has no impact behind it.
     */
    for (let i = 0; i < 6; i++) {
      const offset = (i - 2.5) * 0.045;
      const middle = Math.abs(i - 2.5) < 1.2;
      const beam = this.spawn();
      beam.mode = ParticleMode.Streak;
      beam.frames = [this.fx.beamWhite];
      beam.gx = gx + offset;
      beam.gy = gy - offset;
      beam.z = 2.2;
      beam.rotation = -Math.PI / 2;
      beam.scale = middle ? 15 : 11.5;
      beam.scaleTo = middle ? 11 : 8.5;
      beam.maxLife = beam.life = 0.55;
      beam.fade = true;
      beam.tint = middle ? SUMMON_CORE : SUMMON_GOLD;
    }

    /*
     * A white-hot core where it touches down, so the pillar has a footing rather
     * than appearing to hover.
     *
     * Built from the mote sprite blown up rather than from an explosion, and
     * that is not a shortcut. The explosion frames are baked in fire colours, so
     * a pale tint over them still reads orange — the arrival came out looking
     * like a detonation with a gold ring around it instead of one gold event.
     * The mote is white, so the tint is the only colour in it.
     */
    for (let i = 0; i < 3; i++) {
      const flash = this.spawn();
      flash.mode = ParticleMode.Animated;
      flash.frames = [this.fx.spark];
      flash.gx = gx; flash.gy = gy; flash.z = 0.3;
      flash.maxLife = flash.life = 0.3 - i * 0.06;
      flash.scale = 5 + i * 4;
      flash.scaleTo = 9 + i * 7;
      flash.fade = true;
      flash.tint = i === 0 ? 0xffffff : SUMMON_CORE;
    }

    // Sparks, thrown up and out, falling back under gravity. The sequence decays
    // on these rather than cutting.
    for (let i = 0; i < 16; i++) {
      const p = this.spawn();
      p.mode = ParticleMode.Ballistic;
      p.frames = this.fx.debris;
      const angle = (i / 16) * Math.PI * 2 + this.rng.range(-0.2, 0.2);
      const push = this.rng.range(0.6, 1.9);
      p.gx = gx; p.gy = gy; p.z = 0.3;
      p.vx = Math.cos(angle) * push;
      p.vy = Math.sin(angle) * push;
      p.vz = this.rng.range(7, 13);
      p.maxLife = p.life = this.rng.range(0.7, 1.25);
      p.scale = this.rng.range(0.6, 1.1);
      p.fade = true;
      p.tint = this.rng.bool(0.5) ? SUMMON_GOLD : 0xfff0b0;
    }
  }

  /**
   * The hitmarker on a marksman's round.
   *
   * Four ticks thrown out along the diagonals, which is the shape every shooter
   * has used for thirty years and therefore the one thing on this map a viewer
   * already knows how to read without being told. Short-lived on purpose: it
   * confirms the shot landed and then gets out of the way of the body dropping.
   *
   * White rather than gold. The gold in this game means "somebody paid for
   * this", and it is already on the unit that fired — reusing it here would say
   * the *hit* was bought.
   */
  spawnMarksmanHit(gx: number, gy: number, z: number): void {
    for (let i = 0; i < 4; i++) {
      const p = this.spawn();
      p.mode = ParticleMode.Ballistic;
      p.frames = [this.fx.spark];
      const angle = Math.PI / 4 + (i / 4) * Math.PI * 2;
      p.gx = gx; p.gy = gy; p.z = z;
      p.vx = Math.cos(angle) * 2.4;
      p.vy = Math.sin(angle) * 2.4;
      // Just enough lift to clear the body; gravity closes the ticks back in.
      p.vz = 2.2;
      p.maxLife = p.life = 0.22;
      p.scale = 1.5;
      p.scaleTo = 0.7;
      p.fade = true;
      p.tint = 0xffffff;
    }

    const flash = this.spawn();
    flash.mode = ParticleMode.Animated;
    flash.frames = [this.fx.spark];
    flash.gx = gx; flash.gy = gy; flash.z = z;
    flash.maxLife = flash.life = 0.14;
    flash.scale = 2.6;
    flash.scaleTo = 4.6;
    flash.fade = true;
    flash.tint = 0xffffff;
  }

  /**
   * A tank dying properly: the hit, then the ammunition going up after it.
   *
   * The ordinary death explosion is one puff and it is over, which is right for
   * a rifleman and badly wrong for the most expensive thing on the field. A
   * vehicle should take a moment to finish — the crew brews up, the racks cook
   * off one after another, and the turret comes off the ring and lands somewhere
   * else. That last part is the shot people clip.
   *
   * Staged through `pending` rather than spawned all at once, because the whole
   * effect is the *sequence*: four explosions on the same frame is a bigger
   * puff, and four explosions across three-quarters of a second is a tank
   * burning down.
   */
  spawnCookOff(gx: number, gy: number, z: number, golden = false): void {
    /*
     * The turret, thrown clear.
     *
     * Ballistic and slow, with a long life so it is still in the air while the
     * secondaries are going off underneath it. It is one particle and it is the
     * single most legible thing in the effect.
     */
    const turret = this.spawn();
    turret.mode = ParticleMode.Ballistic;
    turret.frames = [this.rng.pick(this.fx.debris)];
    turret.gx = gx; turret.gy = gy; turret.z = z + 0.5;
    const throwAngle = this.rng.range(0, Math.PI * 2);
    turret.vx = Math.cos(throwAngle) * this.rng.range(1.2, 2.6);
    turret.vy = Math.sin(throwAngle) * this.rng.range(1.2, 2.6);
    turret.vz = this.rng.range(15, 21);
    turret.maxLife = turret.life = this.rng.range(1.3, 1.7);
    turret.scale = 2.6;
    turret.fade = false;
    if (golden) turret.tint = 0xe8c46a;

    // Cracked bullion plates: a short bronze/gold shower, not coin rain.
    if (golden) {
      for (let i = 0; i < 7; i++) {
        const plate = this.spawn();
        plate.mode = ParticleMode.Ballistic;
        plate.frames = [this.rng.pick(this.fx.debris)];
        plate.tint = i % 3 === 0 ? 0xfff1b0 : i % 2 === 0 ? 0xe8c46a : 0x7a4b17;
        plate.gx = gx; plate.gy = gy; plate.z = z + this.rng.range(0.2, 0.7);
        const angle = this.rng.range(0, Math.PI * 2);
        const speed = this.rng.range(1.4, 4.2);
        plate.vx = Math.cos(angle) * speed;
        plate.vy = Math.sin(angle) * speed;
        plate.vz = this.rng.range(6, 13);
        plate.maxLife = plate.life = this.rng.range(0.7, 1.25);
        plate.scale = this.rng.range(0.75, 1.35);
        plate.fade = true;
      }
      this.pending.push({ delay: 0.82, run: () => this.spawnGoldenPlaque(gx, gy, z) });
    }

    // Ammunition racks, going one at a time. Scattered off-centre so the shape
    // of the wreck changes between blasts instead of pulsing in place.
    const beats = [0.16, 0.34, 0.62];
    for (let i = 0; i < beats.length; i++) {
      const ox = this.rng.range(-0.45, 0.45);
      const oy = this.rng.range(-0.45, 0.45);
      const size = 1.1 - i * 0.22;
      this.pending.push({
        delay: beats[i],
        run: () => {
          this.spawnExplosion(gx + ox, gy + oy, z + 0.2, size);
          const flare = this.spawn();
          flare.mode = ParticleMode.Animated;
          flare.frames = [this.fx.spark];
          flare.gx = gx + ox; flare.gy = gy + oy; flare.z = z + 0.4;
          flare.maxLife = flare.life = 0.2;
          flare.scale = 3;
          flare.scaleTo = 6.5;
          flare.fade = true;
          flare.tint = 0xffcf7a;
        },
      });
    }

    // And the column that marks the spot afterwards.
    for (let i = 0; i < 3; i++) {
      this.pending.push({ delay: 0.2 + i * 0.35, run: () => this.spawnWreckSmoke(gx, gy, z) });
    }
  }

  /** A brief scorched crown on the wreck site; pooled motes, never a statue. */
  private spawnGoldenPlaque(gx: number, gy: number, z: number): void {
    const points: readonly (readonly [number, number])[] = [
      [-0.24, 0.08], [-0.16, -0.08], [0, 0.08], [0.16, -0.08], [0.24, 0.08],
      [-0.2, 0.18], [0, 0.18], [0.2, 0.18],
    ];
    for (let i = 0; i < points.length; i++) {
      const [ox, oy] = points[i];
      const mark = this.spawn();
      mark.mode = ParticleMode.Animated;
      mark.frames = [this.fx.spark];
      mark.tint = i < 5 ? 0x7a4b17 : 0x21170e;
      mark.gx = gx + ox; mark.gy = gy + oy; mark.z = z + 0.04;
      mark.maxLife = mark.life = 3.1;
      mark.scale = 0.7;
      mark.fade = true;
      mark.fadeTail = 0.85;
    }
  }

  /**
   * The smoke a damaged vehicle trails before it dies.
   *
   * Two states rather than a gradient: a viewer glancing at a column of armour
   * needs to be able to tell "hurt" from "nearly gone" at a glance, and a smooth
   * ramp of opacity communicates neither. Grey wisps mean it is losing, black
   * means the next hit probably does it.
   */
  spawnDamageSmoke(gx: number, gy: number, z: number, critical: boolean): void {
    const p = this.spawn();
    p.mode = ParticleMode.Animated;
    p.frames = this.fx.smoke;
    p.gx = gx + this.rng.range(-0.18, 0.18);
    p.gy = gy + this.rng.range(-0.18, 0.18);
    p.z = z + 0.35;
    p.vz = critical ? 2.2 : 1.5;
    p.maxLife = p.life = critical ? 1.9 : 1.2;
    p.frameSpan = 0.14;
    p.scale = critical ? 0.85 : 0.5;
    p.fade = true;
    p.fadeTail = 0.7;
    // Tinted down rather than swapped for another sprite set: the smoke frames
    // are already grey, so darkening them is the whole difference.
    p.tint = critical ? 0x4a4a4a : 0xb0b0b0;
  }

  /**
   * Engines starting: exhaust and a shove of dust, thrown out behind the hull.
   *
   * Plays once, where a vehicle arrives. Without it a gifted tank simply exists
   * where it did not before — and armour that appears silently is the one thing
   * an armoured push must never look like.
   */
  spawnRollOut(gx: number, gy: number, z: number, facing: number): void {
    // Behind the hull, in grid terms, from a screen-space heading.
    const bx = -Math.cos(facing);
    const by = -Math.sin(facing);
    const backX = (bx + by) * 0.5;
    const backY = (by - bx) * 0.5;

    for (let i = 0; i < 5; i++) {
      const spread = this.rng.range(-0.35, 0.35);
      const p = this.spawn();
      p.mode = ParticleMode.Animated;
      p.frames = this.fx.smoke;
      p.gx = gx + backX * (0.5 + i * 0.16) + spread;
      p.gy = gy + backY * (0.5 + i * 0.16) - spread;
      p.z = z + 0.25;
      p.vz = 1.1;
      p.maxLife = p.life = this.rng.range(0.7, 1.1);
      p.frameSpan = 0.12;
      p.scale = this.rng.range(0.4, 0.7);
      p.fade = true;
      p.fadeTail = 0.5;
      p.tint = 0x6b6257;
    }

    // Dust kicked out from under the tracks as they bite.
    for (let i = 0; i < 6; i++) {
      const angle = this.rng.range(0, Math.PI * 2);
      const d = this.spawn();
      d.mode = ParticleMode.Ballistic;
      d.frames = this.fx.dust;
      d.gx = gx; d.gy = gy; d.z = z + 0.1;
      d.vx = Math.cos(angle) * this.rng.range(0.8, 2.1);
      d.vy = Math.sin(angle) * this.rng.range(0.8, 2.1);
      d.vz = this.rng.range(1.5, 3.5);
      d.maxLife = d.life = this.rng.range(0.45, 0.8);
      d.scale = this.rng.range(0.7, 1.1);
      d.fade = true;
    }
  }

  /**
   * The Road Titan loading its ram: twin exhaust coughs and tyre grit.
   *
   * Hard dots, dust sprites and three fixed colours only. The effect is short
   * enough to be a readable telegraph without turning the car into a modern
   * soft-particle exhaust emitter.
   */
  spawnRoadTitanRev(
    gx: number, gy: number, z: number, facing: number, accent: number,
  ): void {
    const sx = -Math.cos(facing);
    const sy = -Math.sin(facing);
    const backX = (sx + sy) * 0.5;
    const backY = (sy - sx) * 0.5;
    for (const side of [-1, 1]) {
      for (let i = 0; i < 3; i++) {
        const p = this.spawn();
        p.mode = ParticleMode.Animated;
        p.frames = this.fx.smoke;
        p.gx = gx + backX * (0.5 + i * 0.18) + side * 0.17;
        p.gy = gy + backY * (0.5 + i * 0.18) - side * 0.17;
        p.z = z + 0.2;
        p.vz = 0.8 + i * 0.12;
        p.maxLife = p.life = 0.42 + i * 0.07;
        p.frameSpan = 0.1;
        p.scale = 0.35 + i * 0.08;
        p.fade = true;
        p.tint = i === 0 ? accent : 0x5e5a54;
      }
    }
    for (let i = 0; i < 7; i++) {
      const p = this.spawn();
      p.mode = ParticleMode.Ballistic;
      p.frames = [this.fx.spark];
      p.gx = gx + backX * 0.45;
      p.gy = gy + backY * 0.45;
      p.z = z + 0.08;
      p.vx = backX * this.rng.range(1.2, 2.8) + this.rng.range(-0.8, 0.8);
      p.vy = backY * this.rng.range(1.2, 2.8) + this.rng.range(-0.8, 0.8);
      p.vz = this.rng.range(1.1, 2.8);
      p.maxLife = p.life = this.rng.range(0.18, 0.34);
      p.scale = this.rng.range(0.55, 1.05);
      p.tint = i % 3 === 0 ? 0xffd35a : 0x8a6a45;
    }
  }

  /** One hard nitro crack at the start of a committed pass. */
  spawnRoadTitanBoost(
    gx: number, gy: number, z: number, facing: number, accent: number,
  ): void {
    this.spawnRoadTitanRev(gx, gy, z, facing, accent);
    const sx = -Math.cos(facing);
    const sy = -Math.sin(facing);
    const backX = (sx + sy) * 0.5;
    const backY = (sy - sx) * 0.5;
    for (let i = 0; i < 10; i++) {
      const p = this.spawn();
      p.mode = ParticleMode.Ballistic;
      p.frames = [this.fx.spark];
      p.gx = gx + backX * (0.45 + (i % 3) * 0.16);
      p.gy = gy + backY * (0.45 + (i % 3) * 0.16);
      p.z = z + 0.22 + (i & 1) * 0.12;
      p.vx = backX * this.rng.range(3.5, 7.2) + this.rng.range(-0.45, 0.45);
      p.vy = backY * this.rng.range(3.5, 7.2) + this.rng.range(-0.45, 0.45);
      p.vz = this.rng.range(0.5, 2.4);
      p.maxLife = p.life = this.rng.range(0.18, 0.38);
      p.scale = this.rng.range(0.8, 1.5);
      p.tint = i % 3 === 0 ? 0x73e5ff : i % 2 === 0 ? 0xffd35a : 0xff6b24;
    }
    const ring = this.spawn();
    ring.mode = ParticleMode.Animated;
    ring.frames = [this.fx.shockRing];
    ring.gx = gx; ring.gy = gy; ring.z = z + 0.03;
    ring.maxLife = ring.life = 0.34;
    ring.scale = 0.45;
    ring.scaleTo = 2.5;
    ring.tint = accent;
    ring.fade = true;
  }

  /** Chrome/team-colour contact burst where the ram plate finds a body. */
  spawnRoadTitanLaunch(gx: number, gy: number, z: number, accent: number): void {
    const ring = this.spawn();
    ring.mode = ParticleMode.Animated;
    ring.frames = [this.fx.shockRing];
    ring.gx = gx; ring.gy = gy; ring.z = z + 0.15;
    ring.maxLife = ring.life = 0.38;
    ring.scale = 0.35;
    ring.scaleTo = 3.4;
    ring.tint = accent;
    ring.fade = true;
    for (let i = 0; i < 9; i++) {
      const a = (i / 9) * Math.PI * 2;
      const p = this.spawn();
      p.mode = ParticleMode.Ballistic;
      p.frames = [this.fx.spark];
      p.gx = gx; p.gy = gy; p.z = z + 0.3;
      p.vx = Math.cos(a) * this.rng.range(1.8, 4.5);
      p.vy = Math.sin(a) * this.rng.range(1.8, 4.5);
      p.vz = this.rng.range(2.5, 6.8);
      p.maxLife = p.life = this.rng.range(0.24, 0.52);
      p.scale = this.rng.range(0.7, 1.25);
      p.tint = i % 3 === 0 ? 0xffffff : i % 2 === 0 ? accent : 0xffb34a;
    }
  }

  /** Dust ring and downward impact spokes when the launched victim comes back. */
  spawnRoadTitanLanding(gx: number, gy: number, z: number, accent: number): void {
    for (let i = 0; i < 2; i++) {
      const ring = this.spawn();
      ring.mode = ParticleMode.Animated;
      ring.frames = [this.fx.shockRing];
      ring.gx = gx; ring.gy = gy; ring.z = z + 0.02;
      ring.maxLife = ring.life = 0.48 + i * 0.08;
      ring.scale = 0.3 + i * 0.25;
      ring.scaleTo = 3.8 + i * 0.7;
      ring.tint = i === 0 ? 0xffffff : accent;
      ring.fade = true;
    }
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      const p = this.spawn();
      p.mode = ParticleMode.Ballistic;
      p.frames = this.fx.dust;
      p.gx = gx; p.gy = gy; p.z = z + 0.04;
      p.vx = Math.cos(a) * this.rng.range(1.2, 3.5);
      p.vy = Math.sin(a) * this.rng.range(1.2, 3.5);
      p.vz = this.rng.range(1.4, 4.4);
      p.maxLife = p.life = this.rng.range(0.35, 0.72);
      p.scale = this.rng.range(0.7, 1.25);
      p.tint = i % 4 === 0 ? accent : 0x8a7357;
    }
  }

  /** A low, forward-skidding wreck beat unique to the gift chassis. */
  spawnRoadTitanCrash(
    team: number, gx: number, gy: number, z: number, facing: number,
  ): void {
    const accent = team === 0 ? 0x57a7ff : 0xff744f;
    this.spawnRoadTitanLaunch(gx, gy, z, accent);
    const sx = Math.cos(facing);
    const sy = Math.sin(facing);
    const dirX = (sx + sy) * 0.5;
    const dirY = (sy - sx) * 0.5;
    // Three unequal cook-offs walk from engine to ram instead of one generic
    // circular blast, while tyres and plating keep moving down the road.
    for (const [delay, along, radius] of [
      [0, -0.45, 1.35], [0.18, 0.15, 1.05], [0.42, 0.7, 1.7],
    ] as const) {
      this.pending.push({
        delay,
        run: () => this.spawnExplosion(
          gx + dirX * along, gy + dirY * along, z + 0.12, radius,
        ),
      });
    }
    for (let i = 0; i < 12; i++) {
      const p = this.spawn();
      p.mode = ParticleMode.Ballistic;
      p.frames = [this.rng.pick(this.fx.debris)];
      p.gx = gx; p.gy = gy; p.z = z + 0.25;
      p.vx = dirX * this.rng.range(2.5, 7) + this.rng.range(-2, 2);
      p.vy = dirY * this.rng.range(2.5, 7) + this.rng.range(-2, 2);
      p.vz = this.rng.range(3, 9);
      p.maxLife = p.life = this.rng.range(0.55, 1.15);
      p.scale = i < 4 ? 1.45 : 0.9;
      p.tint = i % 4 === 0 ? accent : i % 3 === 0 ? 0x15171b : 0x7d858b;
    }
  }

  /**
   * A completed OVERCLOCK queue leaving its producer.
   *
   * The persistent bolt and pressure wave are drawn by the one batched Graphics
   * overlay. This is only the material that benefits from real particles: a hot
   * white contact, a short steam dump and a copper/gold spark fan. The whole burst
   * stays inside the existing particle pool and is token-budgeted globally; the
   * overlay still supplies readable feedback when a simultaneous completion is
   * denied here.
   *
   * @returns whether the particle budget admitted this burst.
   */
  spawnOverclockExit(gx: number, gy: number, z: number): boolean {
    if (REDUCED_MOTION || this.overclockExitTokens < 1) return false;
    this.overclockExitTokens -= 1;

    // The electrical contact: very short, very hot, and deliberately larger than
    // an ordinary impact spark so it reads as machinery releasing rather than a hit.
    const flash = this.spawn();
    flash.mode = ParticleMode.Animated;
    flash.frames = [this.fx.spark];
    flash.gx = gx; flash.gy = gy; flash.z = z + 0.32;
    flash.maxLife = flash.life = 0.16;
    flash.scale = 3.8;
    flash.scaleTo = 7.2;
    flash.fade = true;
    flash.tint = SUMMON_CORE;

    // Steam vents upward in a compact three-puff stack. Animated particles only
    // travel vertically, so their initial offsets provide the fan without adding
    // another particle mode or any per-frame caller state.
    for (let i = 0; i < 3; i++) {
      const steam = this.spawn();
      steam.mode = ParticleMode.Animated;
      steam.frames = this.fx.smoke;
      steam.gx = gx + this.rng.range(-0.22, 0.22);
      steam.gy = gy + this.rng.range(-0.22, 0.22);
      steam.z = z + 0.18 + i * 0.05;
      steam.vz = this.rng.range(1.25, 2.05);
      steam.maxLife = steam.life = this.rng.range(0.62, 0.92);
      steam.frameSpan = 0.11;
      steam.scale = this.rng.range(0.34, 0.54);
      steam.scaleTo = this.rng.range(0.58, 0.82);
      steam.fade = true;
      steam.fadeTail = 0.4;
      steam.tint = SUMMON_CORE;
    }

    // A low, radial fan keeps the burst attached to the bay instead of reading
    // like fireworks. Alternating the four exact palette colours gives a white
    // core, gold body, hazard edge and copper cooling tail at pixel scale.
    for (let i = 0; i < 6; i++) {
      const spark = this.spawn();
      spark.mode = ParticleMode.Ballistic;
      spark.frames = [this.fx.spark];
      spark.gx = gx; spark.gy = gy; spark.z = z + 0.22;
      const angle = (i / 6) * Math.PI * 2 + this.rng.range(-0.18, 0.18);
      const speed = this.rng.range(1.45, 3.2);
      spark.vx = Math.cos(angle) * speed;
      spark.vy = Math.sin(angle) * speed;
      spark.vz = this.rng.range(2.5, 5.2);
      spark.maxLife = spark.life = this.rng.range(0.22, 0.46);
      spark.scale = this.rng.range(0.55, 0.95);
      spark.scaleTo = 0.15;
      spark.fade = true;
      spark.tint = OVERCLOCK_SPARK_COLOURS[i % OVERCLOCK_SPARK_COLOURS.length];
    }

    return true;
  }

  /**
   * The mote a plasma round drops behind it.
   *
   * One particle, no animation frames, dead in a fifth of a second — the streak
   * is made of many of these rather than of one long sprite, so it bends with
   * the shot and costs nothing to aim.
   */
  spawnPlasmaTrail(gx: number, gy: number, z: number, tint: number): void {
    const p = this.spawn();
    p.mode = ParticleMode.Animated;
    p.frames = [this.fx.spark];
    p.gx = gx; p.gy = gy; p.z = z;
    p.maxLife = p.life = 0.19;
    p.scale = 1.1;
    p.scaleTo = 0.3;
    p.fade = true;
    p.tint = tint;
  }

  /**
   * Where a plasma round lands: a flash, a scatter of sparks, and a scorch.
   *
   * The energy answer to `spawnExplosion`, and deliberately not a small version
   * of it — an explosion throws debris and leaves smoke, which is what a shell
   * does. This flares and goes, because the round did not carry anything to
   * throw. Same colour as the bolt, so the whole weapon is one idea.
   */
  spawnPlasmaHit(gx: number, gy: number, z: number, tint: number): void {
    const flash = this.spawn();
    flash.mode = ParticleMode.Animated;
    flash.frames = [this.fx.spark];
    flash.gx = gx; flash.gy = gy; flash.z = z;
    flash.maxLife = flash.life = 0.16;
    flash.scale = 2.2;
    flash.scaleTo = 4.4;
    flash.fade = true;
    flash.tint = tint;

    for (let i = 0; i < 5; i++) {
      const p = this.spawn();
      p.mode = ParticleMode.Ballistic;
      p.frames = [this.fx.spark];
      const angle = this.rng.range(0, Math.PI * 2);
      p.gx = gx; p.gy = gy; p.z = z;
      p.vx = Math.cos(angle) * this.rng.range(0.8, 2.2);
      p.vy = Math.sin(angle) * this.rng.range(0.8, 2.2);
      p.vz = this.rng.range(1.5, 4);
      p.maxLife = p.life = this.rng.range(0.18, 0.34);
      p.scale = this.rng.range(0.6, 1);
      p.fade = true;
      p.tint = tint;
    }
  }

  /**
   * Something killed by energy going up rather than falling over.
   *
   * Cheap by construction: a column of motes rising from where the body was and
   * a ring closing on the spot, which together read as the shape leaving. It
   * costs a dozen pooled particles and no new artwork, and it is the one thing
   * that makes a plasma caster feel unlike a rifle when it connects.
   */
  spawnVaporise(gx: number, gy: number, z: number, tint: number): void {
    for (let i = 0; i < 9; i++) {
      const p = this.spawn();
      p.mode = ParticleMode.Animated;
      p.frames = [this.fx.spark];
      p.gx = gx + this.rng.range(-0.22, 0.22);
      p.gy = gy + this.rng.range(-0.22, 0.22);
      p.z = z + this.rng.range(0, 0.5);
      // Rising, and shrinking as it climbs: the body thinning out into nothing.
      p.vz = this.rng.range(2.4, 4.6);
      p.maxLife = p.life = this.rng.range(0.35, 0.62);
      p.scale = this.rng.range(1, 1.8);
      p.scaleTo = 0.2;
      p.fade = true;
      p.fadeTail = 0.4;
      p.tint = tint;
    }

    const ring = this.spawn();
    ring.mode = ParticleMode.Animated;
    ring.frames = [this.fx.shockRing];
    ring.gx = gx; ring.gy = gy; ring.z = 0.05;
    ring.maxLife = ring.life = 0.3;
    ring.scale = 1.6;
    ring.scaleTo = 0.3;
    ring.fade = true;
    ring.tint = tint;
  }

  /**
   * An orbital drop pod: a streak from out of frame, then the ground opening.
   *
   * Built as one call taking a delay so a whole flight can be staged from a
   * loop — five pods a fifth of a second apart is a barrage; five on the same
   * frame is one big flash. The insertion is deliberately generic: the top
   * science-fiction tiers are meant to borrow it, so nothing here knows what is
   * inside the pod.
   *
   * @param delay seconds before this pod begins its descent.
   * @returns seconds from now until the pod actually lands, so the caller can
   *   line up whatever it is delivering with the impact.
   */
  spawnDropPod(gx: number, gy: number, z: number, tint: number, delay = 0): number {
    const landing = delay + POD_FALL_SECONDS;
    this.pending.push({ delay, run: () => this.podDescent(gx, gy, z, tint) });
    this.pending.push({ delay: landing, run: () => this.podImpact(gx, gy, z, tint) });
    return landing;
  }

  /** The streak coming down. Fast, straight, and lit like the thing inside it. */
  private podDescent(gx: number, gy: number, z: number, tint: number): void {
    const pod = this.spawn();
    pod.mode = ParticleMode.Ballistic;
    pod.frames = [this.rng.pick(this.fx.debris)];
    pod.gx = gx; pod.gy = gy;
    pod.z = z + POD_DROP_HEIGHT;
    // Falls under its own weight from a standing start, so it accelerates into
    // the ground rather than arriving at a constant, weightless speed.
    pod.vz = -(POD_DROP_HEIGHT / POD_FALL_SECONDS) + 13 * POD_FALL_SECONDS;
    pod.maxLife = pod.life = POD_FALL_SECONDS;
    pod.scale = 3.2;
    pod.fade = false;
    pod.tint = tint;

    // The trail is laid as a column at spawn rather than emitted in flight: a
    // particle cannot spawn particles, and a fixed column costs eight of them.
    for (let i = 1; i <= 8; i++) {
      const t = i / 8;
      const streak = this.spawn();
      streak.mode = ParticleMode.Animated;
      streak.frames = [this.fx.spark];
      streak.gx = gx; streak.gy = gy;
      streak.z = z + POD_DROP_HEIGHT * t;
      streak.maxLife = streak.life = POD_FALL_SECONDS * (1 - t) + 0.12;
      streak.scale = 2.4 * (1 - t * 0.5);
      streak.scaleTo = 0.4;
      streak.fade = true;
      streak.tint = tint;
    }
  }

  /** The landing: shockwave, flash, and the pod cracking open. */
  private podImpact(gx: number, gy: number, z: number, tint: number): void {
    const wave = this.spawn();
    wave.mode = ParticleMode.Animated;
    wave.frames = [this.fx.shockRing];
    wave.gx = gx; wave.gy = gy; wave.z = z + 0.06;
    wave.maxLife = wave.life = 0.4;
    wave.scale = 0.6;
    wave.scaleTo = 5.5;
    wave.fade = true;
    wave.tint = tint;

    for (let i = 0; i < 2; i++) {
      const flash = this.spawn();
      flash.mode = ParticleMode.Animated;
      flash.frames = [this.fx.spark];
      flash.gx = gx; flash.gy = gy; flash.z = z + 0.3;
      flash.maxLife = flash.life = 0.22 - i * 0.06;
      flash.scale = 3 + i * 3;
      flash.scaleTo = 7 + i * 5;
      flash.fade = true;
      flash.tint = i === 0 ? 0xffffff : tint;
    }

    // Dirt thrown out by the impact, and pod casing thrown out by it opening.
    for (let i = 0; i < 10; i++) {
      const angle = (i / 10) * Math.PI * 2 + this.rng.range(-0.2, 0.2);
      const d = this.spawn();
      d.mode = ParticleMode.Ballistic;
      d.frames = i % 3 === 0 ? [this.rng.pick(this.fx.debris)] : this.fx.dust;
      d.gx = gx; d.gy = gy; d.z = z + 0.15;
      d.vx = Math.cos(angle) * this.rng.range(1.4, 3.4);
      d.vy = Math.sin(angle) * this.rng.range(1.4, 3.4);
      d.vz = this.rng.range(3, 8);
      d.maxLife = d.life = this.rng.range(0.5, 0.95);
      d.scale = this.rng.range(0.7, 1.2);
      d.fade = true;
      if (i % 3 !== 0) d.tint = tint;
    }
  }

  /**
   * Run something later, on the effect system's own clock.
   *
   * Exposed because a drop pod is half picture and half consequence: the streak
   * and the crater belong here, and the shove it gives whoever was standing
   * there belongs to whatever called for the pod. Both have to happen on the
   * frame it lands, and only one clock knows when that is.
   */
  schedule(delay: number, run: () => void): void {
    this.pending.push({ delay, run });
  }

  /**
   * Dust and debris torn off the ground and pulled up the column.
   *
   * ## Why this is what sells the abduction
   *
   * A beam of light pointing at somebody is a beam of light pointing at
   * somebody. What makes it read as *suction* is stuff moving the wrong way:
   * grit lifting off the ground, spiralling, and accelerating as it goes up.
   * Converge mode already does exactly that — it is the mode the old abduction
   * used for its single falling body — so this is a handful of it, laid on a
   * ring at the base of the column and aimed at the ship's belly.
   *
   * Called repeatedly while the beam is on rather than once, so the column is
   * continuously fed and the effect has no beginning or end the eye can catch.
   */
  spawnLift(gx: number, gy: number, groundZ: number, toZ: number, tint: number): void {
    const rise = Math.max(1, toZ - groundZ);
    for (let i = 0; i < 3; i++) {
      const angle = this.rng.range(0, Math.PI * 2);
      // Started out on the rim of the column, because grit is pulled *inward*
      // as well as up — a spiral that starts at the centre is a fountain.
      const radius = this.rng.range(0.7, 1.5);
      const mote = this.spawn();
      mote.mode = ParticleMode.Converge;
      mote.frames = [this.rng.bool(0.45)
        ? this.rng.pick(this.fx.debris) : this.fx.spark];
      mote.toX = gx;
      mote.toY = gy;
      mote.toZ = toZ;
      mote.orbitRadius = radius;
      mote.orbitAngle = angle;
      mote.orbitLift = -rise;
      mote.gx = gx + Math.cos(angle) * radius;
      mote.gy = gy + Math.sin(angle) * radius;
      mote.z = groundZ + this.rng.range(0, 0.3);
      mote.maxLife = mote.life = this.rng.range(0.5, 0.9);
      mote.scale = this.rng.range(0.7, 1.4);
      mote.fade = true;
      mote.fadeTail = 0.3;
      mote.tint = this.rng.bool(0.5) ? tint : 0xffffff;
    }
  }

  /**
   * The flash of something passing through the aperture.
   *
   * Short and bright, at the ship's belly rather than on the ground: the beat
   * this marks is the moment the hold gains a person, and the hold is up there.
   */
  spawnIngest(gx: number, gy: number, z: number, tint: number): void {
    const flash = this.spawn();
    flash.mode = ParticleMode.Animated;
    flash.frames = [this.fx.spark];
    flash.gx = gx;
    flash.gy = gy;
    flash.z = z;
    flash.maxLife = flash.life = 0.22;
    flash.scale = 2.5;
    flash.scaleTo = 7;
    flash.fade = true;
    flash.tint = tint;

    for (let i = 0; i < 5; i++) {
      const spark = this.spawn();
      spark.mode = ParticleMode.Ballistic;
      spark.frames = [this.fx.spark];
      spark.gx = gx + this.rng.range(-0.2, 0.2);
      spark.gy = gy + this.rng.range(-0.2, 0.2);
      spark.z = z;
      spark.vz = this.rng.range(-3, 1);
      spark.maxLife = spark.life = this.rng.range(0.2, 0.4);
      spark.scale = this.rng.range(0.5, 0.9);
      spark.fade = true;
      spark.tint = tint;
    }
  }

  /**
   * A man goes down: dust, and a low red pool that says where he is.
   *
   * Deliberately quiet. The loud part of this mechanic is the *save*, and a
   * casualty that announced itself as loudly as a revive would spend the beat
   * before the beat that matters. What this has to do is mark a position
   * clearly enough that a viewer can watch a medic run to it.
   */
  spawnCasualty(gx: number, gy: number, z: number): void {
    const pool = this.spawn();
    pool.mode = ParticleMode.Animated;
    pool.frames = [this.fx.shockRing];
    pool.gx = gx;
    pool.gy = gy;
    pool.z = z + 0.03;
    pool.maxLife = pool.life = 0.5;
    pool.scale = 0.3;
    pool.scaleTo = 1.1;
    pool.fade = true;
    pool.tint = CASUALTY_RED;

    for (let i = 0; i < 4; i++) {
      const dust = this.spawn();
      dust.mode = ParticleMode.Ballistic;
      dust.frames = this.fx.smoke;
      dust.gx = gx + this.rng.range(-0.3, 0.3);
      dust.gy = gy + this.rng.range(-0.3, 0.3);
      dust.z = z;
      dust.vz = this.rng.range(0.4, 1.2);
      dust.maxLife = dust.life = this.rng.range(0.5, 0.9);
      dust.scale = this.rng.range(0.5, 0.9);
      dust.fade = true;
    }
  }

  /**
   * He is back on his feet, and this is the moment the tier is sold on.
   *
   * A gold ring snapping outward and a cross rising off it — the same gold as
   * the medic's helmet and the summon that dropped him, so "somebody paid for
   * this" is one visual idea rather than three. Loud on purpose: a save is the
   * only thing in the game that takes a casualty back off the board, and it has
   * to be visible from the other side of the map.
   */
  spawnRevive(gx: number, gy: number, z: number): void {
    const ring = this.spawn();
    ring.mode = ParticleMode.Animated;
    ring.frames = [this.fx.shockRing];
    ring.gx = gx;
    ring.gy = gy;
    ring.z = z + 0.05;
    ring.maxLife = ring.life = 0.45;
    ring.scale = 0.25;
    ring.scaleTo = 2.2;
    ring.fade = true;
    ring.tint = MEDIC_GOLD;

    // The cross: four motes leaving in the cardinal directions plus one
    // climbing, which reads as a cross without needing a cross texture.
    for (let i = 0; i < 4; i++) {
      const arm = this.spawn();
      const angle = (i / 4) * Math.PI * 2;
      arm.mode = ParticleMode.Ballistic;
      arm.frames = [this.fx.spark];
      arm.gx = gx;
      arm.gy = gy;
      arm.z = z + 0.6;
      arm.vx = Math.cos(angle) * 1.6;
      arm.vy = Math.sin(angle) * 1.6;
      arm.vz = 0.4;
      arm.maxLife = arm.life = 0.4;
      arm.scale = 1;
      arm.fade = true;
      arm.tint = MEDIC_GOLD;
    }
    const rise = this.spawn();
    rise.mode = ParticleMode.Ballistic;
    rise.frames = [this.fx.spark];
    rise.gx = gx;
    rise.gy = gy;
    rise.z = z;
    rise.vz = 4.5;
    rise.maxLife = rise.life = 0.55;
    rise.scale = 1.6;
    rise.fade = true;
    rise.tint = 0xfff6dc;
  }

  /** The ground-level half of a pod landing, for callers that own the crater. */
  spawnDropPodShock(gx: number, gy: number): void {
    this.spawnExplosion(gx, gy, 0.1, 1.6);
  }

  /**
   * One ember coming off something that is running hot.
   *
   * Rises, slows, and goes out. Deliberately the smallest possible effect — the
   * frenzy budget is spent across a whole army rather than per soldier, so this
   * has to be worth spawning on its own and cheap enough to spawn constantly.
   */
  spawnEmber(gx: number, gy: number, z: number, intensity: number): void {
    const p = this.spawn();
    p.mode = ParticleMode.Ballistic;
    p.frames = [this.fx.spark];
    p.gx = gx + this.rng.range(-0.25, 0.25);
    p.gy = gy + this.rng.range(-0.25, 0.25);
    p.z = z;
    p.vx = this.rng.range(-0.35, 0.35);
    p.vy = this.rng.range(-0.35, 0.35);
    // Enough lift to clear the figure, not enough to escape it.
    p.vz = this.rng.range(2.6, 4.4);
    p.maxLife = p.life = this.rng.range(0.4, 0.8);
    p.scale = this.rng.range(0.5, 0.95) * (0.6 + intensity * 0.4);
    p.scaleTo = 0.15;
    p.fade = true;
    p.tint = this.rng.bool(0.4) ? 0xffd27a : 0xff8c1a;
  }

  /**
   * A round failing to get through: the shield flares and the shot sparks off.
   *
   * The whole of IRON WALL, visually. The bubble on its own says a unit is
   * protected; this says the protection is *working*, which is the thing an
   * audience can actually count. Spawned only where something was struck, so a
   * quiet army costs nothing and a firefight lights up.
   *
   * @param heavy the round would have killed without the shield — a bigger
   *   flare and a shower rather than a spark, because that is the moment the
   *   gift paid for itself.
   */
  spawnShieldHit(target: SimEntity, source: SimEntity | null, heavy: boolean): boolean {
    if (!this.spendShieldHit(heavy)) return false;

    const cx = target.centreX;
    const cy = target.centreY;
    let nx = source ? source.centreX - cx : 0;
    let ny = source ? source.centreY - cy : 0;
    const length = Math.hypot(nx, ny);
    if (length > 0.001) {
      nx /= length;
      ny /= length;
    } else {
      const angle = this.rng.range(0, Math.PI * 2);
      nx = Math.cos(angle);
      ny = Math.sin(angle);
    }

    /*
     * Put the flare on the face the round reached, not in the unit's middle.
     * That half-tile is the difference between "blue explosion" and a visible
     * projectile bouncing off a surface.
     */
    const face = Math.max(0.38, target.hitRadius * 0.9);
    const gx = cx + nx * face;
    const gy = cy + ny * face;
    const z = target.z + target.groundElevation
      + Math.max(0.38, Math.min(0.85, target.hitRadius * 0.75));

    const flare = this.spawn();
    flare.mode = ParticleMode.Animated;
    flare.frames = [this.fx.spark];
    flare.gx = gx; flare.gy = gy; flare.z = z;
    flare.maxLife = flare.life = heavy ? 0.26 : 0.15;
    flare.scale = heavy ? 3 : 1.8;
    flare.scaleTo = heavy ? 7 : 3.6;
    flare.fade = true;
    flare.tint = heavy ? SHIELD_CORE : SHIELD_STEEL;

    /*
     * The ripple: a ring expanding across the surface of the bubble rather than
     * out along the ground, so it reads as the skin of something taking a hit.
     */
    const ripple = this.spawn();
    ripple.mode = ParticleMode.Animated;
    ripple.frames = [this.fx.shockRing];
    ripple.gx = gx; ripple.gy = gy; ripple.z = z;
    ripple.maxLife = ripple.life = heavy ? 0.34 : 0.2;
    ripple.scale = 0.3;
    ripple.scaleTo = heavy ? 1.5 : 0.9;
    ripple.fade = true;
    ripple.tint = SHIELD_STEEL;

    /*
     * One crisp ricochet gives the burst a direction. The fragments below then
     * support it; without this line their random spray reads as an impact, not a
     * round being sent back.
     */
    const ricochet = heavy ? 1.05 : 0.62;
    const sideways = this.rng.range(-0.28, 0.28);
    this.spawnTracer(
      gx, gy, z,
      gx + nx * ricochet - ny * sideways,
      gy + ny * ricochet + nx * sideways,
      z + (heavy ? 0.28 : 0.14),
      heavy,
      SHIELD_CORE,
    );

    // Deflected fragments, thrown back toward the incoming fire rather than 360°.
    const shards = heavy ? 7 : 3;
    const incoming = Math.atan2(ny, nx);
    for (let i = 0; i < shards; i++) {
      const p = this.spawn();
      p.mode = ParticleMode.Ballistic;
      p.frames = [this.fx.spark];
      const angle = incoming + this.rng.range(-0.72, 0.72);
      p.gx = gx; p.gy = gy; p.z = z;
      p.vx = Math.cos(angle) * this.rng.range(1, 2.8);
      p.vy = Math.sin(angle) * this.rng.range(1, 2.8);
      p.vz = this.rng.range(1.8, 4.5);
      p.maxLife = p.life = this.rng.range(0.16, 0.32);
      p.scale = this.rng.range(0.45, 0.9);
      p.fade = true;
      p.tint = this.rng.bool(0.35) ? SHIELD_CORE : SHIELD_STEEL;
    }
    return true;
  }

  private spendShieldHit(heavy: boolean): boolean {
    if (this.shieldHitTokens >= 1) {
      this.shieldHitTokens -= 1;
      return true;
    }
    if (heavy && this.shieldHeavyTokens >= 1) {
      this.shieldHeavyTokens -= 1;
      return true;
    }
    return false;
  }

  /**
   * A rank of boots hitting the ground: dust driven outward, not upward.
   *
   * The distinction is the whole character of the effect. Dust that rises is an
   * explosion; dust that runs along the ground away from the impact is weight
   * arriving, which is what twenty men landing on a beat actually is. Nothing
   * here glows, and nothing is tinted anything but dirt — this gift's entire
   * claim is quantity, and any energy colour would read as enhancement.
   *
   * @param bodies how many landed on this beat; a short rank kicks up less.
   */
  spawnBootFall(gx: number, gy: number, bodies: number): void {
    const weight = Math.max(1, bodies) / 5;

    // The ring the rank pushes out from under itself.
    const wave = this.spawn();
    wave.mode = ParticleMode.Animated;
    wave.frames = [this.fx.shockRing];
    wave.gx = gx; wave.gy = gy; wave.z = 0.04;
    wave.maxLife = wave.life = 0.5;
    wave.scale = 0.5;
    wave.scaleTo = 3.4 * weight;
    wave.fade = true;
    wave.tint = MARCH_DUST;

    const puffs = Math.round(7 * weight);
    for (let i = 0; i < puffs; i++) {
      const angle = (i / puffs) * Math.PI * 2 + this.rng.range(-0.3, 0.3);
      const p = this.spawn();
      p.mode = ParticleMode.Ballistic;
      p.frames = this.fx.dust;
      p.gx = gx; p.gy = gy; p.z = 0.08;
      const push = this.rng.range(1.6, 3.6) * weight;
      p.vx = Math.cos(angle) * push;
      p.vy = Math.sin(angle) * push;
      // Barely any lift: it rolls outward and settles rather than blooming.
      p.vz = this.rng.range(0.4, 1.3);
      p.maxLife = p.life = this.rng.range(0.7, 1.25);
      p.scale = this.rng.range(0.8, 1.4);
      p.fade = true;
      p.fadeTail = 0.7;
      p.tint = this.rng.bool(0.35) ? MARCH_BONE : MARCH_DUST;
    }
  }

  /**
   * A titan planting its feet: two heavy impacts and the ground giving.
   *
   * The gold summon says "somebody paid for this" and every gift already has
   * it. This says *weight*, which is the one thing the mech tier promises and
   * the one thing a flash of light cannot carry — so it plays over the top of
   * the summon rather than instead of it: light, then forty tons landing in it.
   *
   * Two footfalls a beat apart, because a thing with legs arrives in steps. One
   * simultaneous thump is a drop; two staggered ones is a stride.
   */
  spawnTitanArrival(gx: number, gy: number, z: number): void {
    for (let step = 0; step < 2; step++) {
      // Offset either side of the centre: left foot, then right.
      const ox = step === 0 ? -0.5 : 0.5;
      const oy = step === 0 ? 0.35 : -0.35;
      this.pending.push({
        delay: step * 0.26,
        run: () => {
          const wave = this.spawn();
          wave.mode = ParticleMode.Animated;
          wave.frames = [this.fx.shockRing];
          wave.gx = gx + ox; wave.gy = gy + oy; wave.z = z + 0.05;
          wave.maxLife = wave.life = 0.45;
          wave.scale = 0.7;
          wave.scaleTo = 4.6;
          wave.fade = true;
          wave.tint = 0xc9b48a;

          // Dust driven out from under the foot, low and fast.
          for (let i = 0; i < 9; i++) {
            const angle = (i / 9) * Math.PI * 2 + this.rng.range(-0.25, 0.25);
            const d = this.spawn();
            d.mode = ParticleMode.Ballistic;
            d.frames = this.fx.dust;
            d.gx = gx + ox; d.gy = gy + oy; d.z = z + 0.1;
            const push = this.rng.range(2.2, 4.4);
            d.vx = Math.cos(angle) * push;
            d.vy = Math.sin(angle) * push;
            d.vz = this.rng.range(0.6, 2);
            d.maxLife = d.life = this.rng.range(0.6, 1.1);
            d.scale = this.rng.range(1, 1.7);
            d.fade = true;
            d.fadeTail = 0.6;
          }

          // Debris kicked loose by something that heavy setting down.
          for (let i = 0; i < 5; i++) {
            const angle = this.rng.range(0, Math.PI * 2);
            const p = this.spawn();
            p.mode = ParticleMode.Ballistic;
            p.frames = [this.rng.pick(this.fx.debris)];
            p.gx = gx + ox; p.gy = gy + oy; p.z = z + 0.2;
            p.vx = Math.cos(angle) * this.rng.range(1, 2.6);
            p.vy = Math.sin(angle) * this.rng.range(1, 2.6);
            p.vz = this.rng.range(2.5, 6);
            p.maxLife = p.life = this.rng.range(0.5, 0.9);
            p.scale = this.rng.range(0.8, 1.3);
            p.fade = true;
          }
        },
      });
    }
  }

  /**
   * One foot of a walker planting. Small, frequent, and cheap by construction.
   *
   * A mech takes a step roughly twice a second for its whole life, so this is
   * the one effect on a titan that has to cost almost nothing — a ring and four
   * puffs, no debris, no staged follow-up. The weight comes from it happening
   * *every step*, not from any single one being loud.
   */
  spawnFootfall(gx: number, gy: number, z: number): void {
    const ring = this.spawn();
    ring.mode = ParticleMode.Animated;
    ring.frames = [this.fx.shockRing];
    ring.gx = gx; ring.gy = gy; ring.z = z + 0.03;
    ring.maxLife = ring.life = 0.3;
    ring.scale = 0.35;
    ring.scaleTo = 1.5;
    ring.fade = true;
    ring.tint = 0xb9a98c;

    for (let i = 0; i < 4; i++) {
      const angle = this.rng.range(0, Math.PI * 2);
      const p = this.spawn();
      p.mode = ParticleMode.Ballistic;
      p.frames = this.fx.dust;
      p.gx = gx; p.gy = gy; p.z = z + 0.05;
      p.vx = Math.cos(angle) * this.rng.range(0.5, 1.4);
      p.vy = Math.sin(angle) * this.rng.range(0.5, 1.4);
      p.vz = this.rng.range(0.3, 1);
      p.maxLife = p.life = this.rng.range(0.35, 0.6);
      p.scale = this.rng.range(0.5, 0.85);
      p.fade = true;
    }
  }

  /**
   * A walker going over: a stagger, then the whole machine hitting the ground.
   *
   * Deliberately a different death from the vehicle cook-off. A tank brews up
   * where it stands and the spectacle is the fire; a walker has *height*, and
   * the spectacle is the height being lost — so this is staged as a fall rather
   * than a detonation, and the biggest beat is the impact at the end rather than
   * the first frame.
   *
   * The falling body damages nothing. It is a picture, and a machine that killed
   * things by dying would be a stat the tier is not allowed to have.
   */
  spawnTopple(gx: number, gy: number, z: number, facing: number): void {
    // The direction it goes over: broadly the way it was walking.
    const fallX = Math.cos(facing) * 0.9;
    const fallY = Math.sin(facing) * 0.9;

    // Sparks and venting as the knee buckles, before anything hits.
    for (let i = 0; i < 6; i++) {
      const p = this.spawn();
      p.mode = ParticleMode.Ballistic;
      p.frames = [this.fx.spark];
      p.gx = gx; p.gy = gy; p.z = z + this.rng.range(0.4, 1.1);
      p.vx = this.rng.range(-1.2, 1.2);
      p.vy = this.rng.range(-1.2, 1.2);
      p.vz = this.rng.range(1, 3.5);
      p.maxLife = p.life = this.rng.range(0.3, 0.6);
      p.scale = this.rng.range(0.5, 1);
      p.fade = true;
      p.tint = 0xe0952a;
    }

    /*
     * The slam, a beat later and offset the way it fell.
     *
     * Staged through `pending` so the fall has a duration a viewer can watch —
     * the whole point of a topple over a cook-off is that something with height
     * takes a moment to reach the ground.
     */
    this.pending.push({
      delay: 0.55,
      run: () => {
        const ix = gx + fallX;
        const iy = gy + fallY;
        const wave = this.spawn();
        wave.mode = ParticleMode.Animated;
        wave.frames = [this.fx.shockRing];
        wave.gx = ix; wave.gy = iy; wave.z = z + 0.05;
        wave.maxLife = wave.life = 0.55;
        wave.scale = 0.8;
        wave.scaleTo = 6.5;
        wave.fade = true;
        wave.tint = 0xb9a98c;

        this.spawnExplosion(ix, iy, z + 0.2, 2.2);
        for (let i = 0; i < 14; i++) {
          const angle = (i / 14) * Math.PI * 2 + this.rng.range(-0.25, 0.25);
          const d = this.spawn();
          d.mode = ParticleMode.Ballistic;
          d.frames = i % 2 === 0 ? this.fx.dust : [this.rng.pick(this.fx.debris)];
          d.gx = ix; d.gy = iy; d.z = z + 0.15;
          const push = this.rng.range(1.8, 4.4);
          d.vx = Math.cos(angle) * push;
          d.vy = Math.sin(angle) * push;
          d.vz = this.rng.range(1, 5);
          d.maxLife = d.life = this.rng.range(0.6, 1.2);
          d.scale = this.rng.range(0.8, 1.4);
          d.fade = true;
        }
        // Secondary detonations after it is down, sparse and unhurried.
        for (const beat of [0.3, 0.7]) {
          this.pending.push({
            delay: beat,
            run: () => this.spawnExplosion(
              ix + this.rng.range(-0.5, 0.5), iy + this.rng.range(-0.5, 0.5), z + 0.2, 0.9,
            ),
          });
        }
        for (let i = 0; i < 4; i++) {
          this.pending.push({ delay: 0.2 + i * 0.4, run: () => this.spawnWreckSmoke(ix, iy, z) });
        }
      },
    });
  }

  /**
   * One spark off a machine that has lost its power.
   *
   * Short, small and cyan — the electrical cousin of the frenzy ember, and
   * budgeted the same way for the same reason. Falls rather than rises: this is
   * something shorting out and dropping, not something burning.
   */
  spawnEmpSpark(gx: number, gy: number, z: number): void {
    const p = this.spawn();
    p.mode = ParticleMode.Ballistic;
    p.frames = [this.fx.spark];
    p.gx = gx + this.rng.range(-0.3, 0.3);
    p.gy = gy + this.rng.range(-0.3, 0.3);
    p.z = z;
    p.vx = this.rng.range(-0.5, 0.5);
    p.vy = this.rng.range(-0.5, 0.5);
    p.vz = this.rng.range(0.4, 1.8);
    p.maxLife = p.life = this.rng.range(0.18, 0.36);
    p.scale = this.rng.range(0.5, 0.9);
    p.scaleTo = 0.15;
    p.fade = true;
    p.tint = this.rng.bool(0.4) ? 0xeafbff : 0x4de3ff;
  }


  /**
   * A column of ash rising out of the ground, for a man to stand up out of.
   *
   * The opposite gesture to `spawnAbduction` in every respect that can be seen:
   * that one is white-green and lifts a body into the sky, this one is grave
   * grey and rises off the earth so a body can come up out of it. The two tiers
   * sit next to each other in the table and the contrast is the point.
   *
   * The single warm light is an ember, not a fire. It is the only saturated
   * colour in the effect and it exists so the column reads as a candle over a
   * grave rather than as a building burning down.
   *
   * @param heavy false past the concurrency ceiling: the same shape, fewer
   *   particles. A column always plays — the ceremony must not silently skip a
   *   man — but a chain of musters must not become a grey wall either.
   */
  spawnAshColumn(gx: number, gy: number, z: number): void {
    const heavy = this.ash < MAX_ASH;
    if (heavy) {
      this.ash++;
      this.pending.push({ delay: ASH_SECONDS, run: () => { this.ash--; } });
    }

    /*
     * The column itself: thin streaks side by side, the same construction the
     * summon pillar and the abduction beam use, because streak mode scales
     * along its length only and a single one reads as a line rather than a
     * volume. Grey against a pale shroud edge, lit from nowhere in particular.
     */
    const streaks = heavy ? 5 : 3;
    for (let i = 0; i < streaks; i++) {
      const offset = (i - (streaks - 1) / 2) * 0.06;
      const column = this.spawn();
      column.mode = ParticleMode.Streak;
      column.frames = [this.fx.beamWhite];
      column.gx = gx + offset;
      column.gy = gy - offset;
      column.z = z + 0.75;
      column.rotation = -Math.PI / 2;
      column.scale = this.rng.range(9, 13);
      column.maxLife = column.life = ASH_SECONDS;
      column.fade = true;
      column.fadeTail = 0.4;
      column.tint = i % 2 === 0 ? GRAVE_ASH : PALE_SHROUD;
    }

    // Turned earth at the foot of it — the ground opening rather than scorching.
    const ring = this.spawn();
    ring.mode = ParticleMode.Animated;
    ring.frames = [this.fx.shockRing];
    ring.gx = gx; ring.gy = gy; ring.z = z + 0.04;
    ring.maxLife = ring.life = ASH_SECONDS * 1.3;
    ring.scale = 0.3;
    ring.scaleTo = 1.5;
    ring.fade = true;
    ring.tint = TURNED_EARTH;

    /*
     * Ash drifting *upward*, slowly.
     *
     * Slow is the whole character of this gift. Every other arrival in the game
     * is fast — pods slam, dust punches out, beams snap. These rise at walking
     * pace and the difference is the entire tonal separation.
     */
    const motes = heavy ? 9 : 4;
    for (let i = 0; i < motes; i++) {
      const mote = this.spawn();
      mote.mode = ParticleMode.Ballistic;
      mote.frames = [this.fx.spark];
      mote.gx = gx + this.rng.range(-0.32, 0.32);
      mote.gy = gy + this.rng.range(-0.32, 0.32);
      mote.z = z + this.rng.range(0, 0.4);
      mote.vz = this.rng.range(1.4, 3.2);
      mote.maxLife = mote.life = this.rng.range(0.5, 1.05);
      mote.scale = this.rng.range(0.5, 1);
      mote.fade = true;
      mote.tint = this.rng.bool(0.25) ? PALE_SHROUD : GRAVE_ASH;
    }

    // The one warm light, held low in the column. A candle, not a fire.
    const ember = this.spawn();
    ember.mode = ParticleMode.Animated;
    ember.frames = [this.fx.spark];
    ember.gx = gx; ember.gy = gy; ember.z = z + 0.5;
    ember.maxLife = ember.life = ASH_SECONDS * 1.6;
    ember.scale = 2.6;
    ember.scaleTo = 0.8;
    ember.fade = true;
    ember.tint = EMBER_GOLD;
  }

  spawnDust(gx: number, gy: number, z: number): void {
    const p = this.spawn();
    p.mode = ParticleMode.Animated;
    p.frames = this.fx.dust;
    p.gx = gx + this.rng.range(-0.2, 0.2);
    p.gy = gy + this.rng.range(-0.2, 0.2);
    p.z = z;
    p.maxLife = p.life = 0.4;
    p.scale = 1;
    p.fade = true;
  }

  spawnEmp(gx: number, gy: number, z: number, radius: number): void {
    const p = this.spawn();
    p.mode = ParticleMode.Animated;
    p.frames = this.fx.emp;
    p.gx = gx; p.gy = gy; p.z = z;
    p.maxLife = p.life = 0.09 * this.fx.emp.length;
    p.scale = radius / 4;
    p.fade = false;
  }

  spawnRepairSpark(entity: SimEntity): void {
    const p = this.spawn();
    p.mode = ParticleMode.Ballistic;
    p.frames = [this.fx.dot];
    p.gx = entity.centreX + this.rng.range(-0.3, 0.3);
    p.gy = entity.centreY + this.rng.range(-0.3, 0.3);
    p.z = entity.z + 0.4;
    p.vz = 1.6;
    p.maxLife = p.life = 0.45;
    p.scale = 2;
    p.sprite.tint = 0x7fe08a;
  }

  spawnCrush(gx: number, gy: number, z: number): void {
    for (let i = 0; i < 4; i++) {
      const p = this.spawn();
      p.mode = ParticleMode.Ballistic;
      p.frames = [this.fx.dot];
      p.gx = gx; p.gy = gy; p.z = z + 0.2;
      const a = this.rng.range(0, Math.PI * 2);
      p.vx = Math.cos(a) * 1.4;
      p.vy = Math.sin(a) * 1.4;
      p.vz = this.rng.range(1, 3);
      p.maxLife = p.life = 0.5;
      p.scale = 2;
      p.sprite.tint = 0x6b1f1f;
    }
  }

  /** Persistent smoke column for a burning wreck. */
  spawnWreckSmoke(gx: number, gy: number, z: number): void {
    const p = this.spawn();
    p.mode = ParticleMode.Animated;
    p.frames = this.fx.smoke;
    p.gx = gx + this.rng.range(-0.25, 0.25);
    p.gy = gy + this.rng.range(-0.25, 0.25);
    p.z = z;
    p.vz = 1.2;
    p.maxLife = p.life = 1.1;
    p.scale = 0.8;
    p.fade = true;
  }

  update(dt: number): void {
    this.shieldHitTokens = Math.min(
      SHIELD_HIT_BURST,
      this.shieldHitTokens + SHIELD_HITS_PER_SECOND * dt,
    );
    this.shieldHeavyTokens = Math.min(
      SHIELD_HEAVY_RESERVE,
      this.shieldHeavyTokens + SHIELD_HEAVY_PER_SECOND * dt,
    );
    this.overclockExitTokens = Math.min(
      OVERCLOCK_EXIT_BURST,
      this.overclockExitTokens + OVERCLOCK_EXITS_PER_SECOND * dt,
    );

    for (let i = this.pending.length - 1; i >= 0; i--) {
      const staged = this.pending[i];
      staged.delay -= dt;
      if (staged.delay > 0) continue;
      this.pending.splice(i, 1);
      staged.run();
    }

    const items = this.active.items;
    for (let i = items.length - 1; i >= 0; i--) {
      const p = items[i];
      p.life -= dt;
      if (p.life <= 0 || !p.frames) {
        this.recycle(i);
        continue;
      }

      const t = 1 - p.life / p.maxLife;

      if (p.mode === ParticleMode.Ballistic) {
        p.vz -= 26 * dt;
        p.gx += p.vx * dt;
        p.gy += p.vy * dt;
        p.z = Math.max(0, p.z + p.vz * dt);
      } else if (p.mode === ParticleMode.Converge) {
        /*
         * Cubed rather than linear, so the mote drifts at first and then rushes
         * the last of the distance.
         *
         * This is the one place in the codebase where accelerating *into* the
         * end of a move is right: everywhere else motion eases out because it is
         * arriving somewhere the eye is already looking, but a charge-up is
         * anticipation, and anticipation that slows down at the end reads as
         * running out of energy rather than building it.
         */
        const k = t * t * t;
        const radius = p.orbitRadius * (1 - k);
        const angle = p.orbitAngle + CHARGE_SPIN * k;
        p.gx = p.toX + Math.cos(angle) * radius;
        p.gy = p.toY + Math.sin(angle) * radius;
        p.z = p.toZ + p.orbitLift * (1 - k);
      } else if (p.vz !== 0) {
        p.z += p.vz * dt;
      }
      const frameIdx = p.frameSpan > 0
        ? Math.min(p.frames.length - 1, Math.floor((p.maxLife - p.life) / p.frameSpan))
        : Math.min(p.frames.length - 1, Math.floor(t * p.frames.length));
      p.sprite.texture = p.frames[frameIdx];

      const screen = gridToScreen(p.gx, p.gy, p.z);
      p.sprite.position.set(Math.round(screen.x), Math.round(screen.y));
      p.sprite.rotation = p.rotation;
      p.sprite.tint = p.tint;
      p.sprite.zIndex = depthKey(p.gx, p.gy, Layer.Effect);

      const size = p.scaleTo >= 0 ? p.scale + (p.scaleTo - p.scale) * t : p.scale;
      if (p.mode === ParticleMode.Streak || p.mode === ParticleMode.Beam) {
        p.sprite.scale.set(size, p.beamWidth);
      } else {
        p.sprite.scale.set(size);
      }
      p.sprite.alpha = !p.fade ? 1
        : p.fadeTail > 0 ? Math.min(1, p.life / p.fadeTail)
          : Math.max(0, 1 - t);
    }
  }

  private recycle(index: number): void {
    const p = this.active.items[index];
    p.sprite.removeFromParent();
    p.sprite.tint = 0xffffff;
    p.sprite.anchor.set(0.5, 0.5);
    this.active.removeAt(index);
    this.pool.release(p);
  }

  clear(): void {
    while (this.active.length > 0) this.recycle(this.active.length - 1);
    // Anything left queued across a match boundary would land on the new map, at
    // coordinates that meant something on the old one.
    this.pending.length = 0;
    this.shieldHitTokens = SHIELD_HIT_BURST;
    this.shieldHeavyTokens = SHIELD_HEAVY_RESERVE;
    this.overclockExitTokens = OVERCLOCK_EXIT_BURST;
  }

  get liveCount(): number { return this.active.length; }

  /** Live particles, for the replay tape to snapshot each tick. */
  get liveList(): readonly { gx: number; gy: number; z: number; sprite: Sprite }[] {
    return this.active.items;
  }
}
