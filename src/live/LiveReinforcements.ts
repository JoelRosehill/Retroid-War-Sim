/**
 * Putting viewer support on the battlefield.
 *
 * Two rules do most of the work here:
 *
 *  · **Disperse.** A hundred units spawned on one tile is a solid plug of
 *    infantry that cannot path anywhere, and the separation forces spend the next
 *    minute pushing it apart. Spawn points are drawn uniformly over a disc.
 *  · **Hand them over.** A gifted unit is not a special case — it joins the side's
 *    ordinary pool, and the officer corps picks it up on its next pass and marches
 *    it in formation like anything else. That is why gifted armies behave rather
 *    than wander, and it is the reason not to build a parallel command path for
 *    them.
 */
import { TEAMS, type TeamId } from '../core/Config';
import { defOf } from '../data/registry';
import { MarksmanUnit } from '../entities/Marksman';
import type { HordeSlot } from './HordeRelease';
import { MoveClass } from '../pathfinding/NavGrid';
import type { HeroDeployContext } from '../systems/Heroes';
import { HeroKind } from '../systems/Heroes';
import { ASH_HOLD, type MusterPlacement } from './MusterRelease';
import type { FallenRecord } from '../systems/LossLedger';
import { SUMMON_CHARGE, SUMMON_COOLDOWN, SUMMON_FLICKER } from '../systems/ParticleSystem';
import type { World } from '../systems/World';
import { MedicUnit } from '../entities/Medic';
import { RoadTitan } from '../entities/RoadTitan';

/** How wide the drop zone around a headquarters is, in tiles. */
const DROP_RADIUS = 9;
/**
 * How wide the drop zone is when reinforcements arrive at the front instead.
 *
 * Tighter than the base drop, because the point of arriving here is to be *seen*
 * arriving — a squad scattered over nine tiles at the edge of the frame is a
 * squad the viewer who paid for it never picks out.
 */
const FRONT_DROP_RADIUS = 5;
/**
 * Tiles a muster may shift from a remembered position and still count as
 * standing in that man's place.
 *
 * Deliberately short. The claim on screen is that these men are standing where
 * yours fell, and a search that wandered fifteen tiles to find a gap would make
 * that claim false while still reporting it as true.
 */
const MUSTER_SEARCH = 4;
/** Tiles of clearance a rising man needs, so nobody stands up inside anybody. */
const MUSTER_CLEARANCE = 0.55;
/** How high an orbital munition starts, so it arrives vertically. */
const ORBITAL_DROP_ALTITUDE = 90;
/** Rises held for the wire. Matches `World.musterRises`. */
const MAX_MUSTER_RISES = 26;
/**
 * Tiles back from the fighting that gifted troops land, on their own side of it.
 *
 * They arrive where the camera is looking, which is the whole point — a viewer
 * pays and watches their gift walk on. But landing *inside* the firefight is a
 * gift that dies before it is seen, so they come down just behind the line,
 * facing the right way, and walk the last few tiles in.
 */
const ARRIVE_BEHIND = 11;
/**
 * Tiles of clearance a drop zone must have from the *enemy* headquarters.
 *
 * Reinforcements arrive where the camera is looking, and the camera follows the
 * fighting — which late in a match is often the enemy's own base. Pulling back a
 * fixed distance from the fight was not enough: eleven tiles back from a battle
 * inside a base is still inside that base, so a viewer's gift materialised in
 * the middle of the army it was bought to fight. Clearance from their
 * headquarters is the thing that actually needed guaranteeing, so it is checked
 * rather than approximated.
 */
const MIN_FROM_ENEMY = 24;
/** Steps taken back toward home while looking for a legal drop zone. */
const PULLBACK_STEP = 4;
/**
 * Seconds a gifted unit wears its mark.
 *
 * Long enough for a viewer to find their own soldier in the crowd and watch it
 * do something; short enough that the map is not permanently covered in badges
 * once a busy stream has been running for an hour.
 */
const GIFT_MARK_SECONDS = 14;
/**
 * Tiles of clearance a placed vehicle wants from anything already standing.
 *
 * Above the 1.5 the wedge is checked against, so a wave that has to be nudged
 * still reads as spaced rather than as barely legal.
 */
const VEHICLE_ROOM = 1.8;
/** The same for troops, who stand closer together and look right doing it. */
const TROOP_ROOM = 0.9;
/**
 * What a HORDE is made of. See `ShockTrooper`.
 *
 * Named once, here, because the march scheduler places bodies through
 * `deployMarcher` rather than through the gift table's own unit id — and the
 * last time the two disagreed, the table said "twenty bodies" while this file
 * quietly sent the one-coin gift's rifleman.
 */
const HORDE_UNIT = 'shockTrooper';
/** Tries at finding standable ground before giving up on one unit. */
const PLACEMENT_TRIES = 8;
/**
 * Living units one side may have before gifts stop adding bodies.
 *
 * Rate-limiting spawns bounds the *burst*; nothing about it bounds the
 * population, and on a stream that runs for hours the population is what kills
 * the broadcast. Measured under a simulated gift storm: 3,618 units alive, frame
 * time up from 17 ms to 347 ms, with the worst frame over a second. That is a
 * dead stream — slowly, which is worse than quickly, because it looks like the
 * game degrading rather than a limit being hit.
 *
 * Four hundred a side is roughly four times a heavy organic army and still holds
 * a comfortable frame rate.
 */
const POPULATION_CAP = 400;
/**
 * Tiles between bodies across a marching rank, and between one rank and the next.
 *
 * Wider across than deep, which is the whole shape of the thing: a front five
 * wide and a metre deep reads as a line advancing, and the same twenty men in a
 * square read as a mob standing still. The rank depth is small enough that four
 * ranks are one mass rather than four separate squads.
 */
const HORDE_SPACING = 1.5;
const HORDE_RANK_DEPTH = 1.6;
/** How far a body may be nudged from its slot to find ground it can stand on. */
const HORDE_SLOT_RADIUS = 0.9;

/** Coins credited when a gift cannot become a unit. Roughly a rifleman's worth. */
const GIFT_TREASURY_VALUE = 120;

/**
 * Where each vehicle in a wave forms up, in tiles, relative to the drop point.
 *
 * Read as (behind, right) with the column facing the enemy: a lead tank, two on
 * its shoulders, then a staggered second rank. Armour that arrives in a wedge
 * reads as a push the instant it appears; three tanks scattered over a disc read
 * as three tanks, and the difference costs nothing but a table.
 *
 * A combo sending more than this many wraps around and starts a rank further
 * back, which is what turns a big gift into a column rather than a crowd.
 */
const WEDGE: readonly (readonly [number, number])[] = [
  [0, 0],
  [-2.4, -2],
  [-2.4, 2],
  [-4.8, -4],
  [-4.8, 0],
  [-4.8, 4],
];
/** Tiles each additional rank sits further back once the wedge has wrapped. */
const WEDGE_RANK_DEPTH = 5;

/**
 * Where each pod in a drop lands, relative to the drop point, in tiles.
 *
 * A ring with one in the middle: five impacts that are obviously one insertion
 * rather than five accidents, and far enough apart that the troopers stand up
 * with room to walk. Wraps for bigger gifts, widening as it goes — a combo is a
 * barrage, and a barrage should cover ground.
 */
const POD_RING: readonly (readonly [number, number])[] = [
  [0, 0], [-2.6, -1.6], [2.6, -1.6], [-2.2, 2.4], [2.2, 2.4],
];
/** Tiles the ring widens by on each wrap. */
const POD_RING_SPREAD = 2.4;
/** Seconds between one pod launching and the next. */
const POD_STAGGER = 0.13;
/** Tiles an enemy is thrown by a pod landing next to him, and the reach of it. */
const POD_KNOCKBACK = 2.2;
const POD_BLAST = 3.2;
/** The green everything alien is lit in. Matches the plasma trooper's tracer. */
const PLASMA_GREEN = 0x66ff9c;
/**
 * Seconds of quiet before a wave is considered finished.
 *
 * The queue releases six units a second, so anything arriving inside this belongs
 * to the same push and should form up with it. A later gift starts a new wedge.
 */
const WAVE_WINDOW = 2.5;

/**
 * A point drawn uniformly over a disc.
 *
 * The square root matters: without it the same random pair clusters toward the
 * centre, which is the pile-up this exists to avoid.
 */
function scatter(
  cx: number, cy: number, radius: number, random: () => number,
): { gx: number; gy: number } {
  const angle = random() * Math.PI * 2;
  const r = Math.sqrt(random()) * radius;
  return { gx: cx + Math.cos(angle) * r, gy: cy + Math.sin(angle) * r };
}

export class LiveReinforcements {
  /** Ground the most recent successful placement took. See `deployMarcher`. */
  private lastPlacement: { gx: number; gy: number } | null = null;

  /** Sim time each side last played its arrival flourish. See `SUMMON_COOLDOWN`. */
  private readonly lastSummon: [number, number] = [-99, -99];
  /** Premium call-ins coalesce with each other, never with ordinary gift noise. */
  private readonly lastPremiumSummon: [number, number] = [-99, -99];
  /**
   * Sim time the light currently gathering for each side breaks.
   *
   * Every unit in a burst is held back until this moment, so a five-man squad
   * steps out of one flash of light instead of five soldiers blinking in at six
   * a second while the effect plays over the top of them.
   */
  private readonly burstAt: [number, number] = [-99, -99];
  /** How many pods each side has dropped in the current wave. Same window as the wedge. */
  private readonly podCount: [number, number] = [0, 0];
  private readonly podAt: [number, number] = [-99, -99];
  private readonly podAnchor: [{ gx: number; gy: number } | null,
    { gx: number; gy: number } | null] = [null, null];

  /** How many vehicles each side has formed up in the current wave, and when. */
  private readonly waveCount: [number, number] = [0, 0];
  private readonly waveAt: [number, number] = [-99, -99];
  /**
   * The point the current wave is forming up on.
   *
   * Held for the life of the wave rather than recomputed per vehicle. The drop
   * scatter picks a fresh point every call — which is what it is for, and which
   * meant three tanks anchored three different wedges and arrived sixteen tiles
   * apart pointing three different ways. The first vehicle of a wave chooses the
   * ground; the rest of the wave falls in on it.
   */
  private readonly waveAnchor: [{ gx: number; gy: number } | null,
    { gx: number; gy: number } | null] = [null, null];

  constructor(private readonly world: World) {}

  /**
   * Where a gift should land: at the fighting the broadcast is showing, if there
   * is any, and at the base before the war has started.
   */
  private dropZone(team: TeamId): { gx: number; gy: number; radius: number } {
    const home = this.world.homePosition(team);
    const enemy = this.world.homePosition(this.world.enemyTeam(team));
    const base = { gx: home.gx, gy: home.gy, radius: DROP_RADIUS };

    const focus = this.world.broadcastFocus;
    if (!focus) return base;

    const dx = home.gx - focus.gx;
    const dy = home.gy - focus.gy;
    const away = Math.hypot(dx, dy) || 1;

    /*
     * Walk back from the fighting toward our own base until the spot satisfies
     * both rules: well clear of the enemy headquarters, and nearer ours than
     * theirs. Two conditions rather than one because they fail in different
     * situations — the first catches a battle raging inside their base, the
     * second catches a fight that is merely deep in their half.
     *
     * If neither can be met anywhere along the line, the gift goes home. A
     * viewer would far rather their soldiers appear safely at base than be
     * delivered into the middle of the enemy army.
     */
    for (let back = ARRIVE_BEHIND; back <= away; back += PULLBACK_STEP) {
      const gx = focus.gx + (dx / away) * back;
      const gy = focus.gy + (dy / away) * back;
      if (Math.hypot(gx - enemy.gx, gy - enemy.gy) < MIN_FROM_ENEMY) continue;
      if (Math.hypot(gx - home.gx, gy - home.gy)
        > Math.hypot(gx - enemy.gx, gy - enemy.gy)) continue;
      return { gx, gy, radius: FRONT_DROP_RADIUS };
    }
    return base;
  }

  /**
   * One arrival per burst, wherever the burst landed — and the camera.
   *
   * The broadcast cutting to the arrival is the entire point of paying: a gift
   * that lands off-screen is a gift the person who bought it never saw. The cue
   * is raised once per burst for the same reason the effect is, so a twenty-unit
   * gift is one shot rather than twenty camera changes in four seconds. A named
   * commander has a separate priority lane, so ordinary gifts cannot suppress
   * its beat while a commander combo still coalesces into one arrival.
   */
  private flourish(team: TeamId, gx: number, gy: number, priority = false): void {
    if (priority) {
      if (this.world.elapsed - this.lastPremiumSummon[team] < SUMMON_COOLDOWN) return;
      this.lastPremiumSummon[team] = this.world.elapsed;
    } else if (this.world.elapsed - this.lastSummon[team] < SUMMON_COOLDOWN) return;
    this.lastSummon[team] = this.world.elapsed;
    this.burstAt[team] = this.world.elapsed + SUMMON_CHARGE;
    this.world.effects.spawnSummon(gx, gy);
    this.world.strikeIncoming(team, gx, gy, 'gift');
  }

  /**
   * The next free slot in this side's armoured wedge, in grid coordinates.
   *
   * The wedge is laid out facing the enemy, so the lead vehicle is the one
   * nearest them and the rest fall in behind its shoulders. Slots wrap into
   * fresh ranks, so a viewer sending eight tanks gets a column rather than a
   * bigger blob.
   */
  private wedgeSlot(
    team: TeamId, anchorX: number, anchorY: number,
  ): { gx: number; gy: number; facing: number } {
    const world = this.world;
    if (world.elapsed - this.waveAt[team] > WAVE_WINDOW) {
      this.waveCount[team] = 0;
      this.waveAnchor[team] = null;
    }
    this.waveAt[team] = world.elapsed;
    this.waveAnchor[team] ??= { gx: anchorX, gy: anchorY };
    const origin = this.waveAnchor[team];
    const index = this.waveCount[team]++;

    // Grid-space unit vector pointing at the enemy: the direction the column faces.
    const enemy = world.homePosition(world.enemyTeam(team));
    let fx = enemy.gx - origin.gx;
    let fy = enemy.gy - origin.gy;
    const length = Math.hypot(fx, fy) || 1;
    fx /= length;
    fy /= length;
    // Right of that heading, in grid space.
    const rx = -fy;
    const ry = fx;

    const [back, right] = WEDGE[index % WEDGE.length];
    const rank = Math.floor(index / WEDGE.length) * WEDGE_RANK_DEPTH;
    return {
      gx: origin.gx + fx * (back - rank) + rx * right,
      gy: origin.gy + fy * (back - rank) + ry * right,
      // Screen-space heading, matching how `facing` is stored everywhere else.
      facing: Math.atan2(fx + fy, fx - fy),
    };
  }

  /**
   * Drop a pod, and give back where and when it lands.
   *
   * The pod is the arrival for anything marked `dropPod`: instead of a golden
   * summon at the drop zone, the sky opens. Pods in one wave share an anchor and
   * take successive places on a ring, exactly as an armoured wave shares a
   * wedge — five impacts scattered over a disc would read as five accidents.
   */
  private podSlot(team: TeamId, anchorX: number, anchorY: number): {
    gx: number; gy: number; landsIn: number;
  } {
    const world = this.world;
    if (world.elapsed - this.podAt[team] > WAVE_WINDOW) {
      this.podCount[team] = 0;
      this.podAnchor[team] = null;
    }
    this.podAt[team] = world.elapsed;
    this.podAnchor[team] ??= { gx: anchorX, gy: anchorY };
    const origin = this.podAnchor[team];
    const index = this.podCount[team]++;

    const [ox, oy] = POD_RING[index % POD_RING.length];
    const widen = 1 + Math.floor(index / POD_RING.length) * (POD_RING_SPREAD / 3);
    const gx = origin.gx + ox * widen;
    const gy = origin.gy + oy * widen;

    const landsIn = world.effects.spawnDropPod(
      gx, gy, world.map.elevationAt(gx | 0, gy | 0), PLASMA_GREEN, index * POD_STAGGER,
    );
    return { gx, gy, landsIn };
  }

  /**
   * What a pod does to whoever was standing there.
   *
   * An entrance with consequence: enemy infantry inside the blast are thrown
   * clear and hurt, which is both the reason to drop on top of a line and the
   * thing that stops five pods landing harmlessly among an enemy squad. Only
   * infantry — a pod does not move a tank, and pretending it does would make
   * armour feel weightless.
   *
   * Staged to fire when the pod actually lands rather than when it launches, so
   * the shove and the shockwave are the same event.
   */
  private podStrike(team: TeamId, gx: number, gy: number): void {
    const world = this.world;
    world.effects.spawnDropPodShock(gx, gy);
    world.camera.reportImpact(gx, gy, 7);
    world.engagements.report(gx, gy, 2);

    world.unitHash.query(gx, gy, POD_BLAST, (other) => {
      if (other.team === team || !other.alive) return;
      if (other.def.kind !== 0 /* Infantry */) return;
      const dx = other.gx - gx;
      const dy = other.gy - gy;
      const away = Math.hypot(dx, dy) || 1;
      const falloff = Math.max(0.25, 1 - away / POD_BLAST);
      const nx = other.gx + (dx / away) * POD_KNOCKBACK * falloff;
      const ny = other.gy + (dy / away) * POD_KNOCKBACK * falloff;
      // Checked before it is applied, as everything that displaces a unit must
      // be: thrown into a cliff is thrown somewhere no path leaves.
      if (world.nav.passable(nx | 0, ny | 0, other.moveClass)) {
        other.gx = nx;
        other.gy = ny;
      }
      other.takeDamage(44 * falloff, 1 /* Explosive */, world, null);
    });
  }

  /**
   * Place one marching body and report the ground it actually took.
   *
   * A thin wrapper over `deploy`, which answers yes-or-no because that is all
   * every other gift needs. The march needs *where*: the dust, the thump and the
   * camera nudge all have to happen on top of the bodies, and firing them at the
   * broadcast focus instead put them twenty-five tiles away.
   */
  /**
   * One body of a HORDE, placed on its rank.
   *
   * @param donor who paid. It used to be dropped here, so the twenty bodies of
   *   a five-hundred-coin gift were the one tier in the game that never carried
   *   the donor's name — the broadcast camera, which follows paid-for units by
   *   `boughtBy`, could not find a horde once its badge faded.
   */
  deployMarcher(
    team: TeamId, slot: HordeSlot, donor = '',
  ): { gx: number; gy: number } | null {
    this.lastPlacement = null;
    return this.deploy(team, HORDE_UNIT, null, slot, donor) ? this.lastPlacement : null;
  }

  /**
   * Stand one heavy gunner up, on a fallen man's ground where there is one.
   *
   * Not a spawn with a different animation. The whole point of the tier is
   * *where* these men arrive, so this is its own placement path rather than a
   * flag on `deploy`: it aims at a specific tile the ledger remembers, and it
   * reports honestly which of the two things happened, because the split goes
   * on screen as `4 STOOD IN PLACE · 8 AT THE DROP ZONE`.
   *
   * Nothing about the unit is changed. It is an ordinary heavy gunner with
   * ordinary stats that happens to have got to its feet somewhere specific.
   *
   * @param from the fallen man whose ground to use, or null to use the base.
   * @returns where he actually stood, or null if he could not be placed at all.
   */
  muster(team: TeamId, from: FallenRecord | null): MusterPlacement | null {
    const world = this.world;
    if (world.unitCount(team) >= POPULATION_CAP) {
      // Same bargain as every other blocked gift: the coins buy war material
      // instead of a body, and nothing is silently swallowed.
      world.economy.refund(team, GIFT_TREASURY_VALUE);
      return null;
    }

    const ground = from ? this.standingRoom(from.gx, from.gy) : null;
    const spot = ground ?? this.dropSpot(team);
    if (!spot) return null;

    const unit = world.spawnUnit(defOf('heavyGunner'), team, spot.gx, spot.gy);
    if (!unit) return null;

    /*
     * The ash first, the man after it.
     *
     * `materialiseSeconds` holds him invisible until the column has risen, and
     * it is measured against the unit's own age — so a page that is only
     * watching plays exactly the same ceremony from the unit simply turning up,
     * with nothing about it on the wire. Same bargain the summon runs on.
     */
    world.effects.spawnAshColumn(unit.gx, unit.gy, unit.groundElevation);
    unit.materialiseSeconds = ASH_HOLD + SUMMON_FLICKER;
    this.mark(unit);

    /*
     * Published so the broadcast plays the same ceremony.
     *
     * Recorded here rather than in the scheduler because this is the one place
     * that knows both the man and the ground he took. See `World.musterRises`.
     */
    world.musterRises.push({
      at: world.elapsed, id: unit.id, gx: unit.gx, gy: unit.gy,
    });
    if (world.musterRises.length > MAX_MUSTER_RISES) world.musterRises.shift();

    return { gx: unit.gx, gy: unit.gy, inPlace: ground !== null };
  }

  /**
   * Put an aircraft on the field high up, so it visibly falls into flight.
   *
   * The mothership's bays open and craft come *out* of them, which needs the
   * aircraft to start well above its cruise height and settle — exactly what
   * the gunship's descent does, except that this must not be a property of the
   * heavy bomber itself. Every bomber the war builds has to keep arriving the
   * ordinary way, so the altitude is set on the individual machine here rather
   * than as a flag on the definition.
   *
   * The aircraft is otherwise completely ordinary: same hp, payload, speed and
   * targeting as any other heavy bomber the moment it is flying.
   */
  deployFromSky(team: TeamId, unitId: string, altitude: number): boolean {
    const world = this.world;
    const before = world.unitsOf(team).length;
    if (!this.deploy(team, unitId, null)) return false;
    const list = world.unitsOf(team);
    if (list.length <= before) return false;
    const craft = list[list.length - 1];
    if (craft.isAirborne) craft.z = Math.max(craft.z, altitude);
    return true;
  }

  /**
   * Somewhere a man can stand at a remembered position, or null.
   *
   * A recorded spot goes stale: the ground may have been built on, flooded by a
   * changed front, or simply be full of the living. So the tile is checked, and
   * failing that the nearest passable one within a short walk is used — the
   * brief's rule is *shift to the nearest valid ground and keep the marker*,
   * because a man standing three tiles from where his predecessor fell is still
   * standing in his place, and a man at the base is not.
   *
   * Never displaces anything. If the ground is occupied by the living this
   * looks for clear ground rather than moving anybody, which is the difference
   * between a ceremony and a mechanic.
   */
  private standingRoom(gx: number, gy: number): { gx: number; gy: number } | null {
    const world = this.world;
    const legal = world.nav.nearestPassable(
      Math.round(gx), Math.round(gy), MoveClass.Ground, MUSTER_SEARCH,
    );
    if (!legal) return null;

    // Rings outward from the remembered tile, taking the first clear spot. The
    // radius is small on purpose: past it, this is no longer that man's ground.
    for (let ring = 0; ring <= MUSTER_SEARCH; ring++) {
      for (let dx = -ring; dx <= ring; dx++) {
        for (let dy = -ring; dy <= ring; dy++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== ring) continue;
          const tx = legal.x + dx;
          const ty = legal.y + dy;
          if (!world.nav.passable(tx, ty, MoveClass.Ground)) continue;
          const cx = tx + 0.5;
          const cy = ty + 0.5;
          if (this.crowded(cx, cy)) continue;
          return { gx: cx, gy: cy };
        }
      }
    }
    return null;
  }

  /** Whether a living unit is already standing close enough to be stood on. */
  private crowded(gx: number, gy: number): boolean {
    let taken = false;
    this.world.unitHash.query(gx, gy, MUSTER_CLEARANCE, (unit) => {
      if (!unit.alive || unit.isAirborne) return;
      taken = true;
      return true;
    });
    return taken;
  }

  /**
   * Legal, clear ground in this side's own drop zone.
   *
   * The clearance check is not decoration and it is why this does not simply
   * call `deploy`. Ordinary gifts scatter bodies and let the separation forces
   * sort them out over the next second, which is fine for a squad walking out
   * of a barracks and wrong for this: a man is standing *up*, out of the
   * ground, and two of them doing that in the same spot is the one thing the
   * ceremony must never show. Measured before the check existed — five pairs of
   * gunners sharing a tile across two musters.
   */
  private dropSpot(team: TeamId): { gx: number; gy: number } | null {
    const world = this.world;
    const zone = this.dropZone(team);
    let fallback: { gx: number; gy: number } | null = null;

    for (let attempt = 0; attempt < PLACEMENT_TRIES; attempt++) {
      const spot = scatter(zone.gx, zone.gy, zone.radius, () => world.rng.next());
      const legal = world.nav.nearestPassable(
        Math.round(spot.gx), Math.round(spot.gy), MoveClass.Ground, 4,
      );
      if (!legal) continue;
      const ground = { gx: legal.x + 0.5, gy: legal.y + 0.5 };
      if (!this.crowded(ground.gx, ground.gy)) return ground;
      // Somewhere standable but occupied. Kept only so a completely packed drop
      // zone still puts the man on the field rather than losing him.
      fallback ??= ground;
    }
    return fallback;
  }

  /**
   * Where one body of a marching rank lands.
   *
   * A wide shallow front, not a column and not a clump: the rank spreads
   * *across* the axis the army is facing, and each successive rank sits a little
   * further back and half a slot to the side so the ranks interleave rather than
   * queue behind one another. Twenty men arriving in a line four deep and five
   * wide is a tide; twenty arriving in a disc is a crowd at a bus stop.
   *
   * The radius is deliberately small — the placement search around it does the
   * work of finding standable ground, and a tight target keeps the front tight.
   */
  private rankZone(
    team: TeamId, slot: HordeSlot,
  ): { gx: number; gy: number; radius: number } {
    const world = this.world;
    const base = this.dropZone(team);

    // The axis the march faces: from the drop zone toward the enemy.
    const enemy = world.homePosition(world.enemyTeam(team));
    let fx = enemy.gx - base.gx;
    let fy = enemy.gy - base.gy;
    const length = Math.hypot(fx, fy) || 1;
    fx /= length;
    fy /= length;
    // Across that axis, in grid space.
    const ax = -fy;
    const ay = fx;

    // Centre the rank on the drop point, then stagger alternate ranks by half a
    // slot so rank two fills the gaps rank one left rather than standing in its
    // shadow.
    const centred = slot.index - (slot.size - 1) / 2;
    const stagger = (slot.rank % 2) * 0.5;
    const across = (centred + stagger) * HORDE_SPACING;
    const back = slot.rank * HORDE_RANK_DEPTH;

    return {
      gx: base.gx + ax * across - fx * back,
      gy: base.gy + ay * across - fy * back,
      radius: HORDE_SLOT_RADIUS,
    };
  }

  /**
   * A tile near this one with somebody's elbow room around it.
   *
   * ## Why the wedge is not enough on its own
   *
   * `wedgeSlot` spaces a wave properly and then every slot is rounded to a
   * whole tile and snapped to legal ground, and both of those can move a slot
   * toward its neighbour. On open ground it never matters; on ground where two
   * slots both snap toward the same passable patch, two tanks end up on
   * diagonally adjacent tiles — measured at 1.4 tiles apart where the wedge
   * had asked for three, which reads as two tanks sharing a square.
   *
   * So the snap gets a second pass: if the tile it chose is inside somebody
   * else's space, try the ring around it and take the first that is not. It
   * only ever fires when the first answer was crowded, and it falls back to
   * that answer rather than refusing to place the unit.
   */
  private roomAt(
    team: TeamId, x: number, y: number, vehicle: boolean,
  ): { x: number; y: number } {
    const world = this.world;
    const want = vehicle ? VEHICLE_ROOM : TROOP_ROOM;
    /*
     * Neighbours gathered once, from the live list rather than the spatial hash.
     *
     * The hash is rebuilt at the top of each tick and a gift resolves between
     * ticks, so it can be a tick stale — which is exactly long enough to place
     * a tank on top of a unit that has just moved. The army is a few hundred
     * units and this runs once per gifted arrival.
     */
    const near: { gx: number; gy: number }[] = [];
    for (const other of world.unitsOf(team)) {
      if (!other.alive || other.isAirborne) continue;
      if (Math.abs(other.gx - x) > 6 || Math.abs(other.gy - y) > 6) continue;
      near.push({ gx: other.gx, gy: other.gy });
    }
    const roomy = (cx: number, cy: number): boolean => {
      for (const other of near) {
        if (Math.hypot(other.gx - cx, other.gy - cy) < want) return false;
      }
      return true;
    };

    if (roomy(x + 0.5, y + 0.5)) return { x, y };
    for (let r = 1; r <= 3; r++) {
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
          const cx = x + dx;
          const cy = y + dy;
          if (!world.nav.passable(cx, cy, MoveClass.Ground)) continue;
          if (!roomy(cx + 0.5, cy + 0.5)) continue;
          return { x: cx, y: cy };
        }
      }
    }
    // Nowhere with room. The drop zone is simply full, and a unit placed close
    // is better than a gift that silently does not arrive.
    return { x, y };
  }

  /**
   * Tag a unit as bought, so the broadcast can point it out.
   *
   * Two records, on purpose. `giftedUntil` is the badge and it expires, because
   * a stream an hour old would otherwise be a map of badges. `boughtBy` is the
   * fact and it does not, because the unit does not stop having been bought.
   *
   * The camera reads the second one. It used to read the first, which meant the
   * lower half could only see a gift for the fourteen seconds it wore its badge
   * — so the rule that says most of that half belongs to paid-for units was
   * true for fourteen seconds per gift and false the rest of the match. See
   * `LiveShots.gifted`.
   */
  private mark(unit: { giftedUntil: number; boughtBy: string } | null, donor = ''): void {
    if (!unit) return;
    unit.giftedUntil = this.world.elapsed + GIFT_MARK_SECONDS;
    // Never cleared by a later unnamed mark: a unit is bought by whoever bought
    // it first, and the anonymous paths simply have nothing to add.
    if (donor && !unit.boughtBy) unit.boughtBy = donor;
  }

  /**
   * Hold a summoned unit back until its side's gathering light breaks.
   *
   * Only for troops arriving at a drop zone. A gifted munition is *launched*
   * rather than summoned — it is moving from the frame it exists, so hiding it
   * for the length of a charge would have it appear ten tiles downrange of the
   * light it was supposed to come out of.
   */
  private materialise(team: TeamId, unit: { materialiseSeconds: number } | null): void {
    if (!unit) return;
    const hold = Math.max(0, this.burstAt[team] - this.world.elapsed);
    unit.materialiseSeconds = hold + SUMMON_FLICKER;
  }

  /**
   * Deploy one gifted unit at its side's base.
   *
   * @returns whether it reached the field. A refusal is not an error — it means
   *   the ground was full, and the caller consumes the order regardless so one
   *   impossible spawn cannot stall the queue behind it.
   */
  deploy(
    team: TeamId, unitId: string, hero: HeroDeployContext | null = null,
    slot: HordeSlot | null = null,
    /**
     * Who paid, for the tiers that put a name on ordinary units.
     *
     * A commander gift carries its donor in `hero`. A `units` gift did not
     * carry one at all — it did not need to, because nothing it delivered ever
     * did anything worth attributing. The medic does: it takes casualties off
     * the ground, and the count of men it has saved goes under somebody's name.
     */
    sender = '',
  ): boolean {
    const world = this.world;
    // A commander gift carries its donor on the hero record and an ordinary one
    // carries it in `sender`; the camera does not care which, only who.
    const donor = sender || hero?.donor || '';
    if (hero) world.heroes.recordInbound(team, hero, world.elapsed);
    /*
     * At the cap the coins buy war material instead of bodies.
     *
     * A viewer who spent money must always get something, so a blocked gift is
     * paid into that side's treasury — its own commander then spends it on
     * whatever it currently needs, which is a slower but genuinely useful form of
     * support. Nothing is ever silently swallowed.
     */
    if (world.unitCount(team) >= POPULATION_CAP) {
      world.economy.refund(team, GIFT_TREASURY_VALUE);
      if (hero) world.heroes.recordReserve(team, hero, world.elapsed);
      return false;
    }

    const def = defOf(unitId);
    const zone = slot ? this.rankZone(team, slot) : this.dropZone(team);
    const airborne = 'ceiling' in def || def.kind === 2 /* Aircraft */;

    for (let attempt = 0; attempt < PLACEMENT_TRIES; attempt++) {
      const spot = scatter(zone.gx, zone.gy, zone.radius, () => world.rng.next());
      // Aircraft ignore the ground entirely; everything else needs somewhere to
      // stand, and the nav grid is the authority on that.
      if (airborne) {
        const flier = world.spawnUnit(def, team, spot.gx, spot.gy);
        if (!flier) {
          if (hero) {
            world.economy.refund(team, GIFT_TREASURY_VALUE);
            world.heroes.recordReserve(team, hero, world.elapsed);
          }
          return false;
        }
        if (hero) {
          world.heroes.attach(flier, hero, world.elapsed);
          world.applyHeroPresentation(flier, true);
        }
        // Flourish first: it decides when the light breaks, and the unit has to
        // be told to wait for that beat.
        this.flourish(team, spot.gx, spot.gy, hero !== null);
        this.mark(flier, donor);
        this.materialise(team, flier);
        return true;
      }
      /*
       * Vehicles form up; everything else disperses.
       *
       * The scatter is still what finds legal ground — it is what stops a squad
       * plugging its own drop zone — but a tank takes its place in the wedge
       * around that point instead of landing wherever the disc put it.
       */
      const isVehicle = def.kind === 1 /* Vehicle */;
      const slot = isVehicle ? this.wedgeSlot(team, spot.gx, spot.gy) : null;
      const aim = slot ?? { gx: spot.gx, gy: spot.gy, facing: 0 };

      const legal = world.nav.nearestPassable(
        Math.round(aim.gx), Math.round(aim.gy), MoveClass.Ground, 4,
      );
      if (!legal) continue;
      const clear = this.roomAt(team, legal.x, legal.y, def.kind === 1 /* Vehicle */);
      const unit = world.spawnUnit(def, team, clear.x + 0.5, clear.y + 0.5);
      // Recorded for `deployMarcher`, which needs the ground rather than a yes.
      if (unit) this.lastPlacement = { gx: unit.gx, gy: unit.gy };
      if (unit) {
        if (hero) {
          world.heroes.attach(unit, hero, world.elapsed);
          world.applyHeroPresentation(unit, true);
        }
        // The medic keeps the name of whoever sent it; see `MedicUnit.saves`.
        if (unit instanceof MedicUnit) unit.giftDonor = sender;
        /*
         * Anything that arrives by pod skips the golden summon entirely.
         *
         * Two arrivals playing over each other would be one muddle, and the pod
         * is the better one for this tier — a gift that reads as somebody
         * calling down orbital support rather than as somebody buying troops.
         * The unit is held invisible until its own pod cracks open.
         */
        if ((def as { dropPod?: boolean }).dropPod === true) {
          const pod = this.podSlot(team, unit.gx, unit.gy);
          unit.gx = pod.gx;
          unit.gy = pod.gy;
          unit.groundElevation = world.map.elevationAt(pod.gx | 0, pod.gy | 0);
          unit.materialiseSeconds = pod.landsIn + SUMMON_FLICKER;
          world.effects.schedule(pod.landsIn, () => this.podStrike(team, pod.gx, pod.gy));
          this.mark(unit, donor);
          // Named commanders always get their premium call-in beat. Ordinary
          // pod squads still keep the pod as their only arrival flourish.
          if (hero) this.flourish(team, pod.gx, pod.gy, true);
          world.strikeIncoming(team, pod.gx, pod.gy, 'gift');
          return true;
        }
        if (slot) {
          // Pointed at the enemy before it is even visible, so the wedge is a
          // wedge on the frame it appears rather than after everyone turns.
          unit.facing = slot.facing;
          if (!(unit instanceof RoadTitan)) {
            world.effects.spawnRollOut(unit.gx, unit.gy, unit.groundElevation, slot.facing);
          }
        }
        /*
         * A marksman does not land with the infantry.
         *
         * It goes straight to the ground it means to hold, and the arrival plays
         * up there instead of at the drop zone. The drop zone is still where it
         * is *created*, because that is where the legality checks above have
         * already done their work — this only moves it afterwards.
         */
        if (unit instanceof MarksmanUnit) unit.insert(world);
        this.flourish(team, unit.gx, unit.gy, hero !== null);
        if (hero?.kind === HeroKind.GoldenTank) {
          world.effects.spawnGoldenReveal(unit.gx, unit.gy, unit.groundElevation);
        } else if (hero?.kind === HeroKind.Colossus) {
          // Two planted feet, then its crown shield contracts around the hull:
          // the first frame already identifies this as the expensive chassis.
          world.effects.spawnTitanArrival(unit.gx, unit.gy, unit.groundElevation);
          world.effects.spawnColossusAegis(
            unit.gx, unit.gy, unit.groundElevation, TEAMS[team].accent,
          );
          world.effects.spawnColossusStomp(
            unit.gx, unit.gy, unit.groundElevation, TEAMS[team].accent,
          );
          world.camera.reportImpact(unit.gx, unit.gy, 13);
        } else if (hero?.kind === HeroKind.Titan) {
          /*
           * The paid-for engine announces itself before the hunt starts.
           *
           * This tier used to reuse the mech walker's planted-foot arrival. A
           * Road Titan is speed, not weight: twin exhausts cough, then the nitro
           * cracks against the brakes. The autonomous state machine owns every
           * later rev and pass; this one is strictly its entrance punctuation.
           */
          world.effects.spawnRoadTitanRev(
            unit.gx, unit.gy, unit.groundElevation, unit.facing, TEAMS[team].accent,
          );
          world.effects.schedule(0.3, () => {
            if (!unit.alive) return;
            world.effects.spawnRoadTitanBoost(
              unit.gx, unit.gy, unit.groundElevation, unit.facing, TEAMS[team].accent,
            );
          });
          world.camera.reportImpact(unit.gx, unit.gy, 7);
        }
        this.mark(unit, donor);
        this.materialise(team, unit);
        return true;
      }
    }
    if (hero) {
      world.economy.refund(team, GIFT_TREASURY_VALUE);
      world.heroes.recordReserve(team, hero, world.elapsed);
    }
    return false;
  }

  /**
   * Call in a strike where the fighting is.
   *
   * Aimed at the midpoint between the two armies rather than at the enemy base:
   * the front is where the audience is looking, and a nuke that lands on an empty
   * headquarters is a wasted thousand coins. Falls back to the enemy's centre of
   * mass, then to their base, so the gift always does something.
   */
  /**
   * Launch an orbital munition at a point already locked and telegraphed.
   *
   * Split from `strike` because the NUKE tier chooses its impact point five
   * seconds early — the reticle and the countdown are drawn against *that*
   * point, so the shot has to honour it rather than re-deriving a fresh aim at
   * launch and landing somewhere the circle was not.
   *
   * The munition is spawned high and almost directly overhead so it arrives
   * near-vertically. That is presentation: same unit, same 1,400 kinetic
   * damage, same 7-tile splash, same detonation path, same `strikeFloor`.
   *
   * @returns the munition's entity id, so kills can be attributed to it
   *   exactly, or 0 if nothing could be launched.
   */
  strikeAt(team: TeamId, unitId: string, gx: number, gy: number, sender = ''): number {
    const world = this.world;
    const def = defOf(unitId);
    // Barely offset, so the flight reads as a drop rather than a fly-past.
    const munition = world.spawnUnit(def, team, gx + 0.6, gy + 0.6);
    if (!munition) return 0;
    munition.z = Math.max(munition.z, ORBITAL_DROP_ALTITUDE);
    this.mark(munition, sender);
    munition.orderMove(Math.round(gx), Math.round(gy), world, 1);
    return munition.id;
  }

  strike(team: TeamId, unitId: string, sender = ''): boolean {
    const world = this.world;
    const enemy = world.enemyTeam(team);
    const ours = world.centreOfMass(team);
    const theirs = world.centreOfMass(enemy);

    const at = ours && theirs
      ? { gx: (ours.gx + theirs.gx) / 2, gy: (ours.gy + theirs.gy) / 2 }
      : theirs ?? world.homePosition(enemy);

    const def = defOf(unitId);
    // Launched short of the aim point on our side of it, so it flies in across
    // the front instead of appearing on top of the target.
    const home = world.homePosition(team);
    const dx = at.gx - home.gx;
    const dy = at.gy - home.gy;
    const length = Math.hypot(dx, dy) || 1;
    const launch = {
      gx: at.gx - (dx / length) * 12,
      gy: at.gy - (dy / length) * 12,
    };

    const missile = world.spawnUnit(def, team, launch.gx, launch.gy);
    if (!missile) return false;
    // Gifted munitions are marked and cut to as well — a strike somebody paid
    // a thousand coins for is the most watchable thing on the map.
    this.mark(missile, sender);
    this.flourish(team, launch.gx, launch.gy);

    // Point it at the front. Without a target a one-shot munition loiters.
    let victim = null;
    let bestD2 = 26 * 26;
    for (const unit of world.unitsOf(enemy)) {
      if (!unit.alive) continue;
      const d2 = (unit.gx - at.gx) ** 2 + (unit.gy - at.gy) ** 2;
      if (d2 < bestD2) { bestD2 = d2; victim = unit; }
    }
    if (victim) missile.orderAttack(victim, world);
    else missile.orderMove(Math.round(at.gx), Math.round(at.gy), world, 2);
    return true;
  }
}
