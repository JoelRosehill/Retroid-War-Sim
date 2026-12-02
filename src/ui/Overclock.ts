/**
 * The base wired for impossible throughput.
 *
 * OVERCLOCK already accelerates production in `ProductionSystem`; this class is
 * deliberately only its readable battlefield consequence. One Graphics object
 * draws the complete circuit bus, producer state, queue progress and completion
 * stamps. Short-lived steam and sparks go through ParticleSystem's existing pool.
 * No structure owns another display object and no texture is filtered or rebaked.
 *
 * Visual state is sourced from the same compact production views and sequenced
 * completion events on both the authoritative world and snapshot replicas. That
 * is what keeps an idle hospital idle, a busy factory busy, and an exit flourish
 * tied to a unit that really came out rather than to a guessed timer rollover.
 */
import { Container, Graphics } from 'pixi.js';
import { HALF_H, HALF_W, type TeamId } from '../core/Config';
import { clamp } from '../core/MathUtils';
import { tryDefOf } from '../data/registry';
import { EntityKind } from '../data/types';
import type { Structure } from '../entities/Structure';
import { gridToScreen, type ScreenPoint } from '../iso/Iso';
import {
  BUFF_RAMP_OUT, BuffKind,
} from '../systems/Buffs';
import type {
  ProducerView, ProductionCompleteEvent,
} from '../systems/ProductionSystem';
import type { World } from '../systems/World';

/** One source of truth for the five-colour industrial/electrical identity. */
export const OVERCLOCK_PALETTE = {
  gold: 0xf2c14e,
  core: 0xfff6dc,
  hazard: 0xffd95a,
  copper: 0xa86f20,
  soot: 0x16130a,
} as const;

const REDUCED_MOTION = typeof matchMedia === 'function'
  && matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Below this, only stable producer nodes remain legible. */
const ROUTE_ZOOM = 0.35;
/** Progress, edge chases and the one-second bolt need this much screen space. */
const DETAIL_ZOOM = 0.5;

/** Geometry budget across both sides. Active queues are admitted before idle ones. */
const MAX_DRAWN_PRODUCERS = 64;
/** Routes allocate only when a structure appears, but the cache is bounded too. */
const MAX_CACHED_ROUTES = 96;
/** Completion feedback is merged by age when an extreme fast-forward exceeds this. */
const EXIT_SLOTS = 16;
const EXIT_SECONDS = 1;

const ACTIVATION_PULSE = 0.86;
const EXTENSION_PULSE = 0.62;
const MAX_PULSE = 0.76;

const SIDES: readonly TeamId[] = [0, 1];
const ACTIVE_PASSES = [true, false] as const;
const NO_PRODUCERS: readonly ProducerView[] = [];

/** Unit circle samples shared by every pad, silo and hub. */
const RING = Array.from({ length: 8 }, (_, i) => {
  const a = (i / 8) * Math.PI * 2;
  return { x: Math.cos(a), y: Math.sin(a) };
});

interface TeamPulse {
  left: number;
  duration: number;
  power: number;
  /** 0 fresh, 1 extension, 2 cap/MAX. */
  kind: 0 | 1 | 2;
}

interface Route {
  readonly producerId: number;
  team: TeamId;
  hqId: number;
  /** Four screen-space vertices: HQ, first leg, second leg, producer. */
  readonly points: Float32Array;
  readonly lengths: Float32Array;
  total: number;
  producerX: number;
  producerY: number;
  hqX: number;
  hqY: number;
  lastSeen: number;
}

interface ExitStamp {
  active: boolean;
  elapsed: number;
  x: number;
  y: number;
  team: TeamId;
  producerId: number;
  /** The real body that completed, so only the brief bolt follows the unit. */
  entityId: number;
}

export class Overclock {
  readonly container = new Container();

  /** Every persistent mark is one Pixi Graphics batch. */
  private readonly shapes = new Graphics();
  private readonly routes = new Map<number, Route>();
  private readonly exits: ExitStamp[] = Array.from({ length: EXIT_SLOTS }, () => ({
    active: false, elapsed: EXIT_SECONDS, x: 0, y: 0, team: 0, producerId: 0, entityId: 0,
  }));
  private readonly pulse: [TeamPulse, TeamPulse] = [
    { left: 0, duration: ACTIVATION_PULSE, power: 1, kind: 0 },
    { left: 0, duration: ACTIVATION_PULSE, power: 1, kind: 0 },
  ];

  private readonly remaining: [number, number] = [0, 0];
  private readonly strength: [number, number] = [0, 0];
  private readonly wind: [number, number] = [1, 1];
  private readonly headquarters: [Structure | null, Structure | null] = [null, null];
  private readonly producerViews: [readonly ProducerView[], readonly ProducerView[]] = [[], []];

  /** Scratch points used for route construction and completion anchors. */
  private readonly p0: ScreenPoint = { x: 0, y: 0 };
  private readonly p1: ScreenPoint = { x: 0, y: 0 };
  private readonly p2: ScreenPoint = { x: 0, y: 0 };
  private readonly p3: ScreenPoint = { x: 0, y: 0 };

  private clock = 0;
  private pruneIn = 0;
  private lastBuffSeq = 0;
  private lastCompletionSeq = 0;

  constructor(private readonly world: World) {
    this.container.addChild(this.shapes);
    this.container.eventMode = 'none';
    this.container.visible = false;

    // Creating a render surface midway through a match must not replay its bounded
    // histories. A replica created before its first snapshot still starts at zero
    // and therefore receives genuinely new wire events normally.
    for (const event of world.buffs.announcements) {
      this.lastBuffSeq = Math.max(this.lastBuffSeq, event.seq);
    }
    for (const event of world.production.events) {
      this.lastCompletionSeq = Math.max(this.lastCompletionSeq, event.seq);
    }
  }

  /**
   * Redraw the complete OVERCLOCK layer once for this render frame.
   *
   * `detailZoom` is explicit because split-screen renders with its own cameras;
   * the operator camera is not a valid LOD signal for the TikTok picture.
   */
  update(dt: number, detailZoom = this.world.camera.zoom): void {
    this.clock += dt;
    this.shapes.clear();
    this.advancePulses(dt);
    this.advanceExits(dt);
    this.noteBuffEvents();
    this.noteProductionEvents(detailZoom);

    let anyBuff = false;
    for (const team of SIDES) {
      const remaining = this.world.buffs.remaining(team, BuffKind.Overclock);
      this.remaining[team] = remaining;
      this.strength[team] = this.world.buffs.strength(team, BuffKind.Overclock);
      // The final second physically retracts the bus from the remote producers
      // toward HQ. Reduced-motion keeps the fully energised static topology until
      // it switches off instead of moving a map-spanning line across the frame.
      this.wind[team] = REDUCED_MOTION || remaining >= BUFF_RAMP_OUT
        || (remaining <= 0 && this.pulse[team].left > 0)
        ? 1
        : clamp(remaining / BUFF_RAMP_OUT, 0, 1);
      anyBuff ||= remaining > 0 || this.pulse[team].left > 0;
    }

    const anyExit = this.hasLiveExit();
    this.container.visible = anyBuff || anyExit;
    if (!this.container.visible) return;

    this.pruneRouteCache(dt);

    if (anyBuff) {
      for (const team of SIDES) {
        this.headquarters[team] = this.findHeadquarters(team);
        this.producerViews[team] = this.remaining[team] > 0 || this.pulse[team].left > 0
          ? this.world.production.producers(team)
          : NO_PRODUCERS;
      }

      let drawn = 0;
      // Truthful priority: every active queue is dressed before an armed-but-idle
      // producer can consume the global geometry budget.
      for (const active of ACTIVE_PASSES) {
        for (const team of SIDES) {
          if (this.remaining[team] <= 0 && this.pulse[team].left <= 0) continue;
          const views = this.producerViews[team];
          for (let i = 0; i < views.length && drawn < MAX_DRAWN_PRODUCERS; i++) {
            const view = views[i];
            if (!view.operational || view.active !== active) continue;
            const producer = this.world.structureById(view.producerId);
            if (!producer?.alive) continue;
            this.drawProducer(producer, view, detailZoom);
            drawn++;
          }
        }
      }

      // Hubs are last in the batch so every bus visibly terminates in its source.
      for (const team of SIDES) {
        const hq = this.headquarters[team];
        if (hq && (this.remaining[team] > 0 || this.pulse[team].left > 0)) {
          this.drawHub(hq, team, detailZoom);
        }
      }
    }

    this.drawExitStamps(detailZoom);
  }

  private advancePulses(dt: number): void {
    for (const team of SIDES) {
      const pulse = this.pulse[team];
      if (pulse.left > 0) pulse.left = Math.max(0, pulse.left - dt);
    }
  }

  private advanceExits(dt: number): void {
    for (const exit of this.exits) {
      if (!exit.active) continue;
      exit.elapsed += dt;
      if (exit.elapsed >= EXIT_SECONDS) exit.active = false;
    }
  }

  /** Fresh, extension and MAX are three weights of the same outward power pulse. */
  private noteBuffEvents(): void {
    const events = this.world.buffs.announcements;
    for (let i = 0; i < events.length; i++) {
      const event = events[i];
      if (event.seq <= this.lastBuffSeq) continue;
      this.lastBuffSeq = Math.max(this.lastBuffSeq, event.seq);
      if (event.kind !== BuffKind.Overclock) continue;

      const pulse = this.pulse[event.team];
      if (event.maxed || event.maxHeld) {
        pulse.duration = pulse.left = MAX_PULSE;
        pulse.power = 1.28;
        pulse.kind = 2;
      } else if (event.extended) {
        pulse.duration = pulse.left = EXTENSION_PULSE;
        pulse.power = 0.9;
        pulse.kind = 1;
      } else {
        pulse.duration = pulse.left = ACTIVATION_PULSE;
        pulse.power = 1;
        pulse.kind = 0;
      }
    }
  }

  /** Completion stamps come only from real, sequenced, accelerated spawns. */
  private noteProductionEvents(detailZoom: number): void {
    const events = this.world.production.events;
    for (let i = 0; i < events.length; i++) {
      const event = events[i];
      if (event.seq <= this.lastCompletionSeq) continue;
      this.lastCompletionSeq = Math.max(this.lastCompletionSeq, event.seq);
      if (event.overclockRunId === null) continue;
      this.startExit(event, detailZoom);
    }
  }

  private startExit(event: ProductionCompleteEvent, detailZoom: number): void {
    const producer = this.world.structureById(event.producerId);
    if (!producer) return;

    const radius = Math.max(producer.fw, producer.fh) * 0.5 + 0.85;
    const unit = tryDefOf(event.unitId);
    // Aircraft leave toward the south-west pad edge; ground production leaves the
    // south-east bay. These match ProductionSystem's first-choice exit directions.
    const aircraft = unit?.kind === EntityKind.Aircraft;
    const gx = producer.centreX + (aircraft ? 0 : radius);
    const gy = producer.centreY + (aircraft ? radius : 0);
    const at = gridToScreen(gx, gy, producer.groundElevation, this.p0);

    const slot = this.acquireExitSlot();
    slot.active = true;
    slot.elapsed = 0;
    slot.x = at.x;
    slot.y = at.y;
    slot.team = event.team;
    slot.producerId = event.producerId;
    slot.entityId = event.entityId;

    if (!REDUCED_MOTION && detailZoom >= ROUTE_ZOOM) {
      this.world.effects.spawnOverclockExit(gx, gy, producer.groundElevation);
    }
  }

  private acquireExitSlot(): ExitStamp {
    let oldest = this.exits[0];
    for (const slot of this.exits) {
      if (!slot.active) return slot;
      if (slot.elapsed > oldest.elapsed) oldest = slot;
    }
    return oldest;
  }

  private hasLiveExit(): boolean {
    for (const exit of this.exits) if (exit.active) return true;
    return false;
  }

  private findHeadquarters(team: TeamId): Structure | null {
    for (const structure of this.world.structuresOf(team)) {
      if (!structure.alive) continue;
      if (structure.asBuilding()?.isHeadquarters) return structure;
    }
    return null;
  }

  private drawProducer(producer: Structure, view: ProducerView, zoom: number): void {
    const team = view.team;
    const strength = Math.max(this.strength[team], this.pulseStrength(team) * 0.72);
    const wind = this.wind[team];
    const route = this.routeFor(producer, this.headquarters[team]);
    if (route) {
      route.lastSeen = this.clock;
      // Map LOD keeps the topology. It drops the travelling packets and local
      // machinery, not the circuit itself, so zooming out still says "the base
      // is wired" rather than turning OVERCLOCK into a scatter of unrelated UI.
      this.drawBus(route, view.active, strength, wind, team, zoom);
    }

    this.drawFootprint(producer, view.active, strength, zoom);
    if (zoom >= ROUTE_ZOOM) this.drawProducerPulse(producer, team, view.active, zoom);
    if (zoom >= DETAIL_ZOOM) {
      if (view.active) this.drawProgress(producer, view, strength);
      this.drawMachine(producer, view, strength * (view.active ? 1 : 0.45));
    }
  }

  private routeFor(producer: Structure, hq: Structure | null): Route | null {
    let route = this.routes.get(producer.id);
    if (!route) {
      if (this.routes.size >= MAX_CACHED_ROUTES) return null;
      route = {
        producerId: producer.id,
        team: producer.team,
        hqId: -1,
        points: new Float32Array(8),
        lengths: new Float32Array(3),
        total: 0,
        producerX: Number.NaN,
        producerY: Number.NaN,
        hqX: Number.NaN,
        hqY: Number.NaN,
        lastSeen: this.clock,
      };
      this.routes.set(producer.id, route);
    }

    const hqId = hq?.id ?? 0;
    const hqX = hq?.centreX ?? producer.centreX;
    const hqY = hq?.centreY ?? producer.centreY;
    if (route.hqId === hqId
      && route.producerX === producer.centreX && route.producerY === producer.centreY
      && route.hqX === hqX && route.hqY === hqY) return route;

    route.team = producer.team;
    route.hqId = hqId;
    route.producerX = producer.centreX;
    route.producerY = producer.centreY;
    route.hqX = hqX;
    route.hqY = hqY;

    const startElevation = hq?.groundElevation ?? producer.groundElevation;
    gridToScreen(hqX, hqY, startElevation, this.p0);
    gridToScreen(producer.centreX, producer.centreY, producer.groundElevation, this.p3);

    // Alternating the first leg stops a row of factories producing coincident
    // traces. Both versions follow the two isometric grid axes and meet at hard,
    // circuit-board elbows rather than bowing across the terrain.
    const split = 0.44;
    if ((producer.id & 1) === 0) {
      const x = hqX + (producer.centreX - hqX) * split;
      gridToScreen(x, hqY, startElevation, this.p1);
      gridToScreen(x, producer.centreY, producer.groundElevation, this.p2);
    } else {
      const y = hqY + (producer.centreY - hqY) * split;
      gridToScreen(hqX, y, startElevation, this.p1);
      gridToScreen(producer.centreX, y, producer.groundElevation, this.p2);
    }

    const points = route.points;
    points[0] = this.p0.x; points[1] = this.p0.y;
    points[2] = this.p1.x; points[3] = this.p1.y;
    points[4] = this.p2.x; points[5] = this.p2.y;
    points[6] = this.p3.x; points[7] = this.p3.y;

    route.total = 0;
    for (let i = 0; i < 3; i++) {
      const dx = points[(i + 1) * 2] - points[i * 2];
      const dy = points[(i + 1) * 2 + 1] - points[i * 2 + 1];
      const length = Math.hypot(dx, dy);
      route.lengths[i] = length;
      route.total += length;
    }
    return route;
  }

  private drawBus(
    route: Route, active: boolean, intensity: number, wind: number, team: TeamId,
    zoom: number,
  ): void {
    if (route.total < 1 || wind <= 0) return;
    const extent = route.total * wind;
    const baseAlpha = intensity * (active ? 0.58 : 0.34);

    // At map scale these two hard traces are the base circuit. More geometry
    // would flicker below a pixel and cost draw instructions without adding a
    // readable state; active/idle remains visible in the inner trace and bolt.
    if (zoom < ROUTE_ZOOM) {
      this.strokeRoute(route, 0, extent, OVERCLOCK_PALETTE.soot, 5, baseAlpha * 0.82);
      this.strokeRoute(
        route, 0, extent,
        active ? OVERCLOCK_PALETTE.gold : OVERCLOCK_PALETTE.copper,
        active ? 2 : 1.5, active ? intensity * 0.68 : intensity * 0.4,
      );
      return;
    }

    this.strokeRoute(route, 0, extent, OVERCLOCK_PALETTE.soot, 5, baseAlpha * 0.82);
    this.strokeRoute(route, 0, extent, OVERCLOCK_PALETTE.copper, 2.5, baseAlpha);
    this.strokeRoute(
      route, 0, extent, active ? OVERCLOCK_PALETTE.gold : OVERCLOCK_PALETTE.hazard,
      1, active ? intensity * 0.72 : intensity * 0.32,
    );

    if (REDUCED_MOTION) {
      if (active) {
        this.strokeRoute(route, 0, extent, OVERCLOCK_PALETTE.core, 1, intensity * 0.34);
      }
      return;
    }

    // Armed-idle carries a slow gold packet; an active queue carries a faster,
    // wider white core. The distinction survives without reading the progress bar.
    const speed = active ? 78 : 24;
    const packet = active ? 32 : 15;
    const phase = (this.clock * speed / Math.max(1, route.total)
      + (route.producerId % 17) / 17) % 1;
    const head = phase * extent;
    const from = Math.max(0, head - packet);
    this.strokeRoute(
      route, from, head,
      active ? OVERCLOCK_PALETTE.core : OVERCLOCK_PALETTE.gold,
      active ? 2.25 : 1.5,
      intensity * (active ? 0.94 : 0.62),
    );
    if (head < packet) {
      this.strokeRoute(
        route, Math.max(0, extent - (packet - head)), extent,
        active ? OVERCLOCK_PALETTE.core : OVERCLOCK_PALETTE.gold,
        active ? 2.25 : 1.5,
        intensity * (active ? 0.94 : 0.62),
      );
    }

    const pulse = this.pulse[team];
    if (pulse.left <= 0) return;
    const progress = 1 - pulse.left / pulse.duration;
    const pulseHead = extent * clamp(progress, 0, 1);
    const pulseLength = pulse.kind === 2 ? 94 : pulse.kind === 1 ? 62 : 76;
    this.strokeRoute(
      route, Math.max(0, pulseHead - pulseLength), pulseHead,
      pulse.kind === 2 ? OVERCLOCK_PALETTE.core : OVERCLOCK_PALETTE.hazard,
      pulse.kind === 2 ? 4 : 3,
      clamp(pulse.power * (0.7 + Math.sin(progress * Math.PI) * 0.3), 0, 1),
    );
  }

  /** Stroke a distance range of the cached four-point route without allocating. */
  private strokeRoute(
    route: Route, from: number, to: number, colour: number, width: number, alpha: number,
  ): void {
    const start = clamp(from, 0, route.total);
    const end = clamp(to, 0, route.total);
    if (end - start < 0.25 || alpha <= 0.005) return;

    const points = route.points;
    let travelled = 0;
    let begun = false;
    for (let i = 0; i < 3; i++) {
      const length = route.lengths[i];
      if (length <= 0.001) continue;
      const segStart = travelled;
      const segEnd = travelled + length;
      travelled = segEnd;
      if (end <= segStart || start >= segEnd) continue;

      const localA = clamp((start - segStart) / length, 0, 1);
      const localB = clamp((end - segStart) / length, 0, 1);
      const ax = points[i * 2];
      const ay = points[i * 2 + 1];
      const bx = points[(i + 1) * 2];
      const by = points[(i + 1) * 2 + 1];
      const x0 = ax + (bx - ax) * localA;
      const y0 = ay + (by - ay) * localA;
      const x1 = ax + (bx - ax) * localB;
      const y1 = ay + (by - ay) * localB;

      if (!begun) {
        this.shapes.moveTo(x0, y0);
        begun = true;
      } else {
        this.shapes.lineTo(x0, y0);
      }
      this.shapes.lineTo(x1, y1);
    }
    if (begun) this.shapes.stroke({ color: colour, width, alpha: clamp(alpha, 0, 1) });
  }

  private drawFootprint(
    producer: Structure, active: boolean, alpha: number, zoom: number,
  ): void {
    if (alpha <= 0.005) return;
    const at = gridToScreen(producer.gx, producer.gy, producer.groundElevation, this.p0);
    const nx = at.x;
    const ny = at.y;
    const ex = nx + producer.fw * HALF_W;
    const ey = ny + producer.fw * HALF_H;
    const sx = nx + (producer.fw - producer.fh) * HALF_W;
    const sy = ny + (producer.fw + producer.fh) * HALF_H;
    const wx = nx - producer.fh * HALF_W;
    const wy = ny + producer.fh * HALF_H;

    if (zoom < ROUTE_ZOOM) {
      const cx = (nx + sx) * 0.5;
      const cy = (ny + sy) * 0.5;
      const pulse = this.pulse[producer.team];
      const eventBeat = pulse.left > 0
        ? Math.sin((1 - pulse.left / pulse.duration) * Math.PI)
        : 0;
      const idleBeat = REDUCED_MOTION ? 0.45
        : 0.5 + Math.sin(this.clock * (active ? 7 : 2.4) + producer.id * 0.41) * 0.5;
      const beat = Math.max(idleBeat * 0.55, eventBeat);
      const atMax = pulse.left > 0 && pulse.kind === 2;
      this.drawBoltShape(
        cx, cy, REDUCED_MOTION ? 0.36 : 0.32 + beat * 0.08,
        atMax ? OVERCLOCK_PALETTE.core
          : active ? OVERCLOCK_PALETTE.gold : OVERCLOCK_PALETTE.copper,
        alpha * (active ? 0.66 + beat * 0.28 : 0.46 + beat * 0.2),
      );
      return;
    }

    this.shapes.moveTo(nx, ny).lineTo(ex, ey).lineTo(sx, sy).lineTo(wx, wy).closePath()
      .stroke({ color: OVERCLOCK_PALETTE.soot, width: 4, alpha: alpha * 0.72 });
    this.shapes.moveTo(nx, ny).lineTo(ex, ey).lineTo(sx, sy).lineTo(wx, wy).closePath()
      .stroke({
        color: active ? OVERCLOCK_PALETTE.hazard : OVERCLOCK_PALETTE.copper,
        width: active ? 2 : 1.5,
        alpha: alpha * (active ? 0.92 : 0.56),
      });

    // One chased edge is enough to make the whole perimeter feel powered. Static
    // reduced-motion uses a fixed north-east edge instead.
    const edge = REDUCED_MOTION ? 0 : Math.floor(
      (this.clock * (active ? 7 : 2.4) + producer.id * 0.31) % 4,
    );
    const c = active ? OVERCLOCK_PALETTE.core : OVERCLOCK_PALETTE.gold;
    if (edge === 0) this.edge(nx, ny, ex, ey, c, alpha);
    else if (edge === 1) this.edge(ex, ey, sx, sy, c, alpha);
    else if (edge === 2) this.edge(sx, sy, wx, wy, c, alpha);
    else this.edge(wx, wy, nx, ny, c, alpha);

    // Tiny hard nodes keep armed-idle distinguishable even at map-scale LOD.
    this.shapes.rect(nx - 1, ny - 1, 3, 3).fill({ color: OVERCLOCK_PALETTE.gold, alpha: alpha * 0.8 });
    this.shapes.rect(sx - 1, sy - 1, 3, 3).fill({ color: OVERCLOCK_PALETTE.copper, alpha: alpha * 0.72 });
  }

  /**
   * One synchronized machinery acknowledgement at every powered producer.
   *
   * The bus already carries an activation/extension/MAX pulse from HQ. Reusing
   * that exact clock here makes the destination answer it: a hard electrical
   * contact followed by a tiny steam dump. It remains part of the sole Graphics
   * batch, and exists for less than a second only when a real contribution lands.
   */
  private drawProducerPulse(
    producer: Structure, team: TeamId, active: boolean, zoom: number,
  ): void {
    const pulse = this.pulse[team];
    if (pulse.left <= 0) return;

    const t = clamp(1 - pulse.left / pulse.duration, 0, 1);
    const at = gridToScreen(producer.centreX, producer.centreY, producer.groundElevation, this.p0);
    // South apron rather than the building centre: this layer sits under entity
    // sprites, so the beat must break clear of the silhouette to remain visible.
    const cx = at.x;
    const cy = at.y + (producer.fw + producer.fh) * HALF_H * 0.5 + 3;
    const maxBeat = pulse.kind === 2;
    const colour = maxBeat ? OVERCLOCK_PALETTE.core : OVERCLOCK_PALETTE.hazard;

    if (REDUCED_MOTION) {
      const alpha = clamp(pulse.power * 0.72, 0, 1);
      this.shapes.moveTo(cx - 5, cy).lineTo(cx + 5, cy)
        .moveTo(cx, cy - 3).lineTo(cx, cy + 3)
        .stroke({ color: colour, width: maxBeat ? 2.5 : 1.75, alpha });
      if (active && zoom >= DETAIL_ZOOM) {
        this.shapes.ellipse(cx - 5, cy - 5, 3, 1.5)
          .stroke({ color: OVERCLOCK_PALETTE.gold, width: 1, alpha: alpha * 0.55 });
        this.shapes.ellipse(cx + 5, cy - 5, 3, 1.5)
          .stroke({ color: OVERCLOCK_PALETTE.core, width: 1, alpha: alpha * 0.48 });
      }
      return;
    }

    // Contact first: four hard spokes travel only during the opening third.
    const sparkT = clamp(t / 0.36, 0, 1);
    if (sparkT < 1) {
      const inner = 2 + sparkT * 2;
      const outer = 6 + sparkT * (maxBeat ? 12 : 8);
      const alpha = clamp((1 - sparkT) * pulse.power, 0, 1);
      this.shapes.moveTo(cx - inner, cy).lineTo(cx - outer, cy)
        .moveTo(cx + inner, cy).lineTo(cx + outer, cy)
        .moveTo(cx, cy - inner * 0.6).lineTo(cx, cy - outer * 0.6)
        .moveTo(cx, cy + inner * 0.6).lineTo(cx, cy + outer * 0.6)
        .stroke({ color: colour, width: maxBeat ? 2.5 : 1.75, alpha });
      this.shapes.rect(cx - 2, cy - 1, 4, 3)
        .fill({ color: OVERCLOCK_PALETTE.core, alpha: alpha * 0.9 });
    }

    // Detail LOD gets the answering pressure release. Two outlined puffs are
    // enough to say steam without adding sprites, particles or per-producer state.
    if (active && zoom >= DETAIL_ZOOM && t >= 0.12) {
      const steamT = clamp((t - 0.12) / 0.88, 0, 1);
      const rise = steamT * 12;
      const alpha = clamp((1 - steamT) * pulse.power * 0.62, 0, 1);
      const radius = 2.5 + steamT * 2.5;
      this.shapes.ellipse(cx - 6, cy - 3 - rise, radius, radius * 0.48)
        .stroke({ color: OVERCLOCK_PALETTE.gold, width: 1.25, alpha });
      this.shapes.ellipse(cx + 6, cy - 5 - rise * 0.82, radius * 0.88, radius * 0.42)
        .stroke({ color: OVERCLOCK_PALETTE.core, width: 1, alpha: alpha * 0.84 });
    }
  }

  private edge(
    x0: number, y0: number, x1: number, y1: number, colour: number, alpha: number,
  ): void {
    this.shapes.moveTo(x0, y0).lineTo(x1, y1)
      .stroke({ color: colour, width: 2.5, alpha: clamp(alpha, 0, 1) });
  }

  private drawProgress(producer: Structure, view: ProducerView, alpha: number): void {
    const at = gridToScreen(producer.centreX, producer.centreY, producer.groundElevation, this.p0);
    const y = at.y + (producer.fw + producer.fh) * HALF_H * 0.5 + 9;
    const width = Math.min(64, 20 + (producer.fw + producer.fh) * 6);
    const x = at.x - width * 0.5;
    const progress = clamp(view.progress, 0, 1);
    const fill = Math.max(0, (width - 4) * progress);

    this.shapes.rect(x - 1, y - 1, width + 2, 6)
      .fill({ color: OVERCLOCK_PALETTE.soot, alpha: alpha * 0.9 });
    this.shapes.rect(x, y, width, 4)
      .fill({ color: OVERCLOCK_PALETTE.copper, alpha: alpha * 0.78 });
    if (fill > 0) {
      this.shapes.rect(x + 2, y + 1, fill, 2)
        .fill({ color: OVERCLOCK_PALETTE.hazard, alpha: alpha });
      this.shapes.rect(x + 1 + fill, y, 2, 4)
        .fill({ color: OVERCLOCK_PALETTE.core, alpha: alpha });
    }

    // Queue depth is a row of hard pips rather than text, readable in peripheral
    // vision and bounded by ProductionSystem's five-slot queue.
    const depth = Math.min(5, Math.max(0, view.queueDepth));
    for (let i = 0; i < 5; i++) {
      this.shapes.rect(x + i * 5, y + 6, 3, 2).fill({
        color: i < depth ? OVERCLOCK_PALETTE.gold : OVERCLOCK_PALETTE.soot,
        alpha: i < depth ? alpha * 0.86 : alpha * 0.42,
      });
    }
  }

  /** Building-specific motion vocabulary, all in the same Graphics batch. */
  private drawMachine(producer: Structure, view: ProducerView, alpha: number): void {
    if (alpha <= 0.005) return;
    const at = gridToScreen(producer.centreX, producer.centreY, producer.groundElevation, this.p0);
    const cx = at.x;
    const cy = at.y + 4;
    const moving = view.active && !REDUCED_MOTION;
    const phase = moving ? (this.clock * 5 + producer.id * 0.43) % 1 : 0.25;

    switch (producer.def.id) {
      case 'commandCenter':
        // The command centre is the bus source; its larger hub is drawn separately.
        break;
      case 'barracks': {
        const x = cx - 15;
        for (let i = 0; i < 4; i++) {
          const hot = Math.floor(phase * 4) === i;
          this.shapes.rect(x + i * 9, cy + 14, 6, 3).fill({
            color: hot ? OVERCLOCK_PALETTE.core : OVERCLOCK_PALETTE.copper,
            alpha: alpha * (hot ? 1 : 0.72),
          });
        }
        break;
      }
      case 'supplyDepot': {
        const lift = moving ? Math.round(Math.sin(phase * Math.PI * 2) * 2) : 0;
        this.shapes.moveTo(cx + 10, cy + 10).lineTo(cx + 10, cy - 8)
          .lineTo(cx + 24, cy - 2).lineTo(cx + 24, cy + 7 + lift)
          .stroke({ color: OVERCLOCK_PALETTE.copper, width: 2, alpha });
        this.shapes.rect(cx + 22, cy + 7 + lift, 5, 3)
          .fill({ color: OVERCLOCK_PALETTE.hazard, alpha });
        break;
      }
      case 'hospital': {
        const y = cy + 15;
        this.shapes.moveTo(cx - 20, y).lineTo(cx - 9, y).lineTo(cx - 5, y - 5)
          .lineTo(cx, y + 4).lineTo(cx + 5, y - 3).lineTo(cx + 9, y)
          .lineTo(cx + 20, y)
          .stroke({ color: OVERCLOCK_PALETTE.core, width: 1.5, alpha: alpha * 0.92 });
        break;
      }
      case 'vehicleFactory': {
        const y = cy + 24;
        for (let i = 0; i < 3; i++) {
          const x = cx - 15 + i * 15;
          const hot = Math.floor(phase * 3) === i;
          this.shapes.moveTo(x - 4, y - 4).lineTo(x, y).lineTo(x + 4, y - 4)
            .stroke({
              color: hot ? OVERCLOCK_PALETTE.core : OVERCLOCK_PALETTE.hazard,
              width: hot ? 2.5 : 1.5,
              alpha: alpha * (hot ? 1 : 0.68),
            });
        }
        break;
      }
      case 'helipad':
      case 'airfield': {
        const rx = 18 + producer.fw * 4;
        const ry = 8 + producer.fh * 2;
        const hot = (Math.floor(phase * RING.length) % RING.length) & ~1;
        for (let i = 0; i < RING.length; i++) {
          const p = RING[i];
          this.shapes.circle(cx + p.x * rx, cy + p.y * ry, i === hot ? 2.2 : 1.4)
            .fill({
              color: i === hot ? OVERCLOCK_PALETTE.core : OVERCLOCK_PALETTE.hazard,
              alpha: alpha * (i === hot ? 1 : 0.55),
            });
        }
        break;
      }
      case 'techLab': {
        const sweep = phase * Math.PI * 2;
        this.shapes.arc(cx, cy, 15, sweep, sweep + Math.PI * 0.8)
          .stroke({ color: OVERCLOCK_PALETTE.gold, width: 2, alpha });
        this.shapes.arc(cx, cy, 21, -sweep, -sweep + Math.PI * 0.65)
          .stroke({ color: OVERCLOCK_PALETTE.core, width: 1.5, alpha: alpha * 0.8 });
        break;
      }
      case 'silo': {
        const hot = Math.floor(phase * RING.length) % RING.length;
        this.shapes.ellipse(cx, cy, 18, 9)
          .stroke({ color: OVERCLOCK_PALETTE.copper, width: 2, alpha: alpha * 0.72 });
        for (let i = 0; i < RING.length; i += 2) {
          const p = RING[i];
          this.shapes.circle(cx + p.x * 18, cy + p.y * 9, i === hot ? 2 : 1.3)
            .fill({
              color: i === hot ? OVERCLOCK_PALETTE.core : OVERCLOCK_PALETTE.hazard,
              alpha,
            });
        }
        break;
      }
      default: {
        // A hard little piston for any future producer definition. Eligibility is
        // data-driven, so new producers remain visibly active without a code change.
        const travel = moving ? Math.round(phase * 7) : 3;
        this.shapes.rect(cx - 12 + travel, cy + 12, 8, 3)
          .fill({ color: OVERCLOCK_PALETTE.gold, alpha });
        this.shapes.rect(cx - 15, cy + 11, 3, 5)
          .fill({ color: OVERCLOCK_PALETTE.copper, alpha: alpha * 0.8 });
        break;
      }
    }
  }

  private drawHub(hq: Structure, team: TeamId, zoom: number): void {
    const at = gridToScreen(hq.centreX, hq.centreY, hq.groundElevation, this.p0);
    const pulse = this.pulse[team];
    const pulseProgress = pulse.left > 0 ? 1 - pulse.left / pulse.duration : 1;
    const live = Math.max(this.strength[team], this.pulseStrength(team));
    const cx = at.x;
    const cy = at.y;
    const radius = 22 + Math.max(hq.fw, hq.fh) * 5;

    this.shapes.ellipse(cx, cy, radius, radius * 0.5)
      .fill({ color: OVERCLOCK_PALETTE.soot, alpha: live * 0.22 })
      .stroke({ color: OVERCLOCK_PALETTE.copper, width: 3, alpha: live * 0.68 });
    this.shapes.ellipse(cx, cy, radius - 5, (radius - 5) * 0.5)
      .stroke({ color: OVERCLOCK_PALETTE.gold, width: 2, alpha: live * 0.86 });

    // Pixel-hard core diamond. It stays static under reduced motion while still
    // growing brighter for an extension/MAX acknowledgement.
    const core = 4 + (pulse.kind === 2 && pulse.left > 0 ? 2 : 0);
    this.shapes.moveTo(cx, cy - core).lineTo(cx + core * 1.6, cy)
      .lineTo(cx, cy + core).lineTo(cx - core * 1.6, cy).closePath()
      .fill({ color: OVERCLOCK_PALETTE.core, alpha: clamp(live, 0, 1) });

    if (!REDUCED_MOTION && pulse.left > 0 && zoom >= ROUTE_ZOOM) {
      const eased = 1 - Math.pow(1 - clamp(pulseProgress, 0, 1), 2);
      const r = radius + eased * (pulse.kind === 2 ? 62 : 42);
      this.shapes.ellipse(cx, cy, r, r * 0.5).stroke({
        color: pulse.kind === 2 ? OVERCLOCK_PALETTE.core : OVERCLOCK_PALETTE.hazard,
        width: pulse.kind === 2 ? 4 : 3,
        alpha: clamp((1 - eased) * pulse.power, 0, 1),
      });
    }
  }

  private pulseStrength(team: TeamId): number {
    const pulse = this.pulse[team];
    if (pulse.left <= 0) return 0;
    const progress = 1 - pulse.left / pulse.duration;
    return clamp(pulse.power * (0.7 + Math.sin(progress * Math.PI) * 0.3), 0, 1.28);
  }

  private drawExitStamps(zoom: number): void {
    for (const exit of this.exits) {
      if (!exit.active) continue;
      const t = clamp(exit.elapsed / EXIT_SECONDS, 0, 1);
      const fade = t < 0.68 ? 1 : (1 - t) / 0.32;
      const alpha = clamp(fade, 0, 1);

      if (REDUCED_MOTION) {
        this.shapes.ellipse(exit.x, exit.y, 20, 10)
          .stroke({ color: OVERCLOCK_PALETTE.gold, width: 2, alpha: alpha * 0.75 });
      } else {
        const wave = 1 - Math.pow(1 - t, 3);
        const radius = 7 + wave * 43;
        this.shapes.ellipse(exit.x, exit.y, radius, radius * 0.48)
          .stroke({ color: OVERCLOCK_PALETTE.copper, width: 4, alpha: alpha * (1 - t) * 0.54 });
        this.shapes.ellipse(exit.x, exit.y, radius * 0.82, radius * 0.39)
          .stroke({ color: OVERCLOCK_PALETTE.hazard, width: 2, alpha: alpha * (1 - t) * 0.9 });
        if (t < 0.12) {
          this.shapes.ellipse(exit.x, exit.y - 4, 10 + t * 55, 5 + t * 24)
            .fill({ color: OVERCLOCK_PALETTE.core, alpha: 1 - t / 0.12 });
        }
      }

      if (zoom >= DETAIL_ZOOM) {
        const unit = this.world.entityById(exit.entityId);
        if (unit?.alive && !unit.isStructure) {
          const at = gridToScreen(
            unit.gx, unit.gy, unit.groundElevation + unit.z, this.p0,
          );
          this.drawBolt(at.x, at.y - 23, alpha, t);
        }
      }
    }
  }

  private drawBolt(x: number, y: number, alpha: number, t: number): void {
    const pop = REDUCED_MOTION ? 1 : clamp(t / 0.12, 0, 1);
    const scale = 0.72 + pop * 0.28;
    this.drawBoltShape(
      x - 1, y + 2, scale, OVERCLOCK_PALETTE.soot, alpha * 0.85,
    );
    this.drawBoltShape(
      x, y, scale,
      t < 0.2 ? OVERCLOCK_PALETTE.core : OVERCLOCK_PALETTE.gold,
      alpha,
    );
  }

  private drawBoltShape(
    x: number, y: number, scale: number, colour: number, alpha: number,
  ): void {
    this.shapes.moveTo(x + 3 * scale, y - 11 * scale)
      .lineTo(x - 7 * scale, y + 1 * scale)
      .lineTo(x - 1 * scale, y + 1 * scale)
      .lineTo(x - 4 * scale, y + 12 * scale)
      .lineTo(x + 8 * scale, y - 3 * scale)
      .lineTo(x + 2 * scale, y - 3 * scale)
      .closePath().fill({ color: colour, alpha });
  }

  private pruneRouteCache(dt: number): void {
    this.pruneIn -= dt;
    if (this.pruneIn > 0) return;
    this.pruneIn = 1;

    for (const [id, route] of this.routes) {
      const structure = this.world.structureById(id);
      if (!structure?.alive || this.clock - route.lastSeen > 15) this.routes.delete(id);
    }
  }
}
