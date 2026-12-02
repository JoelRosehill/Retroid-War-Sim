/**
 * Unit sprite generation: infantry, ground vehicles and aircraft.
 *
 * Vehicles and aircraft are drawn as extruded isometric boxes computed from the
 * facing angle, so all eight facings come from one routine instead of eight
 * hand-authored sprites per chassis. Infantry are drawn per-facing from a small
 * pose table because a humanoid silhouette doesn't survive being extruded.
 *
 * Only facings 0 (E), 1 (SE), 2 (S), 6 (N) and 7 (NE) are drawn; 4, 3 and 5 are
 * horizontal mirrors of 0, 1 and 7.
 */
import { PixelCanvas } from '../PixelCanvas';
import { drawUfo, UFO_MIN_DISC } from './ufo';
import { Colors, step, type Ramp } from '../Palette';
import { mixColor, shade } from '../../core/MathUtils';
import type { RNG } from '../../core/RNG';

export const FACINGS = 8;
const DEG = Math.PI / 180;

/** Facings we rasterize; the rest are mirrors. */
const DRAWN_FACINGS = [0, 1, 2, 6, 7] as const;
const MIRROR_OF: Record<number, number> = { 4: 0, 3: 1, 5: 7 };

/** Build all 8 facings from a per-facing draw function, mirroring where possible. */
export function buildFacings(draw: (facing: number) => PixelCanvas): PixelCanvas[] {
  const out: PixelCanvas[] = new Array(FACINGS);
  for (const f of DRAWN_FACINGS) out[f] = draw(f);
  for (const key of Object.keys(MIRROR_OF)) {
    const f = Number(key);
    out[f] = out[MIRROR_OF[f]].flippedX();
  }
  return out;
}

// ---------------------------------------------------------------------------
// Infantry
// ---------------------------------------------------------------------------

export type WeaponSilhouette = 'rifle' | 'longRifle' | 'tube' | 'nozzle' | 'pistol' | 'none' | 'antenna';

export interface InfantryVisual {
  /** Overall pixel height of the figure. */
  height: number;
  /** Helmet colour override, otherwise the team ramp is used. */
  helmet?: number;
  /** Torso accent, e.g. medic cross or engineer harness. */
  badge?: number;
  backpack: boolean;
  weapon: WeaponSilhouette;
  /** Bulk multiplier — heavy gunners and commandos read wider. */
  bulk: number;
  /** Optional cloak/poncho colour drawn over the torso (scouts, commandos). */
  cloak?: number;
  /**
   * Halo traced outside the figure's dark outline.
   *
   * For units a viewer paid for. The dark outline stays — it is what keeps a
   * twenty-pixel figure readable against grass — and the halo goes *outside* it,
   * so the silhouette is unchanged and the unit simply carries a light with it.
   */
  glow?: number;
  /**
   * Drop the figure into a crouch: lower, wider, legs folded under it.
   *
   * A marksman must not read as a rifleman at a glance, and stance is the only
   * thing at this scale that changes the silhouette rather than just its
   * colours — a viewer picks it out across the map before any detail resolves.
   */
  crouch?: boolean;
  /**
   * A lit band across the face, and energy accents down the weapon.
   *
   * The two together are what separate a soldier from something that is not
   * one. A helmet colour changes a human's kit; a *glowing* visor changes what
   * is wearing it, and at twenty pixels that reads before anything else does.
   */
  visor?: number;
  coils?: number;
  /**
   * Bare-headed, with a tied band whose tails stream out behind.
   *
   * Replaces the helmet entirely. A volunteer is the one figure on this map who
   * did not come out of a barracks, and the fastest way to say "not a soldier"
   * at twenty pixels is to take the helmet off. The tails are what make it a
   * band rather than a hat, and they point away from the aim so the figure has
   * a direction of travel.
   */
  headband?: number;
  /**
   * A small flag on a pole, carried on the back above the head.
   *
   * The highest pixel on the figure, deliberately. A crowd of forty is read
   * from the top down, and a flag riding above it is findable before any
   * detail below the shoulders resolves. It flies the side's own colour, which
   * is baked per team like everything else here — the band says "volunteer",
   * the flag says whose.
   */
  pennant?: boolean;
  /**
   * A plume along the top of the helmet.
   *
   * Changes the outline, which is the only kind of change that survives a
   * phone screen: two extra pixels of height, in a colour nothing issued by a
   * barracks carries.
   */
  crest?: number;
}

interface Pose {
  /** Torso half-width in pixels. */
  bodyW: number;
  /** Head horizontal offset. */
  headDx: number;
  /** Where the weapon sits and which way it points, in screen space. */
  armDx: number;
  armDy: number;
  aimX: number;
  aimY: number;
  /** Draw the face (front-facing only). */
  showFace: boolean;
  /** Draw the backpack (rear-facing only). */
  showPack: boolean;
}

const POSES: Record<number, Pose> = {
  // East
  0: { bodyW: 2, headDx: 1, armDx: 2, armDy: 0, aimX: 1, aimY: 0, showFace: false, showPack: false },
  // South-east
  1: { bodyW: 3, headDx: 1, armDx: 2, armDy: 1, aimX: 0.86, aimY: 0.5, showFace: true, showPack: false },
  // South
  2: { bodyW: 4, headDx: 0, armDx: 1, armDy: 2, aimX: 0, aimY: 1, showFace: true, showPack: false },
  // North
  6: { bodyW: 4, headDx: 0, armDx: -1, armDy: -1, aimX: 0, aimY: -1, showFace: false, showPack: true },
  // North-east
  7: { bodyW: 3, headDx: 1, armDx: 2, armDy: -1, aimX: 0.86, aimY: -0.5, showFace: false, showPack: true },
};

/**
 * @param frame 0-3 walk cycle; 0 and 2 are the contact poses.
 */
export function drawInfantry(
  visual: InfantryVisual, team: Ramp, facing: number, frame: number, rng: RNG,
): PixelCanvas {
  const pose = POSES[facing];
  const h = visual.height;
  const w = 22;
  const px = new PixelCanvas(w, h + 4);
  const cx = w >> 1;
  const groundY = h + 1;

  // Contact shadow.
  px.fillEllipse(cx, groundY, 5, 2, Colors.shadow, 80);

  /*
   * Drawn first, so the body covers its foot and only the top shows.
   *
   * Slung on the side away from the aim, which puts it behind the figure in
   * every facing rather than growing out of the rifle in some of them.
   */
  if (visual.pennant === true) {
    const back = pose.aimX > 0.2 ? -1 : 1;
    const poleX = cx + back * 3;
    const poleTop = Math.max(0, groundY - visual.height - 3);
    const poleFoot = groundY - Math.round(visual.height * 0.5);
    px.line(poleX, poleFoot, poleX, poleTop, 0x5a4630);
    for (let row = 0; row < 3; row++) {
      const reach = 3 - row;
      for (let i = 1; i <= reach; i++) {
        px.px(poleX + back * i, poleTop + row, row === 1 ? step(team, 3) : step(team, 4));
      }
    }
  }

  /*
   * A crouch is three numbers, not a new pose table.
   *
   * Legs fold to about half their standing length, the torso drops with them and
   * the figure widens a little to keep its mass — which at twenty pixels is the
   * whole of what "crouched" looks like. Building a second set of eight facings
   * for it would have been the obvious move and would have bought nothing.
   */
  const crouched = visual.crouch === true;
  const bodyW = Math.round(pose.bodyW * visual.bulk * (crouched ? 1.3 : 1));
  const legTop = groundY - Math.round(h * (crouched ? 0.2 : 0.38));
  const torsoTop = groundY - Math.round(h * (crouched ? 0.58 : 0.72));
  const headR = Math.max(2, Math.round(h * 0.11));
  const headY = torsoTop - headR;

  // Legs — frames 1 and 3 are the strides.
  // A crouched figure shuffles; it does not stride. Full-width legs swinging
  // under a folded body read as a bug rather than as a walk.
  const stride = crouched ? 0 : frame === 1 ? 2 : frame === 3 ? -2 : 0;
  const legDark = step(team, 0);
  px.fillRect(cx - bodyW + 1 + stride, legTop, 2, groundY - legTop, legDark);
  px.fillRect(cx + bodyW - 2 - stride, legTop, 2, groundY - legTop, legDark);
  px.fillRect(cx - bodyW + stride, groundY - 2, 3, 2, 0x24201c);
  px.fillRect(cx + bodyW - 3 - stride, groundY - 2, 3, 2, 0x24201c);

  // Torso, lit from the left.
  const torsoH = legTop - torsoTop;
  for (let y = 0; y < torsoH; y++) {
    for (let x = -bodyW; x <= bodyW; x++) {
      const lit = x < -bodyW * 0.2;
      px.px(cx + x, torsoTop + y, lit ? step(team, 3) : step(team, 2));
    }
  }
  // Webbing.
  px.line(cx - bodyW, torsoTop + Math.round(torsoH * 0.55), cx + bodyW, torsoTop + Math.round(torsoH * 0.55), step(team, 0), 200);

  if (visual.cloak !== undefined) {
    for (let y = 0; y < torsoH + 3; y++) {
      const spread = bodyW + (y > torsoH * 0.6 ? 1 : 0);
      for (let x = -spread; x <= spread; x++) {
        if (rng.next() < 0.82) px.px(cx + x, torsoTop + y, y % 3 === 0 ? shade(visual.cloak, 0.8) : visual.cloak);
      }
    }
  }

  if (visual.badge !== undefined) {
    const by = torsoTop + Math.round(torsoH * 0.3);
    px.fillRect(cx - 1, by, 3, 1, visual.badge);
    px.fillRect(cx, by - 1, 1, 3, visual.badge);
  }

  if (visual.backpack && pose.showPack) {
    px.fillRect(cx - bodyW + 1, torsoTop + 1, bodyW * 2 - 1, Math.round(torsoH * 0.7), step(team, 1));
    px.strokeRect(cx - bodyW + 1, torsoTop + 1, bodyW * 2 - 1, Math.round(torsoH * 0.7), step(team, 0));
  }

  // Head and helmet.
  px.fillEllipse(cx + pose.headDx, headY, headR, headR, Colors.skin);
  if (visual.headband !== undefined) {
    /*
     * Hair, a band, and two tails streaming out behind.
     *
     * The tails go the opposite way to the aim so the figure looks like it is
     * going somewhere; on the two facings that aim straight up or down the
     * screen they trail to the left, which reads as wind rather than as a bug.
     */
    const hx = cx + pose.headDx;
    px.fillRect(hx - headR, headY - headR, headR * 2 + 1, 2, 0x2a2018);
    px.fillRect(hx - headR - 1, headY - 1, headR * 2 + 3, 1, visual.headband);
    const trail = pose.aimX > 0.2 ? -1 : pose.aimX < -0.2 ? 1 : -1;
    const tailX = hx + trail * (headR + 1);
    px.px(tailX + trail, headY - 1, visual.headband);
    px.px(tailX + trail * 2, headY, visual.headband);
    px.px(tailX + trail * 2, headY - 1, shade(visual.headband, 0.75));
  } else {
    const helmet = visual.helmet ?? step(team, 1);
    px.fillEllipse(cx + pose.headDx, headY - 1, headR + 1, headR, helmet);
    px.fillRect(cx + pose.headDx - headR - 1, headY, (headR + 1) * 2, 1, shade(helmet, 0.7));
  }
  if (visual.crest !== undefined) {
    // A ridge along the helmet's crown, taller at the back.
    const hx = cx + pose.headDx;
    const top = headY - headR - 1;
    for (let i = -headR; i <= headR; i++) {
      const lift = i === 0 ? 3 : Math.abs(i) === 1 ? 2 : 1;
      px.fillRect(hx + i, top - lift, 1, lift, i % 2 === 0 ? visual.crest : shade(visual.crest, 0.78));
    }
  }
  if (visual.visor !== undefined) {
    /*
     * A band, not two eyes — and drawn on every facing rather than only the ones
     * showing a face.
     *
     * A lit visor is the whole point of the silhouette, and hiding it on the
     * three rear facings would mean a squad walking away from the camera stops
     * being alien for as long as it takes them to turn round. Something glowing
     * bleeds around a helmet; a pair of eyes does not.
     */
    const vy = headY + 1;
    px.fillRect(cx + pose.headDx - headR, vy, headR * 2 + 1, 1, visual.visor, 235);
    px.px(cx + pose.headDx, vy - 1, visual.visor, 130);
    px.px(cx + pose.headDx - headR - 1, vy, visual.visor, 110);
    px.px(cx + pose.headDx + headR + 1, vy, visual.visor, 110);
  } else if (pose.showFace) {
    px.px(cx + pose.headDx - 1, headY + 1, Colors.skinShade);
    px.px(cx + pose.headDx + 1, headY + 1, Colors.skinShade);
  }

  // Weapon.
  const ax = cx + pose.armDx;
  const ay = torsoTop + Math.round(torsoH * 0.35) + pose.armDy;
  drawHandWeapon(px, visual.weapon, ax, ay, pose.aimX, pose.aimY);

  if (visual.coils !== undefined) {
    /*
     * Energy accents along the weapon: two lit cells behind the muzzle.
     *
     * Placed by walking back along the aim vector rather than at fixed offsets,
     * so they sit on the gun in all eight facings instead of floating beside it
     * in six of them.
     */
    for (const back of [1.5, 3]) {
      px.px(ax + pose.aimX * back, ay + pose.aimY * back, visual.coils, 240);
    }
    px.px(ax + pose.aimX * 4.5, ay + pose.aimY * 4.5, visual.coils, 140);
  }

  px.outline(Colors.outline, 210);
  /*
   * Second pass, outside the first: the dark line hugs the figure, the halo sits
   * beyond it, so the silhouette is untouched and the unit simply carries a
   * light with it.
   *
   * Nearly opaque because of where this is looked at. A one-pixel rim at half
   * alpha reads well at the zoom a developer inspects it at and disappears
   * completely once the broadcast scales a twenty-pixel figure down to a phone —
   * which is the only place it actually has to work.
   */
  if (visual.glow !== undefined) px.outline(visual.glow, 205);
  return px;
}

function drawHandWeapon(
  px: PixelCanvas, kind: WeaponSilhouette, x: number, y: number, ax: number, ay: number,
): void {
  const metal = 0x2b2f34;
  const wood = 0x4a3524;

  switch (kind) {
    case 'rifle':
      px.line(x, y, x + ax * 7, y + ay * 7, metal);
      px.line(x - ax * 2, y - ay * 2, x, y, wood);
      break;
    case 'longRifle':
      px.line(x, y, x + ax * 11, y + ay * 11, metal);
      px.line(x - ax * 3, y - ay * 3, x, y, wood);
      px.px(x + ax * 4, y + ay * 4 - 1, 0x5d636c);
      break;
    case 'tube':
      px.line(x - ax * 3, y - ay * 3, x + ax * 8, y + ay * 8, 0x3d4a35);
      px.line(x - ax * 3, y - ay * 3 - 1, x + ax * 8, y + ay * 8 - 1, 0x55663f);
      px.px(x + ax * 8, y + ay * 8, 0x2b2f34);
      break;
    case 'nozzle':
      px.line(x, y, x + ax * 6, y + ay * 6, metal);
      px.fillEllipse(x - ax * 3, y - ay * 3, 2, 3, 0x6b2a1c);
      px.px(x + ax * 6, y + ay * 6, Colors.fireMid);
      break;
    case 'pistol':
      px.line(x, y, x + ax * 4, y + ay * 4, metal);
      break;
    case 'antenna':
      px.line(x, y, x, y - 9, 0x5d636c);
      px.px(x, y - 10, Colors.emp);
      break;
    case 'none':
    default:
      break;
  }
}

// ---------------------------------------------------------------------------
// Ground vehicles
// ---------------------------------------------------------------------------

export interface VehicleVisual {
  /** Hull length and width in pixels, measured along the vehicle's own axes. */
  length: number;
  width: number;
  /** Hull height in pixels (the extrusion depth). */
  height: number;
  /** 'tread' draws continuous tracks, 'wheel' draws discrete road wheels. */
  locomotion: 'tread' | 'wheel' | 'hover' | 'leg';
  /** Rotating turret spec, or null for turretless hulls. */
  turret: { radius: number; barrelLength: number; barrelWidth: number } | null;
  /** Extra silhouette furniture. */
  fittings?: ('radarDish' | 'crate' | 'antenna' | 'plow' | 'missilePod' | 'cabin' | 'smokeLaunchers')[];
  accent?: number;
}

/** Damage-readable finishes are baked once; selecting one never rasterizes. */
export type HeroVehicleWear = 'pristine' | 'scratched' | 'battleScarred';

/** Optional authored finish layered over an existing vehicle silhouette. */
export interface HeroVehicleFinish {
  readonly armour: Ramp;
  readonly teamStripe: number;
  readonly wear: HeroVehicleWear;
  readonly crown?: boolean;
}

interface Vec2 { x: number; y: number; }

/** Iso basis for a screen-space heading: forward and right, flattened vertically. */
function isoBasis(facing: number): { f: Vec2; r: Vec2 } {
  const a = facing * 45 * DEG;
  return {
    f: { x: Math.cos(a), y: Math.sin(a) * 0.5 },
    r: { x: Math.cos(a + Math.PI / 2), y: Math.sin(a + Math.PI / 2) * 0.5 },
  };
}

function quad(c: Vec2, f: Vec2, r: Vec2, len: number, wid: number): Vec2[] {
  const hl = len / 2, hw = wid / 2;
  return [
    { x: c.x + f.x * hl + r.x * hw, y: c.y + f.y * hl + r.y * hw },
    { x: c.x + f.x * hl - r.x * hw, y: c.y + f.y * hl - r.y * hw },
    { x: c.x - f.x * hl - r.x * hw, y: c.y - f.y * hl - r.y * hw },
    { x: c.x - f.x * hl + r.x * hw, y: c.y - f.y * hl + r.y * hw },
  ];
}

/** Extrude a top-face quad downward, painting only the viewer-facing sides. */
function extrude(px: PixelCanvas, top: Vec2[], height: number, litColor: number, darkColor: number): void {
  for (let i = 0; i < top.length; i++) {
    const a = top[i];
    const b = top[(i + 1) % top.length];
    // Screen-space outward normal; edges pointing down-screen are visible.
    const nx = b.y - a.y;
    const ny = -(b.x - a.x);
    if (ny <= 0) continue;
    const lit = nx < 0;
    px.fillPolygon(
      [a, b, { x: b.x, y: b.y + height }, { x: a.x, y: a.y + height }],
      lit ? litColor : darkColor,
    );
  }
}

/** Trace whichever long edge is highest, breaking ties toward screen-left. */
function hardSpecularEdge(px: PixelCanvas, face: readonly Vec2[], color: number): void {
  const sideA = { rear: face[3], front: face[0] };
  const sideB = { rear: face[2], front: face[1] };
  const aMid = {
    x: (sideA.rear.x + sideA.front.x) * 0.5,
    y: (sideA.rear.y + sideA.front.y) * 0.5,
  };
  const bMid = {
    x: (sideB.rear.x + sideB.front.x) * 0.5,
    y: (sideB.rear.y + sideB.front.y) * 0.5,
  };
  const side = bMid.y < aMid.y || (Math.abs(bMid.y - aMid.y) < 0.01 && bMid.x < aMid.x)
    ? sideB
    : sideA;
  const nose = {
    x: (face[0].x + face[1].x) * 0.5,
    y: (face[0].y + face[1].y) * 0.5,
  };
  px.line(side.rear.x, side.rear.y, side.front.x, side.front.y, color);
  px.line(side.front.x, side.front.y, nose.x, nose.y, color);
}

export const VEHICLE_CANVAS = { w: 52, h: 42 };

export function drawVehicleHull(
  visual: VehicleVisual, team: Ramp, facing: number, rng: RNG,
  finish?: HeroVehicleFinish,
): PixelCanvas {
  const px = new PixelCanvas(VEHICLE_CANVAS.w, VEHICLE_CANVAS.h);
  const cx = VEHICLE_CANVAS.w / 2;
  const groundY = VEHICLE_CANVAS.h - 6;
  const { f, r } = isoBasis(facing);
  const bodyY = groundY - visual.height;
  const centre: Vec2 = { x: cx, y: bodyY };
  const armour = finish?.armour ?? team;

  // Ground shadow, elongated along the hull.
  const shadowQuad = quad({ x: cx, y: groundY }, f, r, visual.length + 4, visual.width + 4);
  px.fillPolygon(shadowQuad, Colors.shadow, 70);

  // Running gear.
  if (visual.locomotion === 'tread' || visual.locomotion === 'wheel') {
    for (const side of [-1, 1]) {
      const off: Vec2 = {
        x: centre.x + r.x * (visual.width / 2) * side,
        y: centre.y + r.y * (visual.width / 2) * side,
      };
      const track = quad(
        { x: off.x, y: off.y + visual.height * 0.55 },
        f, r, visual.length, Math.max(3, visual.width * 0.28),
      );
      px.fillPolygon(track, 0x1d2024);
      if (visual.locomotion === 'wheel') {
        const wheels = 3;
        for (let i = 0; i < wheels; i++) {
          const t = (i / (wheels - 1) - 0.5) * visual.length;
          px.fillEllipse(off.x + f.x * t, off.y + f.y * t + visual.height * 0.55, 3, 2, 0x111315);
        }
      } else {
        // Track links.
        for (let i = -visual.length / 2; i < visual.length / 2; i += 3) {
          px.px(off.x + f.x * i, off.y + f.y * i + visual.height * 0.55, 0x3a3f45);
        }
      }
    }
  } else if (visual.locomotion === 'hover') {
    px.fillPolygon(quad({ x: cx, y: groundY - 1 }, f, r, visual.length, visual.width + 3), 0x2a3f4d, 140);
    for (let i = 0; i < 6; i++) {
      px.px(cx + rng.int(-12, 12), groundY - rng.int(0, 3), Colors.emp, 120);
    }
  } else if (visual.locomotion === 'leg') {
    for (const side of [-1, 1]) {
      const hx = centre.x + r.x * (visual.width / 2) * side;
      const hy = centre.y + r.y * (visual.width / 2) * side;
      px.line(hx, hy + 2, hx + side * 3, groundY - 4, 0x35393e);
      px.line(hx + side * 3, groundY - 4, hx + side * 1, groundY, 0x35393e);
      px.fillRect(hx + side * 1 - 1, groundY - 1, 3, 2, 0x22262a);
    }
  }

  // Hull: top face plus extruded sides.
  const top = quad(centre, f, r, visual.length, visual.width);
  extrude(px, top, visual.height, step(armour, 2), step(armour, 1));
  px.fillPolygon(top, step(armour, 3));

  // Panel line along the spine and a lighter forward deck.
  const nose = quad(
    { x: centre.x + f.x * visual.length * 0.28, y: centre.y + f.y * visual.length * 0.28 },
    f, r, visual.length * 0.35, visual.width * 0.72,
  );
  // Hero armour reserves its palest colour for a hard one-pixel glint instead
  // of washing a whole deck plate in it.
  px.fillPolygon(nose, finish ? step(armour, 3) : step(armour, 4));

  if (finish) {
    const stripe = quad(centre, f, r, visual.length * 0.82, 1.35);
    px.fillPolygon(stripe, finish.teamStripe);
  } else if (visual.accent !== undefined) {
    const stripe = quad(centre, f, r, visual.length * 0.9, 2);
    px.fillPolygon(stripe, visual.accent, 200);
  }

  for (const fitting of visual.fittings ?? []) {
    drawFitting(px, fitting, centre, f, r, visual, armour, rng);
  }

  if (finish) drawHeroHullFinish(px, centre, top, f, r, visual, finish);

  px.outline(Colors.outline, 220);
  return px;
}

/** Paint a hard highlight and authored damage marks into the hull texture. */
function drawHeroHullFinish(
  px: PixelCanvas, centre: Vec2, top: readonly Vec2[], f: Vec2, r: Vec2,
  visual: VehicleVisual, finish: HeroVehicleFinish,
): void {
  const highlight = step(finish.armour, 4);
  const bronze = step(finish.armour, 1);
  const shadow = step(finish.armour, 0);

  // The upper-left longitudinal edge catches a single, unsoftened pixel line.
  hardSpecularEdge(px, top, highlight);

  if (finish.wear === 'pristine') return;

  const scratches = [
    { along: 0.2, across: -0.2, length: 2.5 },
    { along: -0.18, across: 0.22, length: 2 },
    { along: 0.02, across: 0.34, length: 2.5 },
    { along: -0.34, across: -0.1, length: 2 },
  ] as const;
  const count = finish.wear === 'scratched' ? 2 : scratches.length;
  for (let i = 0; i < count; i++) {
    const mark = scratches[i];
    const x = centre.x + f.x * visual.length * mark.along
      + r.x * visual.width * mark.across;
    const y = centre.y + f.y * visual.length * mark.along
      + r.y * visual.width * mark.across;
    px.line(
      x - r.x * mark.length, y - r.y * mark.length,
      x + r.x * mark.length, y + r.y * mark.length,
      bronze,
    );
  }

  if (finish.wear !== 'battleScarred') return;
  // Three dark chips with bronze rims read as lost paint rather than dirt.
  for (const chip of [
    { along: 0.34, across: 0.19 },
    { along: -0.06, across: -0.36 },
    { along: -0.31, across: 0.31 },
  ]) {
    const x = centre.x + f.x * visual.length * chip.along
      + r.x * visual.width * chip.across;
    const y = centre.y + f.y * visual.length * chip.along
      + r.y * visual.width * chip.across;
    px.px(x, y, shadow);
    px.px(x + r.x, y + r.y, bronze);
    px.px(x - f.x, y - f.y, shadow);
  }
}

function drawFitting(
  px: PixelCanvas, fitting: string, c: Vec2, f: Vec2, r: Vec2,
  visual: VehicleVisual, team: Ramp, rng: RNG,
): void {
  switch (fitting) {
    case 'radarDish': {
      const y = c.y - 6;
      px.line(c.x, c.y - 1, c.x, y, 0x5d636c);
      px.fillEllipse(c.x, y - 2, 6, 3, 0xb8bec6);
      px.fillEllipse(c.x, y - 2, 4, 2, 0x7f868f);
      break;
    }
    case 'crate': {
      const bx = c.x - f.x * visual.length * 0.25;
      const by = c.y - f.y * visual.length * 0.25 - 4;
      px.fillRect(bx - 5, by, 10, 5, 0x6b5236);
      px.strokeRect(bx - 5, by, 10, 5, 0x3a2a1c);
      break;
    }
    case 'antenna':
      px.line(c.x + r.x * 4, c.y + r.y * 4, c.x + r.x * 4, c.y - 10, 0x5d636c);
      break;
    case 'plow': {
      const p = quad(
        { x: c.x + f.x * visual.length * 0.6, y: c.y + f.y * visual.length * 0.6 + 2 },
        f, r, 3, visual.width + 4,
      );
      px.fillPolygon(p, 0x8a5840);
      break;
    }
    case 'smokeLaunchers': {
      /*
       * Two banks of three cups on the hull shoulders, angled out.
       *
       * On the hull rather than the turret because the turret is a separate
       * sprite that rotates, and cups that swung round with the gun would read
       * as a second weapon. On a real tank they are on the turret; at this
       * scale what matters is that there are six small dark mouths on the
       * shoulders that no other tank in the game has.
       */
      for (const side of [-1, 1]) {
        for (let i = 0; i < 3; i++) {
          const along = 0.05 - i * 0.1;
          const x = c.x + f.x * visual.length * along + r.x * (visual.width / 2 - 1) * side;
          const y = c.y + f.y * visual.length * along + r.y * (visual.width / 2 - 1) * side - 3;
          px.fillRect(x - 1, y, 2, 2, 0x3a3f45);
          px.px(x, y, 0x14171a);
        }
      }
      break;
    }
    case 'missilePod': {
      for (let i = 0; i < 4; i++) {
        const off = (i - 1.5) * 3;
        px.fillRect(c.x + r.x * off - 1, c.y + r.y * off - 6, 2, 5, 0x4a5058);
        px.px(c.x + r.x * off, c.y + r.y * off - 7, 0xd0402c);
      }
      break;
    }
    case 'cabin': {
      const cabTop = quad(
        { x: c.x + f.x * visual.length * 0.25, y: c.y + f.y * visual.length * 0.25 - 5 },
        f, r, visual.length * 0.3, visual.width * 0.85,
      );
      extrude(px, cabTop, 5, step(team, 2), step(team, 1));
      px.fillPolygon(cabTop, step(team, 4));
      px.fillPolygon(
        quad({ x: c.x + f.x * visual.length * 0.34, y: c.y + f.y * visual.length * 0.34 - 4 }, f, r, 2, visual.width * 0.6),
        Colors.glassDark,
      );
      break;
    }
    default:
      rng.next();
      break;
  }
}

/** Turret drawn separately so it can rotate independently of the hull. */
export function drawTurret(
  visual: VehicleVisual, team: Ramp, facing: number, finish?: HeroVehicleFinish,
): PixelCanvas {
  const spec = visual.turret;
  const px = new PixelCanvas(40, 28);
  if (!spec) return px;

  const cx = 20, cy = 16;
  const { f, r } = isoBasis(facing);
  const armour = finish?.armour ?? team;

  // Barrel first so the mantlet overlaps its root.
  const bl = spec.barrelLength;
  const bw = spec.barrelWidth;
  const tipX = cx + f.x * bl;
  const tipY = cy + f.y * bl;
  px.fillPolygon(
    [
      { x: cx + r.x * bw, y: cy + r.y * bw },
      { x: cx - r.x * bw, y: cy - r.y * bw },
      { x: tipX - r.x * bw, y: tipY - r.y * bw },
      { x: tipX + r.x * bw, y: tipY + r.y * bw },
    ],
    finish ? step(armour, 2) : 0x3a4047,
  );
  px.fillEllipse(tipX, tipY, bw + 1, Math.max(1, bw), finish ? step(armour, 0) : 0x1d2024);
  if (finish) {
    px.line(
      cx + r.x * bw, cy + r.y * bw - 1,
      tipX + r.x * bw, tipY + r.y * bw - 1,
      step(armour, 4),
    );
  }

  const dome = quad({ x: cx, y: cy - 3 }, f, r, spec.radius * 2.1, spec.radius * 1.7);
  extrude(px, dome, 4, step(armour, 2), step(armour, 1));
  px.fillPolygon(dome, finish ? step(armour, 3) : step(armour, 4));
  px.px(cx - 2, cy - 5, step(armour, 0));

  if (finish) drawHeroTurretFinish(px, cx, cy, f, r, dome, spec.radius, finish);

  px.outline(Colors.outline, 220);
  return px;
}

/** Team flash, crown silhouette and wear baked directly into a hero turret. */
function drawHeroTurretFinish(
  px: PixelCanvas, cx: number, cy: number, f: Vec2, r: Vec2,
  dome: readonly Vec2[], radius: number, finish: HeroVehicleFinish,
): void {
  const highlight = step(finish.armour, 4);
  const gold = step(finish.armour, 3);
  const bronze = step(finish.armour, 1);
  const shadow = step(finish.armour, 0);

  // Continue the hull identification stripe over the turret at one pixel wide.
  px.line(
    cx - f.x * radius * 0.65, cy - 3 - f.y * radius * 0.65,
    cx + f.x * radius * 0.65, cy - 3 + f.y * radius * 0.65,
    finish.teamStripe,
  );
  hardSpecularEdge(px, dome, highlight);

  if (finish.wear !== 'pristine') {
    const x = cx + f.x * radius * 0.2 - r.x * radius * 0.35;
    const y = cy - 3 + f.y * radius * 0.2 - r.y * radius * 0.35;
    px.line(x - r.x * 2, y - r.y * 2, x + r.x * 2, y + r.y * 2, bronze);
  }
  if (finish.wear === 'battleScarred') {
    const x = cx - f.x * radius * 0.35 + r.x * radius * 0.28;
    const y = cy - 3 - f.y * radius * 0.35 + r.y * radius * 0.28;
    px.px(x, y, shadow);
    px.px(x + r.x, y + r.y, bronze);
  }

  if (finish.crown === false) return;
  const crownX = Math.round(cx - f.x * 2);
  const crownY = Math.round(cy - 9 - f.y * 2);
  // A broad base and three stepped points: readable as a crown at native size,
  // still a distinctive crest after the broadcast scales the sprite down.
  px.fillRect(crownX - 4, crownY + 2, 9, 3, shadow);
  px.fillRect(crownX - 3, crownY + 1, 7, 2, gold);
  px.px(crownX - 3, crownY, gold);
  px.px(crownX - 2, crownY + 1, gold);
  px.px(crownX, crownY - 1, gold);
  px.px(crownX, crownY, gold);
  px.px(crownX + 3, crownY, gold);
  px.px(crownX + 2, crownY + 1, gold);
  px.px(crownX - 3, crownY, highlight);
  px.px(crownX, crownY - 1, highlight);
  px.px(crownX + 3, crownY, highlight);
  px.line(crownX - 3, crownY + 1, crownX + 3, crownY + 1, bronze);
  if (finish.wear === 'battleScarred') px.px(crownX + 2, crownY + 2, shadow);
}

// ---------------------------------------------------------------------------
// Monuments
// ---------------------------------------------------------------------------

/** The bronze grade, and what it becomes. See `Monuments`. */
const MONUMENT_IRON = 0x33383d;
const MONUMENT_BRONZE = 0x8c6b3f;
const MONUMENT_VERDIGRIS = 0x4e7c6b;
const MONUMENT_STONE = 0x6e6a62;
const MONUMENT_STONE_LIT = 0x8e8a80;

export const MONUMENT_CANVAS = { w: 60, h: 46 };

/**
 * A titan that fell and did not get up, set into the ground.
 *
 * Drawn rather than derived from the living sprite, and that is a deliberate
 * cost. The alternative — rotating the standing mech's texture — is how a
 * pixel-art walker turns into forty pixels of mush: nearest-neighbour rotation
 * of hard-edged sprites destroys exactly the edges that make the silhouette
 * readable at broadcast zoom, which is the one thing this object has to do.
 *
 * So it is composed the same way every vehicle in this project is: extruded
 * boxes on the isometric basis, from the machine's own dimensions, laid down
 * along its final heading. What it must read as from across the map is *a
 * fallen thing on a plinth*, and the plinth does most of that work — it is the
 * part with a hard horizontal edge that nothing else on the battlefield has.
 *
 * @param oxidised 0 paints hot iron and bare bronze, 1 paints the settled
 *   monument with the bronze fully turned. The setting sequence walks this from
 *   one to the other and then stops forever.
 */
export function drawFallenTitan(
  visual: VehicleVisual, team: Ramp, facing: number, oxidised = 1,
): PixelCanvas {
  const px = new PixelCanvas(MONUMENT_CANVAS.w, MONUMENT_CANVAS.h);
  const cx = MONUMENT_CANVAS.w / 2;
  // Sat low in the frame: this is a thing on the ground, and the pivot below
  // puts the plinth under the feet rather than under the middle of the mass.
  const cy = MONUMENT_CANVAS.h * 0.62;
  const { f, r } = isoBasis(facing);

  const bronze = mixColor(MONUMENT_BRONZE, MONUMENT_VERDIGRIS, oxidised);
  const iron = mixColor(MONUMENT_IRON, mixColor(MONUMENT_IRON, MONUMENT_STONE, 0.45), oxidised);

  /*
   * The plinth. Debris and dust that settled into stone around the base.
   *
   * Drawn first and drawn wide, because at far zoom it is the whole of the
   * read: a pale flat ellipse where no flat pale ellipse belongs.
   */
  px.fillEllipse(cx, cy + 6, visual.length * 0.95, visual.length * 0.42, MONUMENT_STONE, 240);
  px.fillEllipse(cx, cy + 5, visual.length * 0.78, visual.length * 0.32, MONUMENT_STONE_LIT, 150);
  px.fillEllipse(cx, cy + 7.5, visual.length * 0.88, visual.length * 0.36,
    mixColor(MONUMENT_STONE, 0x000000, 0.35), 110);

  /*
   * The hull, lying along the heading it died on.
   *
   * Longer and much flatter than the standing machine: the height went into
   * length when it came down, which is the whole reading of "it fell".
   */
  const body: Vec2 = { x: cx - f.x * 2, y: cy - 2 - f.y * 2 };
  const hull = quad(body, f, r, visual.length * 1.5, visual.width * 0.86);
  extrude(px, hull, Math.max(6, visual.height * 0.4), iron, mixColor(iron, 0x000000, 0.4));
  px.fillPolygon(hull, iron);

  // Shoulder mantle, thrown forward of the hull as it went over. The bronze
  // that oxidises — and the only saturated colour on a settled monument.
  const mantle: Vec2 = {
    x: cx + f.x * visual.length * 0.42,
    y: cy - 4 + f.y * visual.length * 0.42,
  };
  const plate = quad(mantle, f, r, visual.length * 0.36, visual.width * 0.62);
  extrude(px, plate, 4, bronze, mixColor(bronze, 0x000000, 0.45));
  px.fillPolygon(plate, bronze);
  px.fillPolygon(quad(mantle, f, r, visual.length * 0.2, visual.width * 0.34),
    mixColor(bronze, 0xffffff, 0.22), 190);

  /*
   * One leg still up.
   *
   * The single most important twelve pixels in the sprite. A fallen mass on a
   * plinth reads as rubble; a fallen mass on a plinth with a limb in the air
   * reads as a body, and a viewer who has watched this thing walk knows
   * instantly which of its own machines is lying there.
   */
  const hipX = cx - f.x * visual.length * 0.5;
  const hipY = cy - 2 - f.y * visual.length * 0.5;
  const knee = { x: hipX - f.x * 3 + r.x * 1.5, y: hipY - 11 };
  // Narrow and angular. An earlier version was a thick shin under a wide flat
  // foot, which at this scale rendered as a mushroom on a stalk — the one shape
  // that had to read as *mechanical* was reading as scenery.
  const shin = quad(
    { x: (hipX + knee.x) / 2, y: (hipY + knee.y) / 2 },
    { x: 0.15, y: -1 }, { x: 1, y: 0.08 }, 13, 3,
  );
  extrude(px, shin, 2, iron, mixColor(iron, 0x000000, 0.5));
  px.fillPolygon(shin, mixColor(iron, 0xffffff, 0.12));
  // The knee joint, and a short canted foot above it — small, so the limb keeps
  // tapering rather than ending in a cap.
  px.fillPolygon(quad({ x: knee.x, y: knee.y + 2 }, f, r, 5, 4),
    mixColor(iron, 0x000000, 0.25));
  px.line(knee.x - 2, knee.y - 1, knee.x + 3, knee.y - 2, mixColor(iron, 0xffffff, 0.2));

  /*
   * Verdigris creeping in from the extremities.
   *
   * Applied last and only once the setting has actually run, so a monument
   * caught mid-sequence looks like hot metal going cold rather than like a
   * finished statue with the wrong colours on it.
   */
  if (oxidised > 0.55) {
    const bite = (oxidised - 0.55) / 0.45;
    // Streaks along the metal rather than patches on it: oxidation runs down a
    // surface, and blobs read as growth sitting on top of one.
    px.line(knee.x - 1, knee.y + 1, knee.x - 1, knee.y + 5,
      MONUMENT_VERDIGRIS, 90 * bite);
    px.line(mantle.x - visual.length * 0.16, mantle.y - 1,
      mantle.x + visual.length * 0.16, mantle.y - 1, MONUMENT_VERDIGRIS, 120 * bite);
    px.line(mantle.x - visual.length * 0.12, mantle.y + 1,
      mantle.x + visual.length * 0.1, mantle.y + 1, MONUMENT_VERDIGRIS, 80 * bite);
  }

  // The team's colour survives, faintly, on the mantle. Whose titan it was is
  // part of the inscription's job, but the silhouette should not be neutral.
  px.fillEllipse(mantle.x, mantle.y - 3, visual.width * 0.12, 1.5, step(team, 3), 140);

  px.outline(Colors.outline, 220);
  return px;
}

/** The glassed ground a kinetic impactor leaves, and the heat going out of it. */
const CRATER_GLASS = 0x2a2e38;
const CRATER_GLASS_LIT = 0x3d4350;
const CRATER_EMBER = 0xff6b2c;
const CRATER_SCORCH = 0x1a1712;

/**
 * Baked at a fixed size and scaled to the real splash radius.
 *
 * A seven-tile crater is 448 screen pixels across; baking four cooling steps at
 * that size is a megabyte and a half of texture for one gift. Drawn small and
 * scaled up it stays chunky, which is what the rest of the art is.
 */
export const CRATER_CANVAS = { w: 224, h: 112 };

/**
 * Vitrified ground. Not a nuclear crater — a kinetic one.
 *
 * There is no radiation, no fallout and no lingering hazard here because the
 * simulation has none of those, and a tier that drew them would be implying a
 * mechanic that does not exist. What a rod from orbit actually leaves is glass:
 * ground that was briefly liquid and is now dark and flat, cracked where it
 * cooled unevenly.
 *
 * @param cooled 0 is the moment after impact, with the cracks still bright; 1 is
 *   the permanent state, twenty seconds later, with the heat entirely gone.
 */
export function drawCrater(rng: RNG, cooled = 1): PixelCanvas {
  const px = new PixelCanvas(CRATER_CANVAS.w, CRATER_CANVAS.h);
  const cx = CRATER_CANVAS.w / 2;
  const cy = CRATER_CANVAS.h / 2;
  const rx = cx - 4;
  const ry = cy - 4;

  /*
   * Scorch first and widest, fading outward into ordinary ground.
   *
   * Drawn as three rings of falling alpha rather than a gradient, because the
   * terrain underneath is hard-edged pixel art and a smooth falloff over it
   * reads as a rendering artefact rather than as burnt ground.
   */
  px.fillEllipse(cx, cy, rx, ry, CRATER_SCORCH, 70);
  px.fillEllipse(cx, cy, rx * 0.86, ry * 0.86, CRATER_SCORCH, 120);
  px.fillEllipse(cx, cy, rx * 0.72, ry * 0.72, CRATER_SCORCH, 180);

  // The glass itself: flat, dark, and clearly not terrain.
  px.fillEllipse(cx, cy, rx * 0.58, ry * 0.58, CRATER_GLASS, 245);
  px.fillEllipse(cx - rx * 0.06, cy - ry * 0.08, rx * 0.46, ry * 0.44,
    CRATER_GLASS_LIT, 120);

  /*
   * Cracks, radiating from the centre, lit while the ground is still hot.
   *
   * The only part that animates. It runs once over about twenty seconds and
   * then the crater is a still image for the rest of the match — which is what
   * makes four of them cost nothing.
   */
  const heat = Math.max(0, 1 - cooled);
  const cracks = 11;
  for (let i = 0; i < cracks; i++) {
    const angle = (i / cracks) * Math.PI * 2 + rng.range(-0.12, 0.12);
    const reach = rng.range(0.3, 0.58);
    let x = cx;
    let y = cy;
    const steps = 9;
    for (let step = 1; step <= steps; step++) {
      const t = step / steps;
      const nx = cx + Math.cos(angle) * rx * reach * t + rng.range(-1.6, 1.6);
      const ny = cy + Math.sin(angle) * ry * reach * t + rng.range(-0.8, 0.8);
      // Cools from the outside in: the tips go dark first, the core last.
      const glow = heat * (1 - t * 0.55);
      px.line(x, y, nx, ny, glow > 0.05 ? CRATER_EMBER : CRATER_GLASS_LIT,
        glow > 0.05 ? 90 + 150 * glow : 70);
      x = nx;
      y = ny;
    }
  }

  // A last hot centre while it is still fresh.
  if (heat > 0.02) {
    px.fillEllipse(cx, cy, rx * 0.12, ry * 0.12, CRATER_EMBER, 200 * heat);
  }
  return px;
}

// ---------------------------------------------------------------------------
// Aircraft
// ---------------------------------------------------------------------------

export interface AircraftVisual {
  fuselageLength: number;
  fuselageWidth: number;
  wingSpan: number;
  wingChord: number;
  /** Rotor disc radius, or 0 for fixed-wing. */
  rotor: number;
  tail: boolean;
  /** Draws stubby weapon pylons under the wings. */
  pylons: boolean;
  glow?: number;
  /**
   * Draw a hovering disc of this diameter instead of an aeroplane.
   *
   * A silhouette switch rather than a set of decorations. Everything else in
   * `AircraftVisual` reshapes the same fuselage-and-wings figure, and no amount
   * of reshaping it stops a viewer reading "aircraft" — which for the craft that
   * descends is the one thing it must not read as. So the disc is a different
   * routine and ignores the fuselage and wing fields entirely.
   */
  disc?: number;
}

export const AIRCRAFT_CANVAS = { w: 56, h: 40 };

export function drawAircraft(visual: AircraftVisual, team: Ramp, facing: number): PixelCanvas {
  /*
   * A big disc is a different drawing, not the same one scaled.
   *
   * The lens below works because thirty-six pixels of saucer is legible as a
   * silhouette with a lit rim. At a hundred and thirty it is a grey plate: the
   * extra pixels are all interior, and there is no interior. See `drawUfo`.
   */
  if (visual.disc !== undefined && visual.disc >= UFO_MIN_DISC) return drawUfo(visual);
  if (visual.disc !== undefined) return drawSaucer(visual, team, facing);
  const px = new PixelCanvas(AIRCRAFT_CANVAS.w, AIRCRAFT_CANVAS.h);
  const cx = AIRCRAFT_CANVAS.w / 2;
  const cy = AIRCRAFT_CANVAS.h / 2;
  const { f, r } = isoBasis(facing);
  const centre: Vec2 = { x: cx, y: cy };

  // Wings under the fuselage.
  if (visual.wingSpan > 0) {
    const wing = quad(centre, f, r, visual.wingChord, visual.wingSpan);
    px.fillPolygon(wing, step(team, 2));
    px.fillPolygon(quad(centre, f, r, Math.max(1, visual.wingChord - 3), visual.wingSpan - 2), step(team, 3));
  }

  if (visual.tail) {
    const tailC: Vec2 = { x: cx - f.x * visual.fuselageLength * 0.45, y: cy - f.y * visual.fuselageLength * 0.45 };
    px.fillPolygon(quad(tailC, f, r, 4, visual.wingSpan * 0.4), step(team, 2));
    px.line(tailC.x, tailC.y, tailC.x, tailC.y - 5, step(team, 1));
  }

  if (visual.pylons) {
    for (const side of [-1, 1]) {
      const pxp = cx + r.x * visual.wingSpan * 0.3 * side;
      const pyp = cy + r.y * visual.wingSpan * 0.3 * side;
      px.fillPolygon(quad({ x: pxp, y: pyp + 1 }, f, r, 7, 2), 0x4a5058);
    }
  }

  // Fuselage.
  const body = quad(centre, f, r, visual.fuselageLength, visual.fuselageWidth);
  extrude(px, body, 4, step(team, 2), step(team, 1));
  px.fillPolygon(body, step(team, 4));

  // Canopy toward the nose.
  const canopy = quad(
    { x: cx + f.x * visual.fuselageLength * 0.26, y: cy + f.y * visual.fuselageLength * 0.26 - 1 },
    f, r, visual.fuselageLength * 0.24, visual.fuselageWidth * 0.7,
  );
  px.fillPolygon(canopy, Colors.glassDark);
  px.fillPolygon(
    quad({ x: cx + f.x * visual.fuselageLength * 0.3, y: cy + f.y * visual.fuselageLength * 0.3 - 2 }, f, r, 2, visual.fuselageWidth * 0.4),
    Colors.glassLit, 200,
  );

  if (visual.glow !== undefined) {
    const ex = cx - f.x * visual.fuselageLength * 0.5;
    const ey = cy - f.y * visual.fuselageLength * 0.5;
    px.fillEllipse(ex, ey, 3, 2, visual.glow, 220);
    px.fillEllipse(ex - f.x * 3, ey - f.y * 3, 2, 1, Colors.fireCore, 160);
  }

  px.outline(Colors.outline, 210);
  return px;
}

/**
 * How tall a saucer's rim ellipse is, as a share of its width.
 *
 * Exported because the rotating lights are *not* drawn here — they are a live
 * overlay on the craft itself, and they have to orbit the ring this bakes. Two
 * files agreeing on the same magic number by coincidence is exactly how the
 * lights end up circling a few pixels off the hull. See `AircraftUnit.drawRim`.
 */
export const SAUCER_RIM_RATIO = 0.34;
/** Where the ring sits relative to the hull's centre line, in pixels. */
export const SAUCER_RIM_DROP = 1;

/** Matte pewter hull. Deliberately not a team colour — see `drawSaucer`. */
const SAUCER_HULL = 0x9aa4ae;
const SAUCER_HULL_LIT = 0xc2ccd6;
const SAUCER_HULL_DARK = 0x5e666f;
/** The "unidentified" tell. Baked as a dim band; the live points are drawn over it. */
const SAUCER_RIM = 0xb07cff;
/** Underbelly, and the aperture the plasma comes out of. */
const SAUCER_BELLY = 0x14181c;
const SAUCER_GREEN = 0x57e86b;

/**
 * A disc, not an aeroplane.
 *
 * The whole point of this routine is the silhouette: no wings, no tail, no
 * pylons, no canopy, no exhaust. If any of those come back the craft reads as an
 * aircraft with a paint job, and the tier is selling something that descends out
 * of the sky and is not one.
 *
 * ## Why it is barely team-coloured
 *
 * Every other chassis is painted from its side's ramp, because telling the two
 * armies apart across a 96-tile map is worth more than any individual unit's
 * identity. This one is matte pewter on both sides, with the team colour present
 * only as a tint under the rim band. It is allowed to break that rule because
 * nothing else on the field is a disc — the shape alone says which unit it is,
 * and the shape is what the gift is buying. The rim tint is enough to answer
 * "whose?" for anyone who goes looking.
 *
 * ## Why the facings barely differ
 *
 * A disc looks the same from every direction, which is a feature: the craft
 * hovers and banks rather than turning like an aeroplane. The facing is used
 * only to lean the dome and offset the belly aperture, so it reads as *tilted
 * into its orbit* rather than as a sprite that forgot to rotate.
 */
function drawSaucer(visual: AircraftVisual, team: Ramp, facing: number): PixelCanvas {
  const px = new PixelCanvas(AIRCRAFT_CANVAS.w, AIRCRAFT_CANVAS.h);
  const cx = AIRCRAFT_CANVAS.w / 2;
  const cy = AIRCRAFT_CANVAS.h / 2;
  const { f } = isoBasis(facing);

  const rx = Math.max(6, (visual.disc ?? 24) / 2);
  /*
   * The disc at the game's camera pitch.
   *
   * Not a free parameter. The world is drawn on a 2:1 isometric grid, so
   * anything lying flat projects to an ellipse half as tall as it is wide —
   * see `isoBasis`. Flattened a little past that because the hull is a lens
   * rather than a plate, and because the dome adds height back on top.
   */
  const ry = rx * SAUCER_RIM_RATIO;
  /*
   * Banking, and why it is nearly nothing vertically.
   *
   * The lean exists so the craft reads as *tilted into its orbit* rather than
   * as a sprite that forgot to rotate. A vertical component large enough to see
   * on its own would change the silhouette's height per facing, and a shape
   * that changes height as it turns is the exact thing an aeroplane does.
   */
  const lean = { x: f.x * rx * 0.09, y: f.y * rx * 0.08 };

  /*
   * The underbelly: a *narrower* bulge below the rim, not a second disc.
   *
   * Drawn full width it stacked with the hull into one fat lens — measured at
   * fourteen of twenty rows sitting at full width, which is a blob with a rim
   * painted on it. A saucer's width lives at one height and falls away above
   * and below, and that taper is most of what makes the silhouette read.
   */
  px.fillEllipse(cx, cy + ry * 0.5, rx * 0.72, ry * 0.78, SAUCER_BELLY, 235);
  /*
   * The whole of the team marking, and it lives *inside* the silhouette.
   *
   * Every other chassis is painted from its side's ramp; this one cannot be,
   * because the shape is what the gift buys. Two earlier attempts put the
   * colour on the outside — half the rim ring, then a wash beneath the hull —
   * and both added something to the outline: the first left a stray blue pixel
   * at each pole where the near/far test flips, the second read as a blue dish
   * bolted underneath. A dark tint on the underbelly answers "whose is it?" for
   * anyone who looks and changes the craft's outline by nothing at all.
   */
  px.fillEllipse(cx, cy + ry * 0.5, rx * 0.72, ry * 0.78, step(team, 1), 60);

  // The hull, brightest along the top-left where the rest of the world is lit.
  px.fillEllipse(cx, cy, rx, ry, SAUCER_HULL);
  px.fillEllipse(cx - rx * 0.14, cy - ry * 0.3, rx * 0.78, ry * 0.6, SAUCER_HULL_LIT, 130);
  px.fillEllipse(cx, cy + ry * 0.42, rx * 0.86, ry * 0.34, SAUCER_HULL_DARK, 150);

  /*
   * The rim band the live lights orbit.
   *
   * Baked dim and continuous, so the ring is always present at any zoom — then
   * ten bright points rotate over it at runtime and carry the movement and the
   * health read. Drawn as pixels around the same ellipse the overlay uses, off
   * the same exported ratio, so the two cannot drift apart.
   *
   * Violet all the way round. An earlier version painted the far half in the
   * team colour, which at the two poles — where the near/far test flips — left
   * a single blue pixel either side that read as a rendering fault rather than
   * as a marking.
   */
  const steps = 30;
  for (let i = 0; i < steps; i++) {
    const a = (i / steps) * Math.PI * 2;
    const x = cx + Math.cos(a) * rx;
    const y = cy + Math.sin(a) * ry + SAUCER_RIM_DROP;
    // The lower half of the ring is nearer the camera, so it takes more light.
    px.px(Math.round(x), Math.round(y), SAUCER_RIM, Math.sin(a) > 0 ? 105 : 70);
  }



  // The dome, leaning into the orbit.
  px.fillEllipse(cx + lean.x, cy - ry * 0.72 + lean.y, rx * 0.4, ry * 0.8, SAUCER_HULL_LIT, 235);
  px.fillEllipse(cx + lean.x - 1, cy - ry * 1.0 + lean.y, rx * 0.22, ry * 0.44, 0xdfe6ec, 200);

  /*
   * The aperture the plasma leaves from, offset to whichever side is firing.
   *
   * This is the one detail that ties the craft to ALIEN SQUAD: the same green
   * the troopers' weapons use, on the underside of the thing they came out of.
   */
  const apX = cx - f.x * rx * 0.24;
  const apY = cy + ry * 0.72 - f.y * rx * 0.24;
  px.fillEllipse(apX, apY, rx * 0.15, ry * 0.28, SAUCER_GREEN, 185);
  px.fillEllipse(apX, apY, rx * 0.07, ry * 0.14, 0xdfffe6, 215);

  px.outline(Colors.outline, 210);
  return px;
}

/** Blurred rotor disc; two frames alternate to suggest rotation. */
export function drawRotor(radius: number, frame: number): PixelCanvas {
  const size = radius * 2 + 6;
  const px = new PixelCanvas(size, Math.max(6, radius + 6));
  const cx = size / 2;
  const cy = px.height / 2;

  px.fillEllipse(cx, cy, radius, Math.max(2, radius * 0.32), 0xc8d4dc, 45);
  const phase = frame * Math.PI * 0.5;
  for (let i = 0; i < 2; i++) {
    const a = phase + i * Math.PI;
    px.line(cx, cy, cx + Math.cos(a) * radius, cy + Math.sin(a) * radius * 0.35, 0xdde6ec, 170);
  }
  px.fillEllipse(cx, cy, 2, 1, 0x3a4047);
  return px;
}

/** Soft elliptical drop shadow projected under airborne units. */
export function drawAirShadow(width: number): PixelCanvas {
  const px = new PixelCanvas(width + 4, Math.round(width * 0.5) + 4);
  px.fillEllipse(px.width / 2, px.height / 2, width / 2, width * 0.22, Colors.shadow, 90);
  px.fillEllipse(px.width / 2, px.height / 2, width / 2 - 2, width * 0.16, Colors.shadow, 60);
  return px;
}
