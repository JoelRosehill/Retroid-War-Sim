/**
 * The edit: how a four-second replay spends its time.
 *
 * ## Why this is its own module
 *
 * Three things have to agree about how long a replay lasts. The player runs it,
 * the world server holds the war still for exactly that long, and the headless
 * probe measures it. When those numbers lived in two files they drifted, and
 * the symptom was the war lurching forward as the broadcast came back — the
 * server had released it seconds before the page had finished looking. So the
 * shape of the edit is one table, imported by all three, with no rendering
 * dependency of any kind.
 *
 * ## The shape
 *
 * A replay is not a slow-motion clip. It is a cut with a rhythm:
 *
 * ```
 *   entry    push in from the live shot                     0.30s
 *   pre-roll both units alive and moving, 60% speed         1.00s
 *   shot     the round travels, the line draws itself       0.55s
 *   hit stop everything stops dead for three frames         0.06s
 *   impact   25% speed easing back to full                  1.00s
 *   freeze   nothing moves; line, names and card all up     0.80s
 *   exit     labels out, camera back to live                0.60s
 * ```
 *
 * The freeze is the product. It is the frame somebody screenshots, and every
 * other segment exists to make that frame legible: the pre-roll says who these
 * two are before the shot rather than after, the slow section shows the round
 * crossing the gap, and the freeze holds still long enough to read all of it.
 *
 * ## Why the segments are fixed and the speeds are not
 *
 * The `shot` segment covers the round's real flight, whatever that was — a
 * quarter of a second for a rifle, three seconds for an artillery arc. Playing
 * every one at a fixed 15% would make the artillery replay twenty seconds long.
 * Fixing the *duration* and letting the speed fall out of it means every replay
 * is the same length, which is what lets the server hold the world for a
 * constant time, and a long shell still visibly arcs across the frame.
 */

/** Real seconds each segment occupies. See the table above. */
export const RAMP = {
  entry: 0.30,
  preRoll: 1.00,
  shot: 0.55,
  hitStop: 0.06,
  impact: 1.00,
  freeze: 0.80,
  exit: 0.60,
} as const;

/** Total wall-clock length of a replay, start to finish. */
export const REPLAY_REAL_SECONDS =
  RAMP.entry + RAMP.preRoll + RAMP.shot + RAMP.hitStop
  + RAMP.impact + RAMP.freeze + RAMP.exit;

/** Simulation seconds of run-up shown before the muzzle flash. */
export const PREROLL_SOURCE = 0.6;
/** Simulation seconds shown after the round lands. */
export const IMPACT_SOURCE = 0.6;
/**
 * Longest flight the shot segment will show.
 *
 * A round in the air for longer than this is played from its last two seconds:
 * the launch is off the front of the window, the arc still crosses the frame,
 * and the alternative is a pre-roll that starts before the tape does.
 */
export const MAX_FLIGHT = 2.0;

export type ReplayPhase =
  | 'entry' | 'pre-roll' | 'shot' | 'hit-stop' | 'impact' | 'freeze' | 'exit';

export interface RampFrame {
  readonly phase: ReplayPhase;
  /** Simulation seconds from the start of the played window. */
  readonly source: number;
  /** Simulation seconds since the round landed; negative before it does. */
  readonly sinceImpact: number;
  /** How much of the trajectory has drawn itself, 0 to 1. */
  readonly draw: number;
  /** Nameplate and slug-line opacity. */
  readonly labels: number;
  /** Summary-card opacity. Up only on the freeze frame. */
  readonly card: number;
  /** 0 at the live camera, 1 at the replay's own framing. */
  readonly framing: number;
  /** Extra push-in accumulated over the clip, as a zoom multiplier. */
  readonly drift: number;
  /** One-shot flag on the frame the hit stop begins. */
  readonly kick: boolean;
  readonly done: boolean;
}

/** Smooth at both ends; used for the entry push and the impact ramp. */
function ease(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - ((-2 * t + 2) ** 3) / 2;
}

/**
 * Where a replay is, `real` seconds in.
 *
 * @param flight how long the round was actually in the air, in simulation
 *   seconds. Zero for a beam or a contact charge, which arrive instantly.
 * @param reduced honour `prefers-reduced-motion`: no push-in, no drift, no
 *   kick. The information — the line, the names, the freeze — is untouched,
 *   because that is the part a viewer who turned motion off still needs.
 */
export function rampAt(real: number, flight: number, reduced: boolean): RampFrame {
  const air = Math.max(0, Math.min(MAX_FLIGHT, flight));
  const impactSource = PREROLL_SOURCE + air;

  const entryEnd = RAMP.entry;
  const preRollEnd = entryEnd + RAMP.preRoll;
  const shotEnd = preRollEnd + RAMP.shot;
  const stopEnd = shotEnd + RAMP.hitStop;
  const impactEnd = stopEnd + RAMP.impact;
  const freezeEnd = impactEnd + RAMP.freeze;
  const exitEnd = freezeEnd + RAMP.exit;

  const at = Math.max(0, real);
  const base = {
    drift: reduced ? 1 : 1 + Math.min(0.12, (at / exitEnd) * 0.12),
    done: at >= exitEnd,
  };

  if (at < entryEnd) {
    return {
      ...base, phase: 'entry', source: 0, sinceImpact: -impactSource,
      draw: 0, labels: reduced ? 1 : at / entryEnd, card: 0,
      framing: reduced ? 1 : ease(at / entryEnd), kick: false,
    };
  }
  if (at < preRollEnd) {
    const t = (at - entryEnd) / RAMP.preRoll;
    return {
      ...base, phase: 'pre-roll', source: PREROLL_SOURCE * t,
      sinceImpact: PREROLL_SOURCE * t - impactSource,
      draw: 0, labels: 1, card: 0, framing: 1, kick: false,
    };
  }
  if (at < shotEnd) {
    const t = (at - preRollEnd) / RAMP.shot;
    return {
      ...base, phase: 'shot', source: PREROLL_SOURCE + air * t,
      sinceImpact: air * t - air,
      // The line draws itself over the whole segment, so a beam — which has no
      // flight at all — still visibly arrives rather than being simply present.
      draw: t, labels: 1, card: 0, framing: 1, kick: false,
    };
  }
  if (at < stopEnd) {
    return {
      ...base, phase: 'hit-stop', source: impactSource, sinceImpact: 0,
      draw: 1, labels: 1, card: 0, framing: 1,
      kick: at - shotEnd < 0.02 && !reduced,
    };
  }
  if (at < impactEnd) {
    const t = (at - stopEnd) / RAMP.impact;
    // Quarter speed easing back to full, so the bodies fall at a readable rate
    // and the shot ends at something close to real time.
    return {
      ...base, phase: 'impact',
      source: impactSource + IMPACT_SOURCE * ease(t),
      sinceImpact: IMPACT_SOURCE * ease(t),
      draw: 1, labels: 1, card: 0, framing: 1, kick: false,
    };
  }
  if (at < freezeEnd) {
    return {
      ...base, phase: 'freeze', source: impactSource + IMPACT_SOURCE,
      sinceImpact: IMPACT_SOURCE, draw: 1, labels: 1,
      card: Math.min(1, (at - impactEnd) / 0.2), framing: 1, kick: false,
    };
  }
  const t = Math.min(1, (at - freezeEnd) / RAMP.exit);
  return {
    ...base, phase: 'exit', source: impactSource + IMPACT_SOURCE,
    sinceImpact: IMPACT_SOURCE, draw: 1,
    labels: 1 - t, card: 1 - t,
    // Back out to the live shot over the last stretch, the mirror of the entry.
    framing: reduced ? 1 : 1 - ease(t), kick: false,
  };
}
