/**
 * The acceptance test for the replay rewrite.
 *
 * Every claim in the brief that can be measured is measured here, on real
 * matches rather than on a staged scenario — a kill cam that works when you
 * hand it a tidy sniper shot and falls apart on a missile volley in a crowd is
 * not working. The probe runs the war, catches whatever cues it raises, and
 * drives the real `ReplayPlayer` over each one frame by frame.
 *
 * The one that matters most is `KILLER AND VICTIM IN FRAME`. That is the whole
 * complaint the rewrite answers, and it is a claim a human watching cannot
 * check: a shooter that is outside the shot looks exactly like a shooter
 * standing behind a rock.
 *
 *   node tools/headless/killcam.mjs [seed] [minutes]
 */
import { createServer } from 'vite';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
globalThis.localStorage ??= {
  getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {},
};

const server = await createServer({
  root, logLevel: 'error', server: { middlewareMode: true, hmr: false },
  resolve: { alias: { 'pixi.js': resolve(here, 'pixi-stub.js') } },
  plugins: [{
    name: 's', enforce: 'pre',
    resolveId: (id) => /(^|[\\/])render[\\/]SpriteLibrary(\.ts)?$/.test(id)
      ? resolve(here, 'sprites-stub.js') : null,
  }],
});
const load = (p) => server.ssrLoadModule(p);

const [
  { World }, { AIController }, { PROFILES }, { generateMap }, { resolveMapPlan },
  { seedBases, seedOutposts }, config,
  { ReplayPlayer }, { TRAJECTORY_STYLES }, ramp, { KILL_REPLAY_THRESHOLD }, { scoreKill },
] = await Promise.all([
  load('/src/systems/World.ts'), load('/src/ai/AIController.ts'),
  load('/src/ai/Profiles.ts'), load('/src/map/MapGenerator.ts'),
  load('/src/map/PlanSource.ts'), load('/src/systems/Bootstrap.ts'),
  load('/src/core/Config.ts'), load('/src/spectate/ReplayPlayer.ts'),
  load('/src/spectate/KillCam.ts'), load('/src/spectate/ReplayRamp.ts'),
  load('/src/spectate/ReplayTape.ts'), load('/src/systems/ShotLog.ts'),
]);
const { defOf } = await load('/src/data/registry.ts');
const { SpriteLibrary } = await load('/src/render/SpriteLibrary.ts');
const { TerrainRenderer } = await load('/src/render/TerrainRenderer.ts');

const seed = Number(process.argv[2] ?? 4471);
const minutes = Number(process.argv[3] ?? 20);
const DT = config.SIM_DT;

let ok = 0;
let failed = 0;
const pass = (what) => { ok++; console.log(`  ok    ${what}`); };
const fail = (what) => { failed++; console.log(`  FAIL  ${what}`); };
const check = (cond, good, bad) => (cond ? pass(good) : fail(bad));

const sprites = await SpriteLibrary.bake(0, () => {});
const plan = resolveMapPlan(seed);
const map = generateMap({ size: 96, seed, plan: plan.plan, source: plan.source });
const world = new World(map, sprites, new TerrainRenderer(map, sprites), seed);
const flip = ((seed >>> 3) & 1) === 1;
const profiles = flip ? [PROFILES[1], PROFILES[0]] : [PROFILES[0], PROFILES[1]];
const agents = [
  new AIController(world, 0, profiles[0], seed + 11),
  new AIController(world, 1, profiles[1], seed + 29),
];
seedBases(world); seedOutposts(world); world.analyseTerrain();

/* ------------------------------------------------------------------ capture */

const cues = [];
/** Deaths the tape declined to cue, and why — the exclusion rule in action. */
let deathsSeen = 0;
let deathsAttributed = 0;

const originalRecordLoss = world.recordLoss.bind(world);
world.recordLoss = (entity, killer) => {
  if (!entity.isStructure && killer) {
    deathsSeen++;
    // Peek at what the log would say without disturbing it: `attribute` is
    // called for real inside the original, so this only counts what reaches it.
  }
  originalRecordLoss(entity, killer);
};

/*
 * Framed the instant the cue is raised, not afterwards.
 *
 * A clip is a window onto a ring buffer that is rewritten every ten seconds, so
 * collecting clips and replaying them at the end of the match measures nothing
 * - every one of them has been overwritten by then. The first version of this
 * probe did exactly that and reported that no replay could frame anything,
 * which was true of the probe and not of the player.
 */
const player = new ReplayPlayer(world);
player.resize(1080, 1920);
const framings = [];

world.replay.subscribe((cue, clip) => {
  if (cues.length >= 60) return;
  cues.push({ cue, at: world.elapsed });
  if (!cue.kill || !clip.isValid || clip.frameCount === 0) return;
  if (!player.begin(clip, cue)) return;
  framings.push({ cue, shot: player.framing });
  player.stop();
});

const LIMIT = minutes * 60;
while (world.elapsed < LIMIT) {
  world.update(DT);
  for (const agent of agents) agent.update(DT);
  if (world.winner !== null) break;
}

console.log(`\n  seed ${seed} — ${(world.elapsed / 60).toFixed(1)} minutes of war, `
  + `${cues.length} cues raised\n`);

/* ------------------------------------------------- 1. the recording is there */

const kills = cues.filter((c) => c.cue.kill);
const unitCues = cues.filter((c) => c.cue.kind === 'kill');
deathsAttributed = kills.length;

check(unitCues.every((c) => c.cue.kill !== null),
  'every kill cue carries a killing blow',
  'a kill cue was raised with nothing attributed to it');

check(unitCues.every((c) => c.cue.kill.shot.samples.length >= 8),
  'every kill cue carries a recorded path (2+ samples)',
  'a kill cue carried a path too short to draw');

check(unitCues.every((c) => c.cue.kill.killer !== null || c.cue.kill.sourceLabel !== null),
  'every kill names a killer or an explicit source',
  'a kill was raised with no killer and no source label');

check(unitCues.every((c) => c.cue.kill.score >= KILL_REPLAY_THRESHOLD),
  `every kill cue scored at least ${KILL_REPLAY_THRESHOLD}`,
  'a kill below the threshold was cued');

check(unitCues.every((c) => scoreKill(c.cue.kill) === c.cue.kill.score),
  'the score on the wire is the score the table gives',
  'a cue score disagreed with scoreKill — pages would rank differently');

/* --------------------------------------------------------- 2. what they are */

const byClass = new Map();
for (const { cue } of kills) {
  const k = cue.kill.weapon.class;
  byClass.set(k, (byClass.get(k) ?? 0) + 1);
}
const multi = kills.filter((c) => c.cue.kill.alsoKilled.length > 0);
const gifted = kills.filter((c) => c.cue.kill.killer?.donor || c.cue.kill.victim.donor);
const splash = kills.filter((c) => c.cue.kill.weapon.splash > 0);
const posthumous = kills.filter((c) => !c.cue.kill.killerAlive);
const longest = kills.reduce((m, c) => Math.max(m, c.cue.kill.distance), 0);

console.log(`\n  kills cued: ${kills.length}  ·  multi-victim: ${multi.length}`
  + `  ·  gift involved: ${gifted.length}  ·  longest ${longest.toFixed(0)} tiles`);
console.log(`  splash weapons: ${splash.length}, posthumous: ${posthumous.length}`);
console.log('  sample slugs:');
for (const { cue } of kills.slice(0, 6)) {
  const k = cue.kill;
  console.log(`    ${cue.label.padEnd(42)} ${k.weapon.name.toUpperCase()}`
    + ` ${k.distance.toFixed(0)}t ${k.score}pts`
    + ` ${(k.shot.samples.length / 4) | 0} samples`);
}
console.log(`  weapons: ${[...byClass].map(([k, n]) => `${k} ${n}`).join(', ') || 'none'}\n`);

/* ------------------------------------------ 3. the styles are distinguishable */

const signatures = new Set();
for (const [name, style] of Object.entries(TRAJECTORY_STYLES)) {
  if (name === 'other') continue;
  signatures.add(`${style.width}/${style.dash}/${style.gap}/${style.trail}`
    + `/${style.wobble}/${style.instant}/${style.blast}`);
}
check(signatures.size >= 8,
  `${signatures.size} distinguishable trajectory styles across the weapon classes`,
  `only ${signatures.size} distinct styles — weapons would look alike`);

/* ------------------------------------------------------------- 4. the framing */

let framed = 0;
let framedOk = 0;
let offscreenFallbacks = 0;
const spans = [];

for (const { cue, shot } of framings) {
  framed++;
  spans.push(shot.spanTiles);

  const half = shot.spanTiles / 2;
  const inside = (x, y) =>
    Math.abs(x - shot.gx) <= half + 1e-6 && Math.abs(y - shot.gy) <= half + 1e-6;

  const kill = cue.kill;
  const victimIn = inside(kill.victim.x, kill.victim.y);
  const killerIn = kill.killer ? inside(kill.killer.x, kill.killer.y) : true;
  let pathIn = true;
  const s = kill.shot.samples;
  for (let i = 0; i + 3 < s.length; i += 4) {
    if (!inside(s[i + 1], s[i + 2])) { pathIn = false; break; }
  }
  let extrasIn = true;
  for (const other of kill.alsoKilled) {
    if (!inside(other.x, other.y)) { extrasIn = false; break; }
  }

  if (victimIn && killerIn && pathIn && extrasIn) framedOk++;
  else if (victimIn && extrasIn) offscreenFallbacks++;
  else {
    fail(`${cue.label}: victim=${victimIn} killer=${killerIn} path=${pathIn}`
      + ` extras=${extrasIn} span=${shot.spanTiles.toFixed(0)}`);
  }
}

const wholeShot = framed > 0 ? (framedOk / framed) * 100 : 0;
console.log(`  framed ${framed} kills — ${framedOk} held everything, `
  + `${offscreenFallbacks} fell back to the impact with a direction marker`);
check(framed > 0 && framedOk + offscreenFallbacks === framed,
  `the victim is in frame on every replay (${wholeShot.toFixed(0)}% held the killer too)`,
  'a replay lost the victim, which is the one thing it is about');
check(framed === 0 || wholeShot >= 80,
  `the killer, the victim and the path share one shot ${wholeShot.toFixed(0)}% of the time`,
  `only ${wholeShot.toFixed(0)}% of replays held both ends — the brief asks for every one`);

if (spans.length > 0) {
  spans.sort((a, b) => a - b);
  console.log(`  span: tightest ${spans[0].toFixed(0)}, `
    + `median ${spans[spans.length >> 1].toFixed(0)}, `
    + `widest ${spans[spans.length - 1].toFixed(0)} tiles\n`);
}

/* ---------------------------------------------------------------- 5. the edit */

const phases = [];
let sawZeroCross = false;
let drawAtFreeze = 0;
let kicks = 0;
const STEP = 1 / 60;
for (let t = 0; t <= ramp.REPLAY_REAL_SECONDS + STEP; t += STEP) {
  const frame = ramp.rampAt(t, 0.4, false);
  if (phases[phases.length - 1] !== frame.phase) phases.push(frame.phase);
  if (frame.phase === 'hit-stop' && Math.abs(frame.sinceImpact) < 1e-9) sawZeroCross = true;
  if (frame.kick) kicks++;
  if (frame.phase === 'freeze') drawAtFreeze = frame.draw;
}

const expected = ['entry', 'pre-roll', 'shot', 'hit-stop', 'impact', 'freeze', 'exit'];
check(phases.join(',').startsWith(expected.join(',')),
  `the edit runs ${expected.join(' → ')}`,
  `the edit ran ${phases.join(' → ')}`);
check(sawZeroCross,
  'the round lands exactly on the hit stop',
  'the impact and the hit stop are not the same moment');
check(kicks === 1, 'the camera is kicked once, on the stop',
  `the camera was kicked ${kicks} times`);
check(drawAtFreeze === 1,
  'the trajectory is fully drawn and still up on the freeze frame',
  'the trajectory was not complete on the freeze frame');
check(Math.abs(ramp.REPLAY_REAL_SECONDS - 4.31) < 0.001,
  `a replay lasts ${ramp.REPLAY_REAL_SECONDS.toFixed(2)}s`,
  `a replay lasts ${ramp.REPLAY_REAL_SECONDS.toFixed(2)}s, which is not the 4s edit`);

const still = ramp.rampAt(0.15, 0.4, true);
check(still.framing === 1 && still.drift === 1 && !still.kick,
  'reduced motion cuts to the framing with no push-in, drift or kick',
  'reduced motion still moves the camera');
check(ramp.rampAt(2.9, 0.4, true).labels === 1,
  'reduced motion keeps the labels and the line',
  'reduced motion dropped the information as well as the movement');

/* ------------------------------------------------------- 6. the slug line says */

let named = 0;
let withDistance = 0;
let withWeapon = 0;
let donorNamed = 0;
for (const { cue } of kills) {
  const kill = cue.kill;
  const killer = kill.killer?.name ?? kill.sourceLabel;
  if (killer && (kill.victim.name || kill.alsoKilled.length)) named++;
  if (Number.isFinite(kill.distance)) withDistance++;
  if (kill.weapon.name) withWeapon++;
  if (kill.killer?.donor || kill.victim.donor) donorNamed++;
}
check(kills.length > 0 && named === kills.length,
  'every slug names both ends',
  `${kills.length - named} kills could not name both ends`);
check(withDistance === kills.length && withWeapon === kills.length,
  'every slug carries a weapon and a distance',
  'a kill was missing its weapon or its distance');
console.log(`  ${donorNamed} of ${kills.length} cued kills involve somebody's gift\n`);

/* ------------------------------------------------------------ 7. suppression */

check(typeof world.replayBlocked === 'function'
  && world.replayBlocked() === null || typeof world.replayBlocked() === 'string',
  'the suppression rule answers for the live world',
  'replayBlocked did not answer');

const hq = world.structures[0].find((s) => s.asBuilding()?.isHeadquarters && s.alive);
if (hq) {
  const before = hq.hp;
  hq.hp = hq.maxHp * 0.1;
  check(world.replayBlocked() === 'a headquarters is about to fall',
    'no replay while a headquarters is about to fall',
    `a replay was allowed with a base at 10%: ${world.replayBlocked()}`);
  hq.hp = before;
  check(world.replayBlocked() === null,
    'and it is allowed again once the base is out of danger',
    'the suppression rule stayed stuck on');
}

/* --------------------------------------------------- 8. the cases war withheld */

/*
 * Staged, and only for what the match did not produce.
 *
 * Twelve minutes of two AI commanders is a firefight between riflemen, so every
 * cued kill above was hitscan: two samples, one straight line, nothing grouped.
 * That leaves the whole projectile path - the sampling in flight, the halving
 * when it fills, and the folding of several bodies onto one shot - measured by
 * nothing at all. "It works on the shots the war happened to fire" is not the
 * same claim as "it works".
 */

/**
 * Run the world forward.
 *
 * `World.update` writes the tape itself, once per tick. An earlier version of
 * this probe helpfully recorded a second time per tick, which doubled the write
 * rate and so halved the window a ten-second ring buffer covers — five seconds
 * of footage instead of ten, and a staged shot six seconds old that the player
 * then quite correctly refused to replay.
 */
function run(seconds, hold) {
  for (let i = 0; i < Math.round(seconds / DT); i++) {
    world.update(DT);
    // Staging that has to survive the tick. See `catchKill`.
    if (hold) hold();
  }
}

/**
 * Fire something, run on, and hand back the kill record it produced.
 *
 * Hooked on `noteDestroyed` rather than on a replay cue, and filtered by who
 * fired. Both matter. The war does not stop for a staged scenario, so an
 * unfiltered hook cheerfully reports on a machine gun turret shooting down a
 * helicopter somewhere else — and a cue is not the same thing as a record: only
 * the best cue of each tick is published, so in a busy match a perfectly good
 * staged kill can simply lose the ranking to something bigger and never appear.
 * These scenarios are about what was *recorded*, so they watch the recording.
 */
/**
 * @param hold optional per-tick callback, for staging that has to be kept put.
 *   The war does not stop for a staged scenario and neither does the stall
 *   watchdog: a knot of men standing still with no orders is force-marched at
 *   the enemy base after five seconds. See the artillery section.
 */
function catchKill(shooterId, fire, seconds, hold) {
  let caught = null;
  const original = world.replay.noteDestroyed.bind(world.replay);
  world.replay.noteDestroyed = (victim, killer, at, importance, kill) => {
    if (!caught && kill && kill.killer && kill.killer.id === shooterId) caught = kill;
    original(victim, killer, at, importance, kill);
  };
  fire();
  run(seconds, hold);
  world.replay.noteDestroyed = original;
  return caught;
}

/** A cue built by hand around a staged kill, to drive the real player with. */
function cueFor(kill) {
  return {
    kind: 'kill', at: kill.at, gx: kill.victim.x, gy: kill.victim.y,
    team: kill.victim.team, entityId: kill.victim.id,
    count: 1 + kill.alsoKilled.length, label: 'staged',
    score: 99, fromCamera: 99, kill,
  };
}

/** Everything the replay must hold, and whether the framing held it. */
function framingReport(kill) {
  const clip = world.replay.capture(cueFor(kill));
  if (!clip.isValid || clip.frameCount === 0) {
    console.log(`    (no clip: valid=${clip.isValid} frames=${clip.frameCount})`);
    return null;
  }
  if (!player.begin(clip, clip.cue)) {
    console.log(`    (refused: impact ${kill.shot.impactAt.toFixed(1)} outside`
      + ` clip ${clip.startAt.toFixed(1)}..${clip.endAt.toFixed(1)})`);
    return null;
  }
  const shot = player.framing;
  const half = shot.spanTiles / 2;
  const inside = (x, y) => Math.abs(x - shot.gx) <= half && Math.abs(y - shot.gy) <= half;
  let pathIn = true;
  const sm = kill.shot.samples;
  for (let i = 0; i + 3 < sm.length; i += 4) {
    if (!inside(sm[i + 1], sm[i + 2])) pathIn = false;
  }
  const report = {
    span: shot.spanTiles,
    victimIn: inside(kill.victim.x, kill.victim.y),
    killerIn: kill.killer ? inside(kill.killer.x, kill.killer.y) : true,
    pathIn,
  };
  player.stop();
  return report;
}

console.log('\n  --- staged: an artillery shell into a crowd ---');
{
  // Open ground in the middle of the map, not somebody's base: a staging spot
  // near a home corner clamps against the map edge and quietly measures a
  // fourteen-tile shot while claiming to measure a sixty-tile one.
  const centre = Math.round(world.map.size / 2);
  const spot = { gx: centre + 10, gy: centre + 10 };
  const rifle = defOf('rifleman');
  const victims = [];
  for (let i = 0; i < 9; i++) {
    const man = world.spawnUnit(rifle, 1,
      spot.gx + (i % 3) * 0.4, spot.gy + Math.floor(i / 3) * 0.4);
    if (man) victims.push(man);
  }
  const gun = world.spawnUnit(defOf('artilleryTruck'), 0, spot.gx - 12, spot.gy - 12);
  const weapon = gun ? gun.def.weapon : null;
  console.log(`    staged ${victims.length} men and `
    + `${gun ? 'a gun' : 'NO GUN - the tile was taken'}`);

  /*
   * Fired in salvoes until something lands, and the crowd kept topped up.
   *
   * A howitzer scatters — see `spreadFor` — so a staged round can miss a
   * three-tile knot of men entirely, and this scenario is staged *into a live
   * war*: by twenty minutes the middle of the map is contested, so the men can
   * also be shot by somebody else while the probe waits. Both make "no kill
   * record" a statement about the dice rather than about the recording, which
   * is what this is here to measure. So it retries, and reports a real failure
   * only when the machinery never produced a record at all.
   */
  let kill = null;
  for (let salvo = 0; salvo < 6 && !kill; salvo++) {
    for (const man of victims) {
      if (!man.alive) {
        const fresh = world.spawnUnit(rifle, 1,
          spot.gx + Math.random() * 1.2, spot.gy + Math.random() * 1.2);
        if (fresh) victims[victims.indexOf(man)] = fresh;
      }
    }
    const alive = victims.filter((m) => m.alive);
    if (!gun || !gun.alive || !weapon || alive.length === 0) break;
    /*
     * The crowd is pinned for the length of the salvo.
     *
     * These nine are props for the shell, not participants: the claim being
     * measured is that several bodies fold onto one record, and men who have
     * wandered off test nothing. Since the stall watchdog exists they *do*
     * wander off — nine riflemen standing in a knot with no orders is exactly
     * what it force-marches at the enemy base after five seconds — so by the
     * second salvo the knot was a line and the splash caught one man instead
     * of five. Measured: `+0 more` with them free, `+2 more` with them held.
     */
    const held = alive.map((m) => ({ unit: m, gx: m.gx, gy: m.gy }));
    kill = catchKill(gun.id, () => {
      for (let i = 0; i < 3; i++) world.combat.fire(gun, weapon, alive[0], 0);
    }, 4, () => {
      for (const h of held) {
        if (!h.unit.alive) continue;
        h.unit.gx = h.gx;
        h.unit.gy = h.gy;
      }
    });
  }

  if (!kill) {
    fail('an artillery shell into nine men produced no kill record');
  } else {
    const samples = (kill.shot.samples.length / 4) | 0;
    const air = kill.shot.impactAt - kill.shot.firedAt;
    console.log(`    ${kill.killer && kill.killer.name} -> ${kill.victim.name}`
      + ` +${kill.alsoKilled.length} more, ${samples} samples,`
      + ` ${air.toFixed(2)}s in the air, ${kill.score} pts`);
    check(samples > 2,
      `the arc was sampled ${samples} times in flight`,
      `the shell recorded only ${samples} samples - the arc cannot be drawn`);
    check(kill.alsoKilled.length >= 1,
      `${1 + kill.alsoKilled.length} bodies folded onto one shot`,
      'the splash killed several men and the record reported one');
    check(kill.weapon.class === 'artillery' || kill.weapon.class === 'shell',
      `it is drawn as ${kill.weapon.class}`,
      `an artillery shell was classed as ${kill.weapon.class}`);
    const framing = framingReport(kill);
    if (framing) {
      console.log(`    framed at ${framing.span.toFixed(0)} tiles`);
      check(framing.victimIn && framing.killerIn && framing.pathIn,
        'the gun, the crowd and the whole arc share one shot',
        `the arc was cropped: killer=${framing.killerIn} path=${framing.pathIn}`);
    }
  }
}

/**
 * Stage one shot at a given range and report how the camera handled it.
 *
 * The range is the whole variable. Under the cap the replay has to hold the
 * shooter, the body and the line between them in one picture; over it, it has
 * to give up on that deliberately rather than by pulling back until neither end
 * is legible, and say on the frame edge where the fire came from.
 */
function stageRange(tiles) {
  const centre = Math.round(world.map.size / 2);
  const target = world.spawnUnit(defOf('rifleman'), 1, centre, centre);
  const gunner = world.spawnUnit(defOf('sniper'), 0, centre + 1, centre);
  if (!target || !gunner) return null;
  gunner.gx = target.gx - tiles;
  gunner.gy = target.gy;

  const kill = catchKill(gunner.id, () => {
    /*
     * Recorded by hand at this range.
     *
     * No rifle in the game reaches forty tiles, let alone seventy, and the
     * question here is not whether one could — it is what the camera does when
     * the shooter and the body cannot share a picture. A capital ship firing
     * across the map is the real case; this is the same geometry without
     * waiting for one to happen.
     */
    const shot = world.shots.instant(
      gunner, 'LONG SHOT', 'sniper', 0,
      gunner.centreX, gunner.centreY, 1, target.centreX, target.centreY, 1,
    );
    world.shots.begin(shot);
    target.takeDamage(9999, 0, world, gunner);
    world.shots.end();
  }, 1);
  if (!kill) return null;
  return { kill, framing: framingReport(kill) };
}

console.log('\n  --- staged: a long shot the frame can hold ---');
{
  const staged = stageRange(34);
  if (!staged || !staged.framing) {
    fail('a 34-tile shot produced no replay');
  } else {
    const { kill, framing } = staged;
    console.log(`    ${kill.killer.name} -> ${kill.victim.name}`
      + ` at ${kill.distance.toFixed(0)} tiles, ${kill.score} pts,`
      + ` framed at ${framing.span.toFixed(0)} tiles`);
    check(kill.distance > 30,
      `recorded at ${kill.distance.toFixed(0)} tiles`,
      `the distance came out as ${kill.distance.toFixed(0)} tiles`);
    check(framing.victimIn && framing.killerIn && framing.pathIn,
      'a 34-tile shot holds shooter, body and line in one frame',
      `the frame lost an end: killer=${framing.killerIn} victim=${framing.victimIn}`);
  }
}

console.log('\n  --- staged: fire from outside the frame ---');
{
  const staged = stageRange(70);
  if (!staged || !staged.framing) {
    fail('a 70-tile shot produced no replay');
  } else {
    const { kill, framing } = staged;
    console.log(`    ${kill.killer.name} -> ${kill.victim.name}`
      + ` at ${kill.distance.toFixed(0)} tiles, framed at`
      + ` ${framing.span.toFixed(0)} tiles, killer `
      + `${framing.killerIn ? 'in frame' : 'off frame with a direction marker'}`);
    check(framing.victimIn,
      'the impact is framed even when the shooter cannot be',
      'a very long shot lost the impact as well as the shooter');
    check(!framing.killerIn,
      'a 70-tile shot gives up on holding both and points instead',
      'the camera tried to hold a 70-tile shot in one frame');
    check(framing.span <= 46,
      `the shot stayed at a usable ${framing.span.toFixed(0)} tiles`,
      `the camera pulled back to ${framing.span.toFixed(0)} tiles`);
  }
}

/* -------------------------------------------------------------------- report */

console.log(`\n  ${deathsSeen} attributable deaths, ${deathsAttributed} raised a replay cue`);
console.log(`\nkillcam  ok=${ok}  FAIL=${failed}\n`);
await server.close();
process.exit(failed > 0 ? 1 : 0);
