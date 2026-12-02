/**
 * Shared start-up for every view.
 *
 * The page decides how the match is presented; everything else — seed, format,
 * terrain brief, advisor — is read from the query string here, identically on
 * all of them. Two pages opened on the same seed therefore run the same match:
 *
 *   ?seed=1234          fixed seed — same map, same match, every time
 *   ?format=vertical    pin to a fixed capture frame, 9:16 for shorts
 *                       (also: landscape, square); every page but /live
 *                       otherwise fills its window
 *   ?prompt=...         the terrain brief handed to the map generator
 *   ?size=160           battlefield edge in tiles (64-224)
 *   ?advisor=local      disable the live DeepSeek general
 */
import { Game } from './Game';
import { joinSession } from './live/Session';
import { WorldClient, worldServerEnabled, worldSocketUrl } from './net/WorldClient';
import { MAP_SIZE, TEAMS, clampMapSize, type TeamId } from './core/Config';
import type { ViewProfile } from './core/Views';
import type { Advisor } from './ai/Advisor';
import { createDeepSeekAdvisor } from './ai/DeepSeekAdvisor';

/**
 * Pick the strategic advisor. DeepSeek is the default because a live advisor is
 * the whole point of the doctrine-point system — without one every match opens
 * with the same allocation and plays out the same way.
 *
 * `?advisor=local` turns it off for offline or deterministic runs.
 *
 * Both commanders get the *same* temperature. They used to differ — 1.3 for
 * ALPHA against 1.1 for BRAVO — on the reasoning that identical settings would
 * make them converge on identical plans. What it actually did was hand BRAVO a
 * permanent advantage in every match ever played in the browser: temperature is
 * how much noise the model puts in its own decisions, so the hotter general is
 * simply the worse general. Divergence comes from the per-general temperaments
 * in `Personality.ts` and from each side's own seeded stream, which vary the two
 * commanders without making one of them stupider than the other.
 */
function makeAdvisorFactory(mode: string): ((team: TeamId) => Advisor) | undefined {
  if (mode === 'local') return undefined;
  return (team: TeamId) => createDeepSeekAdvisor(TEAMS[team].short, {
    temperature: ADVISOR_TEMPERATURE,
  });
}

/** One value, both generals. See `makeAdvisorFactory`. */
const ADVISOR_TEMPERATURE = 1.2;

function readOptions(): {
  seed: number;
  format: 'landscape' | 'vertical' | 'square';
  formatPinned: boolean;
  prompt: string;
  advisor: 'local' | 'deepseek';
  mapSize: number;
  joinedAt?: number;
  matchId?: number;
  client?: WorldClient;
} {
  const params = new URLSearchParams(window.location.search);

  const seedParam = params.get('seed');
  const seed = seedParam !== null && Number.isFinite(Number(seedParam))
    ? Number(seedParam) >>> 0
    : (Math.random() * 0xffffffff) >>> 0;

  /*
   * An explicit `?format=` pins a display page to a capture resolution.
   *
   * `/`, `/view` and `/admin` otherwise take the shape of their window.
   * Recording wants the opposite — one known frame whatever it was framed on —
   * so naming a format is what asks for the fixed frame and the letterbox
   * around it.
   */
  const formatParam = params.get('format');
  const formatPinned = formatParam === 'vertical' || formatParam === 'square'
    || formatParam === 'landscape';
  const format = formatParam === 'vertical' || formatParam === 'square' ? formatParam : 'landscape';

  const prompt = params.get('prompt')
    ?? 'A contested river valley between forested highlands and open mud flats, '
     + 'with a rocky ridge splitting the centre and a shallow ford as the only easy crossing.';

  const advisor = params.get('advisor') === 'local' ? 'local' : 'deepseek';
  const mapSize = clampMapSize(Number(params.get('size') ?? MAP_SIZE));

  return { seed, format, formatPinned, prompt, advisor, mapSize };
}

/**
 * Say on the page, not just in the console, that this war is nobody else's.
 *
 * A page with no world looks completely normal — a war, a map, two commanders —
 * and the only way to tell is that the *other* page is showing a different one.
 * That is a genuinely confusing failure: it reads as a sync bug between pages
 * when it is really four pages each running a private match because nothing is
 * in charge.
 *
 * Only on pages carrying operator chrome. `/`, `/view` and `/live` are pointed
 * at cameras, monitors and streams, and a diagnostic burned into the picture
 * would be worse than the confusion it prevents — those get the console line
 * and the boot line instead.
 */
function markStandalone(url: string): void {
  const badge = document.createElement('div');
  badge.id = 'standalone';
  badge.innerHTML = '<b>STANDALONE</b>'
    + '<span>No world server — this page is running its own match, '
    + 'and every other page is running a different one.</span>'
    + `<i>Nothing answered at ${url}. Start it with: npm run world</i>`;
  document.body.appendChild(badge);
}

export async function boot(view: ViewProfile): Promise<void> {
  const stage = document.getElementById('stage');
  const bootEl = document.getElementById('boot');
  const barEl = document.querySelector<HTMLElement>('#bar > i');
  const msgEl = document.getElementById('boot-msg');
  if (!stage || !bootEl || !barEl || !msgEl) throw new Error('boot markup missing');

  const { advisor, ...opts } = readOptions();

  /*
   * One world, several windows onto it.
   *
   * The page tries the authoritative world first. If it answers, this page runs
   * no simulation at all: it builds the terrain from the world's seed and draws
   * the entity state that arrives over the socket, so `/`, `/admin` and `/live`
   * are three views of the same battle rather than three reproductions of it —
   * and a change made on one of them is a change to the world every other one is
   * watching.
   *
   * Two fallbacks, in order. With no world server the page joins the older
   * shared-*seed* session, which agrees on which match to run but leaves each
   * page running its own copy. With neither, it rolls a seed and plays alone.
   * An explicit `?seed=` skips both: that is how one specific battle is examined.
   */
  let client: WorldClient | undefined;
  if (worldServerEnabled()) {
    msgEl.textContent = 'finding the world';
    const candidate = new WorldClient();
    const match = await candidate.open();
    if (match) {
      client = candidate;
      opts.seed = match.seed;
      opts.mapSize = match.mapSize;
      opts.matchId = match.matchId;
    } else {
      candidate.close();
      /*
       * Say so, loudly, once.
       *
       * A page that cannot reach the world falls back to running the match by
       * itself, and the fallback looks exactly like success — same war, same
       * map, drawn the same way. What changes is that every control wired to
       * the world stops doing anything, the operator's test gifts included, and
       * nothing on screen explains why. Naming the address that was tried turns
       * that into a one-line diagnosis: wrong host, wrong port, or nothing
       * listening.
       */
      console.warn(
        `[retroid] no world server answered at ${worldSocketUrl()} — this page is `
        + 'running its own match. Operator controls that talk to the world, '
        + 'including gift tests, will not do anything. Pass ?world=ws://HOST:8080'
        + '/live/world if the world server is on another machine.',
      );
      if (view.controls) markStandalone(worldSocketUrl());
    }
  }

  if (!client) {
    const explicitSeed = new URLSearchParams(window.location.search).has('seed');
    const session = explicitSeed ? null : await joinSession();
    if (session) {
      opts.seed = session.seed;
      opts.joinedAt = session.startedAt;
      opts.matchId = session.matchId;
    }
  }

  msgEl.textContent = client
    ? `watching match ${opts.matchId} — seed ${opts.seed}`
    : worldServerEnabled()
      ? `no world server — running seed ${opts.seed} alone`
      : `seed ${opts.seed}`;

  const game = new Game();

  /*
   * Say when start-up has stopped moving, and why it probably has.
   *
   * A frozen loading bar is the least diagnosable state this application has —
   * it looks identical whether the machine is slow, the tab is in the
   * background, or something threw. Watching the clock between progress reports
   * costs nothing and turns "it never loads" into a sentence somebody can act
   * on.
   */
  let lastProgressAt = Date.now();
  const stallWatch = window.setInterval(() => {
    const stalledFor = Math.round((Date.now() - lastProgressAt) / 1000);
    if (stalledFor < 15) return;
    msgEl.textContent = document.visibilityState === 'hidden'
      ? `paused — this tab is in the background (${stalledFor}s)`
      : `still working… (${stalledFor}s) — a slow device can take a few minutes`;
  }, 2000);
  window.addEventListener('pagehide', () => window.clearInterval(stallWatch));

  try {
    await game.start({
      ...opts,
      view,
      client,
      /*
       * Only the world talks to the advisor.
       *
       * A replicating page has no commanders to advise, so it never builds a
       * factory — which also means opening five tabs on a broadcast does not
       * quintuple the DeepSeek bill, as it did when every page ran its own pair
       * of generals.
       */
      advisorFactory: client ? undefined : makeAdvisorFactory(advisor),
      mount: stage,
      onProgress: (done, total, labelText) => {
        barEl.style.width = `${Math.round((done / Math.max(1, total)) * 100)}%`;
        msgEl.textContent = labelText;
        lastProgressAt = Date.now();
      },
    });
  } catch (error) {
    window.clearInterval(stallWatch);
    msgEl.textContent = `failed: ${(error as Error).message}`;
    throw error;
  }

  window.clearInterval(stallWatch);
  bootEl.classList.add('hidden');
  setTimeout(() => bootEl.remove(), 600);

  // Close the session and gift streams on the way out, so a reload does not leave
  // an orphaned EventSource retrying against the middleware.
  window.addEventListener('pagehide', () => game.dispose());

  const benchmarkParam = new URLSearchParams(window.location.search).get('benchmark');
  if (benchmarkParam !== null) {
    const seconds = Number.isFinite(Number(benchmarkParam))
      ? Math.max(1, Number(benchmarkParam))
      : 30 * 60;
    const output = document.createElement('pre');
    output.id = 'benchmark-result';
    output.dataset.status = 'running';
    output.style.cssText = 'position:fixed;inset:0;z-index:99999;margin:0;padding:16px;overflow:auto;background:#071014;color:#bff7df;font:14px monospace;white-space:pre-wrap';
    output.textContent = `running seed ${opts.seed} for up to ${seconds} sim-seconds…`;
    document.body.appendChild(output);
    const result = await game.runHeadlessBenchmark(seconds);
    output.dataset.status = 'complete';
    output.textContent = JSON.stringify({ seed: opts.seed, ...result }, null, 2);
  }
}
