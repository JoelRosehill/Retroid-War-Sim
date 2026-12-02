/**
 * Capture two real, opposing capital-ship gifts fighting on the `/live` feed.
 *
 * The staging is deterministic so one recording contains the full story. It
 * changes only when the ships meet and when the losing hull receives its final
 * blows; targeting, weapons, shield failure, death, crash and derelict creation
 * all continue through the production simulation paths.
 */

const params = new URLSearchParams(window.location.search);
const receiver = params.get('receiver') ?? 'http://127.0.0.1:18126/recording';
const recordSeconds = Number(params.get('duration') ?? 40);
const warmSeconds = Number(params.get('warm') ?? 105);
const status = document.getElementById('capture-status');

type TeamId = 0 | 1;

interface CapitalOpsHandle {
  state: string;
  stateFor: number;
  stationX: number;
  stationY: number;
  priority: CapitalHandle | null;
  beamTimer: number;
  missileTimer: number;
  bayTimer: number;
  pdTimer: number;
}

interface CapitalHandle {
  id: number;
  team: TeamId;
  alive: boolean;
  gx: number;
  gy: number;
  z: number;
  hp: number;
  shield: number;
  donor: string;
  def: { altitude: number };
  ops: CapitalOpsHandle;
  takeDamage(amount: number, type: number, world: WorldHandle, source: CapitalHandle): number;
}

interface WorldHandle {
  map: { size: number };
  elapsed: number;
  derelicts: readonly unknown[];
  capitalShips(): CapitalHandle[];
}

interface DebugHandle {
  world: WorldHandle;
  step(seconds: number): Promise<number>;
  capital(donor?: string, team?: TeamId): string;
  capitalState(): unknown;
  suppressReplays(seconds?: number): string;
}

type CapturePhase = 'booting' | 'warming' | 'armed' | 'recording' | 'uploading'
  | 'complete' | 'error';

declare global {
  interface Window {
    __retroid?: DebugHandle;
    starshipCaptureState?: { phase: CapturePhase; detail: string };
  }
}

function report(phase: CapturePhase, detail: string): void {
  window.starshipCaptureState = { phase, detail };
  if (status) status.textContent = `CAPTURE · ${phase.toUpperCase()} · ${detail}`;
}

async function ready(): Promise<{ canvas: HTMLCanvasElement; debug: DebugHandle }> {
  const deadline = performance.now() + 90_000;
  while (performance.now() < deadline) {
    const canvas = document.querySelector<HTMLCanvasElement>('#stage canvas');
    const debug = window.__retroid;
    const boot = document.getElementById('boot');
    if (canvas && debug && (!boot || boot.classList.contains('hidden'))) return { canvas, debug };
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('the local /live canvas did not finish booting');
}

function mimeType(): string {
  for (const type of ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm']) {
    if (MediaRecorder.isTypeSupported(type)) return type;
  }
  return '';
}

function pair(debug: DebugHandle): [CapitalHandle, CapitalHandle] | null {
  const alpha = debug.world.capitalShips().find((ship) => ship.team === 0 && ship.alive);
  const bravo = debug.world.capitalShips().find((ship) => ship.team === 1 && ship.alive);
  return alpha && bravo ? [alpha, bravo] : null;
}

/** Put the two ships within point-defence range and hand them to HUNT. */
function stageDuel(debug: DebugHandle): string {
  const ships = pair(debug);
  if (!ships) return 'waiting for both ships';
  const [alpha, bravo] = ships;
  const mid = debug.world.map.size / 2;
  const positions: readonly [number, number][] = [[mid - 6, mid - 1.5], [mid + 6, mid + 1.5]];
  for (let i = 0; i < ships.length; i++) {
    const ship = ships[i];
    ship.gx = positions[i][0];
    ship.gy = positions[i][1];
    ship.z = ship.def.altitude;
    ship.ops.stationX = ship.gx;
    ship.ops.stationY = ship.gy;
    ship.ops.state = 'hunt';
    ship.ops.stateFor = 0;
    ship.ops.priority = ships[1 - i];
    // The production timers still own each action. These values merely ensure
    // the first wing and volley land inside this finite camera test.
    ship.ops.beamTimer = 2.2 + i * 0.7;
    ship.ops.missileTimer = 0.7 + i * 0.45;
    ship.ops.bayTimer = 0.18 + i * 0.3;
    ship.ops.pdTimer = 0;
  }
  return `${alpha.donor} v ${bravo.donor} · priority targets acquired`;
}

/** Use the real damage pipeline to make shield failure a readable edit beat. */
function crackShield(debug: DebugHandle): string {
  const ships = pair(debug);
  if (!ships) return 'duel already resolved';
  const [alpha, bravo] = ships;
  const amount = Math.max(0, bravo.shield - 160);
  if (amount > 0) bravo.takeDamage(amount, 4 /* DamageType.Energy */, debug.world, alpha);
  return `${bravo.donor} shield critical · ${Math.round(bravo.shield)} left`;
}

/** The breaking shot, separately timed so SHIELDS DOWN appears before the kill. */
function breakShield(debug: DebugHandle): string {
  const ships = pair(debug);
  if (!ships) return 'duel already resolved';
  const [alpha, bravo] = ships;
  bravo.takeDamage(Math.max(420, bravo.shield + 240), 4, debug.world, alpha);
  return `${bravo.donor} shields down`;
}

/** Kill through normal damage; Mothership.onDestroyed owns everything after it. */
function finishDuel(debug: DebugHandle): string {
  const ships = pair(debug);
  if (!ships) return 'duel already resolved';
  const [alpha, bravo] = ships;
  bravo.takeDamage(Math.max(25_000, bravo.hp * 3), 4, debug.world, alpha);
  return `${bravo.donor} capital ship down`;
}

async function record(canvas: HTMLCanvasElement, debug: DebugHandle): Promise<void> {
  const stream = canvas.captureStream(30);
  const type = mimeType();
  const recorder = new MediaRecorder(stream, {
    ...(type ? { mimeType: type } : {}), videoBitsPerSecond: 18_000_000,
  });
  const chunks: Blob[] = [];
  recorder.addEventListener('dataavailable', (event) => {
    if (event.data.size > 0) chunks.push(event.data);
  });
  const stopped = new Promise<Blob>((resolve) => {
    recorder.addEventListener('stop', () => resolve(new Blob(chunks, { type: recorder.mimeType })));
  });

  recorder.start(500);
  const began = performance.now();
  const timers: number[] = [];
  const at = (seconds: number, action: () => string): void => {
    timers.push(window.setTimeout(() => report(
      'recording', `${((performance.now() - began) / 1000).toFixed(1)}s · ${action()}`,
    ), seconds * 1000));
  };

  report('recording', '0.0s · opposing gifts incoming');
  at(0.6, () => debug.capital('NEON ACE', 0));
  // Give each purchase its own clean translation shot before the cameras join
  // them. Spawning both one second apart made the second reveal overwrite the
  // first before the first hull had cleared its spatial tear.
  at(3.5, () => debug.capital('VOID QUEEN', 1));
  at(12.8, () => stageDuel(debug));
  at(26.5, () => crackShield(debug));
  at(28.5, () => breakShield(debug));
  at(32.5, () => finishDuel(debug));
  timers.push(window.setTimeout(() => recorder.stop(), recordSeconds * 1000));

  const blob = await stopped;
  for (const timer of timers) window.clearTimeout(timer);
  stream.getTracks().forEach((track) => track.stop());
  report('uploading', `${(blob.size / 1_048_576).toFixed(1)} MB`);
  const response = await fetch(receiver, {
    method: 'POST', headers: { 'Content-Type': recorder.mimeType }, body: blob,
  });
  if (!response.ok) throw new Error(`receiver returned ${response.status}`);
  const result = await response.json() as { bytes: number; path: string };
  const wrecks = debug.world.derelicts.length;
  report('complete', `${(result.bytes / 1_048_576).toFixed(1)} MB · ${wrecks} derelict · ${result.path}`);
}

async function main(): Promise<void> {
  const { canvas, debug } = await ready();
  report('warming', `${canvas.width}×${canvas.height} · ${warmSeconds}s of real war`);
  await debug.step(warmSeconds);
  report('armed', `${debug.suppressReplays(recordSeconds + 5)} · world age ${debug.world.elapsed.toFixed(1)}s`);
  await new Promise((resolve) => setTimeout(resolve, 700));
  await record(canvas, debug);
}

void main().catch((error: unknown) => {
  const detail = error instanceof Error ? error.message : String(error);
  report('error', detail);
  console.error('[starship-capture]', error);
});

export {};
