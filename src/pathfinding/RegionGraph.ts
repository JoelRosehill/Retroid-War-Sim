/**
 * Long-range routes: a graph of the map, searched instead of the map.
 *
 * A* over tiles is fine across a 96-tile board and hopeless across a 448-tile
 * one. A search is capped so that one request cannot stall a tick, and on a
 * large map the cap is simply smaller than the trip: measured at 208 tiles, an
 * army of 123 spent 86% of its time standing still, most of it under an attack
 * order whose path request had come back empty. The units were not confused.
 * The pathfinder had run out of budget a third of the way there, every time.
 *
 * So the map is cut into 16-tile clusters. Where two neighbouring clusters
 * share open border, a *crossing* is placed — a pair of tiles, one each side —
 * and the crossings are the nodes of a graph a few thousand strong instead of
 * two hundred thousand. The walk between two crossings of the same cluster is
 * a flood confined to 256 tiles, computed once and kept.
 *
 * ## One search per destination, not per unit
 *
 * An order is rarely given to one unit. A battalion is sent to a town, and
 * forty path requests arrive in the same tick for forty tiles of the same
 * cluster. Searching forty times finds the same road forty times: measured
 * with 800 units ordered across a 448-tile map, that was 1.4 ms a unit and the
 * largest single cost in the simulation.
 *
 * So the search runs *backwards from the destination*, once, over the whole
 * graph, and leaves every crossing knowing its cost to the goal and which
 * crossing to walk to next. A unit's route is then read off: pick the best
 * crossing of the cluster it is standing in and follow the pointers. The tree
 * is kept for as long as the map does not change under it.
 *
 * ## What keeps it honest
 *
 *   · Every step in every route is checked by `NavGrid.stepAllowed`, the same
 *     predicate the tile search uses. This holds no second opinion about what
 *     is walkable; it only decides where to look.
 *   · Nothing is built up front. A cluster's crossings and floods are made the
 *     first time a search reaches it, so a map costs nothing until it is used
 *     and a region nobody visits is never analysed.
 *   · A building going up or coming down marks the cluster under it stale, and
 *     only that cluster and its four borders are redone.
 *
 * ## What it gives up
 *
 * Routes are not optimal. A walk inside a cluster may not leave it and come
 * back, and a long open border is crossed at one of a few sampled points rather
 * than anywhere along it. The result is pulled straight afterwards (see
 * `smooth`), which removes the visible part of the difference — the zig-zag
 * between crossings — and what remains is a route a few percent longer than
 * the best one, found in a few hundred steps instead of failing.
 */
import { MoveClass, type NavGrid } from './NavGrid';

/** Tiles along one side of a cluster. */
export const CLUSTER = 16;
const TILES = CLUSTER * CLUSTER;
/** One crossing per this many tiles of unbroken open border. */
const CROSSING_SPACING = 6;
/** Floods kept per cluster beyond those rooted at its own crossings. */
const SPARE_FLOODS = 12;
/** How far ahead, in route tiles, a straight shortcut is looked for. */
const SMOOTH_REACH = 24;
/** Destinations remembered at once. */
const MAX_TREES = 48;
/** What building a tree, and reading a route off one, count as against the tick's budget. */
const TREE_COST = 3000;
const ROUTE_COST = 120;
/** `Tree.next` for a crossing that walks straight to the goal, and for one that cannot reach it. */
/** Room in a tree's cache key for the crossing that names a pocket. */
const POCKET_KEY = 1 << 20;
const TERMINAL = -1;
const UNREACHED = -2;

const SQRT2 = Math.SQRT2;
const NEIGHBOURS: readonly (readonly [number, number, number])[] = [
  [1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1],
  [1, 1, SQRT2], [1, -1, SQRT2], [-1, 1, SQRT2], [-1, -1, SQRT2],
];

/** Cost and way back to one tile from every tile of its cluster. */
interface Flood {
  readonly dist: Float32Array;
  /** Local index of the next tile toward the source; -1 at the source. */
  readonly parent: Int16Array;
}

/** From every crossing: what it costs to reach one destination, and the next crossing on the way. */
interface Tree {
  readonly version: number;
  readonly dist: Float32Array;
  readonly next: Int32Array;
  used: number;
}

class Cluster {
  /** Crossing nodes on this cluster's side of its borders. */
  readonly nodes: number[] = [];
  /** Keyed by the local index of the tile the flood is rooted at. */
  readonly floods = new Map<number, Flood>();
  /** Passability inside changed; every flood is wrong. */
  floodsStale = false;
}

export interface RouteResult {
  readonly found: boolean;
  /** Tiles to walk, start excluded and goal last; empty when not found. */
  readonly tiles: number[];
  /** Work done, in the same currency as `AStar`'s expansions. */
  readonly expanded: number;
}

/** A small binary heap over (id, key) pairs. */
class Heap {
  private ids: Int32Array;
  private keys: Float32Array;
  size = 0;

  constructor(capacity: number) {
    this.ids = new Int32Array(capacity);
    this.keys = new Float32Array(capacity);
  }

  push(id: number, key: number): void {
    if (this.size >= this.ids.length) {
      const ids = new Int32Array(this.ids.length * 2);
      const keys = new Float32Array(this.keys.length * 2);
      ids.set(this.ids);
      keys.set(this.keys);
      this.ids = ids;
      this.keys = keys;
    }
    let i = this.size++;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (this.keys[parent] <= key) break;
      this.ids[i] = this.ids[parent];
      this.keys[i] = this.keys[parent];
      i = parent;
    }
    this.ids[i] = id;
    this.keys[i] = key;
  }

  /** Key of the entry `pop` would return. */
  peekKey(): number { return this.keys[0]; }

  pop(): number {
    const top = this.ids[0];
    const id = this.ids[--this.size];
    const key = this.keys[this.size];
    let i = 0;
    for (;;) {
      let child = i * 2 + 1;
      if (child >= this.size) break;
      if (child + 1 < this.size && this.keys[child + 1] < this.keys[child]) child++;
      if (this.keys[child] >= key) break;
      this.ids[i] = this.ids[child];
      this.keys[i] = this.keys[child];
      i = child;
    }
    this.ids[i] = id;
    this.keys[i] = key;
    return top;
  }
}

export class RegionGraph {
  private readonly size: number;
  private readonly cols: number;
  private readonly clusters: Cluster[] = [];
  /**
   * Whether each border needs its crossings redone. Two per cluster: its east
   * edge at `2c`, its south edge at `2c + 1`.
   */
  private readonly borderStale: Uint8Array;
  /** Crossing node ids on each border, both sides. */
  private readonly borderNodes: number[][] = [];

  // Crossing nodes, as parallel arrays so a dead slot can be reused.
  private readonly nodeTile: number[] = [];
  private readonly nodeCluster: number[] = [];
  private readonly nodePeer: number[] = [];
  private readonly nodeAlive: boolean[] = [];
  private readonly freeNodes: number[] = [];

  private readonly open = new Heap(1024);
  private readonly floodHeap = new Heap(TILES * 2);

  /**
   * Bumped whenever passability changes anywhere. A tree built against an older
   * number may route through a wall that has since gone up, so it is rebuilt.
   */
  private version = 0;
  /** The version every cluster was last brought up to date against. */
  private ensuredVersion = -1;
  /** Shortest-path trees, keyed by the cluster of the goal they lead to. */
  private readonly trees = new Map<number, Tree>();
  private clock = 0;
  /** Trees built since the graph was made, for diagnostics. */
  treesBuilt = 0;

  constructor(
    private readonly grid: NavGrid,
    private readonly moveClass: MoveClass,
  ) {
    this.size = grid.size;
    this.cols = Math.ceil(this.size / CLUSTER);
    const count = this.cols * this.cols;
    for (let i = 0; i < count; i++) this.clusters.push(new Cluster());
    this.borderStale = new Uint8Array(count * 2).fill(1);
    for (let i = 0; i < count * 2; i++) this.borderNodes.push([]);
  }

  // --- Staleness ---------------------------------------------------------------

  /** A tile's passability changed: its cluster and that cluster's borders. */
  markDirty(x: number, y: number): void {
    if (x < 0 || y < 0 || x >= this.size || y >= this.size) return;
    this.version++;
    const cx = (x / CLUSTER) | 0;
    const cy = (y / CLUSTER) | 0;
    this.staleCluster(cx, cy);
    /*
     * A tile on the rim also decides its neighbour's crossings — and, through
     * the no-corner-cutting rule, whether a diagonal just inside the neighbour
     * is still legal. One tile of margin covers both.
     */
    const lx = x - cx * CLUSTER;
    const ly = y - cy * CLUSTER;
    if (lx === 0) this.staleCluster(cx - 1, cy);
    if (lx === CLUSTER - 1) this.staleCluster(cx + 1, cy);
    if (ly === 0) this.staleCluster(cx, cy - 1);
    if (ly === CLUSTER - 1) this.staleCluster(cx, cy + 1);
  }

  private staleCluster(cx: number, cy: number): void {
    if (cx < 0 || cy < 0 || cx >= this.cols || cy >= this.cols) return;
    const c = cy * this.cols + cx;
    this.clusters[c].floodsStale = true;
    this.borderStale[c * 2] = 1;
    this.borderStale[c * 2 + 1] = 1;
    if (cx > 0) this.borderStale[(c - 1) * 2] = 1;
    if (cy > 0) this.borderStale[(c - this.cols) * 2 + 1] = 1;
  }

  /**
   * Bring every stale cluster up to date.
   *
   * Done before a tree is built rather than as the search reaches each
   * cluster, so the set of crossings cannot change underneath it: redoing a
   * border retires its nodes and hands their slots to new ones, and a search
   * that was holding costs against those slots would be holding nonsense.
   */
  private ensureAll(): void {
    for (let c = 0; c < this.clusters.length; c++) {
      if (this.clusters[c].floodsStale || this.borderStale[c * 2] || this.borderStale[c * 2 + 1]) {
        this.ensure(c);
      }
    }
  }

  /** Bring one cluster's crossings and floods up to date. */
  private ensure(c: number): Cluster {
    const cluster = this.clusters[c];
    if (cluster.floodsStale) {
      cluster.floods.clear();
      cluster.floodsStale = false;
    }
    const cx = c % this.cols;
    const cy = (c / this.cols) | 0;
    if (this.borderStale[c * 2]) this.rebuildBorder(c * 2);
    if (this.borderStale[c * 2 + 1]) this.rebuildBorder(c * 2 + 1);
    if (cx > 0 && this.borderStale[(c - 1) * 2]) this.rebuildBorder((c - 1) * 2);
    if (cy > 0 && this.borderStale[(c - this.cols) * 2 + 1]) {
      this.rebuildBorder((c - this.cols) * 2 + 1);
    }
    return cluster;
  }

  // --- Crossings -----------------------------------------------------------------

  private rebuildBorder(border: number): void {
    this.borderStale[border] = 0;
    const list = this.borderNodes[border];
    for (const node of list) this.killNode(node);
    list.length = 0;

    const c = border >> 1;
    const east = (border & 1) === 0;
    const cx = c % this.cols;
    const cy = (c / this.cols) | 0;
    const other = east ? c + 1 : c + this.cols;
    if (east ? cx + 1 >= this.cols : cy + 1 >= this.cols) return;

    const grid = this.grid;
    const mc = this.moveClass;
    // The last row or column of this cluster, and the first of the next.
    const fixed = (east ? cx : cy) * CLUSTER + CLUSTER - 1;
    if (fixed + 1 >= this.size) return;
    const from = (east ? cy : cx) * CLUSTER;
    const to = Math.min(this.size, from + CLUSTER);

    let runStart = -1;
    const flush = (end: number): void => {
      if (runStart < 0) return;
      const length = end - runStart;
      const count = Math.max(1, Math.round(length / CROSSING_SPACING));
      for (let k = 0; k < count; k++) {
        const along = runStart + Math.min(length - 1, Math.floor(((k + 0.5) * length) / count));
        const ax = east ? fixed : along;
        const ay = east ? along : fixed;
        const bx = east ? fixed + 1 : along;
        const by = east ? along : fixed + 1;
        const a = this.addNode(ay * this.size + ax, c);
        const b = this.addNode(by * this.size + bx, other);
        this.nodePeer[a] = b;
        this.nodePeer[b] = a;
        list.push(a, b);
      }
      runStart = -1;
    };

    for (let along = from; along < to; along++) {
      const ax = east ? fixed : along;
      const ay = east ? along : fixed;
      const bx = east ? fixed + 1 : along;
      const by = east ? along : fixed + 1;
      const open = grid.passable(ax, ay, mc)
        && grid.stepAllowed(ax, ay, bx, by, mc)
        && grid.stepAllowed(bx, by, ax, ay, mc);
      if (!open) { flush(along); continue; }
      /*
       * A run is only one run while a unit could walk along it. Two open
       * stretches separated by a cliff share a border and nothing else, and one
       * crossing for both would promise a walk that does not exist.
       */
      if (runStart >= 0) {
        const px = east ? fixed : along - 1;
        const py = east ? along - 1 : fixed;
        const qx = east ? fixed + 1 : along - 1;
        const qy = east ? along - 1 : fixed + 1;
        if (!grid.stepAllowed(px, py, ax, ay, mc) || !grid.stepAllowed(qx, qy, bx, by, mc)) {
          flush(along);
        }
      }
      if (runStart < 0) runStart = along;
    }
    flush(to);
  }

  private addNode(tile: number, cluster: number): number {
    const id = this.freeNodes.pop() ?? this.nodeTile.length;
    this.nodeTile[id] = tile;
    this.nodeCluster[id] = cluster;
    this.nodePeer[id] = -1;
    this.nodeAlive[id] = true;
    this.clusters[cluster].nodes.push(id);
    return id;
  }

  private killNode(id: number): void {
    if (!this.nodeAlive[id]) return;
    this.nodeAlive[id] = false;
    const nodes = this.clusters[this.nodeCluster[id]].nodes;
    const at = nodes.indexOf(id);
    if (at >= 0) nodes.splice(at, 1);
    this.freeNodes.push(id);
  }

  // --- Floods --------------------------------------------------------------------

  private local(tile: number, c: number): number {
    const x = tile % this.size;
    const y = (tile / this.size) | 0;
    return (y - ((c / this.cols) | 0) * CLUSTER) * CLUSTER + (x - (c % this.cols) * CLUSTER);
  }

  private tileOf(local: number, c: number): number {
    const x = (c % this.cols) * CLUSTER + (local % CLUSTER);
    const y = ((c / this.cols) | 0) * CLUSTER + ((local / CLUSTER) | 0);
    return y * this.size + x;
  }

  /** Cost to `tile` from everywhere in its cluster, without leaving it. */
  private flood(c: number, tile: number): Flood {
    const cluster = this.clusters[c];
    const root = this.local(tile, c);
    const kept = cluster.floods.get(root);
    if (kept) return kept;

    const dist = new Float32Array(TILES).fill(Infinity);
    const parent = new Int16Array(TILES).fill(-1);
    const grid = this.grid;
    const mc = this.moveClass;
    const x0 = (c % this.cols) * CLUSTER;
    const y0 = ((c / this.cols) | 0) * CLUSTER;
    const x1 = Math.min(this.size, x0 + CLUSTER);
    const y1 = Math.min(this.size, y0 + CLUSTER);

    const heap = this.floodHeap;
    heap.size = 0;
    dist[root] = 0;
    heap.push(root, 0);
    while (heap.size > 0) {
      const current = heap.pop();
      const lx = current % CLUSTER;
      const ly = (current / CLUSTER) | 0;
      const x = x0 + lx;
      const y = y0 + ly;
      const here = dist[current];
      const hereIdx = y * this.size + x;
      for (let n = 0; n < NEIGHBOURS.length; n++) {
        const nx = x + NEIGHBOURS[n][0];
        const ny = y + NEIGHBOURS[n][1];
        if (nx < x0 || ny < y0 || nx >= x1 || ny >= y1) continue;
        if (!grid.stepAllowed(x, y, nx, ny, mc)) continue;
        const next = (ny - y0) * CLUSTER + (nx - x0);
        const cost = here + NEIGHBOURS[n][2] * grid.cost(nx, ny, mc)
          + grid.elevationPenalty(hereIdx, ny * this.size + nx);
        if (cost >= dist[next]) continue;
        dist[next] = cost;
        parent[next] = current;
        heap.push(next, cost);
      }
    }

    // Bound the cache: a cluster keeps its crossings' floods and a few others.
    if (cluster.floods.size > cluster.nodes.length + SPARE_FLOODS) {
      const crossings = new Set(cluster.nodes.map((n) => this.local(this.nodeTile[n], c)));
      for (const key of cluster.floods.keys()) {
        if (!crossings.has(key)) cluster.floods.delete(key);
      }
    }
    const made = { dist, parent };
    cluster.floods.set(root, made);
    return made;
  }

  // --- Trees ---------------------------------------------------------------------

  /**
   * The tree that leads to `goalTile`, built if it is missing or old.
   *
   * Keyed by the *pocket* of its cluster the goal stands in, not by the tile.
   * Forty soldiers sent to forty tiles of one town share a tree; only the last
   * few steps differ, and those are read from the cluster's own floods.
   *
   * It was keyed by cluster alone at first, and that was wrong in exactly one
   * situation that turned out to be common: a cluster with a wall through it.
   * The inside and the outside of a walled base share a cluster and nothing
   * else. A tree rooted inside the walls reaches the handful of crossings that
   * are also inside them — 88 of 338 on the seed that showed it — and every
   * unit sent to the outside was told there was no way there.
   *
   * Two tiles of a cluster are in the same pocket exactly when they can walk
   * to the same crossings, so the lowest-numbered crossing a goal can reach
   * names its pocket.
   */
  private treeTo(gc: number, goalTile: number): Tree {
    if (this.version !== this.ensuredVersion) {
      this.ensureAll();
      this.ensuredVersion = this.version;
    }
    const goalLocal = this.local(goalTile, gc);
    let pocket = -1;
    for (const node of this.clusters[gc].nodes) {
      if ((pocket < 0 || node < pocket)
        && this.flood(gc, this.nodeTile[node]).dist[goalLocal] < Infinity) pocket = node;
    }
    const key = gc * POCKET_KEY + pocket + 1;
    const kept = this.trees.get(key);
    if (kept && kept.version === this.version) {
      kept.used = ++this.clock;
      return kept;
    }
    const count = this.nodeTile.length;
    const dist = new Float32Array(count).fill(Infinity);
    const next = new Int32Array(count).fill(UNREACHED);
    const size = this.size;
    const open = this.open;
    open.size = 0;

    for (const node of this.clusters[gc].nodes) {
      const finish = this.flood(gc, this.nodeTile[node]).dist[goalLocal];
      if (finish === Infinity) continue;
      dist[node] = finish;
      next[node] = TERMINAL;
      open.push(node, finish);
    }

    while (open.size > 0) {
      const key = open.peekKey();
      const node = open.pop();
      if (key > dist[node]) continue;
      const here = dist[node];
      const tile = this.nodeTile[node];
      const c = this.nodeCluster[node];

      // Back across the border. The search runs from the goal outward, so the
      // step priced is the one a unit will take *into* this tile.
      const peer = this.nodePeer[node];
      if (peer >= 0 && this.nodeAlive[peer]) {
        const step = this.grid.cost(tile % size, (tile / size) | 0, this.moveClass)
          + this.grid.elevationPenalty(this.nodeTile[peer], tile);
        if (here + step < dist[peer]) {
          dist[peer] = here + step;
          next[peer] = node;
          open.push(peer, here + step);
        }
      }

      // Back through the cluster, to each of its other crossings.
      const nodes = this.clusters[c].nodes;
      if (nodes.length > 1) {
        const flood = this.flood(c, tile);
        for (let i = 0; i < nodes.length; i++) {
          const other = nodes[i];
          if (other === node) continue;
          const walk = here + flood.dist[this.local(this.nodeTile[other], c)];
          if (walk < dist[other]) {
            dist[other] = walk;
            next[other] = node;
            open.push(other, walk);
          }
        }
      }
    }

    // Keep a few dozen: one per place an army is currently being sent.
    if (this.trees.size >= MAX_TREES) {
      let oldest = -1;
      let oldestUse = Infinity;
      for (const [key, tree] of this.trees) {
        if (tree.used < oldestUse) { oldestUse = tree.used; oldest = key; }
      }
      this.trees.delete(oldest);
    }
    const tree: Tree = { version: this.version, dist, next, used: ++this.clock };
    this.trees.set(key, tree);
    this.treesBuilt++;
    return tree;
  }

  /**
   * A route from one tile to another, across the graph.
   *
   * The goal must already be passable — the caller slides it, exactly as the
   * tile search does, because where an order *means* is not this file's call.
   */
  route(sx: number, sy: number, gx: number, gy: number): RouteResult {
    const none: RouteResult = { found: false, tiles: [], expanded: 0 };
    if (sx < 0 || sy < 0 || gx < 0 || gy < 0
      || sx >= this.size || sy >= this.size || gx >= this.size || gy >= this.size) return none;
    const startTile = sy * this.size + sx;
    const goalTile = gy * this.size + gx;
    if (startTile === goalTile) return { found: true, tiles: [], expanded: 0 };

    const sc = ((sy / CLUSTER) | 0) * this.cols + ((sx / CLUSTER) | 0);
    const gc = ((gy / CLUSTER) | 0) * this.cols + ((gx / CLUSTER) | 0);
    const built = this.treesBuilt;
    const tree = this.treeTo(gc, goalTile);
    const startLocal = this.local(startTile, sc);

    /*
     * The start and the goal are not nodes; they are costs.
     *
     * Each crossing of the start's cluster offers a way in, at whatever it
     * costs to walk there plus what the tree says is left. Nothing is inserted
     * into the graph and so nothing has to be taken out again.
     */
    let entry = -1;
    let entryCost = Infinity;
    for (const node of this.clusters[sc].nodes) {
      if (tree.dist[node] === Infinity) continue;
      const total = this.flood(sc, this.nodeTile[node]).dist[startLocal] + tree.dist[node];
      if (total < entryCost) { entryCost = total; entry = node; }
    }

    // Start and goal in one cluster: the walk inside it may beat going out
    // and coming back, and may be the only way there is.
    let direct = Infinity;
    let directFlood: Flood | null = null;
    if (sc === gc) {
      directFlood = this.flood(gc, goalTile);
      direct = directFlood.dist[startLocal];
    }

    const tiles: number[] = [];
    const work = (this.treesBuilt - built) * TREE_COST + ROUTE_COST;
    if (entry < 0 && direct === Infinity) return { found: false, tiles, expanded: work };

    if (directFlood && direct <= entryCost) {
      // Rooted at the goal, so the start's way there reads forwards.
      this.walkToRoot(directFlood, gc, startTile, tiles, false);
      return { found: true, tiles: this.smooth(startTile, tiles), expanded: work };
    }

    // Start to the first crossing: its flood is rooted at the crossing, so
    // the start's way to it reads forwards.
    this.walkToRoot(this.flood(sc, this.nodeTile[entry]), sc, startTile, tiles, false);
    let node = entry;
    for (let guard = this.nodeTile.length; tree.next[node] >= 0 && guard > 0; guard--) {
      const to = tree.next[node];
      if (this.nodePeer[node] === to) {
        tiles.push(this.nodeTile[to]);
      } else {
        const c = this.nodeCluster[node];
        this.walkToRoot(this.flood(c, this.nodeTile[node]), c, this.nodeTile[to], tiles, true);
      }
      node = to;
    }
    // Last crossing to the goal.
    this.walkToRoot(this.flood(gc, this.nodeTile[node]), gc, goalTile, tiles, true);
    return { found: true, tiles: this.smooth(startTile, tiles), expanded: work };
  }

  /**
   * Append the walk between a flood's root and `tile`.
   *
   * @param outward true for root → tile (the stored direction reversed),
   *   false for tile → root. The far end is included; the near end is not.
   */
  private walkToRoot(flood: Flood, c: number, tile: number, out: number[], outward: boolean): void {
    const steps: number[] = [];
    for (let at = this.local(tile, c); at >= 0; at = flood.parent[at]) steps.push(at);
    if (outward) {
      // steps: tile ... root. Wanted: after the root, up to the tile.
      for (let i = steps.length - 2; i >= 0; i--) out.push(this.tileOf(steps[i], c));
    } else {
      // Wanted: after the tile, up to the root.
      for (let i = 1; i < steps.length; i++) out.push(this.tileOf(steps[i], c));
    }
  }

  // --- Straightening -------------------------------------------------------------

  /**
   * Pull the route straight wherever a unit could walk the straight line.
   *
   * The graph crosses each border at a sampled point, so a route over open
   * ground arrives as a series of doglegs toward those points. Each stretch is
   * replaced by its chord when every tile under the chord is walkable and no
   * slower than the worst ground the stretch already crossed — so a shortcut
   * never trades a road for a swamp.
   */
  private smooth(startTile: number, tiles: number[]): number[] {
    if (tiles.length < 3) return tiles;
    const size = this.size;
    const out: number[] = [];
    let anchor = startTile;
    let i = 0;
    while (i < tiles.length) {
      let reach = Math.min(tiles.length - 1, i + SMOOTH_REACH);
      let worst = 0;
      for (let k = i; k <= reach; k++) {
        const t = tiles[k];
        worst = Math.max(worst, this.grid.cost(t % size, (t / size) | 0, this.moveClass));
      }
      // Furthest tile ahead that can be walked to in a straight line.
      while (reach > i && !this.lineWalkable(anchor, tiles[reach], worst)) {
        reach = i + ((reach - i) >> 1);
      }
      out.push(tiles[reach]);
      anchor = tiles[reach];
      i = reach + 1;
    }
    return out;
  }

  /** Every tile the segment touches is open, in step, and no slower than `limit`. */
  private lineWalkable(fromTile: number, toTile: number, limit: number): boolean {
    const size = this.size;
    const grid = this.grid;
    const mc = this.moveClass;
    let x = fromTile % size;
    let y = (fromTile / size) | 0;
    const tx = toTile % size;
    const ty = (toTile / size) | 0;
    const dx = Math.abs(tx - x);
    const dy = Math.abs(ty - y);
    const sx = x < tx ? 1 : -1;
    const sy = y < ty ? 1 : -1;
    let error = dx - dy;
    let guard = dx + dy + 2;
    while ((x !== tx || y !== ty) && guard-- > 0) {
      const doubled = error * 2;
      let nx = x;
      let ny = y;
      /*
       * Supercover: when the line passes exactly through a corner, step
       * diagonally — `stepAllowed` then demands both orthogonal neighbours,
       * which is the conservative reading of "the unit fits".
       */
      if (doubled > -dy) { error -= dy; nx += sx; }
      if (doubled < dx) { error += dx; ny += sy; }
      if (!grid.stepAllowed(x, y, nx, ny, mc)) return false;
      if (grid.cost(nx, ny, mc) > limit + 1e-3) return false;
      if (grid.elevationPenalty(y * size + x, ny * size + nx) === Infinity) return false;
      /*
       * And a tile of clear ground either side.
       *
       * A unit does not walk the line it was given; it is pushed about by the
       * units around it and comes back to the line from wherever it ended up.
       * A chord that grazes a corner is legal on paper and a snag in practice:
       * measured on one seed, shortcuts without this margin doubled the number
       * of units the stall watchdog had to rescue. So a route is only pulled
       * straight across open ground, and keeps its careful shape near anything
       * solid.
       */
      if (!grid.passable(nx + 1, ny, mc) || !grid.passable(nx - 1, ny, mc)
        || !grid.passable(nx, ny + 1, mc) || !grid.passable(nx, ny - 1, mc)) return false;
      x = nx;
      y = ny;
    }
    return x === tx && y === ty;
  }

  /** Crossings currently in the graph, for diagnostics. */
  get nodeCount(): number {
    return this.nodeTile.length - this.freeNodes.length;
  }
}
