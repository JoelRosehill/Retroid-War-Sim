/**
 * Broadcast camera direction and manual spectator modes.
 *
 * Every mode resolves to the same CinematicCamera target API. AUTO keeps its
 * shot discipline; the remaining modes only choose a subject, so none of them
 * duplicate pan/zoom easing or map clamping.
 */
import { SpectateCfg, type TeamId } from '../core/Config';
import { dist2 } from '../core/MathUtils';
import type { RNG } from '../core/RNG';
import type { CinematicCamera } from '../iso/CinematicCamera';
import type { World } from '../systems/World';
import type { Engagement, EngagementTracker } from './EngagementTracker';

export type SpectatorMode =
  | { kind: 'AUTO' }
  | { kind: 'TOUR' }
  | { kind: 'TEAM'; team: TeamId }
  | { kind: 'LOCK'; engagementId: number }
  | { kind: 'FOLLOW'; entityId: number }
  | { kind: 'FREE' };

export interface SpectatorTeamFocus {
  gx: number;
  gy: number;
  spanTiles: number;
}

export interface DirectorCutEvent {
  at: number;
  fromId: number;
  toId: number;
  mode: SpectatorMode['kind'];
}

type TeamFocusProvider = (team: TeamId) => SpectatorTeamFocus | null;

const TOUR_SHOT_SECONDS = 6;
const RETIRED_LOCK_HOLD = 3;
const CUT_LOG_LIMIT = 128;
/** Seconds before the director will happily feature the same weapon again. */
const FEATURE_COOLDOWN = 45;

export class SpectatorDirector {
  private currentMode: SpectatorMode = { kind: 'AUTO' };
  /** Engagement currently framed, or -1 when the subject is not a hotspot. */
  private subjectId = -1;
  private shotTime = 0;
  private spanBias = 1;
  private driftPhase = 0;
  private elapsed = 0;
  private pruneTimer = 0;
  private tourIndex = -1;
  private tourTimer = 0;
  private lockLostAt = -1;
  private lockX = 0;
  private lockY = 0;
  private lockZoom = 1;
  private teamFocusProvider: TeamFocusProvider | null = null;

  /** When each engagement was last shown, so AUTO stops repeating itself. */
  private readonly lastShown = new Map<number, number>();
  /** When each weapon type was last featured, so coverage rotates. */
  private readonly lastFeatured = new Map<string, number>();
  readonly cutEvents: DirectorCutEvent[] = [];

  constructor(
    private readonly camera: CinematicCamera,
    private readonly engagements: EngagementTracker,
    private readonly rng: RNG,
  ) {}

  attachTeamFocusProvider(provider: TeamFocusProvider): void {
    this.teamFocusProvider = provider;
  }

  update(dt: number, world: World): void {
    this.elapsed += dt;

    switch (this.currentMode.kind) {
      case 'AUTO': this.updateAuto(dt, world); break;
      case 'TOUR': this.updateTour(dt, world); break;
      case 'TEAM': this.updateTeam(this.currentMode.team, world); break;
      case 'LOCK': this.updateLock(this.currentMode.engagementId); break;
      case 'FOLLOW': this.updateFollow(this.currentMode.entityId, world); break;
      case 'FREE': this.camera.clampToMap(world.map.size); break;
    }

    // Applies to every mode: an automatic shot that drifts off the map edge
    // records black void, which is the one framing error a viewer always sees.
    if (this.currentMode.kind !== 'FREE') this.camera.containWithinMap(world.map.size);

    this.pruneTimer -= dt;
    if (this.pruneTimer <= 0) {
      this.pruneTimer = 10;
      this.prune();
    }
  }

  // --- Mode commands -------------------------------------------------------

  setAuto(): void {
    this.currentMode = { kind: 'AUTO' };
    this.subjectId = -1;
    this.shotTime = SpectateCfg.minShotLength;
    this.lockLostAt = -1;
  }

  setTour(): void {
    this.currentMode = { kind: 'TOUR' };
    this.subjectId = -1;
    this.tourIndex = -1;
    this.tourTimer = 0;
  }

  setTeam(team: TeamId): void {
    this.currentMode = { kind: 'TEAM', team };
    this.subjectId = -1;
  }

  lock(engagementId: number): void {
    this.currentMode = { kind: 'LOCK', engagementId };
    this.subjectId = engagementId;
    this.lockLostAt = -1;
  }

  follow(entityId: number): void {
    this.currentMode = { kind: 'FOLLOW', entityId };
    this.subjectId = -1;
  }

  enterFree(world: World): void {
    if (this.currentMode.kind !== 'FREE') this.camera.freeze();
    this.currentMode = { kind: 'FREE' };
    this.subjectId = -1;
    this.camera.clampToMap(world.map.size);
  }

  manualPan(dx: number, dy: number, world: World): void {
    this.enterFree(world);
    this.camera.pan(dx, dy);
    this.camera.clampToMap(world.map.size);
  }

  manualZoom(factor: number, world: World): void {
    this.enterFree(world);
    this.camera.setZoom(this.camera.target.zoom * factor);
    this.camera.clampToMap(world.map.size);
  }

  /** Minimap/manual jump. AUTO must not immediately take the camera back. */
  manualCut(gx: number, gy: number, world: World): void {
    this.enterFree(world);
    this.hardCut(gx, gy, this.camera.target.zoom, -1);
    this.camera.clampToMap(world.map.size);
  }

  cycleMode(world: World): SpectatorMode {
    switch (this.currentMode.kind) {
      case 'AUTO': this.setTour(); break;
      case 'TOUR': this.setTeam(0); break;
      case 'TEAM': this.currentMode.team === 0 ? this.setTeam(1) : this.enterFree(world); break;
      default: this.setAuto(); break;
    }
    return this.currentMode;
  }

  releaseManualSubject(): boolean {
    if (this.currentMode.kind !== 'FOLLOW' && this.currentMode.kind !== 'LOCK') return false;
    this.setAuto();
    return true;
  }

  restoreMode(mode: Readonly<SpectatorMode>, world: World): void {
    switch (mode.kind) {
      case 'AUTO': this.setAuto(); break;
      case 'TOUR': this.setTour(); break;
      case 'TEAM': this.setTeam(mode.team); break;
      case 'LOCK': this.lock(mode.engagementId); break;
      case 'FOLLOW': this.follow(mode.entityId); break;
      case 'FREE': this.enterFree(world); break;
    }
  }

  stepHotspot(direction: -1 | 1): void {
    const list = this.engagements.list;
    if (list.length === 0) { this.setAuto(); return; }
    const currentId = this.currentMode.kind === 'LOCK'
      ? this.currentMode.engagementId
      : this.subjectId;
    let index = list.findIndex((e) => e.id === currentId);
    if (index < 0) index = direction > 0 ? -1 : 0;
    index = (index + direction + list.length) % list.length;
    this.lock(list[index].id);
  }

  jumpHotspot(index: number): boolean {
    const engagement = this.engagements.list[index];
    if (!engagement) return false;
    this.lock(engagement.id);
    return true;
  }

  // --- AUTO ----------------------------------------------------------------

  private updateAuto(dt: number, world: World): void {
    this.shotTime += dt;
    let subject = this.subjectId >= 0 ? this.engagements.byId(this.subjectId) : null;
    const challenger = this.pickChallenger(subject);
    if (challenger) {
      this.beginShot(challenger);
      subject = challenger;
    }

    if (subject) {
      this.lastShown.set(subject.id, this.elapsed);
      this.frameEngagement(subject);
    } else {
      this.subjectId = -1;
      this.idle(dt, world);
    }
  }

  /** @returns an engagement to switch to, or null to hold this shot. */
  private pickChallenger(current: Engagement | null): Engagement | null {
    const list = this.engagements.list;
    if (list.length === 0) return null;
    if (!current) return this.bestUnseen(list);
    if (this.shotTime < SpectateCfg.minShotLength) return null;

    const best = list[0];
    const stale = this.shotTime >= SpectateCfg.maxShotLength;
    if (best.id === current.id) return stale ? this.bestUnseen(list, current.id) : null;
    if (!stale && best.score < current.score * SpectateCfg.interruptRatio) return null;
    return best;
  }

  /**
   * Best subject not shown recently, preferring one that features a weapon the
   * broadcast has not covered lately.
   *
   * Ranking alone converges: the heaviest fight is usually the same kind of
   * fight, so the same tank brawl gets every shot and a mortar pit or a railgun
   * emplacement can go a whole match without appearing once. The coverage
   * bonus is a tiebreak, not an override — it only reorders subjects that were
   * already eligible, so it never pulls the camera off a decisive assault to
   * go admire a machine gun.
   */
  private bestUnseen(list: readonly Engagement[], excludeId = -1): Engagement | null {
    let fallback: Engagement | null = null;
    let eligible: Engagement | null = null;

    for (const engagement of list) {
      if (engagement.id === excludeId) continue;
      fallback ??= engagement;

      const seen = this.lastShown.get(engagement.id);
      if (seen !== undefined && this.elapsed - seen <= SpectateCfg.repeatCooldown) continue;

      // First eligible subject is the ranking's choice; keep it as the floor.
      eligible ??= engagement;

      const featured = engagement.featured;
      if (!featured) continue;
      const featuredAt = this.lastFeatured.get(featured);
      if (featuredAt === undefined || this.elapsed - featuredAt > FEATURE_COOLDOWN) {
        return engagement;
      }
    }
    return eligible ?? fallback;
  }

  private beginShot(engagement: Engagement): void {
    if (engagement.featured) this.lastFeatured.set(engagement.featured, this.elapsed);
    const aim = this.aimPoint(engagement);
    const far = dist2(this.camera.focusX, this.camera.focusY, aim.gx, aim.gy)
      > SpectateCfg.cutDistance * SpectateCfg.cutDistance;
    const previous = this.subjectId;
    this.subjectId = engagement.id;
    this.shotTime = 0;
    this.spanBias = this.pickSpanBias();
    const zoom = this.camera.zoomForSpan(engagement.spanTiles * this.spanBias);
    if (far) this.hardCut(aim.gx, aim.gy, zoom, engagement.id, previous);
    else this.camera.setTarget(aim.gx, aim.gy, zoom);
  }

  private frameEngagement(engagement: Engagement): void {
    const aim = this.aimPoint(engagement);
    this.subjectId = engagement.id;
    this.camera.setTarget(
      aim.gx,
      aim.gy,
      this.camera.zoomForSpan(engagement.spanTiles * this.spanBias),
    );
  }

  private pickSpanBias(): number {
    const roll = this.rng.next();
    if (roll < 0.25) return 0.62;
    if (roll < 0.75) return 1;
    return 1.5;
  }

  private aimPoint(engagement: Engagement): { gx: number; gy: number } {
    const stake = engagement.atRisk;
    if (!stake || !stake.alive) return { gx: engagement.gx, gy: engagement.gy };
    return {
      gx: engagement.gx + (stake.centreX - engagement.gx) * 0.25,
      gy: engagement.gy + (stake.centreY - engagement.gy) * 0.25,
    };
  }

  // --- Directed/manual subjects -------------------------------------------

  private updateTour(dt: number, world: World): void {
    const list = this.engagements.list.slice(0, 5);
    if (list.length === 0) { this.idle(dt, world); return; }
    this.tourTimer -= dt;
    const current = this.subjectId >= 0 ? this.engagements.byId(this.subjectId) : null;
    if (!current || this.tourTimer <= 0) {
      this.tourIndex = (this.tourIndex + 1) % list.length;
      const next = list[this.tourIndex];
      this.subjectId = next.id;
      this.spanBias = 1;
      this.tourTimer = TOUR_SHOT_SECONDS;
      const aim = this.aimPoint(next);
      this.hardCut(aim.gx, aim.gy, this.camera.zoomForSpan(next.spanTiles), next.id);
      return;
    }
    this.frameEngagement(current);
  }

  private updateTeam(team: TeamId, world: World): void {
    const engagement = this.engagements.list.find((e) => e.counts[team] > 0) ?? null;
    if (engagement) {
      this.spanBias = 1.1;
      this.frameEngagement(engagement);
      return;
    }
    this.subjectId = -1;
    const wave = this.teamFocusProvider?.(team);
    if (wave) {
      this.camera.setTarget(wave.gx, wave.gy, this.camera.zoomForSpan(wave.spanTiles));
      return;
    }
    const home = world.homePosition(team);
    this.camera.setTarget(home.gx, home.gy, this.camera.zoomForSpan(22));
  }

  private updateLock(id: number): void {
    const engagement = this.engagements.byId(id);
    if (engagement) {
      this.lockLostAt = -1;
      this.spanBias = 1;
      const aim = this.aimPoint(engagement);
      this.lockX = aim.gx;
      this.lockY = aim.gy;
      this.lockZoom = this.camera.zoomForSpan(engagement.spanTiles);
      this.frameEngagement(engagement);
      return;
    }

    if (this.lockLostAt < 0) this.lockLostAt = this.elapsed;
    if (this.elapsed - this.lockLostAt < RETIRED_LOCK_HOLD) {
      this.camera.setTarget(this.lockX, this.lockY, this.lockZoom);
    } else {
      this.setAuto();
    }
  }

  private updateFollow(id: number, world: World): void {
    const entity = world.entityById(id);
    if (!entity || !entity.alive) { this.setAuto(); return; }
    /*
     * Follow what is drawn, not what is directly underneath it.
     *
     * Ground units made the old two-coordinate camera look complete. Aircraft
     * expose the missing third coordinate: their entity view is projected at
     * `groundElevation + z`, while the follow camera projected the same gx/gy
     * at zero. For a capital ship that is hundreds of screen pixels apart — the
     * camera faithfully followed its shadow and put the paid hull off-screen.
     */
    const gx = entity.centreX;
    const gy = entity.centreY;
    const zoom = this.camera.zoomForSpan(Math.max(8, entity.hitRadius * 4 + 6));
    const elevation = entity.groundElevation + entity.z;

    /*
     * A click onto a subject is a cut, not a slow climb from its shadow.
     *
     * Keeping the ordinary tracking ease after that first frame is important:
     * the hull drifts and the camera should drift with it. But easing the first
     * elevation change spends the opening beat travelling through empty air,
     * which is exactly the screenshot this fixes — the shadow centred and the
     * capital ship itself beyond the top edge.
     */
    if (this.subjectId !== id) {
      this.subjectId = id;
      this.camera.cut(gx, gy, zoom, elevation);
    } else {
      this.camera.setTarget(gx, gy, zoom, elevation);
    }
  }

  private idle(dt: number, world: World): void {
    const mass = world.globalCentreOfMass();
    if (!mass) return;
    this.driftPhase += dt * 0.16;
    this.camera.setTarget(
      mass.gx + Math.cos(this.driftPhase) * 8,
      mass.gy + Math.sin(this.driftPhase * 0.8) * 8,
      this.camera.zoomForSpan(34),
    );
  }

  private hardCut(
    gx: number,
    gy: number,
    zoom: number,
    toId: number,
    fromId = this.subjectId,
  ): void {
    this.camera.cut(gx, gy, zoom);
    this.cutEvents.push({ at: this.elapsed, fromId, toId, mode: this.currentMode.kind });
    if (this.cutEvents.length > CUT_LOG_LIMIT) this.cutEvents.shift();
  }

  private prune(): void {
    const cutoff = this.elapsed - SpectateCfg.repeatCooldown * 3;
    for (const [id, at] of this.lastShown) if (at < cutoff) this.lastShown.delete(id);
  }

  get subject(): Engagement | null {
    return this.subjectId >= 0 ? this.engagements.byId(this.subjectId) : null;
  }

  get mode(): Readonly<SpectatorMode> { return this.currentMode; }

  get modeLabel(): string {
    if (this.currentMode.kind === 'TEAM') return this.currentMode.team === 0 ? 'TEAM ALPHA' : 'TEAM BRAVO';
    if (this.currentMode.kind === 'LOCK') return `LOCK ${this.currentMode.engagementId}`;
    if (this.currentMode.kind === 'FOLLOW') return `FOLLOW ${this.currentMode.entityId}`;
    return this.currentMode.kind;
  }
}
