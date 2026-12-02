/**
 * The map as a commander sees it: a lettered grid, not a list of coordinates.
 *
 * A language model cannot be handed raw entity positions. Two hundred units at
 * two decimal places is thousands of tokens of noise that says nothing a
 * commander would act on, and it grows with the army — the payload gets more
 * expensive exactly when the battle gets interesting.
 *
 * The map is therefore divided into a macro-grid, A1 through D4, and everything
 * inside a cell is summed by side and by arm. That is both far smaller and
 * strictly more useful: "A2 holds fifteen of their infantry against four of my
 * armour" is a sentence you can give an order about, and the order can name a
 * sector rather than inventing coordinates that may be in the sea.
 *
 * Sector ids are also the safety rail. A model that hallucinates `Z9` produces
 * a lookup miss rather than a march to the edge of the world.
 */
import type { TeamId } from '../core/Config';
import { EntityKind } from '../data/types';
import type { World } from '../systems/World';

/** Grid is SECTOR_SPAN x SECTOR_SPAN: A1 (north-west) to D4 (south-east). */
export const SECTOR_SPAN = 4;
const COLUMNS = 'ABCD';

/** Aggregated contents of one sector, with short keys to keep the payload small. */
export interface SectorSummary {
  /** Grid id, e.g. "B3". */
  ID: string;
  /** Our infantry, armour and aircraft in this sector. */
  My_Inf: number;
  My_Arm: number;
  My_Air: number;
  /** Theirs. */
  En_Inf: number;
  En_Arm: number;
  En_Air: number;
  /** Standing buildings, ours and theirs. */
  My_Bld: number;
  En_Bld: number;
  /** Who holds the ground: whoever has materially more here. */
  Ctrl: 'Self' | 'Enemy' | 'Contested' | 'Empty';
}

/** Which sector a tile falls in. */
export function sectorIdAt(gx: number, gy: number, mapSize: number): string {
  const cell = mapSize / SECTOR_SPAN;
  const col = Math.min(SECTOR_SPAN - 1, Math.max(0, Math.floor(gx / cell)));
  const row = Math.min(SECTOR_SPAN - 1, Math.max(0, Math.floor(gy / cell)));
  return `${COLUMNS[col]}${row + 1}`;
}

/** Centre of a sector in tiles, or null when the id is not on the board. */
export function sectorCentre(
  id: string, mapSize: number,
): { gx: number; gy: number } | null {
  if (!/^[A-D][1-4]$/.test(id)) return null;
  const col = COLUMNS.indexOf(id[0]);
  const row = Number(id[1]) - 1;
  if (col < 0 || row < 0 || row >= SECTOR_SPAN) return null;

  const cell = mapSize / SECTOR_SPAN;
  return { gx: (col + 0.5) * cell, gy: (row + 0.5) * cell };
}

export function isSectorId(id: unknown): id is string {
  return typeof id === 'string' && /^[A-D][1-4]$/.test(id);
}

/** Every sector id, in reading order. */
export function allSectorIds(): string[] {
  const out: string[] = [];
  for (let row = 1; row <= SECTOR_SPAN; row++) {
    for (const col of COLUMNS) out.push(`${col}${row}`);
  }
  return out;
}

/**
 * Summarise the board by sector, from one side's point of view.
 *
 * Empty sectors are dropped rather than sent as zeroes: on a large map most of
 * the grid is empty most of the time, and a commander does not need to be told
 * about ground nobody is standing on.
 */
export function summariseSectors(world: World, team: TeamId): SectorSummary[] {
  const enemy = world.enemyTeam(team);
  const size = world.map.size;
  const cells = new Map<string, SectorSummary>();

  const cell = (gx: number, gy: number): SectorSummary => {
    const id = sectorIdAt(gx, gy, size);
    let found = cells.get(id);
    if (!found) {
      found = {
        ID: id,
        My_Inf: 0, My_Arm: 0, My_Air: 0,
        En_Inf: 0, En_Arm: 0, En_Air: 0,
        My_Bld: 0, En_Bld: 0,
        Ctrl: 'Empty',
      };
      cells.set(id, found);
    }
    return found;
  };

  const countUnits = (side: TeamId, mine: boolean): void => {
    for (const unit of world.unitsOf(side)) {
      if (!unit.alive) continue;
      const at = cell(unit.gx, unit.gy);
      const arm = unit.isAirborne ? 'Air'
        : unit.def.kind === EntityKind.Infantry ? 'Inf'
        : 'Arm';
      const key = `${mine ? 'My' : 'En'}_${arm}` as keyof SectorSummary;
      (at[key] as number)++;
    }
  };

  countUnits(team, true);
  countUnits(enemy, false);

  for (const [side, mine] of [[team, true], [enemy, false]] as const) {
    for (const structure of world.structuresOf(side)) {
      if (!structure.alive) continue;
      const at = cell(structure.centreX, structure.centreY);
      if (mine) at.My_Bld++; else at.En_Bld++;
    }
  }

  for (const summary of cells.values()) {
    const mine = summary.My_Inf + summary.My_Arm + summary.My_Air + summary.My_Bld * 2;
    const theirs = summary.En_Inf + summary.En_Arm + summary.En_Air + summary.En_Bld * 2;
    summary.Ctrl = mine === 0 && theirs === 0 ? 'Empty'
      // A margin, so a single scout wandering through does not flip a sector.
      : mine > theirs * 1.5 ? 'Self'
      : theirs > mine * 1.5 ? 'Enemy'
      : 'Contested';
  }

  return [...cells.values()].sort((a, b) => a.ID.localeCompare(b.ID));
}
