/**
 * A minimal MP4 writer: one H.264 video track and, optionally, one AAC track.
 *
 * WebCodecs hands back encoded frames and nothing to put them in. This is the
 * container, and only as much of it as a phone and TikTok's uploader need:
 * `moov` ahead of `mdat` so the file plays before it has finished loading, the
 * two tracks interleaved a second at a time, and a sync-sample table so seeking
 * lands on a keyframe. No edit lists and no composition offsets — WebCodecs'
 * H.264 encoders do not reorder frames, and the editor refuses output that
 * looks as if they did.
 *
 * Video samples are expected in the encoder's `avc` format (length-prefixed
 * NAL units, `avcC` as the description); audio samples as raw AAC frames of
 * `frameSize` samples, with the AudioSpecificConfig as the description.
 */

const ascii = (text) => new TextEncoder().encode(text);
const zeros = (length) => new Uint8Array(length);
const u8 = (value) => Uint8Array.of(value);
const u16 = (value) => {
  const out = new Uint8Array(2);
  new DataView(out.buffer).setUint16(0, value);
  return out;
};
const u24 = (value) => Uint8Array.of((value >> 16) & 255, (value >> 8) & 255, value & 255);
const u32 = (value) => {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, value);
  return out;
};

function concat(parts) {
  let length = 0;
  for (const part of parts) length += part.length;
  const out = new Uint8Array(length);
  let at = 0;
  for (const part of parts) { out.set(part, at); at += part.length; }
  return out;
}

function box(type, parts) {
  const body = concat(parts);
  return concat([u32(8 + body.length), ascii(type), body]);
}

function fullBox(type, version, flags, parts) {
  return box(type, [u8(version), u8((flags >> 16) & 255), u8((flags >> 8) & 255), u8(flags & 255), ...parts]);
}

/** An MPEG-4 descriptor, with the four-byte length form every parser accepts. */
function descriptor(tag, parts) {
  const body = concat(parts);
  const n = body.length;
  return concat([u8(tag), Uint8Array.of(0x80 | ((n >> 21) & 127), 0x80 | ((n >> 14) & 127), 0x80 | ((n >> 7) & 127), n & 127), body]);
}

/** The identity transform, in the 16.16 / 2.30 fixed point the format uses. */
const MATRIX = [0x00010000, 0, 0, 0, 0x00010000, 0, 0, 0, 0x40000000].map(u32);

/**
 * One track, laid out: its sample table, its chunks, and the entry that says
 * how to decode it. Chunks are a second of media each, so the two tracks can
 * be interleaved in time order.
 */
function track(id, spec) {
  const { samples, timescale, delta, perChunk } = spec;
  const chunks = [];
  for (let first = 0; first < samples.length; first += perChunk) {
    const last = Math.min(samples.length, first + perChunk);
    chunks.push({ first, last, start: (first * delta) / timescale, offset: 0 });
  }
  return { id, ...spec, chunks, duration: samples.length * delta };
}

function trak(t, movieMs) {
  const runs = [];
  t.chunks.forEach((chunk, i) => {
    const n = chunk.last - chunk.first;
    if (runs.length === 0 || runs[runs.length - 1][1] !== n) runs.push([i + 1, n]);
  });
  const table = [
    fullBox('stsd', 0, 0, [u32(1), t.entry]),
    fullBox('stts', 0, 0, [u32(1), u32(t.samples.length), u32(t.delta)]),
  ];
  if (t.video) {
    const keys = [];
    t.samples.forEach((s, i) => { if (s.key) keys.push(i + 1); });
    table.push(fullBox('stss', 0, 0, [u32(keys.length), ...keys.map(u32)]));
  }
  table.push(
    fullBox('stsc', 0, 0, [u32(runs.length), ...runs.flatMap(([first, n]) => [u32(first), u32(n), u32(1)])]),
    fullBox('stsz', 0, 0, [u32(0), u32(t.samples.length), ...t.samples.map((s) => u32(s.data.length))]),
    fullBox('stco', 0, 0, [u32(t.chunks.length), ...t.chunks.map((c) => u32(c.offset))]),
  );

  return box('trak', [
    fullBox('tkhd', 0, 3, [
      u32(0), u32(0), u32(t.id), u32(0), u32(movieMs),
      zeros(8), u16(0), u16(t.video ? 0 : 1), u16(t.video ? 0 : 0x0100), u16(0),
      ...MATRIX,
      u32(t.video ? t.width * 65536 : 0), u32(t.video ? t.height * 65536 : 0),
    ]),
    box('mdia', [
      fullBox('mdhd', 0, 0, [u32(0), u32(0), u32(t.timescale), u32(t.duration), u16(0x55c4), u16(0)]),
      t.video
        ? fullBox('hdlr', 0, 0, [u32(0), ascii('vide'), zeros(12), ascii('VideoHandler\0')])
        : fullBox('hdlr', 0, 0, [u32(0), ascii('soun'), zeros(12), ascii('SoundHandler\0')]),
      box('minf', [
        t.video ? fullBox('vmhd', 0, 1, [zeros(8)]) : fullBox('smhd', 0, 0, [u16(0), u16(0)]),
        box('dinf', [fullBox('dref', 0, 0, [u32(1), fullBox('url ', 0, 1, [])])]),
        box('stbl', table),
      ]),
    ]),
  ]);
}

/**
 * @param {{
 *   video: { width: number, height: number, fps: number, description: Uint8Array,
 *            samples: { data: Uint8Array, key: boolean }[] },
 *   audio?: { sampleRate: number, channels: number, description: Uint8Array,
 *             bitrate: number, frameSize?: number, samples: { data: Uint8Array }[] },
 * }} tracks
 * @returns {Blob}
 */
export function muxMp4({ video, audio }) {
  if (video.samples.length === 0) throw new Error('no video samples to write');
  if (!video.samples[0].key) throw new Error('the first video sample must be a keyframe');

  const tracks = [track(1, {
    video: true,
    samples: video.samples,
    // A tick of 1/(fps*1000) s keeps every sample duration an exact integer.
    timescale: video.fps * 1000,
    delta: 1000,
    perChunk: video.fps,
    width: video.width,
    height: video.height,
    entry: box('avc1', [
      zeros(6), u16(1),              // reserved, data reference index
      zeros(16),                     // pre-defined and reserved
      u16(video.width), u16(video.height),
      u32(0x00480000), u32(0x00480000), // 72 dpi
      u32(0), u16(1),                // reserved, one frame per sample
      zeros(32),                     // compressor name
      u16(0x0018), u16(0xffff),      // depth, pre-defined
      box('avcC', [video.description]),
      box('pasp', [u32(1), u32(1)]),
    ]),
  })];

  if (audio) {
    const frameSize = audio.frameSize ?? 1024;
    tracks.push(track(2, {
      video: false,
      samples: audio.samples,
      timescale: audio.sampleRate,
      delta: frameSize,
      perChunk: Math.ceil(audio.sampleRate / frameSize),
      entry: box('mp4a', [
        zeros(6), u16(1),            // reserved, data reference index
        zeros(8),                    // version, revision, vendor
        u16(audio.channels), u16(16), u16(0), u16(0),
        u32(audio.sampleRate * 65536),
        fullBox('esds', 0, 0, [
          descriptor(0x03, [
            u16(0), u8(0),           // ES id, flags
            descriptor(0x04, [
              u8(0x40),              // MPEG-4 audio
              u8(0x15),              // audio stream
              u24(0), u32(audio.bitrate), u32(audio.bitrate),
              descriptor(0x05, [audio.description]),
            ]),
            descriptor(0x06, [u8(0x02)]),
          ]),
        ]),
      ]),
    }));
  }

  // Interleave: every chunk of every track, in the order its media starts.
  const order = tracks
    .flatMap((t) => t.chunks.map((chunk) => ({ t, chunk })))
    .sort((a, b) => a.chunk.start - b.chunk.start || a.t.id - b.t.id);

  const movieMs = Math.max(...tracks.map((t) => Math.round((t.duration / t.timescale) * 1000)));
  const moov = () => box('moov', [
    fullBox('mvhd', 0, 0, [
      u32(0), u32(0), u32(1000), u32(movieMs), u32(0x00010000), u16(0x0100),
      zeros(10), ...MATRIX, zeros(24), u32(tracks.length + 1),
    ]),
    ...tracks.map((t) => trak(t, movieMs)),
  ]);

  const ftyp = box('ftyp', [ascii('isom'), u32(0x200), ascii('isom'), ascii('iso2'), ascii('avc1'), ascii('mp41')]);
  // Offsets are fixed-width, so a first pass with dummy offsets has the final size.
  let at = ftyp.length + moov().length + 8;
  const payload = [];
  for (const { t, chunk } of order) {
    chunk.offset = at;
    for (let i = chunk.first; i < chunk.last; i++) {
      payload.push(t.samples[i].data);
      at += t.samples[i].data.length;
    }
  }
  const head = moov();
  const bytes = at - (ftyp.length + head.length + 8);
  return new Blob([ftyp, head, u32(8 + bytes), ascii('mdat'), ...payload], { type: 'video/mp4' });
}
