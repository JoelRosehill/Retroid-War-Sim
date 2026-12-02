/**
 * The officer corps: turns plays into operations, operations into unit orders.
 *
 * This is the tier the simulation never had. The general decides *what kind of
 * war* to fight; this decides which ground that means, how many of what to send,
 * and keeps each operation running until it succeeds or dies. Several run at
 * once, which is the entire reason the map stops looking like one blob.
 *
 * It owns unit assignment exclusively. A unit belongs to at most one operation,
 * and an operation only ever moves its own members, so two plans can never fight
 * over the same rifleman.
 */
import { enemyOf, type TeamId } from '../core/Config';
import { clamp, dist2 } from '../core/MathUtils';
import type { RNG } from '../core/RNG';
import type { World } from '../systems/World';
import { MoveClass } from '../pathfinding/NavGrid';
import type { Unit } from '../entities/Unit';
import type { SimEntity } from '../entities/SimEntity';
import type { Structure } from '../entities/Structure';
import { EntityKind, type EntityDef } from '../data/types';
import {
  Operation, OpKind, OpState, OperationLog, SquadRole, type SquadNeed,
} from './Operations';
import { choosePlay, PLAY_BY_ID, type Play, type PlayStep, type Situation } from './Playbook';
import type { GeneralTraits } from './Personality';
import { combatPower } from './InfluenceMap';

/**
 * Concurrent operations, and how large each one is allowed to grow.
 *
 * Both used to be fixed, which meant a side's command capacity was the same
 * whether it fielded twenty units or sixty: four operations of five to ten
 * troops each, so a sixty-two unit army had seventeen soldiers with a job and
 * forty-five milling about on the fallback behaviour. Operations now scale with
 * the force available, so a bigger army means bigger — and slightly more —
 * operations rather than a bigger crowd of bystanders.
 */
const MIN_OPERATIONS = 4;
const MAX_OPERATIONS_CAP = 7;
/** Army size one baseline-strength operation set is written for. */
const BASELINE_ARMY = 22;
/** Most a squad requirement will be multiplied by, however large the army. */
const MAX_SQUAD_SCALE = 3;
/** How far past its stated needs an operation will take reinforcements. */
const REINFORCE_OVERFILL = 1.8;
/**
 * Ceiling on the share of an army the officers may claim.
 *
 * The controller still owns base defence, wounded withdrawal and outpost
 * capture parties, and it can only do any of that with troops that are not
 * already committed to a plan. An eighth is enough for all three — leaving a
 * quarter free meant a standing crowd with no operation to belong to.
 */
const MAX_ARMY_CLAIM = 0.88;
/** Fraction of an operation's wanted strength before it will move off. */
const COMMIT_FRACTION = 0.6;
/** Seconds an operation may sit Forming before it is written off. */
const FORMING_TIMEOUT = 45;
/** Seconds a Moving operation may fail to close before it is written off. */
const MOVING_TIMEOUT = 70;
/** Tiles within which a unit counts as "arrived". */
const ARRIVE_RADIUS = 7;
/** Seconds between play selections. */
const PLAY_INTERVAL = 20;
/** Seconds of quiet before a screen stands down. */
const SCREEN_QUIET_TIMEOUT = 40;
/** Hard ceiling on a screen, so a slot is never held forever. */
const SCREEN_MAX_LIFE = 180;
/** Hard ceiling on a hold. Longer: holding is a commitment, screening is not. */
const HOLD_MAX_LIFE = 300;
/** No single kind of operation may take more than this share of the slots. */
const MAX_SAME_KIND = 2;
/** Hostiles on our ground before an interception is opened. */
const INTERCEPT_THRESHOLD = 4;
/** How far out from the headquarters still counts as the base. */
const HOME_RADIUS = 26;
/** Hostiles inside the base before every other plan is abandoned. */
const HOME_SIEGE_HOSTILES = 8;
/*
 * Assembly and the wave cycle — the cure for defeat in detail.
 *
 * An operation used to send each member off the moment it was assigned, so a
 * plan that read as a massed assault arrived as a trickle: the jeep first, the
 * tanks next, the infantry a minute later, each destroyed before the following
 * one turned up. Measured over four matches, 22% of every unit in contact was
 * fighting with fewer than three friends near it, while only 21% of the army
 * was in contact at all.
 *
 * A force now forms up on a start line short of the objective, waits until
 * nearly all of it is there, and goes in together. Late arrivals do not chase
 * the fight — they gather into the next wave and go in as one.
 */
/** Tiles short of the objective the start line sits, outside a defence's reach. */
const ASSEMBLY_STANDOFF = 15;
/** A relief force forms up closer: it is defending, and the ground is its own. */
const INTERCEPT_STANDOFF = 9;
/**
 * Tiles from the start line that count as being on it.
 *
 * Must exceed `ARRIVE_RADIUS` plus the jitter `walkTo` adds, or a unit stops
 * walking at seven tiles, is never counted as arrived, and every wave waits out
 * its timeout instead of going when it is ready.
 */
const ASSEMBLY_RADIUS = 9.5;
/** Share of the force that must be on the start line before it goes in. */
const STRIKE_FRACTION = 0.9;
/** How far a general's aggression may lower that share. */
const AGGRESSION_SWING = 0.3;
/**
 * Seconds a wave waits for stragglers before going in with what it has.
 *
 * Has to be longer than the march itself or it is not a wait at all. At thirty
 * seconds it expired on every operation whose objective was more than a minute
 * away — which is most of them — and the "wave" that went in was the whole
 * roster including the half still leaving the base, strung out over sixty
 * tiles. Measured: median committed unit thirty-four tiles from its own
 * objective, maximum sixty-three.
 */
const ASSEMBLY_TIMEOUT = 75;
/** Smallest follow-up wave. Fewer than this and they wait for company. */
const MIN_WAVE = 4;
/** Simultaneous columns converging on the enemy headquarters in total war. */
const TOTAL_WAR_COLUMNS = 4;
/** Share of a total-war column that has to be up before it goes in. */
const TOTAL_WAR_STRIKE = 0.5;
/** How far back a total-war column forms up. Short: this is not a careful attack. */
const TOTAL_WAR_STANDOFF = 17;
/** Beyond this from their own base, a structure is forward works, not a base ring. */
const FORWARD_WORKS_RADIUS = 24;
/** Weighted works that count as a finished defensive line. */
const FORTIFIED_LINE = 16;
/** Tiles a unit may lead its formation's centre of mass by while marching. */
const MARCH_LEAD = 9;
/** What a unit out in front is slowed to, as a share of the formation's pace. */
const LEADER_BRAKE = 0.3;
/*
 * Manoeuvre: how a force gets round a frontline instead of into it.
 */
/** Bearings tested around an objective when choosing where to attack from. */
const APPROACH_BEARINGS = 16;
/** How far out the candidate start lines sit. */
const APPROACH_RADIUS = 20;
/** Cost of swinging wide, against the cost of walking through their strength. */
const DETOUR_PENALTY = 2.2;
/** Weight of a general's standing left/right preference. */
const FLANK_PREFERENCE = 1.4;
/** Tiles the anvil stops short of the enemy's main body. */
const ANVIL_STANDOFF = 13;
/*
 * Elastic defence: a squad that is losing pulls back rather than dying in place.
 *
 * Fighting to the last man is the other half of a stalemate — two forces that
 * refuse to break grind each other down in the same place forever, and the map
 * never changes shape. A squad that gives ground drags its pursuers out of line
 * and hands the next squad a flank to hit.
 */
/** Hostile power, as a multiple of ours nearby, that starts a withdrawal. */
const RETREAT_RATIO = 1.5;
/** Tiles around the squad that count toward that comparison. */
const RETREAT_RADIUS = 15;
/** Seconds a withdrawal runs before the squad turns and fights again. */
const RETREAT_TIME = 18;
/** Tiles within which members count as fighting together. */
const COHESION_RADIUS = 11;
/** Friends needed nearby before a unit will press an attack. */
const MIN_SQUAD_MATES = 2;
/** Marks an operation as coming from the strategic commander, not doctrine. */
const COMMANDED = 'Strategic command';
/** How far around an objective an attack looks for something to fight. */
const OBJECTIVE_SWEEP = 22;
/** Tiles within which a unit is in contact and must fight, not regroup. */
const CONTACT_RADIUS = 14;
/** Aircraft on an operation before they bother forming up rather than going in. */
const AIR_FLIGHT_MIN = 3;
/** A formation of aircraft covers more sky than a squad covers ground. */
const AIR_COHESION_RADIUS = 18;
/** Tiles ahead of the flight's centre of mass that it forms up on. */
const AIR_FORM_LEAD = 12;
/** How far out a garrison rings its objective, and how wide the arc is. */
const GARRISON_RADIUS = 4;
const GARRISON_ARC = 2.4;
const GARRISON_ARC_SLOTS = 5;
/** How far off station a garrison member may drift before it walks back. */
const GARRISON_SLOP = 3.5;
/** Troops left on ground that has gone quiet; the rest go back in the pool. */
const TOKEN_GARRISON = 3;
/** Seconds a held position must stay quiet before it releases its surplus. */
const GARRISON_QUIET = 25;

/**
 * Which squad role an entity type fills.
 *
 * Classifying by capability rather than by a hand-written list means a unit
 * added to the data files lands in a sensible role without anyone remembering
 * to register it, and operations can ask for "siege" without knowing what
 * chassis happens to provide it this match.
 */
export function roleForDef(def: EntityDef): SquadRole {
  if (def.id === 'engineer' || def.id === 'engineerVehicle') return SquadRole.Engineer;
  if (def.kind === EntityKind.Aircraft) return SquadRole.Air;

  const range = def.weapon?.range ?? 0;
  if (range >= 10) return SquadRole.Siege;

  if (def.kind === EntityKind.Vehicle) {
    // Light, quick chassis raid; anything heavier is the punch.
    return (def as { speed?: number }).speed !== undefined
      && (def as { speed: number }).speed >= 6 ? SquadRole.Fast : SquadRole.Armour;
  }
  if (def.id === 'antiTank' || def.id === 'heavyGunner') return SquadRole.Support;
  if (def.id === 'scout' || def.id === 'commando') return SquadRole.Fast;
  return SquadRole.Line;
}

export function roleOf(unit: Unit): SquadRole {
  return roleForDef(unit.def);
}

export class OfficerCorps {
  readonly operations: Operation[] = [];
  /** Unit id to operation id, so assignment is unambiguous. */
  private readonly assignment = new Map<number, number>();
  /** True while the base itself is being fought over. Read by the HUD. */
  homeUnderSiege = false;
  private playTimer = 0;
  private clock = 0;
  private currentPlay: Play | null = null;
  /** Plays recently run, so the same one isn't picked forever. */
  private readonly recentPlays: string[] = [];

  constructor(
    private readonly world: World,
    private readonly team: TeamId,
    private readonly rng: RNG,
    private readonly log: OperationLog,
    private readonly traits: GeneralTraits = {
      aggression: 0.6, riskTolerance: 0.6, flankBias: 0, anvilShare: 0.4,
    },
  ) {}

  get playName(): string | null {
    return this.currentPlay?.name ?? null;
  }

  /** Operations that still matter, for the overlay and the console. */
  get live(): Operation[] {
    return this.operations.filter((op) => op.isLive);
  }

  operationOf(unitId: number): Operation | null {
    const id = this.assignment.get(unitId);
    if (id === undefined) return null;
    return this.operations.find((op) => op.id === id) ?? null;
  }

  // --- Tick ------------------------------------------------------------------

  update(dt: number, forcedPlayId: string | null): void {
    this.clock += dt;
    this.playTimer -= dt;

    this.reapOperations();
    this.releaseDeadUnits();

    // Reacting comes before planning: a force already inside our ground is not
    // something to schedule around on the next twenty-second cycle.
    // The base outranks every scheduled plan; when it is under siege nothing
    // else opens until it is dealt with.
    if (!this.defendHome()) this.considerIntercept();

    if (this.playTimer <= 0) {
      this.playTimer = PLAY_INTERVAL;
      // Total war replaces the playbook outright. There is one plan left.
      if (this.world.totalWar) this.pressTotalWar();
      else this.considerPlay(forcedPlayId);
    }

    this.assignUnits();
    for (const op of this.operations) {
      if (op.isLive) this.runOperation(op);
    }
  }

  /**
   * Meet an incursion away from the buildings.
   *
   * `INTERCEPT` existed as a type but no play ever opened one, so nothing in
   * the simulation ever *reacted* — plays were chosen on a timer and an enemy
   * column walking into the base had to wait its turn to be noticed. This runs
   * every pass, outside the planning cycle, because that is what reacting means.
   */
  /**
   * Come home when home is being taken.
   *
   * Interception handles a raid: six troops sent to see off a few attackers.
   * It has no answer to the base itself being overrun, and nothing else did
   * either — so a side would keep thirty-six units besieging the enemy
   * headquarters while its own barracks burned behind it, which is not a
   * daring gamble, it is not noticing. A serious incursion retires every plan
   * that is not already defending home and replaces them with one defence
   * sized to the attack.
   *
   * @returns true while the base is under siege, so the caller stands down.
   */
  /**
   * Open an operation because the strategic commander asked for one.
   *
   * This is the only door from the language model into the field, and it is
   * deliberately narrow: a kind, an objective, and where the force is drawn
   * from. Recruitment, staging, cohesion, pathing and targeting all stay with
   * the officers, so a commanded manoeuvre behaves exactly like a doctrinal
   * one and cannot fight the systems that move troops.
   *
   * A commanded order supersedes an existing commanded order rather than
   * stacking with it — the commander has one intent at a time — and it takes a
   * slot from the oldest doctrinal plan if the board is full.
   *
   * @returns false when there was no room or nowhere to put it.
   */
  commandSector(
    kind: OpKind, gx: number, gy: number,
    fromX: number, fromY: number, label: string,
  ): boolean {
    const nav = this.world.nav;
    const spot = nav.passable(Math.round(gx), Math.round(gy), MoveClass.Ground)
      ? { x: Math.round(gx), y: Math.round(gy) }
      : nav.nearestPassable(Math.round(gx), Math.round(gy), MoveClass.Ground, 14);
    if (!spot) return false;

    for (const existing of [...this.live]) {
      if (existing.rationale === COMMANDED) {
        this.finish(existing, OpState.Succeeded, 'superseded by a new command');
      }
    }

    if (this.live.length >= this.operationCeiling()) {
      const victim = this.live
        .filter((op) => op.kind !== OpKind.Intercept)
        .sort((a, b) => a.openedAt - b.openedAt)[0];
      if (!victim) return false;
      this.finish(victim, OpState.Failed, 'stood down for a command order');
    }

    const needs = kind === OpKind.Hold || kind === OpKind.Screen
      ? [{ role: SquadRole.Line, count: 5 }, { role: SquadRole.Support, count: 2 }]
      : this.scaleNeeds(
        [{ role: SquadRole.Line, count: 5 }, { role: SquadRole.Armour, count: 3 }],
      );

    const op = new Operation(this.team, kind, needs, spot.x, spot.y, label, this.clock);
    op.rationale = COMMANDED;
    // Form up in the sector the order came from, so the force gathers where
    // the commander expects it to be before it moves off.
    if (!op.isStatic) {
      op.stageX = clamp(fromX, 2, this.world.map.size - 3);
      op.stageY = clamp(fromY, 2, this.world.map.size - 3);
    }
    this.operations.push(op);
    this.log.push({
      at: this.world.elapsed, team: this.team, opId: op.id, name: op.name,
      event: 'opened', detail: 'ordered by the strategic commander',
    });
    return true;
  }

  private defendHome(): boolean {
    const world = this.world;
    const home = world.homePosition(this.team);
    const enemy = enemyOf(this.team);

    let hostiles = 0;
    let gx = 0;
    let gy = 0;
    for (const unit of world.unitsOf(enemy)) {
      if (!unit.alive) continue;
      if (dist2(unit.gx, unit.gy, home.gx, home.gy) > HOME_RADIUS * HOME_RADIUS) continue;
      hostiles++;
      gx += unit.gx;
      gy += unit.gy;
    }

    this.homeUnderSiege = hostiles >= HOME_SIEGE_HOSTILES;
    if (!this.homeUnderSiege) return false;

    gx /= hostiles;
    gy /= hostiles;

    // Anything not already defending home is abandoned; the base outranks it.
    let defence: Operation | null = null;
    for (const op of [...this.live]) {
      if (dist2(op.gx, op.gy, home.gx, home.gy) <= HOME_RADIUS * HOME_RADIUS) {
        if (op.kind === OpKind.Intercept) defence = op;
        continue;
      }
      this.finish(op, OpState.Failed, 'recalled — the base is under attack');
    }

    if (defence) {
      // Keep it pointed at where the attackers actually are.
      defence.gx = gx;
      defence.gy = gy;
      return true;
    }

    // Sized to the incursion, not to a fixed squad: an attack by thirty is not
    // answered by six.
    const line = Math.max(4, Math.round(hostiles * 0.8));
    const armour = Math.max(2, Math.round(hostiles * 0.35));
    const op = new Operation(
      this.team, OpKind.Intercept,
      [{ role: SquadRole.Line, count: line }, { role: SquadRole.Armour, count: armour }],
      gx, gy, 'HOME GROUND', this.clock,
    );
    op.rationale = 'Base defence';
    const rally = this.assemblyPoint(gx, gy, INTERCEPT_STANDOFF);
    op.stageX = rally.gx;
    op.stageY = rally.gy;
    this.operations.push(op);
    this.log.push({
      at: world.elapsed, team: this.team, opId: op.id, name: op.name,
      event: 'opened', detail: `${hostiles} hostiles inside the base — all plans recalled`,
    });
    return true;
  }

  private considerIntercept(): void {
    const world = this.world;
    const enemy = enemyOf(this.team);

    // The worst fight currently on ground we own.
    let worst: { gx: number; gy: number; hostiles: number } | null = null;
    for (const engagement of world.engagements.list) {
      const hostiles = engagement.counts[enemy];
      if (hostiles < INTERCEPT_THRESHOLD) continue;
      if (engagement.atRisk?.team !== this.team) continue;
      if (!worst || hostiles > worst.hostiles) {
        worst = { gx: engagement.gx, gy: engagement.gy, hostiles };
      }
    }
    if (!worst) return;

    // Already covered by something of ours nearby?
    const covered = this.live.some((op) =>
      dist2(op.gx, op.gy, worst.gx, worst.gy) < 14 * 14);
    if (covered) return;

    // An interception outranks a scheduled plan, so it may retire the oldest
    // operation to make room rather than waiting for a free slot.
    if (this.live.length >= this.operationCeiling()) {
      const victim = this.live
        .filter((op) => op.kind !== OpKind.Intercept)
        .sort((a, b) => a.openedAt - b.openedAt)[0];
      if (!victim) return;
      this.finish(victim, OpState.Failed, 'recalled to meet an incursion');
    }

    const op = new Operation(
      this.team, OpKind.Intercept,
      [{ role: SquadRole.Line, count: 4 }, { role: SquadRole.Armour, count: 2 }],
      worst.gx, worst.gy, 'INCURSION', this.clock,
    );
    op.rationale = 'Reaction';
    // Meet them as a body. A short start line, because this is our own ground
    // and the enemy is already on it — but a start line all the same, or the
    // relief force arrives in the same trickle as the attack it is answering.
    const line = this.assemblyPoint(worst.gx, worst.gy, INTERCEPT_STANDOFF);
    op.stageX = line.gx;
    op.stageY = line.gy;
    this.operations.push(op);
    this.log.push({
      at: world.elapsed, team: this.team, opId: op.id, name: op.name,
      event: 'opened', detail: `${worst.hostiles} hostiles on our ground`,
    });
  }

  /**
   * Total war: everything at their headquarters, from every side, without pause.
   *
   * The playbook is a set of ways to gain an advantage, and by this point in a
   * match neither side is going to gain one — both are replacing losses as fast
   * as they take them, which is why the war has not ended. So the book is closed
   * and one plan runs instead:
   *
   *  · Nothing holds ground. Every garrison, screen and construction escort is
   *    retired and its troops go back in the pool. Ground taken but not walked
   *    through does not win a war that has already gone this long.
   *  · Several assaults on the headquarters at once, each staged on a different
   *    bearing — round the flanks and straight up the middle. One column can be
   *    met by one defence; four arriving from four directions cannot.
   *  · They are never stood down. As soon as one dies, the slot reopens and the
   *    next wave forms on the same bearing.
   *
   * Nothing here touches anyone's health or declares a winner. It is two
   * commanders deciding to finish it, which is the only ending this simulation
   * is allowed to have.
   */
  private pressTotalWar(): void {
    const world = this.world;
    const enemy = enemyOf(this.team);
    const target = this.pickStructure(enemy, (s) => (s.asBuilding()?.isHeadquarters ? 5 : 0))
      ?? this.resolveAnchor('enemyStaging');
    if (!target) return;

    // Retire anything that is standing still. There is no ground worth holding.
    for (const op of [...this.live]) {
      if (op.isStatic || op.kind === OpKind.Escort) {
        this.finish(op, OpState.Succeeded, 'total war — everything goes forward');
      }
    }

    const columns = this.live.filter((op) => !op.isStatic).length;
    const wanted = Math.min(TOTAL_WAR_COLUMNS, this.operationCeiling());
    if (columns >= wanted) return;

    /*
     * Each new column comes in on its own bearing.
     *
     * The bearing is chosen by how many columns are already committed rather
     * than by the influence map: the point is not to find the thinnest approach,
     * it is to arrive from more directions than the defence can face. The middle
     * first, then the flanks, then the rear.
     */
    const bearings = [0, Math.PI * 0.5, -Math.PI * 0.5, Math.PI * 0.85];
    const home = world.homePosition(this.team);
    const axis = Math.atan2(target.gy - home.gy, target.gx - home.gx);

    for (let i = columns; i < wanted; i++) {
      const bearing = axis + bearings[i % bearings.length] * (1 + this.traits.flankBias * 0.2);
      const stage = this.standableTile(
        target.gx - Math.cos(bearing) * TOTAL_WAR_STANDOFF,
        target.gy - Math.sin(bearing) * TOTAL_WAR_STANDOFF,
      );

      const op = new Operation(
        this.team, OpKind.Assault,
        this.scaleNeeds([
          { role: SquadRole.Armour, count: 5 },
          { role: SquadRole.Line, count: 4 },
          { role: SquadRole.Siege, count: 2 },
          { role: SquadRole.Air, count: 2 },
        ]),
        target.gx, target.gy, `TOTAL WAR ${i + 1}`, this.clock,
      );
      op.rationale = 'Total war';
      op.targetEntityId = target.entityId ?? 0;
      if (stage) { op.stageX = stage.gx; op.stageY = stage.gy; }
      this.operations.push(op);
      this.log.push({
        at: world.elapsed, team: this.team, opId: op.id, name: op.name,
        event: 'opened', detail: 'total war — converging on their headquarters',
      });
    }
  }

  /** Nearest tile a ground unit can stand on, clamped inside the map. */
  private standableTile(gx: number, gy: number): { gx: number; gy: number } | null {
    const size = this.world.map.size;
    const x = Math.round(clamp(gx, 2, size - 3));
    const y = Math.round(clamp(gy, 2, size - 3));
    if (this.world.nav.passable(x, y, MoveClass.Ground)) return { gx: x, gy: y };
    const spot = this.world.nav.nearestPassable(x, y, MoveClass.Ground, 12);
    return spot ? { gx: spot.x, gy: spot.y } : null;
  }

  // --- Play selection --------------------------------------------------------

  private considerPlay(forcedPlayId: string | null): void {
    if (this.live.length >= this.operationCeiling()) return;

    const situation = this.readSituation();
    const forced = forcedPlayId ? PLAY_BY_ID.get(forcedPlayId) ?? null : null;
    const play = forced ?? choosePlay(
      situation,
      () => this.rng.next(),
      new Set(this.recentPlays.slice(-2)),
    );
    if (!play) return;

    this.currentPlay = play;
    this.recentPlays.push(play.id);
    if (this.recentPlays.length > 6) this.recentPlays.shift();

    for (const step of play.steps) {
      if (this.live.length >= this.operationCeiling()) break;
      const op = this.openOperation(step, play);
      if (op) this.operations.push(op);
    }
  }

  /** Reduce the board to the handful of facts a play cares about. */
  private readSituation(): Situation {
    const world = this.world;
    const enemy = enemyOf(this.team);

    const ours = world.unitCount(this.team);
    const theirs = world.unitCount(enemy);
    const ourIncome = world.economy.ledger(this.team).income;
    const theirIncome = world.economy.ledger(enemy).income;

    const crossing = this.chokepoint();
    let crossingOurs = 0;
    if (crossing) {
      for (const unit of world.unitsOf(this.team)) {
        if (dist2(unit.gx, unit.gy, crossing.gx, crossing.gy) < 12 * 12) crossingOurs++;
      }
    }

    let aircraft = 0;
    for (const unit of world.unitsOf(this.team)) if (unit.isAirborne) aircraft++;

    let underAttack = false;
    for (const engagement of world.engagements.list) {
      if (engagement.counts[enemy] > 0 && engagement.atRisk?.team === this.team) {
        underAttack = true;
        break;
      }
    }

    /*
     * How dug in they are: their forward works, weighted so guns count for more
     * than concrete. A wall costs an attacker time; a turret costs it troops.
     */
    const enemyHome = world.homePosition(enemy);
    let fortification = 0;
    for (const structure of world.structuresOf(enemy)) {
      if (!structure.alive) continue;
      const isBarrier = structure.def.id === 'wall' || structure.def.id === 'gate'
        || structure.def.id === 'barbedWire';
      if (!structure.def.weapon && !isBarrier) continue;
      // Only what stands between us and them. Guns ringing their headquarters
      // are the last problem of the match, not the reason it has stalled.
      const forward = dist2(structure.centreX, structure.centreY, enemyHome.gx, enemyHome.gy)
        > FORWARD_WORKS_RADIUS ** 2;
      if (!forward) continue;
      fortification += structure.def.weapon ? 2 : 1;
    }

    return {
      strength: ours / Math.max(1, ours + theirs),
      economy: ourIncome / Math.max(1, ourIncome + theirIncome),
      enemyFortified: Math.min(1, fortification / FORTIFIED_LINE),
      outpostsHeld: world.outpostsHeld(this.team),
      outpostsTotal: world.outposts.length,
      underAttack,
      hasChokepoint: crossing !== null,
      chokepointOpen: crossing !== null && crossingOurs < 3,
      reachableTargets: world.structuresOf(enemy).length,
      tech: world.research.completedCount(this.team) / 13,
      aircraft,
    };
  }

  // --- Opening operations ----------------------------------------------------

  /** How many operations this army is big enough to actually run at once. */
  private operationCeiling(): number {
    const army = this.world.unitsOf(this.team).length;
    return Math.min(MAX_OPERATIONS_CAP, MIN_OPERATIONS + Math.floor(army / 26));
  }

  /**
   * Grow a play's squad requirements to match the army that has to fill them.
   *
   * The playbook is written at one scale — a line of four, a pair of engineers
   * — because that reads as doctrine. Multiplying it here keeps the shape of
   * every plan intact while letting a large army commit at its real weight.
   */
  /**
   * Size the two halves of a manoeuvre to this general's taste.
   *
   * The play is written at an even split. A general who holds back half the army
   * to fix the enemy fights a visibly different war from one who leaves a third
   * and swings with everything else, and that difference is a large part of why
   * two matches on the same map no longer look the same.
   */
  private splitNeeds(step: PlayStep): readonly SquadNeed[] {
    if (!step.share) return step.needs;
    const written = step.share === 'anvil' ? 0.4 : 0.6;
    const wanted = step.share === 'anvil'
      ? this.traits.anvilShare
      : 1 - this.traits.anvilShare;
    const scale = wanted / written;
    return step.needs.map((need) => ({
      ...need,
      count: Math.max(1, Math.round(need.count * scale)),
    }));
  }

  private scaleNeeds(needs: readonly SquadNeed[]): SquadNeed[] {
    const army = this.world.unitsOf(this.team).length;
    const scale = clamp(army / BASELINE_ARMY, 1, MAX_SQUAD_SCALE);

    /*
     * Aircraft are the one class a side may simply never build — no airfield,
     * no helipad, a doctrine that went all in on armour. An operation that
     * keeps a slot open for a plane that does not exist sits under strength
     * until it times out, so the requirement is dropped rather than waited on.
     */
    const hasAir = this.world.unitsOf(this.team).some((u) => u.isAirborne);
    const usable = hasAir ? needs : needs.filter((n) => n.role !== SquadRole.Air);

    if (scale <= 1) return [...usable];
    return usable.map((need) => ({ ...need, count: Math.round(need.count * scale) }));
  }

  private openOperation(step: PlayStep, play: Play): Operation | null {
    const spot = this.resolveAnchor(step.anchor);
    if (!spot) return null;

    // One operation per objective; two plans on the same tile is one plan.
    const duplicate = this.live.some((op) =>
      op.kind === step.kind && dist2(op.gx, op.gy, spot.gx, spot.gy) < 10 * 10);
    if (duplicate) return null;

    // And no single kind may crowd out the others. Four screens is not a plan,
    // it is a side that has forgotten how to attack.
    const sameKind = this.live.filter((op) => op.kind === step.kind).length;
    if (sameKind >= MAX_SAME_KIND) return null;

    const op = new Operation(
      this.team, step.kind, this.scaleNeeds(this.splitNeeds(step)), spot.gx, spot.gy,
      step.label, this.clock,
    );
    op.targetEntityId = spot.entityId ?? 0;
    op.rationale = play.name;

    /*
     * Attacking operations form up short of the objective; holding ones do not.
     *
     * An anchor that has already chosen a bearing — the hammer's weak lane —
     * keeps it. Overwriting it with the default standoff, which sits on the
     * straight line home, would put the flanking force back on the direct axis
     * and undo the whole manoeuvre.
     */
    if (!op.isStatic) {
      const line = spot.stageX !== undefined && spot.stageY !== undefined
        ? { gx: spot.stageX, gy: spot.stageY }
        : this.assemblyPoint(spot.gx, spot.gy);
      op.stageX = line.gx;
      op.stageY = line.gy;
    }

    this.log.push({
      at: this.world.elapsed, team: this.team, opId: op.id, name: op.name,
      event: 'opened', detail: `${play.name} — wants ${op.wanted}`,
    });
    return op;
  }

  /**
   * A crossing to work with — preferring one no other operation has taken.
   *
   * This always returned the nearest chokepoint, so every plan anchored on
   * "the crossing" piled onto the same bridge and a map with two of them was
   * fought as though it had one. Attacking both at once is a genuinely
   * different and better plan: it splits the defence and it is the behaviour
   * worth encouraging, so a second operation now reaches for the second
   * bridge instead of reinforcing the queue at the first.
   *
   * Falls back to the nearest when every crossing is already spoken for, since
   * a plan with no ground is worse than two plans sharing it.
   */
  private chokepoint(): { gx: number; gy: number } | null {
    /*
     * Natural crossings only.
     *
     * Anchoring these plays on the fortification planner's synthetic frontiers
     * as well gave every map — including open ground with nothing to deny —
     * somewhere to stand and hold. Both sides took it: the share of the army
     * standing still went from 27% to 42% and decisive matches fell from seven
     * in eight to four, with the median length going from fourteen minutes to
     * the time limit. A side should hold ground the terrain makes worth
     * holding, and otherwise go and fight. The planner still decides where
     * defences go once a crossing is genuinely held.
     */
    const points = this.world.chokepoints;
    if (points.length === 0) return null;
    const home = this.world.homePosition(this.team);

    const taken = (gx: number, gy: number): boolean => this.live.some(
      (op) => dist2(op.gx, op.gy, gx, gy) < 12 * 12,
    );

    // Prefer a crossing no other operation has taken, so a two-bridge map is
    // attacked at both bridges rather than queueing at one.
    let best: { gx: number; gy: number } | null = null;
    let bestD2 = Infinity;
    for (const point of points) {
      if (taken(point.gx, point.gy)) continue;
      const d2 = dist2(point.gx, point.gy, home.gx, home.gy);
      if (d2 < bestD2) { bestD2 = d2; best = point; }
    }
    if (best) return best;

    let fallback = points[0];
    let fallbackD2 = Infinity;
    for (const point of points) {
      const d2 = dist2(point.gx, point.gy, home.gx, home.gy);
      if (d2 < fallbackD2) { fallbackD2 = d2; fallback = point; }
    }
    return { gx: fallback.gx, gy: fallback.gy };
  }

  /** Turn a play's symbolic anchor into real ground. */
  private resolveAnchor(
    anchor: PlayStep['anchor'],
  ): {
    gx: number; gy: number; entityId?: number;
    /** Where this operation forms up, when the anchor has an opinion about it. */
    stageX?: number; stageY?: number;
  } | null {
    const world = this.world;
    const enemy = enemyOf(this.team);
    const home = world.homePosition(this.team);
    const enemyHome = world.homePosition(enemy);

    switch (anchor) {
      case 'chokepoint':
        return this.chokepoint();

      case 'nearestOutpost': {
        let best: { gx: number; gy: number } | null = null;
        let bestD2 = Infinity;
        for (const point of world.outposts) {
          if (point.owner === this.team) continue;
          const d2 = dist2(point.centreX, point.centreY, home.gx, home.gy);
          if (d2 < bestD2) { bestD2 = d2; best = { gx: point.centreX, gy: point.centreY }; }
        }
        return best;
      }

      case 'enemyOutpost': {
        for (const point of world.outposts) {
          if (point.owner === enemy) return { gx: point.centreX, gy: point.centreY };
        }
        // None held by them: take anything neutral instead.
        for (const point of world.outposts) {
          if (point.owner === null) return { gx: point.centreX, gy: point.centreY };
        }
        return null;
      }

      /*
       * Once the war has gone total, every attack goes for the throat.
       *
       * Rigs and factories are the right targets while a war is still about
       * attrition, but a side that has already won the field keeps grinding
       * outbuildings while the one structure that decides the match stands
       * untouched — measured as a match still running at thirty-five minutes
       * with ninety-nine units against twenty-five. There is no timer forcing
       * an ending any more, so the commanders have to want one.
       */
      case 'enemyEconomy':
        return this.escalatedTarget(enemy)
          ?? this.pickStructure(enemy, (s) => (s.asBuilding()?.incomeMultiplier ? 3 : 0));

      case 'enemyProduction':
        return this.escalatedTarget(enemy)
          ?? this.pickStructure(enemy, (s) => (s.asBuilding()?.produces?.length ? 3 : 0));

      case 'enemyHeadquarters':
        return this.pickStructure(enemy, (s) => (s.asBuilding()?.isHeadquarters ? 5 : 0));

      case 'enemyStaging': {
        const mass = world.centreOfMass(enemy);
        return mass ? { gx: mass.gx, gy: mass.gy } : null;
      }

      case 'ownBase':
        return { gx: home.gx, gy: home.gy };

      case 'ownThreat': {
        // The worst fight currently happening on ground we own.
        for (const engagement of world.engagements.list) {
          if (engagement.atRisk?.team === this.team) {
            return { gx: engagement.gx, gy: engagement.gy };
          }
        }
        return { gx: (home.gx * 2 + enemyHome.gx) / 3, gy: (home.gy * 2 + enemyHome.gy) / 3 };
      }

      /*
       * The hammer. Objective is the enemy's main body; the start line is on
       * whichever bearing around it the influence map says is thinnest.
       *
       * This used to pick a side with a coin flip and aim at empty ground wide
       * of the enemy base — so the "flank" was a detour that attacked nothing,
       * and half the time it was a detour into the enemy's strength. Attacking
       * the main force from a bearing it is not facing is what a flank is;
       * knowing which bearing that is takes a map of where they are strong.
       */
      case 'flank': {
        const mass = world.centreOfMass(enemy);
        const target = mass ?? { gx: enemyHome.gx, gy: enemyHome.gy };
        const line = this.weakestApproach(target.gx, target.gy);
        if (!line) return null;
        return {
          gx: target.gx, gy: target.gy,
          stageX: line.gx, stageY: line.gy,
        };
      }

      /*
       * The anvil. Short of the enemy's main body on the direct axis, outside
       * the reach of most of what it is standing in front of.
       *
       * Its job is to be a problem the enemy cannot ignore while the hammer
       * walks round — so it must be close enough to fix them in place and far
       * enough not to be destroyed doing it.
       */
      /*
       * Their line — and specifically the guns holding it up.
       *
       * A bombing campaign against a fortified front should hit the thing that
       * makes the front expensive, which is the emplacements, not the concrete.
       * Killing a turret opens a breach; killing a wall segment makes a doorway
       * the next turret still covers. Barrier is the fallback when the guns are
       * already gone.
       */
      case 'enemyFortification': {
        const works = world.structuresOf(enemy).filter((s) => {
          if (!s.alive) return false;
          const barrier = s.def.id === 'wall' || s.def.id === 'gate' || s.def.id === 'barbedWire';
          if (!s.def.weapon && !barrier) return false;
          return dist2(s.centreX, s.centreY, enemyHome.gx, enemyHome.gy)
            > FORWARD_WORKS_RADIUS ** 2;
        });
        if (works.length === 0) return null;

        // The densest part of the line, so the strike lands where a breach is
        // worth having rather than on an isolated outlying post.
        let best: Structure | null = null;
        let bestScore = -Infinity;
        for (const candidate of works) {
          let neighbours = 0;
          for (const other of works) {
            if (dist2(other.centreX, other.centreY, candidate.centreX, candidate.centreY) < 12 * 12) {
              neighbours++;
            }
          }
          const score = neighbours + (candidate.def.weapon ? 6 : 0);
          if (score > bestScore) { bestScore = score; best = candidate; }
        }
        if (!best) return null;
        return { gx: best.centreX, gy: best.centreY, entityId: best.id };
      }

      case 'enemyFront': {
        const mass = world.centreOfMass(enemy) ?? enemyHome;
        const dx = mass.gx - home.gx;
        const dy = mass.gy - home.gy;
        const length = Math.hypot(dx, dy) || 1;
        const back = Math.min(ANVIL_STANDOFF, length * 0.4);
        return {
          gx: clamp(mass.gx - (dx / length) * back, 3, world.map.size - 4),
          gy: clamp(mass.gy - (dy / length) * back, 3, world.map.size - 4),
        };
      }
    }
  }

  /**
   * The headquarters, but only once the war is total and we hold the field.
   *
   * Gated on both, so a side that is losing does not throw itself at the one
   * building the enemy defends hardest — that is how a comeback becomes a rout.
   */
  private escalatedTarget(
    enemy: TeamId,
  ): { gx: number; gy: number; entityId: number } | null {
    if (this.world.escalation < 0.5) return null;
    const ours = this.world.unitsOf(this.team).length;
    const theirs = this.world.unitsOf(enemy).length;
    if (ours < theirs) return null;
    return this.pickStructure(enemy, (s) => (s.asBuilding()?.isHeadquarters ? 5 : 0));
  }

  private pickStructure(
    team: TeamId, value: (s: Structure) => number,
  ): { gx: number; gy: number; entityId: number } | null {
    let best: Structure | null = null;
    let bestScore = 0;
    for (const s of this.world.structuresOf(team)) {
      if (!s.alive) continue;
      const score = value(s);
      if (score > bestScore) { bestScore = score; best = s; }
    }
    if (!best) return null;
    return { gx: best.centreX, gy: best.centreY, entityId: best.id };
  }

  // --- Assignment ------------------------------------------------------------

  /** Fill operations from whatever is unassigned, nearest and best-suited first. */
  private assignUnits(): void {
    const free: Unit[] = [];
    for (const unit of this.world.unitsOf(this.team)) {
      if (!unit.alive || unit.selfDirected || this.assignment.has(unit.id)) continue;
      /*
       * A marksman is never spare bodies.
       *
       * Its long weapon makes it read as `SquadRole.Siege` to `roleForDef`, so
       * without this it is the first thing dealt into an assault and marched at
       * the enemy base — which is the exact behaviour the unit exists to not
       * have. It picks its own ground; see `MarksmanUnit`.
       */
      if (unit.def.kind === EntityKind.Infantry
        && (unit.def as { overwatch?: boolean }).overwatch === true) continue;
      free.push(unit);
    }
    if (free.length === 0) return;

    // Forming operations first: half-filled plans are worse than fewer plans.
    const hungry = this.live
      .filter((op) => op.members.size < op.wanted)
      .sort((a, b) => a.state - b.state || a.openedAt - b.openedAt);

    for (const op of hungry) {
      const shortfall = this.shortfallByRole(op);

      for (const [role, missing] of shortfall) {
        let remaining = missing;
        if (remaining <= 0) continue;

        const candidates = free
          .filter((unit) => roleOf(unit) === role && this.canReach(unit, op))
          .sort((a, b) =>
            dist2(a.gx, a.gy, op.stageX, op.stageY) - dist2(b.gx, b.gy, op.stageX, op.stageY));

        for (const unit of candidates) {
          if (remaining <= 0) break;
          this.assign(unit, op);
          free.splice(free.indexOf(unit), 1);
          remaining--;
        }
      }
    }

    this.reinforce(free);
  }

  /**
   * Everything still without a job joins the nearest plan already under way.
   *
   * A play is written at one shape — a line of four, two guns — and once those
   * slots are full the rest of the army has nothing written for it. Measured on
   * a hundred-unit side: a third of all unit-time spent standing in its own
   * base with no operation and no target, which is exactly what "the whole army
   * is not moving" looks like from the outside. Surplus troops now reinforce
   * the operations that exist instead of waiting for one shaped to fit them.
   */
  private reinforce(free: readonly Unit[]): void {
    if (free.length === 0) return;

    const army = this.world.unitsOf(this.team).length;
    const claimLimit = Math.floor(army * MAX_ARMY_CLAIM);
    const targets = this.live.filter((op) => op.isLive);
    if (targets.length === 0) return;

    for (const unit of free) {
      // Engineers build; they are dealt out by need, never as spare bodies.
      if (roleOf(unit) === SquadRole.Engineer) continue;

      /*
       * A soldier standing still is always worth taking, cap or no cap.
       *
       * The claim limit exists so the controller keeps troops for base defence
       * and capture parties — but it was applied to everyone, so once it was
       * reached the remainder had no operation to belong to and simply stood
       * around. Parking them at a rally point instead only moved the crowd.
       * A unit that is already fighting or already walking somewhere is left
       * for the controller; one doing nothing joins a plan regardless.
       */
      const doingSomething = unit.target !== null || unit.hasMoveGoal;
      if (doingSomething && this.assignment.size >= claimLimit) continue;

      /*
       * An aircraft is a striking asset, not a sentry.
       *
       * Spare aircraft were being reinforced into whichever operation happened
       * to be nearest, which is nearly always the garrison sitting on the
       * home-side objective — so a squadron of fighters and bombers would
       * circle a research post that was already behind a locked bridge and
       * ringed with anti-air, while the enemy went untouched. They now take
       * offensive work whenever any exists, and only fall back to a static
       * operation when there is genuinely nothing to attack.
       */
      /*
       * Spare troops go where there is fighting.
       *
       * Reinforcing the nearest operation sent them to whichever plan happened
       * to be closest, which is nearly always the garrison sitting on friendly
       * ground behind the line — so a quiet position released its surplus and
       * was handed the same troops back on the next pass while the side was
       * being pressed somewhere else. A position with no enemy near it is not
       * a destination for reinforcements; it already has its token garrison.
       */
      const useful = targets.filter((op) =>
        !op.isStatic || this.enemyNear(op.gx, op.gy, CONTACT_RADIUS));
      const offensive = unit.isAirborne
        ? useful.filter((op) => !op.isStatic)
        : useful;
      const pool = offensive.length > 0 ? offensive
        : useful.length > 0 ? useful
        : targets;

      let best: Operation | null = null;
      let bestScore = Infinity;
      for (const op of pool) {
        const capacity = Math.max(1, op.wanted * REINFORCE_OVERFILL);
        if (op.members.size >= capacity) continue;
        if (!this.canReach(unit, op)) continue;
        // Nearest wins, but a plan that is already crowded is less attractive
        // than an emptier one a little further away.
        const fullness = 1 + op.members.size / capacity;
        const score = dist2(unit.gx, unit.gy, op.stageX, op.stageY) * fullness;
        if (score < bestScore) { bestScore = score; best = op; }
      }
      if (best) this.assign(unit, best);
    }
  }

  private shortfallByRole(op: Operation): Map<SquadRole, number> {
    const have = new Map<SquadRole, number>();
    for (const id of op.members) {
      const unit = this.unitById(id);
      if (!unit) continue;
      const role = roleOf(unit);
      have.set(role, (have.get(role) ?? 0) + 1);
    }

    const missing = new Map<SquadRole, number>();
    for (const need of op.needs) {
      missing.set(need.role, need.count - (have.get(need.role) ?? 0));
    }
    return missing;
  }

  private assign(unit: Unit, op: Operation): void {
    op.members.add(unit.id);
    this.assignment.set(unit.id, op.id);
  }

  private unitById(id: number): Unit | null {
    for (const unit of this.world.unitsOf(this.team)) {
      if (unit.id === id) return unit;
    }
    return null;
  }

  /** What the operations collectively still want, so production can answer. */
  demand(): Map<SquadRole, number> {
    const total = new Map<SquadRole, number>();
    for (const op of this.live) {
      for (const [role, missing] of this.shortfallByRole(op)) {
        if (missing > 0) total.set(role, (total.get(role) ?? 0) + missing);
      }
    }
    return total;
  }

  // --- Running ---------------------------------------------------------------

  private runOperation(op: Operation): void {
    const members = this.membersOf(op);

    if (members.length === 0 && op.state !== OpState.Forming) {
      this.finish(op, OpState.Failed, 'force destroyed');
      return;
    }

    switch (op.state) {
      case OpState.Forming: {
        if (members.length >= Math.max(1, Math.ceil(op.wanted * COMMIT_FRACTION))) {
          op.setState(OpState.Moving, this.clock);
          this.note(op, 'formed', `${members.length} of ${op.wanted}`);
        } else if (op.inState(this.clock) > FORMING_TIMEOUT) {
          if (members.length > 0) {
            // Go with what showed up rather than waiting forever.
            op.setState(OpState.Moving, this.clock);
            this.note(op, 'moving', `committed understrength (${members.length})`);
          } else {
            this.finish(op, OpState.Failed, 'nobody available');
          }
        }
        this.march(members, op.stageX, op.stageY, 0);
        break;
      }

      /*
       * The march to the start line, and the decision to go in.
       *
       * A static operation has no start line — its objective is the ground it
       * is standing on — so it releases everyone on arrival. An attack waits:
       * it goes when nearly all of its force is assembled, or when it has
       * waited long enough that waiting longer costs more than going in light.
       */
      case OpState.Moving: {
        const line = op.isStatic ? { gx: op.gx, gy: op.gy }
          : { gx: op.stageX, gy: op.stageY };
        this.march(members, line.gx, line.gy, 1);

        const onLine = members.filter((unit) =>
          dist2(unit.gx, unit.gy, line.gx, line.gy) <= ASSEMBLY_RADIUS * ASSEMBLY_RADIUS);
        /*
         * Measured against the strength the plan asked for, not against
         * everyone currently on the books.
         *
         * Production keeps assigning fresh troops to an operation that is still
         * forming up, so a threshold of "85% of the members" rises every time
         * one is added and the force can never satisfy it — it marches, waits
         * out its timer, and goes in from wherever it happens to be standing.
         */
        /*
         * How much of the force has to be up before it goes in — the general's
         * own answer, not a constant.
         *
         * A bold general goes in at three-fifths strength and a cautious one
         * waits for nine-tenths, so the two sides of a match stop committing on
         * the same tick. Never below `MIN_WAVE`: "aggressive" is a temperament,
         * not a licence to attack one unit at a time.
         */
        // Total war goes in with whatever has formed up. A wave held back for
        // stragglers is a wave not attacking, and attacking constantly is the
        // whole instruction.
        const strike = this.world.totalWar
          ? TOTAL_WAR_STRIKE
          : STRIKE_FRACTION - this.traits.aggression * AGGRESSION_SWING;
        const needed = op.isStatic ? 1 : Math.max(
          MIN_WAVE,
          Math.ceil(Math.min(members.length, op.wanted) * strike),
        );
        const waited = op.inState(this.clock);
        const goLight = waited > ASSEMBLY_TIMEOUT && onLine.length >= MIN_WAVE;

        if (onLine.length >= needed || goLight || op.isStatic) {
          op.setState(OpState.Executing, this.clock);
          /*
           * Only the troops actually on the start line go in.
           *
           * Committing every member the moment the operation stepped off was
           * the whole bug wearing a different hat: the ones still leaving the
           * base were released too, so the "wave" was a sixty-tile column and
           * the assembly area had achieved nothing. Whoever is late stays
           * uncommitted and goes in with the next wave, which is exactly what
           * the next wave is for.
           */
          const going = onLine.length > 0 ? onLine : members;
          this.commitWave(op, going,
            goLight ? `waited ${Math.round(waited)}s — going in with ${going.length}`
              : `${going.length} of ${members.length} on the start line`);
        } else if (waited > ASSEMBLY_TIMEOUT * 2) {
          // Twice the window and not even a wave's worth has arrived: the
          // ground is unreachable or the force was destroyed on the way. Say so
          // and free the troops, rather than sending them in a few at a time.
          this.finish(op, OpState.Failed, 'never made the start line');
        }
        break;
      }

      case OpState.Executing:
        this.execute(op, this.releaseReinforcements(op, members));
        break;

      default:
        break;
    }
  }

  /**
   * Hold late arrivals on the start line until they are a wave, then send them.
   *
   * This is the half of the fix that matters most, because reinforcement is
   * continuous: production keeps delivering into an operation that is already
   * fighting, and every one of those units used to set off alone the instant it
   * was assigned. That is the tank that drives in, dies, and is followed by the
   * next tank — one unit at a time, forever, however large the army.
   *
   * A follow-up wave goes in when it is big enough to be worth sending, when it
   * has waited too long to be worth holding, or the moment the wave ahead of it
   * has been destroyed and there is nobody left in the fight.
   *
   * Garrisons are exempt: a hold has no start line, and a soldier arriving at
   * friendly ground it is meant to stand on is already where it belongs.
   *
   * @returns the members cleared to fight this tick.
   */
  private releaseReinforcements(op: Operation, members: readonly Unit[]): Unit[] {
    if (op.isStatic) {
      for (const unit of members) op.committed.add(unit.id);
      return [...members];
    }

    const committed: Unit[] = [];
    const waiting: Unit[] = [];
    for (const unit of members) {
      if (op.committed.has(unit.id)) committed.push(unit);
      else waiting.push(unit);
    }
    if (waiting.length === 0) return committed;

    this.march(waiting, op.stageX, op.stageY, 1);

    const onLine = this.countAt(waiting, op.stageX, op.stageY);
    const wave = Math.max(MIN_WAVE, Math.ceil(op.wanted * 0.3));
    const held = this.clock - op.waveOpenedAt;

    const strongEnough = onLine >= wave;
    const heldTooLong = held > ASSEMBLY_TIMEOUT && onLine >= 2;
    const nobodyLeft = committed.length === 0 && onLine >= 1;

    if (strongEnough || heldTooLong || nobodyLeft) {
      const going = strongEnough || heldTooLong
        ? waiting.filter((unit) =>
          dist2(unit.gx, unit.gy, op.stageX, op.stageY)
            <= ASSEMBLY_RADIUS * ASSEMBLY_RADIUS)
        : waiting;
      this.commitWave(op, going,
        nobodyLeft && !strongEnough ? 'the first wave is gone'
          : strongEnough ? 'follow-up wave assembled'
            : `held ${Math.round(held)}s`);
      committed.push(...going);
    }
    return committed;
  }

  private execute(op: Operation, members: readonly Unit[]): void {
    switch (op.kind) {
      case OpKind.Hold:
      case OpKind.Screen: {
        /*
         * Hold the ground as a perimeter, not as a pile.
         *
         * Every member was sent to the same tile, so a garrison arrived as a
         * heap of tanks sitting on top of each other — which reads as a broken
         * crowd standing about rather than a position being held, and puts the
         * whole force inside one artillery splash. Each member takes its own
         * station on a ring facing the enemy, so the position looks held and
         * covers more ground than a single tile.
         *
         * Never clear targets: a garrison that will not shoot is not a
         * garrison.
         */
        const enemyHome = this.world.homePosition(enemyOf(this.team));
        const facing = Math.atan2(enemyHome.gy - op.gy, enemyHome.gx - op.gx);
        let slot = 0;
        for (const unit of members) {
          const station = this.perimeterStation(op, facing, slot++, members.length);
          if (unit.target) continue;
          const off = dist2(unit.gx, unit.gy, station.gx, station.gy) > GARRISON_SLOP ** 2;
          if (off && !unit.hasMoveGoal) this.walkTo(unit, station.gx, station.gy, 0);
        }
        /*
         * Static operations have to be able to end.
         *
         * A screen had no completion test at all, so every one ever opened ran
         * for the rest of the match and permanently occupied one of four
         * operation slots. Observed live: one side holding four simultaneous
         * SCREENs and nothing else — structurally unable to attack again,
         * because there was no slot left to attack with.
         *
         * A screen is a temporary posture: it ends when the approach it was
         * covering goes quiet. A hold is a commitment, so it lasts far longer,
         * but it too gives the slot back eventually.
         */
        /*
         * Ground that has gone quiet does not need an army standing on it.
         *
         * A hold kept every soldier assigned to it for as long as it ran, so a
         * crossing that had already been won tied up a third of the army doing
         * nothing while the rest of the map went unfought. A secured position
         * keeps a token garrison and releases the remainder to be given a new
         * job — and it releases aircraft first, since a fighter circling over
         * a quiet, turret-covered position is the single most wasted unit on
         * the board.
         */
        if (!this.enemyNear(op.gx, op.gy, 16)
          && op.inState(this.clock) > GARRISON_QUIET
          && members.length > TOKEN_GARRISON) {
          const surplus = [...members].sort(
            (x, y) => Number(y.isAirborne) - Number(x.isAirborne),
          );
          for (const unit of surplus.slice(0, members.length - TOKEN_GARRISON)) {
            this.releaseMember(op, unit);
          }
          this.note(op, 'moving',
            `position secure — ${members.length - TOKEN_GARRISON} released`);
        }

        if (op.kind === OpKind.Screen) {
          const quiet = !this.enemyNear(op.gx, op.gy, 18);
          if (quiet && op.inState(this.clock) > SCREEN_QUIET_TIMEOUT) {
            this.finish(op, OpState.Succeeded, 'approach clear');
          } else if (op.age(this.clock) > SCREEN_MAX_LIFE) {
            this.finish(op, OpState.Succeeded, 'screen relieved');
          }
        } else if (op.age(this.clock) > HOLD_MAX_LIFE) {
          this.finish(op, OpState.Succeeded, 'position held');
        }
        break;
      }

      case OpKind.Assault:
      case OpKind.Raid:
      case OpKind.Airstrike: {
        const named = op.targetEntityId
          ? this.world.structureById(op.targetEntityId)
          : null;
        if (op.targetEntityId !== 0 && (!named || !named.alive)) {
          this.finish(op, OpState.Succeeded, 'objective destroyed');
          return;
        }

        /*
         * An attack on a place needs something at the place to attack.
         *
         * Half the playbook aims at ground rather than at a building — a
         * flank, a crossing, the enemy's side of the map — so the operation
         * carries a position and no target entity. Troops walked to the spot,
         * found nothing to shoot, and stood on it: measured at 43% of all idle
         * time, and it stayed 43% when I fixed the closing distance, because
         * the closing code only ran when a target already existed. Whatever is
         * hostile and nearest the objective becomes the target; if the ground
         * is genuinely empty the operation is over and its troops are freed.
         */
        const target = named ?? this.nearestHostileNear(op.gx, op.gy, OBJECTIVE_SWEEP);
        if (!target) {
          this.finish(op, OpState.Succeeded, 'objective clear');
          return;
        }
        /*
         * Attack as a body, not as a queue.
         *
         * Reinforcements join an operation that is already under way, and each
         * one used to set off for the objective the moment it was assigned —
         * so a plan that looked like a massed assault arrived as a column of
         * single units walking into a prepared position one at a time and
         * dying there. A unit that has lost the group now regroups on it
         * first; only troops with company press forward.
         *
         * Aircraft are exempt: they outrun every ground formation by design,
         * and holding them to the infantry's pace wastes what they are for.
         */
        /*
         * Break off when beaten, rather than feeding the same squad in.
         *
         * The squad compares itself to what is actually around it every pass.
         * Outmatched, it falls back to its own start line for a while: the
         * enemy follows, strings itself out doing so, and stops being the solid
         * line that made the fight unwinnable. Then the squad turns round.
         *
         * A bold general holds on longer than a cautious one — the ratio is
         * divided by aggression, so this is also one of the things that stops
         * the two sides breaking off at the same instant.
         */
        /*
         * Nobody gives ground in total war.
         *
         * Elastic defence is how a losing squad survives to fight better later,
         * and by this point there is no later worth saving it for. A withdrawal
         * now just hands the enemy time to rebuild the works the column was sent
         * to break, so the columns go in and stay in until one side is gone.
         */
        if (!this.world.totalWar && this.clock >= op.withdrawUntil && members.length > 0) {
          const centre = this.centreOfMass(members);
          if (centre) {
            const ours = this.localPower(members, centre.gx, centre.gy);
            const theirs = this.hostilePower(centre.gx, centre.gy);
            const breakingPoint = RETREAT_RATIO / Math.max(0.4, this.traits.aggression);
            if (ours > 0 && theirs > ours * breakingPoint) {
              op.withdrawUntil = this.clock + RETREAT_TIME;
              const screened = this.world.raiseTacticalSmoke(members);
              this.note(op, 'moving',
                `outmatched ${theirs.toFixed(0)} to ${ours.toFixed(0)} — `
                + `${screened > 0 ? `smoke out, ${screened} covered` : 'giving ground'}`);
            }
          }
        }

        if (this.clock < op.withdrawUntil) {
          // Falling back on the start line, in formation. Nothing clears their
          // targets: a withdrawal under fire still shoots at what follows it.
          this.march(members, op.stageX, op.stageY, 1);
          break;
        }

        const anchor = this.centreOfMass(members);
        // The advance from the start line is a march too. Without this the
        // wave leaves as one body and arrives as a queue, because the fast
        // half closes on the objective while the slow half is still walking.
        for (const unit of this.advanceTogether(members, target.centreX, target.centreY)) {
          if (target && target.alive) {
            const weapon = unit.def.weapon;
            const inRange = weapon
              && dist2(unit.gx, unit.gy, target.centreX, target.centreY)
                <= weapon.range * weapon.range;
            if (inRange) { unit.target = target; continue; }

            /*
             * Close to firing range, not to "near enough".
             *
             * Movement stopped once a unit was within the seven-tile arrival
             * radius of the objective — but a rifle reaches 6.5 tiles, a
             * carbine 5.5 and a sidearm 4.5, so troops arrived, halted just
             * outside their own weapon range and stood there for the rest of
             * the operation. Measured across three matches, this was 43% of
             * all idle time: an assault that had reached the objective and
             * then declined to shoot it.
             */
            if (weapon && !unit.hasMoveGoal) {
              this.closeOn(unit, target.centreX, target.centreY, weapon.range * 0.7);
              continue;
            }
          }

          /*
           * Regroup only when there is nothing to fight.
           *
           * Keeping a straggler with its squad is right on the approach and
           * badly wrong in contact: the first version of this rule turned a
           * tank that had outrun its infantry around and marched it away from
           * an enemy standing in front of it, and pulled troops out of a
           * firefight to walk back to an average position. A unit that can see
           * a target engages it — cohesion is for the march, never for the
           * fight.
           */
          const engaged = unit.target !== null
            || this.enemyNear(unit.gx, unit.gy, CONTACT_RADIUS);

          /*
           * Aircraft form up with each other, not with the infantry.
           *
           * Exempting them from cohesion entirely stopped them being paced to
           * a walking column, but it also meant each one left for the target
           * the moment it rolled off the pad — so an air wing that should
           * arrive as a strike went in one aircraft at a time and was shot
           * down piecemeal. They gather into a flight first, judged only
           * against the other aircraft on the operation and over a wider
           * radius, because a formation of aircraft is spread across more sky
           * than a squad is across ground.
           *
           * The flight is only the aircraft that can currently fight. Counting
           * the ones rearming — which are sitting on the airfield, and which
           * refuse movement orders anyway — pinned the formation's centre of
           * mass to the runway, and produced the failure this whole rule was
           * supposed to prevent, in a worse form: an armed aircraft would set
           * off for the objective, lose its companions to the reload cycle,
           * turn back to form up over its own base, and repeat that for the
           * entire match. Measured on one seed, the median aircraft never got
           * further than 41 tiles from home on a map whose bases are 97 apart,
           * and the air force held a target 6% of the time.
           */
          if (!engaged && unit.isAirborne && !unit.hasMoveGoal) {
            const flight = members.filter((m) => m.isAirborne && m.isCombatReady);
            if (flight.length >= AIR_FLIGHT_MIN) {
              const formed = this.friendsNear(unit, flight, AIR_COHESION_RADIUS);
              if (formed < AIR_FLIGHT_MIN - 1) {
                const lead = this.centreOfMass(flight);
                /*
                 * And they gather *forward*, not wherever they happen to
                 * average out. A rendezvous behind the flight is a rendezvous
                 * that walks the strike backwards; biasing it toward the
                 * objective means forming up is part of the approach.
                 */
                if (lead) {
                  const dx = op.gx - lead.gx;
                  const dy = op.gy - lead.gy;
                  const away = Math.hypot(dx, dy) || 1;
                  const reach = Math.min(AIR_FORM_LEAD, away);
                  this.walkTo(
                    unit,
                    lead.gx + (dx / away) * reach,
                    lead.gy + (dy / away) * reach,
                    1,
                  );
                  continue;
                }
              }
            }
          }

          if (!engaged && !unit.isAirborne && anchor
            && members.length > MIN_SQUAD_MATES) {
            const alone = this.friendsNear(unit, members) < MIN_SQUAD_MATES;
            const adrift = dist2(unit.gx, unit.gy, anchor.gx, anchor.gy)
              > COHESION_RADIUS * COHESION_RADIUS;
            if (alone && adrift) {
              // Spread the rally point per unit so a squad regrouping does not
              // path every member onto one tile and jam itself solid.
              const spin = (unit.id % 8) * (Math.PI / 4);
              this.walkTo(
                unit,
                anchor.gx + Math.cos(spin) * 2.5,
                anchor.gy + Math.sin(spin) * 2.5,
                1,
              );
              continue;
            }
          }

          if (!unit.target && !unit.hasMoveGoal) this.walkTo(unit, op.gx, op.gy, 1);
        }
        // Measured from the last wave sent in, not from the start of the
        // assault: an operation feeding fresh waves into an objective is
        // working, however long it has been at it.
        if (this.clock - op.waveOpenedAt > MOVING_TIMEOUT * 1.6) {
          this.finish(op, OpState.Failed, 'stalled at the objective');
        }
        break;
      }

      /*
       * Escorts and interceptions are deliberately *not* held in formation.
       *
       * It looks like the same problem and is not. An escort is racing a
       * builder to a position and an interception is answering an attack
       * already under way; both are jobs where arriving late is the failure,
       * and pacing them to their slowest member is how they arrive late.
       * Measured over eight seeds, marching them in formation took decisive
       * results from three in eight to none at all — every match ran out the
       * clock. Formation discipline is for attacks.
       */
      case OpKind.Escort: {
        for (const unit of members) {
          if (!unit.target && !unit.hasMoveGoal) this.walkTo(unit, op.gx, op.gy, 1);
        }
        // Done once anything of ours stands built on the ground.
        const built = this.world.structuresOf(this.team).some((s) =>
          s.alive && dist2(s.centreX, s.centreY, op.gx, op.gy) < 12 * 12);
        if (built) this.finish(op, OpState.Succeeded, 'position fortified');
        else if (op.inState(this.clock) > 150) this.finish(op, OpState.Failed, 'nothing built');
        break;
      }

      case OpKind.Intercept: {
        for (const unit of members) {
          if (!unit.target && !unit.hasMoveGoal) this.walkTo(unit, op.gx, op.gy, 2);
        }
        if (op.inState(this.clock) > 60) this.finish(op, OpState.Succeeded, 'intercept over');
        break;
      }
    }
  }

  /**
   * One member's station on the ring around a held objective.
   *
   * Weighted toward the enemy side rather than spread evenly around the
   * circle: the far half of a perimeter faces friendly ground and troops
   * standing there are wasted.
   */
  private perimeterStation(
    op: Operation, facing: number, index: number, total: number,
  ): { gx: number; gy: number } {
    if (total <= 1) return { gx: op.gx, gy: op.gy };

    // Fan across the enemy-facing arc, alternating sides of the centre line.
    const rank = Math.floor(index / GARRISON_ARC_SLOTS);
    const withinRank = index % GARRISON_ARC_SLOTS;
    const spread = ((withinRank / Math.max(1, GARRISON_ARC_SLOTS - 1)) - 0.5) * GARRISON_ARC;
    const radius = GARRISON_RADIUS + rank * 2.5;

    return {
      gx: op.gx + Math.cos(facing + spread) * radius,
      gy: op.gy + Math.sin(facing + spread) * radius,
    };
  }

  /** Average position of a force, used as the point stragglers rally on. */
  /**
   * Move a body of troops as one, rather than as a set of individuals who
   * happen to share a destination.
   *
   * Two rules, both of which are needed — either alone leaks units forward:
   *
   *  · Pace. Every unit is held to the slowest in the group, so the column
   *    stays a column. Without this a scout arrives four minutes before the
   *    heavy tank that was supposed to be covering it.
   *
   *  · Cohesion. Pace alone still fails when the fast units take a short path
   *    and the slow ones are routed around a lake, so anyone who has pulled
   *    more than `MARCH_LEAD` ahead of the group's centre of mass — and is
   *    ahead of it, not merely off to one side — halts until the group closes
   *    up. Waiting is not idling: a halted unit still shoots.
   *
   * Aircraft are exempt from both. Holding them to a walking pace wastes the
   * one thing they are for; they form up with each other instead.
   */
  private march(
    members: readonly Unit[], gx: number, gy: number, priority: number,
  ): void {
    for (const unit of this.advanceTogether(members, gx, gy)) {
      this.walkTo(unit, gx, gy, priority);
    }
  }

  /**
   * Apply the two formation rules to a body of troops heading somewhere.
   *
   * Used on the march to the start line *and* on the advance from it, because
   * a wave that leaves together still arrives in pieces without this: measured
   * on a committed twenty-three-unit assault, the median member was thirty-four
   * tiles from its own objective and the furthest was sixty-three.
   *
   * @returns the same units, still free to be given orders. Cohesion is
   *   enforced by speed alone — see below for why.
   */
  private advanceTogether(
    members: readonly Unit[], toX: number, toY: number,
  ): Unit[] {
    const ground: Unit[] = [];
    for (const unit of members) if (!unit.isAirborne) ground.push(unit);
    // Aircraft are exempt from both rules: holding them to a walking pace
    // wastes the one thing they are for. They form up with each other instead.
    if (ground.length < 2) return [...members];

    /*
     * The whole formation, artillery included.
     *
     * Letting the assault line outpace its own guns was tried and measured: it
     * makes attacks faster and weaker, because the fire support arrives after
     * the fight it was meant to support. Over eight seeds it took decisive
     * results from three in eight to none at all. A column moves at the speed
     * of its slowest vehicle.
     */
    let pace = Infinity;
    for (const unit of ground) pace = Math.min(pace, unit.maxSpeed);
    const anchor = this.centreOfMass(ground);
    if (!anchor) return [...members];
    const anchorLead = dist2(anchor.gx, anchor.gy, toX, toY);

    for (const unit of ground) {
      /*
       * A unit that has pulled ahead is slowed, not halted.
       *
       * Halting it was the obvious reading of "wait for the pack" and it made
       * things worse: `stop()` throws away the path, so the next order costs a
       * fresh pathfinder round-trip, and a unit that leads by a tile or two
       * every command cycle spends the whole march stopping and re-pathing
       * instead of walking. Measured: forces that never reached their start
       * line inside seventy-five seconds and were committed from wherever they
       * had got to. Slowing keeps the path, keeps the unit facing the right
       * way, and closes the gap just as surely.
       *
       * A unit with something to shoot is exempt: that is a firefight, and
       * cohesion is for the approach.
       */
      const strayed = dist2(unit.gx, unit.gy, anchor.gx, anchor.gy)
        > MARCH_LEAD * MARCH_LEAD;
      const ahead = dist2(unit.gx, unit.gy, toX, toY) < anchorLead;
      unit.pace(!unit.target && strayed && ahead ? pace * LEADER_BRAKE : pace);
    }
    return [...members];
  }

  /**
   * Release a body of troops to fight, all at the same moment.
   *
   * This is the only door out of the assembly area, and it is deliberately
   * all-or-nothing: committing units as they arrive is precisely the failure
   * the start line exists to prevent.
   */
  private commitWave(op: Operation, wave: readonly Unit[], detail: string): void {
    if (wave.length === 0) return;
    for (const unit of wave) op.committed.add(unit.id);
    op.waveCount++;
    op.waveOpenedAt = this.clock;
    this.note(op, 'executing', `wave ${op.waveCount}: ${wave.length} in, ${detail}`);
  }

  /**
   * Combat power of our own squad near a point.
   *
   * Health times output, the same shape the influence map uses, because the
   * comparison this feeds is only meaningful if both sides are weighed on the
   * same scale.
   */
  private localPower(members: readonly Unit[], gx: number, gy: number): number {
    let total = 0;
    for (const unit of members) {
      if (!unit.alive || unit.isAirborne) continue;
      if (dist2(unit.gx, unit.gy, gx, gy) > RETREAT_RADIUS * RETREAT_RADIUS) continue;
      total += combatPower(unit);
    }
    return total;
  }

  /** The same for whatever hostile is standing close enough to matter. */
  private hostilePower(gx: number, gy: number): number {
    let total = 0;
    for (const unit of this.world.unitsOf(enemyOf(this.team))) {
      if (!unit.alive) continue;
      if (dist2(unit.gx, unit.gy, gx, gy) > RETREAT_RADIUS * RETREAT_RADIUS) continue;
      total += combatPower(unit);
    }
    // Turrets do not chase, but they very much decide whether ground can be
    // held, and a squad that ignores them withdraws one wave too late.
    for (const structure of this.world.structuresOf(enemyOf(this.team))) {
      if (!structure.alive || !structure.def.weapon) continue;
      if (dist2(structure.centreX, structure.centreY, gx, gy)
        > RETREAT_RADIUS * RETREAT_RADIUS) continue;
      total += combatPower(structure) * 1.3;
    }
    return total;
  }

  /** How many of a group are on the start line. */
  private countAt(members: readonly Unit[], gx: number, gy: number): number {
    let count = 0;
    for (const unit of members) {
      if (dist2(unit.gx, unit.gy, gx, gy) <= ASSEMBLY_RADIUS * ASSEMBLY_RADIUS) count++;
    }
    return count;
  }

  /**
   * The thinnest bearing onto a target: where to attack it *from*.
   *
   * Sixteen candidate start lines on a ring around the objective, each costed
   * by what a march to it and an assault from it would have to go through:
   *
   *  · the hostile influence sitting on the candidate itself, weighted heavily,
   *    because that is ground the force has to hold while it assembles;
   *  · the mean hostile influence along the lane from our own territory to it,
   *    which is what makes this produce flanks rather than diagonal charges;
   *  · a detour penalty, so a general does not march to the far corner of the
   *    map to avoid one machine-gun nest;
   *  · this general's standing flank preference, which is what stops both sides
   *    hooking the same way and colliding on the wing instead of the centre.
   *
   * `riskTolerance` divides the threat terms, so a bold general accepts a
   * shorter hotter route and a cautious one swings wide to find genuinely empty
   * ground. Sixteen cheap lane samples against a 2.5 Hz grid, run once when an
   * operation opens — not per frame, and not per unit.
   */
  private weakestApproach(
    targetX: number, targetY: number,
  ): { gx: number; gy: number } | null {
    const world = this.world;
    const home = world.homePosition(this.team);
    const influence = world.influence;
    const radius = Math.min(APPROACH_RADIUS, world.map.size * 0.25);

    // Bearing from us to the target: the axis a frontal attack would use, and
    // the reference for what counts as left and right of it.
    const axis = Math.atan2(targetY - home.gy, targetX - home.gx);
    const risk = Math.max(0.2, this.traits.riskTolerance);

    let best: { gx: number; gy: number } | null = null;
    let bestCost = Infinity;

    for (let i = 0; i < APPROACH_BEARINGS; i++) {
      const offset = (i / APPROACH_BEARINGS) * Math.PI * 2;
      const bearing = axis + offset;
      const gx = clamp(targetX + Math.cos(bearing) * radius, 3, world.map.size - 4);
      const gy = clamp(targetY + Math.sin(bearing) * radius, 3, world.map.size - 4);

      // Ground the army can stand on and walk to, or it is not an option.
      if (!world.nav.passable(Math.round(gx), Math.round(gy), MoveClass.Ground)) continue;
      if (!world.sameLandmass(home.gx, home.gy, gx, gy)) continue;

      const here = influence.threatAt(this.team, gx, gy);
      const lane = influence.laneThreat(this.team, home.gx, home.gy, gx, gy);
      // How far off the direct axis this bearing is, as 0 (straight at them) to
      // 1 (directly behind them).
      const detour = Math.abs(((offset + Math.PI) % (Math.PI * 2)) - Math.PI) / Math.PI;

      // Which hand of the axis this is: -1 one side, +1 the other.
      const hand = Math.sin(offset) >= 0 ? 1 : -1;
      const preference = -this.traits.flankBias * hand * FLANK_PREFERENCE;

      const cost = (here * 2 + lane) / risk + detour * DETOUR_PENALTY + preference;
      if (cost < bestCost) { bestCost = cost; best = { gx, gy }; }
    }

    return best;
  }

  /**
   * Where a force forms up before it goes in.
   *
   * On the line from home to the objective, a standoff short of it, and on
   * ground the infantry can actually stand on. The standoff is the whole point:
   * inside a defence's reach an assembly area is just a slower way to die, and
   * far outside it the final charge is long enough for the formation to string
   * out again on the way in.
   */
  private assemblyPoint(gx: number, gy: number, standoff = ASSEMBLY_STANDOFF): {
    gx: number; gy: number;
  } {
    const home = this.world.homePosition(this.team);
    const dx = gx - home.gx;
    const dy = gy - home.gy;
    const length = Math.hypot(dx, dy) || 1;
    // The full standoff whenever there is room for it. Scaling it by the
    // distance instead put the start line five tiles from a nearby objective —
    // inside the defence, which is not an assembly area, it is the battle.
    const back = length > standoff ? standoff : length * 0.55;
    const size = this.world.map.size;
    const x = clamp(gx - (dx / length) * back, 2, size - 3);
    const y = clamp(gy - (dy / length) * back, 2, size - 3);

    const nav = this.world.nav;
    if (nav.passable(Math.round(x), Math.round(y), MoveClass.Ground)) {
      return { gx: x, gy: y };
    }
    const spot = nav.nearestPassable(Math.round(x), Math.round(y), MoveClass.Ground, 10);
    return spot ? { gx: spot.x, gy: spot.y } : { gx: x, gy: y };
  }

  private centreOfMass(members: readonly Unit[]): { gx: number; gy: number } | null {
    if (members.length === 0) return null;
    let gx = 0;
    let gy = 0;
    for (const unit of members) { gx += unit.gx; gy += unit.gy; }
    return { gx: gx / members.length, gy: gy / members.length };
  }

  /** How many of this operation's own members are close enough to support it. */
  private friendsNear(
    unit: Unit, members: readonly Unit[], radius = COHESION_RADIUS,
  ): number {
    let count = 0;
    for (const other of members) {
      if (other === unit) continue;
      if (dist2(other.gx, other.gy, unit.gx, unit.gy) < radius * radius) count++;
    }
    return count;
  }

  /** Return one unit to the unassigned pool without ending its operation. */
  private releaseMember(op: Operation, unit: Unit): void {
    op.members.delete(unit.id);
    op.committed.delete(unit.id);
    this.assignment.delete(unit.id);
  }

  /**
   * The nearest enemy thing worth shooting near a point — unit or structure.
   *
   * Units first: a defender standing on the objective is what stops the
   * operation succeeding, and killing the garrison is how the ground is taken.
   */
  private nearestHostileNear(
    gx: number, gy: number, radius: number,
  ): SimEntity | null {
    const enemy = enemyOf(this.team);
    const r2 = radius * radius;
    let best: SimEntity | null = null;
    let bestD2 = r2;

    for (const unit of this.world.unitsOf(enemy)) {
      if (!unit.alive) continue;
      const d2 = dist2(unit.gx, unit.gy, gx, gy);
      if (d2 < bestD2) { bestD2 = d2; best = unit; }
    }
    if (best) return best;

    for (const structure of this.world.structuresOf(enemy)) {
      if (!structure.alive) continue;
      const d2 = dist2(structure.centreX, structure.centreY, gx, gy);
      if (d2 < bestD2) { bestD2 = d2; best = structure; }
    }
    return best;
  }

  /** Is anything hostile within reach of this point? */
  private enemyNear(gx: number, gy: number, radius: number): boolean {
    const enemy = enemyOf(this.team);
    const r2 = radius * radius;
    for (const unit of this.world.unitsOf(enemy)) {
      if (unit.alive && dist2(unit.gx, unit.gy, gx, gy) < r2) return true;
    }
    return false;
  }

  private membersOf(op: Operation): Unit[] {
    const out: Unit[] = [];
    for (const unit of this.world.unitsOf(this.team)) {
      if (unit.alive && op.members.has(unit.id)) out.push(unit);
    }
    return out;
  }

  /**
   * Issue a move only when the unit needs one. Re-ordering every pass is what
   * pinned the old wave in place: a fresh order each tick resets the path and
   * the unit never actually travels.
   */
  /**
   * Order a move, but never to ground this unit cannot stand on.
   *
   * The destination was jittered a couple of tiles to stop a squad stacking on
   * one point and then handed straight to the pathfinder. On a coastal map
   * that jitter drops the goal into the sea often enough to matter, and an
   * objective across water is unreachable outright — either way the unit walks
   * as far as the shoreline, stops, and stands there. The clumps of troops
   * pressed against the waterline were exactly this: a dozen soldiers each
   * given a goal they could not reach, all failing at the same beach.
   */
  private walkTo(unit: Unit, gx: number, gy: number, priority: number): void {
    if (unit.hasMoveGoal) return;
    if (dist2(unit.gx, unit.gy, gx, gy) <= ARRIVE_RADIUS * ARRIVE_RADIUS) return;

    const goal = this.standableNear(
      unit,
      gx + this.rng.range(-2.5, 2.5),
      gy + this.rng.range(-2.5, 2.5),
    );
    if (!goal) return;
    unit.orderMove(goal.gx, goal.gy, this.world, priority);
  }

  /**
   * Could this unit ever walk to the operation's ground?
   *
   * Aircraft ignore the question entirely — flying over a strait is the whole
   * point of having them, and it is the behaviour worth encouraging.
   */
  private canReach(unit: Unit, op: Operation): boolean {
    if (unit.isAirborne) return true;
    return this.world.sameLandmass(unit.gx, unit.gy, op.gx, op.gy);
  }

  /**
   * Walk toward a point until it is within `stopAt` tiles, ignoring the generic
   * arrival radius. Used to close the last few tiles onto a target.
   */
  private closeOn(unit: Unit, gx: number, gy: number, stopAt: number): void {
    if (dist2(unit.gx, unit.gy, gx, gy) <= stopAt * stopAt) return;
    const goal = this.standableNear(unit, gx, gy);
    if (goal) unit.orderMove(goal.gx, goal.gy, this.world, 2);
  }

  /** Nearest tile to (gx, gy) this unit can actually occupy, if any is close. */
  private standableNear(
    unit: Unit, gx: number, gy: number,
  ): { gx: number; gy: number } | null {
    const nav = this.world.nav;
    const x = Math.round(gx);
    const y = Math.round(gy);
    if (nav.passable(x, y, unit.moveClass)) return { gx, gy };

    const spot = nav.nearestPassable(x, y, unit.moveClass, 8);
    return spot ? { gx: spot.x, gy: spot.y } : null;
  }

  // --- Lifecycle -------------------------------------------------------------

  private finish(op: Operation, state: OpState, detail: string): void {
    op.setState(state, this.clock);
    this.note(op, state === OpState.Succeeded ? 'succeeded' : 'failed', detail);
    for (const id of op.members) this.assignment.delete(id);
    op.members.clear();
    op.committed.clear();
  }

  private reapOperations(): void {
    for (let i = this.operations.length - 1; i >= 0; i--) {
      const op = this.operations[i];
      if (op.isLive) continue;
      if (this.clock - op.stateChangedAt < 12) continue; // linger for the overlay
      this.operations.splice(i, 1);
    }
  }

  private releaseDeadUnits(): void {
    for (const [unitId, opId] of this.assignment) {
      const unit = this.unitById(unitId);
      /*
       * The dead, and those who cannot get there.
       *
       * An assembly threshold is a share of the operation's live membership, so
       * anything counted as a member but incapable of arriving holds the whole
       * plan at the start line indefinitely. Death was already handled; being
       * unable to route anywhere was not, and a handful of troops stuck the
       * wrong side of a ridge could pin an entire attack for a match.
       */
      if (unit && unit.alive && !unit.isStranded) continue;
      this.assignment.delete(unitId);
      const op = this.operations.find((candidate) => candidate.id === opId);
      op?.members.delete(unitId);
      op?.committed.delete(unitId);
    }
  }

  private note(op: Operation, event: OpLogEvent, detail: string): void {
    this.log.push({
      at: this.world.elapsed, team: this.team, opId: op.id,
      name: op.name, event, detail,
    });
  }
}

type OpLogEvent = 'opened' | 'formed' | 'moving' | 'executing' | 'succeeded' | 'failed';
