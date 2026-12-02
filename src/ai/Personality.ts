/**
 * A general's temperament, rolled fresh each match.
 *
 * The doctrines in `Profiles.ts` decide what a side *builds*. They say nothing
 * about how it fights, so both generals fought identically: same evaluation,
 * same objective, same timing. Two identical players in a symmetric game
 * produce a symmetric result, which on screen is a frontline that never moves —
 * and giving them an influence map only relocates the problem, because both
 * would find the same weak lane and flank into each other on it.
 *
 * These four numbers break the tie. They are seeded, so a seed still reproduces
 * its match exactly; they differ between the two sides of the same match, so
 * the two generals are never the same general.
 */
import type { RNG } from '../core/RNG';

export interface GeneralTraits {
  /**
   * How readily the hammer is committed. Low waits for the whole force to
   * assemble; high goes in with what has arrived.
   */
  readonly aggression: number;
  /**
   * How much hostile influence this general will march a flanking force
   * through. Low insists on a genuinely empty lane and will swing very wide to
   * find one; high accepts a shorter, hotter route.
   */
  readonly riskTolerance: number;
  /**
   * Preferred bearing around the enemy's main body: negative favours one hand,
   * positive the other, near zero has no preference and takes the cheapest lane
   * on offer. A standing preference, not a coin flip per operation — a general
   * who reverses every time has no plan.
   */
  readonly flankBias: number;
  /** Share of an attack held back as the anvil to fix the enemy in place. */
  readonly anvilShare: number;
}

/** A short human-readable summary, for the console and the operation log. */
export function describeTraits(traits: GeneralTraits): string {
  const hand = traits.flankBias < -0.25 ? 'left'
    : traits.flankBias > 0.25 ? 'right'
      : 'either';
  return `aggression ${traits.aggression.toFixed(2)}`
    + ` · risk ${traits.riskTolerance.toFixed(2)}`
    + ` · flank ${hand}`
    + ` · anvil ${Math.round(traits.anvilShare * 100)}%`;
}

/**
 * Roll a temperament.
 *
 * The ranges are deliberately narrow enough that no roll produces a general who
 * simply does not fight: an anvil is always between a third and half the force,
 * and even the most cautious general will cross ground the enemy holds lightly.
 * The point is asymmetry, not a lottery on competence.
 */
export function rollTraits(rng: RNG): GeneralTraits {
  return {
    aggression: rng.range(0.3, 1),
    riskTolerance: rng.range(0.25, 1),
    // Split evenly between a settled preference and none, so some matches are
    // decided by two generals hooking the same way and some by a real mismatch.
    flankBias: rng.bool(0.5) ? (rng.bool(0.5) ? -1 : 1) * rng.range(0.4, 1) : rng.range(-0.2, 0.2),
    anvilShare: rng.range(0.35, 0.5),
  };
}
