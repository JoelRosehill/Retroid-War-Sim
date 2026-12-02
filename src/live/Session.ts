/**
 * One match, however many pages are watching it.
 *
 * Every page used to roll its own seed, so `/`, `/admin` and `/live` were three
 * unrelated wars that happened to share a codebase. Opening a second page to
 * inspect the first showed a different battle.
 *
 * ## Why this is a shared *seed* and not a shared *world*
 *
 * The obvious approach is to run the simulation in one place and stream entity
 * state to the others. At four hundred units that is a few thousand positions,
 * facings and health values thirty times a second, and every viewer needs the
 * renderer rebuilt around entities it does not own.
 *
 * This simulation is already deterministic — fixed 30 Hz steps and seeded RNG
 * throughout, which is the property the whole headless harness relies on. So the
 * pages do not need the state; they need to *agree on the inputs*: which seed,
 * when it started, and every gift that has landed since. That is a few dozen
 * bytes, and each page reproduces the identical match from it.
 *
 * The cost is that a page joining late has to simulate forward to catch up, which
 * takes real time and is capped below. A page opened alongside another is
 * essentially instant, which is the case this is for.
 */

/** Where the session lives. Same middleware as the gift feed. */
const DEFAULT_PORT = 8080;

export interface SessionMatch {
  /** The seed every page must use. */
  readonly seed: number;
  /** Epoch milliseconds the match began, for working out how far to catch up. */
  readonly startedAt: number;
  /** Bumped when the server starts a new match, so pages know to reload. */
  readonly matchId: number;
}

function sessionUrl(path: string): string {
  const params = new URLSearchParams(window.location.search);
  const base = params.get('session')
    ?? `${window.location.protocol}//${window.location.hostname}:${DEFAULT_PORT}`;
  return `${base}${path}`;
}

/** `?session=off` runs the page on its own, as it did before. */
export function sessionEnabled(): boolean {
  return new URLSearchParams(window.location.search).get('session') !== 'off';
}

/**
 * Ask the server which match is running.
 *
 * Returns null when there is no server, and the page falls back to a seed of its
 * own — a broadcast must not fail to start because the session service is down.
 */
export async function joinSession(): Promise<SessionMatch | null> {
  if (!sessionEnabled()) return null;
  try {
    const response = await fetch(sessionUrl('/live/match'), {
      signal: AbortSignal.timeout(1500),
    });
    if (!response.ok) return null;
    const match = await response.json() as SessionMatch;
    if (typeof match.seed !== 'number' || typeof match.startedAt !== 'number') return null;
    return match;
  } catch {
    return null;
  }
}

/** Tell the server this match is over, so it can pick the next seed for everyone. */
export async function reportVictory(matchId: number): Promise<void> {
  if (!sessionEnabled()) return;
  try {
    await fetch(sessionUrl(`/live/finished?match=${matchId}`), {
      method: 'POST',
      signal: AbortSignal.timeout(1500),
    });
  } catch {
    // The server will notice on its own timer; this only makes it prompt.
  }
}

/**
 * Watch for the server starting a new match.
 *
 * The callback fires when the match id changes, which is every page's cue to load
 * the new seed. That is how all the views stay on the same war indefinitely
 * without anyone touching them.
 */
export function watchSession(onNewMatch: (match: SessionMatch) => void): () => void {
  if (!sessionEnabled()) return () => {};
  const source = new EventSource(sessionUrl('/live/events'));
  source.addEventListener('match', (event) => {
    try {
      onNewMatch(JSON.parse((event as MessageEvent<string>).data) as SessionMatch);
    } catch {
      // Ignore a malformed frame; the next one will do.
    }
  });
  return () => source.close();
}
