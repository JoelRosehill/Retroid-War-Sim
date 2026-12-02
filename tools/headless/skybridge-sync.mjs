/**
 * End-to-end wire proof for OPERATION SKYBRIDGE.
 *
 * Starts a real authoritative world on an isolated port, connects two ordinary
 * WebSocket spectators, buys the real 5,500-coin gift, then compares frames
 * emitted by the same broadcast at the three important hand-off points. This
 * catches the failure that local probes cannot: one page inventing its own
 * plans, clock, losses, insertions, or command platform.
 */
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import WebSocket from 'ws';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const port = Number(process.env.SKYBRIDGE_SYNC_PORT ?? 18091);
const url = `ws://127.0.0.1:${port}/live/world`;
const milestones = [
  { at: 12, label: 'bombardment' },
  { at: 28, label: 'insertion' },
  { at: 43, label: 'command' },
];

const child = spawn(process.execPath, [
  resolve(root, 'tools/live/world-server.mjs'), '--port', String(port),
], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });

let serverLog = '';
child.stdout.on('data', (chunk) => { serverLog += String(chunk); });
child.stderr.on('data', (chunk) => { serverLog += String(chunk); });

const waitForServer = new Promise((resolveReady, reject) => {
  const deadline = setTimeout(() => reject(new Error(
    `world did not listen on ${port}\n${serverLog.slice(-3000)}`,
  )), 25_000);
  const poll = setInterval(() => {
    if (!serverLog.includes(`localhost:${port}`)) return;
    clearInterval(poll);
    clearTimeout(deadline);
    resolveReady();
  }, 50);
  child.once('exit', (code) => {
    clearInterval(poll);
    clearTimeout(deadline);
    reject(new Error(`world exited ${code}\n${serverLog.slice(-3000)}`));
  });
});

const frameFacts = (snapshot) => ({
  run: snapshot.skybridge,
  platforms: snapshot.commandPlatforms,
  crashes: snapshot.skybridgeCrashes,
  wrecks: snapshot.skybridgeWrecks,
});

const openSpectator = () => new Promise((resolveSocket, reject) => {
  const socket = new WebSocket(url);
  socket.once('open', () => resolveSocket(socket));
  socket.once('error', reject);
});

const close = (socket) => {
  if (socket && socket.readyState <= WebSocket.OPEN) socket.close();
};

let left;
let right;
try {
  await waitForServer;
  [left, right] = await Promise.all([openSpectator(), openSpectator()]);

  const seen = [new Map(), new Map()];
  const captures = [];
  let compared = 0;

  const complete = new Promise((resolveComplete, reject) => {
    const timeout = setTimeout(() => reject(new Error(
      `timed out at ${captures.length}/${milestones.length} milestones\n`
      + serverLog.slice(-3000),
    )), 58_000);

    const receive = (side, raw) => {
      let snapshot;
      try { snapshot = JSON.parse(String(raw)); } catch { return; }
      const run = snapshot.type === 'snapshot' ? snapshot.skybridge : null;
      if (!run) return;
      const key = `${run.id}:${run.elapsed}`;
      seen[side].set(key, snapshot);
      const mate = seen[1 - side].get(key);
      if (!mate) return;

      const ownFacts = frameFacts(snapshot);
      const mateFacts = frameFacts(mate);
      if (JSON.stringify(ownFacts) !== JSON.stringify(mateFacts)) {
        clearTimeout(timeout);
        reject(new Error(`spectators diverged on ${key}`));
        return;
      }
      compared++;

      const milestone = milestones[captures.length];
      if (!milestone || run.elapsed < milestone.at) return;
      if (milestone.label === 'bombardment' && run.plans.length < 1) return;
      if (milestone.label === 'insertion' && run.podSpots.length !== 40) return;
      if (milestone.label === 'command' && snapshot.commandPlatforms.length < 1) return;
      captures.push({
        label: milestone.label,
        elapsed: Number(run.elapsed.toFixed(3)),
        phase: run.phase,
        plans: run.plans.length,
        bombs: `${run.impacts}/${run.bombsDropped}`,
        losses: run.losses,
        podsPlanned: run.podSpots.length,
        podsResolved: run.pods,
        platform: run.platformState,
        platformRows: snapshot.commandPlatforms.length,
      });
      if (captures.length === milestones.length) {
        clearTimeout(timeout);
        resolveComplete({ captures, compared });
      }
    };

    left.on('message', (raw) => receive(0, raw));
    right.on('message', (raw) => receive(1, raw));
  });

  left.send(JSON.stringify({
    type: 'gift', giftName: 'Wolf', coins: 5500, count: 1,
    team: 0, sender: 'SYNC PROOF', simulated: true,
  }));

  const result = await complete;
  console.log('SKYBRIDGE WIRE SYNC ACCEPTED');
  console.log(`  ${result.compared} frame-identical broadcasts compared`);
  for (const row of result.captures) {
    console.log(`  ${row.label.padEnd(11)} T+${row.elapsed.toFixed(3)}  ${row.phase}`
      + `  plans=${row.plans} bombs=${row.bombs} losses=${row.losses}`
      + ` pods=${row.podsResolved}/${row.podsPlanned}`
      + ` platform=${row.platform}/${row.platformRows}`);
  }
} finally {
  close(left);
  close(right);
  child.kill();
}
