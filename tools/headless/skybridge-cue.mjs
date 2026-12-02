/** Stop at an exact shared SKYBRIDGE clock for browser composition checks. */
import WebSocket from 'ws';

const args = new Map();
for (let i = 2; i < process.argv.length; i++) {
  const key = process.argv[i];
  if (!key.startsWith('--')) continue;
  const value = process.argv[i + 1];
  args.set(key.slice(2), value && !value.startsWith('--') ? value : 'true');
}

const port = Number(args.get('port') ?? 8080);
const target = Number(args.get('at') ?? 10.1);
const team = Number(args.get('team') ?? 0) === 1 ? 1 : 0;
const followExisting = args.has('existing');
const socket = new WebSocket(`ws://127.0.0.1:${port}/live/world`);
let initialId = 0;
let initialActive = false;
let sent = false;

const timeout = setTimeout(() => {
  console.error(`no SKYBRIDGE reached T+${target.toFixed(2)}`);
  process.exit(1);
}, Math.max(20_000, (target + 8) * 1000));

const sendGift = () => {
  socket.send(JSON.stringify({
    type: 'gift', giftName: team === 0 ? 'Wolf' : 'Desert Wolf',
    coins: 5500, count: 1, team, sender: args.get('donor') ?? 'CAMERA PROOF',
    simulated: true,
  }));
};

socket.on('message', (raw) => {
  let message;
  try { message = JSON.parse(String(raw)); } catch { return; }
  if (message.type !== 'snapshot') return;
  if (!sent) {
    if (followExisting) {
      sent = true;
      if (!message.skybridge || message.skybridge.phase === 'complete') return;
      // Fall through and test this first authoritative frame.
    } else {
      initialId = message.skybridge?.id ?? 0;
      initialActive = Boolean(message.skybridge && message.skybridge.phase !== 'complete');
      sent = true;
      sendGift();
      return;
    }
  }
  if (!message.skybridge) return;
  const run = message.skybridge;
  // If an operation was already running, the purchase is queued. Wait for its
  // successor rather than mistaking the current run's late clock for our cue.
  if (!followExisting && initialActive && run.id === initialId) return;
  // A completed report also remains on the wire until the next purchase starts.
  if (!followExisting && !initialActive && initialId !== 0 && run.id === initialId) return;
  if (run.phase === 'complete') return;
  if (run.elapsed < target) return;
  clearTimeout(timeout);
  console.log(`SKYBRIDGE ${run.id} ${run.phase} T+${run.elapsed.toFixed(3)}`
    + ` · ${run.plans.length} plans · ${run.bombsDropped} bombs`);
  socket.close();
  process.exit(0);
});

socket.on('error', (error) => {
  clearTimeout(timeout);
  console.error(error.message);
  process.exit(1);
});
