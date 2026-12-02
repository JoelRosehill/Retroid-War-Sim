# The world server

One simulation. Every page is a window onto it.

```bash
node tools/live/world-server.mjs                    # start the world
node tools/live/world-server.mjs --user youraccount # + real gifts from your live room
node tools/live/world-server.mjs --simulate         # + synthetic gifts, for testing
npm run dev                                         # then open / , /admin , /live
```

This process owns the map, both commanders, the clock, the speed, the match
lifecycle and every gift that lands. `/`, `/admin` and `/live` open a socket to
it, build the terrain from the seed it names, and draw the entity state it sends.
They simulate nothing. So a speed change, a pause or a test gift on `/admin` is a
change to the world that `/live` is showing, and the pages cannot drift apart —
they are not three copies of one war any more, they are three views of it.

Check it without a browser:

```bash
node tools/headless/world.mjs                  # what is on the wire, and what it costs
node tools/headless/world.mjs --speed 2        # ask the world for 10x
node tools/headless/world.mjs --gift Rose --team 1
```

## Why it is a server and not a shared seed

The pages used to agree on a *seed* and each run its own match. That is cheaper —
a few dozen bytes instead of a stream — and it worked for exactly as long as the
simulation stayed deterministic. It stopped the moment a general started asking a
language model what to do, because two pages asking the same question get
different answers, and it also could not survive the speed control: a page
running its own copy at 10x is running a different war from the page next to it.

It was measured failing in a duller way first. The handshake omitted `startedAt`,
so every page rejected the session and rolled a seed of its own — three tabs,
three unrelated battles, no error anywhere.

## The DeepSeek key

Read from `.env.local` by the world server, and it stays in that process. Better
than the arrangement it replaces: every open tab used to run its own pair of
generals and make its own calls, so watching the broadcast on three screens cost
three times as much. One world now asks the questions, once.

`--advisor local` turns it off and plays on local doctrine.

## Falling back

With no world server, a page joins the older shared-seed session, and with no
session it rolls a seed and plays alone. `?seed=1234` skips both deliberately —
that is how one specific battle gets examined, and it is also the only mode where
an authored Map Studio plan is used, because the server has no localStorage to
read one from.

## Gifts

Viewer gifts become reinforcements on the battlefield.

```bash
npm i tiktok-live-connector                    # once, for the real feed
```

The account has to be live at the time. Every gift TikTok sends is handled,
including ones not in the table below — unknown gifts fall back to an effect
chosen by their coin value, because a viewer who spends coins and sees nothing
happen is the worst thing this system can do.

For testing without an audience, `--simulate` on the world server generates
events; `tools/live/server.mjs` is the standalone gift middleware, still there for
pages running their own simulation:

```bash
node tools/live/server.mjs --simulate          # synthetic events
node tools/live/server.mjs --simulate --storm  # + a 40-gift burst every 20s
```

Synthetic events use `TEST_VIEWER_n` as the sender, carry a `simulated` flag on
the wire, and make the broadcast page display **SIMULATED FEED — NOT REAL GIFTS**.
They exist because the pipeline has to be measurable without a live audience:
the spawn rate was 120 units a second and the population was unbounded until a
synthetic load test caught both. A test fixture must never be mistakable for the
thing it stands in for.

Then open `/live?format=vertical` — the broadcast page, 1080x1920, split screen.
`?feed=http://host:8080/live/events` points it at a middleware on another machine.

## Shape of it

    TikTok room ──► world-server.mjs ──► LiveFeed ──queue──► LiveReinforcements
    /admin test button ──intent──►│      (rate limit)        (spawn + disperse)
                                  │                                │
                                  │                       officer corps takes over
                                  │
                                  ▼  snapshots, 15/s
                        /  ·  /admin  ·  /live

Everything a page can ask for is intent — a gift, a speed, a pause, the next
match. Nothing a page does spawns anything locally, which is what stops five open
tabs from spawning five copies of every rose.

## The two limits that matter

Both were found by load test, not by reasoning.

**Spawns per tick.** A combo streak delivers hundreds of gifts in one instant.
Everything queues and drains at six units a *second*. Verified: 1,000 units queued at once arrive
over three minutes rather than in eight seconds, no crash, no dropped frames.

The rate is per second, never per frame. The blueprint's "5-10 per frame" is
150-300 a second at this tick rate — it filled the map inside the first minute —
and a per-frame rate silently changes meaning with the frame rate, which on a
live stream is the one number that varies.

**Population.** The one the rate limit does *not* solve, and the one that kills a
long stream. Gifts accumulate all day, and rate-limiting the burst only changes
how fast you reach an unplayable army. Measured without a cap: 3,618 units alive,
frame time from 17 ms up to 347 ms, worst frame over a second — a stream dying
slowly, which reads as the game being bad rather than a limit being hit. Capped at
400 a side, frame time stays flat: 22.6 ms at the start, 22.8 ms after nine
thousand frames of storms.

Over the cap, gifts pay into that side's treasury instead of adding bodies. A
viewer who spent coins always gets something.

## Before going live

`tiktok-live-connector` is an unofficial client for a private API. It reads public
events from a live room and needs no login, but TikTok can change the protocol
without notice, and whether using it fits their terms is a decision for whoever
runs the stream. It is imported lazily, so everything here works without it.

Install it only when you want the real feed:

```bash
npm i tiktok-live-connector
```

## Sides

A viewer's team comes from a hash of their username, not from which gift they
sent. Splitting by gift name — roses to one side, everything else to the other —
makes the teams wildly unequal, because a rose is the cheapest and commonest gift
on the platform. Hashing the sender gives each viewer a stable side for the whole
stream, which is also better television: the same people keep backing the same
army.

## Screen layout

TikTok's own interface covers the bottom third of the screen and the right edge.
The gift legend sits at the very top, the event ticker and team totals straddle
the centre seam, and the bottom third is left empty.
