/** Pointer and held-key controls for the spectator camera. */
import type { Container } from 'pixi.js';
import { HALF_W } from '../core/Config';
import { screenToGrid } from '../iso/Iso';
import type { World } from '../systems/World';
import type { SimEntity } from '../entities/SimEntity';
import type { SpectatorDirector } from './SpectatorDirector';

interface SpectatorInputOptions {
  canvas: HTMLCanvasElement;
  worldRoot: Container;
  world: World;
  director: SpectatorDirector;
  isBlocked: () => boolean;
}

interface CanvasPoint { x: number; y: number }

const DRAG_THRESHOLD = 5;
const PAN_TILES_PER_SECOND = 20;

export class SpectatorInput {
  private readonly canvas: HTMLCanvasElement;
  private readonly worldRoot: Container;
  private readonly world: World;
  private readonly director: SpectatorDirector;
  private readonly isBlocked: () => boolean;
  private readonly held = new Set<string>();

  private pointerId = -1;
  private downX = 0;
  private downY = 0;
  private lastX = 0;
  private lastY = 0;
  private dragging = false;
  private suppressClickUntil = 0;

  constructor(options: SpectatorInputOptions) {
    this.canvas = options.canvas;
    this.worldRoot = options.worldRoot;
    this.world = options.world;
    this.director = options.director;
    this.isBlocked = options.isBlocked;

    this.canvas.addEventListener('pointerdown', this.onPointerDown);
    this.canvas.addEventListener('pointermove', this.onPointerMove);
    this.canvas.addEventListener('pointerup', this.onPointerUp);
    this.canvas.addEventListener('pointercancel', this.onPointerCancel);
    this.canvas.addEventListener('wheel', this.onWheel, { passive: false });
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onBlur);
  }

  /** Called once per rendered frame, including while simulation time is paused. */
  update(dt: number): void {
    if (this.isBlocked()) { this.held.clear(); return; }

    let screenX = 0;
    let screenY = 0;
    if (this.held.has('a') || this.held.has('arrowleft')) screenX--;
    if (this.held.has('d') || this.held.has('arrowright')) screenX++;
    if (this.held.has('w') || this.held.has('arrowup')) screenY--;
    if (this.held.has('s') || this.held.has('arrowdown')) screenY++;
    if (screenX === 0 && screenY === 0) return;

    const length = Math.hypot(screenX, screenY) || 1;
    const step = PAN_TILES_PER_SECOND * dt / Math.max(0.5, this.world.camera.zoom);
    screenX = screenX / length * step;
    screenY = screenY / length * step;

    // Screen-right is (+x,-y); screen-down is (+x,+y).
    this.director.manualPan(
      (screenX + screenY) * 0.5,
      (screenY - screenX) * 0.5,
      this.world,
    );
  }

  /** Prevent a Pixi HUD click (for example the minimap) selecting world art. */
  suppressNextClick(): void {
    this.suppressClickUntil = performance.now() + 150;
  }

  destroy(): void {
    this.canvas.removeEventListener('pointerdown', this.onPointerDown);
    this.canvas.removeEventListener('pointermove', this.onPointerMove);
    this.canvas.removeEventListener('pointerup', this.onPointerUp);
    this.canvas.removeEventListener('pointercancel', this.onPointerCancel);
    this.canvas.removeEventListener('wheel', this.onWheel);
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onBlur);
  }

  private readonly onPointerDown = (event: PointerEvent): void => {
    if (this.isBlocked() || event.button !== 0) return;
    const point = this.toCanvas(event);
    this.pointerId = event.pointerId;
    this.downX = this.lastX = point.x;
    this.downY = this.lastY = point.y;
    this.dragging = false;
    this.canvas.setPointerCapture?.(event.pointerId);
  };

  private readonly onPointerMove = (event: PointerEvent): void => {
    if (event.pointerId !== this.pointerId || this.isBlocked()) return;
    const point = this.toCanvas(event);
    if (!this.dragging && Math.hypot(point.x - this.downX, point.y - this.downY) >= DRAG_THRESHOLD) {
      this.dragging = true;
    }
    if (this.dragging) {
      const previousLocal = this.worldRoot.toLocal({ x: this.lastX, y: this.lastY });
      const currentLocal = this.worldRoot.toLocal(point);
      const previousGrid = screenToGrid(previousLocal.x, previousLocal.y);
      const currentGrid = screenToGrid(currentLocal.x, currentLocal.y);
      this.director.manualPan(
        previousGrid.gx - currentGrid.gx,
        previousGrid.gy - currentGrid.gy,
        this.world,
      );
      event.preventDefault();
    }
    this.lastX = point.x;
    this.lastY = point.y;
  };

  private readonly onPointerUp = (event: PointerEvent): void => {
    if (event.pointerId !== this.pointerId) return;
    const wasDragging = this.dragging;
    this.pointerId = -1;
    this.dragging = false;
    this.canvas.releasePointerCapture?.(event.pointerId);
    if (this.isBlocked() || wasDragging || performance.now() < this.suppressClickUntil) return;

    const entity = this.pick(this.toCanvas(event));
    if (entity) this.director.follow(entity.id);
  };

  private readonly onPointerCancel = (event: PointerEvent): void => {
    if (event.pointerId !== this.pointerId) return;
    this.pointerId = -1;
    this.dragging = false;
  };

  private readonly onWheel = (event: WheelEvent): void => {
    if (this.isBlocked()) return;
    const factor = Math.exp(-event.deltaY * 0.0015);
    this.director.manualZoom(factor, this.world);
    event.preventDefault();
  };

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (this.isBlocked()) return;
    const key = event.key.toLowerCase();
    if (key === 'w' || key === 'a' || key === 's' || key === 'd'
      || key.startsWith('arrow')) {
      this.held.add(key);
      if (key.startsWith('arrow')) event.preventDefault();
    }
  };

  private readonly onKeyUp = (event: KeyboardEvent): void => {
    this.held.delete(event.key.toLowerCase());
  };

  private readonly onBlur = (): void => { this.held.clear(); };

  private toCanvas(event: PointerEvent | WheelEvent): CanvasPoint {
    const rect = this.canvas.getBoundingClientRect();
    return {
      x: (event.clientX - rect.left) * (this.canvas.width / rect.width),
      y: (event.clientY - rect.top) * (this.canvas.height / rect.height),
    };
  }

  /**
   * Pick in rendered screen space, not at the entity's ground tile. This keeps
   * aircraft and the upper portions of tall structures selectable.
   */
  private pick(point: CanvasPoint): SimEntity | null {
    let best: SimEntity | null = null;
    let bestScore = Infinity;

    for (const entity of this.world.allEntities()) {
      if (!entity.alive || !entity.view.visible) continue;
      const bounds = entity.view.getBounds();
      const pad = 5;
      const inside = point.x >= bounds.minX - pad && point.x <= bounds.maxX + pad
        && point.y >= bounds.minY - pad && point.y <= bounds.maxY + pad;
      if (!inside) continue;
      const cx = (bounds.minX + bounds.maxX) * 0.5;
      const cy = (bounds.minY + bounds.maxY) * 0.5;
      const score = (point.x - cx) ** 2 + (point.y - cy) ** 2;
      if (score < bestScore) { bestScore = score; best = entity; }
    }
    if (best) return best;

    // Small sprites can have near-empty transparent bounds. Give their actual
    // elevated anchor a final, zoom-aware tolerance.
    const local = this.worldRoot.toLocal(point);
    const tolerance = HALF_W * 1.5;
    for (const entity of this.world.allEntities()) {
      if (!entity.alive || !entity.view.visible) continue;
      const score = (local.x - entity.view.x) ** 2 + (local.y - entity.view.y) ** 2;
      if (score <= tolerance * tolerance && score < bestScore) {
        bestScore = score;
        best = entity;
      }
    }
    return best;
  }
}
