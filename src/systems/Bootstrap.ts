/**
 * Opening state for a match: two bases and the capture points between them.
 *
 * This lived on `Game`, which owns a canvas and a renderer, so the only way to
 * start a match was to start the whole application. Both routines touch nothing
 * but `World`, so they belong out here where a headless run can call exactly
 * the same code the game does — a test that seeds its own approximation of a
 * starting position is a test of the approximation.
 */
import { defOf } from '../data/registry';
import { isBuilding } from '../data/types';
import type { TeamId } from '../core/Config';
import type { World } from './World';

/** Alternative sites tried before a capture point is given up on. */
const OUTPOST_SITE_ATTEMPTS = 6;
/** Tiles the opening mining rig sits behind the headquarters, away from the enemy. */
const RIG_SETBACK = 5.5;

/** Give each side a command centre, a first rig, and a token garrison. */
export function seedBases(world: World): void {
  for (const team of [0, 1] as TeamId[]) {
    const home = world.homePosition(team);
    const hqDef = defOf('commandCenter');
    if (!isBuilding(hqDef)) continue;

    // The spawn area is levelled and drained by the map generator, so the
    // centred site is normally fine — but fall back to a real site search
    // rather than trusting that and losing the headquarters.
    const hqX = home.gx - Math.floor(hqDef.fw / 2);
    const hqY = home.gy - Math.floor(hqDef.fh / 2);
    let hq = world.spawnStructure(hqDef, team, hqX, hqY, 1);
    if (!hq) {
      const site = world.production.findBuildSite(team, hqDef, home.gx, home.gy, 14);
      if (site) hq = world.spawnStructure(hqDef, team, site.gx, site.gy, 1);
    }
    if (!hq) throw new Error(`could not place a command center for team ${team}`);

    /*
     * The opening mining rig, behind the base rather than in front of it.
     *
     * This was a fixed `+4, +4` offset for both sides, and the two bases sit at
     * opposite corners — 15% of the map for ALPHA, 85% for BRAVO. So the same
     * offset put ALPHA's first rig eight tiles nearer the centre of the map and
     * BRAVO's eight tiles deeper into its own corner: one side's economy opened
     * on the approach to the front and the other's opened behind the
     * headquarters, on every map, in every match. A permanent advantage to
     * BRAVO that had nothing to do with either doctrine.
     *
     * Offsetting away from the enemy gives both sides the same opening.
     */
    const rigDef = defOf('miningRig');
    if (isBuilding(rigDef)) {
      const enemyHome = world.homePosition(team === 0 ? 1 : 0);
      const away = Math.hypot(home.gx - enemyHome.gx, home.gy - enemyHome.gy) || 1;
      const rigX = home.gx + ((home.gx - enemyHome.gx) / away) * RIG_SETBACK;
      const rigY = home.gy + ((home.gy - enemyHome.gy) / away) * RIG_SETBACK;
      const site = world.production.findBuildSite(
        team, rigDef, Math.round(rigX), Math.round(rigY), 12,
      );
      if (site) world.spawnStructure(rigDef, team, site.gx, site.gy, 1);
    }

    seedRegionalBases(world, team);

    // A token garrison so the opening minute isn't an empty map.
    const escort = ['rifleman', 'rifleman', 'scout', 'engineer'];
    for (let i = 0; i < escort.length; i++) {
      const angle = (i / escort.length) * Math.PI * 2;
      world.spawnUnit(
        defOf(escort[i]), team,
        home.gx + Math.cos(angle) * 4,
        home.gy + Math.sin(angle) * 4,
      );
    }
  }
}

/**
 * A theatre side's regional bases: the core, a barracks and a rig at each.
 *
 * The pads were levelled when the map was generated, so the core goes exactly
 * where the plan put it; the barracks and rig find room beside it. Without the
 * barracks a regional base would be a building rather than a place an army
 * comes from — the existing production queue already sends work to whichever
 * barracks is least busy, so a second one anywhere is a second front.
 */
function seedRegionalBases(world: World, team: TeamId): void {
  const theatre = world.map.theatre;
  if (!theatre) return;
  const core = defOf('regionalBase');
  const barracks = defOf('barracks');
  const rig = defOf('miningRig');
  for (const base of theatre.bases) {
    if (base.team !== team || !isBuilding(core)) continue;
    const placed = world.spawnStructure(core, team, base.gx - 1, base.gy - 1, 1)
      ?? (() => {
        const site = world.production.findBuildSite(team, core, base.gx, base.gy, 8);
        return site ? world.spawnStructure(core, team, site.gx, site.gy, 1) : null;
      })();
    if (!placed) continue;
    for (const def of [barracks, rig]) {
      if (!isBuilding(def)) continue;
      const site = world.production.findBuildSite(team, def, base.gx, base.gy, 12);
      if (site) world.spawnStructure(def, team, site.gx, site.gy, 1);
    }
    for (let i = 0; i < 2; i++) {
      world.spawnUnit(defOf('rifleman'), team, base.gx + 3 + i, base.gy + 3);
    }
  }
}

/**
 * Scatter the capture points across the contested middle of the map.
 *
 * They sit on the perpendicular bisector between the two bases, spread along
 * it, so neither side opens with a free one and every point is a genuine
 * contest. Sites are searched outward from the ideal position, since the ideal
 * spot is often water or a cliff.
 */
export function seedOutposts(world: World): void {
  // A theatre lays its sites out with the map; they only have to be stood up.
  const theatre = world.map.theatre;
  if (theatre) {
    for (const site of theatre.sites) world.spawnOutpost(site.gx, site.gy, site.kind, site.name);
    return;
  }
  const a = world.homePosition(0);
  const b = world.homePosition(1);
  const midX = (a.gx + b.gx) / 2;
  const midY = (a.gy + b.gy) / 2;

  // Unit vector along the axis between bases, and its perpendicular.
  const dx = b.gx - a.gx;
  const dy = b.gy - a.gy;
  const length = Math.hypot(dx, dy) || 1;
  const px = -dy / length;
  const py = dx / length;
  const reach = Math.min(world.map.size * 0.34, length * 0.42);

  // Two out along the perpendicular, two along the axis but centre-weighted.
  const offsets: [number, number][] = [
    [px * reach, py * reach],
    [-px * reach, -py * reach],
    [(dx / length) * reach * 0.55, (dy / length) * reach * 0.55],
    [-(dx / length) * reach * 0.55, -(dy / length) * reach * 0.55],
  ];

  // A big map needs more than four points or the middle is empty walking.
  const extra = world.map.size >= 150 ? 2 : 0;
  for (let i = 0; i < offsets.length + extra; i++) {
    const base = offsets[i % offsets.length];
    // Extra points sit further out, on the diagonals between the first four.
    const spin = i >= offsets.length ? 0.62 : 0;
    const ox = base[0] * Math.cos(spin) - base[1] * Math.sin(spin);
    const oy = base[0] * Math.sin(spin) + base[1] * Math.cos(spin);
    placeOutpost(world, Math.round(midX + ox), Math.round(midY + oy), px, py);
  }
}

/**
 * Place one capture point, refusing any site that walls the map in half.
 *
 * The points are scattered along the perpendicular bisector between the bases
 * — deliberately, so neither side opens with a free one — which puts them
 * exactly where a map is narrowest. On a map with a single isthmus they landed
 * across it and sealed it: measured on one seed, the two armies had no ground
 * route to each other from the first second of the match, and it ran to the
 * time limit in every test with neither side able to reach the other.
 *
 * A capture point is worth having, but not at the price of an unplayable map,
 * so a site that severs the route is abandoned and the search moves outward.
 */
function placeOutpost(
  world: World, ox: number, oy: number, px: number, py: number,
): void {
  for (let attempt = 0; attempt < OUTPOST_SITE_ATTEMPTS; attempt++) {
    /*
     * Retry along the perpendicular, alternating sides.
     *
     * A rejected site has to move somewhere, and moving it in an arbitrary
     * direction walks it toward one base or the other — which quietly hands
     * that side a closer capture point and, with it, the research race. The
     * perpendicular to the axis between the bases is the one direction that
     * keeps a point equidistant from both, so the search stays fair.
     */
    const step = Math.ceil(attempt / 2) * 9;
    const side = attempt % 2 === 0 ? 1 : -1;
    const site = world.findOutpostSite(
      Math.round(ox + px * step * side),
      Math.round(oy + py * step * side),
    );
    if (!site) continue;

    const outpost = world.spawnOutpost(site.gx, site.gy);
    if (world.groundRouteBetweenBases()) return;
    world.removeOutpost(outpost);
  }

  /*
   * Nowhere naturally flat: level a pad and put it there anyway.
   *
   * A site needs a three-by-three footprint with every tile buildable and all of
   * it at one elevation, which broken ground can fail to offer anywhere inside
   * the search radius. One seed came out with *no* capture points at all: both
   * sides sat at zero research for sixty minutes, so neither could reach the
   * aircraft or heavy armour that ends a war, and the match could not be won by
   * anybody. Research is the spine of the tech tree — a map without capture
   * points is a broken map, not a hard one.
   *
   * The bases already get their ground levelled for exactly this reason. This
   * gives the outposts the same treatment rather than leaving them to chance.
   */
  const pad = world.levelOutpostPad(Math.round(ox), Math.round(oy));
  if (!pad) return;
  const forced = world.spawnOutpost(pad.gx, pad.gy);
  if (!world.groundRouteBetweenBases()) world.removeOutpost(forced);
}
