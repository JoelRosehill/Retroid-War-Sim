/**
 * Engagement tracking — the substrate for both the director and the spectator UI.
 *
 * Combat events deposit "heat" onto a coarse grid, exactly as the camera used to
 * do. The difference is what happens next: instead of scanning for a single
 * hottest cell every frame and forgetting it immediately, clusters are matched
 * against a list of *persistent* engagements. An engagement has a stable id, a
 * centroid that follows the battle as it moves, a classification, and a name.
 *
 * That identity is the whole point. "Toggle into the big fight" is impossible
 * when hotspots are anonymous and evaporate in under two seconds — you cannot
 * name, rank, list or lock onto something that has no continuity between frames.
 */
import { SpectateCfg, TEAMS, enemyOf, type TeamId } from '../core/Config';
import { clamp, damp, dist2 } from '../core/MathUtils';
import type { Structure } from '../entities/Structure';
import type { World } from '../systems/World';

const HEAT_CELL = 6;

export const enum EngagementKind {
  Skirmish = 0,
  Assault = 1,
  BaseDefence = 2,
  AirRaid = 3,
  Siege = 4,
  Rout = 5,
}

export class Engagement {
  /** Stable for the lifetime of the engagement. */
  readonly id: number;

  gx: number;
  gy: number;
  /** Current cluster heat, and the highest it ever reached. */
  heat = 0;
  peakHeat = 0;
  /** Standard deviation of contributing cells, in tiles. */
  spread = 0;

  readonly bornAt: number;
  lastActiveAt: number;

  /** Units of each team inside the engagement radius, sampled at low rate. */
  readonly counts: [number, number] = [0, 0];
  /** How many of those are airborne. */
  air = 0;

  /** Most valuable structure inside the radius — the thing actually at stake. */
  atRisk: Structure | null = null;
  /** Armed emplacements inside the radius currently engaging something. */
  activeDefences = 0;
  /** Spectacle rating of the best emplacement firing here. */
  spectacle = 0;
  /** Def id of that emplacement, for the director's coverage rotation. */
  featured: string | null = null;

  kind: EngagementKind = EngagementKind.Skirmish;
  title = 'CONTACT';
  /** Ranking score for the director and the hotspot list. */
  score = 0;

  /** Countdown to the next participant re-sample. */
  sampleIn = 0;

  constructor(id: number, gx: number, gy: number, now: number) {
    this.id = id;
    this.gx = gx;
    this.gy = gy;
    this.bornAt = now;
    this.lastActiveAt = now;
  }

  /** Radius in tiles that the engagement is considered to cover. */
  get radius(): number {
    return Math.max(7, this.spread * 1.8);
  }

  get totalUnits(): number {
    return this.counts[0] + this.counts[1];
  }

  /** True while both sides still have forces present. */
  get contested(): boolean {
    return this.counts[0] > 0 && this.counts[1] > 0;
  }

  /** Whichever team has more units present; the aggressor, near enough. */
  get attacker(): TeamId {
    return this.counts[0] >= this.counts[1] ? 0 : 1;
  }

  /** Span the director should frame to fit this engagement, in tiles. */
  get spanTiles(): number {
    return this.spread * 2.6 + 9;
  }
}

interface Cluster {
  gx: number;
  gy: number;
  heat: number;
  spread: number;
}

/** How much the loss of this structure would matter. Mirrors the AI's own
 *  target valuation so the camera and the agents agree on what is important. */
export function structureValue(s: Structure): number {
  const building = s.asBuilding();
  if (building?.isHeadquarters) return 3.2;
  if (building?.produces?.length) return 2.4;
  if (building?.incomeMultiplier) return 1.8;
  if (s.asDefense()) return 0.7;
  return 1;
}

/**
 * How good a shot something makes, which is a different question from how much
 * it is worth destroying.
 *
 * `structureValue` answers the AI's question and ranks emplacements last — a
 * turret is cheap and killing it wins nothing. Reusing that for the camera was
 * a mistake: a mortar pit walking shells onto an advancing wave, or a line of
 * turrets lighting up an assault, is among the best-looking things the
 * simulation produces, and scoring it at 0.7 meant the director never once cut
 * to it. Arcing and beam weapons rank highest because their tracers read
 * clearly at a distance and on a compressed vertical clip.
 */
const SPECTACLE_BY_ID: Readonly<Record<string, number>> = {
  mortarPit: 3.4,
  artilleryCannon: 3.6,
  railgunTurret: 3.2,
  laserDefense: 3.0,
  samSite: 2.6,
  mgTurret: 2.0,
  antiAirBattery: 2.4,
  empTrap: 2.2,
  bunker: 1.6,
};

export function defenceSpectacle(s: Structure): number {
  if (!s.asDefense() && s.def.id !== 'bunker' && s.def.id !== 'antiAirBattery') return 0;
  return SPECTACLE_BY_ID[s.def.id] ?? (s.def.weapon ? 1.8 : 0);
}

export class EngagementTracker {
  private readonly heat: Float32Array;
  private readonly scratch: Float32Array;
  private readonly cols: number;
  private readonly rows: number;

  private readonly live: Engagement[] = [];
  private readonly candidates: Cluster[] = [];
  private readonly claimed = new Set<number>();

  private nextId = 1;
  private elapsed = 0;

  constructor(mapSize: number) {
    this.cols = Math.ceil(mapSize / HEAT_CELL);
    this.rows = Math.ceil(mapSize / HEAT_CELL);
    this.heat = new Float32Array(this.cols * this.rows);
    this.scratch = new Float32Array(this.cols * this.rows);
  }

  /** Called by the combat systems whenever something violent happens. */
  report(gx: number, gy: number, weight = 1): void {
    const cx = clamp((gx / HEAT_CELL) | 0, 0, this.cols - 1);
    const cy = clamp((gy / HEAT_CELL) | 0, 0, this.rows - 1);
    this.heat[cy * this.cols + cx] += weight;
  }

  update(dt: number, world: World): void {
    this.elapsed += dt;

    const decay = Math.exp(-SpectateCfg.heatDecay * dt);
    for (let i = 0; i < this.heat.length; i++) {
      this.heat[i] *= decay;
      if (this.heat[i] < 0.01) this.heat[i] = 0;
    }

    const found = this.extractClusters();
    this.claimed.clear();

    // Match candidates to existing engagements first, so an engagement keeps its
    // id while the fight it describes drifts across the map.
    for (let c = 0; c < found; c++) {
      const cluster = this.candidates[c];
      const match = this.nearestUnclaimed(cluster);

      if (match) {
        this.claimed.add(match.id);
        match.gx = damp(match.gx, cluster.gx, SpectateCfg.centroidLerp, dt);
        match.gy = damp(match.gy, cluster.gy, SpectateCfg.centroidLerp, dt);
        match.heat = cluster.heat;
        match.peakHeat = Math.max(match.peakHeat, cluster.heat);
        match.spread = cluster.spread;
        match.lastActiveAt = this.elapsed;
      } else if (this.live.length < SpectateCfg.maxTracked) {
        const born = new Engagement(this.nextId++, cluster.gx, cluster.gy, this.elapsed);
        born.heat = born.peakHeat = cluster.heat;
        born.spread = cluster.spread;
        this.live.push(born);
        this.claimed.add(born.id);
      }
    }

    // Retire anything that has gone quiet, and let unmatched heat bleed off so
    // the hotspot list fades rather than blinking out.
    for (let i = this.live.length - 1; i >= 0; i--) {
      const e = this.live[i];
      if (!this.claimed.has(e.id)) e.heat *= decay;

      if (this.elapsed - e.lastActiveAt > SpectateCfg.idleTimeout) {
        this.live[i] = this.live[this.live.length - 1];
        this.live.pop();
        continue;
      }

      e.sampleIn -= dt;
      if (e.sampleIn <= 0) {
        e.sampleIn = SpectateCfg.sampleInterval;
        this.sample(e, world);
      }
    }

    this.live.sort((a, b) => b.score - a.score);
  }

  /**
   * Greedy non-maximum suppression over the heat grid: take the hottest cell,
   * absorb its neighbourhood into one cluster, erase that neighbourhood, repeat.
   * Cheap at 16x16 cells and it yields well-separated clusters, which a single
   * global maximum cannot.
   */
  private extractClusters(): number {
    this.scratch.set(this.heat);
    let n = 0;

    for (let iter = 0; iter < 24 && n < SpectateCfg.maxTracked; iter++) {
      let bestIdx = -1;
      let bestHeat: number = SpectateCfg.cellFloor;
      for (let i = 0; i < this.scratch.length; i++) {
        if (this.scratch[i] > bestHeat) { bestHeat = this.scratch[i]; bestIdx = i; }
      }
      if (bestIdx < 0) break;

      const bx = bestIdx % this.cols;
      const by = (bestIdx / this.cols) | 0;

      let sumW = 0, sumX = 0, sumY = 0;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const x = bx + dx, y = by + dy;
          if (x < 0 || y < 0 || x >= this.cols || y >= this.rows) continue;
          const w = this.scratch[y * this.cols + x];
          if (w <= 0) continue;
          sumW += w;
          sumX += (x + 0.5) * HEAT_CELL * w;
          sumY += (y + 0.5) * HEAT_CELL * w;
        }
      }
      if (sumW <= 0) break;

      const cx = sumX / sumW;
      const cy = sumY / sumW;

      let variance = 0;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const x = bx + dx, y = by + dy;
          if (x < 0 || y < 0 || x >= this.cols || y >= this.rows) continue;
          const w = this.scratch[y * this.cols + x];
          if (w <= 0) continue;
          variance += w * dist2((x + 0.5) * HEAT_CELL, (y + 0.5) * HEAT_CELL, cx, cy);
          this.scratch[y * this.cols + x] = 0;
        }
      }

      // Consumed either way — a cluster too small to name must still not be
      // re-found on the next iteration.
      if (sumW < SpectateCfg.birthHeat) continue;

      const slot = this.candidates[n] ?? (this.candidates[n] = { gx: 0, gy: 0, heat: 0, spread: 0 });
      slot.gx = cx;
      slot.gy = cy;
      slot.heat = sumW;
      slot.spread = Math.sqrt(variance / sumW);
      n++;
    }

    return n;
  }

  private nearestUnclaimed(cluster: Cluster): Engagement | null {
    let best: Engagement | null = null;
    let bestD2 = SpectateCfg.matchDistance * SpectateCfg.matchDistance;

    for (const e of this.live) {
      if (this.claimed.has(e.id)) continue;
      const d2 = dist2(e.gx, e.gy, cluster.gx, cluster.gy);
      if (d2 < bestD2) { bestD2 = d2; best = e; }
    }
    return best;
  }

  /** Work out who is fighting, over what, and what to call it. */
  private sample(e: Engagement, world: World): void {
    const radius = e.radius;

    e.counts[0] = 0;
    e.counts[1] = 0;
    e.air = 0;
    world.unitHash.query(e.gx, e.gy, radius, (unit) => {
      e.counts[unit.team]++;
      if (unit.isAirborne) e.air++;
    });

    // The most valuable thing inside the radius is what the fight is about,
    // and separately the most watchable thing firing inside it.
    let stake: Structure | null = null;
    let stakeValue = 0;
    let spectacle = 0;
    let firing = 0;
    e.featured = null;
    const r2 = radius * radius;

    for (const team of [0, 1] as TeamId[]) {
      for (const s of world.structuresOf(team)) {
        if (!s.alive) continue;
        if (dist2(s.centreX, s.centreY, e.gx, e.gy) > r2) continue;

        const value = structureValue(s);
        if (value > stakeValue) { stakeValue = value; stake = s; }

        // Only emplacements with a live target count — a turret standing idle
        // in a quiet base is not a shot, the same turret firing is.
        if (!s.target || !s.isOperational) continue;
        const show = defenceSpectacle(s);
        if (show <= 0) continue;
        firing++;
        if (show > spectacle) { spectacle = show; e.featured = s.def.id; }
      }
    }

    e.atRisk = stake;
    e.activeDefences = firing;
    e.spectacle = spectacle;

    this.classify(e, world);
    this.rank(e, stakeValue);
  }

  private classify(e: Engagement, world: World): void {
    const attacker = e.attacker;
    const defender = enemyOf(attacker);
    const total = e.totalUnits;
    const stake = e.atRisk;

    // Ordered most-specific first: a headquarters under fire is a siege whatever
    // else is true of the engagement.
    if (stake && stake.asBuilding()?.isHeadquarters) {
      e.kind = EngagementKind.Siege;
      e.title = `${TEAMS[enemyOf(stake.team)].short} SIEGE — ${TEAMS[stake.team].short} HQ`;
      return;
    }

    if (total > 0 && e.air / total > 0.5) {
      e.kind = EngagementKind.AirRaid;
      e.title = stake
        ? `${TEAMS[attacker].short} AIR RAID — ${stake.def.name.toUpperCase()}`
        : `${TEAMS[attacker].short} AIR RAID`;
      return;
    }

    if (stake) {
      const home = world.homePosition(stake.team);
      const nearHome = dist2(stake.centreX, stake.centreY, home.gx, home.gy) < 18 * 18;
      if (nearHome && e.contested) {
        e.kind = EngagementKind.BaseDefence;
        e.title = `${TEAMS[stake.team].short} DEFENDS — ${stake.def.name.toUpperCase()}`;
      } else {
        e.kind = EngagementKind.Assault;
        e.title = `${TEAMS[enemyOf(stake.team)].short} ASSAULT — ${stake.def.name.toUpperCase()}`;
      }
      return;
    }

    const strong = Math.max(e.counts[0], e.counts[1]);
    const weak = Math.min(e.counts[0], e.counts[1]);
    if (total >= 4 && (weak === 0 || strong / weak >= 4)) {
      e.kind = EngagementKind.Rout;
      e.title = `${TEAMS[attacker].short} ROUTS ${TEAMS[defender].short}`;
      return;
    }

    e.kind = EngagementKind.Skirmish;
    e.title = total > 0 ? `SKIRMISH — ${total} UNITS` : 'CONTACT';
  }

  /**
   * What the director should look at. Raw heat alone over-values a big dumb
   * brawl in an empty field; a contested fight over a production building is
   * the better shot even when fewer shells are flying.
   */
  private rank(e: Engagement, stakeValue: number): void {
    let score = e.heat;
    score += stakeValue * 6;
    score += e.totalUnits * 0.4;

    // Emplacements under fire are a headline shot, not a footnote. Weighted
    // against the stake term deliberately: a mortar pit and an artillery piece
    // working a wave should outrank a quiet skirmish beside a mining rig.
    score += e.spectacle * 5.5;
    score += Math.min(e.activeDefences, 4) * 2.5;

    if (e.contested) score *= 1.4;
    if (e.kind === EngagementKind.Siege) score *= 1.5;
    if (e.kind === EngagementKind.Rout) score *= 0.7;
    e.score = score;
  }

  // --- Queries ---------------------------------------------------------------

  /** Live engagements, best shot first. */
  get list(): readonly Engagement[] {
    return this.live;
  }

  get top(): Engagement | null {
    return this.live.length > 0 ? this.live[0] : null;
  }

  byId(id: number): Engagement | null {
    return this.live.find((e) => e.id === id) ?? null;
  }

  /** 0-1 overall violence, for HUD flourishes. */
  get intensity(): number {
    let total = 0;
    for (let i = 0; i < this.heat.length; i++) total += this.heat[i];
    return clamp(total / 60, 0, 1);
  }
}
