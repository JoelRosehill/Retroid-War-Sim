/**
 * Construction and unit production.
 *
 * Every transaction is validated here before anything is instantiated: the coin
 * balance, whether the technology has been researched, a legal build site, and
 * an operational producer. The AI submits intent; this system decides whether
 * the intent becomes an entity.
 */
import type { World } from './World';
import type { TeamId } from '../core/Config';
import { Structure } from '../entities/Structure';
import {
  EntityKind, isBuilding, isDefense,
  type BuildingDef, type DefenseDef, type EntityDef,
} from '../data/types';
import { defOf, producersOf, tryDefOf } from '../data/registry';
import { clamp } from '../core/MathUtils';
import { MoveClass } from '../pathfinding/NavGrid';
import { BuffKind, type BuffAnnouncement } from './Buffs';
import type { Unit } from '../entities/Unit';

export interface BuildOutcome {
  ok: boolean;
  reason?: 'cost' | 'tier' | 'site' | 'producer' | 'queueFull';
}

const MAX_QUEUE = 5;
/**
 * How deep OVERCLOCK keeps every producing building's queue while it runs.
 *
 * ## The bug this exists for
 *
 * The tier multiplied the rate at which an existing queue was consumed, and
 * that is worth exactly nothing when the queue is empty — which is nearly
 * always. Measured on a real match, seed 88: at ninety seconds one side had
 * *twelve* operational producers and *zero* of them had anything queued; at
 * five minutes it had sixty-seven producers and a total queue depth of two.
 * Thirty seconds of triple speed produced 3 units against a control's 3, and
 * 5 against a control's 5. Five hundred coins bought a multiplier on nothing,
 * and the blurb said "the base floods out units".
 *
 * The multiplier was never the problem. The queue was. So the tier now loads
 * the queues itself, for free, and keeps them loaded for its whole duration:
 * as fast as a factory empties, it is refilled. That is what flooding means,
 * and it is the difference between a rate and an outcome.
 */
const FLOOD_DEPTH = 4;
/**
 * The most units one run will *give*, as opposed to merely hurry along.
 *
 * A bound rather than a trust exercise. Thirty seconds of triple-rate
 * production across a dozen buildings with an inexhaustible queue is a lot of
 * army, and a five-hundred-coin tier should be a surge rather than a second
 * headquarters. Past this the run keeps its multiplier and stops donating, so
 * the tail of a long run accelerates whatever the side was building anyway.
 */
const FLOOD_BUDGET = 28;
const EVENT_HISTORY = 64;
const RESULT_HISTORY = 8;
const WORK_EPSILON = 1e-6;

/** Renderer-facing state for one building capable of producing units. */
export interface ProducerView {
  readonly producerId: number;
  readonly team: TeamId;
  readonly operational: boolean;
  readonly active: boolean;
  readonly queueDepth: number;
  /** Progress of the item at the front of the queue, 0-1. */
  readonly progress: number;
  /** Definition id at the front of the queue, or null while idle. */
  readonly unitId: string | null;
}

/** One real unit leaving a paid production queue. */
export interface ProductionCompleteEvent {
  readonly seq: number;
  readonly at: number;
  readonly team: TeamId;
  readonly producerId: number;
  /** Numeric id of the entity that now exists in the world. */
  readonly entityId: number;
  /** Definition id, kept separately for results after the entity has died. */
  readonly unitId: string;
  /** Null outside OVERCLOCK; otherwise the uninterrupted run that accelerated it. */
  readonly overclockRunId: number | null;
}

export interface ProductionBreakdown {
  readonly unitId: string;
  readonly count: number;
}

/** Active or completed statistics for one uninterrupted OVERCLOCK run. */
export interface OverclockRunReport {
  readonly runId: number;
  readonly team: TeamId;
  readonly startedAt: number;
  readonly endedAt: number | null;
  readonly active: boolean;
  readonly latestDonor: string;
  readonly contributorCount: number;
  readonly unitsDeployed: number;
  /** Baseline queue-work seconds supplied by the multiplier rather than time. */
  readonly savedBuildSeconds: number;
  /**
   * Units the run loaded into the queues at no cost to the treasury.
   *
   * Reported separately from `unitsDeployed` because they answer different
   * questions: one is how many came out during the window, which includes
   * whatever the side was already building, and this is how much of that the
   * tier actually paid for. See `FLOOD_DEPTH`.
   */
  readonly granted: number;
  readonly breakdown: readonly ProductionBreakdown[];
}

interface MutableOverclockRun {
  runId: number;
  team: TeamId;
  startedAt: number;
  latestDonor: string;
  contributorCount: number;
  unitsDeployed: number;
  savedBuildSeconds: number;
  /** Units this run put into the queues itself. See `FLOOD_DEPTH`. */
  granted: number;
  readonly breakdown: Map<string, number>;
}

/** Tiles of margin around a footprint when testing whether it seals ground. */
const CONNECTIVITY_PAD = 3;
/** Widest window the connectivity scratch buffers can hold, in tiles. */
const CONNECTIVITY_WINDOW = 24;
/**
 * Buildings need this fraction of their surrounding ring left open. Structures
 * are useless if units can't walk up to them, and enforcing it stops a base
 * from consolidating into one solid slab.
 */
const MIN_OPEN_BORDER = 0.3;
/**
 * A headquarters has to keep half its perimeter open. It is the one building
 * the whole match resolves on, and a base dense enough to leave it two approach
 * tiles makes it geometrically unassailable no matter how the war goes.
 */
const HQ_MIN_OPEN_BORDER = 0.5;

export class ProductionSystem {
  /** Reused by the connectivity test so siting a building allocates nothing. */
  private readonly connSeen = new Uint8Array(CONNECTIVITY_WINDOW * CONNECTIVITY_WINDOW);
  private readonly connStack = new Int32Array(CONNECTIVITY_WINDOW * CONNECTIVITY_WINDOW);
  private readonly connRing: number[] = [];
  /** Newest last. Consumers keep their own sequence watermark. */
  readonly events: ProductionCompleteEvent[] = [];
  private nextEventSeq = 1;
  private nextRunId = 1;
  private readonly activeRuns: [MutableOverclockRun | null, MutableOverclockRun | null]
    = [null, null];
  private readonly finishedRuns: [OverclockRunReport[], OverclockRunReport[]] = [[], []];
  /** Non-null only on a world driven by Replica. */
  private replicatedProducers: Map<number, ProducerView> | null = null;
  private replicatedRuns: OverclockRunReport[] | null = null;

  constructor(private readonly world: World) {
    world.buffs.subscribe((event) => this.noteBuffContribution(event));
  }

  /** Queue a mobile unit at the cheapest-loaded producer that can build it. */
  queueUnit(team: TeamId, unitId: string): BuildOutcome {
    const def = defOf(unitId);
    if (def.kind === EntityKind.Building || def.kind === EntityKind.Defense) {
      return { ok: false, reason: 'producer' };
    }
    if (!this.world.research.isUnlocked(team, unitId)) return { ok: false, reason: 'tier' };

    const producerIds = producersOf(unitId);
    if (producerIds.length === 0) return { ok: false, reason: 'producer' };

    let best: Structure | null = null;
    for (const structure of this.world.structuresOf(team)) {
      if (!producerIds.includes(structure.def.id) || !structure.isOperational) continue;
      if (structure.queue.length >= MAX_QUEUE) continue;
      if (!best || structure.queue.length < best.queue.length
        || (structure.queue.length === best.queue.length
          && structure.queueTimer < best.queueTimer)) best = structure;
    }
    if (!best) return { ok: false, reason: 'producer' };

    if (!this.world.economy.trySpend(team, def.cost)) return { ok: false, reason: 'cost' };

    best.queue.push(unitId);
    if (best.queue.length === 1) best.queueTimer = def.buildTime;
    return { ok: true };
  }

  /** A compact, authoritative-or-replicated view of one production building. */
  producerView(structure: Structure): ProducerView | null {
    const building = structure.asBuilding();
    if (!building?.produces || building.produces.length === 0) return null;

    if (this.replicatedProducers) {
      const replicated = this.replicatedProducers.get(structure.id);
      if (replicated) return replicated;
      // A sparse replacement is authoritative too: absence clears a producer
      // that existed in the previous snapshot instead of leaking stale progress.
      return {
        producerId: structure.id,
        team: structure.team,
        operational: structure.isOperational,
        active: false,
        queueDepth: 0,
        progress: 0,
        unitId: null,
      };
    }

    const unitId = structure.queue[0] ?? null;
    const buildTime = unitId ? defOf(unitId).buildTime : 0;
    const progress = buildTime > 0
      ? clamp(1 - structure.queueTimer / buildTime, 0, 1)
      : 0;
    const operational = structure.isOperational;
    return {
      producerId: structure.id,
      team: structure.team,
      operational,
      active: operational && structure.queue.length > 0,
      queueDepth: structure.queue.length,
      progress,
      unitId,
    };
  }

  /** All actual unit producers on one side; non-production buildings are absent. */
  producers(team: TeamId): readonly ProducerView[] {
    const out: ProducerView[] = [];
    for (const structure of this.world.structuresOf(team)) {
      const view = this.producerView(structure);
      if (view) out.push(view);
    }
    return out;
  }

  /** Queue capacity the AI may try to use without bypassing any purchase rule. */
  openQueueSlots(team: TeamId): number {
    let slots = 0;
    for (const producer of this.producers(team)) {
      if (producer.operational) slots += Math.max(0, MAX_QUEUE - producer.queueDepth);
    }
    return slots;
  }

  /** Active OVERCLOCK statistics for a badge, or null while the buff is absent. */
  overclock(team: TeamId): OverclockRunReport | null {
    if (this.replicatedRuns) {
      return this.replicatedRuns.find((run) => run.team === team && run.active) ?? null;
    }
    const run = this.activeRuns[team];
    return run ? this.report(run, true, null) : null;
  }

  /** Newest completed OVERCLOCK results, newest first. */
  results(team: TeamId, limit = 4): readonly OverclockRunReport[] {
    const source = this.replicatedRuns
      ? this.replicatedRuns.filter((run) => run.team === team && !run.active)
      : this.finishedRuns[team];
    const count = Math.max(0, Math.floor(limit));
    return count === 0 ? [] : source.slice(-count).reverse();
  }

  /** Active rows plus bounded completed results for snapshot serialization. */
  overclockReports(): readonly OverclockRunReport[] {
    if (this.replicatedRuns) return this.replicatedRuns;
    const out: OverclockRunReport[] = [
      ...this.finishedRuns[0], ...this.finishedRuns[1],
    ];
    for (const team of [0, 1] as TeamId[]) {
      const run = this.activeRuns[team];
      if (run) out.push(this.report(run, true, null));
    }
    return out.sort((a, b) => a.startedAt - b.startedAt);
  }

  /** Replica-only hydration of compact producer state. */
  overwriteProducerViews(views: readonly ProducerView[]): void {
    this.replicatedProducers = new Map(views.map((view) => [view.producerId, { ...view }]));
  }

  /** Replica-only hydration of active/final run statistics. */
  overwriteOverclockReports(reports: readonly OverclockRunReport[]): void {
    this.replicatedRuns = reports.map((report) => ({
      ...report,
      breakdown: report.breakdown.map((entry) => ({ ...entry })),
    }));
  }

  /**
   * Append new completion events received by a replica. WorldReplica suppresses
   * the first snapshot and passes only rows beyond its sequence watermark.
   */
  ingestEvents(events: readonly ProductionCompleteEvent[]): void {
    const known = new Set(this.events.map((event) => event.seq));
    for (const event of events) {
      if (known.has(event.seq)) continue;
      this.events.push(event);
      known.add(event.seq);
      this.nextEventSeq = Math.max(this.nextEventSeq, event.seq + 1);
    }
    this.events.sort((a, b) => a.seq - b.seq);
    while (this.events.length > EVENT_HISTORY) this.events.shift();
  }

  /** Place a building or defence, paying for it up front. */
  placeStructure(team: TeamId, structureId: string, gx: number, gy: number): BuildOutcome {
    const def = defOf(structureId);
    if (!isBuilding(def) && !isDefense(def)) return { ok: false, reason: 'producer' };
    if (!this.world.research.isUnlocked(team, structureId)) return { ok: false, reason: 'tier' };
    if (!this.canPlaceAt(team, def, gx, gy)) return { ok: false, reason: 'site' };
    if (!this.world.economy.trySpend(team, def.cost)) return { ok: false, reason: 'cost' };

    const structure = this.world.spawnStructure(def, team, gx, gy, 0);
    if (!structure) {
      // The world rejected the site after we took payment — give it back
      // rather than silently burning the agent's coins.
      this.world.economy.refund(team, def.cost);
      return { ok: false, reason: 'site' };
    }
    return { ok: true };
  }

  /** Footprint fits, terrain is buildable, and it's inside our build radius. */
  canPlaceAt(team: TeamId, def: BuildingDef | DefenseDef, gx: number, gy: number): boolean {
    const map = this.world.map;
    const nav = this.world.nav;

    for (let y = gy; y < gy + def.fh; y++) {
      for (let x = gx; x < gx + def.fw; x++) {
        // Rejects water and mountain outright, plus props and non-buildable
        // biomes. Every tile of the footprint is checked, edges included.
        if (!map.isBuildable(x, y)) return false;
        if (nav.occupantAt(x, y) !== 0) return false;
        // Buildings need level ground.
        if (map.elevationAt(x, y) !== map.elevationAt(gx, gy)) return false;
      }
    }

    if (!this.world.withinBuildRadius(team, gx, gy)) return false;

    // Buildings need to be walkable-up-to; defences are allowed to be dense,
    // since a bunker wedged into a wall line is the point of a bunker.
    if (isBuilding(def) && !this.hasOpenApproach(def, gx, gy)) return false;
    if (!this.keepsNeighboursApproachable(def, gx, gy)) return false;
    if (!this.footprintClearOfUnits(def, gx, gy)) return false;

    return this.preservesConnectivity(def, gx, gy);
  }

  /**
   * Refuse to raise a structure on top of ground units.
   *
   * Placement does not push units aside, so a footprint dropped over a squad
   * leaves them standing inside solid geometry: their own tile reports
   * impassable, every path request from it fails, and they are stuck there for
   * the rest of the match.
   */
  private footprintClearOfUnits(def: BuildingDef | DefenseDef, gx: number, gy: number): boolean {
    const centreX = gx + def.fw * 0.5;
    const centreY = gy + def.fh * 0.5;
    const radius = Math.max(def.fw, def.fh) * 0.5 + 1.5;

    let blocked = false;
    this.world.unitHash.query(centreX, centreY, radius, (unit) => {
      if (unit.isAirborne) return;
      if (unit.gx < gx - 0.4 || unit.gx > gx + def.fw + 0.4) return;
      if (unit.gy < gy - 0.4 || unit.gy > gy + def.fh + 0.4) return;
      blocked = true;
      return false; // stop the sweep
    });
    return !blocked;
  }

  /**
   * Placing here must not strangle a building that is already standing.
   *
   * `hasOpenApproach` only inspects the new footprint's own ring, so buildings
   * could still crowd an existing one until almost nothing could walk up to it.
   * On a headquarters that decides the match: BRAVO's HQ ended up with two open
   * approach tiles and sat at full health for sixteen minutes while the war
   * carried on around it, because no attacking force could bring weight to bear
   * through a two-tile gap.
   */
  private keepsNeighboursApproachable(
    def: BuildingDef | DefenseDef, gx: number, gy: number,
  ): boolean {
    const nav = this.world.nav;

    const neighbours = new Set<number>();
    for (let y = gy - 1; y <= gy + def.fh; y++) {
      for (let x = gx - 1; x <= gx + def.fw; x++) {
        const inside = x >= gx && x < gx + def.fw && y >= gy && y < gy + def.fh;
        if (inside) continue;
        const occupant = nav.occupantAt(x, y);
        if (occupant !== 0) neighbours.add(occupant);
      }
    }
    if (neighbours.size === 0) return true;

    for (const id of neighbours) {
      const neighbour = this.world.structureById(id);
      const building = neighbour?.asBuilding();
      // Defences are meant to pack tightly — a bunker wedged into a wall line
      // is the point of a bunker. Only real buildings need an approach.
      if (!neighbour || !building) continue;

      let open = 0;
      let total = 0;
      for (let y = neighbour.gy - 1; y <= neighbour.gy + neighbour.fh; y++) {
        for (let x = neighbour.gx - 1; x <= neighbour.gx + neighbour.fw; x++) {
          const inside = x >= neighbour.gx && x < neighbour.gx + neighbour.fw
            && y >= neighbour.gy && y < neighbour.gy + neighbour.fh;
          if (inside) continue;
          total++;
          const takenByProposal = x >= gx && x < gx + def.fw && y >= gy && y < gy + def.fh;
          if (!takenByProposal && nav.passable(x, y, MoveClass.Ground)) open++;
        }
      }

      const need = building.isHeadquarters ? HQ_MIN_OPEN_BORDER : MIN_OPEN_BORDER;
      if (total > 0 && open / total < need) return false;
    }
    return true;
  }

  /** Fraction of the surrounding ring that is still walkable. */
  private hasOpenApproach(def: BuildingDef | DefenseDef, gx: number, gy: number): boolean {
    const nav = this.world.nav;
    let open = 0;
    let total = 0;

    for (let y = gy - 1; y <= gy + def.fh; y++) {
      for (let x = gx - 1; x <= gx + def.fw; x++) {
        const inside = x >= gx && x < gx + def.fw && y >= gy && y < gy + def.fh;
        if (inside) continue;
        total++;
        if (nav.passable(x, y, MoveClass.Ground)) open++;
      }
    }
    return total === 0 || open / total >= MIN_OPEN_BORDER;
  }

  /**
   * Would this footprint cut the ground around it into disconnected pockets?
   *
   * Nothing else in the placement path stops a structure from sealing a
   * corridor, and with two dozen buildings sited inside a single build radius
   * their footprints fuse into an unbroken mass — bases entomb their own armies,
   * the two sides lose every ground route to each other, and the match deadlocks
   * permanently with both agents ordering attacks that can never execute.
   *
   * The test is local: take the ring of walkable tiles touching the footprint
   * and require them to still reach one another through the padded window with
   * the footprint treated as solid. A detour that leaves the window is counted
   * as a disconnection, which errs toward refusing a site — the cost of that is
   * one rejected build position, against a dead match for a false accept.
   *
   * Deliberately applies to walls too. A wall line still passes at every segment
   * because you can round the open end; only the segment that would *close* the
   * ring fails, which is exactly the placement that breaks the game.
   */
  private preservesConnectivity(def: BuildingDef | DefenseDef, gx: number, gy: number): boolean {
    const nav = this.world.nav;
    const pad = CONNECTIVITY_PAD;
    const w = def.fw + pad * 2;
    const h = def.fh + pad * 2;
    if (w > CONNECTIVITY_WINDOW || h > CONNECTIVITY_WINDOW) return true;

    const x0 = gx - pad;
    const y0 = gy - pad;

    // Walkable in the hypothetical world where this structure already exists.
    const open = (lx: number, ly: number): boolean => {
      if (lx < 0 || ly < 0 || lx >= w || ly >= h) return false;
      const x = x0 + lx;
      const y = y0 + ly;
      if (x >= gx && x < gx + def.fw && y >= gy && y < gy + def.fh) return false;
      return nav.passable(x, y, MoveClass.Ground);
    };

    // The ring immediately around the footprint is what has to stay joined up.
    const ring = this.connRing;
    ring.length = 0;
    for (let ly = pad - 1; ly <= pad + def.fh; ly++) {
      for (let lx = pad - 1; lx <= pad + def.fw; lx++) {
        const inside = lx >= pad && lx < pad + def.fw && ly >= pad && ly < pad + def.fh;
        if (inside || !open(lx, ly)) continue;
        ring.push(ly * w + lx);
      }
    }
    if (ring.length <= 1) return true;

    const seen = this.connSeen;
    seen.fill(0, 0, w * h);

    const stack = this.connStack;
    let sp = 0;
    stack[sp++] = ring[0];
    seen[ring[0]] = 1;

    while (sp > 0) {
      const i = stack[--sp];
      const lx = i % w;
      const ly = (i / w) | 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = lx + dx;
          const ny = ly + dy;
          const j = ny * w + nx;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h || seen[j] || !open(nx, ny)) continue;

          /*
           * Match A*'s corner rule exactly (see AStar.ts): a diagonal step
           * needs both orthogonal neighbours open.
           *
           * Without this the check certifies gaps that no unit can ever walk
           * through. Two buildings touching at a corner leave a diagonal
           * "opening" that a loose flood fill happily crosses and the
           * pathfinder refuses, so the site is accepted and the ground behind
           * it is sealed. Measured on a live match: a base whose open ground
           * was 5,353 tiles by the loose rule was **36 tiles** by the real one,
           * with 36 of 42 units stranded in pockets they could not leave.
           */
          if (dx !== 0 && dy !== 0 && (!open(nx, ly) || !open(lx, ny))) continue;

          seen[j] = 1;
          stack[sp++] = j;
        }
      }
    }

    for (let i = 0; i < ring.length; i++) {
      if (!seen[ring[i]]) return false;
    }
    return true;
  }

  /**
   * Spiral outward from `(ox, oy)` for the first legal site. Returns null when
   * the base is boxed in, which the AI treats as a signal to expand elsewhere.
   */
  findBuildSite(
    team: TeamId, def: BuildingDef | DefenseDef,
    ox: number, oy: number, maxRadius = 18,
  ): { gx: number; gy: number } | null {
    const size = this.world.map.size;
    const cx = clamp(Math.round(ox), 1, size - def.fw - 1);
    const cy = clamp(Math.round(oy), 1, size - def.fh - 1);

    if (this.canPlaceAt(team, def, cx, cy)) return { gx: cx, gy: cy };

    for (let r = 2; r <= maxRadius; r += 1) {
      // Sample the ring rather than every tile in it — much cheaper, and the
      // AI doesn't need the mathematically closest site, just a good one.
      const samples = Math.max(8, r * 5);
      for (let i = 0; i < samples; i++) {
        const a = (i / samples) * Math.PI * 2 + r * 0.37;
        const x = clamp(Math.round(cx + Math.cos(a) * r), 1, size - def.fw - 1);
        const y = clamp(Math.round(cy + Math.sin(a) * r), 1, size - def.fh - 1);
        if (this.canPlaceAt(team, def, x, y)) return { gx: x, gy: y };
      }
    }
    return null;
  }

  private noteBuffContribution(event: BuffAnnouncement): void {
    if (event.kind !== BuffKind.Overclock) return;
    const team = event.team;
    let run = this.activeRuns[team];

    // A fresh activation after expiry starts a new accounting window. Normally
    // update() has already closed the old one; the guard also makes direct test
    // grants safe when BuffSystem was advanced on its own.
    if (run && !event.extended && !event.maxHeld) {
      this.finishRun(team, event.at);
      run = null;
    }
    if (!run) {
      run = {
        runId: this.nextRunId++,
        team,
        startedAt: event.at,
        latestDonor: event.donor,
        contributorCount: event.contributorCount,
        unitsDeployed: 0,
        savedBuildSeconds: 0,
        granted: 0,
        breakdown: new Map(),
      };
      this.activeRuns[team] = run;
    }

    run.latestDonor = event.donor;
    run.contributorCount = event.contributorCount;
  }

  private finishRun(team: TeamId, endedAt: number): void {
    const run = this.activeRuns[team];
    if (!run) return;
    const report = this.report(run, false, endedAt);
    const history = this.finishedRuns[team];
    history.push(report);
    if (history.length > RESULT_HISTORY) history.shift();
    this.activeRuns[team] = null;
  }

  private report(
    run: MutableOverclockRun, active: boolean, endedAt: number | null,
  ): OverclockRunReport {
    return {
      runId: run.runId,
      team: run.team,
      startedAt: run.startedAt,
      endedAt,
      active,
      latestDonor: run.latestDonor,
      contributorCount: run.contributorCount,
      unitsDeployed: run.unitsDeployed,
      savedBuildSeconds: run.savedBuildSeconds,
      granted: run.granted,
      breakdown: [...run.breakdown]
        .map(([unitId, count]) => ({ unitId, count }))
        .sort((a, b) => b.count - a.count || a.unitId.localeCompare(b.unitId)),
    };
  }

  private emitCompletion(
    producer: Structure, unit: Unit, unitId: string, overclockRunId: number | null,
  ): void {
    this.events.push({
      seq: this.nextEventSeq++,
      at: this.world.elapsed,
      team: producer.team,
      producerId: producer.id,
      entityId: unit.id,
      unitId,
      overclockRunId,
    });
    if (this.events.length > EVENT_HISTORY) this.events.shift();
  }

  update(dt: number): void {
    for (let team = 0 as TeamId; team < 2; team = (team + 1) as TeamId) {
      if (this.activeRuns[team]
        && this.world.buffs.remaining(team, BuffKind.Overclock) <= 0) {
        this.finishRun(team, this.world.elapsed);
      }

      // Overclock spends the clock faster rather than shortening build times,
      // so a queue already half-finished speeds up too instead of restarting.
      const multiplier = this.world.buffs.production(team);
      const pace = dt * multiplier;
      const run = this.activeRuns[team];
      // Before the work, so a building that emptied last tick is loaded again
      // this one and the flood never has a gap in it.
      if (run) this.flood(team, run);
      for (const structure of this.world.structuresOf(team)) {
        if (!structure.isOperational || structure.queue.length === 0) continue;

        let work = pace;
        let applied = 0;
        while (work > WORK_EPSILON && structure.queue.length > 0) {
          // A migrated/debug queue may not have initialised its timer. Repair the
          // invariant here instead of letting a zero create the whole queue at once.
          if (structure.queueTimer <= WORK_EPSILON) {
            structure.queueTimer = defOf(structure.queue[0]).buildTime;
          }

          const step = Math.min(work, structure.queueTimer);
          structure.queueTimer -= step;
          work -= step;
          applied += step;
          if (structure.queueTimer > WORK_EPSILON) break;

          const unitId = structure.queue.shift()!;
          const unit = this.spawnFromProducer(structure, unitId);
          if (unit) {
            this.emitCompletion(structure, unit, unitId, run?.runId ?? null);
            if (run) {
              run.unitsDeployed++;
              run.breakdown.set(unitId, (run.breakdown.get(unitId) ?? 0) + 1);
            }
          }
          structure.queueTimer = structure.queue.length > 0
            ? defOf(structure.queue[0]).buildTime
            : 0;
        }

        if (run && multiplier > 1 && applied > 0) {
          // Of W build-seconds completed at multiplier M, W/M came from elapsed
          // baseline time and the remainder was genuinely bypassed by OVERCLOCK.
          run.savedBuildSeconds += applied * (multiplier - 1) / multiplier;
        }
      }
    }
  }

  /**
   * Keep every producing building on this side loaded, at the tier's expense.
   *
   * ## What it picks
   *
   * The best thing each building knows how to make, most of the time. A flood
   * of the cheapest available body would be the safe choice and the wrong one:
   * the tier costs five hundred coins and the audience is watching a base, so
   * what comes out of it should be worth watching. Every fourth slot takes the
   * cheapest instead, because twelve identical tanks walking out of one door is
   * a texture rather than an army.
   *
   * ## What it does not do
   *
   * It does not touch the treasury, and it does not queue past `MAX_QUEUE` or
   * past `FLOOD_BUDGET`. It also never queues at a building that is not
   * operational — a half-built factory or one ruined by a BLACKOUT pulse takes
   * no part in this, which is correct and is the one interaction between the
   * two tiers.
   */
  private flood(team: TeamId, run: MutableOverclockRun): void {
    if (run.granted >= FLOOD_BUDGET) return;
    for (const structure of this.world.structuresOf(team)) {
      if (run.granted >= FLOOD_BUDGET) return;
      if (!structure.isOperational) continue;
      const building = structure.asBuilding();
      const makes = building?.produces;
      if (!makes || makes.length === 0) continue;
      if (structure.queue.length >= Math.min(FLOOD_DEPTH, MAX_QUEUE)) continue;

      const pick = this.floodPick(team, makes, run.granted);
      if (!pick) continue;
      structure.queue.push(pick);
      if (structure.queue.length === 1) structure.queueTimer = defOf(pick).buildTime;
      run.granted++;
    }
  }

  /** The unit a flooded slot takes: the best this building makes, mostly. */
  private floodPick(
    team: TeamId, makes: readonly string[], slot: number,
  ): string | null {
    let best: string | null = null;
    let cheapest: string | null = null;
    for (const id of makes) {
      const def = tryDefOf(id);
      if (!def || def.kind === EntityKind.Building || def.kind === EntityKind.Defense) {
        continue;
      }
      if (!this.world.research.isUnlocked(team, id)) continue;
      if (!best || def.cost > defOf(best).cost) best = id;
      if (!cheapest || def.cost < defOf(cheapest).cost) cheapest = id;
    }
    if (!best) return null;
    return slot % 4 === 3 ? cheapest ?? best : best;
  }

  /** Place the finished unit on a free tile beside its producer. */
  private spawnFromProducer(producer: Structure, unitId: string): Unit | null {
    const def: EntityDef = defOf(unitId);
    const world = this.world;

    const cx = producer.centreX;
    const cy = producer.centreY;
    const radius = Math.max(producer.fw, producer.fh) / 2 + 1.2;

    let spawnX = cx;
    let spawnY = cy + radius;

    if (def.kind !== EntityKind.Aircraft) {
      let placed = false;
      for (let ring = 0; ring < 4 && !placed; ring++) {
        for (let i = 0; i < 12; i++) {
          const a = (i / 12) * Math.PI * 2;
          const r = radius + ring;
          const x = cx + Math.cos(a) * r;
          const y = cy + Math.sin(a) * r;
          if (world.nav.passable(x | 0, y | 0, 0)) {
            spawnX = x; spawnY = y; placed = true; break;
          }
        }
      }
    }

    const unit = world.spawnUnit(def, producer.team, spawnX, spawnY);
    if (!unit) return null;

    // Send it to the team's current rally point.
    const rally = world.rallyPoint(producer.team);
    unit.orderMove(rally.gx, rally.gy, world, 0);
    return unit;
  }
}
