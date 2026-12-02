/**
 * Per-team research: points earned from captured outposts, and what they buy.
 *
 * Points accrue only while a team holds outposts, so the tech tree is downstream
 * of map control rather than of income. A faction that loses all four stops
 * teching entirely, whatever its bank balance — which is the whole reason the
 * outposts are worth fighting over.
 */
import type { TeamId } from '../core/Config';
import {
  STARTING_UNLOCKS, TECH_BY_ID, TECH_TREE, techGating, type TechNode,
} from '../data/research';

/** Points per second from a single held outpost. */
export const OUTPOST_YIELD = 1.6;
/** Multiplier per friendly research station built at home. */
export const LAB_BONUS = 0.18;

export interface ResearchState {
  points: number;
  spent: number;
  completed: ReadonlySet<string>;
  current: TechNode | null;
  /** 0-1 toward the current project, or 0 when nothing is queued. */
  progress: number;
  yieldPerSecond: number;
}

class TeamResearch {
  points = 0;
  spent = 0;
  current: TechNode | null = null;
  yieldPerSecond = 0;
  readonly completed = new Set<string>();
  readonly unlocked = new Set<string>(STARTING_UNLOCKS);
}

export class ResearchSystem {
  private readonly teams: [TeamResearch, TeamResearch] = [
    new TeamResearch(), new TeamResearch(),
  ];

  /**
   * @param outpostsHeld how many capture points each team currently owns
   * @param labs friendly research stations built, which raise the rate
   */
  update(
    dt: number,
    outpostsHeld: readonly [number, number],
    labs: readonly [number, number],
    /** Points a second earned with no stations at all; zero on a small map. */
    baseline: readonly [number, number] = [0, 0],
  ): void {
    for (const team of [0, 1] as TeamId[]) {
      const state = this.teams[team];
      const rate = (outpostsHeld[team] * OUTPOST_YIELD + baseline[team])
        * (1 + labs[team] * LAB_BONUS);
      state.yieldPerSecond = rate;
      state.points += rate * dt;

      const project = state.current;
      if (!project) continue;
      if (state.points < project.cost) continue;

      state.points -= project.cost;
      state.spent += project.cost;
      state.completed.add(project.id);
      for (const entityId of project.unlocks) state.unlocked.add(entityId);
      state.current = null;
    }
  }

  /**
   * Write a team's research ledger straight in, from an authoritative snapshot.
   *
   * A replicating page holds no outposts of its own and pays out no points, so
   * the tech bar in the HUD and the tree in the console would otherwise show an
   * empty tree for the whole match. Unlocks are recomputed from the completed
   * set rather than streamed: they are a pure function of it, and deriving them
   * here is cheaper than sending a second list that could disagree with the first.
   */
  overwrite(team: TeamId, wire: {
    points: number; spent: number; yieldPerSecond: number;
    completed: readonly string[]; current: string | null;
  }): void {
    const state = this.teams[team];
    state.points = wire.points;
    state.spent = wire.spent;
    state.yieldPerSecond = wire.yieldPerSecond;

    state.completed.clear();
    state.unlocked.clear();
    for (const id of STARTING_UNLOCKS) state.unlocked.add(id);
    for (const id of wire.completed) {
      state.completed.add(id);
      const node = TECH_BY_ID.get(id);
      if (!node) continue;
      for (const entityId of node.unlocks) state.unlocked.add(entityId);
    }
    state.current = wire.current === null ? null : TECH_BY_ID.get(wire.current) ?? null;
  }

  // --- Queries ---------------------------------------------------------------

  /** Can this team build or produce the given entity yet? */
  isUnlocked(team: TeamId, entityId: string): boolean {
    if (this.teams[team].unlocked.has(entityId)) return true;
    // Anything the tree never mentions is considered free rather than forbidden,
    // so adding an entity without a tech entry cannot silently disable it.
    return techGating(entityId) === null;
  }

  isComplete(team: TeamId, techId: string): boolean {
    return this.teams[team].completed.has(techId);
  }

  /** Nodes whose prerequisites are met and which are not yet researched. */
  available(team: TeamId): TechNode[] {
    const state = this.teams[team];
    return TECH_TREE.filter((node) =>
      !state.completed.has(node.id)
      && node.requires.every((id) => state.completed.has(id)));
  }

  current(team: TeamId): TechNode | null {
    return this.teams[team].current;
  }

  /** @returns false when the node is unknown, done, or not yet reachable. */
  setProject(team: TeamId, techId: string): boolean {
    const state = this.teams[team];
    const node = TECH_BY_ID.get(techId);
    if (!node || state.completed.has(techId)) return false;
    if (!node.requires.every((id) => state.completed.has(id))) return false;
    state.current = node;
    return true;
  }

  points(team: TeamId): number {
    return this.teams[team].points;
  }

  yieldPerSecond(team: TeamId): number {
    return this.teams[team].yieldPerSecond;
  }

  snapshot(team: TeamId): ResearchState {
    const state = this.teams[team];
    return {
      points: state.points,
      spent: state.spent,
      completed: state.completed,
      current: state.current,
      progress: state.current ? Math.min(1, state.points / state.current.cost) : 0,
      yieldPerSecond: state.yieldPerSecond,
    };
  }

  completedCount(team: TeamId): number {
    return this.teams[team].completed.size;
  }
}
