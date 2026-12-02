/**
 * Is a theatre map a network of places worth fighting for, and is it fair?
 *
 * The phase-1 gate of the THEATRE update. For each seed: the plan the map
 * generator laid down (sites, regional bases, roads, the fairness audit), the
 * match it opens (everything stood up, the bases still joined by ground), and
 * ten minutes of real war (both sides researching, sites changing hands).
 *
 *   node tools/headless/theatre.mjs --seeds 4471,88,1337 --minutes 10
 */
import { createServer } from 'vite';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const tools = resolve(root, 'tools/headless');
const args = new Map();
for (let i = 2; i < process.argv.length; i += 2) args.set(process.argv[i].replace(/^--/, ''), process.argv[i + 1]);
const SEEDS = (args.get('seeds') ?? '4471,88,1337').split(',').map(Number);
const MAP = Number(args.get('map') ?? 448);
const MINUTES = Number(args.get('minutes') ?? 10);

globalThis.localStorage ??= { getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {} };
const server = await createServer({
  root, logLevel: 'error', server: { middlewareMode: true, hmr: false },
  resolve: { alias: { 'pixi.js': resolve(tools, 'pixi-stub.js') } },
  plugins: [{ name: 'headless-stubs', enforce: 'pre',
    resolveId: (id) => (/(^|[\\/])render[\\/]SpriteLibrary(\.ts)?$/.test(id) ? resolve(tools, 'sprites-stub.js') : null) }],
});
const load = (p) => server.ssrLoadModule(p);

let ok = 0;
let bad = 0;
const pass = (m) => { ok++; console.log(`  ok    ${m}`); };
const fail = (m) => { bad++; console.log(`  FAIL  ${m}`); };
const check = (cond, m) => (cond ? pass(m) : fail(m));

try {
  const [{ World }, { generateMap }, { resolveMapPlan }, { seedBases, seedOutposts },
    { AIController }, { PROFILES }, theatreMod, config] = await Promise.all([
      '/src/systems/World.ts', '/src/map/MapGenerator.ts', '/src/map/PlanSource.ts',
      '/src/systems/Bootstrap.ts', '/src/ai/AIController.ts', '/src/ai/Profiles.ts',
      '/src/map/Theatre.ts', '/src/core/Config.ts'].map(load));
  const { SpriteLibrary } = await load('/src/render/SpriteLibrary.ts');
  const { TerrainRenderer } = await load('/src/render/TerrainRenderer.ts');
  const { SITE_INFO } = theatreMod;
  const sprites = await SpriteLibrary.bake(0, () => {});
  const DT = config.SIM_DT;

  // --- The small map is untouched -------------------------------------------------
  console.log('\n96 tiles: no theatre');
  {
    const plan = resolveMapPlan(88);
    const map = generateMap({ size: 96, seed: 88, plan: plan.plan, source: plan.source });
    const world = new World(map, sprites, new TerrainRenderer(map, sprites), 88);
    seedBases(world);
    seedOutposts(world);
    let roads = 0;
    for (let i = 0; i < map.road.length; i++) roads += map.road[i];
    check(map.theatre === null && roads === 0, 'no plan and no roads below theatre size');
    check(world.outposts.length >= 4 && world.outposts.every((o) => o.kind === 0),
      `the small map keeps its research stations (${world.outposts.length})`);
    check(world.structuresOf(0).every((s) => s.def.id !== 'regionalBase'), 'and no regional bases');
  }

  for (const seed of SEEDS) {
    console.log(`\n${MAP} tiles, seed ${seed}`);
    const t0 = performance.now();
    const plan = resolveMapPlan(seed);
    const map = generateMap({ size: MAP, seed, plan: plan.plan, source: plan.source });
    const generated = performance.now() - t0;
    const theatre = map.theatre;
    if (!theatre) { fail('no theatre plan on a theatre-sized map'); continue; }

    // --- The plan --------------------------------------------------------------------
    const kinds = {};
    for (const site of theatre.sites) {
      const label = SITE_INFO[site.kind].label;
      kinds[label] = (kinds[label] ?? 0) + 1;
    }
    const a = theatre.audit;
    console.log(`  generated in ${generated.toFixed(0)} ms · ${theatre.sites.length} sites `
      + JSON.stringify(kinds));
    console.log(`  ${theatre.bases.length} regional bases · ${theatre.links.length} road links `
      + `· ${theatre.roadTiles} road tiles · audit after ${a.attempts} roll(s):`
      + ` reach ${a.reach.map((v) => v.toFixed(0)).join(' v ')},`
      + ` value ${a.value.join(' v ')}, base depth ${a.baseReach.map((v) => v.toFixed(0)).join(' v ')}`);
    check(theatre.sites.length >= 24 && theatre.sites.length <= 32,
      `24-32 sites (${theatre.sites.length})`);
    check(a.fair, 'fair: reach and value within 10%, base depth within 20%');

    const nodes = theatre.nodes.length;
    const parent = [...Array(nodes).keys()];
    const find = (x) => (parent[x] === x ? x : (parent[x] = find(parent[x])));
    for (const link of theatre.links) parent[find(link.a)] = find(link.b);
    const groups = new Set([...Array(nodes).keys()].map(find)).size;
    check(groups === 1, `every home, base and site is on the road network (${groups} group(s))`);
    const perTeam = [0, 1].map((t) => theatre.bases.filter((b) => b.team === t).length);
    check(perTeam[0] === perTeam[1] && perTeam[0] >= 2, `regional bases ${perTeam.join(' v ')}`);

    // --- The match it opens ----------------------------------------------------------
    const world = new World(map, sprites, new TerrainRenderer(map, sprites), seed);
    const flip = ((seed >>> 3) & 1) === 1;
    const profiles = flip ? [PROFILES[1], PROFILES[0]] : [PROFILES[0], PROFILES[1]];
    const agents = [
      new AIController(world, 0, profiles[0], seed + 11),
      new AIController(world, 1, profiles[1], seed + 29),
    ];
    seedBases(world);
    seedOutposts(world);
    world.analyseTerrain();
    const cores = [0, 1].map((t) => world.structuresOf(t).filter((s) => s.def.id === 'regionalBase').length);
    check(cores[0] === perTeam[0] && cores[1] === perTeam[1], `every regional base stood up (${cores.join(' v ')})`);
    check(world.outposts.length === theatre.sites.length, `every site stood up (${world.outposts.length})`);
    check(world.groundRouteBetweenBases(), 'the two headquarters are still joined by ground');
    const home = world.homePosition(0);
    const stranded = world.outposts.filter((o) => !world.sameLandmass(o.centreX, o.centreY, home.gx, home.gy));
    check(stranded.length === 0, `every site can be walked to (${stranded.length} cannot)`);

    // --- Ten minutes of war ------------------------------------------------------------
    const ticks = Math.round((MINUTES * 60) / DT);
    const wall = performance.now();
    for (let i = 0; i < ticks && world.winner === null; i++) {
      for (const agent of agents) agent.update(DT);
      world.update(DT);
    }
    const speed = (MINUTES * 60) / ((performance.now() - wall) / 1000);
    const held = [0, 1].map((t) => world.outposts.filter((o) => o.owner === t).length);
    const research = [0, 1].map((t) => world.research.snapshot(t));
    const rp = research.map((r) => r.spent + r.points);
    const income = [0, 1].map((t) => world.economy.ledger(t).income);
    const siteIncome = [0, 1].map((t) => world.siteIncome(t));
    const army = [0, 1].map((t) => world.unitCount(t));
    console.log(`  after ${MINUTES} min (${speed.toFixed(1)}x real time): sites held ${held.join(' v ')},`
      + ` research ${rp.map((v) => v.toFixed(0)).join(' v ')} (${research.map((r) => r.completed.size).join(' v ')} techs),`
      + ` income ${income.map((v) => v.toFixed(0)).join(' v ')} (${siteIncome.join(' v ')} from sites),`
      + ` army ${army.join(' v ')}`);
    check(rp[0] > 0 && rp[1] > 0, 'both sides are researching');
    check(held[0] + held[1] >= 4, `sites are being taken (${held[0] + held[1]} held)`);
  }

  console.log(`\ntheatre ok=${ok} FAIL=${bad}`);
} finally {
  await server.close();
}
process.exit(bad > 0 ? 1 : 0);
