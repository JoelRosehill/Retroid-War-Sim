/**
 * What a fallen Colossus leaves behind, and why it can never matter.
 *
 * The 7,000-coin tier owns a purpose-built chassis and a matching named statue.
 * The landmark buys permanence, not a hidden combat advantage: it has no
 * health, collision, cover or pathing influence. A Road Titan clears;
 * a Colossus sets where it fell with its owner's name for the rest of the match.
 *
 * ## Why a monument is not an entity
 *
 * This is the whole safety argument, and it is structural rather than a list of
 * rules somebody has to keep obeying. A monument is a {@link Sortable} — a view
 * and a depth key — and nothing else. It is not in `units`, not in `structures`,
 * not in the spatial hash, not on the nav grid, and not in any targeting list.
 * So it *cannot* be shot, blocked on, pathed around, captured, repaired,
 * salvaged, or seen by an AI, because there is no code path that could reach it
 * to try. The instant a monument affects gameplay this gift becomes a
 * 7,000-coin balance change wearing a cosmetic hat, and the way to guarantee
 * that never happens is to make it a thing the simulation has no handle on.
 *
 * ## The cap, and what happens past it
 *
 * Eight stand at once. A ninth does not accumulate and does not silently
 * replace the newest — the *oldest* degrades to nothing, which is the same
 * thing as the ordinary wreck it would otherwise have been. That is logged
 * rather than hidden, because a gift that promised a permanent landmark and
 * then quietly removed one should say so.
 *
 * ## The inscription is never estimated
 *
 * Time on field and kills come from the machine's own hero record — the same
 * numbers the live readout showed while it was alive. A titan that fell during
 * boot-up with nothing to its name gets a plate that says exactly that. An
 * embarrassing plate is still an honest plate, and it is more memorable than a
 * flattering one.
 */
import { Container } from 'pixi.js';
import type { TeamId } from '../core/Config';
import { stencilText } from '../render/Stencil';

/**
 * Monuments standing at once, across both sides.
 *
 * Eight is enough that a long match with several TITAN gifts leaves a genuinely
 * marked battlefield, and few enough that the map does not become a graveyard
 * that hides the war being fought over it.
 */
export const MAX_MONUMENTS = 8;

/**
 * Craters standing at once.
 *
 * Fewer than monuments because a crater is seven tiles of glassed ground and
 * four of them already reshape how the map reads. Past the cap the oldest fades
 * to an ordinary scorch decal, which is what that ground would have had anyway.
 */
export const MAX_CRATERS = 4;

/**
 * What kind of mark this is.
 *
 * The two share everything that matters — non-colliding, inscribed, capped,
 * permanent for the match — and differ only in what is drawn and what the plate
 * says. Keeping them one system means the rules that make a landmark safe are
 * written once; a second copy would be a second place for a landmark to
 * accidentally acquire a hitbox.
 */
export type LandmarkKind = 'titan' | 'crater';

/** One permanent mark on the battlefield, as it will stand for the match. */
export interface MonumentRecord {
  /** Which mesh and which inscription. See {@link LandmarkKind}. */
  readonly kind: LandmarkKind;
  /** Stable across the wire, so a replicating page can match what it already has. */
  readonly id: number;
  readonly team: TeamId;
  readonly gx: number;
  readonly gy: number;
  /** Screen-space heading it fell on, so the silhouette lies the same way everywhere. */
  readonly facing: number;
  readonly donor: string;
  /** Which of this donor's machines it was: 1 becomes `-01`. */
  readonly serial: number;
  /** Seconds it stood on the field. Recorded, never estimated. */
  readonly stoodFor: number;
  readonly kills: number;
  /** Simulation seconds at which it fell — the moment the setting began. */
  readonly fellAt: number;
}

/** A monument that has been placed, with the display object drawn for it. */
export interface StandingMonument extends MonumentRecord {
  readonly view: Container;
  depth: number;
  visible: boolean;
}

export class Monuments {
  private readonly standing: StandingMonument[] = [];
  private nextId = 1;
  /** How many may stand at once. Per instance: titans keep eight, craters four. */
  private readonly cap: number;
  /** Monuments that had to be given up to the cap. Reported, not hidden. */
  private degraded = 0;

  /**
   * @param onRetire called before a monument's view is destroyed, so the owner
   *   can drop whatever it registered for it.
   *
   *   Not optional in spirit. A monument's view is added to the world's depth
   *   sort list, and destroying the view without removing that entry leaves the
   *   sorter walking a dead display object — which surfaces as a Pixi crash in
   *   `structureDidChange` on the next frame and takes the whole renderer with
   *   it. Retiring is the half of the lifecycle that is easy to forget, so it
   *   is a constructor argument rather than something a caller may or may not
   *   remember to do.
   */
  constructor(
    private readonly onRetire: (monument: StandingMonument) => void = () => {},
    cap: number = MAX_MONUMENTS,
  ) {
    this.cap = Math.max(1, cap);
  }

  /**
   * Set a monument where a titan fell.
   *
   * @param build makes the display object. Injected rather than imported so
   *   this system holds no opinion about rendering and can be constructed in a
   *   headless probe, where the assertion that matters is about the cap and the
   *   inscription rather than about pixels.
   * @returns the monument, or null if the record was refused.
   */
  set(
    record: Omit<MonumentRecord, 'id'> & { id?: number },
    build: (record: MonumentRecord) => Container,
  ): StandingMonument | null {
    const id = record.id ?? this.nextId++;
    // Idempotent: a replicating page applies the same snapshot repeatedly, and
    // a monument that appeared twice would be two statues in one place.
    const existing = this.standing.find((m) => m.id === id);
    if (existing) return existing;
    if (record.id !== undefined) this.nextId = Math.max(this.nextId, record.id + 1);

    const full: MonumentRecord = { ...record, id };
    const monument: StandingMonument = {
      ...full,
      view: build(full),
      depth: 0,
      visible: true,
    };
    this.standing.push(monument);

    /*
     * Past the cap, the oldest goes.
     *
     * Oldest rather than newest because the newest is the one somebody is
     * watching right now — a gift whose monument vanished as it was being set
     * would be the worst possible version of this. The one that goes has
     * already stood for a long time and reverts to what an ordinary wreck would
     * have left: nothing.
     */
    while (this.standing.length > this.cap) {
      const oldest = this.standing.shift();
      if (!oldest) break;
      this.retire(oldest);
      this.degraded++;
    }
    return monument;
  }

  /** Every monument standing, oldest first. */
  get list(): readonly StandingMonument[] { return this.standing; }

  /** How many were given up to the cap this match. For the honest close-out. */
  get lost(): number { return this.degraded; }

  /** Monuments belonging to one side. */
  countFor(team: TeamId): number {
    let n = 0;
    for (const monument of this.standing) if (monument.team === team) n++;
    return n;
  }

  /**
   * The nearest clear ground for a new monument, given the ones already up.
   *
   * Two titans that fall on the same spot must read as two silhouettes rather
   * than one merged mess, so a new one nudges off any existing plinth. It is a
   * *presentation* offset only — it moves a statue, never a unit, and the
   * inscription still records where the machine actually died.
   */
  clearGround(gx: number, gy: number, spacing = 2.2): { gx: number; gy: number } {
    let x = gx;
    let y = gy;
    for (let attempt = 0; attempt < 8; attempt++) {
      const clash = this.standing.find(
        (m) => Math.hypot(m.gx - x, m.gy - y) < spacing,
      );
      if (!clash) break;
      /*
       * Pushed directly away from whatever it landed on, so the two plinths sit
       * side by side rather than the newcomer wandering somewhere unrelated.
       *
       * The degenerate case is the one that actually happens: two machines of
       * the same lance dying on the same tile gives a zero-length vector, and
       * dividing by a fallback of 1 then pushes it exactly nowhere — measured
       * as two monuments 0.00 tiles apart, which is the merged silhouette this
       * function exists to prevent. When there is no direction to push in, one
       * is chosen — fanned by attempt and by how many are already up, so a
       * third and fourth land somewhere new rather than all on the same side.
       */
      const dx = x - clash.gx;
      const dy = y - clash.gy;
      const length = Math.hypot(dx, dy);
      let ux = dx / length;
      let uy = dy / length;
      if (!(length > 1e-6)) {
        const angle = (attempt + this.standing.length) * 2.399963;
        ux = Math.cos(angle);
        uy = Math.sin(angle);
      }
      x = clash.gx + ux * spacing;
      y = clash.gy + uy * spacing;
    }
    return { gx: x, gy: y };
  }

  /** A new match starts with an unmarked battlefield. */
  clear(): void {
    for (const monument of this.standing) this.retire(monument);
    this.standing.length = 0;
    this.degraded = 0;
    this.nextId = 1;
  }

  /** Tell the owner first, then take the display object down. */
  private retire(monument: StandingMonument): void {
    this.onRetire(monument);
    monument.view.removeFromParent();
    monument.view.destroy({ children: true });
  }
}

/**
 * The two lines on the plate.
 *
 * Split out so the probe can assert the exact strings — the wording is as much
 * the product here as the statue is. `STOOD` is deliberately not `SURVIVED`,
 * `LASTED` or anything that implies the machine came through; it did not, which
 * is the entire reason there is a plate.
 *
 * The name line runs through {@link stencilText}, so the plate inherits the
 * sanitisation, truncation and fallback that the named-unit plates already
 * established rather than growing a second, subtly different set of rules for
 * the same donor names.
 *
 * Both lines are restricted to the stencil alphabet — `A-Z`, `0-9`, `-`, `.`
 * and space — because that is what the 3x5 font can actually draw. A middle dot
 * would silently vanish and leave `STOOD 4M 12S  23 KILLS` with a hole in it.
 */
export function inscription(record: MonumentRecord): [string, string] {
  if (record.kind === 'crater') {
    /*
     * A crater's plate reports one number and does not dress it up.
     *
     * `KILLED` rather than `DESTROYED` or `ERASED`, and the real count — a
     * 25,999-coin strike that caught nobody says `0 KILLED`. An expensive whiff
     * is a genuine outcome and massaging it is exactly the habit this whole
     * pass has been undoing.
     */
    return [
      // The donor's name first, as on the monuments. `ORBITAL PATRON` put the
      // weapon ahead of the person who paid for it, and the name is the thing
      // they bought a permanent place on the map for.
      stencilText(record.donor, record.serial),
      `${Math.max(0, record.kills)} KILLED`,
    ];
  }
  const total = Math.max(0, Math.floor(record.stoodFor));
  const minutes = Math.floor(total / 60);
  const seconds = String(total % 60).padStart(2, '0');
  return [
    stencilText(record.donor, record.serial),
    `STOOD ${minutes}M ${seconds}S  ${Math.max(0, record.kills)} KILLS`,
  ];
}
