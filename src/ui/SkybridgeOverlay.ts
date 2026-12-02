/** Screen-space readout, chatter and merged smoke weather for SKYBRIDGE. */
import { Container, Graphics, Text, TextStyle, TilingSprite } from 'pixi.js';
import { TEAMS } from '../core/Config';
import { SkybridgeSprites } from '../render/SkybridgeSprites';
import { PLATFORM_DURATION, type CommandPlatform } from '../entities/CommandPlatform';
import type { SkybridgeRun } from '../systems/Skybridge';

const INK = 0xf4f1df;
const DIM = 0xa9b0b4;
const GOLD = 0xf0c431;
const PANEL = 0x080b0e;

function style(size: number, fill = INK, align: 'left' | 'center' = 'center'): TextStyle {
  return new TextStyle({
    fontFamily: 'monospace', fontSize: size, fontWeight: 'bold', fill,
    letterSpacing: 1.4, align,
  });
}

function mmss(seconds: number): string {
  const whole = Math.max(0, Math.ceil(seconds));
  return `${String(Math.floor(whole / 60)).padStart(2, '0')}:${String(whole % 60).padStart(2, '0')}`;
}

const CHATTER: readonly [at: number, until: number, text: string][] = [
  [0.25, 1.8, 'SKYBRIDGE ACTUAL — WAVE ONE, YOU ARE CLEARED HOT'],
  [1.85, 3.1, 'ROGER, RUNNING IN. STAND BY.'],
  [4.4, 6.4, 'FLAK IS HEAVY. HOLD THE LINE.'],
  [7.25, 9.65, 'TARGET GRID ACQUIRED. BOMB DOORS OPENING.'],
  [10.05, 12.1, 'BOMBS AWAY. BOMBS AWAY.'],
  [13.0, 15.0, 'THREE IS HIT — THREE IS GOING DOWN'],
  [17.1, 19.5, 'GOOD EFFECT ON TARGET, GOOD EFFECT'],
  [22.0, 24.1, "WAVE ONE OUTBOUND. IT'S YOURS NOW."],
  [24.2, 25.8, 'LZ MARKED. SMOKE IS OUT.'],
  [25.9, 27.4, 'WAVE TWO — YOU ARE CLEARED TO LAND.'],
  [42.2, 45.2, 'SKYBRIDGE COMMAND IS ON STATION'],
] as const;

export class SkybridgeOverlay {
  /** Below HUD, above the rendered battlefield. */
  readonly weather = new Container();
  /** Above HUD: cards are broadcast information, never scenery. */
  readonly interface = new Container();

  private readonly haze: TilingSprite;
  private readonly dimmer = new Graphics();
  private readonly cardBack = new Graphics();
  private readonly readoutBack = new Graphics();
  private readonly chatterBack = new Graphics();
  private readonly title = new Text({ text: '', style: style(28, GOLD) });
  private readonly subtitle = new Text({ text: '', style: style(18, INK) });
  private readonly donor = new Text({ text: '', style: style(16, DIM) });
  private readonly readout = new Text({ text: '', style: style(15, INK, 'left') });
  private readonly chatter = new Text({ text: '', style: style(16, INK) });
  private readonly phaseStamp = new Text({ text: '', style: style(20, GOLD) });

  private width = 1920;
  private height = 1080;
  private safeTop = 0;
  private safeHeight = 1080;
  private drift = 0;
  private suppressed = false;

  constructor(seed: number) {
    const neutral = SkybridgeSprites.bake(seed, TEAMS[0].accent);
    this.haze = new TilingSprite({ texture: neutral.haze, width: 64, height: 64 });
    this.haze.alpha = 0;
    this.weather.eventMode = 'none';
    this.interface.eventMode = 'none';
    this.weather.addChild(this.dimmer, this.haze);
    for (const text of [this.title, this.subtitle, this.donor, this.chatter, this.phaseStamp]) {
      text.anchor.set(0.5, 0.5);
    }
    this.readout.anchor.set(0, 0);
    this.interface.addChild(
      this.cardBack, this.readoutBack, this.chatterBack,
      this.title, this.subtitle, this.donor, this.readout, this.chatter, this.phaseStamp,
    );
    this.interface.visible = false;
  }

  resize(width: number, height: number): void {
    this.width = width;
    this.height = height;
    this.haze.width = width;
    this.haze.height = height;
    this.safeTop = 0;
    this.safeHeight = height;
    this.layout();
  }

  setSafeArea(top: number, height: number): void {
    this.safeTop = Math.max(0, top);
    this.safeHeight = Math.max(80, Math.min(this.height - this.safeTop, height));
    this.layout();
  }

  setSuppressed(suppressed: boolean): void {
    this.suppressed = suppressed;
    this.interface.visible = !suppressed && this.interface.visible;
  }

  update(
    run: SkybridgeRun | null, history: readonly SkybridgeRun[],
    platforms: readonly CommandPlatform[], dt: number,
  ): void {
    const remembered = run ?? history[history.length - 1] ?? null;
    const weathered = remembered !== null && remembered.elapsed >= 10;
    this.drift += dt * 7;
    this.haze.tilePosition.set(Math.round(this.drift), Math.round(this.drift * 0.32));
    const targetHaze = weathered ? 0.19 : 0;
    this.haze.alpha += (targetHaze - this.haze.alpha) * Math.min(1, dt * 1.2);
    this.dimmer.clear();
    if (weathered) {
      // A stable, slight light drop. No full-screen flash at any point.
      this.dimmer.rect(0, 0, this.width, this.height).fill({ color: 0x12151a, alpha: 0.09 });
    }

    this.interface.visible = run !== null && !this.suppressed;
    if (!run || this.suppressed) return;
    const platform = platforms.find((item) => item.skybridgeRunId === run.id) ?? null;
    this.drawCard(run);
    this.drawReadout(run, platform);
    this.drawChatter(run);
    this.layout();
  }

  private drawCard(run: SkybridgeRun): void {
    const t = run.elapsed;
    this.title.visible = false;
    this.subtitle.visible = false;
    this.donor.visible = false;
    this.phaseStamp.visible = false;

    if (t < 3) {
      this.title.text = 'OPERATION SKYBRIDGE';
      this.subtitle.text = 'WAVE ONE INBOUND — BOMBARDMENT';
      this.donor.text = `COMMANDED BY: ${run.donor.toUpperCase()}`;
      this.title.visible = this.subtitle.visible = this.donor.visible = true;
      return;
    }

    const stamp = t < 5 ? 'PHASE 1 · THE APPROACH'
      : t >= 10 && t < 12 ? 'WAVE ONE · CARPET BOMBARDMENT'
        : t >= 24 && t < 26 ? 'LZ MARKERS DEPLOYED'
          : t >= 27 && t < 29 ? 'WAVE TWO · ASSAULT INSERTION'
            : t >= 42 && t < 45 ? 'WAVE THREE · COMMAND'
              : t >= 50 && t < 58 ? 'OPERATION SKYBRIDGE COMPLETE' : '';
    this.phaseStamp.text = stamp;
    this.phaseStamp.visible = stamp !== '';
  }

  private drawReadout(run: SkybridgeRun, platform: CommandPlatform | null): void {
    const head = `OPERATION SKYBRIDGE — ${run.donor.toUpperCase()}`;
    if (run.elapsed < 24) {
      const squadron = Math.max(1, Math.min(5, run.plans.length || 1));
      this.readout.text = [
        head,
        `WAVE ONE · SQUADRON ${squadron} / 5 · ${run.sorties} / 100 SORTIES · ${run.losses} LOST`,
        `BOMBS DROPPED ${run.bombsDropped} · STRUCTURES HIT ${run.structuresHit}`,
      ].join('\n');
    } else if (run.elapsed < 42) {
      this.readout.text = [
        head,
        `WAVE TWO · ${run.pods} / 40 PODS · ${run.podLosses ?? 0} LOST · ${run.troopsLanded ?? 0} TROOPS`,
        `${run.gunships} / 6 GUNSHIPS · ${run.tanks} / 4 TANKS`,
        `WAVE ONE · ${run.sorties} SORTIES · ${run.losses} LOST · ${run.bombsDropped} BOMBS`,
      ].join('\n');
    } else if (run.elapsed < 50 || platform) {
      const state = platform?.platformState.toUpperCase() ?? run.platformState.toUpperCase();
      const remaining = platform?.remaining ?? run.platformRemaining;
      this.readout.text = [
        head,
        `WAVE THREE · COMMAND ${state} · ${mmss(remaining)}`,
        `${run.pods} PODS · ${run.podLosses ?? 0} LOST · ${run.troopsLanded ?? 0} TROOPS · ${run.kills} KILLS`,
      ].join('\n');
    } else {
      this.readout.text = [
        'OPERATION SKYBRIDGE COMPLETE',
        `${run.sorties} SORTIES · ${run.losses} LOST · ${run.bombsDropped} BOMBS · ${run.kills} KILLS`,
        `${run.pods} PODS · ${run.podLosses ?? 0} LOST · ${run.gunships} GUNSHIPS · ${run.tanks} TANKS`,
        `COMMAND HELD ${mmss(PLATFORM_DURATION - run.platformRemaining)}`,
      ].join('\n');
    }
  }

  private drawChatter(run: SkybridgeRun): void {
    const line = CHATTER.find(([at, until]) => run.elapsed >= at && run.elapsed < until);
    let text = line?.[2] ?? '';
    if (text.startsWith('THREE IS HIT') && run.losses === 0) text = '';
    if (run.elapsed >= 10 && run.elapsed < 12 && run.plans.length > 0
      && run.structuresHit === 0) {
      text = 'LIGHT RESISTANCE — PROCEEDING TO PRIMARY';
    }
    const secondary = (run.secondaries ?? []).find(
      (event) => run.elapsed >= event.at && run.elapsed < event.at + 1.25,
    );
    if (secondary) text = 'SECONDARY! SECONDARY!';
    const ramming = run.plans.some((plan) => plan.ramming.some(
      (active, i) => active && run.elapsed >= plan.crashAt[i]
        && run.elapsed < plan.crashAt[i] + 1.5,
    ));
    if (ramming) text = 'BOMBER COMMITTED — IMPACT!';
    this.chatter.text = text;
    this.chatter.visible = text !== '';
  }

  private layout(): void {
    const cx = this.width / 2;
    const cardY = this.safeTop + this.safeHeight * 0.38;
    this.title.position.set(cx, cardY - 30);
    this.subtitle.position.set(cx, cardY + 6);
    this.donor.position.set(cx, cardY + 38);
    this.phaseStamp.position.set(cx, this.safeTop + 58);
    this.readout.position.set(22, this.safeTop + 20);
    this.chatter.position.set(cx, this.safeTop + this.safeHeight - 34);

    this.cardBack.clear();
    if (this.title.visible) {
      const width = Math.min(this.width - 40, 680);
      this.cardBack.rect(cx - width / 2, cardY - 70, width, 138)
        .fill({ color: PANEL, alpha: 0.88 })
        .stroke({ color: GOLD, width: 2, alpha: 0.85 });
      // Hard hazard blocks; no moving smooth gradient.
      for (let x = cx - width / 2; x < cx + width / 2; x += 24) {
        this.cardBack.rect(x, cardY - 70, 12, 7).fill(GOLD);
        this.cardBack.rect(x + 12, cardY + 61, 12, 7).fill(GOLD);
      }
    }

    this.readoutBack.clear();
    if (this.interface.visible) {
      const w = Math.min(this.width - 44, Math.max(420, this.readout.width + 28));
      this.readoutBack.rect(12, this.safeTop + 10, w, this.readout.height + 20)
        .fill({ color: PANEL, alpha: 0.8 })
        .stroke({ color: 0x7b8791, width: 1, alpha: 0.72 });
    }
    this.chatterBack.clear();
    if (this.chatter.visible) {
      const w = Math.min(this.width - 60, this.chatter.width + 54);
      this.chatterBack.rect(cx - w / 2, this.chatter.y - 20, w, 40)
        .fill({ color: PANEL, alpha: 0.76 })
        .stroke({ color: DIM, width: 1, alpha: 0.45 });
    }
  }

  destroy(): void {
    this.weather.destroy({ children: true });
    this.interface.destroy({ children: true });
  }
}
