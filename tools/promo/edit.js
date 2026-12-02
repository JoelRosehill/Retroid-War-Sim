/**
 * Cut the takes into the finished short: captions, pacing, end card.
 *
 * The studio films raw footage with no text on it, because it does not know
 * where a take will be cut until its moment has happened. This reads the takes
 * back, decodes exactly the frames the edit wants, draws the captions over them
 * on a 2D canvas and encodes the result — so a caption, a cut or the running
 * order can change without shooting anything again.
 *
 * Text stays out of TikTok's own furniture: nothing in the top ~200 px (the
 * Following / For You tabs), the right-hand rail, or the bottom ~420 px (name,
 * description and sound).
 *
 *   const { renderEdit } = await import('/tools/promo/edit.js');
 *   await renderEdit({ followers: 960, goal: 1000 });
 */
import { muxMp4 } from './mp4.js';
import { decodeClips, encodeAac, renderSoundtrack } from './soundtrack.js';
import { CODEC, FPS, HEIGHT, RECEIVER, WIDTH, put } from './studio.js';

const FRAME_US = 1_000_000 / FPS;
const HEAVY = '"Arial Black", "Segoe UI Black", Impact, sans-serif';
const GOLD = '#ffd23f';
const WHITE = '#ffffff';

/**
 * The music's tempo. Every cut lands on a beat of it, so a segment is a whole
 * number of beats long — as many as its line of voice needs, and never fewer
 * than `minBeats`.
 */
export const BPM = 140;
export const BEAT = 60 / BPM;
/** Seconds from a cut to the first word: the hit lands, then the voice. */
const VOICE_LEAD = 0.18;
/** Air after the last word before the next cut. */
const VOICE_TAIL = 0.3;

/**
 * The running order. `from` is where the segment starts in its take, in
 * seconds from the take's trigger. `voice` names lines in `voice.json`;
 * `chord` and `level` are the music under it (see `soundtrack.js`).
 *
 * The nuke is the one segment timed by its footage rather than its voice: it
 * starts `preBeats` before the flash, so the flash — and the boom — land on a
 * downbeat.
 */
export const EDIT = [
  { take: 'nuke', from: 1.8, card: 'hook', voice: 'hook', chord: 'A', level: 0, lead: 0.08 },
  { take: 'rose', from: -0.1, gift: 'rose', name: 'ROSE', coins: 1,
    title: '3 VOLUNTEERS', line: 'under YOUR flag', voice: 'rose', chord: 'A', level: 1 },
  { take: 'ghost', from: -0.8, gift: 'perfume', name: 'PERFUME', coins: 20,
    title: '3 GHOST TANKS', line: 'hit one and it vanishes', voice: 'perfume', chord: 'F', level: 1 },
  { take: 'golden', from: -1.0, gift: 'corgi', name: 'CORGI', coins: 299,
    title: 'GOLDEN TANK', line: 'your name on it · kills pay gold', voice: 'corgi', chord: 'C', level: 1 },
  { take: 'horde', from: -0.6, gift: 'youreamazing', name: "YOU'RE AMAZING", coins: 500,
    title: '20 SHOCK TROOPERS', line: 'land screaming and charge', voice: 'amazing', chord: 'G', level: 2 },
  { take: 'titan', from: -1.1, gift: 'galaxy', name: 'GALAXY', coins: 1000,
    title: 'ROAD TITAN', line: 'rams enemies into the sky', voice: 'galaxy', chord: 'A', level: 2 },
  { take: 'blackout', from: -1.6, gift: 'goldmine', name: 'GOLDMINE', coins: 1000,
    title: 'EMP BLACKOUT', line: 'what it hits never works again', voice: 'goldmine', chord: 'F', level: 2 },
  { take: 'ufo', from: -0.5, gift: 'carousel', name: 'CAROUSEL', coins: 1999,
    title: 'UFO', line: 'beams soldiers up alive', voice: 'carousel', chord: 'C', level: 3 },
  { take: 'colossus', from: -0.5, gift: 'sportscar', name: 'SPORTS CAR', coins: 7000,
    title: '2 LASER COLOSSI', line: 'walking laser cannons', voice: 'sportscar', chord: 'G', level: 3 },
  { take: 'capital', from: -1.2, gift: 'interstellar', name: 'INTERSTELLAR', coins: 10000,
    title: 'CAPITAL SHIP', line: 'arrives, and it stays', voice: 'interstellar', chord: 'E', level: 3 },
  { take: 'nuke', gift: 'trex', name: 'T-REX', coins: 25999, title: 'NUKE', line: 'it ends the map',
    layout: 'split', voice: 'trex', after: 'trex2', preBeats: 4, chord: 'A', level: 0 },
  { take: 'nuke', from: 5.0, card: 'follow', dim: 0.5, voice: 'follow', chord: 'A', level: 2,
    lead: 0.3, minBeats: 9, tail: 0.8 },
];

/**
 * Lay the edit on the beat grid: where each segment starts, how many frames it
 * runs, where its take begins, and where its voice goes.
 */
export function planEdit(edit, clips, takes = null) {
  let beats = 0;
  return edit.map((seg) => {
    const start = beats * BEAT;
    const voice = [];
    let length;
    let from = seg.from;
    let impact;
    if (seg.after) {
      // The nuke: `preBeats` before the flash, then long enough for the line after it.
      from = -seg.preBeats * BEAT;
      impact = start + seg.preBeats * BEAT;
      voice.push({ name: seg.voice, at: start + 0.15 });
      const after = clips.get(seg.after).duration;
      voice.push({ name: seg.after, at: impact + 0.8 });
      length = seg.preBeats + Math.ceil((0.8 + after + 0.45) / BEAT);
    } else {
      const lead = seg.lead ?? VOICE_LEAD;
      const said = clips.get(seg.voice).duration;
      voice.push({ name: seg.voice, at: start + lead });
      length = Math.max(seg.minBeats ?? 5, Math.ceil((lead + said + (seg.tail ?? VOICE_TAIL)) / BEAT));
    }
    beats += length;
    const firstFrame = Math.round(start * FPS);
    const frames = Math.round(beats * BEAT * FPS) - firstFrame;
    const take = takes?.get(seg.take);
    const source = take ? take.meta.trigger + Math.round(from * FPS) : 0;
    if (take && (source < 0 || source + frames > take.meta.frames.length)) {
      throw new Error(`take ${seg.take} is too short for a ${length}-beat segment from ${from.toFixed(2)}s`);
    }
    return { seg, start, beats: length, frames, source, voice, impact };
  });
}

/** What `renderSoundtrack` needs to score a planned edit. */
export function scorePlan(plan, clips) {
  const frames = plan.reduce((sum, p) => sum + p.frames, 0);
  return {
    duration: frames / FPS,
    beat: BEAT,
    segments: plan.map((p) => ({
      start: p.start, beats: p.beats, level: p.seg.level, chord: p.seg.chord, impact: p.impact,
      kind: p.seg.card === 'hook' ? 'hook' : p.seg.card === 'follow' ? 'end' : p.seg.after ? 'nuke' : 'tier',
    })),
    voice: plan.flatMap((p) => p.voice.map((v) => ({ buffer: clips.get(v.name), at: v.at }))),
  };
}

async function fetchTake(id) {
  const meta = await (await fetch(`${RECEIVER}/file/takes/${id}.json`)).json();
  const bin = new Uint8Array(await (await fetch(`${RECEIVER}/file/takes/${id}.bin`)).arrayBuffer());
  const description = Uint8Array.from(atob(meta.description), (c) => c.charCodeAt(0));
  return { meta, bin, description };
}

async function loadIcon(file) {
  const blob = await (await fetch(`/gifts/${file}.png`)).blob();
  return createImageBitmap(blob);
}

// --- drawing ---------------------------------------------------------------------

const easeOutBack = (t) => {
  const c = 1.9;
  return 1 + (c + 1) * (t - 1) ** 3 + c * (t - 1) ** 2;
};
const clamp01 = (t) => Math.max(0, Math.min(1, t));

function fitFont(g, text, size, maxWidth, family = HEAVY) {
  let s = size;
  g.font = `${s}px ${family}`;
  while (g.measureText(text).width > maxWidth && s > 20) {
    s -= 2;
    g.font = `${s}px ${family}`;
  }
  return s;
}

/** Outlined caption text, TikTok style: a fat dark stroke under a flat fill. */
function say(g, text, x, y, { size, fill = WHITE, stroke = '#0b0b0f', width = 0.16,
  align = 'center', maxWidth = 960, family = HEAVY } = {}) {
  const s = fitFont(g, text, size, maxWidth, family);
  g.textAlign = align;
  g.textBaseline = 'alphabetic';
  g.lineJoin = 'round';
  g.miterLimit = 2;
  g.shadowColor = 'rgba(0,0,0,0.55)';
  g.shadowBlur = s * 0.18;
  g.shadowOffsetY = s * 0.06;
  g.lineWidth = s * width * 2;
  g.strokeStyle = stroke;
  g.strokeText(text, x, y);
  g.shadowColor = 'transparent';
  g.fillStyle = fill;
  g.fillText(text, x, y);
  return s;
}

/** Pop a block in: scale from 1.3 with a little overshoot, over `span` seconds. */
function pop(g, t, delay, cx, cy, draw, span = 0.22) {
  const k = clamp01((t - delay) / span);
  if (k <= 0) return;
  const scale = 1.3 - 0.3 * easeOutBack(k);
  g.save();
  g.globalAlpha = clamp01(k * 2.5);
  g.translate(cx, cy);
  g.scale(scale, scale);
  g.translate(-cx, -cy);
  draw();
  g.restore();
}

function shade(g, top, bottom, strength) {
  const grad = g.createLinearGradient(0, top, 0, bottom);
  grad.addColorStop(0, `rgba(0,0,0,${strength})`);
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = grad;
  g.fillRect(0, top, WIDTH, bottom - top);
}

/**
 * Where a tier's caption sits. The default block runs 222-660 px.
 *
 * `split` opens a gap between the gift line and the title for a take whose
 * own on-screen text lives there — the nuke's "AUTHORIZED BY: YOUR NAME" is
 * better content than anything that could be written over it.
 */
const LAYOUTS = {
  default: { chip: 222, gift: 0, title: 0, shade: 0.62 },
  split: { chip: 196, gift: -34, title: 40, shade: 0.3 },
};

function tierCard(g, seg, t, index, total, icon) {
  const at = LAYOUTS[seg.layout ?? 'default'];
  shade(g, 0, 820, at.shade);

  // Where in the ladder we are: a promise that there is a bigger one coming.
  g.font = `34px ${HEAVY}`;
  const chip = `${index} / ${total}`;
  const cw = g.measureText(chip).width + 44;
  g.fillStyle = 'rgba(0,0,0,0.55)';
  g.beginPath();
  g.roundRect(WIDTH / 2 - cw / 2, at.chip, cw, 56, 28);
  g.fill();
  g.fillStyle = '#e8e8e8';
  g.textAlign = 'center';
  g.fillText(chip, WIDTH / 2, at.chip + 41);

  g.save();
  g.translate(0, at.gift);
  // The gift and its price, on one line with TikTok's own icon.
  const coins = `${seg.coins.toLocaleString('en-US')} ${seg.coins === 1 ? 'COIN' : 'COINS'}`;
  pop(g, t, 0, WIDTH / 2, 360, () => {
    const iconSize = 118;
    g.font = `62px ${HEAVY}`;
    const nameW = g.measureText(seg.name).width;
    g.font = `50px ${HEAVY}`;
    const coinW = g.measureText(coins).width;
    const gap = 22;
    const lineW = Math.min(1000, iconSize + gap + Math.max(nameW, coinW));
    const left = WIDTH / 2 - lineW / 2;
    g.imageSmoothingEnabled = false;
    g.drawImage(icon, left, 300, iconSize, iconSize);
    say(g, seg.name, left + iconSize + gap, 356, { size: 62, align: 'left', maxWidth: 840 });
    say(g, coins, left + iconSize + gap, 414, { size: 50, fill: GOLD, align: 'left', maxWidth: 840 });
  });
  g.restore();

  g.save();
  g.translate(0, at.title);
  pop(g, t, 0.12, WIDTH / 2, 540, () => {
    say(g, seg.title, WIDTH / 2, 568, { size: 124, maxWidth: 1000 });
  }, 0.26);
  pop(g, t, 0.3, WIDTH / 2, 640, () => {
    say(g, seg.line, WIDTH / 2, 650, { size: 50, fill: '#fff4c2', maxWidth: 960 });
  });
  g.restore();
}

/**
 * The hook is fully on screen from frame 0.
 *
 * Frame 0 is the scroll-past frame and, unless it is changed in the app, the
 * cover — so nothing here fades in. It settles from slightly large instead,
 * which still reads as motion.
 */
function hookCard(g, t) {
  shade(g, 0, 900, 0.7);
  const settle = (delay, cy, draw) => {
    const k = clamp01((t - delay) / 0.3);
    const scale = 1.08 - 0.08 * (1 - (1 - k) ** 3);
    g.save();
    g.translate(WIDTH / 2, cy);
    g.scale(scale, scale);
    g.translate(-WIDTH / 2, -cy);
    draw();
    g.restore();
  };
  settle(0, 380, () => say(g, 'WHAT YOUR', WIDTH / 2, 400, { size: 118 }));
  settle(0.05, 520, () => say(g, 'TIKTOK GIFT', WIDTH / 2, 530, { size: 132, fill: GOLD }));
  settle(0.1, 640, () => say(g, 'DOES IN MY GAME', WIDTH / 2, 650, { size: 104 }));
  pop(g, t, 0.35, WIDTH / 2, 740, () => say(g, 'wait for the 25,999 coin one', WIDTH / 2, 750,
    { size: 46, fill: '#fff4c2' }));
}

function followCard(g, t, { followers, goal }) {
  const need = goal - followers;
  g.fillStyle = 'rgba(4,6,10,0.35)';
  g.fillRect(0, 0, WIDTH, HEIGHT);

  pop(g, t, 0, WIDTH / 2, 470, () => {
    say(g, `${need} FOLLOWERS`, WIDTH / 2, 470, { size: 128, fill: GOLD });
    say(g, 'UNTIL I GO LIVE', WIDTH / 2, 590, { size: 104 });
  });

  // The bar fills to where the count actually is, then sits there.
  const barX = 120;
  const barW = WIDTH - 240;
  const barY = 680;
  const fill = clamp01((t - 0.3) / 0.9);
  const shown = Math.round(followers * (1 - (1 - fill) ** 3));
  g.save();
  g.globalAlpha = clamp01((t - 0.2) * 4);
  g.fillStyle = 'rgba(0,0,0,0.7)';
  g.beginPath();
  g.roundRect(barX - 8, barY - 8, barW + 16, 76, 38);
  g.fill();
  g.fillStyle = '#2a2f3a';
  g.beginPath();
  g.roundRect(barX, barY, barW, 60, 30);
  g.fill();
  const grad = g.createLinearGradient(barX, 0, barX + barW, 0);
  grad.addColorStop(0, '#ff3b5c');
  grad.addColorStop(1, GOLD);
  g.fillStyle = grad;
  g.beginPath();
  g.roundRect(barX, barY, Math.max(60, barW * (shown / goal)), 60, 30);
  g.fill();
  say(g, `${shown} / ${goal.toLocaleString('en-US')}`, WIDTH / 2, barY + 46, { size: 40, width: 0.12 });
  g.restore();

  pop(g, t, 0.9, WIDTH / 2, 850, () => {
    say(g, 'then YOUR gifts', WIDTH / 2, 850, { size: 72 });
    say(g, 'fight this war', WIDTH / 2, 940, { size: 72 });
  });

  // Point at the follow button on the right-hand rail.
  if (t > 1.5) {
    const bob = Math.sin((t - 1.5) * 9) * 14;
    g.save();
    g.globalAlpha = clamp01((t - 1.5) * 4);
    say(g, 'FOLLOW', 620, 1135, { size: 84, fill: GOLD });
    g.translate(838 + bob, 1106);
    g.fillStyle = GOLD;
    g.strokeStyle = '#0b0b0f';
    g.lineWidth = 12;
    g.lineJoin = 'round';
    g.beginPath();
    g.moveTo(0, -18); g.lineTo(52, -18); g.lineTo(52, -44); g.lineTo(104, 0);
    g.lineTo(52, 44); g.lineTo(52, 18); g.lineTo(0, 18);
    g.closePath();
    g.stroke();
    g.fill();
    g.restore();
  }
}

/**
 * Save full-size stills from a take, for judging framing by eye.
 * `at` is seconds relative to the take's trigger.
 */
export async function grab(id, at) {
  const take = await fetchTake(id);
  const wanted = new Map(at.map((s) => [take.meta.trigger + Math.round(s * FPS), s]));
  const last = Math.min(take.meta.frames.length, Math.max(...wanted.keys()) + 1);
  const canvas = new OffscreenCanvas(WIDTH, HEIGHT);
  const g = canvas.getContext('2d');
  const saved = [];
  const jobs = [];
  const decoder = new VideoDecoder({
    output: (frame) => {
      const local = Math.round(frame.timestamp / FRAME_US);
      if (wanted.has(local)) {
        g.drawImage(frame, 0, 0);
        const s = wanted.get(local);
        jobs.push(canvas.convertToBlob({ type: 'image/jpeg', quality: 0.85 })
          .then((blob) => put(`frames/${id}_${s}.jpg`, blob))
          .then((r) => saved.push(r.path)));
      }
      frame.close();
    },
    error: (e) => { throw e; },
  });
  decoder.configure({
    codec: take.meta.codec, codedWidth: take.meta.width, codedHeight: take.meta.height,
    description: take.description,
  });
  for (let i = 0; i < last; i++) {
    const [offset, size, key] = take.meta.frames[i];
    decoder.decode(new EncodedVideoChunk({
      type: key ? 'key' : 'delta', timestamp: i * FRAME_US,
      data: take.bin.subarray(offset, offset + size),
    }));
    if (decoder.decodeQueueSize > 4) await new Promise((resolve) => setTimeout(resolve, 1));
  }
  await decoder.flush();
  await Promise.all(jobs);
  return saved;
}

// --- the render ----------------------------------------------------------------------

/**
 * Render the finished short: picture, voice and music, muxed into one MP4.
 *
 * The voice lines are read from `voice/<name>.mp3` on the receiver — make them
 * with `voice.py` first. Their lengths decide how long every segment runs.
 *
 * @returns {Promise<{ seconds: number, mb: number, path: string }>}
 */
export async function renderEdit({ followers = 960, goal = 1000, edit = EDIT,
  name = 'retroid-gifts', bitrate = 10_000_000, stills = [] } = {}) {
  const takes = new Map();
  for (const seg of edit) if (!takes.has(seg.take)) takes.set(seg.take, await fetchTake(seg.take));
  const icons = new Map();
  for (const seg of edit) if (seg.gift && !icons.has(seg.gift)) icons.set(seg.gift, await loadIcon(seg.gift));
  const tiers = edit.filter((s) => s.gift).length;
  const stillFrames = new Set(stills.map((s) => Math.round(s * FPS)));
  const saves = [];

  const lines = {};
  for (const seg of edit) {
    for (const line of [seg.voice, seg.after]) if (line) lines[line] = `${RECEIVER}/file/voice/${line}.mp3`;
  }
  const clips = await decodeClips(lines);
  const plan = planEdit(edit, clips, takes);

  const canvas = new OffscreenCanvas(WIDTH, HEIGHT);
  const g = canvas.getContext('2d');
  const planned = plan.reduce((sum, p) => sum + p.frames, 0);
  const sheet = new OffscreenCanvas(216 * 10, 40 + 384 * Math.ceil(planned / 15 / 10));
  const sg = sheet.getContext('2d');
  sg.fillStyle = '#000';
  sg.fillRect(0, 0, sheet.width, sheet.height);
  let sheetAt = 0;

  const samples = [];
  let description = null;
  let failure = null;
  const encoder = new VideoEncoder({
    output: (chunk, meta) => {
      if (meta?.decoderConfig?.description) description = new Uint8Array(meta.decoderConfig.description);
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      samples.push({ data, key: chunk.type === 'key', ts: chunk.timestamp });
    },
    error: (e) => { failure = e; },
  });
  encoder.configure({
    codec: CODEC, width: WIDTH, height: HEIGHT, bitrate, framerate: FPS,
    avc: { format: 'avc' }, latencyMode: 'quality',
  });

  let out = 0;
  let tierIndex = 0;
  for (const { seg, source, frames: count } of plan) {
    const take = takes.get(seg.take);
    const from = source;
    const to = source + count;
    if (seg.gift) tierIndex++;
    const index = tierIndex;
    const icon = seg.gift ? icons.get(seg.gift) : null;

    const pending = [];
    const decoder = new VideoDecoder({
      output: (frame) => pending.push(frame),
      error: (e) => { failure = e; },
    });
    decoder.configure({
      codec: take.meta.codec, codedWidth: take.meta.width, codedHeight: take.meta.height,
      description: take.description,
    });

    const compose = (frame) => {
      const local = Math.round(frame.timestamp / FRAME_US);
      if (local < from || local >= to) { frame.close(); return; }
      const t = (local - from) / FPS;
      g.drawImage(frame, 0, 0, WIDTH, HEIGHT);
      frame.close();
      if (seg.dim) { g.fillStyle = `rgba(0,0,0,${seg.dim})`; g.fillRect(0, 0, WIDTH, HEIGHT); }
      if (seg.card === 'hook') hookCard(g, t);
      else if (seg.card === 'follow') followCard(g, t, { followers, goal });
      else tierCard(g, seg, t, index, tiers, icon);
      // Two frames of flash on every cut after the first: a hard cut on its own
      // reads as a dropped frame at phone size.
      if (out > 0 && local - from < 2) {
        g.fillStyle = `rgba(255,255,255,${local - from === 0 ? 0.55 : 0.25})`;
        g.fillRect(0, 0, WIDTH, HEIGHT);
      }
      const made = new VideoFrame(canvas, { timestamp: out * FRAME_US, duration: FRAME_US });
      encoder.encode(made, { keyFrame: out % (FPS * 2) === 0 || local === from });
      made.close();
      if (out % 15 === 0) {
        const col = sheetAt % 10;
        const row = Math.floor(sheetAt / 10);
        sg.drawImage(canvas, col * 216, 40 + row * 384, 216, 384);
        sg.fillStyle = '#ff5';
        sg.font = 'bold 16px monospace';
        sg.fillText(`${(out / FPS).toFixed(1)}s`, col * 216 + 4, 40 + row * 384 + 16);
        sheetAt++;
      }
      if (stillFrames.has(out)) {
        const at = (out / FPS).toFixed(1);
        saves.push(canvas.convertToBlob({ type: 'image/jpeg', quality: 0.88 })
          .then((blob) => put(`out/still_${at}.jpg`, blob)));
      }
      out++;
    };

    const { frames } = take.meta;
    for (let i = 0; i < to; i++) {
      const [offset, size, key] = frames[i];
      decoder.decode(new EncodedVideoChunk({
        type: key ? 'key' : 'delta', timestamp: i * FRAME_US,
        data: take.bin.subarray(offset, offset + size),
      }));
      while (decoder.decodeQueueSize > 3 || encoder.encodeQueueSize > 4) {
        await new Promise((resolve) => setTimeout(resolve, 1));
        while (pending.length > 0) compose(pending.shift());
      }
      while (pending.length > 0) compose(pending.shift());
      if (failure) throw failure;
    }
    await decoder.flush();
    while (pending.length > 0) compose(pending.shift());
    decoder.close();
  }
  await encoder.flush();
  encoder.close();
  if (failure) throw failure;

  // Decode order has to be presentation order; see `mp4.js` on why.
  for (let i = 1; i < samples.length; i++) {
    if (samples[i].ts <= samples[i - 1].ts) throw new Error('encoder reordered frames');
  }

  const audio = await encodeAac(await renderSoundtrack(scorePlan(plan, clips)));

  const video = muxMp4({
    video: { width: WIDTH, height: HEIGHT, fps: FPS, description, samples },
    audio,
  });
  const saved = await put(`out/${name}.mp4`, video);
  await put(`out/${name}-sheet.png`, await sheet.convertToBlob({ type: 'image/png' }));
  await Promise.all(saves);
  return {
    seconds: out / FPS,
    mb: +(video.size / 1e6).toFixed(1),
    path: saved.path,
    cuts: plan.map((p) => `${p.seg.voice}@${p.start.toFixed(2)}+${p.beats}`),
  };
}
