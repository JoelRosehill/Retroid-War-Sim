/**
 * Operations — the missing tier between a general's intent and a unit's legs.
 *
 * The simulation used to run exactly one plan at a time: a single wave state
 * machine that every combat unit belonged to. That single fact produced most of
 * what looked stupid on screen. The decisive crossing stayed empty because
 * "hold this ground" is not something a wave *is*. Captured outposts sat bare
 * because there was no such thing as a garrison. Thirty units stood in one clump
 * because there was no second place to be. And most of a fifty-strong roster
 * never appeared, because one blob only ever needs one recipe.
 *
 * An operation is a named objective that owns a slice of the army, runs its own
 * small state machine, and ends. Several run at once. That is the whole idea.
 */
import type { TeamId } from '../core/Config';

export const enum OpKind {
  /** Occupy a point and stay on it. */
  Hold = 0,
  /** Stage, then take a structure. */
  Assault = 1,
  /** Fast strike at economy; refuse the main battle. */
  Raid = 2,
  /** Sit across an approach and delay whatever comes down it. */
  Screen = 3,
  /** Walk an engineer somewhere and cover it while it builds. */
  Escort = 4,
  /** Meet an incoming force away from home. */
  Intercept = 5,
  /** Aircraft sortie against one target. */
  Airstrike = 6,
}

export const enum OpState {
  /** Waiting for enough of its assigned force to exist. */
  Forming = 0,
  /** Moving to the objective. */
  Moving = 1,
  /** Doing the thing — holding, assaulting, raiding. */
  Executing = 2,
  Succeeded = 3,
  Failed = 4,
}

/** What an operation wants its squad made of. Drives production demand. */
export const enum SquadRole {
  /** Rifles and gunners: bodies that take and hold ground. */
  Line = 0,
  /** Tanks and walkers: the punch. */
  Armour = 1,
  /** Artillery and mortars: reach, kept behind the line. */
  Siege = 2,
  /** Jeeps, scouts, commandos: speed over staying power. */
  Fast = 3,
  /** Anti-tank and AA: the answer to something specific. */
  Support = 4,
  /** Aircraft. */
  Air = 5,
  /** Engineers. */
  Engineer = 6,
}

export interface SquadNeed {
  readonly role: SquadRole;
  readonly count: number;
}

export const OP_NAMES: Readonly<Record<OpKind, string>> = {
  [OpKind.Hold]: 'HOLD',
  [OpKind.Assault]: 'ASSAULT',
  [OpKind.Raid]: 'RAID',
  [OpKind.Screen]: 'SCREEN',
  [OpKind.Escort]: 'ESCORT',
  [OpKind.Intercept]: 'INTERCEPT',
  [OpKind.Airstrike]: 'AIRSTRIKE',
};

let nextOpId = 1;

/** Restart operation numbering, for the same reason entity ids restart. */
export function resetOperationIds(): void {
  nextOpId = 1;
}

export class Operation {
  readonly id = nextOpId++;
  readonly members = new Set<number>();
  /**
   * Members released to fight. Everyone else is still on the start line.
   *
   * An operation does not send troops as they arrive. It gathers a wave, sends
   * the whole wave at once, and gathers the next one behind it — which is the
   * difference between an assault and a queue of single units walking into a
   * prepared position and dying one at a time.
   */
  readonly committed = new Set<number>();
  /** Sim time the wave now assembling began gathering. */
  waveOpenedAt = 0;
  /**
   * Sim time until which this operation is giving ground.
   *
   * A squad that fights a bigger force to the death achieves nothing but its own
   * destruction, and two such squads in the same place is a frontline that never
   * moves. Falling back stretches the pursuit out of line and hands whoever
   * comes next a flank to hit.
   */
  withdrawUntil = 0;
  /** Waves sent so far, for the log and the overlay. */
  waveCount = 0;

  state: OpState = OpState.Forming;
  /** Sim time this operation opened, and when it last changed state. */
  readonly openedAt: number;
  stateChangedAt: number;

  /** Where the operation happens. */
  gx: number;
  gy: number;
  /** Where its force gathers first; equal to the objective for Hold/Screen. */
  stageX: number;
  stageY: number;

  /** Entity id of the structure being attacked, when there is one. */
  targetEntityId = 0;
  /** Human-readable objective, for the log and the overlay. */
  label: string;
  /** Why this operation exists, for the log. */
  rationale = '';

  constructor(
    readonly team: TeamId,
    readonly kind: OpKind,
    readonly needs: readonly SquadNeed[],
    gx: number,
    gy: number,
    label: string,
    now: number,
  ) {
    this.gx = gx;
    this.gy = gy;
    this.stageX = gx;
    this.stageY = gy;
    this.label = label;
    this.openedAt = now;
    this.stateChangedAt = now;
    this.waveOpenedAt = now;
  }

  get name(): string {
    return `${OP_NAMES[this.kind]} ${this.label}`;
  }

  get wanted(): number {
    let total = 0;
    for (const need of this.needs) total += need.count;
    return total;
  }

  get isLive(): boolean {
    return this.state !== OpState.Succeeded && this.state !== OpState.Failed;
  }

  /** Operations that own ground rather than attacking it. */
  get isStatic(): boolean {
    return this.kind === OpKind.Hold || this.kind === OpKind.Screen;
  }

  setState(state: OpState, now: number): void {
    if (this.state === state) return;
    this.state = state;
    this.stateChangedAt = now;
  }

  age(now: number): number {
    return now - this.openedAt;
  }

  inState(now: number): number {
    return now - this.stateChangedAt;
  }
}

export interface OpLogEntry {
  readonly at: number;
  readonly team: TeamId;
  readonly opId: number;
  readonly name: string;
  readonly event: 'opened' | 'formed' | 'moving' | 'executing' | 'succeeded' | 'failed';
  readonly detail: string;
}

/**
 * A ring of recent operation events, so the console can show that the command
 * layer is doing what it claims rather than asking anyone to take it on trust.
 */
export class OperationLog {
  private readonly entries: OpLogEntry[] = [];
  private static readonly CAPACITY = 220;

  push(entry: OpLogEntry): void {
    this.entries.push(entry);
    if (this.entries.length > OperationLog.CAPACITY) this.entries.shift();
  }

  /** Most recent first. */
  recent(limit = 40, team: TeamId | null = null): OpLogEntry[] {
    const out: OpLogEntry[] = [];
    for (let i = this.entries.length - 1; i >= 0 && out.length < limit; i--) {
      const entry = this.entries[i];
      if (team !== null && entry.team !== team) continue;
      out.push(entry);
    }
    return out;
  }
}
