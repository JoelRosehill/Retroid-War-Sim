/**
 * The doctrine point pool — each agent's strategic budget for a round.
 *
 * Every 30 seconds an agent spends ten points across attack, defence, research
 * and economy. The split is the single knob that makes one round differ from
 * the next: it is chosen fresh each round (by an advisor, or locally), and it
 * moves real levers rather than decorating the HUD. A commander who dumps eight
 * points into economy really does out-mine and under-defend, and loses the base
 * to a rush that a defensive split would have held.
 *
 * Effects are expressed as multipliers and shifts against the profile's own
 * values, so a doctrine keeps its character — BRAVO with high attack points is
 * still more cautious than ALPHA with the same split.
 */
import { clamp, lerp } from '../core/MathUtils';

export interface DoctrinePoints {
  attack: number;
  defence: number;
  research: number;
  economy: number;
}

export const DOCTRINE_CATEGORIES = ['attack', 'defence', 'research', 'economy'] as const;
export type DoctrineCategory = (typeof DOCTRINE_CATEGORIES)[number];

/** Points available each round. */
export const DOCTRINE_POINT_POOL = 10;

/** Even-ish split, used before the first advice lands and as the failure case. */
export const BALANCED_POINTS: DoctrinePoints = Object.freeze({
  attack: 3, defence: 3, research: 2, economy: 2,
});

/** Share of the pool spent on a category, where an even split is 0.25. */
function share(points: number): number {
  return clamp(points / DOCTRINE_POINT_POOL, 0, 1);
}

export interface DoctrineEffects {
  /** Multiplier on the attackers needed before a wave commits. */
  waveThresholdScale: number;
  /** Added to profile aggression. */
  aggressionShift: number;
  /** Added to the profile's garrison share. */
  defenceRatioShift: number;
  /** Multiplier on how many static defences may stand. */
  defenceCapScale: number;
  /** Multiplier on the army size the economy is asked to sustain. */
  armySizeScale: number;
  /** Multiplier on coins held back from the army. */
  reserveScale: number;
  /** Build-order boost for income structures. */
  economyBuildBias: number;
  /** Build-order boost for tech structures. */
  researchBuildBias: number;
  /** Extra copies of income structures allowed beyond the profile's cap. */
  extraEconomyBuildings: number;
  /** 0-1 preference for higher-tier units when choosing what to produce. */
  tierPreference: number;
}

/**
 * Translate a point split into the multipliers the controller actually reads.
 *
 * The ranges are deliberately wide. A timid 1-point attack allocation should
 * visibly refuse to commit, and an 8-point one should throw waves in early and
 * often — if the extremes are not distinguishable on screen, the whole
 * mechanic is invisible and the rounds all look the same.
 */
export function doctrineEffects(points: DoctrinePoints): DoctrineEffects {
  const attack = share(points.attack);
  const defence = share(points.defence);
  const research = share(points.research);
  const economy = share(points.economy);

  return {
    waveThresholdScale: lerp(1.45, 0.5, attack),
    aggressionShift: (attack - 0.25) * 0.5,

    defenceRatioShift: (defence - 0.25) * 0.45,
    defenceCapScale: lerp(0.4, 2.4, defence),

    armySizeScale: lerp(0.75, 1.4, economy),
    // A heavy economy split spends rather than hoards; a light one keeps a
    // cushion because it cannot replace losses quickly.
    reserveScale: lerp(1.35, 0.55, economy),
    economyBuildBias: economy,
    extraEconomyBuildings: Math.round(economy * 6),

    researchBuildBias: research,
    tierPreference: research,
  };
}

/** Structures each category will pay a premium to get built sooner. */
export const ECONOMY_BUILDINGS = new Set(['miningRig', 'supplyDepot', 'powerGenerator']);
export const RESEARCH_BUILDINGS = new Set(['researchStation', 'techLab', 'radar', 'commsHub', 'airfield']);

/**
 * Coerce arbitrary numbers into whole points summing to exactly the pool.
 *
 * Largest-remainder, so a model that returns fractions, a total of 9, or a
 * total of 40 all resolve to a legal split rather than being rejected. An
 * advisor that is nearly right should still get to play.
 */
export function normaliseDoctrinePoints(raw: Partial<Record<DoctrineCategory, number>>): DoctrinePoints {
  const cleaned = DOCTRINE_CATEGORIES.map((key) => {
    const value = raw[key];
    return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, value) : 0;
  });

  const total = cleaned.reduce((sum, value) => sum + value, 0);
  if (total <= 0) return { ...BALANCED_POINTS };

  const scaled = cleaned.map((value) => (value / total) * DOCTRINE_POINT_POOL);
  const floored = scaled.map((value) => Math.floor(value));
  let remaining = DOCTRINE_POINT_POOL - floored.reduce((sum, value) => sum + value, 0);

  const order = scaled
    .map((value, index) => ({ index, fraction: value - Math.floor(value) }))
    .sort((a, b) => b.fraction - a.fraction);

  for (let i = 0; remaining > 0; i = (i + 1) % order.length) {
    floored[order[i].index]++;
    remaining--;
  }

  return {
    attack: floored[0],
    defence: floored[1],
    research: floored[2],
    economy: floored[3],
  };
}

/** Validate an advisor's allocation before it can touch the simulation. */
export function parseDoctrinePoints(raw: unknown): DoctrinePoints | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const source = raw as Record<string, unknown>;

  const picked: Partial<Record<DoctrineCategory, number>> = {};
  let present = false;
  for (const key of DOCTRINE_CATEGORIES) {
    const value = source[key];
    if (typeof value === 'number' && Number.isFinite(value)) {
      picked[key] = value;
      present = true;
    }
  }
  if (!present) return null;

  return normaliseDoctrinePoints(picked);
}

/** Compact readout for the HUD, e.g. `ATK 4 DEF 2 RES 1 ECO 3`. */
/**
 * Tight on purpose: this goes on one line of a 250px HUD panel.
 *
 * Spaced out as `ATK 4  DEF 2  RES 1  ECO 3` the whole line measured 279px in
 * 222px of room, so the panel cut it off mid-word and the economy figure was
 * simply never visible. Closing the label up to its number and single-spacing
 * the groups brings the line to 216px with every value still on it, which is a
 * better answer than an ellipsis eating the last one.
 */
export function formatDoctrinePoints(points: DoctrinePoints): string {
  return `ATK${points.attack} DEF${points.defence} RES${points.research} ECO${points.economy}`;
}
