/**
 * The apocalypse, on the screen rather than on the map.
 *
 * The emergency broadcast card, the white-out, the falling ash, the CRT
 * intensification, the NO SIGNAL flicker and the NO RESULT card. Everything
 * drawn in world space — the warhead, the ring, the mushroom, the shadows — is
 * `WorldEndView`.
 *
 * ## The most dangerous half second in the product
 *
 * The flash is the single highest photosensitivity risk anywhere in this game,
 * so the rules around it are hard rather than stylistic:
 *
 * * It ramps **in** over at least 120ms and **out** over at least 380ms. The
 *   shape lives in `flashAt`; this file only paints it.
 * * Peak luminance is capped below full white by {@link FLASH_PEAK}. A true
 *   0xffffff at alpha 1 across a full screen is the worst case, and it buys
 *   nothing — a viewer cannot tell 88% from 100% at that duration.
 * * It happens **once** in the sequence. Nothing here repeats, and nothing else
 *   in the file may oscillate faster than about four hertz.
 * * Under reduced motion it is not a white-out at all: the screen desaturates
 *   and a contained bloom sits over the epicentre instead. The event still
 *   happens, it simply stops being a strobe risk.
 *
 * ## Readable without the colours, and without the picture
 *
 * The countdown, the alert and the result card are high-contrast text that does
 * not depend on the hazard bars or the glitch to be legible — the corruption is
 * drawn *behind* them, never over them. And the audio carries the whole sequence
 * for anyone who cannot see it well: the siren rising, the silence at 00:01, the
 * boom arriving late, the geiger clicks. None of those is decorative.
 */
import { Container, Graphics, Sprite, Text, TextStyle, TilingSprite } from 'pixi.js';
import { Apocalypse, Colors } from '../render/Palette';
import { ApocalypseSprites } from '../render/ApocalypseSprites';
import {
  AFTERMATH_AT, DESCENT_AT, FLASH_AT, PULLOUT_AT, RESULT_AT, SEQUENCE_SECONDS,
  type WorldEndRun,
} from '../systems/WorldEnd';

/**
 * How white the white-out is allowed to get.
 *
 * Not a taste decision. See the header.
 */
const FLASH_PEAK = 0.88;

/** Seconds the hazard bars take to slide in from both edges. */
const BAR_SLIDE = 0.45;

function terminal(size: number, color: number, weight: 'normal' | 'bold' = 'bold'): TextStyle {
  return new TextStyle({
    fontFamily: 'monospace',
    fontSize: size,
    fontWeight: weight,
    fill: color,
    letterSpacing: 2,
    align: 'center',
  });
}

function reducedMotion(): boolean {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export class WorldEndOverlay {
  readonly container = new Container();

  private readonly corruption = new Graphics();
  private readonly barTop: TilingSprite;
  private readonly barBottom: TilingSprite;
  private readonly trefoil = new Sprite();
  private readonly alert: Text;
  private readonly countdown: Text;
  private readonly flash = new Graphics();
  private readonly fallout: TilingSprite;
  private readonly scanlines = new Graphics();
  private readonly noSignal: Text;
  private readonly result: Text;
  private readonly credit: Text;
  /** The between-matches countdown. Owned by nothing else — see the note below. */
  private readonly nextWorld: Text;
  private readonly resultFrame = new Graphics();

  private width = 1920;
  private height = 1080;
  private runId = 0;
  private glitchClock = 0;
  private glitchFrame = 0;
  private falloutDrift = 0;
  private readonly gentle = reducedMotion();

  constructor(sprites: ApocalypseSprites) {
    this.container.eventMode = 'none';
    this.container.visible = false;

    this.barTop = new TilingSprite({ texture: sprites.hazard, width: 64, height: 16 });
    this.barBottom = new TilingSprite({ texture: sprites.hazard, width: 64, height: 16 });
    this.fallout = new TilingSprite({ texture: sprites.fallout, width: 64, height: 64 });
    this.fallout.alpha = 0;

    this.trefoil.texture = sprites.trefoil;
    this.trefoil.anchor.set(0.5, 0.5);
    this.trefoil.alpha = 0;

    this.alert = new Text({ text: '', style: terminal(22, Apocalypse.hazard) });
    this.alert.anchor.set(0.5, 0.5);
    this.countdown = new Text({ text: '', style: terminal(46, 0xffffff) });
    this.countdown.anchor.set(0.5, 0.5);
    this.noSignal = new Text({ text: 'NO SIGNAL', style: terminal(28, Apocalypse.ash) });
    this.noSignal.anchor.set(0.5, 0.5);
    this.noSignal.alpha = 0;
    this.result = new Text({ text: '', style: terminal(30, 0xffffff) });
    this.result.anchor.set(0.5, 0.5);
    this.result.alpha = 0;
    /*
     * The donor's name, on screen for the whole aftermath.
     *
     * Not only on the result card at the very end. Somebody spent 25,999 coins
     * to do this and the twenty-six seconds of dead world afterwards are the
     * part everyone is looking at — leaving their name off it until the last
     * three seconds is the difference between being credited and being thanked.
     */
    this.credit = new Text({ text: '', style: terminal(18, Apocalypse.ashPale) });
    this.credit.anchor.set(0.5, 0.5);
    this.credit.alpha = 0;
    this.nextWorld = new Text({ text: '', style: terminal(20, Apocalypse.ashPale) });
    this.nextWorld.anchor.set(0.5, 0.5);
    this.nextWorld.visible = false;

    this.container.addChild(
      this.corruption,
      this.fallout,
      this.scanlines,
      this.trefoil,
      this.barTop,
      this.barBottom,
      this.alert,
      this.countdown,
      this.noSignal,
      this.credit,
      this.nextWorld,
      this.resultFrame,
      this.result,
      // The flash sits above everything, including the text: at contact there
      // is nothing else on the screen.
      this.flash,
    );
  }

  /**
   * Where on the canvas anybody can actually see something.
   *
   * The default is the whole surface, which is right for every page except the
   * one this event matters most on. `/live` is a **split screen**: the middle of
   * the canvas is the seam — two team readouts, a gift carousel and a ticker —
   * so anything centred vertically lands in the one band that is not a picture.
   * Measured on a real stream, the radiation trefoil straddled the boundary with
   * half of it behind the gift bar and `IMPACT IN 00:08` sat across the ALPHA and
   * BRAVO coin lines.
   *
   * So the sequence is told which band to live in, and it puts everything there:
   * the alert, the countdown, the trefoil, NO SIGNAL and the result card. On
   * `/live` that band is the upper half's picture, clear of the gift bar above it
   * and the seam below.
   *
   * @param top first visible row, in canvas pixels.
   * @param height how tall the visible band is.
   */
  setSafeArea(top: number, height: number): void {
    this.safeTop = top;
    this.safeHeight = height;
    this.layOut();
  }

  private safeTop = 0;
  private safeHeight = 0;

  resize(width: number, height: number): void {
    this.width = width;
    this.height = height;
    // Full-surface layers: these are *meant* to cover everything, seam included.
    this.fallout.width = width;
    this.fallout.height = height;
    this.barTop.width = width;
    this.barBottom.width = width;
    if (this.safeHeight <= 0) {
      this.safeTop = 0;
      this.safeHeight = height;
    }
    this.layOut();
    this.redrawScanlines();
  }

  /**
   * Place everything inside the safe band.
   *
   * Proportions of the *band* rather than of the canvas, so the same code lays
   * out a 1920-wide capture and the top half of a 9:16 stream. The trefoil sits
   * at the band's centre with the text stacked over and under it, which is the
   * arrangement an emergency broadcast card actually uses: sign behind, wording
   * on top of it, the number the audience is reading last and largest.
   */
  private layOut(): void {
    const top = this.safeTop;
    const band = this.safeHeight > 0 ? this.safeHeight : this.height;
    const centre = top + band / 2;
    const x = this.width / 2;

    this.trefoil.position.set(x, centre);
    // Scaled to the band rather than to the canvas: on a split screen the band
    // is half the height, and a sign sized to the whole surface overflows it.
    this.trefoil.scale.set(Math.min(this.width, band) / 96 * 0.42);
    this.alert.position.set(x, top + band * 0.24);
    this.countdown.position.set(x, top + band * 0.74);
    this.noSignal.position.set(x, centre);
    this.result.position.set(x, centre);
    this.credit.position.set(x, top + band * 0.86);
    this.nextWorld.position.set(x, top + band * 0.94);
  }

  /**
   * @param run null when nothing is ending. The only switch this has.
   * @param dt real seconds. Used only by the accumulators that must be capped
   *   in frequency regardless of frame rate — see the glitch clock.
   */
  update(run: WorldEndRun | null, dt: number): void {
    if (!run) {
      this.container.visible = false;
      return;
    }
    if (run.id !== this.runId) {
      this.runId = run.id;
      this.glitchClock = 0;
      this.falloutDrift = 0;
    }
    this.container.visible = true;

    const t = run.elapsed;
    this.drawCorruption(t, dt);
    this.drawAlert(run, t);
    this.drawFlash(run);
    this.drawFallout(t, dt);
    this.drawCredit(run, t);
    this.drawResult(run, t);
  }

  /**
   * Who did this, for as long as the wasteland is on screen.
   *
   * Up from the moment the ash starts falling and down only when the result card
   * takes over — which says the same thing, larger. The wording is deliberately
   * an attribution rather than a thank-you: this is not a sponsorship bumper,
   * it is a credit for an act.
   */
  private drawCredit(run: WorldEndRun, t: number): void {
    /*
     * Up whenever the big card is not.
     *
     * Two windows: the aftermath and survey before the card, and the whole
     * between-matches countdown after it. The gap in the middle is the card
     * itself, which says the same thing larger — so the donor's name is on
     * screen continuously from the moment the ash starts falling until the next
     * world loads, which on a terminated match is the better part of ninety
     * seconds.
     */
    const before = t > AFTERMATH_AT && t < RESULT_AT;
    const after = t > SEQUENCE_SECONDS;
    if (!before && !after) { this.credit.alpha = 0; return; }
    this.credit.text = `THE WORLD WAS ENDED BY  ${run.donor.toUpperCase()}`;
    // Faded up over a second, then held. It has a long time on screen; nothing
    // about it needs to move.
    this.credit.alpha = before
      ? Math.min(0.85, (t - AFTERMATH_AT) * 0.8)
      : Math.min(0.85, (t - SEQUENCE_SECONDS) * 0.8);
  }

  // --- The HUD failing -------------------------------------------------------

  /**
   * Static bands rolling over the panels, and the CRT tightening.
   *
   * Stepped at four hertz rather than per frame. That is both the retro cadence
   * and the safety limit: this is the only effect in the sequence that repeats,
   * so it is the only one where the rate has to be enforced instead of merely
   * observed.
   */
  private drawCorruption(t: number, dt: number): void {
    this.glitchClock += dt;
    if (this.glitchClock >= 0.25) {
      this.glitchClock = 0;
      this.glitchFrame++;
    }

    /*
     * Two windows of corruption: hard at the alert, and intermittent from the
     * aftermath on. Between them the picture is clean, because during the
     * descent the audience is being asked to read a number and watch an object
     * fall — putting static over that would be decoration fighting the content.
     */
    const opening = t < DESCENT_AT ? 1 - Math.max(0, (t - PULLOUT_AT) / 1.2) : 0;
    const dying = t > AFTERMATH_AT ? 0.45 : 0;
    const level = Math.max(0, Math.min(1, Math.max(opening, dying)));

    this.corruption.clear();
    this.scanlines.alpha = 0.12 + level * 0.3;
    if (level <= 0) {
      this.noSignal.alpha = 0;
      return;
    }

    const frame = this.glitchFrame;
    for (let i = 0; i < 7; i++) {
      // Whole-pixel bands at whole-pixel offsets. Nothing here slides.
      const y = Math.round(((frame * 53 + i * 197) % this.height));
      const h = 3 + ((frame + i) % 5) * 4;
      this.corruption.rect(0, y, this.width, h)
        .fill({ color: i % 3 === 0 ? Apocalypse.ashPale : Colors.hudBg, alpha: level * 0.35 });
    }
    // A torn band that offsets sideways: the tell that this is a signal fault
    // rather than a filter.
    const tear = Math.round((frame * 311) % this.height);
    this.corruption.rect(((frame % 7) - 3) * 6, tear, this.width, 9)
      .fill({ color: Apocalypse.glass, alpha: level * 0.5 });

    // NO SIGNAL only once the war is actually gone.
    this.noSignal.alpha = t > AFTERMATH_AT && t < RESULT_AT
      ? (frame % 5 < 3 ? 0.7 : 0.15)
      : 0;
  }

  private redrawScanlines(): void {
    this.scanlines.clear();
    // Every fourth line, one pixel, hard. A CRT overlay that fades between
    // lines is a blur, which is the one thing the art direction forbids.
    for (let y = 0; y < this.height; y += 4) {
      this.scanlines.rect(0, y, this.width, 1).fill({ color: 0x000000, alpha: 1 });
    }
  }

  // --- The alert -------------------------------------------------------------

  private drawAlert(run: WorldEndRun, t: number): void {
    const showing = t < FLASH_AT;
    this.alert.visible = showing;
    this.countdown.visible = showing;
    this.barTop.visible = showing;
    this.barBottom.visible = showing;
    this.trefoil.visible = showing;
    if (!showing) return;

    /*
     * The bars slide in from both edges, and the trefoil does not.
     *
     * It is punched on in one frame with no fade. A radiation symbol that eased
     * into view is a UI transition; one that is simply *there* on the frame
     * after it was not is an alarm.
     */
    const slid = Math.min(1, t / BAR_SLIDE);
    const off = Math.round((1 - slid) * 24);
    this.barTop.position.set(0, -off);
    this.barBottom.position.set(0, this.height - 16 + off);
    this.trefoil.alpha = t > 0.05 ? 0.22 : 0;

    /*
     * The donor's name, on screen for the entire descent.
     *
     * They are not a sponsor of this. They are its author, and the card says so
     * in the register a launch authorisation would: the same line the result
     * card ends on ten seconds later.
     */
    this.alert.text = [
      'NUCLEAR LAUNCH DETECTED',
      'WARHEAD INBOUND · ALL SECTORS',
      `AUTHORIZED BY: ${run.donor.toUpperCase()}`,
    ].join('\n');
    // Hard flicker on the alert line only while the HUD is still failing.
    this.alert.alpha = t < PULLOUT_AT && this.glitchFrame % 2 === 0 ? 0.55 : 1;

    const seconds = t < DESCENT_AT ? run.countdown : run.countdown;
    this.countdown.text = `IMPACT IN  00:0${Math.min(9, seconds)}`;
    /*
     * The last second.
     *
     * At 00:01 the siren stops and the card goes quiet with it — no flicker, no
     * pulse, nothing moving on the screen except a warhead still falling. That
     * silence is the best second in the game. Protect it.
     */
    this.countdown.style.fill = seconds <= 1 ? 0xffffff : Apocalypse.hazard;
  }

  // --- Contact ---------------------------------------------------------------

  private drawFlash(run: WorldEndRun): void {
    this.flash.clear();
    if (run.flash <= 0) return;

    if (this.gentle) {
      /*
       * Reduced motion: a rapid desaturation, and nothing with a shape.
       *
       * The grey sheet stands in for draining the colour out of the frame — a
       * true desaturation would need a filter pass over the whole stage, and a
       * flat grey at a third of the alpha reads the same at this duration for a
       * fraction of the cost.
       *
       * There used to be a "contained bloom" here as well: a pale ellipse drawn
       * at the centre of the *canvas*, on the theory that the camera is holding
       * the epicentre there. That theory is false on the one page this event
       * matters most on. `/live` is a split screen — the centre of the canvas is
       * the seam between the two halves, and the epicentre appears twice, once
       * in the middle of each half. So the bloom rendered as a white circle
       * going off in a strip of HUD where no bomb had landed, and it was the
       * only thing in the whole sequence drawn round in screen space.
       *
       * The localized brightness at contact is the *world-space* fireball's job
       * and always was: it sits at the real epicentre, so it lands in the right
       * place in both halves without this file needing an opinion about where
       * the camera is pointing. See `WorldEndView.drawFireball`.
       */
      this.flash.rect(0, 0, this.width, this.height)
        .fill({ color: Apocalypse.ash, alpha: run.flash * 0.35 });
      return;
    }

    this.flash.rect(0, 0, this.width, this.height)
      .fill({ color: Apocalypse.flash, alpha: run.flash * FLASH_PEAK });
  }

  // --- Fallout ---------------------------------------------------------------

  private drawFallout(t: number, dt: number): void {
    if (t < AFTERMATH_AT) { this.fallout.alpha = 0; return; }
    this.fallout.alpha = Math.min(0.5, (t - AFTERMATH_AT) * 0.25);
    /*
     * Drifting rather than falling straight, and in whole pixels.
     *
     * A tiling sprite scrolled by a fractional offset resamples its texture
     * every frame, which turns a crisp dithered flake into a grey smear — the
     * exact failure the whole art direction is written against.
     */
    this.falloutDrift += dt * 26;
    this.fallout.tilePosition.set(
      Math.round(this.falloutDrift * 0.18),
      Math.round(this.falloutDrift),
    );
  }

  // --- The result ------------------------------------------------------------

  /**
   * NO RESULT.
   *
   * No scoreboard, no fanfare, and no winning or losing cue — there is no
   * emotional register for this except silence and geiger clicks, and a victory
   * sting over a dead map would be the single most dishonest sound in the
   * product. It holds for two seconds and dissolves into the countdown.
   */
  private drawResult(run: WorldEndRun, t: number): void {
    this.resultFrame.clear();
    if (t < RESULT_AT) { this.result.alpha = 0; return; }

    const into = t - RESULT_AT;
    const held = SEQUENCE_SECONDS - RESULT_AT;
    // Up hard, then dissolving into the between-matches countdown.
    this.result.alpha = into < 0.2 ? into / 0.2
      : into > held ? Math.max(0, 1 - (into - held) / 1.5)
        : 1;

    const carried = run.carried > 0
      ? `\n\n${run.carried} GIFT${run.carried === 1 ? '' : 'S'} CARRIED TO THE NEXT WORLD`
      : '';
    this.result.text = [
      'N O   R E S U L T',
      '',
      'NO WINNER · NO SURVIVORS',
      'THE WORLD WAS ENDED BY:',
      run.donor.toUpperCase(),
    ].join('\n') + carried;

    // A plain hard frame around it. Nothing decorative: the card is the only
    // thing on a screen that has been showing static for twenty seconds.
    const w = Math.min(this.width * 0.8, this.result.width + 80);
    const h = this.result.height + 60;
    this.resultFrame
      .rect(Math.round((this.width - w) / 2), Math.round(this.result.y - h / 2), w, h)
      .fill({ color: 0x000000, alpha: 0.72 * this.result.alpha })
      .stroke({ color: Apocalypse.ashPale, width: 2, alpha: 0.5 * this.result.alpha });
  }

  /**
   * Seconds of countdown to the next world, under the card.
   *
   * Its own Text rather than reusing the impact countdown's, and that is a bug
   * fix rather than tidiness: this used to write into `countdown`, and
   * `drawAlert` runs later in the same frame and sets that object's `visible`
   * from `t < FLASH_AT`. So every frame this made it visible and the alert
   * immediately hid it again, and `NEXT WORLD IN` never once appeared on
   * screen. Two objects with two owners cannot fight over one flag.
   */
  setNextWorldCountdown(seconds: number | null): void {
    this.nextWorld.visible = seconds !== null;
    if (seconds === null) return;
    this.nextWorld.text = `NEXT WORLD IN  00:${String(Math.max(0, seconds)).padStart(2, '0')}`;
  }

  destroy(): void {
    this.container.destroy({ children: true });
  }
}

/** Build the overlay once the textures exist. Kept out of the constructor path. */
export function makeWorldEndOverlay(seed: number): WorldEndOverlay {
  return new WorldEndOverlay(ApocalypseSprites.bake(seed));
}
