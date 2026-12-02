/**
 * Run whole matches in Node, with no browser, no GPU and no wall clock.
 *
 * Verifying AI behaviour in the page means watching a real-time match through a
 * tab that stops ticking the moment it is hidden — a ten-minute question takes
 * ten minutes to ask, if it can be asked at all. This loads the same modules
 * through Vite's SSR pipeline with the renderer aliased away, so a match runs in
 * a second or two and the answers come back as JSON.
 *
 *   node tools/headless/run.mjs --seeds 4471,88,1337 --minutes 25
 *   node tools/headless/run.mjs --seed 4471 --detail 1
 *
 * Modules are loaded once and reused across seeds, so a twenty-match sweep
 * costs the server startup only the first time.
 *
 * Nothing here is imported by the game; it exists purely to interrogate it.
 */
import { createServer } from 'vite';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');

const args = new Map();
for (let i = 2; i < process.argv.length; i += 2) {
  args.set(process.argv[i].replace(/^--/, ''), process.argv[i + 1]);
}
const SEEDS = (args.get('seeds') ?? args.get('seed') ?? '1337')
  .split(',').map(Number);
const MINUTES = Number(args.get('minutes') ?? 20);
const MAP_SIZE = Number(args.get('map') ?? 96);
const DETAIL = args.get('detail') === '1';
/** Give both sides the same doctrine, to separate position from profile. */
const MIRROR = args.get('mirror') === '1';

/*
 * The map plan is read from browser storage when one has been pasted in. There
 * is none here, so an empty store gives the generator its procedural default —
 * which is what a headless run wants anyway: no hidden per-machine state.
 */
globalThis.localStorage ??= {
  getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {},
};

const server = await createServer({
  root,
  logLevel: 'error',
  server: { middlewareMode: true, hmr: false },
  resolve: { alias: { 'pixi.js': resolve(here, 'pixi-stub.js') } },
  plugins: [{
    /*
     * The sprite library is imported by relative path from a dozen modules, so
     * an alias keyed on any one spelling of it misses the rest. Matching on the
     * resolved tail catches every caller regardless of how deep it sits.
     */
    name: 'headless-stubs',
    enforce: 'pre',
    resolveId(id) {
      return /(^|[\\/])render[\\/]SpriteLibrary(\.ts)?$/.test(id)
        ? resolve(here, 'sprites-stub.js')
        : null;
    },
  }],
});

const load = (p) => server.ssrLoadModule(p);

try {
  const [{ World }, { AIController }, { PROFILES }, { generateMap },
    { resolveMapPlan }, { seedBases, seedOutposts }, { producersOf }, config] =
    await Promise.all([
      load('/src/systems/World.ts'),
      load('/src/ai/AIController.ts'),
      load('/src/ai/Profiles.ts'),
      load('/src/map/MapGenerator.ts'),
      load('/src/map/PlanSource.ts'),
      load('/src/systems/Bootstrap.ts'),
      load('/src/data/registry.ts'),
      load('/src/core/Config.ts'),
    ]);
  const { SpriteLibrary } = await load('/src/render/SpriteLibrary.ts');
  const { TerrainRenderer } = await load('/src/render/TerrainRenderer.ts');

  const sprites = await SpriteLibrary.bake(0, () => {});
  const DT = config.SIM_DT ?? 1 / 30;

  /** One match, played to a decision or to the time limit. */
  function playMatch(seed) {
    const plan = resolveMapPlan(seed);
    const map = generateMap({
      size: MAP_SIZE, seed, plan: plan.plan, source: plan.source,
    });
    // Deliberately not baked: baking is the only part that needs a GPU, and it
    // produces chunk textures nothing in the simulation ever consults.
    const terrain = new TerrainRenderer(map, sprites);
    const world = new World(map, sprites, terrain, seed);

    // Same seed-driven doctrine flip the game uses, so a seed reproduces here.
    const flip = ((seed >>> 3) & 1) === 1;
    const profiles = MIRROR ? [PROFILES[0], PROFILES[0]]
      : flip ? [PROFILES[1], PROFILES[0]] : [PROFILES[0], PROFILES[1]];
    const agents = [
      new AIController(world, 0, profiles[0], seed + 11),
      new AIController(world, 1, profiles[1], seed + 29),
    ];
    seedBases(world);
    seedOutposts(world);
    world.analyseTerrain();

    const seen = [new Set(), new Set()];
    const peakArmy = [0, 0];
    /*
     * Idle share, sampled over the whole match rather than read at the end.
     * "Assigned to an operation" is not the same question as "doing something":
     * units outside an operation still fight under the wave machine, and a unit
     * standing still with no target is the only real waste.
     */
    /*
     * Troops parked in an operation with no enemy near it while their own side
     * is being fought elsewhere — sampled through the match, and only while
     * both armies still exist. Read at the final frame it would just describe
     * the winner standing on an empty map.
     */
    const idleReasons = [
      { walking: 0, noPlan: 0, onStation: 0, waitingToForm: 0, inAttackNoTarget: 0 },
      { walking: 0, noPlan: 0, onStation: 0, waitingToForm: 0, inAttackNoTarget: 0 },
    ];
    const parkedSamples = [0, 0];
    const contestedSamples = [0, 0];
    const idleSamples = [0, 0];
    const strandedSamples = [0, 0];
    const unitSamples = [0, 0];
    /*
     * Defeat in detail, measured rather than argued about.
     *
     * "The army attacks one unit at a time" is the most-reported fault in this
     * simulation and the hardest to see from a summary: army size, idle share
     * and assignment can all look healthy while the force still arrives at the
     * enemy as a queue. These two counters answer it directly — of the troops
     * actually in contact, how many are fighting without company nearby, and
     * what share of the army is in contact at all when a fight is on.
     */
    const contactSamples = [0, 0];
    const unsupportedSamples = [0, 0];
    const fightingArmySamples = [0, 0];
    const CONTACT = 12;
    const SUPPORT_RADIUS = 10;
    const SUPPORT_MIN = 3;
    /*
     * The same question asked only of troops the general actually ordered to
     * attack — members of a live offensive operation. Asked of the whole army
     * it mostly measures how badly the losing side has been scattered, which is
     * a different fact and moves the wrong way when the fix works.
     *
     * `spread` is the mean distance of an assaulting squad from its own centre
     * of mass: a wave that goes in together reads as one small number, a column
     * trickling in over two minutes reads as a large one.
     */
    const assaultContact = [0, 0];
    const assaultAlone = [0, 0];
    const spreadTotal = [0, 0];
    const spreadSamples = [0, 0];
    /*
     * Does the frontline move?
     *
     * A stalemate is not simply a match that runs long — it is one where the
     * fighting never goes anywhere. The midpoint between the two armies' centres
     * of mass is the front; how far it travels per sample is whether the war has
     * any shape to it. A trench line reads as near zero.
     */
    let frontDrift = 0;
    let frontSamples = 0;
    let lastFront = null;
    // How close a side came to losing, and how close the enemy got to its HQ.
    const hqLow = [1, 1];
    const closest = [Infinity, Infinity];
    const ticks = Math.round((MINUTES * 60) / DT);

    const hqOf = (t) => world.structuresOf(t)
      .filter((s) => s.alive && s.asBuilding()?.isHeadquarters);

    for (let i = 0; i < ticks; i++) {
      world.update(DT);
      for (const agent of agents) agent.update(DT);
      if (i % 30 === 0) {
        for (const t of [0, 1]) {
          const live = world.unitsOf(t);
          peakArmy[t] = Math.max(peakArmy[t], live.length);
          for (const u of live) seen[t].add(u.def.id);
          unitSamples[t] += live.length;
          /*
           * A unit standing on ground it was ordered to hold is idle and
           * correct. The waste is a unit that is idle, has no operation, and
           * is still sitting in its own back yard — one that production made
           * and nobody ever gave a job.
           */
          const home = world.homePosition(t);
          const ops = agents[t].officers.live;
          for (const u of live) {
            if (u.state !== 0 || u.target) continue;
            idleSamples[t]++;

            /*
             * What is this idle soldier actually doing? Guessing at the cause
             * produced three consecutive no-op fixes; this splits the idle
             * population by the only distinctions that suggest different cures.
             */
            const opId = agents[t].officers.operationOf(u.id);
            const op = opId ? ops.find((o) => o.id === opId.id) : null;
            if (u.hasMoveGoal) idleReasons[t].walking++;
            else if (!op) idleReasons[t].noPlan++;
            else if (op.isStatic) idleReasons[t].onStation++;
            else if (op.state === 0) idleReasons[t].waitingToForm++;
            else idleReasons[t].inAttackNoTarget++;
            const inOp = agents[t].officers.operationOf(u.id) !== null;
            if (!inOp && Math.hypot(u.gx - home.gx, u.gy - home.gy) < 22) {
              strandedSamples[t]++;
            }
          }

          const enemies = world.unitsOf(t === 0 ? 1 : 0).filter((e) => e.alive);
          let inContact = 0;
          let unsupported = 0;
          for (const u of live) {
            const touching = enemies.some((e) =>
              Math.hypot(e.gx - u.gx, e.gy - u.gy) < CONTACT);
            if (!touching) continue;
            inContact++;
            let mates = 0;
            for (const other of live) {
              if (other === u) continue;
              if (Math.hypot(other.gx - u.gx, other.gy - u.gy) < SUPPORT_RADIUS) mates++;
              if (mates >= SUPPORT_MIN) break;
            }
            if (mates < SUPPORT_MIN) unsupported++;
          }
          if (inContact > 0) {
            contactSamples[t] += inContact;
            unsupportedSamples[t] += unsupported;
            fightingArmySamples[t] += live.length;
          }

          for (const op of agents[t].officers.live) {
            if (op.isStatic || op.state !== 2 /* Executing */) continue;
            // Only troops released to fight. Counting the wave still waiting on
            // the start line measures the standoff, which is deliberate.
            const squad = live.filter((u) => op.committed.has(u.id));
            if (squad.length < 2) continue;

            const cx = squad.reduce((n, u) => n + u.gx, 0) / squad.length;
            const cy = squad.reduce((n, u) => n + u.gy, 0) / squad.length;
            spreadTotal[t] += squad.reduce(
              (n, u) => n + Math.hypot(u.gx - cx, u.gy - cy), 0) / squad.length;
            spreadSamples[t]++;

            for (const u of squad) {
              const touching = enemies.some((e) =>
                Math.hypot(e.gx - u.gx, e.gy - u.gy) < CONTACT);
              if (!touching) continue;
              assaultContact[t]++;
              let mates = 0;
              for (const other of squad) {
                if (other === u) continue;
                if (Math.hypot(other.gx - u.gx, other.gy - u.gy) < SUPPORT_RADIUS) mates++;
                if (mates >= SUPPORT_MIN) break;
              }
              if (mates < SUPPORT_MIN) assaultAlone[t]++;
            }
          }

          const foe = world.unitsOf(t === 0 ? 1 : 0);
          if (foe.length > 0 && live.length > 0) {
            const ops = agents[t].officers.live;
            const pressed = foe.some((e) => {
              const home = world.homePosition(t);
              return Math.hypot(e.gx - home.gx, e.gy - home.gy) < 30;
            });
            if (pressed) {
              contestedSamples[t] += live.length;
              for (const op of ops) {
                const quiet = !foe.some((e) =>
                  Math.hypot(e.gx - op.gx, e.gy - op.gy) < 14);
                if (quiet) parkedSamples[t] += op.members.size;
              }
            }
          }

          if (t === 0) {
            const a = world.centreOfMass(0);
            const b = world.centreOfMass(1);
            if (a && b) {
              const front = { x: (a.gx + b.gx) / 2, y: (a.gy + b.gy) / 2 };
              if (lastFront) {
                frontDrift += Math.hypot(front.x - lastFront.x, front.y - lastFront.y);
                frontSamples++;
              }
              lastFront = front;
            }
          }

          const hqs = hqOf(t);
          if (hqs.length > 0) {
            const frac = hqs.reduce((sum, h) => sum + h.hp / h.def.hp, 0) / hqs.length;
            hqLow[t] = Math.min(hqLow[t], frac);
            // Nearest enemy unit to this side's headquarters.
            for (const e of world.unitsOf(t === 0 ? 1 : 0)) {
              for (const h of hqs) {
                closest[t] = Math.min(closest[t], Math.hypot(e.gx - h.gx, e.gy - h.gy));
              }
            }
          }
        }
      }
      if (world.winner !== null) break;
    }

    /**
     * For anything the doctrine wants but never fielded, name the gate that
     * stopped it. "Never appeared" sends you reading the whole production
     * path; "no airfield built" points at one line of a build order.
     */
    const blockers = (t) => {
      const out = {};
      for (const entry of agents[t].profile.composition) {
        if (seen[t].has(entry.id)) continue;
        const producers = producersOf(entry.id);
        const built = world.structuresOf(t)
          .some((s) => s.alive && producers.includes(s.def.id));
        out[entry.id] = !world.research.isUnlocked(t, entry.id) ? 'tech not researched'
          : producers.length === 0 ? 'no producer defined'
          : !built ? `no ${producers.join(' or ')} built`
          : 'affordable but never queued';
      }
      return out;
    };

    /*
     * Can a ground unit actually walk to the enemy headquarters?
     *
     * A stalled match with one side far ahead on the field is either an army
     * that will not commit or an objective it cannot physically reach. Flood
     * fill from each base with the same no-corner-cutting rule the pathfinder
     * uses answers which — and on a map whose bases sit on separate landmasses
     * joined by one held bridge, the answer decides what the fix has to be.
     */
    const groundReach = (from, to) => {
      const nav = world.nav;
      const size = world.map.size;
      const seen = new Uint8Array(size * size);
      const passable = (x, y) => nav.inBounds(x, y) && nav.passable(x, y, 0);
      const start = nav.nearestPassable(Math.round(from.gx), Math.round(from.gy), 0, 20);
      const goal = nav.nearestPassable(Math.round(to.gx), Math.round(to.gy), 0, 20);
      if (!start || !goal) return null;

      const queue = [start.x, start.y];
      seen[start.y * size + start.x] = 1;
      for (let head = 0; head < queue.length; head += 2) {
        const x = queue[head];
        const y = queue[head + 1];
        if (x === goal.x && y === goal.y) return true;
        for (const [dx, dy] of [[1,0],[-1,0],[0,1],[0,-1],[1,1],[1,-1],[-1,1],[-1,-1]]) {
          const nx = x + dx;
          const ny = y + dy;
          if (!passable(nx, ny) || seen[ny * size + nx]) continue;
          // Diagonals need both orthogonal neighbours, matching the A* rule.
          if (dx !== 0 && dy !== 0 && (!passable(x + dx, y) || !passable(x, y + dy))) continue;
          seen[ny * size + nx] = 1;
          queue.push(nx, ny);
        }
      }
      return false;
    };

    const reachable = [0, 1].map((t) =>
      groundReach(world.homePosition(t), world.homePosition(t === 0 ? 1 : 0)));

    const alive = [0, 1].map((t) => world.structuresOf(t).filter((s) => s.alive).length);
    const winner = world.winner;

    return {
      seed,
      decided: winner !== null,
      winner: winner === null ? 'timeout' : ['ALPHA', 'BRAVO'][winner],
      minutes: +(world.elapsed / 60).toFixed(1),
      /** Tiles the front moved per sample. Near zero is a trench line. */
      frontDrift: frontSamples === 0 ? null : +(frontDrift / frontSamples).toFixed(2),
      enemyBaseReachableOnFoot: reachable,
      sides: [0, 1].map((t) => ({
        team: ['ALPHA', 'BRAVO'][t],
        doctrine: agents[t].profile.name,
        army: world.unitsOf(t).length,
        peakArmy: peakArmy[t],
        typesFielded: seen[t].size,
        ofTypes: agents[t].profile.composition.length,
        structures: alive[t],
        coins: Math.round(world.economy.coins(t)),
        income: +world.economy.ledger(t).income.toFixed(1),
        tech: world.research.completedCount(t),
        hqLowestHealth: +hqLow[t].toFixed(2),
        idleShare: unitSamples[t] === 0 ? null
          : +(idleSamples[t] / unitSamples[t]).toFixed(3),
        idleBreakdown: idleReasons[t],
        parkedWhilePressedShare: contestedSamples[t] === 0 ? null
          : +(parkedSamples[t] / contestedSamples[t]).toFixed(3),
        strandedAtHomeShare: unitSamples[t] === 0 ? null
          : +(strandedSamples[t] / unitSamples[t]).toFixed(3),
        /*
         * `fightingAlone` is the streaming number: of everyone in contact, the
         * share with fewer than three friends within ten tiles. `committedShare`
         * is its counterpart — how much of the army is in the fight at all while
         * one is happening. Trickling looks like a high first number and a low
         * second one.
         */
        contact: {
          fightingAlone: contactSamples[t] === 0 ? null
            : +(unsupportedSamples[t] / contactSamples[t]).toFixed(3),
          committedShare: fightingArmySamples[t] === 0 ? null
            : +(contactSamples[t] / fightingArmySamples[t]).toFixed(3),
          assaultAlone: assaultContact[t] === 0 ? null
            : +(assaultAlone[t] / assaultContact[t]).toFixed(3),
          assaultSpread: spreadSamples[t] === 0 ? null
            : +(spreadTotal[t] / spreadSamples[t]).toFixed(1),
        },
        // Does every unit have a job, and do aircraft get one too?
        /*
         * The two failures visible from a screenshot: aircraft parked over a
         * quiet friendly position, and attacks that arrive as a column of
         * single units instead of as a force.
         */
        /** Did this side find a line to hold, and did it build one? */
        frontier: (() => {
          const grounds = world.holdingGrounds(t);
          const forward = world.structuresOf(t).filter((s) => {
            if (!s.alive) return false;
            const home = world.homePosition(t);
            return Math.hypot(s.centreX - home.gx, s.centreY - home.gy) > 22;
          });
          const onLine = forward.filter((s) => grounds.some((g) =>
            Math.hypot(s.centreX - g.gx, s.centreY - g.gy) < 16)).length;
          return {
            grounds: grounds.map((g) =>
              `${g.kind}(w${g.width},span${g.span},score${Math.round(g.score)})`),
            structuresForward: forward.length,
            structuresOnTheLine: onLine,
          };
        })(),
        posture: (() => {
          const ops = agents[t].officers.live;
          const air = world.unitsOf(t).filter((u) => u.isAirborne);
          const garrisonAir = air.filter((u) => {
            const id = agents[t].officers.operationOf(u.id);
            const op = ops.find((o) => o.id === id);
            return op ? op.isStatic : false;
          }).length;
          const staticMembers = ops.filter((o) => o.isStatic)
            .reduce((n, o) => n + o.members.size, 0);
          const strikeMembers = ops.filter((o) => !o.isStatic)
            .reduce((n, o) => n + o.members.size, 0);
          const oversized = ops.filter((o) => o.isStatic && o.members.size > 6).length;
          return {
            aircraftOnGarrison: `${garrisonAir}/${air.length}`,
            holdingVsAttacking: `${staticMembers} holding, ${strikeMembers} attacking`,
            oversizedGarrisons: oversized,

          };
        })(),
        assigned: (() => {
          const units = world.unitsOf(t);
          const inOp = units.filter((u) => agents[t].officers.operationOf(u.id) !== null);
          const air = units.filter((u) => u.isAirborne);
          const airInOp = air.filter((u) => agents[t].officers.operationOf(u.id) !== null);
          return {
            units: `${inOp.length}/${units.length}`,
            aircraft: `${airInOp.length}/${air.length}`,
            liveOps: agents[t].officers.live.length,
          };
        })(),
        enemyClosestToHq: Number.isFinite(closest[t]) ? +closest[t].toFixed(1) : null,
        ...(DETAIL ? { types: [...seen[t]].sort(), neverBuilt: blockers(t) } : {}),
      })),
    };
  }

  const started = Date.now();
  const results = SEEDS.map(playMatch);
  console.log(JSON.stringify({
    matches: results.length,
    minutesCap: MINUTES,
    realSeconds: +((Date.now() - started) / 1000).toFixed(1),
    results,
  }, null, 1));
} finally {
  await server.close();
}
