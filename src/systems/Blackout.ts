/**
 * BLACKOUT: four aimed EMP strikes, and the damage never heals.
 *
 * ## What this replaces
 *
 * A thousand coins bought an EMP drone. A helicopter flew in, fired four pulses
 * at whatever happened to be under it, switched a handful of machines off for
 * three and a half seconds each, and left. The most expensive non-capital tier
 * in the game delivered less visible change than a twenty-coin tank, and it
 * delivered it *to whatever it flew over* — the tier had no aim, so the whole
 * thousand coins could land on two supply trucks and a fence.
 *
 * ## What it is now
 *
 * A weapon with a targeting computer, and the targeting is most of the product.
 * The broadcast stops being two screens, a blue firing display comes up over
 * the whole frame with the donor's name on it, and four strike points are
 * picked *on camera* — the four heaviest concentrations of the enemy that have
 * not already been hit. Then it fires four times, and each pulse permanently
 * ruins everything inside it.
 *
 * Three ideas hold the tier together, and each is here rather than in the
 * renderer because each is a fact about the simulation:
 *
 *  · **It aims.** See `pickTargets`. The four points are the enemy's heaviest
 *    ground by value, spaced apart so the barrage cannot spend two pulses on
 *    one army, and never on ground a previous barrage already took. A donor
 *    buying the tier twice hits eight different places.
 *  · **It is announced before it lands.** Each strike sits on the display for
 *    `LOCK_SECONDS` before it fires, so the audience sees the crosshair settle
 *    on a base and knows what is about to happen to it. Same bet the orbital
 *    strike makes and it pays the same way.
 *  · **It does not wear off.** See `SimEntity.fry`. Everything inside the
 *    footprint crawls, jams and glitches for the rest of its life. The tier's
 *    damage is measured at the end of the match, not at the end of a timer.
 *
 * ## The headquarters is spared, deliberately
 *
 * A permanently dead headquarters is a side that cannot build, cannot replace
 * losses and cannot win, decided by a gift rather than by a fight. The codebase
 * already refuses to let a gift do that: `SimEntity.strikeFloor` exists for the
 * sole purpose of stopping the 25,999-coin NUKE from ending the map, and this
 * is the same rule for the same reason. Every other structure a pulse touches
 * — barracks, factories, rigs, turrets — is ruined for good.
 */
import type { TeamId } from '../core/Config';
import type { SimEntity } from '../entities/SimEntity';
import { isBuilding } from '../data/types';
import type { World } from './World';

/** Tiles a pulse ruins. Generous: this is the thousand-coin tier's whole body. */
export const PULSE_RADIUS = 9;
/** How many go out. Four, as the tier has always claimed. */
export const PULSE_COUNT = 4;
/**
 * Seconds a crosshair sits on a target before that pulse fires.
 *
 * The telegraph is the product, exactly as it is for the orbital strike: the
 * audience watching a crosshair settle over a factory is worth more than the
 * flash, and it costs nothing because nothing evades it.
 */
export const LOCK_SECONDS = 1.5;
/** Seconds the display holds after the last pulse, before the halves come back. */
const OUTRO_SECONDS = 2;
/** Seconds the display spends coming up before the first target is chosen. */
const INTRO_SECONDS = 1.4;
/**
 * Tiles two strike points must be apart.
 *
 * Slightly more than a diameter, so four pulses cover four places rather than
 * one place four times. Without it the ranking picks the same army's centre,
 * its left flank, its right flank and its centre again — all four genuinely
 * being the heaviest ground on the board, and all four the same shot.
 */
const SPREAD = PULSE_RADIUS * 2.2;
/**
 * Tiles of clearance from ground a previous barrage already took.
 *
 * The brief's own rule: strikes go to the biggest places *that have not already
 * been struck*. Kept as a list of past points rather than by asking whether the
 * units there are fried, because the units move and the ground does not — and
 * "we already hit that base" stays true after the survivors have walked away.
 */
const MEMORY_SPREAD = PULSE_RADIUS * 1.6;
/** Grid step used when scoring the board. Coarse on purpose; see `pickTargets`. */
const SCAN_STEP = 4;

/** Where a barrage is in its life. Drives both the display and the wire. */
export type BlackoutPhase = 'intro' | 'lock' | 'fire' | 'outro' | 'done';

/** One of the four aim points, and what it did. */
export interface BlackoutTarget {
  readonly gx: number;
  readonly gy: number;
  /** Enemy value the scorer found here, for the display's readout. */
  readonly weight: number;
  /** -1 until it fires, then the count of machines and buildings ruined. */
  readonly ruined: number;
  readonly fired: boolean;
}

/** Everything a page needs to draw the sequence, live or replicated. */
export interface BlackoutRun {
  readonly id: number;
  /** The side that paid. The pulses land on the *other* one. */
  readonly team: TeamId;
  readonly donor: string;
  readonly phase: BlackoutPhase;
  /** Index of the strike being aimed or fired, 0..3. */
  readonly index: number;
  /** 0 to 1 through the current phase, for the crosshair and the sweep. */
  readonly progress: number;
  readonly targets: readonly BlackoutTarget[];
  /** Total ruined so far, which is the number the tier is judged on. */
  readonly ruined: number;
}

interface Live {
  id: number;
  team: TeamId;
  donor: string;
  phase: BlackoutPhase;
  index: number;
  age: number;
  targets: {
    gx: number; gy: number; weight: number; ruined: number; fired: boolean;
  }[];
}

let nextBlackoutId = 1;

export class BlackoutDirector {
  private run: Live | null = null;
  /**
   * Every point any barrage has ever struck this match.
   *
   * Kept for the life of the world rather than per run, because the rule is
   * about the ground and not about one purchase: a second thousand coins should
   * buy four *new* places, not a second look at the same four.
   */
  private readonly struck: { gx: number; gy: number }[] = [];

  /**
   * A barrage this page is only watching. See `adopt`.
   *
   * Separate from `run` rather than reusing it, so a replicating page can never
   * accidentally advance a sequence it does not own: `update` only ever touches
   * `run`, which on such a page stays null forever.
   */
  private mirrored: BlackoutRun | null = null;

  /** True while a barrage owns the broadcast, whoever is running it. */
  get active(): boolean { return this.run !== null || this.mirrored !== null; }

  /**
   * Take a barrage off the wire and show it.
   *
   * Everything the display needs is decided by the world that runs the war, so
   * a watching page copies the answer rather than working out its own. Passing
   * null ends it, which is how the sequence finishes on a page that never knew
   * it had started.
   */
  adopt(view: BlackoutRun | null): void {
    this.mirrored = view;
  }

  /**
   * Start one, or refuse.
   *
   * One at a time, and the refusal is a real answer rather than a queue: two
   * barrages overlapping would put eight crosshairs on one display and fire
   * them in an order nobody could follow. `LiveFeed` carries the gift forward.
   */
  request(team: TeamId, donor: string, world: World): boolean {
    if (this.run) return false;
    const targets = this.pickTargets(team, world);
    if (targets.length === 0) return false;
    this.run = {
      id: nextBlackoutId++,
      team,
      donor: donor.trim().slice(0, 28) || 'SOMEBODY',
      phase: 'intro',
      index: 0,
      age: 0,
      targets: targets.map((t) => ({ ...t, ruined: -1, fired: false })),
    };
    world.announceBlackout(team, this.run.donor, targets.length);
    return true;
  }

  update(dt: number, world: World): void {
    const run = this.run;
    if (!run) return;
    run.age += dt;

    if (run.phase === 'intro') {
      if (run.age < INTRO_SECONDS) return;
      run.phase = 'lock';
      run.age = 0;
      return;
    }

    if (run.phase === 'lock') {
      if (run.age < LOCK_SECONDS) return;
      run.phase = 'fire';
      run.age = 0;
      this.fire(run, world);
      return;
    }

    if (run.phase === 'fire') {
      // The flash is instantaneous; this is the beat after it, so two pulses
      // are never on screen at once.
      if (run.age < 0.45) return;
      run.index++;
      run.age = 0;
      run.phase = run.index >= run.targets.length ? 'outro' : 'lock';
      return;
    }

    if (run.phase === 'outro' && run.age >= OUTRO_SECONDS) {
      run.phase = 'done';
      this.run = null;
    }
  }

  /** What the display and the wire read, or null when nothing is happening. */
  get view(): BlackoutRun | null {
    const run = this.run;
    if (!run) return this.mirrored;
    const span = run.phase === 'intro' ? INTRO_SECONDS
      : run.phase === 'lock' ? LOCK_SECONDS
        : run.phase === 'fire' ? 0.45 : OUTRO_SECONDS;
    return {
      id: run.id,
      team: run.team,
      donor: run.donor,
      phase: run.phase,
      index: Math.min(run.index, run.targets.length - 1),
      progress: Math.max(0, Math.min(1, run.age / span)),
      targets: run.targets.map((t) => ({ ...t })),
      ruined: run.targets.reduce((n, t) => n + Math.max(0, t.ruined), 0),
    };
  }

  /** Forget everything between matches. */
  clear(): void {
    this.run = null;
    this.mirrored = null;
    this.struck.length = 0;
  }

  /**
   * The four heaviest places belonging to the other side.
   *
   * ## Why a coarse grid rather than clustering
   *
   * Every proper clustering algorithm answers a question this does not ask.
   * What the display needs is four points, far apart, over as much enemy as
   * possible — and a board is 96 tiles across, so scoring one point every four
   * tiles is 576 samples, each a bounded radius query. That runs once, on the
   * frame the gift lands, and it is exact about the only thing that matters:
   * how much enemy is inside a nine-tile circle centred here.
   *
   * ## What counts as heavy
   *
   * Build cost, not head count. Twelve riflemen and one factory are not the
   * same target even though the riflemen are more bodies, and a tier that
   * ruins things permanently should go where the expensive things are. Already
   * ruined machines score nothing, which is what stops a second barrage from
   * finding the wreckage of the first and calling it the biggest army on the
   * board.
   */
  private pickTargets(
    team: TeamId, world: World,
  ): { gx: number; gy: number; weight: number }[] {
    const enemy = world.enemyTeam(team);
    const size = world.map.size;
    const scored: { gx: number; gy: number; weight: number }[] = [];

    for (let gy = 2; gy < size - 2; gy += SCAN_STEP) {
      for (let gx = 2; gx < size - 2; gx += SCAN_STEP) {
        if (this.alreadyStruck(gx, gy)) continue;
        const weight = this.weigh(gx, gy, enemy, world);
        if (weight > 0) scored.push({ gx, gy, weight });
      }
    }
    scored.sort((a, b) => b.weight - a.weight);

    const chosen: { gx: number; gy: number; weight: number }[] = [];
    for (const point of scored) {
      if (chosen.length >= PULSE_COUNT) break;
      let clear = true;
      for (const taken of chosen) {
        if (Math.hypot(taken.gx - point.gx, taken.gy - point.gy) < SPREAD) {
          clear = false;
          break;
        }
      }
      if (clear) chosen.push(point);
    }

    /*
     * Remembered before the first shot is fired, not after.
     *
     * A barrage refused halfway through — the match ends, the world resets —
     * still counts as having claimed this ground for the purposes of the next
     * one. Cheaper than being exactly right, and being exactly right here would
     * mean a second barrage aiming at a place the first one was interrupted on.
     */
    for (const point of chosen) this.struck.push({ gx: point.gx, gy: point.gy });
    return chosen;
  }

  private alreadyStruck(gx: number, gy: number): boolean {
    for (const old of this.struck) {
      if (Math.hypot(old.gx - gx, old.gy - gy) < MEMORY_SPREAD) return true;
    }
    return false;
  }

  /** Enemy build value within a pulse of this point, ignoring what is already ruined. */
  private weigh(gx: number, gy: number, enemy: TeamId, world: World): number {
    let weight = 0;
    for (const unit of world.unitsOf(enemy)) {
      if (!unit.alive || unit.isFried || unit.isDowned) continue;
      if (Math.hypot(unit.centreX - gx, unit.centreY - gy) > PULSE_RADIUS) continue;
      weight += unit.def.cost;
    }
    for (const structure of world.structuresOf(enemy)) {
      if (!structure.alive || structure.isFried) continue;
      if (Math.hypot(structure.centreX - gx, structure.centreY - gy) > PULSE_RADIUS) continue;
      // Buildings count for less than they cost. A factory is worth ruining and
      // it is worth less than the four tanks standing next to it, because the
      // tanks are what the audience can see stop working.
      weight += structure.def.cost * 0.6;
    }
    return weight;
  }

  /** Ruin everything inside the current target. Permanently. */
  private fire(run: Live, world: World): void {
    const target = run.targets[run.index];
    if (!target) return;
    const enemy = world.enemyTeam(run.team);
    let ruined = 0;

    for (const unit of world.unitsOf(enemy)) {
      if (!unit.alive) continue;
      if (Math.hypot(unit.centreX - target.gx, unit.centreY - target.gy) > PULSE_RADIUS) {
        continue;
      }
      if (unit.fry(world.elapsed, run.donor)) ruined++;
    }
    for (const structure of world.structuresOf(enemy)) {
      if (!structure.alive) continue;
      if (Math.hypot(structure.centreX - target.gx, structure.centreY - target.gy)
        > PULSE_RADIUS) continue;
      // The one exemption, and the reason for it is at the top of this file.
      if (isBuilding(structure.def) && structure.def.isHeadquarters === true) continue;
      if (structure.fry(world.elapsed, run.donor)) ruined++;
    }

    target.ruined = ruined;
    target.fired = true;
    world.blackoutPulse(target.gx, target.gy, PULSE_RADIUS, run.team, ruined);
  }
}

/** Is this entity inside a pulse that already went off? Used by the renderers. */
export function friedFor(entity: SimEntity, now: number): number {
  return entity.friedAt > 0 ? Math.max(0, now - entity.friedAt) : -1;
}
