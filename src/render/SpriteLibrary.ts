/**
 * Bakes every texture the sim needs, once, at boot.
 *
 * Generation is chunked and yields to the event loop so the boot bar animates
 * instead of the tab locking up. Roughly 1,300 small canvases are produced;
 * after this point the renderer only ever swaps texture references, never
 * rasterizes.
 */
import { Texture } from 'pixi.js';
import { PixelCanvas } from './PixelCanvas';
import { Colors, Ramps, teamRamp, type Ramp } from './Palette';
import { RNG } from '../core/RNG';
import { TEAMS } from '../core/Config';
import {
  BIOME_COUNT, Biome, DECAL_VARIANTS, DecalKind, PROP_KIND_COUNT, PropKind,
} from '../map/BiomeTypes';
import {
  drawCliff, drawDecal, drawProp, drawTileTop, drawTracks, drawWear,
  TERRAIN_VARIANTS, TRACK_DIRECTIONS, TRACK_STAGES, WEAR_STAGES,
} from './sprites/terrain';
import {
  VEHICLE_CANVAS, buildFacings,
  drawAircraft, drawAirShadow, drawCrater, drawInfantry,
  drawRotor, drawTurret, drawVehicleHull, type HeroVehicleFinish,
  type HeroVehicleWear,
} from './sprites/units';
import {
  COLOSSUS_BODY_FRAMES, COLOSSUS_CROWN_FRAMES, COLOSSUS_CROWN_PIVOT,
  COLOSSUS_DEATH_FRAMES, COLOSSUS_MONUMENT_PIVOT, COLOSSUS_PIVOT,
  drawColossusBody, drawColossusCollapse, drawColossusCrown,
  drawColossusStatue,
} from './sprites/colossus';
import {
  ROAD_TITAN_FRAMES, ROAD_TITAN_PIVOT, drawRoadTitan,
} from './sprites/roadTitan';
import { drawBarbedWire, drawStructure } from './sprites/structures';
import {
  drawBeam, drawDebris, drawDot, drawDustFrames, drawEmpFrames, drawExplosionFrames, drawSpark,
  drawMuzzleFlash, drawProjectile, drawShockRing, drawSmokeFrames, drawTracer,
} from './sprites/effects';
import { ALL_DEFS, DEFENSES } from '../data/registry';
import { EntityKind, isAircraft, isDefense, isInfantry, isVehicle, type EntityDef } from '../data/types';

/** Textures indexed by [facing][frame], with a pixel-space pivot. */
export interface SpriteSet {
  readonly textures: readonly (readonly Texture[])[];
  readonly pivotX: number;
  readonly pivotY: number;
}

export interface UnitSprites {
  /** Body / hull, per team. */
  readonly body: readonly SpriteSet[];
  /** Rotating turret, per team; empty when the chassis has none. */
  readonly turret: readonly SpriteSet[] | null;
  /** Helicopter rotor discs; shared across teams. */
  readonly rotor: readonly Texture[] | null;
  /** Ground shadow for airborne units. */
  readonly airShadow: Texture | null;
}

/** Pre-baked visual damage states for a named, presentation-only unit finish. */
export interface HeroUnitSpriteVariants {
  readonly pristine: UnitSprites;
  readonly scratched: UnitSprites;
  readonly battleScarred: UnitSprites;
}

/** Separate from entity definition ids: this art is installed only by a gift. */
export const GOLDEN_TANK_HERO_SPRITES = 'goldenTank';

export interface EffectSprites {
  explosionSmall: Texture[];
  explosionMedium: Texture[];
  explosionLarge: Texture[];
  muzzleSmall: Texture[];
  muzzleLarge: Texture[];
  smoke: Texture[];
  dust: Texture[];
  emp: Texture[];
  tracer: Texture;
  tracerHeavy: Texture;
  beamLaser: Texture;
  beamRail: Texture;
  beamEmp: Texture;
  /**
   * A beam with no colour of its own, for effects that supply their own tint.
   *
   * The other three are baked in their weapon's palette, which is right for a
   * laser and wrong for anything that only wants the *shape* of a beam: tinting
   * gold over `laser`'s red gives an orange-red, not gold. White multiplies to
   * exactly whatever it is given.
   */
  beamWhite: Texture;
  shell: Texture;
  rocket: Texture;
  missile: Texture;
  bomb: Texture;
  debris: Texture[];
  shockRing: Texture;
  dot: Texture;
  /** Gathering mote for summons. See `drawSpark`. */
  spark: Texture;
  /** [team][facing][frame], a purpose-authored Colossus collapse. */
  colossusDeath: Texture[][][];
}

/** The `frame` field of a walk cycle maps into three unique poses. */
export const WALK_CYCLE: readonly number[] = [0, 1, 0, 2];

export type ProgressFn = (done: number, total: number, label: string) => void;

/**
 * Milliseconds of baking between yields, visible and hidden.
 *
 * The old rule was "yield every 24 sprites", which is the wrong unit: a rifleman
 * and a battleship cost wildly different amounts, so the pause came at arbitrary
 * moments and there were hundreds of them. A time budget yields as often as it
 * needs to and no more.
 *
 * The hidden budget is far larger on purpose. A page nobody is looking at has no
 * frames to keep smooth, and every yield there costs a throttled timer tick — so
 * a backgrounded tab bakes in long uninterrupted stretches and finishes in a
 * reasonable time instead of crawling one clamped timeout at a time.
 */
const YIELD_MS_VISIBLE = 12;
const YIELD_MS_HIDDEN = 320;

/**
 * Hand the browser a chance to paint, without depending on it wanting to.
 *
 * `requestAnimationFrame` does not fire slowly in a tab that is not visible — it
 * does not fire at all. The bake yields many times, so a page opened behind
 * another window, on a second monitor, or on a phone that locked its screen
 * simply stopped part-way through and never resumed: the loading bar froze on
 * whatever sprite it had reached and stayed there. That is the whole of "it
 * opens but never gets past the loading screen".
 *
 * So the frame request is raced against a timer. When the page is visible the
 * frame wins and progress paints smoothly; when it is hidden the timer wins and
 * the bake carries on regardless, ready by the time anyone looks at it.
 */
function nextFrame(): Promise<void> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      resolve();
    };
    requestAnimationFrame(finish);
    setTimeout(finish, 200);
  });
}

/** True while nothing is going to paint, so the bake should run in long bursts. */
function pageHidden(): boolean {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden';
}

export class SpriteLibrary {
  /** [biome][variant] */
  terrain: Texture[][] = [];
  /** [biome][heightIndex] where heightIndex 0 is a one-step cliff. */
  cliffs: Texture[][] = [];
  /** [DecalKind][variant] */
  decals: Texture[][] = [];
  /**
   * Trodden ground, `[level - 1][variant]`.
   *
   * Grey on purpose: the terrain renderer tints these to the biome underneath,
   * so one set of art serves grass, sand and stone. See `drawWear`.
   */
  wear: Texture[][] = [];
  /**
   * Tread marks, `[level - 1][direction]`.
   *
   * Grey like the wear, and tinted the same way — but on its own counter, so a
   * tank leaves a mark on its first pass and a footpath never grows one. See
   * `drawTracks`.
   */
  tracks: Texture[][] = [];
  /** [PropKind][variant] */
  props: Texture[][] = [];
  /** Prop pivots, parallel to `props`. */
  propPivots: { x: number; y: number }[][] = [];

  units = new Map<string, UnitSprites>();
  effects!: EffectSprites;

  private readonly teamRamps: Ramp[] = TEAMS.map((t) => teamRamp(t.primary, t.secondary));
  private readonly heroUnits = new Map<string, HeroUnitSpriteVariants>();
  /**
   * The fallen Colossus, as `[team][oxidation step][facing]`.
   *
   * Baked rather than tinted at runtime because the setting is a change of
   * *hue* — hot bronze to verdigris — and Pixi's tint is a multiply, which can
   * only ever darken. Four steps is enough that the sweep reads as a change
   * rather than as a flicker, and it is the whole animation this object ever
   * has: it plays once and then the monument is a still image forever.
   */
  private readonly monuments: Texture[][][] = [];
  /** Glassed ground, by cooling step. Shared across teams — the ground has no side. */
  private readonly craters: Texture[] = [];

  /**
   * The oxidation the monument is baked at, in order.
   *
   * The setting walks this list once over about four seconds — hot metal, cool
   * metal, bronze starting to turn, fully turned — and then never changes
   * again. The last entry is what stands for the rest of the match.
   */
  static readonly OXIDATION_STEPS = 4;

  /**
   * Textures for a fallen Colossus.
   *
   * @param step 0 is the wreck as it settles; `OXIDATION_STEPS - 1` is the
   *   finished monument. Clamped, so a page that receives a phase from a newer
   *   server still draws something rather than nothing.
   */
  monumentSprites(team: number, step: number): readonly Texture[] {
    const steps = this.monuments[team] ?? this.monuments[0];
    if (!steps || steps.length === 0) return [];
    return steps[Math.max(0, Math.min(steps.length - 1, Math.round(step)))];
  }

  /** Cooling steps the crater is baked at. Runs once, then freezes forever. */
  static readonly COOLING_STEPS = 4;

  /**
   * A crater's texture at a given cooling step.
   *
   * @param step 0 is the moment after impact with the cracks lit; the last is
   *   cold glass, which is what stands for the rest of the match.
   */
  craterSprite(step: number): Texture | null {
    if (this.craters.length === 0) return null;
    return this.craters[Math.max(0, Math.min(this.craters.length - 1, Math.round(step)))];
  }

  /** Pixel pivot for the kneeling Colossus statue. */
  get monumentPivot(): { x: number; y: number } {
    return COLOSSUS_MONUMENT_PIVOT;
  }

  static async bake(seed: number, onProgress: ProgressFn): Promise<SpriteLibrary> {
    const lib = new SpriteLibrary();
    await lib.run(seed, onProgress);
    return lib;
  }

  private async run(seed: number, onProgress: ProgressFn): Promise<void> {
    const rng = new RNG(seed);
    let done = 0;
    const total = this.estimateWork();

    let lastYield = performance.now();
    const tick = async (label: string): Promise<void> => {
      done++;
      const budget = pageHidden() ? YIELD_MS_HIDDEN : YIELD_MS_VISIBLE;
      if (performance.now() - lastYield < budget) return;
      onProgress(done, total, label);
      await nextFrame();
      lastYield = performance.now();
    };

    // --- Terrain ---------------------------------------------------------
    /*
     * The eight the generator uses, and the five the apocalypse leaves.
     *
     * The wasteland tiles are baked with everything else rather than lazily,
     * even though almost no match ever shows them. The alternative was baking
     * thirty-five tile variants and cliff faces in the middle of the sequence
     * that needs them, and a bake is a render-to-texture: the one moment it
     * could hitch is the moment the whole broadcast is looking at the screen.
     *
     * The cost is real and small — a tile top is a 64x32 buffer, and this is
     * thirty-five of them against a bake that already produces several hundred
     * unit facings. See `WASTELAND_BANDS`.
     */
    const biomes = Array.from({ length: BIOME_COUNT }, (_, id) => id as Biome);
    for (const biome of biomes) {
      const variants: Texture[] = [];
      for (let v = 0; v < TERRAIN_VARIANTS; v++) {
        variants.push(drawTileTop(biome, rng.fork(biome * 31 + v), v).toTexture());
        await tick('terrain');
      }
      this.terrain[biome] = variants;

      const cliffSet: Texture[] = [];
      for (let h = 1; h <= 3; h++) {
        cliffSet.push(drawCliff(biome, h, rng.fork(biome * 97 + h)).toTexture());
        await tick('cliffs');
      }
      this.cliffs[biome] = cliffSet;
    }

    // --- Monuments -------------------------------------------------------
    /*
     * The one piece of art in the project that exists for a single gift tier.
     *
     * Worth its bake cost because it is the permanent second form of the
     * purpose-built 7,000-coin chassis. See `Monuments`.
     */
    for (let step = 0; step < SpriteLibrary.COOLING_STEPS; step++) {
      // One rng fork per step so the cracks stay in the same places as the heat
      // leaves them — a crater whose cracks moved while cooling would read as
      // the ground still breaking rather than as it settling.
      this.craters.push(
        drawCrater(rng.fork(0x0c2a7e), step / (SpriteLibrary.COOLING_STEPS - 1)).toTexture(),
      );
      await tick('craters');
    }

    for (let team = 0; team < 2; team++) {
      const steps: Texture[][] = [];
      for (let setting = 0; setting < SpriteLibrary.OXIDATION_STEPS; setting++) {
        const oxidised = setting / (SpriteLibrary.OXIDATION_STEPS - 1);
        steps.push(buildFacings(
          (facing) => drawColossusStatue(this.teamRamps[team], facing, oxidised),
        ).map((canvas) => canvas.toTexture()));
        await tick('colossus monuments');
      }
      this.monuments[team] = steps;
    }

    // --- Decals ----------------------------------------------------------
    for (let level = 1; level <= WEAR_STAGES; level++) {
      const variants: Texture[] = [];
      for (let v = 0; v < 3; v++) {
        variants.push(drawWear(level, rng.fork(level * 131 + v)).toTexture());
        await tick('ground wear');
      }
      this.wear[level - 1] = variants;
    }

    /*
     * One variant per direction rather than three at random.
     *
     * Tread has to point the way the vehicle went, so the variant index is a
     * direction, not a reroll — see `trackDirection`. The renderer works out
     * which one a tile wants from the way its driven-on neighbours lie.
     */
    for (let level = 1; level <= TRACK_STAGES; level++) {
      const variants: Texture[] = [];
      for (let v = 0; v < TRACK_DIRECTIONS; v++) {
        variants.push(drawTracks(level, rng.fork(level * 197 + v), v).toTexture());
        await tick('tread marks');
      }
      this.tracks[level - 1] = variants;
    }

    for (const kind of [
      DecalKind.Crater, DecalKind.MudTrack, DecalKind.Scorch, DecalKind.Rubble,
      DecalKind.Trench, DecalKind.Infested, DecalKind.Quarry,
    ]) {
      const variants: Texture[] = [];
      /*
       * Roads carry a direction in the variant index and the rest just want a
       * few different noise seeds — except the three the capital ship writes,
       * where the variant is a *state*: a trench's heat as it cools, growth's
       * age as it mats, a quarry's depth as it is dug. See `DECAL_VARIANTS`.
       */
      const count = DECAL_VARIANTS[kind] ?? 3;
      for (let v = 0; v < count; v++) {
        variants.push(drawDecal(kind, rng.fork(kind * 17 + v), v).toTexture());
        await tick('decals');
      }
      this.decals[kind] = variants;
    }

    // --- Props -----------------------------------------------------------
    const propKinds = Array.from(
      { length: PROP_KIND_COUNT - 1 }, (_, index) => (index + 1) as PropKind,
    );
    for (const kind of propKinds) {
      const variants: Texture[] = [];
      const pivots: { x: number; y: number }[] = [];
      for (let v = 0; v < 3; v++) {
        const canvas = drawProp(kind, rng.fork(kind * 53 + v));
        variants.push(canvas.toTexture());
        pivots.push({ x: canvas.width / 2, y: canvas.height - 2 });
        await tick('props');
      }
      this.props[kind] = variants;
      this.propPivots[kind] = pivots;
    }

    // --- Entities --------------------------------------------------------
    for (const def of ALL_DEFS) {
      await this.bakeEntity(def, rng, tick);
    }
    await this.bakeGoldenTank(rng, tick);

    // --- Effects ---------------------------------------------------------
    this.effects = {
      explosionSmall: drawExplosionFrames(10, 8, rng.fork(1)).map((c) => c.toTexture()),
      explosionMedium: drawExplosionFrames(20, 9, rng.fork(2)).map((c) => c.toTexture()),
      explosionLarge: drawExplosionFrames(38, 10, rng.fork(3)).map((c) => c.toTexture()),
      muzzleSmall: drawMuzzleFlash(9, 3).map((c) => c.toTexture()),
      muzzleLarge: drawMuzzleFlash(18, 4).map((c) => c.toTexture()),
      smoke: drawSmokeFrames(14, 7, rng.fork(4)).map((c) => c.toTexture()),
      dust: drawDustFrames(5, rng.fork(5)).map((c) => c.toTexture()),
      emp: drawEmpFrames(34, 7).map((c) => c.toTexture()),
      tracer: drawTracer(9, 0xffb845, 0xfff3c8).toTexture(),
      tracerHeavy: drawTracer(15, 0xff8a3a, 0xfff3c8).toTexture(),
      beamLaser: drawBeam(2, Colors.laser, Colors.laserGlow).toTexture(),
      beamRail: drawBeam(3, Colors.railCore, Colors.railGlow).toTexture(),
      beamEmp: drawBeam(2, Colors.empCore, Colors.emp).toTexture(),
      beamWhite: drawBeam(3, 0xffffff, 0xffffff).toTexture(),
      shell: drawProjectile('shell', 0xffd070).toTexture(),
      rocket: drawProjectile('rocket', 0xffffff).toTexture(),
      missile: drawProjectile('missile', 0xffffff).toTexture(),
      bomb: drawProjectile('bomb', 0xffffff).toTexture(),
      debris: [0, 1, 2, 3].map((i) => drawDebris(rng.fork(600 + i)).toTexture()),
      shockRing: drawShockRing(26).toTexture(),
      dot: drawDot().toTexture(),
      spark: drawSpark().toTexture(),
      colossusDeath: [0, 1].map((team) =>
        Array.from({ length: 8 }, (_, facing) =>
          Array.from({ length: COLOSSUS_DEATH_FRAMES }, (_, frame) =>
            drawColossusCollapse(this.teamRamps[team], facing, frame).toTexture()))),
    };
    await tick('effects');

    onProgress(total, total, 'ready');
  }

  private async bakeEntity(
    def: EntityDef, rng: RNG, tick: (label: string) => Promise<void>,
  ): Promise<void> {
    const seedBase = hashString(def.id);

    if (isInfantry(def)) {
      const body: SpriteSet[] = [];
      for (let team = 0; team < 2; team++) {
        const ramp = this.teamRamps[team];
        const facingFrames: Texture[][] = [];
        const canvases = buildFacings((facing) =>
          drawInfantry(def.visual, ramp, facing, 0, rng.fork(seedBase + facing)),
        );
        // Frames 1 and 2 are the two stride poses; frame 0 is the neutral pose.
        const strideA = buildFacings((facing) =>
          drawInfantry(def.visual, ramp, facing, 1, rng.fork(seedBase + facing)),
        );
        const strideB = buildFacings((facing) =>
          drawInfantry(def.visual, ramp, facing, 3, rng.fork(seedBase + facing)),
        );
        for (let f = 0; f < 8; f++) {
          facingFrames.push([
            canvases[f].toTexture(),
            strideA[f].toTexture(),
            strideB[f].toTexture(),
          ]);
        }
        body.push({
          textures: facingFrames,
          pivotX: canvases[0].width / 2,
          pivotY: def.visual.height + 1,
        });
        await tick(def.name);
      }
      this.units.set(def.id, { body, turret: null, rotor: null, airShadow: null });
      return;
    }

    if (isVehicle(def)) {
      if (def.roadTitan === true) {
        const body: SpriteSet[] = [];
        for (let team = 0; team < 2; team++) {
          const ramp = this.teamRamps[team];
          body.push({
            textures: Array.from({ length: 8 }, (_, facing) =>
              Array.from({ length: ROAD_TITAN_FRAMES }, (_, frame) =>
                drawRoadTitan(
                  ramp, facing, frame,
                  rng.fork(seedBase + team * 1009 + facing * 31 + frame),
                ).toTexture())),
            pivotX: ROAD_TITAN_PIVOT.x,
            pivotY: ROAD_TITAN_PIVOT.y,
          });
          await tick(def.name);
        }
        this.units.set(def.id, { body, turret: null, rotor: null, airShadow: null });
        return;
      }
      if (def.colossus === true) {
        const body: SpriteSet[] = [];
        const turret: SpriteSet[] = [];
        for (let team = 0; team < 2; team++) {
          const ramp = this.teamRamps[team];
          body.push({
            textures: Array.from({ length: 8 }, (_, facing) =>
              Array.from({ length: COLOSSUS_BODY_FRAMES }, (_, pose) =>
                drawColossusBody(ramp, facing, pose).toTexture())),
            pivotX: COLOSSUS_PIVOT.x,
            pivotY: COLOSSUS_PIVOT.y,
          });
          turret.push({
            textures: Array.from({ length: 8 }, (_, facing) =>
              Array.from({ length: COLOSSUS_CROWN_FRAMES }, (_, charge) =>
                drawColossusCrown(ramp, facing, charge).toTexture())),
            pivotX: COLOSSUS_CROWN_PIVOT.x,
            pivotY: COLOSSUS_CROWN_PIVOT.y,
          });
          await tick(def.name);
        }
        this.units.set(def.id, {
          body, turret, rotor: null, airShadow: null,
        });
        return;
      }
      const body: SpriteSet[] = [];
      const turret: SpriteSet[] = [];
      for (let team = 0; team < 2; team++) {
        const ramp = this.teamRamps[team];
        const hulls = buildFacings((facing) =>
          drawVehicleHull(def.visual, ramp, facing, rng.fork(seedBase + facing * 7)),
        );
        body.push({
          textures: hulls.map((c) => [c.toTexture()]),
          pivotX: VEHICLE_CANVAS.w / 2,
          pivotY: VEHICLE_CANVAS.h - 6,
        });

        if (def.visual.turret) {
          const turrets = buildFacings((facing) => drawTurret(def.visual, ramp, facing));
          turret.push({
            textures: turrets.map((c) => [c.toTexture()]),
            pivotX: 20,
            pivotY: 16,
          });
        }
        await tick(def.name);
      }
      this.units.set(def.id, {
        body,
        turret: turret.length ? turret : null,
        rotor: null,
        airShadow: null,
      });
      return;
    }

    if (isAircraft(def)) {
      const body: SpriteSet[] = [];
      for (let team = 0; team < 2; team++) {
        const ramp = this.teamRamps[team];
        const frames = buildFacings((facing) => drawAircraft(def.visual, ramp, facing));
        body.push({
          textures: frames.map((c) => [c.toTexture()]),
          /*
           * From the canvas that was actually drawn, not from the constant.
           *
           * Every aircraft but one uses the standard canvas, and for those two
           * expressions are identical. The UFO's hull needs its own much larger
           * canvas — see `ufoCanvasFor` — and pivoting it on the small one hung
           * the ship a hundred pixels off its own shadow.
           */
          pivotX: frames[0].width / 2,
          pivotY: frames[0].height / 2,
        });
        await tick(def.name);
      }
      const rotor = def.rotorRadius > 0
        ? [0, 1].map((f) => drawRotor(def.rotorRadius, f).toTexture())
        : null;
      // A disc casts a disc. Sized off the silhouette that is actually drawn,
      // so the saucer's shadow is a saucer's width rather than a wingspan of
      // zero falling back to the fuselage.
      const shadowWidth = Math.max(10,
        def.visual.disc ?? (def.visual.wingSpan || def.visual.fuselageLength));
      this.units.set(def.id, {
        body,
        turret: null,
        rotor,
        airShadow: drawAirShadow(shadowWidth).toTexture(),
      });
      return;
    }

    // Buildings and stationary defences.
    const body: SpriteSet[] = [];
    const turret: SpriteSet[] = [];
    for (let team = 0; team < 2; team++) {
      const ramp = this.teamRamps[team];

      // Barbed wire is a fence, not a building — it gets its own silhouette
      // rather than the generic extruded box.
      const sprite = def.id === 'barbedWire'
        ? wireSprite(drawBarbedWire(rng.fork(seedBase + team)))
        : drawStructure(def.visual, ramp, rng.fork(seedBase + team));

      body.push({
        textures: [[sprite.canvas.toTexture()]],
        pivotX: sprite.anchorX,
        pivotY: sprite.anchorY,
      });

      if (isDefense(def) && def.turret) {
        const turrets = buildFacings((facing) =>
          drawTurret({ ...emptyVehicleVisual, turret: def.turret! }, ramp, facing),
        );
        turret.push({ textures: turrets.map((c) => [c.toTexture()]), pivotX: 20, pivotY: 16 });
      }
      await tick(def.name);
    }
    this.units.set(def.id, {
      body,
      turret: turret.length ? turret : null,
      rotor: null,
      airShadow: null,
    });
  }

  /**
   * Bake a golden finish over the existing Heavy Tank geometry.
   *
   * This deliberately never enters `units`: ordinary Heavy Tanks continue to
   * resolve their original textures, and only a caller handling the named gift
   * can opt one unit into this family.
   */
  private async bakeGoldenTank(
    rng: RNG, tick: (label: string) => Promise<void>,
  ): Promise<void> {
    const heavyTank = ALL_DEFS.find((def) => def.id === 'heavyTank');
    if (!heavyTank || !isVehicle(heavyTank) || !heavyTank.visual.turret) {
      throw new Error('Golden Tank art requires the turreted "heavyTank" definition');
    }

    const seedBase = hashString(GOLDEN_TANK_HERO_SPRITES);
    const bakeWear = async (
      wear: HeroVehicleWear, wearIndex: number,
    ): Promise<UnitSprites> => {
      const body: SpriteSet[] = [];
      const turret: SpriteSet[] = [];
      for (let team = 0; team < 2; team++) {
        const finish: HeroVehicleFinish = {
          armour: Ramps.goldenTank,
          teamStripe: TEAMS[team].accent,
          wear,
          crown: true,
        };
        const hulls = buildFacings((facing) => drawVehicleHull(
          heavyTank.visual,
          this.teamRamps[team],
          facing,
          rng.fork(seedBase + wearIndex * 977 + team * 131 + facing * 7),
          finish,
        ));
        const turrets = buildFacings((facing) =>
          drawTurret(heavyTank.visual, this.teamRamps[team], facing, finish));

        body.push({
          textures: hulls.map((canvas) => [canvas.toTexture()]),
          pivotX: VEHICLE_CANVAS.w / 2,
          pivotY: VEHICLE_CANVAS.h - 6,
        });
        turret.push({
          textures: turrets.map((canvas) => [canvas.toTexture()]),
          pivotX: 20,
          pivotY: 16,
        });
        await tick(`Golden Tank — ${wear}`);
      }
      return { body, turret, rotor: null, airShadow: null };
    };

    this.heroUnits.set(GOLDEN_TANK_HERO_SPRITES, {
      pristine: await bakeWear('pristine', 0),
      scratched: await bakeWear('scratched', 1),
      battleScarred: await bakeWear('battleScarred', 2),
    });
  }

  private estimateWork(): number {
    // Thirteen biomes now, not eight: the five wasteland bands are baked with
    // the rest. A progress bar that ends at 108% is a small thing and it is also
    // the only signal a viewer has that the load is behaving.
    const biomeCount = BIOME_COUNT;
    const propCount = PROP_KIND_COUNT - 1;
    let n = biomeCount * TERRAIN_VARIANTS + biomeCount * 3 + 4 * 3 + propCount * 3 + 2 + 1;
    n += ALL_DEFS.length * 2;
    n += 3 * 2; // Golden Tank wear states, per team.
    return n;
  }

  spritesFor(id: string): UnitSprites {
    const set = this.units.get(id);
    if (!set) throw new Error(`No sprites baked for "${id}"`);
    return set;
  }

  /** Fetch gift-only art without making it the default for its chassis. */
  heroSpritesFor(id: string): HeroUnitSpriteVariants {
    const set = this.heroUnits.get(id);
    if (!set) throw new Error(`No hero sprites baked for "${id}"`);
    return set;
  }
}

/** Wrap a bare canvas in the structure-sprite shape, anchored at its base. */
function wireSprite(canvas: PixelCanvas): { canvas: PixelCanvas; anchorX: number; anchorY: number } {
  return { canvas, anchorX: canvas.width / 2, anchorY: canvas.height - 6 };
}

/** Minimal stand-in so defence turrets can reuse the vehicle turret renderer. */
const emptyVehicleVisual = {
  length: 0, width: 0, height: 0,
  locomotion: 'tread' as const,
  turret: null,
};

function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** Convenience for callers that only need the count of defence types. */
export const DEFENSE_COUNT = DEFENSES.length;
export const KIND_LABEL: Record<EntityKind, string> = {
  [EntityKind.Infantry]: 'INF',
  [EntityKind.Vehicle]: 'VEH',
  [EntityKind.Aircraft]: 'AIR',
  [EntityKind.Building]: 'BLD',
  [EntityKind.Defense]: 'DEF',
};

export { PixelCanvas };
