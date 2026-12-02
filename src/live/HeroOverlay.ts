/** Lifetime hero cards and lifecycle callouts for the portrait broadcast. */
import { Container, Graphics, Text, TextStyle } from 'pixi.js';
import { TEAMS, type TeamId } from '../core/Config';
import {
  HERO_DONOR_MAX_VISIBLE,
  HeroEventKind,
  HeroKind,
  truncateVisibleCharacters,
  type HeroEvent,
  type HeroIdentity,
} from '../systems/Heroes';
import type { SimEntity } from '../entities/SimEntity';
import type { World } from '../systems/World';
import type { FeedView } from './LiveFeed';

const MAX_EXPANDED = 3;
const CARD_W = 250;
const CARD_H = 48;
const CARD_GAP = 6;
/** Clear the permanent top gift rail and its small connection-status line. */
const UPPER_CARDS_Y = 232;
const RESULT_HOLD = 5;
const ANNOUNCE_HOLD = 4.2;
const ANNOUNCE_IN = 0.24;
const ANNOUNCE_OUT = 0.65;
/** Let immediate acknowledgement register before the deployment strap replaces it. */
const ANNOUNCE_MIN = 0.85;
const GOLD_TOP = 0xfff1b0;
const GOLD = 0xe8c46a;
const BRONZE = 0x7a4b17;
const INK = 0x21170e;

interface CardData {
  readonly team: TeamId;
  readonly hero: HeroIdentity;
  readonly hp: number;
  readonly fallen: boolean;
}

interface CardRow {
  readonly root: Container;
  readonly plate: Graphics;
  readonly icon: Graphics;
  readonly health: Graphics;
  readonly name: Text;
  readonly stat: Text;
}

interface Announcement {
  readonly title: string;
  readonly subtitle: string;
  readonly team: TeamId;
  readonly heroKind: HeroKind;
}

function roman(value: number): string {
  if (value <= 0) return '';
  const values: readonly (readonly [number, string])[] = [
    [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I'],
  ];
  let left = Math.max(1, Math.min(39, Math.floor(value)));
  let out = '';
  for (const [amount, glyph] of values) {
    while (left >= amount) { out += glyph; left -= amount; }
  }
  return out;
}

function compactDonor(hero: HeroIdentity): string {
  const suffix = roman(hero.serial);
  const room = Math.max(4, HERO_DONOR_MAX_VISIBLE - suffix.length - (suffix ? 1 : 0));
  const clipped = truncateVisibleCharacters(hero.donor, room);
  const donor = clipped === hero.donor
    ? clipped
    : `${truncateVisibleCharacters(hero.donor, room - 1)}…`;
  return `${donor}${suffix ? ` ${suffix}` : ''}`;
}

function teamName(team: TeamId): string {
  return TEAMS[team].name.toUpperCase();
}

function formatClock(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(whole / 60);
  return `${minutes}:${String(whole % 60).padStart(2, '0')}`;
}

function resultLine(event: HeroEvent): string {
  const pieces: string[] = [];
  if (event.kills > 0) pieces.push(`${event.kills} ${event.kills === 1 ? 'KILL' : 'KILLS'}`);
  pieces.push(`${Math.round(event.damage).toLocaleString()} DAMAGE`);
  if (event.structures > 0) pieces.push(`${event.structures} ${event.structures === 1 ? 'STRUCTURE' : 'STRUCTURES'}`);
  pieces.push(`HELD ${formatClock(event.survival)}`);
  return pieces.join('  ·  ');
}

function eventTitle(event: HeroEvent): { title: string; subtitle: string } {
  const golden = event.heroKind === HeroKind.GoldenTank;
  const titan = event.heroKind === HeroKind.Titan;
  /*
   * Each named tier says what it actually is, on the loudest thing on screen.
   *
   * The titan carried its donor's name everywhere else — the map plate, the kill
   * feed, the hero card — and then this card, which is the biggest text the gift
   * produces, still called it "a named hero". A thousand-coin gift that promises
   * a titan should not be announced in the language of the fallback.
   */
  const product = golden ? 'GOLDEN TANK' : titan ? 'ROAD TITAN' : 'NAMED HERO';
  const owner = `[${event.donor}]’S ${product}`;
  const arm = golden ? 'HEAVY ARMOUR' : titan ? 'NITRO RAMMER' : 'NAMED COMBATANT';
  switch (event.type) {
    case HeroEventKind.Inbound:
      return {
        title: titan
          ? `[${event.donor}] UNLEASHED A ROAD TITAN — INBOUND`
          : `[${event.donor}] CALLED IN A ${product} — INBOUND`,
        subtitle: `${arm} REQUEST ACKNOWLEDGED`,
      };
    case HeroEventKind.Deployed:
      return {
        title: owner,
        subtitle: `${arm} — ${teamName(event.team)}`,
      };
    case HeroEventKind.Reserve:
      return {
        title: `${owner} — IN RESERVE`,
        subtitle: 'POPULATION FULL  ·  +120 TREASURY',
      };
    case HeroEventKind.Milestone:
      if (event.structures > 0) return { title: `${owner} — BASE BREAKER`, subtitle: resultLine(event) };
      if (event.kills === 1) return { title: `${owner} — FIRST KILL`, subtitle: resultLine(event) };
      return { title: `${owner} — ${event.kills} KILLS`, subtitle: resultLine(event) };
    case HeroEventKind.Fallen:
      return { title: `${owner} — FALLEN`, subtitle: resultLine(event) };
    case HeroEventKind.Survived:
      return { title: `${owner} SURVIVED`, subtitle: resultLine(event) };
  }
}

export class HeroOverlay {
  readonly container = new Container();
  private readonly cards: CardRow[] = [];
  private readonly collapsed: [Text, Text];
  private readonly announcePlate = new Graphics();
  private readonly announceTitle: Text;
  private readonly announceSubtitle: Text;
  private currentAnnouncement: Announcement | null = null;
  private pendingAnnouncement: Announcement | null = null;
  private lastSeq = 0;
  private lastNoticeAt = 0;
  private announceElapsed = ANNOUNCE_HOLD;
  private width = 1080;
  private height = 1920;
  private readonly reducedMotion = typeof matchMedia === 'function'
    && matchMedia('(prefers-reduced-motion: reduce)').matches;

  constructor(private readonly world: World, private readonly feed?: FeedView) {
    this.container.eventMode = 'none';
    const collapseStyle = new TextStyle({
      fontFamily: 'monospace', fontSize: 12, fontWeight: 'bold', fill: GOLD,
      letterSpacing: 1,
    });
    this.collapsed = [
      new Text({ text: '', style: collapseStyle }),
      new Text({ text: '', style: collapseStyle }),
    ];
    this.container.addChild(this.collapsed[0], this.collapsed[1]);

    this.announceTitle = new Text({
      text: '',
      style: new TextStyle({
        fontFamily: 'monospace', fontSize: 25, fontWeight: 'bold', fill: GOLD_TOP,
        letterSpacing: 1.4, align: 'center',
      }),
    });
    this.announceTitle.anchor.set(0.5, 0);
    this.announceSubtitle = new Text({
      text: '',
      style: new TextStyle({
        fontFamily: 'monospace', fontSize: 15, fontWeight: 'bold', fill: GOLD,
        letterSpacing: 1.2, align: 'center',
      }),
    });
    this.announceSubtitle.anchor.set(0.5, 0);
    this.container.addChild(this.announcePlate, this.announceTitle, this.announceSubtitle);
    this.resize(this.width, this.height);
  }

  resize(width: number, height: number): void {
    this.width = width;
    this.height = height;
  }

  update(dt: number): void {
    this.consumeEvent();
    this.drawCards();
    this.drawAnnouncement(dt);
  }

  private consumeEvent(): void {
    this.consumeInboundNotice();
    const events = this.world.heroes.recent(16);
    if (events.length === 0) return;
    const newest = events[events.length - 1];
    if (newest.seq <= this.lastSeq) return;
    this.lastSeq = newest.seq;

    // A late join gets the living cards without replaying minutes-old fanfare.
    if (this.world.elapsed - newest.at > ANNOUNCE_HOLD) return;
    // The feed notice is the immediate acknowledgement. The matching system
    // event is retained for history/reconnect, but must not immediately replace
    // the same words with themselves.
    if (newest.type === HeroEventKind.Inbound
      && newest.heroKind === HeroKind.GoldenTank
      && this.feed) return;
    const copy = eventTitle(newest);
    this.showAnnouncement({ ...copy, team: newest.team, heroKind: newest.heroKind });
  }

  private consumeInboundNotice(): void {
    const notices = this.feed?.notices;
    if (!notices || notices.length === 0) return;
    const notice = notices[notices.length - 1];
    if (notice.at <= this.lastNoticeAt
      || !notice.text.includes('CALLED IN A GOLDEN TANK — INBOUND')) return;
    this.lastNoticeAt = notice.at;
    this.showAnnouncement({
      title: notice.text,
      subtitle: 'HEAVY ARMOUR REQUEST ACKNOWLEDGED',
      team: notice.team,
      heroKind: HeroKind.GoldenTank,
    });
  }

  private showAnnouncement(next: Announcement): void {
    if (this.currentAnnouncement && this.announceElapsed < ANNOUNCE_MIN) {
      this.pendingAnnouncement = next;
      return;
    }
    this.currentAnnouncement = next;
    this.pendingAnnouncement = null;
    this.announceElapsed = 0;
  }

  private drawCards(): void {
    const byTeam: [CardData[], CardData[]] = [[], []];
    for (const entity of this.world.heroes.active()) {
      if (!entity.hero) continue;
      byTeam[entity.team].push(this.cardForEntity(entity));
    }

    // Keep a fallen card long enough for its result to land, then remove it.
    const liveIds = new Set<number>();
    for (const entity of this.world.heroes.active()) liveIds.add(entity.id);
    for (const event of this.world.heroes.results(16)) {
      if (event.type !== HeroEventKind.Fallen || this.world.elapsed - event.at > RESULT_HOLD) continue;
      if (event.entityId !== null && liveIds.has(event.entityId)) continue;
      byTeam[event.team].push({
        team: event.team,
        hero: {
          kind: event.heroKind, donor: event.donor, serial: event.serial ?? 1,
          spawnedAt: event.at - event.survival, kills: event.kills,
          damage: event.damage, structures: event.structures,
          // Lifecycle events do not carry the bounty, so a fallen card shows the
          // kills alone; the live card is where the running total is told.
          bounty: 0,
        },
        hp: 0,
        fallen: true,
      });
    }

    // Maximum three expanded cards globally, with one reserved for each side
    // when both have heroes. The third goes to the side with more stories.
    let take0 = 0;
    let take1 = 0;
    if (byTeam[0].length > 0 && byTeam[1].length > 0) {
      take0 = 1;
      take1 = 1;
      if (byTeam[0].length >= byTeam[1].length) take0++;
      else take1++;
    } else if (byTeam[0].length > 0) take0 = Math.min(MAX_EXPANDED, byTeam[0].length);
    else take1 = Math.min(MAX_EXPANDED, byTeam[1].length);

    const selected = [byTeam[0].slice(0, take0), byTeam[1].slice(0, take1)] as const;
    let used = 0;
    for (const team of [0, 1] as TeamId[]) {
      for (let i = 0; i < selected[team].length; i++) {
        const row = this.cards[used] ?? this.makeCard();
        this.drawCard(row, selected[team][i], i);
        row.root.visible = true;
        used++;
      }

      const hiddenRows = byTeam[team].slice(selected[team].length);
      const hidden = hiddenRows.length;
      const label = this.collapsed[team];
      label.visible = hidden > 0;
      const hiddenGolden = hiddenRows.every((card) => card.hero.kind === HeroKind.GoldenTank);
      const hiddenTitans = hiddenRows.every((card) => card.hero.kind === HeroKind.Titan);
      const collapsedKind = hiddenGolden
        ? `GOLDEN TANK${hidden === 1 ? '' : 'S'}`
        : hiddenTitans ? `ROAD TITAN${hidden === 1 ? '' : 'S'}` : 'NAMED HEROES';
      label.text = hidden > 0 ? `+${hidden} ${collapsedKind}` : '';
      label.position.set(32, team === 0
        ? Math.round(UPPER_CARDS_Y + selected[team].length * (CARD_H + CARD_GAP) + 3)
        : Math.round(this.height / 2 + 216 + selected[team].length * (CARD_H + CARD_GAP) + 3));
    }
    for (let i = used; i < this.cards.length; i++) this.cards[i].root.visible = false;
  }

  private cardForEntity(entity: SimEntity): CardData {
    return {
      team: entity.team,
      hero: entity.hero!,
      hp: entity.maxHp > 0 ? Math.max(0, Math.min(1, entity.hp / entity.maxHp)) : 0,
      fallen: false,
    };
  }

  private makeCard(): CardRow {
    const root = new Container();
    const plate = new Graphics();
    const icon = new Graphics();
    const health = new Graphics();
    const name = new Text({
      text: '',
      style: new TextStyle({
        fontFamily: 'monospace', fontSize: 13, fontWeight: 'bold', fill: GOLD_TOP,
        letterSpacing: 0.8,
      }),
    });
    const stat = new Text({
      text: '',
      style: new TextStyle({ fontFamily: 'monospace', fontSize: 11, fill: 0xc6cbd0 }),
    });
    root.addChild(plate, icon, health, name, stat);
    this.container.addChild(root);
    const row = { root, plate, icon, health, name, stat };
    this.cards.push(row);
    return row;
  }

  private drawCard(row: CardRow, data: CardData, index: number): void {
    const accent = TEAMS[data.team].accent;
    const golden = data.hero.kind === HeroKind.GoldenTank;
    const heroColour = golden ? GOLD : accent;
    const y = data.team === 0
      ? UPPER_CARDS_Y + index * (CARD_H + CARD_GAP)
      : this.height / 2 + 216 + index * (CARD_H + CARD_GAP);
    row.root.position.set(32, Math.round(y));

    row.plate.clear()
      .roundRect(0, 0, CARD_W, CARD_H, 3)
      .fill({ color: 0x080a0c, alpha: 0.9 })
      .rect(0, 0, 4, CARD_H)
      .fill({ color: accent, alpha: 1 })
      .rect(4, 0, CARD_W - 4, 2)
      .fill({ color: heroColour, alpha: data.fallen ? 0.45 : 0.95 });

    row.icon.clear();
    if (golden) {
      // Crown-tank icon: crown over one compact tracked hull.
      row.icon
        .roundRect(12, 22, 30, 12, 2).fill({ color: BRONZE })
        .rect(9, 33, 36, 5).fill({ color: INK })
        .poly([16, 20, 16, 10, 21, 15, 26, 7, 31, 15, 36, 10, 36, 20])
        .fill({ color: data.fallen ? BRONZE : GOLD })
        .rect(17, 20, 18, 2).fill({ color: GOLD_TOP })
        .rect(20, 25, 18, 3).fill({ color: accent });
    } else {
      // Neutral named-unit crest: ownership without borrowing bullion armour.
      row.icon
        .poly([27, 7, 40, 15, 36, 34, 27, 40, 18, 34, 14, 15])
        .fill({ color: data.fallen ? 0x47505a : accent, alpha: 0.95 })
        .poly([27, 13, 34, 18, 32, 30, 27, 34, 22, 30, 20, 18])
        .stroke({ color: 0xf4f7fa, width: 2, alpha: 0.85 });
    }

    row.name.text = compactDonor(data.hero);
    row.name.position.set(52, 6);
    row.name.style.fill = data.fallen ? 0xa77d42 : golden ? GOLD_TOP : 0xf4f7fa;
    const kills = `${data.hero.kills} ${data.hero.kills === 1 ? 'KILL' : 'KILLS'}`;
    /*
     * The golden tank's bounty goes on its card, because that is the ability.
     * A treasury quietly going up is invisible; "+620 GOLD" under the donor's
     * name is the thing the tank is for. See `World.payMidas`.
     */
    const paid = golden && (data.hero.bounty ?? 0) > 0 ? `  ·  +${data.hero.bounty} GOLD` : '';
    row.stat.text = data.fallen
      ? `FALLEN  ·  ${kills}${paid}`
      : `${Math.round(data.hp * 100)}% HP  ·  ${kills}${paid}`;
    row.stat.position.set(52, 25);

    const barX = 151;
    const barW = 87;
    row.health.clear()
      .rect(barX, 36, barW, 4).fill({ color: 0xffffff, alpha: 0.12 })
      .rect(barX, 36, barW * data.hp, 4).fill({ color: data.fallen ? BRONZE : heroColour, alpha: 0.95 });

    // Restrained honour pips: first kill, three kills, first structure.
    const pips = (data.hero.kills >= 1 ? 1 : 0)
      + (data.hero.kills >= 3 ? 1 : 0)
      + (data.hero.structures >= 1 ? 1 : 0);
    for (let i = 0; i < pips; i++) {
      row.health.circle(220 + i * 7, 13, 2).fill({ color: GOLD_TOP, alpha: 0.95 });
    }
  }

  private drawAnnouncement(dt: number): void {
    if (this.pendingAnnouncement && this.announceElapsed >= ANNOUNCE_MIN) {
      this.currentAnnouncement = this.pendingAnnouncement;
      this.pendingAnnouncement = null;
      this.announceElapsed = 0;
    }
    if (!this.currentAnnouncement || this.announceElapsed >= ANNOUNCE_HOLD) {
      this.announcePlate.visible = false;
      this.announceTitle.visible = false;
      this.announceSubtitle.visible = false;
      return;
    }
    this.announceElapsed += dt;
    const announcement = this.currentAnnouncement;
    const alpha = this.reducedMotion ? 1
      : this.announceElapsed < ANNOUNCE_IN ? this.announceElapsed / ANNOUNCE_IN
        : this.announceElapsed > ANNOUNCE_HOLD - ANNOUNCE_OUT
          ? Math.max(0, (ANNOUNCE_HOLD - this.announceElapsed) / ANNOUNCE_OUT)
          : 1;
    const slide = this.reducedMotion || this.announceElapsed >= ANNOUNCE_IN
      ? 0 : (1 - this.announceElapsed / ANNOUNCE_IN) * 18;

    const cx = this.width / 2;
    const cy = announcement.team === 0 ? this.height * 0.34 : this.height * 0.74;
    const w = Math.min(720, this.width - 80);
    const h = 82;
    const x = cx - w / 2;
    const y = cy - h / 2 + slide;
    const accent = TEAMS[announcement.team].accent;
    const colour = announcement.heroKind === HeroKind.GoldenTank ? GOLD : accent;

    this.announcePlate.visible = true;
    this.announceTitle.visible = true;
    this.announceSubtitle.visible = true;
    this.announcePlate.clear()
      .rect(x, y, w, h).fill({ color: 0x050608, alpha: 0.9 * alpha })
      .rect(x, y, w, 3).fill({ color: colour, alpha })
      .rect(x, y + h - 3, w, 3).fill({ color: BRONZE, alpha })
      .rect(x, y, 5, h).fill({ color: accent, alpha });

    this.announceTitle.text = announcement.title;
    this.announceTitle.position.set(cx, y + 13);
    this.announceTitle.style.fill = colour;
    this.announceTitle.alpha = alpha;
    this.announceSubtitle.text = announcement.subtitle;
    this.announceSubtitle.position.set(cx, y + 51);
    this.announceSubtitle.alpha = alpha * 0.9;
  }
}
