/**
 * Compact tactical map for the broadcast HUD.
 *
 * Terrain is baked once at one source pixel per map tile. All live marks share
 * one Graphics instance, keeping the per-frame path cheap even in large fights.
 */
import { Container, FederatedPointerEvent, Graphics, Sprite, Text, TextStyle } from 'pixi.js';
import { clamp } from '../core/MathUtils';
import { TEAMS, type TeamId } from '../core/Config';
import { biomeDef, type Biome } from '../map/BiomeTypes';
import { CoverKind, StrategicRouteKind, TerrainTransition } from '../map/StrategicTerrainTypes';
import { PixelCanvas } from '../render/PixelCanvas';
import { Colors } from '../render/Palette';
import type { World } from '../systems/World';

const FRAME_PAD = 5;
const HEADER_H = 17;
const EDGE_MARGIN = 16;

export type MinimapJumpHandler = (gx: number, gy: number) => void;

function utilityLabel(): TextStyle {
  return new TextStyle({
    fontFamily: 'monospace',
    fontSize: 9,
    fontWeight: 'bold',
    fill: Colors.hudText,
    letterSpacing: 1.5,
  });
}

/** The slice of an operation the tactical map draws. */
export interface MinimapOperation {
  readonly team: TeamId;
  readonly isStatic: boolean;
  readonly gx: number;
  readonly gy: number;
  readonly stageX: number;
  readonly stageY: number;
}

export class Minimap {
  readonly container = new Container();

  private readonly frame = new Graphics();
  private readonly terrain: Sprite;
  /** The only display object rebuilt per frame. */
  private readonly overlay = new Graphics();
  private jumpHandler: MinimapJumpHandler | null = null;
  /** Live operations per side, supplied by the officer corps. */
  private readonly operationSources: (() => readonly MinimapOperation[])[] = [];
  private enabled = true;

  readonly width: number;
  readonly height: number;

  constructor(private readonly world: World) {
    const size = world.map.size;
    this.width = size + FRAME_PAD * 2;
    this.height = size + HEADER_H + FRAME_PAD;

    this.drawFrame();
    this.container.addChild(this.frame);

    const title = new Text({ text: 'TACTICAL MAP', style: utilityLabel() });
    title.position.set(FRAME_PAD, 3);
    this.container.addChild(title);

    this.terrain = new Sprite(this.bakeTerrain());
    this.terrain.position.set(FRAME_PAD, HEADER_H);
    this.terrain.eventMode = 'static';
    this.terrain.cursor = 'crosshair';
    this.terrain.on('pointertap', this.handlePointerTap, this);
    this.container.addChild(this.terrain);

    this.overlay.position.copyFrom(this.terrain.position);
    this.overlay.eventMode = 'none';
    this.container.addChild(this.overlay);
  }

  /** Register a side's live operations so the map can draw their objectives. */
  addOperationSource(source: () => readonly MinimapOperation[]): void {
    this.operationSources.push(source);
  }

  setJumpHandler(handler: MinimapJumpHandler | null): void {
    this.jumpHandler = handler;
  }

  setVisible(visible: boolean): void {
    this.enabled = visible;
    this.container.visible = visible;
  }

  toggle(): boolean {
    this.setVisible(!this.enabled);
    return this.enabled;
  }

  get visible(): boolean {
    return this.enabled;
  }

  /** Bottom-right placement for every supported recording format. */
  resize(viewWidth: number, viewHeight: number): void {
    this.container.position.set(
      Math.round(viewWidth - this.width - EDGE_MARGIN),
      Math.round(viewHeight - this.height - EDGE_MARGIN),
    );
  }

  update(): void {
    if (!this.enabled) return;

    const mapSize = this.world.map.size;
    const marks = this.overlay;
    marks.clear();

    // Structures first, so mobile contacts remain legible on top of bases.
    for (const team of [0, 1] as TeamId[]) {
      const meta = TEAMS[team];
      for (const structure of this.world.structuresOf(team)) {
        if (!structure.alive) continue;
        marks
          .rect(
            Math.floor(structure.gx),
            Math.floor(structure.gy),
            Math.max(1, Math.ceil(structure.fw)),
            Math.max(1, Math.ceil(structure.fh)),
          )
          .fill({ color: meta.secondary, alpha: 0.96 });
      }
    }

    for (const team of [0, 1] as TeamId[]) {
      const meta = TEAMS[team];
      for (const unit of this.world.unitsOf(team)) {
        if (!unit.alive) continue;
        const x = clamp(Math.round(unit.gx), 0, mapSize - 1);
        const y = clamp(Math.round(unit.gy), 0, mapSize - 1);
        marks.rect(x, y, 1, 1).fill({ color: meta.accent, alpha: 1 });
      }
    }

    /*
     * Objectives, drawn under the combat contacts.
     *
     * The tactical map is where a viewer looks to understand the shape of the
     * war, and until now it showed only where things *are* — never where either
     * side is trying to go. A held position is a small square; an attack is a
     * line from where the force gathered to what it was sent at.
     */
    for (const holder of this.operationSources) {
      for (const op of holder()) {
        const meta = TEAMS[op.team];
        const ox = clamp(Math.round(op.gx), 0, mapSize - 1);
        const oy = clamp(Math.round(op.gy), 0, mapSize - 1);

        if (op.isStatic) {
          marks
            .rect(ox - 2, oy - 2, 5, 5)
            .stroke({ color: meta.accent, width: 1, alpha: 0.85 });
        } else {
          marks
            .moveTo(clamp(Math.round(op.stageX), 0, mapSize - 1),
              clamp(Math.round(op.stageY), 0, mapSize - 1))
            .lineTo(ox, oy)
            .stroke({ color: meta.accent, width: 1, alpha: 0.55 });
          marks.rect(ox - 1, oy - 1, 3, 3).stroke({ color: meta.accent, width: 1, alpha: 0.9 });
        }
      }
    }

    // Chokepoints are why half of those objectives exist.
    for (const point of this.world.chokepoints) {
      marks
        .rect(point.gx - 1, point.gy - 1, 3, 3)
        .stroke({ color: Colors.hudGold, width: 1, alpha: 0.7 });
    }

    // Ranked combat contacts pulse slowly enough to survive video compression.
    const pulse = 0.5 + 0.5 * Math.sin(this.world.elapsed * 4.2);
    const engagements = this.world.engagements.list.slice(0, 5);
    for (let i = engagements.length - 1; i >= 0; i--) {
      const engagement = engagements[i];
      const radius = clamp(Math.round(engagement.radius * 0.45 + pulse * 1.5), 3, 8);
      marks
        .circle(
          clamp(Math.round(engagement.gx), 0, mapSize - 1),
          clamp(Math.round(engagement.gy), 0, mapSize - 1),
          radius,
        )
        .stroke({
          color: TEAMS[engagement.attacker].accent,
          width: 1,
          alpha: 0.48 + pulse * 0.42,
        });
    }

    const visible = this.world.camera.visibleGridBounds(0);
    const x0 = clamp(Math.floor(visible.x0), 0, mapSize - 1);
    const y0 = clamp(Math.floor(visible.y0), 0, mapSize - 1);
    const x1 = clamp(Math.ceil(visible.x1), x0 + 1, mapSize);
    const y1 = clamp(Math.ceil(visible.y1), y0 + 1, mapSize);
    marks
      .rect(x0, y0, Math.max(1, x1 - x0), Math.max(1, y1 - y0))
      .stroke({ color: Colors.hudGold, width: 1, alpha: 0.9 });
  }

  private isCentralMassBoundary(x: number, y: number): boolean {
    const map = this.world.map;
    const neighbours = [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ] as const;
    for (const [dx, dy] of neighbours) {
      const nx = x + dx;
      const ny = y + dy;
      if (!map.inBounds(nx, ny) || map.centralMass[map.idx(nx, ny)] === 0) return true;
    }
    return false;
  }

  private bakeTerrain() {
    const map = this.world.map;
    const pixels = new PixelCanvas(map.size, map.size);

    for (let y = 0; y < map.size; y++) {
      for (let x = 0; x < map.size; x++) {
        const i = map.idx(x, y);
        const biomeRamp = biomeDef(map.biome[i] as Biome).ramp;
        let color = biomeRamp.steps[2];

        // The central landmass is a diagram first: dark interior, crisp rim.
        if (map.centralMass[i] !== 0) {
          color = this.isCentralMassBoundary(x, y) ? 0x46505b : 0x171b20;
        }

        // Fortified core entrances must remain visible even inside dark rock.
        if (map.cover[i] === CoverKind.HardIndestructible) color = 0x080a0c;
        if (map.transition[i] === TerrainTransition.Ramp) color = 0xd8b45f;

        // Authored routes take final priority so lanes read at a one-pixel scale.
        switch (map.strategicRoute[i] as StrategicRouteKind) {
          case StrategicRouteKind.Core:
            color = 0xc1a76b;
            break;
          case StrategicRouteKind.NorthFlank:
            color = 0x7f9681;
            break;
          case StrategicRouteKind.SouthFlank:
            color = 0x71858e;
            break;
          case StrategicRouteKind.SpawnPad:
            color = 0x4d686c;
            break;
          default:
            break;
        }
        pixels.px(x, y, color);
      }
    }

    return pixels.toTexture();
  }

  private drawFrame(): void {
    this.frame
      .rect(0, 0, this.width, this.height)
      .fill({ color: Colors.hudBg, alpha: 0.9 })
      .stroke({ color: Colors.hudLine, width: 1 });
    this.frame
      .rect(FRAME_PAD - 1, HEADER_H - 1, this.world.map.size + 2, this.world.map.size + 2)
      .stroke({ color: Colors.hudLine, width: 1 });
    this.frame.rect(this.width - 18, 7, 11, 1).fill({ color: Colors.hudGold, alpha: 0.7 });
  }

  private handlePointerTap(event: FederatedPointerEvent): void {
    if (!this.jumpHandler) return;
    event.stopPropagation();

    const local = event.getLocalPosition(this.terrain);
    const size = this.world.map.size;
    const gx = clamp((local.x / this.terrain.width) * size, 0, size - 0.001);
    const gy = clamp((local.y / this.terrain.height) * size, 0, size - 0.001);
    this.jumpHandler(gx, gy);
  }
}
