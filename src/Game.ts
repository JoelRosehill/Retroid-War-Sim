/**
 * Application bootstrap and the main loop.
 *
 * The simulation runs on a fixed 30 Hz timestep with an accumulator, decoupled
 * from rendering: a dropped frame slows the picture, never the physics, so a
 * recording made on a busy machine still plays back at the right speed.
 */
import { Application, Assets, Container, TextureStyle, type Texture } from 'pixi.js';
import { MAX_CATCHUP_TICKS, SIM_DT, SPEED_MODES, TEAMS, type TeamId } from './core/Config';
import { SpriteLibrary, type ProgressFn } from './render/SpriteLibrary';
import { TerrainRenderer } from './render/TerrainRenderer';
import { resolveMapPlan } from './map/PlanSource';
import { MapStudio } from './ui/MapStudio';
import { generateMap } from './map/MapGenerator';
import { seedBases, seedOutposts } from './systems/Bootstrap';
import { World } from './systems/World';
import { AIController } from './ai/AIController';
import { PROFILES } from './ai/Profiles';
import { HUD } from './ui/HUD';
import { defOf } from './data/registry';
import { EntityKind, isBuilding, isDefense } from './data/types';
import { SpectatorInput } from './spectate/SpectatorInput';
import { ReplayPlayer } from './spectate/ReplayPlayer';
import { Recorder } from './spectate/Recorder';
import type { ReplayCue } from './spectate/ReplayTape';
import type { SpectatorMode } from './spectate/SpectatorDirector';
import type { CameraSnapshot } from './iso/CinematicCamera';
import { CommentaryDirector } from './spectate/CommentaryDirector';
import { CommentaryStudio } from './ui/CommentaryStudio';
import { ControlPanel, type GiftTestResult } from './ui/ControlPanel';
import { ScreenControls } from './ui/ScreenControls';
import { StrategyOverlay } from './ui/StrategyOverlay';
import { StrikeMarkers } from './ui/StrikeMarkers';
import { WorldEndView } from './ui/WorldEndView';
import { WorldEndOverlay } from './ui/WorldEndOverlay';
import { ApocalypseSprites } from './render/ApocalypseSprites';
import {
  FLASH_AT, MINIMUM_MATCH_AGE, PULLOUT_AT, SURVEY_AT, WorldEndDirector,
  type WorldEndRun,
} from './systems/WorldEnd';
import { GiftMarkers } from './ui/GiftMarkers';
import { CasualtyMarkers } from './ui/CasualtyMarkers';
import { SightLines } from './ui/SightLines';
import { Frenzy } from './ui/Frenzy';
import { Bulwark } from './ui/Bulwark';
import { Lockout } from './ui/Lockout';
import { BlackoutView } from './ui/BlackoutView';
import { BlackoutOverlay } from './ui/BlackoutOverlay';
import { Glitch } from './ui/Glitch';
import { Overdrive } from './ui/Overdrive';
import { PULSE_RADIUS, type BlackoutRun } from './systems/Blackout';
import { Overclock } from './ui/Overclock';
import { IronWallAudio } from './ui/IronWallAudio';
import { HordeAudio } from './ui/HordeAudio';
import { MusterAudio } from './ui/MusterAudio';
import { MusterRelease } from './live/MusterRelease';
import { SetPieceDirector } from './systems/SetPiece';
import { OrbitalStrikeDirector, type StrikeRun } from './systems/OrbitalStrike';
import { Eclipse } from './ui/Eclipse';
import { Reticle } from './ui/Reticle';
import { OverclockAudio } from './ui/OverclockAudio';
import { GoldenTankAudio } from './ui/GoldenTankAudio';
import { NamedHeroMarkers } from './ui/NamedHeroMarkers';
import { ADMIN_VIEW, type ViewProfile } from './core/Views';
import { LiveFeed, StreamedFeed, type FeedView } from './live/LiveFeed';
import { LiveOverlay } from './live/LiveOverlay';
import { LiveReinforcements } from './live/LiveReinforcements';
import { HordeRelease } from './live/HordeRelease';
/** How high a craft leaves its bay, in elevation units. */
const BAY_DROP_ALTITUDE = 46;
import { SplitScreen } from './live/SplitScreen';
import { ReplayCurtain } from './live/ReplayCurtain';
import { giftsEnabled, liveEventsUrl } from './live/Endpoint';
import { GIFTS } from './live/Gifts';
import { reportVictory, watchSession } from './live/Session';
import type { Advisor } from './ai/Advisor';
import type { WorldClient } from './net/WorldClient';
import { WorldReplica } from './net/Replica';
import type { CommanderView } from './net/CommanderView';
import type { MatchInfo } from './net/Snapshot';
import { CapitalView } from './ui/CapitalView';
import { CapitalCallout } from './ui/CapitalCallout';
import { SkybridgeView } from './ui/SkybridgeView';
import { SkybridgeOverlay } from './ui/SkybridgeOverlay';
import { SkybridgeAudio } from './ui/SkybridgeAudio';
import { HeroKind } from './systems/Heroes';
import { MoveClass } from './pathfinding/NavGrid';
import {
  SKYBRIDGE_CINEMATIC_SECONDS, SkybridgeDirector, bomberAt,
  type SkybridgeRun,
} from './systems/Skybridge';

export interface GameOptions {
  seed: number;
  /** Natural-language brief handed to the map generator. */
  prompt: string;
  /** Presentation aspect: landscape for YouTube, vertical for shorts. */
  format: 'landscape' | 'vertical' | 'square';
  /**
   * `format` was named explicitly, so honour it even on a page that fills.
   *
   * Without this a display page has no way back to a fixed capture frame, and
   * `?format=vertical` on `/` — the documented way to record a short off the
   * clean feed — would silently do nothing. See `ViewProfile.fill`.
   */
  formatPinned?: boolean;
  /** Battlefield edge in tiles. */
  mapSize: number;
  /** How much of the machinery this page draws, and what it lets you touch. */
  view?: ViewProfile;
  mount: HTMLElement;
  onProgress: ProgressFn;
  /** Explicit opt-in seam for an async external strategist. */
  advisorFactory?: (team: TeamId) => Advisor;
  /**
   * Epoch milliseconds the shared match began, when there is one.
   *
   * A page joining a match already in progress simulates forward to this point
   * before it starts drawing, which is what makes a second view show the same
   * battle rather than a fresh one on the same map.
   */
  joinedAt?: number;
  /** The shared match's id, reported back when the war is settled. */
  matchId?: number;
  /**
   * An open socket to the authoritative world.
   *
   * With one, this page simulates nothing: it builds the terrain from the shared
   * seed and renders the entity state the server sends, and every control on it
   * becomes a request rather than a local change. Without one it runs its own
   * match exactly as it always did, which is what `?seed=` and an unreachable
   * server both fall back to.
   */
  client?: WorldClient;
}

export interface BenchmarkResult {
  winner: TeamId | null;
  elapsed: number;
  closest: [number, number];
  lastCombatKillAt: number;
  maxQuiet: number;
  units: [number, number];
  structures: [number, number];
  hqHealth: [number, number];
  agents: ReturnType<AIController['snapshot']>[];
}

/**
 * Backing-buffer sizes. `fitCanvas` only scales the CSS box, so these are the
 * true capture resolutions the recorder produces.
 *
 * Vertical is full-HD 9:16 — 1080x1920 — because that is what Reels, Shorts and
 * TikTok encode against. The old 720x1280 was upscaled by every one of them,
 * which is the fastest way to make crisp pixel art look like mush.
 */
/** The authored pointer, shared by the stylesheet and Pixi's event system. */
const CURSOR_URL = '/ui/ui_cursor_default.png';
/** Seconds a settled match holds on screen before the next seed loads. */
/**
 * Share of the broadcast's upper half taken by the gift title and carousel.
 *
 * See `LiveOverlay.resize`: the band is sized to its own wrapped text, so this
 * is a deliberate over-estimate rather than a mirror of that layout — the cost
 * of being a little conservative is a few pixels of picture; the cost of being
 * a little optimistic is an emergency broadcast card behind a gift icon.
 */
/**
 * How much of the map the survey ends up looking at, in tiles.
 *
 * Sixteen renders at about zoom 1.05 on the broadcast's halves against the 1.5
 * they normally run at — recognisably the same kind of shot, wide enough that
 * the wasteland reads as a landscape rather than a tile inspector, and close
 * enough that a nuclear shadow is a silhouette and a walker is a figure.
 */
const SURVEY_SPAN_TILES = 16;

/**
 * How long both halves hold on an arriving capital ship, and how much they show.
 *
 * Short. The ship is permanent, so the arrival only has to *announce* it — and
 * a broadcast that stops showing the war for a whole gift is a broadcast that
 * has stopped being about the war. Twenty tiles frames the hull with enough
 * ground under it to see whose half it is standing over.
 */
const CAPITAL_REVEAL_MS = 5000;
const CAPITAL_REVEAL_TILES = 20;

const LIVE_GIFT_BAND = 0.3;
/** Share of the upper half kept clear above the seam. */
const LIVE_SEAM_CLEAR = 0.06;

const NEXT_MATCH_SECONDS = 10;
/**
 * Seconds a *terminated* match holds before the next world loads.
 *
 * The world-server constant of the same name is the one that matters on a
 * shared world; this is the standalone page's copy. Long, and deliberately so:
 * somebody paid 25,999 coins to end the world and what they actually bought is
 * the reaction to it. Ten seconds is not enough for chat to say anything —
 * the comments land while the next map is already generating.
 */
const AFTER_NO_RESULT_SECONDS = 45;
/**
 * Longest a page will simulate forward to join a match in progress.
 *
 * Catch-up costs roughly a second of computation per twelve seconds of match, so
 * three minutes is about fifteen seconds of waiting — the most that is reasonable
 * before a page should just join late and fall back into step at the next match.
 */
const MAX_CATCHUP_SECONDS = 180;

/**
 * War between replays, in seconds of the audience's time.
 *
 * Counted from the end of the last playback, not from the cue that caused it.
 * Timed from the cue — as it used to be — the fourteen seconds of playback came
 * out of the gap rather than sitting in front of it, so a busy fight could show
 * a second replay sixteen seconds after the first one finished.
 *
 * Wall-clock rather than simulation seconds, and deliberately: replays are paced
 * for a viewer, and the playback they gate already runs on real time. Measured
 * in simulation seconds this gap would shrink with the speed multiplier at
 * exactly the moment there is more happening to cue one — ten times the events
 * per second and a tenth of the wait between replays.
 */
const REPLAY_COOLDOWN_SECONDS = 30;

/**
 * How long cues compete before the best one is played.
 *
 * Long enough for the events around one collapse to all arrive and be ranked
 * against each other, short enough that the replay still follows the moment.
 */
const REPLAY_SELECTION_SECONDS = 2;

const FORMATS: Record<GameOptions['format'], { w: number; h: number }> = {
  landscape: { w: 1920, h: 1080 },
  vertical: { w: 1080, h: 1920 },
  square: { w: 1080, h: 1080 },
};

interface ReplayRestoreState {
  running: boolean;
  simSpeed: number;
  mode: SpectatorMode;
  camera: CameraSnapshot;
}

export class Game {
  private app!: Application;
  private world!: World;
  private hud!: HUD;
  private agents: AIController[] = [];
  /**
   * What the panels read. The local generals when this page owns the match, and
   * a streamed stand-in when it is watching one — the interface cannot tell.
   */
  private commanders: readonly CommanderView[] = [];
  private client?: WorldClient;
  /** The element the picture fills, on a view that fills its container. */
  private stage?: HTMLElement;
  private stageObserver?: ResizeObserver;
  private replica?: WorldReplica;
  private streamedFeed?: StreamedFeed;
  /**
   * The seed this page built its terrain from.
   *
   * Compared against the world's, not the match id: a restarted server numbers
   * its first match `1` again, so a page that had been watching match 1 saw the
   * id it already had and stayed put — rendering a completely different battle
   * on top of the old map, with infantry walking over water. The seed is what
   * the terrain was actually made from, so it is the thing that has to match.
   */
  private bootSeed = 0;
  /** The format this page is actually running, so a no-op change is not a reload. */
  private bootFormat: GameOptions['format'] = 'landscape';
  /** Whether this page sizes itself to its window. Resolved in `start`. */
  private fills = false;
  private readonly worldRoot = new Container();
  /** Defaults to the operator station: an embedder that asks for nothing gets everything. */
  private view: ViewProfile = ADMIN_VIEW;

  private accumulator = 0;
  private running = false;
  private simSpeed = 1;
  private speedIndex = 0;
  /*
   * Operator surfaces. Absent rather than hidden on a view that does not want
   * them: a console that is merely invisible still holds listeners, still polls
   * the world every frame, and is still one stray keystroke from opening.
   */
  private studio?: MapStudio;
  private commentaryStudio?: CommentaryStudio;
  private console_?: ControlPanel;
  private screenControls?: ScreenControls;
  private spectatorInput?: SpectatorInput;
  private strategyOverlay!: StrategyOverlay;
  private strikeMarkers!: StrikeMarkers;
  private giftMarkers!: GiftMarkers;
  private casualtyMarkers!: CasualtyMarkers;
  private sightLines!: SightLines;
  private frenzy!: Frenzy;
  private bulwark!: Bulwark;
  private lockout!: Lockout;
  /** The tier's permanent damage, drawn on every machine it ruined. See `Glitch`. */
  private glitch!: Glitch;
  /** The heat, the judder and the count. See `Overdrive`. */
  private overdrive!: Overdrive;
  /** The firing computer's marks on the ground. See `BlackoutView`. */
  private blackoutView!: BlackoutView;
  /** And its blue screen over the whole frame. See `BlackoutOverlay`. */
  private blackoutScreen?: BlackoutOverlay;
  private overclock!: Overclock;
  private ironWallAudio?: IronWallAudio;
  private hordeAudio?: HordeAudio;
  private musterAudio?: MusterAudio;
  private overclockAudio?: OverclockAudio;
  private goldenTankAudio?: GoldenTankAudio;
  private namedHeroMarkers!: NamedHeroMarkers;
  /** Live-broadcast machinery. Absent on every view that is not the stream. */
  private liveFeed?: LiveFeed;
  /**
   * Kept only so the debug handle can land a gift by hand. See `gift` there.
   */
  private reinforcements?: LiveReinforcements;
  /** The marching-tide scheduler. Only exists on a page running its own war. */
  private hordeRelease?: HordeRelease;
  private musterRelease?: MusterRelease;
  private setPiece?: SetPieceDirector;
  private orbital?: OrbitalStrikeDirector;
  /** The three-wave 5,500-coin operation, only where this page owns the war. */
  private skybridge?: SkybridgeDirector;
  /**
   * The end of the world. Only on a page holding its own war.
   *
   * A replicating page has no director — the sequence is the server's, arrives
   * as one float in the snapshot, and this page rebuilds every frame of it from
   * that. Same arrangement as the crossing and the orbital countdown, and for a
   * much sharper version of the same reason: this one runs for thirty seconds
   * and ends the match.
   */
  private worldEnd?: WorldEndDirector;
  /** The apocalypse in world space. Every page, because every page sees it. */
  private worldEndView!: WorldEndView;
  private capitalView!: CapitalView;
  private capitalCallout?: CapitalCallout;
  /** Formation/bombs/landings in world space, reconstructed from the shared clock. */
  private skybridgeView!: SkybridgeView;
  /** Weather below the HUD and truthful readout above it. */
  private skybridgeOverlay!: SkybridgeOverlay;
  private skybridgeAudio!: SkybridgeAudio;
  /** The card, the flash and the ash. Built lazily with the textures. */
  private worldEndOverlay?: WorldEndOverlay;
  /** The run whose shadows and debris roster have been captured, or 0. */
  private flashCapturedFor = 0;
  /**
   * Hold the camera still during the survey instead of drifting it.
   *
   * Read once. A slow circular drift over a wasteland is the gentlest movement
   * in the game and still movement, and the reduced-motion setting asks for a
   * static frame rather than for a slower one.
   */
  private readonly gentleCamera = typeof window !== 'undefined' && (() => {
    /*
     * The system preference remains the default. The explicit query is useful
     * to an operator validating both broadcast paths on one machine (and to a
     * capture rig whose browser inherits an unwanted desktop preference).
     */
    const asked = new URLSearchParams(window.location.search).get('motion');
    if (asked === 'full') return false;
    if (asked === 'reduce') return true;
    return typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  })();
  private eclipseView?: Eclipse;
  private reticle?: Reticle;
  private splitScreen?: SplitScreen;
  private liveOverlay?: LiveOverlay;
  /**
   * Drives the two halves off the frame for the length of a replay, and back.
   *
   * Built unconditionally and only consulted where the split exists — it is a
   * clock with four states, so there is nothing to be saved by making it
   * optional and a lot of `?.` to be spent.
   */
  private readonly curtain = new ReplayCurtain();
  private commentary!: CommentaryDirector;
  private replayPlayer!: ReplayPlayer;
  private recorder!: Recorder;
  private replayRestore: ReplayRestoreState | null = null;
  private pendingReplay: { cue: ReplayCue; dueAt: number } | null = null;
  /** `performance.now()` before which no replay may start. See the constant. */
  private replayCooldownUntil = 0;
  private benchmarking = false;
  private rollingTickMs = 0;
  /** Set while Map Studio is open, so closing it doesn't resume a paused match. */
  private pausedByStudio = false;
  /** Set while the tab is hidden, so nothing runs behind a closed window. */
  private pausedByVisibility = false;
  /**
   * Load a fresh seed by itself once a match is settled.
   *
   * On by default: an unattended broadcast that stops at the victory banner is a
   * broadcast that stops. Switched off from the settings panel when someone wants
   * to sit on a finished match and look at it.
   */
  private autoNext = true;
  /** Seconds left on the countdown after a victory, or null while a match runs. */
  private nextMatchIn: number | null = null;
  /** The shared match this page is showing, when there is a session. */
  private matchId: number | null = null;
  /** Closes the session stream. Held so a torn-down page stops listening. */
  private stopWatchingSession: (() => void) | null = null;
  private reportedVictory = false;

  async start(opts: GameOptions): Promise<void> {
    this.view = opts.view ?? ADMIN_VIEW;

    // Nearest-neighbour everywhere: this is a pixel-art project, and bilinear
    // filtering would turn every sprite to mush the moment the camera zooms.
    TextureStyle.defaultOptions.scaleMode = 'nearest';

    /*
     * The broadcast is always 9:16.
     *
     * The split screen only makes sense in portrait — two halves of a landscape
     * frame are two letterboxes — and the page it feeds is a phone. A `?format=`
     * on the live view is a mistake rather than a preference, so it is ignored
     * instead of honoured.
     */
    /*
     * A display page takes the window's shape; everything else — and any page
     * asked for a format by name — takes a fixed capture resolution.
     *
     * Resolved once here rather than re-read per call site, because it is a
     * property of how this page was opened, not of the profile alone.
     * See `ViewProfile.fill`.
     */
    this.fills = this.view.fill === true && !opts.formatPinned;
    const size = this.fills ? this.viewportSize()
      : this.view.live ? FORMATS.vertical : FORMATS[opts.format];

    this.app = new Application();
    await this.app.init({
      width: size.w,
      height: size.h,
      background: 0x07090c,
      antialias: false,
      roundPixels: true,
      preference: 'webgl',
      autoDensity: false,
      resolution: 1,
    });

    /*
     * Pixi manages the cursor itself, so the stylesheet is not enough.
     *
     * Interactive display objects carry a `cursor` — the minimap asks for a
     * crosshair, hotspot rows for a pointer — and the event system applies it
     * by writing straight onto the canvas element when the pointer moves over
     * one. Every such object therefore replaced the authored cursor with a
     * system one. Pointing all of Pixi's cursor modes at the same image means
     * a display object can still ask for whatever it likes and the operator
     * still sees one pointer.
     */
    const POINTER = `url('${CURSOR_URL}') 4 4, default`;
    const styles = this.app.renderer.events.cursorStyles as Record<string, string>;
    for (const mode of Object.keys(styles)) styles[mode] = POINTER;
    for (const mode of ['default', 'pointer', 'crosshair', 'move', 'text', 'grab']) {
      styles[mode] = POINTER;
    }

    opts.mount.appendChild(this.app.canvas);
    if (this.fills) {
      this.stage = opts.mount;
      /*
       * Watch the element, not just the window.
       *
       * `resize` on `window` is the obvious signal and it is not a reliable one:
       * it does not fire when the surrounding layout changes without the window
       * doing so, and there are perfectly ordinary ways to end up resized with
       * no event at all — a viewport override in a remote-controlled browser is
       * one, and it left the canvas rendering at the size the page happened to
       * open at. A `ResizeObserver` on the stage answers the question actually
       * being asked, which is how big the box is now.
       */
      this.stageObserver = new ResizeObserver(() => this.fillWindow());
      this.stageObserver.observe(opts.mount);
      window.addEventListener('resize', () => this.fillWindow());
    } else {
      this.fitCanvas(size.w, size.h);
      window.addEventListener('resize', () => this.fitCanvas(size.w, size.h));
    }

    opts.onProgress(0, 1, 'baking sprites');
    const sprites = await SpriteLibrary.bake(opts.seed, opts.onProgress);

    opts.onProgress(1, 1, 'generating terrain');
    // The server's map, when there is a server: it has no stored plan, so a
    // browser holding one would build different ground under the same war.
    const response = resolveMapPlan(opts.seed, !!opts.client);
    const map = generateMap({
      size: opts.mapSize,
      seed: opts.seed,
      plan: response.plan,
      source: response.source,
    });

    const terrain = new TerrainRenderer(map, sprites);
    // Yields as it goes: a theatre map's overview is several seconds of baking.
    await terrain.bakeAsync(this.app.renderer, (done, total) => {
      opts.onProgress(done, total, 'baking terrain');
    });

    this.world = new World(map, sprites, terrain, opts.seed);
    this.worldRoot.addChild(this.world.root);
    this.app.stage.addChild(this.worldRoot);

    this.client = opts.client;
    this.bootSeed = opts.seed;
    this.bootFormat = opts.format;
    if (this.client) {
      /*
       * Watching, not playing.
       *
       * No commanders are constructed at all — not paused ones, not idle ones.
       * A general on this page would be a second opinion about a war it has no
       * authority over, and the only thing two opinions can produce is two
       * different pictures of the same battle, which is the entire failure this
       * replaces. The panels read streamed state instead.
       */
      this.replica = new WorldReplica(this.world);
      this.commanders = this.replica.commanders;
      this.client.onSnapshot((snapshot) => this.replica?.apply(snapshot));
      this.client.onMatch((match) => this.applyServerMatch(match));
    } else {
      /*
       * Which side gets which doctrine is decided by the seed, not by team id.
       *
       * ALPHA's profile is aggressive and BRAVO's is a turtle, so hard-wiring
       * them meant blue attacked and red defended in every match ever played.
       * The doctrines are meant to be two ways to fight, not two permanent roles.
       */
      const doctrineFlip = ((opts.seed >>> 3) & 1) === 1;
      const profiles = doctrineFlip ? [PROFILES[1], PROFILES[0]] : [PROFILES[0], PROFILES[1]];
      this.agents = [
        new AIController(this.world, 0, profiles[0], opts.seed + 11, opts.advisorFactory?.(0)),
        new AIController(this.world, 1, profiles[1], opts.seed + 29, opts.advisorFactory?.(1)),
      ];
      this.commanders = this.agents;
      this.world.director.attachTeamFocusProvider((team) =>
        this.agents[team]?.spectatorFocus() ?? null,
      );
    }

    // Drawn under the units, inside the world transform, so the markings sit on
    // the ground and travel with the camera.
    this.strategyOverlay = new StrategyOverlay(this.world, this.commanders);
    this.world.root.addChildAt(this.strategyOverlay.container, 1);

    // Aim marks for silo munitions, above the ground but under the units so a
    // reticle never hides the thing it is pointing at.
    const [missileMark, orbitalMark] = await Promise.all([
      Assets.load<Texture>('/ui/ui_target_missile.png'),
      Assets.load<Texture>('/ui/ui_target_orbital.png'),
    ]);
    this.strikeMarkers = new StrikeMarkers(this.world,
      { missile: missileMark, orbital: orbitalMark });

    // Badges over units the audience paid for. Under the entities, so a mark
    // never hides the soldier it is pointing at.
    this.giftMarkers = new GiftMarkers(this.world);
    this.world.root.addChildAt(this.giftMarkers.container, 3);
    /*
     * Below the units and above the ground, alongside the gift markers.
     *
     * A casualty's ring lies on the terrain and his own sprite stands over it,
     * which is the right order: the man is the subject and the clock is under
     * him. See `CasualtyMarkers`.
     */
    this.casualtyMarkers = new CasualtyMarkers(this.world);
    this.world.root.addChildAt(this.casualtyMarkers.container, 4);
    // Lifetime ownership for commander gifts. Above entities; unlike the
    // temporary gift ring, this text stays until the named unit is gone.
    this.namedHeroMarkers = new NamedHeroMarkers(this.world);
    this.world.root.addChild(this.namedHeroMarkers.container);
    this.sightLines = new SightLines(this.world);
    this.world.root.addChildAt(this.sightLines.container, 4);
    // Under the units and under the sightlines: the aura is ground the army is
    // standing on, not something drawn over it.
    // Under the units: the countdown ring is on the ground they are standing on.
    this.lockout = new Lockout(this.world);
    this.world.root.addChildAt(this.lockout.container, 3);
    /*
     * Above the lockout, because the two can be on the same machine.
     *
     * The first moment of a barrage is both: everything it fries is also
     * switched off for the ordinary lockout, so a hull briefly wears a draining
     * countdown ring *and* a tear. The permanent fault is the one that has to
     * stay readable, so it goes on top.
     */
    this.glitch = new Glitch(this.world);
    this.world.root.addChildAt(this.glitch.container, 4);
    this.blackoutView = new BlackoutView(this.world);
    this.world.root.addChildAt(this.blackoutView.container, 5);
    this.frenzy = new Frenzy(this.world);
    this.world.root.addChildAt(this.frenzy.container, 3);
    // Circuit buses, live queue progress and producer affordances sit on the
    // terrain beneath the army. They are one shared Graphics batch even when
    // both TikTok halves render the world through separate cameras.
    this.overclock = new Overclock(this.world);
    this.world.root.addChildAt(this.overclock.container, 3);
    /*
     * The physical half of the tier, over the instrument half.
     *
     * `Overclock` is the circuit panel and `Overdrive` is the building shaking
     * itself apart under it; the panel reads better with the heat behind it,
     * and the stamps have to be on top of both. See `Overdrive`.
     */
    this.overdrive = new Overdrive(this.world);
    this.world.root.addChildAt(this.overdrive.container, 4);
    // Over the units rather than under them: a shell is around a soldier, and
    // one drawn beneath his boots would be a second ground pool.
    if (this.view.live) {
      this.ironWallAudio = new IronWallAudio();
      this.overclockAudio = new OverclockAudio();
      this.goldenTankAudio = new GoldenTankAudio();
      this.hordeAudio = new HordeAudio();
      this.musterAudio = new MusterAudio();
    }
    this.bulwark = new Bulwark(
      this.world,
      (team) => this.ironWallAudio?.play(team),
    );
    this.world.root.addChild(this.bulwark.container);
    this.world.root.addChildAt(this.strikeMarkers.container, 2);

    /*
     * The live broadcast: viewer gifts become reinforcements.
     *
     * Built before the HUD so the overlay can sit above it, and only on a view
     * that asked for it — every other page skips the socket and the second
     * render pass entirely.
     */
    if (this.view.live) {
      /*
       * Gifts land in the world, and there is only one world.
       *
       * A replicating page opens no gift socket of its own: the server holds the
       * feed, applies the queue and spawns the reinforcements, and this page is
       * told what arrived. That is what makes a gift sent from the operator's
       * test panel show up here — and what stops a page that happens to be open
       * from spawning a second copy of every rose.
       */
      let feed: FeedView;
      if (this.client) {
        this.streamedFeed = new StreamedFeed();
        feed = this.streamedFeed;
      } else {
        const reinforcements = new LiveReinforcements(this.world);
        this.reinforcements = reinforcements;
        /*
         * The march scheduler sits between the feed and the drop zone.
         *
         * It places bodies through exactly the same `deploy` every other gift
         * uses — it only decides which beat each one lands on, and holds the
         * count that goes on the banner.
         */
        const horde = new HordeRelease(
          this.world,
          (team, slot, donor) => reinforcements.deployMarcher(team, slot, donor),
          (team, _rank, landed) => this.hordeBeat(team, landed),
          (team, _donor, merged) => { if (!merged) this.hordeOpened(team); },
        );
        this.hordeRelease = horde;
        /*
         * The muster sits beside the march, not inside it.
         *
         * Both schedule a cohort of bodies, but they are opposite events: the
         * march is a cheerful tide arriving at the base on a drum, and this is
         * twelve men standing up one at a time on ground where this side's own
         * dead fell. Sharing a scheduler would have meant sharing a cadence,
         * a merge rule and a banner, and all three differ.
         */
        const muster = new MusterRelease(
          this.world,
          (team, from) => reinforcements.muster(team, from),
          (team, gx, gy) => this.musterRose(team, gx, gy),
          (team, donor, lost) => this.musterOpened(team, donor, lost),
        );
        this.musterRelease = muster;
        /*
         * The mothership crossing. A prop, and structurally unable to be
         * anything else — see `SetPieceDirector`.
         *
         * Its bays hand three ordinary heavy bombers to the ordinary deploy
         * path, high up so they fall into flight; after that the set piece has
         * nothing to do with them.
         */
        const crossing = new SetPieceDirector(
          (team) => reinforcements.deployFromSky(team, 'heavyBomber', BAY_DROP_ALTITUDE),
          (team) => this.mothershipOpened(team),
        );
        this.setPiece = crossing;
        /*
         * The orbital strike gets its own director, not the generic strike path.
         *
         * Everything else in the `strike` family launches and forgets. This one
         * locks a point, draws it, counts down five seconds where the whole
         * broadcast is looking at a circle, and then reports what it actually
         * killed — which is the product, and none of it is possible if the shot
         * simply goes off. See `OrbitalStrikeDirector`.
         */
        const orbital = new OrbitalStrikeDirector(
          (team) => this.world.aimStrike(team),
          (team, gx, gy) => reinforcements.strikeAt(team, 'orbitalStrike', gx, gy),
          (munitionId) => this.world.resolveStrike(munitionId),
          (result) => this.strikeLanded(result),
          (team) => {
            const at = this.world.aimStrike(team);
            if (at) this.world.strikeIncoming(team, at.gx, at.gy, 'orbital');
          },
        );
        this.orbital = orbital;
        this.worldEnd = this.makeWorldEndDirector();
        this.skybridge = new SkybridgeDirector(this.world);
        this.liveFeed = new LiveFeed(
          (team, unitId, sender, hero) => reinforcements.deploy(team, unitId, hero, null, sender),
          (team, unitId, sender) => (unitId === 'orbitalStrike'
            ? orbital.request(team, sender) || true
            : reinforcements.strike(team, unitId, sender)),
          (team, coins) => this.world.economy.refund(team, coins),
          (team, buff, sender, repeatCount) =>
            this.world.buffs.grant(team, buff, sender, repeatCount),
          (team, count, sender) => horde.request(team, count, sender),
          (team, count, sender) => muster.request(team, count, sender),
          (team, sender) => crossing.request(team, sender),
          (team, sender) => this.worldEnd?.request(sender, team, this.world.elapsed)
            ?? 'carried',
          (team, sender) => this.capitalArrived(team, sender),
          (team, sender) => this.skybridge?.request(team, sender),
          (team, sender) => this.world.spawnSaucer(team, sender) !== null,
          (team, sender) => this.world.blackout.request(team, sender, this.world),
        );
        // Nothing resolves onto a map that is being annihilated. See `LiveFeed`.
        this.liveFeed.locked = () => this.worldEnd?.active === true;
        if (giftsEnabled()) this.liveFeed.connect(liveEventsUrl());
        feed = this.liveFeed;
      }
      this.splitScreen = new SplitScreen(this.world, this.app.renderer);
      this.app.stage.addChild(this.splitScreen.container);
      this.liveOverlay = new LiveOverlay(feed, this.world, this.app.renderer);
      this.liveOverlay.resize(size.w, size.h);
      /*
       * Above the overlay, because it is meant to be in front of everything.
       *
       * The firing display is the only screen-space thing in the game that is
       * allowed to cover the readouts: for its ten seconds the broadcast is a
       * targeting screen, and a gift ticker showing through it would say the
       * opposite.
       */
      this.blackoutScreen = new BlackoutOverlay();
      this.blackoutScreen.resize(size.w, size.h);
      this.app.stage.addChild(this.blackoutScreen.container);
    }

    /*
     * The sky belongs to every page, not just the broadcast.
     *
     * Built here rather than inside the broadcast branch, where an earlier
     * version put it: the eclipse then existed only on `/live` and the ordinary
     * view rendered a crossing that was running correctly and completely
     * invisibly — measured as a full-depth eclipse on the wire with nothing on
     * the sky layer to draw it.
     *
     * Named for the view rather than the value, so a search for code reading
     * the eclipse *level* finds only the renderer that should.
     */
    this.eclipseView = new Eclipse(this.world);
    this.world.skyLayer.addChild(this.eclipseView.container);
    // The strike footprint, in the same world-space layer and for the same
    // reason — the broadcast renders the world twice and both halves must show
    // the circle over the same tiles.
    this.reticle = new Reticle(this.world);
    this.world.skyLayer.addChild(this.reticle.container);

    /*
     * The apocalypse belongs to every page too, and for the same reason.
     *
     * Both layers go into the world's own containers rather than onto the
     * stage: the broadcast renders the world twice into two bands, and a
     * mushroom cloud drawn in screen space would stand over different tiles in
     * each half. The ground layer sits under the entities so the shadows are
     * beneath the men casting them for the half second both exist; the sky
     * layer sits over everything, because so does the cloud.
     */
    this.worldEndView = new WorldEndView();
    this.world.shadowLayer.addChild(this.worldEndView.groundLayer);
    this.world.skyLayer.addChild(this.worldEndView.skyLayer);

    /*
     * Everything a capital ship fires, in world space.
     *
     * Same argument as the apocalypse above: it draws into the world's own
     * layers rather than onto the stage, because the broadcast renders the world
     * twice into two bands and a lance drawn in screen space would stand over
     * different tiles in each half. It costs nothing in a match with no ship in
     * it — it bakes no textures and adds no children until one arrives.
     */
    this.capitalView = new CapitalView(this.world);
    this.skybridgeView = new SkybridgeView(this.world, this.client !== undefined);
    this.skybridgeOverlay = new SkybridgeOverlay(this.world.seed);
    this.skybridgeAudio = new SkybridgeAudio();
    // Smoke belongs over the picture but under every piece of readable chrome.
    this.app.stage.addChild(this.skybridgeOverlay.weather);

    this.commentary = new CommentaryDirector(this.world, opts.seed);
    this.hud = new HUD(this.world, this.commanders, this.commentary);
    this.app.stage.addChild(this.hud.container);
    // Above the HUD and above the split, so nothing can draw over the gift guide.
    if (this.liveOverlay) this.app.stage.addChild(this.liveOverlay.container);
    this.app.stage.addChild(this.skybridgeOverlay.interface);
    this.skybridgeOverlay.resize(size.w, size.h);
    this.applySkybridgeSafeArea();
    /*
     * The ship's callouts, over everything.
     *
     * Above the HUD and above the broadcast overlay, because `SHIELDS DOWN` is
     * called to *both* teams and must not end up behind a gift banner. Reads
     * `world.capitalCalls`, so it works identically on a page running the war
     * and a page watching one. See `CapitalCallout`.
     */
    this.capitalCallout = new CapitalCallout(this.world);
    this.app.stage.addChild(this.capitalCallout.container);
    this.capitalCallout.resize(size.w, size.h);
    // On the broadcast the middle of the frame is the seam between the two
    // halves; a fifth of the way down keeps the plate inside ALPHA's picture.
    if (this.liveOverlay) this.capitalCallout.setBand(0.2);

    this.hud.resize(size.w, size.h);
    // Every panel the HUD draws hangs off one container, so a clean feed is a
    // single switch rather than a list of things to remember to hide.
    this.hud.setChromeVisible(this.view.chrome);

    this.recorder = new Recorder(this.app.canvas, {
      fps: 60,
      // Pixel art is nearly all hard edges and flat colour; starving it of
      // bitrate produces exactly the mosquito noise the art style avoids.
      bitsPerSecond: opts.format === 'vertical' ? 18_000_000 : 16_000_000,
      fileName: `retroid-${opts.format}-${opts.seed}`,
    });

    this.replayPlayer = new ReplayPlayer(this.world);
    this.world.root.addChild(this.replayPlayer.worldLayer);
    this.app.stage.addChild(this.replayPlayer.overlay);
    this.replayPlayer.resize(size.w, size.h);
    /*
     * Who decides a replay: the world, or this page.
     *
     * With an authoritative world the decision is the world's and arrives as an
     * event, so every page cuts to the same moment and comes back together.
     * Each page used to rank cues off its own tape against its own cooldown,
     * which is why `/live` could be showing a replay while `/admin` and `/view`
     * carried on watching the war — three pages disagreeing about one battle.
     *
     * A page with no world still runs the whole thing itself; there is nobody
     * else to agree with.
     */
    if (this.client) {
      this.client.onReplay((cue) => this.startReplay(cue));
      this.client.onReplayEnd(() => { if (this.replayPlayer.active) this.finishReplay(); });
    } else {
      this.world.replay.subscribe((cue) => this.queueReplay(cue));
    }

    this.world.camera.resize(size.w, size.h);
    /*
     * A replicating page seeds nothing.
     *
     * Bases and capture points arrive in the first snapshot with the ids the
     * server gave them. Laying down a local set as well would put two
     * headquarters on the same tile — one real and one a guess — and the guess
     * would never die, because nothing on this page is allowed to kill it.
     */
    if (!this.client) {
      seedBases(this.world);
      seedOutposts(this.world);
    }
    this.world.analyseTerrain();

    // Open on a wide establishing shot of the whole battlefield.
    this.world.camera.snapTo(map.size / 2, map.size / 2, 0.6);

    if (this.view.controls) {
      // Map Studio drives the copy-prompt / paste-json workflow.
      this.studio = new MapStudio(opts.prompt, opts.mapSize);
      this.studio.onVisibilityChange = (open) => {
        if (open) {
          this.pausedByStudio = this.running;
          this.running = false;
        } else if (this.pausedByStudio && !this.commentaryStudio?.isOpen) {
          this.pausedByStudio = false;
          this.running = true;
        }
      };
      this.commentaryStudio = new CommentaryStudio(this.commentary);
      this.commentaryStudio.onVisibilityChange = (open) => {
        if (open) {
          this.pausedByStudio = this.running;
          this.running = false;
        } else if (this.pausedByStudio && !this.studio?.isOpen) {
          this.pausedByStudio = false;
          this.running = true;
        }
      };

      this.console_ = new ControlPanel(this.world, this.commanders, {
        seed: opts.seed,
        format: opts.format,
        advisor: opts.advisorFactory ? 'deepseek' : 'local',
        mapSize: opts.mapSize,
      });
      this.console_.onVisibilityChange = (open) => {
        if (open) {
          this.pausedByStudio = this.running;
          this.running = false;
        } else if (this.pausedByStudio && !this.studio?.isOpen && !this.commentaryStudio?.isOpen) {
          this.pausedByStudio = false;
          this.running = true;
        }
      };
      this.console_.onToggleRecord = () => {
        this.recorder.toggle();
        return this.recorder.active;
      };
      this.console_.onOpenStudio = () => this.studio?.show();
      this.console_.onAutoNextChange = (enabled) => {
        this.autoNext = enabled;
        this.client?.send({ type: 'setAutoNext', autoNext: enabled });
      };
      this.console_.onTestGift = (giftName, team) => this.sendTestGift(giftName, team);
      this.console_.onApplySettings = (next) => {
        const params = new URLSearchParams(window.location.search);

        /*
         * Restarting a shared world restarts it for everyone.
         *
         * This used to write the new seed into the query string and reload — and
         * `?seed=` is how a page says "run this one battle by yourself", so the
         * restart button quietly detached the operator station from the world the
         * broadcast was showing. Pressing restart on `/admin` left `/live` running
         * the old match, with no indication that the two had come apart, which is
         * the exact opposite of what the button is for.
         *
         * So with a world attached the seed is a *request*: the server starts the
         * next match on it and announces it, and every page — this one included —
         * reloads onto it through the usual seed guard.
         */
        if (this.client) {
          this.client.send({ type: 'nextMatch', seed: next.seed, mapSize: next.mapSize });
          // Shake off a pinned seed so this page follows the world again. Format
          // is the one genuinely per-page setting, so it stays in the URL.
          // Compared against what this page is running, not against the query
          // string: with no `?format=` in the URL the two never matched, so every
          // restart reloaded twice — once here and once when the new match landed.
          const pinned = params.has('seed') || params.has('size') || params.has('advisor');
          if (pinned || next.format !== this.bootFormat) {
            params.delete('seed');
            params.delete('size');
            params.delete('advisor');
            Game.carryFormat(params, next.format);
            window.location.search = params.toString();
          }
          return;
        }

        // No world: this page owns the match, so a different seed or format needs
        // a fresh world and a re-baked canvas. Reload rather than swap in place.
        params.set('seed', String(next.seed));
        Game.carryFormat(params, next.format);
        params.set('advisor', next.advisor);
        params.set('size', String(next.mapSize));
        window.location.search = params.toString();
      };

      // Operator chrome. Lives in the DOM, so none of it reaches the recording.
      this.screenControls = new ScreenControls();
      this.screenControls.onOpenMenu = () => this.console_?.toggle();
      this.screenControls.onResumeAuto = () => this.world.director.setAuto();
      this.screenControls.onSelectSpeed = (index) => this.setSpeedMode(index);
      this.client?.onConnectionChange(() => this.refreshWorldState());
      this.refreshWorldState();
    }
    // Only a page that owns the match sets its own speed. A replicating page
    // takes whatever the world is running at, which arrives with every snapshot.
    if (!this.client) this.setSpeedMode(0);

    if (this.view.input) {
      this.spectatorInput = new SpectatorInput({
        canvas: this.app.canvas,
        worldRoot: this.world.root,
        world: this.world,
        director: this.world.director,
        isBlocked: () => !!this.studio?.isOpen || !!this.commentaryStudio?.isOpen
          || !!this.console_?.isOpen || this.replayPlayer.active || this.textInputFocused(),
      });
      this.hud.setMinimapJumpHandler((gx, gy) => {
        this.spectatorInput?.suppressNextClick();
        this.world.director.manualCut(gx, gy, this.world);
      });
      this.hud.setHotspotSelectHandler((engagementId) => {
        this.spectatorInput?.suppressNextClick();
        this.world.director.lock(engagementId);
      });
      this.bindControls();
    } else {
      // Nothing can take the camera, so state the shot explicitly: the director
      // holds it from the first frame to the last.
      this.world.director.setAuto();
    }

    /*
     * Catch up to the match already in progress.
     *
     * The simulation is deterministic, so running the same seed forward by the
     * elapsed wall-clock time lands on exactly the state every other page is
     * showing — which is what makes opening a second view show the same battle
     * rather than a fresh one on the same map.
     *
     * Capped, because catch-up is real work: roughly a second of computation per
     * twelve seconds of match. Past the cap the page joins the war late rather
     * than making someone wait minutes for a page to open, and the next match —
     * which every view starts together — puts it back in step.
     */
    if (opts.joinedAt !== undefined && !this.client) {
      this.matchId = opts.matchId ?? null;
      const behind = Math.min(
        MAX_CATCHUP_SECONDS, Math.max(0, (Date.now() - opts.joinedAt) / 1000),
      );
      const ticks = Math.round(behind / SIM_DT);
      if (ticks > 0) {
        opts.onProgress(0, 1, `joining match — ${Math.round(behind)}s to catch up`);
        for (let done = 0; done < ticks; done++) {
          this.world.update(SIM_DT);
          this.liveFeed?.update(SIM_DT);
          this.hordeRelease?.update(SIM_DT);
          this.musterRelease?.update(SIM_DT);
          for (const agent of this.agents) agent.update(SIM_DT);
          // Yield occasionally so the boot screen can paint its progress.
          if (done % 900 === 899) {
            opts.onProgress(done / ticks, 1,
              `joining match — ${Math.round((ticks - done) * SIM_DT)}s to go`);
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
          }
        }
      }
    }

    /*
     * When the server starts the next match, every page loads it together.
     *
     * This is what keeps the views on the same war indefinitely: whoever notices
     * the victory first tells the server, the server waits out the countdown, and
     * all the pages turn over at once.
     */
    if (!this.client) {
      this.stopWatchingSession = watchSession((next) => {
        if (this.matchId !== null && next.matchId === this.matchId) return;
        const params = new URLSearchParams(window.location.search);
        params.delete('seed');
        window.location.search = params.toString();
      });
    }

    // Now that the world, camera and interface exist, size them to the window.
    if (this.fills) this.fillWindow();

    this.bindVisibility();
    this.exposeDebugHandle();
    this.running = true;
    this.app.ticker.add((ticker) => this.frame(ticker.deltaMS / 1000));

    opts.onProgress(1, 1, 'ready');
  }


  private frame(dtSeconds: number): void {
    // Clamp the delta so a tab restored from the background doesn't fast-forward.
    const frameDt = Math.min(0.25, dtSeconds);

    /*
     * Keep a filling view the size of the thing it fills.
     *
     * Two comparisons a frame, and they make every other resize signal optional.
     * `resize` on `window` does not fire for a layout change that leaves the
     * window alone, and a `ResizeObserver` is delivered through the rendering
     * pipeline — which does not run at all while the page is hidden, so a tab
     * resized in the background comes back still drawing at its old size. Asking
     * the question on the frame that is about to draw cannot miss any of that.
     */
    if (this.fills) {
      const { w, h } = this.viewportSize();
      if (w !== this.app.renderer.width || h !== this.app.renderer.height) {
        this.fillWindow();
      }
    }

    /*
     * The apocalypse runs on wall-clock seconds, outside the simulation gate.
     *
     * Not on simulation time, and not inside the fixed step. Three reasons, and
     * all three are load-bearing:
     *
     *   * The operator's speed switch multiplies the *war*, not the cinematic.
     *     A sim-timed sequence at 8x would be over in under four seconds and the
     *     one second of silence before impact would last an eighth of one.
     *   * It has to keep playing when the simulation does not. The match is over
     *     from the moment the wave passes, and the remaining nineteen seconds of
     *     survey, anomalies and result card are the product.
     *   * The pause button must not stop the end of the world halfway through.
     */
    this.advanceWorldEnd(frameDt);
    this.advanceSkybridge(frameDt);

    if (this.replica) {
      /*
       * Nothing is stepped here. The world advanced on the server; this moves
       * entities from where they were to where they now are, ages the particles
       * and collects whatever died — all on real frame time, because none of it
       * is simulation.
       */
      this.replica.update(frameDt);
      const feed = this.replica.feed;
      if (feed) this.streamedFeed?.apply(feed);
    } else if (this.running && !this.pausedByVisibility && !this.replayPlayer.active) {
      this.accumulator += frameDt * this.simSpeed;

      // The catch-up cap has to clear the requested speed or the loop silently
      // refuses to run that fast: five ticks a frame is exactly 10x at 60 Hz,
      // and anything less than a perfect frame rate would fall short of it.
      const maxTicks = Math.max(MAX_CATCHUP_TICKS, Math.ceil(this.simSpeed) + 3);

      let ticks = 0;
      while (this.accumulator >= SIM_DT && ticks < maxTicks) {
        const tickStartedAt = performance.now();
        this.world.update(SIM_DT);
        // Inside the fixed step, so the spawn rate is the same at every speed
        // multiplier and a gift storm cannot be fast-forwarded into one frame.
        this.liveFeed?.update(SIM_DT);
        /*
         * The two cohort schedulers tick here too.
         *
         * Both are undefined whenever this page is replicating an authoritative
         * world — the server owns them then — so this only runs on a page
         * holding its own war. The march was missing from this loop entirely,
         * which meant a standalone page took a HORDE gift, queued it, and then
         * never advanced a single rank.
         */
        this.hordeRelease?.update(SIM_DT);
        this.musterRelease?.update(SIM_DT);
        if (this.setPiece) {
          this.setPiece.update(SIM_DT);
          this.world.setPiece = this.setPiece.report;
        }
        if (this.orbital) {
          this.orbital.update(SIM_DT);
          this.world.strike = this.orbital.report;
        }
        for (const agent of this.agents) agent.update(SIM_DT);
        const tickMs = performance.now() - tickStartedAt;
        this.rollingTickMs += (tickMs - this.rollingTickMs) * 0.08;
        this.accumulator -= SIM_DT;
        ticks++;
      }
      // Drop the backlog rather than spiralling if we can't keep up.
      if (ticks >= maxTicks) this.accumulator = 0;
    }

    // Only the simulation pauses — the director and camera run outside the gate
    // so a paused match stays inspectable and framable, which is the whole basis
    // of manual spectating. They run on real frame time rather than simulation
    // time so shot lengths stay constant for the viewer and easing feels the
    // same at every speed multiplier.
    /*
     * The global cinematic lock.
     *
     * While the world is ending, nothing else may move the camera or draw over
     * it: no replay starts, no highlight cutaway, no spectator input, and the
     * director does not get a vote. Everything in this game that wants the
     * camera is polite about it except this, and this is the one event that is
     * allowed not to be — there is nothing left on the map worth cutting to.
     */
    const apocalypse = this.world.worldEnd;
    const ending = apocalypse !== null;
    const skybridge = this.world.skybridge;
    const skybridgeCinematic = skybridge !== null
      && skybridge.elapsed < SKYBRIDGE_CINEMATIC_SECONDS
      && skybridge.phase !== 'complete';
    const barrage = this.world.blackout.view;
    if (apocalypse) {
      if (this.replayPlayer.active) this.finishReplay();
      this.frameTheApocalypse(apocalypse, frameDt);
    } else if (barrage) {
      /*
       * A barrage takes the camera, for the same reason the apocalypse does.
       *
       * It is a sequence about the whole board — four points chosen across it
       * and hit in order — so there is nothing the ordinary director could cut
       * to that would be more worth watching, and a cut away mid-lock would
       * lose the one shot the tier is selling.
       */
      this.pendingReplay = null;
      if (this.replayPlayer.active) this.finishReplay();
      this.splitScreen?.takeOver(null);
      this.frameBlackout(barrage);
    } else if (skybridgeCinematic && skybridge) {
      this.pendingReplay = null;
      if (this.replayPlayer.active) this.finishReplay();
      this.frameSkybridge(skybridge);
    } else {
      /*
       * The split is handed back the moment nothing is claiming it.
       *
       * Two things can: the apocalypse, above, and an arriving capital ship.
       * Neither may leave the halves pinned once it is finished with them.
       */
      const reveal = this.capitalReveal;
      if (reveal && performance.now() < reveal.until) {
        this.splitScreen?.takeOver(
          {
            gx: reveal.gx, gy: reveal.gy, elevation: reveal.elevation,
            label: `INVASION · ${reveal.donor.toUpperCase()}`,
          },
          CAPITAL_REVEAL_TILES,
        );
      } else {
        if (reveal) this.capitalReveal = null;
        this.splitScreen?.takeOver(null);
      }
      this.maybeStartReplay();
      if (this.replayPlayer.active) {
        if (!this.replayPlayer.update(frameDt)) this.finishReplay();
      } else {
        this.spectatorInput?.update(frameDt);
        this.world.director.update(frameDt, this.world);
      }
    }
    this.world.camera.update(frameDt);

    /*
     * Repaint any ground the armies have changed the look of.
     *
     * Drained here rather than inside the simulation because it is a rendering
     * concern with a renderer argument, and because a page replicating the world
     * generates the same list from the same movement — the wear is a consequence
     * of where units are, so it needs nothing on the wire.
     */
    if (this.world.wornTiles.length > 0) {
      for (const tile of this.world.wornTiles) this.world.terrain.markTileDirty(tile);
      this.world.wornTiles.length = 0;
    }
    /*
     * One chunk a frame is right for battle damage and nowhere near enough for a
     * map converting to wasteland: the wavefront crosses several chunks a second
     * and the ground behind it would repaint minutes after the ring had gone.
     *
     * Raised only while the conversion is running, and only to six — the
     * wavefront band is a few hundred tiles, so the dirty set is bounded by the
     * chunks it is currently inside rather than by the size of the map, and the
     * ground behind it is already baked and costs nothing again.
     */
    this.world.terrain.rebakeDirty(this.app.renderer, ending ? 6 : 1);
    // Bake what the views asked for last frame; nothing to do on a small map.
    this.world.terrain.stream(this.app.renderer);

    this.world.camera.applyTo(this.world.root);
    this.world.syncViews(frameDt);
    if (this.replayPlayer.active) this.hideLiveRender();
    this.commentary.update();
    this.hud.setRuntimeDiagnostics(this.rollingTickMs, this.replayPlayer.active);
    this.hud.setRecording(this.recorder.active, this.recorder.elapsed);
    this.console_?.update();
    this.strategyOverlay.update();
    // Both draw over live entities, so both belong to the live picture. Left
    // running during a replay they would pin gift badges and strike reticles to
    // present-day positions on top of footage from ten seconds ago.
    if (!this.replayPlayer.active) {
      this.strikeMarkers.update(frameDt);
      this.giftMarkers.update(frameDt);
      this.casualtyMarkers.update(frameDt);
      this.namedHeroMarkers.update(this.splitScreen ? 1.5 : this.world.camera.zoom);
      this.goldenTankAudio?.update(this.world);
      this.overclockAudio?.update(this.world);
      this.sightLines.update(frameDt);
      this.frenzy.update(frameDt);
      this.lockout.update(frameDt);
      this.blackoutScreen?.update(this.world.blackout.view, frameDt);
      this.glitch.update(frameDt);
      this.blackoutView.update(frameDt);
      this.overclock.update(frameDt, this.splitScreen ? 1 : this.world.camera.zoom);
      this.overdrive.update(frameDt);
      // Split-screen shots use their own cameras; the operator camera's zoom is
      // not a valid LOD signal for the picture TikTok is actually receiving.
      this.bulwark.update(frameDt, this.splitScreen ? 1 : this.world.camera.zoom);
    }

    // Surface the way back to the director the moment manual control is taken.
    if (this.screenControls) {
      const mode = this.world.director.mode.kind;
      this.screenControls.setManual(mode !== 'AUTO', mode);
      this.screenControls.setVisible(this.hud.chromeVisible && !this.recorder.active);
    }
    this.advanceBetweenMatches(frameDt);
    this.hud.update();

    /*
     * The broadcast's own picture, drawn after the world has settled for the
     * frame. The split renders the same scene twice into its two halves and then
     * hides the live view behind them — always, so the format never changes under
     * the audience.
     */
    // Outside the split's own branch so the clock keeps its word on every view:
    // a page with no halves to move still finishes the transitions it starts.
    /*
     * A barrage parts the halves through the replay's own curtain.
     *
     * Not a second mechanism: `SplitScreen` has exactly one way for the halves
     * to leave, `LiveOverlay` follows the same number, and a parallel path would
     * be two things that have to agree about where the halves are. The curtain
     * is asked to open while a barrage is live and to close when it ends, and
     * it ignores both if a replay already has it — which cannot happen, since
     * `World.replayBlocked` refuses replays for the duration.
     */
    if (this.world.blackout.active) this.curtain.open();
    else if (!this.replayPlayer.active) this.curtain.close();
    this.curtain.update(frameDt);

    /*
     * Place the operation before either broadcast camera renders it.
     *
     * This used to run below `splitScreen.render`. In an ordinary foreground
     * tab that meant a mostly invisible one-frame lag; after the browser had
     * suspended animation frames it meant the camera woke on the current lead
     * bomber while the sprite pool still described an old frame (often no
     * bomber at all), producing a perfect close-up of its ground projection.
     */
    this.skybridgeView.update(frameDt);

    if (this.splitScreen) {
      this.splitScreen.setReveal(this.curtain.amount);
      this.liveOverlay?.setReveal(this.curtain.amount);

      /*
       * While a replay is on, the halves hold their last frame of live war.
       *
       * They are on their way off the frame and the world behind them has
       * already cut to the replay — re-rendering them would fill both halves
       * with empty ground, because every live entity is hidden for the duration.
       * Freezing them means they slide away still showing the war and slide back
       * showing it again, and it saves the two full-scene passes for the length
       * of the playback, which is most of what the broadcast costs.
       */
      if (!this.replayPlayer.active) {
        this.splitScreen.update(frameDt);
        this.splitScreen.render(this.app.renderer, this.world.root);
        /*
         * The halves leave the world culled to the lower one. When the single
         * picture behind them is showing through — a barrage, the apocalypse —
         * it has to be put back to the camera's view before it is drawn.
         */
        if (this.curtain.amount > 0) {
          this.world.syncViewsFor(this.world.camera.visibleGridBounds(6));
        }
      }

      /*
       * The single picture behind the split, drawn only when it can be seen.
       *
       * This is the one that plays the replay. It has always been there — the
       * halves are two render textures of the same scene laid over it — so the
       * reveal costs nothing but letting it through.
       */
      this.worldRoot.visible = this.curtain.amount > 0;
      // Caption and scanlines belong to the revealed picture, so they arrive
      // with it rather than over the halves that are still sliding.
      this.replayPlayer.overlay.alpha = this.curtain.amount;
    }
    this.liveOverlay?.update(frameDt);
    /*
     * The bell hangs off the world's own muster field, so it rings on the page
     * running the war and on every page watching one — including the broadcast,
     * whose scheduler lives in a server with no speakers.
     */
    this.musterAudio?.sync(this.world);
    // Reads `world.setPiece`, which is written by the director here and by
    // the snapshot on a page that is only watching.
    this.eclipseView?.update(frameDt);
    this.reticle?.update(frameDt);
    /*
     * The ship's weapons, on every page.
     *
     * Reads the ship's replicated state and nothing else, so the lance on the
     * broadcast is the same lance at the same instant as the one on the page
     * running the war. See `CapitalView`.
     */
    this.capitalView.update(frameDt);
    this.capitalCallout?.update(frameDt);
    this.skybridgeOverlay.setSuppressed(this.replayPlayer.active || this.world.worldEnd !== null);
    this.skybridgeOverlay.update(
      this.world.skybridge,
      this.world.skybridgeHistory,
      this.world.commandPlatforms(),
      frameDt,
    );
    this.skybridgeAudio.update(this.world.skybridge);
    // Reads `world.worldEnd`, written by the director on a page holding the war
    // and by the snapshot on a page watching one. Last, so it draws over
    // everything the frame has just settled.
    this.drawWorldEnd(frameDt);
  }

  /** Advance the local operation on viewer time; replicas take this from the wire. */
  private advanceSkybridge(frameDt: number): void {
    if (!this.skybridge || this.world.worldEnd !== null) return;
    this.skybridge.update(frameDt);
    this.world.skybridge = this.skybridge.report;
    this.world.skybridgeHistory.length = 0;
    this.world.skybridgeHistory.push(...this.skybridge.history);
  }

  /**
   * SKYBRIDGE camera grammar: establish the whole map, ride the lead bomber,
   * return wide for the carpet, then come down with wave two and the platform.
   */
  private frameSkybridge(run: SkybridgeRun): void {
    const centre = this.world.map.size / 2;
    let gx = centre;
    let gy = centre;
    let span = this.world.map.size * 1.04;
    let elevation = 0;
    let label = `OPERATION SKYBRIDGE · ${run.donor.toUpperCase()}`;

    if (run.elapsed >= 10 && run.elapsed < 12.2 && !this.gentleCamera && run.plans[0]) {
      const lead = bomberAt(run.plans[0], 0, run.elapsed);
      gx = lead.gx;
      gy = lead.gy;
      elevation = lead.z;
      span = 20;
      label = `${run.donor.toUpperCase()} · LEAD BOMBER`;
    } else if (run.elapsed >= 24 && run.elapsed < 42) {
      const target = run.plans[Math.min(run.plans.length - 1, 3)];
      gx = target?.gx ?? run.platformX;
      gy = target?.gy ?? run.platformY;
      span = 28;
      label = `WAVE TWO · ASSAULT DROP`;
    } else if (run.elapsed >= 42) {
      gx = run.platformX;
      gy = run.platformY;
      elevation = 7;
      span = 22;
      label = `WAVE THREE · COMMAND DESCENT`;
    }

    this.world.camera.setTarget(gx, gy, this.world.camera.zoomForSpan(span));
    this.splitScreen?.takeOver({ gx, gy, elevation, label }, span);
  }

  /**
   * Draw the apocalypse, and never let it take the page with it.
   *
   * The same discipline the world server applies to its tick, added here for
   * the same reason and after the same failure: a single throw inside this
   * sequence froze the whole page with a fireball on screen and nothing after
   * it ever running again — no clock, no HUD, no camera, no recovery. A
   * thirty-second set piece is the worst possible place for an unguarded
   * exception, because it is the moment the most people are watching.
   *
   * Shouted once rather than every frame. A fault here spoils one gift; the
   * broadcast carries on, the match still terminates, and the next world still
   * loads.
   */
  private drawWorldEnd(frameDt: number): void {
    try {
      this.worldEndView.update(this.world.worldEnd, frameDt, this.world);
      this.worldEndOverlay?.update(this.world.worldEnd, frameDt);
    } catch (error) {
      if (!this.worldEndFaulted) {
        this.worldEndFaulted = true;
        console.error('[world-end] the sequence threw and was dropped:', error);
      }
    }
  }

  /** Set once if the sequence throws, so the console is not flooded. */
  private worldEndFaulted = false;

  /**
   * Build the director, and say what each of its beats does to the world.
   *
   * Split out because the world server wires the identical set of callbacks
   * against the identical director — see `tools/live/world-server.mjs`. The two
   * have to agree exactly, because one of them is authoritative for a match that
   * four pages are watching.
   */
  private makeWorldEndDirector(): WorldEndDirector {
    const centre = (): number => this.world.map.size / 2;
    return new WorldEndDirector(
      // The exact centre of the map. Not the front line, not a base: symmetry is
      // the point, because it kills both sides equally.
      () => ({ gx: centre(), gy: centre(), size: this.world.map.size }),
      (run) => {
        /*
         * The lock is taken. Cancel everything else in flight.
         *
         * A replay cutting away mid-descent, a buff banner landing over the
         * alert card, or a camera cue pulling off the falling warhead would all
         * be the show fighting itself during the one event it should not.
         */
        this.pendingReplay = null;
        if (this.replayPlayer.active) this.finishReplay();
        this.world.strike = null;
        this.world.spotlight = null;
        /*
         * Every other scheduler, stopped.
         *
         * Each of these can put bodies on the map on its own cadence, and none
         * of them goes through the gift queue that `LiveFeed.locked` drains —
         * so without this a march would keep releasing ranks and a crossing
         * would keep opening bays over a world being annihilated.
         */
        this.hordeRelease?.clear();
        this.musterRelease?.clear();
        this.setPiece?.clear();
        this.orbital?.clear();
        this.skybridge?.clear();
        this.world.skybridge = null;
        this.world.camera.reportImpact(run.gx, run.gy, 2);
      },
      () => {
        // Contact. The largest shake the camera is ever asked for, and the only
        // place in the game that asks for it.
        this.world.camera.reportImpact(centre(), centre(), 40);
        // Nothing may be built or buffed from here on. Done at the flash rather
        // than at the end of the wave, so a build cannot complete during the
        // half second the shockwave takes to leave the epicentre.
        this.world.haltProduction();
        this.world.buffs.cancelAll();
      },
      (radius) => this.world.annihilate(centre(), centre(), radius),
      () => this.completeAnnihilation(),
      // The card. The match has been over since the ring reached the corner.
      () => {},
    );
  }

  /**
   * Tell the sequence which band of the canvas anyone can actually see.
   *
   * Only the broadcast needs this, and it needs it badly. `/live` is a split
   * screen: the middle of the canvas is the seam — two team readouts, a gift
   * carousel and a ticker — so anything the sequence centres vertically lands in
   * the one band that is not a picture. On a real stream the radiation trefoil
   * came out half behind the gift bar and `IMPACT IN 00:08` sat across the ALPHA
   * and BRAVO coin lines.
   *
   * The band is the upper half's picture: below the gift bar at the top, above
   * the seam at the bottom. The upper half is the right one rather than the
   * lower because it is the half TikTok's own interface never covers.
   *
   * Every other page sees the whole surface, which is what the overlay assumes
   * when nobody tells it otherwise.
   */
  private applyWorldEndSafeArea(): void {
    const overlay = this.worldEndOverlay;
    if (!overlay) return;
    const h = this.app.renderer.height;
    if (!this.splitScreen) {
      overlay.setSafeArea(0, h);
      return;
    }
    /*
     * Fractions of the half rather than pixel constants.
     *
     * `LIVE_GIFT_BAND` is how much of the top the carousel and title occupy, and
     * `LIVE_SEAM_CLEAR` is the gap kept above the seam so the countdown never
     * touches the coin lines. Both are shares, so they hold at any capture
     * resolution the broadcast is run at.
     */
    const half = h / 2;
    const top = half * LIVE_GIFT_BAND;
    overlay.setSafeArea(top, half * (1 - LIVE_SEAM_CLEAR) - top);
  }

  /** Keep SKYBRIDGE's callout/readout inside the same visible broadcast band. */
  private applySkybridgeSafeArea(): void {
    const overlay = this.skybridgeOverlay;
    if (!overlay) return;
    const h = this.app.renderer.height;
    if (!this.splitScreen) {
      overlay.setSafeArea(0, h);
      return;
    }
    const half = h / 2;
    const top = half * LIVE_GIFT_BAND;
    overlay.setSafeArea(top, half * (1 - LIVE_SEAM_CLEAR) - top);
  }

  /**
   * A capital ship translating in.
   *
   * The camera pulls wide for it, because unlike every other gift this is a
   * permanent change to the battlefield rather than an event on it — and both
   * halves of the broadcast get the arrival for the same reason.
   */
  private capitalArrived(team: TeamId, donor: string): boolean {
    const ship = this.world.spawnCapitalShip(team, donor);
    if (!ship) return false;
    this.world.camera.reportImpact(ship.gx, ship.gy, 8);
    /*
     * Both halves of the broadcast get the arrival.
     *
     * Every other gift respects the split — it shows two places at once, and a
     * gift that commandeered the whole screen would be one donor taking the
     * broadcast. This is the other exception, and for a different reason to the
     * apocalypse's: the ship is a *permanent change to the battlefield* rather
     * than an event on it, and a viewer watching the lower half would otherwise
     * never learn it had happened. Reported as: spawned, and nothing appeared on
     * the bottom screen.
     *
     * Only for the arrival. After that the ship is scenery like anything else
     * and the director frames whatever the war is doing.
     */
    this.capitalReveal = {
      gx: ship.gx, gy: ship.gy,
      elevation: ship.groundElevation + ship.z,
      donor, until: performance.now() + CAPITAL_REVEAL_MS,
    };
    return true;
  }

  /** The arriving ship both halves are pinned to, and when to let them go. */
  private capitalReveal: {
    gx: number; gy: number; elevation: number; donor: string; until: number;
  } | null = null;

  /**
   * The ring has crossed the last corner. Prove it.
   *
   * The acceptance check for the whole feature, run on the world that is
   * authoritative for it, at the one moment it is meant to hold: everything
   * destroyed, every tile converted, and the result card not yet shown.
   *
   * Reported rather than thrown. A world that fails this has already spoiled
   * somebody's 25,999 coins; taking the page down with it would spoil the rest
   * of the broadcast too. The console is loud instead, and the probe turns the
   * same call into a hard failure where a hard failure is useful.
   */
  private completeAnnihilation(): void {
    this.world.scourEverything();
    /*
     * The match is terminated here, not at the result card.
     *
     * The card is presentation — it is when the audience is *told*. The world
     * died when the ring passed the last corner, thirteen seconds earlier, and
     * dating the termination from the card would leave a window in which the
     * board is empty, both headquarters are gone and the match still claims to
     * be running. That window is exactly where the ordinary victory check would
     * find two dead bases and try to award somebody the win.
     */
    this.world.terminateWithNoResult();
    const problems = this.world.auditAnnihilation();
    if (problems.length === 0) return;
    console.error('[world-end] the world did not fully end:', problems.join('; '));
  }

  /**
   * Advance the sequence, and apply the parts of it every page runs itself.
   *
   * The terrain conversion and the shadow capture happen here rather than in the
   * director's callbacks because they must run on a replicating page too — the
   * map is fifty thousand tiles and the shadows are one per body, and neither is
   * a thing to put on a wire when both sides can derive them from a radius and a
   * seed they already agree on.
   */
  private advanceWorldEnd(frameDt: number): void {
    if (this.worldEnd) {
      // What the feed is holding for the next world, mirrored onto the run so
      // the result card can quote it. One ledger — see `setCarried`.
      if (this.liveFeed) this.worldEnd.setCarried(this.liveFeed.carriedCount);
      this.worldEnd.update(frameDt, this.world.elapsed);
      this.world.worldEnd = this.worldEnd.report;
    }
    const run = this.world.worldEnd;
    if (!run) return;

    // Built on the first frame of the first apocalypse this page has seen, and
    // never at all on a page that never sees one. The textures come with it.
    if (!this.worldEndOverlay) {
      this.worldEndOverlay = new WorldEndOverlay(ApocalypseSprites.bake(this.world.seed));
      this.app.stage.addChild(this.worldEndOverlay.container);
      /*
       * Sized from the *render surface*, not from the window.
       *
       * `viewportSize()` measures the DOM box, which is the right answer for a
       * page that fills its window and the wrong one for `/live` — that renders
       * at a fixed 9:16 resolution and CSS-scales the canvas down to whatever
       * the browser is. Laying the overlay out against the window put every
       * element at about 68% of where it belonged: the hazard bars stopped two
       * thirds of the way across and the alert card sat left of centre.
       *
       * The renderer's own dimensions are true on every page, filling or not.
       */
      this.worldEndOverlay.resize(this.app.renderer.width, this.app.renderer.height);
      this.applyWorldEndSafeArea();
    }

    /*
     * The one instant the silhouettes exist to be captured.
     *
     * Both the shadows and the debris roster come from the same snapshot of what
     * was standing, taken at the flash — half a second before the first thing is
     * annihilated, which is what leaves a replicating page time to reach this
     * moment before the snapshot that empties the board arrives.
     */
    if (run.elapsed >= FLASH_AT && this.flashCapturedFor !== run.id) {
      this.flashCapturedFor = run.id;
      this.worldEndView.captureRoster(this.world, run);
    }

    // The wasteland, spreading behind the ring. Every page, from the radius.
    // Guarded like the drawing is: converting the map touches the renderer's
    // prop list and the chunk cache, and a throw here would strand the terrain
    // half-converted for the rest of the match.
    try {
      this.world.convertGround(run);
    } catch (error) {
      if (!this.worldEndFaulted) {
        this.worldEndFaulted = true;
        console.error('[world-end] the terrain conversion threw:', error);
      }
    }
  }

  /**
   * The camera, for thirty seconds.
   *
   * Two shots and nothing else. It pulls out to frame the entire map — both
   * bases, edge to edge — and holds there for the descent, the flash and the
   * wave, because this is the one event where there is no "affected team" and
   * everyone is the affected team. Then it drifts, slowly, across the dead map,
   * which is the shot the whole sequence has been building toward.
   */
  /**
   * Where the camera looks during a barrage.
   *
   * Wide while the computer is choosing, so the audience sees all four marks go
   * onto the board at once and understands that this is a plan rather than a
   * shot. Then in on each target as it locks, because a crosshair closing over
   * a factory is worth being close to, and out again at the end over the ground
   * it ruined.
   *
   * The zoom numbers are the argument: `SplitScreen.currentZoom` notes that the
   * ordinary broadcast framing is about eleven tiles across, so the strike
   * framing is deliberately near that — close enough to read as *close* rather
   * than merely closer than the wide shot it came from.
   */
  private frameBlackout(run: BlackoutRun): void {
    const camera = this.world.camera;
    const centre = this.world.map.size / 2;
    if (run.phase === 'intro' || run.phase === 'outro') {
      camera.setTarget(centre, centre, camera.zoomForSpan(this.world.map.size * 0.9));
      return;
    }
    const target = run.targets[run.index];
    if (!target) return;
    camera.setTarget(
      target.gx, target.gy, camera.zoomForSpan(PULSE_RADIUS * 3.4),
      this.world.map.elevationAt(target.gx | 0, target.gy | 0),
    );
  }

  private frameTheApocalypse(run: WorldEndRun, dt: number): void {
    void dt;
    const camera = this.world.camera;
    if (run.elapsed < PULLOUT_AT) return;

    const centre = this.world.map.size / 2;
    // Framing the whole board, plus a margin so the corners are not on the very
    // edge of the frame while the ring is still travelling toward them.
    const span = this.world.map.size * 1.05;

    /*
     * Both halves of the broadcast, taken.
     *
     * Every other event in this game respects the split: it shows two places at
     * once, and a gift that interrupted both halves would be one donor
     * commandeering the entire screen. This is the exception, and deliberately
     * so — there is no "affected team" here, both armies die, and a viewer
     * watching one half fight on while the other half ends would be watching a
     * bug. See `SplitScreen.takeOver`.
     */
    if (run.elapsed < SURVEY_AT) {
      camera.setTarget(centre, centre, camera.zoomForSpan(span));
      this.splitScreen?.takeOver(
        { gx: centre, gy: centre, label: `NUCLEAR EVENT · ${run.donor.toUpperCase()}` },
        span,
      );
      return;
    }

    /*
     * The survey — and this is the part the whole event is for.
     *
     * Nine thousand tiles were converted, a silhouette was burned in for every
     * body that was standing, and things are growing out of the glass. None of
     * that is visible from the framing the wave needed, which is the entire map
     * in one shot: at that distance a nuclear shadow is one pixel.
     *
     * So the camera *comes down*. It eases from the full board to a little over
     * half of it across the survey, which is close enough to read the bands, the
     * shadows and the spires, and still wide enough that the wasteland reads as
     * a wasteland rather than as a texture.
     *
     * A slow circle rather than a straight pan: a pan has to start somewhere and
     * stop somewhere, and either end is a decision about which part of the dead
     * map matters most. A drift has no ends.
     *
     * Held still, at full framing, under reduced motion — see `gentleCamera`.
     */
    const into = run.elapsed - SURVEY_AT;
    // Four seconds to come down, not seven. The descent is the transition, not
    // the shot — the shot is the thirty-odd seconds of dead map after it.
    const closing = Math.min(1, into / 4);
    // Eased so it settles into the close shot rather than arriving at it.
    const eased = 1 - (1 - closing) * (1 - closing);
    /*
     * Down to a quarter of the board.
     *
     * Half the map was still too far away: at that distance a nuclear shadow is
     * three pixels, the five wasteland bands blur into one grey, and the spires
     * growing out of ground zero are a texture. A quarter of the board is close
     * enough to read all three — and close enough that the dead walking on it
     * are figures rather than specks.
     */
    /*
     * Framed in *tiles*, not as a fraction of the map.
     *
     * This was `span * (1 - eased * 0.74)` — a quarter of the board — and on
     * `/live` that was the whole bug. The broadcast's two halves normally run at
     * `HALF_ZOOM` 1.5, which is about eleven tiles across the frame. A quarter
     * of a 96-tile map is twenty-six tiles, which renders at zoom 0.64: closer
     * than the wide shot it came from, and still two and a half times *wider*
     * than the framing the audience has been watching all match. So the
     * sequence pulled way out, came in slightly, and read as never zooming in
     * at all — which is exactly what it was reported as.
     *
     * An absolute tile count fixes both halves of that: it lands at a framing
     * comparable to the normal broadcast shot, and it lands at the *same*
     * closeness on a 64-tile skirmish map and a 224-tile one, where a fraction
     * would have meant two completely different shots.
     */
    const shown = span + (SURVEY_SPAN_TILES - span) * eased;

    /*
     * A slow flight across the dead map.
     *
     * The survey used to be a tight circle: the camera came down and then
     * orbited one spot for the rest of the sequence, so the same few hundred
     * tiles were on screen the whole time and everything the apocalypse built
     * everywhere else was never shown. What it needs to do is *travel* — cross
     * real ground slowly enough to read it, so the bands change underneath, new
     * shadows come into frame, and the audience keeps finding something.
     *
     * Two sines at incommensurate rates rather than a straight line. A straight
     * pan has to start somewhere and stop somewhere, and both ends are a
     * decision about which part of the wasteland matters most; this wanders and
     * never repeats within the time it has. It is deliberately very slow — a
     * full cycle is longer than the sequence, so what the audience sees is one
     * long unhurried traverse rather than a loop.
     *
     * It keeps running through the between-matches countdown, which on a
     * terminated match is another forty-five seconds. That is most of the
     * showcase, and the camera should still be moving for it.
     */
    /*
     * Reduced motion keeps the shot and drops the travel.
     *
     * This used to skip the survey outright and hold the wide framing for the
     * rest of the sequence, which is the wrong reading of the setting twice
     * over: it is a request not to be *moved*, not a request to be shown less,
     * and it meant anyone with reduced motion enabled never saw the wasteland at
     * all. Windows turns it on by default in some configurations, so that was
     * not a rare path.
     *
     * So the camera still comes down to the close shot — it simply arrives and
     * stays there instead of flying.
     */
    const t = into * 0.055;
    const reach = this.gentleCamera ? 0 : this.world.map.size * 0.3 * eased;
    const gx = centre + Math.sin(t) * reach;
    const gy = centre + Math.sin(t * 0.68 + 1.2) * reach * 0.7;
    camera.setTarget(gx, gy, camera.zoomForSpan(shown));
    // The broadcast flies with it, so `/live` gets the same look at the
    // wasteland rather than staying pinned to the wide shot.
    this.splitScreen?.takeOver(
      { gx, gy, label: `NUCLEAR EVENT · ${run.donor.toUpperCase()}` },
      shown,
    );
  }

  /**
   * Take the world's control state from the server.
   *
   * Speed, pause and the match itself belong to the world, not to the page
   * looking at it — so a page never applies its own change directly. It asks,
   * the server changes the world, and the change arrives back here with the next
   * snapshot. That round trip is the reason pressing 10x on `/admin` also speeds
   * up `/live`: there is one number, and it lives in one place.
   */
  private applyServerMatch(match: MatchInfo): void {
    // A new match is a new map, new terrain and new commanders. Reloading is the
    // same path the settings panel and the local auto-advance already take.
    if (match.seed !== this.bootSeed) {
      window.location.reload();
      return;
    }
    this.matchId = match.matchId;
    this.viewers = match.viewers ?? null;

    this.running = match.running;
    if (match.speedIndex !== this.speedIndex) {
      this.speedIndex = match.speedIndex;
      this.simSpeed = SPEED_MODES[match.speedIndex]?.speed ?? 1;
      this.screenControls?.setSpeedIndex(match.speedIndex);
    }
    this.nextMatchIn = match.nextIn;
    if (match.nextIn !== null) {
      this.hud?.setNextMatchCountdown(Math.max(0, Math.ceil(match.nextIn)));
      // The server runs the countdown for every page at once, including the one
      // over a dead map. See `advanceBetweenMatches` for the local equivalent.
      if (this.world.outcome === 'no-result') {
        this.worldEndOverlay?.setNextWorldCountdown(Math.max(0, Math.ceil(match.nextIn)));
      }
    }
    this.refreshWorldState();
  }

  /** Keep the on-screen "whose war is this" line honest. See `setWorldState`. */
  private refreshWorldState(): void {
    if (!this.screenControls) return;
    if (!this.client) {
      this.screenControls.setWorldState(false, `own match · seed ${this.bootSeed}`);
      return;
    }
    /*
     * How many pages are on this world, next to which match it is.
     *
     * Worth the space because it explains the one thing about this system that
     * looks like a fault: close every page and the war stops. A number that says
     * "1 watching" makes "the simulation pauses when that reaches zero" a fact
     * the operator can see rather than one they have to be told.
     */
    const watchers = this.viewers === null ? ''
      : ` · ${this.viewers} watching`;
    this.screenControls.setWorldState(
      this.client.connected,
      this.client.connected
        ? `match ${this.matchId ?? '?'}${watchers}`
        : 'reconnecting…',
    );
  }

  /** Pages attached to the shared world, or null when the server does not say. */
  private viewers: number | null = null;

  /**
   * Run the countdown between matches and start the next one.
   *
   * Ten seconds is long enough for the victory banner to land and for a viewer
   * arriving at that moment to see who won, and short enough that a stream never
   * sits on a finished match. Counted in real time rather than simulation time,
   * because the simulation has stopped.
   *
   * The new seed goes into the query string and the page reloads, which is the
   * same path the settings panel uses to change seed — a match is a fresh world,
   * fresh terrain and fresh commanders, and swapping those in place is a great
   * deal of machinery for something that happens once every half hour.
   */
  private advanceBetweenMatches(frameDt: number): void {
    // The server runs the countdown for every page at once and announces the
    // next match when it starts; `applyServerMatch` does the rest.
    if (this.client) return;
    /*
     * Settled, not won.
     *
     * This used to read `winner === null`, which meant "the war is still on".
     * It now means one of two things, and the other one is a match that was
     * terminated with no result — a dead map that would have sat there forever
     * waiting for a victory that is never coming. See `MatchOutcome`.
     */
    if (!this.world.settled) {
      this.nextMatchIn = null;
      return;
    }
    /*
     * A terminated match is settled thirteen seconds before it is finished.
     *
     * The world dies when the ring reaches the last corner; the survey drift,
     * the anomalies and the NO RESULT card all play out after that, and they
     * are what the 25,999 coins bought. Starting the between-matches countdown
     * from the moment the board went empty would cut the sequence off partway
     * through the part worth watching.
     */
    const ending = this.world.worldEnd;
    if (ending !== null && ending.phase !== 'done') {
      this.nextMatchIn = null;
      return;
    }

    /*
     * Tell the session the war is settled, once.
     *
     * The server runs the countdown and hands every page the next seed together,
     * so the views turn over in step rather than each drifting onto its own match.
     */
    if (this.matchId !== null && !this.reportedVictory) {
      this.reportedVictory = true;
      void reportVictory(this.matchId);
    }
    // With a session, the server decides when the next match starts.
    if (this.matchId !== null) {
      this.hud.setNextMatchCountdown(Math.max(0, Math.ceil(
        (this.nextMatchIn ??= NEXT_MATCH_SECONDS) - frameDt,
      )));
      this.nextMatchIn -= frameDt;
      return;
    }
    if (!this.autoNext) return;

    if (this.nextMatchIn === null) {
      this.nextMatchIn = this.world.outcome === 'no-result'
        ? AFTER_NO_RESULT_SECONDS : NEXT_MATCH_SECONDS;
    }
    this.nextMatchIn -= frameDt;
    this.hud.setNextMatchCountdown(Math.max(0, Math.ceil(this.nextMatchIn)));

    // The dead map gets its own countdown, over the wasteland, with the
    // anomalies still running. The HUD's is under a victory banner that is not
    // there.
    if (this.world.outcome === 'no-result') {
      this.worldEndOverlay?.setNextWorldCountdown(Math.max(0, Math.ceil(this.nextMatchIn)));
    }

    if (this.nextMatchIn > 0) return;
    this.nextMatchIn = null;

    /*
     * Reload with *no* seed, rather than with a fresh one.
     *
     * Writing a random seed into the URL pinned the page to local play for good:
     * every subsequent load saw `?seed=` and refused to join a world server, so a
     * page left running overnight could never come back to the shared match even
     * after one was started. With the parameter removed, boot tries the world
     * first and only rolls its own seed if nothing answers.
     */
    const params = new URLSearchParams(window.location.search);
    params.delete('seed');
    window.location.search = params.toString();
  }

  /**
   * Put one gift through the live feed as though a viewer had sent it.
   *
   * Goes through `LiveFeed.accept` rather than spawning directly, so a test gift
   * is rate-limited, capped and logged exactly like a real one — a test that
   * bypassed the queue would be testing a path that never runs.
   */
  private sendTestGift(giftName: string, team: TeamId): GiftTestResult {
    const gift = GIFTS.find((entry) => entry.name === giftName);
    if (!gift) return { ok: false, text: `No gift named ${giftName}.` };

    const side = TEAMS[team].short;

    /*
     * Into the world, not into this page.
     *
     * This is why the test buttons live on `/admin` and the reinforcements show
     * up on `/live`: the operator's gift goes over the same socket a viewer's
     * would, lands in the same queue, and spawns in the one world every page is
     * watching. Testing a gift against a private copy of the game would be
     * testing something nobody is ever going to see.
     *
     * Every branch reports. A test gift has exactly two ways of reaching a
     * world and no way of telling you it reached neither, which made a page
     * that had quietly detached from the world server — the ordinary result of
     * opening `/admin` before the server was up, or on a host where it is not
     * reachable — look identical to a broken gift.
     */
    if (this.client) {
      if (!this.client.connected) {
        return {
          ok: false,
          text: 'Not connected to the world server — the gift was not sent. '
            + 'The socket retries on its own; try again once it is back.',
        };
      }
      this.client.send({
        type: 'gift', giftName: gift.name, coins: gift.coins,
        // A simulated gift still travels through the real shared-world path,
        // but its placeholder identity must never leak debug copy into /live.
        // `VIEWER` reads like an ordinary anonymous contribution on hero
        // plates, replays and announcements while real gifts keep the
        // sender supplied by the platform.
        count: 1, team, sender: 'VIEWER', simulated: true,
      });
      return { ok: true, text: `Sent ${gift.name} for ${side} into the world.` };
    }

    if (this.liveFeed) {
      this.liveFeed.accept({
        kind: 'gift', team, giftName: gift.name, coins: gift.coins,
        count: 1, sender: 'VIEWER', at: Date.now(), simulated: true,
      });
      return { ok: true, text: `Sent ${gift.name} for ${side} into this page's feed.` };
    }

    return {
      ok: false,
      text: 'This page is running its own match, so there is no gift feed to send '
        + 'into. Start the world server and reload without ?seed= to test gifts.',
    };
  }

  private queueReplay(cue: ReplayCue): void {
    /*
     * One rule, shared with the world server, so the broadcast and a page
     * running its own war refuse the same replays. See `World.replayBlocked`.
     *
     * A forced cue skips all of it — the cooldown included. See `ReplayCue.force`.
     */
    if (cue.force !== true) {
      if (this.world.replayBlocked() !== null) return;
      if (performance.now() < this.replayCooldownUntil) return;
    }
    if (this.benchmarking || this.replayPlayer?.active) return;
    /*
     * Hold the best cue for a moment rather than taking the first.
     *
     * Cues arrive as things die, and the one that arrives first is not the one
     * worth showing — a kill streak lands before the wave wipe it is part of,
     * and an off-camera collapse lands whenever it lands. Waiting a beat and
     * keeping the highest-scoring cue is what lets "somewhere nobody was
     * looking" actually win; see `rankCue`. The wait doubles as the aftermath
     * the tape needs anyway.
     */
    // A forced cue displaces whatever was pending; nothing displaces it.
    if (this.pendingReplay?.cue.force === true) return;
    if (cue.force !== true
      && this.pendingReplay && this.pendingReplay.cue.score >= cue.score) return;
    this.pendingReplay = { cue, dueAt: cue.at + REPLAY_SELECTION_SECONDS };
  }

  /**
   * The local scheduler, for a page that owns its war.
   *
   * Does nothing on a page watching an authoritative world: that page never
   * subscribes to its own cues, so nothing is ever pending here.
   */
  private maybeStartReplay(): void {
    const pending = this.pendingReplay;
    if (!pending || this.world.elapsed < pending.dueAt) return;
    this.pendingReplay = null;
    /*
     * Checked again on the way out, and dropped rather than deferred.
     *
     * Two seconds pass between a cue being queued and it playing, which is
     * plenty of time for a nuke to be called or a headquarters to drop under
     * the line. Holding the cue until the coast is clear would be worse than
     * losing it: a replay of something from thirty seconds ago, played after
     * the moment it was competing with, is a non-sequitur.
     */
    if (pending.cue.force !== true && this.world.replayBlocked() !== null) return;
    this.startReplay(pending.cue);
  }

  /**
   * Cut to a replay. The one path, whoever chose the moment.
   *
   * Both callers land here — the local scheduler above and the world's own
   * `replay` message — so the broadcast's curtain, the tape hold and the
   * restore state cannot drift apart between the two.
   */
  private startReplay(cue: ReplayCue): void {
    if (this.benchmarking || this.replayPlayer.active) return;
    // Never part the halves while they are still on their way home from the
    // last replay; the reveal would reverse mid-travel.
    if (this.splitScreen && !this.curtain.isClosed) return;
    const clip = this.world.replay.capture(cue);
    if (!clip.isValid || clip.frameCount === 0) return;

    /*
     * Stop recording for the length of the playback.
     *
     * A clip is a window onto the tape's ring buffer, not a copy of it, and the
     * buffer is rewritten every ten seconds — so a tape still filling behind the
     * playback overwrites the very footage being played, and the replay aborts a
     * few seconds in and cuts straight back to the war.
     *
     * The world holding still for the replay makes that unlikely rather than
     * impossible: this page keeps ticking its own presentation while the war is
     * frozen, and a standalone page has no server holding anything. The hold is
     * what actually guarantees the clip survives being watched.
     */
    this.world.replay.hold();

    this.replayRestore = {
      running: this.running,
      simSpeed: this.simSpeed,
      mode: { ...this.world.director.mode } as SpectatorMode,
      camera: this.world.camera.snapshot(),
    };
    this.running = false;
    this.accumulator = 0;
    this.hideLiveRender();
    // On the broadcast this is what turns two screens into one; everywhere else
    // there is no split and the curtain moves nothing.
    this.curtain.open();
    if (!this.replayPlayer.begin(clip, cue)) this.finishReplay();
  }

  private hideLiveRender(): void {
    for (const entity of this.world.allEntities()) entity.view.visible = false;
    this.world.shadowLayer.visible = false;
    this.world.projectiles.container.visible = false;
    this.world.effects.container.visible = false;
    this.strikeMarkers.container.visible = false;
    this.giftMarkers.container.visible = false;
    this.casualtyMarkers.container.visible = false;
    this.namedHeroMarkers.container.visible = false;
    this.sightLines.container.visible = false;
    this.frenzy.container.visible = false;
    this.lockout.container.visible = false;
    this.glitch.container.visible = false;
    this.blackoutView.container.visible = false;
    this.overclock.container.visible = false;
    this.overdrive.container.visible = false;
    this.bulwark.container.visible = false;
  }

  private finishReplay(): void {
    const restore = this.replayRestore;
    this.replayPlayer.stop();
    this.world.replay.release();
    // Half a minute of war before the broadcast may look backwards again, timed
    // from here rather than from the event this replay was about.
    this.replayCooldownUntil = performance.now() + REPLAY_COOLDOWN_SECONDS * 1000;
    // Bring the halves home. The live picture is restored on this same frame, so
    // they slide back over a war that is already moving again.
    this.curtain.close();
    for (const entity of this.world.allEntities()) entity.view.visible = true;
    this.world.shadowLayer.visible = true;
    this.world.projectiles.container.visible = true;
    this.world.effects.container.visible = true;
    this.strikeMarkers.container.visible = true;
    this.giftMarkers.container.visible = true;
    this.casualtyMarkers.container.visible = true;
    this.namedHeroMarkers.container.visible = true;
    this.sightLines.container.visible = true;
    this.frenzy.container.visible = true;
    this.lockout.container.visible = true;
    this.glitch.container.visible = true;
    this.overclock.container.visible = true;
    this.overdrive.container.visible = true;
    this.bulwark.container.visible = true;
    if (!restore) return;
    this.simSpeed = restore.simSpeed;
    this.running = restore.running;
    this.world.director.restoreMode(restore.mode, this.world);
    this.world.camera.restore(restore.camera);
    this.replayRestore = null;
  }

  /**
   * Switch playback speed, and re-cadence the live general to match.
   *
   * The advisor interval is specified in wall-clock seconds and converted to
   * simulation seconds here. Leaving it in sim time would mean 4x quadrupled
   * the API call rate and 10x multiplied it tenfold — a lot of money spent on
   * the part of the match you are fast-forwarding precisely because you are not
   * watching it. Turbo pauses the advisor outright and the local doctrine plays.
   */
  private setSpeedMode(index: number): void {
    const mode = SPEED_MODES[index];
    if (!mode) return;

    /*
     * A request, not a setting.
     *
     * Speed is a property of the world. A page that changed its own would be
     * running the same match at a different rate to every other page, which is
     * exactly what "the live site did not speed up" was: three copies of one war
     * on three clocks. The server changes the world and tells everybody.
     */
    if (this.client) {
      this.client.send({ type: 'setSpeed', speedIndex: index });
      return;
    }

    this.speedIndex = index;
    this.simSpeed = mode.speed;
    this.screenControls?.setSpeedIndex(index);

    for (const agent of this.agents) {
      agent.setAdvisorInterval(
        mode.advisorRealSeconds === null ? null : mode.advisorRealSeconds * mode.speed,
      );
    }
  }

  /**
   * Run only while someone can actually see the match.
   *
   * A hidden tab still holds two live commanders, and with a network advisor
   * attached that is a match playing itself — and billing for it — behind a
   * window nobody is looking at. The accumulator is cleared on the way back so
   * a tab restored after an hour resumes rather than fast-forwarding through
   * everything it missed.
   */
  private bindVisibility(): void {
    const sync = () => {
      const hidden = document.visibilityState === 'hidden';
      if (hidden === this.pausedByVisibility) return;
      this.pausedByVisibility = hidden;
      if (!hidden) this.accumulator = 0;
    };
    document.addEventListener('visibilitychange', sync);
    sync();
  }

  /**
   * Carry the chosen format across a reload without pinning a filling page.
   *
   * `?format=` is what asks for a fixed capture frame, so writing it on every
   * restart would quietly letterbox a page that had been filling its window.
   * Landscape is the default and therefore means "no opinion" — it clears the
   * parameter and the page goes back to filling. Naming vertical or square is
   * a real choice about frame shape, so that one is written and pins.
   */
  private static carryFormat(params: URLSearchParams, format: GameOptions['format']): void {
    if (format === 'landscape') params.delete('format');
    else params.set('format', format);
  }

  /**
   * Match the renderer to the window, and tell everything that cares.
   *
   * A resize here is a real change of resolution rather than a change of scale,
   * so the camera's viewport, the interface layout and the replay overlay all
   * have to be told — a camera still framing for the old size shows the wrong
   * part of the map, and a HUD laid out for it hangs off the edge. Guarded
   * throughout because the first call happens while the world is still being
   * built.
   */
  private fillWindow(): void {
    const { w, h } = this.viewportSize();
    this.app.renderer.resize(w, h);
    this.app.canvas.style.width = `${w}px`;
    this.app.canvas.style.height = `${h}px`;
    if (this.world) this.world.camera.resize(w, h);
    if (this.hud) this.hud.resize(w, h);
    if (this.replayPlayer) this.replayPlayer.resize(w, h);
    this.liveOverlay?.resize(w, h);
    this.blackoutScreen?.resize(w, h);
    this.capitalCallout?.resize(w, h);
    this.skybridgeOverlay?.resize(w, h);
    this.applySkybridgeSafeArea();
    this.worldEndOverlay?.resize(this.app.renderer.width, this.app.renderer.height);
    this.applyWorldEndSafeArea();
    this.splitScreen?.resize(w, h);
  }

  /**
   * The box to render into: the stage element when there is one, else the window.
   *
   * A collapsed or hidden container is caught by falling back to the window,
   * and the floor below that is only there so a WebGL surface is never asked
   * for zero. It is deliberately tiny: this used to floor at 480x320, which on
   * any window narrower than that drew a canvas wider than the page and cropped
   * the difference — the one thing a page that fills its window must not do.
   */
  private viewportSize(): { w: number; h: number } {
    const box = this.stage;
    const width = box && box.clientWidth > 0 ? box.clientWidth : window.innerWidth;
    const height = box && box.clientHeight > 0 ? box.clientHeight : window.innerHeight;
    return { w: Math.max(16, Math.floor(width)), h: Math.max(16, Math.floor(height)) };
  }

  /** Letterbox the fixed-resolution canvas into the browser window. */
  private fitCanvas(baseW: number, baseH: number): void {
    const scale = Math.min(window.innerWidth / baseW, window.innerHeight / baseH);
    const canvas = this.app.canvas;
    canvas.style.width = `${Math.floor(baseW * scale)}px`;
    canvas.style.height = `${Math.floor(baseH * scale)}px`;
  }

  /**
   * One rank landing: dust along the ground, and a nudge.
   *
   * Deliberately not a burst upward — boots drive dust *outward*, and a plume
   * is what an explosion does. The camera nudge is small and it is the part that
   * carries the cadence when the sound is off, which on a muted autoplaying
   * stream is most of the time.
   */
  private hordeBeat(team: TeamId, landed: number): void {
    const front = this.hordeRelease?.frontFor(team);
    if (!front) return;
    this.world.effects.spawnBootFall(front.gx, front.gy, landed);
    this.world.camera.reportImpact(front.gx, front.gy, 1.6 + landed * 0.3);
    this.hordeAudio?.beat();
  }

  /**
   * One man on his feet: a small ground shudder, and nothing else.
   *
   * Deliberately almost silent. Every other arrival in the game punches — pods
   * slam, ranks thump, wedges roll. This one is the quiet gift, and a stinger
   * per gunner would undo the pause the bell just bought.
   */
  private musterRose(team: TeamId, gx: number, gy: number): void {
    void team;
    this.world.camera.reportImpact(gx, gy, 0.9);
  }

  /**
   * A muster opening ducks the mix and cuts that side's camera.
   *
   * The bell and the silence are not fired from here: they hang off the
   * replicated report so that a page watching the war hears the same ceremony
   * as the one running it. Silence is solemn once and irritating four times,
   * and the cooldown that enforces that lives on the bus.
   */
  private musterOpened(team: TeamId, donor: string, lost: number): void {
    void donor;
    void lost;
    const home = this.musterRelease?.frontFor(team) ?? this.world.homePosition(team);
    this.world.strikeIncoming(team, home.gx, home.gy, 'gift');
    // The bell is deliberately not rung here. It is fired from the replicated
    // report instead — see `MusterAudio.sync` — so that the broadcast, which
    // runs its scheduler in a server with no speakers, hears the same thing.
  }

  /**
   * A mothership entering pulls both cameras wide.
   *
   * The only gift permitted to take both halves of the broadcast, and it is
   * honest here in a way it would not be anywhere else: the sky goes dark over
   * the whole map, so everybody genuinely is looking at the same thing whether
   * the shot follows it or not.
   */
  private mothershipOpened(team: TeamId): void {
    const home = this.world.homePosition(team);
    this.world.strikeIncoming(team, home.gx, home.gy, 'gift');
  }

  /**
   * The rod has landed: glass the ground and put the real numbers up.
   *
   * The crater is the tier's exclusive — nothing else in the game changes the
   * terrain for the rest of the match — and its plate carries the confirmed
   * kill count, including when that count is zero.
   */
  private strikeLanded(result: StrikeRun): void {
    this.world.setCrater(
      result.gx, result.gy, result.team, result.donor, 1, Math.max(0, result.kills),
    );
    this.world.camera.reportImpact(result.gx, result.gy, 16);
  }

  /** A march opening cuts that side's camera to it — once, never on a merge. */
  private hordeOpened(team: TeamId): void {
    const front = this.hordeRelease?.frontFor(team);
    if (!front) return;
    this.world.strikeIncoming(team, front.gx, front.gy, 'gift');
    this.hordeAudio?.open(team);
  }

  /**
   * Expose the live simulation on `window.__retroid` for inspection: framing a
   * particular base, dumping AI state, or driving the camera when composing a
   * shot. Read-only in spirit — nothing in the game reads it back.
   */
  private exposeDebugHandle(): void {
    const smokeDemoIds: number[] = [];
    (window as unknown as Record<string, unknown>).__retroid = {
      view: this.view,
      world: this.world,
      /*
       * The whole page, for capture tools that have to drive it frame by frame.
       *
       * `tools/promo` renders promotional clips off a real match: it steps the
       * ticker itself, lands gifts through the real feed and holds the curtain
       * open for a single full-frame picture. Every one of those is a private
       * field, and exposing them one accessor at a time would be a second API
       * for a tool that is not part of the game.
       */
      game: this,
      /*
       * The pieces the world-destruction sequence is made of.
       *
       * Exposed because this event is almost impossible to check by eye: it
       * costs 25,999 coins, it needs a match a minute old, and the part most
       * likely to be wrong — what the broadcast's two halves are actually
       * framed on — is a private field inside a render pass that only runs on
       * `/live`. Reading it beats inferring it from a screenshot, which is how
       * the camera framing got shipped wrong twice.
       */
      app: this.app,
      split: this.splitScreen,
      /*
       * The capital ship's effects, exposed for the same reason the apocalypse's
       * pieces are: the lance, the telegraph, the drill and the tractor cone only
       * exist for a few seconds at a time inside a render pass, and reading the
       * sprites is the only honest way to check they were drawn. A browser tab
       * driven by a tool does not composite frames, so `step` advances the
       * simulation and this advances the picture of it.
       */
      capitalView: this.capitalView,
      capitalPanelState: () => this.world.capitalShips().map((s) => ({
        donor: s.donor,
        state: s.ops.label,
        beamIn: Math.round(s.ops.beamIn),
        shield: Math.round(s.shield),
        hull: Math.round(s.hp),
        escalation: s.escalation,
        kills: s.kills,
        troopers: s.troopersLanded,
        converted: s.converted,
        tally: s.ops.tally,
      })),
      worldEndOverlay: () => this.worldEndOverlay,
      /**
       * Fire the apocalypse right now, minimum match age ignored.
       *
       * Asks the world when there is one, so it lands on every page at once —
       * exactly like a real gift. Without a world it drives the local director.
       */
      nuke: (donor = 'DEBUG PATRON') => {
        if (this.client) {
          this.client.send({
            type: 'gift', giftName: 'T-Rex', coins: 25999, count: 1,
            team: 0 as TeamId, sender: donor,
          });
          return 'asked the world to end, on every page';
        }
        // A match age past the minimum, so the order fires instead of holding.
        const started = this.worldEnd?.request(donor, 0 as TeamId, MINIMUM_MATCH_AGE + 1);
        return started ?? 'no director on this page';
      },
      /**
       * Bring a capital ship in right now, without spending 10,000 coins.
       *
       * Asks the world when there is one, so it lands on every page at once,
       * exactly like a real gift.
       */
      capital: (donor = 'DEBUG PATRON', team = 0 as TeamId) => {
        if (this.client) {
          this.client.send({
            type: 'gift', giftName: team === 0 ? 'Sunset Speedway' : 'Interstellar',
            coins: 10000, count: 1, team, sender: donor,
          });
          return 'asked the world for a capital ship';
        }
        return this.capitalArrived(team, donor) ? 'on station' : 'this side already has one';
      },
      /** What each capital ship is doing, for checking it without watching it. */
      capitalState: () => this.world.capitalShips().map((s) => ({
        team: s.team,
        donor: s.donor,
        at: `${s.gx.toFixed(1)},${s.gy.toFixed(1)}`,
        z: Number(s.z.toFixed(1)),
        shield: Math.round(s.shield),
        hull: Math.round(s.hp),
        stage: s.damageStage,
        escalation: s.escalation,
        onStation: Number(s.onStation.toFixed(1)),
        parts: s.view.children.length > 0
          ? (s.view.children[0] as { children?: unknown[] }).children?.length ?? 0 : 0,
      })),
      /** Fire the real 5,500-coin three-wave operation on the shared world. */
      skybridge: (donor = 'DEBUG PATRON', team = 0 as TeamId) => {
        if (this.client) {
          this.client.send({
            type: 'gift', giftName: team === 0 ? 'Wolf' : 'Desert Wolf',
            coins: 5500, count: 1, team, sender: donor,
          });
          return 'asked the world to launch Operation Skybridge';
        }
        if (!this.skybridge) return 'no local gift path on this page';
        this.skybridge.request(team, donor);
        this.world.skybridge = this.skybridge.report;
        return 'Operation Skybridge launched';
      },
      /** Authoritative operation facts plus the currently rendered camera framing. */
      skybridgeState: () => {
        const run = this.world.skybridge;
        if (!run) return 'no skybridge operation';
        return {
          id: run.id,
          donor: run.donor,
          team: run.team,
          phase: run.phase,
          at: Number(run.elapsed.toFixed(2)),
          squadrons: run.plans.length,
          sorties: run.sorties,
          bomberLosses: run.losses,
          bombs: `${run.impacts}/${run.bombsDropped}`,
          peakBombers: run.maxBombers,
          rammings: run.rammings,
          secondaries: run.secondaries.length,
          fires: run.fires.length,
          pods: `${run.pods}/${run.podSpots.length}`,
          podLosses: run.podLosses,
          troopsLanded: run.troopsLanded,
          gunships: run.gunships,
          tanks: run.tanks,
          platform: {
            id: run.platformId,
            state: run.platformState,
            remaining: Number(run.platformRemaining.toFixed(1)),
          },
          cameraZoom: Number(this.world.camera.zoom.toFixed(3)),
          split: this.splitScreen?.framing ?? null,
        };
      },
      /** Drop the real 7,000-coin pair, named, on the authoritative world. */
      colossus: (donor = 'DEBUG PATRON', team = 0 as TeamId) => {
        if (this.client) {
          this.client.send({
            type: 'gift', giftName: team === 0 ? 'Sports Car' : 'Black Swan',
            coins: 7000, count: 1, team, sender: donor,
          });
          return 'asked the world for two Colossi';
        }
        if (!this.reinforcements) return 'no local gift path on this page';
        for (let i = 0; i < 2; i++) {
          this.reinforcements.deploy(team, 'colossus', { kind: HeroKind.Colossus, donor });
        }
        return 'deployed two named Colossi';
      },
      /** Power phases and real counters for visual/runtime checks. */
      colossusState: () => this.world.colossi().map((unit) => ({
        id: unit.id, team: unit.team, hp: Math.round(unit.hp),
        lance: [unit.lancePhase, Number(unit.lancePhaseAt.toFixed(2)), unit.lanceSweeps],
        stomp: [unit.stompPhase, Number(unit.stompPhaseAt.toFixed(2)), unit.stompPulses],
        aegis: [Number(unit.aegisFor.toFixed(2)), unit.aegisPulses],
        damage: Math.round(unit.powerDamage),
      })),
      /**
       * Force one local infantry group to demonstrate the real retreat-screen
       * path. Intended for capture and diagnostics; ordinary matches reach the
       * same call through `OfficerCorps` when an operation is outmatched.
       */
      smokeRetreat: (team = 0 as TeamId) => {
        if (this.client) return 'use ?world=off so the local debug world owns the units';
        const enemyHome = this.world.homePosition(this.world.enemyTeam(team));
        const home = this.world.homePosition(team);
        const staged = smokeDemoIds
          .map((id) => this.world.entityById(id))
          .filter((unit): unit is import('./entities/Unit').Unit => (
            unit !== null && !unit.isStructure && unit.team === team && unit.alive
          ));
        const infantry = (staged.length > 0 ? staged : this.world.unitsOf(team)
          .filter((unit) => unit.alive && !unit.isDowned
            && unit.def.kind === EntityKind.Infantry)
          .sort((a, b) => (
            (a.gx - enemyHome.gx) ** 2 + (a.gy - enemyHome.gy) ** 2
          ) - (
            (b.gx - enemyHome.gx) ** 2 + (b.gy - enemyHome.gy) ** 2
          ))
          .slice(0, 12));
        const covered = this.world.raiseTacticalSmoke(infantry);
        for (let i = 0; i < infantry.length; i++) {
          const unit = infantry[i];
          const row = Math.floor(i / 4);
          const column = (i % 4) - 1.5;
          unit.orderMove(home.gx + column * 1.4, home.gy + row * 1.2, this.world, 3);
        }
        if (infantry.length > 0) {
          const gx = infantry.reduce((sum, unit) => sum + unit.gx, 0) / infantry.length;
          const gy = infantry.reduce((sum, unit) => sum + unit.gy, 0) / infantry.length;
          this.world.director.follow(infantry[0].id);
          this.world.camera.cut(gx, gy, 1.55);
        }
        return `${covered} infantry screened and withdrawing`;
      },
      /** Build a deterministic firefight for recording the smoke rule itself. */
      smokeScenario: (team = 0 as TeamId) => {
        if (this.client) return 'use ?world=off so the local debug world owns the units';
        smokeDemoIds.length = 0;
        const centre = this.world.nav.nearestPassable(
          this.world.map.size >> 1, this.world.map.size >> 1, MoveClass.Ground, 24,
        );
        if (!centre) return 'no open centre ground';
        const home = this.world.homePosition(team);
        const enemyTeam = this.world.enemyTeam(team);
        const enemyHome = this.world.homePosition(enemyTeam);
        const dx = enemyHome.gx - home.gx;
        const dy = enemyHome.gy - home.gy;
        const length = Math.max(1, Math.hypot(dx, dy));
        const forwardX = dx / length;
        const forwardY = dy / length;
        const sideX = -forwardY;
        const sideY = forwardX;
        const allies: import('./entities/Unit').Unit[] = [];
        const enemies: import('./entities/Unit').Unit[] = [];
        for (let i = 0; i < 10; i++) {
          const rank = Math.floor(i / 5);
          const file = (i % 5) - 2;
          const spot = this.world.nav.nearestPassable(
            Math.round(centre.x - forwardX * rank * 1.4 + sideX * file * 1.25),
            Math.round(centre.y - forwardY * rank * 1.4 + sideY * file * 1.25),
            MoveClass.Ground, 5,
          );
          if (!spot) continue;
          const unit = this.world.spawnUnit(
            defOf('rifleman'), team, spot.x + 0.5, spot.y + 0.5,
          );
          if (unit) { allies.push(unit); smokeDemoIds.push(unit.id); }
        }
        for (let i = 0; i < 7; i++) {
          const rank = Math.floor(i / 4);
          const file = (i % 4) - 1.5;
          const spot = this.world.nav.nearestPassable(
            Math.round(centre.x + forwardX * (5.5 + rank * 1.3) + sideX * file * 1.4),
            Math.round(centre.y + forwardY * (5.5 + rank * 1.3) + sideY * file * 1.4),
            MoveClass.Ground, 5,
          );
          if (!spot) continue;
          const unit = this.world.spawnUnit(
            defOf('rifleman'), enemyTeam, spot.x + 0.5, spot.y + 0.5,
          );
          if (unit) enemies.push(unit);
        }
        for (let i = 0; i < enemies.length; i++) {
          const target = allies[i % Math.max(1, allies.length)];
          if (target) enemies[i].orderAttack(target, this.world);
        }
        for (let i = 0; i < allies.length; i++) {
          const target = enemies[i % Math.max(1, enemies.length)];
          if (target) allies[i].focusTarget(target);
        }
        if (allies.length > 0) {
          this.world.director.follow(allies[0].id);
          this.world.camera.cut(centre.x, centre.y, 1.75);
        }
        return `${allies.length} infantry under fire from ${enemies.length}`;
      },
      /** What the sequence is doing, as one line. */
      endState: () => {
        const run = this.world.worldEnd;
        if (!run) return 'no apocalypse';
        const split = this.splitScreen as unknown as {
          override: unknown; overrideSpan: number;
        } | undefined;
        return {
          phase: run.phase,
          at: Number(run.elapsed.toFixed(2)),
          cameraZoom: Number(this.world.camera.zoom.toFixed(3)),
          targetZoom: Number((this.world.camera as unknown as { targetZoom: number })
            .targetZoom.toFixed(3)),
          splitSpan: split ? Number(split.overrideSpan.toFixed(1)) : null,
          splitTaken: split ? split.override !== null : null,
          // What `/live` is actually rendered at. `HALF_ZOOM` — the ordinary
          // broadcast framing — is 1.5, so anything far below that is a wide
          // shot however much closer it got.
          splitZoom: this.splitScreen
            ? Number(this.splitScreen.currentZoom().toFixed(3)) : null,
        };
      },
      agents: this.agents,
      camera: this.world.camera,
      engagements: this.world.engagements,
      director: this.world.director,
      /** Ranked hotspots as plain objects, for eyeballing the tracker. */
      hotspots: () => this.world.engagements.list.map((e) => ({
        id: e.id,
        title: e.title,
        score: Number(e.score.toFixed(1)),
        heat: Number(e.heat.toFixed(1)),
        at: `${e.gx.toFixed(0)},${e.gy.toFixed(0)}`,
        units: `${e.counts[0]}v${e.counts[1]}`,
      })),
      /** Frame a team's base and hold it there. */
      lookAtBase: (team: TeamId, zoom = 1.6) => {
        const home = this.world.homePosition(team);
        this.world.director.manualCut(home.gx, home.gy, this.world);
        this.world.camera.setZoom(zoom);
      },
      setSpeed: (multiplier: number) => { this.simSpeed = multiplier; },
      /**
       * Play a replay of the last few seconds right now, cooldown ignored.
       *
       * Replays are triggered by things blowing up, which makes the feature
       * almost impossible to check on purpose — you wait for a war to produce
       * one. This queues a cue by hand, framed on the hottest fight there is, so
       * the reveal and the playback can be watched on demand.
       */
      replay: (label = 'MANUAL REPLAY') => {
        // Ask the world, when there is one, so the cut lands on every page.
        if (this.client) {
          this.client.send({ type: 'forceReplay' });
          return 'asked the world for a replay on every page';
        }
        const cue = this.world.replay.bestRecent(this.world.elapsed, 30);
        if (!cue) return 'no recorded kill with a resolvable shot is available';
        this.replayCooldownUntil = 0;
        this.pendingReplay = {
          cue: { ...cue, label, score: Infinity, fromCamera: 0 },
          dueAt: this.world.elapsed,
        };
        return `queued at ${cue.gx.toFixed(0)},${cue.gy.toFixed(0)}`;
      },
      /**
       * Land a gift on a side right now, with no feed and no coins.
       *
       * Same reason `replay` exists. The arrival is the most-played effect in
       * the project and the hardest one to see deliberately, because triggering
       * it honestly means waiting for a stranger to spend money. Only works on a
       * page running its own war — where a world server holds the match, gifts
       * belong to the server and arrive through it.
       */
      gift: (team: TeamId = 0, unitId = 'rifleman', count = 3) => {
        if (!this.reinforcements) return 'no local gift path on this page';
        for (let i = 0; i < count; i++) this.reinforcements.deploy(team, unitId);
        return `deployed ${count} x ${unitId} for team ${team}`;
      },
      /**
       * Start or join a march by hand, without a feed.
       *
       * Same reason `gift` and `replay` exist: the cadence, the merge and the
       * counter are the whole of this gift and none of them can be watched on
       * purpose while waiting for a stranger to spend five hundred coins.
       */
      horde: (team: TeamId = 0, count = 20, donor = 'DEBUG') => {
        if (!this.hordeRelease) return 'no local march scheduler on this page';
        const opened = this.hordeRelease.request(team, count, donor);
        return `${opened ? 'opened' : 'merged into'} a march: ${count} for team ${team}`;
      },
      /** What the banner is currently promising, for checking it against reality. */
      hordeReport: () => this.world.hordeReports.map((r) => r && `${r.deployed}/${r.target}`),
      muster: (team: TeamId = 0, count = 12, donor = 'DEBUG') => {
        if (!this.musterRelease) return 'no local muster scheduler on this page';
        this.musterRelease.request(team, count, donor);
        return `mustering ${count} for team ${team}, ${this.world.losses.lostBy(team)} lost`;
      },
      musterReport: () => this.world.musterReports.map(
        (r) => r && `${r.stood}/${r.target} stood, ${r.lost} lost`,
      ),
      /** Seconds before the next replay is allowed. */
      /** Where the replay's edit is, since the preview pane runs no frame loop. */
      replayState: () => ({
        ...this.replayPlayer.edit,
        framing: this.replayPlayer.framing,
        pending: this.pendingReplay?.cue.label ?? null,
        blocked: this.world.replayBlocked(),
      }),
      replayCooldown: () => Math.max(0, (this.replayCooldownUntil - performance.now()) / 1000),
      /**
       * Clear replay presentation for a finite capture or camera diagnostic.
       *
       * This changes no simulation fact and is never called by the game. It is
       * the clean-room switch used by capture pages whose deliberate set-piece
       * would otherwise inherit a highlight queued during their fast warm-up.
       */
      suppressReplays: (seconds = 60) => {
        this.pendingReplay = null;
        if (this.replayPlayer.active) this.finishReplay();
        this.replayCooldownUntil = performance.now() + Math.max(0, seconds) * 1000;
        return `replays quiet for ${Math.max(0, seconds).toFixed(0)}s`;
      },
      /**
       * Advance the match without waiting on animation frames.
       *
       * A hidden or backgrounded tab receives no `requestAnimationFrame`
       * callbacks, so the ticker stops and the simulation with it. That makes
       * the questions worth asking — does either side ever get aircraft into
       * the air, do matches actually end — impossible to check off-screen.
       * This drives the same fixed-step loop directly, skipping only the
       * render, and yields between chunks so the page stays responsive.
       */
      step: async (simSeconds: number) => {
        const ticks = Math.max(0, Math.round(simSeconds / SIM_DT));
        for (let done = 0; done < ticks; done++) {
          this.world.update(SIM_DT);
          for (const agent of this.agents) agent.update(SIM_DT);
          /*
           * The gift pipeline, which this loop used to skip entirely.
           *
           * `step` exists to be the real fixed-step loop with the render taken
           * out, and it was quietly missing the two systems that turn viewer
           * gifts into units — so anything driven by the feed simply never
           * happened under it, and a march started by hand sat there doing
           * nothing while the counter read null.
           */
          this.liveFeed?.update(SIM_DT);
          this.hordeRelease?.update(SIM_DT);
          this.musterRelease?.update(SIM_DT);
          if (done % 240 === 239) await new Promise((resolve) => setTimeout(resolve, 0));
        }
        return this.world.elapsed;
      },
      /** Switch playback mode, re-cadencing the advisor exactly as the UI does. */
      setSpeedMode: (index: number) => this.setSpeedMode(index),
      speedMode: () => ({
        index: this.speedIndex,
        ...SPEED_MODES[this.speedIndex],
        advisorActive: this.agents.map((agent) => agent.advisorActive),
      }),
      pause: () => { this.running = false; },
      resume: () => { this.running = true; },
      commentaryPrompt: () => this.commentary.buildPrompt(),
      applyCommentary: (value: unknown) => this.commentary.applyGeneratedPack(value),
      /**
       * Queue the best recent kill for presentation testing.
       *
       * It used to force a wave-wipe cue, which the selector no longer raises
       * at all — a body count cannot name a killer. This asks the tape for the
       * best killing blow it has seen lately and plays that, and returns null
       * on a quiet map rather than inventing a moment.
       */
      forceReplay: () => {
        const cue = this.world.replay.bestRecent(this.world.elapsed, 30);
        if (!cue) return 'nothing worth replaying in the last 30s';
        this.replayCooldownUntil = 0;
        this.pendingReplay = { cue, dueAt: this.world.elapsed };
        return cue.label;
      },
      setSpectatorMode: (mode: 'auto' | 'tour' | 'alpha' | 'bravo' | 'free') => {
        if (mode === 'auto') this.world.director.setAuto();
        else if (mode === 'tour') this.world.director.setTour();
        else if (mode === 'alpha') this.world.director.setTeam(0);
        else if (mode === 'bravo') this.world.director.setTeam(1);
        else this.world.director.enterFree(this.world);
      },
      /** Drop a unit on the map — for previewing a chassis or staging a shot. */
      spawn: (id: string, team: TeamId, gx: number, gy: number) =>
        this.world.spawnUnit(defOf(id), team, gx, gy),
      /**
       * Place a completed structure, bypassing cost, build radius and prop
       * checks. It cannot bypass terrain: water and mountain are refused here
       * exactly as they are for the agents, and this returns null instead.
       */
      place: (id: string, team: TeamId, gx: number, gy: number) => {
        const def = defOf(id);
        if (!isBuilding(def) && !isDefense(def)) return null;
        return this.world.spawnStructure(def, team, gx, gy, 1);
      },
    };
  }

  private bindControls(): void {
    window.addEventListener('keydown', (event) => {
      // Never steal keystrokes from Map Studio's text fields.
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === 'TEXTAREA' || target.tagName === 'INPUT')) {
        if (event.key === 'Escape') {
          if (this.commentaryStudio?.isOpen) this.commentaryStudio.hide();
          else this.studio?.hide();
        }
        return;
      }

      if (this.studio?.isOpen || this.commentaryStudio?.isOpen) {
        if (event.key === 'Escape') {
          if (this.commentaryStudio?.isOpen) this.commentaryStudio.hide();
          else this.studio?.hide();
        } else if ((event.key === 'c' || event.key === 'C') && this.commentaryStudio?.isOpen) {
          this.commentaryStudio.hide();
        }
        return;
      }

      switch (event.key) {
        case 'g':
        case 'G':
          this.strategyOverlay.toggle();
          break;
        case 'o':
        case 'O':
          this.console_?.toggle();
          break;
        case 'r':
        case 'R': {
          // Capture is the canvas backing buffer, so the clip is the format
          // resolution regardless of the window — 1080x1920 in vertical.
          const started = this.recorder.toggle();
          if (!started && this.recorder.error) {
            console.warn('[recorder]', this.recorder.error);
          }
          break;
        }
        case ' ':
          // Pausing a replicated world pauses it for everyone watching, which is
          // what an operator pressing pause on a broadcast actually means.
          if (this.client) this.client.send({ type: 'setRunning', running: !this.running });
          else this.running = !this.running;
          this.pausedByStudio = false;
          event.preventDefault();
          break;
        case '1':
        case '2':
        case '3':
        case '4':
        case '5': {
          const number = Number(event.key);
          if (event.shiftKey) {
            this.world.director.jumpHotspot(number - 1);
          } else if (number <= SPEED_MODES.length) {
            // Same three modes as the on-screen switch, so the two agree.
            this.setSpeedMode(number - 1);
          }
          break;
        }
        case '0': this.world.director.setAuto(); break;
        case 'Tab':
          this.world.director.cycleMode(this.world);
          event.preventDefault();
          break;
        case 'q': case 'Q': this.world.director.stepHotspot(-1); break;
        case 'e': case 'E': this.world.director.stepHotspot(1); break;
        case '+': case '=':
          this.world.director.manualZoom(1.16, this.world);
          event.preventDefault();
          break;
        case '-': case '_':
          this.world.director.manualZoom(1 / 1.16, this.world);
          event.preventDefault();
          break;
        case 'h': case 'H':
          if (!event.repeat) this.hud.toggleChrome();
          break;
        case 'v': case 'V':
          if (!event.repeat) this.hud.toggleMinimap();
          break;
        // Lowercase d remains the WASD pan key. Shift+D preserves the existing
        // diagnostics control without making the camera jump on every toggle.
        case 'D':
          if (!event.repeat) this.hud.toggleStats();
          break;
        /*
         * `m` is deliberately unbound.
         *
         * Map Studio pauses the match, and a single stray keystroke pausing a
         * running broadcast is not a risk worth a shortcut. It opens from the
         * settings panel now, alongside everything else that changes the match.
         */
        case 'c': case 'C':
          if (!this.studio?.isOpen) this.commentaryStudio?.toggle();
          break;
        case 'Escape':
          if (this.studio?.isOpen) this.studio.hide();
          else if (this.commentaryStudio?.isOpen) this.commentaryStudio.hide();
          else this.world.director.releaseManualSubject();
          break;
        default: break;
      }
    });
  }

  private textInputFocused(): boolean {
    const target = document.activeElement as HTMLElement | null;
    return !!target && (target.tagName === 'TEXTAREA' || target.tagName === 'INPUT');
  }

  /**
   * Direct-step a deterministic match without requestAnimationFrame throttling.
   * Enabled by `?benchmark=<seconds>` in boot.ts; chunks yield only to keep the
   * page responsive, never to advance simulation time.
   */
  async runHeadlessBenchmark(maxSimSeconds = 30 * 60): Promise<BenchmarkResult> {
    this.benchmarking = true;
    this.pendingReplay = null;
    this.running = false;
    this.accumulator = 0;

    const headquarters = ([0, 1] as TeamId[]).map((team) =>
      this.world.structuresOf(team).find((s) => s.asBuilding()?.isHeadquarters) ?? null,
    );
    const closest: [number, number] = [Infinity, Infinity];
    let lastCombatKillAt = 0;
    let maxQuiet = 0;
    const maxTicks = Math.ceil(maxSimSeconds / SIM_DT);

    for (let tick = 0; tick < maxTicks && this.world.winner === null; tick++) {
      this.world.update(SIM_DT);
      for (const agent of this.agents) agent.update(SIM_DT);

      for (const team of [0, 1] as TeamId[]) {
        const enemyHq = headquarters[this.world.enemyTeam(team)];
        if (!enemyHq) continue;
        for (const unit of this.world.unitsOf(team)) {
          closest[team] = Math.min(
            closest[team],
            Math.hypot(unit.gx - enemyHq.centreX, unit.gy - enemyHq.centreY),
          );
        }
      }

      for (const event of this.world.killFeed) {
        if (event.killer === null || event.at <= lastCombatKillAt) continue;
        maxQuiet = Math.max(maxQuiet, event.at - lastCombatKillAt);
        lastCombatKillAt = event.at;
      }

      if (tick > 0 && tick % 1500 === 0) {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      }
    }

    maxQuiet = Math.max(maxQuiet, this.world.elapsed - lastCombatKillAt);
    const result: BenchmarkResult = {
      winner: this.world.winner,
      elapsed: this.world.elapsed,
      closest,
      lastCombatKillAt,
      maxQuiet,
      units: [this.world.unitCount(0), this.world.unitCount(1)],
      structures: [this.world.structureCount(0), this.world.structureCount(1)],
      hqHealth: [headquarters[0]?.healthFraction ?? 0, headquarters[1]?.healthFraction ?? 0],
      agents: this.agents.map((agent) => agent.snapshot()),
    };
    this.benchmarking = false;
    return result;
  }

  get teamNames(): readonly string[] {
    return TEAMS.map((t) => t.name);
  }

  /** Release the session stream. Called when a page navigates away. */
  dispose(): void {
    this.stageObserver?.disconnect();
    this.ironWallAudio?.dispose();
    this.hordeAudio?.dispose();
    this.overclockAudio?.dispose();
    this.stopWatchingSession?.();
    this.stopWatchingSession = null;
    this.liveFeed?.disconnect();
    this.client?.close();
  }
}
