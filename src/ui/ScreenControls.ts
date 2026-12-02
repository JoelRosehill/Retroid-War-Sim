/**
 * The two controls that live outside the recorded frame.
 *
 * Deliberately DOM rather than Pixi. `captureStream` pulls from the renderer's
 * own buffer, so anything drawn here is invisible to the recording — which is
 * exactly right for operator chrome. A menu button baked into the clip would be
 * noise to everyone watching it.
 *
 *   · a square in the bottom-left that opens the console
 *   · a "resume automatic camera" prompt that only appears once you have taken
 *     manual control, so the way back is always visible without occupying the
 *     screen while the director is doing its job
 */

import { SPEED_MODES } from '../core/Config';

const CSS = `
.sc-layer {
  position: fixed; inset: 0; z-index: 40; pointer-events: none;
  font-family: ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace;
}
/*
 * The settings button is authored art with three states, so it is drawn as a
 * background image rather than built from borders and bars. The rendering hint
 * has to be pixelated or the browser smooths a 64px sprite into mush at 52px.
 */
.sc-menu {
  position: absolute; left: 18px; bottom: 18px; width: 52px; height: 52px;
  pointer-events: auto;
  background: url('/ui/ui_btn_settings_normal.png') center / contain no-repeat;
  image-rendering: pixelated;
}
.sc-menu:hover { background-image: url('/ui/ui_btn_settings_hover.png'); }
.sc-menu:active { background-image: url('/ui/ui_btn_settings_pressed.png'); }
.sc-menu span {
  position: absolute; bottom: -16px; left: 0; width: 52px; text-align: center;
  font-size: 8px; letter-spacing: 2px; color: #45566a; text-transform: uppercase;
}

.sc-camera {
  position: absolute; left: 50%; bottom: 22px; transform: translateX(-50%);
  pointer-events: auto; display: none;
  align-items: center; gap: 10px;
  background: rgba(13, 18, 24, 0.92); border: 1px solid #e8c46a;
  color: #e8c46a; padding: 9px 16px;
  font-size: 11px; letter-spacing: 2px; text-transform: uppercase;
  box-shadow: 0 6px 24px rgba(0,0,0,.5);
}
.sc-camera.shown { display: flex; }
.sc-camera:hover { background: rgba(35, 28, 10, 0.95); }
.sc-camera b { color: #9fb4c7; font-weight: normal; letter-spacing: 1px; }

/* The wrapper is the positioned element; the bar inside it is static, or the
   bar anchors to the wrapper's own zero-height box instead of the viewport. */
.sc-speedwrap { position: absolute; left: 84px; bottom: 18px; pointer-events: auto; }
.sc-speed {
  display: flex; align-items: stretch;
  background: rgba(13, 18, 24, 0.88); border: 1px solid #2c3a48;
}
.sc-speed button {
  background: none; border: none; border-right: 1px solid #1d2833;
  color: #6d8296; padding: 0 14px; min-width: 62px; height: 52px;
  font: 11px ui-monospace, Menlo, monospace; letter-spacing: 2px;
  display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 3px;
  transition: color .12s ease, background .12s ease;
}
.sc-speed button:last-child { border-right: none; }
/*
 * The two lines under the switch: what the speed setting costs, and whose war
 * this page is showing. Stacked rather than inline so neither truncates.
 */
.sc-speedwrap small { display: block; margin-top: 5px; font-size: 11px; letter-spacing: 1px; }
#sc-world { color: #6d8296; }
/* Running its own match while a broadcast is meant to be shared is worth a colour. */
#sc-world.solo { color: #e8a765; }
.sc-speed button:hover { color: #cfe0ee; background: rgba(30, 43, 56, 0.7); }
.sc-speed button.active { color: #e8c46a; background: rgba(35, 28, 10, 0.8); }
.sc-speed button.active .sc-dot { background: #e8c46a; }
.sc-speed .sc-dot {
  width: 16px; height: 2px; background: #37485a; display: block;
}
.sc-speed small {
  position: absolute; left: 0; bottom: -16px; width: 100%; text-align: center;
  font-size: 8px; letter-spacing: 1.5px; color: #45566a; white-space: nowrap;
}

`;

export class ScreenControls {
  private readonly layer: HTMLDivElement;
  private readonly cameraButton: HTMLDivElement;
  private readonly cameraLabel: HTMLElement;
  private manualShown = false;
  private readonly speedNote: HTMLElement;
  private readonly worldNote: HTMLElement;
  private readonly speedButtons: HTMLButtonElement[];
  private speedIndex = -1;

  onOpenMenu: (() => void) | null = null;
  onSelectSpeed: ((index: number) => void) | null = null;
  onResumeAuto: (() => void) | null = null;

  constructor() {
    const style = document.createElement('style');
    style.textContent = CSS;
    document.head.appendChild(style);

    this.layer = document.createElement('div');
    this.layer.className = 'sc-layer';
    this.layer.innerHTML = `
      <div class="sc-menu" id="sc-menu" title="Console">
        <span>Menu</span>
      </div>
      <div class="sc-speedwrap">
        <div class="sc-speed" id="sc-speed">
          ${SPEED_MODES.map((mode, i) => `
            <button data-speed="${i}" title="${mode.note}">
              <span class="sc-dot"></span>${mode.label}
            </button>`).join('')}
        </div>
        <small id="sc-speednote"></small>
        <small id="sc-world"></small>
      </div>
      <div class="sc-camera" id="sc-camera">
        <span>&#9654;&#9654;</span>
        Resume automatic camera
        <b id="sc-mode">manual</b>
      </div>`;
    document.body.appendChild(this.layer);

    this.cameraButton = this.layer.querySelector('#sc-camera') as HTMLDivElement;
    this.cameraLabel = this.layer.querySelector('#sc-mode') as HTMLElement;
    this.speedNote = this.layer.querySelector('#sc-speednote') as HTMLElement;
    this.worldNote = this.layer.querySelector('#sc-world') as HTMLElement;
    this.speedButtons = [...this.layer.querySelectorAll<HTMLButtonElement>('#sc-speed button')];

    for (const button of this.speedButtons) {
      button.addEventListener('click', () => this.onSelectSpeed?.(Number(button.dataset.speed)));
    }
    this.setSpeedIndex(0);

    this.layer.querySelector('#sc-menu')!.addEventListener('click', () => this.onOpenMenu?.());
    this.cameraButton.addEventListener('click', () => {
      this.onResumeAuto?.();
      this.setManual(false, 'auto');
    });
  }

  /**
   * @param manual true whenever the director is not driving itself
   * @param label the mode name, so the prompt says what it is returning from
   */
  setManual(manual: boolean, label: string): void {
    this.cameraLabel.textContent = label.toLowerCase();
    if (manual === this.manualShown) return;
    this.manualShown = manual;
    this.cameraButton.classList.toggle('shown', manual);
  }

  /** Reflect the active speed, including whether the live general is running. */
  setSpeedIndex(index: number): void {
    if (index === this.speedIndex) return;
    this.speedIndex = index;
    this.speedButtons.forEach((button, i) => button.classList.toggle('active', i === index));
    this.speedNote.textContent = SPEED_MODES[index]?.note ?? '';
  }

  /**
   * Say whether this page is watching the shared world or running its own match.
   *
   * It has to be on screen. The difference is invisible otherwise — both look
   * like a war — and the way a page ended up detached was a button that pinned a
   * seed into the URL without saying so, after which the operator station and
   * the broadcast were two unrelated matches that each looked completely fine.
   */
  setWorldState(connected: boolean, detail: string): void {
    this.worldNote.textContent = connected
      ? `shared world · ${detail}`
      : `running locally · ${detail}`;
    this.worldNote.classList.toggle('solo', !connected);
  }

  /** Hide every control, for a clean take. */
  setVisible(visible: boolean): void {
    this.layer.style.display = visible ? '' : 'none';
  }
}
