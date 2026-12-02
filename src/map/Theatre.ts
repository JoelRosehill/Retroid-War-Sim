/**
 * The theatre: a large map as a network of places worth fighting for.
 *
 * On a 96-tile map the war has one front and four capture points, and that is
 * enough — every point is in sight of the fighting. On a 448-tile map it is
 * not: measured on a 208-tile board, one side finished thirty minutes with no
 * research at all, because the only source of it was four points in the middle
 * that it never reached. A big map needs *many* objectives, of several kinds,
 * spread across the whole of it, joined by roads — so there is always somewhere
 * worth taking near where any part of an army happens to be.
 *
 * ## What this produces
 *
 *   · 24–32 **sites**: towns and refineries (income), research stations,
 *     relay stations and hills (signal and sight, from the radio mesh on),
 *     crossings, airstrips and depots. Each sits on a levelled 3×3 pad with a
 *     ring of open ground around it, so a capture point can never seal a
 *     corridor shut.
 *   · **Regional bases** — three per side on a theatre map — in each side's
 *     rear, on levelled pads, so an army has more than one place to come from.
 *   · A **road network** joining homes, bases and sites: the edges of a
 *     relative-neighbourhood graph over real ground routes, stamped onto the
 *     map. Roads are faster for everyone (see `GameMap.recomputeTile`).
 *
 * ## Why it runs during map generation
 *
 * Roads and pads change the ground, so they have to exist before terrain is
 * baked and before the nav grid is built — on the world server *and* on every
 * page watching it. Making this a pure function of the generated map and the
 * seed means every machine stamps the same roads without a byte on the wire.
 * Which site is where is decided here too, but only the world that runs the
 * war places them; pages are told about them in the snapshot.
 *
 * ## Fairness
 *
 * The generator is not mirrored, so fairness cannot come from symmetry.
 * Sites are sorted by which base they lean toward and assigned their kind in
 * *pairs* — the site most toward ALPHA and the site most toward BRAVO get the
 * same kind, and so on inward — so each side has the same mix of prizes at
 * roughly the same depth. The result is audited by ground distance and, if a
 * side comes out more than 10% better placed, rolled again.
 */
import { RNG } from '../core/RNG';
import { THEATRE_SIZE, type TeamId } from '../core/Config';
import type { GameMap } from './GameMap';
import { Biome, DecalKind, PropKind, biomeDef, isDestructibleProp } from './BiomeTypes';
import { MoveClass, NavGrid } from '../pathfinding/NavGrid';
import { RegionGraph } from '../pathfinding/RegionGraph';

export const enum SiteKind {
  Research = 0,
  Town = 1,
  Refinery = 2,
  Relay = 3,
  Hill = 4,
  Crossing = 5,
  Airstrip = 6,
  Depot = 7,
}

export interface SiteInfo {
  readonly label: string;
  /** Building whose sprite marks the site. */
  readonly building: string;
  /** Coins a second to whoever holds it, on a theatre map. */
  readonly income: number;
  /** Research points a second to whoever holds it. */
  readonly research: number;
  /** Rough worth, for the fairness audit and for the commanders. */
  readonly value: number;
}

export const SITE_INFO: Readonly<Record<SiteKind, SiteInfo>> = {
  [SiteKind.Research]: { label: 'STATION', building: 'researchStation', income: 0, research: 1.6, value: 5 },
  [SiteKind.Town]: { label: 'TOWN', building: 'hospital', income: 6, research: 0, value: 3 },
  [SiteKind.Refinery]: { label: 'REFINERY', building: 'miningRig', income: 12, research: 0, value: 5 },
  [SiteKind.Relay]: { label: 'RELAY', building: 'commsHub', income: 0, research: 0, value: 3 },
  [SiteKind.Hill]: { label: 'HILL', building: 'radar', income: 0, research: 0, value: 2 },
  [SiteKind.Crossing]: { label: 'CROSSING', building: 'bunker', income: 0, research: 0, value: 2 },
  [SiteKind.Airstrip]: { label: 'AIRSTRIP', building: 'helipad', income: 3, research: 0, value: 3 },
  [SiteKind.Depot]: { label: 'DEPOT', building: 'supplyDepot', income: 4, research: 0, value: 3 },
};

export interface TheatreSite {
  readonly id: number;
  readonly kind: SiteKind;
  readonly name: string;
  /** Top-left of the 3×3 pad. */
  readonly gx: number;
  readonly gy: number;
  /** -1 deep in ALPHA's half, +1 deep in BRAVO's, 0 dead centre. */
  readonly lean: number;
}

export interface TheatreBase {
  readonly team: TeamId;
  /** Centre of a levelled 5×5 pad. */
  readonly gx: number;
  readonly gy: number;
}

/** A node of the road graph: a home, a regional base or a site. */
export interface TheatreNode {
  readonly kind: 'home' | 'base' | 'site';
  /** Index into `homes`, `bases` or `sites`. */
  readonly ref: number;
  readonly gx: number;
  readonly gy: number;
}

export interface TheatreLink {
  readonly a: number;
  readonly b: number;
  /** Ground route length in tiles. */
  readonly length: number;
}

export interface TheatrePlan {
  readonly sites: readonly TheatreSite[];
  readonly bases: readonly TheatreBase[];
  readonly nodes: readonly TheatreNode[];
  readonly links: readonly TheatreLink[];
  readonly roadTiles: number;
  readonly audit: {
    /** Mean ground distance from each home to the sites leaning its way. */
    readonly reach: readonly [number, number];
    /** Worth of the sites leaning each way. */
    readonly value: readonly [number, number];
    /** Mean ground distance from each home to its own regional bases. */
    readonly baseReach: readonly [number, number];
    /** Rolls taken to pass. */
    readonly attempts: number;
    readonly fair: boolean;
  };
}

/** Pad side and the clear ring demanded around it. */
const PAD = 3;
const RING = 2;
/** Nearest a site may be to either home, in tiles. */
const HOME_CLEARANCE = 34;
const EDGE_MARGIN = 6;
/** Rolls of the dice before the fairest one is kept anyway. */
const FAIRNESS_ATTEMPTS = 6;
const FAIRNESS_TOLERANCE = 0.1;
/** Road speed multiplier, applied through `GameMap.recomputeTile`. */
export const ROAD_SPEED = 1.3;

/** Most valuable and most central first: the middle pairs are the contested ones. */
const PAIR_DECK: readonly SiteKind[] = [
  SiteKind.Research, SiteKind.Refinery, SiteKind.Research, SiteKind.Relay,
  SiteKind.Hill, SiteKind.Research, SiteKind.Refinery, SiteKind.Depot,
  SiteKind.Hill, SiteKind.Relay, SiteKind.Airstrip, SiteKind.Town,
  SiteKind.Town, SiteKind.Depot, SiteKind.Town, SiteKind.Town,
];

const TOWN_NAMES: readonly string[] = [
  'KESSEL', 'ORVANE', 'MIRREN', 'HALDT', 'VOSKA', 'BRENNIC', 'TALLOW', 'ASHFORD',
  'KORIN', 'DUNMAR', 'SELK', 'FARROW', 'GRISHAM', 'LOWEN', 'RATHE', 'IVARD',
];

// --- Ground distance --------------------------------------------------------------

/** Binary heap of (index, key), growing as needed. */
class Heap {
  ids = new Int32Array(4096);
  keys = new Float32Array(4096);
  size = 0;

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

  topKey(): number { return this.keys[0]; }
}

const STEPS: readonly (readonly [number, number, number])[] = [
  [1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1],
  [1, 1, Math.SQRT2], [1, -1, Math.SQRT2], [-1, 1, Math.SQRT2], [-1, -1, Math.SQRT2],
];

/** Walking cost from one tile to every tile, on the pathfinder's own rules. */
function distanceField(grid: NavGrid, sx: number, sy: number): Float32Array {
  const size = grid.size;
  const dist = new Float32Array(size * size).fill(Infinity);
  const start = grid.nearestPassable(sx, sy, MoveClass.Ground, 20);
  if (!start) return dist;
  const heap = new Heap();
  dist[start.y * size + start.x] = 0;
  heap.push(start.y * size + start.x, 0);
  while (heap.size > 0) {
    const key = heap.topKey();
    const at = heap.pop();
    if (key > dist[at]) continue;
    const x = at % size;
    const y = (at / size) | 0;
    for (const [dx, dy, step] of STEPS) {
      const nx = x + dx;
      const ny = y + dy;
      if (!grid.stepAllowed(x, y, nx, ny, MoveClass.Ground)) continue;
      const next = ny * size + nx;
      const cost = key + step * grid.cost(nx, ny, MoveClass.Ground) + grid.elevationPenalty(at, next);
      if (cost >= dist[next]) continue;
      dist[next] = cost;
      heap.push(next, cost);
    }
  }
  return dist;
}

// --- Ground to build on --------------------------------------------------------------

/**
 * Can a `side`-square pad with a clear ring of `ring` go here, top-left at (x, y)?
 *
 * The ring is what makes a capture point safe to drop anywhere: a solid block
 * with open, level ground all the way round it cannot disconnect anything,
 * because every route through the block's tiles can step around it instead.
 */
function padFits(map: GameMap, grid: NavGrid, x: number, y: number, side: number, ring: number): boolean {
  const level = map.elevationAt(x, y);
  for (let ty = y - ring; ty < y + side + ring; ty++) {
    for (let tx = x - ring; tx < x + side + ring; tx++) {
      if (tx < EDGE_MARGIN || ty < EDGE_MARGIN
        || tx >= map.size - EDGE_MARGIN || ty >= map.size - EDGE_MARGIN) return false;
      if (map.elevationAt(tx, ty) !== level) return false;
      const inside = tx >= x && ty >= y && tx < x + side && ty < y + side;
      if (inside ? !map.isBuildable(tx, ty) : !grid.passable(tx, ty, MoveClass.Ground)) return false;
    }
  }
  return true;
}

/** Tiles of water within `radius`, either side of an axis, for spotting crossings. */
function waterBothSides(map: GameMap, cx: number, cy: number, radius: number): boolean {
  for (const [ax, ay] of [[1, 0], [0, 1], [1, 1], [1, -1]] as const) {
    let plus = 0;
    let minus = 0;
    for (let r = 2; r <= radius; r++) {
      for (let w = -1; w <= 1; w++) {
        const px = cx + ax * r - ay * w;
        const py = cy + ay * r + ax * w;
        const mx = cx - ax * r - ay * w;
        const my = cy - ay * r + ax * w;
        if (map.inBounds(px, py) && biomeDef(map.biomeAt(px, py)).isWater) plus++;
        if (map.inBounds(mx, my) && biomeDef(map.biomeAt(mx, my)).isWater) minus++;
      }
    }
    if (plus >= 3 && minus >= 3) return true;
  }
  return false;
}

interface Candidate {
  readonly gx: number;
  readonly gy: number;
  readonly d0: number;
  readonly d1: number;
  readonly lean: number;
  readonly elevation: number;
  readonly crossing: boolean;
}

// --- The plan --------------------------------------------------------------------------

/**
 * Lay out the theatre on a freshly generated map, stamping roads and pads into it.
 * Does nothing below `THEATRE_SIZE`; returns the plan it stored on the map.
 */
export function planTheatre(map: GameMap, seed: number): TheatrePlan | null {
  if (map.size < THEATRE_SIZE || map.spawns.length < 2) return null;

  const grid = new NavGrid(map);
  const [homeA, homeB] = map.spawns;
  const field0 = distanceField(grid, homeA.gx, homeA.gy);
  const field1 = distanceField(grid, homeB.gx, homeB.gy);

  // Every open pad on the main landmass, sampled on a coarse lattice.
  const candidates: Candidate[] = [];
  const stride = 4;
  for (let y = EDGE_MARGIN + RING; y < map.size - EDGE_MARGIN - RING - PAD; y += stride) {
    for (let x = EDGE_MARGIN + RING; x < map.size - EDGE_MARGIN - RING - PAD; x += stride) {
      const centre = (y + 1) * map.size + (x + 1);
      const d0 = field0[centre];
      const d1 = field1[centre];
      if (d0 === Infinity || d1 === Infinity) continue;
      if (Math.hypot(x - homeA.gx, y - homeA.gy) < HOME_CLEARANCE) continue;
      if (Math.hypot(x - homeB.gx, y - homeB.gy) < HOME_CLEARANCE) continue;
      if (!padFits(map, grid, x, y, PAD, RING)) continue;
      candidates.push({
        gx: x, gy: y, d0, d1, lean: (d0 - d1) / Math.max(1, d0 + d1),
        elevation: map.elevationAt(x + 1, y + 1),
        crossing: waterBothSides(map, x + 1, y + 1, 7),
      });
    }
  }

  const baseCandidates = baseSites(map, grid, field0, field1);

  // Roll, audit, keep the fairest.
  let best: { sites: TheatreSite[]; bases: TheatreBase[]; score: number; audit: TheatrePlan['audit'] } | null = null;
  for (let attempt = 0; attempt < FAIRNESS_ATTEMPTS; attempt++) {
    const rng = new RNG((seed ^ 0x7ea7e5) + attempt * 7919);
    const chosen = spreadSites(candidates, map.size, rng);
    const sites = assignKinds(chosen, rng);
    const bases = pickBases(baseCandidates, map.size, map.size >= 400 ? 3 : 2);
    const audit = auditPlan(sites, bases, field0, field1, map.size, attempt + 1);
    const score = Math.abs(audit.reach[0] - audit.reach[1]) / Math.max(1, audit.reach[0] + audit.reach[1])
      + Math.abs(audit.value[0] - audit.value[1]) / Math.max(1, audit.value[0] + audit.value[1]);
    if (!best || score < best.score) best = { sites, bases, score, audit };
    if (audit.fair) break;
  }
  if (!best) return null;

  // Level the base pads before routing, so the roads run onto flat ground.
  for (const base of best.bases) map.levelPad(base.gx - 2, base.gy - 2, 5);

  const nodes: TheatreNode[] = [
    { kind: 'home', ref: 0, gx: homeA.gx, gy: homeA.gy },
    { kind: 'home', ref: 1, gx: homeB.gx, gy: homeB.gy },
    ...best.bases.map((b, i) => ({ kind: 'base' as const, ref: i, gx: b.gx, gy: b.gy })),
    ...best.sites.map((s, i) => ({ kind: 'site' as const, ref: i, gx: s.gx + 1, gy: s.gy + 1 })),
  ];
  const { links, roadTiles } = buildRoads(map, grid, nodes);

  // The planner's grid claimed the map's change hook; the world's grid will
  // claim it properly, and nothing should be listening in between.
  map.tileChanged = null;

  const plan: TheatrePlan = {
    sites: best.sites, bases: best.bases, nodes, links, roadTiles, audit: best.audit,
  };
  map.theatre = plan;
  return plan;
}

/** Poisson-disc style: random order, refused if too near one already taken. */
function spreadSites(candidates: readonly Candidate[], size: number, rng: RNG): Candidate[] {
  const order = candidates.slice();
  for (let i = order.length - 1; i > 0; i--) {
    const j = rng.int(0, i);
    [order[i], order[j]] = [order[j], order[i]];
  }
  let spacing = size * 0.15;
  let chosen: Candidate[] = [];
  for (let pass = 0; pass < 8; pass++) {
    chosen = [];
    for (const c of order) {
      if (chosen.every((o) => Math.hypot(o.gx - c.gx, o.gy - c.gy) >= spacing)) chosen.push(c);
    }
    if (chosen.length < 24) spacing *= 0.9;
    else if (chosen.length > 32) spacing *= 1.08;
    else break;
  }
  return chosen.slice(0, 32);
}

/** Pair inward from the two extremes; each pair gets one kind. */
function assignKinds(chosen: Candidate[], rng: RNG): TheatreSite[] {
  const sorted = chosen.slice().sort((a, b) => a.lean - b.lean);
  const kinds = new Map<Candidate, SiteKind>();
  const pairs: [Candidate, Candidate][] = [];
  for (let i = 0, j = sorted.length - 1; i < j; i++, j--) pairs.push([sorted[i], sorted[j]]);
  // Central pairs first, so the contested middle gets the prizes.
  pairs.sort((p, q) => Math.max(Math.abs(p[0].lean), Math.abs(p[1].lean))
    - Math.max(Math.abs(q[0].lean), Math.abs(q[1].lean)));

  const remaining = pairs.slice();
  for (let k = 0; k < pairs.length; k++) {
    const kind = PAIR_DECK[k] ?? SiteKind.Town;
    // A hill wants high ground: the remaining pair whose lower site stands highest.
    let at = 0;
    if (kind === SiteKind.Hill) {
      let bestHeight = -Infinity;
      remaining.forEach((pair, i) => {
        const height = Math.min(pair[0].elevation, pair[1].elevation);
        if (height > bestHeight) { bestHeight = height; at = i; }
      });
    }
    const [a, b] = remaining.splice(at, 1)[0];
    kinds.set(a, kind);
    kinds.set(b, kind);
  }
  // An odd site out sits in the middle, and the middle is contested.
  if (sorted.length % 2 === 1) kinds.set(sorted[sorted.length >> 1], SiteKind.Research);
  // Crossings are geography, not a prize, so they are allowed to break a pair.
  for (const c of sorted) {
    if (c.crossing && Math.abs(c.lean) < 0.25 && kinds.get(c) === SiteKind.Town) kinds.set(c, SiteKind.Crossing);
  }

  const towns = TOWN_NAMES.slice();
  for (let i = towns.length - 1; i > 0; i--) {
    const j = rng.int(0, i);
    [towns[i], towns[j]] = [towns[j], towns[i]];
  }
  const counters = new Map<SiteKind, number>();
  return sorted.map((c, id) => {
    const kind = kinds.get(c) ?? SiteKind.Town;
    const n = (counters.get(kind) ?? 0) + 1;
    counters.set(kind, n);
    const name = kind === SiteKind.Town ? (towns[n - 1] ?? `TOWN ${n}`)
      : kind === SiteKind.Hill ? `HILL ${200 + c.elevation * 40 + n * 7}`
        : `${SITE_INFO[kind].label} ${String.fromCharCode(64 + n)}`;
    return { id, kind, name, gx: c.gx, gy: c.gy, lean: c.lean };
  });
}

interface BaseCandidate {
  readonly gx: number;
  readonly gy: number;
  readonly team: TeamId;
  /** Ground distance from its own home, as a share of the distance between homes. */
  readonly depth: number;
}

/** Room for a regional base: a 5×5 pad, deep in one side's half, reachable. */
function baseSites(map: GameMap, grid: NavGrid, field0: Float32Array, field1: Float32Array): BaseCandidate[] {
  const [homeA, homeB] = map.spawns;
  const across = field0[homeB.gy * map.size + homeB.gx];
  const span = Number.isFinite(across) ? across : Math.hypot(homeA.gx - homeB.gx, homeA.gy - homeB.gy);
  const out: BaseCandidate[] = [];
  for (let y = EDGE_MARGIN + 3; y < map.size - EDGE_MARGIN - 3; y += 4) {
    for (let x = EDGE_MARGIN + 3; x < map.size - EDGE_MARGIN - 3; x += 4) {
      const i = y * map.size + x;
      const d0 = field0[i];
      const d1 = field1[i];
      if (d0 === Infinity || d1 === Infinity) continue;
      const team: TeamId = d0 < d1 ? 0 : 1;
      const depth = (team === 0 ? d0 : d1) / Math.max(1, span);
      const lean = (d0 - d1) / Math.max(1, d0 + d1);
      // Behind its own side's front, but not on top of its headquarters.
      if (depth < 0.16 || depth > 0.42 || Math.abs(lean) < 0.3) continue;
      // Mostly open: it will be levelled, but not out of a lake or a mountain.
      let open = 0;
      for (let ty = y - 2; ty <= y + 2; ty++) {
        for (let tx = x - 2; tx <= x + 2; tx++) {
          if (grid.passable(tx, ty, MoveClass.Ground) && !biomeDef(map.biomeAt(tx, ty)).isWater) open++;
        }
      }
      if (open < 23) continue;
      out.push({ gx: x, gy: y, team, depth });
    }
  }
  return out;
}

/**
 * Spread `count` bases per side, the same way on both sides.
 *
 * Each side takes the candidate nearest an ideal depth, then whichever is
 * furthest from what it already has — so the bases fan out across that side's
 * rear rather than clustering on the best patch of ground.
 */
function pickBases(candidates: readonly BaseCandidate[], size: number, count: number): TheatreBase[] {
  const out: TheatreBase[] = [];
  for (const team of [0, 1] as TeamId[]) {
    const pool = candidates.filter((c) => c.team === team);
    const taken: BaseCandidate[] = [];
    while (taken.length < count && pool.length > 0) {
      let best = -1;
      let bestScore = -Infinity;
      pool.forEach((c, i) => {
        const spread = taken.length === 0 ? 0
          : Math.min(...taken.map((t) => Math.hypot(t.gx - c.gx, t.gy - c.gy)));
        if (taken.length > 0 && spread < size * 0.12) return;
        const score = spread - Math.abs(c.depth - 0.28) * size;
        if (score > bestScore) { bestScore = score; best = i; }
      });
      if (best < 0) break;
      taken.push(pool.splice(best, 1)[0]);
    }
    for (const c of taken) out.push({ team, gx: c.gx, gy: c.gy });
  }
  // Fairness first: both sides get as many as the poorer side could.
  const fewest = Math.min(out.filter((b) => b.team === 0).length, out.filter((b) => b.team === 1).length);
  const kept: TheatreBase[] = [];
  for (const team of [0, 1] as TeamId[]) kept.push(...out.filter((b) => b.team === team).slice(0, fewest));
  return kept;
}

function auditPlan(
  sites: readonly TheatreSite[], bases: readonly TheatreBase[],
  field0: Float32Array, field1: Float32Array, size: number, attempts: number,
): TheatrePlan['audit'] {
  const reach: [number, number] = [0, 0];
  const value: [number, number] = [0, 0];
  const counted: [number, number] = [0, 0];
  for (const site of sites) {
    const centre = (site.gy + 1) * size + site.gx + 1;
    const team: TeamId = site.lean <= 0 ? 0 : 1;
    reach[team] += team === 0 ? field0[centre] : field1[centre];
    value[team] += SITE_INFO[site.kind].value;
    counted[team]++;
  }
  const baseReach: [number, number] = [0, 0];
  for (const team of [0, 1] as TeamId[]) {
    const own = bases.filter((b) => b.team === team);
    const field = team === 0 ? field0 : field1;
    baseReach[team] = own.length === 0 ? 0
      : own.reduce((sum, b) => sum + field[b.gy * size + b.gx], 0) / own.length;
  }
  const mean: [number, number] = [reach[0] / Math.max(1, counted[0]), reach[1] / Math.max(1, counted[1])];
  const off = (p: number, q: number) => Math.abs(p - q) / Math.max(1, (p + q) / 2);
  const fair = off(mean[0], mean[1]) <= FAIRNESS_TOLERANCE
    && off(value[0], value[1]) <= FAIRNESS_TOLERANCE
    && (bases.length === 0 || off(baseReach[0], baseReach[1]) <= FAIRNESS_TOLERANCE * 2);
  return { reach: mean, value, baseReach, attempts, fair };
}

// --- Roads ------------------------------------------------------------------------------

/**
 * Join the nodes with roads, and stamp them.
 *
 * Each node is offered its five nearest neighbours; a link survives if its
 * ground route is not absurdly longer than the straight line, and if no third
 * node lies "between" its ends (the relative-neighbourhood rule) — which is
 * what turns a tangle of overlapping routes into a road map. Anything left
 * disconnected is joined to the rest by its cheapest route.
 */
function buildRoads(
  map: GameMap, grid: NavGrid, nodes: readonly TheatreNode[],
): { links: TheatreLink[]; roadTiles: number } {
  const graph = new RegionGraph(grid, MoveClass.Ground);
  const n = nodes.length;
  const routes = new Map<number, number[]>();
  const lengths = new Map<number, number>();
  const key = (a: number, b: number) => (a < b ? a * n + b : b * n + a);

  const routeBetween = (a: number, b: number): number => {
    const k = key(a, b);
    const known = lengths.get(k);
    if (known !== undefined) return known;
    const from = grid.nearestPassable(nodes[a].gx, nodes[a].gy, MoveClass.Ground, 6);
    const to = grid.nearestPassable(nodes[b].gx, nodes[b].gy, MoveClass.Ground, 6);
    let length = Infinity;
    if (from && to) {
      const route = graph.route(from.x, from.y, to.x, to.y);
      if (route.found) {
        const tiles = [from.y * map.size + from.x, ...route.tiles];
        length = 0;
        for (let i = 1; i < tiles.length; i++) {
          length += Math.hypot((tiles[i] % map.size) - (tiles[i - 1] % map.size),
            ((tiles[i] / map.size) | 0) - ((tiles[i - 1] / map.size) | 0));
        }
        routes.set(k, tiles);
      }
    }
    lengths.set(k, length);
    return length;
  };

  const straight = (a: number, b: number) => Math.hypot(nodes[a].gx - nodes[b].gx, nodes[a].gy - nodes[b].gy);
  const offered = new Set<number>();
  for (let a = 0; a < n; a++) {
    const near = [...Array(n).keys()].filter((b) => b !== a)
      .sort((p, q) => straight(a, p) - straight(a, q)).slice(0, 5);
    for (const b of near) offered.add(key(a, b));
  }

  const kept: TheatreLink[] = [];
  for (const k of offered) {
    const a = Math.floor(k / n);
    const b = k % n;
    const length = routeBetween(a, b);
    if (length === Infinity || length > straight(a, b) * 1.8 + 12) continue;
    // Relative neighbourhood: drop a link with a node nearer both of its ends.
    let blocked = false;
    for (let c = 0; c < n && !blocked; c++) {
      if (c === a || c === b) continue;
      const ab = straight(a, b);
      if (straight(a, c) < ab && straight(b, c) < ab) blocked = true;
    }
    if (!blocked) kept.push({ a, b, length });
  }

  // Join whatever is left over, cheapest first.
  const parent = [...Array(n).keys()];
  const find = (x: number): number => (parent[x] === x ? x : (parent[x] = find(parent[x])));
  for (const link of kept) parent[find(link.a)] = find(link.b);
  for (let guard = 0; guard < n; guard++) {
    const groups = new Set([...Array(n).keys()].map(find));
    if (groups.size <= 1) break;
    let bestLink: TheatreLink | null = null;
    for (let a = 0; a < n; a++) {
      for (let b = a + 1; b < n; b++) {
        if (find(a) === find(b)) continue;
        if (straight(a, b) > (bestLink?.length ?? Infinity)) continue;
        const length = routeBetween(a, b);
        if (length < (bestLink?.length ?? Infinity)) bestLink = { a, b, length };
      }
    }
    if (!bestLink) break; // an island: nothing on foot reaches it
    kept.push(bestLink);
    parent[find(bestLink.a)] = find(bestLink.b);
  }

  // Stamp: every tile under every route, walked one step at a time.
  const paved = new Set<number>();
  for (const link of kept) {
    const tiles = routes.get(key(link.a, link.b));
    if (!tiles) continue;
    for (let i = 1; i < tiles.length; i++) {
      let x = tiles[i - 1] % map.size;
      let y = (tiles[i - 1] / map.size) | 0;
      const tx = tiles[i] % map.size;
      const ty = (tiles[i] / map.size) | 0;
      for (let guard = 0; (x !== tx || y !== ty) && guard < map.size * 2; guard++) {
        x += Math.sign(tx - x);
        y += Math.sign(ty - y);
        paved.add(y * map.size + x);
      }
    }
  }
  for (const index of paved) {
    const x = index % map.size;
    const y = (index / map.size) | 0;
    if (map.blocked[index] || biomeDef(map.biome[index] as Biome).isWater) continue;
    map.road[index] = 1;
    // Woodland on the verge is cleared; a road through a forest is a cut.
    if (isDestructibleProp(map.prop[index] as PropKind)) map.prop[index] = PropKind.None;
    if (map.decal[index] === DecalKind.None) map.decal[index] = DecalKind.MudTrack;
    map.recomputeTile(x, y);
  }
  return { links: kept, roadTiles: paved.size };
}
