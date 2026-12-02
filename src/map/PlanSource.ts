/**
 * Where the map plan comes from at boot.
 *
 * Either a plan the user authored elsewhere (pasted into Map Studio and kept in
 * localStorage), or the built-in procedural generator. There is no network call
 * and no API key: the model, whichever one you use, is driven by hand through
 * a copy-pasted prompt.
 */
import { RNG, ValueNoise } from '../core/RNG';
import type { BiomePlan, MapgenResponse } from './MapPlan';
import { normalizePlan } from './PlanValidator';

const STORAGE_KEY = 'retroid.mapPlan';
const COARSE = 20;

interface StoredPlan {
  plan: BiomePlan;
  savedAt: number;
}

/** Persist a plan so the next reload builds the map from it. */
export function saveStoredPlan(plan: BiomePlan): void {
  const payload: StoredPlan = { plan, savedAt: Date.now() };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
}

export function clearStoredPlan(): void {
  localStorage.removeItem(STORAGE_KEY);
}

export function loadStoredPlan(): BiomePlan | null {
  const raw = localStorage.getItem(STORAGE_KEY);
  if (!raw) return null;
  try {
    const stored = JSON.parse(raw) as StoredPlan;
    // Re-normalize on read: the stored plan may predate a schema change.
    const { plan } = normalizePlan(stored.plan);
    return plan;
  } catch {
    clearStoredPlan();
    return null;
  }
}

export function hasStoredPlan(): boolean {
  return localStorage.getItem(STORAGE_KEY) !== null;
}

/**
 * Resolve the plan for this run. Synchronous — nothing to await.
 *
 * @param ignoreStored skip the authored plan in localStorage.
 *
 * A page replicating the authoritative world has to build the *server's* map,
 * not its own. The server has no localStorage, so it always generates
 * procedurally from the seed; a browser holding an authored plan would otherwise
 * draw different terrain under the same battle and show infantry marching across
 * water. An authored map therefore belongs to a locally-run match — `?seed=` or
 * a page with no world server — until the studio can hand its plan to the server.
 */
export function resolveMapPlan(seed: number, ignoreStored = false): MapgenResponse {
  const stored = ignoreStored ? null : loadStoredPlan();
  if (stored) return { source: 'authored', plan: stored };
  return { source: 'procedural', plan: proceduralPlan(seed) };
}

/**
 * Deterministic stand-in for an authored map: layered noise picks biomes by
 * elevation and moisture, then ridges, a river and spawns are placed. Produces
 * the same plan structure a model does, so the rest of the pipeline is
 * identical either way.
 */
/**
 * How a map is watered. Chosen per seed, because it was not chosen at all.
 *
 * Every procedural map used to get exactly one river, always through the middle
 * of the board, either vertically or horizontally. So every match was fought
 * across a central watercourse — the same strategic problem, dressed in
 * different foliage. Water is terrain, and terrain is supposed to be the thing
 * that makes one map different from another.
 */
type WaterStyle = 'dry' | 'river' | 'twinRivers' | 'centreLake' | 'sideLake';

/** How much of the low ground floods, per style. Lower means a drier map. */
const WATER_LEVEL: Readonly<Record<WaterStyle, number>> = {
  dry: 0.17,
  river: 0.30,
  twinRivers: 0.28,
  centreLake: 0.24,
  sideLake: 0.24,
};

const STYLE_SUMMARY: Readonly<Record<WaterStyle, string>> = {
  dry: 'Dry basin — open ground, no water worth the name, nowhere to hide behind.',
  river: 'A single watercourse with fords, cutting the basin in two.',
  twinRivers: 'Two watercourses and the contested ground between them.',
  centreLake: 'A lake in the middle of the basin; the fighting goes around it.',
  sideLake: 'Open ground with a lake off to one flank.',
};

function pickWaterStyle(rng: RNG): WaterStyle {
  // Weighted so a plain river is still the most common single outcome, but a
  // clear majority of maps are something else.
  const roll = rng.next();
  if (roll < 0.30) return 'river';
  if (roll < 0.50) return 'dry';
  if (roll < 0.66) return 'twinRivers';
  if (roll < 0.83) return 'centreLake';
  return 'sideLake';
}

export function proceduralPlan(seed: number): BiomePlan {
  const rng = new RNG(seed);
  const elevation = new ValueNoise(seed);
  const moisture = new ValueNoise(seed ^ 0x9e3779b9);
  const style = pickWaterStyle(rng);
  const waterLevel = WATER_LEVEL[style];

  const rows: string[] = [];
  for (let y = 0; y < COARSE; y++) {
    let row = '';
    for (let x = 0; x < COARSE; x++) {
      const nx = x / COARSE;
      const ny = y / COARSE;
      const e = elevation.fbm(nx * 3.1, ny * 3.1, 4);
      const m = moisture.fbm(nx * 2.3 + 11, ny * 2.3 + 7, 3);

      // Push the map's edges down so the playfield reads as a basin.
      const edge = Math.min(nx, ny, 1 - nx, 1 - ny);
      const h = e - Math.max(0, 0.22 - edge) * 1.1;

      let code: string;
      if (h < waterLevel) code = 'w';
      else if (h < waterLevel + 0.05) code = 's';
      else if (h > 0.74) code = 'm';
      else if (h > 0.64) code = 'r';
      else if (m > 0.62) code = 'f';
      else if (m < 0.34) code = 'p';
      else if (m < 0.42) code = 'u';
      else code = 'g';
      row += code;
    }
    rows.push(row);
  }

  const ridges = [];
  const ridgeCount = rng.int(1, 3);
  for (let i = 0; i < ridgeCount; i++) {
    const vertical = rng.bool();
    const t = rng.range(0.25, 0.75);
    ridges.push(vertical
      ? { x1: t, y1: rng.range(0, 0.25), x2: t + rng.range(-0.2, 0.2), y2: rng.range(0.75, 1), height: rng.range(1.5, 3.5) }
      : { x1: rng.range(0, 0.25), y1: t, x2: rng.range(0.75, 1), y2: t + rng.range(-0.2, 0.2), height: rng.range(1.5, 3.5) });
  }

  /*
   * A watercourse down a given axis, at a given fraction across the map.
   *
   * Both were fixed before: always the centre line, so the river was always the
   * one obstacle between the two bases and every map posed the same question.
   */
  const makeRiver = (vertical: boolean, across: number) => {
    const points = [];
    const steps = 5;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const wobble = Math.sin(t * Math.PI * 2 + seed) * 0.12 + rng.range(-0.05, 0.05);
      points.push(vertical
        ? { x: across + wobble, y: t }
        : { x: t, y: across + wobble });
    }
    return { points, width: rng.range(2, 4.5) };
  };

  const riverVertical = rng.bool();
  const rivers = style === 'river' ? [makeRiver(riverVertical, 0.5)]
    : style === 'twinRivers'
      ? [makeRiver(riverVertical, rng.range(0.26, 0.36)),
        makeRiver(riverVertical, rng.range(0.64, 0.74))]
      : [];

  /*
   * Lakes are stamped into the coarse grid rather than carved as geometry.
   *
   * A lake is a region of water, which is exactly what the coarse biome rows
   * already express — no new plan field, and a pasted map from the studio can
   * describe one the same way.
   */
  if (style === 'centreLake' || style === 'sideLake') {
    const radius = rng.range(COARSE * 0.13, COARSE * 0.2);
    // A side lake is pushed out toward one edge, on the axis across the line
    // between the two bases so it shapes the approach without blocking it.
    const cx = style === 'centreLake' ? COARSE / 2
      : (rng.bool() ? COARSE * rng.range(0.16, 0.3) : COARSE * rng.range(0.7, 0.84));
    const cy = style === 'centreLake' ? COARSE / 2
      : (rng.bool() ? COARSE * rng.range(0.16, 0.3) : COARSE * rng.range(0.7, 0.84));

    for (let y = 0; y < COARSE; y++) {
      const chars = rows[y].split('');
      for (let x = 0; x < COARSE; x++) {
        const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
        if (d <= radius) chars[x] = 'w';
        else if (d <= radius + 1.1) chars[x] = 's';
      }
      rows[y] = chars.join('');
    }
  }

  const flip = rng.bool();
  const spawns = flip
    ? { alpha: { x: 0.14, y: 0.16 }, bravo: { x: 0.86, y: 0.84 } }
    : { alpha: { x: 0.15, y: 0.85 }, bravo: { x: 0.85, y: 0.15 } };

  return {
    name: 'Unnamed Sector',
    summary: STYLE_SUMMARY[style],
    coarse: { width: COARSE, height: COARSE, rows },
    ridges,
    rivers,
    props: {
      pineDensity: rng.range(0.45, 0.8),
      rockDensity: rng.range(0.15, 0.4),
      craterDensity: rng.range(0.02, 0.09),
      mudTrackDensity: rng.range(0.03, 0.12),
    },
    spawns,
  };
}
