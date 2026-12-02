/**
 * The 7,000-coin Colossus, authored as its own pixel-art family.
 *
 * Nothing in here scales or recolours the ordinary mech walker. The broad
 * shoulder crown, split reactor, long arms and digitigrade legs must survive a
 * pure-black silhouette test; panel detail comes only after those masses read.
 */
import { PixelCanvas } from '../PixelCanvas';
import { Colors, Ramps, type Ramp } from '../Palette';
import { mixColor } from '../../core/MathUtils';

interface Vec2 { x: number; y: number }

export const COLOSSUS_CANVAS = { w: 104, h: 104 } as const;
export const COLOSSUS_PIVOT = { x: 52, y: 96 } as const;
export const COLOSSUS_CROWN_CANVAS = { w: 72, h: 58 } as const;
export const COLOSSUS_CROWN_PIVOT = { x: 36, y: 44 } as const;
export const COLOSSUS_MONUMENT_CANVAS = { w: 120, h: 128 } as const;
export const COLOSSUS_MONUMENT_PIVOT = { x: 60, y: 126 } as const;
export const COLOSSUS_DEATH_CANVAS = { w: 120, h: 112 } as const;
export const COLOSSUS_DEATH_PIVOT = { x: 60, y: 104 } as const;
export const COLOSSUS_BODY_FRAMES = 5;
export const COLOSSUS_CROWN_FRAMES = 4;
export const COLOSSUS_DEATH_FRAMES = 10;

const METAL = Ramps.capital;
const CORE_COLD = 0xdff8ff;
const CORE_HOT = 0xffffff;
const REACTOR = 0x4de3ff;
const ENERGY = 0xffd95a;
const STATUE_DARK = 0x2a2d30;
const STATUE_MID = 0x66645d;
const STATUE_LIGHT = 0xaaa69a;
const BRONZE = 0x986f3c;
const VERDIGRIS = 0x4f806f;

const step = (ramp: Ramp, at: number): number =>
  ramp.steps[Math.max(0, Math.min(4, at | 0))];

function basis(facing: number): { f: Vec2; r: Vec2 } {
  const a = facing * Math.PI / 4;
  return {
    f: { x: Math.cos(a), y: Math.sin(a) * 0.5 },
    r: { x: Math.cos(a + Math.PI / 2), y: Math.sin(a + Math.PI / 2) * 0.5 },
  };
}

function quad(c: Vec2, f: Vec2, r: Vec2, length: number, width: number): Vec2[] {
  const hl = length / 2;
  const hw = width / 2;
  return [
    { x: c.x + f.x * hl + r.x * hw, y: c.y + f.y * hl + r.y * hw },
    { x: c.x + f.x * hl - r.x * hw, y: c.y + f.y * hl - r.y * hw },
    { x: c.x - f.x * hl - r.x * hw, y: c.y - f.y * hl - r.y * hw },
    { x: c.x - f.x * hl + r.x * hw, y: c.y - f.y * hl + r.y * hw },
  ];
}

function extrude(
  px: PixelCanvas, top: readonly Vec2[], depth: number, lit: number, shade: number,
): void {
  for (let i = 0; i < top.length; i++) {
    const a = top[i];
    const b = top[(i + 1) % top.length];
    const nx = b.y - a.y;
    const ny = -(b.x - a.x);
    if (ny <= 0) continue;
    px.fillPolygon(
      [a, b, { x: b.x, y: b.y + depth }, { x: a.x, y: a.y + depth }],
      nx < 0 ? lit : shade,
    );
  }
}

function limb(
  px: PixelCanvas, a: Vec2, b: Vec2, width: number, outer: number, inner: number,
): void {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const inv = 1 / (Math.hypot(dx, dy) || 1);
  const nx = -dy * inv;
  const ny = dx * inv;
  const polygon = (w: number): Vec2[] => [
    { x: a.x + nx * w, y: a.y + ny * w },
    { x: b.x + nx * w, y: b.y + ny * w },
    { x: b.x - nx * w, y: b.y - ny * w },
    { x: a.x - nx * w, y: a.y - ny * w },
  ];
  px.fillPolygon(polygon(width + 1.5), outer);
  px.fillPolygon(polygon(width), inner);
  px.line(a.x, a.y, b.x, b.y, step(METAL, 3), 130);
}

/**
 * Five chunky poses: idle, left step, right step, lance brace and stomp crouch.
 */
export function drawColossusBody(team: Ramp, facing: number, pose = 0): PixelCanvas {
  const px = new PixelCanvas(COLOSSUS_CANVAS.w, COLOSSUS_CANVAS.h);
  const cx = COLOSSUS_PIVOT.x;
  const ground = COLOSSUS_PIVOT.y;
  const { f, r } = basis(facing);
  const stride = pose === 1 ? 4 : pose === 2 ? -4 : 0;
  const crouch = pose === 4 ? 5 : pose === 3 ? 2 : 0;
  const armour = team;

  // One broad shadow supports the scale before any detail is visible.
  px.fillEllipse(cx, ground + 1, 31, 11, Colors.shadow, 96);

  // Feet and digitigrade legs, deliberately outside the torso silhouette.
  for (const side of [-1, 1]) {
    const stepAlong = stride * side;
    const foot: Vec2 = {
      x: cx + r.x * 17 * side + f.x * stepAlong,
      y: ground - 2 + r.y * 17 * side + f.y * stepAlong,
    };
    const knee: Vec2 = {
      x: cx + r.x * 13 * side - f.x * (5 + stepAlong * 0.25),
      y: ground - 27 + crouch * 0.55 + r.y * 9 * side,
    };
    const hip: Vec2 = {
      x: cx + r.x * 9 * side,
      y: ground - 45 + crouch + r.y * 5 * side,
    };
    const sole = quad(foot, f, r, 18, 9);
    extrude(px, sole, 4, step(METAL, 1), step(METAL, 0));
    px.fillPolygon(sole, step(METAL, 2));
    // Claw toes make the foot mechanical at far zoom.
    for (const toe of [-1, 0, 1]) {
      const root = { x: foot.x + r.x * toe * 3, y: foot.y + r.y * toe * 3 };
      px.line(root.x, root.y, root.x + f.x * 8, root.y + f.y * 8, step(METAL, 4));
    }
    limb(px, foot, knee, 4.6, Colors.outline, step(METAL, side > 0 ? 2 : 1));
    px.fillEllipse(knee.x, knee.y, 5, 4, step(armour, 2));
    px.px(knee.x - 1, knee.y - 1, step(armour, 4));
    limb(px, knee, hip, 5.5, Colors.outline, step(METAL, side > 0 ? 3 : 2));
  }

  // Pelvis and narrow waist. The gap above it prevents a single grey blob.
  const pelvis = quad({ x: cx, y: ground - 49 + crouch }, f, r, 20, 24);
  extrude(px, pelvis, 7, step(METAL, 1), step(METAL, 0));
  px.fillPolygon(pelvis, step(METAL, 3));
  const waist = quad({ x: cx, y: ground - 59 + crouch }, f, r, 12, 13);
  extrude(px, waist, 7, step(METAL, 1), step(METAL, 0));
  px.fillPolygon(waist, step(METAL, 2));

  // Long arms hang outside the body and end in unequal weapons/gauntlets.
  for (const side of [-1, 1]) {
    const shoulder: Vec2 = {
      x: cx + r.x * 24 * side + f.x * (side < 0 ? -2 : 1),
      y: ground - 72 + crouch + r.y * 15 * side,
    };
    const elbow: Vec2 = {
      x: cx + r.x * 29 * side - f.x * 4,
      y: ground - 52 + crouch + r.y * 13 * side,
    };
    const hand: Vec2 = {
      x: cx + r.x * 27 * side + f.x * (side < 0 ? 6 : 1),
      y: ground - 34 + crouch + r.y * 11 * side,
    };
    limb(px, shoulder, elbow, 5.2, Colors.outline, step(METAL, side > 0 ? 2 : 1));
    limb(px, elbow, hand, side < 0 ? 6.5 : 5.2, Colors.outline,
      side < 0 ? step(armour, 2) : step(METAL, 2));
    px.fillPolygon(quad(hand, f, r, side < 0 ? 12 : 9, side < 0 ? 9 : 11),
      side < 0 ? step(armour, 3) : step(METAL, 3));
    if (side < 0) {
      // The asymmetric ion fist: three white knuckles.
      for (let i = -1; i <= 1; i++) {
        px.px(hand.x + r.x * i * 3 + f.x * 2, hand.y + r.y * i * 3 + f.y * 2,
          CORE_COLD);
      }
    }
  }

  // Torso: a quiet central plate between two dense shoulder mechanisms.
  const torso = quad({ x: cx, y: ground - 71 + crouch }, f, r, 25, 35);
  extrude(px, torso, 13, step(METAL, 2), step(METAL, 0));
  px.fillPolygon(torso, step(METAL, 4));
  const chest = quad({ x: cx + f.x * 6, y: ground - 72 + crouch + f.y * 6 }, f, r, 14, 20);
  extrude(px, chest, 4, step(armour, 2), step(armour, 0));
  px.fillPolygon(chest, step(armour, 3));

  // Split reactor: a cold inner diamond in a hard team-coloured cradle.
  px.fillDiamond(cx, ground - 78 + crouch, 7, 5, step(armour, 1));
  px.fillDiamond(cx, ground - 80 + crouch, 4, 4, REACTOR);
  px.fillDiamond(cx, ground - 81 + crouch, 2, 2, CORE_COLD);

  // Shoulder crowns are the dominant silhouette masses and the laser origins.
  for (const side of [-1, 1]) {
    const sc: Vec2 = {
      x: cx + r.x * 24 * side,
      y: ground - 82 + crouch + r.y * 13 * side,
    };
    const slab = quad(sc, f, r, side < 0 ? 20 : 17, side < 0 ? 17 : 20);
    extrude(px, slab, 9, step(armour, 2), step(armour, 0));
    px.fillPolygon(slab, step(armour, side < 0 ? 4 : 3));
    // Notched pylon and emitter eye.
    const pylonX = sc.x - f.x * 2;
    const pylonY = sc.y - 13;
    px.fillPolygon([
      { x: pylonX - 4, y: sc.y }, { x: pylonX - 2, y: pylonY + 4 },
      { x: pylonX, y: pylonY }, { x: pylonX + 2, y: pylonY + 4 },
      { x: pylonX + 4, y: sc.y },
    ], step(METAL, 2));
    px.fillEllipse(sc.x + f.x * 5, sc.y + f.y * 5 - 2, 3, 2, ENERGY);
    px.px(sc.x + f.x * 5, sc.y + f.y * 5 - 2, CORE_HOT);
  }

  // Rear reactor canisters and ribs cluster detail in one place only.
  const rear = { x: cx - f.x * 13, y: ground - 67 + crouch - f.y * 13 };
  px.fillPolygon(quad(rear, f, r, 10, 24), step(METAL, 1));
  for (let i = -2; i <= 2; i++) {
    const x = rear.x + r.x * i * 4;
    const y = rear.y + r.y * i * 4;
    px.line(x - f.x * 4, y - f.y * 4, x + f.x * 4, y + f.y * 4,
      i === 0 ? REACTOR : step(METAL, 3));
  }

  // One-pixel panel seams and a hard light edge; no gradients, no soft metal.
  px.line(cx - 9, ground - 68 + crouch, cx + 9, ground - 68 + crouch, step(METAL, 1));
  px.line(cx - 7, ground - 87 + crouch, cx + 4, ground - 89 + crouch, step(METAL, 4));
  px.outline(Colors.outline, 255);
  return px;
}

/** Independent crown/head, aimed by the real turret bearing. */
export function drawColossusCrown(team: Ramp, facing: number, charge = 0): PixelCanvas {
  const px = new PixelCanvas(COLOSSUS_CROWN_CANVAS.w, COLOSSUS_CROWN_CANVAS.h);
  const cx = COLOSSUS_CROWN_PIVOT.x;
  const cy = COLOSSUS_CROWN_PIVOT.y;
  const { f, r } = basis(facing);
  const hot = charge >= 3 ? CORE_HOT : charge >= 2 ? CORE_COLD
    : charge >= 1 ? ENERGY : REACTOR;

  const collar = quad({ x: cx, y: cy - 2 }, f, r, 15, 17);
  extrude(px, collar, 5, step(METAL, 2), step(METAL, 0));
  px.fillPolygon(collar, step(METAL, 3));

  const helm = quad({ x: cx, y: cy - 13 }, f, r, 19, 20);
  extrude(px, helm, 9, step(team, 2), step(team, 0));
  px.fillPolygon(helm, step(team, 3));
  // Face slit and three-pronged crown: readable even blacked out.
  px.line(cx - r.x * 6 + f.x * 5, cy - 13 - r.y * 6 + f.y * 5,
    cx + r.x * 6 + f.x * 5, cy - 13 + r.y * 6 + f.y * 5, hot);
  for (const side of [-1, 0, 1]) {
    const rootX = cx + r.x * side * 7 - f.x * 2;
    const rootY = cy - 20 + r.y * side * 7 - f.y * 2;
    const height = side === 0 ? 14 : 10;
    px.fillPolygon([
      { x: rootX - 3, y: rootY + 5 }, { x: rootX - 1, y: rootY - height },
      { x: rootX + 2, y: rootY - height + 3 }, { x: rootX + 3, y: rootY + 5 },
    ], side === 0 ? step(METAL, 4) : step(METAL, 2));
    px.px(rootX, rootY - height + 2, hot);
    if (charge >= 2) px.px(rootX + 1, rootY - height + 3, CORE_HOT);
  }
  // Jaw plates leave a notch beneath the face instead of completing a box.
  px.fillPolygon(quad({ x: cx - r.x * 7, y: cy - 7 - r.y * 7 }, f, r, 8, 5), step(METAL, 1));
  px.fillPolygon(quad({ x: cx + r.x * 7, y: cy - 7 + r.y * 7 }, f, r, 8, 5), step(METAL, 1));
  if (charge > 0) {
    const ratio = Math.min(1, charge / 3);
    px.ditherFill(cx - 18, cy - 35, 36, 24, hot, ratio * 0.28, 200, 4);
  }
  px.outline(Colors.outline, 255);
  return px;
}

/**
 * A purpose-authored collapse, not a rotated living sprite.
 *
 * The upper body shears and compresses toward the ground in ten 12fps poses;
 * hard pixels remain hard throughout. The core vents upward as the crown snaps.
 */
export function drawColossusCollapse(
  team: Ramp, facing: number, frame: number,
): PixelCanvas {
  const out = new PixelCanvas(COLOSSUS_DEATH_CANVAS.w, COLOSSUS_DEATH_CANVAS.h);
  const t = Math.max(0, Math.min(1, frame / (COLOSSUS_DEATH_FRAMES - 1)));
  const body = drawColossusBody(team, facing, t < 0.25 ? 3 : 4);
  const crown = drawColossusCrown(team, facing, Math.max(0, 3 - frame));
  const lean = (facing % 2 === 0 ? 1 : -1) * (0.04 + t * 0.38);
  const squash = 1 - t * 0.58;

  const transform = (
    src: PixelCanvas, ox: number, oy: number, pivotY: number,
  ): void => {
    for (let y = 0; y < src.height; y++) {
      for (let x = 0; x < src.width; x++) {
        const at = (y * src.width + x) * 4;
        const alpha = src.data[at + 3];
        if (alpha === 0) continue;
        const height = pivotY - y;
        const dx = Math.round(ox + x + height * lean);
        const dy = Math.round(oy + pivotY - height * squash);
        const color = (src.data[at] << 16) | (src.data[at + 1] << 8) | src.data[at + 2];
        out.px(dx, dy, color, alpha);
      }
    }
  };

  const bodyX = (out.width - body.width) / 2;
  const bodyY = COLOSSUS_DEATH_PIVOT.y - COLOSSUS_PIVOT.y;
  transform(body, bodyX, bodyY, COLOSSUS_PIVOT.y);
  transform(crown,
    COLOSSUS_DEATH_PIVOT.x - COLOSSUS_CROWN_PIVOT.x,
    COLOSSUS_DEATH_PIVOT.y - 45 - COLOSSUS_CROWN_PIVOT.y,
    COLOSSUS_CROWN_PIVOT.y);

  // Core rupture climbs while the chassis loses height.
  const coreY = Math.round(COLOSSUS_DEATH_PIVOT.y - 61 * squash);
  if (t < 0.82) {
    const reach = Math.round(8 + t * 28);
    out.line(COLOSSUS_DEATH_PIVOT.x, coreY,
      COLOSSUS_DEATH_PIVOT.x + Math.round(lean * reach * 0.4), coreY - reach,
      t < 0.45 ? CORE_HOT : REACTOR);
    out.ditherFill(COLOSSUS_DEATH_PIVOT.x - 9, coreY - reach, 18, reach,
      REACTOR, (1 - t) * 0.23, 190, 4);
  }
  // Broken crown fragment visibly separates before the statue arrives.
  if (frame >= 3) {
    const fx = 22 + frame * 4;
    const fy = 64 + frame * 3;
    out.fillPolygon([
      { x: fx, y: fy }, { x: fx + 3, y: fy - 8 },
      { x: fx + 6, y: fy - 2 }, { x: fx + 5, y: fy + 3 },
    ], step(team, 3));
  }
  out.outline(Colors.outline, 240);
  return out;
}

/** Turn the complete living silhouette into one stone-and-bronze casting. */
function statueSkin(src: PixelCanvas, oxidised: number): PixelCanvas {
  const out = new PixelCanvas(src.width, src.height);
  const patina = mixColor(BRONZE, VERDIGRIS, oxidised);
  const mid = mixColor(STATUE_MID, STATUE_DARK, oxidised * 0.22);
  const pale = mixColor(STATUE_LIGHT, VERDIGRIS, oxidised * 0.12);
  const shades = [Colors.outline, STATUE_DARK, mid, STATUE_LIGHT, pale];

  for (let y = 0; y < src.height; y++) {
    for (let x = 0; x < src.width; x++) {
      const at = (y * src.width + x) * 4;
      const alpha = src.data[at + 3];
      // The living body's soft ground shadow is not part of the casting.
      if (alpha < 128) continue;
      const red = src.data[at];
      const green = src.data[at + 1];
      const blue = src.data[at + 2];
      const hi = Math.max(red, green, blue);
      const lo = Math.min(red, green, blue);
      const value = (red * 3 + green * 4 + blue) / 8;
      const coloured = hi - lo > 48 && hi > 88;
      const shade = value < 36 ? 0 : value < 78 ? 1
        : value < 128 ? 2 : value < 190 ? 3 : 4;
      out.px(x, y, coloured ? patina : shades[shade], alpha);
    }
  }
  return out;
}

/**
 * The final named statue: one complete sentinel casting on one cracked plinth.
 *
 * The previous asset rebuilt the body from independent geometric limbs and put
 * a broken crown on a separate standard. At several headings those pieces did
 * not touch at all, so the permanent landmark looked like loose roof panels and
 * beams. This version casts the exact, already-proven Colossus silhouette in one
 * pass. Its crown, shoulders, torso, hips and feet overlap exactly as they do
 * while alive, and the feet overlap the plinth; there is no detachable prop.
 */
export function drawColossusStatue(
  team: Ramp, facing: number, oxidised = 1,
): PixelCanvas {
  const px = new PixelCanvas(COLOSSUS_MONUMENT_CANVAS.w, COLOSSUS_MONUMENT_CANVAS.h);
  const cx = COLOSSUS_MONUMENT_PIVOT.x;

  // Isometric plinth, drawn back-to-front. Its bottom is the sprite's anchor.
  const topY = 102;
  const halfW = 45;
  const halfH = 9;
  const depth = 7;
  const left = { x: cx - halfW, y: topY + halfH };
  const right = { x: cx + halfW, y: topY + halfH };
  const bottom = { x: cx, y: topY + halfH * 2 };
  px.fillPolygon([
    left, bottom,
    { x: bottom.x, y: bottom.y + depth },
    { x: left.x, y: left.y + depth },
  ], STATUE_DARK);
  px.fillPolygon([
    right, bottom,
    { x: bottom.x, y: bottom.y + depth },
    { x: right.x, y: right.y + depth },
  ], mixColor(STATUE_MID, STATUE_DARK, 0.42));
  px.fillDiamond(cx, topY, halfW, halfH, STATUE_LIGHT);
  px.line(cx - 31, topY + 9, cx - 10, topY + 14, STATUE_DARK);
  px.line(cx - 10, topY + 14, cx - 2, topY + 10, STATUE_DARK);
  px.line(cx + 15, topY + 7, cx + 31, topY + 12, STATUE_DARK);

  /*
   * One crouched casting. Body and crown use the same offsets as the living rig,
   * then are recoloured before being blitted. This is deliberately not a set of
   * newly-positioned limbs: reusing the connected silhouette is the guarantee
   * that every one of the eight headings stays assembled.
   */
  const bodyGround = 111;
  const body = statueSkin(drawColossusBody(team, facing, 4), oxidised);
  const crown = statueSkin(drawColossusCrown(team, facing, 0), oxidised);
  const bodyX = cx - COLOSSUS_PIVOT.x;
  const bodyY = bodyGround - COLOSSUS_PIVOT.y;
  px.blit(body, bodyX, bodyY);
  px.blit(
    crown,
    bodyX + COLOSSUS_PIVOT.x - COLOSSUS_CROWN_PIVOT.x,
    bodyY + COLOSSUS_PIVOT.y - 51 - COLOSSUS_CROWN_PIVOT.y,
  );

  // The donor side survives as enamel in the plinth, not as a floating part.
  px.fillRect(cx - 15, 121, 30, 3, STATUE_DARK);
  px.line(cx - 11, 122, cx + 11, 122, step(team, 3), 190);
  px.outline(Colors.outline, 255);
  return px;
}
