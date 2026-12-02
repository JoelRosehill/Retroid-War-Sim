/**
 * The playbook — actual doctrine, expressed as sets of operations.
 *
 * A play is not an order to one blob. It is a small combined plan: something
 * fixes the enemy while something else manoeuvres, or a position is held while
 * an engineer arrives to fortify it. That structure is what produces the
 * behaviour that reads as competent — two things happening at once, each with
 * its own force, each visible on the map as a distinct shape.
 *
 * Every play declares the situation it belongs in, so the general chooses by
 * board state rather than at random, and DeepSeek can name one explicitly.
 */
import { OpKind, SquadRole, type SquadNeed } from './Operations';

/** The board, reduced to the handful of facts a play cares about. */
export interface Situation {
  /** 0-1, our army against the sum of both. */
  strength: number;
  /** 0-1, our income against the sum of both. */
  economy: number;
  /** Capture points we hold, and how many exist. */
  outpostsHeld: number;
  outpostsTotal: number;
  /** True when hostiles are inside our territory. */
  underAttack: boolean;
  /** True when a decisive crossing exists on this map. */
  hasChokepoint: boolean;
  /** True when the crossing has none of our units on it. */
  chokepointOpen: boolean;
  /** Enemy structures we could actually reach. */
  reachableTargets: number;
  /** Our technology, 0-1 of the tree. */
  tech: number;
  /** Aircraft we can put in the air. */
  aircraft: number;
  /**
   * How hard the enemy has dug in, 0-1 — their forward barrier and guns as a
   * share of what a finished line looks like.
   *
   * A defensive line is the one problem a ground assault cannot solve by being
   * bigger: it just feeds more troops into the same guns, which is how a war
   * turns into a static front. Air power is the historical answer to a fortified
   * line, and the general could not reach for it because nothing told it a line
   * existed.
   */
  enemyFortified: number;
}

/**
 * Capture points not held, counted as if there were four.
 *
 * The plays were scored on the raw count, which was right while every map had
 * four. A theatre has nearly thirty, and twenty-eight unheld points scored the
 * capture plays at six hundred — above every other play put together, so the
 * officers would never have done anything else. Four keeps every small-map
 * number exactly as it was.
 */
function unheld(s: Situation): number {
  if (s.outpostsTotal <= 0) return 0;
  return ((s.outpostsTotal - s.outpostsHeld) / s.outpostsTotal) * 4;
}

export interface PlayStep {
  readonly kind: OpKind;
  readonly needs: readonly SquadNeed[];
  /**
   * Where this step goes, resolved by the controller against real geography.
   * Kept symbolic so a play reads as doctrine rather than as coordinates.
   */
  readonly anchor:
    | 'chokepoint'
    | 'nearestOutpost'
    | 'enemyOutpost'
    | 'enemyEconomy'
    | 'enemyProduction'
    | 'enemyHeadquarters'
    | 'enemyStaging'
    | 'ownBase'
    | 'ownThreat'
    /** Short of the enemy's main body on the direct axis — the anvil's ground. */
    | 'enemyFront'
    /** The densest part of the enemy's forward works — guns first. */
    | 'enemyFortification'
    /** The enemy's main body, approached from the thinnest bearing onto it. */
    | 'flank';
  readonly label: string;
  /**
   * Which half of a two-part manoeuvre this step is, when it is one.
   *
   * The split between the force that fixes and the force that swings is a
   * matter of the general's temperament, not of doctrine, so the play states
   * which half each step is and the officers size it.
   */
  readonly share?: 'anvil' | 'hammer';
}

export interface Play {
  readonly id: string;
  readonly name: string;
  readonly blurb: string;
  readonly steps: readonly PlayStep[];
  /** Higher wins when several plays fit. Negative means "never here". */
  score(situation: Situation): number;
}

const line = (count: number): SquadNeed => ({ role: SquadRole.Line, count });
const armour = (count: number): SquadNeed => ({ role: SquadRole.Armour, count });
const siege = (count: number): SquadNeed => ({ role: SquadRole.Siege, count });
const fast = (count: number): SquadNeed => ({ role: SquadRole.Fast, count });
const support = (count: number): SquadNeed => ({ role: SquadRole.Support, count });
const air = (count: number): SquadNeed => ({ role: SquadRole.Air, count });
const engineer = (count: number): SquadNeed => ({ role: SquadRole.Engineer, count });

/*
 * Air appears in most offensive plays on purpose. Only one step in this book
 * used to ask for aircraft, so a side that had built twelve of them left every
 * one unassigned unless Air Denial happened to be the chosen play. Requirements
 * for aircraft a side has not got are dropped when the operation is created,
 * so asking costs nothing to a doctrine that never takes to the air.
 */
export const PLAYBOOK: readonly Play[] = [
  {
    id: 'bridgehead',
    name: 'Bridgehead',
    blurb: 'Own the crossing. Hold it with bodies, then fortify it so it stays owned.',
    steps: [
      { kind: OpKind.Hold, needs: [line(5), support(2)], anchor: 'chokepoint', label: 'THE CROSSING' },
      { kind: OpKind.Escort, needs: [engineer(1), line(2)], anchor: 'chokepoint', label: 'CROSSING WORKS' },
    ],
    // The single most valuable ground on most maps, and worth taking early.
    score: (s) => (s.hasChokepoint ? 60 : -1) + (s.chokepointOpen ? 40 : -20),
  },
  {
    id: 'fixAndFlank',
    name: 'Hammer and Anvil',
    blurb: 'Fix their army in place with the anvil, then hit it from the side with everything else.',
    /*
     * The anvil is a screen, deliberately: its job is to be a problem the enemy
     * cannot turn away from, not to win the fight it is standing in. It sits
     * short of their main body rather than on the crossing, because a screen on
     * a bridge fixes the bridge, and what needs fixing is their army.
     *
     * The hammer is the heavier half and takes the bearing the influence map
     * says is thinnest. Both halves opening from one play is what makes this a
     * manoeuvre rather than two unrelated attacks that happen to coincide.
     */
    steps: [
      {
        kind: OpKind.Screen, needs: [line(5), support(2), siege(1)],
        anchor: 'enemyFront', label: 'THE ANVIL', share: 'anvil',
      },
      {
        kind: OpKind.Assault, needs: [armour(5), line(5), fast(2), air(2)],
        anchor: 'flank', label: 'THE HAMMER', share: 'hammer',
      },
    ],
    // Wants a real army behind it — a hammer that is weaker than the garrison
    // it swings at is just a second front to lose on.
    score: (s) => 34 + s.strength * 45 + (s.reachableTargets > 0 ? 10 : -30),
  },
  {
    id: 'landGrab',
    name: 'Land Grab',
    blurb: 'Take every capture point nobody is standing on. Research wins slowly.',
    steps: [
      { kind: OpKind.Hold, needs: [line(3)], anchor: 'nearestOutpost', label: 'NEAR STATION' },
      { kind: OpKind.Hold, needs: [line(3), fast(1)], anchor: 'enemyOutpost', label: 'FAR STATION' },
      // Taking a capture point and then leaving it bare means holding it again
      // every few minutes. Engineers come with the second wave and wall it in.
      { kind: OpKind.Escort, needs: [engineer(1), line(3)], anchor: 'nearestOutpost', label: 'STATION WORKS' },
    ],
    score: (s) => 25 + unheld(s) * 22 - s.strength * 15,
  },
  {
    id: 'entrench',
    name: 'Fortified Advance',
    blurb: 'Take the far capture point and dig in on it before they can answer.',
    steps: [
      { kind: OpKind.Assault, needs: [line(4), armour(2)], anchor: 'enemyOutpost', label: 'TAKE THE STATION' },
      { kind: OpKind.Escort, needs: [engineer(2), line(3)], anchor: 'enemyOutpost', label: 'DIG IN' },
      { kind: OpKind.Hold, needs: [line(3), support(1)], anchor: 'enemyOutpost', label: 'THE NEW LINE' },
    ],
    /*
     * Ground taken and immediately fortified is ground that stays taken, which
     * is the difference between a raid and an advance. Worth most when the
     * capture points are contested and we are strong enough to hold what we
     * take — pointless while losing, since the works never get finished.
     */
    score: (s) => 18 + unheld(s) * 16 + s.strength * 30
      - (s.underAttack ? 25 : 0),
  },
  {
    id: 'strangulation',
    name: 'Economic Strangulation',
    blurb: 'Two fast raids on their rigs while a screen holds the door at home.',
    steps: [
      { kind: OpKind.Raid, needs: [fast(4), air(1)], anchor: 'enemyEconomy', label: 'THEIR RIGS' },
      { kind: OpKind.Raid, needs: [fast(3), armour(1)], anchor: 'enemyEconomy', label: 'SECOND RAID' },
      { kind: OpKind.Screen, needs: [line(3), support(1)], anchor: 'ownBase', label: 'HOME ROAD' },
    ],
    // Worth most when they are out-earning us and we cannot win a straight fight.
    score: (s) => 20 + (1 - s.economy) * 55 - Math.max(0, s.strength - 0.5) * 30,
  },
  {
    id: 'defenceInDepth',
    name: 'Defence in Depth',
    blurb: 'Layered holds from the forward line back to the base. Trade ground for time.',
    steps: [
      { kind: OpKind.Screen, needs: [line(4), support(2)], anchor: 'ownThreat', label: 'FORWARD LINE' },
      { kind: OpKind.Hold, needs: [line(4), siege(1)], anchor: 'ownBase', label: 'INNER LINE' },
      { kind: OpKind.Escort, needs: [engineer(1), line(1)], anchor: 'ownThreat', label: 'FIELD WORKS' },
    ],
    score: (s) => (s.underAttack ? 70 : 5) + (1 - s.strength) * 45,
  },
  {
    id: 'encirclement',
    name: 'Encirclement',
    blurb: 'Three columns on converging bearings. Costs numbers, ends things.',
    steps: [
      { kind: OpKind.Assault, needs: [armour(3), line(3)], anchor: 'enemyProduction', label: 'LEFT COLUMN' },
      { kind: OpKind.Assault, needs: [armour(3), line(3)], anchor: 'flank', label: 'RIGHT COLUMN' },
      { kind: OpKind.Assault, needs: [siege(2), line(3), support(2), air(2)], anchor: 'enemyHeadquarters', label: 'CENTRE' },
    ],
    score: (s) => -10 + s.strength * 90 + s.tech * 20,
  },
  {
    id: 'spoilingAttack',
    name: 'Spoiling Attack',
    blurb: 'Hit them where they are forming up, before the wave is ready to move.',
    steps: [
      { kind: OpKind.Assault, needs: [fast(3), armour(2), line(2), air(1)], anchor: 'enemyStaging', label: 'THEIR MUSTER' },
    ],
    score: (s) => 15 + s.strength * 35 - (s.underAttack ? 30 : 0),
  },
  {
    id: 'breakTheLine',
    name: 'Break the Line',
    blurb: 'Bomb their emplacements flat, then walk the infantry through the hole.',
    /*
     * The answer to a fortified front, and the reason one exists in the book at
     * all.
     *
     * A defensive line is the one problem a ground assault cannot solve by being
     * bigger — more troops down the same approach is more troops through the same
     * guns, and the result is a front that never moves. Every real army answered
     * entrenchment from the air, and the roster already has the tools: a heavy
     * bomber does full damage to structures with three tiles of splash.
     *
     * Ordered strike-then-exploit. The airstrike goes at the emplacements and the
     * assault follows onto the same ground, so the breach is used while it is
     * still a breach rather than being rebuilt at leisure.
     */
    steps: [
      {
        kind: OpKind.Airstrike, needs: [air(3)],
        anchor: 'enemyFortification', label: 'BREACH THE WORKS',
      },
      {
        kind: OpKind.Assault, needs: [armour(4), line(4), siege(2)],
        anchor: 'enemyFortification', label: 'THROUGH THE BREACH',
      },
    ],
    // Wants a line to break and something to break it with. Worthless without
    // aircraft, which is exactly when a side should be building them instead.
    score: (s) => (s.aircraft >= 2 && s.enemyFortified > 0.25
      ? 30 + s.enemyFortified * 90
      : -1),
  },
  {
    id: 'airDenial',
    name: 'Air Denial',
    blurb: 'Burn their airfield, then keep SAMs and fighters over our own.',
    steps: [
      { kind: OpKind.Airstrike, needs: [air(4)], anchor: 'enemyProduction', label: 'THEIR AIRFIELD' },
      { kind: OpKind.Hold, needs: [support(2), line(2)], anchor: 'ownBase', label: 'OUR SKY' },
    ],
    score: (s) => (s.aircraft >= 2 ? 40 + s.tech * 35 : -1),
  },
  {
    id: 'creepingBarrage',
    name: 'Creeping Barrage',
    blurb: 'Artillery works the position from standoff while infantry screens it.',
    steps: [
      { kind: OpKind.Screen, needs: [line(4)], anchor: 'enemyProduction', label: 'GUN SCREEN' },
      { kind: OpKind.Assault, needs: [siege(3), support(1), air(2)], anchor: 'enemyProduction', label: 'THE GUNS' },
    ],
    score: (s) => 10 + s.tech * 60 + s.strength * 20,
  },
  {
    id: 'hammerAnvil',
    name: 'Hammer and Anvil',
    blurb: 'Hold forward ground as an anvil, then drive them onto it.',
    steps: [
      { kind: OpKind.Hold, needs: [line(4), support(2)], anchor: 'chokepoint', label: 'THE ANVIL' },
      { kind: OpKind.Assault, needs: [armour(4), line(3), air(2)], anchor: 'enemyProduction', label: 'THE HAMMER' },
    ],
    score: (s) => (s.hasChokepoint ? 25 : -1) + s.strength * 45,
  },
];

/** The play that best suits this board, with its score. */
export function choosePlay(
  situation: Situation,
  jitter: () => number,
  exclude: ReadonlySet<string> = new Set(),
): Play | null {
  let best: Play | null = null;
  let bestScore = 0;

  for (const play of PLAYBOOK) {
    if (exclude.has(play.id)) continue;
    // A little noise so two evenly-matched plays don't always resolve the same
    // way — the same board should not always produce the same war.
    const score = play.score(situation) + jitter() * 12;
    if (score > bestScore) { bestScore = score; best = play; }
  }
  return best;
}

export const PLAY_BY_ID: ReadonlyMap<string, Play> = new Map(
  PLAYBOOK.map((play) => [play.id, play]),
);
