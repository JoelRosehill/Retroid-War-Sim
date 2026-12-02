/**
 * Fixed-size render-state tape used by instant replay.
 *
 * This deliberately records only the fields needed to draw a frame. The live
 * simulation is never rewound, so replay does not need to reproduce RNG state,
 * pathfinding queues or the global entity-id allocator.
 *
 * Projectiles ARE recorded, and have to be. Without them a replay shows troops
 * falling over with nothing visibly killing them — the shot that did the work
 * happened entirely between two recorded positions.
 */
import type { Texture } from 'pixi.js';
import { SIM_HZ, type TeamId } from '../core/Config';
import { ALL_DEFS } from '../data/registry';
import { isBuilding, type EntityDef } from '../data/types';
import { UnitState, type SimEntity } from '../entities/SimEntity';
import type { HeroKind } from '../systems/Heroes';
import { scoreKill, type KillRecord } from '../systems/ShotLog';

export const REPLAY_SECONDS = 10;
export const REPLAY_TICKS = REPLAY_SECONDS * SIM_HZ;
export const REPLAY_ENTITY_CAPACITY = 512;
/**
 * Points a kill needs before it is worth interrupting the war for.
 *
 * The brief's number, and the table that feeds it is in `scoreKill`. What it
 * buys, concretely: a rifleman shooting a rifleman at six tiles scores 10 and
 * never plays; a missile volley that takes five men scores 110 and does.
 */
export const KILL_REPLAY_THRESHOLD = 60;
/**
 * A kill this good plays wherever it happened, camera or no camera.
 *
 * The suppression below exists to stop the broadcast replaying the fight it is
 * already pointed at. That reasoning stops applying somewhere: a five-body
 * volley or a titan going down is worth a second look even if the audience
 * watched it live, because the live shot was wide and this one is not.
 */
const ALWAYS_REPLAY_SCORE = 120;

const RECORD_CAPACITY = REPLAY_TICKS * REPLAY_ENTITY_CAPACITY;
/** Rounds in flight per frame. Well past what a heavy engagement produces. */
export const REPLAY_PROJECTILE_CAPACITY = 128;
const PROJECTILE_RECORD_CAPACITY = REPLAY_TICKS * REPLAY_PROJECTILE_CAPACITY;

/** Bitfield stored alongside each entity record. */
export const ReplayFlags = {
  Structure: 1 << 0,
  Airborne: 1 << 1,
  Moving: 1 << 2,
  Attacking: 1 << 3,
  Disabled: 1 << 4,
  Constructing: 1 << 5,
} as const;

/**
 * What kind of moment asked for a replay.
 *
 * `kill` replaced two older kinds — `multi-kill` and `wave-wipe` — and the
 * deletion is the point rather than a tidy-up. Both of those were *counts*: five
 * things died near each other, or an assault ran out of members. Neither knows
 * who did it, so neither can be framed on anything but a crowd, and neither can
 * caption anything but a number. `REPLAY // 5 UNITS DOWN` names nobody.
 *
 * A `kill` cue carries the killing blow itself — shooter, weapon, the path the
 * round flew, everyone it took with it. Five deaths from one volley are one such
 * cue with four extra victims on it, which is the same event described in a way
 * the camera and the caption can actually use.
 */
export type ReplayCueKind =
  | 'hq-loss'
  | 'major-structure-loss'
  | 'kill'
  /**
   * A UFO shot down, which is replayed every single time.
   *
   * The only cue in the system that is guaranteed rather than ranked. Everything
   * else competes: it is scored, it waits out a cooldown, and it loses to
   * anything happening live that is worth more. That is right for a war made of
   * thousands of deaths, and wrong for this one — a saucer coming down is the
   * payoff for twenty seconds of a whole team shooting at it, the resolution of
   * somebody's two-thousand-coin bet, and it happens perhaps twice a match. If
   * it is ever missed because a rifleman died somewhere more photogenic, the
   * feature has failed at the one moment it existed for.
   *
   * See `force` on the cue, and the two schedulers that honour it.
   */
  | 'ufo-down';

/** A dramatic event that asks the host to start replay playback. */
export interface ReplayCue {
  readonly kind: ReplayCueKind;
  readonly at: number;
  readonly gx: number;
  readonly gy: number;
  /** Team that suffered the event. */
  readonly team: TeamId;
  readonly entityId: number | null;
  readonly count: number;
  readonly label: string;
  /**
   * How much this is worth showing, from its kind and from how far it happened
   * from whatever the audience was already watching. See `rankCue`.
   */
  readonly score: number;
  /** Tiles between the event and the broadcast's own shot when it fired. */
  readonly fromCamera: number;
  /**
   * Who killed whom, with what, from where — the whole reason this cue is worth
   * cutting to. Null only for a structure loss nothing could be attributed to.
   *
   * On the cue rather than looked up at playback because the cue is what
   * crosses the wire: a page replicating the war has no shot log of its own, so
   * without this it could only ever frame a point on the ground. See `ShotLog`.
   */
  readonly kill: KillRecord | null;
  /**
   * Play this whatever else is going on.
   *
   * Set only by `ufo-down`. It overrides the cooldown, the ranking window and
   * every suppression rule in `World.replayBlocked` — a nuke inbound, a prime
   * beam charging, a headquarters on the edge of falling. All of those exist to
   * stop a replay stealing a live moment, and this is the one moment worth
   * stealing one for.
   *
   * The single exception is the end of the world, which is not a suppression so
   * much as an absence: the map is being annihilated, there is nothing to cut
   * back to, and the tape is not recording. That is enforced where the tape is
   * held rather than here.
   */
  readonly force?: boolean;
}

/** Where the broadcast was pointed, asked at the moment a cue is raised. */
export type CameraProbe = () => { gx: number; gy: number } | null;

/*
 * Ranking. Kind first, then whether anybody saw it.
 *
 * An instant replay of something that just filled the screen is worth close to
 * nothing — the audience watched it live thirty seconds ago and the replay adds
 * a second viewing of a thing they already have. The value is in the other
 * half of the war: the flank that collapsed, the column wiped out on a road
 * nobody was pointed at, the outpost that changed hands off screen. That is the
 * footage a replay exists to show.
 *
 * So distance from the broadcast's own shot is worth almost a whole tier — an
 * unseen wave wipe outranks one the camera was sitting on — but deliberately
 * less than a full tier, because a headquarters falling is worth replaying
 * wherever the camera happened to be.
 */
const KIND_WEIGHT = 10;
const OFF_CAMERA_WEIGHT = 7;
/** Inside this many tiles of the broadcast, the audience just watched it. */
const ON_CAMERA_TILES = 12;
/** Past this, it happened somewhere nobody was looking. */
const UNSEEN_TILES = 46;
/**
 * Close enough to the broadcast to be literally the same shot.
 *
 * Used only to throw away the smallest cues, and kept much tighter than
 * `ON_CAMERA_TILES` on purpose. Suppressing everything the camera was near
 * starves the feature outright — measured over twenty minutes of one match it
 * left a single replay, which is the state this whole system was in when nobody
 * had seen it work for weeks. Preference belongs in the score; the only thing
 * worth refusing is a small kill streak in the middle of the shot the audience
 * is looking at right now.
 */
const SAME_SHOT_TILES = 8;
/** Mutable scratch object; callers should reuse one while filling sprite pools. */
export interface ReplayEntityState {
  id: number;
  x: number;
  y: number;
  z: number;
  facing: number;
  /** Independent turret/weapon bearing; not interchangeable with hull facing. */
  aimFacing: number;
  team: TeamId;
  defIndex: number;
  flags: number;
  /** Quantized health is enough to choose the same pre-baked wear state. */
  health: number;
  /** Sparse stable identity; null for the overwhelming majority of entities. */
  hero: ReplayHero | null;
}

export interface ReplayHero {
  readonly kind: HeroKind;
  readonly donor: string;
  readonly serial: number;
}

/** One round in flight, enough to redraw it exactly where it was. */
export interface ReplayProjectileState {
  x: number;
  y: number;
  z: number;
  rotation: number;
  alpha: number;
  /**
   * Recorded per axis, not as one number.
   *
   * Tracers and beams are a three-pixel sprite stretched along its length —
   * live rendering sets scale to (length, 1). Storing only the x and replaying
   * it uniformly scaled the sprite's thickness by the same factor as its
   * length, turning every shot in a replay into a slab across the screen.
   */
  scale: number;
  scaleY: number;
  texture: Texture | null;
}

/** Anything the tape can record a round from. */
export interface ReplayProjectileSource {
  readonly gx: number;
  readonly gy: number;
  readonly z: number;
  readonly sprite: {
    texture: Texture;
    rotation: number;
    alpha: number;
    visible: boolean;
    scale?: { x: number; y: number };
  };
}

export type ReplayTriggerListener = (cue: ReplayCue, clip: ReplayClip) => void;

const DEF_INDEX = new Map<string, number>();
for (let i = 0; i < ALL_DEFS.length; i++) DEF_INDEX.set(ALL_DEFS[i].id, i);

/** Stable registry index written into the tape. */
export function replayDefIndex(defId: string): number {
  const index = DEF_INDEX.get(defId);
  if (index === undefined) throw new Error(`ReplayTape: unknown entity definition ${defId}`);
  return index;
}

export function replayDefAt(index: number): EntityDef | null {
  return ALL_DEFS[index] ?? null;
}

/**
 * A zero-copy view over the frames that existed when a cue fired.
 *
 * The view remains valid while the live simulation is paused. If recording is
 * allowed to continue for another ten seconds, overwritten frames report false
 * from `readEntity`/`isValid` rather than returning unrelated newer data.
 */
export class ReplayClip {
  readonly frameCount: number;
  readonly startAt: number;
  readonly endAt: number;
  readonly duration: number;
  /**
   * Frames per simulation second, measured from the clip rather than assumed.
   *
   * The tape is not always filled at the simulation rate. A page replicating an
   * authoritative world does not tick a simulation at all — it records once per
   * rendered frame, at sixty a second — so a clip taken there holds twice the
   * frames per second of one taken from a local match. Playback that assumed
   * `SIM_HZ` walked the tape at half the rate it was written, which ran every
   * replay on the broadcast at half the intended speed and got through only the
   * first half of the window before the clip expired underneath it.
   */
  readonly framesPerSecond: number;

  constructor(
    private readonly tape: ReplayTape,
    readonly cue: ReplayCue | null,
    private readonly firstSequence: number,
    frameCount: number,
  ) {
    this.frameCount = frameCount;
    this.startAt = frameCount > 0 ? tape.frameTimeBySequence(firstSequence) : 0;
    this.endAt = frameCount > 0
      ? tape.frameTimeBySequence(firstSequence + frameCount - 1)
      : this.startAt;
    this.duration = Math.max(0, this.endAt - this.startAt);
    this.framesPerSecond = this.duration > 0 && frameCount > 1
      ? (frameCount - 1) / this.duration
      : SIM_HZ;
  }

  get isValid(): boolean {
    if (this.frameCount === 0) return true;
    return this.tape.hasSequence(this.firstSequence)
      && this.tape.hasSequence(this.firstSequence + this.frameCount - 1);
  }

  /** Frame lookup for a playback clock measured in seconds from clip start. */
  frameIndexAt(offsetSeconds: number): number {
    if (this.frameCount === 0) return -1;
    const index = Math.floor(Math.max(0, offsetSeconds) * this.framesPerSecond);
    return Math.min(this.frameCount - 1, index);
  }

  frameTime(frameIndex: number): number {
    const sequence = this.sequenceAt(frameIndex);
    return sequence === null ? Number.NaN : this.tape.frameTimeBySequence(sequence);
  }

  entityCount(frameIndex: number): number {
    const sequence = this.sequenceAt(frameIndex);
    return sequence === null ? 0 : this.tape.entityCountBySequence(sequence);
  }

  /** Fill `out` without allocating. Returns false for an invalid/overwritten row. */
  readEntity(frameIndex: number, entityIndex: number, out: ReplayEntityState): boolean {
    const sequence = this.sequenceAt(frameIndex);
    return sequence !== null && this.tape.readEntityBySequence(sequence, entityIndex, out);
  }

  projectileCount(frameIndex: number): number {
    const sequence = this.sequenceAt(frameIndex);
    return sequence === null ? 0 : this.tape.projectileCountBySequence(sequence);
  }

  readProjectile(frameIndex: number, index: number, out: ReplayProjectileState): boolean {
    const sequence = this.sequenceAt(frameIndex);
    return sequence !== null && this.tape.readProjectileBySequence(sequence, index, out);
  }

  definition(defIndex: number): EntityDef | null {
    return replayDefAt(defIndex);
  }

  private sequenceAt(frameIndex: number): number | null {
    if (frameIndex < 0 || frameIndex >= this.frameCount) return null;
    const sequence = this.firstSequence + frameIndex;
    return this.tape.hasSequence(sequence) ? sequence : null;
  }
}

export class ReplayTape {
  private readonly ids = new Uint32Array(RECORD_CAPACITY);
  private readonly xs = new Float32Array(RECORD_CAPACITY);
  private readonly ys = new Float32Array(RECORD_CAPACITY);
  private readonly zs = new Float32Array(RECORD_CAPACITY);
  private readonly facings = new Float32Array(RECORD_CAPACITY);
  private readonly aimFacings = new Float32Array(RECORD_CAPACITY);
  private readonly teams = new Uint8Array(RECORD_CAPACITY);
  private readonly defIndices = new Uint16Array(RECORD_CAPACITY);
  private readonly flags = new Uint8Array(RECORD_CAPACITY);
  private readonly health = new Uint8Array(RECORD_CAPACITY);
  /** Zero means ordinary; other values are one-based indices into `heroTable`. */
  private readonly heroIndices = new Uint16Array(RECORD_CAPACITY);
  private readonly heroTable: ReplayHero[] = [];
  private readonly heroByEntity = new Map<number, number>();

  private readonly pxs = new Float32Array(PROJECTILE_RECORD_CAPACITY);
  private readonly pys = new Float32Array(PROJECTILE_RECORD_CAPACITY);
  private readonly pzs = new Float32Array(PROJECTILE_RECORD_CAPACITY);
  private readonly protations = new Float32Array(PROJECTILE_RECORD_CAPACITY);
  private readonly ptextures = new Uint16Array(PROJECTILE_RECORD_CAPACITY);
  private readonly palphas = new Float32Array(PROJECTILE_RECORD_CAPACITY);
  private readonly pscales = new Float32Array(PROJECTILE_RECORD_CAPACITY);
  private readonly pscaleYs = new Float32Array(PROJECTILE_RECORD_CAPACITY);
  private readonly projectileCounts = new Uint16Array(REPLAY_TICKS);

  /** Textures are interned so the tape stores a small index, not a reference. */
  private readonly textureTable: Texture[] = [];
  private readonly textureIds = new Map<Texture, number>();

  private readonly frameTimes = new Float64Array(REPLAY_TICKS);
  private readonly frameCounts = new Uint16Array(REPLAY_TICKS);
  // Float64 avoids a silent mismatch after Uint32 sequence wrap in marathon
  // unattended renders; only 300 values are stored, so the extra bytes are tiny.
  private readonly frameSequences = new Float64Array(REPLAY_TICKS);

  /**
   * The best kill seen lately, for the operator's manual replay.
   *
   * Kept because "replay something now" has to mean something on a quiet map,
   * and the honest answer to it is the last thing worth showing rather than a
   * cue invented on the spot over the busiest patch of ground. See `bestRecent`.
   */
  private recent: ReplayCue | null = null;
  /**
   * Kills recorded this tick, waiting to be scored once they stop growing.
   *
   * Bounded by how many separate shots can kill in one thirtieth of a second,
   * which is a handful even in a rout, and emptied every tick by `settleKills`.
   */
  private readonly settling: KillRecord[] = [];

  private camera: CameraProbe | null = null;
  private sequence = 0;
  private storedFrames = 0;
  private pendingCue: ReplayCue | null = null;
  private held = false;
  private readonly listeners = new Set<ReplayTriggerListener>();

  /** Number of complete frames currently retained. */
  get frameCount(): number { return this.storedFrames; }

  /**
   * Stop recording, so a clip that is being played cannot be overwritten.
   *
   * A clip is a *view* over the ring buffer, not a copy of it — that is what
   * makes capturing one free. It stays readable only while the frames it points
   * at are still there, and a match that keeps recording overwrites the whole
   * buffer in ten seconds.
   *
   * On a page that owns its simulation this never mattered: playback pauses the
   * match, so nothing is recorded while a replay is on screen. On a page
   * watching an authoritative world there is nothing to pause. The world keeps
   * arriving over the socket, the tape keeps filling from it, and the clip being
   * played was overwritten from under the player a few seconds in — which is why
   * replays on the broadcast stopped after a moment and cut back to the war.
   *
   * Holding costs the ten seconds of footage that pass during playback. That is
   * the correct trade: the alternative is copying half a megabyte per replay to
   * keep recording material for a replay that cannot start until this one ends.
   */
  hold(): void { this.held = true; }

  /**
   * Resume recording, and forget everything recorded before the hold.
   *
   * The frames from before are still physically in the ring buffer, and leaving
   * them reachable produces a clip that spans the hold: three hundred frames
   * covering twenty-five seconds, half of which are from before the last replay
   * and none of which are adjacent in time to the other half. A clip's playback
   * clock assumes an even cadence, so such a clip plays back at the wrong rate
   * and can seek straight into footage the audience has already been shown.
   *
   * Dropping the history costs nothing real: the next replay is half a minute
   * away, and the tape refills in ten seconds.
   */
  release(): void {
    this.held = false;
    this.storedFrames = 0;
  }

  get isHeld(): boolean { return this.held; }

  /** Most recent complete simulation tick recorded. */
  get latestAt(): number {
    return this.sequence > 0 ? this.frameTimeBySequence(this.sequence) : 0;
  }

  /**
   * Tell the tape where the broadcast is pointed, so it can prefer what the
   * audience has *not* already seen. Optional: with no probe every cue ranks on
   * its kind alone, which is what a headless run wants.
   */
  watchCamera(probe: CameraProbe): void { this.camera = probe; }

  /** Subscribe the playback host. Returns an unsubscribe function. */
  subscribe(listener: ReplayTriggerListener): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  /** Capture a zero-copy view of everything currently retained. */
  capture(cue: ReplayCue | null = null): ReplayClip {
    const first = this.sequence - this.storedFrames + 1;
    return new ReplayClip(this, cue, first, this.storedFrames);
  }

  /**
   * Record one settled simulation tick. Important structures are supplied first
   * so that an extreme >512-entity match drops expendable units, never the HQ.
   */
  record(
    at: number,
    structures0: readonly SimEntity[],
    structures1: readonly SimEntity[],
    units0: readonly SimEntity[],
    units1: readonly SimEntity[],
    projectiles: readonly ReplayProjectileSource[] = [],
    effects: readonly ReplayProjectileSource[] = [],
  ): void {
    if (this.held) return;
    const sequence = ++this.sequence;
    const slot = (sequence - 1) % REPLAY_TICKS;
    const base = slot * REPLAY_ENTITY_CAPACITY;
    let count = 0;

    count = this.writeGroup(structures0, base, count);
    count = this.writeGroup(structures1, base, count);
    count = this.writeGroup(units0, base, count);
    count = this.writeGroup(units1, base, count);

    /*
     * Rounds and effects share one channel.
     *
     * Both are just a textured sprite at a world position, and recording only
     * the rounds left replays where troops vanished mid-frame with no explosion
     * to explain it — the cue would announce seventeen dead and the footage
     * showed nobody dying, because the deaths were entirely in the particles.
     */
    const projectileBase = slot * REPLAY_PROJECTILE_CAPACITY;
    let written = 0;

    for (const source of projectiles) {
      if (written >= REPLAY_PROJECTILE_CAPACITY) break;
      this.writeVisual(projectileBase + written, source);
      written++;
    }
    for (const source of effects) {
      if (written >= REPLAY_PROJECTILE_CAPACITY) break;
      if (!source.sprite.visible) continue;
      this.writeVisual(projectileBase + written, source);
      written++;
    }
    this.projectileCounts[slot] = written;

    this.frameTimes[slot] = at;
    this.frameCounts[slot] = count;
    this.frameSequences[slot] = sequence;
    this.storedFrames = Math.min(REPLAY_TICKS, this.storedFrames + 1);

    // Score this tick's kills, then play the best cue of the ones competing.
    this.settleKills(at);
    this.flushPendingCue();
  }

  /** One textured sprite in world space — a round or an effect, identically. */
  private writeVisual(at: number, source: ReplayProjectileSource): void {
    this.pxs[at] = source.gx;
    this.pys[at] = source.gy;
    this.pzs[at] = source.z;
    this.protations[at] = source.sprite.rotation;
    this.palphas[at] = source.sprite.alpha;
    this.pscales[at] = source.sprite.scale?.x ?? 1;
    this.pscaleYs[at] = source.sprite.scale?.y ?? 1;
    this.ptextures[at] = this.internTexture(source.sprite.texture);
  }

  /**
   * Map a texture to a stable small id. The set of projectile textures is baked
   * once at boot and is tiny, so this table never meaningfully grows.
   */
  private internTexture(texture: Texture): number {
    const existing = this.textureIds.get(texture);
    if (existing !== undefined) return existing;
    const id = this.textureTable.length;
    this.textureTable.push(texture);
    this.textureIds.set(texture, id);
    return id;
  }

  projectileCountBySequence(sequence: number): number {
    if (!this.hasSequence(sequence)) return 0;
    return this.projectileCounts[(sequence - 1) % REPLAY_TICKS];
  }

  readProjectileBySequence(
    sequence: number, index: number, out: ReplayProjectileState,
  ): boolean {
    if (!this.hasSequence(sequence)) return false;
    const slot = (sequence - 1) % REPLAY_TICKS;
    if (index < 0 || index >= this.projectileCounts[slot]) return false;

    const at = slot * REPLAY_PROJECTILE_CAPACITY + index;
    out.x = this.pxs[at];
    out.y = this.pys[at];
    out.z = this.pzs[at];
    out.rotation = this.protations[at];
    out.alpha = this.palphas[at];
    out.scale = this.pscales[at];
    out.scaleY = this.pscaleYs[at];
    out.texture = this.textureTable[this.ptextures[at]] ?? null;
    return true;
  }

  /**
   * Feed one destruction into the cue aggregator.
   *
   * ## The rule this enforces
   *
   * A death nothing recorded the cause of is *excluded*, not shown as a
   * mystery. With no shot claiming the kill there is no killer to frame, no
   * weapon to name and no line to draw between them — so the replay would be
   * back to a reticle on empty ground, which is the state this whole system
   * exists to end. A missing replay costs the audience nothing. A replay that
   * cannot explain itself costs them thirty seconds and their belief in the
   * next one.
   *
   * Structures are the one exception, and only because they explain themselves:
   * a headquarters in ruins is legible with or without a named killer. Even
   * there the killing blow is attached whenever there was one, so the shot that
   * finished it gets framed and drawn like any other.
   */
  noteDestroyed(
    victim: SimEntity,
    killer: SimEntity | null,
    at: number,
    structureImportance: number,
    kill: KillRecord | null = null,
  ): void {
    const gx = victim.centreX;
    const gy = victim.centreY;
    const isHeadquarters = victim.isStructure
      && isBuilding(victim.def)
      && victim.def.isHeadquarters === true;

    /*
     * A saucer, and it is not negotiable.
     *
     * Checked before everything else, including the structure branches, because
     * nothing about this one is conditional: not the score, not the distance
     * from the camera, not what else died this tick. The kill record is
     * attached when there is one — so a UFO shot down by a named anti-air gun
     * gets the full kill cam, with the trajectory drawn from the gun to the
     * hull — and when there is not, the plain clip plays instead.
     */
    if ((victim.def as { saucer?: boolean }).saucer === true) {
      this.queueCue({
        kind: 'ufo-down', at, gx, gy, team: victim.team, entityId: victim.id,
        count: 1, label: 'UFO DOWN', kill, force: true,
      });
      return;
    }

    if (isHeadquarters) {
      this.queueCue({
        kind: 'hq-loss', at, gx, gy, team: victim.team, entityId: victim.id,
        count: 1, label: `${victim.def.name.toUpperCase()} DESTROYED`, kill,
      });
      return;
    }
    if (victim.isStructure && structureImportance >= 2.4) {
      this.queueCue({
        kind: 'major-structure-loss', at, gx, gy, team: victim.team, entityId: victim.id,
        count: 1, label: `${victim.def.name.toUpperCase()} LOST`, kill,
      });
      return;
    }

    // Quiet despawns, expired aircraft and self-detonations are not kills, and
    // an unattributed death is not a replay. See the note above.
    if (!kill || !killer) return;
    /*
     * Held until the end of the tick, and judged then.
     *
     * A kill record grows. One shell kills five men inside a single damage
     * pass, and the four after the first join the record the first one created
     * — so at the moment this is called, the biggest multi-kill in the match
     * still looks like one dead rifleman. The first version scored it here and
     * dropped it for being worth twelve points, which meant the one event the
     * whole scoring table was built around could never raise a replay.
     *
     * Nothing is lost by waiting: `settleKills` runs a few microseconds later,
     * at the end of the same tick, by which time every victim of that shot is
     * on the record.
     */
    if (!this.settling.includes(kill)) this.settling.push(kill);
  }

  /**
   * Score the tick's kills now that they have stopped growing, and cue the best.
   *
   * Called from `record`, which is the end of a settled tick — see the comment
   * in `noteDestroyed` for why it cannot be done as each body falls.
   */
  private settleKills(at: number): void {
    if (this.settling.length === 0) return;
    for (const kill of this.settling) {
      kill.score = scoreKill(kill);
      if (kill.score < KILL_REPLAY_THRESHOLD) continue;
      this.queueCue({
        kind: 'kill', at, gx: kill.victim.x, gy: kill.victim.y,
        team: kill.victim.team, entityId: kill.victim.id,
        count: 1 + kill.alsoKilled.length, label: killHeadline(kill), kill,
      });
    }
    this.settling.length = 0;
  }

  /**
   * The best thing that has happened lately, for the operator's manual replay.
   *
   * Returns null on a map where nothing has been worth replaying, and that is
   * the honest answer: forcing a cue over the busiest patch of ground produces
   * exactly the crowd-on-empty-ground replay this rewrite deleted.
   */
  bestRecent(at: number, within = 8): ReplayCue | null {
    const cue = this.recent;
    if (!cue) return null;
    /*
     * Never older than the footage.
     *
     * The tape holds ten seconds. A cue from a minute ago is a perfectly good
     * description of a kill whose frames were overwritten five times over, and
     * playing it draws the nameplates, the trajectory and the summary card over
     * whatever happens to be on the ground now — which is the reticle-on-empty-
     * ground failure this whole rewrite exists to end, reintroduced through the
     * one path that skips the scheduler. Caught by watching a forced replay in
     * the browser: the card read 05:58 and the shot was of ground where nothing
     * had happened for a minute.
     *
     * The player refuses the same thing independently; see `ReplayPlayer.begin`.
     * Two guards, because this one keeps the operator's button honest and that
     * one keeps every other caller honest.
     */
    const reach = Math.min(within, Math.max(0, this.latestAt - this.oldestAt) - 1);
    if (at - cue.at > reach) return null;
    return cue;
  }

  /** Oldest tick still retained. The far end of what can be replayed. */
  get oldestAt(): number {
    if (this.storedFrames === 0) return this.latestAt;
    return this.frameTimeBySequence(this.sequence - this.storedFrames + 1);
  }

  private writeGroup(group: readonly SimEntity[], base: number, count: number): number {
    for (let i = 0; i < group.length && count < REPLAY_ENTITY_CAPACITY; i++) {
      const entity = group[i];
      if (!entity.alive) continue;

      const offset = base + count++;
      this.ids[offset] = entity.id;
      this.xs[offset] = entity.gx;
      this.ys[offset] = entity.gy;
      this.zs[offset] = entity.z;
      this.facings[offset] = entity.facing;
      this.aimFacings[offset] = entity.aimFacing;
      this.teams[offset] = entity.team;
      this.defIndices[offset] = replayDefIndex(entity.def.id);
      this.flags[offset] = this.flagsFor(entity);
      this.health[offset] = Math.round(Math.max(0, Math.min(1, entity.healthFraction)) * 255);
      this.heroIndices[offset] = this.internHero(entity);
    }
    return count;
  }

  /** Stable one-based hero id for the lifetime of this match's tape. */
  private internHero(entity: SimEntity): number {
    const hero = entity.hero;
    if (!hero) return 0;
    const existing = this.heroByEntity.get(entity.id);
    if (existing !== undefined) return existing;
    // Uint16 leaves room for every entity the match could ever retain by id;
    // the live battlefield itself is capped at 400 per side.
    if (this.heroTable.length >= 0xfffe) return 0;
    const index = this.heroTable.length + 1;
    this.heroTable.push({ kind: hero.kind, donor: hero.donor, serial: hero.serial });
    this.heroByEntity.set(entity.id, index);
    return index;
  }

  private flagsFor(entity: SimEntity): number {
    let flags = 0;
    if (entity.isStructure) flags |= ReplayFlags.Structure;
    if (entity.isAirborne) flags |= ReplayFlags.Airborne;
    if (entity.state === UnitState.Moving) flags |= ReplayFlags.Moving;
    if (entity.state === UnitState.Attacking) flags |= ReplayFlags.Attacking;
    if (entity.isDisabled) flags |= ReplayFlags.Disabled;
    if (entity.state === UnitState.Constructing) flags |= ReplayFlags.Constructing;
    return flags;
  }

  private queueCue(raw: Omit<ReplayCue, 'score' | 'fromCamera'>): void {
    // Nothing is being recorded, so there would be nothing to show. A cue raised
    // during playback would otherwise fire the instant recording resumed, on
    // footage that is ten seconds stale.
    if (this.held) return;

    const cue = this.rankCue(raw);

    /*
     * An ordinary kill in the middle of the shot is not a replay.
     *
     * This is the one case where the audience has definitively already seen it:
     * the broadcast is pointed at the biggest fight on the map, so a unit dying
     * in the biggest fight is what the live picture is showing right now, and
     * replaying it spends the whole cooldown on a second viewing. Anything
     * genuinely spectacular is exempt — see `ALWAYS_REPLAY_SCORE` — and every
     * structure still cues wherever it happened.
     */
    if (cue.kind === 'kill'
      && cue.fromCamera < SAME_SHOT_TILES
      && (cue.kill?.score ?? 0) < ALWAYS_REPLAY_SCORE) return;

    /*
     * A forced cue takes the window outright and cannot be displaced.
     *
     * Not by score, because scores are for things that compete. If two of them
     * ever landed in the same tick — two saucers shot down by the same blast —
     * the first one holds, which is the honest answer: they are the same event
     * and the replay will contain both hulls anyway.
     */
    if (cue.force === true) {
      if (this.pendingCue?.force !== true) this.pendingCue = cue;
      this.recent = cue;
      return;
    }

    // Remembered whether or not it wins this window, so the operator's manual
    // replay has a real kill to reach for. See `bestRecent`.
    if (cue.kill && (!this.recent || cue.score >= this.recent.score
      || cue.at - this.recent.at > 8)) this.recent = cue;

    if (!this.pendingCue || cue.score > this.pendingCue.score) {
      this.pendingCue = cue;
      return;
    }

    // Coalesce a larger same-kind event in the same settled tick.
    if (cue.kind === this.pendingCue.kind && cue.count > this.pendingCue.count) {
      this.pendingCue = cue;
    }
  }

  /** Kind, how good the kill was, and credit for happening unwatched. */
  private rankCue(raw: Omit<ReplayCue, 'score' | 'fromCamera'>): ReplayCue {
    const shot = this.camera?.() ?? null;
    const fromCamera = shot
      ? Math.hypot(raw.gx - shot.gx, raw.gy - shot.gy)
      // No broadcast to compare against: treat everything as unseen, so ranking
      // falls back to kind alone rather than silently favouring nothing.
      : UNSEEN_TILES;
    const unseen = Math.min(1, Math.max(0,
      (fromCamera - ON_CAMERA_TILES) / (UNSEEN_TILES - ON_CAMERA_TILES)));
    return {
      ...raw,
      fromCamera,
      score: cuePriority(raw.kind) * KIND_WEIGHT
        + unseen * OFF_CAMERA_WEIGHT
        + killWeight(raw.kill),
    };
  }

  private flushPendingCue(): void {
    let cue = this.pendingCue;
    if (!cue) return;
    this.pendingCue = null;

    /*
     * Re-ranked on the way out, because the event may have grown since.
     *
     * A volley kills its five men across three ticks, and the kill record is a
     * live object the shot log keeps adding victims to — so the cue queued when
     * the first man fell was scored as a single kill. Re-reading the record
     * here is what makes `×5` beat a lone tank that died in the same second.
     */
    if (cue.kill) {
      /*
       * Re-read once more on the way out.
       *
       * `settleKills` has already scored it, but a cue can sit pending across
       * ticks while better ones are ranked against it, and a shot whose victims
       * are still falling — a beam sweeping a line — keeps growing that whole
       * time. Reading the record rather than the cue is what puts `×5` on the
       * slug instead of the `×2` it was worth when it was queued.
       */
      cue.kill.score = scoreKill(cue.kill);
      cue = { ...cue, count: 1 + cue.kill.alsoKilled.length,
        label: killHeadline(cue.kill), score: cue.score + killWeight(cue.kill) };
    }

    const clip = this.capture(cue);
    for (const listener of this.listeners) {
      try {
        listener(cue, clip);
      } catch (error) {
        // Replay is presentation-only; a renderer bug must never halt the war.
        console.error('[replay] trigger listener failed', error);
      }
    }
  }

  private slotFor(sequence: number): number {
    return (sequence - 1) % REPLAY_TICKS;
  }

  hasSequence(sequence: number): boolean {
    if (sequence <= 0) return false;
    const slot = this.slotFor(sequence);
    return this.frameSequences[slot] === sequence;
  }

  frameTimeBySequence(sequence: number): number {
    if (!this.hasSequence(sequence)) return Number.NaN;
    return this.frameTimes[this.slotFor(sequence)];
  }

  entityCountBySequence(sequence: number): number {
    if (!this.hasSequence(sequence)) return 0;
    return this.frameCounts[this.slotFor(sequence)];
  }

  readEntityBySequence(
    sequence: number,
    entityIndex: number,
    out: ReplayEntityState,
  ): boolean {
    if (!this.hasSequence(sequence)) return false;
    const slot = this.slotFor(sequence);
    const count = this.frameCounts[slot];
    if (entityIndex < 0 || entityIndex >= count) return false;

    const offset = slot * REPLAY_ENTITY_CAPACITY + entityIndex;
    out.id = this.ids[offset];
    out.x = this.xs[offset];
    out.y = this.ys[offset];
    out.z = this.zs[offset];
    out.facing = this.facings[offset];
    out.aimFacing = this.aimFacings[offset];
    out.team = this.teams[offset] as TeamId;
    out.defIndex = this.defIndices[offset];
    out.flags = this.flags[offset];
    out.health = this.health[offset] / 255;
    const heroIndex = this.heroIndices[offset];
    out.hero = heroIndex > 0 ? this.heroTable[heroIndex - 1] ?? null : null;
    return true;
  }
}

/**
 * Tiers, and why a kill sits above a factory.
 *
 * A headquarters falling decides the match, so it outranks everything. Below
 * that the question is what makes better television, and a named unit killing
 * another named unit with a visible shot beats a building nobody watched being
 * built: the kill has two participants, a trajectory and a distance, and the
 * structure has a smoking footprint.
 */
function cuePriority(kind: ReplayCueKind): number {
  switch (kind) {
    // Above a headquarters, and only because the forced path means it never
    // actually has to win a comparison — this keeps the ordering honest for
    // anything that reads the score.
    case 'ufo-down': return 5;
    case 'hq-loss': return 4;
    case 'kill': return 3;
    case 'major-structure-loss': return 2;
  }
}

/**
 * How much a kill's own score is worth against the tiers above.
 *
 * Deliberately small and capped. The tiers decide *what kind* of moment wins
 * and this only decides between two of the same kind, which is the correct
 * split: a spectacular kill should beat an ordinary one, and should not beat a
 * headquarters going down.
 */
function killWeight(kill: KillRecord | null | undefined): number {
  if (!kill) return 0;
  return Math.min(8, Math.max(0, (kill.score - KILL_REPLAY_THRESHOLD) / 40));
}

/**
 * The one-line summary of a kill, used for the cue label and the slug line.
 *
 * Names both ends, always. `5 UNITS DOWN` named neither, which is the sentence
 * that started this rewrite.
 */
export function killHeadline(kill: KillRecord): string {
  const killer = kill.killer?.name ?? kill.sourceLabel ?? 'UNKNOWN';
  const victim = kill.alsoKilled.length > 0
    ? `×${1 + kill.alsoKilled.length}`
    : kill.victim.name;
  return `${killer.toUpperCase()} → ${victim.toUpperCase()}`;
}
