/**
 * Everything the capital ship does, drawn in world space.
 *
 * ## Why a view and not the entity
 *
 * The hull draws itself — it is a sprite at a position, like every other unit.
 * What it *fires* is not: a lance is a column from the sky to a moving point on
 * the ground, a drill is a bore into terrain forty pixels below the hull, and a
 * tractor cone reaches down to a specific victim. None of that belongs inside a
 * `Unit`, and all of it has to sort into the world's layers rather than into the
 * ship's local container.
 *
 * ## Why it works on a page that only watches
 *
 * Nothing here is told what to draw. Everything is read off the ship's state,
 * and the ship's state is on the wire — the beam's phase, its aim, its sweep
 * progress, the drill, the tractor's phase and victim. So the broadcast draws
 * the same lance at the same instant as the page running the war, from four
 * numbers, without a single pixel of the effect crossing the network. Two other
 * things are derived rather than sent for the same reason: the shield ripple
 * (the shield value is replicated, so a page can see it drop) and the
 * point-defence tracers (both pages know where the enemy aircraft are).
 *
 * ## Retro spec
 *
 * Nothing rotates and nothing is soft. The beams are vertical tiled columns, the
 * ground telegraph is a row of tile-shaped chevrons, and everything with an edge
 * is ordered-dithered. See `capitalfx.ts`.
 */
import { Container, Sprite, TilingSprite, type Texture } from 'pixi.js';
import { Layer, TEAMS, TILE_H, type TeamId } from '../core/Config';
import { depthKey, gridToScreen } from '../iso/Iso';
import { CapitalFxSprites, SHADOW_H, SHADOW_W } from '../render/CapitalFxSprites';
import { CapitalSprites, TEAR_H, TEAR_STEPS } from '../render/CapitalSprites';
import {
  BEAM_FRAMES, BEAM_TILE_H, DRILL_FRAMES, DRILL_W, LANCE_W, MARK_FRAMES,
  RIPPLE_FRAMES,
} from '../render/sprites/capitalfx';
import type { Mothership } from '../entities/Mothership';
import type { World } from '../systems/World';

/** Frames a second the beams cycle at. The same chunky rate the hull uses. */
const FX_FPS = 12;
/** Ground chevrons stamped along the coming sweep. */
const MARKS = 9;
/** Ripples kept alive at once, across both ships. */
const MAX_RIPPLES = 6;
/** Falling hull pieces kept at once. */
const MAX_DEBRIS = 24;
/** How long a piece of shed plating takes to reach the ground. */
const DEBRIS_FALL = 1.5;
/**
 * How big a falling hull is drawn, against the 0.8 a flying one uses.
 *
 * Slightly larger, because it is coming toward the camera as well as down and
 * because the last thing a ten-thousand-coin gift does should be the biggest
 * thing on the screen while it does it.
 */
const FALLING_SCALE = 0.95;
/**
 * Puffs a second a falling hull trails, thickening as it goes.
 *
 * Rate rather than a per-frame chance, so a page at thirty frames and a page at
 * sixty lay down the same amount of smoke.
 */
const smokeRate = (fell: number): number => 8 + Math.min(1, fell * 0.25) * 14;
/**
 * The arrival, in seconds: the tear opens, the ship comes through, it closes.
 *
 * Shorter than the nine seconds the ship spends in TRANSLATE_IN, deliberately.
 * The last few of those are systems coming up on a hull that is already there,
 * which is the part that says the ship has *arrived* rather than merely
 * appeared. See `Mothership.paint`.
 */
const TEAR_OPEN = 2;
const TEAR_HOLD = 2.4;
const TEAR_SHUT = 1.6;
/** Arcs a second crawling between the hull and the ground while the beam charges. */
const ARC_RATE = 9;

interface Ripple {
  view: Sprite; frames: readonly Texture[];
  at: number; gx: number; gy: number; z: number;
}
interface Debris {
  view: Sprite; gx: number; gy: number; z: number; vz: number; vx: number; vy: number;
  fell: number;
}

/** One ship's set of effect sprites. Built on first sight, torn down on death. */
class ShipRig {
  readonly shadow: Sprite;
  readonly lance: TilingSprite;
  readonly lanceFoot: Sprite;
  readonly drill: TilingSprite;
  readonly drillMouth: Sprite;
  readonly cone: Sprite;
  readonly marks: Sprite[] = [];
  readonly tear: Sprite;
  /** Seconds since this page first saw the ship. Drives the arrival. */
  seenFor = 0;
  /** Fractional arcs owed, so the rate does not depend on the frame rate. */
  arcOwed = 0;
  /** Shield and hull as they were last frame, for spotting a hit. */
  shield = 0;
  hp = 0;
  stage = 0;

  constructor(
    set: CapitalFxSprites, hull: CapitalSprites, ground: Container, sky: Container,
  ) {
    /*
     * The rip it comes through.
     *
     * The asset existed from the art patch and had never been used, which meant
     * the ship simply blinked into existence at full size: the least impressive
     * way for a ten-thousand-coin gift to turn up. Behind the hull in the sky
     * layer, so the ship emerges *from* it.
     */
    this.tear = new Sprite(hull.tear[0]);
    this.tear.anchor.set(0.5, 0.5);
    this.tear.visible = false;
    sky.addChild(this.tear);

    this.shadow = new Sprite(set.shadow);
    this.shadow.anchor.set(0.5, 0.5);
    this.shadow.visible = false;
    ground.addChild(this.shadow);

    for (let i = 0; i < MARKS; i++) {
      const mark = new Sprite(set.mark[0]);
      mark.anchor.set(0.5, 0.5);
      mark.visible = false;
      this.marks.push(mark);
      ground.addChild(mark);
    }

    this.drillMouth = new Sprite(set.drillMouth[0]);
    this.drillMouth.anchor.set(0.5, 0.72);
    this.drillMouth.visible = false;
    ground.addChild(this.drillMouth);

    this.lanceFoot = new Sprite(set.lanceFoot[0]);
    this.lanceFoot.anchor.set(0.5, 0.5);
    this.lanceFoot.visible = false;
    ground.addChild(this.lanceFoot);

    /*
     * Tiled, not stretched.
     *
     * A beam is the same at every height, so the column is one sixteen-pixel
     * band repeated — which gives an exactly correct lance whether it is
     * reaching two tiles or thirty, with no interpolation anywhere. Scaling a
     * tall baked sprite instead would smear the dither differently at every
     * altitude, and the altitude changes every frame.
     */
    this.lance = new TilingSprite({ texture: set.lance[0], width: LANCE_W, height: 1 });
    this.lance.anchor.set(0.5, 1);
    this.lance.visible = false;
    sky.addChild(this.lance);

    this.drill = new TilingSprite({ texture: set.drill[0], width: DRILL_W, height: 1 });
    this.drill.anchor.set(0.5, 1);
    this.drill.visible = false;
    sky.addChild(this.drill);

    this.cone = new Sprite(set.coneAt(1, 0));
    this.cone.anchor.set(0.5, 0);
    this.cone.visible = false;
    sky.addChild(this.cone);
  }

  hide(): void {
    for (const view of [this.shadow, this.lance, this.lanceFoot, this.drill,
      this.drillMouth, this.cone, this.tear, ...this.marks]) {
      view.visible = false;
    }
  }

  destroy(): void {
    for (const view of [this.shadow, this.lance, this.lanceFoot, this.drill,
      this.drillMouth, this.cone, this.tear, ...this.marks]) {
      view.removeFromParent();
      view.destroy();
    }
  }
}

export class CapitalView {
  readonly ground = new Container();
  readonly sky = new Container();

  /**
   * One pair of texture sets per side, built the first time that side flies.
   *
   * Keyed by team rather than held as a single pair, because both sides can have
   * ships up at once and their lances are different colours. The bakeries below
   * cache on the accent, so a second, third or tenth ship of the same side costs
   * nothing beyond the lookup.
   */
  private readonly sets = new Map<TeamId, { fx: CapitalFxSprites; hull: CapitalSprites }>();
  private readonly rigs = new Map<number, ShipRig>();
  private readonly ripples: Ripple[] = [];
  private readonly debris: Debris[] = [];
  /** Hulls on their way down, one sprite per entry in `World.crashes`. */
  private readonly falling: Sprite[] = [];
  /** Wrecks already on the ground. Built once each and never removed. */
  private readonly wrecks: Sprite[] = [];
  private smokeOwed = 0;
  private clock = 0;

  constructor(private readonly world: World) {
    this.ground.eventMode = 'none';
    this.sky.eventMode = 'none';
    /*
     * Ground effects go under the entities and beams go over them.
     *
     * A telegraph chevron has to be *under* the men standing on the tile it is
     * warning about — the whole point is watching them walk into it — and a
     * column of light coming out of the sky has to be over everything, because
     * that is where it is coming from.
     */
    world.shadowLayer.addChild(this.ground);
    world.skyLayer.addChild(this.sky);
  }

  update(dt: number): void {
    this.clock += dt;
    const ships = this.world.capitalShips();
    this.drawWrecks(dt);

    const live = new Set<number>();
    for (const ship of ships) {
      live.add(ship.id);
      const set = this.setFor(ship.team);
      let rig = this.rigs.get(ship.id);
      if (!rig) {
        rig = new ShipRig(set.fx, set.hull, this.ground, this.sky);
        rig.shield = ship.shield;
        rig.hp = ship.hp;
        rig.stage = ship.damageStage;
        this.rigs.set(ship.id, rig);
      }
      rig.seenFor += dt;
      this.drawShip(ship, rig, set.fx, set.hull, dt);
    }
    for (const [id, rig] of this.rigs) {
      if (live.has(id)) continue;
      rig.destroy();
      this.rigs.delete(id);
    }

    this.advanceRipples(dt);
    this.advanceDebris(dt);
  }

  /** This side's textures, baked the first time that side puts a ship up. */
  private setFor(team: TeamId): { fx: CapitalFxSprites; hull: CapitalSprites } {
    const held = this.sets.get(team);
    if (held) return held;
    const accent = TEAMS[team].accent;
    const built = {
      fx: CapitalFxSprites.bake(this.world.seed, accent),
      hull: CapitalSprites.bake(this.world.seed, accent),
    };
    this.sets.set(team, built);
    return built;
  }

  private frame(rate = FX_FPS): number { return Math.floor(this.clock * rate); }

  private drawShip(
    ship: Mothership, rig: ShipRig, set: CapitalFxSprites, hull: CapitalSprites,
    dt: number,
  ): void {
    const ops = ship.ops;
    rig.hide();
    if (!ship.alive) return;

    const hullAt = gridToScreen(ship.gx, ship.gy, ship.groundElevation + ship.z);
    const groundAt = gridToScreen(ship.gx, ship.gy, ship.groundElevation);

    // --- The arrival ---------------------------------------------------------
    if (ops.state === 'translate-in') this.drawArrival(rig, hull, hullAt);

    // --- The shadow ----------------------------------------------------------
    rig.shadow.visible = true;
    rig.shadow.position.set(Math.round(groundAt.x), Math.round(groundAt.y));
    // Bigger and fainter the higher it sits, exactly as a real one behaves.
    const lift = 1 + ship.z / 90;
    rig.shadow.width = SHADOW_W * lift;
    rig.shadow.height = SHADOW_H * lift;
    rig.shadow.alpha = ship.isDisabled ? 0.35 : 0.62;
    rig.shadow.zIndex = depthKey(ship.gx, ship.gy, Layer.Shadow);

    this.watchDamage(ship, rig, set);

    // --- The prime beam ------------------------------------------------------
    if (ops.beamPhase === 'charge' || ops.beamPhase === 'traverse') {
      this.drawTelegraph(ops, rig, set, ops.beamPhase === 'charge');
    } else if (ops.beamPhase === 'sweep') {
      this.drawLance(ship, rig, set, hullAt);
    }

    // --- The harvest drill ---------------------------------------------------
    if (ops.drilling) {
      const bore = this.frame(DRILL_FRAMES) % DRILL_FRAMES;
      rig.drill.texture = set.drill[bore];
      rig.drill.visible = true;
      rig.drill.width = DRILL_W;
      rig.drill.height = Math.max(BEAM_TILE_H, hullAt.y - groundAt.y + 6);
      rig.drill.position.set(Math.round(hullAt.x), Math.round(groundAt.y + 4));
      rig.drill.zIndex = depthKey(ship.gx, ship.gy, Layer.Air, 60);
      rig.drillMouth.texture = set.drillMouth[bore];
      rig.drillMouth.visible = true;
      rig.drillMouth.position.set(Math.round(groundAt.x), Math.round(groundAt.y));
      rig.drillMouth.zIndex = depthKey(ship.gx, ship.gy, Layer.Shadow, 1);
    }

    // --- Lightning, while the coils fill -------------------------------------
    /*
     * Arcs crawling between the ship and the ground below it.
     *
     * Built out of the tracer the whole game already uses rather than a new
     * effect, because a tracer is exactly the right thing: a hard bright line
     * with a short life, drawn between two points. A handful a second for the
     * three seconds of the charge, landing on random ground under the hull, and
     * the sky beneath a charging capital ship crackles.
     */
    if (ops.beamPhase === 'charge') {
      rig.arcOwed += dt * ARC_RATE;
      while (rig.arcOwed >= 1) {
        rig.arcOwed -= 1;
        const tx = ship.gx + (Math.random() - 0.5) * 9;
        const ty = ship.gy + (Math.random() - 0.5) * 9;
        this.world.effects.spawnTracer(
          ship.gx + (Math.random() - 0.5) * 4, ship.gy + (Math.random() - 0.5) * 3,
          ship.groundElevation + ship.z - 2,
          tx, ty, this.world.map.elevationAt(tx | 0, ty | 0),
          false, 0xa8ffc0,
        );
      }
    } else {
      rig.arcOwed = 0;
    }

    // --- The tractor beam ----------------------------------------------------
    const held = ops.tractorTarget;
    if (held && held.alive && ops.tractorPhase !== 'idle') {
      const grip = ops.tractorPhase === 'mark' ? 0.35 : 1;
      const victimAt = gridToScreen(held.centreX, held.centreY,
        held.groundElevation + held.z);
      const drop = Math.max(20, victimAt.y - hullAt.y);
      rig.cone.texture = set.coneAt(grip, this.frame() % BEAM_FRAMES);
      rig.cone.visible = true;
      rig.cone.position.set(Math.round(hullAt.x), Math.round(hullAt.y + 10));
      rig.cone.height = drop;
      rig.cone.alpha = ops.tractorPhase === 'mark' ? 0.55 : 1;
      rig.cone.zIndex = depthKey(ship.gx, ship.gy, Layer.Air, 40);
    }
  }

  /**
   * The violet rip it comes through.
   *
   * Opens over two seconds, holds while the hull emerges, and closes behind it.
   * The ship's own fade lives on the hull (see `Mothership.paint`), so the two
   * have to run off the same clock: this one counts from the frame the page
   * first saw the ship and that one counts from the frame it was constructed,
   * which are the same frame on every page.
   */
  private drawArrival(
    rig: ShipRig, hull: CapitalSprites, hullAt: { x: number; y: number },
  ): void {
    const t = rig.seenFor;
    if (t > TEAR_OPEN + TEAR_HOLD + TEAR_SHUT) return;
    const open = t < TEAR_OPEN ? t / TEAR_OPEN
      : t < TEAR_OPEN + TEAR_HOLD ? 1
        : 1 - (t - TEAR_OPEN - TEAR_HOLD) / TEAR_SHUT;
    const step = Math.max(0, Math.min(TEAR_STEPS - 1,
      Math.round(open * (TEAR_STEPS - 1))));
    rig.tear.texture = hull.tear[step];
    rig.tear.visible = true;
    rig.tear.position.set(Math.round(hullAt.x), Math.round(hullAt.y));
    // Tall enough to swallow the hull, and it grows as the rip widens.
    rig.tear.height = TEAR_H * (1.1 + open * 0.5);
    rig.tear.width = 40 * (0.6 + open * 0.9);
    rig.tear.alpha = Math.max(0, Math.min(1, open * 1.4));
    rig.tear.zIndex = 0;
  }

  /**
   * The ground line, for the whole charge.
   *
   * Nine chevrons along the sweep the lance is about to make, blinking, so both
   * sides can read where it is going to land. Stamped on tile centres rather
   * than drawn as a line: a grid draws a line by lighting the squares it passes
   * through, and anything else has to rotate.
   */
  private drawTelegraph(
    ops: Mothership['ops'], rig: ShipRig, set: CapitalFxSprites, charging: boolean,
  ): void {
    const frame = this.frame(charging ? MARK_FRAMES * 2 : MARK_FRAMES) % MARK_FRAMES;
    for (let i = 0; i < MARKS; i++) {
      const at = ops.lancePoint(i / (MARKS - 1));
      const mark = rig.marks[i];
      const ground = gridToScreen(at.gx, at.gy,
        this.world.map.elevationAt(at.gx | 0, at.gy | 0));
      mark.texture = set.mark[frame];
      mark.visible = true;
      // Faint while the mount is still traversing; hard once the coils light.
      mark.alpha = charging ? 1 : 0.4;
      mark.position.set(Math.round(ground.x), Math.round(ground.y + TILE_H / 2));
      mark.zIndex = depthKey(at.gx, at.gy, Layer.Shadow, 2);
    }
  }

  /** The lance itself, from the beam mount to wherever it has swept to. */
  private drawLance(
    ship: Mothership, rig: ShipRig, set: CapitalFxSprites,
    hullAt: { x: number; y: number },
  ): void {
    const at = ship.ops.lancePoint();
    const ground = gridToScreen(at.gx, at.gy,
      this.world.map.elevationAt(at.gx | 0, at.gy | 0));
    const cycle = this.frame() % BEAM_FRAMES;

    /*
     * The column is vertical even though the beam is not.
     *
     * A lance that leans over to meet a point off to one side would have to be
     * rotated, and rotation is the one thing this project's art cannot do. So
     * the column stands over the point it is hitting, and the *mount* on the
     * hull is what points at it — which is also why the mount has seven baked
     * traverse positions. At this scale the eye reads the pair as one weapon.
     */
    rig.lance.texture = set.lance[cycle];
    rig.lance.visible = true;
    rig.lance.width = LANCE_W;
    rig.lance.height = Math.max(BEAM_TILE_H, ground.y - hullAt.y + 8);
    rig.lance.position.set(Math.round(ground.x), Math.round(ground.y + 4));
    rig.lance.zIndex = depthKey(at.gx, at.gy, Layer.Air, 80);

    rig.lanceFoot.texture = set.lanceFoot[cycle];
    rig.lanceFoot.visible = true;
    rig.lanceFoot.position.set(Math.round(ground.x), Math.round(ground.y + TILE_H / 2));
    rig.lanceFoot.zIndex = depthKey(at.gx, at.gy, Layer.Shadow, 3);
  }

  /**
   * Notice the ship being hurt, without being told.
   *
   * The shield and the hull are both replicated, so a page can see them drop and
   * play the right thing: a hexagonal ripple over the hull while the shield is
   * holding, sparks and shed plating once it is not. Deriving it means the
   * broadcast reacts on the same frame as the page running the war, for nothing
   * on the wire — and it means a hit that happened between two snapshots still
   * gets its ripple, because the *value* is what changed.
   */
  private watchDamage(ship: Mothership, rig: ShipRig, set: CapitalFxSprites): void {
    if (ship.shield < rig.shield - 1) {
      this.addRipple(ship, set);
    } else if (ship.hp < rig.hp - 1) {
      this.world.effects.spawnImpactSpark(
        ship.gx + (Math.random() - 0.5) * 3,
        ship.gy + (Math.random() - 0.5) * 2,
        ship.groundElevation + ship.z, 0xffb060,
      );
    }
    rig.shield = ship.shield;
    rig.hp = ship.hp;

    /*
     * Damage becomes terrain.
     *
     * Each stage the hull loses sheds plating, which falls, burns where it
     * lands, and stays there. It is the cheapest possible version of "the ground
     * below it fills with pieces of it" and it does the whole job: the wreckage
     * under a dying capital ship is the record of how it died.
     */
    if (ship.damageStage > rig.stage) {
      for (let i = 0; i < 4 + ship.damageStage * 2; i++) this.shed(ship, set);
      rig.stage = ship.damageStage;
    }
  }

  private addRipple(ship: Mothership, set: CapitalFxSprites): void {
    // The ripple keeps its own frames: it outlives the frame it was raised on,
    // and by the time it finishes the ship that took the hit may be gone.

    if (this.ripples.length >= MAX_RIPPLES) {
      const oldest = this.ripples.shift();
      oldest?.view.removeFromParent();
      oldest?.view.destroy();
    }
    const view = new Sprite(set.ripple[0]);
    view.anchor.set(0.5, 0.5);
    this.sky.addChild(view);
    this.ripples.push({
      view,
      frames: set.ripple,
      at: 0,
      // Somewhere on the hull rather than dead centre: a shield takes hits
      // where the rounds arrive, and always flashing the middle looks scripted.
      gx: ship.gx + (Math.random() - 0.5) * 5,
      gy: ship.gy + (Math.random() - 0.5) * 3,
      z: ship.groundElevation + ship.z,
    });
  }

  private advanceRipples(dt: number): void {
    for (let i = this.ripples.length - 1; i >= 0; i--) {
      const ripple = this.ripples[i];
      ripple.at += dt;
      const step = Math.floor(ripple.at * 18);
      if (step >= RIPPLE_FRAMES) {
        ripple.view.removeFromParent();
        ripple.view.destroy();
        this.ripples.splice(i, 1);
        continue;
      }
      ripple.view.texture = ripple.frames[step];
      const at = gridToScreen(ripple.gx, ripple.gy, ripple.z);
      ripple.view.position.set(Math.round(at.x), Math.round(at.y));
      ripple.view.zIndex = depthKey(ripple.gx, ripple.gy, Layer.Air, 90);
    }
  }

  private shed(ship: Mothership, set: CapitalFxSprites): void {
    if (this.debris.length >= MAX_DEBRIS) {
      const oldest = this.debris.shift();
      oldest?.view.removeFromParent();
      oldest?.view.destroy();
    }
    const view = new Sprite(set.debris[(Math.random() * set.debris.length) | 0]);
    view.anchor.set(0.5, 0.5);
    this.sky.addChild(view);
    this.debris.push({
      view,
      gx: ship.gx + (Math.random() - 0.5) * 6,
      gy: ship.gy + (Math.random() - 0.5) * 4,
      z: ship.z,
      vz: -2 - Math.random() * 3,
      vx: (Math.random() - 0.5) * 1.2,
      vy: (Math.random() - 0.5) * 1.2,
      fell: 0,
    });
  }

  private advanceDebris(dt: number): void {
    for (let i = this.debris.length - 1; i >= 0; i--) {
      const piece = this.debris[i];
      piece.fell += dt;
      piece.vz -= 26 * dt;
      piece.z += piece.vz * dt;
      piece.gx += piece.vx * dt;
      piece.gy += piece.vy * dt;

      if (piece.z <= 0 || piece.fell > DEBRIS_FALL * 4) {
        /*
         * It lands, burns, and stops being this view's problem.
         *
         * The wreck is handed to the particle system and a scorch is written
         * into the terrain, so the mark outlives the sprite — a piece of hull
         * that vanished when its animation finished would leave the ground
         * exactly as it found it, which is the failure the whole marks system
         * exists to prevent.
         */
        this.world.effects.spawnWreckSmoke(piece.gx, piece.gy, 0);
        this.world.scorchGround(piece.gx, piece.gy, 1);
        piece.view.removeFromParent();
        piece.view.destroy();
        this.debris.splice(i, 1);
        continue;
      }
      const at = gridToScreen(piece.gx, piece.gy, piece.z);
      piece.view.position.set(Math.round(at.x), Math.round(at.y));
      piece.view.zIndex = depthKey(piece.gx, piece.gy, Layer.Air, 20);
    }
  }

  /**
   * The hulls still falling, and the ones that have finished.
   *
   * Both read straight off the world — see `World.downCapital` — so a page that
   * only watches draws the same fall at the same moment from the same four
   * numbers, and the wreck ends up on the same tile.
   */
  private drawWrecks(dt: number): void {
    const world = this.world;

    // --- Falling ------------------------------------------------------------
    for (let i = 0; i < Math.max(this.falling.length, world.crashes.length); i++) {
      const crash = world.crashes[i];
      let view = this.falling[i];
      if (!crash) {
        if (view) view.visible = false;
        continue;
      }
      const set = this.setFor(crash.team);
      if (!view) {
        view = new Sprite(set.hull.hull);
        // Centred on the hull, so it lists about its own middle rather than
        // swinging around its bow like a pendulum.
        view.anchor.set(0.5, 0.5);
        view.scale.set(FALLING_SCALE);
        this.sky.addChild(view);
        this.falling[i] = view;
      }
      view.texture = set.hull.hull;
      view.visible = true;
      const at = gridToScreen(crash.gx, crash.gy, Math.max(0, crash.z));
      view.position.set(Math.round(at.x), Math.round(at.y));
      /*
       * It lists, it does not tumble.
       *
       * A full roll would need the sprite spun through arbitrary angles, and a
       * two-hundred-pixel hand-drawn hull rotated forty degrees is a smear —
       * the one thing this project's art cannot do. A bounded list, growing as
       * it falls, reads as a ship going over without ever leaving the range
       * where nearest-neighbour still looks deliberate.
       */
      view.rotation = 0.18 + Math.sin(crash.spin) * 0.42;
      view.zIndex = depthKey(crash.gx, crash.gy, Layer.Air, 70);
      // Trailing smoke, thickening as it goes.
      this.smokeOwed += smokeRate(crash.fell) * dt;
      while (this.smokeOwed >= 1) {
        this.smokeOwed -= 1;
        world.effects.spawnSmoke(
          crash.gx + Math.random() * 2 - 1, crash.gy + Math.random() * 2 - 1,
          Math.max(0, crash.z), 1.6,
        );
      }
    }
    if (this.falling.length > world.crashes.length) {
      for (let i = world.crashes.length; i < this.falling.length; i++) {
        this.falling[i].visible = false;
      }
    }

    // --- Landed -------------------------------------------------------------
    for (let i = this.wrecks.length; i < world.derelicts.length; i++) {
      const grave = world.derelicts[i];
      const set = this.setFor(grave.team);
      const view = new Sprite(
        set.fx.derelict[Math.abs(grave.variant) % set.fx.derelict.length],
      );
      view.anchor.set(0.5, 0.62);
      const at = gridToScreen(grave.gx, grave.gy,
        world.map.elevationAt(grave.gx | 0, grave.gy | 0));
      view.position.set(Math.round(at.x), Math.round(at.y));
      /*
       * On the ground layer, under the men walking over it.
       *
       * The same call the craters made and for the same reason: this is flat
       * ground now, so troops must walk *over* it rather than disappear behind
       * it, and anything that sorted with entities would flicker in front of the
       * people standing on it.
       */
      view.zIndex = depthKey(grave.gx, grave.gy, Layer.Shadow, 4);
      this.ground.addChild(view);
      this.wrecks.push(view);
    }
  }

  /** Which side's ships are on the board, for the panel's ordering. */
  teamsFlying(): TeamId[] {
    return this.world.capitalShips().map((s) => s.team);
  }

  destroy(): void {
    for (const view of [...this.falling, ...this.wrecks]) {
      view.removeFromParent();
      view.destroy();
    }
    this.falling.length = 0;
    this.wrecks.length = 0;
    for (const rig of this.rigs.values()) rig.destroy();
    this.rigs.clear();
    for (const ripple of this.ripples) { ripple.view.removeFromParent(); ripple.view.destroy(); }
    for (const piece of this.debris) { piece.view.removeFromParent(); piece.view.destroy(); }
    this.ripples.length = 0;
    this.debris.length = 0;
    this.ground.removeFromParent();
    this.sky.removeFromParent();
  }
}
