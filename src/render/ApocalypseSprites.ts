/**
 * The apocalypse's textures, baked the moment the launch is detected.
 *
 * ## Why these are not in the main sprite bake
 *
 * Every other texture in the game is baked at load, because every match uses
 * them. This set is used by roughly none of them: a match ends this way only
 * when somebody spends 25,999 coins, and making every viewer on every device
 * pay a third of a megapixel of bake cost at boot for a thing that will almost
 * never happen is the wrong trade.
 *
 * So the bake is lazy, and the timeline has a hole in it exactly the right
 * shape. The sequence opens with 0.8 seconds of the HUD corrupting into an
 * emergency card — a full-screen effect that hides a frame hitch better than
 * anything else in the product — and the first texture is not needed until the
 * warhead appears at T+2.5. There is no better moment in the game to spend ten
 * milliseconds.
 *
 * ## Deterministic
 *
 * Seeded from the match seed, so four pages watching the same war bake the same
 * ash, the same fractures and the same tumble. Nothing about this set crosses
 * the wire.
 */
import { Texture } from 'pixi.js';
import { RNG } from '../core/RNG';
import {
  TUMBLE_FRAMES, drawAshGeyser, drawContrail, drawDriftChunk, drawFalloutTile,
  drawFireball, drawGlassSpire, drawHazardStripe, drawMushroomCap, drawMushroomStem,
  drawMutantGrowth, drawRiftTear, drawShadow, drawSkirt, drawTrefoil, drawTumble,
  drawWarhead, drawWilsonRing, drawZombie, SHAMBLE_FRAMES, type ShadowKind,
} from './sprites/apocalypse';

/** Roll positions baked for the mushroom cap. Six lobes divide evenly into eight. */
export const CAP_FRAMES = 8;
/** Dispersal stages baked for one contrail segment. */
export const CONTRAIL_STAGES = 5;
/** Growth stages baked for the glass spires and the mutant flora. */
export const GROWTH_STAGES = 4;
/** Flicker variants baked for a rift tear. */
export const RIFT_VARIANTS = 4;
/** Frames in the ash geyser's cycle. */
export const GEYSER_FRAMES = 6;
/** Distinct zombie builds. Three is enough that a crowd does not read as clones. */
export const ZOMBIE_VARIANTS = 3;

/**
 * How far a shadow leans, by bucket.
 *
 * Five, not a continuum: a shadow is sheared by whole pixels per row, and
 * offering thirty intermediate leans would be offering twenty-five that round
 * to one of these anyway. The view picks a bucket from the direction of the
 * epicentre and flips the sprite in X for the other half of the compass, which
 * is what makes a field of them all point the same way.
 */
export const SHADOW_LEANS = [0, 0.15, 0.32, 0.5, 0.72] as const;

const SHADOW_KINDS: readonly ShadowKind[] = [
  'infantry', 'vehicle', 'mech', 'aircraft', 'structure',
];

/** The size the mushroom is authored at. The view scales down from here. */
export const CAP_W = 192;
export const CAP_H = 96;
export const STEM_W = 64;
export const STEM_H = 176;

export class ApocalypseSprites {
  /** The falling casing, one texture per tumble attitude. */
  readonly warhead: Texture[] = [];
  /** One contrail segment, from fresh to dispersed. */
  readonly contrail: Texture[] = [];
  /** The fireball, palette-cycled. */
  readonly fireball: Texture[] = [];
  /** The column, palette-cycled so the heat runs up it. */
  readonly stem: Texture[] = [];
  /** The cap, one texture per position of the toroidal roll. */
  readonly cap: Texture[] = [];
  readonly skirt: Texture;
  readonly wilson: Texture;
  /** `[kind][lean bucket]`. See {@link SHADOW_LEANS}. */
  readonly shadows = new Map<ShadowKind, Texture[]>();
  /** Launched debris, one texture per tumble attitude. */
  readonly tumble: Texture[] = [];
  /** Rubble that lifted off the ground and stayed up. */
  readonly drift: Texture[] = [];
  /** Glass spires, by growth stage. */
  readonly spire: Texture[] = [];
  /** `[variant][…]` — rift tears flicker between variants rather than animating. */
  readonly rift: Texture[] = [];
  readonly geyser: Texture[] = [];
  /** Mutant flora, `[variant * GROWTH_STAGES + stage]`. */
  readonly growth: Texture[] = [];
  /** One seamless tile of falling ash, scrolled in screen space. */
  readonly fallout: Texture;
  readonly trefoil: Texture;
  readonly hazard: Texture;
  /**
   * The dead, walking. `[variant * SHAMBLE_FRAMES + frame]`.
   *
   * Three builds so a crowd is not one figure repeated, four frames each. See
   * `drawZombie` for why these are anomalies rather than units.
   */
  readonly zombie: Texture[] = [];

  private constructor(seed: number) {
    const rng = new RNG(seed ^ 0x4e554b45);

    for (let f = 0; f < TUMBLE_FRAMES; f++) {
      this.warhead.push(drawWarhead(f).toTexture());
      this.tumble.push(drawTumble(13, f, rng.fork(f + 1)).toTexture());
      this.drift.push(drawDriftChunk(11, f, rng.fork(f + 41)).toTexture());
    }
    for (let s = 0; s < CONTRAIL_STAGES; s++) {
      this.contrail.push(drawContrail(s / (CONTRAIL_STAGES - 1)).toTexture());
    }

    for (const frame of drawFireball(96, rng.fork(7))) this.fireball.push(frame.toTexture());
    for (const frame of drawMushroomStem(STEM_W, STEM_H, rng.fork(13))) {
      this.stem.push(frame.toTexture());
    }
    for (const frame of drawMushroomCap(CAP_W, CAP_H, CAP_FRAMES, rng.fork(17))) {
      this.cap.push(frame.toTexture());
    }
    this.skirt = drawSkirt(256, 56, rng.fork(23)).toTexture();
    this.wilson = drawWilsonRing(256, 72).toTexture();

    for (const kind of SHADOW_KINDS) {
      const leans: Texture[] = [];
      for (const lean of SHADOW_LEANS) leans.push(drawShadow(kind, lean).toTexture());
      this.shadows.set(kind, leans);
    }

    for (let s = 0; s < GROWTH_STAGES; s++) {
      const grown = (s + 1) / GROWTH_STAGES;
      this.spire.push(drawGlassSpire(26, 44, grown, rng.fork(100 + s)).toTexture());
    }
    for (let v = 0; v < RIFT_VARIANTS; v++) {
      this.rift.push(drawRiftTear(56, v, rng.fork(200 + v)).toTexture());
    }
    for (let f = 0; f < GEYSER_FRAMES; f++) {
      this.geyser.push(
        drawAshGeyser(28, 52, f / (GEYSER_FRAMES - 1), rng.fork(300 + f)).toTexture(),
      );
    }
    for (let v = 0; v < 3; v++) {
      for (let s = 0; s < GROWTH_STAGES; s++) {
        // The plant is authored at its full height and revealed by growth, so a
        // stalk does not change shape as it comes up — it comes up.
        const px = drawMutantGrowth(18, Math.max(6, Math.round(26 * (s + 1) / GROWTH_STAGES)),
          v, rng.fork(400 + v * 8 + s));
        this.growth.push(px.toTexture());
      }
    }

    for (let v = 0; v < ZOMBIE_VARIANTS; v++) {
      for (let f = 0; f < SHAMBLE_FRAMES; f++) {
        this.zombie.push(drawZombie(f, v).toTexture());
      }
    }

    this.fallout = drawFalloutTile(128, rng.fork(29)).toTexture();
    this.trefoil = drawTrefoil(96).toTexture();
    this.hazard = drawHazardStripe(32, 16).toTexture();
  }

  /**
   * Bake, once per page.
   *
   * Memoised on the seed: a match that somehow ended this way twice — it cannot,
   * but the guard is free — would reuse the same set rather than baking a second
   * one and leaking the first.
   */
  private static cached: { seed: number; set: ApocalypseSprites } | null = null;

  static bake(seed: number): ApocalypseSprites {
    if (ApocalypseSprites.cached?.seed === seed) return ApocalypseSprites.cached.set;
    const set = new ApocalypseSprites(seed);
    ApocalypseSprites.cached = { seed, set };
    return set;
  }

  /** One shamble frame for one build. */
  zombieFrame(variant: number, frame: number): Texture {
    const at = (variant % ZOMBIE_VARIANTS) * SHAMBLE_FRAMES + (frame % SHAMBLE_FRAMES);
    return this.zombie[at];
  }

  /** Growth textures for one flora variant, shortest first. */
  growthFor(variant: number): Texture[] {
    const at = (variant % 3) * GROWTH_STAGES;
    return this.growth.slice(at, at + GROWTH_STAGES);
  }
}
