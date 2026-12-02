/**
 * Who fired, at what, along which path — and which of those shots killed.
 *
 * ## Why this exists
 *
 * The replay tape records where everything *was*, thirty times a second. That
 * is enough to replay a battle and nowhere near enough to explain one: a
 * soldier falls over between two frames and nothing in the recording says which
 * of the forty units on screen shot him, with what, or from where. Every
 * complaint about the old replay — a reticle on empty ground, the killer out of
 * frame, no visible cause of death, a caption that counts bodies instead of
 * naming anybody — is that same missing fact wearing different clothes.
 *
 * So this records the *cause*: one small record per shot, the path it flew, and
 * the deaths it caused.
 *
 * ## Why a context rather than an argument
 *
 * `takeDamage(amount, type, world, source)` is called from fifteen places and
 * knows which weapon fired at four of them. Threading the weapon through would
 * touch every call site, every subclass override, and the several paths that
 * deal damage with no weapon at all.
 *
 * It is also unnecessary. Damage application is synchronous: the hit, the
 * death, `notifyDestroyed`, `recordLoss` and the tape's cue all happen inside
 * the `takeDamage` call. A shot marked current for the length of that call is
 * exactly as precise as an argument would be, and the handful of sites that
 * know their weapon are the only ones that change.
 *
 * ## Why the path is recorded rather than reconstructed
 *
 * A straight line from muzzle to corpse is wrong for most of the weapons in
 * this game. Artillery arcs over a ridge, a missile turns after its target, a
 * capital ship's lance sweeps across the ground. Drawing the shot afterwards
 * from its two endpoints would draw a shot that was never fired — so the
 * samples are taken while it is still in the air.
 *
 * ## Cost
 *
 * Records are pooled and their samples live in a fixed `Float32Array`, so a
 * match at full intensity allocates nothing here after the first second. Only a
 * shot that actually kills is promoted to a `KillRecord`, which is the one
 * object in this file allowed to be ordinary garbage — a few a minute, against
 * several hundred shots a second.
 */
import type { TeamId } from '../core/Config';
import { EntityKind, type WeaponDef } from '../data/types';
import type { SimEntity } from '../entities/SimEntity';
import { HeroKind, heroDisplayName } from './Heroes';

/**
 * What a shot looks like, which is not the same question as what it does.
 *
 * `sniper` and `artillery` are their own classes rather than shades of `bullet`
 * and `shell` because the trajectory renderer draws them differently and the
 * viewer is meant to read the weapon off the line without being told. The rest
 * follow the projectile kinds the weapon definitions already use.
 */
export type WeaponClass =
  | 'bullet' | 'sniper' | 'shell' | 'artillery' | 'rocket' | 'plasma'
  | 'beam' | 'explosion' | 'crush' | 'orbital' | 'melee' | 'other';

/** Flat `t, x, y, z` quadruples. Flat because this crosses the wire as JSON. */
export type PathSamples = readonly number[];

/**
 * Samples kept per shot.
 *
 * Sixteen is enough to redraw any arc in this game as a smooth polyline, and
 * the sampler halves its own rate when it fills rather than truncating — so a
 * three-second artillery flight and a quarter-second rifle round both come out
 * evenly covered end to end.
 */
const MAX_SAMPLES = 16;
/** Seconds between samples, before any halving. */
const SAMPLE_EVERY = 0.05;
/** Live shot records. Well past what a heavy engagement has in the air at once. */
const SHOT_POOL = 96;
/** Recent damage rows kept for the assist list. */
const DAMAGE_RING = 512;
/** Seconds of damage that count as an assist on a kill. */
const ASSIST_WINDOW = 5;
/** Assists carried on a record. The card has room for one; two is for the log. */
const MAX_ASSISTS = 2;
/** Recent kills kept so a revenge kill can be recognised. */
const KILL_RING = 96;
/** Seconds within which answering a kill counts as revenge. */
const REVENGE_WINDOW = 10;
/**
 * Tiles searched for a friend of the victim before calling it an ace kill.
 *
 * The brief asks for "the last of a squad", and this game has no squads — it
 * has operations, positions and crowds. The nearest honest question is whether
 * anybody on the victim's side was still standing close enough to be with them,
 * which is what makes a death read as the end of something rather than as one
 * more casualty in a line.
 */
const ACE_RADIUS = 8;

/** One end of a kill: the shooter as they were at fire, the victim at death. */
export interface KillActor {
  readonly id: number;
  readonly defId: string;
  /** Display name, hero-aware — `[DONOR] GOLDEN TANK` where that applies. */
  readonly name: string;
  readonly team: TeamId;
  /** The viewer who paid for this unit, when one did. */
  readonly donor: string | null;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  /** 0..1, at the moment that matters: the killer at fire, the victim at death. */
  readonly health: number;
  readonly kind: EntityKind;
}

/** Somebody else the same shot killed. */
export interface KillExtra {
  readonly id: number;
  readonly name: string;
  readonly team: TeamId;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly at: number;
}

/**
 * One killing blow, complete enough to replay without the world it came from.
 *
 * Plain data on purpose. This is what the world server broadcasts to every page
 * so all of them frame the same shot — a page replicating the war has no idea
 * who fired, and working it out locally is how the broadcast ended up showing a
 * different replay in every window. See `Snapshot.ts`.
 */
export interface KillRecord {
  readonly at: number;
  /** Null only for deaths with no unit behind them; see `sourceLabel`. */
  readonly killer: KillActor | null;
  /** What to name when there is no killer to name — `ORBITAL STRIKE`, `MINE`. */
  readonly sourceLabel: string | null;
  readonly victim: KillActor;
  readonly weapon: {
    readonly name: string;
    readonly class: WeaponClass;
    /** Blast radius in tiles; 0 for a single-target weapon. */
    readonly splash: number;
  };
  readonly shot: {
    readonly firedAt: number;
    readonly impactAt: number;
    readonly ox: number; readonly oy: number; readonly oz: number;
    readonly ix: number; readonly iy: number; readonly iz: number;
    readonly samples: PathSamples;
  };
  /** Everyone else this same shot killed, in the order they fell. */
  alsoKilled: KillExtra[];
  readonly assists: readonly { readonly name: string; readonly damage: number }[];
  readonly distance: number;
  /** False when the shooter was already dead by the time this landed. */
  readonly killerAlive: boolean;
  /** The victim had killed one of the killer's side moments earlier. */
  readonly revenge: boolean;
  /** Nobody of the victim's side was left standing nearby. */
  readonly ace: boolean;
  readonly friendlyFire: boolean;
  readonly victimIsTitan: boolean;
  /** Filled by `scoreKill`, and again whenever another victim is added. */
  score: number;
}

/**
 * How much this kill is worth showing.
 *
 * A pure function of the record, deliberately: the world server scores a kill
 * to decide whether to cut to it, and every page reads that same score back off
 * the wire. Anything that consulted the live world here would let the two
 * disagree, which is the exact failure the authoritative replay exists to end.
 *
 * The numbers are the brief's. What they encode, in a sentence: a rifleman
 * shooting a rifleman is not television, and everything that is — several
 * bodies from one shot, a long shot, something expensive, somebody's gift, a
 * last stand — clears the bar on its own.
 */
export function scoreKill(record: KillRecord): number {
  let score = 10;
  score += record.alsoKilled.length * 25;
  if (record.distance > 15) score += ((record.distance - 15) / 10) * 15;

  const victim = record.victim;
  if (victim.defId === 'lightTank' || victim.defId === 'heavyTank') score += 20;
  if (victim.kind === EntityKind.Aircraft) score += 30;
  if (record.victimIsTitan) score += 60;

  if (record.killer?.donor) score += 30;
  if (victim.donor) score += 30;
  if (record.killer && record.killer.health < 0.25) score += 20;
  if (record.killer?.kind === EntityKind.Infantry
    && victim.kind === EntityKind.Vehicle) score += 35;

  const weapon = record.weapon.class;
  if (weapon === 'crush') score += 25;
  if (weapon === 'beam' || weapon === 'orbital') score += 20;
  if (record.revenge) score += 15;
  if (record.ace) score += 30;
  return Math.round(score);
}

/** A shot in flight, or one that has just landed. Pooled; never handed out raw. */
class ShotRecord {
  live = false;
  firedAt = 0;
  impactAt = 0;
  ox = 0; oy = 0; oz = 0;
  ix = 0; iy = 0; iz = 0;
  weaponName = '';
  weaponClass: WeaponClass = 'other';
  splash = 0;
  sourceLabel: string | null = null;

  shooter: SimEntity | null = null;
  /** Read at fire, because the shooter may be dead by the time this lands. */
  shooterId = 0;
  shooterDefId = '';
  shooterName = '';
  shooterTeam: TeamId = 0;
  shooterDonor: string | null = null;
  shooterKind: EntityKind = EntityKind.Infantry;
  shooterX = 0; shooterY = 0; shooterZ = 0;
  shooterHealth = 1;

  readonly samples = new Float32Array(MAX_SAMPLES * 4);
  sampleCount = 0;
  sampleEvery = SAMPLE_EVERY;
  lastSampleAt = -Infinity;

  /** The record this shot's first kill produced, so later victims join it. */
  kill: KillRecord | null = null;

  reset(): void {
    this.live = false;
    this.shooter = null;
    this.kill = null;
    this.sampleCount = 0;
    this.sampleEvery = SAMPLE_EVERY;
    this.lastSampleAt = -Infinity;
    this.sourceLabel = null;
  }

  push(t: number, x: number, y: number, z: number): void {
    if (this.sampleCount >= MAX_SAMPLES) this.halve();
    const at = this.sampleCount * 4;
    this.samples[at] = t;
    this.samples[at + 1] = x;
    this.samples[at + 2] = y;
    this.samples[at + 3] = z;
    this.sampleCount++;
    this.lastSampleAt = t;
  }

  /**
   * Drop every other sample and sample half as often from here on.
   *
   * One fixed interval cannot cover both a rifle round that is in the air for a
   * fifth of a second and an artillery shell that is up for three. Truncating
   * at sixteen would record the first second of a long arc and nothing after
   * it, drawing a line that stops in mid-air. Halving keeps the coverage even
   * over any flight time, for one pass over sixty-four floats.
   */
  private halve(): void {
    let out = 0;
    for (let i = 0; i < this.sampleCount; i += 2) {
      const from = i * 4;
      const to = out * 4;
      this.samples[to] = this.samples[from];
      this.samples[to + 1] = this.samples[from + 1];
      this.samples[to + 2] = this.samples[from + 2];
      this.samples[to + 3] = this.samples[from + 3];
      out++;
    }
    this.sampleCount = out;
    this.sampleEvery *= 2;
  }

  flatSamples(): number[] {
    const out: number[] = [];
    for (let i = 0; i < this.sampleCount * 4; i++) out.push(this.samples[i]);
    return out;
  }
}

/** Opaque handle: callers hold shots, they never read or write them. */
export interface ShotHandle { readonly firedAt: number }

interface DamageRow { victimId: number; sourceName: string; amount: number; at: number }
/** `killerId` took `victimTeam`'s unit down at `at`. Drives the revenge test. */
interface KillRow { killerId: number; victimTeam: TeamId; at: number }

/** The slice of the world this needs. Narrow, so a probe can stand one up. */
export interface KillWorld {
  readonly unitHash: {
    query(gx: number, gy: number, radius: number, fn: (entity: SimEntity) => void): void;
  };
}

export class ShotLog {
  private readonly pool: ShotRecord[] = [];
  private next = 0;
  /** The shot whose damage is being applied right now. See the header. */
  private context: ShotRecord | null = null;

  private readonly damage: DamageRow[] = [];
  private damageHead = 0;
  private readonly kills: KillRow[] = [];
  private killHead = 0;

  /** Simulation time, set by the world each tick so nothing needs an argument. */
  now = 0;

  constructor() {
    for (let i = 0; i < SHOT_POOL; i++) this.pool.push(new ShotRecord());
  }

  /**
   * Start recording a shot.
   *
   * The pool is a ring and is deliberately not checked for exhaustion: a record
   * still in flight after ninety-six more shots have been fired has been in the
   * air a very long time, and losing its path costs one replay its trajectory.
   * Refusing to fire, or growing the pool without limit, are both worse answers
   * to a presentation problem.
   */
  open(
    shooter: SimEntity | null, weaponName: string, weaponClass: WeaponClass,
    splash: number, ox: number, oy: number, oz: number,
    sourceLabel: string | null = null,
  ): ShotHandle {
    const shot = this.pool[this.next];
    this.next = (this.next + 1) % SHOT_POOL;
    shot.reset();
    shot.live = true;
    shot.firedAt = this.now;
    shot.impactAt = this.now;
    shot.ox = ox; shot.oy = oy; shot.oz = oz;
    shot.ix = ox; shot.iy = oy; shot.iz = oz;
    shot.weaponName = weaponName;
    shot.weaponClass = weaponClass;
    shot.splash = splash;
    shot.sourceLabel = sourceLabel;

    shot.shooter = shooter;
    shot.shooterId = shooter?.id ?? 0;
    shot.shooterDefId = shooter?.def.id ?? '';
    shot.shooterName = shooter ? heroDisplayName(shooter) : (sourceLabel ?? 'UNKNOWN');
    shot.shooterTeam = shooter?.team ?? 0;
    shot.shooterDonor = shooter ? donorOf(shooter) : null;
    shot.shooterKind = shooter?.def.kind ?? EntityKind.Infantry;
    shot.shooterX = shooter?.centreX ?? ox;
    shot.shooterY = shooter?.centreY ?? oy;
    shot.shooterZ = shooter ? shooter.z + shooter.groundElevation : oz;
    shot.shooterHealth = shooter?.healthFraction ?? 1;
    shot.push(this.now, ox, oy, oz);
    return shot;
  }

  /** Record where a round is now, if enough time has passed to be worth a point. */
  sample(handle: ShotHandle | null, x: number, y: number, z: number): void {
    const shot = handle as ShotRecord | null;
    if (!shot || !shot.live) return;
    if (this.now - shot.lastSampleAt < shot.sampleEvery) return;
    shot.push(this.now, x, y, z);
  }

  /** Where it landed. Always sampled, whatever the interval says. */
  land(handle: ShotHandle | null, x: number, y: number, z: number): void {
    const shot = handle as ShotRecord | null;
    if (!shot || !shot.live) return;
    shot.impactAt = this.now;
    shot.ix = x; shot.iy = y; shot.iz = z;
    shot.push(this.now, x, y, z);
  }

  /**
   * Mark this shot as the cause of whatever damage happens next.
   *
   * Always paired with `end`. Nesting is not supported and does not occur: a
   * detonation applies its damage to every victim inside one call, and nothing
   * in the game fires a weapon from inside a damage handler.
   */
  begin(handle: ShotHandle | null): void {
    this.context = (handle as ShotRecord | null) ?? null;
  }

  end(): void { this.context = null; }

  /** Fired and landed in one instant: hitscan, beams, contact detonations. */
  instant(
    shooter: SimEntity | null, weaponName: string, weaponClass: WeaponClass,
    splash: number, ox: number, oy: number, oz: number,
    ix: number, iy: number, iz: number, sourceLabel: string | null = null,
  ): ShotHandle {
    const shot = this.open(shooter, weaponName, weaponClass, splash, ox, oy, oz, sourceLabel);
    this.land(shot, ix, iy, iz);
    return shot;
  }

  /** Remember a hit for the assist list. Cheap enough for every round that lands. */
  noteDamage(victim: SimEntity, source: SimEntity | null, amount: number): void {
    if (!source || amount <= 0 || source.team === victim.team) return;
    const row = this.damage[this.damageHead] ??= {
      victimId: 0, sourceName: '', amount: 0, at: 0,
    };
    row.victimId = victim.id;
    row.sourceName = heroDisplayName(source);
    row.amount = amount;
    row.at = this.now;
    this.damageHead = (this.damageHead + 1) % DAMAGE_RING;
  }

  /**
   * Turn the current shot into a kill record, or add a victim to the one it has
   * already produced.
   *
   * @returns the record when this death is the one worth replaying, and null
   * when it is not — either because nothing recorded what killed this unit, or
   * because the shot has already reported a victim and this one has simply
   * joined it. A null here is a death the replay system must not offer to show.
   */
  attribute(victim: SimEntity, killer: SimEntity | null, world: KillWorld): KillRecord | null {
    if (killer) this.pushKill(killer.id, victim.team);
    const shot = this.context;
    if (!shot || !shot.live) return null;
    /*
     * A death inside somebody else's shot is not this shot's kill.
     *
     * Splash runs over every entity in a radius and a unit can expire during
     * that pass for a reason of its own — a burning wreck, a expiring aircraft.
     * Matching the killer against the shooter is the only thing that keeps the
     * record honest, and an honest null is always better than a confident lie:
     * the replay would name the wrong unit as the killer, in large letters, on
     * the freeze frame.
     */
    if (killer && shot.shooterId !== 0 && killer.id !== shot.shooterId) return null;

    const extra: KillExtra = {
      id: victim.id,
      name: heroDisplayName(victim),
      team: victim.team,
      x: victim.centreX,
      y: victim.centreY,
      z: victim.z + victim.groundElevation,
      at: this.now,
    };

    if (shot.kill) {
      shot.kill.alsoKilled.push(extra);
      shot.kill.score = scoreKill(shot.kill);
      return null;
    }

    const record: KillRecord = {
      at: this.now,
      killer: shot.shooterId === 0 ? null : {
        id: shot.shooterId,
        defId: shot.shooterDefId,
        name: shot.shooterName,
        team: shot.shooterTeam,
        donor: shot.shooterDonor,
        x: shot.shooterX,
        y: shot.shooterY,
        z: shot.shooterZ,
        health: shot.shooterHealth,
        kind: shot.shooterKind,
      },
      sourceLabel: shot.sourceLabel,
      victim: {
        id: victim.id,
        defId: victim.def.id,
        name: heroDisplayName(victim),
        team: victim.team,
        donor: donorOf(victim),
        x: victim.centreX,
        y: victim.centreY,
        z: victim.z + victim.groundElevation,
        health: 0,
        kind: victim.def.kind,
      },
      weapon: { name: shot.weaponName, class: shot.weaponClass, splash: shot.splash },
      shot: {
        firedAt: shot.firedAt,
        impactAt: shot.impactAt,
        ox: shot.ox, oy: shot.oy, oz: shot.oz,
        ix: shot.ix, iy: shot.iy, iz: shot.iz,
        samples: shot.flatSamples(),
      },
      alsoKilled: [],
      assists: this.assistsFor(victim.id, shot.shooterName),
      distance: Math.hypot(victim.centreX - shot.shooterX, victim.centreY - shot.shooterY),
      killerAlive: shot.shooter?.alive === true,
      revenge: this.wasRevenge(victim.id, shot.shooterTeam),
      ace: this.wasAce(victim, world),
      friendlyFire: killer !== null && killer.team === victim.team,
      victimIsTitan: victim.def.id === 'mechWalker'
        || victim.def.id === 'roadTitan'
        || victim.hero?.kind === HeroKind.Titan
        || victim.hero?.kind === HeroKind.Colossus,
      score: 0,
    };
    record.score = scoreKill(record);
    shot.kill = record;
    return record;
  }

  /** Top contributors to this victim's death, other than the killer. */
  private assistsFor(
    victimId: number, killerName: string,
  ): { name: string; damage: number }[] {
    const totals = new Map<string, number>();
    for (const row of this.damage) {
      if (!row || row.victimId !== victimId) continue;
      if (this.now - row.at > ASSIST_WINDOW) continue;
      if (row.sourceName === killerName) continue;
      totals.set(row.sourceName, (totals.get(row.sourceName) ?? 0) + row.amount);
    }
    return [...totals]
      .sort((a, b) => b[1] - a[1])
      .slice(0, MAX_ASSISTS)
      .map(([name, damage]) => ({ name, damage: Math.round(damage) }));
  }

  private pushKill(killerId: number, victimTeam: TeamId): void {
    const row = this.kills[this.killHead] ??= { killerId: 0, victimTeam: 0, at: 0 };
    row.killerId = killerId;
    row.victimTeam = victimTeam;
    row.at = this.now;
    this.killHead = (this.killHead + 1) % KILL_RING;
  }

  /**
   * Did this victim kill one of the shooter's side in the last few seconds?
   *
   * Read off the same ring the kills are pushed into, so it costs one scan of
   * ninety-six rows and no bookkeeping anywhere else in the game.
   */
  private wasRevenge(victimId: number, shooterTeam: TeamId): boolean {
    for (const row of this.kills) {
      if (!row || this.now - row.at > REVENGE_WINDOW) continue;
      if (row.killerId === victimId && row.victimTeam === shooterTeam) return true;
    }
    return false;
  }

  /** Was anybody of the victim's own side still standing near them? */
  private wasAce(victim: SimEntity, world: KillWorld): boolean {
    let friends = 0;
    world.unitHash.query(victim.centreX, victim.centreY, ACE_RADIUS, (other) => {
      if (other !== victim && other.alive && other.team === victim.team) friends++;
    });
    return friends === 0;
  }

  /** Forget everything. Called when a match ends and the world is rebuilt. */
  clear(): void {
    for (const shot of this.pool) shot.reset();
    this.context = null;
    this.damage.length = 0;
    this.damageHead = 0;
    this.kills.length = 0;
    this.killHead = 0;
  }
}

/** Weapon definition to shot class, for everything that fires through `fire`. */
export function weaponClassOf(weapon: WeaponDef): WeaponClass {
  switch (weapon.projectile) {
    case 'hitscan':
      // An aimed shot with a long cooldown is a sniper whatever the definition
      // calls it; a rifle firing four times a second is not. The line the
      // replay draws is the difference between the two.
      return weapon.aimed === true || weapon.cooldown >= 2.5 ? 'sniper' : 'bullet';
    case 'beam': return 'beam';
    case 'bolt': return 'plasma';
    case 'shell': return weapon.arcing === true ? 'artillery' : 'shell';
    case 'rocket':
    case 'missile': return 'rocket';
    case 'bomb': return 'explosion';
    case 'none': return (weapon.splash ?? 0) > 0 ? 'explosion' : 'melee';
    default: return 'other';
  }
}

/** The viewer who paid for this unit, if one did. */
function donorOf(entity: SimEntity): string | null {
  const hero = entity.hero;
  if (hero) return hero.donor;
  // A capital ship carries its donor directly; nothing else in the game does.
  const donor = (entity as { donor?: string }).donor;
  return donor ? donor : null;
}
