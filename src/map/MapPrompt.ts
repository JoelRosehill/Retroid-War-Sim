/**
 * Builds the copy-paste prompt used to author a map.
 *
 * This is deliberately model-agnostic: paste it into DeepSeek, ChatGPT, Claude,
 * a local model, anything. That means we cannot rely on schema enforcement
 * (`response_format`, `output_config.format`, tool calls) — none of it exists
 * in a plain chat box. So the prompt has to carry the whole contract itself:
 * the field list, the constraints, and a complete worked example.
 *
 * The matching forgiveness lives in `PlanValidator.normalizePlan`, which
 * repairs the small mistakes every model makes rather than rejecting outright.
 */

export const COARSE_MIN = 8;
export const COARSE_MAX = 24;

export interface PromptOptions {
  /** The designer's brief, e.g. "a frozen mountain pass". */
  brief: string;
  /** Preferred matrix resolution; the model may deviate within limits. */
  size?: number;
  /** Battlefield edge in tiles, so the brief can be scaled to it. */
  mapTiles?: number;
}

/**
 * Terrain advice that depends on how much ground there is.
 *
 * A feature that reads as a decisive chokepoint on a 72-tile map is a footnote
 * on a 208-tile one, and a big map full of open ground produces a boring war:
 * armies never meet anywhere in particular. So the guidance asks for more
 * structure, and more distinct routes, as the map grows.
 */
function scaleGuidance(mapTiles: number): string {
  if (mapTiles <= 84) {
    return [
      `The battlefield is ${mapTiles}x${mapTiles} tiles — small and close-quarters.`,
      'Keep it simple: one clear watercourse or ridge between the two spawns and',
      'a single obvious crossing. Do not subdivide it further; there is not room.',
    ].join('\n');
  }
  if (mapTiles <= 112) {
    return [
      `The battlefield is ${mapTiles}x${mapTiles} tiles.`,
      'Aim for two or three distinct approach routes between the spawns, with',
      'cover along at least one of them and open ground on another.',
    ].join('\n');
  }
  if (mapTiles <= 168) {
    return [
      `The battlefield is ${mapTiles}x${mapTiles} tiles — large. Armies will take a`,
      'long time to cross it, so the middle has to be worth fighting over.',
      'Give it three or four separate routes, a defensible central feature, and',
      'terrain variety between the spawns rather than one uniform expanse.',
      'Scatter buildable clearings across the middle for forward bases.',
    ].join('\n');
  }
  return [
    `The battlefield is ${mapTiles}x${mapTiles} tiles — theatre scale.`,
    'Treat it as several linked regions rather than one map: distinct basins,',
    'ridgelines and watersheds, each with its own character, connected by a',
    'handful of named-feeling corridors and crossings. Leave generous buildable',
    'clearings well away from both spawns — forward bases and captured ground',
    'are what make a map this size playable rather than a long empty walk.',
  ].join('\n');
}

const BIOME_LEGEND = [
  'w = water     — impassable to ground units (hovercraft excepted), cannot be built on',
  's = sand      — open, slightly slow, typically a shoreline',
  'g = grass     — open, normal speed, light tree cover',
  'p = plains    — open, fastest, sparse',
  'f = forest    — passable but slow, heavy cover, dense pines',
  'u = mud       — passable, slowest open terrain, churned and bleak',
  'r = rock      — badlands, slow, raised, scattered boulders',
  'm = mountain  — impassable, raised high, forms walls and chokepoints',
].join('\n');

const EXAMPLE = `{
  "name": "Kessler Ford",
  "summary": "A shallow river crossing overlooked by pine ridges on both banks.",
  "coarse": {
    "width": 12,
    "height": 12,
    "rows": [
      "mmrrggppggrr",
      "mrrggppppggr",
      "rrggppppppgg",
      "rggppwwppppg",
      "ggpppwwpppgg",
      "gfppwwwwppgg",
      "ffppwwwwppgf",
      "ggppwwwwppff",
      "ggpppwwpppgg",
      "rggppwwppppg",
      "rrggppppppgg",
      "mrrggppppggr"
    ]
  },
  "ridges": [
    { "x1": 0.05, "y1": 0.15, "x2": 0.35, "y2": 0.05, "height": 3 },
    { "x1": 0.70, "y1": 0.90, "x2": 0.98, "y2": 0.70, "height": 2 }
  ],
  "rivers": [
    { "points": [{ "x": 0.5, "y": 0.0 }, { "x": 0.45, "y": 0.5 }, { "x": 0.5, "y": 1.0 }], "width": 3 }
  ],
  "props": {
    "pineDensity": 0.6,
    "rockDensity": 0.25,
    "craterDensity": 0.05,
    "mudTrackDensity": 0.08
  },
  "spawns": {
    "alpha": { "x": 0.12, "y": 0.15 },
    "bravo": { "x": 0.88, "y": 0.85 }
  }
}`;

/** The full prompt, ready for the clipboard. */
export function buildMapPrompt(opts: PromptOptions): string {
  const mapTiles = opts.mapTiles ?? 96;
  // A bigger battlefield needs a finer plan, or the expansion smears a handful
  // of coarse cells across an enormous area and every feature turns to mush.
  const suggested = opts.size ?? Math.round(mapTiles / 6);
  const size = Math.max(COARSE_MIN, Math.min(COARSE_MAX, suggested));
  const brief = opts.brief.trim() || 'A contested valley with mixed cover and a central watercourse.';
  const guidance = scaleGuidance(mapTiles);

  return `You are designing the terrain for a 2.5D isometric real-time-strategy battle
simulation, in the visual tradition of Red Alert 2 and SimCity 2000.

Reply with ONE json object and nothing else. No markdown code fences, no
explanation before or after, no trailing commas.

## The brief

${brief}

## Scale

${guidance}

## What you are producing

A COARSE biome matrix, roughly ${size}x${size} (minimum ${COARSE_MIN}, maximum ${COARSE_MAX}
in each direction). You are not drawing individual tiles — a procedural expander
blows this up to a 96x96 battlefield and adds all the fine detail: warped biome
borders, cliff faces, tree scatter, craters, shorelines. Your job is the large
readable shapes.

## Biome codes

Each character in a row is one biome:

${BIOME_LEGEND}

## The json shape

- name              string. Short evocative battlefield name.
- summary           string. One sentence, shown in the game's HUD.
- coarse.width      integer, ${COARSE_MIN}-${COARSE_MAX}.
- coarse.height     integer, ${COARSE_MIN}-${COARSE_MAX}.
- coarse.rows       array of exactly coarse.height strings. Every string must be
                    exactly coarse.width characters long, using only the codes
                    above. This is the single most common mistake — count them.
- ridges            array of raised mountain lines. Each has x1, y1, x2, y2 as
                    fractions of the map from 0 to 1, and height in elevation
                    steps from 1 to 4. Use [] for none.
- rivers            array of watercourses. Each has points (an array of {x, y}
                    fractions from 0 to 1, in order) and width in tiles, 1 to 6.
                    Use [] for none.
- props             four densities from 0 to 1: pineDensity, rockDensity,
                    craterDensity, mudTrackDensity. The last two are not tile
                    coverage: craterDensity buys a small number of shelled
                    patches and mudTrackDensity buys whole roads laid across the
                    map, one at 0.0 and four at 0.2 or above. Keep both low —
                    a battlefield that already looks fought-over has nowhere
                    left to show what happens in this battle.
- spawns            alpha and bravo, each {x, y} as fractions from 0 to 1. These
                    are the two armies' starting bases.

## Design rules

1. The two armies must be able to REACH each other on foot. Leave a broad,
   mostly-traversable corridor. Water and mountains make chokepoints, never a
   complete wall across the map.
2. Put the two spawns far apart — opposite corners or opposite edges — on solid
   buildable ground, each with open space around it for a base. Never place a
   spawn on water or mountain.
3. Prefer a few large legible shapes over noise. A river, a ridge, a forest
   belt, an open plain. The expander adds texture; you provide composition.
4. Make the topology competitively symmetric: use either an X-axis mirror or a
   180-degree point rotation. Every mountain wall, water barrier and protected
   approach on one side needs an equivalent counterpart on the other. Symmetry
   applies to tactical value, not to decorative tile-for-tile noise.
5. Compose the map as a small number of contiguous districts. Boundaries between
   low ground, terraces and high ground should create readable valleys and
   chokepoints; leave explicit, deliberate crossings rather than accidental gaps.
6. Give the map one strong environmental identity. Use only the biome codes that
   serve that identity instead of mixing every surface into one map.

## Example of the exact format expected

${EXAMPLE}

Now produce the json for the brief above.`;
}

/** Shorter reminder used when a model's first attempt failed validation. */
export function buildRepairPrompt(problems: readonly string[]): string {
  return `That json had the following problems:

${problems.map((p) => `- ${p}`).join('\n')}

Reply with the corrected json object only. No fences, no commentary. Pay
particular attention to row lengths: coarse.rows must contain exactly
coarse.height strings, each exactly coarse.width characters long.`;
}
