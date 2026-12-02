/**
 * The capital ship's textures, baked the first time one arrives.
 *
 * Lazy, for the same reason the apocalypse's set is: a match contains a
 * mothership only when somebody spends 10,000 coins, and charging every viewer
 * on every device a bake at boot for a thing that usually never happens is the
 * wrong trade. The arrival opens with two seconds of the light dropping across
 * the map before the hull is visible at all, which is the hitch's hiding place.
 *
 * Deterministic from the match seed, so every page bakes the same plating,
 * grime and damage. Nothing about this set crosses the wire.
 *
 * Baked once per *side*, because the hull carries its team in its lights and
 * its painted band — see `capital.ts`. Two sets at most, however many ships
 * turn up: the tenth ship of a match reuses the first one's textures.
 */
import { Texture } from 'pixi.js';
import { RNG } from '../core/RNG';
import {
  DISH_FRAMES, DOOR_STEPS, PLUME_FRAMES, RING_FRAMES, TURRET_FACINGS,
  drawBeamMount, drawCapitalHull, drawDamage, drawHabitatRing, drawHangarDoor,
  drawMissilePod, drawPlume, drawSensorDish, drawTear, drawTurret,
} from './sprites/capital';

/** Traverse positions baked for the prime beam mount. */
export const BEAM_STEPS = 7;
/** Charge levels baked per traverse position. */
export const BEAM_CHARGE_STEPS = 4;
/** Damage stages: pristine, scorched, breached, dying. */
export const DAMAGE_STAGES = 4;
/** Thrust levels baked for a drive plume. */
export const PLUME_LOADS = 3;
/** How tall the translation tear is baked, and how many opening steps. */
export const TEAR_H = 180;
export const TEAR_STEPS = 6;

export class CapitalSprites {
  readonly hull: Texture;
  /** `[stage]`, index 0 unused — pristine draws no overlay. */
  readonly damage: Texture[] = [];
  readonly ring: Texture[] = [];
  readonly dish: Texture[] = [];
  readonly turret: Texture[] = [];
  readonly hangar: Texture[] = [];
  readonly pod: Texture[] = [];
  /** `[traverse * BEAM_CHARGE_STEPS + charge]`. */
  readonly beam: Texture[] = [];
  /** `[load * PLUME_FRAMES + frame]`. */
  readonly plume: Texture[] = [];
  readonly tear: Texture[] = [];

  private constructor(seed: number, accent: number) {
    const rng = new RNG(seed ^ 0x1a5e07);

    this.hull = drawCapitalHull(rng.fork(1), accent).toTexture();
    for (let stage = 0; stage < DAMAGE_STAGES; stage++) {
      this.damage.push(drawDamage(stage, rng.fork(40 + stage)).toTexture());
    }
    for (let f = 0; f < RING_FRAMES; f++) {
      this.ring.push(drawHabitatRing(f, accent).toTexture());
    }
    for (let f = 0; f < DISH_FRAMES; f++) {
      this.dish.push(drawSensorDish(f, accent).toTexture());
    }
    for (let f = 0; f < TURRET_FACINGS; f++) this.turret.push(drawTurret(f).toTexture());
    for (let s = 0; s < DOOR_STEPS; s++) {
      this.hangar.push(drawHangarDoor(s).toTexture());
      this.pod.push(drawMissilePod(s).toTexture());
    }
    for (let t = 0; t < BEAM_STEPS; t++) {
      const traverse = (t / (BEAM_STEPS - 1)) * 2 - 1;
      for (let c = 0; c < BEAM_CHARGE_STEPS; c++) {
        this.beam.push(drawBeamMount(traverse, c / (BEAM_CHARGE_STEPS - 1)).toTexture());
      }
    }
    for (let l = 0; l < PLUME_LOADS; l++) {
      for (let f = 0; f < PLUME_FRAMES; f++) {
        this.plume.push(drawPlume(f, l / (PLUME_LOADS - 1), rng.fork(200 + l * 8 + f))
          .toTexture());
      }
    }
    for (let s = 0; s < TEAR_STEPS; s++) {
      this.tear.push(
        drawTear(TEAR_H, (s + 1) / TEAR_STEPS, rng.fork(300 + s), accent).toTexture(),
      );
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
  private static cached: { seed: number; accent: number; set: CapitalSprites }[] = [];

  static bake(seed: number, accent: number): CapitalSprites {
    const hit = CapitalSprites.cached.find(
      (c) => c.seed === seed && c.accent === accent,
    );
    if (hit) return hit.set;
    const set = new CapitalSprites(seed, accent);
    CapitalSprites.cached.push({ seed, accent, set });
    if (CapitalSprites.cached.length > 2) CapitalSprites.cached.shift();
    return set;
  }

  /** The beam mount at a traverse (-1 to 1) and charge (0 to 1). */
  beamAt(traverse: number, charge: number): Texture {
    const t = Math.max(0, Math.min(BEAM_STEPS - 1,
      Math.round(((traverse + 1) / 2) * (BEAM_STEPS - 1))));
    const c = Math.max(0, Math.min(BEAM_CHARGE_STEPS - 1,
      Math.round(charge * (BEAM_CHARGE_STEPS - 1))));
    return this.beam[t * BEAM_CHARGE_STEPS + c];
  }

  /** A plume at a thrust level and cycle frame. */
  plumeAt(load: number, frame: number): Texture {
    const l = Math.max(0, Math.min(PLUME_LOADS - 1, Math.round(load * (PLUME_LOADS - 1))));
    return this.plume[l * PLUME_FRAMES + (frame % PLUME_FRAMES)];
  }
}
