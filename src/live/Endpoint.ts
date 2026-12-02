/**
 * Where the gift feed lives.
 *
 * The middleware runs as its own process on its own port, so the page has to
 * reach across origins to find it. `?feed=` overrides the default, which is what
 * a streaming setup on a second machine needs.
 */
const DEFAULT_PORT = 8080;

export function liveEventsUrl(): string {
  const override = new URLSearchParams(window.location.search).get('feed');
  if (override) return override;
  return `${window.location.protocol}//${window.location.hostname}:${DEFAULT_PORT}/live/events`;
}

/**
 * `?gifts=off` runs the broadcast page with no feed at all.
 *
 * With it off, `/live` is the same match as `/` and `/admin` on the same seed —
 * same map, same commanders, same war — shown as a split screen instead of one
 * view. That makes it possible to check that the broadcast has not diverged from
 * the game, which is otherwise hard to see once reinforcements are arriving.
 */
export function giftsEnabled(): boolean {
  return new URLSearchParams(window.location.search).get('gifts') !== 'off';
}
