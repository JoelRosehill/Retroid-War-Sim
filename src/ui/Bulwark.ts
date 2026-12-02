/**
 * An army behind shields.
 *
 * IRON WALL halves incoming damage and, until now, showed nothing at all — the
 * design notes called it the buy that most changes a fight and the one the
 * audience cannot see. The numbers were never the problem and are not touched
 * here.
 *
 * ## Two halves, and the second is the one that matters
 *
 *  · The **bubble**, drawn here: a hex shell over every protected unit, pooled
 *    into one `Graphics` so a whole army costs one draw call. It says a unit is
 *    protected.
 *  · The **deflect**, raised in `SimEntity.takeDamage`: a flare and a shower of
 *    sparks wherever a round actually fails to get through. It says the
 *    protection is *working*, which is the part an audience can count.
 *
 * The split is deliberate and it is also the performance answer. An always-on
 * shader over four hundred units is the expensive way to say "protected"; a
 * cheap outline plus a flare on the frames something is genuinely struck says
 * more, for a fraction of the work, because the interesting frames are the ones
 * where fire is landing.
 *
 * ## On not generalising this yet
 *
 * `Frenzy` does the same job for RAGE and the two share a shape: read the buff
 * strength, mark the units, draw something batched, fall back by zoom. They do
 * not yet share enough *code* to be worth a base class — the aura is a ground
 * pool with embers, this is a shell with hit reactions, and the common part is
 * about six lines. If OVERCLOCK wants the same treatment, that is the third
 * case, and three is when it becomes a pattern worth extracting.
 */
import { Container, Graphics } from 'pixi.js';
import type { TeamId } from '../core/Config';
import { gridToScreen } from '../iso/Iso';
import { BUFF_INFO, BuffKind } from '../systems/Buffs';
import type { World } from '../systems/World';

/*
 * LOD thresholds, set from the measured broadcast range rather than guessed.
 *
 * The director frames somewhere around 0.6–0.95 across both halves of the split
 * screen; these sit below that, so the shells are on for everything the stream
 * shows and off only on a genuine map-scale view. See the note in `Frenzy`,
 * where getting this wrong twice is written up.
 */
const DETAIL_ZOOM = 0.35;

/**
 * Most shells drawn in one frame.
 *
 * Past this the army is a solid steel mass and another hundred outlines change
 * nothing a viewer can see. The units beyond the cap are still protected — the
 * deflect flare fires on every one of them, because that is raised by being hit
 * rather than by being drawn.
 */
const MAX_SHELLS = 140;

/** Seconds the shields take to snap up across the army when the buff lands. */
const RAISE_SECONDS = 0.7;

/** Points on the hex shell, precomputed — six vertices, drawn a few hundred times. */
const HEX = Array.from({ length: 6 }, (_, i) => {
  const a = (i / 6) * Math.PI * 2 + Math.PI / 6;
  return { x: Math.cos(a), y: Math.sin(a) };
});

export class Bulwark {
  readonly container = new Container();

  private readonly shapes = new Graphics();
  /** Stable point buffers: no short-lived arrays while hundreds of shells redraw. */
  private readonly shellPoints = Array.from(
    { length: MAX_SHELLS },
    () => new Array<number>(HEX.length * 2).fill(0),
  );
  private pointSlot = 0;
  private clock = 0;
  /** Seconds left of each side's shields-up wave. */
  private readonly raise: [number, number] = [0, 0];
  private lastSeq = 0;

  constructor(
    private readonly world: World,
    private readonly onActivate?: (team: TeamId, extended: boolean) => void,
  ) {
    this.container.addChild(this.shapes);
    this.container.eventMode = 'none';
  }

  update(dt: number, detailZoom = this.world.camera.zoom): void {
    this.clock += dt;
    this.shapes.clear();
    this.pointSlot = 0;
    this.noteActivation(dt);

    if (detailZoom < DETAIL_ZOOM) return;

    const alpha = this.world.buffs.strength(0, BuffKind.IronWall);
    const bravo = this.world.buffs.strength(1, BuffKind.IronWall);
    const activeSides = Number(alpha > 0) + Number(bravo > 0);
    if (activeSides === 0) return;

    // The budget is global. If both armies are fortified they divide it rather
    // than doubling the geometry precisely when the battle is already busiest.
    const perSide = Math.floor(MAX_SHELLS / activeSides);
    if (alpha > 0) this.drawShells(0, alpha, perSide);
    if (bravo > 0) this.drawShells(1, bravo, MAX_SHELLS - this.pointSlot);
  }

  /**
   * Catch an IRON WALL landing, so the shells can snap up rather than appear.
   *
   * The third reader of the announcement list, after the callout and the aimbot
   * lock-on — each independent, none aware of the others.
   */
  private noteActivation(dt: number): void {
    for (const t of [0, 1] as TeamId[]) {
      if (this.raise[t] > 0) this.raise[t] = Math.max(0, this.raise[t] - dt);
    }
    const list = this.world.buffs.announcements;
    for (let i = list.length - 1; i >= 0; i--) {
      const a = list[i];
      if (a.seq <= this.lastSeq) break;
      if (a.kind === BuffKind.IronWall) {
        this.raise[a.team] = RAISE_SECONDS;
        this.onActivate?.(a.team, a.extended);
      }
    }
    if (list.length > 0) this.lastSeq = Math.max(this.lastSeq, list[list.length - 1].seq);
  }

  private drawShells(team: TeamId, strength: number, budget: number): void {
    const steel = BUFF_INFO[BuffKind.IronWall].colour;
    const raising = this.raise[team] / RAISE_SECONDS;
    const units = this.world.unitsOf(team);

    /*
     * Sample across the whole formation instead of spending the complete budget
     * on the oldest 140 entities. Reinforcement-heavy battles otherwise left the
     * current front bare while shells were being drawn over units a camera could
     * not see. The stable ordinal sample neither allocates nor flickers.
     */
    let alive = 0;
    for (const unit of units) if (unit.alive) alive++;
    const target = Math.min(alive, budget);

    let drawn = 0;
    let ordinal = 0;
    for (const unit of units) {
      if (!unit.alive || drawn >= target) continue;
      const selected = target <= 1
        ? 0
        : Math.round(drawn * (alive - 1) / (target - 1));
      if (ordinal++ !== selected) continue;
      drawn++;

      const at = gridToScreen(unit.gx, unit.gy, unit.groundElevation + unit.z);
      const cx = at.x;
      const cy = at.y - 9;

      /*
       * The snap-up: shells start oversized and clamp down onto the unit.
       *
       * Staggered by unit id so the army closes up as a wave rather than in one
       * frame — a hundred shields appearing together is a cut, and a hundred
       * arriving over half a second is a formation bracing.
       */
      const own = Math.max(0, Math.min(1, raising * 1.6 - (unit.id % 9) * 0.07));
      const clamp = 1 + own * 1.1;

      // Infantry stay compact; tanks and mechs receive plating that reaches
      // their actual silhouette instead of the same undersized eleven pixels.
      const baseRadius = 9 + Math.min(12, unit.hitRadius * 7);
      const r = baseRadius * clamp;
      const alpha = strength * (0.42 + own * 0.38);

      /*
       * A hexagon, not a circle, and it is not decoration: a circle at this
       * scale is indistinguishable from the gift chevron's ring and from the
       * frenzy aura's pool. The flat facets are what make it read as plating.
       */
      const pts = this.shellPoints[this.pointSlot++];
      for (let i = 0; i < HEX.length; i++) {
        const p = HEX[i];
        pts[i * 2] = cx + p.x * r;
        pts[i * 2 + 1] = cy + p.y * r * 0.62;
      }
      this.shapes
        .poly(pts)
        .fill({ color: 0x22344b, alpha: strength * (0.055 + own * 0.1) })
        .stroke({ color: steel, width: 1.35, alpha });

      // A slow travelling highlight around the rim, so the shell looks powered
      // rather than drawn on. One extra segment per unit.
      const lit = Math.floor((this.clock * 1.6 + unit.id * 0.37) % 6);
      const a0 = HEX[lit];
      const a1 = HEX[(lit + 1) % 6];
      this.shapes
        .moveTo(cx + a0.x * r, cy + a0.y * r * 0.62)
        .lineTo(cx + a1.x * r, cy + a1.y * r * 0.62)
        .stroke({ color: 0xdcebff, width: 2.25, alpha: Math.min(1, alpha * 1.3) });
    }
  }
}
