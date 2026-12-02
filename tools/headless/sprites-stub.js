/**
 * A `SpriteLibrary` shaped like the real one and baked from nothing.
 *
 * The genuine article rasterises several hundred sprites through a 2D canvas,
 * which needs a browser and is the single slowest part of starting a match.
 * The simulation only ever hands these textures to `Sprite`, so for a headless
 * run they can all be the same empty texture — the shape has to be right, the
 * pixels do not.
 */
import { Texture } from './pixi-stub.js';

const TEX = new Texture();
const list = (n) => Array.from({ length: n }, () => TEX);
const grid = (rows, cols) => Array.from({ length: rows }, () => list(cols));

/** [facing][frame] plus a pivot, matching `SpriteSet`. */
const spriteSet = () => ({ textures: grid(8, 4), pivotX: 0, pivotY: 0 });

const unitSprites = () => ({
  body: [spriteSet(), spriteSet()],
  turret: [spriteSet(), spriteSet()],
  rotor: list(3),
  airShadow: TEX,
});

export const WALK_CYCLE = [0, 1, 0, 2];
export const GOLDEN_TANK_HERO_SPRITES = 'goldenTank';

export class PixelCanvas {}

export const DEFENSE_COUNT = 0;
export const KIND_LABEL = {};

export class SpriteLibrary {
  /** Matches the real library, so the monument's setting has steps to walk. */
  static OXIDATION_STEPS = 4;

  /** Matches the real library's crater cooling steps. */
  static COOLING_STEPS = 4;

  /** Textures for a fallen Colossus. Shape only — see the note at the top. */
  monumentSprites() { return list(8); }

  /** Glassed ground. Shape only, like everything else here. */
  craterSprite() { return TEX; }

  get monumentPivot() { return { x: 60, y: 126 }; }

  constructor() {
    this.terrain = grid(8, 6);
    this.cliffs = grid(8, 6);
    this.decals = grid(8, 6);
    this.props = grid(8, 6);
    this.propPivots = grid(8, 6).map((row) => row.map(() => ({ x: 0, y: 0 })));
    this.units = new Map();
    this.effects = {
      explosionSmall: list(8), explosionMedium: list(8), explosionLarge: list(8),
      muzzleSmall: list(4), muzzleLarge: list(4),
      smoke: list(6), dust: list(6), emp: list(6), debris: list(4),
      tracer: TEX, tracerHeavy: TEX,
      beamLaser: TEX, beamRail: TEX, beamEmp: TEX, beamWhite: TEX,
      shell: TEX, rocket: TEX, missile: TEX, bomb: TEX,
      shockRing: TEX, dot: TEX, spark: TEX,
      colossusDeath: Array.from({ length: 2 }, () => grid(8, 10)),
    };
  }

  static async bake() { return new SpriteLibrary(); }

  /** Memoised so repeated lookups return a stable object, as the real one does. */
  spritesFor(id) {
    let entry = this.units.get(id);
    if (!entry) { entry = unitSprites(); this.units.set(id, entry); }
    return entry;
  }

  /** Gift-only wear variants have the same texture shape in headless probes. */
  heroSpritesFor() {
    const sprites = unitSprites();
    return { pristine: sprites, scratched: sprites, battleScarred: sprites };
  }
}
