/**
 * The simulation container: entity storage, per-team indices, the systems that
 * operate on them, and the render layers they draw into.
 *
 * Entities are kept in per-team dense arrays with swap-removal. Every system
 * that needs a proximity query goes through the shared spatial hash, which is
 * rebuilt once per tick rather than maintained incrementally — cheaper at these
 * counts and impossible to desynchronise.
 */
import { Container, Graphics, Sprite } from 'pixi.js';
import {
  ESCALATION_FULL, ESCALATION_START, EXHAUSTION_AT, EXHAUSTION_FLOOR, EXHAUSTION_SPAN,
  Layer, TEAMS, TOTAL_WAR_AT, TOTAL_WAR_INCOME, enemyOf, type TeamId,
  TILE_W, TILE_H,
} from '../core/Config';
import { RNG } from '../core/RNG';
import { SpatialHash } from '../core/SpatialHash';
import { DepthSorter, type Sortable } from '../iso/DepthSorter';
import { depthKey, gridToScreen } from '../iso/Iso';
import { CRATER_CANVAS } from '../render/sprites/units';
import { COLOSSUS_MONUMENT_CANVAS } from '../render/sprites/colossus';
import { CinematicCamera } from '../iso/CinematicCamera';
import { EngagementTracker, structureValue } from '../spectate/EngagementTracker';
import { InfluenceMap } from '../ai/InfluenceMap';
import { ReplayTape } from '../spectate/ReplayTape';
import { ShotLog } from './ShotLog';
import { Saucer } from '../entities/Saucer';
import { Wayfinding } from './Wayfinding';

/**
 * Share of a victim's build cost the golden tank's kill pays its treasury.
 *
 * Forty per cent: a light tank it destroys returns about two hundred, a rifleman
 * forty. Enough that a golden tank on a streak visibly funds its side, well
 * short of a kill paying for the tank that made it. See `payMidas`.
 */
export const MIDAS_SHARE = 0.4;
import { ShockTrooper } from '../entities/ShockTrooper';
import { GhostTank } from '../entities/GhostTank';
import { BlackoutDirector, PULSE_RADIUS } from './Blackout';
import { MedicUnit } from '../entities/Medic';
import { BeamSystem } from './Beams';
import { BeamView } from '../render/BeamView';
import { SpectatorDirector } from '../spectate/SpectatorDirector';
import type { GameMap } from '../map/GameMap';
import { Biome, DecalKind, isWasteland } from '../map/BiomeTypes';
import { MoveClass, NavGrid } from '../pathfinding/NavGrid';
import { PathService } from '../pathfinding/PathService';
import { GOLDEN_TANK_HERO_SPRITES, SpriteLibrary } from '../render/SpriteLibrary';
import type { TerrainRenderer } from '../render/TerrainRenderer';
import { SimEntity, UnitState, resetEntityIds } from '../entities/SimEntity';
import { Unit } from '../entities/Unit';
import { InfantryUnit } from '../entities/Infantry';
import { MarksmanUnit } from '../entities/Marksman';
import { VehicleUnit } from '../entities/Vehicle';
import { ROAD_TITAN_EVENT, RoadTitan } from '../entities/RoadTitan';
import { AircraftUnit } from '../entities/Aircraft';
import { Mothership } from '../entities/Mothership';
import { CommandPlatform } from '../entities/CommandPlatform';
import { COLOSSUS_EVENT, COLOSSUS_STOMP_RADIUS, Colossus } from '../entities/Colossus';
import { Structure } from '../entities/Structure';
import { CAPTURE_RADIUS, OUTPOST_SIZE, ResearchOutpost } from '../entities/ResearchOutpost';
import { SITE_INFO, SiteKind } from '../map/Theatre';
import { ResearchSystem } from './ResearchSystem';
import { BuffSystem } from './Buffs';
import { findChokepoints, type Chokepoint } from './Chokepoints';
import { planHoldingGrounds, type HoldingGround } from './Fortification';
import { EconomySystem } from './EconomySystem';
import { ProductionSystem } from './ProductionSystem';
import { TargetingSystem } from './TargetingSystem';
import { CombatSystem } from './CombatSystem';
import { ProjectileSystem } from './ProjectileSystem';
import { ParticleSystem } from './ParticleSystem';
import type { HordeReport } from '../live/HordeRelease';
import { StencilCache, stencilWidth } from '../render/Stencil';
import { BattleLog } from './BattleLog';
import { ClampLog } from './Clamps';
import { LossLedger } from './LossLedger';
import { MAX_CRATERS, Monuments, inscription, type MonumentRecord } from './Monuments';
import type { SetPieceRun } from './SetPiece';
import type { StrikeRun } from './OrbitalStrike';
import type { WorldEndRun } from './WorldEnd';
import { TerrainConversion } from './Wasteland';
import { CapitalMarks } from './CapitalMarks';
import { CAPITAL_EVENT } from './CapitalOps';
import {
  SKYBRIDGE_CINEMATIC_SECONDS, resetSkybridgeIds, type SkybridgeRun,
} from './Skybridge';
import { tryDefOf } from '../data/registry';
import type { MusterReport } from '../live/MusterRelease';
import { HeroKind, HeroSystem, heroDisplayName } from './Heroes';
import { OperationLog, resetOperationIds } from '../ai/Operations';
import {
  DamageType, EntityKind, isAircraft, isBuilding, isDefense, isInfantry, isVehicle,
  type BuildingDef, type DefenseDef, type EntityDef,
} from '../data/types';
import { dist2, headingToFacing8 } from '../core/MathUtils';

/** How far from an engineer construction may be sited. */
/**
 * How close an engineer has to be to raise something.
 *
 * Deliberately short. It is the difference between "a builder is working here"
 * and "a builder is somewhere in the area", and the latter is what made
 * fortifications look like they materialised out of nothing.
 */
const ENGINEER_BUILD_RADIUS = 4;
/** How far from a held capture point that team may fortify. */
const OUTPOST_BUILD_RADIUS = 11;
/** How far from ground a static operation holds that team may fortify. */
const OPERATION_BUILD_RADIUS = 12;

/** The slice of an operation placement cares about. */
interface OperationLike {
  readonly isStatic: boolean;
  readonly members: ReadonlySet<number>;
  readonly gx: number;
  readonly gy: number;
}
type OperationHolder = () => readonly OperationLike[];
/** Units that can act as a mobile construction site. */
const BUILDER_IDS = new Set(['engineer', 'engineerVehicle']);
/** Research points a second each side earns on a theatre map with no stations held. */
const THEATRE_RESEARCH_BASELINE = 0.45;
/** Tiles per cell of the presence grid. Matches the spatial hashes. */
const PRESENCE_CELL = 8;
/**
 * Furthest a structure's centre, or its edge, can be from the corner it is
 * indexed by. Added to a structure query's radius so the index returns a
 * superset and the caller's own distance test stays the authority.
 */
export const STRUCTURE_REACH = 6;
/**
 * A patch of walkable ground smaller than this is a pocket, not an island.
 *
 * Now that regions honour cliffs, a ledge above a ridge is a region of its own.
 * A few dozen tiles is somewhere a unit can reach and never leave; anything
 * larger is terrain worth respecting.
 */
const POCKET_TILES = 40;
/** Seconds of construction coalesced into one re-label of the ground regions. */
const REGION_RELABEL_DEBOUNCE = 0.5;
const REGION_STEPS: readonly (readonly [number, number])[] = [
  [1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1],
];

/**
 * How a match ended.
 *
 * Three states, and the third is the one that needed adding. `no-result` is not
 * a tie: a tie is something two armies arrive at, and this is the match being
 * terminated with both of them still standing. Any ladder, streak or standings
 * system must treat it as a match that did not conclude, because it did not.
 */
export type MatchOutcome = 'running' | 'victory' | 'no-result';

export interface KillEvent {
  victim: string;
  victimTeam: TeamId;
  killer: string | null;
  killerTeam: TeamId | null;
  at: number;
}

/** Eight-way neighbourhood, matching the pathfinder. */
const NEIGHBOURS: readonly (readonly [number, number])[] = [
  [1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1],
];

/**
 * How long the broadcast holds each strategic event, in seconds.
 *
 * Long enough to see it happen: a missile has to cross the ground, a rocket has
 * to climb, an orbital strike has to be marked, arrive and leave a crater.
 */
/**
 * How much of the map's rows the wear sweep covers per second, and how much it
 * subtracts. Together these heal an untravelled tile from a full path back to
 * clean ground over roughly ten minutes.
 */
/** The plate: dark bronze backing, lit name, dimmer statistics. */
const MONUMENT_PLATE = 0x241d12;
const MONUMENT_PLATE_NAME = 0xe8c98a;
const MONUMENT_PLATE_STAT = 0x9a8a6a;

/**
 * Seconds the setting takes: heat bleeding out, bronze turning, motion stopping.
 *
 * Slow on purpose, and the slowest beat in any gift. Everything else on the
 * board is an arrival; this is the only thing that is an ending, and an ending
 * that resolved in half a second would be a wreck popping into a statue.
 */
const MONUMENT_SETTING_SECONDS = 4;

/**
 * Seconds the machine spends being an ordinary wreck before it sets.
 *
 * The fall and the burn before a Colossus sets. The cheaper Road Titan owns a
 * different skidding crash and never enters this monument path.
 */
const MONUMENT_BURN_SECONDS = 4.5;

/**
 * Capital ships one side may have flying at once.
 *
 * A frame-budget ceiling rather than a design one — see `spawnCapitalShip`. Six
 * ships is roughly eighty extra aircraft once their wings are counted, which is
 * the point at which the war underneath stops being the subject.
 */
const MAX_CAPITAL_FLEET = 6;
/** Tiles between berths when a side has more than one ship up. */
const CAPITAL_BERTH_SPACING = 9;

/**
 * How a capital ship falls.
 *
 * Gentle gravity on purpose: from its cruising altitude this puts the hull about
 * four seconds in the air, which is long enough for the camera to find it and
 * for the other side to understand what has happened. Real gravity would drop it
 * in under a second and the biggest event in the match would be a blink.
 */
const CRASH_GRAVITY = 3.2;
/** Radians a second the wreck rolls as it comes down. */
const CRASH_ROLL = 0.55;
/** Splash when it lands, in tiles. Everything under it dies, both sides. */
const CRASH_BLAST = 6;
/** Altitude a page assumes when it hears about a crash it did not run. */
const CRASH_START_Z = 26;
/** Falls and graves kept at once. Both are rare; both are bounded anyway. */
const MAX_CRASHES = 8;
const MAX_DERELICTS = 12;
/** SKYBRIDGE's smaller platform falls faster than a capital ship. */
const SKYBRIDGE_CRASH_GRAVITY = 6;
const SKYBRIDGE_CRASH_BLAST = 4.5;
const MAX_SKYBRIDGE_WRECKS = 8;

/** Events and calls kept for the wire. Bounded for the same reason abductions are. */
const MAX_CAPITAL_EVENTS = 24;
const MAX_CAPITAL_CALLS = 12;
/** Fresh Colossus releases kept for spectator pages. */
const MAX_COLOSSUS_EVENTS = 32;
/** Fresh Road Titan revs, launches and landings kept for spectator pages. */
const MAX_ROAD_TITAN_EVENTS = 48;
/** One missile volley, and what one round of it does. See `launchCapitalVolley`. */
const CAPITAL_VOLLEY = 12;
const CAPITAL_MISSILE_DAMAGE = 50;
const CAPITAL_MISSILE_SPLASH = 1.7;
/**
 * What a capital ship's splash does to its own side.
 *
 * Full value, and the number is here rather than inlined because it is the one
 * knob on the whole feature that a balance argument would want to turn. A ship
 * aims away from its own troops — see `CapitalOps.densest` — and does not check
 * again between aiming and firing, which is the entire mechanic: it is careful,
 * not omniscient, and men who walk into a lit ground line are its own problem.
 */
const CAPITAL_FRIENDLY_FIRE = 1;
/** Health a second a plasma trooper recovers standing on alien growth. */
const INFESTED_REGEN = 3;
/** The green everything alien lands in. Matches the plasma trooper's tracer. */
const CAPITAL_POD_GREEN = 0x66ff9c;

/** The orbital strike's splash, in tiles. Matches the weapon; not a free number. */
const CRATER_SPLASH_TILES = 7;
/** Seconds the glass takes to go from lit cracks to cold. Then it never changes. */
const CRATER_COOLING_SECONDS = 20;


/**
 * Saucers one side may have in the air at once.
 *
 * Two, so a viewer who buys the tier twice gets two of them rather than one
 * that fills faster — the gift is a bet and doubling the stake should double
 * the number of bets, not shorten the one already running.
 */
const MAX_SAUCERS = 2;

/**
 * Tiles a gift medic covers for the purpose of catching a casualty.
 *
 * Wider than its treatment range on purpose: the medic has to *run there*, and
 * a radius that only caught men already at its feet would make the whole
 * mechanic invisible. This is the size of the area it is responsible for, not
 * the length of its arm.
 */
const CASUALTY_REACH = 11;
/** Seconds a downed man has. The single balance dial for the whole tier. */
const BLEED_OUT_SECONDS = 12;
/** Health he comes back at. A save, not a fresh unit. */
const REVIVE_HP = 0.35;
/** And he is on his knees for this long afterwards. */
const REVIVE_STAGGER = 2;

/** Distance and progress of a point along a finite ground segment. */
function segmentMeasure(
  px: number, py: number, ax: number, ay: number, bx: number, by: number,
): { distance: number; along: number } {
  const dx = bx - ax;
  const dy = by - ay;
  const length2 = dx * dx + dy * dy || 1;
  const along = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / length2));
  const x = ax + dx * along;
  const y = ay + dy * along;
  return { distance: Math.hypot(px - x, py - y), along };
}


const WEAR_DECAY_SWEEP = 0.35;
const WEAR_DECAY_STEP = 3;
/**
 * Tread outlasts the ground giving way, so it fades at a third of the rate.
 *
 * Grass stands back up in an afternoon; a rut cut by forty tons does not. This
 * is also what lets a route *build*: a road that a column uses every few minutes
 * keeps the marks from the last column, which is the difference between a track
 * that darkens over a match and one that never gets past its first stage.
 */
const TRACK_DECAY_STEP = 1;

const SPOTLIGHT_SECONDS = {
  missile: 9, orbital: 13, silo: 9, rocket: 15, gift: 6,
} as const;
/** Which event wins when two want the camera at once. */
const SPOTLIGHT_RANK = {
  // A gift is the most frequent of these and the least consequential, so
  // anything strategic outranks it — a missile in the air is not interrupted
  // because somebody sent three riflemen.
  gift: 0, silo: 1, missile: 2, rocket: 3, orbital: 4,
} as const;

export class World {
  readonly root = new Container();
  readonly shadowLayer = new Container();
  readonly entityLayer = new Container();
  readonly airLayer = new Container();

  readonly nav: NavGrid;
  readonly paths: PathService;
  readonly economy: EconomySystem;
  readonly production: ProductionSystem;
  readonly targeting: TargetingSystem;
  readonly combat: CombatSystem;
  readonly projectiles: ProjectileSystem;
  readonly effects: ParticleSystem;
  /** Number of real operation withdrawals that successfully raised smoke. */
  tacticalRetreats = 0;
  /**
   * The march each side has running, or null.
   *
   * Written by `HordeRelease` on the page holding the war, and overwritten from
   * the snapshot on a page watching one — the same arrangement the buffs use,
   * and for the same reason: the count is a promise made to somebody who paid,
   * so the banner reads one field whichever kind of page it is drawing on.
   */
  readonly hordeReports: [HordeReport | null, HordeReport | null] = [null, null];


  /**
   * What each side has lost, and the ground the last few fell on.
   *
   * Written from `recordLoss`, which runs on the page holding the war and on
   * every page watching one, so the positions exist everywhere for free. The
   * *total* is corrected from the wire on a replicating page — see
   * `LossLedger.overwriteTotal` — because a viewer who joined twenty minutes in
   * has watched a fraction of the deaths and the number goes under a donor's
   * name.
   */
  /**
   * Rules that changed an outcome, so the game can say so out loud.
   *
   * Written by `SimEntity.takeDamage` where the strike floor bites. Nothing in
   * the simulation reads it back — see `ClampLog`.
   */
  readonly clamps = new ClampLog();

  readonly losses = new LossLedger();

  /**
   * Landmarks left by fallen TITAN machines. See `Monuments`.
   *
   * Not entities, deliberately and structurally: they are display objects with
   * a depth key and nothing else, so no targeting list, spatial hash, nav grid
   * or AI can reach one to be affected by it.
   */
  readonly monuments = new Monuments((monument) => this.retireMonument(monument));

  /**
   * Glassed ground left by orbital strikes.
   *
   * The same landmark system with a different mesh and a tighter cap — see
   * `Monuments` and `MAX_CRATERS`. Craters are the only thing in the game that
   * changes the terrain for the rest of the match, and like the monuments they
   * are display objects with a depth key and nothing else: no pathing change,
   * no cover, no hazard, no vision effect, and nothing for the simulation to
   * reach. There is no radiation and no fallout because the simulation has no
   * such mechanic, and this tier must not imply one.
   */
  readonly craters = new Monuments((c) => this.retireMonument(c), MAX_CRATERS);

  /**
   * The map turning to wasteland, once and permanently.
   *
   * Constructed with every match and idle in all but a handful of them: it does
   * nothing at all until `begin` is called, which only the world-destruction
   * event does. Held here rather than in a view because it writes biomes into
   * the map — it is a change to the world, not a picture drawn over one. See
   * `TerrainConversion`.
   */
  readonly conversion: TerrainConversion;

  /**
   * The scars a capital ship writes into the ground. See `CapitalMarks`.
   *
   * Constructed with every match and idle in nearly all of them — it does
   * nothing until a ship starts cutting trenches in it. Held here rather than on
   * the ship because the marks outlive the ship: a mothership shot down at four
   * minutes leaves its trenches, its craters and its growth on the map for the
   * rest of the match, and that is the point of them.
   */
  readonly marks: CapitalMarks;

  /**
   * Discrete things a capital ship did, for the pages that only watch.
   *
   * Nearly everything about the ship is *continuous* — its state, the beam's
   * aim and progress, the doors, the drill — and continuous facts ride on the
   * capital row where a page can simply draw them. What cannot be derived is the
   * instant: the tick a volley left the tubes, a pod was released, a subject was
   * taken. Those are here, bounded and stale-filtered exactly as the abductions
   * are, because a page joining now must not replay a minute of old launches.
   */
  readonly capitalEvents: {
    at: number; id: number; kind: number; a: number; b: number; c: number;
  }[] = [];

  /**
   * Discrete releases from ground Colossi. Charge/progress rides in a compact
   * continuous row; only the instant a lance, stomp or Aegis breaks is an event.
   */
  readonly colossusEvents: {
    at: number; id: number; kind: number; a: number; b: number; c: number;
  }[] = [];

  /**
   * Contact beats from the Road Titan.
   *
   * The victim's x/y/z already ride in the ordinary unit row while it is in
   * flight. Only the instants at either end need to cross the wire so every
   * page plays the same chrome burst, nitro crack and landing ring once.
   */
  readonly roadTitanEvents: {
    at: number; id: number; kind: number; a: number; b: number; c: number;
  }[] = [];

  /**
   * What the ship has to say, and to whom.
   *
   * Sequence-numbered rather than time-filtered, so a page acts on each call
   * exactly once however many snapshots carry it — the same arrangement
   * `BuffSystem.announcements` uses, and for the same reason.
   */
  readonly capitalCalls: {
    seq: number; at: number; team: TeamId; line: string; sub: string;
  }[] = [];
  private capitalCallSeq = 0;

  /**
   * Capital ships on their way down, and the wrecks they leave.
   *
   * The falling hull is not an entity — see `downCapital` — so it lives here as
   * plain numbers that both the simulation and the view can read, and the grave
   * it turns into is a display object with a position and nothing else. Neither
   * can be targeted, pathed around, hidden behind or hurt by anything, which is
   * the same guarantee the monuments and the craters give.
   */
  readonly crashes: {
    team: TeamId; donor: string; gx: number; gy: number; z: number;
    vx: number; vy: number; vz: number; spin: number; fell: number;
    kills: number; facing: number;
    /**
     * Which hull is coming down.
     *
     * The fall, the cook-offs on the way, the ground blast and the scorch are
     * the same event for both and are written once. What differs is the wreck:
     * a capital ship leaves a three-hundred-pixel derelict that stays for the
     * match, and a saucer leaves a crater. Two crash implementations to express
     * that difference would be two places for the fall to drift.
     */
    kind: 'capital' | 'saucer';
  }[] = [];

  readonly derelicts: {
    team: TeamId; donor: string; gx: number; gy: number;
    kills: number; at: number; variant: number;
  }[] = [];

  /** A SKYBRIDGE platform falling, and the permanent deck it leaves. */
  readonly skybridgeCrashes: {
    runId: number; team: TeamId; donor: string; gx: number; gy: number;
    z: number; vx: number; vy: number; vz: number; fell: number; facing: number;
  }[] = [];

  readonly skybridgeWrecks: {
    runId: number; team: TeamId; donor: string; gx: number; gy: number;
    at: number; variant: number;
  }[] = [];

  /** Current authoritative operation report, or its replicated copy. */
  skybridge: SkybridgeRun | null = null;
  /** Completed operations retained so late viewers reconstruct their scars. */
  readonly skybridgeHistory: SkybridgeRun[] = [];

  /**
   * The mothership crossing overhead, or null for a clear sky.
   *
   * Written by `SetPieceDirector` on the page holding the war and overwritten
   * from the snapshot on a page watching one — the same arrangement the march,
   * the muster and the buffs use. The eclipse's light level rides on it, which
   * is why it is one field: two views must never be at different points of the
   * same darkening.
   */
  setPiece: SetPieceRun | null = null;

  /**
   * The orbital strike locked on, counting down, or resolving — or null.
   *
   * Streamed for the same reason the crossing is: the reticle, the countdown
   * and the numbers on the result card are one shared event, and two views a
   * second apart on a five-second countdown would show different digits.
   */
  strike: StrikeRun | null = null;

  /**
   * Where the eclipse and the hull are drawn.
   *
   * Inside `root` so every view that renders the world gets the same shadow
   * over the same tiles — including the broadcast, which renders the world
   * twice into two bands and would otherwise need the effect to know about
   * viewports. Above everything else in the world, because the thing casting
   * the shadow is above everything else on the map.
   */
  readonly skyLayer = new Container();

  /**
   * The muster each side has running, or null.
   *
   * Written by `MusterRelease` on the page holding the war and overwritten from
   * the snapshot on a page watching one — the same arrangement the march and
   * the buffs use. The banner reads one field whichever kind of page it is on,
   * and both numbers under a donor's name come from the world that counted the
   * dead rather than from whatever a client managed to observe.
   */
  readonly musterReports: [MusterReport | null, MusterReport | null] = [null, null];

  /**
   * Men who have just stood up, as `[entity id, ground]`.
   *
   * The ceremony itself, for pages that only watch. Every other arrival in the
   * game is reconstructed from a unit simply turning up — but a page cannot
   * tell a mustered heavy gunner from a gifted one, and it must not guess:
   * `heavyGunner` is delivered by two different tiers, one of which is a single
   * commander that should keep the ordinary golden summon. Guessing wrong means
   * the wrong ceremony on the only screen the gift exists for.
   *
   * So the identity travels and nothing else does. The ash, the hold and the
   * figure standing out of it are all rebuilt client-side from the id.
   */
  readonly musterRises: { at: number; id: number; gx: number; gy: number }[] = [];

  /**
   * Name plates, made once per distinct donor and released with the last machine.
   *
   * Owned by the match rather than by a module, so ending one cannot leave the
   * next paying for names nobody is called any more. See `StencilCache`.
   */
  readonly stencils = new StencilCache();
  readonly camera: CinematicCamera;
  /** Named, persistent hotspots derived from combat activity. */
  readonly engagements: EngagementTracker;
  /**
   * Where each side is strong, on a coarse grid. Shared by both generals —
   * it is a fact about the board, not a private opinion, and computing it twice
   * would produce two identical copies.
   */
  readonly influence: InfluenceMap;
  /** Chooses what the camera looks at. Ticked per frame, not per sim tick. */
  readonly director: SpectatorDirector;
  /**
   * Last ten seconds of settled render state for instant replay.
   *
   * Told where the broadcast is pointed, so it can prefer events the audience
   * has *not* already watched — see `rankCue`. The probe is a function rather
   * than a value because a cue can be raised at any point in a tick and the
   * answer has to be the shot as it is then.
   */
  readonly replay = new ReplayTape();
  /**
   * Who shot whom, with what, along which path.
   *
   * Beside the tape rather than inside it because the two answer different
   * questions from different sources: the tape samples the world, this one is
   * fed by the weapons as they fire. See `ShotLog`.
   */
  readonly shots = new ShotLog();
  /**
   * Beams that exist as objects rather than as effects. See `Beams`.
   *
   * A system rather than a field on the ship that fires them, because the
   * invariants are global: at most one beam per emitter *and* at most one per
   * target, which is not a question any single ship can answer about itself.
   */
  readonly beams = new BeamSystem();
  readonly beamView = new BeamView();
  /**
   * The stall watchdog: nothing on this map stands still for five seconds.
   *
   * A system rather than a rule inside movement, because the question it asks
   * — has this entity's position changed — cannot be answered by the code that
   * moves it. Every one of the ways a unit gets stranded is a path, an order or
   * a formation believing it has already done its job. See `Wayfinding`.
   */
  readonly wayfinding = new Wayfinding();
  /**
   * The BLACKOUT tier's firing computer. See `Blackout`.
   *
   * On the world rather than on the page because the aiming, the four pulses
   * and the permanent damage are all simulation — a replicating page has to be
   * able to draw the sequence without being able to decide any of it.
   */
  readonly blackout = new BlackoutDirector();
  /**
   * True on a page that is only watching a world somebody else is running.
   *
   * Set by `WorldReplica`, and read by the handful of places that must not act
   * on their own. Everything a watching page sees arrives through the wire;
   * it never creates authoritative simulation state locally.
   */
  spectating = false;
  readonly battleLog = new BattleLog();
  /** Shared operations log for both officer corps. */
  readonly operationLog = new OperationLog();
  /** Per-team technology, paid for out of the contested outposts. */
  readonly research = new ResearchSystem();
  /** Timed advantages bought by the audience. See `BuffSystem`. */
  readonly buffs: BuffSystem;
  /** Named commander identities and their bounded, authoritative result history. */
  readonly heroes = new HeroSystem(() => this.allEntities());
  /** The four neutral capture points. Never destroyed, only taken. */
  readonly outposts: ResearchOutpost[] = [];
  /** Decisive crossings on the ground route between the bases. */
  readonly chokepoints: Chokepoint[] = [];
  readonly rng: RNG;
  private readonly operationHolders: [OperationHolder | null, OperationHolder | null] = [null, null];

  readonly unitHash: SpatialHash<Unit>;
  /**
   * Each side's structures, indexed by where they stand.
   *
   * Target acquisition used to walk the whole enemy structure list on every
   * search — "few enough to scan linearly", which was true of thirty buildings
   * on a 96-tile map and is not true of four hundred on a theatre. Keyed on a
   * footprint's corner, so a query pads its radius by `STRUCTURE_REACH`.
   */
  readonly structureHash: readonly [SpatialHash<Structure>, SpatialHash<Structure>];
  /**
   * Where each side has anything at all, as a coarse grid of flags.
   *
   * The cheapest question in targeting is "is there an enemy within a mile of
   * here", and for most of a large map, most of the time, the answer is no. A
   * column on the march asked the expensive version of it 30 times a second
   * per vehicle. See `hostileNear`.
   */
  private readonly presence: [Uint8Array, Uint8Array];
  private readonly presenceCols: number;

  private readonly units: [Unit[], Unit[]] = [[], []];
  private readonly structures: [Structure[], Structure[]] = [[], []];
  /**
   * Every live entity by id.
   *
   * `entityById` used to walk both armies and both build lists on every call,
   * which was fine while the only callers were the replay tape and the follow
   * camera asking once a frame. A page replicating a streamed world resolves an
   * id for every row of every snapshot — eight hundred lookups fifteen times a
   * second — and a linear scan turns that into millions of comparisons.
   */
  private readonly byId = new Map<number, SimEntity>();
  private readonly sortables: Sortable[] = [];
  /**
   * Depth-sort entries for monuments, keyed by monument id.
   *
   * Held so retiring one can take its entry out of `sortables`. Leaving a
   * destroyed view in that list crashes the sorter on the next frame.
   */
  private readonly monumentSortables = new Map<number, Sortable>();
  private readonly airSortables: Sortable[] = [];

  private readonly entitySorter: DepthSorter;
  private readonly airSorter: DepthSorter;

  private readonly rallies: [{ gx: number; gy: number }, { gx: number; gy: number }];
  private readonly homes: [{ gx: number; gy: number }, { gx: number; gy: number }];
  private readonly tiers: [number, number] = [0, 0];

  readonly killFeed: KillEvent[] = [];
  /**
   * Whether each side has put something in orbit yet.
   *
   * Researching Orbital Command buys the *right* to fire from orbit; this is the
   * rocket that actually put the thing up there. Kept as world state rather than
   * as a fact about the silo, because the capability outlives the building — an
   * orbital asset does not fall out of the sky when its launch pad is bombed.
   */
  readonly orbitalReady: [boolean, boolean] = [false, false];
  /**
   * Something the broadcast should be pointed at right now, and until when.
   *
   * Strategic weapons are the rarest and most consequential thing in a match and
   * the easiest to miss: a silo goes up behind a base nobody is watching, a
   * rocket climbs out of frame, a missile crosses the map in three seconds. The
   * director's usual ranking cannot find them — it ranks *fighting*, and a
   * launch is quiet until it lands. So the world says so directly.
   */
  spotlight: {
    /** Where it lands. */
    readonly gx: number; readonly gy: number;
    /** Where it comes from, so the shot can start at the silo. */
    readonly fromX: number; readonly fromY: number;
    readonly team: TeamId;
    readonly kind: 'missile' | 'orbital' | 'silo' | 'rocket' | 'gift';
    /** Simulation time the cue opened, which drives the shot's phases. */
    readonly startedAt: number;
    readonly until: number;
    /** The munition to follow once it is in the air; 0 before it exists. */
    entityId: number;
  } | null = null;
  elapsed = 0;
  winner: TeamId | null = null;

  /**
   * How this match finished, or that it has not.
   *
   * `no-result` is not a draw and must never be presented as one. A draw is an
   * outcome the two armies reached; this is the match being *terminated* with
   * both of them still on the field. Nothing is added to either side's record,
   * because nothing about the war was settled — see `WorldEnd`.
   */
  outcome: MatchOutcome = 'running';

  /**
   * The apocalypse, or null for a world that is not ending.
   *
   * Written by `WorldEndDirector` on the page holding the war and overwritten
   * from the snapshot on a page watching one — the same arrangement the
   * crossing, the strike, the march and the muster use. One field, because
   * every view has to be on the same *frame* of a thirty-second set piece: two
   * pages a second apart on an eight-second countdown are showing different
   * digits over the same falling warhead.
   */
  worldEnd: WorldEndRun | null = null;

  constructor(
    readonly map: GameMap,
    readonly sprites: SpriteLibrary,
    readonly terrain: TerrainRenderer,
    /**
     * The match's seed, kept rather than only consumed.
     *
     * Anything a page has to reconstruct identically without being told —
     * ground wear, and now the wasteland's anomalies — needs a number every
     * page already agrees on. This is that number, and it is the reason none of
     * the apocalypse's decoration crosses the wire.
     */
    readonly seed: number,
  ) {
    // A World is a match, and a match numbers its own entities from one, so a
    // seed produces the same battle however many were played before it.
    resetEntityIds();
    resetOperationIds();
    resetSkybridgeIds();

    // What the audience is already watching, so the replay can show them the
    // half of the war they are not.
    this.replay.watchCamera(() => this.broadcastFocus);

    // Sized from the actual map, not the default constant.
    this.unitHash = new SpatialHash<Unit>(map.size, 8);
    this.structureHash = [
      new SpatialHash<Structure>(map.size, 8), new SpatialHash<Structure>(map.size, 8),
    ];
    this.presenceCols = Math.ceil(map.size / PRESENCE_CELL);
    this.presence = [
      new Uint8Array(this.presenceCols * this.presenceCols),
      new Uint8Array(this.presenceCols * this.presenceCols),
    ];
    this.rng = new RNG(seed ^ 0x5bf03635);
    this.conversion = new TerrainConversion(map, this.rng.fork(0x4e55), terrain);
    this.marks = new CapitalMarks(map, terrain);
    this.nav = new NavGrid(map);
    this.paths = new PathService(this.nav);
    this.camera = new CinematicCamera(this.rng.fork(7));
    this.camera.setMapSize(map.size);
    this.engagements = new EngagementTracker(map.size);
    this.influence = new InfluenceMap(map.size);
    this.director = new SpectatorDirector(this.camera, this.engagements, this.rng.fork(23));

    // Contribution events use simulation time so authoritative and replicated
    // pages agree on whether an activation is still fresh enough to present.
    this.buffs = new BuffSystem(() => this.elapsed);
    this.economy = new EconomySystem(this);
    this.production = new ProductionSystem(this);
    this.targeting = new TargetingSystem(this);
    this.combat = new CombatSystem(this);
    this.projectiles = new ProjectileSystem();
    this.effects = new ParticleSystem(sprites.effects, seed ^ 0x2545f491);

    const span = map.size * 2 * 1000 + 5000;
    this.entitySorter = new DepthSorter(Layer.Entity * 1_000_000 - 1000, Layer.Entity * 1_000_000 + span, 256);
    this.airSorter = new DepthSorter(Layer.Air * 1_000_000 - 1000, Layer.Air * 1_000_000 + span, 128);

    const a = map.spawns[0] ?? { gx: 8, gy: 8 };
    const b = map.spawns[1] ?? { gx: map.size - 9, gy: map.size - 9 };
    this.homes = [{ ...a }, { ...b }];
    this.rallies = [
      { gx: Math.round((a.gx * 3 + b.gx) / 4), gy: Math.round((a.gy * 3 + b.gy) / 4) },
      { gx: Math.round((b.gx * 3 + a.gx) / 4), gy: Math.round((b.gy * 3 + a.gy) / 4) },
    ];

    this.root.addChild(terrain.container);
    this.root.addChild(this.shadowLayer);
    this.root.addChild(this.entityLayer);
    this.root.addChild(this.airLayer);
    this.root.addChild(this.projectiles.container);
    this.root.addChild(this.effects.container);
    /*
     * Above the effects, and deliberately outside the depth sorter.
     *
     * A beam is light. It crosses whatever is between its two ends, and the
     * failure the brief names — "beam draws under terrain it should cross" —
     * comes from treating it as an object standing on the ground. Beams sort
     * against each other, by their own midpoints, inside this container.
     */
    this.root.addChild(this.beamView.container);
    this.root.addChild(this.skyLayer);

    // Tall scenery sorts alongside units so infantry can move behind treelines.
    for (const prop of terrain.props) {
      this.entityLayer.addChild(prop.view);
      this.sortables.push(prop);
    }
    /*
     * And let go of it when the apocalypse flattens it.
     *
     * The depth-sort list is the *second* place every tree lives. Nothing used
     * to remove scenery, so nothing kept the two lists in step — and the first
     * feature that did left this array holding destroyed sprites, which the
     * next frame's cull threw on. The page froze with the fireball on screen.
     *
     * Marked rather than spliced: removals arrive a few thousand at a time as
     * the wavefront crosses a forest, and splicing each one out of a ten
     * thousand entry array is quadratic in exactly the six seconds that are
     * already the tightest frame budget in the game. One compaction pass per
     * frame instead — see `compactSortables`.
     */
    terrain.onPropRemoved = (prop) => {
      prop.visible = false;
      this.retired.add(prop);
    };
  }

  /**
   * Drop retired scenery out of the depth-sort list, once a frame at most.
   *
   * The sorter already skips anything invisible, so a retired prop costs one
   * comparison until this runs. Compacting in one linear pass keeps the whole
   * flattening of a map linear rather than quadratic.
   */
  private compactSortables(): void {
    if (this.retired.size === 0) return;
    let write = 0;
    for (let read = 0; read < this.sortables.length; read++) {
      const item = this.sortables[read];
      if (this.retired.has(item)) continue;
      this.sortables[write++] = item;
    }
    this.sortables.length = write;
    this.retired.clear();
  }

  /** Scenery whose sprite has been destroyed and is waiting to be compacted out. */
  private readonly retired = new Set<Sortable>();

  // --- Queries ---------------------------------------------------------------

  unitsOf(team: TeamId): readonly Unit[] { return this.units[team]; }
  structuresOf(team: TeamId): readonly Structure[] { return this.structures[team]; }
  enemyTeam(team: TeamId): TeamId { return enemyOf(team); }
  techTier(team: TeamId): number { return this.tiers[team]; }
  rallyPoint(team: TeamId): { gx: number; gy: number } {
    const platform = this.commandPlatforms(team).find(
      (p) => p.platformState === 'station' && !p.isDisabled,
    );
    return platform ? { gx: platform.gx, gy: platform.gy } : this.rallies[team];
  }
  homePosition(team: TeamId): { gx: number; gy: number } { return this.homes[team]; }

  /**
   * Cover an operation's infantry as one tactical event.
   *
   * Armour keeps withdrawing with the formation but does not become magically
   * hidden. Counting the successful infantry deployments makes this testable
   * without asking the particle layer whether it looked smoky.
   */
  raiseTacticalSmoke(members: readonly Unit[]): number {
    let covered = 0;
    for (const unit of members) {
      if (unit.deployTacticalSmoke(this)) covered++;
    }
    if (covered > 0) this.tacticalRetreats++;
    return covered;
  }

  setRallyPoint(team: TeamId, gx: number, gy: number): void {
    this.rallies[team].gx = gx;
    this.rallies[team].gy = gy;
  }

  unitCount(team: TeamId): number { return this.units[team].length; }
  structureCount(team: TeamId): number { return this.structures[team].length; }

  countOf(team: TeamId, defId: string): number {
    let n = 0;
    for (const u of this.units[team]) if (u.def.id === defId) n++;
    for (const s of this.structures[team]) if (s.def.id === defId) n++;
    return n;
  }

  /**
   * Units of this type already paid for and waiting in a production queue.
   * Without this the agent only ever sees what has already spawned and keeps
   * re-ordering the same type while a dozen are still in the pipe.
   */
  queuedCount(team: TeamId, defId: string): number {
    let n = 0;
    for (const s of this.structures[team]) {
      for (const queued of s.queue) if (queued === defId) n++;
    }
    return n;
  }

  countKind(team: TeamId, kind: EntityKind): number {
    let n = 0;
    for (const u of this.units[team]) if (u.def.kind === kind) n++;
    return n;
  }

  /**
   * Structure owning an entity id. Linear, but only ever called while siting a
   * building, against a handful of ids.
   */
  structureById(id: number): Structure | null {
    const entity = this.byId.get(id);
    return entity?.isStructure ? entity as Structure : null;
  }

  /** Resolve either a mobile unit or structure for follow-cam/replay tools. */
  entityById(id: number): SimEntity | null {
    return this.byId.get(id) ?? null;
  }

  /**
   * Give an entity the id it has on the authoritative server.
   *
   * Ids are not decoration: a snapshot's target references, an operation's
   * membership and the next snapshot's rows all name entities by number, so a
   * replicated world has to use the server's numbering rather than its own. This
   * is the only place an id is ever written after construction, and it exists so
   * that `WorldReplica` does not have to reach into the index itself.
   */
  renameEntity(entity: SimEntity, id: number): void {
    this.byId.delete(entity.id);
    (entity as { id: number }).id = id;
    this.byId.set(id, entity);
  }

  /** Stable read-only iteration surface for render-state recording and picking. */
  allEntities(): readonly SimEntity[] {
    return [
      ...this.units[0], ...this.units[1],
      ...this.structures[0], ...this.structures[1],
    ];
  }

  /**
   * Nearest operational pad this team can rearm aircraft at, or null when it
   * holds none — in which case its air force has nowhere to reload and is spent
   * once the magazines run dry. Destroying an airfield is meant to matter.
   */
  nearestRearmPad(team: TeamId, gx: number, gy: number): Structure | null {
    let best: Structure | null = null;
    let bestD2 = Infinity;

    for (const s of this.structures[team]) {
      if (!s.alive || !s.isOperational) continue;
      if (!s.asBuilding()?.rearmsAircraft) continue;
      const d2 = dist2(gx, gy, s.centreX, s.centreY);
      if (d2 < bestD2) { bestD2 = d2; best = s; }
    }
    return best;
  }

  /**
   * May this team put a structure here?
   *
   * Two separate questions, and conflating them is what let barriers appear in
   * open country with nothing but riflemen standing near them:
   *
   *  · *Territory* — is this ground ours to build on? A base, a held capture
   *    point, or ground an operation is standing on.
   *  · *Labour* — is there anyone here to build it? Inside a base the buildings
   *    themselves are the construction crews. Anywhere else it takes an
   *    engineer, on the spot.
   *
   * Nothing gets raised in the field without a builder present, which also
   * means the other side can stop a wall going up by killing the engineer.
   */
  withinBuildRadius(team: TeamId, gx: number, gy: number): boolean {
    /*
     * Only what the data explicitly grants a build radius projects territory —
     * today the command centre, at twenty-two tiles.
     *
     * This defaulted to nine tiles for everything without one, which is every
     * structure in the game bar the headquarters: barracks, rigs, turrets, and
     * every individual wall segment. So one wall was a nine-tile construction
     * site licensing the next wall, which licensed the next — a barrier crawled
     * across open country under its own authority, arriving in places no
     * engineer had ever stood. A fortification is a thing you build, never a
     * thing you build *from*.
     */
    for (const s of this.structures[team]) {
      const radius = s.asBuilding()?.buildRadius;
      if (radius === undefined) continue;
      if (dist2(gx, gy, s.centreX, s.centreY) <= radius * radius) return true;
    }

    /*
     * An engineer standing on open ground is a construction site.
     *
     * Building was previously legal only inside the radius of something you
     * already owned, which meant a base could grow but never *move*: no forward
     * barracks beside a contested outpost, no turret line covering a crossing,
     * no second base opened behind the enemy. Walking an engineer somewhere is
     * now a real strategic act, and one the other side can answer by killing
     * the engineer.
     */
    /*
     * Everything from here on is ground we hold but have not built up, so it
     * takes a builder standing on it. Holding a capture point or a crossing is
     * the *right* to fortify; an engineer walking out there is what turns the
     * right into a wall.
     */
    if (!this.builderNear(team, gx, gy)) {
      return this.structures[team].length === 0;
    }

    // Holding a capture point earns the right to fortify it. Without this the
    // forward emplacements the agents now try to site are all rejected, and
    // outposts stay bare patches of ground that change hands unopposed.
    for (const outpost of this.outposts) {
      if (outpost.owner !== team) continue;
      if (dist2(gx, gy, outpost.centreX, outpost.centreY) <= OUTPOST_BUILD_RADIUS ** 2) return true;
    }

    /*
     * Ground a static operation is standing on counts as ours to build on.
     *
     * Without this a HOLD at a crossing could never be entrenched: the tile
     * belongs to nobody, there is no structure within a build radius, and the
     * engineer that walks out has no legal site when it arrives.
     */
    if (this.heldByOperation(team, gx, gy)) return true;

    // An engineer on open ground is a construction site in its own right: this
    // is how a side opens a forward position where it holds nothing yet.
    return true;
  }

  /** Is one of this team's engineers close enough to actually do the work? */
  private builderNear(team: TeamId, gx: number, gy: number): boolean {
    let present = false;
    this.unitHash.query(gx, gy, ENGINEER_BUILD_RADIUS, (unit) => {
      if (unit.team !== team || !unit.alive || unit.isAirborne) return;
      if (!BUILDER_IDS.has(unit.def.id)) return;
      present = true;
      return false;
    });
    return present;
  }

  /** Is a static operation of this team holding ground here, in strength? */
  private heldByOperation(team: TeamId, gx: number, gy: number): boolean {
    const holder = this.operationHolders[team];
    if (!holder) return false;
    for (const op of holder()) {
      if (!op.isStatic || op.members.size < 2) continue;
      if (dist2(gx, gy, op.gx, op.gy) <= OPERATION_BUILD_RADIUS ** 2) return true;
    }
    return false;
  }

  /**
   * Officer corps registers itself here so placement can see live operations
   * without World depending on the AI package.
   */
  registerOperationHolder(team: TeamId, holder: () => readonly OperationLike[]): void {
    this.operationHolders[team] = holder;
  }

  /** Centre of mass of a team's mobile forces, or null when it has none. */
  centreOfMass(team: TeamId): { gx: number; gy: number; count: number } | null {
    const list = this.units[team];
    if (list.length === 0) return null;
    let sx = 0, sy = 0;
    for (const u of list) { sx += u.gx; sy += u.gy; }
    return { gx: sx / list.length, gy: sy / list.length, count: list.length };
  }

  /** Combined centre of mass across both teams, for the camera's idle drift. */
  globalCentreOfMass(): { gx: number; gy: number; count: number } | null {
    let sx = 0, sy = 0, n = 0;
    for (const team of [0, 1] as TeamId[]) {
      for (const u of this.units[team]) { sx += u.gx; sy += u.gy; n++; }
    }
    if (n === 0) return null;
    return { gx: sx / n, gy: sy / n, count: n };
  }

  // --- Spawning --------------------------------------------------------------

  spawnUnit(def: EntityDef, team: TeamId, gx: number, gy: number): Unit | null {
    const sprites = this.sprites.spritesFor(def.id);
    let unit: Unit;

    /*
     * The marksman is the one place a def flag chooses a class.
     *
     * Its three departures from ordinary infantry — holding a perch, ranking
     * targets by worth rather than distance, aiming before it fires — are each
     * an override of a different method, so a subclass is the honest shape. The
     * alternative was `if (def.overwatch)` scattered through movement, targeting
     * and weapon code that has nothing else to do with it.
     */
    if (isInfantry(def) && def.overwatch === true) {
      unit = new MarksmanUnit(def, team, gx, gy, sprites);
    } else if (isInfantry(def) && def.id === 'fieldMedic') {
      /*
       * The gift medic, and only the gift medic.
       *
       * The tier-0 `medic` the AI builds keeps the old passive behaviour. This
       * one runs to casualties and takes them back off the ground, which is the
       * whole of the five-coin tier — and tying it to the def id rather than to
       * `healRate` is what keeps it a *gift* rather than a change to how every
       * army works. See `Medic`.
       */
      unit = new MedicUnit(def, team, gx, gy, sprites);
    } else if (isInfantry(def) && def.warCry === true) {
      // The HORDE's charging infantry. See `ShockTrooper`.
      unit = new ShockTrooper(def, team, gx, gy, sprites);
    } else if (isInfantry(def)) unit = new InfantryUnit(def, team, gx, gy, sprites);
    else if (isVehicle(def) && def.roadTitan === true) {
      unit = new RoadTitan(def, team, gx, gy, sprites);
    } else if (isVehicle(def) && def.colossus === true) {
      unit = new Colossus(def, team, gx, gy, sprites);
    } else if (isVehicle(def) && def.smokeLaunchers === true) {
      // The ARMOUR tier's tank, with its smoke launchers. See `GhostTank`.
      unit = new GhostTank(def, team, gx, gy, sprites);
    } else if (isVehicle(def)) unit = new VehicleUnit(def, team, gx, gy, sprites);
    else if (isAircraft(def) && def.capital === true) {
      // The second place a def flag chooses a class, and for the same reason
      // the marksman does. See `AircraftDef.capital`.
      unit = new Mothership(def, team, gx, gy, sprites);
    } else if (isAircraft(def) && def.saucer === true) {
      // Third and last def flag that chooses a class, for the same reason as
      // the other two: the saucer overrides movement, damage and its whole
      // update, and none of that belongs behind a flag check in `AircraftUnit`.
      unit = new Saucer(def, team, gx, gy, sprites);
    } else if (isAircraft(def) && def.commandPlatform === true) {
      unit = new CommandPlatform(def, team, gx, gy, sprites);
    } else if (isAircraft(def)) unit = new AircraftUnit(def, team, gx, gy, sprites);
    else return null;

    /*
     * A capital ship gets its rig here, not from the gift.
     *
     * Every path that can produce one comes through `spawnUnit` — the gift on an
     * authoritative page, and the *snapshot* on a replicating one. Building the
     * composite only in the gift path left `/live` and `/view` drawing an empty
     * container where the ship should be. See `Mothership.setDonor`.
     */
    if (unit instanceof Mothership) unit.fitOut(this.seed, this.stencils);
    if (unit instanceof CommandPlatform) unit.fitOut(this.seed, this.stencils);

    unit.groundElevation = this.map.elevationAt(gx | 0, gy | 0);
    this.units[team].push(unit);
    this.byId.set(unit.id, unit);

    // A launch is an event, not a unit arriving. Say so the moment it exists,
    // because by the time it is interesting it is already leaving the frame.
    if ('ascends' in def && def.ascends === true) {
      this.strikeIncoming(team, gx, gy, 'rocket');
    }

    if (unit.isAirborne) {
      this.airLayer.addChild(unit.view);
      this.airSortables.push(unit);
      const shadow = (unit as AircraftUnit).shadowSprite;
      if (shadow) this.shadowLayer.addChild(shadow);
    } else {
      this.entityLayer.addChild(unit.view);
      this.sortables.push(unit);
    }

    return unit;
  }

  /**
   * Should this death be a casualty instead?
   *
   * ## Every condition, and why each one is there
   *
   * - **Infantry only.** A tank does not bleed out; it burns.
   * - **A gift medic within reach.** The tier-0 medic the AI builds all match
   *   does not do this. The mechanic belongs to the five-coin gift, which is
   *   the whole reason the gift is worth sending — and it means the effect
   *   arrives and leaves with the men somebody paid for.
   * - **Not already down, and never twice.** A medic and a rifleman would
   *   otherwise be an immortal pair.
   * - **Not an execution.** A crush, a rod from orbit, the end of the world or
   *   a capital ship's lance kill outright. A man lying wounded under a falling
   *   hull is a joke, and the strike weapons are sold on being final.
   *
   * @returns true when the unit has been put on the ground alive, in which case
   *   the caller must *not* destroy it.
   */
  tryDownInsteadOfDying(victim: SimEntity, killer: SimEntity | null): boolean {
    if (victim.isStructure || victim.def.kind !== EntityKind.Infantry) return false;
    if (victim.isDowned || victim.wasRevived) return false;
    if (this.worldEnd !== null) return false;
    const from = killer?.def as {
      oneShot?: boolean; capital?: boolean; roadTitan?: boolean;
    } | undefined;
    if (from?.oneShot === true || from?.capital === true || from?.roadTitan === true) {
      return false;
    }

    let covered = false;
    this.unitHash.query(victim.centreX, victim.centreY, CASUALTY_REACH, (other) => {
      if (covered || other.team !== victim.team || !other.alive) return;
      if (other.def.id === 'fieldMedic' && !other.isDowned) covered = true;
    });
    if (!covered) return false;

    victim.downedFor = BLEED_OUT_SECONDS;
    victim.downedBy = killer;
    victim.state = UnitState.Idle;
    victim.target = null;
    this.paths.cancel(victim.id);
    // And nobody keeps pointing at him. Acquisition already skips casualties;
    // this is for everyone who locked on before he fell.
    this.forgetTarget(victim as Unit);
    this.announceMedic(victim.team, `${victim.def.name.toUpperCase()} DOWN`,
      `${BLEED_OUT_SECONDS.toFixed(0)}s`);
    this.effects.spawnCasualty(victim.centreX, victim.centreY,
      victim.z + victim.groundElevation);
    return true;
  }

  /**
   * Run every bleed-out clock, and finish the ones that reach zero.
   *
   * A separate pass rather than logic on the unit, because a downed man is
   * deliberately not running its own update — it is out of the fight, and the
   * cheapest way to guarantee that is for nothing about it to tick.
   */
  private updateCasualties(dt: number): void {
    for (const team of [0, 1] as TeamId[]) {
      for (const unit of this.units[team]) {
        if (!unit.alive || unit.downedFor <= 0) continue;
        unit.downedFor -= dt;
        if (unit.downedFor > 0) continue;
        /*
         * He bled out, and it is an ordinary death.
         *
         * Attributed to whoever actually shot him, twelve seconds ago. Nothing
         * downstream may be able to tell the difference — the kill feed, the
         * score, the hero record and the replay all see the death they would
         * have seen if the medic had never been there.
         */
        const killer = unit.downedBy;
        unit.downedFor = 0;
        unit.downedBy = null;
        this.announceMedic(unit.team, `LOST — ${unit.def.name.toUpperCase()}`, '');
        unit.bleedOut(this, killer);
      }
    }
  }

  /**
   * A man is back on his feet.
   *
   * Called by the medic that reached him. Restores a third of his health and
   * leaves him staggering for a beat, so a save is a save rather than a free
   * fresh unit — and marks him so he cannot be carried off twice.
   */
  reviveDowned(victim: SimEntity, medic: SimEntity): boolean {
    if (!victim.alive || victim.downedFor <= 0) return false;
    victim.downedFor = 0;
    victim.downedBy = null;
    victim.wasRevived = true;
    victim.hp = Math.max(1, Math.round(victim.maxHp * REVIVE_HP));
    victim.disabledFor = Math.max(victim.disabledFor, REVIVE_STAGGER);
    this.effects.spawnRevive(victim.centreX, victim.centreY,
      victim.z + victim.groundElevation);
    this.camera.reportImpact(victim.centreX, victim.centreY, 2);

    const donor = (medic as { giftDonor?: string }).giftDonor ?? '';
    const saved = (this.medicSaves.get(donor) ?? 0) + 1;
    this.medicSaves.set(donor, saved);
    this.announceMedic(victim.team,
      `SAVED — ${victim.def.name.toUpperCase()}`,
      `${saved} SAVED${donor ? ` · ${donor}` : ''}`);
    return true;
  }

  /** Men saved, by the viewer who paid for the medics that saved them. */
  readonly medicSaves = new Map<string, number>();

  /** Total saves this match, for the readout. */
  get savedCount(): number {
    let n = 0;
    for (const count of this.medicSaves.values()) n += count;
    return n;
  }

  /** Everyone currently on the ground, for the medics and the overlay. */
  casualties(team: TeamId): Unit[] {
    const out: Unit[] = [];
    for (const unit of this.units[team]) {
      if (unit.alive && unit.downedFor > 0) out.push(unit);
    }
    return out;
  }

  /**
   * Is somebody else already on their way to this man?
   *
   * The whole of the "three medics do not swarm one casualty" rule. Asked of
   * the world rather than kept as a flag on the patient, because the answer has
   * to survive a medic dying on the way — a claim stored on the wounded man
   * would outlive the medic that made it and leave him permanently ignored.
   */
  claimedByMedic(patient: SimEntity, asking: SimEntity): boolean {
    for (const unit of this.units[patient.team]) {
      if (unit === asking || !unit.alive) continue;
      if (unit instanceof MedicUnit && unit.claimed === patient) return true;
    }
    return false;
  }

  /** Every gift medic this side has, for the readout and the probe. */
  medicsOf(team: TeamId): MedicUnit[] {
    const out: MedicUnit[] = [];
    for (const unit of this.units[team]) {
      if (unit instanceof MedicUnit && unit.alive) out.push(unit);
    }
    return out;
  }

  /**
   * A barrage is starting, and everybody is about to lose two screens.
   *
   * @param count how many strike points its computer actually found. Reported
   *   rather than assumed: a board with only three concentrations left worth
   *   hitting gets three pulses and says so, which is more honest than firing a
   *   fourth into empty ground to make the number match the blurb.
   */
  announceBlackout(team: TeamId, donor: string, count: number): void {
    this.announceCapital(
      team, `${donor} — BLACKOUT`,
      `${count} EMP STRIKE${count === 1 ? '' : 'S'} · PERMANENT`,
    );
  }

  /**
   * One pulse going off: the flash, the ring, and the sparks over what it ruined.
   *
   * Drawn from here rather than from the director so a replicating page can
   * play it too — the page runs the same call off the wire and gets the same
   * picture. See `replicaBlackoutPulse`.
   */
  blackoutPulse(
    gx: number, gy: number, radius: number, team: TeamId, ruined: number,
  ): void {
    const ground = this.map.elevationAt(gx | 0, gy | 0);
    this.effects.spawnEmp(gx, gy, ground, radius);
    /*
     * Sparks around the rim rather than at the centre.
     *
     * The centre is where the flash already is. What the shape needs to say is
     * how far the damage reached, and a ring of crackle on the edge of the
     * footprint says it at any zoom — including the wide shot the barrage
     * forces the broadcast into.
     */
    const rim = Math.min(24, 8 + ruined);
    for (let i = 0; i < rim; i++) {
      const a = (i / rim) * Math.PI * 2;
      this.effects.spawnEmpSpark(
        gx + Math.cos(a) * radius * 0.9,
        gy + Math.sin(a) * radius * 0.45,
        ground + 0.4,
      );
    }
    this.camera.reportImpact(gx, gy, 6);
    this.strikeIncoming(team, gx, gy, 'gift');
  }

  /** Play a pulse that the authoritative world already resolved. See `Replica`. */
  replicaBlackoutPulse(gx: number, gy: number, team: TeamId, ruined: number): void {
    this.blackoutPulse(gx, gy, PULSE_RADIUS, team, ruined);
  }

  /** Machines and buildings this side has had permanently ruined. */
  friedCount(team: TeamId): number {
    let n = 0;
    for (const unit of this.units[team]) if (unit.alive && unit.isFried) n++;
    for (const s of this.structures[team]) if (s.alive && s.isFried) n++;
    return n;
  }

  /**
   * The golden tank's signature: everything it kills pays its side in gold.
   *
   * ## Why this, of everything a gold tank could do
   *
   * The tank was the one named hero in the game with no ability of its own —
   * deliberately stat-identical to a heavy tank, gilded, with a record. It is
   * the cheap cool one and it should stay cheap and cool, so the ability must
   * not make it a better tank. It makes it a *richer* one: a share of the build
   * cost of whatever it destroys goes into its side's treasury, which the side's
   * commander then spends on whatever it needs. No other unit in the game
   * touches the economy by killing, so this is a thing only the gold tank does,
   * and it is the thing a gold tank should obviously do.
   *
   * Visible where it happens — a fountain of coins over the wreck — and on the
   * tank's card as a running total, because a bounty nobody can see was never
   * paid as far as the broadcast is concerned.
   */
  private payMidas(victim: SimEntity, killer: SimEntity | null): void {
    if (!killer?.hero || killer.hero.kind !== HeroKind.GoldenTank) return;
    if (killer.team === victim.team) return;
    const bounty = Math.round(victim.def.cost * MIDAS_SHARE);
    if (bounty <= 0) return;
    this.economy.refund(killer.team, bounty);
    killer.hero.bounty += bounty;
    this.effects.spawnCoinBurst(
      victim.centreX, victim.centreY, victim.groundElevation + victim.z,
      Math.min(14, 4 + Math.round(bounty / 60)),
    );
  }

  /** Said to both sides, through the announcer the other gifts already use. */
  announceMedic(team: TeamId, head: string, body: string): void {
    this.announceCapital(team, head, body);
  }

  /** Every saucer this team has in the air. Capped; see `spawnSaucer`. */
  saucersOf(team: TeamId): Saucer[] {
    const out: Saucer[] = [];
    for (const unit of this.units[team]) {
      if (unit instanceof Saucer && unit.alive && unit.mode !== 'gone') out.push(unit);
    }
    return out;
  }

  /** Both sides' saucers, for the panel and the probe. */
  saucers(): Saucer[] {
    return [...this.saucersOf(0), ...this.saucersOf(1)];
  }

  /**
   * Put a saucer over the enemy, if this side has room for another.
   *
   * Two per team, and separate in every respect: separate holds, separate
   * counters, separate bets. A captive belongs to exactly one saucer and is
   * released or lost by that one alone.
   */
  spawnSaucer(team: TeamId, donor: string): Saucer | null {
    if (this.saucersOf(team).length >= MAX_SAUCERS) return null;
    const def = tryDefOf('saucer');
    if (!def || !isAircraft(def)) return null;

    // Over the enemy's half, which is where the people it wants are.
    const home = this.homePosition(team);
    const enemy = this.homePosition(this.enemyTeam(team));
    const gx = home.gx + (enemy.gx - home.gx) * 0.6;
    const gy = home.gy + (enemy.gy - home.gy) * 0.6;
    const saucer = this.spawnUnit(def, team, gx, gy);
    if (!(saucer instanceof Saucer)) return null;
    saucer.donor = donor;
    this.strikeIncoming(team, gx, gy, 'gift', home);
    return saucer;
  }

  /**
   * Say something the saucer did, to both sides.
   *
   * Routed through the capital announcer rather than a second banner system:
   * these are the same kind of statement — a bought thing doing something the
   * other side needs to react to — and two overlapping announcement stacks is
   * how a screen ends up with two banners saying different things at once.
   */
  announceSaucer(saucer: Saucer, head: string, body: string): void {
    this.announceCapital(saucer.team, head, body);
  }

  /**
   * A captive that will never come back, counted at last.
   *
   * This is the only place a captured unit becomes a casualty, and it runs when
   * the saucer clears the ceiling — not when it was taken. Until this call the
   * unit is alive in the hold and belongs to nobody's score, which is the whole
   * reason the shootdown is worth cheering for.
   *
   * It goes through the ordinary death path so the kill feed, the loss counters
   * and the hero record all see it exactly as they would any other death, with
   * the saucer named as the killer so the donor is credited.
   */
  countCaptiveLost(unit: Unit, saucer: Saucer): void {
    // Put it back on the books for exactly as long as it takes to die: the
    // death path reads `units[team]` and `byId`, and a unit that was never
    // there cannot be reaped afterwards.
    unit.hp = 1;
    unit.alive = true;
    this.units[unit.team].push(unit);
    this.byId.set(unit.id, unit);
    unit.takeDamage(9999, 3 /* DamageType.Energy */, this, saucer);
  }

  /**
   * The close-out, said once, whatever happened.
   *
   * Deliberately reports a failed bet in the same words as a successful one. A
   * saucer that took nine and lost all nine says so.
   */
  reportSaucer(saucer: Saucer): void {
    const r = saucer.report();
    const parts = [`${r.taken} TAKEN`];
    if (r.recovered > 0) parts.push(`${r.recovered} RECOVERED`);
    if (r.lost > 0) parts.push(`${r.lost} LOST`);
    if (r.kills > 0) parts.push(`${r.kills} KILLS BY LASER`);
    this.announceCapital(saucer.team,
      r.outcome === 'escaped' ? 'UFO ESCAPED' : 'UFO DESTROYED',
      parts.join(' · '));
  }

  /**
   * Take a unit off the battlefield without killing it.
   *
   * ## Why this is not a death
   *
   * Nothing in this game had a way to remove a living unit before. Everything
   * that leaves does so by dying, which means it reaches `notifyDestroyed`, the
   * kill feed, the loss counters, the replay tape and the hero record — the
   * whole apparatus for saying somebody is gone. A captured unit is *not* gone.
   * It is a bet: the saucer might be shot down, and then it walks away.
   *
   * So this unhooks the unit from everything that iterates the battlefield and
   * leaves the object entirely intact. It is still alive, still has its hp, its
   * team, its def and its name. It simply is not anywhere.
   *
   * ## What has to be unhooked, and why each one
   *
   *  · The team's unit list, which is what everything iterates.
   *  · `byId`, so a snapshot cannot resolve it and stream a ghost.
   *  · The depth sorter, or the sorter walks a view that is not being updated.
   *  · Any pathfinding request, which would otherwise complete into a unit that
   *    has no business moving.
   *  · Every other unit's `target` pointer. The spatial hash is rebuilt from
   *    the unit lists each tick so nobody can *acquire* it again — but anybody
   *    who had already locked on keeps a live reference and walks to where it
   *    used to be, forever. That one is not theoretical; it is the difference
   *    between a capture and a platoon standing in a field.
   *
   * @returns false when the unit cannot be suspended, which the caller must
   *   treat as the capture not happening rather than as a detail.
   */
  suspendUnit(unit: Unit): boolean {
    if (!unit.alive) return false;
    const list = this.units[unit.team];
    const at = list.indexOf(unit);
    if (at < 0) return false;

    list[at] = list[list.length - 1];
    list.pop();
    this.byId.delete(unit.id);
    this.paths.cancel(unit.id);
    this.removeSortable(unit);
    /*
     * Hidden, not unparented. The distinction is not cosmetic.
     *
     * `DepthSorter.sort` rewrites `container.children` in place from the
     * sortable list — it never calls `addChild` or `removeChild`. So these
     * layers are not pixi-managed containers, and calling pixi's own child
     * methods on them corrupts its render-group bookkeeping for the whole
     * layer: measured as forty-four units suddenly holding no render group and
     * every subsequent frame throwing inside `updateTransformAndChildren`.
     *
     * Taking the unit out of `sortables` is all that is needed, and it is
     * exactly what already happens to a unit the camera culls — the sorter
     * simply stops writing it into the array. See `DepthSorter`.
     */
    unit.view.visible = false;
    const shadow = (unit as { shadowSprite?: { visible: boolean } }).shadowSprite;
    if (shadow) shadow.visible = false;
    this.forgetTarget(unit);
    return true;
  }

  /**
   * Put a suspended unit back on the battlefield.
   *
   * The mirror of `suspendUnit`, and deliberately not a spawn: a spawn would
   * mint a new id and a new object, and the whole point of holding captives is
   * that the men who come out are the men who went in.
   *
   * @param hpFraction health to restore at. The brief's fifty per cent: a
   *   total reversal makes the shootdown free, and a quarter makes recovering
   *   them feel like being handed a casualty list.
   * @param dazed seconds it cannot act. Reuses `disabledFor`, which is the same
   *   field an EMP sets, because "stunned and standing there" already exists
   *   and a second implementation of it would drift from the first.
   */
  restoreUnit(unit: Unit, gx: number, gy: number, hpFraction: number, dazed: number): boolean {
    if (this.byId.has(unit.id)) return false;
    const clear = this.clearGroundNear(gx, gy, unit);
    unit.gx = clear.gx;
    unit.gy = clear.gy;
    unit.z = 0;
    unit.groundElevation = this.map.elevationAt(clear.gx | 0, clear.gy | 0);
    unit.hp = Math.max(1, Math.round(unit.maxHp * hpFraction));
    unit.alive = true;
    unit.state = UnitState.Idle;
    unit.target = null;
    unit.disabledFor = Math.max(unit.disabledFor, dazed);
    unit.view.visible = true;

    this.units[unit.team].push(unit);
    this.byId.set(unit.id, unit);
    // Back into the sort, and nothing else: the view never left its layer.
    // See the note in `suspendUnit` for why that matters.
    if (unit.isAirborne) {
      this.airSortables.push(unit);
      const shadow = (unit as AircraftUnit).shadowSprite;
      if (shadow) shadow.visible = true;
    } else {
      this.sortables.push(unit);
    }
    unit.syncView();
    return true;
  }

  /**
   * A tile near here with nobody standing on it.
   *
   * Twelve men falling out of a wrecked saucer land in the same place, and a
   * dozen units stacked on one tile is the single most obviously broken thing
   * this feature could produce. Spirals outward from the drop point and gives
   * up on the last ring rather than searching forever — landing two men close
   * together is survivable; hanging the frame is not.
   */
  clearGroundNear(gx: number, gy: number, mover: Unit): { gx: number; gy: number } {
    const size = this.map.size;
    const inside = (x: number, y: number): boolean =>
      x >= 1 && y >= 1 && x < size - 1 && y < size - 1;
    /*
     * Checked against the live unit lists, not against the spatial hash.
     *
     * The hash is rebuilt once per tick, so twelve men released from one wreck
     * inside a single call all see an empty hash and all pick the same tile.
     * Measured exactly that way: six men, one tile. The lists are updated by
     * `restoreUnit` as each man lands, so reading them is the only version of
     * this question that is true *during* a batch.
     */
    const free = (x: number, y: number): boolean => {
      if (!inside(x, y)) return false;
      if (!this.nav.passable(x | 0, y | 0, mover.moveClass)) return false;
      for (const team of [0, 1] as TeamId[]) {
        for (const other of this.units[team]) {
          if (other === mover || !other.alive || other.isAirborne) continue;
          if (Math.abs(other.gx - x) < 0.8 && Math.abs(other.gy - y) < 0.8) return false;
        }
      }
      return true;
    };

    if (free(gx, gy)) return { gx, gy };
    for (let ring = 1; ring <= 5; ring++) {
      for (let step = 0; step < 8; step++) {
        const angle = (step / 8) * Math.PI * 2 + ring;
        const x = gx + Math.cos(angle) * ring;
        const y = gy + Math.sin(angle) * ring;
        if (free(x, y)) return { gx: x, gy: y };
      }
    }
    return {
      gx: Math.max(1, Math.min(size - 2, gx)),
      gy: Math.max(1, Math.min(size - 2, gy)),
    };
  }

  /** Drop every reference to a unit that is about to stop being anywhere. */
  private forgetTarget(gone: Unit): void {
    for (const team of [0, 1] as TeamId[]) {
      for (const unit of this.units[team]) {
        if (unit.target === gone) unit.target = null;
      }
      for (const structure of this.structures[team]) {
        if (structure.target === gone) structure.target = null;
      }
    }
  }

  /**
   * Apply the art belonging to persistent hero metadata without touching its def.
   *
   * Both the authoritative gift path and a snapshot replica call this seam. The
   * exact same Heavy Tank continues to own movement, armour and weapon numbers;
   * only its pre-baked texture family is exchanged.
   */
  applyHeroPresentation(entity: SimEntity, arriving = false): void {
    if (!(entity instanceof Unit)) return;
    if (entity.hero?.kind === HeroKind.GoldenTank) {
      if (!entity.hasHeroSpriteVariants) {
        entity.installHeroSpriteVariants(
          this.sprites.heroSpritesFor(GOLDEN_TANK_HERO_SPRITES),
        );
      }
      if (arriving && entity instanceof VehicleUnit) entity.playHeroSalute();
      return;
    }
    /*
     * The titan wears its owner's name rather than a different paint job.
     *
     * The golden tank's identity is a finish; this tier's identity is the name
     * itself, so what gets installed is a stencil on the chest instead of a
     * whole sprite family. Both are presentation and neither touches a stat.
     */
    if (entity.hero?.kind === HeroKind.Titan || entity.hero?.kind === HeroKind.Colossus) {
      entity.wearStencil(this.stencils);
      return;
    }
    if (entity.hasHeroSpriteVariants) entity.clearHeroSpriteVariants();
  }

  /**
   * @param progress 0 starts a construction site; 1 places it complete.
   * @returns null when the site is illegal.
   *
   * The "never on water" rule is enforced here rather than only in
   * ProductionSystem, so no caller — seeding, a debug helper, or future code —
   * can put a structure on water or mountain by going around the AI's path.
   * Every tile of the footprint must qualify, including its edges.
   */
  spawnStructure(
    def: BuildingDef | DefenseDef, team: TeamId, gx: number, gy: number, progress = 1,
  ): Structure | null {
    if (!this.map.footprintOnBuildableTerrain(gx, gy, def.fw, def.fh)) {
      console.warn(
        `[world] refused ${def.id} at ${gx},${gy}: footprint covers unbuildable terrain`,
      );
      return null;
    }

    const sprites = this.sprites.spritesFor(def.id);
    const structure = new Structure(def, team, gx, gy, sprites);
    structure.buildProgress = progress;
    structure.groundElevation = this.map.elevationAt(gx, gy);
    if (progress < 1) structure.hp = structure.maxHp * 0.25;

    this.structures[team].push(structure);
    this.byId.set(structure.id, structure);
    this.entityLayer.addChild(structure.view);
    this.sortables.push(structure);

    const passable = isBuilding(def) ? def.passable === true : false;
    if (!isDefense(def) || def.blocks) {
      this.nav.occupy(gx, gy, def.fw, def.fh, structure.id, passable, team);
      // A footprint that blocks movement has changed the shape of the map.
      if (!passable) this.regionsDirty = true;
    }

    this.refreshTier(team);
    return structure;
  }

  /** Called by entities when their hp reaches zero. */
  notifyDestroyed(entity: SimEntity, killer: SimEntity | null): void {
    // Any beam holding this unit lets go now, not on the next tick. See
    // `BeamSystem.releaseTarget` for the one-frame window this closes.
    this.beams.releaseTarget(entity.id);
    this.heroes.recordDestruction(entity, killer, this.elapsed);
    this.payMidas(entity, killer);
    this.creditCapital(entity, killer);
    this.killFeed.push({
      victim: heroDisplayName(entity),
      victimTeam: entity.team,
      killer: killer ? heroDisplayName(killer) : null,
      killerTeam: killer?.team ?? null,
      at: this.elapsed,
    });
    if (this.killFeed.length > 40) this.killFeed.shift();

    this.recordLoss(entity, killer);

    const radius = entity.isStructure ? Math.max(2.5, (entity as Structure).fw * 1.2) : 1.1;
    /*
     * A death may substitute its own presentation — but only after the kill has
     * already been registered above.
     *
     * The feed, the hero counters and the loss record are all done by the time
     * anything is drawn, which is the rule that keeps this a *visual* override
     * rather than a mechanic. If the substitution declines — over the beam cap,
     * wrong victim, wrong killer — the ordinary explosion runs, so nothing ever
     * dies with no animation at all.
     */
    if (!(entity instanceof Colossus) && !(entity instanceof RoadTitan)) {
      this.effects.spawnExplosion(entity.centreX, entity.centreY, entity.z, radius);
    }
    /*
     * A Colossus records where it fell before its hero record is reaped. Its
     * subclass owns the purpose-authored reactor collapse; the matching statue
     * stays hidden until that death presentation has finished.
     */
    if (entity.hero?.kind === HeroKind.Colossus) this.setMonument(entity);
    this.camera.reportImpact(entity.centreX, entity.centreY, entity.isStructure ? 10 : 3);
    this.engagements.report(entity.centreX, entity.centreY, entity.isStructure ? 4 : 1.5);

    if (entity.isStructure) {
      const s = entity as Structure;
      this.nav.release(s.gx, s.gy, s.fw, s.fh);
      // A breach in a wall reopens a route, exactly as raising it closed one.
      this.regionsDirty = true;
      this.scorchGround(s.centreX, s.centreY, Math.max(1.5, s.fw));
      this.refreshTier(s.team);
    } else {
      this.scorchGround(entity.centreX, entity.centreY, 0.9);
    }
  }

  /**
   * Set a monument where a purpose-built Colossus fell.
   *
   * ## Why the delay is the shape it is
   *
   * The machine collapses, vents, and only then sets. A statue that appeared at
   * the moment of death would overlap the collapse and read as a replacement
   * rather than as the battlefield keeping what fell there.
   *
   * ## Why only `Colossus`
   *
   * A Road Titan is `HeroKind.Titan` and its wreck clears. The 7,000-coin
   * machine has its own chassis, crown weapons and collapse sheet, and is the
   * only one allowed to set this kneeling statue. An ordinary AI-built walker
   * has no hero at all and is never eligible.
   *
   * @returns the monument, or null when this death does not earn one.
   */
  setMonument(entity: SimEntity): MonumentRecord | null {
    const hero = entity.hero;
    if (!hero || hero.kind !== HeroKind.Colossus) return null;

    /*
     * Everything the plate will say, read now.
     *
     * The entity is about to be reaped and its hero record with it, so the
     * inscription is captured at the moment of death and the *statue* is what
     * arrives late. Reading these values four seconds from now would mean
     * reading them off a corpse that no longer exists.
     */
    const facing = entity.facing;
    const team = entity.team;
    const stoodFor = Math.max(0, this.elapsed - hero.spawnedAt);
    const kills = hero.kills;
    const donor = hero.donor;
    const serial = hero.serial;
    const fellAt = this.elapsed;

    /*
     * Nudged off any monument already standing there.
     *
     * Two titans that fell in the same place must read as two silhouettes, and
     * this moves a *statue* rather than anything the simulation can touch — the
     * inscription still records the machine, and the machine still died where
     * it died.
     */
    const clear = this.monuments.clearGround(entity.centreX, entity.centreY);

    return this.monuments.set({
      kind: 'titan',
      team,
      gx: clear.gx,
      gy: clear.gy,
      facing,
      donor,
      serial,
      // Recorded, never estimated. A titan that fell during boot-up with
      // nothing to its name gets a plate that says exactly that.
      stoodFor,
      kills,
      fellAt,
    }, (record) => this.buildMonumentView(record));
  }

  /**
   * What an orbital munition actually killed, read after it detonated.
   *
   * Attributed by killer id from the battle log rather than counted by a radius
   * query before the shot. The difference is the whole honesty of the readout:
   * a pre-impact count reports everyone who was standing in the circle,
   * including the ones who walked out of it before the rod arrived.
   */
  resolveStrike(munitionId: number): {
    kills: number; vehicles: number; heldAt: number | null;
  } {
    let kills = 0;
    let vehicles = 0;
    for (const event of this.battleLog.recent(120)) {
      if (event.kind !== 'destroyed' || event.killerId !== munitionId) continue;
      if (event.structure) continue;
      kills++;
      if (tryDefOf(event.defId)?.kind === EntityKind.Vehicle) vehicles++;
    }
    /*
     * And whether the floor held a headquarters up.
     *
     * The beat this tier is actually built on: the strike landed, the base is a
     * wreck, and it is still standing. Reported as an outcome rather than
     * hidden — see `ClampLog`.
     */
    const clamp = this.clamps.latest(this.elapsed);
    return {
      kills,
      vehicles,
      heldAt: clamp ? clamp.remainingFraction : null,
    };
  }

  /**
   * Bring a capital ship in for a side.
   *
   * ## It used to be one per side, and that was the wrong call
   *
   * The argument for a cap of one was that two ships a side means four in the
   * sky, four sets of weapon cycles to offset, and a broadcast where the war
   * underneath is no longer the subject. Two of those three are real problems
   * with real fixes — the cycles are phased from the arrival index and the
   * berths are spread apart, both below — and the third was a guess. What the
   * cap actually did was tell the *second* person to spend ten thousand coins
   * that their gift would be shown to somebody else's match. A tier that refuses
   * money is worse than a busy sky.
   *
   * ## Why there is still a cap
   *
   * {@link MAX_CAPITAL_FLEET} a side, and it is a frame-budget number rather
   * than a design one: each ship carries a wing of up to ten fighters, a set of
   * effect sprites and its own beam, so six of them is around eighty extra
   * aircraft. It is set well above anything a real stream will reach, and a gift
   * over the line is credited on screen and carried to the next match exactly as
   * a second apocalypse is — never swallowed.
   *
   * @returns the ship, or null when this side is already at the cap.
   */
  spawnCapitalShip(team: TeamId, donor: string): Mothership | null {
    const flying = this.capitalShipsOf(team);
    if (flying.length >= MAX_CAPITAL_FLEET) return null;
    const def = tryDefOf('mothership');
    if (!def || !isAircraft(def)) return null;

    /*
     * Stationed over the donor's own half, back from the fighting.
     *
     * A third of the way from their headquarters toward the middle: far enough
     * forward to be part of the battle, far enough back that the contested
     * ground is never underneath it. It creeps toward the line from here — see
     * `Mothership.holdStation` — and stops well short.
     */
    /*
     * The same point HOLD keeps it at, and that is not a coincidence.
     *
     * It used to arrive a third of the way toward the *centre of the map* while
     * `CapitalOps` held it a third of the way toward the *enemy's headquarters*,
     * which are different places on any map whose spawns are not diagonally
     * opposite. The ship spent its first twenty seconds sliding eighteen tiles
     * sideways to reconcile the two, which read as it drifting off station
     * immediately after arriving.
     */
    const home = this.homePosition(team);
    const enemy = this.homePosition(this.enemyTeam(team));
    /*
     * Each one gets its own berth, abreast of the others.
     *
     * Offsets alternate either side of the line to the enemy — 0, +1, -1, +2 —
     * so a fleet forms a line abreast rather than a stack, and so the *first*
     * ship of a match always arrives on the centre line whether or not more
     * follow. Perpendicular in grid space, which is close enough to
     * perpendicular on screen for ships this far apart.
     */
    const berth = this.berthOffset(flying.length);
    const ax = enemy.gx - home.gx;
    const ay = enemy.gy - home.gy;
    const span = Math.hypot(ax, ay) || 1;
    const gx = home.gx + (ax / span) * span * 0.3 + (-ay / span) * berth;
    const gy = home.gy + (ay / span) * span * 0.3 + (ax / span) * berth;

    const ship = this.spawnUnit(def, team, gx, gy);
    if (!(ship instanceof Mothership)) return null;
    ship.setDonor(donor, this.stencils);
    ship.ops.takeBerth(flying.length, berth);
    // Worth the camera's attention, and worth both sides knowing about.
    this.strikeIncoming(team, gx, gy, 'orbital');
    this.engagements.report(gx, gy, 6);
    return ship;
  }

  /**
   * A kill made by a capital ship, or by anything it sent.
   *
   * The panel says `61 KILLS` under somebody's name, and that number has to
   * include what the ship's wing and its landed troopers did — a donor whose
   * fighters cleared a ridge is owed the credit for it. Resolved through the
   * patron id rather than a reference so a wing outliving its ship, or a page
   * that never saw the ship spawn, both behave.
   */
  private creditCapital(victim: SimEntity, killer: SimEntity | null): void {
    if (!killer) return;
    let ship: SimEntity | null = null;
    if (killer instanceof Mothership) ship = killer;
    else {
      const patron = (killer as { capitalPatron?: number }).capitalPatron ?? 0;
      if (patron !== 0) ship = this.entityById(patron);
    }
    if (!(ship instanceof Mothership)) return;
    /*
     * A ship's own dead go in their own column.
     *
     * Adding them to `kills` would flatter the number on the panel and hide the
     * cost; dropping them on the floor would pretend the cost does not exist.
     * Structures are never counted here because a ship never fires on its own
     * side's buildings — see `CapitalOps.cutAndKill`.
     */
    if (victim.team === ship.team) ship.friendlyLosses++;
    else ship.kills++;
  }

  /**
   * How far off the centre line the nth ship of a side sits.
   *
   * 0, +9, -9, +18, -18 — the first one always takes the middle, so a match with
   * a single ship in it looks exactly as it did before the cap was lifted.
   */
  private berthOffset(index: number): number {
    const rank = Math.ceil(index / 2);
    return (index % 2 === 1 ? 1 : -1) * rank * CAPITAL_BERTH_SPACING;
  }

  /** This side's leading capital ship — the first that arrived and still flies. */
  capitalShip(team: TeamId): Mothership | null {
    return this.capitalShipsOf(team)[0] ?? null;
  }

  /** Everything this side has in the sky, in arrival order. */
  capitalShipsOf(team: TeamId): Mothership[] {
    const out: Mothership[] = [];
    for (const unit of this.units[team]) {
      if (unit.alive && unit instanceof Mothership) out.push(unit);
    }
    return out;
  }

  /** Every capital ship on the board, either side. For the status panels. */
  capitalShips(): Mothership[] {
    return [...this.capitalShipsOf(0), ...this.capitalShipsOf(1)];
  }

  /** Every living SKYBRIDGE platform, optionally for one side. */
  commandPlatforms(team?: TeamId): CommandPlatform[] {
    const out: CommandPlatform[] = [];
    for (const side of [0, 1] as TeamId[]) {
      if (team !== undefined && side !== team) continue;
      for (const unit of this.units[side]) {
        if (unit.alive && unit instanceof CommandPlatform) out.push(unit);
      }
    }
    return out;
  }

  /** Lower the real command platform into the operation's selected forward ground. */
  spawnCommandPlatform(
    team: TeamId, donor: string, gx: number, gy: number, runId: number,
  ): CommandPlatform | null {
    const def = tryDefOf('skybridgePlatform');
    if (!def || !isAircraft(def)) return null;
    const platform = this.spawnUnit(def, team, gx, gy);
    if (!(platform instanceof CommandPlatform)) return null;
    platform.skybridgeRunId = runId;
    platform.setDonor(donor);
    platform.giftedUntil = this.elapsed + 24;
    platform.boughtBy = donor;
    this.strikeIncoming(team, gx, gy, 'gift');
    return platform;
  }

  /** One support pulse. Returns real health restored for the truthful readout. */
  repairFromPlatform(
    platform: CommandPlatform, radius: number, perSecond: number,
  ): number {
    let repaired = 0;
    for (const entity of [
      ...this.unitsOf(platform.team), ...this.structuresOf(platform.team),
    ]) {
      if (!entity.alive || entity === platform || entity.hp >= entity.maxHp) continue;
      if (dist2(entity.centreX, entity.centreY, platform.gx, platform.gy) > radius * radius) continue;
      const before = entity.hp;
      entity.heal(perSecond);
      repaired += entity.hp - before;
    }
    return repaired;
  }

  /** Four infantry slide down the tethers and immediately join the ground war. */
  dropFromPlatform(platform: CommandPlatform, count: number): number {
    const def = tryDefOf('rifleman');
    if (!def) return 0;
    const enemy = this.homePosition(this.enemyTeam(platform.team));
    let dropped = 0;
    for (let i = 0; i < count; i++) {
      const angle = (i / count) * Math.PI * 2 + platform.id;
      const wantX = platform.gx + Math.cos(angle) * 2.2;
      const wantY = platform.gy + Math.sin(angle) * 2.2;
      const spot = this.nav.nearestPassable(
        Math.round(wantX), Math.round(wantY), MoveClass.Ground, 5,
      );
      if (!spot) continue;
      const unit = this.spawnUnit(def, platform.team, spot.x + 0.5, spot.y + 0.5);
      if (!unit) continue;
      unit.giftedUntil = this.elapsed + 14;
      unit.boughtBy = platform.donor;
      unit.orderMove(enemy.gx, enemy.gy, this, 2);
      dropped++;
    }
    return dropped;
  }

  /** Turn the dead platform into scripted wreckage immediately. */
  downSkybridgePlatform(platform: CommandPlatform): void {
    if (this.skybridgeCrashes.some((c) => c.runId === platform.skybridgeRunId)) return;
    this.skybridgeCrashes.push({
      runId: platform.skybridgeRunId, team: platform.team, donor: platform.donor,
      gx: platform.gx, gy: platform.gy, z: Math.max(4, platform.z),
      vx: Math.cos(platform.facing) * 1.3,
      vy: Math.sin(platform.facing) * 1.3,
      vz: 0, fell: 0, facing: platform.facing,
    });
  }

  /** Every living ground Colossus, either side. */
  colossi(): Colossus[] {
    const out: Colossus[] = [];
    for (const team of [0, 1] as TeamId[]) {
      for (const unit of this.units[team]) {
        if (unit.alive && unit instanceof Colossus) out.push(unit);
      }
    }
    return out;
  }

  private pushColossusEvent(
    id: number, kind: number, a: number, b: number, c: number,
  ): void {
    this.colossusEvents.push({ at: this.elapsed, id, kind, a, b, c });
    if (this.colossusEvents.length > MAX_COLOSSUS_EVENTS) this.colossusEvents.shift();
  }

  /**
   * Cut a narrow line through the enemy and leave the line in the ground.
   *
   * This is one recorded shot with every body in the band attached to it, so a
   * replay can frame the complete sweep instead of reporting several unrelated
   * mystery deaths. Distance chooses hit order only; every entity inside the
   * hard one-tile band is genuinely struck.
   */
  fireColossusLance(
    colossus: Colossus, aimX: number, aimY: number, authoritative: boolean,
  ): { damage: number; victims: number; trench: number } {
    const ax = colossus.centreX;
    const ay = colossus.centreY;
    const az = colossus.groundElevation + 1.05;
    const bz = this.map.elevationAt(aimX | 0, aimY | 0) + 0.22;
    const accent = TEAMS[colossus.team].accent;
    this.effects.spawnColossusLance(ax, ay, az, aimX, aimY, bz, accent);
    const trench = this.marks.carve(ax, ay, aimX, aimY, 0);
    this.camera.reportImpact(aimX, aimY, 8);
    this.engagements.report(aimX, aimY, 3.5);
    if (!authoritative) return { damage: 0, victims: 0, trench };

    const candidates: { entity: SimEntity; along: number }[] = [];
    const consider = (entity: SimEntity): void => {
      if (!entity.alive || entity.team === colossus.team || entity === colossus) return;
      const measure = segmentMeasure(entity.centreX, entity.centreY, ax, ay, aimX, aimY);
      if (measure.distance > 1.05 + entity.hitRadius * 0.35) return;
      candidates.push({ entity, along: measure.along });
    };
    for (const unit of this.units[this.enemyTeam(colossus.team)]) consider(unit);
    for (const structure of this.structures[this.enemyTeam(colossus.team)]) consider(structure);
    candidates.sort((a, b) => a.along - b.along || a.entity.id - b.entity.id);

    const shot = this.shots.instant(
      colossus, 'TRIUNE LANCE', 'beam', 1.05,
      ax, ay, az, aimX, aimY, bz,
    );
    this.shots.begin(shot);
    let damage = 0;
    for (const { entity } of candidates) {
      const amount = entity.isStructure ? 150 : 235;
      damage += entity.takeDamage(amount, 4 /* DamageType.Energy */, this, colossus);
    }
    this.shots.end();
    this.pushColossusEvent(colossus.id, COLOSSUS_EVENT.lance, aimX, aimY, colossus.team);
    return { damage, victims: candidates.length, trench };
  }

  /**
   * A radial ground release: real damage, real displacement, no fake visual
   * targets. Buildings are intentionally outside it; this is crowd control.
   */
  fireColossusStomp(
    colossus: Colossus, authoritative: boolean,
  ): { damage: number; victims: number } {
    const gx = colossus.centreX;
    const gy = colossus.centreY;
    const z = colossus.groundElevation;
    this.effects.spawnColossusStomp(gx, gy, z, TEAMS[colossus.team].accent);
    this.camera.reportImpact(gx, gy, 10);
    this.engagements.report(gx, gy, 3);
    if (!authoritative) return { damage: 0, victims: 0 };

    const victims: Unit[] = [];
    this.unitHash.query(gx, gy, COLOSSUS_STOMP_RADIUS, (unit) => {
      if (unit.alive && unit.team !== colossus.team && !unit.isAirborne) victims.push(unit);
    });
    const shot = this.shots.instant(
      colossus, 'SEISMIC CROWN', 'explosion', COLOSSUS_STOMP_RADIUS,
      gx, gy, z + 0.2, gx, gy, z + 0.2,
    );
    this.shots.begin(shot);
    let damage = 0;
    for (const unit of victims) {
      const dx = unit.gx - gx;
      const dy = unit.gy - gy;
      const d = Math.hypot(dx, dy) || 0.01;
      const falloff = Math.max(0.35, 1 - d / COLOSSUS_STOMP_RADIUS);
      damage += unit.takeDamage(170 * falloff, 1 /* DamageType.Explosive */, this, colossus);
      if (!unit.alive) continue;
      const push = 1.2 + falloff * 1.3;
      const nx = unit.gx + dx / d * push;
      const ny = unit.gy + dy / d * push;
      if (this.nav.passable(nx | 0, ny | 0, unit.moveClass)) {
        unit.gx = nx;
        unit.gy = ny;
        unit.stop();
      }
    }
    this.shots.end();
    this.scorchGround(gx, gy, 1.4);
    this.pushColossusEvent(colossus.id, COLOSSUS_EVENT.stomp, gx, gy, colossus.team);
    return { damage, victims: victims.length };
  }

  /** Start the visible Aegis pulse. The reduction itself lives on the unit. */
  raiseColossusAegis(colossus: Colossus, authoritative: boolean): void {
    this.effects.spawnColossusAegis(
      colossus.centreX, colossus.centreY, colossus.groundElevation,
      TEAMS[colossus.team].accent,
    );
    if (authoritative) {
      this.pushColossusEvent(
        colossus.id, COLOSSUS_EVENT.aegis,
        colossus.centreX, colossus.centreY, colossus.team,
      );
    }
  }

  /** Draw one streamed release without resolving its simulation a second time. */
  applyColossusEvent(id: number, kind: number, a: number, b: number, _c: number): void {
    const colossus = this.entityById(id);
    if (!(colossus instanceof Colossus)) return;
    if (kind === COLOSSUS_EVENT.lance) {
      this.fireColossusLance(colossus, a, b, false);
    } else if (kind === COLOSSUS_EVENT.stomp) {
      this.fireColossusStomp(colossus, false);
    } else if (kind === COLOSSUS_EVENT.aegis) {
      this.raiseColossusAegis(colossus, false);
    }
  }

  // --- What a Road Titan does on contact ------------------------------------

  /** Every living 1,000-coin rammer, either side. */
  roadTitans(): RoadTitan[] {
    const out: RoadTitan[] = [];
    for (const team of [0, 1] as TeamId[]) {
      for (const unit of this.units[team]) {
        if (unit.alive && unit instanceof RoadTitan) out.push(unit);
      }
    }
    return out;
  }

  private pushRoadTitanEvent(
    id: number, kind: number, a: number, b: number, c: number,
  ): void {
    this.roadTitanEvents.push({ at: this.elapsed, id, kind, a, b, c });
    if (this.roadTitanEvents.length > MAX_ROAD_TITAN_EVENTS) {
      this.roadTitanEvents.shift();
    }
  }

  /** The half-second exhaust cough before the car commits. */
  noteRoadTitanRev(titan: RoadTitan): void {
    const accent = TEAMS[titan.team].accent;
    this.effects.spawnRoadTitanRev(
      titan.gx, titan.gy, titan.groundElevation, titan.facing, accent,
    );
    this.pushRoadTitanEvent(
      titan.id, ROAD_TITAN_EVENT.rev, titan.gx, titan.gy, titan.team,
    );
  }

  /** The nitro crack at the start of a boost, counted as a real action. */
  noteRoadTitanBoost(titan: RoadTitan): void {
    titan.recordBoost();
    const accent = TEAMS[titan.team].accent;
    this.effects.spawnRoadTitanBoost(
      titan.gx, titan.gy, titan.groundElevation, titan.facing, accent,
    );
    this.camera.reportImpact(titan.gx, titan.gy, 3.5);
    this.pushRoadTitanEvent(
      titan.id, ROAD_TITAN_EVENT.boost, titan.gx, titan.gy, titan.team,
    );
  }

  /** Contact happened; the ordinary unit row owns the arc from here. */
  noteRoadTitanLaunch(source: SimEntity, victim: Unit): void {
    if (!(source instanceof RoadTitan)) return;
    source.recordLaunch();
    const accent = TEAMS[source.team].accent;
    this.effects.spawnRoadTitanLaunch(
      victim.centreX, victim.centreY, victim.groundElevation, accent,
    );
    this.camera.reportImpact(victim.centreX, victim.centreY, 4.5);
    this.engagements.report(victim.centreX, victim.centreY, 2);
    this.pushRoadTitanEvent(
      source.id, ROAD_TITAN_EVENT.launch,
      victim.centreX, victim.centreY, source.team,
    );
  }

  /** Gravity's end of the same attack: visual, attribution and permanent mark. */
  noteRoadTitanLanding(source: SimEntity, victim: Unit): void {
    if (!(source instanceof RoadTitan)) return;
    source.recordLanding(!victim.alive);
    const accent = TEAMS[source.team].accent;
    this.effects.spawnRoadTitanLanding(
      victim.centreX, victim.centreY, victim.groundElevation, accent,
    );
    this.scorchGround(victim.centreX, victim.centreY, 0.7);
    this.camera.reportImpact(victim.centreX, victim.centreY, 6);
    this.engagements.report(victim.centreX, victim.centreY, 2.5);
    this.pushRoadTitanEvent(
      source.id, ROAD_TITAN_EVENT.land,
      victim.centreX, victim.centreY, source.team,
    );
  }

  /**
   * Premium ground bosses are too massive to fling.
   *
   * They still feel the hit: one recorded anti-armour blow, a visible contact
   * ring and a forced recovery from the rammer. Nothing checks a generic gun,
   * because the ram plate is still the weapon.
   */
  ramRoadTitanBoss(source: RoadTitan, victim: Unit, damage: number): number {
    const z = victim.groundElevation + Math.max(0.25, victim.z);
    this.effects.spawnRoadTitanLaunch(
      victim.centreX, victim.centreY, z, TEAMS[source.team].accent,
    );
    const shot = this.shots.instant(
      source, 'NITRO RAM · RAM PLATE', 'crush', 0,
      source.centreX, source.centreY, source.groundElevation + 0.3,
      victim.centreX, victim.centreY, z,
    );
    this.shots.begin(shot);
    const dealt = victim.takeDamage(damage, DamageType.AntiTank, this, source);
    this.shots.end();
    source.recordBossHit();
    this.camera.reportImpact(victim.centreX, victim.centreY, 7);
    this.engagements.report(victim.centreX, victim.centreY, 3);
    this.pushRoadTitanEvent(
      source.id, ROAD_TITAN_EVENT.bossHit,
      victim.centreX, victim.centreY, source.team,
    );
    return dealt;
  }

  /** Draw one streamed Road Titan fact without simulating it twice. */
  applyRoadTitanEvent(id: number, kind: number, a: number, b: number, c: number): void {
    const titan = this.entityById(id);
    if (!(titan instanceof RoadTitan)) return;
    const team = (c === 1 ? 1 : 0) as TeamId;
    const accent = TEAMS[team].accent;
    const z = this.map.elevationAt(a | 0, b | 0);
    if (kind === ROAD_TITAN_EVENT.rev) {
      this.effects.spawnRoadTitanRev(a, b, z, titan.facing, accent);
    } else if (kind === ROAD_TITAN_EVENT.boost) {
      this.effects.spawnRoadTitanBoost(a, b, z, titan.facing, accent);
      this.camera.reportImpact(a, b, 3.5);
    } else if (kind === ROAD_TITAN_EVENT.launch
      || kind === ROAD_TITAN_EVENT.bossHit) {
      this.effects.spawnRoadTitanLaunch(a, b, z, accent);
      this.camera.reportImpact(a, b, kind === ROAD_TITAN_EVENT.bossHit ? 7 : 4.5);
    } else if (kind === ROAD_TITAN_EVENT.land) {
      this.effects.spawnRoadTitanLanding(a, b, z, accent);
      this.camera.reportImpact(a, b, 6);
    }
  }

  // --- What a capital ship does to the world ---------------------------------

  /**
   * Record a discrete beat of a ship's behaviour for the watching pages.
   *
   * Bounded and dropped from the front, like every other streamed event list
   * here: an unbounded log of things that happened is a leak on a page nobody is
   * watching, and a page that joins mid-match must not be handed a minute of
   * launches to replay all at once.
   */
  pushCapitalEvent(id: number, kind: number, a: number, b: number, c: number): void {
    this.capitalEvents.push({ at: this.elapsed, id, kind, a, b, c });
    if (this.capitalEvents.length > MAX_CAPITAL_EVENTS) this.capitalEvents.shift();
  }

  /** Say something out loud, on every screen showing this war. */
  announceCapital(team: TeamId, line: string, sub: string): void {
    this.capitalCalls.push({
      seq: ++this.capitalCallSeq, at: this.elapsed, team, line, sub,
    });
    if (this.capitalCalls.length > MAX_CAPITAL_CALLS) this.capitalCalls.shift();
  }

  /**
   * Twelve missiles, arcing.
   *
   * The same call on the page holding the war and on a page watching one, with
   * `live` telling them apart: the authoritative volley carries its damage, the
   * replicated one carries zero and is a picture of the volley the server has
   * already resolved. Exactly the bargain `Replica.drawShot` makes for every
   * other weapon in the game.
   *
   * The crater field is stamped by both, from the impact point and the volley's
   * sequence number, so the holes land in the same places on every page without
   * a tile crossing the wire. See `CapitalMarks.craterField`.
   */
  launchCapitalVolley(
    ship: SimEntity, gx: number, gy: number, seq: number, live: boolean,
  ): void {
    const fx = this.sprites.effects;
    for (let i = 0; i < CAPITAL_VOLLEY; i++) {
      const angle = (i / CAPITAL_VOLLEY) * Math.PI * 2;
      // Spread around the aim point rather than stacked on it: twelve rounds
      // into one tile is one big explosion, which is not what a volley looks
      // like. A ring plus jitter reads as a pattern being walked onto a target.
      const spread = 1.4 + (i % 3) * 0.6;
      this.projectiles.launch({
        texture: fx.missile,
        motion: 'arcing',
        fromX: ship.centreX, fromY: ship.centreY,
        fromZ: ship.z + ship.groundElevation,
        toX: gx + Math.cos(angle) * spread,
        toY: gy + Math.sin(angle) * spread,
        target: null,
        speed: 17,
        damage: live ? CAPITAL_MISSILE_DAMAGE : 0,
        damageType: 1 /* DamageType.Explosive */,
        splash: CAPITAL_MISSILE_SPLASH,
        team: ship.team,
        owner: ship,
        trail: true,
        // The hatches were open for most of a second before these left. See
        // `CombatSystem.applySplash`.
        friendlyFire: live ? CAPITAL_FRIENDLY_FIRE : 0,
      });
    }
    // Two seconds is the flight time of an arc from this altitude; the holes
    // have to appear under the explosions rather than with the launch.
    this.effects.schedule(1.9, () => this.marks.craterField(gx, gy, seq));
  }

  /**
   * Open a pod, and put a plasma trooper in it if this page is the one deciding.
   *
   * The pod itself is drawn everywhere — it is a particle effect, and a watching
   * page has every number it needs. The *trooper* is spawned only by the
   * authoritative world, and reaches the others as an ordinary unit, because a
   * page inventing units is how two views end up fighting different battles.
   *
   * @returns whether a pod was actually released.
   */
  dropCapitalPod(ship: Mothership, gx: number, gy: number, live: boolean): boolean {
    /*
     * Growth guides the pods in. This is infestation's only mechanical effect.
     *
     * A pod aimed at infested ground lands where it was aimed; one aimed at
     * clean ground scatters a tile or two, because there is nothing down there
     * talking it in. It is a small enough advantage to be honest about — it does
     * not add damage, range or survivability to anything — and it is exactly the
     * kind of reason an audience can see: the green ground is where their troops
     * come down properly.
     */
    const guided = this.marks.infestedAt(gx, gy);
    const scatter = guided ? 0 : 1.6;
    const wantX = gx + (guided ? 0 : this.rng.range(-scatter, scatter));
    const wantY = gy + (guided ? 0 : this.rng.range(-scatter, scatter));
    const spot = this.nav.passable(wantX | 0, wantY | 0, MoveClass.Ground)
      ? { x: wantX | 0, y: wantY | 0 }
      : this.nearestOpenGround(wantX | 0, wantY | 0, MoveClass.Ground, 6);
    if (!spot) return false;
    const landsIn = this.effects.spawnDropPod(
      spot.x, spot.y, this.map.elevationAt(spot.x, spot.y), CAPITAL_POD_GREEN,
    );
    if (!live) return true;

    const def = tryDefOf('plasmaTrooper');
    if (!def) return true;
    this.effects.schedule(landsIn, () => {
      if (!ship.alive) return;
      this.effects.spawnDropPodShock(spot.x, spot.y);
      this.camera.reportImpact(spot.x, spot.y, 6);
      const trooper = this.spawnUnit(def, ship.team, spot.x, spot.y);
      if (!trooper) return;
      // Its kills are the ship's kills. See `creditCapital`.
      trooper.capitalPatron = ship.id;
      ship.ops.noteTrooper();
    });
    return true;
  }


  /**
   * A capital ship comes down.
   *
   * ## Why the entity dies immediately and the hull keeps falling
   *
   * The moment the hull reaches zero the ship must stop shooting, stop being
   * shot at, stop launching and stop counting — so it dies exactly as any other
   * unit does, on the frame it should. What falls afterwards is *wreckage*, and
   * wreckage is not an entity: nothing can target it, nothing can be hurt by it
   * on the way down, and no AI has to be taught about it.
   *
   * The alternative — keeping the ship alive through a scripted crash — means a
   * dead thing that is still in the targeting lists, still in the spatial hash
   * and still has to be excluded from a dozen queries that were written on the
   * assumption that `alive` means alive. That is a much larger change and every
   * one of those exclusions is a place to get it wrong.
   *
   * ## Why every page runs its own
   *
   * The fall is a pure function of where the ship was and how long ago: same
   * start, same gravity, same landing. So the *fact* travels once, as an event,
   * and the four seconds of animation are computed on each page rather than
   * streamed sixty times a second. Exactly the bargain the ground marks make.
   */
  downCapital(ship: Mothership): void {
    this.beginCapitalCrash(ship.team, ship.donor, ship.gx, ship.gy,
      ship.z, ship.kills, ship.facing);
    this.pushCapitalEvent(ship.id, CAPITAL_EVENT.downed, ship.gx, ship.gy, ship.team);
    this.announceCapital(ship.team, 'CAPITAL SHIP DOWN', ship.donor);
  }

  /** Start a fall. Called by the page that ran the death and by every other. */
  beginCapitalCrash(
    team: TeamId, donor: string, gx: number, gy: number, z: number,
    kills: number, facing: number,
  ): void {
    if (this.crashes.some((c) => c.gx === gx && c.gy === gy)) return;
    this.crashes.push({
      team, donor, gx, gy, z, kills, facing, kind: 'capital',
      // A shove sideways off the station, so it does not drop like a lift.
      vx: Math.cos(facing) * 1.6, vy: Math.sin(facing) * 1.6, vz: 0,
      fell: 0, spin: 0,
    });
    if (this.crashes.length > MAX_CRASHES) this.crashes.shift();
  }

  /**
   * A saucer comes down.
   *
   * ## Why it crashes rather than simply popping
   *
   * It is the second largest thing in the sky and it is carrying people. An
   * aircraft's ordinary death — a one-tile puff where it was flying — is the
   * right size for a helicopter and absurd for this: the audience has spent
   * twenty seconds shooting at it, and the reward for hitting it was a small
   * explosion in mid-air followed by nothing on the ground at all.
   *
   * So it falls, cooking off as it goes, and detonates where it lands. Same
   * machinery as the capital ship's fall, which is deliberate — that fall was
   * already tuned to be legible from across the map.
   *
   * ## Why both pages run it from the death rather than from an event
   *
   * A capital ship's crash needs a streamed event because it starts *before*
   * the death propagates. This one starts from the death itself, which every
   * page already sees, at a position every page already agrees on. So there is
   * nothing to send: the authoritative page starts it from `onDestroyed` and a
   * watching page from its own reconstruction, and the two match.
   */
  beginSaucerCrash(
    team: TeamId, donor: string, gx: number, gy: number, z: number, facing: number,
  ): void {
    if (this.crashes.some((c) => c.gx === gx && c.gy === gy)) return;
    this.crashes.push({
      team, donor, gx, gy, z, kills: 0, facing, kind: 'saucer',
      // Shoved off station so it does not drop like a lift, and slower than the
      // capital ship's shove because it is a smaller hull losing a smaller lift.
      vx: Math.cos(facing) * 1.1, vy: Math.sin(facing) * 1.1, vz: 0,
      fell: 0, spin: 0,
    });
    if (this.crashes.length > MAX_CRASHES) this.crashes.shift();
  }

  /**
   * Bring the falling hulls down, and plant what is left of them.
   *
   * Ticked on both the authoritative and the replicating path, because both
   * started their own from the same event.
   */
  private advanceCrashes(dt: number, authoritative: boolean): void {
    if (this.crashes.length === 0) return;
    for (let i = this.crashes.length - 1; i >= 0; i--) {
      const crash = this.crashes[i];
      crash.fell += dt;
      crash.vz -= CRASH_GRAVITY * dt;
      crash.z += crash.vz * dt;
      crash.gx += crash.vx * dt;
      crash.gy += crash.vy * dt;
      // It rolls as it goes. Slowly: a capital ship is not a fighter.
      crash.spin += dt * CRASH_ROLL;

      // Cook-off on the way down, so the fall is not four silent seconds.
      if (Math.floor(crash.fell * 3) !== Math.floor((crash.fell - dt) * 3)) {
        this.effects.spawnExplosion(
          crash.gx + this.rng.range(-3, 3), crash.gy + this.rng.range(-2, 2),
          Math.max(0, crash.z), 2.2,
        );
      }

      if (crash.z > 0) continue;

      /*
       * Impact. Everything a ship this size arriving at the ground should do,
       * and then it stops being an animation and becomes part of the map.
       */
      crash.z = 0;
      /*
       * The impact, and it is meant to be the loudest thing on the map.
       *
       * A ring of secondaries around the main blast rather than one bigger
       * circle: a single explosion at any radius reads as one explosion, and
       * what a hull this size hitting the ground should read as is a hull
       * coming apart. The ring is drawn on both pages — it is presentation and
       * costs nothing to reconstruct.
       */
      this.effects.spawnExplosion(crash.gx, crash.gy, 0, 7);
      for (let ring = 0; ring < 6; ring++) {
        const angle = (ring / 6) * Math.PI * 2 + crash.spin;
        this.effects.spawnExplosion(
          crash.gx + Math.cos(angle) * 3.2, crash.gy + Math.sin(angle) * 3.2,
          0, 3.4,
        );
      }
      this.effects.spawnDust(crash.gx, crash.gy, 0);
      this.camera.reportImpact(crash.gx, crash.gy, 12);
      this.engagements.report(crash.gx, crash.gy, 5);
      this.scorchGround(crash.gx, crash.gy, 5);
      const saucer = crash.kind === 'saucer';
      this.crashes.splice(i, 1);

      /*
       * The last two things only the page holding the war may do.
       *
       * It kills what it lands on, both sides — a hull this size coming down is
       * not something anybody walks away from, and a crash that passed harmlessly
       * through a formation would be the most obviously fake moment in the
       * feature. And it leaves the grave.
       *
       * A watching page does neither, and the grave is the reason. Its copy of
       * the fall starts from an event that carries a position and nothing else,
       * so it lands a tile or two from where the server's did — close enough that
       * nobody could tell the animations apart, and far enough that two pages
       * planting their own wrecks would end up with two wrecks. So the server
       * plants the only one and sends it; see `WorldSnapshot.derelicts`.
       */
      if (!authoritative) continue;
      this.combat.applySplash(crash.gx, crash.gy, CRASH_BLAST, 900,
        1 /* DamageType.Explosive */, crash.team, null, 1, 1);
      /*
       * A saucer leaves a crater, not a landmark.
       *
       * The derelict is a three-hundred-pixel capital hull lying in the dirt,
       * and planting one for a saucer would put the wrong wreck on the map. The
       * scorch above is what it leaves. See the UFO brief's §11, where the
       * saucer's own persistent wreck is called for and is not built.
       */
      if (saucer) continue;
      this.derelicts.push({
        team: crash.team, donor: crash.donor,
        gx: crash.gx, gy: crash.gy, kills: crash.kills,
        at: this.elapsed, variant: (crash.gx * 7 + crash.gy * 13) | 0,
      });
      if (this.derelicts.length > MAX_DERELICTS) this.derelicts.shift();
    }
  }

  /** Bring SKYBRIDGE's smaller command decks down and leave one authoritative wreck. */
  private advanceSkybridgeCrashes(dt: number, authoritative: boolean): void {
    if (this.skybridgeCrashes.length === 0) return;
    for (let i = this.skybridgeCrashes.length - 1; i >= 0; i--) {
      const crash = this.skybridgeCrashes[i];
      crash.fell += dt;
      crash.vz -= SKYBRIDGE_CRASH_GRAVITY * dt;
      crash.z += crash.vz * dt;
      crash.gx += crash.vx * dt;
      crash.gy += crash.vy * dt;
      if (crash.z > 0) continue;

      crash.z = 0;
      this.effects.spawnExplosion(crash.gx, crash.gy, 0, 4.8);
      this.effects.spawnDust(crash.gx, crash.gy, 0);
      this.camera.reportImpact(crash.gx, crash.gy, 10);
      this.scorchGround(crash.gx, crash.gy, 4);
      this.skybridgeCrashes.splice(i, 1);
      if (!authoritative) continue;

      // It chose this side's forward ground; losing it can hurt that same side.
      this.combat.applySplash(
        crash.gx, crash.gy, SKYBRIDGE_CRASH_BLAST, 520,
        1 /* DamageType.Explosive */, crash.team, null, 1, 1,
      );
      this.skybridgeWrecks.push({
        runId: crash.runId, team: crash.team, donor: crash.donor,
        gx: crash.gx, gy: crash.gy, at: this.elapsed,
        variant: ((crash.gx * 31 + crash.gy * 17) | 0) & 3,
      });
      if (this.skybridgeWrecks.length > MAX_SKYBRIDGE_WRECKS) {
        this.skybridgeWrecks.shift();
      }
    }
  }

  /** Draw an event a capital ship raised on the page holding the war. */
  applyCapitalEvent(id: number, kind: number, a: number, b: number, c: number): void {
    const ship = this.entityById(id);
    if (!(ship instanceof Mothership)) {
      /*
       * One event outlives its ship, which is the one that says it died.
       *
       * Everything else here is raised by a ship that is still flying and can
       * be resolved by id. `downed` is raised on the frame the hull reaches
       * zero, so by the time a watching page reads it the entity has already
       * been reaped out of its own copy of the world — and refusing it for that
       * reason meant the wreck only ever fell on one screen.
       */
      if (kind === CAPITAL_EVENT.downed) {
        this.beginCapitalCrash(c as TeamId, '', a, b, CRASH_START_Z, 0, 0);
      }
      return;
    }
    switch (kind) {
      case CAPITAL_EVENT.volley:
        this.launchCapitalVolley(ship, a, b, c, false);
        break;
      case CAPITAL_EVENT.pod:
        this.dropCapitalPod(ship, a, b, false);
        break;
      case CAPITAL_EVENT.tractorDrop:
        this.effects.spawnExplosion(a, b, 0, 2.4);
        this.camera.reportImpact(a, b, 7);
        break;
      case CAPITAL_EVENT.downed:
        // The ship is already gone from this page's unit list; what is left to
        // do is drop the wreckage. See `downCapital`.
        this.beginCapitalCrash(c as TeamId, ship.donor, a, b, ship.z,
          ship.kills, ship.facing);
        break;
      default:
        break;
    }
  }

  /**
   * Where a side's orbital strike should land.
   *
   * The existing target selection, unchanged: the midpoint between the two
   * armies, because the front is where the audience is looking and a rod that
   * lands on an empty headquarters is 25,999 coins spent on nothing.
   */
  aimStrike(team: TeamId): { gx: number; gy: number } | null {
    const enemy = this.enemyTeam(team);
    const ours = this.centreOfMass(team);
    const theirs = this.centreOfMass(enemy);
    if (ours && theirs) {
      return { gx: (ours.gx + theirs.gx) / 2, gy: (ours.gy + theirs.gy) / 2 };
    }
    return theirs ?? this.homePosition(enemy);
  }

  /**
   * Glass the ground where an orbital strike landed.
   *
   * The tier's exclusive: nothing else in the game changes the terrain for the
   * rest of the match. It is decoration and structurally cannot be anything
   * else — a view and a depth key, exactly as the monuments are.
   *
   * @param kills confirmed kills, resolved after the impact. Never a pre-impact
   *   radius query, and never rounded up: a 25,999-coin strike that caught
   *   nobody gets a plate that says `0 KILLED`.
   */
  setCrater(
    gx: number, gy: number, team: TeamId, donor: string, serial: number, kills: number,
  ): MonumentRecord | null {
    return this.craters.set({
      kind: 'crater',
      team,
      gx,
      gy,
      facing: 0,
      donor,
      serial,
      stoodFor: 0,
      kills,
      fellAt: this.elapsed,
    }, (record) => this.buildCraterView(record));
  }

  /**
   * The crater's display object: glassed ground, cooling once, and a plate.
   *
   * Added to the *shadow* layer rather than the entity layer, because unlike a
   * monument this is flat ground — units must walk over it, not around behind
   * it, and a decal that sorted with entities would flicker in front of the men
   * standing on it.
   */
  private buildCraterView(record: MonumentRecord): Container {
    const view = new Container();
    view.eventMode = 'none';
    const ground = gridToScreen(record.gx, record.gy, this.map.elevationAt(
      Math.floor(record.gx), Math.floor(record.gy),
    ));
    view.position.set(Math.round(ground.x), Math.round(ground.y));

    const first = this.sprites.craterSprite(0);
    if (first) {
      const glass = new Sprite(first);
      glass.anchor.set(0.5, 0.5);
      // Baked small and scaled to the real splash radius. See `CRATER_CANVAS`.
      glass.scale.set((CRATER_SPLASH_TILES * TILE_W) / CRATER_CANVAS.w);
      view.addChild(glass);

      const steps = SpriteLibrary.COOLING_STEPS;
      for (let step = 1; step < steps; step++) {
        this.effects.schedule(CRATER_COOLING_SECONDS * (step / (steps - 1)), () => {
          if (glass.destroyed) return;
          const next = this.sprites.craterSprite(step);
          if (next) glass.texture = next;
        });
      }
    }

    const [nameLine, statLine] = inscription(record);
    const plate = new Container();
    plate.y = Math.round(CRATER_SPLASH_TILES * TILE_H * 0.5) + 6;
    view.addChild(plate);
    const backing = new Graphics();
    plate.addChild(backing);
    for (const [index, text] of [nameLine, statLine].entries()) {
      const label = new Sprite(this.stencils.acquire(text));
      label.anchor.set(0.5, 0);
      label.y = index * 7;
      label.tint = index === 0 ? MONUMENT_PLATE_NAME : MONUMENT_PLATE_STAT;
      plate.addChild(label);
    }
    const width = Math.max(stencilWidth(nameLine), stencilWidth(statLine)) + 6;
    backing.rect(-width / 2, -3, width, 18)
      .fill({ color: MONUMENT_PLATE, alpha: 0.85 })
      .rect(-width / 2, -3, width, 1)
      .fill({ color: MONUMENT_PLATE_NAME, alpha: 0.7 });

    this.shadowLayer.addChild(view);
    return view;
  }

  /**
   * Apply a monument the authoritative world has already set.
   *
   * For replicating pages. The record travels rather than being rebuilt,
   * because every number on the plate — how long it stood, how many it killed —
   * belongs to a machine this page may never have seen alive, and the one thing
   * a landmark carrying somebody's name must not do is carry the wrong figures.
   */
  applyMonument(record: MonumentRecord): void {
    this.monuments.set(record, (built) => this.buildMonumentView(built));
  }

  /** Apply a crater the authoritative world has already glassed. */
  applyCrater(record: MonumentRecord): void {
    this.craters.set(record, (built) => this.buildCraterView(built));
  }

  /**
   * The display object for a monument: a still image and a lit plate.
   *
   * Added to the entity layer and the sort list so infantry pass in front of
   * and behind it exactly as they do a treeline — which is the *only* way it
   * ever interacts with anything on the field.
   */
  private buildMonumentView(record: MonumentRecord): Container {
    const view = new Container();
    view.eventMode = 'none';
    const ground = gridToScreen(record.gx, record.gy, this.map.elevationAt(
      Math.floor(record.gx), Math.floor(record.gy),
    ));
    view.position.set(Math.round(ground.x), Math.round(ground.y));

    /*
     * The body, at the heading it fell on, and the *setting* played once.
     *
     * The oxidation walks the baked steps over four seconds and then the sprite
     * never changes again — this is the only animation a monument ever has, and
     * after it runs the object is a still image with no per-frame work at all.
     * See `SpriteLibrary.monumentSprites`.
     */
    const pivot = this.sprites.monumentPivot;
    const facing = headingToFacing8(record.facing);
    const body = new Sprite(this.sprites.monumentSprites(record.team, 0)[facing]);
    body.anchor.set(
      pivot.x / COLOSSUS_MONUMENT_CANVAS.w,
      pivot.y / COLOSSUS_MONUMENT_CANVAS.h,
    );
    view.addChild(body);

    /*
     * Hidden until the wreck has finished being a wreck.
     *
     * The record exists from the instant of death — it has to, because it goes
     * on the wire and it is read off a hero record that is about to be reaped —
     * but the statue does not appear until the topple and the cook-off have
     * played out. Otherwise the gift reads as replacing the death rather than
     * as the ground keeping it.
     */
    view.visible = false;
    this.effects.schedule(MONUMENT_BURN_SECONDS, () => {
      if (view.destroyed) return;
      view.visible = true;
    });

    const steps = SpriteLibrary.OXIDATION_STEPS;
    for (let step = 1; step < steps; step++) {
      const at = MONUMENT_BURN_SECONDS + MONUMENT_SETTING_SECONDS * (step / (steps - 1));
      this.effects.schedule(at, () => {
        if (body.destroyed) return;
        body.texture = this.sprites.monumentSprites(record.team, step)[facing];
      });
    }

    /*
     * The plate, and why it lights late.
     *
     * It comes up after the setting finishes rather than with it, because the
     * inscription is the *conclusion* — the machine cools, turns, stops, and
     * only then is there something to read. Bright for a few seconds, then a
     * permanent low glow, which is what makes the landmark still legible an
     * hour later without it shouting across the map for the whole match.
     */
    const [nameLine, statLine] = inscription(record);
    const plate = new Container();
    plate.alpha = 0;
    plate.y = 7;
    view.addChild(plate);

    const backing = new Graphics();
    plate.addChild(backing);
    for (const [index, text] of [nameLine, statLine].entries()) {
      const label = new Sprite(this.stencils.acquire(text));
      label.anchor.set(0.5, 0);
      label.y = index * 7;
      label.tint = index === 0 ? MONUMENT_PLATE_NAME : MONUMENT_PLATE_STAT;
      plate.addChild(label);
    }
    const width = Math.max(stencilWidth(nameLine), stencilWidth(statLine)) + 6;
    backing.rect(-width / 2, -3, width, 18)
      .fill({ color: MONUMENT_PLATE, alpha: 0.85 })
      .rect(-width / 2, -3, width, 1)
      .fill({ color: MONUMENT_PLATE_NAME, alpha: 0.7 });

    this.effects.schedule(MONUMENT_BURN_SECONDS + MONUMENT_SETTING_SECONDS + 0.2, () => {
      if (plate.destroyed) return;
      plate.alpha = 1;
    });
    this.effects.schedule(MONUMENT_BURN_SECONDS + MONUMENT_SETTING_SECONDS + 4, () => {
      if (plate.destroyed) return;
      // Dimmed, not hidden: the name has to stay readable for the rest of the
      // match, which is the thing the tier actually sold.
      plate.alpha = 0.62;
    });

    this.entityLayer.addChild(view);
    const sortable = {
      view,
      depth: depthKey(record.gx, record.gy, Layer.Entity, 0),
      visible: true,
    };
    this.sortables.push(sortable);
    this.monumentSortables.set(record.id, sortable);
    return view;
  }

  /** Take a retired monument out of the depth sort before its view is destroyed. */
  private retireMonument(monument: { id: number }): void {
    const sortable = this.monumentSortables.get(monument.id);
    if (!sortable) return;
    this.monumentSortables.delete(monument.id);
    const at = this.sortables.indexOf(sortable);
    if (at >= 0) this.sortables.splice(at, 1);
  }


  /**
   * Log a loss and offer it to the replay tape.
   *
   * Split out of `notifyDestroyed` because a page replicating an authoritative
   * world has to do this half and must not do the other: the kill feed arrives
   * over the wire, complete with who killed whom, so running it again here would
   * print every line twice. The tape and the battle log have no such source —
   * they are built from entities, and the entities are right here — so without
   * this a replicating page would never cue an instant replay and its
   * commentator would never notice anything being destroyed.
   */
  recordLoss(entity: SimEntity, killer: SimEntity | null): void {
    /*
     * Counted before anything else, and units only.
     *
     * A barracks is not somebody this side lost in the sense the muster means
     * it — you cannot stand a rifleman in the footprint of a demolished factory
     * and call it taking his place — and counting structures would inflate the
     * one number the RESURRECTION tier is built on telling the truth about.
     */
    if (!entity.isStructure) {
      this.losses.record(
        entity.team, entity.id, entity.def.id, entity.def.name,
        entity.centreX, entity.centreY, this.elapsed,
      );
    }
    this.battleLog.emit({
      kind: 'destroyed',
      at: this.elapsed,
      gx: entity.centreX,
      gy: entity.centreY,
      entityId: entity.id,
      defId: entity.def.id,
      name: heroDisplayName(entity),
      team: entity.team,
      cost: entity.def.cost,
      structure: entity.isStructure,
      headquarters: entity.isStructure && isBuilding(entity.def)
        && entity.def.isHeadquarters === true,
      killerId: killer?.id ?? null,
      killerName: killer ? heroDisplayName(killer) : null,
      killerTeam: killer?.team ?? null,
    });

    /*
     * Ask the shot log who did this, before offering the death to the tape.
     *
     * Called here rather than inside the tape because attribution is a fact
     * about the simulation and the tape is a recording of pictures. It returns
     * null for a death nothing claimed — a despawn, an expiring aircraft, a
     * second victim already folded into the shot that killed the first — and a
     * null is the tape's instruction to stay quiet rather than to invent an
     * explanation. See `ShotLog.attribute` and `ReplayTape.noteDestroyed`.
     */
    this.replay.noteDestroyed(
      entity,
      killer,
      this.elapsed,
      entity.isStructure ? structureValue(entity as Structure) : 0,
      this.shots.attribute(entity, killer, this),
    );
  }

  /**
   * Whether a replay may start right now, and if not, why.
   *
   * ## Why this lives on the world
   *
   * Two schedulers ask the question — the world server for the broadcast, and a
   * page running its own match — and they must answer it identically or the
   * feature is worse than not having it: a replay that cuts away from a nuke on
   * one screen and not on another is the split this project spent a rewrite
   * removing. One implementation, both callers.
   *
   * ## What a replay must never interrupt
   *
   * A replay is worth thirty seconds of the audience's attention *only* when
   * nothing better is happening live. Each of these is something better:
   *
   * - The end of the world, or a skybridge cinematic. Both already own the
   *   camera outright.
   * - Anything with the spotlight: an inbound nuke, a capital ship arriving, a
   *   muster rising. Somebody paid for these and they are happening *now*.
   * - A capital ship's prime beam mid-telegraph. Three seconds of a lit ground
   *   line is a promise to the audience, and cutting to old footage across it
   *   breaks the promise and the shot.
   * - A headquarters below a sixth of its health. The match is about to turn,
   *   and there is no worse moment to be looking backwards. This stands in for
   *   the brief's "last fifteen seconds" too — this war has no clock, and a
   *   base on the edge of falling is the honest way to ask the same question.
   *
   * @returns the reason to refuse, or null when a replay may start.
   */
  replayBlocked(): string | null {
    if (this.worldEnd !== null) return 'the world is ending';
    // A barrage owns the whole frame while it runs, and a replay cutting into
    // it would part halves that are already parted. See `Blackout`.
    if (this.blackout.active) return 'a blackout barrage is firing';
    if (this.skybridge !== null && this.skybridge.phase !== 'complete') {
      return 'a skybridge is running';
    }
    if (this.spotlight && this.spotlight.until > this.elapsed) {
      return `a ${this.spotlight.kind} has the camera`;
    }
    for (const ship of this.capitalShips()) {
      if (ship.alive && ship.ops.beamPhase !== 'idle') return 'a prime beam is up';
    }
    for (const team of [0, 1] as TeamId[]) {
      for (const structure of this.structures[team]) {
        if (!structure.alive) continue;
        if (structure.asBuilding()?.isHeadquarters !== true) continue;
        if (structure.healthFraction < 0.15) return 'a headquarters is about to fall';
      }
    }
    return null;
  }

  /**
   * Public AI hook for a spent assault whose frozen membership was wiped.
   *
   * Deliberately inert, and kept rather than deleted because the AI's own
   * bookkeeping still wants to say it happened.
   *
   * A wipe is a body count. It knows how many members an assault had left and
   * nothing about who killed any of them, so the replay it used to raise could
   * only ever be framed on the middle of a crowd and captioned with a number —
   * `8-UNIT WAVE WIPED`, over ground where the shooting had already stopped.
   * The replay selector now works from killing blows, and the same wipe reaches
   * it as whichever of those kills was worth watching. See `ShotLog`.
   */
  reportWaveWipe(team: TeamId, memberCount = 0): void {
    void team;
    void memberCount;
  }

  /**
   * Ask the broadcast to cut to a strategic event.
   *
   * Priority is by consequence, not by recency: an orbital strike outranks a
   * missile, which outranks a launch or a construction site, so a cheap event
   * cannot elbow the expensive one off the screen halfway through it.
   */
  strikeIncoming(
    team: TeamId, gx: number, gy: number,
    kind: 'missile' | 'orbital' | 'silo' | 'rocket' | 'gift',
    from?: { gx: number; gy: number },
  ): void {
    const holds = SPOTLIGHT_SECONDS[kind];
    const current = this.spotlight;
    if (current && current.until > this.elapsed
      && SPOTLIGHT_RANK[current.kind] > SPOTLIGHT_RANK[kind]) return;
    this.spotlight = {
      gx, gy,
      fromX: from?.gx ?? gx, fromY: from?.gy ?? gy,
      team, kind,
      startedAt: this.elapsed,
      until: this.elapsed + holds,
      entityId: 0,
    };
  }

  /**
   * Hand the live cue the munition it should follow.
   *
   * Separate from raising the cue because the camera is given its beats *before*
   * the thing exists: the shot opens on the target, cuts back to the silo, and
   * only then does something leave the tube for it to track. See the launch
   * countdown in `StrikeCommand`.
   */
  spotlightFollow(entityId: number): void {
    if (this.spotlight) this.spotlight.entityId = entityId;
  }

  /** A launch reached altitude: that side may now call orbital fire. */
  noteOrbitalOnline(team: TeamId): void {
    if (this.orbitalReady[team]) return;
    this.orbitalReady[team] = true;
    this.battleLog.emit({
      kind: 'destroyed',
      at: this.elapsed,
      gx: this.homes[team].gx,
      gy: this.homes[team].gy,
      entityId: 0,
      defId: 'orbitalRocket',
      name: 'Orbital Command',
      team,
      cost: 0,
      structure: false,
      headquarters: false,
      killerId: null,
      killerName: null,
      killerTeam: null,
    });
  }

  /**
   * Charge traffic to a tile, and tell the renderer if it now looks different.
   *
   * Only a change of *level* is worth reporting: the counter moves on almost
   * every tick of every unit, and re-baking a terrain chunk for a value nobody
   * can see would spend the whole frame budget redrawing identical pixels.
   */
  addGroundWear(x: number, y: number, amount: number, tracked = 0): void {
    const i = this.map.idx(x, y);
    const wearBefore = this.map.wearLevel(i);
    const wearAfter = this.map.addWear(x, y, amount);

    let changed = wearAfter !== wearBefore;
    if (tracked > 0) {
      const treadBefore = this.map.trackLevel(i);
      if (this.map.addTracks(x, y, tracked) !== treadBefore) changed = true;
    }

    // Bounded: a headless run has no renderer to drain this, and an unbounded
    // list of changes nobody is going to draw is just a leak.
    if (changed && this.wornTiles.length < 512) this.wornTiles.push(i);
  }

  /**
   * Ground healing over.
   *
   * Swept a slice at a time rather than all at once: the whole grid is tens of
   * thousands of tiles and there is no reason to touch every one of them thirty
   * times a second to subtract a number. A full pass every few seconds is far
   * finer than the eye can follow the change anyway.
   */
  private decayGroundWear(dt: number): void {
    const size = this.map.size;
    const rows = Math.max(1, Math.ceil(size * WEAR_DECAY_SWEEP * dt));
    for (let n = 0; n < rows; n++) {
      const y = this.wearRow % size;
      this.wearRow++;
      for (let x = 0; x < size; x++) {
        const i = y * size + x;
        const wear = this.map.wear[i];
        const tread = this.map.tracks[i];
        if (wear === 0 && tread === 0) continue;

        let changed = false;
        if (wear > 0) {
          const before = this.map.wearLevel(i);
          this.map.wear[i] = Math.max(0, wear - WEAR_DECAY_STEP);
          changed = this.map.wearLevel(i) !== before;
        }
        if (tread > 0) {
          const before = this.map.trackLevel(i);
          this.map.tracks[i] = Math.max(0, tread - TRACK_DECAY_STEP);
          if (this.map.trackLevel(i) !== before) changed = true;
        }
        if (changed && this.wornTiles.length < 512) this.wornTiles.push(i);
      }
    }
  }

  /**
   * Plasma troopers standing on alien growth mend, very slowly.
   *
   * The second and last thing infestation does. Deliberately tiny: three health
   * a second on a two-hundred-and-seventy point trooper is four per cent of him
   * a minute, which will never win a firefight and will occasionally mean a
   * wounded man who held a green tile is still standing when the next pod lands.
   *
   * Swept once a second rather than every tick, and only when there is growth on
   * the map at all, so a match with no capital ship in it pays nothing for this.
   */
  private tendInfested(dt: number): void {
    if (this.marks.infestedTiles === 0) return;
    this.infestTick -= dt;
    if (this.infestTick > 0) return;
    this.infestTick = 1;
    for (const team of [0, 1] as TeamId[]) {
      for (const unit of this.units[team]) {
        if (!unit.alive || unit.def.id !== 'plasmaTrooper') continue;
        if (unit.hp >= unit.maxHp) continue;
        if (!this.marks.infestedAt(unit.gx, unit.gy)) continue;
        unit.heal(INFESTED_REGEN);
      }
    }
  }

  private infestTick = 0;

  /** Tiles whose appearance changed this tick; drained by the renderer. */
  readonly wornTiles: number[] = [];
  private wearRow = 0;

  /**
   * The fight the broadcast's upper half is showing, or null before there is one.
   *
   * Ranked exactly as `LiveShots.battle` ranks it, so the world and the camera
   * cannot disagree about where the war is. It lives here rather than on the
   * director because the *simulation* needs it too: viewer reinforcements arrive
   * where the audience is looking, and the audience is looking at this.
   */
  get broadcastFocus(): { gx: number; gy: number } | null {
    let best: { gx: number; gy: number } | null = null;
    let bestScore = 0;
    for (const engagement of this.engagements.list) {
      if (!engagement.contested || engagement.totalUnits < 4) continue;
      if (engagement.score <= bestScore) continue;
      bestScore = engagement.score;
      best = { gx: engagement.gx, gy: engagement.gy };
    }
    return best;
  }

  /** Stamp a scorch decal — battle damage accumulates visibly over a match. */
  scorchGround(gx: number, gy: number, radius: number): void {
    const r = Math.max(0, Math.round(radius));
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        const x = (gx + dx) | 0;
        const y = (gy + dy) | 0;
        if (!this.map.inBounds(x, y)) continue;
        if (dx * dx + dy * dy > r * r) continue;
        if (this.rng.bool(0.35)) this.map.setDecal(x, y, DecalKind.Scorch, this.rng.int(0, 2));
      }
    }
  }

  private refreshTier(team: TeamId): void {
    let tier = 0;
    for (const s of this.structures[team]) {
      if (!s.isOperational) continue;
      const unlock = s.asBuilding()?.unlocksTier;
      if (unlock !== undefined) tier = Math.max(tier, unlock);
    }
    // A command centre alone permits tier 1; labs push it higher.
    if (this.structures[team].some((s) => s.def.id === 'commandCenter' && s.isOperational)) {
      tier = Math.max(tier, 1);
    }
    this.tiers[team] = tier;
  }

  // --- Tick ------------------------------------------------------------------

  update(dt: number): void {
    this.elapsed += dt;
    // One assignment rather than a `world` argument on every recording call.
    this.shots.now = this.elapsed;
    // Before the entities, so a beam whose owner or target dies this tick is
    // already releasing rather than pointing at a corpse for one frame.
    this.beams.update(dt, this);

    this.unitHash.rebuild(this.units[0].concat(this.units[1]));
    this.indexSides();

    /*
     * Alternate which side resolves first.
     *
     * A unit fires during its own update and a hitscan shot lands immediately,
     * so whichever team updates first wins every exchange that should have
     * been a mutual kill. Fixed `[0, 1]` order handed team 0 that edge on every
     * tick of every match. It stayed invisible while time-to-kill was long, and
     * became decisive once buildings and troops died quickly: team 0 took six
     * wins from eight with the doctrines swapped between sides, which is a coin
     * landing the same way up regardless of which side is which. Alternating
     * makes the first-strike advantage cancel out over successive ticks.
     */
    const order: readonly TeamId[] = (this.tickParity ^= 1) === 0 ? [0, 1] : [1, 0];

    for (const team of order) {
      const list = this.units[team];
      for (let i = 0; i < list.length; i++) {
        const unit = list[i];
        if (!unit.alive) continue;
        unit.groundElevation = this.map.elevationAt(unit.gx | 0, unit.gy | 0);
        unit.update(dt, this);
      }

      const structures = this.structures[team];
      for (let i = 0; i < structures.length; i++) {
        const s = structures[i];
        if (!s.alive) continue;
        s.update(dt, this);
      }
    }

    for (const team of [0, 1] as TeamId[]) {
      for (const unit of this.units[team]) {
        if (unit.alive) unit.markGroundWear(this);
      }
    }
    /*
     * After the units have moved, so the positions it compares are this tick's.
     *
     * Before the reap for the same reason the casualty clock is: a unit killed
     * this tick should not be counted as stalled, and `alive` is still true
     * until `reap` runs.
     */
    this.wayfinding.update(dt, this);
    this.blackout.update(dt, this);
    this.decayGroundWear(dt);
    // Trenches cool, growth spreads. Runs on every page — see `CapitalMarks`.
    this.tendInfested(dt);
    this.marks.update(dt);
    this.advanceCrashes(dt, true);
    this.advanceSkybridgeCrashes(dt, true);

    // The ships' sections, on the authoritative page. `update` moves them and
    // resolves their state; this is the part every page runs. See `replicaTick`.
    for (const team of [0, 1] as TeamId[]) {
      for (const unit of this.units[team]) {
        if (unit.alive && unit instanceof Mothership) unit.animate(dt, this);
        if (unit.alive && unit instanceof Colossus) unit.animate(dt, this);
        if (unit.alive && unit instanceof CommandPlatform) unit.animate(dt);
      }
    }
    this.paths.update();
    this.projectiles.update(dt, this);
    this.effects.update(dt);
    this.buffs.update(dt);
    this.economy.update(dt);
    this.production.update(dt);

    this.updateOutposts(dt);
    // Before the reap, so a man who bleeds out this tick is cleared this tick.
    this.updateCasualties(dt);
    this.reap();
    // After reaping, so a destroyed structure is no longer counted as at risk.
    // Ticked on sim time rather than frame time so heat decay and engagement
    // lifetimes scale correctly with the speed multiplier.
    this.engagements.update(dt, this);
    this.relabelIfDirty(dt);
    // Time-sliced internally to 2.5 Hz; called every tick so it paces itself
    // on simulation time and stays identical at every speed multiplier.
    this.influence.update(dt, this);
    this.applyEscalation();
    this.checkVictory();
    // Render inputs are now settled and dead objects have been reaped. Recording
    // here keeps replay data independent from render cadence and camera culling.
    this.replay.record(
      this.elapsed,
      this.structures[0], this.structures[1],
      this.units[0], this.units[1],
      this.projectiles.liveList,
      this.effects.liveList,
    );
  }

  /**
   * One rendered frame of a world that is being told what happens in it.
   *
   * The counterpart to `update`, for a page replicating the authoritative
   * simulation. Nothing here decides anything: no unit thinks, no weapon
   * resolves, no coin is earned and no victory is checked, because all of that
   * happened on the server and arrived as a snapshot.
   *
   * What is left is everything that is purely a consequence of state the client
   * already has — dead entities to collect, particles and rounds in flight to
   * advance, hotspots to re-rank so the director has somewhere to point the
   * camera, and the replay tape to keep filling so an instant replay still works
   * on a page that is only watching.
   *
   * Called with real frame time. `elapsed` is not advanced here; it is the
   * server's clock, written straight from the snapshot.
   */
  replicaTick(dt: number): void {
    this.shots.now = this.elapsed;
    this.beams.update(dt, this);
    this.unitHash.rebuild(this.units[0].concat(this.units[1]));
    this.indexSides();
    /*
     * Ground wear is computed here too, not streamed.
     *
     * It is a pure consequence of where units are, and a replicating page has
     * every unit in the same place as the server does — so both arrive at the
     * same worn ground from the same movement, for nothing on the wire. A tile
     * or two of drift between views is invisible and cosmetic.
     */
    for (const team of [0, 1] as TeamId[]) {
      for (const unit of this.units[team]) {
        if (unit.alive) unit.markGroundWear(this);
      }
    }
    this.decayGroundWear(dt);
    this.marks.update(dt);
    this.advanceCrashes(dt, false);
    this.advanceSkybridgeCrashes(dt, false);
    /*
     * Capital ships turn their sections here too.
     *
     * Nothing else in this method advances an entity's own logic, and that is
     * the rule — a replicating page is told what happened. But a ship's habitat
     * ring, sensor dish, tracking turrets and drive plumes are *animation*, not
     * simulation: they touch no position, no health and no state, and they are
     * derived from a clock rather than from anything the server decides. Left
     * out, the ship arrived on `/live` as a completely static sprite.
     */
    for (const team of [0, 1] as TeamId[]) {
      for (const unit of this.units[team]) {
        if (unit.alive && unit instanceof Mothership) unit.animate(dt, this);
        if (unit.alive && unit instanceof Colossus) unit.animate(dt, this);
        if (unit.alive && unit instanceof CommandPlatform) unit.animate(dt);
        // The war cry and the dust are drawn off the trooper's own age, so a
        // watching page plays them on the frame the body appears.
        if (unit.alive && unit instanceof ShockTrooper) unit.animate(dt, this);
      }
    }
    this.projectiles.update(dt, this);
    this.effects.update(dt);
    this.reap();
    this.engagements.update(dt, this);
    this.replay.record(
      this.elapsed,
      this.structures[0], this.structures[1],
      this.units[0], this.units[1],
      this.projectiles.liveList,
      this.effects.liveList,
    );
  }

  /**
   * Resolve capture on every outpost, then pay out research.
   *
   * Presence is counted from the spatial hash, so a hundred-unit brawl over a
   * station costs one radius query per point rather than a scan of both armies.
   */
  private updateOutposts(dt: number): void {
    if (this.outposts.length === 0) return;

    const held: [number, number] = [0, 0];
    for (const outpost of this.outposts) {
      outpost.present[0] = 0;
      outpost.present[1] = 0;
      this.unitHash.query(outpost.centreX, outpost.centreY, CAPTURE_RADIUS, (unit) => {
        // Aircraft cannot hold ground; somebody has to stand on it.
        if (unit.isAirborne || !unit.alive) return;
        outpost.present[unit.team]++;
      });

      const before = outpost.owner;
      outpost.update(dt);
      if (outpost.owner !== before) {
        this.battleLog.emit({
          kind: 'outpost-captured',
          at: this.elapsed,
          gx: outpost.centreX,
          gy: outpost.centreY,
          outpostId: outpost.id,
          team: outpost.owner,
          previous: before,
        });
        // A change of hands is worth the camera's attention.
        this.engagements.report(outpost.centreX, outpost.centreY, 3);
      }
      if (outpost.owner !== null && outpost.kind === SiteKind.Research) held[outpost.owner]++;
    }

    const labs: [number, number] = [
      this.countOf(0, 'researchStation'),
      this.countOf(1, 'researchStation'),
    ];
    /*
     * On a theatre, research does not stop dead without the stations.
     *
     * Measured on a 208-tile map: one side held none of the four stations for
     * thirty minutes and finished with no research at all, so no tanks, no
     * aircraft, nothing that could change the war. Losing the middle should
     * slow a side, not freeze it. A small map keeps the old rule, where the
     * stations are always within reach and the race for them is the point.
     */
    const baseline: [number, number] = this.isTheatre
      ? [THEATRE_RESEARCH_BASELINE, THEATRE_RESEARCH_BASELINE] : [0, 0];
    this.research.update(dt, held, labs, baseline);
  }

  /** True on a map large enough to be fought as a theatre. See `map/Theatre`. */
  get isTheatre(): boolean { return this.map.theatre !== null; }

  /**
   * Coins a second this side earns from the places it holds.
   *
   * Zero on a small map, where every capture point is a research station.
   */
  siteIncome(team: TeamId): number {
    let income = 0;
    for (const outpost of this.outposts) {
      if (outpost.owner === team) income += SITE_INFO[outpost.kind].income;
    }
    return income;
  }

  /** How many capture points a team currently holds. */
  outpostsHeld(team: TeamId): number {
    let n = 0;
    for (const outpost of this.outposts) if (outpost.owner === team) n++;
    return n;
  }

  /**
   * Nearest legal site for a capture point, searched outward from an ideal spot.
   * Points must sit on open, level, reachable ground and well clear of both
   * bases and of each other, or they stop being contested objectives.
   */
  findOutpostSite(ox: number, oy: number): { gx: number; gy: number } | null {
    const size = this.map.size;
    const minFromHome = 18;
    const minApart = 14;

    for (let radius = 0; radius <= 26; radius++) {
      const samples = radius === 0 ? 1 : Math.max(8, radius * 6);
      for (let i = 0; i < samples; i++) {
        const angle = (i / samples) * Math.PI * 2 + radius * 0.5;
        const gx = Math.round(ox + Math.cos(angle) * radius);
        const gy = Math.round(oy + Math.sin(angle) * radius);
        if (gx < 2 || gy < 2 || gx + OUTPOST_SIZE >= size - 2 || gy + OUTPOST_SIZE >= size - 2) continue;
        if (!this.map.footprintOnBuildableTerrain(gx, gy, OUTPOST_SIZE, OUTPOST_SIZE)) continue;

        let clear = true;
        const level = this.map.elevationAt(gx, gy);
        for (let y = gy; y < gy + OUTPOST_SIZE && clear; y++) {
          for (let x = gx; x < gx + OUTPOST_SIZE; x++) {
            if (!this.map.isBuildable(x, y) || this.nav.occupantAt(x, y) !== 0
              || this.map.elevationAt(x, y) !== level) { clear = false; break; }
          }
        }
        if (!clear) continue;

        const cx = gx + OUTPOST_SIZE / 2;
        const cy = gy + OUTPOST_SIZE / 2;
        if (dist2(cx, cy, this.homes[0].gx, this.homes[0].gy) < minFromHome * minFromHome) continue;
        if (dist2(cx, cy, this.homes[1].gx, this.homes[1].gy) < minFromHome * minFromHome) continue;
        if (this.outposts.some((o) => dist2(cx, cy, o.centreX, o.centreY) < minApart * minApart)) continue;

        return { gx, gy };
      }
    }
    return null;
  }

  /**
   * Work out where the ground funnels, once, after the map is built.
   *
   * Uses the real A* route between the two bases rather than a straight line,
   * so the crossings it finds are the ones the armies will actually walk into.
   */
  analyseTerrain(): void {
    this.chokepoints.length = 0;
    this.holding[0].length = 0;
    this.holding[1].length = 0;

    const a = this.nav.nearestPassable(this.homes[0].gx | 0, this.homes[0].gy | 0, MoveClass.Ground, 20);
    const b = this.nav.nearestPassable(this.homes[1].gx | 0, this.homes[1].gy | 0, MoveClass.Ground, 20);
    if (!a || !b) return;

    const route = this.paths.searchNow(a.x, a.y, b.x, b.y, MoveClass.Ground, 200_000);
    if (!route.found) return;

    this.labelRegions();
    this.chokepoints.push(...findChokepoints(this.nav, route.waypoints, this.map.size));

    /*
     * Every map has ground worth holding, even one without a bridge on it.
     * Each side ranks it from its own end of the route, so both are looking
     * for a line in front of their own base rather than sharing one answer.
     */
    for (const team of [0, 1] as TeamId[]) {
      this.holding[team].push(
        ...planHoldingGrounds(this.nav, route.waypoints, this.map.size, team),
      );
    }
  }

  /**
   * Which walkable landmass a tile belongs to; -1 for water, cliff or rock.
   *
   * Two points with different labels have no ground route between them at any
   * price. Ordering a soldier to the far side of a strait makes it walk to the
   * nearest beach and stop, and a dozen of them do it at the same beach — the
   * clumps of troops standing at the waterline were all of them failing the
   * same impossible order. Labelled once, so the check is a comparison.
   */
  groundRegion(gx: number, gy: number): number {
    const x = Math.round(gx);
    const y = Math.round(gy);
    if (x < 0 || y < 0 || x >= this.map.size || y >= this.map.size) return -1;
    return this.regions[y * this.map.size + x];
  }

  /**
   * Is this a scrap of ground too small to be worth stranding a unit on?
   *
   * Now that regions honour cliffs, a ledge above a ridge is its own region of a
   * few dozen tiles. That is not an island anybody meant to fight over — it is
   * somewhere a unit can get to and never leave.
   */
  isGroundPocket(gx: number, gy: number): boolean {
    const region = this.groundRegion(gx, gy);
    if (region < 0) return false;
    const size = this.regionSizes[region] ?? 0;
    return size > 0 && size < POCKET_TILES;
  }

  /**
   * Would putting a solid footprint here cut the two bases apart?
   *
   * The one invariant a fortification must not break. A continuous barrier gets a
   * gate every six tiles, which keeps a line across open ground permeable — but a
   * map whose only route is a three-tile ford can be walled shut between two
   * gates, and then neither army can reach the other for the rest of the match.
   * Observed: a board that started crossable, was sealed by its own defences, and
   * spent forty minutes with both sides at zero research because neither could
   * walk to a capture point.
   *
   * A full flood of the grid, run only when a side is about to raise something
   * solid — a few times a minute, against a 9,216-tile board.
   */
  wouldSeverRoute(gx: number, gy: number, fw: number, fh: number): boolean {
    const a = this.homePosition(0);
    const b = this.homePosition(1);
    const size = this.map.size;
    const start = this.nav.nearestPassable(Math.round(a.gx), Math.round(a.gy), MoveClass.Ground, 20);
    const goal = this.nav.nearestPassable(Math.round(b.gx), Math.round(b.gy), MoveClass.Ground, 20);
    if (!start || !goal) return false;

    // The footprint, treated as solid for the duration of the test.
    const blocked = (x: number, y: number): boolean =>
      x >= gx && x < gx + fw && y >= gy && y < gy + fh;
    if (blocked(start.x, start.y) || blocked(goal.x, goal.y)) return true;

    const seen = new Uint8Array(size * size);
    const queue: number[] = [start.x, start.y];
    seen[start.y * size + start.x] = 1;

    for (let head = 0; head < queue.length; head += 2) {
      const x = queue[head];
      const y = queue[head + 1];
      if (x === goal.x && y === goal.y) return false;
      for (const [dx, dy] of REGION_STEPS) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
        if (seen[ny * size + nx] || blocked(nx, ny)) continue;
        if (!this.nav.stepAllowed(x, y, nx, ny, MoveClass.Ground)) continue;
        seen[ny * size + nx] = 1;
        queue.push(nx, ny);
      }
    }
    return true;
  }

  /** Region sizes, for anything that wants to reason about the map's shape. */
  groundRegionSize(gx: number, gy: number): number {
    const region = this.groundRegion(gx, gy);
    return region < 0 ? 0 : this.regionSizes[region] ?? 0;
  }

  /**
   * The nearest tile belonging to a bigger region than the one at (gx, gy) —
   * the way off a ledge, for the recovery in `Unit.unstick`.
   */
  nearestOpenGround(
    gx: number, gy: number, moveClass: MoveClass, maxRadius = 8,
  ): { x: number; y: number } | null {
    const here = this.groundRegion(gx, gy);
    const mine = here < 0 ? 0 : this.regionSizes[here] ?? 0;
    for (let r = 1; r <= maxRadius; r++) {
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
          const x = gx + dx;
          const y = gy + dy;
          if (!this.nav.passable(x, y, moveClass)) continue;
          const region = this.groundRegion(x, y);
          if (region < 0 || region === here) continue;
          if ((this.regionSizes[region] ?? 0) <= mine) continue;
          return { x, y };
        }
      }
    }
    return null;
  }

  /** Can a walking unit get from here to there at all? */
  sameLandmass(ax: number, ay: number, bx: number, by: number): boolean {
    const from = this.groundRegion(ax, ay);
    const to = this.groundRegion(bx, by);
    // Unlabelled ground (a unit standing on a bridge tile, say) is not a
    // reason to refuse an order — only a definite mismatch is.
    if (from < 0 || to < 0) return true;
    return from === to;
  }

  /** Flood fill the walkable tiles into connected regions. */
  /**
   * Re-label the map after construction or demolition changed its shape.
   *
   * Debounced rather than immediate: a build order can raise a dozen wall
   * segments in the same second, and one flood of the whole grid answers for all
   * of them. Half a second is far inside the officers' 1.5-second command cycle,
   * so nothing ever acts on a stale answer.
   */
  private relabelIfDirty(dt: number): void {
    if (!this.regionsDirty) return;
    this.regionRelabelIn -= dt;
    if (this.regionRelabelIn > 0) return;
    this.regionsDirty = false;
    this.regionRelabelIn = REGION_RELABEL_DEBOUNCE;
    this.labelRegions();
  }

  private labelRegions(): void {
    const size = this.map.size;
    this.regions = new Int32Array(size * size).fill(-1);
    this.regionSizes = [];
    const queue: number[] = [];
    let next = 0;

    for (let start = 0; start < this.regions.length; start++) {
      if (this.regions[start] !== -1) continue;
      const sx = start % size;
      const sy = (start / size) | 0;
      if (!this.nav.passable(sx, sy, MoveClass.Ground)) continue;

      const label = next++;
      this.regions[start] = label;
      let tiles = 1;
      queue.length = 0;
      queue.push(sx, sy);

      for (let head = 0; head < queue.length; head += 2) {
        const x = queue[head];
        const y = queue[head + 1];
        for (const [dx, dy] of REGION_STEPS) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
          const at = ny * size + nx;
          if (this.regions[at] !== -1) continue;
          /*
           * The pathfinder's own step rule, cliffs included.
           *
           * This flood used to test passability alone, so a ridge that A* will
           * not climb did not divide a region — and `sameLandmass` therefore
           * reported ground as reachable that no unit could ever walk to. Every
           * consumer trusted it: troops were assigned to operations across a
           * cliff, marched to the high ground, failed to path onward, and stood
           * there for the rest of the match.
           */
          if (!this.nav.stepAllowed(x, y, nx, ny, MoveClass.Ground)) continue;
          this.regions[at] = label;
          tiles++;
          queue.push(nx, ny);
        }
      }
      this.regionSizes[label] = tiles;
    }
  }

  /** Refresh the structure index and the presence flags; once a tick. */
  private indexSides(): void {
    const cols = this.presenceCols;
    for (const team of [0, 1] as TeamId[]) {
      this.structureHash[team].rebuild(this.structures[team]);
      const flags = this.presence[team];
      flags.fill(0);
      for (const unit of this.units[team]) {
        if (!unit.alive) continue;
        const cx = Math.min(cols - 1, Math.max(0, (unit.gx / PRESENCE_CELL) | 0));
        const cy = Math.min(cols - 1, Math.max(0, (unit.gy / PRESENCE_CELL) | 0));
        flags[cy * cols + cx] = 1;
      }
      for (const structure of this.structures[team]) {
        if (!structure.alive) continue;
        const cx = Math.min(cols - 1, Math.max(0, (structure.centreX / PRESENCE_CELL) | 0));
        const cy = Math.min(cols - 1, Math.max(0, (structure.centreY / PRESENCE_CELL) | 0));
        flags[cy * cols + cx] = 1;
      }
    }
  }

  /**
   * Could anything hostile to `team` be within `radius` tiles of a point?
   *
   * Conservative by construction: it answers for whole cells, so "no" is
   * certain and "yes" only means it is worth looking properly. Nothing may use
   * a yes as a sighting.
   */
  hostileNear(team: TeamId, gx: number, gy: number, radius: number): boolean {
    const cols = this.presenceCols;
    const flags = this.presence[enemyOf(team)];
    const x0 = Math.max(0, ((gx - radius) / PRESENCE_CELL) | 0);
    const x1 = Math.min(cols - 1, ((gx + radius) / PRESENCE_CELL) | 0);
    const y0 = Math.max(0, ((gy - radius) / PRESENCE_CELL) | 0);
    const y1 = Math.min(cols - 1, ((gy + radius) / PRESENCE_CELL) | 0);
    for (let cy = y0; cy <= y1; cy++) {
      const row = cy * cols;
      for (let cx = x0; cx <= x1; cx++) if (flags[row + cx] !== 0) return true;
    }
    return false;
  }

  /** Ground this side should hold, best first. */
  holdingGrounds(team: TeamId): readonly HoldingGround[] {
    return this.holding[team];
  }

  /** The crossing nearest a point, for siting defences and objectives. */
  nearestChokepoint(gx: number, gy: number): Chokepoint | null {
    let best: Chokepoint | null = null;
    let bestD2 = Infinity;
    for (const point of this.chokepoints) {
      const d2 = dist2(gx, gy, point.gx, point.gy);
      if (d2 < bestD2) { bestD2 = d2; best = point; }
    }
    return best;
  }

  /** Place the neutral capture points and add them to the render layers. */
  /**
   * Can a ground unit still walk from one spawn to the other?
   *
   * Uses the pathfinder's own rules — eight-way, no corner cutting, structure
   * occupancy included — because a connectivity answer computed under looser
   * rules than the units actually move by is worse than no answer at all.
   */
  /**
   * Flatten and clear a pad for a capture point that had nowhere to stand.
   *
   * The last resort in outpost seeding. Searches outward for somewhere far enough
   * from both bases and from the other outposts, then makes that ground fit to
   * build on — levelled, drained and cleared, the same treatment the two spawn
   * areas get from the map generator.
   */
  levelOutpostPad(ox: number, oy: number): { gx: number; gy: number } | null {
    const size = this.map.size;
    const homes = [this.homePosition(0), this.homePosition(1)];

    for (let radius = 0; radius <= 30; radius++) {
      const samples = radius === 0 ? 1 : Math.max(8, radius * 4);
      for (let i = 0; i < samples; i++) {
        const angle = (i / samples) * Math.PI * 2 + radius * 0.5;
        const gx = Math.round(ox + Math.cos(angle) * radius);
        const gy = Math.round(oy + Math.sin(angle) * radius);
        if (gx < 3 || gy < 3 || gx + OUTPOST_SIZE >= size - 3 || gy + OUTPOST_SIZE >= size - 3) {
          continue;
        }
        // Fair to both sides, and not on top of another capture point.
        if (homes.some((h) => dist2(gx, gy, h.gx, h.gy) < 18 * 18)) continue;
        if (this.outposts.some((o) => dist2(gx, gy, o.gx, o.gy) < 14 * 14)) continue;
        // Never over an existing footprint — that is a different kind of broken.
        let occupied = false;
        for (let y = gy; y < gy + OUTPOST_SIZE && !occupied; y++) {
          for (let x = gx; x < gx + OUTPOST_SIZE; x++) {
            if (this.nav.occupantAt(x, y) !== 0) { occupied = true; break; }
          }
        }
        if (occupied) continue;

        this.map.levelPad(gx, gy, OUTPOST_SIZE);
        return { gx, gy };
      }
    }
    return null;
  }

  groundRouteBetweenBases(): boolean {
    const size = this.map.size;
    const [a, b] = this.map.spawns;
    if (!a || !b) return true;

    const from = this.nav.nearestPassable(a.gx, a.gy, MoveClass.Ground, 20);
    const goal = this.nav.nearestPassable(b.gx, b.gy, MoveClass.Ground, 20);
    if (!from || !goal) return false;

    const open = (x: number, y: number): boolean =>
      x >= 0 && y >= 0 && x < size && y < size
      && this.nav.passable(x, y, MoveClass.Ground);

    const seen = new Uint8Array(size * size);
    const queue: number[] = [from.x, from.y];
    seen[from.y * size + from.x] = 1;

    for (let head = 0; head < queue.length; head += 2) {
      const x = queue[head];
      const y = queue[head + 1];
      if (x === goal.x && y === goal.y) return true;
      for (const [dx, dy] of NEIGHBOURS) {
        const nx = x + dx;
        const ny = y + dy;
        if (!open(nx, ny) || seen[ny * size + nx]) continue;
        // Matches the A* rule: a diagonal needs both orthogonals open.
        if (dx !== 0 && dy !== 0 && (!open(x + dx, y) || !open(x, y + dy))) continue;
        seen[ny * size + nx] = 1;
        queue.push(nx, ny);
      }
    }
    return false;
  }

  /** Undo an outpost placement that turned out to wall the map in half. */
  removeOutpost(outpost: ResearchOutpost): void {
    const at = this.outposts.indexOf(outpost);
    if (at >= 0) this.outposts.splice(at, 1);
    const sortableAt = this.sortables.indexOf(outpost);
    if (sortableAt >= 0) this.sortables.splice(sortableAt, 1);
    this.nav.release(outpost.gx, outpost.gy, OUTPOST_SIZE, OUTPOST_SIZE);
    outpost.view.removeFromParent();
  }

  spawnOutpost(gx: number, gy: number, kind: SiteKind = SiteKind.Research, name = ''): ResearchOutpost {
    const outpost = new ResearchOutpost(
      this.outposts.length + 1, gx, gy, this.sprites.spritesFor(SITE_INFO[kind].building),
      kind, name,
    );
    outpost.groundElevation = this.map.elevationAt(gx, gy);
    this.outposts.push(outpost);
    this.entityLayer.addChild(outpost.view);
    this.sortables.push(outpost);
    this.nav.occupy(gx, gy, OUTPOST_SIZE, OUTPOST_SIZE, 900000 + outpost.id, false);
    return outpost;
  }

  /** Remove dead entities and their display objects. */
  private reap(): void {
    for (const team of [0, 1] as TeamId[]) {
      const units = this.units[team];
      for (let i = units.length - 1; i >= 0; i--) {
        const unit = units[i];
        if (unit.alive) continue;
        this.paths.cancel(unit.id);
        this.byId.delete(unit.id);
        this.removeSortable(unit);
        unit.dispose();
        units[i] = units[units.length - 1];
        units.pop();
      }

      const structures = this.structures[team];
      for (let i = structures.length - 1; i >= 0; i--) {
        const s = structures[i];
        if (s.alive) continue;
        this.byId.delete(s.id);
        this.removeSortable(s);
        s.dispose();
        structures[i] = structures[structures.length - 1];
        structures.pop();
      }
    }
  }

  private removeSortable(entity: SimEntity): void {
    const list = entity.isAirborne ? this.airSortables : this.sortables;
    const idx = list.findIndex((s) => s === (entity as unknown as Sortable));
    if (idx >= 0) {
      list[idx] = list[list.length - 1];
      list.pop();
    }
  }

  /**
   * A team is beaten when its last headquarters falls.
   *
   * The rule used to require total annihilation — no structures *and* no units —
   * which in practice never fired: one surviving scout parked in a map corner
   * kept an otherwise dead faction technically alive, so matches simply had no
   * ending. The headquarters is also the right beat to finish on, since it is
   * the shot everything else has been building toward.
   */
  /**
   * How far the war has escalated: 0 while it is normal, 1 once it is total.
   *
   * Both commanders read this and progressively stop banking coins, stop
   * building defences and commit to attacks earlier, so a long match tips
   * itself toward a decision instead of settling into a rebuild race.
   */
  /**
   * True once both commanders have been told to finish it.
   *
   * Read by the economy, by production, and by the officer corps. See
   * `TOTAL_WAR_AT` for why it exists and what it deliberately does not do.
   */
  get totalWar(): boolean {
    return this.winner === null && this.elapsed >= TOTAL_WAR_AT;
  }

  /**
   * What both economies are producing, relative to normal: the arc of the war.
   *
   * Flat until twenty minutes, doubled from there, then decaying from forty
   * toward a floor as the war exhausts itself. The last stage is the only thing
   * that reliably settles an open-ground stalemate — two sides with unlimited
   * output replace losses forever and neither can be beaten, whereas two sides
   * running dry are decided by whoever has more left on the field.
   *
   * Symmetric, so it favours nobody, and it never touches anyone's health.
   */
  get outputScale(): number {
    if (this.elapsed < TOTAL_WAR_AT) return 1;
    if (this.elapsed < EXHAUSTION_AT) return TOTAL_WAR_INCOME;
    const spent = Math.min(1, (this.elapsed - EXHAUSTION_AT) / EXHAUSTION_SPAN);
    return TOTAL_WAR_INCOME * (1 - spent) + EXHAUSTION_FLOOR * spent;
  }

  /** True once the war is consuming more than it can replace. */
  get exhausted(): boolean {
    return this.winner === null && this.elapsed >= EXHAUSTION_AT;
  }

  get escalation(): number {
    const span = ESCALATION_FULL - ESCALATION_START;
    return Math.max(0, Math.min(1, (this.elapsed - ESCALATION_START) / span));
  }

  /**
   * Announce the war going total. Nothing here touches anyone's health.
   *
   * An earlier version burned both headquarters down on a timer so a match
   * could not fail to end. That is not a war fought to a conclusion, it is a
   * rule overriding one, so it is gone — a match is settled by the two armies
   * or it is not settled. Escalation now only changes what the commanders
   * choose to do: stop banking, stop garrisoning, commit sooner.
   */
  private applyEscalation(): void {
    if (this.winner !== null || this.announcedTotalWar) return;
    if (this.escalation <= 0) return;

    this.announcedTotalWar = true;
    this.battleLog.emit({
      kind: 'escalation', at: this.elapsed, phase: 'total-war',
      gx: this.map.size / 2, gy: this.map.size / 2,
    });
  }

  private announcedTotalWar = false;
  /** Flips every tick so neither side permanently shoots first. */
  private tickParity = 0;
  private readonly holding: [HoldingGround[], HoldingGround[]] = [[], []];
  private regions = new Int32Array(0);
  /** Tile count per region label, so a pocket can be told from a landmass. */
  private regionSizes: number[] = [];
  /**
   * Set whenever a blocking footprint appears or is destroyed.
   *
   * Regions used to be labelled once, during terrain analysis, and never again —
   * so the first wall built across a crossing left every reachability answer in
   * the simulation permanently wrong. `sameLandmass` would keep reporting a
   * route that no longer existed, troops would be sent down it, and they would
   * stand at the wall for the rest of the match. Precisely the failure that
   * cliffs used to cause, arriving instead by construction.
   */
  private regionsDirty = false;
  private regionRelabelIn = 0;

  /**
   * The wasteland, spreading behind the shockwave.
   *
   * Called on every page — authoritative and replicating alike — because the
   * terrain is not streamed and does not need to be. Both sides run the same
   * deterministic conversion from the same radius, exactly the trade the ground
   * wear already makes, and the map is fifty thousand tiles that would otherwise
   * have to cross the wire.
   */
  convertGround(run: WorldEndRun): void {
    this.conversion.begin(run.gx, run.gy);
    this.conversion.advance(run.conversionRadius);
  }

  /**
   * Take everything the shockwave has reached off the map.
   *
   * **Authoritative only.** A replicating page learns what died from the
   * snapshot like it learns everything else; running this there as well would
   * be a client deciding the fate of entities it does not own.
   *
   * In wavefront order, because the radius grows across four seconds and this is
   * called every tick with the current one. That ordering is not decoration: it
   * is what makes the destruction readable as a rolling front, and it is also
   * what keeps the frame budget survivable — a few dozen entities released per
   * tick instead of every entity in the match released on one.
   *
   * No shields, no IRON WALL, no invulnerability, no `strikeFloor`, no
   * "resisted" outcome, and no exceptions — see `SimEntity.annihilate` for why
   * the exemption is safe.
   */
  annihilate(gx: number, gy: number, radius: number): void {
    const r2 = radius * radius;
    for (const team of [0, 1] as TeamId[]) {
      for (const unit of this.units[team]) {
        if (!unit.alive) continue;
        if (dist2(unit.gx, unit.gy, gx, gy) <= r2) unit.annihilate(this);
      }
      for (const s of this.structures[team]) {
        if (!s.alive) continue;
        // Measured from the building's centre rather than its corner, so a
        // headquarters is not taken by a ring that has only touched its edge.
        if (dist2(s.centreX, s.centreY, gx, gy) <= r2) {
          const building = s.asBuilding();
          s.annihilate(this);
          // Headquarters cook off as their stores go up. The one secondary
          // explosion in the sequence that is earned rather than decorative.
          if (building?.isHeadquarters === true) {
            for (let i = 0; i < 4; i++) {
              this.effects.spawnCookOff(
                s.centreX + this.rng.range(-2, 2), s.centreY + this.rng.range(-2, 2), 0,
              );
            }
            this.camera.reportImpact(s.centreX, s.centreY, 6);
          }
        }
      }
    }
  }

  /**
   * Stop anything from being built, anywhere, ever again.
   *
   * Called at the flash rather than at the end of the wave, and the half second
   * between those two is exactly why: a factory whose build completes while the
   * shockwave is crossing the map would put a fresh tank on a board that is
   * being annihilated, a second after the thing that built it stopped existing.
   *
   * Queues are emptied rather than paused. There is no next match for them to
   * carry into — a gift's entitlement carries, an AI's build order does not.
   */
  haltProduction(): void {
    for (const team of [0, 1] as TeamId[]) {
      for (const s of this.structures[team]) {
        s.queue.length = 0;
        s.queueTimer = 0;
      }
    }
  }

  /**
   * Everything the shockwave does not reach by being a circle.
   *
   * The wave takes entities. This takes the rest of the world: the landmarks
   * that were built to be permanent, the buffs somebody paid for, the queues,
   * and any straggler the ring somehow missed. Called once, when the ring has
   * passed the furthest corner.
   *
   * The final sweep is belt and braces and it is deliberately unconditional: it
   * re-annihilates at infinite radius, so if any future change to the ring's
   * geometry ever left a unit standing in a corner, it dies here instead of
   * surviving the end of the world. The assertion below then has nothing to
   * report. That ordering matters — the check must be able to pass honestly
   * rather than by being run before the last thing is cleaned up.
   */
  scourEverything(): void {
    // Anything the ring did not reach. Infinite radius, no exceptions.
    this.annihilate(this.map.size / 2, this.map.size / 2, Number.POSITIVE_INFINITY);
    this.haltProduction();
    this.buffs.cancelAll();

    /*
     * The monuments go too, and that is the point of this tier sitting above
     * TITAN in the ladder.
     *
     * A fallen colossus leaves a named landmark that stands for the rest of the
     * match — that permanence is the whole of what 7,000 coins buys over 1,000.
     * Ending the world ends it. A monument still standing on black glass would
     * be the one object in the game claiming to have outlasted the map, and the
     * gift above it in the table would be selling less than the gift below.
     */
    this.monuments.clear();
    this.craters.clear();

    // Ceremonies mid-flight, so no page replays one over a dead map.
    this.musterRises.length = 0;
    this.musterReports[0] = null;
    this.musterReports[1] = null;
    this.spotlight = null;
    this.strike = null;
    this.setPiece = null;
    // Command decks, airborne wreckage and their operation weather end with the map too.
    this.skybridge = null;
    this.skybridgeHistory.length = 0;
    this.skybridgeCrashes.length = 0;
    this.skybridgeWrecks.length = 0;
  }

  /**
   * Prove the world actually ended.
   *
   * Not a diagnostic and not a log line: this is the acceptance test for the
   * whole feature, run against the live world at the moment the pass completes,
   * on the server that is authoritative for it. Every clause is one that has
   * silently been false at some point during this feature's construction — the
   * tile count in particular sat at 9,000 of 9,216 for a while, which looks
   * finished and is not.
   *
   * Returns the violations rather than throwing. A world that fails this is
   * already a bad enough day for whoever is watching; taking the process down
   * with it would end the broadcast rather than merely spoiling it, and the
   * caller logs loudly instead.
   */
  auditAnnihilation(): string[] {
    const problems: string[] = [];

    let living = 0;
    let standing = 0;
    let queued = 0;
    for (const team of [0, 1] as TeamId[]) {
      for (const unit of this.units[team]) if (unit.alive) living++;
      for (const s of this.structures[team]) {
        if (s.alive) standing++;
        queued += s.queue.length;
      }
    }
    if (living > 0) problems.push(`${living} unit(s) still alive`);
    if (standing > 0) problems.push(`${standing} structure(s) still standing`);
    if (queued > 0) problems.push(`${queued} item(s) still in production queues`);
    if (this.buffs.activeCount > 0) {
      problems.push(`${this.buffs.activeCount} buff(s) still running`);
    }
    if (this.monuments.list.length > 0) {
      problems.push(`${this.monuments.list.length} monument(s) still standing`);
    }

    const ground = this.conversion.audit();
    if (ground.missed > 0) {
      problems.push(`${ground.missed} of ${ground.total} tiles not converted`);
    }
    /*
     * The four corners, checked by name.
     *
     * Redundant with the count above, and kept anyway: stopping the wave at a
     * radius that only covers the inscribed circle leaves exactly four green
     * corners, it is the most likely way this feature breaks, and "216 tiles
     * missed" does not tell you *which* 216. This does.
     */
    const last = this.map.size - 1;
    for (const [x, y] of [[0, 0], [last, 0], [0, last], [last, last]] as const) {
      if (!isWasteland(this.map.biome[this.map.idx(x, y)] as Biome)) {
        problems.push(`corner ${x},${y} is untouched`);
      }
    }

    if (this.outcome !== 'no-result') problems.push(`outcome is "${this.outcome}"`);
    if (this.winner !== null) problems.push(`team ${this.winner} was declared the winner`);
    return problems;
  }

  /**
   * The match is over and nobody won it.
   *
   * Called once, by the world-end director. `winner` stays null forever, which
   * is the whole point: every readout that asks "who won" gets the honest answer
   * that the question does not apply. See {@link MatchOutcome}.
   */
  terminateWithNoResult(): void {
    if (this.outcome === 'no-result') return;
    this.outcome = 'no-result';
    this.winner = null;
    this.battleLog.emit({
      kind: 'victory', at: this.elapsed,
      gx: this.map.size / 2, gy: this.map.size / 2,
      // No winner. The banner reads `outcome` rather than this field, and the
      // one place that could not be given a null is given the sender's own
      // side, which the card never shows.
      winner: 0 as TeamId,
    });
  }

  /** True once the match is settled, however it was settled. */
  get settled(): boolean {
    return this.winner !== null || this.outcome === 'no-result';
  }

  private checkVictory(): void {
    if (this.winner !== null) return;
    /*
     * A world that is ending cannot be won.
     *
     * Both headquarters go inside the same second as the ring crosses them, and
     * without this the first one to fall would hand the other side a victory a
     * few frames before it was annihilated too. That is the exact failure this
     * whole outcome state exists to prevent: money buying a win.
     */
    if (this.worldEnd !== null || this.outcome === 'no-result') return;
    /*
     * A purchased fifty-second operation owns its own finish.
     *
     * The carpet can leave an HQ on its strike floor and the inserted ground
     * force can legitimately take the last hit before Wave 3 arrives. Letting
     * the normal victory path settle the match at that instant unloads the
     * world before the command platform exists: the buyer gets thirty-five
     * seconds of a fifty-second gift. Keep simulating the battle, but postpone
     * only the result check until the cinematic has handed control back. The
     * first ordinary tick after T+50 resolves the exact same missing-HQ result;
     * no health is restored and no side is protected from losing.
     */
    if (this.skybridge !== null
      && this.skybridge.phase !== 'complete'
      && this.skybridge.elapsed < SKYBRIDGE_CINEMATIC_SECONDS) return;
    // Neither side has a headquarters until the opening bases are seeded.
    if (this.elapsed < 1) return;

    for (const team of [0, 1] as TeamId[]) {
      const hasHq = this.structures[team].some((s) => s.asBuilding()?.isHeadquarters && s.alive);
      if (!hasHq) {
        this.winner = enemyOf(team);
        this.outcome = 'victory';
        const home = this.homePosition(team);
        this.battleLog.emit({
          kind: 'victory', at: this.elapsed, gx: home.gx, gy: home.gy,
          winner: this.winner,
        });
        this.heroes.recordSurvivors(this.allEntities(), this.elapsed);
        // A saucer still holding people when the war ends resolves nothing:
        // they are neither recovered nor counted. See `Saucer.finishAtMatchEnd`.
        for (const saucer of this.saucers()) saucer.finishAtMatchEnd(this);
        return;
      }
    }
  }

  // --- Render ----------------------------------------------------------------

  /**
   * Update sprite transforms and re-sort the depth layers.
   *
   * @param frameDt real seconds since the last frame, for presentation that
   *   runs on the clock the audience is watching rather than on simulation
   *   time — currently the tractor column's upward scroll, which must keep
   *   climbing at the same rate whatever the speed multiplier is set to.
   */
  syncViews(frameDt = 1 / 60): void {
    // Drawn from the live beam list every frame; see `BeamView`.
    this.beamView.render(this.beams.active, frameDt);
    this.syncViewsFor(this.camera.visibleGridBounds(6));
  }

  /**
   * Show exactly what one view can see, and nothing else.
   *
   * The camera's own pass uses this, and so does each half of the split
   * screen. The halves used to switch the whole world on instead — every chunk,
   * every unit, every building submitted, twice a frame — which was
   * merely wasteful on a 96-tile map and is not possible on a theatre: there is
   * no "all of the terrain" to switch on when it is streamed.
   */
  syncViewsFor(bounds: { x0: number; y0: number; x1: number; y1: number }): void {
    this.compactSortables();
    this.terrain.cull(bounds);

    for (const team of [0, 1] as TeamId[]) {
      for (const unit of this.units[team]) {
        unit.visible =
          unit.gx >= bounds.x0 && unit.gx <= bounds.x1 &&
          unit.gy >= bounds.y0 && unit.gy <= bounds.y1;
        if (unit.visible) unit.syncView();
      }
      for (const s of this.structures[team]) {
        s.visible =
          s.gx + s.fw >= bounds.x0 && s.gx <= bounds.x1 &&
          s.gy + s.fh >= bounds.y0 && s.gy <= bounds.y1;
        if (s.visible) s.syncView();
      }
    }

    // Outposts are sortables but live in neither per-team list, so without this
    // their transform was never written: they sat at world origin with depth
    // zero and were, in practice, invisible.
    for (const outpost of this.outposts) {
      outpost.visible =
        outpost.gx + OUTPOST_SIZE >= bounds.x0 && outpost.gx <= bounds.x1 &&
        outpost.gy + OUTPOST_SIZE >= bounds.y0 && outpost.gy <= bounds.y1;
      outpost.view.visible = outpost.visible;
      if (outpost.visible) outpost.syncView();
    }

    this.entitySorter.sort(this.sortables, this.entityLayer);
    this.airSorter.sort(this.airSortables, this.airLayer);
  }

  get teamNames(): readonly string[] {
    return TEAMS.map((t) => t.name);
  }

  get liveProjectiles(): number { return this.projectiles.liveCount; }
  get liveParticles(): number { return this.effects.liveCount; }
}
