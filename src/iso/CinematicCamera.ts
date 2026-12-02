/**
 * The camera transform.
 *
 * This used to be the director as well — it owned a heat grid, scanned it for
 * the hottest cell, and decided where to look. Those are now separate concerns:
 * `EngagementTracker` owns the heat and turns it into named engagements, and
 * `SpectatorDirector` decides which one to frame. What is left here is purely
 * mechanical — smooth toward a target, shake on impact, write the transform —
 * which is what lets the director be swapped for manual control, a team lock or
 * a follow-cam without any of them reimplementing easing.
 */
import type { Container } from 'pixi.js';
import {
  CameraCfg, ELEV_STEP, HALF_H, HALF_W, MAP_SIZE, TILE_H, TILE_W,
} from '../core/Config';
import { clamp, damp, dist2 } from '../core/MathUtils';
import { gridToScreen, mapScreenBounds, screenToGrid } from './Iso';
import type { RNG } from '../core/RNG';

export interface CameraSnapshot {
  focusX: number;
  focusY: number;
  focusElevation: number;
  zoom: number;
  targetX: number;
  targetY: number;
  targetElevation: number;
  targetZoom: number;
}

/** Below this the pixel art stops being readable, however much map would fit. */
const MIN_READABLE_ZOOM = 0.22;

export class CinematicCamera {
  /** Current camera focus in grid space. */
  focusX = MAP_SIZE / 2;
  focusY = MAP_SIZE / 2;
  /** Elevation of the thing being framed, in the same units as `gridToScreen`. */
  focusElevation = 0;
  zoom = 1;

  private targetX = MAP_SIZE / 2;
  private targetY = MAP_SIZE / 2;
  private targetElevation = 0;
  private targetZoom = 1;

  private shake = 0;
  private shakeX = 0;
  private shakeY = 0;

  private viewWidth = 1280;
  private viewHeight = 720;

  /**
   * The configured zoom floor is tuned for a 16:9 frame. In a tall frame the
   * width term dominates and a fixed floor pins every wide shot to exactly
   * minZoom, so the effective floor is derived from the viewport instead.
   */
  private minZoom: number = CameraCfg.minZoom;
  /** World size, once known, so the camera can refuse to frame off-map void. */
  private mapSize = 0;

  constructor(private readonly rng: RNG) {}

  resize(width: number, height: number): void {
    this.viewWidth = width;
    this.viewHeight = height;
    this.recomputeZoomFloor();
  }

  /**
   * Tell the camera how large the world is.
   *
   * A 9:16 viewport is very tall relative to isometric content: at the wide end
   * of the zoom range the frame is taller than the entire map, and a recording
   * ends up with bands of off-map black top and bottom. Knowing the map size
   * lets the zoom floor rise until terrain covers the frame.
   */
  setMapSize(mapSize: number): void {
    this.mapSize = mapSize;
    this.recomputeZoomFloor();
  }

  /**
   * How far out the camera may pull.
   *
   * Two independent limits, and the floor is whichever bites harder:
   *
   *  · the map must still cover the frame, or a wide shot records off-map void
   *  · sprites must stay legible, or a "whole battlefield" view is grey mush
   *
   * A fixed 0.55 floor conflated the two. On a 208-tile map the terrain covers
   * the frame at 0.16, so pinning at 0.55 made it impossible to pull back and
   * take in a large battlefield at all. The director never requests anything
   * wider than `maxSpanTiles` anyway, so this only widens what manual zoom can
   * reach.
   */
  private recomputeZoomFloor(): number {
    let floor = MIN_READABLE_ZOOM;

    if (this.mapSize > 0) {
      const coverW = this.viewWidth / (this.mapSize * TILE_W);
      const coverH = this.viewHeight / (this.mapSize * TILE_H);
      floor = Math.max(floor, coverW, coverH);
    } else {
      floor = Math.min(CameraCfg.minZoom, this.viewWidth / (this.maxSpanTiles * TILE_W));
    }

    this.minZoom = floor;
    return floor;
  }

  /**
   * Keep the framed area inside the map without snapping the focus.
   *
   * clampToMap moves focus straight onto the clamped target, which is correct
   * for a mouse drag and wrong for the director — it would discard the easing
   * that makes an automatic shot look composed rather than teleported.
   */
  containWithinMap(mapSize: number): void {
    const bounds = mapScreenBounds(mapSize);
    const halfW = this.viewWidth / (2 * this.targetZoom);
    const halfH = this.viewHeight / (2 * this.targetZoom);
    const target = gridToScreen(this.targetX, this.targetY, this.targetElevation);

    const minX = bounds.minX + halfW;
    const maxX = bounds.maxX - halfW;
    const minY = bounds.minY + halfH - HALF_H;
    const maxY = bounds.maxY - halfH - HALF_H;
    const sx = minX <= maxX ? clamp(target.x, minX, maxX) : (bounds.minX + bounds.maxX) * 0.5;
    const sy = minY <= maxY ? clamp(target.y, minY, maxY) : (bounds.minY + bounds.maxY) * 0.5 - HALF_H;

    // `screenToGrid` is the ground-plane inverse. Put the elevation shift back
    // before inverting or containment quietly turns a sky target into a nearby
    // patch of ground — exactly the capital-ship follow bug this field fixes.
    const grid = screenToGrid(sx, sy + this.targetElevation * ELEV_STEP);
    this.targetX = grid.gx;
    this.targetY = grid.gy;
  }

  // --- Framing ---------------------------------------------------------------

  /**
   * Widest span the director should try to frame in this format. Isometric
   * content is wide and short — a span of `s` tiles covers `s * TILE_W`
   * horizontally but only `s * TILE_H` vertically — so a 9:16 frame runs out of
   * width long before height and is better served by tighter shots.
   */
  get maxSpanTiles(): number {
    return this.viewHeight > this.viewWidth
      ? CameraCfg.maxSpanTilesTall
      : CameraCfg.maxSpanTiles;
  }

  /** Zoom that fits `spanTiles` of grid in frame, honouring both axes. */
  zoomForSpan(spanTiles: number): number {
    const span = Math.max(1, spanTiles);
    return this.clampZoom(Math.min(
      this.viewWidth / (span * TILE_W),
      this.viewHeight / (span * TILE_H),
    ));
  }

  clampZoom(value: number): number {
    return clamp(value, this.minZoom, CameraCfg.maxZoom);
  }

  // --- Aiming ----------------------------------------------------------------

  /** Ease toward a new subject. */
  setTarget(
    gx: number, gy: number, zoom = this.targetZoom, elevation = 0,
  ): void {
    this.targetX = gx;
    this.targetY = gy;
    this.targetElevation = elevation;
    this.targetZoom = this.clampZoom(zoom);
  }

  /** Jump the focus without easing, then continue toward the same subject. */
  cut(gx: number, gy: number, zoom = this.targetZoom, elevation = 0): void {
    this.setTarget(gx, gy, zoom, elevation);
    this.focusX = gx;
    this.focusY = gy;
    this.focusElevation = elevation;
  }

  /** Place the camera outright, target included. Used at match start. */
  snapTo(gx: number, gy: number, zoom = this.zoom, elevation = 0): void {
    this.focusX = this.targetX = gx;
    this.focusY = this.targetY = gy;
    this.focusElevation = this.targetElevation = elevation;
    this.zoom = this.targetZoom = this.clampZoom(zoom);
  }

  /** Nudge the focus directly, for manual panning. */
  pan(dx: number, dy: number): void {
    this.targetX += dx;
    this.targetY += dy;
    this.focusX += dx;
    this.focusY += dy;
  }

  /** Stop easing toward the previous directed shot. */
  freeze(): void {
    this.targetX = this.focusX;
    this.targetY = this.focusY;
    this.targetElevation = this.focusElevation;
    this.targetZoom = this.zoom;
  }

  /** Change zoom without changing the current aim point. */
  setZoom(zoom: number): void {
    this.targetZoom = this.clampZoom(zoom);
  }

  /**
   * Keep the framed viewport inside the projected map diamond.
   *
   * Clamping X/Y independently in grid space is subtly wrong for isometric
   * projection: a legal grid-space corner can still put a triangular wedge of
   * void on screen. Clamp the camera centre in projected pixels, then invert it
   * back to grid space for the regular transform path.
   */
  clampToMap(mapSize: number): void {
    const bounds = mapScreenBounds(mapSize);
    const halfW = this.viewWidth / (2 * this.targetZoom);
    const halfH = this.viewHeight / (2 * this.targetZoom);
    const target = gridToScreen(this.targetX, this.targetY, this.targetElevation);

    const minX = bounds.minX + halfW;
    const maxX = bounds.maxX - halfW;
    const minY = bounds.minY + halfH - HALF_H;
    const maxY = bounds.maxY - halfH - HALF_H;
    const sx = minX <= maxX ? clamp(target.x, minX, maxX) : (bounds.minX + bounds.maxX) * 0.5;
    const sy = minY <= maxY ? clamp(target.y, minY, maxY) : (bounds.minY + bounds.maxY) * 0.5 - HALF_H;
    const grid = screenToGrid(sx, sy + this.targetElevation * ELEV_STEP);
    this.targetX = grid.gx;
    this.targetY = grid.gy;

    // Manual movement should feel direct, while zoom retains its normal ease.
    this.focusX = this.targetX;
    this.focusY = this.targetY;
  }

  snapshot(): CameraSnapshot {
    return {
      focusX: this.focusX,
      focusY: this.focusY,
      focusElevation: this.focusElevation,
      zoom: this.zoom,
      targetX: this.targetX,
      targetY: this.targetY,
      targetElevation: this.targetElevation,
      targetZoom: this.targetZoom,
    };
  }

  restore(snapshot: CameraSnapshot): void {
    this.focusX = snapshot.focusX;
    this.focusY = snapshot.focusY;
    this.focusElevation = snapshot.focusElevation ?? 0;
    this.zoom = this.clampZoom(snapshot.zoom);
    this.targetX = snapshot.targetX;
    this.targetY = snapshot.targetY;
    this.targetElevation = snapshot.targetElevation ?? 0;
    this.targetZoom = this.clampZoom(snapshot.targetZoom);
  }

  /** Screen shake, scaled by distance so far-off explosions don't rattle the frame. */
  reportImpact(gx: number, gy: number, magnitude: number): void {
    const d2 = dist2(gx, gy, this.focusX, this.focusY);
    const falloff = 1 / (1 + d2 * 0.02);
    this.shake = Math.min(CameraCfg.maxShake, this.shake + magnitude * falloff);
  }

  // --- Per-frame -------------------------------------------------------------

  update(dt: number): void {
    this.focusX = damp(this.focusX, this.targetX, CameraCfg.panLerp, dt);
    this.focusY = damp(this.focusY, this.targetY, CameraCfg.panLerp, dt);
    this.focusElevation = damp(
      this.focusElevation, this.targetElevation, CameraCfg.panLerp, dt,
    );
    this.zoom = damp(this.zoom, this.targetZoom, CameraCfg.zoomLerp, dt);

    if (this.shake > 0.01) {
      this.shakeX = this.rng.range(-1, 1) * this.shake;
      this.shakeY = this.rng.range(-1, 1) * this.shake * 0.6;
      this.shake = damp(this.shake, 0, CameraCfg.shakeDecay, dt);
    } else {
      this.shakeX = 0;
      this.shakeY = 0;
      this.shake = 0;
    }
  }

  /** Write the current transform onto the world container. */
  applyTo(world: Container): void {
    const focus = gridToScreen(this.focusX, this.focusY, this.focusElevation);
    world.scale.set(this.zoom);
    world.position.set(
      Math.round(this.viewWidth * 0.5 - focus.x * this.zoom + this.shakeX),
      Math.round(this.viewHeight * 0.5 - (focus.y + HALF_H) * this.zoom + this.shakeY),
    );
  }

  /** Grid-space rectangle currently on screen, padded for culling. */
  visibleGridBounds(pad = 4): { x0: number; y0: number; x1: number; y1: number } {
    const halfTilesX = this.viewWidth / (2 * HALF_W * this.zoom);
    const halfTilesY = this.viewHeight / (2 * HALF_H * this.zoom);
    // Inverting an isometric viewport combines the two projected half-spans;
    // each contributes half its value in grid coordinates.
    const reach = (halfTilesX + halfTilesY) * 0.5 + pad;
    return {
      x0: this.focusX - reach,
      y0: this.focusY - reach,
      x1: this.focusX + reach,
      y1: this.focusY + reach,
    };
  }

  /** Where the camera is heading, for the director's own bookkeeping. */
  get target(): { gx: number; gy: number; elevation: number; zoom: number } {
    return {
      gx: this.targetX, gy: this.targetY,
      elevation: this.targetElevation, zoom: this.targetZoom,
    };
  }
}
