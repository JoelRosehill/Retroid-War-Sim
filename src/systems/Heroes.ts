/**
 * Persistent identity and combat results for units a viewer put their name on.
 *
 * A hero is deliberately metadata on an ordinary simulation entity. It still
 * paths, targets, joins operations and dies through the same code as every other
 * unit; this module only gives the presentation and reporting layers a stable
 * name and a small, authoritative record of what it accomplished.
 */
import type { TeamId } from '../core/Config';
import type { SimEntity } from '../entities/SimEntity';

/** Visual/product identity. Generic commanders must not inherit Golden Tank art. */
export enum HeroKind {
  Generic = 0,
  GoldenTank = 1,
  /**
   * The named Road Titan a viewer unleashes. See the `ROAD TITAN` tier.
   *
   * Its own kind rather than `Generic` because this product has a persistent
   * owner, an arrival, a combat record and a chassis that exists nowhere else.
   * The enum value is retained so older snapshot readers keep their wire shape.
   */
  Titan = 2,
  /**
   * The purpose-built 7,000-coin Colossus, and the only chassis that leaves a
   * monument. See the `TITAN` tier and `Monuments`.
   *
   * Its own kind rather than a flag on `Titan` because exactly one thing in the
   * game is allowed to set a permanent landmark, and that permission should be
   * impossible to acquire by accident. A Road Titan is `Titan` and its wreck
   * clears; this one is `Colossus` and its wreck stays. Nothing else can
   * ever be either.
   */
  Colossus = 3,
}

/** Lifecycle facts consumed by live presentation and replicated viewers. */
export enum HeroEventKind {
  Inbound = 0,
  Deployed = 1,
  Reserve = 2,
  Milestone = 3,
  Fallen = 4,
  Survived = 5,
}

/** Attribution carried by the commander-only gift path before a unit exists. */
export interface HeroDeployContext {
  readonly kind: HeroKind;
  readonly donor: string;
}

/** Persistent per-unit state. Mutable counters are authoritative simulation data. */
export interface HeroIdentity {
  readonly kind: HeroKind;
  readonly donor: string;
  readonly serial: number;
  readonly spawnedAt: number;
  kills: number;
  damage: number;
  structures: number;
  /**
   * Credits this hero's kills have paid into its side's treasury.
   *
   * Only the golden tank earns any — see `MIDAS_SHARE` — and it is on the
   * record rather than only in the treasury so the card can say it. A number
   * a viewer can point at is the whole reason the ability exists.
   */
  bounty: number;
}

/** A bounded lifecycle/result row that remains useful after its entity is gone. */
export interface HeroEvent {
  readonly seq: number;
  readonly type: HeroEventKind;
  readonly at: number;
  readonly team: TeamId;
  readonly entityId: number | null;
  readonly heroKind: HeroKind;
  readonly donor: string;
  /** Null until a body was successfully deployed. */
  readonly serial: number | null;
  readonly kills: number;
  readonly damage: number;
  readonly structures: number;
  /** Seconds the deployed body survived; zero before deployment. */
  readonly survival: number;
}

export const HERO_DONOR_MAX_VISIBLE = 24;
const HERO_EVENT_CAPACITY = 96;
const MILESTONE_KILLS = new Set([1, 3, 5, 10, 20, 30, 50]);

/** C0/C1 controls and the Unicode bidi controls that can visually reorder UI. */
const CONTROLS = /[\u0000-\u001f\u007f-\u009f]/gu;
const BIDI_CONTROLS = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu;

/**
 * Keep at most `max` user-visible characters without splitting an emoji.
 *
 * `Intl.Segmenter` counts grapheme clusters rather than UTF-16 code units, so a
 * flag, skin-tone emoji or letter with a combining mark remains one visible
 * character. The fallback still preserves Unicode code points on older engines.
 */
export function truncateVisibleCharacters(value: string, max: number): string {
  const limit = Math.max(0, Math.floor(max));
  if (limit === 0 || value.length === 0) return '';

  if (typeof Intl.Segmenter === 'function') {
    const segments = new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(value);
    let result = '';
    let count = 0;
    for (const entry of segments) {
      if (count++ >= limit) break;
      result += entry.segment;
    }
    return result;
  }
  return Array.from(value).slice(0, limit).join('');
}

/** Safe, compact text for a world label, ticker, JSON row or replay caption. */
export function sanitizeHeroDonor(value: string): string {
  const clean = String(value ?? '')
    .replace(BIDI_CONTROLS, '')
    // Treat controls as separators so `ONE\nTWO` cannot silently become `ONETWO`.
    .replace(CONTROLS, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
  const usable = clean || 'VIEWER';
  const clipped = truncateVisibleCharacters(usable, HERO_DONOR_MAX_VISIBLE);
  if (clipped === usable) return clipped;
  return `${truncateVisibleCharacters(usable, HERO_DONOR_MAX_VISIBLE - 1)}…`;
}

/** Name used by kill feeds, battle logs and any future unit card. */
export function heroDisplayName(entity: Pick<SimEntity, 'def' | 'hero'>): string {
  const hero = entity.hero;
  if (!hero) return entity.def.name;
  if (hero.kind === HeroKind.GoldenTank) return `[${hero.donor}] GOLDEN TANK`;
  if (hero.kind === HeroKind.Titan) return `[${hero.donor}] ROAD TITAN`;
  return `[${hero.donor}] ${entity.def.name}`;
}

/** The immediate acknowledgement promised by a named commander gift. */
export function heroInboundNotice(context: HeroDeployContext): string {
  const donor = sanitizeHeroDonor(context.donor);
  if (context.kind === HeroKind.GoldenTank) {
    return `[${donor}] CALLED IN A GOLDEN TANK — INBOUND`;
  }
  if (context.kind === HeroKind.Titan) return `[${donor}] UNLEASHED A ROAD TITAN — INBOUND`;
  if (context.kind === HeroKind.Colossus) {
    return `[${donor}] AWAKENED A COLOSSUS — INBOUND`;
  }
  return `[${donor}] CALLED IN A NAMED HERO — INBOUND`;
}

function survival(hero: HeroIdentity, at: number): number {
  return Math.max(0, at - hero.spawnedAt);
}

/**
 * Match-scoped hero serials and bounded result history.
 *
 * The living source is injected by `World`; no second entity registry is kept,
 * so reaping a unit cannot leave a stale "active hero" behind.
 */
export class HeroSystem {
  /** Next numeral is scoped to one donor, side and hero product. */
  private readonly serials = new Map<string, number>();
  private nextSequence = 1;
  private readonly history: HeroEvent[] = [];

  constructor(private readonly entities: (() => readonly SimEntity[]) | null = null) {}

  active(): readonly SimEntity[] {
    return (this.entities?.() ?? []).filter((entity) => entity.alive && entity.hero !== null);
  }

  recent(limit = 24): readonly HeroEvent[] {
    return this.history.slice(-Math.max(0, limit));
  }

  results(limit = 24): readonly HeroEvent[] {
    const rows = this.history.filter((event) => event.type === HeroEventKind.Reserve
      || event.type === HeroEventKind.Fallen || event.type === HeroEventKind.Survived);
    return rows.slice(-Math.max(0, limit));
  }

  recordInbound(team: TeamId, context: HeroDeployContext, at: number): void {
    this.push({
      type: HeroEventKind.Inbound, at, team, entityId: null,
      heroKind: context.kind, donor: sanitizeHeroDonor(context.donor), serial: null,
      kills: 0, damage: 0, structures: 0, survival: 0,
    });
  }

  /** Allocate a serial only once a real body has reached the field. */
  attach(entity: SimEntity, context: HeroDeployContext, at: number): HeroIdentity {
    const donor = sanitizeHeroDonor(context.donor);
    const serialKey = `${entity.team}:${context.kind}:${donor}`;
    const serial = (this.serials.get(serialKey) ?? 0) + 1;
    this.serials.set(serialKey, serial);
    const hero: HeroIdentity = {
      kind: context.kind,
      donor,
      serial,
      spawnedAt: at,
      kills: 0,
      damage: 0,
      structures: 0,
      bounty: 0,
    };
    entity.hero = hero;
    this.pushFor(HeroEventKind.Deployed, entity, at);
    return hero;
  }

  /** A population-capped call-in became treasury support and no body arrived. */
  recordReserve(team: TeamId, context: HeroDeployContext, at: number): void {
    this.push({
      type: HeroEventKind.Reserve, at, team, entityId: null,
      heroKind: context.kind, donor: sanitizeHeroDonor(context.donor), serial: null,
      kills: 0, damage: 0, structures: 0, survival: 0,
    });
  }

  /** Canonical kill accounting, called exactly once from `World.notifyDestroyed`. */
  recordDestruction(victim: SimEntity, killer: SimEntity | null, at: number): void {
    if (killer?.hero && killer.team !== victim.team) {
      if (victim.isStructure) killer.hero.structures++;
      else killer.hero.kills++;

      const baseBreaker = victim.isStructure && killer.hero.structures === 1;
      const killMilestone = !victim.isStructure && (MILESTONE_KILLS.has(killer.hero.kills)
        || (killer.hero.kills > 50 && killer.hero.kills % 25 === 0));
      if (baseBreaker || killMilestone) {
        this.pushFor(HeroEventKind.Milestone, killer, at);
      }
    }

    if (victim.hero) this.pushFor(HeroEventKind.Fallen, victim, at);
  }

  /** Snapshot every named survivor once when the match is decided. */
  recordSurvivors(entities: readonly SimEntity[], at: number): void {
    for (const entity of entities) {
      if (entity.alive && entity.hero) this.pushFor(HeroEventKind.Survived, entity, at);
    }
  }

  /** Replace replicated history without manufacturing local lifecycle events. */
  overwriteRecent(events: readonly HeroEvent[]): void {
    this.history.length = 0;
    const start = Math.max(0, events.length - HERO_EVENT_CAPACITY);
    for (let i = start; i < events.length; i++) this.history.push(events[i]);
    const newest = this.history[this.history.length - 1];
    if (newest) this.nextSequence = newest.seq + 1;
  }

  private pushFor(type: HeroEventKind, entity: SimEntity, at: number): void {
    const hero = entity.hero;
    if (!hero) return;
    this.push({
      type, at, team: entity.team, entityId: entity.id,
      heroKind: hero.kind, donor: hero.donor, serial: hero.serial,
      kills: hero.kills, damage: hero.damage, structures: hero.structures,
      survival: survival(hero, at),
    });
  }

  private push(event: Omit<HeroEvent, 'seq'>): void {
    this.history.push({ ...event, seq: this.nextSequence++ });
    if (this.history.length > HERO_EVENT_CAPACITY) this.history.shift();
  }
}
