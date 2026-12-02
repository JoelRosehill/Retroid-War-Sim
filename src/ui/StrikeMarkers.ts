/**
 * A reticle over whatever the silo's munitions are about to hit.
 *
 * A cruise missile or an orbital strike is the most consequential thing that
 * happens in a match and the easiest to miss: it crosses the map in a couple of
 * seconds and the first the viewer knows of it is a crater. Marking the aim
 * point while the weapon is still in the air turns that into something you can
 * watch arrive — the shot is telegraphed, and the explosion lands where the
 * screen already told you it would.
 *
 * Drawn at half opacity on purpose. This is an aiming mark, not a unit, and at
 * full strength it competes with the battle it is pointing at.
 */
import { Container, Sprite, type Texture } from 'pixi.js';
import { TEAMS, type TeamId } from '../core/Config';
import { gridToScreen } from '../iso/Iso';
import type { World } from '../systems/World';

/** How solid the mark reads. */
const MARKER_ALPHA = 0.5;
/** Beats per second of the pulse, so a live mark never sits perfectly still. */
const PULSE_RATE = 3.2;
/**
 * How much ground each mark covers, in tiles.
 *
 * Two marks, two sizes, because they mean very different things. A cruise
 * missile frames a squad; an orbital strike frames the piece of the map that is
 * about to stop existing, and it is drawn big enough that the viewer has time to
 * understand what is coming while the thing is still in the air.
 */
const MARK_TILES = { missile: 3, orbital: 9 } as const;

export interface StrikeTextures {
  readonly missile: Texture;
  readonly orbital: Texture;
}

export class StrikeMarkers {
  readonly container = new Container();

  private readonly pool: Sprite[] = [];
  private clock = 0;

  constructor(
    private readonly world: World,
    private readonly textures: StrikeTextures,
  ) {
    this.container.eventMode = 'none';
  }

  update(dt: number): void {
    this.clock += dt;
    let used = 0;

    for (const team of [0, 1] as TeamId[]) {
      for (const unit of this.world.unitsOf(team)) {
        // One-shot munitions are the silo's: the cruise missile and the
        // orbital strike. Everything else that flies comes home again.
        if (!unit.alive || !unit.isAirborne) continue;
        if (!('oneShot' in unit.def) || !unit.def.oneShot) continue;

        const target = unit.target;
        if (!target || !target.alive) continue;

        const kind = unit.def.strikeMark ?? 'missile';
        const texture = kind === 'orbital' ? this.textures.orbital : this.textures.missile;
        const sprite = this.spriteAt(used++);
        if (sprite.texture !== texture) sprite.texture = texture;

        const at = gridToScreen(target.centreX, target.centreY, 0);
        sprite.position.set(Math.round(at.x), Math.round(at.y));
        /*
         * The missile mark wears the firing side's colour; the orbital mark does
         * not. An orbital strike is not that army's weapon in the way a rifle is
         * — it arrives from outside the battle and kills whatever is under it —
         * so it keeps a colour neither side owns, and a viewer never has to work
         * out whose it is before knowing to look.
         */
        sprite.tint = kind === 'orbital' ? 0xffffff : TEAMS[team].accent;
        // A slow pulse, so a mark that has been on screen for a second still
        // reads as live rather than as part of the terrain.
        const pulse = 0.9 + Math.sin(this.clock * PULSE_RATE) * 0.1;
        sprite.scale.set(this.scaleFor(kind, texture) * pulse);
        sprite.alpha = MARKER_ALPHA;
        sprite.visible = true;
      }
    }

    for (let i = used; i < this.pool.length; i++) this.pool[i].visible = false;
  }

  private scaleFor(kind: 'missile' | 'orbital', texture: Texture): number {
    return (MARK_TILES[kind] * 64) / Math.max(1, texture.width);
  }

  private spriteAt(index: number): Sprite {
    let sprite = this.pool[index];
    if (!sprite) {
      sprite = new Sprite(this.textures.missile);
      sprite.anchor.set(0.5, 0.5);
      this.pool[index] = sprite;
      this.container.addChild(sprite);
    }
    return sprite;
  }
}
