/** Record a developed match plus a deterministic sequence of showcase gifts. */

const params = new URLSearchParams(window.location.search);
const worldUrl = params.get('world') ?? 'ws://127.0.0.1:18114/live/world';
const receiver = params.get('receiver') ?? 'http://127.0.0.1:18115/recording';
const recordSeconds = Number(params.get('duration') ?? 75);
const warmSeconds = Number(params.get('warm') ?? 210);
const status = document.getElementById('capture-status');

type CaptureState = {
  phase: 'booting' | 'warming' | 'armed' | 'recording' | 'uploading' | 'complete' | 'error';
  detail: string;
};

declare global {
  interface Window { gameCaptureState?: CaptureState }
}

function report(phase: CaptureState['phase'], detail: string): void {
  window.gameCaptureState = { phase, detail };
  if (status) status.textContent = `CAPTURE · ${phase.toUpperCase()} · ${detail}`;
}

async function waitForCanvas(): Promise<HTMLCanvasElement> {
  const deadline = performance.now() + 90_000;
  while (performance.now() < deadline) {
    const canvas = document.querySelector<HTMLCanvasElement>('#stage canvas');
    const boot = document.getElementById('boot');
    if (canvas && (!boot || boot.classList.contains('hidden'))) return canvas;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('the game canvas did not finish booting');
}

function mimeType(): string {
  for (const type of ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm']) {
    if (MediaRecorder.isTypeSupported(type)) return type;
  }
  return '';
}

function gift(socket: WebSocket, at: number, giftName: string, coins: number, sender: string): void {
  window.setTimeout(() => {
    socket.send(JSON.stringify({
      type: 'gift', giftName, coins, count: 1, sender, simulated: true,
    }));
  }, at * 1000);
}

async function main(): Promise<void> {
  const canvas = await waitForCanvas();
  report('warming', `${canvas.width}×${canvas.height} · WORLD AGE 00:00`);
  const socket = new WebSocket(worldUrl);
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener('open', () => resolve(), { once: true });
    socket.addEventListener('error', () => reject(new Error('world socket failed')), { once: true });
  });
  socket.send(JSON.stringify({ type: 'setSpeed', speedIndex: 2 }));

  let started = false;
  socket.addEventListener('message', (event) => {
    if (started) return;
    let message: { type?: string; match?: { elapsed?: number }; worldEnd?: unknown };
    try { message = JSON.parse(String(event.data)) as typeof message; } catch { return; }
    if (message.type !== 'snapshot') return;
    const age = Number(message.match?.elapsed ?? 0);
    report('warming', `${canvas.width}×${canvas.height} · WORLD AGE ${age.toFixed(1)}s`);
    if (age < warmSeconds || message.worldEnd) return;
    started = true;
    socket.send(JSON.stringify({ type: 'setSpeed', speedIndex: 0 }));
    window.setTimeout(() => void record(canvas, socket), 1000);
  });
}

async function record(canvas: HTMLCanvasElement, socket: WebSocket): Promise<void> {
  report('armed', 'SHOWCASE READY');
  const stream = canvas.captureStream(30);
  const type = mimeType();
  const recorder = new MediaRecorder(stream, {
    ...(type ? { mimeType: type } : {}), videoBitsPerSecond: 16_000_000,
  });
  const chunks: Blob[] = [];
  recorder.addEventListener('dataavailable', (event) => {
    if (event.data.size > 0) chunks.push(event.data);
  });
  const stopped = new Promise<Blob>((resolve) => {
    recorder.addEventListener('stop', () => resolve(new Blob(chunks, { type: recorder.mimeType })));
  });
  recorder.start(1000);
  const began = performance.now();
  const ticker = window.setInterval(() => {
    const at = Math.min(recordSeconds, (performance.now() - began) / 1000);
    report('recording', `${at.toFixed(1)} / ${recordSeconds.toFixed(0)}s`);
  }, 250);

  // The opening twelve seconds are untouched automatic-camera warfare.
  // Then increasingly expensive gifts give the editor real escalation beats.
  gift(socket, 12.0, 'Sports Car', 7_000, 'PIXEL KING');
  gift(socket, 13.5, 'Black Swan', 7_000, 'VOID QUEEN');
  gift(socket, 25.0, 'Sunset Speedway', 10_000, 'NEON ACE');
  gift(socket, 27.0, 'Interstellar', 10_000, 'NIGHTBYTE');
  gift(socket, 49.0, 'Wolf', 5_500, 'SKY WOLF');
  gift(socket, 51.0, 'Desert Wolf', 5_500, 'DUST WOLF');

  window.setTimeout(() => recorder.stop(), recordSeconds * 1000);
  const blob = await stopped;
  window.clearInterval(ticker);
  stream.getTracks().forEach((track) => track.stop());
  report('uploading', `${(blob.size / 1_048_576).toFixed(1)} MB`);
  const response = await fetch(receiver, {
    method: 'POST', headers: { 'Content-Type': recorder.mimeType }, body: blob,
  });
  if (!response.ok) throw new Error(`receiver returned ${response.status}`);
  const result = await response.json() as { bytes: number; path: string };
  report('complete', `${(result.bytes / 1_048_576).toFixed(1)} MB · ${result.path}`);
  socket.close();
}

void main().catch((error: unknown) => {
  const detail = error instanceof Error ? error.message : String(error);
  report('error', detail);
  console.error('[game-capture]', error);
});
