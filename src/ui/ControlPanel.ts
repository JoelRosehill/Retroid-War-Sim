/**
 * The operator's panel: research tree, map settings, recording settings.
 *
 * DOM rather than Pixi, for the same reason Map Studio is: this wants real
 * scrolling, selects and buttons, and — unlike the HUD — it is explicitly *not*
 * part of the recorded frame. It sits over the canvas and pauses the match.
 */
import { TECH_BY_ID, TECH_TREE, type TechNode } from '../data/research';
import type { CommanderView } from '../net/CommanderView';
import { OpState } from '../ai/Operations';

/** Human-readable operation states for the orders table. */
const OP_STATE_LABEL: Readonly<Record<number, string>> = {
  [OpState.Forming]: 'FORMING',
  [OpState.Moving]: 'MOVING',
  [OpState.Executing]: 'ENGAGED',
  [OpState.Succeeded]: 'DONE',
  [OpState.Failed]: 'FAILED',
};
import { MAP_SIZE_PRESETS, TEAMS, type TeamId } from '../core/Config';
import { GIFTS } from '../live/Gifts';
import type { World } from '../systems/World';

/** What happened to a gift sent from the test panel. */
export interface GiftTestResult {
  ok: boolean;
  text: string;
}

export interface RecordingSettings {
  format: 'landscape' | 'vertical' | 'square';
  seed: number;
  advisor: 'deepseek' | 'local';
  mapSize: number;
}

const CSS = `
.cp-root {
  position: fixed; inset: 0; z-index: 60; display: none;
  background: rgba(5, 7, 10, 0.9); backdrop-filter: blur(2px);
  font-family: ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace;
  color: #9fb4c7;
}
.cp-root.open { display: grid; place-items: center; }
.cp-panel {
  width: min(1180px, 95vw); max-height: 92vh; display: flex; flex-direction: column;
  background: #0d1218; border: 1px solid #2c3a48; box-shadow: 0 18px 60px rgba(0,0,0,.6);
}
.cp-head {
  display: flex; align-items: center; gap: 18px;
  padding: 16px 22px 0; border-bottom: 1px solid #1d2833;
}
.cp-head h2 {
  font-size: 15px; letter-spacing: 4px; color: #e8c46a; text-transform: uppercase; margin: 0;
}
.cp-tabs { display: flex; gap: 4px; margin-left: auto; }
.cp-check { display: flex; align-items: center; gap: 8px; color: #cfe0ee; font-size: 12px; }
.cp-check input { width: 14px; height: 14px; accent-color: #e8c46a; }
.cp-gifts { display: grid; grid-template-columns: 1fr 1fr; gap: 18px; }
.cp-giftcol h4 {
  margin: 0 0 8px; padding-bottom: 6px; font-size: 11px; letter-spacing: 2px;
  border-bottom: 2px solid currentColor;
}
.cp-gift {
  display: grid; grid-template-columns: 1fr auto; align-items: center; gap: 10px;
  width: 100%; text-align: left; margin-bottom: 4px;
  background: #16202a; border: 1px solid #2c3a48; color: #cfe0ee;
  padding: 7px 10px; font: 11px ui-monospace, Menlo, monospace; letter-spacing: 1px;
}
.cp-gift:hover { border-color: #e8c46a; color: #e8c46a; }
.cp-gift b { display: block; font-weight: normal; letter-spacing: 1.5px; }
.cp-gift i { display: block; font-style: normal; color: #6d8296; letter-spacing: 0; margin-top: 2px; }
.cp-gift span { color: #e8c46a; white-space: nowrap; }
.cp-giftstatus {
  margin-top: 10px; min-height: 16px; font-size: 11px; letter-spacing: 1px;
  color: #6d8296;
}
.cp-giftstatus.ok { color: #7fd18a; }
.cp-giftstatus.warn { color: #e8c46a; }
.cp-tab {
  background: none; border: none; border-bottom: 2px solid transparent;
  color: #54687a; padding: 8px 14px; font: 11px ui-monospace, Menlo, monospace;
  letter-spacing: 2px; text-transform: uppercase;
}
.cp-tab:hover { color: #9fb4c7; }
.cp-tab.active { color: #e8c46a; border-bottom-color: #e8c46a; }
.cp-body { padding: 20px 22px 22px; overflow: auto; }
.cp-page { display: none; }
.cp-page.active { display: block; }

.cp-teams { display: flex; gap: 10px; margin-bottom: 16px; }
.cp-teambtn {
  background: #16202a; border: 1px solid #2c3a48; color: #cfe0ee;
  padding: 7px 16px; font: 11px ui-monospace, Menlo, monospace;
  letter-spacing: 2px;
}
.cp-teambtn.active { border-color: #e8c46a; color: #e8c46a; }
.cp-summary { font-size: 11px; color: #7f97ab; margin-bottom: 14px; line-height: 1.8; }

.cp-tree { display: flex; gap: 14px; align-items: flex-start; }
.cp-rank { display: flex; flex-direction: column; gap: 10px; min-width: 190px; }
.cp-rank h4 {
  font-size: 9px; letter-spacing: 2px; color: #45566a; text-transform: uppercase;
  margin: 0 0 2px;
}
.cp-node {
  border: 1px solid #23303c; background: #0a0f14; padding: 9px 11px;
}
.cp-node.done { border-color: #3f7a5c; background: #0c1a14; }
.cp-node.active { border-color: #e8c46a; background: #191408; }
.cp-node.ready { border-color: #3d5062; }
.cp-node.locked { opacity: .42; }
.cp-node b { display: block; font-size: 11px; color: #cfe0ee; letter-spacing: 1px; }
.cp-node .cp-cost { float: right; font-size: 10px; color: #e8c46a; }
.cp-node p { margin: 5px 0 0; font-size: 9.5px; line-height: 1.5; color: #6d8296; }
.cp-node .cp-unlocks { margin-top: 6px; font-size: 9px; color: #4f6a7b; word-break: break-word; }
.cp-node .cp-prog { height: 3px; background: #1a2129; margin-top: 7px; }
.cp-node .cp-prog i { display: block; height: 100%; background: #e8c46a; }

.cp-field { margin-bottom: 16px; }
.cp-field label {
  display: block; font-size: 10px; letter-spacing: 2px; color: #7f97ab;
  text-transform: uppercase; margin-bottom: 6px;
}
.cp-field select, .cp-field input {
  width: 260px; background: #070a0e; color: #cfe0ee; border: 1px solid #23303c;
  padding: 8px 10px; font: 12px ui-monospace, Menlo, monospace; outline: none;
}
.cp-hint { font-size: 10px; color: #45566a; margin-top: 5px; line-height: 1.6; }
.cp-row { display: flex; gap: 8px; margin-top: 14px; flex-wrap: wrap; }
.cp-btn {
  background: #16202a; color: #cfe0ee; border: 1px solid #2c3a48;
  padding: 9px 16px; font: 11px ui-monospace, Menlo, monospace;
  letter-spacing: 1.5px; text-transform: uppercase;
}
.cp-btn:hover { background: #1e2b38; border-color: #3d5062; }
.cp-btn.primary { background: #2a4260; border-color: #3f6ea8; color: #dbeaf8; }
.cp-btn.rec { background: #4a1f18; border-color: #a8462f; color: #f0c8bd; }
.cp-foot {
  padding: 12px 22px; border-top: 1px solid #1d2833;
  display: flex; justify-content: space-between; align-items: center;
  font-size: 10px; color: #45566a;
}
.cp-keys span { color: #6d8296; }

.cp-forces { display: grid; grid-template-columns: 1fr 1fr; gap: 18px; }
@media (max-width: 820px) { .cp-forces { grid-template-columns: 1fr; } }
.cp-force { background: #0a0f14; border: 1px solid #23303c; padding: 14px 16px 16px; }
.cp-force h3 { margin: 0 0 12px; font-size: 13px; letter-spacing: 3px; }
.cp-force h4 {
  margin: 16px 0 8px; font-size: 9px; letter-spacing: 2px;
  color: #45566a; text-transform: uppercase;
}
.cp-stat {
  display: flex; justify-content: space-between; gap: 12px;
  font-size: 11px; padding: 3px 0; border-bottom: 1px solid #141b22;
}
.cp-stat span { color: #54687a; }
.cp-stat b { color: #cfe0ee; font-weight: normal; text-align: right; }
.cp-orders { border-left: 2px solid #2c3a48; padding-left: 10px; }
.cp-reason {
  margin: 8px 0 0; font-size: 10.5px; line-height: 1.6; color: #8fd0c0; font-style: italic;
}
.cp-done { font-size: 10px; line-height: 1.8; color: #6d8296; word-break: break-word; }
.cp-done i { color: #45566a; }

.cp-ops { display: grid; grid-template-columns: 1fr 1fr; gap: 18px; margin-bottom: 18px; }
@media (max-width: 820px) { .cp-ops { grid-template-columns: 1fr; } }
.cp-op {
  border: 1px solid #23303c; background: #0a0f14; padding: 8px 10px; margin-bottom: 7px;
}
.cp-op.forming { opacity: .62; }
.cp-op b { font-size: 11px; color: #cfe0ee; letter-spacing: 1px; }
.cp-op .cp-opstate { float: right; font-size: 9px; letter-spacing: 1.5px; }
.cp-op p { margin: 4px 0 0; font-size: 9.5px; color: #6d8296; }
.cp-oplog {
  font-size: 10px; line-height: 1.85; color: #6d8296;
  max-height: 300px; overflow: auto; border-top: 1px solid #1d2833; padding-top: 10px;
}
.cp-oplog div span { color: #45566a; }
.cp-oplog .ev-opened { color: #7fb4e8; }
.cp-oplog .ev-succeeded { color: #7fc98a; }
.cp-oplog .ev-failed { color: #e0705c; }
`;

export class ControlPanel {
  private readonly root: HTMLDivElement;
  private readonly treeHost: HTMLDivElement;
  private readonly forcesHost: HTMLDivElement;
  private readonly ordersHost: HTMLDivElement;
  private readonly summary: HTMLDivElement;
  private readonly recButton: HTMLButtonElement;
  private open = false;
  private viewTeam: TeamId = 0;
  private activeTab = 'forces';

  onVisibilityChange: ((open: boolean) => void) | null = null;
  /** Ask the host to start/stop capture. Returns the new recording state. */
  onToggleRecord: (() => boolean) | null = null;
  onApplySettings: ((settings: RecordingSettings) => void) | null = null;
  /** Opens Map Studio. Wired by Game, since the panel does not own it. */
  onOpenStudio: (() => void) | null = null;
  /** Whether a new seed loads by itself after a victory. */
  onAutoNextChange: ((enabled: boolean) => void) | null = null;
  /**
   * Fires a single test gift into the live feed, and says what became of it.
   *
   * The result is reported rather than assumed: a test gift can only land if
   * this page has somewhere to send it, and when it has not the operator needs
   * to be told so instead of watching a button do nothing.
   */
  onTestGift: ((giftName: string, team: TeamId) => GiftTestResult) | null = null;

  constructor(
    private readonly world: World,
    private readonly agents: readonly CommanderView[],
    private readonly settings: RecordingSettings,
  ) {
    const style = document.createElement('style');
    style.textContent = CSS;
    document.head.appendChild(style);

    this.root = document.createElement('div');
    this.root.className = 'cp-root';
    this.root.innerHTML = this.markup();
    document.body.appendChild(this.root);

    this.treeHost = this.root.querySelector('#cp-tree') as HTMLDivElement;
    this.forcesHost = this.root.querySelector('#cp-forces') as HTMLDivElement;
    this.ordersHost = this.root.querySelector('#cp-orders-live') as HTMLDivElement;
    this.summary = this.root.querySelector('#cp-summary') as HTMLDivElement;
    this.recButton = this.root.querySelector('#cp-record') as HTMLButtonElement;

    this.wire();
  }

  private markup(): string {
    return `
      <div class="cp-panel">
        <div class="cp-head">
          <h2>Command Console</h2>
          <div class="cp-tabs">
            <button class="cp-tab active" data-tab="forces">Forces</button>
            <button class="cp-tab" data-tab="orders">Orders</button>
            <button class="cp-tab" data-tab="research">Research</button>
            <button class="cp-tab" data-tab="map">Map</button>
            <button class="cp-tab" data-tab="gifts">Gifts</button>
            <button class="cp-tab" data-tab="recording">Recording</button>
          </div>
        </div>

        <div class="cp-body">
          <div class="cp-page active" data-page="forces">
            <div id="cp-forces"></div>
          </div>

          <div class="cp-page" data-page="orders">
            <div id="cp-orders-live"></div>
          </div>

          <div class="cp-page" data-page="research">
            <div class="cp-teams">
              <button class="cp-teambtn active" data-team="0">${TEAMS[0].name}</button>
              <button class="cp-teambtn" data-team="1">${TEAMS[1].name}</button>
            </div>
            <div class="cp-summary" id="cp-summary"></div>
            <div class="cp-tree" id="cp-tree"></div>
          </div>

          <div class="cp-page" data-page="map">
            <div class="cp-field">
              <label>Between matches</label>
              <label class="cp-check">
                <input id="cp-auto-next" type="checkbox" checked />
                Load a new seed automatically, ten seconds after a victory
              </label>
              <div class="cp-hint">
                On by default, so the simulation refreshes itself indefinitely
                without anyone reloading the page.
              </div>
            </div>
            <div class="cp-field">
              <label>Map editor</label>
              <button id="cp-open-studio" class="cp-btn">Open Map Studio</button>
              <div class="cp-hint">
                The copy-prompt / paste-terrain workflow. Lives here rather than on
                a hotkey, so a stray keypress cannot pause a running broadcast.
              </div>
            </div>
            <div class="cp-field">
              <label>Seed</label>
              <input id="cp-seed" type="text" value="${this.settings.seed}" />
              <div class="cp-hint">
                Same seed means the same terrain and the same opening.
                Applying reloads the match.
              </div>
            </div>
            <div class="cp-field">
              <label>Battlefield size</label>
              <select id="cp-mapsize">
                ${MAP_SIZE_PRESETS.map((preset) => `<option value="${preset.size}">${preset.size} x ${preset.size} — ${preset.name}: ${preset.note}</option>`).join('')}
              </select>
              <div class="cp-hint">
                Cost scales with the square: 208 is over four times the tiles of 96,
                and terrain baking, pathfinding and the nav grid all scale with it.
                The terrain prompt adapts to the size you pick.
              </div>
            </div>
            <div class="cp-field">
              <label>Strategic advisor</label>
              <select id="cp-advisor">
                <option value="deepseek">DeepSeek (live, varies each round)</option>
                <option value="local">Local only (offline, deterministic)</option>
              </select>
              <div class="cp-hint">
                The advisor spends each side's ten doctrine points every 30 seconds.
                Local play is fully reproducible from the seed.
              </div>
            </div>
            <div class="cp-row">
              <button class="cp-btn primary" id="cp-apply-map">Apply &amp; restart</button>
              <button class="cp-btn" id="cp-random-seed">Random seed</button>
              <button class="cp-btn" id="cp-open-studio">Terrain studio (M)</button>
            </div>
          </div>

          <div class="cp-page" data-page="gifts">
            <div class="cp-field">
              <label>Send a gift as a viewer</label>
              <div class="cp-gifts">
                <div class="cp-giftcol" id="cp-gifts-0"></div>
                <div class="cp-giftcol" id="cp-gifts-1"></div>
              </div>
              <div class="cp-giftstatus" id="cp-gift-status"></div>
              <div class="cp-hint">
                Puts one gift through the live feed exactly as a viewer's would go:
                same queue, same rate limit, same team. The gift decides the side —
                that is how the chat picks one — so each row is the blue gift and its
                red twin at the same price.
                <br /><br />
                Everything sent from here is flagged as simulated on the wire and
                announced as <b>SIMULATED FEED — NOT REAL GIFTS</b> on the broadcast.
                A test that could be mistaken for real viewer money would be worse
                than no test at all.
              </div>
            </div>
          </div>

          <div class="cp-page" data-page="recording">
            <div class="cp-field">
              <label>Output format</label>
              <select id="cp-format">
                <option value="vertical">9:16 vertical — 1080 x 1920 (Reels, Shorts, TikTok)</option>
                <option value="landscape">16:9 landscape — 1920 x 1080 (YouTube)</option>
                <option value="square">1:1 square — 1080 x 1080</option>
              </select>
              <div class="cp-hint">
                Capture comes from the renderer's own buffer, so the file is exactly
                this resolution no matter how the window is sized. Changing it reloads.
              </div>
            </div>
            <div class="cp-row">
              <button class="cp-btn rec" id="cp-record">Start recording (R)</button>
              <button class="cp-btn primary" id="cp-apply-format">Apply format &amp; restart</button>
            </div>
            <div class="cp-hint" style="margin-top:16px">
              VP9 webm at 18 Mbit/s. H hides all HUD chrome for a clean take;
              the recording indicator is lit only while a file is being written.
            </div>
          </div>
        </div>

        <div class="cp-foot">
          <span class="cp-keys">
            <span>O</span> console &nbsp; <span>M</span> terrain &nbsp; <span>C</span> commentary
            &nbsp; <span>R</span> record &nbsp; <span>H</span> hide HUD &nbsp; <span>Space</span> pause
          </span>
          <button class="cp-btn" id="cp-close">Close (O)</button>
        </div>
      </div>`;
  }

  private wire(): void {
    for (const tab of this.root.querySelectorAll<HTMLButtonElement>('.cp-tab')) {
      tab.addEventListener('click', () => this.selectTab(tab.dataset.tab ?? 'research'));
    }
    for (const button of this.root.querySelectorAll<HTMLButtonElement>('.cp-teambtn')) {
      button.addEventListener('click', () => {
        this.viewTeam = Number(button.dataset.team) as TeamId;
        for (const other of this.root.querySelectorAll('.cp-teambtn')) {
          other.classList.toggle('active', other === button);
        }
        this.renderTree();
      });
    }

    this.root.querySelector('#cp-close')!.addEventListener('click', () => this.hide());
    this.root.addEventListener('mousedown', (e) => { if (e.target === this.root) this.hide(); });

    const seedInput = this.root.querySelector('#cp-seed') as HTMLInputElement;
    const advisorSelect = this.root.querySelector('#cp-advisor') as HTMLSelectElement;
    const formatSelect = this.root.querySelector('#cp-format') as HTMLSelectElement;
    const sizeSelect = this.root.querySelector('#cp-mapsize') as HTMLSelectElement;
    advisorSelect.value = this.settings.advisor;
    formatSelect.value = this.settings.format;
    sizeSelect.value = String(this.settings.mapSize);

    this.root.querySelector('#cp-random-seed')!.addEventListener('click', () => {
      seedInput.value = String((Math.random() * 0xffffffff) >>> 0);
    });
    const apply = () => {
      const seed = Number(seedInput.value);
      this.onApplySettings?.({
        seed: Number.isFinite(seed) ? seed >>> 0 : this.settings.seed,
        advisor: advisorSelect.value === 'local' ? 'local' : 'deepseek',
        format: formatSelect.value as RecordingSettings['format'],
        mapSize: Number(sizeSelect.value),
      });
    };
    this.root.querySelector('#cp-apply-map')!.addEventListener('click', apply);
    this.root.querySelector('#cp-apply-format')!.addEventListener('click', apply);

    this.root.querySelector('#cp-open-studio')!.addEventListener('click', () => {
      this.hide();
      this.onOpenStudio?.();
    });

    const autoNext = this.root.querySelector('#cp-auto-next') as HTMLInputElement;
    autoNext.addEventListener('change', () => this.onAutoNextChange?.(autoNext.checked));

    /*
     * One button per gift, per side.
     *
     * The effects are worth being able to trigger deliberately — a nuke at the
     * front or a commander joining a push is hard to catch by waiting for a
     * viewer to send one, and impossible to catch twice in the same place.
     */
    for (const team of [0, 1] as TeamId[]) {
      const column = this.root.querySelector(`#cp-gifts-${team}`)!;
      const heading = document.createElement('h4');
      heading.textContent = TEAMS[team].name;
      heading.style.color = `#${TEAMS[team].accent.toString(16).padStart(6, '0')}`;
      column.appendChild(heading);

      /*
       * A side's own gifts, cheapest first, each with what it does and what it
       * costs. The two columns are the table as the audience meets it: a viewer
       * does not choose an effect and then a team, they choose a *button*, and
       * the button is already on a side.
       */
      const mine = GIFTS
        .filter((gift) => gift.team === team)
        .sort((a, b) => a.coins - b.coins);

      for (const gift of mine) {
        const button = document.createElement('button');
        button.className = 'cp-gift';
        button.innerHTML =
          `<span style="grid-column:1"><b>${escapeHtml(gift.name.toUpperCase())}</b>`
          + `<i>${escapeHtml(gift.blurb)}</i></span>`
          + `<span>${gift.coins.toLocaleString()}</span>`;
        button.addEventListener('click', () => {
          const result = this.onTestGift?.(gift.name, team);
          if (!result) return;
          const status = this.root.querySelector('#cp-gift-status') as HTMLElement;
          status.className = `cp-giftstatus ${result.ok ? 'ok' : 'warn'}`;
          status.textContent = result.text;
        });
        column.appendChild(button);
      }
    }

    this.recButton.addEventListener('click', () => {
      const recording = this.onToggleRecord?.() ?? false;
      this.recButton.textContent = recording ? 'Stop recording (R)' : 'Start recording (R)';
    });
  }

  private selectTab(tab: string): void {
    this.activeTab = tab;
    for (const button of this.root.querySelectorAll<HTMLElement>('.cp-tab')) {
      button.classList.toggle('active', button.dataset.tab === tab);
    }
    for (const page of this.root.querySelectorAll<HTMLElement>('.cp-page')) {
      page.classList.toggle('active', page.dataset.page === tab);
    }
    if (tab === 'research') this.renderTree();
    if (tab === 'forces') this.renderForces();
    if (tab === 'orders') this.renderOrders();
  }

  /**
   * Both sides side by side: what they have, what they know, and what their
   * general last told them to do. This is the screen that answers "why is that
   * happening", which no amount of watching the battlefield will.
   */
  private renderForces(): void {
    const world = this.world;
    const columns = ([0, 1] as TeamId[]).map((team) => {
      const meta = TEAMS[team];
      const agent = this.agents[team];
      const snap = agent?.snapshot();
      const ledger = world.economy.ledger(team);
      const research = world.research.snapshot(team);
      const held = world.outpostsHeld(team);

      const done = [...research.completed];
      const points = snap ? snap.points : null;

      return `
        <div class="cp-force" style="border-top:2px solid #${meta.primary.toString(16).padStart(6, '0')}">
          <h3 style="color:#${meta.accent.toString(16).padStart(6, '0')}">${meta.name}</h3>

          <div class="cp-stat"><span>Coins</span><b>${Math.floor(ledger.coins).toLocaleString()}</b></div>
          <div class="cp-stat"><span>Income</span><b>+${ledger.income.toFixed(1)}/s · ${ledger.rigs} rigs</b></div>
          <div class="cp-stat"><span>Forces</span><b>${world.unitCount(team)} units · ${world.structureCount(team)} structures</b></div>
          <div class="cp-stat"><span>Outposts</span><b>${held} of ${world.outposts.length} · ${research.yieldPerSecond.toFixed(2)} RP/s</b></div>
          <div class="cp-stat"><span>Research</span><b>${Math.floor(research.points)} RP · ${done.length} of ${TECH_TREE.length} complete</b></div>
          <div class="cp-stat"><span>Working on</span><b>${research.current ? escapeHtml(research.current.name) + ' (' + Math.round(research.progress * 100) + '%)' : '—'}</b></div>

          <h4>General's orders</h4>
          ${snap ? `
            <div class="cp-orders">
              <div class="cp-stat"><span>Operation</span><b>${snap.operation ? escapeHtml(snap.operation) : '—'}</b></div>
              <div class="cp-stat"><span>Stance</span><b>${snap.stance} · ${snap.attackPattern}</b></div>
              <div class="cp-stat"><span>Posture</span><b>${snap.posture}${snap.target ? ' → ' + escapeHtml(snap.target) : ''}</b></div>
              <div class="cp-stat"><span>Doctrine</span><b>${points ? `ATK ${points.attack} · DEF ${points.defence} · RES ${points.research} · ECO ${points.economy}` : '—'}</b></div>
              <div class="cp-stat"><span>Advice round</span><b>${snap.advisorRound > 0 ? snap.advisorRound + ' (DeepSeek)' : 'local doctrine'}</b></div>
              <p class="cp-reason">${snap.rationale ? '“' + escapeHtml(snap.rationale) + '”' : 'No reasoning issued yet.'}</p>
            </div>` : '<p class="cp-reason">No commander attached.</p>'}

          <h4>Researched</h4>
          <div class="cp-done">${done.length === 0 ? '<i>nothing yet</i>'
            : done.map((id) => escapeHtml(TECH_BY_ID.get(id)?.name ?? id)).join(' · ')}</div>
        </div>`;
    });
    this.forcesHost.innerHTML = `<div class="cp-forces">${columns.join('')}</div>`;
  }

  /**
   * Live operations for both sides, and the running log beneath them.
   *
   * This is the screen that proves the command layer is real: every shape on
   * the strategy overlay has a row here, and every state change is timestamped.
   * If the army looks like it is doing nothing, this says whether nothing was
   * ordered or the order was ignored.
   */
  private renderOrders(): void {
    const columns = ([0, 1] as TeamId[]).map((team) => {
      const meta = TEAMS[team];
      const agent = this.agents[team];
      const ops = agent?.officers.live ?? [];

      const cards = ops.length === 0
        ? '<p class="cp-reason">No operations open.</p>'
        : ops.map((op) => {
          const state = OP_STATE_LABEL[op.state] ?? '';
          const forming = op.state === OpState.Forming ? ' forming' : '';
          return `
            <div class="cp-op${forming}">
              <span class="cp-opstate" style="color:#${meta.accent.toString(16).padStart(6, '0')}">${state}</span>
              <b>${escapeHtml(op.name)}</b>
              <p>${op.members.size} of ${op.wanted} assigned
                &nbsp;·&nbsp; ${escapeHtml(op.rationale)}
                &nbsp;·&nbsp; at ${op.gx.toFixed(0)},${op.gy.toFixed(0)}</p>
            </div>`;
        }).join('');

      return `
        <div class="cp-force" style="border-top:2px solid #${meta.primary.toString(16).padStart(6, '0')}">
          <h3 style="color:#${meta.accent.toString(16).padStart(6, '0')}">${meta.name}</h3>
          <div class="cp-stat"><span>Current play</span><b>${escapeHtml(agent?.currentPlay ?? '—')}</b></div>
          <h4>Live operations</h4>
          ${cards}
        </div>`;
    });

    const log = this.world.operationLog.recent(50).map((entry) => {
      const minutes = Math.floor(entry.at / 60);
      const seconds = Math.floor(entry.at % 60);
      const stamp = `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
      const side = TEAMS[entry.team].short;
      return `<div><span>${stamp}</span> ${side}
        <span class="ev-${entry.event}">${entry.event.toUpperCase()}</span>
        ${escapeHtml(entry.name)} — ${escapeHtml(entry.detail)}</div>`;
    }).join('');

    this.ordersHost.innerHTML = `
      <div class="cp-ops">${columns.join('')}</div>
      <h4 style="font-size:9px;letter-spacing:2px;color:#45566a;text-transform:uppercase;margin:0 0 6px">
        Operations log — press G in game to see these drawn on the map
      </h4>
      <div class="cp-oplog">${log || '<div><span>nothing logged yet</span></div>'}</div>`;
  }

  /** Group nodes by depth so the tree reads left to right as it deepens. */
  private renderTree(): void {
    const team = this.viewTeam;
    const research = this.world.research;
    const state = research.snapshot(team);
    const ready = new Set(research.available(team).map((node) => node.id));

    const held = this.world.outpostsHeld(team);
    const total = this.world.outposts.length;
    this.summary.innerHTML = `
      <div><b style="color:#8fd0c0">${Math.floor(state.points)} RP</b>
        &nbsp;·&nbsp; +${state.yieldPerSecond.toFixed(2)}/s from
        <b>${held} of ${total}</b> outposts
        &nbsp;·&nbsp; ${state.completed.size} of ${TECH_TREE.length} complete</div>
      <div>Research points come only from the four contested outposts.
        Hold none and the tree stops, whatever the coin balance says.</div>`;

    const ranks = new Map<number, TechNode[]>();
    for (const node of TECH_TREE) {
      const list = ranks.get(node.depth) ?? [];
      list.push(node);
      ranks.set(node.depth, list);
    }

    const columns: string[] = [];
    for (const depth of [...ranks.keys()].sort((a, b) => a - b)) {
      const cards = (ranks.get(depth) ?? []).map((node) => {
        const done = state.completed.has(node.id);
        const active = state.current?.id === node.id;
        const klass = done ? 'done' : active ? 'active' : ready.has(node.id) ? 'ready' : 'locked';
        const progress = active ? Math.round(state.progress * 100) : 0;
        return `
          <div class="cp-node ${klass}">
            <span class="cp-cost">${done ? 'DONE' : `${node.cost} RP`}</span>
            <b>${escapeHtml(node.name)}</b>
            <p>${escapeHtml(node.blurb)}</p>
            <div class="cp-unlocks">${node.unlocks.map(escapeHtml).join(' · ')}</div>
            ${active ? `<div class="cp-prog"><i style="width:${progress}%"></i></div>` : ''}
          </div>`;
      }).join('');
      columns.push(`<div class="cp-rank"><h4>Rank ${depth + 1}</h4>${cards}</div>`);
    }
    this.treeHost.innerHTML = columns.join('');
  }

  show(): void {
    this.open = true;
    this.root.classList.add('open');
    if (this.activeTab === 'research') this.renderTree();
    if (this.activeTab === 'forces') this.renderForces();
    if (this.activeTab === 'orders') this.renderOrders();
    this.onVisibilityChange?.(true);
  }

  hide(): void {
    this.open = false;
    this.root.classList.remove('open');
    this.onVisibilityChange?.(false);
  }

  toggle(): void {
    if (this.open) this.hide(); else this.show();
  }

  get isOpen(): boolean { return this.open; }

  /** Refresh live numbers while the panel is open and the match is paused. */
  update(): void {
    if (!this.open) return;
    if (this.activeTab === 'research') this.renderTree();
    if (this.activeTab === 'forces') this.renderForces();
    if (this.activeTab === 'orders') this.renderOrders();
  }
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
}
