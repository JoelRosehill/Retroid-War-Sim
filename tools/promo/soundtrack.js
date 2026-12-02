/**
 * The promo's sound: an original trap beat written against the edit, the
 * voiceover over it, and the hits that sell the cuts.
 *
 * Everything is synthesised in an OfflineAudioContext, so there is nothing to
 * license and nothing to line up by ear — the music is *scored to the cut*:
 *
 *   * every cut lands on a beat, with a whoosh into it and a hit on it;
 *   * the arrangement climbs with the price ladder: kick, hats and 808 for the
 *     cheap gifts, a clap and busier hats in the middle, an arp and open hats
 *     for the expensive ones, and a dominant chord under the last one before
 *     the nuke, so the ear hears that something has to resolve;
 *   * the nuke gets what the game itself does: the beat drops out, a countdown
 *     beeps, a moment of silence, and the boom lands on the flash frame;
 *   * the music ducks under every line of voice.
 *
 * Phone speakers cannot reproduce an 808's fundamental, so the bass is driven
 * into saturation and doubled an octave up — that is what makes it audible on
 * the device the video will actually be watched on.
 */

export const SAMPLE_RATE = 48000;

/*
 * Measured, not guessed: at 0.62 / 0.36 the music ran 4 dB *over* the voice
 * while it spoke. These put the voice 8-10 dB clear in the speech band.
 */
const MUSIC_LEVEL = 0.5;
const DUCKED = 0.16;

const A = { root: 55.0, notes: [220.0, 261.63, 329.63] };
const F = { root: 43.65, notes: [174.61, 220.0, 261.63] };
const C = { root: 65.41, notes: [261.63, 329.63, 392.0] };
const G = { root: 49.0, notes: [196.0, 246.94, 293.66] };
const E = { root: 41.2, notes: [164.81, 207.65, 246.94] };
export const CHORDS = { A, F, C, G, E };

/**
 * Decode voice clips to buffers at the soundtrack's rate, silence trimmed.
 *
 * The speech service pads every clip — about a fifth of a second before the
 * first word and most of a second after the last — and the edit times each
 * cut off a clip's length, so the padding would be paid for twice over.
 */
export async function decodeClips(urls) {
  const ctx = new OfflineAudioContext(2, SAMPLE_RATE, SAMPLE_RATE);
  const out = new Map();
  for (const [name, url] of Object.entries(urls)) {
    const data = await (await fetch(url)).arrayBuffer();
    const raw = await ctx.decodeAudioData(data);
    let first = raw.length;
    let last = 0;
    for (let ch = 0; ch < raw.numberOfChannels; ch++) {
      const d = raw.getChannelData(ch);
      for (let i = 0; i < d.length; i++) {
        if (Math.abs(d[i]) > 0.006) { first = Math.min(first, i); last = Math.max(last, i); }
      }
    }
    const from = Math.max(0, first - Math.round(0.03 * SAMPLE_RATE));
    const to = Math.min(raw.length, last + Math.round(0.08 * SAMPLE_RATE));
    const trimmed = ctx.createBuffer(raw.numberOfChannels, Math.max(1, to - from), SAMPLE_RATE);
    for (let ch = 0; ch < raw.numberOfChannels; ch++) {
      trimmed.copyToChannel(raw.getChannelData(ch).subarray(from, to), ch);
    }
    out.set(name, trimmed);
  }
  return out;
}

function curve(drive) {
  const n = 2048;
  const c = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    c[i] = Math.tanh(drive * x) / Math.tanh(drive);
  }
  return c;
}

/**
 * @param {{
 *   duration: number, beat: number,
 *   segments: { start: number, beats: number, kind: 'hook'|'tier'|'nuke'|'end',
 *               level: number, chord: keyof CHORDS, impact?: number }[],
 *   voice: { buffer: AudioBuffer, at: number }[],
 * }} plan  all times in seconds from the start of the video
 * @returns {Promise<AudioBuffer>}
 */
export async function renderSoundtrack(plan, { mute = {} } = {}) {
  const length = Math.ceil(plan.duration * SAMPLE_RATE);
  const ctx = new OfflineAudioContext(2, length, SAMPLE_RATE);

  // --- buses ------------------------------------------------------------------
  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = -3;
  limiter.knee.value = 0;
  limiter.ratio.value = 20;
  limiter.attack.value = 0.002;
  limiter.release.value = 0.08;
  limiter.connect(ctx.destination);

  const glue = ctx.createDynamicsCompressor();
  glue.threshold.value = -16;
  glue.knee.value = 8;
  glue.ratio.value = 3;
  glue.attack.value = 0.006;
  glue.release.value = 0.2;
  glue.connect(limiter);

  const music = ctx.createGain();
  music.gain.value = MUSIC_LEVEL;
  music.connect(glue);
  const sfx = ctx.createGain();
  sfx.gain.value = 0.85;
  sfx.connect(glue);

  // Reverb: a stereo burst of decaying noise.
  const verb = ctx.createConvolver();
  const ir = ctx.createBuffer(2, Math.floor(SAMPLE_RATE * 2.2), SAMPLE_RATE);
  for (let ch = 0; ch < 2; ch++) {
    const d = ir.getChannelData(ch);
    for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / d.length) ** 3.2;
  }
  verb.buffer = ir;
  const verbReturn = ctx.createGain();
  verbReturn.gain.value = 0.32;
  verb.connect(verbReturn).connect(glue);

  // The voice: rumble cut, a little presence, even level.
  const voiceIn = ctx.createGain();
  const hp = ctx.createBiquadFilter();
  hp.type = 'highpass';
  hp.frequency.value = 90;
  const presence = ctx.createBiquadFilter();
  presence.type = 'peaking';
  presence.frequency.value = 3200;
  presence.gain.value = 3;
  const voiceComp = ctx.createDynamicsCompressor();
  voiceComp.threshold.value = -22;
  voiceComp.ratio.value = 3.5;
  voiceComp.attack.value = 0.003;
  voiceComp.release.value = 0.12;
  const voiceGain = ctx.createGain();
  voiceGain.gain.value = 2.4;
  voiceIn.connect(hp).connect(presence).connect(voiceComp).connect(voiceGain).connect(limiter);

  const noise = ctx.createBuffer(1, SAMPLE_RATE * 2, SAMPLE_RATE);
  const nd = noise.getChannelData(0);
  for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;

  // --- building blocks ----------------------------------------------------------
  const env = (param, t, peak, attack, decay, floor = 0.0001) => {
    param.setValueAtTime(floor, t);
    param.exponentialRampToValueAtTime(peak, t + attack);
    param.exponentialRampToValueAtTime(floor, t + attack + decay);
  };
  const noiseSource = (t, dur) => {
    const s = ctx.createBufferSource();
    s.buffer = noise;
    s.loop = true;
    s.start(t, Math.random() * 1.5);
    s.stop(t + dur);
    return s;
  };
  const filter = (type, frequency, q = 0.7) => {
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = frequency;
    f.Q.value = q;
    return f;
  };
  const shaper = (drive) => {
    const w = ctx.createWaveShaper();
    w.curve = curve(drive);
    w.oversample = '2x';
    return w;
  };

  const kick = (t, vel = 1) => {
    const o = ctx.createOscillator();
    o.frequency.setValueAtTime(165, t);
    o.frequency.exponentialRampToValueAtTime(46, t + 0.1);
    const g = ctx.createGain();
    env(g.gain, t, vel, 0.003, 0.42);
    o.connect(shaper(2.2)).connect(g).connect(music);
    o.start(t);
    o.stop(t + 0.5);
    const click = ctx.createGain();
    env(click.gain, t, 0.3 * vel, 0.001, 0.02);
    noiseSource(t, 0.04).connect(filter('highpass', 2500)).connect(click).connect(music);
  };

  const clap = (t, vel = 1) => {
    for (let i = 0; i < 3; i++) {
      const g = ctx.createGain();
      env(g.gain, t + i * 0.011, 0.7 * vel, 0.001, i === 2 ? 0.2 : 0.02);
      const src = noiseSource(t + i * 0.011, 0.3);
      src.connect(filter('bandpass', 1500, 0.8)).connect(g);
      g.connect(music);
      g.connect(verb);
    }
    const body = ctx.createOscillator();
    body.type = 'triangle';
    body.frequency.value = 190;
    const bg = ctx.createGain();
    env(bg.gain, t, 0.3 * vel, 0.002, 0.1);
    body.connect(bg).connect(music);
    body.start(t);
    body.stop(t + 0.15);
  };

  const hat = (t, vel = 0.3, open = false) => {
    const g = ctx.createGain();
    env(g.gain, t, vel, 0.001, open ? 0.24 : 0.035);
    noiseSource(t, open ? 0.3 : 0.06).connect(filter('highpass', 7600)).connect(g).connect(music);
  };

  const bass = (t, freq, dur, vel = 0.9) => {
    const o = ctx.createOscillator();
    o.frequency.setValueAtTime(freq * 1.5, t);
    o.frequency.exponentialRampToValueAtTime(freq, t + 0.04);
    const up = ctx.createOscillator();
    up.type = 'triangle';
    up.frequency.value = freq * 2;
    const upGain = ctx.createGain();
    upGain.gain.value = 0.35;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vel, t + 0.006);
    g.gain.exponentialRampToValueAtTime(vel * 0.6, t + 0.3);
    g.gain.setValueAtTime(vel * 0.6, t + Math.max(0.31, dur - 0.06));
    g.gain.exponentialRampToValueAtTime(0.0001, t + Math.max(0.37, dur));
    const drive = shaper(3.5);
    o.connect(drive);
    up.connect(upGain).connect(drive);
    drive.connect(g).connect(music);
    for (const osc of [o, up]) { osc.start(t); osc.stop(t + Math.max(0.4, dur) + 0.05); }
  };

  const pad = (t, dur, chord, level = 0.05) => {
    chord.notes.forEach((f, i) => {
      for (const cents of [-8, 8]) {
        const o = ctx.createOscillator();
        o.type = 'sawtooth';
        o.frequency.value = f;
        o.detune.value = cents;
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(level, t + 0.18);
        g.gain.setValueAtTime(level, t + dur - 0.1);
        g.gain.linearRampToValueAtTime(0.0001, t + dur + 0.05);
        const pan = ctx.createStereoPanner();
        pan.pan.value = (i - 1) * 0.5 + cents / 40;
        o.connect(filter('lowpass', 1300)).connect(g).connect(pan).connect(music);
        pan.connect(verb);
        o.start(t);
        o.stop(t + dur + 0.1);
      }
    });
  };

  const pluck = (t, freq, vel = 0.09) => {
    const o = ctx.createOscillator();
    o.type = 'square';
    o.frequency.value = freq;
    const lp = filter('lowpass', 800, 4);
    lp.frequency.setValueAtTime(4200, t);
    lp.frequency.exponentialRampToValueAtTime(700, t + 0.12);
    const g = ctx.createGain();
    env(g.gain, t, vel, 0.002, 0.13);
    o.connect(lp).connect(g).connect(music);
    g.connect(verb);
    o.start(t);
    o.stop(t + 0.18);
  };

  const whoosh = (end, dur = 0.32) => {
    const t = end - dur;
    const bp = filter('bandpass', 400, 1.3);
    bp.frequency.setValueAtTime(350, t);
    bp.frequency.exponentialRampToValueAtTime(6500, end);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.45, end - 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, end + 0.06);
    const pan = ctx.createStereoPanner();
    pan.pan.setValueAtTime(-0.7, t);
    pan.pan.linearRampToValueAtTime(0.7, end);
    noiseSource(t, dur + 0.1).connect(bp).connect(g).connect(pan).connect(sfx);
  };

  const hit = (t, vel = 1) => {
    const o = ctx.createOscillator();
    o.frequency.setValueAtTime(120, t);
    o.frequency.exponentialRampToValueAtTime(42, t + 0.28);
    const g = ctx.createGain();
    env(g.gain, t, 0.95 * vel, 0.002, 0.55);
    o.connect(shaper(2.5)).connect(g).connect(sfx);
    o.start(t);
    o.stop(t + 0.6);
    const crack = ctx.createGain();
    env(crack.gain, t, 0.55 * vel, 0.001, 0.14);
    noiseSource(t, 0.2).connect(filter('lowpass', 3500)).connect(crack);
    crack.connect(sfx);
    crack.connect(verb);
  };

  const riser = (t0, t1, peak = 0.3) => {
    const dur = t1 - t0;
    const bp = filter('bandpass', 300, 2);
    bp.frequency.setValueAtTime(300, t0);
    bp.frequency.exponentialRampToValueAtTime(7500, t1);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(peak, t1 - 0.01);
    g.gain.linearRampToValueAtTime(0, t1 + 0.01);
    noiseSource(t0, dur + 0.05).connect(bp).connect(g).connect(sfx);
    const o = ctx.createOscillator();
    o.type = 'sawtooth';
    o.frequency.setValueAtTime(180, t0);
    o.frequency.exponentialRampToValueAtTime(900, t1);
    const og = ctx.createGain();
    og.gain.setValueAtTime(0.0001, t0);
    og.gain.exponentialRampToValueAtTime(peak * 0.18, t1 - 0.01);
    og.gain.linearRampToValueAtTime(0, t1 + 0.01);
    o.connect(filter('lowpass', 2500)).connect(og).connect(sfx);
    o.start(t0);
    o.stop(t1 + 0.05);
  };

  const drone = (t0, t1, chord, level = 0.1) => {
    for (const cents of [-6, 6]) {
      const o = ctx.createOscillator();
      o.type = 'sawtooth';
      o.frequency.value = chord.root * 2;
      o.detune.value = cents;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(level, t0 + Math.min(1, (t1 - t0) * 0.6));
      g.gain.setValueAtTime(level, t1 - 0.05);
      g.gain.linearRampToValueAtTime(0.0001, t1);
      o.connect(filter('lowpass', 420, 1.5)).connect(g).connect(music);
      o.start(t0);
      o.stop(t1 + 0.02);
    }
  };

  const beep = (t) => {
    const o = ctx.createOscillator();
    o.frequency.value = 1568;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    // Quiet: the beeps share the speech band with "And the T-Rex?".
    g.gain.exponentialRampToValueAtTime(0.09, t + 0.004);
    g.gain.setValueAtTime(0.09, t + 0.07);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.1);
    o.connect(g).connect(sfx);
    o.start(t);
    o.stop(t + 0.12);
  };

  const boom = (t) => {
    const sub = ctx.createOscillator();
    sub.frequency.setValueAtTime(70, t);
    sub.frequency.exponentialRampToValueAtTime(24, t + 3);
    const sg = ctx.createGain();
    env(sg.gain, t, 1.1, 0.005, 4.2);
    sub.connect(shaper(4)).connect(sg).connect(sfx);
    sub.start(t);
    sub.stop(t + 4.5);
    const thump = ctx.createOscillator();
    thump.frequency.setValueAtTime(150, t);
    thump.frequency.exponentialRampToValueAtTime(38, t + 0.5);
    const tg = ctx.createGain();
    env(tg.gain, t, 1.0, 0.002, 1.1);
    thump.connect(shaper(3)).connect(tg).connect(sfx);
    thump.start(t);
    thump.stop(t + 1.3);
    const crack = ctx.createGain();
    env(crack.gain, t, 0.9, 0.001, 0.35);
    noiseSource(t, 0.5).connect(crack);
    crack.connect(sfx);
    crack.connect(verb);
    const rumble = ctx.createGain();
    rumble.gain.setValueAtTime(0.0001, t);
    rumble.gain.exponentialRampToValueAtTime(0.9, t + 0.05);
    rumble.gain.exponentialRampToValueAtTime(0.0001, t + 5.5);
    noiseSource(t, 5.6).connect(filter('lowpass', 260, 0.6)).connect(shaper(2)).connect(rumble).connect(sfx);
  };

  // --- the arrangement ----------------------------------------------------------
  const beat = plan.beat;
  const step = beat / 4;
  const segmentAt = (t) => plan.segments.find((s) => t >= s.start - 1e-6 && t < s.start + s.beats * beat - 1e-6);

  plan.segments.forEach((seg, i) => {
    const end = seg.start + seg.beats * beat;
    const chord = CHORDS[seg.chord];
    if (i > 0 && seg.kind !== 'end') {
      whoosh(seg.start);
      // Soft enough that the first word, 0.18 s later, is not under it.
      hit(seg.start, seg.kind === 'nuke' ? 1.0 : 0.5);
    }
    if (seg.kind === 'hook') {
      hit(seg.start, 1.1);
      drone(seg.start, end, chord, 0.09);
      riser(end - beat * 2.5, end, 0.26);
    } else if (seg.kind === 'tier') {
      pad(seg.start, end - seg.start, chord, seg.level >= 3 ? 0.045 : 0.035);
    } else if (seg.kind === 'nuke') {
      // Beat out; tension in; the room goes quiet a beat before the flash.
      drone(seg.start, seg.impact - 0.35, chord, 0.12);
      for (const back of [1.5, 1.0, 0.5]) beep(seg.impact - back);
      boom(seg.impact);
    } else if (seg.kind === 'end') {
      hit(seg.start, 0.6);
      pad(seg.start, end - seg.start, chord, 0.04);
      riser(end - beat * 2, end, 0.24);
    }
  });

  const steps = Math.floor(plan.duration / step);
  for (let n = 0; n < steps; n++) {
    const t = n * step;
    const seg = segmentAt(t + 1e-4);
    if (!seg || seg.kind === 'hook' || seg.kind === 'nuke') continue;
    const level = seg.level;
    const chord = CHORDS[seg.chord];
    const s = n % 16;

    const kicks = level >= 3 ? [0, 3, 7, 10, 14] : level >= 2 ? [0, 7, 10] : [0, 10];
    if (kicks.includes(s)) {
      kick(t, s === 0 ? 1 : 0.85);
      const next = kicks.find((k) => k > s) ?? 16;
      bass(t, chord.root, (next - s) * step, 0.85);
    }
    if (s === 8) clap(t, level >= 2 ? 1 : 0.55);
    if (level >= 2 || s % 2 === 0) hat(t, s % 2 === 0 ? 0.26 : 0.15);
    if (level >= 3 && (s === 6 || s === 14)) hat(t, 0.16, true);
    if (level >= 3 && s >= 14 && (n >> 4) % 2 === 1) hat(t + step / 2, 0.14);
    if (level >= 3) {
      const tones = [...chord.notes, chord.notes[0] * 2];
      pluck(t, tones[n % tones.length] * 2);
    }
  }

  // --- the voice, and the music getting out of its way ----------------------------
  const clips = [...plan.voice].sort((a, b) => a.at - b.at);
  music.gain.setValueAtTime(MUSIC_LEVEL, 0);
  for (const clip of clips) {
    const src = ctx.createBufferSource();
    src.buffer = clip.buffer;
    src.connect(voiceIn);
    src.start(clip.at);
    music.gain.setTargetAtTime(DUCKED, Math.max(0, clip.at - 0.06), 0.025);
    music.gain.setTargetAtTime(MUSIC_LEVEL, clip.at + clip.buffer.duration, 0.12);
  }

  // Stems, for measuring the balance: a muted bus is simply not connected.
  if (mute.music) { music.disconnect(); sfx.disconnect(); verbReturn.disconnect(); }
  if (mute.voice) voiceGain.disconnect();

  const out = await ctx.startRendering();
  if (mute.music || mute.voice) return out;

  // Peak-normalise to -1 dBFS.
  let peak = 0;
  for (let ch = 0; ch < out.numberOfChannels; ch++) {
    const d = out.getChannelData(ch);
    for (let i = 0; i < d.length; i++) peak = Math.max(peak, Math.abs(d[i]));
  }
  const gain = peak > 0 ? 0.891 / peak : 1;
  for (let ch = 0; ch < out.numberOfChannels; ch++) {
    const d = out.getChannelData(ch);
    for (let i = 0; i < d.length; i++) d[i] *= gain;
  }
  return out;
}

/**
 * AAC-LC, 192 kb/s. Returns what `muxMp4` wants for its audio track.
 * @param {AudioBuffer} buffer
 */
export async function encodeAac(buffer, bitrate = 192_000) {
  const samples = [];
  let description = null;
  let failure = null;
  const encoder = new AudioEncoder({
    output: (chunk, meta) => {
      if (meta?.decoderConfig?.description) description = new Uint8Array(meta.decoderConfig.description);
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      samples.push({ data, ts: chunk.timestamp });
    },
    error: (e) => { failure = e; },
  });
  encoder.configure({
    codec: 'mp4a.40.2', sampleRate: buffer.sampleRate,
    numberOfChannels: buffer.numberOfChannels, bitrate,
  });
  const channels = buffer.numberOfChannels;
  const frames = 1024;
  for (let i = 0; i < buffer.length; i += frames) {
    const n = Math.min(frames, buffer.length - i);
    const planar = new Float32Array(n * channels);
    for (let ch = 0; ch < channels; ch++) {
      planar.set(buffer.getChannelData(ch).subarray(i, i + n), ch * n);
    }
    const data = new AudioData({
      format: 'f32-planar', sampleRate: buffer.sampleRate, numberOfFrames: n,
      numberOfChannels: channels, timestamp: Math.round((i / buffer.sampleRate) * 1e6), data: planar,
    });
    encoder.encode(data);
    data.close();
    if (encoder.encodeQueueSize > 32) await new Promise((resolve) => setTimeout(resolve, 0));
  }
  await encoder.flush();
  encoder.close();
  if (failure) throw failure;
  // AAC-LC, 48 kHz, stereo — the AudioSpecificConfig, if the encoder did not say.
  description ??= Uint8Array.of(0x11, 0x90);
  return { sampleRate: buffer.sampleRate, channels, bitrate, description, samples, frameSize: 1024 };
}
