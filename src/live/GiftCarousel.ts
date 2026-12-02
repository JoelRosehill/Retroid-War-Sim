/**
 * The gift guide: a slow horizontal carousel of what viewers can send.
 *
 * A vertical stream gives this maybe two seconds of a viewer's attention before
 * they scroll, and a static wall of ten gifts reads as a wall of text. A carousel
 * shows one thing at a time properly — the art, the name, the price and what it
 * actually does — and the movement itself is what stops a thumb.
 *
 * Two motions, deliberately different:
 *
 *  · The strip slides continuously, so the guide is never still.
 *  · Each icon spins on its vertical axis, which for pixel art means scaling the
 *    sprite horizontally rather than rotating it. Rotation resamples every pixel
 *    and turns crisp 64-pixel art into porridge; a horizontal squash is the way
 *    coins and pickups have spun since the arcades, it costs one multiply, and it
 *    keeps every pixel on its own row.
 *
 * ## The two wheels turn against each other
 *
 * ALPHA's band, at the top, runs left and reads cheapest first. BRAVO's, at the
 * bottom, runs right — and that single change is also what puts it in the
 * opposite price order, because a strip travelling the other way presents its
 * cards back to front. See `direction` in `update`: the array is sorted by price
 * exactly once, ascending, for both wheels. **Do not also reverse the sort.**
 * Reversing both cancels out and the bottom band goes back to reading cheapest
 * first while merely looking like it was changed.
 *
 * They used to be locked together, showing the same tier at the same moment.
 * That was the right answer when both bands were the same list — one wheel
 * behind the battle is harder to ignore than two. It is the wrong answer now
 * that they are opposites: mirrored motion is what makes a viewer notice there
 * are two, and there is nothing left to keep in step.
 */
import { Container, Graphics, Sprite, Text, TextStyle, type Renderer } from 'pixi.js';
import type { TeamId } from '../core/Config';
import { GIFTS, type GiftDef } from './Gifts';
import { giftIcon } from './GiftIcons';

/** Pixels the strip travels per second. */
const SCROLL_SPEED = 40;
/**
 * Horizontal pitch from one card to the next.
 *
 * Has to be wide enough for the longest blurb at two lines, or the text of one
 * card runs under the artwork of the next — which is exactly what three hundred
 * pixels did to "A scout drone — finds the weak flank".
 */
const CARD_WIDTH = 460;
/** How big the artwork is drawn. The source is 256px, so this is a clean down-scale. */
const ICON_SIZE = 104;
/** Half the height of the band. The card is laid out around y = 0. */
const BAND_HALF = 78;
/** Space between the artwork and the text column. */
const TEXT_GAP = 26;
/** Right-hand margin inside a card, so wrapped text stops short of the next one. */
const TEXT_MARGIN = 34;
/** Seconds for one full spin of an icon. */
const SPIN_PERIOD = 3.4;
/** How thin an icon gets at the edge of its spin, as a share of full width. */
const SPIN_SQUASH = 0.12;

/**
 * How one band is presented: which way it turns and what colour it sits on.
 *
 * Team-coloured on purpose. The band is the only permanent thing on screen that
 * says which button backs which army, and a viewer who has learned that the blue
 * half is ALPHA reads a dark blue gift band as ALPHA's without being told.
 */
export interface CarouselStyle {
  /** Run right instead of left, which also reverses the price order shown. */
  readonly reverse?: boolean;
  /** The band behind the cards. */
  readonly plate: number;
  /** Hairlines along its top and bottom edge. */
  readonly edge: number;
}

/** The upper band: ALPHA's gifts, cheapest first, on dark blue. */
export const ALPHA_BAND: CarouselStyle = { plate: 0x0b1c3a, edge: 0x3f6ea8 };
/** The lower band: BRAVO's, most expensive first, on dark red, turning back. */
export const BRAVO_BAND: CarouselStyle = { plate: 0x330a12, edge: 0xa8484f, reverse: true };

interface Card {
  readonly root: Container;
  readonly icon: Sprite;
  readonly gift: GiftDef;
  /** Staggered, so the row does not pulse in unison like a heartbeat. */
  readonly phase: number;
}

export class GiftCarousel {
  readonly container = new Container();

  private readonly strip = new Container();
  /**
   * The dark band behind the cards.
   *
   * Separate from the clip shape below, because a `Graphics` used as a mask is
   * not drawn — Pixi consumes it. Using one object for both meant the band was
   * only ever a clipping rectangle and the gift text was laid straight onto the
   * battlefield, which is legible over dark rock and not over anything else.
   */
  private readonly plate = new Graphics();
  private readonly backdrop = new Graphics();
  private readonly cards: Card[] = [];
  private clock = 0;
  /** Total width of one pass, so the strip can wrap without a seam. */
  private span = 0;

  /**
   * @param team which side's gifts this wheel advertises.
   *
   * Each half of the broadcast shows the gifts that fight for *that* half. The
   * upper picture is ALPHA's, so the upper wheel is ALPHA's shop; the lower is
   * BRAVO's. Showing both sides' gifts on both wheels was the same list twice
   * and told a viewer nothing about which button backs which army — which is the
   * one thing this whole table exists to communicate.
   *
   * @param style which way this one turns and what colour it sits on.
   */
  constructor(
    renderer: Renderer,
    private readonly team: TeamId,
    private readonly style: CarouselStyle,
  ) {
    this.container.eventMode = 'none';
    this.container.addChild(this.plate);
    this.container.addChild(this.backdrop);
    this.container.addChild(this.strip);
    void this.build(renderer);
  }

  private async build(renderer: Renderer): Promise<void> {
    /*
     * Ascending, both wheels, always.
     *
     * The order a viewer *sees* is this order for a band running left and its
     * reverse for one running right — so the bottom band shows the expensive
     * tiers first without the list itself being sorted differently. See the note
     * at the top of the file.
     */
    const mine = GIFTS
      .filter((gift) => gift.team === this.team)
      .sort((a, b) => a.coins - b.coins);

    for (let i = 0; i < mine.length; i++) {
      const gift = mine[i];
      const texture = await giftIcon(gift.name, renderer);
      const root = new Container();

      const icon = new Sprite(texture);
      icon.anchor.set(0.5, 0.5);
      icon.width = ICON_SIZE;
      icon.height = ICON_SIZE;
      icon.position.set(ICON_SIZE / 2 + 10, 0);
      root.addChild(icon);

      const textX = ICON_SIZE + TEXT_GAP;
      /*
       * Every line is bounded to the card.
       *
       * Without a wrap width the blurb ran the full length of its sentence and
       * straight across the following card's artwork. The column is the card's
       * pitch minus the artwork and both margins, so a long description wraps
       * onto a second line instead of into its neighbour.
       */
      const textWidth = CARD_WIDTH - textX - TEXT_MARGIN;

      const name = new Text({
        text: gift.name.toUpperCase(),
        style: new TextStyle({
          fontFamily: 'monospace', fontSize: 26, fontWeight: 'bold',
          fill: 0xf2e6c8, letterSpacing: 2,
          wordWrap: true, wordWrapWidth: textWidth,
        }),
      });
      name.anchor.set(0, 0);
      name.position.set(textX, -50);
      root.addChild(name);

      // What it does, which is the only line that actually matters to a viewer.
      const blurb = new Text({
        text: gift.blurb,
        style: new TextStyle({
          fontFamily: 'monospace', fontSize: 17, fill: 0x8fd0c0, letterSpacing: 0.6,
          wordWrap: true, wordWrapWidth: textWidth, lineHeight: 22,
        }),
      });
      blurb.anchor.set(0, 0);
      blurb.position.set(textX, -16);
      root.addChild(blurb);

      const price = new Text({
        text: `${gift.coins.toLocaleString()} COINS`,
        style: new TextStyle({
          fontFamily: 'monospace', fontSize: 14, fill: 0xe8c46a, letterSpacing: 1.5,
        }),
      });
      price.anchor.set(0, 1);
      price.position.set(textX, BAND_HALF - 14);
      root.addChild(price);

      root.position.x = i * CARD_WIDTH;
      this.strip.addChild(root);
      this.cards.push({ root, icon, gift, phase: (i / mine.length) * Math.PI * 2 });
    }
    this.span = mine.length * CARD_WIDTH;

    /*
     * A second copy of every card, one span to the right.
     *
     * A single strip leaves a visible gap while it rewinds. Two copies mean the
     * trailing one is always covering the seam, and the whole thing wraps by
     * subtracting one span — no popping, no gap, no per-card bookkeeping.
     */
    for (const card of [...this.cards]) {
      const clone = new Container();
      const icon = new Sprite(card.icon.texture);
      icon.anchor.set(0.5, 0.5);
      icon.width = ICON_SIZE;
      icon.height = ICON_SIZE;
      icon.position.set(ICON_SIZE / 2 + 8, 0);
      clone.addChild(icon);
      for (const child of card.root.children) {
        if (child === card.icon) continue;
        const text = child as Text;
        const copy = new Text({ text: text.text, style: text.style });
        copy.anchor.set(text.anchor.x, text.anchor.y);
        copy.position.copyFrom(text.position);
        clone.addChild(copy);
      }
      clone.position.x = card.root.position.x + this.span;
      this.strip.addChild(clone);
      this.cards.push({ root: clone, icon, gift: card.gift, phase: card.phase });
    }
  }

  resize(width: number, y: number): void {
    this.container.position.set(0, y);
    this.plate.clear()
      .rect(0, -BAND_HALF, width, BAND_HALF * 2)
      /*
       * Light enough to sit over the battle rather than block it out.
       *
       * At full weight the band read as a solid bar cut through the picture; the
       * war is the thing being watched, and the gift guide is a caption on it.
       * Still dark enough to keep the text legible over bright terrain, which is
       * the whole reason there is a plate at all.
       */
      .fill({ color: this.style.plate, alpha: 0.55 })
      // Hairlines top and bottom, so the band reads as a deliberate strip rather
      // than as the picture behind it having been dimmed.
      .rect(0, -BAND_HALF, width, 1).fill({ color: this.style.edge, alpha: 0.9 })
      .rect(0, BAND_HALF - 1, width, 1).fill({ color: this.style.edge, alpha: 0.9 });
    this.backdrop.clear()
      .rect(0, -BAND_HALF, width, BAND_HALF * 2)
      .fill({ color: 0xffffff });
    // Everything outside the band is clipped, so cards enter and leave cleanly
    // rather than sliding over the battle.
    this.container.mask = this.backdrop;
  }

  update(dt: number): void {
    if (this.span === 0) return;
    this.clock += dt;

    /*
     * One wrap that works travelling either way.
     *
     * The strip is kept in `(-span, 0]` and a second copy of every card sits one
     * span to the right, so whichever edge the strip runs off, the duplicate is
     * already covering the seam.
     */
    const direction = this.style.reverse ? -1 : 1;
    let x = this.strip.position.x - SCROLL_SPEED * dt * direction;
    if (x <= -this.span) x += this.span;
    else if (x > 0) x -= this.span;
    this.strip.position.x = x;

    this.applySpin();
  }

  private applySpin(): void {
    for (const card of this.cards) {
      /*
       * The spin. `cos` gives the width of a rotating card seen edge-on, and the
       * sign of it tells us which face is toward the viewer — flipping the sprite
       * on the back half sells the rotation rather than looking like a squash.
       */
      const turn = Math.cos(this.clock * (Math.PI * 2 / SPIN_PERIOD) + card.phase);
      const squash = Math.max(SPIN_SQUASH, Math.abs(turn));
      card.icon.scale.x = (ICON_SIZE / card.icon.texture.width)
        * squash * Math.sign(turn || 1);
      card.icon.scale.y = ICON_SIZE / card.icon.texture.height;
    }
  }
}
