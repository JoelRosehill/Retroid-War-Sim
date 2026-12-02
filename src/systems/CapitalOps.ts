/**
 * What the capital ship is *doing*.
 *
 * ## The rule this file exists to enforce
 *
 * At no point during the match is the mothership idle. Every second it is alive
 * it is charging a weapon, firing one, tracking with point defence, launching
 * craft, dropping troops, lifting something, drilling, repositioning, or
 * reacting to being shot. If you can watch it for ten seconds and nothing
 * happens, this file is broken — and {@link CapitalTally.longestGap} is the
 * number that says so, measured rather than claimed.
 *
 * ## Why the behaviour is a state machine and not a pile of timers
 *
 * A pile of timers produces a ship that does the same seven things at the same
 * seven intervals for twenty minutes. It is busy and it is boring, because
 * nothing it does ever *means* anything different. The state is the spine: it
 * decides where the ship sits, what its weapons are allowed to look at, and how
 * fast the cycles run — so the same seven systems read as a ship holding back,
 * then pushing, then besieging, then rounding on whoever hurt it.
 *
 * The state is also the fastest way to check the machine is running at all,
 * which is why it goes on the status panel in words.
 *
 * ## Why the cycles never stall
 *
 * Every system has its own timer and its own target query, and a query that
 * comes back empty does **not** hold the timer down — it retries on the next
 * tick. The failure mode this avoids is the one where a weapon exists in code,
 * never finds a target on the one tick it looked, and is never heard from again.
 *
 * ## What is authoritative and what is drawn
 *
 * Everything here runs only on the page holding the war. What the watching pages
 * need is on the wire: the state, the beam's phase, charge, aim and sweep, the
 * doors, the drill and the tractor — all of it continuous, so a page can *draw*
 * the ship's behaviour without simulating it. The discrete beats that cannot be
 * derived (a volley leaving the tubes, a pod released, a conversion) travel as
 * events. See `WorldSnapshot.capitals` and `World.capitalEvents`.
 */
import { EntityKind, TargetMask, DamageType } from '../data/types';
import { tryDefOf } from '../data/registry';
import type { SimEntity } from '../entities/SimEntity';
import type { Structure } from '../entities/Structure';
import type { Unit } from '../entities/Unit';
import type { Mothership } from '../entities/Mothership';
import type { World } from './World';
import type { ShotHandle } from './ShotLog';
import { RNG } from '../core/RNG';

/**
 * Every state the ship can be in, in wire order.
 *
 * The index travels, not the name — but the name is what goes on the panel,
 * because "SIEGE" tells an audience something and "3" does not.
 */
export const CAPITAL_STATES = [
  'translate-in', 'hold', 'advance', 'siege', 'hunt', 'retaliate',
  'disabled', 'dying', 'translate-out',
] as const;
export type CapitalState = typeof CAPITAL_STATES[number];

/** The beam's phase, in wire order. */
export const BEAM_PHASES = ['idle', 'traverse', 'charge', 'sweep'] as const;
export type BeamPhase = typeof BEAM_PHASES[number];

/** The tractor beam's phase, in wire order. */
export const TRACTOR_PHASES = ['idle', 'mark', 'lift', 'hold', 'drop'] as const;
export type TractorPhase = typeof TRACTOR_PHASES[number];

// --- Timings -----------------------------------------------------------------

/** Seconds the arrival sequence runs before the ship is on station. */
export const TRANSLATE_SECONDS = 9;

/** Prime beam: cycle, then the three phases of a shot. */
export const BEAM_CYCLE = 20;
export const BEAM_CYCLE_FAST = 15;
export const BEAM_TRAVERSE = 0.9;
export const BEAM_CHARGE = 3;
export const BEAM_SWEEP = 2;
/** What the lance does to everything in the band it crosses. */
export const BEAM_DAMAGE = 600;
/** Half-width of the band, in tiles. Two tiles across, as the brief asks. */
export const BEAM_BAND = 1;
/** How far the lance travels across the ground, in tiles. */
export const BEAM_SWEEP_LENGTH = 11;

/** Missile pods: cycle, volley size, and what one missile does. */
export const MISSILE_CYCLE = 8;
export const MISSILE_CYCLE_FAST = 6;
export const MISSILE_VOLLEY = 12;
/** Seconds the hatches are open before the first round leaves. */
const MISSILE_TELEGRAPH = 0.7;

/** Fighter bay: cycle, wing size, and how many may be alive at once. */
export const FIGHTER_CYCLE = 25;
export const WING_SIZE = 4;
export const FIGHTER_CAP = 8;
export const FIGHTER_CAP_ESCALATED = 10;
/** Seconds the hangar doors are open around a launch. */
const BAY_OPEN = 1.6;

/** Troop bay: cycle, pod count, and the warning before the bay opens. */
export const TROOP_CYCLE = 30;
export const TROOP_PODS = 4;
export const TROOP_PODS_ESCALATED = 6;
const TROOP_TELEGRAPH = 1;

/** Tractor beam: cycle and the four beats of one use. */
export const TRACTOR_CYCLE = 45;
const TRACTOR_MARK = 1;
const TRACTOR_LIFT = 2;
const TRACTOR_HOLD = 3;
const TRACTOR_DROP = 1;
/** What a dropped vehicle takes, and what it does to whatever it lands on. */
const TRACTOR_IMPACT = 420;

/** Point defence: how far it reaches and how fast it cycles. */
export const PD_RANGE = 15;
const PD_AIR_CYCLE = 0.22;
const PD_AIR_DAMAGE = 17;
/**
 * Ranging fire at the ground, when there is nothing in the air.
 *
 * Not padding, and not a balance change — eight per burst against a rifleman is
 * a rounding error next to a 600-damage lance. It is here because a capital
 * ship's secondary batteries engaging what is beneath them is the difference
 * between eight turrets that *track* and eight turrets that are *manned*, and
 * because it is what makes "never idle" a measured fact rather than a claim.
 */
const PD_GROUND_CYCLE = 1.15;
const PD_GROUND_DAMAGE = 8;
/** The share of incoming *rounds* the batteries knock down. See `intercept`. */
export const PD_INTERCEPT = 0.3;

/** The harvest drill, in SIEGE only. */
const DRILL_BITE = 2.5;
/** Seconds of drilling that buy one escalation step early. */
export const DRILL_ESCALATION_SECONDS = 15;

/** Damage inside this window from one source, and the ship rounds on it. */
export const RETALIATE_DAMAGE = 800;
export const RETALIATE_WINDOW = 5;
export const RETALIATE_SECONDS = 10;

/** Advancing tightens every cycle by this much. */
const ADVANCE_TIGHTEN = 0.85;
/** Besieging tightens the beam further still — it is the endgame form. */
const SIEGE_BEAM_TIGHTEN = 0.75;

/** How far along the home-to-enemy axis the friendly line must reach. */
const ADVANCE_AT = 0.5;
const SIEGE_AT = 0.8;
/** Escalation step at which SIEGE unlocks regardless of the ground. */
const SIEGE_STEP = 3;

/**
 * How many enemies one friendly in the same cell is worth passing up.
 *
 * Two: the ship will trade a man of its own for two of theirs and no better,
 * which is roughly how a gunner with a map and no time would think about it. At
 * zero the ship is a monster; at ten it never fires into a melee, which is the
 * only place worth firing.
 */
const FRIENDLY_WEIGHT = 2;

/**
 * An enemy air force this big, or a machine this expensive, is worth hunting.
 *
 * Five rather than three, because a capital ship launches four at a time: at
 * three, one enemy wing leaving its hangar was enough to pull every ship on the
 * board into HUNT, which made the state mean nothing.
 */
const HUNT_AIR_COUNT = 5;
const HUNT_COST = 2400;
/** Seconds between one hunt ending and the next being declared. */
const HUNT_COOLDOWN = 45;

/** Event kinds on the wire. See `World.capitalEvents`. */
export const CAPITAL_EVENT = {
  volley: 0,
  pod: 1,
  wing: 2,
  converted: 3,
  shieldDown: 4,
  tractorDrop: 5,
  downed: 6,
} as const;

/** Everything the proof-of-life report counts. Nothing here is an estimate. */
export interface CapitalTally {
  beamSweeps: number;
  trenchTiles: number;
  trenches: number;
  volleys: number;
  craterTiles: number;
  wings: number;
  fightersLaunched: number;
  pods: number;
  troopers: number;
  lifts: number;
  conversions: number;
  pdShots: number;
  pdIntercepts: number;
  transitions: number;
  damageDealt: number;
  drillSeconds: number;
  quarryTiles: number;
  infestedTiles: number;
  /**
   * The longest the ship has ever gone without a visible action, in seconds.
   *
   * "Visible action" is the brief's own list, which includes the turrets
   * tracking a real target — see {@link CapitalOps.track}.
   */
  longestGap: number;
  /**
   * The same, but counting *only* things that happen rather than things that
   * are happening.
   *
   * The harsher of the two figures and the one worth watching: it is the longest
   * stretch in which the ship fired nothing, opened nothing, dropped nothing and
   * drilled nothing, with slewing turrets not allowed to paper over it. Reported
   * next to the other so neither number can flatter the ship on its own.
   */
  longestQuietGap: number;
}

interface Cluster { gx: number; gy: number; count: number; friendly: number }

export class CapitalOps {
  state: CapitalState = 'translate-in';
  /** Where HUNT and RETALIATE go back to when they are done. */
  private resume: CapitalState = 'hold';
  /** Seconds in the current state. Drives the arrival and the two timed states. */
  stateFor = 0;

  /** Seconds since anything visible happened. The rule, made checkable. */
  sinceAction = 0;

  // Prime beam.
  beamPhase: BeamPhase = 'idle';
  beamTimer = BEAM_CYCLE * 0.45;
  /** 0 to 1 through the current phase. Drives the coils and the lance. */
  beamPhaseAt = 0;
  /** Where the sweep is centred, and which way it runs. */
  aimX = 0;
  aimY = 0;
  aimAngle = 0;
  /** How far the lance has travelled, 0 to 1. */
  sweepAt = 0;
  private sweptTo = 0;
  private sweepHit = new Set<number>();
  /** The recording of the sweep in progress. See the `charge` case. */
  private beamShot: ShotHandle | null = null;

  // Missile pods.
  private missileTimer = MISSILE_CYCLE * 0.7;
  /** 0 shut, 1 wide. Drawn on every page. */
  podOpen = 0;
  private volleyAt: { gx: number; gy: number } | null = null;
  private volleyIn = 0;
  private volleySeq = 0;

  // Fighter bay.
  private bayTimer = FIGHTER_CYCLE * 0.3;
  doorOpen = 0;
  private bayOpenFor = 0;
  private readonly wing: Unit[] = [];

  // Troop bay.
  private troopTimer = TROOP_CYCLE * 0.5;
  private troopDropIn = 0;
  troopBayOpen = 0;

  // Tractor beam.
  private tractorTimer = TRACTOR_CYCLE * 0.6;
  tractorPhase: TractorPhase = 'idle';
  private tractorFor = 0;
  private tractorUses = 0;
  /** Whether this use is a conversion, kept across a re-acquisition. */
  /** What the beam has hold of, for the cone and the wire. */
  tractorTarget: SimEntity | null = null;

  // Point defence.
  private pdTimer = 0;
  /** What the batteries are on, for the tracers and the turret bearings. */
  pdTarget: SimEntity | null = null;

  // Harvest drill.
  drilling = false;
  private drillFor = 0;
  private drillBite = 0;
  private drillCredit = 0;

  // Retaliation.
  private recent: { id: number; amount: number; at: number }[] = [];
  /** Who the ship has rounded on, in HUNT or RETALIATE. */
  priority: SimEntity | null = null;

  /** Seconds of escalation bought by drilling, added to time on station. */
  drillEscalation = 0;

  readonly tally: CapitalTally = {
    beamSweeps: 0, trenchTiles: 0, trenches: 0, volleys: 0, craterTiles: 0,
    wings: 0, fightersLaunched: 0, pods: 0, troopers: 0, lifts: 0,
    conversions: 0, pdShots: 0, pdIntercepts: 0, transitions: 0,
    damageDealt: 0, drillSeconds: 0, quarryTiles: 0, infestedTiles: 0,
    longestGap: 0, longestQuietGap: 0,
  };

  private readonly rng: RNG;
  /** Where the ship wants to be. The hull eases toward it. */
  stationX = 0;
  stationY = 0;

  /**
   * How far off its side's centre line this ship holds, in tiles.
   *
   * Set once on arrival. Applied to every station the machine chooses — hold,
   * advance and siege alike — so a fleet stays line abreast wherever it goes
   * rather than converging into a stack the moment it has somewhere to be.
   */
  private berth = 0;
  /** Forced facing while rounding on an attacker, or null for ordinary steering. */
  faceScreenX: number | null = null;

  private infestTimer = 0;

  constructor(private readonly ship: Mothership, seed: number) {
    this.rng = new RNG((seed ^ 0x0cab17a1) >>> 0);
  }

  /**
   * Take a place in the line, and a slot in the firing order.
   *
   * The berth keeps the hulls apart. The *phasing* is the part that matters
   * more: every cycle here starts at a fraction of its period chosen from the
   * arrival index, so four ships over one battlefield do not charge, sweep,
   * launch and drop in unison. Ships firing together read as one weapon with a
   * loud animation; ships firing out of step read as a fleet.
   */
  takeBerth(index: number, berth: number): void {
    this.berth = berth;
    const phase = (index * 0.37) % 1;
    this.beamTimer = BEAM_CYCLE * (0.35 + phase * 0.6);
    this.missileTimer = MISSILE_CYCLE * (0.4 + phase * 0.6);
    this.bayTimer = FIGHTER_CYCLE * (0.2 + phase * 0.7);
    this.troopTimer = TROOP_CYCLE * (0.3 + phase * 0.6);
    this.tractorTimer = TRACTOR_CYCLE * (0.4 + phase * 0.5);
  }

  /** The state as the wire carries it. */
  get stateIndex(): number { return CAPITAL_STATES.indexOf(this.state); }
  get beamPhaseIndex(): number { return BEAM_PHASES.indexOf(this.beamPhase); }
  get tractorPhaseIndex(): number { return TRACTOR_PHASES.indexOf(this.tractorPhase); }

  /** Fighters of this ship's still alive. Read by the status panel. */
  get fightersAlive(): number {
    let n = 0;
    for (const f of this.wing) if (f.alive) n++;
    return n;
  }

  private get escalation(): number { return this.ship.escalation; }

  /** Seconds since anything *discrete* happened. See `CapitalTally.longestQuietGap`. */
  private quietFor = 0;

  /** Something visible just happened. The one thing that resets the idle clock. */
  private act(): void {
    if (this.sinceAction > this.tally.longestGap) {
      this.tally.longestGap = this.sinceAction;
    }
    if (this.quietFor > this.tally.longestQuietGap) {
      this.tally.longestQuietGap = this.quietFor;
    }
    this.sinceAction = 0;
    this.quietFor = 0;
  }

  /**
   * The turrets are on something real, and nothing else is going on.
   *
   * Counted as an action because the brief's own list counts it — "tracking
   * targets with point defence" — and because eight batteries visibly slewing
   * onto a live target is not the same thing as a ship sitting still. It does
   * *not* clear the quiet clock, so the harsher figure keeps measuring the gap
   * between things actually happening.
   */
  private track(): void {
    if (this.sinceAction > this.tally.longestGap) {
      this.tally.longestGap = this.sinceAction;
    }
    this.sinceAction = 0;
  }

  private enter(next: CapitalState): void {
    if (next === this.state) return;
    this.state = next;
    this.stateFor = 0;
    this.tally.transitions++;
    this.act();
  }

  // --- The tick --------------------------------------------------------------

  update(dt: number, world: World): void {
    this.stateFor += dt;
    this.sinceAction += dt;
    this.quietFor += dt;
    if (this.sinceAction > this.tally.longestGap) {
      this.tally.longestGap = this.sinceAction;
    }
    if (this.quietFor > this.tally.longestQuietGap) {
      this.tally.longestQuietGap = this.quietFor;
    }
    this.forgetOldDamage(world);

    /*
     * EMP outranks everything, including dying.
     *
     * Not a state the machine chooses — it is imposed by a weapon, and every
     * system has to stop dead rather than finish what it was doing. A beam that
     * completes its sweep through a blackout would make FREEZE look broken on
     * the one target it most needs to work against.
     */
    if (this.ship.isDisabled) {
      /*
       * Remember where it was before the lights went out.
       *
       * `resume` is otherwise only written when the ship breaks off to hunt or
       * retaliate, so an EMP landing on a besieging ship would have rebooted it
       * into whatever it had been doing before the last chase. It is a one-line
       * fix and the alternative is a ship that forgets it was winning.
       */
      if (this.state !== 'disabled' && this.state !== 'hunt'
        && this.state !== 'retaliate') {
        this.resume = this.state;
      }
      this.enter('disabled');
      this.abortEverything();
      return;
    }
    if (this.state === 'disabled') {
      // Systems come back in the same order the arrival brings them up.
      this.enter(this.resume);
      this.act();
    }

    this.resolveState(world);
    this.reposition(dt, world);

    if (this.state === 'translate-in') {
      // Systems are still coming online. The arrival is the action.
      this.act();
      return;
    }

    /*
     * The marks are counted from the map rather than accumulated here.
     *
     * `craterTiles` used to be a field nothing ever wrote, so a status panel
     * reading the tally reported a confident zero next to a battlefield full of
     * holes. A number that is never written is worse than a number that is
     * missing. These three are getters on `CapitalMarks` and cost nothing.
     */
    this.tally.craterTiles = world.marks.craterTileCount;
    this.tally.infestedTiles = world.marks.infestedTiles;
    this.tally.quarryTiles = world.marks.quarryTiles;

    this.pointDefence(dt, world);
    this.primeBeam(dt, world);
    this.missiles(dt, world);
    this.fighterBay(dt, world);
    this.troopBay(dt, world);
    this.tractor(dt, world);
    this.harvest(dt, world);
    this.infest(dt, world);
  }

  /** Everything shuts down and nothing resumes mid-action. */
  private abortEverything(): void {
    this.beamPhase = 'idle';
    this.beamPhaseAt = 0;
    this.sweepAt = 0;
    this.podOpen = 0;
    this.doorOpen = 0;
    this.troopBayOpen = 0;
    this.drilling = false;
    this.releaseTractor();
    this.pdTarget = null;
  }

  // --- State -----------------------------------------------------------------

  /**
   * How far the friendly line has pushed, 0 at its own base and 1 at the enemy's.
   *
   * Projected onto the axis between the two headquarters rather than measured as
   * a distance, so a flank that swings wide does not read as a breakthrough.
   */
  private linePush(world: World): number {
    const home = world.homePosition(this.ship.team);
    const enemy = world.homePosition(world.enemyTeam(this.ship.team));
    const centre = world.centreOfMass(this.ship.team);
    if (!centre) return 0;
    const ax = enemy.gx - home.gx;
    const ay = enemy.gy - home.gy;
    const len2 = ax * ax + ay * ay || 1;
    const t = ((centre.gx - home.gx) * ax + (centre.gy - home.gy) * ay) / len2;
    return Math.max(0, Math.min(1, t));
  }

  private resolveState(world: World): void {
    if (!this.ship.alive) { this.enter('dying'); return; }

    if (this.state === 'translate-in') {
      if (this.stateFor < TRANSLATE_SECONDS) return;
      this.enter('hold');
      return;
    }

    // Retaliation outranks hunting: whoever is hurting the ship *now* matters
    // more than whoever is the biggest threat in the abstract.
    if (this.state === 'retaliate') {
      if (this.stateFor < RETALIATE_SECONDS && this.priority?.alive === true) return;
      this.priority = null;
      this.enter(this.resume);
    }

    const avenge = this.avengeTarget(world);
    if (avenge && this.state !== 'retaliate') {
      this.resume = this.baseState(world);
      this.priority = avenge;
      this.enter('retaliate');
      world.announceCapital(this.ship.team, 'RETURNING FIRE',
        avenge.def.name.toUpperCase());
      return;
    }

    if (this.state === 'hunt') {
      if (this.priority?.alive === true) return;
      this.priority = null;
      this.enter(this.resume);
    }

    const quarry = this.huntTarget(world);
    if (quarry) {
      this.resume = this.baseState(world);
      this.priority = quarry;
      this.enter('hunt');
      world.announceCapital(this.ship.team, 'PRIORITY TARGET ACQUIRED',
        quarry.def.name.toUpperCase());
      return;
    }

    this.enter(this.baseState(world));
  }

  /** HOLD, ADVANCE or SIEGE — where the ship would be with nobody provoking it. */
  private baseState(world: World): CapitalState {
    const push = this.linePush(world);
    if (this.escalation >= SIEGE_STEP || push >= SIEGE_AT) {
      // Falls back out of the siege if the line that got it there collapses.
      if (push < ADVANCE_AT * 0.7 && this.escalation < SIEGE_STEP) return 'advance';
      return 'siege';
    }
    if (this.ship.onStation >= 60 || push >= ADVANCE_AT) return 'advance';
    return 'hold';
  }

  /** Damage inside the window, by source. Anything over the bar earns a reply. */
  private forgetOldDamage(world: World): void {
    const cut = world.elapsed - RETALIATE_WINDOW;
    while (this.recent.length > 0 && this.recent[0].at < cut) this.recent.shift();
  }

  /** Called from the ship when a hit lands with an identifiable source. */
  noteHit(source: SimEntity | null, amount: number, world: World): void {
    if (!source || !source.alive) return;
    this.recent.push({ id: source.id, amount, at: world.elapsed });
    if (this.recent.length > 240) this.recent.shift();
  }

  private avengeTarget(world: World): SimEntity | null {
    const totals = new Map<number, number>();
    for (const hit of this.recent) {
      totals.set(hit.id, (totals.get(hit.id) ?? 0) + hit.amount);
    }
    let worstId = -1;
    let worst = RETALIATE_DAMAGE;
    for (const [id, amount] of totals) {
      if (amount > worst) { worst = amount; worstId = id; }
    }
    if (worstId < 0) return null;
    const source = world.entityById(worstId);
    return source?.alive === true ? source : null;
  }

  /**
   * The one machine on the field worth dropping everything for.
   *
   * A titan, a heavy air force, or an opposing capital ship. Deliberately narrow
   * — a ship that switches to HUNT for every tank is a ship with no HOLD state.
   */
  private huntTarget(world: World): SimEntity | null {
    /*
     * Not more than one hunt a minute, and never for a scout.
     *
     * The first version counted every airborne thing toward the threshold and
     * announced a new priority target the moment one was found, which against a
     * side flying two unarmed scout drones produced twenty `PRIORITY TARGET
     * ACQUIRED` calls in three minutes. A callout that fires every ten seconds
     * is not a callout. Armed aircraft only, and a cooldown between hunts.
     */
    if (this.ship.onStation < this.huntAgainAt) return null;
    const enemy = world.enemyTeam(this.ship.team);
    let air = 0;
    let best: SimEntity | null = null;
    let bestCost = HUNT_COST;
    let leadAir: SimEntity | null = null;
    let leadAirWorth = -1;
    for (const unit of world.unitsOf(enemy)) {
      if (!unit.alive) continue;
      if (unit.isAirborne && unit.def.weapon !== null) {
        air++;
        /*
         * The biggest thing in the formation, not the first one found.
         *
         * Both sides field capital ships now, and a capital ship's own wing is
         * eight throwaway fighters — so "the first armed aircraft" was reliably
         * one of those, and the callout read `PRIORITY TARGET ACQUIRED — ALIEN
         * FIGHTER` about a craft with a forty-five second life. Ranked by cost
         * and then by health, the announcement names whatever is actually worth
         * announcing.
         */
        const worth = (unit.def.cost ?? 0) * 1000 + unit.hp;
        if (worth > leadAirWorth) { leadAirWorth = worth; leadAir = unit; }
      }
      const cost = unit.def.cost ?? 0;
      if (cost > bestCost) { bestCost = cost; best = unit; }
    }
    const quarry = best ?? (air >= HUNT_AIR_COUNT ? leadAir : null);
    if (quarry) this.huntAgainAt = this.ship.onStation + HUNT_COOLDOWN;
    return quarry;
  }

  /** Seconds on station before the ship may declare another priority target. */
  private huntAgainAt = 0;

  // --- Where it sits ---------------------------------------------------------

  /**
   * Move the station to suit the state, and ease the ship onto it.
   *
   * The ship never teleports and never hurries: a capital ship crossing the map
   * in five seconds would look like a UI element. What changes between states is
   * *where it is going*, and the engines flare while it is going there.
   */
  private reposition(dt: number, world: World): void {
    const home = world.homePosition(this.ship.team);
    const enemy = world.homePosition(world.enemyTeam(this.ship.team));
    let wantX: number;
    let wantY: number;

    switch (this.state) {
      case 'siege':
        wantX = enemy.gx;
        wantY = enemy.gy;
        break;
      case 'hunt':
      case 'retaliate': {
        const at = this.priority;
        if (at?.alive === true) {
          // Stands off rather than sitting on it — the ship engages, it does not
          // ram, and the war underneath still has to be readable.
          const dx = at.centreX - this.ship.gx;
          const dy = at.centreY - this.ship.gy;
          const d = Math.hypot(dx, dy) || 1;
          const stand = Math.max(0, d - 8);
          wantX = this.ship.gx + (dx / d) * stand;
          wantY = this.ship.gy + (dy / d) * stand;
        } else {
          wantX = this.stationX;
          wantY = this.stationY;
        }
        break;
      }
      case 'advance': {
        const front = world.aimStrike(this.ship.team) ?? enemy;
        wantX = home.gx + (front.gx - home.gx) * 0.75;
        wantY = home.gy + (front.gy - home.gy) * 0.75;
        break;
      }
      default:
        wantX = home.gx + (enemy.gx - home.gx) * 0.3;
        wantY = home.gy + (enemy.gy - home.gy) * 0.3;
        break;
    }

    /*
     * Hold the berth, whatever the state decided.
     *
     * Offset perpendicular to the line between the two headquarters, which is
     * the same axis the arrival used — so a ship that advances or besieges
     * carries its place in the line with it and the fleet never converges.
     */
    if (this.berth !== 0) {
      const ax = enemy.gx - home.gx;
      const ay = enemy.gy - home.gy;
      const span = Math.hypot(ax, ay) || 1;
      wantX += (-ay / span) * this.berth;
      wantY += (ax / span) * this.berth;
    }

    const before = Math.hypot(wantX - this.stationX, wantY - this.stationY);
    this.stationX += (wantX - this.stationX) * Math.min(1, dt * 0.08);
    this.stationY += (wantY - this.stationY) * Math.min(1, dt * 0.08);
    // Repositioning is one of the brief's listed actions, but only when it is
    // actually going somewhere — the idle drift must not count.
    if (before > 3) this.act();

    /*
     * Rounding on whoever is hurting it.
     *
     * The hull turns to face the source, which is the whole point of RETALIATE:
     * the audience has to be able to see that hurting the ship makes it angry.
     * Handed to the ship as a screen x rather than a grid position because that
     * is what its steering works in — see `Mothership.steer`.
     */
    this.faceScreenX = null;
    if (this.state === 'retaliate' && this.priority?.alive === true) {
      this.faceScreenX = this.priority.centreX - this.priority.centreY;
    }
  }

  // --- Point defence ---------------------------------------------------------

  /**
   * Constant tracking, and the batteries that make it read as crewed.
   *
   * Air first, always, and whatever is currently shooting at the ship before
   * that. The ground bursts are what stop the turrets ever being decorative —
   * see {@link PD_GROUND_CYCLE}.
   */
  private pointDefence(dt: number, world: World): void {
    this.pdTimer -= dt;
    const enemy = world.enemyTeam(this.ship.team);

    let air: SimEntity | null = null;
    let ground: SimEntity | null = null;
    let far: SimEntity | null = null;
    const attacker = this.priority?.alive === true ? this.priority : null;

    /*
     * Tracking reaches as far as the ship can see; the guns reach a third of it.
     *
     * A battery slews onto a contact long before it can hit it, and that is
     * exactly the behaviour worth having here: eight turrets following a column
     * still fifteen tiles out is the clearest signal on the whole hull that the
     * ship is crewed and paying attention. Firing stays inside {@link PD_RANGE},
     * so the reach of the guns has not changed at all.
     */
    const watch = Math.max(PD_RANGE, this.ship.def.sight);
    world.unitHash.query(this.ship.gx, this.ship.gy, watch, (unit) => {
      if (!unit.alive || unit.team !== enemy) return;
      const near = Math.hypot(unit.gx - this.ship.gx, unit.gy - this.ship.gy) <= PD_RANGE;
      if (!near) { if (!far) far = unit; return; }
      if (unit.isAirborne) {
        if (!air || unit === attacker) air = unit;
      } else if (!ground || unit === attacker) ground = unit;
    });

    const inRange = air ?? (attacker && this.withinPd(attacker) ? attacker : null) ?? ground;
    this.pdTarget = inRange ?? far;
    if (!this.pdTarget) return;
    this.track();
    if (!inRange) return;

    /*
     * An aircraft does not wait out a ranging reload.
     *
     * The ground bursts run on a slow cycle, and a battery that had just fired
     * at a rifleman was leaving a second of sky unanswered when a helicopter
     * crossed into range. The reload is per *target class*, so acquiring air
     * interrupts it.
     */
    const onAir = inRange === air;
    if (onAir && this.pdWasGround) this.pdTimer = Math.min(this.pdTimer, 0);
    this.pdWasGround = !onAir;
    if (this.pdTimer > 0) return;

    this.pdTimer = onAir ? PD_AIR_CYCLE : PD_GROUND_CYCLE;
    const damage = onAir ? PD_AIR_DAMAGE : PD_GROUND_DAMAGE;
    const shot = world.shots.instant(
      this.ship, 'POINT DEFENCE', 'plasma', 0,
      this.ship.gx, this.ship.gy, this.ship.z + this.ship.groundElevation,
      inRange.centreX, inRange.centreY, inRange.z + inRange.groundElevation,
    );
    world.shots.begin(shot);
    this.tally.damageDealt += inRange.takeDamage(
      damage, DamageType.Energy, world, this.ship,
    );
    world.shots.end();
    this.tally.pdShots++;
    this.act();
  }

  /** Last burst was at a ground target, so acquiring air interrupts the reload. */
  private pdWasGround = false;

  private withinPd(at: SimEntity): boolean {
    return Math.hypot(at.centreX - this.ship.gx, at.centreY - this.ship.gy) <= PD_RANGE;
  }

  /**
   * Knock a round out of the sky, sometimes.
   *
   * Only *rounds*: a missile, a rocket, a shell or a bolt with the ship as its
   * target. Hitscan fire cannot be intercepted by anything, which is exactly the
   * counterplay the brief asks for — the gaps in the umbrella are real, they are
   * most of the incoming fire, and a determined attacker goes through it.
   *
   * @returns how many were shot down this tick.
   */
  intercept(world: World): number {
    if (this.state === 'disabled' || this.state === 'translate-in') return 0;
    const killed = world.projectiles.intercept(
      (p) => p.target === this.ship && this.rng.bool(PD_INTERCEPT),
      (p) => world.effects.spawnImpactSpark(p.gx, p.gy, p.z, 0x8dff9e),
    );
    if (killed > 0) {
      this.tally.pdIntercepts += killed;
      this.act();
    }
    return killed;
  }

  // --- The prime beam --------------------------------------------------------

  /**
   * Three seconds of warning, then two seconds of lance.
   *
   * The telegraph is not politeness, it is the entire drama: a ground line draws
   * for the full charge, the coils light in sequence along the barrel, and both
   * sides get to watch it coming. A capital ship's main gun that simply deletes
   * a formation with no warning is a dice roll; one that announces itself is a
   * decision the other side gets to lose.
   */
  private primeBeam(dt: number, world: World): void {
    switch (this.beamPhase) {
      case 'idle': {
        this.beamTimer -= dt;
        /*
         * The mount does not sit still between shots. It follows the war.
         *
         * The largest single fitting on the hull, slewing slowly to keep the
         * densest enemy concentration under it — which is both what a laid gun
         * does and the ship's most legible idle behaviour. The brief asks for
         * the decision to be visible before the charge; this is that, extended
         * backwards through the whole cycle, so the barrel is already on the
         * target when the coils light.
         *
         * It also closes the one real hole in "never idle": with a twenty-second
         * beam and an eight-second volley there is a stretch each cycle where
         * nothing else is moving, and before this the ship could stand for four
         * and a half seconds doing nothing an audience could see.
         */
        const watching = this.beamAim(world);
        if (watching) {
          this.aimX += (watching.gx - this.aimX) * Math.min(1, dt * 0.9);
          this.aimY += (watching.gy - this.aimY) * Math.min(1, dt * 0.9);
          this.aimAngle = Math.atan2(this.aimY - this.ship.gy, this.aimX - this.ship.gx)
            + Math.PI / 2;
          this.track();
        }
        if (this.beamTimer > 0) return;
        const aim = this.beamAim(world);
        if (!aim) {
          // No target this tick. Retry on the next one — never stall the cycle.
          this.beamTimer = 0.5;
          return;
        }
        this.aimX = aim.gx;
        this.aimY = aim.gy;
        /*
         * The sweep runs across the ship's line of sight, not along it.
         *
         * A lance that travels away from the ship cuts a trench nobody can see
         * the length of, and passes over one file of a formation. Sweeping
         * across the bearing rakes the whole width of it and leaves a trench
         * lying broadside to the camera.
         */
        const bearing = Math.atan2(aim.gy - this.ship.gy, aim.gx - this.ship.gx);
        this.aimAngle = bearing + Math.PI / 2;
        this.beamPhase = 'traverse';
        this.beamPhaseAt = 0;
        this.act();
        return;
      }
      case 'traverse': {
        this.beamPhaseAt += dt / BEAM_TRAVERSE;
        this.act();
        if (this.beamPhaseAt < 1) return;
        this.beamPhase = 'charge';
        this.beamPhaseAt = 0;
        return;
      }
      case 'charge': {
        this.beamPhaseAt += dt / BEAM_CHARGE;
        this.act();
        if (this.beamPhaseAt < 1) return;
        this.beamPhase = 'sweep';
        this.beamPhaseAt = 0;
        this.sweepAt = 0;
        this.sweptTo = 0;
        this.sweepHit.clear();
        /*
         * One recording for the whole sweep, not one per tick.
         *
         * The lance travels for two seconds and kills as it goes, and grouping
         * those deaths onto a single shot is what lets the replay show the beam
         * crossing a formation with men falling in sequence behind it — which
         * is far better television than five separate replays of one lance.
         */
        this.beamShot = world.shots.open(
          this.ship, 'PRIME BEAM', 'beam', BEAM_BAND,
          this.ship.gx, this.ship.gy, this.ship.z + this.ship.groundElevation,
        );
        this.tally.beamSweeps++;
        this.tally.trenches++;
        world.camera.reportImpact(this.aimX, this.aimY, 8);
        return;
      }
      default: {
        this.beamPhaseAt += dt / BEAM_SWEEP;
        this.sweepAt = Math.min(1, this.beamPhaseAt);
        this.cutAndKill(world);
        this.act();
        if (this.beamPhaseAt < 1) return;
        this.beamPhase = 'idle';
        this.beamPhaseAt = 0;
        this.sweepAt = 0;
        this.beamTimer = this.beamCycle;
        this.beamShot = null;
        return;
      }
    }
  }

  /**
   * A cycle is shot to shot, not the gap after one.
   *
   * The first version added the traverse, the charge and the sweep *on top* of
   * the twenty-second cycle, which made the real interval twenty-six seconds and
   * put the beam one shot short of the seven the brief asks for in three minutes.
   * "PRIME BEAM 20s" means one every twenty seconds; the six seconds of aiming
   * and firing are part of that, not extra to it. The same correction applies to
   * every other cycle here.
   */
  private get beamCycle(): number {
    let cycle = this.escalation >= 4 ? BEAM_CYCLE_FAST : BEAM_CYCLE;
    if (this.state === 'advance' || this.state === 'hunt') cycle *= ADVANCE_TIGHTEN;
    if (this.state === 'siege') cycle *= SIEGE_BEAM_TIGHTEN;
    return Math.max(1, cycle - (BEAM_TRAVERSE + BEAM_CHARGE + BEAM_SWEEP));
  }

  /** Where along the sweep the lance is now, in grid coordinates. */
  lancePoint(at = this.sweepAt): { gx: number; gy: number } {
    const half = BEAM_SWEEP_LENGTH / 2;
    const t = -half + at * BEAM_SWEEP_LENGTH;
    return {
      gx: this.aimX + Math.cos(this.aimAngle) * t,
      gy: this.aimY + Math.sin(this.aimAngle) * t,
    };
  }

  /** Cut the ground the lance has crossed since the last tick, and kill on it. */
  private cutAndKill(world: World): void {
    const from = this.lancePoint(this.sweptTo);
    const to = this.lancePoint(this.sweepAt);
    this.sweptTo = this.sweepAt;

    this.tally.trenchTiles += world.marks.carve(from.gx, from.gy, to.gx, to.gy);

    /*
     * Once per victim, not once per tick.
     *
     * The lance crosses a tile over several frames, so applying the damage per
     * frame would multiply a 600-point weapon by the frame rate. Every entity
     * the band touches takes the full figure exactly once, which is what "600 in
     * a two-tile band" actually means.
     *
     * ## And it does not check whose they are
     *
     * The band is blind. A lance is a column of light cutting a line across the
     * ground; it has no way to step over somebody, and a weapon that quietly
     * declined to hurt the men standing under it would make the three-second
     * ground telegraph meaningless. The telegraph *is* the mechanic — the ship
     * aims away from its own troops when it picks a target (see `densest`) and
     * then commits, and anyone who walks into a lit line in the three seconds
     * afterwards is the ship's own side's problem.
     */
    const mid = { gx: (from.gx + to.gx) / 2, gy: (from.gy + to.gy) / 2 };
    const reach = BEAM_BAND + Math.hypot(to.gx - from.gx, to.gy - from.gy) / 2;
    const enemy = world.enemyTeam(this.ship.team);
    // The lance's own travel is the path the replay draws: sampled where it is
    // now, so the recorded line is the ground it actually crossed.
    world.shots.sample(this.beamShot, to.gx, to.gy, 0);
    world.shots.begin(this.beamShot);
    world.unitHash.query(mid.gx, mid.gy, reach, (unit) => {
      if (!unit.alive || unit === this.ship) return;
      if (this.sweepHit.has(unit.id)) return;
      this.sweepHit.add(unit.id);
      this.tally.damageDealt += unit.takeDamage(
        BEAM_DAMAGE, DamageType.Energy, world, this.ship,
      );
    });
    /*
     * Buildings, and only the enemy's.
     *
     * The one place friendly fire stops, and the reason is not squeamishness: a
     * headquarters has no strike floor against a capital ship, so a lance
     * sweeping across its own base in a rout could destroy it and *lose the
     * match for the person who paid ten thousand coins for the ship*. A gift
     * that can defeat its own side is not a risk worth the drama. Troops move
     * and can be moved; a building stood there before the ship arrived.
     */
    for (const structure of world.structuresOf(enemy)) {
      if (!structure.alive || this.sweepHit.has(structure.id)) continue;
      const d = Math.hypot(structure.centreX - mid.gx, structure.centreY - mid.gy);
      if (d - structure.hitRadius > reach) continue;
      this.sweepHit.add(structure.id);
      this.tally.damageDealt += structure.takeDamage(
        BEAM_DAMAGE, DamageType.Energy, world, this.ship,
      );
    }
    world.shots.end();
    world.effects.spawnExplosion(to.gx, to.gy, 0, 2);
    world.engagements.report(to.gx, to.gy, 3);
  }

  /**
   * Where the lance goes. It must look like a decision, not a nearest-unit query.
   *
   * The densest concentration on the field, or — in SIEGE — the enemy's
   * structures, because that is what the state is for.
   */
  private beamAim(world: World): { gx: number; gy: number } | null {
    /*
     * The lance is a ground weapon, even in HUNT.
     *
     * Both sides can field ships now, and an opposing capital ship is the
     * highest-priority target there is — so a fleet action puts every ship in
     * HUNT against something *flying*. Aimed at it, the prime beam would sweep
     * the ground twenty-six units underneath the enemy ship and hit nothing it
     * was aiming at: a five-second cycle spent on a trench in an empty field.
     *
     * Air is point defence's and the fighters' problem. The beam keeps doing the
     * thing only it can do, which is taking apart whatever is on the ground.
     */
    if (this.priority?.alive === true && !this.priority.isAirborne) {
      return { gx: this.priority.centreX, gy: this.priority.centreY };
    }
    if (this.state === 'siege') {
      const target = this.fattestStructure(world);
      if (target) return { gx: target.centreX, gy: target.centreY };
    }
    const cluster = this.densest(world, () => true, 4);
    if (cluster && cluster.count >= 2) return cluster;
    /*
     * Nothing worth raking, so it takes the enemy's buildings apart instead.
     *
     * A main gun that only fires when a formation happens to have gathered
     * spends most of a quiet match silent, which is the "weapons that exist in
     * code but never fire" failure wearing a reasonable-sounding excuse. There
     * is always an enemy structure, so the beam always has somewhere to go.
     */
    const structure = this.fattestStructure(world);
    if (structure) return { gx: structure.centreX, gy: structure.centreY };
    return null;
  }

  private fattestStructure(world: World): Structure | null {
    let best: Structure | null = null;
    let bestHp = 0;
    for (const s of world.structuresOf(world.enemyTeam(this.ship.team))) {
      if (!s.alive) continue;
      if (s.hp > bestHp) { bestHp = s.hp; best = s; }
    }
    return best;
  }

  /**
   * The heaviest bucket of enemy units on the map.
   *
   * Bucketed on a coarse grid rather than clustered properly: the answer only
   * has to be "where are most of them", it is asked once every twenty seconds,
   * and a real clustering pass over four hundred units to place one shot would
   * be the most expensive thing in the tick for no visible gain.
   */
  private densest(world: World, keep: (u: Unit) => boolean, cell: number): Cluster | null {
    const buckets = new Map<number, Cluster>();
    const size = world.map.size;
    for (const unit of world.unitsOf(world.enemyTeam(this.ship.team))) {
      if (!unit.alive || unit.isAirborne || !keep(unit)) continue;
      const key = Math.floor(unit.gy / cell) * size + Math.floor(unit.gx / cell);
      let bucket = buckets.get(key);
      if (!bucket) { bucket = { gx: 0, gy: 0, count: 0, friendly: 0 }; buckets.set(key, bucket); }
      bucket.gx += unit.gx;
      bucket.gy += unit.gy;
      bucket.count++;
    }
    if (buckets.size === 0) return null;

    /*
     * And it counts its own side in the same buckets.
     *
     * This is the whole of the ship's care for its own troops, and it is a
     * *preference* rather than a veto: a cell with twelve enemies and one
     * friendly still outscores a cell with four enemies and none, because the
     * shot is worth the man. It only refuses when the mix is genuinely bad. What
     * it will not do is check again between aiming and firing — see
     * `cutAndKill` — so a formation that moves into the line during the three
     * seconds of the charge is hit anyway.
     */
    for (const unit of world.unitsOf(this.ship.team)) {
      if (!unit.alive || unit.isAirborne) continue;
      const key = Math.floor(unit.gy / cell) * size + Math.floor(unit.gx / cell);
      const bucket = buckets.get(key);
      if (bucket) bucket.friendly++;
    }

    let best: Cluster | null = null;
    let bestScore = 0;
    for (const bucket of buckets.values()) {
      const score = bucket.count - bucket.friendly * FRIENDLY_WEIGHT;
      if (score <= bestScore) continue;
      bestScore = score;
      best = bucket;
    }
    if (!best || best.count === 0) return null;
    return {
      gx: best.gx / best.count, gy: best.gy / best.count,
      count: best.count, friendly: best.friendly,
    };
  }

  // --- Missile pods ----------------------------------------------------------

  /** Hatches flip open a beat before launch, then twelve rounds arc out. */
  private missiles(dt: number, world: World): void {
    if (this.volleyIn > 0) {
      this.volleyIn -= dt;
      this.podOpen = Math.min(1, this.podOpen + dt / MISSILE_TELEGRAPH);
      this.act();
      if (this.volleyIn <= 0 && this.volleyAt) this.fireVolley(world, this.volleyAt);
      return;
    }
    this.podOpen = Math.max(0, this.podOpen - dt * 1.6);

    this.missileTimer -= dt;
    if (this.missileTimer > 0) return;

    const target = this.missileAim(world);
    if (!target) { this.missileTimer = 0.6; return; }
    this.volleyAt = target;
    this.volleyIn = MISSILE_TELEGRAPH;
    this.act();
  }

  private get missileCycle(): number {
    let cycle = this.escalation >= 2 ? MISSILE_CYCLE_FAST : MISSILE_CYCLE;
    if (this.state === 'advance' || this.state === 'hunt' || this.state === 'siege') {
      cycle *= ADVANCE_TIGHTEN;
    }
    return Math.max(1, cycle - MISSILE_TELEGRAPH);
  }

  /** Clusters of infantry, never a lone soldier. Structures in SIEGE. */
  private missileAim(world: World): { gx: number; gy: number } | null {
    if (this.state === 'siege') {
      const defence = this.nearestDefence(world);
      if (defence) return { gx: defence.centreX, gy: defence.centreY };
    }
    if (this.priority?.alive === true && !this.priority.isAirborne) {
      return { gx: this.priority.centreX, gy: this.priority.centreY };
    }
    const cluster = this.densest(world, (u) => u.def.kind === EntityKind.Infantry, 3);
    if (cluster && cluster.count >= 3) return cluster;
    // Same argument as the beam's: never a lone soldier, but never silent
    // either. With no cluster on the field the volley goes to the defences.
    const defence = this.nearestDefence(world) ?? this.fattestStructure(world);
    return defence ? { gx: defence.centreX, gy: defence.centreY } : null;
  }

  private nearestDefence(world: World): Structure | null {
    let best: Structure | null = null;
    let bestD = Infinity;
    for (const s of world.structuresOf(world.enemyTeam(this.ship.team))) {
      if (!s.alive || s.def.weapon === null) continue;
      const d = Math.hypot(s.centreX - this.ship.gx, s.centreY - this.ship.gy);
      if (d < bestD) { bestD = d; best = s; }
    }
    return best;
  }

  private fireVolley(world: World, at: { gx: number; gy: number }): void {
    this.volleyIn = 0;
    this.volleyAt = null;
    this.missileTimer = this.missileCycle;
    this.tally.volleys++;
    const seq = ++this.volleySeq;
    world.launchCapitalVolley(this.ship, at.gx, at.gy, seq, true);
    world.pushCapitalEvent(this.ship.id, CAPITAL_EVENT.volley, at.gx, at.gy, seq);
    this.act();
  }

  // --- The fighter bay -------------------------------------------------------

  /** Doors open, a wing of four drops out, doors shut. */
  private fighterBay(dt: number, world: World): void {
    if (this.bayOpenFor > 0) {
      this.bayOpenFor -= dt;
      this.doorOpen = Math.min(1, this.doorOpen + dt * 2);
      this.act();
      return;
    }
    this.doorOpen = Math.max(0, this.doorOpen - dt * 1.5);

    this.bayTimer -= dt;
    /*
     * A wing being cut up is replaced rather than mourned.
     *
     * The bays are the one system whose *absence* is visible from the ground: a
     * capital ship with no fighters up looks beaten, and against a side with
     * real anti-air a wing does not survive a twenty-five second cycle. So the
     * cycle is the *maximum* wait rather than the only one, and it is re-checked
     * every tick rather than fixed at launch — the first version decided the
     * wait when the wing left the bay, by which time the wing was at full
     * strength and the number meant nothing. Measured before and after: 41
     * seconds with an empty sky, against a handful.
     */
    const cap = this.escalation >= 1 ? FIGHTER_CAP_ESCALATED : FIGHTER_CAP;
    const up = this.fightersAlive;
    if (up === 0) this.bayTimer = Math.min(this.bayTimer, 0.8);
    else if (up <= WING_SIZE / 2) this.bayTimer = Math.min(this.bayTimer, 3);
    if (this.bayTimer > 0) return;
    if (up >= cap) { this.bayTimer = 3; return; }

    this.bayTimer = this.state === 'hold' ? FIGHTER_CYCLE : FIGHTER_CYCLE * ADVANCE_TIGHTEN;
    this.bayOpenFor = BAY_OPEN;
    const launched = this.launchWing(world, cap);
    if (launched > 0) {
      this.tally.wings++;
      this.tally.fightersLaunched += launched;
      world.pushCapitalEvent(this.ship.id, CAPITAL_EVENT.wing,
        this.ship.gx, this.ship.gy, launched);
    }
    this.act();
  }

  private launchWing(world: World, cap: number): number {
    const def = tryDefOf('alienFighter');
    if (!def) return 0;
    let launched = 0;
    for (let i = 0; i < WING_SIZE && this.fightersAlive + launched < cap; i++) {
      const angle = (i / WING_SIZE) * Math.PI * 2;
      const fighter = world.spawnUnit(
        def, this.ship.team,
        this.ship.gx + Math.cos(angle) * 1.6,
        this.ship.gy + Math.sin(angle) * 1.6,
      );
      if (!fighter) continue;
      fighter.z = this.ship.z - 3;
      fighter.capitalPatron = this.ship.id;
      this.wing.push(fighter);
      launched++;
    }
    // Dead entries are cleared as they are noticed rather than swept: the list
    // is at most ten long and `fightersAlive` already skips the dead.
    if (this.wing.length > 40) this.wing.splice(0, this.wing.length - 40);
    this.orderWing(world);
    return launched;
  }

  /**
   * Fighters get orders, always.
   *
   * The failure this avoids is craft that spawn and then orbit their own launch
   * point for the rest of their lives — which is what happens to any aircraft in
   * this game that is never given a move goal. Enemy aircraft first, then
   * artillery, then whatever is thickest on the ground; the priority target
   * overrides all three.
   */
  private orderWing(world: World): void {
    const enemy = world.enemyTeam(this.ship.team);
    let vector: SimEntity | null = this.priority?.alive === true ? this.priority : null;
    if (!vector) {
      for (const unit of world.unitsOf(enemy)) {
        if (unit.alive && unit.isAirborne) { vector = unit; break; }
      }
    }
    if (!vector) {
      for (const unit of world.unitsOf(enemy)) {
        if (unit.alive && (unit.def.weapon?.range ?? 0) > 12) { vector = unit; break; }
      }
    }
    const cluster = vector
      ? { gx: vector.centreX, gy: vector.centreY }
      : this.densest(world, () => true, 4) ?? world.homePosition(enemy);

    for (const fighter of this.wing) {
      if (!fighter.alive) continue;
      if (vector) fighter.orderAttack(vector, world);
      else fighter.orderMove(cluster.gx, cluster.gy, world);
    }
  }

  // --- The troop bay ---------------------------------------------------------

  /** The ventral bay opens a second before the pods release. */
  private troopBay(dt: number, world: World): void {
    if (this.troopDropIn > 0) {
      this.troopDropIn -= dt;
      this.troopBayOpen = Math.min(1, this.troopBayOpen + dt / TROOP_TELEGRAPH);
      this.act();
      if (this.troopDropIn <= 0) this.dropTroops(world);
      return;
    }
    this.troopBayOpen = Math.max(0, this.troopBayOpen - dt * 1.4);

    this.troopTimer -= dt;
    if (this.troopTimer > 0) return;
    const cycle = this.state === 'hold' ? TROOP_CYCLE : TROOP_CYCLE * ADVANCE_TIGHTEN;
    this.troopTimer = Math.max(1, cycle - TROOP_TELEGRAPH);
    this.troopDropIn = TROOP_TELEGRAPH;
    this.act();
  }

  /**
   * Where the pods land depends entirely on the state.
   *
   * Behind the friendly line while holding, ahead of it while advancing, and
   * inside the enemy's perimeter under siege. Same four pods; three completely
   * different things to watch.
   */
  private dropTroops(world: World): void {
    const count = this.escalation >= 3 ? TROOP_PODS_ESCALATED : TROOP_PODS;
    const zone = this.dropZone(world);
    for (let i = 0; i < count; i++) {
      const angle = (i / count) * Math.PI * 2;
      const gx = zone.gx + Math.cos(angle) * 2.2;
      const gy = zone.gy + Math.sin(angle) * 2.2;
      if (world.dropCapitalPod(this.ship, gx, gy, true)) {
        this.tally.pods++;
        world.pushCapitalEvent(this.ship.id, CAPITAL_EVENT.pod, gx, gy, 0);
      }
    }
    this.act();
  }

  private dropZone(world: World): { gx: number; gy: number } {
    const enemy = world.enemyTeam(this.ship.team);
    if (this.state === 'siege') return world.homePosition(enemy);
    const front = world.aimStrike(this.ship.team) ?? world.homePosition(enemy);
    const home = world.homePosition(this.ship.team);
    // Ahead of the line when pushing, behind it when holding.
    const lean = this.state === 'hold' ? -0.12 : 0.18;
    return {
      gx: front.gx + (front.gx - home.gx) * lean,
      gy: front.gy + (front.gy - home.gy) * lean,
    };
  }

  /** A trooper of this ship's touched down. Counted for the panel and the tally. */
  noteTrooper(): void {
    this.tally.troopers++;
    this.ship.troopersLanded++;
    this.act();
  }

  // --- The tractor beam ------------------------------------------------------

  /**
   * Lift and slam. Nothing is stored and nothing is recoverable.
   *
   * ## What this used to do, and why it stopped
   *
   * It took a soldier every third use and *converted* him — up the beam,
   * counted dead, and a pod came back down with one of theirs in it. That is
   * gone, and not for balance reasons. Taking a living unit away and holding it
   * is the UFO's entire identity at 1,999 coins: the only reversible removal in
   * the game, and the only bet the other side can win back by shooting
   * something down. A 10,000-coin ship doing a lesser version of it in passing
   * made both gifts smaller. One mechanic, one owner. See `Saucer`.
   *
   * What remains is a machine picked up and dropped. It is a *narrow cone* that
   * drops things, against the saucer's wide column that swallows them, so the
   * two read as different even at a glance.
   */
  private tractor(dt: number, world: World): void {
    if (this.tractorPhase !== 'idle') {
      this.tractorFor += dt;
      this.act();
      this.runTractor(world);
      return;
    }
    this.tractorTimer -= dt;
    if (this.tractorTimer > 0) return;

    /*
     * Vehicles, and only vehicles.
     *
     * A ship with no machine to lift simply waits, which is the honest answer:
     * there is nothing here for it to do. It used to fall back to infantry, and
     * infantry are the saucer's business now.
     */
    const victim = this.richestVehicle(world);
    if (!victim) { this.tractorTimer = 1.5; return; }

    this.tractorUses++;
    this.tractorTarget = victim;
    this.tractorPhase = 'mark';
    this.tractorFor = 0;
    this.tally.lifts++;
    this.act();
  }

  private runTractor(world: World): void {
    let victim = this.tractorTarget;
    /*
     * Losing the victim mid-lift re-acquires instead of aborting.
     *
     * A machine held in a beam over a firefight is very likely to be shot by
     * somebody else first, and an emitter that gave up whenever that happened
     * would spend most of the match idle.
     */
    if (!victim || !victim.alive) {
      victim = this.richestVehicle(world);
      if (!victim) { this.releaseTractor(); return; }
      this.tractorTarget = victim;
    }

    const hold = this.ship.z - 4;
    switch (this.tractorPhase) {
      case 'mark':
        if (this.tractorFor >= TRACTOR_MARK) {
          this.tractorPhase = 'lift';
          this.tractorFor = 0;
        }
        return;
      case 'lift': {
        const t = Math.min(1, this.tractorFor / TRACTOR_LIFT);
        victim.z = hold * t * t;
        if (t < 1) return;
        this.tractorPhase = 'hold';
        this.tractorFor = 0;
        return;
      }
      case 'hold':
        victim.z = hold;
        if (this.tractorFor < TRACTOR_HOLD) return;
        this.tractorPhase = 'drop';
        this.tractorFor = 0;
        return;
      default: {
        const t = Math.min(1, this.tractorFor / TRACTOR_DROP);
        victim.z = hold * (1 - t * t);
        if (t < 1) return;
        victim.z = 0;
        // Dropped from the ship's own altitude: the recorded path is the fall,
        // which the replay draws straight down out of the top of the frame.
        const shot = world.shots.instant(
          this.ship, 'TRACTOR DROP', 'orbital', 2.2,
          victim.centreX, victim.centreY, this.ship.z,
          victim.centreX, victim.centreY, 0,
        );
        world.shots.begin(shot);
        this.tally.damageDealt += victim.takeDamage(
          TRACTOR_IMPACT, DamageType.Explosive, world, this.ship,
        );
        world.combat.applySplash(victim.centreX, victim.centreY, 2.2, 140,
          DamageType.Explosive, this.ship.team, this.ship);
        world.shots.end();
        world.effects.spawnExplosion(victim.centreX, victim.centreY, 0, 2.4);
        world.camera.reportImpact(victim.centreX, victim.centreY, 7);
        world.pushCapitalEvent(this.ship.id, CAPITAL_EVENT.tractorDrop,
          victim.centreX, victim.centreY, 0);
        this.releaseTractor();
        return;
      }
    }
  }

  private releaseTractor(): void {
    if (this.tractorTarget && this.tractorTarget.alive) this.tractorTarget.z = 0;
    this.tractorTarget = null;
    this.tractorPhase = 'idle';
    this.tractorFor = 0;
    // Shot to shot, as every cycle here is: the seven seconds a lift takes come
    // out of the forty-five, not on top of them.
    this.tractorTimer = Math.max(4,
      TRACTOR_CYCLE - (TRACTOR_MARK + TRACTOR_LIFT + TRACTOR_HOLD + TRACTOR_DROP));
  }

  /** The most expensive enemy vehicle on the field, wherever it is. */
  private richestVehicle(world: World): Unit | null {
    let best: Unit | null = null;
    let bestCost = 0;
    for (const unit of world.unitsOf(world.enemyTeam(this.ship.team))) {
      if (!unit.alive || unit.def.kind !== EntityKind.Vehicle) continue;
      if (unit.z > 0.2) continue;
      const cost = unit.def.cost ?? 0;
      if (cost > bestCost) { bestCost = cost; best = unit; }
    }
    return best;
  }


  // --- The harvest drill -----------------------------------------------------

  /** SIEGE only: a drill beam into the ground, and the pit it leaves. */
  private harvest(dt: number, world: World): void {
    this.drilling = this.state === 'siege';
    if (!this.drilling) { this.drillBite = 0; return; }

    this.drillFor += dt;
    this.tally.drillSeconds += dt;
    this.drillBite -= dt;
    this.act();

    if (this.drillBite <= 0) {
      this.drillBite = DRILL_BITE;
      const radius = Math.min(3, 1 + Math.floor(this.drillFor / 12));
      world.marks.quarry(this.ship.gx, this.ship.gy, radius);
      world.effects.spawnDust(this.ship.gx, this.ship.gy, 0);
    }

    /*
     * Drilling buys escalation early.
     *
     * Fifteen seconds of it is worth a minute on station — the ship is taking
     * the map apart rather than waiting, and the ladder should notice.
     */
    if (this.drillFor - this.drillCredit >= DRILL_ESCALATION_SECONDS) {
      this.drillCredit = this.drillFor;
      this.drillEscalation += 60;
    }
  }

  // --- Infestation -----------------------------------------------------------

  /** Growth seeds under the hull while it is pushing forward. */
  private infest(dt: number, world: World): void {
    if (this.state !== 'advance' && this.state !== 'siege') return;
    this.infestTimer -= dt;
    if (this.infestTimer > 0) return;
    this.infestTimer = 6;
    world.marks.seedInfestation(this.ship.gx, this.ship.gy);
  }

  // --- Reporting -------------------------------------------------------------

  /** What the status panel says the ship is doing, in words. */
  get label(): string {
    return this.state.replace('-', ' ').toUpperCase();
  }

  /** Seconds until the prime beam next fires, for the panel's countdown. */
  get beamIn(): number {
    if (this.beamPhase === 'idle') return Math.max(0, this.beamTimer);
    if (this.beamPhase === 'traverse') return BEAM_TRAVERSE * (1 - this.beamPhaseAt) + BEAM_CHARGE;
    if (this.beamPhase === 'charge') return BEAM_CHARGE * (1 - this.beamPhaseAt);
    return 0;
  }

  /** Pull the wire fields onto a replicating page's copy of the ship. */
  applyWire(
    state: number, beamPhase: number, phaseAt: number, aimX: number, aimY: number,
    aimAngle: number, sweepAt: number, podOpen: number, doorOpen: number,
    troopOpen: number, drilling: boolean, tractorPhase: number, tractorId: number,
    world: World,
  ): void {
    /*
     * Every field is defended, because a short row is a real thing.
     *
     * The capital row got fourteen columns longer with this patch, and a page on
     * the new code talking to a server still on the old one receives the seven
     * it always had — so `phaseAt`, `aimX` and the rest arrive as `undefined`.
     * Assigned straight through, that put `undefined` into fields the whole view
     * does arithmetic on, and the first thing the ship did on a live page was
     * throw. Caught by pointing a freshly built page at a world server that had
     * been running since before the patch, which is exactly the situation every
     * deploy creates for a minute or two.
     */
    const num = (v: number, fallback = 0): number => (
      typeof v === 'number' && Number.isFinite(v) ? v : fallback
    );
    this.state = CAPITAL_STATES[state] ?? 'hold';
    this.beamPhase = BEAM_PHASES[beamPhase] ?? 'idle';
    this.beamPhaseAt = num(phaseAt);
    this.aimX = num(aimX, this.ship.gx);
    this.aimY = num(aimY, this.ship.gy);
    this.aimAngle = num(aimAngle);
    this.podOpen = num(podOpen);
    this.doorOpen = num(doorOpen);
    this.troopBayOpen = num(troopOpen);
    this.drilling = drilling === true;
    this.tractorPhase = TRACTOR_PHASES[tractorPhase] ?? 'idle';
    this.tractorTarget = num(tractorId) > 0 ? world.entityById(tractorId) : null;

    /*
     * The trench is cut on the watching page too, from the sweep it is handed.
     *
     * Not streamed as tiles: the sweep's aim, angle and progress are four
     * numbers and the trench is tens of tiles, so every page cuts its own from
     * the same line. It has to happen *here* rather than in a view, because a
     * page with no camera on the ship still has to end up with the same map.
     */
    if (this.beamPhase === 'sweep') {
      const swept = num(sweepAt);
      if (swept < this.sweepAt) this.sweptTo = 0;
      this.sweepAt = swept;
      const from = this.lancePoint(this.sweptTo);
      const to = this.lancePoint(this.sweepAt);
      this.sweptTo = this.sweepAt;
      world.marks.carve(from.gx, from.gy, to.gx, to.gy);
    } else {
      this.sweepAt = 0;
      this.sweptTo = 0;
    }
  }
}

/** Target masks a fighter is allowed to engage. Exported for the probe. */
export const FIGHTER_TARGETS = TargetMask.All;
