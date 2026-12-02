/**
 * Ground worth holding, and the line to build across it.
 *
 * Chokepoint detection answers "where does the terrain force a fight?" and on a
 * map with a bridge that is the whole answer. On open ground it returns nothing
 * at all — every corridor is wider than a crossing, so both armies simply drove
 * at each other across a featureless plain with no line to hold and nowhere
 * worth fortifying. A war fought on a plain still has a front; the difference is
 * that the front has to be built rather than found.
 *
 * This produces both, as one ranked list of holding grounds. Each carries the
 * axis to build along — perpendicular to the direction of advance — so the
 * caller can lay a wall, a gun line and wire across the approach whether it is
 * a six-tile ford or forty tiles of grassland.
 */
import { MoveClass, type NavGrid } from '../pathfinding/NavGrid';
import type { TeamId } from '../core/Config';

export type HoldingKind = 'crossing' | 'frontier';

export interface HoldingGround {
  readonly id: number;
  /** Centre of the line, on the route between the two bases. */
  readonly gx: number;
  readonly gy: number;
  /** Unit vector along the line to fortify. */
  readonly ax: number;
  readonly ay: number;
  /** Passable tiles across the corridor here. */
  readonly width: number;
  /** Tiles of line actually worth building; capped on open ground. */
  readonly span: number;
  /** 0-1 from team 0's base to team 1's. */
  readonly along: number;
  readonly kind: HoldingKind;
  /** Higher is more worth holding. */
  readonly score: number;
}

/** Corridors at or below this are a natural crossing worth holding outright. */
const CROSSING_WIDTH = 14;
/**
 * Longest line worth building on open ground.
 *
 * A frontier does not have to reach the map edge to be useful — it has to be
 * long enough that going around it costs the enemy real time, and short enough
 * that a side can actually finish building it. Twenty-two tiles is roughly the
 * width of a base and takes an engineer detachment a couple of minutes.
 */
const MAX_FRONTIER_SPAN = 22;
/** Samples this far apart along the route, in tiles. */
const SAMPLE_STEP = 3;
/** Keep holding grounds at least this far apart. */
const MIN_SEPARATION = 16;
/** How far to probe sideways before calling the ground open. */
const MAX_PROBE = 30;
/**
 * Where a side wants its line, as a fraction of the way to the enemy.
 *
 * Far enough forward that the fighting happens away from the base and the
 * capture points sit behind the line, close enough that it can be reinforced
 * and is not simply a gift to the enemy.
 */
const PREFERRED_DEPTH = 0.38;

interface Sample {
  gx: number;
  gy: number;
  ax: number;
  ay: number;
  width: number;
  along: number;
}

/** Passable tiles either side of a point, along the given axis. */
function measureCorridor(
  nav: NavGrid, gx: number, gy: number, ax: number, ay: number,
): number {
  let reach = 0;
  for (const sign of [1, -1]) {
    let step = 0;
    while (step < MAX_PROBE) {
      const x = Math.round(gx + ax * sign * (step + 1));
      const y = Math.round(gy + ay * sign * (step + 1));
      if (!nav.passable(x, y, MoveClass.Ground)) break;
      step++;
    }
    reach += step;
  }
  return reach + 1;
}

function sampleRoute(
  nav: NavGrid, waypoints: Int32Array, mapSize: number,
): Sample[] {
  const samples: Sample[] = [];

  for (let i = SAMPLE_STEP; i < waypoints.length - SAMPLE_STEP; i += SAMPLE_STEP) {
    const here = waypoints[i];
    const ahead = waypoints[Math.min(waypoints.length - 1, i + SAMPLE_STEP)];
    const gx = here % mapSize;
    const gy = (here / mapSize) | 0;
    const dx = (ahead % mapSize) - gx;
    const dy = ((ahead / mapSize) | 0) - gy;
    const length = Math.hypot(dx, dy) || 1;

    // The line runs across the direction of travel.
    const ax = -dy / length;
    const ay = dx / length;

    samples.push({
      gx, gy, ax, ay,
      width: measureCorridor(nav, gx, gy, ax, ay),
      along: i / waypoints.length,
    });
  }
  return samples;
}

/**
 * Rank the ground this team should hold, nearest-and-narrowest first.
 *
 * @param team whose perspective `along` and depth preference are measured from
 */
export function planHoldingGrounds(
  nav: NavGrid, waypoints: Int32Array, mapSize: number, team: TeamId,
): HoldingGround[] {
  if (waypoints.length < 4) return [];

  const samples = sampleRoute(nav, waypoints, mapSize);
  if (samples.length === 0) return [];

  const scored = samples.map((sample) => {
    // The route is stored from team 0's base outward, so team 1 reads it
    // backwards — a point 20% along for one side is 80% along for the other.
    const depth = team === 0 ? sample.along : 1 - sample.along;
    const crossing = sample.width <= CROSSING_WIDTH;

    /*
     * A natural crossing is worth holding almost wherever it is: the terrain
     * has already done the work. A frontier has to be built, so it is only
     * worth the effort near the depth a side actually wants its line, and the
     * wider the ground the less a line there is worth.
     */
    const depthPenalty = Math.abs(depth - PREFERRED_DEPTH) * (crossing ? 60 : 190);
    const narrowness = crossing
      ? (CROSSING_WIDTH - sample.width + 1) * 9
      : Math.max(0, 40 - sample.width) * 1.2;
    const base = crossing ? 100 : 34;

    return {
      sample,
      depth,
      crossing,
      score: base + narrowness - depthPenalty,
    };
  });

  scored.sort((a, b) => b.score - a.score);

  const chosen: HoldingGround[] = [];
  for (const entry of scored) {
    if (entry.score <= 0) continue;
    const { sample } = entry;
    const tooClose = chosen.some((held) =>
      (held.gx - sample.gx) ** 2 + (held.gy - sample.gy) ** 2 < MIN_SEPARATION ** 2);
    if (tooClose) continue;

    chosen.push({
      id: chosen.length + 1,
      gx: sample.gx,
      gy: sample.gy,
      ax: sample.ax,
      ay: sample.ay,
      width: sample.width,
      span: Math.min(sample.width, MAX_FRONTIER_SPAN),
      along: sample.along,
      kind: entry.crossing ? 'crossing' : 'frontier',
      score: entry.score,
    });
    if (chosen.length >= 4) break;
  }
  return chosen;
}

/**
 * Tile positions along a holding ground's line, centre outward.
 *
 * Centre-first matters: a half-finished line that covers the middle of the
 * approach is a real obstacle, whereas one built from an arbitrary end is a
 * wall the enemy simply walks around until the day it is finished.
 */
/** What belongs at one post on a fortified line. */
export type LinePost = 'barrier' | 'gate' | 'gun';

export interface LineSite {
  readonly gx: number;
  readonly gy: number;
  readonly post: LinePost;
  /** Tiles from the centre of the line, so callers can prefer the middle. */
  readonly offset: number;
}

/**
 * Every this many tiles of barrier, a gate.
 *
 * Permeability is the dial that decides whether a border is friction or a full
 * stop. At one gate every nine tiles the line was long enough to noticeably
 * starve attacks — a match that had been resolving stopped resolving. A crossing
 * every six tiles reads exactly as much like a fortified border, still forces an
 * attacker to funnel, and cannot produce two armies staring at unbroken concrete.
 */
const GATE_EVERY = 6;
/** And every this many, an emplacement that can actually shoot. */
const GUN_EVERY = 5;

/**
 * The posts along a fortified line, from the centre outward.
 *
 * Previously this returned bare coordinates every two tiles, which built a row
 * of disconnected posts — seven of them, by the caller's cap — with three-tile
 * holes between each. That is not a barrier; infantry walked straight between
 * the segments, and the line did nothing but spend money.
 *
 * A line is now continuous, at one segment per tile, and mixed:
 *
 *  · **barrier** for most of it — the wall itself, cheap and impassable;
 *  · **gate** every nine tiles, which is passable. Partly so a side is not
 *    imprisoned by its own works, and partly because a barrier with no crossing
 *    can sever the map outright and turn a war into two sides staring at a wall.
 *    Real borders have crossings for the same reason;
 *  · **gun** every five tiles, so the line can hurt whatever stops at it. A
 *    wall nobody is covering is a wall the enemy dismantles at leisure.
 *
 * Ordered from the middle out, alternating sides, so a half-finished line
 * covers the centre of the approach rather than one end the enemy walks around.
 */
export function lineSites(ground: HoldingGround): LineSite[] {
  const postAt = (offset: number): LinePost => {
    if (offset !== 0 && offset % GATE_EVERY === 0) return 'gate';
    if (offset % GUN_EVERY === 0) return 'gun';
    return 'barrier';
  };

  const out: LineSite[] = [
    { gx: Math.round(ground.gx), gy: Math.round(ground.gy), post: 'gun', offset: 0 },
  ];
  const reach = Math.floor(ground.span / 2);

  for (let offset = 1; offset <= reach; offset++) {
    for (const sign of [1, -1]) {
      out.push({
        gx: Math.round(ground.gx + ground.ax * offset * sign),
        gy: Math.round(ground.gy + ground.ay * offset * sign),
        post: postAt(offset),
        offset,
      });
    }
  }
  return out;
}
