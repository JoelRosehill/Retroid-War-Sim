/**
 * The TikTok middleware: stream events in, one-way event stream out.
 *
 *   node tools/live/server.mjs --user someaccount    # real gifts from a live room
 *   node tools/live/server.mjs --simulate            # synthetic events, for testing
 *   node tools/live/server.mjs --simulate --storm    # synthetic load test
 *
 * `--user` is the real thing. `--simulate` exists because the pipeline has to be
 * verifiable without a live audience: it is how the spawn rate and the population
 * cap were measured, and both were wrong before it caught them. Everything it
 * emits is flagged `simulated` and labelled as such on screen, so a test feed can
 * never be mistaken for viewers.
 *
 * Deliberately separate from the game. A network listener sharing a process with
 * the renderer means a slow socket read is a dropped frame, and the whole point of
 * the split is that a gift storm cannot touch the broadcast's frame rate.
 *
 * ## Two things worth knowing before going live
 *
 * `tiktok-live-connector` is an unofficial client for a private API. It reads
 * public events from a live room and needs no login, but TikTok can change the
 * protocol without notice and using it may sit outside their terms of service —
 * that is a decision for whoever runs the stream, not something this file can
 * settle. It is imported lazily so the simulator works whether or not it is
 * installed.
 *
 * Transport is Server-Sent Events, not a WebSocket. The traffic only ever flows
 * one way, `EventSource` reconnects by itself, and it needs nothing installed at
 * either end — so the engine side can be exercised the moment this file runs.
 */
import { createServer } from 'node:http';

const args = new Map();
for (let i = 2; i < process.argv.length; i++) {
  const arg = process.argv[i];
  if (!arg.startsWith('--')) continue;
  const next = process.argv[i + 1];
  args.set(arg.slice(2), next && !next.startsWith('--') ? next : 'true');
}

const PORT = Number(args.get('port') ?? 8080);
const SIMULATE = args.get('simulate') === 'true';
const STORM = args.get('storm') === 'true';
const USER = args.get('user');

/** Connected engine clients. One per open broadcast page. */
const clients = new Set();

/*
 * The match every page is watching.
 *
 * The server owns the seed so that `/`, `/admin` and `/live` cannot disagree about
 * which war is running. Each page reproduces the match from the seed and the start
 * time; the simulation is deterministic, so identical inputs give an identical
 * battle without streaming any state.
 */
let match = { seed: (Math.random() * 0xffffffff) >>> 0, startedAt: Date.now(), matchId: 1 };
/** Seconds after a reported victory before the next seed goes out. */
const BETWEEN_MATCHES = 10;
/** A match nobody reports finished is replaced anyway, so a stall cannot wedge it. */
const MATCH_TIME_LIMIT = 60 * 60 * 1000;
let advancing = false;

function nextMatch(reason) {
  match = {
    seed: (Math.random() * 0xffffffff) >>> 0,
    startedAt: Date.now(),
    matchId: match.matchId + 1,
  };
  advancing = false;
  console.log(`[live] match ${match.matchId} — seed ${match.seed} (${reason})`);
  for (const client of clients) {
    try {
      client.write(`event: match\ndata: ${JSON.stringify(match)}\n\n`);
    } catch { clients.delete(client); }
  }
}

/** A page reports the war settled; everyone moves on together after a pause. */
function finishMatch(matchId) {
  if (advancing || matchId !== match.matchId) return;
  advancing = true;
  console.log(`[live] match ${matchId} decided — next in ${BETWEEN_MATCHES}s`);
  setTimeout(() => nextMatch('previous decided'), BETWEEN_MATCHES * 1000);
}

setInterval(() => {
  if (!advancing && Date.now() - match.startedAt > MATCH_TIME_LIMIT) {
    nextMatch('time limit');
  }
}, 30000);

function broadcast(event) {
  const frame = `data: ${JSON.stringify(event)}\n\n`;
  for (const client of clients) {
    // Never let one stalled socket block the others.
    try { client.write(frame); } catch { clients.delete(client); }
  }
}

const server = createServer((req, res) => {
  const url = req.url ?? '/';

  // Which match is running. Every page asks this before it builds a world.
  if (url.startsWith('/live/match')) {
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-store',
    });
    res.end(JSON.stringify(match));
    return;
  }

  // A page reporting that the war is over.
  if (url.startsWith('/live/finished')) {
    const asked = Number(new URL(url, 'http://x').searchParams.get('match'));
    finishMatch(Number.isFinite(asked) ? asked : match.matchId);
    res.writeHead(204, { 'Access-Control-Allow-Origin': '*' }).end();
    return;
  }

  if (!url.startsWith('/live/events')) {
    res.writeHead(404).end('not found');
    return;
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    // The page is served from the Vite dev server on another port.
    'Access-Control-Allow-Origin': '*',
  });
  res.write(': connected\n\n');
  // Tell a joining page which match it is watching straight away.
  res.write(`event: match\ndata: ${JSON.stringify(match)}\n\n`);
  clients.add(res);
  req.on('close', () => clients.delete(res));
});

server.listen(PORT, () => {
  console.log(`[live] event stream on http://localhost:${PORT}/live/events`);
  console.log(`[live] match ${match.matchId} — seed ${match.seed}`);
  if (SIMULATE) {
    console.log('[live] SYNTHETIC FEED — these are not real gifts.');
    console.log(`[live] fake senders, ${STORM ? 'with load bursts. ' : ''}use --user <account> for a real room.`);
  }
});

/*
 * Which side a gift supports.
 *
 * Deciding by gift name — roses are red, everything else is blue — makes the two
 * teams' support wildly unequal, because a rose is the cheapest and by far the
 * most common gift on the platform. Splitting on the sender's name instead gives
 * each viewer a stable side for the whole stream, which is also better television:
 * the same people keep backing the same army.
 */
function teamForSender(sender) {
  let hash = 0;
  for (let i = 0; i < sender.length; i++) hash = (hash * 31 + sender.charCodeAt(i)) | 0;
  return Math.abs(hash) % 2;
}

// --- Simulated source -------------------------------------------------------

const SIM_GIFTS = [
  { name: 'Rose', coins: 1, weight: 60 },
  { name: 'GG', coins: 1, weight: 18 },
  { name: 'Doughnut', coins: 30, weight: 12 },
  { name: 'Gamepad', coins: 50, weight: 6 },
  { name: 'Rocket', coins: 500, weight: 3 },
  { name: 'Galaxy', coins: 1000, weight: 1 },
];
/*
 * Obviously fake names.
 *
 * These were realistic usernames, which was a mistake: on screen they were
 * indistinguishable from real viewers sending real gifts, and the only way to
 * know the feed was synthetic was to remember which flag the server was started
 * with. A test fixture must never be mistakable for the thing it stands in for.
 */
const SIM_NAMES = [
  'TEST_VIEWER_1', 'TEST_VIEWER_2', 'TEST_VIEWER_3', 'TEST_VIEWER_4',
  'TEST_VIEWER_5', 'TEST_VIEWER_6', 'TEST_VIEWER_7', 'TEST_VIEWER_8',
];

function pickGift() {
  const total = SIM_GIFTS.reduce((n, g) => n + g.weight, 0);
  let roll = Math.random() * total;
  for (const gift of SIM_GIFTS) {
    roll -= gift.weight;
    if (roll <= 0) return gift;
  }
  return SIM_GIFTS[0];
}

function simulateOne() {
  const gift = pickGift();
  const sender = SIM_NAMES[Math.floor(Math.random() * SIM_NAMES.length)];
  broadcast({
    kind: 'gift',
    team: teamForSender(sender),
    giftName: gift.name,
    coins: gift.coins,
    count: gift.coins <= 1 ? 1 + Math.floor(Math.random() * 9) : 1,
    sender,
    at: Date.now(),
    // Marked on the wire, so the broadcast page can say so on screen. A
    // synthetic event must announce itself all the way to the viewer.
    simulated: true,
  });
}

if (SIMULATE) {
  // Ordinary traffic: a gift every second or so.
  setInterval(simulateOne, 900);
  if (STORM) {
    /*
     * And a burst every twenty seconds — the shape of a real raid or a big
     * combo. Forty rather than the two hundred this started at: two hundred
     * every twenty seconds is not a busy stream, it is a stream nobody could
     * watch, and it made the simulator itself the thing under test.
     */
    setInterval(() => {
      console.log('[live] storm: 40 gifts');
      for (let i = 0; i < 40; i++) simulateOne();
    }, 20000);
  }
}

// --- Live source ------------------------------------------------------------

if (USER && !SIMULATE) {
  let connector;
  try {
    connector = await import('tiktok-live-connector');
  } catch {
    console.error('[live] tiktok-live-connector is not installed.');
    console.error('[live] run: npm i tiktok-live-connector');
    console.error('[live] or start with --simulate to work without TikTok.');
    process.exit(1);
  }

  const { WebcastPushConnection } = connector;
  const room = new WebcastPushConnection(USER);

  room.on('gift', (data) => {
    /*
     * Streak gifts arrive as a running tally and then once more as a total.
     * Acting on the intermediate ticks counts a ten-rose combo as fifty-five
     * roses; `repeatEnd` marks the frame that carries the real figure.
     */
    if (data.giftType === 1 && !data.repeatEnd) return;
    const sender = data.uniqueId ?? 'someone';
    broadcast({
      kind: 'gift',
      team: teamForSender(sender),
      giftName: data.giftName ?? 'Gift',
      coins: data.diamondCount ?? 1,
      count: data.repeatCount ?? 1,
      sender,
      at: Date.now(),
    });
  });

  room.on('streamEnd', () => console.log('[live] stream ended'));
  room.on('disconnected', () => console.log('[live] disconnected'));

  try {
    const state = await room.connect();
    console.log(`[live] connected to @${USER}, room ${state.roomId}`);
  } catch (error) {
    console.error('[live] could not connect:', error?.message ?? error);
    console.error('[live] the account must be live right now.');
    process.exit(1);
  }
}

if (!SIMULATE && !USER) {
  console.log('[live] no source. pass --simulate, or --user <account>.');
}
