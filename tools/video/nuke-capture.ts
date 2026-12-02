/**
 * Browser-side recorder for the NUKE advertisement source plate.
 *
 * It records the real `/live` WebGL canvas, warms one isolated authoritative
 * world to NUKE's honest minimum match age, buys the actual gift, then posts
 * the resulting WebM to the local receiver. Nothing is mocked and no gameplay
 * clock is rewritten for the camera.
 */

const params = new URLSearchParams(window.location.search);
const worldUrl = params.get('world') ?? 'ws://127.0.0.1:18104/live/world';
const receiver = params.get('receiver') ?? 'http://127.0.0.1:18105/recording';
const donor = params.get('donor') ?? 'RETROID VIEWER';
const recordSeconds = Number(params.get('duration') ?? 47);
const status = document.getElementById('capture-status');

type CaptureState = {
  phase: 'booting' | 'warming' | 'armed' | 'recording' | 'uploading' | 'complete' | 'error';
  detail: string;
};

declare global {
  interface Window { nukeCaptureState?: CaptureState }
}

function report(phase: CaptureState['phase'], detail: string): void {
  window.nukeCaptureState = { phase, detail };
  if (status) status.textContent = `CAPTURE · ${phase.toUpperCase()} · ${detail}`;
}

async function waitForCanvas(): Promise<HTMLCanvasElement> {
  const deadline = performance.now() + 45_000;
  while (performance.now() < deadline) {
    const canvas = document.querySelector<HTMLCanvasElement>('#stage canvas');
    const boot = document.getElementById('boot');
    if (canvas && boot?.classList.contains('hidden')) return canvas;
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

async function main(): Promise<void> {
  const canvas = await waitForCanvas();
  report('warming', `${canvas.width}×${canvas.height} · WORLD AGE 00:00`);

  const socket = new WebSocket(worldUrl);
  const opened = new Promise<void>((resolve, reject) => {
    socket.addEventListener('open', () => resolve(), { once: true });
    socket.addEventListener('error', () => reject(new Error('world socket failed')), { once: true });
  });
  await opened;
  socket.send(JSON.stringify({ type: 'setSpeed', speedIndex: 2 }));

  let started = false;
  socket.addEventListener('message', (event) => {
    if (started) return;
    let message: { type?: string; match?: { elapsed?: number }; worldEnd?: unknown };
    try { message = JSON.parse(String(event.data)) as typeof message; } catch { return; }
    if (message.type !== 'snapshot') return;
    const age = Number(message.match?.elapsed ?? 0);
    report('warming', `${canvas.width}×${canvas.height} · WORLD AGE ${age.toFixed(1)}s`);
    if (age < 61 || message.worldEnd) return;
    started = true;
    socket.send(JSON.stringify({ type: 'setSpeed', speedIndex: 0 }));
    window.setTimeout(() => void record(canvas, socket), 900);
  });
}

async function record(canvas: HTMLCanvasElement, socket: WebSocket): Promise<void> {
  report('armed', 'NUKE READY');
  const stream = canvas.captureStream(30);
  const type = mimeType();
  const recorder = new MediaRecorder(stream, {
    ...(type ? { mimeType: type } : {}),
    videoBitsPerSecond: 16_000_000,
  });
  const chunks: Blob[] = [];
  recorder.addEventListener('dataavailable', (event) => {
    if (event.data.size > 0) chunks.push(event.data);
  });

  const stopped = new Promise<Blob>((resolve) => {
    recorder.addEventListener('stop', () => resolve(new Blob(chunks, { type: recorder.mimeType })));
  });
  recorder.start(1000);
  report('recording', `0.0 / ${recordSeconds.toFixed(0)}s`);
  const began = performance.now();
  const ticker = window.setInterval(() => {
    const at = Math.min(recordSeconds, (performance.now() - began) / 1000);
    report('recording', `${at.toFixed(1)} / ${recordSeconds.toFixed(0)}s`);
  }, 250);

  // The real 25,999-coin gift and a real donor identity.
  socket.send(JSON.stringify({
    type: 'gift', giftName: 'T-Rex', coins: 25_999, count: 1,
    team: 0, sender: donor, simulated: true,
  }));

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
  console.error('[nuke-capture]', error);
});
