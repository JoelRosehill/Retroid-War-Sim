/**
 * The broadcast overlay: what viewers need to know to take part.
 *
 * Laid out around TikTok's own interface rather than ignoring it. The app draws
 * the comment feed, the gift button and the profile row over the bottom third of
 * the screen, and the share/follow column down the right edge — anything the
 * stream puts there is covered up on a real phone.
 *
 * So: the gift guide goes at the very top, where nothing overlaps it; the live
 * event ticker sits on the centre seam, which is the safest large area on the
 * screen and also where the two armies are marching to meet; and the score panels
 * flank the seam. The bottom third is left deliberately empty.
 */
import { Container, Graphics, Text, TextStyle, type Renderer } from 'pixi.js';
import { TEAMS, type TeamId } from '../core/Config';
import { BuffBadges, BUFF_BADGE_W } from '../ui/BuffBadges';
import { BuffAnnounce } from '../ui/BuffAnnounce';
import { CAPITAL_PANEL_W, CapitalPanel } from '../ui/CapitalPanel';
import { HordeBanner } from '../ui/HordeBanner';
import { MusterBanner } from '../ui/MusterBanner';
import { ALPHA_BAND, BRAVO_BAND, GiftCarousel } from './GiftCarousel';
import { HeroOverlay } from './HeroOverlay';
import type { FeedView } from './LiveFeed';
import type { World } from '../systems/World';

/** Share of the frame the TikTok interface owns at the bottom. Keep it clear. */
const APP_SAFE_BOTTOM = 0.3;
/**
 * Where the lower gift band begins, measured down from the seam.
 *
 * Just past the coin readout that hugs the seam from below, and no further.
 */
const LOWER_BAND_TOP = 46;
/** Half the height of a gift band. Mirrors `BAND_HALF` in `GiftCarousel`. */
const BAND_HALF = 78;

/** Seconds an event stays on the ticker. */
const NOTICE_LIFE = 7;
const MAX_NOTICES = 5;

const font = (size: number, fill: number, weight: 'normal' | 'bold' = 'normal') =>
  new TextStyle({
    fontFamily: 'monospace', fontSize: size, fontWeight: weight, fill,
    letterSpacing: 1.5,
  });

export class LiveOverlay {
  readonly container = new Container();

  /**
   * The overlay, split the way the picture is: what belongs over the upper half
   * and what belongs over the lower one.
   *
   * Only an instant replay ever separates them, and when it does the chrome has
   * to leave with the picture it annotates — ALPHA's numbers cannot sit over a
   * replay of BRAVO losing a wave. Grouping costs nothing the rest of the time;
   * every position below is still written in frame coordinates.
   */
  private readonly upper = new Container();
  private readonly lower = new Container();

  private readonly guideBg = new Graphics();
  private readonly guide: Text;
  private readonly tickerBg = new Graphics();
  private readonly ticker: Text;
  private readonly scores: [Text, Text];
  private readonly status: Text;
  /**
   * What each side has been bought, and by whom.
   *
   * Each side's panel lives inside that side's own half, hugging the seam from
   * its own side — the same rule the coin readouts follow, so a viewer learns
   * once that the upper picture is ALPHA's and everything ALPHA belongs to it.
   *
   * The donor's name is the point of the whole tier. A buff nobody can see your
   * name on earns you nothing, and the 99-coin band is where the money is.
   */
  /**
   * One stack of badges per side, replacing the line of text this used to be.
   *
   * The component knows nothing about any particular buff — see `BuffBadges` —
   * so RAGE, IRON WALL and OVERCLOCK arrive on screen without touching this file.
   */
  private readonly buffBadges: [BuffBadges, BuffBadges];
  /** The arrival beat. Sits above both bands, so it is never clipped by one. */
  private readonly announce: BuffAnnounce;
  private readonly capitals: CapitalPanel[] = [];
  /** The march counter, one per side. Reads `World.hordeReports`. */
  private readonly hordeBanners: [HordeBanner, HordeBanner];
  /** The muster's own banner. Never shares a line with the march's. */
  private readonly musterBanners: [MusterBanner, MusterBanner];
  /** Health-based named units. Deliberately separate from the timed buff stack. */
  private readonly heroes: HeroOverlay;
  private carousel: GiftCarousel | null = null;
  /**
   * A second gift wheel low on the frame, turning against the first.
   *
   * One band at the very top is easy to scroll past without registering. Two
   * bracket the battle, and running them in opposite directions and opposite
   * price orders means neither can be mistaken for the other: whichever one a
   * thumb stops on, it is showing a different tier of a different army.
   */
  private carouselLower: GiftCarousel | null = null;
  private width = 1080;
  private height = 1920;
  /** 0 = the overlay as normal; 1 = both bands clear of the frame. */
  private reveal = 0;

  constructor(
    private readonly feed: FeedView,
    private readonly world: World,
    renderer?: Renderer,
  ) {
    this.container.eventMode = 'none';
    this.container.addChild(this.upper, this.lower);
    this.upper.addChild(this.guideBg);
    if (renderer) {
      // Upper wheel sells ALPHA's gifts, lower wheel sells BRAVO's — matching
      // whose half of the picture each one sits over.
      this.carousel = new GiftCarousel(renderer, 0, ALPHA_BAND);
      this.upper.addChild(this.carousel.container);
      this.carouselLower = new GiftCarousel(renderer, 1, BRAVO_BAND);
      this.lower.addChild(this.carouselLower.container);
    }

    /*
     * A one-line title above the carousel rather than the old written legend.
     *
     * The legend listed all ten gifts as text, which the carousel now says
     * properly — with the art, the price and what each one does. Keeping both
     * would be the same information twice, in the scarcest space on the screen.
     */
    const legend = 'SEND A GIFT — JOIN THE WAR';
    this.guide = new Text({
      text: legend,
      style: new TextStyle({
        fontFamily: 'monospace', fontSize: 17, fontWeight: 'bold',
        fill: 0xf2e6c8, letterSpacing: 1.2, align: 'center',
        wordWrap: true, wordWrapWidth: 1000, lineHeight: 24,
      }),
    });
    this.guide.anchor.set(0.5, 0);
    this.upper.addChild(this.guide);

    this.upper.addChild(this.tickerBg);
    this.ticker = new Text({
      text: '',
      style: new TextStyle({
        fontFamily: 'monospace', fontSize: 17, fill: 0xd8e4ee,
        letterSpacing: 1.2, align: 'center', lineHeight: 24,
      }),
    });
    this.ticker.anchor.set(0.5, 0.5);
    this.upper.addChild(this.ticker);

    this.scores = [
      new Text({ text: '', style: font(21, TEAMS[0].accent, 'bold') }),
      new Text({ text: '', style: font(21, TEAMS[1].accent, 'bold') }),
    ];
    /*
     * Each side's readout sits inside that side's own half.
     *
     * ALPHA owns the upper picture, so its numbers go in the bottom-left of it;
     * BRAVO owns the lower picture, so its numbers go in the top-right of that.
     * Both hug the seam from their own side, which reads as "this belongs to that
     * screen" rather than as a scoreboard floating between them.
     */
    this.scores[0].anchor.set(0, 1);
    this.scores[1].anchor.set(1, 0);
    this.upper.addChild(this.scores[0]);
    this.lower.addChild(this.scores[1]);

    // ALPHA's stack grows upward from the seam; BRAVO's grows downward.
    this.buffBadges = [
      new BuffBadges(this.world, 0, 'up'),
      new BuffBadges(this.world, 1, 'down'),
    ];
    this.upper.addChild(this.buffBadges[0].container);
    this.lower.addChild(this.buffBadges[1].container);

    this.hordeBanners = [new HordeBanner('up'), new HordeBanner('down')];
    this.upper.addChild(this.hordeBanners[0].container);
    this.lower.addChild(this.hordeBanners[1].container);
    this.musterBanners = [new MusterBanner('up'), new MusterBanner('down')];
    this.upper.addChild(this.musterBanners[0].container);
    this.lower.addChild(this.musterBanners[1].container);

    this.announce = new BuffAnnounce(this.world);
    this.container.addChild(this.announce.container);

    this.heroes = new HeroOverlay(this.world, this.feed);
    this.container.addChild(this.heroes.container);

    /*
     * A capital ship's panel goes in its own half, high and out of the way.
     *
     * The broadcast has one rule that outranks everything else on it: the war
     * has to stay readable. So the panel sits in the band the gift carousel and
     * the title already occupy rather than over the battlefield, and it is
     * invisible in the overwhelming majority of matches where nobody has spent
     * ten thousand coins.
     */
    for (const team of [0, 1] as TeamId[]) {
      const panel = new CapitalPanel(this.world, team);
      this.capitals.push(panel);
      (team === 0 ? this.upper : this.lower).addChild(panel.container);
    }

    this.status = new Text({ text: '', style: font(13, 0x6d8296) });
    this.status.anchor.set(1, 0);
    this.upper.addChild(this.status);

    this.resize(this.width, this.height);
  }

  resize(width: number, height: number): void {
    this.width = width;
    this.height = height;
    const mid = height / 2;

    // The band is sized to the wrapped text rather than to a guessed constant,
    // so it cannot end up shorter than the legend it is backing.
    this.guide.style.wordWrapWidth = width - 60;
    this.guide.position.set(Math.round(width / 2), 14);
    this.guideBg.clear()
      .rect(0, 0, width, 44)
      .fill({ color: 0x0a0f14, alpha: 0.86 });
    // The carousel sits directly beneath the title, still inside the top band
    // that TikTok's own interface never covers.
    this.carousel?.resize(width, 122);
    /*
     * The lower band sits as high in the lower half as it can: immediately under
     * the seam's own line of text, and nothing else between.
     *
     * It has been too low twice. Down at the bottom of the safe area it was
     * stranded by the frame edge; under the buff banner it was still a hundred
     * pixels of empty battlefield away from the numbers it belongs with. The
     * banner is the transient thing here — it appears for twenty seconds when
     * somebody pays — so the banner is what moves, to just below the band.
     *
     * `LOWER_BAND_TOP` clears the coin line at `mid + 12`; adding the band's own
     * half-height reaches its centre.
     */
    this.carouselLower?.resize(width, Math.round(mid + LOWER_BAND_TOP + BAND_HALF));

    /*
     * The ticker sits above the seam, lifted clear of ALPHA's readout.
     *
     * It used to end eighteen pixels short of the seam, which is where the upper
     * half's own numbers now live. Moving it up rather than narrowing it keeps the
     * full width for sender names, which are the longest text on the overlay.
     */
    this.tickerBg.clear()
      .rect(40, mid - 150, width - 80, 78)
      .fill({ color: 0x0a0f14, alpha: 0.6 });
    this.ticker.position.set(Math.round(width / 2), Math.round(mid - 111));
    this.ticker.style.wordWrapWidth = width - 120;

    // Bottom-left of the upper half, and top-right of the lower one.
    this.scores[0].position.set(32, Math.round(mid - 12));
    this.scores[1].position.set(width - 32, Math.round(mid + 12));

    /*
     * ALPHA's banner stacks upward from the seam. BRAVO's sits below the gift
     * band rather than above it — the band is permanent and the banner is not,
     * so the permanent thing gets the good position next to the numbers.
     */
    this.buffBadges[0].place(32, Math.round(mid - 42));
    this.buffBadges[1].place(
      width - 32 - BUFF_BADGE_W,
      Math.round(mid + LOWER_BAND_TOP + BAND_HALF * 2 + 12),
    );
    /*
     * Above ALPHA's buff stack and below BRAVO's, so the two never collide.
     *
     * The march is temporary and the buffs are not, which is why the buffs keep
     * the position anchored to the seam: a banner that lasts three seconds
     * should not push a sixty-second countdown around.
     */
    this.hordeBanners[0].place(32, Math.round(mid - 42) - 160);
    this.hordeBanners[1].place(
      width - 32 - 268,
      Math.round(mid + LOWER_BAND_TOP + BAND_HALF * 2 + 12) + 160,
    );
    /*
     * Clear of the march banner rather than stacked on it.
     *
     * A muster and a march can run at once, and they are the two components in
     * this overlay that both claim to be counting arrivals — overlapping them
     * would put two different `n / m` figures in the same place.
     */
    this.musterBanners[0].place(32, Math.round(mid - 42) - 216);
    this.musterBanners[1].place(
      width - 32 - 300,
      Math.round(mid + LOWER_BAND_TOP + BAND_HALF * 2 + 12) + 216,
    );
    this.announce.resize(width, height);
    this.heroes.resize(width, height);

    /*
     * ALPHA's under the top band; BRAVO's just below the seam on their side.
     *
     * Both are pinned to the *right* edge, where neither half puts anything
     * else — the scores, the buff badges, the march and the muster all stack on
     * the left, and a five-line panel needs a column nothing else is using.
     */
    this.capitals[0]?.place(width - CAPITAL_PANEL_W - 24, 132);
    this.capitals[1]?.place(width - CAPITAL_PANEL_W - 24, Math.round(mid + 46));

    this.status.position.set(width - 20, 208);
    this.applyReveal();
  }

  /**
   * Clear the overlay off the frame, in step with the pictures it annotates.
   *
   * Same travel as the halves — see `SplitScreen.setReveal` — because they move
   * together or the seam ends up with a caption floating over open ground.
   */
  setReveal(amount: number): void {
    const next = amount < 0 ? 0 : amount > 1 ? 1 : amount;
    if (next === this.reveal) return;
    this.reveal = next;
    this.applyReveal();
  }

  private applyReveal(): void {
    const travel = Math.round((this.height / 2) * this.reveal);
    this.upper.y = -travel;
    this.lower.y = travel;
  }

  update(dt = 1 / 60): void {
    /*
     * Ticked independently, because they are no longer the same wheel.
     *
     * The lower band used to take its position from the upper one so both showed
     * the same tier at the same instant. It now runs the other way and reads the
     * price list from the other end, so there is nothing to keep in step — and
     * the opposed motion is the point: two bands sliding against each other read
     * as two, where two sliding together read as one tall one.
     */
    this.carousel?.update(dt);
    this.carouselLower?.update(dt);
    const now = Date.now();
    const live = this.feed.notices
      .filter((notice) => (now - notice.at) / 1000 < NOTICE_LIFE)
      // GOLDEN TANK owns a richer donor/armour strap in HeroOverlay. Leaving
      // the generic ticker copy underneath reads as an accidental duplicate.
      .filter((notice) => !notice.text.includes('CALLED IN A GOLDEN TANK — INBOUND'))
      .slice(-MAX_NOTICES);

    this.ticker.text = live.map((notice) => notice.text).join('\n');
    this.tickerBg.visible = live.length > 0;

    /*
     * Each side's treasury and army, not what viewers have given it.
     *
     * The gift total was a number about the audience; this is a number about the
     * war. It says what a commander can afford right now, which is the thing that
     * predicts what happens next — and unlike a gift total it is never zero and
     * never meaningless when no stream is attached. What the audience has
     * contributed is still on the status line.
     */
    for (const team of [0, 1] as TeamId[]) {
      const coins = Math.round(this.world.economy.coins(team)).toLocaleString();
      const units = this.world.unitCount(team);
      this.scores[team].text = `${TEAMS[team].short}  ${coins} COINS  ·  ${units} UNITS`;
    }

    this.drawBuffs(dt);
    this.heroes.update(dt);

    const pending = this.feed.pendingUnits();
    const inbound = pending > 0 ? ` · ${pending} INBOUND` : '';
    /*
     * A synthetic feed says so, in the same place the live badge would be.
     *
     * The test source used realistic usernames, so a page fed by it looked exactly
     * like a page fed by an audience. Anything that can be mistaken for real
     * viewer activity has to label itself.
     */
    if (this.feed.simulated) {
      this.status.text = `SIMULATED FEED — NOT REAL GIFTS · ${this.feed.totalGifts}${inbound}`;
      this.status.style.fill = 0xe8a765;
    } else if (this.feed.connected) {
      this.status.text = `LIVE · ${this.feed.totalGifts} GIFTS${inbound}`;
      this.status.style.fill = 0x7fd18a;
    } else {
      this.status.text = 'WAITING FOR STREAM';
      this.status.style.fill = 0x6d8296;
    }
  }


  /** Advance both buff surfaces: the running state, and the arrival beat. */
  private drawBuffs(dt: number): void {
    this.buffBadges[0].update(dt);
    this.buffBadges[1].update(dt);
    this.hordeBanners[0].update(dt, this.world.hordeReports[0], 0);
    this.hordeBanners[1].update(dt, this.world.hordeReports[1], 1);
    this.musterBanners[0].update(dt, this.world.musterReports[0], 0);
    this.musterBanners[1].update(dt, this.world.musterReports[1], 1);
    this.announce.update(dt);
    for (const panel of this.capitals) panel.update();
  }

  /** The band at the bottom the TikTok app covers; nothing may be drawn here. */
  get safeBottom(): number {
    return this.height * (1 - APP_SAFE_BOTTOM);
  }
}
