/**
 * The authoritative world. One simulation, many viewers.
 *
 *   node tools/live/world-server.mjs
 *   node tools/live/world-server.mjs --user youraccount   # + real TikTok gifts
 *   node tools/live/world-server.mjs --user youraccount --ntfy my-topic
 *                                                         # + phone notifications
 *   node tools/live/world-server.mjs --simulate            # + synthetic gifts
 *
 * Every page is a client of this process. It owns the map, both commanders, the
 * clock, the speed, the match lifecycle and every gift that lands; the pages
 * render what it sends and send back nothing but intent.
 *
 * ## Why this works without porting the simulation
 *
 * The engine has no dependency on the browser except the renderer, and the
 * headless test harness already proves it: `pixi.js` is aliased to a stub and the
 * whole war runs in Node at a hundred times real time. The same trick runs it here
 * at exactly real time and broadcasts the result.
 *
 * That is the entire reason this is a few hundred lines rather than a rewrite. The
 * alternative — every page running its own copy and hoping determinism holds — put
 * three unrelated wars on three tabs, and could never survive an asynchronous
 * advisor, because two pages asking a language model the same question get
 * different answers.
 *
 * ## The key
 *
 * The DeepSeek credential is read here, from `.env.local`, and never leaves this
 * process. That is strictly better than the arrangement it replaces, where every
 * open tab ran its own pair of generals and made its own calls through the dev
 * server's proxy: one world now asks the questions, once, however many people are
 * watching it.
 */
import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { extname, normalize, join } from 'node:path';
import { WebSocketServer } from 'ws';
import { networkInterfaces } from 'node:os';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { createServer as createVite } from 'vite';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { installDomStub } from '../headless/dom-stub.js';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const tools = resolve(root, 'tools/headless');

const args = new Map();
for (let i = 2; i < process.argv.length; i++) {
  const arg = process.argv[i];
  if (!arg.startsWith('--')) continue;
  const next = process.argv[i + 1];
  args.set(arg.slice(2), next && !next.startsWith('--') ? next : 'true');
}

const PORT = Number(args.get('port') ?? 8080);
/**
 * Where the built pages live, so one port serves the whole thing.
 *
 * Viewing the simulation from another machine used to mean exposing two ports —
 * the dev server for the page and this process for the world — and getting both
 * of them through a router. Serving the build from here makes it one address:
 * open `http://<host>:8080/` and everything, including the socket the page opens
 * back to this process, is same-origin.
 */
const WEB_ROOT = resolve(root, 'dist');
/**
 * Shared secret for the operator controls, when one is set.
 *
 * The control channel can restart the match, change the speed and inject gifts.
 * On a machine reachable from the internet that is a surface worth locking, and
 * `--key` is the smallest thing that does it. Without it the controls are open
 * to anyone who can reach the port, which is fine on a home network and is not
 * fine on a public address.
 */
const CONTROL_KEY = args.get('key') ?? '';
/** Current battlefield size. Changed by the operator's restart, so not const. */
let mapSize = Number(args.get('map') ?? 96);
const SIMULATE = args.get('simulate') === 'true';
const USER = args.get('user');
/**
 * Where gift and follow notifications go, if anywhere. An ntfy topic name, or a
 * full URL for a self-hosted server. Also read from NTFY_TOPIC. See the bridge.
 */
const NTFY = args.get('ntfy') ?? process.env.NTFY_TOPIC ?? null;
/**
 * Run the TikTok bridge on a short scripted set of fake gifts and a follow.
 *
 * For checking the whole path — bridge, gift feed, battlefield, phone — without
 * needing anybody to be live: `npm run world -- --tiktok-selftest --ntfy topic`.
 */
const TIKTOK_SELFTEST = args.get('tiktok-selftest') === 'true';
/** The Python that runs the TikTok bridge. `python` on Windows, `python3` elsewhere. */
const PYTHON = args.get('python') ?? process.env.PYTHON
  ?? (process.platform === 'win32' ? 'python' : 'python3');
const ADVISOR = args.get('advisor') ?? 'deepseek';
/** Snapshots per second. The simulation runs at 30; the wire does not need to. */
const SNAPSHOT_HZ = Number(args.get('hz') ?? 15);
/**
 * Size of everything broadcast since the last status line, per page.
 *
 * The wire is the whole world as JSON, fifteen times a second. That was never
 * measured, and it is the first thing to ask about on a theatre map where the
 * army is ten times the size: the number is on the status line so the answer
 * is always one glance away rather than one investigation away.
 */
let sentChars = 0;
/** Seconds a settled match holds before the next one starts. */
const BETWEEN_MATCHES = 10;
/**
 * How long a *terminated* match holds before the next world loads.
 *
 * Much longer than a victory's ten seconds, and for a reason that has nothing
 * to do with the simulation: somebody just spent 25,999 coins to end the world,
 * and the thing they actually bought is the reaction. Ten seconds is not enough
 * for chat to say anything about it — the comments arrive as the next map is
 * already generating, attached to a war nobody has seen yet.
 *
 * Forty-five seconds of dead map, with the donor's name on it and the anomalies
 * still going, is the window the gift is worth. It is also the only place in
 * this project where a number is set by how long people need to talk.
 */
const AFTER_NO_RESULT = 45;
/**
 * Milliseconds of simulation this process will do in one pass of the loop.
 *
 * The old cap was a tick *count*, which is the wrong unit twice over. It was too
 * low to reach 10x — thirteen ticks per pass at eight passes a second is barely
 * three times real time, so asking for ten quietly delivered three — and it was
 * also unbounded in the thing that actually matters, because thirteen ticks of a
 * four-hundred-unit battle is a much longer stall than thirteen ticks of an empty
 * map.
 *
 * A time budget bounds the stall instead, and scaling it with the requested
 * multiplier states the trade honestly: at 1x almost all of each pass goes to
 * sending frames, because someone is watching this properly; at 10x most of it
 * goes to the war, because 10x exists to get past a part of the match nobody
 * wants to watch at all. Viewers still get a picture at every speed — it just
 * gets choppier the harder you wind it on, which is what a fast-forward looks
 * like everywhere else.
 */
const tickBudgetMs = (speed) => Math.min(30, 8 + speed * 2.2);

globalThis.localStorage ??= {
  getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {},
};

/** Read one variable out of `.env.local` without pulling in a dotenv dependency. */
function readEnvLocal(name) {
  if (process.env[name]) return process.env[name];
  try {
    const text = readFileSync(resolve(root, '.env.local'), 'utf8');
    for (const line of text.split('\n')) {
      const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
      if (match && match[1] === name) return match[2].replace(/^["']|["']$/g, '');
    }
  } catch {
    // No file, no key, local doctrine. Not an error.
  }
  return '';
}

// --- Load the simulation ----------------------------------------------------

/*
 * A canvas that remembers nothing, for the sprite work that happens mid-match.
 *
 * The renderer is stubbed away wholesale, but a few things rasterise on demand
 * from inside the simulation rather than inside the bake: a crater's monument
 * plate is built when an orbital strike lands, and `StencilCache` bakes a
 * nameplate the first time a machine wears one. Those reach `document` and
 * there is no document here.
 *
 * Without this the *first orbital strike gift of the match killed the server* —
 * an unhandled `document is not defined` out of `OrbitalStrikeDirector.onImpact`
 * took the whole process down, and with it the one simulation. Every page then
 * fell back to running its own private war, which looks exactly like the pages
 * having desynced from each other. The headless probes that touch these paths
 * have always installed this; this process never did.
 */
installDomStub();

const vite = await createVite({
  root,
  logLevel: 'error',
  server: { middlewareMode: true, hmr: false },
  resolve: { alias: { 'pixi.js': resolve(tools, 'pixi-stub.js') } },
  plugins: [{
    name: 'headless-stubs',
    enforce: 'pre',
    resolveId: (id) => (/(^|[\\/])render[\\/]SpriteLibrary(\.ts)?$/.test(id)
      ? resolve(tools, 'sprites-stub.js') : null),
  }],
});
const load = (p) => vite.ssrLoadModule(p);

const [{ World }, { AIController }, { PROFILES }, { generateMap }, { resolveMapPlan },
  { seedBases, seedOutposts }, config, deepseek] = await Promise.all([
    load('/src/systems/World.ts'),
    load('/src/ai/AIController.ts'),
    load('/src/ai/Profiles.ts'),
    load('/src/map/MapGenerator.ts'),
    load('/src/map/PlanSource.ts'),
    load('/src/systems/Bootstrap.ts'),
    load('/src/core/Config.ts'),
    load('/src/ai/DeepSeekAdvisor.ts'),
  ]);
const { REPLAY_REAL_SECONDS } = await load('/src/spectate/ReplayRamp.ts');
const { SAUCER_MODES } = await load('/src/entities/Saucer.ts');
const { SpriteLibrary } = await load('/src/render/SpriteLibrary.ts');
const { TerrainRenderer } = await load('/src/render/TerrainRenderer.ts');
const { LiveFeed } = await load('/src/live/LiveFeed.ts');
const { LiveReinforcements } = await load('/src/live/LiveReinforcements.ts');
const { HordeRelease } = await load('/src/live/HordeRelease.ts');
const { MusterRelease } = await load('/src/live/MusterRelease.ts');
const { SetPieceDirector } = await load('/src/systems/SetPiece.ts');
const { OrbitalStrikeDirector } = await load('/src/systems/OrbitalStrike.ts');
const { WorldEndDirector } = await load('/src/systems/WorldEnd.ts');
const { SkybridgeDirector } = await load('/src/systems/Skybridge.ts');

const sprites = await SpriteLibrary.bake(0, () => {});
const DT = config.SIM_DT ?? 1 / 30;
const SPEED_MODES = config.SPEED_MODES;

/**
 * One temperature, both generals. See the note in `boot.ts`: the hotter general
 * is simply the worse general, and for a long time BRAVO's was the cooler one.
 */
const ADVISOR_TEMPERATURE = 1.2;
const DEEPSEEK_KEY = readEnvLocal('DEEPSEEK_API_KEY');
const advisorEnabled = ADVISOR !== 'local' && DEEPSEEK_KEY !== '';

/**
 * The strike department's own model call.
 *
 * A separate, much cheaper conversation from the general's: it is asked what the
 * next warheads should favour, roughly once a minute, and its answer only nudges
 * target ranking. Everything it could decide has a local answer already, so a
 * missing key or a dead network costs nothing.
 */
function makeStrikeAdvisor() {
  if (!advisorEnabled) return undefined;
  const transport = deepseek.createDeepSeekTransport({
    endpoint: 'https://api.deepseek.com/chat/completions',
    apiKey: DEEPSEEK_KEY,
    temperature: 1.0,
  });
  return (prompt) => transport(prompt, undefined).catch(() => null);
}

function makeAdvisor(label) {
  if (!advisorEnabled) return undefined;
  return deepseek.createDeepSeekAdvisor(label, {
    // Straight to the API. The dev server's proxy existed to keep the key out of
    // a browser bundle; there is no browser in this path.
    endpoint: 'https://api.deepseek.com/chat/completions',
    apiKey: DEEPSEEK_KEY,
    temperature: ADVISOR_TEMPERATURE,
  });
}

/*
 * Wire precision. Declared here because the opening match is built — and
 * therefore described — before the snapshot section is reached.
 */
const round1 = (n) => Math.round(n * 10) / 10;
const round2 = (n) => Math.round(n * 100) / 100;
const round3 = (n) => Math.round(n * 1000) / 1000;

// --- The world ---------------------------------------------------------------

/** Connected pages. Declared before the first match, which broadcasts on start. */
const clients = new Set();

let match = null;
let world = null;
let agents = [];
let feed = null;
/** The marching-tide scheduler for the current match. See `HordeRelease`. */
let horde = null;
/** The muster scheduler. Same arrangement, opposite ceremony. See `MusterRelease`. */
let muster = null;
/** The mothership crossing. A prop with a global lock. See `SetPieceDirector`. */
let crossing = null;
/**
 * The end of the world. See `WorldEnd`.
 *
 * The one director whose clock is wall-time rather than simulation time, and the
 * one that survives the simulation stopping: the match is over from the moment
 * the wave passes, and the nineteen seconds after that are the product. So it is
 * advanced outside the fixed-step loop, below.
 */
let worldEnd = null;
/**
 * Gifts that arrived while the map was being annihilated.
 *
 * Nothing resolves onto a dying world, so everything bought during the most
 * watched thirty seconds of the show is credited on screen by name and carried
 * here. `startMatch` pays them out into the next one. Never silently swallow a
 * gift somebody paid for.
 */
let carriedGifts = [];

/** The orbital strike: reticle, countdown, impact. See `OrbitalStrikeDirector`. */
let orbital = null;
/** Three-wave 5,500-coin operation; its clock is authoritative and wall-time. */
let skybridge = null;
/** How high a craft leaves its bay, matching `Game`. */
const BAY_DROP_ALTITUDE = 46;
let running = true;
let speedIndex = 0;
let autoNext = true;
let settledAt = null;

/*
 * ## Instant replay, decided here
 *
 * The replay used to be a page's own idea. Every page ranked cues off its own
 * tape, held its own cooldown and cut when it felt like it, so one battle
 * produced a replay on `/live` and none on `/admin`, at times neither page
 * agreed on. The choice belongs where the war is.
 *
 * Only the cue is sent. Each page keeps a tape of the last ten seconds it
 * reconstructed from the snapshots, so it cuts its own clip from footage it
 * already has.
 *
 * The world holds still for the length of the playback. Without that the war
 * runs on for the fourteen seconds the audience spends looking at the past,
 * and the return to live is a lurch forward — which, from the operator's seat
 * with the speed turned up, is exactly the "it rolled seconds back" that made
 * replays feel broken.
 */
const REPLAY_SELECTION_SECONDS = 2;
const REPLAY_COOLDOWN_SECONDS = 30;
/**
 * How long a page spends on a replay, read from the edit itself.
 *
 * Imported rather than written down again. It was written down again once —
 * fourteen seconds here, a formula over two constants in the player — and when
 * the player's timing changed this number did not, so the server released the
 * war several seconds before the pages had finished looking at the past and the
 * return to live was a lurch. See `ReplayRamp`.
 */
const REPLAY_PLAYBACK_SECONDS = REPLAY_REAL_SECONDS;
/** A beat either side, for the wire and for the broadcast's curtain. */
const REPLAY_SLACK_SECONDS = 0.6;

let pendingReplay = null;
let replayCooldownUntil = 0;
/** Wall-clock ms the current playback ends, or null when the war is live. */
let replayHoldUntil = null;
/** Whether a gift source — TikTok or the test generator — is attached. */
let giftSource = false;
/** Whether this match's apocalypse has been announced to the pages. */
let endAnnounced = false;

function applySpeed() {
  const mode = SPEED_MODES[speedIndex] ?? SPEED_MODES[0];
  for (const agent of agents) {
    // The advisor interval is wall-clock seconds converted to simulation
    // seconds, so fast-forwarding does not multiply the API bill by the
    // multiplier — which is money spent on the part of the match nobody is
    // watching closely enough to have wanted it sped up.
    agent.setAdvisorInterval(
      mode.advisorRealSeconds === null ? null : mode.advisorRealSeconds * mode.speed,
    );
  }
}

function startMatch(seed, matchId, size) {
  /*
   * Whatever the outgoing world owed, before it is thrown away.
   *
   * `feed` is about to be replaced, and its carried list is a set of promises to
   * people who spent money. Taking them here rather than at the end is the only
   * ordering that survives an operator restarting mid-apocalypse.
   */
  if (feed) carriedGifts = carriedGifts.concat(feed.takeCarried());
  if (Number.isFinite(size) && size >= 64 && size <= 448) mapSize = Math.round(size);
  const plan = resolveMapPlan(seed);
  const map = generateMap({ size: mapSize, seed, plan: plan.plan, source: plan.source });
  world = new World(map, sprites, new TerrainRenderer(map, sprites), seed);

  // Same seed-driven doctrine flip the page used, so a seed still reproduces.
  const flip = ((seed >>> 3) & 1) === 1;
  const profiles = flip ? [PROFILES[1], PROFILES[0]] : [PROFILES[0], PROFILES[1]];
  agents = [
    new AIController(world, 0, profiles[0], seed + 11, makeAdvisor('ALPHA'), makeStrikeAdvisor()),
    new AIController(world, 1, profiles[1], seed + 29, makeAdvisor('BRAVO'), makeStrikeAdvisor()),
  ];
  seedBases(world);
  seedOutposts(world);
  world.analyseTerrain();
  applySpeed();

  const reinforcements = new LiveReinforcements(world);
  /*
   * The march scheduler runs here, in the world that actually places bodies.
   *
   * Every page watching gets the count over the wire rather than deriving it —
   * see `SideState.horde`. A number that is a literal promise to somebody who
   * paid is not a thing to reconstruct optimistically on a client.
   */
  horde = new HordeRelease(
    world,
    (team, slot, donor) => reinforcements.deployMarcher(team, slot, donor),
    (team, _rank, landed) => {
      const front = horde.frontFor(team);
      if (!front) return;
      world.effects.spawnBootFall(front.gx, front.gy, landed);
      world.camera.reportImpact(front.gx, front.gy, 1.6 + landed * 0.3);
    },
    (team, _donor, merged) => {
      const front = horde.frontFor(team);
      if (front && !merged) world.strikeIncoming(team, front.gx, front.gy, 'gift');
    },
  );
  /*
   * The muster runs here for the same reason the march does.
   *
   * Both of its numbers are promises: `stood` is what somebody paid for, and
   * `lost` is the count of this side's dead that the whole tier rests on being
   * true. A page that joined the broadcast twenty minutes in has watched a
   * fraction of the deaths, so neither number is a thing to let a client work
   * out for itself — see `SideState.muster`.
   *
   * The bell and the audio duck are deliberately *not* here. They are the one
   * part of the ceremony that belongs to whoever is listening, so each page
   * fires its own from the report arriving rather than being told to.
   */
  muster = new MusterRelease(
    world,
    (team, from) => reinforcements.muster(team, from),
    (team, gx, gy) => { world.camera.reportImpact(gx, gy, 0.9); void team; },
    (team) => {
      const front = muster.frontFor(team) ?? world.homePosition(team);
      world.strikeIncoming(team, front.gx, front.gy, 'gift');
    },
  );
  /*
   * The crossing runs here, in the world that actually darkens the sky.
   *
   * The eclipse's level and the hull's phase both travel on the wire because
   * every page must be at the same point of the same darkening — two views a
   * second apart on a map-wide light change reads as a rendering fault rather
   * than as one enormous thing passing overhead.
   */
  crossing = new SetPieceDirector(
    (team) => reinforcements.deployFromSky(team, 'heavyBomber', BAY_DROP_ALTITUDE),
    (team) => {
      const home = world.homePosition(team);
      world.strikeIncoming(team, home.gx, home.gy, 'gift');
    },
  );
  /*
   * The orbital strike runs here too, and for the sharpest reason of any of
   * them: its countdown is five seconds of digits on screen. Two views running
   * their own clocks would be showing different numbers over the same circle.
   */
  orbital = new OrbitalStrikeDirector(
    (team) => world.aimStrike(team),
    (team, gx, gy) => reinforcements.strikeAt(team, 'orbitalStrike', gx, gy),
    (munitionId) => world.resolveStrike(munitionId),
    (result) => {
      world.setCrater(result.gx, result.gy, result.team, result.donor, 1,
        Math.max(0, result.kills));
      world.camera.reportImpact(result.gx, result.gy, 16);
    },
    (team) => {
      const at = world.aimStrike(team);
      if (at) world.strikeIncoming(team, at.gx, at.gy, 'orbital');
    },
  );
  /*
   * And the apocalypse, which is not a weapon and does not go through the strike
   * path.
   *
   * The same director and the same five callbacks the page wires in
   * `Game.makeWorldEndDirector`, because one of these two is authoritative for a
   * match four pages are watching and they have to agree exactly. The difference
   * is what is missing: this side annihilates and terminates the match, and
   * draws none of it — the shadows, the debris, the wasteland and the anomalies
   * are reconstructed by each page from the radius and the seed.
   */
  const centre = () => world.map.size / 2;
  worldEnd = new WorldEndDirector(
    () => ({ gx: centre(), gy: centre(), size: world.map.size }),
    (run) => {
      // The lock is taken: cancel everything else in flight, on every page.
      if (replayHoldUntil !== null && clients) broadcast({ type: 'replayEnd' });
      pendingReplay = null;
      replayHoldUntil = null;
      world.strike = null;
      world.spotlight = null;
      /*
       * Every other scheduler, stopped.
       *
       * Each of these puts bodies on the map on its own cadence and none goes
       * through the gift queue that `feed.locked` drains, so without this a
       * march keeps releasing ranks and a crossing keeps opening bays over a
       * world being annihilated.
       */
      horde?.clear();
      muster?.clear();
      crossing?.clear();
      orbital?.clear();
      skybridge?.clear();
      console.log(`[world] match ${match.matchId} — NUKE authorized by ${run.donor}`);
    },
    () => {
      world.camera.reportImpact(centre(), centre(), 40);
      // Nothing may be built or buffed from here on. At the flash rather than at
      // the end of the wave, so a build cannot complete during the half second
      // the shockwave takes to leave the epicentre.
      world.haltProduction();
      world.buffs.cancelAll();
    },
    (radius) => world.annihilate(centre(), centre(), radius),
    () => {
      /*
       * The ring has passed the last corner. Prove it, on the authoritative
       * world, before the audience is told anything.
       *
       * The match is terminated *here* rather than at the result card thirteen
       * seconds later: the world died when the ring reached the corner, and
       * dating it from the card would leave a window where the board is empty,
       * both headquarters are gone, and the ordinary victory check is still
       * eligible to award somebody the win.
       */
      world.scourEverything();
      world.terminateWithNoResult();
      const problems = world.auditAnnihilation();
      if (problems.length === 0) {
        console.log(`[world] match ${match.matchId} annihilated — `
          + `nothing alive, ${world.conversion.audit().total} tiles converted, NO RESULT`);
      } else {
        console.error(`[world] match ${match.matchId} DID NOT FULLY END: `
          + problems.join('; '));
      }
    },
    // The card. The match has been over since the ring reached the corner.
    () => {},
  );

  skybridge = new SkybridgeDirector(world);

  feed = new LiveFeed(
    (team, unitId, sender, hero) => reinforcements.deploy(team, unitId, hero, null, sender),
    (team, unitId, sender) => (unitId === 'orbitalStrike'
      ? orbital.request(team, sender) || true
      : reinforcements.strike(team, unitId, sender)),
    (team, coins) => world.economy.refund(team, coins),
    (team, buff, sender, repeatCount) => world.buffs.grant(team, buff, sender, repeatCount),
    (team, count, sender) => horde.request(team, count, sender),
    (team, count, sender) => muster.request(team, count, sender),
    (team, sender) => crossing.request(team, sender),
    (team, sender) => worldEnd.request(sender, team, world.elapsed),
    (team, sender) => world.spawnCapitalShip(team, sender) !== null,
    (team, sender) => skybridge.request(team, sender),
    (team, sender) => world.spawnSaucer(team, sender) !== null,
    (team, sender) => world.blackout.request(team, sender, world),
  );
  // Nothing resolves onto a map that is being annihilated. See `LiveFeed`.
  feed.locked = () => worldEnd !== null && worldEnd.active;
  // An unrecognised gift reinforces whichever army is currently smaller.
  feed.smallerSide = () => (world.unitCount(0) <= world.unitCount(1) ? 0 : 1);

  match = {
    matchId, seed, mapSize,
    prompt: plan.plan.summary ?? '',
    // Epoch milliseconds, which is what a page joining late needs in order to
    // simulate forward to where everyone else already is. Its absence is why
    // every page silently fell back to a random seed of its own.
    startedAt: Date.now(),
  };
  settledAt = null;
  endAnnounced = false;
  /*
   * A new world means a new tape; the old subscription died with the old world.
   *
   * Release any replay first. The operator can restart mid-playback, and a page
   * left holding a clip would have no `replayEnd` coming — the hold it was
   * waiting on belongs to a world that no longer exists.
   */
  if (replayHoldUntil !== null && clients) broadcast({ type: 'replayEnd' });
  pendingReplay = null;
  replayHoldUntil = null;
  replayCooldownUntil = 0;
  world.replay.subscribe((cue) => queueReplay(cue));

  /*
   * Pay out whatever the last world owed.
   *
   * Gifts bought during the apocalypse were credited on screen and deliberately
   * not resolved — nothing lands on a map that is being annihilated. They are
   * re-entered here, through the ordinary feed, so they are rate-limited,
   * capped and logged exactly like a fresh one. A second NUKE among them can
   * therefore end this world too, which is what its donor paid for.
   */
  const owed = carriedGifts;
  carriedGifts = [];
  for (const gift of owed) {
    feed.accept({
      kind: 'gift', team: gift.team, giftName: gift.gift.name,
      coins: gift.gift.coins, count: 1, sender: gift.sender, at: Date.now(),
    });
  }
  if (owed.length > 0) console.log(`[world] ${owed.length} carried gift(s) paid into match ${matchId}`);

  console.log(`[world] match ${matchId} — seed ${seed}`);
  // Guarded: the first match is built before the socket server exists.
  if (clients) broadcast({ type: 'match', match: matchInfo() });
}

/** How long this match's hold is, which depends on how it ended. */
function holdSeconds() {
  return world.outcome === 'no-result' ? AFTER_NO_RESULT : BETWEEN_MATCHES;
}

function matchInfo() {
  return {
    matchId: match.matchId,
    seed: match.seed,
    mapSize: match.mapSize,
    prompt: match.prompt,
    startedAt: match.startedAt,
    elapsed: round2(world.elapsed),
    winner: world.winner,
    // Sent rather than inferred: `winner === null` now means either "running"
    // or "terminated with no result", and a page guessing between those two puts
    // the wrong card on screen. See `MatchOutcome`.
    outcome: world.outcome,
    nextIn: settledAt === null ? null
      : Math.max(0, Math.ceil(holdSeconds() - (Date.now() - settledAt) / 1000)),
    running,
    speedIndex,
    /*
     * How many pages are on this world.
     *
     * On the wire because the number is only knowable here — a page can see its
     * own connection and nothing else — and because "am I the only one watching"
     * is the question that explains why the war pauses the moment you close the
     * tab. The operator station shows it; see `ControlPanel`.
     */
    viewers: clients.size,
  };
}

startMatch((Math.random() * 0xffffffff) >>> 0, 1);

// --- Snapshots ---------------------------------------------------------------

/*
 * Definition names are interned.
 *
 * A hundred riflemen would otherwise carry a hundred copies of the string. The
 * table only grows, and a client that has seen it once keeps it for the match.
 */
const defIndex = new Map();
let defs = [];

function internDef(id) {
  let index = defIndex.get(id);
  if (index === undefined) {
    index = defs.length;
    defIndex.set(id, index);
    defs = [...defs, id];
  }
  return index;
}

/** Assigned ids per operation. The overlay draws forty dots; forty is enough. */
const MEMBER_SAMPLE = 40;

function snapshot() {
  /*
   * Donor handles are interned per snapshot, unlike definitions.
   *
   * One viewer buying a horde puts their handle on forty living units, so the
   * string itself must not ride on every row — that would cost more than the
   * position data beside it. But this table is rebuilt each time rather than
   * grown like `defs`, because donors are unbounded: a stream running for a day
   * meets thousands of them, and a table that only grows would end up sending
   * every handle that had ever bought anything on every snapshot forever. Built
   * from the living, it is bounded by the army. See `EntityRow.boughtBy`.
   */
  const donorIndex = new Map();
  const donors = [];
  const internDonor = (name) => {
    if (!name) return 0;
    const seen = donorIndex.get(name);
    if (seen !== undefined) return seen;
    donors.push(name);
    const index = donors.length;
    donorIndex.set(name, index);
    return index;
  };

  const units = [];
  const heroes = [];
  const structures = [];
  const producers = [];
  const ops = [];

  for (const team of [0, 1]) {
    for (const unit of world.unitsOf(team)) {
      if (!unit.alive) continue;
      units.push([
        unit.id, internDef(unit.def.id), team,
        round1(unit.gx), round1(unit.gy), round2(unit.facing),
        round2(unit.hp / unit.maxHp), unit.state | 0,
        round2(unit.z),
        // Only so the client can draw the shot. It resolves the id itself.
        unit.target && unit.target.alive ? unit.target.id : 0,
        unit.giftedUntil > world.elapsed ? 1 : 0,
        // Only paid for while it is actually shut down. See `UnitRow.disabled`.
        unit.disabledFor > 0 ? round2(unit.disabledFor) : 0,
        // A tank's gun is not its hull. Appended for wire compatibility; pages
        // that predate it continue reading the first twelve fields unchanged.
        round2(unit.aimFacing),
        // And who paid for it, which outlives the badge above. The broadcast
        // camera reads this one. See `SimEntity.boughtBy`.
        internDonor(unit.boughtBy),
        // Permanently ruined by a BLACKOUT pulse, and never sent back to 0.
        unit.isFried ? 1 : 0,
        // Tactical retreat cover. The page reconstructs the pooled smoke bank
        // from the transition; the remaining clock is the only fact it needs.
        unit.screenedFor > 0 ? round2(unit.screenedFor) : 0,
      ]);
      const hero = unit.hero;
      if (hero) {
        heroes.push([
          unit.id, hero.kind, hero.donor, hero.serial, round2(hero.spawnedAt),
          hero.kills, round1(hero.damage), hero.structures,
          // What the golden tank's kills have paid. See `World.payMidas`.
          hero.bounty ?? 0,
        ]);
      }
    }
    for (const s of world.structuresOf(team)) {
      if (!s.alive) continue;
      structures.push([
        s.id, internDef(s.def.id), team,
        s.gx, s.gy, round2(s.hp / s.maxHp), round2(s.buildProgress), s.state | 0,
        // A fried building never produces again; a page that could not see this
        // would draw a working factory that builds nothing. See `StructureRow`.
        s.isFried ? 1 : 0,
      ]);
      const producer = world.production.producerView(s);
      if (producer) {
        producers.push([
          producer.producerId, producer.team,
          producer.operational ? 1 : 0, producer.active ? 1 : 0,
          producer.queueDepth, round2(producer.progress),
          producer.unitId === null ? -1 : internDef(producer.unitId),
        ]);
      }
    }
    for (const op of agents[team].officers.live) {
      const members = [];
      for (const id of op.members) {
        if (members.length >= MEMBER_SAMPLE) break;
        members.push(id);
      }
      ops.push({
        team,
        kind: op.kind | 0,
        state: op.state | 0,
        gx: round1(op.gx), gy: round1(op.gy),
        stageX: round1(op.stageX), stageY: round1(op.stageY),
        isStatic: op.isStatic,
        wanted: op.wanted,
        name: op.name,
        rationale: op.rationale,
        members,
        size: op.members.size,
      });
    }
  }

  const sides = [0, 1].map((team) => {
    const snap = agents[team].snapshot();
    const ledger = world.economy.ledger(team);
    const research = world.research.snapshot(team);
    return {
      coins: Math.round(ledger.coins),
      income: round1(ledger.income),
      earned: Math.round(ledger.earned),
      spent: Math.round(ledger.spent),
      rigs: ledger.rigs,
      units: world.unitCount(team),
      structures: world.structureCount(team),
      tier: world.techTier(team),
      doctrine: [
        snap.points.attack, snap.points.defence, snap.points.research, snap.points.economy,
      ],
      rationale: snap.rationale,
      advisorRound: snap.advisorRound,
      play: snap.operation ?? null,
      posture: snap.posture ?? '',
      wave: snap.wave,
      armySize: snap.armySize,
      attackers: snap.attackers,
      target: snap.target,
      stance: snap.stance,
      attackPattern: snap.attackPattern,
      research: {
        points: round1(research.points),
        spent: Math.round(research.spent),
        yieldPerSecond: round2(research.yieldPerSecond),
        completed: [...research.completed],
        current: research.current ? research.current.id : null,
        progress: round2(research.progress),
      },
      outposts: world.outpostsHeld(team),
      buffs: world.buffs.list(team).map((b) => ({
        kind: b.kind, label: b.label,
        remaining: round1(b.remaining), donor: b.donor,
        age: round2(b.age ?? 0), contributorCount: b.contributorCount ?? 1,
      })),
      horde: horde?.reportFor(team) ?? null,
      muster: muster?.reportFor(team) ?? null,
      /*
       * This side's real running loss total, streamed whether or not a muster
       * is on.
       *
       * Sent unconditionally because it is not the muster's number — it is the
       * match's, and a page needs it correct at the moment a gift arrives
       * rather than starting to count from whenever it happened to connect.
       */
      lost: world.losses.lostBy(team),
    };
  });

  const outposts = world.outposts.map((o) => [
    o.gx, o.gy, o.owner === null ? -1 : o.owner, round2(o.control), o.kind,
  ]);

  const kills = world.killFeed.slice(-8).map((k) => [
    k.victim, k.victimTeam, k.killer, k.killerTeam, round2(k.at),
  ]);
  const heroEvents = world.heroes.recent(24).map((event) => [
    event.seq, event.type, round2(event.at), event.team,
    event.entityId, event.heroKind, event.donor, event.serial,
    event.kills, round1(event.damage), event.structures, round1(event.survival),
  ]);
  const buffEvents = world.buffs.recentAnnouncements(8).map((event) => [
    event.seq, event.kind, event.team, event.donor, round2(event.at),
    round1(event.remaining), round1(event.added),
    event.extended ? 1 : 0, event.maxed ? 1 : 0, event.maxHeld ? 1 : 0,
    event.contributorCount, event.repeatCount,
  ]);
  // Match ProductionSystem's bounded history so one pathological 40-line
  // completion tick still reaches every viewer rather than dropping its first
  // eight exits before the next 15 Hz snapshot.
  const productionEvents = world.production.events
    .filter((event) => world.elapsed - event.at <= 2)
    .slice(-64).map((event) => [
    event.seq, round2(event.at), event.team, event.producerId,
    event.entityId, internDef(event.unitId), event.overclockRunId,
  ]);
  const overclockRuns = world.production.overclockReports().map((run) => [
    run.runId, run.team, round2(run.startedAt),
    run.endedAt === null ? null : round2(run.endedAt),
    run.active ? 1 : 0, run.latestDonor, run.contributorCount,
    run.unitsDeployed, round1(run.savedBuildSeconds),
    run.breakdown.map((entry) => [internDef(entry.unitId), entry.count]),
    // Units the run loaded into the queues itself. See `FLOOD_DEPTH`.
    run.granted,
  ]);

  /*
   * Fresh only: a page joining now must not play a ceremony for men who stood
   * up before it existed.
   *
   * There used to be a second list here — bodies a craft took, which had to be
   * streamed because the effect depended on *who killed whom* and attribution
   * exists only in the world that ran the combat. The UFO captures the living
   * instead, and a captive is an ordinary suspended unit rather than a death
   * with a special animation, so there is nothing left to send. See `Saucer`.
   */
  const risen = world.musterRises
    .filter((r) => world.elapsed - r.at <= 2)
    .map((r) => [r.id, round1(r.gx), round1(r.gy), round2(r.at)]);

  /*
   * The saucers' holds. See `WorldSnapshot.saucers`.
   *
   * Two per side at most, and each captive is an integer and a short name, so a
   * pair of full ships is twenty-four small pairs — well under the cost of the
   * unit rows they replace, because a captured unit stops being streamed as a
   * unit the moment it is taken.
   */
  const saucers = world.saucers().map((s) => [
    s.id, SAUCER_MODES.indexOf(s.mode), s.slots, round1(s.escapeLeft),
    s.laserKills, s.donor,
    s.captives.map((c) => [c.kind, c.name]),
  ]);

  // Standing landmarks, sent whole. See `WorldSnapshot.monuments`.
  const monuments = world.monuments.list.map((m) => [
    m.id, m.team, round1(m.gx), round1(m.gy), round2(m.facing),
    m.serial, round1(m.stoodFor), m.kills, round1(m.fellAt), m.donor,
  ]);

  /*
   * Capital ships: the two facts a unit row has no field for.
   *
   * Everything else about the ship — position, altitude, hull, alive — travels
   * as an ordinary entity, because it is one.
   */
  const capitals = world.capitalShips().map((s) => [
    s.id, s.team, Math.round(s.shield), s.escalation,
    s.kills, s.troopersLanded, s.donor,
    /*
     * And what it is doing.
     *
     * Fourteen more numbers per ship, at most two ships, fifteen times a second.
     * They buy every watching page the lance, the ground telegraph, the hangar
     * doors, the missile hatches, the drill and the tractor cone — all of it
     * drawn locally from state rather than streamed as effects. Rounding is
     * deliberate on the positions and *not* on the phase fractions: a beam a
     * frame out of step between the two halves of the broadcast is visible, and
     * a tile of aim drift is not.
     */
    s.ops.stateIndex, s.ops.beamPhaseIndex, round3(s.ops.beamPhaseAt),
    round1(s.ops.aimX), round1(s.ops.aimY), round3(s.ops.aimAngle),
    round3(s.ops.sweepAt),
    round2(s.ops.podOpen), round2(s.ops.doorOpen), round2(s.ops.troopBayOpen),
    s.ops.drilling ? 1 : 0, s.ops.tractorPhaseIndex,
    s.ops.tractorTarget?.id ?? 0, s.converted,
  ]);

  /*
   * Colossi remain ordinary unit rows, plus these three readable power phases.
   * Preserve the phase fractions closely enough that both broadcast halves
   * finish charging the crown on the same rendered frame.
   */
  const colossi = world.colossi().map((unit) => {
    const row = unit.wire;
    return [
      row[0], row[1], round3(row[2]), round1(row[3]), round1(row[4]),
      row[5], round3(row[6]), round2(row[7]), row[8], row[9], row[10],
    ];
  });
  const colossusEvents = world.colossusEvents
    .filter((event) => world.elapsed - event.at < 1.5)
    .map((event) => [
      round2(event.at), event.id, event.kind,
      round1(event.a), round1(event.b), event.c,
    ]);
  const roadTitanEvents = world.roadTitanEvents
    .filter((event) => world.elapsed - event.at < 1.5)
    .map((event) => [
      round2(event.at), event.id, event.kind,
      round1(event.a), round1(event.b), event.c,
    ]);

  /*
   * Capital events: fresh only, exactly as the abductions are.
   *
   * A page that joins now has to see the volley that is in the air, and must
   * not see the eleven that already landed.
   */
  const capitalEvents = world.capitalEvents
    .filter((e) => world.elapsed - e.at < 1.5)
    .map((e) => [round2(e.at), e.id, e.kind, round1(e.a), round1(e.b), e.c]);
  /*
   * The graves, sent whole and for good.
   *
   * Unlike the falls, which every page animates for itself from one event.
   */
  const derelicts = world.derelicts.map((d) => [
    d.team, round1(d.gx), round1(d.gy), d.kills, round1(d.at), d.variant, d.donor,
  ]);
  const capitalCalls = world.capitalCalls
    .map((c) => [c.seq, round1(c.at), c.team, c.line, c.sub]);

  const commandPlatforms = world.commandPlatforms().map((platform) => {
    const row = platform.wire;
    return [
      row[0], row[1], row[2], row[3], row[4], round2(row[5]), row[6], row[7],
      round1(row[8]), round1(row[9]), round1(row[10]),
    ];
  });
  const skybridgeCrashes = world.skybridgeCrashes.map((crash) => [
    crash.runId, crash.team, crash.donor, round1(crash.gx), round1(crash.gy),
    round1(crash.z), round2(crash.vx), round2(crash.vy), round2(crash.vz),
    round2(crash.fell), round2(crash.facing),
  ]);
  const skybridgeWrecks = world.skybridgeWrecks.map((wreck) => [
    wreck.runId, wreck.team, wreck.donor, round1(wreck.gx), round1(wreck.gy),
    round2(wreck.at), wreck.variant,
  ]);

  const sky = world.setPiece;
  const rod = world.strike;
  const end = world.worldEnd;

  const cue = world.spotlight;
  /*
   * The barrage, whole.
   *
   * Rounded like everything else on the wire, and `progress` to two places
   * because it drives a crosshair closing over a second and a half — a
   * hundredth of that is well under a frame. See `Blackout`.
   */
  const barrage = world.blackout.view;
  const blackout = barrage && {
    id: barrage.id,
    team: barrage.team,
    donor: barrage.donor,
    phase: barrage.phase,
    index: barrage.index,
    progress: round2(barrage.progress),
    ruined: barrage.ruined,
    targets: barrage.targets.map((t) => [
      round1(t.gx), round1(t.gy), Math.round(t.weight), t.ruined, t.fired ? 1 : 0,
    ]),
  };
  return {
    type: 'snapshot',
    match: matchInfo(),
    defs, donors, units, heroes, heroEvents, structures, producers, blackout,
    productionEvents, overclockRuns, buffEvents,
    ops, sides, outposts, kills, risen, saucers, monuments, capitals, colossi,
    colossusEvents, roadTitanEvents, capitalEvents, capitalCalls, derelicts,
    skybridge: world.skybridge,
    skybridgeHistory: world.skybridgeHistory,
    commandPlatforms, skybridgeCrashes, skybridgeWrecks,
    rod: rod && {
      id: rod.id, team: rod.team, donor: rod.donor,
      gx: round1(rod.gx), gy: round1(rod.gy), radius: rod.radius,
      phase: rod.phase, countdown: rod.countdown, tighten: round2(rod.tighten),
      kills: rod.kills, vehicles: rod.vehicles,
      heldAt: rod.heldAt === null ? null : round2(rod.heldAt),
      queued: rod.queued,
    },
    craters: world.craters.list.map((c) => [
      c.id, c.team, round1(c.gx), round1(c.gy), c.serial, c.kills, round1(c.fellAt), c.donor,
    ]),
    sky: sky && {
      id: sky.id, team: sky.team, donor: sky.donor,
      phase: round2(sky.phase), eclipse: round2(sky.eclipse),
      deployed: sky.deployed, baysOpened: sky.baysOpened, queued: sky.queued,
    },
    /*
     * The apocalypse: nine values for a thirty-second set piece.
     *
     * Everything a page draws — the countdown digit, the flash, the ring's
     * radius, how far the wasteland has spread, the mushroom's rise — is derived
     * from `at` alone by `runFromWire`, using the same arithmetic the director
     * ran to produce it. That is what puts four views on the same *frame* of it
     * instead of four clocks that agree to start together and drift.
     *
     * `at` is the one number in this whole snapshot that is not rounded at all.
     *
     * Every other field here is trimmed to one or two decimal places, because a
     * millimetre of a unit's position is not worth the bytes. This one is,
     * twice over. A hundredth of a second is most of a frame of an eight-second
     * countdown the entire broadcast is staring at — and, worse, rounding moves
     * the clock *across phase boundaries*: quantising to a millisecond was
     * measured putting a client one phase ahead of the server on the four
     * frames that land exactly on a boundary. An unrounded double reproduces
     * the sequence exactly, and costs about ten bytes on the rare match that
     * ends this way.
     */
    end: end && {
      id: end.id, team: end.team, donor: end.donor,
      at: end.elapsed,
      gx: round1(end.gx), gy: round1(end.gy),
      // Unrounded for the same reason `at` is: these two are what the clock is
      // multiplied by to get the ring's radius and the wasteland's, so a
      // hundredth here is a hundredth of a tile times thirty seconds. Two
      // numbers, on a snapshot that only exists while a world is ending.
      full: end.fullRadius, speed: end.speed,
      carried: end.carried,
    },
    spotlight: cue && cue.until > world.elapsed
      ? {
        gx: round1(cue.gx), gy: round1(cue.gy),
        fromX: round1(cue.fromX), fromY: round1(cue.fromY),
        team: cue.team, kind: cue.kind,
        startedAt: round2(cue.startedAt), until: round2(cue.until),
        entityId: cue.entityId,
      }
      : null,
    feed: {
      connected: giftSource,
      simulated: feed.simulated,
      totalGifts: feed.totalGifts,
      pending: feed.pendingUnits(),
      contributed: feed.contributed,
      notices: feed.notices.slice(-8).map((n) => [n.text, n.team, n.coins, n.at]),
    },
  };
}

// --- Transport ---------------------------------------------------------------

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.map': 'application/json; charset=utf-8',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml',
};

/** The three pages, and the file each one is. */
const PAGES = {
  '/': 'index.html',
  '/admin': 'admin/index.html',
  '/admin/': 'admin/index.html',
  '/live': 'live/index.html',
  '/live/': 'live/index.html',
  '/view': 'view/index.html',
  '/view/': 'view/index.html',
};

function serveStatic(url, res) {
  if (!existsSync(WEB_ROOT)) {
    res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('No build to serve. Run `npm run build` first.\n');
    return true;
  }

  const clean = url.split('?')[0];
  const page = PAGES[clean];
  // Everything else is resolved as a file, with the path normalised first so a
  // request cannot climb out of the build directory.
  const rel = page ?? normalize(clean).replace(/^(\.\.[/\\])+/, '').replace(/^[/\\]+/, '');
  const file = join(WEB_ROOT, rel);
  if (!file.startsWith(WEB_ROOT) || !existsSync(file) || !statSync(file).isFile()) return false;

  /*
   * Only content-hashed files may be cached forever.
   *
   * Vite renames `/assets/*` whenever their contents change, so a browser
   * holding one for a year is holding the right one. Everything else — the
   * pages, the gift art, the cursors — keeps its name across edits, and telling
   * a browser that `gifts/heartme.png` is immutable means it will still be
   * showing last week's version long after the file was replaced. That is
   * exactly what happened to the gift icons: they were fixed on disk and in the
   * build, and every browser that had seen the old ones kept them.
   */
  const hashed = clean.startsWith('/assets/');
  res.writeHead(200, {
    'Content-Type': MIME[extname(file)] ?? 'application/octet-stream',
    'Cache-Control': hashed
      ? 'public, max-age=31536000, immutable'
      : 'no-cache',
  });
  res.end(readFileSync(file));
  return true;
}

const http = createServer((req, res) => {
  const url = req.url ?? '/';
  if (url.startsWith('/live/match')) {
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-store',
    });
    res.end(JSON.stringify(matchInfo()));
    return;
  }
  if (serveStatic(url, res)) return;
  res.writeHead(404).end('not found');
});

const wss = new WebSocketServer({ server: http, path: '/live/world' });

function broadcast(message) {
  const frame = JSON.stringify(message);
  // Characters, not bytes — close enough for a wire that is almost all digits,
  // and it avoids encoding the frame a second time just to weigh it.
  sentChars += frame.length;
  for (const client of clients) {
    if (client.readyState === 1) {
      try { client.send(frame); } catch { clients.delete(client); }
    }
  }
}

wss.on('connection', (socket) => {
  clients.add(socket);
  console.log(`[world] a page connected — ${clients.size} watching`
    + (clients.size === 1 ? ', the war resumes' : ''));
  // Straight away: which match, and the current state of it.
  socket.send(JSON.stringify({ type: 'match', match: matchInfo() }));
  socket.send(JSON.stringify(snapshot()));

  socket.on('message', (raw) => {
    let message;
    try { message = JSON.parse(String(raw)); } catch { return; }

    /*
     * Operator controls are gated; gifts are not.
     *
     * A gift is what the audience is *for* — it has to work for anyone watching.
     * Restarting the match or changing its speed is the operator's, and on a
     * publicly reachable address it needs to stay that way.
     */
    const OPERATOR = ['nextMatch', 'setRunning', 'setSpeed', 'setAutoNext', 'forceReplay'];
    if (CONTROL_KEY && OPERATOR.includes(message.type) && message.key !== CONTROL_KEY) {
      console.log(`[world] refused ${message.type}: bad or missing key`);
      return;
    }

    if (message.type === 'gift') {
      // Intent only — the world decides what a gift becomes, and the queue in
      // `LiveFeed` decides when. A client cannot spawn anything directly.
      feed.accept({
        kind: 'gift',
        team: message.team === 1 ? 1 : 0,
        giftName: String(message.giftName ?? 'Gift'),
        coins: Number(message.coins ?? 1),
        count: Number(message.count ?? 1),
        sender: String(message.sender ?? 'someone'),
        at: Date.now(),
        simulated: message.simulated === true,
      });
    } else if (message.type === 'forceReplay') {
      // Framed on the hottest fight there is, so the manual cut has something
      // worth looking at. Outranks anything the war raises on its own.
      if (replayHoldUntil === null) {
        /*
         * The best real kill of the last half minute, or nothing.
         *
         * It used to synthesise a cue over the busiest patch of ground, which
         * produced exactly the replay this rewrite deleted: a crowd, no killer,
         * and a caption that counted bodies. There is no way to manufacture a
         * killing blow that did not happen, and refusing is the honest answer.
         */
        const cue = world.replay.bestRecent(world.elapsed, 30);
        if (cue) {
          pendingReplay = null;
          replayCooldownUntil = 0;
          startReplay(cue);
          console.log(`[world] manual replay for every page — ${cue.label}`);
        } else {
          console.log('[world] manual replay asked for, nothing worth showing');
        }
      }
    } else if (message.type === 'nextMatch') {
      // An operator restarting from the settings panel may name the seed and the
      // battlefield size. Both are the world's, so both change here and reach
      // every page, rather than one page quietly running something else.
      const asked = Number(message.seed);
      const seed = Number.isFinite(asked) ? asked >>> 0 : (Math.random() * 0xffffffff) >>> 0;
      startMatch(seed, match.matchId + 1, Number(message.mapSize));
    } else if (message.type === 'setRunning') {
      running = message.running !== false;
      console.log(`[world] ${running ? 'resumed' : 'paused'} by a client`);
      broadcast({ type: 'match', match: matchInfo() });
    } else if (message.type === 'setSpeed') {
      const next = Number(message.speedIndex);
      if (Number.isInteger(next) && next >= 0 && next < SPEED_MODES.length) {
        speedIndex = next;
        applySpeed();
        console.log(`[world] speed ${SPEED_MODES[speedIndex].label} by a client`);
        // Straight back out, so every page's switch moves together rather than
        // waiting up to a snapshot interval to notice.
        broadcast({ type: 'match', match: matchInfo() });
      }
    } else if (message.type === 'setAutoNext') {
      autoNext = message.autoNext !== false;
    }
  });

  socket.on('close', () => {
    clients.delete(socket);
    console.log(`[world] a page disconnected — ${clients.size} watching`
      + (clients.size === 0 ? ', the war pauses' : ''));
  });
});

http.listen(PORT, () => {
  const addresses = Object.values(networkInterfaces()).flat()
    .filter((n) => n && n.family === 'IPv4' && !n.internal)
    .map((n) => n.address);
  console.log(`[world] http://localhost:${PORT}/  ·  /admin  ·  /live`);
  for (const address of addresses) {
    console.log(`[world] http://${address}:${PORT}/   (from another machine on this network)`);
  }
  if (!existsSync(WEB_ROOT)) {
    console.log('[world] no dist/ — run `npm run build` to serve the pages from here');
  }
  console.log(CONTROL_KEY
    ? '[world] operator controls require ?key='
    : '[world] operator controls are OPEN to anyone who can reach this port');
  console.log(`[world] ${SNAPSHOT_HZ} snapshots/s, simulation at ${Math.round(1 / DT)} Hz`);
  console.log(advisorEnabled
    ? '[world] DeepSeek advisor attached — both generals, one temperature'
    : '[world] no advisor — local doctrine (set DEEPSEEK_API_KEY in .env.local)');
  if (!SIMULATE && !USER && !TIKTOK_SELFTEST) {
    console.log('[world] no gift source — pass --simulate or --user');
  }
});

// --- The loop ----------------------------------------------------------------

/*
 * Fixed-step, wall-clock paced.
 *
 * The same accumulator the browser used: a slow tick slows the picture, never the
 * physics, so the world advances at the same rate for every viewer regardless of
 * how loaded this process is. The speed multiplier scales how much time is fed
 * in, never the size of a step.
 */
let last = Date.now();
let accumulator = 0;
let sinceSnapshot = 0;

/*
 * Loop health, reported every ten seconds.
 *
 * A broadcast server that quietly falls behind looks exactly like a broadcast
 * server that is fine — the war still advances, because the accumulator feeds
 * whatever time has passed into the next batch of ticks, but the *picture* every
 * viewer gets is only refreshed as often as the loop comes round. That is a
 * failure nobody would ever notice without a number for it.
 */
let loopIterations = 0;
let sentSnapshots = 0;
let simTicks = 0;
let simTickMs = 0;
let statsAt = Date.now();
/**
 * How often the console says what is going on.
 *
 * Five seconds rather than ten. The line is the only thing an operator has to
 * tell a paused world from a running one, and ten seconds is long enough to
 * close the last page, look at the console, and see a line claiming the war is
 * running because it was written before the page closed.
 */
const HEARTBEAT_MS = 5_000;

/** `mm:ss` of simulated time, for the heartbeat. */
function clock(seconds) {
  const m = Math.floor(seconds / 60);
  const sec = Math.floor(seconds % 60);
  return `${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}
/** Last known viewer state, so the idle transition is logged once. */
let wasWatching = true;
/** Ticks that threw. Reported in the health line so it cannot pass unnoticed. */
let tickErrors = 0;

/**
 * Keep the best cue for a moment rather than cutting to the first.
 *
 * Cues arrive as things die, and the first is rarely the one worth showing: a
 * kill streak lands before the wave wipe it belongs to. Waiting a beat and
 * keeping the highest-scoring cue is what lets the collapse nobody was watching
 * win, and the wait doubles as the aftermath the tape needs anyway.
 */
function queueReplay(cue) {
  /*
   * The same refusals every page makes, made once, here.
   *
   * This used to be a lock on the apocalypse alone, and the list has grown:
   * a nuke inbound, a capital ship arriving, a prime beam mid-telegraph, a
   * headquarters about to fall. All of them are things happening *now* that
   * are worth more than anything that already happened, and all of them live in
   * `World.replayBlocked` so the broadcast and a standalone page agree.
   */
  /*
   * A UFO coming down is played every time; everything else competes.
   *
   * It skips the suppression rules, the half-minute cooldown and the ranking
   * window, and it displaces whatever was pending. See `ReplayCue.force` for
   * why this one moment is worth interrupting anything for.
   */
  const forced = cue.force === true;
  if (!forced) {
    if (world.replayBlocked() !== null) return;
    if (Date.now() < replayCooldownUntil) return;
    if (pendingReplay && pendingReplay.cue.score >= cue.score) return;
  }
  // Never on top of a replay already playing: the tape is held, so there would
  // be no footage to cut, and the page cannot show two at once regardless.
  if (replayHoldUntil !== null) return;
  if (pendingReplay?.cue.force === true && !forced) return;
  pendingReplay = { cue, dueAt: cue.at + REPLAY_SELECTION_SECONDS };
}

/** Cut to the chosen cue, and hold the war still until it has played out. */
function startReplay(cue) {
  replayHoldUntil = Date.now() + (REPLAY_PLAYBACK_SECONDS + REPLAY_SLACK_SECONDS) * 1000;
  broadcast({ type: 'replay', cue });
}

function endReplay() {
  replayHoldUntil = null;
  // Half a minute of war before the broadcast may look backwards again, timed
  // from the end of the playback rather than from the event it was about.
  replayCooldownUntil = Date.now() + REPLAY_COOLDOWN_SECONDS * 1000;
  broadcast({ type: 'replayEnd' });
}

setInterval(() => {
  const now = Date.now();
  loopIterations++;
  const frame = Math.min(0.25, (now - last) / 1000);
  last = now;

  if (replayHoldUntil !== null && now >= replayHoldUntil) endReplay();

  /*
   * Nobody watching, nothing to run.
   *
   * The war exists to be looked at. With every page closed the loop was still
   * stepping thirty times a second, still ranking targets for two commanders,
   * and — the expensive part — still sending both of them to the advisor API
   * every thirty seconds of simulated time, all to produce a picture nobody
   * received. Idling here stops the advisor too, because the request is counted
   * down in `agent.update` and an agent that is not updated never asks.
   *
   * Coming back is safe without any catch-up: `frame` is the time since the
   * previous iteration of *this* loop, which keeps ticking at 60Hz while idle,
   * so there is no backlog to spend.
   */
  const watching = clients.size > 0;
  if (watching !== wasWatching) {
    wasWatching = watching;
    /*
     * Not logged here any more.
     *
     * The socket handlers already say a page connected or disconnected and what
     * it means for the war, and the heartbeat says the same thing every five
     * seconds — so this printed a third copy of one fact and pushed the useful
     * lines off the top of a small console.
     */
    // Give arrivals the whole hold on a finished match rather than whatever was
    // left of it when the last viewer closed the page.
    if (watching && settledAt !== null) settledAt = Date.now();
  }

  /*
   * The end of the world, on wall-clock seconds and outside the simulation gate.
   *
   * Deliberately *not* inside the block below. That block is gated on the match
   * still running, and this sequence is what stops it running — nineteen of its
   * thirty seconds happen after the last unit is gone, and the survey drift, the
   * anomalies and the result card are the part the audience paid for. It is also
   * gated on the operator's speed, and this is a cinematic: at 8x it would be
   * over in under four seconds.
   *
   * Still gated on somebody watching, and on no replay holding the world. An
   * apocalypse playing to an empty room is the same waste as a war playing to
   * one, and it will still be there when a page opens.
   */
  if (watching && replayHoldUntil === null && worldEnd) {
    // What the feed is holding for the next world, mirrored onto the run so the
    // result card can quote it. One ledger — see `WorldEndDirector.setCarried`.
    worldEnd.setCarried(feed.carriedCount);
    worldEnd.update(frame, world.elapsed);
    world.worldEnd = worldEnd.report;
    /*
     * The server converts its own map, even though it draws nothing.
     *
     * The conversion is deterministic from the radius, so every page derives
     * the identical wasteland without a tile crossing the wire — and for a
     * while that was the argument for this process not bothering at all.
     *
     * It was wrong. The map is server-authoritative in every other respect, and
     * a server whose own terrain never changed could not answer the one
     * question this feature exists to answer: the acceptance audit reported
     * "9216 of 9216 tiles not converted" on a run where all four pages showed a
     * fully converted map. An assertion the authoritative side cannot evaluate
     * is not an assertion.
     *
     * Costs one sort of the tile grid at lock — 9k entries on a standard map,
     * 50k on the largest — and then a few hundred tiles a frame. Nothing is
     * rendered: `markTileDirty` collects chunk indices into a bounded Set that
     * this process never drains, and `flattenProp` walks a prop list that is
     * empty here because `TerrainRenderer.bake` is never called without a GPU.
     */
    if (world.worldEnd) world.convertGround(world.worldEnd);
    if (world.worldEnd !== null && !endAnnounced) {
      endAnnounced = true;
      // Every page needs to know the match is no longer an ordinary one before
      // its next snapshot, so the alert card and the camera lock land together.
      broadcast({ type: 'match', match: matchInfo() });
    }
  }

  /*
   * SKYBRIDGE is paced for the audience, not by the operator's fast-forward.
   * The world can run at 10x underneath it; its fifty-second formation clock,
   * walking bomb sticks and platform descent remain fifty real seconds on every
   * page. Like the apocalypse it idles completely with nobody watching.
   */
  if (watching && replayHoldUntil === null && skybridge
    && !(worldEnd && worldEnd.active)) {
    skybridge.update(frame);
    world.skybridge = skybridge.report;
    world.skybridgeHistory.length = 0;
    world.skybridgeHistory.push(...skybridge.history);
  }

  if (running && watching && replayHoldUntil === null) {
    const speed = (SPEED_MODES[speedIndex] ?? SPEED_MODES[0]).speed;
    accumulator += frame * speed;

    const budgetEnds = performance.now() + tickBudgetMs(speed);
    let ticks = 0;
    while (accumulator >= DT) {
      const startedTick = performance.now();
      /*
       * One bad tick must not end the broadcast.
       *
       * This process holds the only simulation there is, so a throw anywhere in
       * it used to take down the war for every page at once — and the pages do
       * not announce that: they keep the last snapshot, retry a dead socket, and
       * anything opened afterwards quietly starts a private match instead. The
       * whole system degrades into "every page is showing something different"
       * with nothing on screen saying why.
       *
       * So the tick is guarded and the error is shouted rather than thrown. A
       * world that is genuinely broken can be restarted from the operator's
       * panel, which is a decision for whoever is watching rather than one the
       * process makes by exiting.
       */
      try {
        world.update(DT);
        feed.update(DT);
        horde?.update(DT);
        muster?.update(DT);
        crossing?.update(DT);
        world.setPiece = crossing?.report ?? null;
        orbital?.update(DT);
        world.strike = orbital?.report ?? null;
        for (const agent of agents) agent.update(DT);
      } catch (error) {
        tickErrors++;
        if (tickErrors <= 3 || tickErrors % 100 === 0) {
          console.error(`[world] tick failed (${tickErrors}):`, error);
        }
      }
      simTickMs += (performance.now() - startedTick - simTickMs) * 0.05;
      accumulator -= DT;
      ticks++;
      // Checked after the step, so at least one tick always happens and the
      // world can never stall completely however slow a single tick becomes.
      if (performance.now() >= budgetEnds) break;
    }
    // Whatever could not be afforded is dropped rather than carried: a backlog
    // that survives into the next pass compounds, and the war would then lurch
    // instead of simply running slower than asked.
    if (accumulator >= DT) accumulator = 0;
    simTicks += ticks;

    // A settled match holds, then the next one starts for everybody at once.
    if (world.winner !== null && settledAt === null) {
      settledAt = Date.now();
      console.log(`[world] match ${match.matchId} decided — team ${world.winner}`);
      broadcast({ type: 'match', match: matchInfo() });
    }
    /*
     * `holdSeconds()`, not `BETWEEN_MATCHES`.
     *
     * This is the *victory* turnover and it does not check how the match ended,
     * so a terminated one reached it too — and took the ten-second hold instead
     * of the forty-five a no-result is owed. Measured: the next world loaded ten
     * seconds after the NO RESULT card, with the countdown still reading 45.
     * One function decides the hold now, and both paths ask it.
     */
    if (autoNext && settledAt !== null
      && Date.now() - settledAt > holdSeconds() * 1000) {
      startMatch((Math.random() * 0xffffffff) >>> 0, match.matchId + 1);
    }

    // Checked after the war has advanced, so `world.elapsed` has reached the
    // aftermath the tape needs before the clip is cut.
    if (pendingReplay && world.elapsed >= pendingReplay.dueAt) {
      const { cue } = pendingReplay;
      pendingReplay = null;
      // Dropped, not deferred: two seconds is long enough for a nuke to be
      // called, and a replay played after the moment it lost to is a
      // non-sequitur. See `World.replayBlocked`.
      const blocked = cue.force === true ? null : world.replayBlocked();
      if (blocked !== null) {
        console.log(`[world] replay dropped — ${blocked}`);
      } else {
        startReplay(cue);
      }
    }
  }

  /*
   * A terminated match holds and turns over like a won one — but out here.
   *
   * The equivalent check for a victory lives inside the simulation block, which
   * is correct for it: a war is decided by a tick. This one cannot live there,
   * because by the time it is true the sequence has been the only thing running
   * for nineteen seconds and that block has long since stopped being entered.
   *
   * The hold starts when the *sequence* finishes rather than when the match is
   * terminated, so the ten-second countdown runs after the result card rather
   * than underneath it.
   */
  if (watching && world.outcome === 'no-result' && settledAt === null
    && worldEnd && worldEnd.report && worldEnd.report.phase === 'done') {
    settledAt = Date.now();
    broadcast({ type: 'match', match: matchInfo() });
  }
  // Gated on somebody watching, like every other turnover: rolling a dead world
  // into a fresh one for an empty room generates a map, seeds two bases and
  // starts two commanders to produce a picture nobody receives — and an arrival
  // gets the whole hold rather than whatever was left of it.
  if (autoNext && watching && world.outcome === 'no-result' && settledAt !== null
    && Date.now() - settledAt > holdSeconds() * 1000) {
    startMatch((Math.random() * 0xffffffff) >>> 0, match.matchId + 1);
  }

  sinceSnapshot += frame;
  if (sinceSnapshot >= 1 / SNAPSHOT_HZ) {
    /*
     * Subtract the interval, do not clear it.
     *
     * Clearing throws away the overshoot, and the overshoot is most of the
     * error: the loop comes round every twenty milliseconds or so, so a timer
     * reset at sixty-seven fires again at eighty, and fifteen snapshots a second
     * quietly becomes twelve. Carrying the remainder makes the average exact.
     * Capped at one interval so a stalled process does not then burst.
     */
    sinceSnapshot = Math.min(1 / SNAPSHOT_HZ, sinceSnapshot - 1 / SNAPSHOT_HZ);
    /*
     * Nothing goes out while the war is held for a replay, and nothing needs
     * to: the world is not advancing, so every snapshot would be the one the
     * pages already have. It also keeps their tapes intact — a tape is a ring
     * buffer ten seconds long, and fourteen seconds of identical frames would
     * overwrite the very footage being played back.
     */
    if (clients.size > 0 && replayHoldUntil === null) {
      broadcast(snapshot());
      sentSnapshots++;
    }
  }

  if (now - statsAt >= HEARTBEAT_MS) {
    const seconds = (now - statsAt) / 1000;
    /*
     * Who is watching, and whether anything is happening. Always, on every line.
     *
     * This used to be a throughput line every ten seconds with the viewer count
     * at the end of it, plus a one-off message when the last page closed. Both
     * facts were there and neither was *visible*: a console showing loop rates
     * and snapshot counts for a war that stopped four minutes ago reads exactly
     * like a console showing a war in progress, and the one line that said
     * otherwise had scrolled away.
     *
     * So the state leads every line, and the throughput numbers — which mean
     * nothing while the world is not stepping — are left off when it is not.
     */
    const state = clients.size === 0 ? 'PAUSED — nothing is running'
      : replayHoldUntil !== null ? 'HELD · replay'
        : !running ? 'PAUSED — by the operator'
          : world.outcome !== 'running' ? `SETTLED · ${world.outcome}`
            : 'running';
    const who = clients.size === 0 ? 'nobody watching'
      : `${clients.size} ${clients.size === 1 ? 'page' : 'pages'} watching`;
    const head = `[world] ${who} · ${state} · match ${match.matchId}`;

    if (clients.size === 0 || !running) {
      console.log(`${head} · ${clock(world.elapsed)} on the clock`
        + (tickErrors > 0 ? ` · ${tickErrors} FAILED TICKS` : ''));
    } else {
      const asked = (SPEED_MODES[speedIndex] ?? SPEED_MODES[0]).speed;
      // Achieved against asked, so it is obvious when a machine cannot deliver
      // the multiplier the operator selected instead of silently running slower.
      const achieved = simTicks * DT / seconds;
      console.log(`${head} · ${clock(world.elapsed)}`
        + ` · loop ${(loopIterations / seconds).toFixed(0)}Hz`
        + ` · snapshots ${(sentSnapshots / seconds).toFixed(1)}/s`
        + ` · speed ${achieved.toFixed(1)}x of ${asked}x`
        + ` · sim tick ${simTickMs.toFixed(1)}ms`
        + ` · ${(sentChars / seconds / 1024).toFixed(0)} kB/s per page`
        + ` · ${world.unitCount(0) + world.unitCount(1)} units`
        + (tickErrors > 0 ? ` · ${tickErrors} FAILED TICKS` : ''));
    }
    loopIterations = 0;
    sentSnapshots = 0;
    sentChars = 0;
    simTicks = 0;
    statsAt = now;
  }
}, 1000 / 60);

// --- Gift sources ------------------------------------------------------------

const SIM_GIFTS = [
  { name: 'Rose', coins: 1 }, { name: 'GG', coins: 1 },
  { name: 'Doughnut', coins: 30 }, { name: 'Gamepad', coins: 50 },
];

if (SIMULATE) {
  console.log('[world] SYNTHETIC gift source — these are not real gifts.');
  giftSource = true;
  setInterval(() => {
    const gift = SIM_GIFTS[Math.floor(Math.random() * SIM_GIFTS.length)];
    const sender = `TEST_VIEWER_${1 + Math.floor(Math.random() * 8)}`;
    feed.accept({
      kind: 'gift', team: sender.charCodeAt(12) % 2,
      giftName: gift.name, coins: gift.coins, count: 1,
      sender, at: Date.now(), simulated: true,
    });
  }, 1200);
}

/*
 * Real gifts, through the TikTok bridge.
 *
 * This used to import `tiktok-live-connector` directly and call its v1
 * `WebcastPushConnection` API. The package was never in package.json, so on a
 * fresh checkout `--user` printed an install hint and delivered nothing, and the
 * API it called has since been renamed. It is replaced by
 * `tools/live/tiktok_bridge.py`, built on isaackogan/TikTokLive — the best
 * maintained of the options, with typed gift and follow events, combo handling
 * and free signing — which also sends the phone notifications.
 *
 * The bridge runs as a child process and speaks one JSON object per line on
 * stdout. That is the whole interface: no port, no key, nothing another page
 * could connect to and impersonate. It reconnects on its own when the account
 * goes offline or the stream drops; this only restarts it if it crashes.
 */
/** The running bridge, so shutdown can reach whichever one is current. */
let tiktokBridge = null;

if (USER || TIKTOK_SELFTEST) {
  startTikTokBridge();
  /*
   * Registered once, not per restart: a bridge that crashes and restarts all
   * night would otherwise stack a listener per restart and eventually trip
   * Node's leak warning. These always reach the current child.
   */
  const stop = () => { try { tiktokBridge?.kill(); } catch { /* already gone */ } };
  process.once('exit', stop);
  process.once('SIGINT', () => { stop(); process.exit(0); });
  process.once('SIGTERM', () => { stop(); process.exit(0); });
}

function startTikTokBridge() {
  const script = resolve(dirname(fileURLToPath(import.meta.url)), 'tiktok_bridge.py');
  const bridgeArgs = TIKTOK_SELFTEST ? [script, '--selftest'] : [script, '--user', USER];
  if (NTFY) {
    if (/^https?:\/\//.test(NTFY)) {
      // A full URL: a self-hosted server and topic in one argument.
      const url = new URL(NTFY);
      const topic = url.pathname.replace(/^\/+|\/+$/g, '');
      bridgeArgs.push('--ntfy-server', `${url.protocol}//${url.host}`, '--ntfy-topic', topic);
    } else {
      bridgeArgs.push('--ntfy-topic', NTFY);
    }
  }

  let bridge;
  try {
    bridge = spawn(PYTHON, bridgeArgs, {
      stdio: ['ignore', 'pipe', 'inherit'],
      env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1' },
    });
  } catch (error) {
    console.error(`[world] could not start the TikTok bridge with "${PYTHON}":`, error?.message ?? error);
    return;
  }
  let missingLibrary = false;

  bridge.on('error', (error) => {
    console.error(`[world] could not start "${PYTHON}" for the TikTok bridge: ${error.message}`);
    console.error('[world] install Python 3.10+ or pass --python <path>');
  });

  createInterface({ input: bridge.stdout }).on('line', (line) => {
    let event;
    try { event = JSON.parse(line); } catch { return; }
    if (event.type === 'gift') {
      const sender = String(event.sender ?? 'someone');
      // An unrecognised gift has no side of its own; the sender's name picks
      // one, so the same viewer always supports the same army. See `LiveFeed`.
      let hash = 0;
      for (let i = 0; i < sender.length; i++) hash = (hash * 31 + sender.charCodeAt(i)) | 0;
      feed.accept({
        kind: 'gift', team: Math.abs(hash) % 2,
        giftName: String(event.giftName ?? 'Gift'),
        coins: Number(event.coins) || 1,
        count: Number(event.count) || 1,
        sender, at: Date.now(),
      });
    } else if (event.type === 'status') {
      if (event.state === 'connected') {
        giftSource = true;
        console.log(`[world] connected to @${event.user}, room ${event.room}`);
      } else if (event.state === 'offline' || event.state === 'ended'
        || event.state === 'disconnected') {
        giftSource = false;
      } else if (event.state === 'missing-library') {
        missingLibrary = true;
      }
    }
  });

  bridge.on('exit', (code) => {
    giftSource = false;
    if (missingLibrary) {
      console.error('[world] TikTokLive is missing: python -m pip install -r tools/live/requirements.txt');
      return;
    }
    // A self-test runs its script and stops; there is nothing to restart.
    if (TIKTOK_SELFTEST) return;
    console.error(`[world] TikTok bridge exited (${code}); restarting in 15s`);
    setTimeout(startTikTokBridge, 15000);
  });

  tiktokBridge = bridge;
}
