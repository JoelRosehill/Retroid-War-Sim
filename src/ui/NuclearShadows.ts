/**
 * What was standing there, burned into the ground.
 *
 * The cheapest idea in the whole event and the best one. At the instant of the
 * flash, every unit and structure still on its feet leaves a flat black outline
 * of itself on the ground, angled away from the epicentre, and that outline
 * never moves again. Half a second later the thing that cast it does not exist.
 *
 * During the survey drift, the camera passing over a field of human-shaped
 * shadows lying on black glass is the image people will screenshot. It is worth
 * more than the mushroom cloud and it costs a texture atlas and one container.
 *
 * ## Exactly one moment
 *
 * Captured at `FLASH_AT` and nowhere else. A tick later the shockwave has begun
 * taking things off the map, and every frame after that the answer to "what was
 * standing here" is a different, smaller set. There is one correct instant and
 * missing it by a frame means shadows with gaps in them where the ring had
 * already been.
 *
 * ## Baked, not simulated
 *
 * One container, filled once, never updated. The sprites come from a small
 * shared atlas so they batch into a single draw call, they take no part in
 * depth sorting, they have no collision and nothing in the simulation can reach
 * one — the same structural argument `Monuments` makes. A shadow is an absence,
 * and an absence cannot have behaviour.
 */
import { Container, Sprite } from 'pixi.js';
import { SHADOW_LEANS, type ApocalypseSprites } from '../render/ApocalypseSprites';
import type { ShadowKind } from '../render/sprites/apocalypse';
import { gridToScreen } from '../iso/Iso';
import { isAircraft, isInfantry, isVehicle, type EntityDef } from '../data/types';
import type { SimEntity } from '../entities/SimEntity';
import type { World } from '../systems/World';

/**
 * Machines big enough to deserve an enormous silhouette.
 *
 * Matched on the definition rather than on a footprint, because footprint is a
 * pathing concern that happens to correlate: a walker and a heavy tank occupy
 * similar ground and leave completely different shadows. Keyed on id so adding
 * a second colossus is one entry here rather than a heuristic to re-tune.
 */
const COLOSSI = new Set(['mechWalker', 'roadTitan']);

/** Which silhouette an entity leaves. */
function shadowKindOf(def: EntityDef): ShadowKind {
  if (isInfantry(def)) return 'infantry';
  if (isAircraft(def)) return 'aircraft';
  if (isVehicle(def)) return COLOSSI.has(def.id) ? 'mech' : 'vehicle';
  return 'structure';
}

export class NuclearShadows {
  readonly container = new Container();
  private burned = false;

  constructor(private readonly sprites: ApocalypseSprites) {
    this.container.eventMode = 'none';
    // Nothing here ever moves, so the container can be cached as a single
    // bitmap by the renderer rather than re-submitting every sprite each frame.
    this.container.visible = false;
  }

  /**
   * Burn in every silhouette on the board. Call once, at the flash.
   *
   * @param gx epicentre, in grid coordinates. Every shadow points away from it.
   */
  burn(world: World, gx: number, gy: number): void {
    if (this.burned) return;
    this.burned = true;
    this.container.visible = true;

    for (const team of [0, 1] as const) {
      for (const unit of world.unitsOf(team)) this.lay(unit, gx, gy);
      for (const structure of world.structuresOf(team)) this.lay(structure, gx, gy);
    }
    for (const outpost of world.outposts) {
      this.place('structure', outpost.centreX, outpost.centreY, gx, gy, 0);
    }
  }

  private lay(entity: SimEntity, gx: number, gy: number): void {
    if (!entity.alive) return;
    this.place(
      shadowKindOf(entity.def), entity.gx, entity.gy, gx, gy, entity.groundElevation,
    );
  }

  private place(
    kind: ShadowKind, x: number, y: number, gx: number, gy: number, elevation: number,
  ): void {
    const set = this.sprites.shadows.get(kind);
    if (!set || set.length === 0) return;

    /*
     * Which way it points.
     *
     * The shadow falls away from the light, and the light is at the epicentre.
     * Screen space rather than grid space, because that is the plane the shadow
     * is lying in: an isometric projection turns a grid direction into a
     * different screen direction, and a shadow angled by its grid bearing points
     * visibly wrong on half the compass.
     */
    const here = gridToScreen(x, y, elevation);
    const centre = gridToScreen(gx, gy, elevation);
    const dx = here.x - centre.x;
    const dy = here.y - centre.y;
    const length = Math.hypot(dx, dy) || 1;
    const across = dx / length;

    // The lean bucket comes from the horizontal component; the sprite is
    // flipped in X for the other half of the compass. Five leans and a flip
    // cover the circle at the resolution a sheared pixel sprite can express.
    const bucket = Math.min(
      SHADOW_LEANS.length - 1,
      Math.round(Math.abs(across) * (SHADOW_LEANS.length - 1)),
    );
    const sprite = new Sprite(set[bucket]);
    sprite.anchor.set(0.5, 0.5);
    sprite.scale.x = across < 0 ? -1 : 1;
    /*
     * Stretched along the away-direction.
     *
     * A shadow cast by a light on the ground gets longer the further from it
     * you stand. Capped hard: past about a third again, an infantry silhouette
     * stops reading as a person and starts reading as a smear, and the whole
     * value of this feature is that the shapes are recognisable.
     */
    sprite.scale.y = 1 + Math.min(0.35, length / 4000);
    sprite.position.set(Math.round(here.x), Math.round(here.y));
    sprite.alpha = 0.82;
    this.container.addChild(sprite);
  }

  /** True once the silhouettes are down. They stay down. */
  get burnedIn(): boolean { return this.burned; }

  clear(): void {
    this.container.removeChildren().forEach((child) => child.destroy());
    this.container.visible = false;
    this.burned = false;
  }
}
