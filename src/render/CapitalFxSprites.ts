/**
 * The capital ship's weapon effects, baked with the hull.
 *
 * Baked once per side, like the hull, because everything here that reaches the
 * ground carries the team's colour. Two sets at most, however many ships fly.
 *
 * Split from `CapitalSprites` because these are used by a *view* rather than by
 * the entity — the ship draws itself, and everything it fires is drawn in world
 * space around it by `CapitalView`. Same lazy bargain: nothing here is baked
 * until a mothership actually arrives, and the arrival's first two seconds are
 * where the hitch hides.
 */
import { Texture } from 'pixi.js';
import { RNG } from '../core/RNG';
import {
  BEAM_FRAMES, DRILL_FRAMES, MARK_FRAMES, RIPPLE_FRAMES,
  drawDrillBand, drawDrillMouth, drawGroundMark, drawHullDebris, drawHullShadow,
  drawDerelict, drawLanceBand, drawLanceFoot, drawShieldRipple, drawTractorCone,
} from './sprites/capitalfx';

/** How tall the tractor cone is baked before it is scaled to the real drop. */
export const CONE_H = 180;
/** Opening steps baked for the cone. */
export const CONE_STEPS = 4;
/** Hull pieces baked. */
export const DEBRIS_VARIANTS = 3;
/** Wrecks baked. Three is enough that two graves never look stamped. */
export const DERELICT_VARIANTS = 3;
/** The hull shadow's baked size, in world pixels. */
export const SHADOW_W = 300;
export const SHADOW_H = 120;

export class CapitalFxSprites {
  readonly lance: Texture[] = [];
  readonly lanceFoot: Texture[] = [];
  readonly drill: Texture[] = [];
  readonly drillMouth: Texture[] = [];
  readonly mark: Texture[] = [];
  readonly ripple: Texture[] = [];
  /** `[step * BEAM_FRAMES + frame]`. */
  readonly cone: Texture[] = [];
  readonly shadow: Texture;
  readonly debris: Texture[] = [];
  /** Wrecks, in a few shapes so a fleet's graves are not identical. */
  readonly derelict: Texture[] = [];

  private constructor(seed: number, accent: number) {
    const rng = new RNG((seed ^ 0x0fbea11) >>> 0);
    for (let f = 0; f < BEAM_FRAMES; f++) {
      this.lance.push(drawLanceBand(f, accent).toTexture());
      this.lanceFoot.push(drawLanceFoot(f, rng.fork(10 + f), accent).toTexture());
    }
    for (let f = 0; f < DRILL_FRAMES; f++) {
      this.drill.push(drawDrillBand(f, accent).toTexture());
      this.drillMouth.push(
        drawDrillMouth(f, rng.fork(40 + f), accent).toTexture(),
      );
    }
    for (let f = 0; f < MARK_FRAMES; f++) {
      this.mark.push(drawGroundMark(f, accent).toTexture());
    }
    for (let f = 0; f < RIPPLE_FRAMES; f++) {
      this.ripple.push(drawShieldRipple(f, accent).toTexture());
    }
    for (let s = 0; s < CONE_STEPS; s++) {
      for (let f = 0; f < BEAM_FRAMES; f++) {
        this.cone.push(
          drawTractorCone(CONE_H, (s + 1) / CONE_STEPS, f, accent).toTexture(),
        );
      }
    }
    this.shadow = drawHullShadow(SHADOW_W, SHADOW_H).toTexture();
    for (let v = 0; v < DEBRIS_VARIANTS; v++) {
      this.debris.push(drawHullDebris(v, rng.fork(80 + v)).toTexture());
    }
    for (let v = 0; v < DERELICT_VARIANTS; v++) {
      this.derelict.push(drawDerelict(rng.fork(120 + v)).toTexture());
    }
  }

  /**
   * One set per side, kept for as long as the page lives.
   *
   * Keyed on the accent rather than on the team id so the cache cannot be fooled
   * by a page that renumbers sides, and capped at two entries because there are
   * two sides. A match where only one side ever buys a ship bakes one set; a
   * match where both do bakes two, and a *third* ship on either side costs
   * nothing at all — which is the whole reason this is a cache and not a field
   * on the ship.
   */
  private static cached: { seed: number; accent: number; set: CapitalFxSprites }[] = [];

  static bake(seed: number, accent: number): CapitalFxSprites {
    const hit = CapitalFxSprites.cached.find(
      (c) => c.seed === seed && c.accent === accent,
    );
    if (hit) return hit.set;
    const set = new CapitalFxSprites(seed, accent);
    CapitalFxSprites.cached.push({ seed, accent, set });
    if (CapitalFxSprites.cached.length > 2) CapitalFxSprites.cached.shift();
    return set;
  }

  coneAt(open: number, frame: number): Texture {
    const s = Math.max(0, Math.min(CONE_STEPS - 1, Math.round(open * (CONE_STEPS - 1))));
    return this.cone[s * BEAM_FRAMES + (frame % BEAM_FRAMES)];
  }
}
