/**
 * Canvas capture straight to a video file.
 *
 * `captureStream` pulls frames from the renderer's own backing buffer rather
 * than off the screen, so the output is exactly what was rendered — no black
 * bars baked in, and no dependence on the size the browser window happens to
 * be. That is the whole reason recording lives in the app rather than in an
 * external screen grabber.
 *
 * The buffer is the window's size on a page that fills, so a recording made
 * off one is whatever shape that window was. Open the page with `?format=` to
 * pin it to a capture resolution first — full-HD 9:16 in vertical — when the
 * clip has to come out a known shape. See `ViewProfile.fill`.
 *
 * Nothing here touches the simulation. Recording a match and watching one are
 * the same code path, so a clip cannot drift from what was on screen.
 */

export interface RecorderOptions {
  /** Frames per second requested from the canvas. */
  fps?: number;
  /** Video bitrate. 1080x1920 of high-contrast pixel art wants a lot. */
  bitsPerSecond?: number;
  /** Base name for the downloaded file. */
  fileName?: string;
}

/** Preference order: VP9 is much sharper on flat colour than VP8 at equal rate. */
const CODECS = [
  'video/webm;codecs=vp9',
  'video/webm;codecs=vp8',
  'video/webm',
  'video/mp4',
];

function pickMimeType(): string | null {
  if (typeof MediaRecorder === 'undefined') return null;
  for (const type of CODECS) {
    if (MediaRecorder.isTypeSupported(type)) return type;
  }
  return null;
}

export class Recorder {
  private recorder: MediaRecorder | null = null;
  private stream: MediaStream | null = null;
  private chunks: Blob[] = [];
  private startedAt = 0;
  private mimeType = '';
  private lastError: string | null = null;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly options: RecorderOptions = {},
  ) {}

  get active(): boolean {
    return this.recorder !== null && this.recorder.state === 'recording';
  }

  /** Seconds recorded so far, for the HUD counter. */
  get elapsed(): number {
    return this.active ? (performance.now() - this.startedAt) / 1000 : 0;
  }

  get error(): string | null {
    return this.lastError;
  }

  /** True when this browser can record at all. */
  static get supported(): boolean {
    return pickMimeType() !== null && typeof HTMLCanvasElement.prototype.captureStream === 'function';
  }

  /** @returns false when recording could not be started; see `error`. */
  start(): boolean {
    if (this.active) return true;
    this.lastError = null;

    const mimeType = pickMimeType();
    if (!mimeType) {
      this.lastError = 'this browser cannot record webm';
      return false;
    }

    try {
      const fps = this.options.fps ?? 60;
      this.stream = this.canvas.captureStream(fps);
      this.mimeType = mimeType;
      this.chunks = [];

      this.recorder = new MediaRecorder(this.stream, {
        mimeType,
        videoBitsPerSecond: this.options.bitsPerSecond ?? 16_000_000,
      });
      this.recorder.ondataavailable = (event) => {
        if (event.data.size > 0) this.chunks.push(event.data);
      };
      // A timeslice means a crash still leaves usable footage in `chunks`
      // rather than one buffer that is only finalised on stop.
      this.recorder.start(1000);
      this.startedAt = performance.now();
      return true;
    } catch (error) {
      this.lastError = (error as Error).message;
      this.teardown();
      return false;
    }
  }

  /** Stop and hand the file to the browser. Resolves once the download starts. */
  async stop(): Promise<Blob | null> {
    const recorder = this.recorder;
    if (!recorder || recorder.state === 'inactive') { this.teardown(); return null; }

    const seconds = this.elapsed;
    const finished = new Promise<void>((resolve) => {
      recorder.onstop = () => resolve();
    });
    recorder.stop();
    await finished;

    const blob = this.chunks.length > 0
      ? new Blob(this.chunks, { type: this.mimeType })
      : null;
    this.teardown();

    if (blob) this.download(blob, seconds);
    return blob;
  }

  toggle(): boolean {
    if (this.active) { void this.stop(); return false; }
    return this.start();
  }

  private download(blob: Blob, seconds: number): void {
    const extension = this.mimeType.startsWith('video/mp4') ? 'mp4' : 'webm';
    const base = this.options.fileName ?? 'retroid';
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);

    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${base}-${stamp}-${Math.round(seconds)}s.${extension}`;
    link.click();
    // Revoking immediately can cancel the download in some browsers.
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  }

  private teardown(): void {
    this.stream?.getTracks().forEach((track) => track.stop());
    this.stream = null;
    this.recorder = null;
    this.chunks = [];
  }
}
