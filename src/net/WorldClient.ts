/**
 * The socket to the authoritative world.
 *
 * Every page opens one of these. It carries snapshots in and intent out, and it
 * is the only thing in the client that knows the world is somewhere else.
 *
 * ## Reconnection
 *
 * A broadcast cannot end because a socket blinked. The client retries with a
 * backoff and keeps rendering the last snapshot it received in the meantime, so a
 * server restart looks like a brief freeze rather than a black screen. When the
 * server comes back on a different match — which a restart guarantees — the match
 * id changes and the page reloads onto the new one, exactly as it does when a
 * match ends normally.
 */
import type { ClientMessage, MatchInfo, ServerMessage, WorldSnapshot } from './Snapshot';
import type { ReplayCue } from '../spectate/ReplayTape';

/** Where the world lives. Same host and port as the session and gift endpoints. */
const DEFAULT_PORT = 8080;
/** Retry delays in milliseconds, then the last one repeats. */
const BACKOFF = [400, 800, 1600, 3000, 5000];

export function worldSocketUrl(): string {
  const params = new URLSearchParams(window.location.search);
  const override = params.get('world');
  if (override) return override;
  const base = params.get('session');
  if (base) {
    return `${base.replace(/^http/, 'ws')}/live/world`;
  }
  const scheme = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${scheme}//${window.location.hostname}:${DEFAULT_PORT}/live/world`;
}

/**
 * The operator key from the address bar, when the world was started with one.
 *
 * A query parameter rather than anything cleverer because the thing it protects
 * is a hobby broadcast on a home network: it keeps a stranger who finds the port
 * from restarting the match, and it is not pretending to be more than that.
 */
export function operatorKey(): string {
  return new URLSearchParams(window.location.search).get('key') ?? '';
}

/** `?world=off` runs the page on its own simulation, as it did before. */
export function worldServerEnabled(): boolean {
  const params = new URLSearchParams(window.location.search);
  if (params.get('world') === 'off' || params.get('session') === 'off') return false;
  // An explicit seed is a request to examine one specific battle, which means
  // running it locally rather than watching whatever the server is on.
  return !params.has('seed');
}

export class WorldClient {
  private socket: WebSocket | null = null;
  private attempts = 0;
  private closed = false;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  /** Set by `open`, fired once if the very first dial never lands. */
  private onDialFailure: (() => void) | null = null;

  private readonly snapshotListeners: ((snapshot: WorldSnapshot) => void)[] = [];
  private readonly matchListeners: ((match: MatchInfo) => void)[] = [];
  private readonly connectionListeners: ((connected: boolean) => void)[] = [];
  private readonly replayListeners: ((cue: ReplayCue) => void)[] = [];
  private readonly replayEndListeners: (() => void)[] = [];

  connected = false;
  /** The most recent snapshot, or null before the first one arrives. */
  latest: WorldSnapshot | null = null;
  match: MatchInfo | null = null;

  onSnapshot(fn: (snapshot: WorldSnapshot) => void): void {
    this.snapshotListeners.push(fn);
  }

  onMatch(fn: (match: MatchInfo) => void): void {
    this.matchListeners.push(fn);
    if (this.match) fn(this.match);
  }

  /**
   * The world says to cut to a replay, and later to come back.
   *
   * Both are events rather than state: a page that joins mid-replay has no tape
   * worth cutting from anyway, so there is nothing for it to catch up on.
   */
  onReplay(fn: (cue: ReplayCue) => void): void {
    this.replayListeners.push(fn);
  }

  onReplayEnd(fn: () => void): void {
    this.replayEndListeners.push(fn);
  }

  onConnectionChange(fn: (connected: boolean) => void): void {
    this.connectionListeners.push(fn);
  }

  /**
   * Open the socket and wait for the world to answer.
   *
   * Resolves with the match once it does, or null if it does not answer within
   * the timeout — the caller then falls back to a local simulation rather than
   * showing a page that never starts. A broadcast must not fail to begin because
   * a service is down.
   */
  /**
   * Dial once and report what is there: the match, or null for no world.
   *
   * Two things end the wait, and the refusal is the common one: a host with no
   * world server rejects the connection, `onDialFailure` sees it and the page
   * gets on with running its own match without sitting out the clock. Only an
   * address that swallows the connection without answering — a firewall, a
   * wrong LAN address — actually reaches the timeout.
   *
   * That is why the timeout is no longer 2.5 seconds. It was shorter than the
   * time this machine takes to report a refused local port, so *every* attempt
   * ended on the timer, and a world that was reachable but a shade slow to
   * answer — a server still starting its first match, or a page opened across
   * the house on a LAN address instead of localhost — was abandoned before it
   * ever replied. A page that detaches silently runs its own war and every
   * operator control that talks to the world, gift tests included, quietly
   * stops doing anything, which is a far worse failure than a moment's wait.
   */
  open(timeoutMs = 6000): Promise<MatchInfo | null> {
    return new Promise((resolve) => {
      let settled = false;
      const settle = (value: MatchInfo | null): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      };
      const timer = setTimeout(() => settle(null), timeoutMs);

      this.onMatch(settle);
      // Only the first dial answers the question. After that the socket is the
      // page's own business and retries in the background as it always did.
      this.onDialFailure = () => settle(null);

      this.dial();
    });
  }

  private dial(): void {
    if (this.closed) return;
    let socket: WebSocket;
    try {
      socket = new WebSocket(worldSocketUrl());
    } catch {
      this.scheduleRetry();
      return;
    }
    this.socket = socket;

    socket.onopen = () => {
      this.attempts = 0;
      this.connected = true;
      for (const fn of this.connectionListeners) fn(true);
    };

    socket.onmessage = (event: MessageEvent<string>) => {
      let message: ServerMessage;
      try {
        message = JSON.parse(event.data) as ServerMessage;
      } catch {
        return;
      }
      if (message.type === 'snapshot') {
        this.latest = message;
        this.match = message.match;
        for (const fn of this.snapshotListeners) fn(message);
        for (const fn of this.matchListeners) fn(message.match);
      } else if (message.type === 'match') {
        this.match = message.match;
        for (const fn of this.matchListeners) fn(message.match);
      } else if (message.type === 'replay') {
        for (const fn of this.replayListeners) fn(message.cue);
      } else if (message.type === 'replayEnd') {
        for (const fn of this.replayEndListeners) fn();
      }
    };

    socket.onclose = () => {
      if (this.connected) for (const fn of this.connectionListeners) fn(false);
      this.connected = false;
      this.socket = null;
      const failed = this.onDialFailure;
      this.onDialFailure = null;
      failed?.();
      this.scheduleRetry();
    };

    // `onclose` always follows `onerror`, so the retry lives in one place.
    socket.onerror = () => {};
  }

  private scheduleRetry(): void {
    if (this.closed || this.retryTimer !== null) return;
    const delay = BACKOFF[Math.min(this.attempts, BACKOFF.length - 1)];
    this.attempts++;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.dial();
    }, delay);
  }

  /**
   * Ask the world for something. Dropped silently while disconnected.
   *
   * The operator key travels with every request rather than being presented
   * once: the socket reconnects on its own after a drop, and an authentication
   * that only happened at connect time would silently stop working the first
   * time the network hiccuped.
   */
  send(message: ClientMessage): void {
    if (this.socket?.readyState !== WebSocket.OPEN) return;
    try {
      const key = operatorKey();
      this.socket.send(JSON.stringify(key ? { ...message, key } : message));
    } catch {
      // The close handler will reconnect; a lost intent is not worth a throw.
    }
  }

  close(): void {
    this.closed = true;
    if (this.retryTimer !== null) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.socket?.close();
    this.socket = null;
    this.connected = false;
  }
}
