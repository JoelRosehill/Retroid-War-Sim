# Headless match runner

Plays real matches in Node — no browser, no GPU, no waiting.

```bash
npm run sim -- --seeds 4471,88,1337 --minutes 25
npm run sim -- --seed 4471 --detail 1
```

A 25-minute match takes a second or two instead of 25 minutes, and a sweep of
seeds reuses one loaded module graph. Everything it reports comes from the same
`World`, `AIController` and `Profiles` the game runs; only the renderer is
replaced.

## Why it exists

The simulation used to be observable only through the page, and a browser tab
stops receiving animation frames the moment it is hidden — so the match stops
too. Questions that need ten or twenty minutes of match time ("does either side
ever get aircraft up?", "do matches reach a decision?", "which unit types never
appear?") were slow at best and impossible when the tab was in the background.

## What is faked

| Replaced | With | Why it is safe |
| --- | --- | --- |
| `pixi.js` | `pixi-stub.js` | The sim only parks sprites in a scene graph; it never reads a pixel back. |
| `render/SpriteLibrary` | `sprites-stub.js` | Baking rasterises hundreds of sprites through a 2D canvas. Shape matters, pixels do not. |
| `TerrainRenderer.bake()` | not called | Baking is the only step needing a GPU, and it produces chunk textures nothing in the simulation consults. |
| `localStorage` | empty store | Gives the map generator its procedural default, so runs carry no per-machine state. |

The stubs implement only the surface the game actually calls. A missing method
throws rather than quietly returning nothing — that failure is a real signal
that simulation code has reached into the renderer, which is worth knowing.

Seeding uses `src/systems/Bootstrap.ts`, the same module `Game` calls, and the
same seed-driven doctrine flip — so a seed here reproduces the seed in the page.

## Use `--minutes 45`, not 20

A war in this simulation concludes at a **median of 28 minutes**. Measured over
eight seeds: a 20-minute cap decides 2 of 8, and the same seeds at 45 minutes
decide 5 of 8. The cap was not measuring how decisive the AI is, it was cutting
matches off eight minutes before they typically finish.

This cost real work. Four separate "fixes" were made and measured against a
20-minute cap that reported stalemates which were not there — barrier length was
blamed three times and a border-pinning change was shipped and reverted, when
switching barriers off entirely produced the same 0/8. **A configuration that
looks undecisive at 20 minutes should be re-run at 45 before anything is changed
in response to it.**

## Reading the output

`--detail 1` adds `types` (every unit type that reached the field) and
`neverBuilt`, which names the gate that stopped each one:

- `tech not researched` — the research never completed
- `no producer defined` — **a data bug**: no building lists it in `produces`
- `no <building> built` — the producer never got built
- `affordable but never queued` — everything was in place; production chose otherwise

That last distinction is the point of the tool. "Never appeared" sends you
reading the whole production path; `no airfield built` points at one line of a
build order.

### Does the army attack as an army?

`contact` answers the most-reported fault in the simulation — "they attack one
at a time" — with numbers rather than opinion:

- `assaultSpread` — mean distance of a committed assault squad from its own
  centre of mass. A wave that goes in together is a small number; a column
  trickling in over two minutes is a large one. **The headline metric.**
- `assaultAlone` — of the troops in an ordered attack who are in contact, the
  share with fewer than three squadmates within ten tiles. Floored by wave
  size: a four-unit wave that loses two reads as 1.0 however well it fought.
- `fightingAlone` / `committedShare` — the same questions asked of the whole
  army. Both are contaminated by the losing side's remnants, so read them as
  context, not as a verdict.

## where.mjs

```bash
node tools/headless/where.mjs <seed> <team> <minutes>
```

One match, one side, sampled every sim-minute: how the army divides between
garrisons, assaults, start lines and nothing at all, and — for the largest
attack — how far each committed unit is from the objective it was sent to.

`run.mjs` reports aggregates, which is the right shape for "did this change
help". This answers the different question of *where the army actually is*, and
it is what turned "attacks trickle in" into "the median committed unit is
thirty-four tiles from its own objective and the furthest is sixty-three."

## reach.mjs

```bash
node tools/headless/reach.mjs <seed> [<seed> ...]
```

Floods the ground grid every sim-minute and prints the minute the route between
the two bases opens or closes.

`run.mjs` measures `enemyBaseReachableOnFoot` once, at the end of the match, so
`[false, false]` is ambiguous — a map with no route and a route that got walled
off look identical and need opposite fixes. This distinguishes them, and it is
what proved that one timeout seed had separate landmasses from the first frame
while another was traversable throughout and simply never fought.

Note that the two disagree: the end-of-match figure in `run.mjs` has reported
`false` for maps this reports as connected all the way through. Trust this one.

## scale.mjs

```bash
node tools/headless/scale.mjs --map 448 --units 800 --seconds 60
```

The theatre-scale gate. Generates a map, checks long routes against the
uncapped tile search (found, every step legal, length against the optimum),
then marches an army across the board and reports tick cost and simulation
speed.

Long routes go through `src/pathfinding/RegionGraph.ts`: 16-tile clusters,
crossings on their borders, and one shortest-path tree per destination shared
by every unit sent there. Measured at 448 tiles with 800 units: tick p95
1.7 ms, 22.8x real time. Before it, a 208-tile match ran at about 7x and most
long path requests came back empty.

`--routes 0` skips the route checks when only the tick matters.
