/**
 * The wire format between the authoritative world and the pages watching it.
 *
 * The server runs the only simulation. Clients render what they are told and send
 * back nothing but intent, which is what makes the AI answer to one place and the
 * page logic collapse to "draw this".
 *
 * ## What is sent, and what is not
 *
 * Terrain is *not* sent. Map generation is deterministic from the seed, so a client
 * told the seed builds a byte-identical map locally — that is tens of thousands of
 * tiles saved per client per match.
 *
 * Entities are sent as flat arrays rather than objects with names. A hundred
 * riflemen do not need a hundred copies of the word `"rifleman"`, and JSON with
 * keys costs three to four times what the numbers do. Definitions are interned:
 * the first time a type appears it is sent once with an index, and after that only
 * the index travels.
 *
 * Effects — muzzle flashes, dust, explosions, tracers — are not sent either. They
 * are cosmetic, they are the highest-frequency thing in the game, and every one of
 * them can be produced client-side from a cause that is already on the wire: a
 * unit in `Attacking` state with a target id draws its own tracers, and an entity
 * that disappears between two snapshots explodes. Streaming a thousand particles a
 * second to say "there was a puff of smoke" is the wrong trade.
 *
 * ## What *is* sent beyond entities
 *
 * Everything the operator station draws that is not derivable from entity state:
 * the doctrine allocation, the live operations, the research ledger, the coin
 * ledger, the kill feed and the gift feed. These are small — a few hundred bytes
 * between them — and without them `/admin` becomes a worse page than it was, which
 * would make "one server" a downgrade rather than the point.
 */
import type { ReplayCue } from '../spectate/ReplayTape';
import type { TeamId } from '../core/Config';
import type { HeroEventKind, HeroKind } from '../systems/Heroes';
import type { BuffKind } from '../systems/Buffs';
import type { SkybridgeRun } from '../systems/Skybridge';
import type { CommandPlatformWire } from '../entities/CommandPlatform';

/** Which match the world is running, from what seed, and under whose control. */
export interface MatchInfo {
  readonly matchId: number;
  readonly seed: number;
  readonly mapSize: number;
  /** Terrain brief, so a client generates the same map the server did. */
  readonly prompt: string;
  /** Epoch milliseconds the match began. */
  readonly startedAt: number;
  /** Simulation seconds elapsed, for the clock and for late joiners. */
  readonly elapsed: number;
  readonly winner: TeamId | null;
  /**
   * How the match finished, or that it has not.
   *
   * Sent separately from `winner` rather than inferred from it, because the
   * inference is exactly the bug: a page that reads "no winner" as "still
   * running" would keep drawing a live match over a dead one, and a page that
   * reads it as a draw would put the wrong card on screen. Absent from older
   * servers, which is why it is optional and defaults to the honest reading.
   */
  readonly outcome?: 'running' | 'victory' | 'no-result';
  /** Seconds until the next match, once this one is settled. */
  readonly nextIn: number | null;
  /**
   * World control state, owned by the server and echoed to every page.
   *
   * This is the half of "one simulation" that a shared seed could never give:
   * speed and pause are properties of the world, so a page that changes them
   * changes them for everyone rather than drifting off on its own timeline.
   */
  readonly running: boolean;
  readonly speedIndex: number;
  /**
   * How many pages are attached to this world.
   *
   * Only the server can know it — a page can see its own socket and nothing
   * else — and it is the fact that explains the world's most surprising
   * behaviour: with nobody watching, the war stops. Optional, because a server
   * older than this field simply does not send it, and "unknown" must not be
   * shown as "nobody".
   */
  readonly viewers?: number;
}

/**
 * One entity, as ten numbers.
 *
 * Ordered so the fields that change every tick sit together, which keeps the JSON
 * compact and would let this become a typed array without reshaping anything.
 *
 *   [id, defIndex, team, x, y, facing, hpFraction, state, z, targetId,
 *    gifted, disabled, aimFacing]
 *
 * Positions carry one decimal place and facing two: a tile is 64 pixels, so a
 * tenth of a tile is six pixels of precision, which is under one pixel at the
 * zoom levels the broadcast uses. Sending full doubles triples the payload to say
 * nothing the viewer can see.
 *
 * `targetId` exists purely so the client can draw the shot. It is zero for
 * anything not currently engaging. `gifted` is a flag rather than a timestamp:
 * the client only needs to know whether to draw the badge right now, and a
 * single digit costs a fraction of what a clock would across four hundred rows.
 */
export type EntityRow = readonly [
  id: number, def: number, team: number,
  x: number, y: number, facing: number, hp: number, state: number,
  z: number, target: number,
  /** 1 while this unit is wearing a viewer's gift mark; 0 otherwise. */
  gifted: number,
  /**
   * Seconds of EMP lockout left, or 0.
   *
   * Streamed rather than reconstructed, unlike the tracers and the summons. A
   * watching page has no way to derive it — the pulse that caused it resolved in
   * the one world that runs combat — and without it the entire FREEZE effect is
   * invisible on the broadcast, which is the only place it is meant to be seen.
   * One rounded number on a unit that is almost never disabled.
   */
  disabled?: number,
  /**
   * Independent turret/weapon bearing. Appended so a new page can still read
   * the first twelve fields from an older world server without shifting them.
   * Omitted by older servers; clients then fall back to hull facing.
   */
  aimFacing?: number,
  /**
   * Who paid for this unit, as an index into `donors` plus one. 0 for nobody.
   *
   * An index rather than the name, for the same reason `def` is an index: one
   * viewer's horde is forty units and forty copies of their handle every tenth
   * of a second is forty copies too many. The table only grows and a page that
   * has seen it once keeps it for the match.
   *
   * Distinct from `gifted`, which is the fourteen-second badge. This one lasts
   * as long as the unit does, and it is what the broadcast camera reads —
   * without it a replicating page can only see a gift while its badge is lit,
   * which is what the lower half spent most of every match unable to do. See
   * `SimEntity.boughtBy`.
   */
  boughtBy?: number,
  /**
   * 1 while this entity is permanently ruined by a BLACKOUT pulse; 0 otherwise.
   *
   * A flag rather than the timestamp, and unlike the lockout beside it this one
   * never goes back to 0 — so a page that joins an hour late still sees which
   * machines the barrage took, which is the only thing the tier leaves behind.
   * The page dates it from when it first saw the flag, which is right for the
   * violent opening seconds and harmless afterwards. See `SimEntity.friedAt`.
   */
  fried?: number,
  /** Seconds of tactical retreat smoke left, or 0. Appended for wire compatibility. */
  screened?: number,
];

/** Persistent metadata only for named commanders; ordinary units cost no bytes. */
export type HeroRow = readonly [
  entityId: number, kind: HeroKind, donor: string, serial: number,
  spawnedAt: number, kills: number, damage: number, structures: number,
  /**
   * Credits the hero's kills have paid its side. Only the golden tank earns
   * any. Appended for wire compatibility; an older server's rows read as 0.
   */
  bounty?: number,
];

/** Bounded lifecycle/results stream, including rows whose entity no longer exists. */
export type HeroEventRow = readonly [
  seq: number, type: HeroEventKind, at: number, team: number,
  entityId: number | null, heroKind: HeroKind, donor: string, serial: number | null,
  kills: number, damage: number, structures: number, survival: number,
];

/** One paid buff contribution; unlike remaining-time inference this includes MAX HELD. */
export type BuffEventRow = readonly [
  seq: number, kind: BuffKind, team: number, donor: string, at: number,
  remaining: number, added: number,
  extended: number, maxed: number, maxHeld: number,
  contributorCount: number, repeatCount: number,
];

/** A structure. Build progress matters; facing does not. */
export type StructureRow = readonly [
  id: number, def: number, team: number,
  x: number, y: number, hp: number, progress: number, state: number,
  /**
   * 1 while this building is permanently ruined by a BLACKOUT pulse.
   *
   * Appended for wire compatibility, and it matters more here than on a unit: a
   * fried barracks stops producing for the rest of the match, so a page that
   * could not see the flag would draw a working factory that never builds
   * anything and have no way to explain it.
   */
  fried?: number,
];

/** Sparse state for actual unit producers; `unitDef` is -1 while idle. */
export type ProducerRow = readonly [
  producerId: number, team: number, operational: number, active: number,
  queueDepth: number, progress: number, unitDef: number,
];

/** A real produced entity, retained briefly after it leaves the queue. */
export type ProductionEventRow = readonly [
  seq: number, at: number, team: number, producerId: number,
  entityId: number, unitDef: number, overclockRunId: number | null,
];

/** Active/final OVERCLOCK accounting; breakdown rows are `[unitDef, count]`. */
export type OverclockRunRow = readonly [
  runId: number, team: number, startedAt: number, endedAt: number | null,
  active: number, latestDonor: string, contributorCount: number,
  unitsDeployed: number, savedBuildSeconds: number,
  breakdown: readonly (readonly [unitDef: number, count: number])[],
  /**
   * Units the run loaded into the queues itself, at no cost to the treasury.
   *
   * Appended for wire compatibility. Older servers omit it and a page then
   * shows the deployment count alone — which is what it used to show, and is
   * still true, just less complete. See `FLOOD_DEPTH`.
   */
  granted?: number,
];

/**
 * A live operation, for the strategy overlay, the minimap and the console.
 *
 * Members are sent as ids and capped: the overlay draws at most forty dots per
 * operation, so sending five hundred would be paying to transmit what is thrown
 * away on arrival.
 */
export interface OperationRow {
  readonly team: TeamId;
  readonly kind: number;
  readonly state: number;
  readonly gx: number;
  readonly gy: number;
  readonly stageX: number;
  readonly stageY: number;
  readonly isStatic: boolean;
  readonly wanted: number;
  readonly name: string;
  readonly rationale: string;
  /** Assigned unit ids, truncated. `size` is the true count. */
  readonly members: readonly number[];
  readonly size: number;
}

/** The research ledger, which the HUD bar and the console tech tree both read. */
export interface ResearchWire {
  readonly points: number;
  readonly spent: number;
  readonly yieldPerSecond: number;
  readonly completed: readonly string[];
  /** Tech id of the current project, or null. */
  readonly current: string | null;
  readonly progress: number;
}

/** Everything the HUD needs that is not an entity. */
export interface SideState {
  readonly coins: number;
  readonly income: number;
  readonly earned: number;
  readonly spent: number;
  readonly rigs: number;
  readonly units: number;
  readonly structures: number;
  readonly tier: number;
  readonly doctrine: readonly [number, number, number, number];
  readonly rationale: string | null;
  readonly advisorRound: number;
  readonly play: string | null;
  readonly posture: string;
  readonly wave: number;
  readonly armySize: number;
  readonly attackers: number;
  readonly target: string | null;
  readonly stance: string;
  readonly attackPattern: string;
  readonly research: ResearchWire;
  readonly outposts: number;
  /**
   * Timed advantages the audience has bought for this side.
   *
   * Streamed rather than recomputed, because a buff is a *fact about who paid* —
   * a replicating page has no way to know that a viewer sent Panther Paws nine
   * seconds ago, and the sender's name is the entire reason the gift sells.
   */
  readonly buffs: readonly {
    readonly kind: number;
    readonly label: string;
    readonly remaining: number;
    readonly donor: string;
    readonly age?: number;
    readonly contributorCount?: number;
  }[];

  /**
   * The march this side has running, if any.
   *
   * Streamed for the same reason the buffs are: the count is a fact about what
   * somebody paid for and how much of it has actually landed, and a watching
   * page has no way to derive either. It is also the one number on screen that
   * is a literal promise, so it comes from the world that placed the bodies
   * rather than from anything a client could get wrong.
   */
  readonly horde?: {
    readonly id: number;
    readonly deployed: number;
    readonly target: number;
    readonly donor: string;
    readonly gifts: number;
    readonly holding: boolean;
    readonly complete: boolean;
  } | null;

  /**
   * The muster this side has running, if any.
   *
   * Streamed for the same reason the march is, and one more. `stood` is what a
   * donor paid for; `lost` is the count of this side's dead, and the entire
   * RESURRECTION tier rests on that second number being *true* — it is the one
   * that admits how many are still gone. Neither is derivable on a page that
   * joined the broadcast partway through a match.
   */
  readonly muster?: {
    readonly id: number;
    readonly donor: string;
    readonly stood: number;
    readonly target: number;
    readonly inPlace: number;
    readonly atDropZone: number;
    readonly lost: number;
    readonly holding: boolean;
    readonly complete: boolean;
    readonly opening: boolean;
  } | null;

  /**
   * Everything this side has lost this match, whether or not a muster is on.
   *
   * Not part of the muster block, because it is not the muster's number: it is
   * the match's, and it has to already be right at the instant a gift arrives
   * rather than starting from whenever this page connected. Optional only for
   * older servers and fixtures, which read as nothing lost.
   */
  readonly lost?: number;
}

/** One line of the kill feed. */
export type KillRow = readonly [
  victim: string, victimTeam: number,
  killer: string | null, killerTeam: number | null, at: number,
];

/** The gift feed, so every page shows the same ticker and the same totals. */
export interface FeedState {
  readonly connected: boolean;
  /** True once any event has arrived from a test source rather than TikTok. */
  readonly simulated: boolean;
  readonly totalGifts: number;
  readonly pending: number;
  readonly contributed: readonly [number, number];
  /** Recent events as `[text, team, coins, epochMs]`. */
  readonly notices: readonly (readonly [string, number, number, number])[];
}

export interface WorldSnapshot {
  readonly type: 'snapshot';
  readonly match: MatchInfo;
  /** Definitions seen so far, indexed by the `def` field above. */
  readonly defs: readonly string[];
  /**
   * Donor handles seen so far, indexed by `boughtBy - 1`.
   *
   * Optional during wire migration: an older server sends no table and no
   * indices, and a page then falls back to the badge exactly as before.
   */
  readonly donors?: readonly string[];
  /**
   * The BLACKOUT barrage owning the broadcast, or null.
   *
   * Streamed whole rather than reconstructed: the aiming, the order of the four
   * strikes and the count each one ruined are all decided in the one world that
   * runs the simulation, and a watching page that guessed at any of them would
   * put a crosshair somewhere the pulse did not land. See `Blackout`.
   */
  readonly blackout?: {
    readonly id: number;
    readonly team: number;
    readonly donor: string;
    readonly phase: string;
    readonly index: number;
    readonly progress: number;
    readonly ruined: number;
    /** `[gx, gy, weight, ruined, fired]` per aim point. */
    readonly targets: readonly (readonly [number, number, number, number, number])[];
  } | null;
  readonly units: readonly EntityRow[];
  /** Sparse: one row per living named commander, never one per ordinary unit. */
  readonly heroes: readonly HeroRow[];
  readonly heroEvents: readonly HeroEventRow[];
  readonly structures: readonly StructureRow[];
  /** Optional during wire migration; older fixtures/servers simply show idle lines. */
  readonly producers?: readonly ProducerRow[];
  readonly productionEvents?: readonly ProductionEventRow[];
  readonly overclockRuns?: readonly OverclockRunRow[];
  /** Explicit contributions make capped gifts and reconnects observable. */
  readonly buffEvents?: readonly BuffEventRow[];
  readonly ops: readonly OperationRow[];
  readonly sides: readonly [SideState, SideState];
  readonly feed: FeedState;
  /** Held outposts as `[gx, gy, owner|-1, progress]`. */
  /**
   * gx, gy, owner (-1 for none), control, and — appended, so an older page
   * still reads the first four — the site kind. See `map/Theatre`.
   */
  readonly outposts: readonly (readonly [number, number, number, number, number?])[];
  /**
   * A strategic event the broadcast should be pointed at, or null.
   *
   * Streamed rather than inferred, because a replicating page cannot work this
   * out for itself: a silo going up and a rocket climbing are quiet, and the
   * director only ranks fighting. `until` is in simulation seconds.
   */
  readonly spotlight: {
    readonly gx: number; readonly gy: number;
    readonly fromX: number; readonly fromY: number;
    readonly team: number;
    readonly kind: 'missile' | 'orbital' | 'silo' | 'rocket' | 'gift';
    readonly startedAt: number;
    readonly until: number;
    /** Munition to follow once airborne; 0 during the countdown. */
    readonly entityId: number;
  } | null;
  readonly kills: readonly KillRow[];

  /**
   * Men who have just stood up, as `[entity id, gx, gy, when]`.
   *
   * The muster's ceremony, for the pages it is actually watched on. The ash
   * column and the hold before the figure appears are rebuilt client-side; only
   * *which unit* is a mustered one crosses the wire, because that is the single
   * fact a watching page cannot work out. `heavyGunner` arrives from two
   * different tiers and only one of them is this ceremony.
   */
  readonly risen?: readonly (readonly [id: number, gx: number, gy: number, at: number])[];

  /**
   * Monuments standing on the field, as
   * `[id, team, gx, gy, facing, serial, stoodFor, kills, fellAt, donor]`.
   *
   * Sent in full every snapshot rather than as a change feed, and that is
   * deliberate. There are at most eight, the client's `set` is idempotent by
   * id, and a landmark that is supposed to stand for the rest of the match must
   * survive a dropped frame, a reconnect and a viewer arriving an hour late —
   * none of which a one-shot event can promise. Eight rows against the several
   * hundred unit rows in the same payload is not a cost worth optimising.
   *
   * Every number on the plate travels rather than being recomputed, because it
   * describes a machine this page may never have seen alive.
   */
  /**
   * The mothership crossing overhead, or null for a clear sky.
   *
   * Streamed rather than reconstructed because it is a *shared* event: the
   * light level over the whole map is on it, and two pages a second apart on a
   * map-wide darkening reads as a rendering fault rather than as one enormous
   * thing passing over. A client cannot derive the phase — nothing it can see
   * implies it — and guessing would put the shadow's hard edge over different
   * tiles in each view.
   */
  readonly sky?: {
    readonly id: number;
    readonly team: number;
    readonly donor: string;
    readonly phase: number;
    readonly eclipse: number;
    readonly deployed: number;
    readonly baysOpened: number;
    readonly queued: number;
  } | null;

  /**
   * The orbital strike locked, counting down, or resolved — or null.
   *
   * Streamed for the sharpest reason of any of these fields: the countdown is
   * five seconds of digits drawn over a circle on the ground, and two pages
   * running their own clocks would show different numbers over the same tiles.
   * The result — kills, vehicles, and whether the strike floor held a
   * headquarters up — travels too, because it is a claim about what happened.
   */
  readonly rod?: {
    readonly id: number;
    readonly team: number;
    readonly donor: string;
    readonly gx: number;
    readonly gy: number;
    readonly radius: number;
    readonly phase: 'countdown' | 'impact' | 'complete';
    readonly countdown: number;
    readonly tighten: number;
    readonly kills: number;
    readonly vehicles: number;
    readonly heldAt: number | null;
    readonly queued: number;
  } | null;

  /**
   * The end of the world, or null.
   *
   * The most important field on this interface to get right, and the smallest.
   * A thirty-second scripted set piece has to be on the same *frame* on every
   * page — the countdown, the flash, the shockwave's radius, the mushroom's
   * rise and the moment the ground converts are all one shared event, and views
   * a second apart on it would be four different apocalypses.
   *
   * So the sequence is a pure function of one float and everything else is
   * derived: `at` is seconds since the launch was detected, and the phase, the
   * countdown digit, the wave radius, the conversion radius and the bloom all
   * fall out of it identically on every client. See `WorldEnd`. The terrain
   * conversion, the debris, the shadows and the anomalies are reconstructed from
   * this and the match seed rather than streamed — fifty thousand tiles are not
   * a thing to put on a wire.
   */
  readonly end?: {
    readonly id: number;
    readonly team: number;
    readonly donor: string;
    readonly at: number;
    readonly gx: number;
    readonly gy: number;
    /** Fixed at lock, from the map size, so the radii are reproducible. */
    readonly full: number;
    readonly speed: number;
    /** Gifts credited during the lock and owed to the next world. */
    readonly carried: number;
  } | null;

  /** Current SKYBRIDGE clock plus completed compact plans for late-join scars. */
  readonly skybridge?: SkybridgeRun | null;
  readonly skybridgeHistory?: readonly SkybridgeRun[];
  /** Support platforms remain ordinary unit rows; this carries their extra state. */
  readonly commandPlatforms?: readonly CommandPlatformWire[];
  readonly skybridgeCrashes?: readonly (readonly [
    runId: number, team: number, donor: string, gx: number, gy: number,
    z: number, vx: number, vy: number, vz: number, fell: number, facing: number,
  ])[];
  readonly skybridgeWrecks?: readonly (readonly [
    runId: number, team: number, donor: string, gx: number, gy: number,
    at: number, variant: number,
  ])[];

  /**
   * Capital ships on station, as
   * `[entityId, team, shield, escalation, kills, troopers, donor]`.
   *
   * Position, altitude and hull all arrive with the ordinary unit row — the ship
   * is a real entity and replicates like one — so this carries only what a unit
   * row has no field for. The donor is here because it is stencilled on the hull
   * and headlines the status panel, and a page that spawned the ship from a
   * snapshot has no other way to learn it.
   */
  readonly capitals?: readonly (readonly [
    id: number, team: number, shield: number, escalation: number,
    kills: number, troopers: number, donor: string,
    state: number, beamPhase: number, phaseAt: number,
    aimX: number, aimY: number, aimAngle: number, sweepAt: number,
    podOpen: number, doorOpen: number, troopOpen: number,
    drilling: number, tractorPhase: number, tractorId: number, converted: number,
  ])[];

  /**
   * Continuous Colossus power state, beside the ordinary entity row.
   *
   * The chassis still travels through `units`; this compact row carries only
   * the charged-lance, stomp and Aegis phases that cannot be inferred from
   * position or HP. Keeping the phase fractions authoritative means `/live`,
   * `/view` and `/admin` all draw the same anticipation frame.
   */
  readonly colossi?: readonly (readonly [
    id: number,
    lancePhase: number, lanceAt: number, aimX: number, aimY: number,
    stompPhase: number, stompAt: number, aegisFor: number,
    lances: number, stomps: number, aegises: number,
  ])[];

  /** Fresh Colossus releases as `[at, id, kind, a, b, c]`. */
  readonly colossusEvents?: readonly (readonly [
    at: number, id: number, kind: number, a: number, b: number, c: number,
  ])[];

  /**
   * Fresh Road Titan contact beats as `[at, id, kind, x, y, team]`.
   *
   * The complete victim arc is already in the ordinary unit row. These facts
   * make the nitro crack and both impact bursts happen once on every view.
   */
  readonly roadTitanEvents?: readonly (readonly [
    at: number, id: number, kind: number, a: number, b: number, c: number,
  ])[];

  /**
   * Discrete beats of a capital ship's behaviour, as `[at, id, kind, a, b, c]`.
   *
   * Everything *continuous* about the ship rides on the row above, where a page
   * can simply draw it — the beam's phase and aim, the doors, the drill, the
   * tractor. What cannot be derived from state is the instant something left the
   * ship, so a volley, a pod, a wing and a conversion travel as facts. Fresh
   * only: a page joining now must not replay a minute of old launches at once.
   * See `World.capitalEvents` and `CAPITAL_EVENT`.
   */
  readonly capitalEvents?: readonly (readonly [
    at: number, id: number, kind: number, a: number, b: number, c: number,
  ])[];

  /**
   * What a capital ship has said, as `[seq, at, team, line, sub]`.
   *
   * Sequence-numbered rather than time-filtered, so a page plays each callout
   * exactly once however many snapshots carry it — the same arrangement the buff
   * announcements use. `SHIELDS DOWN` in particular has to reach both sides, and
   * on the frame it happened rather than whenever a client noticed a bar empty.
   */
  readonly capitalCalls?: readonly (readonly [
    seq: number, at: number, team: number, line: string, sub: string,
  ])[];

  /**
   * Capital ships that came down, as `[team, gx, gy, kills, at, variant, donor]`.
   *
   * Sent whole rather than reconstructed, unlike the fall itself. The *crash* is
   * four seconds of animation every page computes from one event, but the wreck
   * it leaves is permanent — and a viewer who arrives twenty minutes into a
   * match should see the two hulls lying in the middle of the map, because they
   * are most of the story of what happened. A handful of small rows, sent for
   * the whole match, is the cheapest thing on this snapshot.
   */
  readonly derelicts?: readonly (readonly [
    team: number, gx: number, gy: number, kills: number,
    at: number, variant: number, donor: string,
  ])[];

  /**
   * Each saucer's hold and what it is doing, as
   * `[id, mode, slots, escapeLeft, ...captive kinds]`.
   *
   * ## Why the captives have to cross the wire
   *
   * Everything else about a saucer is already replicated, because it is an
   * ordinary unit — position, altitude, health, team, all of it. What is not is
   * the one thing the gift is *about*: who is inside. A watching page can
   * reconstruct a saucer flying but not a saucer carrying nine people, and a
   * dome drawn empty over a full ship is the broadcast contradicting the panel
   * beside it.
   *
   * ## Why only the kinds, not the units
   *
   * The dome draws a silhouette per captive, shaped by unit *type* — infantry
   * or vehicle — and the panel groups them by name. Neither needs the entity:
   * the men themselves are suspended on the authoritative page and do not exist
   * here at all. So each captive costs one small integer, and twelve of them
   * cost less than a single unit row.
   */
  readonly saucers?: readonly (readonly [
    id: number, mode: number, slots: number, escapeLeft: number,
    kills: number, donor: string, captives: readonly (readonly [number, string])[],
  ])[];

  /** Glassed ground, as `[id, team, gx, gy, serial, kills, at, donor]`. */
  readonly craters?: readonly (readonly [
    id: number, team: number, gx: number, gy: number,
    serial: number, kills: number, at: number, donor: string,
  ])[];

  readonly monuments?: readonly (readonly [
    id: number, team: number, gx: number, gy: number, facing: number,
    serial: number, stoodFor: number, kills: number, fellAt: number, donor: string,
  ])[];
}

/** A client asking the world for something. The only direction intent flows. */
/**
 * Anything the operator can change about the world carries the shared key, when
 * the server was started with one. See `--key` in `world-server.mjs`: a world
 * on a public address should not take restart or speed orders from strangers.
 */
export interface Keyed { key?: string }

export type ClientMessage =
  /** Put a gift into the world, from a viewer or from the operator's test panel. */
  | { type: 'gift'; giftName: string; coins: number; count: number; team: TeamId; sender: string; simulated?: boolean }
  /**
   * Operator control: start the next match, for everyone.
   *
   * An optional seed and size, so the settings panel's restart is a request to
   * the world rather than a private reload — which is what it used to be, and
   * which silently left the other pages on the previous match.
   */
  | ({ type: 'nextMatch'; seed?: number; mapSize?: number } & Keyed)
  /** Operator control: pause or resume the authoritative world. */
  | ({ type: 'setRunning'; running: boolean } & Keyed)
  /** Operator control: playback speed, as an index into `SPEED_MODES`. */
  | ({ type: 'setSpeed'; speedIndex: number } & Keyed)
  /** Operator control: let a settled match roll into the next one by itself. */
  | ({ type: 'setAutoNext'; autoNext: boolean } & Keyed)
  /**
   * Operator control: cut to a replay now, cooldown ignored.
   *
   * Replays are triggered by things blowing up, which makes them nearly
   * impossible to check on purpose. This asks the *world* for one so it lands
   * on every page at once, the same as one the war raised itself — a page that
   * played a replay of its own here would be reintroducing the very split this
   * protocol exists to remove.
   */
  | ({ type: 'forceReplay' } & Keyed);

/**
 * The instant replay, decided in one place and shown in all of them.
 *
 * Every page used to rank its own cues off its own tape and fire on its own
 * cooldown, so the same war produced a different replay on `/live` than on
 * `/admin` — or one and not the other — and the war carried on underneath at a
 * moment each page had picked for itself. The server picks now, and says when.
 *
 * Only the cue travels. Each page already holds a tape of the last ten seconds
 * it reconstructed from these snapshots, so it can cut the clip itself: sending
 * the footage would be sending back what the client just received.
 *
 * The world holds still between `replay` and `replayEnd` — see `replayHold` in
 * `world-server.mjs`. That is what stops the war from running on for the
 * fourteen seconds the audience spends looking at the past, which is what made
 * a replay look like time jumping backwards and then lurching forwards.
 */
export type ServerMessage =
  | WorldSnapshot
  | { type: 'match'; match: MatchInfo }
  | { type: 'replay'; cue: ReplayCue }
  | { type: 'replayEnd' };
