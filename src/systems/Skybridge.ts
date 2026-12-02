/**
 * OPERATION SKYBRIDGE — one authoritative clock for three distinct waves.
 *
 * The hundred bombers are deliberately not entities. Five formation records
 * drive twenty cheap instances each; bomb paths are deterministic functions of
 * a compact plan, while only their impacts touch the simulation. That keeps the
 * spectacle large without adding a hundred pathfinders and hundreds of target
 * queries to the busiest seconds of the match.
 */
import type { TeamId } from '../core/Config';
import { RNG } from '../core/RNG';
import { clamp, dist } from '../core/MathUtils';
import {
  DamageType, EntityKind, TargetMask, isBuilding, isDefense, isVehicle,
  type EntityDef,
} from '../data/types';
import { defOf, tryDefOf } from '../data/registry';
import { MoveClass } from '../pathfinding/NavGrid';
import { biomeDef } from '../map/BiomeTypes';
import { SimEntity } from '../entities/SimEntity';
import { CommandPlatform } from '../entities/CommandPlatform';
import type { World } from './World';

export const SKYBRIDGE_CINEMATIC_SECONDS = 50;
export const SQUADRON_STARTS = [10, 12.5, 15, 17.5, 20] as const;
export const SQUADRONS = SQUADRON_STARTS.length;
export const BOMBERS_PER_SQUADRON = 20;
export const TOTAL_SORTIES = SQUADRONS * BOMBERS_PER_SQUADRON;
export const BOMBS_PER_SQUADRON = 68;
export const TOTAL_BOMBS = SQUADRONS * BOMBS_PER_SQUADRON;
export const BOMBER_FLIGHT_SECONDS = 4.8;
export const BOMB_FALL_SECONDS = 1.2;
export const BOMB_DAMAGE = 70;
export const BOMB_SPLASH = 2.5;
export const IMPACT_BUDGET = 20;
export const POD_TOTAL = 40;
export const GUNSHIP_TOTAL = 6;
export const TANK_TOTAL = 4;
export const BOMBER_CRASH_SECONDS = 2.8;
export const BOMBER_CRASH_DAMAGE = 180;
export const BOMBER_CRASH_SPLASH = 3.2;
export const POD_AA_CAP = 8;

export type SkybridgePhase = 'callout' | 'approach' | 'bombardment'
  | 'markers' | 'insertion' | 'command' | 'complete';

export interface SkybridgePlan {
  readonly index: number;
  readonly start: number;
  readonly gx: number;
  readonly gy: number;
  readonly angle: number;
  readonly seed: number;
  readonly losses: readonly number[];
  readonly lossAt: readonly number[];
  /** One deterministic ground end-point and time for every loss. */
  readonly crashAt: readonly number[];
  readonly crashX: readonly number[];
  readonly crashY: readonly number[];
  readonly ramming: readonly boolean[];
}

export interface SkybridgeFire {
  readonly gx: number;
  readonly gy: number;
  readonly at: number;
  readonly variant: number;
  readonly sequence: number;
  readonly spread: boolean;
}

export interface SkybridgeSecondary {
  readonly gx: number;
  readonly gy: number;
  readonly at: number;
  readonly sequence: number;
}

export interface SkybridgePodSpot {
  readonly gx: number;
  readonly gy: number;
  readonly releaseAt: number;
  readonly landAt: number;
  /** Negative means the pod survives the AA corridor. */
  readonly shotDownAt: number;
  /** The single bad landing opens two seconds late. */
  readonly survivor: boolean;
  readonly resolveAt: number;
}

export interface SkybridgeRun {
  readonly id: number;
  readonly team: TeamId;
  readonly donor: string;
  readonly mapSize: number;
  elapsed: number;
  phase: SkybridgePhase;
  plans: SkybridgePlan[];
  sorties: number;
  losses: number;
  bombsDropped: number;
  impacts: number;
  kills: number;
  structuresHit: number;
  pods: number;
  podLosses: number;
  troopsLanded: number;
  gunships: number;
  tanks: number;
  platformId: number;
  platformState: 'inbound' | 'anchoring' | 'station' | 'disabled'
    | 'departed' | 'crashed' | 'none';
  platformRemaining: number;
  platformX: number;
  platformY: number;
  maxBombers: number;
  queued: number;
  rammings: number;
  readonly fires: SkybridgeFire[];
  readonly secondaries: SkybridgeSecondary[];
  readonly podSpots: SkybridgePodSpot[];
  readonly tankSpots: { gx: number; gy: number; releaseAt: number; landAt: number }[];
}

export interface BombSample {
  readonly gx: number;
  readonly gy: number;
  readonly releaseAt: number;
  readonly landAt: number;
  readonly impactAt: number;
  readonly bomber: number;
  readonly dud: boolean;
}

let nextSkybridgeId = 1;

export function resetSkybridgeIds(): void { nextSkybridgeId = 1; }

export function skybridgePhaseAt(elapsed: number): SkybridgePhase {
  if (elapsed < 3) return 'callout';
  if (elapsed < 10) return 'approach';
  if (elapsed < 24) return 'bombardment';
  if (elapsed < 27) return 'markers';
  if (elapsed < 42) return 'insertion';
  return 'command';
}

/** One bomber's formation-space position at an operation time. */
export function bomberAt(
  plan: SkybridgePlan, bomber: number, elapsed: number,
): { gx: number; gy: number; z: number; progress: number } {
  const progress = clamp((elapsed - plan.start) / BOMBER_FLIGHT_SECONDS, 0, 1);
  const along = -34 + progress * 68;
  const row = Math.floor(bomber / 5);
  const col = bomber % 5;
  const side = (col - 2) * 2.1 + (row & 1 ? 0.8 : 0);
  const back = row * 2.4;
  const fx = Math.cos(plan.angle);
  const fy = Math.sin(plan.angle);
  const px = -fy;
  const py = fx;
  return {
    gx: plan.gx + fx * (along - back) + px * side,
    gy: plan.gy + fy * (along - back) + py * side,
    z: 18 + row * 0.35,
    progress,
  };
}

/**
 * One of exactly 68 bombs in a squadron.
 *
 * Eight bombers carry four; twelve carry three. Each bomber's stick walks at
 * 0.12-second intervals, while the twenty sticks overlap. This preserves the
 * requested cadence and lets the whole fifth squadron clear before wave two.
 */
export function bombAt(plan: SkybridgePlan, index: number): BombSample {
  const i = clamp(index | 0, 0, BOMBS_PER_SQUADRON - 1);
  let bomber = 0;
  let local = i;
  for (; bomber < BOMBERS_PER_SQUADRON; bomber++) {
    const load = bomber < 8 ? 4 : 3;
    if (local < load) break;
    local -= load;
  }
  const row = Math.floor(bomber / 5);
  const col = bomber % 5;
  const walk = (local - ((bomber < 8 ? 4 : 3) - 1) / 2) * 1.65;
  const along = (row - 1.5) * 2.8 + walk;
  const across = (col - 2) * 2.15 + (((plan.seed + bomber * 17) >>> 2) & 3) * 0.22;
  const fx = Math.cos(plan.angle);
  const fy = Math.sin(plan.angle);
  const px = -fy;
  const py = fx;
  const base = plan.start + 2 + (bomber % 5) * 0.18 + row * 0.28;
  const dudIndex = plan.seed % BOMBS_PER_SQUADRON;
  const dud = i === dudIndex;
  const landAt = base + local * 0.12;
  const impactAt = landAt + (dud ? 7 : 0);
  return {
    gx: clamp(plan.gx + fx * along + px * across, 1, Number.MAX_SAFE_INTEGER),
    gy: clamp(plan.gy + fy * along + py * across, 1, Number.MAX_SAFE_INTEGER),
    releaseAt: landAt - BOMB_FALL_SECONDS,
    landAt,
    impactAt,
    bomber,
    dud,
  };
}

export function activeBomberCount(run: SkybridgeRun): number {
  let active = 0;
  for (const plan of run.plans) {
    if (run.elapsed < plan.start || run.elapsed >= plan.start + BOMBER_FLIGHT_SECONDS) continue;
    active += BOMBERS_PER_SQUADRON;
    for (let i = 0; i < plan.lossAt.length; i++) {
      if (run.elapsed >= plan.lossAt[i]) active--;
    }
  }
  return active;
}

/** A source object that gives bomb damage the normal one-shot HQ floor. */
class SkybridgeBombSource extends SimEntity {
  override update(): void {}
  override get isAirborne(): boolean { return true; }
}

/** Weighted, blurred enemy presence for selecting actual bombing targets. */
export class TargetHeatMap {
  readonly values: Float32Array;

  constructor(readonly size: number) { this.values = new Float32Array(size * size); }

  private add(gx: number, gy: number, value: number): void {
    const x = clamp(Math.round(gx), 0, this.size - 1);
    const y = clamp(Math.round(gy), 0, this.size - 1);
    this.values[y * this.size + x] += value;
  }

  rebuild(world: World, targetTeam: TeamId): void {
    this.values.fill(0);
    for (const unit of world.unitsOf(targetTeam)) {
      if (!unit.alive) continue;
      const weight = unit.def.kind === EntityKind.Infantry ? 1
        : isVehicle(unit.def) ? 3 : 3;
      this.add(unit.centreX, unit.centreY, weight);
    }
    for (const structure of world.structuresOf(targetTeam)) {
      if (!structure.alive) continue;
      const hq = isBuilding(structure.def) && structure.def.isHeadquarters === true;
      this.add(structure.centreX, structure.centreY, hq ? 25 : 8);
    }
    this.blur(3);
  }

  /** Separable seven-wide box blur; five runs cost less than one simulation tick. */
  private blur(radius: number): void {
    const tmp = new Float32Array(this.values.length);
    const width = radius * 2 + 1;
    for (let y = 0; y < this.size; y++) {
      let sum = 0;
      for (let x = -radius; x <= radius; x++) {
        sum += this.values[y * this.size + clamp(x, 0, this.size - 1)];
      }
      for (let x = 0; x < this.size; x++) {
        tmp[y * this.size + x] = sum / width;
        sum -= this.values[y * this.size + clamp(x - radius, 0, this.size - 1)];
        sum += this.values[y * this.size + clamp(x + radius + 1, 0, this.size - 1)];
      }
    }
    for (let x = 0; x < this.size; x++) {
      let sum = 0;
      for (let y = -radius; y <= radius; y++) {
        sum += tmp[clamp(y, 0, this.size - 1) * this.size + x];
      }
      for (let y = 0; y < this.size; y++) {
        this.values[y * this.size + x] = sum / width;
        sum -= tmp[clamp(y - radius, 0, this.size - 1) * this.size + x];
        sum += tmp[clamp(y + radius + 1, 0, this.size - 1) * this.size + x];
      }
    }
  }

  best(avoid: readonly { gx: number; gy: number }[], separation = 9): { gx: number; gy: number } {
    let best = -Infinity;
    let bx = this.size / 2;
    let by = this.size / 2;
    for (let y = 2; y < this.size - 2; y++) {
      for (let x = 2; x < this.size - 2; x++) {
        const value = this.values[y * this.size + x];
        if (value <= best) continue;
        if (avoid.some((p) => dist(x, y, p.gx, p.gy) < separation)) continue;
        best = value; bx = x; by = y;
      }
    }
    return { gx: bx, gy: by };
  }
}

interface PendingGift { team: TeamId; donor: string }

export class SkybridgeDirector {
  private active: SkybridgeRun | null = null;
  private readonly pending: PendingGift[] = [];
  private readonly impactsResolved = new Set<string>();
  private readonly releasesCounted = new Set<string>();
  private readonly lossCursor = new Map<number, number>();
  private readonly crashCursor = new Map<number, number>();
  private readonly structureHits = new Set<number>();
  private readonly chainStructures = new Set<number>();
  private source: SkybridgeBombSource | null = null;
  private secondaryCursor = 0;
  private nextFireSpreadAt = 26;
  private fireSpreadCursor = 0;
  private podCursor = 0;
  private gunshipCursor = 0;
  private tankCursor = 0;
  private readonly heat: TargetHeatMap;
  readonly history: SkybridgeRun[] = [];

  constructor(private readonly world: World) {
    this.heat = new TargetHeatMap(world.map.size);
  }

  get report(): SkybridgeRun | null {
    if (this.active) this.active.queued = this.pending.length;
    return this.active;
  }

  get cinematic(): boolean {
    return this.active !== null && this.active.elapsed < SKYBRIDGE_CINEMATIC_SECONDS;
  }

  request(team: TeamId, donor: string): void {
    if (this.active && this.active.phase !== 'complete') {
      this.pending.push({ team, donor });
      return;
    }
    if (this.active) this.archiveActive();
    this.start(team, donor);
  }

  clear(): void {
    this.active = null;
    this.pending.length = 0;
    this.impactsResolved.clear();
    this.releasesCounted.clear();
    this.lossCursor.clear();
    this.crashCursor.clear();
    this.structureHits.clear();
    this.chainStructures.clear();
    this.secondaryCursor = 0;
    this.fireSpreadCursor = 0;
    this.nextFireSpreadAt = 26;
    this.podCursor = 0;
    this.gunshipCursor = 0;
    this.tankCursor = 0;
    this.source = null;
  }

  update(dt: number): void {
    const run = this.active;
    if (!run) return;
    run.elapsed += Math.max(0, dt);
    run.phase = skybridgePhaseAt(run.elapsed);

    this.openSquadrons(run);
    this.countBombsReleased(run);
    this.countLosses(run);
    this.resolveImpacts(run);
    this.resolveBomberCrashes(run);
    this.resolveSecondaries(run);
    this.spreadFires(run);
    this.prepareInsertion(run);
    this.releaseInsertion(run);
    this.updatePlatform(run);
    run.maxBombers = Math.max(run.maxBombers, activeBomberCount(run));

    if (run.phase === 'complete' && this.pending.length > 0) {
      const next = this.pending.shift();
      this.archiveActive();
      if (next) this.start(next.team, next.donor);
    }
  }

  private start(team: TeamId, donor: string): void {
    const enemy = this.world.homePosition(this.world.enemyTeam(team));
    const run: SkybridgeRun = {
      id: nextSkybridgeId++, team, donor: donor.trim().slice(0, 28),
      mapSize: this.world.map.size, elapsed: 0, phase: 'callout', plans: [],
      sorties: 0, losses: 0, bombsDropped: 0, impacts: 0, kills: 0,
      structuresHit: 0, pods: 0, gunships: 0, tanks: 0,
      podLosses: 0, troopsLanded: 0,
      platformId: 0, platformState: 'none', platformRemaining: 120,
      platformX: enemy.gx, platformY: enemy.gy,
      maxBombers: 0, queued: this.pending.length, rammings: 0,
      fires: [], secondaries: [], podSpots: [], tankSpots: [],
    };
    this.active = run;
    this.impactsResolved.clear();
    this.releasesCounted.clear();
    this.lossCursor.clear();
    this.crashCursor.clear();
    this.structureHits.clear();
    this.chainStructures.clear();
    this.secondaryCursor = 0;
    this.nextFireSpreadAt = 26;
    this.fireSpreadCursor = 0;
    this.podCursor = 0;
    this.gunshipCursor = 0;
    this.tankCursor = 0;
    const base = tryDefOf('orbitalStrike');
    if (base) {
      const def = { ...base, id: 'skybridgeBomb', name: 'Skybridge Bomber' } as EntityDef;
      this.source = new SkybridgeBombSource(def, team, 0, 0);
      // It attributes kills and invokes strikeFloor, but cannot be retaliated against.
      this.source.alive = false;
    }
  }

  private archiveActive(): void {
    if (!this.active) return;
    this.history.push(this.active);
    if (this.history.length > 3) this.history.shift();
    this.active = null;
  }

  private openSquadrons(run: SkybridgeRun): void {
    while (run.plans.length < SQUADRONS
      && run.elapsed >= SQUADRON_STARTS[run.plans.length]) {
      const index = run.plans.length;
      const plan = this.planSquadron(run, index);
      run.plans.push(plan);
      run.sorties += BOMBERS_PER_SQUADRON;
      this.lossCursor.set(index, 0);
      this.crashCursor.set(index, 0);
    }
  }

  private planSquadron(run: SkybridgeRun, index: number): SkybridgePlan {
    const enemyTeam = this.world.enemyTeam(run.team);
    this.heat.rebuild(this.world, enemyTeam);
    const previous = run.plans.map((p) => ({ gx: p.gx, gy: p.gy }));
    let target = this.heat.best(previous);

    // Each later squadron has a role, but still chooses from current live state.
    const structures = this.world.structuresOf(enemyTeam).filter((s) => s.alive);
    if (index === 2) {
      const production = structures.filter(
        (s) => isBuilding(s.def) && (s.def.produces?.length ?? 0) > 0,
      );
      target = this.bestStructure(production, target);
    } else if (index === 3) {
      target = this.bestStructure(structures.filter((s) => isDefense(s.def)), target);
    } else if (index === 4) {
      const hq = structures.find((s) => isBuilding(s.def) && s.def.isHeadquarters === true);
      if (hq) target = { gx: hq.centreX, gy: hq.centreY };
    }

    const home = this.world.homePosition(run.team);
    const enemy = this.world.homePosition(enemyTeam);
    const baseAngle = Math.atan2(enemy.gy - home.gy, enemy.gx - home.gx);
    const seed = (this.world.seed ^ run.id * 0x45d9f3b ^ index * 0x9e3779b9) >>> 0;
    const rng = new RNG(seed);
    const angle = baseAngle + rng.range(-0.22, 0.22);
    const aa = this.antiAirStrength(enemyTeam);
    const lossCount = aa <= 0 ? 0 : clamp(2 + (aa > 8 ? 1 : 0), 2, 3);
    const losses: number[] = [];
    const lossAt: number[] = [];
    while (losses.length < lossCount) {
      const candidate = rng.int(0, BOMBERS_PER_SQUADRON - 1);
      if (losses.includes(candidate)) continue;
      losses.push(candidate);
      lossAt.push(SQUADRON_STARTS[index] + 1.25 + losses.length * 0.72);
    }
    const provisional: SkybridgePlan = {
      index, start: SQUADRON_STARTS[index], gx: target.gx, gy: target.gy,
      angle, seed, losses, lossAt,
      crashAt: [], crashX: [], crashY: [], ramming: [],
    };
    const crashAt: number[] = [];
    const crashX: number[] = [];
    const crashY: number[] = [];
    const ramming: boolean[] = [];
    for (let i = 0; i < losses.length; i++) {
      const starts = bomberAt(provisional, losses[i], lossAt[i]);
      let gx = starts.gx + Math.cos(angle) * BOMBER_CRASH_SECONDS * 4.2
        + Math.sin(angle) * BOMBER_CRASH_SECONDS * 1.8;
      let gy = starts.gy + Math.sin(angle) * BOMBER_CRASH_SECONDS * 4.2
        - Math.cos(angle) * BOMBER_CRASH_SECONDS * 1.8;
      let ram = i === 0 && rng.bool(0.2);
      if (ram) {
        let nearest: SimEntity | null = null;
        let nearestD = 18;
        for (const structure of structures) {
          if (!structure.alive) continue;
          const d = dist(gx, gy, structure.centreX, structure.centreY);
          if (d >= nearestD) continue;
          nearest = structure;
          nearestD = d;
        }
        if (nearest) {
          gx = nearest.centreX;
          gy = nearest.centreY;
        } else {
          ram = false;
        }
      }
      crashAt.push(lossAt[i] + BOMBER_CRASH_SECONDS);
      crashX.push(clamp(gx, 1, this.world.map.size - 2));
      crashY.push(clamp(gy, 1, this.world.map.size - 2));
      ramming.push(ram);
    }
    return { ...provisional, crashAt, crashX, crashY, ramming };
  }

  private bestStructure(
    structures: readonly SimEntity[], fallback: { gx: number; gy: number },
  ): { gx: number; gy: number } {
    let best: SimEntity | null = null;
    let score = -Infinity;
    for (const s of structures) {
      const at = (s.centreY | 0) * this.heat.size + (s.centreX | 0);
      const value = this.heat.values[at] ?? 0;
      if (value > score) { score = value; best = s; }
    }
    return best ? { gx: best.centreX, gy: best.centreY } : fallback;
  }

  private antiAirStrength(team: TeamId): number {
    let aa = 0;
    for (const entity of [
      ...this.world.unitsOf(team), ...this.world.structuresOf(team),
    ]) {
      if (!entity.alive) continue;
      for (const weapon of [entity.def.weapon, entity.def.weapon2]) {
        if (weapon && (weapon.targets & TargetMask.Air) !== 0) aa++;
      }
    }
    return aa;
  }

  private countLosses(run: SkybridgeRun): void {
    for (const plan of run.plans) {
      let cursor = this.lossCursor.get(plan.index) ?? 0;
      while (cursor < plan.lossAt.length && run.elapsed >= plan.lossAt[cursor]) {
        run.losses++;
        cursor++;
      }
      this.lossCursor.set(plan.index, cursor);
    }
  }

  private resolveImpacts(run: SkybridgeRun): void {
    const due: { plan: SkybridgePlan; index: number; bomb: BombSample }[] = [];
    for (const plan of run.plans) {
      for (let index = 0; index < BOMBS_PER_SQUADRON; index++) {
        const key = `${plan.index}:${index}`;
        if (this.impactsResolved.has(key)) continue;
        const bomb = bombAt(plan, index);
        if (bomb.impactAt <= run.elapsed) due.push({ plan, index, bomb });
      }
    }
    due.sort((a, b) => a.bomb.impactAt - b.bomb.impactAt || a.index - b.index);
    for (let i = 0; i < Math.min(IMPACT_BUDGET, due.length); i++) {
      const item = due[i];
      this.impactsResolved.add(`${item.plan.index}:${item.index}`);
      this.impact(run, item.plan, item.index, item.bomb);
    }
  }

  /** Dropped and detonated are different truthful numbers, especially for duds. */
  private countBombsReleased(run: SkybridgeRun): void {
    for (const plan of run.plans) {
      for (let index = 0; index < BOMBS_PER_SQUADRON; index++) {
        const key = `${plan.index}:${index}`;
        if (this.releasesCounted.has(key)) continue;
        if (bombAt(plan, index).releaseAt > run.elapsed) continue;
        this.releasesCounted.add(key);
        run.bombsDropped++;
      }
    }
  }

  private impact(run: SkybridgeRun, plan: SkybridgePlan, index: number, bomb: BombSample): void {
    const gx = clamp(bomb.gx, 1, run.mapSize - 2);
    const gy = clamp(bomb.gy, 1, run.mapSize - 2);
    run.impacts++;
    const result = this.damageEnemyAt(run, gx, gy);
    run.kills += result.kills;
    for (const id of result.structures) this.structureHits.add(id);
    run.structuresHit = this.structureHits.size;
    const sequence = run.id * 1000 + plan.index * 100 + index;
    this.world.marks.craterField(gx, gy, sequence, 1);
    this.world.effects.spawnExplosion(gx, gy, 0, result.structures.length > 0 ? 2.6 : 1.8);
    if ((index % 12 === 0 || result.structures.length > 0) && run.fires.length < 48) {
      run.fires.push({
        gx, gy, at: run.elapsed, variant: sequence & 3, sequence, spread: false,
      });
      this.world.marks.scorchField(gx, gy, sequence, 1);
    }
    for (const id of result.structures) {
      if (this.chainStructures.has(id)) continue;
      const structure = this.world.entityById(id);
      const building = structure && isBuilding(structure.def) ? structure.def : null;
      const volatile = (building?.produces?.length ?? 0) > 0
        || structure?.def.id.toLowerCase().includes('silo') === true;
      if (!volatile) continue;
      this.chainStructures.add(id);
      if (run.secondaries.length < 20) {
        run.secondaries.push({ gx, gy, at: run.elapsed + 0.65, sequence: sequence + 50_000 });
      }
    }
    this.world.engagements.report(gx, gy, 1.4);
  }

  private damageEnemyAt(
    run: SkybridgeRun, gx: number, gy: number,
    damage = BOMB_DAMAGE, splash = BOMB_SPLASH,
  ): { kills: number; structures: number[] } {
    const source = this.source;
    if (!source) return { kills: 0, structures: [] };
    source.gx = gx;
    source.gy = gy;
    let kills = 0;
    this.world.unitHash.query(gx, gy, splash, (unit) => {
      if (!unit.alive || unit.team === run.team) return;
      const before = unit.alive;
      const falloff = clamp(1 - dist(gx, gy, unit.centreX, unit.centreY) / splash, 0.15, 1);
      unit.takeDamage(damage * falloff, DamageType.Explosive, this.world, source);
      if (before && !unit.alive) kills++;
    });
    const structures: number[] = [];
    for (const structure of this.world.structuresOf(this.world.enemyTeam(run.team))) {
      if (!structure.alive) continue;
      const d = dist(gx, gy, structure.centreX, structure.centreY) - structure.hitRadius;
      if (d > splash) continue;
      const before = structure.alive;
      const falloff = clamp(1 - Math.max(0, d) / splash, 0.15, 1);
      const dealt = structure.takeDamage(
        damage * falloff, DamageType.Explosive, this.world, source,
      );
      if (dealt > 0) structures.push(structure.id);
      if (before && !structure.alive) kills++;
    }
    return { kills, structures };
  }

  /** Resolve the scripted end of every real AA loss, including rare ramming. */
  private resolveBomberCrashes(run: SkybridgeRun): void {
    for (const plan of run.plans) {
      let cursor = this.crashCursor.get(plan.index) ?? 0;
      while (cursor < plan.crashAt.length && run.elapsed >= plan.crashAt[cursor]) {
        const gx = plan.crashX[cursor];
        const gy = plan.crashY[cursor];
        const result = this.damageEnemyAt(
          run, gx, gy, BOMBER_CRASH_DAMAGE, BOMBER_CRASH_SPLASH,
        );
        run.kills += result.kills;
        for (const id of result.structures) this.structureHits.add(id);
        run.structuresHit = this.structureHits.size;
        const sequence = run.id * 10_000 + plan.index * 100 + cursor;
        this.world.marks.craterField(gx, gy, sequence, 2);
        this.world.marks.scorchField(gx, gy, sequence, 2);
        run.fires.push({
          gx, gy, at: run.elapsed, variant: sequence & 3, sequence, spread: false,
        });
        if (run.fires.length > 64) run.fires.shift();
        if (plan.ramming[cursor]) run.rammings++;
        this.world.effects.spawnExplosion(gx, gy, 0, plan.ramming[cursor] ? 4.2 : 3.1);
        this.world.camera.reportImpact(gx, gy, plan.ramming[cursor] ? 9 : 6);
        cursor++;
      }
      this.crashCursor.set(plan.index, cursor);
    }
  }

  /** Delayed production cook-offs are facts on the run, so every view sees them. */
  private resolveSecondaries(run: SkybridgeRun): void {
    while (this.secondaryCursor < run.secondaries.length) {
      const secondary = run.secondaries[this.secondaryCursor];
      if (run.elapsed < secondary.at) break;
      const result = this.damageEnemyAt(run, secondary.gx, secondary.gy, 125, 3.4);
      run.kills += result.kills;
      this.world.marks.craterField(
        secondary.gx, secondary.gy, secondary.sequence, 2,
      );
      this.world.marks.scorchField(
        secondary.gx, secondary.gy, secondary.sequence, 2,
      );
      this.world.effects.spawnExplosion(secondary.gx, secondary.gy, 0, 4.2);
      this.world.camera.reportImpact(secondary.gx, secondary.gy, 9);
      this.secondaryCursor++;
    }
  }

  /**
   * Let the burn crawl through actual plant-bearing ground for thirty seconds.
   * One new cell every 1.5s and a hard 64-fire cap make this persistent weather,
   * not a particle system disguised as terrain logic.
   */
  private spreadFires(run: SkybridgeRun): void {
    while (run.elapsed >= this.nextFireSpreadAt && this.nextFireSpreadAt <= 54) {
      this.nextFireSpreadAt += 1.5;
      if (run.fires.length === 0 || run.fires.length >= 64) continue;
      const parent = run.fires[this.fireSpreadCursor++ % run.fires.length];
      let chosen: { gx: number; gy: number } | null = null;
      for (let attempt = 0; attempt < 8; attempt++) {
        const h = (parent.sequence * 1103515245 + attempt * 12345) >>> 0;
        const angle = ((h & 1023) / 1024) * Math.PI * 2;
        const gx = clamp(parent.gx + Math.cos(angle) * 1.7, 1, run.mapSize - 2);
        const gy = clamp(parent.gy + Math.sin(angle) * 1.7, 1, run.mapSize - 2);
        const biome = biomeDef(this.world.map.biome[this.world.map.idx(gx | 0, gy | 0)]);
        if (biome.isWater || biome.propDensity < 0.05) continue;
        chosen = { gx, gy };
        break;
      }
      if (!chosen) continue;
      const sequence = run.id * 100_000 + 70_000 + this.fireSpreadCursor;
      run.fires.push({
        ...chosen, at: run.elapsed, variant: sequence & 3, sequence, spread: true,
      });
      this.world.marks.scorchField(chosen.gx, chosen.gy, sequence, 1);
    }
  }

  private releaseInsertion(run: SkybridgeRun): void {
    while (this.podCursor < POD_TOTAL) {
      const planned = run.podSpots[this.podCursor];
      if (!planned) break;
      if (run.elapsed < planned.resolveAt) break;
      run.pods++;
      if (planned.shotDownAt >= 0) {
        run.podLosses++;
        this.podCursor++;
        continue;
      }
      if (this.spawnGroundUnit(run, 'rifleman', planned.gx, planned.gy)) {
        run.troopsLanded++;
      }
      this.world.effects.spawnDropPod(planned.gx, planned.gy,
        this.world.map.elevationAt(planned.gx | 0, planned.gy | 0), 0xffd36b);
      this.podCursor++;
    }

    while (this.gunshipCursor < GUNSHIP_TOTAL) {
      const at = 29 + this.gunshipCursor * 1.35;
      if (run.elapsed < at) break;
      const spot = this.bombedLanding(run, 41 + this.gunshipCursor * 19);
      const unit = this.world.spawnUnit(defOf('gunship'), run.team, spot.gx, spot.gy);
      if (unit) {
        unit.z = Math.max(unit.z, 32);
        unit.giftedUntil = this.world.elapsed + 18;
        // The badge goes; the fact does not. See `SimEntity.boughtBy`.
        unit.boughtBy = run.donor;
        unit.orderMove(this.world.homePosition(this.world.enemyTeam(run.team)).gx,
          this.world.homePosition(this.world.enemyTeam(run.team)).gy, this.world);
        run.gunships++;
      }
      this.gunshipCursor++;
    }

    while (this.tankCursor < TANK_TOTAL) {
      const planned = run.tankSpots[this.tankCursor];
      if (!planned) break;
      const { landAt } = planned;
      if (run.elapsed < landAt) break;
      this.spawnGroundUnit(run, 'heavyTank', planned.gx, planned.gy);
      this.world.effects.spawnDust(planned.gx, planned.gy, 0);
      this.world.camera.reportImpact(planned.gx, planned.gy, 7);
      run.tanks++;
      this.tankCursor++;
    }
  }

  /**
   * Choose every insertion point before anything begins to fall.
   *
   * Besides making the sub-beats deterministic, this is required by the wire:
   * a spectator needs the destination during descent, not one snapshot after
   * the pod has already landed. All points are biased to actual bomb scars and
   * snapped onto passable ground by {@link bombedLanding}.
   */
  private prepareInsertion(run: SkybridgeRun): void {
    if (run.elapsed < 24 || run.podSpots.length > 0) return;
    const anchor = this.bombedLanding(run, 17);
    run.platformX = anchor.gx;
    run.platformY = anchor.gy;
    const aa = this.antiAirStrength(this.world.enemyTeam(run.team));
    const podLossCount = Math.min(POD_AA_CAP, Math.max(0, Math.floor((aa + 1) / 3)));
    const podRng = new RNG((this.world.seed ^ run.id * 0x7f4a7c15) >>> 0);
    const lost = new Set<number>();
    while (lost.size < podLossCount) lost.add(podRng.int(0, POD_TOTAL - 2));
    let survivor = POD_TOTAL - 1;
    while (lost.has(survivor) && survivor > 0) survivor--;
    for (let i = 0; i < POD_TOTAL; i++) {
      const releaseAt = 27 + Math.floor(i / 8) * 1.45 + (i % 8) * 0.12;
      const landAt = releaseAt + 1.2;
      const spot = this.bombedLanding(run, i * 7 + 3);
      const shotDownAt = lost.has(i)
        ? releaseAt + 0.42 + ((i * 17 + run.id) % 5) * 0.09 : -1;
      const badLanding = i === survivor;
      run.podSpots.push({
        ...spot, releaseAt, landAt, shotDownAt,
        survivor: badLanding,
        resolveAt: shotDownAt >= 0 ? shotDownAt : landAt + (badLanding ? 2 : 0),
      });
    }
    for (let i = 0; i < TANK_TOTAL; i++) {
      const releaseAt = 34 + i * 1.45;
      const landAt = releaseAt + 2.2;
      const spot = this.bombedLanding(run, 83 + i * 29);
      run.tankSpots.push({ ...spot, releaseAt, landAt });
    }
  }

  private bombedLanding(run: SkybridgeRun, pick: number): { gx: number; gy: number } {
    const plan = run.plans[pick % Math.max(1, run.plans.length)];
    const bomb = plan ? bombAt(plan, pick % BOMBS_PER_SQUADRON) : null;
    const fallback = this.world.homePosition(run.team);
    const gx = bomb?.gx ?? fallback.gx;
    const gy = bomb?.gy ?? fallback.gy;
    const legal = this.world.nav.nearestPassable(
      Math.round(gx), Math.round(gy), MoveClass.Ground, 7,
    );
    return legal ? { gx: legal.x + 0.5, gy: legal.y + 0.5 } : fallback;
  }

  private spawnGroundUnit(run: SkybridgeRun, id: string, gx: number, gy: number): boolean {
    const unit = this.world.spawnUnit(defOf(id), run.team, gx, gy);
    if (!unit) return false;
    unit.giftedUntil = this.world.elapsed + 18;
    unit.boughtBy = run.donor;
    const enemy = this.world.homePosition(this.world.enemyTeam(run.team));
    unit.orderMove(enemy.gx, enemy.gy, this.world, 2);
    return true;
  }

  private updatePlatform(run: SkybridgeRun): void {
    if (run.elapsed >= 42 && run.platformId === 0 && run.platformState === 'none') {
      const gx = run.platformX;
      const gy = run.platformY;
      const platform = this.world.spawnCommandPlatform(run.team, run.donor, gx, gy, run.id);
      if (platform) {
        run.platformId = platform.id;
        run.platformX = gx;
        run.platformY = gy;
        run.platformState = 'inbound';
      }
    }

    if (run.platformId === 0) return;
    const platform = this.world.entityById(run.platformId);
    if (platform instanceof CommandPlatform && platform.alive) {
      run.platformRemaining = platform.remaining;
      run.platformX = platform.gx;
      run.platformY = platform.gy;
      run.platformState = platform.platformState === 'descending' ? 'inbound'
        : platform.platformState === 'anchoring' ? 'anchoring'
          : platform.platformState === 'disabled' ? 'disabled'
            : platform.platformState === 'departing' ? 'departed' : 'station';
      return;
    }

    const crashed = this.world.skybridgeWrecks.some((w) => w.runId === run.id)
      || this.world.skybridgeCrashes.some((w) => w.runId === run.id);
    run.platformState = crashed ? 'crashed' : 'departed';
    run.platformRemaining = 0;
    if (run.elapsed >= SKYBRIDGE_CINEMATIC_SECONDS) run.phase = 'complete';
  }
}

/** A wire row is already data-only; copy it so snapshots cannot mutate history. */
export function skybridgeFromWire(run: SkybridgeRun): SkybridgeRun {
  return {
    ...run,
    team: run.team as TeamId,
    plans: run.plans.map((p) => ({
      ...p, losses: [...p.losses], lossAt: [...p.lossAt],
      crashAt: [...(p.crashAt ?? [])], crashX: [...(p.crashX ?? [])],
      crashY: [...(p.crashY ?? [])], ramming: [...(p.ramming ?? [])],
    })),
    fires: run.fires.map((f) => ({ ...f })),
    secondaries: (run.secondaries ?? []).map((s) => ({ ...s })),
    podSpots: run.podSpots.map((p) => ({ ...p })),
    tankSpots: run.tankSpots.map((p) => ({ ...p })),
  };
}
