/** Global tuning constants. Everything spatial is derived from TILE_W/TILE_H. */

export const TILE_W = 64;
export const TILE_H = 32;
export const HALF_W = TILE_W / 2;
export const HALF_H = TILE_H / 2;

/** Screen pixels a tile rises per elevation step. */
export const ELEV_STEP = 16;

/** Simulation runs on a fixed timestep; rendering interpolates between ticks. */
export const SIM_HZ = 30;
export const SIM_DT = 1 / SIM_HZ;
export const MAX_CATCHUP_TICKS = 5;

/** Default battlefield edge, in tiles. Overridable per match. */
export const MAP_SIZE = 96;

/**
 * Selectable battlefield sizes.
 *
 * Cost scales with the square: 192 is four times the tiles of 96, and terrain
 * baking, the nav grid and every A* search scale with it. The labels say what
 * each size is actually for rather than just how big it is.
 */
export const MAP_SIZE_PRESETS: readonly { size: number; name: string; note: string }[] = [
  { size: 72,  name: 'Skirmish',  note: 'Bases almost in contact; constant fighting' },
  { size: 96,  name: 'Standard',  note: 'The tuned default' },
  { size: 128, name: 'Large',     note: 'Room to manoeuvre and flank' },
  { size: 160, name: 'Huge',      note: 'Long approaches; forward bases matter' },
  { size: 208, name: 'Vast',      note: 'A sprawling war on one front' },
  { size: 448, name: 'Theatre',   note: 'Many fronts, many battalions, an hour of war' },
];

export const MAP_SIZE_MIN = 64;
/**
 * 448, a multiple of the 16-tile cluster the long-range pathfinder and the
 * terrain renderer both cut the map into.
 *
 * It was 224 while a tile search had to cross the whole board in one request
 * and every terrain chunk was baked at boot. Neither is true any more: see
 * `pathfinding/RegionGraph` and `TerrainRenderer`.
 */
export const MAP_SIZE_MAX = 448;
/** The size at which a map is fought as a theatre rather than as one battle. */
export const THEATRE_SIZE = 320;

export function clampMapSize(value: number): number {
  if (!Number.isFinite(value)) return MAP_SIZE;
  // Even sizes keep the spawn mirroring and the coarse-plan expansion exact.
  return Math.max(MAP_SIZE_MIN, Math.min(MAP_SIZE_MAX, Math.round(value / 2) * 2));
}

/** Render layers, low to high. Depth sorting happens inside the entity layer. */
export const Layer = {
  Terrain: 0,
  Decal: 1,
  Shadow: 2,
  Entity: 3,
  Air: 4,
  Effect: 5,
  UI: 6,
} as const;

export const Economy = {
  startingCoins: 3500,
  /** Coins per second every agent receives unconditionally. */
  passiveDrip: 18,
  /** Each operational mining rig multiplies the drip by this much. */
  rigMultiplier: 0.6,
  /** Rigs beyond this stop contributing, so the curve can't run away. */
  maxRigsCounted: 12,
  /** A rig provides full output for this many sim-seconds. */
  rigFullYieldSeconds: 7 * 60,
  /** It then linearly exhausts over this many sim-seconds. */
  rigDepletionSeconds: 7 * 60,
  /** Refund fraction when a structure is sold or scuttled. */
  salvageRate: 0.35,
} as const;

export const CameraCfg = {
  minZoom: 0.55,
  maxZoom: 2.4,
  /** Exponential smoothing per second for pan / zoom. */
  panLerp: 2.6,
  zoomLerp: 1.8,
  shakeDecay: 4.0,
  maxShake: 14,

  /** Tightest shot the director will frame, in tiles across. */
  minSpanTiles: 10,
  /**
   * Widest shot, in tiles across. Isometric content is wide and short — a span
   * of `s` tiles covers `s * TILE_W` horizontally but only `s * TILE_H`
   * vertically — so a 9:16 frame runs out of width long before it runs out of
   * height. Framing a 46-tile span in vertical needs zoom 0.24, far under the
   * 0.55 floor, which pinned every wide shot to exactly minZoom and left the
   * director no dynamic range at all. Tall frames therefore prefer tighter
   * shots and let the extra height absorb the rest of the battle.
   */
  maxSpanTiles: 46,
  maxSpanTilesTall: 26,
} as const;

export const SpectateCfg = {
  /** Combat heat decays by this factor per second. */
  heatDecay: 0.55,
  /** Heat below this is treated as zero when clustering. */
  cellFloor: 0.08,
  /** Cluster heat needed before an engagement is worth naming and tracking. */
  birthHeat: 2.2,
  /** Seconds without fresh action before an engagement is retired. */
  idleTimeout: 5.5,
  /**
   * A candidate cluster within this many tiles of a live engagement updates it
   * rather than starting a new one. This is what gives an engagement a stable
   * identity while the battle it describes moves across the map.
   */
  matchDistance: 15,
  /** Exponential smoothing per second for an engagement's centroid. */
  centroidLerp: 2.2,
  /**
   * Seconds between participant re-samples. Classification is too expensive to
   * run every tick and changes far too slowly to need it.
   */
  sampleInterval: 0.25,
  maxTracked: 8,

  /** Minimum seconds the director holds a shot before it may switch subject. */
  minShotLength: 3.0,
  /** Seconds after which the director looks for a fresh subject regardless. */
  maxShotLength: 13.0,
  /** A subject shown this recently is skipped unless nothing else qualifies. */
  repeatCooldown: 9.0,
  /** Grid distance beyond which a subject change is a hard cut, not a pan. */
  cutDistance: 24,
  /** A rival must beat the current subject by this factor to interrupt a shot. */
  interruptRatio: 2.2,
} as const;

/**
 * Playback speeds, and what each one does to the live general.
 *
 * `advisorRealSeconds` is wall-clock, not simulation time. That distinction
 * is the whole point: leaving the interval in sim-seconds would mean running at
 * 4x quadruples the API call rate, and 10x would hammer DeepSeek ten times
 * harder for a stretch of match nobody is watching closely anyway. Null pauses
 * the advisor entirely and the local doctrine plays on.
 */
export const SPEED_MODES: readonly {
  id: 'realtime' | 'fast' | 'turbo';
  label: string;
  speed: number;
  advisorRealSeconds: number | null;
  note: string;
}[] = [
  { id: 'realtime', label: 'REALTIME', speed: 1, advisorRealSeconds: 30, note: 'DeepSeek every 30s' },
  { id: 'fast', label: '4x', speed: 4, advisorRealSeconds: 15, note: 'DeepSeek every 15s' },
  { id: 'turbo', label: '10x', speed: 10, advisorRealSeconds: null, note: 'DeepSeek paused — local doctrine' },
];

export const AICfg = {
  /** Simulation ticks between full board evaluations. */
  thinkInterval: 15,
  /** Ticks between cheap retarget passes for idle squads. */
  retargetInterval: 45,
} as const;

/**
 * When a war starts driving itself toward a decision.
 *
 * Two competent doctrines rebuild faster than either can break the other, so a
 * match with no forcing mechanism simply does not finish: measured across eight
 * headless matches, five were still being played at twenty-five minutes, one of
 * them with ninety-six units against eighty-five and neither headquarters
 * seriously touched. From `ESCALATION_START` both sides progressively stop
 * banking, stop fortifying and commit earlier, reaching total commitment at
 * `ESCALATION_FULL`. Most matches should end in that window on their own.
 *
 * Pulling both earlier — seven minutes and fifteen — was tried and measured
 * worse: decisive results fell from five in eight to four and the median went
 * to the time limit. Committing before either side has an army large enough to
 * finish with just produces two exhausted forces that then rebuild.
 */
export const ESCALATION_START = 600;
export const ESCALATION_FULL = 1320;

/**
 * When the gloves come off, in simulation seconds.
 *
 * Twenty minutes. Wars here conclude at a median of twenty-eight, and the ones
 * that do not are two intact economies replacing losses as fast as they take
 * them — neither side is losing, so neither side finishes. This is not a timer
 * that decides the match: nobody's health is touched and no winner is declared.
 * It changes what both commanders *want*. They stop banking, stop holding
 * ground, double their output, reach for the heaviest chassis they have
 * researched, and attack the enemy headquarters from several bearings at once,
 * continuously, until one of them is gone.
 */
export const TOTAL_WAR_AT = 1200;
/** Output multiplier once the war is total. Both sides, equally. */
export const TOTAL_WAR_INCOME = 2;

/**
 * When the war starts running out of war, in simulation seconds.
 *
 * Forty minutes. Total war doubles both economies, which finishes most matches —
 * but on wide open ground with no defile to fight over, two sides at full tech
 * and double income just build bigger armies and manoeuvre indefinitely. More
 * output cannot settle that, because both sides get it.
 *
 * Scarcity can. From here income decays toward nothing, so losses stop being
 * replaceable and attrition finally means something: whoever holds the field
 * takes it, and then takes the base. Still nobody's health is touched and no
 * winner is declared — the armies decide it, they just stop being infinite.
 */
export const EXHAUSTION_AT = 2400;
/** Seconds over which output decays to the floor once exhaustion sets in. */
export const EXHAUSTION_SPAN = 600;
/** Share of normal output a spent war still musters. */
export const EXHAUSTION_FLOOR = 0.15;

export type TeamId = 0 | 1;

export interface TeamMeta {
  id: TeamId;
  name: string;
  short: string;
  /** Primary and secondary body colours for procedural sprite tinting. */
  primary: number;
  secondary: number;
  accent: number;
}

export const TEAMS: readonly [TeamMeta, TeamMeta] = [
  { id: 0, name: 'ALPHA COMMAND', short: 'ALPHA', primary: 0x3f6ea8, secondary: 0x27446b, accent: 0x7fb4e8 },
  { id: 1, name: 'BRAVO LEGION', short: 'BRAVO', primary: 0xa8462f, secondary: 0x6b2a1c, accent: 0xe8875f },
];

export function enemyOf(team: TeamId): TeamId {
  return team === 0 ? 1 : 0;
}
