/**
 * Screen-space overlay: faction readouts, kill feed, match clock and a
 * recording indicator.
 *
 * Drawn in a container outside the camera transform, at integer positions, with
 * a chunky monospace look that survives the video compression social platforms
 * apply.
 */
import { Container, Graphics, Text, TextStyle } from 'pixi.js';
import { CAPITAL_PANEL_W, CapitalPanel } from './CapitalPanel';
import { SAUCER_PANEL_W, SaucerPanel } from './SaucerPanel';
import { MEDIC_PANEL_W, MedicPanel } from './MedicPanel';
import { Colors } from '../render/Palette';
import { TEAMS, type TeamId } from '../core/Config';
import type { World } from '../systems/World';
import type { AISnapshot } from '../ai/AIController';
import type { CommanderView } from '../net/CommanderView';
import { Minimap, type MinimapJumpHandler } from './Minimap';
import { HotspotBar, type HotspotSelectHandler } from './HotspotBar';
import type { CommentaryDirector } from '../spectate/CommentaryDirector';
import { DOCTRINE_POINT_POOL, formatDoctrinePoints } from '../ai/DoctrinePoints';

const PANEL_W = 250;
const PANEL_H = 178;
/** Frame edge to the team panels, and to anything else pinned to a corner. */
const EDGE_MARGIN = 16;
/** Clear space kept either side of anything centred between the two panels. */
const PANEL_GUTTER = 12;
/** Pixels between the four doctrine segment bars. */
const DOCTRINE_GAP = 4;
/** Seconds a general's order holds the lower third, and its fade-out tail. */
const INTENT_HOLD = 9;
const INTENT_FADE = 1.2;

/** Clip advisor text to the panel without wrapping it into the next element. */
/**
 * Room for a line of text inside a team panel: the panel less its padding.
 *
 * The same number the doctrine and research bars are drawn to, so a full bar
 * and a full line of text end on the same pixel.
 */
const PANEL_TEXT_W = PANEL_W - 28;

/**
 * Trim a line until it fits the panel, measured in pixels.
 *
 * A character count is a proxy for width that only holds at one font size, and
 * these lines are drawn at four of them — so `RP 222  1/4 OUTPOSTS  ORBITAL
 * COMMAND`, which had no limit at all, simply ran off the end of the panel with
 * nothing to say it had been cut.
 *
 * Worth being clear that this is not a small-screen bug: the panels are a fixed
 * 250px at every resolution, so the line was too long on a 4K monitor as much
 * as on a 1024x768 one. Rendering the operator station at the window's real
 * size rather than scaling a 1920-wide frame down into it is only what made it
 * visible.
 *
 * Measures on change rather than per frame. These lines turn over a few times a
 * match, so the binary search costs nothing that shows up.
 */
function fitLine(view: Text, full: string, maxWidth = PANEL_TEXT_W): void {
  const cache = view as Text & { fitted?: string };
  if (cache.fitted === full) return;
  cache.fitted = full;

  view.text = full;
  if (full === '' || view.width <= maxWidth) return;

  let lo = 0;
  let hi = full.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    view.text = `${full.slice(0, mid).trimEnd()}…`;
    if (view.width <= maxWidth) lo = mid; else hi = mid - 1;
  }
  view.text = `${full.slice(0, lo).trimEnd()}…`;
}

function label(size: number, color: number, weight: 'normal' | 'bold' = 'normal'): TextStyle {
  return new TextStyle({
    fontFamily: 'monospace',
    fontSize: size,
    fontWeight: weight,
    fill: color,
    letterSpacing: 1.5,
  });
}

interface TeamPanel {
  root: Container;
  coins: Text;
  income: Text;
  forces: Text;
  posture: Text;
  bar: Graphics;
  /** This round's ten-point allocation. */
  doctrine: Text;
  /** Filled segments per category, so the split reads at a glance on video. */
  doctrineBars: Graphics;
  /** The advisor's one-line reasoning. */
  rationale: Text;
  /** Research points, outposts held and the active project. */
  research: Text;
  researchBar: Graphics;
  /** The doctrine the officers are running, and their live operations. */
  play: Text;
}

export class HUD {
  readonly container = new Container();
  /** Everything hidden by the eventual clean-recording `H` control. */
  readonly chrome = new Container();

  private readonly panels: TeamPanel[] = [];
  private readonly clock: Text;
  /** Names the escalation phase once the war stops being a normal one. */
  private readonly phaseLabel: Text;
  private readonly mapLabel: Text;
  private readonly sourceLabel: Text;
  private readonly feed: Text;
  private readonly feedBg: Graphics;
  private readonly banner: Text;
  /** One per side, hidden unless that side has a ship flying. */
  private readonly capitals: CapitalPanel[] = [];
  private readonly saucerPanels: SaucerPanel[] = [];
  private readonly medicPanels: MedicPanel[] = [];
  private readonly recDot: Graphics;
  private readonly recLabel: Text;
  private readonly stats: Text;
  private readonly commentaryBg: Graphics;
  private readonly commentaryText: Text;
  /** The live general's latest order, shown in full when it arrives. */
  private readonly intentBg: Graphics;
  private readonly intentText: Text;
  private intentHold = 0;
  private readonly lastAdvisorRound: [number, number] = [0, 0];
  readonly minimap: Minimap;
  readonly hotspotBar: HotspotBar;

  private showStats = false;
  private chromeEnabled = true;
  private lastUpdateAt = performance.now();
  private tickMs = 0;
  private replayActive = false;
  private recording = false;
  private nextMatchSeconds: number | null = null;
  private recordSeconds = 0;

  constructor(
    private readonly world: World,
    private readonly agents: readonly CommanderView[],
    private readonly commentary?: CommentaryDirector,
  ) {
    this.container.addChild(this.chrome);
    for (const team of TEAMS) this.panels.push(this.buildPanel(team.id));
    for (const team of TEAMS) {
      const panel = new CapitalPanel(world, team.id);
      this.capitals.push(panel);
      this.chrome.addChild(panel.container);
    }
    /*
     * The saucer's panel sits under the capital ship's, on the same side.
     *
     * Both are "a bought thing, and what it is doing" — and both hide
     * themselves when their side has none, so together they take no space at
     * all in the ordinary case. See `SaucerPanel`.
     */
    for (const team of TEAMS) {
      const panel = new SaucerPanel(world, team.id);
      this.saucerPanels.push(panel);
      this.chrome.addChild(panel.container);
    }
    // And the medics' one line, under the saucer's block. Both hide themselves
    // when their side has none, so the column costs nothing in the usual case.
    for (const team of TEAMS) {
      const panel = new MedicPanel(world, team.id);
      this.medicPanels.push(panel);
      this.chrome.addChild(panel.container);
    }

    this.clock = new Text({ text: '00:00', style: label(22, Colors.hudGold, 'bold') });
    this.clock.anchor.set(0.5, 0);
    this.chrome.addChild(this.clock);

    this.phaseLabel = new Text({ text: '', style: label(11, Colors.fireMid, 'bold') });
    this.phaseLabel.anchor.set(0.5, 0);
    this.phaseLabel.visible = false;
    this.chrome.addChild(this.phaseLabel);

    this.mapLabel = new Text({ text: '', style: label(11, Colors.hudText) });
    this.mapLabel.anchor.set(0.5, 0);
    this.chrome.addChild(this.mapLabel);

    this.sourceLabel = new Text({ text: '', style: label(9, 0x54687a) });
    this.sourceLabel.anchor.set(0.5, 0);
    this.chrome.addChild(this.sourceLabel);

    // Backing plate: the feed sits over open terrain, and thin text on grass
    // is the first thing to disappear once a clip is compressed.
    this.feedBg = new Graphics();
    this.chrome.addChild(this.feedBg);

    this.feed = new Text({ text: '', style: label(11, 0x8fa3b4) });
    this.feed.anchor.set(1, 0);
    this.chrome.addChild(this.feed);

    this.banner = new Text({ text: '', style: label(40, Colors.hudGold, 'bold') });
    this.banner.anchor.set(0.5, 0.5);
    this.banner.visible = false;
    this.chrome.addChild(this.banner);

    this.recDot = new Graphics();
    this.chrome.addChild(this.recDot);

    this.recLabel = new Text({ text: '', style: label(12, 0xd0402c, 'bold') });
    this.recLabel.anchor.set(0, 0.5);
    this.chrome.addChild(this.recLabel);

    this.stats = new Text({ text: '', style: label(10, 0x4f6a7b) });
    this.chrome.addChild(this.stats);

    this.commentaryBg = new Graphics();
    this.commentaryBg.visible = false;
    this.chrome.addChild(this.commentaryBg);
    this.commentaryText = new Text({
      text: '',
      style: new TextStyle({
        fontFamily: 'monospace',
        fontSize: 12,
        fontWeight: 'bold',
        fill: Colors.hudText,
        letterSpacing: 1.5,
        align: 'center',
        wordWrap: true,
        wordWrapWidth: 620,
      }),
    });
    this.commentaryText.anchor.set(0.5, 0.5);
    this.commentaryText.visible = false;
    this.chrome.addChild(this.commentaryText);

    this.intentBg = new Graphics();
    this.intentBg.visible = false;
    this.chrome.addChild(this.intentBg);
    this.intentText = new Text({
      text: '',
      style: new TextStyle({
        fontFamily: 'monospace',
        fontSize: 12,
        fontWeight: 'bold',
        fill: Colors.hudText,
        letterSpacing: 1.2,
        align: 'center',
        wordWrap: true,
        wordWrapWidth: 620,
      }),
    });
    this.intentText.anchor.set(0.5, 0.5);
    this.intentText.visible = false;
    this.chrome.addChild(this.intentText);

    this.hotspotBar = new HotspotBar(world.engagements);
    this.chrome.addChild(this.hotspotBar.container);

    this.minimap = new Minimap(world);
    this.chrome.addChild(this.minimap.container);
    for (const agent of agents) {
      this.minimap.addOperationSource(() => agent.officers.live);
    }

  }

  /**
   * Draw the round's ten-point split.
   *
   * Segmented bars rather than bare numbers: on a phone-sized clip the shape of
   * an allocation is legible in a glance where "ATK 6 DEF 1" is not, and the
   * moment a commander swings from economy to attack is exactly the beat worth
   * seeing.
   */
  private updateDoctrine(panel: TeamPanel, snapshot: AISnapshot, accent: number): void {
    const points = snapshot.points;
    fitLine(panel.doctrine, snapshot.advisorRound > 0
      ? `DOCTRINE ${snapshot.advisorRound} ${formatDoctrinePoints(points)}`
      : `DOCTRINE — ${formatDoctrinePoints(points)}`);

    const values = [points.attack, points.defence, points.research, points.economy];
    const trackW = (PANEL_W - 28 - 3 * DOCTRINE_GAP) / 4;

    panel.doctrineBars.clear();
    for (let i = 0; i < values.length; i++) {
      const x = i * (trackW + DOCTRINE_GAP);
      panel.doctrineBars.rect(x, 0, trackW, 4).fill({ color: 0x1a2129 });
      const filled = (values[i] / DOCTRINE_POINT_POOL) * trackW;
      if (filled > 0) panel.doctrineBars.rect(x, 0, filled, 4).fill({ color: accent });
    }

    fitLine(panel.rationale, snapshot.rationale ?? '');

    /*
     * A new order from the live general goes on screen in full.
     *
     * The panel copy is clipped to forty characters, which is enough to show
     * that *something* was decided and far too little to read what — "Push
     * through D2 and C3 to retake contested B4 and relieve pressure on our
     * exposed left" arrives as "Push through D2 and C3 to retake conte". The
     * reasoning is the most interesting thing either commander produces and it
     * was effectively invisible, so a fresh one takes the lower third for a few
     * seconds, in the issuing side's colour.
     */
    if (snapshot.rationale && snapshot.advisorRound > (this.lastAdvisorRound[snapshot.team] ?? 0)) {
      this.lastAdvisorRound[snapshot.team] = snapshot.advisorRound;
      this.intentText.text = `${TEAMS[snapshot.team].short} COMMAND — ${snapshot.rationale}`;
      this.intentText.style.fill = accent;
      this.intentHold = INTENT_HOLD;
    }
  }

  /**
   * Research readout: points, how many capture points are paying for them, and
   * what is being worked on. The outpost count belongs here rather than on the
   * minimap because it is the number that explains the tech gap.
   */
  private updateResearch(panel: TeamPanel, team: TeamId): void {
    const state = this.world.research.snapshot(team);
    const held = this.world.outpostsHeld(team);
    const total = this.world.outposts.length;
    const prefix = `RP ${Math.floor(state.points)}   ${held}/${total} OUTPOSTS   `;

    fitLine(panel.research, state.current
      ? prefix + state.current.name.toUpperCase()
      : `${prefix}${state.completed.size} TECH`);

    const width = PANEL_W - 28;
    panel.researchBar.clear();
    panel.researchBar.rect(0, 0, width, 3).fill({ color: 0x1a2129 });
    if (state.current) {
      panel.researchBar.rect(0, 0, width * state.progress, 3).fill({ color: 0x8fd0c0 });
    }
  }

  /**
   * The doctrine being run and how many operations are open, in the frame.
   *
   * The console carries the full order of battle, but nobody watching a clip
   * opens a console — and "BRIDGEHEAD · 3 OPS" is the one line that explains
   * why the army is doing what it is doing.
   */
  private updatePlay(panel: TeamPanel, team: TeamId): void {
    const agent = this.agents[team];
    const ops = agent?.officers.live.length ?? 0;
    const suffix = `${ops} OP${ops === 1 ? '' : 'S'}`;
    const play = agent?.currentPlay;
    fitLine(panel.play, play ? `${play.toUpperCase()}  ·  ${suffix}` : suffix);
  }

  private buildPanel(team: TeamId): TeamPanel {
    const meta = TEAMS[team];
    const root = new Container();

    const bg = new Graphics();
    bg.rect(0, 0, PANEL_W, PANEL_H).fill({ color: Colors.hudBg, alpha: 0.82 });
    bg.rect(0, 0, PANEL_W, PANEL_H).stroke({ color: Colors.hudLine, width: 1 });
    bg.rect(0, 0, 4, PANEL_H).fill({ color: meta.primary });
    root.addChild(bg);

    const name = new Text({ text: meta.name, style: label(13, meta.accent, 'bold') });
    name.position.set(14, 9);
    root.addChild(name);

    const coins = new Text({ text: '0', style: label(19, Colors.hudGold, 'bold') });
    coins.position.set(14, 28);
    root.addChild(coins);

    const income = new Text({ text: '+0/s', style: label(11, 0x7fa87f) });
    income.position.set(14, 52);
    root.addChild(income);

    const forces = new Text({ text: '', style: label(11, Colors.hudText) });
    forces.position.set(14, 68);
    root.addChild(forces);

    const posture = new Text({ text: '', style: label(11, meta.accent) });
    posture.anchor.set(1, 0);
    posture.position.set(PANEL_W - 12, 28);
    root.addChild(posture);

    const bar = new Graphics();
    bar.position.set(14, 84);
    root.addChild(bar);

    const doctrine = new Text({ text: '', style: label(10, meta.accent) });
    doctrine.position.set(14, 94);
    root.addChild(doctrine);

    const doctrineBars = new Graphics();
    doctrineBars.position.set(14, 108);
    root.addChild(doctrineBars);

    const rationale = new Text({ text: '', style: label(9, 0x7f97ab) });
    rationale.position.set(14, 116);
    root.addChild(rationale);

    const research = new Text({ text: '', style: label(10, 0x8fd0c0) });
    research.position.set(14, 130);
    root.addChild(research);

    const researchBar = new Graphics();
    researchBar.position.set(14, 146);
    root.addChild(researchBar);

    const play = new Text({ text: '', style: label(10, meta.accent) });
    play.position.set(14, 156);
    root.addChild(play);

    this.chrome.addChild(root);
    return {
      root, coins, income, forces, posture, bar,
      doctrine, doctrineBars, rationale, research, researchBar, play,
    };
  }

  setMinimapJumpHandler(handler: MinimapJumpHandler | null): void {
    this.minimap.setJumpHandler(handler);
  }

  setHotspotSelectHandler(handler: HotspotSelectHandler | null): void {
    this.hotspotBar.setSelectHandler(handler);
  }

  setMinimapVisible(visible: boolean): void {
    this.minimap.setVisible(visible);
  }

  toggleMinimap(): boolean {
    return this.minimap.toggle();
  }

  setChromeVisible(visible: boolean): void {
    this.chromeEnabled = visible;
  }

  toggleChrome(): boolean {
    this.chromeEnabled = !this.chromeEnabled;
    return this.chromeEnabled;
  }

  toggleStats(): boolean {
    this.showStats = !this.showStats;
    return this.showStats;
  }

  get chromeVisible(): boolean {
    return this.chromeEnabled;
  }

  /**
   * Seconds until the next match loads, shown under the victory banner.
   *
   * The banner alone leaves a viewer wondering whether the stream has frozen; a
   * countdown says the simulation is about to start again and roughly when.
   */
  setNextMatchCountdown(seconds: number): void {
    this.nextMatchSeconds = seconds;
  }

  /** Reflect real capture state, driven by the Recorder. */
  setRecording(active: boolean, seconds: number): void {
    this.recording = active;
    this.recordSeconds = seconds;
  }

  setRuntimeDiagnostics(tickMs: number, replayActive: boolean): void {
    this.tickMs = tickMs;
    this.replayActive = replayActive;
  }

  resize(width: number, height: number): void {
    this.panels[0].root.position.set(EDGE_MARGIN, EDGE_MARGIN);
    this.panels[1].root.position.set(width - PANEL_W - EDGE_MARGIN, EDGE_MARGIN);

    /*
     * A capital ship's panel sits under its side's own readout.
     *
     * Under rather than beside, because the two belong together: the ship is
     * that side's most expensive asset and its shield, hull and state read as
     * part of that side's situation. Hidden entirely when no ship is flying, so
     * a match without one looks exactly as it always has.
     */
    this.capitals[0].place(EDGE_MARGIN, PANEL_H + 24);
    this.capitals[1].place(width - CAPITAL_PANEL_W - EDGE_MARGIN, PANEL_H + 24);
    // Below the capital panel, whether or not that one is showing: a fixed
    // offset keeps the readout in the same place every time a saucer arrives.
    this.saucerPanels[0].resize(EDGE_MARGIN, PANEL_H + 132);
    this.saucerPanels[1].resize(width - SAUCER_PANEL_W - EDGE_MARGIN, PANEL_H + 132);
    this.medicPanels[0].resize(EDGE_MARGIN, PANEL_H + 216);
    this.medicPanels[1].resize(width - MEDIC_PANEL_W - EDGE_MARGIN, PANEL_H + 216);

    this.clock.position.set(width / 2, 18);
    // Below the map source line, where it cannot crowd the clock or the frame.
    this.phaseLabel.position.set(width / 2, 78);
    this.mapLabel.position.set(width / 2, 46);
    this.sourceLabel.position.set(width / 2, 62);
    this.feed.position.set(width - 16, PANEL_H + 30);
    this.banner.position.set(width / 2, height / 2);
    this.stats.position.set(16, height - 74);
    this.minimap.resize(width, height);
    /*
     * The bar is centred *between* the panels, so the room it has is the gap
     * between them rather than the width of the frame. At 1920 this changes
     * nothing — the gap is 1364 and the bar wants 500 — and at 1024 it is the
     * difference between fitting and lying across both panels.
     */
    this.hotspotBar.resize(
      width,
      height,
      width - (EDGE_MARGIN + PANEL_W) * 2 - PANEL_GUTTER * 2,
    );

    const tall = height > width;

    /*
     * How wide a band centred at the bottom of the frame may be.
     *
     * In landscape it has to clear the minimap in the bottom-right corner, and
     * a centred band only clears a corner by giving up that much room at both
     * ends. In portrait the band is lifted above the minimap instead — see
     * `commentaryY` — so it keeps the whole width.
     *
     * At 1280 and up this is wider than either band asks for and changes
     * nothing. It bites from about 1100 down, which is where the bands used to
     * start crossing the minimap.
     */
    const bandRoom = tall
      ? width - EDGE_MARGIN * 2
      : width - (this.minimap.width + EDGE_MARGIN + PANEL_GUTTER) * 2;

    const commentaryWidth = Math.min(680, bandRoom);
    const commentaryY = tall
      ? height - this.minimap.height - 58
      : height - 46;
    this.commentaryBg.clear()
      .rect(-commentaryWidth / 2, -18, commentaryWidth, 36)
      .fill({ color: Colors.hudBg, alpha: 0.82 })
      .stroke({ color: Colors.hudLine, width: 1, alpha: 0.9 });
    this.commentaryBg.position.set(Math.round(width / 2), Math.round(commentaryY));
    this.commentaryText.position.set(Math.round(width / 2), Math.round(commentaryY));
    this.commentaryText.style.wordWrapWidth = commentaryWidth - 24;

    /*
     * Well clear of the bottom of the frame, not just above the commentary band.
     *
     * Forty-six pixels up put it at the very edge of the canvas, where the
     * operator's speed switch and menu — which live in the DOM, outside the
     * letterboxed picture — sit directly over it on screen. A fixed fraction of
     * the height keeps it inside the picture in every format.
     */
    const intentY = Math.round(height * 0.78);
    const intentW = Math.min(720, bandRoom);
    this.intentBg.clear()
      .rect(-intentW / 2, -22, intentW, 44)
      .fill({ color: Colors.hudBg, alpha: 0.88 })
      .stroke({ color: Colors.hudLine, width: 1, alpha: 0.9 });
    this.intentBg.position.set(Math.round(width / 2), Math.round(intentY));
    this.intentText.position.set(Math.round(width / 2), Math.round(intentY));
    this.intentText.style.wordWrapWidth = intentW - 28;

    this.recDot.clear();
    this.recDot.circle(width / 2 - 46, 27, 5).fill({ color: 0xd0402c });
    this.recLabel.position.set(Math.round(width / 2 - 36), 27);
  }

  update(): void {
    for (const panel of this.capitals) panel.update();
    for (const panel of this.saucerPanels) panel.update();
    for (const panel of this.medicPanels) panel.update();
    const world = this.world;
    const now = performance.now();
    const frameDt = Math.min(0.1, Math.max(0, (now - this.lastUpdateAt) / 1000));
    this.lastUpdateAt = now;
    this.chrome.visible = this.chromeEnabled;

    if (!this.chromeEnabled) return;

    this.minimap.update();
    this.hotspotBar.update(frameDt);

    const minutes = Math.floor(world.elapsed / 60);
    const seconds = Math.floor(world.elapsed % 60);
    this.clock.text = `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;

    /*
     * A clock alone does not tell a viewer that both sides have stopped
     * holding anything back, so the time turns amber when the war goes total.
     */
    if (world.escalation > 0) {
      this.phaseLabel.text = 'TOTAL WAR';
      this.phaseLabel.style.fill = Colors.fireMid;
      this.clock.style.fill = Colors.fireMid;
      this.phaseLabel.visible = true;
    } else {
      this.phaseLabel.visible = false;
      this.clock.style.fill = Colors.hudGold;
    }

    this.mapLabel.text = world.map.name.toUpperCase();
    this.sourceLabel.text = world.map.source === 'authored'
      // No keyboard hints here: this text is inside the recorded frame, and a
      // shortcut prompt in the corner of a clip is noise to everyone watching.
      ? 'AUTHORED TERRAIN'
      : 'PROCEDURAL TERRAIN';

    for (const team of [0, 1] as TeamId[]) {
      const panel = this.panels[team];
      const ledger = world.economy.ledger(team);
      const snapshot = this.agents[team].snapshot();

      panel.coins.text = Math.floor(ledger.coins).toLocaleString();
      panel.income.text = `+${ledger.income.toFixed(1)}/s   ${ledger.rigs} RIG${ledger.rigs === 1 ? '' : 'S'}`;
      fitLine(panel.forces,
        `${world.unitCount(team)} UNITS  ${world.structureCount(team)} STRUCT  T${world.techTier(team)}`);
      panel.posture.text = snapshot.posture;

      this.updateDoctrine(panel, snapshot, TEAMS[team].accent);
      this.updateResearch(panel, team);
      this.updatePlay(panel, team);

      // Headquarters integrity bar.
      const hq = world.structuresOf(team).find((s) => s.asBuilding()?.isHeadquarters);
      const integrity = hq ? hq.healthFraction : 0;
      panel.bar.clear();
      panel.bar.rect(0, 0, PANEL_W - 28, 4).fill({ color: 0x1a2129 });
      panel.bar.rect(0, 0, (PANEL_W - 28) * integrity, 4).fill({
        color: integrity > 0.6 ? Colors.healthGood : integrity > 0.3 ? Colors.healthWarn : Colors.healthBad,
      });
    }

    this.updateFeed();
    this.updateCommentary();

    // The dot means what it says: lit only while a file is actually being
    // written. A decorative always-on indicator in a recording tool is worse
    // than none, because you cannot tell a live take from a dry run.
    this.recDot.visible = this.recording;
    this.recLabel.visible = this.recording;
    if (this.recording) {
      const pulse = 0.45 + 0.55 * (0.5 + 0.5 * Math.sin(performance.now() * 0.006));
      this.recDot.alpha = pulse;
      const s = Math.floor(this.recordSeconds);
      this.recLabel.text = `REC ${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
    }

    // Hold the general's order on screen, then fade it out.
    if (this.intentHold > 0) {
      this.intentHold = Math.max(0, this.intentHold - frameDt);
      const alpha = Math.min(1, this.intentHold / INTENT_FADE);
      this.intentBg.visible = true;
      this.intentText.visible = true;
      this.intentBg.alpha = alpha;
      this.intentText.alpha = alpha;
    } else {
      this.intentBg.visible = false;
      this.intentText.visible = false;
    }

    if (world.winner !== null) {
      this.banner.visible = true;
      const countdown = this.nextMatchSeconds !== null
        ? `\nNEXT BATTLE IN ${this.nextMatchSeconds}`
        : '';
      this.banner.text = `${TEAMS[world.winner].short} VICTORIOUS${countdown}`;
      this.banner.style.fill = TEAMS[world.winner].accent;
      this.banner.style.align = 'center';
    }

    this.stats.visible = this.showStats;
    if (this.showStats) {
      this.stats.text = [
        `projectiles ${world.liveProjectiles}   particles ${world.liveParticles}`,
        `paths queued ${world.paths.queueLength}   served ${world.paths.servedLastTick}`,
        `zoom ${world.camera.zoom.toFixed(2)}   intensity ${world.engagements.intensity.toFixed(2)}`,
        `hotspots ${world.engagements.list.length}   shot ${world.director.subject?.title ?? 'idle'}`,
        `mode ${world.director.modeLabel}   cuts ${world.director.cutEvents.length}`,
        `tick ${this.tickMs.toFixed(2)}ms   tape ${world.replay.frameCount}/300   replay ${this.replayActive ? 'ON' : 'off'}`,
      ].join('\n');
    }
  }

  private updateCommentary(): void {
    const line = this.commentary?.current ?? null;
    this.commentaryBg.visible = !!line;
    this.commentaryText.visible = !!line;
    if (!line) return;
    this.commentaryText.text = line.text;
    this.commentaryText.style.fill = line.team === undefined
      ? Colors.hudText
      : TEAMS[line.team].accent;
    const age = this.world.elapsed - line.at;
    const fadeIn = Math.min(1, age / 0.2);
    const fadeOut = Math.min(1, Math.max(0, (line.dwell - age) / 0.6));
    const alpha = Math.min(fadeIn, fadeOut);
    this.commentaryBg.alpha = alpha;
    this.commentaryText.alpha = alpha;
  }

  private updateFeed(): void {
    const recent = this.world.killFeed.slice(-7);
    const lines = recent.map((event) => {
      const victim = TEAMS[event.victimTeam].short;
      return event.killer
        ? `${event.killer} × ${victim} ${event.victim}`
        : `${victim} ${event.victim} lost`;
    });
    this.feed.text = lines.join('\n');

    this.feedBg.clear();
    if (lines.length === 0) return;
    const w = this.feed.width + 16;
    const h = this.feed.height + 10;
    this.feedBg
      .rect(this.feed.x - w + 8, this.feed.y - 5, w, h)
      .fill({ color: Colors.hudBg, alpha: 0.6 });
  }
}
