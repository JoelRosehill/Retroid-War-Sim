/**
 * A world rebuilt from what the server says is happening in it.
 *
 * The client holds a real `World` — real terrain generated from the shared seed,
 * real `Unit` and `Structure` objects, the real sprite, depth-sort and animation
 * pipeline — and never ticks the simulation. Positions, health and state arrive
 * over the socket; everything else is drawn from them.
 *
 * ## Interpolation
 *
 * Snapshots arrive at fifteen a second and the page draws sixty. Snapping to each
 * one makes every unit on the map judder four frames out of five, so entities are
 * moved smoothly from where they were to where the server says they are, over the
 * measured interval between snapshots. The interval is measured rather than
 * assumed because it is not constant: it varies with load, and it changes outright
 * when the operator changes speed.
 *
 * ## Effects
 *
 * Nothing cosmetic crosses the wire. Explosions come from noticing an entity that
 * was in the last snapshot and is not in this one; tracers, muzzle flashes and
 * shells come from units the server says are attacking, fired on the real cadence
 * of their own weapon definition. Ordnance is launched with its damage zeroed —
 * it is the same code path the simulation uses, drawing the same sprites with the
 * same trails and the same camera shake, but it cannot change anything, because
 * on this page nothing is allowed to change except by instruction.
 */
import type { SiteKind } from '../map/Theatre';
import { RNG } from '../core/RNG';
import { TEAMS, type TeamId } from '../core/Config';
import { UnitState, type SimEntity } from '../entities/SimEntity';
import { defOf, tryDefOf } from '../data/registry';
import { EntityKind, isBuilding, isDefense, type WeaponDef } from '../data/types';
import type { Structure } from '../entities/Structure';
import type { Unit } from '../entities/Unit';
import { SUMMON_CHARGE, SUMMON_COOLDOWN, SUMMON_FLICKER } from '../systems/ParticleSystem';
import { AIM_SECONDS } from '../entities/Marksman';
import type { World } from '../systems/World';
import { StreamedCommander } from './CommanderView';
import { BuffKind, type BuffAnnouncement, type BuffReport } from '../systems/Buffs';
import { GOLDEN_CANNON_FLASH, RAGE_TRACER, blendToward } from '../systems/CombatSystem';
import { ASH_HOLD } from '../live/MusterRelease';
import { HeroKind } from '../systems/Heroes';
import type { HeroEvent, HeroIdentity } from '../systems/Heroes';
import type {
  OverclockRunReport, ProducerView, ProductionCompleteEvent,
} from '../systems/ProductionSystem';
import { runFromWire } from '../systems/WorldEnd';
import { SAUCER_MODES, Saucer } from '../entities/Saucer';
import { GhostTank } from '../entities/GhostTank';
import type { BlackoutPhase } from '../systems/Blackout';
import { Mothership } from '../entities/Mothership';
import { Colossus, type ColossusWire } from '../entities/Colossus';
import { RoadTitan } from '../entities/RoadTitan';
import { CommandPlatform, type CommandPlatformWire } from '../entities/CommandPlatform';
import { skybridgeFromWire } from '../systems/Skybridge';
import type { FeedState, WorldSnapshot } from './Snapshot';

/** Clamp on the measured snapshot interval, in seconds. */
const MIN_INTERVAL = 0.03;
const MAX_INTERVAL = 0.4;
/** Beyond this the entity is teleported rather than slid — it was rebuilt, not moved. */
const TELEPORT_DISTANCE = 6;
/** Old contribution rows are state/history on reconnect, not fresh callouts. */
const BUFF_EVENT_FRESH_SECONDS = 4;
const PRODUCTION_EVENT_FRESH_SECONDS = 2;

interface Track {
  fromX: number; fromY: number; fromZ: number; fromFacing: number; fromAimFacing: number;
  toX: number; toY: number; toZ: number; toFacing: number; toAimFacing: number;
  /** Seconds since this leg started. */
  age: number;
}

interface DamageCue {
  unit: Unit;
  previousHp: number;
}

/** Is the target close enough for this weapon? Works for units and structures. */
/** Does this entity fight from a held position, aiming first? See `MarksmanUnit`. */
function isOverwatch(entity: SimEntity): boolean {
  return (entity.def as { overwatch?: boolean }).overwatch === true;
}

function inRange(shooter: SimEntity, weapon: WeaponDef, target: SimEntity): boolean {
  const dx = target.centreX - shooter.centreX;
  const dy = target.centreY - shooter.centreY;
  const reach = weapon.range + target.hitRadius;
  return dx * dx + dy * dy <= reach * reach;
}

/** Shortest signed angular difference, so facing never spins the long way round. */
function angleDelta(from: number, to: number): number {
  let delta = (to - from) % (Math.PI * 2);
  if (delta > Math.PI) delta -= Math.PI * 2;
  if (delta < -Math.PI) delta += Math.PI * 2;
  return delta;
}

export class WorldReplica {
  readonly commanders: [StreamedCommander, StreamedCommander] = [
    new StreamedCommander(0), new StreamedCommander(1),
  ];

  /** The gift feed as the server sees it. Null until the first snapshot. */
  feed: FeedState | null = null;
  /** Simulation seconds, taken from the server rather than counted here. */
  elapsed = 0;
  /** True once a snapshot has been applied. */
  ready = false;

  private readonly tracks = new Map<number, Track>();
  /** Seconds until each attacking unit's next round. Keyed by entity id. */
  private readonly reload = new Map<number, number>();
  /** Seconds until each burning vehicle's next puff. See the per-frame loop. */
  private readonly smoke = new Map<number, number>();
  private readonly seen = new Set<number>();
  /**
   * Units the server says stood up out of the ground this snapshot.
   *
   * Consumed when the unit is first seen, which is the moment its arrival is
   * played. See `WorldSnapshot.risen`.
   */
  private readonly risenIds = new Set<number>();
  /** Sparse authoritative hero rows, prepared before entities are reconciled. */
  private readonly heroById = new Map<number, HeroIdentity>();
  /** Surviving units whose authoritative health fell in the current snapshot. */
  private readonly damaged: DamageCue[] = [];
  private readonly rng = new RNG(0x9e3779b9);
  private interval = 1 / 15;
  private lastSnapshotAt = 0;
  private lastKillAt = -1;
  private lastBuffEventSeq = 0;
  private lastProductionEventSeq = 0;
  /**
   * Sim time each side last played an arrival on *this* page, and when the light
   * it started will break.
   *
   * The summon effect crosses no wire. It does not need to: a unit that turns up
   * already carrying the gift flag *is* the event, so every page reconstructs the
   * arrival from the snapshot it was going to receive anyway — the same bargain
   * the explosions and muzzle flashes here are built on.
   */
  private readonly lastSummon: [number, number] = [-99, -99];
  private readonly summonBurstAt: [number, number] = [-99, -99];

  constructor(private readonly world: World) {
    // This page decides nothing. See `World.spectating`.
    world.spectating = true;
  }

  /**
   * Take one snapshot and reconcile the world against it.
   *
   * Everything here is idempotent: applying the same snapshot twice produces the
   * same world, which is what makes a dropped or duplicated frame harmless.
   */
  apply(snapshot: WorldSnapshot): void {
    const now = performance.now();
    if (this.lastSnapshotAt > 0) {
      const measured = (now - this.lastSnapshotAt) / 1000;
      // Smoothed, because one late frame should not stretch every unit's motion.
      this.interval = Math.max(MIN_INTERVAL, Math.min(MAX_INTERVAL,
        this.interval * 0.7 + measured * 0.3));
    }
    this.lastSnapshotAt = now;

    this.elapsed = snapshot.match.elapsed;
    this.world.elapsed = snapshot.match.elapsed;
    this.world.winner = snapshot.match.winner;
    /*
     * How the match ended, taken rather than inferred.
     *
     * `winner === null` used to mean "still running", and now means one of two
     * things. Deriving it here would put a live victory banner over a dead map,
     * or a draw card over a match nobody drew. An older server that does not
     * send the field falls back to the reading that was true before it existed.
     */
    this.world.outcome = snapshot.match.outcome
      ?? (snapshot.match.winner !== null ? 'victory' : 'running');

    this.damaged.length = 0;
    /*
     * Loaded before entities are reconciled, because reconciling them is what
     * fires the deaths this answers. A row arriving after its own victim had
     * already been buried would draw nothing.
     */
    this.risenIds.clear();
    for (const [id] of snapshot.risen ?? []) this.risenIds.add(id);
    this.prepareHeroes(snapshot);
    this.applyHeroEvents(snapshot);
    this.applyUnits(snapshot);
    this.applyStructures(snapshot);
    this.applyProduction(snapshot);
    this.applyOutposts(snapshot);
    // Straight through: the camera cue is the server's decision, not this
    // page's, so every view cuts to the same launch at the same moment.
    this.world.spotlight = snapshot.spotlight
      ? { ...snapshot.spotlight, team: snapshot.spotlight.team as TeamId }
      : null;
    this.applyBuffEvents(snapshot);
    this.applyMonuments(snapshot);
    /*
     * Straight through, like the camera cue: the sky is the server's, so every
     * view is at the same point of the same crossing rather than each running
     * its own clock and drifting apart mid-eclipse.
     */
    this.world.setPiece = snapshot.sky
      ? { ...snapshot.sky, team: snapshot.sky.team as TeamId }
      : null;
    this.world.strike = snapshot.rod
      ? { ...snapshot.rod, team: snapshot.rod.team as TeamId }
      : null;
    /*
     * The apocalypse: one float, rebuilt into the whole sequence.
     *
     * `runFromWire` is the same arithmetic the authoritative director runs, so
     * this page is on the same frame of the same thirty-second set piece as
     * every other one rather than stepping a clock of its own. Everything the
     * sequence draws — the countdown digit, the flash, the ring, the ground
     * converting behind it — comes out of that number. See `WorldEnd`.
     */
    this.world.worldEnd = snapshot.end
      ? runFromWire({ ...snapshot.end, team: snapshot.end.team as TeamId })
      : null;
    this.world.skybridge = snapshot.skybridge
      ? skybridgeFromWire({ ...snapshot.skybridge, team: snapshot.skybridge.team as TeamId })
      : null;
    this.world.skybridgeHistory.length = 0;
    for (const run of snapshot.skybridgeHistory ?? []) {
      this.world.skybridgeHistory.push(
        skybridgeFromWire({ ...run, team: run.team as TeamId }),
      );
    }
    this.applySkybridge(snapshot);
    this.applyCapitals(snapshot);
    this.applyBlackout(snapshot);
    this.applyColossi(snapshot);
    this.applyRoadTitans(snapshot);
    this.applySides(snapshot);
    this.applyDamageFeedback();
    this.applyKills(snapshot);
    this.feed = snapshot.feed;
    this.ready = true;
  }

  /**
   * The two things about a capital ship a unit row cannot carry.
   *
   * Its shield, because no other unit has one, and its donor, because a page
   * that spawned the ship from the wire has no other way to learn whose name is
   * on the hull. Everything else — where it is, how high, how much hull is left,
   * whether it is still alive — comes through the ordinary entity path, because
   * the ship is an ordinary entity.
   */
  /**
   * The barrage, copied off the wire and played.
   *
   * Nothing here is decided: the four aim points, which one is live, and what
   * each ruined are all settled by the world running the war. What this page
   * adds is the *pulse* — the flash and the sparks when a target first reads
   * as fired — because effects are page-local everywhere in this codebase and
   * streaming a particle burst would be the one exception.
   */
  private applyBlackout(snapshot: WorldSnapshot): void {
    const wire = snapshot.blackout ?? null;
    if (!wire) {
      this.world.blackout.adopt(null);
      this.blackoutFired.clear();
      return;
    }
    const targets = wire.targets.map(([gx, gy, weight, ruined, fired]) => ({
      gx, gy, weight, ruined, fired: fired === 1,
    }));
    this.world.blackout.adopt({
      id: wire.id,
      team: wire.team as TeamId,
      donor: wire.donor,
      phase: wire.phase as BlackoutPhase,
      index: wire.index,
      progress: wire.progress,
      targets,
      ruined: wire.ruined,
    });

    if (!this.ready) return;
    for (let i = 0; i < targets.length; i++) {
      const target = targets[i];
      const key = `${wire.id}:${i}`;
      if (!target.fired || this.blackoutFired.has(key)) continue;
      this.blackoutFired.add(key);
      this.world.replicaBlackoutPulse(
        target.gx, target.gy, wire.team as TeamId, target.ruined,
      );
    }
  }

  /** Aim points whose pulse this page has already played. See `applyBlackout`. */
  private readonly blackoutFired = new Set<string>();

  private applyCapitals(snapshot: WorldSnapshot): void {
    /*
     * The saucers' holds, rebuilt from the wire.
     *
     * The captives are *not* units on this page — they were suspended on the
     * one running the war and were never streamed — so they are rebuilt as the
     * dome's own records: a kind and a name, which is all the silhouettes and
     * the manifest need. The `unit` reference is left null here and nothing on
     * a watching page ever follows it, because nothing on a watching page ever
     * releases anybody: the shootdown happens where the war does.
     */
    for (const row of snapshot.saucers ?? []) {
      const [id, mode, slots, escapeLeft, kills, donor, captives] = row;
      const ship = this.world.entityById(id);
      if (!(ship instanceof Saucer)) continue;
      ship.mode = SAUCER_MODES[mode] ?? 'hunting';
      ship.slots = slots;
      ship.escapeLeft = escapeLeft;
      ship.laserKills = kills;
      ship.donor = donor;
      ship.captives.length = 0;
      for (let i = 0; i < captives.length; i++) {
        const [kind, name] = captives[i];
        ship.captives.push({
          unit: null as never, defId: '', name, kind, team: ship.team,
          phase: (id * 7 + i * 13) % 100 / 100,
        });
      }
    }

    for (const row of snapshot.capitals ?? []) {
      const [id, , shield, escalation, kills, troopers, donor,
        state, beamPhase, phaseAt, aimX, aimY, aimAngle, sweepAt,
        podOpen, doorOpen, troopOpen, drilling, tractorPhase, tractorId,
        converted] = row;
      const ship = this.world.entityById(id);
      if (!(ship instanceof Mothership)) continue;
      ship.shield = shield;
      ship.escalation = escalation;
      ship.kills = kills;
      ship.troopersLanded = troopers;
      ship.converted = converted;
      ship.setDonor(donor, this.world.stencils);
      /*
       * And what it is doing, which is the whole reason this row got longer.
       *
       * Fourteen numbers, once per ship, fifteen times a second — against which
       * the alternative is streaming a lance, a drill bore, a tractor cone and
       * two sets of doors as pictures. The page draws all of it from these. See
       * `CapitalOps.applyWire` and `CapitalView`.
       */
      ship.ops.applyWire(
        state, beamPhase, phaseAt, aimX, aimY, aimAngle, sweepAt,
        podOpen, doorOpen, troopOpen, drilling === 1, tractorPhase, tractorId,
        this.world,
      );
    }

    /*
     * The discrete beats, played once each.
     *
     * Keyed on the event's own timestamp rather than on an index, because the
     * server's list is bounded and slides: an index would replay everything the
     * moment an old entry fell off the front.
     */
    for (const [at, id, kind, a, b, c] of snapshot.capitalEvents ?? []) {
      if (at <= this.lastCapitalEvent) continue;
      this.world.applyCapitalEvent(id, kind, a, b, c);
    }
    for (const [at] of snapshot.capitalEvents ?? []) {
      this.lastCapitalEvent = Math.max(this.lastCapitalEvent, at);
    }

    this.world.capitalCalls.length = 0;
    for (const [seq, at, team, line, sub] of snapshot.capitalCalls ?? []) {
      this.world.capitalCalls.push({ seq, at, team: team as TeamId, line, sub });
    }

    /*
     * Graves this page has not got, planted without an animation.
     *
     * A page that watched the crash already has the wreck — it ran the fall
     * itself from the event — so this only ever adds the ones it missed, which
     * for a viewer joining late is all of them. Matched on position, because
     * that is what a grave is: two wrecks cannot be in the same place.
     */
    for (const [team, gx, gy, kills, at, variant, donor] of snapshot.derelicts ?? []) {
      if (this.world.derelicts.some((d) => d.gx === gx && d.gy === gy)) continue;
      this.world.derelicts.push({
        team: team as TeamId, donor, gx, gy, kills, at, variant,
      });
    }
  }

  /** The newest capital event this page has already played. */
  private lastCapitalEvent = 0;

  /** Apply the support platform state and persistent wreck facts. */
  private applySkybridge(snapshot: WorldSnapshot): void {
    for (const row of snapshot.commandPlatforms ?? []) {
      const platform = this.world.entityById(row[0]);
      if (platform instanceof CommandPlatform) {
        platform.applyWire(row as CommandPlatformWire);
      }
    }

    this.world.skybridgeCrashes.length = 0;
    for (const row of snapshot.skybridgeCrashes ?? []) {
      this.world.skybridgeCrashes.push({
        runId: row[0], team: row[1] as TeamId, donor: row[2],
        gx: row[3], gy: row[4], z: row[5], vx: row[6], vy: row[7],
        vz: row[8], fell: row[9], facing: row[10],
      });
    }
    for (const row of snapshot.skybridgeWrecks ?? []) {
      if (this.world.skybridgeWrecks.some((wreck) => wreck.runId === row[0])) continue;
      this.world.skybridgeWrecks.push({
        runId: row[0], team: row[1] as TeamId, donor: row[2],
        gx: row[3], gy: row[4], at: row[5], variant: row[6],
      });
    }
  }

  /**
   * Apply slow power phases continuously, and reconstruct every actual release
   * once. The normal unit row still owns position, hull and locomotion.
   */
  private applyColossi(snapshot: WorldSnapshot): void {
    for (const row of snapshot.colossi ?? []) {
      const unit = this.world.entityById(row[0]);
      if (unit instanceof Colossus) unit.applyWire(row as ColossusWire);
    }

    for (const [at, id, kind, a, b, c] of snapshot.colossusEvents ?? []) {
      if (at <= this.lastColossusEvent) continue;
      this.world.applyColossusEvent(id, kind, a, b, c);
    }
    for (const [at] of snapshot.colossusEvents ?? []) {
      this.lastColossusEvent = Math.max(this.lastColossusEvent, at);
    }
  }

  /** The newest one-shot Colossus release reconstructed on this page. */
  private lastColossusEvent = -1;

  /** Rebuild each nitro/contact beat exactly once; movement already streams. */
  private applyRoadTitans(snapshot: WorldSnapshot): void {
    for (const [at, id, kind, a, b, c] of snapshot.roadTitanEvents ?? []) {
      if (at <= this.lastRoadTitanEvent) continue;
      this.world.applyRoadTitanEvent(id, kind, a, b, c);
    }
    for (const [at] of snapshot.roadTitanEvents ?? []) {
      this.lastRoadTitanEvent = Math.max(this.lastRoadTitanEvent, at);
    }
  }

  /** The newest one-shot Road Titan beat reconstructed on this page. */
  private lastRoadTitanEvent = -1;

  // --- Entities --------------------------------------------------------------

  /**
   * Hydrate persistent identity before a disappearance can be presented as a
   * death. Existing victims retain their previous hero row until `destroy` has
   * reported them; surviving/new units are refreshed inside `applyUnits`.
   */
  private prepareHeroes(snapshot: WorldSnapshot): void {
    this.heroById.clear();
    for (const row of snapshot.heroes ?? []) {
      const [entityId, kind, donor, serial, spawnedAt, kills, damage, structures, bounty] = row;
      const hero: HeroIdentity = {
        kind, donor, serial, spawnedAt, kills, damage, structures, bounty: bounty ?? 0,
      };
      this.heroById.set(entityId, hero);
      const existing = this.world.entityById(entityId);
      if (existing) existing.hero = hero;
    }
  }

  private applyHeroEvents(snapshot: WorldSnapshot): void {
    const events: HeroEvent[] = (snapshot.heroEvents ?? []).map((row) => {
      const [seq, type, at, team, entityId, heroKind, donor, serial,
        kills, damage, structures, survival] = row;
      return {
        seq, type, at, team: team as TeamId, entityId, heroKind, donor, serial,
        kills, damage, structures, survival,
      };
    });
    this.world.heroes.overwriteRecent(events);
  }

  private applyUnits(snapshot: WorldSnapshot): void {
    this.seen.clear();

    for (const row of snapshot.units) {
      const [id, defIndex, team, x, y, facing, hp, state, z,
        target, gifted, disabled, streamedAimFacing, boughtBy, fried, screened] = row;
      this.seen.add(id);

      let unit = this.world.entityById(id) as Unit | null;
      const previousHp = unit && !unit.isStructure ? unit.hp : null;
      if (!unit || unit.isStructure) {
        unit = this.spawnUnit(snapshot, defIndex, team as TeamId, x, y, id);
        if (!unit) continue;
        /*
         * Guarded on `ready`: on the first snapshot every unit on the map is new
         * to this page, and without the guard a viewer opening the stream mid-war
         * would be met with an arrival for every gifted soldier still standing.
         */
        if (gifted && this.ready) this.summon(team as TeamId, unit, x, y);
      }
      const hero = this.heroById.get(id) ?? null;
      const newlyNamed = unit.hero === null && hero !== null;
      unit.hero = hero;
      this.world.applyHeroPresentation(unit, this.ready && newlyNamed);
      if (this.ready && newlyNamed && hero?.kind === HeroKind.GoldenTank) {
        this.world.effects.spawnGoldenReveal(x, y, unit.groundElevation);
      }

      const track = this.trackFor(unit, x, y, z, facing, streamedAimFacing ?? facing);
      track.age = 0;

      // Never exactly zero. Health arrives rounded to two decimals, so a unit on
      // its last few points rounds to 0.00 — and a zero-damage cosmetic round
      // landing on an entity at zero health would run the local destruction path
      // for something the server still says is alive.
      const nextHp = Math.max(0.001, unit.maxHp * hp);
      if (this.ready && previousHp !== null && nextHp < previousHp - 0.0001) {
        this.damaged.push({ unit, previousHp });
      }
      unit.hp = nextHp;
      unit.state = state as UnitState;
      unit.groundElevation = this.world.map.elevationAt(x | 0, y | 0);
      // Held rather than resolved: the target may not exist on this page yet if
      // it was created in the same snapshot, and resolving on use costs nothing.
      unit.target = target > 0 ? this.world.entityById(target) : null;
      // Far enough ahead that it stays set between snapshots; the server decides
      // when the mark ends and simply stops sending the flag.
      unit.giftedUntil = gifted ? this.world.elapsed + 1 : 0;
      /*
       * And who paid, which outlives the badge.
       *
       * Assigned rather than merged: the server is the authority on this and a
       * page that reconnects mid-match has to be able to learn it late. An
       * older server sends neither the index nor the table, and the empty
       * string it leaves behind is correct — that world genuinely cannot say.
       */
      unit.boughtBy = boughtBy ? snapshot.donors?.[boughtBy - 1] ?? '' : '';
      /*
       * The lockout, straight through.
       *
       * Everything drawn for a disabled unit — the drained colour, the countdown
       * ring, the sparks — reads `disabledFor`, so setting it here is the whole
       * of making FREEZE visible on a page that is only watching. Older servers
       * omit the field; treating that as zero is correct rather than merely safe,
       * because a snapshot that does not mention a lockout is a snapshot from a
       * world where nothing is locked out.
       */
      unit.disabledFor = disabled ?? 0;
      /*
       * Permanent damage, dated from when this page first saw it.
       *
       * The server sends a flag rather than the time, because the time is only
       * needed for the few violent seconds after the hit and a page that was
       * watching saw those happen. A page that joins later gets a machine that
       * has settled into its permanent fault, which is exactly what it is.
       */
      if (fried && !unit.fried) {
        unit.fried = true;
        unit.friedAt = this.world.elapsed;
      }
      /*
       * One transition, one pooled bank of smoke.
       *
       * The server sends the gameplay clock; this page rebuilds the cheap visual
       * once when that clock appears. Replaying it on every snapshot would turn
       * six seconds of cover into hundreds of puffs and eventually crash the
       * browser in the exact busy battles this mechanic is meant to save.
       */
      const wasScreened = unit.screenedFor > 0;
      unit.screenedFor = screened ?? 0;
      if (!wasScreened && unit.screenedFor > 0) {
        // A ghost tank's launchers throw a ring; everybody else pops one cloud.
        if (unit instanceof GhostTank) {
          this.world.effects.spawnSmokeSalvo(x, y, unit.groundElevation);
        } else {
          this.world.effects.spawnTacticalScreen(x, y, unit.groundElevation);
        }
      }
    }

    for (const team of [0, 1] as TeamId[]) {
      for (const unit of this.world.unitsOf(team)) {
        if (!unit.alive || this.seen.has(unit.id)) continue;
        this.destroy(unit, 1.1);
      }
    }
  }

  private applyStructures(snapshot: WorldSnapshot): void {
    this.seen.clear();

    for (const row of snapshot.structures) {
      const [id, defIndex, team, x, y, hp, progress, state, fried] = row;
      this.seen.add(id);

      let structure = this.world.structureById(id);
      if (!structure) {
        structure = this.spawnStructure(snapshot, defIndex, team as TeamId, x, y, progress, id);
        if (!structure) continue;
      }
      structure.hp = Math.max(0.001, structure.maxHp * hp);
      structure.buildProgress = progress;
      structure.state = state as UnitState;
      // Permanent, and dated from first sight for the same reason units are.
      if (fried && !structure.fried) {
        structure.fried = true;
        structure.friedAt = this.world.elapsed;
      }
    }

    for (const team of [0, 1] as TeamId[]) {
      for (const structure of this.world.structuresOf(team)) {
        if (!structure.alive || this.seen.has(structure.id)) continue;
        this.destroy(structure, Math.max(2.5, structure.fw * 1.2));
      }
    }
  }

  /** Queue state, completion causes and run totals that entity rows cannot imply. */
  private applyProduction(snapshot: WorldSnapshot): void {
    if (snapshot.producers !== undefined) {
      const producers: ProducerView[] = snapshot.producers.map((row) => {
        const [producerId, team, operational, active, queueDepth, progress, unitDef] = row;
        return {
          producerId,
          team: team as TeamId,
          operational: operational !== 0,
          active: active !== 0,
          queueDepth,
          progress,
          unitId: unitDef < 0 ? null : snapshot.defs[unitDef] ?? null,
        };
      });
      this.world.production.overwriteProducerViews(producers);
    }

    if (snapshot.overclockRuns !== undefined) {
      const runs: OverclockRunReport[] = snapshot.overclockRuns.map((row) => {
        const [runId, team, startedAt, endedAt, active, latestDonor, contributorCount,
          unitsDeployed, savedBuildSeconds, breakdown, granted] = row;
        return {
          runId,
          team: team as TeamId,
          startedAt,
          endedAt,
          active: active !== 0,
          latestDonor,
          granted: granted ?? 0,
          contributorCount,
          unitsDeployed,
          savedBuildSeconds,
          breakdown: breakdown.flatMap(([unitDef, count]) => {
            const unitId = snapshot.defs[unitDef];
            return unitId ? [{ unitId, count }] : [];
          }),
        };
      });
      this.world.production.overwriteOverclockReports(runs);
    }

    const rows = snapshot.productionEvents;
    if (rows === undefined) return;
    let newest = this.lastProductionEventSeq;
    for (const row of rows) newest = Math.max(newest, row[0]);

    if (this.ready) {
      const events: ProductionCompleteEvent[] = [];
      for (const row of rows) {
        const [seq, at, team, producerId, entityId, unitDef, overclockRunId] = row;
        if (seq <= this.lastProductionEventSeq) continue;
        if (snapshot.match.elapsed - at > PRODUCTION_EVENT_FRESH_SECONDS) continue;
        const unitId = snapshot.defs[unitDef];
        if (!unitId) continue;
        events.push({
          seq, at, team: team as TeamId, producerId, entityId, unitId, overclockRunId,
        });
      }
      this.world.production.ingestEvents(events);
    }
    this.lastProductionEventSeq = newest;
  }

  /** Explicit contribution rows preserve capped gifts that state-delta inference loses. */
  private applyBuffEvents(snapshot: WorldSnapshot): void {
    const rows = snapshot.buffEvents;
    if (rows === undefined) return;
    let newest = this.lastBuffEventSeq;
    for (const row of rows) newest = Math.max(newest, row[0]);

    if (this.ready) {
      const events: BuffAnnouncement[] = [];
      for (const row of rows) {
        const [seq, kind, team, donor, at, remaining, added,
          extended, maxed, maxHeld, contributorCount, repeatCount] = row;
        if (seq <= this.lastBuffEventSeq) continue;
        if (snapshot.match.elapsed - at > BUFF_EVENT_FRESH_SECONDS) continue;
        events.push({
          seq, kind, team: team as TeamId, donor, at, remaining, added,
          extended: extended !== 0,
          maxed: maxed !== 0,
          maxHeld: maxHeld !== 0,
          contributorCount,
          repeatCount,
        });
      }
      this.world.buffs.ingestAnnouncements(events);
    }
    this.lastBuffEventSeq = newest;
  }

  /**
   * Create a unit with the id the server gave it.
   *
   * Ids have to match across the wire — a target reference, an operation's
   * membership and the next snapshot's row all name entities by number — and the
   * world's own counter knows nothing about the server's. So the object is made
   * normally and then renamed, which is the one place in the codebase where an
   * entity id is written rather than assigned.
   */
  private spawnUnit(
    snapshot: WorldSnapshot, defIndex: number, team: TeamId,
    x: number, y: number, id: number,
  ): Unit | null {
    const defId = snapshot.defs[defIndex];
    if (!defId || !tryDefOf(defId)) return null;
    const unit = this.world.spawnUnit(defOf(defId), team, x, y);
    if (!unit) return null;
    this.world.renameEntity(unit, id);
    return unit;
  }

  /**
   * Replay a gift's arrival for a unit this page is seeing for the first time.
   *
   * Rate-limited per side exactly as the server's own reinforcements are, so a
   * twenty-rifleman gift is one pillar of light here too rather than twenty. The
   * units that miss the cooldown still wait for the burst already in flight,
   * which is what makes a whole squad step out of a single flash.
   */
  private summon(team: TeamId, unit: Unit, gx: number, gy: number): void {
    const world = this.world;

    /*
     * A mustered man does not arrive in golden light.
     *
     * The two ceremonies are opposites and share nothing: the summon is a bright
     * charge-up that a squad steps out of, and this is grey ash rising off the
     * ground with one warm light in it. Before this branch existed the broadcast
     * played the summon for all twelve — the ash was spawned in the world server,
     * where there is nobody to see it, and the only screen the gift exists for
     * showed the wrong effect entirely.
     *
     * Each man gets his own column rather than sharing one, which is the other
     * way round from the summon's rate limit: twelve rising figures *is* the
     * ceremony, and collapsing them into one flash would be collapsing the gift.
     */
    if (this.risenIds.has(unit.id)) {
      world.effects.spawnAshColumn(gx, gy, unit.groundElevation);
      unit.materialiseSeconds = ASH_HOLD + SUMMON_FLICKER;
      return;
    }

    if (unit instanceof RoadTitan) {
      const accent = TEAMS[team].accent;
      this.world.effects.spawnRoadTitanRev(
        gx, gy, unit.groundElevation, unit.facing, accent,
      );
      this.world.effects.schedule(0.3, () => {
        if (unit.alive) this.world.effects.spawnRoadTitanBoost(
          unit.gx, unit.gy, unit.groundElevation, unit.facing, accent,
        );
      });
    }

    if (world.elapsed - this.lastSummon[team] >= SUMMON_COOLDOWN) {
      this.lastSummon[team] = world.elapsed;
      this.summonBurstAt[team] = world.elapsed + SUMMON_CHARGE;
      world.effects.spawnSummon(gx, gy);
    }
    const hold = Math.max(0, this.summonBurstAt[team] - world.elapsed);
    unit.materialiseSeconds = hold + SUMMON_FLICKER;
  }

  private spawnStructure(
    snapshot: WorldSnapshot, defIndex: number, team: TeamId,
    x: number, y: number, progress: number, id: number,
  ): Structure | null {
    const defId = snapshot.defs[defIndex];
    if (!defId) return null;
    const def = tryDefOf(defId);
    if (!def || (!isBuilding(def) && !isDefense(def))) return null;
    const structure = this.world.spawnStructure(def, team, x, y, progress);
    if (!structure) return null;
    this.world.renameEntity(structure, id);
    return structure;
  }

  /**
   * An entity the server has stopped sending is an entity that died.
   *
   * The visible half of `World.notifyDestroyed` without the bookkeeping half:
   * the kill feed and the battle log arrive on the wire already, and running
   * them again here would double every line.
   */
  private destroy(entity: SimEntity, radius: number): void {
    entity.alive = false;
    entity.state = UnitState.Dying;
    this.tracks.delete(entity.id);
    this.reload.delete(entity.id);
    this.smoke.delete(entity.id);

    // The tape and the battle log, but not the kill feed — that arrives on the
    // wire with the attribution this page cannot know. Without this a replicating
    // page never cues an instant replay and never comments on a loss.
    this.world.recordLoss(entity, null);

    /*
     * Every death here is an ordinary death again.
     *
     * There used to be one that was not: a craft with `takesBodies` played an
     * abduction beam over units it had killed, and because that depended on
     * *who killed whom* — which only the world that ran the combat knows — it
     * had to be streamed. The UFO captures the living instead, and a captured
     * unit does not die at all, so there is nothing here to special-case. See
     * `Saucer`.
     */
    /*
     * A saucer coming down, reconstructed rather than streamed.
     *
     * The death is the trigger and every page sees it at the same position, so
     * there is nothing to send. See `World.beginSaucerCrash`.
     */
    if (entity instanceof Saucer) {
      this.world.beginSaucerCrash(entity.team, entity.donor,
        entity.gx, entity.gy, entity.z + entity.groundElevation, entity.facing);
    }

    const colossus = entity instanceof Colossus;
    const roadTitan = entity instanceof RoadTitan;
    if (!colossus && !roadTitan && !(entity instanceof Saucer)) {
      this.world.effects.spawnExplosion(entity.centreX, entity.centreY, entity.z, radius);
    }
    // A vehicle burns down rather than popping, here as on the page running the
    // war — see `VehicleUnit.onDestroyed`. Reconstructed, not streamed: this page
    // already knows a tank stopped existing, which is the whole of the cue.
    if (colossus) {
      this.world.effects.spawnColossusDeath(
        entity.team, entity.centreX, entity.centreY,
        entity.groundElevation, entity.facing,
      );
    } else if (roadTitan) {
      this.world.effects.spawnRoadTitanCrash(
        entity.team, entity.centreX, entity.centreY,
        entity.z + entity.groundElevation, entity.facing,
      );
    } else if (entity.def.kind === EntityKind.Vehicle) {
      this.world.effects.spawnCookOff(entity.centreX, entity.centreY,
        entity.z + entity.groundElevation, entity.hero?.kind === HeroKind.GoldenTank);
    }
    this.world.camera.reportImpact(entity.centreX, entity.centreY, entity.isStructure ? 10 : 3);
    this.world.engagements.report(entity.centreX, entity.centreY, entity.isStructure ? 4 : 1.5);
    this.world.scorchGround(entity.centreX, entity.centreY, entity.isStructure
      ? Math.max(1.5, (entity as Structure).fw) : 0.9);

    if (entity.isStructure) {
      const s = entity as Structure;
      this.world.nav.release(s.gx, s.gy, s.fw, s.fh);
    }
  }

  private trackFor(
    unit: Unit, x: number, y: number, z: number, facing: number, aimFacing: number,
  ): Track {
    let track = this.tracks.get(unit.id);
    if (!track) {
      track = {
        fromX: x, fromY: y, fromZ: z, fromFacing: facing, fromAimFacing: aimFacing,
        toX: x, toY: y, toZ: z, toFacing: facing, toAimFacing: aimFacing, age: 0,
      };
      this.tracks.set(unit.id, track);
      unit.gx = x;
      unit.gy = y;
      unit.z = z;
      unit.facing = facing;
      unit.aimFacing = aimFacing;
      return track;
    }

    // Start the new leg from wherever the unit is actually drawn, not from the
    // last snapshot's target — otherwise a leg that had not finished snaps back.
    track.fromX = unit.gx;
    track.fromY = unit.gy;
    track.fromZ = unit.z;
    track.fromFacing = unit.facing;
    track.fromAimFacing = unit.aimFacing;
    track.toX = x;
    track.toY = y;
    track.toZ = z;
    track.toFacing = facing;
    track.toAimFacing = aimFacing;

    // A jump this large is a respawn, a teleport or a page that fell behind;
    // sliding across it would draw a unit skating over the map.
    if (Math.hypot(x - unit.gx, y - unit.gy) > TELEPORT_DISTANCE) {
      track.fromX = x;
      track.fromY = y;
      track.fromZ = z;
      unit.gx = x;
      unit.gy = y;
      unit.z = z;
    }
    return track;
  }

  // --- Everything that is not an entity ---------------------------------------

  /**
   * Capture points, created from the wire rather than seeded locally.
   *
   * Their placement depends on what is already standing when they are laid down
   * — a site that would wall the map in half is rejected — so a client that
   * seeded its own would have to reproduce the server's base layout first to get
   * the same four points. Four coordinate pairs, once, is the cheaper truth.
   */
  /**
   * A site's name, from the theatre plan this page laid down itself.
   *
   * The plan is a pure function of the map and the seed, so a watching page
   * already has it; only *which* sites the world kept has to travel.
   */
  private siteName(gx: number, gy: number): string {
    return this.world.map.theatre?.sites.find((s) => s.gx === gx && s.gy === gy)?.name ?? '';
  }

  private applyOutposts(snapshot: WorldSnapshot): void {
    for (let i = 0; i < snapshot.outposts.length; i++) {
      const [gx, gy, owner, control, kind] = snapshot.outposts[i];
      const outpost = this.world.outposts[i]
        ?? this.world.spawnOutpost(gx, gy, (kind ?? 0) as SiteKind, this.siteName(gx, gy));
      outpost.owner = owner < 0 ? null : owner as TeamId;
      outpost.control = control;
    }
  }

  /**
   * Stand the landmarks the authoritative world has set.
   *
   * Idempotent by id, so the full list arriving every snapshot builds each
   * monument exactly once and a viewer who joins an hour in immediately gets
   * every statue already on the field — which is the whole promise of the tier
   * and the one thing an event-based feed could not have kept.
   */
  private applyMonuments(snapshot: WorldSnapshot): void {
    for (const row of snapshot.craters ?? []) {
      const [id, team, gx, gy, serial, kills, at, donor] = row;
      this.world.applyCrater({
        kind: 'crater', id, team: team as TeamId, gx, gy, facing: 0,
        donor, serial, stoodFor: 0, kills, fellAt: at,
      });
    }
    for (const row of snapshot.monuments ?? []) {
      const [id, team, gx, gy, facing, serial, stoodFor, kills, fellAt, donor] = row;
      this.world.applyMonument({
        kind: 'titan', id, team: team as TeamId, gx, gy, facing,
        donor, serial, stoodFor, kills, fellAt,
      });
    }
  }

  private applySides(snapshot: WorldSnapshot): void {
    for (const team of [0, 1] as TeamId[]) {
      const side = snapshot.sides[team];
      this.commanders[team].apply(side, snapshot.ops);

      // The ledgers are read straight off the world by the HUD, the console and
      // the broadcast overlay, so the snapshot is written into them rather than
      // threaded through every caller.
      this.world.economy.overwrite(team, {
        coins: side.coins, income: side.income, earned: side.earned,
        spent: side.spent, rigs: side.rigs,
      });
      this.world.research.overwrite(team, side.research);
      this.world.buffs.overwrite(
        team,
        side.buffs as readonly BuffReport[],
        snapshot.buffEvents === undefined,
      );
      /*
       * The march count, straight through.
       *
       * Deliberately not reconstructed the way the tracers and the summons are.
       * Those are pictures of things and an approximation is harmless; this is a
       * number somebody paid five hundred coins for, and a client that guessed
       * it could show a total the world never promised. It comes from the world
       * that placed the bodies or it does not come at all.
       */
      /*
       * Both numbers under a donor's name come from the world that counted the
       * dead. `lost` is applied whether or not a muster is running, because it
       * has to be correct at the moment one starts — a page that joined twenty
       * minutes in has watched a fraction of the deaths, and this is the figure
       * the tier's honesty rests on. See `LossLedger.overwriteTotal`.
       */
      if (side.lost !== undefined) this.world.losses.overwriteTotal(team, side.lost);
      this.world.musterReports[team] = side.muster
        ? { ...side.muster, team }
        : null;
      this.world.hordeReports[team] = side.horde
        ? { ...side.horde, team }
        : null;
    }
  }

  /**
   * Rebuild shield hits from damage the server actually resolved.
   *
   * Cosmetic client projectiles deliberately carry zero damage, and patching
   * each weapon family made hitscan the only one that visibly met IRON WALL.
   * Health deltas are authoritative and weapon-agnostic: beam, bolt, splash,
   * shell, rocket, missile and bomb all arrive here through the same fact. Buffs
   * are applied first so an impact uses the protection state from that snapshot.
   * At fifteen snapshots per second multiple hits on one unit coalesce into one
   * clear flare instead of an effect storm.
   */
  private applyDamageFeedback(): void {
    for (const { unit, previousHp } of this.damaged) {
      if (!unit.alive) {
        continue;
      }
      const shielding = this.world.buffs.damageTaken(unit.team);
      if (shielding >= 1) continue;

      /*
       * The wire has aggregate health loss rather than individual shot damage.
       * Undoing this snapshot's shield multiplier is the closest truthful test:
       * it marks a loud save when the interval's unshielded damage would have
       * consumed the health the unit had at its start. Several small rounds may
       * coalesce, but synthetic client shots can no longer invent the moment.
       */
      const dealt = previousHp - unit.hp;
      const heavy = dealt < previousHp && dealt / shielding >= previousHp;
      this.world.effects.spawnShieldHit(unit, null, heavy);
    }
  }

  /**
   * Append kill-feed lines that are new.
   *
   * Keyed on the simulation time they happened at, which is monotonic and which
   * every page agrees on — a client that misses a snapshot picks the missed
   * lines up from the next one instead of losing them.
   */
  private applyKills(snapshot: WorldSnapshot): void {
    const feed = this.world.killFeed as {
      victim: string; victimTeam: TeamId; killer: string | null;
      killerTeam: TeamId | null; at: number;
    }[];
    for (const [victim, victimTeam, killer, killerTeam, at] of snapshot.kills) {
      if (at <= this.lastKillAt) continue;
      feed.push({
        victim,
        victimTeam: victimTeam as TeamId,
        killer,
        killerTeam: killerTeam === null ? null : killerTeam as TeamId,
        at,
      });
      this.lastKillAt = at;
    }
    while (feed.length > 40) feed.shift();
  }

  // --- Per frame --------------------------------------------------------------

  /**
   * Advance the picture by one rendered frame.
   *
   * Called with real frame time, never with simulation time: this is presentation
   * and nothing here decides anything. The world's own tick is not called at all.
   */
  update(dt: number): void {
    if (!this.ready) return;
    this.interpolate(dt);
    this.synthesiseFire(dt);
    this.world.replicaTick(dt);
  }

  private interpolate(dt: number): void {
    for (const team of [0, 1] as TeamId[]) {
      for (const unit of this.world.unitsOf(team)) {
        const track = this.tracks.get(unit.id);
        if (!track) continue;
        track.age += dt;

        const t = Math.min(1, track.age / this.interval);
        const nextX = track.fromX + (track.toX - track.fromX) * t;
        const nextY = track.fromY + (track.toY - track.fromY) * t;
        /*
         * Replicas do not run `Unit.update`, so no movement class gets a chance
         * to advance its walk cycle here. Measure the same interpolated step the
         * viewer sees before committing it. Teleports were already collapsed to
         * a zero-length track by `trackFor`, so an arrival cannot spin the gait.
         */
        unit.advanceReplicaGait(Math.hypot(nextX - unit.gx, nextY - unit.gy));
        unit.gx = nextX;
        unit.gy = nextY;
        unit.z = track.fromZ + (track.toZ - track.fromZ) * t;
        unit.facing = track.fromFacing
          + angleDelta(track.fromFacing, track.toFacing) * t;
        unit.aimFacing = track.fromAimFacing
          + angleDelta(track.fromAimFacing, track.toAimFacing) * t;
        unit.age += dt;
        /*
         * Damage smoke, derived from the health the snapshot already carries.
         *
         * Nothing runs a unit's own update on this page, so the vehicle's
         * `serviceDamage` never fires here — but every input it needs is on the
         * wire anyway. Rebuilt rather than replicated, exactly like the tracers.
         */
        if (unit.def.kind === EntityKind.Vehicle && unit.alive
          && unit.healthFraction <= 0.6) {
          const critical = unit.healthFraction <= 0.3;
          const due = (this.smoke.get(unit.id) ?? 0) - dt;
          if (due <= 0) {
            this.smoke.set(unit.id, critical ? 0.28 : 0.55);
            this.world.effects.spawnDamageSmoke(unit.gx, unit.gy, unit.groundElevation, critical);
          } else this.smoke.set(unit.id, due);
        }
      }
      for (const structure of this.world.structuresOf(team)) {
        structure.age += dt;
      }
    }
  }

  /**
   * Draw the shooting.
   *
   * A unit the server says is attacking something fires on its own weapon's
   * cadence, with that weapon's own muzzle flash, tracer, beam or shell. None of
   * it does damage — health comes from the snapshot — so this can be as busy as
   * it likes without the two pages disagreeing about who is winning.
   */
  private synthesiseFire(dt: number): void {
    for (const team of [0, 1] as TeamId[]) {
      for (const unit of this.world.unitsOf(team)) {
        const weapon = unit.def.weapon;
        const target = unit.target;
        if (!weapon || !target || !target.alive || !inRange(unit, weapon, target)) {
          continue;
        }
        const remaining = (this.reload.get(unit.id) ?? 0) - dt;
        if (remaining > 0) {
          this.reload.set(unit.id, remaining);
          /*
           * A marksman's sightline, derived rather than streamed.
           *
           * The aim window is a whole second of held state, so it would in fact
           * survive the wire — but it does not need to. This page is already
           * counting the same weapon down to pace its tracers, and the last
           * `AIM_SECONDS` of that count is the aim. One number off a timer that
           * was there anyway, and the overlay cannot tell which page it is on.
           */
          if (isOverwatch(unit)) {
            unit.aimProgress = remaining <= AIM_SECONDS ? 1 - remaining / AIM_SECONDS : 0;
          }
          continue;
        }
        this.reload.set(unit.id, weapon.cooldown);
        if (isOverwatch(unit)) {
          unit.aimProgress = 0;
          this.world.effects.spawnMarksmanHit(target.centreX, target.centreY, target.z + 0.45);
        }
        this.drawShot(unit, weapon, target);
      }

      for (const structure of this.world.structuresOf(team)) {
        const weapon = structure.def.weapon;
        const target = structure.target;
        if (!weapon || !target || !target.alive || !inRange(structure, weapon, target)) {
          continue;
        }
        const remaining = (this.reload.get(structure.id) ?? 0) - dt;
        if (remaining > 0) {
          this.reload.set(structure.id, remaining);
          continue;
        }
        this.reload.set(structure.id, weapon.cooldown);
        this.drawShot(structure, weapon, target);
      }
    }
  }

  /*
   * Firing is decided by having a live target in range, not by the `Attacking`
   * state flag.
   *
   * The flag was the obvious thing to read and it is nearly always false. It is
   * raised on the single tick a round actually leaves the barrel and overwritten
   * by the movement pass on the next one, so at fifteen snapshots a second with a
   * one-second weapon cycle it is set on roughly one shooter in thirty. Gating on
   * it *and* on this class's own reload timer multiplied two independent filters
   * together: a battle of four hundred a side drew almost no tracers, and — because
   * the engagement tracker is fed entirely by shots — the map registered zero
   * engagements at twenty-seven minutes of total war, so the director concluded
   * there was no battle anywhere and pointed both halves of the broadcast at the
   * two headquarters.
   *
   * A target held in range is the durable fact. The reload timer alone then paces
   * the fire, at that weapon's own cadence.
   */

  /** Cosmetic rounds show their ordinary contact; authoritative deltas add shields. */
  private markImpact(tx: number, ty: number, tz: number, colour: number): void {
    this.world.effects.spawnImpactSpark(tx, ty, tz, colour);
  }

  /** One round, drawn and not resolved. */
  private drawShot(shooter: SimEntity, weapon: WeaponDef, target: SimEntity): void {
    const world = this.world;
    const sx = shooter.centreX;
    const sy = shooter.centreY;
    const sz = shooter.z + shooter.groundElevation + (shooter.isStructure ? 0.6 : 0.35);
    const tx = target.centreX;
    const ty = target.centreY;
    const tz = target.z + target.groundElevation + 0.3;

    /*
     * Every round deposits heat, exactly as `CombatSystem.fire` does.
     *
     * This is not decoration. The engagement tracker — which is what the
     * director points the camera at, what the hotspot bar lists and what the
     * replay system ranks — is fed *entirely* by these deposits, and gunfire is
     * by far the largest source of them. Without it a replicating page saw heat
     * only where something died, never formed a cluster big enough to count as
     * contested, and concluded there was no battle anywhere on the map: both
     * halves of the broadcast fell back to showing the two headquarters while
     * four hundred units a side fought in total war.
     */
    world.engagements.report(sx, sy, 0.6);

    // Same colour the simulation would have used, or the shot looks like a
    // different weapon on a page that is only watching.
    /*
     * The same hot rounds a raging side fires on the page running the war.
     *
     * The buff is already in the snapshot, so this page can reach the same
     * answer from the state it was handed — one more thing reconstructed rather
     * than streamed, and the broadcast cannot end up showing cooler gunfire than
     * the operator's screen.
     */
    const rage = world.buffs.strength(shooter.team, BuffKind.Rage);
    const golden = shooter.hero?.kind === HeroKind.GoldenTank;
    const baseColour = golden ? GOLDEN_CANNON_FLASH : weapon.tracerColor ?? 0xffffff;
    const shotColour = rage > 0
      ? blendToward(baseColour, RAGE_TRACER, rage * (golden ? 0.24 : 0.65))
      : baseColour;

    const angle = Math.atan2((tx + ty) - (sx + sy), (tx - ty) - (sx - sy));
    if (weapon.muzzleLength) {
      world.effects.spawnMuzzleFlash(
        sx, sy, sz, angle, golden || weapon.muzzleLength > 12 || rage > 0.4, shotColour,
      );
    }

    switch (weapon.projectile) {
      case 'hitscan': {
        const heavy = (weapon.muzzleLength ?? 0) > 10;
        world.effects.spawnTracer(sx, sy, sz, tx, ty, tz, heavy, shotColour);
        this.markImpact(tx, ty, tz, shotColour);
        break;
      }
      case 'beam': {
        const kind = weapon.damage > 200 ? 'rail' : 'laser';
        world.effects.spawnBeam(sx, sy, sz, tx, ty, tz, kind);
        world.effects.spawnImpactSpark(tx, ty, tz);
        break;
      }
      case 'bolt': {
        // The same round the war fires, carrying no damage: this page is drawing
        // a picture of it, and the server decides what it hit.
        const colour = weapon.tracerColor ?? 0xffffff;
        world.effects.spawnMuzzleFlash(
          sx, sy, sz, Math.atan2((ty + tx) - (sy + sx), (tx - ty) - (sx - sy)), false, colour,
        );
        world.projectiles.launch({
          texture: world.sprites.effects.spark,
          motion: 'direct',
          fromX: sx, fromY: sy, fromZ: sz,
          toX: tx + this.rng.range(-0.25, 0.25),
          toY: ty + this.rng.range(-0.25, 0.25),
          target,
          speed: weapon.speed ?? 18,
          damage: 0,
          damageType: weapon.damageType,
          splash: weapon.splash ?? 0,
          team: shooter.team,
          owner: shooter,
          trail: false,
          trailKind: 'plasma',
          tint: colour,
        });
        break;
      }

      case 'shell':
      case 'rocket':
      case 'missile':
      case 'bomb': {
        const fx = world.sprites.effects;
        const texture = weapon.projectile === 'shell' ? fx.shell
          : weapon.projectile === 'rocket' ? fx.rocket
            : weapon.projectile === 'bomb' ? fx.bomb
              : fx.missile;
        const motion = weapon.arcing ? 'arcing'
          : weapon.projectile === 'missile' ? 'homing'
            : weapon.projectile === 'bomb' ? 'falling'
              : 'direct';
        const spread = 0.35;
        world.projectiles.launch({
          texture,
          motion,
          fromX: sx, fromY: sy, fromZ: sz,
          toX: tx + this.rng.range(-spread, spread),
          toY: ty + this.rng.range(-spread, spread),
          target: motion === 'arcing' || motion === 'falling' ? null : target,
          speed: weapon.speed ?? 16,
          // Zero. The round is a picture of a round; the server decides what it hit.
          damage: 0,
          damageType: weapon.damageType,
          splash: weapon.splash ?? 0,
          team: shooter.team,
          owner: shooter,
          trail: weapon.projectile === 'rocket' || weapon.projectile === 'missile',
          tint: golden && weapon.projectile === 'shell' ? GOLDEN_CANNON_FLASH : undefined,
        });
        break;
      }
      default:
        break;
    }
  }

  /** Team names, for the page's own diagnostics. */
  get sides(): readonly string[] { return TEAMS.map((t) => t.name); }
}
