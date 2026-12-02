/**
 * Coalesced SKYBRIDGE sound bed.
 *
 * Three hundred and forty impact samples would clip, allocate, and turn the
 * carpet into noise. Four continuously-running WebAudio voices carry the whole
 * operation instead: warning siren, engine drone, falling-bomb whistle and a
 * low impact rumble. Their gains are driven by the replicated clock, so every
 * visual beat has an audible counterpart without one node per bomb.
 */
import { AudioBus } from './AudioBus';
import { bombAt, type SkybridgeRun } from '../systems/Skybridge';

interface Voice {
  osc: OscillatorNode;
  gain: GainNode;
}

function approach(param: AudioParam, value: number, now: number, seconds = 0.08): void {
  param.cancelScheduledValues(now);
  param.setValueAtTime(param.value, now);
  param.linearRampToValueAtTime(value, now + seconds);
}

export class SkybridgeAudio {
  private context: AudioContext | null = null;
  private siren: Voice | null = null;
  private drone: Voice | null = null;
  private whistle: Voice | null = null;
  private rumble: Voice | null = null;
  private runId = 0;

  update(run: SkybridgeRun | null): void {
    if (!run) { this.silence(); return; }
    if (!this.ensure()) return;
    const context = this.context;
    if (!context || !this.siren || !this.drone || !this.whistle || !this.rumble) return;
    const now = context.currentTime;
    if (run.id !== this.runId) this.runId = run.id;

    // Warning alternates at an unmistakable two-tone pace, then gets out.
    const warning = run.elapsed < 3;
    const sirenHz = Math.floor(run.elapsed * 2.2) & 1 ? 440 : 330;
    approach(this.siren.osc.frequency, sirenHz, now, 0.06);
    approach(this.siren.gain.gain, warning ? 0.045 : 0, now, 0.12);

    // The sound arrives two seconds before the first silhouette is substantial.
    const engines = run.elapsed >= 3 && run.elapsed < 24.8;
    const swell = Math.min(1, Math.max(0, (run.elapsed - 3) / 6));
    approach(this.drone.osc.frequency, 39 + swell * 17, now, 0.12);
    approach(this.drone.gain.gain, engines ? 0.025 + swell * 0.025 : 0, now, 0.2);

    let falling = 0;
    let fresh = 0;
    for (const plan of run.plans) {
      for (let i = 0; i < 68; i++) {
        const bomb = bombAt(plan, i);
        if (run.elapsed >= bomb.releaseAt && run.elapsed < bomb.impactAt) falling++;
        if (run.elapsed >= bomb.impactAt && run.elapsed < bomb.impactAt + 0.18) fresh++;
      }
    }
    const whistleOn = falling > 0;
    const phase = (run.elapsed * 1.7) % 1;
    approach(this.whistle.osc.frequency, 610 + phase * 720, now, 0.04);
    approach(this.whistle.gain.gain,
      whistleOn ? Math.min(0.032, 0.006 + falling * 0.00065) : 0, now, 0.05);

    // Coalesced bed: the nearest few impacts become one louder, rougher pulse.
    approach(this.rumble.osc.frequency, 31 + Math.min(12, fresh * 1.5), now, 0.03);
    approach(this.rumble.gain.gain,
      fresh > 0 ? Math.min(0.075, 0.018 + fresh * 0.007) : 0.006 * (falling > 0 ? 1 : 0),
      now, fresh > 0 ? 0.025 : 0.16);
  }

  private ensure(): boolean {
    if (this.context) return true;
    const bus = AudioBus.get();
    const context = bus.audioContext();
    const destination = bus.master;
    if (!context || !destination) return false;
    this.context = context;

    const make = (type: OscillatorType, frequency: number): Voice => {
      const osc = context.createOscillator();
      const gain = context.createGain();
      osc.type = type;
      osc.frequency.value = frequency;
      gain.gain.value = 0;
      osc.connect(gain);
      gain.connect(destination);
      osc.start();
      return { osc, gain };
    };
    this.siren = make('square', 330);
    this.drone = make('sawtooth', 42);
    this.whistle = make('sine', 720);
    this.rumble = make('sawtooth', 32);
    return true;
  }

  private silence(): void {
    const context = this.context;
    if (!context) return;
    const now = context.currentTime;
    for (const voice of [this.siren, this.drone, this.whistle, this.rumble]) {
      if (voice) approach(voice.gain.gain, 0, now, 0.18);
    }
  }

  destroy(): void {
    for (const voice of [this.siren, this.drone, this.whistle, this.rumble]) {
      if (!voice) continue;
      try { voice.osc.stop(); } catch { /* already stopped */ }
      voice.osc.disconnect();
      voice.gain.disconnect();
    }
    this.siren = this.drone = this.whistle = this.rumble = null;
    this.context = null;
  }
}
