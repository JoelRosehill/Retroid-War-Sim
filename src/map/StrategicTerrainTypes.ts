/** Authoritative terrain mechanics introduced by the strategic map generator. */
export const enum ElevationTier {
  Trench = -1,
  Ground = 0,
  Terrace = 1,
  HighGround = 2,
}

/** A height change is traversable only through one of these explicit portals. */
export const enum TerrainTransition {
  None = 0,
  Ramp = 1,
  Stairs = 2,
  Gate = 3,
}

/** Every generated prop and terrain blocker belongs to one mechanical class. */
export const enum CoverKind {
  None = 0,
  Soft = 1,
  HardDestructible = 2,
  HardIndestructible = 3,
}

/** Intentional, gameplay-readable routes stamped into the battlefield. */
export const enum StrategicRouteKind {
  None = 0,
  Core = 1,
  NorthFlank = 2,
  SouthFlank = 3,
  SpawnPad = 4,
}

export const TERRAIN_PROFILES = [
  'boreal-taiga',
  'rust-canyons',
  'urban-sprawl',
  'ash-wastes',
  'neon-swamp',
  'crystal-steppes',
  'temperate-frontier',
  'autumn-highlands',
  'volcanic-rift',
  'salt-marsh',
] as const;

export type TerrainProfile = typeof TERRAIN_PROFILES[number];
/** `none` is the hydrology-first generator: balance is audited, never mirrored. */
export type TerrainSymmetry = 'none' | 'axis-x' | 'point';

export const STRATEGIC_FEATURES = [
  'comms-relay',
  'highway-overpass',
  'abandoned-refinery',
  'bunker-network',
  'geothermal-vent',
  'crashed-dropship',
  'automated-turret',
  'city-block-ruins',
] as const;

export type StrategicFeatureKind = typeof STRATEGIC_FEATURES[number];

export interface StrategicSite {
  /** A mirrored pair shares one logical id. */
  readonly id: number;
  readonly kind: StrategicFeatureKind;
  readonly gx: number;
  readonly gy: number;
  readonly mirrored: boolean;
}

export interface TerrainGenerationReport {
  readonly seed: number;
  readonly primaryBiome: TerrainProfile;
  readonly secondaryBiome: TerrainProfile | null;
  readonly symmetry: TerrainSymmetry;
  readonly districtCount: number;
  readonly portalCount: number;
  readonly centralMassTiles: number;
  readonly coreLaneWidth: number;
  readonly flankLaneWidth: number;
  readonly rampGroupCount: number;
  readonly elevationAnomalies: number;
  readonly fortifiedEntrances: number;
  readonly selectedStructures: readonly StrategicFeatureKind[];
  readonly initialBreaches: number;
  readonly finalBreaches: number;
  readonly reservedRouteTiles: number;
  readonly surfaceBiomeCount: number;
  readonly propKindCount: number;
  readonly neutralLandmarkCount: number;
  /** Probabilistic, biome-fitted homes/camps; separate from strategic sites. */
  readonly naturalBuildingCount?: number;
  /** Numeric PropKind ids present, useful to generation audits and tooling. */
  readonly naturalBuildingKinds?: readonly number[];
  readonly hydrology?: {
    readonly riverTiles: number;
    readonly lakeTiles: number;
    readonly watershedCount: number;
    readonly mountainTiles: number;
    readonly terraceTiles: number;
    readonly forestTiles: number;
    readonly forestKinds: number;
    readonly asymmetryRatio: number;
  };
  readonly validation: {
    readonly symmetric: boolean;
    readonly naturalAsymmetry?: boolean;
    readonly drainageConnected?: boolean;
    readonly riversContinuous?: boolean;
    readonly spawnBalance?: boolean;
    readonly connected: boolean;
    readonly tieredElevation: boolean;
    readonly structuresInRange: boolean;
    readonly structuredCentralMass: boolean;
    readonly noSingleTileAnomalies: boolean;
    readonly coreLaneClear: boolean;
    readonly flankRoutesClear: boolean;
    readonly rampsWide: boolean;
    readonly entrancesFortified: boolean;
  };
}
