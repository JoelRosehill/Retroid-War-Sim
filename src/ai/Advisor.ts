/** Optional strategic advisor contract. Real-time control always stays local. */
import { clamp } from '../core/MathUtils';
import type { TeamId } from '../core/Config';
import {
  DOCTRINE_POINT_POOL, parseDoctrinePoints, type DoctrinePoints,
} from './DoctrinePoints';
import { PLAYBOOK, PLAY_BY_ID } from './Playbook';
import { allSectorIds, isSectorId, type SectorSummary } from './Sectors';

export type PriorityTargetClass =
  | 'headquarters'
  | 'production'
  | 'economy'
  | 'defence'
  | 'nearest';

export type DoctrinePosture = 'cautious' | 'balanced' | 'aggressive';

/** The round's objective, as a general would state it. */
export type FieldStance =
  | 'defend'   // hold what we have; no offensive commitment
  | 'raid'     // small fast strikes at economy, avoid the main force
  | 'push'     // commit to taking ground
  | 'expand';  // outposts and forward construction

/** How a wave approaches. Drives where it stages and from what bearing. */
export type AttackPattern =
  | 'direct'    // straight at the objective
  | 'flank'     // stage off the axis and come in from one side
  | 'encircle'  // split into groups and converge from several bearings
  | 'feint';    // a visible push one way, the weight somewhere else

export interface BoardSideSummary {
  team: TeamId;
  coins: number;
  income: number;
  baseIntegrity: number;
  techTier: number;
  units: Readonly<Record<string, number>>;
  structures: Readonly<Record<string, number>>;
}

/** A macro order addressed to the sector grid rather than to coordinates. */
export type SectorIntent = 'ASSAULT' | 'DEFEND' | 'FLANK' | 'RETREAT';

export interface SectorOrder {
  intent: SectorIntent;
  /** Grid id the order acts on. */
  target_sector: string;
  /** Grid id the force is drawn from. */
  source_sector: string;
}

export interface BoardSummary {
  version: 1;
  elapsed: number;
  /** The map as a lettered grid, aggregated per sector. */
  sectors: readonly SectorSummary[];
  self: BoardSideSummary;
  enemy: BoardSideSummary;
  hotspots: readonly {
    title: string;
    gx: number;
    gy: number;
    heat: number;
    units: readonly [number, number];
  }[];
}

export interface DoctrineDelta {
  /** Sparse replacement weights. Unknown/non-doctrine unit ids are ignored. */
  compositionWeights?: Readonly<Record<string, number>>;
  attackThreshold?: number;
  priorityTargetClass?: PriorityTargetClass;
  posture?: DoctrinePosture;
  /** This round's ten-point split across attack/defence/research/economy. */
  points?: DoctrinePoints;
  /** What the army is trying to achieve this round. */
  stance?: FieldStance;
  /** How the next assault approaches its objective. */
  attackPattern?: AttackPattern;
  /** Push an engineer out and open a base away from home. */
  forwardBase?: boolean;
  /** Make the capture points this round's priority. */
  contestOutposts?: boolean;
  /** Operation name, for the commentary feed. */
  operation?: string;
  /** A play from the doctrine book to run next, by id. */
  play?: string;
  /** A macro manoeuvre addressed to the sector grid. */
  sectorOrder?: SectorOrder;
  /** One short line of reasoning, shown in the HUD. Not trusted as an instruction. */
  rationale?: string;
}

export interface Advisor {
  /** Fire-and-forget from the sim's perspective. Failure returns null. */
  request(board: BoardSummary): Promise<DoctrineDelta | null>;
}

/** Offline default. The existing deterministic doctrine remains untouched. */
export class LocalAdvisor implements Advisor {
  async request(_board: BoardSummary): Promise<DoctrineDelta | null> {
    return null;
  }
}

export type AdvisorTransport = (
  prompt: string,
  board: BoardSummary,
) => Promise<unknown>;

/**
 * Provider-neutral LLM adapter. The caller supplies transport (fetch, SDK,
 * local model, test fixture); the game owns neither credentials nor a vendor.
 */
export class LlmAdvisor implements Advisor {
  constructor(private readonly transport: AdvisorTransport) {}

  async request(board: BoardSummary): Promise<DoctrineDelta | null> {
    try {
      const raw = await this.transport(buildAdvisorPrompt(board), board);
      return parseDoctrineDelta(raw);
    } catch {
      return null;
    }
  }
}

/** Copy/paste prompt for a no-key advisor workflow, and the LLM user message. */
export function buildAdvisorPrompt(board: BoardSummary): string {
  return [
    'You are the field commander for one side in a real-time strategy battle.',
    'You are given the board every 30 seconds and must issue orders for the next round.',
    '',
    `Spend exactly ${DOCTRINE_POINT_POOL} points across four categories. This is your`,
    'main decision and it should genuinely change how the round is fought:',
    '  attack   — commit waves sooner and with fewer units, push harder',
    '  defence  — hold more of the army home, build more turrets and walls',
    '  research — rush tech buildings and field higher-tier units sooner',
    '  economy  — build more mining rigs, sustain a larger army',
    '',
    'Commit to a plan. A lopsided split that suits the board beats a safe 3/3/2/2',
    'every round — if you are far ahead on income, press the attack; if your base',
    'integrity is falling, buy defence; if you are stalemated, tech up.',
    '',
    'Then give the army its orders for the round. These are real instructions,',
    'not flavour — each one changes what the troops actually do:',
    '',
    '  stance:',
    '    defend  — hold ground, keep the army home, launch nothing',
    '    raid    — small fast strikes at their economy, refuse the main battle',
    '    push    — commit to taking ground',
    '    expand  — take the contested outposts and build out toward them',
    '',
    '  attackPattern — how the next wave approaches:',
    '    direct   — straight down the axis at the objective',
    '    flank    — form up off the axis and come in from one side',
    '    encircle — split into groups and converge from several bearings at once',
    '    feint    — show a push on one side, put the weight on the other',
    '',
    '  forwardBase (true/false) — walk an engineer out and build away from home:',
    '    a barracks and guns next to a contested outpost, or a second base',
    '    behind their line. Engineers can build anywhere they are standing.',
    '',
    '  play — name one doctrine from the book below and your officers will run it.',
    '    Each is a combined plan: something fixes the enemy while something else',
    '    manoeuvres. This is the single most powerful field you can set.',
    ...PLAYBOOK.map((entry) => `      ${entry.id.padEnd(18)} ${entry.blurb}`),
    '',
    '  contestOutposts (true/false) — make the four capture points the priority.',
    '    They are the ONLY source of research points. Hold none and your tech',
    '    stops dead no matter how much money you have.',
    '',
    'Think like a general, not a spreadsheet. If you are being overrun, say so',
    'and defend, or pull back and open a reserve base somewhere they are not.',
    'If you outnumber them, encircle instead of feeding units down one lane. If',
    'they out-tech you, take outposts off them rather than matching their army.',
    '',
    'Reply with JSON only, in this shape:',
    '{',
    '  "points": {"attack":4,"defence":2,"research":1,"economy":3},',
    '  "stance": "push",',
    '  "attackPattern": "encircle",',
    '  "forwardBase": true,',
    '  "contestOutposts": true,',
    '  "posture": "aggressive",',
    '  "priorityTargetClass": "economy",',
    '  "attackThreshold": 12,',
    '  "compositionWeights": {"lightTank": 0.4},',
    '  "play": "bridgehead",',
    '  "sectorOrder": {"intent":"ASSAULT","source_sector":"B3","target_sector":"C2"},',
    '  "operation": "IRON COLLAR",',
    '  "rationale": "They hold three outposts and out-tech us; take two back."',
    '}',
    '',
    'Rules: points must be non-negative and total 10. attackThreshold is 4 to 48.',
    'compositionWeights values are 0 to 2 and only affect units already in the',
    'doctrine. priorityTargetClass is headquarters|production|economy|defence|nearest.',
    'posture is cautious|balanced|aggressive. operation is a short code name.',
    'rationale is one short sentence. Omit any field you would not change,',
    'except points and sectorOrder, which are both required — every round ends',
    'with one manoeuvre naming where the force comes from and where it goes.',
    '',
    'You also command by sector. The map is a 4x4 grid, A1 (north-west) to D4',
    '(south-east), and `sectors` below reports what stands in each one:',
    '  My_Inf / My_Arm / My_Air  our infantry, armour, aircraft',
    '  En_Inf / En_Arm / En_Air  theirs',
    '  My_Bld / En_Bld           standing buildings',
    '  Ctrl                      Self, Enemy, Contested or Empty',
    'Sectors with nothing in them are omitted.',
    '',
    'Issue one manoeuvre against that grid as `sectorOrder`:',
    '  intent         ASSAULT, DEFEND, FLANK or RETREAT',
    '  source_sector  where the force comes from',
    '  target_sector  where it goes',
    `Both must be one of: ${allSectorIds().join(' ')}.`,
    'An order naming any other sector is discarded, so use these ids exactly.',
    '  "sectorOrder": {"intent":"ASSAULT","source_sector":"B3","target_sector":"C2"}',
    '',
    'Board state:',
    JSON.stringify(board, null, 2),
  ].join('\n');
}

/** Validate an LLM/copy-paste response before it can influence the controller. */
export function parseDoctrineDelta(raw: unknown): DoctrineDelta | null {
  let value = raw;
  if (typeof raw === 'string') {
    const text = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
    try { value = JSON.parse(text); } catch { return null; }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;

  const source = value as Record<string, unknown>;
  const delta: DoctrineDelta = {};

  if (source.compositionWeights && typeof source.compositionWeights === 'object'
    && !Array.isArray(source.compositionWeights)) {
    const weights: Record<string, number> = {};
    for (const [id, rawWeight] of Object.entries(source.compositionWeights)) {
      if (!/^[a-z][A-Za-z0-9]*$/.test(id) || typeof rawWeight !== 'number'
        || !Number.isFinite(rawWeight)) continue;
      weights[id] = clamp(rawWeight, 0, 2);
    }
    if (Object.keys(weights).length > 0) delta.compositionWeights = weights;
  }

  if (typeof source.attackThreshold === 'number' && Number.isFinite(source.attackThreshold)) {
    delta.attackThreshold = Math.round(clamp(source.attackThreshold, 4, 48));
  }

  const target = source.priorityTargetClass;
  if (target === 'headquarters' || target === 'production' || target === 'economy'
    || target === 'defence' || target === 'nearest') {
    delta.priorityTargetClass = target;
  }

  const posture = source.posture;
  if (posture === 'cautious' || posture === 'balanced' || posture === 'aggressive') {
    delta.posture = posture;
  }

  const points = parseDoctrinePoints(source.points);
  if (points) delta.points = points;

  const stance = source.stance;
  if (stance === 'defend' || stance === 'raid' || stance === 'push' || stance === 'expand') {
    delta.stance = stance;
  }

  const pattern = source.attackPattern;
  if (pattern === 'direct' || pattern === 'flank' || pattern === 'encircle' || pattern === 'feint') {
    delta.attackPattern = pattern;
  }

  if (typeof source.forwardBase === 'boolean') delta.forwardBase = source.forwardBase;
  if (typeof source.contestOutposts === 'boolean') delta.contestOutposts = source.contestOutposts;

  if (typeof source.play === 'string' && PLAY_BY_ID.has(source.play)) {
    delta.play = source.play;
  }

  if (typeof source.operation === 'string') {
    const name = source.operation.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
    if (name.length > 0) delta.operation = name.slice(0, 40).toUpperCase();
  }

  /*
   * A sector order is taken whole or not at all.
   *
   * A model that names a sector off the board has not made a small mistake to
   * be repaired — it has produced an order about somewhere that does not
   * exist, and guessing what it meant would put an army somewhere nobody
   * chose. The command is dropped and the previous objective stands.
   */
  const order = source.sectorOrder;
  if (order && typeof order === 'object' && !Array.isArray(order)) {
    const fields = order as Record<string, unknown>;
    const intent = fields.intent;
    const valid = intent === 'ASSAULT' || intent === 'DEFEND'
      || intent === 'FLANK' || intent === 'RETREAT';
    if (valid && isSectorId(fields.target_sector) && isSectorId(fields.source_sector)) {
      delta.sectorOrder = {
        intent,
        target_sector: fields.target_sector,
        source_sector: fields.source_sector,
      };
    }
  }

  /*
   * The rationale is displayed, never obeyed. It arrives from a model that was
   * shown board state, so it is untrusted text: strip control characters and
   * cap the length so it cannot break the HUD or smuggle in a wall of prose.
   */
  if (typeof source.rationale === 'string') {
    const text = source.rationale.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
    if (text.length > 0) delta.rationale = text.slice(0, 120);
  }

  return Object.keys(delta).length > 0 ? delta : null;
}
