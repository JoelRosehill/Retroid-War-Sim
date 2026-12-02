/** Sequence-numbered battle events for replay, commentary and post-match recap. */
import type { TeamId } from '../core/Config';

interface BattleEventBase {
  readonly seq: number;
  readonly at: number;
  readonly gx: number;
  readonly gy: number;
}

export interface EntityDestroyedEvent extends BattleEventBase {
  readonly kind: 'destroyed';
  readonly entityId: number;
  readonly defId: string;
  readonly name: string;
  readonly team: TeamId;
  readonly cost: number;
  readonly structure: boolean;
  readonly headquarters: boolean;
  readonly killerId: number | null;
  readonly killerName: string | null;
  readonly killerTeam: TeamId | null;
}

export interface WaveLaunchedEvent extends BattleEventBase {
  readonly kind: 'wave-launched';
  readonly team: TeamId;
  readonly wave: number;
  readonly members: number;
  readonly target: string;
}

export interface WaveEndedEvent extends BattleEventBase {
  readonly kind: 'wave-ended';
  readonly team: TeamId;
  readonly wave: number;
  readonly members: number;
  readonly reason: 'wiped' | 'recalled' | 'stalled' | 'regrouped';
}

/** A capture point changed hands, or was pulled back to neutral. */
export interface OutpostCapturedEvent extends BattleEventBase {
  readonly kind: 'outpost-captured';
  readonly outpostId: number;
  /** Null when the point was dragged off an owner but not yet taken. */
  readonly team: TeamId | null;
  readonly previous: TeamId | null;
}

/** The war turning total: both commanders stop holding anything back. */
export interface EscalationEvent extends BattleEventBase {
  readonly kind: 'escalation';
  readonly phase: 'total-war';
}

export interface VictoryEvent extends BattleEventBase {
  readonly kind: 'victory';
  readonly winner: TeamId;
}

export type BattleEvent = EntityDestroyedEvent | WaveLaunchedEvent | WaveEndedEvent
  | OutpostCapturedEvent | EscalationEvent | VictoryEvent;
export type BattleEventInput = BattleEvent extends infer Event
  ? Event extends BattleEvent ? Omit<Event, 'seq'> : never
  : never;

const EVENT_CAPACITY = 512;

export class BattleLog {
  private readonly events: BattleEvent[] = [];
  private nextSequence = 1;

  emit(event: BattleEventInput): BattleEvent {
    const stored = { ...event, seq: this.nextSequence++ } as BattleEvent;
    this.events.push(stored);
    if (this.events.length > EVENT_CAPACITY) this.events.shift();
    return stored;
  }

  since(sequence: number): readonly BattleEvent[] {
    if (this.events.length === 0) return [];
    return this.events.filter((event) => event.seq > sequence);
  }

  recent(limit = 40): readonly BattleEvent[] {
    return this.events.slice(-Math.max(0, limit));
  }

  get latestSequence(): number { return this.nextSequence - 1; }
}
