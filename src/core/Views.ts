/**
 * Presentation profiles.
 *
 * One simulation, several ways of showing it. Every page runs the same world,
 * the same commanders and the same director — they differ only in how much of
 * the machinery is drawn on top and how much of it the viewer can touch.
 *
 * The profile is chosen by the HTML entry point rather than by a query string,
 * so a page is what it is: the broadcast page cannot be talked into showing the
 * console, and a link shared from it stays clean.
 */

export interface ViewProfile {
  /** Identifies the page in diagnostics and on the debug handle. */
  readonly id: string;

  /**
   * The Pixi HUD: team panels, clock, kill feed, minimap, hotspot bar,
   * commentary lower-third and the victory banner. All of it lives in one
   * container, so this is a single switch.
   */
  readonly chrome: boolean;

  /**
   * DOM operator surfaces: the settings button, the speed switch, the console,
   * Map Studio and Commentary Studio. Drawn outside the canvas, so they never
   * reach a recording — but they are still someone standing in the room.
   */
  readonly controls: boolean;

  /**
   * Mouse spectating and the operator keyboard map. With this off the director
   * keeps the camera for the whole match: there is no way to take manual
   * control, so there is no way to leave the automatic shot.
   */
  readonly input: boolean;

  /**
   * Take part from a TikTok live stream: the gift feed, the split screen and the
   * viewer overlay. Off everywhere else, so a page that is not the broadcast
   * never opens a socket or pays for a second render pass.
   */
  readonly live?: boolean;

  /**
   * Render at the window's own size instead of a fixed capture resolution.
   *
   * A page takes the shape of whatever it is opened in: a monitor, a phone, a
   * projector, half a screen. Black bars down the sides of a display are just
   * wasted display, and the aspect ratio a viewer happens to have is not a
   * thing the simulation needs an opinion about. The HUD is anchored to the
   * edges and centred on the middle rather than laid out against a fixed
   * frame, so the operator station fills as happily as the clean feed does.
   *
   * A fixed frame is for *recording*, where the output has to be one shape
   * whatever it was framed on. That is `/live`, which is always 9:16 because
   * the split screen only makes sense in portrait, and any page opened with an
   * explicit `?format=` — see `GameOptions.formatPinned`.
   */
  readonly fill?: boolean;
}

/**
 * The clean feed. Simulation and automatic camera, nothing else — this is what
 * a capture card or an unattended screen should be pointed at.
 *
 * Fills its window, so an unattended screen is all picture. Add `?format=` to
 * pin it to a capture resolution instead.
 */
export const BROADCAST_VIEW: ViewProfile = {
  id: 'broadcast',
  chrome: false,
  controls: false,
  input: false,
  fill: true,
};

/**
 * A plain window onto the war.
 *
 * The clean feed's twin. Point a spare monitor, a phone or a projector at it
 * and the picture is that shape, edge to edge. Nothing is drawn over it and
 * nothing can take the camera.
 */
export const VIEW_VIEW: ViewProfile = {
  id: 'view',
  chrome: false,
  controls: false,
  input: false,
  fill: true,
};

/**
 * The operator station: every panel, every control, every hotkey.
 *
 * Fills its window like the display pages. It is a station someone sits at
 * rather than a frame anything is captured from, and letterboxing a working
 * surface only makes the map smaller. `?format=` still pins it for the times
 * it is used to frame a shot.
 */
export const ADMIN_VIEW: ViewProfile = {
  id: 'admin',
  chrome: true,
  controls: true,
  input: true,
  fill: true,
};

/**
 * The TikTok stream. Its own overlay instead of the operator HUD, because the
 * audience needs to know how to join in and nothing else.
 */
export const LIVE_VIEW: ViewProfile = {
  id: 'live',
  chrome: false,
  controls: false,
  input: false,
  live: true,
};
