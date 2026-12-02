/**
 * The 1,000-coin Road Titan, authored as its own pixel-art sprite family.
 *
 * It is deliberately not a stretched jeep or a turretless heavy tank. The
 * silhouette has three masses that survive broadcast zoom: enormous rear
 * tyres, an exposed blower above a low cockpit, and a long wedge ram. The team
 * colour is bodywork rather than a handful of lights, while chrome, rubber,
 * fire and glass stay inside a compact fifteen-colour palette.
 */
import { PixelCanvas } from '../PixelCanvas';
import { Colors, Ramps, step, type Ramp } from '../Palette';
import type { RNG } from '../../core/RNG';

interface Vec2 { x: number; y: number }

export const ROAD_TITAN_CANVAS = { w: 84, h: 64 } as const;
export const ROAD_TITAN_PIVOT = { x: 42, y: 55 } as const;
export const ROAD_TITAN_FRAMES = 3;

const RUBBER = 0x111317;
const RUBBER_LIT = 0x292d31;
const CHROME_DARK = 0x3f474e;
const CHROME = 0x89949c;
const CHROME_LIT = 0xd7dee0;
const GLASS = 0x183947;
const GLASS_LIT = 0x70c7df;
const FIRE_DEEP = 0xc53719;
const FIRE = 0xff7a24;
const FIRE_HOT = 0xffd35a;
const NITRO = 0x73e5ff;

/** Eight pre-baked facings use the same flattened isometric basis as vehicles. */
function basis(facing: number): { f: Vec2; r: Vec2 } {
  const a = facing * Math.PI / 4;
  return {
    f: { x: Math.cos(a), y: Math.sin(a) * 0.5 },
    r: { x: Math.cos(a + Math.PI / 2), y: Math.sin(a + Math.PI / 2) * 0.5 },
  };
}

function at(c: Vec2, f: Vec2, r: Vec2, along: number, across: number, lift = 0): Vec2 {
  return {
    x: c.x + f.x * along + r.x * across,
    y: c.y + f.y * along + r.y * across - lift,
  };
}

function quad(c: Vec2, f: Vec2, r: Vec2, length: number, width: number): Vec2[] {
  return [
    at(c, f, r, length / 2, width / 2),
    at(c, f, r, length / 2, -width / 2),
    at(c, f, r, -length / 2, -width / 2),
    at(c, f, r, -length / 2, width / 2),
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

/** A wheel with a two-pixel hub phase, so motion reads without smooth rotation. */
function wheel(
  px: PixelCanvas, c: Vec2, radius: number, frame: number, near: boolean,
): void {
  const rx = Math.max(3, Math.round(radius));
  const ry = Math.max(2, Math.round(radius * (near ? 0.62 : 0.48)));
  px.fillEllipse(c.x, c.y, rx + 1, ry + 1, Colors.outline);
  px.fillEllipse(c.x, c.y, rx, ry, RUBBER);
  px.fillEllipse(c.x, c.y, Math.max(2, rx - 3), Math.max(1, ry - 2), CHROME_DARK);
  px.fillEllipse(c.x, c.y, 2, 1, CHROME_LIT);
  const phase = frame === 1 ? -1 : frame === 2 ? 1 : 0;
  px.px(c.x + phase * 2, c.y - (phase === 0 ? 1 : 0), RUBBER_LIT);
  px.px(c.x - phase, c.y + (phase === 0 ? 1 : 0), CHROME);
}

/** Hard three-colour flame tongue; no alpha, blur or sub-pixel motion. */
function exhaustFlame(
  px: PixelCanvas, root: Vec2, f: Vec2, r: Vec2, side: number, frame: number,
): void {
  const length = frame === 1 ? 10 : frame === 2 ? 7 : 4;
  const p = (back: number, wide: number): Vec2 => at(root, f, r, -back, wide * side);
  px.fillPolygon([
    p(0, 0), p(length * 0.55, 2), p(length, 0), p(length * 0.55, -2),
  ], FIRE_DEEP);
  px.fillPolygon([
    p(0, 0), p(length * 0.48, 1), p(length * 0.78, 0), p(length * 0.48, -1),
  ], FIRE);
  px.line(root.x, root.y, p(length * 0.48, 0).x, p(length * 0.48, 0).y, FIRE_HOT);
  if (frame === 1) px.px(p(length + 2, 0).x, p(length + 2, 0).y, NITRO);
}

/**
 * Draw one native-resolution chassis frame.
 *
 * Frame 0 is contact, 1/2 are opposite wheel/exhaust beats. `Unit` selects the
 * frames by distance travelled, so a stopped car stops animating and a sprint
 * visibly turns the wheels faster without a second clock.
 */
export function drawRoadTitan(
  team: Ramp, facing: number, frame: number, rng: RNG,
): PixelCanvas {
  const px = new PixelCanvas(ROAD_TITAN_CANVAS.w, ROAD_TITAN_CANVAS.h);
  const ground = ROAD_TITAN_PIVOT.y;
  const centre = { x: ROAD_TITAN_PIVOT.x, y: ground - 8 };
  const { f, r } = basis(facing);

  // A long, low contact shadow — the first clue that this is speed, not height.
  px.fillPolygon(quad({ x: centre.x, y: ground + 1 }, f, r, 61, 29), Colors.shadow, 92);

  // Flames and tyres sit behind the body, but break the silhouette around it.
  for (const side of [-1, 1]) {
    const pipe = at(centre, f, r, -22, side * 7, -3);
    exhaustFlame(px, pipe, f, r, side, frame);
  }
  for (const side of [-1, 1]) {
    const near = r.y * side > 0;
    wheel(px, at(centre, f, r, -18, side * 12, -5), 8, frame, near);
    wheel(px, at(centre, f, r, 18, side * 10, -5), 5, frame, near);
  }

  // Lower frame: a quiet dark mass that ties all four wheels together.
  const frameTop = quad(at(centre, f, r, -2, 0, 1), f, r, 47, 20);
  extrude(px, frameTop, 7, CHROME_DARK, Ramps.metal.steps[0]);
  px.fillPolygon(frameTop, Ramps.metal.steps[1]);

  // Main body: wide at the rear, pinched into a deliberate spear at the nose.
  const body = [
    at(centre, f, r, 29, 0, 6),
    at(centre, f, r, 17, -10, 6),
    at(centre, f, r, -21, -11, 6),
    at(centre, f, r, -27, -7, 6),
    at(centre, f, r, -27, 7, 6),
    at(centre, f, r, -21, 11, 6),
    at(centre, f, r, 17, 10, 6),
  ];
  extrude(px, body, 8, step(team, 1), step(team, 0));
  px.fillPolygon(body, step(team, 3));

  // Armoured ram: three stepped teeth are more readable than a smooth bumper.
  const ramRoot = at(centre, f, r, 25, 0, 3);
  const ram = [
    at(ramRoot, f, r, 8, 0), at(ramRoot, f, r, -1, -14),
    at(ramRoot, f, r, -5, -9), at(ramRoot, f, r, -5, 9),
    at(ramRoot, f, r, -1, 14),
  ];
  extrude(px, ram, 5, CHROME, CHROME_DARK);
  px.fillPolygon(ram, CHROME_LIT);
  for (const side of [-1, 0, 1]) {
    const tooth = at(ramRoot, f, r, 8 + Math.abs(side) * -2, side * 6, -2);
    px.line(tooth.x - f.x * 4, tooth.y - f.y * 4, tooth.x, tooth.y, CHROME_DARK);
  }

  // Low off-centre cockpit; a tall cabin would turn it back into a truck.
  const canopyC = at(centre, f, r, -10, 1, 12);
  const canopy = quad(canopyC, f, r, 16, 14);
  extrude(px, canopy, 5, GLASS, 0x102831);
  px.fillPolygon(canopy, GLASS);
  const glassGlint = at(canopyC, f, r, 3, -3);
  px.line(glassGlint.x - r.x * 3, glassGlint.y - r.y * 3,
    glassGlint.x + f.x * 4, glassGlint.y + f.y * 4, GLASS_LIT);

  // Exposed blower: a separate bright mass, with stacks breaking the roofline.
  const engineC = at(centre, f, r, 2, -1, 12);
  const engine = quad(engineC, f, r, 12, 12);
  extrude(px, engine, 6, CHROME, CHROME_DARK);
  px.fillPolygon(engine, CHROME_LIT);
  for (const side of [-1, 1]) {
    const stack = at(engineC, f, r, -2, side * 5, 7);
    px.line(stack.x, stack.y + 5, stack.x, stack.y - 3, CHROME_DARK);
    px.line(stack.x + 1, stack.y + 4, stack.x + 1, stack.y - 4, CHROME_LIT);
    px.px(stack.x + 1, stack.y - 5, frame === 1 ? FIRE_HOT : FIRE);
  }
  // Blower intake and belt: dense detail is intentionally clustered here.
  const intake = at(engineC, f, r, 4, 0, 7);
  px.fillRect(intake.x - 4, intake.y - 2, 8, 4, CHROME_DARK);
  px.strokeRect(intake.x - 4, intake.y - 2, 8, 4, CHROME_LIT);
  px.px(intake.x - 2, intake.y, RUBBER);
  px.px(intake.x + 2, intake.y, RUBBER);

  // Team stripe and old toy-racer flame lick, kept to hard one-pixel bands.
  const stripeA = at(centre, f, r, -17, -8, 7);
  const stripeB = at(centre, f, r, 18, -7, 7);
  px.line(stripeA.x, stripeA.y, stripeB.x, stripeB.y, step(team, 4));
  for (let i = 0; i < 3; i++) {
    const lick = at(centre, f, r, 11 - i * 5, 7 - i, 7);
    px.line(lick.x, lick.y, lick.x - f.x * (6 - i), lick.y - f.y * (6 - i),
      i === 0 ? FIRE_HOT : FIRE);
  }

  // Rivets only around the ram mounts. Quiet bodywork keeps the machine large.
  for (const side of [-1, 1]) {
    for (let i = 0; i < 3; i++) {
      const rivet = at(centre, f, r, 16 - i * 5, side * 8, 7);
      px.px(rivet.x, rivet.y, CHROME_LIT);
    }
  }
  // Seeded one-pixel chips make serials differ without turning the panel noisy.
  for (let i = 0; i < 3; i++) {
    const chip = at(centre, f, r, rng.range(-19, 14), rng.bool() ? 9 : -9, 6);
    px.px(chip.x, chip.y, step(team, 1));
  }

  // The outline is last, welding all masses together at native resolution.
  px.outline(Colors.outline, 235);
  return px;
}
