/**
 * Where a round lands on a vehicle, and what that is worth.
 *
 * Until now a tank took the same damage from every direction, which made the
 * turning radius — the one thing that already said "heavy" about a vehicle —
 * purely cosmetic. A chassis that has to rotate before it can pursue is
 * *supposed* to be a liability, and it was not one: nothing punished being
 * caught side-on, so nothing rewarded manoeuvring to catch something.
 *
 * ## Three arcs, not a curve
 *
 * A smooth falloff around the hull would be more physical and would read as
 * nothing at all: a viewer cannot see the difference between 0.9× and 1.1×.
 * Three flat bands are legible — a shot that came in from behind does markedly
 * more, and it does the same markedly-more every time, so the pattern is
 * learnable by someone watching rather than being noise.
 *
 * ## Balance
 *
 * The front is *stronger* than the old flat rate and the rear is much weaker, so
 * a tank driven head-on at a line lasts longer than it used to and a tank caught
 * out of position dies faster. That is the trade the whole model exists to make.
 * Head-on is the common case, so the arcs are deliberately narrow: a vehicle only
 * gets the frontal bonus while it is genuinely pointed at what is shooting it.
 *
 * Applies to every ground vehicle, and only to ground vehicles. Infantry have no
 * meaningful facing at this scale, aircraft are not hit in the hull, and a
 * building does not have a back.
 */
import { EntityKind } from '../data/types';
import { angleDelta } from '../core/MathUtils';
import type { SimEntity } from '../entities/SimEntity';

/**
 * Half-width of the frontal arc, in radians. Roughly 60° either side of the nose.
 *
 * Narrow on purpose. Widen this and almost every shot in the game becomes a
 * frontal hit, which is the same as having no model at all.
 */
const FRONT_ARC = 1.05;
/** Half-width of the rear arc. Matched to the front so the sides are symmetric. */
const REAR_ARC = 1.05;

/** Glacis plate: sloped, thickest, and pointed at whatever it is driving toward. */
const FRONT = 0.72;
/** Flank: the reference value, so a side-on hit is the unmodified number. */
const SIDE = 1;
/** Engine deck and fuel. Getting behind a tank is meant to be worth doing. */
const REAR = 1.5;

/**
 * Damage multiplier for a hit on `defender` coming from `(fromX, fromY)`.
 *
 * Returns 1 for anything without a hull, and for a hit with no traceable origin
 * — splash from an unowned explosion, scripted damage, a debug command. An
 * unattributed hit landing on the roof is the honest reading.
 */
export function facingMultiplier(
  defender: SimEntity, fromX: number, fromY: number,
): number {
  if (defender.def.kind !== EntityKind.Vehicle) return 1;

  /*
   * Screen-space bearing, matching `faceTarget`.
   *
   * `facing` is stored in the isometric screen frame rather than in grid space —
   * it is what picks one of eight pre-baked sprite facings — so the bearing to
   * the shooter has to be built the same way or the arcs sit at 45° to the hull
   * that is drawn. Getting this wrong would be invisible in the numbers and
   * obvious on screen, which is the worst combination.
   */
  const bearing = Math.atan2(
    (fromX + fromY) - (defender.gx + defender.gy),
    (fromX - fromY) - (defender.gx - defender.gy),
  );
  const offset = Math.abs(angleDelta(defender.facing, bearing));

  if (offset <= FRONT_ARC) return FRONT;
  if (offset >= Math.PI - REAR_ARC) return REAR;
  return SIDE;
}

/** Which plate a hit from this bearing lands on, for the probe and the log. */
export function facingName(
  defender: SimEntity, fromX: number, fromY: number,
): 'front' | 'side' | 'rear' | 'none' {
  if (defender.def.kind !== EntityKind.Vehicle) return 'none';
  const bearing = Math.atan2(
    (fromX + fromY) - (defender.gx + defender.gy),
    (fromX - fromY) - (defender.gx - defender.gy),
  );
  const offset = Math.abs(angleDelta(defender.facing, bearing));
  if (offset <= FRONT_ARC) return 'front';
  if (offset >= Math.PI - REAR_ARC) return 'rear';
  return 'side';
}
