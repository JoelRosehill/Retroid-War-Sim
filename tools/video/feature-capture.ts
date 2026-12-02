/** Capture the actual tactical-smoke retreat from a local authoritative match. */

const params = new URLSearchParams(window.location.search);
const receiver = params.get('receiver') ?? 'http://127.0.0.1:18125/recording';
const recordSeconds = Number(params.get('duration') ?? 12);
const warmSeconds = Number(params.get('warm') ?? 120);
const status = document.getElementById('capture-status');

interface DebugWorld {
  unitsOf(team: 0 | 1): readonly { def: { kind: number }; alive: boolean }[];
}

interface DebugHandle {
  world: DebugWorld;
  step(seconds: number): Promise<number>;
  smokeScenario(team?: 0 | 1): string;
  smokeRetreat(team?: 0 | 1): string;
}

declare global {
  interface Window {
    __retroid?: DebugHandle;
    featureCaptureState?: { phase: string; detail: string };
  }
}

function report(phase: string, detail: string): void {
  window.featureCaptureState = { phase, detail };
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
  throw new Error('the local game did not finish booting');
}

function mimeType(): string {
  for (const type of ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm']) {
    if (MediaRecorder.isTypeSupported(type)) return type;
  }
  return '';
}

async function record(canvas: HTMLCanvasElement, debug: DebugHandle): Promise<void> {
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

  recorder.start(500);
  report('recording', 'ordinary battle');
  window.setTimeout(() => {
    report('recording', debug.smokeRetreat(0));
  }, 1500);
  window.setTimeout(() => recorder.stop(), recordSeconds * 1000);

  const blob = await stopped;
  stream.getTracks().forEach((track) => track.stop());
  report('uploading', `${(blob.size / 1_048_576).toFixed(1)} MB`);
  const response = await fetch(receiver, {
    method: 'POST', headers: { 'Content-Type': recorder.mimeType }, body: blob,
  });
  if (!response.ok) throw new Error(`receiver returned ${response.status}`);
  const result = await response.json() as { bytes: number; path: string };
  report('complete', `${(result.bytes / 1_048_576).toFixed(1)} MB · ${result.path}`);
}

async function main(): Promise<void> {
  const { canvas, debug } = await ready();
  report('warming', `${canvas.width}×${canvas.height} · ${warmSeconds}s of real simulation`);
  await debug.step(warmSeconds);
  report('armed', debug.smokeScenario(0));
  await new Promise((resolve) => setTimeout(resolve, 750));
  await record(canvas, debug);
}

void main().catch((error: unknown) => {
  const detail = error instanceof Error ? error.message : String(error);
  report('error', detail);
  console.error('[feature-capture]', error);
});

export {};
