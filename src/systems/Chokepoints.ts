/**
 * Where the ground forces you to fight.
 *
 * The single most valuable piece of terrain on most maps is the crossing in the
 * middle, and until now nothing in the simulation knew it existed. Both sides
 * pathed over it and neither ever *held* it, so the one place a war should
 * concentrate was reliably the emptiest part of the battlefield.
 *
 * Detection walks the actual ground route between the two bases and measures
 * how wide the passable corridor is at each step. A bridge, a ford or a pass
 * shows up as a sharp local minimum. That is deliberately not a general
 * articulation-point search: what matters is not every narrow place on the map,
 * it is the narrow places on the road the armies will really use.
 */
import type { NavGrid } from '../pathfinding/NavGrid';
import { MoveClass } from '../pathfinding/NavGrid';

export interface Chokepoint {
  readonly id: number;
  readonly gx: number;
  readonly gy: number;
  /** Passable tiles across the corridor here. Smaller is more decisive. */
  readonly width: number;
  /** 0-1 position along the route from team 0's base to team 1's. */
  readonly along: number;
}

/** Corridors wider than this are open ground, not a chokepoint. */
const MAX_CHOKE_WIDTH = 14;
/** Samples this far apart along the route, in tiles. */
const SAMPLE_STEP = 3;
/** Keep points at least this far apart so one bridge yields one objective. */
const MIN_SEPARATION = 14;
/** How far to probe sideways before giving up on finding an edge. */
const MAX_PROBE = 30;

/**
 * Measure the passable corridor through (gx, gy) perpendicular to a heading.
 * Returns MAX_PROBE * 2 when the ground is open in both directions.
 */
function corridorWidth(
  nav: NavGrid, gx: number, gy: number, dirX: number, dirY: number,
): number {
  // Perpendicular to the direction of travel.
  const px = -dirY;
  const py = dirX;

  let reach = 0;
  for (const sign of [1, -1]) {
    let step = 0;
    while (step < MAX_PROBE) {
      const x = Math.round(gx + px * sign * (step + 1));
      const y = Math.round(gy + py * sign * (step + 1));
      if (!nav.passable(x, y, MoveClass.Ground)) break;
      step++;
    }
    reach += step;
  }
  return reach + 1;
}

/**
 * Find the decisive crossings on the route between two points.
 *
 * @param waypoints the ground route, as flat tile indices from the pathfinder
 */
export function findChokepoints(
  nav: NavGrid, waypoints: Int32Array, mapSize: number,
): Chokepoint[] {
  if (waypoints.length < 4) return [];

  const samples: { gx: number; gy: number; width: number; along: number }[] = [];

  for (let i = SAMPLE_STEP; i < waypoints.length - SAMPLE_STEP; i += SAMPLE_STEP) {
    const here = waypoints[i];
    const ahead = waypoints[Math.min(waypoints.length - 1, i + SAMPLE_STEP)];
    const gx = here % mapSize;
    const gy = (here / mapSize) | 0;
    const ax = ahead % mapSize;
    const ay = (ahead / mapSize) | 0;

    const dx = ax - gx;
    const dy = ay - gy;
    const length = Math.hypot(dx, dy) || 1;

    const width = corridorWidth(nav, gx, gy, dx / length, dy / length);
    if (width > MAX_CHOKE_WIDTH) continue;

    samples.push({ gx, gy, width, along: i / waypoints.length });
  }
  if (samples.length === 0) return [];

  // Narrowest first, then suppress anything too close to an accepted point so
  // one bridge produces one objective rather than a smear of twenty.
  samples.sort((a, b) => a.width - b.width);

  const chosen: Chokepoint[] = [];
  for (const sample of samples) {
    const tooClose = chosen.some((point) =>
      (point.gx - sample.gx) ** 2 + (point.gy - sample.gy) ** 2 < MIN_SEPARATION ** 2);
    if (tooClose) continue;

    chosen.push({ id: chosen.length + 1, ...sample });
    if (chosen.length >= 4) break;
  }
  return chosen;
}
