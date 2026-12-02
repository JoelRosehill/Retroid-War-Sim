/**
 * The agent brain.
 *
 * Runs on a fixed tick budget rather than every frame: it reads the board
 * (balance, army, enemy positions, base integrity), then emits intent —
 * build orders, production queue entries, and movement targets for clusters of
 * units. All of it goes through ProductionSystem, so nothing bypasses the coin
 * ledger.
 */
import { AICfg, TEAMS, type TeamId } from '../core/Config';
import { lineSites, type LineSite } from '../systems/Fortification';
import { sectorCentre, summariseSectors } from './Sectors';
import { clamp, dist2 } from '../core/MathUtils';
import { RNG } from '../core/RNG';
import type { World } from '../systems/World';
import { weaponCanHit, type Unit } from '../entities/Unit';
import type { Structure } from '../entities/Structure';
import { defOf, producersOf } from '../data/registry';
import {
  ArmorClass, DamageType, EntityKind, TargetMask, damageMultiplier, isBuilding, isDefense,
  type BuildingDef, type DefenseDef,
} from '../data/types';
import type { AIProfile } from './Profiles';
import { describeTraits, rollTraits, type GeneralTraits } from './Personality';
import { MoveClass } from '../pathfinding/NavGrid';
import {
  LocalAdvisor,
  type Advisor,
  type BoardSideSummary,
  type BoardSummary,
  type DoctrineDelta,
  type AttackPattern,
  type DoctrinePosture,
  type FieldStance,
  type PriorityTargetClass,
  type SectorOrder,
} from './Advisor';
import {
  BALANCED_POINTS, doctrineEffects, ECONOMY_BUILDINGS, RESEARCH_BUILDINGS,
  type DoctrineEffects, type DoctrinePoints,
} from './DoctrinePoints';
import { BuffKind } from '../systems/Buffs';
import { structureValue } from '../spectate/EngagementTracker';
import { StrikeCommand, type StrikeAdvisor } from './StrikeCommand';
import { OfficerCorps, roleForDef } from './OfficerCorps';
import { OpKind, type Operation, type SquadRole } from './Operations';

const enum Role {
  Defend = 0,
  Attack = 1,
}

const enum WaveState {
  Massing = 0,
  Scouting = 1,
  Staging = 2,
  Assaulting = 3,
}

/** Weapon reach that qualifies a unit for the standoff group. */
// The baseline MG emplacement reaches 8.5 tiles. Ten is the first mobile
// threshold whose range-1 standoff actually sits outside that envelope.
const SIEGE_RANGE = 10;
/** How near a holding ground an operation must sit to count as holding it. */
const FRONTIER_HOLD_RADIUS = 14;
/** Standing this close to your objective counts as doing your job. */
const IDLE_ON_STATION = 9;
/**
 * How much of a line one holding ground is worth, barrier and guns separately.
 *
 * These were a single cap of seven, which the ranked emplacement list spent
 * almost entirely on turrets — a "line" of seven guns with nothing between them.
 * A wall segment costs 45 and a turret several times that, so budgeting them
 * together forces a side to choose between having a barrier and being able to
 * cover it.
 *
 * The barrier cap is what makes a border a border: enough segments for a
 * continuous run across a crossing or a good stretch of open frontier. The gun
 * cap stays tight, because guns are what turn a line into ground nobody can
 * take — measured previously, an unbounded gun line halved the decisive-result
 * rate and doubled match length.
 */
const FRONTIER_MAX_BARRIER = 18;
const FRONTIER_MAX_GUNS = 6;
/** Tier appetite once the war is total, however research was actually spent. */
const TOTAL_WAR_TIER_PREFERENCE = 1.6;
/** Beyond this from their own base, enemy works are a front rather than a base ring. */
const FORWARD_WORKS = 24;
/** Weighted enemy works that count as a finished line, guns counting double. */
const FORTIFIED_LINE_WEIGHT = 16;
/** Once the war is this escalated, nobody is digging in any more. */
const FRONTIER_STOP_ESCALATION = 0.4;
/** Seconds of unaffordability after which a building fund is fully protected. */
const SAVING_ESCALATION = 25;
/** How far short of the objective the wave forms up before committing. */
const STAGING_DISTANCE = 18;
const STAGING_RADIUS = 6;
const STAGING_READY_FRACTION = 0.7;
const STAGING_TIMEOUT = 14;
const SCOUTING_TIMEOUT = 9;

/** Seconds a wave may fail to close on its objective before it's written off. */
const STALL_LIMIT = 26;
/** Reduction in distance, in tiles, that counts as progress toward an objective. */
const PROGRESS_EPSILON = 1.5;
/** How long an objective stays written off once judged unreachable. */
const UNREACHABLE_TTL = 120;
/** Health below which an attacker pulls out of the line. */
const WITHDRAW_AT = 0.3;
/** Radius around a wave in which it will concentrate fire on one emplacement. */
const FOCUS_RADIUS = 14;
/** Tiles each encircling arm is thrown to its side of the axis. */
const ENCIRCLE_SPREAD = 9;
/** Buildings that turn coins into units, expanded when cash piles up. */
/** Units peeled off to walk onto an uncontested capture point. */
const CAPTURE_DETACHMENT = 3;
/** Chance a defence is sited at a held outpost rather than around home. */
const FORWARD_DEFENCE_CHANCE = 0.35;
/** Chance a defence is sited at the decisive crossing instead. */
const CHOKEPOINT_DEFENCE_CHANCE = 0.22;
/** Chance a defence is sited on ground an operation is actively holding. */
const OPERATION_DEFENCE_CHANCE = 0.3;
/** Units posted to hold a crossing once it is fortified. */
const CROSSING_GARRISON = 6;

const PRODUCTION_BUILDINGS = new Set([
  'barracks', 'vehicleFactory', 'airfield', 'helipad', 'techLab', 'hospital',
]);
const ADVISOR_INTERVAL = 30;

export interface AISnapshot {
  team: TeamId;
  wave: number;
  armySize: number;
  attackers: number;
  posture: string;
  target: string | null;
  /** This round's ten-point allocation. */
  points: DoctrinePoints;
  /** Advisor's stated reasoning, or null when running on local doctrine. */
  rationale: string | null;
  /** Number of advisory rounds applied; 0 means no advisor is connected. */
  advisorRound: number;
  /** Standing orders currently in force. */
  stance: FieldStance;
  attackPattern: AttackPattern;
  operation: string | null;
}

export interface AIWaveFocus {
  gx: number;
  gy: number;
  spanTiles: number;
}

export class AIController {
  private readonly rng: RNG;
  private readonly roles = new Map<number, Role>();
  readonly profile: AIProfile;

  private thinkCounter = 0;
  private retargetCounter = 0;
  private waveNumber = 0;
  private waveTimer = 0;
  /**
   * Cost of the structure the agent is currently saving for. Unit production
   * treats it as extra reserve — otherwise a cheap-unit doctrine spends every
   * coin the moment it arrives and never banks enough to expand its economy.
   */
  /** Which plan each unemployed soldier was sent to gather on. */
  private readonly idleBound = new Map<number, number>();
  /** Last announced counter-posture, so the log only carries the changes. */
  private counterPosture: string | null = null;
  private savingFor = 0;
  /** Sim-time the current save began, so a stalled one can escalate. */
  private savingSince = 0;
  /**
   * Cost of the unit the doctrine most needs but cannot yet afford. Defences
   * treat it as reserved, so a turret budget can't quietly eat the tank fund.
   */
  private savingForUnit = 0;
  private waveState = WaveState.Massing;
  /** Membership is frozen at launch; reinforcements wait for the next wave. */
  private readonly waveMembers = new Set<number>();
  private stagingX = 0;
  private stagingY = 0;
  private stagingStartedAt = 0;
  private scoutingStartedAt = 0;
  private scoutId = 0;
  private scoutWaitStartedAt = -1;
  private waveLaunchSize = 0;
  private attackX = 0;
  private attackY = 0;
  private targetName: string | null = null;
  /** The structure the current wave was sent to destroy. */
  private attackTarget: Structure | null = null;
  private underAttack = 0;
  /** Where the most serious attack on our territory is, while underAttack. */
  private threatX = 0;
  private threatY = 0;

  /** Seconds since the agent was created; drives the stall detector below. */
  private clock = 0;
  /** Closest the current wave has come to its objective, and when. */
  private lastWaveDistance = Infinity;
  private lastProgressAt = 0;
  private lastObjectiveHp = Infinity;
  private lastFocusId = 0;
  private lastFocusHp = Infinity;
  /**
   * Objectives the army demonstrably could not reach, keyed by a coarse grid
   * cell, with the time they expire. Without this an agent whose route has been
   * walled off re-issues the same impossible attack order forever: the units
   * grind the pathfinder, never arrive, and the match deadlocks with two intact
   * armies standing still.
   */
  private readonly unreachable = new Map<string, number>();
  private advisor: Advisor;
  private advisorTimer = ADVISOR_INTERVAL;
  /** Sim-seconds between advisor requests, or null while it is paused. */
  private advisorInterval: number | null = ADVISOR_INTERVAL;
  private advisorPending = false;
  private queuedDoctrineDelta: DoctrineDelta | null = null;
  private priorityTargetClass: PriorityTargetClass = 'nearest';
  private doctrinePosture: DoctrinePosture = 'balanced';

  /** Standing orders from the advisor, re-issued every 30 seconds. */
  private stance: FieldStance = 'push';
  private attackPattern: AttackPattern = 'direct';
  private wantForwardBase = false;
  private contestOutposts = false;
  private operationName: string | null = null;
  /** Where a forward base is being established, while one is ordered. */
  private forwardSite: { gx: number; gy: number } | null = null;
  private forwardEngineerId = 0;

  /** This round's ten-point split, and the multipliers derived from it. */
  private doctrinePoints: DoctrinePoints = { ...BALANCED_POINTS };
  private effects: DoctrineEffects = doctrineEffects(BALANCED_POINTS);
  /** Advisor's one-line reasoning, for the HUD. Displayed, never obeyed. */
  private advisorRationale: string | null = null;
  /** Rounds of advice actually applied, so the HUD can show it is live. */
  private advisorRound = 0;

  /** Runs the concurrent operations that actually move the army. */
  readonly officers: OfficerCorps;
  /** Silo munitions, and the only thing in the AI that can break a stalemate. */
  readonly strike: StrikeCommand;
  /** This general's temperament for the match. Read by the console and the HUD. */
  readonly traits: GeneralTraits;
  /** A play the general has named explicitly, applied on the next selection. */
  private forcedPlay: string | null = null;

  constructor(
    private readonly world: World,
    readonly team: TeamId,
    profile: AIProfile,
    seed: number,
    advisor: Advisor = new LocalAdvisor(),
    strikeAdvisor?: StrikeAdvisor,
  ) {
    // Each controller owns a mutable runtime copy. Presets remain reusable and
    // an optional advisor can never mutate the other team (or the next match).
    this.profile = {
      ...profile,
      buildOrder: profile.buildOrder.map((step) => ({ ...step, after: step.after ? { ...step.after } : undefined })),
      composition: profile.composition.map((entry) => ({ ...entry })),
      defenses: profile.defenses.map((step) => ({ ...step, after: step.after ? { ...step.after } : undefined })),
    };
    this.advisor = advisor;
    this.rng = new RNG(seed ^ (team * 0x9e3779b9));
    /*
     * A temperament of its own, rolled from this general's own seeded stream.
     *
     * Both sides ran identical decision logic, so both reached the same
     * conclusion about the same ground at the same moment and the war became a
     * static line. Doctrine differences in `Profiles.ts` never fixed it because
     * they only govern what a side builds, not how it fights.
     */
    this.traits = rollTraits(this.rng);
    this.officers = new OfficerCorps(
      world, team, this.rng.fork(41), world.operationLog, this.traits,
    );
    world.operationLog.push({
      at: 0, team, opId: 0, name: `${TEAMS[team].short} COMMAND`,
      event: 'opened', detail: describeTraits(this.traits),
    });
    world.registerOperationHolder(team, () => this.officers.live);
    /*
     * The third department.
     *
     * It answers to nothing here — no doctrine point buys it, no operation
     * contains it — because what it is for is the case where doctrine and
     * operations have both stopped mattering. See `StrikeCommand`.
     */
    this.strike = new StrikeCommand(world, team, strikeAdvisor);
    const home = world.homePosition(team);
    this.attackX = home.gx;
    this.attackY = home.gy;
  }

  /** Called once per simulation tick; heavy work is spread across ticks. */
  update(dt: number): void {
    this.clock += dt;
    this.strike.update(dt);
    this.waveTimer -= dt;
    this.underAttack = Math.max(0, this.underAttack - dt);
    if (this.advisorInterval !== null) {
      this.advisorTimer -= dt;
      if (this.advisorTimer <= 0 && !this.advisorPending) {
        this.advisorTimer += this.advisorInterval;
        this.requestAdvice();
      }
    }

    if (++this.thinkCounter >= AICfg.thinkInterval) {
      this.thinkCounter = 0;
      this.think();
    }
    if (++this.retargetCounter >= AICfg.retargetInterval) {
      this.retargetCounter = 0;
      this.officers.update(AICfg.retargetInterval * (1 / 30), this.forcedPlay);
      this.forcedPlay = null;
      this.manageArmy();
    }
  }

  private think(): void {
    const world = this.world;
    if (world.structuresOf(this.team).length === 0) return;

    // Promise completions only queue data. Applying here makes the next fixed
    // AI decision the atomic boundary and prevents half a think pass observing
    // old doctrine while the other half observes new doctrine.
    if (this.queuedDoctrineDelta) {
      this.applyDoctrineDelta(this.queuedDoctrineDelta);
      this.queuedDoctrineDelta = null;
    }

    this.assessThreat();
    this.chooseResearch();
    this.manageForwardBase();
    this.buildStructures();
    this.buildDefenses();
    this.produceUnits();
    if (world.buffs.remaining(this.team, BuffKind.Overclock) > 0) {
      // A paid throughput window is useful only when valid lines have work. Try a
      // few additional ordinary purchases, still through the same research,
      // composition, reserve, cost and queue-cap checks as every other order.
      const extra = Math.min(3, world.production.openQueueSlots(this.team));
      for (let i = 0; i < extra; i++) this.produceUnits();
    }
  }

  /**
   * Set how often the advisor is consulted, in simulation seconds, or null to
   * pause it. Callers convert from wall-clock so the API rate stays constant
   * however fast the match is being played.
   */
  setAdvisorInterval(simSeconds: number | null): void {
    this.advisorInterval = simSeconds;
    if (simSeconds !== null) {
      this.advisorTimer = Math.min(this.advisorTimer, simSeconds);
    }
  }

  /** True while a live advisor is driving this agent. */
  get advisorActive(): boolean {
    return this.advisorInterval !== null;
  }

  /** Swap the optional advisor at runtime. The fixed-tick loop never awaits it. */
  setAdvisor(advisor: Advisor): void {
    this.advisor = advisor;
    this.advisorTimer = 0;
  }

  private requestAdvice(): void {
    this.advisorPending = true;
    const board = this.boardSummary();
    void this.advisor.request(board)
      .then((delta) => {
        if (delta && this.world.winner === null
          && this.world.structuresOf(this.team).length > 0) {
          this.queuedDoctrineDelta = delta;
        }
      })
      .catch(() => undefined)
      .finally(() => { this.advisorPending = false; });
  }

  /**
   * Turn a sector-addressed intent into something the army actually does.
   *
   * The commander names a manoeuvre and two grid squares; everything below
   * that — which troops, what route, what to shoot on the way — belongs to the
   * engine. The order is realised as an operation rather than as direct move
   * commands on individual units, because two systems issuing orders to the
   * same soldier is a bug this codebase has already paid for once: units
   * ordered by both the wave machine and the officers vibrated on the spot
   * between two destinations. The officer corps remains the single authority
   * over who goes where; this decides what it is trying to do.
   */
  private executeSectorOrder(order: SectorOrder): void {
    const size = this.world.map.size;
    const target = sectorCentre(order.target_sector, size);
    const source = sectorCentre(order.source_sector, size);
    // Already validated, but a null here would be an unplaceable objective.
    if (!target || !source) return;

    const kind = order.intent === 'ASSAULT' ? OpKind.Assault
      : order.intent === 'FLANK' ? OpKind.Raid
      : order.intent === 'RETREAT' ? OpKind.Screen
      : OpKind.Hold;

    // RETREAT is the one intent that acts on the source: pull back to it.
    const objective = order.intent === 'RETREAT' ? source : target;

    const placed = this.officers.commandSector(
      kind, objective.gx, objective.gy, source.gx, source.gy,
      `${order.intent} ${order.target_sector}`,
    );
    if (!placed) return;

    this.world.operationLog.push({
      at: this.world.elapsed,
      team: this.team,
      opId: 0,
      name: `COMMAND ${order.intent} ${order.target_sector}`,
      event: 'opened',
      detail: `from ${order.source_sector} — issued by the strategic advisor`,
    });
  }

  private boardSummary(): BoardSummary {
    return {
      version: 1,
      elapsed: this.world.elapsed,
      sectors: summariseSectors(this.world, this.team),
      self: this.sideSummary(this.team),
      enemy: this.sideSummary(this.world.enemyTeam(this.team)),
      hotspots: this.world.engagements.list.slice(0, 5).map((engagement) => ({
        title: engagement.title,
        gx: Number(engagement.gx.toFixed(2)),
        gy: Number(engagement.gy.toFixed(2)),
        heat: Number(engagement.heat.toFixed(2)),
        units: [engagement.counts[0], engagement.counts[1]] as const,
      })),
    };
  }

  private sideSummary(team: TeamId): BoardSideSummary {
    const units: Record<string, number> = {};
    const structures: Record<string, number> = {};
    for (const unit of this.world.unitsOf(team)) units[unit.def.id] = (units[unit.def.id] ?? 0) + 1;
    for (const structure of this.world.structuresOf(team)) {
      structures[structure.def.id] = (structures[structure.def.id] ?? 0) + 1;
    }
    const hq = this.world.structuresOf(team).find((structure) =>
      structure.asBuilding()?.isHeadquarters,
    );
    const ledger = this.world.economy.ledger(team);
    return {
      team,
      coins: Math.floor(ledger.coins),
      income: Number(ledger.income.toFixed(2)),
      baseIntegrity: hq?.healthFraction ?? 0,
      techTier: this.world.techTier(team),
      units,
      structures,
    };
  }

  applyDoctrineDelta(delta: DoctrineDelta): void {
    if (delta.compositionWeights) {
      for (const entry of this.profile.composition) {
        const next = delta.compositionWeights[entry.id];
        if (next !== undefined) entry.weight = clamp(next, 0, 2);
      }
      const total = this.profile.composition.reduce((sum, entry) => sum + entry.weight, 0);
      if (total > 0) {
        for (const entry of this.profile.composition) entry.weight /= total;
      }
    }
    if (delta.attackThreshold !== undefined) {
      this.profile.attackThreshold = Math.round(clamp(delta.attackThreshold, 4, 48));
    }
    if (delta.priorityTargetClass) this.priorityTargetClass = delta.priorityTargetClass;
    if (delta.posture) this.doctrinePosture = delta.posture;

    if (delta.points) {
      this.doctrinePoints = delta.points;
      this.effects = doctrineEffects(delta.points);
      this.advisorRound++;
    }
    if (delta.rationale !== undefined) this.advisorRationale = delta.rationale;

    if (delta.stance) this.stance = delta.stance;
    if (delta.attackPattern) this.attackPattern = delta.attackPattern;
    if (delta.forwardBase !== undefined) {
      this.wantForwardBase = delta.forwardBase;
      if (!delta.forwardBase) { this.forwardSite = null; this.forwardEngineerId = 0; }
    }
    if (delta.contestOutposts !== undefined) this.contestOutposts = delta.contestOutposts;
    if (delta.operation !== undefined) this.operationName = delta.operation;
    // Applied on the officers' next selection rather than immediately, so a
    // play never interrupts operations that are mid-execution.
    if (delta.play !== undefined) this.forcedPlay = delta.play;
    if (delta.sectorOrder) this.executeSectorOrder(delta.sectorOrder);
  }

  /**
   * Keep a research project running at all times.
   *
   * Picking is weighted by this round's research allocation and by the
   * doctrine's own shopping list: a node that unlocks something the composition
   * actually wants beats one that unlocks a chassis this agent would never
   * build. Cheap nodes win ties, so the tree opens outward instead of stalling
   * on one expensive branch while the army fights with rifles.
   */
  private chooseResearch(): void {
    const research = this.world.research;
    if (research.current(this.team)) return;

    const options = research.available(this.team);
    if (options.length === 0) return;

    const wanted = new Set<string>();
    for (const entry of this.profile.composition) wanted.add(entry.id);
    for (const step of this.profile.buildOrder) wanted.add(step.id);
    for (const step of this.profile.defenses) wanted.add(step.id);

    let best = options[0];
    let bestScore = -Infinity;
    for (const node of options) {
      const useful = node.unlocks.filter((id) => wanted.has(id)).length;
      // Cheap and immediately useful first; depth is a mild tiebreak so the
      // agent still climbs rather than sitting on the opening rank forever.
      const score = useful * 3 + node.depth * 0.6 - node.cost / 90
        + this.effects.tierPreference * node.depth * 1.4
        + this.rng.range(-0.4, 0.4);
      if (score > bestScore) { bestScore = score; best = node; }
    }
    research.setProject(this.team, best.id);
  }

  /**
   * Walk an engineer out and open a base away from home.
   *
   * Construction used to be legal only inside the radius of something already
   * owned, so a base could grow but never move. With engineers acting as mobile
   * construction sites, "build a reserve base somewhere they are not" becomes
   * an order that can actually be carried out — and the counter is to kill the
   * engineer before it arrives.
   */
  private manageForwardBase(): void {
    const world = this.world;

    /*
     * Fortifying ground you have taken is not a special order, it is the job.
     *
     * This used to run only when the advisor explicitly asked for a forward
     * base, so a squad could hold a capture point for minutes with nothing
     * built on it. Any position we hold and have not yet fortified now pulls an
     * engineer of its own accord; the advisor's flag only adds urgency.
     */
    const unfortified = this.unfortifiedHolding();
    if (!this.wantForwardBase && !unfortified) { this.forwardSite = null; return; }
    if (this.stance === 'defend' && !unfortified) { this.forwardSite = null; return; }

    if (!this.forwardSite) this.forwardSite = unfortified ?? this.pickForwardSite();
    const site = this.forwardSite;
    if (!site) return;

    // Is the assigned engineer still alive and on its way?
    const assigned = world.unitsOf(this.team).find((u) => u.id === this.forwardEngineerId);
    if (assigned && assigned.alive) {
      if (!assigned.hasMoveGoal && dist2(assigned.gx, assigned.gy, site.gx, site.gy) > 36) {
        assigned.orderMove(site.gx, site.gy, world, 2);
      }
      return;
    }

    // Send the engineer furthest from the front, so the escort keeps its own.
    let chosen: Unit | null = null;
    let bestDistance = -Infinity;
    for (const unit of world.unitsOf(this.team)) {
      if (unit.def.id !== 'engineer' && unit.def.id !== 'engineerVehicle') continue;
      const d = dist2(unit.gx, unit.gy, this.attackX, this.attackY);
      if (d > bestDistance) { bestDistance = d; chosen = unit; }
    }
    if (!chosen) {
      // None to spare — buy one; the doctrine keeps at least a few.
      world.production.queueUnit(this.team, 'engineer');
      return;
    }
    this.forwardEngineerId = chosen.id;
    this.roles.set(chosen.id, Role.Defend);
    chosen.orderMove(site.gx, site.gy, world, 2);
  }

  /**
   * A position we hold with nothing built on it yet.
   *
   * "Held" means the flag is ours; "fortified" means at least one structure of
   * ours stands within reach of it. The gap between those two is exactly the
   * thing that looked wrong: a capture point with two riflemen on it and no
   * walls, no turrets, nothing to make taking it back expensive.
   */
  private unfortifiedHolding(): { gx: number; gy: number } | null {
    const world = this.world;

    const fortified = (gx: number, gy: number, radius: number): boolean =>
      world.structuresOf(this.team).some((s) =>
        s.alive && dist2(s.centreX, s.centreY, gx, gy) < radius * radius);

    /*
     * Any ground an operation is actually standing on outranks the rest.
     *
     * The officers open HOLD and SCREEN operations wherever the plan needs
     * ground owned — a crossing, a flank, the road home — and those positions
     * are worth entrenching precisely because troops are already there to
     * cover the engineer while it works. Fortifying ground nobody is holding
     * is how engineers get killed on the walk.
     */
    for (const op of this.officers.live) {
      if (!op.isStatic || op.members.size < 2) continue;
      if (fortified(op.gx, op.gy, 12)) continue;
      return { gx: Math.round(op.gx), gy: Math.round(op.gy) };
    }

    /*
     * The crossing comes first, ahead of any capture point.
     *
     * It is the one piece of ground every ground attack in the match has to
     * pass through, so guns there are worth more than guns anywhere else — and
     * checking outposts first meant the engineer was always busy elsewhere and
     * the bridge stayed bare all game.
     */
    const crossing = this.preferredChokepoint();
    if (crossing && !fortified(crossing.gx, crossing.gy, 12)) {
      return { gx: crossing.gx, gy: crossing.gy };
    }

    for (const point of world.outposts) {
      if (point.owner !== this.team) continue;
      if (fortified(point.centreX, point.centreY, 11)) continue;
      return { gx: Math.round(point.centreX), gy: Math.round(point.centreY) };
    }
    return null;
  }

  /** Somewhere worth holding: a contested outpost first, else the rally line. */
  private pickForwardSite(): { gx: number; gy: number } | null {
    const world = this.world;
    let best: { gx: number; gy: number } | null = null;
    let bestScore = -Infinity;

    for (const point of world.outposts) {
      if (point.owner === world.enemyTeam(this.team)) continue;
      const home = world.homePosition(this.team);
      const distance = Math.sqrt(dist2(point.centreX, point.centreY, home.gx, home.gy)) + 1;
      // Prefer points we already hold, and closer ones over heroic ones.
      const worth = point.owner === this.team ? 2.4 : 1.6;
      const score = worth * 40 / distance;
      if (score > bestScore) {
        bestScore = score;
        best = { gx: Math.round(point.centreX) + 5, gy: Math.round(point.centreY) + 5 };
      }
    }
    if (best) return best;

    const rally = world.rallyPoint(this.team);
    return { gx: rally.gx, gy: rally.gy };
  }

  // --- Base building --------------------------------------------------------

  /**
   * Build the next structure, letting this round's points reorder the queue.
   *
   * The profile's build order is still the backbone, but economy and research
   * points let their structures jump it — that is how those two categories
   * become visible on screen at all. A commander who put six points into
   * economy lays down rigs ahead of schedule and past the profile's own cap;
   * one who put six into research reaches its tech buildings far sooner.
   */
  private buildStructures(): void {
    const world = this.world;
    const economy = world.economy;

    /*
     * Construction is normally a peacetime activity — a half-finished research
     * station does not stop a wave already inside the wire, and the coins it
     * ties up are the coins the defence needs this second.
     *
     * But refusing to build *anything* under attack is how an agent gets
     * trapped: pinned, so it cannot build; unable to build, so it cannot add
     * the production that would break the pin; army shrinking all the while.
     * Measured live: 21,184 coins, 74 structures, one barracks and an army of
     * three. So this only defers when money is genuinely scarce.
     */
    if (this.underAttack > 0 && this.surplusAllowance() === 0) {
      this.setSaving(0);
      return;
    }

    /*
     * A producer the doctrine needs but the build order never mentions.
     *
     * Build orders are hand-written and the tech tree is not: a side can
     * research rotary wing, want attack helicopters in its composition, and
     * still never build a helipad because no line of its build order lists one.
     * Observed live: both sides with zero air pads, one of them holding the
     * research for helicopters and asking for them every production tick.
     */
    const orphan = this.missingProducer();
    if (orphan) {
      const site = this.pickBuildSite(orphan);
      if (site && economy.coins(this.team) - this.effectiveReserve() >= orphan.cost) {
        world.production.placeStructure(this.team, orphan.id, site.gx, site.gy);
        this.setSaving(0);
        return;
      }
      // Bank for it rather than proceeding down an order that cannot fix this.
      this.setSaving(orphan.cost);
    }

    const candidates: { def: BuildingDef; priority: number; index: number }[] = [];

    for (let index = 0; index < this.profile.buildOrder.length; index++) {
      const step = this.profile.buildOrder[index];
      if (world.countOf(this.team, step.id) >= this.stepCap(step.id, step.max)) continue;
      if (step.after && world.countOf(this.team, step.after.id) < step.after.count) continue;

      const def = defOf(step.id);
      if (!isBuilding(def)) continue;
      if (!world.research.isUnlocked(this.team, def.id)) continue;

      candidates.push({ def, priority: this.stepPriority(step.id), index });
    }

    if (candidates.length === 0) { this.setSaving(0); return; }

    // Order is the backbone; priority only promotes. Ties keep the profile's
    // own sequence, so a flat allocation behaves exactly as it did before.
    candidates.sort((a, b) => b.priority - a.priority || a.index - b.index);

    const budget = economy.coins(this.team) - this.effectiveReserve();
    if (budget < candidates[0].def.cost) {
      // Save up rather than skipping ahead down the order.
      this.setSaving(candidates[0].def.cost);
      return;
    }

    // A site can be unavailable — walled in, or no level ground left — so fall
    // through to the next candidate rather than stalling construction entirely.
    for (const candidate of candidates) {
      if (candidate.def.cost > budget) continue;
      const site = this.pickBuildSite(candidate.def);
      if (!site) continue;

      world.production.placeStructure(this.team, candidate.def.id, site.gx, site.gy);
      this.setSaving(0); // One structure per think tick keeps spending legible.
      return;
    }
    this.setSaving(0);
  }

  /**
   * The building that would unblock a unit this doctrine wants and cannot make.
   *
   * Only considers units already researched and already desired, so it never
   * builds speculatively — if the composition asks for gunships and gunships
   * are unlocked, something has to be able to produce one.
   */
  private missingProducer(): BuildingDef | null {
    const world = this.world;

    for (const entry of this.profile.composition) {
      if (!world.research.isUnlocked(this.team, entry.id)) continue;
      if (this.fielded(entry.id) >= entry.cap * this.capScale) continue;

      // Any one of them will do, so only report a gap when none is standing.
      const producers = producersOf(entry.id);
      if (producers.length === 0) continue;
      if (world.structuresOf(this.team).some(
        (s) => s.alive && producers.includes(s.def.id),
      )) continue;

      for (const producerId of producers) {
        if (!world.research.isUnlocked(this.team, producerId)) continue;
        const def = defOf(producerId);
        if (isBuilding(def)) return def;
      }
    }
    return null;
  }

  /** Begin, update or clear the building fund, remembering when it started. */
  private setSaving(cost: number): void {
    if (cost !== this.savingFor) {
      this.savingSince = this.clock;
      this.savingFor = cost;
    }
  }

  /**
   * How much of the building fund is protected from other spending.
   *
   * A fixed fraction below one is a trap: units drain the balance down to
   * `reserve + savingFor * hold` while the structure needs the full
   * `reserve + savingFor`, so the gap never closes while anything cheap is
   * still worth buying. Dropping the hold to a fifth for an understrength army
   * made it worse, because an army is understrength exactly when it is missing
   * the factory it is saving for. Measured before this: a side that earned
   * 103,000 coins in twenty minutes and never bought a 900-coin research
   * station. Protection now ramps to full the longer a purchase stays out of
   * reach, so saving always terminates.
   */
  private savingHold(base: number): number {
    if (this.savingFor <= 0) return base;
    return Math.min(1, base + (this.clock - this.savingSince) / SAVING_ESCALATION);
  }

  /** Economy points raise the ceiling on income structures specifically. */
  private stepCap(id: string, profileMax: number): number {
    if (ECONOMY_BUILDINGS.has(id)) {
      return profileMax + this.effects.extraEconomyBuildings + this.surplusAllowance();
    }
    // A surplus buys more places to spend it, production first.
    if (PRODUCTION_BUILDINGS.has(id)) return profileMax + this.surplusAllowance();
    return profileMax;
  }

  /**
   * Extra copies of production and income buildings a cash surplus unlocks.
   *
   * With a large bank and every queue full the constraint stops being money and
   * becomes somewhere to spend it. Measured live: one side sat on 14,457 coins
   * with ten units queued across five producers while its army withered to 17
   * against a target of 106 — it physically could not turn income into troops.
   * Its opponent had twelve producers and never banked more than a few hundred.
   */
  private surplusAllowance(): number {
    const economy = this.world.economy;
    const coins = economy.coins(this.team);
    const income = economy.ledger(this.team).income;
    if (coins < Math.max(2200, income * 14)) return 0;
    return coins > Math.max(6000, income * 40) ? 4 : 2;
  }

  /** How far up the build order this round's points push a structure. */
  private stepPriority(id: string): number {
    // Production capacity outranks everything when the army is far below what
    // the economy could sustain: coins that cannot become troops are useless.
    if (PRODUCTION_BUILDINGS.has(id) && this.productionStarved()) return 3;
    if (ECONOMY_BUILDINGS.has(id)) return this.effects.economyBuildBias;
    if (RESEARCH_BUILDINGS.has(id)) return this.effects.researchBuildBias;
    return 0;
  }

  /**
   * Too few places to spend money for the army this economy should support.
   * One barracks cannot field a hundred-unit target however rich the owner is.
   */
  private productionStarved(): boolean {
    let producers = 0;
    for (const s of this.world.structuresOf(this.team)) {
      if (s.isOperational && (s.asBuilding()?.produces?.length ?? 0) > 0) producers++;
    }
    const wanted = Math.ceil(this.targetArmySize() / 14);
    return producers < wanted;
  }

  /**
   * Economy buildings hug the base; production buildings sit slightly toward
   * the enemy so freshly built units start closer to the front.
   */
  private pickBuildSite(def: BuildingDef): { gx: number; gy: number } | null {
    const world = this.world;
    const home = world.homePosition(this.team);
    const enemyHome = world.homePosition(world.enemyTeam(this.team));

    const dx = enemyHome.gx - home.gx;
    const dy = enemyHome.gy - home.gy;
    const len = Math.hypot(dx, dy) || 1;

    const forward = def.produces && def.produces.length > 0 ? 5 : 0;
    const jitter = 3;

    const ox = home.gx + (dx / len) * forward + this.rng.range(-jitter, jitter);
    const oy = home.gy + (dy / len) * forward + this.rng.range(-jitter, jitter);

    return world.production.findBuildSite(this.team, def, ox, oy, 20);
  }

  /** Static defences go on the approach the enemy actually uses. */
  private buildDefenses(): void {
    const world = this.world;
    const economy = world.economy;

    // Defences come out of the same discretionary pot as units, and yield to
    // the army when the agent is below strength.
    const army = world.unitCount(this.team);
    const hold = this.savingHold(army < this.targetArmySize() * 0.55 ? 0.9 : 0.75);
    const spendable = economy.coins(this.team) - this.effectiveReserve()
      - this.savingFor * hold - this.savingForUnit;
    if (spendable <= 0) return;

    if (this.defenseCount() >= this.defenseCap()) return;

    const defenseBias = this.underAttack > 0 ? 1.6 : 1;
    if (this.rng.next() > 0.35 * defenseBias) return;

    /*
     * Anchor the emplacement somewhere worth holding, not always the home base.
     *
     * Ringing only the headquarters is why both sides ended up as two dense
     * blobs with empty ground between them: nothing was ever fortified at a
     * crossing or beside a capture point, so there was nothing to fight over
     * on the way in. Held outposts become real positions this way.
     */
    /*
     * Where this emplacement goes. Three candidates, in order of how much the
     * ground is worth: the decisive crossing, a capture point we hold, or home.
     *
     * The crossing matters most and was previously invisible to the agents. On
     * a map whose only bridge is in the middle, both armies walked over it and
     * neither ever fortified it, so the single most contested piece of terrain
     * on the board was reliably its emptiest.
     */
    const held = world.outposts.filter((point) => point.owner === this.team);
    const roll = this.rng.next();

    let anchor: { gx: number; gy: number } | null = null;

    // A position the officers are holding in strength is the best place for a
    // gun: troops are already there to cover the build, and the operation
    // exists because that ground was judged worth owning.
    const holding = this.officers.live.filter((op) => op.isStatic && op.members.size >= 2);
    if (holding.length > 0 && roll < OPERATION_DEFENCE_CHANCE) {
      const op = holding[this.rng.int(0, holding.length - 1)];
      anchor = { gx: Math.round(op.gx), gy: Math.round(op.gy) };
    }

    const crossing = this.preferredChokepoint();
    if (!anchor && crossing && roll < OPERATION_DEFENCE_CHANCE + CHOKEPOINT_DEFENCE_CHANCE) {
      anchor = { gx: crossing.gx, gy: crossing.gy };
    } else if (!anchor && held.length > 0
      && roll < OPERATION_DEFENCE_CHANCE + CHOKEPOINT_DEFENCE_CHANCE + FORWARD_DEFENCE_CHANCE) {
      const point = held[this.rng.int(0, held.length - 1)];
      anchor = { gx: Math.round(point.centreX), gy: Math.round(point.centreY) };
    }

    const home = anchor ?? world.homePosition(this.team);
    const enemyHome = world.homePosition(world.enemyTeam(this.team));
    const dx = enemyHome.gx - home.gx;
    const dy = enemyHome.gy - home.gy;

    /*
     * Rank the emplacements rather than building the first eligible one.
     *
     * Walking the list in order meant the first entries — machine gun turrets,
     * then walls — swallowed the whole defence budget and the defence cap with
     * it. Mortar pits, artillery cannons, railgun turrets and laser defences
     * sat at the bottom of every profile and were never built once in a full
     * match. Their absence from the broadcast was never a camera problem.
     */
    const candidates: { def: BuildingDef | DefenseDef; weight: number }[] = [];

    for (const step of this.profile.defenses) {
      const have = world.countOf(this.team, step.id);
      if (have >= step.max) continue;

      const def = defOf(step.id);
      if (!isDefense(def) && !isBuilding(def)) continue;
      if (!world.research.isUnlocked(this.team, def.id)) continue;
      if (def.cost > spendable) continue;

      // Even coverage across the profile's types, weighted toward the ones
      // that actually shoot — walls and wire are filler, not a defence plan.
      const shortfall = (step.max - have) / Math.max(1, step.max);
      const armed = def.weapon ? 1.7 : 0.55;
      /*
       * A defence line should answer the army it is facing.
       *
       * Unit production already counters what the enemy fields, but the
       * emplacements ignored it entirely and worked down a fixed profile list —
       * so a side being bombed kept laying anti-tank mines while its one SAM
       * site sat further down the order. The same bias that picks units now
       * picks turrets.
       */
      const counter = this.counterCompositionBias(def.id);
      candidates.push({
        def: def as BuildingDef | DefenseDef, weight: shortfall * armed * counter,
      });
    }
    if (candidates.length === 0) return;
    candidates.sort((a, b) => b.weight - a.weight);

    /*
     * Build the line forward if we are holding one, and the base ring if not.
     *
     * A defence budget spent entirely in a ring around home concedes the whole
     * map and then fights the war in the last twenty tiles of it. The point of
     * a held crossing — or, on open ground, a line the side builds for itself —
     * is that it turns an approach into a killing ground the enemy has to
     * solve, and gives its owner somewhere safe to gather behind.
     */
    const frontier = this.frontierSite();

    /*
     * A post that wants barrier gets barrier, not whatever the ranked list
     * happened to favour.
     *
     * The candidate ranking exists to stop machine-gun turrets eating the whole
     * defence budget, and it does that job — but it also meant the *shape* of a
     * line was decided by which turret was most wanted rather than by the line.
     * Walls and gates are structural: where the plan says wall, build wall.
     */
    if (frontier && frontier.post !== 'gun') {
      const wanted = frontier.post === 'gate' ? 'gate' : 'wall';
      const def = defOf(wanted);
      if ((isBuilding(def) || isDefense(def)) && def.cost <= spendable
        && world.research.isUnlocked(this.team, def.id)) {
        const site = world.production.findBuildSite(
          this.team, def, frontier.gx, frontier.gy, 2,
        );
        /*
         * Never wall the map shut.
         *
         * A gate every six tiles keeps a line across open ground permeable, but
         * a map whose only route is a narrow ford can be sealed between two of
         * them — and a board neither army can cross is not a defended position,
         * it is the end of the match without a result. A segment that would sever
         * the route is refused, and the post becomes a gate instead: still a
         * fortification, still slows an attacker down, still passable.
         */
        if (site && world.wouldSeverRoute(site.gx, site.gy, def.fw, def.fh)) {
          const gate = defOf('gate');
          if (isBuilding(gate) && gate.cost <= spendable) {
            world.production.placeStructure(this.team, gate.id, site.gx, site.gy);
          }
          return;
        }
        if (site) {
          world.production.placeStructure(this.team, def.id, site.gx, site.gy);
          return;
        }
      }
    }

    for (const candidate of candidates) {
      let ox: number;
      let oy: number;

      if (frontier) {
        ox = frontier.gx;
        oy = frontier.gy;
      } else {
        // Ring the base on the enemy-facing arc.
        const spreadAngle = this.rng.range(-0.9, 0.9);
        const baseAngle = Math.atan2(dy, dx) + spreadAngle;
        const radius = this.rng.range(7, 12);
        ox = home.gx + Math.cos(baseAngle) * radius;
        oy = home.gy + Math.sin(baseAngle) * radius;
      }

      const site = world.production.findBuildSite(this.team, candidate.def, ox, oy, 10);
      if (!site) continue;

      world.production.placeStructure(this.team, candidate.def.id, site.gx, site.gy);
      return;
    }
  }

  /**
   * A spot on the line we are holding that still wants building on.
   *
   * Only ground an operation is actually standing on counts. Fortifying a
   * crossing nobody holds just donates walls and guns to whoever takes it, so
   * the officers have to own the position before the engineers commit to it.
   * Sites are offered from the centre of the line outward, so a partly built
   * line always covers the middle of the approach rather than one arbitrary
   * end that the enemy can simply walk around.
   */
  private frontierSite(): LineSite | null {
    const world = this.world;
    const grounds = world.holdingGrounds(this.team);
    if (grounds.length === 0) return null;

    /*
     * A line is a strongpoint, not a siege wall.
     *
     * Left unbounded this consumed every defence coin for the rest of the
     * match, and a front that keeps thickening forever stops being ground to
     * fight over and becomes ground nobody can take: measured across eight
     * matches, decisive results fell from seven to five and the median length
     * doubled from fourteen minutes to twenty-nine. Enough guns to make the
     * approach expensive, then the money goes back to the army.
     */
    if (world.escalation >= FRONTIER_STOP_ESCALATION) return null;

    /*
     * One border, not three.
     *
     * This walked every holding ground it held and offered a site from any of
     * them, so a side holding three crossings built three lines at once — thirty
     * to thirty-six segments of concrete in total, which starved the army badly
     * enough that decisive results fell from three matches in eight to one. A
     * nation builds one frontier and mans it. The best-scoring ground it
     * actually holds gets the works; the others get troops.
     */
    const held = grounds.filter((ground) => this.officers.live.some((op) =>
      op.isStatic && op.members.size > 0
      && dist2(op.gx, op.gy, ground.gx, ground.gy) < FRONTIER_HOLD_RADIUS ** 2));

    /*
     * The best line it holds right now, re-chosen each pass.
     *
     * Pinning one ground for the whole match was tried on the reasoning that a
     * drifting choice part-builds several lines. It measured worse — no decisive
     * result in eight matches against two for re-choosing — because a side that
     * commits to a line it has stopped holding keeps spending on ground the enemy
     * already owns. Re-choosing wastes some concrete; committing wastes the match.
     */
    const chosen = held.sort((a, b) => b.score - a.score)[0];

    for (const ground of chosen ? [chosen] : []) {

      /*
       * Barrier and guns are budgeted separately.
       *
       * One cap over "structures near the line" was spent almost entirely on
       * turrets, which are what the ranked candidate list reaches for first —
       * so the line was seven guns and no wall. But the two are different
       * purchases: a wall segment costs 45 and does nothing but stand in the
       * way, while a turret costs several times that and is the thing that
       * makes an approach unaffordable. Capping them together means a side can
       * either afford a barrier or afford to cover it, never both.
       */
      const near = world.structuresOf(this.team).filter((s) => s.alive
        && dist2(s.centreX, s.centreY, ground.gx, ground.gy) < FRONTIER_HOLD_RADIUS ** 2);
      const guns = near.filter((s) => s.def.weapon).length;
      const barrier = near.length - guns;

      for (const site of lineSites(ground)) {
        // Leave the tile alone once something of ours already stands there.
        // One tile, not three: a continuous wall needs neighbouring segments.
        const occupied = world.structuresOf(this.team).some(
          (s) => s.alive && dist2(s.centreX, s.centreY, site.gx, site.gy) < 1.6 ** 2,
        );
        if (occupied) continue;

        if (site.post === 'gun') {
          if (guns < FRONTIER_MAX_GUNS) return site;
          continue;
        }
        if (barrier < FRONTIER_MAX_BARRIER) return site;
      }
    }
    return null;
  }

  // --- Unit production ------------------------------------------------------

  /**
   * Queue whichever unit is furthest below its target share of the army. This
   * self-corrects: losing all the tanks makes tanks the top priority next tick.
   */
  /**
   * How large an army this agent is currently trying to field. Scaling it off
   * income rather than off the current army size matters: pegging it to what
   * you already have makes the target self-satisfying, and the agent never
   * expands past its opening force.
   *
   * The ceiling has to sit *above* what fortification can absorb. When the army
   * capped at 64 while a defender could hold 88 structures, every coin of a
   * late-game surplus went into turrets that the attacker's capped force could
   * never break — neither side could win, and matches ran indefinitely with two
   * intact factions. Offence gets the surplus now, so a material advantage
   * eventually decides the match.
   */
  /**
   * How many of each unit type a theatre lets a doctrine field, against the
   * small-map caps the profiles are written for.
   *
   * The profile caps add up to about 140 units, which is a whole army on a
   * 96-tile map and a single front on a 448-tile one — and the sum was the
   * real ceiling, whatever the economy could pay for.
   */
  private get capScale(): number { return this.world.isTheatre ? 3.6 : 1; }

  private targetArmySize(): number {
    const income = this.world.economy.ledger(this.team).income;
    const base = 10 + income * 0.7;
    return clamp(Math.round(base * this.effects.armySizeScale), 10, this.world.isTheatre ? 520 : 140);
  }

  /**
   * The agent can no longer afford to bank anything.
   *
   * Every spending rule in this class is a peacetime rule: hold a cash reserve,
   * save for the next building, wait for the unit the doctrine really wants.
   * Applied during a rout they compound into paralysis. Measured live: a
   * commander with 1,174 coins and 135/s income had 211 spendable, two idle
   * barracks, and an army of two units while its base was being overrun — it
   * was hoarding 833 in reserve and banking for a 980-coin tank it would never
   * live to build.
   */
  private inEmergency(): boolean {
    if (this.underAttack > 0) return true;
    // Opening armies are legitimately tiny; this is about collapse, not birth.
    if (this.world.structureCount(this.team) < 6) return false;
    return this.world.unitCount(this.team) < this.targetArmySize() * 0.25;
  }

  /** Coins held back from the army, scaled by this round's economy points. */
  private effectiveReserve(): number {
    // Nothing is worth banking while the base is being taken.
    if (this.inEmergency()) return 0;
    // Nor once the war has gone total — a war chest is worth nothing to the
    // side that loses, and holding one is how a match reaches half an hour.
    const escalated = 1 - 0.9 * this.world.escalation;
    return this.profile.reserve * this.effects.reserveScale * escalated;
  }

  /**
   * Armed emplacements currently standing.
   *
   * Walls, wire and mines are excluded on purpose. The cap exists to stop
   * fortification absorbing unlimited income and making a base unbeatable, and
   * only things that shoot do that — counting a 22-wall perimeter against it
   * simply starved the agent of turrets. Walls are bounded by their own profile
   * max, and can no longer seal a base now that placement checks connectivity.
   */
  private defenseCount(): number {
    let n = 0;
    for (const s of this.world.structuresOf(this.team)) {
      if (s.asDefense() && s.def.weapon) n++;
    }
    return n;
  }

  /**
   * Ceiling on static defence. Fortification must not be able to absorb an
   * unlimited income: a defender that can keep buying turrets forever cannot be
   * beaten by any army, which is the other half of why matches never ended.
   */
  private defenseCap(): number {
    return Math.round(
      this.targetArmySize() * this.effectiveDefenseRatio() * 0.8 * this.effects.defenceCapScale,
    );
  }

  private produceUnits(): void {
    const world = this.world;
    const economy = world.economy;
    const army = world.unitCount(this.team);
    const target = this.targetArmySize();

    // How much of the construction fund to protect. An agent well below its
    // army target buys units first and expands later; one at strength banks
    // for the next building. Under attack it protects nothing — a building
    // fund is worthless if the base falls before the building is finished.
    const emergency = this.inEmergency();
    const hold = emergency ? 0 : this.savingHold(army < target * 0.55 ? 0.2 : 0.75);
    const spendable = economy.coins(this.team) - this.effectiveReserve() - this.savingFor * hold;
    if (spendable <= 0) return;

    // Maintain one reconnaissance unit even when it is not a doctrine staple.
    // A bounded one-unit exception avoids changing the rest of composition.
    const scoutDef = defOf('scout');
    if (this.fielded('scout') < 1 && spendable >= scoutDef.cost
      && world.production.queueUnit(this.team, 'scout').ok) return;

    /*
     * Rank by how much of the doctrine's *whole intended force* is missing,
     * not by how short one type is of its own quota.
     *
     * Ranking on bare deficit made every type that had never been built tie at
     * exactly 1.0, and `deficit <= best` handed the tie to whichever came first
     * in the composition list. That is always the cheap infantry, so BRAVO
     * queued snipers in perpetuity while its heavy tanks, artillery trucks,
     * bombers, interceptors, gunships, walkers and cruise missiles — 45% of its
     * doctrine by weight — never entered a single match.
     */
    const demand = this.officers.demand();
    const candidates: { id: string; cost: number; shortfall: number }[] = [];

    for (const entry of this.profile.composition) {
      const have = this.fielded(entry.id);
      if (have >= entry.cap * this.capScale) continue;

      const def = defOf(entry.id);
      if (!world.research.isUnlocked(this.team, def.id)) continue;

      const want = Math.max(1, entry.weight * target);
      // Research points bias the whole force upward: a tech-heavy round reaches
      // for the tier-2 and tier-3 chassis it has unlocked instead of topping up
      // riflemen, which is the only way that allocation shows on screen.
      /*
       * Once the war is total, build the heaviest thing that has been unlocked.
       *
       * Normally the tier preference is bought with research points, so a side
       * that spent its allocation elsewhere keeps topping up riflemen. That is
       * the right economy for the first twenty minutes and the wrong one for the
       * last: a general told to end the war should be spending on heavy tanks,
       * bombers and heavy infantry it has already researched, not on the cheapest
       * body that fills a slot.
       */
      const tierWeight = world.totalWar
        ? Math.max(this.effects.tierPreference, TOTAL_WAR_TIER_PREFERENCE)
        : this.effects.tierPreference;
      const tierBonus = 1 + tierWeight * 0.55 * Math.max(0, def.tier - 1);
      /*
       * Demand pull: an operation short of artillery makes artillery the thing
       * worth building. This is what finally puts the back half of the roster
       * on the field — mortars, walkers and missiles get built because
       * something concrete is asking for them, not because a fixed composition
       * list happened to mention them.
       */
      const wanted = demand.get(this.roleForId(entry.id)) ?? 0;
      const demandBonus = 1 + Math.min(2.5, wanted * 0.45);
      const shortfall = ((want - have) / want) * entry.weight
        * this.counterCompositionBias(entry.id) * tierBonus * demandBonus;
      if (shortfall <= 0) continue;

      // Affordability is deliberately not part of the ranking — see below.
      candidates.push({ id: entry.id, cost: def.cost, shortfall });
    }
    if (candidates.length === 0) return;
    candidates.sort((a, b) => b.shortfall - a.shortfall);

    /*
     * If the top pick is out of reach, bank for it rather than falling straight
     * through to the cheapest thing affordable this instant. Cheap infantry is
     * always affordable, so affordability-first spending meant the balance
     * never rose far enough to buy anything else: an agent sitting on a vehicle
     * factory, tech lab, airfield and 2,300 coins fielded 48 riflemen.
     */
    if (candidates[0].cost > spendable && !emergency) {
      this.savingForUnit = candidates[0].cost;
      // Unless the army is genuinely thin — then bodies now beat armour later.
      if (army >= target * 0.4) return;
    } else {
      // In an emergency the reservation is dropped outright, so defences and
      // the fallback below can reach the whole balance immediately.
      this.savingForUnit = 0;
    }

    // Producers have a bounded queue, so the best pick may have nowhere to go.
    // Try the next candidate rather than building nothing at all this tick.
    for (const candidate of candidates) {
      if (candidate.cost > spendable) continue;
      if (world.production.queueUnit(this.team, candidate.id).ok) return;
    }
  }

  /**
   * Units of a type both alive and already paid for in a queue.
   *
   * Counting only what had spawned made the agent re-order the same type every
   * think tick while a dozen were still in the pipe — scouts reached 14 against
   * a cap of 6, and the flood of cheap units crowded out everything else.
   */
  private fielded(defId: string): number {
    return this.world.countOf(this.team, defId) + this.world.queuedCount(this.team, defId);
  }

  /** Bounded local counter-pressure; doctrine remains the dominant signal. */
  /**
   * How dug in the enemy is, 0-1, on the same scale the playbook uses.
   *
   * Read by production so the answer to a wall is built before the play that
   * needs it is chosen — a doctrine that calls for bombers is worthless to a side
   * that has none.
   */
  private enemyFortification(): number {
    const world = this.world;
    const enemy = world.enemyTeam(this.team);
    const enemyHome = world.homePosition(enemy);
    let works = 0;
    for (const s of world.structuresOf(enemy)) {
      if (!s.alive) continue;
      const barrier = s.def.id === 'wall' || s.def.id === 'gate' || s.def.id === 'barbedWire';
      if (!s.def.weapon && !barrier) continue;
      if (dist2(s.centreX, s.centreY, enemyHome.gx, enemyHome.gy) <= FORWARD_WORKS ** 2) continue;
      works += s.def.weapon ? 2 : 1;
    }
    return Math.min(1, works / FORTIFIED_LINE_WEIGHT);
  }

  private counterCompositionBias(defId: string): number {
    const enemies = this.world.unitsOf(this.world.enemyTeam(this.team));
    if (enemies.length === 0) return 1;

    let heavy = 0;
    let air = 0;
    let infantry = 0;
    for (const enemy of enemies) {
      if (enemy.def.armor === ArmorClass.Heavy) heavy++;
      if (enemy.isAirborne) air++;
      if (enemy.def.kind === EntityKind.Infantry) infantry++;
    }
    this.noteCounterPosture(heavy, air, infantry, enemies.length);

    const def = defOf(defId);
    const weapons = [def.weapon, def.weapon2].filter((weapon) => weapon !== null && weapon !== undefined);
    if (weapons.length === 0) return 0.8;

    const total = enemies.length;
    let bias = 1;
    if (weapons.some((weapon) => weapon!.damageType === DamageType.AntiTank)) {
      bias += (heavy / total) * 1.5;
    }
    if (weapons.some((weapon) => (weapon!.targets & TargetMask.Air) !== 0)) {
      bias += (air / total) * 1.35;
    }
    if (weapons.some((weapon) => weapon!.damageType === DamageType.Bullet
      || weapon!.damageType === DamageType.Fire || (weapon!.splash ?? 0) >= 1.5)) {
      bias += (infantry / total) * 0.8;
    }

    /*
     * Answer entrenchment with something that flattens it.
     *
     * The bias only ever read the enemy's *army*, so a side facing a wall and a
     * gun line kept building the counter to the troops behind them and never the
     * thing that could remove the works. Anything that hits a structure hard
     * gains weight as their front thickens — bombers first, since they carry the
     * heaviest structure damage in the roster, and siege second.
     */
    const fortified = this.enemyFortification();
    if (fortified > 0) {
      const structureKiller = weapons.some((weapon) =>
        (weapon!.targets & TargetMask.Structure) !== 0
        && damageMultiplier(weapon!.damageType, ArmorClass.Structure) >= 0.8);
      if (structureKiller) {
        bias += fortified * (def.kind === EntityKind.Aircraft ? 1.6 : 0.7);
      }
    }

    return clamp(bias, 0.75, 2.9);
  }

  /**
   * Announce a change in what this side is building against.
   *
   * The counter-composition has always worked — armour draws anti-tank, air
   * draws SAMs — but it did all of it silently, so from the outside a side
   * suddenly fielding rocket teams looked arbitrary rather than like a reply to
   * the tanks that just appeared. Logged only on a change, so the feed carries
   * the decision rather than a running commentary on it.
   */
  private noteCounterPosture(
    heavy: number, air: number, infantry: number, total: number,
  ): void {
    if (total < 4) return;
    const posture = air / total >= 0.2 ? 'ANTI-AIR'
      : heavy / total >= 0.3 ? 'ANTI-ARMOUR'
      : infantry / total >= 0.6 ? 'ANTI-INFANTRY'
      : null;
    if (posture === null || posture === this.counterPosture) return;

    this.counterPosture = posture;
    this.world.operationLog.push({
      at: this.world.elapsed,
      team: this.team,
      opId: 0,
      name: `COUNTER ${posture}`,
      event: 'opened',
      detail: `${TEAMS[this.world.enemyTeam(this.team)].short} is fielding `
        + `${air} air, ${heavy} armour, ${infantry} infantry`,
    });
  }

  // --- Army management ------------------------------------------------------

  /** Note whether hostiles are inside our base perimeter. */
  /**
   * Find the most serious attack on ground this team owns, and remember where.
   *
   * The old check swept a 20-tile circle around the headquarters and set a
   * boolean. Two things were wrong with that. A sprawling base reaches well
   * past 20 tiles, so a wave eating an outlying barracks, airfield or rig line
   * never registered as an attack at all. And knowing only *that* you are under
   * attack, never *where*, meant the recall sent every defender to the
   * headquarters while the actual fighting happened somewhere else entirely.
   */
  private assessThreat(): void {
    const world = this.world;
    const enemy = world.enemyTeam(this.team);
    const home = world.homePosition(this.team);

    let worst = 0;
    let tx = home.gx;
    let ty = home.gy;

    for (const engagement of world.engagements.list) {
      const hostiles = engagement.counts[enemy];
      if (hostiles <= 0) continue;

      const stake = engagement.atRisk;
      const oursAtStake = stake !== null && stake.team === this.team;
      if (!oursAtStake && !this.nearOwnStructure(engagement.gx, engagement.gy)) continue;

      // Weight by what is at risk and how badly we are outnumbered there.
      const value = oursAtStake && stake ? structureValue(stake) : 0.5;
      const score = hostiles * 2 + value * 4 - engagement.counts[this.team];
      if (score > worst) { worst = score; tx = engagement.gx; ty = engagement.gy; }
    }

    if (worst > 0) {
      this.underAttack = 6;
      this.threatX = tx;
      this.threatY = ty;
      return;
    }

    // Fallback: hostiles loose in the base with no engagement registered yet.
    for (const unit of world.unitsOf(enemy)) {
      if (!this.nearOwnStructure(unit.gx, unit.gy, 10)) continue;
      this.underAttack = 6;
      this.threatX = unit.gx;
      this.threatY = unit.gy;
      return;
    }
  }

  /** Is this point inside our territory — near anything we own? */
  private nearOwnStructure(gx: number, gy: number, radius = 13): boolean {
    const r2 = radius * radius;
    for (const s of this.world.structuresOf(this.team)) {
      if (s.alive && dist2(gx, gy, s.centreX, s.centreY) < r2) return true;
    }
    return false;
  }

  private manageArmy(): void {
    const world = this.world;
    /*
     * Only units no operation has claimed.
     *
     * The officer corps owns assignment now. Left unfiltered, the old wave
     * machine and the operations would issue conflicting move orders to the
     * same rifleman every pass and it would vibrate on the spot between two
     * destinations — which is the failure this whole layer exists to end.
     */
    const army = world.unitsOf(this.team).filter(
      (unit) => !unit.selfDirected && this.officers.operationOf(unit.id) === null,
    );
    if (army.length === 0) return;

    this.assignRoles(army);
    this.withdrawWounded(army);
    this.sendCaptureDetachment(army);
    this.garrisonCrossing(army);
    this.dispatchIdlers();

    const attackers = army.filter((u) => this.roles.get(u.id) === Role.Attack);
    const threshold = this.waveThreshold();

    // Fall back to base defence while the base is being overrun.
    if (this.underAttack > 0 && attackers.length < threshold * 1.4) {
      this.endWave('recalled');
      this.recallToBase(army);
      return;
    }

    const members = attackers.filter((unit) => this.waveMembers.has(unit.id));
    const reserves = attackers.filter((unit) => !this.waveMembers.has(unit.id));

    switch (this.waveState) {
      case WaveState.Massing:
        this.stageAtRally(attackers);
        // A general who ordered 'defend' does not commit a wave, however many
        // troops accumulate. That is the point of the order.
        if (this.stance === 'defend') break;
        if (attackers.length >= threshold && this.waveTimer <= 0) {
          const hasScout = attackers.some((unit) => unit.def.id === 'scout');
          if (hasScout || (this.scoutWaitStartedAt >= 0
            && this.clock - this.scoutWaitStartedAt >= SCOUTING_TIMEOUT)) {
            this.scoutWaitStartedAt = -1;
            this.launchWave(attackers);
          } else if (this.scoutWaitStartedAt < 0) {
            this.scoutWaitStartedAt = this.clock;
          }
        }
        break;
      case WaveState.Scouting:
        this.sustainScouting(members);
        this.stageAtRally(reserves);
        break;
      case WaveState.Staging:
        this.sustainStaging(members);
        this.stageAtRally(reserves);
        break;
      case WaveState.Assaulting:
        this.sustainWave(members);
        this.stageAtRally(reserves);
        break;
    }

    this.holdDefenders(army);
  }

  /** Split the army between the defensive garrison and the strike force. */
  private assignRoles(army: readonly Unit[]): void {
    const wantDefenders = Math.round(army.length * this.effectiveDefenseRatio());
    let defenders = 0;

    for (const unit of army) {
      if (!this.roles.has(unit.id)) {
        // Slow, short-ranged and support units garrison; the rest go forward.
        const def = unit.def;
        const garrison = def.kind === EntityKind.Infantry && (def as { healRate?: number }).healRate !== undefined;
        this.roles.set(unit.id, garrison ? Role.Defend : Role.Attack);
      }
      if (this.roles.get(unit.id) === Role.Defend) defenders++;
    }

    // Rebalance toward the target garrison size.
    for (const unit of army) {
      if (defenders >= wantDefenders) break;
      if (this.roles.get(unit.id) === Role.Attack) {
        // A launched wave keeps its roster. Only explicit wound withdrawal may
        // pull a member out before the wave ends.
        if (this.waveMembers.has(unit.id)) continue;
        this.roles.set(unit.id, Role.Defend);
        defenders++;
      }
    }
    for (const unit of army) {
      if (defenders <= wantDefenders) break;
      // Don't send the wounded straight back out — they are at the base
      // healing, and that is the point of having pulled them out.
      if (unit.healthFraction <= WITHDRAW_AT) continue;
      if (this.roles.get(unit.id) === Role.Defend) {
        this.roles.set(unit.id, Role.Attack);
        defenders--;
      }
    }

    // Drop entries for units that died.
    if (this.roles.size > army.length * 2 + 32) {
      const live = new Set(army.map((u) => u.id));
      for (const id of [...this.roles.keys()]) if (!live.has(id)) this.roles.delete(id);
    }
  }

  /**
   * How many attackers the next wave needs before it commits.
   *
   * `waveGrowth` compounds every wave without limit, so after a dozen waves the
   * requirement outgrows any army the economy can actually sustain and the
   * agent stops attacking permanently. Both sides then sit at full strength in
   * `MASSING` forever, no unit ever reaches an enemy base, and neither
   * headquarters takes a single point of damage for the length of the match.
   *
   * Waves still escalate — they are just capped against the base threshold and
   * against what the doctrine's own garrison ratio leaves free to send.
   */
  private waveThreshold(): number {
    const base = this.profile.attackThreshold;
    const raw = base + this.waveNumber * this.profile.waveGrowth;
    const fieldable = this.targetArmySize() * (1 - this.effectiveDefenseRatio()) * 0.6;
    const capped = Math.max(base, Math.min(raw, base * 2, fieldable));
    // Attack points buy earlier, smaller waves; a low split makes the agent
    // wait for overwhelming force it may never assemble. Escalation does the
    // same thing on a timer, so a stalled war stops waiting to be perfect.
    const escalated = capped * (1 - 0.55 * this.world.escalation);
    return Math.max(3, Math.round(escalated * this.effects.waveThresholdScale));
  }

  private launchWave(attackers: readonly Unit[]): void {
    const target = this.pickAttackTarget(attackers);
    if (!target) return;

    this.waveMembers.clear();
    for (const unit of attackers) this.waveMembers.add(unit.id);
    this.waveLaunchSize = attackers.length;
    this.waveNumber++;
    this.waveTimer = this.profile.waveCooldown;
    this.attackX = target.gx;
    this.attackY = target.gy;
    this.targetName = target.name;
    this.attackTarget = target.structure;
    this.world.battleLog.emit({
      kind: 'wave-launched', at: this.world.elapsed,
      gx: target.gx, gy: target.gy,
      team: this.team, wave: this.waveNumber,
      members: attackers.length, target: target.name,
    });
    this.lastWaveDistance = Infinity;
    this.lastProgressAt = this.clock;
    this.lastObjectiveHp = target.structure?.hp ?? Infinity;
    this.lastFocusId = 0;
    this.lastFocusHp = Infinity;

    const home = this.world.homePosition(this.team);
    const dx = this.attackX - home.gx;
    const dy = this.attackY - home.gy;
    const length = Math.hypot(dx, dy) || 1;
    /*
     * How far off the direct axis the wave forms up, which is what turns the
     * advisor's `attackPattern` into something visible on the ground.
     *
     * `direct` walks down the axis as before. `flank` swings wide to one side.
     * `encircle` splits the wave into groups on opposite bearings — handled per
     * unit in `orderStagingSlot` — and stages at a wide radius so the arms have
     * room to separate. `feint` stages wide like a flank but commits early,
     * which reads as a push that changes its mind.
     */
    const flankSign = (this.waveNumber + this.team) % 2 === 0 ? -1 : 1;
    const patternWidth = this.attackPattern === 'direct' ? 0
      : this.attackPattern === 'flank' ? 14
      : this.attackPattern === 'encircle' ? 18
      : 11;
    const flank = flankSign * (patternWidth + (this.waveNumber % 3));
    const rawX = clamp(
      this.attackX - (dx / length) * STAGING_DISTANCE - (dy / length) * flank,
      1, this.world.map.size - 2,
    );
    const rawY = clamp(
      this.attackY - (dy / length) * STAGING_DISTANCE + (dx / length) * flank,
      1, this.world.map.size - 2,
    );
    const passable = this.world.nav.nearestPassable(
      Math.round(rawX), Math.round(rawY), MoveClass.Ground, 14,
    );
    this.stagingX = passable?.x ?? rawX;
    this.stagingY = passable?.y ?? rawY;
    this.stagingStartedAt = this.clock;
    const scout = attackers.find((unit) => unit.def.id === 'scout') ?? null;
    this.scoutId = scout?.id ?? 0;
    this.scoutingStartedAt = this.clock;
    this.waveState = scout ? WaveState.Scouting : WaveState.Staging;

    for (const unit of attackers) {
      if (unit.id === this.scoutId) this.orderScoutObservation(unit);
      else this.orderStagingSlot(unit);
    }
  }

  /** Reconnaissance is a commitment gate, with a hard timeout for dead/stuck scouts. */
  private sustainScouting(members: readonly Unit[]): void {
    if (members.length < this.waveThreshold() * 0.4) {
      this.world.reportWaveWipe(this.team, this.waveLaunchSize);
      this.endWave('wiped');
      return;
    }

    const scout = members.find((unit) => unit.id === this.scoutId) ?? null;
    const observed = !!scout && dist2(scout.gx, scout.gy, this.attackX, this.attackY)
      <= Math.max(4, scout.def.sight - 1) ** 2;
    const timedOut = this.clock - this.scoutingStartedAt >= SCOUTING_TIMEOUT;

    for (const unit of members) {
      if (unit.id === this.scoutId) {
        if (!observed && !unit.hasMoveGoal) this.orderScoutObservation(unit);
      } else {
        this.holdAtStaging(unit);
      }
    }

    if (!observed && !timedOut) return;
    this.waveState = WaveState.Staging;
    this.stagingStartedAt = this.clock;
    for (const unit of members) this.orderStagingSlot(unit);
  }

  /** Hold the launched roster until enough of it has reached the forward camp. */
  private sustainStaging(members: readonly Unit[]): void {
    if (members.length < this.waveThreshold() * 0.4) {
      this.world.reportWaveWipe(this.team, this.waveLaunchSize);
      this.endWave('wiped');
      return;
    }

    let ready = 0;
    for (const unit of members) {
      if (this.holdAtStaging(unit)) ready++;
    }

    /*
     * Readiness is measured against the units still alive, not the size the
     * wave launched at. Dividing by the launch size meant casualties made the
     * fraction unreachable, so a wave that lost a third of its strength on the
     * way could never report "gathered" and always sat out the full timeout.
     */
    const gathered = ready / Math.max(1, members.length) >= STAGING_READY_FRACTION;
    if (gathered || this.clock - this.stagingStartedAt >= STAGING_TIMEOUT) {
      this.waveState = WaveState.Assaulting;
      this.lastWaveDistance = Infinity;
      this.lastProgressAt = this.clock;
      this.issueAssaultOrders(members);
    }
  }

  /**
   * Keep a unit on its staging mark without disarming it.
   *
   * Both waiting phases used to call `stop()` and clear `target` on every pass
   * for anything already in position. That pinned the whole army motionless —
   * velocity zeroed, state forced to Idle — and, far worse, wiped its target
   * every tick, so a formed-up wave would stand in the open and decline to
   * shoot at enemies walking past it. Ending the *walk* once is all that was
   * ever wanted.
   *
   * @returns true when the unit is on station.
   */
  private holdAtStaging(unit: Unit): boolean {
    const close = dist2(unit.gx, unit.gy, this.stagingX, this.stagingY)
      <= STAGING_RADIUS * STAGING_RADIUS;

    if (!close) {
      if (!unit.hasMoveGoal) this.orderStagingSlot(unit);
      return false;
    }

    // Arrived: end the march once, then leave it to fight for itself.
    if (unit.hasMoveGoal) unit.stop();
    return true;
  }

  private orderStagingSlot(unit: Unit): void {
    const dx = this.attackX - this.stagingX;
    const dy = this.attackY - this.stagingY;
    const length = Math.hypot(dx, dy) || 1;
    const ux = dx / length;
    const uy = dy / length;
    const screening = unit.def.kind === EntityKind.Infantry
      && unit.def.id !== 'medic' && unit.def.id !== 'engineer' && !!unit.def.weapon;
    const forward = this.isSiege(unit) ? -2.5 : screening ? 2.5 : 0;
    let side = (((unit.id * 2654435761) >>> 18) % 13 - 6) * 0.6;

    // Encirclement: deal each unit into one of two arms and throw them wide to
    // opposite sides, so the wave arrives as a pincer rather than a column.
    if (this.attackPattern === 'encircle') {
      const arm = (unit.id & 1) === 0 ? -1 : 1;
      side += arm * ENCIRCLE_SPREAD;
    }

    const rawX = this.stagingX + ux * forward - uy * side;
    const rawY = this.stagingY + uy * forward + ux * side;
    const passable = this.world.nav.nearestPassable(
      Math.round(rawX), Math.round(rawY), unit.moveClass, 5,
    );
    unit.orderMove(passable?.x ?? rawX, passable?.y ?? rawY, this.world, 1);
  }

  private orderScoutObservation(scout: Unit): void {
    const home = this.world.homePosition(this.team);
    const dx = this.attackX - home.gx;
    const dy = this.attackY - home.gy;
    const length = Math.hypot(dx, dy) || 1;
    const radius = Math.max(4, scout.def.sight - 2);
    const rawX = clamp(this.attackX - (dx / length) * radius, 1, this.world.map.size - 2);
    const rawY = clamp(this.attackY - (dy / length) * radius, 1, this.world.map.size - 2);
    const passable = this.world.nav.nearestPassable(
      Math.round(rawX), Math.round(rawY), scout.moveClass, 8,
    );
    scout.orderMove(passable?.x ?? rawX, passable?.y ?? rawY, this.world, 2);
  }

  private issueAssaultOrders(members: readonly Unit[]): void {
    for (const unit of members) {
      if (this.isSiege(unit)) {
        this.holdSiegeAtStandoff(unit, members);
        continue;
      }
      const spread = 3.5;
      unit.orderMove(
        clamp(this.attackX + this.rng.range(-spread, spread), 1, this.world.map.size - 2),
        clamp(this.attackY + this.rng.range(-spread, spread), 1, this.world.map.size - 2),
        this.world, 1,
      );
    }
  }

  private sustainWave(attackers: readonly Unit[]): void {
    const world = this.world;

    // Wave is spent — regroup.
    const threshold = this.waveThreshold() * 0.4;
    if (attackers.length < threshold) {
      this.world.reportWaveWipe(this.team, this.waveLaunchSize);
      this.endWave('wiped');
      return;
    }

    // Re-aim if the objective is gone.
    const stillThere = this.attackTarget ? this.attackTarget.alive : true;
    if (!stillThere) {
      const next = this.pickAttackTarget(attackers);
      if (!next) { this.endWave('regrouped'); return; }
      this.attackX = next.gx;
      this.attackY = next.gy;
      this.targetName = next.name;
      this.attackTarget = next.structure;
      this.lastWaveDistance = Infinity;
      this.lastProgressAt = this.clock;
      this.lastObjectiveHp = next.structure?.hp ?? Infinity;
      this.lastFocusId = 0;
      this.lastFocusHp = Infinity;
    }

    if (this.waveHasStalled(attackers)) return;
    this.pressObjective(attackers);

    for (const unit of attackers) {
      if (this.isSiege(unit)) {
        this.holdSiegeAtStandoff(unit, attackers);
        continue;
      }
      // Units already shooting something are left alone.
      if (unit.target) continue;
      const far = dist2(unit.gx, unit.gy, this.attackX, this.attackY) > 36;
      if (far && !unit.hasMoveGoal) {
        unit.orderMove(this.attackX, this.attackY, world, 1);
      }
    }
  }

  private isSiege(unit: Unit): boolean {
    const weapon = unit.def.weapon;
    return !!weapon
      && weapon.range >= SIEGE_RANGE
      && (weapon.targets & TargetMask.Structure) !== 0
      && unit.moveClass !== MoveClass.Air;
  }

  /** Keep long-range units behind the vanguard and focused on emplacements. */
  private holdSiegeAtStandoff(unit: Unit, wave: readonly Unit[]): void {
    const weapon = unit.def.weapon;
    if (!weapon) return;

    const focus = this.pickFocusDefence(wave, unit);
    const anchorX = focus?.centreX ?? this.attackX;
    const anchorY = focus?.centreY ?? this.attackY;
    const home = this.world.homePosition(this.team);
    const dx = anchorX - home.gx;
    const dy = anchorY - home.gy;
    const length = Math.hypot(dx, dy) || 1;
    const ux = dx / length;
    const uy = dy / length;
    const min = (weapon.minRange ?? 0) + 1;
    const radius = Math.min(
      weapon.range + (focus?.hitRadius ?? 0) - 0.75,
      Math.max(weapon.range - 1, min + (focus?.hitRadius ?? 0)),
    );
    // Stable per-unit jitter avoids stacking without issuing a different path
    // every sustain pass.
    const side = (((unit.id * 1103515245) >>> 16) % 9 - 4) * 0.55;
    const along = (((unit.id * 2654435761) >>> 20) % 5 - 2) * 0.3;
    const baseAngle = Math.atan2(-uy, -ux) + side * 0.025;
    let sx = clamp(anchorX - ux * (radius + along) - uy * side, 1, this.world.map.size - 2);
    let sy = clamp(anchorY - uy * (radius + along) + ux * side, 1, this.world.map.size - 2);
    // Prefer a tile on the actual firing annulus instead of snapping the ideal
    // point arbitrarily through a fortified footprint.
    const angleOffsets = [0, 0.18, -0.18, 0.36, -0.36, 0.55, -0.55, 0.8, -0.8];
    for (const offset of angleOffsets) {
      const angle = baseAngle + offset;
      const x = Math.round(clamp(anchorX + Math.cos(angle) * radius, 1, this.world.map.size - 2));
      const y = Math.round(clamp(anchorY + Math.sin(angle) * radius, 1, this.world.map.size - 2));
      if (!this.world.nav.passable(x, y, unit.moveClass)) continue;
      sx = x;
      sy = y;
      break;
    }

    if (focus && weaponCanHit(weapon, focus) && unit.inWeaponRange(focus, weapon)) {
      unit.focusTarget(focus);
    } else {
      unit.target = null;
    }

    const near = dist2(unit.gx, unit.gy, sx, sy) <= 2.25;
    if (near) {
      unit.stop();
      return;
    }
    const goalChanged = !unit.hasMoveGoal || dist2(unit.moveGoalX, unit.moveGoalY, sx, sy) > 4;
    if (goalChanged) unit.orderMove(sx, sy, this.world, 1);
  }

  private endWave(reason: 'wiped' | 'recalled' | 'stalled' | 'regrouped' = 'regrouped'): void {
    if (this.waveState !== WaveState.Massing && this.waveLaunchSize > 0) {
      this.world.battleLog.emit({
        kind: 'wave-ended', at: this.world.elapsed,
        gx: this.attackX, gy: this.attackY,
        team: this.team, wave: this.waveNumber,
        members: this.waveMembers.size, reason,
      });
    }
    // Cancel the old assault before releasing membership. Otherwise survivors
    // retain a target/move goal and keep reinforcing piecemeal while the next
    // wave is supposed to be massing.
    for (const unit of this.world.unitsOf(this.team)) {
      if (!this.waveMembers.has(unit.id)) continue;
      unit.target = null;
      unit.stop();
    }
    this.waveState = WaveState.Massing;
    this.waveMembers.clear();
    this.waveLaunchSize = 0;
    this.scoutId = 0;
    this.scoutWaitStartedAt = -1;
    this.targetName = null;
    this.attackTarget = null;
    this.lastWaveDistance = Infinity;
    this.lastProgressAt = this.clock;
    this.lastObjectiveHp = Infinity;
    this.lastFocusId = 0;
    this.lastFocusHp = Infinity;
  }

  /**
   * Abandon a wave that is not closing on its objective.
   *
   * A route sealed off by construction, or a target across water, leaves the
   * army holding an order it can never carry out: units repath, fail, get
   * re-issued the same order, and the match stops dead with both sides intact.
   * Progress is measured as the closest approach the wave has ever managed — if
   * that hasn't improved in STALL_LIMIT seconds, the objective is written off
   * for a while and the agent picks a different one.
   *
   * @returns true when the wave was abandoned on this pass.
   */
  private waveHasStalled(attackers: readonly Unit[]): boolean {
    if (attackers.length === 0) return false;

    const vanguard = attackers.filter((unit) => !this.isSiege(unit));
    const advancing = vanguard.length > 0 ? vanguard : attackers;
    let cx = 0, cy = 0;
    for (const unit of advancing) { cx += unit.gx; cy += unit.gy; }
    cx /= advancing.length;
    cy /= advancing.length;

    if (this.attackTarget?.alive && this.attackTarget.hp < this.lastObjectiveHp - 1) {
      this.lastObjectiveHp = this.attackTarget.hp;
      this.lastProgressAt = this.clock;
      return false;
    }
    const focus = this.pickFocusDefence(attackers);
    if (focus) {
      if (focus.id !== this.lastFocusId) {
        this.lastFocusId = focus.id;
        this.lastFocusHp = focus.hp;
        this.lastProgressAt = this.clock;
        return false;
      }
      if (focus.hp < this.lastFocusHp - 1) {
        this.lastFocusHp = focus.hp;
        this.lastProgressAt = this.clock;
        return false;
      }
    }

    const distance = Math.sqrt(dist2(cx, cy, this.attackX, this.attackY));
    if (distance < this.lastWaveDistance - PROGRESS_EPSILON) {
      this.lastWaveDistance = distance;
      this.lastProgressAt = this.clock;
      return false;
    }
    if (this.clock - this.lastProgressAt < STALL_LIMIT) return false;

    this.unreachable.set(this.cellKey(this.attackX, this.attackY), this.clock + UNREACHABLE_TTL);
    this.endWave('stalled');
    this.waveTimer = 0;               // regroup and re-aim on the next pass
    return true;
  }

  /**
   * Tell units that have closed on the objective to actually shoot it.
   *
   * Nothing did this before. The agent chose a target structure and then only
   * ever issued *move* orders toward it, leaving each unit to pick its own
   * target on arrival — and unit-level acquisition scores buildings at 0.75
   * against 1.5 for defences and 1.35 for vehicles, so a unit standing beside a
   * headquarters always found something closer and worthier to shoot. A
   * headquarters ringed by its own army therefore took no damage at all: both
   * HQs sat at exactly 100% through a thirteen-minute match while the war raged
   * around them, which is why matches could never end.
   *
   * Only units already in range and able to hurt a building are re-tasked, so
   * escorts keep fighting off the defenders instead of walking into turret fire.
   */
  private pressObjective(attackers: readonly Unit[]): void {
    const objective = this.attackTarget;
    if (!objective || !objective.alive) return;

    // Concentrate on one emplacement at a time instead of letting every unit
    // pick its own nearest threat. Turrets then fall in sequence rather than
    // all of them soaking damage at once, which is the difference between a
    // wave breaking a perimeter and dissolving against it.
    const focusDefence = this.pickFocusDefence(attackers);
    this.focusFireOnUnits(attackers);

    for (const unit of attackers) {
      if (unit.healthFraction <= WITHDRAW_AT) continue;
      // An aircraft flying home to rearm is not part of this fight.
      if (!unit.isCombatReady) continue;
      const weapon = unit.def.weapon;
      if (!weapon) continue;

      if (this.isSiege(unit)) {
        // Siege exists to dismantle the perimeter. Once no emplacement remains
        // it holds while the vanguard finishes the objective.
        if (focusDefence && weaponCanHit(weapon, focusDefence)
          && unit.inWeaponRange(focusDefence, weapon)) unit.focusTarget(focusDefence);
        continue;
      }

      const focusInRange = focusDefence
        && weaponCanHit(weapon, focusDefence)
        && unit.inWeaponRange(focusDefence, weapon);
      const objectiveInRange = weaponCanHit(weapon, objective)
        && unit.inWeaponRange(objective, weapon);
      // The vanguard's job is the chosen objective; it only helps with the
      // perimeter until that objective is reachable. Siege does the inverse.
      const pick = objectiveInRange ? objective : focusInRange ? focusDefence : null;
      if (pick) unit.focusTarget(pick);
    }
  }

  /** Concentrate available guns on the easiest legal mobile kill in range. */
  private focusFireOnUnits(attackers: readonly Unit[]): void {
    const enemies = this.world.unitsOf(this.world.enemyTeam(this.team));
    let best: Unit | null = null;
    let bestScore = Infinity;

    for (const enemy of enemies) {
      if (!enemy.alive) continue;
      let shooters = 0;
      let effectiveHp = Infinity;
      for (const attacker of attackers) {
        const weapon = attacker.def.weapon;
        if (!weapon || !weaponCanHit(weapon, enemy) || !attacker.inWeaponRange(enemy, weapon)) continue;
        shooters++;
        effectiveHp = Math.min(
          effectiveHp,
          enemy.hp / Math.max(0.05, damageMultiplier(weapon.damageType, enemy.def.armor)),
        );
      }
      if (shooters === 0) continue;
      const score = effectiveHp / (1 + (shooters - 1) * 0.18);
      if (score < bestScore || (score === bestScore && best && enemy.id < best.id)) {
        best = enemy;
        bestScore = score;
      }
    }
    if (!best) return;

    for (const attacker of attackers) {
      if (this.isSiege(attacker)) continue;
      const weapon = attacker.def.weapon;
      if (weapon && weaponCanHit(weapon, best) && attacker.inWeaponRange(best, weapon)) {
        attacker.focusTarget(best);
      }
    }
  }

  /** The defensive emplacement nearest the wave most worth silencing first. */
  private pickFocusDefence(attackers: readonly Unit[], seeker?: Unit): Structure | null {
    if (attackers.length === 0) return null;

    let cx = 0, cy = 0;
    for (const unit of attackers) { cx += unit.gx; cy += unit.gy; }
    cx /= attackers.length;
    cy /= attackers.length;

    let best: Structure | null = null;
    let bestScore = -Infinity;

    for (const s of this.world.structuresOf(this.world.enemyTeam(this.team))) {
      if (!s.alive) continue;
      const emplacement = !!s.asDefense() || !!s.def.weapon
        || s.def.id === 'wall' || s.def.id === 'gate';
      if (!emplacement) continue;
      if (seeker?.def.weapon && !weaponCanHit(seeker.def.weapon, s)) continue;
      const d2 = dist2(cx, cy, s.centreX, s.centreY);
      const objectiveD2 = dist2(this.attackX, this.attackY, s.centreX, s.centreY);
      if (d2 > FOCUS_RADIUS * FOCUS_RADIUS && objectiveD2 > 24 * 24) continue;

      // Armed emplacements first, then whatever is already hurt and close.
      const armed = s.def.weapon ? 2.2 : 1;
      const objectiveBias = 18 / (Math.sqrt(objectiveD2) + 3);
      const score = armed * (1.4 - s.healthFraction) * 100 / (Math.sqrt(d2) + 2)
        + objectiveBias;
      if (score > bestScore) { bestScore = score; best = s; }
    }
    return best;
  }

  /**
   * Pull badly damaged units out of the line.
   *
   * Every unit previously fought to the death, so a wave that went badly was
   * lost entirely and the agent had to rebuild from nothing — which is why an
   * assault never came back a second time carrying the survivors of the first.
   * Withdrawn units revert to the garrison, heal at base, and `assignRoles`
   * feeds them back into the attack once they are fit.
   */
  private withdrawWounded(army: readonly Unit[]): void {
    const home = this.world.homePosition(this.team);

    for (const unit of army) {
      if (!unit.isCombatReady) continue;
      if (unit.healthFraction > WITHDRAW_AT) continue;
      if (this.roles.get(unit.id) !== Role.Attack) continue;
      // Already on its way back.
      if (unit.hasMoveGoal && dist2(unit.moveGoalX, unit.moveGoalY, home.gx, home.gy) < 144) continue;

      unit.target = null;
      this.roles.set(unit.id, Role.Defend);
      unit.orderMove(
        home.gx + this.rng.range(-5, 5),
        home.gy + this.rng.range(-5, 5),
        this.world, 2,
      );
    }
  }

  /**
   * Peel a few units off to walk onto any capture point nobody is standing on.
   *
   * Outposts were only ever weighed when choosing a whole wave's objective, so
   * an undefended point sitting directly behind an attacking column was simply
   * ignored — free research left on the table because the main force had
   * somewhere else to be. Taking ground nobody is contesting does not need an
   * army, it needs three riflemen and someone to notice.
   */
  private sendCaptureDetachment(army: readonly Unit[]): void {
    const world = this.world;
    const enemy = world.enemyTeam(this.team);

    for (const point of world.outposts) {
      if (point.owner === this.team) continue;
      // Held against opposition is a wave's problem, not a detachment's.
      if (point.present[enemy] > 0) continue;
      // Someone of ours is already walking it in.
      if (point.present[this.team] > 0) continue;

      const free = army
        .filter((unit) => !this.waveMembers.has(unit.id) && !unit.target
          && unit.isCombatReady && !unit.isAirborne)
        .sort((a, b) =>
          dist2(a.gx, a.gy, point.centreX, point.centreY)
          - dist2(b.gx, b.gy, point.centreX, point.centreY))
        .slice(0, CAPTURE_DETACHMENT);
      if (free.length === 0) continue;

      for (const unit of free) {
        unit.orderMove(
          point.centreX + this.rng.range(-2, 2),
          point.centreY + this.rng.range(-2, 2),
          world, 1,
        );
      }
      return; // one detachment per pass keeps the main force intact
    }
  }

  /**
   * The crossing this side should care about: the one nearest our half of the
   * route, so both agents naturally converge on the same ground from opposite
   * directions rather than each fortifying the other's doorstep.
   */
  private preferredChokepoint(): { gx: number; gy: number; width: number } | null {
    const points = this.world.chokepoints;
    if (points.length === 0) return null;

    const home = this.world.homePosition(this.team);
    let best = points[0];
    let bestScore = -Infinity;
    for (const point of points) {
      const distance = Math.sqrt(dist2(point.gx, point.gy, home.gx, home.gy)) + 1;
      // Narrow and reachable beats wide and far.
      const score = (20 / point.width) + (60 / distance);
      if (score > bestScore) { bestScore = score; best = point; }
    }
    return best;
  }

  /**
   * Hold the crossing with bodies, not just buildings.
   *
   * Turrets at a bridge that nobody stands on are taken apart at leisure by
   * the first wave through. A standing garrison is what makes the position a
   * position.
   */
  private garrisonCrossing(army: readonly Unit[]): void {
    const crossing = this.preferredChokepoint();
    if (!crossing) return;

    let present = 0;
    for (const unit of army) {
      if (dist2(unit.gx, unit.gy, crossing.gx, crossing.gy) < 12 * 12) present++;
    }
    if (present >= CROSSING_GARRISON) return;

    const free = army
      .filter((unit) => this.roles.get(unit.id) === Role.Defend
        && !this.waveMembers.has(unit.id) && !unit.target
        && unit.isCombatReady && !unit.isAirborne && !unit.hasMoveGoal)
      .sort((a, b) =>
        dist2(a.gx, a.gy, crossing.gx, crossing.gy)
        - dist2(b.gx, b.gy, crossing.gx, crossing.gy))
      .slice(0, CROSSING_GARRISON - present);

    for (const unit of free) {
      unit.orderMove(
        crossing.gx + this.rng.range(-4, 4),
        crossing.gy + this.rng.range(-4, 4),
        this.world, 0,
      );
    }
  }

  /** Squad role a unit type would fill, for matching production to demand. */
  private roleForId(defId: string): SquadRole {
    return roleForDef(defOf(defId));
  }

  /** Expose the play the officers are running, for the HUD and console. */
  get currentPlay(): string | null {
    return this.officers.playName;
  }

  /** Coarse cell key, so neighbouring structures share one written-off entry. */
  private cellKey(gx: number, gy: number): string {
    return `${Math.round(gx / 5)},${Math.round(gy / 5)}`;
  }

  private isWrittenOff(gx: number, gy: number): boolean {
    const key = this.cellKey(gx, gy);
    const expiry = this.unreachable.get(key);
    if (expiry === undefined) return false;
    if (expiry > this.clock) return true;
    this.unreachable.delete(key);
    return false;
  }

  /** Gather at the rally point between waves. */
  /**
   * Nobody stands around. A unit with nothing to do is sent to the fighting.
   *
   * Massing at a rally is a real behaviour — troops gather before a wave goes
   * in — but it only ends when the wave threshold is met, and the officers now
   * claim most of the army into operations, so the remainder could sit at the
   * rally point for the rest of the match. On screen that is a dozen soldiers
   * standing in a field while their side loses, which is the single most
   * obviously broken thing a war simulation can show.
   *
   * Troops holding ground they were ordered to hold are left alone: standing
   * on an objective is the job. Everyone else idle gets pointed at the nearest
   * fighting, or at the enemy if there is none anywhere.
   */
  private dispatchIdlers(): void {
    const world = this.world;

    /*
     * Idle troops join a plan, not a brawl.
     *
     * Sending them to the hottest engagement instead seemed obvious and was
     * badly wrong: both sides then fed every spare soldier into the same
     * contact one at a time, so neither could ever concentrate enough force to
     * finish and the fight became self-sustaining. Measured across eight
     * matches, decisive results fell from seven to five and the median length
     * went from fourteen minutes to thirty-four. Gathering where an operation
     * is forming puts them into something that will eventually go somewhere.
     *
     * Each soldier keeps the plan it was sent to for as long as that plan
     * lives. Recomputing a single nearest rendezvous every think tick made the
     * destination flip between two operations as they opened and closed, and a
     * soldier re-ordered to the other one every few seconds walks back and
     * forth between them forever — which on screen is a crowd milling about
     * near the base achieving nothing at all.
     */
    const live = this.officers.live;

    for (const [unitId, opId] of this.idleBound) {
      if (!live.some((op) => op.id === opId)) this.idleBound.delete(unitId);
    }

    const stageOf = (op: Operation): { gx: number; gy: number } =>
      (op.isStatic ? { gx: op.gx, gy: op.gy } : { gx: op.stageX, gy: op.stageY });

    for (const unit of world.unitsOf(this.team)) {
      if (!unit.alive || unit.target || unit.hasMoveGoal) continue;
      if (unit.healthFraction <= WITHDRAW_AT) continue; // wounded are withdrawing

      const op = this.officers.operationOf(unit.id);
      if (op !== null && op.isStatic
        && dist2(unit.gx, unit.gy, op.gx, op.gy) < IDLE_ON_STATION ** 2) {
        continue; // standing on the ground it was told to hold
      }

      /*
       * Only plans this soldier could actually walk to.
       *
       * Guarding assignment against unreachable objectives stopped troops
       * marching into the sea, but it left anyone on the wrong side of a
       * strait with no operation at all — so they stood instead, which is the
       * same failure with better pathing. A soldier with no reachable plan
       * gets a local one: the nearest enemy on its own landmass, and failing
       * that, its own headquarters to guard.
       */
      const reachable = live.filter((candidate) =>
        unit.isAirborne
        || world.sameLandmass(unit.gx, unit.gy, candidate.gx, candidate.gy));

      let rendezvous: { gx: number; gy: number } | null = null;

      if (reachable.length > 0) {
        let bound = reachable.find((c) => c.id === this.idleBound.get(unit.id));
        if (!bound) {
          let bestD2 = Infinity;
          for (const candidate of reachable) {
            const stage = stageOf(candidate);
            const d2 = dist2(unit.gx, unit.gy, stage.gx, stage.gy);
            if (d2 < bestD2) { bestD2 = d2; bound = candidate; }
          }
          if (bound) this.idleBound.set(unit.id, bound.id);
        }
        if (bound) rendezvous = stageOf(bound);
      }

      rendezvous ??= this.localWork(unit);
      if (!rendezvous) continue;
      if (dist2(unit.gx, unit.gy, rendezvous.gx, rendezvous.gy) < IDLE_ON_STATION ** 2) {
        continue; // already there
      }

      // Same rule as the officers': never send anyone to ground they cannot
      // stand on, or they walk to the nearest shoreline and stop.
      const goalX = Math.round(rendezvous.gx + this.rng.range(-4, 4));
      const goalY = Math.round(rendezvous.gy + this.rng.range(-4, 4));
      const spot = world.nav.passable(goalX, goalY, unit.moveClass)
        ? { x: goalX, y: goalY }
        : world.nav.nearestPassable(goalX, goalY, unit.moveClass, 8);
      if (!spot) continue;
      unit.orderMove(spot.x, spot.y, world, 0);
    }
  }

  /**
   * Somewhere useful to stand for a soldier no plan can reach.
   *
   * This used to answer "the nearest enemy", which is how a stranded unit ends
   * up charging an army by itself. It fires for exactly the units that have no
   * operation to belong to — the ones on the wrong side of a strait, or spare
   * once every plan is full — so "attack" here can only ever mean *alone*.
   * That is the tank driving in and dying, then the next one, and it is banned:
   * a lone attack is never an order this simulation gives.
   *
   * The answer is a friendly position instead: whatever of ours is nearest the
   * enemy on this landmass, else the headquarters. Several strandees pick the
   * same structure and pile up on it, which turns them into a body of troops
   * standing on something worth defending — and a body the officers can pick up
   * and commit as one the moment a plan opens.
   */
  private localWork(unit: Unit): { gx: number; gy: number } | null {
    const world = this.world;
    const enemy = world.enemyTeam(this.team);
    const home = world.homePosition(this.team);

    // The most exposed thing we own that this unit could actually walk to:
    // ours, on its landmass, and closest to the enemy's side of the map.
    const enemyHome = world.homePosition(enemy);
    let best: { gx: number; gy: number } | null = null;
    let bestD2 = Infinity;

    for (const structure of world.structuresOf(this.team)) {
      if (!structure.alive) continue;
      if (!world.sameLandmass(unit.gx, unit.gy, structure.centreX, structure.centreY)) continue;
      const d2 = dist2(structure.centreX, structure.centreY, enemyHome.gx, enemyHome.gy);
      if (d2 < bestD2) { bestD2 = d2; best = { gx: structure.centreX, gy: structure.centreY }; }
    }
    if (best) return best;

    return world.sameLandmass(unit.gx, unit.gy, home.gx, home.gy) ? home : null;
  }

  private stageAtRally(attackers: readonly Unit[]): void {
    const rally = this.world.rallyPoint(this.team);
    for (const unit of attackers) {
      if (unit.target || unit.hasMoveGoal) continue;
      if (dist2(unit.gx, unit.gy, rally.gx, rally.gy) < 49) continue;
      const rx = Math.round(rally.gx + this.rng.range(-3, 3));
      const ry = Math.round(rally.gy + this.rng.range(-3, 3));
      const spot = this.world.nav.passable(rx, ry, unit.moveClass)
        ? { x: rx, y: ry }
        : this.world.nav.nearestPassable(rx, ry, unit.moveClass, 8);
      if (!spot) continue;
      unit.orderMove(spot.x, spot.y, this.world, 0);
    }
  }

  /**
   * Where the garrison should stand: the fighting if there is any, else home.
   *
   * Both of these used to march on the headquarters unconditionally, so a
   * defence could be perfectly triggered and still be useless — the defenders
   * jogged to an untouched HQ while the barracks they were meant to save burned
   * on the far side of the base.
   */
  private defencePoint(): { gx: number; gy: number } {
    if (this.underAttack > 0) return { gx: this.threatX, gy: this.threatY };
    return this.world.homePosition(this.team);
  }

  private holdDefenders(army: readonly Unit[]): void {
    const post = this.defencePoint();
    for (const unit of army) {
      if (this.roles.get(unit.id) !== Role.Defend) continue;
      if (unit.target || unit.hasMoveGoal) continue;
      if (dist2(unit.gx, unit.gy, post.gx, post.gy) < 100) continue;
      unit.orderMove(
        post.gx + this.rng.range(-6, 6),
        post.gy + this.rng.range(-6, 6),
        this.world, 0,
      );
    }
  }

  private recallToBase(army: readonly Unit[]): void {
    const post = this.defencePoint();
    for (const unit of army) {
      if (unit.target) continue;
      if (dist2(unit.gx, unit.gy, post.gx, post.gy) < 144) continue;
      unit.orderMove(
        post.gx + this.rng.range(-7, 7),
        post.gy + this.rng.range(-7, 7),
        this.world, 2,
      );
    }
  }

  /**
   * Aggressive profiles head for production buildings; cautious ones pick off
   * whatever is closest and least defended.
   */
  private pickAttackTarget(
    attackers: readonly Unit[],
  ): { gx: number; gy: number; name: string; structure: Structure | null } | null {
    const world = this.world;
    const enemy = world.enemyTeam(this.team);
    const enemyStructures = world.structuresOf(enemy);

    let originX = 0, originY = 0;
    for (const unit of attackers) { originX += unit.gx; originY += unit.gy; }
    originX /= Math.max(1, attackers.length);
    originY /= Math.max(1, attackers.length);

    // Capture points come first while we hold too few of them. They are the
    // only source of research, so a side that ignores them fights the whole
    // match with opening-tier equipment however well its economy is doing.
    const outpost = this.pickOutpostObjective(originX, originY);
    if (outpost) return outpost;

    if (enemyStructures.length === 0) {
      const mass = world.centreOfMass(enemy);
      return mass ? { gx: mass.gx, gy: mass.gy, name: 'enemy forces', structure: null } : null;
    }

    let best: Structure | null = null;
    let bestScore = -Infinity;

    for (const s of enemyStructures) {
      if (!s.alive) continue;
      if (this.isWrittenOff(s.centreX, s.centreY)) continue;
      const d = Math.sqrt(dist2(originX, originY, s.centreX, s.centreY)) + 1;

      const building = s.asBuilding();
      let value = 1;
      // The headquarters grows more attractive with every wave. Early on the
      // agent grinds through the perimeter, which is where the fighting looks
      // best; but a weight that never shifts leaves both armies chewing on
      // outbuildings indefinitely while the one building that actually decides
      // the match stands untouched — a nearby silo outscores a distant HQ on
      // the proximity term alone. This is what turns the war into a result.
      if (building?.isHeadquarters) value = 3.2 + this.waveNumber * 0.35;
      else if (building?.produces?.length) value = 2.4;
      else if (building?.incomeMultiplier) value = 1.8;
      else if (s.asDefense()) value = 0.7;

      value *= this.targetPriorityMultiplier(s);

      // Aggressive agents weight value; cautious agents weight proximity.
      const aggression = this.effectiveAggression();
      const proximityWeight = 1 - aggression;
      const score = value * aggression + (60 / d) * proximityWeight;

      if (score > bestScore) { bestScore = score; best = s; }
    }

    if (!best) {
      // Every structure is written off as unreachable — go after the enemy's
      // mobile forces instead, which aren't behind whatever is blocking us.
      const mass = world.centreOfMass(enemy);
      return mass ? { gx: mass.gx, gy: mass.gy, name: 'enemy forces', structure: null } : null;
    }
    return { gx: best.centreX, gy: best.centreY, name: best.def.name, structure: best };
  }

  /**
   * The capture point most worth walking to, or null to go fight instead.
   *
   * Wanting fewer than half of them makes this urgent; holding a comfortable
   * share makes it optional, so an agent that is already teching well does not
   * spend every wave shuffling between stations it already owns.
   */
  private pickOutpostObjective(
    originX: number, originY: number,
  ): { gx: number; gy: number; name: string; structure: null } | null {
    const world = this.world;
    const outposts = world.outposts;
    if (outposts.length === 0) return null;

    const held = world.outpostsHeld(this.team);
    // Ordered to contest, or on an expansion stance, the agent wants the lot.
    const pressing = this.contestOutposts || this.stance === 'expand';
    const target = pressing ? outposts.length : Math.ceil(outposts.length / 2);
    const idleChance = pressing ? 0.75 : 0.25;
    if (held >= target && this.rng.next() > idleChance) return null;

    let best: (typeof outposts)[number] | null = null;
    let bestScore = -Infinity;

    for (const point of outposts) {
      if (point.owner === this.team && !point.contested) continue;
      const distance = Math.sqrt(dist2(originX, originY, point.centreX, point.centreY)) + 1;
      // Neutral ground is cheapest to take; a point the enemy holds is worth
      // more but costs a fight; one of ours under threat is worth defending.
      const worth = point.owner === null ? 2.2 : point.owner === this.team ? 2.6 : 1.8;
      const score = worth * 24 / distance;
      if (score > bestScore) { bestScore = score; best = point; }
    }
    if (!best) return null;

    return {
      gx: best.centreX, gy: best.centreY,
      name: `OUTPOST ${best.id}`, structure: null,
    };
  }

  private effectiveAggression(): number {
    const postureShift = this.doctrinePosture === 'aggressive' ? 0.12
      : this.doctrinePosture === 'cautious' ? -0.12
      : 0;
    return clamp(
      this.profile.aggression + postureShift + this.effects.aggressionShift
        + 0.35 * this.world.escalation,
      0.15, 0.98,
    );
  }

  private effectiveDefenseRatio(): number {
    const postureShift = this.doctrinePosture === 'aggressive' ? -0.06
      : this.doctrinePosture === 'cautious' ? 0.07
      : 0;
    // Escalation strips the garrison out: the longer a war runs undecided, the
    // less either side can justify keeping a third of its army standing still.
    return clamp(
      (this.profile.defenseRatio + postureShift + this.effects.defenceRatioShift)
        * (1 - 0.75 * this.world.escalation),
      0.05, 0.72,
    );
  }

  private targetPriorityMultiplier(structure: Structure): number {
    const building = structure.asBuilding();
    // A raid is defined by what it goes after: rigs and depots, not the line.
    if (this.stance === 'raid' && building?.incomeMultiplier) return 2.6;
    // Total war overrides whatever the doctrine preferred: finish it.
    if (this.world.escalation >= 0.5 && building?.isHeadquarters) return 3;
    switch (this.priorityTargetClass) {
      case 'headquarters': return building?.isHeadquarters ? 2 : 1;
      case 'production': return building?.produces?.length ? 1.8 : 1;
      case 'economy': return building?.incomeMultiplier ? 1.8 : 1;
      case 'defence': return structure.asDefense() || structure.def.weapon ? 1.75 : 1;
      case 'nearest': return 1;
    }
  }

  /**
   * What this side is actually doing, for the readout.
   *
   * This used to answer `DEFENDING` whenever anything hostile was near our
   * ground, which outranked every other state — so a side with most of its
   * army committed to storming the enemy base was labelled as defending the
   * moment one skirmish touched home. The rest came from the legacy wave
   * machine, which no longer moves most of the army. Both are now read from the
   * operations the officers are actually running.
   */
  private readPosture(): string {
    let strike = 0;
    let hold = 0;
    for (const op of this.officers.live) {
      if (op.isStatic) hold += op.members.size;
      else strike += op.members.size;
    }

    /*
     * Losing the base outranks everything, including our own attack.
     *
     * A skirmish at home should not relabel a committed assault, which is why
     * an offensive commitment normally wins — but a base actually being
     * overrun is not a skirmish, and reading ASSAULT while the barracks burn
     * is exactly backwards.
     */
    if (this.officers.homeUnderSiege) return 'DEFENDING';

    const committed = strike + hold;
    if (committed > 0) {
      // A real offensive commitment outranks a skirmish at home: a side can be
      // attacking and be attacked, and what it is doing is attacking.
      if (strike >= Math.max(3, committed * 0.4)) return 'ASSAULT';
      if (this.underAttack > 0) return 'DEFENDING';
      return hold > 0 ? 'HOLDING' : 'MASSING';
    }

    if (this.underAttack > 0) return 'DEFENDING';
    return this.waveState === WaveState.Scouting ? 'SCOUTING'
      : this.waveState === WaveState.Staging ? 'STAGING'
      : this.waveState === WaveState.Assaulting ? 'ASSAULT'
      : 'MASSING';
  }

  /** Read-only camera subject for TEAM mode; never exposes mutable wave state. */
  spectatorFocus(): AIWaveFocus | null {
    const members = this.world.unitsOf(this.team).filter((unit) => this.waveMembers.has(unit.id));
    if (members.length === 0 || this.waveState === WaveState.Massing) return null;

    let gx = 0;
    let gy = 0;
    for (const unit of members) {
      gx += unit.gx;
      gy += unit.gy;
    }
    gx /= members.length;
    gy /= members.length;

    if (this.waveState === WaveState.Staging) {
      gx = this.stagingX;
      gy = this.stagingY;
    }

    return {
      gx,
      gy,
      spanTiles: clamp(12 + Math.sqrt(members.length) * 1.5, 14, 28),
    };
  }

  snapshot(): AISnapshot {
    const army = this.world.unitsOf(this.team);
    let attackers = 0;
    for (const unit of army) if (this.roles.get(unit.id) === Role.Attack) attackers++;

    return {
      team: this.team,
      wave: this.waveNumber,
      armySize: army.length,
      attackers,
      posture: this.readPosture(),
      target: this.targetName,
      points: { ...this.doctrinePoints },
      rationale: this.advisorRationale,
      advisorRound: this.advisorRound,
      stance: this.stance,
      attackPattern: this.attackPattern,
      operation: this.operationName,
    };
  }
}
