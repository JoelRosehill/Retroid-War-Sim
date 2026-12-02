/** Lazy, deterministic texture bakery for OPERATION SKYBRIDGE. */
import { Texture } from 'pixi.js';
import { RNG } from '../core/RNG';
import {
  BLAST_FRAMES, FIRE_FRAMES, FLAK_FRAMES, PLATFORM_FRAMES,
  drawBlast, drawBomb, drawBomber, drawBomberWreck, drawCrash, drawDud,
  drawFastRopeTrooper, drawFire, drawFlak,
  drawFlare, drawFormationShadow, drawHazeTile, drawHeavyDrop, drawLzDash,
  drawPalletWreck, drawPathfinder, drawPlatform, drawPlatformWreck,
  drawPod, drawSidePod, drawSmokeColumn,
} from './sprites/skybridge';

export const SMOKE_STAGES = 5;
export const PLATFORM_DAMAGE_STAGES = 4;

export class SkybridgeSprites {
  /** `[doors * 4 + frame]`, with four 12fps engine-cycle frames per state. */
  readonly bomber: Texture[] = [];
  readonly bomberCrash: Texture[] = [];
  readonly bomberWreck: Texture[] = [];
  readonly bomb: Texture[] = [];
  readonly dud: Texture[] = [];
  readonly pathfinder: Texture[] = [];
  readonly shadow: Texture;
  readonly flak: Texture[] = [];
  readonly blast: Texture[] = [];
  readonly fire: Texture[] = [];
  readonly smoke: Texture[] = [];
  readonly flare: Texture[] = [];
  readonly pod: Texture[] = [];
  readonly podWreck: Texture;
  readonly sidePod: Texture;
  readonly heavyDrop: Texture[] = [];
  readonly palletWreck: Texture;
  readonly fastRope: Texture[] = [];
  /** `[damageStage * PLATFORM_FRAMES + frame]`. */
  readonly platform: Texture[] = [];
  readonly platformDisabled: Texture[] = [];
  readonly platformWreck: Texture[] = [];
  readonly haze: Texture;
  readonly lzDash: Texture;

  private constructor(seed: number, accent: number) {
    const rng = new RNG((seed ^ accent ^ 0x5b71d6e) >>> 0);
    for (let doors = 0; doors < 2; doors++) {
      for (let f = 0; f < 4; f++) {
        this.bomber.push(drawBomber(f, accent, doors === 1).toTexture());
      }
    }
    for (let f = 0; f < 4; f++) {
      this.bomberCrash.push(drawCrash(f, accent).toTexture());
      this.bomb.push(drawBomb(f).toTexture());
      this.dud.push(drawDud(f).toTexture());
      this.pathfinder.push(drawPathfinder(f, accent).toTexture());
      this.flare.push(drawFlare(f, accent).toTexture());
      this.pod.push(drawPod(f, accent, false).toTexture());
      this.heavyDrop.push(drawHeavyDrop(f, accent).toTexture());
      this.fastRope.push(drawFastRopeTrooper(f, accent).toTexture());
    }
    for (let v = 0; v < 3; v++) {
      this.bomberWreck.push(drawBomberWreck(rng.fork(24 + v), accent).toTexture());
    }
    this.podWreck = drawPod(0, accent, true).toTexture();
    this.sidePod = drawSidePod(accent).toTexture();
    this.palletWreck = drawPalletWreck(accent).toTexture();
    this.shadow = drawFormationShadow().toTexture();

    for (let f = 0; f < FLAK_FRAMES; f++) this.flak.push(drawFlak(f).toTexture());
    for (let f = 0; f < BLAST_FRAMES; f++) {
      this.blast.push(drawBlast(f, rng.fork(40 + f)).toTexture());
    }
    for (let f = 0; f < FIRE_FRAMES; f++) {
      this.fire.push(drawFire(f, rng.fork(80 + f)).toTexture());
    }
    for (let s = 0; s < SMOKE_STAGES; s++) {
      this.smoke.push(drawSmokeColumn(s, rng.fork(120 + s)).toTexture());
    }
    for (let stage = 0; stage < PLATFORM_DAMAGE_STAGES; stage++) {
      for (let f = 0; f < PLATFORM_FRAMES; f++) {
        this.platform.push(drawPlatform(f, accent, stage, false).toTexture());
        this.platformDisabled.push(drawPlatform(f, accent, stage, true).toTexture());
      }
    }
    for (let v = 0; v < 3; v++) {
      this.platformWreck.push(drawPlatformWreck(rng.fork(220 + v), accent).toTexture());
    }
    this.haze = drawHazeTile(rng.fork(300)).toTexture();
    this.lzDash = drawLzDash(accent).toTexture();
  }

  bomberAt(frame: number, doorsOpen = false): Texture {
    return this.bomber[(doorsOpen ? 4 : 0) + (frame & 3)];
  }

  platformAt(stage: number, frame: number, disabled = false): Texture {
    const s = Math.max(0, Math.min(PLATFORM_DAMAGE_STAGES - 1, stage | 0));
    const set = disabled ? this.platformDisabled : this.platform;
    return set[s * PLATFORM_FRAMES + (frame & 3)];
  }

  private static cache: { seed: number; accent: number; set: SkybridgeSprites }[] = [];

  static bake(seed: number, accent: number): SkybridgeSprites {
    const found = this.cache.find((entry) => entry.seed === seed && entry.accent === accent);
    if (found) return found.set;
    const set = new SkybridgeSprites(seed, accent);
    this.cache.push({ seed, accent, set });
    // Two factions across a few long-lived worlds. Bound GPU memory anyway.
    if (this.cache.length > 4) this.cache.shift();
    return set;
  }
}
