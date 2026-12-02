/** Provider-neutral copy/paste workflow for optional broadcast wording. */
import type { CommentaryDirector } from '../spectate/CommentaryDirector';

const CSS = `
.cs-root { position:fixed; inset:0; z-index:55; display:none; place-items:center;
  background:rgba(5,7,10,.88); font-family:ui-monospace,Menlo,Consolas,monospace; color:#9fb4c7; }
.cs-root.open { display:grid; }
.cs-panel { width:min(1050px,94vw); background:#0d1218; border:1px solid #2c3a48;
  padding:20px 22px; box-shadow:0 18px 60px rgba(0,0,0,.65); }
.cs-panel h2 { margin:0 0 5px; color:#e8c46a; font-size:15px; letter-spacing:4px; }
.cs-sub { color:#607589; font-size:11px; line-height:1.6; margin-bottom:14px; }
.cs-grid { display:grid; grid-template-columns:1fr 1fr; gap:16px; }
.cs-grid label { display:block; color:#8298aa; font-size:10px; letter-spacing:2px; margin-bottom:6px; }
.cs-grid textarea { box-sizing:border-box; width:100%; height:280px; resize:vertical; padding:10px;
  border:1px solid #263541; outline:none; background:#070a0e; color:#b5c7d5;
  font:11px/1.5 ui-monospace,Menlo,Consolas,monospace; }
.cs-grid textarea:focus { border-color:#4a657a; }
.cs-row { display:flex; flex-wrap:wrap; gap:8px; margin-top:10px; }
.cs-btn { padding:8px 13px; border:1px solid #314454; background:#17222c; color:#d4e2ec;
  font:10px ui-monospace,Menlo,monospace; letter-spacing:1.4px; }
.cs-btn:hover { background:#21313e; }.cs-btn.primary { border-color:#9a7d38; color:#f1d47d; }
.cs-status { min-height:18px; margin-top:12px; font-size:11px; color:#7fc98a; }
@media(max-width:800px){.cs-grid{grid-template-columns:1fr}.cs-grid textarea{height:210px}}
`;

export class CommentaryStudio {
  private readonly root: HTMLDivElement;
  private readonly prompt: HTMLTextAreaElement;
  private readonly response: HTMLTextAreaElement;
  private readonly status: HTMLDivElement;
  private open = false;
  onVisibilityChange: ((open: boolean) => void) | null = null;

  constructor(private readonly commentary: CommentaryDirector) {
    const style = document.createElement('style');
    style.textContent = CSS;
    document.head.appendChild(style);

    this.root = document.createElement('div');
    this.root.className = 'cs-root';
    this.root.innerHTML = `
      <section class="cs-panel" role="dialog" aria-modal="true" aria-label="Commentary Studio">
        <h2>Commentary Studio</h2>
        <div class="cs-sub">Copy the factual battle log to any model, then paste its JSON lines back. Generated text can change presentation only; tactical control remains local.</div>
        <div class="cs-grid">
          <div><label for="cs-prompt">1 — BATTLE PROMPT</label><textarea id="cs-prompt" readonly></textarea>
            <div class="cs-row"><button class="cs-btn primary" id="cs-copy">COPY PROMPT</button></div></div>
          <div><label for="cs-response">2 — COMMENTARY JSON</label><textarea id="cs-response" placeholder='{"lines":["OPERATION IRON LANCE IS UNDERWAY"]}'></textarea>
            <div class="cs-row"><button class="cs-btn primary" id="cs-apply">APPLY LINES</button><button class="cs-btn" id="cs-close">CLOSE (C)</button></div></div>
        </div><div class="cs-status" id="cs-status"></div>
      </section>`;
    document.body.appendChild(this.root);
    this.prompt = this.root.querySelector('#cs-prompt') as HTMLTextAreaElement;
    this.response = this.root.querySelector('#cs-response') as HTMLTextAreaElement;
    this.status = this.root.querySelector('#cs-status') as HTMLDivElement;
    this.root.querySelector('#cs-copy')!.addEventListener('click', () => void this.copyPrompt());
    this.root.querySelector('#cs-apply')!.addEventListener('click', () => this.apply());
    this.root.querySelector('#cs-close')!.addEventListener('click', () => this.hide());
    this.root.addEventListener('mousedown', (event) => { if (event.target === this.root) this.hide(); });
  }

  show(): void {
    if (this.open) return;
    this.open = true;
    this.prompt.value = this.commentary.buildPrompt();
    this.root.classList.add('open');
    this.onVisibilityChange?.(true);
  }

  hide(): void {
    if (!this.open) return;
    this.open = false;
    this.root.classList.remove('open');
    this.onVisibilityChange?.(false);
  }

  toggle(): void { this.open ? this.hide() : this.show(); }
  get isOpen(): boolean { return this.open; }

  private async copyPrompt(): Promise<void> {
    try {
      await navigator.clipboard.writeText(this.prompt.value);
      this.status.textContent = 'Prompt copied.';
    } catch {
      this.prompt.select();
      this.status.textContent = 'Prompt selected — press Ctrl/Cmd+C.';
    }
  }

  private apply(): void {
    const result = this.commentary.applyGeneratedPack(this.response.value);
    this.status.textContent = result.ok
      ? `${result.accepted} line${result.accepted === 1 ? '' : 's'} accepted.`
      : result.errors.join(' ');
  }
}
