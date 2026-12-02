/**
 * Probe the authoritative world's snapshot stream.
 *
 *   node tools/headless/world.mjs            # shape and cost of the stream
 *   node tools/headless/world.mjs --gift Rose --team 1
 *   node tools/headless/world.mjs --speed 2
 *
 * Answers the two questions a streamed world raises — is everything the pages
 * draw actually on the wire, and what does it cost — without opening a browser.
 * Uses Node's own WebSocket, so it needs nothing installed.
 */
const args = new Map();
for (let i = 2; i < process.argv.length; i++) {
  const arg = process.argv[i];
  if (!arg.startsWith('--')) continue;
  const next = process.argv[i + 1];
  args.set(arg.slice(2), next && !next.startsWith('--') ? next : 'true');
}

const PORT = Number(args.get('port') ?? 8080);
const FRAMES = Number(args.get('frames') ?? 30);

const socket = new WebSocket(`ws://localhost:${PORT}/live/world`);
let frames = 0;
let bytes = 0;
let first = null;
let started = 0;

socket.addEventListener('open', () => {
  started = Date.now();
  if (args.has('gift')) {
    socket.send(JSON.stringify({
      type: 'gift', giftName: args.get('gift'), coins: 1, count: 1,
      team: Number(args.get('team') ?? 0), sender: 'PROBE', simulated: true,
    }));
  }
  if (args.has('speed')) {
    socket.send(JSON.stringify({ type: 'setSpeed', speedIndex: Number(args.get('speed')) }));
  }
});

socket.addEventListener('message', (event) => {
  const text = String(event.data);
  const message = JSON.parse(text);
  if (message.type !== 'snapshot') return;
  frames++;
  bytes += text.length;
  first ??= message;
  if (frames < FRAMES) return;

  const seconds = (Date.now() - started) / 1000;
  const side = first.sides[0];
  console.log(JSON.stringify({
    snapshotsPerSecond: Number((frames / seconds).toFixed(1)),
    kbPerSnapshot: Number((bytes / frames / 1024).toFixed(2)),
    kbPerMinute: Number((bytes / frames * (frames / seconds) * 60 / 1024).toFixed(0)),
    counts: {
      units: first.units.length,
      structures: first.structures.length,
      operations: first.ops.length,
      outposts: first.outposts.length,
      definitions: first.defs.length,
      kills: first.kills.length,
    },
    sampleUnit: first.units[0] ?? null,
    sampleStructure: first.structures[0] ?? null,
    sampleOperation: first.ops[0]
      ? { ...first.ops[0], members: `${first.ops[0].members.length} of ${first.ops[0].size}` }
      : null,
    alpha: {
      ...side,
      research: { ...side.research, completed: side.research.completed.length },
    },
    feed: { ...first.feed, notices: first.feed.notices.slice(-3) },
    match: first.match,
    lastMatch: message.match,
  }, null, 2));
  socket.close();
  process.exit(0);
});

socket.addEventListener('error', () => {
  console.error(`[probe] no world at ws://localhost:${PORT}/live/world`);
  process.exit(1);
});

setTimeout(() => {
  console.error('[probe] timed out waiting for snapshots');
  process.exit(1);
}, 20_000);
