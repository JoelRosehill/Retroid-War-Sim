/**
 * Two halves of one war. Always two.
 *
 * The blueprint for this is written for an engine with camera objects: point two
 * cameras at the world, render each to its own texture, show the textures in the
 * top and bottom halves. Pixi has no cameras — there is one scene graph and a
 * transform on it — so the same effect is produced by rendering the *same* world
 * container twice per frame with a different transform each time, into two render
 * textures, and drawing those into the two halves.
 *
 * That costs two full-scene renders per frame, every frame, which is the real
 * price of this feature and it is paid unconditionally.
 *
 * There used to be a merge: when the two armies closed to within twenty-six tiles
 * the halves slid away and the broadcast became one full-screen view, which saved
 * a render and looked dramatic the first time. It was the wrong idea. The split is
 * the format — it is what makes the page legible as *two sides*, it is where each
 * army's numbers and buffs live, and a layout that rearranges itself exactly when
 * the fighting gets interesting is a layout the audience has to re-read at the
 * worst possible moment. A viewer should never wonder which screen they are
 * looking at.
 *
 * Portrait only. A 1080x1920 frame gives each half 1080x960, which is a sensible
 * viewport; doing this in landscape would give two letterboxes.
 *
 * The one thing that *does* move the halves is an instant replay, and it moves
 * them all the way: both slide clear of the frame, off the top and off the
 * bottom, and what was behind them the whole time — one full-screen picture — is
 * what the replay plays on. See `setReveal`. That is not the layout rearranging
 * itself, which is the thing this file argues against above; it is the layout
 * getting out of the way of something else entirely and then coming straight
 * back. The audience never has to work out which screen they are looking at,
 * because during those few seconds there is only one.
 */
import {
  Container, Graphics, RenderTexture, Sprite, Text, TextStyle, type Renderer,
} from 'pixi.js';
import { TEAMS, TILE_H, TILE_W } from '../core/Config';
import { gridToScreen } from '../iso/Iso';
import type { World } from '../systems/World';
import { LiveShots, type Shot } from './LiveShots';

/** Zoom used for each half. Tighter than the fullscreen view: less ground, more war. */
const HALF_ZOOM = 1.5;

export class SplitScreen {
  readonly container = new Container();

  /**
   * Everything belonging to the upper picture, and everything belonging to the
   * lower one, each in its own container.
   *
   * The grouping exists so a replay can move a whole half — its picture, its
   * caption and its share of the seam — by setting one y. Positions inside a
   * group stay in frame coordinates, so nothing else in this file has to know
   * the halves can move.
   */
  private readonly upper = new Container();
  private readonly lower = new Container();
  private readonly halves: [Sprite, Sprite];
  private readonly textures: [RenderTexture, RenderTexture];
  /** The seam, split along its own middle so each half takes half of it away. */
  private readonly seams: [Graphics, Graphics] = [new Graphics(), new Graphics()];
  /** Says what each half is looking at, and why. */
  private readonly director: LiveShots;
  private readonly captions: [Text, Text];
  private shots: [Shot, Shot];

  private width = 1080;
  private height = 1920;
  /** 0 = the broadcast as normal; 1 = both halves clear of the frame. */
  private reveal = 0;

  constructor(private readonly world: World, renderer: Renderer) {
    const halfHeight = Math.floor(this.height / 2);
    this.textures = [
      RenderTexture.create({ width: this.width, height: halfHeight }),
      RenderTexture.create({ width: this.width, height: halfHeight }),
    ];
    this.halves = [new Sprite(this.textures[0]), new Sprite(this.textures[1])];
    this.upper.addChild(this.halves[0], this.seams[0]);
    this.lower.addChild(this.halves[1], this.seams[1]);
    this.container.addChild(this.upper, this.lower);

    this.director = new LiveShots(world);
    this.shots = this.director.update(0);
    const caption = (parent: Container) => {
      const text = new Text({
        text: '',
        style: new TextStyle({
          fontFamily: 'monospace', fontSize: 18, fontWeight: 'bold',
          fill: 0xf2e6c8, letterSpacing: 2,
        }),
      });
      text.anchor.set(0, 0);
      parent.addChild(text);
      return text;
    };
    // Each caption belongs to the half it describes, so it leaves with it.
    this.captions = [caption(this.upper), caption(this.lower)];
    /*
     * Opposite corners, so each half reads as one row along the seam.
     *
     * The upper half carries ALPHA's readout on the left and its caption on the
     * right; the lower half carries its caption on the left and BRAVO's readout
     * on the right. Right-anchoring the upper caption also means it grows away
     * from ALPHA's numbers as the text lengthens — captions run from
     * "ALPHA COMMAND" to "ALPHA DEFENDS — BARRACKS".
     */
    this.captions[0].anchor.set(1, 1);

    void renderer;
    this.layout();
  }

  resize(width: number, height: number): void {
    this.width = width;
    this.height = height;
    const halfHeight = Math.floor(height / 2);
    for (let i = 0; i < 2; i++) {
      this.textures[i].resize(width, halfHeight);
    }
    this.layout();
  }

  private layout(): void {
    const halfHeight = Math.floor(this.height / 2);
    this.halves[0].position.set(0, 0);
    this.halves[1].position.set(0, halfHeight);

    // The seam. Drawn as a hard line in both team colours meeting in the middle,
    // so the division reads as deliberate rather than as a rendering artefact.
    // Two pixels of it belong to each half, which is what lets it tear cleanly
    // down the middle when the halves part.
    for (let i = 0; i < 2; i++) {
      const top = halfHeight - 2 + i * 2;
      this.seams[i].clear()
        .rect(0, top, this.width / 2, 2).fill({ color: TEAMS[0].accent })
        .rect(this.width / 2, top, this.width / 2, 2).fill({ color: TEAMS[1].accent });
    }

    // Bottom-right of the upper half, opposite ALPHA's readout; and top-left of
    // the lower half, opposite BRAVO's. Both sit on the seam's own baseline.
    this.captions[0].position.set(this.width - 32, halfHeight - 12);
    this.captions[1].position.set(32, halfHeight + 12);
    this.applyReveal();
  }

  /**
   * Part the halves. 0 is the broadcast as normal; 1 puts both off the frame.
   *
   * Travel is exactly half the frame in each direction, which is the least that
   * clears everything: the upper picture ends where the seam was and the lower
   * one starts there, so half a frame of travel takes each of them fully out.
   */
  setReveal(amount: number): void {
    const next = amount < 0 ? 0 : amount > 1 ? 1 : amount;
    if (next === this.reveal) return;
    this.reveal = next;
    this.applyReveal();
  }

  private applyReveal(): void {
    const travel = Math.round(Math.floor(this.height / 2) * this.reveal);
    this.upper.y = -travel;
    this.lower.y = travel;
  }

  /**
   * Point both halves at one thing, and let the director have them back after.
   *
   * The split exists to show two places at once, which is the right answer to
   * every event in the game except one. The world-destruction sequence has no
   * "affected team" — everyone is the affected team — so for thirty seconds
   * both halves frame the whole board from the epicentre and the rotation of
   * bases and marching columns stops. See `WorldEnd`.
   *
   * The captions go with them: a lower third reading "ALPHA · FRONT LINE" over
   * a map being annihilated is a label for a shot that is no longer happening.
   *
   * @param at grid point to frame, or null to hand the halves back.
   * @param spanTiles how much of the grid to fit in a half. Both halves get the
   *   same framing, deliberately — this is the one event where a viewer should
   *   not be able to tell the two apart.
   */
  takeOver(
    at: { gx: number; gy: number; elevation?: number; label: string } | null,
    spanTiles = 0,
  ): void {
    this.override = at;
    this.overrideSpan = spanTiles;
  }

  private override: {
    gx: number; gy: number; elevation?: number; label: string;
  } | null = null;
  private overrideSpan = 0;

  /**
   * What the halves are actually rendered at.
   *
   * Public and separated from the render pass so it can be *read* — the framing
   * of the broadcast's two halves is the thing most likely to be wrong about a
   * takeover, and it was previously a local inside a private method that only
   * runs on `/live`. Inferring it from a screenshot is how it got shipped wrong
   * twice; `__retroid.endState()` reports this now.
   *
   * `HALF_ZOOM` is the ordinary broadcast framing, and it is worth knowing how
   * close that is: 1.5 puts about eleven tiles across the frame. Any takeover
   * that wants to read as *close* has to approach that number, not merely be
   * closer than the wide shot it came from.
   */
  currentZoom(span = 0): number {
    const wanted = this.override ? this.overrideSpan : span;
    if (wanted <= 0) return HALF_ZOOM;
    const halfHeight = Math.floor(this.height / 2);
    /*
     * Never *tighter* than the standard framing.
     *
     * A span smaller than the eleven tiles a half normally shows would push the
     * camera in rather than out, and nothing that asks for a span wants that —
     * they ask because the subject does not fit. Clamping here means a shot can
     * only ever widen, so the broadcast's sense of scale has one direction.
     */
    return Math.min(
      HALF_ZOOM,
      this.width / (wanted * TILE_W),
      halfHeight / (wanted * TILE_H),
    );
  }

  /**
   * What each half is actually framed at, and on what.
   *
   * Public for the same reason  is: the framing of these two halves
   * is the thing most often wrong about this broadcast and the thing a
   * screenshot answers worst. A capital-ship duel widening the lower half is
   * invisible in a still — you cannot tell a wide shot from a close one without
   * the number — so the number is readable from .
   */
  get framing(): {
    label: string; span: number; elevation: number; zoom: number;
  }[] {
    return this.shots.map((shot) => ({
      label: shot.label,
      span: shot.span ?? 0,
      elevation: Number((shot.elevation ?? 0).toFixed(2)),
      zoom: Number(this.currentZoom(shot.span ?? 0).toFixed(3)),
    }));
  }

  update(dt: number): void {
    if (this.override) {
      this.captions[0].text = this.override.label;
      this.captions[1].text = this.override.label;
      return;
    }
    this.shots = this.director.update(dt);
    this.captions[0].text = this.shots[0].label;
    this.captions[1].text = this.shots[1].label;

  }

  /** Draw both halves. Called before the main render, every frame. */
  render(renderer: Renderer, worldRoot: Container): void {
    const saved = {
      x: worldRoot.position.x, y: worldRoot.position.y,
      sx: worldRoot.scale.x, sy: worldRoot.scale.y,
    };
    const halfHeight = Math.floor(this.height / 2);

    // The upper half is whatever the director says is the battle; the lower half
    // is its rotation of bases and marching columns.
    /*
     * While both halves show the same thing, render it once.
     *
     * The split's whole cost is that it draws the entire scene twice into two
     * render textures, every frame. During the world-destruction sequence both
     * halves are deliberately framed identically — see `takeOver` — so the
     * second pass is a pixel-for-pixel copy of the first, and on the heaviest
     * frames in the product it is being paid for nothing.
     *
     * Rendering once and pointing the second sprite at the same texture halves
     * the scene cost of exactly the thirty seconds that need it most. It is only
     * correct because the framing is identical, which is why the check is on the
     * override rather than on a comparison of the two shots.
     */
    const halves = this.override ? 1 : 2;
    for (let half = 0; half < halves; half++) {
      const focus = this.override ?? this.shots[half];
      /*
       * Aircraft are drawn above their grid coordinate. Project the shot at the
       * same elevation as the entity view or the centre of a capital-ship shot
       * is its ground shadow, with the 10,000-coin hull outside the half.
       */
      const at = gridToScreen(focus.gx, focus.gy, focus.elevation ?? 0);
      /*
       * Fitted to the half rather than to the frame.
       *
       * A band is half as tall as it is meant to be, so the zoom that frames a
       * whole map on `/admin` crops it here. Both axes are honoured and the
       * tighter one wins, which is the same rule `CinematicCamera.zoomForSpan`
       * follows for exactly the same reason.
       */
      const zoom = this.currentZoom(
        this.override ? 0 : this.shots[half].span ?? 0,
      );
      worldRoot.scale.set(zoom);
      worldRoot.position.set(
        Math.round(this.width / 2 - at.x * zoom),
        Math.round(halfHeight / 2 - at.y * zoom),
      );
      /*
       * Cull to this half, not to the camera and not to nothing.
       *
       * These passes are not the camera's, so the camera's culling does not
       * apply to them. The first fix for that switched the whole world on
       * before both passes, which drew correctly and paid for every sprite on
       * the map twice a frame. Each half now shows what it can see: the same
       * inversion the camera uses, with the half's own size, plus the ground
       * an elevated subject (a ship, a saucer) is drawn above.
       */
      const reach = (this.width / (TILE_W * zoom) + halfHeight / (TILE_H * zoom)) * 0.5
        + 6 + (focus.elevation ?? 0);
      this.world.syncViewsFor({
        x0: focus.gx - reach, y0: focus.gy - reach,
        x1: focus.gx + reach, y1: focus.gy + reach,
      });
      renderer.render({
        container: worldRoot, target: this.textures[half], clear: true,
      });
    }
    // Both sprites read whichever textures are current: one shared during the
    // takeover, their own the rest of the time.
    this.halves[0].texture = this.textures[0];
    this.halves[1].texture = this.textures[halves === 1 ? 0 : 1];

    worldRoot.position.set(saved.x, saved.y);
    worldRoot.scale.set(saved.sx, saved.sy);
  }
}
