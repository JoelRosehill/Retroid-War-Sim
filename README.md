<h1 align="center">Retroid War Sim</h1>

<p align="center">
  <em>Two AI commanders fight an autonomous war in a 2.5D isometric simulation.</em>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/language-typescript-3178c6?style=flat-square&labelColor=0a0a0a&logo=typescript&logoColor=white">
  <img src="https://img.shields.io/badge/renderer-pixi.js-e72264?style=flat-square&labelColor=0a0a0a">
  <img src="https://img.shields.io/badge/build-vite-646cff?style=flat-square&labelColor=0a0a0a&logo=vite&logoColor=white">
  <img src="https://img.shields.io/badge/type-simulation-8a8a8a?style=flat-square&labelColor=0a0a0a">
</p>

---

A 2.5D isometric RTS **simulation** — two AI agents fight an autonomous war on a
procedurally generated map, rendered in early-2000s pixel art (SimCity 2000 /
Red Alert 2 lineage). There is no player: the camera directs itself toward the
action, which makes the output suitable for screen recording.

```bash
npm install
npm run dev        # http://localhost:5173
```

No API key, no account, no network calls. Maps can be authored by any AI you
like via a copy-paste prompt — see [Terrain generation](#terrain-generation).

---

## File structure

```
retroid-war-sim/
├── index.html                     `/`      — clean feed: boot overlay + canvas
├── admin/index.html               `/admin` — operator station, same match
├── vite.config.ts                 Vite config (one build input per page)
├── tsconfig.json                  Strict TypeScript
└── src/
    ├── entries/                   One module per page; each picks a ViewProfile
    ├── boot.ts                    Shared start-up; query-string options
    ├── Game.ts                    App bootstrap, fixed-timestep loop, debug hook
    │
    ├── core/
    │   ├── Views.ts               Presentation profiles: what each page draws
    │   ├── Config.ts              Tile metrics, sim rate, economy + camera tuning
    │   ├── RNG.ts                 Seeded mulberry32 + value-noise/fBm
    │   ├── MathUtils.ts           Clamp, damp, angle helpers, colour ops
    │   ├── ObjectPool.ts          Pool + swap-remove dense list
    │   └── SpatialHash.ts         Uniform-grid broad phase for proximity queries
    │
    ├── iso/
    │   ├── Iso.ts                 Grid ↔ screen projection, depth keys
    │   ├── DepthSorter.ts         Bucketed painter's-algorithm sort
    │   └── CinematicCamera.ts     Autonomous director: heat, framing, cuts, shake
    │
    ├── render/
    │   ├── PixelCanvas.ts         Integer-pixel raster surface → nearest texture
    │   ├── Palette.ts             Fixed colour ramps + per-team tinting
    │   ├── SpriteLibrary.ts       Bakes every texture at boot (chunked, async)
    │   ├── TerrainRenderer.ts     Terrain baked into per-chunk render textures
    │   └── sprites/
    │       ├── terrain.ts         Tiles, cliffs, decals, scatter props
    │       ├── units.ts           Infantry poses; extruded iso hulls + aircraft
    │       ├── structures.ts      Extruded building boxes + per-style ornaments
    │       ├── effects.ts         Explosions, muzzle flashes, tracers, beams
    │       └── apocalypse.ts      Warhead, fireball, mushroom, shadows, anomalies
    │
    ├── map/
    │   ├── BiomeTypes.ts          39 surfaces + 37 flora/landmark prop kinds
    │   ├── MapPlan.ts             The plan format models are asked to fill in
    │   ├── MapPrompt.ts           Builds the copy-paste prompt
    │   ├── PlanValidator.ts       Parses and repairs a pasted plan
    │   ├── PlanSource.ts          Stored plan, else procedural generator
    │   ├── MapGenerator.ts        Authored-plan and procedural map entry point
    │   ├── NaturalTerrain.ts      Uplift, erosion, Priority-Flood and ecosystems
    │   ├── StrategicTerrain.ts    Legacy symmetric terrain generator
    │   ├── StrategicTerrainTypes.ts Profiles, routes and generation report
    │   └── GameMap.ts             Flat typed-array tile storage
    │
    ├── pathfinding/
    │   ├── NavGrid.ts             Terrain + structure passability, move classes
    │   ├── AStar.ts               8-way A*, binary heap, versioned scratch
    │   └── PathService.ts         Budgeted request queue
    │
    ├── data/
    │   ├── types.ts               Entity/weapon schema, armour × damage table
    │   ├── infantry.ts            Category A — 10 types
    │   ├── buildings.ts           Category B — 20 types
    │   ├── defenses.ts            Category C — 10 types
    │   ├── vehicles.ts            Category D — 10 types
    │   ├── aircraft.ts            Category E — 10 types
    │   └── registry.ts            Lookup + producer index
    │
    ├── entities/
    │   ├── SimEntity.ts           Base class: spatial, team, health, view
    │   ├── Unit.ts                Path following, targeting, weapon servicing
    │   ├── Infantry.ts            Direct steering, medic/engineer support
    │   ├── Vehicle.ts             Accel/brake/turn radius, crushing
    │   ├── Aircraft.ts            Off-grid flight, altitude, ground shadow
    │   └── Structure.ts           Footprints, production queues, auras
    │
    ├── systems/
    │   ├── World.ts               Entity storage, layers, tick orchestration
    │   ├── EconomySystem.ts       Coin ledger, passive drip, rig multipliers
    │   ├── ProductionSystem.ts    Build validation, siting, spawn queues
    │   ├── TargetingSystem.ts     Threat-weighted acquisition
    │   ├── CombatSystem.ts        Hitscan/beam/ballistic, accuracy, splash
    │   ├── ProjectileSystem.ts    Pooled projectiles, parabolic + homing
    │   ├── ParticleSystem.ts      Pooled VFX
    │   ├── WorldEnd.ts            The world-destruction timeline (one clock)
    │   └── Wasteland.ts           Radial terrain conversion, dithered wavefront
    │
    ├── ai/
    │   ├── Profiles.ts            The two doctrines (data only)
    │   └── AIController.ts        Decision loop shared by both agents
    │
    └── ui/
        ├── HUD.ts                 Faction readouts, kill feed, clock
        ├── WorldEndView.ts        The apocalypse in world space
        ├── WorldEndOverlay.ts     Alert card, flash, fallout, NO RESULT card
        ├── NuclearShadows.ts      Silhouettes burned in at the flash
        ├── Anomalies.ts           What grows out of the dead ground
        └── MapStudio.ts           Copy-prompt / paste-json overlay
```

---

## Architecture

### Isometric projection (`src/iso/Iso.ts`)

```
screenX = (gx - gy) * tileWidth  / 2
screenY = (gx + gy) * tileHeight / 2 - elevation * ELEV_STEP
```

64×32 tiles, elevation as a separate 16px vertical step that never affects
depth ordering. `screenToGrid` inverts it; `depthKey` produces the sort key.

### Depth sorting (`src/iso/DepthSorter.ts`)

Entities sort by screen row (`gx + gy`) so objects lower on screen overlap those
higher up. Pixi's `sortableChildren` runs a comparison sort over the whole
container every frame; the keys here are bounded and mostly-sorted between
frames, so this uses a **bucket sort by screen row plus an insertion pass inside
each bucket**, then rewrites the child array in place.

### Rendering

All art is **generated at runtime** — the repo ships no image files. `PixelCanvas`
rasterizes into an RGBA buffer at 1:1 pixel scale, and `SpriteLibrary` bakes
~1,300 textures at boot (chunked, yielding to the event loop so the progress bar
animates). This makes per-team palette swaps free and keeps the hard-edged look
of the era intact.

Vehicles, aircraft and buildings are drawn as **extruded isometric boxes computed
from a facing angle**, so all 8 facings come from one routine rather than 8
hand-authored sprites per chassis. Infantry are drawn per-facing from a pose
table, because a humanoid silhouette doesn't survive being extruded. Only 5
facings are rasterized; the other 3 are horizontal mirrors.

Terrain is baked into **per-chunk render textures** (16×16 tiles each), turning
~9,200 tile sprites into one draw call per on-screen chunk. Tall props (pines,
dead trees) are deliberately excluded from the bake so units can walk *behind*
them and take part in depth sorting.

### Cinematic camera (`src/iso/CinematicCamera.ts`)

Combat events deposit "heat" on a coarse grid. Each frame the director finds the
hottest cluster, aims at its centre of mass, and sets zoom from the cluster's
spread. When a new engagement decisively outweighs the current one it **cuts**
rather than pans — a camera that drifts between two fights reads badly in a
clip. With no combat it drifts slowly over the centre of mass of all units.
Explosions add distance-attenuated shake.

### Simulation loop

Fixed **30 Hz** timestep with an accumulator, decoupled from rendering: a dropped
frame slows the picture, never the physics, so a recording made on a busy machine
still plays back at the right speed. Pausing stops the simulation but not the
camera, so a paused match can still be inspected.

### Performance

Measured in-browser with 84 units and 42 structures live:

| | cost |
|---|---|
| Simulation tick (all systems + both AI agents) | **0.24 ms** |
| View sync + depth sort, per frame | **0.07 ms** |

The load-bearing decisions: chunked terrain bake, bucketed depth sort, object
pooling for projectiles/particles, a spatial hash for proximity queries, and a
per-tick expansion budget in the path service (one order given to 80 units would
otherwise mean 80 full A\* searches inside a single tick).

---

## Entities

60 types across five categories, defined as strictly-typed data in `src/data/`.
Behaviour is shared by category (`Infantry`, `Vehicle`, `Aircraft`, `Structure`);
what distinguishes types is stats, weapons, visual parameters and ability hooks.
Adding a type is a data edit, not a new class.

| Category | Count | Mechanics |
|---|---|---|
| **A — Infantry** | 10 | A\* pathing, attack radius, per-unit state machine, medic/engineer support |
| **B — Buildings** | 20 | Grid-snapped footprint matrices that block ground pathing; production queues, income, repair auras |
| **C — Defense** | 10 | Proximity triggers (mines), parabolic trajectories (mortars), 360° auto-targeting turrets |
| **D — Machinery** | 10 | Acceleration, braking, turning radius, larger hitboxes, infantry crushing; hovercraft ignore water |
| **E — Flying** | 10 | Off-grid flight on an elevated layer, projecting a semi-transparent ground shadow that scales with altitude |

Damage is resolved through a **damage-type × armour-class** table, so composition
matters: bullets shred infantry and bounce off heavy armour; AT rockets invert it.

---

## Economy

A strict global coin ledger per agent, updated every tick.

- **Passive income** — a flat drip every agent receives unconditionally.
- **Active income** — each operational Mining Rig multiplies the drip; depots,
  generators and surviving supply trucks contribute smaller bonuses.
- **Purchasing** — every unit, building and defence is validated against the
  ledger in `ProductionSystem` *before* anything is instantiated. Nothing in the
  game can bypass it.

---

## The two agents

Both use the same controller (`AIController`); the difference is entirely data in
`Profiles.ts` — build order, army composition, attack thresholds, and how much
income goes into static defence.

- **ALPHA COMMAND** — rapid mechanisation. Early vehicle factory, cheap jeeps and
  light tanks, commits attack waves at 7 units, minimal fortification.
- **BRAVO LEGION** — fortify and escalate. Walls, wire, bunkers and turrets;
  banks a large reserve, techs to heavy tanks and bombers, waves at 16 units.

Each decision cycle evaluates coin balance, enemy positions, friendly unit
counts and base integrity, then emits build orders, production queue entries and
movement targets for clusters of units. Army composition targets scale off
**income**, not current army size — pegging the target to what you already have
makes it self-satisfying and the agent never expands past its opening force.

---

## Terrain generation

Procedural maps use `NaturalTerrain`: one of ten restricted regional profiles
(boreal, rust, urban, ash, swamp, crystal, temperate, autumn, volcanic or salt)
is chosen from the seed. Each profile has its own climate, cliff material,
forest ecology, flora, prop density and neutral-landmark pool; it cannot pull
assets from every environment at once.

Topology comes before clutter and is never mirrored. Domain-warped continental
relief is raised along several bent tectonic chains, cut by thermal and
stream-power erosion, then drained with an edge-seeded Priority-Flood pass.
Drainage accumulation decides where visible rivers form; real filled
depressions become lakes; the complete invisible drainage graph still carves
valleys, watersheds, wet ground and rain shadows. Height percentiles become
strict Z-1/Z0/Z1/Z2 water, valley, terrace and mountain tiers, with ground-level
shores and explicit paired ramps.

Fairness is audited instead of achieved by copying half the map. Spawn pairs are
selected from independent natural clearings by local buildable area, route
distance and resource parity. A generation-only high-cost A* proves they connect
and makes the smallest possible breach only when geology sealed the battlefield.
Four neutral sites are then placed independently—relay dishes, overpass piers,
refinery tanks and pipes, bunkers, geothermal vents, dropship wrecks, neutral
turrets or city ruins—so landmarks no longer appear as reflected pairs.

The living terrain now includes conifer, birch, old-growth and wet-forest
ecologies plus alpine meadow, with oak, willow, cedar, alder, fern, fallen logs,
heather and lily-pad assets alongside the original flora. All 39 terrain surface
ids and 47 non-empty prop types are native-resolution pixel art. Eight authored
tile variants, limited ramps, hard-edged low-frequency patches and nearest-
neighbour scaling keep it retro rather than turning procedural detail into blur.
Living-biome ramps use a restrained high-step colour lift, while tile lighting
and patch edges select palette colours through 4×4 ordered dithering instead of
alpha-blended gradients. Soil grain is drawn as sparse 2–3 pixel clusters, so a
close camera exposes deliberate pixel art without making the survey view noisy.

Ten smaller inhabited sites are rolled independently from the four guaranteed
strategic landmarks: woodland shack, fishing camp, ranger cabin, hunting lodge,
marsh stilt hut, farmstead, desert camp, ice-fishing hut, mountain shrine and
scavenger post. A successful roll still has to satisfy local geography—shore,
forest density, flat farmland, frozen water or nearby high ground—and sites keep
clear of spawns, strategic routes and one another. They retain the native biome
underfoot instead of arriving on a stamped generic pad.

An authored Map Studio plan still follows the older plan-expansion branch:
domain-warped biome borders, ridges, rivers and props, followed by its own final
connectivity repair. Both branches produce the same `GameMap` representation,
so rendering, movement, line of sight and the authoritative world do not need a
special case.

### Map Studio — author a map with any AI

Press **M**. Then:

1. Describe the battlefield you want.
2. **Copy prompt** — a complete, self-contained prompt lands on your clipboard.
3. Paste it into whatever model you like: DeepSeek, ChatGPT, Claude, a local
   model. It's a plain chat message; there is nothing to configure.
4. Paste the json it gives back into the right-hand box (or drop a `.json` file
   onto the panel).
5. **Load map & restart.**

There is no API integration at all — no key, no SDK, no provider lock-in, no
per-map cost beyond whatever you already pay your model of choice. The plan is
kept in `localStorage`, so it survives reloads until you clear it with **Use
procedural**.

**Why the prompt is so explicit.** Pasting into a chat box means nothing
enforces the schema — no `response_format`, no tool call, no structured output.
So `MapPrompt.ts` carries the entire contract itself: field list, constraints,
and a complete worked example. The counterpart is `PlanValidator.ts`, which
*repairs* rather than rejects, because every model gets small details wrong. It
handles markdown fences, prose wrapped around the json, trailing commas, rows a
character short, matrices given as arrays of characters, densities given as
percentages, unrecognised biome letters, and overlapping spawns. Only two things
are fatal: not being json at all, and having no biome matrix. Whatever it
repairs, it tells you.

The procedural seed still resolves through `PlanSource`, but `MapGenerator`
routes it into the hydrology-first terrain branch; authored plans keep their exact
matrix-driven branch. The sim is fully playable without opening Map Studio, and
the HUD says which source is in use.

---

## Controls and options

| Key | |
|---|---|
| `M` | Open Map Studio (pauses the match) |
| `Space` | Pause / resume the simulation (camera keeps running) |
| `1` `2` `3` | Simulation speed ×1 / ×2 / ×4 |
| `D` | Toggle the debug overlay |
| `Esc` | Close Map Studio |

Query-string options, so a recording session is reproducible:

```
?seed=1234           fixed seed — same map, same match, every time
?format=vertical     pin to a fixed capture frame — 9:16 for shorts
                     (also: landscape, square)
?prompt=...          pre-fills the Map Studio brief
```

`/`, `/view` and `/admin` fill their window: the picture is whatever shape the
monitor, phone or projector is, edge to edge, with no letterbox. The HUD is
anchored to the edges rather than laid out against a fixed frame, so the
operator station reflows with the rest.

`?format=` overrides that and pins a page to a capture resolution, which is
what a recording wants — one known frame whatever it was framed on. `/live` is
always 9:16 regardless, because its split screen only makes sense in portrait.

The operator station fits a 4:3 screen. The HUD is laid out against the room it
actually has rather than against a 1920-wide frame: the hotspot bar is sized to
the gap *between* the two team panels, and the commentary and intent bands are
sized to clear the minimap in the corner. Inside a team panel every line is
trimmed to the panel in *pixels* rather than in characters — a character count
is a proxy for width that only holds at one font size, and these lines are drawn
at four. The doctrine line is written tight enough to keep all four values
rather than lose the last one to an ellipsis. Verified clean from 1920x1080 down to
800x600 and 1024x600, and in portrait at 768x1024. Below about 600px wide the
two team panels can no longer sit side by side, which is a phone layout rather
than a small-screen one and is not attempted.

`window.__retroid` exposes the live simulation for composing shots:
`lookAtBase(team, zoom)`, `spawn(id, team, gx, gy)`, `place(id, team, gx, gy)`,
`setSpeed(n)`, `pause()`, `resume()`.

---

## Desktop launcher

`npm run desktop` drops a **Retroid War Sim** shortcut on the Windows desktop.
Double-clicking it opens a console and starts *both* halves — the world server
on 8080, which is the one simulation, and the page server on 5173 — then opens
the sim in a Chromium app window with no tab strip and no omnibox. Both servers
log into that console, and closing it stops both. Launching it a second time
attaches to what is already running rather than racing a second server onto the
port.

Re-run `npm run desktop` after moving the repo to repoint the shortcut, or
`... install-shortcut.ps1 -Remove` to take it off the desktop:

```bash
powershell -NoProfile -ExecutionPolicy Bypass -File tools/desktop/install-shortcut.ps1 -Remove
```

The icon is drawn, not sourced: [tools/desktop/make-icon.mjs](tools/desktop/make-icon.mjs)
authors the Golden Tank as character grids at 16x16 and 32x32 in the same ramps
as [src/render/Palette.ts](src/render/Palette.ts), then bakes every shipped
resolution as a whole-number multiple of one of them (16 -> 16/48,
32 -> 32/64/96/128/256) so no entry is ever resampled into mush. It writes
`public/favicon.ico`, which is also the browser tab icon for all four pages.
`npm run icon -- --preview` drops a magnified contact sheet in `.art/` for
checking the small sizes by eye.

## Running it across machines

The pages find the world server, the session service and the gift feed at
`<the host you loaded the page from>:8080`, so opening the frontend at a LAN
address — `http://192.168.1.50:5173/admin` — reaches a world server on that
same machine with no configuration. Vite already listens on every interface,
and the world server binds all of them too.

When the world server is on a *different* machine from the page, name it:

```
?world=ws://192.168.1.50:8080/live/world
?feed=http://192.168.1.50:8080/live/events
?session=http://192.168.1.50:8080
```

A page that cannot reach a world falls back to running the match by itself.
That fallback looks identical to success — same war, same map — except that
every operator control wired to the world stops doing anything, gift tests
included. So it says so: the boot line reads `no world server`, and the console
names the exact address it tried. The gift panel reports the fate of each test
gift rather than leaving a button that appears to do nothing.

## One war, several windows

**The world server is not optional.** Without it every page rolls its own seed
and runs its own private match — the operator station and the broadcast show
different battles, speeding one up does nothing to the others, and a gift on one
is invisible everywhere else. That looks exactly like the pages having desynced
from each other, and is really nothing being in charge. The desktop icon starts
it; by hand it is two terminals:

```bash
npm run world      # the one simulation, on 8080
```

```bash
npm run dev        # the pages, on 5173
```

A page with operator chrome says **STANDALONE** in the corner when it could not
find a world, and every page logs the address it tried.

The world server runs the only simulation. `/`, `/view`, `/admin` and `/live`
are spectators on it: they build the terrain from the seed, draw the entity
state that arrives over the socket, and step nothing themselves. Each page
keeps its own camera — that is what "several windows" means — but the war,
the clock, the speed and the replays are the world's.

**Replays are the world's decision.** Every page used to rank its own cues off
its own tape and cut on its own cooldown, so one battle produced a replay on
`/live` and none on `/admin`, at moments no two pages agreed on. The server
picks now and sends the cue; each page cuts the clip from the tape it already
built out of the snapshots, so no footage crosses the wire.

**The war holds still for a replay.** Between `replay` and `replayEnd` the
server stops stepping and stops sending snapshots. Without that the war ran on
for the fourteen seconds the audience spent looking at the past, and the return
to live was a lurch forward — which, with the speed turned up on `/admin`, is
what made replays look like time jumping backwards.

`window.__retroid.replay()` asks the world for one on demand, so a replay can
be watched on purpose instead of waiting for something to blow up. It lands on
every page at once, exactly like one the war raised itself.

## The end of the world

The 25,999-coin NUKE gift does what its one-line description always claimed:
*it ends the map.*

For a long time it could not. `SimEntity.strikeFloor` exists to stop a one-shot
munition taking a headquarters below a tenth of its health, so the most
expensive gift in the game was the one the engine was written to defeat — and
the reasoning was right, because a purchasable match-ender turns the broadcast
into a credit-card contest.

That argument rested on one assumption: that ending a match means somebody
**wins** it. This event removes it. Both armies are annihilated, both bases go,
and the match terminates as `no-result` — not a win, not a loss, and **not a
tie**. Nothing is added to either side's record, because nothing about the war
was settled. Money cannot buy a win here because there is no win on offer; it
buys the apocalypse, which is a different product.

So the floor takes one exemption, and it takes it in the safest possible way:
`SimEntity.annihilate` does not go through `takeDamage` at all. There is no flag
to set, no argument to pass and no clamp to bypass, so the guard is exactly as
strong for cruise missiles and orbital fire as it was before. `nuke.mjs` asserts
both halves of that.

**Forty seconds, from one number.** The whole sequence — the emergency
broadcast card, the eight-second descent, the flash, the shockwave, the mushroom
cloud, the thirteen-second survey, the result card — is a pure function of
*seconds since the launch was detected*. The server sends that one float and every page derives
the identical frame from it (`WorldEnd.runFromWire`). A sequence that stepped
its own clock on each client would drift, and a thirty-second set piece drifting
is four different apocalypses. Six seconds of it destroy the world; the other
thirty-two, plus the ten-second countdown played over the same wasteland, are
for looking at what happened — the camera comes down out of the wide shot during
the survey, because at full-map framing a nuclear shadow is one pixel.

It runs on **wall-clock** seconds, not simulation seconds: the operator's speed
switch multiplies the war, not the cinematic. At 10x a sim-timed sequence would
be over in three seconds, and the one second of silence before impact would be a
tenth of one.

**Nothing survives it.** Every unit on both sides including the donor's own,
every structure including both headquarters, every production queue, every
running buff, and the TITAN monuments — which is the point of this tier sitting
above TITAN in the ladder, since permanence is the only thing 7,000 coins buys
that 1,000 does not. Distance from the epicentre decides the *order* things die
in and how they die on screen; it never decides whether. When the ring passes
the last corner, `World.auditAnnihilation` runs on the authoritative world and
reports any clause that did not hold — the server logs `match N annihilated —
nothing alive, N tiles converted, NO RESULT`, or shouts if it could not.

**The map converts — all of it.** Every tile becomes wasteland in a radial wave
that trails the shockwave by a quarter second, through five bands — vitrified
glass, slag, ash, scorch, blight — plus two more for what was water, because a
lake has to visibly have gone somewhere. Verified by count: the audit fails on a
single unconverted tile and names any of the four map corners that were missed.
Both the pages and the server run the conversion; the server draws none of it
and converts anyway, because a map that is authoritative in every other respect
cannot be the one thing that opts out of its own assertion. They are real biomes
written into `GameMap`, not an overlay, so the existing chunk renderer repaints
them with no special-casing.
The wavefront is a two-to-three tile band where converted and unconverted tiles
are interleaved by an ordered dither, using the same Bayer thresholds the sprites
use for their soft edges — the map-scale gradient and the pixel-scale gradient
are one idea at two scales. `wear` and `tracks` are deliberately left alone, so
the routes both armies wore into the ground stay traceable across the glass.
None of it changes any rule: no cover, no hazard, no movement penalty. There is
nobody left for a rule to apply to.

**Nuclear shadows** are the cheapest idea in it and the best. At the instant of
the flash every unit and structure still standing leaves a flat black silhouette
angled away from the epicentre, and it never moves again.

Everything is authored as native pixel art at the game's own resolution:
palette cycling instead of simulated fire, integer shears instead of rotation,
ordered dithering instead of blur, and a chunky 12fps cadence against a game
running at 60. See `render/sprites/apocalypse.ts` — the rules are in its header,
and each one is there against a specific way a modern-looking effect would give
itself away inside a retro tile game.

**Accessibility.** The flash is the highest-risk half second in the product: it
ramps in over 120ms and out over 380ms, peaks below full white, and happens
exactly once — the probe counts the transitions. Nothing in the sequence
oscillates faster than about 4Hz, including the corrupted tiles. Under
`prefers-reduced-motion` the white-out becomes a desaturation with a contained
bloom, the shockwave holds as a single outline, the cap stops churning and the
survey camera holds still. The siren, the silence at 00:01, the late boom and
the geiger clicks carry the whole sequence for anyone who cannot see it well.

**Nothing lands on a dying map.** Once the lock is taken the gift queue is
drained rather than paused: every gift is credited on screen by name and carried
into the next world, where it is re-entered through the ordinary feed. A second
NUKE is carried too — never fired, never swallowed. One apocalypse per match,
and one is never started on a world less than 60 seconds old; that order is
*held* and fires the moment the world is old enough.

```bash
node tools/headless/nuke.mjs
```

## Idling

With no page connected the server stops. No ticks, no target ranking, and — the
part that costs money — no advisor calls, because the request is counted down in
`AIController.update` and an agent that is never updated never asks. The log
says `nobody watching — idle`, and the first page to connect starts it again
from exactly where it stopped. A finished match gets its full hold again when
someone arrives, rather than whatever was left of it when the last viewer left.

## Scripts

```bash
npm run dev          # dev server
npm run build        # typecheck, then production build
npm run typecheck    # tsc --noEmit
npm run preview      # serve the production build
npm run sim          # play matches headlessly and report what happened
npm run world        # the authoritative world server, on 8080
npm run icon         # bake the app icon
npm run desktop      # put a launcher on the Windows desktop
```

`npm run sim` runs the real simulation in Node with the renderer stubbed out, so
a 25-minute match takes a second or two instead of 25 minutes:

```bash
npm run sim -- --seeds 4471,88,1337 --minutes 25   # balance sweep
npm run sim -- --seed 4471 --detail 1              # why a unit never appeared
```

See [tools/headless/README.md](tools/headless/README.md).

The only runtime dependency is `pixi.js`. Everything else — the art, the map
format, the AI — is in this repo.
