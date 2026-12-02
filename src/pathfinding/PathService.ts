/**
 * Path request queue with a per-tick expansion budget.
 *
 * Without a budget, a single order given to eighty units produces eighty full
 * searches inside one tick and the frame drops visibly. Requests are queued,
 * de-duplicated per unit, and served until the tick's expansion budget is
 * spent; a unit keeps moving on its previous path meanwhile.
 */
import { AStar, simplifyChain, type PathResult } from './AStar';
import { MoveClass, type NavGrid } from './NavGrid';
import { RegionGraph } from './RegionGraph';

/**
 * Trips at least this long, in tiles, go to the region graph first.
 *
 * Below it the tile search is both cheaper and optimal, and is tried first;
 * the graph is only the fallback when that search runs out of budget against
 * an obstacle. Above it the order is reversed, because a tile search across a
 * theatre map does not finish inside its cap at all.
 */
const LONG_TRIP = 40;
/** Expansions the tile search may spend on a short trip before the graph is asked. */
const SHORT_TRIP_CAP = 2600;

export interface PathRequest {
  requesterId: number;
  sx: number;
  sy: number;
  gx: number;
  gy: number;
  moveClass: MoveClass;
  /** Higher runs first. */
  priority: number;
  /**
   * A side whose own structures should not block this search; -1 for none.
   *
   * Set only on a retry, after the ordinary search has already come back with
   * nothing. See `Unit.requestPath`.
   */
  throughTeam?: number;
  onComplete: (result: PathResult) => void;
}

export class PathService {
  private readonly astar: AStar;
  private queue: PathRequest[] = [];
  private readonly pending = new Set<number>();

  /** Tiles of A* expansion allowed per simulation tick. */
  budgetPerTick = 9000;

  private lastServed = 0;

  /** One graph per way of moving: water is open ground to a hovercraft. */
  private readonly graphs: Partial<Record<MoveClass, RegionGraph>> = {};
  /** Requests answered by the region graph, and those it could not answer. */
  graphRoutes = 0;
  graphMisses = 0;

  constructor(private readonly grid: NavGrid) {
    this.astar = new AStar(grid);
    grid.watch((x, y) => {
      this.graphs[MoveClass.Ground]?.markDirty(x, y);
      this.graphs[MoveClass.Amphibious]?.markDirty(x, y);
    });
  }

  private graphFor(moveClass: MoveClass): RegionGraph {
    return this.graphs[moveClass] ??= new RegionGraph(this.grid, moveClass);
  }

  /**
   * One route, by whichever search suits the distance.
   *
   * `throughTeam` requests — the retry that lets a unit squeeze through its
   * own base — stay on the tile search: they are short by nature, and the
   * graph is built on strict passability so that it has one meaning.
   */
  private solve(
    sx: number, sy: number, gx: number, gy: number, moveClass: MoveClass,
    cap: number, throughTeam: number,
  ): PathResult {
    const grid = this.grid;
    if (moveClass === MoveClass.Air || throughTeam >= 0) {
      return this.astar.search(sx, sy, gx, gy, moveClass, cap, throughTeam);
    }
    if (!grid.inBounds(sx, sy) || !grid.inBounds(gx, gy)) {
      return { waypoints: new Int32Array(0), found: false, expanded: 0 };
    }
    // Slide the goal exactly as the tile search would, so both agree on where
    // an order to an impassable tile actually leads.
    if (!grid.passable(gx, gy, moveClass)) {
      const alt = grid.nearestPassable(gx, gy, moveClass, 12);
      if (!alt) return { waypoints: new Int32Array(0), found: false, expanded: 0 };
      gx = alt.x; gy = alt.y;
    }

    const far = Math.max(Math.abs(gx - sx), Math.abs(gy - sy)) >= LONG_TRIP;
    let spent = 0;
    if (!far) {
      const near = this.astar.search(sx, sy, gx, gy, moveClass, Math.min(cap, SHORT_TRIP_CAP));
      if (near.found) return near;
      spent = near.expanded;
    }

    const graph = this.graphFor(moveClass);
    let route = graph.route(sx, sy, gx, gy);
    spent += route.expanded;
    /*
     * Standing in something solid.
     *
     * A unit is shoved about by the units around it, and its position is
     * rounded to a tile when it asks for a path — so a soldier pressed against
     * a wall regularly asks from *inside* the wall. The tile search never
     * minded: it steps from wherever it is told to start onto any neighbour it
     * may legally enter. The graph does mind, because nothing floods into a
     * blocked tile. Measured on one seed, that refusal was every long stall in
     * the match: 2,120 requests turned away, and the units that made them
     * standing against a building for up to half a minute.
     *
     * So the first step is taken the way the tile search would take it, and
     * the graph is asked from there.
     */
    if (!route.found && !grid.passable(sx, sy, moveClass)) {
      let bestD = Infinity;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = sx + dx;
          const ny = sy + dy;
          const d = Math.hypot(gx - nx, gy - ny);
          if (d >= bestD || !grid.stepAllowed(sx, sy, nx, ny, moveClass)) continue;
          const from = graph.route(nx, ny, gx, gy);
          spent += from.expanded;
          if (!from.found) continue;
          bestD = d;
          route = { found: true, tiles: [ny * grid.size + nx, ...from.tiles], expanded: 0 };
        }
      }
    }
    if (route.found) {
      this.graphRoutes++;
      return {
        waypoints: simplifyChain(route.tiles, grid.size),
        found: true,
        expanded: spent,
      };
    }
    this.graphMisses++;
    /*
     * The graph says no. It is conservative — a walk may not leave a cluster
     * and come back — so on a long trip the tile search gets the last word,
     * with whatever budget is left. On a short one it has already had it.
     */
    if (far) {
      const last = this.astar.search(sx, sy, gx, gy, moveClass, Math.max(400, cap - spent));
      return { ...last, expanded: spent + last.expanded };
    }
    return { waypoints: new Int32Array(0), found: false, expanded: spent };
  }

  /** Replaces any outstanding request from the same unit. */
  request(req: PathRequest): void {
    if (this.pending.has(req.requesterId)) {
      const i = this.queue.findIndex((q) => q.requesterId === req.requesterId);
      if (i >= 0) this.queue[i] = req;
      return;
    }
    this.pending.add(req.requesterId);
    this.queue.push(req);
  }

  cancel(requesterId: number): void {
    if (!this.pending.delete(requesterId)) return;
    const i = this.queue.findIndex((q) => q.requesterId === requesterId);
    if (i >= 0) this.queue.splice(i, 1);
  }

  /** Immediate, unbudgeted search — for one-off queries such as base placement. */
  searchNow(
    sx: number, sy: number, gx: number, gy: number, moveClass: MoveClass, maxExpansions = 4000,
  ): PathResult {
    return this.solve(sx, sy, gx, gy, moveClass, maxExpansions, -1);
  }

  update(): void {
    if (this.queue.length === 0) { this.lastServed = 0; return; }

    // Highest priority first; ties keep insertion order.
    this.queue.sort((a, b) => b.priority - a.priority);

    let spent = 0;
    let served = 0;

    while (this.queue.length > 0 && spent < this.budgetPerTick) {
      const req = this.queue.shift()!;
      this.pending.delete(req.requesterId);

      const remaining = this.budgetPerTick - spent;
      const result = this.solve(
        req.sx, req.sy, req.gx, req.gy, req.moveClass,
        Math.max(400, Math.min(6000, remaining)),
        req.throughTeam ?? -1,
      );
      spent += result.expanded;
      served++;
      req.onComplete(result);
    }

    this.lastServed = served;
  }

  get queueLength(): number { return this.queue.length; }
  get servedLastTick(): number { return this.lastServed; }
}
