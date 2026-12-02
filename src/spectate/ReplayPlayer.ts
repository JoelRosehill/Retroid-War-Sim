/** Render-only instant replay playback. The live simulation is never rewound. */
import { Container, Graphics, Sprite, Text, TextStyle } from 'pixi.js';
import { HALF_H, HALF_W, Layer, TEAMS, TILE_H, TILE_W } from '../core/Config';
import { clamp, headingToFacing8 } from '../core/MathUtils';
import { isAircraft, isBuilding, isDefense, isVehicle } from '../data/types';
import { depthKey, gridToScreen } from '../iso/Iso';
import { GOLDEN_TANK_HERO_SPRITES, WALK_CYCLE } from '../render/SpriteLibrary';
import { Colors } from '../render/Palette';
import type { World } from '../systems/World';
import { HeroKind } from '../systems/Heroes';
import type { KillRecord } from '../systems/ShotLog';
import type { CameraSnapshot } from '../iso/CinematicCamera';
import { AudioBus } from '../ui/AudioBus';
import { KillCam } from './KillCam';
import { MAX_FLIGHT, PREROLL_SOURCE, IMPACT_SOURCE, rampAt } from './ReplayRamp';
import {
  killHeadline,
  replayDefAt,
  ReplayFlags,
  type ReplayClip,
  type ReplayCue,
  type ReplayEntityState,
  type ReplayProjectileState,
} from './ReplayTape';

/**
 * The old fixed playback speed, kept for the one case that still has no killing
 * blow to build an edit around: a structure that fell to something the shot log
 * could not attribute. Everything else runs on `ReplayRamp`.
 */
const PLAYBACK_RATE = 0.25;
const SOURCE_WINDOW = 3.5;
/**
 * Widest a kill may be framed, in tiles.
 *
 * Twice the old limit, because the old limit was chosen for a shot of a crowd
 * and this one has to hold a shooter and a target that may be thirty tiles
 * apart — which is exactly the kill most worth replaying. Past this the shot
 * frames the impact instead and puts an arrow on the frame edge pointing at
 * where the fire came from; see `frameKill`.
 */
const MAX_KILL_SPAN = 46;
/** Margin around the framed box, as a share of its size. The brief's 20%. */
const FRAME_MARGIN = 1.2;
/** How far the shot is pulled off centre toward the victim. Also the brief's. */
const VICTIM_BIAS = 0.2;
/** How far from the cue an entity still counts as part of the action. */
const INVOLVED_RADIUS = 26;
/*
 * How tight the shot is allowed to be.
 *
 * A replay framed on every mobile unit near the cue pulls back until the
 * casualties are a few pixels across and most of the screen is empty ground —
 * which is what "the replay shows just an empty field" looks like. Framing on
 * the units that actually died lets the shot come in much closer.
 *
 * Closer than the live shot ever goes, deliberately. A replay is not another
 * pass over the battle; it is the one moment the battle turned on, and on a
 * phone held at arm's length a soldier eleven tiles out is four pixels tall.
 * The live camera has to keep the fight legible as a whole — this does not.
 */
const MIN_REPLAY_SPAN = 7;
const MAX_REPLAY_SPAN = 22;
/** Casualties needed before the shot is framed on them rather than the crowd. */
const MIN_CASUALTIES_TO_FRAME = 2;
/** How far from the cue a casualty still belongs to the same event. */
const EVENT_RADIUS = 20;
/** Seconds a death marker keeps flashing after the unit is gone. */
const MARKER_LIFETIME = 1.6;
/**
 * How much of the frame's height the event should take up.
 *
 * Only ever binds in portrait. `zoomForSpan` fits a span across *both* axes and
 * takes whichever is tighter, which is right for a shot that has to contain
 * something — but a span of tiles is a diamond twice as wide as it is tall, so
 * on a 9:16 broadcast the width is always the binding constraint and the camera
 * pulls back until the whole diamond fits a width it did not need to fit. The
 * result was a replay that framed properly on the operator station and looked
 * like a wide establishing shot on the stream, which is where it matters.
 *
 * Filling the height instead crops the diamond's left and right tips, which are
 * empty ground: nothing that happened is out there.
 */
const FRAME_FILL = 0.55;
/** Never crop more than this multiple of the shot that would fit whole. */
const MAX_CROP = 2;

interface ReplayActor {
  defIndex: number;
  team: number;
  readonly root: Container;
  readonly body: Sprite;
  readonly turret: Sprite;
  readonly rotor: Sprite;
  readonly shadow: Sprite;
  readonly heroRoot: Container;
  readonly heroPlate: Graphics;
  readonly heroCrown: Graphics;
  readonly heroName: Text;
  heroKey: string;
}

function roman(value: number): string {
  const table: readonly (readonly [number, string])[] = [
    [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I'],
  ];
  let left = Math.max(1, Math.min(39, Math.floor(value)));
  let out = '';
  for (const [amount, glyph] of table) {
    while (left >= amount) { out += glyph; left -= amount; }
  }
  return out;
}

export class ReplayPlayer {
  readonly worldLayer = new Container();
  readonly overlay = new Container();

  private readonly shadowLayer = new Container();
  private readonly bodyLayer = new Container();
  private readonly marks = new Graphics();
  private readonly shade = new Graphics();
  private readonly scanlines = new Graphics();
  private readonly caption: Text;
  private readonly actors: ReplayActor[] = [];
  private readonly rounds: Sprite[] = [];
  private readonly state: ReplayEntityState = {
    id: 0, x: 0, y: 0, z: 0, facing: 0, aimFacing: 0,
    team: 0, defIndex: 0, flags: 0,
    health: 1, hero: null,
  };
  private readonly round: ReplayProjectileState = {
    x: 0, y: 0, z: 0, rotation: 0, alpha: 1, scale: 1, scaleY: 1, texture: null,
  };

  /**
   * Everyone who died during this clip, with where and when they fell.
   *
   * A replay of a wiped wave is unreadable if the wave is indistinguishable
   * from the crowd around it: units simply stop existing between two frames and
   * nothing marks which ones they were. These drive both the framing and the
   * team-coloured markers.
   */
  private readonly casualties = new Map<number, {
    x: number; y: number; team: number; lastFrame: number; defIndex: number;
  }>();
  /**
   * Scratch for the casualty scan, kept between replays.
   *
   * The scan walks every entity in every frame of the clip — three hundred
   * frames of up to five hundred entities — and it runs on the frame the replay
   * starts. Allocating a record per row cost a hundred and fifty thousand short-
   * lived objects in one frame, which showed up as a visible stall at exactly
   * the moment the broadcast's two halves start moving apart. Reusing one record
   * per entity brings that down to a few hundred for the whole scan.
   */
  private readonly lastSeen = new Map<number, {
    x: number; y: number; team: number; lastFrame: number; defIndex: number;
  }>();

  private cueAt: { gx: number; gy: number } | null = null;
  /** The entity the cue names, marked more heavily than the rest. */
  private subjectId = 0;
  private clip: ReplayClip | null = null;
  private frameW = 1920;
  private frameH = 1080;
  private sourceStart = 0;
  private sourceDuration = 0;
  private realElapsed = 0;

  /** The killing blow this replay is about, when the cue carried one. */
  private kill: KillRecord | null = null;
  private readonly killCam: KillCam;
  /** Seconds the round was in the air. Drives the shot segment's speed. */
  private flight = 0;
  /** Where the broadcast was when the cut happened, to push in from and back to. */
  private liveCamera: CameraSnapshot | null = null;
  private shot = { gx: 0, gy: 0, spanTiles: 0 };
  private reduced = typeof matchMedia === 'function'
    && matchMedia('(prefers-reduced-motion: reduce)').matches;

  constructor(private readonly world: World) {
    this.bodyLayer.sortableChildren = true;
    this.killCam = new KillCam(world.map);
    this.killCam.setReducedMotion(this.reduced);
    /*
     * The kill cam goes on top of the bodies, and that ordering is the x-ray.
     *
     * A replay draws its own actors above the terrain and every prop, and this
     * layer above those — so the outline on a killer standing behind a rock or
     * below a terrace is never occluded by anything. See `KillCam.outline`.
     */
    this.worldLayer.addChild(this.shadowLayer, this.bodyLayer, this.marks,
      this.killCam.worldLayer);
    this.worldLayer.visible = false;

    this.caption = new Text({
      text: 'REPLAY',
      style: new TextStyle({
        fontFamily: 'monospace', fontSize: 18, fontWeight: 'bold',
        fill: Colors.hudGold, letterSpacing: 4,
      }),
    });
    this.caption.anchor.set(0.5, 0);
    this.overlay.addChild(this.shade, this.scanlines, this.caption,
      this.killCam.overlay);
    this.overlay.visible = false;
    this.overlay.eventMode = 'none';
  }

  resize(width: number, height: number): void {
    this.frameW = width;
    this.frameH = height;
    this.shade.clear().rect(0, 0, width, height).fill({ color: 0x07121b, alpha: 0.2 });
    this.scanlines.clear();
    for (let y = 0; y < height; y += 5) {
      this.scanlines.rect(0, y, width, 1).fill({ color: 0x8fb7c7, alpha: 0.045 });
    }
    this.caption.position.set(Math.round(width / 2), 88);
    this.killCam.resize(width, height);
  }

  begin(clip: ReplayClip, cue: ReplayCue): boolean {
    if (!clip.isValid || clip.frameCount === 0) return false;
    this.clip = clip;
    this.realElapsed = 0;
    this.kill = cue.kill ?? null;
    this.liveCamera = this.world.camera.snapshot();
    this.worldLayer.visible = true;
    this.overlay.visible = true;
    this.cueAt = { gx: cue.gx, gy: cue.gy };
    this.subjectId = cue.entityId ?? 0;

    if (this.kill) {
      /*
       * Refused outright when the footage does not contain the event.
       *
       * A clip is ten seconds of a ring buffer and a cue can outlive it — the
       * operator's manual replay reaches back thirty. Drawing this kill's
       * nameplates and trajectory over frames recorded a minute later would put
       * a confident, entirely false picture on the broadcast, which is worse
       * than the missing replay it replaces.
       */
      const impactIn = this.kill.shot.impactAt;
      if (impactIn < clip.startAt || impactIn > clip.endAt) {
        this.clip = null;
        this.worldLayer.visible = false;
        this.overlay.visible = false;
        return false;
      }
      /*
       * Anchored on the round, not on the cue.
       *
       * The window has to put the impact at a known point on the ramp — the
       * hit stop lands on it — so it is measured backwards from when the round
       * actually arrived: a run-up, the flight itself, and the aftermath. A cue
       * arrives up to two seconds after the death it describes, so anchoring on
       * the cue put the impact somewhere different in every replay.
       */
      this.flight = clamp(
        this.kill.shot.impactAt - this.kill.shot.firedAt, 0, MAX_FLIGHT,
      );
      this.sourceDuration = PREROLL_SOURCE + this.flight + IMPACT_SOURCE;
      const impact = this.kill.shot.impactAt - clip.startAt;
      this.sourceStart = clamp(
        impact - PREROLL_SOURCE - this.flight,
        0, Math.max(0, clip.duration - this.sourceDuration),
      );
      this.findCasualties(clip);
      this.shot = this.frameKill(this.kill);
      // The slug line replaces it, and says considerably more.
      this.caption.text = '';
      this.caption.alpha = 0;
    } else {
      this.flight = 0;
      this.sourceDuration = Math.min(SOURCE_WINDOW, clip.duration);
      const idealStart = cue.at - clip.startAt - (this.sourceDuration - 0.8);
      this.sourceStart = clamp(idealStart, 0, Math.max(0, clip.duration - this.sourceDuration));
      this.caption.text = `REPLAY // ${cue.label}`;
      this.caption.alpha = 1;
      /*
       * Frame the whole engagement, not the thing that died.
       *
       * The fallback for a structure loss nothing could be attributed to.
       * Scanning the clip for everyone who took part, across its whole
       * duration, puts the approach back in frame.
       */
      this.findCasualties(clip);
      this.shot = this.framingFor(clip, cue);
    }

    this.killCam.begin(this.kill, this.shot);
    /*
     * Take the mix down on the cut.
     *
     * The one part of the brief's audio treatment this game can already say:
     * `AudioBus` exists to make the battle go quiet for a ceremony, and a cut
     * to a replay is the same request. It declines on its own if a gift ducked
     * recently, which is the right answer — two overlapping silences read as a
     * fault. The rest of that section (a scrub on the transition, a pitched-down
     * gunshot under the slow section, a tone under the freeze) would need sounds
     * this project does not have, and is not built.
     */
    AudioBus.get().duck();
    /*
     * `snapTo`, not `cut`.
     *
     * `cut` jumps the aim point but leaves the *zoom* easing toward its target,
     * which is right for the director moving between shots of one battle and
     * wrong here: a replay is different footage, and it opened at whatever
     * magnification the live camera happened to be on, spending its first
     * seconds gliding inward. Nothing about a replay should ease except the
     * push-in this now drives deliberately; see `applyCamera`.
     */
    this.applyCamera(this.reduced ? 1 : 0, 1);
    this.renderFrame(0);
    return true;
  }

  /**
   * Frame the relationship, not the point.
   *
   * This is the fix the whole rewrite turns on. The old shot was centred on a
   * position and sized to hold a crowd, which is why the reticle sat on empty
   * ground with the killer somewhere off screen. A kill has *two* ends and a
   * line between them, and all three go in the box:
   *
   * - the killer where they were standing when they fired, which is not where
   *   they are now and may be somewhere they have since died,
   * - the victim where they fell,
   * - every sample of the round's flight, so an arc that swings wide is inside
   *   the frame rather than cropped out of it,
   * - and anybody else the same shot killed.
   *
   * Then a fifth of the box's size as margin, and the centre pulled a fifth of
   * the way toward the victim — the impact is the payoff and deserves the
   * visual weight.
   *
   * When that box is too big to be worth showing — fire from orbit, a capital
   * ship shooting across half the map — the shot falls back to the impact and
   * the direction the fire came from is put on the frame edge instead. See
   * `KillCam.setIncoming`.
   */
  private frameKill(kill: KillRecord): { gx: number; gy: number; spanTiles: number } {
    const victim = { x: kill.victim.x, y: kill.victim.y };
    let minX = victim.x;
    let maxX = victim.x;
    let minY = victim.y;
    let maxY = victim.y;
    const include = (x: number, y: number): void => {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    };

    for (const other of kill.alsoKilled) include(other.x, other.y);
    const impactOnly = { minX, maxX, minY, maxY };

    if (kill.killer) include(kill.killer.x, kill.killer.y);
    const samples = kill.shot.samples;
    for (let i = 0; i + 3 < samples.length; i += 4) include(samples[i + 1], samples[i + 2]);

    /*
     * The span comes from the box; the bias only spends what the margin leaves.
     *
     * Measuring the span *from the biased centre* — which is what this did
     * first — makes the bias pay for itself twice: pulling the shot four tiles
     * toward the victim adds eight tiles to the span needed to still contain
     * the killer. A thirty-four tile sniper shot, which is the case this whole
     * feature exists for, came out needing fifty-two and fell through to the
     * off-frame fallback.
     *
     * So the box decides the size, the margin gives it room, and the bias moves
     * the centre only as far as that room allows.
     */
    let span = Math.max(maxX - minX, maxY - minY) * FRAME_MARGIN + 3;
    let gx = (minX + maxX) * 0.5;
    let gy = (minY + maxY) * 0.5;
    if (span <= MAX_KILL_SPAN) {
      const half = span / 2;
      gx = clamp(gx + (victim.x - gx) * VICTIM_BIAS, maxX - half, minX + half);
      gy = clamp(gy + (victim.y - gy) * VICTIM_BIAS, maxY - half, minY + half);
      this.killCam.setIncoming(null);
      return { gx, gy, spanTiles: clamp(span, MIN_REPLAY_SPAN, MAX_KILL_SPAN) };
    }

    // Too wide to hold both ends. Frame the impact, and say where the fire came
    // from rather than pretending it came from nowhere.
    gx = (impactOnly.minX + impactOnly.maxX) * 0.5;
    gy = (impactOnly.minY + impactOnly.maxY) * 0.5;
    span = clamp(
      Math.max(impactOnly.maxX - impactOnly.minX, impactOnly.maxY - impactOnly.minY)
        * FRAME_MARGIN + 6,
      MIN_REPLAY_SPAN, MAX_KILL_SPAN,
    );
    const from = kill.killer ?? { x: kill.shot.ox, y: kill.shot.oy };
    const dx = from.x - gx;
    const dy = from.y - gy;
    this.killCam.setIncoming({
      // Grid to the screen's own axes, so the arrow points where the shooter
      // actually is on the picture rather than where they are on the map.
      dx: dx - dy,
      dy: (dx + dy) * 0.5,
      label: `${(kill.killer?.name ?? kill.sourceLabel ?? 'INCOMING').toUpperCase()}`
        + `  ${Math.round(Math.hypot(dx, dy))} TILES`,
    });
    return { gx, gy, spanTiles: span };
  }

  /**
   * Put the camera where this frame of the edit wants it.
   *
   * @param framing 0 at the live shot the cut came from, 1 at the replay's own.
   * @param drift a slow push-in accumulated over the clip, so the shot is never
   *   completely static — a still replay reads as a screenshot with a caption.
   */
  private applyCamera(framing: number, drift: number): void {
    const target = this.shot;
    const zoom = this.zoomFor(target.spanTiles) * drift;
    /*
     * Aimed at the ground the fight is standing on, not at sea level.
     *
     * `gridToScreen` lifts a tile by its elevation, so a camera centred on a
     * grid point with no elevation puts a firefight on a plateau in the top
     * half of the frame with a third of the picture spent on empty ground
     * below it. Measured on the first browser screenshot: the action spanned
     * y 250-690 in a 1244-tall frame whose centre is 622.
     */
    const ground = this.world.map.elevationAt(target.gx | 0, target.gy | 0);
    const live = this.liveCamera;
    if (!live || framing >= 1) {
      this.world.camera.snapTo(target.gx, target.gy, zoom, ground);
      return;
    }
    this.world.camera.snapTo(
      live.focusX + (target.gx - live.focusX) * framing,
      live.focusY + (target.gy - live.focusY) * framing,
      live.zoom + (zoom - live.zoom) * framing,
      live.focusElevation + (ground - live.focusElevation) * framing,
    );
  }

  /**
   * Draw the rounds that were in flight on this frame.
   *
   * Without these a replay is people falling over for no visible reason: the
   * shot that killed them travelled and landed entirely between two recorded
   * positions, so the tape showed the before and the after and nothing between.
   */
  /**
   * Put a target box on every unit this replay is about.
   *
   * A replay without this is a crowd of pixel soldiers and some explosions, and
   * a viewer has no way of knowing which of them the caption is counting — the
   * units that are about to die look exactly like the units standing next to
   * them, and once they are gone there is nothing left to say they were ever
   * there. The marks are the difference between showing footage and showing an
   * event.
   *
   * Three states, and they are all doing the same job from different sides:
   *
   * - **Alive**, a bracket around the unit's own footprint in the colour of the
   *   side that is about to lose it, pulsing. Sized from the definition rather
   *   than fixed, so a tank is boxed like a tank and a headquarters like a
   *   headquarters.
   * - **The subject**, the thing the cue is actually about, gets a heavier
   *   bracket and a ring, so a replay captioned for one building does not lose
   *   it among thirty marked infantry.
   * - **Dead**, a ring snapping outward and a cross left at the spot, fading.
   *   The snap is what makes the moment of death readable at quarter speed.
   */
  private renderCasualtyMarks(clip: ReplayClip, frame: number): void {
    this.marks.clear();
    if (this.casualties.size === 0) return;

    const seconds = clip.frameCount > 0 ? clip.duration / clip.frameCount : 1 / 30;
    const pulse = 0.55 + 0.45 * Math.sin(this.realElapsed * 9);

    // Still alive at this point in the clip: box them where they stand.
    const count = clip.entityCount(frame);
    const alive = new Set<number>();
    for (let i = 0; i < count; i++) {
      if (!clip.readEntity(frame, i, this.state)) continue;
      if (!this.casualties.has(this.state.id)) continue;
      alive.add(this.state.id);

      const ground = this.world.map.elevationAt(this.state.x | 0, this.state.y | 0);
      const at = gridToScreen(this.state.x, this.state.y, ground + this.state.z);
      const colour = TEAMS[this.state.team].accent;
      const box = this.reticleFor(this.state.defIndex);
      const subject = this.state.id === this.subjectId;

      this.bracket(
        at.x, at.y + box.cy, box.hw, box.hh, colour,
        (subject ? 0.85 : 0.6) + 0.15 * pulse, subject ? 3 : 2,
      );
      if (subject) {
        this.marks
          .circle(at.x, at.y + box.cy, box.hw + 7 + pulse * 3)
          .stroke({ color: colour, width: 2, alpha: 0.4 + 0.35 * pulse });
      }
    }

    // Already dead: leave a cross at the spot, fading out over time.
    for (const [id, record] of this.casualties) {
      if (alive.has(id) || frame < record.lastFrame) continue;
      // Same filter as the framing: a cross marking a death across the map
      // from the event being replayed is noise.
      if (this.cueAt
        && (record.x - this.cueAt.gx) ** 2 + (record.y - this.cueAt.gy) ** 2
          > EVENT_RADIUS * EVENT_RADIUS) continue;
      const age = (frame - record.lastFrame) * seconds;
      if (age > MARKER_LIFETIME) continue;

      const fade = 1 - age / MARKER_LIFETIME;
      const ground = this.world.map.elevationAt(record.x | 0, record.y | 0);
      const at = gridToScreen(record.x, record.y, ground);
      const colour = TEAMS[record.team].accent;
      const box = this.reticleFor(record.defIndex);

      // The ring snaps out over the first fifth of a second and stops; the cross
      // stays behind it. A ring that expanded for the whole lifetime read as a
      // shockwave rather than as a marker.
      const snap = Math.min(1, age / 0.18);
      if (snap < 1) {
        this.marks
          .circle(at.x, at.y + box.cy, box.hw * (0.7 + snap * 1.8))
          .stroke({ color: colour, width: 3, alpha: (1 - snap) * 0.95 });
      }

      const r = box.hw * 0.9 + (1 - fade) * 3;
      const cy = at.y + box.cy;
      // Shadow first, so the cross survives being drawn over pale sand.
      this.marks
        .moveTo(at.x - r, cy - r + 1).lineTo(at.x + r, cy + r + 1)
        .moveTo(at.x + r, cy - r + 1).lineTo(at.x - r, cy + r + 1)
        .stroke({ color: 0x06090c, width: 5, alpha: 0.55 * fade });
      this.marks
        .moveTo(at.x - r, cy - r).lineTo(at.x + r, cy + r)
        .moveTo(at.x + r, cy - r).lineTo(at.x - r, cy + r)
        .stroke({ color: colour, width: 3, alpha: 0.95 * fade });
    }
  }

  /**
   * Corner ticks rather than a closed box.
   *
   * A full rectangle over a sprite hides the top of it, and thirty of them turn
   * the shot into a grid. Four corners read as a target at a glance and leave
   * the unit visible inside, which is the point of marking it.
   */
  private bracket(
    x: number, y: number, hw: number, hh: number,
    colour: number, alpha: number, width: number,
  ): void {
    const tx = Math.min(hw * 0.6, 6);
    const ty = Math.min(hh * 0.6, 6);
    const l = x - hw;
    const r = x + hw;
    const t = y - hh;
    const b = y + hh;
    const path = (): void => {
      this.marks
        .moveTo(l, t + ty).lineTo(l, t).lineTo(l + tx, t)
        .moveTo(r - tx, t).lineTo(r, t).lineTo(r, t + ty)
        .moveTo(r, b - ty).lineTo(r, b).lineTo(r - tx, b)
        .moveTo(l + tx, b).lineTo(l, b).lineTo(l, b - ty);
    };
    /*
     * Laid down twice: a dark pass underneath, then the team colour on top.
     *
     * A single thin coloured stroke disappears against half the ground in this
     * game — ALPHA's blue over shadowed rock, BRAVO's red over churned mud — and
     * a mark the viewer cannot find is not marking anything. The dark pass costs
     * one more stroke and makes it legible on every surface.
     */
    path();
    this.marks.stroke({ color: 0x06090c, width: width + 2, alpha: alpha * 0.6 });
    path();
    this.marks.stroke({ color: colour, width, alpha });
  }

  /**
   * The box to draw for one kind of thing, in screen pixels from its own anchor.
   *
   * Sized from the definition so the mark means something: a rifleman gets a
   * rifleman-sized box and a headquarters gets one the size of the building.
   * A fixed box made every mark look like a mistake on one end or the other.
   */
  private reticleFor(defIndex: number): { hw: number; hh: number; cy: number } {
    const def = replayDefAt(defIndex);
    if (!def) return { hw: 8, hh: 9, cy: -7 };

    if (isBuilding(def) || isDefense(def)) {
      const hw = (def.fw + def.fh) * HALF_W * 0.5 + 3;
      const height = def.visual.height;
      return { hw, hh: (def.fw + def.fh) * HALF_H * 0.5 + height * 0.5 + 3, cy: -height * 0.4 };
    }
    if (isAircraft(def)) return { hw: 15, hh: 11, cy: -3 };

    // Vehicles carry a collision radius; infantry have none and are a soldier
    // wide by definition. Padded out a little either way, so the bracket sits
    // around the unit instead of cutting across the sprite.
    const radius = (def as { radius?: number }).radius;
    return radius !== undefined
      ? { hw: Math.max(11, radius * HALF_W * 1.7 + 3), hh: Math.max(10, radius * HALF_H * 2 + 3), cy: -7 }
      : { hw: 9, hh: 10, cy: -8 };
  }

  private renderRounds(clip: ReplayClip, frame: number): void {
    const count = clip.projectileCount(frame);

    for (let i = 0; i < count; i++) {
      if (!clip.readProjectile(frame, i, this.round)) continue;
      const texture = this.round.texture;
      if (!texture) continue;

      const sprite = this.roundAt(i);
      sprite.texture = texture;
      sprite.visible = true;
      sprite.rotation = this.round.rotation;
      // Explosions fade and grow; replaying them at full opacity and unit
      // scale would look nothing like the moment being replayed.
      sprite.alpha = this.round.alpha;
      sprite.scale.set(this.round.scale, this.round.scaleY);

      const point = gridToScreen(this.round.x, this.round.y, this.round.z);
      sprite.position.set(Math.round(point.x), Math.round(point.y));
      sprite.zIndex = depthKey(this.round.x, this.round.y, Layer.Effect);
    }

    for (let i = count; i < this.rounds.length; i++) this.rounds[i].visible = false;
  }

  private roundAt(index: number): Sprite {
    let sprite = this.rounds[index];
    if (!sprite) {
      sprite = new Sprite();
      sprite.anchor.set(0.5, 0.5);
      this.rounds[index] = sprite;
      this.bodyLayer.addChild(sprite);
    }
    return sprite;
  }

  /**
   * Bounding box of everything involved, sampled across the clip.
   *
   * Anything that comes within `INVOLVED_RADIUS` of the cue at any point in the
   * clip counts as a participant, which is what pulls an attacking column into
   * the shot even when it started far off to one side.
   */
  /**
   * Work out who died, by finding entities that stop appearing in the tape.
   *
   * The tape records a snapshot per frame with no explicit death events, so a
   * casualty is simply an id that is present in one frame and absent from every
   * later one. Structures are skipped: a replay of a wiped wave is about the
   * wave, and a burning building already reads as destroyed.
   */
  private findCasualties(clip: ReplayClip): void {
    this.casualties.clear();
    if (clip.frameCount === 0) return;

    const lastSeen = this.lastSeen;
    lastSeen.clear();
    const finalFrame = clip.frameCount - 1;

    for (let frame = 0; frame < clip.frameCount; frame++) {
      const count = clip.entityCount(frame);
      for (let i = 0; i < count; i++) {
        if (!clip.readEntity(frame, i, this.state)) continue;
        if ((this.state.flags & ReplayFlags.Structure) !== 0) continue;
        const record = lastSeen.get(this.state.id);
        if (record) {
          record.x = this.state.x;
          record.y = this.state.y;
          record.team = this.state.team;
          record.lastFrame = frame;
          record.defIndex = this.state.defIndex;
        } else {
          lastSeen.set(this.state.id, {
            x: this.state.x, y: this.state.y, team: this.state.team,
            lastFrame: frame, defIndex: this.state.defIndex,
          });
        }
      }
    }

    // Absent from the last frame it could have appeared in: that is a death.
    for (const [id, record] of lastSeen) {
      if (record.lastFrame < finalFrame) this.casualties.set(id, record);
    }
  }

  private framingFor(clip: ReplayClip, cue: ReplayCue): { gx: number; gy: number; spanTiles: number } {
    /*
     * Frame the casualties when there are enough of them to define the action.
     *
     * Boxing every mobile unit within the involved radius includes bystanders
     * that never fired, so the shot widened to hold them and the fight itself
     * ended up small and off to one side. The dead are the subject.
     */
    /*
     * Only the casualties belonging to *this* event.
     *
     * Averaging every death in the clip window mixed in whatever was dying
     * elsewhere on the map at the same time, and the mean of two separate
     * fights is the empty ground between them — measured on a real clip, a cue
     * at 56,53 whose casualties averaged out to 70,32, twenty-five tiles away.
     * The cue already marks where the event happened, so casualties are
     * filtered to the ones near it before they decide the shot.
     */
    const local = [...this.casualties.values()].filter((record) =>
      (record.x - cue.gx) ** 2 + (record.y - cue.gy) ** 2 < EVENT_RADIUS * EVENT_RADIUS);

    if (local.length >= MIN_CASUALTIES_TO_FRAME) {
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (const record of local) {
        if (record.x < minX) minX = record.x;
        if (record.x > maxX) maxX = record.x;
        if (record.y < minY) minY = record.y;
        if (record.y > maxY) maxY = record.y;
      }
      const gx = (minX + maxX) * 0.5;
      const gy = (minY + maxY) * 0.5;
      const reach = Math.max(maxX - gx, maxY - gy);
      return {
        gx, gy,
        spanTiles: clamp(reach * 2 + 4, MIN_REPLAY_SPAN, MAX_REPLAY_SPAN),
      };
    }

    let minX = cue.gx, maxX = cue.gx, minY = cue.gy, maxY = cue.gy;
    let found = 0;

    // Every third frame is plenty to trace an approach and keeps this cheap.
    for (let frame = 0; frame < clip.frameCount; frame += 3) {
      const count = clip.entityCount(frame);
      for (let i = 0; i < count; i++) {
        if (!clip.readEntity(frame, i, this.state)) continue;
        // Mobile participants only. A defender's base can hold eighty buildings
        // and they swamped the sample — the box ended up describing the base
        // rather than the fight, and the shot pulled back to contain it.
        if ((this.state.flags & ReplayFlags.Structure) !== 0) continue;

        const dx = this.state.x - cue.gx;
        const dy = this.state.y - cue.gy;
        if (dx * dx + dy * dy > INVOLVED_RADIUS * INVOLVED_RADIUS) continue;
        if (this.state.x < minX) minX = this.state.x;
        if (this.state.x > maxX) maxX = this.state.x;
        if (this.state.y < minY) minY = this.state.y;
        if (this.state.y > maxY) maxY = this.state.y;
        found++;
      }
    }

    if (found === 0) return { gx: cue.gx, gy: cue.gy, spanTiles: MIN_REPLAY_SPAN };

    // Light pull toward the cue so the thing that blew up is not at the edge.
    const gx = (minX + maxX) * 0.5 * 0.75 + cue.gx * 0.25;
    const gy = (minY + maxY) * 0.5 * 0.75 + cue.gy * 0.25;

    // Size the span to cover the box *from the chosen centre*. Using the box's
    // own width instead leaves the far side outside the frame whenever the pull
    // toward the cue has moved the centre off the box centre.
    const reach = Math.max(
      Math.max(gx - minX, maxX - gx),
      Math.max(gy - minY, maxY - gy),
    );
    const span = reach * 2 + 4;
    return { gx, gy, spanTiles: clamp(span, MIN_REPLAY_SPAN, MAX_REPLAY_SPAN) };
  }

  /**
   * How close to get, for a span of tiles in this frame's shape.
   *
   * See `FRAME_FILL`. In landscape this lands on the same number
   * `Camera.zoomForSpan` would give; in portrait it is roughly twice as close.
   */
  private zoomFor(spanTiles: number): number {
    const span = Math.max(1, spanTiles);
    const whole = this.frameW / (span * TILE_W);
    const filled = (this.frameH * FRAME_FILL) / (span * TILE_H);
    return this.world.camera.clampZoom(Math.max(whole, Math.min(filled, whole * MAX_CROP)));
  }

  /** @returns false when playback has completed. */
  update(realDt: number): boolean {
    const clip = this.clip;
    if (!clip || !clip.isValid) return false;
    this.realElapsed += Math.max(0, realDt);

    if (!this.kill) return this.updateFallback();

    const frame = rampAt(this.realElapsed, this.flight, this.reduced);
    if (frame.done) return false;

    this.renderFrame(frame.source);
    this.applyCamera(frame.framing, frame.drift);
    /*
     * The hit stop, felt as well as seen.
     *
     * Three frames of nothing moving and one kick of the camera. The stop comes
     * out of the ramp — every segment either side of it holds the same source
     * frame — and this is the only thing that has to happen on the boundary.
     */
    if (frame.kick) {
      this.world.camera.reportImpact(this.kill.victim.x, this.kill.victim.y, 9);
    }
    this.killCam.update(
      frame.draw, frame.sinceImpact, frame.labels, frame.card, this.realElapsed,
    );
    // Heavier scanlines and a wash for the length of the replay, easing off as
    // the picture arrives so the cut itself is not a flash.
    this.shade.alpha = 0.2 + 0.25 * (1 - frame.framing);
    return true;
  }

  /**
   * The old flat playback, for a cue with no killing blow behind it.
   *
   * A major structure can fall to accumulated damage no single shot claims, and
   * the replay is still worth showing — the building is a wreck and that reads
   * on its own. It gets the plain quarter-speed clip and the casualty marks,
   * which is what every replay used to be.
   */
  private updateFallback(): boolean {
    const sourceOffset = this.realElapsed * PLAYBACK_RATE;
    if (sourceOffset > this.sourceDuration) return false;
    this.renderFrame(sourceOffset);
    this.applyCamera(1, 1);
    const wipe = clamp(this.realElapsed / 0.32, 0, 1);
    this.shade.alpha = 1 - wipe * 0.8;
    this.caption.alpha = this.realElapsed < 0.3
      ? wipe
      : clamp((this.sourceDuration / PLAYBACK_RATE - this.realElapsed) / 0.6, 0.35, 1);
    this.killCam.update(0, -1, this.caption.alpha, 0, this.realElapsed);
    return true;
  }

  stop(): void {
    this.clip = null;
    this.kill = null;
    this.liveCamera = null;
    this.killCam.stop();
    this.worldLayer.visible = false;
    this.overlay.visible = false;
    for (const actor of this.actors) {
      actor.root.visible = false;
      actor.shadow.visible = false;
    }
    for (const sprite of this.rounds) sprite.visible = false;
    this.marks.clear();
    this.casualties.clear();
  }

  get active(): boolean { return this.clip !== null; }

  /**
   * What this replay framed and how far into the edit it is.
   *
   * Exposed for the headless probe, which is the only thing that can check the
   * claim the whole rewrite rests on: that the killer, the victim and the round
   * that connected them are all inside one shot. A human watching cannot tell
   * whether a shooter is outside the frame or simply behind a rock.
   */
  /**
   * Where the edit is right now.
   *
   * On the debug console for the same reason `framing` is on this class: a
   * replay is four seconds long and the browser preview pane does not run a
   * frame loop, so "watch it and see" is not available to anyone checking this
   * over a terminal. See `tools/headless/killcam.mjs` for the same numbers
   * measured without a browser at all.
   */
  get edit(): {
    active: boolean; phase: string; at: number; draw: number;
    sinceImpact: number; slug: string;
  } {
    const frame = rampAt(this.realElapsed, this.flight, this.reduced);
    return {
      active: this.clip !== null,
      phase: this.kill ? frame.phase : 'plain',
      at: this.realElapsed,
      draw: this.kill ? frame.draw : 0,
      sinceImpact: this.kill ? frame.sinceImpact : 0,
      slug: this.kill ? killHeadline(this.kill) : this.caption.text,
    };
  }

  get framing(): {
    gx: number; gy: number; spanTiles: number; zoom: number;
    hasKill: boolean; flight: number;
  } {
    return {
      ...this.shot,
      zoom: this.zoomFor(this.shot.spanTiles),
      hasKill: this.kill !== null,
      flight: this.flight,
    };
  }

  private renderFrame(sourceOffset: number): void {
    const clip = this.clip;
    if (!clip) return;
    const frame = clip.frameIndexAt(this.sourceStart + sourceOffset);
    const count = clip.entityCount(frame);

    let visible = 0;
    for (let index = 0; index < count; index++) {
      if (!clip.readEntity(frame, index, this.state)) continue;
      const def = clip.definition(this.state.defIndex);
      if (!def) continue;

      const actor = this.actorAt(visible++);
      if (actor.defIndex !== this.state.defIndex || actor.team !== this.state.team) {
        this.configure(actor, this.state.defIndex, this.state.team);
      }

      let sprites = this.world.sprites.spritesFor(def.id);
      if (this.state.hero?.kind === HeroKind.GoldenTank) {
        const variants = this.world.sprites.heroSpritesFor(GOLDEN_TANK_HERO_SPRITES);
        sprites = this.state.health > 0.6 ? variants.pristine
          : this.state.health > 0.3 ? variants.scratched
            : variants.battleScarred;
      }
      const bodySet = sprites.body[this.state.team];
      const facing = bodySet.textures.length > 1 ? headingToFacing8(this.state.facing) : 0;
      const cycle = (this.state.flags & ReplayFlags.Moving) !== 0
        ? WALK_CYCLE[Math.floor((clip.startAt + this.sourceStart + sourceOffset) * 8) % WALK_CYCLE.length]
        : 0;
      const frames = bodySet.textures[facing] ?? bodySet.textures[0];
      actor.body.texture = frames[Math.min(cycle, frames.length - 1)] ?? frames[0];
      actor.body.anchor.set(bodySet.pivotX / actor.body.texture.width, bodySet.pivotY / actor.body.texture.height);

      const ground = this.world.map.elevationAt(this.state.x | 0, this.state.y | 0);
      const point = gridToScreen(this.state.x, this.state.y, ground + this.state.z);
      actor.root.position.set(Math.round(point.x), Math.round(point.y));
      actor.root.visible = true;
      actor.root.alpha = (this.state.flags & ReplayFlags.Disabled) !== 0 ? 0.65 : 1;
      this.drawHeroIdentity(actor);
      const constructing = (this.state.flags & ReplayFlags.Constructing) !== 0;
      actor.body.scale.set(1, constructing ? 0.7 : 1);

      let sortX = this.state.x;
      let sortY = this.state.y;
      if (isBuilding(def) || isDefense(def)) {
        sortX += def.fw - 1;
        sortY += def.fh - 1;
      }
      actor.root.zIndex = depthKey(
        sortX, sortY,
        (this.state.flags & ReplayFlags.Airborne) !== 0 ? Layer.Air : Layer.Entity,
        this.state.z * 4,
      );

      if (sprites.turret) {
        const turretSet = sprites.turret[this.state.team];
        actor.turret.visible = true;
        actor.turret.texture = turretSet.textures[headingToFacing8(this.state.aimFacing)][0];
        actor.turret.anchor.set(
          turretSet.pivotX / actor.turret.texture.width,
          turretSet.pivotY / actor.turret.texture.height,
        );
        actor.turret.rotation = 0;
        actor.turret.scale.set(1);
        if (isBuilding(def) || isDefense(def)) {
          actor.turret.position.set(
            ((def.fw - def.fh) * HALF_W) / 2,
            ((def.fw + def.fh) * HALF_H) / 2 - def.visual.height - 2,
          );
        } else if (isVehicle(def)) {
          // Live vehicles mount the turret this far above the hull origin (see
          // Vehicle.turretElevation). Replay actors are rebuilt from flat tape
          // rows, so they must restore that socket explicitly or the turret is
          // drawn through the tracks as a detached second vehicle.
          actor.turret.position.set(0, -def.visual.height - 2);
        } else {
          actor.turret.position.set(0, 0);
        }
      } else {
        actor.turret.visible = false;
      }

      if (sprites.rotor) {
        actor.rotor.visible = true;
        actor.rotor.texture = sprites.rotor[Math.floor(this.realElapsed * 24) & 1];
        actor.rotor.anchor.set(0.5);
        actor.rotor.y = isAircraft(def) ? -def.visual.fuselageWidth * 0.5 - 3 : 0;
      } else {
        actor.rotor.visible = false;
      }

      if (sprites.airShadow && (this.state.flags & ReplayFlags.Airborne) !== 0) {
        actor.shadow.visible = true;
        actor.shadow.texture = sprites.airShadow;
        actor.shadow.anchor.set(0.5);
        const shadow = gridToScreen(this.state.x, this.state.y, ground);
        actor.shadow.position.set(Math.round(shadow.x), Math.round(shadow.y));
        const altitude = isAircraft(def) ? def.altitude : Math.max(1, this.state.z);
        const t = clamp(1 - this.state.z / (altitude * 2 + 1), 0.25, 1);
        actor.shadow.scale.set(0.55 + t * 0.6);
        actor.shadow.alpha = 0.28 + t * 0.42;
      } else {
        actor.shadow.visible = false;
      }
    }

    this.renderRounds(clip, frame);
    /*
     * Boxes on every casualty, or names on the two that matter — never both.
     *
     * With a killing blow in hand the kill cam draws a chevron on the shooter,
     * a cross on the victim and a name over each. Thirty pulsing brackets on
     * top of that is the crowd the old replay could not tell the viewer how to
     * read, drawn over the answer.
     */
    if (this.kill) this.marks.clear();
    else this.renderCasualtyMarks(clip, frame);

    for (let i = visible; i < this.actors.length; i++) {
      this.actors[i].root.visible = false;
      this.actors[i].shadow.visible = false;
    }
    this.bodyLayer.sortChildren();
  }

  private actorAt(index: number): ReplayActor {
    let actor = this.actors[index];
    if (actor) return actor;
    const root = new Container();
    const body = new Sprite();
    const turret = new Sprite();
    const rotor = new Sprite();
    const shadow = new Sprite();
    const heroRoot = new Container();
    const heroPlate = new Graphics();
    const heroCrown = new Graphics();
    const heroName = new Text({
      text: '',
      style: new TextStyle({
        fontFamily: 'monospace', fontSize: 9, fontWeight: 'bold',
        fill: 0xfff1b0, letterSpacing: 0.7,
      }),
    });
    heroName.anchor.set(0.5, 0.5);
    heroRoot.addChild(heroPlate, heroCrown, heroName);
    heroRoot.position.set(0, -39);
    root.addChild(body, turret, rotor, heroRoot);
    this.bodyLayer.addChild(root);
    this.shadowLayer.addChild(shadow);
    actor = {
      defIndex: -1, team: -1, root, body, turret, rotor, shadow,
      heroRoot, heroPlate, heroCrown, heroName, heroKey: '',
    };
    this.actors.push(actor);
    return actor;
  }

  private configure(actor: ReplayActor, defIndex: number, team: number): void {
    actor.defIndex = defIndex;
    actor.team = team;
    actor.body.scale.set(1);
    actor.root.alpha = 1;
    actor.heroRoot.visible = false;
    actor.heroKey = '';
  }

  /** Draw stable ownership on the same replay actor that carries the baked skin. */
  private drawHeroIdentity(actor: ReplayActor): void {
    const hero = this.state.hero;
    if (!hero) {
      actor.heroRoot.visible = false;
      actor.heroKey = '';
      return;
    }
    actor.heroRoot.visible = true;
    const golden = hero.kind === HeroKind.GoldenTank;
    const key = `${hero.kind}:${hero.donor}:${hero.serial}:${this.state.team}`;
    if (actor.heroKey === key) return;
    actor.heroKey = key;

    const suffix = roman(hero.serial);
    actor.heroName.text = golden
      ? `${hero.donor} ${suffix}’S TANK`
      : `${hero.donor} ${suffix}`;
    actor.heroName.style.fill = golden ? 0xfff1b0 : 0xf4f7fa;
    actor.heroName.position.set(7, 0);
    const width = Math.max(80, Math.ceil(actor.heroName.width) + 27);
    const left = -width / 2;
    const accent = TEAMS[this.state.team].accent;
    actor.heroPlate.clear()
      .roundRect(left, -9, width, 18, 2).fill({ color: 0x080a0c, alpha: 0.86 })
      .rect(left, -9, 3, 18).fill({ color: accent, alpha: 1 })
      .rect(left + 3, 7, width - 3, 2)
      .fill({ color: golden ? 0x7a4b17 : accent, alpha: 0.88 });
    const cx = left + 13;
    actor.heroCrown.clear()
      .poly([cx - 6, 2, cx - 6, -4, cx - 3, -1, cx, -6,
        cx + 3, -1, cx + 6, -4, cx + 6, 2])
      .fill({ color: golden ? 0xe8c46a : accent, alpha: 1 })
      .rect(cx - 6, 3, 12, 2)
      .fill({ color: golden ? 0xfff1b0 : 0xffffff, alpha: 0.95 });
  }
}
