/**
 * The move that turns two screens into one, for the length of a replay.
 *
 * The broadcast is a split screen and stays a split screen — that argument is
 * made at the top of `SplitScreen.ts` and nothing here contradicts it. An
 * instant replay is the exception, because a replay is not a third view of the
 * war: it is the same war a few seconds ago, and showing it in one half while
 * the other half carries on live is the most confusing thing this page could
 * do. So both halves leave, together, and what they were covering the whole
 * time — one full-frame picture — is what the replay plays on.
 *
 * This class is only the clock. It knows how far the halves have travelled and
 * which way they are going; `SplitScreen` and `LiveOverlay` know what that
 * means for their own contents, and `Game` decides when a replay is worth one.
 *
 * Two different durations, on purpose. Opening is a movement the audience is
 * meant to notice — it is the announcement that something worth seeing again
 * just happened — so it takes its time. Closing is over almost before it
 * registers: the war is back on screen and the last thing it needs is a slow
 * curtain in front of it.
 */

/** Long enough to read as deliberate; short enough not to miss the aftermath. */
const OPEN_SECONDS = 0.5;
/** Swift. The replay is over and the fight has moved on. */
const CLOSE_SECONDS = 0.3;

export type CurtainPhase = 'closed' | 'opening' | 'open' | 'closing';

/**
 * Smooth at both ends.
 *
 * Linear travel looks mechanical, and a curve that only eases out starts with a
 * jolt — which on a picture the size of half a phone screen reads as a dropped
 * frame rather than as a movement.
 */
function easeInOut(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - ((-2 * t + 2) ** 3) / 2;
}

export class ReplayCurtain {
  private phase: CurtainPhase = 'closed';
  /** Progress through the current transition, 0..1. */
  private t = 0;

  /** How far the halves have parted: 0 closed, 1 fully clear of the frame. */
  amount = 0;

  /** Start parting the halves. Ignored if they are already open or opening. */
  open(): void {
    if (this.phase === 'open' || this.phase === 'opening') return;
    // Pick up from wherever a reversal caught it, so an open that interrupts a
    // close does not jump back to the seam first.
    this.t = this.amount;
    this.phase = 'opening';
  }

  /** Bring them back. Ignored if they are already closed or closing. */
  close(): void {
    if (this.phase === 'closed' || this.phase === 'closing') return;
    this.t = 1 - this.amount;
    this.phase = 'closing';
  }

  /** Snap to closed with no animation — for a match change or a teardown. */
  reset(): void {
    this.phase = 'closed';
    this.t = 0;
    this.amount = 0;
  }

  update(dt: number): void {
    if (this.phase === 'closed' || this.phase === 'open') return;

    const opening = this.phase === 'opening';
    this.t += Math.max(0, dt) / (opening ? OPEN_SECONDS : CLOSE_SECONDS);
    if (this.t >= 1) {
      this.t = 1;
      this.phase = opening ? 'open' : 'closed';
    }
    const eased = easeInOut(this.t);
    this.amount = opening ? eased : 1 - eased;
  }

  /** True once the halves are fully clear and the replay owns the frame. */
  get isOpen(): boolean { return this.phase === 'open'; }

  /** True only when the broadcast is back to its normal two halves. */
  get isClosed(): boolean { return this.phase === 'closed'; }

  /** True whenever the halves are anywhere but home. */
  get moving(): boolean { return this.phase === 'opening' || this.phase === 'closing'; }
}
