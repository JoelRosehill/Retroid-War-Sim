/**
 * Deterministic world-space presentation for OPERATION SKYBRIDGE.
 *
 * No transient effect is sent over the socket. The server sends one operation
 * clock, five compact formation plans and truthful counters; every page derives
 * bomber, bomb, blast, pod and platform positions from those facts. `/live`
 * therefore cannot show a different squadron or a different impact from
 * `/admin`, and a late join reconstructs the craters instead of seeing a clean
 * map beneath a smoke readout.
 */
import { Container, Graphics, Sprite, Texture } from 'pixi.js';
import { Layer, TEAMS, type TeamId } from '../core/Config';
import { clamp } from '../core/MathUtils';
import { depthKey, gridToScreen } from '../iso/Iso';
import { SkybridgeSprites } from '../render/SkybridgeSprites';
import { stencilText } from '../render/Stencil';
import {
  BLAST_FRAMES, FIRE_FRAMES, FLAK_FRAMES, SKYBRIDGE_FPS,
} from '../render/sprites/skybridge';
import {
  BOMB_FALL_SECONDS, BOMBERS_PER_SQUADRON, BOMBER_FLIGHT_SECONDS,
  BOMBS_PER_SQUADRON, bomberAt, bombAt,
  type SkybridgePlan, type SkybridgeRun,
} from '../systems/Skybridge';
import type { World } from '../systems/World';

const MAX_BOMBERS = 40;
const MAX_BOMBS = 96;
const MAX_BLASTS = 30;
const MAX_FLAK = 24;
const MAX_CRASHES = 15;
const MAX_BOMBER_WRECKS = 15;
const MAX_FIRES = 64;
const MAX_SMOKE = 18;
const PODS = 40;
const TANKS = 4;
const FLARES = 5;
const LZ_DASHES = 20;
const CRATER_REBUILD_BUDGET = 20;

interface Pool {
  readonly views: Sprite[];
  used: number;
}

/** Create fixed pools once. No sprite allocation happens during the carpet. */
function makePool(container: Container, count: number): Pool {
  const views: Sprite[] = [];
  for (let i = 0; i < count; i++) {
    const view = new Sprite(Texture.EMPTY);
    view.anchor.set(0.5, 0.5);
    view.visible = false;
    container.addChild(view);
    views.push(view);
  }
  return { views, used: 0 };
}

function take(pool: Pool, texture: Texture): Sprite | null {
  /*
   * Exhaustion is not a checkout.
   *
   * Several retained operations can legitimately ask a 64-sprite fire pool to
   * draw more than 64 old fires. Advancing `used` before checking the fixed
   * pool meant every refused draw inflated the cursor; on the next frame
   * `reset` walked off the array and the whole render ticker died. The cap is
   * intentional, so refuse without moving it.
   */
  if (pool.used >= pool.views.length) return null;
  const view = pool.views[pool.used++];
  view.texture = texture;
  view.visible = true;
  view.alpha = 1;
  view.scale.set(1);
  return view;
}

function reset(pool: Pool): void {
  // Clamp as a second line of defence for hot-reloaded pages holding an old,
  // already-overflowed cursor from before `take` was fixed.
  const used = Math.min(pool.used, pool.views.length);
  for (let i = 0; i < used; i++) pool.views[i].visible = false;
  pool.used = 0;
}

export class SkybridgeView {
  readonly ground = new Container();
  readonly sky = new Container();

  private readonly sets = new Map<TeamId, SkybridgeSprites>();
  private readonly bombers: Pool;
  private readonly bombs: Pool;
  private readonly blasts: Pool;
  private readonly flak: Pool;
  private readonly crashes: Pool;
  private readonly bomberWrecks: Pool;
  private readonly shadows: Pool;
  private readonly fires: Pool;
  private readonly smoke: Pool;
  private readonly flares: Pool;
  private readonly lz: Pool;
  private readonly pods: Pool;
  private readonly duds: Pool;
  private readonly podWrecks: Pool;
  private readonly drops: Pool;
  private readonly pallets: Pool;
  private readonly platformShadows: Pool;
  private readonly fastRope: Pool;
  private readonly fallingPlatforms: Pool;
  private readonly platformWrecks: Pool;
  private readonly pathfinder = new Sprite(Texture.EMPTY);
  private readonly contrails = new Graphics();
  private readonly tethers = new Graphics();
  private readonly stamped = new Set<string>();
  private readonly noseArt = new Map<string, { sprite: Sprite; stencil: string }>();
  private clock = 0;

  constructor(private readonly world: World, private readonly replica: boolean) {
    this.ground.eventMode = 'none';
    this.sky.eventMode = 'none';
    world.shadowLayer.addChild(this.ground);
    world.skyLayer.addChild(this.sky);

    this.bombers = makePool(this.sky, MAX_BOMBERS);
    this.bombs = makePool(this.sky, MAX_BOMBS);
    this.blasts = makePool(this.sky, MAX_BLASTS);
    this.flak = makePool(this.sky, MAX_FLAK);
    this.crashes = makePool(this.sky, MAX_CRASHES);
    this.bomberWrecks = makePool(this.ground, MAX_BOMBER_WRECKS);
    this.shadows = makePool(this.ground, 2);
    this.fires = makePool(this.sky, MAX_FIRES);
    this.smoke = makePool(this.sky, MAX_SMOKE);
    this.flares = makePool(this.sky, FLARES);
    this.lz = makePool(this.ground, LZ_DASHES);
    this.pods = makePool(this.sky, PODS);
    this.duds = makePool(this.ground, 5);
    this.podWrecks = makePool(this.ground, PODS);
    this.drops = makePool(this.sky, TANKS);
    this.pallets = makePool(this.ground, TANKS);
    this.platformShadows = makePool(this.ground, 4);
    this.fastRope = makePool(this.sky, 16);
    this.fallingPlatforms = makePool(this.sky, 4);
    this.platformWrecks = makePool(this.ground, 8);

    this.pathfinder.anchor.set(0.5, 0.5);
    this.pathfinder.visible = false;
    this.sky.addChild(this.pathfinder);
    this.sky.addChild(this.contrails);
    this.sky.addChild(this.tethers);
  }

  private setFor(team: TeamId): SkybridgeSprites {
    const held = this.sets.get(team);
    if (held) return held;
    const set = SkybridgeSprites.bake(this.world.seed, TEAMS[team].accent);
    this.sets.set(team, set);
    return set;
  }

  update(dt: number): void {
    this.clock += dt;
    for (const pool of [this.bombers, this.bombs, this.blasts, this.flak,
      this.crashes, this.bomberWrecks, this.shadows, this.fires, this.smoke,
      this.flares, this.lz, this.pods, this.duds, this.podWrecks,
      this.drops, this.pallets, this.platformShadows,
      this.fastRope, this.fallingPlatforms, this.platformWrecks]) reset(pool);
    for (const entry of this.noseArt.values()) entry.sprite.visible = false;
    this.pathfinder.visible = false;
    this.contrails.clear();
    this.tethers.clear();

    const runs = [...this.world.skybridgeHistory];
    const current = this.world.skybridge;
    if (current && !runs.some((run) => run.id === current.id)) runs.push(current);
    if (runs.length === 0) return;

    // Permanent aftermath from every retained operation.
    for (const run of runs) {
      this.rebuildCraters(run);
      this.drawFires(run);
      this.drawBomberWrecks(run);
    }
    if (current) this.drawRun(current);
    this.drawPlatforms();
  }

  private drawRun(run: SkybridgeRun): void {
    const set = this.setFor(run.team);
    this.drawApproach(run, set);
    this.drawFormations(run, set);
    this.drawBombs(run, set);
    this.drawImpacts(run, set);
    this.drawFlak(run, set);
    this.drawMarkers(run, set);
    this.drawInsertion(run, set);
  }

  /** Tiny provisional formation for the seven seconds before plan one exists. */
  private drawApproach(run: SkybridgeRun, set: SkybridgeSprites): void {
    if (run.elapsed < 3 || run.elapsed >= 10 || run.plans.length > 0) return;
    const home = this.world.homePosition(run.team);
    const enemy = this.world.homePosition(this.world.enemyTeam(run.team));
    const p = clamp((run.elapsed - 3) / 7, 0, 1);
    const fx = enemy.gx - home.gx;
    const fy = enemy.gy - home.gy;
    const length = Math.max(1, Math.hypot(fx, fy));
    const ux = fx / length;
    const uy = fy / length;
    const px = -uy;
    const py = ux;
    const cx = enemy.gx - ux * (39 - p * 22);
    const cy = enemy.gy - uy * (39 - p * 22);
    const scale = 0.2 + p * 0.42;
    const frame = Math.floor(run.elapsed * SKYBRIDGE_FPS);
    for (let i = 0; i < BOMBERS_PER_SQUADRON; i++) {
      const row = Math.floor(i / 5);
      const col = i % 5;
      const view = take(this.bombers, set.bomberAt(frame, run.elapsed >= 9.5));
      if (!view) break;
      const gx = cx - ux * row * 1.4 + px * (col - 2) * 1.1;
      const gy = cy - uy * row * 1.4 + py * (col - 2) * 1.1;
      const at = gridToScreen(gx, gy, 18);
      view.position.set(Math.round(at.x), Math.round(at.y));
      view.scale.set(scale * this.facing(ux, uy), scale);
      view.zIndex = depthKey(gx, gy, Layer.Air, 30 + row);
    }
    const shadow = take(this.shadows, set.shadow);
    if (shadow) {
      const at = gridToScreen(cx + ux * 6, cy + uy * 6, 0);
      shadow.position.set(Math.round(at.x), Math.round(at.y));
      shadow.scale.set(0.55 + p * 1.1, 0.35 + p * 0.6);
      shadow.alpha = this.reducedMotion ? 0.28 : 0.18 + p * 0.28;
      shadow.zIndex = depthKey(cx, cy, Layer.Shadow);
    }
  }

  private drawFormations(run: SkybridgeRun, set: SkybridgeSprites): void {
    const frame = Math.floor(run.elapsed * SKYBRIDGE_FPS);
    for (const plan of run.plans) {
      if (run.elapsed < plan.start || run.elapsed >= plan.start + BOMBER_FLIGHT_SECONDS) continue;
      const lost = new Map<number, number>();
      plan.losses.forEach((id, i) => lost.set(id, plan.lossAt[i]));
      for (let i = 0; i < BOMBERS_PER_SQUADRON; i++) {
        const lossAt = lost.get(i);
        if (lossAt !== undefined && run.elapsed >= lossAt) continue;
        const pos = bomberAt(plan, i, run.elapsed);
        if (pos.gx < -5 || pos.gy < -5 || pos.gx > run.mapSize + 5 || pos.gy > run.mapSize + 5) continue;
        const view = take(this.bombers, set.bomberAt(frame, run.elapsed > plan.start + 1.6));
        if (!view) break;
        const at = gridToScreen(pos.gx, pos.gy, pos.z);
        view.position.set(Math.round(at.x), Math.round(at.y));
        const facing = this.facing(Math.cos(plan.angle), Math.sin(plan.angle));
        view.scale.set(facing, 1);
        view.zIndex = depthKey(pos.gx, pos.gy, Layer.Air, 50 + i);
        this.drawContrail(at.x, at.y, plan.angle, pos.gx, pos.gy);
        if (i === 0) this.drawNoseArt(run, plan, at.x, at.y, facing, view.zIndex + 1);
      }

      const centre = bomberAt(plan, 9, run.elapsed);
      const shadow = take(this.shadows, set.shadow);
      if (shadow) {
        const ahead = 5;
        const gx = centre.gx + Math.cos(plan.angle) * ahead;
        const gy = centre.gy + Math.sin(plan.angle) * ahead;
        const at = gridToScreen(gx, gy, this.world.map.elevationAt(gx | 0, gy | 0));
        shadow.position.set(Math.round(at.x), Math.round(at.y));
        shadow.scale.set(2.25, 1.3);
        shadow.alpha = 0.42;
        shadow.zIndex = depthKey(gx, gy, Layer.Shadow);
      }

      this.drawCrashes(run, plan, set);
    }
  }

  /** Paint the donor's cached 3×5 stencil onto each squadron lead. */
  private drawNoseArt(
    run: SkybridgeRun, plan: SkybridgePlan,
    x: number, y: number, facing: number, zIndex: number,
  ): void {
    const key = `${run.id}:${plan.index}`;
    let held = this.noseArt.get(key);
    if (!held) {
      const stencil = stencilText(run.donor, plan.index + 1);
      const sprite = new Sprite(this.world.stencils.acquire(stencil));
      sprite.anchor.set(0.5, 0.5);
      sprite.scale.set(0.82);
      sprite.visible = false;
      this.sky.addChild(sprite);
      held = { sprite, stencil };
      this.noseArt.set(key, held);
    }
    held.sprite.visible = true;
    // Counter-mirrored by being a separate sprite: a donor name never reads backwards.
    held.sprite.position.set(Math.round(x + facing * 9), Math.round(y - 3));
    held.sprite.zIndex = zIndex;
  }

  private drawContrail(
    x: number, y: number, angle: number, gx: number, gy: number,
  ): void {
    const here = gridToScreen(gx, gy, 18);
    const back = gridToScreen(gx - Math.cos(angle), gy - Math.sin(angle), 18);
    const dx = back.x - here.x;
    const dy = back.y - here.y;
    const len = Math.max(1, Math.hypot(dx, dy));
    const ux = dx / len;
    const uy = dy / len;
    for (let i = 0; i < 3; i++) {
      const from = 11 + i * 7;
      this.contrails.moveTo(Math.round(x + ux * from), Math.round(y + uy * from));
      this.contrails.lineTo(Math.round(x + ux * (from + 4)), Math.round(y + uy * (from + 4)));
    }
    this.contrails.stroke({ color: 0xc7ccd0, width: 1, alpha: 0.42 });
  }

  private drawCrashes(run: SkybridgeRun, plan: SkybridgePlan, set: SkybridgeSprites): void {
    for (let i = 0; i < plan.losses.length; i++) {
      const atTime = plan.lossAt[i];
      const age = run.elapsed - atTime;
      const duration = Math.max(0.1, plan.crashAt[i] - atTime);
      if (age < 0 || age >= duration) continue;
      const start = bomberAt(plan, plan.losses[i], atTime);
      const p = clamp(age / duration, 0, 1);
      const gx = start.gx + (plan.crashX[i] - start.gx) * p;
      const gy = start.gy + (plan.crashY[i] - start.gy) * p;
      const ground = this.world.map.elevationAt(plan.crashX[i] | 0, plan.crashY[i] | 0);
      const z = ground + (start.z - ground) * (1 - p * p);
      const view = take(this.crashes, set.bomberCrash[Math.floor(age * SKYBRIDGE_FPS) & 3]);
      if (!view) break;
      const screen = gridToScreen(gx, gy, z);
      view.position.set(Math.round(screen.x), Math.round(screen.y));
      view.scale.set(this.facing(Math.cos(plan.angle), Math.sin(plan.angle)), 1);
      view.zIndex = depthKey(gx, gy, Layer.Air, 70);
    }
  }

  /** AA kills remain as connected, ground-plane wrecks for the rest of the match. */
  private drawBomberWrecks(run: SkybridgeRun): void {
    const set = this.setFor(run.team);
    for (const plan of run.plans) {
      for (let i = 0; i < plan.crashAt.length; i++) {
        if (run.elapsed < plan.crashAt[i]) continue;
        const view = take(this.bomberWrecks,
          set.bomberWreck[(plan.seed + i) % set.bomberWreck.length]);
        if (!view) return;
        const gx = plan.crashX[i];
        const gy = plan.crashY[i];
        const z = this.world.map.elevationAt(gx | 0, gy | 0);
        const at = gridToScreen(gx, gy, z);
        view.position.set(Math.round(at.x), Math.round(at.y));
        view.scale.set(this.facing(Math.cos(plan.angle), Math.sin(plan.angle)), 1);
        view.zIndex = depthKey(gx, gy, Layer.Shadow, 3);
      }
    }
  }

  private drawBombs(run: SkybridgeRun, set: SkybridgeSprites): void {
    const frame = Math.floor(run.elapsed * SKYBRIDGE_FPS);
    for (const plan of run.plans) {
      for (let i = 0; i < BOMBS_PER_SQUADRON; i++) {
        const bomb = bombAt(plan, i);
        if (run.elapsed < bomb.releaseAt || run.elapsed >= bomb.impactAt) continue;
        if (bomb.dud && run.elapsed >= bomb.landAt) {
          const view = take(this.duds, set.dud[frame & 3]);
          if (!view) return;
          const ground = this.world.map.elevationAt(bomb.gx | 0, bomb.gy | 0);
          const at = gridToScreen(bomb.gx, bomb.gy, ground);
          view.position.set(Math.round(at.x), Math.round(at.y - 4));
          view.zIndex = depthKey(bomb.gx, bomb.gy, Layer.Shadow, 4);
          continue;
        }
        const release = bomberAt(plan, bomb.bomber, bomb.releaseAt);
        const p = clamp((run.elapsed - bomb.releaseAt) / BOMB_FALL_SECONDS, 0, 1);
        const gx = release.gx + (bomb.gx - release.gx) * p;
        const gy = release.gy + (bomb.gy - release.gy) * p;
        const ground = this.world.map.elevationAt(bomb.gx | 0, bomb.gy | 0);
        // Fast at the end, as gravity should read, but still an authored path.
        const z = ground + (release.z - ground) * (1 - p * p);
        const view = take(this.bombs, set.bomb[frame & 3]);
        if (!view) return;
        const at = gridToScreen(gx, gy, z);
        view.position.set(Math.round(at.x), Math.round(at.y));
        const grow = 0.55 + p * 0.85;
        view.scale.set(grow);
        view.zIndex = depthKey(gx, gy, Layer.Air, 90);
      }
    }
  }

  private drawImpacts(run: SkybridgeRun, set: SkybridgeSprites): void {
    for (const plan of run.plans) {
      for (let i = 0; i < BOMBS_PER_SQUADRON; i++) {
        const bomb = bombAt(plan, i);
        const age = run.elapsed - bomb.impactAt;
        if (age < 0 || age >= 0.72) continue;
        const frame = Math.min(BLAST_FRAMES - 1, Math.floor(age * SKYBRIDGE_FPS));
        const view = take(this.blasts, set.blast[frame]);
        if (!view) return;
        const gx = clamp(bomb.gx, 1, run.mapSize - 2);
        const gy = clamp(bomb.gy, 1, run.mapSize - 2);
        const z = this.world.map.elevationAt(gx | 0, gy | 0);
        const at = gridToScreen(gx, gy, z);
        view.position.set(Math.round(at.x), Math.round(at.y));
        view.scale.set(i % 9 === 0 ? 1.35 : 1);
        view.zIndex = depthKey(gx, gy, Layer.Effect, 80);
      }
    }
    for (const secondary of run.secondaries ?? []) {
      const age = run.elapsed - secondary.at;
      if (age < 0 || age >= 0.72) continue;
      const frame = Math.min(BLAST_FRAMES - 1, Math.floor(age * SKYBRIDGE_FPS));
      const view = take(this.blasts, set.blast[frame]);
      if (!view) return;
      const z = this.world.map.elevationAt(secondary.gx | 0, secondary.gy | 0);
      const at = gridToScreen(secondary.gx, secondary.gy, z);
      view.position.set(Math.round(at.x), Math.round(at.y));
      view.scale.set(1.65);
      view.zIndex = depthKey(secondary.gx, secondary.gy, Layer.Effect, 90);
    }
  }

  private drawFlak(run: SkybridgeRun, set: SkybridgeSprites): void {
    if (run.elapsed < 5 || run.elapsed > 24) return;
    for (const plan of run.plans) {
      // Real shootdowns get a concentrated burst; the rest is harmless barrage.
      const bursts = [
        ...plan.lossAt,
        plan.start + 0.42, plan.start + 1.08, plan.start + 2.04, plan.start + 3.11,
      ];
      for (let i = 0; i < bursts.length; i++) {
        const age = run.elapsed - bursts[i];
        if (age < 0 || age > 0.46) continue;
        const bomber = plan.losses[i] ?? ((i * 7 + plan.index * 3) % BOMBERS_PER_SQUADRON);
        const pos = bomberAt(plan, bomber, bursts[i]);
        const frame = Math.min(FLAK_FRAMES - 1, Math.floor(age * SKYBRIDGE_FPS));
        const view = take(this.flak, set.flak[frame]);
        if (!view) return;
        const jitter = ((plan.seed >>> (i & 15)) & 3) - 1;
        const at = gridToScreen(pos.gx + jitter, pos.gy - jitter * 0.4, pos.z);
        view.position.set(Math.round(at.x), Math.round(at.y));
        view.zIndex = depthKey(pos.gx, pos.gy, Layer.Effect, 100);
      }
    }
  }

  private drawMarkers(run: SkybridgeRun, set: SkybridgeSprites): void {
    if (run.elapsed < 24 || run.elapsed > 44) return;
    const x = run.platformX;
    const y = run.platformY;
    const frame = Math.floor(run.elapsed * SKYBRIDGE_FPS);
    if (run.elapsed < 27) {
      const p = clamp((run.elapsed - 24) / 3, 0, 1);
      const home = this.world.homePosition(run.team);
      const enemy = this.world.homePosition(this.world.enemyTeam(run.team));
      const gx = home.gx + (enemy.gx - home.gx) * p;
      const gy = home.gy + (enemy.gy - home.gy) * p;
      const at = gridToScreen(gx, gy, 6);
      this.pathfinder.texture = set.pathfinder[frame & 3];
      this.pathfinder.visible = true;
      this.pathfinder.position.set(Math.round(at.x), Math.round(at.y));
      this.pathfinder.scale.set(this.facing(enemy.gx - home.gx, enemy.gy - home.gy), 1);
      this.pathfinder.zIndex = depthKey(gx, gy, Layer.Air, 120);
    }
    for (let i = 0; i < FLARES; i++) {
      const angle = (i / FLARES) * Math.PI * 2 + 0.3;
      const gx = x + Math.cos(angle) * 5.5;
      const gy = y + Math.sin(angle) * 4;
      const view = take(this.flares, set.flare[frame & 3]);
      if (!view) break;
      const at = gridToScreen(gx, gy, this.world.map.elevationAt(gx | 0, gy | 0));
      view.position.set(Math.round(at.x), Math.round(at.y - 18));
      view.zIndex = depthKey(gx, gy, Layer.Effect, 30);
    }
    for (let i = 0; i < LZ_DASHES; i++) {
      const side = Math.floor(i / 5);
      const along = (i % 5) / 4 * 2 - 1;
      const gx = side === 0 ? x - 7 : side === 2 ? x + 7 : x + along * 7;
      const gy = side === 1 ? y - 5 : side === 3 ? y + 5 : y + along * 5;
      const view = take(this.lz, set.lzDash);
      if (!view) break;
      const at = gridToScreen(gx, gy, this.world.map.elevationAt(gx | 0, gy | 0));
      view.position.set(Math.round(at.x), Math.round(at.y));
      view.alpha = 0.72 + ((frame + i) & 1) * 0.2;
      view.zIndex = depthKey(gx, gy, Layer.Shadow, 3);
    }
  }

  private drawInsertion(run: SkybridgeRun, set: SkybridgeSprites): void {
    const frame = Math.floor(run.elapsed * SKYBRIDGE_FPS);
    for (const spot of run.podSpots) {
      if (run.elapsed < spot.releaseAt) continue;
      const ground = this.world.map.elevationAt(spot.gx | 0, spot.gy | 0);
      if (spot.shotDownAt >= 0 && run.elapsed >= spot.shotDownAt) {
        const age = run.elapsed - spot.shotDownAt;
        if (age < 0.72) {
          const p = clamp((spot.shotDownAt - spot.releaseAt)
            / Math.max(0.1, spot.landAt - spot.releaseAt), 0, 1);
          const frame = Math.min(BLAST_FRAMES - 1, Math.floor(age * SKYBRIDGE_FPS));
          const view = take(this.blasts, set.blast[frame]);
          if (!view) break;
          const z = ground + 22 * (1 - p * p);
          const at = gridToScreen(spot.gx, spot.gy, z);
          view.position.set(Math.round(at.x), Math.round(at.y));
          view.scale.set(0.72);
          view.zIndex = depthKey(spot.gx, spot.gy, Layer.Air, 110);
        }
        continue;
      }
      if (run.elapsed < spot.landAt) {
        const p = clamp((run.elapsed - spot.releaseAt) / (spot.landAt - spot.releaseAt), 0, 1);
        const view = take(this.pods, set.pod[Math.min(3, Math.floor(p * 4))]);
        if (!view) break;
        const z = ground + 22 * (1 - p * p);
        const at = gridToScreen(spot.gx, spot.gy, z);
        view.position.set(Math.round(at.x), Math.round(at.y));
        view.scale.set(0.7 + p * 0.45);
        view.zIndex = depthKey(spot.gx, spot.gy, Layer.Air, 90);
      } else {
        const wreck = take(this.podWrecks, spot.survivor ? set.sidePod : set.podWreck);
        if (!wreck) break;
        const at = gridToScreen(spot.gx, spot.gy, ground);
        wreck.position.set(Math.round(at.x), Math.round(at.y));
        wreck.zIndex = depthKey(spot.gx, spot.gy, Layer.Shadow, 2);
      }
    }
    for (const spot of run.tankSpots) {
      if (run.elapsed < spot.releaseAt) continue;
      const ground = this.world.map.elevationAt(spot.gx | 0, spot.gy | 0);
      if (run.elapsed < spot.landAt) {
        const p = clamp((run.elapsed - spot.releaseAt) / (spot.landAt - spot.releaseAt), 0, 1);
        const view = take(this.drops, set.heavyDrop[frame & 3]);
        if (!view) break;
        const z = ground + 26 * (1 - p * p);
        const at = gridToScreen(spot.gx, spot.gy, z);
        view.position.set(Math.round(at.x), Math.round(at.y));
        // Chutes snap out of sight for the final tile.
        view.alpha = p > 0.88 ? Math.max(0, (1 - p) / 0.12) : 1;
        view.zIndex = depthKey(spot.gx, spot.gy, Layer.Air, 100);
      } else {
        const wreck = take(this.pallets, set.palletWreck);
        if (!wreck) break;
        const at = gridToScreen(spot.gx, spot.gy, ground);
        wreck.position.set(Math.round(at.x), Math.round(at.y));
        wreck.zIndex = depthKey(spot.gx, spot.gy, Layer.Shadow, 2);
      }
    }
  }

  private drawFires(run: SkybridgeRun): void {
    const set = this.setFor(run.team);
    const entries = run.fires.slice(-MAX_FIRES);
    for (let i = 0; i < entries.length; i++) {
      const fire = entries[i];
      const age = Math.max(0, run.elapsed - fire.at);
      if (age >= 30) continue;
      const view = take(this.fires, set.fire[(Math.floor(this.clock * SKYBRIDGE_FPS)
        + fire.variant) % FIRE_FRAMES]);
      if (!view) break;
      const z = this.world.map.elevationAt(fire.gx | 0, fire.gy | 0);
      const at = gridToScreen(fire.gx, fire.gy, z);
      view.position.set(Math.round(at.x), Math.round(at.y - 8));
      view.scale.set(0.75 + (fire.variant & 1) * 0.2);
      view.zIndex = depthKey(fire.gx, fire.gy, Layer.Effect, 15);

      if (i >= entries.length - MAX_SMOKE && age > 0.6) {
        const smoke = take(this.smoke, set.smoke[Math.min(4, Math.floor(age * 0.7))]);
        if (!smoke) continue;
        smoke.position.set(Math.round(at.x + Math.sin(age * 0.3 + i) * 5),
          Math.round(at.y - 22));
        smoke.alpha = 0.58;
        smoke.zIndex = depthKey(fire.gx, fire.gy, Layer.Effect, 12);
      }
    }
  }

  private drawPlatforms(): void {
    for (const platform of this.world.commandPlatforms()) {
      const set = this.setFor(platform.team);
      const shadow = take(this.platformShadows, set.shadow);
      if (shadow) {
        const at = gridToScreen(platform.gx, platform.gy, platform.groundElevation);
        shadow.position.set(Math.round(at.x), Math.round(at.y));
        shadow.scale.set(0.9, 0.52);
        shadow.alpha = 0.52;
        shadow.zIndex = depthKey(platform.gx, platform.gy, Layer.Shadow);
      }
      if (platform.platformState === 'anchoring' || platform.platformState === 'station'
        || platform.platformState === 'disabled') {
        const hull = gridToScreen(platform.gx, platform.gy,
          platform.groundElevation + platform.z);
        const offsets = [[-3.6, -2.5], [3.6, -2.5], [-3.6, 2.5], [3.6, 2.5]] as const;
        for (let i = 0; i < platform.tetherCount; i++) {
          const [dx, dy] = offsets[i];
          const ground = gridToScreen(platform.gx + dx, platform.gy + dy,
            this.world.map.elevationAt((platform.gx + dx) | 0, (platform.gy + dy) | 0));
          this.tethers.moveTo(Math.round(hull.x + (i - 1.5) * 17), Math.round(hull.y + 18));
          this.tethers.lineTo(Math.round(ground.x), Math.round(ground.y));
        }
        this.tethers.stroke({ color: 0x161a20, width: 2, alpha: 0.9 });
      }
      // Every 30 support-seconds, four bodies slide visibly down the live tethers.
      const served = Math.max(0, 120 - platform.remaining);
      const sinceDrop = served > 0 ? served % 30 : 99;
      if (platform.platformState === 'station' && platform.troopsDropped > 0 && sinceDrop < 2.2) {
        const hull = gridToScreen(platform.gx, platform.gy,
          platform.groundElevation + platform.z);
        for (let i = 0; i < 4; i++) {
          const p = clamp((sinceDrop - i * 0.16) / 1.55, 0, 1);
          if (sinceDrop < i * 0.16 || p >= 1) continue;
          const view = take(this.fastRope,
            set.fastRope[(Math.floor(this.clock * SKYBRIDGE_FPS) + i) & 3]);
          if (!view) break;
          const ground = gridToScreen(platform.gx + (i - 1.5) * 0.45,
            platform.gy + (i & 1 ? 0.5 : -0.5), platform.groundElevation);
          view.position.set(
            Math.round(hull.x + (ground.x - hull.x) * p),
            Math.round(hull.y + 15 + (ground.y - hull.y - 15) * p),
          );
          view.zIndex = depthKey(platform.gx, platform.gy, Layer.Air, 120 + i);
        }
      }
    }

    for (const crash of this.world.skybridgeCrashes) {
      const set = this.setFor(crash.team);
      const stage = 3;
      const view = take(this.fallingPlatforms,
        set.platformAt(stage, Math.floor(this.clock * SKYBRIDGE_FPS), false));
      if (!view) break;
      const at = gridToScreen(crash.gx, crash.gy, crash.z);
      view.position.set(Math.round(at.x), Math.round(at.y));
      view.scale.set(crash.vx < 0 ? -0.92 : 0.92, 0.92);
      view.zIndex = depthKey(crash.gx, crash.gy, Layer.Air, 100);
    }
    for (const wreck of this.world.skybridgeWrecks) {
      const set = this.setFor(wreck.team);
      const view = take(this.platformWrecks,
        set.platformWreck[wreck.variant % set.platformWreck.length]);
      if (!view) break;
      const z = this.world.map.elevationAt(wreck.gx | 0, wreck.gy | 0);
      const at = gridToScreen(wreck.gx, wreck.gy, z);
      view.position.set(Math.round(at.x), Math.round(at.y));
      view.zIndex = depthKey(wreck.gx, wreck.gy, Layer.Shadow, 3);
    }
  }

  /** Repaint at most twenty missed impacts a frame on a late-joining replica. */
  private rebuildCraters(run: SkybridgeRun): void {
    if (!this.replica) return;
    let budget = CRATER_REBUILD_BUDGET;
    for (const plan of run.plans) {
      for (let i = 0; i < BOMBS_PER_SQUADRON && budget > 0; i++) {
        const bomb = bombAt(plan, i);
        if (bomb.impactAt > run.elapsed) continue;
        const key = `bomb:${run.id}:${plan.index}:${i}`;
        if (this.stamped.has(key)) continue;
        this.stamped.add(key);
        const gx = clamp(bomb.gx, 1, run.mapSize - 2);
        const gy = clamp(bomb.gy, 1, run.mapSize - 2);
        this.world.marks.craterField(gx, gy, run.id * 1000 + plan.index * 100 + i, 1);
        budget--;
      }
      if (budget <= 0) break;
    }
    if (budget <= 0) return;
    for (const secondary of run.secondaries ?? []) {
      if (secondary.at > run.elapsed || budget <= 0) continue;
      const key = `secondary:${run.id}:${secondary.sequence}`;
      if (this.stamped.has(key)) continue;
      this.stamped.add(key);
      this.world.marks.craterField(secondary.gx, secondary.gy, secondary.sequence, 2);
      this.world.marks.scorchField(secondary.gx, secondary.gy, secondary.sequence, 2);
      budget--;
    }
    for (const plan of run.plans) {
      for (let i = 0; i < plan.crashAt.length && budget > 0; i++) {
        if (plan.crashAt[i] > run.elapsed) continue;
        const sequence = run.id * 10_000 + plan.index * 100 + i;
        const key = `wreck:${run.id}:${plan.index}:${i}`;
        if (this.stamped.has(key)) continue;
        this.stamped.add(key);
        this.world.marks.craterField(plan.crashX[i], plan.crashY[i], sequence, 2);
        this.world.marks.scorchField(plan.crashX[i], plan.crashY[i], sequence, 2);
        budget--;
      }
    }
    for (const fire of run.fires) {
      if (fire.at > run.elapsed || budget <= 0) continue;
      const key = `fire:${run.id}:${fire.sequence}`;
      if (this.stamped.has(key)) continue;
      this.stamped.add(key);
      this.world.marks.scorchField(fire.gx, fire.gy, fire.sequence, 1);
      budget--;
    }
  }

  private facing(dx: number, dy: number): number {
    // Isometric screen X is (grid X - grid Y); the art's nose points right.
    return dx - dy >= 0 ? 1 : -1;
  }

  private readonly reducedMotion = typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  destroy(): void {
    for (const held of this.noseArt.values()) {
      held.sprite.removeFromParent();
      held.sprite.destroy();
      this.world.stencils.release(held.stencil);
    }
    this.noseArt.clear();
    this.ground.destroy({ children: true });
    this.sky.destroy({ children: true });
  }
}
