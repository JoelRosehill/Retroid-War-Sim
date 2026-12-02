/**
 * Builds the full-resolution battlefield through one of two deliberate paths.
 *
 * Procedural worlds use the hydrology-first `NaturalTerrain` pipeline. Pasted
 * Map Studio plans keep this file's matrix expansion: domain-warped borders,
 * authored ridges/rivers, props and a final connectivity repair. Both produce
 * the same `GameMap`, so simulation and rendering remain source-agnostic.
 */
import { RNG, ValueNoise } from '../core/RNG';
import { clamp } from '../core/MathUtils';
import { GameMap } from './GameMap';
import { Biome, biomeDef, biomeFromCode, DecalKind, PropKind } from './BiomeTypes';
import type { BiomePlan } from './MapPlan';
import { NavGrid, MoveClass } from '../pathfinding/NavGrid';
import { AStar } from '../pathfinding/AStar';
import { trackDirection } from '../render/sprites/terrain';
import { generateNaturalTerrain } from './NaturalTerrain';
import { planTheatre } from './Theatre';

export interface GenerateOptions {
  size: number;
  seed: number;
  plan: BiomePlan;
  source: 'authored' | 'procedural';
}

export function generateMap(opts: GenerateOptions): GameMap {
  const { size, seed, plan } = opts;
  const map = new GameMap(size);
  map.name = plan.name;
  map.summary = plan.summary;
  map.source = opts.source;

  if (opts.source === 'procedural') {
    generateNaturalTerrain(map, plan, seed);
    // Roads and pads are part of the ground, so every machine lays them the
    // same way. Nothing at all below theatre size. See `map/Theatre`.
    planTheatre(map, seed);
    return map;
  }

  const rng = new RNG(seed);
  const warp = new ValueNoise(seed ^ 0x51ed270b);
  const detail = new ValueNoise(seed ^ 0x1b873593);
  const elevNoise = new ValueNoise(seed ^ 0x27d4eb2f);

  paintBiomes(map, plan, warp, detail);
  applyRidges(map, plan, elevNoise);
  carveRivers(map, plan);
  carveFords(map, plan, rng);
  smoothElevation(map);

  map.recomputeAll();

  placeSpawns(map, plan);
  ensureConnectivity(map, rng);

  scatterProps(map, plan, rng, detail);
  traceOldRoads(map, plan, rng);
  scatterCraters(map, plan, rng);

  map.recomputeAll();
  clearSpawnAreas(map);
  map.recomputeAll();

  // Props go down after the corridor is carved and a large enough rock blocks a
  // tile, so a scattered boulder could re-seal the only route between the bases.
  // Checked again on the finished map, where the answer is the one that counts.
  ensureConnectivity(map, rng);
  map.recomputeAll();
  planTheatre(map, seed);

  return map;
}

/** Sample the coarse matrix with domain warping so borders aren't blocky. */
function paintBiomes(map: GameMap, plan: BiomePlan, warp: ValueNoise, detail: ValueNoise): void {
  const { width: cw, height: ch, rows } = plan.coarse;
  const size = map.size;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const nx = x / size;
      const ny = y / size;

      // Warp the lookup so the coarse cells bleed into each other organically.
      const wx = nx + (warp.fbm(nx * 5, ny * 5, 3) - 0.5) * 0.16;
      const wy = ny + (warp.fbm(nx * 5 + 33, ny * 5 + 17, 3) - 0.5) * 0.16;

      const cx = clamp(Math.floor(wx * cw), 0, cw - 1);
      const cy = clamp(Math.floor(wy * ch), 0, ch - 1);
      let biome = biomeFromCode(rows[cy][cx]);

      // Sub-cell detail: a little grass inside plains, mud at forest edges.
      const d = detail.fbm(nx * 22, ny * 22, 3);
      if (biome === Biome.Plains && d > 0.68) biome = Biome.Grass;
      else if (biome === Biome.Grass && d < 0.3) biome = Biome.Plains;
      else if (biome === Biome.Forest && d < 0.26) biome = Biome.Grass;
      else if (biome === Biome.Rock && d > 0.76) biome = Biome.Mountain;
      else if (biome === Biome.Mountain && d < 0.24) biome = Biome.Rock;

      const i = map.idx(x, y);
      map.biome[i] = biome;
      map.variant[i] = Math.floor(detail.sample(x * 0.7, y * 0.7) * 4) & 3;

      // Base elevation: rocky ground sits above the water table.
      const base = biome === Biome.Mountain ? 2 : biome === Biome.Rock ? 1 : 0;
      map.elevation[i] = base;
    }
  }
}

function applyRidges(map: GameMap, plan: BiomePlan, noise: ValueNoise): void {
  const size = map.size;
  for (const ridge of plan.ridges) {
    const ax = ridge.x1 * size, ay = ridge.y1 * size;
    const bx = ridge.x2 * size, by = ridge.y2 * size;
    const dx = bx - ax, dy = by - ay;
    const lenSq = dx * dx + dy * dy || 1;
    const peak = clamp(ridge.height, 1, 4);
    const halfWidth = 5.5;

    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const t = clamp(((x - ax) * dx + (y - ay) * dy) / lenSq, 0, 1);
        const px = ax + dx * t, py = ay + dy * t;
        const d = Math.hypot(x - px, y - py) + (noise.sample(x * 0.25, y * 0.25) - 0.5) * 3;
        if (d > halfWidth) continue;

        const rise = Math.round(peak * (1 - d / halfWidth));
        if (rise <= 0) continue;

        const i = map.idx(x, y);
        map.elevation[i] = Math.min(6, map.elevation[i] + rise);
        if (rise >= peak * 0.6) map.biome[i] = Biome.Mountain;
        else if (rise >= peak * 0.3 && map.biome[i] !== Biome.Mountain) map.biome[i] = Biome.Rock;
      }
    }
  }
}

/** Crossings punched through each river, and how wide each one is. */
const FORDS_PER_RIVER = [2, 4] as const;
const FORD_HALF_WIDTH = 2.2;

/**
 * Punch crossings through the rivers.
 *
 * A carved river was unbroken water from one edge of the map to the other, so
 * every watercourse severed the battlefield outright. The only thing that ever
 * reconnected it was `ensureConnectivity`, which carves exactly one corridor
 * when it finds the two bases separated — hence every river map having a single
 * overpass, in the same place, forever, and both armies queueing at it.
 *
 * Two to four fords per river, spread along its length and kept away from the
 * ends where nobody fights. Sand rather than rock, so they read as shallows
 * rather than as something built.
 */
function carveFords(map: GameMap, plan: BiomePlan, rng: RNG): void {
  const size = map.size;

  for (const river of plan.rivers) {
    if (river.points.length < 2) continue;
    const count = rng.int(FORDS_PER_RIVER[0], FORDS_PER_RIVER[1]);
    const reach = clamp(river.width, 1, 6) / 2 + FORD_HALF_WIDTH;

    for (let f = 0; f < count; f++) {
      // Spread the fords over the middle four-fifths of the course, jittered so
      // a map never has them at predictable fractions of its width.
      const along = clamp(
        (f + 0.5) / count + rng.range(-0.12, 0.12), 0.1, 0.9,
      );

      // Walk the polyline to the chosen fraction of its total length.
      const spans: number[] = [];
      let total = 0;
      for (let s = 0; s < river.points.length - 1; s++) {
        const a = river.points[s];
        const b = river.points[s + 1];
        const length = Math.hypot((b.x - a.x) * size, (b.y - a.y) * size);
        spans.push(length);
        total += length;
      }
      if (total <= 0) continue;

      let travelled = along * total;
      let segment = 0;
      while (segment < spans.length - 1 && travelled > spans[segment]) {
        travelled -= spans[segment];
        segment++;
      }
      const a = river.points[segment];
      const b = river.points[segment + 1];
      const t = spans[segment] > 0 ? travelled / spans[segment] : 0;
      const cx = (a.x + (b.x - a.x) * t) * size;
      const cy = (a.y + (b.y - a.y) * t) * size;

      const r = Math.ceil(reach) + 1;
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          const x = Math.round(cx + dx);
          const y = Math.round(cy + dy);
          if (!map.inBounds(x, y)) continue;
          if (Math.hypot(dx, dy) > reach) continue;
          const i = map.idx(x, y);
          if (map.biome[i] !== Biome.Water) continue;
          map.biome[i] = Biome.Sand;
          map.elevation[i] = 1;
        }
      }
    }
  }
}

function carveRivers(map: GameMap, plan: BiomePlan): void {
  const size = map.size;
  for (const river of plan.rivers) {
    if (river.points.length < 2) continue;
    const halfWidth = clamp(river.width, 1, 6) / 2;

    for (let s = 0; s < river.points.length - 1; s++) {
      const a = river.points[s];
      const b = river.points[s + 1];
      const ax = a.x * size, ay = a.y * size;
      const bx = b.x * size, by = b.y * size;
      const steps = Math.ceil(Math.hypot(bx - ax, by - ay));

      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const cx = ax + (bx - ax) * t;
        const cy = ay + (by - ay) * t;
        const r = Math.ceil(halfWidth) + 1;

        for (let dy = -r; dy <= r; dy++) {
          for (let dx = -r; dx <= r; dx++) {
            const x = Math.round(cx + dx);
            const y = Math.round(cy + dy);
            if (!map.inBounds(x, y)) continue;
            const d = Math.hypot(cx + dx - cx, cy + dy - cy);
            const idx = map.idx(x, y);
            if (d <= halfWidth) {
              map.biome[idx] = Biome.Water;
              map.elevation[idx] = 0;
            } else if (d <= halfWidth + 1.2 && map.biome[idx] !== Biome.Water) {
              map.biome[idx] = Biome.Sand;
              map.elevation[idx] = Math.min(map.elevation[idx], 1);
            }
          }
        }
      }
    }
  }
}

/** Knock down single-tile elevation spikes so cliffs read as ridgelines. */
function smoothElevation(map: GameMap): void {
  const size = map.size;
  const copy = map.elevation.slice();
  for (let y = 1; y < size - 1; y++) {
    for (let x = 1; x < size - 1; x++) {
      const i = map.idx(x, y);
      const n = copy[i - size], s = copy[i + size];
      const w = copy[i - 1], e = copy[i + 1];
      const maxNeighbour = Math.max(n, s, w, e);
      if (copy[i] > maxNeighbour + 1) map.elevation[i] = maxNeighbour + 1;
    }
  }
}

function placeSpawns(map: GameMap, plan: BiomePlan): void {
  const size = map.size;
  const raw = [plan.spawns.alpha, plan.spawns.bravo];
  map.spawns = raw.map((p) => {
    const gx = clamp(Math.round(p.x * size), 8, size - 9);
    const gy = clamp(Math.round(p.y * size), 8, size - 9);
    return findBuildableNear(map, gx, gy);
  });

  // If the plan put both spawns on top of each other, push them apart.
  const [a, b] = map.spawns;
  if (Math.hypot(a.gx - b.gx, a.gy - b.gy) < size * 0.4) {
    map.spawns[0] = findBuildableNear(map, Math.round(size * 0.15), Math.round(size * 0.15));
    map.spawns[1] = findBuildableNear(map, Math.round(size * 0.85), Math.round(size * 0.85));
  }
}

/** Spiral outward from (gx, gy) for the nearest tile with room for a base. */
function findBuildableNear(map: GameMap, gx: number, gy: number): { gx: number; gy: number } {
  const size = map.size;
  const fits = (x: number, y: number): boolean => {
    for (let dy = -3; dy <= 3; dy++) {
      for (let dx = -3; dx <= 3; dx++) {
        const tx = x + dx, ty = y + dy;
        if (!map.inBounds(tx, ty)) return false;
        const def = biomeDef(map.biome[map.idx(tx, ty)] as Biome);
        if (def.blocksGround) return false;
      }
    }
    return true;
  };

  if (fits(gx, gy)) return { gx, gy };
  for (let r = 1; r < size; r++) {
    for (let a = 0; a < r * 8; a++) {
      const ang = (a / (r * 8)) * Math.PI * 2;
      const x = clamp(Math.round(gx + Math.cos(ang) * r), 6, size - 7);
      const y = clamp(Math.round(gy + Math.sin(ang) * r), 6, size - 7);
      if (fits(x, y)) return { gx: x, gy: y };
    }
  }
  return { gx: clamp(gx, 6, size - 7), gy: clamp(gy, 6, size - 7) };
}

/**
 * Flood fill from spawn A; if spawn B isn't reachable by ground, bulldoze a
 * corridor between them. A map where the armies can never meet is a bug, not
 * an interesting layout.
 */
function ensureConnectivity(map: GameMap, rng: RNG): void {
  if (map.spawns.length < 2) return;
  const [a, b] = map.spawns;
  const size = map.size;
  const seen = new Uint8Array(size * size);
  const queue = new Int32Array(size * size);
  let head = 0, tail = 0;

  const start = map.idx(a.gx, a.gy);
  queue[tail++] = start;
  seen[start] = 1;

  while (head < tail) {
    const i = queue[head++];
    const x = i % size;
    const y = (i / size) | 0;
    const neighbours = [
      [x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1],
    ];
    for (const [nx, ny] of neighbours) {
      if (!map.inBounds(nx, ny)) continue;
      const ni = map.idx(nx, ny);
      if (seen[ni]) continue;
      if (map.blocked[ni]) continue;
      /*
       * The pathfinder's rule, cliffs included.
       *
       * This flood only tested `blocked`, so a ridge the pathfinder will not
       * climb did not count as separating the bases — the generator declared the
       * map connected, carved no corridor, and produced a board where neither
       * army could reach the other. One seed spent a whole match with both sides
       * at zero research, because they could not walk to the capture points that
       * pay for it either.
       */
      if (Math.abs(map.elevation[ni] - map.elevation[i]) > 1) continue;
      seen[ni] = 1;
      queue[tail++] = ni;
    }
  }

  if (seen[map.idx(b.gx, b.gy)]) return;

  // Carve a wandering two-tile-wide corridor from A to B.
  let cx = a.gx, cy = a.gy;
  let guard = size * 6;
  let lastElevation = map.elevation[map.idx(a.gx, a.gy)];
  while ((cx !== b.gx || cy !== b.gy) && guard-- > 0) {
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const x = cx + dx, y = cy + dy;
        if (!map.inBounds(x, y)) continue;
        const i = map.idx(x, y);
        const def = biomeDef(map.biome[i] as Biome);
        /*
         * Grade the corridor as well as clearing it.
         *
         * Clearing only the tiles that *block* movement left the cliffs in
         * place, and a cliff is passable ground the pathfinder still refuses to
         * climb — so the carved route could be open along its whole length and
         * untraversable all the same. The corridor is now graded to a walkable
         * slope, which is what a road through a ridge actually is.
         */
        if (Math.abs(map.elevation[i] - lastElevation) > 1) {
          map.elevation[i] = lastElevation + Math.sign(map.elevation[i] - lastElevation);
          map.prop[i] = PropKind.None;
          map.recomputeTile(x, y);
        }
        if (!def.blocksGround) continue;
        map.biome[i] = def.isWater ? Biome.Sand : Biome.Rock;
        map.elevation[i] = Math.min(map.elevation[i], 1);
        map.prop[i] = PropKind.None;
        map.recomputeTile(x, y);
      }
    }
    lastElevation = map.elevation[map.idx(cx, cy)];

    // Bias toward the target, with a little wander so it isn't a ruled line.
    if (cx !== b.gx && (cy === b.gy || rng.bool(0.6))) cx += Math.sign(b.gx - cx);
    else if (cy !== b.gy) cy += Math.sign(b.gy - cy);
  }
}

function scatterProps(map: GameMap, plan: BiomePlan, rng: RNG, detail: ValueNoise): void {
  const size = map.size;
  const pine = clamp(plan.props.pineDensity, 0, 1);
  const rock = clamp(plan.props.rockDensity, 0, 1);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = map.idx(x, y);
      const biome = map.biome[i] as Biome;
      const def = biomeDef(biome);
      if (def.isWater) continue;

      // Clumping: a noise field gates placement so props form thickets.
      const clump = detail.fbm(x * 0.16, y * 0.16, 2);
      let chance = def.propDensity;
      if (biome === Biome.Forest) chance *= 0.55 + pine;
      else if (biome === Biome.Rock || biome === Biome.Mountain) chance *= 0.5 + rock;
      chance *= 0.35 + clump;

      if (!rng.bool(chance)) continue;

      let kind: PropKind;
      switch (biome) {
        case Biome.Forest:
          kind = rng.bool(0.82) ? PropKind.Pine : rng.bool(0.5) ? PropKind.Bush : PropKind.Stump;
          break;
        case Biome.Mountain:
        case Biome.Rock:
          kind = rng.bool(0.6) ? PropKind.Boulder : PropKind.RockCluster;
          break;
        case Biome.Grass:
          kind = rng.bool(0.35) ? PropKind.Pine : rng.bool(0.6) ? PropKind.Bush : PropKind.DeadTree;
          break;
        case Biome.Mud:
          kind = rng.bool(0.6) ? PropKind.DeadTree : PropKind.Stump;
          break;
        case Biome.Sand:
          kind = PropKind.RockCluster;
          break;
        default:
          kind = rng.bool(0.5) ? PropKind.Bush : PropKind.DeadTree;
          break;
      }

      map.prop[i] = kind;
      map.propVariant[i] = rng.int(0, 2);
    }
  }
}

/**
 * Roads that were here before the war.
 *
 * These used to be scattered: every tile rolled independently against
 * `mudTrackDensity`, so between three and twelve percent of the whole map got an
 * isolated fragment of tank tread, all of them pointing the same way. The result
 * was a battlefield that looked heavily used the instant it was generated and
 * yet had no road on it anywhere — thousands of disconnected scuffs, which is
 * exactly what "why does the terrain already look worn down" describes.
 *
 * A road is a route, so it is built as one. The pathfinder walks from one side
 * of the map to the other over the same ground the armies will use, which means
 * roads bend around lakes, climb through the gaps in ridges and cross rivers at
 * the fords — the map's real geography, drawn on the map. The first one joins
 * the two headquarters, so the road the war is fought over is visible from the
 * first frame.
 *
 * `mudTrackDensity` now buys *roads* rather than scuffed tiles: at the bottom of
 * its range one, at the top four.
 */
function traceOldRoads(map: GameMap, plan: BiomePlan, rng: RNG): void {
  const density = clamp(plan.props.mudTrackDensity, 0, 0.4);
  const wanted = clamp(Math.round(1 + density * 18), 1, 4);
  if (map.spawns.length < 2) return;

  // A bare grid: no structures exist yet, so this is pure terrain passability.
  const grid = new NavGrid(map);
  const astar = new AStar(grid);
  const budget = map.size * map.size * 2;

  const routes: [{ gx: number; gy: number }, { gx: number; gy: number }][] = [
    [map.spawns[0], map.spawns[1]],
  ];
  while (routes.length < wanted) {
    const side = rng.int(0, 3);
    const from = edgePoint(map, side, grid, rng);
    const to = edgePoint(map, (side + 2 + rng.int(0, 1)) % 4, grid, rng);
    if (from && to) routes.push([from, to]);
    else break;
  }

  for (const [from, to] of routes) {
    const route = astar.search(from.gx, from.gy, to.gx, to.gy, MoveClass.Ground, budget);
    if (!route.found) continue;
    paveRoute(map, route.waypoints, from, rng);
  }
}

/**
 * A point a few tiles in from one edge of the map, for a road to start at.
 *
 * Slid to walkable ground before it is returned: an edge point that lands in a
 * lake is a road that never gets built, and the coastline is exactly where the
 * random pick is most likely to put one.
 */
function edgePoint(
  map: GameMap, side: number, grid: NavGrid, rng: RNG,
): { gx: number; gy: number } | null {
  const size = map.size;
  const inset = 3;
  const along = rng.int(Math.round(size * 0.15), Math.round(size * 0.85));
  const raw = side === 0 ? { gx: along, gy: inset }
    : side === 1 ? { gx: size - 1 - inset, gy: along }
    : side === 2 ? { gx: along, gy: size - 1 - inset }
    : { gx: inset, gy: along };

  if (grid.passable(raw.gx, raw.gy, MoveClass.Ground)) return raw;
  const near = grid.nearestPassable(raw.gx, raw.gy, MoveClass.Ground, 20);
  return near ? { gx: near.x, gy: near.y } : null;
}

/**
 * Lay tread along a route, one tile at a time.
 *
 * The pathfinder returns corners rather than every tile — it collapses runs that
 * share a direction — so the gaps between waypoints are walked here. Each tile
 * records which way the road is going through it, and roughly one in eight is
 * skipped: a road drawn without a single break in it reads as a painted line,
 * and an old one has grass growing back through it.
 */
function paveRoute(
  map: GameMap,
  waypoints: Int32Array,
  from: { gx: number; gy: number },
  rng: RNG,
): void {
  const size = map.size;
  let x = from.gx;
  let y = from.gy;

  for (const packed of waypoints) {
    const tx = packed % size;
    const ty = (packed / size) | 0;
    let guard = size * 2;
    while ((x !== tx || y !== ty) && guard-- > 0) {
      const dx = Math.sign(tx - x);
      const dy = Math.sign(ty - y);
      x += dx;
      y += dy;
      if (!map.inBounds(x, y)) break;

      const i = map.idx(x, y);
      /*
       * Props are not a reason to skip a tile.
       *
       * The decal goes under the scatter layer, so a road with a bush on the
       * verge draws around it exactly as it should. Excluding every tile that
       * had anything on it broke roads into short dashes on any map with real
       * forest — most of the route was thrown away before it was drawn.
       */
      if (map.blocked[i]) continue;
      if (biomeDef(map.biome[i] as Biome).isWater) continue;
      if (rng.bool(0.07)) continue;

      map.decal[i] = DecalKind.MudTrack;
      map.decalVariant[i] = trackDirection(dx, dy);
    }
  }
}

/**
 * Shell holes, in the few places something was shelled.
 *
 * Craters were scattered the same way the tread was — an independent roll per
 * tile, which spread them evenly over the entire map at a few percent and left
 * the ground looking pockmarked everywhere and fought-over nowhere. Damage is
 * not evenly distributed; it happens where the guns were pointed. So this picks
 * a small number of impact sites and concentrates the holes inside them, which
 * costs far fewer craters overall and says something the old version could not:
 * *this* is where the last battle was.
 */
function scatterCraters(map: GameMap, plan: BiomePlan, rng: RNG): void {
  const density = clamp(plan.props.craterDensity, 0, 0.4);
  const sites = Math.round(density * 26);
  const size = map.size;

  for (let s = 0; s < sites; s++) {
    const cx = rng.int(6, size - 7);
    const cy = rng.int(6, size - 7);
    const radius = rng.int(3, 6);

    for (let dy = -radius; dy <= radius; dy++) {
      for (let dx = -radius; dx <= radius; dx++) {
        const distance = Math.hypot(dx, dy);
        if (distance > radius) continue;
        // Thick at the aiming point, thinning to nothing at the edge of it.
        if (!rng.bool(0.5 * (1 - distance / (radius + 1)))) continue;

        const x = cx + dx;
        const y = cy + dy;
        if (!map.inBounds(x, y)) continue;
        const i = map.idx(x, y);
        if (map.blocked[i] || map.prop[i] !== PropKind.None) continue;
        if (biomeDef(map.biome[i] as Biome).isWater) continue;

        map.decal[i] = DecalKind.Crater;
        map.decalVariant[i] = rng.int(0, 2);
      }
    }
  }
}

/** Flatten and clear a build pad around each spawn. */
function clearSpawnAreas(map: GameMap): void {
  for (const spawn of map.spawns) {
    const baseElev = map.elevationAt(spawn.gx, spawn.gy);
    for (let dy = -6; dy <= 6; dy++) {
      for (let dx = -6; dx <= 6; dx++) {
        const x = spawn.gx + dx, y = spawn.gy + dy;
        if (!map.inBounds(x, y)) continue;
        if (dx * dx + dy * dy > 42) continue;

        const i = map.idx(x, y);
        const def = biomeDef(map.biome[i] as Biome);
        if (def.blocksGround) map.biome[i] = def.isWater ? Biome.Sand : Biome.Plains;
        map.elevation[i] = baseElev;
        map.prop[i] = PropKind.None;
        map.decal[i] = DecalKind.None;
      }
    }
  }
}
