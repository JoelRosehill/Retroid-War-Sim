/**
 * What the interface needs to know about a commander.
 *
 * The HUD, the strategy overlay, the minimap and the console all used to take an
 * `AIController` — the whole general, including the part that decides things. On
 * a page that is watching a world running somewhere else there is no such object
 * to hand them: the decisions were made on the server and only their result came
 * down the wire.
 *
 * So the interface takes this instead. `AIController` satisfies it as it stands,
 * and `StreamedCommander` satisfies it from a snapshot, which means one set of
 * panels serves both a locally-simulated match and a replicated one without a
 * branch anywhere in the drawing code.
 */
import type { TeamId } from '../core/Config';
import type { AISnapshot } from '../ai/AIController';
import type { OperationRow, SideState } from './Snapshot';

/**
 * The slice of an `Operation` that gets drawn.
 *
 * `Operation` itself carries squad needs, commitment sets, wave timers and state
 * transitions, none of which any view reads. This is the part that does.
 */
export interface OperationView {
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
  readonly members: ReadonlySet<number>;
}

export interface CommanderView {
  readonly team: TeamId;
  readonly officers: { readonly live: readonly OperationView[] };
  readonly currentPlay: string | null;
  snapshot(): AISnapshot;
}

/** One side of a replicated match, rebuilt from each snapshot as it lands. */
export class StreamedCommander implements CommanderView {
  readonly officers: { live: OperationView[] } = { live: [] };
  private state: SideState | null = null;

  constructor(readonly team: TeamId) {}

  get currentPlay(): string | null {
    return this.state?.play ?? null;
  }

  /** The coin and research ledgers, which the replica writes into the world. */
  get side(): SideState | null { return this.state; }

  apply(state: SideState, ops: readonly OperationRow[]): void {
    this.state = state;
    this.officers.live = ops
      .filter((op) => op.team === this.team)
      .map((op) => ({
        team: op.team,
        kind: op.kind,
        state: op.state,
        gx: op.gx,
        gy: op.gy,
        stageX: op.stageX,
        stageY: op.stageY,
        isStatic: op.isStatic,
        wanted: op.wanted,
        name: op.name,
        rationale: op.rationale,
        // `size` is the true membership; `members` is the drawable sample. The
        // overlay's "12/20 assigned" therefore stays honest even though only the
        // first forty ids travel.
        members: new StreamedMembers(op.members, op.size),
      }));
  }

  snapshot(): AISnapshot {
    const state = this.state;
    return {
      team: this.team,
      wave: state?.wave ?? 0,
      armySize: state?.armySize ?? 0,
      attackers: state?.attackers ?? 0,
      posture: state?.posture ?? '',
      target: state?.target ?? null,
      points: {
        attack: state?.doctrine[0] ?? 0,
        defence: state?.doctrine[1] ?? 0,
        research: state?.doctrine[2] ?? 0,
        economy: state?.doctrine[3] ?? 0,
      },
      rationale: state?.rationale ?? null,
      advisorRound: state?.advisorRound ?? 0,
      stance: (state?.stance ?? 'defend') as AISnapshot['stance'],
      attackPattern: (state?.attackPattern ?? 'direct') as AISnapshot['attackPattern'],
      operation: state?.play ?? null,
    };
  }
}

/**
 * A membership set that knows it is a sample.
 *
 * `has` answers for the ids that travelled, which is what the overlay uses to
 * draw member dots; `size` reports the real count, which is what every label
 * uses. A plain `Set` would have made the overlay quietly claim an operation of
 * two hundred had forty men in it.
 */
class StreamedMembers implements ReadonlySet<number> {
  private readonly sample: Set<number>;

  constructor(ids: readonly number[], readonly size: number) {
    this.sample = new Set(ids);
  }

  has(id: number): boolean { return this.sample.has(id); }
  keys(): IterableIterator<number> { return this.sample.keys(); }
  values(): IterableIterator<number> { return this.sample.values(); }
  entries(): IterableIterator<[number, number]> { return this.sample.entries(); }
  forEach(fn: (a: number, b: number, set: ReadonlySet<number>) => void, thisArg?: unknown): void {
    this.sample.forEach(fn as never, thisArg);
  }
  [Symbol.iterator](): IterableIterator<number> { return this.sample[Symbol.iterator](); }
  get [Symbol.toStringTag](): string { return 'Set'; }
}
